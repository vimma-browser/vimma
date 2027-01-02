/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure part of the agent APIs' host (docs/specs/agent-apis.md, behaviours 1 and 26,
 * decisions 4, 9 and 18): `:api`'s words, where a service's description is read from, and the
 * compiled index as it is cached in the profile. `services/ApiHost.sys.mts` does the I/O.
 *
 * The cache holds the index, never the description (decision 9), keyed by the spec address and
 * the converter's version, so a new converter or a moved description builds it again. An entry
 * is read back only when its key is the one asked for and its index has the shape the converter
 * makes, so a stale or damaged file is downloaded again rather than trusted.
 */
import { closest } from "../keys/actions.ts";
import {
  FIXED_QUERY,
  INDEX_VERSION,
  MAX_INDEX_CHARS,
  MAX_SCHEMES,
  MAX_SERVER,
  MAX_VARIABLES,
  MAX_VARIABLE_VALUES,
  SCHEME_NAME,
} from "./openapi-index.ts";
import {
  APIS_DIR,
  MAX_PURPOSE_CHARS,
  checkBase,
  isLocalHost,
  isServiceName,
  serviceValueProblem,
} from "../config/apis-file.ts";
import { MAX_MAX_CHARS, MIN_MAX_CHARS } from "./api-reply.ts";
import { notCoveredText } from "./recorded-uncovered.ts";
import { exportOpenApi, exportText } from "./recorded-export.ts";
import { WAIT_DAYS } from "./recorded-waiting.ts";

import type { ApiIndex } from "./openapi-index.ts";
import type { NotCovered } from "./recorded-uncovered.ts";
import type { ApiService } from "../config/apis-file.ts";
import type { LeftOut, LeftOutReason } from "./recorded-export.ts";
import type { RecordedDescription } from "./recorded-description.ts";

/** Bumped when the cache file's own shape changes; part of the key. */
export const CACHE_FORMAT = 1;
/** A cached index is checked again with the description's ETag at most this often. */
export const REVALIDATE_MS = 24 * 60 * 60 * 1000;
/** An index in memory is dropped this long after its last use (decision 9). */
export const IDLE_MS = 10 * 60 * 1000;
/** The longest a description's download and conversion may take. */
export const DOWNLOAD_TIMEOUT_MS = 60 * 1000;

/** A service's name (apis-file.ts, NAME). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const USAGE =
  ":api takes nothing or list (the list), add [<description address>] [<name>], keep <name>, " +
  "drop <name>, confirm <name>, set <name> on|off or <key> <value>, refresh [<name>], " +
  "token <name> [--forget], remove <name>, restore <name>, rename <name> <new name>, log <name> " +
  "or export <name>";
/** The longest token the masked field takes. */
export const MAX_TOKEN_CHARS = 4096;

/** A parsed `:api` command (parseApiCommand). */
export type ApiCommand =
  | { kind: "list" }
  | { kind: "refresh"; name: string | null }
  | { kind: "log"; name: string }
  | { kind: "token"; name: string; extra?: true }
  | { kind: "forget"; name: string }
  | { kind: "remove"; name: string }
  | { kind: "restore"; name: string }
  | { kind: "keep"; name: string }
  | { kind: "drop"; name: string }
  | { kind: "add"; spec: string | null; name: string | null; base: string | null }
  | { kind: "rename"; name: string; to: string }
  | { kind: "confirm"; name: string }
  | { kind: "set"; name: string; key: "write"; value: boolean }
  | { kind: "set"; name: string; key: "write_allowance"; value: boolean }
  | { kind: "set"; name: string; key: "shared_sign_in"; value: boolean }
  | { kind: "set"; name: string; key: "enabled"; value: boolean }
  | { kind: "set"; name: string; key: "purpose"; value: string }
  | { kind: "set"; name: string; key: "base"; value: string }
  | { kind: "set"; name: string; key: "sites"; value: string[] }
  | { kind: "set"; name: string; key: "max_chars"; value: number }
  | { kind: "only"; name: string; add: boolean; entry: string }
  | { kind: "record"; name: string | null }
  | { kind: "record-stop" }
  | { kind: "export"; name: string }
  | { kind: "refuse"; text: string };

/**
 * `:api [refresh <name> | token <name> [--forget]]` (behaviours 5 and 26). The token itself is
 * never a word of the command: it goes in the masked field `token` opens. Words after the name
 * (a token typed there) are dropped, never repeated, and marked `extra`, so that the field still
 * opens and says they were not used: a refusal alone left the user with no token stored.
 * `list`, `remove <name>` and `restore <name>` are decisions 59 and 60; `add <address> [<name>]`,
 * `keep <name>` and `drop <name>` behaviours 32 to 34, the address checked by the host as a
 * proposal's `spec` is. `rename <name> <new name>` is behaviour 75. `add [<name>]` without an
 * address, its `spec` null, takes the selected tab's (behaviour 77): a word of a name's form is a
 * name, since an address starts with https://. `confirm <name>` and `set <name> write on|off` are
 * behaviours 43 and 44, and `set <name> write_allowance on|off` comes with Delivery 13; `set <name> on|off` and the keys of behaviour 57 are decisions 50 and 51,
 * each value held to the file's own rules here, before anything is asked or written; `spec`,
 * `auth`, `read_ops` and the rest stay edits of the file. `refresh` without a name refreshes
 * every kept service that is on (behaviour 65, decision 56). `log <name>` is behaviour 62: the
 * rows of `:mcp log` for that service. `record <name>` and `record stop` start and stop a
 * recording of a site's own requests (recorded-apis behaviours 1 and 4). `export <name>` writes a
 * recorded service as an OpenAPI document (recorded-api-export behaviour 1).
 */
export function parseApiCommand(text: string | undefined): ApiCommand {
  // The empty words that spaces at the ends or between words leave are filtered out.
  const words = (text ?? "").split(/\s/).filter(Boolean);
  if (!words.length) return { kind: "list" };
  // Stryker disable next-line StringLiteral: words is not empty here
  const [verb = "", name, ...rest] = words;
  if (verb === "list") {
    return name === undefined
      ? { kind: "list" }
      : { kind: "refuse", text: ":api list takes nothing" };
  }
  if (verb === "add") {
    if (name === undefined) return { kind: "add", spec: null, name: null, base: null };
    // Behaviour 54: a base after the name, or in its place, since a name holds no `:` or `/`;
    // the host holds it to behaviour 4. The tab's address (behaviour 77) takes one after a name.
    const address = (w: string) => /^https?:\/\//i.test(w);
    if (NAME.test(name) && !rest.length) return { kind: "add", spec: null, name, base: null };
    // Stryker disable next-line StringLiteral: rest has one word here
    if (NAME.test(name) && rest.length === 1 && address(rest[0] ?? "")) {
      return { kind: "add", spec: null, name, base: rest[0]! };
    }
    const [second, third, ...extra] = rest;
    const named = second !== undefined && NAME.test(second) ? second : null;
    const base = named === null ? (second ?? null) : (third ?? null);
    const leftOver = named === null ? third : extra[0];
    if (
      NAME.test(name) ||
      // Words past the base are in leftOver: third, or extra[0] after a name.
      leftOver !== undefined ||
      (base !== null && !address(base))
    ) {
      return {
        kind: "refuse",
        text:
          ":api add takes the address of an OpenAPI description (or none, in a tab that shows " +
          "one), then a name of a-z, 0-9 and - if you like, then a base, the address requests " +
          "go to, when the description names several",
      };
    }
    return { kind: "add", spec: name, name: named, base };
  }
  if (verb === "refresh" && name === undefined) return { kind: "refresh", name: null };
  if (
    verb === "refresh" ||
    verb === "remove" ||
    verb === "restore" ||
    verb === "keep" ||
    verb === "drop" ||
    verb === "confirm" ||
    verb === "log" ||
    verb === "export"
  ) {
    if (name !== undefined && !rest.length && NAME.test(name)) return { kind: verb, name };
    return { kind: "refuse", text: `:api ${verb} takes one service name (:api lists them)` };
  }
  if (verb === "set")
    return parseSet(
      // Stryker disable next-line StringLiteral: without text there are no words, returned above
      text ?? "",
      name,
      rest,
    );
  // recorded-apis behaviours 1 and 4. `stop` is the command, so no recording takes that name.
  // Without a name the host takes one from the tab's site (decision 73).
  if (verb === "record") {
    if (name === undefined) return { kind: "record", name: null };
    if (name === "stop" && !rest.length) return { kind: "record-stop" };
    if (!rest.length && NAME.test(name)) return { kind: "record", name };
    return {
      kind: "refuse",
      text:
        ":api record takes a name of a-z, 0-9 and -, starting with a letter, for the site of " +
        "the current tab (none takes one from the site), or stop",
    };
  }
  if (verb === "rename") {
    const [to, ...more] = rest;
    if (
      name === undefined ||
      to === undefined ||
      more.length ||
      !NAME.test(name) ||
      !NAME.test(to)
    ) {
      return {
        kind: "refuse",
        text: ":api rename takes a service's name and its new name, each of a-z, 0-9 and -, starting with a letter",
      };
    }
    return { kind: "rename", name, to };
  }
  if (verb === "token") {
    if (name === undefined || !NAME.test(name)) {
      return { kind: "refuse", text: ":api token takes one service name (:api lists them)" };
    }
    if (!rest.length) return { kind: "token", name };
    if (rest.length === 1 && rest[0] === "--forget") return { kind: "forget", name };
    // `--forget` among more words is refused, not taken for a token: opening the field would
    // answer a user who meant to remove the token with a prompt for one.
    if (rest.includes("--forget")) {
      return { kind: "refuse", text: ":api token <name> --forget takes nothing more" };
    }
    return { kind: "token", name, extra: true };
  }
  const near = closest(verb, [
    "list",
    "add",
    "keep",
    "drop",
    "confirm",
    "set",
    "refresh",
    "token",
    "remove",
    "restore",
    "rename",
    "log",
    "export",
  ]);
  return { kind: "refuse", text: near ? `${USAGE}: did you mean "${near}"?` : USAGE };
}

/**
 * `:api set <name> …` (behaviours 44, 57 and 58). `purpose` and `only` take the rest of the line
 * as typed, inner spaces kept, since a purpose is a sentence and a tag may have spaces. A word
 * that is no form is not repeated: a token pasted there by mistake would show again.
 * @param text  the whole argument of `:api`
 * @param rest  the words after the name
 */
function parseSet(text: string, name: string | undefined, rest: string[]): ApiCommand {
  if (name === undefined || !NAME.test(name) || !rest.length) {
    return {
      kind: "refuse",
      text: ":api set takes a service name and what to set (on, off, write on|off, purpose, …)",
    };
  }
  const no = (why: string): ApiCommand => ({ kind: "refuse", text: `:api set ${name} ${why}` });
  // Stryker disable next-line StringLiteral: rest is not empty here
  const [key = "", value, ...more] = rest;
  // The rest of the line after `<key>`, as typed.
  // The text starts with `set`, the name and the key, spaces aside: the first match is theirs.
  const tail = () => text.replace(/set\s+\S+\s+\S+/, "").trim();
  if (key === "on" || key === "off") {
    if (value !== undefined) return no(`${key} takes nothing more`);
    return { kind: "set", name, key: "enabled", value: key === "on" };
  }
  if (key === "write") {
    if ((value !== "on" && value !== "off") || more.length) return no("write takes on or off");
    return { kind: "set", name, key, value: value === "on" };
  }
  // Delivery 13: whether a write's question may offer the standing allowance (behaviour 50).
  if (key === "write_allowance") {
    if ((value !== "on" && value !== "off") || more.length) {
      return no("write_allowance takes on or off");
    }
    return { kind: "set", name, key, value: value === "on" };
  }
  // docs/specs/recorded-apis.md behaviour 42: whether every conversation's calls of a recorded
  // service use the agent workspace's sign-in; the host refuses it for any other service.
  if (key === "shared_sign_in") {
    if ((value !== "on" && value !== "off") || more.length) {
      return no("shared_sign_in takes on or off");
    }
    return { kind: "set", name, key, value: value === "on" };
  }
  if (key === "purpose") {
    // Quotes around the whole text are the habit of a shell, not part of the purpose.
    const quoted = /^"([^"]*)"$/.exec(tail());
    const purpose = quoted ? quoted[1]! : tail();
    if (serviceValueProblem("purpose", purpose)) {
      return no(
        `purpose takes 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what the ` +
          "service is for",
      );
    }
    return { kind: "set", name, key, value: purpose };
  }
  if (key === "sites") {
    const hosts = [...new Set(rest.slice(1).map((h) => h.toLowerCase()))];
    if (serviceValueProblem("sites", hosts)) {
      return no("sites takes host names, such as github.com, or none to remove the line");
    }
    return { kind: "set", name, key, value: hosts };
  }
  if (key === "max_chars") {
    // Stryker disable next-line StringLiteral: a missing value fails the digit test either way
    const n = /^\d{1,7}$/.test(value ?? "") && !more.length ? Number(value) : NaN;
    if (!(n >= MIN_MAX_CHARS && n <= MAX_MAX_CHARS)) {
      return no(`max_chars takes a whole number from ${MIN_MAX_CHARS} to ${MAX_MAX_CHARS}`);
    }
    return { kind: "set", name, key, value: n };
  }
  if (key === "only") {
    // `.` with the s flag takes the rest of the text.
    const m = /^([+-])\s*(\S.*)/s.exec(tail());
    if (!m) return no("only takes +<entry> or -<entry>");
    // Stryker disable next-line MethodExpression: tail() is trimmed and the group starts with a non-space
    const entry = m[2]!.trim();
    const problem = serviceValueProblem("only", [entry]);
    if (problem) return no(`only: ${problem}`);
    return { kind: "only", name, add: m[1] === "+", entry };
  }
  if (key === "base") {
    if (value === undefined || more.length) return no("base takes one https:// address");
    const checked = checkBase(value);
    if (!checked.ok) return no(`base: ${checked.message}`);
    return { kind: "set", name, key, value: checked.base };
  }
  return no(
    "takes on, off, write on|off, write_allowance on|off, shared_sign_in on|off, " +
      "purpose <text>, sites <host> …, max_chars <n>, only +<entry>, only -<entry> or base " +
      `<address>; change other keys in ${APIS_DIR}/${name}.toml`,
  );
}

/**
 * What a tab shows as JSON: the content types Firefox's JSON viewer takes for JSON
 * (devtools/client/jsonview/Sniffer.sys.mjs), `application/json` and `application/<x>+json`, the
 * form of OpenAPI's `application/vnd.oai.openapi+json`. JSON Lines and `text/plain` are not.
 */
const JSON_TYPE = /^application\/(?:[^;\s]+\+)?json$/;
const NO_TAB_JSON = ":api add needs an address: this tab shows no JSON description";

type AddTab = {
  contentType: string | null | undefined;
  address: string | null | undefined;
  agent?: boolean;
};

/**
 * `:api add` without an address (behaviour 77): the selected tab's address when the tab shows a
 * JSON document, by the content type its document was loaded with, never by the address's
 * suffix or anything the page says, because the type is what the server says the document is.
 * The fragment is dropped, since it never reaches the server. A tab of the agent workspace is
 * refused even then, because an agent may have chosen its address, and an address an agent
 * chooses is a proposal, which keeps its `proposed` marker; `:api add`'s keep writes none. The
 * address is then held to `spec`'s rules by the host, as a typed one is, and the host downloads
 * the description itself: what the tab shows is never read.
 * @param tab  the document's content type and the tab's address, as the browser holds them;
 *   `agent` when the tab is in the agent workspace's container or a conversation's
 */
export function tabAddSpec({
  contentType,
  address,
  agent = false,
}: AddTab): { spec: string } | { refuse: string } {
  // Stryker disable next-line StringLiteral: no JSON type is in the mutant's text, as in ""
  const typed = contentType ?? "";
  // split gives at least one part.
  const type = typed.split(";")[0]!.trim().toLowerCase();
  if (!JSON_TYPE.test(type) || !address) return { refuse: NO_TAB_JSON };
  if (agent) {
    return {
      refuse:
        ":api add takes no address from a tab of the agent workspace, where an agent may have " +
        "chosen it: let the agent propose the service, or type an address you chose " +
        "(:api add <address>)",
    };
  }
  const hash = address.indexOf("#");
  return { spec: hash < 0 ? address : address.slice(0, hash) };
}

/**
 * A token as the masked field took it (behaviour 5): printable ASCII only, without the spaces a
 * paste brings around it, at most MAX_TOKEN_CHARS. ASCII because a token goes in a header, which
 * carries bytes, and because the reply scrub (api-reply.ts) then covers every spelling a reply
 * can echo. A refusal never repeats what was typed.
 */
export function checkToken(text: string): { token: string } | { error: string } {
  const token = text.trim();
  if (!token) return { error: "no token was entered" };
  if (token.length > MAX_TOKEN_CHARS) {
    return { error: `the token is longer than ${MAX_TOKEN_CHARS} characters` };
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    return { error: "a token is printable ASCII without spaces; this one has other characters" };
  }
  return { token };
}

/** The shortest password, or user name without one, that basic authentication takes. */
export const MIN_BASIC_SECRET_CHARS = 8;

/**
 * A user name and password for `auth = "basic"` as the masked field took them (behaviour 53):
 * typed as `user name:password`, held to checkToken's rules, with a user name, since RFC 7617
 * splits the pair at its first colon. The password may be empty, for a service that takes a key
 * as the user name, which is then the secret (basicSecrets). The secret is at least
 * MIN_BASIC_SECRET_CHARS long, because each place a reply echoes it reads `[token]`, and a short
 * one would mark common words and tell an agent where it stood. A refusal never repeats what was
 * typed.
 */
export function checkBasic(text: string): { token: string } | { error: string } {
  const checked = checkToken(text);
  const how = "type the user name and the password as user name:password";
  if ("error" in checked) {
    // Stryker disable next-line Regex: of checkToken's errors only one holds `a token`, at its start
    return { error: text.trim() ? `${checked.error.replace(/^a token/, "it")}: ${how}` : how };
  }
  const colon = checked.token.indexOf(":");
  if (colon < 1) return { error: how };
  const password = checked.token.slice(colon + 1);
  if ((password || checked.token.slice(0, colon)).length < MIN_BASIC_SECRET_CHARS) {
    return {
      error:
        `the password is shorter than ${MIN_BASIC_SECRET_CHARS} characters (or, without one, ` +
        "the user name): Vimma takes no shorter one, since replies are scrubbed of it",
    };
  }
  return checked;
}

/**
 * What a reply could echo of a basic authentication's pair (behaviour 53, decision 46): the pair,
 * its encoded form as `Authorization: Basic` carries it (with and without its `=` padding), and
 * the password, or the user name when the password is empty, since the name is then the key.
 * Each is matched in its own case (api-reply.ts, Secret). The user name beside a password is no
 * secret: replies name the user who signed in, and scrubbing it would hide that.
 * @param pair  as checkBasic took it
 */
export function basicSecrets(pair: string): { text: string; cased: true }[] {
  const colon = pair.indexOf(":");
  const password = pair.slice(colon + 1);
  // checkBasic took printable ASCII only, which btoa encodes as is.
  const encoded = btoa(pair);
  // Base64 pads only at its end.
  return [pair, encoded, encoded.replace(/=+/, ""), password || pair.slice(0, colon)].map(
    (text) => ({ text, cased: true }),
  );
}

/**
 * The days before a token's expiry date from which its row and a notice say so (behaviour 76).
 */
export const EXPIRY_SOON_DAYS = 7;

export type ExpiryStage = "none" | "soon" | "today" | "expired";
/** The stages in the order they come; each is said once (laterStage). */
const STAGES: readonly ExpiryStage[] = ["none", "soon", "today", "expired"];
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * The days from the epoch of a `YYYY-MM-DD` that is a calendar date, or null. Counted in UTC so
 * that a change of daylight saving time never makes a day 23 or 25 hours long.
 */
function dayNumber(day: string) {
  const m = ISO_DAY.exec(day);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  // Date.UTC rolls 2027-02-30 over to 2027-03-02: only a date that reads back as typed is one.
  // Whatever rolls over (a day past its month's end, a month of 00 or past 12) changes the year
  // or the day's number, and Date.UTC reads a year below 100 as 19xx: the month needs no check.
  if (back.getUTCFullYear() !== y || back.getUTCDate() !== d) return null;
  return t / 86400000;
}

/**
 * The day before `day` (`YYYY-MM-DD`), or `day` itself when it is not a calendar date.
 */
export function dayBefore(day: string) {
  const n = dayNumber(day);
  return n === null ? day : new Date((n - 1) * 86400000).toISOString().slice(0, 10);
}

/**
 * The local calendar's date of `date` as `YYYY-MM-DD`: the day a user means by a date, in the
 * time zone Vimma runs in (behaviour 76).
 */
export function localDay(date: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The expiry date typed on the token field's second line (behaviour 76): an ISO calendar date
 * from `today` on, because it reads the same in every locale; an empty line is no date. A
 * refusal names the form, or today, so the user can retype it without the token.
 * @param today  as localDay gives it
 */
export function checkExpiry(
  text: string,
  today: string,
): { expires: string | null } | { error: string } {
  const day = text.trim();
  if (!day) return { expires: null };
  const n = dayNumber(day);
  if (n === null) {
    return {
      error: "the expiry date is not a calendar date: type it as YYYY-MM-DD, or leave it empty",
    };
  }
  const now = dayNumber(today);
  if (now !== null && n < now)
    return { error: `the expiry date ${day} has passed (today is ${today})` };
  return { expires: day };
}

/**
 * Where `expires` stands on `today`: `none` more than EXPIRY_SOON_DAYS before, `soon` from then,
 * `today` on the day, `expired` after; `days` is the whole days left (negative after).
 */
export function expiryStage(expires: string, today: string): { stage: ExpiryStage; days: number } {
  const a = dayNumber(expires);
  const b = dayNumber(today);
  if (a === null || b === null) return { stage: "none", days: 0 };
  const days = a - b;
  const stage =
    days > EXPIRY_SOON_DAYS ? "none" : days > 0 ? "soon" : days === 0 ? "today" : "expired";
  return { stage, days };
}

/**
 * Whether `stage` comes after the one last said (null: none said), so that each is said once and
 * never an earlier one again.
 */
export function laterStage(stage: ExpiryStage, said: ExpiryStage | null) {
  return STAGES.indexOf(stage) > STAGES.indexOf(said ?? "none");
}

const inDays = (n: number) => `in ${n} day${n === 1 ? "" : "s"}`;

/**
 * The notice of a stage (behaviour 76), naming the command that enters a new token.
 */
export function expiryNotice(name: string, expires: string, today: string) {
  const { stage, days } = expiryStage(expires, today);
  const when =
    stage === "expired"
      ? `expired ${expires}`
      : stage === "today"
        ? "expires today"
        : stage === "soon"
          ? `expires ${inDays(days)}`
          : `expires ${expires}`;
  return `${name}: token ${when}, run :api token ${name}`;
}

/**
 * The notice when a reply with status 401 refuses a service's token (behaviour 63): the service's
 * name and the command that enters a new token, never the token or an address.
 */
export const tokenRefusedNotice = (name: string) =>
  `${name}: token refused (401), run :api token ${name}`;

/**
 * What the store's notice adds for a date (behaviour 76): the date, with the days when they are
 * EXPIRY_SOON_DAYS or fewer, so that this stage needs no notice of its own.
 */
export function expiryStored(expires: string | null, today: string) {
  if (!expires) return "";
  const { stage, days } = expiryStage(expires, today);
  if (stage === "today") return "; it expires today";
  if (stage === "soon") return `; it expires ${inDays(days)} (${expires})`;
  return `; it expires ${expires}`;
}

/**
 * The row's words for a token's state (behaviour 76): the date while it is far, the days from
 * EXPIRY_SOON_DAYS before, and after it the command that enters a new one.
 */
export function tokenSetText(name: string, expires: string | null, today: string) {
  if (!expires) return "token set";
  const { stage, days } = expiryStage(expires, today);
  if (stage === "expired") return `token expired ${expires} (:api token ${name})`;
  if (stage === "today") return "token expires today";
  if (stage === "soon") return `token expires ${inDays(days)}`;
  return `token set, expires ${expires}`;
}

export type SpecLocation = { kind: "url"; url: string } | { kind: "file"; path: string };

/**
 * Where a service's description is read from: its https address, or its file, absolute, from
 * the home folder for `~/`, else from the folder apis/ (behaviour 28). An address on a local
 * host is refused as `base` is (decision 4): the download is a request from chrome, which
 * Firefox's local network check does not stop.
 * @param where  the folder apis/ and the home folder
 */
export function specLocation(
  service: Pick<ApiService, "spec" | "specIsUrl">,
  { folder, home }: { folder: string; home: string },
): SpecLocation | { kind: "error"; message: string } {
  const { spec } = service;
  if (!service.specIsUrl) {
    if (spec.startsWith("/")) return { kind: "file", path: spec };
    if (spec.startsWith("~/")) return { kind: "file", path: `${home}/${spec.slice(2)}` };
    return { kind: "file", path: `${folder.replace(/\/$/, "")}/${spec}` };
  }
  let url: URL;
  try {
    url = new URL(spec);
  } catch {
    return { kind: "error", message: "spec is not an https:// address" };
  }
  if (url.protocol !== "https:")
    return { kind: "error", message: "spec is not an https:// address" };
  if (isLocalHost(url.hostname)) {
    return {
      kind: "error",
      message:
        `spec's host is a local address or name (${url.hostname}): Vimma does not download ` +
        "from the local network",
    };
  }
  return { kind: "url", url: url.href };
}

/**
 * The text whose hash names a cached index: the cache's format, the converter's version and
 * the description's address or path.
 */
export function cacheKeySource(location: SpecLocation) {
  const where = location.kind === "url" ? location.url : location.path;
  return `${CACHE_FORMAT}.${INDEX_VERSION} ${location.kind} ${where}`;
}

export type CacheEntry = {
  /** cacheKeySource's text */
  key: string;
  /** the description's ETag, or a file's stat, for revalidation */
  etag: string | null;
  /** when the description was last fetched or revalidated (ms) */
  checked: number;
  index: ApiIndex;
};

export function cacheEntryText(entry: CacheEntry) {
  return JSON.stringify({
    key: entry.key,
    etag: entry.etag,
    checked: entry.checked,
    index: entry.index,
  });
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown) => Array.isArray(v) && v.every((s) => typeof s === "string");

/**
 * Whether `op` has the fields every later use reads, with their types.
 */
function isOperation(op: unknown) {
  return (
    isObj(op) &&
    typeof op.id === "string" &&
    typeof op.declared === "boolean" &&
    typeof op.method === "string" &&
    typeof op.path === "string" &&
    typeof op.summary === "string" &&
    typeof op.signature === "string" &&
    isStringArray(op.tags) &&
    Array.isArray(op.params) &&
    op.params.every(
      (p) =>
        isObj(p) &&
        typeof p.name === "string" &&
        (p.in === "path" || p.in === "query") &&
        typeof p.required === "boolean" &&
        typeof p.type === "string",
    ) &&
    (op.body === null || isBody(op.body)) &&
    (op.servers === undefined || (Array.isArray(op.servers) && op.servers.every(isTemplate))) &&
    (op.fixedQuery === undefined ||
      (Array.isArray(op.fixedQuery) &&
        op.fixedQuery.length > 0 &&
        op.fixedQuery.every(
          (q) =>
            isObj(q) &&
            typeof q.name === "string" &&
            typeof q.value === "string" &&
            FIXED_QUERY.test(q.name) &&
            FIXED_QUERY.test(q.value),
        )))
  );
}

/**
 * Whether `fields` and `more` are the converter's list of fields and its count of the rest.
 */
const isFields = (fields: unknown, more: unknown) =>
  Array.isArray(fields) &&
  fields.every((f) => isObj(f) && typeof f.name === "string" && typeof f.required === "boolean") &&
  Number.isSafeInteger(more) &&
  (more as number) >= 0;

/**
 * Whether `body` has the shape the converter gives an operation's body, which a find's line and
 * a call read (openapi-index.ts, Body).
 */
function isBody(body: unknown) {
  return (
    isObj(body) &&
    (body.media === "json" || body.media === "form" || body.media === "other") &&
    typeof body.contentType === "string" &&
    typeof body.required === "boolean" &&
    isFields(body.fields, body.moreFields) &&
    // A body of alternatives (behaviour 78): each one's label, type and fields.
    ((body.variants === undefined && body.moreVariants === undefined) ||
      (Array.isArray(body.variants) &&
        body.variants.every(
          (v) =>
            isObj(v) &&
            typeof v.label === "string" &&
            typeof v.type === "string" &&
            isFields(v.fields, v.moreFields),
        ) &&
        Number.isSafeInteger(body.moreVariants) &&
        (body.moreVariants as number) >= 0))
  );
}

const SCHEME_KINDS = new Set(["bearer", "header", "query", "basic", "oauth", "other"]);
/** Whether `s` has the shape the converter gives a scheme (openapi-index.ts, Scheme). */
const isScheme = (s: unknown) =>
  isObj(s) &&
  SCHEME_KINDS.has(s.kind as string) &&
  typeof s.name === "string" &&
  (s.name === "" || SCHEME_NAME.test(s.name));

/**
 * Whether `t` has the shape the converter gives a server template (openapi-index.ts,
 * ServerTemplate): an address, and for each variable a list of strings or null.
 */
const isTemplate = (t: unknown) =>
  isObj(t) &&
  typeof t.url === "string" &&
  t.url.length <= MAX_SERVER &&
  isObj(t.variables) &&
  Object.keys(t.variables).length <= MAX_VARIABLES &&
  Object.values(t.variables).every(
    (v) => v === null || (isStringArray(v) && v.length <= MAX_VARIABLE_VALUES),
  );

/**
 * A cache file's entry, or null when it is for another key, another converter version, or not
 * what cacheEntryText writes.
 */
export function readCacheEntry(text: string, key: string): CacheEntry | null {
  if (typeof text !== "string" || text.length > MAX_INDEX_CHARS + 64 * 1024) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } /* Stryker disable next-line BlockStatement: an undefined raw is no object, so the entry is null */ catch {
    return null;
  }
  if (!isObj(raw) || raw.key !== key) return null;
  if (raw.etag !== null && typeof raw.etag !== "string") return null;
  // Number.isFinite is false for anything that is not a number, without converting it.
  if (!Number.isFinite(raw.checked)) return null;
  const index = raw.index;
  if (
    !isObj(index) ||
    index.version !== INDEX_VERSION ||
    typeof index.openapi !== "string" ||
    typeof index.title !== "string" ||
    !isStringArray(index.servers) ||
    !Array.isArray(index.templates) ||
    !index.templates.every(isTemplate) ||
    !Array.isArray(index.schemes) ||
    index.schemes.length > MAX_SCHEMES ||
    !index.schemes.every(isScheme) ||
    typeof index.dropped !== "number" ||
    typeof index.truncated !== "boolean" ||
    !Array.isArray(index.operations) ||
    !index.operations.every(isOperation)
  ) {
    return null;
  }
  return {
    key,
    etag: raw.etag as string | null,
    checked: raw.checked as number,
    index: index as unknown as ApiIndex,
  };
}

/**
 * Whether a cached index is due to be checked again: a day after it was, or when the clock is
 * now before that time.
 */
export function isStale(checked: number, now: number) {
  return now < checked || now - checked >= REVALIDATE_MS;
}

type OperationCounts = { kept: number; total: number; truncated: boolean; outside?: number };

/**
 * A service's operation count as `:api` shows it.
 * @param counts  `kept`: after `only`; `outside`: left out for their servers (behaviour 54), not
 *   in `total`
 */
export function operationsText({ kept, total, truncated, outside = 0 }: OperationCounts) {
  const words = `${kept} operation${kept === 1 ? "" : "s"}`;
  const counted =
    kept !== total
      ? `${words} (of ${total}; only)`
      : truncated
        ? `${words} (the description had more)`
        : words;
  return outside ? `${counted}, ${outsideText(outside)}` : counted;
}

/**
 * The operations left out for their servers (behaviour 54), as `:api` and `:api add`'s question
 * say them.
 */
export const outsideText = (n: number) => `${n} left out: on another server than base`;

/**
 * The operations a refresh added and those it no longer found, by id (behaviour 65), each list in
 * the order of the index it comes from.
 * @param before  the operations in force before the refresh
 * @param after  those in force after it
 */
export function operationChanges(
  before: readonly { id: string }[],
  after: readonly { id: string }[],
) {
  const had = new Set(before.map((o) => o.id));
  const has = new Set(after.map((o) => o.id));
  return {
    added: after.filter((o) => !had.has(o.id)).map((o) => o.id),
    gone: before.filter((o) => !has.has(o.id)).map((o) => o.id),
  };
}

const sinceApproved = (n: number) => `${n} new operation${n === 1 ? "" : "s"} since you approved`;

type RefreshFound =
  | { kind: "changes"; added: number; gone: number; unseen?: number }
  | { kind: "first"; operations: string; unseen?: number }
  | { kind: "failed"; reason: string };

/**
 * The notice a refreshed service ends in (behaviour 65, decision 56): `unchanged`, what is new
 * and gone, the count in force when there was no index to compare with, or the failure with its
 * reason, which keeps the last good index in force. `unseen`: the operations under `only` not
 * seen since they were approved, when this refresh added one (behaviour 56), said in the same
 * notice so that the refresh's own is not replaced by a second.
 */
export function refreshNotice(name: string, found: RefreshFound) {
  if (found.kind === "failed") return `${name}: description unreachable (${found.reason})`;
  const unseen = found.unseen ? `; ${sinceApproved(found.unseen)}` : "";
  if (found.kind === "first") return `${name}: ${found.operations}${unseen}`;
  const parts = [
    ...(found.added ? [`${found.added} new`] : []),
    ...(found.gone ? [`${found.gone} gone`] : []),
  ];
  return `${name}: ${parts.length ? parts.join(", ") : "unchanged"}${unseen}`;
}

/**
 * The operations of a service with `only` that were approved (behaviour 56, decision 49):
 * `scope` names the `spec` and `only` they were approved under, `seen` the ids in force then,
 * `known` those in force at the last index, which tells an index that brings an operation from
 * one that only shows the same ones again. Kept in the profile, never in the service's file.
 */
export type OperationsSeen = { scope: string; seen: string[]; known: string[] };

/**
 * A service's record checked against the operations an index puts in force (behaviour 56): with
 * no record, or one of another scope, the operations in force become the record, since the user
 * wrote that `spec` and `only` or answered the question that wrote them; otherwise those added
 * and gone since they were approved, by id in the order of their index, and `announce`, the count
 * of those added, when this index brought one the last index lacked and the user has not seen,
 * so that each addition is said once and an unchanged index every day says nothing (decision 56).
 * `changed` in the result: the record is to be written again.
 * @param ids  the operations in force, after `only`
 */
export function operationsSeen(
  record: OperationsSeen | null,
  scope: string,
  ids: readonly string[],
): { record: OperationsSeen; changed: boolean; added: string[]; gone: string[]; announce: number } {
  if (!record || record.scope !== scope) {
    return {
      record: { scope, seen: [...ids], known: [...ids] },
      changed: true,
      added: [],
      gone: [],
      announce: 0,
    };
  }
  const seen = new Set(record.seen);
  const now = new Set(ids);
  const known = new Set(record.known);
  const added = ids.filter((id) => !seen.has(id));
  const brought = ids.some((id) => !known.has(id) && !seen.has(id));
  const changed = ids.length !== record.known.length || ids.some((id) => !known.has(id));
  return {
    record: changed ? { scope, seen: [...record.seen], known: [...ids] } : record,
    changed,
    added,
    gone: record.seen.filter((id) => !now.has(id)),
    announce: brought ? added.length : 0,
  };
}

/** The profile's file as JSON.parse may give it: every value is checked before it is used. */
type SeenFile = {
  services?: Record<string, { scope?: unknown; seen?: unknown; known?: unknown } | null>;
};

/**
 * The records of the operations seen as the profile's file holds them, by service name; anything
 * that is not one reads as no record, which the next index writes again.
 */
export function readOperationsSeen(text: string): Map<string, OperationsSeen> {
  const all: Map<string, OperationsSeen> = new Map();
  let data: SeenFile | null;
  try {
    data = JSON.parse(text);
  } /* Stryker disable next-line BlockStatement: undefined data has no services, so the map stays empty */ catch {
    return all;
  }
  const services = data?.services;
  if (!services || typeof services !== "object" || Array.isArray(services)) return all;
  const ids = (list: unknown): list is string[] =>
    Array.isArray(list) && list.every((id) => typeof id === "string");
  for (const [name, r] of Object.entries(services)) {
    if (!isServiceName(name) || typeof r?.scope !== "string") continue;
    if (!ids(r.seen) || !ids(r.known)) continue;
    all.set(name, { scope: r.scope, seen: r.seen, known: r.known });
  }
  return all;
}

/**
 * The profile's file of the operations seen, by service name in order.
 */
export function operationsSeenText(all: ReadonlyMap<string, OperationsSeen>) {
  const names = [...all.keys()].sort();
  return JSON.stringify({ services: Object.fromEntries(names.map((n) => [n, all.get(n)])) });
}

/**
 * The notice of operations added under `only` since they were approved (behaviour 56), when a
 * refresh the user did not ask for, the daily revalidation of decision 9, brings one.
 * @param count  every operation not seen, not only the newest
 */
export const newOperationsNotice = (name: string, count: number) =>
  `${name}: ${sinceApproved(count)}`;

/**
 * The risk a recording carries and what it keeps (recorded-apis behaviours 2 and 62, decisions
 * 15 and 73): the two sentences of `:api record`'s notice, which an agent's start asks in the
 * same words (behaviour 48, decision 30), so that the user learns one question. The risk comes
 * first, since it is the part to weigh before `y`.
 */
export const RECORD_SENTENCES =
  "The site may not allow automated use and may restrict your account. Vimma keeps how its " +
  "requests are built, and of their values only fixed ones such as a store's id, which you " +
  "see first.";

/**
 * The notice before a recording starts (recorded-apis behaviours 2 and 62, decision 73),
 * answered with `y` or `n`; it says when the site is kept already under another name, since a
 * second service of one site is rarely what the user meant.
 * @param site  the registrable domain of the current tab
 * @param name  a service name (NAME)
 * @param keptAs  the kept recorded service of `site` under another name
 */
export function recordQuestion(site: string, name: string, keptAs: string | null = null) {
  const kept = keptAs
    ? ` ${site} is already kept as ${keptAs} (:api record ${keptAs} records it again).`
    : "";
  return `Record ${site} as ${JSON.stringify(name)}?${kept} ${RECORD_SENTENCES}   y record · n no`;
}

/**
 * The notice once the user's `y` started a recording (recorded-apis decision 73): what to do on
 * the site, and to reload first, since the requests a page made before the start are not seen.
 */
export const recordStartNotice = (name: string, site: string) =>
  `recording ${name} on ${site}: reload the page, then do what agents will do there ` +
  "(search, open a product, add one to the basket) · :api record stop when done";

/**
 * The name `:api record` takes when given none (recorded-apis decision 73): the registrable
 * domain's first label, `k-ruoka` for `k-ruoka.fi`, held to a service name (NAME).
 * @param site  a registrable domain, in ASCII
 */
export function recordName(site: string) {
  // split always gives a first item.
  const label = site
    .toLowerCase()
    .split(".")[0]!
    .replace(/[^a-z0-9-]/g, "");
  const name = (/^[a-z]/.test(label) ? label : `site-${label}`).slice(0, 32).replace(/-+$/, "");
  // `stop` is the command's own word (parseApiCommand), checked after the cut that can make it.
  return name === "stop" ? "stop-site" : name;
}

/**
 * The user's notice once an agent's start was answered `y` and the recording runs
 * (recorded-apis behaviour 48): which agent asked, and the command that ends it.
 * @param who  the agent's name, as cleaned
 */
export const recordStartedNotice = (name: string, site: string, who: string) =>
  `recording ${name} on ${site} for ${who}: :api record stop ends it`;

/**
 * Why a recording stopped, in words (recorded-apis behaviour 4), for every reason but the
 * command, which the user gave and needs no reason.
 */
const STOP_REASONS: Record<string, (caps: { minutes: number; requests: number }) => string> = {
  "tab-closed": () => "the tab it started on closed",
  "workspace-closed": () => "the agent workspace was closed",
  quit: () => "Vimma quit",
  "mcp-off": () => "MCP was turned off",
  time: ({ minutes }) =>
    `it ran ${minutes} minute${minutes === 1 ? "" : "s"} ([mcp] record_max_minutes)`,
  requests: ({ requests }) => `it observed ${requests} requests ([mcp] record_max_requests)`,
  // Behaviour 51: a recording an agent asked for ends with its agent.
  agent: () => "its agent stopped it",
  "task-ended": () => "its agent's task ended",
  "agent-gone": () => "its agent disconnected",
};

type RecordStop = {
  name: string;
  reason: string;
  operations: number;
  excluded: number;
  telemetry?: number;
  notCovered?: NotCovered | null;
  minutes: number;
  requests: number;
};

/**
 * What a recording's stop says (recorded-apis behaviours 4, 8, 14 and 69): its reason unless the
 * user stopped it, the operations seen, the requests left out as ordering or paying, by number
 * only, what the recording did not cover, and, with operations seen, that they are not kept yet
 * and how to keep them; without any, that there is nothing to keep (decision 72).
 * @param stop  `minutes` and `requests`: the caps it ran with; `telemetry`: the writes left out
 *   as telemetry (behaviour 66); `notCovered`: what the recording did not cover (behaviour 69)
 */
export function recordStopText({
  name,
  reason,
  operations,
  excluded,
  telemetry = 0,
  notCovered = null,
  minutes,
  requests,
}: RecordStop) {
  const why = STOP_REASONS[reason];
  const head = `recording ${name} stopped${why ? `, ${why({ minutes, requests })}` : ""}`;
  const parts = [
    operations === 0
      ? "no operation seen"
      : `${operations} operation${operations === 1 ? "" : "s"} seen`,
    ...(excluded > 0
      ? [`${excluded} request${excluded === 1 ? "" : "s"} not recorded (order or payment)`]
      : []),
    ...(telemetry > 0
      ? [`${telemetry} request${telemetry === 1 ? "" : "s"} not recorded (telemetry)`]
      : []),
  ];
  const uncovered = notCoveredText(notCovered);
  const tail = uncovered ? ` · ${uncovered}` : "";
  // A user who reads "seen" takes it as saved, so the stop says that it is not kept, how to
  // keep it and how long it waits (decision 67). At quit nobody reads it.
  if (operations > 0) {
    const keep =
      reason === "quit"
        ? ""
        : ` · not kept yet: ask an agent to use ${name}, or pick them in :api (Enter, p) · ` +
          `it waits ${WAIT_DAYS} days`;
    return `${head}: ${parts.join(", ")}${tail}${keep}`;
  }
  // Decision 72: a stop that saw nothing leaves no seen list, so nothing waits and `:api` has
  // nothing to list; at quit nobody reads it.
  const nothing = reason === "quit" ? "" : " · nothing to keep";
  return `${head}: ${parts.join(", ")}${tail}${nothing}`;
}

/**
 * Behaviour 14's reasons as the export's notice and refusal say them.
 */
const LEFT_OUT_WORDS: Record<LeftOutReason, string> = {
  graphql: "GraphQL",
  method: "a method OpenAPI does not have",
  "same path on another host": "same path on another host",
  "same path": "same path",
};

/**
 * The operations left out, counted by reason in behaviour 14's order: `(GraphQL)` for one
 * reason, `(2 GraphQL, 1 same path)` for several.
 */
function leftOutText(leftOut: LeftOut[]) {
  const counts: Map<string, number> = new Map();
  for (const { reason } of leftOut) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  const order = Object.keys(LEFT_OUT_WORDS).filter((r): r is LeftOutReason => counts.has(r));
  if (order.length === 1) return `(${LEFT_OUT_WORDS[order[0]!]})`;
  return `(${order.map((r) => `${counts.get(r)} ${LEFT_OUT_WORDS[r]}`).join(", ")})`;
}

/**
 * What `:api export <name>` writes of `description` (recorded-api-export behaviours 2 and 3):
 * the file's name, its text and what was left out, or the refusal when no operation can be
 * exported. The name is a service's (`NAME`), so it is a file name as it stands.
 */
export function exportPlan(
  name: string,
  description: RecordedDescription,
):
  { fileName: string; text: string; operations: number; leftOut: LeftOut[] } | { refused: string } {
  const { document, leftOut } = exportOpenApi(description);
  const total = description.operations.length;
  const operations = total - leftOut.length;
  if (operations === 0) {
    const why = `nothing to export from ${name}`;
    if (total === 0) return { refused: `${why}: it holds no operation` };
    const all = total === 1 ? "its 1 operation is" : `all ${total} operations are`;
    if (leftOut.every((l) => l.reason === "graphql")) return { refused: `${why}: ${all} GraphQL` };
    return { refused: `${why}: ${all} left out ${leftOutText(leftOut)}` };
  }
  return { fileName: `${name}.openapi.json`, text: exportText(document), operations, leftOut };
}

/**
 * The notice of a written export (behaviour 4): the count, the file and its folder, and what
 * was left out by reason.
 * @param file  the name written, ` (1)` and so on included
 * @param dir  the folder as the user reads it, `~` for the home folder
 */
export function exportedNotice(
  name: string,
  plan: { operations: number; leftOut: LeftOut[] },
  file: string,
  dir: string,
) {
  const n = plan.operations;
  const head = `exported ${name}: ${n} operation${n === 1 ? "" : "s"} to "${file}" in ${dir}`;
  return plan.leftOut.length
    ? `${head} · ${plan.leftOut.length} left out ${leftOutText(plan.leftOut)}`
    : head;
}
