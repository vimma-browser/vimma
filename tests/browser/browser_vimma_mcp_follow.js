/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-drive.md, sub-PR 3: `vimma_keys`'s `f` lists an agent tab's visible links
// with labels, inside the untrusted-content delimiters (D12, D16; security.md M21), and
// `f<label>` follows one as a load of its href, never a click, from labels of the current
// document no older than 120 s; a link to another site is asked as `vimma_open` unless a
// `vimma_open` grant is in force (D18; M18); follows take slots of the load rate (M20). The
// agent's collection is keyed by its tab, so the user's hint mode in the same window is left
// alone.

"use strict";

/* global focusContent, contextOf, windowGlobalOf, webProgressOf -- from head.js */
/* global Client -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentDrive } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDrive.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AgentActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { HINT_SIZE_WAIT_MS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/hints.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const LINKS = `${DIR}file_vimma_agent_links.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const OTHER = `${PAGE.replace("https://example.com", "https://example.org")}?other`;
const SUB = `${PAGE.replace("https://example.com", "https://test1.example.com")}?sub`;
const NOTICE_ID = "vimma-notice";
/** The fixture's links in reading order get these labels (DEFAULT_HINT_CHARS). */
const LABEL = { same: "a", handled: "s", js: "d", data: "f", other: "g", sub: "h" };

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  AgentDrive._linkTtlMs = null;
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const activeName = () =>
  ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.id === ww().model.active)?.name;
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

/** @param {boolean} on */
async function mcp(on) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = LINKS) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/**
 * Why the last collection of this tab's page was what it was, and whether the tab was ready to
 * answer, for a failure message: this test fails only on the macOS runner and an empty list has
 * four look-alike causes (#605).
 * @param {MozTabbrowserTab} tab
 */
function collectState(tab) {
  const browser = tab.linkedBrowser;
  const bc = browser.browsingContext;
  const wg = bc?.currentWindowGlobal;
  let actor = false;
  try {
    actor = !!wg?.getActor("Vimma");
  } catch {
    // No actor is itself the answer: it is reported as false.
  }
  return JSON.stringify({
    reason: VimmaActors.lastCollectReason(browser),
    actor,
    readyState: browser.contentDocument?.readyState ?? null,
    bcActive: bc?.isActive ?? null,
    windowGlobal: !!wg,
    hidden: tab.hidden,
    size: `${browser.clientWidth}x${browser.clientHeight}`,
  });
}

const CHILD = "chrome://browser/content/vimma/actors/VimmaChild.sys.mjs";

/** How many hint collections in `tab`'s process wait for their page's size (a test hook). */
const sizeWaits = (/** @type {MozTabbrowserTab} */ tab) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [CHILD],
    (url) => ChromeUtils.importESModule(url).VimmaChild._sizeWaitsForTests,
  );

/**
 * How often, in ms, a collection in `tab`'s process that waits for its page's size looks again
 * (a test hook; null: the default).
 * @param {MozTabbrowserTab} tab @param {number | null} ms
 */
const sizePoll = (tab, ms) =>
  SpecialPowers.spawn(tab.linkedBrowser, [CHILD, ms], (url, v) => {
    ChromeUtils.importESModule(url).VimmaChild._sizePollMsForTests = v;
  });

/** Whether `tab`'s page has a viewport size. @param {MozTabbrowserTab} tab */
const sized = (tab) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.innerWidth > 0 && content.innerHeight > 0,
  );

/** An agent connection, after its agent-hello. */
async function agentClient(name = "example-agent") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * `agent-keys` on `tab`, answered with `answer` (null: not asked, a grant runs it).
 * @param {Client} c @param {MozTabbrowserTab} tab @param {string} keys @param {GateAnswer | null} [answer]
 */
async function keys(c, tab, keys, answer = { kind: "once" }) {
  const id = c.request("agent-keys", { tab: idOf(tab), keys });
  if (answer) {
    const q = await question();
    Assert.equal(q.tool, "vimma_keys", "agent-keys asks as vimma_keys");
    AgentGate.answer(q.id, answer);
  }
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-keys" });
    Assert.deepEqual(v.errors, [], `${keys}: a valid agent-keys result`);
  }
  return r;
}

/** The link list's lines, between the delimiters. @param {string} links */
const lines = (links) => links.split("\n").slice(1, -1);

add_task(async function test_f_lists_links_with_labels_marked_untrusted() {
  await mcp(true);
  const tab = await openAgentTab();
  await focusContent(gBrowser.selectedBrowser);
  const before = { workspace: activeName(), selected: gBrowser.selectedTab };
  const c = await agentClient();
  const r = await keys(c, tab, "f");
  Assert.ok(r.ok, "f runs");
  Assert.deepEqual(r.result.steps, [{ keys: "f", action: "hint.follow", ok: true }], "one step");
  Assert.ok(
    r.result.links?.startsWith("<untrusted-web-content>\n") &&
      r.result.links.endsWith("\n</untrusted-web-content>"),
    "the list is inside the untrusted-content delimiters (M21)",
  );
  Assert.deepEqual(
    lines(r.result.links ?? ""),
    [
      `a "Same site page" ${PAGE}?same`,
      `s "Handled link" ${PAGE}?href`,
      `d "Script link" javascript:void(document.title='ran')`,
      `f "Data link" data:text/html,hi`,
      `g "Other site" ${OTHER}`,
      `h "Subdomain" ${SUB}`,
    ],
    "each link in reading order: label, text, href; the button is not a link",
  );
  Assert.equal(r.result.dropped, 0, "none left out");
  Assert.equal(r.result.url, LINKS, "the page did not change");
  Assert.deepEqual(
    { workspace: activeName(), selected: gBrowser.selectedTab },
    before,
    "the window kept its workspace and tab",
  );
  Assert.ok(tab.hidden, "the agent tab stayed hidden");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// docs/specs/hint-text-filter.md decision 3: `hint_filter = "text"` is the user's typing; an
// agent's `f` keeps its letter labels.
add_task(async function an_agents_f_still_gets_letter_labels_with_text_filtering() {
  VimmaHost.configure({ hintFilter: "text" });
  try {
    await mcp(true);
    const tab = await openAgentTab();
    const c = await agentClient();
    const r = await keys(c, tab, "f");
    Assert.ok(r.ok, "f runs");
    Assert.deepEqual(
      lines(r.result.links ?? "").map((l) => l.split(" ")[0]),
      Object.values(LABEL),
      "the links keep their letter labels",
    );
    c.close();
    BrowserTestUtils.removeTab(tab);
  } finally {
    VimmaHost.configure({ hintFilter: "label" });
    await mcp(false);
  }
});

add_task(async function test_follow_loads_the_href_without_a_click() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  await keys(c, tab, "f");
  const r = await keys(c, tab, `f${LABEL.handled}`);
  Assert.deepEqual(
    r.result.steps,
    [{ keys: `f${LABEL.handled}`, action: "hint.follow", ok: true }],
    "the follow ran",
  );
  Assert.equal(
    r.result.url,
    `${PAGE}?href`,
    "the href loaded: no click or mousedown handler ran, which would have gone to ?clicked (M18)",
  );
  Assert.equal(tab.linkedBrowser.currentURI.spec, `${PAGE}?href`, "in the same tab");
  Assert.equal(r.result.loading, false, "and the result waited for the page");
  Assert.ok(tab.hidden, "in the background");
  const referrer = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.document.referrer,
  );
  Assert.equal(referrer, "", "a follow sends no referrer, whatever the page's policy");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// A load can pass through an initial about:blank, which a process switch makes in the tab: that
// document is not the page the step loaded, so the wait goes on past it to the page itself.
add_task(async function test_the_load_wait_passes_over_an_initial_document() {
  const tab = BrowserTestUtils.addTab(gBrowser);
  const browser = tab.linkedBrowser;
  // The tab has its initial document as soon as addTab returns, and then loads about:blank into
  // it, the browser's default src (Tabbrowser createBrowser sets nodefaultsrc only for other
  // URLs). That load is still on its way, or under way, when the document appears (#1510), so the
  // test waits for its STATE_STOP, which clears the tab's isLoadingDocument
  // (BrowsingContextWebProgress::OnStateChange).
  await BrowserTestUtils.browserStopped(browser);
  Assert.ok(windowGlobalOf(contextOf(browser)).isInitialDocument, "its initial one");
  Assert.ok(!webProgressOf(browser).isLoadingDocument, "which is not loading");
  // What the tab showed before the step: another document at another URL.
  const before = { doc: 0, url: LINKS };
  Assert.equal(
    await AgentDrive._loaded(browser, before, Date.now() + 500),
    false,
    "the initial document does not count as the loaded page",
  );
  BrowserTestUtils.startLoadingURIString(browser, PAGE);
  Assert.ok(
    await AgentDrive._loaded(browser, before, Date.now() + 10000),
    "the page after it does",
  );
  Assert.equal(browser.currentURI.spec, PAGE, "and is the page that loaded");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_follow_refuses_javascript_and_data_hrefs() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  await keys(c, tab, "f");
  const r = await keys(c, tab, `f${LABEL.js} f${LABEL.data}`);
  for (const step of r.result.steps) {
    Assert.equal(step.ok, false, `${step.keys} is not followed`);
    Assert.equal(step.note, "only http and https links are followed", "and says why");
  }
  Assert.equal(r.result.url, LINKS, "nothing loaded");
  const title = await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.title);
  Assert.equal(title, "Links agent fixture", "the javascript: href never ran");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_stale_labels_are_refused() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  let r = await keys(c, tab, `f${LABEL.same}`);
  Assert.equal(r.result.steps[0].ok, false, "a label without an f before it is refused");
  Assert.equal(r.result.steps[0].note, "stale labels: send f again", "as stale");

  await keys(c, tab, "f");
  // The page navigates: its labels could now name other links.
  const again = `${LINKS}?again`;
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, again);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, again);
  r = await keys(c, tab, `f${LABEL.same}`);
  Assert.equal(r.result.steps[0].note, "stale labels: send f again", "after a navigation");
  Assert.equal(r.result.url, again, "nothing loaded");

  // Labels last 120 s; the test shortens that.
  await keys(c, tab, "f");
  AgentDrive._linkTtlMs = 0;
  r = await keys(c, tab, `f${LABEL.same}`);
  AgentDrive._linkTtlMs = null;
  Assert.equal(r.result.steps[0].note, "stale labels: send f again", "once they expired");

  // Another connection's labels are its own.
  await keys(c, tab, "f");
  const other = await agentClient("other-agent");
  r = await keys(other, tab, `f${LABEL.same}`);
  Assert.equal(r.result.steps[0].note, "stale labels: send f again", "per connection");
  r = await keys(c, tab, `fk`);
  Assert.equal(r.result.steps[0].ok, false, "a label no link has is refused");
  Assert.equal(r.result.steps[0].note, 'no link has the label "k"', "naming it");
  other.close();
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_agent_hints_leave_the_users_hint_mode_alone() {
  await mcp(true);
  const tab = await openAgentTab();
  const mine = await BrowserTestUtils.openNewForegroundTab(gBrowser, LINKS);
  await focusContent(mine.linkedBrowser);
  const c = await agentClient();
  // The user is in hint mode in their own tab of the same window.
  EventUtils.synthesizeKey("f");
  await until(() => VimmaHost.status(window).mode === "hint", "the user's hint mode");
  const r = await keys(c, tab, "f");
  Assert.equal(lines(r.result.links ?? "").length, 6, "the agent's f got its links");
  Assert.equal(VimmaHost.status(window).mode, "hint", "the user's hint mode is still on (D12)");
  EventUtils.synthesizeKey(LABEL.same);
  await BrowserTestUtils.browserLoaded(mine.linkedBrowser, false, `${PAGE}?same`);
  Assert.ok(true, "and the user's label still follows their link");
  Assert.equal(tab.linkedBrowser.currentURI.spec, LINKS, "the agent tab did not move");

  // The other way round: the user's f while the agent's collection runs does not void it.
  BrowserTestUtils.startLoadingURIString(mine.linkedBrowser, LINKS);
  await BrowserTestUtils.browserLoaded(mine.linkedBrowser, false, LINKS);
  const agents = VimmaActors.collectHints(tab.linkedBrowser, "hint.follow", { agent: true });
  await VimmaActors.collectHints(mine.linkedBrowser, "hint.follow");
  Assert.equal((await agents).length, 6, "the agent's collection is keyed by its own tab");

  // In one tab, an agent's collection never takes the user's targets from the page's child.
  const users = await VimmaActors.collectHints(mine.linkedBrowser, "hint.follow");
  await VimmaActors.collectHints(mine.linkedBrowser, "hint.follow", { agent: true });
  const same = users.find((t) => t.href === `${PAGE}?same`);
  VimmaActors.activateHint(/** @type {HintTarget} */ (same));
  await BrowserTestUtils.browserLoaded(mine.linkedBrowser, false, `${PAGE}?same`);
  Assert.ok(true, "the user's target still follows after an agent's collection there");
  c.close();
  BrowserTestUtils.removeTab(mine);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// The four tasks below hold a new tab's layout back with the chrome refresh driver paused. With
// Firefox's toolbar hidden, the default (toolbar-toggle decision 3), the window is laid out before
// the new tab's page loads even then, so they run with it shown, where the race still happens.
add_task(async function tabs_not_sized_yet_with_the_toolbar_shown() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.ui.toolbar.hidden", false]] });
});

// A new tab's page has no viewport size until the parent lays out its <browser> and sends the
// size, which on a busy chrome (the macOS runner's software compositing) can come after the page
// loaded. An agent's f there waits for the size instead of listing nothing (#605). Pausing the
// chrome refresh driver holds that layout back, as the runner did.
add_task(async function test_f_on_a_tab_not_sized_yet_waits_for_its_size() {
  await mcp(true);
  const c = await agentClient();
  const utils = window.windowUtils;
  registerCleanupFunction(() => utils.restoreNormalRefresh());
  utils.advanceTimeAndRefresh(0);
  const tab = await openAgentTab();
  const size = await SpecialPowers.spawn(tab.linkedBrowser, [], () => [
    content.innerWidth,
    content.innerHeight,
  ]);
  Assert.deepEqual(size, [0, 0], "the page loaded before the parent sized it");
  const id = c.request("agent-keys", { tab: idOf(tab), keys: "f" });
  AgentGate.answer((await question()).id, { kind: "once" });
  const response = c.response(id);
  let answered = false;
  response.then(() => (answered = true));
  // The layout resumes once the collection waits for it; a collection that did not wait has
  // answered by then, and must not leave the next test's tabs unsized either.
  await TestUtils.waitForCondition(
    async () => answered || (await sizeWaits(tab)) > 0,
    "the collection waits for the page's size",
    20,
    250,
  );
  utils.restoreNormalRefresh();
  const r = await response;
  Assert.deepEqual(
    lines(r.result.links ?? "").map((l) => l.split(" ")[0]),
    Object.values(LABEL),
    `f lists every link once the page has its size (steps: ${JSON.stringify(r.result.steps)}; ` +
      `collection: ${collectState(tab)})`,
  );
  Assert.equal(VimmaActors.lastCollectReason(tab.linkedBrowser), "ok", "the collection ended ok");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Two collections of the agent's elements in one unsized tab: the older waits for the size, the
// newer comes once the tab has it and answers at once. The older answers last and must not take
// the frame's elements from the newer, which the agent was given.
add_task(async function test_a_collection_that_waited_keeps_a_newer_ones_elements() {
  await mcp(true);
  const utils = window.windowUtils;
  registerCleanupFunction(() => utils.restoreNormalRefresh());
  utils.advanceTimeAndRefresh(0);
  const tab = await openAgentTab();
  const browser = tab.linkedBrowser;
  Assert.ok(!(await sized(tab)), "the page loaded before the parent sized it");
  // The older collection looks at the size again only after the newer one has answered.
  await sizePoll(tab, 1000);
  try {
    const elements = { agent: true, elements: true };
    const older = VimmaActors.collectHints(browser, "hint.follow", elements);
    await TestUtils.waitForCondition(async () => (await sizeWaits(tab)) > 0, "it waits", 20, 250);
    utils.restoreNormalRefresh();
    await TestUtils.waitForCondition(() => sized(tab), "the page gets its size", 20, 250);
    const newer = await VimmaActors.collectHints(browser, "hint.follow", elements);
    Assert.greater(newer.length, 0, "the newer collection lists the page's elements");
    Assert.deepEqual(await older, [], "the older one is superseded");
    Assert.ok(
      await AgentActors.agentElementAlive(newer[0]),
      "the newer collection's elements are still the frame's",
    );
  } finally {
    // Before the tab goes: the setting is its process's, and later tests may share it.
    await sizePoll(tab, null);
  }
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// The wait is bounded: a page that never gets its size is collected as it is. An agent's
// collection waits 4 s for the page (HINT_AGENT_FRAMES_MS), far longer than the 1.5 s wait, so
// the page's own answer, not a clock reading, shows that the wait ended; a wait without an end
// would leave the parent nothing to read (no-reply).
add_task(async function test_a_page_that_gets_no_size_is_answered_within_the_wait() {
  await mcp(true);
  const utils = window.windowUtils;
  registerCleanupFunction(() => utils.restoreNormalRefresh());
  utils.advanceTimeAndRefresh(0);
  const tab = await openAgentTab();
  const t0 = Date.now();
  const found = await VimmaActors.collectHints(tab.linkedBrowser, "hint.follow", { agent: true });
  const ms = Date.now() - t0;
  utils.restoreNormalRefresh();
  Assert.deepEqual(found, [], "nothing is on screen");
  Assert.equal(
    VimmaActors.lastCollectReason(tab.linkedBrowser),
    "no-targets",
    `the page answered, with nothing on screen (${ms} ms)`,
  );
  Assert.greaterOrEqual(ms, HINT_SIZE_WAIT_MS / 2, `after it waited for the size (${ms} ms)`);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// A page that goes away while its collection waits for the size ends the wait at once. The
// wait's end is read from the page's process, the same one for the next page of this site, so
// it is measured whether the old page stays in the back-forward cache or is destroyed.
add_task(async function test_a_page_that_goes_away_ends_the_wait() {
  await mcp(true);
  const utils = window.windowUtils;
  registerCleanupFunction(() => utils.restoreNormalRefresh());
  utils.advanceTimeAndRefresh(0);
  const tab = await openAgentTab();
  const browser = tab.linkedBrowser;
  const pid = windowGlobalOf(contextOf(browser)).osPid;
  const collection = VimmaActors.collectHints(browser, "hint.follow", { agent: true });
  await TestUtils.waitForCondition(async () => (await sizeWaits(tab)) > 0, "it waits", 20, 250);
  const t0 = Date.now();
  BrowserTestUtils.startLoadingURIString(browser, PAGE);
  await BrowserTestUtils.browserLoaded(browser, false, PAGE);
  const found = await collection;
  Assert.equal(windowGlobalOf(contextOf(browser)).osPid, pid, "in the same process");
  await TestUtils.waitForCondition(async () => (await sizeWaits(tab)) === 0, "it ends", 20, 250);
  const ms = Date.now() - t0;
  utils.restoreNormalRefresh();
  Assert.deepEqual(found, [], "nothing is listed");
  // The old page's actor answers null when the page stays in the back-forward cache, and its
  // query is rejected when the page is destroyed first; which one comes is Firefox's choice.
  const reason = VimmaActors.lastCollectReason(browser);
  Assert.ok(["no-reply", "threw"].includes(reason), `the old page listed nothing (${reason})`);
  Assert.less(ms, HINT_SIZE_WAIT_MS, `its wait ended before it ran out (${ms} ms)`);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// The toolbar goes back to its default for the tasks below.
add_task(async function the_toolbar_back_to_its_default() {
  await SpecialPowers.popPrefEnv();
});

add_task(async function test_cross_site_follow_asks_as_vimma_open() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient("claude-code");
  // Under a grant, a same-site follow runs unasked: a subdomain is the same site.
  const listed = await keys(c, tab, "f", { kind: "grant", minutes: 5 });
  let r = await keys(c, tab, `f${LABEL.sub}`, null);
  // On the macOS runner this f has sometimes listed no link at all (#605): the message names
  // what it saw and the page's viewport against the browser's box.
  const sizes =
    r.result.url === SUB
      ? ""
      : `; viewport: ${JSON.stringify(
          await SpecialPowers.spawn(tab.linkedBrowser, [], () => [
            content.innerWidth,
            content.innerHeight,
            content.document.documentElement.clientWidth,
            content.document.documentElement.clientHeight,
          ]),
        )}, browser: ${JSON.stringify(tab.linkedBrowser.getBoundingClientRect())}`;
  Assert.equal(
    r.result.url,
    SUB,
    `a follow to a subdomain runs under the grant (steps: ${JSON.stringify(r.result.steps)}; ` +
      `f listed: ${JSON.stringify(lines(listed.result?.links ?? ""))}${sizes}; ` +
      `collection: ${collectState(tab)})`,
  );
  await until(
    () => noticeText().startsWith('claude-code followed a link to test1.example.com in "'),
    "its notice names the host it loaded (D14)",
  );
  const row = AgentGate.log.find((/** @type {GateLogRow} */ e) => e.outcome === "followed");
  Assert.equal(row?.detail, `f${LABEL.sub} → ${SUB}`, ":mcp log names the URL it loaded (M23)");
  Assert.equal(row?.tool, "vimma_keys", "as a vimma_keys row");
  // Under the grant, a follow to another site runs unasked too: the grant covers vimma_open
  // (mcp-grants G1), and the log names the URL it loaded.
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, LINKS);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, LINKS);
  await keys(c, tab, "f", null);
  r = await keys(c, tab, `f${LABEL.other}`, null);
  Assert.equal(r.result.url, OTHER, "a cross-site follow runs under the grant");
  Assert.ok(
    AgentGate.log.some(
      (/** @type {GateLogRow} */ e) => e.outcome === "followed" && e.detail.endsWith(OTHER),
    ),
    "and the log names the other site",
  );

  // Without a grant, another site is asked as vimma_open, with the whole URL (D18).
  AgentGate.revoke();
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, LINKS);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, LINKS);
  await keys(c, tab, "f");
  let id = c.request("agent-keys", { tab: idOf(tab), keys: `f${LABEL.other} j` });
  let q = await question();
  Assert.equal(q.tool, "vimma_keys", "the keys ask first");
  AgentGate.answer(q.id, { kind: "once" });
  q = await question();
  Assert.equal(q.tool, "vimma_open", "a cross-site follow asks as vimma_open");
  Assert.equal(q.what.url, OTHER, "naming the whole URL");
  Assert.equal(q.what.host, "example.org", "and its host");
  Assert.equal(q.what.current, LINKS, "and the page it replaces");
  AgentGate.answer(q.id, { kind: "deny" });
  r = await c.response(id);
  Assert.equal(r.result.stopped, "denied", "a no stops the call");
  Assert.equal(r.result.steps.length, 1, "after the follow");
  Assert.equal(r.result.steps[0].ok, false, "which did not run");
  Assert.equal(
    r.result.steps[0].note,
    "the user did not allow loading example.org",
    "and says the user said no to that host",
  );
  Assert.equal(r.result.url, LINKS, "nothing loaded");

  // A yes loads it.
  await keys(c, tab, "f");
  id = c.request("agent-keys", { tab: idOf(tab), keys: `f${LABEL.other}` });
  AgentGate.answer((await question()).id, { kind: "once" });
  q = await question();
  Assert.equal(q.tool, "vimma_open", "the follow asks as vimma_open");
  AgentGate.answer(q.id, { kind: "once" });
  r = await c.response(id);
  Assert.equal(r.result.url, OTHER, "after the yes the other site loads");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// vimma-mcp decision 46: a follow loads into its tab, so it takes a slot of the load rate.
add_task(async function test_follows_count_towards_the_load_rate() {
  await mcp(true);
  const before = McpHost.config;
  McpHost.configure({
    workspace: "agent",
    askTimeout: 50,
    grantMinutes: 0,
    grantMaxMinutes: 480,
    maxReadChars: 200000,
    notify: false,
    downloadDir: "~/Downloads/vimma-agent",
    downloadMaxMb: 200,
    clamavMaxAgeDays: 7,
    openPerMinute: 15,
    loadPerMinute: 1,
  });
  const tab = await openAgentTab();
  const other = await openAgentTab(PAGE);
  const c = await agentClient();
  // One load, the most a minute with load_per_minute = 1, under a grant.
  const id = c.request("agent-open", { url: `${PAGE}?1`, tab: idOf(other) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: 5 });
  await c.response(id);
  // The open's grant covers keys too (mcp-grants G1).
  await keys(c, tab, "f", null);
  let r = await keys(c, tab, `f${LABEL.same}`, null);
  Assert.equal(r.result.stopped, "denied", "a follow needs a slot of the load rate (M20)");
  Assert.equal(r.result.steps[0].ok, false, "the step did not run");
  Assert.equal(r.result.url, LINKS, "and nothing loaded");
  // A cross-site follow is not asked when the rate is used up: a yes would load nothing.
  await keys(c, tab, "f", null);
  r = await keys(c, tab, `f${LABEL.other}`, null);
  Assert.equal(r.result.stopped, "denied", "a cross-site follow over the rate is denied");
  Assert.equal(AgentGate.waiting.length, 0, "without a vimma_open question");
  c.close();
  McpHost.configure(before);
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  await mcp(false);
});

add_task(async function test_links_only_on_web_pages() {
  await mcp(true);
  // A tab the user moved into the agent workspace may show a page that is not on the web.
  const tab = gBrowser.addTab("about:robots", {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, "about:robots");
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  const c = await agentClient();
  const r = await keys(c, tab, "f");
  Assert.equal(r.result.steps[0].ok, false, "f lists nothing there");
  Assert.equal(
    r.result.steps[0].note,
    "links are listed and followed only on http and https pages",
    "and says why",
  );
  Assert.equal(r.result.links, undefined, "no list");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});
