/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md behaviours 34, 60, 61, 63, 64, 68 and 69,
 * decisions 53, 55 and 60): the service files of the folder `apis/` and the services tried in
 * memory as picker rows, one line each, then the stored tokens that no service uses, the view of
 * one service that `Enter` opens, what the row keys do, and the questions `d` and `:api remove`
 * ask. Pure: services/ApiHost.sys.mts reads the folder, the tokens' record and holds the tries.
 */
import {
  APIS_DIR,
  MAX_SERVICES,
  isPurpose,
  isServiceName,
  serviceFileName,
  serviceFiles,
  serviceStem,
} from "../config/apis-file.ts";
import { expiryStage, localDay, outsideText, tokenSetText } from "./api-services.ts";
import { clockTime, pausedText } from "./api-rate.ts";
import { staleText } from "./recorded-drift.ts";
import {
  MAX_ONLY_IDS,
  changesWord,
  isOwnHost,
  routeOf,
  routeTexts,
} from "./recorded-description.ts";
import { recordedRead, relabelRefusal } from "./recorded-index.ts";
import { keptFor } from "./recorded-constants.ts";
import { notCoveredText } from "./recorded-uncovered.ts";
import { quoteLikes } from "../text/strings.ts";

import type { ApiAuth } from "../config/apis-file.ts";
import type { AskMode } from "../agent/agent.ts";
import type { LastCall, ServicePause } from "./api-rate.ts";
import type { RecordedDescription, RecordedOperation } from "./recorded-description.ts";
import type { NotCovered } from "./recorded-uncovered.ts";

/** One service file, or one tried service (behaviour 34), as ApiHost lists it. */
export type ApiListRow = {
  /** "" for a tried service, which has no file */
  fileName: string;
  /** the file's name without `.toml` */
  name: string;
  /** its path, `~/…` under the home folder */
  file: string;
  /** its own `<name>.json` beside it, when its spec names it; a recorded service's
   * `<name>.recorded.json` */
  description: string | null;
  state: ApiRowState;
  /** a tried service's agent, or `:api add` */
  by?: string;
  /** a file's error with its line, or a download's failure */
  error: string | null;
  base: string | null;
  auth: string | null;
  /** a token is stored for it */
  token: boolean;
  /** the expiry date typed with it (behaviour 76) */
  expires?: string | null;
  /** when a 401 last refused its token, while the mark holds (behaviour 63) */
  refused?: number | null;
  write: boolean;
  /** the count when its index is cached */
  operations: string | null;
  /** the back-off in force (behaviours 48 and 66) */
  paused?: ServicePause | null;
  /** what it was set up for (behaviours 34 and 36) */
  purpose?: string | null;
  /** a kept service an agent widened (behaviour 55): who, whether that widening ended, and the
   * operations it holds */
  widened?: { by: string; ended: boolean; operations: string } | null;
  /** the user turned it off (behaviour 58) */
  off?: boolean;
  /** when a refresh of its description first failed, the last good index staying in force,
   * until one succeeds (behaviour 65) */
  unreachable?: number | null;
  /** the operations a refresh added under `only` since the user last approved (behaviour 56) */
  unseen?: number;
  /** operations were added or are gone under `only` since the user last approved, which
   * `:api confirm` marks as seen (recorded-apis decision 71) */
  confirmable?: boolean;
  /** a recorded service's or a seen list's site, the day its recording stopped and the requests
   * it left out (docs/specs/recorded-apis.md behaviours 8 and 14); a kept one's stale operations
   * (behaviour 29) and the age warning of a description 30 days old or more (behaviour 31) */
  recorded?: {
    site: string;
    day: string;
    excluded: number;
    telemetry?: number;
    stale?: number;
    age?: string | null;
  } | null;
};
/**
 * A row's state: `recorded, not kept` is a stopped recording's seen list, in memory only
 * (docs/specs/recorded-apis.md behaviour 14).
 */
export type ApiRowState =
  "kept" | "proposed" | "error" | "tried" | "tried, ended" | "recorded, not kept";

/** A row of the list. */
export type ApiItem = {
  kind: "api";
  /** the file's name: `d` acts on the file, so a file whose name is not a valid service name
   * can still be removed; `tried:<name>` for a tried service; `token:<name>` for a token without
   * a service */
  apiId: string;
  /** the service's name */
  display: string;
  state: ApiListRow["state"] | "token";
  detail: string;
  /** never */
  active: boolean;
  /** the section of the tokens without a service (behaviour 64); the services' rows have none */
  section?: "tokens";
  /** the hint line while the row is selected: only the keys that act on it
   * (docs/specs/recorded-apis.md decision 71) */
  hint: string;
  /** PICK_KEY on the row opens the picker of its operations: a seen list's or a kept recorded
   * service's (decision 71) */
  pick?: true;
};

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
 */
const purposeLead = (r: ApiListRow) =>
  r.state === "proposed" || r.by?.startsWith("agent ") ? "the agent says" : "for";

/** The requests a recording left out (recorded-apis behaviour 8), or "". */
const excludedText = (n: number) =>
  n ? `${n} request${n === 1 ? "" : "s"} not recorded (order or payment)` : "";
/** The writes a recording left out as telemetry (recorded-apis behaviour 66), or "". */
const telemetryText = (n: number | undefined) =>
  n ? `${n} request${n === 1 ? "" : "s"} not recorded (telemetry)` : "";

/**
 * What a seen list is for (recorded-apis behaviours 14, 16 and 20, decision 71): the picker that
 * PICK_KEY opens from its row or its view (`here` in the view itself), or an agent's proposal.
 * The user's own step first, because it is the one a person can take now.
 */
const seenUse = ({ here = false }: { here?: boolean } = {}) =>
  `${PICK_KEY} picks the operations to keep${here ? " here" : ""}, or an agent proposes them`;

/** The facts that decide which keys act on a row or in a view (decision 71). */
export type KeyFacts = {
  /** `proposed` for a kept file with `proposed = true` */
  state: ApiRowState | "token";
  name: string;
  /** a recorded service, a seen list or a recorded try */
  recorded: boolean;
  write: boolean;
  /** a running try of `:api add` of a service that takes a token: the one try `:api token`
   * takes (behaviour 45) */
  tokenTry: boolean;
  /** operations added or gone since they were approved (behaviour 56) */
  unseen: boolean;
  /** turned off (behaviour 58), which `:api refresh` refuses */
  off: boolean;
};

/**
 * The keys that act where the user is (recorded-apis decision 71), in the hint's order: on the
 * list's row (`row`, with Enter and `d`) or in the service's view. A key left out still says why
 * when pressed (apiRowKey), but the hint names only those that do something, since a hint of
 * twelve keys of which half refuse taught the user to read none of it.
 * @returns  as formatKey writes them
 */
function keysOf(f: KeyFacts, row: boolean): string[] {
  const copy = isServiceName(f.name) ? ["y"] : [];
  const path = copy.length ? ["shift+y"] : [];
  let keys: string[];
  // A token has no view, so its row's `d` is its only key.
  if (f.state === "token") keys = ["d"];
  else if (f.state === SEEN_STATE) keys = ["enter", PICK_KEY, "l", ...copy, "d"];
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
 */
function keyWords(key: string, f: KeyFacts) {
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
      // keysOf's other keys are all in KEY_WORDS.
      return `${key} ${KEY_WORDS[key]!}`;
  }
}

const KEY_WORDS: Record<string, string> = {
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
 * @param by  the row's `by`
 */
const addTry = (state: string, by: string | undefined) =>
  state === "tried" && !!by && !by.startsWith("agent ");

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
 */
function hintOf(f: KeyFacts, row: boolean) {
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
 */
export function shownName(name: string) {
  return name.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/**
 * A moment as the list and the view show it: the local time, with its date before it when it was
 * not `today`.
 * @param today  the local date (localDay)
 */
function when(ms: number, today: string) {
  const day = localDay(new Date(ms));
  return day === today ? clockTime(ms) : `${day} ${clockTime(ms)}`;
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * A refused token's words on a row (behaviour 63): when, and the command that enters it again.
 */
const refusedText = (name: string, at: number, today: string) =>
  `token refused ${when(at, today || localDay(new Date(at)))} (:api token ${name})`;

/**
 * The list's rows, sorted by name.
 * @param today  the local date (localDay), for a token's expiry date
 */
export function apiItems(rows: readonly ApiListRow[], today = ""): ApiItem[] {
  return [...rows]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((r): ApiItem => {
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
      let parts: string[];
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
      const facts: KeyFacts = {
        state: r.state,
        name: r.name,
        recorded: !!rec,
        write: r.write,
        tokenTry: addTry(r.state, r.by) && (r.auth === "token" || r.auth === "basic"),
        unseen: !!(r.confirmable ?? r.unseen),
        off: !!r.off,
      };
      // Stryker disable next-line BooleanLiteral: a view's keys are a row's without Enter and d
      const picks = keysOf(facts, true).includes(PICK_KEY);
      return {
        kind: "api",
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
        ...(picks ? { pick: true } : {}),
      };
    });
}

/**
 * How many services are kept, tried and off, how many files have an error and how many services
 * are paused (behaviour 67, decision 58): about:vimma's "APIs" section and `:bug`'s report, which
 * name no service. Kept, tried and off are apart, so that they add up to the services in use; an
 * ended try is in force for no agent and is not counted.
 */
export function apiCounts(rows: readonly ApiListRow[]): {
  kept: number;
  tried: number;
  off: number;
  errors: number;
  paused: number;
} {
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
 */
export const apiCountsText = (c: ReturnType<typeof apiCounts>) =>
  `${c.kept} kept, ${c.tried} tried, ${c.off} off, ` +
  `${c.errors} ${c.errors === 1 ? "file" : "files"} with an error, ${c.paused} paused`;

/** A row as a key of behaviour 61 needs it, from the host's folder and tries. */
export type ApiKeyRow = {
  /** "" for a try */
  fileName: string;
  /** the file's name without `.toml`, or the try's name */
  name: string;
  state: ApiRowState;
  write: boolean;
  /** the file's absolute path, null for a try and a seen list */
  path: string | null;
  /** the path as the list shows it, `~/…` under the home folder */
  file: string;
};

/** What a key of behaviour 61 does on a row (apiRowKey). */
type RowKeyResult =
  | { command: string; closes?: true }
  | { log: string }
  | { open: string }
  | { copy: string; said: string }
  | { refuse: string }
  | null;

/**
 * What a key of behaviour 61 does on a row (decision 53): the `:api` command it runs (`closes`
 * when the token field or the question line takes the keys, so the list closes first), the
 * service whose rows `:mcp log` shows, the file to open, the text to copy, or why it does not
 * apply, said before anything closes. Null for any other key.
 * @param key  as formatKey writes it
 */
export function apiRowKey(key: string, row: ApiKeyRow): RowKeyResult {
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
 * @param name  the file's name without `.toml`
 * @param files  the file, then its own description when there is one
 * @param token  a token is stored for it
 */
export function removeQuestion(name: string, files: readonly string[], token: boolean) {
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

/** The folder as checkRename reads it. */
type RenameFolder = {
  rows: readonly { fileName: string; service: unknown; errors: readonly unknown[] }[];
  folderNames: readonly string[];
  tries: readonly string[];
};

/**
 * What `:api rename <from> <to>` refuses before anything moves (behaviour 75), or the two files
 * it moves. The host checks a token stored under `to` itself, since that needs the login store.
 * @param to  as parseApiCommand took them, with `from`
 * @param folder  the folder's rows and every name in it at the last read, and every try's name,
 *   running or ended
 */
export function checkRename(
  from: string,
  to: string,
  { rows, folderNames, tries }: RenameFolder,
): { fromFile: string; toFile: string } | { error: string } {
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
 * @param p  as checkProposal accepted them
 * @param signIn  signInOf's text
 */
export function addQuestion(
  p: { name: string; spec: string; base: string },
  operations: number,
  signIn = "no token",
  outside = 0,
) {
  const count =
    `${operations} operation${operations === 1 ? "" : "s"}` +
    (outside ? `, ${outsideText(outside)}` : "");
  return (
    `add API "${p.name}": requests go to ${p.base} · description ${p.spec} · ${count} · ` +
    `reads only, ${signIn}? t try until Vimma quits · k keep · n no`
  );
}

/** What confirmQuestion names. */
type ConfirmFacts = {
  name: string;
  base: string;
  spec: string;
  purpose: string | null;
  operations: string | null;
  recorded?: {
    site: string;
    reads: readonly string[];
    writes: readonly string[];
    routes?: readonly (readonly string[])[];
  };
  /** `[mcp] ask`, whose `start` the list of a recorded service's changes words (changesWord) */
  mode?: AskMode;
};

/**
 * `:api confirm`'s y/N question (behaviour 43, decision 38): `base` and `spec` whole, because the
 * confirmation is the look at the origin an agent chose, the purpose as an escaped string, the
 * operation count when the index is cached, and the one line `y` removes.
 * A recorded service's (recorded-apis behaviour 21, gap G11, decision 71) names its site in place
 * of `base` and `spec`, the purpose first, and its operations by method and path (routeTexts),
 * reads then changes, as its proposal's question does (behaviour 17); an id `routes` does not
 * hold is named by its id.
 */
export function confirmQuestion(s: ConfirmFacts) {
  // Only a service an agent proposed is confirmed, so its purpose is the agent's words.
  const purpose = s.purpose === null ? "" : `the agent says ${JSON.stringify(s.purpose)} · `;
  if (s.recorded) {
    const { site, reads, writes } = s.recorded;
    const shown = routeTexts([...reads, ...writes], s.recorded.routes ?? []);
    const of = (ids: readonly string[]) =>
      ids.map((id) => shownName(shown.get(id) ?? id)).join(", ");
    // The purpose is the agent's words: a quote look-alike in it is escaped, as the proposal's
    // question escapes it, so that it cannot seem to end the quotes before Vimma's facts.
    const forWhat =
      s.purpose === null ? "" : ` for ${shownName(quoteLikes(JSON.stringify(s.purpose)))}`;
    // The count first, where a line cut at the bar's width still shows it.
    const listed = [
      s.operations ?? "not indexed yet",
      ...(reads.length ? [`${counted(reads.length, "read")} (${of(reads)})`] : []),
      ...(writes.length ? [`${changesWord(writes.length, s.mode)} (${of(writes)})`] : []),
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
 */
export function onlyNotice(
  name: string,
  add: boolean,
  entry: string,
  counts: { before: number; after: number } | null,
) {
  const what = `${name}: only ${add ? "+" : "-"}${shownName(entry)}`;
  if (!counts) return `${what} (operations are counted once its description is downloaded)`;
  const { before, after } = counts;
  return `${what}, ${before} → ${after} operation${after === 1 ? "" : "s"}`;
}

/**
 * The ids of behaviour 56 as one list: each escaped, since the description's publisher chose
 * them, the first SEEN_IDS named and the rest counted.
 */
function seenIds(list: readonly string[]) {
  const more = list.length > SEEN_IDS ? ` and ${list.length - SEEN_IDS} more` : "";
  return `${list.slice(0, SEEN_IDS).map(shownName).join(", ")}${more}`;
}

/** The operations confirmSeenNotice names and counts. */
type SeenCounts = {
  added: readonly string[];
  gone: readonly string[];
  inForce: number;
  later: number;
};

/**
 * `:api confirm <name>`'s notice on a kept service (behaviour 56): the operations it approved by
 * id, the gone by count, and the operations in force, so that one a revalidation brought after
 * the user looked, and that the command read, is named where the user reads the outcome; `later`
 * counts those that came after the command read the index, which stay counted.
 */
export function confirmSeenNotice(name: string, { added, gone, inForce, later }: SeenCounts) {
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
 * @param b  `token`: the origin the stored token stays bound to, when the new address leaves it
 *   behind
 */
export function baseQuestion(b: { name: string; from: string; to: string; token: string | null }) {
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
 */
export type ViewToken =
  "none" | "missing" | "held" | "unknown" | { entered: string; expires: string | null } | null;

/**
 * What the view of one service shows (behaviour 60), as ApiHost gathers it. For a file with an
 * error, a value left `undefined` could not be read (ServicePartial).
 */
export type ApiViewData = {
  name: string;
  state: "kept" | "error" | "tried" | "tried, ended" | "recorded, not kept";
  proposed: boolean;
  /** the user turned it off (behaviour 58) */
  off?: boolean;
  /** a try's: `agent <name>` or `you (:api add)`, from Vimma's own record */
  by?: string;
  base: string | undefined;
  spec: string | undefined;
  auth: ApiAuth | undefined;
  /** null: `Authorization: Bearer` */
  tokenHeader: string | null | undefined;
  /** the query parameter the token goes in (behaviour 53); left out is none, and `undefined`
   * given is a value that was not read */
  tokenQuery?: string | null | undefined;
  token: ViewToken;
  /** when a 401 last refused its token, while the mark holds (behaviour 63) */
  refused?: number | null;
  purpose: string | null | undefined;
  only: readonly string[] | undefined;
  /** when its index is cached or held */
  operations: { kept: number; total: number; truncated: boolean; outside?: number } | null;
  write: boolean | undefined;
  /** whether a write's question may offer the standing allowance (behaviours 40 and 50) */
  writeAllowance?: boolean | undefined;
  /** the service's back-off (behaviour 48) */
  pause: ServicePause | null;
  /** each agent the loop breaker holds off it (behaviour 49) */
  loops: readonly { agent: string; until: number; rule: string }[];
  lastCall: LastCall | null;
  /** its path, `~/…` under the home folder; "" for a try */
  file: string;
  /** its own `<name>.json` beside it */
  description: string | null;
  /** the file's first error with its line, or a download's failure */
  error: string | null;
  /** a refresh that failed while an index stays in force: since when, and why (behaviour 65) */
  unreachable?: { since: number; reason: string } | null;
  /** a recorded service's or a seen list's */
  recorded?: RecordedView;
  /** the operations under `only` added and gone since the user last approved, by id, for a
   * service with a record of them (behaviour 56) */
  seen?: { added: readonly string[]; gone: readonly string[] } | null;
};

/**
 * A recorded service's or a seen list's part of its view (docs/specs/recorded-apis.md behaviours
 * 14, 18 and 42): its site, the day it was recorded, the requests left out, whose sign-in
 * conversations' calls use (`signIn`, the file's `shared_sign_in`: null without the line, and for
 * a seen list), and every seen operation, `approved` false for one outside a kept `only`.
 * A kept one's stale operations (`stale`, behaviour 29) and an old description's age warning
 * (`age`, behaviour 31) are problems of the view.
 */
export type RecordedView = {
  site: string;
  day: string;
  excluded: number;
  telemetry?: number;
  /** what the recording did not cover (behaviour 69) */
  notCovered?: NotCovered | null;
  signIn: boolean | null;
  stale?: number;
  age?: string | null;
  operations: readonly {
    id: string;
    method: string;
    host: string;
    path: string;
    graphql?: { name: string | null } | null;
    read: boolean;
    seen: number;
    approved: boolean;
    accept?: string;
    contentType?: string;
  }[];
  /** the kept values (behaviours 58 and 59), the seen list's or the file's, `used` false for
   * one no operation's shape takes, `search` true for a `[defaults]` line of a search's words,
   * which a call never sends (decision 51) */
  values?: readonly {
    name: string;
    value: string;
    used: boolean;
    search?: boolean;
    ops?: readonly string[];
  }[];
  /** the values past the caps */
  more?: number;
};

/** One line of the view: a word that says what it is, and its value. */
export type ViewLine = { label: string; text: string; problem?: true };

/** The operations added or gone that the view names by id (behaviour 56); the rest are counted. */
const SEEN_IDS = 20;

/** The width the entries of `only` are cut at, as a proposal's question cuts them (behaviour 36). */
const ONLY_COLUMNS = 80;

/** `1,281` */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * `only`'s entries on one line, cut at ONLY_COLUMNS code points.
 */
function onlyEntries(only: readonly string[]) {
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
 * @param today  the local date (localDay): a token's expiry, a last call's day
 * @returns `hint`: the keys that act in this view (recorded-apis decision 71); `pick`: a seen
 *   list's or a kept recorded service's, from which PICK_KEY opens the picker (recorded-apis
 *   behaviour 20, decision 63); `kept`: the kept service's
 */
export function serviceView(
  v: ApiViewData,
  today: string,
): { title: string; lines: ViewLine[]; hint: string; pick?: true; kept?: true } {
  const name = shownName(v.name);
  const tried = v.state === "tried" || v.state === "tried, ended";
  const notRead = "not read";
  const read = (value: string | undefined) => (value === undefined ? notRead : shownName(value));
  const lines: ViewLine[] = [];
  const line = (label: string, text: string) => lines.push({ label, text });

  const problem = (label: string, text: string) => lines.push({ label, text, problem: true });

  const rec = v.recorded;
  const facts: KeyFacts = {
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
    const at = v.refused!;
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
  const ids = (list: readonly string[]) => `${list.length} since you approved: ${seenIds(list)}`;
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

/** Adds a line to the view. */
type ViewLineAdder = (label: string, text: string) => void;

/**
 * The site and the recording's day and counts at the head of a recorded view (recorded-apis
 * behaviours 8 and 14), and what the recording did not cover (behaviour 69).
 */
function recordedHead(rec: RecordedView, line: ViewLineAdder) {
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
 */
function recordedOperations(rec: RecordedView, line: ViewLineAdder) {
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
 */
const valueText = (s: string) =>
  /^[\w./:[\]$-]+$/.test(s) ? s : `"${shownName(s.replace(/["\\]/g, "\\$&"))}"`;

/**
 * One line for each kept value (recorded-apis behaviours 58 and 59): its name and value, which
 * the site's traffic or the user's file gave, escaped as an id is (M90: in quotes when it holds
 * more than the characters of an id), and marked when no operation's shape takes it or when a
 * call never sends it (decision 51); then the count of values the caps left out.
 */
function recordedValues(rec: RecordedView, line: ViewLineAdder) {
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

/** One seen operation in the picker (recorded-apis behaviour 20). */
export type PickRow = {
  id: string;
  /** a read without a label (behaviour 12, as the index reads it) */
  read: boolean;
  /** why `r` cannot label it a read, or null when it can */
  relabel: string | null;
  /** Vimma reads it as a search sent by `POST` (pickState's `isSearch`), so `r` labels it at
   * once; every other write takes a second `r` (decision 65) */
  search: boolean;
  /** why it cannot be kept (Vimma cannot send it, or it is off the site's own hosts), or null */
  unpickable: string | null;
  /** the method shown after a label (`no question (your choice) · POST`) */
  method: string;
  /** its method and path as a person reads it (routeTexts, escaped): the row's text and the
   * name its notices use (decision 71) */
  route: string;
  /** its method, host and path template, its field names, and its id */
  detail: string;
};

/**
 * The picker of a seen list: its rows in the description's order, the selected row, the marked
 * ids and those of them labelled reads (`reads`, a subset of `marked`), both in the
 * description's order. `description` is the seen list it was opened on, by reference, so that
 * the keep can refuse a list a new recording replaced meanwhile.
 */
export type PickState = {
  name: string;
  site: string;
  description: RecordedDescription;
  rows: readonly PickRow[];
  selected: number;
  marked: readonly string[];
  reads: readonly string[];
  /** the kept values its keep writes, each as `name value`, shown in the purpose prompt
   * (behaviour 60) */
  values?: readonly string[];
  /** the values kept per operation, name and value as shown, with their operations
   * (decision 61) */
  scoped?: readonly [string, string, string[]][];
  carried?: readonly [string, string[]][];
  /** a kept recorded service's picker (decision 63), with the marks and labels it opened with,
   * its file's */
  kept?: { only: readonly string[]; readOps: readonly string[] };
  /** the id whose label waits for a second `r` (decision 65), dropped by every other key */
  confirm?: string;
};

/**
 * What one key does in the picker: a new state (the same object when nothing changed), with a
 * notice when the key was refused; `keep`, the marked ids and labels, for the purpose prompt;
 * `back` to the seen list's view; null for a key it does not take. No key changes an id.
 */
export type PickResult =
  | { state: PickState; say?: string }
  | { keep: { name: string; only: string[]; readOps: string[] } }
  | { back: true }
  | null;

/**
 * The field names the selected row shows (behaviour 20): query parameters, then a JSON body's
 * top-level fields or a GraphQL operation's type, name and variables, each list sorted.
 */
function pickDetail(op: RecordedOperation) {
  const sorted = (names: Iterable<string>) => [...names].sort().join(", ");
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

/** A seen list's kept values, as pickState takes them. */
type PickValues = {
  headers: readonly (readonly [string, string])[];
  defaults: readonly (readonly [string, string | number | boolean])[];
  scoped?: readonly (readonly [string, string | number | boolean, readonly string[]])[];
  carried?: readonly (readonly [string, readonly string[]])[];
};

/** A kept service's `only` and `read_ops`, as pickState takes them. */
type PickKept = { only: readonly string[]; readOps: readonly string[] };

/**
 * The picker of the seen list `name` (recorded-apis behaviour 20), nothing marked; or of the
 * kept recorded service `name` (decision 63), its `only` marked and its `read_ops` labelled, an id
 * the description does not hold left out, since it selects nothing.
 * @param values  the seen list's kept values, which its keep writes (behaviour 60); none for a
 *   kept service
 * @param kept  the kept service's `only` and `read_ops`
 * @param isSearch  whether Vimma reads `op` as a search sent by `POST` (recorded-propose.ts
 *   isPostSearch, passed in because that module's imports reach back to this one); by default
 *   none is, so every label takes a second `r`
 */
export function pickState(
  name: string,
  description: RecordedDescription,
  values: PickValues | null = null,
  kept: PickKept | null = null,
  isSearch: (op: RecordedOperation) => boolean = () => false,
): PickState {
  // Decision 61: the values kept per operation are listed by the marks, as keptFor writes them.
  const scoped = values?.scoped ?? [];
  const routes = routeTexts(
    description.operations.map((op) => op.id),
    description.operations.map((op) => [op.id, ...routeOf(op, description.site)]),
  );
  const rows = description.operations.map((op) => {
    const relabel = relabelRefusal(op);
    let unpickable: string | null = null;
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
  const cut = (s: string) => valueText(s.length > 48 ? `${s.slice(0, 47)}…` : s);
  const shownValues = [
    ...(values?.defaults ?? []).map(([k, v]) => `${cut(k)} ${cut(String(v))}`),
    ...(values?.headers ?? []).map(([k, v]) => `${cut(k)} ${cut(v)}`),
  ];
  const state: PickState = {
    name,
    site: description.site,
    description,
    rows,
    selected: 0,
    marked: [],
    reads: [],
    ...(shownValues.length ? { values: shownValues } : {}),
    ...(scoped.length
      ? {
          scoped: scoped.map(([k, v, ids]): [string, string, string[]] => {
            return [cut(k), cut(String(v)), [...ids]];
          }),
          // Stryker disable next-line OptionalChaining: scoped has entries only when values is set
          carried: (values?.carried ?? []).map(([k, ids]): [string, string[]] => {
            return [cut(k), [...ids]];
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
 */
function pickValues(state: PickState) {
  const chosen = keptFor(
    {
      // Stryker disable next-line ArrayDeclaration: pickValues reads only keptFor's defaults
      headers: [],
      defaults: [],
      scoped: state.scoped,
      carried: state.carried,
      more: 0,
    },
    state.marked,
  );
  return [...(state.values ?? []), ...chosen.defaults.map(([k, v]) => `${k} ${v}`)];
}

/**
 * `ids` in the rows' order (the description's).
 */
const inOrder = (state: PickState, ids: ReadonlySet<string>) =>
  state.rows.filter((r) => ids.has(r.id)).map((r) => r.id);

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
 * @param key  as formatKey writes it
 * @param options  `repeat`: the key is held, not pressed afresh
 */
export function pickKey(
  state: PickState,
  key: string,
  { repeat = false }: { repeat?: boolean } = {},
): PickResult {
  if (repeat && NO_REPEAT.includes(key)) return { state };
  // A second `r` confirms only when it follows the first at once (decision 65).
  if (state.confirm !== undefined && key !== "r") {
    const rest = { ...state };
    delete rest.confirm;
    // A key the picker does not take still drops it, so that the state comes back.
    return pickKey(rest, key) ?? { state: rest };
  }
  const last = state.rows.length - 1;
  const select = (at: number) => {
    const selected = Math.max(0, Math.min(last, at));
    return { state: selected === state.selected ? state : { ...state, selected } };
  };
  const row = state.rows[state.selected];
  // Stryker disable next-line StringLiteral: `shown` is said only when there is a row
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

const counted = (n: number, noun: string) => `${grouped(n)} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The label of Enter's purpose prompt (recorded-apis behaviour 20): the service and what the keep
 * holds, a write the user labelled counted as a read, as the keep's notice counts it. The values
 * the keep writes go on the line above it (pickKeptValues), so that this line keeps its room for
 * the purpose however many there are; it counts them, so that the count shows however far that
 * line scrolls.
 * @param mode  `[mcp] ask`, whose `start` the changes word (changesWord)
 */
export function pickKeepLabel(state: PickState, mode?: AskMode) {
  const marked = new Set(state.marked);
  const reads = new Set(state.reads);
  const kept = state.rows.filter((r) => marked.has(r.id));
  const nReads = kept.filter((r) => r.read || reads.has(r.id)).length;
  const nWrites = kept.length - nReads;
  const what = [
    ...(nReads ? [counted(nReads, "read")] : []),
    // Decision 71: in the words of a proposal's question (behaviour 17).
    ...(nWrites ? [changesWord(nWrites, mode)] : []),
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
 */
export function pickKeptValues(state: PickState) {
  const values = pickValues(state);
  return values.length ? `always sends ${values.join(", ")}, as the site did` : "";
}

/**
 * The purpose an empty answer to the purpose prompt keeps (recorded-apis decision 65): the site
 * and the day it was recorded, or the service's name in place of a site too long for a purpose.
 */
export function pickDefaultPurpose(state: PickState) {
  const day = state.description.recorded;
  const site = `${state.site}, recorded ${day}`;
  return isPurpose(site) ? site : `${state.name}, recorded ${day}`;
}

/** One row as the picker draws it (pickLines). */
type PickLine = {
  id: string;
  marked: boolean;
  selected: boolean;
  problem: boolean;
  text: string;
  kind: string;
  detail: string | null;
};

/**
 * What the picker draws (recorded-apis behaviour 20): its title with the count marked, and one
 * line a row: whether it is marked, its method and path (decision 71), whether it reads or
 * writes (`no question (your choice)` for one `r` labelled), and for the selected row its method,
 * host and path template, field names and id.
 */
export function pickLines(state: PickState): { title: string; rows: PickLine[] } {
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
 */
export type UnusedToken = {
  name: string;
  /** the origin it is bound to; null for a token stored before Vimma kept its record, whose
   * origin is only inside the encrypted value */
  origin: string | null;
  /** the local date it was entered */
  entered: string | null;
  /** the origin its service's `base` names now, when a service of that name is in force; null
   * when no file has its name */
  now: string | null;
};

/**
 * What unusedTokens reads. `logins`: the name of each stored login, null while login storage is
 * locked; `services`: the origin of each token service in force, by name; `files`: the name of
 * every service file, one with an error included; `tries`: every try's name, running or ended.
 */
type StoredTokens = {
  records: ReadonlyMap<string, { origin: string; entered: string }>;
  logins: { has(name: string): boolean; keys(): Iterable<string> } | null;
  services: ReadonlyMap<string, string>;
  files: ReadonlySet<string>;
  tries: ReadonlySet<string>;
};

/**
 * The stored tokens that no service uses (behaviour 64, decision 55), by name: a token whose name
 * has no service file and no try, and one bound to another origin than its service's `base` now
 * names. Read from the record of each token's origin and date and from the logins' names, so that
 * nothing is decrypted. A token without a record is listed only when no file has its name, since
 * its origin cannot be read without decrypting it.
 * @returns `gone`: records whose login is gone
 */
export function unusedTokens({ records, logins, services, files, tries }: StoredTokens): {
  unused: UnusedToken[];
  gone: string[];
} {
  const unused: UnusedToken[] = [];
  const gone: string[] = [];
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
 */
export function tokenItems(tokens: readonly UnusedToken[]): ApiItem[] {
  return tokens.map((t): ApiItem => {
    const bound =
      t.origin === null
        ? ["origin not known (stored before Vimma kept its date)"]
        : [`bound to ${shownName(t.origin)}`, `entered ${t.entered ?? "date not known"}`];
    const why = t.now === null ? "no service file" : `its base is on ${shownName(t.now)} now`;
    return {
      kind: "api",
      apiId: `${TOKEN_ID}${t.name}`,
      display: shownName(t.name),
      state: "token",
      detail: [...bound, why, "d forgets it"].join(" · "),
      hint: hintOf(
        {
          state: "token",
          name: t.name,
          // Stryker disable BooleanLiteral: keysOf gives a token row `d` alone, whatever these say
          recorded: false,
          write: false,
          tokenTry: false,
          unseen: false,
          off: false,
        },
        // Stryker restore BooleanLiteral
        true,
      ),
      active: false,
      section: "tokens",
    };
  });
}

/**
 * The y/N question of `d` on a token without a service (behaviour 64): its name, its origin and
 * date, and that it cannot be brought back, as a removed file can.
 */
export function forgetTokenQuestion(t: UnusedToken) {
  const bound =
    t.origin === null
      ? "origin not known"
      : `bound to ${shownName(t.origin)}, entered ${t.entered ?? "date not known"}`;
  return `forget the token stored under ${shownName(t.name)} (${bound})? a forgotten token cannot be restored y/N`;
}
