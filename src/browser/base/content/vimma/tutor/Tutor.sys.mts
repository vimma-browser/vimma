/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma-tutor's privileged half (docs/specs/tutor.md, decisions 9, 13, 17 and 20). It
// registers the page while vimma.feature.tutor is on, as about:vimma-whatsnew is registered
// (about/AboutWhatsNew.sys.mts): a chrome:// document in the parent process (no URI_*_IN_CHILD
// flag) that no web page can load, link to or frame (no URI_SAFE_FOR_UNTRUSTED_CONTENT, no
// MAKE_LINKABLE), and that no agent can open (agent-open loads only http and https).
//
// The page only observes (decision 9; docs/security/06-chrome-ui-rendering.md C6): this module
// and the page's script import no host operation and run no action. They read the keymap in force,
// the lesson `:tutor` asks for, the tab's mode and focus (VimmaHost's socketStatus, the read
// the control socket's `state` makes, which changes nothing), whether the key list is open and
// filtered (VimmaHost's keyList, two flags), the tabs of the tutorial's workspace by id, the split
// it is shown in by id (VimmaHost's splitOf) and the window's workspaces by id, with the shown
// one's name (VimmaHost's workspaceList), and which of the side panel and the bookmarks panel is
// open (VimmaHost's panels, two flags), and write the two progress prefs, never in a private
// window.

import {
  DONE_PREF,
  FEATURE_PREF,
  OPENED_PREF,
  TUTOR_SHOW_TOPIC,
  formatDone,
  parseDone,
} from "../core/tutor.mjs";
import { compileKeymap } from "../core/keymap.mjs";
import { CONFIG_READ_TOPIC, ConfigHost } from "../config/ConfigHost.sys.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";

import type { Keymap } from "../core/keymap.mjs";
import type { TutorObservation, TutorOptions } from "../core/tutor.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

const PAGE_URL = "chrome://browser/content/vimma/tutor/tutor.html";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-tutor";

/** An nsIAboutModule that is its own nsIFactory, as about:vimma-whatsnew's. */
const aboutModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),
  getURIFlags(): number {
    return Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
  },
  getChromeURI(): nsIURI {
    return Services.io.newURI(PAGE_URL);
  },
  newChannel(uri: nsIURI, loadInfo: nsILoadInfo): nsIChannel {
    const channel = Services.io.newChannelFromURIWithLoadInfo(
      Services.io.newURI(PAGE_URL),
      loadInfo,
    );
    channel.originalURI = uri;
    return channel;
  },
  createInstance(iid: nsIJSIID<unknown>): unknown {
    return aboutModule.QueryInterface(iid);
  },
};

const registrar = (): nsIComponentRegistrar =>
  Components.manager.QueryInterface(Ci.nsIComponentRegistrar);

let classID: nsID | null = null;
let started = false;

/** Registers the page while the pref is on and unregisters it while it is off, with no restart. */
function sync(): void {
  const on = Services.prefs.getBoolPref(FEATURE_PREF, false);
  if (on && !classID) {
    classID = Components.ID(Services.uuid.generateUUID().toString());
    registrar().registerFactory(classID, "about:vimma-tutor", CONTRACT, aboutModule);
  } else if (!on && classID) {
    registrar().unregisterFactory(classID, aboutModule);
    classID = null;
  }
}

/** What a drawn page is told: the lesson `:tutor` asks for, null for the contents list. */
export type TutorView = { show(lesson: number | null): void; redraw(): void };

/**
 * The lesson asked for by tab, kept until that tab's page attaches; and the pages attached, by
 * their own window, since a tab moved to another window keeps its page in a new browser element.
 */
const pending = new WeakMap<Element, number | null>();
const views = new Map<Window, TutorView>();

/** TUTOR_SHOW_TOPIC: `:tutor` selected the tab whose browser is `subject`. */
function onShow(subject: unknown, _topic: string, data: string | null): void {
  const browser = subject as Element;
  const lesson = data ? Number(data) : null;
  const view = [...views].find(([win]) => browserOf(win) === browser)?.[1];
  if (view) view.show(lesson);
  else pending.set(browser, lesson);
}

function onConfigRead(): void {
  for (const view of views.values()) view.redraw();
}

/** The tab's browser of a page's window, which the page reaches only through itself. */
const browserOf = (win: Window): Element | null =>
  (win.browsingContext as CanonicalBrowsingContext).embedderElement ?? null;

/** The browser window a page's tab is in. */
const chromeOf = (win: Window): BrowserWindow | null =>
  ((win.browsingContext as CanonicalBrowsingContext).topChromeWindow as BrowserWindow | null) ??
  null;

/**
 * Where the focus is in the page's window, and the page's mode while the page has it: the address
 * bar counts only while it is the tutorial tab's, so that another tab's says nothing.
 */
function focusOf(win: Window, top: BrowserWindow): TutorObservation[] {
  const browser = browserOf(win);
  if (!browser) return [];
  if (top.document.activeElement === browser) {
    return [
      { kind: "focus", on: "page" },
      { kind: "mode", mode: VimmaHost.socketStatus(top).mode },
    ];
  }
  const urlbar = top.gURLBar?.focused && top.gBrowser.selectedBrowser === browser;
  return [{ kind: "focus", on: urlbar ? "urlbar" : "other" }];
}

/**
 * Lesson 6 (open question 2): the tabs of the tutorial's workspace, in the tab line's order and
 * by the browser's id, the one selected, and the tabs of the split the tutorial is shown in, since
 * a tab selected there is a pane's (lesson 7) and leaves the tutorial in view. Read only while
 * the tutorial's tab is shown in the tab line: a workspace hides the others' tabs, and while
 * another is shown the tutorial's own cannot change by the lesson's keys.
 */
function tabsOf(win: Window, top: BrowserWindow): TutorObservation[] {
  const browser = browserOf(win) as MozBrowser | null;
  const tab = browser ? top.gBrowser.getTabForBrowser(browser) : null;
  if (!browser || !tab || tab.hidden) return [];
  const id = (b: MozBrowser) => String(b.browserId);
  return [
    {
      kind: "tabs",
      tabs: top.gBrowser.visibleTabs.map((t: MozTabbrowserTab) => id(t.linkedBrowser)),
      selected: id(top.gBrowser.selectedBrowser),
      shown: VimmaHost.splitOf(top, browser).shown,
    },
  ];
}

/**
 * Lesson 7: the tabs of the tutorial's workspace with the split the tutorial is shown in, by the
 * browsers' ids, in one observation, since its check compares the two. Read while the tutorial's
 * tab is shown in the tab line, as the tabs are.
 */
function panesOf(win: Window, top: BrowserWindow): TutorObservation[] {
  const [tabs] = tabsOf(win, top);
  const b = browserOf(win) as MozBrowser | null;
  if (!tabs || tabs.kind !== "tabs" || !b) return [];
  const { shown, layout, zoomed, back } = VimmaHost.splitOf(top, b);
  return [
    { kind: "panes", tabs: tabs.tabs, self: String(b.browserId), shown, layout, zoomed, back },
  ];
}

/**
 * Lesson 8: the window's workspaces by id, the one shown with its name, the agent workspace's id,
 * whether the picker is open and whether the tutorial's tab is the selected one; read whichever
 * workspace is shown, since the lesson leaves the tutorial's. None in a window without
 * workspaces.
 */
function workspacesOf(win: Window, top: BrowserWindow): TutorObservation[] {
  const list = VimmaHost.workspaceList(top);
  if (!list?.shown) return [];
  const { ids, shown, agent, picker } = list;
  const tutorial = top.gBrowser.selectedBrowser === browserOf(win);
  return [
    {
      kind: "workspaces",
      workspaces: ids,
      workspace: shown.id,
      name: shown.name,
      agent,
      picker,
      tutorial,
    },
  ];
}

/** Lesson 5: the window's key list, as two flags; never the filter's text (decision 24). */
function keyListOf(top: BrowserWindow): TutorObservation[] {
  const { open, filtered } = VimmaHost.keyList(top);
  return [{ kind: "keylist", open, filtered }];
}

/**
 * Lesson 11: which of the window's two panels is open, as two flags; never their rows
 * (decision 28). Opening or closing either changes the mode, so the host's change callback says
 * so, a click into the page's close included.
 */
function panelsOf(top: BrowserWindow): TutorObservation[] {
  const { side, bookmarks } = VimmaHost.panels(top);
  return [{ kind: "panel", side, bookmarks }];
}

/** The tab line's events that change which tabs the tutorial's workspace has, or which shows. */
const TAB_EVENTS = ["TabOpen", "TabClose", "TabSelect", "TabMove", "TabShow", "TabHide"];

export const Tutor = {
  /** Once per process (vimma.js). */
  init(): void {
    if (started) return;
    started = true;
    sync();
    Services.prefs.addObserver(FEATURE_PREF, sync);
    Services.obs.addObserver(onShow, TUTOR_SHOW_TOPIC);
    Services.obs.addObserver(onConfigRead, CONFIG_READ_TOPIC);
  },

  /**
   * A page drew itself: it is told of each later `:tutor` and config read until it unloads.
   * @returns the lesson `:tutor` asked for before the page loaded, or undefined when none did
   *   (the address was typed, or the page reloaded)
   */
  attach(win: Window, view: TutorView): number | null | undefined {
    const browser = browserOf(win);
    if (!browser) return undefined;
    views.set(win, view);
    win.addEventListener("unload", () => views.delete(win));
    if (!pending.has(browser)) return undefined;
    const lesson = pending.get(browser);
    pending.delete(browser);
    return lesson;
  },

  /** What the text says beyond the keymap: where `prefix+enter` splits (behaviour 24). */
  textOptions(win: Window): TutorOptions {
    const top = chromeOf(win);
    const b = browserOf(win) as MozBrowser | null;
    return top && b ? { newPane: VimmaHost.splitOf(top, b).newPane } : {};
  },

  /** The keymap in force: config.toml's, or the defaults of the platform before the first read. */
  keymap(): Keymap {
    return ConfigHost.keymap ?? compileKeymap({}, { mac: Services.appinfo.OS === "Darwin" });
  },

  /**
   * Lessons 3 to 8 and 11 (decision 10): `see` is given the page's focus and mode, the key list's
   * state, the tabs and the split of the tutorial's workspace, the window's workspaces and which
   * of its panels is open each time the host's state, the window's focus or its tab line
   * changes, until the page unloads. Each is said once per change.
   */
  watch(win: Window, see: (obs: TutorObservation) => void): void {
    const last = new Map<string, string>();
    let top: BrowserWindow | null = null;
    let off = () => {};
    let gone = false;
    const read = () => {
      if (gone) return;
      // A tab moved to another window keeps its page: the reads move with it when the page next
      // has the focus there, and nothing of the page's stays on the window it left.
      const now = chromeOf(win);
      if (now !== top) bind(now);
      if (!top) return;
      const all = [
        ...focusOf(win, top),
        ...keyListOf(top),
        ...tabsOf(win, top),
        ...panesOf(win, top),
        ...workspacesOf(win, top),
        ...panelsOf(top),
      ];
      for (const obs of all) {
        const text = JSON.stringify(obs);
        if (last.get(obs.kind) === text) continue;
        last.set(obs.kind, text);
        see(obs);
      }
    };
    // Read once the change in hand is over: a pane's new tab says TabOpen before its split is
    // set (PaneView.split), and a new tab TabOpen before TabSelect, so a read at the event would
    // see a tab that no split or selection holds yet.
    let queued = false;
    const look = () => {
      if (queued) return;
      queued = true;
      Promise.resolve().then(() => {
        queued = false;
        read();
      });
    };
    const bind = (to: BrowserWindow | null) => {
      off();
      top = to;
      if (!to) return;
      const stop = VimmaHost.onStateChange(to, look);
      // The host's state need not change when the focus moves between the address bar and the
      // page, so the window's focus is watched too, at capture: a focus event does not bubble.
      to.addEventListener("focus", look, true);
      // A tab closed or moved need not change the host's state either.
      const strip = to.gBrowser.tabContainer;
      for (const type of TAB_EVENTS) strip.addEventListener(type, look);
      off = () => {
        stop();
        to.removeEventListener("focus", look, true);
        for (const type of TAB_EVENTS) strip.removeEventListener(type, look);
        off = () => {};
      };
    };
    // The page's own focus, which comes first in a window the tab was moved to.
    win.addEventListener("focus", look, true);
    win.addEventListener("unload", () => {
      gone = true;
      off();
    });
    read();
  },

  /** Behaviour 14: a private window's page reads and writes no progress. */
  isPrivate(win: Window): boolean {
    const top = chromeOf(win);
    return !top || lazy.PrivateBrowsingUtils.isWindowPrivate(top);
  },

  /** The finished lessons, none in a private window. */
  done(win: Window): number[] {
    return this.isPrivate(win) ? [] : parseDone(Services.prefs.getStringPref(DONE_PREF, ""));
  },

  /** Records lesson `n` finished (decision 13). */
  finish(win: Window, n: number): void {
    if (this.isPrivate(win)) return;
    Services.prefs.setStringPref(DONE_PREF, formatDone([...this.done(win), n]));
  },

  /** Records that the page was opened, for the start page's item (behaviour 5). */
  opened(win: Window): void {
    if (!this.isPrivate(win)) Services.prefs.setBoolPref(OPENED_PREF, true);
  },
};
