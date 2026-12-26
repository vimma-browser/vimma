/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 7 (behaviour 14): `:mcp sites` lists, for
// each connected agent, its grant and how long it lasts, the sites its task may use, and the
// buttons allowed with `a always here`; `d` on a row ends that one allowance, and what it allowed
// asks again. Delivery 17 (P24): the sites of `[mcp] sites` in config.toml start every task's
// sites, so they raise no site question, and nothing else: no grant, and every checkpoint asks.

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
const { MCP_ENABLED_PREF, McpHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { noteUserText, siteOfHost, startsWith } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-sites.mjs",
);
const { parseConfig } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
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

/** `[mcp]` as config.toml was last read, put back after a test that lists sites in it. */
const mcpAsRead = McpHost.config;

/**
 * `[mcp]` with no config.toml: an earlier file's cleanup may leave McpHost with no config at all
 * (`McpHost.configure(null)`), and a `sites` line alone is not an `[mcp]` the host can run with.
 */
const mcpDefaults = () =>
  (parseConfig("").config as NonNullable<ReturnType<typeof parseConfig>["config"]>).mcp;

/** config.toml's `[mcp] sites`, as a read of the file with that line applies it. */
function configSites(sites: string[]) {
  McpHost.configure({ ...(mcpAsRead ?? mcpDefaults()), sites });
}

async function putBack() {
  if (sitesPicker()?.open) EventUtils.synthesizeKey("KEY_Escape");
  McpHost.configure(mcpAsRead);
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

/** The site a question names as new to the task, if it does. */
const newSite = (q: { what: unknown }) => (q.what as { newSite?: { site?: string } }).newSite?.site;

/** The row of the listed site, compared whole. */
const CONFIG_ROW = "config | example.org | [mcp] sites in config.toml";

addTidyTask(async function config_sites_skip_only_the_site_question() {
  await mcp(true);
  configSites(["shop.example.org"]);
  const tab = await openAgentTab(BASKET);
  const c = await connectAgent("example-agent", { track: clients });
  const conn = AgentGate.allowanceList()[0]?.conn as string | number;

  // A host stands for its whole site, matched exactly: a look-alike or a longer name is another.
  Assert.ok(startsWith(conn, "example.org"), "the listed host's site starts the task");
  for (const host of ["evil-example.org", "example.org.example.com", "example.com"]) {
    Assert.ok(!startsWith(conn, siteOfHost(host)), `${host} is not the listed site`);
  }

  // Without a grant every request asks, a listed site's included (M1).
  let id: ControlRequestId<"agent-open" | "agent-activate"> = c.request("agent-open", {
    tab: idOf(tab),
    url: SHOP,
  });
  let q = await question();
  Assert.equal(newSite(q), undefined, "asked as any open, not as a new site");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);

  // Under a grant an open of the listed site runs without the site question.
  const by = await labels(c, tab);
  const r = await c.call("agent-open", { tab: idOf(tab), url: `${SHOP}?listed` });
  Assert.ok(r.ok, `the open of a listed site runs unasked: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "and asked nothing");

  // The checkpoints still ask: the listing is not a grant (P24).
  configSites(["shop.example.org", "example.com"]);
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, BASKET);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, BASKET);
  const again = await labels(c, tab);
  Assert.ok(again["Tarkista toimitus"] && by["Tarkista toimitus"], "the basket's form button");
  id = c.request("agent-activate", { tab: idOf(tab), label: again["Tarkista toimitus"] });
  q = await question();
  Assert.ok((q.what as { submit?: unknown }).submit, "a form on a listed site asks to send");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);

  // `:mcp sites` shows the listed sites apart, and d says where they come from.
  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens the list");
  await waitUntil(
    () => rows().includes(CONFIG_ROW),
    `the listed site's row: ${JSON.stringify(rows())}`,
  );
  // Named in a conversation too: the config row stands for both, and d ends the other sources,
  // so once the file no longer lists it, writing there asks.
  noteUserText(conn, "and shop.example.org");
  await selectRow("example.org");
  EventUtils.synthesizeKey("d");
  await waitForNotice(
    "mcp: example.org is in [mcp] sites in config.toml; remove it there for writing there to ask",
  );
  Assert.ok(rows().includes(CONFIG_ROW), "the config row stays");

  // A new read of the file without the line: the site asks again, and the list follows.
  configSites([]);
  await waitUntil(
    () => !rows().some((row) => row.split(" | ")[1] === "example.org"),
    "the list drops the site once the file no longer lists it",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  id = c.request("agent-open", { tab: idOf(tab), url: `${SHOP}?unlisted` });
  q = await question();
  Assert.equal(newSite(q), "example.org", "the site question is back");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);
});

const OTHER = `https://example.net${PATH}file_vimma_agent_page.html`;
/** A plan's row of `:mcp sites`, compared whole. */
const planRow = (site: string) => `site | ${site} | in its plan, until the agent quits`;

addTidyTask(async function plan_adds_its_sites_and_leaves_checkpoints() {
  await mcp(true);
  const tab = await openAgentTab(BASKET);
  const c = await connectAgent("example-agent", { track: clients });

  // Without a grant a plan asks, shows each site as its registrable domain, and y adds them but
  // gives no grant: every request still asks (M1).
  let plan: ControlRequestId<"agent-plan"> = c.request("agent-plan", {
    task: "Buy oat drink and pay for it",
    sites: ["shop.example.org"],
  });
  let q = await question();
  Assert.equal(q.tool, "vimma_plan", "the plan is asked");
  Assert.deepEqual((q.what as { sites?: unknown }).sites, ["example.org"], "as its site");
  AgentGate.answer(q.id, { kind: "once" });
  let r = await c.response(plan);
  Assert.ok(r.ok, `y allows the plan: ${JSON.stringify(r.error)}`);
  Assert.deepEqual(r.result, { sites: ["example.org"], granted: false }, "its sites, no grant");
  Assert.equal(AgentGate.grants().length, 0, "y made no grant");
  let id: ControlRequestId<"agent-open" | "agent-activate"> = c.request("agent-open", {
    tab: idOf(tab),
    url: SHOP,
  });
  q = await question();
  Assert.equal(newSite(q), undefined, "without a grant an open asks as any open");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);

  // Under a grant, a planned site raises no site question; another site still does.
  await labels(c, tab);
  let opened = await c.call("agent-open", { tab: idOf(tab), url: `${SHOP}?planned` });
  Assert.ok(opened.ok, `the open of a planned site runs unasked: ${JSON.stringify(opened.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "and asked nothing");
  id = c.request("agent-open", { tab: idOf(tab), url: OTHER });
  q = await question();
  Assert.equal(newSite(q), "example.net", "a site outside the plan asks once");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);

  // Under a grant a plan still asks; its a keeps the grant as it was and adds the sites.
  const until = AgentGate.grants()[0]?.until;
  plan = c.request("agent-plan", {
    task: "Then message the shop",
    sites: ["example.net", "example.com"],
  });
  q = await question();
  Assert.equal(q.tool, "vimma_plan", "a plan asks under a grant");
  AgentGate.answer(q.id, { kind: "grant", minutes: null });
  r = await c.response(plan);
  Assert.deepEqual(r.result, { sites: ["example.net", "example.com"], granted: true });
  Assert.equal(AgentGate.grants()[0]?.until, until, "the grant keeps its end");
  opened = await c.call("agent-open", { tab: idOf(tab), url: `${OTHER}?planned` });
  Assert.ok(opened.ok, `now the planned site runs unasked: ${JSON.stringify(opened.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "and asked nothing");

  // The checkpoints still ask on a planned site: sending text and paying (P2, M28, M33).
  const by = await toBasket(c, tab);
  for (const button of ["Lähetä viesti", "Osta"]) {
    Assert.ok(by[button], `the basket's ${button}`);
    id = c.request("agent-activate", { tab: idOf(tab), label: by[button] as string });
    q = await question();
    const w = q.what as { submit?: unknown; pay?: unknown };
    Assert.ok(w.submit || w.pay, `${button} asks as a checkpoint: ${JSON.stringify(q.what)}`);
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
  }

  // A local name, a suffix or an address with a scheme is refused before anything is asked.
  for (const [site, says] of [
    [
      "localhost",
      '"localhost" in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user',
    ],
    [
      "https://example.net/",
      '"https://example.net/" in sites is not a host name: write the host alone, without https:// or a path',
    ],
    [
      "printer.local",
      '"printer.local" in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user',
    ],
    // A name under no known public domain is a local one, such as a router's own.
    [
      "nas.fritzbox",
      '"nas.fritzbox" in sites is not under a public domain: a plan names public sites; open it with vimma_open, which asks the user',
    ],
    // A public suffix is shared by many unrelated sites: a yes there would read as all of them.
    [
      "co.uk",
      '"co.uk" in sites is a public suffix, shared by many sites: name the site under it, such as shop.example.co.uk',
    ],
  ]) {
    const refused = await c.call("agent-plan", { task: "x", sites: [site as string] });
    Assert.equal(refused.error?.code, "invalid-args", `${site} is refused`);
    Assert.equal(refused.error?.message, says, `${site}: says why and what to do`);
    Assert.equal(AgentGate.waiting.length, 0, `${site}: nothing is asked`);
  }

  // `:mcp sites` lists the plan's sites; d ends one, and writing there asks again.
  await runCommandLine("mcp sites");
  await waitUntil(() => sitesPicker()?.open, ":mcp sites opens the list");
  await waitUntil(() => rows().includes(planRow("example.net")), `rows: ${JSON.stringify(rows())}`);
  await endRow(
    "example.net",
    "mcp: example.net is no longer a site of example-agent's task; writing there asks again",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  id = c.request("agent-open", { tab: idOf(tab), url: `${OTHER}?ended` });
  q = await question();
  Assert.equal(newSite(q), "example.net", "the site question is back");
  AgentGate.answer(q.id, { kind: "deny" });
  await c.response(id);
});
