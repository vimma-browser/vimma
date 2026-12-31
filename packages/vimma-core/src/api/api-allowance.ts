/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A standing allowance for writes of one operation (docs/specs/agent-apis.md behaviours 39 to 42
 * and 50, decisions 37, 42 and 43): whether a single write's question offers `m`, the shape a
 * later write must have to be covered, and the words of its log rows, notices and status bar
 * segment. The count of each allowance and its end with the grant are the gate's queue's
 * (agent/agent.ts AgentQueue); ctl/agent-api-commands.mts puts the offer in the question and checks
 * a later write against it. Nothing here reaches the network.
 *
 * A recorded service's write (docs/specs/recorded-apis.md behaviours 36 to 40, decisions 23 and
 * 24, security M89) has the same allowance with these differences: a count of 50; the words are
 * read from its GraphQL name and its path arguments' values too, and the account words
 * (ACCOUNT_WORDS) withhold `m`, also in the names of its fields and variables at every depth, as
 * does a method-override name; a short word value naming the action is read too; the offer keeps the
 * operation as recorded (RecordedCall.shape) and the caller's container, which a covered write
 * must match; its address must be on the recorded host; field names are compared at every depth,
 * a GraphQL operation's variables standing for the body; and the last path argument is free only
 * when its value holds a digit.
 */
import { PAY_PHRASES } from "../agent/agent-checkpoint.ts";
import { FORM_TYPE, encodeLiteral } from "./api-request.ts";
import { shownPath } from "./openapi-index.ts";
import {
  ACCOUNT_WORDS,
  METHOD_OVERRIDE,
  accountRaw,
  holds,
  withoutInvisible,
  wordsOf,
} from "./api-words.ts";

export { holds, wordsOf };

import type { ApiRequest } from "./api-request.ts";
import type { Operation } from "./openapi-index.ts";
import type { ApiService } from "../config/apis-file.ts";
import type { AskMode } from "../agent/agent.ts";

/**
 * How many writes after the one asked an allowance covers (decision 37): fixed, half of a batch's
 * 20, since a batch's requests are each shown and these are not.
 */
export const ALLOWANCE_WRITES = 10;
/**
 * The count of a recorded service's allowance (recorded-apis behaviour 36): a weekly shop of 40
 * basket lines asks once. AgentQueue clamps any count to it.
 */
export const RECORDED_ALLOWANCE_WRITES = 50;
/** A covered body may be twice the one asked, or this many characters when that is more. */
export const ALLOWANCE_MIN_BODY = 2000;

/**
 * Words of the writes least often undone or that reach other people (behaviour 50, decision
 * 42), matched with their endings: services use POST, PUT and PATCH for all of them.
 */
const LASTING_WORDS = Object.freeze([
  "delete",
  "remove",
  "destroy",
  "cancel",
  "revoke",
  "transfer",
  "archive",
  "merge",
  "publish",
  "invite",
  "send",
]);
/**
 * A value that may name the action (`"add"`, a GraphQL enum `REMOVE_ALL_LINES`, `cart:remove`,
 * `köp`): once trimmed, up to 128 characters without a space. Its words are read for the lists
 * and the payment phrases, so that `m` on an add never covers a remove, and for the account
 * words, since such a value may choose the field a settings write changes; free text, such as a
 * note, holds spaces and is not read.
 */
const ACTION_VALUE = /^\S{1,128}$/u;
/** How deep, and over how many names, recordedParts reads a body's field names. */
const FIELD_DEPTH = 8;
const FIELD_NAMES = 2000;
/** Forms of those words, and of C6's, that are not a stem with an ending. */
const IRREGULAR = Object.freeze(["sent", "revocation", "revocations", "paid", "bought"]);

/**
 * Whether `text` holds a word of behaviour 50's list or a payment phrase of mcp-checkpoints C6,
 * as whole words with their endings, or one of their irregular forms. recorded-propose.ts reads
 * a search's id and path by it too (recorded-apis behaviour 68).
 */
export function lastingText(text: string) {
  const words = wordsOf(text);
  if (words.some((w) => IRREGULAR.includes(w))) return true;
  return [...LASTING_WORDS, ...PAY_PHRASES].some((phrase) => holds(words, phrase));
}

/**
 * Words of a change that a search kept as a read (recorded-apis behaviour 68) must not name, in
 * its template or in the path arguments of a call, beside behaviour 50's list: a write that adds,
 * saves or sets something, and what a site hangs after a search to keep it (a subscription, an
 * alert, a history).
 */
const CHANGE_WORDS = Object.freeze([
  "save",
  "add",
  "create",
  "update",
  "set",
  "submit",
  "subscribe",
  "alert",
  "history",
  "clear",
  "reset",
  "follow",
  "vote",
  "report",
  "reserve",
  "apply",
  "register",
]);

/**
 * Whether `text` names a change (recorded-apis behaviour 68): a word of CHANGE_WORDS or of
 * lastingText's lists, with their endings, split as wordsOf splits (`addToCart` holds `add`).
 */
export function changeText(text: string) {
  const words = wordsOf(text);
  return lastingText(text) || CHANGE_WORDS.some((word) => holds(words, word));
}

/**
 * Whether an operation reads as a write that is least often undone, reaches other people, or
 * pays (behaviours 40 and 50): its id, path or summary holds a word of the list or a payment
 * phrase of mcp-checkpoints C6, as whole words with their endings. Like those phrases the list is
 * never complete (mcp-consequence K6): a doubt keeps the question, and `write_allowance = false`
 * remains for a service it does not fit.
 * For a recorded operation (recorded-apis behaviour 37) the words are read from its GraphQL name
 * and, with `request`, from the value of each of its path arguments; and an account word
 * (ACCOUNT_WORDS, ACCOUNT_RAW) there, or in the names of the request's query parameters, or of
 * its fields or variables at every depth, reads as lasting too; and so does a method-override
 * name, or a word of the lists or of the account in a query value or a body value without spaces
 * (ACTION_VALUE). A write on a settings page changes what the account signs in with, so a name
 * that reaches it anywhere in the body keeps the question.
 */
export function readsAsLasting(
  op: Pick<Operation, "id" | "path" | "summary" | "recorded">,
  request?: Readonly<ApiRequest>,
) {
  const lasting = lastingText;
  const account = (text: string) => {
    const words = wordsOf(text);
    return accountRaw(text) || ACCOUNT_WORDS.some((phrase) => holds(words, phrase));
  };
  const valuePhrase = (text: string) => {
    const words = wordsOf(text);
    return [...LASTING_WORDS, ...PAY_PHRASES].some((phrase) => holds(words, phrase));
  };
  // Stryker disable next-line StringLiteral: any text without a word of the list reads as "" does
  if ([op.id, op.path, op.summary].some((text) => lasting(text ?? ""))) return true;
  const rec = op.recorded;
  if (!rec) return false;
  // recorded-apis behaviour 37: a recorded operation has no summary, but a GraphQL name, and a
  // segment recorded as a parameter may hold the action, so its value is read too.
  // Stryker disable next-line StringLiteral: any text without a word of the lists reads as "" does
  const names = [op.id, op.path, rec.graphql?.name ?? ""];
  if (request) {
    const parts = recordedParts(op, request);
    if (parts.override) return true;
    // A path argument's, a query value's or a body value's word may name the action (review).
    for (const a of parts.args) names.push(decoded(a.value));
    if (names.some(lasting)) return true;
    // Values are read by phrase only: an irregular form (`bought`) is too common a value
    // (`FREQUENTLY_BOUGHT`) to cost a question.
    if (parts.values.some(valuePhrase)) return true;
    // A value that names an account field (`{ key: "email", value: … }`) may choose what a
    // settings write changes, as a field name does.
    if (parts.values.some(account)) return true;
    return [...names, ...parts.names].some(account);
  }
  return names.some(lasting) || names.some(account);
}

/**
 * How a single write reads (docs/specs/agent-one-question.md decision 7): `pays` when it reads as
 * paying, which is refused for every agent in every mode (security.md M128); `asks` when it reads
 * as irreversible, which asks with M72's question under a grant too; `runs` for any other, which
 * the mode `start` runs under a grant. Read from:
 * - the method: `DELETE` asks, whatever its names say;
 * - the operation's id, path template, summary and GraphQL name, and the path of the address with
 *   its arguments, decoded (for a recorded operation, also readsAsLasting's account words): a
 *   payment phrase of mcp-checkpoints C6, or `paid` or `bought`, pays; a word of LASTING_WORDS, or
 *   one of its irregular forms, asks;
 * - a short value (ACTION_VALUE: one token of at most 128 characters) at any depth of the body, a
 *   GraphQL operation's variables or a form's fields, and every query value: a payment phrase
 *   pays, a word of LASTING_WORDS asks. Text with spaces (a title, a note) is free text and not
 *   read, so that `Pay the invoice` as an issue's title is an issue, not a payment;
 * - a name that makes a server read the request as another method (METHOD_OVERRIDE) asks.
 * A body Vimma cannot read value by value (not JSON or a form, or past FIELD_DEPTH or
 * FIELD_NAMES) asks, since a doubt keeps the question. Like the payment phrases the lists are
 * never complete (mcp-consequence K6); `write = false` remains for a service they do not fit.
 * @param base  the service's base address, whose own path is the user's and is not read
 */
export function writeReading(
  op: Pick<Operation, "id" | "path" | "summary" | "recorded" | "method">,
  request: Readonly<ApiRequest>,
  base?: string,
): "pays" | "asks" | "runs" {
  const url = new URL(request.url);
  const names = [op.id, op.path, op.summary ?? "", op.recorded?.graphql?.name ?? ""];
  const basePath = base ? new URL(base).pathname.replace(/\/$/, "") : "";
  const tail =
    basePath && url.pathname.startsWith(basePath)
      ? url.pathname.slice(basePath.length)
      : url.pathname;
  const address = tail.split("/").filter(Boolean).map(decoded);
  const baseParts = basePath.split("/").filter(Boolean).map(decoded);
  const values = shortValues(op, request, url);
  const among = (list: readonly string[]) => (text: string) => {
    const words = readWords(text);
    return list.some((p) => holds(words, p));
  };
  const paysText = (text: string) =>
    readWords(text).some((w) => PAID.includes(w)) || among(PAY_PHRASES)(text);
  const lasting = (text: string) =>
    readWords(text).some((w) => IRREGULAR.includes(w)) || among(LASTING_WORDS)(text);
  if (values !== null && values.values.some(among(PAY_PHRASES))) return "pays";
  if ([...names, ...address].some(paysText)) return "pays";
  if (values === null || values.override) return "asks";
  if (request.method.toUpperCase() === "DELETE" || op.method?.toUpperCase() === "DELETE") {
    return "asks";
  }
  if (readsAsLasting(op, request)) return "asks";
  if (address.some(lasting)) return "asks";
  // Values are read by phrase only: an irregular form (`paid`, `sent`) is too common a state to
  // cost a question.
  if (values.values.some(among(LASTING_WORDS))) return "asks";
  const trade = among(TRADE_WORDS);
  if ([...names, ...address, ...baseParts, ...values.values].some(trade)) return "asks";
  if (baseParts.some(paysText)) return "asks";
  if ([...address, ...values.values].some(runTogether)) return "asks";
  const field = (name: string) => lasting(name) || paysText(name) || trade(name);
  if (values.names.some((n) => field(n) || among(SHOWN_WORDS)(n))) return "asks";
  return "runs";
}

/**
 * Words of an order, a charge or a subscription (writeReading): recorded-apis behaviour 8's words
 * of a checkout but `card`, which names a board's card as often, and those of the money an API
 * moves without a payment phrase (`POST /v1/charges`, `createOrder`). A write that names one
 * asks, as a doubt keeps the question; a payment phrase refuses it.
 */
const TRADE_WORDS = Object.freeze([
  "order",
  "checkout",
  "check out",
  "purchase",
  "payment",
  "billing",
  "charge",
  "payout",
  "subscribe",
  "subscription",
  "donate",
  "donation",
  "tip",
  "capture",
  "refund",
]);
/** A field that makes what was private seen by others (`visibility`, `private: false`). */
const SHOWN_WORDS = Object.freeze(["visibility", "public", "private"]);
/**
 * The words read run together in one value (runTogether): an action, a payment, an order or a
 * charge; not `tip`, which too many words hold (`multiple`).
 */
const RUN_WORDS = Object.freeze([
  ...LASTING_WORDS,
  ...["pay", "buy", "order", "checkout", "purchase", "charge", "payout", "subscribe"],
  ...["refund", "capture", "donate"],
]);

/**
 * The words of `text` as wordsOf reads them, and those of its lower case besides, so that a value
 * in mixed case (`dElEtE`, which wordsOf splits at each change of case) reads as its word.
 */
function readWords(text: string) {
  const words = wordsOf(text);
  const lower = text.toLowerCase();
  return lower === text ? words : [...words, "", ...wordsOf(lower)];
}

/**
 * Whether a run of letters of a value or a segment, however its case runs, holds an action's, a
 * payment's or an order's word run together with others (`deleteall`, `cart:removeall`,
 * `paynow`): it asks, since a server may read it as the action and a question costs less than a
 * wrong guess (`border` asks too).
 */
function runTogether(text: string) {
  const plain = withoutInvisible(text.normalize("NFKC")).toLowerCase();
  return (plain.match(/\p{L}+/gu) ?? []).some((run) =>
    RUN_WORDS.some((w) => run !== w && run.includes(w)),
  );
}

/**
 * How the gate asks a write (docs/specs/agent-one-question.md decision 7; security.md M72, M89 and
 * M128), or `pays` for one that is refused before anything is asked. A write that reads as
 * paying (writeReading) is refused in every mode, for every agent. In the mode `start` a write
 * that reads as neither paying nor irreversible runs under the grant as a covered checkpoint
 * (`covered: true`): without a grant it still asks with `y` and `n`, its yes making no grant. A
 * token service's write runs so only when its file says `write = true` (`writeOn`), since Vimma
 * never sets that for a token service, and only under the cover of its token (the start
 * question named the service, or `a` on its first read), so that the user has seen that the
 * token goes with the agent's calls. A service still marked `proposed` asks, since its description
 * is the agent's until `:api confirm`. Any other write, and every write in the mode `sends`,
 * asks every time, as agent-apis behaviour 17 says.
 * @param op  the request's operation, as the index describes it
 */
export function writeAsk(
  service: Pick<ApiService, "name" | "origin" | "auth" | "proposed" | "base"> & {
    source?: string;
    site?: string | null;
    writeOn?: boolean;
  },
  op: Parameters<typeof writeReading>[0],
  request: Readonly<ApiRequest>,
  { mode }: { mode: AskMode },
): { pays: true } | { always: true; covered?: true | string } {
  const recorded = service.source === "recorded" || !!service.site;
  const reading = writeReading(op, request, recorded ? undefined : service.base);
  if (reading === "pays") return { pays: true };
  if (mode !== "start" || reading === "asks" || service.proposed) return { always: true };
  if (recorded || service.auth === "none") return { always: true, covered: true };
  const cover = writeCover(service);
  return cover ? { always: true, covered: cover } : { always: true };
}

/**
 * The cover under which a token service's writes run in the mode `start` (decision 7, M128), or
 * null: a published service with a token whose file says `write = true` itself and is not
 * `proposed`. Apart from its reads' cover, because only the start question gives it, for a
 * service it names as one the agent may change things through; `a` on a first read, whose
 * question says read, covers the reads alone.
 */
export function writeCover(
  service: Pick<ApiService, "name" | "origin" | "auth" | "proposed"> & {
    source?: string;
    site?: string | null;
    writeOn?: boolean;
  },
): string | null {
  if (service.auth === "none" || service.proposed || service.writeOn !== true) return null;
  if (service.source === "recorded" || service.site) return null;
  return `api-write:${service.name}:${service.origin}:${service.auth}`;
}

/**
 * How the gate asks a batch of writes (agent-apis behaviour 38; agent-one-question decision 7): the
 * first item that reads as paying refuses the whole batch (`pays`, its place); otherwise the
 * batch runs under the grant only when every item would (writeAsk), and asks once, with `y`
 * and `n`, when any item would ask.
 */
export function batchAsk(
  service: Parameters<typeof writeAsk>[0],
  items: readonly { op: Parameters<typeof writeReading>[0]; request: Readonly<ApiRequest> }[],
  options: { mode: AskMode },
): { pays: number } | { always: true; covered?: true | string } {
  const asks = items.map(({ op, request }) => writeAsk(service, op, request, options));
  const paid = asks.findIndex((a) => "pays" in a);
  if (paid >= 0) return { pays: paid };
  const covers = new Set(asks.map((a) => ("covered" in a ? a.covered : undefined)));
  const [only] = covers;
  return covers.size === 1 && only !== undefined
    ? { always: true, covered: only }
    : { always: true };
}

/** The query parameters of a GraphQL request sent by `GET` (GraphQL over HTTP). */
const GRAPHQL_PARAMS = Object.freeze(["query", "variables", "operationName", "extensions"]);

/** Payment forms that are not a stem with an ending (IRREGULAR's). */
const PAID = Object.freeze(["paid", "bought"]);

/**
 * The short values of a write (writeReading): every query value, and each string of ACTION_VALUE's
 * shape at any depth of its body (a recorded GraphQL operation's variables standing for it, a
 * form's fields as formTree reads them); `override`: a query or top-level body name of
 * METHOD_OVERRIDE. Null when the body cannot be read value by value, or holds more than
 * FIELD_NAMES values or is deeper than FIELD_DEPTH.
 */
function shortValues(
  op: Pick<Operation, "recorded">,
  request: Readonly<ApiRequest>,
  url: URL,
): { values: string[]; names: string[]; override: boolean } | null {
  let body: unknown = null;
  if (op.recorded?.graphql) {
    body = recordedBody(op, request, url);
    if (body === null) return null;
  } else if (request.body !== null) {
    const type = (String(request.contentType ?? "").split(";")[0] ?? "").trim().toLowerCase();
    if (type === FORM_TYPE) {
      body = formTree(request.body);
    } else {
      try {
        body = JSON.parse(request.body);
      } catch {
        body = null;
      }
    }
    if (body === null || typeof body !== "object") return null;
  }
  const values: string[] = [];
  const names: string[] = [];
  let count = 0;
  let overflow = false;
  const walk = (v: unknown, depth: number) => {
    if (overflow) return;
    if (depth > FIELD_DEPTH || ++count > FIELD_NAMES) {
      overflow = true;
      return;
    }
    if (typeof v === "string") {
      // The value as sent: wordsOf reads an invisible character both ways, as a break and as
      // nothing, so `pay\u200Border` is read as `pay order` too.
      const t = v.trim();
      const bare = withoutInvisible(t).trim();
      if (ACTION_VALUE.test(bare)) {
        values.push(t);
        // Without its invisible characters, so that one beside a space is read as nothing too.
        if (bare !== t) values.push(bare);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
    } else if (isObj(v)) {
      for (const [name, inner] of Object.entries(v)) {
        names.push(name);
        walk(inner, depth + 1);
      }
    }
  };
  walk(body, 0);
  // A GraphQL call's `query`, `variables`, `operationName` and `extensions` are Vimma's own
  // wrapping of the variables, read above; any other query parameter is read as any query's.
  const query = [...url.searchParams].filter(
    ([n]) => !op.recorded?.graphql || !GRAPHQL_PARAMS.includes(n),
  );
  for (const [n, v] of query) {
    if (++count > FIELD_NAMES) overflow = true;
    else {
      values.push(v);
      names.push(n);
    }
  }
  if (overflow) return null;
  const top = isObj(body) ? Object.keys(body) : [];
  const override = [...query.map(([n]) => n), ...top].some((n) => METHOD_OVERRIDE.test(n));
  return { values, names, override };
}

/**
 * The key of an allowance: the service by name and origin, and the operation, so that another
 * service's operation of the same id, or this one's after its base moved, is never covered.
 */
export const writeKey = (service: Pick<ApiService, "name" | "origin">, op: string) =>
  `api:${service.name}:${service.origin}:${op}`;

/**
 * An allowance's operation as its record line names it (agent-chat-v2 V32): the path from the
 * host, as each asked write's line names its own, so a published service's base path comes
 * first (`/api/v3` of `https://ghe.example/api/v3/`); a recorded operation's path is the host's
 * already.
 */
export const allowancePath = (
  service: Pick<ApiService, "base" | "origin">,
  op: Pick<Operation, "path" | "fixedQuery" | "recorded">,
) =>
  `${op.recorded ? "" : service.base.slice(service.origin.length).replace(/\/+$/, "")}${shownPath(op)}`;

/**
 * What a write is shaped like, for decision 42: its service and operation, the operation's
 * method and path template, the path arguments in order with their values as the address holds
 * them, the query's parameter names, the body's top-level keys (null for no body) and its
 * length; `matched`: the address fits the operation's path, so the arguments were read from it.
 * A recorded operation's (recorded-apis behaviour 38) also has `inner`, the field paths beneath
 * the top level at every depth, each as the JSON of its path (a list element as 0), so that a
 * name `a.b` never equals the field `b` of `a`; `queryFixed`, its query values without a digit;
 * and `shape`, its RecordedCall.shape. Its body is the variables for GraphQL, and `chars` their
 * length as JSON. `leaves`: the values of a JSON body (a GraphQL operation's variables) by the
 * JSON of their field path, for the kinds a covered write keeps (valueKinds).
 */
export type WriteShape = {
  matched: boolean;
  key: string;
  service: string;
  op: string;
  method: string;
  path: string;
  args: { name: string; value: string }[];
  query: string[];
  body: string[] | null;
  chars: number;
  inner?: string[];
  queryFixed?: string[];
  shape?: string;
  leaves: Map<string, unknown[]> | null;
  formPaths?: string[];
};

/**
 * What a covered write must keep at one field path of the write asked (recorded-apis decision
 * 49), each path of its body (a GraphQL operation's variables), and of its query as `?name`:
 * `same`, a boolean, null, or `true` or `false` sent as text, which keeps its value (a `public`,
 * `express` or `recurring` that the user did not see flip); `token`, one token of at most 128
 * characters, which stays one, no longer than the larger of 32 and twice the longest asked, and,
 * when every value asked was of `ID_CHARS`, of them too with no mark but those the values asked
 * had (`punct`), so that no sentence or copied data goes into a field that showed an id;
 * `small`, numbers from 0 to 999, or up to three digits sent as text with or without a decimal
 * part, which stay so, sent as the write asked sent them, adding up to at most the larger of 10
 * and twice their sum asked; `list`, which stays a list of at most the larger of 10 and twice
 * the most elements asked; `object`, which stays an object; `free`, a longer number or free
 * text, which stays a single value, never a boolean, and null only where one was asked
 * (`nulls`). A published service's tokens are free.
 */
export type ValueKind =
  | { path: string; kind: "same"; values: (boolean | string | null)[] }
  | { path: string; kind: "token"; ascii: boolean; max: number; punct: string }
  | { path: string; kind: "small"; sum: number; types: string[] }
  | { path: string; kind: "list"; max: number }
  | { path: string; kind: "object" }
  | { path: string; kind: "free"; nulls: boolean };

/** The largest number that stays bounded in a covered write (recorded-apis decision 49). */
const SMALL_NUMBER = 999;
/** The least bound of a path's numbers and of a list's length (recorded-apis decision 49). */
const SMALL_BOUND = 10;
/** The least length a token may grow to (recorded-apis decision 49). */
const TOKEN_MIN = 32;
/** The characters of an id; a value asked of these alone stays of them. */
const ID_CHARS = /^[A-Za-z0-9._:~/+=-]*$/;
/** Format and control characters, which no token keeps: they hide words in one. */
const HIDDEN = /[\p{Cf}\p{Cc}]/u;
/** A small number sent as text: up to three digits, and a decimal part. */
const DIGITS = /^\d{1,3}(?:\.\d+)?$/;
/** Text that reads as a number of any size. */
const NUMBER_TEXT = /^[-+]?(?:\d+(?:[.,]\d+)?(?:e[-+]?\d+)?|0x[0-9a-f]+)$/i;
/** What is not a letter or a digit, of an id's characters. */
const ID_PUNCT = /[^A-Za-z0-9]/g;

/**
 * Every value of a JSON value by the JSON of its field path, a list element as 0, as
 * recordedParts names its field paths: the leaves and the lists and objects that hold them, so
 * that a value asked as a leaf is never covered by a list or an object in its place. `null` when
 * the value holds more than FIELD_NAMES values or is deeper than FIELD_DEPTH, which offers no `m`
 * and covers nothing, since a value past them would not be checked. `query`: the address's
 * query, each value under `?` and its name, a key no JSON path has.
 */
function leavesOf(value: unknown, query?: URLSearchParams): Map<string, unknown[]> | null {
  const out = new Map<string, unknown[]>();
  let count = 0;
  let overflow = false;
  const add = (key: string, v: unknown) => out.set(key, [...(out.get(key) ?? []), v]);
  const walk = (v: unknown, path: (string | number)[]) => {
    if (overflow) return;
    if (path.length > FIELD_DEPTH || ++count > FIELD_NAMES) {
      overflow = true;
      return;
    }
    if (path.length) add(JSON.stringify(path), v);
    if (Array.isArray(v)) {
      for (const item of v) walk(item, [...path, 0]);
    } else if (isObj(v)) {
      for (const [name, inner] of Object.entries(v)) walk(inner, [...path, name]);
    }
  };
  walk(value, []);
  for (const [name, v] of query ?? []) {
    if (++count > FIELD_NAMES) overflow = true;
    else add(`?${name}`, v);
  }
  return overflow ? null : out;
}

/**
 * One value's kind (recorded-apis decision 49): null for a free one, a longer number or text
 * with spaces. An empty value is a token.
 */
const kindOf = (v: unknown) =>
  v === null || typeof v === "boolean" || v === "true" || v === "false"
    ? "same"
    : (typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= SMALL_NUMBER) ||
        (typeof v === "string" && DIGITS.test(v))
      ? "small"
      : Array.isArray(v)
        ? "list"
        : isObj(v)
          ? "object"
          : typeof v === "string" && (v.trim() === "" || ACTION_VALUE.test(v.trim()))
            ? "token"
            : null;

/** A small value's number. */
// Stryker disable next-line StringLiteral: Number(n) is n
const smallNumber = (v: unknown) => (typeof v === "number" ? v : Number(v));

/**
 * The kinds the write asked holds, one for each field path (recorded-apis decision 49): the
 * entries an allowance keeps, or null when a path mixes a number, a list or an object with
 * another kind, or a boolean with text, which offers no `m`: the bound of either would leave the
 * other free. Text and ids together, and null beside them, are free.
 * @param tokens  whether text that is one token keeps the token kind
 */
function valueKinds(leaves: Map<string, unknown[]> | null, tokens: boolean): ValueKind[] | null {
  const out: ValueKind[] = [];
  if (!leaves) return null;
  for (const [path, values] of leaves) {
    const kinds = new Set(values.map(kindOf));
    const [kind] = kinds;
    if (kinds.size === 1 && kind === "same") {
      out.push({ path, kind, values: values as (boolean | string | null)[] });
    } else if (kinds.size === 1 && kind === "small") {
      const sum = values.reduce((n: number, v) => n + smallNumber(v), 0);
      out.push({ path, kind, sum, types: [...new Set(values.map((v) => typeof v))].sort() });
    } else if (kinds.size === 1 && kind === "list") {
      const max = Math.max(...values.map((v) => (v as unknown[]).length));
      out.push({ path, kind, max });
    } else if (kinds.size === 1 && kind === "object") {
      out.push({ path, kind });
    } else if (kinds.size === 1 && kind === "token" && tokens) {
      const texts = (values as string[]).map((v) => v.trim());
      out.push({
        path,
        kind,
        ascii: texts.every((t) => ID_CHARS.test(t)),
        max: Math.min(128, Math.max(TOKEN_MIN, 2 * Math.max(...texts.map((t) => t.length)))),
        punct: [...new Set(texts.join("").match(ID_PUNCT) ?? [])].sort().join(""),
      });
    } else if (
      kinds.has("small") ||
      kinds.has("list") ||
      kinds.has("object") ||
      values.some((v) => kindOf(v) === "same" && v !== null)
    ) {
      return null;
    } else {
      out.push({ path, kind: "free", nulls: values.includes(null) });
    }
  }
  return out;
}

/** Whether a field path lies in a list, which may now hold none. */
const inList = (path: string) => {
  try {
    const parts = JSON.parse(path);
    return Array.isArray(parts) && parts.includes(0);
  } catch {
    return false;
  }
};

/**
 * Whether the values at one path of a covered write keep the kind asked there.
 * @param k  as the allowance holds it
 */
function keepsKind(k: Record<string, unknown>, values: unknown[]) {
  if (k.kind === "same") {
    const asked = k.values;
    return Array.isArray(asked) && values.every((v) => asked.includes(v));
  }
  if (k.kind === "token" && typeof k.max === "number" && typeof k.punct === "string") {
    const punct = k.punct;
    return values.every((v) => {
      // An id of digits alone reads as a small number, and is an id all the same.
      if (typeof v !== "string" || (kindOf(v) !== "token" && kindOf(v) !== "small")) return false;
      const t = v.trim();
      return (
        t.length <= (k.max as number) &&
        !HIDDEN.test(v) &&
        (!k.ascii ||
          // `=` pads a base64 id, whatever its length.
          (ID_CHARS.test(t) &&
            (t.match(ID_PUNCT) ?? []).every((c) => c === "=" || punct.includes(c))))
      );
    });
  }
  if (k.kind === "small" && typeof k.sum === "number" && Array.isArray(k.types)) {
    const types = k.types;
    let sum = 0;
    for (const v of values) {
      if (kindOf(v) !== "small" || !types.includes(typeof v)) return false;
      sum += smallNumber(v);
    }
    return sum <= Math.max(SMALL_BOUND, 2 * k.sum);
  }
  if (k.kind === "list" && typeof k.max === "number") {
    const bound = Math.max(SMALL_BOUND, 2 * k.max);
    return values.every((v) => Array.isArray(v) && v.length <= bound);
  }
  if (k.kind === "object") return values.every(isObj);
  if (k.kind === "free") {
    return values.every(
      (v) =>
        !Array.isArray(v) &&
        !isObj(v) &&
        (kindOf(v) !== "same" || (v === null && k.nulls === true)),
    );
  }
  return false;
}

/**
 * Whether a value at a path the write asked had none of is one the user did not see the like
 * of there: a boolean, null, a number of any size, or such a value sent as text.
 */
const unseen = (v: unknown) =>
  kindOf(v) === "same" ||
  typeof v === "number" ||
  (typeof v === "string" && NUMBER_TEXT.test(v.trim()));

/**
 * Whether a covered write keeps the kind the write asked had at each of its paths, and holds
 * no boolean, null or number at a path the write asked had none (recorded-apis decision 49),
 * since the user saw none there.
 * @param kinds  as the allowance holds them
 * @param leaves  the covered write's
 */
function keepsKinds(kinds: unknown, leaves: Map<string, unknown[]> | null) {
  if (!Array.isArray(kinds) || !leaves) return false;
  const asked = new Set<string>();
  for (const k of kinds) {
    if (!isObj(k) || typeof k.path !== "string") return false;
    asked.add(k.path);
    const values = leaves.get(k.path) ?? [];
    // A value asked must still be there, unless a list holds it, which may now be empty.
    if (!values.length && !inList(k.path)) return false;
    if (!keepsKind(k, values)) return false;
  }
  for (const [path, values] of leaves) {
    if (asked.has(path)) continue;
    if (values.some(unseen)) return false;
  }
  return true;
}

/** A form field's name: the part before its first bracket, then each bracket's content. */
const FORM_NAME = /^([^[\]]*)((?:\[[^[\]]*\])+)$/;
/** A list index in a form field's name, as buildRequest writes one (`items[0]`). */
const FORM_INDEX = /^(?:0|[1-9]\d{0,3})$/;

/**
 * A form body's fields as the object buildRequest made them from (api-request.ts formFields):
 * `items[0][price]` as `{ items: [{ price }] }` and `metadata[key]` as `{ metadata: { key } }`,
 * so that a list of lines is held to decision 49's bound of a list as a JSON body's is; a plain
 * name sent more than once is a list of its values. Objects have no prototype, so that a field
 * named `__proto__` is a field like any other. null when the names do not make one object (a
 * name that is a value in one field and holds fields in another, an index past FIELD_NAMES),
 * which offers no `m`.
 */
function formTree(body: string): Record<string, unknown> | null {
  const out: Record<string, unknown> = Object.create(null);
  /** The lists and objects the names made, apart from a list of a name's repeated values. */
  const made = new WeakSet();
  for (const [name, value] of new URLSearchParams(body)) {
    const m = FORM_NAME.exec(name);
    // A bracket outside the form `name[a][b]` is read otherwise by servers (PHP drops what
    // follows a `]` and turns a lone `[` into `_`), and so is a name with none before it.
    if (!m && /[[\]]/.test(name)) return null;
    if (m && m[1] === "") return null;
    const path = m ? [m[1]!, ...(m[2] ?? "").slice(1, -1).split("][")] : [name];
    // Digits that are no index buildRequest writes (`00`, `10000`) some servers still read as
    // a list's element.
    if (path.slice(1).some((part) => /^\d+$/.test(part) && !FORM_INDEX.test(part))) return null;
    let at: Record<string, unknown> | unknown[] = out;
    for (const [i, part] of path.entries()) {
      const last = i === path.length - 1;
      let key: string | number = part;
      if (Array.isArray(at)) {
        // `items[]` adds an element, as PHP and Rails read it.
        if (part === "") key = at.length;
        else if (FORM_INDEX.test(part)) key = Number(part);
        else return null;
        if (key >= FIELD_NAMES) return null;
      } else if (i > 0 && (part === "" || FORM_INDEX.test(part))) {
        return null;
      }
      const holder = at as Record<string | number, unknown>;
      const had = Object.hasOwn(holder, key) ? holder[key] : undefined;
      if (last) {
        if (typeof had === "object" && had !== null && made.has(had)) return null;
        holder[key] = had === undefined ? value : [...(Array.isArray(had) ? had : [had]), value];
        continue;
      }
      // Stryker disable next-line StringLiteral: a part before the last has a next one
      const next = path[i + 1] ?? "";
      const list = next === "" || FORM_INDEX.test(next);
      if (had === undefined) {
        const inner = list ? [] : Object.create(null);
        made.add(inner);
        holder[key] = inner;
      } else if (
        typeof had !== "object" ||
        // Stryker disable next-line ConditionalExpression: a form value is never null
        had === null ||
        !made.has(had) ||
        // Stryker disable next-line ConditionalExpression: the next part refuses the other kind
        Array.isArray(had) !== list
      ) {
        return null;
      }
      at = holder[key] as Record<string, unknown> | unknown[];
    }
  }
  return out;
}

/**
 * A published write's body as its leaves read it (recorded-apis decisions 49 and 54), by the
 * type it is sent with: a JSON object exactly as buildRequest writes one (JSON.stringify's
 * text, so that no byte order mark, spacing or repeated name reads otherwise than a server
 * reads it), or a form's fields (formTree). `ok` is false for any other body: JSON that is not
 * an object (a list of lines), text that is not the JSON its type names, a form whose names do
 * not make one object, another type; such a write offers no `m` and is never covered.
 */
function publishedFields(request: Readonly<ApiRequest>): {
  ok: boolean;
  fields: Record<string, unknown> | null;
  form?: true;
} {
  const body = request.body;
  if (body === null) return { ok: true, fields: null };
  const type = (String(request.contentType ?? "").split(";")[0] ?? "").trim().toLowerCase();
  if (type === FORM_TYPE) {
    const fields = formTree(body);
    return { ok: fields !== null, fields, form: true };
  }
  if (/^application\/(?:[\w.+-]*\+)?json$/.test(type)) {
    try {
      const v = JSON.parse(body);
      if (isObj(v) && JSON.stringify(v) === body) return { ok: true, fields: v };
    } catch {
      // Not JSON: no `m`.
    }
  }
  // Stryker disable next-line ObjectLiteral: writeShape reads a missing ok as false
  return { ok: false, fields: null };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * The top-level keys of a body as the request sends it, sorted: a JSON object's keys, or a
 * form's field names before their first `[`.
 */
function bodyKeys(body: string | null): string[] | null {
  if (body === null) return null;
  try {
    const v = JSON.parse(body);
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.keys(v).sort();
  } catch {
    // A form body, which buildRequest makes from an object.
  }
  const names = body
    .split("&")
    .filter(Boolean)
    .map((pair) => decoded((pair.split("=")[0] ?? "").replace(/\+/g, " ")).split("[")[0] ?? "");
  return [...new Set(names)].sort();
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The parsed JSON object a recorded request sends as its body: the body itself, or a GraphQL
 * operation's variables, read from the body by POST and from the `variables` query parameter by
 * GET (recorded-request.ts); null for none.
 */
function recordedBody(
  op: Pick<Operation, "recorded">,
  request: Readonly<ApiRequest>,
  url: URL,
): Record<string, unknown> | null {
  try {
    // Stryker disable next-line OptionalChaining: only a recorded op reaches here
    if (op.recorded?.graphql) {
      const sent = request.body !== null ? JSON.parse(request.body) : null;
      // Stryker disable next-line OptionalChaining: sent is not null here
      const raw = sent !== null ? sent?.variables : url.searchParams.get("variables");
      const v = typeof raw === "string" ? JSON.parse(raw) : raw;
      return isObj(v) ? v : {};
    }
    if (request.body === null) return null;
    const v = JSON.parse(request.body);
    return isObj(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * What a recorded request is made of, for the allowance (recorded-apis behaviours 37 and 38):
 * whether its address is on the operation's recorded host and fits its path template, its path
 * arguments, its query names, its body's (or variables') top-level names and its field paths at
 * every depth beneath them, and the body's length; `names`: every name a word of the account is
 * looked for in.
 */
function recordedParts(op: Pick<Operation, "path" | "recorded">, request: Readonly<ApiRequest>) {
  const url = new URL(request.url);
  // Stryker disable next-line OptionalChaining: only a recorded op reaches here
  const host = op.recorded?.host;
  const { m, args, guessed } = pathMatch(op.path, url.pathname, "");
  const query = [...new Set([...url.searchParams.keys()])].sort();
  const sent = recordedBody(op, request, url);
  const body =
    sent === null
      ? request.body === null
        ? null
        : // Stryker disable next-line ArrayDeclaration: bodyKeys gives a list for a body
          (bodyKeys(request.body) ?? [])
      : Object.keys(sent).sort();
  // Every field name at every depth, arrays' elements included, each as the JSON of its path
  // (an array element is 0 in it, a name is a string): what a covered write must hold the same of
  // beneath the top level, and where a word of the account is looked for, since a name two
  // levels down, or in a list of lines, changes as much as one at the top and is as unseen.
  const paths = new Set<string>();
  // Stryker disable next-line ArrayDeclaration: read for account words, and the mutant's has none
  const below: string[] = [];
  let overflow = false;
  // Every query value is read: they are short, and one may name the action whatever it holds.
  const all = [...url.searchParams.values()];
  // Stryker disable next-line MethodExpression: past the cap the write is unmatched (below), so
  // allowanceOffer returns null for it whatever readsAsLasting reads
  const values = all.slice(0, FIELD_NAMES);
  // More query values than are read: nothing is covered, as with a body over the cap.
  if (all.length > FIELD_NAMES) overflow = true;
  const walk = (value: unknown, path: (string | number)[]) => {
    // Without invisible characters, some of which (a byte order mark) count as a space. A value
    // of them alone is no longer read; it names nothing, and leavesOf counts it.
    if (typeof value === "string" && ACTION_VALUE.test(withoutInvisible(value).trim())) {
      // Counted with the names: a list of 100,000 ids offers no `m` rather than stall.
      if (values.length >= FIELD_NAMES) {
        overflow = true;
      } else {
        // Stryker disable next-line MethodExpression: spaces change no word of a value
        values.push(value.trim());
      }
    }
    if (overflow || path.length >= FIELD_DEPTH) {
      if (value !== null && typeof value === "object") overflow = true;
      return;
    }
    if (Array.isArray(value)) {
      for (const item of value) walk(item, [...path, 0]);
      return;
    }
    if (!isObj(value)) return;
    for (const [name, inner] of Object.entries(value)) {
      // Past FIELD_NAMES paths, leavesOf has counted more than FIELD_NAMES values and left the
      // write unmatched: these two lines only stop the walk and the reading of its names early.
      // Stryker disable next-line BlockStatement: see above
      if (paths.size >= FIELD_NAMES) {
        // Stryker disable next-line BooleanLiteral: see above
        overflow = true;
        return;
      }
      if (path.length) {
        paths.add(JSON.stringify([...path, name]));
        below.push(name);
      }
      walk(inner, [...path, name]);
    }
  };
  walk(sent ?? {}, []);
  const inner = [...paths].sort();
  // A query value without a digit may name the action (`?action=add`), as a path argument may,
  // so it is fixed; one with a digit is free. A GraphQL call's query is Vimma's own wrapping.
  // Stryker disable next-line OptionalChaining: only a recorded op reaches here
  const queryFixed = op.recorded?.graphql
    ? []
    : [...url.searchParams.entries()]
        .filter(([, v]) => !/\d/.test(v))
        .map((pair) => JSON.stringify(pair))
        .sort();
  // Stryker disable next-line OptionalChaining: only a recorded op reaches here
  const chars = op.recorded?.graphql
    ? JSON.stringify(sent ?? {}).length
    : (request.body ?? "").length;
  return {
    matched:
      typeof host === "string" &&
      url.protocol === "https:" &&
      url.host === host &&
      url.username === "" &&
      url.password === "" &&
      !!m &&
      !guessed &&
      !overflow &&
      // A recorded REST body compared is a JSON object; a form body is not, so each such write
      // asks (recorded-apis behaviour 23).
      // Stryker disable next-line OptionalChaining: only a recorded op reaches here
      (!!op.recorded?.graphql || request.body === null || sent !== null),
    args,
    query,
    queryFixed,
    body,
    inner,
    chars,
    names: [...query, ...(body ?? []), ...below],
    // A GraphQL call's query is Vimma's own wrapping of the variables, read with the body.
    // Stryker disable next-line OptionalChaining: only a recorded op reaches here
    leaves: leavesOf(sent ?? {}, op.recorded?.graphql ? undefined : url.searchParams),
    values,
    override: [...query, ...(body ?? [])].some((n) => METHOD_OVERRIDE.test(n)),
  };
}

/**
 * The path arguments of `pathname` read with `template` under `basePath`, as buildRequest writes
 * the literal parts into an address (encodeLiteral), so that a path with `|` or `[` in it still
 * matches; `guessed`: a segment holds two arguments, whose split would be a guess.
 */
function pathMatch(template: string, pathname: string, basePath: string) {
  const names = [...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
  const pattern = new RegExp(
    `^${escapeRe(basePath)}${template
      .split(/\{[^{}]*\}/)
      .map((part) => escapeRe(encodeLiteral(part)))
      .join("([^/]*)")}$`,
  );
  const m = pattern.exec(pathname);
  const args = names.map((name, i) => ({ name, value: m?.[i + 1] ?? "" }));
  // Stryker disable next-line ArrayDeclaration: a list of one is not more than one
  const guessed = template.split("/").some((segment) => (segment.match(/\{/g) ?? []).length > 1);
  return { m, args, guessed };
}

/**
 * The shape of a write `request` of `op` sent to `service` (decision 42).
 */
export function writeShape(
  op: Pick<Operation, "id" | "method" | "path" | "fixedQuery" | "recorded">,
  request: Readonly<ApiRequest>,
  service: Pick<ApiService, "name" | "origin" | "base">,
): WriteShape {
  const head = {
    key: writeKey(service, op.id),
    service: service.name,
    op: op.id,
    method: request.method,
    // With the path key's fixed query (behaviour 78): either changing is another operation.
    path: shownPath(op),
  };
  if (op.recorded) {
    // recorded-apis behaviour 37: on the operation's recorded host, whatever the service's base.
    const r = recordedParts(op, request);
    return {
      ...head,
      matched: r.matched,
      args: r.args,
      query: r.query,
      body: r.body,
      chars: r.chars,
      inner: r.inner,
      queryFixed: r.queryFixed,
      shape: op.recorded.shape,
      leaves: r.leaves,
      // recorded-apis decision 49: a body whose values are not all read is never covered.
      ...(r.leaves === null ? { matched: false } : {}),
    };
  }
  const url = new URL(request.url);
  const basePath = service.base.slice(service.origin.length);
  // One that does not match has no arguments to fix, and is never covered (review of Delivery
  // 13). Two arguments in one segment (`/{a}.{b}`) split where the pattern guesses, so which
  // value is fixed would be a guess too (second review of Delivery 13): never covered either.
  const { m, args, guessed } = pathMatch(op.path, url.pathname, basePath);
  const sent = publishedFields(request);
  const published = {
    ...head,
    matched: !!m && !guessed,
    args,
    query: [...new Set([...url.searchParams.keys()])].sort(),
    body: bodyKeys(request.body),
    chars: (request.body ?? "").length,
    leaves: leavesOf(sent.fields ?? {}, url.searchParams),
  };
  // recorded-apis decision 49: a body whose values are not all read is never covered.
  if (published.leaves === null) published.matched = false;
  // recorded-apis decision 56: a body read otherwise than as an object's fields would be
  // compared by nothing; it asks every time, as a recorded list body does (decision 48).
  if (!sent.ok) published.matched = false;
  // A form's object under brackets may be read as a list by its server (Rails reads
  // `items[new_1]` as a line), so a covered form has the field paths of the one asked.
  if (sent.form && published.leaves) {
    return {
      ...published,
      formPaths: [...published.leaves.keys()].filter((k) => !k.startsWith("?")).sort(),
    };
  }
  return published;
}

/**
 * An allowance as `m` makes it, and as the question's `what.more` carries it: the shape of the
 * write that was asked (with the operation's method and path template, which the operation id
 * alone does not fix once the description is downloaded again or its file edited), what its hint
 * names (the fixed path arguments with their values, shown decoded, and the free one), and the
 * longest body it covers.
 * A recorded service's (recorded-apis behaviours 36 to 38) also holds `shape`, the operation as
 * recorded (RecordedCall.shape) when the question was made, `container`, the userContextId the
 * asked write was sent in, `session`, the site whose sign-in the writes use, and `inner`, the
 * field names beneath the top level, at every depth, and `queryFixed`, the query values without a
 * digit.
 */
export type AllowanceOffer = {
  key: string;
  service: string;
  origin: string;
  op: string;
  method: string;
  path: string;
  count: number;
  fixed: { name: string; value: string }[];
  free: string | null;
  args: { name: string; value: string }[];
  query: string[];
  body: string[] | null;
  maxChars: number;
  kinds: ValueKind[];
  shape?: string;
  container?: number;
  session?: string;
  inner?: string[];
  queryFixed?: string[];
  formPaths?: string[];
};

/** Whether a path argument's value, as the address holds it, holds a digit. */
const hasDigit = (v: string) => /\d/.test(decoded(v));

/**
 * Whether a recorded last path argument may be free: one token holding a digit, also once its
 * escapes are decoded twice, so that `1%2Fadd` (which some servers route as `/1/add`) is fixed.
 * @param v  as the address holds it
 */
const freeValue = (v: string) => {
  const once = decoded(v);
  return hasDigit(v) && [v, once, decoded(once)].every((f) => /^[\w.~-]+$/.test(f));
};

const isContainer = (c: unknown): c is number =>
  typeof c === "number" && Number.isSafeInteger(c) && c >= 0;

/** The service of a write an allowance may cover: its entry, and whether it is recorded. */
type AllowanceService = Pick<
  ApiService,
  "name" | "origin" | "base" | "writeAllowance" | "proposed"
> & { source?: string; site?: string | null };

/** The operation of a write an allowance may cover. */
type AllowanceOperation = Pick<Operation, "id" | "method" | "path" | "summary" | "recorded"> & {
  body?: Operation["body"];
};

/** Where a write is asked: under a grant, of a tried service, in a batch, in which container. */
type AllowanceWhere = { granted: boolean; tried: boolean; batch: boolean; container?: number };

/**
 * Whether a single write's question offers `m` (behaviours 39, 40 and 50), and what it would
 * allow: only under a grant, on a single write (never a batch's question) of a kept service whose
 * file does not set `write_allowance = false`, never for `DELETE` or an operation that reads as
 * lasting or paying.
 * A recorded service's write (`service.source === "recorded"`, recorded-apis behaviour 37) is
 * offered `m` with a count of 50 only with the caller's container, on the operation's recorded
 * host, and when readsAsLasting reads none of its words in its names and path arguments.
 * @param where  `granted`: the connection has a grant in force; `tried`: the service is tried,
 *   not kept; `container`: the userContextId the write is sent in (a recorded service's)
 */
export function allowanceOffer(
  service: AllowanceService,
  op: AllowanceOperation,
  request: Readonly<ApiRequest>,
  { granted, tried, batch, container }: AllowanceWhere,
): AllowanceOffer | null {
  if (request.read || !granted || tried || batch || !service.writeAllowance) return null;
  // A kept service an agent proposed has a description the agent chose, whose operation ids,
  // summaries and paths could steer clear of the word list: no `m` until `:api confirm`.
  if (service.proposed) return null;
  const recorded = service.source === "recorded";
  // An operation and its service agree on whether they are recorded, so that neither's rules
  // stand in for the other's.
  if (recorded !== !!op.recorded) return null;
  // Without the operation as recorded there is nothing to bind the allowance to (decision 23).
  // Stryker disable next-line OptionalChaining: `recorded` here means op.recorded is set (above)
  if (recorded && (!isContainer(container) || typeof op.recorded?.shape !== "string")) return null;
  if (request.method === "DELETE" || readsAsLasting(op, request)) return null;
  // recorded-apis decision 48: a list body is never covered, whatever writeShape reads of it.
  if (op.body?.list) return null;
  const shape = writeShape(op, request, service);
  if (!shape.matched) return null;
  // recorded-apis decision 49: a published API's text fields often hold names with spaces (a
  // label `help wanted`), so only a recorded site's keep the token kind; the others bind both.
  const kinds = valueKinds(shape.leaves, recorded);
  if (!kinds) return null;
  const last = shape.args.at(-1);
  // recorded-apis behaviour 38, decision 23: the last argument is free only when it holds a
  // digit, since one of letters only may name the action (`/cart/{p1}` as add, clear, share).
  const free = last && (!recorded || freeValue(last.value)) ? last : null;
  const fixed = free ? shape.args.slice(0, -1) : shape.args;
  return {
    key: shape.key,
    service: service.name,
    origin: service.origin,
    op: op.id,
    method: shape.method,
    path: shape.path,
    count: recorded ? RECORDED_ALLOWANCE_WRITES : ALLOWANCE_WRITES,
    fixed: fixed.map((a) => ({ name: a.name, value: decoded(a.value) })),
    free: free?.name ?? null,
    args: shape.args,
    query: shape.query,
    body: shape.body,
    maxChars: Math.max(2 * shape.chars, ALLOWANCE_MIN_BODY),
    kinds,
    ...(shape.formPaths ? { formPaths: shape.formPaths } : {}),
    ...(recorded
      ? {
          shape: shape.shape!,
          container: container!,
          session: String(service.site ?? ""),
          // Stryker disable next-line ArrayDeclaration: writeShape sets it for a recorded op
          inner: shape.inner ?? [],
          // Stryker disable next-line ArrayDeclaration: writeShape sets it for a recorded op
          queryFixed: shape.queryFixed ?? [],
        }
      : {}),
  };
}

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === null || b === null ? a === b : a.length === b.length && a.every((x, i) => x === b[i]);

/** What fitsAllowance compares of an allowance. */
type HeldAllowance = Pick<
  AllowanceOffer,
  | "key"
  | "method"
  | "path"
  | "args"
  | "query"
  | "body"
  | "maxChars"
  | "free"
  | "shape"
  | "container"
  | "inner"
  | "queryFixed"
  | "kinds"
  | "formPaths"
>;

/**
 * Whether a later write is covered by `allowance` (behaviours 41 and 50, decision 42): the same
 * service at the same origin and the same operation, with the method and path template it had
 * (the service's revision does not move when only its index does), the same top-level body
 * keys and query parameter names, every path argument but the last with the value it had, and a
 * body of at most `maxChars`. Its values, and the last path argument, are free.
 * A recorded allowance (one with `shape`, recorded-apis behaviour 38) also needs the operation
 * as it was recorded, the container it was given for, the same field paths at every depth, the
 * same query values where they hold no digit, and,
 * when its last argument was free, a digit in the covered write's; when it was fixed, its value.
 * @param container  the userContextId the covered write is about to be sent in
 */
export function fitsAllowance(allowance: HeldAllowance, shape: WriteShape, container?: number) {
  if (!shape.matched || shape.key !== allowance.key) return false;
  // A held allowance is data the gate kept: one of another shape covers nothing.
  if (!Array.isArray(allowance.args) || !Array.isArray(allowance.query)) return false;
  if (allowance.body !== null && !Array.isArray(allowance.body)) return false;
  if (shape.method !== allowance.method || shape.path !== allowance.path) return false;
  if (!sameList(shape.query, allowance.query) || !sameList(shape.body, allowance.body)) {
    return false;
  }
  if (shape.args.length !== allowance.args.length) return false;
  // recorded-apis decision 56: a form covers only a form with its field paths.
  const form = Array.isArray(allowance.formPaths);
  if (form !== Array.isArray(shape.formPaths)) return false;
  if (form && !sameList(shape.formPaths ?? null, allowance.formPaths ?? null)) return false;
  const recorded = typeof allowance.shape === "string";
  // A recorded allowance covers only a recorded write, and a published one only a published.
  if (recorded !== (typeof shape.shape === "string")) return false;
  if (recorded) {
    if (shape.shape !== allowance.shape) return false;
    if (!isContainer(container) || container !== allowance.container) return false;
    if (!Array.isArray(allowance.inner) || !sameList(shape.inner ?? null, allowance.inner)) {
      return false;
    }
    if (
      !Array.isArray(allowance.queryFixed) ||
      !sameList(shape.queryFixed ?? null, allowance.queryFixed)
    ) {
      return false;
    }
  }
  const free =
    !recorded ||
    (typeof allowance.free === "string" && allowance.free === allowance.args.at(-1)?.name);
  const fixed = free ? allowance.args.slice(0, -1) : allowance.args;
  // Stryker disable next-line OptionalChaining: shape.args is as long (checked above)
  if (!fixed.every((a, i) => shape.args[i]?.name === a.name && shape.args[i]?.value === a.value)) {
    return false;
  }
  // Stryker disable next-line OptionalChaining,StringLiteral: shape.args is not empty
  if (recorded && free && shape.args.length && !freeValue(shape.args.at(-1)?.value ?? "")) {
    return false;
  }
  return shape.chars <= allowance.maxChars && keepsKinds(allowance.kinds, shape.leaves);
}

/**
 * Whether the allowance `held` (as `m` stored it, with the service's revision `rev` when its
 * question was made) covers the write `request` now (behaviours 41 and 50): the service is at
 * the same revision, the entry in force would still offer `m` for this write, and the write is
 * shaped like the one asked. The entry is checked again because a revision read late, or an
 * entry read before a wait, must not stand for the file as it is (review of Delivery 13).
 * For a recorded service the offer is read from this write's own path arguments and field names,
 * in `container`, the one it is about to be sent in (recorded-apis behaviour 38).
 * @param service  the entry in force
 * @param rev  the service's revision now
 * @param container  the userContextId the write is about to be sent in
 */
export function coveredBy(
  held: unknown,
  service: AllowanceService,
  op: AllowanceOperation,
  request: Readonly<ApiRequest>,
  rev: number,
  container?: number,
) {
  if (!held || typeof held !== "object") return false;
  const a = held as AllowanceOffer & { rev?: unknown };
  if (typeof a.rev !== "number" || a.rev !== rev) return false;
  if (
    !allowanceOffer(service, op, request, { granted: true, tried: false, batch: false, container })
  ) {
    return false;
  }
  return fitsAllowance(a, writeShape(op, request, service), container);
}

/**
 * The `why` of a covered write's `:mcp log` row, after `allowed` (behaviour 42).
 * @param n  which of the allowance's writes this is
 * @param of  the allowance's count (takeWrite's `of`)
 */
export const allowanceOutcome = (op: string, n: number, of = ALLOWANCE_WRITES) =>
  `writes of ${op}, ${n} of ${of}`;

/**
 * A covered write's notice and transcript line (behaviour 42): the service, the method, the
 * whole address and the body's fields as its question would show them, with its number, so that
 * the user sees what each write the allowance lets through sends without opening the site.
 * @param of  the allowance's count (takeWrite's `of`)
 * @param write  the call's `what.write`: `fields`, each name and value as api-agent.ts escaped
 *   and cut them, and `more`, how many it left out
 */
export const allowanceNotice = (
  request: Pick<ApiRequest, "service" | "method" | "url">,
  n: number,
  of = ALLOWANCE_WRITES,
  write: unknown = undefined,
) =>
  `${request.service} ${request.method} ${request.url}${fieldsText(write)} (allowed, ${n} of ${of})`;

/**
 * A write's fields as a covered write's notice names them: ` product 3, quantity 1`, the rest
 * counted, ` no body` without any; "" when the caller passed none.
 */
function fieldsText(write: unknown) {
  if (!write || typeof write !== "object") return "";
  const w = write as { fields?: unknown; more?: unknown; graphql?: unknown };
  // A GraphQL write names its operation, then its variables, as its question does.
  const gql = typeof w.graphql === "string" ? ` ${w.graphql}` : "";
  const fields = Array.isArray(w.fields)
    ? w.fields.filter(
        (f) =>
          f && typeof f === "object" && typeof f.name === "string" && typeof f.value === "string",
      )
    : [];
  const more = Number(w.more) || 0;
  const shown = fields.map((f) => `${f.name} ${f.value}`);
  if (more) shown.push(`+ ${more} more`);
  if (!shown.length) return `${gql} ${gql ? "no variables" : "no body"}`;
  return `${gql} ${shown.join(", ")}`;
}

/**
 * The status bar's agent segment while allowances are in force (behaviour 42): the one with the
 * fewest writes left, and how many more allowances there are; null with none. It names the
 * service and the writes, not the operation: an id such as `post-api-basket-items` is Vimma's
 * word, not the user's, and the question that made the allowance showed its address.
 */
export function allowanceStatus(allowances: readonly { left: number; data: unknown }[]) {
  const first = [...allowances].sort((a, b) => a.left - b.left)[0];
  if (!first) return null;
  const d: { service?: unknown } = (first.data as { service?: unknown } | null | undefined) ?? {};
  // The others are counted as allowances, so that `+1` is not read as one more write.
  const others = allowances.length - 1;
  const more = others ? ` +${others} ${others === 1 ? "allowance" : "allowances"}` : "";
  const writes = first.left === 1 ? "write" : "writes";
  return `▲ ${String(d.service)} ${first.left} more ${writes}${more}`;
}
