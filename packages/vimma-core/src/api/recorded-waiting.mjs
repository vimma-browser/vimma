/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A stopped recording that was not kept, as it waits in the profile (docs/specs/recorded-apis.md
 * behaviour 14, decision 64): its seen list's shapes and the values the filter of behaviour 57
 * kept, for 7 days after its stop, so that a quit does not lose what the user recorded. The
 * file is read back only when the description holds to readDescription's rules, the values to
 * the caps a recording keeps them under, and nothing else is in it: a file in the profile is
 * not trusted to hold what Vimma wrote.
 */

import { isServiceName } from "../config/apis-file.mjs";
import { MAX_KEPT_DEFAULTS, MAX_KEPT_HEADERS } from "./recorded-constants.mjs";
import { MAX_DESCRIPTION_CHARS, readDescription } from "./recorded-description.mjs";

/** @import { RecordedDescription } from "./recorded-description.mjs" */

const WAITING_FORMAT = 1;
/** How long a recording that was not kept waits after its stop. */
export const WAIT_DAYS = 7;
export const WAIT_MS = WAIT_DAYS * 24 * 60 * 60 * 1000;
/** The most recordings that wait at once; a newer stop drops the oldest. */
export const MAX_WAITING = 20;
/** A description's cap and room for its values. */
export const MAX_WAITING_CHARS = MAX_DESCRIPTION_CHARS + 256 * 1024;
/** A kept value's longest text, past which no value a site sends every time goes. */
const MAX_VALUE_CHARS = 4096;
/** Operation ids a scoped value names, as `only` may hold them. */
const MAX_VALUE_IDS = 500;
/** Clocks of one machine may step back a little; a stop further ahead is no stop. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

const REASONS = new Set([
  "command",
  "tab-closed",
  "workspace-closed",
  "quit",
  "mcp-off",
  "feature-off",
  "time",
  "requests",
  "agent",
  "task-ended",
  "agent-gone",
]);

/**
 * @typedef {{ headers: [string, string][], defaults: [string, string | number | boolean][],
 *   scoped?: [string, string | number | boolean, string[]][], carried?: [string, string[]][],
 *   more: number }} WaitingValues
 * @typedef {{ name: string, site: string, description: RecordedDescription,
 *   constants: WaitingValues, stoppedAt: number, reason: string }} Waiting
 */

/** @param {string} why @returns {never} */
function refuse(why) {
  throw new Error(why);
}

/** @param {unknown} v @param {string[]} keys @param {string[]} [optional] */
function exactly(v, keys, optional = []) {
  if (!v || typeof v !== "object" || Array.isArray(v)) refuse("not an object");
  const o = /** @type {Record<string, unknown>} */ (v);
  for (const k of Object.keys(o)) {
    if (!keys.includes(k) && !optional.includes(k)) refuse(`${k} is not expected`);
  }
  for (const k of keys) if (!Object.hasOwn(o, k)) refuse(`${k} is missing`);
  return o;
}

/** @param {unknown} v */
const text = (v) =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_VALUE_CHARS
    ? v
    : refuse("a value is not text within its cap");

/** @param {unknown} v */
const scalar = (v) =>
  typeof v === "string"
    ? text(v)
    : typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))
      ? v
      : refuse("a value is not a string, a number or a boolean");

/** @param {unknown} v @param {number} max */
function list(v, max) {
  if (!Array.isArray(v) || v.length > max) refuse("a list is too long or not a list");
  return /** @type {unknown[]} */ (v);
}

/** @param {unknown} v @param {number} n */
function pair(v, n) {
  if (!Array.isArray(v) || v.length !== n) refuse("an entry is not of its length");
  return /** @type {unknown[]} */ (v);
}

/** @param {unknown} v */
const ids = (v) => list(v, MAX_VALUE_IDS).map(text);

/**
 * The values beside the shapes, held to what a recording keeps (behaviour 58).
 * @param {unknown} v
 * @returns {WaitingValues}
 */
function readValues(v) {
  const o = exactly(v, ["headers", "defaults", "more"], ["scoped", "carried"]);
  /** @type {WaitingValues} */
  const values = {
    headers: list(o.headers, MAX_KEPT_HEADERS).map((p) => {
      const [name, value] = pair(p, 2);
      return /** @type {[string, string]} */ ([text(name), text(value)]);
    }),
    defaults: list(o.defaults, MAX_KEPT_DEFAULTS).map((p) => {
      const [name, value] = pair(p, 2);
      return /** @type {[string, string | number | boolean]} */ ([text(name), scalar(value)]);
    }),
    more:
      Number.isSafeInteger(o.more) && /** @type {number} */ (o.more) >= 0
        ? /** @type {number} */ (o.more)
        : refuse("more is not a count"),
  };
  if (Object.hasOwn(o, "scoped")) {
    values.scoped = list(o.scoped, MAX_KEPT_DEFAULTS).map((p) => {
      const [name, value, of] = pair(p, 3);
      return /** @type {[string, string | number | boolean, string[]]} */ ([
        text(name),
        scalar(value),
        ids(of),
      ]);
    });
  }
  if (Object.hasOwn(o, "carried")) {
    values.carried = list(o.carried, MAX_KEPT_DEFAULTS).map((p) => {
      const [name, of] = pair(p, 2);
      return /** @type {[string, string[]]} */ ([text(name), ids(of)]);
    });
  }
  return values;
}

/**
 * The file's text for a recording that waits: deterministic, so that the same recording is the
 * same file.
 * @param {Waiting} w
 */
export function waitingText(w) {
  return JSON.stringify({
    format: WAITING_FORMAT,
    name: w.name,
    site: w.site,
    stoppedAt: w.stoppedAt,
    reason: w.reason,
    description: w.description,
    constants: w.constants,
  });
}

/**
 * Reads a recording that waits; `expired` once WAIT_MS passed after its stop. Never throws.
 * @param {unknown} raw @param {number} now
 * @returns {{ waiting: Waiting } | { error: string }}
 */
export function readWaiting(raw, now) {
  try {
    if (typeof raw !== "string" || raw.length > MAX_WAITING_CHARS)
      refuse("not text within its cap");
    /** @type {unknown} */
    let value;
    try {
      value = JSON.parse(raw);
    } catch {
      refuse("not JSON");
    }
    const o = exactly(value, [
      "format",
      "name",
      "site",
      "stoppedAt",
      "reason",
      "description",
      "constants",
    ]);
    if (o.format !== WAITING_FORMAT) refuse(`format is not ${WAITING_FORMAT}`);
    if (typeof o.name !== "string" || !isServiceName(o.name)) refuse("not a service's name");
    if (typeof o.reason !== "string" || !REASONS.has(o.reason)) refuse("not a stop's reason");
    const stoppedAt = o.stoppedAt;
    if (typeof stoppedAt !== "number" || !Number.isSafeInteger(stoppedAt) || stoppedAt < 0) {
      refuse("stoppedAt is not a time");
    }
    if (stoppedAt > now + FUTURE_SLACK_MS) refuse("stoppedAt is in the future");
    if (now - stoppedAt > WAIT_MS) return { error: "expired" };
    const read = readDescription(JSON.stringify(o.description));
    if ("error" in read) refuse(read.error);
    if (o.site !== read.description.site) refuse("the site is not the description's");
    return {
      waiting: {
        name: o.name,
        site: read.description.site,
        description: read.description,
        constants: readValues(o.constants),
        stoppedAt,
        reason: o.reason,
      },
    };
  } catch (e) {
    return { error: /** @type {Error} */ (e).message };
  }
}

/**
 * `:api remove <name>`'s question for a recording that was not kept (behaviour 14): a forget
 * cannot be undone, as moving a kept service's files aside can.
 * @param {string} name @param {number} operations
 */
export function forgetRecordingQuestion(name, operations) {
  const counted = `${operations} operation${operations === 1 ? "" : "s"}`;
  return `forget the recording ${name} (${counted}, not kept)? it cannot be brought back y/N`;
}
