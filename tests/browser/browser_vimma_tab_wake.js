/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2357 (docs/specs/tab-sleep.md, "Since changed"): `:wake`, `:wake N` and `:wake all`
// load sleeping tabs in the background, each as selecting it would (its history, scroll
// position and form text), without selecting it; `:wake all` asks above 20 tabs and leaves the
// agent workspace and private windows alone.

"use strict";

/* global add_setup, requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
// Twenty-odd tabs restored a few at a time, a second window and a private one.
requestLongerTimeout(3);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { TabSleep } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/TabSleep.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const HOUR = 60 * 60_000;
const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const LONG = `${ROOT}file_vimma_insert_scroll.html`;
const PAGE = "https://example.com/";
const OTHER_WS = "wakeother";

/** @typedef {MozTabbrowserTab} Tab */

/** @param {() => unknown} cond @param {string} msg */
function until(cond, msg) {
  return TestUtils.waitForCondition(cond, msg, 50, 400);
}

/** @param {Tab} t */
const asleep = (t) => !t.linkedPanel || t.hasAttribute("pending");

/** Loaded again: a browser, nothing left to restore, done loading. @param {Tab} t */
const awake = (t) => !asleep(t) && !t.hasAttribute("busy");

/** The notice's text, "" without one. @param {BrowserWindow} [win] */
const notice = (win = window) => win.document.getElementById("vimma-notice")?.textContent ?? "";

/** The y/N question on the prompt line, "" when none is open. */
const question = () => {
  const box = document.getElementById("vimma-rename");
  if (!box || box.hidden) return "";
  return (box.querySelector(".vimma-cmdline-prompt")?.textContent ?? "").trim();
};

/** @param {BrowserWindow} [win] */
const ww = (win = window) => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(win));

/** @type {Tab[]} */
const opened = [];

/**
 * A background tab on `url`, loaded.
 * @param {string} url
 * @param {{ win?: BrowserWindow, userContextId?: number }} [options]
 */
async function background(url, { win = window, userContextId } = {}) {
  const t = /** @type {Tab} */ (
    BrowserTestUtils.addTab(win.gBrowser, url, userContextId ? { userContextId } : {})
  );
  opened.push(t);
  await BrowserTestUtils.browserLoaded(t.linkedBrowser, false, url);
  await until(() => !t.hasAttribute("busy"), "the tab is done loading");
  return t;
}

/** The long page at 1200 with text typed into its field; `?back` came before it. */
async function longPage() {
  const t = await background(`${PAGE}?back`);
  BrowserTestUtils.startLoadingURIString(t.linkedBrowser, LONG);
  await BrowserTestUtils.browserLoaded(t.linkedBrowser, false, LONG);
  await SpecialPowers.spawn(t.linkedBrowser, [], () => {
    const field = /** @type {HTMLInputElement} */ (content.document.getElementById("text"));
    field.value = "kept";
    field.dispatchEvent(new content.Event("input", { bubbles: true }));
    content.scrollTo(0, 1200);
  });
  return t;
}

/** @param {Tab} t */
async function readLong(t) {
  return SpecialPowers.spawn(t.linkedBrowser, [], () => ({
    y: content.scrollY,
    text: /** @type {HTMLInputElement | null} */ (content.document.getElementById("text"))?.value,
    back: content.history.length,
  }));
}

/**
 * Puts `tabs` to sleep as `:sleep N` does, each of `win`.
 * @param {Tab[]} tabs @param {BrowserWindow} [win]
 */
async function sleep(tabs, win = window) {
  await TabSleep.sleepTabs(
    tabs.map((tab) => ({ win, tab })),
    "named",
  );
  for (const t of tabs) Assert.ok(asleep(t), "the tab is asleep");
}

/** The second workspace's container, made once. */
async function otherWorkspace() {
  if (!WorkspaceStore.definitions.workspaces.some((w) => w.name === OTHER_WS)) {
    WorkspaceStore.newWorkspace(OTHER_WS);
  }
  await until(() => ww().model?.workspaces.some((w) => w.name === OTHER_WS), "a second workspace");
  const def = WorkspaceStore.definitions.workspaces.find((w) => w.name === OTHER_WS);
  return /** @type {{ userContextId: number }} */ (def).userContextId;
}

/** Types `:line` Enter in `win`. @param {string} line @param {BrowserWindow} [win] */
async function type(line, win = window) {
  await SimpleTest.promiseFocus(win);
  EventUtils.synthesizeKey(":", { shiftKey: true }, win);
  await until(() => VimmaHost.status(win).mode === "command", "the : line is open");
  EventUtils.sendString(line, win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
}

/**
 * `:line` Enter, then the notice it leaves, which must be `says`.
 * @param {string} line @param {string} says @param {BrowserWindow} [win]
 */
async function run(line, says, win = window) {
  await type(line, win);
  await until(() => notice(win) === says, `:${line} says "${says}"`).catch(() => {});
  Assert.equal(notice(win), says, `:${line} says what it did`);
}

/** @param {Tab} t */
const windowOf = (t) => /** @type {BrowserWindow | null} */ (t.ownerDocument?.defaultView ?? null);

/** The number `{N}gt` gives `t` in this window. @param {Tab} t */
const numberOf = (t) => gBrowser.visibleTabs.indexOf(t) + 1;

function closeOpened() {
  for (const t of opened.splice(0)) {
    const win = windowOf(t);
    if (win && !win.closed && !t.closing && t.parentNode) win.gBrowser.removeTab(t);
  }
}

add_setup(async function () {
  await ww().ready;
  registerCleanupFunction(async () => {
    closeOpened();
    const other = WorkspaceStore.definitions.workspaces.find((w) => w.name === OTHER_WS);
    if (other) await WorkspaceStore.deleteWorkspace(other.id, { confirmed: true });
  });
});

add_task(async function wake_loads_the_workspaces_tabs_as_selecting_them_would_without_moving() {
  const shown = await background(`${PAGE}?shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  const long = await longPage();
  const plain = await background(`${PAGE}?plain`);
  const elsewhere = await background(`${PAGE}?elsewhere`, {
    userContextId: await otherWorkspace(),
  });
  await until(() => elsewhere.hidden, "the other workspace's tab is hidden");
  await sleep([long, plain, elsewhere]);
  // Given its browser but not loaded, as a split's lazy pane is (split/PaneView.mts).
  gBrowser.insertBrowser(plain);
  Assert.ok(plain.linkedPanel && plain.hasAttribute("pending"), "a browser still to restore");

  await run("wake", "2 tabs waking");
  await until(() => awake(long) && awake(plain), "both of the workspace's sleeping tabs load");
  Assert.equal(gBrowser.selectedTab, shown, "the selection did not move");
  Assert.ok(asleep(elsewhere), "another workspace's tab stays asleep");
  await until(
    async () => (await readLong(long)).y === 1200,
    "the long page is back at its scroll position",
  ).catch(() => {});
  Assert.deepEqual(
    await readLong(long),
    { y: 1200, text: "kept", back: 2 },
    "restored from its session: scroll position, form text and history",
  );
  Assert.equal(plain.linkedBrowser.currentURI.spec, `${PAGE}?plain`, "on its own page");

  await run("wake", "no tabs asleep");
  closeOpened();
});

add_task(async function wake_n_wakes_that_tab_and_says_when_it_is_awake() {
  const shown = await background(`${PAGE}?n-shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  const named = await background(`${PAGE}?n-named`);
  const other = await background(`${PAGE}?n-other`);
  await sleep([named, other]);
  const n = numberOf(named);
  await run(`wake ${n}`, `Tab ${n} waking`);
  await until(() => awake(named), "the tab named by its number loads");
  Assert.ok(asleep(other), "the others stay asleep");
  Assert.equal(gBrowser.selectedTab, shown, "the selection did not move");
  await run(`wake ${n}`, `Tab ${n} is awake`);
  const count = gBrowser.visibleTabs.length;
  await run("wake 99", `no tab 99 (this workspace has ${count})`);
  closeOpened();
});

// Waking counts as seen now: the tab sleeps again after sleep_after, not at the next check.
add_task(async function a_woken_tab_counts_as_seen_now() {
  const shown = await background(`${PAGE}?seen-shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  const t = await background(`${PAGE}?seen`);
  t.updateLastAccessed(Date.now() - 3 * HOUR);
  await sleep([t]);
  await run(`wake ${numberOf(t)}`, `Tab ${numberOf(t)} waking`);
  await until(() => awake(t), "it loads");
  Assert.ok(!(await TabSleep._check(Date.now())).includes(t), "the next check leaves it");
  Assert.ok((await TabSleep._check(Date.now() + 3 * HOUR)).includes(t), "past sleep_after: asleep");
  closeOpened();
});

add_task(async function wake_all_reaches_every_workspace_and_window_but_the_agents_and_private() {
  const shown = await background(`${PAGE}?all-shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  const here = await background(`${PAGE}?all-here`);
  const elsewhere = await background(`${PAGE}?all-elsewhere`, {
    userContextId: await otherWorkspace(),
  });
  const agentTab = await background(`${PAGE}?all-agent`, {
    userContextId: /** @type {ContainedWorkspace} */ (WorkspaceStore.agent).userContextId,
  });
  await until(() => agentTab.hidden, "the agent workspace's tab is hidden");
  await sleep([here, elsewhere, agentTab]);
  const second = await BrowserTestUtils.openNewBrowserWindow();
  await ww(second).ready;
  const there = await background(`${PAGE}?all-there`, { win: second });
  await sleep([there], second);
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const privTab = await background(`${PAGE}?all-private`, { win: priv });
  Assert.ok(priv.gBrowser.discardBrowser(privTab, true), "a private tab unloaded");

  await run("wake all", "3 tabs waking");
  Assert.equal(question(), "", "20 or fewer: no question");
  await until(() => [here, elsewhere, there].every(awake), "every workspace's tabs load");
  Assert.ok(asleep(agentTab), "the agent workspace's tab stays asleep");
  Assert.ok(asleep(privTab), "a private window's tab stays asleep");
  Assert.equal(gBrowser.selectedTab, shown, "the selection did not move");

  await BrowserTestUtils.closeWindow(priv);
  await BrowserTestUtils.closeWindow(second);
  closeOpened();
});

add_task(async function wake_all_asks_before_loading_more_than_20_tabs() {
  const shown = await background(`${PAGE}?ask-shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  /** @type {Tab[]} */
  const tabs = [];
  for (let i = 0; i < 21; i++) tabs.push(await background(`${PAGE}?ask-${i}`));
  await sleep(tabs);

  await type("wake all");
  await until(() => question() === "Load 21 tabs? y/N", "it asks first").catch(() => {});
  Assert.equal(question(), "Load 21 tabs? y/N", ":wake all asks above 20 tabs");
  EventUtils.synthesizeKey("n");
  await until(() => question() === "", "no answers it");
  Assert.ok(tabs.every(asleep), "a no loads nothing");

  // How many of them load at once: given a browser, and not yet restored.
  let loading = 0;
  let most = 0;
  const onInsert = (/** @type {Event} */ e) => {
    if (tabs.includes(/** @type {Tab} */ (e.target))) most = Math.max(most, ++loading);
  };
  const onRestored = (/** @type {Event} */ e) => {
    if (tabs.includes(/** @type {Tab} */ (e.target))) loading--;
  };
  gBrowser.tabContainer.addEventListener("TabBrowserInserted", onInsert);
  gBrowser.tabContainer.addEventListener("SSTabRestored", onRestored);
  await type("wake all");
  await until(() => question() === "Load 21 tabs? y/N", "it asks again");
  EventUtils.synthesizeKey("y");
  await until(() => notice() === "21 tabs waking", "a yes says how many wake");
  await until(() => tabs.every(awake), "every tab loads, a few at a time");
  gBrowser.tabContainer.removeEventListener("TabBrowserInserted", onInsert);
  gBrowser.tabContainer.removeEventListener("SSTabRestored", onRestored);
  Assert.equal(most, 3, "three at a time, as Firefox restores tabs");
  Assert.equal(gBrowser.selectedTab, shown, "the selection did not move");

  // A workspace's own tabs load without a question, however many.
  await sleep(tabs);
  await run("wake", "21 tabs waking");
  Assert.equal(question(), "", "no question for this workspace's tabs");
  await until(() => tabs.every(awake), "every tab loads");
  closeOpened();
});

// Typed in the agent workspace, `:wake` wakes its tabs: the user is there.
add_task(async function wake_typed_in_the_agent_workspace_wakes_its_tabs() {
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const first = await background(`${PAGE}?in-agent-1`, { userContextId: agent.userContextId });
  const second = await background(`${PAGE}?in-agent-2`, { userContextId: agent.userContextId });
  await until(() => first.hidden && second.hidden, "the agent workspace's tabs are hidden");
  await sleep([first, second]);
  const home = ww().model?.active;
  ww().switchTo({ id: agent.id });
  try {
    await until(() => !first.hidden, "the agent workspace is shown");
    // The switch selects, and so loads, one of them.
    const agentTab = gBrowser.selectedTab === first ? second : first;
    Assert.ok(asleep(agentTab), "the other is still asleep");
    await run("wake", "1 tab waking");
    await until(() => awake(agentTab), "the agent workspace's tab loads");
  } finally {
    if (home) ww().switchTo({ id: home });
    // The agent workspace opened its own first tab too.
    for (const t of gBrowser.tabs.filter((x) => WorkspaceStore.isAgentContainer(x.userContextId))) {
      BrowserTestUtils.removeTab(t);
    }
  }
  opened.splice(0);
});

add_task(async function a_tab_closed_while_queued_or_named_twice_does_not_hold_the_queue() {
  const shown = await background(`${PAGE}?q-shown`);
  await BrowserTestUtils.switchTab(gBrowser, shown);
  /** @type {Tab[]} */
  const tabs = [];
  for (let i = 0; i < 6; i++) tabs.push(await background(`${PAGE}?q-${i}`));
  await sleep(tabs);
  await run("wake", "6 tabs waking");
  // The last waits its turn behind three loading.
  const gone = /** @type {Tab} */ (tabs.pop());
  gBrowser.removeTab(gone);
  await until(() => tabs.every(awake), "the others all load");

  const again = await background(`${PAGE}?q-again`);
  await sleep([again]);
  const n = numberOf(again);
  await run(`wake ${n}`, `Tab ${n} waking`);
  // Typed again before its restore has started: it is not queued a second time.
  await run("wake", "no tabs asleep");
  await until(() => awake(again), "it loads once");
  closeOpened();
});
