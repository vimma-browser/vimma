/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent tab mark (docs/specs/agent-browser-parity.md behaviour 13, P11, P25): which agent
// tabs a call of an agent acts in, for the tab line and the status bar of every window, which
// draw it outside the page. ctl/agent-commands.mts brackets each call: a tab is marked once the
// gate lets the call act there (a question that waits marks nothing), and stays marked
// AGENT_MARK_MS after the call ends. Only counts and the agent's name are kept, never page text.

import { AgentMarks } from "../core/agent-marks.mjs";

const lazy = {} as Lazy<"clearTimeout" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

type Tab = MozTabbrowserTab;

const marks = new AgentMarks<Tab>();
/**
 * The tabs each call in flight acts in, and the agent named, by its connection's state and its
 * request id, which the control socket keeps unique among a connection's requests in flight.
 */
const calls: WeakMap<object, Map<number, Map<Tab, string>>> = new WeakMap();
/** Tabs whose close drops their mark. */
const watched: WeakSet<Tab> = new WeakSet();
const listeners: Set<() => void> = new Set();
/** The redraw when the next mark ends. */
let timer: number | null = null;

/** Drops the ended marks, arms the redraw for the next to end, and tells the windows. */
function changed() {
  if (timer !== null) lazy.clearTimeout(timer);
  timer = null;
  const next = marks.sweep(Date.now());
  // A little after the end, so that the redraw finds it ended.
  if (next !== null) {
    timer = lazy.setTimeout(
      () => {
        timer = null;
        changed();
      },
      Math.max(0, next - Date.now()) + 20,
    );
  }
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error("vimma: agent mark listener failed", e);
    }
  }
}

/** A closed tab takes its mark with it. */
function watch(tab: Tab) {
  if (watched.has(tab)) return;
  watched.add(tab);
  tab.addEventListener(
    "TabClose",
    () => {
      marks.drop(tab);
      changed();
    },
    { once: true },
  );
}

export const AgentTabMarks = {
  /**
   * The call `rid` of the connection whose state is `call` acts in `tab` from now until `ended`;
   * without an id, the tab is marked for AGENT_MARK_MS only.
   * @param who  the agent, as core actingName names it
   */
  acting(call: object, rid: number | undefined, tab: Tab, who: string) {
    if (tab.closing) return;
    watch(tab);
    if (rid === undefined) {
      marks.touch(tab, who, Date.now());
    } else {
      let byId = calls.get(call);
      if (!byId) calls.set(call, (byId = new Map()));
      let tabs = byId.get(rid);
      if (!tabs) byId.set(rid, (tabs = new Map()));
      // A call that asks again for the same tab (a step of it) is one call there.
      if (tabs.has(tab)) return;
      tabs.set(tab, who);
      marks.enter(tab, who);
    }
    changed();
  },

  /** The call ended, however: its tabs keep the mark AGENT_MARK_MS. */
  ended(call: object, rid: number | undefined) {
    if (rid === undefined) return;
    const byId = calls.get(call);
    const tabs = byId?.get(rid);
    if (!tabs) return;
    byId?.delete(rid);
    const now = Date.now();
    for (const [tab, who] of tabs) marks.leave(tab, who, now);
    changed();
  },

  /** The agent that acts in `tab`, or did in the last AGENT_MARK_MS, or null. */
  who(tab: Tab | null | undefined): string | null {
    if (!tab || tab.closing) return null;
    return marks.who(tab, Date.now());
  },

  /** The marked tabs. */
  tabs(): Tab[] {
    return marks.keys(Date.now()).filter((tab) => !tab.closing);
  },

  /** @param fn  told when a mark starts or ends */
  addListener(fn: () => void) {
    listeners.add(fn);
  },

  removeListener(fn: () => void) {
    listeners.delete(fn);
  },
};
