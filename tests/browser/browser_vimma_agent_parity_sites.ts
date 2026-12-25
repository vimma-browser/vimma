/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 7 (behaviour 14): `:mcp sites` lists, for
// each connected agent, its grant and how long it lasts, the sites its task may use, and the
// buttons allowed with `a always here`; `d` on a row ends that one allowance, and what it allowed
// asks again.

"use strict";

/* global waitUntil, question, runCommandLine, waitForNotice -- from head.js */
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
const { noteUserText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-sites.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const PATH = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const BASKET = `https://example.com${PATH}file_vimma_agent_basket_form.html`;
const SHOP = `https://example.org${PATH}file_vimma_agent_page.html`;
const SITES_ID = "vimma-mcp-sites";

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

const sitesPicker = () => document.getElementById(SITES_ID) as HTMLDialogElement | null;
/** Each row's cells, joined: what it is, what it allows, how long. */
const rows = () =>
  [...(sitesPicker()?.querySelectorAll("[role=option]") ?? [])].map((r) =>
    [...r.children].map((c) => c.textContent).join(" | "),
  );
const headings = () =>
  [...(sitesPicker()?.querySelectorAll(".vimma-picker-heading") ?? [])].map((h) => h.textContent);
/** The selected row's text. */
const selected = () =>
  [...(sitesPicker()?.querySelector("[aria-selected=true]")?.children ?? [])]
    .map((c) => c.textContent)
    .join(" | ");

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

const clients: Client[] = [];

async function putBack() {
  if (sitesPicker()?.open) EventUtils.synthesizeKey("KEY_Escape");
  for (const c of clients.splice(0)) c.close();
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

async function openAgentTab(url: string) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

/** The basket's buttons by their text, after a list; the first list makes a 15-minute grant. */
async function labels(c: Client, tab: MozTabbrowserTab) {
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

async function toBasket(c: Client, tab: MozTabbrowserTab) {
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, BASKET);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, BASKET);
  return labels(c, tab);
}

/** Selects the row whose text holds `text`, with j and k. */
async function selectRow(text: string) {
  const options = () => [...(sitesPicker()?.querySelectorAll("[role=option]") ?? [])];
  const at = rows().findIndex((r) => r.includes(text));
  Assert.greater(at, -1, `a row holds ${text}: ${JSON.stringify(rows())}`);
  const from = options().findIndex((o) => o.getAttribute("aria-selected") === "true");
  for (let i = from; i !== at; i += at > from ? 1 : -1) {
    EventUtils.synthesizeKey(at > from ? "j" : "k");
  }
  await waitUntil(() => selected().includes(text), `the row of ${text} is selected`);
}

/** Ends the row holding `text` with d, and waits for `notice`. */
async function endRow(text: string, notice: string) {
  await selectRow(text);
  EventUtils.synthesizeKey("d");
  await waitForNotice(notice);
  await waitUntil(() => !rows().some((r) => r.includes(text)), `the row of ${text} goes`);
  Assert.ok(sitesPicker()?.open, "the list stays open");
}

addTidyTask(async function mcp_sites_lists_and_ends() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await connectAgent("example-agent", { track: clients });
  // The first list makes the grant.
  await labels(c, tab);

  // y on a site the task has not used adds it for the rest of the grant (agent-task-sites T5).
  let id: ControlRequestId<"agent-open" | "agent-activate"> = c.request("agent-open", {
    tab: idOf(tab),
    url: SHOP,
  });
  let q = await question();
  Assert.equal((q.what as { newSite?: { site?: string } }).newSite?.site, "example.org");
  AgentGate.answer(q.id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "the open runs");

  // a on a form's button allows it on its site for the grant (mcp-consequence K5).
  let by = await toBasket(c, tab);
  id = c.request("agent-activate", { tab: idOf(tab), label: by["Tarkista toimitus"] });
  q = await question();
  AgentGate.answer(q.id, { kind: "here" });
  Assert.ok((await c.response(id)).ok, "the form is sent");

  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens the list");
  Assert.deepEqual(headings(), ["example-agent"], "one section, the agent's");
  Assert.deepEqual(
    rows(),
    [
      "grant | requests run without asking | 15m left",
      "site | example.com | allowed until the agent quits",
      "site | example.org | allowed until the grant ends",
      'button | "Tarkista toimitus" on example.com | get https://example.com' +
        `${PATH}file_vimma_agent_page.html · 50 sends left`,
    ],
    "the grant, the task's sites and the allowed button",
  );

  await endRow(
    "example.org",
    "mcp: example.org is no longer a site of example-agent's task; writing there asks again",
  );
  await endRow(
    "Tarkista toimitus",
    'mcp: example-agent asks again before "Tarkista toimitus" on example.com',
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !sitesPicker()?.open, "Esc closes the list");

  // Both ask again, under the grant still in force.
  id = c.request("agent-open", { tab: idOf(tab), url: `${SHOP}?again` });
  q = await question();
  Assert.equal((q.what as { newSite?: { site?: string } }).newSite?.site, "example.org");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);
  by = await toBasket(c, tab);
  id = c.request("agent-activate", { tab: idOf(tab), label: by["Tarkista toimitus"] });
  q = await question();
  Assert.ok((q.what as { submit?: unknown }).submit, "the button asks again");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);
  Assert.equal(AgentGate.grants().length, 1, "the grant stays");

  // d on the grant ends it.
  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens again");
  await selectRow("requests run without asking");
  EventUtils.synthesizeKey("d");
  await waitForNotice("mcp: ended example-agent's grant; each request asks again");
  Assert.equal(AgentGate.grants().length, 0, "no grant is left");
  await waitUntil(() => rows()[0] === "grant | no grant: each request asks | ", "the row says so");
  EventUtils.synthesizeKey("KEY_Escape");
});

addTidyTask(async function mcp_sites_without_agents_says_so() {
  await mcp(true);
  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens");
  Assert.deepEqual(rows(), [], "no rows");
  Assert.equal(
    sitesPicker()?.querySelector(".vimma-picker-empty")?.textContent,
    "No agent is connected.",
  );
  EventUtils.synthesizeKey("KEY_Escape");
});

/** The row of a site named in the conversation, compared whole. */
const NAMED_ROW = "site | example.net | named in the conversation";

addTidyTask(async function mcp_sites_named_site_stays_ended() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await connectAgent("example-agent", { track: clients });
  await labels(c, tab);
  const conn = AgentGate.allowanceList()[0]?.conn as string | number;

  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens");
  // A site named in a conversation (T2) shows in a list already open.
  noteUserText(conn, "the weekly shop at shop.example.net");
  await waitUntil(
    () => rows().includes(NAMED_ROW),
    "the named site is listed while the list is open",
  );
  await endRow(
    "example.net",
    "mcp: example.net is no longer a site of example-agent's task; writing there asks again",
  );
  // The conversation's earlier messages are read again at its next send: the site stays ended.
  noteUserText(conn, "the weekly shop at shop.example.net", { restored: true });
  EventUtils.synthesizeKey("KEY_Escape");
  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens again");
  Assert.ok(
    !rows().some((r) => r.split(" | ")[1] === "example.net"),
    "an earlier message does not add it back",
  );
  // Named again in a new message, it is the task's again.
  noteUserText(conn, "and shop.example.net again");
  await waitUntil(() => rows().includes(NAMED_ROW), "a new message adds it");
  EventUtils.synthesizeKey("KEY_Escape");
});
