/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Firefox's own features as Vimma actions (spec: docs/specs/firefox-keys.md decision 4). Each
// runs exactly what Firefox's key ran: the key's <command> (`doCommand()`), or, for a key with
// no <command> (`goHome`, the DevTools keys), a command event on the key element itself, which
// is what GlobalKeyListener sends. Page commands act on the selected tab, which is the focused
// pane's.

import type { Action } from "../core/dispatcher.mjs";

/** Action id → the `<command>` id Firefox's key runs. */
export const BROWSER_COMMANDS = Object.freeze({
  "window.new": "cmd_newNavigator",
  "window.close": "cmd_closeWindow",
  "window.restore": "History:UndoCloseWindow",
  "page.reload_hard": "Browser:ReloadSkipCache",
  "page.stop": "Browser:Stop",
  "page.zoom_in": "cmd_fullZoomEnlarge",
  "page.zoom_out": "cmd_fullZoomReduce",
  "page.zoom_reset": "cmd_fullZoomReset",
  // Leaves DOM full screen too, as key_exitFullScreen (the same command) does.
  "window.fullscreen": "View:FullScreen",
  "page.save": "Browser:SavePage",
  "page.print": "cmd_print",
  "browser.downloads": "Tools:Downloads",
  "browser.addons": "Tools:Addons",
  "browser.history": "Browser:ShowAllHistory",
  "browser.bookmarks": "Browser:ShowAllBookmarks",
  "tab.mute": "cmd_toggleMute",
  "page.picture_in_picture": "View:PictureInPicture",
  "page.reader_view": "View:ReaderView",
  "page.screenshot": "Browser:Screenshot",
  "browser.clear_history": "Tools:Sanitize",
  "browser.search": "Tools:Search",
  "browser.processes": "View:AboutProcesses",
  "browser.text_direction": "cmd_switchTextDirection",
});

/** Action id → the `<key>` id whose own command listener Firefox's key runs. */
export const BROWSER_KEYS = Object.freeze({
  "page.home": "goHome",
  "devtools.toggle": "key_toggleToolbox",
  "devtools.browser_toolbox": "key_browserToolbox",
  "devtools.browser_console": "key_browserConsole",
  "devtools.responsive_design": "key_responsiveDesignMode",
  "devtools.inspector": "key_inspector",
  "devtools.console": "key_webconsole",
  "devtools.debugger": "key_jsdebugger",
  "devtools.network": "key_netmonitor",
  "devtools.style_editor": "key_styleeditor",
  "devtools.performance": "key_performance",
  "devtools.storage": "key_storage",
  "devtools.accessibility": "key_accessibility",
  "devtools.dom": "key_dom",
  // No <command>: browser-sets.js handles these by the key's id.
  "browser.bookmark_all_tabs": "bookmarkAllTabsKb",
  "browser.bookmarks_toolbar": "viewBookmarksToolbarKb",
  "browser.sidebar_tabs": "viewOpenTabsSidebarKb",
  "browser.sidebar": "toggleSidebarKb",
});

/** What a DevTools action says when the window has no DevTools keys (a policy turned them off). */
export const NO_DEVTOOLS = "Developer tools are off in this browser";

/**
 * The fields of a value that came from outside the parent's own code (a content process's
 * message, an agent's call, a thrown value): an object's own and inherited properties, none for
 * anything else. Each is checked where it is read.
 */
export function fieldsOf(value: unknown): { readonly [name: string]: unknown } {
  return value !== null && typeof value === "object"
    ? (value as { readonly [name: string]: unknown })
    : {};
}

/**
 * The XUL element `id` of `win`'s document (a `<command>`, a `<key>`), or null without one or
 * when it is not a XUL element: only those have doCommand (XULElement.webidl).
 */
export function xulElementById(win: BrowserWindow, id: string): XULElement | null {
  const el = win.document.getElementById(id);
  return el && isXulElement(el) ? el : null;
}

const isXulElement = (el: Element): el is XULElement =>
  typeof (el as Partial<XULElement>).doCommand === "function";

/**
 * Runs the window's `<command>` `id` as Firefox's key would: nothing when it is disabled
 * (Reader View on a page that has none, Stop with nothing loading).
 * @returns whether it ran
 */
export function runCommand(win: BrowserWindow, id: string): boolean {
  const el = xulElementById(win, id);
  if (!el || el.getAttribute("disabled") === "true") return false;
  el.doCommand();
  return true;
}

/**
 * Sends the `<key>` `id` the command event its listener runs on, as GlobalKeyListener does. The
 * key is usually one Vimma turned off (bound means off): it is on for this one dispatch.
 * @returns false when the window has no such key
 */
export function runKey(win: BrowserWindow, id: string): boolean {
  const el = xulElementById(win, id);
  if (!el) return false;
  const disabled = el.getAttribute("disabled");
  if (disabled !== null) el.removeAttribute("disabled");
  try {
    el.doCommand();
  } finally {
    if (disabled !== null) el.setAttribute("disabled", disabled);
  }
  return true;
}

/**
 * Firefox's quit (ctrl+q): `goQuitApplication` with an event whose shortcut modifier is down,
 * so Firefox counts it as the shortcut and asks first (`browser.warnOnQuitShortcut`).
 */
export function quit(win: BrowserWindow) {
  win.goQuitApplication({ ctrlKey: true, metaKey: true });
}

/** Prompts in flight per window: a second F7 while one is open does nothing, as in Firefox. */
const caretPrompts = new WeakSet();

/**
 * Firefox's F7. Its handler is the private Tabbrowser#toggleCaretBrowsing
 * (browser/components/tabbrowser/Tabbrowser.sys.mjs:9197, Firefox 157), which no command or key
 * reaches, so this repeats its steps: the shortcut pref, the same confirmation, then the toggle.
 */
export function toggleCaretBrowsing(win: BrowserWindow) {
  const SHORTCUT = "accessibility.browsewithcaret_shortcut.enabled";
  const WARN = "accessibility.warn_on_browsewithcaret";
  const ON = "accessibility.browsewithcaret";
  if (!Services.prefs.getBoolPref(SHORTCUT, true) || caretPrompts.has(win)) return;
  const on = Services.prefs.getBoolPref(ON, false);
  if (Services.prefs.getBoolPref(WARN, true) && !on) {
    const check = { value: false };
    const prompt = Services.prompt;
    let pressed;
    try {
      caretPrompts.add(win);
      const [title, message, checkbox] = win.gBrowser.tabLocalization.formatValuesSync([
        "tabbrowser-confirm-caretbrowsing-title",
        "tabbrowser-confirm-caretbrowsing-message",
        "tabbrowser-confirm-caretbrowsing-checkbox",
      ]);
      pressed = prompt.confirmEx(
        win,
        title ?? null,
        message ?? null,
        prompt.STD_YES_NO_BUTTONS | prompt.BUTTON_POS_1_DEFAULT,
        null,
        null,
        null,
        checkbox ?? null,
        check,
      );
    } catch {
      return;
    } finally {
      caretPrompts.delete(win);
    }
    if (pressed !== 0) {
      if (check.value) Services.prefs.setBoolPref(SHORTCUT, false);
      return;
    }
    if (check.value) Services.prefs.setBoolPref(WARN, false);
  }
  Services.prefs.setBoolPref(ON, !on);
}

/**
 * Firefox's ctrl+shift+pageup / pagedown: moves the selected tab past the next visible one
 * (another workspace's hidden tabs are skipped), as Tabbrowser's keydown handler does.
 */
export function moveTab(win: BrowserWindow, way: "left" | "right") {
  const gBrowser = win.gBrowser;
  const metricsContext = gBrowser.TabMetrics.userTriggeredContext(
    gBrowser.TabMetrics.METRIC_SOURCE.KEYBOARD,
  );
  if (way === "left") gBrowser.moveTabBackward({ metricsContext });
  else gBrowser.moveTabForward({ metricsContext });
}

/**
 * `:firefox <id>` (docs/specs/firefox-keys.md decision 5): a `<key>` id runs as that key, even
 * one Vimma turned off; any other id runs as a `<command>`, which does nothing while Firefox has
 * it disabled (Stop with nothing loading), as Firefox's own key would.
 * @returns false when the window has no element with that id
 */
export function runFirefoxById(win: BrowserWindow, id: string): boolean {
  const el = win.document.getElementById(id);
  if (!el) return false;
  if (el.localName === "key") return runKey(win, id);
  runCommand(win, id);
  return true;
}

/** The ids `:firefox` completes: the window's commands and keys, once each, in document order. */
export function firefoxIds(win: BrowserWindow): string[] {
  const els = win.document.querySelectorAll("command[id], keyset key[id]");
  return [...new Set([...els].map((el) => el.id))];
}

type BrowserRunner = (s: { win: BrowserWindow }, a: Action, text?: string) => void;

/**
 * The runners for the Browser and Developer tools actions, keyed by action id.
 * @param say shows a notice
 */
export function browserRunners(
  say: (win: BrowserWindow, text: string) => void,
): Record<string, BrowserRunner> {
  const out: Record<string, BrowserRunner> = {};
  for (const [action, command] of Object.entries(BROWSER_COMMANDS)) {
    out[action] = (s) => void runCommand(s.win, command);
  }
  for (const [action, key] of Object.entries(BROWSER_KEYS)) {
    out[action] = (s) => {
      if (!runKey(s.win, key) && action.startsWith("devtools.")) say(s.win, NO_DEVTOOLS);
    };
  }
  out["app.quit"] = (s) => quit(s.win);
  out["firefox.command"] = (s, _a, text) => {
    if (!text) return;
    if (!runFirefoxById(s.win, text)) say(s.win, `:firefox: no Firefox command or key "${text}"`);
  };
  out["browser.caret_browsing"] = (s) => toggleCaretBrowsing(s.win);
  out["tab.move_left"] = (s) => moveTab(s.win, "left");
  out["tab.move_right"] = (s) => moveTab(s.win, "right");
  return out;
}

/**
 * `:settings [pane]`: selects a Settings tab already open in this workspace (its visible tabs:
 * the other workspaces' are hidden), as Firefox's openPreferences reuses one, and loads `url`
 * there when it names a pane; otherwise opens `url` in a new tab. A hash change on
 * about:preferences shows that pane (preferences.js listens for hashchange).
 * @param url about:preferences or about:preferences#<pane>
 */
export function openSettings(win: BrowserWindow, url: string) {
  const w = win;
  const system = Services.scriptSecurityManager.getSystemPrincipal();
  const tab = w.gBrowser.visibleTabs.find((t) =>
    /^about:(preferences|settings)$/.test(t.linkedBrowser.currentURI?.specIgnoringRef ?? ""),
  );
  if (!tab) {
    w.openTrustedLinkIn(url, "tab");
    return;
  }
  w.gBrowser.selectedTab = tab;
  if (url.includes("#") && tab.linkedBrowser.currentURI?.spec !== url) {
    tab.linkedBrowser.loadURI(Services.io.newURI(url), { triggeringPrincipal: system });
  }
}
