/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The recorded services' stale marks and run counts (docs/specs/recorded-apis.md behaviours 29
 * and 30; docs/security/23-recorded-apis.md RA11 and RA13). Pure: the caller reads and writes
 * the marks' file, works out each description's key (a hash of its text) and each reply's step
 * (recorded-drift.ts driftStep), and services/ApiHost.sys.mts holds the one instance, since a
 * mark holds across connections. The marks are kept in a file so that they hold across
 * restarts; the runs are in memory only, so a restart starts each count again.
 */

import { isServiceName } from "../config/apis-file.ts";

/** A service's stale ids, under the key of the description they were marked for. */
type Mark = { description: string; ids: Set<string> };

/** The key of a run: a service's name, its description's key and the operation's id. */
const runKey = (name: string, described: string, id: string) => `${name}\n${described}\n${id}`;

/** The marks' order in their file, by name. */
// Stryker disable next-line EqualityOperator: a Map's keys, the names, are never equal
const byName = ([a]: [string, Mark], [b]: [string, Mark]) => (a < b ? -1 : 1);

/** Each recorded service's stale marks and each operation's run of replies of another class. */
export class StaleMarks {
  /** stale ids, by service; Maps, so that any name is a key */
  #marks: Map<string, Mark> = new Map();
  /** replies of another status class in a row, by runKey */
  #runs: Map<string, number> = new Map();

  /**
   * Adds the marks of the file's `text`, each service's replacing the one in memory; anything
   * unreadable is none.
   */
  read(text: string): void {
    let raw: Record<string, { description?: unknown; ids?: unknown } | null> | null = null;
    try {
      raw = JSON.parse(text);
    } catch {
      // Unreadable: no marks.
    }
    // A number's or a boolean's entries are none, and a string's or an array's are keyed by
    // index, which is never a service's name.
    for (const [name, v] of Object.entries(raw ?? {})) {
      if (!isServiceName(name) || typeof v?.description !== "string") continue;
      if (!Array.isArray(v.ids)) continue;
      const ids = v.ids.filter((id: unknown) => typeof id === "string");
      this.#marks.set(name, { description: v.description, ids: new Set(ids) });
    }
  }

  /** The marks' file: the services with a stale id, sorted, each with its ids sorted. */
  text(): string {
    return JSON.stringify(
      Object.fromEntries(
        [...this.#marks]
          .filter(([, m]) => m.ids.size)
          .sort(byName)
          .map(([name, m]) => [name, { description: m.description, ids: [...m.ids].sort() }]),
      ),
    );
  }

  /**
   * The stale ids of `name` under the description whose key is `described`; a mark made under
   * another description (an older recording) is none.
   */
  of(name: string, described: string): ReadonlySet<string> {
    const m = this.#marks.get(name);
    return m && m.description === described ? m.ids : new Set();
  }

  /** The replies of another status class in a row to the operation `id`. */
  run(name: string, described: string, id: string): number {
    return this.#runs.get(runKey(name, described, id)) ?? 0;
  }

  /** Sets the run of the operation `id`, as driftStep returned it; 0 starts it again. */
  setRun(name: string, described: string, id: string, run: number): void {
    const key = runKey(name, described, id);
    // Stryker disable next-line ConditionalExpression: a run kept at 0 reads as none; deleting
    // it keeps the map to the runs under way
    if (run) this.#runs.set(key, run);
    else this.#runs.delete(key);
  }

  /**
   * Marks the operation `id` stale under the description `described` and ends its run; a mark of
   * another description goes.
   */
  mark(name: string, described: string, id: string): void {
    this.#runs.delete(runKey(name, described, id));
    const m = this.#marks.get(name);
    if (m && m.description === described) m.ids.add(id);
    else this.#marks.set(name, { description: described, ids: new Set([id]) });
  }

  /**
   * A new recording of `name` is in force (RA13): what it did not see (`unseen`) keeps its mark
   * and its run under the new description `to`, since its shape is the same; every other mark
   * and run of the service ends. `from` is the key of the description it replaced.
   * @returns the ids still stale, in the order they were marked
   */
  renew(name: string, from: string, to: string, unseen: readonly string[]): string[] {
    const still = [...this.of(name, from)].filter((id) => unseen.includes(id));
    // Stryker disable next-line ConditionalExpression: a mark with no ids is none, to of() and
    // text(); deleting it keeps the map to the services marked
    if (still.length) this.#marks.set(name, { description: to, ids: new Set(still) });
    else this.#marks.delete(name);
    for (const [key, run] of [...this.#runs]) {
      if (!key.startsWith(`${name}\n`)) continue;
      this.#runs.delete(key);
      const [, was, id] = key.split("\n");
      // Stryker disable next-line ConditionalExpression: a key always has three parts, since
      // no service name, description key or operation id holds a line break
      if (was === from && id !== undefined && unseen.includes(id)) {
        this.#runs.set(runKey(name, to, id), run);
      }
    }
    return still;
  }

  /** Forgets every mark and run. */
  clear(): void {
    this.#marks.clear();
    this.#runs.clear();
  }
}
