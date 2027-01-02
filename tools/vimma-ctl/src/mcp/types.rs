/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! The checked forms of what the client sends and of what is done with it: the revision, the
//! client's label, a tool call and its arguments, and the outcome of a line.

use super::{object, text};
use crate::json::Value;
use std::collections::BTreeMap;
use std::time::Duration;

/// Which revision a request is served under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Era {
    /// 2025-11-25 or 2025-06-18, after `initialize`.
    Legacy,
    /// 2026-07-28: `resultType` and `_meta` serverInfo in every result.
    Modern,
}

/// The MCP client's self-reported name, a label for the question in Vimma and never proof.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClientLabel {
    pub name: String,
    pub version: Option<String>,
}

/// `vimma_read_page`'s `format`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Markdown,
    Text,
}

/// What part of a page `vimma_read_page` asks for (docs/specs/lean-page-reading.md Design 1, 2,
/// 10): the overview unless a part or a format is given; the whole text with a format alone.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadPart {
    Overview,
    Whole,
    /// A section's number in the outline, as the protocol takes it: "1" to "50".
    Section(String),
    /// Words that every passage holds.
    Find(String),
    /// A range of the text from this character offset, `max_chars` long.
    Offset(u64),
}

/// How an element list was filtered (builtin-agent B2): not at all, by `kinds` alone, which keep
/// to the screen, or by a `query`, which reaches the whole page (agent-browser-parity P14).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Filter {
    None,
    Kinds,
    Query,
}

impl Filter {
    /// Whether the list was filtered at all.
    pub(super) fn any(self) -> bool {
        self != Filter::None
    }
}

/// A tool call, checked: one agent command (decision 5's table).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ToolCall {
    Tabs,
    Read {
        tab: String,
        format: Option<Format>,
        max_chars: Option<u64>,
        part: ReadPart,
        /// Links keep their URLs (a section, find or range only, Design 7).
        links: bool,
    },
    /// With `elements`, waits for the page and returns its element list (issue #584).
    /// With `read`, the overview of the page it loaded too (lean-page-reading Design 13), as
    /// for `Activate` and `Fill`.
    Open {
        url: String,
        tab: Option<String>,
        /// agent-main-tab behaviour 2: a new tab rather than the session's main tab.
        new_tab: bool,
        elements: bool,
        filters: ListFilters,
        read: bool,
    },
    Close {
        tab: String,
    },
    /// mcp-drive D8: Vimma's own page keys in an agent tab; agent-browser-parity P14: first, a
    /// label's element scrolled into view. `keys` is empty only with a label.
    Keys {
        tab: String,
        keys: String,
        label: Option<String>,
    },
    /// mcp-drive D2: the agent workspace brought to the front with this tab selected.
    Show {
        tab: String,
    },
    /// mcp-forms F2: the tab's buttons, fields and links with hint labels; only those the
    /// filters keep (builtin-agent B2), and every line, also those as in the conversation's last
    /// list of the site, when `full` (agent-speed S4).
    Elements {
        tab: String,
        filters: ListFilters,
        full: bool,
    },
    /// mcp-forms F8: a click on one element of the tab, by its label from `Elements`; two
    /// clicks and a dblclick when `double` (agent-browser-parity P17).
    Activate {
        tab: String,
        target: Target,
        elements: bool,
        filters: ListFilters,
        read: bool,
        double: bool,
    },
    /// mcp-forms F12: fields of the tab set by their labels from `Elements`, then perhaps the
    /// form submitted (F15).
    Fill {
        tab: String,
        fields: Vec<FillField>,
        submit: Option<FillSubmit>,
        elements: bool,
        filters: ListFilters,
        read: bool,
    },
    /// mcp-forms F18: an image of the tab's viewport, with the labels of the last `Elements`
    /// drawn on it when `labels` (F20); full size when `full` (issue #584); with `label`, of
    /// that element's box with a margin instead (agent-browser-parity behaviour 9).
    Screenshot {
        tab: String,
        labels: bool,
        full: bool,
        label: Option<String>,
        /// agent-browser-parity P19: a base name ending in `.png` to save the image as, in the
        /// agent download folder after a question, in place of returning it.
        save_as: Option<String>,
    },
    /// mcp-forms F22: the tab's script errors and failed requests, only those after `since`
    /// (ms since the epoch) when given, chosen by `filters` (agent-browser-parity behaviour 11).
    Console {
        tab: String,
        since: Option<u64>,
        filters: ConsoleFilters,
    },
    /// agent-browser-parity behaviour 10: a wait until `text` is on the tab's page or an
    /// element there matches `query`, for `timeout` seconds (Vimma's default when none); with
    /// agent-browser-parity-2's conditions and returns in `more`.
    Wait {
        tab: String,
        text: Option<String>,
        query: Option<String>,
        timeout: Option<u8>,
        more: WaitMore,
    },
    /// agent-browser-parity P22: fixed facts about the element a label of `Elements` names.
    Inspect {
        tab: String,
        label: String,
    },
    /// agent-browser-parity P16: one key of a fixed set sent to the element a label of
    /// `Elements` or a match names, the page after it as after a click.
    Press {
        tab: String,
        target: Target,
        key: String,
        elements: bool,
        filters: ListFilters,
        read: bool,
    },
    /// agent-browser-parity P23: a task in one line and the sites it will use, asked of the user
    /// in one question.
    Plan {
        task: String,
        sites: Vec<String>,
    },
    /// docs/specs/hover.md decision 9: one element of the tab hovered by its label from
    /// `Elements` or by a match, held until released; or, with neither, the connection's hover
    /// there released.
    Hover {
        tab: String,
        target: Option<Target>,
        elements: bool,
        filters: ListFilters,
    },
    /// bookmarklets B12: one of the user's bookmarklets, by its exact title, run in the tab.
    /// A title only, never a URL or script.
    Bookmarklet {
        tab: String,
        name: String,
    },
    /// docs/specs/agent-apis.md behaviours 9 and 10: with no service, the services of
    /// apis/; with one, its operations that match a query, or one operation's signature.
    ApiFind {
        service: Option<String>,
        query: Option<String>,
        operation: Option<String>,
    },
    /// agent-apis behaviour 11: one operation of a service, its path and query arguments by
    /// name, its body, the fields to keep and a cap; never a method, an address or a header.
    /// agent-export behaviour 13: `save_as`, a file name for the whole reply of a read.
    ApiCall {
        service: String,
        operation: String,
        args: Option<JsonObject>,
        body: Option<JsonBody>,
        fields: Option<Vec<String>>,
        max_chars: Option<u64>,
        save_as: Option<String>,
    },
    /// agent-apis behaviour 38: 2 to 20 writes of one service under one question, each an
    /// operation with its arguments and body, the fields to keep and the cap they share.
    ApiBatch {
        service: String,
        calls: Vec<ApiItem>,
        fields: Option<Vec<String>>,
        max_chars: Option<u64>,
    },
    /// agent-apis behaviour 22: a service for apis/, as exactly a name, a spec and a base.
    ApiPropose {
        name: String,
        /// With `base`, a published API's description; both `None` for a recording
        /// (docs/specs/recorded-apis.md behaviour 16).
        spec: Option<String>,
        base: Option<String>,
        purpose: String,
        only: Option<Vec<String>>,
    },
    /// docs/specs/recorded-apis.md behaviour 46: a start names a service and one of the
    /// caller's tabs, whose site Vimma reads; a stop names neither.
    ApiRecord(RecordAction),
}

/// What `vimma_api_record` asks for (recorded-apis behaviour 46).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecordAction {
    Start { name: String, tab: String },
    Stop,
}

/// A JSON object an API call passes on as it came (its `args` and `body`), which the browser
/// checks against the operation (vimma-core's api-request.ts).
#[derive(Debug, Clone, PartialEq)]
pub struct JsonObject(pub BTreeMap<String, Value>);

/// An API call's body as it came: a JSON object, or a list of JSON objects for an operation whose
/// page sends a list (recorded-apis decision 53). The browser checks it against the operation.
#[derive(Debug, Clone, PartialEq)]
pub enum JsonBody {
    Object(JsonObject),
    List(Vec<JsonObject>),
}

impl JsonBody {
    /// The body as the agent command carries it.
    pub fn value(&self) -> Value {
        match self {
            JsonBody::Object(o) => Value::Object(o.0.clone()),
            JsonBody::List(items) => {
                Value::Array(items.iter().map(|o| Value::Object(o.0.clone())).collect())
            }
        }
    }
}

/// One write of a batch (agent-apis behaviour 38): an operation, its path and query arguments by
/// name, and its body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiItem {
    pub operation: String,
    pub args: Option<JsonObject>,
    pub body: Option<JsonBody>,
}

// Parsed JSON holds no NaN, so equality is total.
impl Eq for JsonObject {}
impl Eq for JsonBody {}

/// An element list's filters (builtin-agent B2, agent-speed Behaviour 4): words its lines must
/// hold, and the kinds they must be; vimma-core's `checkListFilters`. With them, whether its
/// links keep their hrefs (docs/specs/lean-page-reading.md Design 12), which is no filter: it
/// leaves out no line.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ListFilters {
    pub query: Option<String>,
    pub kinds: Option<Vec<String>>,
    pub hrefs: bool,
}

impl ListFilters {
    pub(super) fn any(&self) -> bool {
        self.query.is_some() || self.kinds.is_some()
    }

    /// The list's arguments, for a command that returns one. `hrefs` is always sent, because
    /// the socket's list keeps its hrefs unless asked without them, as a script reads it.
    pub(super) fn insert_into(&self, args: &mut BTreeMap<String, Value>) {
        args.insert("hrefs".into(), Value::Bool(self.hrefs));
        if let Some(query) = &self.query {
            args.insert("query".into(), text(query));
        }
        if let Some(kinds) = &self.kinds {
            args.insert(
                "kinds".into(),
                Value::Array(kinds.iter().map(|k| text(k)).collect()),
            );
        }
    }
}

/// A wait's conditions and returns of agent-browser-parity-2 (behaviours 8 to 11, decision 19):
/// a text that must go, a query that must stop matching, a label whose line must change, and the
/// element list (with or without its links' hrefs) and the overview once a condition held.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct WaitMore {
    pub text_gone: Option<String>,
    pub query_gone: Option<String>,
    pub changes: Option<String>,
    pub elements: bool,
    pub hrefs: bool,
    pub read: bool,
}

/// A console read's filters (agent-browser-parity behaviour 11, P18): words its entries must
/// hold, at most how many, which levels, and whether to list every request; vimma-core's
/// `agent-console` check.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ConsoleFilters {
    pub pattern: Option<String>,
    pub limit: Option<u8>,
    pub levels: Option<Vec<String>>,
    /// `requests: "all"`: the requests that did not fail as well (agent-browser-parity P18).
    pub requests_all: bool,
}

impl ConsoleFilters {
    /// The filters' arguments, those given only.
    pub(super) fn insert_into(&self, args: &mut BTreeMap<String, Value>) {
        if let Some(pattern) = &self.pattern {
            args.insert("pattern".into(), text(pattern));
        }
        if let Some(limit) = self.limit {
            args.insert("limit".into(), Value::Number(f64::from(limit)));
        }
        if let Some(levels) = &self.levels {
            args.insert(
                "levels".into(),
                Value::Array(levels.iter().map(|l| text(l)).collect()),
            );
        }
        if self.requests_all {
            args.insert("requests".into(), text("all"));
        }
    }
}

/// One field of a `vimma_fill`: its label or match, and what to set it to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FillField {
    pub target: Target,
    pub value: FillValue,
}

/// The element a step acts on: a label from the agent's `vimma_elements` list, or words and a
/// kind that Vimma resolves to exactly one element of the page (docs/specs/agent-act-by-match.md
/// behaviours 1 and 2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Label(String),
    Match(Match),
}

/// A match's words and kind, checked as a list's query and kinds are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Match {
    pub query: String,
    pub kind: String,
}

impl Target {
    /// The target as the command's argument: `label`, or `match` with its two fields.
    pub fn insert_into(&self, args: &mut BTreeMap<String, Value>) {
        match self {
            Self::Label(label) => {
                args.insert("label".into(), text(label));
            }
            Self::Match(m) => {
                args.insert(
                    "match".into(),
                    object([("query", text(&m.query)), ("kind", text(&m.kind))]),
                );
            }
        }
    }
}

/// A text for a text field, a text area or a select; true or false for a checkbox or radio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FillValue {
    Text(String),
    Flag(bool),
}

/// How a `vimma_fill` submits its form afterwards (mcp-forms F15).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FillSubmit {
    /// `true`: the form's default submission, as Enter in a field sends it.
    Form,
    /// A submit button's label, from `Elements`.
    Button(String),
}

/// A `tools/call` to forward to Vimma.
#[derive(Debug, Clone, PartialEq)]
pub struct Call {
    /// The MCP request id, echoed in the response.
    pub id: Value,
    pub era: Era,
    pub tool: ToolCall,
}

/// What a line from the MCP client asks of the server.
#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Nothing to do: a notification, or a response the client sent.
    None,
    /// Write this response.
    Reply(Value),
    /// Ask Vimma, then answer with [`tool_result`](super::tool_result).
    Call(Call),
    /// Ask Vimma for each step of a `vimma_batch` in turn, then answer with
    /// [`Batch::response`](super::Batch::response) (agent-browser-parity behaviour 12).
    Batch(super::Batch),
    /// `notifications/cancelled` for this request id.
    Cancel(Value),
}

/// Why a tool call has no result from Vimma. Each becomes a tool error the model can act on
/// (decision 5): the call was well formed, so it is not a JSON-RPC error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Failure {
    /// Vimma said no: `user`, `timeout`, `busy`, `muted` (three noes, for a minute), `ignored`
    /// (the user's `x`, until it reconnects), `changed`, `cancelled` or `in-use`. `waited` is how
    /// long the call waited, which names the timeout.
    Denied { reason: String, waited: Duration },
    /// Vimma said `busy` with `retryAfter`: one of this connection's per-minute rates is used up.
    /// `message` names the limit; `retry_after` is when the next call is allowed.
    RateLimited {
        message: String,
        retry_after: Duration,
    },
    /// Vimma answered with another error code.
    Refused { code: String, message: String },
    /// No discovery file, a stale one, or nothing listening.
    NotRunning(String),
    /// Run by Vimma with a ticket, and nothing listens for it: the task ended or was stopped.
    TaskEnded(String),
    /// Vimma runs, but its agent role is off.
    McpOff,
    /// Vimma speaks only this older protocol.
    TooOld(u64),
    /// Vimma's control socket has no room for another connection.
    Busy,
    /// More calls are waiting here than Vimma would take.
    TooMany,
    /// The connection closed before the request was sent.
    Dropped,
    /// Held here, never sent, and no room for it within this long.
    NoAnswer(Duration),
    /// The request was sent and no answer came within this long: it may have run
    /// (agent-browser-parity-2 behaviour 17).
    Lost(Duration),
    /// The request was sent and the connection closed before its answer: it may have run.
    LostLink,
    /// Vimma broke the protocol.
    Protocol(String),
}
