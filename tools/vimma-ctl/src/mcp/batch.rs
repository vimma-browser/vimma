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
use super::{
    BATCH_TIME, MAX_BATCH_RESULT, MAX_BATCH_STEPS, MAX_EACH_NAMES, MAX_EACH_STEPS, MAX_EACH_TEXT,
    MAX_EACH_VALUES, object, text,
};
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

/// How often one step may wait for a rate and be sent again (behaviour 21): a rate's window
/// opens once its minute has passed, so a step refused again after that many waits stops the
/// batch rather than ask Vimma again and again.
pub const MAX_RATE_WAITS: u32 = 3;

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
    /// The template's steps and `each`'s values when the steps run once a value (behaviour 18);
    /// no values without `each`.
    template: usize,
    values: usize,
    /// How long the batch waited in all for Vimma's rates (behaviour 21).
    waited: Duration,
    /// The last step acted on a page and got no answer, so it may have run
    /// (agent-browser-parity-2 behaviour 17).
    lost: bool,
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
        super::args::only(arguments, &["steps", "each", "return"])?;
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
        let values = match arguments.get("each") {
            None => Vec::new(),
            Some(each) => values_of(each, items)?,
        };
        let total = items.len() * values.len().max(1);
        if total > MAX_EACH_STEPS {
            return Err(format!(
                "steps run once a value of each must make at most {MAX_EACH_STEPS} steps: {} \
                 steps and {} values make {total}",
                items.len(),
                values.len()
            ));
        }
        let mut steps = Vec::with_capacity(total);
        let mut has_tab = false;
        let none = BTreeMap::new();
        let mut room = MAX_EACH_TEXT;
        let rounds: Vec<&BTreeMap<String, String>> = if values.is_empty() {
            vec![&none]
        } else {
            values.iter().collect()
        };
        for (v, value) in rounds.iter().enumerate() {
            for (n, item) in items.iter().enumerate() {
                let n = n + 1;
                let item = with_value(item, value, &mut room).ok_or_else(|| {
                    format!(
                        "the steps each makes would pass {} MB of text: give shorter values or \
                         fewer",
                        MAX_EACH_TEXT / (1024 * 1024)
                    )
                })?;
                let step = step_of(&item, has_tab).map_err(|why| {
                    if values.is_empty() {
                        format!("step {n}{why}")
                    } else {
                        format!("step {n} with value {}{why}", v + 1)
                    }
                })?;
                has_tab = has_tab || step.tool == "vimma_open" || step.args.contains_key("tab");
                steps.push(step);
            }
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
            template: items.len(),
            values: values.len(),
            waited: Duration::ZERO,
            lost: false,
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

    /// The step just recorded was sent and got no answer, so it may have run.
    pub fn lost(&mut self) {
        self.lost = true;
    }

    /// The batch waited `wait` for one of Vimma's rates before sending a step again
    /// (behaviour 21).
    pub fn waited(&mut self, wait: Duration) {
        self.waited += wait;
    }

    /// The batch runs its steps once a value of `each` (behaviour 18), and so has the longer
    /// time.
    #[must_use]
    pub fn repeats(&self) -> bool {
        self.values > 0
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
        let last = self.stop_line(stop);
        let error = last.is_some();
        if !self.waited.is_zero() {
            content.push(text_item(&format!(
                "[the batch waited {} s in all for Vimma's per-minute limits]",
                seconds(self.waited)
            )));
        }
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

    /// The last line of a batch that did not run every step (behaviour 2's form): the step that
    /// stopped it and the steps not run.
    fn stop_line(&self, stop: Stop) -> Option<String> {
        let total = self.steps.len();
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
            } else if self.values > 0 {
                // Behaviour 20: up to 60 tools would make a long line; the value is what the
                // agent sends again.
                format!(
                    "steps {} to {total} (from value {} of {}) were not run",
                    ran + 1,
                    ran / self.template + 1,
                    self.values
                )
            } else {
                format!("steps {} to {total} ({names}) were not run", ran + 1)
            }
        };
        let them = if left.len() == 1 { "it" } else { "them" };
        if failed && self.lost {
            // agent-browser-parity-2 behaviour 17: "did not succeed" would have the agent send
            // the step again, and a click that ran would run twice.
            let tool = &self.steps[ran - 1].tool;
            let check = "check with vimma_elements or vimma_read_page on";
            Some(if left.is_empty() {
                format!(
                    "step {ran} of {total} ({tool}), the last, got no answer and may have run: \
                     {check} its tab whether it ran before you call it again"
                )
            } else {
                format!(
                    "step {ran} of {total} ({tool}) got no answer and may have run, so {}: \
                     {check} step {ran}'s tab whether it ran before you call {them} again",
                    not_run()
                )
            })
        } else if failed {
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
        }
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

/// `each`'s values (behaviour 18), checked whole: 1 to 30 objects that name the same 1 to 8
/// names, each a word of lower-case letters, digits and `_`, with text; every name held as
/// `{name}` in a string of some step's arguments, so that a misspelt name is an error rather
/// than a value never put in.
fn values_of(each: &Value, items: &[Value]) -> Result<Vec<BTreeMap<String, String>>, String> {
    let shape = || {
        format!(
            "each must hold 1 to {MAX_EACH_VALUES} values, each an object of 1 to \
             {MAX_EACH_NAMES} names and their text"
        )
    };
    let Value::Array(list) = each else {
        return Err(shape());
    };
    if list.is_empty() || list.len() > MAX_EACH_VALUES {
        return Err(shape());
    }
    let mut values = Vec::with_capacity(list.len());
    for (v, item) in list.iter().enumerate() {
        let Value::Object(map) = item else {
            return Err(shape());
        };
        if map.is_empty() || map.len() > MAX_EACH_NAMES {
            return Err(shape());
        }
        let mut value = BTreeMap::new();
        for (name, text) in map {
            if !is_name(name) {
                return Err(format!(
                    "value {} of each: a name is 1 to 32 lower-case letters, digits and _, \
                     starting with a letter",
                    v + 1
                ));
            }
            let Value::String(text) = text else {
                return Err(format!("value {} of each: {name} must be text", v + 1));
            };
            value.insert(name.clone(), text.clone());
        }
        values.push(value);
    }
    let first: Vec<&String> = values[0].keys().collect();
    for (v, value) in values.iter().enumerate().skip(1) {
        if !value.keys().eq(first.iter().copied()) {
            let names = first
                .iter()
                .map(|n| n.as_str())
                .collect::<Vec<_>>()
                .join(", ");
            return Err(format!(
                "value {} of each must name what value 1 names: {names}",
                v + 1
            ));
        }
    }
    let mut held = Vec::new();
    for item in items {
        if let Some(args) = item.get("args") {
            strings_of(args, &mut held);
        }
    }
    for name in first {
        let placeholder = format!("{{{name}}}");
        if !held.iter().any(|s| s.contains(&placeholder)) {
            return Err(format!(
                "each names {name}, which no step holds as {placeholder}"
            ));
        }
    }
    Ok(values)
}

fn is_name(name: &str) -> bool {
    let mut chars = name.chars();
    name.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// Every string in `value`, at any depth.
fn strings_of<'a>(value: &'a Value, out: &mut Vec<&'a str>) {
    match value {
        Value::String(s) => out.push(s),
        Value::Array(items) => items.iter().for_each(|v| strings_of(v, out)),
        Value::Object(map) => map.values().for_each(|v| strings_of(v, out)),
        _ => {}
    }
}

/// `item` with `{name}` in each string of its arguments replaced by `value`'s text for that
/// name, in one pass: text put in is never read for names again, and braces around a word
/// `value` does not name stay as they are. Without a value, `item` itself. `None` once the
/// strings made would pass `room` bytes, which each string made uses up: a string with many
/// names and a long value would otherwise grow far past the input line before any argument's
/// own limit is checked.
fn with_value(item: &Value, value: &BTreeMap<String, String>, room: &mut usize) -> Option<Value> {
    if value.is_empty() {
        return Some(item.clone());
    }
    let Value::Object(map) = item else {
        return Some(item.clone());
    };
    let mut map = map.clone();
    if let Some(args) = map.get_mut("args") {
        *args = put_in(args, value, room)?;
    }
    Some(Value::Object(map))
}

fn put_in(v: &Value, value: &BTreeMap<String, String>, room: &mut usize) -> Option<Value> {
    Some(match v {
        Value::String(s) => Value::String(replaced(s, value, room)?),
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|i| put_in(i, value, room))
                .collect::<Option<_>>()?,
        ),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, i)| put_in(i, value, room).map(|i| (k.clone(), i)))
                .collect::<Option<_>>()?,
        ),
        other => other.clone(),
    })
}

fn replaced(s: &str, value: &BTreeMap<String, String>, room: &mut usize) -> Option<String> {
    fn push(out: &mut String, room: &mut usize, piece: &str) -> Option<()> {
        *room = room.checked_sub(piece.len())?;
        out.push_str(piece);
        Some(())
    }
    let mut out = String::new();
    let mut rest = s;
    while let Some(open) = rest.find('{') {
        push(&mut out, room, &rest[..open])?;
        let after = &rest[open + 1..];
        if let Some((close, text)) = after
            .find('}')
            .and_then(|close| value.get(&after[..close]).map(|t| (close, t)))
        {
            push(&mut out, room, text)?;
            rest = &after[close + 1..];
        } else {
            push(&mut out, room, "{")?;
            rest = after;
        }
    }
    push(&mut out, room, rest)?;
    Some(out)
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
        "at most {MAX_BATCH_STEPS} steps ({MAX_EACH_STEPS} with each), and no step starts once \
         the batch has run {} s ({} s with each)",
        BATCH_TIME.as_secs(),
        super::BATCH_EACH_TIME.as_secs()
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

    /// The calls a batch sends when every step succeeds, as `command args`.
    fn run_all(b: &mut Batch) -> Vec<String> {
        let mut sent = Vec::new();
        while let Some(call) = b.next_call() {
            let call = call.unwrap();
            let (command, args) = call.tool.command();
            sent.push(format!("{command} {args}"));
            let reply = crate::json::parse(r#"{"result":{"content":[]}}"#).unwrap();
            let raw = crate::json::parse(r#"{"tab":"9"}"#).unwrap();
            if !b.record(Some(&call), &reply, Some(&raw)) {
                break;
            }
        }
        sent
    }

    // agent-act-by-match behaviour 18: the steps are a template run once a value of each, in
    // order, each {name} in a string of a step's arguments replaced by that value's string.
    #[test]
    fn each_runs_the_steps_once_a_value_with_its_words() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_activate","args":{"tab":"7","label":"{key}"}},{"tool":"vimma_fill","args":{"fields":[{"match":{"query":"legend","kind":"field"},"value":"{legend} {legend}"}]}}],"each":[{"key":"a","legend":"Q"},{"key":"s","legend":"W"}]}"#,
            ),
        )
        .unwrap();
        assert_eq!(
            run_all(&mut b),
            [
                r#"agent-activate {"label":"a","tab":"7"}"#,
                r#"agent-fill {"fields":[{"match":{"kind":"field","query":"legend"},"value":"Q Q"}],"tab":"7"}"#,
                r#"agent-activate {"label":"s","tab":"7"}"#,
                r#"agent-fill {"fields":[{"match":{"kind":"field","query":"legend"},"value":"W W"}],"tab":"7"}"#,
            ]
        );
        let r = b.response(Stop::Ran);
        assert_eq!(r.get("result").and_then(|r| r.get("isError")), None, "{r}");
    }

    // Behaviour 18: a value is put in as it is, once; a {name} it holds is not replaced again,
    // and braces around a word no value names stay as they are.
    #[test]
    fn each_puts_a_value_in_once_and_leaves_other_braces() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_fill","args":{"tab":"7","fields":[{"label":"a","value":"{v} and {other}"}]}}],"each":[{"v":"{v}{v}"}]}"#,
            ),
        )
        .unwrap();
        assert_eq!(
            run_all(&mut b),
            [r#"agent-fill {"fields":[{"label":"a","value":"{v}{v} and {other}"}],"tab":"7"}"#]
        );
    }

    // Behaviour 19: each is checked whole before any step runs, and every step it makes is
    // checked as its tool's call would be; an error names the step and the value.
    #[test]
    fn each_is_checked_whole_before_any_step_runs() {
        let id = Value::Number(3.0);
        let check = |json: &str| match Batch::check(&id, Era::Legacy, &args(json)) {
            Ok(_) => "ok".to_string(),
            Err(e) => e,
        };
        let one = r#"{"tool":"vimma_activate","args":{"tab":"7","label":"{key}"}}"#;
        let each = |values: &str| format!(r#"{{"steps":[{one}],"each":{values}}}"#);
        assert_eq!(check(&each(r#"[{"key":"a"}]"#)), "ok");
        assert_eq!(
            check(&each("[]")),
            "each must hold 1 to 30 values, each an object of 1 to 8 names and their text"
        );
        assert_eq!(
            check(&each(r#"["a"]"#)),
            "each must hold 1 to 30 values, each an object of 1 to 8 names and their text"
        );
        let many = format!("[{}]", vec![r#"{"key":"a"}"#; 31].join(","));
        assert_eq!(
            check(&each(&many)),
            "each must hold 1 to 30 values, each an object of 1 to 8 names and their text"
        );
        assert_eq!(
            check(&each(r#"[{"key":1}]"#)),
            "value 1 of each: key must be text"
        );
        assert_eq!(
            check(&each(r#"[{"Key":"a"}]"#)),
            "value 1 of each: a name is 1 to 32 lower-case letters, digits and _, starting with a \
             letter"
        );
        assert_eq!(
            check(&each(r#"[{"key":"a","legend":"Q"}]"#)),
            "each names legend, which no step holds as {legend}"
        );
        assert_eq!(
            check(&each(r#"[{"key":"a"},{"label":"s"}]"#)),
            "value 2 of each must name what value 1 names: key"
        );
        assert_eq!(
            check(&each(r#"[{"key":"a"},{"key":"not a label"}]"#)),
            "step 1 with value 2 (vimma_activate): label must be 1 to 3 of the characters asdfghjkl, \
             from vimma_elements"
        );
        let steps = [one; 3].join(",");
        let values = format!("[{}]", vec![r#"{"key":"a"}"#; 21].join(","));
        assert_eq!(
            check(&format!(r#"{{"steps":[{steps}],"each":{values}}}"#)),
            "steps run once a value of each must make at most 60 steps: 3 steps and 21 values \
             make 63"
        );
    }

    // Behaviour 19 and the review's finding: what each makes is bounded before it is made, so
    // one line of input cannot grow into gigabytes of steps.
    #[test]
    fn each_refuses_steps_that_would_grow_past_their_bound() {
        let id = Value::Number(3.0);
        let many = "{v}".repeat(100);
        let json = format!(
            r#"{{"steps":[{{"tool":"vimma_fill","args":{{"tab":"7","fields":[{{"label":"a","value":"{many}"}}]}}}}],"each":[{{"v":"{}"}}]}}"#,
            "x".repeat(50_000)
        );
        let r = Batch::check(&id, Era::Legacy, &args(&json));
        assert_eq!(
            r.err().as_deref(),
            Some("the steps each makes would pass 4 MB of text: give shorter values or fewer")
        );
    }

    // Behaviour 20: steps not run are counted by value, not listed by tool.
    #[test]
    fn each_says_which_values_were_not_run() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(
                r#"{"steps":[{"tool":"vimma_activate","args":{"tab":"7","label":"{key}"}},{"tool":"vimma_activate","args":{"tab":"7","label":"f"}}],"each":[{"key":"a"},{"key":"s"},{"key":"d"}]}"#,
            ),
        )
        .unwrap();
        let ok = crate::json::parse(r#"{"result":{"content":[]}}"#).unwrap();
        let no = crate::json::parse(r#"{"result":{"content":[],"isError":true}}"#).unwrap();
        for reply in [&ok, &ok, &no] {
            let call = b.next_call().unwrap().unwrap();
            b.record(Some(&call), reply, None);
        }
        assert!(b.next_call().is_none());
        let r = b.response(Stop::Ran);
        let Some(Value::Array(items)) = r.get("result").and_then(|r| r.get("content")) else {
            panic!("{r}")
        };
        assert_eq!(
            items.last().unwrap(),
            &text_item(
                "step 3 of 6 (vimma_activate) did not succeed, so steps 4 to 6 (from value 2 of \
                 3) were not run: act on step 3's result above before you call them again"
            )
        );
    }

    // agent-browser-parity-2 behaviour 17: a step whose answer was lost may have run, so the
    // last line names it, says so and names the check, rather than that it did not succeed.
    #[test]
    fn a_batch_names_the_step_whose_answer_was_lost() {
        let id = Value::Number(3.0);
        let json = r#"{"steps":[{"tool":"vimma_activate","args":{"tab":"7","label":"a"}},{"tool":"vimma_fill","args":{"tab":"7","fields":[{"label":"s","value":"x"}]}},{"tool":"vimma_activate","args":{"tab":"7","label":"f"}}]}"#;
        let ok = crate::json::parse(r#"{"result":{"content":[]}}"#).unwrap();
        let no = crate::json::parse(r#"{"result":{"content":[],"isError":true}}"#).unwrap();
        let last_line = |steps: usize| {
            let mut b = Batch::check(&id, Era::Legacy, &args(json)).unwrap();
            for i in 0..steps {
                let call = b.next_call().unwrap().unwrap();
                let lost = i + 1 == steps;
                b.record(Some(&call), if lost { &no } else { &ok }, None);
                if lost {
                    b.lost();
                }
            }
            let r = b.response(Stop::Ran);
            let Some(Value::Array(items)) = r.get("result").and_then(|r| r.get("content")) else {
                panic!("{r}")
            };
            items.last().unwrap().clone()
        };
        assert_eq!(
            last_line(2),
            text_item(
                "step 2 of 3 (vimma_fill) got no answer and may have run, so step 3 \
                 (vimma_activate) was not run: check with vimma_elements or vimma_read_page on \
                 step 2's tab whether it ran before you call it again"
            )
        );
        assert_eq!(
            last_line(3),
            text_item(
                "step 3 of 3 (vimma_activate), the last, got no answer and may have run: check \
                 with vimma_elements or vimma_read_page on its tab whether it ran before you \
                 call it again"
            )
        );
    }

    // Behaviour 21: a batch that waited for Vimma's rates says how long.
    #[test]
    fn a_batch_that_waited_for_a_rate_says_so() {
        let id = Value::Number(3.0);
        let mut b = Batch::check(
            &id,
            Era::Legacy,
            &args(r#"{"steps":[{"tool":"vimma_tabs"}]}"#),
        )
        .unwrap();
        let call = b.next_call().unwrap().unwrap();
        b.waited(Duration::from_millis(11_200));
        let ok = crate::json::parse(r#"{"result":{"content":[]}}"#).unwrap();
        b.record(Some(&call), &ok, None);
        let r = b.response(Stop::Ran);
        let Some(Value::Array(items)) = r.get("result").and_then(|r| r.get("content")) else {
            panic!("{r}")
        };
        assert_eq!(
            items.last().unwrap(),
            &text_item("[the batch waited 11 s in all for Vimma's per-minute limits]")
        );
        assert_eq!(r.get("result").and_then(|r| r.get("isError")), None, "{r}");
    }

    // The time a batch may run: longer with each, whose steps can pass a rate's minute.
    #[test]
    fn a_batch_with_each_may_run_longer() {
        let id = Value::Number(3.0);
        let plain = Batch::check(
            &id,
            Era::Legacy,
            &args(r#"{"steps":[{"tool":"vimma_tabs"}]}"#),
        )
        .unwrap();
        let each = Batch::check(
            &id,
            Era::Legacy,
            &args(r#"{"steps":[{"tool":"vimma_open","args":{"url":"https://a.example/{p}"}}],"each":[{"p":"x"}]}"#),
        )
        .unwrap();
        assert!(!plain.repeats());
        assert!(each.repeats());
    }

    #[test]
    fn seconds_read_as_the_user_reads_them() {
        assert_eq!(seconds(Duration::from_secs(60)), "60");
        assert_eq!(seconds(Duration::from_millis(300)), "0.3");
        assert_eq!(seconds(Duration::from_secs(2)), "2");
    }
}
