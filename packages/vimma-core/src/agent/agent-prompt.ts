/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The agent question line, pure (docs/specs/vimma-mcp.md, sub-PR 2b): when it may open by
 * itself (decision 14), what it says (13), what each key does (13, 20), the notices and the
 * desktop notification's text (15, 16, 23), the status bar's agent state (24), full control's
 * question (29 C) and `:control` (29 D), and the checkpoints' questions and notices, for
 * sending a form and paying (docs/specs/mcp-checkpoints.md). The browser's ui/agent-prompt.mts draws it and
 * host/agent-ui.mts runs it; every value here is plain text, set as text there (security.md C1).
 */

import { AGENT_GLYPH, FORM_ALLOWANCE_SENDS, isBuiltinConn } from "./agent.ts";
import { pageText } from "./agent-checkpoint.ts";
import { DOWNLOAD_TOOL, formatBytes } from "./agent-downloads.ts";
import { SAVE_TOOL, saveMeasure } from "./agent-save.ts";
import { displayUrl, truncate } from "../ui/statusbar.ts";
import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";
import { escaped, fetchedFromText, tokenFromText } from "../api/api-agent.ts";
import { changesAsked } from "../api/recorded-description.ts";
import { RECORD_SENTENCES } from "../api/api-services.ts";
import { quoteLikes } from "../text/strings.ts";
import { textWidth } from "../text/textwidth.ts";
import { NEW_SITE, NEW_SITE_HINT, secretWords } from "./task-sites.ts";
import { PLAN_TOOL } from "./agent-plan.ts";
import type { AskMode, ConnId, LogEntry } from "./agent.ts";

/** No key for this long before the question may open by itself (decision 14). */
export const QUIET_MS = 1500;
/** The question a new full-control connection asks while MCP is on (decision 29 C). */
export const FULL_CONTROL = "full_control";
/** A full-control client's code: 4 of 2-9 and A-Z without I and O (security.md S13). */
export const FULL_CODE = /^[2-9A-HJ-NP-Z]{4}$/;
/** Titles in the question are cut at this many columns (decision 13). */
export const TITLE_COLUMNS = 60;
/** `◇ agent ·` shows this long after a request ran (decision 24). */
export const RAN_MS = 2000;
/** The longest `:control on <minutes>` (decision 29 D). */
export const CONTROL_MAX_MINUTES = 1440;
/**
 * What a download no agent connection asked for calls itself (decision 31): a page's own, or one
 * the agent that opened its tab is gone from. It cannot be granted, and `x` is a plain no.
 */
export const PAGE_CLIENT = "a page in the agent workspace";
/** Digits a grant's count may have: 1440 is the most a grant can be. */
const MAX_COUNT_DIGITS = 4;

export type Label = { client?: string; version?: string; via?: string } | null | undefined;
/**
 * A payment checkpoint's: the paying frame's host (`site`) and the tab's (`top`), the page's
 * total, the keys or the control's text that pay, and `underM`, how many writes a standing
 * allowance ran under the grant on the site, or on `underMOn` when none ran there
 * (recorded-apis decision 50).
 */
export type PayWhat = {
  site?: unknown;
  top?: unknown;
  total?: unknown;
  keys?: unknown;
  text?: unknown;
  underM?: unknown;
  underMOn?: unknown;
};
/** Where a form goes, and how many fields it sends. */
export type SubmitWhat = { method?: unknown; action?: unknown; host?: unknown; fields?: unknown };
/** What a form sends (mcp-checkpoints Behaviour 4). */
export type SentWhat = { fields?: unknown; hidden?: unknown; more?: unknown; unread?: unknown };
/**
 * A question's `what` as the gate asks it: plain data, each value cleaned where it is shown.
 * Which keys a question has depends on its tool; the values are the page's or the agent's.
 * `refused`: why Vimma refused an API call before anything was sent (recorded-apis behaviour
 * 24). `newSite`: under a grant, an address the agent wrote to a site the task has not used, whose
 * `y` allows that site (docs/specs/agent-task-sites.md T5); `offTask` and `secrets`: a show's
 * or a payment's page is on such a site, and the fields it asks for (T7).
 * A `pay`, `submit`, `sent` or `here` that is not an object (`true`) still reads as one without
 * keys: none of the keys read is a property of a boolean, number or string.
 */
export type What = {
  pay?: PayWhat | null;
  submit?: SubmitWhat | null;
  sent?: SentWhat | null;
  here?: { site?: unknown } | null;
  current?: unknown;
  tab?: unknown;
  index?: unknown;
  title?: unknown;
  url?: unknown;
  host?: unknown;
  keys?: unknown;
  /** The key a `vimma_press` sends (agent-browser-parity P16). */
  key?: unknown;
  followed?: unknown;
  label?: unknown;
  kind?: unknown;
  text?: unknown;
  fields?: unknown;
  elements?: unknown;
  count?: unknown;
  code?: unknown;
  name?: unknown;
  size?: unknown;
  type?: unknown;
  ext?: unknown;
  danger?: unknown;
  unscanned?: unknown;
  bookmarklet?: unknown;
  service?: unknown;
  /** A saved screenshot's site (agent-browser-parity P19). */
  screenshotOf?: unknown;
  part?: unknown;
  width?: unknown;
  height?: unknown;
  method?: unknown;
  detail?: unknown;
  body?: unknown;
  token?: unknown;
  write?: unknown;
  proposal?: unknown;
  proposed?: unknown;
  spec?: unknown;
  base?: unknown;
  lifetime?: unknown;
  purpose?: unknown;
  operations?: unknown;
  specHost?: unknown;
  whole?: unknown;
  rows?: unknown;
  lines?: unknown;
  dir?: unknown;
  batch?: unknown;
  summary?: unknown;
  long?: unknown;
  headers?: unknown;
  widen?: unknown;
  access?: unknown;
  only?: unknown;
  added?: unknown;
  cut?: unknown;
  more?: unknown;
  pages?: unknown;
  remain?: unknown;
  recorded?: unknown;
  site?: unknown;
  reads?: unknown;
  writes?: unknown;
  total?: unknown;
  session?: unknown;
  age?: unknown;
  signIn?: unknown;
  keepWrites?: unknown;
  keeps?: unknown;
  writesOff?: unknown;
  /** `[mcp] ask` when a recorded proposal was asked in the mode `start` (changesAsked) */
  mode?: unknown;
  shareSignIn?: unknown;
  record?: unknown;
  stop?: unknown;
  media?: unknown;
  values?: unknown;
  searches?: unknown;
  routes?: unknown;
  refused?: unknown;
  newSite?: { site?: unknown; key?: unknown } | null;
  offTask?: unknown;
  secrets?: { password?: unknown; card?: unknown } | null;
  typed?: (SentWhat & { text?: unknown; site?: unknown }) | null;
  /** A plan's task and sites (agent-browser-parity P23). */
  plan?: unknown;
  task?: unknown;
  sites?: unknown;
  /** Whether the connection had a grant when the plan was asked. */
  granted?: unknown;
};
/**
 * `conn`: the gate connection that asks, which tells a conversation of Vimma's own agent from an
 * MCP client.
 */
export type Asked = {
  tool: string;
  label: Label;
  what: What;
  conn?: unknown;
  /**
   * The start question (docs/specs/agent-one-question.md behaviours 1 and 2): set by the gate,
   * never from an agent's data, on a session's first question; the mode in force as it was asked
   * and the token services whose reads its `a` covers.
   */
  start?: StartWhat;
};
/** What the start question's second line says (startNote). */
/**
 * `tokens`: the token services whose reads the start question covers; `writes`: those of them,
 * among the first START_TOKENS, whose writes it lets run under the grant (decision 7)
 */
export type StartWhat = { mode: AskMode; tokens: readonly string[]; writes?: readonly string[] };
/**
 * `isolate`: text an agent or a page chose, drawn as its own bidi run (security.md M4): `auto`
 * for names and titles (<bdi>), `ltr` for URLs; `warn`: a checkpoint's glyph and verb, in the
 * theme's warning colour (docs/specs/mcp-checkpoints.md C3).
 */
export type Part = { text: string; strong?: boolean; warn?: boolean; isolate?: "auto" | "ltr" };
/**
 * `here`: `a` on a form checkpoint that offers it (docs/specs/mcp-consequence.md K5); `choice`:
 * `t` or `k` on a proposal's question (docs/specs/agent-apis.md behaviour 30), or `r` on a
 * recorded one that offers it (docs/specs/recorded-apis.md behaviour 68); `more`: `m` on an API
 * write's question that offers a standing allowance (agent-apis behaviour 50).
 */
export type PromptAnswer =
  | { kind: "once"; choice?: "try" | "keep" | "reads" }
  | { kind: "deny" }
  | { kind: "mute" }
  | { kind: "grant"; minutes: number | null }
  | { kind: "here" }
  | { kind: "more" };

/** Control characters, line breaks and bidi overrides become spaces: one line, read as is. */
const UNSAFE = new RegExp(`${UNSAFE_TO_SHOW}+`, "g");

const clean = (s: unknown) =>
  String(s ?? "")
    .replace(UNSAFE, " ")
    .replace(/ {2,}/g, " ")
    .trim();

/**
 * A write's field name or value as api-agent.ts escaped it: unsafe characters become spaces,
 * but runs of spaces stay, so the question shows `"a  b"` as it is sent.
 */
const exact = (s: unknown) => String(s ?? "").replace(UNSAFE, " ");

/** `[mcp] workspace`'s default. */
const AGENT_WORKSPACE = "agent";
/** The agent workspace's name as a question shows it: one line, never empty. */
const workspaceName = (s: string) => clean(s) || AGENT_WORKSPACE;

/**
 * What the question calls the agent: its self-reported name, else its parent process, else
 * "an agent". Labels, never proof (decision 4).
 */
export function clientName(label: Label): string {
  return clean(label?.client) || clean(label?.via) || "an agent";
}

/**
 * The agent as the tab mark names it (docs/specs/agent-browser-parity.md behaviour 13): the name
 * an MCP agent gave, as its questions show it, a claim and never proof (decision 4); a built-in
 * conversation's program without its title (docs/specs/builtin-agent.md Behaviour 31).
 */
export function actingName(label: Label, conn: ConnId): string {
  const who = clientName(label);
  const at = isBuiltinConn(conn) ? who.indexOf(" · ") : -1;
  const name = at < 0 ? who : who.slice(0, at);
  // Zero-width characters pass `clean`: a name of nothing else would show as a blank.
  return textWidth(name) > 0 ? name : "an agent";
}

/**
 * Who asks, as a question names it (docs/specs/builtin-agent.md Behaviour 31). A conversation's
 * label is `claude-code · Weekly groceries`, and its title is often the task's first words, which
 * read as part of the sentence (`claude-code · Using the API, create a wants to send a request`):
 * the program is named, then the title in quotes, apart. The chat window's slot shows only its own
 * conversation's questions (Behaviour 27), so there the program alone. Only a connection of the
 * built-in agent is read this way: an MCP client's name is its own and stays whole.
 */
function askerParts(q: Asked, slot: boolean): Part[] {
  const who = clientName(q.label);
  // builtinLabel's prefix (`built-in` or a CLI's id) has no separator, so the first one ends it.
  const at = typeof q.conn === "string" && isBuiltinConn(q.conn) ? who.indexOf(" · ") : -1;
  if (at < 0) return [{ text: who, isolate: "auto" }];
  const program: Part = { text: who.slice(0, at), isolate: "auto" };
  if (slot) return [program];
  const title: Part = { text: cutTitle(who.slice(at + 3)), isolate: "auto" };
  return [program, { text: ' ("' }, title, { text: '")' }];
}

/**
 * Who asks, as `:mcp request`'s title and every notice name it (builtin-agent Behaviour 31):
 * `claude-code ("Weekly groceries")`. Notices put no possessive after it, which would follow
 * the closing bracket or, with the label whole, the title's last word.
 */
const askerText = (q: Asked) =>
  askerParts(q, false)
    .map((p) => p.text)
    .join("");

/**
 * Whether the question may open by itself now (decision 14); otherwise it waits as
 * `◇ agent 1?` for `ctrl+b shift+a`.
 */
export function mayOpenByItself({
  focused,
  inField,
  sinceKeyMs,
  otherOpen,
  fullscreen,
}: {
  focused: boolean;
  inField: boolean;
  sinceKeyMs: number;
  otherOpen: boolean;
  fullscreen: boolean;
}): boolean {
  return focused && !inField && sinceKeyMs >= QUIET_MS && !otherOpen && !fullscreen;
}

const cutTitle = (title: unknown) => truncate(clean(title), TITLE_COLUMNS, "end");

/**
 * A tab as the question shows it: its place in the agent workspace, title and URL.
 */
function tabParts(what: What): Part[] {
  const place = Number.isInteger(what.index) ? `${what.index} ` : "";
  return [
    { text: `${place}"` },
    { text: cutTitle(what.title), isolate: "auto" },
    { text: '" ' },
    { text: displayUrl(clean(what.url)), isolate: "ltr" },
  ];
}
/**
 * What a show's or a payment's question adds about its page (docs/specs/agent-task-sites.md T7):
 * that it is on a site the task has not used, and the password or card fields it asks for, in the
 * warning colour, since these are where a page that imitates another asks for a secret.
 */
function pageWarnings(w: What): Part[] {
  // Stryker disable next-line LogicalOperator: secretWords reads nothing from null or a primitive, as from no secrets
  const secrets = secretWords(w.secrets && typeof w.secrets === "object" ? w.secrets : null);
  return [
    ...(w.offTask === true ? [{ text: ` · ${NEW_SITE}`, warn: true }] : []),
    ...(secrets ? [{ text: ` · ${secrets}`, warn: true }] : []),
  ];
}

/**
 * The URL with its host in bold (decision 13: opens show the full URL).
 */
function urlParts(url: string, host: string): Part[] {
  const at = host ? url.indexOf(host) : -1;
  const parts: Part[] =
    at === -1
      ? [{ text: url }]
      : [
          { text: url.slice(0, at) },
          { text: host, strong: true },
          { text: url.slice(at + host.length) },
        ];
  return parts.filter((p) => p.text).map((p) => ({ ...p, isolate: "ltr" }));
}

/**
 * A download as the question shows it (decision 31 a): its name, size, type and extension, and
 * the host it comes from in bold; never the URL.
 */
function downloadParts(w: What): Part[] {
  const type = clean(w.type) || "unknown type";
  const ext = clean(w.ext);
  return [
    { text: '"' },
    { text: cutTitle(w.name), isolate: "auto" },
    { text: `" ${formatBytes(Number(w.size ?? -1))} ${type}${ext ? ` (.${ext})` : ""} from ` },
    { text: clean(w.host), strong: true, isolate: "ltr" },
  ];
}

/** A download no agent connection asked for (PAGE_CLIENT). */
export const isPage = (q: Asked) => q.tool === DOWNLOAD_TOOL && q.label?.client === PAGE_CLIENT;

/**
 * What a grant leaves asked that a task meets on its way, the checkpoints, as the grant's notice
 * says it the moment the grant is made (docs/specs/mcp-checkpoints.md Behaviour 8): paying, and
 * a form that sends text or personal details (docs/specs/mcp-consequence.md Behaviour 5). The
 * question's hint leaves it out, so that a usual question fits one line.
 */
export const STILL_ASKS = "sending text or personal details still asks, and an agent never pays";

/**
 * A checkpoint's glyph in place of the agent glyph (docs/specs/mcp-checkpoints.md C3): used
 * nowhere else in Vimma's chrome, so it means one thing without its colour.
 */
export const CHECKPOINT_GLYPH = "▲";

/** The tool that brings the agent workspace to the front (docs/specs/mcp-drive.md D2). */
export const SHOW_TOOL = "vimma_show";

/** The tool that calls a service's API (docs/specs/agent-apis.md). */
const API_CALL = "vimma_api_call";
/** The tool that proposes a service for apis/ (docs/specs/agent-apis.md behaviour 22). */
const API_PROPOSE = "vimma_api_propose";
/** The tool that asks for a recording of a site (docs/specs/recorded-apis.md behaviour 46). */
const API_RECORD = "vimma_api_record";

/** The tool that runs one of the user's bookmarklets (docs/specs/bookmarklets.md B12). */
export const BOOKMARKLET_TOOL = "vimma_bookmarklet";
/** The tool that sends one key to a labelled element (agent-browser-parity P16). */
export const PRESS_TOOL = "vimma_press";

/**
 * Whether the question is one yes or no, with no count or grant and `x` a plain no: a page's
 * download, an unscanned file (decision 31; asked by no caller since agent-one-question
 * delivery 5, kept so that such a question could never offer a grant), `vimma_show` (mcp-drive D4),
 * `vimma_bookmarklet` (bookmarklets B14) and an address on a site the task has not used, asked
 * under a grant (docs/specs/agent-task-sites.md T5).
 */
export const noGrant = (q: Asked) =>
  isPage(q) ||
  q.tool === SHOW_TOOL ||
  q.tool === BOOKMARKLET_TOOL ||
  !!q.what?.unscanned ||
  !!q.what?.newSite ||
  isCheckpoint(q);

/**
 * Whether the question is a checkpoint (docs/specs/mcp-checkpoints.md C1): a step that pays
 * (`pay`) or sends a form (`submit`), a click a script may send what the agent typed from
 * (`typed`, docs/specs/agent-typed-sends.md Y2), a write through a service's API (`write`,
 * docs/specs/agent-apis.md behaviour 17), a proposal of a service for apis/ (behaviour
 * 23), or a file the agent saves (docs/specs/agent-export.md behaviour 7), asked under any
 * grant with `y` and `n` only.
 */
export const isCheckpoint = (q: Asked) =>
  !!q.what?.pay ||
  !!q.what?.submit ||
  !!q.what?.typed ||
  (q.tool === API_CALL && !!q.what?.write) ||
  isSignInAsk(q) ||
  isProposal(q) ||
  isRecordAsk(q) ||
  q.tool === SAVE_TOOL;

/**
 * Whether the question is a recording's start (docs/specs/recorded-apis.md behaviour 48), asked
 * under any grant with `y` and `n` only, and not the one an agent without a grant is asked
 * before a refusal (behaviour 47, M1), which asks as any command does.
 */
export const isRecordAsk = (q: Pick<Asked, "tool" | "what">) =>
  q.tool === API_RECORD && q.what?.record === true;

/**
 * Whether the question is docs/specs/recorded-apis.md behaviour 41's: whether a service's calls
 * from every conversation may use the agent workspace's sign-in, asked under any grant with `y`
 * and `n` only.
 */
export const isSignInAsk = (q: Pick<Asked, "tool" | "what">) =>
  q.tool === API_CALL && q.what?.shareSignIn === true;

/**
 * Whether the question is a proposal's own, with `t`, `k` and `n` (docs/specs/agent-apis.md
 * behaviour 30), and not the one an agent without a grant is asked before its proposal's
 * description is read (decision 31), which asks as any command does (M1).
 */
export const isProposal = (q: Pick<Asked, "tool" | "what">) =>
  q.tool === API_PROPOSE && q.what?.proposal === true;

/**
 * The verb of a proposal's question: a widening of a service in force says so (behaviour 37).
 */
const proposeVerb = (w: What) =>
  w.widen === true ? "proposes to widen an API" : "proposes an API";

/**
 * A proposal as its question shows it (docs/specs/agent-apis.md behaviours 23 and 30): the name,
 * `base` whole with its host in bold, `spec` whole, and what the service may do. Both addresses
 * are shown however long, the line wrapping: an address cut short could hide the part that makes
 * it another service's. How long it lasts is the answer's, so the hint says it (behaviour 55).
 */
function proposalParts(w: What): Part[] {
  // Behaviour 36: the purpose as an escaped string, so it cannot pass for Vimma's own words.
  const purpose = typeof w.purpose === "string" ? JSON.stringify(w.purpose) : null;
  const operations = clean(w.operations);
  return [
    { text: '"' },
    { text: clean(w.name), isolate: "ltr" },
    { text: '" → requests go to ' },
    ...urlParts(exact(w.base), clean(w.host)),
    ...(operations ? [{ text: ` · ${operations}` }] : []),
    { text: " · description " },
    { text: exact(w.spec), isolate: "ltr" },
    // A widening says what the service in force may do, its file's token and writes included
    // (behaviour 55); a new service always reads only, without a token.
    { text: ` · ${clean(w.access) || "reads only, no token"}` },
    // Last, after Vimma's own facts, and labelled as the agent's words, so that they cannot pass
    // for Vimma's (review of Delivery 11; behaviour 36).
    ...(purpose === null
      ? []
      : [{ text: " · the agent says " }, { text: purpose, isolate: "auto" } satisfies Part]),
  ];
}

/** The columns each id of a recorded proposal takes in its question (security M90). */
const ID_COLUMNS = 60;
/** An id as a recording makes it (recorded-description.ts RECORDED_ID's characters). */
const PLAIN_ID = /^[\w./:-]+$/;

/**
 * An id of a recording as a question shows it (docs/security/12-agents-mcp.md M90): the site
 * chose it, so one outside the characters Vimma makes ids of is shown as an escaped JSON string,
 * every character outside printable ASCII as a \\u escape, and any is cut at ID_COLUMNS.
 */
function shownId(id: unknown): { text: string; cut: boolean } {
  // Stryker disable next-line StringLiteral: every id, method, name and value reaching it is a string
  const s = String(id ?? "");
  const whole = PLAIN_ID.test(s) ? s : escaped(s);
  // Ids are a method and a path, so they differ at the end as often as at the start.
  // Stryker disable next-line StringLiteral: truncate cuts in the middle for any mode but end
  const text = truncate(whole, ID_COLUMNS, "middle");
  return { text, cut: text !== whole };
}

/**
 * A recorded path template as a question shows it (recorded-apis behaviour 68): the site chose
 * it, so as an id is (shownId), with the braces of its parameters among the plain characters.
 * `whole` is it uncut, for `:mcp request`.
 */
function shownPath(path: unknown) {
  // Stryker disable next-line StringLiteral: every path reaching it is a string (routesOf)
  const s = String(path ?? "");
  const whole = /^[\w./:{}-]+$/.test(s) ? s : escaped(s);
  // Stryker disable next-line StringLiteral: truncate cuts in the middle for any mode but end
  const text = truncate(whole, ID_COLUMNS, "middle");
  return { text, cut: text !== whole, whole };
}

/** An id or a name whole, escaped as shownId escapes it but never cut, for `:mcp request`. */
const wholeId = (s: string) => (PLAIN_ID.test(s) ? s : escaped(s));

/** A list of ids in a question's `what`, which the gate passes as plain data. */
const idsOf = (v: unknown) => (Array.isArray(v) ? v.map((id) => String(id ?? "")) : []);

/**
 * The media types a recorded proposal names (recorded-apis behaviour 60), as the gate passes
 * them: [id, media type] for an `Accept` and [id, media type, "Content-Type"] for a body's type,
 * grouped by header and type in the order first listed. An entry of another shape is dropped, so
 * that the question never shows what is not a type and its ids; with `asked`, only the entries
 * of those ids (a widening's question names what it adds).
 */
function mediaOf(
  v: unknown,
  asked: ReadonlySet<string> | null = null,
): ["Accept" | "Content-Type", string, string[]][] {
  const groups = new Map<string, ["Accept" | "Content-Type", string, string[]]>();
  // Stryker disable next-line ArrayDeclaration: a string entry is not an array, and is skipped
  for (const entry of Array.isArray(v) ? v : []) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || typeof entry[1] !== "string")
      continue;
    if (entry.length > 3 || (entry.length === 3 && entry[2] !== "Content-Type")) continue;
    if (asked && !asked.has(entry[0])) continue;
    const header = entry.length === 3 ? "Content-Type" : "Accept";
    const key = `${header} ${entry[1]}`;
    const group = groups.get(key) ?? [header, entry[1], []];
    group[2].push(entry[0]);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** How many kept values a question names before it counts the rest (behaviour 60). */
const SHOWN_VALUES = 6;

/**
 * The kept values of a recorded proposal (recorded-apis behaviour 60), as the gate passes them:
 * [name, value] pairs of strings; a pair of another shape is dropped.
 */
const valuesOf = (v: unknown): [string, string][] =>
  // Stryker disable next-line ArrayDeclaration: a string entry is not an array, and is dropped
  (Array.isArray(v) ? v : []).filter(
    (p) => Array.isArray(p) && typeof p[0] === "string" && typeof p[1] === "string",
  );

/**
 * The question's parts for the values a keep writes: `· always sends storeId K204, …, as the
 * site did`, with `and 4 more` past SHOWN_VALUES; `cut(true)` when a name or value was cut
 * or values were left to count, so that the hint names `:mcp request`.
 */
function valueParts(v: unknown, cut: (cut: boolean) => void): Part[] {
  const values = valuesOf(v);
  if (!values.length) return [];
  const parts: Part[] = [{ text: " · always sends " }];
  for (const [i, [name, value]] of values.slice(0, SHOWN_VALUES).entries()) {
    const n = shownId(name);
    const val = shownId(value);
    if (n.cut || val.cut) cut(true);
    if (i) parts.push({ text: ", " });
    parts.push({ text: n.text, isolate: "ltr" }, { text: " " }, { text: val.text, isolate: "ltr" });
  }
  if (values.length > SHOWN_VALUES) {
    cut(true);
    parts.push({ text: ` and ${count(values.length - SHOWN_VALUES)} more` });
  }
  parts.push({ text: ", as the site did" });
  return parts;
}

/**
 * The searches sent by `POST` a recorded proposal's question offers to keep as reads
 * (docs/specs/recorded-apis.md behaviour 68), as the gate passes them: [id, method, path] of
 * strings, each id one of the proposal's writes. None for a widening, which offers no `r`, and
 * none of another shape, so that the question never offers `r` for what it does not show.
 */
function searchesOf(w: What): [string, string, string][] {
  if (w.recorded !== true || w.widen === true || !Array.isArray(w.searches)) return [];
  const writes = new Set(idsOf(w.writes));
  return w.searches.filter(
    (s) =>
      Array.isArray(s) &&
      s.length === 3 &&
      s.every((part) => typeof part === "string") &&
      writes.has(String(s[0])),
  );
}

/**
 * Whether a recorded proposal's question offers `r`, which keeps the service and labels its
 * searches sent by `POST` reads (docs/specs/recorded-apis.md behaviour 68): the window offers
 * the key by it, and the gate takes the answer only where it holds.
 */
export const offersReads = (q: Pick<Asked, "tool" | "what">) =>
  isProposal(q) && searchesOf(q.what ?? {}).length > 0;

/**
 * Whether a proposal's question offers `k` (agent-apis behaviour 30): every proposal but a
 * widening, and a widening of a kept recorded service that Vimma marked `keeps` (recorded-apis
 * decision 70), whose keep writes exactly what its question lists. The window offers the key by
 * it, and the gate takes `k` only where the question it froze offers it.
 */
export const offersKeep = (q: Pick<Asked, "tool" | "what">) =>
  isProposal(q) &&
  // Stryker disable next-line OptionalChaining: isProposal read q.what.proposal, so q.what is an object
  (q.what?.widen !== true || (q.what?.recorded === true && q.what?.keeps === true));

/**
 * The operations a recorded proposal asks about (docs/specs/recorded-apis behaviours 17 and
 * 19): every proposed id, or every id a widening adds, reads first, and that writes ask each
 * time; the searches sent by `POST` that `r` would keep as reads apart (behaviour 68).
 */
function recordedIds(w: What) {
  const added = w.widen === true ? new Set(idsOf(w.added)) : null;
  const pick = (ids: string[]) => (added ? ids.filter((id) => added.has(id)) : ids);
  const searches = searchesOf(w);
  const searchIds = new Set(searches.map(([id]) => id));
  return {
    reads: pick(idsOf(w.reads)),
    writes: pick(idsOf(w.writes)).filter((id) => !searchIds.has(id)),
    searches,
  };
}

/** The columns of the agent's purpose in a recorded proposal's question (behaviour 17). */
const PURPOSE_COLUMNS = 60;

/**
 * Each operation of a recorded proposal as a person reads it (behaviour 17), as the gate passes
 * them: [id, method, where, GraphQL name or ""] of strings; an entry of another shape is
 * dropped, and its id is shown in its place.
 */
function routesOf(w: What): Map<string, [string, string, string]> {
  const routes = new Map<string, [string, string, string]>();
  // Stryker disable next-line ArrayDeclaration: a string entry is not an array, and is skipped
  for (const r of Array.isArray(w.routes) ? w.routes : []) {
    if (Array.isArray(r) && r.length === 4 && r.every((part) => typeof part === "string")) {
      const [id, method, where, name] = r as string[];
      routes.set(id!, [method!, where!, name!]);
    }
  }
  // Behaviour 68: a search sent by `POST` comes with its method and path.
  for (const [id, method, path] of searchesOf(w)) {
    if (!routes.has(id)) routes.set(id, [method, path, ""]);
  }
  return routes;
}

/**
 * The parts naming each of `ids` (behaviour 17): its method and path, which the site chose, so
 * each its own bidi run, escaped and cut as an id is (shownId, shownPath), and a GraphQL
 * operation's name; with its id after them when another listed id has the same, so that no two
 * read alike; its id alone without a route.
 * @param listed  every id the question lists
 */
function routeParts(
  ids: string[],
  routes: Map<string, [string, string, string]>,
  listed: string[],
  cut: (cut: boolean) => void,
): Map<string, Part[]> {
  /** Each listed id's route as the question shows it, cut, or null without a route. */
  const shownRoute = (id: string) => {
    const r = routes.get(id);
    if (!r) return null;
    const [method, where, name] = r;
    return { m: shownId(method), path: shownPath(where), gql: name ? shownId(name) : null };
  };
  const textOf = (r: ReturnType<typeof shownRoute>) =>
    r ? `${r.m.text} ${r.path.text} ${r.gql?.text ?? ""}` : null;
  // Counted on the shown text, after the cuts: two paths that differ only where a cut falls
  // read alike, so each is told apart by its id.
  const counts = new Map<string, number>();
  for (const id of listed) {
    const t = textOf(shownRoute(id));
    if (t !== null) counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const out = new Map<string, Part[]>();
  for (const id of ids) {
    const r = shownRoute(id);
    const shown = shownId(id);
    if (!r) {
      cut(shown.cut);
      out.set(id, [{ text: shown.text, isolate: "ltr" }]);
      continue;
    }
    const clash = (counts.get(textOf(r)!) ?? 0) > 1;
    cut(r.m.cut || r.path.cut || !!r.gql?.cut || (clash && shown.cut));
    out.set(id, [
      { text: r.m.text },
      { text: " " },
      { text: r.path.text, isolate: "ltr" },
      ...(r.gql ? [{ text: " " }, { text: r.gql.text, isolate: "ltr" } satisfies Part] : []),
      ...(clash ? [{ text: " " }, { text: shown.text, isolate: "ltr" } satisfies Part] : []),
    ]);
  }
  return out;
}

/**
 * The agent's purpose as a recorded proposal's question shows it (agent-apis behaviour 36): in
 * quotes and escaped, so that it cannot pass for Vimma's words, and cut at PURPOSE_COLUMNS, so
 * that it leaves room for the facts after it; `:mcp request` shows it whole.
 */
function shownPurpose(purpose: unknown): { text: string; cut: boolean } {
  const whole = clean(purpose);
  const text = truncate(whole, PURPOSE_COLUMNS, "end");
  return { text: exact(quoteLikes(JSON.stringify(text))), cut: text !== whole };
}

/**
 * A recorded service's proposal as its question shows it (docs/specs/recorded-apis.md behaviours
 * 17 and 19): who asks to use which site as which service, the agent's purpose in quotes, then
 * Vimma's facts: the reads, the changes (writes, asked each time) and the searches sent by `POST`
 * that `r` would keep as reads, each by its method and path (routeParts), the values sent every
 * time, the media types, and how many of the recorded operations it asks about. `cut` says
 * whether anything was cut, so that the hint names `:mcp request`.
 */
function recordedParts(w: What): { parts: Part[]; cut: boolean } {
  const { reads, writes, searches } = recordedIds(w);
  const searchIds = searches.map(([id]) => id);
  const listed = [...reads, ...writes, ...searchIds];
  const total = Number(w.total);
  const of = Number.isSafeInteger(total) ? count(total) : "?";
  let cut = false;
  const routes = routesOf(w);
  const named = routeParts(listed, routes, listed, (c) => (cut ||= c));
  const group = (ids: string[], what: string): Part[] =>
    ids.length
      ? [
          { text: `${what} (` },
          ...ids.flatMap((id, i) => [...(i ? [{ text: ", " }] : []), ...named.get(id)!]),
          { text: ")" },
        ]
      : [];
  const lists = [
    group(reads, `${count(reads.length)} read${reads.length === 1 ? "" : "s"}`),
    // A write asks, and under a grant `m` may cover more like it (behaviours 26 and 36); a
    // widening kept beside writes the user turned off leaves them off (decision 70).
    group(
      writes,
      w.writesOff === true
        ? `${count(writes.length)} change${writes.length === 1 ? "" : "s"}, off until :api set ${clean(w.name)} write on`
        : changesText(writes.length, w.mode === "start" ? "start" : "sends"),
    ),
    // Behaviour 68: `r` keeps these as reads, so the user sees what it labels.
    group(searchIds, searchesText(searchIds.length, w.mode === "start" ? "start" : "sends")),
  ].filter((parts) => parts.length);
  const purpose = shownPurpose(w.purpose);
  cut ||= purpose.cut;
  const widen = w.widen === true;
  const head: Part[] = widen
    ? [
        { text: "asks to add to", warn: true },
        { text: " " },
        { text: clean(w.name), isolate: "ltr" },
        { text: " on " },
        { text: clean(w.site), strong: true, isolate: "ltr" },
      ]
    : [
        { text: "asks to use", warn: true },
        { text: " " },
        { text: clean(w.site), strong: true, isolate: "ltr" },
        { text: " as " },
        { text: clean(w.name), isolate: "ltr" },
      ];
  return {
    parts: [
      ...head,
      { text: " for " },
      // The agent's words in quotes and escaped (agent-apis behaviour 36), so that they cannot
      // pass for Vimma's; first, since they say why the rest is asked.
      { text: purpose.text, isolate: "auto" },
      { text: ": " },
      ...lists.flatMap((parts, i) => [...(i ? [{ text: " · " }] : []), ...parts]),
      // Behaviour 19: a `t` lets the conversation read through the added operations with the
      // agent workspace's sign-in.
      ...(widen && w.signIn === "workspace"
        ? [{ text: " · its calls use the agent workspace's sign-in" }]
        : []),
      // Behaviour 60: the values a keep writes, which came from the site's traffic, each name
      // and value its own bidi run, escaped and cut as an id is (M90); the rest counted.
      ...valueParts(w.values, (c) => (cut ||= c)),
      // Behaviour 60: the media types the recording kept, which come from the site's traffic,
      // each its own bidi run; `each` when every listed operation sends it.
      ...mediaOf(w.media, new Set(listed)).flatMap(([header, type, ids]) => [
        { text: ` · sends ${header} ` },
        { text: clean(type), isolate: "ltr" } satisfies Part,
        { text: " with " },
        ...(ids.length === listed.length
          ? [{ text: "each" }]
          : ids.flatMap((id, i) => [...(i ? [{ text: ", " }] : []), ...(named.get(id) ?? [])])),
      ]),
      {
        text: ` · ${widen ? "adds " : ""}${count(listed.length)} of the ${of} request${total === 1 ? "" : "s"} recorded`,
      },
    ],
    cut,
  };
}

/**
 * What a recorded proposal's question says of its writes (behaviour 26), in the words of
 * changesWord for the mode the question was asked in (agent-one-question decision 7).
 */
const changesText = (n: number, mode: AskMode) =>
  `${count(n)} change${n === 1 ? "" : "s"}, ${changesAsked(n, mode)}`;

/**
 * What a question says of its searches sent by `POST` (recorded-apis behaviour 68), in the words
 * of searchesWord for the mode the question was asked in.
 */
const searchesText = (n: number, mode: AskMode) =>
  mode === "start"
    ? `${count(n)} search${n === 1 ? "" : "es"} sent by POST, ${changesAsked(n, mode)}`
    : n === 1
      ? "1 search sent by POST, asked each time unless r keeps it as a read"
      : `${count(n)} searches sent by POST, asked each time unless r keeps them as reads`;

/**
 * The site whose sign-in a recorded service's call carries (docs/specs/recorded-apis.md
 * behaviour 25), or "" for any other call.
 */
const sessionOf = (w: What) => (typeof w.session === "string" ? clean(w.session) : "");

/**
 * Whose sign-in a recorded service's call uses, by the call's container (recorded-apis
 * behaviours 25 and 43): `this conversation's` for a conversation's own, `the agent
 * workspace's` for the agent workspace's own, which is also what a `what` without `signIn` says.
 */
const whoseSignIn = (w: What) =>
  w.signIn === "conversation" ? "this conversation's" : "the agent workspace's";

/**
 * A write's verb: with the user's token (agent-apis behaviour 16), or with the sign-in of the
 * call's container on a recorded service's site (recorded-apis behaviour 26), the site its own
 * run.
 */
function writeVerb(w: What): Part[] {
  const session = sessionOf(w);
  if (session) {
    return [
      { text: `wants to send a request with ${whoseSignIn(w)} sign-in on `, warn: true },
      { text: session, warn: true, isolate: "ltr" },
    ];
  }
  return [
    {
      text:
        w.token === true ? "wants to send a request with your token" : "wants to send a request",
      warn: true,
    },
  ];
}

/**
 * A write through a service's API as its question shows it (docs/specs/agent-apis.md behaviour
 * 17): the service, the method in bold, the whole address with its host in bold, then each
 * top-level field of the body as api-agent.ts escaped and cut it, every one of them.
 */
function writeParts(w: What, { long = true } = {}): Part[] {
  const write: {
    fields?: unknown;
    more?: unknown;
    long?: unknown;
    headers?: unknown;
    graphql?: unknown;
    unknown?: unknown;
    derived?: unknown;
    fetched?: unknown;
  } =
    w.write &&
    // Stryker disable next-line ConditionalExpression: a write that is no object reads as {} does: it has no fields, more, long or headers
    typeof w.write === "object"
      ? w.write
      : {};
  const chars = Number(write.long);
  // Behaviour 56, decision 49: the values are cut at 40 columns, so a long body says that it is
  // not shown whole, where the user looks before answering.
  const longPart: Part[] =
    long && Number.isSafeInteger(chars) && chars > 0
      ? [{ text: ` · the body (${count(chars)} characters) is not shown whole`, warn: true }]
      : [];
  // Behaviour 52: the headers Vimma sends for the user, whose values `:mcp request` shows; said
  // once for a batch, after its requests, as a long body is.
  const headers = Number(write.headers);
  if (long && Number.isSafeInteger(headers) && headers > 0) {
    longPart.push({
      text: ` · with ${headers === 1 ? "1 header" : `${headers} headers`} (:mcp request shows them)`,
    });
  }
  const fields = Array.isArray(write.fields) ? write.fields : [];
  // recorded-apis behaviour 27: the reads Vimma makes after the yes for the values the site
  // derives, by id, after the body; said for each request of a batch that needs one.
  const reads = Array.isArray(write.derived)
    ? write.derived.map((id) => (typeof id === "string" ? clean(id) : "")).filter(Boolean)
    : [];
  // recorded-apis behaviour 63: the reads Vimma made before the question for the parameters it
  // fetched, each by the parameter's name.
  const pairs = Array.isArray(write.fetched)
    ? write.fetched.flatMap((pair): [string, string][] =>
        Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "string"
          ? [[clean(pair[0]), clean(pair[1])]]
          : [],
      )
    : [];
  const readsPart: Part[] = [
    ...(pairs.length
      ? [{ text: ` · ${fetchedFromText(pairs)}`, isolate: "ltr" } satisfies Part]
      : []),
    ...(reads.length
      ? [{ text: ` · ${tokenFromText(reads)}`, isolate: "ltr" } satisfies Part]
      : []),
  ];
  // recorded-apis behaviour 26: a GraphQL write names its operation, then its variables as a
  // body's fields; one of unknown type says that nobody can tell what it does.
  const graphql = typeof write.graphql === "string" ? clean(write.graphql) : "";
  if (graphql && write.unknown === true) {
    longPart.unshift({ text: " · Vimma cannot tell whether it reads or writes", warn: true });
  }
  const parts: Part[] = [
    { text: clean(w.service), isolate: "auto" },
    { text: " → " },
    { text: clean(w.method), strong: true },
    { text: " " },
    // The whole address with its scheme, where a read's drops it (displayUrl): behaviour 17
    // shows the address a write goes to exactly as sent.
    ...urlParts(clean(w.url), clean(w.host)),
    { text: "  " },
    ...(graphql ? [{ text: graphql, isolate: "ltr" } satisfies Part, { text: "  " }] : []),
  ];
  if (!fields.length && !Number(write.more)) {
    return [...parts, { text: graphql ? "no variables" : "no body" }, ...readsPart, ...longPart];
  }
  // Every field, however long the line: it wraps, and a field left out of sight would be sent
  // unseen (Delivery 6's review). callWhat refuses a body with more than it can list.
  const left = Number(write.more) || 0;
  let said = false;
  for (const f of fields) {
    parts.push(
      ...(said ? [{ text: ", " }] : []),
      { text: exact(f?.name), isolate: "auto" },
      { text: " " },
      { text: exact(f?.value), isolate: "auto" },
    );
    said = true;
  }
  if (left) parts.push({ text: `${said ? ", " : ""}+ ${left} more` });
  return [...parts, ...readsPart, ...longPart];
}

/** A count with a comma between each three digits, as the API results write it. */
const count = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * A batch's verb (agent-apis behaviour 38): how many requests, and whether the user's token goes
 * with them.
 */
const batchVerb = (w: What) => {
  const n = Array.isArray(w.batch) ? w.batch.length : 0;
  // docs/specs/recorded-apis.md behaviour 26: a recorded service's batch names whose sign-in its
  // requests use, in the words of a single write's question.
  const session = sessionOf(w);
  if (session) return `wants to send ${n} requests with ${whoseSignIn(w)} sign-in on ${session}`;
  return `wants to send ${n} requests${w.token === true ? " with your token" : ""}`;
};

/**
 * An old recorded description's age after a write's or a batch's requests (recorded-apis
 * behaviour 31), as a read's question says it; nothing without a session.
 */
const ageParts = (w: What): Part[] => {
  const age = clean(w.age);
  return sessionOf(w) && age ? [{ text: ` · ${age}` }] : [];
};

/**
 * A batch as its question shows it (agent-apis behaviour 38): the service, then every request
 * numbered, each as a single write's question shows it (writeParts), however long the line: it
 * wraps, and `:mcp request` opens with the question with every body whole.
 */
function batchParts(w: What): Part[] {
  // Stryker disable next-line ArrayDeclaration: batchParts is called only for a what whose batch is a list
  const items = Array.isArray(w.batch) ? w.batch : [];
  const parts: Part[] = [{ text: clean(w.service), isolate: "auto" }, { text: " → " }];
  const summary = summaryOf(w);
  if (summary) parts.push(...summaryParts(summary));
  else {
    for (const [i, item] of items.entries()) {
      // Stryker disable next-line LogicalOperator: writeParts reads only named fields, which a primitive or null spread gives none of
      const one = item && typeof item === "object" ? item : {};
      // writeParts starts with the service and its arrow, said once for the batch; a long body
      // is said once for the batch, after its requests.
      const shown = writeParts({ ...one, service: w.service }, { long: false }).slice(2);
      parts.push(...(i ? [{ text: " · " }] : []), { text: `${i + 1}. ` }, ...shown);
    }
  }
  // Behaviour 56: how many bodies are longer than the line can show.
  const long = Number(w.long);
  if (Number.isSafeInteger(long) && long > 0) {
    parts.push({
      text: ` · ${long === 1 ? "1 body" : `${long} bodies`} over 500 characters ${long === 1 ? "is" : "are"} not shown whole`,
      warn: true,
    });
  }
  // Behaviour 52: headers go with its requests; `:mcp request` shows them with each.
  if (w.headers === true) parts.push({ text: " · with headers (:mcp request shows them)" });
  return parts;
}

/**
 * A batch's summary when its `what` holds one (behaviour 51), as batchSummary made it: plain
 * data, each value cleaned where it is shown.
 */
function summaryOf(w: What) {
  const s = w.summary;
  if (!s || typeof s !== "object") return null;
  const v = s as {
    count?: unknown;
    method?: unknown;
    url?: unknown;
    host?: unknown;
    fields?: unknown;
  };
  return {
    count: Number(v.count) || 0,
    method: clean(v.method),
    url: clean(v.url),
    host: clean(v.host),
    fields: Array.isArray(v.fields) ? v.fields : [],
  };
}

/**
 * A batch of one operation as its question sums it up (behaviour 51): the count, the method in
 * bold and the address with its host in bold, each argument that differs as `{name}`, then each
 * top-level field of the body and each argument that differs, with its one value, its range or
 * its list, every one of them.
 */
function summaryParts(s: NonNullable<ReturnType<typeof summaryOf>>): Part[] {
  const parts: Part[] = [
    { text: `${s.count}× ` },
    { text: s.method, strong: true },
    { text: " " },
    ...urlParts(s.url, s.host),
    { text: "  " },
  ];
  if (!s.fields.length) return [...parts, { text: "no body" }];
  for (const [i, f] of s.fields.entries()) {
    parts.push(
      ...(i ? [{ text: " · " }] : []),
      { text: exact(f?.name), isolate: "auto" },
      { text: " " },
      { text: exact(f?.value), isolate: "auto" },
    );
  }
  return parts;
}

/**
 * A form submission as the question shows it (docs/specs/mcp-forms.md F15): its method and the
 * host of its destination in bold, and how many fields it sends when the fields themselves are
 * not known (`counted`; mcp-checkpoints Behaviour 4 lists them after).
 */
function submitParts(s: SubmitWhat, counted: boolean): Part[] {
  const fields = Number(s.fields) || 0;
  return [
    { text: " → " },
    { text: clean(s.method).toUpperCase(), strong: true },
    { text: " " },
    ...urlParts(displayUrl(clean(s.action)), clean(s.host)),
    ...(counted ? [{ text: ` (${fields} field${fields === 1 ? "" : "s"})` }] : []),
  ];
}

/**
 * An element as an activation's question shows it (F28): its label, kind and text.
 */
function elementParts(w: What): Part[] {
  return [
    { text: `  ${clean(w.label)} ${clean(w.kind)} "` },
    { text: cutTitle(w.text), isolate: "auto" },
    { text: `"${doubleNote(w)}` },
  ];
}

/** agent-browser-parity P17: a double-click says so wherever its element is named. */
const doubleNote = (w: What) => (w.count === 2 ? " (double-click)" : "");

/**
 * The key a `vimma_press` sends (agent-browser-parity P16), as its question and checkpoint show
 * it in bold; nothing for another tool.
 * @param lead  what comes before it
 * @param after  what comes after it
 */
function keyParts(q: Asked, lead: string, after = ""): Part[] {
  const key = q.tool === PRESS_TOOL ? clean(q.what?.key) : "";
  if (!key) return [];
  return [
    { text: `${lead}key ` },
    { text: key, strong: true },
    ...(after ? [{ text: after }] : []),
  ];
}

/** A fill's question cuts each value, each field's name and the whole list at these columns. */
const FILL_VALUE_COLUMNS = 40;
const FILL_NAME_COLUMNS = 24;
const FILL_COLUMNS = 160;

/** The page's text, cleaned for the question (mcp-checkpoints Behaviour 4). */
const pageClean = (s: unknown) => clean(pageText(s));

/**
 * What a form submission sends, as a checkpoint shows it (docs/specs/mcp-checkpoints.md
 * Behaviour 4): each field's name and value, cut as a fill's are; a sensitive field as its name
 * and `•••`, a file field as its name, an entry whose value is not read (a form-associated custom
 * element's) as its name and `(not read)`; hidden fields counted, not listed; the list cut with
 * `… (N more)` where the line ends; `+ what the page adds` when the page's script may add to it
 * (docs/specs/mcp-consequence.md K3). Empty when there is nothing to say.
 * @param lead  what comes before the fields
 */
function sentParts(sent: SentWhat, lead: string): Part[] {
  const fields = Array.isArray(sent.fields) ? sent.fields : [];
  const hidden = Number(sent.hidden) || 0;
  let left = Number(sent.more) || 0;
  const unread = sent.unread === true;
  if (!fields.length && !left && !hidden && !unread) return [];
  const parts: Part[] = [{ text: lead }];
  let width = 0;
  let said = false;
  for (const [i, f] of fields.entries()) {
    const name = truncate(pageClean(f?.name), FILL_NAME_COLUMNS, "end");
    const value = truncate(pageClean(f?.value), FILL_VALUE_COLUMNS, "end");
    const piece: Part[] = [
      ...(i ? [{ text: ", " }] : []),
      { text: name, isolate: "auto" } satisfies Part,
      ...(f?.secret
        ? [{ text: " •••" }]
        : f?.file
          ? [{ text: " (file)" }]
          : f?.opaque
            ? [{ text: " (not read)" }]
            : [{ text: ' "' }, { text: value, isolate: "auto" } satisfies Part, { text: '"' }]),
    ];
    const wide = textWidth(piece.map((p) => p.text).join(""));
    if (width + wide > FILL_COLUMNS) {
      // The fields left out are counted, so the user knows the line does not show them all.
      left += fields.length - i;
      break;
    }
    width += wide;
    parts.push(...piece);
    said = true;
  }
  if (left) {
    parts.push({ text: `${said ? ", " : ""}… (${left} more)` });
    said = true;
  }
  if (hidden) {
    parts.push({ text: `${said ? ", " : ""}+ ${hidden} hidden` });
    said = true;
  }
  if (unread) parts.push({ text: `${said ? ", " : ""}+ what the page adds` });
  return parts;
}

/**
 * What a save of a service's pages adds to its question (docs/specs/agent-export.md behaviour
 * 23): the pages read, when more than one, and why following stopped, when more remain. Both
 * are Vimma's own words and numbers, never the service's.
 */
function pagesOf(w: What) {
  // At most 20 (behaviour 21), so no digit grouping.
  const pages = Number.isInteger(w.pages) && Number(w.pages) > 1 ? ` from ${w.pages} pages` : "";
  const remain = typeof w.remain === "string" && w.remain ? `, ${clean(w.remain)}` : "";
  return `${pages}${remain}`;
}

/**
 * A save's question after `▲` and the agent's name (docs/specs/agent-export.md behaviours 7 and
 * 14): the service whose reply `save_as` saves, the name Vimma will use, the type, the size, the
 * rows or lines and the folder. Never the text, which `:mcp request` shows whole.
 */
function saveParts(w: What): Part[] {
  const ext = clean(w.ext);
  // `save_as` on vimma_api_call (agent-export behaviour 14): the reply of the service named.
  const reply = typeof w.service === "string";
  // `save_as` on vimma_screenshot (agent-browser-parity P19): an image of the site's page.
  const shot = !reply && typeof w.screenshotOf === "string";
  return [
    { text: " " },
    // The verb in the warning colour, as every checkpoint's (mcp-checkpoints C3; issue #1789).
    {
      text: reply
        ? "wants to save an API reply"
        : shot
          ? "wants to save a screenshot"
          : "wants to save a file",
      warn: true,
    },
    {
      text: reply ? `: ${clean(w.service)} → "` : shot ? `: ${clean(w.screenshotOf)} → "` : ': "',
    },
    // Whole, never cut: a name is at most 100 characters (behaviour 6).
    { text: clean(w.name), isolate: "auto" },
    {
      text:
        `" ${clean(w.type)}${ext ? ` (.${ext})` : ""} ${saveMeasure(w)}${pagesOf(w)}` +
        // A saved screenshot's crop or drawn labels (agent-browser-parity P19).
        `${shot && typeof w.part === "string" ? `, ${clean(w.part)}` : ""}, to `,
    },
    { text: clean(w.dir), isolate: "ltr" },
  ];
}

/**
 * Text as `:mcp request` shows it: each format character (the bidi controls, zero-width
 * characters) and line or paragraph separator as `⟨U+202E⟩`, so that the text cannot read
 * otherwise in the view than it does in the file (the review of Delivery 2).
 */
const shownWhole = (text: string) =>
  text.replace(
    // Letters that draw nothing (the Hangul fillers, the braille blank) too.
    /[\p{Cf}\u2028\u2029\u115f\u1160\u2800\u3164\uffa0]/gu,
    (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );

/**
 * The waiting question's text as `:mcp request` shows it: a save's file whole
 * (docs/specs/agent-export.md behaviour 7), from the gate's frozen copy of what a yes writes,
 * or a write through an API (docs/specs/agent-apis.md behaviour 17, Delivery 8): the
 * question's words up to the address, then the whole body that api-agent.ts's requestText
 * made from the frozen request, every value uncut. Null for any other question, which has no
 * text to show.
 * A proposal's list of `only` is shown whole too (agent-apis behaviour 36), with its answers
 * (`answer`), which are not `y` and `n`.
 */
export function requestView(q: Asked): { title: string; body: string; answer?: string } | null {
  const w = q.what ?? {};
  if (isSignInAsk(q)) {
    // recorded-apis behaviour 41: the call that raised the question, whole.
    return {
      title:
        `${CHECKPOINT_GLYPH} ${askerText(q)} wants to use your sign-in on ${clean(w.site)} for ` +
        `${clean(w.service)} in every chat`,
      body: typeof w.whole === "string" ? shownWhole(w.whole) : "",
      answer: "y or n",
    };
  }
  if (q.tool === API_CALL && w.write && Array.isArray(w.batch)) {
    // agent-apis behaviour 38: every request of the batch, numbered, with its body whole.
    return {
      title: `${CHECKPOINT_GLYPH} ${askerText(q)} ${batchVerb(w)}: ${clean(w.service)}`,
      body: typeof w.whole === "string" ? shownWhole(w.whole) : "",
    };
  }
  if (q.tool === API_CALL && w.write) {
    const verb = writeVerb(w)
      .map((p) => p.text)
      .join("");
    return {
      title:
        `${CHECKPOINT_GLYPH} ${askerText(q)} ${verb}: ${clean(w.service)} → ` +
        `${clean(w.method)} ${clean(w.url)}`,
      body: typeof w.whole === "string" ? shownWhole(w.whole) : "no body",
    };
  }
  if (isProposal(q) && w.recorded === true) {
    // docs/specs/recorded-apis.md behaviour 17: the question cuts long paths and ids; here each
    // operation is whole, by its method and path and its id in quotes, a read or a write, and a
    // widening marks the ones it adds (behaviour 19); the agent's purpose whole, in quotes.
    const reads = new Set(idsOf(w.reads));
    // Stryker disable next-line ArrayDeclaration: a recorded id holds no space (RECORDED_ID), so no listed id matches a placeholder with spaces
    const added = new Set(w.widen === true ? idsOf(w.added) : []);
    const routes = routesOf(w);
    /** Each id's kept media types, as `, sends Accept "<type>"`. */
    const sends = new Map<string, string>();
    for (const [header, type, ids] of mediaOf(w.media)) {
      for (const id of ids) {
        sends.set(id, `${sends.get(id) ?? ""}, sends ${header} ${JSON.stringify(type)}`);
      }
    }
    // Behaviour 68: a search sent by POST, with what `r` makes of it.
    const searches = new Set(searchesOf(w).map(([id]) => id));
    const kind = (id: string) =>
      searches.has(id)
        ? "write; a search, a read if kept with r"
        : reads.has(id)
          ? "read"
          : "write";
    const lines = idsOf(w.only).map((id) => {
      const r = routes.get(id);
      const route = r
        ? `${clean(r[0])} ${shownPath(r[1]).whole}${r[2] ? ` ${wholeId(r[2])}` : ""} `
        : "";
      return (
        `${route}(${kind(id)}${added.has(id) ? ", added" : ""}) · ${JSON.stringify(id)}` +
        `${sends.get(id) ?? ""}`
      );
    });
    // Behaviour 60: each value a keep writes, whole, as the file will hold it.
    const kept = valuesOf(w.values).map(
      ([name, value]) => `kept: ${JSON.stringify(name)} = ${JSON.stringify(value)}`,
    );
    const title =
      w.widen === true
        ? `asks to add to ${clean(w.name)} on ${clean(w.site)}`
        : `asks to use ${clean(w.site)} as ${clean(w.name)}`;
    return {
      title: `${CHECKPOINT_GLYPH} ${askerText(q)} ${title}`,
      body: shownWhole(
        `the agent says: ${JSON.stringify(String(w.purpose ?? ""))}\n` +
          `${w.widen === true ? "only, widened" : "only"}:\n${lines.join("\n")}` +
          `${kept.length ? `\n${kept.join("\n")}` : ""}`,
      ),
      answer: !offersKeep(q) ? "t or n" : searches.size ? "t, r, k or n" : "t, k or n",
    };
  }
  if (isProposal(q) && Array.isArray(w.only) && w.only.length) {
    // Review of Delivery 11: the question cuts the entries of `only` at 80 columns; here each is
    // whole, in quotes, and a widening marks the ones it adds (behaviour 37).
    // Stryker disable next-line ArrayDeclaration: added is read only under a widening, which always sends it as a list
    const added = new Set(Array.isArray(w.added) ? w.added : []);
    const lines = w.only.map(
      (e) => `${JSON.stringify(String(e))}${w.widen === true && added.has(e) ? " (added)" : ""}`,
    );
    return {
      title:
        `${CHECKPOINT_GLYPH} ${askerText(q)} ${proposeVerb(w)}: "${clean(w.name)}" → ` +
        `requests go to ${clean(w.base)}`,
      body: shownWhole(`${w.widen === true ? "only, widened" : "only"}:\n${lines.join("\n")}`),
      answer: w.widen === true ? "t or n" : "t, k or n",
    };
  }
  if (q.tool !== SAVE_TOOL || typeof w.whole !== "string") return null;
  const parts = [{ text: `${CHECKPOINT_GLYPH} ${askerText(q)}` }, ...saveParts(w)];
  return { title: parts.map((p) => p.text).join(""), body: shownWhole(w.whole) };
}

/**
 * Whether `:mcp request`'s list opens with the question (agent-apis behaviour 51, decision 44): a
 * batch's, whose numbered lines a window may cut, so that no request waits behind a cut line; a
 * summed-up batch's line says every value of every request, and opens none.
 */
export const opensRequestList = (q: Pick<Asked, "tool" | "what">) =>
  q.tool === API_CALL && !!q.what?.write && Array.isArray(q.what?.batch) && !q.what?.summary;

/** The address of the call that raised the sign-in question is cut at this many columns. */
const SIGN_IN_URL_COLUMNS = 120;

/**
 * Behaviour 41's question after `▲` and who asks (docs/specs/recorded-apis.md): Vimma's own
 * sentence first, with the service and its site, and last the call that raised it, its method and
 * address cut and shown as a read's question shows them, so that an address the agent chose
 * cannot push the sentence a `y` answers out of sight. A batch says how many requests, and the
 * first one's method and address.
 */
function signInAskParts(w: What): Part[] {
  const name = clean(w.service);
  const n = Number(w.batch);
  // Said from the user's side: they signed in on the site in the agent workspace and expect the
  // chat to use that sign-in; the setting's name is in the notice after the answer.
  return [
    { text: "wants to use your sign-in on ", warn: true },
    { text: clean(w.site), strong: true, isolate: "ltr" },
    { text: " for ", warn: true },
    { text: name, warn: true, isolate: "ltr" },
    { text: " in every chat", warn: true },
    { text: ": it is the agent workspace's, and this chat's own tabs are not signed in · " },
    {
      text: Number.isSafeInteger(n) && n > 1 ? `first of ${count(n)} requests ` : "first call ",
    },
    { text: clean(w.method), strong: true },
    { text: " " },
    ...urlParts(truncate(displayUrl(clean(w.url)), SIGN_IN_URL_COLUMNS, "end"), clean(w.host)),
  ];
}

/**
 * The notice after behaviour 42's line is written, by the answer to behaviour 41's question or
 * by `:api set <name> shared_sign_in on|off` (docs/specs/recorded-apis.md): what the line now
 * says for every conversation, and the command that changes it.
 * @param name  the service's
 */
export function sharedSignInNotice(name: unknown, site: unknown, shared: boolean): string {
  const n = clean(name);
  return shared
    ? `${n}: every conversation's calls use the agent workspace's sign-in on ${clean(site)} ` +
        `(:api set ${n} shared_sign_in off ends it)`
    : `${n}: each conversation's calls use its own sign-in on ${clean(site)} ` +
        `(:api set ${n} shared_sign_in on changes it)`;
}

/**
 * The notice of behaviour 44 (docs/specs/recorded-apis.md), once for each task, when a
 * conversation's call of a kept service whose file holds no `shared_sign_in` line found no
 * sign-in and behaviour 41 could not ask, or was answered 401 or 403: both remedies, and what the
 * second gives. It names `shared_sign_in`, so it is shown in Vimma's own interface only and is
 * never part of a tool result or of any text a model is sent.
 * @param name  the service's
 */
export function notSignedInNotice(name: unknown, site: unknown): string {
  const n = clean(name);
  return (
    `${n}: this conversation is not signed in on ${clean(site)}. Sign in on its tab, or sign in ` +
    `in the agent workspace and run :api set ${n} shared_sign_in on (every conversation's ` +
    `calls of ${n} then use that sign-in)`
  );
}

/** A payment's question quotes the page's total cut at this many columns (C7). */
const TOTAL_COLUMNS = 40;

/** An allowance's fixed path values are each cut at this many columns in its hint. */
const MORE_VALUE_COLUMNS = 40;

/**
 * The `m` of a write's question that offers a standing allowance (docs/specs/agent-apis.md
 * behaviour 50, decision 42): `· m this and 10 more issues/add-labels in o/r, any issue_number`.
 * The fixed values are the agent's, cleaned to one line and cut; empty when `m` is not offered.
 * A recorded service's (`what.session`) says what the allowance covers in the user's terms
 * (recordedMore), since its operation's id is a word Vimma made and the question above shows the
 * method and address (recorded-apis behaviour 36).
 * @param w  the question's `what`
 */
function moreHint(w: What) {
  const more = w.more;
  if (!more || typeof more !== "object") return "";
  const m = more as Record<string, unknown>;
  const n = Number(m.count) || 0;
  if (sessionOf(w)) return ` · m this and ${n} more ${recordedMore(m)}`;
  const fixed = Array.isArray(m.fixed)
    ? m.fixed.map((f) => truncate(clean(f?.value), MORE_VALUE_COLUMNS, "end"))
    : [];
  const place = fixed.length ? ` in ${fixed.join("/")}` : "";
  const free = typeof m.free === "string" ? `, any ${clean(m.free)}` : "";
  return ` · m this and ${n} more ${clean(m.op)}${place}${free}`;
}

/**
 * What a recorded write's allowance covers, in the words of its `m` (recorded-apis behaviour
 * 36): the address of the question above it, its last path argument any id when it is free,
 * and any values of the body's shape.
 * @param m  the question's `what.more`
 */
const recordedMore = (m: Record<string, unknown>) =>
  typeof m.free === "string"
    ? "to this address with any last id, any values"
    : "to this address, any values";

/**
 * How a notice says a grant ends (docs/specs/unbind-all.md behaviour 11): the key of
 * `agent_prompt`, which revokes the grants when no request waits, or `:mcp revoke`.
 * @param key  keymap.howToRun("agent_prompt")
 */
export function agentEndsIt(key: string | null): string {
  return `${key ?? ":mcp revoke"} ends it`;
}

/**
 * The notice after `m` (docs/specs/agent-apis.md behaviours 39 and 42): the write it sent, what
 * it allows without a question, and how to end it. A recorded service's names whose sign-in the
 * writes use, in the words of its question (recorded-apis behaviours 25 and 40).
 */
export function moreNotice(q: Pick<Asked, "what">, endKey: string | null): string {
  const w = q.what ?? {};
  const session = sessionOf(w);
  const signIn = session ? `, with ${whoseSignIn(w)} sign-in on ${session},` : "";
  return (
    `allowed ${clean(w.service)} ${clean(w.method)} ${clean(w.url)}` +
    // Stryker disable next-line Regex: moreHint's text holds ` · m this and` at its start or not at all
    `${moreHint(w).replace(/^ · m this and/, " and")}${signIn} without asking, until the ` +
    `grant ends (${agentEndsIt(endKey)})`
  );
}

/**
 * The `why` of the `:mcp log` row of an `m` answer: the allowance's count, which logCells shows
 * (10, or 50 for a recorded service: recorded-apis behaviour 36).
 */
export function moreLogWhy(q: Pick<Asked, "what">): string {
  const more = q.what?.more;
  const m = more && typeof more === "object" ? (more as Record<string, unknown>) : {};
  return String(Number(m.count) || 0);
}

/**
 * The built-in agent's transcript line of an `m` answer (docs/specs/agent-apis.md behaviour 42):
 * what the user allowed, in the words of the question's hint, `→ you allowed this and 10 more
 * of issues/add-labels`.
 */
export function moreAnswerText(q: Pick<Asked, "what">): string {
  const more = q.what?.more;
  const m = more && typeof more === "object" ? (more as Record<string, unknown>) : {};
  return sessionOf(q.what ?? {})
    ? `→ you allowed this and ${Number(m.count) || 0} more ${recordedMore(m)}`
    : `→ you allowed this and ${Number(m.count) || 0} more of ${clean(m.op)}`;
}

/**
 * Whether a question offers `m` (docs/specs/agent-apis.md behaviours 39 and 50): a single API
 * write's, asked under a grant with an allowance it may make.
 */
export const offersMore = (q: Pick<Asked, "tool" | "what">) =>
  q.tool === API_CALL &&
  !!q.what?.write &&
  // Stryker disable next-line OptionalChaining: q.what.write was read above, so q.what is an object
  !Array.isArray(q.what?.batch) &&
  // Stryker disable next-line OptionalChaining: q.what.write was read above, so q.what is an object
  !!q.what?.more &&
  // Stryker disable next-line ConditionalExpression: a truthy `more` that is not an object has no string key
  typeof q.what.more === "object" &&
  typeof (q.what.more as Record<string, unknown>).key === "string";

/**
 * A checkpoint's question (docs/specs/mcp-checkpoints.md Behaviour 2-4, C2, C3, C7): `▲` and
 * the verb in the warning colour; a payment names the button (the keys of a key step), the site
 * in bold and the total the page states; a form its place, title and destination, then what it
 * sends. A payment that also sends a form says so after the payment.
 * @param who  who asks (askerParts)
 * @param slot  in the chat window's prompt slot, where `:` opens `:mcp request`'s view
 */
function checkpointLine(q: Asked, who: Part[], slot: boolean): { parts: Part[]; hint: string } {
  const w = q.what ?? {};
  if (q.tool === SAVE_TOOL) {
    const parts: Part[] = [
      { text: CHECKPOINT_GLYPH, warn: true },
      { text: " " },
      ...who,
      ...saveParts(w),
    ];
    // A saved screenshot (agent-browser-parity P19) has no text for `:mcp request` to show.
    if (typeof w.whole !== "string") return { parts, hint: "y save it · n stop" };
    // The slot takes every key while its window has focus, so `:` there opens the text itself
    // (host/agent-ui.mts) and `:mcp request` cannot be typed (issue #1788).
    const show = slot ? ": shows the text" : ":mcp request shows the text";
    return { parts, hint: `y save it · n stop · ${show}` };
  }
  if (q.tool === API_PROPOSE && w.recorded === true) {
    const show = slot ? ": shows the list" : ":mcp request shows the list";
    const { parts, cut } = recordedParts(w);
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " " },
        ...parts,
      ],
      // As a published API's proposal (agent-apis behaviours 30 and 55), the keep first, since
      // the user who recorded the site means to keep it; a tried recorded service reads only
      // (recorded-apis behaviour 18), which `t` says. `k` keeps and turns the listed changes on,
      // each asked (behaviour 17, decision 27), which the list says; a widening's `:api keep`
      // does when it will (behaviour 19, recorded-propose keptWrite). Behaviour 68: `r` keeps as
      // `k` does and labels the searches reads. Decision 70: a kept service's widening offers `k`
      // too, so its hint is the first proposal's.
      hint:
        `${offersKeep(q) ? "k keep · " : ""}${readsHint(w)}` +
        `t try, reads only, ${w.lifetime === "conversation" ? "in this conversation" : "until this agent quits"}` +
        ` · n no${cut ? ` · ${show}` : ""}` +
        `${!offersKeep(q) && w.keepWrites === true ? ` · :api keep ${clean(w.name)} then keeps it, changes ${changesAsked(2, w.mode === "start" ? "start" : "sends")}` : ""}`,
    };
  }
  if (q.tool === API_PROPOSE) {
    const show = slot ? ": shows the list" : ":mcp request shows the list";
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " " },
        { text: proposeVerb(w), warn: true },
        { text: ": " },
        ...proposalParts(w),
      ],
      // docs/specs/agent-apis.md behaviours 30 and 55: `t` or `k`, each naming how long the
      // service lasts, since `y` would hide which of the two was picked. A conversation of Vimma's
      // own agent keeps its try for the conversation; an MCP client's lasts its connection. A
      // widening is always a try (decision 48): `:api keep` writes it, never an answer here.
      hint:
        `t ${w.lifetime === "conversation" ? "try in this conversation" : "try until this agent quits"}` +
        `${w.widen === true ? "" : " · k keep"} · n no${w.cut === true ? ` · ${show}` : ""}`,
    };
  }
  if (isRecordAsk(q)) {
    // recorded-apis behaviour 48, decision 30: `:api record`'s two sentences, who asks in front;
    // the site is Vimma's reading of the tab, and the name a service name.
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " wants to record ", warn: true },
        { text: clean(w.site), strong: true, isolate: "ltr" },
        { text: ` as ${JSON.stringify(clean(w.name))}. ${RECORD_SENTENCES}` },
      ],
      hint: "y record · n no",
    };
  }
  if (isSignInAsk(q)) {
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " " },
        ...signInAskParts(w),
      ],
      // recorded-apis behaviour 41: `y` and `n` only; a count, `a` and `m` are no answer to it.
      hint: "y yes, in every chat · n no, sign in in this chat's own tab",
    };
  }
  if (q.tool === API_CALL && w.write && Array.isArray(w.batch)) {
    const n = w.batch.length;
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " " },
        { text: batchVerb(w), warn: true },
        { text: ": " },
        ...batchParts(w),
        ...ageParts(w),
      ],
      // agent-apis behaviour 38: one yes sends them all, in order; `:mcp request` shows each
      // body whole, and opens with the question (decision 44).
      hint: `y send all ${n} · n stop · ${slot ? ": shows" : ":mcp request shows"} them whole`,
    };
  }
  if (q.tool === API_CALL && w.write) {
    return {
      parts: [
        { text: CHECKPOINT_GLYPH, warn: true },
        { text: " " },
        ...who,
        { text: " " },
        ...writeVerb(w),
        { text: ": " },
        ...writeParts(w),
        ...ageParts(w),
      ],
      // Delivery 8: the line cuts each value at 40 columns; `:mcp request` shows them whole.
      // agent-apis behaviour 50: under a grant, `m` allows more writes of this operation (10,
      // or 50 for a recorded service: recorded-apis behaviour 36), and the hint says which path
      // arguments stay as they are and which one is free.
      hint: `y send it${moreHint(w)} · n stop · :mcp request shows it whole`,
    };
  }
  const pay = w.pay && typeof w.pay === "object" ? w.pay : null;
  // docs/specs/agent-typed-sends.md Y2: a click a script sends from, after the agent typed text
  // or personal details into the page, shows the button, the site and what was typed.
  const typed = !pay && w.typed && typeof w.typed === "object" ? w.typed : null;
  const parts: Part[] = [
    { text: CHECKPOINT_GLYPH, warn: true },
    { text: " " },
    ...who,
    { text: " " },
    {
      text: pay ? "wants to pay" : typed ? "wants to send what it typed" : "wants to send a form",
      warn: true,
    },
    { text: ": " },
  ];
  if (typed) {
    parts.push(...keyParts(q, "", " in "));
    parts.push({ text: '"' }, { text: cutTitle(pageText(typed.text)), isolate: "auto" });
    parts.push(
      { text: `"${doubleNote(w)} on ` },
      { text: clean(typed.site), strong: true, isolate: "ltr" },
    );
    parts.push(...sentParts(typed, "  "));
    if (w.elements === true) parts.push({ text: ", then vimma_elements" });
    return { parts, hint: w.here ? "y send it · a always here · n stop" : "y send it · n stop" };
  }
  if (pay) {
    const keys = clean(pay.keys);
    if (keys) parts.push({ text: "keys " }, { text: keys, isolate: "ltr" });
    else {
      parts.push(...keyParts(q, "", " in "));
      parts.push({ text: '"' }, { text: cutTitle(pageText(pay.text)), isolate: "auto" });
      parts.push({ text: '"' });
    }
    parts.push({ text: " on " }, { text: clean(pay.site), strong: true, isolate: "ltr" });
    // A hosted payment frame of another site: the shop the user is on, after who takes the money.
    if (clean(pay.top)) {
      parts.push({ text: " (in " }, { text: clean(pay.top), isolate: "ltr" }, { text: ")" });
    }
    // The page's claim, quoted as such: the user's bank is the authority on what is charged.
    const total = truncate(pageClean(pay.total), TOTAL_COLUMNS, "end");
    if (total) {
      parts.push({ text: ' · the page says "' }, { text: total, isolate: "auto" }, { text: '"' });
    }
    // recorded-apis decision 50: Vimma's count of the writes a standing allowance ran under the
    // grant, on this site or, when none ran here, on the site named, so that more writes than
    // the task needed show before the yes.
    const underM = pay.underM;
    if (Number.isSafeInteger(underM) && (underM as number) > 0) {
      parts.push({ text: ` · ${underM} write${underM === 1 ? "" : "s"} ran under m` });
      const on = clean(pay.underMOn);
      if (on) parts.push({ text: " on " }, { text: on, isolate: "ltr" });
    }
    // A key call that follows a link shows its keys too (mcp-drive D14): none runs unseen.
    if (!keys && q.tool === "vimma_keys" && clean(w.keys)) {
      parts.push({ text: "  keys: " }, { text: clean(w.keys), isolate: "ltr" });
    }
    parts.push(...pageWarnings(w));
  } else {
    const place = Number.isInteger(w.index) ? `${w.index} ` : "";
    parts.push({ text: `${place}"` }, { text: cutTitle(w.title), isolate: "auto" }, { text: '"' });
    // agent-browser-parity P16: Enter in a field sends its form.
    parts.push(...keyParts(q, "  "));
  }
  const sent = w.sent && typeof w.sent === "object" ? w.sent : null;
  if (w.submit) {
    parts.push(...submitParts(w.submit, !sent));
    if (q.tool === "vimma_fill") {
      parts.push(...fillParts(w, "  after filling ", true));
      if (sent) parts.push(...sentParts(sent, "  also "));
    } else if (sent) {
      parts.push(...sentParts(sent, "  "));
    }
  }
  // Issue #584: its yes also returns the page's element list after the step.
  if (w.elements === true) parts.push({ text: ", then vimma_elements" });
  // mcp-consequence K5: under a grant a form that may be allowed for it offers `a`; paying never.
  const hint = pay
    ? "y pay · n stop"
    : w.here
      ? "y send it · a always here · n stop"
      : "y send it · n stop";
  return { parts, hint };
}

/**
 * A fill's fields as its question shows them (docs/specs/mcp-forms.md F14): each label, the
 * field's name or label text and the value in quotes (a checkbox's checked or unchecked), values
 * and names cut with …, the list cut with … where the line ends; `:mcp log` keeps them whole.
 * @param lead  what comes before the fields
 * @param count  name how many fields there are also when there is one
 */
function fillParts(w: What, lead: string, count: boolean = false): Part[] {
  return fillLine(w, lead, count).parts;
}

/**
 * `fillParts`, and whether every field's name and value fits the question whole.
 */
function fillLine(w: What, lead: string, count: boolean): { parts: Part[]; fits: boolean } {
  const fields = Array.isArray(w.fields) ? w.fields : [];
  const n = fields.length;
  const parts: Part[] = [
    { text: n === 1 && !count ? lead : `${lead}${n} field${n === 1 ? "" : "s"}: ` },
  ];
  let width = 0;
  let fits = true;
  for (const [i, f] of fields.entries()) {
    const fullName = clean(f?.name);
    const name = truncate(fullName, FILL_NAME_COLUMNS, "end");
    const flag = typeof f?.value === "boolean";
    // Stryker disable next-line StringLiteral: a checkbox shows checked or unchecked, never this value, which is only compared with itself cut
    const fullValue = flag ? "" : clean(f?.value);
    const value = truncate(fullValue, FILL_VALUE_COLUMNS, "end");
    if (name !== fullName || value !== fullValue) fits = false;
    const piece: Part[] = [
      { text: `${i ? ", " : ""}${clean(f?.label)}${name ? " " : ""}` },
      // Stryker disable next-line ArrayDeclaration: defence in depth, also enforced by the filter below, which drops any part without text
      ...(name ? [{ text: name, isolate: "auto" } satisfies Part] : []),
      { text: flag ? ` = ${f.value ? "checked" : "unchecked"}` : ' = "' },
      // Stryker disable next-line ArrayDeclaration: defence in depth, also enforced by the filter below, which drops any part without text
      ...(flag ? [] : [{ text: value, isolate: "auto" } satisfies Part, { text: '"' }]),
    ].filter((p) => p.text);
    const more = textWidth(piece.map((p) => p.text).join(""));
    if (width + more > FILL_COLUMNS) {
      // The fields left out are counted, so the user knows the line does not show them all.
      parts.push({ text: `${i ? ", " : ""}… (${n - i} more)` });
      fits = false;
      break;
    }
    width += more;
    parts.push(...piece);
  }
  return { parts, fits };
}

/**
 * Whether a fill's question shows every field's name and value whole (docs/specs/mcp-forms.md
 * F14, F15): a fill that submits must, because its one yes sends them.
 */
// Stryker disable next-line StringLiteral,BooleanLiteral: the lead and the count change only the first part, never whether the fields fit
export const fillFits = (what: What) => fillLine(what, "", false).fits;

/**
 * The question line: its text in parts (the host of an open in bold), the hint shown once the
 * line is armed, and the accessible name (the whole question).
 * @param config  `agentWorkspace`: the agent workspace's name, which full control's question
 *   says it reaches beyond (mcp-drive D23); `slot`: the question shows in the chat window's prompt
 *   slot (docs/specs/builtin-agent.md Behaviour 27), whose keys differ from the line's for `:`
 */
export function questionLine(
  q: Asked,
  {
    grantMinutes,
    agentWorkspace = AGENT_WORKSPACE,
    slot = false,
  }: { grantMinutes: number; agentWorkspace?: string; slot?: boolean },
): { parts: Part[]; hint: string; label: string; note?: string } {
  const who = askerParts(q, slot);
  let parts: Part[];
  // mcp-grants G3: a grant covers every tool of the connection; its notice says what still asks.
  // mcp-session-grants S1: grant_minutes 0, the default, makes a bare `a` last the connection.
  const grant = grantMinutes ? `${grantMinutes}a ${grantMinutes} min` : "a until it quits";
  let hint = `y once · ${grant} · n deny · x mute`;
  const w = q.what ?? {};
  if (q.tool === FULL_CONTROL) {
    // The code the client printed on its own terminal (security.md S13): the user answers
    // the question of the vimma-ctl they ran, not one a racing client slipped in.
    const code = typeof w.code === "string" && FULL_CODE.test(w.code) ? w.code : null;
    // Asked only while MCP is on (decision 29 C), when an agent with a shell could be the one
    // asking: the line says that a yes reaches past the agent workspace (mcp-drive D23).
    const reach: Part[] = [
      { text: ' wants full control (every workspace, not only "' },
      { text: workspaceName(agentWorkspace), isolate: "auto" },
      { text: '") — y/N' },
    ];
    if (code) {
      parts = [
        { text: `${AGENT_GLYPH} vimma-ctl with code ` },
        { text: code, strong: true },
        ...reach,
      ];
      hint = "y if the code is the one vimma-ctl printed · n deny";
    } else {
      parts = [{ text: `${AGENT_GLYPH} a client with no code` }, ...reach];
      hint = "y allow · n deny";
    }
  } else if (isCheckpoint(q)) {
    ({ parts, hint } = checkpointLine(q, who, slot));
  } else if (q.tool === PLAN_TOOL) {
    // agent-browser-parity P23: Vimma's sentence and every site, in bold, before the agent's own
    // words, so that a task cannot push what a yes allows out of sight; the task is the agent's
    // claim, quoted and isolated.
    const sites = planSites(w);
    parts = [{ text: `${AGENT_GLYPH} ` }, ...who, { text: " wants " }];
    sites.forEach((site, i) => {
      parts.push(...(i ? [{ text: ", " }] : []), { text: site, strong: true, isolate: "ltr" });
    });
    parts.push(
      { text: " as its task's sites · its task, in its own words: \"" },
      // A straight quote in the task would close Vimma's quotes and let it speak as Vimma.
      { text: clean(w.task).replaceAll('"', "”"), isolate: "auto" },
      { text: '"' },
    );
    // Under a grant, `a` keeps the grant in force as it is, so the hint offers none.
    hint =
      w.granted === true
        ? "y add these sites · n deny · x mute"
        : `y add these sites · ${
            grantMinutes
              ? `${grantMinutes}a add them, grant ${grantMinutes} min`
              : "a add them, grant until it quits"
          } · n deny · x mute`;
  } else {
    const head: Part[] = [{ text: `${AGENT_GLYPH} ` }, ...who, { text: ` wants ${q.tool}: ` }];
    if (q.tool === "vimma_open") {
      const url = clean(w.url);
      parts = [...head, ...urlParts(url, clean(w.host))];
      if (w.tab !== undefined) {
        parts.push({ text: ' in "' }, { text: cutTitle(w.title), isolate: "auto" }, { text: '"' });
      }
    } else if (q.tool === DOWNLOAD_TOOL) {
      parts = [...head, ...downloadParts(w)];
      if (w.danger) {
        parts.push({ text: ` — ⚠ ${clean(w.danger)}` });
        hint = "! allow this one file · n deny";
      } else if (isPage(q)) {
        hint = "y once · n deny";
      }
    } else if (q.tool === SHOW_TOOL) {
      // mcp-drive D4: a show is asked every time, so there is nothing to grant.
      // The question says that a yes changes the user's view, and to which workspace (D2).
      parts = [
        ...head,
        ...tabParts(w),
        { text: ' (switches you to "' },
        { text: workspaceName(agentWorkspace), isolate: "auto" },
        { text: '")' },
        ...pageWarnings(w),
      ];
      hint = "y show it · n deny";
    } else if (q.tool === BOOKMARKLET_TOOL) {
      // bookmarklets B14: the bookmarklet by its folder path, and that its code acts as the page.
      parts = [
        ...head,
        ...tabParts(w),
        { text: '  run "' },
        { text: cutTitle(w.bookmarklet), isolate: "auto" },
        { text: '" (its code acts as this page)' },
      ];
      hint = "y run it · n deny";
    } else if (q.tool === "vimma_fill") {
      parts = [...head, ...tabParts(w), ...fillParts(w, "  ")];
    } else if (q.tool === "vimma_activate" || q.tool === "vimma_hover" || q.tool === PRESS_TOOL) {
      parts = [...head, ...tabParts(w), ...elementParts(w), ...keyParts(q, "  ")];
    } else if (q.tool === "vimma_api_call") {
      // agent-apis behaviour 15: the service, the method and the whole address as sent; with
      // the user's token (behaviour 16), the line says so in place of the tool's name; an entry
      // an agent proposed (behaviour 25) is named as such, with its base whole.
      const proposed =
        w.proposed === true ? `, an entry an agent proposed (requests go to ${exact(w.base)})` : "";
      // docs/specs/recorded-apis.md behaviours 25 and 31: a recorded service's call carries the
      // agent workspace's sign-in on its site, which the line names in bold, and an old
      // description's age follows the address.
      const session = sessionOf(w);
      const age = clean(w.age);
      // A hand-written `proposed = true` on a recorded file (recorded-apis behaviour 25): the
      // entry is named as proposed, and the site in the sign-in's words takes the base's place.
      const recordedProposed = w.proposed === true ? ", an entry an agent proposed," : "";
      parts = [
        ...(session
          ? [
              { text: `${AGENT_GLYPH} ` },
              ...who,
              {
                text:
                  ` wants to read ${clean(w.service)}${recordedProposed} with ` +
                  `${whoseSignIn(w)} sign-in on `,
              },
              { text: session, strong: true, isolate: "ltr" } satisfies Part,
              { text: ": " },
            ]
          : w.token === true || proposed
            ? [
                { text: `${AGENT_GLYPH} ` },
                ...who,
                {
                  text: ` wants to read ${clean(w.service)}${w.token === true ? " with your token" : ""}${proposed}: `,
                },
              ]
            : [...head, { text: `${clean(w.service)} ` }]),
        { text: clean(w.method), strong: true },
        { text: " " },
        ...urlParts(displayUrl(clean(w.url)), clean(w.host)),
        // A read that read_ops names may carry a body the agent wrote.
        ...(clean(w.body) ? [{ text: `  body ${clean(w.body)}` }] : []),
        ...(session && age ? [{ text: ` · ${age}` }] : []),
      ];
    } else if (q.tool === "vimma_api_find") {
      // What the agent does, not its tool's name (findWhat's detail).
      const say = [{ text: `${AGENT_GLYPH} ` }, ...who];
      parts =
        w.service === undefined
          ? [...say, { text: " wants to list your APIs" }]
          : [
              ...say,
              { text: " wants to search your APIs: " },
              { text: clean(w.detail), isolate: "auto" },
            ];
    } else if (q.tool === API_PROPOSE) {
      // docs/specs/agent-apis.md decision 31: without a grant, the download that comes before a
      // proposal's question is asked as any command is (M1), with the address it reads.
      parts = [
        ...head,
        { text: 'read the description of "' },
        { text: clean(w.name), isolate: "ltr" },
        { text: '" at ' },
        ...urlParts(exact(w.spec), clean(w.specHost)),
      ];
    } else if (q.tool === "vimma_tabs") {
      parts = [...head, { text: `the list of agent tabs (${Number(w.count) || 0})` }];
    } else if (q.tool === "vimma_keys") {
      // mcp-drive D14: the keys exactly as they will run, after parsing.
      parts = [
        ...head,
        ...tabParts(w),
        { text: "  keys: " },
        { text: clean(w.keys), isolate: "ltr" },
      ];
    } else {
      parts = [...head, ...tabParts(w)];
    }
    // Issue #584: a step that returns the page's element list asks for that list too.
    if (w.elements === true) parts.push({ text: ", then vimma_elements" });
    // docs/specs/agent-task-sites.md T5: under a grant, an address the agent wrote to a site the
    // task has not used; `y` allows that site for the rest of the grant.
    const site = w.newSite && typeof w.newSite === "object" ? clean(w.newSite.site) : "";
    if (site) {
      if (q.tool !== "vimma_open" && q.tool !== API_PROPOSE) {
        parts.push({ text: " on " }, { text: site, strong: true, isolate: "ltr" });
      }
      parts.push({ text: ` · ${NEW_SITE}`, warn: true });
      hint = NEW_SITE_HINT;
    }
  }
  const label = parts.map((p) => p.text).join("");
  // agent-one-question behaviour 1: the start question's second line, Vimma's own text, which
  // the line gives a screen reader as the question's description.
  if (!q.start) return { parts, hint, label };
  return { parts, hint, label, note: startNote(q.start, grantMinutes) };
}

/** At most this many token services are named in the start question (behaviour 2). */
export const START_TOKENS = 3;

/**
 * The start question's second line (docs/specs/agent-one-question.md behaviours 1 and 2,
 * decision 1): what a grant then lets the agent do without asking, what it never does, and the
 * token services whose reads the grant covers, three at most. In the mode `sends` it says what
 * still asks. A download the agent's step started runs under the grant in both modes (delivery 6,
 * security.md M120).
 * @param grantMinutes  `[mcp] grant_minutes`: 0, a bare `a` lasts until the agent quits
 */
export function startNote(start: StartWhat, grantMinutes: number): string {
  const until = grantMinutes ? `for ${grantMinutes} min` : "until it quits";
  const never =
    "It never pays and never types a password or card number: it stops and leaves those to you.";
  const may =
    start.mode === "start"
      ? "It may then browse, click, fill and send forms, open new sites, download and save files " +
        `without asking, ${until}.`
      : `It may then browse, click, fill, download and save files without asking, ${until}; a ` +
        "form with text or personal details and each new site still ask.";
  const names = start.tokens.map((t) => clean(t)).filter(Boolean);
  const more = names.length > START_TOKENS ? ` + ${names.length - START_TOKENS} more` : "";
  const writes = (start.writes ?? []).map((t) => clean(t)).filter(Boolean);
  const change = writes.length ? `, and change things through ${writes.join(", ")}` : "";
  const tokens = names.length
    ? ` It may read with your tokens: ${names.slice(0, START_TOKENS).join(", ")}${more}${change}`
    : "";
  return `${may} ${never}${tokens}`;
}

/**
 * Whether a notice is left out in `mode` (docs/specs/agent-one-question.md decision 20): in the
 * mode `start` a call that ran under a grant (`ran`) and a routine notice, such as a file saved,
 * show nothing, since a user who hands over a task wants to hear only when the agent needs them or ends;
 * `:mcp log`, the tab marks and the status bar keep every step visible on request. A question,
 * its answer, a hand-off, a refusal and a task's end are never routine.
 */
export function quietInMode(
  event: { kind: string; routine?: boolean; tool?: string; what?: What },
  mode: AskMode,
): boolean {
  if (mode !== "start") return false;
  // An API call Vimma refused ran nothing: its notice says what stopped it (recorded-apis
  // behaviour 24), so it is a refusal, not a step.
  if (event.kind === "ran") return !refusedCall({ tool: event.tool ?? "", what: event.what });
  return event.kind === "notice" && event.routine === true;
}

/**
 * The hint of `r` on a recorded proposal that offers it (recorded-apis behaviour 68), with its
 * separator, or "".
 */
function readsHint(w: What) {
  const { searches } = recordedIds(w);
  if (!searches.length) return "";
  return searches.length === 1
    ? "r keep, the search as a read · "
    : `r keep, the ${count(searches.length)} searches as reads · `;
}

/**
 * What a key does to the question (decision 13): `y` once; `n`, Esc and Enter deny; `x` denies
 * and mutes; digits make a count and `a` grants that many minutes (a bare `a`: the default);
 * Backspace takes a digit back. Any other key neither allows nor denies. Full control's
 * question (`full`) and a page's download (`noGrant`) have no count or grant, and their `x` is a
 * plain no. A dangerous download (`dangerous`, decision 31 d) is allowed only by `!`, for that
 * one file: `y`, `a` and counts do nothing there. A proposal of a service (`propose`,
 * docs/specs/agent-apis.md behaviour 30) takes `t` to try it and `k` to keep it, and `x` is a
 * plain no there: `y`, `a` and a count would hide which lifetime was picked.
 * @param state  the digits typed so far
 * @param key  core formatKey of the keydown
 * `here`: a form checkpoint that offers `a` for the rest of the grant (mcp-consequence K5); a
 * count before it means nothing there.
 * `tryOnly`: a question that does not offer `k` (offersKeep): a widening's, but a kept recorded
 * service's (agent-apis decision 48, recorded-apis decision 70).
 * `more`: an API write's question that offers `m`, a standing allowance (agent-apis behaviour 50,
 * decision 43); a count before it means nothing there, and `m` answers no other question.
 * `yesNo`: a recording's start (docs/specs/recorded-apis.md behaviour 48), which only `y` and a
 * no answer: a count, `a`, `m` and `x` are no answer to it.
 * `reads`: a recorded proposal that offers `r` (offersReads, recorded-apis behaviour 68), which
 * keeps it with its searches sent by `POST` labelled reads; `r` answers no other question.
 */
export function promptKey(
  { count }: { count: string },
  key: string,
  {
    full = false,
    noGrant = false,
    dangerous = false,
    here = false,
    propose = false,
    tryOnly = false,
    more = false,
    yesNo = false,
    reads = false,
  }: {
    full?: boolean;
    noGrant?: boolean;
    dangerous?: boolean;
    here?: boolean;
    propose?: boolean;
    tryOnly?: boolean;
    more?: boolean;
    yesNo?: boolean;
    reads?: boolean;
  } = {},
):
  { kind: "answer"; answer: PromptAnswer } | { kind: "count"; count: string } | { kind: "ignore" } {
  const say = (answer: PromptAnswer): { kind: "answer"; answer: PromptAnswer } => ({
    kind: "answer",
    answer,
  });
  const plain = full || noGrant;
  if (key === "n" || key === "N" || key === "esc" || key === "enter") return say({ kind: "deny" });
  if (yesNo) {
    return key === "y" || key === "Y" || key === "shift+y"
      ? say({ kind: "once" })
      : { kind: "ignore" };
  }
  if (propose) {
    if (key === "t") return say({ kind: "once", choice: "try" });
    if (key === "k" && !tryOnly) return say({ kind: "once", choice: "keep" });
    if (key === "r" && reads && !tryOnly) return say({ kind: "once", choice: "reads" });
    return key === "x" ? say({ kind: "deny" }) : { kind: "ignore" };
  }
  if (key === "x") return say(plain ? { kind: "deny" } : { kind: "mute" });
  if (dangerous) return key === "!" ? say({ kind: "once" }) : { kind: "ignore" };
  if (key === "y" || key === "Y" || key === "shift+y") return say({ kind: "once" });
  if (here && !full && key === "a") return say({ kind: "here" });
  // An API write is a checkpoint, which the window reads as `noGrant`: `m` is checked before
  // that makes every other key plain (review of Delivery 13).
  if (more && !full && key === "m") return say({ kind: "more" });
  if (plain) return { kind: "ignore" };
  if (key === "a") return say({ kind: "grant", minutes: count ? Number(count) : null });
  if (/^[0-9]$/.test(key)) {
    if ((key === "0" && !count) || count.length >= MAX_COUNT_DIGITS) return { kind: "ignore" };
    return { kind: "count", count: count + key };
  }
  if (key === "backspace" && count) return { kind: "count", count: count.slice(0, -1) };
  return { kind: "ignore" };
}

/**
 * What `:mcp revoke`'s notice adds for the tried APIs it ended (docs/specs/agent-apis.md
 * decision 36): how many, and that `:api keep` still keeps each until Vimma quits.
 */
export function triesEnded(n: number): string {
  if (!n) return "";
  return ` and ${n} tried API${n === 1 ? "" : "s"} (:api keep <name> still keeps ${n === 1 ? "it" : "one"} until Vimma quits)`;
}

/**
 * The notice after `y` on an address on a site the task has not used (docs/specs/
 * agent-task-sites.md T5): the site is the task's until the grant ends.
 */
export function siteAddedNotice(q: Asked): string {
  const w = q.what ?? {};
  const site = w.newSite && typeof w.newSite === "object" ? clean(w.newSite.site) : "";
  return `${AGENT_GLYPH} ${askerText(q)}: ${site} is one of this task's sites until the grant ends`;
}

/** A plan's sites as its question shows them: each cleaned, in the order the host gave. */
function planSites(w: What): string[] {
  return Array.isArray(w.sites) ? w.sites.map((s) => clean(s)).filter(Boolean) : [];
}

/**
 * The notice after `y` or `a` on a plan (agent-browser-parity P23): its sites are the task's
 * until the agent quits, and what still asks; `length`: the grant `a` made, which the notice
 * names as a grant's notice does, or null when the answer made none.
 */
export function planNotice(
  q: Asked,
  length: { minutes: number; capped: boolean } | null,
  released: number,
  endKey: string | null,
): string {
  const sites = planSites(q.what ?? {}).join(", ");
  if (!length) {
    return `${AGENT_GLYPH} ${askerText(q)}: ${sites} are this task's sites until it quits; ${STILL_ASKS}`;
  }
  const also = released
    ? ` · it also ran ${released} waiting call${released === 1 ? "" : "s"} (:mcp log)`
    : "";
  const { minutes, capped } = length;
  const cap = capped ? ", the most [mcp] grant_max_minutes allows" : "";
  const how = `${minutes === Infinity ? "until it quits" : `for ${minutes} min${cap}`}`;
  // agent-one-question behaviour 1: after `a` on the start question, its second line again.
  if (q.start) {
    return (
      `${askerText(q)} may use the agent workspace ${how}, with ${sites} as its task's sites ` +
      `(${agentEndsIt(endKey)})${also}. ${startNote(q.start, minutes === Infinity ? 0 : minutes)}`
    );
  }
  return (
    `${askerText(q)} may use the agent workspace ${how}, ` +
    `with ${sites} as its task's sites; ${STILL_ASKS} (${agentEndsIt(endKey)})${also}`
  );
}

/**
 * The notice after a grant (decision 20, mcp-grants G3): its scope, how long, whether the cap
 * cut it, what still asks and the key that ends it, and how many waiting calls it let run,
 * which the user never saw asked (mcp-grants behaviour 1; `:mcp log` lists them).
 * `a` on a token service's read (agent-apis behaviour 16) also covers that service: with
 * `length` null the grant was already in force and only the service is added.
 */
export function grantNotice(
  q: Asked,
  length: { minutes: number; capped: boolean } | null,
  released: number,
  endKey: string | null,
): string {
  const also = released
    ? ` · it also ran ${released} waiting call${released === 1 ? "" : "s"} (:mcp log)`
    : "";
  const w = q.what ?? {};
  // agent-apis behaviours 16 and 25: `a` on a token service's or a proposed entry's first read
  // covers that service too.
  const token =
    q.tool === "vimma_api_call" && sessionOf(w)
      ? `read ${clean(w.service)} with ${whoseSignIn(w)} sign-in on ${sessionOf(w)}`
      : q.tool === "vimma_api_call" && w.token === true
        ? `read ${clean(w.service)} with your token`
        : q.tool === "vimma_api_call" && w.proposed === true
          ? `read ${clean(w.service)}, which an agent proposed,`
          : "";
  if (!length) {
    return `${askerText(q)} may ${token || "go on"} until its grant ends (${agentEndsIt(endKey)})${also}`;
  }
  const { minutes, capped } = length;
  const cap = capped ? ", the most [mcp] grant_max_minutes allows" : "";
  const how = `${minutes === Infinity ? "until it quits" : `for ${minutes} min${cap}`}`;
  // agent-one-question behaviour 1: after `a` on the start question, its second line again.
  if (q.start) {
    return (
      `${askerText(q)} may use the agent workspace ${how}${token ? ` and ${token}` : ""} ` +
      `(${agentEndsIt(endKey)})${also}. ${startNote(q.start, minutes === Infinity ? 0 : minutes)}`
    );
  }
  return (
    `${askerText(q)} may use the agent workspace ${how}` +
    `${token ? ` and ${token}` : ""}; ` +
    `${STILL_ASKS} (${agentEndsIt(endKey)})${also}`
  );
}

/** @param fields  "1 field", "3 fields" */
const fieldCount = (fields: unknown) => {
  const n = Array.isArray(fields) ? fields.length : 0;
  return `${n} field${n === 1 ? "" : "s"}`;
};

/**
 * The notice for a call made under a grant (decision 23).
 * @param until  the grant's end
 */
export function ranNotice(q: Asked, until: number, now: number): string {
  // recorded-apis behaviour 24: a call refused before anything was sent ran nothing under the
  // grant, so its notice says what stopped it, not the grant.
  if (refusedCall(q)) return `${askerText(q)} ${stepText(q)}`;
  const left = Math.max(1, Math.ceil((until - now) / 60_000));
  const grant = `(grant${until === Infinity ? "" : `, ${left}m left`})`;
  return `${askerText(q)} ${stepText(q)} ${grant}`;
}

/** A refusal's reason is cut at this many columns: one line of a notice. */
const REFUSED_COLUMNS = 160;
/** A recorded operation's path is cut at this many columns in a notice. */
const PATH_COLUMNS = 60;

/**
 * Whether `q` is an API call that Vimma refused before anything was sent (recorded-apis
 * behaviour 24): its `what` carries the reason as `refused`.
 */
export const refusedCall = (q: { tool: string; what?: What }) =>
  q.tool === "vimma_api_call" && typeof q.what?.refused === "string" && q.what.refused !== "";

/** `the shop API at shop.example` */
const apiAt = (w: What) => `the ${clean(w.service)} API at ${clean(w.host)}`;

const refusedWhy = (w: What) => truncate(clean(w.refused), REFUSED_COLUMNS, "end");

/**
 * The notice of a refused call the user answered (it asked no grant, so no ran notice says it):
 * `the shop API at shop.example was not called: …`.
 */
export const refusedNotice = (w: What) => `${apiAt(w)} was not called: ${refusedWhy(w)}`;

/**
 * A recorded operation in the words the address bar shows, `GET /api/search`, rather than the id
 * Vimma made of them (recorded-apis behaviour 29). The path came from the site: one line, cut.
 */
const operationWords = (method: unknown, path: unknown) =>
  `${clean(method).toUpperCase()} ${truncate(clean(path), PATH_COLUMNS, "end")}`;

/**
 * Why a call of a stale operation is refused, with what the user does next (behaviour 29).
 * @param name  the service's
 */
export const staleWhy = (name: string, method: unknown, path: unknown) =>
  `${operationWords(method, path)} no longer matches the site; record ${clean(name)} again: ` +
  `:api record ${clean(name)}`;

/**
 * Why a recorded call without the site's cookie is refused (behaviour 24, step 3), by the
 * container it would have used.
 */
export const notSignedInWhy = (signIn: "conversation" | "workspace", site: string) =>
  signIn === "conversation"
    ? `this conversation is not signed in on ${clean(site)}`
    : `not signed in on ${clean(site)} in the agent workspace`;

/**
 * The notice of the call whose reply marked an operation stale (behaviour 29), shown once, at
 * the mark: the calls after it are refused before anything is sent.
 */
export const staleNotice = (name: string, site: string, method: unknown, path: unknown) =>
  `${clean(name)}: ${operationWords(method, path)} no longer matches ${clean(site)}, so agents ` +
  `use the site's pages for it. Record ${clean(name)} again: :api record ${clean(name)}`;

/**
 * What a call did, in the words of its notice (`clicked button "Lisää" in "Maito"`): the notice
 * after a call under a grant, and a step of the built-in agent's transcript
 * (docs/specs/builtin-agent.md Behaviour 12).
 */
export function stepText(q: { tool: string; what: What }): string {
  const w = q.what ?? {};
  // recorded-apis behaviour 24: a call refused before anything was sent says why, not that it
  // called.
  if (refusedCall(q)) return `did not call ${apiAt(w)}: ${refusedWhy(w)}`;
  const did =
    q.tool === "vimma_read_page"
      ? `read "${cutTitle(w.title)}"`
      : q.tool === "vimma_open"
        ? `opened ${clean(w.host) || displayUrl(clean(w.url))}`
        : q.tool === "vimma_close_tab"
          ? `closed "${cutTitle(w.title)}"`
          : q.tool === "vimma_tabs"
            ? "listed the agent tabs"
            : q.tool === "vimma_keys" && w.followed
              ? // mcp-drive D14: a follow under a grant names the host it loaded.
                `followed a link to ${clean(w.followed)} in "${cutTitle(w.title)}"`
              : q.tool === "vimma_keys"
                ? `pressed ${clean(w.keys)} in "${cutTitle(w.title)}"`
                : q.tool === "vimma_elements"
                  ? `listed the buttons and fields of "${cutTitle(w.title)}"`
                  : q.tool === "vimma_activate"
                    ? `${w.count === 2 ? "double-clicked" : "clicked"} ${clean(w.kind)} "${cutTitle(w.text)}" in "${cutTitle(w.title)}"${sentTo(w)}`
                    : q.tool === "vimma_hover"
                      ? `hovered ${clean(w.kind)} "${cutTitle(w.text)}" in "${cutTitle(w.title)}"`
                      : q.tool === PRESS_TOOL
                        ? `pressed ${clean(w.key)} on ${clean(w.kind)} "${cutTitle(w.text)}" in "${cutTitle(w.title)}"${sentTo(w)}`
                        : q.tool === "vimma_fill"
                          ? `filled ${fieldCount(w.fields)} in "${cutTitle(w.title)}"`
                          : q.tool === "vimma_screenshot"
                            ? `took a screenshot of "${cutTitle(w.title)}"`
                            : q.tool === "vimma_console"
                              ? `read the errors of "${cutTitle(w.title)}"`
                              : q.tool === "vimma_wait"
                                ? `waited on "${cutTitle(w.title)}"`
                                : q.tool === "vimma_inspect"
                                  ? `inspected element ${clean(w.label)} of "${cutTitle(w.title)}"`
                                  : q.tool === PLAN_TOOL
                                    ? `planned its task on ${planSites(w).join(", ")}`
                                    : q.tool === "vimma_api_call"
                                      ? `called the ${clean(w.service)} API at ${clean(w.host)}`
                                      : q.tool === API_PROPOSE
                                        ? w.proposal === true
                                          ? w.widen === true
                                            ? `proposed to widen the API "${clean(w.name)}"`
                                            : `proposed the API "${clean(w.name)}"`
                                          : `read the description of the API "${clean(w.name)}"`
                                        : q.tool === API_RECORD
                                          ? w.record === true
                                            ? `asked to record ${clean(w.site)} as ${JSON.stringify(clean(w.name))}`
                                            : w.stop === true
                                              ? `stopped the recording ${JSON.stringify(clean(w.name))}`
                                              : "asked about a recording"
                                          : q.tool === SAVE_TOOL
                                            ? `saved "${cutTitle(w.name)}"`
                                            : q.tool === "vimma_api_find"
                                              ? w.service === undefined
                                                ? "listed the APIs"
                                                : `searched the ${clean(w.service)} API`
                                              : q.tool === DOWNLOAD_TOOL
                                                ? `downloads "${cutTitle(w.name)}"`
                                                : q.tool === BOOKMARKLET_TOOL
                                                  ? `ran the bookmarklet "${cutTitle(w.bookmarklet)}" in "${cutTitle(w.title)}"`
                                                  : `used ${q.tool}`;
  const listed = w.elements === true ? " and listed the buttons and fields after it" : "";
  return `${did}${listed}`;
}

/**
 * Where a form a click sent under a grant went (docs/specs/mcp-consequence.md Behaviour 1).
 */
const sentTo = (w: What) =>
  w.submit && typeof w.submit === "object"
    ? ` and sent the form to ${clean(w.submit.method).toUpperCase()} ${
        clean(w.submit.host) || displayUrl(clean(w.submit.action))
      }`
    : "";

/**
 * What a checkpoint asks to do, without the amount: `pay on shop.example`, `send a form to
 * shop.example` (the transcript's line, and docs/specs/agent-chat-v2.md Behaviour 6's notice).
 */
export function checkpointAction(q: { tool?: string; what: What }): string {
  const w = q.what ?? {};
  if (q.tool && isSignInAsk({ tool: q.tool, what: w })) {
    return `let ${clean(w.service)} use the agent workspace's sign-in on ${clean(w.site)}`;
  }
  if (q.tool === SAVE_TOOL)
    return `save "${cutTitle(w.name)}" (${clean(w.type)}, ${saveMeasure(w)})`;
  if (q.tool && isRecordAsk({ tool: q.tool, what: w })) {
    return `record ${clean(w.site)} as ${JSON.stringify(clean(w.name))}`;
  }
  if (w.pay && typeof w.pay === "object") return `pay on ${paySite(w.pay)}`;
  if (w.write && Array.isArray(w.batch)) {
    return `send ${w.batch.length} requests to ${clean(w.host)}`;
  }
  if (w.write) return `send a request to ${clean(w.host)}`;
  if (w.proposal) {
    return `${w.widen === true ? "widen" : "add"} the API "${clean(w.name)}" (${clean(w.host)})`;
  }
  const to = clean(w.submit?.host) || displayUrl(clean(w.submit?.action));
  return `send a form to ${to}`;
}

/**
 * A checkpoint as the built-in agent's transcript keeps it once asked
 * (docs/specs/builtin-agent.md Behaviour 12): `▲ asked to pay on shop.example · the page says
 * "Total 42,90 €"`, or `▲ asked to send a form to shop.example`.
 */
export function checkpointText(q: { tool?: string; what: What }): string {
  const w = q.what ?? {};
  const total =
    w.pay && typeof w.pay === "object"
      ? truncate(pageClean(w.pay.total), TOTAL_COLUMNS, "end")
      : "";
  return `${CHECKPOINT_GLYPH} asked to ${checkpointAction(q)}${
    total ? ` · the page says "${total}"` : ""
  }`;
}

/**
 * The notice after `vimma_show` switched a window to the agent workspace (mcp-drive D3, D6):
 * `ctrl+^` returns, because the switch is an ordinary one. `otherWindow`: the tab is in a window
 * other than the one where the user answered, which switched instead. `switched: false`: the
 * window was on the agent workspace already, so the show only selected the tab and `ctrl+^`
 * would not go back to where the user was.
 */
export function shownNotice(
  q: Asked,
  { otherWindow, switched = true }: { otherWindow: boolean; switched?: boolean },
): string {
  const whose = `the tab of ${askerText(q)}`;
  if (!switched) return otherWindow ? `showing ${whose} in the other window` : `showing ${whose}`;
  return otherWindow
    ? `showing ${whose}, shown in the other window · ctrl+^ there goes back`
    : `showing ${whose} · ctrl+^ goes back`;
}

/**
 * The notice after a denial: the user's no (`user`), `x` (`mute`) or no answer (`timeout`).
 */
export function deniedNotice(q: Asked, why: "user" | "mute" | "timeout"): string {
  if (why === "timeout") return "agent request timed out (denied)";
  const who = askerText(q);
  if (q.tool === FULL_CONTROL) return `denied ${who} full control`;
  const w = q.what ?? {};
  // mcp-checkpoints Behaviour 5: a no stops that step only, and `x` is a plain no there.
  if (w.pay) return `stopped a payment on ${paySite(w.pay)} by ${who}`;
  if (w.submit) return `stopped a form to ${clean(w.submit.host)} by ${who}`;
  // recorded-apis behaviour 42: the `n` wrote `shared_sign_in = false`.
  if (isSignInAsk(q)) return sharedSignInNotice(w.service, w.site, false);
  if (q.tool === API_CALL && w.write && Array.isArray(w.batch)) {
    return `stopped ${w.batch.length} requests to ${clean(w.host)} by ${who}`;
  }
  if (q.tool === API_CALL && w.write) return `stopped a request to ${clean(w.host)} by ${who}`;
  if (isProposal(q)) return `stopped a proposal of "${clean(w.name)}" by ${who}`;
  if (q.tool === SAVE_TOOL) return `stopped a save of "${cutTitle(w.name)}" by ${who}`;
  if (isRecordAsk(q)) return `stopped a recording of ${clean(w.site)} by ${who}`;
  const muted = why === "mute" ? "; muted until it reconnects" : "";
  return `denied ${q.tool} to ${who}${muted}`;
}

/**
 * Where a payment goes, as a notice says it (docs/specs/mcp-checkpoints.md Behaviour 3): the
 * host of the frame whose control pays, and the tab's after it when that is another site, as
 * in a payment provider's hosted frame.
 */
const paySite = (pay: PayWhat) =>
  `${clean(pay.site)}${clean(pay.top) ? ` (in ${clean(pay.top)})` : ""}`;

/**
 * The notice after a checkpoint's yes (docs/specs/mcp-checkpoints.md Behaviour 6): what the user
 * allowed, where the form goes or where the payment is made. It shows at the answer, before the
 * step runs, so it says what was allowed, not what happened. `here`: the answer was `a`, which
 * allows that button on that site for its next sends in the grant (mcp-consequence Behaviour 4,
 * mcp-form-count FC1).
 * `choice`: `t` or `k` on a proposal (docs/specs/agent-apis.md behaviour 30), or `r` on a recorded
 * one (recorded-apis behaviour 68).
 */
export function checkpointNotice(
  q: Asked,
  here: boolean = false,
  choice: "try" | "keep" | "reads" = "keep",
): string {
  const w = q.what ?? {};
  // recorded-apis behaviour 42: the `y` wrote `shared_sign_in = true`.
  if (isSignInAsk(q)) return sharedSignInNotice(w.service, w.site, true);
  if (w.pay) return `allowed payment on ${paySite(w.pay)}`;
  if (here && w.here)
    return `allowed "${cutTitle(w.text)}" on ${clean(w.here.site)} for ${FORM_ALLOWANCE_SENDS} sends in this grant`;
  if (q.tool === API_CALL && w.write && Array.isArray(w.batch)) {
    return `allowed sending the ${w.batch.length} requests to ${clean(w.host)}, one a second`;
  }
  if (q.tool === API_CALL && w.write) {
    return `allowed sending the request to ${clean(w.method)} ${clean(w.host)}`;
  }
  // recorded-apis decision 70: `k` on a kept service's widening keeps it, as on a first proposal.
  if (q.tool === API_PROPOSE && w.widen === true && !(choice === "keep" && offersKeep(q))) {
    return `allowed widening "${clean(w.name)}" for ${askerText(q)} (:api keep ${clean(w.name)} writes it to its file)`;
  }
  if (q.tool === API_PROPOSE && choice === "reads") {
    const n = recordedIds(w).searches.length;
    return (
      `allowed keeping "${clean(w.name)}" in apis/, ` +
      `${n === 1 ? "the search sent by POST as a read" : `the ${count(n)} searches sent by POST as reads`}`
    );
  }
  if (q.tool === API_PROPOSE) {
    return choice === "try"
      ? `allowed trying "${clean(w.name)}", read-only, for ${askerText(q)} (:api keep ${clean(w.name)} keeps it)`
      : `allowed keeping "${clean(w.name)}" in apis/`;
  }
  if (q.tool === SAVE_TOOL) return `allowed saving "${cutTitle(w.name)}" to ${clean(w.dir)}`;
  if (isRecordAsk(q))
    return `allowed recording ${clean(w.site)} as ${JSON.stringify(clean(w.name))}`;
  // docs/specs/agent-typed-sends.md Y2.
  if (w.typed && typeof w.typed === "object") {
    return `allowed "${cutTitle(pageText(w.typed.text))}" on ${clean(w.typed.site)} to send what was typed`;
  }
  const to = clean(w.submit?.host) || displayUrl(clean(w.submit?.action));
  return `allowed sending the form to ${to}`;
}

/** What each tool asks for, in the desktop notification (no URL, no title). */
const ASKS = Object.freeze({
  vimma_tabs: "list its tabs",
  vimma_read_page: "read a page",
  vimma_open: "open a page",
  vimma_close_tab: "close a tab",
  vimma_keys: "move around a page",
  [SHOW_TOOL]: "show you a page",
  [BOOKMARKLET_TOOL]: "run one of your bookmarklets",
  vimma_elements: "list a page's buttons and fields",
  vimma_activate: "click on a page",
  vimma_hover: "hover over an element of a page",
  [PRESS_TOOL]: "press a key on a page",
  vimma_fill: "fill in a form",
  vimma_screenshot: "take a screenshot of a page",
  vimma_console: "read a page's errors and failed requests",
  vimma_wait: "wait for something on a page",
  vimma_inspect: "read an element of a page",
  [PLAN_TOOL]: "plan a task's sites",
  vimma_api_find: "look up a service's API",
  vimma_api_call: "call a service's API",
  // A proposal's own question has its own words (askedText); this one reads its description first
  // (docs/specs/agent-apis.md decision 31).
  [API_PROPOSE]: "read an API's description",
  [DOWNLOAD_TOOL]: "download a file",
  [SAVE_TOOL]: "save a file",
  // The start's own question has its own words (askedText); this one is M1's before a refusal.
  [API_RECORD]: "ask about a recording",
});

/**
 * What a question asks, as the desktop notification says it after its "who": `asks to pay`,
 * never a URL, host or title (decision 15; mcp-checkpoints Behaviour 7).
 */
export function askedText(q: Pick<Asked, "tool" | "what">): string {
  if (q.tool === FULL_CONTROL) return "asks for full control of Vimma (every workspace)";
  if (q.what?.pay) return "asks to pay";
  if (q.what?.submit) return "asks to send a form";
  if (isSignInAsk(q)) return "asks to use the agent workspace's sign-in for a service";
  if (isRecordAsk(q)) return "asks to record a site's API";
  if (q.tool === API_CALL && q.what?.write) return "asks to send a request to a service's API";
  if (isProposal(q)) {
    // Stryker disable next-line OptionalChaining: isProposal read q.what.proposal, so q.what is an object
    return q.what?.widen === true
      ? "asks to try more of a service's API"
      : "asks to try or keep a service's API";
  }
  if (q.tool === SAVE_TOOL) {
    return typeof q.what?.service === "string"
      ? "asks to save an API reply"
      : typeof q.what?.screenshotOf === "string"
        ? "asks to save a screenshot"
        : "asks to save a file";
  }
  const asks = ASKS as Record<string, string>;
  const what = Object.hasOwn(asks, q.tool) ? asks[q.tool] : "use a tool";
  return `asks to use Vimma's agent workspace (${what})`;
}

/**
 * The desktop notification's text (decision 15): who and what kind of request, never a URL or
 * title, since notifications show on lock screens and in screen shares. A conversation is named
 * by its program alone, without its title (agent-chat-v2 V5); an MCP client's name stays whole.
 */
export function agentAlertText(q: Asked): string {
  const who = askerParts(q, true)
    .map((p) => p.text)
    .join(
      // Stryker disable next-line StringLiteral: askerParts gives a slot one part
      "",
    );
  return `${who} ${askedText(q)}`;
}

/** An `m` answer's count when its row does not say one (agent-apis decision 37). */
const MORE_COUNT = 10;
/** The counts an `m` row may name: a published service's and a recorded one's. */
const MORE_COUNTS = Object.freeze(["10", "50"]);

/** What `:mcp log` says of each outcome (mcp-drive D14). */
const OUTCOMES = Object.freeze({
  yes: "allowed",
  grant: "ran under a grant",
  user: "denied",
  timeout: "no answer (denied)",
  busy: "denied (busy)",
  muted: "denied (muted)",
  ignored: "denied (muted until it reconnects)",
  cancelled: "cancelled",
  "in-use": "denied (the user was using the tab)",
  changed: "denied (the tab changed)",
  followed: "followed a link",
  "checkpoint-yes": "allowed (checkpoint)",
  "checkpoint-no": "denied (checkpoint)",
  "checkpoint-here": "allowed (checkpoint, for the grant)",
  more: `allowed, and ${MORE_COUNT} more of its operation`,
  added: "added to apis/",
  tried: "tried, not kept",
  failed: "failed",
  // docs/specs/agent-one-question.md behaviours 5 and 7.
  payment: "refused (a payment, handed to you)",
  secret: "refused (a form only you can send, handed to you)",
  handed: "refused (the tab is handed to you)",
  // docs/specs/agent-one-question.md decision 7: a service's write has no tab to hand over.
  "paid-write": "refused (a payment, left to you)",
  // docs/specs/agent-one-question.md behaviours 16 and 18.
  "not-yours": "refused (not a tab the agent opened)",
  "tab-cap": "refused (too many tabs open)",
  // docs/specs/agent-help.md behaviour 23.
  unasked: "ran without a grant (reads the build's guide)",
});

const OUTCOME_TEXT: Readonly<Record<string, string>> = OUTCOMES;

/** FSI…PDI: text an agent or a page chose, as its own bidi run (security.md M4). */
const isolate = (t: string) => (t ? `\u2068${t}\u2069` : "");

/**
 * One row of `:mcp log` (mcp-drive D14) in its three cells: the time; the client, the tool, the
 * tab's title and the keys or URL; and what came of it. Plain text.
 */
export function logCells(e: LogEntry): { time: string; text: string; outcome: string } {
  const d = new Date(e.at);
  const time = [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  const title = cutTitle(e.title);
  const detail = truncate(clean(e.detail), 120, "end");
  const text = [
    isolate(clientName({ client: e.client })),
    clean(e.tool),
    title ? `"${isolate(title)}"` : "",
    isolate(detail),
  ]
    .filter(Boolean)
    .join(" ");
  const outcome =
    e.outcome === "stopped"
      ? `stopped (${clean(e.why) || "early"})`
      : e.outcome === "replied"
        ? `replied ${clean(e.why)}`
        : e.outcome === "allowance"
          ? // agent-apis behaviour 42: a write a standing allowance covered, with its number.
            `allowed (${clean(e.why)})`
          : e.outcome === "more" && MORE_COUNTS.includes(String(e.why))
            ? // The count of the allowance `m` made (moreLogWhy): 50 for a recorded write.
              `allowed, and ${e.why} more of its operation`
            : e.outcome === "changed" && e.tool === "vimma_api_call"
              ? // agent-apis behaviour 18: the service's entry or token changed, not a tab.
                "denied (its file or the token changed)"
              : (OUTCOME_TEXT[e.outcome] ?? clean(e.outcome));
  return { time, text, outcome };
}

/**
 * What `:mcp log` is filtered by (docs/specs/agent-apis.md behaviour 62, decision 54): `text`,
 * typed after `:mcp log`, or `service`, the name `:api log` and `l` give.
 */
export type LogFilter = { text: string } | { service: string };

/**
 * Whether row `e` is listed under `filter`: with `text`, when its service, its agent as the log
 * names it or its host contains the text, without regard to case; with `service`, when it is a
 * row of that service, by its whole name, so that `git` does not list `github`'s rows.
 */
export function logMatches(e: LogEntry, filter: LogFilter): boolean {
  if ("service" in filter) return e.service === filter.service;
  const text = filter.text.toLowerCase();
  return [e.service ?? "", clientName({ client: e.client }), e.host ?? ""].some((v) =>
    v.toLowerCase().includes(text),
  );
}

/**
 * The service and host of a call, for its row of `:mcp log` (behaviour 62), from what its
 * question showed: an API call's or find's `service` and `host`, a proposal's name and its
 * base's host, a page step's tab address.
 * @param w  the question's `what`
 */
export function logPlace(w: Readonly<Record<string, unknown>>): {
  service?: string;
  host?: string;
} {
  const service =
    typeof w.service === "string"
      ? w.service
      : w.proposal === true && typeof w.name === "string"
        ? w.name
        : "";
  let host = typeof w.host === "string" ? w.host : "";
  if (!host && typeof w.url === "string") {
    try {
      host = new URL(w.url).host;
    } catch {
      // Not an address: no host to filter by.
    }
  }
  return { ...(service ? { service } : {}), ...(host ? { host } : {}) };
}

/**
 * The status bar's agent state (decision 24), or null when there is nothing to show: no agent
 * connection and no question waiting.
 */
export function agentState({
  connections,
  waiting,
  grants,
  ranAt,
  now,
}: {
  connections: number;
  waiting: number;
  grants: readonly { until: number }[];
  ranAt: number | null;
  now: number;
}): { waiting: number; minutes: number | null; ran: boolean } | null {
  if (!connections && !waiting) return null;
  const first = grants.length ? Math.min(...grants.map((g) => g.until)) : null;
  return {
    waiting,
    minutes: first === null ? null : Math.max(1, Math.ceil((first - now) / 60_000)),
    ran: ranAt !== null && now - ranAt < RAN_MS,
  };
}

export type ControlCommand =
  | { kind: "status" }
  | { kind: "on"; minutes: number }
  | { kind: "off" }
  | { kind: "refuse"; text: string };

/**
 * `:control [on <minutes> | off]` (decision 29 D).
 */
export function parseControlCommand(text: string | undefined): ControlCommand {
  // Stryker disable next-line MethodExpression: a shortcut only: filter(Boolean) below drops the empty words at either end
  const trimmed = (text ?? "").trim();
  // Stryker disable next-line Regex: filter(Boolean) drops the empty words that splitting at each space leaves
  const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return { kind: "status" };
  if (words.length === 1 && words[0] === "off") return { kind: "off" };
  if (words[0] === "on" && words.length === 2 && /^[0-9]+$/.test(words[1]!)) {
    const minutes = Number(words[1]);
    if (minutes >= 1 && minutes <= CONTROL_MAX_MINUTES) return { kind: "on", minutes };
  }
  return {
    kind: "refuse",
    text: `:control takes on <minutes> (1 to ${CONTROL_MAX_MINUTES}) or off`,
  };
}

/**
 * `:control on <minutes>`'s question. While MCP is on, an agent with a shell can use full control
 * too, so the question says that it reaches past the agent workspace (mcp-drive D22).
 * @param agentWorkspace  the agent workspace's name while MCP is on, else null
 */
export function controlOnQuestion(minutes: number, agentWorkspace: string | null = null): string {
  if (agentWorkspace !== null) {
    return (
      `Turn on full control for ${minutes} min? It reaches every workspace and tab, not only ` +
      // FSI…PDI: the name is its own bidi run (security.md M4), as the question line's <bdi>.
      `"\u2068${workspaceName(agentWorkspace)}\u2069", and any AI agent with a shell on this machine can ` +
      "use it. y/N"
    );
  }
  return (
    "Turn on full control (vimma-ctl: keys in this window, every workspace) for " +
    `${minutes} min? y/N`
  );
}

/**
 * Full control's state, for `:control`, `:mcp` and about:vimma.
 * @param s  `until` in ms, or null
 */
export function controlStatus({
  enabled,
  until,
  now,
}: {
  enabled: boolean;
  until: number | null;
  now: number;
}): string {
  if (!enabled) return "full control off (:control on <minutes>)";
  if (until === null) return "full control on (vimma.control.enabled, no time limit)";
  return `full control on, ${Math.max(1, Math.ceil((until - now) / 60_000))}m left`;
}

/**
 * `:control on`'s end time, read back (security.md S13): the pref holds ms since the epoch as
 * a string of digits. Anything else, a time that has passed, or one further ahead than the
 * longest `:control on` (a clock moved back, a hand edit) turns control off: it fails closed.
 * No pref at all is control set without an end (about:config).
 * @param raw  the pref, or undefined when it is not set
 * @param now  ms
 */
export function controlEnd(
  raw: string | undefined,
  now: number,
): { kind: "none" } | { kind: "off" } | { kind: "until"; until: number } {
  if (raw === undefined) return { kind: "none" };
  if (!/^[1-9][0-9]{0,15}$/.test(raw)) return { kind: "off" };
  const until = Number(raw);
  if (!Number.isSafeInteger(until) || until <= now) return { kind: "off" };
  if (until - now > (CONTROL_MAX_MINUTES + 1) * 60_000) return { kind: "off" };
  return { kind: "until", until };
}
