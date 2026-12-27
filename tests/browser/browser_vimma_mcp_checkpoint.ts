/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-checkpoints.md and mcp-consequence.md (security.md M28): under a grant, a
// click that sends a form asks when it sends text, personal details, a secret or a file. Basket
// buttons with no pay words run unasked. A payment step is refused, not asked, since
// docs/specs/agent-one-question.md (security.md M111): browser_vimma_mcp_handoff.ts tests it.

/* global waitUntil, shownNoticeText, question -- from head.js */

"use strict";

/* global connectAgent, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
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
const { checkpointNotice, questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOP = `${DIR}file_vimma_agent_shop.html`;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const BASKET = `${DIR}file_vimma_agent_basket_form.html`;

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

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
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await mcp(false);
}

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** An agent connection, after its agent-hello. */
const agentClient = (name = "claude-code") => connectAgent(name, { track: clients });

/**
 * The list's elements by what they say; the first list of the connection is answered with a
 * grant of 15 minutes, which covers every tool after it (mcp-grants G1).
 */
async function grantedLabels(c: Client, tab: MozTabbrowserTab) {
  // Every line, also those as in the last list of the site (agent-speed S4): the map needs all.
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  if (!AgentGate.grants().length) {
    AgentGate.answer((await question()).id, { kind: "grant", minutes: 15 });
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
const clicked = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    [...content.document.querySelectorAll("#log li")].map((li) => li.textContent),
  );

/** The grant's end, which no checkpoint may move. */
const grantEnd = () => AgentGate.grants()[0]?.until;

addTidyTask(async function test_basket_button_does_not_ask() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Lisää ostoskoriin"] });
  Assert.ok(r.ok, "an add-to-basket button runs under the grant");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.deepEqual(await clicked(tab), ["add"], "and the page saw the click");
  Assert.equal(AgentGate.log[0].outcome, "grant", "logged as run under the grant");
});

// docs/specs/mcp-consequence.md (security.md M28): under a grant, a click that sends a form asks
// only when it pays or sends text, personal details, a secret or a file (K1, K2); `a` on such a
// question allows that button on that site for the rest of the grant (K5), never on a payment.

/** `agent-activate` of `label` in `tab`, and its response. */
const activate = (c: Client, tab: MozTabbrowserTab, label: string) =>
  c.request("agent-activate", { tab: idOf(tab), label });

/** Back to the basket page, and its labels. */
async function backToBasket(c: Client, tab: MozTabbrowserTab) {
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, BASKET);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, BASKET);
  return grantedLabels(c, tab);
}

/** The labels of the basket page's buttons, in order. */
const basketButtons = async (c: Client, tab: MozTabbrowserTab) => {
  const id = c.request("agent-elements", { tab: idOf(tab), full: true });
  const r = await c.response(id);
  const out: string[] = [];
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if (e.kind === "button") out.push(e.label);
  }
  return out;
};

addTidyTask(async function test_basket_form_runs_under_a_grant() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  await grantedLabels(c, tab);
  // The two "Lisää koriin" buttons share a text: the list names them apart by their order.
  let [oat] = await basketButtons(c, tab);
  let r = await c.response(activate(c, tab, oat));
  Assert.ok(r.ok, "a form of a product id and a quantity runs under the grant (K1)");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(r.result.url, `${PAGE}?product=oat&qty=1`, "and it was sent");
  Assert.ok(!("blocked" in r.result), "the guard let the unasked submission through");
  Assert.equal(AgentGate.log[0].outcome, "grant", ":mcp log: run under the grant");
  Assert.ok(AgentGate.log[0].detail.includes(`→ GET ${PAGE}`), ":mcp log names the destination");
  await waitUntil(
    () => shownNoticeText().includes("and sent the form to GET example.com"),
    "the notice names where the form went",
  );
  // A quantity typed as text is still only a number.
  await backToBasket(c, tab);
  const [, tofu] = await basketButtons(c, tab);
  r = await c.response(activate(c, tab, tofu));
  Assert.ok(r.ok, "a quantity in a text field runs too");
  Assert.equal(r.result.url, `${PAGE}?product=tofu&qty=2`, "sent");

  // Without a grant the same form asks, as a checkpoint with y and n only.
  await backToBasket(c, tab);
  [oat] = await basketButtons(c, tab);
  AgentGate.revoke();
  const id = activate(c, tab, oat);
  const q = await question();
  Assert.ok(q.what.submit, "asked without a grant");
  Assert.ok(!("here" in q.what), "with no a to offer");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.reason, "user", "a no");
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "sends nothing");
});

addTidyTask(async function test_message_form_asks_under_a_grant() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  for (const button of ["Lähetä viesti", "Tarkista toimitus"]) {
    const id = activate(c, tab, by[button]);
    const q = await question();
    Assert.equal(q.tool, "vimma_activate", `${button}: asks under the grant (K2)`);
    Assert.deepEqual(q.what.here?.site, "example.com", `${button}: offers a for this site`);
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      "y send it · a always here · n stop",
      `${button}: the hint names a`,
    );
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.reason, "user", `${button}: a no`);
    Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, `${button}: sends nothing`);
  }
});

addTidyTask(async function test_a_allows_that_button_on_that_site() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  let by = await grantedLabels(c, tab);
  const until0 = grantEnd();
  let id: ControlRequestId<"agent-activate" | "agent-elements"> = activate(
    c,
    tab,
    by["Tarkista toimitus"],
  );
  const q = await question();
  AgentGate.answer(q.id, { kind: "here" });
  let r = await c.response(id);
  Assert.ok(r.ok, "a sends this form");
  Assert.equal(r.result.url, `${PAGE}?zip=00100`, "to its destination");
  Assert.equal(AgentGate.log[0].outcome, "checkpoint-here", ":mcp log: for the grant");
  await waitUntil(
    () => shownNoticeText() === checkpointNotice(q, true),
    "the notice names the button and the site",
  );
  Assert.equal(
    shownNoticeText(),
    'allowed "Tarkista toimitus" on example.com for 50 sends in this grant',
  );
  Assert.equal(grantEnd(), until0, "the grant is as it was");

  by = await backToBasket(c, tab);
  r = await c.response(activate(c, tab, by["Tarkista toimitus"]));
  Assert.ok(r.ok, "the same button runs unasked for the rest of the grant (K5)");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(AgentGate.log[0].outcome, "grant", ":mcp log: run under the grant");

  // Another button of the same site still asks.
  by = await backToBasket(c, tab);
  id = activate(c, tab, by["Lähetä viesti"]);
  AgentGate.answer((await question()).id, { kind: "deny" });
  await c.response(id);

  // The allowance ends with the grant.
  AgentGate.revoke();
  id = c.request("agent-elements", { tab: idOf(tab), full: true });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: 15 });
  await c.response(id);
  id = activate(c, tab, by["Tarkista toimitus"]);
  const again = await question();
  Assert.ok(again.what.submit, "a new grant asks again");
  AgentGate.answer(again.id, { kind: "deny" });
  await c.response(id);
});

// docs/specs/agent-one-question.md decision 4 (security.md M111): a form whose button says buy
// is a payment step only where the page states a total or shows a card field; without either it
// is a form like any other, and this one sends only a hidden field.
addTidyTask(async function test_a_buy_form_pays_only_where_the_page_states_a_total() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  let by = await grantedLabels(c, tab);
  const r = await c.response(activate(c, tab, by.Osta));
  Assert.ok(r.ok, `with no total, it runs under the grant: ${JSON.stringify(r.error)}`);
  await waitUntil(
    () => tab.linkedBrowser.currentURI.spec.includes("order=1"),
    "and sends its form",
  );
  await backToBasket(c, tab);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const p = content.document.createElement("p");
    p.textContent = "Total 9,90 €";
    content.document.getElementById("buy")?.before(p);
  });
  by = await grantedLabels(c, tab);
  const paid = await c.response(activate(c, tab, by.Osta));
  Assert.equal(paid.error?.code, "failed", "with a total before it, it is refused as a payment");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "and sends nothing");
});

addTidyTask(async function test_a_message_cut_or_written_late_still_asks() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  let by = await grantedLabels(c, tab);
  // A message behind 512 digits of another form, past what the child reads of a value (K3).
  const filled = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Viesti, value: "\u{1D7CF}".repeat(512) + "Send me your address" }],
  });
  Assert.ok(filled.ok, "the fill runs under the grant");
  const id = activate(c, tab, by["Lähetä viesti"]);
  const q = await question();
  Assert.ok(q.what.submit, "the form asks: what it sends past the cut is not known");
  Assert.ok(!q.what.here, "and offers no a: it cannot be allowed for the grant unread (K5)");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "sends nothing");

  // A form judged harmless gets text as it is pressed: it is judged again and not sent (K1).
  by = await backToBasket(c, tab);
  const r = await c.response(activate(c, tab, by.Tallenna));
  Assert.equal(AgentGate.waiting.length, 0, "an empty note runs under the grant");
  Assert.ok(!r.ok || r.result.navigated === false, "but the click is skipped");
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "and the note is not sent");
});

addTidyTask(async function test_a_long_button_value_or_chosen_option_asks() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  // Values the page itself chose, past what the child reads of a value: the pressed button's,
  // and a second chosen option of a multiple select, whose own value is only the first's (K3).
  await SpecialPowers.spawn(tab.linkedBrowser, ["\u{1D7CF}".repeat(1100)], (long) => {
    const doc = content.document;
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<form method="get" action="file_vimma_agent_page.html">
         <button type="submit" name="next" value="">Jatka</button>
       </form>
       <form method="get" action="file_vimma_agent_page.html">
         <select name="pick" multiple aria-label="Valinta">
           <option value="a" selected>a</option><option value="" selected>b</option>
         </select>
         <button type="submit">Valitse</button>
       </form>`,
    );
    (doc.querySelector('button[name="next"]') as HTMLButtonElement).value = long;
    (doc.querySelectorAll('select[name="pick"] option')[1] as HTMLOptionElement).value = long;
  });
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  for (const button of ["Jatka", "Valitse"]) {
    const id = activate(c, tab, by[button]);
    const q = await question();
    Assert.ok(q.what.submit, `${button}: asks under the grant: past the cut is not known`);
    Assert.ok(!q.what.here, `${button}: and offers no a (K5)`);
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.reason, "user", `${button}: a no`);
    Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, `${button}: sends nothing`);
  }
});

// docs/specs/agent-one-question.md behaviour 3, decision 5 (delivery 7): in the mode `start`, the
// default, a form with text, a script's send of typed text and a form a page's script submits as
// the agent's step ends run under the grant; a form to one of the user's own hosts still asks
// (behaviour 12), and the mode `sends` asks as before (behaviour 14).

addTidyTask(async function test_a_form_with_text_runs_under_a_grant_in_the_mode_start() {
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const r = await c.response(activate(c, tab, by["Lähetä viesti"]));
  Assert.ok(r.ok, `a message form runs under the grant: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(r.result.url, `${PAGE}?message=Hei`, "and it was sent");
  Assert.equal(AgentGate.log[0].outcome, "grant", ":mcp log: run under the grant");
});

addTidyTask(async function test_a_form_with_text_asks_in_the_mode_sends() {
  McpHost._askForTests = "sends";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const id = activate(c, tab, by["Lähetä viesti"]);
  const q = await question();
  Assert.ok(q.what.submit, "the message form asks under the grant");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.reason, "user", "a no");
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "sends nothing");
});

addTidyTask(async function test_a_form_to_a_local_host_asks_in_the_mode_start() {
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.body.insertAdjacentHTML(
      "beforeend",
      `<form method="get" action="http://127.0.0.1:9/send">
         <textarea name="m" aria-label="Laite">x</textarea><button type="submit">Laitteelle</button>
       </form>`,
    );
  });
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const id = activate(c, tab, by.Laitteelle);
  const q = await question();
  Assert.ok(q.what.submit, "a form to the user's own host asks under the grant");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.reason, "user", "a no");
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "sends nothing");
});

addTidyTask(async function test_a_typed_send_runs_under_a_grant_in_the_mode_start() {
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<input id="who" aria-label="Kenelle" /><button type="button" id="js">Lähetä nimi</button>`,
    );
    doc.getElementById("js")?.addEventListener("click", () => {
      const who = (doc.getElementById("who") as HTMLInputElement).value;
      content.location.href = `file_vimma_agent_page.html?to=${encodeURIComponent(who)}`;
    });
  });
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const filled = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Kenelle, value: "Matti Meikäläinen" }],
  });
  Assert.ok(filled.ok, "the fill runs under the grant");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, (url) =>
    url.includes("to="),
  );
  const r = await c.response(activate(c, tab, by["Lähetä nimi"]));
  Assert.ok(r.ok, `the script's send of typed text runs: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  await loaded;
  Assert.ok(tab.linkedBrowser.currentURI.spec.includes("to=Matti"), "and it was sent");
});

// security.md M117: while a step the grant ran is under way, the page's own script may send a
// form, but not to one of the user's own hosts: that send is still stopped, unasked.
addTidyTask(async function test_a_scripts_send_to_a_local_host_is_stopped_in_the_mode_start() {
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const doc = content.document;
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<form id="lan" method="post" action="http://127.0.0.1:8888/admin"></form>
       <button type="button" id="go">Jatka</button>`,
    );
    doc.getElementById("go")?.addEventListener("click", () => {
      (doc.getElementById("lan") as HTMLFormElement).requestSubmit();
    });
  });
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const r = await c.response(activate(c, tab, by.Jatka));
  Assert.equal(AgentGate.waiting.length, 0, "the click is not asked");
  Assert.ok(r.ok, `the click runs: ${JSON.stringify(r.error)}`);
  Assert.ok(
    JSON.stringify(r.result).includes("127.0.0.1"),
    `the result names the stopped send: ${JSON.stringify(r.result)}`,
  );
  Assert.equal(tab.linkedBrowser.currentURI.spec, BASKET, "nothing was sent");
});

// security.md M117: a frame that does not say in time what a script's send carries leaves it
// unread, and an unread send asks in the mode `start` too, so that a page cannot stall its way
// past the check of a secret the user entered (M116).
addTidyTask(async function test_a_typed_send_a_frame_did_not_report_asks_in_the_mode_start() {
  McpHost._askForTests = "start";
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const framed = PAGE.replace("https://example.com", "https://example.org");
  await SpecialPowers.spawn(tab.linkedBrowser, [framed], async (src: string) => {
    const doc = content.document;
    doc.body.insertAdjacentHTML(
      "beforeend",
      `<input id="who" aria-label="Kenelle" /><button type="button" id="js">Lähetä nimi</button>`,
    );
    const frame = doc.createElement("iframe");
    frame.src = src;
    const loaded = new Promise((r) => frame.addEventListener("load", r, { once: true }));
    doc.body.append(frame);
    await loaded;
  });
  // A message box in the other site's frame, which the agent writes in: its frame is then asked
  // what it holds before each script's send of the tab (agent-browser-parity P15).
  await SpecialPowers.spawn(tab.linkedBrowser.browsingContext!.children[0], [], () => {
    content.document.body.insertAdjacentHTML(
      "beforeend",
      `<div contenteditable="true" role="textbox" aria-label="Viesti kehyksessä"></div>`,
    );
  });
  const c = await agentClient();
  const by = await grantedLabels(c, tab);
  const filled = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [
      { label: by.Kenelle, value: "Matti Meikäläinen" },
      { label: by["Viesti kehyksessä"], value: "Hei" },
    ],
  });
  Assert.ok(filled.ok, `the fill runs under the grant: ${JSON.stringify(filled.error)}`);
  // The other site's frame, in a process of its own, stays busy past the 5 s the read waits.
  const frameBc = tab.linkedBrowser.browsingContext!.children[0];
  let busyUntil = 0;
  await SpecialPowers.spawn(frameBc, [], () => {
    content.setTimeout(() => {
      const end = Date.now() + 8000;
      while (Date.now() < end) {
        // busy on purpose
      }
    }, 0);
  });
  busyUntil = Date.now() + 8000;
  const id = activate(c, tab, by["Lähetä nimi"]);
  const q = await question();
  Assert.ok(q.what.typed?.unread, "the send is unread");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.ok(!(await c.response(id)).ok, "denied");
  Assert.ok(!tab.linkedBrowser.currentURI.spec.includes("to="), "and nothing was sent");
  await waitUntil(() => Date.now() > busyUntil + 500, "the frame is free again");
});

addTidyTask(
  async function test_a_select_that_submits_its_form_runs_under_a_grant_in_the_mode_start() {
    McpHost._askForTests = "start";
    await mcp(true);
    const tab = await openAgentTab(BASKET);
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const doc = content.document;
      doc.body.insertAdjacentHTML(
        "beforeend",
        `<form id="sort" method="get" action="file_vimma_agent_page.html">
         <select name="sort" aria-label="Järjestys">
           <option value="name">Nimi</option><option value="price">Hinta</option>
         </select>
       </form>`,
      );
      const form = doc.getElementById("sort") as HTMLFormElement;
      form.querySelector("select")?.addEventListener("change", () => form.submit());
    });
    const c = await agentClient();
    const by = await grantedLabels(c, tab);
    const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, (url) =>
      url.includes("sort=price"),
    );
    const r = await c.call("agent-fill", {
      tab: idOf(tab),
      fields: [{ label: by["Järjestys"], value: "Hinta" }],
    });
    Assert.ok(r.ok, `the select is set under the grant: ${JSON.stringify(r.error)}`);
    Assert.equal(AgentGate.waiting.length, 0, "unasked");
    await loaded;
    Assert.equal(tab.linkedBrowser.currentURI.spec, `${PAGE}?sort=price`, "its form was sent");
  },
);
