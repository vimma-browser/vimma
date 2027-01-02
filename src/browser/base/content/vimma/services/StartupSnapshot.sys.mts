/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The modules loaded before the first browser window's first paint, for the startup test
// (docs/specs/startup-lazy-modules.md, decision 7). Firefox's own StartupRecorder takes the same
// snapshot, but it exists only in Nightly, Developer Edition and debug builds
// (browser/components/moz.build), which Vimma's builds are not. vimma.js loads this module only
// when browser.startup.record is true, as the test's manifest sets it.

/**
 * The notification Firefox's recorder takes as the first paint (StartupRecorder.sys.mjs): on
 * Linux, xul-window-visible fires too early and the widget's first paint much later.
 */
const FIRST_PAINT = Services.appinfo.OS === "Linux" ? "document-shown" : "xul-window-visible";

/**
 * This module's own path under vimma/, which the test leaves out of its count; the same path is
 * in TEST_ONLY of tools/layering/eager-closure.ts.
 */
const MODULE = "services/StartupSnapshot.sys.mjs";

let modules: readonly string[] | null = null;
let watching = false;

/** Whether a first-paint notification is about `win`: its document, or its app window. */
function isWindow(subject: unknown, win: Window): boolean {
  if (subject === win.document) return true;
  // xul-window-visible hands an nsIAppWindow, whose DOM window only its requestor gives.
  try {
    const appWindow = subject as nsISupports;
    return appWindow.QueryInterface(Ci.nsIInterfaceRequestor).getInterface(Ci.nsIDOMWindow) === win;
  } catch {
    return false;
  }
}

export const StartupSnapshot = {
  MODULE,

  /**
   * Once per process, from the first window's vimma.js, before that window paints. Other
   * documents are shown before it (the hidden window's), and other windows after it.
   */
  init(win: Window) {
    if (watching) return;
    watching = true;
    const stop = () => Services.obs.removeObserver(observer, FIRST_PAINT);
    const observer = (subject: unknown) => {
      if (!isWindow(subject, win)) return;
      stop();
      win.removeEventListener("unload", stop);
      modules = Cu.loadedESModules;
    };
    Services.obs.addObserver(observer, FIRST_PAINT);
    // A window closed before it painted would otherwise stay held by the observer.
    win.addEventListener("unload", stop, { once: true });
  },

  /** The URLs of every ES module loaded at the first window's first paint, or null before it. */
  get modules(): readonly string[] | null {
    return modules;
  },
};
