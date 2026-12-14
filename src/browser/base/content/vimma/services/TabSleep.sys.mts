/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Tabs nobody has looked at for `[tabs] sleep_after` minutes go to sleep through Firefox's own
// discard (docs/specs/tab-sleep.md). One check every few minutes walks every tab; core's
// planSleep decides, this module gathers the facts and calls Firefox. It also runs Firefox's
// own low-memory unloader from `[tabs] sleep_on_low_memory` and keeps it off the tabs the check
// protects that it does not know about (decision 21).

import { SLEEP_CHECK_MS, WAKE_AT_ONCE, planSleep } from "../core/tabsleep.mjs";

import type { SleepMode, SleepOutcome, SleepTab } from "../core/tabsleep.mjs";

type LazyName =
  | "PrivateBrowsingUtils"
  | "webrtcUI"
  | "setInterval"
  | "clearInterval"
  | "setTimeout"
  | "clearTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  webrtcUI: "resource:///modules/webrtcUI.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How often the check runs, in ms; tests shorten it (decision 20). */
export const CHECK_PREF = "vimma.tabs.sleepCheckMs";
/** Firefox's low-memory unloader, read at each low-memory signal (TabUnloader.sys.mjs). */
export const UNLOAD_PREF = "browser.tabs.unloadOnLowMemory";

export type Tab = MozTabbrowserTab;

/**
 * What TabSleep reads of higher layers, which services/ does not import (ADR-026): vimma.js
 * hands over their module singletons once.
 */
export type TabSleepDeps = {
  /** the config in force (null before the first read) */
  configHost: {
    readonly config: {
      tabs: { sleepAfter: number; sleepOnLowMemory: boolean };
      sites: readonly { match: string; sleep: boolean }[];
    } | null;
  };
  /** notified after each config read */
  configTopic: string;
  /** whether an agent connection is open, and a call when that changes */
  mcp: { readonly agentConnected: boolean; watchAgentConnected(fn: () => void): () => void };
  /**
   * whether a container is the agent workspace's, its conversations' included
   * (docs/specs/agent-chat-v2.md V22)
   */
  workspaces: { isAgentContainer(userContextId: number | null | undefined): boolean };
  /** the panes of the split each window shows, and a call after each change of them */
  panes: {
    get(win: BrowserWindow): { readonly shownTabs: Tab[] } | undefined;
    watch(win: BrowserWindow, fn: () => void): () => void;
  };
};

/** @param tab  in one of the agent workspace's containers */
function isAgentTab(d: TabSleepDeps, tab: Tab) {
  return d.workspaces.isAgentContainer(tab.userContextId);
}

const shownTabs = (d: TabSleepDeps, win: BrowserWindow) => d.panes.get(win)?.shownTabs ?? [];

let deps: TabSleepDeps | null = null;
let timer: number | null = null;
let checks = 0;
/**
 * When a check last found each tab on screen (decision 4): a pane watched without focus keeps
 * its `lastAccessed` from when focus left it. In memory only.
 */
const seenOnScreen: WeakMap<Tab, number> = new WeakMap();

/**
 * The browsers' permanent keys of the tabs this module marked `undiscardable`, so that it never
 * clears a mark an add-on set (`autoDiscardable: false`, ext-tabs.js). The key, not the tab:
 * Firefox moves both the key and the attribute to the new tab when a tab changes window
 * (Tabbrowser.sys.mjs, swapBrowsersAndCloseOther), and keeps the key through a discard.
 */
const marked: WeakSet<object> = new WeakSet();

/** The tabs `:wake` has still to load, oldest first, and how many are loading now. */
const wakeQueue: { win: BrowserWindow; tab: Tab }[] = [];
let waking = 0;
/**
 * The tabs loading now: a tab keeps `pending` until its restore starts, and must not be queued
 * or discarded again meanwhile.
 */
const loadingNow: WeakSet<Tab> = new WeakSet();

/**
 * How long one woken tab holds its place in the queue at most: a page that never finishes
 * loading must not keep the rest asleep.
 */
const WAKE_WAIT_MS = 30_000;

/**
 * Loads sleeping `tab` as selecting it would, restored from its session (its history, scroll
 * position and form text) rather than loaded again by URL: its browser inserted and reloaded in
 * the same tick. Inserting it makes SessionStore restore the history and ask the content process
 * to set the restore up; SessionStore listens for the reload once that reply is back, which on
 * one IPC channel is before the reload is reported, and its onHistoryReload restores the tab
 * with its form text and scroll position (SessionStore.sys.mjs, #restoreHistory). A reload once
 * that restore is set up, as Firefox's lazy browser waits for (`SSTabRestoring`,
 * Tabbrowser.sys.mjs, #createLazyBrowser), loads the page in its new process without
 * SessionStore: the scroll position and form text are lost and the tab stays pending. So a
 * browser given but not restored (a split's lazy pane) goes back to lazy first; PaneView may
 * give a pane on screen its browser again in the same tick (split/PaneView.mts, #wake), which is
 * the same insert followed by the reload. Resolves once the restore is done, the tab closed, or
 * WAKE_WAIT_MS passed.
 */
function wakeOne(win: BrowserWindow, tab: Tab): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      tab.removeEventListener("SSTabRestored", done);
      tab.removeEventListener("TabClose", done);
      lazy.clearTimeout(timer);
      loadingNow.delete(tab);
      resolve();
    };
    loadingNow.add(tab);
    tab.addEventListener("SSTabRestored", done);
    tab.addEventListener("TabClose", done);
    const timer = lazy.setTimeout(done, WAKE_WAIT_MS);
    try {
      // Refused: selected meanwhile, or a dialog over it; either way not this queue's to load.
      if (tab.linkedPanel && !win.gBrowser.discardBrowser(tab, false)) return done();
      if (!tab.linkedPanel) win.gBrowser.insertBrowser(tab);
      tab.linkedBrowser.reload();
    } catch (e) {
      console.error("vimma: wake", e);
      done();
    }
  });
}

/** Starts the queue's next tabs while fewer than WAKE_AT_ONCE load. */
function pumpWake() {
  while (waking < WAKE_AT_ONCE && wakeQueue.length) {
    const { win, tab } = wakeQueue.shift() as { win: BrowserWindow; tab: Tab };
    // Closed, or selected (and so loaded) meanwhile.
    if (win.closed || tab.closing || !tab.parentNode || !tabAsleep(tab) || loadingNow.has(tab)) {
      continue;
    }
    waking++;
    void wakeOne(win, tab).then(() => {
      waking--;
      pumpWake();
    });
  }
}

/** Whether `[tabs] sleep_on_low_memory` asks for Firefox's low-memory unloader (decision 21). */
function configUnloads() {
  return !!deps && (deps.configHost.config?.tabs.sleepOnLowMemory ?? true);
}

/**
 * Whether the unloader runs, whoever turned it on: a value set in about:config beats the
 * config's default-branch one, and the marks must follow the unloader that runs.
 */
function lowMemoryOn() {
  return !!deps && Services.prefs.getBoolPref(UNLOAD_PREF, false);
}

/**
 * Sets Firefox's unloader pref from `[tabs] sleep_on_low_memory`, on the default branch: nothing
 * is written to prefs.js, and a value set in about:config still wins.
 */
function applyUnloadPref() {
  const value = configUnloads();
  const defaults = Services.prefs.getDefaultBranch("");
  if (defaults.getBoolPref(UNLOAD_PREF, false) !== value) defaults.setBoolPref(UNLOAD_PREF, value);
}

/**
 * Sets or clears this module's `undiscardable` mark on `tab`; a mark it did not set stays.
 */
function mark(tab: Tab, want: boolean) {
  const key = tab.permanentKey;
  if (!key) return;
  if (want && !tab.undiscardable) {
    tab.undiscardable = true;
    marked.add(key);
  } else if (!want && marked.has(key)) {
    marked.delete(key);
    tab.undiscardable = false;
  }
}

/**
 * Keeps `undiscardable`, which Firefox's unloader honours (TabUnloader.sys.mjs,
 * isNonDiscardable), on the tabs of `win` that the unloader would otherwise take: every pane of
 * the split on screen, which PaneView would reload at once, and the agent workspace's tabs
 * while an agent is connected, whose ids the agent holds (decisions 5, 8 and 21). The selected
 * tab needs no mark; the unloader skips it.
 */
function markWindow(win: BrowserWindow) {
  const d = deps;
  if (!d || win.closed || !win.gBrowser) return;
  const on = lowMemoryOn();
  const shown = new Set(on ? shownTabs(d, win) : []);
  const agents = on && d.mcp.agentConnected;
  for (const tab of win.gBrowser.tabs as Tab[]) {
    mark(tab, shown.has(tab) || (agents && isAgentTab(d, tab)));
  }
}

function markAll() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) markWindow(win);
}

/** The config changed: the check's interval, the pref and the marks. */
function refresh() {
  update();
  applyUnloadPref();
  markAll();
}

/**
 * Whether the tab has no loaded page: Firefox's lazy tab, with no browser or one still to
 * restore, whoever left it so (a restart, this module or Firefox's unloader; decision 16).
 * Reads attributes only, so it never inserts the browser.
 */
export const tabAsleep = (tab: Tab) => !tab.linkedPanel || tab.hasAttribute("pending");

/** The limit in force, in ms; 0 when the check is off or nothing is known yet. */
function sleepAfterMs() {
  if (!deps) return 0;
  const minutes = deps.configHost.config?.tabs.sleepAfter ?? 0;
  return minutes * 60_000;
}

/** Starts or stops the interval to match `sleep_after` (decision 13). */
function update() {
  const want = sleepAfterMs() > 0;
  if (!want && timer !== null) {
    lazy.clearInterval(timer);
    timer = null;
  } else if (want && timer === null) {
    // At least 100 ms, so that a mistyped value never runs the walk back to back.
    const ms = Math.max(100, Services.prefs.getIntPref(CHECK_PREF, SLEEP_CHECK_MS));
    timer = lazy.setInterval(() => {
      TabSleep._check().catch((e: unknown) => console.error("vimma: tab sleep", e));
    }, ms);
  }
}

function restart() {
  if (timer !== null) lazy.clearInterval(timer);
  timer = null;
  update();
}

/**
 * Whether the tab holds a camera, microphone or screen stream, or a WebRTC connection, as
 * Firefox's unloader asks (TabUnloader.sys.mjs, usingWebRTC).
 */
function sharing(tab: Tab) {
  const browser = tab.linkedBrowser;
  if (!browser) return false;
  return (
    lazy.webrtcUI.browserHasStreams(browser) ||
    !!browser.browsingContext?.currentWindowGlobal?.hasActivePeerConnections()
  );
}

/**
 * Discards `tab` as Firefox's unloader does: its session state flushed first, so the restore has
 * the latest scroll and form data, then unforced, so a page that would ask before leaving, or
 * has a dialog open, stays (decisions 1 and 10). Checked again after the flush, which yields:
 * the user may have selected the tab or shown its split meanwhile, or an agent connected and
 * been given the tab's id (decision 8), or it closed, or something else (the check, Firefox's
 * unloader) put it to sleep. Resolves to null once asleep, else what became of it.
 */
async function discard(win: BrowserWindow, tab: Tab, d: TabSleepDeps): Promise<SleepOutcome> {
  await win.gBrowser.prepareDiscardBrowser(tab);
  if (win.closed || tab.closing || !tab.parentNode) return "closed";
  if (tabAsleep(tab)) return "asleep";
  if (tab.selected || shownTabs(d, win).includes(tab)) return "onScreen";
  if (d.mcp.agentConnected && isAgentTab(d, tab)) return "agent";
  return win.gBrowser.discardBrowser(tab, false) ? null : "unload";
}

/**
 * The facts `planSleep` reads of `tab`, read without touching its page.
 */
function factsOf(
  d: TabSleepDeps,
  tab: Tab,
  {
    id,
    now,
    isPrivate,
    shown,
  }: { id: string; now: number; isPrivate: boolean; shown: ReadonlySet<Tab> },
): SleepTab {
  const onScreen = tab.selected || shown.has(tab);
  if (onScreen) seenOnScreen.set(tab, now);
  const asleep = tabAsleep(tab);
  return {
    id,
    lastSeen: Math.max(tab.lastAccessed, seenOnScreen.get(tab) ?? 0),
    onScreen,
    pinned: tab.pinned,
    sound: tab.soundPlaying,
    pip: !!tab.pictureinpicture,
    sharing: !asleep && sharing(tab),
    private: isPrivate,
    agent: isAgentTab(d, tab),
    url: tab.linkedBrowser?.currentURI?.spec ?? "",
    loading: tab.hasAttribute("busy"),
    asleep,
  };
}

export const TabSleep = {
  /**
   * Once per process (vimma.js); later calls change nothing.
   */
  init(d: TabSleepDeps) {
    if (deps) return;
    deps = d;
    Services.prefs.addObserver(CHECK_PREF, restart);
    Services.prefs.addObserver(UNLOAD_PREF, markAll);
    Services.obs.addObserver(refresh, d.configTopic);
    d.mcp.watchAgentConnected(markAll);
    refresh();
  },

  /**
   * Keeps the marks of `win`'s tabs current (vimma.js, once per window): after each change of
   * its panes, and for each tab it opens, which may be an agent's.
   */
  watch(win: BrowserWindow) {
    const d = deps;
    if (!d) return;
    const stop = d.panes.watch(win, () => markWindow(win));
    // The new tab itself: an agent's, opened while it is connected, is marked before its page
    // loads.
    const onOpen = (e: Event) => {
      const tab = e.target as Tab;
      if (lowMemoryOn() && d.mcp.agentConnected && isAgentTab(d, tab)) mark(tab, true);
    };
    win.addEventListener("TabOpen", onOpen);
    win.addEventListener(
      "unload",
      () => {
        stop();
        win.removeEventListener("TabOpen", onOpen);
      },
      { once: true },
    );
    markWindow(win);
  },

  /** Whether the interval runs (tests). */
  get running() {
    return timer !== null;
  },

  /** How many checks have run (tests). */
  get checks() {
    return checks;
  },

  /**
   * One check, at time `now` (tests move the clock): every tab of every window that the rules
   * let sleep is discarded. Resolves to the tabs put to sleep.
   */
  async _check(now: number = Date.now()): Promise<Tab[]> {
    const d = deps;
    const limit = sleepAfterMs();
    const config = d?.configHost.config;
    if (d) markAll();
    if (!d || !config || limit <= 0) return [];
    checks++;
    const facts: SleepTab[] = [];
    const byId: Map<string, { win: BrowserWindow; tab: Tab }> = new Map();
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      if (win.closed || !win.gBrowser) continue;
      const isPrivate = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
      const shown = new Set(shownTabs(d, win));
      for (const tab of win.gBrowser.tabs as Tab[]) {
        if (tab.closing) continue;
        const id = String(byId.size);
        byId.set(id, { win, tab });
        facts.push(factsOf(d, tab, { id, now, isPrivate, shown }));
      }
    }
    const plan = planSleep({
      now,
      sleepAfterMs: limit,
      tabs: facts,
      sites: config.sites,
      agentConnected: d.mcp.agentConnected,
    });
    const slept: Tab[] = [];
    for (const id of plan.sleep) {
      const { win, tab } = byId.get(id) as { win: BrowserWindow; tab: Tab };
      if ((await discard(win, tab, d)) === null) slept.push(tab);
    }
    return slept;
  },

  /**
   * Whether `tab` is in the agent workspace, one of its conversations' included: `:wake all`
   * leaves those asleep.
   */
  isAgentTab(tab: Tab): boolean {
    // Before vimma.js starts TabSleep, no tab is known not to be the agent's.
    return !deps || isAgentTab(deps, tab);
  },

  /**
   * `:wake` and its forms (issue #2357): `tabs` load in the background, WAKE_AT_ONCE at a time,
   * none selected. Each counts as seen now, so it sleeps again after `sleep_after` unless it is
   * looked at. Tabs awake already, waking already, or awake by their turn, are passed over.
   * Returns how many it took, for the notice.
   * @param tabs  each with the window it is in
   */
  wakeTabs(tabs: readonly { win: BrowserWindow; tab: Tab }[]): number {
    const now = Date.now();
    let taken = 0;
    for (const { win, tab } of tabs) {
      if (!tabAsleep(tab) || loadingNow.has(tab) || wakeQueue.some((q) => q.tab === tab)) continue;
      seenOnScreen.set(tab, now);
      wakeQueue.push({ win, tab });
      taken++;
    }
    pumpWake();
    return taken;
  },

  /**
   * `:sleep` and its forms, and the side panel's `z` (docs/specs/tab-sleep.md Behaviour 9-12):
   * `tabs` put to sleep at once under the check's rules without its time limit, "named" also
   * without the pin and site rules (decision 14). Resolves to each tab's outcome, in order:
   * null once put to sleep, "asleep" when it had no loaded page already, "closed" when it closed
   * meanwhile, else why it stayed.
   * The flushes run together, so that `:sleep all` over many tabs takes about one flush.
   * @param tabs  each with the window it is in
   */
  async sleepTabs(
    tabs: readonly { win: BrowserWindow; tab: Tab }[],
    mode: Exclude<SleepMode, "time">,
  ): Promise<SleepOutcome[]> {
    const d = deps;
    // vimma.js starts TabSleep before any window's keys run; without it nothing knows the panes
    // on screen or the agent, so nothing is put to sleep.
    if (!d) throw new Error("TabSleep has not started");
    const now = Date.now();
    const windows: Map<BrowserWindow, { isPrivate: boolean; shown: Set<Tab> }> = new Map();
    const facts = tabs.map(({ win, tab }, i) => {
      let w = windows.get(win);
      if (!w) {
        w = {
          isPrivate: lazy.PrivateBrowsingUtils.isWindowPrivate(win),
          shown: new Set(shownTabs(d, win)),
        };
        windows.set(win, w);
      }
      return factsOf(d, tab, { id: String(i), now, ...w });
    });
    const plan = planSleep({
      now,
      sleepAfterMs: 0,
      tabs: facts,
      sites: d.configHost.config?.sites ?? [],
      agentConnected: d.mcp.agentConnected,
      mode,
    });
    const out: SleepOutcome[] = facts.map((f) => (f.asleep ? "asleep" : null));
    for (const k of plan.keep) out[Number(k.id)] = k.reason;
    await Promise.all(
      plan.sleep.map(async (id) => {
        const { win, tab } = tabs[Number(id)] as { win: BrowserWindow; tab: Tab };
        out[Number(id)] = await discard(win, tab, d);
      }),
    );
    return out;
  },
};
