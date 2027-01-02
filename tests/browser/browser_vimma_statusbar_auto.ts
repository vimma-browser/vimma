/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/statusbar-hide.md. `[statusbar] show = "auto"` takes the bar out of the layout
// and draws it over the page's last line while it shows; it hides only in normal mode with
// nothing pending, loading, revealing or held. The first task is the spec's feasibility check:
// the overlaid bar paints over both panes of a split, the side panel and a toolbox docked at the
// bottom, and Firefox's link status panel can sit above it. `toggle_statusbar`, bound only in
// config.toml, and `:statusbar [always | auto]` switch every window; the agent role reaches
// neither.

"use strict";

/* global requestLongerTimeout, add_setup -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(6);

/* global waitUntil, focusContent, vimmaStateOf, waitForNotice, runCommandLine -- from head.js */
/* global connectAgent -- from head_vimma_control.js */
/* global XULBrowserWindow -- the browser window's global (browser.js) */

const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { DOMFullscreenTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/DOMFullscreenTestUtils.sys.mjs",
);
DOMFullscreenTestUtils.init(this, window);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${ROOT}file_vimma_plain.html`;
const HTTP_PAGE = PAGE.replace("https://", "http://");
const SLOW = `${ROOT}file_vimma_slow.sjs`;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-statusbar-auto-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
/** `[ui] notice_ms` in these tests: the reveal time is twice it, 1 s (decision 7). */
const NOTICE_MS = 500;
const REVEAL_MS = 2 * NOTICE_MS;

const $ = (id: string, win: Window = window) => win.document.getElementById(id);
const bar = (win: Window = window) => $("vimma-statusbar", win) as HTMLElement;
const root = (win: Window = window) => win.document.documentElement;
const hidden = (win: Window = window) => root(win).hasAttribute("vimma-statusbar-hidden");
const segText = (id: string, win: Window = window) =>
  bar(win).querySelector(`[data-segment="${id}"]`)?.textContent ?? null;

const waitHidden = (what = "the bar hides", win: Window = window) =>
  waitUntil(() => hidden(win), what);
const waitShown = (what = "the bar shows", win: Window = window) =>
  waitUntil(() => !hidden(win), what);

/**
 * Waits past the reveal time: what still shows the bar then holds it, rather than revealing it
 * for a moment. A fixed wait is the point of the check, not a guess at a slow step.
 */
const pastReveal = () => new Promise((r) => setTimeout(r, REVEAL_MS + 400));

async function writeConfig(...lines: string[]) {
  await IOUtils.writeUTF8(
    configFile,
    ["[ui]", `notice_ms = ${NOTICE_MS}`, ...lines, ""].join("\n"),
  );
  await ConfigHost.reload();
}

async function setShow(show: "always" | "auto") {
  await writeConfig("[statusbar]", `show = "${show}"`);
  Assert.equal(ConfigHost.config?.statusbar.show, show, `[statusbar] show = ${show}`);
  await waitUntil(
    () => root().hasAttribute("vimma-statusbar-auto") === (show === "auto"),
    `the window takes ${show}`,
  );
}

async function openPage(url = PAGE) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await focusContent(tab.linkedBrowser);
  return tab;
}

/** The element the chrome paints topmost at (x, y), as hit testing finds it. */
function topAt(x: number, y: number) {
  return document.elementFromPoint(x, y);
}

/** The bar shows at (x, its middle row): the topmost element there is the bar or inside it. */
function barOnTopAt(x: number, what: string) {
  const r = bar().getBoundingClientRect();
  const hit = topAt(x, r.top + r.height / 2);
  Assert.ok(
    !!hit && bar().contains(hit),
    `the bar paints over ${what} at x=${Math.round(x)} (topmost: ${hit?.id || hit?.localName})`,
  );
}

add_setup(async function () {
  await IOUtils.makeDirectory(dir);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      // `not secure` needs a page that stays on http:.
      ["dom.security.https_first", false],
      ["dom.security.https_first_schemeless", false],
    ],
  });
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1)
      BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    // The defaults write the pref back as it was before the file.
    await IOUtils.writeUTF8(configFile, "");
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  });
});

add_task(async function a_fixed_bar_paints_over_panes_and_the_side_panel() {
  await setShow("auto");

  const browserBox = $("browser") as HTMLElement;
  Assert.equal(getComputedStyle(bar()).position, "fixed", "the bar leaves the layout");
  Assert.equal(
    Math.round(browserBox.getBoundingClientRect().bottom),
    window.innerHeight,
    "the page area reaches the window's bottom edge",
  );
  Assert.equal(
    Math.round(bar().getBoundingClientRect().bottom),
    window.innerHeight,
    "the bar sits on the window's bottom edge",
  );

  // Two panes side by side.
  const a = (await openPage()) as SplitTab;
  const b = (await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE)) as SplitTab;
  gBrowser.selectedTab = a;
  await focusContent(a.linkedBrowser);
  const view = PaneViews.get(window) as PaneView;
  Assert.deepEqual(view.split("vertical", { tab: b }), { ok: true }, "split right");
  await waitUntil(
    () =>
      BrowserTestUtils.isVisible(a.linkedBrowser) && BrowserTestUtils.isVisible(b.linkedBrowser),
    "both panes show",
  );
  // A pending prefix holds the bar up (behaviour 4).
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  await waitUntil(() => segText("pending") === "prefix", "the prefix is pending");
  await waitShown();
  Assert.notEqual(getComputedStyle(bar()).visibility, "hidden", "the bar is painted");
  for (const tab of [a, b]) {
    const r = tab.linkedBrowser.getBoundingClientRect();
    Assert.equal(Math.round(r.bottom), window.innerHeight, "each pane reaches the bottom edge");
    barOnTopAt(r.left + r.width / 2, "a pane");
  }

  // The side panel on the left; it takes keys (PANEL mode), which shows the bar by itself.
  EventUtils.synthesizeKey("b");
  const panel = () => $("vimma-panel") as HTMLElement | null;
  await waitUntil(() => !!panel() && BrowserTestUtils.isVisible(panel()), "the side panel opens");
  await waitShown("the bar shows with the side panel");
  const pr = (panel() as HTMLElement).getBoundingClientRect();
  barOnTopAt(pr.left + pr.width / 2, "the side panel");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !BrowserTestUtils.isVisible(panel()), "the side panel closes");

  // Firefox's link status panel sits on the bar while the bar shows, never under it.
  await focusContent(a.linkedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  await waitShown("the bar shows again");
  XULBrowserWindow.setOverLink("https://example.com/a-link");
  const status = $("statuspanel") as HTMLElement;
  await waitUntil(() => BrowserTestUtils.isVisible(status), "the link status panel shows");
  const label = $("statuspanel-label") as HTMLElement;
  Assert.lessOrEqual(
    Math.round(label.getBoundingClientRect().bottom),
    Math.round(bar().getBoundingClientRect().top),
    "the link's address sits above the shown bar",
  );
  XULBrowserWindow.setOverLink("");
  EventUtils.synthesizeKey("KEY_Escape");

  // A toolbox docked at the bottom of the selected pane. Only this check opens one: the
  // module's own types are not part of the test's.
  const { loader } = ChromeUtils.importESModule("resource://devtools/shared/loader/Loader.sys.mjs");
  const { gDevTools } = loader.require("devtools/client/framework/devtools") as {
    gDevTools: {
      showToolboxForTab(
        tab: MozTabbrowserTab,
        options: { hostType: string },
      ): Promise<{ win: Window; destroy(): Promise<void> }>;
    };
  };
  const toolbox = await gDevTools.showToolboxForTab(a, { hostType: "bottom" });
  try {
    const frame = toolbox.win.browsingContext.embedderElement as HTMLElement;
    const fr = frame.getBoundingClientRect();
    Assert.greater(fr.height, 0, "the toolbox is docked");
    await focusContent(a.linkedBrowser);
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    await waitShown();
    barOnTopAt(fr.left + fr.width / 2, "a toolbox docked at the bottom");
    EventUtils.synthesizeKey("KEY_Escape");
  } finally {
    await toolbox.destroy();
  }

  // The live region keeps its box while the bar is hidden, so the mode is still announced
  // (behaviour 15, decision 16).
  await focusContent(a.linkedBrowser);
  await waitHidden();
  Assert.equal(getComputedStyle(bar()).visibility, "hidden", "the hidden bar is not painted");
  const live = bar().querySelector(".vimma-sb-live") as HTMLElement;
  Assert.equal(getComputedStyle(live).visibility, "visible", "the live region stays readable");
  Assert.notEqual(getComputedStyle(live).display, "none", "the live region keeps its box");
  Assert.equal(
    topAt(window.innerWidth / 2, window.innerHeight - 2)?.closest("#vimma-statusbar") ?? null,
    null,
    "the hidden bar takes no pointer",
  );

  while (view.panes) view.close();
  BrowserTestUtils.removeTab(b);
  BrowserTestUtils.removeTab(a);
});

add_task(async function always_is_unchanged() {
  await setShow("always");
  const tab = await openPage();
  await pastReveal();
  Assert.ok(!hidden(), "the bar never hides");
  Assert.notEqual(getComputedStyle(bar()).position, "fixed", "it keeps its row in the layout");
  Assert.equal(
    Math.round(bar().getBoundingClientRect().top),
    Math.round(($("browser") as HTMLElement).getBoundingClientRect().bottom),
    "the page area ends above it",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function auto_gives_the_page_the_last_line_and_never_resizes_it() {
  await setShow("auto");
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  await waitHidden("the bar hides on a loaded page in normal mode");
  await SpecialPowers.spawn(browser, [], () => {
    const w = content.wrappedJSObject as Window & { resizes: number; heights: number[] };
    w.resizes = 0;
    w.heights = [content.innerHeight];
    content.addEventListener("resize", () => w.resizes++);
  });
  // `:` shows the bar; Esc hides it after the reveal time.
  EventUtils.synthesizeKey(":", { shiftKey: true });
  await waitShown("the command line shows the bar");
  await SpecialPowers.spawn(browser, [], () => {
    const w = content.wrappedJSObject as Window & { heights: number[] };
    w.heights.push(content.innerHeight);
  });
  EventUtils.synthesizeKey("KEY_Escape");
  await waitHidden("leaving the command line hides it again");
  const { resizes, heights } = await SpecialPowers.spawn(browser, [], () => {
    const w = content.wrappedJSObject as Window & { resizes: number; heights: number[] };
    return { resizes: w.resizes, heights: [...w.heights, content.innerHeight] };
  });
  Assert.equal(resizes, 0, "no resize event reached the page");
  Assert.equal(new Set(heights).size, 1, `innerHeight never changed (${heights.join(", ")})`);
  Assert.equal(
    Math.round(browser.getBoundingClientRect().bottom),
    window.innerHeight,
    "the page reaches the window's bottom edge",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function insert_mode_shows_the_bar_with_the_address() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const input = content.document.createElement("input");
    content.document.body.append(input);
    input.focus();
  });
  await waitUntil(() => VimmaHost._browserMode(tab.linkedBrowser) === "insert", "insert mode");
  await waitShown("a focused field shows the bar");
  await pastReveal();
  Assert.ok(!hidden(), "and keeps it for the whole of insert mode");
  Assert.ok(segText("url")?.split("/")[0] === "example.com", "the shown bar names the site");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.activeElement as HTMLElement).blur();
  });
  await waitHidden("normal mode again hides it after the reveal time");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_command_line_sits_on_the_bar() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  EventUtils.synthesizeKey(":", { shiftKey: true });
  await waitShown();
  const panel = document.querySelector("#vimma-cmdline .vimma-cmdline-panel") as HTMLElement;
  await waitUntil(() => BrowserTestUtils.isVisible(panel), "the command line opens");
  Assert.equal(
    Math.round(panel.getBoundingClientRect().bottom),
    Math.round(bar().getBoundingClientRect().top),
    "the command line ends where the bar starts",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_load_and_a_pushstate_show_the_bar_for_the_reveal_time() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.history.pushState({}, "", "#moved");
  });
  await waitShown("an address change without a load shows the bar");
  await waitHidden("and it hides after the reveal time");
  // A title alone never does (decision 6).
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.title = "another title";
  });
  await waitUntil(() => tab.label === "another title", "the title changed");
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  Assert.ok(hidden(), "a title change does not show the bar");

  // A load that lasts: the bar shows for all of it (behaviour 13's line is on it).
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, SLOW);
  await waitUntil(() => tab.hasAttribute("busy"), "the page loads");
  await waitShown("the load shows the bar");
  await pastReveal();
  Assert.ok(tab.hasAttribute("busy"), "the page is still loading");
  Assert.ok(!hidden(), "the bar shows for the whole load");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function selecting_a_tab_shows_the_bar() {
  await setShow("auto");
  const first = await openPage();
  const second = await openPage();
  await waitHidden();
  gBrowser.selectedTab = first;
  await waitShown("selecting another tab shows the bar");
  await waitHidden("for the reveal time");
  BrowserTestUtils.removeTab(second);
  BrowserTestUtils.removeTab(first);
});

add_task(async function not_secure_and_a_config_error_hold_the_bar() {
  await setShow("auto");
  const tab = await openPage(HTTP_PAGE);
  await waitUntil(() => segText("security") === "not secure", "an http: page says not secure");
  await pastReveal();
  Assert.ok(!hidden(), "not secure holds the bar");
  BrowserTestUtils.removeTab(tab);

  const safe = await openPage();
  await waitHidden();
  // A broken line: the last good config (auto) stays, and the error holds the bar.
  await writeConfig("[statusbar]", 'show = "auto"', "bogus = 1");
  await waitUntil(() => segText("error") !== null, "the bar shows the config error");
  Assert.ok(root().hasAttribute("vimma-statusbar-auto"), "the last good config stays");
  await pastReveal();
  Assert.ok(!hidden(), "the config error holds the bar");
  await setShow("auto");
  await waitHidden("a fixed file lets it hide again");
  BrowserTestUtils.removeTab(safe);
});

add_task(async function a_reload_applies_the_line_to_open_windows() {
  await setShow("always");
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    await setShow("auto");
    await waitUntil(() => root(win).hasAttribute("vimma-statusbar-auto"), "the other window too");
    await setShow("always");
    await waitUntil(() => !root(win).hasAttribute("vimma-statusbar-auto"), "and back");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(async function dom_fullscreen_hides_and_f11_follows_the_setting() {
  await setShow("auto");
  const tab = await openPage();
  await DOMFullscreenTestUtils.changeFullscreen(tab.linkedBrowser, true);
  Assert.ok(!BrowserTestUtils.isVisible(bar()), "a page's fullscreen hides the bar");
  await DOMFullscreenTestUtils.changeFullscreen(tab.linkedBrowser, false);

  const entered = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = true;
  await entered;
  await waitUntil(() => root().hasAttribute("inFullscreen"), "F11 fullscreen");
  await focusContent(tab.linkedBrowser);
  await waitHidden("F11 follows auto: the bar hides while the page is read");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  await waitShown("and shows with a pending prefix");
  EventUtils.synthesizeKey("KEY_Escape");
  const left = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = false;
  await left;
  await waitUntil(() => !root().hasAttribute("inFullscreen"), "left fullscreen");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_private_window_says_private_when_the_bar_shows() {
  await setShow("auto");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await waitUntil(() => root(priv).hasAttribute("vimma-statusbar-auto"), "it takes auto");
    await waitUntil(() => bar(priv).textContent.includes("private"), "its bar says private");
    // A new window's focus is in the address bar, insert mode: a page read in normal mode.
    const browser = priv.gBrowser.selectedBrowser;
    BrowserTestUtils.startLoadingURIString(browser, PAGE);
    await BrowserTestUtils.browserLoaded(browser, false, PAGE);
    await SimpleTest.promiseFocus(browser);
    await waitUntil(() => priv.document.activeElement === browser, "focus is in the page");
    await waitHidden("it hides by the same rule", priv);
    EventUtils.synthesizeKey("b", { ctrlKey: true }, priv);
    await waitShown("a pending prefix shows it", priv);
    Assert.ok(bar(priv).textContent.includes("private"), "and the shown bar says private");
    EventUtils.synthesizeKey("KEY_Escape", {}, priv);
  } finally {
    await BrowserTestUtils.closeWindow(priv);
  }
});

add_task(async function a_notice_sits_at_the_foot_while_hidden_and_above_the_bar_while_shown() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  const notice = () => $("vimma-notice") as HTMLElement;
  vimmaStateOf(window).notice.show("hidden bar");
  await waitForNotice("hidden bar");
  const foot = window.innerHeight - notice().getBoundingClientRect().bottom;
  Assert.lessOrEqual(foot, 10, `the notice sits at the window's foot (${foot}px above it)`);
  vimmaStateOf(window).notice.hide();

  EventUtils.synthesizeKey("b", { ctrlKey: true });
  await waitShown();
  vimmaStateOf(window).notice.show("shown bar");
  await waitForNotice("shown bar");
  Assert.lessOrEqual(
    notice().getBoundingClientRect().bottom,
    bar().getBoundingClientRect().top,
    "the notice sits above the shown bar",
  );
  vimmaStateOf(window).notice.hide();
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_overlaid_bar_is_opaque_takes_the_theme_and_has_no_transition() {
  await setShow("auto");
  const tab = await openPage();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  await waitShown();
  const style = getComputedStyle(bar());
  const bg = style.backgroundColor;
  const alpha = /rgba\(.*,\s*([\d.]+)\)$/.exec(bg)?.[1];
  Assert.ok(alpha === undefined || Number(alpha) === 1, `the bar is opaque (${bg})`);
  // The theme's token, resolved on an element of the same document.
  const probe = document.createElement("div");
  probe.style.backgroundColor = "var(--vimma-statusbar-bg)";
  document.body.append(probe);
  Assert.equal(bg, getComputedStyle(probe).backgroundColor, "its background is the theme's");
  probe.remove();
  Assert.ok(
    style.transitionDuration.split(",").every((d) => parseFloat(d) === 0),
    `showing and hiding have no transition (${style.transitionDuration})`,
  );
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_failed_render_shows_the_bar() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  const bar = vimmaStateOf(window).statusBar as unknown as {
    input: () => unknown;
    schedule: () => void;
  };
  const input = bar.input;
  bar.input = () => {
    throw new Error("a render that fails (test)");
  };
  try {
    bar.schedule();
    await waitShown("a render that throws leaves the bar shown, never hidden");
  } finally {
    bar.input = input;
  }
  bar.schedule();
  await waitHidden("the next good render decides again");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_end_of_a_load_and_leaving_fullscreen_show_the_bar() {
  await setShow("auto");
  const tab = await openPage();
  await waitHidden();
  const other = PAGE.replace("example.com", "example.org");
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, other);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, other);
  await waitUntil(() => !tab.hasAttribute("busy"), "the load ended");
  Assert.ok(!hidden(), "the bar shows after the load ends");
  await waitHidden("for the reveal time");

  await DOMFullscreenTestUtils.changeFullscreen(tab.linkedBrowser, true);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.history.pushState({}, "", "#in-fullscreen");
  });
  await pastReveal();
  await DOMFullscreenTestUtils.changeFullscreen(tab.linkedBrowser, false);
  await waitShown("leaving a page's fullscreen shows the bar");
  await waitHidden("for the reveal time");
  BrowserTestUtils.removeTab(tab);
});

/** `toggle_statusbar`'s key in these tests: it has no default key (decision 13). */
const TOGGLE_KEYS = ["[keys]", 'toggle_statusbar = ["prefix+y"]'];

/** Whether every window in `wins` has `setting`, and the pref says it. */
const everyWindowIs = (setting: "always" | "auto", wins: Window[]) =>
  Services.prefs.getStringPref("vimma.ui.statusbar", "") === setting &&
  wins.every((w) => root(w).hasAttribute("vimma-statusbar-auto") === (setting === "auto"));

add_task(async function the_toggle_and_the_command_switch_every_window() {
  await writeConfig("[statusbar]", 'show = "always"', ...TOGGLE_KEYS);
  const tab = await openPage();
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const wins = [window, win];
  try {
    await SimpleTest.promiseFocus(window);
    // Behaviour 8: without a word it switches between the two, in every window.
    await runCommandLine("statusbar");
    await waitForNotice("status bar: auto");
    await waitUntil(() => everyWindowIs("auto", wins), ":statusbar switches every window to auto");
    await runCommandLine("statusbar");
    await waitForNotice("status bar: always");
    await waitUntil(() => everyWindowIs("always", wins), "and back to always");
    // A word sets a known state, also the one in force.
    for (const word of ["auto", "auto", "always", "always"] as const) {
      await runCommandLine(`statusbar ${word}`);
      await waitForNotice(`status bar: ${word}`);
      await waitUntil(() => everyWindowIs(word, wins), `:statusbar ${word}`);
    }
    await runCommandLine("statusbar never");
    await waitForNotice(':statusbar takes "always", "auto" or nothing');
    Assert.ok(everyWindowIs("always", wins), "a refused word changes nothing");

    // The user's own key runs the same toggle.
    await focusContent(tab.linkedBrowser);
    vimmaStateOf(window).notice.hide();
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("y");
    await waitForNotice("status bar: auto");
    await waitUntil(() => everyWindowIs("auto", wins), "the bound key switches every window");

    // The toggle lasts until the `show` line changes: a reload of the same file keeps it.
    await ConfigHost.reload();
    Assert.ok(everyWindowIs("auto", wins), "a reload of an unchanged line keeps the toggle");
  } finally {
    // As a restart would: the file's line (always) is in force again for the next task.
    Services.prefs.setStringPref("vimma.ui.statusbar", "always");
    await BrowserTestUtils.closeWindow(win);
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function the_agent_role_cannot_switch_it() {
  await writeConfig("[statusbar]", 'show = "always"', ...TOGGLE_KEYS);
  const tab = await openPage();
  const c = await connectAgent("statusbar-agent", { mcpOn: true });
  try {
    const id = String(tab.linkedBrowser.browserId);
    // Decision 14: vimma_keys reads the default keymap, whose whitelist has no command line,
    // prefix or statusbar.toggle.
    for (const keys of [
      ":statusbar<CR>",
      ":statusbar auto<CR>",
      "<C-b>y",
      ":toggle_statusbar<CR>",
    ]) {
      const r = await c.call("agent-keys", { tab: id, keys });
      Assert.equal(r.error?.code, "invalid-args", `${keys}: refused`);
    }
    // The full role's keys are not the agent role's.
    const sent = await c.call("send-keys", { keys: ":statusbar auto" });
    Assert.equal(sent.error?.code, "unknown-command", "send-keys is never an agent command");
    Assert.ok(everyWindowIs("always", [window]), "the setting is still always");
  } finally {
    c.close();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
    BrowserTestUtils.removeTab(tab);
  }
});
