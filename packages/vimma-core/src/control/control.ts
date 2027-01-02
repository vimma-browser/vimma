/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Control protocol, versions 1 and 2: validator for every message and the discovery file
 * (docs/specs/m0-control-protocol-and-vimma-ctl.md, fixtures in tests/contract/control/v1/;
 * protocol 2's roles and agent commands: docs/specs/vimma-mcp.md, decisions 2 and 4, fixtures in
 * tests/contract/control/v2/). Pure: the browser-side server and the tests share it.
 */

import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "../agent/agent.ts";
import {
  AGENT_FILL,
  AGENT_MATCH,
  AGENT_SCREENSHOT,
  ELEMENT_KINDS,
  hasInvisible,
  MATCH_KINDS,
  MATCH_REGION,
  isAgentLabel,
  CONSOLE_LIMIT_MAX,
  isConsoleLevel,
  isPressKey,
  PRESS_KEYS,
} from "../agent/agent-act.ts";
import { isCtlVersion } from "./ctl-version.ts";
import { saveAsProblem, saveNameProblem, screenshotSaveAsProblem } from "../agent/agent-save.ts";
import { LOAD_ERRORS } from "../agent/load-errors.ts";
import { AGENT_WAIT_FOR, CHANGE_FIELDS, CHANGE_GONE, WAIT_FOUND } from "../agent/agent-wait.ts";
import { siteNotesText } from "../agent/agent-site-notes.ts";
import { INSPECT_LEFT_MAX, INSPECT_SECRETS, parseInspectBox } from "../agent/agent-inspect.ts";
import { MAX_PLAN_HOST, MAX_PLAN_SITES, MAX_PLAN_TASK } from "../agent/agent-plan.ts";
import { DEFAULT_HINT_CHARS } from "../page/hints.ts";
import { MAX_PROPOSED_IDS, MIN_PROPOSED_IDS, RECORDED_ID } from "../api/recorded-description.ts";
import { parseKey } from "../keys/keys.ts";
import { MODES } from "../keys/modes.ts";
import type { AgentMatch, ConsoleLevel, PressKey } from "../agent/agent-act.ts";
import { STEPS } from "../system/setup-steps.ts";
import { LESSONS } from "../system/tutor.ts";

/** Protocol 1: what a hello without a role speaks (the `full` role). */
export const CONTROL_PROTOCOL = 1;
/** Protocol 2 adds the hello's `role` and the agent commands (vimma-mcp decision 2). */
export const LATEST_PROTOCOL = 2;
export const PROTOCOLS = Object.freeze([1, 2]);
/** `agent`: only the agent commands, confined and confirmed. `full`: v1's commands. */
export const ROLES = Object.freeze(["agent", "full"]);
/** Longest accepted line in bytes (UTF-8), excluding the newline (spec m0-control-server). */
export const MAX_LINE_LENGTH = 1024 * 1024;
export const CONTROL_COMMANDS = Object.freeze(["send-keys", "state", "open", "reload-theme"]);
export const RESERVED_COMMANDS = Object.freeze(["list-tabs", "screenshot", "reload-config"]);
/**
 * The agent role's commands (protocol 2; vimma-mcp decision 4). No other role runs them.
 * `agent-cancel` withdraws one of the connection's waiting questions (decision 17, MCP's
 * `notifications/cancelled`). `agent-keys` runs Vimma's own page keys in an agent tab, and
 * `agent-show` brings the agent workspace to the front with one agent tab selected
 * (docs/specs/mcp-drive.md D2, D8, D19), or under a grant marks the tab for the user
 * (docs/specs/agent-one-question.md behaviour 8). `agent-elements` lists an agent tab's buttons, fields
 * and links with hint labels (docs/specs/mcp-forms.md F2), `agent-activate` clicks one by its
 * label (F8), `agent-fill` fills fields by their labels (F12), `agent-screenshot` returns an
 * image of an agent tab's viewport (F18), and `agent-console` its script errors and failed
 * requests (F22). `agent-bookmarklet` runs one of the user's bookmarklets, named by its title,
 * in an agent tab (docs/specs/bookmarklets.md B12). `agent-hover` hovers one element by its label,
 * or releases the connection's hover (docs/specs/hover.md decision 9). `agent-wait` waits until a
 * text is on an agent tab's page or an element there matches a query, for at most 30 s
 * (docs/specs/agent-browser-parity.md behaviour 10). `agent-inspect` reads fixed facts about one
 * element by its label (agent-browser-parity P22). `agent-press` sends one key of a fixed set to
 * one element by its label (agent-browser-parity P16). `agent-plan` asks the user once for a task
 * and the sites it will use (agent-browser-parity P23). `agent-api-find` lists the
 * services of `apis/`, searches one's operations or gives one's signature, and
 * `agent-api-call` sends one operation's request (docs/specs/agent-apis.md behaviours 9 to 11),
 * and `agent-api-propose` asks the user to add a service to `apis/` (behaviour 22).
 * `agent-api-record` asks the user to record a site's requests, or stops the recording the
 * same connection asked for (docs/specs/recorded-apis.md behaviours 46 to 52).
 * `agent-save` writes one
 * file of the agent's content to the agent download folder after a question
 * (docs/specs/agent-export.md behaviour 6); the browser runs it for Vimma's own agent only.
 * `agent-help` answers from the build's own guide, asking nothing (docs/specs/agent-help.md
 * behaviours 15 and 22).
 */
export const AGENT_COMMANDS = Object.freeze([
  "agent-hello",
  "agent-tabs",
  "agent-read",
  "agent-open",
  "agent-close",
  "agent-ping",
  "agent-cancel",
  "agent-keys",
  "agent-show",
  "agent-elements",
  "agent-activate",
  "agent-fill",
  "agent-screenshot",
  "agent-console",
  "agent-bookmarklet",
  "agent-hover",
  "agent-wait",
  "agent-inspect",
  "agent-plan",
  "agent-press",
  "agent-api-find",
  "agent-api-call",
  "agent-api-propose",
  "agent-api-record",
  "agent-save",
  "agent-help",
]);
/**
 * Why a recording ended, as `agent-api-record`'s stop gives it (docs/specs/recorded-apis.md
 * behaviours 4, 51 and 52): the recorder's stop reasons, words only.
 */
export const RECORD_STOPS = Object.freeze([
  "agent",
  "command",
  "task-ended",
  "agent-gone",
  "tab-closed",
  "workspace-closed",
  "quit",
  "mcp-off",
  "time",
  "requests",
]);
/** The longest bookmark title `agent-bookmarklet` takes, in code points (bookmarklets B12). */
export const MAX_BOOKMARKLET_NAME = 1024;
/** Why `agent-activate`'s wait after the click stopped early (mcp-forms F27). */
export const ACTIVATE_STOPS = Object.freeze(["in-use"]);
/** The page dialogs `agent-activate` reports (mcp-forms F11). */
export const DIALOG_TYPES = Object.freeze(["alert", "confirm", "prompt"]);
/**
 * A widget's state that the step's frame may say changed in place (#2618): an item selected or
 * made current, checked, expanded or collapsed, pressed, a value, and the focus or the active
 * item, on the element the step went to, its widget or the focused element.
 */
export const STATE_CHANGES = Object.freeze([
  "selected",
  "checked",
  "expanded",
  "pressed",
  "value",
  "focus",
]);
/** The state changes whose newly selected, checked or pressed elements `on` names (#2618). */
export const TURNED_ON = Object.freeze(["selected", "checked", "pressed"]);
/** At most this many labels in `on` (#2618). */
export const MAX_TURNED_ON = 5;
/**
 * What the clicked element's frame may say changed in place (#510): the clicked element, the
 * other listed elements, the page's text, a dialog of the page, then a widget's state (#2618).
 */
export const FRAME_CHANGES = Object.freeze([
  "element",
  "elements",
  "text",
  "dialog",
  ...STATE_CHANGES,
]);
/**
 * What a click that loaded no page changed in place: FRAME_CHANGES, then the tab's title and its
 * address, which only the parent compares (#1791). Words only, never the page's text.
 */
export const ACTIVATE_CHANGES = Object.freeze([...FRAME_CHANGES, "title", "url"]);
/**
 * Why an open, a click or a fill asked with `elements` returns no element list (issue #584):
 * the page was still loading, it changed while it was listed, it could not be listed (not an
 * http or https page, or it did not answer), or it did not load: Firefox showed its error page,
 * named in `loadError` (issue #643). Words only, never the page's text.
 */
export const STEP_UNLISTED = Object.freeze(["loading", "changed", "failed", "error"]);
/**
 * Why an open, a click or a fill asked with `read` returns no overview (lean-page-reading
 * Design 13): as STEP_UNLISTED, and `denied` when the read's own question was answered no or
 * not at all; the step itself ran. Words only, never the page's text.
 */
export const STEP_UNREAD = Object.freeze(["loading", "changed", "failed", "error", "denied"]);
/**
 * Why an agent request was `denied` (vimma-mcp decision 4). `in-use`: the user is typing in that
 * tab, or a key sequence or hint mode is under way there (mcp-drive D13). `muted`: three noes in
 * a row, for a minute; `ignored`: the user's `x`, until the agent reconnects (issue #1786), sent
 * only to a vimma-ctl at least as new as Vimma (an older one is told `muted`).
 */
export const DENY_REASONS = Object.freeze([
  "user",
  "timeout",
  "busy",
  "muted",
  "changed",
  "cancelled",
  "in-use",
  "ignored",
]);
/**
 * The longest `retryAfter` of a `busy` denial, in ms: every per-connection rate is a sliding
 * window of a minute, so its next slot is free within one (issue #592).
 */
export const MAX_RETRY_AFTER = 60_000;
/** Why `agent-keys` stopped before its last step (mcp-drive D13, D15, D18). */
export const KEYS_STOPS = Object.freeze(["changed", "in-use", "timeout", "denied", "payment"]);
/** `agent-keys`'s keys, in code points (mcp-drive D15). */
export const MAX_AGENT_KEYS = 512;
export const ERROR_CODES = Object.freeze([
  "bad-request",
  "unauthorized",
  "unsupported-protocol",
  "unknown-command",
  "invalid-args",
  "not-implemented",
  "failed",
  "internal",
  "busy",
  "role-off",
  "denied",
]);

const MAX_ID = 2 ** 53 - 1;
const MAX_CHORDS = 256;
const MAX_URL = 65536;
/**
 * An address an agent writes itself is held to the length a link on a page gets in its element
 * list (vimma-mcp decision 48): no shop or search address comes near it, and a longer link the
 * page offers is still followed by its label.
 */
export const MAX_AGENT_URL = 2048;
const URL_SCHEMES = ["http", "https", "file", "about"];
/** `agent-read`'s most text, whatever `[mcp] max_read_chars` says (vimma-mcp decision 26). */
export const MAX_READ_CHARS = 500000;
const TAB_ID = /^[1-9][0-9]{0,15}$/;
/**
 * Whether code point `cp` may not appear in a label shown in the question (a client's name):
 * control characters (C0, DEL, C1); every bidirectional control (Unicode's Bidi_Control: the
 * Arabic letter mark, LRM and RLM, embeddings, overrides and isolates), which could make it
 * read as something else; the deprecated format characters U+206A to U+206F, which change how
 * the text around them is shaped; and the line and paragraph separators, which break the line
 * and end a bidi paragraph (security.md S11).
 */
const unprintable = (cp: number) =>
  cp <= 0x1f ||
  (cp >= 0x7f && cp <= 0x9f) ||
  cp === 0x061c ||
  cp === 0x200e ||
  cp === 0x200f ||
  (cp >= 0x2028 && cp <= 0x202e) ||
  (cp >= 0x2066 && cp <= 0x206f);
const KINDS = ["hello", "challenge", "auth", "welcome", "request", "response", "discovery"];
/** Prefix of the challenge's HMAC message, so the proof is good for nothing else. */
export const CHALLENGE_CONTEXT = "vimma-server\0";
/**
 * A one-time ticket's id is HMAC-SHA256(key: the ticket, message: TICKET_CONTEXT), in lowercase
 * hex (docs/specs/builtin-agent-cli.md C3). The hello names the ticket by its id, so the server
 * knows which ticket to prove it knows before the client sends the ticket itself.
 */
export const TICKET_CONTEXT = "vimma-ticket\0";

export type MessageKind =
  "hello" | "challenge" | "auth" | "welcome" | "request" | "response" | "discovery";
export type ValidateOptions = { kind?: MessageKind; command?: string };
export type Validation = { valid: boolean; errors: string[] };
export type Obj = Record<string, unknown>;

const isObject = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isToken = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);

function noExtraFields(
  obj: Obj,
  allowed: readonly string[],
  errors: string[],
  prefix: string = "",
) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) errors.push(`unknown field "${prefix}${key}"`);
  }
}

function checkProtocol(m: Obj, errors: string[]) {
  if (!isInt(m.protocol, 1, MAX_ID)) errors.push("protocol must be an integer >= 1");
}

/** From protocol 2 a hello and a welcome name the connection's role. */
const hasRoles = (m: Obj) => isInt(m.protocol, 2, MAX_ID);

function checkRole(m: Obj, errors: string[]) {
  if (!(ROLES as readonly unknown[]).includes(m.role))
    errors.push('role must be "agent" or "full"');
}

/**
 * The handshake (spec m0-control-protocol-and-vimma-ctl): hello {nonce} → challenge {proof} →
 * auth {token} → welcome. The token is sent only after the server proved it knows it.
 */
function checkHello(m: Obj, errors: string[]) {
  const roles = hasRoles(m);
  noExtraFields(
    m,
    roles ? ["type", "protocol", "nonce", "role", "ticket"] : ["type", "protocol", "nonce"],
    errors,
  );
  checkProtocol(m, errors);
  if (roles) checkRole(m, errors);
  if (!isToken(m.nonce)) errors.push("nonce must be 64 lowercase hex characters");
  // An agent CLI's connection (docs/specs/builtin-agent-cli.md C3): its ticket's id.
  if (roles && "ticket" in m) {
    if (!isToken(m.ticket)) errors.push("ticket must be 64 lowercase hex characters");
    if (m.role === "full") errors.push('a ticket is for the "agent" role only');
  }
}

/** proof = HMAC-SHA256(key: the token, message: CHALLENGE_CONTEXT + the hello's nonce), ASCII. */
function checkChallenge(m: Obj, errors: string[]) {
  checkProtocol(m, errors);
  if (!isToken(m.proof)) errors.push("proof must be 64 lowercase hex characters");
}

function checkAuth(m: Obj, errors: string[]) {
  noExtraFields(m, ["type", "token", "code", "ticket"], errors);
  // A ticket stands in for the token, never beside it, and no full-control code goes with it.
  if ("ticket" in m) {
    if (!isToken(m.ticket)) errors.push("ticket must be 64 lowercase hex characters");
    if ("token" in m) errors.push("an auth carries a token or a ticket, not both");
    if ("code" in m) errors.push("a ticket's auth carries no code");
    return;
  }
  if (!isToken(m.token)) errors.push("token must be 64 lowercase hex characters");
  // The code a full client printed, shown in Vimma's question (docs/specs/vimma-mcp.md 29 C).
  if ("code" in m && (typeof m.code !== "string" || !AUTH_CODE.test(m.code))) {
    errors.push("code must be 4 characters of 2-9 and A-Z without I and O");
  }
}

/** auth's optional code (docs/specs/vimma-mcp.md decision 29 C; security.md S13). */
export const AUTH_CODE = /^[2-9A-HJ-NP-Z]{4}$/;

function checkWelcome(m: Obj, errors: string[]) {
  checkProtocol(m, errors);
  if (typeof m.app !== "string") errors.push("app must be a string");
  if (typeof m.version !== "string") errors.push("version must be a string");
  if (hasRoles(m)) checkRole(m, errors);
}

function checkDiscovery(m: Obj, errors: string[]) {
  checkProtocol(m, errors);
  if (!isInt(m.port, 1, 65535)) errors.push("port must be an integer from 1 to 65535");
  if (!isToken(m.token)) errors.push("token must be 64 lowercase hex characters");
  if (!isInt(m.pid, 1, MAX_ID)) errors.push("pid must be an integer >= 1");
  if (hasRoles(m) || "roles" in m) {
    const { roles } = m;
    const ok =
      Array.isArray(roles) &&
      roles.length >= 1 &&
      roles.every((r) => ROLES.includes(r)) &&
      new Set(roles).size === roles.length;
    if (!ok) errors.push('roles must be a list of "agent" and "full", each once');
  }
  // Vimma's version, so `vimma-ctl mcp` can tell before it connects that it is older
  // (docs/specs/ship-vimma-ctl.md, behaviour 5).
  if ("version" in m && !isCtlVersion(m.version)) {
    errors.push("version must be a Vimma version (X.Y.Z)");
  }
  // A new full connection asks the user first (MCP on, or an agent CLI's ticket live), so
  // vimma-ctl sends its code and waits for the answer (docs/specs/vimma-mcp.md decision 29).
  if ("fullAsks" in m && typeof m.fullAsks !== "boolean") {
    errors.push("fullAsks must be a boolean");
  }
}

function checkSendKeysArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["keys"], errors, "args.");
  if (typeof args.keys !== "string") {
    errors.push("keys must be a string");
    return;
  }
  // Stryker disable next-line Regex: chords are split on one space or a run of them alike, since empty pieces are filtered out
  const chords = args.keys.split(/\s+/).filter(Boolean);
  if (chords.length < 1 || chords.length > MAX_CHORDS) {
    errors.push(`keys must contain 1 to ${MAX_CHORDS} chords`);
    return;
  }
  for (const chord of chords) {
    try {
      parseKey(chord);
    } catch {
      errors.push(`keys: "${chord}" is not a chord`);
    }
  }
}

function checkOpenArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["url", "where"], errors, "args.");
  const { url } = args;
  if (typeof url !== "string") errors.push("url must be a string");
  else if (url.length > MAX_URL) errors.push(`url must be at most ${MAX_URL} characters`);
  else if ([...url].some((c) => c <= " " || c === "\u007f")) {
    errors.push("url must not contain control characters or spaces");
  } else {
    const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)?.[1];
    if (!scheme) errors.push("url must be an absolute URL");
    else if (!URL_SCHEMES.includes(scheme.toLowerCase())) {
      errors.push("url scheme must be http, https, file or about");
    }
  }
  if ("where" in args && args.where !== "tab" && args.where !== "current") {
    errors.push('where must be "tab" or "current"');
  }
}

/** A label of 1 to `max` printable characters (code points). */
const isLabel = (v: unknown, max: number) =>
  typeof v === "string" &&
  v.length > 0 &&
  [...v].length <= max &&
  ![...v].some((c) => unprintable(c.codePointAt(0)!));

function checkTabArg(args: Obj, errors: string[]) {
  if (typeof args.tab !== "string" || !TAB_ID.test(args.tab)) {
    errors.push("tab must be a tab id (digits)");
  }
}

function checkAgentHelloArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["client", "via", "ctl", "session"], errors, "args.");
  const { client } = args;
  if (!isObject(client)) errors.push("client must be an object");
  else {
    noExtraFields(client, ["name", "version"], errors, "args.client.");
    if (!isLabel(client.name, 64)) errors.push("client.name must be 1 to 64 printable characters");
    if ("version" in client && !isLabel(client.version, 64)) {
      errors.push("client.version must be 1 to 64 printable characters");
    }
  }
  if ("via" in args && !isLabel(args.via, 32))
    errors.push("via must be 1 to 32 printable characters");
  // vimma-ctl's own version (docs/specs/ship-vimma-ctl.md, behaviour 4); a client from before
  // it sends none.
  if ("ctl" in args && !isCtlVersion(args.ctl)) errors.push("ctl must be a Vimma version (X.Y.Z)");
  // The id of one `vimma-ctl mcp` process, random per process, so that a reconnect keeps its
  // grant (docs/specs/mcp-session-grants.md S4); at least 128 bits, so it cannot be guessed.
  if ("session" in args && !(typeof args.session === "string" && SESSION_ID.test(args.session))) {
    errors.push("session must be 32 to 128 lowercase hex characters");
  }
}

const SESSION_ID = /^[0-9a-f]{32,128}$/;

function checkAgentReadArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["tab", "format", "max_chars", ...READ_PART_ARGS], errors, "args.");
  checkTabArg(args, errors);
  if ("format" in args && args.format !== "markdown" && args.format !== "text") {
    errors.push('format must be "markdown" or "text"');
  }
  if ("max_chars" in args && !isInt(args.max_chars, 1, MAX_READ_CHARS)) {
    errors.push(`max_chars must be an integer from 1 to ${MAX_READ_CHARS}`);
  }
  checkReadPartArgs(args, errors);
}

/** The optional parts of a read (lean-page-reading Design 9), on top of protocol 2's fields. */
const READ_PART_ARGS = ["overview", "section", "find", "offset", "links"];

/** The highest section number: the outline holds at most 50 entries (page-parts.ts). */
const MAX_READ_SECTION = 50;

/**
 * A read's part (lean-page-reading Design 2, 5, 6, 7 and 10): one of the overview, a section,
 * a find or a range; `links` only on a part that can keep URLs, since the overview writes none
 * and the whole text has them already; `format` picks the extraction a part cuts, so it does
 * not come with the overview, which is the read without a format. `find` is held to an element
 * list's `query` (MAX_LIST_QUERY), as it matches words the same way.
 */
function checkReadPartArgs(args: Obj, errors: string[]) {
  const { section, find } = args;
  if ("overview" in args && typeof args.overview !== "boolean") {
    errors.push("overview must be a boolean");
  }
  if (
    "section" in args &&
    !(typeof section === "string" && /^[1-9][0-9]?$/.test(section) && +section <= MAX_READ_SECTION)
  ) {
    errors.push(`section must be a section number from 1 to ${MAX_READ_SECTION}`);
  }
  if (
    "find" in args &&
    !(
      typeof find === "string" &&
      find.trim() !== "" &&
      [...find].length <= MAX_LIST_QUERY &&
      !FILL_CONTROL.test(find) &&
      !find.includes("\n") &&
      !hasInvisible(find)
    )
  ) {
    errors.push(`find must be 1 to ${MAX_LIST_QUERY} characters of one line`);
  }
  if ("offset" in args && !isInt(args.offset, 0, MAX_READ_CHARS)) {
    errors.push(`offset must be an integer from 0 to ${MAX_READ_CHARS}`);
  }
  if ("links" in args && typeof args.links !== "boolean") errors.push("links must be a boolean");
  const parts = ["section", "find", "offset"].filter((k) => k in args);
  if (args.overview === true) parts.push("overview");
  if (parts.length > 1) errors.push("only one of overview, section, find and offset");
  if ("links" in args && !parts.some((k) => k !== "overview")) {
    errors.push("links comes only with section, find or offset");
  }
  if (args.overview === true && "format" in args) {
    errors.push("format does not come with overview");
  }
}

/**
 * An agent loads only http and https (vimma-mcp decision 4): no local files, privileged pages
 * or script URLs through the browser.
 */
function checkAgentOpenArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["url", "tab", "new_tab", ...STEP_LIST_ARGS, "read"], errors, "args.");
  checkElementsFlag(args, errors);
  checkReadFlag(args, errors);
  // agent-main-tab behaviour 2: a second tab beside the main one, asked for outright.
  if ("new_tab" in args && typeof args.new_tab !== "boolean") {
    errors.push("new_tab must be a boolean");
  }
  if ("tab" in args && args.new_tab === true) {
    errors.push("tab and new_tab do not come together: tab loads into that tab, new_tab opens one");
  }
  const { url } = args;
  if (typeof url !== "string") errors.push("url must be a string");
  else if (url.length > MAX_AGENT_URL) {
    errors.push(
      `url must be at most ${MAX_AGENT_URL} characters; follow a longer link by its label on the page`,
    );
  } else if ([...url].some((c) => c <= " " || c === "\u007f")) {
    errors.push("url must not contain control characters or spaces");
  } else if (!/^https?:/i.test(url)) errors.push("url scheme must be http or https");
  if ("tab" in args) checkTabArg(args, errors);
}

/** A step's `elements` (issue #584): whether it returns the page's element list afterwards. */
function checkElementsFlag(args: Obj, errors: string[]) {
  if ("elements" in args && typeof args.elements !== "boolean") {
    errors.push("elements must be a boolean");
  }
  if (("query" in args || "kinds" in args) && args.elements !== true) {
    errors.push("query and kinds come only with elements: true");
  }
  if ("hrefs" in args && args.elements !== true) {
    errors.push("hrefs comes only with elements: true");
  }
  checkListFilters(args, errors);
}

/**
 * A page-changing step's `read` (lean-page-reading Design 13): whether it returns the overview
 * of the page it leaves the tab on, read under the read's own question or grant. It needs no
 * list, and a list's own arguments still need theirs.
 */
function checkReadFlag(args: Obj, errors: string[]) {
  if ("read" in args && typeof args.read !== "boolean") errors.push("read must be a boolean");
}

/** The arguments of a step that returns an element list (issue #584, agent-speed S4). */
const STEP_LIST_ARGS = ["elements", "query", "kinds", "hrefs"];

/** The longest `query` of an element list, in code points (builtin-agent B2). */
const MAX_LIST_QUERY = 200;

/**
 * An element list's filters (builtin-agent B2, agent-speed Behaviour 4): `query`, words of one
 * line, and `kinds`, distinct kinds of ELEMENT_KINDS; and `hrefs`, whether its links keep their
 * hrefs (lean-page-reading Design 12): agents ask for a list without them, and a list asked
 * without `hrefs` keeps them, as a script on the socket reads it.
 */
/**
 * Text of one line the agent writes for Vimma to match (an element list's `query`, a wait's
 * `text`): 1 to MAX_LIST_QUERY characters, not blank, with no control or invisible character, so
 * that what the user sees in the log is what is matched.
 */
/** A read's `levels` (agent-browser-parity behaviour 11): some of CONSOLE_LEVELS, each once. */
const isLevelList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length > 0 && v.every(isConsoleLevel) && new Set(v).size === v.length;

const isMatchText = (q: unknown): q is string =>
  typeof q === "string" &&
  q.trim() !== "" &&
  [...q].length <= MAX_LIST_QUERY &&
  !FILL_CONTROL.test(q) &&
  !q.includes("\n") &&
  !hasInvisible(q);

function checkListFilters(args: Obj, errors: string[]) {
  const { query, kinds } = args;
  if ("hrefs" in args && typeof args.hrefs !== "boolean") errors.push("hrefs must be a boolean");
  if ("query" in args && !isMatchText(query)) {
    errors.push(`query must be 1 to ${MAX_LIST_QUERY} characters of one line`);
  }
  if (
    "kinds" in args &&
    !(
      Array.isArray(kinds) &&
      kinds.length > 0 &&
      new Set(kinds).size === kinds.length &&
      kinds.every((k) => ELEMENT_KINDS.includes(k))
    )
  ) {
    errors.push(`kinds must be distinct kinds of ${ELEMENT_KINDS.join(", ")}`);
  }
}

/** C0 but the tab, DEL and C1: the keys are one line, with tabs or spaces between keys. */
// eslint-disable-next-line no-control-regex -- the control characters are what it refuses
const KEYS_CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/;

/** `agent-help`'s bounds (docs/specs/agent-help.md behaviour 15): far above the documents'. */
const MAX_HELP_ABOUT = 200;
const MAX_HELP_SECTION = 10_000;
const MAX_HELP_OFFSET = 10_000_000;
/** The page a section's address is on (core guide-page's GUIDE_PAGE_URL). */
const HELP_PAGE = "about:vimma-guide";
/**
 * Any control or format character: `about` is a few words on one line, shown in `:mcp log`, where
 * a direction override or an invisible character would make the row read otherwise than it is.
 */
// eslint-disable-next-line no-control-regex -- the control characters are what it refuses
const HELP_CONTROL = /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u;

/**
 * `agent-help` takes words or a section's number, and an offset (docs/specs/agent-help.md
 * behaviour 15, decision 9): nothing that names an address, a path or a tab.
 */
function checkAgentHelpArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["about", "section", "offset"], errors, "args.");
  const hasAbout = "about" in args;
  if (hasAbout === "section" in args) errors.push("exactly one of about and section is required");
  if (hasAbout) {
    const about = args.about;
    if (typeof about !== "string" || ![...about].length || [...about].length > MAX_HELP_ABOUT) {
      errors.push(`about must be a string of 1 to ${MAX_HELP_ABOUT} characters`);
    } else if (HELP_CONTROL.test(about))
      errors.push("about must not hold control or format characters");
  }
  if ("section" in args && !isInt(args.section, 1, MAX_HELP_SECTION)) {
    errors.push(`section must be an integer from 1 to ${MAX_HELP_SECTION}`);
  }
  if ("offset" in args && !isInt(args.offset, 0, MAX_HELP_OFFSET)) {
    errors.push(`offset must be an integer from 0 to ${MAX_HELP_OFFSET}`);
  }
}

/**
 * `agent-keys` (mcp-drive D15): which keys run is the browser's parse (core agent-keys.ts);
 * this checks only their size and characters. A `label` of the connection's element list is
 * scrolled into view before them, and the keys may then be left out (agent-browser-parity P14).
 */
function checkAgentKeysArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["tab", "keys", "label"], errors, "args.");
  checkTabArg(args, errors);
  const { keys } = args;
  if ("label" in args && !isAgentLabel(args.label)) {
    errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
  }
  if (keys === undefined && "label" in args) return;
  if (typeof keys !== "string" || !keys || [...keys].length > MAX_AGENT_KEYS) {
    errors.push(`keys must be a string of 1 to ${MAX_AGENT_KEYS} characters`);
  } else if (KEYS_CONTROL.test(keys)) errors.push("keys must not contain control characters");
}

function checkAgentActivateArgs(args: Obj, errors: string[]) {
  noExtraFields(
    args,
    ["tab", "label", "match", ...STEP_LIST_ARGS, "read", "count"],
    errors,
    "args.",
  );
  checkTabArg(args, errors);
  checkElementsFlag(args, errors);
  checkReadFlag(args, errors);
  if (checkLabelOrMatch(args, "agent-activate", "args.", errors) && !isAgentLabel(args.label)) {
    errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
  }
  // agent-browser-parity P17: a double-click, and no other number of clicks.
  if ("count" in args && args.count !== 1 && args.count !== 2) {
    errors.push("count must be 1 or 2: pass 2 for a double-click, or leave it out");
  }
}

/**
 * `agent-press` (agent-browser-parity P16): a label from the connection's list, or a match
 * (docs/specs/agent-act-by-match.md delivery 3), and one key of
 * PRESS_KEYS, written as there: never text, a chord or a modifier; with the list and the read
 * after it as after a click.
 */
function checkAgentPressArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["tab", "label", "match", "key", ...STEP_LIST_ARGS, "read"], errors, "args.");
  checkTabArg(args, errors);
  checkElementsFlag(args, errors);
  checkReadFlag(args, errors);
  if (checkLabelOrMatch(args, "agent-press", "args.", errors) && !isAgentLabel(args.label)) {
    errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
  }
  if (!isPressKey(args.key)) errors.push(`key must be one of ${PRESS_KEYS.join(", ")}`);
}

/**
 * `agent-hover` (docs/specs/hover.md decision 9): a label from the connection's list or a match
 * (docs/specs/agent-act-by-match.md delivery 3), with the list after it as after a click, or
 * `release: true` alone; exactly one of the three.
 */
function checkAgentHoverArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["tab", "label", "match", "release", ...STEP_LIST_ARGS], errors, "args.");
  checkTabArg(args, errors);
  if ("release" in args && args.release !== true) {
    errors.push("release must be true when present");
    return;
  }
  const named = Number("label" in args) + Number("match" in args);
  if (named + Number(args.release === true) !== 1) {
    errors.push(HOVER_ONE);
    return;
  }
  if (args.release === true) {
    if (STEP_LIST_ARGS.some((k) => k in args)) {
      errors.push("a release takes no elements, query, kinds or hrefs");
    }
    return;
  }
  checkElementsFlag(args, errors);
  if (checkLabelOrMatch(args, "agent-hover", "args.", errors) && !isAgentLabel(args.label)) {
    errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
  }
}

const HOVER_ONE = "agent-hover takes a label, a match or release: true, one of them";

/**
 * A match's shape (docs/specs/agent-act-by-match.md behaviour 2): `query`, words of one line as a
 * list's query, and `kind`, one of MATCH_KINDS (decision 26); nothing else, so no selector,
 * position or index ever reaches the page.
 */
const MATCH_SHAPE =
  `match must be an object with query, 1 to ${AGENT_MATCH.query} characters of one line, and ` +
  `kind, one of ${MATCH_KINDS.join(", ")}`;

/**
 * Whether `holder` names its element by a label or by a match, exactly one of them (behaviour 1),
 * checking the match's shape; true when it names it by a label, which its caller checks.
 * @param who  the call or the field, as the error names it
 */
function checkLabelOrMatch(holder: Obj, who: string, at: string, errors: string[]): boolean {
  if ("label" in holder === "match" in holder) {
    errors.push(
      "label" in holder
        ? `${who} takes a label or a match, not both`
        : `${who} needs a label or a match`,
    );
    return false;
  }
  if (!("match" in holder)) return true;
  const { match } = holder;
  if (!isObject(match)) {
    errors.push(`${at === "args." ? "" : at}${MATCH_SHAPE}`);
    return false;
  }
  const before = errors.length;
  noExtraFields(match, ["query", "kind"], errors, `${at}match.`);
  if (errors.length > before) return false;
  const where = at === "args." ? "" : at;
  if (match.kind === "region") errors.push(`${where}${MATCH_REGION}`);
  else if (!isMatchText(match.query) || !MATCH_KINDS.includes(match.kind as string)) {
    errors.push(`${where}${MATCH_SHAPE}`);
  }
  return false;
}

/** Control characters a fill's value must not hold: all but the line break (mcp-forms F14). */
// eslint-disable-next-line no-control-regex -- the control characters are what it refuses
const FILL_CONTROL = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/;

/** @param v  a fill's value: true, false, or a text within its cap (mcp-forms F14) */
const isFillValue = (v: unknown) =>
  typeof v === "boolean" ||
  (typeof v === "string" &&
    [...v].length <= AGENT_FILL.value &&
    !FILL_CONTROL.test(v) &&
    !hasInvisible(v));

function checkAgentFillArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["tab", "fields", "submit", ...STEP_LIST_ARGS, "read"], errors, "args.");
  checkTabArg(args, errors);
  checkElementsFlag(args, errors);
  checkReadFlag(args, errors);
  const { fields } = args;
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > AGENT_FILL.fields) {
    errors.push(`fields must be a list of 1 to ${AGENT_FILL.fields} fields`);
  } else {
    const seen = new Set();
    const matches = new Set<string>();
    fields.forEach((f, i) => {
      const at = `args.fields[${i}]`;
      if (!isObject(f)) {
        errors.push(`${at} must be an object`);
        return;
      }
      noExtraFields(f, ["label", "match", "value"], errors, `${at}.`);
      if (!checkLabelOrMatch(f, at, `${at}.`, errors)) {
        // A match names its element by words: two entries with the same words would fill one
        // field twice.
        const key = isObject(f.match) ? JSON.stringify([f.match.query, f.match.kind]) : null;
        if (key !== null && matches.has(key)) errors.push("fields must name each match once");
        else if (key !== null) matches.add(key);
      } else if (!isAgentLabel(f.label)) {
        errors.push(`${at}.label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
      } else if (seen.has(f.label)) {
        errors.push("fields must name each label once");
      } else seen.add(f.label);
      if (!isFillValue(f.value)) {
        errors.push(
          `${at}.value must be true, false or a text of at most ${AGENT_FILL.value} characters ` +
            "without control or invisible characters but line breaks",
        );
      }
    });
  }
  if ("submit" in args && args.submit !== true && !isAgentLabel(args.submit)) {
    errors.push(
      `submit must be true or a label of 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`,
    );
  }
  // docs/specs/agent-act-by-match.md decision 15: a match replaces the labels of the list before
  // it (behaviour 11), so a fill with a match names nothing else by a label.
  if (
    Array.isArray(fields) &&
    fields.some((f) => isObject(f) && "match" in f) &&
    (fields.some((f) => isObject(f) && "label" in f && !("match" in f)) ||
      typeof args.submit === "string")
  ) {
    errors.push(FILL_MATCH_ONLY);
  }
}

/** The commands that take a match (docs/specs/agent-act-by-match.md decision 13). */
const MATCH_COMMANDS = new Set(["agent-activate", "agent-fill", "agent-press", "agent-hover"]);

/** docs/specs/agent-act-by-match.md decision 15. */
const FILL_MATCH_ONLY =
  "a fill with a match names every field by a match, and submits with submit: true or not at all";

/** A service's name in apis/ (agent-apis behaviour 2). */
const API_SERVICE = /^[a-z][a-z0-9-]{0,31}$/;
/** An operation id as the converter keeps one (openapi-index.ts, ID and MAX_ID). */
const API_OPERATION = /^[\w./:-]{1,100}$/;
/** The longest find query: what the search reads of one (openapi-index.ts, MAX_QUERY). */
export const MAX_API_QUERY = 200;
/** Fields one call may name, and characters in one (api-reply.ts, MAX_FIELDS, MAX_FIELD_CHARS). */
const MAX_API_FIELDS = 50;
const MAX_API_FIELD_CHARS = 200;
/** The largest `max_chars` (api-reply.ts, MAX_MAX_CHARS). */
const MAX_API_CHARS = 500_000;
const SERVICE_TEXT =
  "service must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter";
const OPERATION_TEXT =
  "operation must be an operation id of 1 to 100 letters, digits and _ . / : -";

const isApiService = (v: unknown): v is string => typeof v === "string" && API_SERVICE.test(v);
const isApiOperation = (v: unknown): v is string => typeof v === "string" && API_OPERATION.test(v);
const isApiQuery = (v: unknown): v is string =>
  typeof v === "string" &&
  v.length > 0 &&
  v.length <= MAX_API_QUERY &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const isApiFields = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= MAX_API_FIELDS &&
  v.every(
    (f) =>
      typeof f === "string" &&
      // Stryker disable next-line ConditionalExpression,EqualityOperator: the pattern after it already needs one character
      f.length > 0 &&
      f.length <= MAX_API_FIELD_CHARS &&
      /^[\x20-\x7e]+$/.test(f),
  );

/**
 * `agent-api-find` (agent-apis behaviours 9 and 10): nothing (the services), or a service with
 * a query or an operation id; never an address, since services come from apis/ alone.
 */
function checkAgentApiFindArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["service", "query", "operation"], errors, "args.");
  const has = (k: string) => k in args;
  if (has("service") && !isApiService(args.service)) errors.push(SERVICE_TEXT);
  if (has("query") && !isApiQuery(args.query)) {
    errors.push(`query must be 1 to ${MAX_API_QUERY} characters without control characters`);
  }
  if (has("operation") && !isApiOperation(args.operation)) errors.push(OPERATION_TEXT);
  if (has("query") && has("operation")) {
    errors.push("agent-api-find takes a query or an operation, not both");
  } else if (has("service") && !has("query") && !has("operation")) {
    errors.push("a service takes a query or an operation");
  } else if (!has("service") && (has("query") || has("operation"))) {
    errors.push("a query or an operation needs a service");
  }
}

/**
 * `agent-api-call` (agent-apis behaviour 11, decision 8): a service, an operation, its path and
 * query arguments by name, a body, the fields to keep and a cap; never a method, an address or a
 * header. What the arguments may hold is checked against the operation in the browser
 * (api-request.ts), which alone has the service's index.
 */
function checkAgentApiCallArgs(args: Obj, errors: string[]) {
  noExtraFields(
    args,
    ["service", "operation", "args", "body", "calls", "fields", "max_chars", "save_as"],
    errors,
    "args.",
  );
  if (!isApiService(args.service)) errors.push(SERVICE_TEXT);
  // docs/specs/agent-export.md behaviour 13, decision 12: one read's reply to a file, never a
  // batch's; whether the operation reads is the browser's check, against its index.
  if ("save_as" in args) {
    const problem = "calls" in args ? SAVE_AS_WITH_CALLS : saveAsProblem(args.save_as);
    if (problem) errors.push(problem);
  }
  if ("calls" in args) {
    // agent-apis behaviour 38: a batch's items replace operation, args and body, so that what
    // a yes sends is the list alone.
    if ("operation" in args || "args" in args || "body" in args) {
      errors.push("calls replaces operation, args and body: send one or the other");
    } else {
      checkApiCalls(args.calls, errors);
    }
  } else {
    if (!isApiOperation(args.operation)) errors.push(OPERATION_TEXT);
    if ("args" in args && !isObject(args.args)) errors.push("args must be an object of parameters");
    if ("body" in args && !isApiBody(args.body)) errors.push(BODY_TEXT);
  }
  if ("fields" in args && !isApiFields(args.fields)) {
    errors.push(
      `fields must be a list of at most ${MAX_API_FIELDS} dotted paths of 1 to ` +
        `${MAX_API_FIELD_CHARS} printable characters`,
    );
  }
  if ("max_chars" in args && !isInt(args.max_chars, 1, MAX_API_CHARS)) {
    errors.push(`max_chars must be an integer from 1 to ${MAX_API_CHARS}`);
  }
}

const SAVE_AS_WITH_CALLS = "save_as saves one read's reply: it cannot go with calls";

const BODY_TEXT = "body must be an object, or a list of objects";
/**
 * An API call's body: an object, or a list of objects for an operation whose body a site's page
 * sends as a JSON list (recorded-apis decision 53); whether the operation takes it is the
 * browser's check, against its index.
 */
const isApiBody = (v: unknown): v is Obj | Obj[] =>
  isObject(v) || (Array.isArray(v) && v.every(isObject));

/** The fewest and the most writes of a batch (agent-apis behaviour 38, decision 34). */
export const MIN_API_CALLS = 2;
export const MAX_API_CALLS = 20;
const isApiCallList = (calls: unknown): calls is unknown[] =>
  Array.isArray(calls) && calls.length >= MIN_API_CALLS && calls.length <= MAX_API_CALLS;

/**
 * A batch's `calls` (agent-apis behaviour 38): 2 to 20 objects, each an operation with its
 * `args` and `body`, as a single call takes them; whether each is a write of the service is the
 * browser's check, against its index (api-batch.ts).
 */
function checkApiCalls(calls: unknown, errors: string[]) {
  if (!isApiCallList(calls)) {
    errors.push(
      `calls must be a list of ${MIN_API_CALLS} to ${MAX_API_CALLS} writes, each an object ` +
        "with an operation",
    );
    return;
  }
  for (const [i, call] of calls.entries()) {
    if (!isObject(call)) {
      errors.push(`calls[${i}] must be an object with an operation, and its args and body`);
      continue;
    }
    noExtraFields(call, ["operation", "args", "body"], errors, `args.calls[${i}].`);
    if (!isApiOperation(call.operation)) errors.push(`calls[${i}].${OPERATION_TEXT}`);
    if ("args" in call && !isObject(call.args)) {
      errors.push(`calls[${i}].args must be an object of parameters`);
    }
    if ("body" in call && !isApiBody(call.body)) errors.push(`calls[${i}].${BODY_TEXT}`);
  }
}

/** The longest `spec` or `base` a proposal takes (apis-file.ts, MAX_ADDRESS_CHARS). */
const MAX_API_ADDRESS = 2048;
const isApiAddress = (v: unknown): v is string =>
  typeof v === "string" && v.length <= MAX_API_ADDRESS && /^[\x21-\x7e]+$/.test(v);

/** `purpose`'s longest text (apis-file.ts, MAX_PURPOSE_CHARS). */
const MAX_API_PURPOSE = 120;
/** The most entries of a proposal's `only`, and the longest (api-propose.ts, apis-file.ts). */
const MAX_API_ONLY = 16;
const MAX_API_ONLY_CHARS = 200;
/** Text with no control, format, separator or lone surrogate: one printable line. */
const PRINTABLE_LINE = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]+$/u;
const isApiPurpose = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim() !== "" &&
  [...v].length <= MAX_API_PURPOSE &&
  PRINTABLE_LINE.test(v) &&
  !hasInvisible(v);
const isApiOnly = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= MAX_API_ONLY &&
  v.every(
    (e) =>
      typeof e === "string" &&
      e.length <= MAX_API_ONLY_CHARS &&
      PRINTABLE_LINE.test(e) &&
      !hasInvisible(e),
  );

/**
 * A recording's `only` (docs/specs/recorded-apis.md behaviour 16): 1 to 20 seen operation ids,
 * each of the characters an id is made of (behaviour 11), so that no id holds a space and the
 * question's and the list's marks stay Vimma's. Whether each is in the seen list is the
 * browser's check (recorded-propose.ts), which alone has the list.
 */
const isRecordedOnly = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length >= MIN_PROPOSED_IDS &&
  v.length <= MAX_PROPOSED_IDS &&
  v.every((id) => typeof id === "string" && RECORDED_ID.test(id));

/**
 * Whether a proposal names a recording rather than a published API: neither `spec` nor `base`
 * (recorded-apis behaviour 16). One of the two alone is neither, and refused.
 */
const proposesRecording = (args: Obj) => !("spec" in args) && !("base" in args);

/**
 * `agent-api-propose` (agent-apis behaviours 22 and 35, decisions 21 and 30): a name, a `spec`,
 * a `base`, a `purpose` and an optional `only`, and nothing that could set a token, `write`,
 * `read_ops` or any other key of the entry. The browser checks the two addresses against
 * behaviour 4 and `only` against decision 26 (api-propose.ts) before it asks. A proposal of a
 * recording (recorded-apis behaviour 16) gives neither address, and `only` is then 1 to 20 seen
 * operation ids; `spec` and `base` come together or not at all.
 */
function checkAgentApiProposeArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["name", "spec", "base", "purpose", "only"], errors, "args.");
  if (!isApiService(args.name)) {
    errors.push("name must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter");
  }
  const recording = proposesRecording(args);
  if (!recording && !("spec" in args && "base" in args)) {
    errors.push(PROPOSE_TOGETHER);
  } else if (!recording) {
    for (const key of ["spec", "base"]) {
      if (!isApiAddress(args[key])) {
        errors.push(
          `${key} must be an address of 1 to ${MAX_API_ADDRESS} printable ASCII characters ` +
            "without spaces",
        );
      }
    }
  }
  if (!isApiPurpose(args.purpose)) {
    errors.push(
      `purpose must be 1 to ${MAX_API_PURPOSE} printable characters on one line: what you mean ` +
        "to do with the service",
    );
  }
  if (recording) {
    if (!isRecordedOnly(args.only)) errors.push(RECORDED_ONLY);
  } else if ("only" in args && !isApiOnly(args.only)) {
    errors.push(
      `only must be a list of at most ${MAX_API_ONLY} tags or paths of 1 to ` +
        `${MAX_API_ONLY_CHARS} printable characters`,
    );
  }
}

const PROPOSE_TOGETHER =
  "spec and base are given together, for a published API; leave both out to propose " +
  "operations of a recording";
const RECORDED_ONLY =
  `only must be a list of ${MIN_PROPOSED_IDS} to ${MAX_PROPOSED_IDS} operation ids of the ` +
  "recording, from vimma_api_find: 1 to 100 of letters, digits, _ . / : and -";

/**
 * `agent-api-record` (docs/specs/recorded-apis.md behaviour 46, security M94): an `action`, and
 * for a start a service name and one of the caller's tabs; a stop takes neither. Nothing sets a
 * site, a host, a cap or a shape: the site is the tab's, read by Vimma.
 */
function checkAgentApiRecordArgs(args: Obj, errors: string[]) {
  noExtraFields(args, ["action", "name", "tab"], errors, "args.");
  if (args.action === "start") {
    if (!isApiService(args.name)) {
      errors.push("name must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter");
    }
    checkTabArg(args, errors);
  } else if (args.action === "stop") {
    if ("name" in args || "tab" in args) {
      errors.push("a stop takes no name and no tab: it ends the recording you started");
    }
  } else {
    errors.push('action must be "start" or "stop"');
  }
}

function checkRequest(m: Obj, errors: string[]) {
  noExtraFields(m, ["type", "id", "command", "args"], errors);
  if (!isInt(m.id, 1, MAX_ID)) errors.push("id must be an integer from 1 to 2^53-1");
  const { command, args } = m;
  const all = [...CONTROL_COMMANDS, ...RESERVED_COMMANDS, ...AGENT_COMMANDS];
  const known = typeof command === "string" && all.includes(command);
  if (!known) errors.push(`command must be one of ${all.join(", ")}`);
  if (!isObject(args)) {
    errors.push("args must be an object");
    return;
  }
  if (command === "send-keys") checkSendKeysArgs(args, errors);
  else if (command === "open") checkOpenArgs(args, errors);
  else if (command === "agent-hello") checkAgentHelloArgs(args, errors);
  else if (command === "agent-read") checkAgentReadArgs(args, errors);
  else if (command === "agent-open") checkAgentOpenArgs(args, errors);
  else if (command === "agent-keys") checkAgentKeysArgs(args, errors);
  else if (command === "agent-activate") checkAgentActivateArgs(args, errors);
  else if (command === "agent-fill") checkAgentFillArgs(args, errors);
  else if (command === "agent-hover") checkAgentHoverArgs(args, errors);
  else if (command === "agent-press") checkAgentPressArgs(args, errors);
  else if (command === "agent-api-find") checkAgentApiFindArgs(args, errors);
  else if (command === "agent-api-call") checkAgentApiCallArgs(args, errors);
  else if (command === "agent-api-propose") checkAgentApiProposeArgs(args, errors);
  else if (command === "agent-api-record") checkAgentApiRecordArgs(args, errors);
  else if (command === "agent-help") checkAgentHelpArgs(args, errors);
  else if (command === "agent-save") {
    // A base name and the content, never a folder (agent-export behaviour 6): the browser checks
    // the content against the name's type, and its size, before anything is asked.
    noExtraFields(args, ["name", "content"], errors, "args.");
    const problem = saveNameProblem(args.name);
    if (problem) errors.push(problem);
    if (!("content" in args)) errors.push("content is required");
  } else if (command === "agent-screenshot") {
    // The viewport of one tab, never an area of the page or another tab (mcp-forms F18); or the
    // box of one element of its last element list, named by its label, never by a selector or
    // coordinates (agent-browser-parity behaviour 9, P3).
    noExtraFields(args, ["tab", "labels", "full", "label", "save_as"], errors, "args.");
    checkTabArg(args, errors);
    // agent-browser-parity P19: the image saved as a PNG in the agent download folder, under a
    // base name of vimma_save's rules, never a path the agent writes.
    if ("save_as" in args) {
      const problem = screenshotSaveAsProblem(args.save_as);
      if (problem) errors.push(problem);
    }
    if ("labels" in args && typeof args.labels !== "boolean") {
      errors.push("labels must be a boolean");
    }
    // agent-browser-parity-2 behaviour 20: with labels too, the labels of the elements inside it.
    if ("label" in args && !isAgentLabel(args.label)) {
      errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
    }
    // Full size (issue #584): the default image is smaller.
    if ("full" in args && typeof args.full !== "boolean") errors.push("full must be a boolean");
  } else if (command === "agent-console") {
    // A tab, a time and filters, never an expression: nothing runs in the page (mcp-forms F23;
    // agent-browser-parity behaviour 11, P18).
    noExtraFields(
      args,
      ["tab", "since", "pattern", "limit", "levels", "requests"],
      errors,
      "args.",
    );
    checkTabArg(args, errors);
    if ("since" in args && !isCount(args.since)) {
      errors.push("since must be a non-negative integer (ms since the epoch)");
    }
    if ("pattern" in args && !isMatchText(args.pattern)) {
      errors.push(`pattern must be 1 to ${MAX_LIST_QUERY} characters of one line`);
    }
    if ("limit" in args && !isInt(args.limit, 1, CONSOLE_LIMIT_MAX)) {
      errors.push(`limit must be a whole number from 1 to ${CONSOLE_LIMIT_MAX}`);
    }
    if ("levels" in args && !isLevelList(args.levels)) {
      errors.push('levels must be a list of "error", "warn", "info" and "log", each once');
    }
    if ("requests" in args && args.requests !== "all") errors.push('requests must be "all"');
  } else if (command === "agent-inspect") {
    // One element by its label, never a selector or an expression (agent-browser-parity P22,
    // P3, P8): the facts it reads are fixed.
    noExtraFields(args, ["tab", "label"], errors, "args.");
    checkTabArg(args, errors);
    if (!isAgentLabel(args.label)) {
      errors.push(`label must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
    }
  } else if (command === "agent-plan") {
    // A task and the sites it will use, never a grant or an allowance (agent-browser-parity
    // P23): the browser reads each site as a host name and asks every time.
    noExtraFields(args, ["task", "sites"], errors, "args.");
    if (!isPlanTask(args.task)) {
      errors.push(`task must be a string of 1 to ${MAX_PLAN_TASK} characters`);
    }
    if (!isPlanSites(args.sites)) errors.push(PLAN_SITES_SHAPE);
  } else if (command === "agent-wait") {
    // Texts, list queries and a label of the agent's list, never a selector or a script
    // (agent-browser-parity behaviour 10, P3, P8; agent-browser-parity-2 behaviours 8 to 11), a
    // time within the wait's bound, and the read and list a step returns (decision 19). The
    // wait's `query` is a condition, so its list takes no filter but `hrefs`.
    noExtraFields(
      args,
      [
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
      errors,
      "args.",
    );
    checkTabArg(args, errors);
    if (!WAIT_ARGS.some((k) => k in args)) {
      errors.push("agent-wait takes text, query, text_gone, query_gone or changes");
    }
    for (const key of ["text", "query", "text_gone", "query_gone"]) {
      if (key in args && !isMatchText(args[key])) {
        errors.push(`${key} must be 1 to ${MAX_LIST_QUERY} characters of one line`);
      }
    }
    if ("changes" in args && !isAgentLabel(args.changes)) {
      errors.push(`changes must be 1 to 3 of the hint characters ${DEFAULT_HINT_CHARS}`);
    }
    if ("elements" in args && typeof args.elements !== "boolean") {
      errors.push("elements must be a boolean");
    }
    if ("hrefs" in args && args.elements !== true) {
      errors.push("hrefs comes only with elements: true");
    } else if ("hrefs" in args && typeof args.hrefs !== "boolean") {
      errors.push("hrefs must be a boolean");
    }
    checkReadFlag(args, errors);
    if ("timeout" in args && !isInt(args.timeout, 1, AGENT_WAIT_FOR.maxS)) {
      errors.push(`timeout must be a whole number of seconds from 1 to ${AGENT_WAIT_FOR.maxS}`);
    }
  } else if (command === "agent-elements") {
    // A list takes no selector (mcp-forms F2): its filters match the checked copies' words.
    noExtraFields(args, ["tab", "query", "kinds", "hrefs", "full"], errors, "args.");
    checkTabArg(args, errors);
    checkListFilters(args, errors);
    if ("full" in args && typeof args.full !== "boolean") errors.push("full must be a boolean");
  } else if (command === "agent-bookmarklet") {
    // A tab and a bookmark's title, never a URL or script (bookmarklets B12).
    noExtraFields(args, ["tab", "name"], errors, "args.");
    checkTabArg(args, errors);
    if (!isBookmarkletName(args.name)) {
      errors.push(`name must be a string of 1 to ${MAX_BOOKMARKLET_NAME} characters`);
    }
  } else if (command === "agent-close" || command === "agent-show") {
    // A show names its tab only, never a workspace (mcp-drive D2).
    noExtraFields(args, ["tab"], errors, "args.");
    checkTabArg(args, errors);
  } else if (command === "agent-cancel") {
    noExtraFields(args, ["id"], errors, "args.");
    if (!isInt(args.id, 1, MAX_ID)) errors.push("id must be an integer from 1 to 2^53-1");
  } else if (["state", "reload-theme", "agent-tabs", "agent-ping"].includes(command as string)) {
    noExtraFields(args, [], errors, "args.");
  }
}

/**
 * The arguments of each agent command as checkRequest accepts them, in the shape the browser's
 * handlers read (ctl/agent-page-commands.mts, ctl/agent-api-commands.mts).
 */
export type StepListArgs = {
  elements?: boolean;
  query?: string;
  kinds?: string[];
  hrefs?: boolean;
};
export type TabArgs = { tab: string };
export type FillField =
  | { label: string; match?: undefined; value: string | boolean }
  | { label?: undefined; match: AgentMatch; value: string | boolean };

/** A checked match's own copy (docs/specs/agent-act-by-match.md behaviour 2), or null. */
function matchOf(v: unknown): AgentMatch | null {
  return isObject(v) && typeof v.query === "string" && typeof v.kind === "string"
    ? { query: v.query, kind: v.kind }
    : null;
}
/** A plan's task as the message carries it; the browser checks its characters (planTaskProblem). */
const isPlanTask = (v: unknown) =>
  typeof v === "string" && v.length > 0 && [...v].length <= MAX_PLAN_TASK;
/** A plan's sites as the message carries them; the browser reads each (planSiteHost). */
const isPlanSites = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length >= 1 &&
  v.length <= MAX_PLAN_SITES &&
  v.every((h) => typeof h === "string" && h.length > 0 && h.length <= MAX_PLAN_HOST);
const PLAN_SITES_SHAPE = `sites must be 1 to ${MAX_PLAN_SITES} host names, each a string of 1 to ${MAX_PLAN_HOST} characters`;

export type AgentArgs = {
  "agent-hello": {
    client: { name: string; version?: string };
    via?: string;
    ctl?: string;
    session?: string;
  };
  "agent-tabs": Record<string, never>;
  "agent-read": TabArgs & {
    format?: "markdown" | "text";
    max_chars?: number;
    overview?: boolean;
    section?: string;
    find?: string;
    offset?: number;
    links?: boolean;
  };
  "agent-open": StepListArgs & { url: string; tab?: string; new_tab?: boolean; read?: boolean };
  "agent-close": TabArgs;
  "agent-ping": Record<string, never>;
  "agent-cancel": { id: number };
  "agent-keys": TabArgs & { keys?: string; label?: string };
  "agent-show": TabArgs;
  "agent-elements": TabArgs & { query?: string; kinds?: string[]; hrefs?: boolean; full?: boolean };
  "agent-activate": TabArgs &
    StepListArgs & { read?: boolean; count?: 2 } & (
      { label: string; match?: undefined } | { label?: undefined; match: AgentMatch }
    );
  "agent-fill": TabArgs &
    StepListArgs & { fields: FillField[]; submit?: true | string; read?: boolean };
  "agent-screenshot": TabArgs & {
    labels?: boolean;
    full?: boolean;
    label?: string;
    save_as?: string;
  };
  "agent-console": TabArgs & {
    since?: number;
    pattern?: string;
    limit?: number;
    levels?: ConsoleLevel[];
    requests?: "all";
  };
  "agent-wait": TabArgs & {
    text?: string;
    query?: string;
    text_gone?: string;
    query_gone?: string;
    changes?: string;
    timeout?: number;
    elements?: boolean;
    hrefs?: boolean;
    read?: boolean;
  };
  "agent-inspect": TabArgs & { label: string };
  "agent-plan": { task: string; sites: string[] };
  "agent-press": TabArgs &
    StepListArgs & { key: PressKey; read?: boolean } & (
      { label: string; match?: undefined } | { label?: undefined; match: AgentMatch }
    );
  "agent-bookmarklet": TabArgs & { name: string };
  "agent-hover": TabArgs &
    StepListArgs &
    (
      | { label: string; match?: undefined; release?: undefined }
      | { match: AgentMatch; label?: undefined; release?: undefined }
      | { release: true; label?: undefined; match?: undefined }
    );
  "agent-api-find": { service?: string; query?: string; operation?: string };
  "agent-api-call": { service: string; fields?: string[]; max_chars?: number } & (
    | {
        operation: string;
        args?: Record<string, unknown>;
        body?: Record<string, unknown> | Record<string, unknown>[];
        calls?: undefined;
        save_as?: string;
      }
    | {
        calls: {
          operation: string;
          args?: Record<string, unknown>;
          body?: Record<string, unknown> | Record<string, unknown>[];
        }[];
        operation?: undefined;
        save_as?: undefined;
      }
  );
  "agent-api-propose": { name: string; purpose: string } & (
    | { spec: string; base: string; only?: string[] }
    | { spec?: undefined; base?: undefined; only: string[] }
  );
  "agent-api-record":
    | { action: "start"; name: string; tab: string }
    | { action: "stop"; name?: undefined; tab?: undefined };
  "agent-save": { name: string; content: unknown };
  "agent-help":
    | { about: string; section?: undefined; offset?: number }
    | { section: number; about?: undefined; offset?: number };
};
export type AgentCommand = keyof AgentArgs;
export type AgentRequest = {
  [C in AgentCommand]: { command: C; args: AgentArgs[C] };
}[AgentCommand];

/** A bookmark title as `agent-bookmarklet` takes it: 1 to MAX_BOOKMARKLET_NAME code points. */
const isBookmarkletName = (v: unknown): v is string =>
  typeof v === "string" && v.length > 0 && [...v].length <= MAX_BOOKMARKLET_NAME;

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string");

/**
 * An agent command with its arguments, checked as a request's are (checkRequest) and copied
 * into the shape its handler reads: an argument that was not sent stays absent. Null when
 * `command` is no agent command or the validator refuses the arguments. The browser's handlers
 * read nothing else, so arguments that reach them by another way than the socket's validator
 * (the built-in agent's tool calls, a test) are held to the same checks.
 */
export function parseAgentRequest(command: string, given: unknown): AgentRequest | null {
  if (!AGENT_COMMANDS.includes(command) || !isObject(given)) return null;
  // Checked and read from one copy of the caller's own data, made as the socket's JSON makes
  // it: an in-process caller's getter or inherited property cannot hand the handler a value
  // other than the one checked.
  let args: unknown;
  try {
    args = JSON.parse(JSON.stringify(given));
  } /* Stryker disable next-line BlockStatement: an emptied catch leaves args undefined, which the next line refuses */ catch {
    return null;
  }
  // Stryker disable next-line ConditionalExpression: a copy that is no object fails checkRequest's args check below
  if (!isObject(args)) return null;
  const errors: string[] = [];
  // Stryker disable next-line StringLiteral: checkRequest never reads a request's type, only its keys
  checkRequest({ type: "request", id: 1, command, args }, errors);
  if (errors.length) return null;
  // Checked above; each read narrows again, so a shape the checks let through by mistake is
  // refused here rather than handed on.
  const { tab, elements, query, kinds, hrefs, full } = args;
  const list = {
    ...(typeof elements === "boolean" ? { elements } : {}),
    ...(typeof query === "string" ? { query } : {}),
    ...(isStrings(kinds) ? { kinds: [...kinds] } : {}),
    ...(typeof hrefs === "boolean" ? { hrefs } : {}),
  };
  // A page-changing step's read (lean-page-reading Design 13); the validator refused it elsewhere.
  const read = typeof args.read === "boolean" ? { read: args.read } : {};
  if (command === "agent-hello") {
    const { client, via, ctl, session } = args;
    // Stryker disable next-line LogicalOperator,ConditionalExpression: equivalent while checkAgentHelloArgs holds (client an object, its name a string); defence in depth (S11)
    if (!isObject(client) || typeof client.name !== "string") return null;
    return {
      command,
      args: {
        client: {
          name: client.name,
          ...(typeof client.version === "string" ? { version: client.version } : {}),
        },
        ...(typeof via === "string" ? { via } : {}),
        ...(typeof ctl === "string" ? { ctl } : {}),
        ...(typeof session === "string" ? { session } : {}),
      },
    };
  }
  if (command === "agent-tabs" || command === "agent-ping") return { command, args: {} };
  if (command === "agent-cancel") {
    // Stryker disable next-line ConditionalExpression: checkRequest refused an id that is not an integer
    return typeof args.id === "number" ? { command, args: { id: args.id } } : null;
  }
  if (command === "agent-api-find") {
    const { service, query, operation } = args;
    return {
      command,
      args: {
        ...(isApiService(service) ? { service } : {}),
        ...(isApiQuery(query) ? { query } : {}),
        ...(isApiOperation(operation) ? { operation } : {}),
      },
    };
  }
  if (command === "agent-api-call") {
    const { service, operation, args: params, body, calls, fields, max_chars, save_as } = args;
    // Stryker disable next-line ConditionalExpression: checkRequest refused the service
    if (!isApiService(service)) return null;
    // One operand per line, so each disable hides only that operand's equivalent mutants.
    if (
      // Stryker disable next-line ConditionalExpression,StringLiteral: checkRequest refused save_as with calls or a bad name
      "save_as" in args &&
      // Stryker disable next-line LogicalOperator,StringLiteral: checkRequest refused save_as with calls
      ("calls" in args ||
        // Stryker disable next-line ConditionalExpression: checkRequest refused a bad name with the same saveAsProblem
        saveAsProblem(save_as) !== null)
    )
      return null;
    const shape = {
      ...(isApiFields(fields) ? { fields: [...fields] } : {}),
      ...(typeof max_chars === "number" ? { max_chars } : {}),
    };
    if (isApiCallList(calls)) {
      const items: { operation: string; args?: Obj; body?: Obj | Obj[] }[] = [];
      for (const call of calls) {
        // Stryker disable next-line ConditionalExpression,LogicalOperator: checkApiCalls refused each call that is no object with an operation
        if (!isObject(call) || !isApiOperation(call.operation)) return null;
        items.push({
          operation: call.operation,
          ...(isObject(call.args) ? { args: call.args } : {}),
          ...(isApiBody(call.body) ? { body: call.body } : {}),
        });
      }
      return { command, args: { service, calls: items, ...shape } };
    }
    // Stryker disable next-line ConditionalExpression: checkRequest refused the operation
    if (!isApiOperation(operation)) return null;
    return {
      command,
      args: {
        service,
        operation,
        ...(isObject(params) ? { args: params } : {}),
        ...(isApiBody(body) ? { body } : {}),
        ...shape,
        ...(typeof save_as === "string" ? { save_as } : {}),
      },
    };
  }
  if (command === "agent-api-record") {
    const { action, name } = args;
    if (action === "stop") return { command, args: { action } };
    // Stryker disable next-line ConditionalExpression,LogicalOperator: checkRequest refused a start without its name and tab
    return action === "start" && isApiService(name) && typeof tab === "string"
      ? { command, args: { action, name, tab } }
      : null;
  }
  if (command === "agent-api-propose") {
    const { name, spec, base, purpose, only } = args;
    // Stryker disable next-line ConditionalExpression,LogicalOperator: checkRequest refused the name and the purpose
    if (!isApiService(name) || !isApiPurpose(purpose)) return null;
    // recorded-apis behaviour 16: a recording's proposal carries no address, only seen ids.
    if (proposesRecording(args)) {
      return isRecordedOnly(only) ? { command, args: { name, purpose, only: [...only] } } : null;
    }
    // Stryker disable next-line ConditionalExpression,LogicalOperator: checkRequest refused both addresses
    if (!isApiAddress(spec) || !isApiAddress(base)) return null;
    // Stryker disable next-line ConditionalExpression,StringLiteral: checkRequest refused a published API's only
    if ("only" in args && !isApiOnly(only)) return null;
    return {
      command,
      args: { name, spec, base, purpose, ...(isApiOnly(only) ? { only: [...only] } : {}) },
    };
  }
  if (command === "agent-plan") {
    const { task, sites } = args;
    // Stryker disable next-line ConditionalExpression,LogicalOperator: checkRequest refused both
    return isPlanTask(task) && isPlanSites(sites)
      ? { command, args: { task: task as string, sites: [...sites] } }
      : null;
  }
  if (command === "agent-help") {
    const { about, section, offset } = args;
    const from = isInt(offset, 0, MAX_HELP_OFFSET) ? { offset: offset as number } : {};
    if (typeof about === "string") return { command, args: { about, ...from } };
    // Stryker disable next-line ConditionalExpression: checkRequest refused a section out of range
    return isInt(section, 1, MAX_HELP_SECTION)
      ? { command, args: { section: section as number, ...from } }
      : null;
  }
  if (command === "agent-save") {
    const { name, content } = args;
    // Stryker disable next-line ConditionalExpression,LogicalOperator: checkRequest refused the name with the same saveNameProblem
    return typeof name === "string" && saveNameProblem(name) === null
      ? { command, args: { name, content } }
      : null;
  }
  if (command === "agent-open") {
    const { url } = args;
    // Stryker disable next-line ConditionalExpression: checkRequest refused a url that is no string
    if (typeof url !== "string") return null;
    // agent-main-tab behaviour 2: a new tab only when asked for outright.
    const newTab = args.new_tab === true ? { new_tab: true } : {};
    return {
      command,
      args: { url, ...(typeof tab === "string" ? { tab } : {}), ...newTab, ...list, ...read },
    };
  }
  // Stryker disable next-line ConditionalExpression: every command from here on had its tab checked by checkTabArg
  if (typeof tab !== "string") return null;
  if (command === "agent-close" || command === "agent-show") return { command, args: { tab } };
  if (command === "agent-bookmarklet") {
    return isBookmarkletName(args.name) ? { command, args: { tab, name: args.name } } : null;
  }
  if (command === "agent-read") {
    const { format, max_chars, overview, section, find, offset, links } = args;
    return {
      command,
      args: {
        tab,
        ...(format === "markdown" || format === "text" ? { format } : {}),
        ...(typeof max_chars === "number" ? { max_chars } : {}),
        ...(typeof overview === "boolean" ? { overview } : {}),
        ...(typeof section === "string" ? { section } : {}),
        ...(typeof find === "string" ? { find } : {}),
        ...(typeof offset === "number" ? { offset } : {}),
        ...(typeof links === "boolean" ? { links } : {}),
      },
    };
  }
  if (command === "agent-keys") {
    const { keys, label } = args;
    return {
      command,
      args: {
        tab,
        ...(typeof keys === "string" ? { keys } : {}),
        ...(typeof label === "string" ? { label } : {}),
      },
    };
  }
  if (command === "agent-elements") {
    const { query: q, kinds: k, hrefs: h } = list;
    return {
      command,
      args: {
        tab,
        ...(q === undefined ? {} : { query: q }),
        ...(k === undefined ? {} : { kinds: k }),
        ...(h === undefined ? {} : { hrefs: h }),
        ...(typeof full === "boolean" ? { full } : {}),
      },
    };
  }
  if (command === "agent-activate") {
    const count = args.count === 2 ? { count: 2 as const } : {};
    // docs/specs/agent-act-by-match.md behaviour 2: a match's two fields, copied, nothing else.
    const match = matchOf(args.match);
    if (match) return { command, args: { tab, match, ...list, ...read, ...count } };
    return typeof args.label === "string"
      ? { command, args: { tab, label: args.label, ...list, ...read, ...count } }
      : null;
  }
  if (command === "agent-press") {
    // Stryker disable next-line ConditionalExpression: checkRequest refused a press with another key
    if (!isPressKey(args.key)) return null;
    const match = matchOf(args.match);
    if (match) return { command, args: { tab, match, key: args.key, ...list, ...read } };
    return typeof args.label === "string"
      ? { command, args: { tab, label: args.label, key: args.key, ...list, ...read } }
      : null;
  }
  if (command === "agent-hover") {
    if (args.release === true) return { command, args: { tab, release: true } };
    const match = matchOf(args.match);
    if (match) return { command, args: { tab, match, ...list } };
    // Stryker disable next-line ConditionalExpression: checkRequest refused a hover without a label or release
    return typeof args.label === "string"
      ? { command, args: { tab, label: args.label, ...list } }
      : null;
  }
  if (command === "agent-fill") {
    const { fields, submit } = args;
    // Stryker disable next-line ConditionalExpression: checkRequest refused fields that are no list
    if (!Array.isArray(fields)) return null;
    const copied: FillField[] = [];
    for (const f of fields) {
      if (!isObject(f)) return null;
      const match = matchOf(f.match);
      if (!match && typeof f.label !== "string") return null;
      const { value } = f;
      if (
        // Stryker disable next-line ConditionalExpression: isFillValue refused a value that is no string or boolean
        typeof value !== "string" &&
        typeof value !== "boolean"
      )
        return null;
      copied.push(match ? { match, value } : { label: f.label as string, value });
    }
    if (submit !== undefined && submit !== true && typeof submit !== "string") return null;
    return {
      command,
      args: {
        tab,
        fields: copied,
        ...(submit === undefined ? {} : { submit }),
        ...list,
        ...read,
      },
    };
  }
  if (command === "agent-screenshot") {
    const { labels, label, save_as } = args;
    // Stryker disable next-line ConditionalExpression: checkRequest refused a bad name with the same screenshotSaveAsProblem
    if ("save_as" in args && screenshotSaveAsProblem(save_as) !== null) return null;
    return {
      command,
      args: {
        tab,
        ...(typeof labels === "boolean" ? { labels } : {}),
        ...(typeof full === "boolean" ? { full } : {}),
        ...(typeof label === "string" ? { label } : {}),
        ...(typeof save_as === "string" ? { save_as } : {}),
      },
    };
  }
  if (command === "agent-inspect") {
    return typeof args.label === "string" ? { command, args: { tab, label: args.label } } : null;
  }
  if (command === "agent-wait") {
    const { text, timeout, text_gone, query_gone, changes } = args;
    return {
      command,
      args: {
        tab,
        ...(typeof text === "string" ? { text } : {}),
        ...(typeof query === "string" ? { query } : {}),
        ...(typeof text_gone === "string" ? { text_gone } : {}),
        ...(typeof query_gone === "string" ? { query_gone } : {}),
        ...(typeof changes === "string" ? { changes } : {}),
        ...(typeof timeout === "number" ? { timeout } : {}),
        ...(typeof elements === "boolean" ? { elements } : {}),
        ...(typeof hrefs === "boolean" ? { hrefs } : {}),
        ...read,
      },
    };
  }
  // Stryker disable next-line ConditionalExpression: agent-console is the only command left by this line
  if (command === "agent-console") {
    const { since, pattern, limit, levels, requests } = args;
    return {
      command,
      args: {
        tab,
        ...(typeof since === "number" ? { since } : {}),
        ...(typeof pattern === "string" ? { pattern } : {}),
        ...(typeof limit === "number" ? { limit } : {}),
        ...(Array.isArray(levels) ? { levels: levels.filter(isConsoleLevel) } : {}),
        ...(requests === "all" ? { requests } : {}),
      },
    };
  }
  return null;
}

/** Fields of `result` that must be strings, booleans, or strings or null. */
function checkFields(
  result: Obj,
  prefix: string,
  {
    strings = [],
    flags = [],
    nullable = [],
  }: { strings?: string[]; flags?: string[]; nullable?: string[] },
  errors: string[],
) {
  for (const key of strings) {
    if (typeof result[key] !== "string") errors.push(`${prefix}.${key} must be a string`);
  }
  for (const key of flags) {
    if (typeof result[key] !== "boolean") errors.push(`${prefix}.${key} must be a boolean`);
  }
  for (const key of nullable) {
    if (result[key] !== null && typeof result[key] !== "string") {
      errors.push(`${prefix}.${key} must be a string or null`);
    }
  }
}

/**
 * A list of the page's (`f`'s links, `vimma_elements`' elements): one string inside the
 * untrusted-content delimiters, each exactly once (security.md M21, M31).
 */
const insideDelimiters = (list: unknown) =>
  typeof list === "string" &&
  list.startsWith(`${UNTRUSTED_OPEN}\n`) &&
  list.endsWith(`\n${UNTRUSTED_CLOSE}`) &&
  list.split(UNTRUSTED_OPEN).length === 2 &&
  list.split(UNTRUSTED_CLOSE).length === 2;

const isCount = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * `agent-elements`' result (mcp-forms F2, F5): the page, its element list inside the
 * untrusted-content delimiters, and how many elements were left out (security.md M31); and
 * `loading`, only as true, when the page was still loading after the list's wait (issue #2806).
 */
function checkElementsResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    ["url", "title", "elements", "dropped", "repeated", "offscreen", "alike", "kept", "loading"],
    errors,
    "result.",
  );
  if ("loading" in result && result.loading !== true) {
    errors.push("result.loading must be true when present");
  }
  checkRepeated(result, errors);
  checkOffscreen(result, errors);
  checkAlike(result, errors);
  checkKept(result, errors);
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  if (!insideDelimiters(result.elements)) {
    errors.push("result.elements must be inside the untrusted-content delimiters");
  }
  if (!isCount(result.dropped)) errors.push("result.dropped must be a non-negative integer");
}

/**
 * The labels a compact list left out as given in the conversation's last list of the site
 * (agent-speed S4): Vimma's own words, labels only, never the page's, and only with a list.
 */
function checkRepeated(result: Obj, errors: string[]) {
  if (!("repeated" in result)) return;
  const r = result.repeated;
  if (!("elements" in result)) errors.push("result.repeated comes only with result.elements");
  else if (!(
    Array.isArray(r) &&
    r.length > 0 &&
    new Set(r).size === r.length &&
    r.every((l) => isAgentLabel(l))
  )) {
    errors.push("result.repeated must be distinct labels, at least one");
  }
}

/**
 * That a list whose filters matched nothing left the connection's earlier labels of the page as
 * they were (agent-browser-parity P14, since changed): only `true`, and only with a list that
 * gave no element.
 */
function checkKept(result: Obj, errors: string[]) {
  if (!("kept" in result)) return;
  if (result.kept !== true || result.elements !== `${UNTRUSTED_OPEN}\n\n${UNTRUSTED_CLOSE}`) {
    errors.push("result.kept must be true, and comes only with a list that gave no element");
  }
}

/**
 * How many elements of the listed kinds are off screen, above and below
 * (agent-browser-parity behaviour 8): two counts, at least one above zero (nothing off screen is
 * said by leaving the field out), `capped` only as true, and only with a list.
 */
function checkOffscreen(result: Obj, errors: string[]) {
  if (!("offscreen" in result)) return;
  if (!("elements" in result)) {
    errors.push("result.offscreen comes only with result.elements");
    return;
  }
  const o = result.offscreen as Obj;
  const counts =
    typeof o === "object" &&
    o !== null &&
    !Array.isArray(o) &&
    Object.keys(o).every((k) => k === "above" || k === "below" || k === "capped") &&
    isCount(o.above) &&
    isCount(o.below) &&
    // A query's search that stopped at its limit with no match past the cap (P14) is one.
    ((o.above as number) + (o.below as number) > 0 || o.capped === true) &&
    (!("capped" in o) || o.capped === true);
  if (!counts) {
    errors.push(
      "result.offscreen must be counts above and below, at least one of them above zero, or " +
        "capped",
    );
  }
}

/**
 * How many nameless elements a list left out past the cap of their run (docs/specs/m1-hints.md,
 * "Follow-up: parts of a listening container"): a whole count above zero (none is said by leaving
 * the field out), and only with a list.
 */
function checkAlike(result: Obj, errors: string[]) {
  if (!("alike" in result)) return;
  if (!("elements" in result)) {
    errors.push("result.alike comes only with result.elements");
  } else if (!isCount(result.alike) || result.alike === 0) {
    errors.push("result.alike must be a whole count above zero");
  }
}

/**
 * The element list a step returns when asked with `elements` (issue #584), checked as
 * `agent-elements`' own (security.md M31): inside the untrusted-content delimiters with how many
 * were left out, or why there is none, in fixed words.
 */
function checkStepList(result: Obj, errors: string[]) {
  checkRepeated(result, errors);
  checkOffscreen(result, errors);
  checkAlike(result, errors);
  checkKept(result, errors);
  const listed = "elements" in result;
  if (listed !== "dropped" in result) {
    errors.push("result.elements and result.dropped come together");
  } else if (listed) {
    if (!insideDelimiters(result.elements)) {
      errors.push("result.elements must be inside the untrusted-content delimiters");
    }
    if (!isCount(result.dropped)) errors.push("result.dropped must be a non-negative integer");
  }
  if ("unlisted" in result) {
    if (!(STEP_UNLISTED as readonly unknown[]).includes(result.unlisted)) {
      errors.push(`result.unlisted must be one of ${STEP_UNLISTED.join(", ")}`);
    } else if (listed) errors.push("result.unlisted comes only without result.elements");
  }
  checkLoadError(result, errors);
}

/**
 * Firefox's error page that a step's list or read met (issue #643): one of the codes Vimma
 * names, with `unlisted` or `unread` error, and only with one of them.
 */
function checkLoadError(result: Obj, errors: string[]) {
  if ("loadError" in result !== (result.unlisted === "error" || result.unread === "error")) {
    errors.push(
      "result.loadError comes with result.unlisted or result.unread error, and only with it",
    );
  } else if (
    "loadError" in result &&
    !(typeof result.loadError === "string" && Object.hasOwn(LOAD_ERRORS, result.loadError))
  ) {
    errors.push("result.loadError must be one of Firefox's error codes Vimma names, or other");
  }
}

/** A click's or a fill's result fields of its read (lean-page-reading Design 13). */
const STEP_READ_FIELDS = ["read", "unread"];

/** The fields of a read as agent-read returns it (vimma-mcp decision 26). */
const READ_SHAPE = Object.freeze({
  strings: ["url", "title", "text"],
  flags: ["truncated", "background"],
  nullable: ["selection", "language"],
});

/**
 * The overview a step returns when asked with `read` (lean-page-reading Design 13; security.md
 * M7), checked as agent-read's own and stricter: the overview only, its text and selection
 * inside the untrusted-content delimiters, nothing else; or why there is none, in fixed words.
 */
function checkStepRead(result: Obj, errors: string[]) {
  if ("read" in result) {
    if ("unread" in result) errors.push("result.unread comes only without result.read");
    const read = result.read;
    if (!isObject(read)) {
      errors.push("result.read must be an object");
      return;
    }
    noExtraFields(read, [...Object.values(READ_SHAPE).flat(), "part"], errors, "result.read.");
    checkFields(read, "result.read", READ_SHAPE, errors);
    if (typeof read.text === "string" && !insideDelimiters(read.text)) {
      errors.push("result.read.text must be inside the untrusted-content delimiters");
    }
    if (typeof read.selection === "string" && !insideDelimiters(read.selection)) {
      errors.push("result.read.selection must be inside the untrusted-content delimiters");
    }
    if (!isObject(read.part) || read.part.kind !== "overview") {
      errors.push("result.read.part must be an overview");
    } else checkReadPart(read.part, errors, "result.read.part");
  } else if ("unread" in result && !(STEP_UNREAD as readonly unknown[]).includes(result.unread)) {
    errors.push(`result.unread must be one of ${STEP_UNREAD.join(", ")}`);
  }
}

/**
 * `agent-open`'s result: the tab's id; asked with `elements`, also the page it loaded and its
 * element list, or why there is none (issue #584); asked with `read`, the page's overview, or
 * why there is none (lean-page-reading Design 13).
 */
function checkOpenResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    [
      "tab",
      "url",
      "title",
      "elements",
      "dropped",
      "repeated",
      "offscreen",
      "alike",
      "kept",
      "unlisted",
      "loadError",
      "read",
      "unread",
      "idle",
      "count",
      "main",
    ],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["tab"] }, errors);
  // docs/specs/agent-one-question.md behaviours 15 and 16: the idle tab it loaded into, or how
  // many tabs the session holds once it opened a new one.
  if ("idle" in result && result.idle !== true) errors.push("result.idle must be true");
  if ("count" in result && !(isCount(result.count) && (result.count as number) >= 1)) {
    errors.push("result.count must be an integer from 1");
  }
  if ("idle" in result && "count" in result) {
    errors.push("result.idle and result.count do not come together");
  }
  // agent-main-tab behaviour 5: the session's main tab it loaded into.
  if ("main" in result && result.main !== true) errors.push("result.main must be true");
  if ("main" in result && ("idle" in result || "count" in result)) {
    errors.push("result.main comes with neither result.idle nor result.count");
  }
  checkStepRead(result, errors);
  if ("elements" in result || "dropped" in result || "unlisted" in result) {
    checkFields(result, "result", { strings: ["url", "title"] }, errors);
    checkStepList(result, errors);
  } else if ("url" in result || "title" in result) {
    errors.push("result.url and result.title come only with result.elements or result.unlisted");
  } else checkLoadError(result, errors);
}

/**
 * `agent-console`'s result (mcp-forms F22, F24; security.md M31): the page, Vimma's clock when
 * it read them, its errors and its failed requests each inside the untrusted-content
 * delimiters, and how many entries were left out.
 */
function checkConsoleResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    ["url", "title", "time", "errors", "requests", "dropped"],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  if (!isCount(result.time)) errors.push("result.time must be a non-negative integer");
  for (const key of ["errors", "requests"]) {
    if (!insideDelimiters(result[key])) {
      errors.push(`result.${key} must be inside the untrusted-content delimiters`);
    }
  }
  if (!isCount(result.dropped)) errors.push("result.dropped must be a non-negative integer");
}

/** The longest a wait's result may say it took: twice its bound, for a probe that ran late. */
const MAX_WAITED_MS = 2 * AGENT_WAIT_FOR.maxS * 1000;

/**
 * `agent-inspect`'s result (agent-browser-parity P22): the page, the element's tag, attributes
 * and styles inside the untrusted-content delimiters, its box and whether it is visible, and
 * Vimma's own words: in a frame, what kind of secret it is, how many aria- attributes were left
 * out. Never a value.
 */
function checkInspectResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    ["url", "title", "element", "box", "visible", "frame", "secret", "left"],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  if (!insideDelimiters(result.element)) {
    errors.push("result.element must be inside the untrusted-content delimiters");
  }
  if (!parseInspectBox(result.box)) {
    errors.push("result.box must be whole numbers x, y, width and height");
  }
  if (typeof result.visible !== "boolean") errors.push("result.visible must be a boolean");
  if ("frame" in result && result.frame !== true) {
    errors.push("result.frame must be true when present");
  }
  if ("secret" in result && !INSPECT_SECRETS.includes(result.secret as string)) {
    errors.push('result.secret must be "password", "card" or "code"');
  }
  const left = result.left as number;
  if ("left" in result && !(isCount(left) && left > 0 && left <= INSPECT_LEFT_MAX)) {
    errors.push(`result.left must be an integer from 1 to ${INSPECT_LEFT_MAX}`);
  }
}

/**
 * `agent-wait`'s result (agent-browser-parity behaviour 10): the page, which of the asked things
 * was found or null when the time ran out, and how long the wait took in ms, within twice its
 * bound; nothing of the page's text.
 */
function checkWaitResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    [
      "url",
      "title",
      "found",
      "waited",
      "absent",
      "changed",
      ...WAIT_LIST_FIELDS,
      ...STEP_READ_FIELDS,
    ],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  const found = result.found;
  if (!(found === null || (WAIT_FOUND as readonly unknown[]).includes(found))) {
    errors.push(`result.found must be one of ${WAIT_FOUND.join(", ")}, or null`);
  }
  if (!isInt(result.waited, 0, MAX_WAITED_MS)) {
    errors.push(`result.waited must be a whole number of ms from 0 to ${MAX_WAITED_MS}`);
  }
  // agent-browser-parity-2 decision 10: "was never there" only for a condition that can go.
  if (
    "absent" in result &&
    !(result.absent === true && (found === "text_gone" || found === "query_gone"))
  ) {
    errors.push("result.absent comes only with found text_gone or query_gone, and is true");
  }
  // Decision 9: the names of the fields that changed, from Vimma's fixed list, never their values.
  const names: readonly unknown[] = [...CHANGE_FIELDS, ...CHANGE_GONE];
  const changed = result.changed;
  const named =
    Array.isArray(changed) &&
    changed.length > 0 &&
    new Set(changed).size === changed.length &&
    changed.every((c) => names.includes(c));
  if (("changed" in result || found === "changes") && !(named && found === "changes")) {
    errors.push(
      "result.changed must name the fields that changed, and comes only with found changes",
    );
  }
  // Behaviour 11: a wait that ran out of time returns neither a list nor a read.
  if (found === null && [...WAIT_LIST_FIELDS, ...STEP_READ_FIELDS].some((k) => k in result)) {
    errors.push("a wait that ran out of time returns no element list and no read");
    return;
  }
  checkStepList(result, errors);
  checkStepRead(result, errors);
}

/** A wait's result fields of its element list, as a step's (decision 19). */
const WAIT_LIST_FIELDS = [
  "elements",
  "dropped",
  "repeated",
  "offscreen",
  "alike",
  "kept",
  "unlisted",
  "loadError",
];
/** The conditions a wait takes (agent-browser-parity-2 behaviour 11). */
const WAIT_ARGS = ["text", "query", "text_gone", "query_gone", "changes"];

/** The image types a screenshot comes in (mcp-forms F19). */
const SCREENSHOT_TYPES = Object.freeze(["image/png", "image/jpeg"]);
/**
 * The longest result line of a saved screenshot: a name of 100 characters, words, and the folder
 * as shown, which `[mcp] download_dir` may set to an absolute path of up to PATH_MAX (4,096).
 */
const SCREENSHOT_SAVED_MAX = 4400;
/** Base64 of at least one byte, padded: what `convertToBlob`'s bytes encode to. */
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/**
 * `agent-screenshot`'s result (mcp-forms F19, F20; security.md M31): the page, a PNG or JPEG in
 * base64 that fits the reply line, its size in pixels, and with labels asked how many were drawn
 * and whether the element list was stale; `crop` when it is the box of one element
 * (agent-browser-parity behaviour 9), whose labels are those of the elements inside it and never
 * stale, since the crop itself is refused for a stale list (agent-browser-parity-2 behaviour 20);
 * `clipped` when that box reaches past the screen (agent-browser-parity-2 behaviour 15).
 */
function checkScreenshotResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    [
      "url",
      "title",
      "mimeType",
      "data",
      "width",
      "height",
      "labels",
      "stale",
      "crop",
      "clipped",
      "saved",
    ],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  // agent-browser-parity P19: a screenshot saved with save_as is a file, and the result one line
  // that names it, in place of the image.
  const saved = "saved" in result;
  if (saved) {
    const line = result.saved;
    if (
      typeof line !== "string" ||
      !line ||
      line.length > SCREENSHOT_SAVED_MAX ||
      /[\r\n\u2028\u2029]/.test(line)
    ) {
      errors.push(`result.saved must be one line of at most ${SCREENSHOT_SAVED_MAX} characters`);
    }
    if ("mimeType" in result || "data" in result) {
      errors.push("result.saved comes without result.mimeType and result.data");
    }
  } else if (!(SCREENSHOT_TYPES as readonly unknown[]).includes(result.mimeType)) {
    errors.push(`result.mimeType must be one of ${SCREENSHOT_TYPES.join(", ")}`);
  }
  const data = result.data;
  if (
    !saved &&
    (typeof data !== "string" ||
      !data ||
      data.length > AGENT_SCREENSHOT.base64 ||
      !BASE64.test(data))
  ) {
    errors.push(`result.data must be base64 of at most ${AGENT_SCREENSHOT.base64} characters`);
  }
  if (!isInt(result.width, 1, AGENT_SCREENSHOT.width)) {
    errors.push(`result.width must be an integer from 1 to ${AGENT_SCREENSHOT.width}`);
  }
  if (!isInt(result.height, 1, AGENT_SCREENSHOT.height)) {
    errors.push(`result.height must be an integer from 1 to ${AGENT_SCREENSHOT.height}`);
  }
  if ("labels" in result && !isCount(result.labels)) {
    errors.push("result.labels must be a non-negative integer");
  }
  if ("stale" in result) {
    if (!("labels" in result)) errors.push("result.stale comes only with result.labels");
    else if (result.stale !== true) errors.push("result.stale must be true when present");
  }
  if ("crop" in result) {
    if (result.crop !== true) errors.push("result.crop must be true when present");
    else if ("stale" in result) errors.push("result.crop comes without result.stale");
  }
  if ("clipped" in result) {
    if (!("crop" in result)) errors.push("result.clipped comes only with result.crop");
    else if (result.clipped !== true) errors.push("result.clipped must be true when present");
  }
}

/** A host name: letters, digits, dots, hyphens and the brackets and colons of an IPv6 address. */
const HOST = /^[A-Za-z0-9.\-[\]:]{1,253}$/;

/**
 * `agent-activate`'s result (mcp-forms F11, F16): the page after the click, a dialog it opened
 * with its text inside the untrusted-content delimiters, the host of a submission Vimma stopped,
 * why the wait stopped early, and what changed in place when no page loaded (#510).
 */
// Stryker disable next-line ArrayDeclaration: every caller passes extra, so the default is never used
function checkActivateResult(result: Obj, errors: string[], extra: string[] = []) {
  noExtraFields(
    result,
    [
      "url",
      "title",
      "loading",
      "navigated",
      "dialog",
      "blocked",
      "stopped",
      "changed",
      "on",
      "focused",
      "elements",
      "dropped",
      "repeated",
      "offscreen",
      "alike",
      "kept",
      "unlisted",
      "loadError",
      ...extra,
    ],
    errors,
    "result.",
  );
  checkStepList(result, errors);
  // A hover takes no read: its read and unread were refused above as unknown fields.
  if (extra.includes("read")) checkStepRead(result, errors);
  checkFields(
    result,
    "result",
    { strings: ["url", "title"], flags: ["loading", "navigated"] },
    errors,
  );
  if ("dialog" in result) {
    const d = result.dialog;
    if (!isObject(d)) errors.push("result.dialog must be an object");
    else {
      noExtraFields(d, ["type", "text"], errors, "result.dialog.");
      if (!(DIALOG_TYPES as readonly unknown[]).includes(d.type)) {
        errors.push(`result.dialog.type must be one of ${DIALOG_TYPES.join(", ")}`);
      }
      if (!insideDelimiters(d.text)) {
        errors.push("result.dialog.text must be inside the untrusted-content delimiters");
      }
    }
  }
  if ("blocked" in result && !(typeof result.blocked === "string" && HOST.test(result.blocked))) {
    errors.push("result.blocked must be a host");
  }
  if ("stopped" in result && !(ACTIVATE_STOPS as readonly unknown[]).includes(result.stopped)) {
    errors.push(
      `result.stopped must be ${ACTIVATE_STOPS.join(
        // Stryker disable next-line StringLiteral: ACTIVATE_STOPS holds one word, so the separator is never written
        " or ",
      )}`,
    );
  }
  if (
    "changed" in result &&
    !(
      Array.isArray(result.changed) &&
      new Set(result.changed).size === result.changed.length &&
      result.changed.every((c) => (ACTIVATE_CHANGES as readonly unknown[]).includes(c))
    )
  ) {
    errors.push(`result.changed must be a list of distinct ${ACTIVATE_CHANGES.join(", ")}`);
  }
  // #2618: Vimma's labels of the listed elements a state change turned on or focused, only with
  // the word that says so.
  const said = (words: readonly string[]) =>
    Array.isArray(result.changed) && result.changed.some((c) => words.includes(c as string));
  if (
    "on" in result &&
    !(
      said(TURNED_ON) &&
      Array.isArray(result.on) &&
      result.on.length >= 1 &&
      result.on.length <= MAX_TURNED_ON &&
      new Set(result.on).size === result.on.length &&
      result.on.every(isAgentLabel)
    )
  ) {
    errors.push(
      `result.on must be 1 to ${MAX_TURNED_ON} distinct labels of a selected, checked or pressed change`,
    );
  }
  if ("focused" in result && !(said(["focus"]) && isAgentLabel(result.focused))) {
    errors.push("result.focused must be a label of a focus change");
  }
}

/**
 * `agent-hover`'s result (docs/specs/hover.md decision 9): the page after the hover as after a
 * click, and whether the hover still holds; or, for a release, whether there was one to end.
 */
function checkHoverResult(result: Obj, errors: string[]) {
  if ("released" in result) {
    if ("hovered" in result) {
      errors.push("result.hovered and result.released do not come together");
      return;
    }
    noExtraFields(result, ["url", "title", "released"], errors, "result.");
    checkFields(result, "result", { strings: ["url", "title"], flags: ["released"] }, errors);
    return;
  }
  checkActivateResult(result, errors, ["hovered", "matched"]);
  checkFields(result, "result", { flags: ["hovered"] }, errors);
  checkMatched(result, errors);
}

/**
 * `agent-fill`'s result (mcp-forms F12): how many fields were set, the labels of those whose
 * value the page put back, then the page as after a click (F11, F16).
 */
function checkFillResult(result: Obj, errors: string[]) {
  checkActivateResult(result, errors, ["filled", "reset", "matched", ...STEP_READ_FIELDS]);
  checkMatched(result, errors);
  if (!isCount(result.filled)) errors.push("result.filled must be a non-negative integer");
  if (
    "reset" in result &&
    !(Array.isArray(result.reset) && result.reset.every((l) => isAgentLabel(l)))
  ) {
    errors.push("result.reset must be a list of labels");
  }
}

/**
 * What a step that named its element by a match acted on (docs/specs/agent-act-by-match.md
 * behaviour 9): the label of each element, in the order the call named them, and their lines as
 * a list's, inside the untrusted-content delimiters.
 */
function checkMatched(result: Obj, errors: string[]) {
  if (!("matched" in result)) return;
  const m = result.matched;
  const good =
    isObject(m) &&
    Object.keys(m).every((k) => k === "labels" || k === "elements") &&
    Array.isArray(m.labels) &&
    m.labels.length >= 1 &&
    m.labels.length <= AGENT_FILL.fields &&
    m.labels.every((l) => isAgentLabel(l)) &&
    insideDelimiters(m.elements);
  if (!good) {
    errors.push(
      `result.matched must have labels, 1 to ${AGENT_FILL.fields} labels, and elements inside ` +
        "the untrusted-content delimiters",
    );
  }
}

/**
 * A step refused because its match was not exactly one element (behaviours 6 and 7): the page,
 * how many matched, `complete: false` when the search could not cover the page, and, for a
 * connection that may list the page, the candidates as a list inside the delimiters; for a fill,
 * which of its fields it was. Nothing of the step, which did not run.
 */
function checkAmbiguousResult(result: Obj, errors: string[], fill: boolean) {
  noExtraFields(result, ["url", "title", "ambiguous"], errors, "result.");
  checkFields(result, "result", { strings: ["url", "title"] }, errors);
  const a = result.ambiguous;
  const good =
    isObject(a) &&
    Object.keys(a).every((k) =>
      ["count", "complete", "elements", ...(fill ? ["field"] : [])].includes(k),
    ) &&
    isCount(a.count) &&
    (!("complete" in a) || a.complete === false) &&
    (!("elements" in a) || insideDelimiters(a.elements)) &&
    (!("field" in a) || (isCount(a.field) && (a.field as number) < AGENT_FILL.fields));
  if (!good) {
    errors.push(
      "result.ambiguous must have count, a non-negative integer, and may have complete: false " +
        "and elements inside the untrusted-content delimiters",
    );
  }
}

/**
 * `agent-keys`'s result (mcp-drive D16): the page after the steps, each step, why it stopped,
 * the last find's outcome, and `f`'s link list (D12) inside the untrusted-content delimiters
 * with how many links were left out (security.md M21).
 */
function checkKeysResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    ["url", "title", "loading", "scroll", "steps", "stopped", "find", "links", "dropped"],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["url", "title"], flags: ["loading"] }, errors);
  const y = isObject(result.scroll) ? result.scroll.y : undefined;
  if (typeof y !== "number" || !(y >= 0 && y <= 1)) {
    errors.push("result.scroll.y must be a number from 0 to 1");
  }
  if (!Array.isArray(result.steps)) errors.push("result.steps must be an array");
  else {
    result.steps.forEach((step, i) => {
      if (!isObject(step)) {
        errors.push(`result.steps[${i}] must be an object`);
        return;
      }
      noExtraFields(step, ["keys", "action", "ok", "note"], errors, `result.steps[${i}].`);
      checkFields(
        step,
        `result.steps[${i}]`,
        { strings: ["keys", "action"], flags: ["ok"] },
        errors,
      );
      if ("note" in step && typeof step.note !== "string") {
        errors.push(`result.steps[${i}].note must be a string`);
      }
    });
  }
  if ("stopped" in result && !(KEYS_STOPS as readonly unknown[]).includes(result.stopped)) {
    errors.push(`result.stopped must be one of ${KEYS_STOPS.join(", ")}`);
  }
  if ("links" in result !== "dropped" in result) {
    errors.push("result.links and result.dropped come together");
  } else if ("links" in result) {
    if (!insideDelimiters(result.links)) {
      errors.push("result.links must be inside the untrusted-content delimiters");
    }
    if (!isCount(result.dropped)) errors.push("result.dropped must be a non-negative integer");
  }
  if ("find" in result) {
    if (!isObject(result.find)) errors.push("result.find must be an object");
    else {
      const shape = { strings: ["query"], flags: ["found", "wrapped"] };
      checkFields(result.find, "result.find", shape, errors);
    }
  }
}

/**
 * `agent-api-find`'s result (agent-apis behaviours 9 and 10, decision 14): the services, in
 * the service files' own words, never a token; or a service's operation lines, or one operation's
 * signature, inside the untrusted-content delimiters, since a description is someone else's text.
 */
function checkApiFindResult(result: Obj, errors: string[]) {
  const kinds = ["services", "operations", "signature"].filter((k) => k in result);
  if (kinds.length !== 1) {
    errors.push("result has services, operations or a signature, one of them");
    return;
  }
  if (kinds[0] === "services") {
    noExtraFields(result, ["services", "proposals"], errors, "result.");
    // agent-apis behaviour 22: there, as false, only while `[mcp] api_propose` is "off".
    if ("proposals" in result && result.proposals !== false) {
      errors.push("result.proposals must be false when present");
    }
    if (!Array.isArray(result.services)) {
      errors.push("result.services must be an array");
      return;
    }
    result.services.forEach((s, i) => {
      const at = `result.services[${i}]`;
      if (!isObject(s)) {
        errors.push(`${at} must be an object`);
        return;
      }
      noExtraFields(
        s,
        [
          "name",
          "host",
          "auth",
          "token",
          "operations",
          "proposed",
          "tried",
          "left_out",
          "recorded",
          "approved",
          "stale",
          "sign_in",
        ],
        errors,
        `${at}.`,
      );
      checkFields(s, at, { strings: ["name", "host"], flags: ["token", "proposed"] }, errors);
      // agent-apis behaviour 55: a tried service carries the marker, and only as true.
      if ("tried" in s && s.tried !== true) errors.push(`${at}.tried must be true when present`);
      if (s.tried === true && s.proposed === true) {
        errors.push(`${at} cannot be both tried and proposed`);
      }
      if (s.auth !== "none" && s.auth !== "token")
        errors.push(`${at}.auth must be "none" or "token"`);
      if (s.operations !== null && !isCount(s.operations)) {
        errors.push(`${at}.operations must be a non-negative integer or null`);
      }
      // agent-apis behaviour 54: there only when operations were left out for their servers.
      if ("left_out" in s && (!isCount(s.left_out) || s.left_out === 0)) {
        errors.push(`${at}.left_out must be a positive integer when present`);
      }
      checkRecordedRow(s, at, errors);
    });
    return;
  }
  checkFields(result, "result", { strings: ["service"] }, errors);
  // recorded-apis behaviour 15: a seen list nobody approved yet says so, and only as false.
  if ("approved" in result && result.approved !== false) {
    errors.push("result.approved must be false when present");
  }
  if (kinds[0] === "operations") {
    noExtraFields(result, ["service", "operations", "count", "approved"], errors, "result.");
    if (!insideDelimiters(result.operations)) {
      errors.push("result.operations must be inside the untrusted-content delimiters");
    }
    if (!isCount(result.count)) errors.push("result.count must be a non-negative integer");
  } else {
    noExtraFields(result, ["service", "signature", "approved"], errors, "result.");
    if (!insideDelimiters(result.signature)) {
      errors.push("result.signature must be inside the untrusted-content delimiters");
    }
  }
}

/**
 * A recorded service's markers in `agent-api-find`'s list (recorded-apis behaviours 15 and 29):
 * `recorded` only as true; with it, `approved` only as false (a seen list nobody approved yet)
 * and `stale`, a positive count. A recorded service has no token: its calls carry the
 * container's cookies (behaviour 24), so its row says `auth: "none"` and `token: false`.
 */
function checkRecordedRow(s: Obj, at: string, errors: string[]) {
  if ("recorded" in s && s.recorded !== true) {
    errors.push(`${at}.recorded must be true when present`);
  }
  if ("approved" in s && s.approved !== false) {
    errors.push(`${at}.approved must be false when present`);
  }
  if ("stale" in s && (!isCount(s.stale) || s.stale === 0)) {
    errors.push(`${at}.stale must be a positive integer when present`);
  }
  if (s.recorded !== true && ("approved" in s || "stale" in s)) {
    errors.push(`${at}.approved and stale are for a recorded service`);
  }
  if (s.recorded === true && (s.auth !== "none" || s.token !== false)) {
    errors.push(`${at} is recorded: its auth is "none" and its token false`);
  }
  checkSignIn(s, at, errors);
}

/** What `sign_in` says (recorded-apis behaviour 44). */
const SIGN_INS = ["workspace", "conversation", "shared"];

/**
 * A recorded row's or proposal's `sign_in` (recorded-apis behaviour 44): whose sign-in this
 * caller's calls use, `workspace` (the agent workspace's, an MCP agent's own), `conversation` (a
 * conversation's own) or `shared` (the agent workspace's, which a conversation's own pages do
 * not have). Only with `recorded`, since a published service's calls carry no sign-in.
 */
function checkSignIn(o: Obj, at: string, errors: string[]) {
  if (!("sign_in" in o)) return;
  if (o.recorded !== true) errors.push(`${at}.sign_in is for a recorded service`);
  else if (
    // Stryker disable next-line ConditionalExpression: SIGN_INS.includes refuses every value that is no string; the typeof narrows
    typeof o.sign_in !== "string" ||
    !SIGN_INS.includes(o.sign_in)
  ) {
    errors.push(`${at}.sign_in must be "workspace", "conversation" or "shared"`);
  }
}

/**
 * `agent-api-call`'s result (agent-apis behaviours 12 and 14, decision 8): Vimma's header line,
 * the reply and the next page's address inside the untrusted-content delimiters, the status,
 * the wait a 429 asks for, and what to do next when the service did not answer with a success.
 */
function checkApiCallResult(result: Obj, errors: string[]) {
  if ("items" in result) {
    checkApiBatchResult(result, errors);
    return;
  }
  if ("saved" in result) {
    checkApiSavedResult(result, errors);
    return;
  }
  noExtraFields(
    result,
    ["header", "body", "status", "next", "retryAfter", "problem"],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["header"] }, errors);
  if (!insideDelimiters(result.body)) {
    errors.push("result.body must be inside the untrusted-content delimiters");
  }
  if (!isInt(result.status, 100, 599))
    errors.push("result.status must be an HTTP status from 100 to 599");
  if ("next" in result && !insideDelimiters(result.next)) {
    errors.push("result.next must be inside the untrusted-content delimiters");
  }
  for (const key of ["retryAfter", "problem"]) {
    if (key in result && typeof result[key] !== "string")
      errors.push(`result.${key} must be a string`);
  }
}

/**
 * A saved reply's result (docs/specs/agent-export.md behaviour 17): the call's header line, its
 * status and Vimma's one line in place of the reply; no body, so nothing of the reply.
 */
function checkApiSavedResult(result: Obj, errors: string[]) {
  noExtraFields(result, ["header", "status", "saved"], errors, "result.");
  checkFields(result, "result", { strings: ["header", "saved"] }, errors);
  if (typeof result.saved === "string" && /[\r\n\u2028\u2029]/.test(result.saved)) {
    errors.push("result.saved must be one line");
  }
  if (!isInt(result.status, 200, 299)) errors.push("result.status must be an HTTP status of 2xx");
}

/**
 * A batch's result (agent-apis behaviour 38): Vimma's summary, one header line an item, in
 * order, each reply inside the untrusted-content delimiters, and whether every item was sent and
 * answered below 400.
 */
function checkApiBatchResult(result: Obj, errors: string[]) {
  noExtraFields(result, ["summary", "items", "complete"], errors, "result.");
  checkFields(result, "result", { strings: ["summary"] }, errors);
  if (typeof result.complete !== "boolean") errors.push("result.complete must be a boolean");
  const items = result.items;
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_API_CALLS) {
    errors.push(`result.items must be a list of 1 to ${MAX_API_CALLS} items`);
    return;
  }
  for (const [i, item] of items.entries()) {
    if (!isObject(item)) {
      errors.push(`result.items[${i}] must be an object`);
      continue;
    }
    noExtraFields(item, ["header", "body"], errors, `result.items[${i}].`);
    if (typeof item.header !== "string") errors.push(`result.items[${i}].header must be a string`);
    if ("body" in item && !insideDelimiters(item.body)) {
      errors.push(`result.items[${i}].body must be inside the untrusted-content delimiters`);
    }
  }
}

/**
 * `agent-api-propose`'s result (agent-apis behaviours 24, 31 and 55): the name added to apis/,
 * tried in memory for this agent alone, or widened for it, and its operations, nothing of the
 * description's.
 */
function checkApiProposeResult(result: Obj, errors: string[]) {
  const key = "tried" in result ? "tried" : "widened" in result ? "widened" : "added";
  noExtraFields(result, [key, "operations", "recorded", "sign_in"], errors, "result.");
  checkFields(result, "result", { strings: [key] }, errors);
  if (!isCount(result.operations)) errors.push("result.operations must be a non-negative integer");
  // recorded-apis behaviour 18: a proposal of a recording says so, and only as true.
  if ("recorded" in result && result.recorded !== true) {
    errors.push("result.recorded must be true when present");
  }
  checkSignIn(result, "result", errors);
}

/**
 * `agent-api-record`'s result (docs/specs/recorded-apis.md behaviours 48 and 52): the name, the
 * site, whether it runs, its caps or its counts, and why it had ended; no value of the traffic.
 */
function checkApiRecordResult(result: Obj, errors: string[]) {
  noExtraFields(
    result,
    [
      "recording",
      "site",
      "state",
      "minutes",
      "requests",
      "operations",
      "excluded",
      "telemetry",
      "reason",
      "replace_asked",
      "not_covered",
    ],
    errors,
    "result.",
  );
  checkFields(result, "result", { strings: ["recording", "site"] }, errors);
  if (result.state !== "recording" && result.state !== "stopped") {
    errors.push('result.state must be "recording" or "stopped"');
  }
  for (const key of ["minutes", "requests", "operations", "excluded", "telemetry"]) {
    if (key in result && !isCount(result[key])) {
      errors.push(`result.${key} must be a non-negative integer`);
    }
  }
  if ("reason" in result && !RECORD_STOPS.includes(result.reason as string)) {
    errors.push(`result.reason must be one of ${RECORD_STOPS.join(", ")}`);
  }
  if ("replace_asked" in result && typeof result.replace_asked !== "boolean") {
    errors.push("result.replace_asked must be a boolean");
  }
  // recorded-apis behaviour 69: one line as Vimma wrapped it, since it names hosts a page chose.
  if (
    "not_covered" in result &&
    !(
      insideDelimiters(result.not_covered) &&
      /^[^\r\n\u2028\u2029]+$/.test(
        String(result.not_covered).slice(UNTRUSTED_OPEN.length + 1, -(UNTRUSTED_CLOSE.length + 1)),
      )
    )
  ) {
    errors.push("result.not_covered must be one line inside the untrusted-content delimiters");
  }
}

/**
 * The agent commands whose result shows a page, which may name the services whose `sites` hold
 * the page's host (docs/specs/agent-apis.md behaviour 21).
 */
export const API_HINT_COMMANDS = Object.freeze([
  "agent-read",
  "agent-open",
  "agent-keys",
  "agent-elements",
  "agent-activate",
  "agent-press",
  "agent-fill",
  "agent-hover",
  "agent-screenshot",
  "agent-console",
]);
/** The most services one hint names: the service files' limit (apis-file.ts, MAX_SERVICES). */
const MAX_API_HINT = 32;

/**
 * `agent-save`'s result (agent-export behaviour 11): the name Vimma used, its rows (null for a
 * type that has none), lines and bytes and the folder as shown; nothing of the text.
 */
function checkSaveResult(result: Obj, errors: string[]) {
  noExtraFields(result, ["saved", "rows", "lines", "bytes", "dir"], errors, "result.");
  checkFields(result, "result", { strings: ["saved", "dir"] }, errors);
  if (!(result.rows === null || isCount(result.rows))) {
    errors.push("result.rows must be a non-negative integer or null");
  }
  for (const key of ["lines", "bytes"]) {
    if (!isCount(result[key])) errors.push(`result.${key} must be a non-negative integer`);
  }
}

/**
 * `agent-help`'s result (docs/specs/agent-help.md behaviours 16 and 24): Vimma's text, and the
 * section it read, for the transcript's step and source lines; its address is the bundled page's.
 */
function checkHelpResult(result: Obj, errors: string[]) {
  noExtraFields(result, ["text", "section"], errors, "result.");
  if (typeof result.text !== "string") errors.push("result.text must be a string");
  const s = result.section;
  if (!isObject(s)) {
    errors.push("result.section must be an object");
    return;
  }
  noExtraFields(s, ["number", "title", "url"], errors, "result.section.");
  if (!isInt(s.number, 1, MAX_HELP_SECTION)) {
    errors.push(`result.section.number must be an integer from 1 to ${MAX_HELP_SECTION}`);
  }
  if (typeof s.title !== "string") errors.push("result.section.title must be a string");
  if (typeof s.url !== "string" || !s.url.startsWith(`${HELP_PAGE}#`)) {
    errors.push(`result.section.url must be an address of ${HELP_PAGE}`);
  }
}

/** The fields of each kind of read part, and whether each may be null. */
const READ_PARTS: Record<string, Record<string, "count" | "count?" | "flag">> = {
  overview: { sections: "count", length: "count", cut: "flag" },
  section: { n: "count", offset: "count", length: "count", next: "count?", cut: "flag" },
  find: { more: "flag" },
  range: { from: "count", to: "count", total: "count", next: "count?" },
};

/**
 * `agent-read`'s `part` (lean-page-reading Design 1 to 6): what a part of the page's text
 * holds, as numbers and flags only, so that nothing of the page's stands outside the
 * untrusted-content delimiters (security.md M7). `at` names it in the errors: a step's read
 * holds one too (Design 13).
 */
function checkReadPart(part: unknown, errors: string[], at: string = "result.part") {
  const kind = isObject(part) ? part.kind : undefined;
  const fields = typeof kind === "string" && Object.hasOwn(READ_PARTS, kind) && READ_PARTS[kind];
  if (!isObject(part) || !fields) {
    errors.push(`${at}.kind must be one of ${Object.keys(READ_PARTS).join(", ")}`);
    return;
  }
  const names = Object.keys(fields);
  noExtraFields(
    part,
    ["kind", ...names, ...(kind === "find" ? ["passages"] : [])],
    errors,
    `${at}.`,
  );
  for (const [name, type] of Object.entries(fields)) {
    const v = part[name];
    const ok =
      type === "flag" ? typeof v === "boolean" : isCount(v) || (type === "count?" && v === null);
    if (!ok) errors.push(`${at}.${name} must be ${type === "flag" ? "a boolean" : "a count"}`);
  }
  if (kind === "find") {
    const { passages } = part;
    if (!Array.isArray(passages) || passages.length > 10) {
      errors.push(`${at}.passages must be an array of at most 10`);
      return;
    }
    passages.forEach((p, i) => {
      if (
        !isObject(p) ||
        Object.keys(p).some((k) => k !== "section" && k !== "offset") ||
        !isCount(p.offset) ||
        !(p.section === null || isCount(p.section))
      ) {
        errors.push(`${at}.passages[${i}] must be a section (or null) and an offset`);
      }
    });
  }
}

function checkAgentResult(result: Obj, command: string | undefined, errors: string[]) {
  const rest = { ...result };
  // Stryker disable next-line StringLiteral: checkAgentResult runs only for an agent command, so command is never undefined
  const showsPage = API_HINT_COMMANDS.includes(command ?? "");
  if ("api" in result) {
    // Only service names, Vimma's own words: never a page's text.
    const api = result.api;
    if (!showsPage) {
      errors.push("result.api is only for a result that shows a page");
    } else if (
      !Array.isArray(api) ||
      api.length < 1 ||
      api.length > MAX_API_HINT ||
      !api.every(isApiService)
    ) {
      errors.push(`result.api must be a list of 1 to ${MAX_API_HINT} service names`);
    }
    delete rest.api;
  }
  if ("notes" in result) {
    // docs/specs/agent-site-notes.md behaviour 12: the fixed kinds, and a search line's checked
    // pattern, which is all of the site's that a note holds (security.md M123).
    if (!showsPage) {
      errors.push("result.notes is only for a result that shows a page");
    } else {
      try {
        siteNotesText(result.notes as Parameters<typeof siteNotesText>[0]);
      } catch {
        errors.push("result.notes must be 1 to 6 lines of the fixed kinds");
      }
    }
    delete rest.notes;
  }
  checkPageResult(rest, command, errors);
}

function checkPageResult(result: Obj, command: string | undefined, errors: string[]) {
  if (command === "agent-hello") {
    checkFields(result, "result", { strings: ["workspace"], flags: ["exists"] }, errors);
  } else if (command === "agent-tabs") {
    if (!Array.isArray(result.tabs)) {
      errors.push("result.tabs must be an array");
      return;
    }
    result.tabs.forEach((tab, i) => {
      if (!isObject(tab)) errors.push(`result.tabs[${i}] must be an object`);
      else {
        const shape = { strings: ["id", "url", "title"], flags: ["loading"] };
        checkFields(tab, `result.tabs[${i}]`, shape, errors);
        // docs/specs/agent-one-question.md behaviour 19: whether the agent opened it.
        if ("yours" in tab && typeof tab.yours !== "boolean") {
          errors.push(`result.tabs[${i}].yours must be a boolean`);
        }
      }
    });
  } else if (command === "agent-read") {
    const shape = {
      strings: ["url", "title", "text"],
      flags: ["truncated", "background"],
      nullable: ["selection", "language"],
    };
    checkFields(result, "result", shape, errors);
    if ("part" in result) checkReadPart(result.part, errors);
  } else if (command === "agent-open") {
    checkOpenResult(result, errors);
  } else if (command === "agent-close" && result.closed !== true) {
    errors.push("result.closed must be true");
  } else if (command === "agent-show") {
    // A yes shows the tab (`shown`); under a grant the tab is marked for the user (`handed`,
    // docs/specs/agent-one-question.md behaviour 8). Exactly one of them, and true.
    if ("handed" in result) {
      noExtraFields(result, ["handed"], errors, "result.");
      if (result.handed !== true) errors.push("result.handed must be true");
    } else {
      noExtraFields(result, ["shown"], errors, "result.");
      if (result.shown !== true) errors.push("result.shown must be true");
    }
  } else if (command === "agent-bookmarklet") {
    // Nothing of the script's comes back (bookmarklets B16).
    noExtraFields(result, ["ran"], errors, "result.");
    if (result.ran !== true) errors.push("result.ran must be true");
  } else if (command === "agent-cancel") {
    checkFields(result, "result", { flags: ["cancelled"] }, errors);
  } else if (command === "agent-keys") {
    checkKeysResult(result, errors);
  } else if (command === "agent-elements") {
    checkElementsResult(result, errors);
  } else if (MATCH_COMMANDS.has(command ?? "") && "ambiguous" in result) {
    checkAmbiguousResult(result, errors, command === "agent-fill");
  } else if (command === "agent-activate") {
    // agent-browser-parity P17: a double-click whose second press did not run.
    checkActivateResult(result, errors, [...STEP_READ_FIELDS, "once", "matched"]);
    checkMatched(result, errors);
    if ("once" in result && result.once !== true) {
      errors.push("result.once must be true when present");
    }
  } else if (command === "agent-press") {
    // agent-browser-parity P16: a key's result is a click's.
    checkActivateResult(result, errors, [...STEP_READ_FIELDS, "matched"]);
    checkMatched(result, errors);
  } else if (command === "agent-fill") {
    checkFillResult(result, errors);
  } else if (command === "agent-hover") {
    checkHoverResult(result, errors);
  } else if (command === "agent-screenshot") {
    checkScreenshotResult(result, errors);
  } else if (command === "agent-console") {
    checkConsoleResult(result, errors);
  } else if (command === "agent-wait") {
    checkWaitResult(result, errors);
  } else if (command === "agent-inspect") {
    checkInspectResult(result, errors);
  } else if (command === "agent-plan") {
    // The sites as the user allowed them and whether a grant is in force; never the task back.
    noExtraFields(result, ["sites", "granted"], errors, "result.");
    if (!isPlanSites(result.sites)) errors.push(`result.${PLAN_SITES_SHAPE}`);
    if (typeof result.granted !== "boolean") errors.push("result.granted must be a boolean");
  } else if (command === "agent-api-find") {
    checkApiFindResult(result, errors);
  } else if (command === "agent-api-call") {
    checkApiCallResult(result, errors);
  } else if (command === "agent-api-propose") {
    checkApiProposeResult(result, errors);
  } else if (command === "agent-api-record") {
    checkApiRecordResult(result, errors);
  } else if (command === "agent-save") {
    checkSaveResult(result, errors);
  } else if (command === "agent-help") {
    checkHelpResult(result, errors);
  }
}

function checkStateResult(result: Obj, errors: string[]) {
  if (!(MODES as readonly unknown[]).includes(result.mode)) {
    errors.push(`result.mode must be one of ${MODES.join(", ")}`);
  }
  for (const key of ["pending", "workspace"]) {
    if (result[key] !== null && typeof result[key] !== "string") {
      errors.push(`result.${key} must be a string or null`);
    }
  }
  // A private window's state (docs/specs/private-workspace.md decision 8d): no url or title.
  if ("private" in result && typeof result.private !== "boolean") {
    errors.push("result.private must be a boolean");
  }
  const hidden = result.private === true;
  if (!Array.isArray(result.tabs)) {
    errors.push("result.tabs must be an array");
  } else {
    let selected = 0;
    result.tabs.forEach((tab, i) => {
      if (!isObject(tab)) {
        errors.push(`result.tabs[${i}] must be an object`);
        return;
      }
      if (typeof tab.id !== "string") errors.push(`result.tabs[${i}].id must be a string`);
      for (const key of ["url", "title"]) {
        if (hidden && tab[key] !== null) {
          errors.push(`result.tabs[${i}].${key} must be null in a private window`);
        } else if (!hidden && typeof tab[key] !== "string") {
          errors.push(`result.tabs[${i}].${key} must be a string`);
        }
      }
      if (typeof tab.selected !== "boolean") {
        errors.push(`result.tabs[${i}].selected must be a boolean`);
      } else if (tab.selected) selected++;
      if ("loading" in tab && typeof tab.loading !== "boolean") {
        errors.push(`result.tabs[${i}].loading must be a boolean`);
      }
      // A sleeping tab (docs/specs/tab-sleep.md, behaviour 15): listed only when true.
      if ("asleep" in tab && tab.asleep !== true) {
        errors.push(`result.tabs[${i}].asleep must be true when present`);
      }
      // A temporary container's tab (docs/specs/temporary-containers.md, decision 17).
      if ("temporary" in tab && tab.temporary !== true) {
        errors.push(`result.tabs[${i}].temporary must be true when present`);
      }
    });
    if (selected > 1) errors.push("result.tabs must have at most one selected tab");
  }
  if (!("panes" in result)) errors.push("result.panes must be present (null before split view)");
  // Every split of the workspace (docs/specs/multiple-splits.md, "Control protocol"): optional,
  // so a client works with a Vimma that predates it.
  if ("splits" in result) checkSplits(result.splits, errors);
  // The update check (docs/specs/m6a-updater.md, decision 41): optional, as `splits`.
  if ("update" in result) checkUpdate(result.update, errors);
  // What is on screen for a moment (#981): optional, as `update`.
  for (const key of ["notice", "prompt"]) {
    if (key in result && typeof result[key] !== "boolean") {
      errors.push(`result.${key} must be a boolean`);
    }
  }
  if ("chat" in result) checkChat(result.chat, hidden, errors);
  if ("agent" in result) checkAgentSegment(result.agent, errors);
  // The status bar's `↓` segment (#1006): optional, as `agent`; a word, never a file's name.
  if ("downloads" in result) checkDownloads(result.downloads, hidden, errors);
  // Whether live grep and the address bar's suggestion list have drawn all they will (#1006):
  // optional, as `downloads`; one flag each, never the query, a count or a row.
  if ("grep" in result) checkFlagObject(result.grep, "grep", "busy", hidden, errors);
  if ("urlbar" in result) checkFlagObject(result.urlbar, "urlbar", "settled", hidden, errors);
  // Whether the selected tab's PDF viewer has drawn every page in view (#1006): one flag, never
  // the page, the page count, the title or the outline.
  if ("pdf" in result) checkFlagObject(result.pdf, "pdf", "drawn", hidden, errors);
  // The setup page's screen as drawn (#1298): optional, as `pdf`; a word from SETUP_SCREENS,
  // never a choice, a search or a line a step writes.
  if ("setup" in result) checkSetup(result.setup, hidden, errors);
  // The tutorial's progress as the page shown draws it (docs/specs/tutor.md): optional, as
  // `setup`; lesson numbers and step ids from the lesson table, never the practice field's text.
  if ("tutor" in result) checkTutor(result.tutor, hidden, errors);
}

/** `state.tutor.ticked`: a step of the lesson table as `<lesson>.<step id>` (`1.bottom`). */
export const TUTOR_TICKS: readonly string[] = Object.freeze(
  LESSONS.flatMap((l) => l.steps.map((s) => `${l.n}.${s.id}`)),
);

/**
 * `state.tutor`: null unless the selected tab shows about:vimma-tutor, else `{ done, ticked }`:
 * the finished lessons' numbers, ascending, and the steps ticked on that page. Null in a private
 * window (security.md S9).
 * @param hidden  a private window's
 */
function checkTutor(value: unknown, hidden: boolean, errors: string[]) {
  if (value === null) return;
  if (!isObject(value)) {
    errors.push("result.tutor must be an object or null");
    return;
  }
  noExtraFields(value, ["done", "ticked"], errors, "result.tutor.");
  const { done, ticked } = value;
  // A lesson to read has no steps and is never finished (tutor.md decision 29).
  const lesson = (n: unknown) => LESSONS.some((l) => l.n === n && l.steps.length > 0);
  if (
    !Array.isArray(done) ||
    !done.every(lesson) ||
    done.some((n, i) => i > 0 && (n as number) <= (done[i - 1] as number))
  ) {
    errors.push("result.tutor.done must be lesson numbers, ascending");
  }
  if (!Array.isArray(ticked) || !ticked.every((t) => TUTOR_TICKS.includes(t as string))) {
    errors.push("result.tutor.ticked must be steps of the lesson table");
  }
  if (hidden) errors.push("result.tutor must be null in a private window");
}

/**
 * `state.setup.screen`: the setup page's welcome screen, a step (by its id, once its choices are
 * drawn), `loading` while a step's view loads, or a stop screen.
 */
export const SETUP_SCREENS = Object.freeze([
  "welcome",
  "loading",
  ...STEPS.map((s) => s.id),
  "stop",
]);

/**
 * `state.setup`: null unless the selected tab shows the setup page, else `{ screen }`, the
 * screen it draws as a word from SETUP_SCREENS. Null in a private window (security.md S9).
 * @param hidden  a private window's
 */
function checkSetup(value: unknown, hidden: boolean, errors: string[]) {
  if (value === null) return;
  if (!isObject(value)) {
    errors.push("result.setup must be an object or null");
    return;
  }
  noExtraFields(value, ["screen"], errors, "result.setup.");
  if (!(SETUP_SCREENS as readonly unknown[]).includes(value.screen)) {
    errors.push(`result.setup.screen must be one of ${SETUP_SCREENS.join(", ")}`);
  }
  if (hidden) errors.push("result.setup must be null in a private window");
}

/**
 * `state.grep` (`{ busy }`: live grep's search, the selected result's preview or a jump to a
 * result is still to come), `state.urlbar` (`{ settled }`: the address bar's suggestion list
 * draws all it will for the text last searched) and `state.pdf` (`{ drawn }`: the PDF viewer
 * has drawn every page in view): null while closed, else an object with that one boolean. Null
 * in a private window, whose search, typing and documents are part of its browsing
 * (security.md S9).
 * @param hidden  a private window's
 */
function checkFlagObject(
  value: unknown,
  name: string,
  flag: string,
  hidden: boolean,
  errors: string[],
) {
  if (value === null) return;
  if (!isObject(value)) {
    errors.push(`result.${name} must be an object or null`);
    return;
  }
  noExtraFields(value, [flag], errors, `result.${name}.`);
  if (typeof value[flag] !== "boolean") errors.push(`result.${name}.${flag} must be a boolean`);
  if (hidden) errors.push(`result.${name} must be null in a private window`);
}

/**
 * `state.update`'s outcomes: VimmaUpdates' (`never`: no check yet; `current`: up to date;
 * `offer`: a newer build; `unreachable`; `refused`: a manifest failed verification; `off`;
 * `source`: a build run from its objdir, which never checks).
 */
export const UPDATE_OUTCOMES = Object.freeze([
  "never",
  "current",
  "offer",
  "unreachable",
  "refused",
  "off",
  "source",
]);
/** How far the offered build got: downloading or replacing (`pending`), or `staged`. */
export const UPDATE_STAGES = Object.freeze(["none", "pending", "staged"]);

/**
 * `state.agent`: the status bar's agent segment (docs/specs/vimma-mcp.md, decision 24), or null
 * while it is hidden: how many questions wait (`◇ agent 2?`) and whether a step ran in the last
 * RAN_MS (`◇ agent ·`). An allow-list, as `chat`.
 */
function checkAgentSegment(agent: unknown, errors: string[]) {
  if (agent === null) return;
  if (!isObject(agent)) {
    errors.push("result.agent must be an object or null");
    return;
  }
  noExtraFields(agent, ["waiting", "ran", "armed"], errors, "result.agent.");
  if (!isCount(agent.waiting)) errors.push("result.agent.waiting must be a non-negative integer");
  if (typeof agent.ran !== "boolean") errors.push("result.agent.ran must be a boolean");
  if (typeof agent.armed !== "boolean") errors.push("result.agent.armed must be a boolean");
}

/**
 * `state.downloads`: which `↓` segment the status bar draws (docs/specs/downloads.md, decision
 * 9): downloads in `progress` (`↓ 42%`, `↓ 3`), all `paused`, or the last end, `done`, `failed`
 * or `blocked`. The words of core downloadSegment's `kind`.
 */
export const DOWNLOAD_SEGMENTS = Object.freeze(["progress", "paused", "done", "failed", "blocked"]);

/**
 * `state.downloads`: a word from DOWNLOAD_SEGMENTS, or null while no segment is drawn; never
 * the segment's text, a file's name or its site (security.md S9). Null in a private window,
 * whose downloads are part of its browsing, as its URLs and titles are.
 * @param hidden  a private window's
 */
function checkDownloads(downloads: unknown, hidden: boolean, errors: string[]) {
  if (downloads === null) return;
  if (!(DOWNLOAD_SEGMENTS as readonly unknown[]).includes(downloads)) {
    errors.push(`result.downloads must be null or one of ${DOWNLOAD_SEGMENTS.join(", ")}`);
  } else if (hidden) {
    errors.push("result.downloads must be null in a private window");
  }
}

/** `state.chat.view`: the agent chat window's transcript, model picker, conversations or key. */
export const CHAT_VIEWS = Object.freeze(["chat", "models", "list", "key"]);

/**
 * `state.chat`: the agent chat window's view, how many list rows and transcript entries it
 * draws, and its question slot, or null while it is closed. An allow-list of counts and flags,
 * so that no text (a row's label, an entry, the question) reaches the socket unless a change
 * here lets it (security.md S9); never open in a private window.
 * @param hidden  a private window's
 */
function checkChat(chat: unknown, hidden: boolean, errors: string[]) {
  if (chat === null) return;
  if (!isObject(chat)) {
    errors.push("result.chat must be an object or null");
    return;
  }
  if (hidden) errors.push("result.chat must be null in a private window");
  noExtraFields(chat, ["view", "rows", "entries", "question"], errors, "result.chat.");
  if (!(CHAT_VIEWS as readonly unknown[]).includes(chat.view)) {
    errors.push(`result.chat.view must be one of ${CHAT_VIEWS.join(", ")}`);
  }
  for (const key of ["rows", "entries"]) {
    if (!isCount(chat[key])) errors.push(`result.chat.${key} must be a non-negative integer`);
  }
  const { question } = chat;
  if (question === null) return;
  if (!isObject(question)) {
    errors.push("result.chat.question must be an object or null");
    return;
  }
  noExtraFields(question, ["armed"], errors, "result.chat.question.");
  if (typeof question.armed !== "boolean") {
    errors.push("result.chat.question.armed must be a boolean");
  }
}

/**
 * `state.update` from VimmaUpdates.status() and the install type: an allow-list, so that a field
 * added to the update state later reaches the socket only by a change here (decision 41). The
 * refusal's reason, the manifest's serial and key, the release and MAR URLs and the advisories
 * stay in about:vimma.
 * @param installType  null until VimmaUpdates knows it
 */
export function controlUpdateState(
  status: {
    enabled: boolean;
    outcome: string;
    checkedAt: number | null;
    stage: string;
    offer: { displayVersion: string; buildId: string; urgent: boolean } | null;
  },
  installType: string | null,
) {
  const { offer } = status;
  return {
    enabled: status.enabled,
    installType,
    outcome: status.outcome,
    // The saved result is a pref: a hand-edited time must not make every `state` invalid.
    checkedAt: isInt(status.checkedAt, 0, Number.MAX_SAFE_INTEGER) ? status.checkedAt : null,
    offer: offer
      ? { version: offer.displayVersion, buildId: offer.buildId, urgent: offer.urgent }
      : null,
    stage: status.stage,
  };
}

function checkUpdate(update: unknown, errors: string[]) {
  if (!isObject(update)) {
    errors.push("result.update must be an object");
    return;
  }
  if (typeof update.enabled !== "boolean") errors.push("result.update.enabled must be a boolean");
  if (update.installType !== null && typeof update.installType !== "string") {
    errors.push("result.update.installType must be a string or null");
  }
  if (!(UPDATE_OUTCOMES as readonly unknown[]).includes(update.outcome)) {
    errors.push(`result.update.outcome must be one of ${UPDATE_OUTCOMES.join(", ")}`);
  }
  if (update.checkedAt !== null && !isInt(update.checkedAt, 0, Number.MAX_SAFE_INTEGER)) {
    errors.push("result.update.checkedAt must be a non-negative integer or null");
  }
  const { offer } = update;
  if (offer !== null && !isObject(offer)) {
    errors.push("result.update.offer must be an object or null");
  } else if (offer !== null) {
    for (const key of ["version", "buildId"]) {
      if (typeof offer[key] !== "string")
        errors.push(`result.update.offer.${key} must be a string`);
    }
    if (typeof offer.urgent !== "boolean") {
      errors.push("result.update.offer.urgent must be a boolean");
    }
  }
  if (!(UPDATE_STAGES as readonly unknown[]).includes(update.stage)) {
    errors.push(`result.update.stage must be one of ${UPDATE_STAGES.join(", ")}`);
  }
}

function checkSplits(splits: unknown, errors: string[]) {
  if (!Array.isArray(splits)) {
    errors.push("result.splits must be an array");
    return;
  }
  splits.forEach((x, i) => {
    if (!isObject(x)) {
      errors.push(`result.splits[${i}] must be an object`);
      return;
    }
    if (!isInt(x.number, 1, 9)) {
      errors.push(`result.splits[${i}].number must be an integer from 1 to 9`);
    }
    if (typeof x.shown !== "boolean") errors.push(`result.splits[${i}].shown must be a boolean`);
  });
}

function checkResult(result: unknown, command: string | undefined, errors: string[]) {
  if (!isObject(result)) {
    errors.push("result must be an object");
    return;
  }
  if (command === "send-keys") {
    if (!isInt(result.sent, 0, MAX_ID)) errors.push("result.sent must be an integer >= 0");
    // A key opened a dialog that waits for its answer, and the keys after it were not pressed.
    if ("dialog" in result && result.dialog !== true) {
      errors.push("result.dialog must be true when present");
    }
  } else if (command === "open" && typeof result.tab !== "string") {
    errors.push("result.tab must be a string");
  } else if (command === "reload-theme" && typeof result.changed !== "boolean") {
    errors.push("result.changed must be a boolean");
  } else if (command === "state") {
    checkStateResult(result, errors);
  } else if (AGENT_COMMANDS.includes(command as string)) {
    checkAgentResult(result, command, errors);
  }
}

function checkResponse(m: Obj, command: string | undefined, errors: string[]) {
  noExtraFields(m, ["type", "id", "ok", "result", "error"], errors);
  if (m.id !== null && !isInt(m.id, 1, MAX_ID)) {
    errors.push("id must be an integer from 1 to 2^53-1 or null");
  }
  if (typeof m.ok !== "boolean") {
    errors.push("ok must be a boolean");
    return;
  }
  if (m.ok) {
    if (!("result" in m) || "error" in m) {
      errors.push("ok: true needs result and no error");
      return;
    }
    checkResult(m.result, command, errors);
    return;
  }
  if (!("error" in m) || "result" in m) {
    errors.push("ok: false needs error and no result");
    return;
  }
  const { error } = m;
  if (!isObject(error)) {
    errors.push("error must be an object");
    return;
  }
  noExtraFields(error, ["code", "message", "reason", "retryAfter"], errors, "error.");
  if (!(ERROR_CODES as readonly unknown[]).includes(error.code)) {
    errors.push(`error.code must be one of ${ERROR_CODES.join(", ")}`);
  }
  if (typeof error.message !== "string") errors.push("error.message must be a string");
  // A denial says why (protocol 2); nothing else carries a reason.
  if (error.code === "denied") {
    if (!(DENY_REASONS as readonly unknown[]).includes(error.reason)) {
      errors.push(`error.reason must be one of ${DENY_REASONS.join(", ")}`);
    }
  } else if ("reason" in error) errors.push("error.reason is only for denied");
  // A used-up rate says when the next call is allowed (issue #592).
  if ("retryAfter" in error) {
    if (error.code !== "denied" || error.reason !== "busy") {
      errors.push("error.retryAfter is only for a busy denial");
    } else if (!isInt(error.retryAfter, 1, MAX_RETRY_AFTER)) {
      errors.push(`error.retryAfter must be a whole number from 1 to ${MAX_RETRY_AFTER}`);
    }
  }
}

/**
 * A value for an error message, without calling anything on it: an object from JSON.parse can
 * carry a `toString` that is not a function, and String() would throw.
 */
function describe(v: unknown) {
  if (typeof v === "string") return JSON.stringify(v);
  if (v === null || typeof v !== "object") return String(v);
  return Array.isArray(v) ? "(an array)" : "(an object)";
}

/**
 * Validate one decoded protocol message (or the discovery file, `kind: "discovery"`).
 * Without `kind`, it is taken from the message's `type`. For responses, `command` names the
 * request's command so the result shape can be checked; without it only the envelope is.
 */
export function validateMessage(
  message: unknown,
  { kind, command }: ValidateOptions = {},
): Validation {
  const errors: string[] = [];
  if (!isObject(message)) {
    errors.push("message must be a JSON object");
    return { valid: false, errors };
  }
  if (kind !== undefined && !KINDS.includes(kind)) {
    errors.push(`unknown message kind "${kind}"`);
    return { valid: false, errors };
  }
  if (kind === "discovery") {
    checkDiscovery(message, errors);
    return { valid: errors.length === 0, errors };
  }
  const effective = kind ?? message.type;
  if (kind !== undefined && message.type !== kind) {
    errors.push(`type must be "${kind}"`);
  }
  switch (effective) {
    case "hello":
      checkHello(message, errors);
      break;
    case "challenge":
      checkChallenge(message, errors);
      break;
    case "auth":
      checkAuth(message, errors);
      break;
    case "welcome":
      checkWelcome(message, errors);
      break;
    case "request":
      checkRequest(message, errors);
      break;
    case "response":
      checkResponse(message, command, errors);
      break;
    default:
      errors.push(`unknown message type ${describe(effective)}`);
  }
  return { valid: errors.length === 0, errors };
}

/**
 * The server's framing (spec m0-control-server): bytes in, lines out. `\n` ends a line, one
 * `\r` before it is dropped, and a line over `max` bytes (`\r` not counted) is an overflow,
 * after which no more lines come out. A partial line is kept for the next push, at most
 * `max + 1` bytes of it. Pure, so the fuzzer can drive it (docs/specs/m7-fuzzing.md).
 */
export class LineFramer {
  declare max: number;
  /** the partial line, as pushed */
  declare chunks: Uint8Array[];
  declare length: number;
  declare overflow: boolean;

  constructor(max: number = MAX_LINE_LENGTH) {
    this.max = max;
    this.chunks = [];
    this.length = 0;
    this.overflow = false;
  }

  /**
   * @param bytes  kept by reference until its partial line completes
   * @returns the lines `bytes` completed, in order, without their line ends
   */
  push(bytes: Uint8Array): Uint8Array[] {
    const lines: Uint8Array[] = [];
    let start = 0;
    while (!this.overflow && start < bytes.length) {
      const nl = bytes.indexOf(0x0a, start);
      const end = nl === -1 ? bytes.length : nl;
      this.chunks.push(bytes.subarray(start, end));
      this.length += end - start;
      // One byte over the limit may be the \r of a \r\n.
      if (this.length > this.max + 1) {
        this.overflow = true;
        break;
      }
      if (nl === -1) break;
      let line = new Uint8Array(this.length);
      let at = 0;
      for (const c of this.chunks) {
        line.set(c, at);
        at += c.length;
      }
      this.chunks = [];
      this.length = 0;
      start = nl + 1;
      if (line[line.length - 1] === 0x0d) line = line.subarray(0, -1);
      if (line.length > this.max) {
        this.overflow = true;
        break;
      }
      lines.push(line);
    }
    if (this.overflow) {
      this.chunks = [];
      this.length = 0;
    }
    return lines;
  }
}

/**
 * Compare two tokens in time that depends only on their lengths, not on where they differ.
 * Empty or non-string tokens are never equal.
 */
export function tokensEqual(a: string, b: string) {
  if (typeof a !== "string" || typeof b !== "string" || a.length === 0) return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  }
  return diff === 0;
}
