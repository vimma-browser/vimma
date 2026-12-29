/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! A checked [`ToolCall`]'s translation into one control-protocol agent command.

use super::args::exact_f64;
use super::types::{
    ConsoleFilters, FillField, FillSubmit, FillValue, Filter, Format, ListFilters, ReadPart,
    RecordAction, Target, ToolCall,
};
use super::{object, text};
use crate::json::Value;
use std::collections::BTreeMap;

/// `agent-fill`'s arguments: the fields in order, the submission, and the list asked for.
fn fill_command(
    tab: &str,
    fields: &[FillField],
    submit: Option<&FillSubmit>,
    elements: bool,
    filters: &ListFilters,
    read: bool,
) -> Value {
    let list = fields
        .iter()
        .map(|f| {
            let value = match &f.value {
                FillValue::Text(t) => text(t),
                FillValue::Flag(b) => Value::Bool(*b),
            };
            let mut field = BTreeMap::from([("value".to_string(), value)]);
            f.target.insert_into(&mut field);
            Value::Object(field)
        })
        .collect();
    let mut args = BTreeMap::from([
        ("tab".to_string(), text(tab)),
        ("fields".to_string(), Value::Array(list)),
    ]);
    match submit {
        None => {}
        Some(FillSubmit::Form) => {
            args.insert("submit".into(), Value::Bool(true));
        }
        Some(FillSubmit::Button(label)) => {
            args.insert("submit".into(), text(label));
        }
    }
    list_into(&mut args, elements, filters);
    flag_into(&mut args, "read", read);
    Value::Object(args)
}

/// `agent-hover`'s arguments (docs/specs/hover.md decision 9): the label and the list asked for,
/// or `release: true` alone.
fn hover_command(
    tab: &str,
    target: Option<&Target>,
    elements: bool,
    filters: &ListFilters,
) -> Value {
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    match target {
        Some(target) => {
            target.insert_into(&mut args);
            list_into(&mut args, elements, filters);
        }
        None => flag_into(&mut args, "release", true),
    }
    Value::Object(args)
}

/// The API commands' arguments (agent-apis behaviours 9 to 11 and 22), under
/// the tools' own names, leaving out what was not given.
fn api_command(tool: &ToolCall) -> (&'static str, Value) {
    let mut out = BTreeMap::new();
    let mut put = |key: &str, value: Value| {
        out.insert(key.to_string(), value);
    };
    match tool {
        ToolCall::ApiFind {
            service,
            query,
            operation,
        } => {
            for (key, value) in [
                ("service", service),
                ("query", query),
                ("operation", operation),
            ] {
                if let Some(value) = value {
                    put(key, text(value));
                }
            }
            ("agent-api-find", Value::Object(out))
        }
        ToolCall::ApiCall {
            service,
            operation,
            args,
            body,
            fields,
            max_chars,
            save_as,
        } => {
            put("service", text(service));
            put("operation", text(operation));
            if let Some(args) = args {
                put("args", Value::Object(args.0.clone()));
            }
            if let Some(body) = body {
                put("body", body.value());
            }
            if let Some(save_as) = save_as {
                put("save_as", text(save_as));
            }
            put_shape(&mut out, fields.as_ref(), *max_chars);
            ("agent-api-call", Value::Object(out))
        }
        // agent-apis behaviour 38: the batch's items, in order, each as a single call's.
        ToolCall::ApiBatch {
            service,
            calls,
            fields,
            max_chars,
        } => {
            put("service", text(service));
            let items = calls
                .iter()
                .map(|c| {
                    let mut item = BTreeMap::from([("operation".to_string(), text(&c.operation))]);
                    if let Some(args) = &c.args {
                        item.insert("args".into(), Value::Object(args.0.clone()));
                    }
                    if let Some(body) = &c.body {
                        item.insert("body".into(), body.value());
                    }
                    Value::Object(item)
                })
                .collect();
            put("calls", Value::Array(items));
            put_shape(&mut out, fields.as_ref(), *max_chars);
            ("agent-api-call", Value::Object(out))
        }
        ToolCall::ApiPropose {
            name,
            spec,
            base,
            purpose,
            only,
        } => {
            put("name", text(name));
            if let (Some(spec), Some(base)) = (spec, base) {
                put("spec", text(spec));
                put("base", text(base));
            }
            put("purpose", text(purpose));
            if let Some(only) = only {
                put("only", Value::Array(only.iter().map(|e| text(e)).collect()));
            }
            ("agent-api-propose", Value::Object(out))
        }
        _ => ("agent-api-find", Value::Object(out)),
    }
}

/// The reply's `fields` and `max_chars`, which a call and a batch take alike.
fn put_shape(
    out: &mut BTreeMap<String, Value>,
    fields: Option<&Vec<String>>,
    max_chars: Option<u64>,
) {
    if let Some(fields) = fields {
        let list = fields.iter().map(|f| text(f)).collect();
        out.insert("fields".into(), Value::Array(list));
    }
    if let Some(max_chars) = max_chars {
        out.insert("max_chars".into(), Value::Number(exact_f64(max_chars)));
    }
}

/// `agent-read`'s args for a read (lean-page-reading Design 9, 10): the overview is asked for
/// by name, since the socket's read without a part is the whole text.
fn read_command(
    tab: &str,
    format: Option<Format>,
    max_chars: Option<u64>,
    part: &ReadPart,
    links: bool,
) -> Value {
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    match part {
        ReadPart::Whole => {}
        ReadPart::Overview => {
            args.insert("overview".into(), Value::Bool(true));
        }
        ReadPart::Section(n) => {
            args.insert("section".into(), text(n));
        }
        ReadPart::Find(words) => {
            args.insert("find".into(), text(words));
        }
        ReadPart::Offset(n) => {
            // At most MAX_READ_CHARS, exact in a double.
            args.insert("offset".into(), Value::Number(f64::from(cap_u32(*n))));
        }
    }
    if links {
        args.insert("links".into(), Value::Bool(true));
    }
    if let Some(format) = format {
        let format = match format {
            Format::Markdown => "markdown",
            Format::Text => "text",
        };
        args.insert("format".into(), text(format));
    }
    if let Some(max) = max_chars {
        // At most MAX_READ_CHARS, exact in a double.
        args.insert("max_chars".into(), Value::Number(f64::from(cap_u32(max))));
    }
    Value::Object(args)
}

/// `agent-keys`' arguments: the keys when there are any, and a label to scroll into view first
/// (agent-browser-parity P14).
fn keys_command(tab: &str, keys: &str, label: Option<&str>) -> Value {
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    if !keys.is_empty() {
        args.insert("keys".into(), text(keys));
    }
    if let Some(label) = label {
        args.insert("label".into(), text(label));
    }
    Value::Object(args)
}

/// A wait's command, or a plan's (agent-browser-parity P23): the task and the sites as the agent
/// wrote them, which the browser reads and asks about.
fn wait_or_plan_command(call: &ToolCall) -> (&'static str, Value) {
    if let ToolCall::Plan { task, sites } = call {
        let sites = Value::Array(sites.iter().map(|s| text(s)).collect());
        return (
            "agent-plan",
            object([("task", text(task)), ("sites", sites)]),
        );
    }
    wait_command(call)
}

impl ToolCall {
    /// The MCP tool's name.
    #[must_use]
    pub fn name(&self) -> &'static str {
        match self {
            ToolCall::Tabs => "vimma_tabs",
            ToolCall::Read { .. } => "vimma_read_page",
            ToolCall::Open { .. } => "vimma_open",
            ToolCall::Close { .. } => "vimma_close_tab",
            ToolCall::Keys { .. } => "vimma_keys",
            ToolCall::Show { .. } => "vimma_show",
            ToolCall::Elements { .. } => "vimma_elements",
            ToolCall::Activate { .. } => "vimma_activate",
            ToolCall::Fill { .. } => "vimma_fill",
            ToolCall::Screenshot { .. } => "vimma_screenshot",
            ToolCall::Console { .. } => "vimma_console",
            ToolCall::Wait { .. } => "vimma_wait",
            ToolCall::Inspect { .. } => "vimma_inspect",
            ToolCall::Plan { .. } => "vimma_plan",
            ToolCall::Press { .. } => "vimma_press",
            ToolCall::Bookmarklet { .. } => "vimma_bookmarklet",
            ToolCall::Hover { .. } => "vimma_hover",
            ToolCall::ApiFind { .. } => "vimma_api_find",
            ToolCall::ApiCall { .. } | ToolCall::ApiBatch { .. } => "vimma_api_call",
            ToolCall::ApiPropose { .. } => "vimma_api_propose",
            ToolCall::ApiRecord(_) => "vimma_api_record",
        }
    }

    /// The agent tab the call names, if it names one.
    #[must_use]
    pub fn tab(&self) -> Option<&str> {
        match self {
            ToolCall::Read { tab, .. }
            | ToolCall::Close { tab }
            | ToolCall::Keys { tab, .. }
            | ToolCall::Show { tab }
            | ToolCall::Elements { tab, .. }
            | ToolCall::Activate { tab, .. }
            | ToolCall::Fill { tab, .. }
            | ToolCall::Screenshot { tab, .. }
            | ToolCall::Console { tab, .. }
            | ToolCall::Wait { tab, .. }
            | ToolCall::Inspect { tab, .. }
            | ToolCall::Press { tab, .. }
            | ToolCall::Hover { tab, .. }
            | ToolCall::Bookmarklet { tab, .. }
            | ToolCall::ApiRecord(RecordAction::Start { tab, .. }) => Some(tab),
            ToolCall::Open { tab, .. } => tab.as_deref(),
            ToolCall::Tabs
            | ToolCall::Plan { .. }
            | ToolCall::ApiFind { .. }
            | ToolCall::ApiCall { .. }
            | ToolCall::ApiBatch { .. }
            | ToolCall::ApiPropose { .. }
            | ToolCall::ApiRecord(RecordAction::Stop) => None,
        }
    }

    /// Whether the element list asked for is filtered (builtin-agent B2), which its intro says,
    /// and whether by a query, which reaches the whole page (agent-browser-parity P14).
    pub(super) fn filtered(&self) -> Filter {
        match self {
            ToolCall::Open { filters, .. }
            | ToolCall::Elements { filters, .. }
            | ToolCall::Activate { filters, .. }
            | ToolCall::Press { filters, .. }
            | ToolCall::Fill { filters, .. }
            | ToolCall::Hover { filters, .. } => {
                if filters.query.is_some() {
                    Filter::Query
                } else if filters.any() {
                    Filter::Kinds
                } else {
                    Filter::None
                }
            }
            _ => Filter::None,
        }
    }

    /// What a step asked for besides itself, `(elements, read)`: its element list (issue #584)
    /// and the overview of the page it leaves the tab on (lean-page-reading Design 13).
    pub(super) fn step_asked(&self) -> (bool, bool) {
        match self {
            ToolCall::Open { elements, read, .. }
            | ToolCall::Activate { elements, read, .. }
            | ToolCall::Press { elements, read, .. }
            | ToolCall::Fill { elements, read, .. } => (*elements, *read),
            ToolCall::Hover { elements, .. } => (*elements, false),
            ToolCall::Wait { more, .. } => (more.elements, more.read),
            _ => (false, false),
        }
    }

    /// The agent command and its `args`.
    #[must_use]
    pub fn command(&self) -> (&'static str, Value) {
        match self {
            ToolCall::Tabs => ("agent-tabs", object([])),
            ToolCall::Read {
                tab,
                format,
                max_chars,
                part,
                links,
            } => (
                "agent-read",
                read_command(tab, *format, *max_chars, part, *links),
            ),
            ToolCall::Open {
                url,
                tab,
                new_tab,
                elements,
                filters,
                read,
            } => {
                let mut args = BTreeMap::from([("url".to_string(), text(url))]);
                if let Some(tab) = tab {
                    args.insert("tab".into(), text(tab));
                }
                flag_into(&mut args, "new_tab", *new_tab);
                list_into(&mut args, *elements, filters);
                flag_into(&mut args, "read", *read);
                ("agent-open", Value::Object(args))
            }
            ToolCall::Close { tab } => ("agent-close", object([("tab", text(tab))])),
            ToolCall::Show { tab } => ("agent-show", object([("tab", text(tab))])),
            ToolCall::Elements { tab, filters, full } => {
                let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
                filters.insert_into(&mut args);
                flag_into(&mut args, "full", *full);
                ("agent-elements", Value::Object(args))
            }
            ToolCall::Activate { .. } | ToolCall::Press { .. } => element_step_command(self),
            ToolCall::Fill {
                tab,
                fields,
                submit,
                elements,
                filters,
                read,
            } => (
                "agent-fill",
                fill_command(tab, fields, submit.as_ref(), *elements, filters, *read),
            ),
            ToolCall::Keys { tab, keys, label } => {
                ("agent-keys", keys_command(tab, keys, label.as_deref()))
            }
            ToolCall::Screenshot {
                tab,
                labels,
                full,
                label,
                save_as,
            } => screenshot_command(tab, *labels, *full, label.as_deref(), save_as.as_deref()),
            ToolCall::Console {
                tab,
                since,
                filters,
            } => console_command(tab, *since, filters),
            ToolCall::Wait { .. } | ToolCall::Plan { .. } => wait_or_plan_command(self),
            ToolCall::Inspect { tab, label } => (
                "agent-inspect",
                object([("tab", text(tab)), ("label", text(label))]),
            ),
            ToolCall::Bookmarklet { tab, name } => (
                "agent-bookmarklet",
                object([("tab", text(tab)), ("name", text(name))]),
            ),
            ToolCall::Hover {
                tab,
                target,
                elements,
                filters,
            } => (
                "agent-hover",
                hover_command(tab, target.as_ref(), *elements, filters),
            ),
            ToolCall::ApiFind { .. }
            | ToolCall::ApiCall { .. }
            | ToolCall::ApiBatch { .. }
            | ToolCall::ApiPropose { .. } => api_command(self),
            ToolCall::ApiRecord(action) => ("agent-api-record", record_args(action)),
        }
    }
}

/// `agent-api-record`'s arguments (docs/specs/recorded-apis.md behaviour 46): the tool's own.
fn record_args(action: &RecordAction) -> Value {
    let mut args = BTreeMap::new();
    match action {
        RecordAction::Start { name, tab } => {
            args.insert("action".to_string(), text("start"));
            args.insert("name".to_string(), text(name));
            args.insert("tab".to_string(), text(tab));
        }
        RecordAction::Stop => {
            args.insert("action".to_string(), text("stop"));
        }
    }
    Value::Object(args)
}

/// A step's list (issue #584): `elements: true` and the list's own arguments when one is asked
/// for, nothing otherwise.
fn list_into(args: &mut BTreeMap<String, Value>, elements: bool, filters: &ListFilters) {
    if elements {
        flag_into(args, "elements", true);
        filters.insert_into(args);
    }
}

/// A click's command (mcp-forms F8) and a key's (agent-browser-parity P16): the tab, the label
/// and a key's key, then the list and the read after it, and a double-click's count (P17).
fn element_step_command(call: &ToolCall) -> (&'static str, Value) {
    let (command, tab, target, key, elements, filters, read, double) = match call {
        ToolCall::Activate {
            tab,
            target,
            elements,
            filters,
            read,
            double,
        } => (
            "agent-activate",
            tab,
            target.clone(),
            None,
            elements,
            filters,
            read,
            *double,
        ),
        ToolCall::Press {
            tab,
            target,
            key,
            elements,
            filters,
            read,
        } => (
            "agent-press",
            tab,
            target.clone(),
            Some(key),
            elements,
            filters,
            read,
            false,
        ),
        _ => unreachable!("element_step_command is called for a click or a key only"),
    };
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    target.insert_into(&mut args);
    if let Some(key) = key {
        args.insert("key".into(), text(key));
    }
    list_into(&mut args, *elements, filters);
    flag_into(&mut args, "read", *read);
    // agent-browser-parity P17: a double-click is sent as count 2, a single click without one.
    if double {
        args.insert("count".into(), Value::Number(2.0));
    }
    (command, Value::Object(args))
}

/// `agent-wait`'s arguments (agent-browser-parity behaviour 10, agent-browser-parity-2
/// behaviours 8 to 11): each one only when given, so that Vimma applies its own default timeout;
/// with `elements`, `hrefs` always, as a step's list sends it (`ListFilters::insert_into`).
fn wait_command(call: &ToolCall) -> (&'static str, Value) {
    let ToolCall::Wait {
        tab,
        text: wanted,
        query,
        timeout,
        more,
    } = call
    else {
        unreachable!("wait_command takes a wait")
    };
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    for (name, value) in [
        ("text", wanted),
        ("query", query),
        ("text_gone", &more.text_gone),
        ("query_gone", &more.query_gone),
        ("changes", &more.changes),
    ] {
        if let Some(v) = value {
            args.insert(name.into(), text(v));
        }
    }
    if let Some(t) = timeout {
        args.insert("timeout".into(), Value::Number(f64::from(*t)));
    }
    if more.elements {
        flag_into(&mut args, "elements", true);
        args.insert("hrefs".into(), Value::Bool(more.hrefs));
    }
    flag_into(&mut args, "read", more.read);
    ("agent-wait", Value::Object(args))
}

/// `agent-console`: its tab, the time after which entries count, and the filters given
/// (agent-browser-parity behaviour 11).
fn console_command(
    tab: &str,
    since: Option<u64>,
    filters: &ConsoleFilters,
) -> (&'static str, Value) {
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    if let Some(since) = since {
        args.insert("since".into(), Value::Number(exact_f64(since)));
    }
    filters.insert_into(&mut args);
    ("agent-console", Value::Object(args))
}

/// `agent-screenshot`: its tab, the flags that are true, and a label of the last element list
/// whose element alone it shows (agent-browser-parity behaviour 9).
fn screenshot_command(
    tab: &str,
    labels: bool,
    full: bool,
    label: Option<&str>,
    save_as: Option<&str>,
) -> (&'static str, Value) {
    let mut args = BTreeMap::from([("tab".to_string(), text(tab))]);
    flag_into(&mut args, "labels", labels);
    flag_into(&mut args, "full", full);
    if let Some(label) = label {
        args.insert("label".into(), text(label));
    }
    if let Some(name) = save_as {
        args.insert("save_as".into(), text(name));
    }
    ("agent-screenshot", Value::Object(args))
}

/// Adds `name: true` to an agent command's `args` when `on`: a false flag is left out.
fn flag_into(args: &mut BTreeMap<String, Value>, name: &str, on: bool) {
    if on {
        args.insert(name.into(), Value::Bool(true));
    }
}

fn cap_u32(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::test_support::*;
    use crate::mcp::{Action, Call, Era, Protocol, tool_result};

    #[test]
    fn every_tool_maps_to_its_agent_command() {
        let tab = || "12".to_string();
        for (call, name, command) in [
            (ToolCall::Tabs, "vimma_tabs", "agent-tabs"),
            (
                ToolCall::Read {
                    tab: tab(),
                    format: None,
                    max_chars: None,
                    part: ReadPart::Overview,
                    links: false,
                },
                "vimma_read_page",
                "agent-read",
            ),
            (
                ToolCall::Open {
                    url: "https://a.example/".into(),
                    tab: None,
                    new_tab: false,
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                },
                "vimma_open",
                "agent-open",
            ),
            (
                ToolCall::Close { tab: tab() },
                "vimma_close_tab",
                "agent-close",
            ),
            (
                ToolCall::Keys {
                    tab: tab(),
                    keys: "3j".into(),
                    label: None,
                },
                "vimma_keys",
                "agent-keys",
            ),
            (ToolCall::Show { tab: tab() }, "vimma_show", "agent-show"),
            (elements_of(&tab()), "vimma_elements", "agent-elements"),
            (
                ToolCall::Activate {
                    tab: tab(),
                    target: Target::Label("sd".into()),
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                    double: false,
                },
                "vimma_activate",
                "agent-activate",
            ),
            (
                ToolCall::Screenshot {
                    tab: tab(),
                    labels: false,
                    full: false,
                    label: None,
                    save_as: None,
                },
                "vimma_screenshot",
                "agent-screenshot",
            ),
            (
                ToolCall::Console {
                    tab: tab(),
                    since: None,
                    filters: ConsoleFilters::default(),
                },
                "vimma_console",
                "agent-console",
            ),
        ] {
            assert_eq!(call.name(), name);
            assert_eq!(call.command().0, command);
        }
    }

    #[test]
    fn commands_carry_their_calls_arguments() {
        let tab = || "12".to_string();
        assert_eq!(
            ToolCall::Read {
                tab: tab(),
                format: Some(Format::Text),
                max_chars: Some(5000),
                part: ReadPart::Whole,
                links: false,
            }
            .command()
            .1
            .to_string(),
            r#"{"format":"text","max_chars":5000,"tab":"12"}"#
        );
        assert_eq!(
            ToolCall::Open {
                url: "https://a.example/".into(),
                tab: Some(tab()),
                new_tab: false,
                elements: false,
                filters: ListFilters::default(),
                read: false,
            }
            .command()
            .1
            .to_string(),
            r#"{"tab":"12","url":"https://a.example/"}"#
        );
        assert_eq!(ToolCall::Tabs.command().1.to_string(), "{}");
        assert_eq!(
            ToolCall::Show { tab: tab() }.command().1.to_string(),
            r#"{"tab":"12"}"#
        );
    }

    /// lean-page-reading Design 9, 10: `agent-read` gets `overview: true` for a read with only a
    /// tab, nothing more for a format alone, and the part and `links` otherwise.
    #[test]
    fn a_read_asks_agent_read_for_its_part() {
        let read = |format, max_chars, part, links| {
            ToolCall::Read {
                tab: "12".into(),
                format,
                max_chars,
                part,
                links,
            }
            .command()
            .1
            .to_string()
        };
        assert_eq!(
            read(None, None, ReadPart::Overview, false),
            r#"{"overview":true,"tab":"12"}"#
        );
        assert_eq!(
            read(None, Some(600), ReadPart::Overview, false),
            r#"{"max_chars":600,"overview":true,"tab":"12"}"#
        );
        assert_eq!(
            read(Some(Format::Markdown), None, ReadPart::Whole, false),
            r#"{"format":"markdown","tab":"12"}"#
        );
        assert_eq!(
            read(None, None, ReadPart::Section("3".into()), true),
            r#"{"links":true,"section":"3","tab":"12"}"#
        );
        assert_eq!(
            read(
                Some(Format::Text),
                None,
                ReadPart::Find("price".into()),
                false
            ),
            r#"{"find":"price","format":"text","tab":"12"}"#
        );
        assert_eq!(
            read(None, Some(4000), ReadPart::Offset(8000), false),
            r#"{"max_chars":4000,"offset":8000,"tab":"12"}"#
        );
    }

    /// bookmarklets B12: a tab and a title become `agent-bookmarklet` with exactly those.
    #[test]
    fn the_bookmarklet_tool_sends_a_tab_and_a_title() {
        let call = ToolCall::Bookmarklet {
            tab: "12".into(),
            name: "Readability".into(),
        };
        assert_eq!(call.name(), "vimma_bookmarklet");
        let (command, args) = call.command();
        assert_eq!(command, "agent-bookmarklet");
        assert_eq!(args.to_string(), r#"{"name":"Readability","tab":"12"}"#);
    }

    #[test]
    fn tool_calls_become_agent_commands() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, name, tool) in [
            ("{}", "vimma_tabs", ToolCall::Tabs),
            (
                r#"{"tab":"12","format":"text","max_chars":5000}"#,
                "vimma_read_page",
                ToolCall::Read {
                    tab: "12".into(),
                    format: Some(Format::Text),
                    max_chars: Some(5000),
                    part: ReadPart::Whole,
                    links: false,
                },
            ),
            (
                r#"{"tab":12}"#,
                "vimma_read_page",
                ToolCall::Read {
                    tab: "12".into(),
                    format: None,
                    max_chars: None,
                    part: ReadPart::Overview,
                    links: false,
                },
            ),
            (
                r#"{"url":"HTTPS://docs.rs/serde"}"#,
                "vimma_open",
                ToolCall::Open {
                    url: "HTTPS://docs.rs/serde".into(),
                    tab: None,
                    new_tab: false,
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                },
            ),
            (
                r#"{"tab":"3"}"#,
                "vimma_close_tab",
                ToolCall::Close { tab: "3".into() },
            ),
            (
                r#"{"tab":"3","keys":"3j /pricing<CR> gg"}"#,
                "vimma_keys",
                ToolCall::Keys {
                    tab: "3".into(),
                    keys: "3j /pricing<CR> gg".into(),
                    label: None,
                },
            ),
            (
                r#"{"tab":"3"}"#,
                "vimma_show",
                ToolCall::Show { tab: "3".into() },
            ),
            (r#"{"tab":3}"#, "vimma_elements", elements_of("3")),
            (
                r#"{"tab":3,"label":"sdf"}"#,
                "vimma_activate",
                ToolCall::Activate {
                    tab: "3".into(),
                    target: Target::Label("sdf".into()),
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                    double: false,
                },
            ),
        ] {
            assert_eq!(
                handle(&mut p, &call_line(8, name, arguments)),
                Action::Call(Call {
                    id: Value::Number(8.0),
                    era: Era::Legacy,
                    tool,
                }),
                "{name} {arguments}"
            );
        }
    }

    #[test]
    fn calls_without_arguments_and_in_the_modern_era_are_calls() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        // Without arguments at all: vimma_tabs takes none.
        assert!(matches!(
            handle(
                &mut p,
                r#"{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"vimma_tabs"}}"#
            ),
            Action::Call(Call {
                tool: ToolCall::Tabs,
                ..
            })
        ));
        let line = modern(
            "tools/call",
            9,
            r#""name":"vimma_open","arguments":{"url":"https://a.example/"}"#,
        );
        assert!(matches!(
            handle(&mut p, &line),
            Action::Call(Call {
                era: Era::Modern,
                ..
            })
        ));
    }

    // mcp-forms F22, F23: a console read names its tab and, optionally, a time in ms since the
    // epoch; never an expression; anything else is a tool error that never reaches Vimma.
    #[test]
    fn console_calls_become_agent_commands() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (r#"{"tab":"12"}"#, r#"{"tab":"12"}"#),
            (r#"{"tab":12,"since":0}"#, r#"{"since":0,"tab":"12"}"#),
            (
                r#"{"tab":"12","since":1761000000000}"#,
                r#"{"since":1761000000000,"tab":"12"}"#,
            ),
            // agent-browser-parity behaviour 11: the words, how many, and which levels.
            (
                r#"{"tab":"12","pattern":"save failed","limit":5,"levels":["error","log"]}"#,
                r#"{"levels":["error","log"],"limit":5,"pattern":"save failed","tab":"12"}"#,
            ),
            (r#"{"tab":"12","limit":100}"#, r#"{"limit":100,"tab":"12"}"#),
            (
                r#"{"tab":"12","levels":["info"]}"#,
                r#"{"levels":["info"],"tab":"12"}"#,
            ),
            // agent-browser-parity P18: the requests that succeeded too.
            (
                r#"{"tab":"12","requests":"all"}"#,
                r#"{"requests":"all","tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_console", arguments))
            else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.command().0, "agent-console");
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let since = "since must be a whole number of milliseconds since the epoch";
        let limit = "limit must be a whole number from 1 to 100";
        let levels =
            "levels must be a list of \"error\", \"warn\", \"info\" and \"log\", each once";
        let pattern = "pattern must be 1 to 200 characters of one line";
        let requests = "requests must be \"all\"";
        for (arguments, says) in [
            ("{}", "tab must be a tab id"),
            (r#"{"tab":"12","since":-1}"#, since),
            (r#"{"tab":"12","since":1.5}"#, since),
            (r#"{"tab":"12","since":"1"}"#, since),
            (r#"{"tab":"12","since":9007199254740992}"#, since),
            (
                r#"{"tab":"12","expression":"document.cookie"}"#,
                "unknown argument \"expression\"",
            ),
            (r#"{"tab":"12","limit":0}"#, limit),
            (r#"{"tab":"12","limit":101}"#, limit),
            (r#"{"tab":"12","limit":1.5}"#, limit),
            (r#"{"tab":"12","limit":"5"}"#, limit),
            (r#"{"tab":"12","levels":[]}"#, levels),
            (r#"{"tab":"12","levels":["debug"]}"#, levels),
            (r#"{"tab":"12","levels":["log","log"]}"#, levels),
            (r#"{"tab":"12","levels":"error"}"#, levels),
            (r#"{"tab":"12","pattern":""}"#, pattern),
            (r#"{"tab":"12","pattern":"a\tb"}"#, pattern),
            (r#"{"tab":"12","pattern":5}"#, pattern),
            (r#"{"tab":"12","requests":"failed"}"#, requests),
            (r#"{"tab":"12","requests":"ALL"}"#, requests),
            (r#"{"tab":"12","requests":true}"#, requests),
            (r#"{"tab":"12","requests":["all"]}"#, requests),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_console", arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(
                t.starts_with("Vimma could not do it: the arguments were refused (")
                    && t.ends_with("): correct them and call vimma_console again."),
                "{t}"
            );
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // mcp-forms F18, F20: a screenshot names its tab and, optionally, whether to draw the labels;
    // a labels flag only when true; anything else is a tool error that never reaches Vimma.
    #[test]
    fn screenshot_calls_become_agent_commands() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (r#"{"tab":"12"}"#, r#"{"tab":"12"}"#),
            (r#"{"tab":12,"labels":false}"#, r#"{"tab":"12"}"#),
            (
                r#"{"tab":"12","labels":true}"#,
                r#"{"labels":true,"tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_screenshot", arguments))
            else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.command().0, "agent-screenshot");
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        for (arguments, says) in [
            ("{}", "tab must be a tab id"),
            (
                r#"{"tab":"12","labels":"yes"}"#,
                "labels must be true or false",
            ),
            (r#"{"tab":"12","rect":{}}"#, "unknown argument \"rect\""),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_screenshot", arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(
                t.starts_with("Vimma could not do it: the arguments were refused (")
                    && t.ends_with("): correct them and call vimma_screenshot again."),
                "{t}"
            );
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // mcp-forms F12, F15: vimma_fill is agent-fill, with the fields as given and submit as true
    // or a label.
    #[test]
    fn fill_maps_to_agent_fill() {
        let tab = || "12".to_string();
        let call = ToolCall::Fill {
            tab: tab(),
            fields: vec![FillField {
                target: Target::Label("sd".into()),
                value: FillValue::Text("x".into()),
            }],
            submit: None,
            elements: false,
            filters: ListFilters::default(),
            read: false,
        };
        assert_eq!(call.name(), "vimma_fill");
        assert_eq!(call.command().0, "agent-fill");
        assert_eq!(
            ToolCall::Fill {
                tab: tab(),
                fields: vec![
                    FillField {
                        target: Target::Label("sd".into()),
                        value: FillValue::Text("ada@example.com".into()),
                    },
                    FillField {
                        target: Target::Label("sf".into()),
                        value: FillValue::Flag(false),
                    },
                ],
                submit: Some(FillSubmit::Button("sg".into())),
                elements: false,
                filters: ListFilters::default(),
                read: false,
            }
            .command()
            .1
            .to_string(),
            r#"{"fields":[{"label":"sd","value":"ada@example.com"},{"label":"sf","value":false}],"submit":"sg","tab":"12"}"#
        );
        assert_eq!(
            ToolCall::Fill {
                tab: tab(),
                fields: vec![FillField {
                    target: Target::Label("sd".into()),
                    value: FillValue::Flag(true),
                }],
                submit: Some(FillSubmit::Form),
                elements: false,
                filters: ListFilters::default(),
                read: false,
            }
            .command()
            .1
            .to_string(),
            r#"{"fields":[{"label":"sd","value":true}],"submit":true,"tab":"12"}"#
        );
    }

    #[test]
    fn fill_calls_become_agent_commands() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, name, tool) in [
            (
                r#"{"tab":3,"fields":[{"label":"sd","value":"two\nlines"},{"label":"f","value":true}],"submit":true}"#,
                "vimma_fill",
                ToolCall::Fill {
                    tab: "3".into(),
                    fields: vec![
                        FillField {
                            target: Target::Label("sd".into()),
                            value: FillValue::Text("two\nlines".into()),
                        },
                        FillField {
                            target: Target::Label("f".into()),
                            value: FillValue::Flag(true),
                        },
                    ],
                    submit: Some(FillSubmit::Form),
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                },
            ),
            (
                r#"{"tab":"3","fields":[{"label":"sd","value":""}],"submit":"kl"}"#,
                "vimma_fill",
                ToolCall::Fill {
                    tab: "3".into(),
                    fields: vec![FillField {
                        target: Target::Label("sd".into()),
                        value: FillValue::Text(String::new()),
                    }],
                    submit: Some(FillSubmit::Button("kl".into())),
                    elements: false,
                    filters: ListFilters::default(),
                    read: false,
                },
            ),
        ] {
            assert_eq!(
                handle(&mut p, &call_line(8, name, arguments)),
                Action::Call(Call {
                    id: Value::Number(8.0),
                    era: Era::Legacy,
                    tool,
                }),
                "{name} {arguments}"
            );
        }
    }

    // The agent commands vimma-ctl mcp sends and the results it decodes are the shared v2
    // fixtures' (tests/contract/control/v2), which vimma-core's validator also runs.
    /// The arguments of the tool call a request fixture stands for. They are the command's own,
    /// but `overview`, which `vimma_read_page` asks for when the read has no part and no format
    /// (lean-page-reading Design 10) and does not take.
    fn tool_args(tool: &str, args: &Value) -> Value {
        let Value::Object(mut out) = args.clone() else {
            panic!("{args}")
        };
        if tool == "vimma_read_page" {
            out.remove("overview");
        }
        Value::Object(out)
    }

    /// What vimma-ctl sends for those arguments: for `vimma_read_page` the overview when they
    /// hold no part and no format; for an element list, `hrefs: false` unless they hold hrefs
    /// (lean-page-reading Design 12); and the fixture's own arguments otherwise.
    fn mcp_sends(tool: &str, args: &Value) -> Value {
        let Value::Object(mut out) = tool_args(tool, args) else {
            unreachable!()
        };
        let listed = tool == "vimma_elements" || out.get("elements") == Some(&Value::Bool(true));
        if listed && !out.contains_key("hrefs") {
            out.insert("hrefs".into(), Value::Bool(false));
        }
        if tool == "vimma_read_page"
            && !["section", "find", "offset", "format"]
                .iter()
                .any(|k| out.contains_key(*k))
        {
            out.insert("overview".into(), Value::Bool(true));
        }
        Value::Object(out)
    }

    /// One request fixture's tool call: it reaches Vimma as the fixture's command and args, its
    /// invalid twin never does, and its responses (with `responses`) decode, the invalid one as
    /// a tool error. Returns the fixture's command.
    fn fixture_maps(p: &mut Protocol, name: &str, tool: &str, responses: bool) -> String {
        let request = v2_fixture(&format!("request-{name}.valid.json"));
        let message = request.get("message").unwrap();
        let command = match message.get("command") {
            Some(Value::String(c)) => c.clone(),
            _ => panic!("{name}: no command"),
        };
        let args = message.get("args").unwrap();
        let Action::Call(call) = handle(p, &call_line(1, tool, &tool_args(tool, args).to_string()))
        else {
            panic!("{name}: not a call");
        };
        assert_eq!(
            call.tool.command(),
            (command.as_str(), mcp_sends(tool, args)),
            "{name}"
        );
        let invalid = v2_fixture(&format!("request-{name}.invalid.json"));
        let bad_args = invalid.get("message").unwrap().get("args").unwrap();
        assert!(
            matches!(
                handle(p, &call_line(1, tool, &bad_args.to_string())),
                Action::Reply(_)
            ),
            "{name}: the invalid fixture's args never reach Vimma"
        );
        if !responses {
            return command;
        }
        for (validity, is_error) in [("valid", false), ("invalid", true)] {
            let response = v2_fixture(&format!("response-{name}.{validity}.json"));
            let result = response.get("message").unwrap().get("result").unwrap();
            let r = tool_result(&call, Ok(result));
            let flagged = r.get("result").unwrap().get("isError") == Some(&Value::Bool(true));
            assert_eq!(flagged, is_error, "{name} {validity}: {r}");
        }
        command
    }

    #[test]
    fn agent_command_fixtures_match_what_mcp_sends_and_decodes() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (command, tool) in [
            ("agent-tabs", "vimma_tabs"),
            ("agent-read", "vimma_read_page"),
            ("agent-open", "vimma_open"),
            ("agent-close", "vimma_close_tab"),
            ("agent-keys", "vimma_keys"),
            ("agent-elements", "vimma_elements"),
            ("agent-activate", "vimma_activate"),
            ("agent-fill", "vimma_fill"),
            ("agent-screenshot", "vimma_screenshot"),
            ("agent-console", "vimma_console"),
            ("agent-hover", "vimma_hover"),
            // docs/specs/agent-browser-parity.md behaviour 10.
            ("agent-wait", "vimma_wait"),
            // docs/specs/agent-browser-parity.md P22.
            ("agent-inspect", "vimma_inspect"),
            // docs/specs/agent-browser-parity.md P23.
            ("agent-plan", "vimma_plan"),
            // docs/specs/agent-browser-parity.md P16.
            ("agent-press", "vimma_press"),
            // docs/specs/agent-apis.md behaviours 10, 11 and 22.
            ("agent-api-find", "vimma_api_find"),
            ("agent-api-call", "vimma_api_call"),
            ("agent-api-propose", "vimma_api_propose"),
            // recorded-apis behaviours 46 to 52: a start, answered, and a stop with its counts.
            ("agent-api-record", "vimma_api_record"),
        ] {
            // The tools take the agent commands' own argument names.
            assert_eq!(fixture_maps(&mut p, command, tool, true), command);
        }
        // Issue #584: the steps that return an element list, and the full-size screenshot.
        for (name, tool, responses) in [
            ("agent-activate-elements", "vimma_activate", true),
            ("agent-open-elements", "vimma_open", true),
            ("agent-screenshot-full", "vimma_screenshot", false),
            // agent-browser-parity behaviour 9: an image of one element, named by its label.
            ("agent-screenshot-label", "vimma_screenshot", true),
            // agent-speed S4: the filters, and a compact list naming the labels it left out.
            ("agent-elements-filters", "vimma_elements", true),
            ("agent-open-filters", "vimma_open", false),
            // docs/specs/hover.md decision 9: a release, and whether there was a hover to end.
            ("agent-hover-release", "vimma_hover", true),
            // agent-apis behaviours 9 and 10: the services, and one operation's signature.
            ("agent-api-find-list", "vimma_api_find", true),
            ("agent-api-find-signature", "vimma_api_find", true),
            // recorded-apis behaviours 5, 15 and 16: a proposal of a recording, its ids, and
            // the find of a seen list.
            ("agent-api-propose-recorded", "vimma_api_propose", true),
            ("agent-api-propose-recorded-ids", "vimma_api_propose", false),
            ("agent-api-propose-recorded-id", "vimma_api_propose", false),
            ("agent-api-find-recorded", "vimma_api_find", true),
            ("agent-api-find-recorded-operations", "vimma_api_find", true),
            ("agent-api-record-stop", "vimma_api_record", true),
            // agent-apis behaviour 21: a page tool's result naming the API set up for its site.
            ("agent-read-api", "vimma_read_page", true),
            // lean-page-reading Design 1 to 6, 10: the overview, which a read with only a tab
            // asks for, and a section with its links.
            ("agent-read-overview", "vimma_read_page", true),
            ("agent-read-part", "vimma_read_page", true),
            // lean-page-reading Design 12: a list with its links' hrefs, as an agent asks for it.
            ("agent-elements-hrefs", "vimma_elements", false),
            // lean-page-reading Design 13: a step that reads the page it leaves the tab on.
            ("agent-activate-read", "vimma_activate", true),
            ("agent-open-read", "vimma_open", true),
        ] {
            fixture_maps(&mut p, name, tool, responses);
        }
        let cancel = v2_fixture("request-agent-cancel.valid.json");
        assert_eq!(
            crate::protocol::request_named(7, "agent-cancel", object([("id", Value::Number(4.0))])),
            *cancel.get("message").unwrap()
        );
    }

    // Issue #1336: no tool's result carries structuredContent, which Claude Code shows the
    // model in place of the text (and so in place of the untrusted header and the list).
    #[test]
    fn no_tool_result_carries_structured_content() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (request, response, tool) in [
            ("agent-tabs", "agent-tabs", "vimma_tabs"),
            ("agent-read", "agent-read", "vimma_read_page"),
            ("agent-open", "agent-open", "vimma_open"),
            ("agent-open-elements", "agent-open-elements", "vimma_open"),
            ("agent-close", "agent-close", "vimma_close_tab"),
            ("agent-keys", "agent-keys", "vimma_keys"),
            ("agent-keys", "agent-keys-links", "vimma_keys"),
            ("agent-show", "agent-show", "vimma_show"),
            ("agent-elements", "agent-elements", "vimma_elements"),
            (
                "agent-elements-filters",
                "agent-elements-filters",
                "vimma_elements",
            ),
            ("agent-activate", "agent-activate", "vimma_activate"),
            (
                "agent-activate-elements",
                "agent-activate-elements",
                "vimma_activate",
            ),
            ("agent-fill", "agent-fill", "vimma_fill"),
            ("agent-screenshot", "agent-screenshot", "vimma_screenshot"),
            ("agent-console", "agent-console", "vimma_console"),
            (
                "agent-bookmarklet",
                "agent-bookmarklet",
                "vimma_bookmarklet",
            ),
            ("agent-hover", "agent-hover", "vimma_hover"),
            ("agent-hover-release", "agent-hover-release", "vimma_hover"),
            ("agent-wait", "agent-wait", "vimma_wait"),
            ("agent-inspect", "agent-inspect", "vimma_inspect"),
            ("agent-api-find", "agent-api-find", "vimma_api_find"),
            (
                "agent-api-find-list",
                "agent-api-find-list",
                "vimma_api_find",
            ),
            (
                "agent-api-find-signature",
                "agent-api-find-signature",
                "vimma_api_find",
            ),
            ("agent-api-call", "agent-api-call", "vimma_api_call"),
            (
                "agent-api-propose",
                "agent-api-propose",
                "vimma_api_propose",
            ),
            ("agent-read-api", "agent-read-api", "vimma_read_page"),
        ] {
            let request = v2_fixture(&format!("request-{request}.valid.json"));
            let args = request.get("message").unwrap().get("args").unwrap();
            let Action::Call(call) = handle(&mut p, &call_line(1, tool, &args.to_string())) else {
                panic!("{request}: not a call");
            };
            let response = v2_fixture(&format!("response-{response}.valid.json"));
            let result = response.get("message").unwrap().get("result").unwrap();
            let r = tool_result(&call, Ok(result));
            let out = r.get("result").unwrap();
            assert!(out.get("isError").is_none(), "{response}: {r}");
            assert!(out.get("structuredContent").is_none(), "{response}: {r}");
        }
    }
}
