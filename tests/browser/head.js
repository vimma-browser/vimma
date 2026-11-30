/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The harness loads this into every browser_*.js in this directory before the test runs.
//
// Keys sent to a page: set up first, then press (issues #14, #18). Two things are asynchronous
// relative to EventUtils.synthesizeKey and race it on a loaded runner:
// - BrowserTestUtils.waitForContentEvent installs its listener through sharedData.flush(), which
//   the content process picks up later, so the key can arrive before the listener exists.
// - browser.focus() moves chrome focus only; the content process takes focus later, and a key
//   sent before that never reaches the page.
// So: `await recordPageKeys(browser)` and `await focusContent(browser)`, then press, then
// `await waitForPageKey(...)` or `await pageKeys(browser)`.

/* exported focusContent, recordPageKeys, pageKeys, waitForPageKey, bindUnbuiltPrefixKey,
   useShippedSupportBase, openSettingsPane, contextOf, windowGlobalOf, historyOf, webProgressOf,
   contentPrincipalOf, unloadTab */

"use strict";

/**
 * Focuses `browser` and resolves once its content process has focus too, so a key synthesized
 * next reaches the page.
 * @param {XULBrowserElement} browser
 */
async function focusContent(browser) {
  await SimpleTest.promiseFocus(browser);
  Assert.equal(document.activeElement, browser, "focus is in the content browser");
  Assert.ok(
    await SpecialPowers.spawn(browser, [], () => content.document.hasFocus()),
    "the page has focus",
  );
}

/**
 * Records every keydown the page sees, in the capture phase on its window, as `key`, or `!key` if
 * something upstream prevented it. Resolves once the listener is in place in the content process.
 * @param {XULBrowserElement} browser
 */
async function recordPageKeys(browser) {
  await SpecialPowers.spawn(browser, [], () => {
    content.wrappedJSObject.vimmaKeys = [];
    content.addEventListener(
      "keydown",
      (e) => content.wrappedJSObject.vimmaKeys.push(e.defaultPrevented ? `!${e.key}` : e.key),
      true,
    );
  });
}

/**
 * The keys recordPageKeys has seen so far.
 * @param {XULBrowserElement} browser
 * @returns {Promise<string[]>}
 */
function pageKeys(browser) {
  return SpecialPowers.spawn(browser, [], () => [...content.wrappedJSObject.vimmaKeys]);
}

/**
 * Resolves true once recordPageKeys has seen one of `entries` (e.g. ["j"] for an unprevented j,
 * ["j", "!j"] for either), or false after `ms`, so a swallowed key fails an assertion instead of
 * timing out the whole file.
 * @param {XULBrowserElement} browser
 * @param {string[]} entries
 * @param {number} [ms]
 * @returns {Promise<boolean>}
 */
function waitForPageKey(browser, entries, ms = 5000) {
  return SpecialPowers.spawn(browser, [entries, ms], async (wanted, timeout) => {
    const interval = 50;
    try {
      await ContentTaskUtils.waitForCondition(
        () => [...content.wrappedJSObject.vimmaKeys].some((k) => wanted.includes(k)),
        `page saw one of ${wanted}`,
        interval,
        Math.ceil(timeout / interval),
      );
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Every action runs since the navigation keys (M1), so the tests of the "not implemented yet"
 * notice and the overlay's dimmed rows withhold one, history_back ("Go back"), as if it were not
 * built (`VimmaHost._withhold`), and bind it to `ctrl+b o` as well, for the rest of the test
 * file: `H` and `ctrl+b o` are then an unbuilt single key and an unbuilt prefix key. Returns the
 * notice text it gives.
 * @returns {string}
 */
function bindUnbuiltPrefixKey() {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const { compileKeymap } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/keymap.mjs",
  );
  // This platform's keymap, as the host compiles it: on macOS the cmd keys (macos-build
  // decision 29), which later files in the same run expect.
  const mac = { mac: Services.appinfo.OS === "Darwin" };
  const restore = VimmaHost._withhold("history.back");
  VimmaHost.configure({ keymap: compileKeymap({ keys: { history_back: ["prefix+o"] } }, mac) });
  registerCleanupFunction(() => {
    restore();
    VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  });
  return "Go back: not implemented yet";
}

/**
 * The support base as Vimma ships it, formatted: the harness profile points app.support.baseURL
 * at a dummy server (testing/profiles/unittest-required/user.js), so its user value is cleared.
 */
async function useShippedSupportBase() {
  await SpecialPowers.pushPrefEnv({ clear: [["app.support.baseURL"]] });
  const { version, OS } = Services.appinfo;
  return `https://vimma.dev/support/${version}/${OS}/${Services.locale.appLocaleAsBCP47}/`;
}

/**
 * Open a Settings pane and wait for each of `selectors` to be in it. `check` gets the first
 * one's element.
 *
 * Settings runs in the parent process and builds a pane on its main thread when the pane opens:
 * on a loaded machine that takes General several seconds each time (#992). So a test opens each
 * pane once and checks everything it needs there. Used by the browser_vimma_firefox_settings_*
 * files.
 * @param {string} pane the hash, such as "home"
 * @param {string | string[]} selectors
 * @param {(doc: Document, el: HTMLElement) => Promise<void> | void} check
 */
async function openSettingsPane(pane, selectors, check) {
  const wanted = typeof selectors === "string" ? [selectors] : selectors;
  await BrowserTestUtils.withNewTab(`about:preferences#${pane}`, async (browser) => {
    const doc = /** @type {Document} */ (browser.contentDocument);
    for (const selector of wanted) {
      info(`Waiting for Settings' ${pane} pane to build ${selector}`);
      await TestUtils.waitForCondition(
        () => doc.querySelector(selector),
        `Settings' ${pane} pane builds ${selector}`,
      );
    }
    await check(doc, /** @type {HTMLElement} */ (doc.querySelector(wanted[0])));
  });
}

/**
 * The browsing context of `browser`. A loaded tab's browser has one; a browser without a frame
 * loader (a lazy tab's) has none, and the test fails here, as a read through it would.
 * @param {MozBrowser} browser
 * @returns {CanonicalBrowsingContext}
 */
function contextOf(browser) {
  const bc = browser.browsingContext;
  if (!bc) throw new Error("the browser has no browsing context");
  return bc;
}

/**
 * The web progress of `browser`'s context; the test fails here when it has none, as a read
 * through it would.
 * @param {MozBrowser} browser
 * @returns {nsIWebProgress}
 */
function webProgressOf(browser) {
  const progress = browser.webProgress;
  if (!progress) throw new Error("the browser has no web progress");
  return progress;
}

/**
 * The principal of the page in `browser`; the test fails here before a remote browser's first
 * page has committed, as a read through it would.
 * @param {MozBrowser} browser
 * @returns {nsIPrincipal}
 */
function contentPrincipalOf(browser) {
  const principal = browser.contentPrincipal;
  if (!principal) throw new Error("the browser has no content principal");
  return principal;
}

/**
 * The document (window global) `bc` shows now; the test fails here when it shows none.
 * @param {CanonicalBrowsingContext | null | undefined} bc
 * @returns {WindowGlobalParent}
 */
function windowGlobalOf(bc) {
  const wg = bc?.currentWindowGlobal;
  if (!wg) throw new Error("the browsing context shows no document");
  return wg;
}

/**
 * The back/forward list of `browser`'s tab; the test fails here when its context keeps none.
 * @param {MozBrowser} browser
 */
function historyOf(browser) {
  const history = contextOf(browser).sessionHistory;
  if (!history) throw new Error("the browsing context keeps no history");
  return history;
}

/**
 * Unloads `tab` as Firefox's Unload Tab, its tab unloader and `tabs.discard` do: its state
 * flushed to SessionStore first (prepareDiscardBrowser), then discarded, past any dialog. A bare
 * discardBrowser leaves SessionStore without the tab's latest state until an update from the
 * discarded page arrives; a tab restored before that shows about:blank and stays `pending`.
 * @param {MozTabbrowserTab} tab
 * @returns {Promise<boolean>} whether Firefox unloaded it
 */
async function unloadTab(tab) {
  const tabbrowser = /** @type {BrowserWindow} */ (tab.ownerDocument.defaultView).gBrowser;
  await tabbrowser.prepareDiscardBrowser(tab);
  return tabbrowser.discardBrowser(tab, true);
}

// Diagnostic for #1762: the harness fails a file when vsync is still on 5 s after its cleanups,
// without saying what asked for frames. Registered from a cleanup so that it runs after every
// cleanup the test file registered; it prints only when vsync is still on 1 s later.
registerCleanupFunction(() =>
  registerCleanupFunction(async () => {
    // types/firefox.d.ts types only the ChromeUtils members the product uses.
    const chromeUtils = /** @type {{ vsyncEnabled(): boolean }} */ (
      /** @type {unknown} */ (ChromeUtils)
    );
    const until = Date.now() + 1000;
    while (chromeUtils.vsyncEnabled() && Date.now() < until) await TestUtils.waitForTick();
    if (!chromeUtils.vsyncEnabled()) return;
    const log = (/** @type {string} */ s) => info(`vsync still on after 1 s: ${s}`);
    /** @param {Animation} a */
    const describe = (a) => {
      const el = /** @type {KeyframeEffect | null} */ (a.effect)?.target;
      const name =
        "animationName" in a
          ? a.animationName
          : "transitionProperty" in a
            ? a.transitionProperty
            : "script";
      return `${name} on ${el?.localName}#${el?.id}.${el?.className} ${a.playState}`;
    };
    for (const win of Services.wm.getEnumerator(null)) {
      const anims = win.document.getAnimations().map(describe);
      log(`${win.location.href} pendingTick=${win.windowUtils.refreshDriverHasPendingTick}`);
      log(`  animations: [${anims.join("; ")}]`);
      // Who asks for frames now: wrap this window's rAF for 250 ms, then restore it.
      const raf = win.requestAnimationFrame;
      const callers = new Set();
      win.requestAnimationFrame = (cb) => {
        callers.add(new Error().stack?.split("\n")[1]);
        return raf.call(win, cb);
      };
      await new Promise((r) => win.setTimeout(r, 250));
      win.requestAnimationFrame = raf;
      log(`  rAF callers: [${[...callers].join("; ")}]`);
      for (const tab of /** @type {Partial<BrowserWindow>} */ (win).gBrowser?.tabs ?? []) {
        const b = tab.linkedBrowser;
        const flags = ["busy", "progress", "pending", "hidden", "selected"];
        const page = tab.hasAttribute("pending")
          ? null
          : await SpecialPowers.spawn(b, [], () => ({
              animations: content.document.getAnimations().length,
              pendingTick: content.windowUtils.refreshDriverHasPendingTick,
            })).catch((e) => String(e));
        log(
          `  tab ${b.currentURI?.spec} [${flags.filter((f) => tab.hasAttribute(f))}]` +
            ` loading=${b.webProgress?.isLoadingDocument} page=${JSON.stringify(page)}`,
        );
      }
    }
  }),
);
