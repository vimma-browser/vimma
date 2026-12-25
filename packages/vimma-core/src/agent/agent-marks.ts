/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Which agent tabs an agent acts in (docs/specs/agent-browser-parity.md behaviour 13, P11, P25):
 * a tab is marked while a call of an agent acts in it and for AGENT_MARK_MS after, so that the
 * user sees where an agent works, and who. The host draws the mark in the tab line and the status
 * bar, outside the page; the times are given, so nothing here reads a clock.
 */
import { AGENT_GLYPH } from "./agent.ts";

/** How long a tab keeps the mark after the last call that acted in it ended (behaviour 13). */
export const AGENT_MARK_MS = 3000;

/**
 * A tab's mark: how many calls of each agent act in it, most recent first, the agent that acted
 * there last, and until when it stays once none acts.
 */
type Mark = { acting: Map<string, number>; last: string; until: number };

/**
 * The marked tabs, by a key of the host's (its tab). `enter` and `leave` bracket a call that acts
 * in the tab; `touch` marks one for AGENT_MARK_MS only.
 */
export class AgentMarks<K> {
  #marks: Map<K, Mark> = new Map();

  #mark(key: K, who: string): Mark {
    const mark = this.#marks.get(key) ?? { acting: new Map(), last: who, until: 0 };
    this.#marks.set(key, mark);
    return mark;
  }

  /** A call of agent `who` starts to act in `key`'s tab. */
  enter(key: K, who: string) {
    const mark = this.#mark(key, who);
    const n = mark.acting.get(who) ?? 0;
    // Re-inserted, so the agent that entered last comes last in the map's order.
    mark.acting.delete(who);
    mark.acting.set(who, n + 1);
    mark.last = who;
  }

  /** A call of `who` that entered `key`'s tab ended at `now`: the mark stays AGENT_MARK_MS. */
  leave(key: K, who: string, now: number) {
    const mark = this.#marks.get(key);
    const n = mark?.acting.get(who);
    if (!mark || !n) return;
    if (n > 1) mark.acting.set(who, n - 1);
    else mark.acting.delete(who);
    // Named next: the agent that entered last of those still acting, else the one that left last.
    mark.last = [...mark.acting.keys()].at(-1) ?? who;
    mark.until = Math.max(mark.until, now + AGENT_MARK_MS);
  }

  /** Agent `who` acted in `key`'s tab at `now` without entering it first. */
  touch(key: K, who: string, now: number) {
    const mark = this.#mark(key, who);
    mark.last = who;
    mark.until = Math.max(mark.until, now + AGENT_MARK_MS);
  }

  /** The agent that acts in `key`'s tab at `now`, or acted there last, or null when unmarked. */
  who(key: K, now: number): string | null {
    const mark = this.#marks.get(key);
    if (!mark) return null;
    // An agent that still acts is named before one whose call ended, so a short call of
    // another agent cannot take the name of one at work.
    const acting = [...mark.acting.keys()].at(-1);
    if (acting !== undefined) return mark.acting.has(mark.last) ? mark.last : acting;
    return now < mark.until ? mark.last : null;
  }

  /** The tabs marked at `now`. */
  keys(now: number): K[] {
    return [...this.#marks.keys()].filter((key) => this.who(key, now) !== null);
  }

  /**
   * Drops the marks that ended by `now`.
   * @returns when the next mark ends, or null when none waits only for its time to end
   */
  sweep(now: number): number | null {
    let next: number | null = null;
    for (const [key, mark] of this.#marks) {
      if (mark.acting.size) continue;
      if (now >= mark.until) this.#marks.delete(key);
      else next = next === null ? mark.until : Math.min(next, mark.until);
    }
    return next;
  }

  /** Forgets `key`'s tab (it closed). */
  drop(key: K) {
    this.#marks.delete(key);
  }
}

/**
 * The status bar's words for the tab the window shows: `◇ claude-code working here`. The name is
 * in first-strong isolates, so a right-to-left name never reorders the words after it.
 */
export function agentHereText(who: string): string {
  return `${AGENT_GLYPH} \u2068${who}\u2069 working here`;
}
