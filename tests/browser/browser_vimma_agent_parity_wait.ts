/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 4 (behaviour 10). vimma_wait waits until a
// text is on the page, or until an element on screen matches a query, for at most its timeout,
// and says which happened or that the time ran out, as a result rather than an error. Hidden
// text and a field's value never count. The wait keeps nothing: the agent's own element list
// stays usable after it. A page that moves to another address while it waits ends the wait as
// changed, so nothing is learnt of a page the user did not allow. A vimma_open returns once its
// tab shows the page it loaded (issue #2593), so a wait sent right after it runs on that page.
// A vimma_elements sent then, while that page still loads, lists it once it is ready, or says it
// was still loading when its wait ran out (issue #2806).

"use strict";

/* global waitUntil, question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
// The list of a page that never gets ready waits out its whole bound (issue #2806).
requestLongerTimeout(2);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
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
const { AGENT_WAITS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-wait.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_wait.html`;
const OTHER = `${DIR}file_vimma_agent_parity.html`;
const FRAME = `${DIR}file_vimma_agent_wait_frame.html`;
const OTHER_SITE_FRAME = FRAME.replace("https://example.com", "https://example.org");

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** A connection that has a grant for the session, and its first list of `tab`. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  return { c, r };
}

/** The label of the listed element whose text is `text`; an empty list has a blank line. */
const labelOf = (elements: string, text: string) =>
  elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l !== "")
    .map((l) => JSON.parse(l))
    .find((e) => e.text === text)?.label as string;

/** Adds `html` to the page, as a page that finishes loading its content does. */
const addToPage = (tab: MozTabbrowserTab, html: string) =>
  SpecialPowers.spawn(tab.linkedBrowser, [html], (added: string) => {
    const later = content.document.getElementById("later") as HTMLElement;
    later.insertAdjacentHTML("beforeend", added);
  });

addTidyTask(async function wait_returns_on_text() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // Not there yet: the time runs out, and that is a result.
  const before = await c.call("agent-wait", {
    tab: idOf(tab),
    text: "order has been placed",
    timeout: 1,
  });
  Assert.ok(before.ok, `the wait answers: ${before.error?.message}`);
  Assert.equal(before.result.found, null, "nothing found before the page shows it");
  Assert.greaterOrEqual(before.result.waited, 1000, "it waited its whole timeout");
  Assert.equal(before.result.url, PAGE, "the page waited on");
  Assert.equal(before.result.title, "Wait agent fixture", "and its title");

  // The page shows it while the wait runs, spaced and cased as the page likes.
  const id = c.request("agent-wait", {
    tab: idOf(tab),
    text: "order has been placed",
    timeout: 30,
  });
  await addToPage(tab, "<p>Your ORDER\n   has  been placed.</p>");
  const r = await c.response(id);
  Assert.ok(r.ok, `the wait answers: ${r.error?.message}`);
  Assert.equal(r.result.found, "text", "the text appeared");
  Assert.less(r.result.waited, 30_000, "before the time ran out");
  Assert.deepEqual(
    Object.keys(r.result).sort(),
    ["found", "title", "url", "waited"],
    "no page text",
  );

  // A text that is there already is found at once.
  const now = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
  Assert.equal(now.result.found, "text", "found without waiting");
});

addTidyTask(async function wait_returns_on_element() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, r: listed } = await granted(tab);
  const first = labelOf(listed.result.elements, "First button");
  Assert.ok(first, "the agent has a label for the first button");

  const id = c.request("agent-wait", { tab: idOf(tab), query: "download report", timeout: 30 });
  await addToPage(tab, '<button type="button">Download the report</button>');
  const r = await c.response(id);
  Assert.ok(r.ok, `the wait answers: ${r.error?.message}`);
  Assert.equal(r.result.found, "element", "an element matches the query");

  // Both asked: the text is named when it is there, the element when only it is.
  const both = await c.call("agent-wait", {
    tab: idOf(tab),
    text: "no such words",
    query: "report",
  });
  Assert.equal(both.result.found, "element", "the element, since the text is not there");

  // The waits kept nothing: the list the agent made before them still clicks.
  const click = await c.call("agent-activate", { tab: idOf(tab), label: first });
  Assert.ok(click.ok, `the earlier label still works: ${click.error?.message}`);
  await waitUntil(() => tab.label === "clicked", "the page got the click");
});

addTidyTask(async function wait_times_out_as_result() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // Hidden text, and a field's value, are not text on the page.
  for (const text of ["Hidden done", "Secret done"]) {
    const r = await c.call("agent-wait", { tab: idOf(tab), text, timeout: 1 });
    Assert.ok(r.ok, `a timeout is a result, not an error: ${r.error?.message}`);
    Assert.equal(r.result.found, null, `${text}: not found`);
    Assert.greaterOrEqual(r.result.waited, 1000, `${text}: the whole timeout`);
    Assert.less(r.result.waited, 5000, `${text}: and not much more`);
  }
  // A field's value is not matched by a query either, as in an element list.
  const q = await c.call("agent-wait", { tab: idOf(tab), query: "secret done", timeout: 1 });
  Assert.equal(q.result.found, null, "a query never matches a value");
});

addTidyTask(async function wait_ends_when_the_page_moves() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const id = c.request("agent-wait", { tab: idOf(tab), text: "Display none", timeout: 30 });
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, OTHER);
  await SpecialPowers.spawn(tab.linkedBrowser, [OTHER], (url: string) => {
    content.location.href = url;
  });
  await loaded;
  const r = await c.response(id);
  // The other page holds the text, but it is not the page the wait was allowed to read.
  Assert.ok(!r.ok, "the wait does not answer for another page");
  Assert.equal(r.error?.code, "denied", "it is refused");
  Assert.equal(r.error?.reason, "changed", "as the tab having changed");
});

addTidyTask(async function wait_refuses_what_it_cannot_read() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const none = await c.call("agent-wait", { tab: idOf(tab) });
  Assert.equal(none.error?.code, "invalid-args", "nothing to wait for is refused");
  const long = await c.call("agent-wait", { tab: idOf(tab), text: "x", timeout: 31 });
  Assert.equal(long.error?.code, "invalid-args", "a wait past 30 s is refused");
});

addTidyTask(async function wait_has_its_own_rate_and_log() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const first = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
  Assert.ok(first.ok, `a wait runs under the grant: ${first.error?.message}`);
  Assert.equal(AgentGate.waiting.length, 0, "with no question");
  Assert.equal(AgentGate.log[0].tool, "vimma_wait", "a row in :mcp log (M23)");
  Assert.equal(AgentGate.log[0].outcome, "grant", "that ran under the grant");
  // 30 a minute, counted when asked: 1 so far.
  let busy = null;
  for (let i = 0; i < 30 && !busy; i++) {
    const x = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
    if (!x.ok) busy = { i, x };
  }
  Assert.equal(busy?.i, 29, "the 31st wait in a minute is refused");
  Assert.equal(busy?.x.error?.reason, "busy", "as busy");
  Assert.equal(AgentGate.log[0].outcome, "busy", "and logged");
  // Its own rate: a list is still allowed.
  const list = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.ok(list.ok, `waits take no list's place: ${list.error?.message}`);
});

/** Puts a frame of `url` in `tab`'s page, styled `style`, and waits for it to load. */
const addFrame = (tab: MozTabbrowserTab, url: string, style = "") =>
  SpecialPowers.spawn(tab.linkedBrowser, [url, style], async (src: string, css: string) => {
    const f = content.document.createElement("iframe");
    f.src = src;
    f.setAttribute("style", css);
    const loaded = new Promise((resolve) => f.addEventListener("load", resolve, { once: true }));
    (content.document.getElementById("later") as HTMLElement).append(f);
    await loaded;
  });

addTidyTask(async function wait_reads_the_top_documents_text_only() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // A read gives the top document's text only: a frame's text, of another site or of the
  // page's own, is not looked at.
  await addFrame(tab, OTHER_SITE_FRAME);
  await addFrame(tab, FRAME);
  const text = await c.call("agent-wait", { tab: idOf(tab), text: "balance words", timeout: 1 });
  Assert.ok(text.ok, `the wait answers: ${text.error?.message}`);
  Assert.equal(text.result.found, null, "no frame's text is looked at");
  // A frame's elements on screen are, as vimma_elements lists them.
  const element = await c.call("agent-wait", {
    tab: idOf(tab),
    query: "framed action",
    timeout: 1,
  });
  Assert.equal(element.result.found, "element", "a shown frame's elements count");
});

addTidyTask(async function wait_sees_only_what_a_list_or_read_would() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // A frame the page hides off screen has its own viewport, but a list shows none of it.
  await addFrame(tab, OTHER_SITE_FRAME, "position: absolute; left: -9999px; top: 0");
  const hidden = await c.call("agent-wait", {
    tab: idOf(tab),
    query: "framed action",
    timeout: 1,
  });
  Assert.ok(hidden.ok, `the wait answers: ${hidden.error?.message}`);
  Assert.equal(hidden.result.found, null, "an off-screen frame's elements do not count");
  // A page whose body is not rendered shows no text, though its text is still in it.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.body.style.display = "none";
  });
  const unshown = await c.call("agent-wait", { tab: idOf(tab), text: "Loading", timeout: 1 });
  Assert.equal(unshown.result.found, null, "text the page does not show does not count");
});

addTidyTask(async function wait_ends_when_the_page_reloads() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never shown", timeout: 5 });
  // Another document at the same address (a reload, a form sent back to itself).
  await waitUntil(() => AgentGate.log[0]?.tool === "vimma_wait", "the wait runs");
  await BrowserTestUtils.reloadTab(tab);
  const r = await c.response(id);
  Assert.ok(!r.ok, "the wait does not answer for the new document");
  Assert.equal(r.error?.reason, "changed", "as the tab having changed");
});

addTidyTask(async function wait_runs_one_at_a_time() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never shown", timeout: 2 });
  await waitUntil(() => AgentGate.log[0]?.tool === "vimma_wait", "the first wait runs");
  const second = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
  Assert.equal(second.error?.reason, "busy", "a second wait meanwhile is refused as busy");
  const first = await c.response(id);
  Assert.ok(first.ok, `the first runs to its end: ${first.error?.message}`);
  const after = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
  Assert.equal(after.result?.found, "text", "and the next one after it runs");
});

addTidyTask(async function wait_stops_for_a_login() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const guard = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/login-guard.mjs",
  ).LoginGuard;
  const started = Date.now();
  const id = c.request("agent-wait", { tab: idOf(tab), text: "never shown", timeout: 30 });
  await waitUntil(() => AgentGate.log[0]?.tool === "vimma_wait", "the wait runs");
  // The user's login key (M93): the page is theirs while they fill it.
  guard.arm(tab.linkedBrowser, true);
  try {
    const r = await c.response(id);
    Assert.equal(r.error?.reason, "in-use", "the wait ends as the user using the tab");
    Assert.less(Date.now() - started, 15_000, "without looking on until its time runs out");
  } finally {
    guard.end(tab.linkedBrowser);
  }
});

/** The slow fixture: an HTML page, or a 204 with no page, that answers after `ms`. */
const LATE = (ms: number, n = 0) => `${DIR}file_vimma_agent_slow.sjs?late=${ms}&n=${n}`;
const NONE = (ms: number) => `${DIR}file_vimma_agent_slow.sjs?none=${ms}`;

addTidyTask(async function open_into_a_tab_returns_on_the_new_page() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // A page that answers late: the open returns once the tab shows it, not while it still shows
  // the page before, so the next call is asked about, and runs on, the page the agent opened.
  const late = LATE(1500);
  const open = await c.call("agent-open", { url: late, tab: idOf(tab) });
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  Assert.equal(open.result.tab, idOf(tab), "in the same tab");
  Assert.equal(tab.linkedBrowser.currentURI.spec, late, "the tab shows the new page on return");
  const r = await c.call("agent-wait", { tab: idOf(tab), text: "answered late", timeout: 10 });
  Assert.ok(r.ok, `a wait right after runs: ${r.error?.message}`);
  Assert.equal(r.result.url, late, "on the page opened");
  Assert.equal(r.result.found, "text", "and finds its text");

  // With its list, the list is the new page's.
  const next = LATE(1500, 1);
  const listed = await c.call("agent-open", { url: next, tab: idOf(tab), elements: true });
  Assert.ok(listed.ok, `the open answers: ${listed.error?.message}`);
  Assert.equal(tab.linkedBrowser.currentURI.spec, next, "the tab shows the next page");
  const list = listed.result as { elements?: string };
  Assert.ok(labelOf(String(list.elements), "Late action"), "the list is the new page's");
});

addTidyTask(async function open_in_a_new_tab_returns_on_its_page() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const late = LATE(1500);
  const open = await c.call("agent-open", { url: late });
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  const opened = agentTabs().find((t) => idOf(t) === open.result.tab) as MozTabbrowserTab;
  Assert.ok(opened, "a new agent tab");
  Assert.equal(opened.linkedBrowser.currentURI.spec, late, "it shows the page on return");
  const r = await c.call("agent-wait", { tab: open.result.tab, text: "answered late" });
  Assert.equal(r.result?.found, "text", `a wait right after runs on it: ${r.error?.message}`);
});

addTidyTask(async function open_that_loads_no_page_returns_when_the_load_ends() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // An address that answers with no document (as a download does): the open does not wait for
  // a page that never comes, and the tab keeps the one it had.
  const started = Date.now();
  const open = await c.call("agent-open", { url: NONE(500), tab: idOf(tab) });
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  Assert.greaterOrEqual(Date.now() - started, 500, "once the address answered");
  Assert.less(Date.now() - started, 10_000, "not at the open's time limit");
  Assert.equal(tab.linkedBrowser.currentURI.spec, PAGE, "the tab keeps its page");
  const r = await c.call("agent-wait", { tab: idOf(tab), text: "Loading" });
  Assert.equal(r.result?.found, "text", `a wait right after runs: ${r.error?.message}`);
});

addTidyTask(async function open_of_another_site_into_a_tab_returns_on_its_page() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // Another site loads in another process: the open still returns on its page.
  const late = LATE(1500).replace("https://example.com", "https://example.org");
  const id = c.request("agent-open", { url: late, tab: idOf(tab) });
  // An address on a site the task has not used asks once, also under the grant.
  AgentGate.answer((await question()).id, { kind: "once" });
  const open = await c.response(id);
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  Assert.equal(tab.linkedBrowser.currentURI.spec, late, "the tab shows the new page on return");
  const r = await c.call("agent-wait", { tab: idOf(tab), text: "answered late", timeout: 10 });
  Assert.equal(r.result?.found, "text", `a wait right after runs on it: ${r.error?.message}`);
});

/** The split fixture: a page shown at once, whose body comes after `ms`. */
const SPLIT = (ms: number, n = 0) => `${DIR}file_vimma_agent_slow.sjs?split=${ms}&n=${n}`;

/** `agent-elements` on `tab` under the connection's grant, its result checked. */
async function listOf(c: Client, tab: MozTabbrowserTab) {
  const r = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.ok(r.ok, `vimma_elements runs: ${r.error?.message}`);
  const v = validateMessage(r, { command: "agent-elements" });
  Assert.deepEqual(v.errors, [], "a valid agent-elements result");
  return r.result as { elements: string; repeated?: string[]; loading?: true };
}

addTidyTask(async function elements_right_after_an_open_lists_the_loaded_page() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // The open returns once the tab shows the page, whose body has not come yet: the list sent
  // right after waits for the page to be ready, and lists what its body brings.
  const split = SPLIT(1500);
  const open = await c.call("agent-open", { url: split, tab: idOf(tab) });
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  Assert.equal(tab.linkedBrowser.currentURI.spec, split, "the tab shows the new page on return");
  const list = await listOf(c, tab);
  const label = labelOf(list.elements, "Split action");
  Assert.ok(label, "the list has the page's button");
  Assert.ok(!("loading" in list), "and does not say the page was loading");

  // A page that has loaded is listed at once, as before: the button as in the last list.
  const t0 = Date.now();
  const again = await listOf(c, tab);
  Assert.ok(again.repeated?.includes(label), "listed again");
  Assert.less(Date.now() - t0, 1000, "without a wait");
});

addTidyTask(async function elements_of_a_page_that_stays_loading_says_so() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // A body that comes after the list's bound: the list gives up waiting, lists what there is,
  // and says the page was still loading, so that the agent knows to ask again.
  const split = SPLIT(AGENT_WAITS.elementsReady + 4000);
  const open = await c.call("agent-open", { url: split, tab: idOf(tab) });
  Assert.ok(open.ok, `the open answers: ${open.error?.message}`);
  const t0 = Date.now();
  const list = await listOf(c, tab);
  const took = Date.now() - t0;
  Assert.equal(list.loading, true, "the result says the page was still loading");
  Assert.ok(!labelOf(list.elements, "Split action"), "the button that has not come is not listed");
  Assert.greaterOrEqual(took, AGENT_WAITS.elementsReady - 100, "after waiting its bound");
  Assert.less(took, AGENT_WAITS.elementsReady + 3000, "and not for the page's whole load");
});
