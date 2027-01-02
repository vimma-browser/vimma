/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/urlbar-position.md. `[ui] urlbar_position` moves the hidden toolbar's minimal
// bar: "center" floats the URL field over the page as a box, centred horizontally with its top at
// a fifth of the window's height, and Firefox's suggestions open below it; "bottom" rests the box
// on the status bar, and the suggestions open above it in Firefox's order. The prompt bar and the
// full toolbar stay at the top, the status bar is never covered, and the windows and states
// Firefox owns keep its own bar. Every check measures rectangles, so a Firefox update that moves
// the suggestions' anchor or popover fails here (decision 15).

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(4);

/* global focusContent, waitUntil, vimmaStateOf, waitForNotice -- from head.js */
/* global PopupNotifications, SitePermissions, gCustomizeMode, gNavToolbox -- browser window globals
   (browser.js) */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { PlacesTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/PlacesTestUtils.sys.mjs",
);
const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs",
);
UrlbarTestUtils.init(this);

const MAC = Services.appinfo.OS === "Darwin";
const TOOLBAR_PREF = "vimma.ui.toolbar.hidden";
const POSITION_PREF = "vimma.ui.urlbar.position";
const POSITION_ATTR = "vimma-urlbar-position";
const APPEARANCE_PREF = "vimma.theme.appearance";
const STATUSBAR_PREF = "vimma.ui.statusbar";
const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PLAIN = DIR + "file_vimma_plain.html";
const VISIBLE = { visibilityProperty: true };
/** The words typed to list suggestions; every page added below has them in its title. */
const WORDS = "vimma many";

const dir = PathUtils.join(PathUtils.tempDir, `vimma-urlbar-position-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");

/** What the test's own lookup found; a read through a missing one throws. */
function found<T>(value: T | null | undefined) {
  return value as T;
}

const $ = (id: string, win: Window = window) => win.document.getElementById(id);
const root = (win: Window = window) => win.document.documentElement;
const urlbarOf = (win: BrowserWindow = window) => found(win.gURLBar) as unknown as Element;
const rect = (el: Element) => el.getBoundingClientRect();
const viewOf = (win: BrowserWindow = window) =>
  found(urlbarOf(win).querySelector(".urlbarView")) as HTMLElement;
const statusbarOf = (win: Window = window) => found($("vimma-statusbar", win));
const frame = (win: Window = window) =>
  new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));

/** ctrl+b, then `key`, in `win`. */
function prefix(key: string, win: Window = window) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey(key, {}, win);
}

async function setPosition(position: string) {
  Services.prefs.setStringPref(POSITION_PREF, position);
  const want = position === "top" ? null : position;
  await waitUntil(() => root().getAttribute(POSITION_ATTR) === want, `the position is ${position}`);
}

/** An example.com page, selected, focused, in normal mode. */
async function openPage(url = PLAIN) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

/** Leaves the URL bar: Esc until the page has focus, as a user would. */
async function escapeUrlbar(win: BrowserWindow = window) {
  for (let i = 0; i < 4 && win.gURLBar.focused; i++) {
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    await new Promise((r) => win.requestAnimationFrame(r));
  }
  await waitUntil(() => !win.gURLBar.focused, "Esc leaves the URL bar");
}

/** `I` from the selected page. */
async function focusField(win: BrowserWindow = window) {
  await focusContent(win.gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("I", { shiftKey: true }, win);
  await waitUntil(() => win.gURLBar.focused, "I focuses the URL bar");
  await frame(win);
}

/** Types WORDS and waits for the suggestions, as many as `rows` at least. */
async function typeWords(win: BrowserWindow = window, rows = 2) {
  EventUtils.sendString(WORDS, win);
  await waitUntil(() => win.gURLBar.value === WORDS, "the typed text is in the field");
  await UrlbarTestUtils.promiseSearchComplete(win);
  await waitUntil(
    () =>
      win.gURLBar.view.isOpen &&
      urlbarOf(win).querySelectorAll(".urlbarView-row:not([type=tip])").length >= rows,
    `at least ${rows} suggestions`,
  );
  await frame(win);
}

/** 48 rem at the UI's font scale, and never wider than the window less 4 rem (behaviour 3). */
function boxWidth(win: Window = window) {
  const rootStyle = win.getComputedStyle(root(win));
  const rem = parseFloat(rootStyle.fontSize);
  const scale = parseFloat(rootStyle.getPropertyValue("--vimma-font-scale")) || 1;
  return Math.min(48 * rem * scale, win.innerWidth - 4 * rem);
}

/**
 * The field is the centred box: as wide as a picker, centred in the window, its top edge at a
 * fifth of the window's height, focused, and the topmost thing at its own centre.
 */
function assertCentred(what: string, win: BrowserWindow = window) {
  const urlbar = urlbarOf(win);
  const r = rect(urlbar);
  Assert.ok(win.gURLBar.focused, `${what}: the URL bar has focus`);
  Assert.ok(urlbar.checkVisibility(VISIBLE), `${what}: the field is visible`);
  Assert.less(Math.abs(r.width - boxWidth(win)), 1.5, `${what}: as wide as a picker`);
  Assert.less(
    Math.abs(r.left + r.width / 2 - win.innerWidth / 2),
    1.5,
    `${what}: centred in the window (${r.left}..${r.right} of ${win.innerWidth})`,
  );
  Assert.less(
    Math.abs(r.top - win.innerHeight / 5),
    1.5,
    `${what}: its top at a fifth of the window's height (${r.top} of ${win.innerHeight})`,
  );
  const hit = win.document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  Assert.ok(
    !!hit && urlbar.contains(hit),
    `${what}: the field is hit at its centre, not ${hit?.id || hit?.localName}`,
  );
}

/** How far Firefox's open background reaches past the field (urlbar.css). */
function overhangOf(win: BrowserWindow = window) {
  return parseFloat(
    win.getComputedStyle(urlbarOf(win)).getPropertyValue("--urlbar-background-overhang-open"),
  );
}

/**
 * The field is the bottom box (behaviour 4): as wide as a picker, centred in the window, resting
 * on the status bar: the open background, which reaches the overhang past the field, ends on the
 * bar's top edge. Focused, and the topmost thing at its own centre.
 */
function assertAtBottom(what: string, win: BrowserWindow = window) {
  const urlbar = urlbarOf(win);
  const r = rect(urlbar);
  const bar = rect(statusbarOf(win));
  Assert.ok(win.gURLBar.focused, `${what}: the URL bar has focus`);
  Assert.ok(urlbar.checkVisibility(VISIBLE), `${what}: the field is visible`);
  Assert.ok(statusbarOf(win).checkVisibility(VISIBLE), `${what}: the status bar shows`);
  Assert.less(Math.abs(r.width - boxWidth(win)), 1.5, `${what}: as wide as a picker`);
  Assert.less(
    Math.abs(r.left + r.width / 2 - win.innerWidth / 2),
    1.5,
    `${what}: centred in the window (${r.left}..${r.right} of ${win.innerWidth})`,
  );
  Assert.less(
    Math.abs(bar.top - overhangOf(win) - r.bottom),
    1.5,
    `${what}: its box rests on the status bar (field ${r.bottom}, bar ${bar.top})`,
  );
  const hit = win.document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  Assert.ok(
    !!hit && urlbar.contains(hit),
    `${what}: the field is hit at its centre, not ${hit?.id || hit?.localName}`,
  );
}

/** The position's own check of the field's place. */
function assertPlaced(position: string, what: string, win: BrowserWindow = window) {
  if (position === "center") assertCentred(what, win);
  else if (position === "bottom") assertAtBottom(what, win);
}

/** Where the open suggestions sit against the field: Firefox's geometry, measured at the top. */
interface Hang {
  /** the view's top less the field's bottom */
  gap: number;
  /** the view's left less the field's left */
  left: number;
  /** the view's width less the field's */
  width: number;
}

function hangOf(win: BrowserWindow = window): Hang {
  const f = rect(urlbarOf(win));
  const v = rect(viewOf(win));
  return { gap: v.top - f.bottom, left: v.left - f.left, width: v.width - f.width };
}

/**
 * The open suggestions hang from the field as they do at the top (`atTop`): right below it, as
 * wide as it and level with it.
 */
function assertBelowTheField(what: string, atTop: Hang, win: BrowserWindow = window) {
  const view = viewOf(win);
  Assert.ok(view.matches(":popover-open"), `${what}: the suggestions are an open popover`);
  const now = hangOf(win);

  for (const k of ["gap", "left", "width"] as const) {
    Assert.less(
      Math.abs(now[k] - atTop[k]),
      1.5,
      `${what}: the suggestions' ${k} against the field is ${now[k]}, ${atTop[k]} at the top`,
    );
  }
  Assert.greater(rect(view).top, rect(urlbarOf(win)).top, `${what}: below the field's top`);
}

/**
 * At the bottom the open suggestions stand on the field as they hang from it at the top
 * (`atTop`), mirrored: right above it, as wide as it and level with it, in Firefox's order with
 * the first row at the top, and Firefox's gap between the field and the nearest row.
 */
function assertAboveTheField(what: string, atTop: Hang, firstGapAtTop: number) {
  const view = viewOf();
  Assert.ok(view.matches(":popover-open"), `${what}: the suggestions are an open popover`);
  const f = rect(urlbarOf());
  const v = rect(view);
  const now = { gap: f.top - v.bottom, left: v.left - f.left, width: v.width - f.width };
  for (const k of ["gap", "left", "width"] as const) {
    Assert.less(
      Math.abs(now[k] - atTop[k]),
      1.5,
      `${what}: the suggestions' ${k} against the field is ${now[k]}, ${atTop[k]} at the top`,
    );
  }
  Assert.greaterOrEqual(v.top, -0.5, `${what}: the suggestions stay inside the window`);
  const rows = [...view.querySelectorAll(".urlbarView-row:not([hidden])")];
  const tops = rows.map((row) => rect(row).top);
  Assert.ok(
    tops.every((t, i) => i === 0 || t > tops[i - 1]),
    `${what}: the rows run down the screen in their order (${tops.join(", ")})`,
  );
  const last = rect(found(rows.at(-1)));
  Assert.less(
    Math.abs(f.top - last.bottom - firstGapAtTop),
    1.5,
    `${what}: the last row is ${f.top - last.bottom}px above the field, the first ${firstGapAtTop}px below it at the top`,
  );
  // The two halves of Firefox's joint background, mirrored: the seam is the field's top edge.
  const bg = getComputedStyle(found(urlbarOf().querySelector(".urlbar-background")));
  const viewBg = getComputedStyle(found(view.querySelector(".urlbarView-background")));
  Assert.equal(bg.borderTopLeftRadius, "0px", `${what}: the field's half is square at the seam`);
  Assert.equal(
    viewBg.borderBottomRightRadius,
    "0px",
    `${what}: the suggestions' half is square at the seam`,
  );
}

/** The gap between the field and the first row below it, with the bar at the top. */
function firstGapOf() {
  const row = found(viewOf().querySelector(".urlbarView-row:not([hidden])"));
  return rect(row).top - rect(urlbarOf()).bottom;
}

/** The status bar is whole and on top: every point of its middle row is the bar's. */
function assertStatusbarUncovered(what: string, win: BrowserWindow = window) {
  const bar = statusbarOf(win);
  const b = rect(bar);
  Assert.ok(bar.checkVisibility(VISIBLE), `${what}: the status bar shows`);
  for (let x = b.left + 2; x < b.right; x += Math.max(8, b.width / 40)) {
    // Only what the window shows: a status bar taller than the room left below the page's
    // minimum height runs past the window's foot.
    const bottom = Math.min(b.bottom, win.innerHeight);
    for (const y of [b.top + 1, (b.top + bottom) / 2, bottom - 1]) {
      const hit = win.document.elementFromPoint(x, y);
      if (!hit || !bar.contains(hit)) {
        Assert.ok(false, `${what}: ${hit?.id || hit?.className || hit?.localName} at ${x},${y}`);
        return;
      }
    }
  }
  const view = viewOf(win);
  if (view.matches(":popover-open")) {
    const bg = found(view.querySelector(".urlbarView-background"));
    Assert.lessOrEqual(rect(view).bottom, b.top + 0.5, `${what}: the suggestions end above it`);
    Assert.lessOrEqual(rect(bg).bottom, b.top + 0.5, `${what}: and so does their background`);
  }
  if (win.document.documentElement.getAttribute(POSITION_ATTR) === "bottom") {
    // The field's own half of the background, under the suggestions at the bottom.
    const fieldBg = found(urlbarOf(win).querySelector(".urlbar-background"));
    Assert.lessOrEqual(rect(fieldBg).bottom, b.top + 0.5, `${what}: the field's box ends above it`);
  }
  Assert.ok(true, `${what}: the status bar is uncovered`);
}

/** Resizes `win` and waits for the layout. */
async function resize(width: number, height: number, win: Window = window) {
  if (win.outerWidth === width && win.outerHeight === height) return;
  const resized = BrowserTestUtils.waitForEvent(win, "resize");
  win.resizeTo(width, height);
  await resized;
  await frame(win);
}

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      [TOOLBAR_PREF, true],
      ["browser.urlbar.suggest.searches", false],
      ["browser.urlbar.suggest.history", true],
      ["browser.urlbar.suggest.bookmark", true],
      ["browser.urlbar.suggest.quicksuggest.sponsored", false],
      ["browser.urlbar.suggest.quicksuggest.nonsponsored", false],
      ["browser.urlbar.suggest.engines", false],
      ["browser.urlbar.suggest.topsites", false],
    ],
  });
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  const { outerWidth, outerHeight } = window;
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(POSITION_PREF);
    await resize(outerWidth, outerHeight);
    const view = PaneViews.get(window);
    while (view?.panes) view.close();
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    }
    await PlacesUtils.history.clear();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });
  // Twelve pages with the words, so a search lists Firefox's ten rows at most (maxRichResults).
  for (let i = 0; i < 12; i++) {
    await PlacesTestUtils.addVisits({ uri: `${PLAIN}?many=${i}`, title: `Vimma many ${i}` });
  }
  Assert.equal(
    Services.prefs.getStringPref(POSITION_PREF, "top"),
    "top",
    "nothing set: the position is top",
  );
  Assert.equal(ConfigHost.config?.ui.urlbarPosition, "top", "no config.toml: top (behaviour 1)");
  Assert.ok(!root().hasAttribute(POSITION_ATTR), "and the root says nothing");
});

/** Where the suggestions sit against the field with the bar at the top, as Firefox has it. */
let topHang: Hang = { gap: NaN, left: NaN, width: NaN };
/** The gap between the field and its first suggestion at the top. */
let topFirstGap = NaN;
/** The field's place at the top. */
let topRect: DOMRect | null = null;

// Research, "Not checked in a build", first in sub-PR 1 (Delivery): a field made
// `position: fixed` inside #nav-bar resolves against the window, keeps focus and its hit-testing,
// takes what is typed, and Firefox's anchored suggestions popover follows it.
add_task(async function a_fixed_field_keeps_its_suggestions() {
  const tab = await openPage();
  await focusField();
  topRect = rect(urlbarOf());
  await typeWords();
  topHang = hangOf();
  topFirstGap = firstGapOf();
  Assert.greater(rect(viewOf()).top, rect(urlbarOf()).top, "at the top they open below the field");
  await escapeUrlbar();

  await setPosition("center");
  await focusField();
  Assert.equal(getComputedStyle(urlbarOf()).position, "fixed", "the field is fixed");
  assertCentred("centred");
  await typeWords();
  Assert.ok(gURLBar.focused, "typing keeps the focus in the field");
  Assert.equal(document.activeElement, gURLBar.inputField, "in its input");
  assertCentred("typed");
  assertBelowTheField("typed", topHang);

  // A row picked with the keys loads, as at the top.
  // Earlier test files leave pages of their own in history, which may list first: the row to
  // pick is found by its URL, not by its place in the list.
  const picked = () => gURLBar.view.selectedResult?.payload.url ?? "";
  for (let i = 0; i < 10 && !picked().includes("?many="); i++) {
    EventUtils.synthesizeKey("KEY_ArrowDown");
  }
  const url = picked();
  Assert.ok(url.includes("?many="), "Down selects a suggested page");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  await waitUntil(() => !gURLBar.focused, "Enter on a row loads it and leaves the field");
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 2: "top", or no line, is the bar as it was.
add_task(async function top_is_unchanged() {
  const tab = await openPage();
  await setPosition("top");
  await focusField();
  Assert.notEqual(getComputedStyle(urlbarOf()).position, "fixed", "the field is in its toolbar");
  const r = rect(urlbarOf());
  for (const k of ["x", "y", "width", "height"] as const) {
    Assert.equal(r[k], found(topRect)[k], `the field's ${k} is as before`);
  }
  await typeWords();
  assertBelowTheField("top", topHang);
  await escapeUrlbar();
  gBrowser.removeTab(tab);
});

// Behaviour 3: every way to the address bar shows the centred box, in a wide window and a
// narrow one.
add_task(async function center_places_the_field_and_the_suggestions_below_it() {
  const tab = await openPage();
  await setPosition("center");
  const browser = tab.linkedBrowser;
  const pageHeight = rect(browser).height;
  const ways: Array<[string, () => void]> = [
    ["I", () => EventUtils.synthesizeKey("I", { shiftKey: true })],
    ["ctrl+l", () => EventUtils.synthesizeKey("l", { ctrlKey: true })],
    // Firefox's second address bar key: alt+d on Linux, cmd+l on macOS, which has no alt+d
    // (browser-sets.inc.xhtml defines focusURLBar2 only outside XP_MACOSX).
    MAC
      ? ["cmd+l", () => EventUtils.synthesizeKey("l", { metaKey: true })]
      : ["alt+d", () => EventUtils.synthesizeKey("d", { altKey: true })],
    ["F6", () => EventUtils.synthesizeKey("KEY_F6")],
  ];
  for (const [what, press] of ways) {
    await focusContent(browser);
    press();
    await waitUntil(() => gURLBar.focused, `${what} focuses the URL bar`);
    await frame();
    assertCentred(what);
    Assert.equal(rect(browser).height, pageHeight, `${what}: the page keeps its size`);
    await escapeUrlbar();
  }
  const newTabs: Array<[string, () => void]> = [
    ["t", () => EventUtils.synthesizeKey("t")],
    ["ctrl+t", () => EventUtils.synthesizeKey("t", { ctrlKey: true })],
    ["ctrl+b c", () => prefix("c")],
  ];
  for (const [what, keys] of newTabs) {
    await focusContent(browser);
    const opened = BrowserTestUtils.waitForNewTab(gBrowser);
    keys();
    const fresh = await opened;
    await waitUntil(() => gURLBar.focused, `${what}: the new tab's URL bar has focus`);
    await frame();
    assertCentred(what);
    gBrowser.removeTab(fresh);
    await waitUntil(() => gBrowser.selectedTab === tab, "back to the page");
  }
  await focusContent(browser);
  prefix("v");
  await waitUntil(() => !!PaneViews.get(window)?.panes && gURLBar.focused, "ctrl+b v: a pane");
  await frame();
  assertCentred("a new pane");
  found(PaneViews.get(window)).close();
  await waitUntil(() => !PaneViews.get(window)?.panes, "the split is closed");

  const { outerWidth, outerHeight } = window;
  await resize(600, outerHeight);
  // Firefox's own geometry at the top in this window, which its width can change.
  await setPosition("top");
  await focusField();
  await typeWords();
  const narrowHang = hangOf();
  await escapeUrlbar();
  await setPosition("center");
  await focusField();
  assertCentred("a narrow window");
  Assert.less(boxWidth(), 48 * 16, "where the box is the window less 4 rem");
  await typeWords();
  assertBelowTheField("a narrow window", narrowHang);
  await escapeUrlbar();
  await resize(outerWidth, outerHeight);

  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 4, decision 9: at the bottom the box rests on the status bar, in both of
// `[statusbar] show`'s modes (the field is insert mode, so "auto" shows the bar while it is open),
// and the suggestions open above it in Firefox's order; the keys move through them as at the top.
add_task(async function bottom_rests_on_the_status_bar_and_opens_upward() {
  const tab = await openPage();
  await setPosition("bottom");
  const browser = tab.linkedBrowser;
  const pageHeight = rect(browser).height;
  for (const show of ["always", "auto"]) {
    await SpecialPowers.pushPrefEnv({ set: [[STATUSBAR_PREF, show]] });
    await waitUntil(
      () => root().hasAttribute("vimma-statusbar-auto") === (show === "auto"),
      `the status bar is ${show}`,
    );
    const ways: Array<[string, () => void]> = [
      ["I", () => EventUtils.synthesizeKey("I", { shiftKey: true })],
      ["ctrl+l", () => EventUtils.synthesizeKey("l", { ctrlKey: true })],
      ["F6", () => EventUtils.synthesizeKey("KEY_F6")],
    ];
    for (const [key, press] of ways) {
      const what = `${show}, ${key}`;
      await focusContent(browser);
      press();
      await waitUntil(() => gURLBar.focused, `${what} focuses the URL bar`);
      await waitUntil(
        () => !root().hasAttribute("vimma-statusbar-hidden"),
        `${what}: the status bar shows`,
      );
      await frame();
      Assert.equal(getComputedStyle(urlbarOf()).position, "fixed", `${what}: the field is fixed`);
      assertAtBottom(what);
      if (show === "always") {
        Assert.equal(rect(browser).height, pageHeight, `${what}: the page keeps its size`);
      }
      await escapeUrlbar();
    }

    await focusField();
    await typeWords();
    assertAtBottom(`${show}, typed`);
    assertAboveTheField(`${show}, typed`, topHang, topFirstGap);
    assertStatusbarUncovered(`${show}, typed`);
    // Down moves down the list, as at the top: the row it selects is below the one before.
    const selectedTop = () => rect(found(viewOf().querySelector(".urlbarView-row[selected]"))).top;
    const before = selectedTop();
    EventUtils.synthesizeKey("KEY_ArrowDown");
    await waitUntil(() => selectedTop() > before, `${show}: Down selects the row below`);
    EventUtils.synthesizeKey("KEY_ArrowUp");
    await waitUntil(() => selectedTop() === before, `${show}: Up selects the row above`);
    await escapeUrlbar();
    await SpecialPowers.popPrefEnv();
  }

  // A line open at the foot (a question, the request view: cmdline.css) lends its height, as it
  // does to the notice: the box rises above it rather than under it.
  await focusField();
  const rested = rect(urlbarOf()).bottom;
  root().style.setProperty("--vimma-notice-over-agent", "40px");
  await frame();
  Assert.less(
    Math.abs(rested - rect(urlbarOf()).bottom - 40),
    1.5,
    "a question open at the foot lifts the box by its height",
  );
  root().style.removeProperty("--vimma-notice-over-agent");
  await escapeUrlbar();

  // A row picked with the keys loads, and the bar hides.
  await focusField();
  await typeWords();
  const picked = () => gURLBar.view.selectedResult?.payload.url ?? "";
  for (let i = 0; i < 10 && !picked().includes("?many="); i++) {
    EventUtils.synthesizeKey("KEY_ArrowDown");
  }
  const url = picked();
  Assert.ok(url.includes("?many="), "Down selects a suggested page");
  const loaded = BrowserTestUtils.browserLoaded(browser, false, url);
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  await waitUntil(() => !gURLBar.focused, "Enter on a row loads it and leaves the field");
  await waitUntil(() => !urlbarOf().checkVisibility(VISIBLE), "and the bar hides");

  // A narrow window: the box is the window less 4 rem, with the same geometry.
  const { outerWidth, outerHeight } = window;
  await resize(600, outerHeight);
  await setPosition("top");
  await focusField();
  await typeWords();
  const narrowHang = hangOf();
  const narrowGap = firstGapOf();
  await escapeUrlbar();
  await setPosition("bottom");
  await focusField();
  assertAtBottom("a narrow window");
  await typeWords();
  assertAboveTheField("a narrow window", narrowHang, narrowGap);
  await escapeUrlbar();
  await resize(outerWidth, outerHeight);

  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 11, decision 10: a notice that shows while the bottom bar is open sits above it, and
// above the status bar again once the bar hides.
add_task(async function a_notice_sits_above_the_bottom_bar() {
  const tab = await openPage();
  await setPosition("bottom");
  const notice = () => found($("vimma-notice"));
  await focusField();
  vimmaStateOf(window).notice.show("above the bar");
  await waitForNotice("above the bar");
  const field = rect(urlbarOf());
  Assert.lessOrEqual(
    rect(notice()).bottom,
    field.top - overhangOf() + 0.5,
    `the notice (${rect(notice()).bottom}) sits above the bar's box (${field.top})`,
  );
  vimmaStateOf(window).notice.hide();
  await escapeUrlbar();
  vimmaStateOf(window).notice.show("above the status bar");
  await waitForNotice("above the status bar");
  const gap = rect(statusbarOf()).top - rect(notice()).bottom;
  Assert.ok(gap >= 0 && gap < 20, `with the bar hidden it sits on the status bar (${gap}px)`);
  vimmaStateOf(window).notice.hide();
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 5, decision 10: ten suggestions in a short window stop above the status bar.
add_task(async function the_status_bar_is_never_covered() {
  const tab = await openPage();
  const { outerWidth, outerHeight } = window;
  await resize(outerWidth, 420);
  for (const show of ["always", "auto"]) {
    await SpecialPowers.pushPrefEnv({ set: [[STATUSBAR_PREF, show]] });
    for (const position of ["top", "center", "bottom"]) {
      const what = `${position}, ${show}`;
      await setPosition(position);
      await focusField();
      await waitUntil(() => !root().hasAttribute("vimma-statusbar-hidden"), `${what}: it shows`);
      await frame();
      assertStatusbarUncovered(`${what}, the field alone`);
      await typeWords(window, 6);
      assertStatusbarUncovered(`${what}, with the suggestions`);
      if (position === "bottom") {
        Assert.greaterOrEqual(rect(viewOf()).top, -0.5, `${what}: the list is cut at the top`);
      }
      await escapeUrlbar();
    }
    await SpecialPowers.popPrefEnv();
  }
  // A very short window with text scaled up, as a tiling window manager and a large
  // `[theme] font_size` can give, with the status bar most of the window high: the page keeps its
  // minimum height above the bar, which stays below the field at a fifth of the height. The
  // scale is set on the root, where ui-font-size's sheet sets it.
  await resize(outerWidth, 240);
  // A status bar most of the window high: 20px a scale step (statusbar.css).
  const scale = (0.85 * window.innerHeight - 20) / 20;
  root().style.setProperty("--vimma-font-scale", String(scale));
  await setPosition("center");
  await focusField();
  const field = rect(urlbarOf());
  const bar = rect(statusbarOf());
  Assert.greater(
    bar.height,
    window.innerHeight * 0.8 - field.height,
    "the status bar reaches above a fifth of the window less the field",
  );
  Assert.lessOrEqual(field.bottom, bar.top + 0.5, "the centred field stays above the status bar");
  assertStatusbarUncovered("center, a very short window");
  await escapeUrlbar();
  root().style.removeProperty("--vimma-font-scale");
  await resize(outerWidth, outerHeight);
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 6: Enter and Esc leave the moved bar as they leave it at the top (issue #1846).
add_task(async function enter_and_esc_leave_the_moved_bar() {
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  for (const position of ["center", "bottom"]) {
    await setPosition(position);
    await enterAndEsc(browser);
  }
  await setPosition("top");
  gBrowser.removeTab(tab);
});

async function enterAndEsc(browser: MozBrowser) {
  await focusField();
  EventUtils.sendString(PLAIN + "?typed");
  const loaded = BrowserTestUtils.browserLoaded(browser, false, (u) => u.endsWith("?typed"));
  EventUtils.synthesizeKey("KEY_Enter");
  await loaded;
  await waitUntil(() => !gURLBar.focused, "Enter loads and leaves the field");
  await waitUntil(() => document.activeElement === browser, "focus is in the page");
  await waitUntil(() => !urlbarOf().checkVisibility(VISIBLE), "and the bar hides");

  await focusField();
  await typeWords();
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => document.activeElement === browser, "one Esc focuses the page");
  Assert.ok(!gURLBar.view.isOpen, "the suggestions are closed");
  Assert.notEqual(gURLBar.value, WORDS, "the typed text is reverted");
  Assert.equal(VimmaHost.status(window).mode, "normal", "in normal mode");
  await waitUntil(() => !urlbarOf().checkVisibility(VISIBLE), "and the bar hides");
}

// Behaviour 7, decisions 6 and 7: a permission prompt hangs from its icon at the top, next to the
// site's identity, in every position; one that opens while the field is focused in the centre
// moves the bar to the top with the field still focused, and the bar returns when it closes.
add_task(async function a_prompt_moves_the_bar_to_the_top_and_back() {
  const tab = await openPage();
  for (const position of ["top", "center", "bottom"]) {
    await setPosition(position);
    await focusField();
    assertPlaced(position, `${position}, before the prompt`);
    const shown = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.navigator.geolocation.getCurrentPosition(
        () => {},
        () => {},
      );
    });
    await shown;
    await frame();
    const what = `${position}, a permission prompt`;
    Assert.ok(root().hasAttribute("vimma-toolbar-prompt"), `${what}: the prompt bar shows`);
    Assert.notEqual(getComputedStyle(urlbarOf()).position, "fixed", `${what}: in its toolbar`);
    const r = rect(urlbarOf());
    Assert.equal(r.top, found(topRect).top, `${what}: the field is at the top`);
    Assert.ok(gURLBar.focused, `${what}: the field keeps focus`);
    const panel = PopupNotifications.panel as XULPopupElement;
    Assert.equal(panel.anchorNode?.id, "geo-notification-icon", `${what}: hangs from its icon`);
    Assert.ok(found(panel.anchorNode).checkVisibility(VISIBLE), `${what}: which is visible`);
    Assert.ok(
      [$("identity-icon"), $("trust-icon-container")].some((el) => el?.checkVisibility(VISIBLE)),
      `${what}: next to the site's identity`,
    );
    Assert.less(rect(panel).top, window.innerHeight / 5, `${what}: at the top of the window`);

    const hidden = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popuphidden");
    (PopupNotifications.panel.firstElementChild as MozPopupNotification).secondaryButton.click();
    await hidden;
    await waitUntil(() => !root().hasAttribute("vimma-toolbar-prompt"), `${what}: it closes`);
    await frame();
    if (gURLBar.focused) assertPlaced(position, `${position}, after the prompt`);
    await escapeUrlbar();
    // A site's permission is remembered for the session: forget it for the next round.
    SitePermissions.removeFromPrincipal(
      tab.linkedBrowser.contentPrincipal,
      "geo",
      tab.linkedBrowser,
    );
  }
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 8: with the toolbar shown the address bar stays where Firefox puts it.
add_task(async function a_shown_toolbar_ignores_the_position() {
  const tab = await openPage();
  for (const position of ["center", "bottom"]) {
    await setPosition(position);
    Services.prefs.setBoolPref(TOOLBAR_PREF, false);
    await waitUntil(() => !root().hasAttribute("vimma-toolbar-hidden"), "the toolbar shows");
    await focusField();
    Assert.notEqual(
      getComputedStyle(urlbarOf()).position,
      "fixed",
      `${position}: the field is in its toolbar`,
    );
    Assert.equal(rect(urlbarOf()).top, found(topRect).top, `${position}: at the top`);
    await escapeUrlbar();
    Services.prefs.setBoolPref(TOOLBAR_PREF, true);
    await waitUntil(() => root().hasAttribute("vimma-toolbar-hidden"), "hidden again");
  }
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 8, decision 13: a pop-up window, customize mode and F11 fullscreen keep Firefox's bar.
add_task(async function firefox_owned_windows_ignore_the_position() {
  const tab = await openPage();
  for (const position of ["center", "bottom"]) {
    await setPosition(position);
    await firefoxOwned(tab);
  }
  await setPosition("top");
  gBrowser.removeTab(tab);
});

async function firefoxOwned(tab: MozTabbrowserTab) {
  const popupOpened = BrowserTestUtils.waitForNewWindow();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.open(content.location.href, "_blank", "popup,width=400,height=300");
  });
  const popup = await popupOpened;
  Assert.ok(root(popup).hasAttribute("popup-window"), "a pop-up window");
  Assert.notEqual(
    popup.getComputedStyle(urlbarOf(popup)).position,
    "fixed",
    "its read-only address bar stays in its toolbar",
  );
  Assert.less(rect(urlbarOf(popup)).top, popup.innerHeight / 5, "at the top");
  await BrowserTestUtils.closeWindow(popup);
  await SimpleTest.promiseFocus(window);

  const ready = BrowserTestUtils.waitForEvent(gNavToolbox, "customizationready");
  gCustomizeMode.enter();
  await ready;
  Assert.notEqual(getComputedStyle(urlbarOf()).position, "fixed", "customize mode: in place");
  const done = BrowserTestUtils.waitForEvent(gNavToolbox, "aftercustomization");
  gCustomizeMode.exit();
  await done;

  const full = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = true;
  await full;
  await waitUntil(() => root().hasAttribute("inFullscreen"), "F11 fullscreen");
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the URL bar has focus in fullscreen");
  Assert.notEqual(getComputedStyle(urlbarOf()).position, "fixed", "F11: Firefox's toolbox");
  await escapeUrlbar();
  const back = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = false;
  await back;
  await waitUntil(() => !root().hasAttribute("inFullscreen"), "out of fullscreen");
}

// Behaviour 9: a private window places the bar as a normal one, and still says private.
add_task(async function a_private_window_places_the_bar_the_same() {
  await setPosition("center");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await waitUntil(
    () => (statusbarOf(priv).textContent ?? "").includes("private"),
    "a private window says private",
  );
  await waitUntil(() => root(priv).getAttribute(POSITION_ATTR) === "center", "its position");
  BrowserTestUtils.startLoadingURIString(priv.gBrowser.selectedBrowser, PLAIN);
  await BrowserTestUtils.browserLoaded(priv.gBrowser.selectedBrowser, false, PLAIN);
  // head.js's focusContent checks the first window's focus: this one is focused by hand.
  await SimpleTest.promiseFocus(priv.gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("l", { ctrlKey: true }, priv);
  await waitUntil(() => priv.gURLBar.focused, "ctrl+l in the private window");
  await frame(priv);
  assertCentred("private", priv);
  Assert.ok((statusbarOf(priv).textContent ?? "").includes("private"), "still says private");
  await escapeUrlbar(priv);
  Services.prefs.setStringPref(POSITION_PREF, "bottom");
  await waitUntil(() => root(priv).getAttribute(POSITION_ATTR) === "bottom", "bottom");
  await SimpleTest.promiseFocus(priv.gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("l", { ctrlKey: true }, priv);
  await waitUntil(() => priv.gURLBar.focused, "ctrl+l in the private window, at the bottom");
  await frame(priv);
  assertAtBottom("private, bottom", priv);
  assertStatusbarUncovered("private, bottom", priv);
  Assert.ok((statusbarOf(priv).textContent ?? "").includes("private"), "the bar says private");
  await BrowserTestUtils.closeWindow(priv);
  // Keys go to the focused window: the next task's go to this one again.
  await SimpleTest.promiseFocus(window);
  await setPosition("top");
});

// Behaviour 10, decision 11: centred in the window, not the pane, and drawn over the side panel
// and both panes of a split wherever they meet the field.
add_task(async function the_box_is_centred_in_the_window_with_a_split_and_the_side_panel() {
  const tab = await openPage();
  await setPosition("center");
  const { outerWidth, outerHeight } = window;
  // Narrow enough that the side panel reaches under the box.
  await resize(900, outerHeight);
  /** Every point along the field's middle row is the field's. */
  const assertOnTop = (what: string) => {
    const r = rect(urlbarOf());
    for (let x = r.left + 3; x < r.right - 3; x += 6) {
      const hit = document.elementFromPoint(x, r.top + r.height / 2);
      if (!hit || !urlbarOf().contains(hit)) {
        Assert.ok(false, `${what}: ${hit?.id || hit?.className || hit?.localName} at x ${x}`);
        return;
      }
    }
    Assert.ok(true, `${what}: the field is drawn over everything along its row`);
  };

  await focusContent(tab.linkedBrowser);
  prefix("v");
  await waitUntil(() => !!PaneViews.get(window)?.panes && gURLBar.focused, "ctrl+b v: a pane");
  await frame();
  assertCentred("a split");
  const panes = [...gBrowser.tabpanels.querySelectorAll("browser")].filter((b) =>
    b.checkVisibility(VISIBLE),
  );
  Assert.greaterOrEqual(panes.length, 2, "two panes show");
  const f = rect(urlbarOf());
  for (const pane of panes) {
    const p = rect(pane);
    Assert.ok(p.left < f.right && p.right > f.left, "each pane reaches under the box");
  }
  assertOnTop("a split");
  await escapeUrlbar();
  await setPosition("bottom");
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("l", { ctrlKey: true });
  await waitUntil(() => gURLBar.focused, "ctrl+l in a split, at the bottom");
  await frame();
  assertAtBottom("a split, bottom");
  assertOnTop("a split, bottom");
  await escapeUrlbar();
  await setPosition("center");

  // The tab list closes as the address bar takes focus (side-panel.mts addressBarFocused), but
  // other side panels (the agent's chat, a PDF's outline) stay: the list's box, shown again
  // under the focused field, stands in for them, at the level every side panel has.
  // From the page, in normal mode: Esc's focus move to the pane can land after the key.
  await focusContent(gBrowser.selectedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the pane is in normal mode");
  prefix("b");
  // By its id: other side panels (the bookmarks, a PDF's outline) an earlier test opened keep
  // their hidden boxes before it in the document.
  const sidePanel = () => document.getElementById("vimma-panel") as HTMLElement | null;
  await waitUntil(() => !!sidePanel()?.checkVisibility(VISIBLE), "ctrl+b b opens the side panel");
  EventUtils.synthesizeKey("l", { ctrlKey: true });
  await waitUntil(() => gURLBar.focused, "ctrl+l from the side panel");
  const box = found(sidePanel());
  box.hidden = false;
  await frame();
  Assert.ok(box.checkVisibility(VISIBLE), "a side panel shows beside the split");
  assertCentred("the side panel and a split");
  const s = rect(box);
  const g = rect(urlbarOf());
  Assert.ok(s.left < g.right && s.right > g.left, "the side panel reaches under the box");
  assertOnTop("the side panel and a split");
  box.hidden = true;
  await escapeUrlbar();
  found(PaneViews.get(window)).close();
  await waitUntil(() => !PaneViews.get(window)?.panes, "the split is closed");
  await resize(outerWidth, outerHeight);
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 12, decision 12: the box takes the theme, dark and light: the field and the
// suggestions keep their colours, and the box has a one-pixel border in the muted colour and the
// theme's corner radius, as a picker has.
add_task(async function the_box_takes_the_theme() {
  const tab = await openPage();
  for (const position of ["center", "bottom"]) {
    await setPosition(position);
    await boxTakesTheTheme(position);
  }
  await setPosition("top");
  gBrowser.removeTab(tab);
});

async function boxTakesTheTheme(position: string) {
  const token = (name: string) => getComputedStyle(root()).getPropertyValue(name).trim();
  /** A colour token as getComputedStyle reports colours. */
  const colour = (name: string) => {
    const probe = document.createElementNS("http://www.w3.org/1999/xhtml", "div");
    probe.style.color = `var(${name})`;
    document.documentElement.append(probe);
    const out = getComputedStyle(probe).color;
    probe.remove();
    return out;
  };
  for (const appearance of ["dark", "light"]) {
    await SpecialPowers.pushPrefEnv({ set: [[APPEARANCE_PREF, appearance]] });
    await frame();
    await focusField();
    const what = `${position}, ${appearance}`;
    const bg = found(urlbarOf().querySelector(".urlbar-background"));
    const radius = `${parseFloat(token("--vimma-radius")) || 0}px`;
    const check = (el: Element, part: string) => {
      const s = getComputedStyle(el);
      Assert.equal(s.backgroundColor, colour("--vimma-bg"), `${what}, ${part}: --vimma-bg`);
      for (const side of ["Left", "Right"] as const) {
        Assert.equal(s[`border${side}Width`], "1px", `${what}, ${part}: a 1px border`);
        Assert.equal(
          s[`border${side}Color`],
          colour("--vimma-muted"),
          `${what}, ${part}: in --vimma-muted`,
        );
      }
    };
    check(bg, "the field");
    Assert.equal(
      getComputedStyle(bg).borderTopLeftRadius,
      radius,
      `${what}: the field has the theme's radius`,
    );
    await typeWords();
    const viewBg = found(viewOf().querySelector(".urlbarView-background"));
    check(bg, "the open field");
    check(viewBg, "the suggestions");
    // The box's outer corners: the field's and the suggestions' far ones, mirrored at the bottom.
    const [fieldCorner, viewCorner] =
      position === "bottom"
        ? (["borderBottomLeftRadius", "borderTopRightRadius"] as const)
        : (["borderTopLeftRadius", "borderBottomRightRadius"] as const);
    Assert.equal(getComputedStyle(bg)[fieldCorner], radius, `${what}: the field's outer corners`);
    Assert.equal(
      getComputedStyle(viewBg)[viewCorner],
      radius,
      `${what}: the suggestions' outer corners`,
    );
    await escapeUrlbar();
    await SpecialPowers.popPrefEnv();
  }
}

// Behaviour 13: the elements, their roles and their order in the document do not change.
add_task(async function the_field_and_results_keep_their_roles_and_order() {
  const tab = await openPage();
  const shape = async () => {
    await focusField();
    await typeWords();
    const input = gURLBar.inputField;
    const results = found(viewOf().querySelector("[role=listbox], #urlbar-results"));
    const out = {
      parent: urlbarOf().parentElement?.id,
      inNavBar: !!urlbarOf().closest("#nav-bar"),
      inputRole: input.getAttribute("role"),
      owns: input.getAttribute("aria-controls"),
      resultsRole: results.getAttribute("role"),
      rows: [...results.querySelectorAll("[role=option]")].map((r) => r.id).length > 0,
      inputBeforeResults: !!(
        input.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING
      ),
    };
    await escapeUrlbar();
    return out;
  };
  await setPosition("top");
  const atTop = await shape();
  await setPosition("center");
  const centred = await shape();
  Assert.deepEqual(centred, atTop, "the same elements, roles and order");
  await setPosition("bottom");
  Assert.deepEqual(await shape(), atTop, "at the bottom too");
  Assert.equal(centred.parent, "urlbar-container", "the field stays in its container");
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 7, docs/security/06-chrome-ui-rendering.md C3: a doorhanger whose anchor is outside
// the toolbar and hidden falls back to an icon in the address bar (browser.js,
// getVisibleAnchorElement). In search mode the minimal bar shows the engine's icon, which a moved
// position puts in the middle of the window or at its foot, and otherwise it shows none: the
// prompt bar comes instead, so the fallback is at the top, beside the site's identity. A blank page's field, still unedited,
// does not hold doorhangers back (browser.js, shouldSuppress).
add_task(async function a_prompt_anchored_outside_the_bar_opens_at_the_top() {
  // What this task uses of Firefox beyond the shared types: search mode (UrlbarInputBase.mjs),
  // the default engine (SearchService) and PopupNotifications.show.
  const bar = gURLBar as unknown as { searchMode: { engineName: string; entry: string } | null };
  const { SearchService: search } = ChromeUtils.importESModule(
    "moz-src:///toolkit/components/search/SearchService.sys.mjs",
  ) as unknown as { SearchService: { getDefault(): Promise<{ name: string }> } };
  const popups = PopupNotifications as unknown as {
    show(...args: unknown[]): { remove(): void };
  };
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const anchor = document.createXULElement("box");
  anchor.id = "vimma-test-outside-anchor";
  anchor.setAttribute("hidden", "true");
  found($("navigator-toolbox")).append(anchor);
  // PopupNotifications' anchor override on the browser (getAnchorFromBrowser), as add-on
  // install prompts use it.
  (tab.linkedBrowser as unknown as Record<string, unknown>)["vimma-test-popupnotificationanchor"] =
    anchor;
  const browser = tab.linkedBrowser;
  const engine = await search.getDefault();
  // At the top without search mode the minimal bar shows no fallback at all: the prompt would
  // otherwise open unanchored.
  for (const position of ["top", "center", "bottom"]) {
    const what = `${position}, an anchor outside the bar`;
    await setPosition(position);
    gURLBar.focus();
    await waitUntil(() => gURLBar.focused, `${what}: the field has focus`);
    if (position !== "top") {
      bar.searchMode = { engineName: engine.name, entry: "oneoff" };
      await waitUntil(() => gURLBar.hasAttribute("searchmode"), `${what}: search mode`);
    }
    await frame();
    const shown = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popupshown");
    const note = popups.show(
      browser,
      "vimma-test",
      "A test prompt",
      "vimma-test-notification-icon",
      { label: "OK", accessKey: "O", callback() {} },
      null,
      {},
    );
    await shown;
    await frame();
    const panel = PopupNotifications.panel as XULPopupElement;
    const at = found(panel.anchorNode);
    Assert.ok(root().hasAttribute("vimma-toolbar-prompt"), `${what}: the prompt bar shows`);
    Assert.ok(at.checkVisibility(VISIBLE), `${what}: the panel's anchor (${at.id}) is visible`);
    Assert.ok(!!at.closest("#nav-bar"), `${what}: in the address bar`);
    Assert.lessOrEqual(
      rect(at).bottom,
      found(topRect).bottom + 0.5,
      `${what}: at the top of the window (${at.id || at.className} at ${rect(at).top})`,
    );
    const hidden = BrowserTestUtils.waitForEvent(PopupNotifications.panel, "popuphidden");
    note.remove();
    await hidden;
    await waitUntil(() => !root().hasAttribute("vimma-toolbar-prompt"), `${what}: it closes`);
    bar.searchMode = null;
    await escapeUrlbar();
  }
  anchor.remove();
  await setPosition("top");
  gBrowser.removeTab(tab);
});

// Behaviour 1, decision 3: config.toml's line moves the bar in every open window on reload.
add_task(async function a_reload_moves_the_bar_in_open_windows() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
    ],
  });
  const other = await BrowserTestUtils.openNewBrowserWindow();
  let n = 0;
  const write = (text: string) => IOUtils.writeUTF8(configFile, `${text}\n${"#".repeat(++n)}\n`);
  await write(`[ui]\nurlbar_position = "center"`);
  await waitUntil(() => ConfigHost.config?.ui.urlbarPosition === "center", "the poll reads it");
  for (const win of [window, other]) {
    await waitUntil(() => root(win).getAttribute(POSITION_ATTR) === "center", "both windows");
  }
  await write(`[ui]\nurlbar_position = "centre"`);
  await new Promise((r) => setTimeout(r, 600));
  Assert.equal(ConfigHost.config?.ui.urlbarPosition, "center", "a bad value keeps the last good");
  Assert.equal(root(other).getAttribute(POSITION_ATTR), "center", "and the bar stays");
  await write(`[ui]\nurlbar_position = "bottom"`);
  for (const win of [window, other]) {
    await waitUntil(() => root(win).getAttribute(POSITION_ATTR) === "bottom", "bottom in both");
  }
  await write(`[ui]\nurlbar_position = "top"`);
  for (const win of [window, other]) {
    await waitUntil(() => !root(win).hasAttribute(POSITION_ATTR), "back to the top in both");
  }
  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);
  await IOUtils.remove(configFile);
  await SpecialPowers.popPrefEnv();
  await ConfigHost.reload();
  Assert.equal(Services.prefs.getStringPref(POSITION_PREF, "top"), "top", "no config: top");
});
