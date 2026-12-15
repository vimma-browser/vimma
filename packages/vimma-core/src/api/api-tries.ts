/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The agent APIs' tries and widenings (docs/specs/agent-apis.md behaviours 31, 37, 45 and 55,
 * decision 48; docs/specs/recorded-apis.md behaviours 18 and 19), the names that renames hold
 * (behaviour 75) and the count of `:mcp revoke`s (decision 36). Pure: the caller passes the kept
 * service that a name reads as now, and announces each ended try itself (its token's change and
 * the removed-service listeners), so services/ApiHost.sys.mts holds the one instance, since a
 * try of `:api add` serves every connection. Held in memory only: a restart ends every try.
 */

import type { ConnId } from "../agent/agent.ts";

/**
 * A tried service (behaviour 31): held in memory for `owner` alone, or for every connection
 * when `owner` is null (a try of `:api add`), until Vimma quits. `by`: what `:api` calls the one
 * who tried it; `ended`: ended by its connection, `:api drop` or `:mcp revoke`, and kept only so
 * that `:api keep` can still write it. `token`: the token the user typed for a try of `:api add`,
 * with its dates, held here alone until the try ends or `:api keep` stores it (behaviour 45);
 * never an agent's. A try of a recorded proposal holds the seen list's `description` it was
 * approved from (recorded-apis behaviour 18), which `:api keep` writes beside its file.
 */
export type Try<S, E, D> = {
  service: S;
  entry: E;
  owner: ConnId | null;
  by: string;
  ended: boolean;
  proposed: boolean;
  token: string | null;
  dates: { expires: string | null } | null;
  description?: D;
};

/** What a new try is started with: it runs, without a token. */
export type NewTry<S, E, D> = Omit<Try<S, E, D>, "ended" | "token" | "dates">;

/**
 * A kept service an agent widened (behaviours 37 and 55, decision 48): the service as its file
 * read when the user answered `t` (`base`), the widened one, in force for `owner` alone while the
 * file still reads as `base`, what `:api` calls that agent, and whether the widening ended (it is
 * then kept until Vimma quits only so that `:api keep` can still write it). An agent's own try is
 * widened in place instead (its Try's service), since it has no file.
 */
export type Widened<S> = { base: S; service: S; owner: ConnId; by: string; ended: boolean };

/**
 * Every try and widening by name, the names renames hold, and the count of `:mcp revoke`s.
 * @template S  a service; `same(now, asked)` says whether the kept service `now` still reads as
 *   `asked`
 */
export class ApiTries<S, E, D> {
  /** every try, by name; Maps, so that any name is a key, `__proto__` too */
  #tries: Map<string, Try<S, E, D>> = new Map();
  /** at most one widening a kept service, by name */
  #widenings: Map<string, Widened<S>> = new Map();
  /**
   * The new names of the renames that run (behaviour 75): taken for a proposal, a try and
   * `:api add` until the folder is read again, so that none starts under a name a rename is
   * moving a file to.
   */
  #renaming: Set<string> = new Set();
  /**
   * Bumped by `:mcp revoke`: a try whose download began before a revoke is not started after it
   * (decision 36, review of Delivery 10).
   */
  #revokes = 0;
  #same: (now: S | null, asked: S) => boolean;

  constructor(same: (now: S | null, asked: S) => boolean) {
    this.#same = same;
  }

  /** How many `:mcp revoke`s there were: taken when a download or a question begins. */
  get revision(): number {
    return this.#revokes;
  }

  /** Whether a `:mcp revoke` came since `revision` was taken. */
  revokedSince(revision: number): boolean {
    return this.#revokes !== revision;
  }

  /** `:mcp revoke`: a try whose download or question began before it is not started after it. */
  revoke(): void {
    this.#revokes++;
  }

  /** The try named `name`, running or ended. */
  get(name: string): Try<S, E, D> | undefined {
    return this.#tries.get(name);
  }

  /** Whether a try named `name`, running or ended, is held. */
  has(name: string): boolean {
    return this.#tries.has(name);
  }

  /** The names of the tries, running or ended, in the order they started. */
  names(): string[] {
    return [...this.#tries.keys()];
  }

  /** The tries, running or ended, by name, in the order they started. */
  entries(): [string, Try<S, E, D>][] {
    return [...this.#tries];
  }

  /** The names of the tries that run, which no new proposal, try or `:api add` may take. */
  running(): string[] {
    return [...this.#tries].flatMap(([name, t]) => (t.ended ? [] : [name]));
  }

  /** Starts a try of `name`, in place of any try of that name before it. */
  start(name: string, t: NewTry<S, E, D>): Try<S, E, D> {
    const started = { ...t, ended: false, token: null, dates: null };
    this.#tries.set(name, started);
    return started;
  }

  /**
   * The try named `name` that `owner` sees: one that has not ended and is its own or every
   * connection's. A kept service of that name comes first wherever the caller looks both up.
   */
  live(name: string, owner: ConnId | null): Try<S, E, D> | null {
    const t = this.#tries.get(name);
    return t && !t.ended && (t.owner === null || t.owner === owner) ? t : null;
  }

  /**
   * Whether a try of `name` that runs, other than `keeping` (the one `:api keep` writes), holds
   * the name, so that no file is written in its place (review of Delivery 10).
   */
  holds(name: string, keeping?: Try<S, E, D>): boolean {
    const running = this.#tries.get(name);
    return !!running && !running.ended && running !== keeping;
  }

  /**
   * Whether `t`, an agent's try a widening's question was asked over, is still the try of `name`,
   * runs, is `owner`'s and holds the service `current` the question counted from.
   */
  unchanged(name: string, t: Try<S, E, D>, owner: ConnId, current: S | null): boolean {
    return this.#tries.get(name) === t && !t.ended && t.owner === owner && t.service === current;
  }

  /** An agent's try widened in place, or a try of `:api add` that now signs in. */
  reshape(t: Try<S, E, D>, service: S): void {
    t.service = service;
  }

  /**
   * The token typed for a try of `:api add` (behaviour 45), held until the try ends; never by an
   * ended try, whose token went with it.
   */
  holdToken(t: Try<S, E, D>, token: string, expires: string | null): void {
    if (t.ended) return;
    t.token = token;
    t.dates = { expires };
  }

  /**
   * `:api token <name> --forget`: the token held for the try of `name` goes.
   * @returns whether one was held
   */
  dropToken(name: string): boolean {
    const t = this.#tries.get(name);
    if (!t?.token) return false;
    t.token = null;
    t.dates = null;
    return true;
  }

  /**
   * The try `t` forgotten once a file holds it (`:api keep`), only while it is still the try of
   * `name`: an ended try's name is free, and another try may have taken it meanwhile.
   * @returns whether it was forgotten
   */
  forget(name: string, t: Try<S, E, D>): boolean {
    if (this.#tries.get(name) !== t) return false;
    this.#tries.delete(name);
    return true;
  }

  /**
   * Ends the running tries `which` picks (behaviour 31), one at a time: each is marked ended and
   * its token goes (behaviour 45) before `announce` is called with its name (the token's change,
   * the removed-service listeners), and before the next one ends.
   * @returns how many ended
   */
  end(which: (t: Try<S, E, D>) => boolean, announce: (name: string) => void): number {
    let n = 0;
    for (const [name, t] of this.#tries) {
      if (t.ended || !which(t)) continue;
      t.ended = true;
      t.token = null;
      t.dates = null;
      n++;
      announce(name);
    }
    return n;
  }

  /** The widening of the kept service `name`, running or ended, from any version of its file. */
  widening(name: string): Widened<S> | undefined {
    return this.#widenings.get(name);
  }

  /**
   * The widening of `name` in force for `owner` (behaviour 55): one that has not ended, is
   * `owner`'s, and was made from the file as it reads now (`kept`).
   */
  liveWidening(name: string, owner: ConnId | null, kept: S | null): Widened<S> | null {
    const w = this.#widenings.get(name);
    return w && !w.ended && w.owner === owner && this.#same(kept, w.base) ? w : null;
  }

  /**
   * The widening of `name` that `:api` and `:api keep` see: running or ended, made from the file
   * as it reads now (`kept`); one made from an older version of the file is no longer anyone's.
   */
  widenedFile(name: string, kept: S | null): Widened<S> | null {
    const w = this.#widenings.get(name);
    return w && this.#same(kept, w.base) ? w : null;
  }

  /**
   * Whether another agent than `owner` widens the file of `name` now, as it reads (`kept`): one
   * agent's widening of a file at a time (behaviour 55).
   */
  widenedByOther(name: string, owner: ConnId | null, kept: S): boolean {
    const other = this.#widenings.get(name);
    return !!other && !other.ended && other.owner !== owner && this.#same(kept, other.base);
  }

  /** `t` on a widening of the kept file `name`: it runs, in place of any widening before it. */
  widen(name: string, w: Omit<Widened<S>, "ended">): void {
    this.#widenings.set(name, { ...w, ended: false });
  }

  /** The widening of `name` forgotten, whichever it is (a new recording replaced the file). */
  forgetWidening(name: string): void {
    this.#widenings.delete(name);
  }

  /**
   * The widening `w` forgotten once a file holds it (`:api keep`, `k`), only while it is still
   * the one of `name`: another may have taken its place meanwhile.
   */
  forgetWideningIf(name: string, w: Widened<S>): void {
    if (this.#widenings.get(name) === w) this.#widenings.delete(name);
  }

  /**
   * The folder was read: a widening whose file no longer reads as its `base` (`kept(name)`, an
   * edit, a removal, a rename) is forgotten for good, so that the file put back later does not
   * bring it back unasked (review of Delivery 11).
   */
  forgetChanged(kept: (name: string) => S | null): void {
    for (const [name, w] of this.#widenings) {
      if (!this.#same(kept(name), w.base)) this.#widenings.delete(name);
    }
  }

  /**
   * Ends the running widenings `which` picks (behaviour 55), as a try ends.
   * @returns how many ended
   */
  endWidenings(which: (w: Widened<S>) => boolean): number {
    let n = 0;
    for (const w of this.#widenings.values()) {
      if (w.ended || !which(w)) continue;
      w.ended = true;
      n++;
    }
    return n;
  }

  /** Whether a rename is moving a file to `to` now (behaviour 75). */
  renaming(to: string): boolean {
    return this.#renaming.has(to);
  }

  /** The new names of the renames that run, taken for a proposal, a try and `:api add`. */
  renames(): string[] {
    return [...this.#renaming];
  }

  /** A rename to `to` begins: the name is held until it ends. */
  beginRename(to: string): void {
    this.#renaming.add(to);
  }

  /** The rename to `to` ended. */
  endRename(to: string): void {
    this.#renaming.delete(to);
  }

  /** Every try and widening forgotten, as at a restart; renames and revokes are left alone. */
  clear(): void {
    this.#tries.clear();
    this.#widenings.clear();
  }
}
