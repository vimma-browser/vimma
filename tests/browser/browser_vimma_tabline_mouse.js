/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tab-line-mouse.md. `[ui] tabline_mouse = true` lets the pointer use the tab
// line: a press on a tab's entry switches to it, and a double press closes it, as `x` on its row
// in the side panel does. Off by default, when the line has no pointer handler at all. A press
// never takes focus, does nothing off the entries, with another button or while one of Vimma's
// surfaces holds the keyboard, and the entries hold still under the pointer.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(4);

/* global focusContent, waitUntil, shownNoticeText -- from head.js */
/* global InspectorUtils -- the browser window's globals */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { CloseLastTab } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/close-last-ops.mjs",
);

const PREF = "vimma.ui.tabline";
const PAGE = "https://example.com/";
const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const LEAVE = ROOT + "file_vimma_leave_page.html";
const dir = PathUtils.join(PathUtils.tempDir, `vimma-tabline-mouse-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");

/** Two frames: a press's events and the redraw it schedules have run. */
const twoFrames = (/** @type {Window} */ win = window) =>
  new Promise((r) => win.requestAnimationFrame(() => win.requestAnimationFrame(r)));

/** @param {Window} [win] */
const line = (win = window) =>
  /** @type {HTMLElement} */ (win.document.getElementById("vimma-tabline"));
/** @param {Window} [win] */
const drawn = (win = window) => !!line(win) && !line(win).hidden && line(win).clientHeight > 0;
/** @param {Window} [win] */
const entries = (win = window) => [
  .../** @type {NodeListOf<HTMLElement>} */ (line(win).querySelectorAll(".vimma-tabline-tab")),
];
/** @param {Window} [win] */
const names = (win = window) =>
  entries(win).map((e) => e.querySelector(".vimma-tabline-name")?.textContent ?? "");
/** @param {string} name @param {Window} [win] */
const entryOf = (name, win = window) =>
  entries(win).find((e) => e.querySelector(".vimma-tabline-name")?.textContent === name);
/** @param {BrowserWindow} [win] */
const mode = (win = window) => VimmaHost.status(win).mode;
const liveText = () =>
  document.getElementById("vimma-statusbar")?.querySelector(".vimma-sb-live")?.textContent ?? "";
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
/** Whether the line has a listener for `type`. @param {string} type @param {Window} [win] */
const listens = (type, win = window) => Services.els.hasListenersFor(line(win), type);
/** @param {MozTabbrowserTab} tab */
const isClosed = (tab) => !tab.isConnected || tab.closing;

/**
 * Opens `${PAGE}?<title>` selected, titled `title`.
 * @param {string} title
 * @param {BrowserWindow} [win]
 */
async function openPage(title, win = window) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, `${PAGE}?${title}`);
  await SpecialPowers.spawn(tab.linkedBrowser, [title], (t) => {
    content.document.title = t;
  });
  await waitUntil(() => tab.linkedBrowser.contentTitle === title, "the page has its title");
  return tab;
}

/** @param {BrowserWindow} [win] */
function closeOthers(win = window) {
  while (win.gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (win.gBrowser.tabs.at(-1)));
  }
}

/** @param {BrowserWindow} [win] */
async function focusPage(win = window) {
  const browser = win.gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the page has loaded");
  await focusContent(browser);
  await waitUntil(() => mode(win) === "normal", "normal mode");
}

let writes = 0;
/**
 * Writes config.toml's `[ui] tabline_mouse`, or leaves it out (null), and waits for the read.
 * @param {boolean | null} on
 */
async function setMouse(on) {
  const body = on === null ? "" : `[ui]\ntabline_mouse = ${on}\n`;
  await IOUtils.writeUTF8(configFile, `${body}${"#".repeat(++writes)}\n`);
  await ConfigHost.reload();
  await waitUntil(() => ConfigHost.config?.ui.tablineMouse === !!on, "the config is read");
}

/**
 * The centre of an entry, relative to the line: a second press goes to the same place, as a
 * hand that does not move between the two presses.
 * @param {string} name
 * @param {Window} [win]
 */
async function spotOf(name, win = window) {
  await waitUntil(() => entryOf(name, win), `${name} has an entry`);
  const e = /** @type {HTMLElement} */ (entryOf(name, win)).getBoundingClientRect();
  const l = line(win).getBoundingClientRect();
  return { x: e.left - l.left + e.width / 2, y: e.top - l.top + e.height / 2 };
}

/**
 * A press of the primary button (or `button`) at a spot of the line.
 * @param {{ x: number, y: number }} spot
 * @param {{ clickCount?: number, button?: number }} [options]
 * @param {Window} [win]
 */
function pressAt(spot, options = {}, win = window) {
  EventUtils.synthesizeMouse(line(win), spot.x, spot.y, { type: "mousemove" }, win);
  EventUtils.synthesizeMouse(line(win), spot.x, spot.y, options, win);
}

/**
 * A press with no pointer move before it, as the fourth click of a burst.
 * @param {{ x: number, y: number }} spot
 * @param {{ clickCount?: number }} [options]
 */
function pressStill(spot, options = {}) {
  EventUtils.synthesizeMouse(line(), spot.x, spot.y, options);
}

/**
 * Adds `count` background tabs and waits until each has loaded and its entry has its title, so
 * the entries' widths no longer change.
 * @param {string} prefix
 * @param {number} count
 */
async function addLoaded(prefix, count) {
  const loads = [];
  for (let i = 1; i <= count; i++) {
    const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?${prefix}-${i}`);
    loads.push(BrowserTestUtils.browserLoaded(tab.linkedBrowser));
  }
  await Promise.all(loads);
  await waitUntil(() => gBrowser.tabs.every((t) => !t.hasAttribute("busy")), "every tab loaded");
  await twoFrames();
}

/**
 * A press on `name`'s entry, then a second press at the same place once the line has redrawn.
 * @param {string} name
 * @param {Window} [win]
 */
async function doublePress(name, win = window) {
  const spot = await spotOf(name, win);
  pressAt(spot, {}, win);
  await twoFrames(win);
  pressAt(spot, { clickCount: 2 }, win);
  await twoFrames(win);
}

/** Moves the pointer off the line, onto the page. */
function pointerAway(win = window) {
  EventUtils.synthesizeMouseAtCenter(win.gBrowser.selectedBrowser, { type: "mousemove" }, win);
}

add_task(async function setup() {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      [PREF, "always"],
      ["vimma.config.path", configFile],
    ],
  });
  registerCleanupFunction(async () => {
    closeOthers();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });
});

// Behaviours 1 and 2, decisions 1 and 4: off, the line has no pointer handler.
add_task(async function off_by_default_a_press_does_nothing() {
  await setMouse(null);
  const a = await openPage("off-a");
  const b = await openPage("off-b");
  await waitUntil(() => names().includes("off-a"), "listed");
  Assert.ok(!listens("mousedown") && !listens("mouseleave"), "no pointer handler");
  await doublePress("off-a");
  Assert.equal(gBrowser.selectedTab, b, "a press switches nothing");
  Assert.ok(!isClosed(a) && !isClosed(b), "and a double press closes nothing");
  await setMouse(false);
  await doublePress("off-a");
  Assert.equal(gBrowser.selectedTab, b, "false is off too");
  Assert.ok(!isClosed(a), "nothing closed");
  closeOthers();
});

// Behaviours 4, 10 and 16, decision 7: a press switches as gb does, the status bar says where.
add_task(async function a_press_switches_to_the_tab() {
  await setMouse(true);
  Assert.ok(listens("mousedown"), "on: the line listens");
  const a = await openPage("sw-a");
  await openPage("sw-b");
  await focusPage();
  pressAt(await spotOf("sw-a"));
  await waitUntil(() => gBrowser.selectedTab === a, "the press switches to sw-a");
  // Trimmed: the live region adds a space to say the same words again (a repeat of this file).
  await waitUntil(() => liveText().trim() === "tab 2 of 3", "the live region says its place");
  await waitUntil(() => document.activeElement === a.linkedBrowser, "focus follows as by key");
  Assert.ok(!isClosed(a), "one press closes nothing");
  closeOthers();
});

add_task(async function a_press_on_the_current_tab_changes_nothing() {
  await setMouse(true);
  await openPage("cur-a");
  const b = await openPage("cur-b");
  await focusPage();
  pressAt(await spotOf("cur-b"));
  await twoFrames();
  Assert.equal(gBrowser.selectedTab, b, "still the same tab");
  Assert.equal(document.activeElement, b.linkedBrowser, "the page keeps focus");
  Assert.equal(mode(), "normal", "and the mode");
  Assert.equal(gBrowser.tabs.length, 3, "nothing closed");
  closeOthers();
});

// Behaviours 5 and 12, decision 9: a double press closes a background or the current tab, and
// ctrl+shift+t reopens it.
add_task(async function a_double_press_closes_the_tab() {
  await setMouse(true);
  const a = await openPage("dbl-a");
  const b = await openPage("dbl-b");
  await focusPage();
  await doublePress("dbl-a");
  await waitUntil(() => isClosed(a), "a background tab closes");
  Assert.ok(!isClosed(b), "the other stays");
  await waitUntil(() => !names().includes("dbl-a"), "its entry is gone");

  await doublePress("dbl-b");
  await waitUntil(() => isClosed(b), "the current tab closes");
  // SessionStore keeps a closed tab once its page's last state arrives from the content process.
  await waitUntil(
    () => SessionStore.getClosedTabDataForWindow(window)[0]?.title === "dbl-b",
    "kept as a closed tab",
  );
  await focusPage();
  EventUtils.synthesizeKey("t", { ctrlKey: true, shiftKey: true });
  await waitUntil(
    () => gBrowser.tabs.some((t) => t.linkedBrowser.currentURI.spec === `${PAGE}?dbl-b`),
    "ctrl+shift+t reopens it",
  );
  closeOthers();
});

// Behaviour 6, decision 8: the second press lands on another tab's entry; nothing happens.
add_task(async function a_second_press_on_another_tab_closes_nothing() {
  await setMouse(true);
  const a = await openPage("mv-a");
  const b = await openPage("mv-b");
  const c = await openPage("mv-c");
  await focusPage();
  const spot = await spotOf("mv-b");
  pressAt(spot);
  await waitUntil(() => gBrowser.selectedTab === b, "the first press switches to mv-b");
  // The first tab's title grows: every entry after it moves right, so mv-a's entry, the one
  // before mv-b, is now under the pointer.
  await SpecialPowers.spawn(a.linkedBrowser, [], () => {
    content.document.title = "mv-a with a longer title";
  });
  await waitUntil(() => names()[1] === "mv-a with a l…", "the longer title is drawn");
  await twoFrames();
  const under = /** @type {Element} */ (
    document.elementFromPoint(
      line().getBoundingClientRect().left + spot.x,
      line().getBoundingClientRect().top + spot.y,
    )
  ).closest(".vimma-tabline-tab");
  Assert.ok(
    under && !under.textContent?.includes("mv-b"),
    "another tab's entry is under the pointer now",
  );
  pressAt(spot, { clickCount: 2 });
  await twoFrames();
  Assert.ok(!isClosed(a) && !isClosed(b) && !isClosed(c), "the second press closes nothing");
  Assert.equal(gBrowser.selectedTab, b, "and switches to nothing");
  closeOthers();
});

// Behaviour 7, decision 11: a triple press closes one tab and touches no other.
add_task(async function a_triple_press_closes_one_tab() {
  await setMouse(true);
  const a = await openPage("tri-a");
  const b = await openPage("tri-b");
  const c = await openPage("tri-c");
  await focusPage();
  const spot = await spotOf("tri-b");
  pressAt(spot);
  await twoFrames();
  pressAt(spot, { clickCount: 2 });
  await waitUntil(() => isClosed(b), "the double press closes tri-b");
  await twoFrames();
  const selected = gBrowser.selectedTab;
  pressAt(spot, { clickCount: 3 });
  await twoFrames();
  Assert.ok(!isClosed(a) && !isClosed(c), "the third press closes nothing");
  Assert.equal(gBrowser.selectedTab, selected, "and switches to nothing");
  closeOthers();
});

// Behaviour 7: GTK counts clicks only up to 3, so a fourth press of a burst arrives as a first
// press; after a close, presses wait for the pointer to move.
add_task(async function a_fourth_press_waits_for_the_pointer_to_move() {
  await setMouse(true);
  const a = await openPage("q4-a");
  const b = await openPage("q4-b");
  const c = await openPage("q4-c");
  await focusPage();
  const spot = await spotOf("q4-b");
  pressAt(spot);
  await waitUntil(() => gBrowser.selectedTab === b, "switched");
  await twoFrames();
  pressStill(spot, { clickCount: 2 });
  await waitUntil(() => isClosed(b), "the double press closes q4-b");
  await twoFrames();
  const selected = gBrowser.selectedTab;
  pressStill(spot, { clickCount: 1 });
  await twoFrames();
  pressStill(spot, { clickCount: 2 });
  await twoFrames();
  Assert.equal(gBrowser.selectedTab, selected, "the fourth and fifth presses switch nothing");
  Assert.ok(!isClosed(a) && !isClosed(c), "and close nothing");
  pressAt(await spotOf("q4-a"));
  await waitUntil(
    () => gBrowser.selectedTab === a,
    "once the pointer moves, a press switches again",
  );
  closeOthers();
});

// A tab with no browser (never loaded, or put to sleep) is renamed when it is selected; a double
// press still closes it (decision 9).
add_task(async function a_double_press_closes_a_tab_without_a_browser() {
  await setMouse(true);
  await openPage("nb-loaded");
  const lazy = BrowserTestUtils.addTab(gBrowser, `${PAGE}?nb-lazy`, { createLazyBrowser: true });
  const asleep = await openPage("nb-asleep");
  await openPage("nb-last");
  gBrowser.discardBrowser(asleep);
  await waitUntil(() => !asleep.linkedPanel, "put to sleep");
  for (const tab of [lazy, asleep]) {
    await waitUntil(() => entries().some((e) => !e.hasAttribute("current")), "drawn");
    const entry = /** @type {HTMLElement} */ (entries()[gBrowser.visibleTabs.indexOf(tab)]);
    const r = entry.getBoundingClientRect();
    const l = line().getBoundingClientRect();
    const spot = { x: r.left - l.left + r.width / 2, y: r.top - l.top + r.height / 2 };
    pressAt(spot);
    await waitUntil(() => gBrowser.selectedTab === tab, "the press wakes and selects it");
    await twoFrames();
    pressAt(spot, { clickCount: 2 });
    await waitUntil(() => isClosed(tab), "the double press closes it");
    await twoFrames();
  }
  closeOthers();
});

// Behaviour 8, decision 10: in a line that overflows, the entries hold still under the pointer.
add_task(async function the_entries_hold_still_in_a_line_that_overflows() {
  await setMouse(true);
  await addLoaded("hold", 30);
  const tabs = gBrowser.tabs.slice(1);
  gBrowser.selectedTab = /** @type {MozTabbrowserTab} */ (tabs[14]);
  await waitUntil(
    () => line().querySelector('.vimma-tabline-more[data-side="after"]'),
    "overflows",
  );
  await waitUntil(() => entries().some((e) => e.hasAttribute("current")), "drawn");
  const shown = () => entries().map((e) => e.dataset.number);
  await twoFrames();
  const before = shown();
  const last = /** @type {HTMLElement} */ (entries().at(-1));
  const lastNumber = Number(last.dataset.number);
  const target = /** @type {MozTabbrowserTab} */ (gBrowser.tabs[lastNumber - 1]);
  const r = last.getBoundingClientRect();
  const l = line().getBoundingClientRect();
  const spot = { x: r.left - l.left + r.width / 2, y: r.top - l.top + r.height / 2 };
  pressAt(spot);
  await waitUntil(() => gBrowser.selectedTab === target, "the press switches to the last in view");
  await twoFrames();
  Assert.deepEqual(shown(), before, "the entries hold still");
  Assert.ok(entries().at(-1)?.hasAttribute("current"), "only the current block moved");
  pressAt(spot, { clickCount: 2 });
  await waitUntil(() => isClosed(target), "the double press closes that tab");
  pointerAway();
  await waitUntil(() => {
    const cur = entries().findIndex((e) => e.hasAttribute("current"));
    return cur > 0 && cur < entries().length - 1;
  }, "after the pointer leaves, the line fits around the current tab");
  closeOthers();
});

// Behaviour 10, decision 13: a press keeps focus, the caret and the mode.
add_task(async function a_press_keeps_focus_and_mode() {
  await setMouse(true);
  const a = await openPage("focus-a");
  const tab = await BrowserTestUtils.openNewForegroundTab(
    gBrowser,
    "data:text/html,<title>focus-field</title><input id=f value=abcdef>",
  );
  await waitUntil(() => entryOf("focus-field"), "listed");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const f = /** @type {HTMLInputElement} */ (content.document.getElementById("f"));
    f.focus();
    f.setSelectionRange(3, 3);
  });
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => mode() === "insert", "insert mode in the field");
  const caret = () =>
    SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const f = /** @type {HTMLInputElement} */ (content.document.getElementById("f"));
      return [content.document.activeElement === f, f.selectionStart, f.selectionEnd];
    });
  pressAt(await spotOf("focus-field"));
  await twoFrames();
  Assert.equal(document.activeElement, tab.linkedBrowser, "the page keeps focus");
  Assert.deepEqual(await caret(), [true, 3, 3], "the field keeps focus and its caret");
  Assert.equal(mode(), "insert", "and the mode");
  // Off the entries: the empty part after the last one.
  const l = line().getBoundingClientRect();
  pressAt({ x: l.width - 4, y: l.height / 2 });
  await twoFrames();
  Assert.deepEqual(await caret(), [true, 3, 3], "a press on the empty part keeps them too");
  Assert.equal(mode(), "insert", "and the mode");

  pressAt(await spotOf("focus-a"));
  await waitUntil(() => gBrowser.selectedTab === a, "a press switches");
  await waitUntil(
    () => document.activeElement === a.linkedBrowser,
    "focus is where alt+N leaves it",
  );
  closeOthers();
});

// Behaviour 9, decision 16: marks, the empty part, other buttons, the wheel and a drag.
add_task(async function marks_gaps_and_other_buttons_do_nothing() {
  await setMouse(true);
  await addLoaded("mark", 30);
  gBrowser.selectedTab = /** @type {MozTabbrowserTab} */ (gBrowser.tabs[15]);
  await waitUntil(
    () => line().querySelector('.vimma-tabline-more[data-side="after"]'),
    "overflows",
  );
  await waitUntil(() => line().querySelector('.vimma-tabline-more[data-side="before"]'), "both");
  const selected = gBrowser.selectedTab;
  const count = gBrowser.tabs.length;
  const unchanged = async (/** @type {string} */ what) => {
    await twoFrames();
    Assert.equal(gBrowser.selectedTab, selected, `${what}: no switch`);
    Assert.equal(gBrowser.tabs.length, count, `${what}: no close`);
  };
  for (const side of ["before", "after"]) {
    const mark = /** @type {HTMLElement} */ (
      line().querySelector(`.vimma-tabline-more[data-side="${side}"]`)
    );
    EventUtils.synthesizeMouseAtCenter(mark, {});
    EventUtils.synthesizeMouseAtCenter(mark, { clickCount: 2 });
    await unchanged(`the ${side} mark`);
  }
  const other = /** @type {HTMLElement} */ (entries().find((e) => !e.hasAttribute("current")));
  let menus = 0;
  const onMenu = () => menus++;
  window.addEventListener("popupshowing", onMenu);
  for (const button of [1, 2]) {
    EventUtils.synthesizeMouseAtCenter(other, { button });
    EventUtils.synthesizeMouseAtCenter(other, { button, clickCount: 2 });
    await unchanged(`button ${button}`);
  }
  EventUtils.synthesizeWheel(other, 2, 2, { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE });
  await unchanged("the wheel");
  window.removeEventListener("popupshowing", onMenu);
  Assert.equal(menus, 0, "no menu opened");
  closeOthers();
});

// Behaviour 11, decision 15: while a surface holds the keyboard a press does nothing.
add_task(async function a_press_under_an_open_surface_does_nothing() {
  await setMouse(true);
  const a = await openPage("surf-a");
  const b = await openPage("surf-b");
  const state = /** @type {HostState} */ (VimmaHost._state(window));
  /** @type {{ name: string, keys: () => void, mode: ReturnType<typeof mode> }[]} */
  const surfaces = [
    {
      name: "the help overlay",
      keys: () => {
        EventUtils.synthesizeKey("b", { ctrlKey: true });
        EventUtils.synthesizeKey("?", { shiftKey: true });
      },
      mode: "help",
    },
    {
      name: "tab search",
      keys: () => {
        EventUtils.synthesizeKey("b", { ctrlKey: true });
        EventUtils.synthesizeKey("g");
      },
      mode: "help",
    },
    {
      name: "the command line",
      keys: () => EventUtils.synthesizeKey(":", { shiftKey: true }),
      mode: "command",
    },
    {
      name: "the side panel",
      keys: () => {
        EventUtils.synthesizeKey("b", { ctrlKey: true });
        EventUtils.synthesizeKey("b");
      },
      mode: "panel",
    },
    {
      name: "gb's labels",
      keys: () => {
        EventUtils.synthesizeKey("g");
        EventUtils.synthesizeKey("b");
      },
      mode: "hint",
    },
  ];
  for (const s of surfaces) {
    await focusPage();
    s.keys();
    await waitUntil(() => mode() === s.mode, `${s.name} is open`);
    const spot = await spotOf("surf-a");
    pressAt(spot);
    await twoFrames();
    pressAt(spot, { clickCount: 2 });
    await twoFrames();
    Assert.equal(gBrowser.selectedTab, b, `under ${s.name}: no switch`);
    Assert.ok(!isClosed(a) && !isClosed(b), `under ${s.name}: no close`);
    Assert.equal(mode(), s.mode, `${s.name} stays open`);
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => mode() !== s.mode, `${s.name} closes on Esc`);
  }
  Assert.ok(!state.tabLabels, "no labels left");
  closeOthers();
});

// Behaviour 12, decision 12: a close by double press follows [tabs] close_last.
add_task(async function the_last_tab_follows_close_last() {
  await setMouse(true);
  closeOthers();
  CloseLastTab.configure("keep");
  const only = /** @type {MozTabbrowserTab} */ (gBrowser.tabs[0]);
  BrowserTestUtils.startLoadingURIString(only.linkedBrowser, `${PAGE}?last`);
  await BrowserTestUtils.browserLoaded(only.linkedBrowser);
  await SpecialPowers.spawn(only.linkedBrowser, [], () => {
    content.document.title = "last";
  });
  await waitUntil(() => entryOf("last"), "the one tab is listed");
  await doublePress("last");
  await waitUntil(() => shownNoticeText() === "last tab: not closed", "close_last keep says so");
  Assert.ok(!isClosed(only), "the last tab stays");
  CloseLastTab.configure("picker");
});

// Behaviour 12: the pane that takes over in a split, as by key.
add_task(async function a_pane_tab_closes_as_by_key() {
  await setMouse(true);
  const a = await openPage("pane-left");
  const b = await openPage("pane-right");
  await openPage("pane-alone");
  const view = /** @type {PaneView} */ (PaneViews.get(window));
  Assert.ok(
    view.showTabs(/** @type {PaneTab[]} */ ([a, b]), /** @type {PaneTab} */ (a)).ok,
    "a and b shown together",
  );
  await waitUntil(() => gBrowser.selectedTab === a, "the split shows");
  await doublePress("pane-right");
  await waitUntil(() => isClosed(b), "the pane's tab closes");
  await waitUntil(() => gBrowser.selectedTab === a, "the other pane takes over, not pane-alone");
  closeOthers();
});

// Behaviour 12: the page's "leave this page?" question; refused, the tab stays.
add_task(async function a_beforeunload_question_keeps_the_tab_when_refused() {
  await setMouse(true);
  await SpecialPowers.pushPrefEnv({
    set: [["dom.require_user_interaction_for_beforeunload", false]],
  });
  await openPage("bu-other");
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, LEAVE);
  await waitUntil(() => entryOf("vimma leave p…"), "listed");
  const spot = await spotOf("vimma leave p…");
  pressAt(spot);
  await twoFrames();
  const shown = TestUtils.topicObserved("common-dialog-loaded").then(([w]) => w);
  // Firefox asks in a nested event loop: the second press runs on its own turn.
  setTimeout(() => pressAt(spot, { clickCount: 2 }), 0);
  const w = /** @type {Window} */ (await shown);
  // While the question is up, another double press does nothing: a second close of the tab
  // would skip the question (Tabbrowser #tabsPendingPermitUnload).
  pressAt(spot);
  pressAt(spot, { clickCount: 2 });
  await twoFrames();
  Assert.ok(!w.closed && !isClosed(tab), "a double press under the question closes nothing");
  // Esc runs the dialog's cancel button: "Stay on page" (docs/specs/firefox-dialogs.md).
  EventUtils.synthesizeKey("KEY_Escape", {}, w);
  await waitUntil(() => w.closed || !w.document?.documentElement, "the question is answered");
  await twoFrames();
  Assert.ok(!isClosed(tab), "stay keeps the tab");

  // The same question from a close by key: a double press on the line waits for it too.
  const again = TestUtils.topicObserved("common-dialog-loaded").then(([w]) => w);
  setTimeout(() => gBrowser.removeTab(tab), 0);
  const w2 = /** @type {Window} */ (await again);
  pressAt(spot);
  pressAt(spot, { clickCount: 2 });
  await twoFrames();
  Assert.ok(!w2.closed && !isClosed(tab), "the line waits for the question");
  EventUtils.synthesizeKey("KEY_Escape", {}, w2);
  await waitUntil(() => w2.closed || !w2.document?.documentElement, "answered again");
  await twoFrames();
  Assert.ok(!isClosed(tab), "the tab stays");
  await SpecialPowers.popPrefEnv();
  closeOthers();
});

// Behaviour 12, decision 12: a tab pinned since the line was drawn stays, with the panel's notice.
add_task(async function a_pinned_tab_stays_with_the_notice() {
  await setMouse(true);
  await openPage("pin-a");
  const b = await openPage("pin-b");
  await openPage("pin-c");
  const spot = await spotOf("pin-b");
  pressAt(spot);
  await waitUntil(() => gBrowser.selectedTab === b, "the first press switches");
  await twoFrames();
  ww().unpinsPinnedTabs = false;
  try {
    // Pinned between the two presses, before the line redraws.
    gBrowser.pinTab(b);
    pressAt(spot, { clickCount: 2 });
    await waitUntil(
      () => shownNoticeText() === "pinned tab: unpin it to close it",
      "the notice says why",
    );
    Assert.ok(!isClosed(b), "the pinned tab stays");
  } finally {
    gBrowser.unpinTab(b);
    ww().unpinsPinnedTabs = true;
    closeOthers();
  }
});

// Behaviour 14: under "auto", a close that leaves one tab hides the line.
add_task(async function auto_hides_the_line_after_the_close() {
  await setMouse(true);
  await SpecialPowers.pushPrefEnv({ set: [[PREF, "auto"]] });
  closeOthers();
  const b = await openPage("auto-b");
  await waitUntil(drawn, "two tabs: drawn");
  await doublePress("auto-b");
  await waitUntil(() => isClosed(b), "closed");
  await waitUntil(() => !drawn(), "one tab: hidden");
  await SpecialPowers.popPrefEnv();
});

// Behaviour 15: a private window and the agent workspace act on their own tabs.
add_task(async function private_and_agent_workspaces_act_on_their_own_tabs() {
  await setMouse(true);
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const p1 = await openPage("priv-1", priv);
  await openPage("priv-2", priv);
  await waitUntil(() => drawn(priv), "drawn in the private window");
  pressAt(await spotOf("priv-1", priv), {}, priv);
  await waitUntil(() => priv.gBrowser.selectedTab === p1, "a press switches there");
  await doublePress("priv-1", priv);
  await waitUntil(() => isClosed(p1), "and a double press closes there");
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);

  await ww().ready;
  const agent = WorkspaceStore.agent;
  const home = ww().model.active;
  ww().switchTo({ id: /** @type {{ id: string }} */ (agent).id });
  await waitUntil(() => ww().model.active === agent?.id, "in the agent workspace");
  const g1 = await openPage("agent-1");
  await openPage("agent-2");
  await waitUntil(() => entryOf("agent-1"), "its tabs are listed");
  pressAt(await spotOf("agent-1"));
  await waitUntil(() => gBrowser.selectedTab === g1, "a press switches to the agent's tab");
  await doublePress("agent-1");
  await waitUntil(() => isClosed(g1), "a double press closes it");
  ww().switchTo({ id: home });
  await waitUntil(() => ww().model.active === home, "back");
  for (const t of gBrowser.tabs.filter((x) => x.userContextId === agent?.userContextId)) {
    BrowserTestUtils.removeTab(t);
  }
  closeOthers();
});

// Decisions 13 and 14: outside the window's drag region, and a press never focuses the line.
// Both properties are chrome-only, which getComputedStyle does not report (nsComputedDOMStyle
// lists only properties enabled for all content), so the rules that match are read instead.
// -moz-window-dragging is not inherited: only a rule on the element itself can make it a drag
// area, and Firefox's are those for a XUL toolbar and .browser-titlebar.
add_task(async function the_line_is_outside_the_drag_region() {
  await setMouse(true);
  await openPage("drag");
  await waitUntil(() => entryOf("drag"), "listed");
  /** @param {Element} el */
  const declared = (el) =>
    InspectorUtils.getMatchingCSSRules(el).flatMap((r) =>
      r instanceof CSSStyleRule ? [r.style] : [],
    );
  for (const [what, el] of [
    ["the line", line()],
    ["an entry", /** @type {Element} */ (entryOf("drag"))],
  ]) {
    const styles = declared(/** @type {Element} */ (el));
    Assert.ok(
      !styles.some((s) => [...s].includes("-moz-window-dragging")),
      `${what}: no rule makes it a drag area`,
    );
    Assert.equal(
      /** @type {Element} */ (el).closest("toolbar, .browser-titlebar"),
      null,
      `${what}: not in a toolbar or the title bar`,
    );
  }
  Assert.ok(
    declared(line()).some((s) => /(^|;\s*)-moz-user-focus: ignore;/.test(s.cssText)),
    "the line's own rule sets -moz-user-focus: ignore",
  );
  closeOthers();
});

// Decision 20: a page's own mousedown events never reach the line.
add_task(async function a_press_a_page_dispatches_changes_nothing() {
  await setMouse(true);
  const presses = Services.els.getListenerInfoFor(line()).filter((l) => l.type === "mousedown");
  Assert.equal(presses.length, 1, "one press listener on the line");
  Assert.ok(!presses[0]?.allowsUntrusted, "it takes no untrusted event");
  await openPage("page-a");
  const b = await openPage("page-b");
  const spot = await spotOf("page-a");
  const l = line().getBoundingClientRect();
  await SpecialPowers.spawn(
    b.linkedBrowser,
    [l.left + spot.x, l.top + spot.y],
    (/** @type {number} */ x, /** @type {number} */ y) => {
      for (const detail of [1, 2]) {
        content.document.dispatchEvent(
          new content.MouseEvent("mousedown", { bubbles: true, detail, clientX: x, clientY: y }),
        );
      }
    },
  );
  await twoFrames();
  Assert.equal(gBrowser.selectedTab, b, "no switch");
  Assert.equal(gBrowser.tabs.length, 3, "no close");
  closeOthers();
});

// Behaviour 3, decision 3: a saved change applies in every window without a restart.
add_task(async function a_saved_change_applies_without_a_restart() {
  await setMouse(null);
  const other = await BrowserTestUtils.openNewBrowserWindow();
  await openPage("two", other);
  await waitUntil(() => drawn(other), "drawn in the second window");
  Assert.ok(!listens("mousedown", other) && !listens("mousedown"), "off in both");
  await setMouse(true);
  await waitUntil(() => listens("mousedown", other) && listens("mousedown"), "on in both");
  await setMouse(null);
  await waitUntil(
    () => !listens("mousedown", other) && !listens("mousedown"),
    "removed: off again",
  );
  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);
});
