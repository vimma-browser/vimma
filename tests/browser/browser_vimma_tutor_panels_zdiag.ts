/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// DIAGNOSTIC copy for a draft run only (never merged).
// Spec: docs/specs/tutor.md, Delivery 5: lesson 7, sent as a user would, ticks its steps and
// finishes the lesson from the panes the window shows. Its last step answers open question 1,
// how the practice panes and their tabs close, with no other tab, a tab to the left and a tab to
// the right of the tutorial (decision 25): the lesson ends with one pane and no practice tab, and
// `ctrl+b x` is never pressed while one pane is left.

"use strict";

/* global waitUntil, waitForMode, focusContent -- from head.js */
/* global DONE, isPage, ticked, lessonInView, tidy, openTutor -- from
   head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs");
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

/** The prefix, then `key`. */
function prefixed(key: string, mods: object = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}


/** Diagnostic: the window's pane, focus and key state as one line. */
function snap(tab: MozTabbrowserTab, what: string) {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const view = PaneViews.get(window);
  const p = view?.panes;
  const ae = document.activeElement as Element | null;
  const fe = Services.focus.focusedElement as Element | null;
  const st = VimmaHost._state(window);
  const notice = document.getElementById("vimma-notice")?.textContent ?? "";
  const rects = gBrowser.tabs.map((t) => {
    const r = t.linkedBrowser.getBoundingClientRect();
    return `${gBrowser.tabs.indexOf(t)}${t === tab ? "T" : ""}${t.selected ? "*" : ""}@${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}x${Math.round(r.height)}`;
  });
  info(
    `DIAG ${what}: sel=${gBrowser.tabs.indexOf(gBrowser.selectedTab)} tut=${gBrowser.tabs.indexOf(tab)}` +
      ` panes=${JSON.stringify(p ? { root: p.root, focus: p.focus, mru: p.mru, zoom: p.zoom, hidden: p.hidden } : null)}` +
      ` hiddenView=${view?.hidden} ae=${ae?.localName}#${ae?.id} fe=${fe?.localName}#${fe?.id}` +
      ` activeWin=${Services.focus.activeWindow === window} focusedWin=${Services.focus.focusedWindow?.location?.href}` +
      ` urlbarFocused=${gURLBar.focused} viewOpen=${gURLBar.view.isOpen} mode=${st ? VimmaHost._mode(st) : "?"}` +
      ` notice="${notice}" win=${window.outerWidth}x${window.outerHeight}@${window.screenX},${window.screenY}` +
      ` inner=${window.innerWidth}x${window.innerHeight} sizemode=${document.documentElement.getAttribute("sizemode")}` +
      ` windows=${[...Services.wm.getEnumerator("navigator:browser")].length} rects=${rects.join(" ")}`,
  );
}

const finished = (n: number) => Services.prefs.getStringPref(DONE, "").split(",").includes(`${n}`);

/** How many panes the window shows: 1 without a split. */
function paneCount() {
  const panes = PaneViews.get(window)?.panes;
  return panes && !panes.hidden ? leaves(panes).length : 1;
}

/** The text of the page's line for lesson 7 named `id`, or "" while it is hidden. */
function line(doc: Document, id: string) {
  const el = doc.getElementById(id);
  return el && !el.hidden ? (el.textContent ?? "") : "";
}

/** Back to one tab that is not the tutorial, with no split. */
async function fresh() {
  const blank = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  for (const t of [...gBrowser.tabs]) if (t !== blank) BrowserTestUtils.removeTab(t);
  await waitUntil(() => paneCount() === 1, "no split is left");
  tidy();
}

type Order = "alone" | "left" | "right";

/**
 * Lesson 7 by keys from a tutorial with no other tab, a tab to its left or a tab to its right.
 * @returns how each close went: "pane" when `ctrl+b shift+x` took its pane away, "stray" when a
 *   pane then showed one of the reader's tabs and `ctrl+b x` closed that pane
 */
async function lessonSeven(order: Order) {
  const { tab, doc } = await openTutor("tutor 7");
  // openTutor leaves the tutorial last, after a blank tab and a page.
  for (const t of [...gBrowser.tabs]) {
    if (t !== tab && (order === "alone" || t !== gBrowser.tabs.at(-2))) {
      BrowserTestUtils.removeTab(t);
    }
  }
  if (order === "right") gBrowser.moveTabBefore(tab, gBrowser.tabs[0] as MozTabbrowserTab);
  await waitUntil(() => gBrowser.tabs.length === (order === "alone" ? 1 : 2), "the tabs set up");
  Assert.equal(gBrowser.tabs.indexOf(tab), order === "right" ? 0 : gBrowser.tabs.length - 1);
  await waitUntil(() => gBrowser.selectedTab === tab, "the tutorial is selected");
  await focusContent(tab.linkedBrowser);
  await waitForMode(tab.linkedBrowser, "normal");
  await waitUntil(() => lessonInView(doc) === "7", "behaviour 1: :tutor 7 opens lesson 7");
  const own = [...gBrowser.tabs];
  const seven = () => ticked(doc).filter((t) => t.startsWith("7."));
  Assert.equal(line(doc, "tutor-pane-back"), "", "no pane yet: no focus key is named");

  // ctrl+b enter: a pane beside the tutorial, on the start page and with the focus.
  prefixed("KEY_Enter");
  await waitUntil(() => paneCount() === 2, "ctrl+b enter opened a pane");
  const first = gBrowser.selectedTab;
  Assert.ok(!own.includes(first), "the new pane shows a new tab");
  await waitUntil(() => gURLBar.focused, "the new pane's address bar has the focus");
  // The window is wider than tall, so dwindle splits it side by side: the tutorial on the left.
  const left = tab.linkedBrowser.getBoundingClientRect().x;
  Assert.less(left, first.linkedBrowser.getBoundingClientRect().x, "the new pane went right");
  await waitUntil(
    () => line(doc, "tutor-pane-back").includes("ctrl+b h"),
    "behaviour 24: the page names the focus key that leads back",
  );
  Assert.ok(line(doc, "tutor-pane-back").includes("ctrl+b l"), "and its opposite, to the new pane");

  Assert.equal(line(doc, "tutor-pane-stray"), "", "the new pane's tab is no tab of the reader's");
  prefixed("h");
  await waitUntil(() => gBrowser.selectedTab === tab, "ctrl+b h: back to the tutorial");
  prefixed("l");
  await waitUntil(() => gBrowser.selectedTab === first, "ctrl+b l: the new pane again");
  prefixed("v");
  await waitUntil(() => paneCount() === 3, "ctrl+b v: a third pane");
  await waitUntil(() => seven().includes("7.three"), "three panes: ticked");
  Assert.equal(line(doc, "tutor-pane-stray"), "", "nor are the third pane's");
  const practice = gBrowser.tabs.filter((t) => !own.includes(t));
  Assert.equal(practice.length, 2, "two practice tabs");

  snap(tab, "after v");
  for (let i = 0; i < 3 && gBrowser.selectedTab !== tab; i++) {
    prefixed("h");
    snap(tab, `h ${i} sync`);
    await TestUtils.waitForTick();
    snap(tab, `h ${i} tick`);
  }
  try {
    await TestUtils.waitForCondition(() => gBrowser.selectedTab === tab, "diag wait", 100, 30);
  } catch {
    snap(tab, "after 3s");
    for (let i = 0; i < 4 && gBrowser.selectedTab !== tab; i++) {
      prefixed("h");
      await new Promise((r) => setTimeout(r, 500));
      snap(tab, `slow h ${i}`);
    }
  }
  await waitUntil(() => gBrowser.selectedTab === tab, "back in the tutorial's pane");
  prefixed("z");
  await waitUntil(() => seven().includes("7.zoom"), "ctrl+b z zoomed it: ticked");
  prefixed("z");
  await waitUntil(() => seven().includes("7.unzoom"), "ctrl+b z again: ticked");
  prefixed(" ");
  await waitUntil(() => seven().includes("7.layout"), "ctrl+b space: ticked");
  Assert.equal(paneCount(), 3, "the layout keeps the panes");

  // Open question 1: each practice pane is closed from where it is, and the tutorial stays.
  const closes = await closePractice(tab, doc, practice);
  Assert.deepEqual([...gBrowser.tabs], own, "behaviour 12: no practice tab is left behind");
  // The panes' tabs open beside the tutorial, which stays in view: none is lesson 6's tab.
  Assert.deepEqual(
    ticked(doc).filter((t) => t.startsWith("6.")),
    [],
    "lesson 7's panes tick nothing of lesson 6",
  );
  Assert.ok(!finished(6), "nor finish it");
  return closes;
}

/**
 * The lesson's last step as the page asks for it (decision 25): in each pane but the
 * tutorial's, `ctrl+b shift+x` on a practice tab, and `ctrl+b x` on a pane the page names as
 * showing the reader's own tab. `ctrl+b x` is never pressed with one pane left.
 * @returns how each close went: "pane" when `ctrl+b shift+x` took its pane with its tab,
 *   "stayed" when the pane stayed, "kept" when `ctrl+b x` closed a pane and kept its tab
 */
async function closePractice(tab: MozTabbrowserTab, doc: Document, practice: MozTabbrowserTab[]) {
  const seven = () => ticked(doc).filter((t) => t.startsWith("7."));
  const closes: string[] = [];
  for (let i = 0; i < 6 && paneCount() > 1; i++) {
    // To a pane that is not the tutorial's, by whichever focus key leads to one.
    for (const key of ["l", "j", "h", "k"]) {
      if (gBrowser.selectedTab !== tab) break;
      prefixed(key);
      await TestUtils.waitForTick();
    }
    const to = gBrowser.selectedTab;
    Assert.notEqual(to, tab, "in another pane than the tutorial's");
    const count = paneCount();
    if (practice.includes(to)) {
      prefixed("X", { shiftKey: true });
      await waitUntil(() => !to.isConnected, "ctrl+b shift+x closed the practice tab");
      await TestUtils.waitForTick();
      closes.push(paneCount() < count ? "pane" : "stayed");
    } else {
      await waitUntil(
        () => line(doc, "tutor-pane-stray").includes("ctrl+b x"),
        "open question 1: a pane showing the reader's tab is named, with the key that closes it",
      );
      Assert.greater(count, 1, "ctrl+b x is never asked for with one pane");
      prefixed("x");
      await waitUntil(() => paneCount() < count, "ctrl+b x closed the pane");
      Assert.ok(to.isConnected, "and kept its tab");
      closes.push("kept");
    }
  }
  Assert.equal(paneCount(), 1, "one pane is left");
  Assert.ok(tab.isConnected && isPage(tab), "the tutorial stayed open");
  Assert.ok(
    practice.every((t) => !t.isConnected),
    "no practice tab is left behind",
  );
  await waitUntil(() => seven().includes("7.close"), "the practice panes closed: ticked");
  await waitUntil(() => finished(7), "lesson 7 is finished");
  Assert.equal(line(doc, "tutor-pane-stray"), "", "the line is gone with the pane");
  return closes;
}

add_task(async function diag_alone() {
  snap(gBrowser.selectedTab, "start");
  try {
    const closes = await lessonSeven("alone");
    info(`closes: ${closes.join(", ")}`);
  } finally {
    await fresh();
  }
});
