/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-one-question.md behaviours 5 to 7, decisions 3, 4, 6 and 10 (security.md
// M111, M112, M116). An agent never pays: a payment step, a click, key, follow or submitting fill on a
// page that shows a payment card field in any frame, or on a control with pay words while the
// page states a total, is refused for every agent, with or without a grant, before anything is
// asked, and the tab is handed to the user: `▲` in the tab line, a notice, a line that switches
// the view only on `y`, a status bar count, and a lock on the agents' acting calls there until
// the user has been there. Pay words with no card field and no total are an ordinary click. A
// send whose form holds a password, card number, one-time code or file the user entered is
// refused and handed over the same way. Under a grant, vimma_show is a hand-off that locks
// nothing (behaviour 8).

/* global contextOf, waitUntil, shownNoticeText, question, focusContent -- from head.js */

"use strict";

/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentHandoff } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/agent-handoff.mjs",
);
const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { MCP_ENABLED_PREF, McpHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { HANDED_TAB, payRefusal, secretRefusal } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-handoff.mjs",
);
const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOP = `${DIR}file_vimma_agent_shop.html`;
const CHECKOUT = `${DIR}file_vimma_agent_checkout.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const PLACE_ORDER = `${DIR}file_vimma_agent_place_order.html`;
const ORDER_FORM = `${DIR}file_vimma_agent_order_form.html`;
const SECRET_FORM = `${DIR}file_vimma_agent_secret_form.html`;
const ARMING = "security.dialog_enable_delay";

add_setup(async () => {
  // Conversations are stored, encrypted with OSKeyStore: under a test label, never the user's.
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
});

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  Services.prefs.clearUserPref(ARMING);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = SHOP) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask). */
async function putBack() {
  // head.js's mode for the next task (agent-one-question decision 9).
  McpHost._askForTests = "sends";
  for (const c of clients.splice(0)) c.close();
  AgentChat.stopAll();
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(ARMING);
  await mcp(false);
}

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** An agent connection, after its agent-hello. */
const agentClient = (name = "claude-code") => connectAgent(name, { track: clients });

/**
 * The list's elements by what they say; the first list of the connection is answered with a
 * grant of 15 minutes, unless `grant` is false, when it is answered once.
 */
async function labels(c: Client, tab: MozTabbrowserTab, { grant = true } = {}) {
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  if (!AgentGate.grants().length) {
    AgentGate.answer(
      (await question()).id,
      grant ? { kind: "grant", minutes: 15 } : { kind: "once" },
    );
  }
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/** What the page counted of the clicks. */
const clicked = (target: MozTabbrowserTab | BrowsingContext) =>
  SpecialPowers.spawn("linkedBrowser" in target ? target.linkedBrowser : target, [], () =>
    [...content.document.querySelectorAll("#log li")].map((li) => li.textContent),
  );

/** The grant's end, which no hand-off may move. */
const grantEnd = () => AgentGate.grants()[0]?.until;

/** The status bar's agent segment. */
const segment = () =>
  document.querySelector('#vimma-statusbar [data-segment="agent"]')?.textContent ?? null;

/** The hand-off line, while open. */
const promptLine = () => document.getElementById("vimma-agent-prompt") as HTMLElement | null;
const lineOpen = () => !!promptLine() && !(promptLine() as HTMLElement).hidden;
const lineText = () => promptLine()?.querySelector(".vimma-agent-prompt-text")?.textContent ?? "";
const hintText = () => {
  const hint = promptLine()?.querySelector(".vimma-agent-prompt-hint") as HTMLElement | null;
  return hint && !hint.hidden ? hint.textContent : "";
};

addTidyTask(async function test_a_pay_button_is_refused_and_the_tab_handed_over() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const until0 = grantEnd();
  Assert.ok(until0, "a grant is in force");
  // A type=submit button outside any form, with pay words, after the total the page states.
  const label = by["Vahvista tilaus"];
  const r = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.ok(!r.ok, "the click is refused");
  Assert.equal(r.error?.code, "failed", "as a refusal with its next step");
  Assert.equal(
    r.error?.message,
    payRefusal({ label, site: "example.com" }),
    "naming the agent's label and the site, never the page's words",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
  Assert.equal(grantEnd(), until0, "the grant stays as it was");
  Assert.equal(AgentGate.log[0].outcome, "payment", ":mcp log: refused (a payment)");
  await waitUntil(
    () =>
      shownNoticeText() ===
      'claude-code stopped before paying on example.com: "Vahvista tilaus" · the page says ' +
        '"Yhteensä 42,90 €" · the tab is yours to finish',
    "the notice says what stopped, where, and the total",
  );
  Assert.ok(AgentHandoff.marked(tab), "the tab is marked for the user");
  await waitUntil(() => segment() === "▲ agent 1 for you", "the status bar counts it");
  // Reads go on; the agent's acting calls in that tab are refused until the user was there.
  Assert.ok((await c.call("agent-read", { tab: idOf(tab) })).ok, "a read runs");
  const again = await c.call("agent-activate", { tab: idOf(tab), label: by["Lisää ostoskoriin"] });
  Assert.equal(again.error?.message, HANDED_TAB, "a click in the handed tab is refused");
  Assert.equal(AgentGate.log[0].outcome, "handed", ":mcp log: refused (handed)");
  Assert.deepEqual(await clicked(tab), [], "and not clicked");
  Assert.equal(AgentHandoff.lines().length, 1, "one hand-off, announced once");
});

// docs/specs/agent-one-question.md decision 4 and the measurement it cites: a "Place Order"
// that only opens the order form, on a cart that states no total, is an ordinary click; the
// order form's card field then makes its "Purchase" a payment step, while other fields fill.
addTidyTask(async function test_place_order_with_no_card_field_and_no_total_runs() {
  await mcp(true);
  const tab = await openAgentTab(PLACE_ORDER);
  const c = await agentClient();
  let by = await labels(c, tab);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Place Order"] });
  Assert.ok(r.ok, `Place Order runs under the grant: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.deepEqual(await clicked(tab), ["place"], "and opened the order form");
  by = await labels(c, tab);
  const fill = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Name, value: "Test User" }],
  });
  Assert.ok(fill.ok, `a field beside the card field fills: ${JSON.stringify(fill.error)}`);
  const pay = await c.call("agent-activate", { tab: idOf(tab), label: by.Purchase });
  Assert.equal(
    pay.error?.message,
    payRefusal({ label: by.Purchase, site: "example.com" }),
    "Purchase beside a card field is refused",
  );
  Assert.deepEqual(await clicked(tab), ["place"], "and not clicked");
});

// Review of M111: a one-click page that states its total below the button still states one, and
// the button is refused (agent-one-question decision 4: "the page states a total").
addTidyTask(async function test_a_total_after_the_button_still_makes_a_payment_step() {
  await mcp(true);
  const tab = await openAgentTab(PAGE);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const button = d.createElement("button");
    button.type = "button";
    button.textContent = "Place order";
    button.addEventListener("click", () => (d.title = "ordered"));
    const total = d.createElement("p");
    total.textContent = "Order total: 12,90 €";
    d.body.append(button, total);
  });
  const c = await agentClient();
  const by = await labels(c, tab);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Place order"] });
  Assert.equal(
    r.error?.message,
    payRefusal({ label: by["Place order"], site: "example.com" }),
    "refused as a payment step",
  );
  Assert.notEqual(tab.linkedBrowser.contentTitle, "ordered", "and not clicked");
});

// The measurement's second false match: a test order form's "Submit order" sends text and pays
// nothing; it asks as a form that sends text (mcp-consequence K2), never as a payment.
addTidyTask(async function test_a_submit_order_form_asks_as_a_form_not_a_payment() {
  await mcp(true);
  const tab = await openAgentTab(ORDER_FORM);
  const c = await agentClient();
  const by = await labels(c, tab);
  const fill = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.custname, value: "Test User" }],
  });
  Assert.ok(fill.ok, `the name fills: ${JSON.stringify(fill.error)} ${JSON.stringify(by)}`);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Submit order"] });
  const q = await question();
  Assert.ok(q.what.submit, "the send asks as a form");
  Assert.ok(!("pay" in q.what), "not as a payment");
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, "the yes sends it");
  await waitUntil(
    () => String(tab.linkedBrowser.currentURI.spec).includes("custname=Test+User"),
    "the echo page got the form",
  );
  Assert.ok(!AgentHandoff.marked(tab), "and nothing was handed over");
});

addTidyTask(async function test_card_fields_refuse_a_click_and_allow_a_fill() {
  await mcp(true);
  const tab = await openAgentTab(CHECKOUT);
  // The payment provider's frame of another site has loaded its card field.
  await waitUntil(
    () =>
      contextOf(tab.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.host ===
      "example.org",
    "the provider's frame loaded",
  );
  const c = await agentClient();
  const by = await labels(c, tab);
  const fill = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Coupon, value: "WINTER" }],
  });
  Assert.ok(fill.ok, "a field that is not a card field fills");
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Apply coupon"] });
  Assert.equal(
    r.error?.message,
    payRefusal({ label: by["Apply coupon"], site: "example.com" }),
    "a button with no pay words is refused where a card field shows",
  );
  Assert.deepEqual(await clicked(tab), [], "and not clicked");
  await waitUntil(
    () =>
      shownNoticeText() ===
      'claude-code stopped before paying on example.com: "Apply coupon" · the page says ' +
        '"Order total: 42.90 EUR" · the tab is yours to finish',
    "the notice quotes the button and the total",
  );
});

// A payment provider's hosted frame takes the money: the refusal and the notice name its site,
// then the tab's.
addTidyTask(async function test_a_pay_button_in_a_cross_site_frame_names_the_frames_site() {
  await mcp(true);
  const tab = await openAgentTab(`${CHECKOUT}?frame=hosted_pay`);
  const frame = () => contextOf(tab.linkedBrowser).children[0];
  await waitUntil(
    () => !!frame()?.currentWindowGlobal?.documentURI?.spec.endsWith("hosted_pay.html"),
    "the provider's frame loaded",
  );
  const c = await agentClient();
  const by = await labels(c, tab);
  const label = by["Pay 42.90 EUR"];
  const r = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(
    r.error?.message,
    payRefusal({ label, site: "example.org", top: "example.com" }),
    "the frame's site, then the tab's",
  );
  await waitUntil(
    () =>
      shownNoticeText() ===
      'claude-code stopped before paying on example.org (in example.com): "Pay 42.90 EUR" · ' +
        'the page says "Total 42.90 EUR" · the tab is yours to finish',
    "the notice names both",
  );
  Assert.deepEqual(await clicked(frame()), [], "nothing was clicked in the frame");
});

addTidyTask(async function test_a_key_that_pays_is_refused() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const keys = `f${by["Maksa nyt"]}`;
  const r = await c.call("agent-keys", { tab: idOf(tab), keys });
  Assert.equal(
    r.error?.message,
    payRefusal({ keys, site: "example.com" }),
    "a follow of a pay link after the total is refused before anything is asked",
  );
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(String(tab.linkedBrowser.currentURI.spec), SHOP, "nothing loaded");
  // On a page with card fields, H acts there: the keys stand in for a button.
  const card = await openAgentTab(CHECKOUT);
  await waitUntil(
    () =>
      contextOf(card.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.host ===
      "example.org",
    "the provider's frame loaded",
  );
  const h = await c.call("agent-keys", { tab: idOf(card), keys: "H" });
  Assert.equal(h.error?.message, payRefusal({ keys: "H", site: "example.com" }), "H is refused");
  Assert.equal(AgentHandoff.waiting().length, 2, "both tabs wait for the user");
});

// A later step of the call that pays stops the call there; the steps before it ran.
addTidyTask(async function test_a_later_key_step_that_pays_stops_the_call() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  await labels(c, tab);
  for (const url of [CHECKOUT, PAGE]) {
    BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  }
  // The first H, from a page with nothing to pay, runs; the second, on the checkout, is refused.
  const r = await c.call("agent-keys", { tab: idOf(tab), keys: "H H" });
  Assert.ok(r.ok, `the call answers: ${JSON.stringify(r.error)}`);
  Assert.ok(r.result.steps[0].ok, "the first H ran");
  Assert.ok(!r.result.steps[1].ok, "the second did not");
  Assert.equal(r.result.stopped, "payment", "stopped at a payment");
  Assert.equal(String(tab.linkedBrowser.currentURI.spec), CHECKOUT, "on the checkout");
  Assert.ok(AgentHandoff.marked(tab), "which is handed to the user");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
});

// The line opens where questions open, and only y changes the view; ctrl+b shift+a opens it
// again while the tab waits.
addTidyTask(async function test_the_handover_line_switches_only_on_y() {
  Services.prefs.setIntPref(ARMING, 200);
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  await focusContent(gBrowser.selectedBrowser);
  await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  await waitUntil(lineOpen, "the hand-off line opens by itself");
  Assert.equal(
    lineText(),
    '▲ claude-code left you a payment: 1 "Ostoskori · Kauppa" example.com',
    "it names the agent and the tab",
  );
  await waitUntil(() => hintText() === "y go to the tab · n later", "armed, with y and n only");
  for (const key of ["a", "x", "j"]) EventUtils.synthesizeKey(key);
  await new Promise((r) => setTimeout(r, 100));
  Assert.ok(lineOpen(), "other keys do nothing");
  Assert.equal(ww().model.active, mainId(), "and the view stays");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !lineOpen(), "n closes the line");
  Assert.equal(ww().model.active, mainId(), "the view stays");
  Assert.ok(AgentHandoff.marked(tab), "the tab still waits");
  Assert.ok(AgentGate.grants().length, "the grant stays");
  // ctrl+b shift+a opens the waiting hand-off's line, and ends no grant.
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await waitUntil(lineOpen, "ctrl+b shift+a opens it again");
  Assert.ok(AgentGate.grants().length, "and ends no grant");
  await waitUntil(() => hintText() !== "", "armed");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => ww().model.active !== mainId(), "y shows the agent workspace");
  Assert.equal(gBrowser.selectedTab, tab, "with the handed-over tab selected");
  await waitUntil(() => !AgentHandoff.marked(tab), "the mark goes once the user is there");
  await waitUntil(() => segment() !== "▲ agent 1 for you", "and the count");
});

// M112: the line holds no question back. A question that comes while it is open takes its
// place, and the line comes back once nothing waits.
addTidyTask(async function test_a_question_that_comes_while_the_line_is_open_takes_its_place() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  await waitUntil(lineOpen, "the line opens");
  AgentGate.revoke();
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  await waitUntil(() => AgentGate.waiting.length === 1, "a question waits");
  await waitUntil(
    () => lineOpen() && !lineText().includes("left you a payment"),
    "the question shows in the line's place",
  );
  AgentGate.answer(AgentGate.waiting[0].id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "and is answered");
  await waitUntil(
    () => lineOpen() && lineText().includes("left you a payment"),
    "the hand-off line comes back",
  );
});

// Review of M112: the one-key stop (M5) never waits on a visit: a second ctrl+b shift+a while
// the hand-off line is open ends the grants.
addTidyTask(async function test_a_second_ctrl_b_shift_a_ends_the_grants_while_a_tab_waits() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  await waitUntil(lineOpen, "the line opens");
  Assert.ok(AgentGate.grants().length, "a grant");
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("A", { shiftKey: true });
  await waitUntil(() => AgentGate.grants().length === 0, "the second press ends the grants");
  Assert.ok(!lineOpen(), "and closes the line");
  Assert.ok(AgentHandoff.marked(tab), "the tab still waits for the user");
});

addTidyTask(
  async function test_a_handed_over_tab_refuses_the_agents_clicks_until_the_user_was_there() {
    await mcp(true);
    const tab = await openAgentTab();
    const c = await agentClient();
    const by = await labels(c, tab);
    await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
    const add = () => c.call("agent-activate", { tab: idOf(tab), label: by["Lisää ostoskoriin"] });
    Assert.equal((await add()).error?.message, HANDED_TAB, "refused while it waits");
    const keys = await c.call("agent-keys", { tab: idOf(tab), keys: "j" });
    Assert.equal(keys.error?.message, HANDED_TAB, "vimma_keys too");
    const open = await c.call("agent-open", { tab: idOf(tab), url: PAGE });
    Assert.equal(open.error?.message, HANDED_TAB, "and a load that takes the page away");
    // A load the user did not see does not end it.
    tab.linkedBrowser.reload();
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SHOP);
    Assert.equal((await add()).error?.message, HANDED_TAB, "a load before the visit keeps it");
    // The user goes there; a page loads while they are there, as a payment's own redirect does.
    Assert.equal(AgentHandoff.go(tab), null, "the user goes to the tab");
    await waitUntil(() => gBrowser.selectedTab === tab, "it is selected");
    Assert.equal((await add()).error?.message, HANDED_TAB, "a visit alone keeps it");
    tab.linkedBrowser.reload();
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SHOP);
    Assert.equal(
      (await add()).error?.message,
      HANDED_TAB,
      "a load while the user is still there keeps it",
    );
    // The user leaves the tab.
    ww().switchTo({ id: mainId() });
    await waitUntil(() => gBrowser.selectedTab !== tab, "the user left");
    const by2 = await labels(c, tab);
    const r = await c.call("agent-activate", { tab: idOf(tab), label: by2["Lisää ostoskoriin"] });
    Assert.ok(
      r.ok,
      `after the visit, a load and the user leaving, the agent acts there again: ${r.error?.message}`,
    );
  },
);

// Review of M112: a hover moves the page under the user too, so a handed tab refuses it.
addTidyTask(async function test_a_handed_over_tab_refuses_a_hover() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  const r = await c.call("agent-hover", { tab: idOf(tab), label: by["Lisää ostoskoriin"] });
  Assert.equal(r.error?.message, HANDED_TAB, "refused while it waits");
});

addTidyTask(async function test_the_end_of_the_grant_ends_the_lock() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  Assert.ok(AgentHandoff.locked(tab), "locked");
  // Another agent's connection, or the same session's after a reconnect, gets a grant: the lock
  // holds while any agent holds one.
  c.close();
  const c2 = await agentClient();
  await labels(c2, tab);
  Assert.ok(AgentGate.grants().length > 0, "a grant again");
  Assert.ok(AgentHandoff.locked(tab), "a new connection's grant keeps the lock");
  AgentGate.revoke();
  Assert.ok(!AgentHandoff.locked(tab), "the end of every grant ends the lock");
  Assert.ok(AgentHandoff.marked(tab), "but the tab still waits for the user");
});

// A window not in front: the desktop notification names no site or amount.
addTidyTask(async function test_the_desktop_notification_names_no_site_or_amount() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const alerts: string[] = [];
  const cid = MockRegistrar.register("@mozilla.org/alerts-service;1", {
    QueryInterface: ChromeUtils.generateQI(["nsIAlertsService"]),
    showAlert(alert: nsIAlertNotification) {
      alerts.push(alert.text);
    },
    showAlertNotification() {},
    closeAlert() {},
  });
  const other = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(other);
  try {
    await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
    await waitUntil(() => alerts.length === 1, "one desktop notification");
    Assert.equal(alerts[0], "claude-code stopped at a payment; the tab waits for you");
  } finally {
    await BrowserTestUtils.closeWindow(other);
    MockRegistrar.unregister(cid);
  }
});

// Behaviour 8 (security.md M19): under a grant, vimma_show asks nothing and returns at once; the
// tab is marked, the status bar counts it, the line offers y and n, and nothing locks the tab.
// The view changes only on the user's y.
addTidyTask(async function test_show_under_a_grant_returns_at_once_and_marks_the_tab() {
  Services.prefs.setIntPref(ARMING, 200);
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  const until0 = grantEnd();
  await focusContent(gBrowser.selectedBrowser);
  const r = await c.call("agent-show", { tab: idOf(tab) });
  Assert.ok(r.ok, "the show runs under the grant");
  Assert.deepEqual(r.result, { handed: true }, "and says the tab is marked, not shown");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.equal(ww().model.active, mainId(), "the view stays");
  Assert.ok(AgentHandoff.marked(tab), "the tab is marked");
  Assert.ok(!AgentHandoff.locked(tab), "and not locked: nothing was refused");
  Assert.equal(grantEnd(), until0, "the grant stays as it was");
  await waitUntil(() => segment() === "▲ agent 1 for you", "the status bar counts it");
  await waitUntil(lineOpen, "the line opens by itself");
  Assert.stringMatches(
    lineText(),
    /^◇ claude-code has a page for you: 1 "Ostoskori · Kauppa" example\.com\/\S+$/,
    "naming the agent, the tab and its address",
  );
  // The agent goes on working in the tab: a click there runs.
  const add = await c.call("agent-activate", { tab: idOf(tab), label: by["Lisää ostoskoriin"] });
  Assert.ok(add.ok, "a click in the marked tab runs");
  // A second show announces nothing new.
  Assert.ok((await c.call("agent-show", { tab: idOf(tab) })).ok, "a second show runs too");
  Assert.equal(AgentHandoff.waiting().length, 1, "and the tab is counted once");
  await waitUntil(() => hintText() === "y go to the tab · n later", "armed, with y and n only");
  for (const key of ["a", "x", "j"]) EventUtils.synthesizeKey(key);
  await new Promise((resolve) => setTimeout(resolve, 100));
  Assert.equal(ww().model.active, mainId(), "other keys change nothing");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => ww().model.active !== mainId(), "y shows the agent workspace");
  Assert.equal(gBrowser.selectedTab, tab, "with the tab selected");
  await waitUntil(() => !AgentHandoff.marked(tab), "the mark goes once the user is there");
});

// Behaviour 8 with behaviour 7: a payment step in a tab marked for a show is still refused, and
// locks the tab; a show in a handed-over tab never lifts its lock.
addTidyTask(async function test_a_show_never_lifts_a_payments_lock() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await labels(c, tab);
  Assert.ok((await c.call("agent-show", { tab: idOf(tab) })).ok, "the show runs");
  Assert.ok(!AgentHandoff.locked(tab), "the show locks nothing");
  const pay = await c.call("agent-activate", { tab: idOf(tab), label: by["Vahvista tilaus"] });
  Assert.equal(pay.error?.code, "failed", "the payment step is refused");
  Assert.ok(AgentHandoff.locked(tab), "and locks the tab");
  Assert.ok((await c.call("agent-show", { tab: idOf(tab) })).ok, "another show runs");
  Assert.ok(AgentHandoff.locked(tab), "and the lock holds");
  Assert.equal(AgentHandoff.what(tab)?.kind, undefined, "the hand-off is the payment's");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

// Review of M19: the line names the page that was shown. Another page the agent loads into the
// tab before the user's visit ends the hand-off, so `y` never goes to a page the line did not
// name; the agent shows it again, judged afresh.
addTidyTask(async function test_a_page_loaded_after_the_show_ends_its_hand_off() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  await labels(c, tab);
  Assert.ok((await c.call("agent-show", { tab: idOf(tab) })).ok, "the show runs");
  Assert.ok(AgentHandoff.marked(tab), "the tab is marked");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  Assert.ok((await c.call("agent-open", { tab: idOf(tab), url: PAGE })).ok, "another page loads");
  await loaded;
  await waitUntil(() => !AgentHandoff.marked(tab), "the mark goes");
  Assert.equal(AgentHandoff.what(tab), null, "and so does the hand-off");
  await waitUntil(() => !lineOpen(), "and its line");
  Assert.ok((await c.call("agent-show", { tab: idOf(tab) })).ok, "a new show runs");
  Assert.equal(AgentHandoff.what(tab)?.title, "Agent fixture", "naming the new page");
});

// Behaviour 8: without a grant a show still asks, and a yes switches the view as before.
addTidyTask(async function test_show_without_a_grant_still_asks() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const id = c.request("agent-show", { tab: idOf(tab) });
  const q = await question();
  Assert.equal(q.tool, "vimma_show", "the show asks");
  Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: 10 }), null, "a cannot answer it");
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.deepEqual(r.result, { shown: true }, "a yes shows the tab");
  Assert.equal(gBrowser.selectedTab, tab, "selected");
  Assert.ok(!AgentHandoff.marked(tab), "and nothing is marked");
  Assert.equal(AgentGate.grants().length, 0, "no grant was made");
});

// Behaviour 8 with builtin-agent-cli-vibe D6 (security.md M119): a show's line waits no longer
// than the question limit of the task that showed it, as that task's questions do.
addTidyTask(async function test_a_show_line_waits_no_longer_than_its_tasks_question_limit() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 120000]] });
  const conv = AgentChat.create({ provider: PROVIDER });
  try {
    await mcp(true);
    const tab = await openAgentTab();
    AgentGate.task(conv.conn, true, { questionMs: 500 });
    AgentHandoff.hand(conv.conn, tab, { site: "example.com", kind: "show", url: SHOP });
    await waitUntil(lineOpen, "the line opens by itself");
    const opened = Date.now();
    await waitUntil(() => !lineOpen(), "the line ends at the task's limit");
    Assert.less(Date.now() - opened, 5000, "at the task's limit, not the ask timeout");
    Assert.ok(AgentHandoff.marked(tab), "the tab stays marked for the user");
  } finally {
    AgentGate.task(conv.conn, false);
    await SpecialPowers.popPrefEnv();
  }
});

// security.md M111: no answer and no grant lets an agent pay.
addTidyTask(async function no_agent_answer_or_grant_runs_a_payment_step() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  // No grant: each call is asked once, and the payment step is refused before its question.
  const by = await labels(c, tab, { grant: false });
  Assert.equal(AgentGate.grants().length, 0, "no grant");
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["→"] });
  const r = await c.response(id);
  Assert.equal(r.error?.code, "failed", "refused");
  Assert.equal(AgentGate.waiting.length, 0, "with no question to answer");
  Assert.deepEqual(await clicked(tab), [], "nothing was clicked");
});

// docs/specs/agent-one-question.md decision 13: Vimma's own agent is refused a payment too.
addTidyTask(async function test_the_built_in_agent_is_refused_a_payment_too() {
  const conv = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    conv.id,
    script([
      { call: "vimma_open", args: { url: SHOP, elements: true } },
      { call: "vimma_activate", args: { tab: "$tab", label: "$label:Vahvista tilaus" } },
      { reply: "done" },
    ]),
  );
  const result = await AgentChat.done(conv.id);
  const tool = result.messages.filter((m) => m.role === "tool").flatMap((m) => m.results);
  const said = tool[1]?.content.map((x) => (x.type === "text" ? x.text : "")).join("") ?? "";
  Assert.ok(
    said.includes("is a payment step, and Vimma never lets an agent pay"),
    `the model read the refusal: ${said}`,
  );
  Assert.equal(
    AgentGate.waiting.filter((q) => q.conn === conv.conn).length,
    0,
    "nothing was asked",
  );
  const shop = agentTabs().find((t) => String(t.linkedBrowser.currentURI.spec) === SHOP);
  Assert.ok(shop && AgentHandoff.marked(shop), "the tab is handed to the user");
  Assert.deepEqual(await clicked(shop as MozTabbrowserTab), [], "nothing was clicked");
});

/** Set the sign-in form's password, and a chosen file, as the user would. */
const enter = (tab: MozTabbrowserTab, { pw = "", file = false } = {}) =>
  SpecialPowers.spawn(tab.linkedBrowser, [pw, file], (value: string, withFile: boolean) => {
    const d = content.document;
    (d.getElementById("pw") as HTMLInputElement).value = value;
    if (withFile) {
      const dt = new content.DataTransfer();
      dt.items.add(new content.File(["photo"], "me.png", { type: "image/png" }));
      (d.getElementById("photo") as HTMLInputElement).files = dt.files;
    }
  });

/** The sign-in form's email, as the page holds it. */
const emailValue = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => (content.document.getElementById("email") as HTMLInputElement).value,
  );

// docs/specs/agent-one-question.md behaviour 6, decision 6 (security.md M116): a click, an Enter
// or a fill that would send a form holding a password the user typed is refused for every agent,
// under a grant too, before anything is asked, and the tab is handed to the user.
addTidyTask(async function test_a_form_with_a_typed_password_is_handed_over() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  await enter(tab, { pw: "hunter2-typed" });
  const c = await agentClient();
  const by = await labels(c, tab);
  await focusContent(gBrowser.selectedBrowser);
  const until0 = grantEnd();
  Assert.ok(until0, "a grant is in force");
  const label = by["Log in"];
  const r = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(
    r.error?.message,
    secretRefusal({ label, site: "example.com", kind: "secret" }),
    "the click is refused, naming the agent's label and the site",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was sent");
  Assert.equal(grantEnd(), until0, "the grant stays as it was");
  Assert.equal(AgentGate.log[0].outcome, "secret", ":mcp log: refused (a form only you can send)");
  await waitUntil(
    () =>
      shownNoticeText() ===
      "claude-code stopped before sending a password, card number or one-time code on " +
        'example.com: "Log in" · the tab is yours to finish',
    "the notice says what stopped and where",
  );
  Assert.ok(AgentHandoff.marked(tab), "the tab is marked for the user");
  await waitUntil(() => segment() === "▲ agent 1 for you", "the status bar counts it");
  await waitUntil(
    () => lineText() === '▲ claude-code left you a form to send: 1 "Sign in · Example" example.com',
    "the line says a form waits for the user",
  );
  await waitUntil(() => hintText() === "y go to the tab · n later", "and offers y and n only");
  const told = JSON.stringify([r, AgentGate.log, AgentHandoff.what(tab)]);
  Assert.ok(!told.includes("hunter2"), "the password's value is read nowhere");
  const again = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(again.error?.message, HANDED_TAB, "a second try in the handed tab is refused");

  // Enter in a field of such a form, and a fill that would submit it, are refused the same way.
  const tab2 = await openAgentTab(SECRET_FORM);
  await enter(tab2, { pw: "hunter2-typed" });
  const by2 = await labels(c, tab2);
  const press = await c.call("agent-press", { tab: idOf(tab2), label: by2.email, key: "Enter" });
  Assert.equal(
    press.error?.message,
    secretRefusal({ label: by2.email, site: "example.com", kind: "secret" }),
    "Enter that would send it is refused",
  );
  Assert.deepEqual(await clicked(tab2), [], "nothing was sent");
  const tab3 = await openAgentTab(SECRET_FORM);
  await enter(tab3, { pw: "hunter2-typed" });
  const by3 = await labels(c, tab3);
  const fill = await c.call("agent-fill", {
    tab: idOf(tab3),
    fields: [{ label: by3.email, value: "ada@example.com" }],
    submit: true,
  });
  Assert.equal(
    fill.error?.message,
    secretRefusal({ label: by3.email, site: "example.com", kind: "secret" }),
    "a fill that would send it is refused",
  );
  Assert.equal(await emailValue(tab3), "", "and sets no field");
  Assert.deepEqual(await clicked(tab3), [], "nothing was sent");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked at all");
});

// Behaviour 6: a file picked in the page's file field is for the user to send, and no answer
// lets an agent send it.
addTidyTask(async function test_a_chosen_file_is_handed_over_without_a_grant_too() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  await enter(tab, { file: true });
  const c = await agentClient();
  const by = await labels(c, tab, { grant: false });
  Assert.equal(AgentGate.grants().length, 0, "no grant");
  const label = by["Log in"];
  const r = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(
    r.error?.message,
    secretRefusal({ label, site: "example.com", kind: "file" }),
    "the click is refused before it is asked",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was sent");
  await waitUntil(
    () =>
      shownNoticeText() ===
      'claude-code stopped before sending a file on example.com: "Log in" · the tab is yours to finish',
    "the notice names a file",
  );
  Assert.ok(AgentHandoff.marked(tab), "the tab is marked for the user");
});

// Decision 6: an empty password field is no secret to hand over; the form asks as it did.
addTidyTask(async function test_an_empty_password_field_asks_as_before() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  const c = await agentClient();
  const by = await labels(c, tab);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Log in"] });
  const q = await question();
  Assert.deepEqual(
    q.what.sent?.fields,
    [
      { name: "email", value: "" },
      { name: "password", secret: true },
      { name: "photo", file: true },
    ],
    "the question lists the form, with no secret in it",
  );
  Assert.ok(!AgentHandoff.marked(tab), "and nothing is handed over");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.ok(!(await c.response(id)).ok, "denied");
});

// Review of M116: a password entered while the question waited is never sent by the yes.
addTidyTask(async function test_a_password_entered_after_the_question_is_not_sent() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  const c = await agentClient();
  const by = await labels(c, tab, { grant: false });
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Log in"] });
  const q = await question();
  await enter(tab, { pw: "hunter2-late" });
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(!r.ok, `the click does not run: ${JSON.stringify(r.error)}`);
  Assert.deepEqual(await clicked(tab), [], "nothing was sent");
});

// Review of M116: a password past the 64 fields a form's list shows is still seen.
addTidyTask(async function test_a_password_after_many_fields_is_handed_over() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const form = d.getElementById("signin") as HTMLFormElement;
    for (let i = 0; i < 70; i++) {
      const input = d.createElement("input");
      input.type = "text";
      input.name = `extra${i}`;
      input.value = "x";
      input.setAttribute("aria-label", `Extra ${i}`);
      input.style.cssText = "width:4px;height:4px";
      form.prepend(input);
    }
  });
  await enter(tab, { pw: "hunter2-late-in-the-form" });
  const c = await agentClient();
  const by = await labels(c, tab);
  const label = by["Log in"];
  const r = await c.call("agent-activate", { tab: idOf(tab), label });
  Assert.equal(
    r.error?.message,
    secretRefusal({ label, site: "example.com", kind: "secret" }),
    "the click is refused, though the password is past the fields the list holds",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await clicked(tab), [], "nothing was sent");
});

// Review of M116: a button that sends no form, in a form holding the user's password, is how a
// page's script signs in; under a grant it asks every time, showing the password by name only,
// and offers no `a`.
addTidyTask(async function test_a_script_button_beside_a_typed_password_asks_every_time() {
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const button = d.createElement("button");
    button.type = "button";
    button.textContent = "Sign in";
    button.addEventListener("click", () => {
      const li = d.createElement("li");
      li.textContent = "script";
      d.getElementById("log")?.append(li);
    });
    d.getElementById("signin")?.append(button);
  });
  await enter(tab, { pw: "hunter2-typed" });
  const c = await agentClient();
  const by = await labels(c, tab);
  Assert.ok(AgentGate.grants().length, "a grant is in force");
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Sign in"] });
  const q = await question();
  Assert.deepEqual(
    q.what.typed?.fields,
    [{ name: "password", secret: true, filled: true }],
    "the question names the password, never its value",
  );
  Assert.ok(!q.what.here, "and offers no a always here");
  Assert.ok(!JSON.stringify(q.what).includes("hunter2"), "the value is read nowhere");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.ok(!(await c.response(id)).ok, "denied");
  Assert.deepEqual(await clicked(tab), [], "and not clicked");
});
addTidyTask(async function test_a_script_button_beside_a_typed_password_asks_in_the_mode_start() {
  // agent-one-question behaviour 3 leaves this question in the mode `start` too (M116).
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(SECRET_FORM);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const button = d.createElement("button");
    button.type = "button";
    button.textContent = "Sign in";
    button.addEventListener("click", () => {
      const li = d.createElement("li");
      li.textContent = "script";
      d.getElementById("log")?.append(li);
    });
    d.getElementById("signin")?.append(button);
  });
  await enter(tab, { pw: "hunter2-typed" });
  const c = await agentClient();
  const by = await labels(c, tab);
  Assert.ok(AgentGate.grants().length, "a grant is in force");
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Sign in"] });
  const q = await question();
  Assert.deepEqual(
    q.what.typed?.fields,
    [{ name: "password", secret: true, filled: true }],
    "the question names the password, never its value",
  );
  Assert.ok(!q.what.here, "and offers no a always here");
  Assert.ok(!JSON.stringify(q.what).includes("hunter2"), "the value is read nowhere");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.ok(!(await c.response(id)).ok, "denied");
  Assert.deepEqual(await clicked(tab), [], "and not clicked");
});
