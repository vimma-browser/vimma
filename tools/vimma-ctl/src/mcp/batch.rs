/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! `vimma_batch` (docs/specs/agent-browser-parity.md behaviour 12, P10): several steps in one
//! call. A batch is only a list of ordinary calls: the serve loop sends each step to Vimma as a
//! request of its own, once the step before it is answered, so the agent gate asks, counts,
//! rate-limits and logs every step exactly as if it came alone. Nothing here reaches Vimma; this
//! checks the steps, says which comes next and puts the results together.

use super::render::{COULD_NOT, refused_own_args};
use super::server::{check_tool, respond};
use super::types::{Call, Era, ToolCall};
use super::{BATCH_TIME, MAX_BATCH_RESULT, MAX_BATCH_STEPS, object, text};
use crate::json::Value;
use std::collections::BTreeMap;
use std::time::Duration;

/// Tools a batch refuses, each called alone instead (P10): `vimma_show` hands the tab to the
/// user, `vimma_bookmarklet` runs the user's own code, `vimma_api_propose` and
/// `vimma_api_record` ask the user to change their own setup, so each is a decision the agent
/// makes after reading what came before; a batch in a batch would multiply the step limit.
/// `vimma_plan` asks the user every time and comes before the task's steps (P23).
/// `vimma_api_call` with `calls` (up to 20 writes under one question, agent-apis behaviour 38) is
/// one step: its writes are asked and limited as that call's are alone.
pub(super) const NOT_IN_A_BATCH: [&str; 6] = [
    "vimma_batch",
    "vimma_plan",
    "vimma_show",
    "vimma_bookmarklet",
    "vimma_api_propose",
    "vimma_api_record",
];

/// The tools a step names, in the tool list's order: every tool but those of [`NOT_IN_A_BATCH`].
pub(super) const BATCH_TOOLS: [&str; 16] = [
    "vimma_tabs",
    "vimma_read_page",
    "vimma_open",
    "vimma_close_tab",
    "vimma_keys",
    "vimma_elements",
    "vimma_activate",
    "vimma_fill",
    "vimma_screenshot",
    "vimma_console",
    "vimma_hover",
    "vimma_wait",
    "vimma_inspect",
    "vimma_press",
    "vimma_api_find",
    "vimma_api_call",
];

/// The tools whose `tab` a step may leave out, to work in the tab of the step before it.
const TAB_TOOLS: [&str; 12] = [
    "vimma_read_page",
    "vimma_close_tab",
    "vimma_keys",
    "vimma_elements",
    "vimma_activate",
    "vimma_fill",
    "vimma_screenshot",
    "vimma_console",
    "vimma_hover",
    "vimma_wait",
    "vimma_inspect",
    "vimma_press",
];

/// A tab id that only stands in while a step without one is checked: its real tab is known only
/// once the step before it is answered.
const STAND_IN_TAB: &str = "1";

/// One step: its tool and its arguments as checked, without a tab when it takes the one before.
#[derive(Debug, Clone, PartialEq)]
struct Step {
    tool: String,
    args: BTreeMap<String, Value>,
    /// The step left out its tab: it works in the tab of the step before it.
    follows: bool,
}

/// A checked batch and what has run of it.
#[derive(Debug, Clone, PartialEq)]
pub struct Batch {
    /// The MCP request id, echoed in the response and the id of every step's call.
    pub id: Value,
    pub era: Era,
    steps: Vec<Step>,
    /// Each step's result that ran, its content items and whether it was an error.
    done: Vec<(Vec<Value>, bool)>,
    /// The labels each step that ran named by a match resolved to (agent-act-by-match
    /// behaviour 16), for the line that stands for its result.
    matched: Vec<Vec<String>>,
    /// Whether each step's result says Vimma did less than asked (`blocked`, `stopped`, `once`),
    /// which `return: "last"` keeps whole (M102).
    partial: Vec<bool>,
    /// `return: "last"`: only the last step that ran keeps its result whole (behaviour 16).
    last_only: bool,
    /// The tab the last step named or opened, for a step that leaves its tab out.
    tab: Option<String>,
    /// Bytes of results kept so far, as JSON.
    size: usize,
}

/// Why a batch ends before its last step's result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    /// Every step ran, or the last one that ran did not succeed.
    Ran,
    /// The batch's time ran out: `Duration` is the limit.
    TimeUp(Duration),
}

impl Batch {
    /// `vimma_batch`'s arguments, checked whole before any step runs: an error names the step.
    pub(super) fn check(
        id: &Value,
        era: Era,
        arguments: &BTreeMap<String, Value>,
    ) -> Result<Self, String> {
        super::args::only(arguments, &["steps", "return"])?;
        // docs/specs/agent-act-by-match.md behaviour 16 and decision 14: every result unless
        // the agent asks for the last only.
        let last_only = match arguments.get("return") {
            None => false,
            Some(Value::String(r)) if r == "all" => false,
            Some(Value::String(r)) if r == "last" => true,
            Some(_) => return Err("return must be all or last".into()),
        };
        let limit = || format!("steps must hold 1 to {MAX_BATCH_STEPS} steps");
        let Some(Value::Array(items)) = arguments.get("steps") else {
            return Err(limit());
        };
        if items.is_empty() || items.len() > MAX_BATCH_STEPS {
            return Err(limit());
        }
        let mut steps = Vec::with_capacity(items.len());
        let mut has_tab = false;
        for (n, item) in items.iter().enumerate() {
            let n = n + 1;
            let step = step_of(item, has_tab).map_err(|why| format!("step {n}{why}"))?;
            has_tab = has_tab || step.tool == "vimma_open" || step.args.contains_key("tab");
            steps.push(step);
        }
        Ok(Self {
            id: id.clone(),
            era,
            steps,
            done: Vec::new(),
            matched: Vec::new(),
            partial: Vec::new(),
            last_only,
            tab: None,
            size: 0,
        })
    }

    /// The next step's call, or `None` when every step has run or the last one failed. A step
    /// that cannot be made now (its tab is unknown) is the error text of its result.
    #[must_use]
    pub fn next_call(&self) -> Option<Result<Call, String>> {
        if self.done.last().is_some_and(|(_, failed)| *failed) || self.too_large() {
            return None;
        }
        let step = self.steps.get(self.done.len())?;
        let mut args = step.args.clone();
        if step.follows {
            let Some(tab) = &self.tab else {
                return Some(Err(format!(
                    "{COULD_NOT}no step before {} named or opened a tab: name its tab.",
                    step.tool
                )));
            };
            args.insert("tab".into(), text(tab));
        }
        Some(match check_tool(&step.tool, &args) {
            Some(Ok(tool)) => Ok(Call {
                id: self.id.clone(),
                // A step's own result has no `_meta`; the batch's has its era's.
                era: Era::Legacy,
                tool,
            }),
            Some(Err(why)) => Err(refused_own_args(&why, Some(&step.tool))),
            None => Err(format!(
                "{COULD_NOT}there is no tool {}: call one of the tools listed.",
                step.tool
            )),
        })
    }

    /// Keep the result of the step `call` made: the `tools/call` response its tool's own result
    /// would be, and Vimma's raw result when it gave one, whose `tab` names an opened tab.
    /// Whether the batch goes on.
    pub fn record(&mut self, call: Option<&Call>, reply: &Value, raw: Option<&Value>) -> bool {
        let result = reply.get("result");
        let content = match result.and_then(|r| r.get("content")) {
            Some(Value::Array(items)) => items.clone(),
            _ => vec![text_item("Vimma gave this step no result.")],
        };
        let failed = result.and_then(|r| r.get("isError")) == Some(&Value::Bool(true));
        if !failed {
            self.tab = match call.map(|c| &c.tool) {
                Some(ToolCall::Open { .. }) => match raw.and_then(|r| r.get("tab")) {
                    Some(Value::String(tab)) => Some(tab.clone()),
                    _ => self.tab.take(),
                },
                Some(tool) => tool.tab().map(str::to_string).or_else(|| self.tab.take()),
                None => self.tab.take(),
            };
        }
        self.size += content.iter().map(|c| c.to_string().len()).sum::<usize>();
        // Only labels, which are hint characters: no page text reaches the line (behaviour 16).
        let labels = match raw
            .and_then(|r| r.get("matched"))
            .and_then(|m| m.get("labels"))
        {
            Some(Value::Array(labels)) if !failed => labels
                .iter()
                .filter_map(|l| match l {
                    Value::String(s)
                        if (1..=3).contains(&s.len())
                            && s.chars().all(|c| super::args::LABEL_CHARS.contains(c)) =>
                    {
                        Some(s.clone())
                    }
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        };
        self.matched.push(labels);
        self.partial.push(raw.is_some_and(|r| {
            ["blocked", "stopped", "once"]
                .iter()
                .any(|k| r.get(k).is_some())
        }));
        self.done.push((content, failed));
        !failed && !self.too_large() && self.done.len() < self.steps.len()
    }

    fn too_large(&self) -> bool {
        self.size > MAX_BATCH_RESULT
    }

    /// Steps that ran so far.
    #[must_use]
    pub fn ran(&self) -> usize {
        self.done.len()
    }

    /// The batch's `tools/call` response: each step's result whole under a line that names it,
    /// and, when a step did not succeed or the time ran out, a last line in behaviour 2's form
    /// that names the step that stopped it and the steps not run. An error when any step did
    /// not run or did not succeed.
    #[must_use]
    pub fn response(&self, stop: Stop) -> Value {
        let total = self.steps.len();
        let mut content = Vec::new();
        let last = self.done.len().saturating_sub(1);
        for (i, (items, failed)) in self.done.iter().enumerate() {
            let tool = &self.steps[i].tool;
            // Behaviour 16: with "last", a step before the last that ran is one line of
            // vimma-ctl's own words; it succeeded, since a failed step is the last that ran. One
            // that Vimma did only part of keeps its result whole, so no notice is dropped (M102).
            if self.last_only && i < last && !self.partial[i] {
                let labels = &self.matched[i];
                let matched = if labels.is_empty() {
                    String::new()
                } else {
                    format!(": matched {}", labels.join(", "))
                };
                content.push(text_item(&format!(
                    "[step {} of {total}: {tool}, done{matched}]",
                    i + 1
                )));
                continue;
            }
            let which = if *failed {
                ", which stopped the batch"
            } else {
                ""
            };
            content.push(text_item(&format!(
                "[step {} of {total}: {tool}{which}]",
                i + 1
            )));
            content.extend(items.iter().cloned());
        }
        let ran = self.done.len();
        let failed = self.done.last().is_some_and(|(_, failed)| *failed);
        let left = &self.steps[ran..];
        let not_run = || {
            let names = left
                .iter()
                .map(|s| s.tool.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            if left.len() == 1 {
                format!("step {total} ({names}) was not run")
            } else {
                format!("steps {} to {total} ({names}) were not run", ran + 1)
            }
        };
        let them = if left.len() == 1 { "it" } else { "them" };
        let last = if failed {
            let tool = &self.steps[ran - 1].tool;
            Some(if left.is_empty() {
                format!(
                    "step {ran} of {total} ({tool}), the last, did not succeed: act on its result \
                     above"
                )
            } else {
                format!(
                    "step {ran} of {total} ({tool}) did not succeed, so {}: act on step {ran}'s \
                     result above before you call {them} again",
                    not_run()
                )
            })
        } else if self.too_large() && !left.is_empty() {
            Some(format!(
                "the batch's results passed {} MB after step {ran} of {total}, so {}: call {them} \
                 again in another batch",
                MAX_BATCH_RESULT / (1024 * 1024),
                not_run()
            ))
        } else if let (Stop::TimeUp(limit), false) = (stop, left.is_empty()) {
            Some(format!(
                "the batch ran out of its {} s after step {ran} of {total}, so {}: call {them} \
                 again",
                seconds(limit),
                not_run()
            ))
        } else {
            None
        };
        let error = last.is_some();
        if let Some(last) = last {
            content.push(text_item(&last));
        }
        let mut result = BTreeMap::from([("content".to_string(), Value::Array(content))]);
        if error {
            result.insert("isError".into(), Value::Bool(true));
        }
        respond(
            &self.id,
            super::render::finish(self.era, Value::Object(result)),
        )
    }
}

/// A limit in seconds as the user reads it: whole seconds, or tenths below 10.
fn seconds(limit: Duration) -> String {
    let s = limit.as_secs_f64();
    if s >= 10.0 || s.fract() == 0.0 {
        format!("{}", s.round())
    } else {
        format!("{s:.1}")
    }
}

/// One step, checked as its tool's call would be; the error goes after "step N".
fn step_of(item: &Value, has_tab: bool) -> Result<Step, String> {
    let Value::Object(item) = item else {
        return Err(": must be an object with tool and args".into());
    };
    if let Some(key) = item.keys().find(|k| *k != "tool" && *k != "args") {
        let shown: String = key.chars().take(64).collect();
        return Err(format!(": unknown field {}", text(&shown)));
    }
    let Some(Value::String(tool)) = item.get("tool") else {
        return Err(": tool must be a tool's name".into());
    };
    if NOT_IN_A_BATCH.contains(&tool.as_str()) {
        return Err(format!(": {tool} cannot run inside a batch: call it alone"));
    }
    if !BATCH_TOOLS.contains(&tool.as_str()) {
        let shown: String = tool.chars().take(64).collect();
        return Err(format!(": there is no tool {shown}"));
    }
    let args = match item.get("args") {
        None => BTreeMap::new(),
        Some(Value::Object(args)) => args.clone(),
        Some(_) => return Err(format!(" ({tool}): args must be an object")),
    };
    let follows = TAB_TOOLS.contains(&tool.as_str()) && !args.contains_key("tab");
    if follows && !has_tab {
        return Err(format!(
            " ({tool}): tab must be given, since no step before it names or opens a tab"
        ));
    }
    let mut checked = args.clone();
    if follows {
        checked.insert("tab".into(), text(STAND_IN_TAB));
    }
    match check_tool(tool, &checked) {
        Some(Ok(_)) => Ok(Step {
            tool: tool.clone(),
            args,
            follows,
        }),
        Some(Err(why)) => Err(format!(" ({tool}): {why}")),
        None => Err(format!(": there is no tool {tool}")),
    }
}

/// A step that could not be made, as a `tools/call` response's result: an error with `why`.
#[must_use]
pub fn step_failure(why: &str) -> Value {
    object([("result", super::render::tool_error(why))])
}

fn text_item(t: &str) -> Value {
    object([("type", text("text")), ("text", text(t))])
}

/// The default limits, said in the tool's description.
#[must_use]
pub fn limits_text() -> String {
    format!(
        "at most {MAX_BATCH_STEPS} steps, and no step starts once the batch has run {} s",
        BATCH_TIME.as_secs()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(json: &str) -> BTreeMap<String, Value> {
        match crate::json::parse(json).unwrap() {
            Value::Object(map) => map,
            other => panic!("{other}"),
        }
    }

    // P10: the tools a batch refuses are the five named, and every other tool of the list may
    // be a step.
    #[test]
    fn every_tool_is_either_a_step_or_refused() {
        let Value::Array(list) = super::super::tools() else {
            panic!("tools is a list")
        };
        let names: Vec<String> = list
            .iter()
            .filter_map(|t| match t.get("name") {
                Some(Value::String(n)) => Some(n.clone()),
                _ => None,
            })
            .collect();
        for name in &names {
            assert!(
                BATCH_TOOLS.contains(&name.as_str()) != NOT_IN_A_BATCH.contains(&name.as_str()),
                "{name}"
            );
        }
        assert_eq!(names.len(), BATCH_TOOLS.len() + NOT_IN_A_BATCH.len());
    }

    #[test]
    fn a_step_without_a_tab_takes_the_tab_of_the_step_before() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_elements","args":{"tab":"7"}},{"tool":"vimma_activate","args":{"label":"a"}},{"tool":"vimma_open","args":{"url":"https://a.example/"}},{"tool":"vimma_elements"}]}"#,
            ),
        )
        .unwrap();
        let ok = |b: &mut Batch, raw: &str| {
            let call = b.next_call().unwrap().unwrap();
            let reply = crate::json::parse(r#"{"result":{"content":[]}}"#).unwrap();
            let raw = crate::json::parse(raw).unwrap();
            b.record(Some(&call), &reply, Some(&raw));
            call.tool
        };
        assert_eq!(ok(&mut b, "{}").tab(), Some("7"));
        assert_eq!(ok(&mut b, "{}").tab(), Some("7"));
        ok(&mut b, r#"{"tab":"9"}"#);
        assert_eq!(ok(&mut b, "{}").tab(), Some("9"), "the opened tab");
        assert!(b.next_call().is_none());
    }

    // agent-browser-parity P19: a screenshot step's save_as reaches Vimma as that step's own
    // call, so Vimma asks about the file as it would for the call alone; a bad name refuses the
    // whole batch before any step runs.
    #[test]
    fn a_screenshot_step_saves_as_its_own_call() {
        let id = Value::Number(3.0);
        let b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_screenshot","args":{"tab":"7","save_as":"bug.png"}}]}"#,
            ),
        )
        .unwrap();
        let call = b.next_call().unwrap().unwrap();
        let (command, sent) = call.tool.command();
        assert_eq!(command, "agent-screenshot");
        assert_eq!(sent.to_string(), r#"{"save_as":"bug.png","tab":"7"}"#);
        let bad = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_screenshot","args":{"tab":"7","save_as":"../bug.png"}}]}"#,
            ),
        );
        assert!(
            bad.as_ref()
                .is_err_and(|e| e.contains("save_as must be a file name ending in .png")),
            "{bad:?}"
        );
    }

    // Review finding: a batch keeps at most MAX_BATCH_RESULT bytes of results; the step that
    // passes it is kept whole, and no later step runs.
    #[test]
    fn a_batch_stops_once_its_results_pass_their_cap() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_read_page","args":{"tab":"7","format":"text"}},{"tool":"vimma_tabs"},{"tool":"vimma_tabs"}]}"#,
            ),
        )
        .unwrap();
        let call = b.next_call().unwrap().unwrap();
        let big = "x".repeat(super::super::MAX_BATCH_RESULT + 1);
        let reply = object([(
            "result",
            object([("content", Value::Array(vec![text_item(&big)]))]),
        )]);
        assert!(!b.record(Some(&call), &reply, None), "no further step");
        assert!(b.next_call().is_none());
        let r = b.response(Stop::Ran);
        let Some(Value::Array(items)) = r.get("result").and_then(|r| r.get("content")) else {
            panic!("{r}")
        };
        assert_eq!(
            items[1],
            text_item(&big),
            "the step that passed it is kept whole"
        );
        assert_eq!(
            items.last().unwrap(),
            &text_item(
                "the batch's results passed 4 MB after step 1 of 3, so steps 2 to 3 (vimma_tabs, \
                 vimma_tabs) were not run: call them again in another batch"
            )
        );
        assert_eq!(
            r.get("result").and_then(|r| r.get("isError")),
            Some(&Value::Bool(true))
        );
    }

    #[test]
    fn seconds_read_as_the_user_reads_them() {
        assert_eq!(seconds(Duration::from_secs(60)), "60");
        assert_eq!(seconds(Duration::from_millis(300)), "0.3");
        assert_eq!(seconds(Duration::from_secs(2)), "2");
    }
}
