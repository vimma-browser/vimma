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
   contentPrincipalOf, unloadTab, vimmaStateOf, waitUntil, waitForMode, runCommandLine,
   shownNoticeText, waitForNotice, shownPromptText, question, repoPath, tabShown */

"use strict";

// docs/specs/agent-one-question.md decision 9: the agent tests were written for the questions of
// `[mcp] ask = "sends"`, which the mode keeps; a test of the default mode `start` sets it for its
// own run and puts it back.
ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs").McpHost._askForTests =
  "sends";

/**
 * Focuses `browser` and resolves once its content process has focus too, so a key synthesized
 * next reaches the page.
 *
 * The selected tab is focused only once Firefox's tab switch has shown it (`tabShown`), and any
 * page only once its parser has made its body: SpecialPowers.ensureFocus reads the page's
 * `document.activeElement`, which an HTML page without a body gives as null
 * (Document::GetActiveElement), and throws "ChromeUtils.getClassName: Argument 1 is not an
 * object" on it. A pane that `ctrl+b enter` just opened can still be parsing its start page when
 * the focus keys reach it, 200 ms later on the macOS runner.
 */
async function focusContent(browser: XULBrowserElement) {
  if (browser === gBrowser.selectedBrowser) await tabShown(browser);
  if (browser.isRemoteBrowser) {
    await SpecialPowers.spawn(browser, [], () =>
      ContentTaskUtils.waitForCondition(
        () => !!content.document.activeElement,
        "the page has a body",
      ),
    );
  } else {
    await waitUntil(() => !!browser.contentDocument?.activeElement, "the page has a body");
  }
  await SimpleTest.promiseFocus(browser);
  Assert.equal(document.activeElement, browser, "focus is in the content browser");
  Assert.ok(
    await SpecialPowers.spawn(browser, [], () => content.document.hasFocus()),
    "the page has focus",
  );
}

/**
 * Resolves once Firefox's tab switch shows `browser`, the selected tab's: its page is active and
 * on screen. The switch marks the page active as it starts, or later when an earlier switch is
 * still loading, and shows it once its layers come, 300 to 400 ms after the selection on the macOS
 * runner. Before that the page gets no click and may not ask for a security key, and the switch
 * then moves the focus itself (Tabbrowser's _adjustFocusAfterTabSwitch, to the URL bar for a tab
 * that last had it). The window is raised first: a covered window's page is not active on macOS.
 */
async function tabShown(browser: XULBrowserElement) {
  await SimpleTest.promiseFocus(window);
  const switcher = () => (gBrowser as unknown as { _switcher?: { visibleTab: unknown } })._switcher;
  await waitUntil(
    () =>
      !!browser.browsingContext?.isActive &&
      (switcher()?.visibleTab ?? gBrowser.selectedTab) === gBrowser.selectedTab,
    "the tab switch shows the tab",
  );
}

/**
 * Records every keydown the page sees, in the capture phase on its window, as `key`, or `!key` if
 * something upstream prevented it. Resolves once the listener is in place in the content process.
 */
async function recordPageKeys(browser: XULBrowserElement) {
  await SpecialPowers.spawn(browser, [], () => {
    content.wrappedJSObject.vimmaKeys = [];
    content.addEventListener(
      "keydown",
      (e) => content.wrappedJSObject.vimmaKeys.push(e.defaultPrevented ? `!${e.key}` : e.key),
      true,
    );
  });
}

/** The keys recordPageKeys has seen so far. */
function pageKeys(browser: XULBrowserElement): Promise<string[]> {
  return SpecialPowers.spawn(browser, [], () => [...content.wrappedJSObject.vimmaKeys]);
}

/**
 * Resolves true once recordPageKeys has seen one of `entries` (e.g. ["j"] for an unprevented j,
 * ["j", "!j"] for either), or false after `ms`, so a swallowed key fails an assertion instead of
 * timing out the whole file.
 */
function waitForPageKey(
  browser: XULBrowserElement,
  entries: string[],
  ms: number = 5000,
): Promise<boolean> {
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
 */
function bindUnbuiltPrefixKey(): string {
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
 * @param pane  the hash, such as "home"
 */
async function openSettingsPane(
  pane: string,
  selectors: string | string[],
  check: (doc: Document, el: HTMLElement) => Promise<void> | void,
) {
  const wanted = typeof selectors === "string" ? [selectors] : selectors;
  await BrowserTestUtils.withNewTab(`about:preferences#${pane}`, async (browser) => {
    const doc = browser.contentDocument as Document;
    for (const selector of wanted) {
      info(`Waiting for Settings' ${pane} pane to build ${selector}`);
      await TestUtils.waitForCondition(
        () => doc.querySelector(selector),
        `Settings' ${pane} pane builds ${selector}`,
      );
    }
    await check(doc, doc.querySelector(wanted[0]) as HTMLElement);
  });
}

/**
 * The browsing context of `browser`. A loaded tab's browser has one; a browser without a frame
 * loader (a lazy tab's) has none, and the test fails here, as a read through it would.
 */
function contextOf(browser: MozBrowser): CanonicalBrowsingContext {
  const bc = browser.browsingContext;
  if (!bc) throw new Error("the browser has no browsing context");
  return bc;
}

/**
 * The web progress of `browser`'s context; the test fails here when it has none, as a read
 * through it would.
 */
function webProgressOf(browser: MozBrowser): nsIWebProgress {
  const progress = browser.webProgress;
  if (!progress) throw new Error("the browser has no web progress");
  return progress;
}

/**
 * The principal of the page in `browser`; the test fails here before a remote browser's first
 * page has committed, as a read through it would.
 */
function contentPrincipalOf(browser: MozBrowser): nsIPrincipal {
  const principal = browser.contentPrincipal;
  if (!principal) throw new Error("the browser has no content principal");
  return principal;
}

/** The document (window global) `bc` shows now; the test fails here when it shows none. */
function windowGlobalOf(bc: CanonicalBrowsingContext | null | undefined): WindowGlobalParent {
  const wg = bc?.currentWindowGlobal;
  if (!wg) throw new Error("the browsing context shows no document");
  return wg;
}

/** The back/forward list of `browser`'s tab; the test fails here when its context keeps none. */
function historyOf(browser: MozBrowser) {
  const history = contextOf(browser).sessionHistory;
  if (!history) throw new Error("the browsing context keeps no history");
  return history;
}

/**
 * Unloads `tab` as Firefox's Unload Tab, its tab unloader and `tabs.discard` do: its state
 * flushed to SessionStore first (prepareDiscardBrowser), then discarded, past any dialog. A bare
 * discardBrowser leaves SessionStore without the tab's latest state until an update from the
 * discarded page arrives; a tab restored before that shows about:blank and stays `pending`.
 * @returns whether Firefox unloaded it
 */
async function unloadTab(tab: MozTabbrowserTab): Promise<boolean> {
  const tabbrowser = (tab.ownerDocument.defaultView as BrowserWindow).gBrowser;
  await tabbrowser.prepareDiscardBrowser(tab);
  return tabbrowser.discardBrowser(tab, true);
}

// Shared waits and readers (#2395). Test files used to define these one by one, in variants
// that differed in ways a reader does not see: a 5 s or a 15 s wait, a `:` sent before the page
// had focus, a notice read while hidden. Each one here has one meaning; a file that needs another
// keeps its own helper. Their names are not the files' own (`until`, `runCommand`, `noticeText`,
// `promptText`): head.js and the test file load into one scope, where a file's `const until`
// after a `function until` here is a redeclaration, a SyntaxError that stops the file.

/** The window's Vimma state, as the host keeps it. */
function vimmaStateOf(win: BrowserWindow) {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const state = VimmaHost._state(win);
  if (!state) throw new Error("Vimma has no state for this window");
  return state;
}

/**
 * Resolves once `cond` is true, checking every 50 ms for up to 20 s, longer than nearly every
 * local copy waited (5 to 15 s, #2395): a wait that holds is as fast as before, and on a loaded
 * runner a slow step still gets there. A wait that never holds fails the test with `msg`.
 */
function waitUntil(cond: () => unknown, msg: string) {
  return TestUtils.waitForCondition(cond, msg, 50, 400);
}

/**
 * Resolves once the page in `browser` is in `mode` ("normal", "insert", …), as the host keeps
 * the mode of each page.
 */
function waitForMode(browser: MozBrowser, mode: string) {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  return waitUntil(() => VimmaHost._browserMode(browser) === mode, `the page is in ${mode} mode`);
}

/**
 * Runs `:line` as a user does from the selected page of `win`: once the page has loaded and has
 * focus and the window is in normal mode, `:` opens the command line, and the line is typed into
 * it and run with Enter. A notice still showing is hidden first, so that waitForNotice sees only
 * what the command says.
 */
async function runCommandLine(line: string, win: BrowserWindow = window) {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const tab = win.gBrowser.selectedTab;
  const browser = tab.linkedBrowser;
  await waitUntil(
    () => !tab.hasAttribute("pending") && !browser.webProgress?.isLoadingDocument,
    "the selected page has loaded",
  );
  // focusContent checks focus against the test's own window, so another window gets the same
  // checks here.
  if (win === window) await focusContent(browser);
  else {
    await SimpleTest.promiseFocus(browser);
    await waitUntil(() => win.document.activeElement === browser, "focus is in the browser");
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => content.document.hasFocus()),
      "the page has focus",
    );
  }
  const state = vimmaStateOf(win);
  await waitUntil(() => VimmaHost._mode(state) === "normal", `normal mode, to run :${line}`);
  state.notice.hide();
  EventUtils.synthesizeKey(":", { shiftKey: true }, win);
  await waitUntil(
    () => VimmaHost._mode(state) === "command",
    `the command line opens for :${line}`,
  );
  EventUtils.sendString(line, win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
}

/**
 * The text of the status bar's notice while it is shown, and "" while it is hidden: a hidden
 * notice keeps its last text, which a check must not read as said again.
 */
function shownNoticeText(win: BrowserWindow = window) {
  const el = win.document.getElementById("vimma-notice");
  return el?.matches(":popover-open") ? (el.textContent ?? "") : "";
}

/**
 * Resolves with the notice's text once a shown notice is `want`, or matches it when it is a
 * RegExp; fails naming what it waited for and what the notice said.
 */
async function waitForNotice(want: string | RegExp, win: BrowserWindow = window): Promise<string> {
  const holds = () => {
    const text = shownNoticeText(win);
    return typeof want === "string" ? text === want : want.test(text);
  };
  await waitUntil(holds, `the notice says ${want}`).catch(() => {
    throw new Error(`the notice did not say ${want}; it says "${shownNoticeText(win)}"`);
  });
  return shownNoticeText(win);
}

/**
 * The question of the prompt (rename, add, a y/N) while it is open, trimmed, and "" while it is
 * closed.
 */
function shownPromptText(win: BrowserWindow = window) {
  const el = win.document.getElementById("vimma-rename");
  if (!el || el.hidden) return "";
  return (el.querySelector(".vimma-cmdline-prompt")?.textContent ?? "").trim();
}

/**
 * The oldest question the agent gate is waiting on an answer to, once there is one. It keeps the
 * name the agent and MCP tests gave their own copies: every copy was a function declaration and
 * moved here, and a test's own `const question` lives inside a function, where it shadows this
 * one rather than redeclaring it.
 */
async function question(): Promise<AskedQuestion> {
  const { AgentGate } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  );
  await waitUntil(() => AgentGate.waiting.length > 0, "a question waits");
  return AgentGate.waiting[0] as AskedQuestion;
}

/**
 * The absolute path of `parts` in this checkout (issue #2443). `npm run mochitest` passes the
 * checkout as VIMMA_REPO: a test cannot find it from its own file, as a test written in TypeScript
 * runs from an erased copy under engine/ rather than through surfer's link into the checkout.
 */
function repoPath(...parts: string[]): string {
  const repo = Services.env.get("VIMMA_REPO");
  if (!repo) {
    throw new Error(
      "VIMMA_REPO is not set: run the mochitests with `npm run mochitest`, which passes the " +
        "checkout's path, or set VIMMA_REPO=<checkout> for a bare `./mach mochitest`",
    );
  }
  return PathUtils.join(repo, ...parts);
}

// Diagnostic for #1762: the harness fails a file when vsync is still on 5 s after its cleanups,
// without saying what asked for frames. Registered from a cleanup so that it runs after every
// cleanup the test file registered; it prints only when vsync is still on 1 s later.
registerCleanupFunction(() =>
  registerCleanupFunction(async () => {
    // types/firefox.d.ts types only the ChromeUtils members the product uses.
    const chromeUtils = ChromeUtils as unknown as { vsyncEnabled(): boolean };
    const until = Date.now() + 1000;
    while (chromeUtils.vsyncEnabled() && Date.now() < until) await TestUtils.waitForTick();
    if (!chromeUtils.vsyncEnabled()) return;
    const log = (s: string) => info(`vsync still on after 1 s: ${s}`);
    const describe = (a: Animation) => {
      const el = (a.effect as KeyframeEffect | null)?.target;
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
      for (const tab of (win as Partial<BrowserWindow>).gBrowser?.tabs ?? []) {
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

// The built-in agent remembers in this pref that a task was sent (docs/specs/agent-chat-v2.md
// Behaviour 28), so every file that sends one sets it, as the product does in a profile. Put back
// as the file found it, before the leak guard below reads the prefs, so that the next file starts
// from a profile in which no task was sent and the guard still reports every pref a test sets.
{
  const SENT_PREF = "vimma.agent.sentTask";
  const sentAtStart = Services.prefs.getBoolPref(SENT_PREF, false);
  const hadValue = Services.prefs.prefHasUserValue(SENT_PREF);
  registerCleanupFunction(() => {
    if (hadValue) Services.prefs.setBoolPref(SENT_PREF, sentAtStart);
    else Services.prefs.clearUserPref(SENT_PREF);
  });
}

// Leak guard: Vimma's state outlives a test file in the browser that runs the next one, so a
// file that ends with a workspace shown, a split open, a question waiting or a pref changed
// fails a later file that never touched it, and only when the shards put the two side by side
// (#1833, #1859, #1905). The harness already fails a file that leaves a tab, a window or a XUL
// popup behind; this adds Vimma's own state. It fails the file that leaks, naming the leak, then
// puts the state back where it can, so the next file starts clean. Registered from a cleanup,
// like the vsync diagnostic above, so that it runs after every cleanup the file registered.
{
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const { AgentGate } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  );
  const { VimmaControl } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
  );
  const { WindowWorkspaces } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  );
  const { WorkspaceStore } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  );
  const { PaneViews } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/split/PaneView.mjs",
  );

  /** Vimma's prefs with a user value, by name. */
  const vimmaPrefs = () => {
    const prefs: Map<string, string | number | boolean> = new Map();
    for (const name of Services.prefs.getChildList("vimma.")) {
      if (!Services.prefs.prefHasUserValue(name)) continue;
      const type = Services.prefs.getPrefType(name);
      prefs.set(
        name,
        type === Services.prefs.PREF_BOOL
          ? Services.prefs.getBoolPref(name)
          : type === Services.prefs.PREF_INT
            ? Services.prefs.getIntPref(name)
            : Services.prefs.getStringPref(name),
      );
    }
    return prefs;
  };
  /** The workspaces defined, by name. */
  const definedWorkspaces = () =>
    WorkspaceStore.definitions.workspaces
      .map((w: { name: string }) => w.name)
      .sort()
      .join(", ");

  /**
   * Where `win`'s workspaces model and its open tabs disagree (#1914): ids the model holds that
   * name no open tab, and open tabs it does not hold. Nothing while a restore is pending.
   */
  const outOfStep = (win: BrowserWindow) => {
    const ww = WindowWorkspaces.get(win);
    const model = ww?.model;
    if (!ww || !model || ww.health().pending) return { gone: [], loose: [] };
    const gone = model.workspaces.flatMap((w) =>
      w.tabs.filter((id) => !ww.tabOf(id)).map((id) => `${w.name}:${id}`),
    );
    const listed = new Set(model.workspaces.flatMap((w) => w.tabs));
    const loose = win.gBrowser.tabs.filter(
      (t) => !t.pinned && !t.closing && !listed.has(ww.idOf(t)),
    );
    return { gone, loose };
  };

  // What the file found when it started: a leak an earlier file left is that file's failure,
  // where the guard cannot put it back, so it is not failed again here.
  const startPrefs = vimmaPrefs();
  const startWorkspaces = definedWorkspaces();
  const startShown = WindowWorkspaces.get(window)?.model?.active ?? null;
  const startOutOfStep = outOfStep(window);
  const startQuestions = new Set(AgentGate.waiting.map((q) => q.id));
  const startSockets = VimmaControl.connections + VimmaControl.waiting;

  registerCleanupFunction(() =>
    registerCleanupFunction(async function checkVimmaLeaks() {
      // Prefs a file pushed with SpecialPowers.pushPrefEnv are its own; the harness pops them
      // after the cleanups, so pop them first.
      await SpecialPowers.flushPrefEnv();
      const leak = (what: string) => Assert.ok(false, `leak guard: the test file left ${what}`);

      for (const win of Services.wm.getEnumerator("navigator:browser")) {
        const bw = win as BrowserWindow;
        const where = bw === window ? "" : ` in another window`;
        const state = VimmaHost._state(bw);
        if (state) {
          // Every prompt, picker, panel and overlay of the window says whether it is open.
          for (const [name, part] of Object.entries(state)) {
            if (!part || typeof part !== "object" || !("isOpen" in part) || part.isOpen !== true) {
              continue;
            }
            leak(`Vimma's ${name} open${where}`);
            const open = part as { close?: () => void; hide?: () => void };
            if (open.close) open.close();
            else open.hide?.();
          }
          const pending = state.dispatcher.pending();
          if (pending.length) {
            leak(`a key sequence pending${where}: ${pending.join(" ")}`);
            VimmaHost._cancelPending(bw, state);
          }
          if (state.hint) {
            leak(`hint mode on${where}`);
            VimmaHost._cancelHints(state);
          }
          // A notice ends on its own timer, so one is often still showing when a file ends, and
          // the next file can start within it: one left by browser_vimma_site_permissions.ts
          // failed a later "nothing is refused" check. Hidden and logged, not failed.
          if (state.notice.el?.matches(":popover-open")) {
            info(`leak guard: hid a notice still showing${where}: ${state.notice.el.textContent}`);
            state.notice.hide();
          }
        }
        const ww = WindowWorkspaces.get(bw);
        const model = ww?.model;
        if (ww && model) {
          const before = bw === window ? startOutOfStep : { gone: [], loose: [] };
          const { gone, loose } = outOfStep(bw);
          const newGone = gone.filter((g) => !before.gone.includes(g));
          if (newGone.length)
            leak(`the workspaces model holding closed tab(s)${where}: ${newGone}`);
          const newLoose = loose.filter((t) => !before.loose.includes(t));
          if (newLoose.length) leak(`${newLoose.length} tab(s) in no workspace${where}`);
          if (bw === window && startShown && model.active !== startShown) {
            const shown = model.workspaces.find((w) => w.id === model.active)?.name;
            leak(`workspace ${shown} shown, not the one shown when it started`);
            ww.switchTo({ id: startShown });
          }
        }
        // After the switch back, which can show a split of that workspace.
        const view = PaneViews.get(bw);
        if (view?.panes) {
          leak(`a split open${where}`);
          while (view.panes) view.close();
        }
      }

      for (const q of AgentGate.waiting) {
        if (!startQuestions.has(q.id)) leak(`an agent question waiting: ${JSON.stringify(q)}`);
      }
      const sockets = VimmaControl.connections + VimmaControl.waiting;
      if (sockets > startSockets)
        leak(`${sockets - startSockets} control socket connection(s) open`);

      const workspaces = definedWorkspaces();
      if (workspaces !== startWorkspaces) {
        leak(`the workspaces defined changed: [${startWorkspaces}] became [${workspaces}]`);
      }
      const prefs = vimmaPrefs();
      for (const name of new Set([...startPrefs.keys(), ...prefs.keys()])) {
        const was = startPrefs.get(name);
        const now = prefs.get(name);
        if (was === now) continue;
        leak(`pref ${name} ${JSON.stringify(was)} set to ${JSON.stringify(now)}`);
        if (was === undefined) Services.prefs.clearUserPref(name);
        else if (typeof was === "boolean") Services.prefs.setBoolPref(name, was);
        else if (typeof was === "number") Services.prefs.setIntPref(name, was);
        else Services.prefs.setStringPref(name, was);
      }
    }),
  );
}

// VIMMA_SLOW_TAB_SWITCH=<ms> (`--setenv`): makes each tab switch as slow as on the macOS runner,
// 300 to 400 ms, where a test that acts on a tab before the switch has shown it fails
// (docs/runbook/testing.md). Firefox's tab switcher (AsyncTabSwitcher) hears each tab's layers
// and each paint `ms` late, while every other listener still gets them on time. Off unless set.
{
  const ms = Number(Services.env.get("VIMMA_SLOW_TAB_SWITCH") || 0);
  if (ms > 0) {
    const { AsyncTabSwitcher } = ChromeUtils.importESModule(
      "moz-src:///browser/components/tabbrowser/AsyncTabSwitcher.sys.mjs",
    );
    const proto = AsyncTabSwitcher.prototype;
    const handle = proto.handleEvent;
    proto.handleEvent = function (
      this: { tabbrowser: { _switcher: unknown } },
      e: Event,
      delayed?: boolean,
    ) {
      // An event the busy switcher queued comes back with `delayed`, which it checks; it was late
      // once already.
      if (delayed || (e.type !== "MozLayerTreeReady" && e.type !== "MozAfterPaint")) {
        handle.call(this, e, delayed);
        return;
      }
      // The event's fields, read now: the event object is reused once its dispatch ends.
      const late = {
        type: e.type,
        originalTarget: e.originalTarget,
        transactionId: (e as Event & { transactionId?: number }).transactionId,
      };
      // A switcher that finished meanwhile is gone: a new switch makes its own.
      setTimeout(() => {
        if (this.tabbrowser._switcher === this) handle.call(this, late as unknown as Event);
      }, ms);
    };
    registerCleanupFunction(() => {
      proto.handleEvent = handle;
    });
  }
}
