/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/lean-page-reading.md Behaviour 10, Design 13 (security.md M7, M8): `read` on
// agent-open, agent-activate and agent-fill returns the overview of the page the step leaves the
// tab on, read as agent-read reads it: asked with its own question naming that page, or run
// under the grant, only after the step's own question and work, and never of a page that moved
// on while it was read. A no to the read leaves the step done and says the page was not read.

"use strict";

/* global Client, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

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

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const CLICK = `${DIR}file_vimma_agent_click.html`;
const FILL = `${DIR}file_vimma_agent_fill.html`;
const OUTLINE = `${DIR}file_vimma_agent_outline.html`;
const SHOP = `${DIR}file_vimma_agent_shop.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
// The same fixture served from another site, which a page's own script may go to.
const ELSEWHERE = OUTLINE.replace("https://example.com", "https://example.org");

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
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
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

/** @param {boolean} on */
async function mcp(on) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = CLICK) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** The connections the running task opened. @type {Client[]} */
const clients = [];

/** What a task leaves when it ends, passed or not (tidyTask). */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await mcp(false);
}

/** add_task, with putBack after the task however it ends. @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, putBack));

/** An agent connection, after its agent-hello. */
async function agentClient(name = "claude-code") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  clients.push(c);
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
 * The list's elements by what they say, with every line; `grant` answers it with a grant of
 * 15 minutes, which covers every tool after it (mcp-grants G1), and otherwise once.
 * @param {Client} c @param {MozTabbrowserTab} tab
 */
async function labels(c, tab, grant = true) {
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  if (!AgentGate.grants().length) {
    const answer = grant ? { kind: "grant", minutes: 15 } : { kind: "once" };
    AgentGate.answer((await question()).id, /** @type {GateAnswer} */ (answer));
  }
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  /** @type {Record<string, string>} */
  const by = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/**
 * A step's reply as these tests read it: the fields of its read beside the step's own.
 * @typedef {{ ok: boolean, error?: { reason?: string, message?: string },
 *   result: { tab: string, url?: string, title?: string, elements?: string,
 *     navigated?: boolean, filled?: number, unread?: string,
 *     read?: { url: string, text: string, part?: { kind: string } } } }} StepReply
 */

/**
 * The response to `id`, checked as the protocol's validator checks `command`'s result.
 * @template {string} C
 * @param {Client} c @param {ControlRequestId<C>} id @param {C} command
 * @returns {Promise<StepReply>}
 */
async function checked(c, id, command) {
  const r = await c.response(id);
  if (r.ok) Assert.deepEqual(validateMessage(r, { command }).errors, [], `a valid ${command}`);
  return /** @type {StepReply} */ (/** @type {unknown} */ (r));
}

/** The overview's text between the delimiters. @param {{ text: string } | undefined} read */
const inside = (read) => {
  const text = read?.text ?? "";
  Assert.ok(text.startsWith("<untrusted-web-content>\n"), "inside the delimiters");
  return text.slice("<untrusted-web-content>\n".length, -"\n</untrusted-web-content>".length);
};

/** The log's rows of `tool`, newest first. @param {string} tool */
const rows = (tool) => AgentGate.log.filter((/** @type {{ tool: string }} */ r) => r.tool === tool);

addTidyTask(async function test_open_with_read_gives_the_overview_of_the_page_it_loaded() {
  await mcp(true);
  const c = await agentClient();
  // Asked once for the open, then once for the read: the read is a read of the page.
  const id = c.request("agent-open", { url: OUTLINE, read: true });
  const open = await question();
  Assert.equal(open.tool, "vimma_open", "the open asks first");
  AgentGate.answer(open.id, { kind: "once" });
  const read = await question();
  Assert.equal(read.tool, "vimma_read_page", "then the read asks as vimma_read_page");
  Assert.equal(read.what.url, OUTLINE, "naming the page the open loaded");
  AgentGate.answer(read.id, { kind: "once" });
  const r = await checked(c, id, "agent-open");
  Assert.ok(r.ok, `the open runs: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.read?.part?.kind, "overview", "with the page's overview");
  Assert.equal(r.result.read?.url, OUTLINE, "of the page it loaded");
  const text = inside(r.result.read);
  Assert.ok(text.includes("Outline (5 sections, lengths in characters):"), "its outline");
  Assert.ok(text.includes("Oat drinks are made from oats"), "and its opening text");
  Assert.ok(!text.includes("typed@example.com"), "and no field value");
  Assert.ok(!("url" in r.result) && !("elements" in r.result), "and no list, as not asked");
  const tab = agentTabs().find((t) => idOf(t) === r.result.tab);
  Assert.ok(tab?.hidden, "the new tab stays in the background");

  // Under a grant, with its list too: one call, both answers, no question.
  const id2 = c.request("agent-elements", { tab: r.result.tab });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: 15 });
  Assert.ok((await c.response(id2)).ok, "a list makes the grant");
  const both = await checked(
    c,
    c.request("agent-open", { url: SHOP, tab: r.result.tab, elements: true, read: true }),
    "agent-open",
  );
  Assert.ok(both.ok, "an open with a list and a read runs under the grant");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.ok(both.result.elements?.includes("Lisää ostoskoriin"), "its list");
  Assert.equal(both.result.read?.url, SHOP, "and the overview of the same page");
  Assert.equal(rows("vimma_read_page")[0]?.outcome, "grant", "the read has its own log row");
});

addTidyTask(async function test_a_read_after_a_click_that_left_the_site_asks_of_the_new_page() {
  await mcp(true);
  const tab = await openAgentTab();
  // A button whose own script takes the tab to another site: the click is no link, so it runs.
  await SpecialPowers.spawn(tab.linkedBrowser, [ELSEWHERE], (to) => {
    const b = content.document.createElement("button");
    b.textContent = "Leave";
    b.addEventListener("click", () => content.location.assign(to));
    content.document.body.prepend(b);
  });
  const c = await agentClient();
  const by = await labels(c, tab, false);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by.Leave, read: true });
  const click = await question();
  Assert.equal(click.tool, "vimma_activate", "the click asks first");
  AgentGate.answer(click.id, { kind: "once" });
  const read = await question();
  Assert.equal(read.tool, "vimma_read_page", "then the read asks");
  Assert.equal(read.what.url, ELSEWHERE, "naming the other site's page, not the one clicked on");
  AgentGate.answer(read.id, { kind: "deny" });
  const r = await checked(c, id, "agent-activate");
  Assert.ok(r.ok, "a no to the read leaves the click done");
  Assert.equal(r.result.navigated, true, "a page loaded");
  Assert.equal(r.result.url, ELSEWHERE, "on the other site");
  Assert.equal(r.result.unread, "denied", "and says it was not read");
  Assert.ok(!("read" in r.result), "with nothing of its text");
  Assert.equal(rows("vimma_read_page")[0]?.outcome, "user", "the read's no is logged");

  // Under a grant the read of the other site's page runs, as vimma_read_page would.
  await SpecialPowers.spawn(tab.linkedBrowser, [OUTLINE], async (to) => {
    content.location.assign(to);
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, OUTLINE);
  await SpecialPowers.spawn(tab.linkedBrowser, [ELSEWHERE], (to) => {
    const b = content.document.createElement("button");
    b.textContent = "Leave";
    b.addEventListener("click", () => content.location.assign(to));
    content.document.body.prepend(b);
  });
  const granted = await labels(c, tab, true);
  const g = await checked(
    c,
    c.request("agent-activate", { tab: idOf(tab), label: granted.Leave, read: true }),
    "agent-activate",
  );
  Assert.ok(g.ok, "the click runs under the grant");
  Assert.equal(g.result.read?.url, ELSEWHERE, "and reads the page it led to");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
});

addTidyTask(async function test_fill_with_read_reads_the_page_after_the_fill() {
  await mcp(true);
  const tab = await openAgentTab(FILL);
  const c = await agentClient();
  const by = await labels(c, tab);
  const r = await checked(
    c,
    c.request("agent-fill", {
      tab: idOf(tab),
      fields: [{ label: by.Bio, value: "oat drink" }],
      read: true,
    }),
    "agent-fill",
  );
  Assert.ok(r.ok, `the fill runs: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.filled, 1, "the field was filled");
  Assert.equal(r.result.read?.url, FILL, "and the page is read after it");
  Assert.ok(!inside(r.result.read).includes("oat drink"), "with no value the agent typed");
});

// mcp-checkpoints C1: a click that may pay asks every time, also under a grant; its read comes
// only after that answer, never while the question waits, and a no reads nothing.
addTidyTask(async function test_a_read_never_outruns_a_checkpoint() {
  await mcp(true);
  const tab = await openAgentTab(SHOP);
  const c = await agentClient();
  const by = await labels(c, tab);
  const reads = rows("vimma_read_page").length;
  let id = c.request("agent-activate", {
    tab: idOf(tab),
    label: by["Vahvista tilaus"],
    read: true,
  });
  let q = await question();
  Assert.equal(q.tool, "vimma_activate", "the click that may pay asks under the grant");
  Assert.ok(q.what.pay, "as a payment");
  // Another call of the connection runs to its end meanwhile: a read could have run ahead.
  Assert.ok((await c.call("agent-tabs", {})).ok, "the connection goes on while the click waits");
  Assert.equal(rows("vimma_read_page").length, reads, "nothing is read while it waits");
  Assert.equal(AgentGate.waiting.length, 1, "and no read is asked");
  AgentGate.answer(q.id, { kind: "deny" });
  const no = await c.response(id);
  Assert.equal(no.error?.reason, "user", "a no denies the click");
  Assert.equal(rows("vimma_read_page").length, reads, "and nothing is read");

  id = c.request("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"], read: true });
  q = await question();
  AgentGate.answer(q.id, { kind: "once" });
  const yes = await checked(c, id, "agent-activate");
  Assert.ok(yes.ok, "a yes runs the click");
  Assert.equal(yes.result.read?.part?.kind, "overview", "and then the page is read");
  Assert.equal(rows("vimma_read_page").length, reads + 1, "once, after the answer");
});

// security.md M8: the read's yes stands only for the page it named; one that moved on while the
// read was asked is not read.
addTidyTask(async function test_a_page_that_moves_on_during_the_reads_question_is_not_read() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab, false);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Add to list"], read: true });
  AgentGate.answer((await question()).id, { kind: "once" });
  const read = await question();
  Assert.equal(read.tool, "vimma_read_page", "the read asks");
  const moved = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  await SpecialPowers.spawn(tab.linkedBrowser, [PAGE], (to) => content.location.assign(to));
  await moved;
  AgentGate.answer(read.id, { kind: "once" });
  const r = await checked(c, id, "agent-activate");
  Assert.ok(r.ok, "the click stands");
  Assert.equal(r.result.unread, "changed", "the page that moved on is not read");
  Assert.ok(!("read" in r.result), "nothing of either page's text comes back");
});

addTidyTask(async function test_read_is_a_boolean_of_the_steps_that_change_a_page() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  for (const [command, args] of /** @type {[string, Record<string, unknown>][]} */ ([
    ["agent-open", { url: OUTLINE, read: "yes" }],
    ["agent-activate", { tab: idOf(tab), label: "a", read: 1 }],
    ["agent-hover", { tab: idOf(tab), label: "a", read: true }],
    ["agent-elements", { tab: idOf(tab), read: true }],
    ["agent-open", { url: OUTLINE, read: true, hrefs: false }],
  ])) {
    const r = await c.call(command, args);
    Assert.equal(r.ok, false, `${command} ${JSON.stringify(args)} is refused`);
    Assert.equal(AgentGate.waiting.length, 0, "before anything is asked");
  }
});

// A step's read asks nothing for a call the agent withdrew: neither once its question waits
// (MCP's notifications/cancelled) nor before it was asked, while the step's page loaded.
addTidyTask(async function test_a_withdrawn_call_reads_nothing() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab, false);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Add to list"], read: true });
  AgentGate.answer((await question()).id, { kind: "once" });
  const read = await question();
  Assert.equal(read.tool, "vimma_read_page", "the read asks");
  const withdrawn = await c.call("agent-cancel", { id });
  Assert.equal(withdrawn.result?.cancelled, true, "its question is withdrawn");
  const r = await c.response(id);
  Assert.equal(r.error?.reason, "cancelled", "and the call ends as withdrawn");
  Assert.equal(AgentGate.waiting.length, 0, "with no question left");

  // Withdrawn while the open's page still loads: no read is asked when it has loaded.
  const reads = rows("vimma_read_page").length;
  const slow = `${DIR}file_vimma_agent_slow.sjs?wait=3000`;
  const open = c.request("agent-open", { url: slow, tab: idOf(tab), read: true });
  AgentGate.answer((await question()).id, { kind: "once" });
  await until(() => AgentGate.waiting.length === 0, "the open's question is answered");
  const early = await c.call("agent-cancel", { id: open });
  Assert.equal(early.result?.cancelled, false, "no question waits to withdraw");
  const o = await c.response(open);
  Assert.equal(o.error?.reason, "cancelled", "the open ends as withdrawn once its page loaded");
  Assert.equal(AgentGate.waiting.length, 0, "without asking for the read");
  Assert.equal(rows("vimma_read_page").length, reads, "and nothing was read");
});
