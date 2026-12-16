/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/drop.md, delivery 1. `:drop <pattern> [url]` goes to the tab that shows a
// site, in any workspace, or opens it in a new tab in front, routed by `[[routes]]`; a second
// press steps to the next match; agent tabs never match. Other windows and the private
// workspace are in browser_vimma_drop_windows.js, so that each file stays under the harness's
// time limit on two busy CPUs.

"use strict";

/* global waitUntil, shownNoticeText -- from head.js */
/* global DropTest -- from head_vimma_drop.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_drop.js", this);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WorkspaceRouter } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
);
const { resolveRoutes } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/routes.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

const {
  WorkspaceStore,
  def,
  ww,
  activeName,
  noticeTextShownOrHidden,
  clearNotice,
  openAt,
  runIn,
  nextTab,
  countOpens,
  loadedUrl,
} = DropTest;

const BLOCKED = "blocked: javascript: and data: URLs can't be opened from the command line";

/** @param {Record<string, string>[]} rules */
const route = (rules) => WorkspaceRouter.setRoutes(resolveRoutes(rules));

/** @type {ContainedWorkspace} */
let work;
/** @type {ContainedWorkspace} */
let home;

add_task(async function setup() {
  await ww().ready;
  work = /** @type {ContainedWorkspace} */ (
    WorkspaceStore.addWorkspace({ name: "dr-work", color: "blue", icon: "briefcase" })
  );
  home = /** @type {ContainedWorkspace} */ (
    WorkspaceStore.addWorkspace({ name: "dr-home", color: "green", icon: "tree" })
  );
  await waitUntil(
    () => ww().model.workspaces.filter((w) => w.name.startsWith("dr-")).length === 2,
    "both workspaces are in the window",
  );
  registerCleanupFunction(async () => {
    route([]);
    VimmaHost.configure({ keymap: compileKeymap({}, { mac: AppConstants.platform === "macosx" }) });
    ww().switchTo({ id: def("main").id });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
    for (const w of [work, home]) await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
  });
});

/** Shows dr-home with a page of example.org selected in it: where each task types. */
async function inHome() {
  ww().switchTo({ id: home.id });
  const tab = await openAt("https://example.org/?start", { userContextId: home.userContextId });
  gBrowser.selectedTab = tab;
  await waitUntil(() => activeName() === "dr-home", "dr-home is shown");
  clearNotice();
  return tab;
}

/** Every tab but the first closed, the routes gone, back in main. */
function tidy() {
  route([]);
  ww().switchTo({ id: def("main").id });
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
}

add_task(async function drop_selects_the_tab_showing_the_site_without_loading_it_again() {
  const start = await inHome();
  const week = await openAt("https://example.com/calendar/u/0/r/week", {
    userContextId: home.userContextId,
  });
  await SpecialPowers.spawn(week.linkedBrowser, [], () => {
    content.wrappedJSObject.dropMark = "kept";
  });
  const count = gBrowser.tabs.length;
  await runIn("drop example.com/calendar", start);
  await waitUntil(() => gBrowser.selectedTab === week, "the tab showing the site is selected");
  Assert.equal(gBrowser.tabs.length, count, "no tab opens");
  Assert.equal(
    await SpecialPowers.spawn(week.linkedBrowser, [], () => content.wrappedJSObject.dropMark),
    "kept",
    "the page was not loaded again",
  );
  Assert.equal(
    week.linkedBrowser.currentURI.spec,
    "https://example.com/calendar/u/0/r/week",
    "nor taken to the typed address",
  );
  Assert.equal(noticeTextShownOrHidden(), "", "nothing is said");
  tidy();
});

add_task(async function drop_opens_a_new_tab_in_front_when_no_tab_matches() {
  const start = await inHome();
  await openAt("https://example.com/calendarx", { userContextId: home.userContextId });
  const opened = nextTab();
  await runIn("drop example.com/calendar", start);
  const tab = await opened;
  Assert.equal(gBrowser.selectedTab, tab, "the new tab is in front");
  Assert.equal(
    await loadedUrl(tab),
    "http://example.com/calendar",
    "it loads the pattern as a URL",
  );
  Assert.equal(tab.userContextId, home.userContextId, "in the active workspace");
  Assert.equal(activeName(), "dr-home", "which stays shown");
  tidy();
});

add_task(async function drop_switches_workspace_for_a_tab_in_another_workspace() {
  const start = await inHome();
  const there = await openAt("https://example.com/?work", { userContextId: work.userContextId });
  Assert.ok(there.hidden, "sanity: the dr-work tab is not shown");
  await runIn("drop example.com", start);
  await waitUntil(() => gBrowser.selectedTab === there, "the tab in dr-work is selected");
  Assert.equal(activeName(), "dr-work", "and dr-work is the active workspace");
  tidy();
});

add_task(async function drop_prefers_the_active_workspace_then_the_most_recently_used_match() {
  const start = await inHome();
  const now = Date.now();
  const mine = await openAt("https://example.com/?home", { userContextId: home.userContextId });
  const older = await openAt("https://example.com/?w1", { userContextId: work.userContextId });
  const newer = await openAt("https://example.com/?w2", { userContextId: work.userContextId });
  mine.updateLastAccessed(now - 30000);
  older.updateLastAccessed(now - 20000);
  newer.updateLastAccessed(now - 10000);
  await runIn("drop example.com", start);
  await waitUntil(() => gBrowser.selectedTab === mine, "the active workspace's match wins");
  Assert.equal(activeName(), "dr-home", "over a more recent one in another workspace");

  BrowserTestUtils.removeTab(mine);
  gBrowser.selectedTab = start;
  older.updateLastAccessed(now - 20000);
  newer.updateLastAccessed(now - 10000);
  await runIn("drop example.com", start);
  await waitUntil(() => gBrowser.selectedTab === newer, "the most recently used match wins");

  ww().switchTo({ id: home.id });
  gBrowser.selectedTab = start;
  older.updateLastAccessed(Date.now() + 60000);
  await runIn("drop example.com", start);
  await waitUntil(() => gBrowser.selectedTab === older, "now the other one, used later");
  tidy();
});

add_task(async function drop_on_a_matching_tab_goes_to_the_next_match_and_wraps() {
  await inHome();
  const a = await openAt("https://example.com/a", { userContextId: home.userContextId });
  const b = await openAt("https://example.com/b", { userContextId: home.userContextId });
  const c = await openAt("https://example.com/c", { userContextId: work.userContextId });
  await openAt("https://example.org/?between", { userContextId: home.userContextId });
  // Whichever of the two workspaces is listed first, the ring from a is b, c, a.
  await runIn("drop example.com", a);
  await waitUntil(() => gBrowser.selectedTab === b, "from a to b");
  await runIn("drop example.com", b);
  await waitUntil(() => gBrowser.selectedTab === c, "from b to c, in dr-work");
  Assert.equal(activeName(), "dr-work", "the workspace follows");
  await runIn("drop example.com", c);
  await waitUntil(() => gBrowser.selectedTab === a, "and from c back to a");
  Assert.equal(activeName(), "dr-home", "back in dr-home");
  tidy();
});

add_task(async function drop_on_the_only_matching_tab_does_nothing() {
  await inHome();
  const only = await openAt("https://example.com/?only", { userContextId: home.userContextId });
  const opens = countOpens();
  await runIn("drop example.com", only);
  // The command has run once the command line has closed and focus is back in the page.
  await waitUntil(() => document.activeElement === only.linkedBrowser, "the command line closed");
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  opens.stop();
  Assert.equal(gBrowser.selectedTab, only, "the tab stays selected");
  Assert.equal(opens.count, 0, "no tab opens");
  Assert.equal(noticeTextShownOrHidden(), "", "nothing is said");
  tidy();
});

add_task(async function drop_never_goes_to_an_agent_tab() {
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  Assert.ok(agent, "sanity: the agent workspace exists");
  const start = await inHome();
  const robot = await openAt("https://example.com/?agent", { userContextId: agent.userContextId });
  const opened = nextTab();
  await runIn("drop example.com", start);
  const tab = await opened;
  Assert.notEqual(gBrowser.selectedTab, robot, "the agent's tab is not gone to");
  Assert.equal(gBrowser.selectedTab, tab, "a new tab opens instead");
  Assert.equal(tab.userContextId, home.userContextId, "in the active workspace");
  tidy();
});

add_task(async function drop_in_the_agent_workspace_leaves_for_the_users_tab() {
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  await inHome();
  const mine = await openAt("https://example.com/?mine", { userContextId: home.userContextId });
  const robot = await openAt("https://example.com/?agent", { userContextId: agent.userContextId });
  ww().switchTo({ id: agent.id });
  await waitUntil(() => activeName() === agent.name, "the agent workspace is shown");
  await runIn("drop example.com", robot);
  await waitUntil(() => gBrowser.selectedTab === mine, "the user's tab is selected");
  Assert.equal(activeName(), "dr-home", "in its own workspace");

  // A miss there opens a new tab in the agent workspace, as :tabnew would (decision 22).
  ww().switchTo({ id: agent.id });
  await waitUntil(() => gBrowser.selectedTab === robot, "back on the agent's tab");
  const opened = nextTab();
  await runIn("drop example.net", robot);
  const tab = await opened;
  Assert.equal(tab.userContextId, agent.userContextId, "the miss opens in the agent workspace");
  tidy();
});

add_task(async function drop_miss_opens_in_the_workspace_a_route_names() {
  const start = await inHome();
  route([{ domain: "example.net", workspace: "dr-work" }]);
  const opened = nextTab();
  await runIn("drop example.net/routed", start);
  const tab = await opened;
  Assert.equal(tab.userContextId, work.userContextId, "the tab opens in dr-work's container");
  await waitUntil(() => activeName() === "dr-work", "and dr-work becomes the active workspace");
  Assert.equal(gBrowser.selectedTab, tab, "with the tab in front");
  Assert.equal(await loadedUrl(tab), "http://example.net/routed", "it loads the URL");

  // An app rule does not match: no program sent the URL.
  ww().switchTo({ id: home.id });
  gBrowser.selectedTab = start;
  route([{ domain: "example.net", app: "thunderbird", workspace: "dr-work" }]);
  const again = nextTab();
  await runIn("drop example.net/app", start);
  Assert.equal((await again).userContextId, home.userContextId, "an app rule does not route it");
  tidy();
});

add_task(async function drop_miss_passes_over_a_route_to_the_agent_workspace() {
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const start = await inHome();
  route([{ domain: "example.net", workspace: agent.name }]);
  const opened = nextTab();
  await runIn("drop example.net", start);
  const tab = await opened;
  Assert.equal(tab.userContextId, home.userContextId, "the tab opens in the active workspace");
  Assert.ok(!WorkspaceStore.isAgentContainer(tab.userContextId), "never the agent's container");
  Assert.equal(activeName(), "dr-home", "which stays shown");
  tidy();
});

add_task(async function drop_with_a_second_argument_opens_it_when_no_tab_matches() {
  const start = await inHome();
  const opened = nextTab();
  await runIn("drop example.com/*/messages example.com/?second", start);
  const tab = await opened;
  Assert.equal(await loadedUrl(tab), "http://example.com/?second", "the second argument opens");

  const msgs = await openAt("https://www.example.com/groups/messages/t/1", {
    userContextId: home.userContextId,
  });
  gBrowser.selectedTab = start;
  const opens = countOpens();
  await runIn("drop example.com/*/messages example.com/?second", start);
  await waitUntil(() => gBrowser.selectedTab === msgs, "a tab the glob matches is gone to");
  opens.stop();
  Assert.equal(opens.count, 0, "and nothing opens");
  tidy();
});

/**
 * Runs `line` from `start` and checks that it says `text` and opens nothing.
 * @param {string} line
 * @param {MozTabbrowserTab} start
 * @param {string} text
 */
async function saysAndOpensNothing(line, start, text) {
  clearNotice();
  const opens = countOpens();
  await runIn(line, start);
  await waitUntil(() => shownNoticeText() === text, `"${line}" says ${text}`);
  opens.stop();
  Assert.equal(opens.count, 0, `"${line}" opens nothing`);
  Assert.equal(gBrowser.selectedTab, start, "and stays on the tab");
}

add_task(async function drop_refuses_javascript_and_data_urls() {
  const start = await inHome();
  await saysAndOpensNothing("drop javascript:alert(1)", start, BLOCKED);
  await saysAndOpensNothing("drop data:text/html,x", start, BLOCKED);
  await saysAndOpensNothing("drop example.com/nothing javascript:alert(1)", start, BLOCKED);
  tidy();
});

add_task(async function drop_with_a_glob_and_no_match_opens_nothing() {
  const start = await inHome();
  await saysAndOpensNothing("drop *.example.net", start, 'drop: no tab matches "*.example.net"');
  const sub = await openAt("https://test1.example.com/?sub", { userContextId: home.userContextId });
  gBrowser.selectedTab = start;
  await runIn("drop *.example.com", start);
  await waitUntil(() => gBrowser.selectedTab === sub, "a glob that matches goes to the tab");
  tidy();
});

add_task(async function drop_never_searches_for_text() {
  const start = await inHome();
  await saysAndOpensNothing(
    "drop calendar",
    start,
    `drop: "calendar" is not a URL or a bookmark's title`,
  );
  await saysAndOpensNothing(
    "drop example.com calendar",
    start,
    `drop: "calendar" is not a URL or a bookmark's title`,
  );
  await saysAndOpensNothing(
    `drop "Team calendar v2.0"`,
    start,
    `drop: "Team calendar v2.0" is not a URL or a bookmark's title`,
  );
  await saysAndOpensNothing(
    "drop Team:calendar",
    start,
    `drop: "Team:calendar" is not a URL or a bookmark's title`,
  );
  await saysAndOpensNothing(
    "drop a.example b.example c.example",
    start,
    "drop: takes a pattern and at most one URL to open",
  );
  tidy();
});

add_task(async function a_key_bound_to_drop_in_config_goes_to_the_tab() {
  const start = await inHome();
  const there = await openAt("https://example.com/?bound", { userContextId: work.userContextId });
  VimmaHost.configure({
    keymap: compileKeymap(
      { modal: { normal: { "<leader>c": ":drop example.com" } } },
      { mac: AppConstants.platform === "macosx" },
    ),
  });
  await DropTest.focusTab(start);
  EventUtils.synthesizeKey(" ");
  EventUtils.synthesizeKey("c");
  await waitUntil(() => gBrowser.selectedTab === there, "space c goes to the tab");
  Assert.equal(activeName(), "dr-work", "in its workspace");
  VimmaHost.configure({ keymap: compileKeymap({}, { mac: AppConstants.platform === "macosx" }) });
  tidy();
});
