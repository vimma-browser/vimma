/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The diff of a new recording of a kept service against its kept description
 * (docs/specs/recorded-apis.md behaviour 30 and decision 62, docs/security/23-recorded-apis.md
 * RA13). The new recording replaces the operations it saw and leaves the others as they were
 * (mergedDescription), so the diff compares the kept description with that merge: operations
 * added and changed, by id, the ids of the service's `only` that the merge does not hold, and
 * which kept operations the new recording did not see. The host shows replaceQuestion at the
 * recording's stop and, on the user's `y`, writes the merge, removes `onlyGone` from `only` and
 * drops the read labels of droppedRelabels from `read_ops`; nothing here adds to `only` or
 * `read_ops`, because the approval and the labels were given for the operations they name and a
 * recording is nobody's approval.
 *
 * Ids came from the site's traffic (a page in the agent workspace may have made the requests), so
 * diffText escapes and cuts each one as a question shows a recorded id (agent/agent-prompt.ts,
 * docs/security/12-agents-mcp.md M90). Pure: ApiRecorder and ApiHost hold the descriptions.
 */

import { escaped } from "./api-agent.ts";
import { truncate } from "../ui/statusbar.ts";
import { MAX_DEFAULTS, MAX_HEADERS, keptLineRefused } from "../config/apis-file.ts";
import { MAX_RECORDED_OPERATIONS, needsCookie } from "./recorded-description.ts";

import type { RecordedDescription, RecordedOperation } from "./recorded-description.ts";

export type RecordedDiff = {
  /** ids only the new recording holds, in its order */
  added: string[];
  /** ids only the kept description holds, in its order */
  gone: string[];
  /** ids both hold whose operation differs, in the new recording's order */
  changed: string[];
  /** ids of `only` the new recording does not hold, in `only`'s order */
  onlyGone: string[];
  /**
   * ids of the kept description the new recording did not see, which stay as they were (decision
   * 62), in its order; absent from a plain diffDescriptions
   */
  unseen?: string[];
  /** stale ids the new recording saw, whose mark a `y` clears */
  cleared?: string[];
  /** stale ids it did not see, which stay stale after a `y` */
  stale?: string[];
  /**
   * a `y` changes whether calls need a cookie for the site (decision 57): the new recording sent
   * one and the kept did not, or the reverse; absent when it stays
   */
  cookie?: "needed" | "not needed";
  /**
   * each changed operation whose kept `Accept` a `y` changes, with the new one or null for none,
   * and each whose body's kept `Content-Type` it changes, marked "Content-Type" (behaviour 60);
   * absent when none does
   */
  media?: ([string, string | null] | [string, string | null, "Content-Type"])[];
  /** each kept value a `y` writes (diffValues); absent when none */
  values?: ValueChange[];
  /** per table, the values a `y` does not write because the table is full; absent when none */
  full?: [KeptTable, number][];
  /**
   * per table, the values a `y` does not write because the file's reader refuses their line;
   * absent when none
   */
  refused?: [KeptTable, number][];
};

export type KeptTable = "headers" | "defaults";
export type KeptValue = string | number | boolean;
/**
 * One value a `y` to the diff writes (behaviour 60): its table, its name as the line will hold it
 * (the file's spelling of a header it has, since a header's name is the same in any case), the
 * file's value or null for a new line, and the new recording's value.
 */
export type ValueChange = {
  table: KeptTable;
  name: string;
  was: KeptValue | null;
  value: KeptValue;
};

/** The most ids diffText names of one group; the rest are counted. */
export const MAX_SHOWN_IDS = 5;
/** The columns each id takes in diffText, as in a proposal's question (security M90). */
const ID_COLUMNS = 60;
/** An id as a recording makes it (recorded-description.ts RECORDED_ID's characters). */
const PLAIN_ID = /^[\w./:-]+$/;

/**
 * JSON with the names of every object sorted, so that two shapes that differ only in the order of
 * their names (a merge sees replies in another order) compare equal.
 */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const names = Object.keys(rec).sort();
    return `{${names.map((n) => `${JSON.stringify(n)}:${canonical(rec[n])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * What an operation is for a call: everything Vimma sends it from or checks its reply against.
 * Left out: `id` (the key), `seen` (a count), and the exact `status`, of which drift compares only
 * the class (recorded-drift.ts), so a 200 seen as a 204 is no change. Derived values and
 * `replyAlways` compare as sets: their order says nothing about the call, and the seen list keeps
 * `replyAlways` in first-seen order while a kept description holds it sorted (descriptionText).
 * A standing allowance keeps it too (recorded-index.ts RecordedCall.shape), so that "changed"
 * has one definition for the diff and for a covered write (recorded-apis decision 23).
 */
export function callShape(op: RecordedOperation): string {
  const { status, derived, replyAlways, ...rest } = op;
  const shape = rest as Partial<RecordedOperation>;
  delete shape.id;
  delete shape.seen;
  const sources = Array.isArray(derived) ? derived.map(canonical).sort() : canonical(derived);
  const always = Array.isArray(replyAlways) ? replyAlways.map(String).sort() : replyAlways;
  return canonical({
    ...shape,
    statusClass: Math.floor(Number(status) / 100),
    replyAlways: always,
    derived: sources,
  });
}

/**
 * A description's operations by id, as text; one of the wrong shape is skipped, so that the
 * diff never throws on what the caller hands it.
 */
function byId(description: RecordedDescription): Map<string, RecordedOperation> {
  const ops: Map<string, RecordedOperation> = new Map();
  // Stryker disable next-line ArrayDeclaration: a string item is no object and is skipped
  const list = Array.isArray(description?.operations) ? description.operations : [];
  for (const op of list) {
    if (op === null || typeof op !== "object") continue;
    const id = String(op.id ?? "");
    if (!ops.has(id)) ops.set(id, op);
  }
  return ops;
}

/**
 * The diff of behaviour 30: operations added, gone and changed, by id, and the ids of `only` that
 * are gone. An operation has changed when anything a call is made of or checked against differs
 * (callShape): its label as a read, method, hosts, path, query and header names, the paging
 * names a call requires (decision 74), body and reply
 * shapes, the names every reply held, the status class, its GraphQL shape and where its derived
 * values come from. `onlyGone` holds every id of `only` that is not in both descriptions: one the
 * new recording lacks, and one the kept description never held, which selects nothing today and
 * would come into force on a `y` if it stayed (RA13: a new recording never widens `only`).
 * @param kept  the description in force
 * @param fresh  the new recording's
 * @param only  the service's approved ids
 */
export function diffDescriptions(
  kept: RecordedDescription,
  fresh: RecordedDescription,
  only: readonly string[],
): RecordedDiff {
  const before = byId(kept);
  const after = byId(fresh);
  const changed: string[] = [];
  for (const [id, op] of after) {
    const old = before.get(id);
    if (old && callShape(old) !== callShape(op)) changed.push(id);
  }
  const ids = Array.isArray(only) ? only.map((id) => String(id ?? "")) : [];
  const media: NonNullable<RecordedDiff["media"]> = [];
  for (const id of changed) {
    const was = before.get(id);
    const now = after.get(id);
    // Stryker disable next-line OptionalChaining: `changed` holds only ids both descriptions hold
    if (was?.accept !== now?.accept) {
      // Stryker disable next-line OptionalChaining: `changed` holds only ids both descriptions hold
      media.push([id, typeof now?.accept === "string" ? now.accept : null]);
    }
    // Stryker disable next-line OptionalChaining: `changed` holds only ids both descriptions hold
    if (was?.contentType !== now?.contentType) {
      // Stryker disable next-line OptionalChaining: `changed` holds only ids both descriptions hold
      const type = typeof now?.contentType === "string" ? now.contentType : null;
      media.push([id, type, "Content-Type"]);
    }
  }
  return {
    added: [...after.keys()].filter((id) => !before.has(id)),
    gone: [...before.keys()].filter((id) => !after.has(id)),
    changed,
    onlyGone: [...new Set(ids)].filter((id) => !(before.has(id) && after.has(id))),
    ...(media.length ? { media } : {}),
    ...(needsCookie(kept) !== needsCookie(fresh)
      ? { cookie: needsCookie(fresh) ? "needed" : "not needed" }
      : {}),
  };
}

/**
 * The [name, value] pairs of a table as the caller hands them, those of another shape left out,
 * so that the diff never throws.
 */
function pairs(list: unknown, header: boolean): [string, KeptValue][] {
  if (!Array.isArray(list)) return [];
  return list.filter(
    (p) =>
      Array.isArray(p) &&
      typeof p[0] === "string" &&
      (typeof p[1] === "string" ||
        (!header && (typeof p[1] === "boolean" || Number.isSafeInteger(p[1])))),
  );
}

/** The service file's tables and its `token_header`, as diffValues reads them. */
type DiffValuesFile = { headers?: unknown; defaults?: unknown; tokenHeader?: unknown };
/** The new recording's kept values, as diffValues reads them. */
type DiffValuesFresh = { headers?: unknown; defaults?: unknown; more?: unknown } | null;
/** What diffValues adds to a diff. */
type DiffValuesResult = {
  values?: ValueChange[];
  full?: [KeptTable, number][];
  refused?: [KeptTable, number][];
};

/**
 * The kept values of behaviour 60's diff: each value of the new recording that the service's file
 * lacks or holds with another value (another JSON type included), defaults first, then headers,
 * each in the new recording's order. A header's name matches the file's in any case and keeps the
 * file's spelling, so that a `y` rewrites that line and never adds a second one the reader would
 * refuse. Nothing is removed: a value the new recording lacks stays, because a line may be the
 * user's own (decision 40). A value that would be a new line of a table already holding its cap
 * (MAX_HEADERS, MAX_DEFAULTS) is not written and counted in `full`, so that a `y` never leaves a
 * file its reader refuses; a changed line of a full table is written. A value whose line the
 * reader refuses on its own (keptLineRefused: a header name past 64 characters, the file's
 * `token_header`, a method-override name) is counted in `refused` and not written either, since its `y`
 * would fail on every new recording.
 * @param file  the service file's tables and its `token_header`
 * @param fresh  the new recording's kept values (`more`, those past the filter's caps, is never
 *   written)
 */
export function diffValues(file: DiffValuesFile, fresh: DiffValuesFresh): DiffValuesResult {
  const values: ValueChange[] = [];
  const full: [KeptTable, number][] = [];
  const refused: [KeptTable, number][] = [];
  const tokenHeader = typeof file?.tokenHeader === "string" ? file.tokenHeader : null;
  for (const [table, cap] of [
    ["defaults", MAX_DEFAULTS],
    ["headers", MAX_HEADERS],
  ] satisfies [KeptTable, number][]) {
    const header = table === "headers";
    const key = (name: string) => (header ? name.toLowerCase() : name);
    const had: Map<string, [string, KeptValue]> = new Map();
    for (const p of pairs(file?.[table], header)) if (!had.has(key(p[0]))) had.set(key(p[0]), p);
    let lines = had.size;
    let over = 0;
    let bad = 0;
    for (const [name, value] of pairs(fresh?.[table], header)) {
      const old = had.get(key(name));
      if (keptLineRefused(table, old ? old[0] : name, value, tokenHeader)) {
        bad++;
      } else if (old) {
        if (old[1] !== value) values.push({ table, name: old[0], was: old[1], value });
      } else if (lines >= cap) {
        over++;
      } else {
        lines++;
        had.set(key(name), [name, value]);
        values.push({ table, name, was: null, value });
      }
    }
    if (over) full.push([table, over]);
    if (bad) refused.push([table, bad]);
  }
  return {
    ...(values.length ? { values } : {}),
    ...(full.length ? { full } : {}),
    ...(refused.length ? { refused } : {}),
  };
}

/**
 * An id as diffText shows it: as it is when made of the recorder's characters, else as an escaped
 * JSON string with every character outside printable ASCII as a \\u escape, so that no bidi,
 * invisible or line-breaking character and no separator of the text can pass for Vimma's; cut in
 * the middle at ID_COLUMNS, because ids are a method and a path and differ at either end.
 */
function shownId(id: string) {
  // Stryker disable next-line StringLiteral: truncate cuts in the middle for any mode but "end"
  return truncate(PLAIN_ID.test(id) ? id : escaped(id), ID_COLUMNS, "middle");
}

/**
 * A kept name or value as diffText shows it, whole: as it is when made of the recorder's
 * characters, else as an escaped JSON string (as shownId, M90), but never cut, because a `y`
 * writes it whole and none is written unshown. The reader holds a name to 64 characters (a
 * header's) or DEFAULT_NAME's length and a value to 256, and the recorder keeps values of at most
 * 32, so the text stays bounded.
 */
const shownWhole = (text: string) => (PLAIN_ID.test(text) ? text : escaped(text));

/** A default's string that a reader would take for a number or a boolean. */
const LOOKS_TYPED = /^(?:-?\d+|true|false)$/;

/**
 * A kept value as diffText shows it: a number or a boolean as its text; a string whole
 * (shownWhole), and a default's string in quotes when it reads as a number or a boolean, so that
 * `24` and `"24"` read as the two values they are. A header's value is always text.
 * @param typed  whether the table holds other JSON types
 */
function shownValue(value: KeptValue, typed: boolean) {
  if (typeof value !== "string") return String(value);
  return typed && LOOKS_TYPED.test(value) ? escaped(value) : shownWhole(value);
}

/**
 * The parts of diffText for the kept values (behaviour 60): every one a `y` writes, by name with
 * its new value and the old one or `(new)`, whole and none left to count, because no other
 * surface shows a new recording's values of a kept service and none is written unshown; then the
 * values that a full table leaves out, and those whose line the reader refuses.
 */
function valueParts(diff: RecordedDiff): string[] {
  // Stryker disable next-line ArrayDeclaration: a string item is no object and is skipped, as an empty list is
  const changes = (Array.isArray(diff?.values) ? diff.values : []).filter(
    (c) => c && typeof c === "object" && typeof c.name === "string",
  );
  const shown = changes.map(({ table, name, was, value }) => {
    const typed = table !== "headers";
    const old = was === null || was === undefined ? "new" : `was ${shownValue(was, typed)}`;
    return `${shownWhole(name)} ${shownValue(value, typed)} (${old})`;
  });
  const parts = shown.length
    ? [
        `${shown.length} value${shown.length === 1 ? "" : "s"} the site sent every time: ` +
          shown.join(", "),
      ]
    : [];
  const notWritten = (list: unknown, why: (n: number) => string) => {
    // Stryker disable next-line ArrayDeclaration: a string's characters are no [table, count] pair, and are skipped
    for (const [table, n] of Array.isArray(list) ? list : []) {
      if (!(Number.isSafeInteger(n) && n > 0) || (table !== "headers" && table !== "defaults")) {
        continue;
      }
      parts.push(`${n} value${n === 1 ? "" : "s"} not written: [${table}] ${why(n)}`);
    }
  };
  notWritten(diff?.full, () => "is full");
  notWritten(diff?.refused, (n) => `refuses ${n === 1 ? "its name" : "their names"}`);
  return parts;
}

/**
 * One group of the diff: its count, a word, and at most MAX_SHOWN_IDS of its ids.
 */
function group(ids: string[], word: string) {
  const shown = ids.slice(0, MAX_SHOWN_IDS).map(shownId).join(", ");
  const more = ids.length > MAX_SHOWN_IDS ? ` and ${ids.length - MAX_SHOWN_IDS} more` : "";
  return `${word}: ${shown}${more}`;
}

/**
 * A group of ids as a notice names them: escaped, cut and at most MAX_SHOWN_IDS, the rest
 * counted (`still stale: get-a, get-b`).
 */
export function idList(word: string, ids: readonly string[]) {
  return group(Array.isArray(ids) ? ids.map((id) => String(id ?? "")) : [], word);
}

/**
 * The diff as the notice at a recording's stop shows it, before its `y` and `n`:
 * `2 new, not kept: get-a, get-b · 1 changed: get-y · agents can no longer call: post-x`, each
 * empty group left out.
 */
export function diffText(diff: RecordedDiff) {
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map((id) => String(id ?? "")) : []);
  const groups: [string[], string][] = [
    // Decision 60: a new operation joins the description, never `only`.
    [ids(diff?.added), "new, not kept"],
    [ids(diff?.gone), "gone"],
    [ids(diff?.changed), "changed"],
  ];
  const onlyGone = ids(diff?.onlyGone);
  // Behaviour 60: a media type a `y` would start or stop sending is named, since the user is
  // shown every value of the traffic before it is written. A type is tokens only (keptMediaType).
  const changes = Array.isArray(diff?.media) ? diff.media : [];
  const media = changes.slice(0, MAX_SHOWN_IDS).map(([id, type, header]) => {
    const sent = header === "Content-Type" ? "Content-Type" : "Accept";
    return typeof type === "string"
      ? `${shownId(String(id ?? ""))} sends ${sent} ${type}`
      : `${shownId(String(id ?? ""))} no longer sends ${sent}`;
  });
  // The rest counted, as a group's ids are; `:api` shows each operation's type.
  if (changes.length > MAX_SHOWN_IDS) {
    media.push(`and ${changes.length - MAX_SHOWN_IDS} more media types`);
  }
  const parts = [
    ...groups
      .filter(([list]) => list.length)
      .map(([list, w]) => group(list, `${list.length} ${w}`)),
    ...(onlyGone.length ? [group(onlyGone, "agents can no longer call")] : []),
    ...media,
    // Decision 57: whether calls need a cookie is the recording's, and a `y` changes it.
    ...(diff?.cookie === "not needed"
      ? ["calls go without a cookie: the new recording sent none"]
      : diff?.cookie === "needed"
        ? ["calls need a cookie for the site: the new recording sent one"]
        : []),
    ...valueParts(diff),
  ];
  return parts.length ? parts.join(" · ") : "no operation changed";
}

/**
 * The service's `only` after the user's `y` to the diff (RA13): the ids gone from it removed,
 * the rest in their order. Nothing is ever added, whatever the diff holds, because the ids
 * `only` names are the approved ones and a recording is nobody's approval.
 */
export function narrowedOnly(only: readonly string[], diff: RecordedDiff): string[] {
  const gone = new Set(Array.isArray(diff?.onlyGone) ? diff.onlyGone.map(String) : []);
  return (Array.isArray(only) ? only : []).filter((id) => !gone.has(id));
}

/** What replaceQuestion asks about. */
type ReplaceWhat = { name: string; site: string; diff: RecordedDiff; dropped?: readonly string[] };

/**
 * The question at the stop of a new recording of a kept service (behaviour 30, decision 62),
 * answered with `y` (replace what the new recording saw) or `n` (keep the old description). It
 * names what a `y` changes, by id, and only counts the kept operations the new recording did not
 * see, since they stay as they were; a stale one among them is named, because it stays stale.
 * Asked also when nothing changed, since a `y` renews the description's day (behaviour 31) and
 * clears the stale marks of what it saw (behaviour 29).
 * `dropped`: the ids of `read_ops` whose label a `y` drops (droppedRelabels), named so that the
 * `y` is given knowing that those operations ask again as writes.
 * @param what  `name` a service name and `site` a kept service's site, both checked when the file
 *   was read
 */
export function replaceQuestion({ name, site, diff, dropped = [] }: ReplaceWhat) {
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map((id) => String(id ?? "")) : []);
  const labels = ids(dropped);
  const cleared = ids(diff?.cleared);
  const stale = ids(diff?.stale);
  const unseen = ids(diff?.unseen).length;
  const parts = [
    diffText(diff),
    ...(cleared.length ? [group(cleared, "no longer stale")] : []),
    ...(unseen ? [`${unseen} not seen this time stay as they were`] : []),
    ...(stale.length ? [group(stale, "still stale, not seen this time")] : []),
    ...(labels.length ? [group(labels, "no longer labelled reads")] : []),
  ];
  // Behaviour 60: a `y` also writes the values listed, which the question says.
  const writes = Array.isArray(diff?.values) && diff.values.length ? " and write the values" : "";
  return (
    `${name} was recorded again on ${site}: ${parts.join(" · ")}. Replace what it saw` +
    `${writes}? Agents get no new operation.   y replace · n keep the old one`
  );
}

/**
 * The notice of `n` (or Esc) to the question of a new recording (decision 62): the kept
 * description stays, and so does each stale mark, which it names, since the user recorded again
 * to clear one.
 * @param stale  the service's stale ids
 */
export function keptAgainNotice(name: string, stale: readonly string[]) {
  const list = Array.isArray(stale) ? stale.map((id) => String(id ?? "")) : [];
  const still = list.length
    ? `; still stale: ${list.slice(0, MAX_SHOWN_IDS).map(shownId).join(", ")}`
    : "";
  const more = list.length > MAX_SHOWN_IDS ? ` and ${list.length - MAX_SHOWN_IDS} more` : "";
  return `${name}: the kept description stays${still}${more}`;
}

/** Code-unit order, as descriptionText sorts operations. */
const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The description a `y` to a new recording writes (decision 62): the kept operations, each one
 * the new recording saw replaced by its new shape, and the new recording's other operations
 * added, by id; the day, the counts and what the recording did not cover are the new
 * recording's. An operation the new recording did not see stays as it was, because the user did
 * not use that part of the site this time and so said nothing about it; drift still marks it
 * when the site changed it (behaviour 29). It goes without a cookie (decision 57) only when every
 * operation it holds was recorded without one. Null past MAX_RECORDED_OPERATIONS together, which
 * no description may hold.
 */
export function mergedDescription(
  kept: RecordedDescription,
  fresh: RecordedDescription,
): RecordedDescription | null {
  const before = byId(kept);
  const after = byId(fresh);
  const ops = new Map(before);
  for (const [id, op] of after) ops.set(id, op);
  if (ops.size > MAX_RECORDED_OPERATIONS) return null;
  const unseen = [...before.keys()].some((id) => !after.has(id));
  const rest = { ...fresh };
  delete rest.withoutCookie;
  const without = !needsCookie(fresh) && (!unseen || !needsCookie(kept));
  return {
    ...rest,
    ...(without ? { withoutCookie: true } : {}),
    operations: [...ops.values()].sort((a, b) => byCode(String(a.id), String(b.id))),
  };
}

/**
 * A new recording of a kept service against its kept description (decision 62): the description
 * a `y` writes and its diff, with the kept ids it did not see (`unseen`), and of the stale ids
 * the kept description holds, those it saw (`cleared`) and those it did not (`stale`). Null when
 * the two hold more than MAX_RECORDED_OPERATIONS operations together.
 * @param staleIds  the service's stale ids
 */
export function recordedAgain(
  kept: RecordedDescription,
  fresh: RecordedDescription,
  only: readonly string[],
  staleIds: Iterable<string>,
): { merged: RecordedDescription; diff: RecordedDiff } | null {
  const merged = mergedDescription(kept, fresh);
  if (!merged) return null;
  const before = byId(kept);
  const seen = byId(fresh);
  const marked = new Set([...staleIds].map(String));
  const keptIds = [...before.keys()];
  return {
    merged,
    diff: {
      ...diffDescriptions(kept, merged, only),
      unseen: keptIds.filter((id) => !seen.has(id)),
      cleared: keptIds.filter((id) => marked.has(id) && seen.has(id)),
      stale: keptIds.filter((id) => marked.has(id) && !seen.has(id)),
    },
  };
}

/**
 * The ids of `read_ops` whose label a `y` to the diff drops, in `read_ops`' order (recorded-apis
 * decision 20, agent-apis decision 50): every id whose operation changed or went away, since the
 * user labelled the operation they saw and a changed one may no longer be a read, and every id
 * the new recording adds, since a label for an operation the kept description did not hold was
 * never given for anything the user saw (RA13: a new recording widens nothing). A label of an id
 * neither description holds selects nothing and stays, as the user wrote it.
 */
export function droppedRelabels(readOps: readonly string[], diff: RecordedDiff): string[] {
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  const drop = new Set([...ids(diff?.changed), ...ids(diff?.gone), ...ids(diff?.added)]);
  if (!Array.isArray(readOps)) return [];
  return readOps.filter((id) => drop.has(id));
}

/**
 * The service's `read_ops` after the user's `y` to the diff: droppedRelabels' ids removed, the
 * rest in their order. Nothing is ever added.
 */
export function narrowedReadOps(readOps: readonly string[], diff: RecordedDiff): string[] {
  const dropped = new Set(droppedRelabels(readOps, diff));
  return (Array.isArray(readOps) ? readOps : []).filter((id) => !dropped.has(id));
}
