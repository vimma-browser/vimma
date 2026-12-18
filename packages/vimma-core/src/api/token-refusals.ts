/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The tokens a reply with status 401 refused (docs/specs/agent-apis.md behaviour 63, decision
 * 55). Pure: the caller passes the time and announces the change of a service itself, and
 * services/ApiHost.sys.mts holds the one instance, since a mark holds across connections. Held
 * in memory only, so after a restart the next 401 sets it again; it holds no part of the token.
 */

import { TRIED_ID } from "./api-list.ts";

/** The origin the refused request went to and when the last 401 came. */
export type TokenRefusal = { origin: string; at: number };

/**
 * The key of a service's token: its name for a stored token, `tried:<name>` for a try's held in
 * memory, so that a try's refusal never shows on a kept service of the same name.
 */
export const tokenKey = (name: string, tried: boolean): string =>
  tried ? `${TRIED_ID}${name}` : name;

/** Each token's refusal, generation and notice said, by tokenKey. */
export class TokenRefusals {
  /** the refusals, by tokenKey; Maps, so that any name is a key, `__proto__` too */
  #refusals: Map<string, TokenRefusal> = new Map();
  /**
   * Each token's generation: bumped whenever the token is entered, forgotten, moved or ends, so
   * that a reply to a request sent with the token before cannot mark or clear the one after it
   * (review of behaviour 63).
   */
  #gens: Map<string, number> = new Map();
  /**
   * The generation whose refusal was said: the notice is said once for a token entered, so that
   * an agent cannot make Vimma repeat it by clearing the mark with a reply below 400 and setting
   * it again (review of behaviour 63).
   */
  #said: Map<string, number> = new Map();

  /** The generation of the token under `key`; taken before the token is read for a request. */
  gen(key: string): number {
    return this.#gens.get(key) ?? 0;
  }

  /**
   * A token entered, forgotten, moved or ended: its refusal goes, and a reply to a request sent
   * with it before says nothing about the one after.
   * @returns the kept service whose token changed, for the caller to announce after the mark is
   *   gone; null for a try's, which has no allowance
   */
  changed(key: string): string | null {
    this.#gens.set(key, this.gen(key) + 1);
    this.#refusals.delete(key);
    return key.startsWith(TRIED_ID) ? null : key;
  }

  /** The refusal of the token under `key`, to carry to another key (rename, keep). */
  refusal(key: string): TokenRefusal | undefined {
    return this.#refusals.get(key);
  }

  /**
   * When a 401 last refused the token under `key`, or null: only for the origin its service's
   * `base` names now.
   */
  refusedAt(key: string, origin: string): number | null {
    const r = this.#refusals.get(key);
    return r && r.origin === origin ? r.at : null;
  }

  /**
   * The same token now under `key` (`:api rename`, `:api keep`), after `changed(key)`: its
   * refusal moves with it, said already for the token's present generation.
   */
  carry(key: string, refusal: TokenRefusal | undefined): void {
    if (!refusal) return;
    this.#refusals.set(key, refusal);
    this.#said.set(key, this.gen(key));
  }

  /**
   * Notes the status of a reply to a request that carried the token under `key`, sent while the
   * token was of generation `gen`: a 401 marks it, and any status below 400 ends the mark; other
   * failures leave it, and a reply to an older token says nothing.
   * @returns whether to say the refusal: the first time for this token
   */
  note(key: string, origin: string, gen: number, status: number, now: number): boolean {
    if (gen !== this.gen(key)) return false;
    if (status === 401) {
      this.#refusals.set(key, { origin, at: now });
      if (this.#said.get(key) === gen) return false;
      this.#said.set(key, gen);
      return true;
    }
    if (status < 400 && this.refusedAt(key, origin) !== null) this.#refusals.delete(key);
    return false;
  }

  /** Every mark, generation and notice said forgotten, as a new session starts. */
  clear(): void {
    this.#refusals.clear();
    this.#gens.clear();
    this.#said.clear();
  }
}
