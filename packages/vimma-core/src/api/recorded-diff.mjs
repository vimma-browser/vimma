/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The diff of a new recording of a kept service against its kept description
 * (docs/specs/recorded-apis.md behaviour 30, docs/security/23-recorded-apis.md RA13): the
 * operations added, gone and changed, by id, and the ids of the service's `only` that the new
 * recording no longer holds. The host shows diffText at the recording's stop and, on the user's
 * `y`, replaces the description, removes `onlyGone` from `only` and drops the read labels of
 * droppedRelabels from `read_ops`; nothing here adds to `only` or `read_ops`, because the approval
 * and the labels were given for the operations they name and a recording is nobody's approval.
 *
 * Ids came from the site's traffic (a page in the agent workspace may have made the requests), so
 * diffText escapes and cuts each one as a question shows a recorded id (agent/agent-prompt.mjs,
 * docs/security/12-agents-mcp.md M90). Pure: ApiRecorder and ApiHost hold the descriptions.
 */

import { escaped } from "./api-agent.mjs";
import { truncate } from "../ui/statusbar.mjs";

/** @import { RecordedDescription, RecordedOperation } from "./recorded-description.mjs" */

/**
 * @typedef {object} RecordedDiff
 * @property {string[]} added  ids only the new recording holds, in its order
 * @property {string[]} gone  ids only the kept description holds, in its order
 * @property {string[]} changed  ids both hold whose operation differs, in the new recording's order
 * @property {string[]} onlyGone  ids of `only` the new recording does not hold, in `only`'s order
 * @property {([string, string | null] | [string, string | null, "Content-Type"])[]} [media]  each
 *   changed operation whose kept `Accept` a `y` changes, with the new one or null for none, and
 *   each whose body's kept `Content-Type` it changes, marked "Content-Type" (behaviour 60);
 *   absent when none does
 */

/** The most ids diffText names of one group; the rest are counted. */
export const MAX_SHOWN_IDS = 5;
/** The columns each id takes in diffText, as in a proposal's question (security M90). */
const ID_COLUMNS = 60;
/** An id as a recording makes it (recorded-description.mjs RECORDED_ID's characters). */
const PLAIN_ID = /^[\w./:-]+$/;

/**
 * JSON with the names of every object sorted, so that two shapes that differ only in the order of
 * their names (a merge sees replies in another order) compare equal.
 * @param {unknown} value
 * @returns {string}
 */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const rec = /** @type {Record<string, unknown>} */ (value);
    const names = Object.keys(rec).sort();
    return `{${names.map((n) => `${JSON.stringify(n)}:${canonical(rec[n])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * What an operation is for a call: everything Vimma sends it from or checks its reply against.
 * Left out: `id` (the key), `seen` (a count), and the exact `status`, of which drift compares only
 * the class (recorded-drift.mjs), so a 200 seen as a 204 is no change. Derived values and
 * `replyAlways` compare as sets: their order says nothing about the call, and the seen list keeps
 * `replyAlways` in first-seen order while a kept description holds it sorted (descriptionText).
 * A standing allowance keeps it too (recorded-index.mjs RecordedCall.shape), so that "changed"
 * has one definition for the diff and for a covered write (recorded-apis decision 23).
 * @param {RecordedOperation} op
 * @returns {string}
 */
export function callShape(op) {
  const { status, derived, replyAlways, ...rest } = op;
  const shape = /** @type {Partial<RecordedOperation>} */ (rest);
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
 * @param {RecordedDescription} description
 * @returns {Map<string, RecordedOperation>}
 */
function byId(description) {
  /** @type {Map<string, RecordedOperation>} */
  const ops = new Map();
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
 * (callShape): its label as a read, method, hosts, path, query and header names, body and reply
 * shapes, the names every reply held, the status class, its GraphQL shape and where its derived
 * values come from. `onlyGone` holds every id of `only` that is not in both descriptions: one the
 * new recording lacks, and one the kept description never held, which selects nothing today and
 * would come into force on a `y` if it stayed (RA13: a new recording never widens `only`).
 * @param {RecordedDescription} kept  the description in force
 * @param {RecordedDescription} fresh  the new recording's
 * @param {readonly string[]} only  the service's approved ids
 * @returns {RecordedDiff}
 */
export function diffDescriptions(kept, fresh, only) {
  const before = byId(kept);
  const after = byId(fresh);
  /** @type {string[]} */
  const changed = [];
  for (const [id, op] of after) {
    const old = before.get(id);
    if (old && callShape(old) !== callShape(op)) changed.push(id);
  }
  const ids = Array.isArray(only) ? only.map((id) => String(id ?? "")) : [];
  /** @type {NonNullable<RecordedDiff["media"]>} */
  const media = [];
  for (const id of changed) {
    const was = before.get(id);
    const now = after.get(id);
    if (was?.accept !== now?.accept) {
      media.push([id, typeof now?.accept === "string" ? now.accept : null]);
    }
    if (was?.contentType !== now?.contentType) {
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
  };
}

/**
 * An id as diffText shows it: as it is when made of the recorder's characters, else as an escaped
 * JSON string with every character outside printable ASCII as a \\u escape, so that no bidi,
 * invisible or line-breaking character and no separator of the text can pass for Vimma's; cut in
 * the middle at ID_COLUMNS, because ids are a method and a path and differ at either end.
 * @param {string} id
 */
function shownId(id) {
  return truncate(PLAIN_ID.test(id) ? id : escaped(id), ID_COLUMNS, "middle");
}

/**
 * One group of the diff: its count, a word, and at most MAX_SHOWN_IDS of its ids.
 * @param {string[]} ids @param {string} word
 */
function group(ids, word) {
  const shown = ids.slice(0, MAX_SHOWN_IDS).map(shownId).join(", ");
  const more = ids.length > MAX_SHOWN_IDS ? ` and ${ids.length - MAX_SHOWN_IDS} more` : "";
  return `${word}: ${shown}${more}`;
}

/**
 * The diff as the notice at a recording's stop shows it, before its `y` and `n`:
 * `2 added: get-a, get-b · 1 gone: post-x · 1 changed: get-y · removed from only: post-x`, each
 * empty group left out.
 * @param {RecordedDiff} diff
 */
export function diffText(diff) {
  /** @param {unknown} v @returns {string[]} */
  const ids = (v) => (Array.isArray(v) ? v.map((id) => String(id ?? "")) : []);
  /** @type {[string[], string][]} */
  const groups = [
    [ids(diff?.added), "added"],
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
    ...(onlyGone.length ? [group(onlyGone, "removed from only")] : []),
    ...media,
  ];
  return parts.length ? parts.join(" · ") : "no operation added, gone or changed";
}

/**
 * The service's `only` after the user's `y` to the diff (RA13): the ids gone from it removed,
 * the rest in their order. Nothing is ever added, whatever the diff holds, because the ids
 * `only` names are the approved ones and a recording is nobody's approval.
 * @param {readonly string[]} only @param {RecordedDiff} diff
 * @returns {string[]}
 */
export function narrowedOnly(only, diff) {
  const gone = new Set(Array.isArray(diff?.onlyGone) ? diff.onlyGone.map(String) : []);
  return (Array.isArray(only) ? only : []).filter((id) => !gone.has(id));
}

/**
 * The question at the stop of a new recording of a kept service (behaviour 30), answered with
 * `y` (replace the kept description) or `n` (keep it). Asked also when nothing changed, since a
 * `y` renews the description's day (behaviour 31) and clears its stale marks (behaviour 29).
 * `dropped`: the ids of `read_ops` whose label a `y` drops (droppedRelabels), named so that the
 * `y` is given knowing that those operations ask again as writes.
 * @param {{ name: string, site: string, diff: RecordedDiff, dropped?: readonly string[] }} what
 *   `name` a service name and `site` a kept service's site, both checked when the file was read
 */
export function replaceQuestion({ name, site, diff, dropped = [] }) {
  const labels = Array.isArray(dropped) ? dropped.map((id) => String(id ?? "")) : [];
  const unlabelled = labels.length ? ` · ${group(labels, "no longer labelled reads")}` : "";
  return (
    `${name} was recorded again on ${site}: ${diffText(diff)}${unlabelled}. Replace the kept ` +
    "description? Nothing is added to only.   y replace · n keep the old one"
  );
}

/**
 * The ids of `read_ops` whose label a `y` to the diff drops, in `read_ops`' order (recorded-apis
 * decision 20, agent-apis decision 50): every id whose operation changed or went away, since the
 * user labelled the operation they saw and a changed one may no longer be a read, and every id
 * the new recording adds, since a label for an operation the kept description did not hold was
 * never given for anything the user saw (RA13: a new recording widens nothing). A label of an id
 * neither description holds selects nothing and stays, as the user wrote it.
 * @param {readonly string[]} readOps @param {RecordedDiff} diff
 * @returns {string[]}
 */
export function droppedRelabels(readOps, diff) {
  /** @param {unknown} v @returns {string[]} */
  const ids = (v) => (Array.isArray(v) ? v.map(String) : []);
  const drop = new Set([...ids(diff?.changed), ...ids(diff?.gone), ...ids(diff?.added)]);
  return (Array.isArray(readOps) ? readOps : []).filter((id) => drop.has(id));
}

/**
 * The service's `read_ops` after the user's `y` to the diff: droppedRelabels' ids removed, the
 * rest in their order. Nothing is ever added.
 * @param {readonly string[]} readOps @param {RecordedDiff} diff
 * @returns {string[]}
 */
export function narrowedReadOps(readOps, diff) {
  const dropped = new Set(droppedRelabels(readOps, diff));
  return (Array.isArray(readOps) ? readOps : []).filter((id) => !dropped.has(id));
}
