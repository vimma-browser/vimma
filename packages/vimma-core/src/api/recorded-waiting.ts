/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A stopped recording that was not kept, as it waits in the profile (docs/specs/recorded-apis.md
 * behaviour 14, decision 67): its seen list's shapes and the values the filter of behaviour 57
 * kept, for 7 days after its stop, so that a quit does not lose what the user recorded. The
 * file is read back only when the description holds to readDescription's rules, the values to
 * the caps a recording keeps them under, and nothing else is in it: a file in the profile is
 * not trusted to hold what Vimma wrote.
 */

import {
  MAX_HEADER_VALUE,
  browserSetsHeader,
  isHeaderName,
  isServiceName,
} from "../config/apis-file.ts";
import { MAX_KEPT_DEFAULTS, MAX_KEPT_HEADERS, nameRefused } from "./recorded-constants.ts";
import { MAX_DESCRIPTION_CHARS, readDescription } from "./recorded-description.ts";

import type { RecordedDescription } from "./recorded-description.ts";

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
  "time",
  "requests",
  "agent",
  "task-ended",
  "agent-gone",
]);

export type WaitingValues = {
  headers: [string, string][];
  defaults: [string, string | number | boolean][];
  scoped?: [string, string | number | boolean, string[]][];
  carried?: [string, string[]][];
  more: number;
};
export type Waiting = {
  name: string;
  site: string;
  description: RecordedDescription;
  constants: WaitingValues;
  stoppedAt: number;
  reason: string;
};

function refuse(why: string): never {
  throw new Error(why);
}

// Stryker disable next-line ArrayDeclaration: no key of the file is named "Stryker was here" either
function exactly(v: unknown, keys: string[], optional: string[] = []) {
  if (!v || typeof v !== "object" || Array.isArray(v)) refuse("not an object");
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (!keys.includes(k) && !optional.includes(k)) refuse(`${k} is not expected`);
  }
  for (const k of keys) if (!Object.hasOwn(o, k)) refuse(`${k} is missing`);
  return o;
}

/**
 * Control and direction characters: no value a recording keeps holds one, and in a header or a
 * question line they would split or reorder what the user reads.
 */
const DIRECTION = /[\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const control = (v: string) =>
  DIRECTION.test(v) ||
  [...v].some((c) => {
    const n = c.charCodeAt(0);
    return n < 0x20 || (n >= 0x7f && n <= 0x9f);
  });

const text = (v: unknown) =>
  typeof v === "string" && v.length > 0 && v.length <= MAX_VALUE_CHARS && !control(v)
    ? v
    : refuse("a value is not text within its cap");

/**
 * A kept name as RA15's filter leaves it: never one that reads as a credential's, an account's
 * or a person's (test 3), which a hand-written file could otherwise carry into the keep question.
 */
const keptName = (v: unknown) =>
  nameRefused(text(v)) ? refuse("a name the filter refuses") : text(v);

const headerName = (v: unknown) =>
  isHeaderName(v) && !browserSetsHeader(v) ? keptName(v) : refuse("not a header a recording keeps");

const headerValue = (v: unknown) =>
  text(v).length <= MAX_HEADER_VALUE ? text(v) : refuse("a header's value is too long");

const scalar = (v: unknown) =>
  typeof v === "string"
    ? text(v)
    : typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))
      ? v
      : refuse("a value is not a string, a number or a boolean");

function list(v: unknown, max: number) {
  if (!Array.isArray(v) || v.length > max) refuse("a list is too long or not a list");
  return v as unknown[];
}

function pair(v: unknown, n: number) {
  if (!Array.isArray(v) || v.length !== n) refuse("an entry is not of its length");
  return v as unknown[];
}

const ids = (v: unknown) => list(v, MAX_VALUE_IDS).map(text);

/** The values beside the shapes, held to what a recording keeps (behaviour 58). */
function readValues(v: unknown): WaitingValues {
  const o = exactly(v, ["headers", "defaults", "more"], ["scoped", "carried"]);
  const values: WaitingValues = {
    headers: list(o.headers, MAX_KEPT_HEADERS).map((p): [string, string] => {
      const [name, value] = pair(p, 2);
      return [headerName(name), headerValue(value)];
    }),
    defaults: list(o.defaults, MAX_KEPT_DEFAULTS).map((p): [string, string | number | boolean] => {
      const [name, value] = pair(p, 2);
      return [keptName(name), scalar(value)];
    }),
    more:
      Number.isSafeInteger(o.more) && (o.more as number) >= 0
        ? (o.more as number)
        : refuse("more is not a count"),
  };
  if (Object.hasOwn(o, "scoped")) {
    values.scoped = list(o.scoped, MAX_KEPT_DEFAULTS).map(
      (p): [string, string | number | boolean, string[]] => {
        const [name, value, of] = pair(p, 3);
        return [keptName(name), scalar(value), ids(of)];
      },
    );
  }
  if (Object.hasOwn(o, "carried")) {
    values.carried = list(o.carried, MAX_KEPT_DEFAULTS).map((p): [string, string[]] => {
      const [name, of] = pair(p, 2);
      return [keptName(name), ids(of)];
    });
  }
  return values;
}

/**
 * The file's text for a recording that waits: deterministic, so that the same recording is the
 * same file.
 */
export function waitingText(w: Waiting) {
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

/** Reads a recording that waits; `expired` once WAIT_MS passed after its stop. Never throws. */
export function readWaiting(raw: unknown, now: number): { waiting: Waiting } | { error: string } {
  try {
    if (typeof raw !== "string" || raw.length > MAX_WAITING_CHARS)
      refuse("not text within its cap");
    let value: unknown;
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
    return { error: (e as Error).message };
  }
}

/**
 * `:api remove <name>`'s question for a recording that was not kept (behaviour 14): a forget
 * cannot be undone, as moving a kept service's files aside can.
 */
export function forgetRecordingQuestion(name: string, operations: number) {
  const counted = `${operations} operation${operations === 1 ? "" : "s"}`;
  return `forget the recording ${name} (${counted}, not kept)? it cannot be brought back y/N`;
}
