/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The agent APIs' indexes held in memory and their failure records (docs/specs/agent-apis.md
 * behaviour 65; docs/security/09-privacy-defaults.md P12). Pure: the caller passes the time,
 * reads and writes the disk cache and runs the sweep's timer, and services/ApiHost.sys.mts holds
 * the one instance, since an index serves every connection. Everything here is held in memory
 * only, so a restart starts without an index held and without a failure.
 */

import { IDLE_MS } from "./api-services.ts";

/** How long a failed download of a stale description is not tried again for an agent's call. */
export const RETRY_MS = 5 * 60 * 1000;

/** A failed download of a description: when, and why. */
export type Failure = { at: number; reason: string };

/** A service's failed fetch: the `spec` it was for, why, and since when (the first in a row). */
export type Problem = { spec: string; message: string; since: number };

/**
 * The indexes held, by cache key, the failed downloads, by cache key, and the failed fetches, by
 * service name; Maps, so that any key is one, `__proto__` too.
 */
export class IndexMemory<E> {
  /** each index held and the time of its last use */
  #held: Map<string, { entry: E; used: number }> = new Map();
  /** the last failed download of each description (P12, RETRY_MS) */
  #failed: Map<string, Failure> = new Map();
  /** the last failed fetch of each service, until one succeeds (behaviour 65) */
  #problems: Map<string, Problem> = new Map();

  /**
   * The index held for `key`, or null. `keep`: this is a use, so it is held for another IDLE_MS
   * from `now`; a look that does not keep it leaves its last use as it was.
   */
  held(key: string, now: number, keep: boolean): E | null {
    const m = this.#held.get(key);
    if (!m) return null;
    if (keep) m.used = now;
    return m.entry;
  }

  /** Holds `entry` for `key`, used at `now`, in place of any held before. */
  remember(key: string, entry: E, now: number): void {
    this.#held.set(key, { entry, used: now });
  }

  /**
   * Drops the indexes not used for IDLE_MS, and says which; `again`: one is still held, so the
   * caller sweeps again after IDLE_MS.
   */
  sweep(now: number): { forgotten: string[]; again: boolean } {
    const forgotten = [...this.#held].filter(([, m]) => now - m.used >= IDLE_MS).map(([k]) => k);
    for (const key of forgotten) this.#held.delete(key);
    return { forgotten, again: this.#held.size > 0 };
  }

  /** Drops the indexes whose key `kept` refuses (a service gone from apis/), and says which. */
  keepOnly(kept: (key: string) => boolean): string[] {
    const forgotten = [...this.#held.keys()].filter((key) => !kept(key));
    for (const key of forgotten) this.#held.delete(key);
    return forgotten;
  }

  /** Drops every index held, as a new session starts; the failures stay. */
  forget(): void {
    this.#held.clear();
  }

  /**
   * Why the last download for `key` failed, when it failed less than RETRY_MS before `now`, so
   * that a stale index is not downloaded again for each agent's call while its server fails;
   * else null.
   */
  recentFailure(key: string, now: number): string | null {
    const last = this.#failed.get(key);
    return last && now - last.at < RETRY_MS ? last.reason : null;
  }

  /** The download for `key` failed at `now`. */
  failed(key: string, reason: string, now: number): void {
    this.#failed.set(key, { at: now, reason });
  }

  /** The download for `key` succeeded: its failure is over. */
  succeeded(key: string): void {
    this.#failed.delete(key);
  }

  /** The failed fetch of `name`'s description, when it was for `spec` (the service's now). */
  problem(name: string, spec: string): Problem | null {
    const p = this.#problems.get(name);
    return p?.spec === spec ? p : null;
  }

  /**
   * A fetch of `name`'s description `spec` failed at `now`: kept with the time of the first
   * failure in a row of the same `spec`.
   */
  fail(name: string, spec: string, message: string, now: number): void {
    const was = this.problem(name, spec);
    this.#problems.set(name, { spec, message, since: was ? was.since : now });
  }

  /** A fetch of `name`'s description succeeded, or the service went: its failure is over. */
  solved(name: string): void {
    this.#problems.delete(name);
  }

  /** `from` was renamed `to`: its failure moves with it; with none, `to`'s stays as it was. */
  renamed(from: string, to: string): void {
    const problem = this.#problems.get(from);
    this.#problems.delete(from);
    if (problem) this.#problems.set(to, problem);
  }

  /** Drops the indexes held, the failed downloads and the failed fetches. */
  clear(): void {
    this.#held.clear();
    this.#failed.clear();
    this.#problems.clear();
  }
}
