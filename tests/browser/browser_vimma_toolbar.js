/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/toolbar-toggle.md. ctrl+b u hides Firefox's navigation toolbar in every
// window; focusing the address bar shows a minimal bar (the URL field only) over the page, which
// keeps its size; Enter and Esc hide it again; a permission prompt and the identity panel show
// the URL field with the site's identity, an add-on popup the full toolbar; permission prompts
// answer y and n; the bar, the field, its suggestions and the prompts follow the theme; the
// status bar says `not secure` and `private`; `[ui] toolbar` sets it from config.toml; the
// account panel has no mobile-app row.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(4);

/* global focusContent, waitUntil -- from head.js */
/* global BrowserCommands, PopupNotifications, SitePermissions, gCustomizeMode, gNavToolbox, CustomizableUI, PanelMultiView,
   PanelUI, AppMenuNotifications -- browser window globals (browser.js) */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { DEFAULT_HINT_CHARS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/hints.mjs",
);
const { PlacesTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PlacesTestUtils.sys.mjs",
);
const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs",
);
UrlbarTestUtils.init(this);

const PREF = "vimma.ui.toolbar.hidden";
const HIDDEN = "vimma-toolbar-hidden";
const REVEALED = "vimma-toolbar-revealed";
const MINIMAL = "vimma-toolbar-minimal";
const PROMPT = "vimma-toolbar-prompt";
const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PLAIN = DIR + "file_vimma_plain.html";
/** A bookmarked page that is not the one open (Firefox leaves the current page out). */
const OTHER = PLAIN + "?other";
const HTTP_PLAIN = PLAIN.replace("https://", "http://");
const START_PAGE = "chrome://browser/content/vimma/start/start.html";
const VISIBLE = { visibilityProperty: true };

const dir = PathUtils.join(PathUtils.tempDir, `vimma-toolbar-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");

/**
 * What the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

/**
 * ctrl+b, then `key`, in `win`.
 * @param {string} key
 * @param {Window} [win]
 * @param {KeyEventOptions} [mods]
 */
function prefix(key, win = window, mods = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey(key, mods, win);
}

/**
 * @param {string} id
 * @param {Window} [win]
 */
const $ = (id, win = window) => win.document.getElementById(id);
/**
 * An element every browser window has (#nav-bar, #urlbar-container, the status bar); a read
 * through a missing one throws, as it did before.
 * @param {string} id
 */
const known = (id) => found($(id));
/** @param {Element | null | undefined} el */
const shows = (el) => !!el?.checkVisibility(VISIBLE);
/** @param {Window} [win] */
const root = (win = window) => win.document.documentElement;
/** @param {Window} [win] */
const barCollapsed = (win = window) => !shows($("nav-bar", win));
/** @param {Window} [win] */
const minimal = (win = window) => root(win).hasAttribute(MINIMAL);
/**
 * The URL field with the site's identity and the prompts' icons, still no buttons.
 * @param {Window} [win]
 */
const promptSize = (win = window) => minimal(win) && root(win).hasAttribute(PROMPT);
/** @param {Window} [win] */
const revealedFull = (win = window) =>
  root(win).hasAttribute(REVEALED) && !root(win).hasAttribute(MINIMAL);
/**
 * The text of the notice's polite live region, what a screen reader is given: another element
 * than the notice that shownNoticeText reads, so it stays local.
 * @param {Window} [win]
 */
const politeRegionText = (win = window) => $("vimma-notice-live", win)?.textContent ?? "";
/**
 * The window's Toolbar, which VimmaHost makes for each browser window; a read through a missing
 * state or toolbar throws, as it did before.
 * @param {BrowserWindow} [win]
 */
const toolbarOf = (win = window) => found(found(VimmaHost._state(win)).toolbar);
/**
 * @param {string} id
 * @param {Window} [win]
 */
const segText = (id, win = window) =>
  $("vimma-statusbar", win)?.querySelector(`[data-segment="${id}"]`)?.textContent ?? null;
/** The notification panel (PopupNotifications.panel, a <panel>), for its anchor. */
const promptPanel = () => /** @type {XULPopupElement} */ (PopupNotifications.panel);
/** The prompt the notification panel shows; a read through a missing one throws, as before. */
const promptEl = () =>
  /** @type {MozPopupNotification} */ (PopupNotifications.panel.firstElementChild);
/**
 * A prompt's keys line (toolbar.mts adds it), null before the first.
 * @param {Element} n
 */
const hintOf = (n) => n.querySelector(".vimma-prompt-keys");
/** @param {number} ms */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Hidden in every window, from the pref. */
async function hide() {
  Services.prefs.setBoolPref(PREF, true);
  await waitUntil(() => barCollapsed(), "the toolbar is hidden");
}

async function show() {
  Services.prefs.setBoolPref(PREF, false);
  await waitUntil(() => !barCollapsed(), "the toolbar is shown");
}

/** An example.com page, selected, focused, in normal mode. */
async function openPage(url = PLAIN) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

/** Leaves the URL bar: Esc until the page has focus, as a user would. */
async function escapeUrlbar() {
  for (let i = 0; i < 4 && gURLBar.focused; i++) {
    EventUtils.synthesizeKey("KEY_Escape");
    await new Promise((r) => requestAnimationFrame(r));
  }
  await waitUntil(() => !gURLBar.focused, "Esc leaves the URL bar");
}

/** Everything in the bar but the URL field itself: buttons, and the chrome around the field. */
const NOT_IN_MINIMAL = [
  "back-button",
  "stop-reload-button",
  "unified-extensions-button",
  "PanelUI-button",
  "PersonalToolbar",
  "identity-box",
  "trust-icon-container",
  "page-action-buttons",
];

/**
 * The minimal bar is up: only the URL field, no button and no identity chrome around it.
 * @param {string} what
 */
function assertMinimal(what) {
  Assert.ok(gURLBar.focused, `${what}: the URL bar has focus`);
  Assert.ok(shows(gURLBar.inputField), `${what}: the URL field is visible`);
  Assert.ok(minimal() && !promptSize(), `${what}: the bar is minimal`);
  Assert.ok(shows($("urlbar-container")), `${what}: the URL field shows`);
  for (const id of NOT_IN_MINIMAL) {
    Assert.ok(!shows($(id)), `${what}: #${id} does not show`);
  }
  for (const sel of [".searchmode-switcher", ".urlbar-go-button"]) {
    Assert.ok(!shows(gURLBar.querySelector(sel)), `${what}: ${sel} does not show`);
  }
  for (const el of known("nav-bar").querySelectorAll(".titlebar-buttonbox-container")) {
    Assert.ok(!shows(el), `${what}: the window controls do not show`);
  }
}

/**
 * The colour painted at (x, y) of this window, page included: what shows, whatever set it.
 * @param {number} x
 * @param {number} y
 */
async function pixel(x, y) {
  const global = found(window.browsingContext.currentWindowGlobal);
  const bitmap = await global.drawSnapshot(new DOMRect(x, y, 1, 1), 1, "rgb(255, 0, 255)");
  const canvas = /** @type {HTMLCanvasElement} */ (
    document.createElementNS("http://www.w3.org/1999/xhtml", "canvas")
  );
  canvas.width = 1;
  canvas.height = 1;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  ctx.drawImage(bitmap, 0, 0);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/** The page's own colour, which shows wherever nothing of the chrome covers it. */
const PAGE_COLOUR = "rgb(0, 128, 0)";

/**
 * The revealed address bar is its field alone (issue #1446): beside the field, on its row, the
 * page shows and takes the pointer, at both ends of the row, as it does with nothing revealed.
 * @param {string} what
 */
async function assertOnlyTheField(what) {
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const field = known("urlbar-container").getBoundingClientRect();
  const page = gBrowser.selectedBrowser;
  const y = Math.round(field.top + field.height / 2);
  const sides = /** @type {const} */ ([
    ["left", Math.round(field.left / 2)],
    ["right", Math.round((field.right + window.innerWidth) / 2)],
  ]);
  for (const [side, x] of sides) {
    Assert.ok(x < field.left || x > field.right, `${what}: ${side} of the field is off it`);
    Assert.equal(await pixel(x, y), PAGE_COLOUR, `${what}: the page shows ${side} of the field`);
    const hit = document.elementFromPoint(x, y);
    Assert.ok(
      !!hit && (hit === page || page.contains(hit) || hit.contains(page)),
      `${what}: the pointer ${side} of the field reaches the page, not ${hit?.id || hit?.localName}`,
    );
  }
  const inField = await pixel(Math.round(field.left + field.width / 2), y);
  Assert.notEqual(inField, PAGE_COLOUR, `${what}: the field itself covers the page`);
}

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.toolbars.bookmarks.visibility", "always"],
      ["browser.urlbar.suggest.searches", false],
      // The status bar's `not secure` needs a page that stays on http:.
      ["dom.security.https_first", false],
      ["dom.security.https_first_schemeless", false],
      ["browser.urlbar.suggest.history", true],
      ["browser.urlbar.suggest.bookmark", true],
      ["browser.urlbar.suggest.quicksuggest.sponsored", false],
      ["browser.urlbar.suggest.quicksuggest.nonsponsored", false],
    ],
  });
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(PREF);
    const view = PaneViews.get(window);
    while (view?.panes) view.close();
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
    await PlacesUtils.history.clear();
    await PlacesUtils.bookmarks.eraseEverything();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });
  // Decision 3 (changed 19 Nov 2026): a profile with no `[ui] toolbar` (here no config.toml at
  // all, browser.toml points the path at a missing file) starts with the toolbar hidden, and the
  // build's pref agrees with the config default, so no window shows it before the config is read.
  Assert.equal(
    Services.prefs.getDefaultBranch("").getBoolPref(PREF, false),
    true,
    `${PREF} defaults to true: the toolbar is hidden`,
  );
  Assert.equal(ConfigHost.config?.ui.toolbar, "hidden", "no config.toml: hidden");
  Assert.ok(barCollapsed() && root().hasAttribute(HIDDEN), "the toolbar is hidden by default");
});

// Decision 3 (changed 19 Nov 2026) and docs/security/06-chrome-ui-rendering.md C3: with the
// default, nothing set, the status bar carries the site and the warning the hidden bar did, and
// ctrl+b u reaches the site's identity block and its panel.
add_task(async function the_default_hidden_toolbar_keeps_the_security_cues() {
  Assert.ok(!Services.prefs.prefHasUserValue(PREF), "the build's default, no pref set");
  const tab = await openPage(HTTP_PLAIN);
  Assert.ok(barCollapsed(), "hidden");
  Assert.equal(tab.linkedBrowser.currentURI.scheme, "http", "the page stayed on http:");
  await waitUntil(() => segText("security") === "not secure", "an http: page says not secure");
  await waitUntil(
    () => !!segText("url")?.startsWith("http://") && hostShown(segText("url")) === "example.com",
    "with its http:// host",
  );
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, PLAIN);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PLAIN);
  await waitUntil(() => segText("security") === null, "an https: page says nothing");
  await waitUntil(() => hostShown(segText("url")) === "example.com", "and names its site");

  await focusContent(tab.linkedBrowser);
  prefix("u");
  await waitUntil(() => !barCollapsed(), "ctrl+b u shows the toolbar");
  const identity = [$("trust-icon-container"), $("identity-icon-box")].find(shows);
  Assert.ok(identity, "with the site's identity button");
  // The site's own panel: the trust panel, or the identity panel where it is off.
  const opened = BrowserTestUtils.waitForEvent(document, "popupshown", false, (e) =>
    ["trustpanel-popup", "identity-popup"].includes(/** @type {Element} */ (e.target).id),
  );
  EventUtils.synthesizeMouseAtCenter(found(identity), {});
  const panel = /** @type {XULPopupElement} */ ((await opened).target);
  Assert.equal(panel.state, "open", "its panel opens from it");
  PanelMultiView.hidePopup(panel);
  await waitUntil(() => panel.state === "closed", "the panel closes");
  await waitUntil(() => segText("security") === null, "shown: no security segment");
  gBrowser.removeTab(tab);
  // The tasks below start from the toolbar shown, as ctrl+b u left it.
  await show();
});

// 1, 13: every window; the notice, spoken; the notification bars stay; no accessible.
add_task(async function ctrl_b_u_hides_the_toolbar_in_every_window() {
  const win2 = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(window);
  const tab = await openPage();

  prefix("u");
  await waitUntil(() => barCollapsed() && barCollapsed(win2), "hidden in both windows");
  Assert.ok(Services.prefs.getBoolPref(PREF), "the pref says hidden");
  for (const w of [window, win2]) {
    Assert.ok(root(w).hasAttribute(HIDDEN), "the root says hidden");
    Assert.ok(!shows($("PersonalToolbar", w)), "the bookmarks toolbar hides too");
    Assert.ok(!shows(w.gURLBar), "the URL bar is not visible");
  }
  await waitUntil(
    () => politeRegionText() === "toolbar hidden",
    "the polite region says toolbar hidden",
  );
  Assert.ok(
    known("notifications-toolbar").checkVisibility(VISIBLE),
    "#notifications-toolbar is not hidden",
  );
  /** @type {nsIAccessibilityService} */
  const acc = Cc["@mozilla.org/accessibilityService;1"].getService(Ci.nsIAccessibilityService);
  Assert.strictEqual(
    acc.getAccessibleFor(gURLBar.inputField),
    null,
    "the hidden URL bar has no accessible",
  );

  await focusContent(tab.linkedBrowser);
  prefix("u");
  await waitUntil(() => !barCollapsed() && !barCollapsed(win2), "shown again in both windows");
  await waitUntil(() => politeRegionText() === "toolbar shown", "the notice says toolbar shown");
  Assert.ok(shows($("PersonalToolbar")), "the bookmarks toolbar is back");

  await BrowserTestUtils.closeWindow(win2);
  gBrowser.removeTab(tab);
});

// 2: every way to the URL bar shows the minimal bar, over the page, without moving the field.
add_task(async function focusing_the_url_bar_shows_the_minimal_bar() {
  const tab = await openPage();
  const container = known("urlbar-container").getBoundingClientRect();
  await hide();
  const browser = tab.linkedBrowser;
  const height = browser.getBoundingClientRect().height;
  // Hiding the bar gives the page its rows once; then nothing else may resize it.
  await TestUtils.waitForCondition(
    async () =>
      (await SpecialPowers.spawn(browser, [], () => content.innerHeight)) === Math.round(height),
    "the page has the toolbar's rows",
  );
  const inner = await SpecialPowers.spawn(browser, [], async () => {
    // The resize event of that change comes at a later refresh: let it pass first.
    for (let i = 0; i < 3; i++) await new Promise((r) => content.requestAnimationFrame(r));
    content.wrappedJSObject.vimmaResized = 0;
    content.addEventListener("resize", () => content.wrappedJSObject.vimmaResized++);
    return content.innerHeight;
  });

  /** @type {Array<[string, () => void]>} */
  const ways = [
    ["I", () => EventUtils.synthesizeKey("I", { shiftKey: true })],
    ["ctrl+l", () => EventUtils.synthesizeKey("l", { ctrlKey: true })],
    ["F6", () => EventUtils.synthesizeKey("KEY_F6")],
  ];
  for (const [what, press] of ways) {
    await focusContent(browser);
    Assert.ok(barCollapsed(), `${what}: hidden before`);
    press();
    await waitUntil(() => gURLBar.focused, `${what} focuses the URL bar`);
    assertMinimal(what);
    const now = known("urlbar-container").getBoundingClientRect();
    for (const k of /** @type {const} */ (["x", "y", "width", "height"])) {
      Assert.equal(now[k], container[k], `${what}: the URL field's ${k} is as with the toolbar`);
    }
    Assert.equal(
      browser.getBoundingClientRect().height,
      height,
      `${what}: the page keeps its height`,
    );
    await escapeUrlbar();
    await waitUntil(() => barCollapsed(), `${what}: leaving the URL bar hides it`);
  }
  const after = await SpecialPowers.spawn(browser, [], () => [
    content.innerHeight,
    content.wrappedJSObject.vimmaResized,
  ]);
  Assert.deepEqual(after, [inner, 0], "the page saw no resize");

  /** @type {Array<[string, () => void]>} */
  const newTabKeys = [
    ["t", () => EventUtils.synthesizeKey("t")],
    ["ctrl+b c", () => prefix("c")],
  ];
  for (const [what, keys] of newTabKeys) {
    await focusContent(browser);
    const opened = BrowserTestUtils.waitForNewTab(gBrowser);
    keys();
    const fresh = await opened;
    await waitUntil(() => gURLBar.focused, `${what}: the new tab's URL bar has focus`);
    assertMinimal(what);
    gBrowser.removeTab(fresh);
    await waitUntil(() => !gURLBar.focused || gBrowser.selectedTab === tab, "back to the page");
  }

  await focusContent(browser);
  prefix("v");
  await waitUntil(() => !!PaneViews.get(window)?.panes && gURLBar.focused, "ctrl+b v: a pane");
  assertMinimal("ctrl+b v");
  found(PaneViews.get(window)).close();
  await waitUntil(() => !PaneViews.get(window)?.panes, "the split is closed");

  // Typing, and Firefox's suggestions below the field, where they open with the toolbar shown.
  await PlacesUtils.bookmarks.insert({
    parentGuid: PlacesUtils.bookmarks.unfiledGuid,
    url: OTHER,
    title: "Vimma plain page",
  });
  await PlacesTestUtils.addVisits({ uri: OTHER, title: "Vimma plain page" });
  // Earlier test files leave their pages in history; one visited more often lists above the
  // bookmark, so the row to pick is found by its URL, not by its place in the list.
  const EARLIER = PLAIN + "?earlier";
  for (let i = 0; i < 3; i++) {
    await PlacesTestUtils.addVisits({ uri: EARLIER, title: "Vimma plain page" });
  }
  await Cc["@mozilla.org/places/frecency-recalculator;1"]
    .getService(Ci.nsIObserver)
    .wrappedJSObject.recalculateAnyOutdatedFrecencies();
  const typeAndMeasure = async () => {
    await focusContent(browser);
    EventUtils.synthesizeKey("I", { shiftKey: true });
    await waitUntil(() => gURLBar.focused, "I again");
    EventUtils.sendString("vimma plain");
    await waitUntil(() => gURLBar.value === "vimma plain", "the typed text is in the field");
    await waitUntil(
      () => gURLBar.view.isOpen && gURLBar.querySelectorAll(".urlbarView-row").length > 1,
      "the bookmark is a suggestion",
    );
    const view = found(gURLBar.querySelector(".urlbarView"));
    Assert.ok(view.matches(":popover-open"), "the view is an open popover");
    return view.getBoundingClientRect().top;
  };
  await show();
  const shownTop = await typeAndMeasure();
  await escapeUrlbar();
  await hide();
  const hiddenTop = await typeAndMeasure();
  Assert.equal(hiddenTop, shownTop, "the suggestions open where they do with the toolbar shown");
  Assert.greater(hiddenTop, gURLBar.inputField.getBoundingClientRect().top, "below the field");
  const loaded = BrowserTestUtils.browserLoaded(browser, false, OTHER);
  await UrlbarTestUtils.promiseSearchComplete(window);
  for (let i = 0; i < 10 && gURLBar.view.selectedResult?.payload.url !== OTHER; i++) {
    EventUtils.synthesizeKey("KEY_ArrowDown");
  }
  Assert.equal(gURLBar.view.selectedResult?.payload.url, OTHER, "the bookmark's row is selected");
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  await waitUntil(() => barCollapsed(), "Enter on a row loads it and hides the bar");

  await show();
  gBrowser.removeTab(tab);
});

// 2, tab-line behaviour 3 (issue #1446): the minimal bar is the URL field as a box of its own,
// not a band across the window: the page shows on both sides of it, with the tab line drawn and
// without it.
add_task(async function the_minimal_bar_is_the_field_alone() {
  const tab = await openPage();
  await SpecialPowers.spawn(tab.linkedBrowser, [PAGE_COLOUR], (colour) => {
    content.document.documentElement.style.background = colour;
    content.document.body.style.background = colour;
  });
  await hide();
  for (const line of ["off", "always"]) {
    await SpecialPowers.pushPrefEnv({ set: [["vimma.ui.tabline", line]] });
    const drawn = () => !!$("vimma-tabline")?.checkVisibility();
    await waitUntil(() => drawn() === (line === "always"), `tab line ${line}`);
    await focusContent(tab.linkedBrowser);
    EventUtils.synthesizeKey("l", { ctrlKey: true });
    await waitUntil(() => gURLBar.focused, `tab line ${line}: ctrl+l focuses the URL bar`);
    assertMinimal(`tab line ${line}`);
    await assertOnlyTheField(`tab line ${line}`);
    await escapeUrlbar();
    await waitUntil(() => barCollapsed(), "leaving the URL bar hides it");
    await SpecialPowers.popPrefEnv();
  }
  await show();
  gBrowser.removeTab(tab);
});

// 3, 4: Enter loads and hides; one Esc reverts and leaves (issue #1846).
add_task(async function enter_and_esc_hide_the_minimal_bar() {
  const tab = await openPage();
  await hide();
  const browser = tab.linkedBrowser;

  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused, "I");
  EventUtils.sendString(HTTP_PLAIN.replace("http://", "https://") + "?typed");
  const loaded = BrowserTestUtils.browserLoaded(browser, false, (u) => u.endsWith("?typed"));
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  await waitUntil(() => !gURLBar.focused && barCollapsed(), "Enter loads, and the bar hides");
  await waitUntil(() => document.activeElement === browser, "focus is in the page");

  await focusContent(browser);
  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused, "I");
  EventUtils.sendString("something else");
  await UrlbarTestUtils.promiseSearchComplete(window);
  Assert.ok(gURLBar.view.isOpen, "the typed text lists results");
  // One Esc closes the results, reverts the typed text and focuses the page (issue #1846).
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => document.activeElement === browser, "one Esc focuses the page");
  Assert.ok(!gURLBar.view.isOpen, "the results are closed");
  Assert.notEqual(gURLBar.value, "something else", "the typed text is reverted");
  Assert.equal(VimmaHost.status(window).mode, "normal", "in normal mode");
  await waitUntil(() => barCollapsed(), "and the bar hides");

  await show();
  gBrowser.removeTab(tab);
});

// 5: a permission prompt shows the URL field with the site's identity and hangs from its own
// icon.
add_task(async function a_permission_prompt_hangs_from_its_icon() {
  const tab = await openPage();
  await hide();
  let removed = false;
  const shown = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.navigator.geolocation.getCurrentPosition(
      () => {},
      () => {},
    );
  });
  await shown;
  const notification = PopupNotifications.getNotification("geolocation");
  Assert.ok(notification, "the geolocation prompt is up");
  const origRemove = notification.remove.bind(notification);
  notification.remove = () => {
    removed = true;
    origRemove();
  };
  Assert.ok(promptSize(), "the bar shows the URL field with the site's identity, not in full");
  for (const id of ["back-button", "unified-extensions-button", "PanelUI-button"]) {
    Assert.ok(!shows($(id)), `no #${id}`);
  }
  const anchor = promptPanel().anchorNode;
  Assert.equal(anchor?.id, "geo-notification-icon", "the prompt anchors to its own icon");
  Assert.ok(shows(anchor), "which is visible");
  // The site's identity: Firefox's lock (the trust icon) or its identity icon, whichever this
  // page shows.
  Assert.ok(
    [$("identity-icon"), $("trust-icon-container")].some(shows),
    "next to the site's identity",
  );
  await new Promise((r) => setTimeout(r, 700));
  Assert.equal(PopupNotifications.panel.state, "open", "the bar stays while the prompt is open");
  Assert.ok(!notification.dismissed && !removed, "the reveal dismissed nothing");

  const hidden = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popuphidden");
  promptEl().secondaryButton.click();
  await hidden;
  await waitUntil(() => barCollapsed(), "after Block the bar hides");
  gBrowser.removeTab(tab);
  await show();
});

// 5a: a permission prompt from the keyboard (decision 11a): y and n once it is armed, a key
// typed on through it starts the delay again, a field's keys never answer it, Tab moves focus
// onto its buttons, where Enter is the focused button's.
add_task(async function permission_prompts_answer_y_and_n() {
  const DELAY = 400;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const tab = await openPage();
  await hide();
  const browser = tab.linkedBrowser;
  const panel = PopupNotifications.panel;
  const principal = () => browser.contentPrincipal;
  const geo = () => SitePermissions.getForPrincipal(principal(), "geo", browser).state;
  const forget = () => SitePermissions.removeFromPrincipal(principal(), "geo", browser);
  /** Asks for the location; resolves with the prompt once it shows. */
  const ask = async () => {
    const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
    await SpecialPowers.spawn(browser, [], () => {
      content.navigator.geolocation.getCurrentPosition(
        () => {},
        () => {},
      );
    });
    await shown;
    return promptEl();
  };
  const closed = () => BrowserTestUtils.waitForEvent(panel, "popuphidden");

  let n = await ask();
  Assert.ok(!shows(hintOf(n)), "no keys hint before the prompt is armed");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.equal(panel.state, "open", "y before the prompt is armed answers nothing");
  await waitUntil(() => shows(hintOf(n)), "the keys hint shows once armed");
  Assert.ok(
    found(hintOf(n)).textContent.startsWith("y allow · n block"),
    found(hintOf(n)).textContent,
  );
  EventUtils.synthesizeKey("j");
  Assert.ok(!shows(hintOf(n)), "a key typed on through the prompt disarms it again");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.equal(panel.state, "open", "and y right after it answers nothing");
  Assert.equal(geo(), SitePermissions.UNKNOWN, "nothing decided yet");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  let hidden = closed();
  EventUtils.synthesizeKey("n");
  await hidden;
  Assert.equal(geo(), SitePermissions.BLOCK, "n blocks");
  forget();

  // A page field has focus: what is typed there is the field's.
  await SpecialPowers.spawn(browser, [], () => {
    const input = content.document.createElement("input");
    input.id = "vimma-prompt-field";
    content.document.body.append(input);
    input.focus();
  });
  n = await ask();
  await waitUntil(() => shows(hintOf(n)), "armed");
  EventUtils.synthesizeKey("y");
  EventUtils.synthesizeKey("n");
  await wait(DELAY / 2);
  Assert.equal(panel.state, "open", "y and n typed in a field answer nothing");
  const typed = await SpecialPowers.spawn(
    browser,
    [],
    // The field this test added above.
    () =>
      /** @type {HTMLInputElement} */ (content.document.getElementById("vimma-prompt-field")).value,
  );
  Assert.equal(typed, "yn", "they went into the field");
  Assert.equal(geo(), SitePermissions.UNKNOWN, "nothing decided");

  // Tab from the page: focus on the prompt's first button, with a visible ring; Enter there.
  await SpecialPowers.spawn(browser, [], () =>
    // The field above has focus; with nothing focused this throws, as before.
    /** @type {HTMLElement} */ (content.document.activeElement).blur(),
  );
  await focusContent(browser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey("KEY_Tab");
  const focused = () => {
    let el = Services.focus.focusedElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };
  /**
   * The shadow host of the tree `el` is in: undefined for no element, and for one in no shadow
   * tree (its root is the document, which has no `host`).
   * @param {Element | null} el
   */
  const hostOf = (el) => /** @type {Partial<ShadowRoot> | undefined} */ (el?.getRootNode())?.host;
  await waitUntil(() => n.contains(hostOf(focused()) ?? focused()), "Tab: in the prompt");
  // With nothing focused, the reads of `inner` below throw, as before.
  const inner = found(focused());
  // An element outside a shadow tree has no host, and a prompt without the button has none.
  Assert.ok(n.secondaryButton, "the prompt has a secondary button");
  Assert.strictEqual(
    /** @type {Partial<ShadowRoot>} */ (inner.getRootNode()).host,
    n.secondaryButton,
    "on its first button, the secondary one (Block)",
  );
  Assert.ok(inner.matches(":focus-visible"), "with a visible focus ring");
  hidden = closed();
  EventUtils.synthesizeKey("KEY_Enter");
  await hidden;
  Assert.equal(geo(), SitePermissions.BLOCK, "Enter runs the focused button");
  forget();

  // Esc, from the page, is Firefox's: the prompt's Esc action, its secondary button.
  n = await ask();
  await waitUntil(() => shows(hintOf(n)), "armed");
  hidden = closed();
  EventUtils.synthesizeKey("KEY_Escape");
  await hidden;
  Assert.equal(geo(), SitePermissions.BLOCK, "Esc blocks, as in Firefox");
  forget();

  n = await ask();
  await waitUntil(() => shows(hintOf(n)), "armed");
  hidden = closed();
  EventUtils.synthesizeKey("y");
  await hidden;
  Assert.equal(geo(), SitePermissions.ALLOW, "y allows");
  forget();

  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
  await show();
});

// Issue #485: a Vimma surface that takes typing keeps y and n while a prompt shows: live grep's
// query and a search being typed.
add_task(async function prompt_keys_leave_live_grep_and_find_their_keys() {
  const DELAY = 100;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const tab = await openPage();
  await hide();
  const browser = tab.linkedBrowser;
  const panel = PopupNotifications.panel;
  const principal = () => browser.contentPrincipal;
  const geo = () => SitePermissions.getForPrincipal(principal(), "geo", browser).state;
  const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
  await SpecialPowers.spawn(browser, [], () => {
    content.navigator.geolocation.getCurrentPosition(
      () => {},
      () => {},
    );
  });
  await shown;
  const n = promptEl();
  await waitUntil(() => shows(n.querySelector(".vimma-prompt-keys")), "the prompt is armed");

  // live-grep.mjs makes a <dialog>.
  const grep = () => /** @type {HTMLDialogElement | null} */ ($("vimma-grep"));
  prefix("f");
  EventUtils.synthesizeKey("g");
  await waitUntil(() => !!grep()?.open, "ctrl+b f g opens live grep");
  EventUtils.synthesizeKey("y");
  EventUtils.synthesizeKey("n");
  await wait(DELAY * 2);
  Assert.equal(panel.state, "open", "y and n typed into live grep answer nothing");
  Assert.equal(geo(), SitePermissions.UNKNOWN, "nothing decided");
  Assert.equal(
    found(grep()).querySelector(".vimma-grep-query")?.textContent,
    "yn",
    "they went into the grep query",
  );
  // The first Esc leaves the query for browse mode, the second closes.
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !grep()?.open, "Esc Esc closes live grep");

  await focusContent(browser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey("/");
  await waitUntil(() => VimmaHost.status(window).mode === "command", "/ starts a search");
  EventUtils.synthesizeKey("y");
  EventUtils.synthesizeKey("n");
  await wait(DELAY * 2);
  Assert.equal(panel.state, "open", "y and n typed into a search answer nothing");
  Assert.equal(geo(), SitePermissions.UNKNOWN, "still nothing decided");
  Assert.equal(gBrowser.getCachedFindBar()?._findField.value, "yn", "they went into the search");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "Esc ends the search");
  await waitUntil(() => shows(n.querySelector(".vimma-prompt-keys")), "armed again");

  const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
  EventUtils.synthesizeKey("y");
  await hidden;
  Assert.equal(geo(), SitePermissions.ALLOW, "with both closed, y answers the prompt again");
  SitePermissions.removeFromPrincipal(principal(), "geo", browser);

  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
  await show();
});

// Issue #495: hint, copy and element mode type y and n for themselves (a label from any
// `[modal] hint_chars`, the yank): a prompt the page raises in one of them never takes them.
// After Esc leaves the mode, y answers the prompt as usual.
add_task(async function prompt_keys_leave_hint_copy_and_element_mode_their_keys() {
  const DELAY = 100;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  const panel = PopupNotifications.panel;
  const principal = () => browser.contentPrincipal;
  const geo = () => SitePermissions.getForPrincipal(principal(), "geo", browser).state;
  const mode = () => VimmaHost.status(window).mode;
  // Links and text blocks at the top of the page, for the labels and the caret.
  await SpecialPowers.spawn(browser, [], () => {
    const doc = content.document;
    const box = doc.createElement("div");
    box.id = "vimma-prompt-modes";
    for (let i = 0; i < 4; i++) {
      const p = doc.createElement("p");
      const a = doc.createElement("a");
      a.href = `#link${i}`;
      a.textContent = `link ${i}`;
      p.append(`Paragraph ${i} with `, a, " in it.");
      box.append(p);
    }
    doc.body.prepend(box);
    content.scrollTo(0, 0);
  });
  /** Asks for the location; resolves with the prompt once it is armed. */
  const ask = async () => {
    const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
    await SpecialPowers.spawn(browser, [], () => {
      content.navigator.geolocation.getCurrentPosition(
        () => {},
        () => {},
      );
    });
    await shown;
    const n = promptEl();
    await waitUntil(() => shows(n.querySelector(".vimma-prompt-keys")), "the prompt is armed");
    return n;
  };
  /**
   * In `what`, an armed prompt: y leaves it undecided, its keys line says Esc first.
   * @param {MozPopupNotification} n
   * @param {string} what
   */
  const yKept = async (n, what) => {
    Assert.ok(
      found(hintOf(n)).textContent.startsWith("Esc, then y allow"),
      `${what}: the keys line says to leave the mode first`,
    );
    EventUtils.synthesizeKey("y");
    await wait(DELAY * 3);
    Assert.equal(panel.state, "open", `${what}: y answers nothing`);
    Assert.equal(geo(), SitePermissions.UNKNOWN, `${what}: nothing decided`);
  };
  /**
   * Back in normal mode, y answers the prompt as usual.
   * @param {MozPopupNotification} n
   * @param {string} what
   */
  const yAnswers = async (n, what) => {
    await waitUntil(() => mode() === "normal", `${what}: back in normal mode`);
    await waitUntil(() => shows(n.querySelector(".vimma-prompt-keys")), "armed again");
    Assert.ok(found(hintOf(n)).textContent.startsWith("y allow"));
    const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
    EventUtils.synthesizeKey("y");
    await hidden;
    Assert.equal(geo(), SitePermissions.ALLOW, `${what}: then y allows`);
    SitePermissions.removeFromPrincipal(principal(), "geo", browser);
  };

  // Hint mode with an alphabet of y and n: every label starts with one of them.
  VimmaHost.configure({ hintChars: "yn" });
  registerCleanupFunction(() => VimmaHost.configure({ hintChars: DEFAULT_HINT_CHARS }));
  EventUtils.synthesizeKey("f");
  await waitUntil(() => mode() === "hint", "f starts link hints");
  let n = await ask();
  await yKept(n, "hint mode");
  Assert.equal(mode(), "hint", "the y went to the labels: still in hint mode");
  EventUtils.synthesizeKey("KEY_Escape");
  await yAnswers(n, "hint mode");
  VimmaHost.configure({ hintChars: DEFAULT_HINT_CHARS });

  // Copy mode: y is the yank.
  EventUtils.synthesizeKey("v");
  await waitUntil(() => mode() === "visual", "v starts copy mode");
  n = await ask();
  await yKept(n, "copy mode");
  if (mode() === "visual") EventUtils.synthesizeKey("KEY_Escape");
  await yAnswers(n, "copy mode");

  // Element mode: y is the yank too.
  EventUtils.synthesizeKey("F");
  await waitUntil(() => VimmaHost._hints(window)?.hints.length, "F labels the blocks");
  // The wait above saw a label; without one this read throws, as before.
  for (const c of found(found(VimmaHost._hints(window)).hints[0]).label) {
    EventUtils.synthesizeKey(c);
  }
  await waitUntil(() => mode() === "element", "a label focuses its block");
  n = await ask();
  await yKept(n, "element mode");
  if (mode() === "element") EventUtils.synthesizeKey("KEY_Escape");
  await yAnswers(n, "element mode");

  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
});

// 5b: the keys follow Firefox's own delay for the prompt (notification.timeShown), which it
// restarts when the panel is repositioned or resized and when the window is activated. A key
// armed earlier would click a button Firefox still refuses, and be lost.
add_task(async function prompt_keys_arm_on_firefoxs_own_delay() {
  const DELAY = 400;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const tab = await openPage();
  await hide();
  const browser = tab.linkedBrowser;
  const panel = PopupNotifications.panel;
  const principal = () => browser.contentPrincipal;
  const geo = () => SitePermissions.getForPrincipal(principal(), "geo", browser).state;
  const forget = () => SitePermissions.removeFromPrincipal(principal(), "geo", browser);
  const ask = async () => {
    const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
    await SpecialPowers.spawn(browser, [], () => {
      content.navigator.geolocation.getCurrentPosition(
        () => {},
        () => {},
      );
    });
    await shown;
    return promptEl();
  };
  /**
   * Resolves with the time the keys line shows, taken as it shows.
   * @param {MozPopupNotification} n
   * @returns {Promise<number>}
   */
  const hintShows = (n) =>
    new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        const hint = n.querySelector(".vimma-prompt-keys");
        if (!shows(hint)) return;
        observer.disconnect();
        resolve(ChromeUtils.now());
      });
      observer.observe(n, { attributes: true, childList: true, subtree: true });
    });
  const frames = () =>
    /** @type {Promise<void>} */ (
      new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
    );

  // When Firefox's delay for a prompt started: null until the prompt shows, which fails here.
  const shownAt = (/** @type {MozPopupNotification} */ prompt) => {
    const shown = prompt.notification.timeShown;
    Assert.ok(shown !== null, "the prompt has shown, so Firefox's delay has a start");
    return shown;
  };

  // Showing the line must not restart Firefox's delay (a resize of the panel does).
  let n = await ask();
  let at = await hintShows(n);
  await frames();
  Assert.greaterOrEqual(
    at - shownAt(n),
    DELAY,
    "the keys line shows once Firefox's delay has run, and showing it does not restart it",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(() => panel.state === "closed", "y as the keys show answers");
  Assert.equal(geo(), SitePermissions.ALLOW, "y allows");
  forget();

  // The window is activated while the prompt waits: Firefox's delay starts over, so do the keys.
  n = await ask();
  await new Promise((r) => setTimeout(r, DELAY / 2));
  window.dispatchEvent(new Event("activate"));
  at = await hintShows(n);
  Assert.greaterOrEqual(
    at - shownAt(n),
    DELAY,
    "after an activation the keys line waits for Firefox's restarted delay",
  );
  EventUtils.synthesizeKey("n");
  await waitUntil(() => panel.state === "closed", "n as the keys show answers");
  Assert.equal(geo(), SitePermissions.BLOCK, "n blocks");
  forget();

  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
  await show();
});

// 5c: the add-on install prompt ("Add <name>?") takes the same keys. Firefox opens it with focus
// on the panel itself (ExtensionsUI's `autofocus`), not on the page, and still guards it with
// its delay.
add_task(async function the_addon_install_prompt_answers_y_and_n() {
  const DELAY = 400;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const { ExtensionsUI } = ChromeUtils.importESModule("resource:///modules/ExtensionsUI.sys.mjs");
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  const panel = PopupNotifications.panel;
  /** Shows the prompt; resolves with it and the answer to come. */
  const ask = async () => {
    const strings = ExtensionsUI._buildStrings({
      addon: { name: "Vimma Test Add-on" },
      permissions: { permissions: ["tabs"], origins: [] },
    });
    const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
    const answer = ExtensionsUI.showPermissionsPrompt(browser, strings, null);
    await shown;
    const n = promptEl();
    Assert.equal(n.id, "addon-webext-permissions-notification", "the add-on install prompt");
    return { n, answer };
  };

  let { n, answer } = await ask();
  let settled = false;
  answer.then(() => (settled = true));
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.equal(panel.state, "open", "y before the prompt is armed answers nothing");
  Assert.ok(!settled, "and installs nothing");
  await waitUntil(() => shows(hintOf(n)), "the keys hint shows once armed");
  Assert.ok(
    found(hintOf(n)).textContent.startsWith("y add · n cancel"),
    found(hintOf(n)).textContent,
  );
  EventUtils.synthesizeKey("n");
  Assert.equal(await answer, false, "n cancels the install");

  ({ n, answer } = await ask());
  await waitUntil(() => shows(hintOf(n)), "armed");
  EventUtils.synthesizeKey("y");
  Assert.equal(await answer, true, "y adds it");
  await waitUntil(() => panel.state === "closed", "the prompt is gone");

  // Issue #495: this prompt takes focus from the page, so link labels still on screen are no
  // longer the focused page's mode; a y meant for them still never answers it.
  await SpecialPowers.spawn(browser, [], () => {
    for (let i = 0; i < 4; i++) {
      const a = content.document.createElement("a");
      a.href = `#link${i}`;
      a.textContent = `link ${i} `;
      content.document.body.prepend(a);
    }
    content.scrollTo(0, 0);
  });
  EventUtils.synthesizeKey("f");
  await waitUntil(() => VimmaHost.status(window).mode === "hint", "f starts link hints");
  ({ n, answer } = await ask());
  settled = false;
  answer.then(() => (settled = true));
  await waitUntil(() => shows(hintOf(n)), "armed over the labels");
  Assert.ok(VimmaHost._hints(window), "the labels are still up");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 2);
  Assert.ok(!settled, "a y typed while the labels show installs nothing");
  Assert.strictEqual(VimmaHost._hints(window), null, "and the labels are gone");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  EventUtils.synthesizeKey("y");
  Assert.equal(await answer, true, "then y adds it");
  await waitUntil(() => panel.state === "closed", "the prompt is gone");

  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
});

// 5d: the notice after an install ("<name> was added", Firefox's app menu notification) takes
// the same keys (issue #868): p toggles its "Pin extension to toolbar" checkbox and y presses OK.
// Firefox gives the notice no delay of its own; the keys wait for its prompts' delay all the same,
// from when the notice shows or from the last key.
add_task(async function the_addon_installed_notice_answers_p_and_y() {
  // Long enough that the first keys, sent right after the notice shows, land before it is
  // armed on a busy machine too.
  const DELAY = 1000;
  await SpecialPowers.pushPrefEnv({ set: [["security.notification_enable_delay", DELAY]] });
  const { ExtensionsUI } = ChromeUtils.importESModule("resource:///modules/ExtensionsUI.sys.mjs");
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  );
  const ID = "notice@vimma.test";
  const ext = ExtensionTestUtils.loadExtension({
    useAddonManager: "temporary",
    manifest: { browser_action: {}, browser_specific_settings: { gecko: { id: ID } } },
  });
  await ext.startup();
  // Installed by the startup above.
  const addon = /** @type {TestAddon} */ (await AddonManager.getAddonByID(ID));
  const widget = `${ID.replace(/[^a-z0-9_-]/g, "_")}-browser-action`;
  const area = () => CustomizableUI.getPlacementOfWidget(widget)?.area;
  const tab = await openPage();
  /** Shows the notice; resolves with it and its end (OK pressed). */
  const notice = async (opens = true) => {
    const before = AppMenuNotifications.activeNotification;
    const shown = opens && BrowserTestUtils.waitForEvent(PanelUI.notificationPanel, "popupshown");
    const done = ExtensionsUI.showInstallNotification(tab.linkedBrowser, addon);
    if (shown) await shown;
    else {
      await waitUntil(
        () => AppMenuNotifications.activeNotification !== before,
        "Firefox puts the new notice in the open panel",
      );
    }
    const n = /** @type {MozAddonInstalledNotification} */ (
      /** @type {Element | null} */ ($("appMenu-addon-installed-notification"))
    );
    await waitUntil(() => shows(n.pinExtensionEl), "the notice offers to pin the add-on");
    return { n, done };
  };

  let { n, done } = await notice();
  let ended = false;
  done.then(() => (ended = true));
  // An add-on without a widget has no area, and an area constant Firefox dropped is undefined:
  // both constants are checked once, for every comparison with area() below.
  Assert.ok(
    CustomizableUI.AREA_ADDONS && CustomizableUI.AREA_NAVBAR,
    "Firefox names the extensions menu and the navigation bar as areas",
  );
  Assert.equal(area(), CustomizableUI.AREA_ADDONS, "the add-on starts in the extensions menu");
  Assert.ok(!shows(hintOf(n)), "not armed yet");
  EventUtils.synthesizeKey("p");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.equal(area(), CustomizableUI.AREA_ADDONS, "p before the notice is armed pins nothing");
  Assert.ok(PanelUI.isNotificationPanelOpen && !ended, "and y closes nothing");
  await waitUntil(() => shows(hintOf(n)), "the keys hint shows once armed");
  Assert.equal(
    found(hintOf(n)).textContent,
    "y ok · p pin extension to toolbar · Tab buttons",
    "the hint names OK and the checkbox",
  );
  EventUtils.synthesizeKey("p");
  Assert.equal(area(), CustomizableUI.AREA_NAVBAR, "p pins the add-on to the toolbar");
  Assert.ok(n.pinExtensionEl.checked, "and checks the box");
  Assert.ok(!shows(hintOf(n)), "a key starts the wait again");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  EventUtils.synthesizeKey("p");
  Assert.equal(area(), CustomizableUI.AREA_ADDONS, "p again unpins it");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  EventUtils.synthesizeKey("p");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  // n is not the notice's (it has no second button): Vimma's n gets it, and the wait restarts.
  EventUtils.synthesizeKey("n");
  Assert.ok(PanelUI.isNotificationPanelOpen && !ended, "n leaves the notice open");
  await waitUntil(() => shows(hintOf(n)), "armed again");
  // Firefox puts a second install's notice into the open panel without showing it again (and
  // drops the first without answering it): it waits from then.
  ({ n, done } = await notice(false));
  ended = false;
  done.then(() => (ended = true));
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.ok(
    PanelUI.isNotificationPanelOpen && !ended,
    "y right after the notice changed closes nothing",
  );
  await waitUntil(() => shows(hintOf(n)), "armed again");
  EventUtils.synthesizeKey("y");
  await done;
  await waitUntil(() => !PanelUI.isNotificationPanelOpen, "y presses OK and the notice is gone");
  Assert.equal(area(), CustomizableUI.AREA_NAVBAR, "the add-on stays pinned");

  // Tab reaches the checkbox, where Space is Firefox's own toggle.
  CustomizableUI.addWidgetToArea(widget, CustomizableUI.AREA_ADDONS, 0);
  ({ n, done } = await notice());
  await waitUntil(() => shows(hintOf(n)), "armed");
  EventUtils.synthesizeKey("KEY_Tab");
  await waitUntil(() => document.activeElement === n.pinExtensionEl, "Tab focuses the checkbox");
  EventUtils.synthesizeKey(" ");
  await waitUntil(() => area() === CustomizableUI.AREA_NAVBAR, "Space on it pins the add-on");
  await waitUntil(() => shows(hintOf(n)), "armed");
  EventUtils.synthesizeKey("y");
  await done;

  // Keys typed in a field of the page are the page's.
  ({ n, done } = await notice());
  ended = false;
  done.then(() => (ended = true));
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const input = content.document.createElement("input");
    content.document.body.prepend(input);
    input.focus();
  });
  await waitUntil(() => VimmaHost.status(window).mode === "insert", "insert mode");
  await waitUntil(() => shows(hintOf(n)), "armed");
  Assert.ok(
    found(hintOf(n)).textContent.startsWith("Esc, then y ok"),
    found(hintOf(n)).textContent,
  );
  EventUtils.synthesizeKey("p");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 2);
  Assert.ok(!ended, "y typed in the field closes nothing");
  Assert.equal(area(), CustomizableUI.AREA_NAVBAR, "p typed in the field leaves the pin alone");
  Assert.equal(
    await SpecialPowers.spawn(
      tab.linkedBrowser,
      [],
      // The field this test focused above.
      () => /** @type {HTMLInputElement} */ (content.document.activeElement).value,
    ),
    "py",
    "the field has both letters",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "Esc leaves the field");
  await waitUntil(
    () => shows(hintOf(n)) && found(hintOf(n)).textContent.startsWith("y ok"),
    "armed",
  );
  EventUtils.synthesizeKey("y");
  await done;

  // The update notices share the panel; their main button restarts the browser, so no key
  // answers them.
  let restarted = false;
  const shown = BrowserTestUtils.waitForEvent(PanelUI.notificationPanel, "popupshown");
  AppMenuNotifications.showNotification("update-restart", { callback: () => (restarted = true) });
  await shown;
  await wait(DELAY * 1.5);
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.ok(!restarted, "y never restarts the browser");
  Assert.ok(
    !PanelUI.notificationPanel.querySelector(".vimma-prompt-keys[armed]"),
    "and no keys line shows",
  );
  AppMenuNotifications.removeNotification("update-restart");
  await waitUntil(() => !PanelUI.isNotificationPanelOpen, "the update notice is gone");

  CustomizableUI.removeWidgetFromArea(widget);
  await ext.unload();
  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
});

// 5e: Esc closes the notice after an install (issue #2106). Firefox handles no Esc for the app
// menu's notices, whose panel never takes focus. An add-on that opens its own page on install
// with a field focused (a password manager's welcome page) leaves the tab in insert mode, as
// Vimma does not reach extension pages: Esc is then the one key that can close the notice.
add_task(async function esc_closes_the_addon_installed_notice() {
  const DELAY = 500;
  await SpecialPowers.pushPrefEnv({
    set: [
      ["security.notification_enable_delay", DELAY],
      ["xpinstall.signatures.required", false],
    ],
  });
  const { ExtensionTestCommon } = ChromeUtils.importESModule(
    "resource://testing-common/ExtensionTestCommon.sys.mjs",
  );
  const { ExtensionsUI } = ChromeUtils.importESModule("resource:///modules/ExtensionsUI.sys.mjs");
  const { AddonManager } = ChromeUtils.importESModule(
    "resource://gre/modules/AddonManager.sys.mjs",
  );
  const ID = "welcome@vimma.test";
  const xpi = ExtensionTestCommon.generateXPI({
    manifest: {
      name: "Vimma Welcome Add-on",
      version: "1.0",
      browser_specific_settings: { gecko: { id: ID } },
      permissions: ["storage"],
      browser_action: {},
      background: { scripts: ["background.js"] },
    },
    files: {
      "background.js":
        "browser.runtime.onInstalled.addListener(() => browser.tabs.create({ url: 'welcome.html' }));",
      "welcome.html": "<!doctype html><meta charset=utf-8><input id=email autofocus><p>Welcome",
    },
  });
  const notice = () =>
    /** @type {MozPopupNotification} */ (
      /** @type {Element | null} */ ($("appMenu-addon-installed-notification"))
    );
  const installTab = await openPage();

  // Installed as a user does: the file opened in a tab, its prompt answered with y.
  const asked = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
  BrowserTestUtils.startLoadingURIString(installTab.linkedBrowser, PathUtils.toFileURI(xpi.path));
  await asked;
  await waitUntil(() => shows(hintOf(promptEl())), "the install prompt is armed");
  const shown = BrowserTestUtils.waitForEvent(PanelUI.notificationPanel, "popupshown");
  EventUtils.synthesizeKey("y");
  await shown;
  await waitUntil(
    () => gBrowser.selectedBrowser.currentURI.spec.startsWith("moz-extension:"),
    "the add-on opens its welcome page",
  );
  await waitUntil(() => VimmaHost.status(window).mode === "insert", "its field has focus");
  await waitUntil(() => shows(hintOf(notice())), "the notice is armed");
  Assert.equal(found(hintOf(notice())).textContent, "Esc ok", "the hint offers Esc");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !PanelUI.isNotificationPanelOpen, "Esc closes the notice");
  Assert.ok(await AddonManager.getAddonByID(ID), "and the add-on stays installed");
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
  // The install left the tab on the add-on's file; the rest runs on a page of its own.
  gBrowser.removeTab(installTab);
  const tab = await openPage();

  // In normal mode Esc closes it too, once armed, as y does.
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  const addon = /** @type {TestAddon} */ (await AddonManager.getAddonByID(ID));
  let open = BrowserTestUtils.waitForEvent(PanelUI.notificationPanel, "popupshown");
  let done = ExtensionsUI.showInstallNotification(tab.linkedBrowser, addon);
  await open;
  EventUtils.synthesizeKey("KEY_Escape");
  await wait(DELAY / 4);
  Assert.ok(PanelUI.isNotificationPanelOpen, "Esc before the notice is armed closes nothing");
  await waitUntil(() => shows(hintOf(notice())), "armed");
  EventUtils.synthesizeKey("KEY_Escape");
  await done;
  await waitUntil(() => !PanelUI.isNotificationPanelOpen, "Esc closes the notice in normal mode");

  // From a field of a page Vimma reaches, Esc leaves the field first and the notice stays. The
  // user clicks the field: a field the page focuses by itself keeps normal mode.
  open = BrowserTestUtils.waitForEvent(PanelUI.notificationPanel, "popupshown");
  done = ExtensionsUI.showInstallNotification(tab.linkedBrowser, addon);
  await open;
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const input = content.document.createElement("input");
    input.id = "field";
    content.document.body.prepend(input);
  });
  await BrowserTestUtils.synthesizeMouseAtCenter("#field", {}, tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "insert", "insert mode");
  await waitUntil(() => shows(hintOf(notice())), "armed");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "Esc leaves the field");
  Assert.ok(PanelUI.isNotificationPanelOpen, "and leaves the notice open");
  await waitUntil(() => shows(hintOf(notice())), "armed again");
  EventUtils.synthesizeKey("KEY_Escape");
  await done;
  await waitUntil(() => !PanelUI.isNotificationPanelOpen, "the next Esc closes it");

  await addon.uninstall();
  await SpecialPowers.popPrefEnv();
  gBrowser.removeTab(tab);
});

// 6: the site's identity panel (Firefox's trust panel, or the identity panel where that is
// off) opens with a click on the site's identity in the prompt bar, hangs from it and keeps the
// prompt bar up while open. The minimal bar has no identity to click; the full toolbar has.
add_task(async function the_identity_panel_shows_the_site_identity() {
  const tab = await openPage();
  await hide();
  const shownPrompt = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.navigator.geolocation.getCurrentPosition(
      () => {},
      () => {},
    );
  });
  await shownPrompt;
  Assert.ok(promptSize(), "a prompt shows the prompt bar");
  const button = [$("trust-icon-container"), $("identity-icon-box")].find(shows);
  Assert.ok(button, "the site's identity button shows in it");
  const shown = BrowserTestUtils.waitForEvent(document, "popupshown", false, (e) => {
    // Only a popup fires popupshown.
    const opened = /** @type {XULPopupElement} */ (e.target);
    return !!opened.anchorNode?.closest?.("#urlbar") && opened !== PopupNotifications.panel;
  });
  // A click with the mouse: the press closes the prompt before the click lands, and the bar
  // must stay under the pointer meanwhile (reason h).
  EventUtils.synthesizeMouseAtCenter(button, {});
  const popup = /** @type {XULPopupElement} */ ((await shown).target);
  Assert.ok(button.contains(popup.anchorNode) || popup.anchorNode === button, "anchored to it");
  Assert.ok(promptSize(), "the prompt bar shows while the panel is open, not in full");
  Assert.ok(!shows($("back-button")), "no buttons");
  await new Promise((r) => setTimeout(r, 300));
  Assert.equal(popup.state, "open", "the panel stays open");
  Assert.ok(!barCollapsed(), "and so does the bar");
  PanelMultiView.hidePopup(popup);
  await waitUntil(() => popup.state === "closed", "the panel closes");
  // Firefox shows the prompt again, which still waits for an answer.
  await waitUntil(() => PopupNotifications.panel.state === "open", "the prompt is back");
  Assert.ok(promptSize(), "with the prompt bar");
  const hidden = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popuphidden");
  promptEl().secondaryButton.click();
  await hidden;
  await waitUntil(() => barCollapsed(), "answered: the bar hides");
  SitePermissions.removeFromPrincipal(tab.linkedBrowser.contentPrincipal, "geo", tab.linkedBrowser);
  gBrowser.removeTab(tab);
  await show();
});

// 7: add-on popups show the full toolbar and hang from their button.
add_task(async function an_add_on_popup_shows_the_full_toolbar() {
  const ext = ExtensionTestUtils.loadExtension({
    useAddonManager: "temporary",
    manifest: {
      name: "Toolbar popup",
      browser_specific_settings: { gecko: { id: "toolbar-popup@vimma.test" } },
      browser_action: { default_popup: "popup.html", default_area: "navbar" },
      // MV2's name for `_execute_action`.
      commands: { _execute_browser_action: { suggested_key: { default: "Alt+Shift+U" } } },
    },
    files: {
      "popup.html": `<!doctype html><meta charset=utf-8><p>popup<script src=popup.js></script>`,
      "popup.js": `browser.test.sendMessage("popup-ready");`,
    },
  });
  await ext.startup();
  const widgetId = "toolbar-popup_vimma_test-browser-action";
  const tab = await openPage();
  await hide();

  /**
   * Opens the popup with `open`, checks its anchor and the full bar, closes it with Esc.
   * @param {string} what
   * @param {() => unknown} open
   * @param {string} anchorId
   */
  async function check(what, open, anchorId) {
    await focusContent(tab.linkedBrowser);
    await open();
    await ext.awaitMessage("popup-ready");
    // Firefox's <panel> for a widget's popup, made when the first one opens.
    const made = /** @type {XULPopupElement | null} */ (
      /** @type {Element | null} */ (document.getElementById("customizationui-widget-panel"))
    );
    await waitUntil(() => made?.state === "open", `${what}: the popup is open`);
    // The wait saw it open.
    const panel = found(made);
    Assert.ok(revealedFull(), `${what}: the full toolbar shows`);
    Assert.ok(shows($("back-button")), `${what}: with its buttons`);
    const anchor = panel.anchorNode?.closest(`#${anchorId}`) ?? panel.anchorNode;
    Assert.equal(anchor?.id, anchorId, `${what}: anchored to #${anchorId}`);
    Assert.ok(shows(panel.anchorNode), `${what}: the anchor is visible`);
    await new Promise((r) => setTimeout(r, 700));
    Assert.equal(panel.state, "open", `${what}: the bar stays while it is open`);
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => panel.state === "closed", `${what}: Esc closes it`);
    await waitUntil(() => barCollapsed(), `${what}: the bar hides again`);
  }

  const ID = "toolbar-popup@vimma.test";
  const pick = async () => {
    prefix("e");
    // picker.mts makes a <dialog>.
    const pickerEl = () => /** @type {HTMLDialogElement | null} */ ($("vimma-addon-picker"));
    await waitUntil(() => pickerEl()?.open, "the add-on picker");
    const picker = found(pickerEl());
    EventUtils.synthesizeKey("/");
    EventUtils.sendString("toolbar popup");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(
      () =>
        /** @type {HTMLElement | null} */ (
          picker.querySelector("[role=option][aria-selected=true]")
        )?.dataset.id === ID,
      "the add-on is selected",
    );
    EventUtils.synthesizeKey("KEY_Enter");
  };
  // The add-on's own shortcut: Firefox's key runs it (ExtensionShortcuts → triggerAction), a
  // path Vimma takes no part in (decision 7d).
  await check(
    "pinned, its own shortcut",
    () => EventUtils.synthesizeKey("U", { altKey: true, shiftKey: true }),
    widgetId,
  );

  await check("pinned, ctrl+b e", () => pick(), widgetId);
  CustomizableUI.addWidgetToArea(widgetId, CustomizableUI.AREA_ADDONS);
  await check("in the extensions menu", () => pick(), "unified-extensions-button");

  await ext.unload();
  gBrowser.removeTab(tab);
  await show();
});

// 8: hiding with focus in the URL bar moves focus to the page first.
add_task(async function hiding_with_focus_in_the_url_bar_moves_focus_to_the_page() {
  const tab = await openPage();
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the URL bar has focus");
  prefix("u");
  await waitUntil(() => barCollapsed(), "ctrl+b u hides");
  Assert.equal(document.activeElement, tab.linkedBrowser, "focus moved to the page");
  Assert.ok(!gURLBar.focused, "not left in a collapsed field");
  await show();
  gBrowser.removeTab(tab);
});

// 9: the safety net: a URL bar that cannot be revealed brings the toolbar back.
add_task(async function a_failed_reveal_shows_the_toolbar() {
  const tab = await openPage();
  await hide();
  const t = toolbarOf();
  const reveal = t.reveal;
  t.reveal = () => {};
  try {
    EventUtils.synthesizeKey("I", { shiftKey: true });
    await waitUntil(() => gURLBar.focused, "the URL bar is focused anyway");
    Assert.ok(!Services.prefs.getBoolPref(PREF), "the pref is back to shown");
    Assert.ok(!barCollapsed(), "the toolbar shows");
    await waitUntil(
      () => politeRegionText().startsWith("toolbar shown: the address bar could not be revealed"),
      "the notice says why",
    );
  } finally {
    t.reveal = reveal;
  }
  await escapeUrlbar();
  gBrowser.removeTab(tab);
});

// 10: popups keep their URL bar; customize mode and fullscreen are Firefox's.
add_task(async function exclusions() {
  const tab = await openPage();
  await hide();

  const popupOpened = BrowserTestUtils.waitForNewWindow();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.open(content.location.href, "_blank", "popup,width=400,height=300");
  });
  const popup = await popupOpened;
  Assert.ok(popup.document.documentElement.hasAttribute("popup-window"), "a popup window");
  Assert.ok(!barCollapsed(popup), "it keeps its read-only URL bar");
  await BrowserTestUtils.closeWindow(popup);

  const ready = BrowserTestUtils.waitForEvent(gNavToolbox, "customizationready");
  gCustomizeMode.enter();
  await ready;
  Assert.ok(!barCollapsed(), "customize mode shows the toolbar");
  const done = BrowserTestUtils.waitForEvent(gNavToolbox, "aftercustomization");
  gCustomizeMode.exit();
  await done;
  await waitUntil(() => barCollapsed(), "hidden again after customize mode");

  const full = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = true;
  await full;
  await waitUntil(() => root().hasAttribute("inFullscreen"), "F11 fullscreen");
  Assert.ok(
    known("nav-bar").checkVisibility(VISIBLE),
    "in F11 fullscreen Firefox's own toolbox owns the bar",
  );
  const back = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = false;
  await back;
  await waitUntil(() => !root().hasAttribute("inFullscreen") && barCollapsed(), "and back");

  gBrowser.removeTab(tab);
  await show();
});

// 11: the status bar carries the security and private-browsing cues while hidden.
add_task(async function the_status_bar_says_not_secure_and_private() {
  const tab = await openPage(HTTP_PLAIN);
  Assert.equal(segText("security"), null, "shown: no security segment");
  await hide();
  Assert.equal(tab.linkedBrowser.currentURI.scheme, "http", "the page stayed on http:");
  await waitUntil(
    () => segText("security") === "not secure",
    `an http: page is not secure (identity box: ${known("identity-box").className}; bar: ${known("vimma-statusbar").textContent}; root hidden: ${root().hasAttribute(HIDDEN)})`,
  );
  await waitUntil(() => segText("url")?.startsWith("http://"), "and its URL keeps http://");
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, PLAIN);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PLAIN);
  await waitUntil(() => segText("security") === null, "an https: page says nothing");
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, "about:blank");
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, "about:blank");
  await new Promise((r) => setTimeout(r, 300));
  Assert.equal(segText("security"), null, "nor a blank page");

  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await waitUntil(
    () => ($("vimma-statusbar", priv)?.textContent ?? "").includes("private"),
    "a private window says private",
  );
  await show();
  await BrowserTestUtils.closeWindow(priv);
  gBrowser.removeTab(tab);
});

// docs/security/06-chrome-ui-rendering.md C3: with the toolbar hidden the status bar is the only
// origin indicator. It keeps the registrable domain in view, is never replaced by a title, names an
// opener-controlled about:blank, shows what the page uses, and reads the security state from the
// browser, not from the hidden address bar.
/**
 * The host as the status bar shows it: the URL up to its path, without a cut's ellipses.
 * @param {string | null} url
 */
function hostShown(url) {
  if (!url) return null;
  return (
    url
      .replace(/^https?:\/\//, "")
      .split(/[/…]/)
      .find(Boolean) ?? null
  );
}

add_task(async function the_status_bar_keeps_the_registrable_domain() {
  const deep =
    "https://sub1.test1.example.com/browser/browser/base/zen-components/tests/browser/file_vimma_plain.html?a-very-long-query-that-pushes-the-host-out";
  const tab = await openPage(deep);
  await hide();
  const bar = known("vimma-statusbar");
  try {
    for (const width of ["40ch", "60ch", "90ch"]) {
      bar.style.width = width;
      // The bar redraws a frame after its ResizeObserver sees the width (and the hidden
      // toolbar): read before that, the text is still the last one drawn.
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      await waitUntil(() => !!hostShown(segText("url")), `${width}: the host shows`);
      // The wait above saw a host; without one the next read throws, as before.
      const host = found(hostShown(segText("url")));
      Assert.ok(
        host === "example.com" || host.endsWith(".example.com"),
        `${width}: it ends with the base domain (${segText("url")})`,
      );
    }
    // A page that titles itself with an address does not take the URL's place.
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.document.title = "accounts.google.com/signin";
    });
    bar.style.width = "60ch";
    await waitUntil(
      () => hostShown(segText("url"))?.endsWith(".example.com"),
      "the URL stays next to such a title",
    );
  } finally {
    bar.style.removeProperty("width");
  }
  gBrowser.removeTab(tab);
  await show();
});

add_task(async function an_about_blank_a_page_wrote_says_so() {
  const tab = await openPage();
  await hide();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, "about:blank");
  // The page itself opens and writes the tab, as a phishing page would.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const script = content.document.createElement("script");
    // DOM calls keep the address about:blank (document.write would give the tab the opener's
    // address, which the bar then shows as it is).
    script.textContent = `
      const w = window.open();
      w.document.title = "accounts.google.com/signin";
      w.document.body.innerHTML = "<form><input type=password></form>";`;
    content.document.body.append(script);
  });
  const blank = await opened;
  await waitUntil(() => gBrowser.selectedTab === blank, "the new tab is selected");
  await waitUntil(
    () => segText("url") === "about:blank from example.com",
    `the status bar says about:blank and who wrote it (${segText("url")})`,
  );
  gBrowser.removeTab(blank);
  gBrowser.removeTab(tab);
  await show();
});

// C3: a blob: page keeps its origin, whatever its path says.
add_task(async function a_blob_page_shows_its_origin() {
  const tab = await openPage(
    PLAIN.replace("https://example.com", "https://sub1.test1.example.com"),
  );
  await hide();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.startsWith("blob:"), true);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const script = content.document.createElement("script");
    script.textContent = `
      const page = "<title>Sign in</title><form><input type=password></form>";
      const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
      window.open(url);`;
    content.document.body.append(script);
  });
  const blob = await opened;
  gBrowser.selectedTab = blob;
  await waitUntil(() => gBrowser.currentURI.spec.startsWith("blob:"), "the blob: page is selected");
  const bar = known("vimma-statusbar");
  try {
    for (const width of ["40ch", "50ch", "80ch", "120ch"]) {
      bar.style.width = width;
      await waitUntil(() => (segText("url")?.length ?? 0) > 0, `${width}: an address shows`);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const url = segText("url");
      Assert.ok(
        // test(null) reads the string "null"; an empty string fails the same way.
        /(^|[/.…])example\.com(…|\/|$)/.test(url ?? ""),
        `${width}: the origin's domain ends the host (${url})`,
      );
    }
  } finally {
    bar.style.removeProperty("width");
  }
  gBrowser.removeTab(blob);
  gBrowser.removeTab(tab);
  await show();
});

// C3: the label names who wrote the blank page, even after that page navigates away.
add_task(async function an_about_blank_names_its_writer_after_the_opener_leaves() {
  const tab = await openPage();
  await hide();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, "about:blank");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const script = content.document.createElement("script");
    script.textContent = `
      const w = window.open();
      w.document.title = "Your bank";
      location.href = "https://example.org/";`;
    content.document.body.append(script);
  });
  const blank = await opened;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, "https://example.org/");
  gBrowser.selectedTab = blank;
  await waitUntil(
    () => segText("url") === "about:blank from example.com",
    `it names the writer, not where the opener went (${segText("url")})`,
  );
  gBrowser.removeTab(blank);
  gBrowser.removeTab(tab);
  await show();
});

add_task(async function the_status_bar_shows_camera_and_mic_in_use() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["media.navigator.streams.fake", true],
      ["media.navigator.permission.fake", true],
      ["media.getusermedia.window.focus_source.enabled", false],
    ],
  });
  const tab = await openPage();
  // Allowed, as after a "remember" answer, so no prompt comes between.
  const principal = tab.linkedBrowser.contentPrincipal;
  for (const type of ["camera", "microphone"]) {
    Services.perms.addFromPrincipal(principal, type, Services.perms.ALLOW_ACTION);
  }
  registerCleanupFunction(() => {
    for (const type of ["camera", "microphone"])
      Services.perms.removeFromPrincipal(principal, type);
  });
  await hide();
  Assert.equal(segText("sharing"), null, "nothing in use yet");
  await SpecialPowers.spawn(tab.linkedBrowser, [], async () => {
    content.wrappedJSObject.vimmaStream = await content.navigator.mediaDevices.getUserMedia({
      video: true,
      audio: true,
    });
  });
  await waitUntil(
    () => segText("sharing") === "using camera, mic",
    `the status bar says camera and mic (${segText("sharing")})`,
  );
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    for (const t of content.wrappedJSObject.vimmaStream.getTracks()) t.stop();
  });
  await waitUntil(() => segText("sharing") === null, "stopped: gone");
  gBrowser.removeTab(tab);
  await show();
  await SpecialPowers.popPrefEnv();
});

add_task(async function not_secure_comes_from_the_browser_state() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["security.mixed_content.block_active_content", false],
      ["security.mixed_content.upgrade_display_content", false],
    ],
  });
  await hide();
  // A certificate error page.
  const bad = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "https://expired.example.com/",
    false,
  );
  await BrowserTestUtils.waitForErrorPage(bad.linkedBrowser);
  await waitUntil(() => segText("security") === "not secure", "a certificate error page");
  gBrowser.removeTab(bad);
  // Mixed active content.
  const mixed = await BrowserTestUtils.openNewForegroundTab(gBrowser, PLAIN);
  // The test page loads a script over http: mixed active content, allowed above.
  await SpecialPowers.spawn(
    mixed.linkedBrowser,
    [HTTP_PLAIN.replace(/[^/]*$/, "file_vimma_mixed.js")],
    (src) => {
      const script = content.document.createElement("script");
      script.src = src;
      content.document.head.append(script);
    },
  );
  await waitUntil(() => mixed.linkedBrowser.contentTitle === "mixed loaded", "the http script ran");
  await waitUntil(() => segText("security") === "not secure", "mixed active content");
  gBrowser.removeTab(mixed);
  // An unsent edit in the hidden address bar changes nothing.
  const tab = await openPage(HTTP_PLAIN);
  await waitUntil(() => segText("security") === "not secure", "an http: page");
  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused, "I");
  EventUtils.sendString("something typed");
  gBrowser.selectedBrowser.focus();
  await waitUntil(() => !gURLBar.focused, "focus back in the page, the edit unsent");
  await new Promise((r) => setTimeout(r, 300));
  Assert.equal(segText("security"), "not secure", "still not secure");
  gBrowser.removeTab(tab);
  // http on the loopback address is a secure context, which Firefox's address bar does not
  // call not secure (gIdentityHandler._getIsSecureContext).
  const loopback = await openPage(
    getRootDirectory(gTestPath).replace("chrome://mochitests/content", "http://127.0.0.1:8888") +
      "file_vimma_plain.html",
  );
  await waitUntil(() => segText("url")?.includes("127.0.0.1"), "the loopback page is shown");
  await new Promise((r) => setTimeout(r, 300));
  Assert.equal(segText("security"), null, "http on 127.0.0.1: not called not secure");
  gBrowser.removeTab(loopback);
  await show();
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_failed_reveal_for_a_prompt_shows_the_toolbar() {
  const tab = await openPage();
  await hide();
  const t = toolbarOf();
  const reveal = t.reveal;
  t.reveal = () => {};
  try {
    const shown = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.navigator.geolocation.getCurrentPosition(
        () => {},
        () => {},
      );
    });
    await shown;
    Assert.ok(!Services.prefs.getBoolPref(PREF), "the toolbar is back");
    Assert.equal(
      promptPanel().anchorNode?.id,
      "geo-notification-icon",
      "the prompt hangs from its icon, never unanchored",
    );
    Assert.ok(shows(promptPanel().anchorNode), "which is visible");
    await waitUntil(() => politeRegionText().startsWith("toolbar shown:"), "the notice says why");
    const hidden = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popuphidden");
    promptEl().secondaryButton.click();
    await hidden;
  } finally {
    t.reveal = reveal;
  }
  gBrowser.removeTab(tab);
  await show();
});

// 12: [ui] toolbar from config.toml; a toggle lasts until that line changes.
add_task(async function config_sets_the_toolbar() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
    ],
  });
  let n = 0;
  const write = (/** @type {string} */ text) =>
    IOUtils.writeUTF8(configFile, `${text}\n${"#".repeat(++n)}\n`);

  // The defaults in force say hidden (decision 3): "shown" first, so "hidden" is a change.
  await write(`[ui]\ntoolbar = "shown"`);
  await waitUntil(() => ConfigHost.config?.ui.toolbar === "shown", "the poll reads the file");
  await waitUntil(() => !barCollapsed(), "shown, from the file");
  await write(`[ui]\ntoolbar = "hidden"`);
  await waitUntil(() => ConfigHost.config?.ui.toolbar === "hidden", "the poll reads the change");
  await waitUntil(() => Services.prefs.getBoolPref(PREF, false), "and hides the toolbar");
  await waitUntil(() => barCollapsed(), "hidden");

  const tab = await openPage();
  prefix("u");
  await waitUntil(() => !barCollapsed(), "ctrl+b u shows it");
  await write(`[ui]\ntoolbar = "hidden"\n# another line`);
  await new Promise((r) => setTimeout(r, 600));
  Assert.ok(!Services.prefs.getBoolPref(PREF), "an edit elsewhere keeps the toggle");
  await write(`[ui]\ntoolbar = "shown"`);
  await new Promise((r) => setTimeout(r, 600));
  Assert.ok(!Services.prefs.getBoolPref(PREF), "shown, as it was");
  await write(`[ui]\ntoolbar = "hidden"`);
  await waitUntil(() => Services.prefs.getBoolPref(PREF, false), "changing the line applies it");

  await IOUtils.remove(configFile);
  await SpecialPowers.popPrefEnv();
  await ConfigHost.reload();
  await waitUntil(() => Services.prefs.getBoolPref(PREF, false), "no config: hidden (decision 4)");
  await show();
  gBrowser.removeTab(tab);
});

// Decision 3 (changed 19 Nov 2026) and decision 13: an overlay opened from the address bar
// gives focus back to it on Esc, through gURLBar.focus(), whose `beforefocus` reveals the hidden
// bar; the field focused directly stays collapsed and refuses focus, which lost it.
add_task(async function overlays_give_focus_back_to_the_hidden_address_bar() {
  await hide();
  const loaded = BrowserTestUtils.waitForNewTab(gBrowser, START_PAGE, true);
  BrowserCommands.openTab();
  const tab = await loaded;
  await waitUntil(() => gURLBar.focused, "the start page focuses the address bar");

  /** @param {string} what @param {() => void} open @param {number} [escapes] */
  async function roundTrip(what, open, escapes = 1) {
    gURLBar.focus();
    await waitUntil(() => gURLBar.focused && minimal(), `${what}: the minimal bar has focus`);
    open();
    await waitUntil(() => !gURLBar.focused, `${what}: it takes focus`);
    for (let i = 0; i < escapes; i++) EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => gURLBar.focused, `${what}: Esc gives focus back to the address bar`);
    Assert.ok(shows(gURLBar.inputField) && minimal(), `${what}: in the minimal bar, visible`);
    await escapeUrlbar();
  }

  // A `:` line typed in the start page's address bar runs from the page (host/urlbar-commands.mts
  // puts focus there first, toolbar shown or hidden), so Esc on its error gives focus to the page.
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the address bar has focus");
  EventUtils.sendString(":tabnwe");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !gURLBar.focused, "the command line takes the line");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(
    () => document.activeElement === gBrowser.selectedBrowser,
    "Esc gives focus to the start page, as with the toolbar shown",
  );

  await roundTrip("the help overlay", () => prefix("?", window, { shiftKey: true }));
  await roundTrip("the workspace picker", () => prefix("w"));
  await roundTrip("the rename prompt", () => prefix("T", window, { shiftKey: true }));
  // Live grep: the first Esc goes to browse mode, the second closes it.
  await roundTrip(
    "live grep",
    () => {
      prefix("f");
      EventUtils.synthesizeKey("g");
    },
    2,
  );
  await roundTrip("the side panel", () => prefix("b"));
  gBrowser.removeTab(tab);
  await show();
});

// 14: the pointer at the window's top edge reveals nothing: the bar shows for the address, a
// prompt or a popup, and `ctrl+b u` brings the whole toolbar back.
add_task(async function the_top_edge_reveals_nothing() {
  const tab = await openPage();
  await hide();
  Assert.strictEqual($("vimma-toolbar-edge"), null, "no hover strip at the top edge");
  EventUtils.synthesizeMouse(document.documentElement, 20, 0, { type: "mousemove" });
  EventUtils.synthesizeMouse(document.documentElement, 20, 1, { type: "mousemove" });
  await new Promise((r) => setTimeout(r, 400));
  Assert.ok(barCollapsed(), "the pointer at the top edge leaves the bar hidden");
  Assert.ok(!root().hasAttribute(REVEALED), "nothing is revealed");
  gBrowser.removeTab(tab);
  await show();
});

// 15: revealing never moves buttons into or out of the overflow menu.
add_task(async function revealing_keeps_the_overflow_menu() {
  const tab = await openPage();
  const added = [
    "home-button",
    "library-button",
    "sidebar-button",
    "print-button",
    "save-page-button",
    "new-window-button",
    "fullscreen-button",
    "zoom-controls",
    "edit-controls",
    "email-link-button",
    "find-button",
    "open-file-button",
    "developer-button",
    "preferences-button",
    "history-panelmenu",
    "characterencoding-button",
  ];
  for (const id of added) CustomizableUI.addWidgetToArea(id, CustomizableUI.AREA_NAVBAR);
  const width = window.outerWidth;
  window.resizeTo(560, window.outerHeight);
  await waitUntil(() => window.outerWidth === 560, "the window is 560 px wide");
  await waitUntil(() => known("nav-bar").hasAttribute("overflowing"), "the nav bar overflows");
  const overflowed = () =>
    [...document.querySelectorAll("[overflowedItem]")]
      .map((c) => c.id)
      .sort()
      .join(",");
  // Each look at the overflow menu follows a resize event and waits for the overflow check it
  // starts to finish (moving items is asynchronous, one layout flush per item), as
  // CustomizableUITestUtils does: a slow machine is still moving items after a fixed wait.
  const afterResize = async () => {
    window.dispatchEvent(new Event("resize"));
    await window.promiseDocumentFlushed(() => {});
    await waitUntil(
      () =>
        // `=== false`: a toolbar without its overflow handling is not done with it either.
        /** @type {OverflowableToolbarElement} */ (
          /** @type {Element} */ ($("nav-bar"))
        ).overflowable?.isHandlingOverflow() === false,
      "the overflow check ends",
    );
    return overflowed();
  };
  const before = await afterResize();

  Assert.ok(before.length, "some buttons are in the overflow menu");

  await hide();
  Assert.equal(await afterResize(), before, "hidden, after a resize: the same overflowed items");
  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused && minimal(), "minimal");
  Assert.equal(await afterResize(), before, "minimal: the same overflowed items");
  toolbarOf().hold("test", "full");
  await waitUntil(() => revealedFull(), "full");
  Assert.equal(await afterResize(), before, "full: the same overflowed items");
  toolbarOf().release("test");
  await escapeUrlbar();

  await show();
  CustomizableUI.reset();
  window.resizeTo(width, window.outerHeight);
  gBrowser.removeTab(tab);
});

// 16: a minimal and a full reason together show full; the full one ending leaves minimal.
add_task(async function mixed_sizes() {
  const tab = await openPage();
  await hide();
  EventUtils.synthesizeKey("I", { shiftKey: true });
  await waitUntil(() => gURLBar.focused && minimal(), "minimal");
  const panel = /** @type {XULPopupElement | null} */ (
    /** @type {Element | null} */ ($("downloadsPanel") ?? null)
  );
  const t = toolbarOf();
  t.hold("downloads-test", "full");
  await waitUntil(() => revealedFull(), "a full reason as well: full");
  t.release("downloads-test");
  await waitUntil(() => minimal(), "it ended: back to minimal, not hidden");
  Assert.ok(!barCollapsed(), "still shown");
  Assert.ok(panel === null || panel.state === "closed", "no panel left open");
  await escapeUrlbar();
  await waitUntil(() => barCollapsed(), "hidden");
  gBrowser.removeTab(tab);
  await show();
});

// 17: the account panel has no "Get Vimma for Android or iOS" row, shown or hidden.
add_task(async function the_account_panel_has_no_mobile_promo() {
  const node = (/** @type {string} */ id) => PanelMultiView.getViewNode(document, id);
  for (const hidden of [false, true]) {
    Services.prefs.setBoolPref(PREF, hidden);
    const what = hidden ? "toolbar hidden" : "toolbar shown";
    const view = node("PanelUI-fxa");
    const shown = BrowserTestUtils.waitForEvent(view, "ViewShown");
    PanelUI.showSubView("PanelUI-fxa", $("PanelUI-menu-button"));
    await shown;
    // What browser-sync.js unhides for a signed-in user, mobile row included.
    const unhidden = [
      "PanelUI-signedin-panel",
      "PanelUI-fxa-menu-sync-status-button",
      "PanelUI-fxa-menu-get-firefox-mobile",
    ].map(node);
    const was = unhidden.map((el) => el.hidden);
    for (const el of unhidden) el.hidden = false;
    Assert.ok(
      !node("PanelUI-fxa-menu-get-firefox-mobile").checkVisibility(),
      `${what}: no mobile-app row`,
    );
    Assert.ok(
      node("PanelUI-fxa-menu-sync-status-button").checkVisibility(),
      `${what}: the Sync row stays`,
    );
    unhidden.forEach((el, i) => (el.hidden = was[i]));
    const panel = view.closest("panel");
    const closed = BrowserTestUtils.waitForEvent(panel, "popuphidden");
    panel.hidePopup();
    await closed;
  }
  await show();
});
