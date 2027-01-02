/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! Each tool's arguments, checked as vimma-core checks them before anything reaches Vimma.

use super::types::{
    ApiItem, ConsoleFilters, FillField, FillSubmit, FillValue, Format, JsonBody, JsonObject,
    ListFilters, Match, ReadPart, RecordAction, Target, ToolCall, WaitMore,
};
use super::{MAX_COUNT, MAX_KEYS, MAX_QUERY, MAX_READ_CHARS, MAX_URL, text};
use crate::json::Value;
use std::collections::BTreeMap;

/// vimma-core's `ELEMENT_KINDS`: what an element list says an element is (mcp-forms F5); `hover`
/// only when a list's kinds ask for it (docs/specs/hover.md decision 10); entries and widgets
/// with their role (docs/specs/agent-browser-parity-2.md behaviour 4); `region` only when a
/// list's kinds ask for it (behaviour 12).
pub(super) const ELEMENT_KINDS: [&str; 14] = [
    "link", "button", "field", "checkbox", "radio", "select", "click", "hover", "option", "tab",
    "menuitem", "slider", "widget", "region",
];

/// vimma-core's `MATCH_KINDS`: the kinds a match may name, every element kind but `region`, since
/// nothing acts on a region (docs/specs/agent-act-by-match.md decision 26).
pub(super) const MATCH_KINDS: [&str; 13] = [
    "link", "button", "field", "checkbox", "radio", "select", "click", "hover", "option", "tab",
    "menuitem", "slider", "widget",
];

/// vimma-core's `ELEMENT_ROLES`: the roles an entry's or a widget's line may name, by its kind
/// (agent-browser-parity-2 decision 17); every other kind names none.
pub(super) fn element_roles(kind: &str) -> Option<&'static [&'static str]> {
    match kind {
        "option" => Some(&["option", "treeitem"]),
        "tab" => Some(&["tab"]),
        "menuitem" => Some(&["menuitem"]),
        "slider" => Some(&["slider"]),
        "widget" => Some(&[
            "listbox",
            "menu",
            "menubar",
            "tablist",
            "tree",
            "radiogroup",
            "combobox",
        ]),
        _ => None,
    }
}

/// The longest `query` of an element list, in code points (builtin-agent B2).
pub(super) const MAX_LIST_QUERY: u16 = 200;

/// Text of one line for Vimma to match (a list's `query`, a wait's `text`), as vimma-core's
/// `isMatchText`: 1 to 200 characters, not blank, no tab, control or invisible character.
fn match_text(q: &str) -> bool {
    !q.trim().is_empty()
        && q.chars().count() <= usize::from(MAX_LIST_QUERY)
        && !q.chars().any(|c| c == '\t' || keys_control(c))
}

/// The element a step names (docs/specs/agent-act-by-match.md behaviours 1 and 2): a label, or a
/// match of `query`, one line of words, and `kind`, one of [`MATCH_KINDS`]; exactly one of the
/// two. `who` names the call or the field in the refusal.
fn target_arg(holder: &BTreeMap<String, Value>, who: &str) -> Result<Target, String> {
    match (holder.get("label"), holder.get("match")) {
        (Some(label), None) => label_arg(Some(label)).map(Target::Label),
        (None, Some(m)) => match_arg(m).map(Target::Match),
        (Some(_), Some(_)) => Err(format!("{who} takes a label or a match, not both")),
        (None, None) => Err(format!("{who} needs a label or a match")),
    }
}

fn match_arg(m: &Value) -> Result<Match, String> {
    let shape = || {
        format!(
            "match must be an object with query, 1 to {MAX_LIST_QUERY} characters of one line, \
             and kind, one of {}",
            MATCH_KINDS.join(", ")
        )
    };
    let Value::Object(m) = m else {
        return Err(shape());
    };
    only(m, &["query", "kind"])?;
    if m.get("kind") == Some(&Value::String("region".into())) {
        return Err(format!(
            "match kind region names a figure, a table or an image, which nothing acts on: give \
             a kind of what can be acted on, one of {}",
            MATCH_KINDS.join(", ")
        ));
    }
    match (m.get("query"), m.get("kind")) {
        (Some(Value::String(query)), Some(Value::String(kind)))
            if match_text(query) && MATCH_KINDS.contains(&kind.as_str()) =>
        {
            Ok(Match {
                query: query.clone(),
                kind: kind.clone(),
            })
        }
        _ => Err(shape()),
    }
}

/// `query` and `kinds`, checked as vimma-core checks them; the browser checks again.
fn list_filters(arguments: &BTreeMap<String, Value>) -> Result<ListFilters, String> {
    let query = match arguments.get("query") {
        None => None,
        Some(Value::String(q)) if match_text(q) => Some(q.clone()),
        Some(_) => {
            return Err(format!(
                "query must be 1 to {MAX_LIST_QUERY} characters of one line"
            ));
        }
    };
    let kinds = match arguments.get("kinds") {
        None => None,
        Some(Value::Array(items)) if !items.is_empty() => {
            let mut kinds: Vec<String> = Vec::new();
            for item in items {
                match item {
                    Value::String(k)
                        if ELEMENT_KINDS.contains(&k.as_str()) && !kinds.contains(k) =>
                    {
                        kinds.push(k.clone());
                    }
                    _ => return Err(kinds_error()),
                }
            }
            Some(kinds)
        }
        Some(_) => return Err(kinds_error()),
    };
    let hrefs = flag_arg(arguments, "hrefs")?;
    Ok(ListFilters {
        query,
        kinds,
        hrefs,
    })
}

fn kinds_error() -> String {
    format!(
        "kinds must be distinct kinds of {}",
        ELEMENT_KINDS.join(", ")
    )
}

/// A step's filters: only with the element list it returns (issue #584).
fn step_filters(
    arguments: &BTreeMap<String, Value>,
    elements: bool,
) -> Result<ListFilters, String> {
    let filters = list_filters(arguments)?;
    if filters.any() && !elements {
        return Err("query and kinds come only with elements: true".into());
    }
    if arguments.contains_key("hrefs") && !elements {
        return Err("hrefs comes only with elements: true".into());
    }
    Ok(filters)
}

/// `vimma_elements`' arguments: a tab, its filters, and whether to list every line.
pub(super) fn elements_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["tab", "query", "kinds", "hrefs", "full"])?;
    let tab = tab_arg(arguments.get("tab"))?;
    let filters = list_filters(arguments)?;
    let full = flag_arg(arguments, "full")?;
    Ok(ToolCall::Elements { tab, filters, full })
}

pub(super) fn only(arguments: &BTreeMap<String, Value>, allowed: &[&str]) -> Result<(), String> {
    match arguments.keys().find(|k| !allowed.contains(&k.as_str())) {
        Some(key) => {
            let shown: String = key.chars().take(64).collect();
            Err(format!("unknown argument {}", text(&shown)))
        }
        None => Ok(()),
    }
}

/// A tab id: 1 to 20 digits, as a string or a non-negative integer.
pub(super) fn tab_arg(value: Option<&Value>) -> Result<String, String> {
    let bad = || "tab must be a tab id (1 to 20 digits) from vimma_tabs or vimma_open".to_string();
    let tab = match value {
        Some(Value::String(tab)) => tab.clone(),
        Some(n @ Value::Number(_)) => n.as_u64().ok_or_else(bad)?.to_string(),
        _ => return Err(bad()),
    };
    if tab.is_empty() || tab.len() > 20 || !tab.bytes().all(|b| b.is_ascii_digit()) {
        return Err(bad());
    }
    Ok(tab)
}

/// vimma-core's `DEFAULT_HINT_CHARS`: the characters of an element's label (mcp-forms F3).
pub(super) const LABEL_CHARS: &str = "asdfghjkl";

/// vimma-core's `isAgentLabel`: 1 to 3 of the hint characters, as `vimma_elements` labels.
pub(super) fn label_arg(value: Option<&Value>) -> Result<String, String> {
    match value {
        Some(Value::String(label))
            if (1..=3).contains(&label.len()) && label.chars().all(|c| LABEL_CHARS.contains(c)) =>
        {
            Ok(label.clone())
        }
        _ => Err(format!(
            "label must be 1 to 3 of the characters {LABEL_CHARS}, from vimma_elements"
        )),
    }
}

/// An optional true or false argument, false when absent.
fn flag_arg(arguments: &BTreeMap<String, Value>, name: &str) -> Result<bool, String> {
    match arguments.get(name) {
        None => Ok(false),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(format!("{name} must be true or false")),
    }
}

pub(super) fn activate_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab", "label", "match", "elements", "query", "kinds", "hrefs", "read", "count",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let target = target_arg(arguments, "vimma_activate")?;
    let elements = flag_arg(arguments, "elements")?;
    let filters = step_filters(arguments, elements)?;
    let read = flag_arg(arguments, "read")?;
    // agent-browser-parity P17: a double-click, and no other number of clicks.
    let double = match arguments.get("count").map(Value::as_u64) {
        None | Some(Some(1)) => false,
        Some(Some(2)) => true,
        Some(_) => {
            return Err("count must be 1 or 2: pass 2 for a double-click, or leave it out".into());
        }
    };
    Ok(ToolCall::Activate {
        tab,
        target,
        elements,
        filters,
        read,
        double,
    })
}

/// `vimma_hover`'s arguments (docs/specs/hover.md decision 9): a label, with the list after it
/// as after a click, or `release: true` alone. A false release is left out, as a false flag is.
pub(super) fn hover_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab", "label", "match", "release", "elements", "query", "kinds", "hrefs",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let release = flag_arg(arguments, "release")?;
    let named =
        usize::from(arguments.contains_key("label")) + usize::from(arguments.contains_key("match"));
    if named + usize::from(release) != 1 {
        return Err("vimma_hover takes a label, a match or release: true, one of them".into());
    }
    if release {
        if ["elements", "query", "kinds", "hrefs"]
            .iter()
            .any(|k| arguments.contains_key(*k))
        {
            return Err("a release takes no elements, query, kinds or hrefs".into());
        }
        return Ok(ToolCall::Hover {
            tab,
            target: None,
            elements: false,
            filters: ListFilters::default(),
        });
    }
    let target = target_arg(arguments, "vimma_hover")?;
    let elements = flag_arg(arguments, "elements")?;
    let filters = step_filters(arguments, elements)?;
    Ok(ToolCall::Hover {
        tab,
        target: Some(target),
        elements,
        filters,
    })
}

/// mcp-forms F14: at most this many fields a call, each value at most this many characters.
pub const MAX_FILL_FIELDS: usize = 32;
pub const MAX_FILL_VALUE: usize = 1024;

/// vimma-core's `FILL_INVISIBLE`: characters that draw nothing (format characters, line and
/// paragraph separators, variation selectors, fillers), so text hidden in them would pass the
/// question unseen (mcp-forms F14, security.md M27).
const FILL_INVISIBLE: [(u32, u32); 27] = [
    (0xAD, 0xAD),
    (0x34F, 0x34F),
    (0x600, 0x605),
    (0x61C, 0x61C),
    (0x6DD, 0x6DD),
    (0x70F, 0x70F),
    (0x890, 0x891),
    (0x8E2, 0x8E2),
    (0x115F, 0x1160),
    (0x17B4, 0x17B5),
    (0x180B, 0x180F),
    (0x200B, 0x200F),
    (0x2028, 0x202E),
    (0x2060, 0x206F),
    (0x3164, 0x3164),
    (0xFE00, 0xFE0F),
    (0xFEFF, 0xFEFF),
    (0xFFA0, 0xFFA0),
    (0xFFF0, 0xFFFB),
    (0x110BD, 0x110BD),
    (0x110CD, 0x110CD),
    (0x13430, 0x1343F),
    (0x1BCA0, 0x1BCA3),
    (0x1D173, 0x1D17A),
    (0xE0000, 0xE0FFF),
    // Control characters but the line break, as is_control has them.
    (0x0, 0x9),
    (0xB, 0x1F),
];

fn fill_char_ok(c: char) -> bool {
    let n = u32::from(c);
    !(0x7F..=0x9F).contains(&n) && !FILL_INVISIBLE.iter().any(|&(a, b)| (a..=b).contains(&n))
}

/// vimma-core's `isFillValue`: true, false, or a text within its limit with no control or
/// invisible character but a line break.
fn fill_value(value: Option<&Value>) -> Result<FillValue, String> {
    match value {
        Some(Value::Bool(b)) => Ok(FillValue::Flag(*b)),
        Some(Value::String(v))
            if v.chars().count() <= MAX_FILL_VALUE && v.chars().all(fill_char_ok) =>
        {
            Ok(FillValue::Text(v.clone()))
        }
        _ => Err(format!(
            "each field's value must be true, false (a checkbox or radio) or a text of at most \
             {MAX_FILL_VALUE} characters without control or invisible characters but line breaks"
        )),
    }
}

pub(super) fn fill_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab", "fields", "submit", "elements", "query", "kinds", "hrefs", "read",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let bad_list = || {
        format!(
            "fields must be a list of 1 to {MAX_FILL_FIELDS} fields, each {{\"label\": a label \
             from vimma_elements, \"value\": its value}}"
        )
    };
    let Some(Value::Array(list)) = arguments.get("fields") else {
        return Err(bad_list());
    };
    if list.is_empty() || list.len() > MAX_FILL_FIELDS {
        return Err(bad_list());
    }
    let mut fields: Vec<FillField> = Vec::with_capacity(list.len());
    for item in list {
        let Value::Object(f) = item else {
            return Err(bad_list());
        };
        only(f, &["label", "match", "value"])?;
        let target = target_arg(f, "each field")?;
        if fields.iter().any(|g| g.target == target) {
            return Err(match &target {
                Target::Label(label) => format!("fields must name each label once ({label} twice)"),
                Target::Match(_) => "fields must name each match once".to_string(),
            });
        }
        let value = fill_value(f.get("value"))?;
        fields.push(FillField { target, value });
    }
    let submit = match arguments.get("submit") {
        None => None,
        Some(Value::Bool(true)) => Some(FillSubmit::Form),
        Some(v @ Value::String(_)) => {
            Some(FillSubmit::Button(label_arg(Some(v)).map_err(|_| {
                "submit must be true or a submit button's label from vimma_elements".to_string()
            })?))
        }
        Some(_) => {
            return Err(
                "submit must be true or a submit button's label from vimma_elements".to_string(),
            );
        }
    };
    // docs/specs/agent-act-by-match.md decision 15: a match replaces the labels of the list
    // before it, so nothing else of the fill is named by a label.
    if fields.iter().any(|f| matches!(f.target, Target::Match(_)))
        && (fields.iter().any(|f| matches!(f.target, Target::Label(_)))
            || matches!(submit, Some(FillSubmit::Button(_))))
    {
        return Err(
            "a fill with a match names every field by a match, and submits with \
                    submit: true or not at all"
                .into(),
        );
    }
    let elements = flag_arg(arguments, "elements")?;
    let filters = step_filters(arguments, elements)?;
    let read = flag_arg(arguments, "read")?;
    Ok(ToolCall::Fill {
        tab,
        fields,
        submit,
        elements,
        filters,
        read,
    })
}

/// mcp-forms F18, F20: a tab, whether to draw the labels of its last element list, and whether
/// to take it at full size (issue #584); or a label of that list, whose element alone it shows
/// (agent-browser-parity behaviour 9), with labels those of the elements inside it
/// (agent-browser-parity-2 behaviour 20), never a selector or an area (P3).
pub(super) fn screenshot_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["tab", "labels", "full", "label", "save_as"])?;
    let tab = tab_arg(arguments.get("tab"))?;
    let labels = flag_arg(arguments, "labels")?;
    let full = flag_arg(arguments, "full")?;
    let label = match arguments.get("label") {
        None => None,
        some => Some(label_arg(some)?),
    };
    let save_as = match arguments.get("save_as") {
        None => None,
        Some(value) => Some(png_name_arg(value)?),
    };
    Ok(ToolCall::Screenshot {
        tab,
        labels,
        full,
        label,
        save_as,
    })
}

/// The largest time `since` takes: what a double holds exactly, as vimma-core's check.
pub(super) const MAX_SINCE: u64 = 9_007_199_254_740_991;

/// vimma-core's `CONSOLE_LEVELS`: the levels a console read may list (agent-browser-parity
/// behaviour 11).
pub(super) const CONSOLE_LEVELS: [&str; 4] = ["error", "warn", "info", "log"];

/// vimma-core's `CONSOLE_LIMIT_MAX`: the most entries a console read's `limit` asks for.
pub(super) const MAX_CONSOLE_LIMIT: u8 = 100;

/// mcp-forms F22, F23: a tab, and only entries after a time; never an expression. With the
/// filters of agent-browser-parity behaviour 11: words the entries must hold, at most how many,
/// which levels, and every request rather than the failed ones only (P18), checked as vimma-core
/// checks them; the browser checks again.
pub(super) fn console_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &["tab", "since", "pattern", "limit", "levels", "requests"],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let since = match arguments.get("since") {
        None => None,
        Some(n) => Some(
            n.as_u64()
                .filter(|n| *n <= MAX_SINCE)
                .ok_or("since must be a whole number of milliseconds since the epoch")?,
        ),
    };
    let pattern = match arguments.get("pattern") {
        None => None,
        Some(Value::String(p)) if match_text(p) => Some(p.clone()),
        Some(_) => {
            return Err(format!(
                "pattern must be 1 to {MAX_LIST_QUERY} characters of one line"
            ));
        }
    };
    let limit = match arguments.get("limit") {
        None => None,
        Some(n) => Some(
            n.as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .filter(|n| (1..=MAX_CONSOLE_LIMIT).contains(n))
                .ok_or(format!(
                    "limit must be a whole number from 1 to {MAX_CONSOLE_LIMIT}"
                ))?,
        ),
    };
    let levels_error = || {
        "levels must be a list of \"error\", \"warn\", \"info\" and \"log\", each once".to_string()
    };
    let levels = match arguments.get("levels") {
        None => None,
        Some(Value::Array(items)) if !items.is_empty() => {
            let mut levels: Vec<String> = Vec::new();
            for item in items {
                match item {
                    Value::String(l)
                        if CONSOLE_LEVELS.contains(&l.as_str()) && !levels.contains(l) =>
                    {
                        levels.push(l.clone());
                    }
                    _ => return Err(levels_error()),
                }
            }
            Some(levels)
        }
        Some(_) => return Err(levels_error()),
    };
    // agent-browser-parity P18: "all" adds the requests that did not fail; there is no other.
    let requests_all = match arguments.get("requests") {
        None => false,
        Some(Value::String(r)) if r == "all" => true,
        Some(_) => return Err("requests must be \"all\"".to_string()),
    };
    Ok(ToolCall::Console {
        tab,
        since,
        filters: ConsoleFilters {
            pattern,
            limit,
            levels,
            requests_all,
        },
    })
}

/// vimma-core's `AGENT_WAIT_FOR.maxS`: the longest a wait lasts, in seconds.
pub(super) const MAX_WAIT_S: u8 = 30;

/// One line of text a wait matches (`text`, `query`, `text_gone`, `query_gone`), when given.
fn wait_text_arg(
    arguments: &BTreeMap<String, Value>,
    name: &str,
) -> Result<Option<String>, String> {
    match arguments.get(name) {
        None => Ok(None),
        Some(Value::String(t)) if match_text(t) => Ok(Some(t.clone())),
        Some(_) => Err(format!(
            "{name} must be 1 to {MAX_LIST_QUERY} characters of one line"
        )),
    }
}

/// agent-browser-parity behaviour 10 and agent-browser-parity-2 behaviours 8 to 11: a tab, texts
/// and list queries to appear or go, a label of the agent's list to watch, a timeout of 1 to
/// 30 s, and the list and the read a step returns (decision 19); never a selector or a script
/// (P3, P8). The wait's `query` is a condition, so its list takes `hrefs` alone.
pub(crate) fn wait_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab",
            "text",
            "query",
            "text_gone",
            "query_gone",
            "changes",
            "timeout",
            "elements",
            "hrefs",
            "read",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let text = wait_text_arg(arguments, "text")?;
    let query = wait_text_arg(arguments, "query")?;
    let text_gone = wait_text_arg(arguments, "text_gone")?;
    let query_gone = wait_text_arg(arguments, "query_gone")?;
    let changes = match arguments.get("changes") {
        None => None,
        label => Some(label_arg(label)?),
    };
    if text.is_none()
        && query.is_none()
        && text_gone.is_none()
        && query_gone.is_none()
        && changes.is_none()
    {
        return Err("vimma_wait takes text, query, text_gone, query_gone or changes".into());
    }
    let timeout = match arguments.get("timeout") {
        None => None,
        Some(n) => Some(
            n.as_u64()
                .and_then(|n| u8::try_from(n).ok())
                .filter(|n| (1..=MAX_WAIT_S).contains(n))
                .ok_or(format!(
                    "timeout must be a whole number of seconds from 1 to {MAX_WAIT_S}"
                ))?,
        ),
    };
    let elements = flag_arg(arguments, "elements")?;
    if arguments.contains_key("hrefs") && !elements {
        return Err("hrefs comes only with elements: true".into());
    }
    let hrefs = flag_arg(arguments, "hrefs")?;
    let read = flag_arg(arguments, "read")?;
    Ok(ToolCall::Wait {
        tab,
        text,
        query,
        timeout,
        more: WaitMore {
            text_gone,
            query_gone,
            changes,
            elements,
            hrefs,
            read,
        },
    })
}

/// agent-browser-parity P22: a tab and a label of the agent's last `vimma_elements` list; never a
/// selector, an expression or a list of facts to read (P3, P8).
pub(super) fn inspect_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["tab", "label"])?;
    Ok(ToolCall::Inspect {
        tab: tab_arg(arguments.get("tab"))?,
        label: label_arg(arguments.get("label"))?,
    })
}

/// agent-browser-parity P16: the keys `vimma_press` sends, written as here, and no other: none
/// types text and none takes a modifier (vimma-core's `PRESS_KEYS`).
pub(crate) const PRESS_KEYS: [&str; 8] = [
    "Enter",
    "Escape",
    "Tab",
    "Space",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
];

/// agent-browser-parity P16: a tab, a label and one key of [`PRESS_KEYS`], with the list and the
/// overview after it as a click takes them; never text, a chord or a count.
pub(super) fn press_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab", "label", "match", "key", "elements", "query", "kinds", "hrefs", "read",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let target = target_arg(arguments, "vimma_press")?;
    let key = match arguments.get("key") {
        Some(Value::String(key)) if PRESS_KEYS.contains(&key.as_str()) => key.clone(),
        _ => return Err(format!("key must be one of {}", PRESS_KEYS.join(", "))),
    };
    let elements = flag_arg(arguments, "elements")?;
    let filters = step_filters(arguments, elements)?;
    let read = flag_arg(arguments, "read")?;
    Ok(ToolCall::Press {
        tab,
        target,
        key,
        elements,
        filters,
        read,
    })
}

/// The longest task of a plan, in characters (vimma-core's `MAX_PLAN_TASK`).
pub(super) const MAX_PLAN_TASK: usize = 120;
/// The most sites a plan names (vimma-core's `MAX_PLAN_SITES`).
pub(super) const MAX_PLAN_SITES: usize = 10;
/// The longest host name of a plan's sites, in characters (vimma-core's `MAX_PLAN_HOST`).
const MAX_PLAN_HOST: usize = 253;

/// agent-browser-parity P23: a task in one line and 1 to 10 host names; nothing that asks for a
/// grant or an allowance. The browser reads each host and asks every time.
pub(super) fn plan_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["task", "sites"])?;
    let task = match arguments.get("task") {
        Some(Value::String(t))
            if !t.trim().is_empty()
                && t.chars().count() <= MAX_PLAN_TASK
                && !t.chars().any(|c| c == '\t' || keys_control(c)) =>
        {
            t.clone()
        }
        _ => {
            return Err(format!(
                "task must be one line of 1 to {MAX_PLAN_TASK} characters"
            ));
        }
    };
    let sites = match arguments.get("sites") {
        Some(Value::Array(items)) if (1..=MAX_PLAN_SITES).contains(&items.len()) => items
            .iter()
            .map(|h| match h {
                Value::String(h) if !h.is_empty() && h.chars().count() <= MAX_PLAN_HOST => {
                    Some(h.clone())
                }
                _ => None,
            })
            .collect::<Option<Vec<_>>>(),
        _ => None,
    }
    .ok_or(format!(
        "sites must be a list of 1 to {MAX_PLAN_SITES} host names, such as \"shop.example\""
    ))?;
    Ok(ToolCall::Plan { task, sites })
}

/// The longest bookmark title `vimma_bookmarklet` takes, in characters (vimma-core's
/// `MAX_BOOKMARKLET_NAME`).
pub(super) const MAX_BOOKMARKLET_NAME: usize = 1024;

/// bookmarklets B12: a tab and a bookmark's title; never a URL or script.
pub(super) fn bookmarklet_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["tab", "name"])?;
    let tab = tab_arg(arguments.get("tab"))?;
    let name = match arguments.get("name") {
        Some(Value::String(name))
            if !name.is_empty() && name.chars().count() <= MAX_BOOKMARKLET_NAME =>
        {
            name.clone()
        }
        _ => {
            return Err(format!(
                "name must be a bookmarklet's title, 1 to {MAX_BOOKMARKLET_NAME} characters"
            ));
        }
    };
    Ok(ToolCall::Bookmarklet { tab, name })
}

/// vimma-core's `API_SERVICE`: a service's name in apis/ (agent-apis behaviour 2).
fn is_api_service(s: &str) -> bool {
    let mut chars = s.chars();
    s.len() <= 32
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// vimma-core's `API_OPERATION`: an operation id as the converter keeps one.
fn is_api_operation(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_./:-".contains(c))
}

/// The longest find query, in UTF-16 code units as vimma-core counts them (`MAX_API_QUERY`).
const MAX_API_QUERY: usize = 200;
/// Fields one call may name, and characters in one (vimma-core's `MAX_API_FIELDS`,
/// `MAX_API_FIELD_CHARS`).
const MAX_API_FIELDS: usize = 50;
const MAX_API_FIELD_CHARS: usize = 200;
/// The largest `max_chars` of a call (vimma-core's `MAX_API_CHARS`).
const MAX_API_CHARS: u64 = 500_000;
/// The longest `spec` or `base` a proposal takes (vimma-core's `MAX_API_ADDRESS`).
const MAX_API_ADDRESS: usize = 2048;
/// A proposal's longest `purpose` in characters, its most `only` entries and the longest entry
/// in UTF-16 code units (vimma-core's `MAX_API_PURPOSE`, `MAX_API_ONLY`, `MAX_API_ONLY_CHARS`).
const MAX_API_PURPOSE: usize = 120;
const MAX_API_ONLY: usize = 16;
const MAX_API_ONLY_CHARS: usize = 200;
/// The fewest and most seen operations a proposal of a recording names, and an id's longest
/// (vimma-core's `MIN_PROPOSED_IDS`, `MAX_PROPOSED_IDS` and `RECORDED_ID`).
const MIN_RECORDED_IDS: usize = 1;
const MAX_RECORDED_IDS: usize = 20;
const MAX_RECORDED_ID_CHARS: usize = 100;

/// vimma-core's `PRINTABLE_LINE`: no tab or other control, format character, line or paragraph
/// separator, so the text stays one line wherever Vimma shows it.
fn is_printable_line(s: &str) -> bool {
    !s.is_empty()
        && !s
            .chars()
            .any(|c| c == '\t' || keys_control(c) || is_format(c))
}

const SERVICE_TEXT: &str =
    "service must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter";
const OPERATION_TEXT: &str =
    "operation must be an operation id of 1 to 100 letters, digits and _ . / : -";

fn api_service_arg(value: Option<&Value>) -> Result<String, String> {
    match value {
        Some(Value::String(s)) if is_api_service(s) => Ok(s.clone()),
        _ => Err(SERVICE_TEXT.into()),
    }
}

fn api_operation_arg(value: Option<&Value>) -> Result<String, String> {
    match value {
        Some(Value::String(s)) if is_api_operation(s) => Ok(s.clone()),
        _ => Err(OPERATION_TEXT.into()),
    }
}

/// Unicode's format characters (`\p{Cf}`, Unicode 16), which vimma-core's `isApiQuery` refuses;
/// Rust's standard library has no general-category test.
fn is_format(c: char) -> bool {
    matches!(
        c,
        '\u{ad}'
            | '\u{600}'..='\u{605}'
            | '\u{61c}'
            | '\u{6dd}'
            | '\u{70f}'
            | '\u{890}'..='\u{891}'
            | '\u{8e2}'
            | '\u{180e}'
            | '\u{200b}'..='\u{200f}'
            | '\u{2028}'..='\u{202e}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206f}'
            | '\u{feff}'
            | '\u{fff9}'..='\u{fffb}'
            | '\u{110bd}'
            | '\u{110cd}'
            | '\u{13430}'..='\u{1343f}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0001}'
            | '\u{e0020}'..='\u{e007f}'
    )
}

/// `vimma_api_find`'s arguments (agent-apis behaviours 9 and 10): nothing, or a service with a
/// query or an operation id; never an address, since services come from apis/ alone.
pub(super) fn api_find_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["service", "query", "operation"])?;
    let service = match arguments.get("service") {
        None => None,
        v => Some(api_service_arg(v)?),
    };
    let query = match arguments.get("query") {
        None => None,
        Some(Value::String(q))
            if !q.is_empty()
                && q.encode_utf16().count() <= MAX_API_QUERY
                && !q
                    .chars()
                    .any(|c| c == '\t' || keys_control(c) || is_format(c)) =>
        {
            Some(q.clone())
        }
        Some(_) => {
            return Err(format!(
                "query must be 1 to {MAX_API_QUERY} characters without control characters"
            ));
        }
    };
    let operation = match arguments.get("operation") {
        None => None,
        v => Some(api_operation_arg(v)?),
    };
    match (&service, &query, &operation) {
        (_, Some(_), Some(_)) => {
            Err("vimma_api_find takes a query or an operation, not both".into())
        }
        (Some(_), None, None) => Err("a service takes a query or an operation".into()),
        (None, Some(_), _) | (None, _, Some(_)) => {
            Err("a query or an operation needs a service".into())
        }
        _ => Ok(ToolCall::ApiFind {
            service,
            query,
            operation,
        }),
    }
}

/// `vimma_api_call`'s arguments (agent-apis behaviour 11, decision 8): a service, an operation,
/// its parameters as an object and its body as an object or a list of objects, the fields to
/// keep and a cap; never a method, an address or a header. What `args` and `body` may hold is the browser's check, against the operation.
pub(super) fn api_call_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "service",
            "operation",
            "args",
            "body",
            "calls",
            "fields",
            "max_chars",
            "save_as",
        ],
    )?;
    let service = api_service_arg(arguments.get("service"))?;
    // docs/specs/agent-export.md decision 12: one read's reply, never a batch's.
    if arguments.contains_key("save_as") && arguments.contains_key("calls") {
        return Err("save_as saves one read's reply: it cannot go with calls".into());
    }
    let save_as = save_as_arg(arguments.get("save_as"))?;
    let batch = match arguments.get("calls") {
        None => None,
        // agent-apis behaviour 38: the batch's items replace operation, args and body.
        Some(_)
            if ["operation", "args", "body"]
                .iter()
                .any(|k| arguments.contains_key(*k)) =>
        {
            return Err("calls replaces operation, args and body: send one or the other".into());
        }
        Some(calls) => Some(api_calls_arg(calls)?),
    };
    let (operation, args, body) = match batch {
        Some(_) => (String::new(), None, None),
        None => (
            api_operation_arg(arguments.get("operation"))?,
            object_arg(arguments, "args", "args must be an object of parameters")?,
            body_arg(arguments)?,
        ),
    };
    let fields = match arguments.get("fields") {
        None => None,
        Some(Value::Array(items)) if items.len() <= MAX_API_FIELDS => {
            let mut fields = Vec::with_capacity(items.len());
            for item in items {
                match item {
                    Value::String(f)
                        if (1..=MAX_API_FIELD_CHARS).contains(&f.len())
                            && f.bytes().all(|b| (0x20..=0x7e).contains(&b)) =>
                    {
                        fields.push(f.clone());
                    }
                    _ => return Err(fields_error()),
                }
            }
            Some(fields)
        }
        Some(_) => return Err(fields_error()),
    };
    let max_chars = match arguments.get("max_chars") {
        None => None,
        Some(n) => Some(
            n.as_u64()
                .filter(|n| (1..=MAX_API_CHARS).contains(n))
                .ok_or_else(|| format!("max_chars must be an integer from 1 to {MAX_API_CHARS}"))?,
        ),
    };
    if let Some(calls) = batch {
        return Ok(ToolCall::ApiBatch {
            service,
            calls,
            fields,
            max_chars,
        });
    }
    Ok(ToolCall::ApiCall {
        service,
        operation,
        args,
        body,
        fields,
        max_chars,
        save_as,
    })
}

/// The longest `save_as` in characters (vimma-core's `MAX_SAVE_NAME`).
const MAX_SAVE_NAME: usize = 100;

/// `save_as` (docs/specs/agent-export.md behaviour 13): a base name ending in `.csv` or
/// `.json`, with no path separator and no leading dot. Vimma checks the rest of `vimma_save`'s
/// rules (behaviour 6) before anything is asked.
fn save_as_arg(value: Option<&Value>) -> Result<Option<String>, String> {
    let Some(value) = value else {
        return Ok(None);
    };
    match value {
        // In lower case, as vimma-core's check: `PETS.CSV` is refused there too.
        Value::String(name)
            if (1..=MAX_SAVE_NAME).contains(&name.chars().count())
                && std::path::Path::new(name)
                    .extension()
                    .is_some_and(|e| e == "csv" || e == "json")
                && !name.starts_with('.')
                && !name.contains(['/', '\\']) =>
        {
            Ok(Some(name.clone()))
        }
        _ => Err("save_as must be a file name ending in .csv or .json".into()),
    }
}

/// Characters a file name must not hold besides controls and whitespace: the format characters
/// (general category Cf: bidi controls, zero-width characters, the soft hyphen, tag characters)
/// that make a file manager show a name other than it is, and the fillers that draw nothing, as
/// vimma-core's `NAME_HIDDEN`. A first check: Vimma checks the name again with `\p{Cf}`.
fn hidden_in_name(c: char) -> bool {
    c.is_control()
        || (c.is_whitespace() && c != ' ')
        || matches!(
            c,
            '\u{00ad}'
                | '\u{061c}'
                | '\u{115f}'
                | '\u{1160}'
                | '\u{180e}'
                | '\u{200b}'..='\u{200f}'
                | '\u{202a}'..='\u{202e}'
                | '\u{2060}'..='\u{206f}'
                | '\u{2800}'
                | '\u{3164}'
                | '\u{feff}'
                | '\u{ffa0}'
                | '\u{fff9}'..='\u{fffb}'
                | '\u{0600}'..='\u{0605}'
                | '\u{06dd}'
                | '\u{070f}'
                | '\u{0890}'..='\u{0891}'
                | '\u{08e2}'
                | '\u{110bd}'
                | '\u{110cd}'
                | '\u{13430}'..='\u{1343f}'
                | '\u{1bca0}'..='\u{1bca3}'
                | '\u{1d173}'..='\u{1d17a}'
                | '\u{e0001}'
                | '\u{e0020}'..='\u{e007f}'
        )
}

/// `save_as` on `vimma_screenshot` (agent-browser-parity P19): a base name of at most 100
/// characters and 200 bytes ending in `.png`, in lower case, with no path separator, no leading
/// dot, dash or space, and no hidden character. Vimma checks it again under `vimma_save`'s rules
/// (agent-export behaviour 6) before anything is asked, and chooses the folder itself.
fn png_name_arg(value: &Value) -> Result<String, String> {
    match value {
        Value::String(name)
            if (5..=MAX_SAVE_NAME).contains(&name.chars().count())
                && name.len() <= 200
                && std::path::Path::new(name)
                    .extension()
                    .is_some_and(|e| e == "png")
                && !name.starts_with(['.', '-', ' '])
                && !name.contains(['/', '\\'])
                && !name.contains("  ")
                && !name.ends_with(" .png")
                && !name.chars().any(hidden_in_name) =>
        {
            Ok(name.clone())
        }
        _ => Err("save_as must be a file name ending in .png".into()),
    }
}

/// An optional argument that must be a JSON object.
fn object_arg(
    arguments: &BTreeMap<String, Value>,
    name: &str,
    says: &str,
) -> Result<Option<JsonObject>, String> {
    match arguments.get(name) {
        None => Ok(None),
        Some(Value::Object(o)) => Ok(Some(JsonObject(o.clone()))),
        Some(_) => Err(says.to_string()),
    }
}

/// An optional `body`: a JSON object, or a list of JSON objects (vimma-core's `isApiBody`), for
/// an operation whose page sends a list (recorded-apis decision 53); whether the operation takes
/// it, and how many elements, is the browser's check.
fn body_arg(arguments: &BTreeMap<String, Value>) -> Result<Option<JsonBody>, String> {
    let says = || "body must be an object, or a list of objects".to_string();
    match arguments.get("body") {
        None => Ok(None),
        Some(Value::Object(o)) => Ok(Some(JsonBody::Object(JsonObject(o.clone())))),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| match item {
                Value::Object(o) => Ok(JsonObject(o.clone())),
                _ => Err(says()),
            })
            .collect::<Result<Vec<_>, _>>()
            .map(|list| Some(JsonBody::List(list))),
        Some(_) => Err(says()),
    }
}

/// The fewest and the most writes of a batch (vimma-core's `MIN_API_CALLS`, `MAX_API_CALLS`).
const MIN_API_CALLS: usize = 2;
const MAX_API_CALLS: usize = 20;

/// A batch's `calls` (agent-apis behaviour 38, vimma-core's `checkApiCalls`): 2 to 20 objects,
/// each an operation with its `args` and `body`. Whether each is a write of the service is
/// Vimma's check, against the service's index.
fn api_calls_arg(calls: &Value) -> Result<Vec<ApiItem>, String> {
    let Value::Array(items) = calls else {
        return Err(calls_size_error());
    };
    if !(MIN_API_CALLS..=MAX_API_CALLS).contains(&items.len()) {
        return Err(calls_size_error());
    }
    let mut out = Vec::with_capacity(items.len());
    for (i, item) in items.iter().enumerate() {
        let Value::Object(item) = item else {
            return Err(format!(
                "calls[{i}] must be an object with an operation, and its args and body"
            ));
        };
        if let Some(key) = item
            .keys()
            .find(|k| !["operation", "args", "body"].contains(&k.as_str()))
        {
            let shown: String = key.chars().take(64).collect();
            return Err(format!(
                "unknown argument {}",
                text(&format!("calls[{i}].{shown}"))
            ));
        }
        let operation =
            api_operation_arg(item.get("operation")).map_err(|e| format!("calls[{i}].{e}"))?;
        let args = object_arg(item, "args", "args must be an object of parameters")
            .map_err(|e| format!("calls[{i}].{e}"))?;
        let body = body_arg(item).map_err(|e| format!("calls[{i}].{e}"))?;
        out.push(ApiItem {
            operation,
            args,
            body,
        });
    }
    Ok(out)
}

fn calls_size_error() -> String {
    format!(
        "calls must be a list of {MIN_API_CALLS} to {MAX_API_CALLS} writes, each an object with \
         an operation"
    )
}

fn fields_error() -> String {
    format!(
        "fields must be a list of at most {MAX_API_FIELDS} dotted paths of 1 to \
         {MAX_API_FIELD_CHARS} printable characters"
    )
}

/// A seen operation's id (docs/specs/recorded-apis.md behaviour 11; vimma-core's `RECORDED_ID`,
/// `^[\w./:-]{1,100}$`): ASCII letters, digits, `_`, `.`, `/`, `:` and `-`, so that no id holds
/// a space and Vimma's own marks after one cannot be forged.
fn is_recorded_id(s: &str) -> bool {
    (1..=MAX_RECORDED_ID_CHARS).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./:-".contains(&b))
}

/// `vimma_api_propose`'s arguments (agent-apis behaviours 22 and 35, decisions 21 and 30): a
/// name, a `spec`, a `base`, a `purpose` and an optional `only`, nothing that could set a
/// token, `write`, `read_ops` or any other key. The browser checks both addresses against
/// behaviour 4 and `only` against decision 26 before it asks. A proposal of a recording
/// (recorded-apis behaviour 16) gives neither address, and `only` is then 1 to 20 seen
/// operation ids, which the browser checks against the seen list; `spec` and `base` come
/// together or not at all.
pub(super) fn api_propose_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["name", "spec", "base", "purpose", "only"])?;
    let name = match arguments.get("name") {
        Some(Value::String(s)) if is_api_service(s) => s.clone(),
        _ => {
            return Err(
                "name must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter"
                    .into(),
            );
        }
    };
    match (
        arguments.contains_key("spec"),
        arguments.contains_key("base"),
    ) {
        (false, false) => return recorded_propose_args(arguments, name),
        (true, true) => {}
        _ => {
            return Err(
                "spec and base are given together, for a published API; leave both out \
                        to propose operations of a recording"
                    .into(),
            );
        }
    }
    let address = |key: &str| match arguments.get(key) {
        Some(Value::String(s))
            if (1..=MAX_API_ADDRESS).contains(&s.len())
                && s.bytes().all(|b| (0x21..=0x7e).contains(&b)) =>
        {
            Ok(s.clone())
        }
        _ => Err(format!(
            "{key} must be an address of 1 to {MAX_API_ADDRESS} printable ASCII characters \
             without spaces"
        )),
    };
    let spec = address("spec")?;
    let base = address("base")?;
    let purpose = propose_purpose(arguments)?;
    let only_error = || {
        format!(
            "only must be a list of at most {MAX_API_ONLY} tags or paths of 1 to \
             {MAX_API_ONLY_CHARS} printable characters"
        )
    };
    let only_list = match arguments.get("only") {
        None => None,
        Some(Value::Array(entries)) if entries.len() <= MAX_API_ONLY => Some(
            entries
                .iter()
                .map(|e| match e {
                    Value::String(s)
                        if s.encode_utf16().count() <= MAX_API_ONLY_CHARS
                            && is_printable_line(s) =>
                    {
                        Ok(s.clone())
                    }
                    _ => Err(only_error()),
                })
                .collect::<Result<Vec<_>, _>>()?,
        ),
        Some(_) => return Err(only_error()),
    };
    Ok(ToolCall::ApiPropose {
        name,
        spec: Some(spec),
        base: Some(base),
        purpose,
        only: only_list,
    })
}

/// `vimma_api_record`'s arguments (docs/specs/recorded-apis.md behaviour 46): an `action`, and
/// for a start a service name and a tab; a stop takes neither, and nothing else is taken.
pub(super) fn api_record_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["action", "name", "tab"])?;
    match arguments.get("action") {
        Some(Value::String(a)) if a == "start" => {
            let name = match arguments.get("name") {
                Some(Value::String(s)) if is_api_service(s) => s.clone(),
                _ => {
                    return Err("name must be a service name: 1 to 32 of a-z, 0-9 and -, \
                                starting with a letter"
                        .into());
                }
            };
            let tab = tab_arg(arguments.get("tab"))?;
            Ok(ToolCall::ApiRecord(RecordAction::Start { name, tab }))
        }
        Some(Value::String(a)) if a == "stop" => {
            if arguments.contains_key("name") || arguments.contains_key("tab") {
                return Err(
                    "a stop takes no name and no tab: it ends the recording you started".into(),
                );
            }
            Ok(ToolCall::ApiRecord(RecordAction::Stop))
        }
        _ => Err("action must be \"start\" or \"stop\"".into()),
    }
}

/// A proposal's `purpose` (agent-apis behaviour 35): one printable line of at most 120
/// characters.
fn propose_purpose(arguments: &BTreeMap<String, Value>) -> Result<String, String> {
    match arguments.get("purpose") {
        Some(Value::String(s))
            if !s.trim().is_empty()
                && s.chars().count() <= MAX_API_PURPOSE
                && is_printable_line(s) =>
        {
            Ok(s.clone())
        }
        _ => Err(format!(
            "purpose must be 1 to {MAX_API_PURPOSE} printable characters on one line: what you \
             mean to do with the service"
        )),
    }
}

/// A proposal of a recording (recorded-apis behaviour 16): the name, the purpose and 1 to 20
/// seen operation ids, nothing else.
fn recorded_propose_args(
    arguments: &BTreeMap<String, Value>,
    name: String,
) -> Result<ToolCall, String> {
    let purpose = propose_purpose(arguments)?;
    let ids = match arguments.get("only") {
        Some(Value::Array(entries))
            if (MIN_RECORDED_IDS..=MAX_RECORDED_IDS).contains(&entries.len()) =>
        {
            entries
                .iter()
                .map(|e| match e {
                    Value::String(s) if is_recorded_id(s) => Some(s.clone()),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
        }
        _ => None,
    };
    let Some(ids) = ids else {
        return Err(format!(
            "only must be a list of {MIN_RECORDED_IDS} to {MAX_RECORDED_IDS} operation ids of \
             the recording, from vimma_api_find: 1 to {MAX_RECORDED_ID_CHARS} of letters, \
             digits, _ . / : and -"
        ));
    };
    Ok(ToolCall::ApiPropose {
        name,
        spec: None,
        base: None,
        purpose,
        only: Some(ids),
    })
}

/// `n` as a double, exact up to [`MAX_SINCE`].
pub(super) fn exact_f64(n: u64) -> f64 {
    let high = u32::try_from(n >> 32).unwrap_or(u32::MAX);
    let low = u32::try_from(n & 0xffff_ffff).unwrap_or(0);
    f64::from(high) * 4_294_967_296.0 + f64::from(low)
}

/// The highest section number: an outline holds at most 50 entries (vimma-core's
/// `MAX_READ_SECTION`).
const MAX_READ_SECTION: u8 = 50;

/// `vimma_read_page`'s arguments (lean-page-reading Design 1, 2, 9, 10), checked as vimma-core's
/// `checkAgentReadArgs` checks `agent-read`'s; the browser checks again. With none of `section`,
/// `find`, `offset` and `format` the read is the overview, which the socket's `agent-read`
/// returns only when asked, so that agents get the short result and scripts keep the whole text.
pub(super) fn read_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "tab",
            "format",
            "max_chars",
            "section",
            "find",
            "offset",
            "links",
        ],
    )?;
    let tab = tab_arg(arguments.get("tab"))?;
    let format = match arguments.get("format") {
        None => None,
        Some(Value::String(f)) if f == "markdown" => Some(Format::Markdown),
        Some(Value::String(f)) if f == "text" => Some(Format::Text),
        Some(_) => return Err("format must be \"markdown\" or \"text\"".into()),
    };
    let max_chars = match arguments.get("max_chars") {
        None => None,
        Some(n) => Some(
            n.as_u64()
                .filter(|n| (1..=MAX_READ_CHARS).contains(n))
                .ok_or_else(|| {
                    format!("max_chars must be an integer from 1 to {MAX_READ_CHARS}")
                })?,
        ),
    };
    let mut parts = Vec::new();
    match arguments.get("section") {
        None => {}
        Some(Value::String(n))
            // vimma-core's /^[1-9][0-9]?$/: digits only, since u8's parser takes a "+".
            if !n.starts_with('0')
                && (1..=2).contains(&n.len())
                && n.bytes().all(|b| b.is_ascii_digit())
                && n.parse::<u8>().is_ok_and(|n| n <= MAX_READ_SECTION) =>
        {
            parts.push(ReadPart::Section(n.clone()));
        }
        Some(_) => {
            return Err(format!(
                "section must be a section number from 1 to {MAX_READ_SECTION}, as a string"
            ));
        }
    }
    match arguments.get("find") {
        None => {}
        Some(Value::String(q))
            if !q.trim().is_empty()
                && q.chars().count() <= usize::from(MAX_LIST_QUERY)
                && !q.chars().any(|c| c == '\t' || keys_control(c)) =>
        {
            parts.push(ReadPart::Find(q.clone()));
        }
        Some(_) => {
            return Err(format!(
                "find must be 1 to {MAX_LIST_QUERY} characters of one line"
            ));
        }
    }
    match arguments.get("offset") {
        None => {}
        Some(n) => parts.push(ReadPart::Offset(
            n.as_u64()
                .filter(|n| *n <= MAX_READ_CHARS)
                .ok_or_else(|| format!("offset must be an integer from 0 to {MAX_READ_CHARS}"))?,
        )),
    }
    let links = match arguments.get("links") {
        None => false,
        Some(Value::Bool(b)) => *b,
        Some(_) => return Err("links must be a boolean".into()),
    };
    if parts.len() > 1 {
        return Err("only one of section, find and offset".into());
    }
    // The overview and the whole text write links as the page's own read does: the overview
    // without URLs, the whole text with them, so links has nothing to change there.
    if parts.is_empty() && arguments.contains_key("links") {
        return Err("links comes only with section, find or offset".into());
    }
    let part = match (parts.pop(), format) {
        (Some(part), _) => part,
        (None, Some(_)) => ReadPart::Whole,
        (None, None) => ReadPart::Overview,
    };
    Ok(ToolCall::Read {
        tab,
        format,
        max_chars,
        part,
        links,
    })
}

/// vimma-core's `checkAgentOpenArgs`: http or https only, no spaces or control characters, at
/// most [`MAX_URL`] UTF-16 code units. The browser checks again; this only fails early.
pub(super) fn open_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(
        arguments,
        &[
            "url", "tab", "new_tab", "elements", "query", "kinds", "hrefs", "read",
        ],
    )?;
    let Some(Value::String(url)) = arguments.get("url") else {
        return Err("url must be a string".into());
    };
    if url.encode_utf16().count() > MAX_URL {
        return Err(format!(
            "url must be at most {MAX_URL} characters; follow a longer link by its label on the page"
        ));
    }
    if url.chars().any(|c| c <= ' ' || c == '\u{7f}') {
        return Err("url must not contain spaces or control characters".into());
    }
    let scheme = url.split_once(':').map(|(s, _)| s.to_ascii_lowercase());
    if !matches!(scheme.as_deref(), Some("http" | "https")) {
        return Err("url must be http or https (no file:, about:, javascript: or data:)".into());
    }
    let tab = match arguments.get("tab") {
        None => None,
        Some(tab) => Some(tab_arg(Some(tab))?),
    };
    // agent-main-tab behaviour 2: a second tab beside the main one, never with a tab named.
    let new_tab = flag_arg(arguments, "new_tab")?;
    if new_tab && tab.is_some() {
        return Err(
            "tab and new_tab do not come together: tab loads into that tab, new_tab opens one"
                .into(),
        );
    }
    let elements = flag_arg(arguments, "elements")?;
    let filters = step_filters(arguments, elements)?;
    let read = flag_arg(arguments, "read")?;
    Ok(ToolCall::Open {
        url: url.clone(),
        tab,
        new_tab,
        elements,
        filters,
        read,
    })
}

/// C0 but the tab, DEL, C1, and the bidirectional and invisible characters of
/// `FILL_INVISIBLE` (vimma-core's `agent-keys` check): the question in Vimma must show the keys
/// that run.
fn keys_control(c: char) -> bool {
    c != '\t' && (c <= '\u{1f}' || !fill_char_ok(c))
}

/// `vimma_keys`'s arguments (mcp-drive D15): the size and characters of the keys, each find
/// query (`/` or `?` up to `<CR>`) and each run of count digits. Which keys run is the browser's
/// parse (vimma-core's agent-keys.ts), which checks all of this again with the whitelist and
/// the 32 actions a call; this only fails early. A `label` of the agent's element list is
/// scrolled into view first (agent-browser-parity P14), and the keys may then be left out.
pub(super) fn keys_args(arguments: &BTreeMap<String, Value>) -> Result<ToolCall, String> {
    only(arguments, &["tab", "keys", "label"])?;
    let tab = tab_arg(arguments.get("tab"))?;
    let label = match arguments.get("label") {
        None => None,
        given => Some(label_arg(given)?),
    };
    if label.is_some() && !arguments.contains_key("keys") {
        return Ok(ToolCall::Keys {
            tab,
            keys: String::new(),
            label,
        });
    }
    let Some(Value::String(keys)) = arguments.get("keys") else {
        return Err(format!(
            "keys must be a string of 1 to {MAX_KEYS} characters"
        ));
    };
    let chars: Vec<char> = keys.chars().collect();
    if chars.is_empty() || chars.len() > MAX_KEYS {
        return Err(format!(
            "keys must be a string of 1 to {MAX_KEYS} characters"
        ));
    }
    if chars.iter().any(|c| keys_control(*c)) {
        return Err(
            "keys must not contain control characters, bidirectional controls or invisible \
                    characters"
                .into(),
        );
    }
    let mut i = 0;
    let mut digits = String::new();
    while i < chars.len() {
        let c = chars[i];
        if c.is_ascii_digit() {
            digits.push(c);
            if digits.parse::<u32>().map_or(true, |n| n > MAX_COUNT) {
                return Err(format!("a count must be at most {MAX_COUNT}"));
            }
            i += 1;
            continue;
        }
        digits.clear();
        if c == '<' {
            // A key in Vim's brackets (`<C-d>`): its insides are no count and no query.
            if let Some(close) = chars[i..]
                .iter()
                .take_while(|c| !c.is_whitespace())
                .position(|c| *c == '>')
            {
                i += close + 1;
                continue;
            }
        }
        if c == '/' || c == '?' {
            let rest: String = chars[i + 1..].iter().collect();
            let Some(end) = rest.to_ascii_lowercase().find("<cr>") else {
                return Err(format!("the find {c} needs its query to end with <CR>"));
            };
            let query = &rest[..end];
            if query.is_empty() {
                return Err("a find query must not be empty".into());
            }
            if query.chars().count() > MAX_QUERY {
                return Err(format!(
                    "a find query must be at most {MAX_QUERY} characters"
                ));
            }
            i += 1 + query.chars().count() + "<CR>".len();
            continue;
        }
        i += 1;
    }
    Ok(ToolCall::Keys {
        tab,
        keys: keys.clone(),
        label,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::test_support::*;
    use crate::mcp::{Action, Protocol};

    // agent-browser-parity P17: vimma_activate takes count 2 for a double-click and sends it to
    // Vimma as such; count 1 is a plain click, sent as one; any other count is a tool error that
    // says what to pass.
    #[test]
    fn activate_takes_count_2_for_a_double_click() {
        use crate::json::parse;
        let args = |json: &str| match parse(json).unwrap() {
            Value::Object(map) => map,
            _ => panic!("{json}"),
        };
        let call = activate_args(&args(r#"{"tab":"3","label":"sd","count":2}"#)).unwrap();
        assert_eq!(
            call,
            ToolCall::Activate {
                tab: "3".into(),
                target: Target::Label("sd".into()),
                elements: false,
                filters: ListFilters::default(),
                read: false,
                double: true,
            }
        );
        let (command, sent) = call.command();
        assert_eq!(command, "agent-activate");
        assert_eq!(
            sent,
            parse(r#"{"count":2,"label":"sd","tab":"3"}"#).unwrap()
        );
        let once = activate_args(&args(r#"{"tab":"3","label":"sd","count":1}"#)).unwrap();
        assert_eq!(
            once.command().1,
            parse(r#"{"label":"sd","tab":"3"}"#).unwrap()
        );
        for bad in ["0", "3", "-1", "1.5", "\"2\"", "true", "null", "[2]"] {
            let err = activate_args(&args(&format!(
                r#"{{"tab":"3","label":"sd","count":{bad}}}"#
            )))
            .unwrap_err();
            assert_eq!(
                err, "count must be 1 or 2: pass 2 for a double-click, or leave it out",
                "{bad}"
            );
        }
    }

    // agent-browser-parity P14: vimma_keys takes a label of the agent's element list, alone or
    // before keys, and sends it to Vimma as the label; a label that is no label, or neither a
    // label nor keys, is a tool error.
    #[test]
    fn keys_take_a_label_to_scroll_into_view() {
        use crate::json::parse;
        let args = |json: &str| match parse(json).unwrap() {
            Value::Object(map) => map,
            _ => panic!("{json}"),
        };
        let call = keys_args(&args(r#"{"tab":"3","label":"sd"}"#)).unwrap();
        assert_eq!(
            call,
            ToolCall::Keys {
                tab: "3".into(),
                keys: String::new(),
                label: Some("sd".into()),
            }
        );
        let (command, sent) = call.command();
        assert_eq!(command, "agent-keys");
        assert_eq!(sent, parse(r#"{"tab":"3","label":"sd"}"#).unwrap());
        let both = keys_args(&args(r#"{"tab":"3","label":"sd","keys":"j"}"#)).unwrap();
        assert_eq!(
            both.command().1,
            parse(r#"{"tab":"3","keys":"j","label":"sd"}"#).unwrap()
        );
        for (bad, says) in [
            (r#"{"tab":"3"}"#, "keys must be"),
            (r#"{"tab":"3","label":"SD"}"#, "label must be"),
            (r#"{"tab":"3","label":"sd","keys":""}"#, "1 to 512"),
        ] {
            let err = keys_args(&args(bad)).unwrap_err();
            assert!(err.contains(says), "{bad}: {err}");
        }
    }

    // Inputs are size-limited and checked before anything reaches Vimma: a bad argument is a
    // tool error the model can correct, and nothing is asked.
    #[test]
    fn bad_arguments_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (name, arguments, says) in [
            ("vimma_tabs", r#"{"x":1}"#, "unknown argument \"x\""),
            ("vimma_read_page", "{}", "tab"),
            ("vimma_read_page", r#"{"tab":"x1"}"#, "tab"),
            (
                "vimma_read_page",
                r#"{"tab":"123456789012345678901"}"#,
                "tab",
            ),
            ("vimma_read_page", r#"{"tab":-1}"#, "tab"),
            (
                "vimma_read_page",
                r#"{"tab":"1","format":"html"}"#,
                "format",
            ),
            (
                "vimma_read_page",
                r#"{"tab":"1","max_chars":0}"#,
                "max_chars",
            ),
            (
                "vimma_read_page",
                r#"{"tab":"1","max_chars":500001}"#,
                "max_chars",
            ),
            (
                "vimma_read_page",
                r#"{"tab":"1","max_chars":1.5}"#,
                "max_chars",
            ),
            ("vimma_open", "{}", "url"),
            (
                "vimma_open",
                r#"{"url":"file:///etc/passwd"}"#,
                "http or https",
            ),
            (
                "vimma_open",
                r#"{"url":"javascript:alert(1)"}"#,
                "http or https",
            ),
            ("vimma_open", r#"{"url":"about:config"}"#, "http or https"),
            (
                "vimma_open",
                r#"{"url":"data:text/html,x"}"#,
                "http or https",
            ),
            ("vimma_open", r#"{"url":"https://a.example/ x"}"#, "spaces"),
            ("vimma_open", r#"{"url":"https://a.example/\n"}"#, "spaces"),
            (
                "vimma_open",
                r#"{"url":"https://a.example/","tab":"x"}"#,
                "tab",
            ),
            (
                "vimma_close_tab",
                r#"{"tab":"1","url":"x"}"#,
                "unknown argument \"url\"",
            ),
            // mcp-drive D2: a show names one agent tab, never a workspace.
            ("vimma_show", "{}", "tab"),
            ("vimma_show", r#"{"tab":"x"}"#, "tab"),
            (
                "vimma_show",
                r#"{"tab":"1","workspace":"main"}"#,
                "unknown argument \"workspace\"",
            ),
            // mcp-forms F2: a list names one agent tab and takes no selector.
            ("vimma_elements", "{}", "tab"),
            ("vimma_elements", r#"{"tab":"x"}"#, "tab"),
            (
                "vimma_elements",
                r#"{"tab":"1","selector":"form"}"#,
                "unknown argument \"selector\"",
            ),
            // mcp-forms F8: a click names a label from vimma_elements, never a selector.
            ("vimma_activate", r#"{"tab":"1"}"#, "label"),
            ("vimma_activate", r#"{"label":"sd"}"#, "tab"),
            ("vimma_activate", r#"{"tab":"1","label":"x"}"#, "label"),
            ("vimma_activate", r#"{"tab":"1","label":"SD"}"#, "label"),
            ("vimma_activate", r#"{"tab":"1","label":"asdf"}"#, "label"),
            (
                "vimma_activate",
                r##"{"tab":"1","label":"#submit"}"##,
                "label",
            ),
            ("vimma_activate", r#"{"tab":"1","label":3}"#, "label"),
            (
                "vimma_activate",
                r#"{"tab":"1","label":"sd","submit":true}"#,
                "unknown argument \"submit\"",
            ),
        ] {
            let r = reply(&mut p, &call_line(5, name, arguments));
            assert_eq!(at(&r, &["id"]), &Value::Number(5.0));
            let text = tool_error_text(&r);
            assert!(text.contains(says), "{name} {arguments}: {text}");
        }
    }

    // vimma-mcp decision 48 (security.md M6): an address the agent writes is at most 2,048
    // UTF-16 code units, counted as the browser counts them.
    #[test]
    fn an_agent_written_url_is_at_most_2048_utf16_units() {
        let url = |s: String| BTreeMap::from([("url".to_string(), Value::String(s))]);
        let at = |n: usize| format!("https://a.example/{}", "a".repeat(n - 18));
        assert_eq!(at(MAX_URL).len(), 2048);
        assert!(open_args(&url(at(MAX_URL))).is_ok());
        let err = open_args(&url(at(MAX_URL + 1))).err().unwrap();
        assert_eq!(
            err,
            "url must be at most 2048 characters; follow a longer link by its label on the page"
        );
        // An astral character is two units: 2,046 units and one emoji is 2,048, one more is over.
        let astral = |n: usize| format!("{}\u{1F600}", at(n));
        assert!(open_args(&url(astral(MAX_URL - 2))).is_ok());
        assert!(open_args(&url(astral(MAX_URL - 1))).is_err());
    }

    // bookmarklets B12 (security.md M63): a tab and a title only, never a URL or script.
    #[test]
    fn bad_bookmarklet_arguments_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let long = format!(r#"{{"tab":"1","name":"{}"}}"#, "a".repeat(1025));
        for (arguments, says) in [
            (r#"{"tab":"1"}"#, "name must be"),
            (r#"{"name":"Readability"}"#, "tab"),
            (r#"{"tab":"1","name":""}"#, "1 to 1024"),
            (&long, "1 to 1024"),
            (r#"{"tab":"1","name":5}"#, "name must be"),
            (
                r#"{"tab":"1","name":"R","url":"javascript:alert(1)"}"#,
                "unknown argument \"url\"",
            ),
            (
                r#"{"tab":"1","name":"R","script":"alert(1)"}"#,
                "unknown argument \"script\"",
            ),
        ] {
            let r = reply(&mut p, &call_line(5, "vimma_bookmarklet", arguments));
            let text = tool_error_text(&r);
            assert!(text.contains(says), "{arguments}: {text}");
        }
        assert_eq!(
            bookmarklet_args(&BTreeMap::from([
                ("tab".to_string(), Value::String("3".into())),
                ("name".to_string(), Value::String("Readability".into())),
            ])),
            Ok(ToolCall::Bookmarklet {
                tab: "3".into(),
                name: "Readability".into()
            })
        );
    }

    /// lean-page-reading Design 1, 2, 10: a read with only a tab asks for the overview, a format
    /// alone for the whole text, and a section, a find or a range for that part.
    #[test]
    fn a_read_asks_for_the_overview_unless_a_part_or_a_format_is_given() {
        let read = |json: &str| {
            let Value::Object(map) = crate::json::parse(json).unwrap() else {
                panic!("{json}")
            };
            read_args(&map)
        };
        let call = |format, max_chars, part, links| ToolCall::Read {
            tab: "3".into(),
            format,
            max_chars,
            part,
            links,
        };
        assert_eq!(
            read(r#"{"tab":"3"}"#),
            Ok(call(None, None, ReadPart::Overview, false))
        );
        assert_eq!(
            read(r#"{"tab":"3","max_chars":800}"#),
            Ok(call(None, Some(800), ReadPart::Overview, false))
        );
        assert_eq!(
            read(r#"{"tab":"3","format":"markdown"}"#),
            Ok(call(Some(Format::Markdown), None, ReadPart::Whole, false))
        );
        assert_eq!(
            read(r#"{"tab":"3","section":"12","links":true}"#),
            Ok(call(None, None, ReadPart::Section("12".into()), true))
        );
        assert_eq!(
            read(r#"{"tab":"3","find":"opening hours","format":"text"}"#),
            Ok(call(
                Some(Format::Text),
                None,
                ReadPart::Find("opening hours".into()),
                false
            ))
        );
        assert_eq!(
            read(r#"{"tab":"3","offset":0,"max_chars":4000,"links":false}"#),
            Ok(call(None, Some(4000), ReadPart::Offset(0), false))
        );
    }

    /// lean-page-reading Design 9: the protocol's limits on a read's part, checked before Vimma
    /// is asked (vimma-core's `checkAgentReadArgs` checks them again).
    #[test]
    fn bad_read_parts_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let long = format!(r#"{{"tab":"1","find":"{}"}}"#, "a".repeat(201));
        for (arguments, says) in [
            (r#"{"tab":"1","section":3}"#, "section must be"),
            (r#"{"tab":"1","section":"0"}"#, "from 1 to 50"),
            (r#"{"tab":"1","section":"51"}"#, "from 1 to 50"),
            (r#"{"tab":"1","section":"03"}"#, "from 1 to 50"),
            (r#"{"tab":"1","section":"+5"}"#, "from 1 to 50"),
            (r#"{"tab":"1","find":""}"#, "find must be"),
            (r#"{"tab":"1","find":"  "}"#, "find must be"),
            (&long, "1 to 200"),
            (r#"{"tab":"1","find":"a\nb"}"#, "one line"),
            (r#"{"tab":"1","find":"a\u200bb"}"#, "one line"),
            (r#"{"tab":"1","offset":-1}"#, "offset must be"),
            (r#"{"tab":"1","offset":1.5}"#, "offset must be"),
            (r#"{"tab":"1","offset":500001}"#, "0 to 500000"),
            (r#"{"tab":"1","links":"yes"}"#, "links must be"),
            (r#"{"tab":"1","links":true}"#, "links comes only with"),
            (
                r#"{"tab":"1","format":"text","links":true}"#,
                "links comes only with",
            ),
            (
                r#"{"tab":"1","section":"1","find":"x"}"#,
                "only one of section, find and offset",
            ),
            (
                r#"{"tab":"1","find":"x","offset":0}"#,
                "only one of section, find and offset",
            ),
            (r#"{"tab":"1","overview":true}"#, "unknown argument"),
        ] {
            let r = reply(&mut p, &call_line(5, "vimma_read_page", arguments));
            let text = tool_error_text(&r);
            assert!(text.contains(says), "{arguments}: {text}");
        }
    }

    // mcp-drive D15 (security.md M20): the keys' limits, checked before Vimma is asked.
    #[test]
    fn bad_keys_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let long = format!(r#"{{"tab":"1","keys":"{}"}}"#, "j".repeat(513));
        let query = format!(r#"{{"tab":"1","keys":"/{}<CR>"}}"#, "a".repeat(257));
        for (name, arguments, says) in [
            ("vimma_keys", r#"{"tab":"1"}"#, "keys must be"),
            ("vimma_keys", r#"{"keys":"j"}"#, "tab"),
            ("vimma_keys", r#"{"tab":"1","keys":""}"#, "1 to 512"),
            ("vimma_keys", &long, "1 to 512"),
            (
                "vimma_keys",
                r#"{"tab":"1","keys":"j\u0007"}"#,
                "control characters",
            ),
            ("vimma_keys", r#"{"tab":"1","keys":"/foo"}"#, "<CR>"),
            ("vimma_keys", r#"{"tab":"1","keys":"/<CR>"}"#, "empty"),
            ("vimma_keys", &query, "256"),
            ("vimma_keys", r#"{"tab":"1","keys":"100j"}"#, "99"),
            (
                "vimma_keys",
                r#"{"tab":"1","keys":"/a\u202eb<CR>"}"#,
                "control characters",
            ),
            ("vimma_keys", r#"{"tab":"1","keys":"<C-d /x"}"#, "<CR>"),
            (
                "vimma_keys",
                r#"{"tab":"1","keys":"j","show":true}"#,
                "unknown argument \"show\"",
            ),
        ] {
            let r = reply(&mut p, &call_line(5, name, arguments));
            let text = tool_error_text(&r);
            assert!(text.contains(says), "{name} {arguments}: {text}");
        }
    }

    #[test]
    fn bad_fill_arguments_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (name, arguments, says) in [
            // mcp-forms F12, F14: fields by label, 1 to 32, values within their limits.
            ("vimma_fill", r#"{"tab":"1"}"#, "fields"),
            ("vimma_fill", r#"{"tab":"1","fields":[]}"#, "fields"),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":{"label":"sd"}}"#,
                "fields",
            ),
            (
                "vimma_fill",
                r#"{"fields":[{"label":"sd","value":"x"}]}"#,
                "tab",
            ),
            (
                "vimma_fill",
                r##"{"tab":"1","fields":[{"label":"#email","value":"x"}]}"##,
                "label",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd"}]}"#,
                "value",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":3}]}"#,
                "value",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":"a\tb"}]}"#,
                "value",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":"a\u0000b"}]}"#,
                "value",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":"a\rb"}]}"#,
                "value",
            ),
            (
                "vimma_fill",
                r##"{"tab":"1","fields":[{"label":"sd","value":"x","selector":"#a"}]}"##,
                "unknown argument \"selector\"",
            ),
            ("vimma_fill", r#"{"tab":"1","fields":["sd"]}"#, "fields"),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":"x"},{"label":"sd","value":"y"}]}"#,
                "once",
            ),
            (
                "vimma_fill",
                r#"{"tab":"1","fields":[{"label":"sd","value":"x"}],"submit":false}"#,
                "submit",
            ),
            (
                "vimma_fill",
                r##"{"tab":"1","fields":[{"label":"sd","value":"x"}],"submit":"#go"}"##,
                "submit",
            ),
        ] {
            let r = reply(&mut p, &call_line(5, name, arguments));
            assert_eq!(at(&r, &["id"]), &Value::Number(5.0));
            let text = tool_error_text(&r);
            assert!(text.contains(says), "{name} {arguments}: {text}");
        }
    }

    // mcp-drive D15 (security.md M16): every character a fill refuses as invisible is refused
    // in keys and in an element list's query, as vimma-core refuses it: U+206A to U+206F among
    // them (#1205), which drew nothing, so "/foo\u{206a}bar<CR>" was asked as a find of "foobar".
    #[test]
    fn keys_with_any_invisible_character_are_tool_errors() {
        use std::fmt::Write as _;
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for cp in FILL_INVISIBLE.iter().flat_map(|&(a, b)| [a, b]) {
            if cp == 0x9 {
                continue;
            }
            // A JSON escape, as an agent would send it: two UTF-16 units past the BMP.
            let c = char::from_u32(cp).expect("a scalar value");
            let mut escaped = String::new();
            for u in c.encode_utf16(&mut [0; 2]).iter() {
                write!(escaped, "\\u{u:04x}").expect("writing to a String");
            }
            let arguments = format!(r#"{{"tab":"1","keys":"/foo{escaped}bar<CR>"}}"#);
            let r = reply(&mut p, &call_line(5, "vimma_keys", &arguments));
            assert!(
                tool_error_text(&r).contains("control characters"),
                "{cp:x}: {r}"
            );
            let arguments = format!(r#"{{"tab":"1","query":"a{escaped}b"}}"#);
            let r = reply(&mut p, &call_line(5, "vimma_elements", &arguments));
            assert!(tool_error_text(&r).contains("query must be"), "{cp:x}: {r}");
        }
    }

    // mcp-drive D15: a tab between keys is white space, as vimma-core's agent-keys reads it
    // (only the browser's find query check refuses it), so keys_control must not refuse it.
    #[test]
    fn keys_separated_by_a_tab_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let line = call_line(5, "vimma_keys", r#"{"tab":"1","keys":"j\tk"}"#);
        let Action::Call(call) = handle(&mut p, &line) else {
            panic!("keys with a tab did not reach Vimma");
        };
        assert_eq!(call.tool.command().0, "agent-keys");
    }

    // mcp-forms F14 (security.md M27): characters that draw nothing could hide text in the
    // question, so a value holding one never reaches Vimma.
    #[test]
    fn fill_values_with_invisible_characters_are_tool_errors() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for c in [
            "\\u200b",
            "\\u200d",
            "\\u2060",
            "\\ufeff",
            "\\u202e",
            "\\u2028",
            "\\ufe0f",
            "\\udb40\\udc41",
            "\\udb40\\udd00",
            "\\u00ad",
            "\\u034f",
            "\\u3164",
        ] {
            let arguments = format!(r#"{{"tab":"1","fields":[{{"label":"sd","value":"a{c}b"}}]}}"#);
            let r = reply(&mut p, &call_line(5, "vimma_fill", &arguments));
            assert!(tool_error_text(&r).contains("invisible"), "{c}: {r}");
        }
    }

    // mcp-forms F12, F14 (security.md M27): over-long values and too many fields never reach
    // Vimma; the limits count characters, as vimma-core does.
    #[test]
    fn fill_limits_are_tool_errors() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let fields = |n: usize, value: &str| {
            let one = format!(
                r#"{{"label":"{{}}","value":{}}}"#,
                Value::String(value.into())
            );
            let labels = ["a", "s", "d", "f", "g", "h", "j", "k", "l"];
            let mut all = Vec::new();
            'outer: for x in labels {
                for y in labels {
                    if all.len() == n {
                        break 'outer;
                    }
                    all.push(one.replace("{}", &format!("{x}{y}")));
                }
            }
            format!(r#"{{"tab":"1","fields":[{}]}}"#, all.join(","))
        };
        assert!(matches!(
            handle(
                &mut p,
                &call_line(5, "vimma_fill", &fields(32, &"é".repeat(1024)))
            ),
            Action::Call(_)
        ));
        for (arguments, says) in [
            (fields(33, "x"), "fields must be a list of 1 to 32 fields"),
            (
                fields(1, &"x".repeat(1025)),
                "a text of at most 1024 characters",
            ),
        ] {
            let r = reply(&mut p, &call_line(5, "vimma_fill", &arguments));
            assert!(tool_error_text(&r).contains(says), "{r}");
        }
    }

    // agent-browser-parity behaviour 9: vimma_screenshot takes a label of the last element list,
    // alone or with full, and (agent-browser-parity-2 behaviour 20) with labels, which draws the
    // labels of the elements inside it; a selector or an area never reaches Vimma.
    #[test]
    fn screenshot_takes_a_label_of_the_list() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (
                r#"{"tab":"12","label":"sd"}"#,
                r#"{"label":"sd","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","label":"sd","full":true,"labels":false}"#,
                r#"{"full":true,"label":"sd","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","label":"sd","labels":true}"#,
                r#"{"label":"sd","labels":true,"tab":"12"}"#,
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
            (
                r##"{"tab":"12","label":"#pay"}"##,
                "label must be 1 to 3 of the characters",
            ),
            (r#"{"tab":"12","label":"sdfg"}"#, "label must be 1 to 3"),
            (
                r#"{"tab":"12","label":"sd","labels":true,"at":[0,0,9,9]}"#,
                "unknown argument \"at\"",
            ),
            (
                r#"{"tab":"12","rect":[0,0,9,9]}"#,
                "unknown argument \"rect\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_screenshot", arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-browser-parity P19: vimma_screenshot takes save_as, a base name ending in .png, with
    // a whole screenshot, labels or a label; a path, a hidden name or another type never reaches
    // Vimma, which checks the name again and asks before it writes.
    #[test]
    fn screenshot_takes_save_as_a_png_name_never_a_path() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (
                r#"{"tab":"12","save_as":"bug.png"}"#,
                r#"{"save_as":"bug.png","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","label":"sd","save_as":"step 2.png"}"#,
                r#"{"label":"sd","save_as":"step 2.png","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","labels":true,"full":true,"save_as":"a.png"}"#,
                r#"{"full":true,"labels":true,"save_as":"a.png","tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_screenshot", arguments))
            else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let ext = "save_as must be a file name ending in .png";
        for arguments in [
            r#"{"tab":"12","save_as":"../bug.png"}"#,
            r#"{"tab":"12","save_as":"/home/u/.ssh/x.png"}"#,
            r#"{"tab":"12","save_as":"a\\b.png"}"#,
            r#"{"tab":"12","save_as":".bug.png"}"#,
            r#"{"tab":"12","save_as":"-bug.png"}"#,
            r#"{"tab":"12","save_as":"bug.csv"}"#,
            r#"{"tab":"12","save_as":"bug.PNG"}"#,
            r#"{"tab":"12","save_as":"bug.png.sh"}"#,
            r#"{"tab":"12","save_as":"bug\u202e.png"}"#,
            r#"{"tab":"12","save_as":"bug\n.png"}"#,
            r#"{"tab":"12","save_as":"bug  2.png"}"#,
            r#"{"tab":"12","save_as":"bug\udb40\udc41.png"}"#,
            r#"{"tab":"12","save_as":""}"#,
            r#"{"tab":"12","save_as":7}"#,
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_screenshot", arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(ext), "{arguments}: {t}");
        }
        let long = format!(r#"{{"tab":"12","save_as":"{}.png"}}"#, "a".repeat(97));
        let Action::Reply(r) = handle(&mut p, &call_line(7, "vimma_screenshot", &long)) else {
            panic!("a name over 100 characters reached Vimma");
        };
        assert!(tool_error_text(&r).contains(ext), "{r}");
    }

    // agent-browser-parity behaviour 10: vimma_wait takes a text, a query or both, and a timeout
    // of 1 to 30 s; a selector, a script, a longer wait or nothing to wait for never reaches
    // Vimma.
    #[test]
    fn wait_takes_a_text_a_query_and_a_timeout() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (
                r#"{"tab":"12","text":"Order placed"}"#,
                r#"{"tab":"12","text":"Order placed"}"#,
            ),
            (
                r#"{"tab":"12","query":"download receipt","timeout":30}"#,
                r#"{"query":"download receipt","tab":"12","timeout":30}"#,
            ),
            (
                r#"{"tab":"12","text":"Done","query":"next","timeout":1}"#,
                r#"{"query":"next","tab":"12","text":"Done","timeout":1}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_wait", arguments)) else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.name(), "vimma_wait");
            assert_eq!(call.tool.command().0, "agent-wait");
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let long = "x".repeat(201);
        for (arguments, says) in [
            (
                r#"{"tab":"12"}"#.to_string(),
                "vimma_wait takes text, query, text_gone, query_gone or changes",
            ),
            (r#"{"text":"Done"}"#.to_string(), "tab must be"),
            (
                format!(r#"{{"tab":"12","text":"{long}"}}"#),
                "text must be 1 to 200 characters of one line",
            ),
            (
                r#"{"tab":"12","text":"a\nb"}"#.to_string(),
                "text must be 1 to 200 characters of one line",
            ),
            (
                r#"{"tab":"12","text":"  "}"#.to_string(),
                "text must be 1 to 200 characters of one line",
            ),
            (
                r#"{"tab":"12","query":""}"#.to_string(),
                "query must be 1 to 200 characters of one line",
            ),
            (
                r#"{"tab":"12","text":"Done","timeout":31}"#.to_string(),
                "timeout must be a whole number of seconds from 1 to 30",
            ),
            (
                r#"{"tab":"12","text":"Done","timeout":0}"#.to_string(),
                "timeout must be a whole number of seconds from 1 to 30",
            ),
            (
                r#"{"tab":"12","text":"Done","timeout":2.5}"#.to_string(),
                "timeout must be a whole number of seconds from 1 to 30",
            ),
            (
                r##"{"tab":"12","selector":"#done"}"##.to_string(),
                "unknown argument \"selector\"",
            ),
            (
                r#"{"tab":"12","text":"Done","kinds":["button"]}"#.to_string(),
                "unknown argument \"kinds\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_wait", &arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-browser-parity-2 behaviours 8 to 11 and decision 19: vimma_wait also takes a text or
    // a query to go, a label whose line to watch, and the list and the read a step returns; the
    // list's own filters never, since the wait's query is a condition.
    #[test]
    fn wait_takes_gone_conditions_changes_and_a_read() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (
                r#"{"tab":"12","text_gone":"Saving"}"#,
                r#"{"tab":"12","text_gone":"Saving"}"#,
            ),
            (
                r#"{"tab":"12","query_gone":"spinner","changes":"hf"}"#,
                r#"{"changes":"hf","query_gone":"spinner","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","text":"Done","elements":true,"read":true}"#,
                r#"{"elements":true,"hrefs":false,"read":true,"tab":"12","text":"Done"}"#,
            ),
            (
                r#"{"tab":"12","changes":"a","elements":true,"hrefs":true}"#,
                r#"{"changes":"a","elements":true,"hrefs":true,"tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","text":"Done","elements":false,"read":false}"#,
                r#"{"tab":"12","text":"Done"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_wait", arguments)) else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        for (arguments, says) in [
            (
                r#"{"tab":"12","elements":true}"#,
                "vimma_wait takes text, query, text_gone, query_gone or changes",
            ),
            (
                r#"{"tab":"12","text_gone":"a\nb"}"#,
                "text_gone must be 1 to 200 characters of one line",
            ),
            (
                r#"{"tab":"12","query_gone":""}"#,
                "query_gone must be 1 to 200 characters of one line",
            ),
            (
                r##"{"tab":"12","changes":"#done"}"##,
                "label must be 1 to 3",
            ),
            (
                r#"{"tab":"12","text":"Done","hrefs":false}"#,
                "hrefs comes only with elements: true",
            ),
            (
                r#"{"tab":"12","text":"Done","elements":true,"kinds":["button"]}"#,
                "unknown argument \"kinds\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_wait", arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-browser-parity P22: vimma_inspect takes a tab and a label of the agent's list, and
    // nothing that could run in the page or name what to read: a selector, an expression or a
    // list of attributes never reaches Vimma.
    #[test]
    fn inspect_takes_a_tab_and_a_label() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let Action::Call(call) = handle(
            &mut p,
            &call_line(5, "vimma_inspect", r#"{"tab":"12","label":"sd"}"#),
        ) else {
            panic!("not a call");
        };
        assert_eq!(call.tool.name(), "vimma_inspect");
        assert_eq!(call.tool.command().0, "agent-inspect");
        assert_eq!(
            call.tool.command().1.to_string(),
            r#"{"label":"sd","tab":"12"}"#
        );
        for (arguments, says) in [
            (r#"{"tab":"12"}"#, "label must be 1 to 3 of the characters"),
            (r#"{"label":"sd"}"#, "tab must be"),
            (
                r##"{"tab":"12","label":"#buy"}"##,
                "label must be 1 to 3 of the characters",
            ),
            (
                r#"{"tab":"12","label":"sdfg"}"#,
                "label must be 1 to 3 of the characters",
            ),
            (
                r##"{"tab":"12","label":"sd","selector":"#buy"}"##,
                "unknown argument \"selector\"",
            ),
            (
                r#"{"tab":"12","label":"sd","expression":"document.cookie"}"#,
                "unknown argument \"expression\"",
            ),
            (
                r#"{"tab":"12","label":"sd","attributes":["value"]}"#,
                "unknown argument \"attributes\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_inspect", arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-browser-parity P23: a plan takes a task in one line and 1 to 10 host names, and
    // nothing that would ask for a grant or an allowance of its own; the browser reads each host.
    #[test]
    fn plan_takes_a_task_and_its_sites() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let Action::Call(call) = handle(
            &mut p,
            &call_line(
                5,
                "vimma_plan",
                r#"{"task":"Buy oat drink","sites":["shop.example","pay.example"]}"#,
            ),
        ) else {
            panic!("not a call");
        };
        assert_eq!(call.tool.name(), "vimma_plan");
        assert_eq!(call.tool.tab(), None);
        assert_eq!(call.tool.command().0, "agent-plan");
        assert_eq!(
            call.tool.command().1.to_string(),
            r#"{"sites":["shop.example","pay.example"],"task":"Buy oat drink"}"#
        );
        let long = "x".repeat(121);
        let eleven = ["\"a.example\""; 11].join(",");
        for (arguments, says) in [
            (
                r#"{"sites":["shop.example"]}"#.to_string(),
                "task must be one line of 1 to 120 characters",
            ),
            (
                r#"{"task":"","sites":["shop.example"]}"#.to_string(),
                "task must be one line of 1 to 120 characters",
            ),
            (
                format!(r#"{{"task":"{long}","sites":["shop.example"]}}"#),
                "task must be one line of 1 to 120 characters",
            ),
            (
                r#"{"task":"buy\noat","sites":["shop.example"]}"#.to_string(),
                "task must be one line of 1 to 120 characters",
            ),
            (
                r#"{"task":"buy"}"#.to_string(),
                "sites must be a list of 1 to 10 host names",
            ),
            (
                r#"{"task":"buy","sites":[]}"#.to_string(),
                "sites must be a list of 1 to 10 host names",
            ),
            (
                format!(r#"{{"task":"buy","sites":[{eleven}]}}"#),
                "sites must be a list of 1 to 10 host names",
            ),
            (
                r#"{"task":"buy","sites":[7]}"#.to_string(),
                "sites must be a list of 1 to 10 host names",
            ),
            (
                r#"{"task":"buy","sites":"shop.example"}"#.to_string(),
                "sites must be a list of 1 to 10 host names",
            ),
            (
                r#"{"task":"buy","sites":["shop.example"],"grant":true}"#.to_string(),
                "unknown argument \"grant\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_plan", &arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-browser-parity P16: vimma_press sends one key of a fixed set to one label of the
    // agent's list, with the list and the overview after it as a click takes them; text, a
    // chord, a modifier or a key outside the set is a tool error that never reaches Vimma.
    #[test]
    fn page_keys_refuse_text_and_modifiers() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for key in PRESS_KEYS {
            let arguments = format!(r#"{{"tab":"12","label":"sd","key":"{key}"}}"#);
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_press", &arguments))
            else {
                panic!("{key}: not a call");
            };
            assert_eq!(call.tool.name(), "vimma_press");
            assert_eq!(call.tool.command().0, "agent-press");
            assert_eq!(
                call.tool.command().1.to_string(),
                format!(r#"{{"key":"{key}","label":"sd","tab":"12"}}"#)
            );
        }
        let Action::Call(call) = handle(
            &mut p,
            &call_line(
                5,
                "vimma_press",
                r#"{"tab":"12","label":"sd","key":"Enter","elements":true,"query":"x","read":true}"#,
            ),
        ) else {
            panic!("not a call");
        };
        assert_eq!(
            call.tool.command().1.to_string(),
            r#"{"elements":true,"hrefs":false,"key":"Enter","label":"sd","query":"x","read":true,"tab":"12"}"#
        );
        let one_of = "key must be one of Enter, Escape, Tab, Space, ArrowUp, ArrowDown, \
                      ArrowLeft, ArrowRight";
        for (arguments, says) in [
            (r#"{"tab":"12","label":"sd"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"a"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":" "}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"enter"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"Ctrl+Enter"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"<C-a>"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"Shift+Tab"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":"Backspace"}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":13}"#, one_of),
            (r#"{"tab":"12","label":"sd","key":["Enter"]}"#, one_of),
            (
                r#"{"tab":"12","label":"sd","key":"Enter","text":"hi"}"#,
                "unknown argument \"text\"",
            ),
            (
                r#"{"tab":"12","label":"sd","key":"Enter","modifiers":["ctrl"]}"#,
                "unknown argument \"modifiers\"",
            ),
            (
                r#"{"tab":"12","label":"sd","key":"Enter","count":3}"#,
                "unknown argument \"count\"",
            ),
            (
                r#"{"tab":"12","key":"Enter"}"#,
                "vimma_press needs a label or a match",
            ),
            (r#"{"label":"sd","key":"Enter"}"#, "tab must be"),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_press", arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // Issue #584: vimma_open, vimma_activate and vimma_fill take elements, and vimma_screenshot
    // full, each sent to Vimma only when true; anything else is a tool error that never reaches
    // Vimma.
    #[test]
    fn steps_take_an_elements_flag_and_screenshots_a_full_one() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (tool, arguments, command, sent) in [
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true}"#,
                "agent-open",
                r#"{"elements":true,"hrefs":false,"url":"https://a/"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","tab":"4","elements":false}"#,
                "agent-open",
                r#"{"tab":"4","url":"https://a/"}"#,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":true}"#,
                "agent-activate",
                r#"{"elements":true,"hrefs":false,"label":"sd","tab":"12"}"#,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"elements":true}"#,
                "agent-fill",
                r#"{"elements":true,"fields":[{"label":"sd","value":"x"}],"hrefs":false,"tab":"12"}"#,
            ),
            (
                "vimma_screenshot",
                r#"{"tab":"12","full":true}"#,
                "agent-screenshot",
                r#"{"full":true,"tab":"12"}"#,
            ),
            (
                "vimma_screenshot",
                r#"{"tab":"12","full":false,"labels":true}"#,
                "agent-screenshot",
                r#"{"labels":true,"tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, tool, arguments)) else {
                panic!("{tool} {arguments}: not a call");
            };
            assert_eq!(call.tool.command().0, command);
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let flag = "elements must be true or false";
        for (tool, arguments, says) in [
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":"yes"}"#,
                flag,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":1}"#,
                flag,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"elements":null}"#,
                flag,
            ),
            (
                "vimma_screenshot",
                r#"{"tab":"12","full":4000}"#,
                "full must be true or false",
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","elements":true}"#,
                "unknown argument \"elements\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, tool, arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // agent-speed Behaviour 4 (builtin-agent B2): vimma_elements takes query, kinds and full;
    // a step takes query and kinds with elements: true; anything else never reaches Vimma.
    #[test]
    fn element_lists_take_query_kinds_and_full() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (tool, arguments, sent) in [
            (
                "vimma_elements",
                r#"{"tab":"12","query":"oat drink","kinds":["button","link"],"full":true}"#,
                r#"{"full":true,"hrefs":false,"kinds":["button","link"],"query":"oat drink","tab":"12"}"#,
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","full":false}"#,
                r#"{"hrefs":false,"tab":"12"}"#,
            ),
            // agent-browser-parity-2 behaviour 4: the kinds of entries and widgets.
            (
                "vimma_elements",
                r#"{"tab":"12","kinds":["option","tab","menuitem","slider","widget"]}"#,
                r#"{"hrefs":false,"kinds":["option","tab","menuitem","slider","widget"],"tab":"12"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true,"query":"oat"}"#,
                r#"{"elements":true,"hrefs":false,"query":"oat","url":"https://a/"}"#,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":true,"kinds":["field"]}"#,
                r#"{"elements":true,"hrefs":false,"kinds":["field"],"label":"sd","tab":"12"}"#,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"elements":true,"query":"a b"}"#,
                r#"{"elements":true,"fields":[{"label":"sd","value":"x"}],"hrefs":false,"query":"a b","tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, tool, arguments)) else {
                panic!("{tool} {arguments}: not a call");
            };
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let query = "query must be 1 to 200 characters of one line";
        let kinds = "kinds must be distinct kinds of link, button, field, checkbox, radio, select, \
                     click, hover, option, tab, menuitem, slider, widget";
        let with = "query and kinds come only with elements: true";
        let long = format!(r#"{{"tab":"12","query":"{}"}}"#, "a".repeat(201));
        for (tool, arguments, says) in [
            ("vimma_elements", r#"{"tab":"12","query":""}"#, query),
            ("vimma_elements", r#"{"tab":"12","query":"a\nb"}"#, query),
            ("vimma_elements", r#"{"tab":"12","query":1}"#, query),
            ("vimma_elements", long.as_str(), query),
            ("vimma_elements", r#"{"tab":"12","kinds":[]}"#, kinds),
            ("vimma_elements", r#"{"tab":"12","kinds":["menu"]}"#, kinds),
            (
                "vimma_elements",
                r#"{"tab":"12","kinds":["listbox"]}"#,
                kinds,
            ),
            ("vimma_elements", r#"{"tab":"12","kinds":"button"}"#, kinds),
            (
                "vimma_elements",
                r#"{"tab":"12","kinds":["link","link"]}"#,
                kinds,
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","full":"yes"}"#,
                "full must be true or false",
            ),
            ("vimma_open", r#"{"url":"https://a/","query":"oat"}"#, with),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":false,"kinds":["link"]}"#,
                with,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true,"full":true}"#,
                "unknown argument \"full\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, tool, arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // docs/specs/lean-page-reading.md Design 12: an agent's element list leaves out its links'
    // hrefs unless hrefs is true, so vimma-ctl asks the socket's agent-elements, which keeps them
    // unless asked, for a list without them; a step's hrefs comes only with its list.
    #[test]
    fn element_lists_leave_out_hrefs_unless_asked() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (tool, arguments, sent) in [
            (
                "vimma_elements",
                r#"{"tab":"12"}"#,
                r#"{"hrefs":false,"tab":"12"}"#,
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","hrefs":false}"#,
                r#"{"hrefs":false,"tab":"12"}"#,
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","hrefs":true}"#,
                r#"{"hrefs":true,"tab":"12"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true,"hrefs":true}"#,
                r#"{"elements":true,"hrefs":true,"url":"https://a/"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true}"#,
                r#"{"elements":true,"hrefs":false,"url":"https://a/"}"#,
            ),
            // No list, no hrefs: a step without one is sent as before.
            (
                "vimma_open",
                r#"{"url":"https://a/"}"#,
                r#"{"url":"https://a/"}"#,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":true,"hrefs":true}"#,
                r#"{"elements":true,"hrefs":true,"label":"sd","tab":"12"}"#,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"elements":true,"hrefs":true}"#,
                r#"{"elements":true,"fields":[{"label":"sd","value":"x"}],"hrefs":true,"tab":"12"}"#,
            ),
            (
                "vimma_hover",
                r#"{"tab":"12","label":"sd","elements":true}"#,
                r#"{"elements":true,"hrefs":false,"label":"sd","tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, tool, arguments)) else {
                panic!("{tool} {arguments}: not a call");
            };
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let with = "hrefs comes only with elements: true";
        let flag = "hrefs must be true or false";
        for (tool, arguments, says) in [
            ("vimma_elements", r#"{"tab":"12","hrefs":"yes"}"#, flag),
            ("vimma_elements", r#"{"tab":"12","hrefs":1}"#, flag),
            (
                "vimma_open",
                r#"{"url":"https://a/","elements":true,"hrefs":null}"#,
                flag,
            ),
            ("vimma_open", r#"{"url":"https://a/","hrefs":true}"#, with),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","elements":false,"hrefs":false}"#,
                with,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"hrefs":true}"#,
                with,
            ),
            (
                "vimma_hover",
                r#"{"tab":"12","label":"sd","hrefs":true}"#,
                with,
            ),
            (
                "vimma_hover",
                r#"{"tab":"12","release":true,"hrefs":true}"#,
                "a release takes no elements, query, kinds or hrefs",
            ),
            (
                "vimma_screenshot",
                r#"{"tab":"12","hrefs":true}"#,
                "unknown argument \"hrefs\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, tool, arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // docs/specs/lean-page-reading.md Design 13: read on vimma_open, vimma_activate and
    // vimma_fill asks for the overview of the page the step leaves the tab on, with or without
    // the step's list; a false read is left out, as a false flag is, and no other tool takes it.
    #[test]
    fn read_on_a_step_is_checked_and_passed_on() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (tool, arguments, sent) in [
            (
                "vimma_open",
                r#"{"url":"https://a/","read":true}"#,
                r#"{"read":true,"url":"https://a/"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","tab":"4","read":false}"#,
                r#"{"tab":"4","url":"https://a/"}"#,
            ),
            (
                "vimma_open",
                r#"{"url":"https://a/","read":true,"elements":true,"query":"oat"}"#,
                r#"{"elements":true,"hrefs":false,"query":"oat","read":true,"url":"https://a/"}"#,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","read":true}"#,
                r#"{"label":"sd","read":true,"tab":"12"}"#,
            ),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","read":true,"elements":true,"hrefs":true}"#,
                r#"{"elements":true,"hrefs":true,"label":"sd","read":true,"tab":"12"}"#,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"submit":true,"read":true}"#,
                r#"{"fields":[{"label":"sd","value":"x"}],"read":true,"submit":true,"tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, tool, arguments)) else {
                panic!("{tool} {arguments}: not a call");
            };
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let flag = "read must be true or false";
        for (tool, arguments, says) in [
            ("vimma_open", r#"{"url":"https://a/","read":"yes"}"#, flag),
            (
                "vimma_activate",
                r#"{"tab":"12","label":"sd","read":1}"#,
                flag,
            ),
            (
                "vimma_fill",
                r#"{"tab":"12","fields":[{"label":"sd","value":"x"}],"read":null}"#,
                flag,
            ),
            // The list's own arguments still come only with the list.
            (
                "vimma_open",
                r#"{"url":"https://a/","read":true,"hrefs":true}"#,
                "hrefs comes only with elements: true",
            ),
            (
                "vimma_hover",
                r#"{"tab":"12","label":"sd","read":true}"#,
                "unknown argument \"read\"",
            ),
            (
                "vimma_elements",
                r#"{"tab":"12","read":true}"#,
                "unknown argument \"read\"",
            ),
            (
                "vimma_read_page",
                r#"{"tab":"12","read":true}"#,
                "unknown argument \"read\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, tool, arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // docs/specs/hover.md decision 9: vimma_hover names a label from vimma_elements, with the
    // list after it as after a click, or release: true alone; never both, never neither. A false
    // release is left out, as a false flag is.
    #[test]
    fn hover_takes_a_label_or_a_release() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (arguments, sent) in [
            (
                r#"{"tab":"12","label":"sd"}"#,
                r#"{"label":"sd","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","label":"sd","elements":true,"kinds":["button","hover"]}"#,
                r#"{"elements":true,"hrefs":false,"kinds":["button","hover"],"label":"sd","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","label":"sd","release":false}"#,
                r#"{"label":"sd","tab":"12"}"#,
            ),
            (
                r#"{"tab":"12","release":true}"#,
                r#"{"release":true,"tab":"12"}"#,
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_hover", arguments)) else {
                panic!("{arguments}: not a call");
            };
            assert_eq!(call.tool.name(), "vimma_hover");
            assert_eq!(call.tool.command().0, "agent-hover");
            assert_eq!(call.tool.command().1.to_string(), sent, "{arguments}");
        }
        let one = "vimma_hover takes a label, a match or release: true, one of them";
        for (arguments, says) in [
            (r#"{"tab":"12"}"#, one),
            (r#"{"tab":"12","release":false}"#, one),
            (r#"{"tab":"12","label":"sd","release":true}"#, one),
            (r#"{"label":"sd"}"#, "tab"),
            (r#"{"tab":"12","label":"x"}"#, "label"),
            (r##"{"tab":"12","label":"#gear"}"##, "label"),
            (
                r#"{"tab":"12","release":"yes"}"#,
                "release must be true or false",
            ),
            (
                r#"{"tab":"12","release":true,"elements":true}"#,
                "a release takes no elements, query, kinds or hrefs",
            ),
            (
                r#"{"tab":"12","label":"sd","query":"gear"}"#,
                "query and kinds come only with elements: true",
            ),
            (
                r#"{"tab":"12","label":"sd","x":1,"y":2}"#,
                "unknown argument \"x\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(6, "vimma_hover", arguments)) else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    // docs/specs/agent-apis.md (Rust tests): the API tools' arguments are checked as
    // vimma-core's control validator checks them, so a bad one is a tool error the model can
    // correct and nothing reaches Vimma. No tool takes an address to call, a method, a header or
    // a token, and a proposal takes exactly a name, a spec and a base (decision 21).
    #[test]
    fn bad_api_arguments_are_tool_errors_and_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let long_query = format!(r#"{{"service":"github","query":"{}"}}"#, "a".repeat(201));
        let service = "service must be a service name";
        let operation = "operation must be an operation id of 1 to 100";
        for (name, arguments, says) in [
            (
                "vimma_api_find",
                r#"{"query":"issues"}"#,
                "a query or an operation needs a service",
            ),
            (
                "vimma_api_find",
                r#"{"service":"github"}"#,
                "a service takes a query or an operation",
            ),
            (
                "vimma_api_find",
                r#"{"service":"github","query":"issues","operation":"x"}"#,
                "a query or an operation, not both",
            ),
            (
                "vimma_api_find",
                r#"{"service":"GitHub","query":"x"}"#,
                service,
            ),
            (
                "vimma_api_find",
                r#"{"service":"1ab","query":"x"}"#,
                service,
            ),
            (
                "vimma_api_find",
                r#"{"service":"github","query":""}"#,
                "query must be 1 to 200",
            ),
            ("vimma_api_find", &long_query, "query must be 1 to 200"),
            (
                "vimma_api_find",
                r#"{"service":"github","query":"a\nb"}"#,
                "query must be 1 to 200",
            ),
            // vimma-core's isApiQuery refuses \p{Cc} and \p{Cf}: a tab, a zero-width space.
            (
                "vimma_api_find",
                r#"{"service":"github","query":"a\tb"}"#,
                "query must be 1 to 200",
            ),
            (
                "vimma_api_find",
                "{\"service\":\"github\",\"query\":\"a\u{200b}b\"}",
                "query must be 1 to 200",
            ),
            (
                "vimma_api_find",
                r#"{"service":"github","operation":"a b"}"#,
                operation,
            ),
            (
                "vimma_api_find",
                r#"{"service":"github","spec":"https://evil.example/o.json"}"#,
                "unknown argument \"spec\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, name, arguments)) else {
                panic!("{name} {arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{name} {arguments}: {t}");
        }
    }

    // The same for a call, which takes no address, method or header (decision 8), and a
    // proposal, which takes exactly a name, a spec and a base (decision 21).
    #[test]
    fn bad_api_call_and_proposal_arguments_never_reach_vimma() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let many_fields = format!(
            r#"{{"service":"github","operation":"x","fields":[{}]}}"#,
            vec![r#""a""#; 51].join(",")
        );
        let long_spec = format!(
            r#"{{"name":"pets","spec":"https://a.example/{}","base":"https://a.example"}}"#,
            "a".repeat(2048)
        );
        let service = "service must be a service name";
        let operation = "operation must be an operation id of 1 to 100";
        for (name, arguments, says) in [
            ("vimma_api_call", r#"{"operation":"x"}"#, service),
            ("vimma_api_call", r#"{"service":"github"}"#, operation),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","args":[1]}"#,
                "args must be an object of parameters",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","body":"text"}"#,
                "body must be an object, or a list of objects",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","fields":["tïtle"]}"#,
                "fields must be a list of at most 50",
            ),
            (
                "vimma_api_call",
                &many_fields,
                "fields must be a list of at most 50",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","max_chars":0}"#,
                "max_chars must be an integer from 1 to 500000",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","max_chars":500001}"#,
                "max_chars must be an integer from 1 to 500000",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","headers":{"Authorization":"x"}}"#,
                "unknown argument \"headers\"",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","url":"https://evil.example/"}"#,
                "unknown argument \"url\"",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"x","method":"DELETE"}"#,
                "unknown argument \"method\"",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"pets","spec":"https://a.example/o.json","base":"https://a.example","purpose":"p","write":true}"#,
                "unknown argument \"write\"",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"pets","spec":"https://a.example/o.json","base":"https://a.example","purpose":"p","token":"x"}"#,
                "unknown argument \"token\"",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"Pets","spec":"https://a.example/o.json","base":"https://a.example","purpose":"p"}"#,
                "name must be a service name",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"pets","base":"https://a.example","purpose":"p"}"#,
                "spec and base are given together, for a published API",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"pets","spec":"https://a.example/o.json","base":"https://a example","purpose":"p"}"#,
                "base must be an address of 1 to 2048",
            ),
            (
                "vimma_api_propose",
                &long_spec,
                "spec must be an address of 1 to 2048",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, name, arguments)) else {
                panic!("{name} {arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{name} {arguments}: {t}");
        }
    }

    // agent-apis behaviour 38: a batch's calls are 2 to 20 objects of an operation, its args
    // and its body, in place of operation, args and body; a call with both never reaches Vimma.
    #[test]
    fn api_call_takes_a_batch_of_calls_or_one_operation_never_both() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let item = |n: u32| {
            format!(
                r#"{{"operation":"issues/add-labels","args":{{"issue_number":{n}}},"body":{{"labels":["triage"]}}}}"#
            )
        };
        let calls = |n: u32| (1..=n).map(item).collect::<Vec<_>>().join(",");
        let batch = format!(
            r#"{{"service":"github","calls":[{}],"fields":["name"],"max_chars":4000}}"#,
            calls(2)
        );
        let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_api_call", &batch)) else {
            panic!("a batch did not reach Vimma");
        };
        assert_eq!(call.tool.name(), "vimma_api_call");
        let (sent, args) = call.tool.command();
        assert_eq!(sent, "agent-api-call");
        assert_eq!(args, crate::json::parse(&batch).unwrap());
        let twenty = format!(r#"{{"service":"github","calls":[{}]}}"#, calls(20));
        assert!(matches!(
            handle(&mut p, &call_line(6, "vimma_api_call", &twenty)),
            Action::Call(_)
        ));
        let size = "calls must be a list of 2 to 20 writes, each an object with an operation";
        let one = format!(r#"{{"service":"github","calls":[{}]}}"#, calls(1));
        let many = format!(r#"{{"service":"github","calls":[{}]}}"#, calls(21));
        let both = format!(
            r#"{{"service":"github","operation":"x","calls":[{}]}}"#,
            calls(2)
        );
        let with_body = format!(
            r#"{{"service":"github","body":{{}},"calls":[{}]}}"#,
            calls(2)
        );
        let not_object = format!(r#"{{"service":"github","calls":[{},7]}}"#, item(1));
        let no_operation = format!(
            r#"{{"service":"github","calls":[{},{{"args":{{}}}}]}}"#,
            item(1)
        );
        let bad_args = format!(
            r#"{{"service":"github","calls":[{},{{"operation":"x","args":[1]}}]}}"#,
            item(1)
        );
        let bad_body = format!(
            r#"{{"service":"github","calls":[{},{{"operation":"x","body":"text"}}]}}"#,
            item(1)
        );
        let bad_list = format!(
            r#"{{"service":"github","calls":[{},{{"operation":"x","body":[{{"a":1}},null]}}]}}"#,
            item(1)
        );
        let stray = format!(
            r#"{{"service":"github","calls":[{},{{"operation":"x","method":"DELETE"}}]}}"#,
            item(1)
        );
        let either = "calls replaces operation, args and body: send one or the other";
        for (arguments, says) in [
            (one.as_str(), size),
            (many.as_str(), size),
            (r#"{"service":"github","calls":"x"}"#, size),
            (both.as_str(), either),
            (with_body.as_str(), either),
            (
                not_object.as_str(),
                "calls[1] must be an object with an operation, and its args and body",
            ),
            (
                no_operation.as_str(),
                "calls[1].operation must be an operation id of 1 to 100",
            ),
            (
                bad_args.as_str(),
                "calls[1].args must be an object of parameters",
            ),
            (
                bad_body.as_str(),
                "calls[1].body must be an object, or a list of objects",
            ),
            (
                bad_list.as_str(),
                "calls[1].body must be an object, or a list of objects",
            ),
            (stray.as_str(), "unknown argument \"calls[1].method\""),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(7, "vimma_api_call", arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    /// recorded-apis decision 53: a body is an object or a list of objects, nothing else; how
    /// many elements, and whether the operation takes a list, is the browser's check.
    #[test]
    fn a_list_body_holds_only_objects() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for body in [r#"[{"a":1},2]"#, r#"[[{"a":1}]]"#, r#"[{"a":1},null]"#, "7"] {
            let arguments = format!(r#"{{"service":"shop","operation":"x","body":{body}}}"#);
            let Action::Reply(r) = handle(&mut p, &call_line(7, "vimma_api_call", &arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(
                t.contains("body must be an object, or a list of objects"),
                "{arguments}: {t}"
            );
        }
        for body in ["[]", "[{}]", r#"[{"a":[1]},{"b":{"c":2}}]"#] {
            let arguments = format!(r#"{{"service":"shop","operation":"x","body":{body}}}"#);
            assert!(
                matches!(
                    handle(&mut p, &call_line(8, "vimma_api_call", &arguments)),
                    Action::Call(_)
                ),
                "{arguments}: refused"
            );
        }
    }

    /// docs/specs/agent-export.md behaviour 13, decision 12: `save_as` names a `.csv` or `.json`
    /// file for one read's whole reply, never with `calls`; Vimma checks the name's other rules
    /// and that the operation reads.
    #[test]
    fn api_call_takes_save_as_a_csv_or_json_name_never_with_calls() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let one = r#"{"service":"petstore","operation":"findPetsByStatus","fields":["id"],"save_as":"pets.csv"}"#;
        let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_api_call", one)) else {
            panic!("a save_as call did not reach Vimma");
        };
        let (sent, args) = call.tool.command();
        assert_eq!(sent, "agent-api-call");
        assert_eq!(args, crate::json::parse(one).unwrap());
        let json = r#"{"service":"petstore","operation":"x","save_as":"pets (2024).json"}"#;
        assert!(matches!(
            handle(&mut p, &call_line(6, "vimma_api_call", json)),
            Action::Call(_)
        ));
        let ext = "save_as must be a file name ending in .csv or .json";
        for (arguments, says) in [
            (
                r#"{"service":"p","operation":"x","save_as":"pets.md"}"#,
                ext,
            ),
            (
                r#"{"service":"p","operation":"x","save_as":"a/pets.csv"}"#,
                ext,
            ),
            (
                r#"{"service":"p","operation":"x","save_as":".pets.csv"}"#,
                ext,
            ),
            (r#"{"service":"p","operation":"x","save_as":7}"#, ext),
            (
                r#"{"service":"p","calls":[{"operation":"a"},{"operation":"b"}],"save_as":"x.json"}"#,
                "save_as saves one read's reply: it cannot go with calls",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(7, "vimma_api_call", arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
    }

    /// docs/specs/agent-apis.md behaviour 35: a proposal says what the agent means to do with the
    /// service, in one printable line of at most 120 characters, and may cut it to at most 16
    /// tags or paths; the browser checks both again before it asks.
    /// docs/specs/recorded-apis.md behaviour 46: a start needs a name and a tab, a stop takes
    /// neither, and nothing else is taken.
    #[test]
    fn api_record_start_needs_a_name_and_a_tab() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let Action::Call(call) = handle(
            &mut p,
            &call_line(
                5,
                "vimma_api_record",
                r#"{"action":"start","name":"shop","tab":"12"}"#,
            ),
        ) else {
            panic!("not a call")
        };
        assert_eq!(
            call.tool,
            ToolCall::ApiRecord(RecordAction::Start {
                name: "shop".into(),
                tab: "12".into()
            })
        );
        for (arguments, says) in [
            (
                r#"{"action":"start","tab":"12"}"#,
                "name must be a service name",
            ),
            (
                r#"{"action":"start","name":"Shop","tab":"12"}"#,
                "name must be a service name",
            ),
            (
                r#"{"action":"start","name":"shop"}"#,
                "tab must be a tab id",
            ),
            (
                r#"{"action":"start","name":"shop","tab":"x"}"#,
                "tab must be a tab id",
            ),
            (
                r#"{"action":"start","name":"shop","tab":"1","site":"a.example"}"#,
                "site",
            ),
            (r#"{"name":"shop","tab":"1"}"#, "action must be"),
            (r#"{"action":"pause"}"#, "action must be"),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, "vimma_api_record", arguments))
            else {
                panic!("{arguments}: reached Vimma")
            };
            assert!(r.to_string().contains(says), "{arguments}: {r}");
        }
    }

    #[test]
    fn api_record_stop_takes_neither() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let Action::Call(call) = handle(
            &mut p,
            &call_line(5, "vimma_api_record", r#"{"action":"stop"}"#),
        ) else {
            panic!("not a call")
        };
        assert_eq!(call.tool, ToolCall::ApiRecord(RecordAction::Stop));
        for arguments in [
            r#"{"action":"stop","name":"shop"}"#,
            r#"{"action":"stop","tab":"12"}"#,
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, "vimma_api_record", arguments))
            else {
                panic!("{arguments}: reached Vimma")
            };
            assert!(
                r.to_string()
                    .contains("a stop takes no name and no tab: it ends the recording you started"),
                "{arguments}: {r}"
            );
        }
    }

    #[test]
    fn api_propose_takes_a_purpose_and_an_optional_only() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let head = r#""name":"pets","spec":"https://a.example/o.json","base":"https://a.example""#;
        let purpose = "purpose must be 1 to 120 printable characters on one line";
        let only =
            "only must be a list of at most 16 tags or paths of 1 to 200 printable characters";
        let long_purpose = format!("{{{head},\"purpose\":\"{}\"}}", "x".repeat(121));
        let wide_purpose = format!("{{{head},\"purpose\":\"{}\"}}", "ä".repeat(120));
        let seventeen: Vec<String> = (0..17).map(|i| format!("\"t{i}\"")).collect();
        let many = format!(
            "{{{head},\"purpose\":\"p\",\"only\":[{}]}}",
            seventeen.join(",")
        );
        let sixteen = format!(
            "{{{head},\"purpose\":\"p\",\"only\":[{}]}}",
            seventeen[..16].join(",")
        );
        let long_entry = format!(
            "{{{head},\"purpose\":\"p\",\"only\":[\"{}\"]}}",
            "x".repeat(201)
        );
        for (arguments, says) in [
            (format!("{{{head}}}"), purpose),
            (format!(r#"{{{head},"purpose":""}}"#), purpose),
            (format!(r#"{{{head},"purpose":"   "}}"#), purpose),
            (format!(r#"{{{head},"purpose":1}}"#), purpose),
            (format!(r#"{{{head},"purpose":"a\nb"}}"#), purpose),
            (format!(r#"{{{head},"purpose":"a\u202eb"}}"#), purpose),
            (format!(r#"{{{head},"purpose":"a\u2028b"}}"#), purpose),
            (long_purpose, purpose),
            (format!(r#"{{{head},"purpose":"p","only":"issues"}}"#), only),
            (format!(r#"{{{head},"purpose":"p","only":[""]}}"#), only),
            (format!(r#"{{{head},"purpose":"p","only":[1]}}"#), only),
            (format!(r#"{{{head},"purpose":"p","only":["a\tb"]}}"#), only),
            (many, only),
            (long_entry, only),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, "vimma_api_propose", &arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
        for arguments in [
            format!(r#"{{{head},"purpose":"list the pets"}}"#),
            wide_purpose,
            format!(r#"{{{head},"purpose":"p","only":[]}}"#),
            format!(r#"{{{head},"purpose":"p","only":["pet","/store/{{id}}"]}}"#),
            sixteen,
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_api_propose", &arguments))
            else {
                panic!("{arguments}: not a call");
            };
            let (sent, args) = call.tool.command();
            assert_eq!(sent, "agent-api-propose");
            assert_eq!(args, crate::json::parse(&arguments).unwrap(), "{arguments}");
        }
    }

    /// docs/specs/recorded-apis.md behaviour 16, I13: a proposal of a recording names 1 to 20
    /// seen operations by id and no address; spec and base come together or not at all, and the
    /// browser checks the ids against the seen list before it asks.
    #[test]
    fn api_propose_of_a_recording_names_seen_operations() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        let together = "spec and base are given together, for a published API; leave both out to \
                        propose operations of a recording";
        let ids = "only must be a list of 1 to 20 operation ids of the recording, from \
                   vimma_api_find: 1 to 100 of letters, digits, _ . / : and -";
        let head = r#""name":"shop","purpose":"weekly groceries""#;
        let list = |n: usize| {
            (0..n)
                .map(|i| format!("\"get-api-items-{i}\""))
                .collect::<Vec<_>>()
                .join(",")
        };
        let long_id = format!("{{{head},\"only\":[\"{}\"]}}", "x".repeat(101));
        for (arguments, says) in [
            (
                format!(r#"{{{head},"spec":"https://a.example/o.json","only":["a"]}}"#),
                together,
            ),
            (
                format!(r#"{{{head},"base":"https://a.example","only":["a"]}}"#),
                together,
            ),
            // Both given: a published API's, each checked as an address.
            (
                r#"{"name":"pets","spec":1,"base":"https://a.example","purpose":"p"}"#.to_string(),
                "spec must be an address of 1 to 2048",
            ),
            (format!("{{{head}}}"), ids),
            (format!(r#"{{{head},"only":[]}}"#), ids),
            (format!(r#"{{{head},"only":[{}]}}"#, list(21)), ids),
            (format!(r#"{{{head},"only":["get api products"]}}"#), ids),
            (format!(r#"{{{head},"only":["ok",""]}}"#), ids),
            (format!(r#"{{{head},"only":["a\u202eb"]}}"#), ids),
            (format!(r#"{{{head},"only":["é"]}}"#), ids),
            (format!(r#"{{{head},"only":[1]}}"#), ids),
            (format!(r#"{{{head},"only":"get-api-products-p1"}}"#), ids),
            (long_id, ids),
            (
                r#"{"name":"Shop","purpose":"p","only":["a"]}"#.to_string(),
                "name must be a service name",
            ),
            (
                r#"{"name":"shop","purpose":"a\nb","only":["a"]}"#.to_string(),
                "purpose must be 1 to 120 printable characters on one line",
            ),
            (
                format!(r#"{{{head},"only":["a"],"record":true}}"#),
                "unknown argument \"record\"",
            ),
        ] {
            let Action::Reply(r) = handle(&mut p, &call_line(5, "vimma_api_propose", &arguments))
            else {
                panic!("{arguments}: reached Vimma");
            };
            let t = tool_error_text(&r);
            assert!(t.contains(says), "{arguments}: {t}");
        }
        for arguments in [
            format!(r#"{{{head},"only":["get-api-products-p1"]}}"#),
            format!(r#"{{{head},"only":[{}]}}"#, list(20)),
            format!(
                r#"{{{head},"only":["api:query-SearchProducts","get-api/v2.products_p1","{}"]}}"#,
                "x".repeat(100)
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, "vimma_api_propose", &arguments))
            else {
                panic!("{arguments}: not a call");
            };
            let (sent, args) = call.tool.command();
            assert_eq!(sent, "agent-api-propose");
            // Nothing is added: no spec, no base, the ids as given.
            assert_eq!(args, crate::json::parse(&arguments).unwrap(), "{arguments}");
        }
    }

    // The API tools take the agent commands' own argument names, and a find with no arguments
    // is the list of services (agent-apis behaviour 9).
    #[test]
    fn api_tools_send_their_agent_commands() {
        let mut p = Protocol::new();
        reply(&mut p, INIT);
        for (name, arguments, command) in [
            ("vimma_api_find", "{}", "agent-api-find"),
            (
                "vimma_api_find",
                r#"{"service":"github","query":"list issues"}"#,
                "agent-api-find",
            ),
            (
                "vimma_api_find",
                r#"{"service":"github","operation":"issues/list-for-repo"}"#,
                "agent-api-find",
            ),
            (
                "vimma_api_call",
                r#"{"service":"github","operation":"issues/create","args":{"owner":"o","repo":"r"},"body":{"title":"Crash","labels":["bug"]},"fields":["number"],"max_chars":1000}"#,
                "agent-api-call",
            ),
            // recorded-apis decision 53: a list of objects, for an operation whose page sends
            // one, alone and in a batch.
            (
                "vimma_api_call",
                r#"{"service":"shop","operation":"patch-api-basket-p1","args":{"p1":"b-1"},"body":[{"productId":"6410405082657","amount":2},{}]}"#,
                "agent-api-call",
            ),
            (
                "vimma_api_call",
                r#"{"service":"shop","calls":[{"operation":"patch-api-basket-p1","body":[{"amount":1}]},{"operation":"post-api-list","body":{"a":1}}]}"#,
                "agent-api-call",
            ),
            (
                "vimma_api_propose",
                r#"{"name":"petstore","spec":"https://petstore3.swagger.io/api/v3/openapi.json","base":"https://petstore3.swagger.io/api/v3","purpose":"list the pets that are sold","only":["pet"]}"#,
                "agent-api-propose",
            ),
        ] {
            let Action::Call(call) = handle(&mut p, &call_line(5, name, arguments)) else {
                panic!("{name} {arguments}: not a call");
            };
            assert_eq!(call.tool.name(), name);
            let (sent, args) = call.tool.command();
            assert_eq!(sent, command);
            assert_eq!(args, crate::json::parse(arguments).unwrap(), "{arguments}");
        }
    }
}
