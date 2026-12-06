/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md behaviours 34, 60, 61, 63, 64, 68 and 69,
 * decisions 53, 55 and 60): the service files of the folder `apis/` and the services tried in
 * memory as picker rows, one line each, then the stored tokens that no service uses, the view of
 * one service that `Enter` opens, what the row keys do, and the questions `d` and `:api remove`
 * ask. Pure: services/ApiHost.sys.mjs reads the folder, the tokens' record and holds the tries.
 */
import {
  APIS_DIR,
  MAX_SERVICES,
  isPurpose,
  isServiceName,
  serviceFileName,
  serviceFiles,
  serviceStem,
} from "../config/apis-file.mjs";
import { expiryStage, localDay, outsideText, tokenSetText } from "./api-services.mjs";
import { clockTime, pausedText } from "./api-rate.mjs";
import { staleText } from "./recorded-drift.mjs";
import {
  MAX_ONLY_IDS,
  changesWord,
  isOwnHost,
  routeOf,
  routeTexts,
} from "./recorded-description.mjs";
import { recordedRead, relabelRefusal } from "./recorded-index.mjs";
import { keptFor } from "./recorded-constants.mjs";
import { notCoveredText } from "./recorded-uncovered.mjs";
import { quoteLikes } from "../text/strings.mjs";

/** @import { LastCall, ServicePause } from "./api-rate.mjs" */
/** @import { RecordedDescription, RecordedOperation } from "./recorded-description.mjs" */
/** @import { NotCovered } from "./recorded-uncovered.mjs" */

/**
 * One service file, or one tried service (behaviour 34), as ApiHost lists it.
 * @typedef {object} ApiListRow
 * @property {string} fileName      "" for a tried service, which has no file
 * @property {string} name          the file's name without `.toml`
 * @property {string} file          its path, `~/…` under the home folder
 * @property {string | null} description  its own `<name>.json` beside it, when its spec names it;
 *   a recorded service's `<name>.recorded.json`
 * @property {ApiRowState} state
 * @property {string} [by]          a tried service's agent, or `:api add`
 * @property {string | null} error  a file's error with its line, or a download's failure
 * @property {string | null} base
 * @property {string | null} auth
 * @property {boolean} token        a token is stored for it
 * @property {string | null} [expires]  the expiry date typed with it (behaviour 76)
 * @property {number | null} [refused]  when a 401 last refused its token, while the mark holds
 *   (behaviour 63)
 * @property {boolean} write
 * @property {string | null} operations  the count when its index is cached
 * @property {ServicePause | null} [paused]  the back-off in force (behaviours 48 and 66)
 * @property {string | null} [purpose]  what it was set up for (behaviours 34 and 36)
 * @property {{ by: string, ended: boolean, operations: string } | null} [widened]  a kept
 *   service an agent widened (behaviour 55): who, whether that widening ended, and the operations
 *   it holds
 * @property {boolean} [off]  the user turned it off (behaviour 58)
 * @property {number | null} [unreachable]  when a refresh of its description first failed, the
 *   last good index staying in force, until one succeeds (behaviour 65)
 * @property {number} [unseen]  the operations a refresh added under `only` since the user last
 *   approved (behaviour 56)
 * @property {boolean} [confirmable]  operations were added or are gone under `only` since the
 *   user last approved, which `:api confirm` marks as seen (recorded-apis decision 71)
 * @property {{ site: string, day: string, excluded: number, telemetry?: number, stale?: number,
 *   age?: string | null } | null} [recorded]  a recorded service's or a seen list's site, the day
 *   its recording stopped and the requests it left out (docs/specs/recorded-apis.md behaviours 8
 *   and 14); a kept one's stale operations (behaviour 29) and the age warning of a description 30
 *   days old or more (behaviour 31)
 */
/**
 * A row's state: `recorded, not kept` is a stopped recording's seen list, in memory only
 * (docs/specs/recorded-apis.md behaviour 14).
 * @typedef {"kept" | "proposed" | "error" | "tried" | "tried, ended" | "recorded, not kept"}
 *   ApiRowState
 */

/**
 * A row of the list.
 * @typedef {object} ApiItem
 * @property {"api"} kind
 * @property {string} apiId     the file's name: `d` acts on the file, so a file whose name is
 *   not a valid service name can still be removed; `tried:<name>` for a tried service;
 *   `token:<name>` for a token without a service
 * @property {string} display   the service's name
 * @property {ApiListRow["state"] | "token"} state
 * @property {string} detail
 * @property {boolean} active   never
 * @property {"tokens"} [section]  the section of the tokens without a service (behaviour 64);
 *   the services' rows have none
 * @property {string} hint  the hint line while the row is selected: only the keys that act on
 *   it (docs/specs/recorded-apis.md decision 71)
 * @property {true} [pick]  PICK_KEY on the row opens the picker of its operations: a seen list's
 *   or a kept recorded service's (decision 71)
 */

/**
 * The keys of behaviour 61 (decision 53) that act on a service from its row and from its view,
 * as formatKey writes them; the letters follow the pickers Vimma already has.
 */
export const API_VIEW_KEYS = Object.freeze(["t", "w", "c", "r", "l", "o", "y", "shift+y"]);

/**
 * The list's keys on a row in browse mode: Delivery 9's `d`, then behaviour 61's. `Enter` opens
 * the row's view (behaviour 60). `d` is not a key of the view, so that a service is never removed
 * by a stray key while the user reads about it.
 */
export const API_LIST_KEYS = Object.freeze(["d", ...API_VIEW_KEYS]);

/** The start of a tried service's row id, which no file name has (a file's ends in `.toml`). */
export const TRIED_ID = "tried:";

/** The start of a seen list's row id (recorded-apis behaviour 14), as TRIED_ID is a try's. */
export const SEEN_ID = "seen:";

/** A seen list's row state (recorded-apis behaviour 14). */
const SEEN_STATE = "recorded, not kept";

/**
 * What a row's purpose is shown behind (agent-apis behaviour 36): an agent's proposal, kept and
 * not yet confirmed or still a try of an agent's, shows it as the agent's words; a service the
 * user added or confirmed shows it as what the service is for. `by` is Vimma's own record of who
 * tried it, never the agent's name alone.
 * @param {ApiListRow} r
 */
const purposeLead = (r) =>
  r.state === "proposed" || r.by?.startsWith("agent ") ? "the agent says" : "for";

/** The requests a recording left out (recorded-apis behaviour 8), or "". @param {number} n */
const excludedText = (n) =>
  n ? `${n} request${n === 1 ? "" : "s"} not recorded (order or payment)` : "";
/** The writes a recording left out as telemetry (recorded-apis behaviour 66), or "". */
const telemetryText = (/** @type {number | undefined} */ n) =>
  n ? `${n} request${n === 1 ? "" : "s"} not recorded (telemetry)` : "";

/**
 * What a seen list is for (recorded-apis behaviours 14, 16 and 20, decision 71): the picker that
 * PICK_KEY opens from its row or its view (`here` in the view itself), or an agent's proposal.
 * The user's own step first, because it is the one a person can take now.
 * @param {{ here?: boolean }} [options]
 */
const seenUse = ({ here = false } = {}) =>
  `${PICK_KEY} picks the operations to keep${here ? " here" : ""}, or an agent proposes them`;

/**
 * The facts that decide which keys act on a row or in a view (decision 71).
 * @typedef {object} KeyFacts
 * @property {ApiRowState | "token"} state  `proposed` for a kept file with `proposed = true`
 * @property {string} name
 * @property {boolean} recorded  a recorded service, a seen list or a recorded try
 * @property {boolean} write
 * @property {boolean} tokenTry  a running try of `:api add` of a service that takes a token:
 *   the one try `:api token` takes (behaviour 45)
 * @property {boolean} unseen  operations added or gone since they were approved (behaviour 56)
 * @property {boolean} off  turned off (behaviour 58), which `:api refresh` refuses
 */

/**
 * The keys that act where the user is (recorded-apis decision 71), in the hint's order: on the
 * list's row (`row`, with Enter and `d`) or in the service's view. A key left out still says why
 * when pressed (apiRowKey), but the hint names only those that do something, since a hint of
 * twelve keys of which half refuse taught the user to read none of it.
 * @param {KeyFacts} f @param {boolean} row
 * @returns {string[]}  as formatKey writes them
 */
function keysOf(f, row) {
  const copy = isServiceName(f.name) ? ["y"] : [];
  const path = copy.length ? ["shift+y"] : [];
  /** @type {string[]} */
  let keys;
  if (f.state === "token") return row ? ["d"] : [];
  if (f.state === SEEN_STATE) keys = ["enter", PICK_KEY, "l", ...copy, "d"];
  else if (f.state === "error") keys = ["enter", "l", "o", ...copy, ...path, "d"];
  else if (f.state === "tried" || f.state === "tried, ended") {
    keys = ["enter", ...(f.tokenTry && !f.recorded ? ["t"] : []), "l", ...copy];
  } else {
    // A recorded service takes no token and is refreshed by a new recording (behaviours 24 and
    // 29); `c` confirms a proposal, or records the operations a refresh added as seen.
    // `w` cannot turn writes on before `c` confirms a proposal (agent-apis behaviour 43), and
    // an off service is not refreshed (behaviour 58).
    const confirms = f.state === "proposed" || (!f.recorded && f.unseen);
    keys = [
      "enter",
      ...(f.recorded ? [PICK_KEY] : ["t"]),
      ...(f.state !== "proposed" || f.write ? ["w"] : []),
      ...(confirms ? ["c"] : []),
      ...(f.recorded || f.off ? [] : ["r"]),
      "l",
      "o",
      ...copy,
      ...path,
      "d",
    ];
  }
  return row ? keys : keys.filter((k) => k !== "enter" && k !== "d");
}

/**
 * A key as the hint names it (decision 71): `w` by what it does now, `d` by what it does to a
 * seen list or a token, which is to forget it, and to a file, which is to move it aside.
 * @param {string} key @param {KeyFacts} f
 */
function keyWords(key, f) {
  switch (key) {
    case "enter":
      return "Enter view";
    case PICK_KEY:
      return `${PICK_KEY} pick operations`;
    case "w":
      return `w turn writes ${f.write ? "off" : "on"}`;
    case "d":
      return f.state === SEEN_STATE || f.state === "token" ? "d forget" : "d remove";
    case "shift+y":
      return "Y path";
    default:
      return `${key} ${KEY_WORDS[key] ?? ""}`;
  }
}

/** @type {Record<string, string>} */
const KEY_WORDS = {
  t: "token",
  c: "confirm",
  r: "refresh",
  l: "log",
  o: "file",
  y: "name",
};

/**
 * Whether a row or view is a running try of `:api add`, whose token `:api token` takes: an
 * agent's try or an ended one takes none (ApiHost.tryTokenTarget).
 * @param {string} state @param {string | undefined} by  the row's `by`
 */
const addTry = (state, by) => state === "tried" && !!by && !by.startsWith("agent ");

/** The list's own keys, after a row's. */
const LIST_NAV = "j/k move · / search · Esc close";

/** The view's own keys, after its service's. */
const VIEW_NAV = "j/k scroll · Esc or q back to the list";

/**
 * The hint of the list while no row is selected (an empty list): its own keys.
 */
export const API_LIST_HINT = LIST_NAV;

/**
 * The hint line for `f` (decision 71): the keys that act, then the list's or the view's own.
 * @param {KeyFacts} f @param {boolean} row
 */
function hintOf(f, row) {
  return [...keysOf(f, row).map((k) => keyWords(k, f)), row ? LIST_NAV : VIEW_NAV].join(" · ");
}

/**
 * The start of the row id of a token without a service (behaviour 64): with a `/`, which no file
 * name of the folder has, since a login's name, unlike a service's, may end in `.toml`.
 */
export const TOKEN_ID = "token:/";

/**
 * A file name from the folder as Vimma's interface shows it: controls, format and bidi characters
 * and line breaks escaped as `\uXXXX`, because a name a sync brought could otherwise reorder or
 * hide the words of the notice that warns about it.
 * @param {string} name
 */
export function shownName(name) {
  return name.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * A moment as the list and the view show it: the local time, with its date before it when it was
 * not `today`.
 * @param {number} ms @param {string} today  the local date (localDay)
 */
function when(ms, today) {
  const day = localDay(new Date(ms));
  return day === today ? clockTime(ms) : `${day} ${clockTime(ms)}`;
}

/** @param {string} path */
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/**
 * A refused token's words on a row (behaviour 63): when, and the command that enters it again.
 * @param {string} name  @param {number} at  @param {string} today
 */
const refusedText = (name, at, today) =>
  `token refused ${when(at, today || localDay(new Date(at)))} (:api token ${name})`;

/**
 * The list's rows, sorted by name.
 * @param {readonly ApiListRow[]} rows
 * @param {string} [today]  the local date (localDay), for a token's expiry date
 * @returns {ApiItem[]}
 */
export function apiItems(rows, today = "") {
  return [...rows]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((r) => {
      const file = shownName(r.description ? `${r.file}, ${baseName(r.description)}` : r.file);
      const after = r.paused ? [pausedText(r.paused)] : [];
      // Behaviour 65: beside a pause, after base, where a row cut at the window's width still
      // shows it.
      if (r.unreachable) after.push(`description unreachable since ${when(r.unreachable, today)}`);
      // Behaviours 34 and 36: the purpose as an escaped string, as the question showed it, in a
      // first-strong isolate (U+2068 to U+2069), so that right-to-left letters in it do not
      // reorder the row's other fields.
      if (typeof r.purpose === "string") {
        after.push(`${purposeLead(r)} \u2068${JSON.stringify(r.purpose)}\u2069`);
      }
      /** @type {string[]} */
      let parts;
      const rec = r.recorded;
      if (r.state === SEEN_STATE && rec) {
        // recorded-apis behaviour 14: shapes in memory, not a file. Decision 71: the next step
        // first, so that a row cut at the dialog's width still shows it.
        parts = [
          seenUse(),
          r.operations ?? "",
          shownName(rec.site),
          `recorded ${rec.day}`,
          ...[excludedText(rec.excluded), telemetryText(rec.telemetry)].filter(Boolean),
        ];
      } else if (r.state === "error") parts = [shownName(r.error ?? "error"), file];
      else if (r.state === "tried" || r.state === "tried, ended") {
        // Behaviour 34: who tried it, that it reads only, and the command that keeps it, which
        // after the try ended still works until Vimma quits (behaviour 32).
        // Behaviour 45: a try after `:api add` may hold a token in memory until it ends.
        const token =
          r.auth === "token" || r.auth === "basic"
            ? r.token
              ? r.refused
                ? refusedText(r.name, r.refused, today)
                : `token held until the try ends (:api keep ${r.name} stores it)`
              : `token not set (:api token ${r.name})`
            : "no token";
        parts = [
          r.base ?? "",
          ...after,
          `by ${shownName(r.by ?? "an agent")}`,
          `reads only, ${token}`,
          r.operations ?? "not indexed yet",
          ...(r.error ? [r.error] : []),
          r.state === "tried"
            ? `:api keep ${r.name} keeps it, :api drop ${r.name} ends it`
            : `:api keep ${r.name} keeps it until Vimma quits`,
        ];
      } else {
        const token =
          r.auth === "token" || r.auth === "basic"
            ? r.token
              ? r.refused
                ? refusedText(r.name, r.refused, today)
                : tokenSetText(r.name, r.expires ?? null, today)
              : `token not set (:api token ${r.name})`
            : "no token";
        // Behaviour 55, decision 48: a widening is tried in memory until `:api keep` writes it.
        const w = r.widened;
        const widened = !w
          ? []
          : w.ended
            ? [
                `widening by ${shownName(w.by)} ended (:api keep ${r.name} writes it until ` +
                  "Vimma quits)",
              ]
            : [
                `widened by ${shownName(w.by)}${w.operations ? ` to ${w.operations}` : ""} ` +
                  `(:api keep ${r.name} writes it)`,
              ];
        parts = [
          // recorded-apis behaviour 21: a recorded service's site and the day it was recorded
          // take base's place, and it has no token: its calls carry a container's cookies.
          rec ? `${shownName(rec.site)} (recorded ${rec.day})` : (r.base ?? ""),
          // recorded-apis behaviours 29 and 31: beside the site, where the remedy is the same,
          // a new recording.
          ...(rec?.stale ? [staleText(rec.stale)] : []),
          ...(rec?.age ? [shownName(rec.age)] : []),
          // Behaviour 58: next to base, where an eye looking for why an agent cannot reach the
          // service starts, with the command that undoes it.
          ...(r.off ? [`off (:api set ${r.name} on)`] : []),
          // Behaviour 55: near base too, so that a long row cut at the window's edge still shows it.
          ...widened,
          ...after,
          ...(rec ? [] : [token]),
          r.write ? "write on" : "write off",
          r.operations ?? "not indexed yet",
          // Behaviour 56: beside the count it changed, until `:api confirm` records them as seen.
          ...(r.unseen
            ? [`${r.unseen} new operation${r.unseen === 1 ? "" : "s"} since you approved`]
            : []),
          ...(r.error ? [r.error] : []),
          file,
        ];
      }
      /** @type {KeyFacts} */
      const facts = {
        state: r.state,
        name: r.name,
        recorded: !!rec,
        write: r.write,
        tokenTry: addTry(r.state, r.by) && (r.auth === "token" || r.auth === "basic"),
        unseen: !!(r.confirmable ?? r.unseen),
        off: !!r.off,
      };
      return {
        kind: /** @type {const} */ ("api"),
        apiId:
          r.state === "tried" || r.state === "tried, ended"
            ? `${TRIED_ID}${r.name}`
            : r.state === SEEN_STATE
              ? `${SEEN_ID}${r.name}`
              : r.fileName,
        display: shownName(r.name),
        state: r.state,
        detail: parts.join(" · "),
        active: false,
        hint: hintOf(facts, true),
        // Decision 71: PICK_KEY on the row opens the picker its view opens.
        ...(keysOf(facts, true).includes(PICK_KEY) ? { pick: /** @type {const} */ (true) } : {}),
      };
    });
}

/**
 * How many services are kept, tried and off, how many files have an error and how many services
 * are paused (behaviour 67, decision 58): about:vimma's "APIs" section and `:bug`'s report, which
 * name no service. Kept, tried and off are apart, so that they add up to the services in use; an
 * ended try is in force for no agent and is not counted.
 * @param {readonly ApiListRow[]} rows
 * @returns {{ kept: number, tried: number, off: number, errors: number, paused: number }}
 */
export function apiCounts(rows) {
  const kept = rows.filter((r) => r.state === "kept" || r.state === "proposed");
  return {
    kept: kept.filter((r) => !r.off).length,
    tried: rows.filter((r) => r.state === "tried").length,
    off: kept.filter((r) => r.off).length,
    errors: rows.filter((r) => r.state === "error").length,
    paused: rows.filter((r) => r.paused && r.state !== "tried, ended").length,
  };
}

/**
 * The counts as one line, the same on the page and in the report.
 * @param {ReturnType<typeof apiCounts>} c
 */
export const apiCountsText = (c) =>
  `${c.kept} kept, ${c.tried} tried, ${c.off} off, ` +
  `${c.errors} ${c.errors === 1 ? "file" : "files"} with an error, ${c.paused} paused`;

/**
 * A row as a key of behaviour 61 needs it, from the host's folder and tries.
 * @typedef {object} ApiKeyRow
 * @property {string} fileName  "" for a try
 * @property {string} name      the file's name without `.toml`, or the try's name
 * @property {ApiRowState} state
 * @property {boolean} write
 * @property {string | null} path  the file's absolute path, null for a try and a seen list
 * @property {string} file      the path as the list shows it, `~/…` under the home folder
 */

/**
 * What a key of behaviour 61 does on a row (decision 53): the `:api` command it runs (`closes`
 * when the token field or the question line takes the keys, so the list closes first), the
 * service whose rows `:mcp log` shows, the file to open, the text to copy, or why it does not
 * apply, said before anything closes. Null for any other key.
 * @param {string} key  as formatKey writes it
 * @param {ApiKeyRow} row
 * @returns {{ command: string, closes?: true } | { log: string } | { open: string }
 *   | { copy: string, said: string } | { refuse: string } | null}
 */
export function apiRowKey(key, row) {
  if (!API_VIEW_KEYS.includes(key)) return null;
  const { name } = row;
  const shown = shownName(name);
  const tried = row.state === "tried" || row.state === "tried, ended";
  if (key === "l") return { log: name };
  // A file name a sync brought may hold controls or bidi characters, whose paste could run or
  // reorder a command line: the name and the path are copied only for a service's name.
  if ((key === "y" || key === "shift+y") && !isServiceName(name)) {
    return {
      refuse: `${shown}: its file name is not a service name, so it is not copied; :api lists it`,
    };
  }
  if (key === "y") return { copy: name, said: `copied the name ${shown}` };
  // recorded-apis behaviour 14: a seen list is shapes in memory, with no file, token or write.
  if (row.state === SEEN_STATE) {
    return {
      refuse: `${shown}: a seen list has no file; ${seenUse()}, and :api remove ${shown} forgets the list`,
    };
  }
  if (key === "o" || key === "shift+y") {
    if (row.path === null) {
      return { refuse: `${shown}: a tried service has no file (:api keep ${shown} writes one)` };
    }
    return key === "o"
      ? { open: row.path }
      : { copy: row.path, said: `copied the path ${shownName(row.file)}` };
  }
  // t, w, c and r act on a service in force: a file with an error is none (decision 27).
  if (row.state === "error") {
    return {
      refuse: `${shown}: ${APIS_DIR}/${shownName(row.fileName)} has an error (Enter shows it); nothing was done`,
    };
  }
  if (key === "t") return { command: `token ${name}`, closes: true };
  if (key === "w") return { command: `set ${name} write ${row.write ? "off" : "on"}` };
  if (key === "c") {
    // As `:api confirm` refuses, but before the list closes for a question that would not come.
    if (tried) {
      return {
        refuse: `${shown}: a tried service has no file; keep it with :api keep ${shown}, then :api confirm ${shown}`,
      };
    }
    // Behaviour 56: on a kept service the command records the operations in force as seen, or
    // says there is nothing to confirm; neither asks, so the list stays open.
    if (row.state !== "proposed") return { command: `confirm ${name}` };
    return { command: `confirm ${name}`, closes: true };
  }
  // r: a try holds the index it was tried with in memory (behaviour 31), and has no file to
  // refresh it for.
  if (tried) {
    return {
      refuse: `${shown}: a try keeps the description it was tried with; keep it with :api keep ${shown}, then r refreshes it`,
    };
  }
  return { command: `refresh ${name}` };
}

/**
 * The y/N question of `:api remove` and of `d` (decision 59): the files moved aside, how to bring
 * them back, and, for a service with a stored token, that it is forgotten.
 * @param {string} name  the file's name without `.toml`
 * @param {readonly string[]} files  the file, then its own description when there is one
 * @param {boolean} token  a token is stored for it
 */
export function removeQuestion(name, files, token) {
  if (!isServiceName(name))
    return `remove apis/${shownName(files[0] ?? "")}? it is moved aside y/N`;
  const listed = files.map((f) => `apis/${f}`).join(" and ");
  const back =
    files.length > 1
      ? `are moved aside (:api restore ${name} brings them back)`
      : `is moved aside (:api restore ${name} brings it back)`;
  const forgotten = token
    ? "; its token is forgotten and must be entered again after a restore"
    : "";
  return `remove API ${name}? ${listed} ${back}${forgotten} y/N`;
}

/**
 * What `:api rename <from> <to>` refuses before anything moves (behaviour 75), or the two files
 * it moves. The host checks a token stored under `to` itself, since that needs the login store.
 * @param {string} from @param {string} to  as parseApiCommand took them
 * @param {{ rows: readonly { fileName: string, service: unknown, errors: readonly unknown[] }[],
 *   folderNames: readonly string[], tries: readonly string[] }} folder  the folder's rows and
 *   every name in it at the last read, and every try's name, running or ended
 * @returns {{ fromFile: string, toFile: string } | { error: string }}
 */
export function checkRename(from, to, { rows, folderNames, tries }) {
  const fromFile = serviceFileName(from);
  const toFile = serviceFileName(to);
  const row = rows.find((r) => r.fileName === fromFile);
  if (!row && tries.includes(from)) {
    return {
      error: `${from}: a tried service has no file to rename; keep it with :api keep ${from} first`,
    };
  }
  if (!row) {
    const names = rows.map((r) => shownName(serviceStem(r.fileName) ?? r.fileName));
    return {
      error: `no service ${from} in ${APIS_DIR}/: ${names.length ? names.join(", ") : "none is added"}`,
    };
  }
  if (!row.service || row.errors.length) {
    return {
      error: `${from}: ${APIS_DIR}/${fromFile} has an error (:api lists it); nothing was renamed`,
    };
  }
  if (!isServiceName(to)) {
    return {
      error: `${shownName(to)}: a service's name is 1 to 32 characters of a-z, 0-9 and -, starting with a letter`,
    };
  }
  if (to === from) return { error: `${from}: that is its name now; nothing was renamed` };
  // Any file of that name, one with an error or past the 32nd included: the move never replaces.
  if (folderNames.includes(toFile)) {
    return { error: `${to}: ${APIS_DIR}/${toFile} exists; nothing was renamed` };
  }
  // An ended try keeps its name: `:api keep` may still write that file until Vimma quits.
  if (tries.includes(to))
    return { error: `${to}: a tried service has that name; nothing was renamed` };
  if (serviceFiles([...folderNames]).over.length) {
    return {
      error: `${APIS_DIR}/ holds more than ${MAX_SERVICES} service files, and a new name can move one past the 32nd; nothing was renamed`,
    };
  }
  return { fromFile, toFile };
}

/**
 * `:api add`'s question (behaviour 33, decisions 29 and 48): the name, `base` and the
 * description's address whole, so the user checks where requests will go before any is sent,
 * every operation counted, and the three answers, `t` naming how long the try lasts.
 * How the description signs in is said in place of "no token" (behaviour 46), and the operations
 * its servers place elsewhere than base are counted after the rest (behaviour 54).
 * @param {{ name: string, spec: string, base: string }} p  as checkProposal accepted them
 * @param {number} operations
 * @param {string} [signIn]  signInOf's text
 * @param {number} [outside]
 */
export function addQuestion(p, operations, signIn = "no token", outside = 0) {
  const count =
    `${operations} operation${operations === 1 ? "" : "s"}` +
    (outside ? `, ${outsideText(outside)}` : "");
  return (
    `add API "${p.name}": requests go to ${p.base} · description ${p.spec} · ${count} · ` +
    `reads only, ${signIn}? t try until Vimma quits · k keep · n no`
  );
}

/**
 * `:api confirm`'s y/N question (behaviour 43, decision 38): `base` and `spec` whole, because the
 * confirmation is the look at the origin an agent chose, the purpose as an escaped string, the
 * operation count when the index is cached, and the one line `y` removes.
 * A recorded service's (recorded-apis behaviour 21, gap G11, decision 71) names its site in place
 * of `base` and `spec`, the purpose first, and its operations by method and path (routeTexts),
 * reads then changes, as its proposal's question does (behaviour 17); an id `routes` does not
 * hold is named by its id.
 * @param {{ name: string, base: string, spec: string, purpose: string | null,
 *   operations: string | null, recorded?: { site: string, reads: readonly string[],
 *   writes: readonly string[], routes?: readonly (readonly string[])[] } }} s
 */
export function confirmQuestion(s) {
  // Only a service an agent proposed is confirmed, so its purpose is the agent's words.
  const purpose = s.purpose === null ? "" : `the agent says ${JSON.stringify(s.purpose)} · `;
  if (s.recorded) {
    const { site, reads, writes } = s.recorded;
    const shown = routeTexts([...reads, ...writes], s.recorded.routes ?? []);
    const of = (/** @type {readonly string[]} */ ids) =>
      ids.map((id) => shownName(shown.get(id) ?? id)).join(", ");
    // The purpose is the agent's words: a quote look-alike in it is escaped, as the proposal's
    // question escapes it, so that it cannot seem to end the quotes before Vimma's facts.
    const forWhat =
      s.purpose === null ? "" : ` for ${shownName(quoteLikes(JSON.stringify(s.purpose)))}`;
    // The count first, where a line cut at the bar's width still shows it.
    const listed = [
      s.operations ?? "not indexed yet",
      ...(reads.length ? [`${counted(reads.length, "read")} (${of(reads)})`] : []),
      ...(writes.length ? [`${changesWord(writes.length)} (${of(writes)})`] : []),
    ].join(" · ");
    return (
      `confirm API ${s.name} on ${shownName(site)}${forWhat}? ${listed} · y removes ` +
      `proposed = true from ${APIS_DIR}/${serviceFileName(s.name)} y/N`
    );
  }
  return (
    `confirm API ${s.name}? requests go to ${s.base} · description ${s.spec} · ${purpose}` +
    `${s.operations ?? "not indexed yet"} · y removes proposed = true from ` +
    `${APIS_DIR}/${serviceFileName(s.name)} y/N`
  );
}

/**
 * `:api set <name> only +<entry>` or `-<entry>`'s notice (behaviour 57): the entry, escaped as
 * every name is, and the operations in force before and after, counted from the cached index;
 * null when no index is cached, since a command that edits a line downloads nothing.
 * @param {string} name @param {boolean} add @param {string} entry
 * @param {{ before: number, after: number } | null} counts
 */
export function onlyNotice(name, add, entry, counts) {
  const what = `${name}: only ${add ? "+" : "-"}${shownName(entry)}`;
  if (!counts) return `${what} (operations are counted once its description is downloaded)`;
  const { before, after } = counts;
  return `${what}, ${before} → ${after} operation${after === 1 ? "" : "s"}`;
}

/**
 * The ids of behaviour 56 as one list: each escaped, since the description's publisher chose
 * them, the first SEEN_IDS named and the rest counted.
 * @param {readonly string[]} list
 */
function seenIds(list) {
  const more = list.length > SEEN_IDS ? ` and ${list.length - SEEN_IDS} more` : "";
  return `${list.slice(0, SEEN_IDS).map(shownName).join(", ")}${more}`;
}

/**
 * `:api confirm <name>`'s notice on a kept service (behaviour 56): the operations it approved by
 * id, the gone by count, and the operations in force, so that one a revalidation brought after
 * the user looked, and that the command read, is named where the user reads the outcome; `later`
 * counts those that came after the command read the index, which stay counted.
 * @param {string} name
 * @param {{ added: readonly string[], gone: readonly string[], inForce: number, later: number }} c
 */
export function confirmSeenNotice(name, { added, gone, inForce, later }) {
  const parts = [
    ...(added.length ? [`${added.length} new (${seenIds(added)})`] : []),
    ...(gone.length ? [`${gone.length} gone`] : []),
  ];
  const newer = later ? `; ${later} newer since (:api lists ${later === 1 ? "it" : "them"})` : "";
  return (
    `${name}: confirmed ${parts.join(" and ")}; ` +
    `${inForce} operation${inForce === 1 ? "" : "s"} in force${newer}`
  );
}

/**
 * `:api set <name> base`'s y/N question (behaviour 57, decision 50): both addresses whole,
 * because the address is what a look-alike host would change, and, when the origin moves for a
 * service with a token, that the token stays bound to the old origin (decision 6).
 * @param {{ name: string, from: string, to: string, token: string | null }} b  `token`: the
 *   origin the stored token stays bound to, when the new address leaves it behind
 */
export function baseQuestion(b) {
  const token = b.token
    ? `the token stays bound to ${b.token}: ${b.name} has no token until :api token ${b.name} · `
    : "";
  return (
    `change the base of API ${b.name}? ${b.from} → ${b.to} · ${token}` +
    `y writes base in ${APIS_DIR}/${serviceFileName(b.name)} y/N`
  );
}

/**
 * A token's state in the service's view (behaviours 60 and 76): `none` for a service without
 * `auth = "token"`, `missing`, `held` for a try's token in memory, `unknown` for one stored
 * before Vimma kept its dates, the dates of one entered since, or null when the file's `base` or
 * `auth` could not be read. Never the token.
 * @typedef {"none" | "missing" | "held" | "unknown" | { entered: string, expires: string | null }
 *   | null} ViewToken
 */

/**
 * What the view of one service shows (behaviour 60), as ApiHost gathers it. For a file with an
 * error, a value left `undefined` could not be read (ServicePartial).
 * @typedef {object} ApiViewData
 * @property {string} name
 * @property {"kept" | "error" | "tried" | "tried, ended" | "recorded, not kept"} state
 * @property {boolean} proposed
 * @property {boolean} [off]  the user turned it off (behaviour 58)
 * @property {string} [by]  a try's: `agent <name>` or `you (:api add)`, from Vimma's own record
 * @property {string | undefined} base
 * @property {string | undefined} spec
 * @property {import("../config/apis-file.mjs").ApiAuth | undefined} auth
 * @property {string | null | undefined} tokenHeader  null: `Authorization: Bearer`
 * @property {string | null | undefined} [tokenQuery]  the query parameter the token goes in
 *   (behaviour 53); left out is none, and `undefined` given is a value that was not read
 * @property {ViewToken} token
 * @property {number | null} [refused]  when a 401 last refused its token, while the mark holds
 *   (behaviour 63)
 * @property {string | null | undefined} purpose
 * @property {readonly string[] | undefined} only
 * @property {{ kept: number, total: number, truncated: boolean, outside?: number } | null}
 *   operations  when its
 *   index is cached or held
 * @property {boolean | undefined} write
 * @property {boolean | undefined} [writeAllowance]  whether a write's question may offer the
 *   standing allowance (behaviours 40 and 50)
 * @property {ServicePause | null} pause  the service's back-off (behaviour 48)
 * @property {readonly { agent: string, until: number, rule: string }[]} loops  each agent the
 *   loop breaker holds off it (behaviour 49)
 * @property {LastCall | null} lastCall
 * @property {string} file  its path, `~/…` under the home folder; "" for a try
 * @property {string | null} description  its own `<name>.json` beside it
 * @property {string | null} error  the file's first error with its line, or a download's failure
 * @property {{ since: number, reason: string } | null} [unreachable]  a refresh that failed
 *   while an index stays in force: since when, and why (behaviour 65)
 * @property {RecordedView} [recorded]  a recorded service's or a seen list's
 * @property {{ added: readonly string[], gone: readonly string[] } | null} [seen]  the
 *   operations under `only` added and gone since the user last approved, by id, for a service
 *   with a record of them (behaviour 56)
 */

/**
 * A recorded service's or a seen list's part of its view (docs/specs/recorded-apis.md behaviours
 * 14, 18 and 42): its site, the day it was recorded, the requests left out, whose sign-in
 * conversations' calls use (`signIn`, the file's `shared_sign_in`: null without the line, and for
 * a seen list), and every seen operation, `approved` false for one outside a kept `only`.
 * A kept one's stale operations (`stale`, behaviour 29) and an old description's age warning
 * (`age`, behaviour 31) are problems of the view.
 * @typedef {{ site: string, day: string, excluded: number, telemetry?: number,
 *   notCovered?: NotCovered | null, signIn: boolean | null,
 *   stale?: number, age?: string | null,
 *   operations: readonly { id: string, method: string, host: string, path: string,
 *   graphql?: { name: string | null } | null,
 *   read: boolean, seen: number, approved: boolean, accept?: string,
 *   contentType?: string }[],
 *   values?: readonly { name: string, value: string, used: boolean, search?: boolean,
 *   ops?: readonly string[] }[],
 *   more?: number }}
 *   RecordedView  `values`: the kept values (behaviours 58 and 59), the seen list's or the
 *   file's, `used` false for one no operation's shape takes, `search` true for a `[defaults]`
 *   line of a search's words, which a call never sends (decision 51); `more`: those past the caps;
 *   `notCovered`: what the recording did not cover (behaviour 69)
 */

/** One line of the view: a word that says what it is, and its value. */
/** @typedef {{ label: string, text: string, problem?: true }} ViewLine */

/** The operations added or gone that the view names by id (behaviour 56); the rest are counted. */
const SEEN_IDS = 20;

/** The width the entries of `only` are cut at, as a proposal's question cuts them (behaviour 36). */
const ONLY_COLUMNS = 80;

/** @param {number} n  `1,281` */
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * `only`'s entries on one line, cut at ONLY_COLUMNS code points.
 * @param {readonly string[]} only
 */
function onlyEntries(only) {
  const chars = [...shownName(only.join(", "))];
  return chars.length > ONLY_COLUMNS
    ? `${chars.slice(0, ONLY_COLUMNS - 1).join("")}…`
    : chars.join("");
}

/**
 * The view of one service (behaviour 60, decision 53): one line each for what a row has no room
 * for. `base` and `spec` are whole, because an address cut short is where a look-alike host
 * hides; the token is never shown, only whether one is there and its dates; every name a file,
 * a sync or an agent chose is escaped as the list escapes it.
 * @param {ApiViewData} v
 * @param {string} today  the local date (localDay): a token's expiry, a last call's day
 * @returns {{ title: string, lines: ViewLine[], hint: string, pick?: true, kept?: true }}
 *   `hint`: the keys that act in this view (recorded-apis decision 71); `pick`: a seen list's or
 *   a kept recorded service's, from which PICK_KEY opens the picker (recorded-apis behaviour 20,
 *   decision 63); `kept`: the kept service's
 */
export function serviceView(v, today) {
  const name = shownName(v.name);
  const tried = v.state === "tried" || v.state === "tried, ended";
  const notRead = "not read";
  /** @param {string | undefined} value */
  const read = (value) => (value === undefined ? notRead : shownName(value));
  /** @type {ViewLine[]} */
  const lines = [];
  /** @param {string} label @param {string} text */
  const line = (label, text) => lines.push({ label, text });

  /** @param {string} label @param {string} text */
  const problem = (label, text) => lines.push({ label, text, problem: true });

  const rec = v.recorded;
  /** @type {KeyFacts} */
  const facts = {
    state: v.state === "kept" && v.proposed ? "proposed" : v.state,
    name: v.name,
    recorded: !!rec,
    write: !!v.write,
    tokenTry: addTry(v.state, v.by) && (v.auth === "token" || v.auth === "basic"),
    unseen: !!(v.seen?.added.length || v.seen?.gone.length),
    off: !!v.off,
  };
  const state =
    v.state === "error"
      ? "error, not in force"
      : [v.state, ...(v.proposed ? ["proposed"] : []), ...(v.off ? ["off"] : [])].join(", ");
  line("state", v.by ? `${state} · by ${shownName(v.by)}` : state);
  if (rec) {
    recordedHead(rec, line);
    // recorded-apis behaviours 29 and 31: each with the remedy, a new recording.
    const again = `record it again with :api record ${name}`;
    if (rec.stale) problem("stale", `${staleText(rec.stale)}: ${again}`);
    if (rec.age) problem("age", shownName(rec.age));
    if (v.state === SEEN_STATE) {
      recordedOperations(rec, line);
      recordedValues(rec, line);
      line("file", `none: ${seenUse({ here: true })} (:api remove ${name} forgets the list)`);
      return { title: `API ${name}`, lines, pick: true, hint: hintOf(facts, false) };
    }
    // recorded-apis behaviours 24 and 42: a conversation's calls use its own sign-in unless
    // the file lets every conversation use the agent workspace's.
    line(
      "sign-in",
      rec.signIn === true
        ? "the agent workspace's, for every conversation"
        : "each conversation's own; an MCP agent's calls use the agent workspace's",
    );
  } else {
    line("base", read(v.base));
    line("spec", read(v.spec));
  }
  if (v.unreachable) {
    lines.push({
      label: "description",
      text: `unreachable since ${when(v.unreachable.since, today)} (${shownName(v.unreachable.reason)})`,
      problem: true,
    });
  }

  // Where the token goes (decision 7): the header's name, or the Authorization header's form.
  let auth = notRead;
  if (v.auth === "none") auth = "none";
  else if (v.auth === "basic") auth = "user name and password, sent as Authorization: Basic";
  else if (v.auth === "token") {
    auth =
      v.tokenHeader === undefined || ("tokenQuery" in v && v.tokenQuery === undefined)
        ? "token, header not read"
        : typeof v.tokenQuery === "string" && v.tokenHeader === null
          ? `token, sent in the query parameter ${shownName(v.tokenQuery)}`
          : v.tokenHeader === null
            ? "token, sent as Authorization: Bearer"
            : `token, sent in the header ${shownName(v.tokenHeader)}`;
  }
  if (!rec) line("auth", auth);

  let token = notRead;
  // Behaviour 63: a refusal comes first, with the dates still shown, since the date entered is
  // what the user compares with the service's own, and the command once at the end.
  const refused = v.refused && v.token && v.token !== "none" && v.token !== "missing";
  const command = ` (:api token ${name})`;
  if (v.token === "none") token = "none";
  else if (v.token === "missing") token = `not set${command}`;
  else if (v.token === "held") {
    token = refused
      ? "held until the try ends"
      : `held until the try ends (:api keep ${name} stores it)`;
  } else if (v.token === "unknown") token = refused ? "date not known" : "set, date not known";
  else if (v.token) {
    const { entered, expires } = v.token;
    const expired = !!expires && expiryStage(expires, today).stage === "expired";
    token = `entered ${entered}`;
    if (expires) token += expired ? `, expired ${expires}` : `, expires ${expires}`;
    if (expired && !refused) token += command;
  }
  if (rec) {
    // A recorded service has no token: its calls carry a container's cookies (behaviour 24).
  } else if (refused) {
    const at = /** @type {number} */ (v.refused);
    lines.push({
      label: "token",
      text: `refused ${when(at, today)}, ${token}${command}`,
      problem: true,
    });
  } else line("token", token);

  // Behaviour 36's form, as a proposal's question showed the purpose and the operations.
  line(
    "purpose",
    v.purpose === undefined
      ? notRead
      : v.purpose === null
        ? "none"
        : `${v.proposed || v.by?.startsWith("agent ") ? "the agent says " : ""}` +
          shownName(JSON.stringify(v.purpose)),
  );
  const ops = v.operations;
  const cut = ops?.truncated ? ", the description had more" : "";
  let only = notRead;
  if (v.only && v.only.length) {
    // recorded-apis decision 71: a recorded service's by method and path, as its operation lines
    // and its questions name them; the ids stay on the operation lines, which agents read.
    const entries = rec
      ? (() => {
          const site = rec.site;
          const shown = routeTexts(
            v.only,
            rec.operations.map((op) => [op.id, ...routeOf(op, site)]),
          );
          return v.only.map((id) => shown.get(id) ?? id);
        })()
      : v.only;
    only = ops
      ? `${grouped(ops.kept)} of ${grouped(ops.total)} operation${ops.total === 1 ? "" : "s"} ` +
        `(${onlyEntries(entries)})${cut}`
      : `${onlyEntries(entries)} (not indexed yet)`;
  } else if (v.only) {
    only = `none: every operation (${ops ? `${grouped(ops.total)}${cut}` : "not indexed yet"})`;
  }
  // Behaviour 54: the operations its servers place elsewhere than base.
  if (ops?.outside) only += `, ${outsideText(ops.outside)}`;
  line("only", only);
  // recorded-apis behaviour 18: the full seen list stays in the service's view.
  if (rec) {
    recordedOperations(rec, line);
    recordedValues(rec, line);
  }
  // Behaviour 56: by id, which an agent's find shows too, the first SEEN_IDS only, so that a
  // description that adds hundreds does not make one line of thousands of characters.
  const ids = (/** @type {readonly string[]} */ list) =>
    `${list.length} since you approved: ${seenIds(list)}`;
  if (v.seen?.added.length) line("added", `${ids(v.seen.added)} (:api confirm ${name})`);
  if (v.seen?.gone.length) line("gone", ids(v.seen.gone));
  line(
    "write",
    tried ? "off: a try reads only" : v.write === undefined ? notRead : v.write ? "on" : "off",
  );
  // agent-apis behaviours 40, 50 and 60: whether `m` on a write's question is offered.
  line(
    "write_allowance",
    tried
      ? "off: a try reads only"
      : v.writeAllowance === undefined
        ? notRead
        : v.writeAllowance
          ? `on: m on a write's question allows ${rec ? 50 : 10} more of its operation under a grant`
          : "off",
  );

  // Behaviour 66: the service's pause for every agent, then each agent's own.
  if (v.pause) line("paused", `until ${clockTime(v.pause.until)} (${shownName(v.pause.cause)})`);
  // A fixed word: an agent's name is its own choice, and must not pass for one of the view's.
  for (const loop of v.loops) {
    const agent = shownName(loop.agent || "an agent");
    line("loop", `${agent} paused until ${clockTime(loop.until)}: ${loop.rule}`);
  }

  const call = v.lastCall;
  if (call) {
    // The agent's name last, after `by`, so that a name with spaces cannot pass for the status.
    const agent = shownName(call.agent || "an agent");
    line(
      "last call",
      `${when(call.at, today)} ${shownName(call.method)} ${shownName(call.status)}, by ${agent}`,
    );
  } else line("last call", "none since Vimma started");

  line(
    "file",
    tried
      ? `none: a try has no file (:api keep ${name} writes one)`
      : shownName(v.description ? `${v.file}, ${baseName(v.description)}` : v.file),
  );
  if (v.error) lines.push({ label: "error", text: shownName(v.error), problem: true });
  // Decision 61: a kept recorded service's operations are picked again from its view.
  const hint = hintOf(facts, false);
  if (rec && v.state === "kept") {
    return { title: `API ${name}`, lines, pick: true, kept: true, hint };
  }
  return { title: `API ${name}`, lines, hint };
}

/**
 * The site and the recording's day and counts at the head of a recorded view (recorded-apis
 * behaviours 8 and 14), and what the recording did not cover (behaviour 69).
 * @param {RecordedView} rec @param {(label: string, text: string) => void} line
 */
function recordedHead(rec, line) {
  const n = rec.operations.length;
  line("site", shownName(rec.site));
  line(
    "recorded",
    [
      rec.day,
      `${grouped(n)} operation${n === 1 ? "" : "s"} seen`,
      excludedText(rec.excluded),
      telemetryText(rec.telemetry),
    ]
      .filter(Boolean)
      .join(" · "),
  );
  // Behaviour 69: the hosts in it are held to a host name's characters; escaped all the same.
  const uncovered = notCoveredText(rec.notCovered);
  if (uncovered) line("not covered", shownName(uncovered));
}

/**
 * One line for each seen operation (recorded-apis behaviour 14): its method and path (routeOf),
 * which a person can check against the address bar, read or write, and how often it was seen;
 * one outside a kept `only` says it is not kept, and one with a kept `Accept` or `Content-Type`
 * names it (behaviour 56); last its id, which agents name it by. Each escaped: a page's requests
 * made them.
 * @param {RecordedView} rec @param {(label: string, text: string) => void} line
 */
function recordedOperations(rec, line) {
  for (const op of rec.operations) {
    const [method, where, name] = routeOf(op, rec.site);
    line(
      "operation",
      shownName(
        `${method} ${where}${name ? ` ${name}` : ""} · ${op.read ? "read" : "write"} · ` +
          `seen ${op.seen} time${op.seen === 1 ? "" : "s"}${op.approved ? "" : " · not kept"}` +
          // Behaviour 56: the media type a call of it sends, which came from the site's traffic.
          `${typeof op.accept === "string" ? ` · sends Accept ${op.accept}` : ""}` +
          `${typeof op.contentType === "string" ? ` · sends Content-Type ${op.contentType}` : ""}` +
          ` · id ${op.id}`,
      ),
    );
  }
}

/**
 * A kept value's name or value as the view and the picker show it (M90): as it is when made of
 * an id's characters, else in quotes with its quotes and backslashes escaped and every control,
 * format and bidi character as `\uXXXX`.
 * @param {string} s
 */
const valueText = (s) =>
  /^[\w./:[\]$-]+$/.test(s) ? s : `"${shownName(s.replace(/["\\]/g, "\\$&"))}"`;

/**
 * One line for each kept value (recorded-apis behaviours 58 and 59): its name and value, which
 * the site's traffic or the user's file gave, escaped as an id is (M90: in quotes when it holds
 * more than the characters of an id), and marked when no operation's shape takes it or when a
 * call never sends it (decision 51); then the count of values the caps left out.
 * @param {RecordedView} rec @param {(label: string, text: string) => void} line
 */
function recordedValues(rec, line) {
  const plain = valueText;
  // Decision 71: the operations a value goes with by method and path, as the lines above name them.
  const routes = routeTexts(
    rec.operations.map((op) => op.id),
    rec.operations.map((op) => [op.id, ...routeOf(op, rec.site)]),
  );
  for (const { name, value, used, search, ops } of rec.values ?? []) {
    // Decision 51: a line of a search's words is the file's, and is never sent. Decision 61: a
    // seen list's value kept per operation names the operations a keep writes it for.
    const mark = search
      ? " · never sent: a search's words are the agent's"
      : ops?.length
        ? ` · with ${ops.map((id) => shownName(routes.get(id) ?? id)).join(", ")}`
        : used
          ? ""
          : " · no operation takes it";
    line("value", `${plain(name)} ${plain(value)}${mark}`);
  }
  if (rec.more)
    line("values", `${grouped(rec.more)} more value${rec.more === 1 ? "" : "s"} not kept`);
}

/**
 * The key of a seen list's view that opens the picker of its operations (recorded-apis
 * behaviour 20): not one of API_VIEW_KEYS, which act on a service, and not `j` or `k`, which
 * scroll the view.
 */
export const PICK_KEY = "p";

/**
 * One seen operation in the picker (recorded-apis behaviour 20).
 * @typedef {object} PickRow
 * @property {string} id
 * @property {boolean} read  a read without a label (behaviour 12, as the index reads it)
 * @property {string | null} relabel  why `r` cannot label it a read, or null when it can
 * @property {boolean} search  Vimma reads it as a search sent by `POST` (pickState's `isSearch`),
 *   so `r` labels it at once; any other write takes a second `r` (decision 65)
 * @property {string | null} unpickable  why it cannot be kept (Vimma cannot send it, or it is
 *   off the site's own hosts), or null
 * @property {string} method  the method shown after a label (`no question (your choice) · POST`)
 * @property {string} route  its method and path as a person reads it (routeTexts, escaped): the
 *   row's text and the name its notices use (decision 71)
 * @property {string} detail  its method, host and path template, its field names, and its id
 */

/**
 * The picker of a seen list: its rows in the description's order, the selected row, the marked
 * ids and those of them labelled reads (`reads`, a subset of `marked`), both in the
 * description's order. `description` is the seen list it was opened on, by reference, so that
 * the keep can refuse a list a new recording replaced meanwhile.
 * @typedef {{ name: string, site: string, description: RecordedDescription,
 *   rows: readonly PickRow[], selected: number, marked: readonly string[],
 *   reads: readonly string[], values?: readonly string[],
 *   scoped?: readonly [string, string, string[]][],
 *   carried?: readonly [string, string[]][],
 *   kept?: { only: readonly string[], readOps: readonly string[] },
 *   confirm?: string }} PickState  `confirm`: the id whose label waits for a second `r`
 *   (decision 65), dropped by any other key; `values`: the
 *   kept values its keep writes, each as `name value`, shown in the purpose prompt (behaviour
 *   60); `scoped`: the values kept per operation, name and value as shown, with their
 *   operations (decision 61); `kept`: a kept recorded service's picker (decision 63), with the
 *   marks and labels it opened with, its file's
 */

/**
 * What one key does in the picker: a new state (the same object when nothing changed), with a
 * notice when the key was refused; `keep`, the marked ids and labels, for the purpose prompt;
 * `back` to the seen list's view; null for a key it does not take. No key changes an id.
 * @typedef {{ state: PickState, say?: string } | { keep: { name: string, only: string[],
 *   readOps: string[] } } | { back: true } | null} PickResult
 */

/**
 * The field names the selected row shows (behaviour 20): query parameters, then a JSON body's
 * top-level fields or a GraphQL operation's type, name and variables, each list sorted.
 * @param {RecordedOperation} op
 */
function pickDetail(op) {
  const sorted = (/** @type {Iterable<string>} */ names) => [...names].sort().join(", ");
  const parts = [`${op.method} ${op.host}${op.path}`];
  if (op.query.length) parts.push(`query ${sorted(op.query)}`);
  if (op.kind === "graphql" && op.graphql) {
    const { type, name } = op.graphql;
    parts.push(`GraphQL ${type}${name ? ` ${name}` : ""}`);
    const vars = Object.keys(op.graphql.variables);
    if (vars.length) parts.push(`variables ${sorted(vars)}`);
  } else if (op.body?.type === "json") {
    const fields = Object.keys(op.body.fields);
    if (fields.length) parts.push(`body ${op.body.list ? "a list of " : ""}${sorted(fields)}`);
  } else if (op.body?.type === "other") parts.push(`body ${op.body.contentType}`);
  if (typeof op.accept === "string") parts.push(`sends Accept ${op.accept}`);
  if (typeof op.contentType === "string") parts.push(`sends Content-Type ${op.contentType}`);
  // Decision 71: the id last, which agents name the operation by and the row no longer shows.
  parts.push(`id ${op.id}`);
  // A page's requests made every part of it (the spec's "A page can plant only shapes").
  return shownName(parts.join(" · "));
}

/**
 * The picker of the seen list `name` (recorded-apis behaviour 20), nothing marked; or of the
 * kept recorded service `name` (decision 63), its `only` marked and its `read_ops` labelled, an id
 * the description does not hold left out, since it selects nothing.
 * @param {string} name @param {RecordedDescription} description
 * @param {{ headers: readonly (readonly [string, string])[],
 *   defaults: readonly (readonly [string, string | number | boolean])[],
 *   scoped?: readonly (readonly [string, string | number | boolean, readonly string[]])[],
 *   carried?: readonly (readonly [string, readonly string[]])[] } | null} [values]  the seen
 *   list's kept values, which its keep writes (behaviour 60); none for a kept service
 * @param {{ only: readonly string[], readOps: readonly string[] } | null} [kept]  the kept
 *   service's `only` and `read_ops`
 * @param {(op: RecordedOperation) => boolean} [isSearch]  whether Vimma reads `op` as a search
 *   sent by `POST` (recorded-propose.mjs isPostSearch, passed in because that module's imports
 *   reach back to this one); by default none is, so every label takes a second `r`
 * @returns {PickState}
 */
export function pickState(name, description, values = null, kept = null, isSearch = () => false) {
  // Decision 61: the values kept per operation are listed by the marks, as keptFor writes them.
  const scoped = values?.scoped ?? [];
  const routes = routeTexts(
    description.operations.map((op) => op.id),
    description.operations.map((op) => [op.id, ...routeOf(op, description.site)]),
  );
  const rows = description.operations.map((op) => {
    const relabel = relabelRefusal(op);
    /** @type {string | null} */
    let unpickable = null;
    if (!op.callable) unpickable = "Vimma did not record enough of it to send it";
    else if (!isOwnHost(description.site, op.host) || !isOwnHost(description.site, op.from)) {
      unpickable = `it is not on one of ${shownName(description.site)}'s own hosts`;
    }
    return {
      id: op.id,
      read: recordedRead(op),
      relabel,
      search: relabel === null && isSearch(op),
      unpickable,
      method: shownName(op.method),
      route: shownName(routes.get(op.id) ?? op.id),
      detail: pickDetail(op),
    };
  });
  // Shown as a question shows them: each name and value escaped, the defaults first.
  const cut = (/** @type {string} */ s) => valueText(s.length > 48 ? `${s.slice(0, 47)}…` : s);
  const shownValues = [
    ...(values?.defaults ?? []).map(([k, v]) => `${cut(k)} ${cut(String(v))}`),
    ...(values?.headers ?? []).map(([k, v]) => `${cut(k)} ${cut(v)}`),
  ];
  const state = {
    name,
    site: description.site,
    description,
    rows,
    selected: 0,
    marked: /** @type {string[]} */ ([]),
    reads: /** @type {string[]} */ ([]),
    ...(shownValues.length ? { values: shownValues } : {}),
    ...(scoped.length
      ? {
          scoped: scoped.map(([k, v, ids]) => {
            return /** @type {[string, string, string[]]} */ ([cut(k), cut(String(v)), [...ids]]);
          }),
          carried: (values?.carried ?? []).map(([k, ids]) => {
            return /** @type {[string, string[]]} */ ([cut(k), [...ids]]);
          }),
        }
      : {}),
  };
  if (!kept) return state;
  const marked = inOrder(state, new Set(kept.only));
  const reads = inOrder(state, new Set(kept.readOps.filter((id) => marked.includes(id))));
  return { ...state, marked, reads, kept: { only: marked, readOps: reads } };
}

/**
 * Every value the picker's keep writes, each as `name value`: the seen list's, and those kept per
 * operation that the marked operations agree on (decision 61).
 * @param {PickState} state
 */
function pickValues(state) {
  const scoped = state.scoped ?? [];
  if (!scoped.length) return state.values ?? [];
  const chosen = keptFor(
    { headers: [], defaults: [], scoped, carried: state.carried ?? [], more: 0 },
    state.marked,
  );
  return [...(state.values ?? []), ...chosen.defaults.map(([k, v]) => `${k} ${v}`)];
}

/**
 * `ids` in the rows' order (the description's).
 * @param {PickState} state @param {ReadonlySet<string>} ids
 */
const inOrder = (state, ids) => state.rows.filter((r) => ids.has(r.id)).map((r) => r.id);

/**
 * The keys a held key does not repeat in the picker (decision 65): `r`, so that the second `r`
 * that labels a write Vimma does not read as a search is a press of its own, and Enter, so that
 * one keep is asked for at a time.
 */
const NO_REPEAT = ["r", "enter"];

/**
 * One key in the picker (recorded-apis behaviour 20, decisions 20 and 65): the moves, `space` to
 * mark or unmark the selected row, `r` to label a seen write a read or take the label off
 * (labelling marks the row, unmarking takes its label off), Enter to keep the marked ones, Esc
 * or `q` back to the view. `j` and `k` move, as in the list and the view, with the arrows and
 * the chords every picker takes. `r` on a write that Vimma does not read as a search labels it
 * only at a second `r` in a row, after a notice of what the label risks.
 * @param {PickState} state @param {string} key  as formatKey writes it
 * @param {{ repeat?: boolean }} [options]  `repeat`: the key is held, not pressed afresh
 * @returns {PickResult}
 */
export function pickKey(state, key, { repeat = false } = {}) {
  if (repeat && NO_REPEAT.includes(key)) return { state };
  // A second `r` confirms only when it follows the first at once (decision 65).
  if (state.confirm !== undefined && key !== "r") {
    const rest = { ...state };
    delete rest.confirm;
    // A key the picker does not take still drops it, so that the state comes back.
    return pickKey(rest, key) ?? { state: rest };
  }
  const last = state.rows.length - 1;
  /** @param {number} at */
  const select = (at) => {
    const selected = Math.max(0, Math.min(last, at));
    return { state: selected === state.selected ? state : { ...state, selected } };
  };
  const row = state.rows[state.selected];
  const shown = row ? row.route : "";
  switch (key) {
    case "j":
    case "down":
    case "ctrl+j":
    case "ctrl+n":
      return select(state.selected + 1);
    case "k":
    case "up":
    case "ctrl+k":
    case "ctrl+p":
      return select(state.selected - 1);
    case "esc":
    case "q":
      return { back: true };
    case "space": {
      if (!row) return { state };
      if (row.unpickable)
        return { state, say: `${shown}: ${row.unpickable}, so it cannot be kept` };
      const marked = new Set(state.marked);
      const reads = new Set(state.reads);
      if (marked.delete(row.id)) reads.delete(row.id);
      else marked.add(row.id);
      return { state: { ...state, marked: inOrder(state, marked), reads: inOrder(state, reads) } };
    }
    case "r": {
      if (!row) return { state };
      if (row.unpickable)
        return { state, say: `${shown}: ${row.unpickable}, so it cannot be kept` };
      if (row.relabel) return { state, say: `${shown}: ${row.relabel}` };
      const { confirm, ...rest } = state;
      const marked = new Set(state.marked);
      const reads = new Set(state.reads);
      if (reads.delete(row.id)) {
        return {
          state: { ...rest, reads: inOrder(state, reads) },
          say: `${shown} asks before each call again`,
        };
      }
      // Decision 64: the label takes every question away, so a write that does not read as a
      // search (a basket, an order) is labelled only at a second `r`, after saying so.
      if (!row.search && confirm !== row.id) {
        return {
          state: { ...rest, confirm: row.id },
          say:
            `${shown} does not look like a search: if it changes something, such as a basket, ` +
            "it would change it without a question. r again to label it anyway",
        };
      }
      reads.add(row.id);
      marked.add(row.id);
      return {
        state: { ...rest, marked: inOrder(state, marked), reads: inOrder(state, reads) },
        say:
          `${shown} will run without a question: only for a request that reads, such as a ` +
          "search. r again undoes it",
      };
    }
    case "enter": {
      if (state.kept && !state.marked.length) {
        return {
          state,
          say: `a kept service keeps at least one operation (:api remove ${shownName(state.name)} removes it)`,
        };
      }
      if (
        state.kept &&
        state.marked.join("\n") === state.kept.only.join("\n") &&
        state.reads.join("\n") === state.kept.readOps.join("\n")
      ) {
        return {
          state,
          say: "nothing changed: space marks or unmarks an operation, r lets a search run without a question",
        };
      }
      if (!state.marked.length) {
        return {
          state,
          say: "mark the operations to keep with space first (r marks a search and lets it run without a question)",
        };
      }
      if (state.marked.length > MAX_ONLY_IDS) {
        return {
          state,
          say: `a service keeps at most ${MAX_ONLY_IDS} operations: ${state.marked.length} are marked`,
        };
      }
      return { keep: { name: state.name, only: [...state.marked], readOps: [...state.reads] } };
    }
  }
  return null;
}

/** @param {number} n @param {string} noun */
const counted = (n, noun) => `${grouped(n)} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The label of Enter's purpose prompt (recorded-apis behaviour 20): the service and what the keep
 * holds, a write the user labelled counted as a read, as the keep's notice counts it. The values
 * the keep writes go on the line above it (pickKeptValues), so that this line keeps its room for
 * the purpose however many there are; it counts them, so that the count shows however far that
 * line scrolls.
 * @param {PickState} state
 */
export function pickKeepLabel(state) {
  const marked = new Set(state.marked);
  const reads = new Set(state.reads);
  const kept = state.rows.filter((r) => marked.has(r.id));
  const nReads = kept.filter((r) => r.read || reads.has(r.id)).length;
  const nWrites = kept.length - nReads;
  const what = [
    ...(nReads ? [counted(nReads, "read")] : []),
    // Decision 71: in the words of a proposal's question (behaviour 17).
    ...(nWrites ? [changesWord(nWrites)] : []),
  ].join(", ");
  const values = pickValues(state).length;
  const above = values ? ` · sends ${counted(values, "fixed value")}` : "";
  return `keep ${shownName(state.name)} (${what}${above}) for: `;
}

/**
 * The line above Enter's purpose prompt (recorded-apis behaviour 60): every value the keep writes,
 * each escaped as a question shows it, or "" when the seen list kept none. Every one, where a
 * question lists six and counts the rest, because no question follows the picker's keep and
 * `:mcp request` shows a proposal's whole, not a picker's.
 * @param {PickState} state
 */
export function pickKeptValues(state) {
  const values = pickValues(state);
  return values.length ? `always sends ${values.join(", ")}, as the site did` : "";
}

/**
 * The purpose an empty answer to the purpose prompt keeps (recorded-apis decision 65): the site
 * and the day it was recorded, or the service's name in place of a site too long for a purpose.
 * @param {PickState} state
 */
export function pickDefaultPurpose(state) {
  const day = state.description.recorded;
  const site = `${state.site}, recorded ${day}`;
  return isPurpose(site) ? site : `${state.name}, recorded ${day}`;
}

/**
 * What the picker draws (recorded-apis behaviour 20): its title with the count marked, and one
 * line a row: whether it is marked, its method and path (decision 71), whether it reads or
 * writes (`no question (your choice)` for one `r` labelled), and for the selected row its method,
 * host and path template, field names and id.
 * @param {PickState} state
 * @returns {{ title: string, rows: { id: string, marked: boolean, selected: boolean,
 *   problem: boolean, text: string, kind: string, detail: string | null }[] }}
 */
export function pickLines(state) {
  const marked = new Set(state.marked);
  const reads = new Set(state.reads);
  return {
    title:
      `Pick from ${shownName(state.name)} on ${shownName(state.site)} · ` +
      `${grouped(state.marked.length)} of ${grouped(state.rows.length)} ` +
      `${state.kept ? "kept" : "marked"}`,
    rows: state.rows.map((r, i) => ({
      id: r.id,
      marked: marked.has(r.id),
      selected: i === state.selected,
      problem: !!r.unpickable,
      text: r.route,
      kind: r.unpickable
        ? r.unpickable.startsWith("Vimma")
          ? "cannot be sent"
          : "off the site"
        : reads.has(r.id)
          ? `no question (your choice) · ${r.method}`
          : r.read
            ? "read"
            : "write",
      detail: i === state.selected ? r.detail : null,
    })),
  };
}

/**
 * A stored token that no service uses (behaviour 64), as the record beside it says, never the
 * token.
 * @typedef {object} UnusedToken
 * @property {string} name
 * @property {string | null} origin   the origin it is bound to; null for a token stored before
 *   Vimma kept its record, whose origin is only inside the encrypted value
 * @property {string | null} entered  the local date it was entered
 * @property {string | null} now      the origin its service's `base` names now, when a service of
 *   that name is in force; null when no file has its name
 */

/**
 * The stored tokens that no service uses (behaviour 64, decision 55), by name: a token whose name
 * has no service file and no try, and one bound to another origin than its service's `base` now
 * names. Read from the record of each token's origin and date and from the logins' names, so that
 * nothing is decrypted. A token without a record is listed only when no file has its name, since
 * its origin cannot be read without decrypting it.
 * @param {{ records: ReadonlyMap<string, { origin: string, entered: string }>,
 *   logins: { has(name: string): boolean, keys(): Iterable<string> } | null,
 *   services: ReadonlyMap<string, string>,
 *   files: ReadonlySet<string>, tries: ReadonlySet<string> }} stored
 *   `logins`: the name of each stored login, null while login storage is locked;
 *   `services`: the origin of each token service in force, by name; `files`: the name of every
 *   service file, one with an error included; `tries`: every try's name, running or ended
 * @returns {{ unused: UnusedToken[], gone: string[] }}  `gone`: records whose login is gone
 */
export function unusedTokens({ records, logins, services, files, tries }) {
  /** @type {UnusedToken[]} */
  const unused = [];
  /** @type {string[]} */
  const gone = [];
  const names = new Set([...records.keys(), ...(logins?.keys() ?? [])]);
  for (const name of [...names].sort()) {
    const record = records.get(name) ?? null;
    if (logins && !logins.has(name)) {
      gone.push(name);
      continue;
    }
    if (tries.has(name)) continue;
    if (files.has(name)) {
      // A file of that name with a token service in force: listed only when the record says the
      // token is bound elsewhere. A file with an error, or one without `auth = "token"`, is the
      // user's to fix, and its token may be the right one.
      const now = services.get(name);
      if (now !== undefined && record && record.origin !== now) {
        unused.push({ name, origin: record.origin, entered: record.entered, now });
      }
      continue;
    }
    unused.push({
      name,
      origin: record?.origin ?? null,
      entered: record?.entered ?? null,
      now: null,
    });
  }
  return { unused, gone };
}

/**
 * The rows of the section "Tokens without a service" (behaviour 64), after the services': the
 * name, the origin the token is bound to, the date it was entered and why no service uses it.
 * @param {readonly UnusedToken[]} tokens
 * @returns {ApiItem[]}
 */
export function tokenItems(tokens) {
  return tokens.map((t) => {
    const bound =
      t.origin === null
        ? ["origin not known (stored before Vimma kept its date)"]
        : [`bound to ${shownName(t.origin)}`, `entered ${t.entered ?? "date not known"}`];
    const why = t.now === null ? "no service file" : `its base is on ${shownName(t.now)} now`;
    return {
      kind: /** @type {const} */ ("api"),
      apiId: `${TOKEN_ID}${t.name}`,
      display: shownName(t.name),
      state: /** @type {const} */ ("token"),
      detail: [...bound, why, "d forgets it"].join(" · "),
      hint: hintOf(
        {
          state: "token",
          name: t.name,
          recorded: false,
          write: false,
          tokenTry: false,
          unseen: false,
          off: false,
        },
        true,
      ),
      active: false,
      section: /** @type {const} */ ("tokens"),
    };
  });
}

/**
 * The y/N question of `d` on a token without a service (behaviour 64): its name, its origin and
 * date, and that it cannot be brought back, as a removed file can.
 * @param {UnusedToken} t
 */
export function forgetTokenQuestion(t) {
  const bound =
    t.origin === null
      ? "origin not known"
      : `bound to ${shownName(t.origin)}, entered ${t.entered ?? "date not known"}`;
  return `forget the token stored under ${shownName(t.name)} (${bound})? a forgotten token cannot be restored y/N`;
}
