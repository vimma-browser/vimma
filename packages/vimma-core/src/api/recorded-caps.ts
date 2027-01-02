/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The daily caps of a recorded service and the age warning of its description
 * (docs/specs/recorded-apis.md behaviours 31, 33 and 35). Pure: the caller passes the time and
 * the cap in force, and services/ApiHost.sys.mts holds the one instance, since a service's count
 * holds across connections, and keeps its text in the profile, since it holds across restarts.
 */

import { clockTime } from "./api-rate.ts";
import { AGE_WARNING_DAYS, describedAge } from "./recorded-description.ts";

/** The window of a daily cap. */
export const DAY_MS = 86_400_000;

/**
 * The most times of one kind a service keeps: the highest bound of `recorded_reads_per_day` and
 * `recorded_writes_per_day` (behaviour 34), so that the latest this many deny any cap in force.
 * `add` never passes a cap, but a profile file written by something else could hold more.
 */
const MAX_KEPT = 5000;

export type RecordedKind = "read" | "write";
/** epoch ms, ascending */
export type RecordedTimes = { reads: number[]; writes: number[] };

const KEYS: { readonly read: "recorded_reads_per_day"; readonly write: "recorded_writes_per_day" } =
  {
    read: "recorded_reads_per_day",
    write: "recorded_writes_per_day",
  };
const LIST: { readonly read: "reads"; readonly write: "writes" } = {
  read: "reads",
  write: "writes",
};
const PAGES = "use the site's pages";

/**
 * Finite times in the 24 hours before `now`, ascending, at most MAX_KEPT (the latest). A time
 * after `now`, left by a clock set back, is stamped `now`, so that it frees within a day.
 */
function pruned(list: unknown, now: number): number[] {
  // Stryker disable next-line ArrayDeclaration: every caller prunes or filters the list again
  if (!Array.isArray(list)) return [];
  return (
    list
      // Number.isFinite is false for anything that is not a number, without converting it.
      .filter((t) => Number.isFinite(t) && t > now - DAY_MS)
      .map((t) => Math.min(t, now))
      .sort((a, b) => a - b)
      .slice(-MAX_KEPT)
  );
}

/** Each recorded service's calls sent in the last 24 hours, by kind (behaviour 33). */
export class RecordedCounts {
  /** a Map, so that any name is a service, `__proto__` too */
  #times: Map<string, RecordedTimes> = new Map();

  /**
   * @param times  epoch ms, ascending
   */
  constructor(times: Record<string, { reads: number[]; writes: number[] }> = {}) {
    // Stryker disable next-line ArrayDeclaration: each list is pruned before it is read
    for (const [name, { reads = [], writes = [] }] of Object.entries(times)) {
      this.#times.set(name, {
        // Stryker disable next-line MethodExpression,ArithmeticOperator,ArrowFunction: pruned sorts
        reads: [...reads].sort((a, b) => a - b),
        // Stryker disable next-line MethodExpression,ArithmeticOperator,ArrowFunction: pruned sorts
        writes: [...writes].sort((a, b) => a - b),
      });
    }
  }

  /**
   * Whether `n` more calls of `kind` would pass `cap` in the 24 hours before `now`; null when they
   * fit. `cap` 0 refuses every call. Checked before anything is asked (behaviour 33).
   * @param cap  the `[mcp]` key in force when the call is made (behaviour 35)
   * @param n  more than one for a batch; less than one is read as one
   * @returns retryAfter in ms
   */
  over(
    service: string,
    kind: RecordedKind,
    now: number,
    cap: number,
    n = 1,
  ): { message: string; retryAfter: number } | null {
    n = Math.max(1, n);
    const recent = this.#recent(service, kind, now);
    if (recent.length + n <= cap) return null;
    const key = `[mcp] ${KEYS[kind]}`;
    if (cap === 0) {
      return {
        message: `${service} may make no recorded ${LIST[kind]} (${key} = 0): ${PAGES}`,
        retryAfter: DAY_MS,
      };
    }
    if (n > cap) {
      return {
        message:
          `${n} recorded ${LIST[kind]} of ${service} are more than its cap allows in 24 hours ` +
          `(at most ${cap}, ${key}): send fewer, or ${PAGES}`,
        retryAfter: DAY_MS,
      };
    }
    // The call whose leaving leaves room for the `n`: it exists, since `recent.length + n > cap`
    // and `n <= cap`; it is at most `now`, so the wait is at most a day.
    const leaving = recent[recent.length - cap + n - 1]!;
    const retryAfter = Math.max(1, leaving + DAY_MS - now);
    const calls = recent.length === 1 ? kind : LIST[kind];
    return {
      message:
        `${service} made ${recent.length} recorded ${calls} in the last 24 hours ` +
        `(at most ${cap}, ${key}): the next frees at ${clockTime(now + retryAfter)}. ` +
        "Use the site's pages meanwhile",
      retryAfter,
    };
  }

  /**
   * Counts `n` calls that were sent.
   */
  add(service: string, kind: RecordedKind, now: number, n = 1) {
    // Stryker disable next-line ArrayDeclaration: the list is pruned before it is kept
    const times = this.#times.get(service) ?? { reads: [], writes: [] };
    const list = LIST[kind];
    times[list] = pruned([...times[list], ...Array(Math.max(0, n)).fill(now)], now);
    this.#times.set(service, times);
  }

  /**
   * Takes back one call of `kind` counted at `at` (`add`'s time): the host counts a call as it
   * passes the cap, before it is sent, so that calls made at the same time cannot all fit, and
   * takes it back when nothing was sent after all.
   */
  remove(service: string, kind: RecordedKind, at: number) {
    const times = this.#times.get(service);
    if (!times) return;
    const list = times[LIST[kind]];
    const i = list.lastIndexOf(at);
    if (i >= 0) list.splice(i, 1);
  }

  /**
   * A service's calls of `kind` in the 24 hours before `now`, kept pruned. A call stamped after
   * `now` by a clock set back is stamped `now` here and stays so, so that it frees within a day
   * of the first time it is seen, as the refusal said.
   */
  #recent(service: string, kind: RecordedKind, now: number) {
    const times = this.#times.get(service);
    if (!times) return [];
    times[LIST[kind]] = pruned(times[LIST[kind]], now);
    return times[LIST[kind]];
  }

  forget(service: string) {
    this.#times.delete(service);
  }

  /**
   * What the profile keeps: times only, pruned to 24 hours, services in name order.
   */
  text(now: number) {
    const out: Record<string, RecordedTimes> = Object.create(null);
    for (const name of [...this.#times.keys()].sort()) {
      const t = this.#times.get(name)!;
      const kept = { reads: pruned(t.reads, now), writes: pruned(t.writes, now) };
      if (kept.reads.length || kept.writes.length) out[name] = kept;
    }
    return JSON.stringify(out);
  }

  /**
   * Tolerant: anything unreadable is an empty count.
   */
  static read(text: string, now: number): RecordedCounts {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      // Unreadable text leaves `value` undefined, which counts nothing below.
    }
    const times: Record<string, RecordedTimes> = Object.create(null);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [name, entry] of Object.entries(value)) {
        if (!entry) continue;
        // A service without a call in the last 24 hours is kept empty: every count prunes again,
        // and text() leaves it out.
        times[name] = { reads: pruned(entry.reads, now), writes: pruned(entry.writes, now) };
      }
    }
    return new RecordedCounts(times);
  }
}

/**
 * `recorded 34 days ago; record it again with :api record shop`, or null at 30 days or under, for
 * a day in the future, and for a day that is not one (behaviour 31).
 * @param name  the service's name, as agent-apis behaviour 2 allows it
 * @param recordedDay  the description's `recorded`, `YYYY-MM-DD`
 * @param today  the local day, `YYYY-MM-DD`
 */
export function ageWarning(name: string, recordedDay: string, today: string): string | null {
  // describedAge is 0 for a day in the future and for one it cannot read.
  const days = describedAge({ recorded: recordedDay }, today);
  return days > AGE_WARNING_DAYS
    ? `recorded ${days} days ago; record it again with :api record ${name}`
    : null;
}
