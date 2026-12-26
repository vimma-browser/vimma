/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent commands' waits (docs/specs/vimma-mcp.md, decision 4): whether a page is loading,
// a time limit for a step, and the raise of a tab's content process while a command works on it
// (issue #605). This module asks nothing and finds no tab: agent-commands.mts and
// agent-page-commands.mts, which ask the gate and find the tab, pass it the tab or its browser.

import { AgentError } from "./agent-errors.mjs";

import type { Tab } from "./agent-tabs.mjs";

type LazyName = "clearTimeout" | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How long a read waits for a page (a lazy tab's first load) before it gives up. */
export const LOAD_TIMEOUT_MS = 20000;

/** Whether the page in `tab` is loading no document now. */
export const notLoading = (tab: Tab) => !(tab.linkedBrowser.webProgress?.isLoadingDocument ?? true);

/** The id of `browser`'s top document. */
export const docOf = (browser: MozBrowser) =>
  browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0;

const sleep = (ms: number) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

/** `promise`, or a `failed` refusal after `ms`. */
export function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  return Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new AgentError("failed", "reading the page took too long: try again in a moment");
    }),
  ]);
}

/** How long one question to a page's process may take in an agent call. */
export const PAGE_ANSWER_MS = 5000;

/**
 * `promise`, or `fallback` after `ms`: a page's process that never answers (hung, or unable to
 * load Vimma's actor) must not hold an agent call, which vimma-ctl's own deadline of 390 s would
 * end only after keeping one of the connection's four places taken all that time.
 */
export async function answered<T>(
  promise: Promise<T>,
  fallback: T,
  ms: number = PAGE_ANSWER_MS,
): Promise<T> {
  let timer: number | undefined;
  const late: Promise<T> = new Promise((resolve) => {
    timer = lazy.setTimeout(resolve, ms, fallback);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    lazy.clearTimeout(timer);
  }
}

interface Raise {
  count: number;
  ours: Set<{ priorityHint: boolean }>;
  apply: () => void;
}

/** The agent tabs' browsers that commands are running on, and how many commands each. */
const raised: Map<MozBrowser, Raise> = new Map();

/**
 * Runs the content process of `browser` at foreground priority until the returned release is
 * called. An agent works on hidden tabs, whose processes Firefox keeps at background priority,
 * and on macOS that also puts their main thread at the lowest QoS class
 * (threads.lower_mainthread_priority_in_background): a page then loads and answers many times
 * slower than a shown one (issue #605). The tab switcher raises a tab it is about to show the
 * same way, through nsIRemoteTab.priorityHint, which neither renders nor shows anything. A lazy
 * tab gets its process during the command, and a load can move the page to another process:
 * each new frame loader is raised too. Overlapping commands on one tab share the raise.
 * @returns release
 */
export function raisePriority(browser: MozBrowser): () => void {
  let entry = raised.get(browser);
  if (!entry) {
    const e: Raise = {
      count: 0,
      ours: new Set(),
      apply() {
        const remote = browser.frameLoader?.remoteTab;
        // A hint that is already set belongs to the tab switcher: it stays as it is.
        if (!remote || remote.priorityHint) return;
        remote.priorityHint = true;
        e.ours.add(remote);
      },
    };
    entry = e;
    raised.set(browser, e);
    browser.addEventListener("XULFrameLoaderCreated", e.apply);
    e.apply();
  }
  entry.count++;
  const e = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--e.count > 0) return;
    raised.delete(browser);
    browser.removeEventListener("XULFrameLoaderCreated", e.apply);
    // A tab the user shows meanwhile is the tab switcher's to keep raised.
    if (browser.docShellIsActive) return;
    const remote = browser.frameLoader?.remoteTab;
    if (remote && e.ours.has(remote)) remote.priorityHint = false;
  };
}

/** How often a load watch looks again when no progress event came. */
const WATCH_TICK_MS = 100;

/** What a load watch has seen of one tab's loads since it started. */
interface Seen {
  /** the top document current when the tab's last top-level location change came */
  located: WindowGlobalParent | null;
  /** a top-level load of the watched address started since the watch did */
  started: boolean;
  /** and then stopped */
  ended: boolean;
}

/**
 * The loads of `win`'s tabs, watched from before an agent starts one, so that the command
 * returns once the tab shows the page it loads (vimma-mcp decision 4, issue #2593). A tab's
 * address changes when its location change arrives, after its new top document is current
 * (BrowserParent::RecvOnLocationChange), and a load that the server answers late commits late:
 * returned earlier, the tab still shows the page before, and the agent's next call is asked
 * about, and runs on, that page.
 * @param uri  the address the agent loads: only its own load's start and stop count, not one
 *   the page before started itself, which the agent's load cancels
 */
export function watchLoads(win: BrowserWindow, uri: nsIURI) {
  /** Whether `request` is a load of `uri` (a redirect keeps its original URI). */
  const ours = (request: unknown) => {
    try {
      const original = (request as nsIRequest).QueryInterface(Ci.nsIChannel).originalURI;
      return original?.specIgnoringRef === uri.specIgnoringRef;
    } catch {
      return false;
    }
  };
  const seen: WeakMap<MozBrowser, Seen> = new WeakMap();
  const of = (b: MozBrowser) => {
    let s = seen.get(b);
    if (!s) seen.set(b, (s = { located: null, started: false, ended: false }));
    return s;
  };
  /** Wakes the waits at a progress event. */
  let wake = () => {};
  const listener = {
    onStateChange: (b: MozBrowser, wp: nsIWebProgress | null, r: unknown, flags: number) => {
      const W = Ci.nsIWebProgressListener;
      if (!wp?.isTopLevel || !(flags & W.STATE_IS_NETWORK) || !ours(r)) return;
      const s = of(b);
      if (flags & W.STATE_START) s.started = true;
      else if (flags & W.STATE_STOP && s.started) s.ended = true;
      wake();
    },
    onLocationChange: (b: MozBrowser, wp: nsIWebProgress | null) => {
      if (!wp?.isTopLevel) return;
      of(b).located = b.browsingContext?.currentWindowGlobal ?? null;
      wake();
    },
  };
  win.gBrowser.addTabsProgressListener(listener);
  let watching = true;
  return {
    /**
     * Waits until `browser` shows a top document that `accept` takes, its location change come,
     * or its load stopped with no new document (a download, an answer with no content), or
     * until `until`.
     * @returns whether the page showed
     */
    async shown(
      browser: MozBrowser,
      accept: (wg: WindowGlobalParent) => boolean,
      until: number,
    ): Promise<boolean> {
      for (;;) {
        const wg = browser.browsingContext?.currentWindowGlobal;
        const s = of(browser);
        if (wg && s.located === wg && accept(wg)) return true;
        if (s.ended || Date.now() > until || !watching) return false;
        await new Promise<void>((resolve) => {
          const timer = lazy.setTimeout(resolve, Math.min(WATCH_TICK_MS, until - Date.now() + 1));
          wake = () => {
            lazy.clearTimeout(timer);
            resolve();
          };
        });
      }
    },
    /** Whether `wg` is the document `browser` showed at its last location change. */
    located: (browser: MozBrowser, wg: WindowGlobalParent) => of(browser).located === wg,
    end() {
      if (!watching) return;
      watching = false;
      wake();
      try {
        win.gBrowser.removeTabsProgressListener(listener);
      } catch {
        // the window closed
      }
    },
  };
}
