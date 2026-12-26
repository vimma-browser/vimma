/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 15 (P17). `vimma_activate` with `count: 2`
// double-clicks: the click's press twice on the same element, then a dblclick event, asked and
// logged as one click and named as a double-click (security.md M109). A link to another page, a
// form's submit button and a button that may pay are refused before anything is asked, since
// their second click would load, send or pay again. A page that changes the element after the
// first click gets no second one, and the result says so.

"use strict";

/* global waitUntil, question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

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
const PAGE = `${DIR}file_vimma_agent_dblclick.html`;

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

/** A tab in the agent workspace, loaded with the fixture, hidden while the window shows `main`. */
async function openAgentTab() {
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/**
 * A connection and the tab's elements by what they say, after the first call's question was
 * answered with a grant for the session when `grant`, else once.
 */
async function listed(tab: MozTabbrowserTab, grant = true) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer(
    (await question()).id,
    grant ? { kind: "grant", minutes: null } : { kind: "once" },
  );
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return { c, by };
}

/** What the page saw: each mousedown, mouseup, click and dblclick, as `type id detail`. */
const seen = (tab: MozTabbrowserTab): Promise<string[]> =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    JSON.parse(JSON.stringify(content.wrappedJSObject.seen)),
  );

/** The events of `seen` without their detail. */
const kinds = (events: string[]) => events.map((e) => e.split(" ").slice(0, 2).join(" "));

const editorShown = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => !(content.document.getElementById("editor") as HTMLElement).hidden,
  );

addTidyTask(async function activate_count_2_double_clicks() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab, false);
  const label = by["Edit cell"];
  const id = c.request("agent-activate", { tab: idOf(tab), label, count: 2 });
  const q = await question();
  Assert.equal(q.tool, "vimma_activate", "asked as a click is");
  Assert.equal(q.what.count, 2, "the question says it is a double-click");
  Assert.equal(q.what.detail, `${label} button "Edit cell" · double-click`, "and names it so");
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, `the double-click runs: ${r.error?.message}`);
  Assert.deepEqual(
    validateMessage(r, { command: "agent-activate" }).errors,
    [],
    "a valid agent-activate result",
  );
  Assert.equal(r.result.once, undefined, "both clicks ran");
  await waitUntil(async () => (await seen(tab)).some((e) => e.startsWith("dblclick")), "dblclick");
  const events = await seen(tab);
  Assert.deepEqual(
    kinds(events),
    [
      "mousedown cell",
      "mouseup cell",
      "click cell",
      "mousedown cell",
      "mouseup cell",
      "click cell",
      "dblclick cell",
    ],
    "two presses, then a dblclick, as a person's double-click gives them",
  );
  Assert.deepEqual(
    events.filter((e) => !e.startsWith("click")).map((e) => e.split(" ")[2]),
    ["1", "1", "2", "2", "2"],
    "the second press and the dblclick carry the click count 2",
  );
  Assert.ok(await editorShown(tab), "the page's dblclick handler ran");
  Assert.deepEqual(
    await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
      JSON.parse(JSON.stringify(content.wrappedJSObject.dblclick)),
    ),
    { trusted: false, active: false },
    "the dblclick is untrusted and gives the page no user activation (M26)",
  );
  Assert.equal(AgentGate.log[0].tool, "vimma_activate", "one row in :mcp log");
  Assert.equal(AgentGate.log[0].detail, `${label} button "Edit cell" · double-click`, "named so");
  Assert.equal(
    AgentGate.log.filter((row: { tool: string }) => row.tool === "vimma_activate").length,
    1,
    "a double-click is one step",
  );
});

addTidyTask(async function activate_count_2_refuses_what_a_second_click_repeats() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const refusals: Record<string, string> = {
    "Send note": `label "${by["Send note"]}" submits a form, which a double-click would send twice: call vimma_activate without count`,
    "Pay now": `label "${by["Pay now"]}" may pay, which a double-click would do twice: call vimma_activate without count`,
    "Other page": `label "${by["Other page"]}" is a link to another page, which a double-click would load twice: call vimma_activate without count`,
    // A link to this very page, without a fragment, loads it again.
    "Reload page": `label "${by["Reload page"]}" is a link to another page, which a double-click would load twice: call vimma_activate without count`,
  };
  for (const [text, message] of Object.entries(refusals)) {
    Assert.ok(by[text], `${text} is listed`);
    const r = await c.call("agent-activate", { tab: idOf(tab), label: by[text], count: 2 });
    Assert.equal(r.error?.message, message, `${text}: refused`);
  }
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
  // A link within this page loads nothing: it is double-clicked.
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Same page"], count: 2 });
  Assert.ok(r.ok, `a link within the page is double-clicked: ${r.error?.message}`);
  await waitUntil(async () => (await seen(tab)).includes("dblclick here 2"), "dblclick here");
});

addTidyTask(async function activate_count_2_says_when_the_second_click_did_not_run() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Goes away"], count: 2 });
  Assert.ok(r.ok, `the first click runs: ${r.error?.message}`);
  Assert.deepEqual(
    validateMessage(r, { command: "agent-activate" }).errors,
    [],
    "a valid agent-activate result",
  );
  Assert.equal(r.result.once, true, "the result says only the first click ran");
  Assert.deepEqual(
    kinds(await seen(tab)),
    ["mousedown once", "mouseup once", "click once"],
    "the element the first click removed got no second click and no dblclick",
  );
});

addTidyTask(async function activate_count_1_is_a_single_click() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Edit cell"], count: 1 });
  Assert.ok(r.ok, `count 1 is a click: ${r.error?.message}`);
  await waitUntil(async () => (await seen(tab)).length >= 3, "the click");
  Assert.deepEqual(
    kinds(await seen(tab)),
    ["mousedown cell", "mouseup cell", "click cell"],
    "one press, no dblclick",
  );
  Assert.ok(!(await editorShown(tab)), "the dblclick handler did not run");
  Assert.equal(AgentGate.log[0].detail, `${by["Edit cell"]} button "Edit cell"`, "a plain click");
});

addTidyTask(async function activate_count_2_skips_a_second_click_that_would_pay() {
  // M109: the second press is checked again as the first was, and also for what would make a
  // single click ask every time: the element's words and the page's card fields.
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  for (const [text, id] of [
    ["Continue", "turns"],
    ["Add card", "cards"],
  ]) {
    const r = await c.call("agent-activate", { tab: idOf(tab), label: by[text], count: 2 });
    Assert.ok(r.ok, `${text}: the first click runs: ${r.error?.message}`);
    Assert.equal(r.result.once, true, `${text}: the result says only the first click ran`);
    Assert.deepEqual(
      kinds(await seen(tab)).filter((e) => e.endsWith(` ${id}`)),
      [`mousedown ${id}`, `mouseup ${id}`, `click ${id}`],
      `${text}: no second click and no dblclick`,
    );
  }
});

addTidyTask(async function activate_count_2_refuses_a_click_that_may_send_what_was_typed() {
  // M109, agent-typed-sends Y2: a script's button after the agent typed asks every time, since
  // it may send the text; a double-click there would send it twice.
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const fill = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Memo, value: "meet at noon" }],
  });
  Assert.ok(fill.ok, `the memo is filled: ${fill.error?.message}`);
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Save draft"], count: 2 });
  Assert.equal(
    r.error?.message,
    `label "${by["Save draft"]}" may send what was typed into the page, which a double-click would send twice: call vimma_activate without count`,
    "refused",
  );
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.ok(!(await seen(tab)).some((e) => e.includes("draft")), "nothing was clicked");
});

add_task(async function the_child_refuses_a_double_click_sent_with_a_submission() {
  // M109: the parent never sends one; a double-click named with a submission clicks nothing,
  // while the same click without count is taken, so the setup is one a single click passes.
  await BrowserTestUtils.withNewTab(PAGE, async (browser) => {
    const r = await SpecialPowers.spawn(browser, [], async () => {
      const { AgentPage } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/agent-page.mjs",
      );
      const doc = content.document;
      const send = doc.getElementById("send") as HTMLButtonElement;
      const form = doc.getElementById("form") as HTMLFormElement;
      const actor = {
        document: doc,
        contentWindow: content,
        docShell: content.docShell,
        manager: { isCurrentGlobal: true, innerWindowId: content.windowGlobalChild?.innerWindowId },
        sendAsyncMessage: () => {},
      } as unknown as JSWindowActorChild;
      const pressed: number[] = [];
      const agent = new AgentPage(actor, {
        onPage: ((el) => !!el?.isConnected && el.ownerDocument === doc) as (
          el: Element | null | undefined,
        ) => el is Element,
        press: () => {
          pressed.push(1);
          return false;
        },
        asAgent: (fn) => fn(),
        beforeSubmitCheck: () => null,
        hover: () => false,
        releaseHover: () => false,
        dblclick: () => false,
        key: () => null,
      });
      agent.listed = { gen: 4, els: [new WeakRef(send)] };
      const click = {
        op: "activate",
        gen: 4,
        id: 0,
        href: null,
        until: Date.now() + 30000,
        submit: { method: "get", action: form.action },
      };
      const double = agent.element({ ...click, count: 2 });
      await new Promise((resolve) => Services.tm.dispatchToMainThread(() => resolve(null)));
      const pressedAfterDouble = pressed.length;
      const single = agent.element(click);
      return { double, pressedAfterDouble, single };
    });
    Assert.equal(r.double, "changed", "a double-click with a submission is refused");
    Assert.equal(r.pressedAfterDouble, 0, "and nothing was pressed");
    Assert.equal(r.single, "ok", "the same click without count is taken");
  });
});
