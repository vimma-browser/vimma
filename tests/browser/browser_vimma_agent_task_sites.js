/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-task-sites.md (security.md M95, M96). Under a grant, an address an agent
// writes itself to a site outside its task's sites asks once per site, and `y` adds the site; a
// task starts with the hosts the user named, the tabs its connection sees when the grant is made
// and the default search engine; a redirect of an agent's own load to another site is stopped;
// text typed into a page of a new site asks; the show question names a new site and a password
// field. The weekly-shop tasks measure what this costs: a shop the user names asks nothing more,
// a shop the agent has to address itself asks once.

"use strict";

/* global Client, tidyTask -- from head_vimma_control.js */
/* global held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { SearchHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/search/SearchHost.sys.mjs",
);
const { siteOfHost, startsWith } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-sites.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

const PATH = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const SHOP = `https://example.org${PATH}file_vimma_agent_page.html`;
/** The same shop's address as a script writes it without naming the host (`@@` is a dot). */
const SHOP_UNNAMED = SHOP.replace("example.org", "example@@org");
const HOME = `https://example.com${PATH}file_vimma_agent_page.html`;
const OTHER = `https://mochi.test:8888${PATH}file_vimma_agent_page.html`;
const SIGN_IN = `https://example.org${PATH}file_vimma_agent_sign_in.html`;
const SRCDOC = `https://example.org${PATH}file_vimma_agent_srcdoc_field.html`;
/** Redirects to example.org's untitled page. */
const REDIRECT = `https://example.com${PATH}file_vimma_agent_userinfo_redirect.sjs`;

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

/** @template T @param {T | null | undefined} value @returns {T} */
function found(value) {
  if (value === null || value === undefined) throw new Error("not found");
  return value;
}

const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);

/**
 * A question as the gate's listeners hear it, with the site its question names, if any.
 * @typedef {{ conn: unknown, tool: string, what: { newSite?: { site?: string } } }} Heard
 */
/** Every question asked while the test runs. @type {Heard[]} */
const asked = [];
/** @param {unknown} event */
const listen = (event) => {
  const e = /** @type {{ kind?: string, question?: Heard } | undefined} */ (event);
  if (e?.kind === "asked" && e.question) asked.push(e.question);
};
/** The site a question names as new to the task. @param {{ what: unknown }} q */
const newSiteOf = (q) => /** @type {Heard["what"]} */ (q.what).newSite?.site;

async function tidy() {
  AgentChat.stopAll();
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  asked.length = 0;
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  AgentGate.addListener(listen);
  registerCleanupFunction(async () => {
    AgentGate.removeListener(listen);
    OSKeyStoreTestUtils.cleanup();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

/**
 * A weekly shop in Vimma's own agent, sent with Enter: it searches the shop by address, opens a
 * product and replies. Returns the questions its task asked, answering each site question y.
 * @param {string} shop  the shop's page as the script writes it
 */
async function weeklyShop(shop) {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    c.id,
    script([
      { call: "vimma_open", args: { url: `${shop}?q=oat+drink` } },
      { call: "vimma_open", args: { url: `${shop}?product=1` } },
      { reply: "added the oat drink" },
    ]),
  );
  const done = () => !AgentChat.get(c.id).running && AgentChat.get(c.id).last !== null;
  while (!done()) {
    const q = AgentGate.waiting.find((w) => w.conn === c.conn);
    if (q) AgentGate.answer(q.id, { kind: "once" });
    await new Promise((r) => setTimeout(r, 50));
  }
  return asked.filter((q) => q.conn === c.conn);
}

addTidyTask(async function test_a_weekly_shop_the_user_names_asks_nothing_more() {
  const questions = await weeklyShop(SHOP);
  Assert.deepEqual(
    questions.map((q) => q.tool),
    [],
    "the shop the task's message names is a site of the task: no question",
  );
});

addTidyTask(async function test_a_weekly_shop_the_agent_addresses_itself_asks_once() {
  const questions = await weeklyShop(SHOP_UNNAMED);
  Assert.deepEqual(
    questions.map((q) => [q.tool, newSiteOf(q)]),
    [["vimma_open", "example.org"]],
    "one question for the shop's site, whose y covers the second open",
  );
});

// T5: `y` on a new site's question runs the open and adds the site; the transcript's line says
// yes, also after a no to an open of the same site (#2335).
addTidyTask(async function test_the_transcript_says_yes_to_a_new_site_after_a_no() {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(
    c.id,
    script([
      { call: "vimma_open", args: { url: `${SHOP_UNNAMED}?q=oat+drink` } },
      { call: "vimma_open", args: { url: `${SHOP_UNNAMED}?product=1` } },
      { reply: "done" },
    ]),
  );
  const answers = /** @type {const} */ (["deny", "once"]);
  /** @type {string[]} */
  const answered = [];
  const done = () => !AgentChat.get(c.id).running && AgentChat.get(c.id).last !== null;
  while (!done()) {
    const q = AgentGate.waiting.find((w) => w.conn === c.conn);
    const kind = answers[answered.length];
    if (q && kind) {
      Assert.equal(newSiteOf(q), "example.org", `open ${answered.length + 1} asks for the site`);
      answered.push(kind);
      AgentGate.answer(q.id, { kind });
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  Assert.deepEqual(answered, [...answers], "both opens asked");
  const opens = AgentChat.transcript(c.id).entries.filter(
    (e) => e.kind === "step" && e.text.startsWith("opened"),
  );
  Assert.deepEqual(
    opens.map((e) => e.outcome),
    ["denied", "asked → yes"],
    "the no is denied and the yes is a yes",
  );
  // vimma_open returns once the tab is opened, before its load commits: wait for the address.
  await until(
    () => agentTabs().some((t) => t.linkedBrowser.currentURI.spec.endsWith("?product=1")),
    "the open the user allowed ran",
  );
  Assert.ok(
    !agentTabs().some((t) => t.linkedBrowser.currentURI.spec.endsWith("?q=oat+drink")),
    "the open the user denied did not",
  );
});

/** An MCP agent connection after its hello, with a grant made on its read of `tab`. */
async function grantedAgent(/** @type {MozTabbrowserTab} */ tab) {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "task-sites-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  const id = c.request("agent-read", { tab: idOf(tab) });
  await until(() => AgentGate.waiting.length > 0, "the read asks");
  AgentGate.answer(AgentGate.waiting[0].id, { kind: "grant", minutes: null });
  Assert.ok((await c.response(id)).result, "the read runs, and makes the grant");
  return c;
}

/** A tab in the agent workspace's own container, loaded with `url`. */
async function agentTab(/** @type {string} */ url) {
  const tab = gBrowser.addTab(url, {
    userContextId: /** @type {ContainedWorkspace} */ (WorkspaceStore.agent).userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

addTidyTask(async function test_an_mcp_agents_open_of_a_new_site_asks_once_under_its_grant() {
  const home = await agentTab(HOME);
  // A tab on another site, there when the grant is made: its site is not the task's, since a
  // link may have taken it anywhere.
  await agentTab(SIGN_IN);
  const c = await grantedAgent(home);
  try {
    // The site of the page whose question made the grant is the task's.
    let r = await c.call("agent-open", { url: `${HOME}?again` });
    Assert.ok(r.result, `an open of the tab's site runs unasked: ${JSON.stringify(r.error)}`);

    const id = c.request("agent-open", { url: `${SHOP}?d=name` });
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.tool === "vimma_open"),
        "an open of another site asks under the grant",
      ),
    );
    Assert.deepEqual(
      q.what.newSite,
      { site: "example.org", key: "site:example.org" },
      "the question names the site",
    );
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: null }), null, "a is no answer");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.ok((await c.response(id)).result, "y lets it run");
    r = await c.call("agent-open", { url: `${SHOP}?more` });
    Assert.ok(r.result, "the site is the task's now: the next open runs unasked");

    const other = c.request("agent-open", { url: OTHER });
    await until(() => AgentGate.waiting.some((w) => w.tool === "vimma_open"), "a third site asks");
    AgentGate.answer(found(AgentGate.waiting.find((w) => w.tool === "vimma_open")).id, {
      kind: "deny",
    });
    const denied = await c.response(other);
    Assert.deepEqual([denied.error?.code, denied.error?.reason], ["denied", "user"], "n denies");
    Assert.equal(
      // The log lists the newest row first.
      AgentGate.log.find((row) => row.tool === "vimma_open")?.outcome,
      "user",
      ":mcp log keeps the no",
    );
  } finally {
    c.close();
  }
});

addTidyTask(async function test_without_a_grant_an_open_asks_as_before() {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "no-grant-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  try {
    const id = c.request("agent-open", { url: SHOP });
    const q = await TestUtils.waitForCondition(() => AgentGate.waiting[0], "the open asks");
    Assert.equal(q.what.newSite, undefined, "as any open, not as a new site");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.ok((await c.response(id)).result, "y lets it run");
  } finally {
    c.close();
  }
});

addTidyTask(async function test_a_redirect_of_an_agents_own_load_to_a_new_site_is_stopped() {
  const home = await agentTab(HOME);
  const c = await grantedAgent(home);
  try {
    const r = await c.call("agent-open", { url: REDIRECT, elements: true });
    Assert.equal(r.error?.code, "failed", `the open fails: ${JSON.stringify(r)}`);
    Assert.equal(
      r.error?.message,
      "Vimma stopped a redirect to example.org, a site this task has not used; open that " +
        "address with vimma_open to ask the user",
      "and names the site it was sent to",
    );
    Assert.ok(
      agentTabs().every((t) => !t.linkedBrowser.currentURI.spec.startsWith("https://example.org/")),
      "no agent tab reached the other site",
    );
    const row = found(AgentGate.log.find((l) => l.tool === "vimma_open"));
    Assert.deepEqual([row.outcome, row.why], ["stopped", "redirect"], ":mcp log says so");
  } finally {
    c.close();
  }
});

addTidyTask(async function test_text_typed_into_a_page_of_a_new_site_asks_once() {
  const home = await agentTab(HOME);
  const c = await grantedAgent(home);
  // Opened by the user after the grant was made: not a site the agent's task saw.
  const signIn = await agentTab(SIGN_IN);
  try {
    const list = await c.call("agent-elements", { tab: idOf(signIn), full: true });
    /** @type {Record<string, string>} */
    const by = {};
    for (const line of String(list.result?.elements).split("\n").slice(1, -1)) {
      const e = JSON.parse(line);
      if ("label" in e) by[e.text || e.name || e.caption] = e.label;
    }
    const note = found(by.note ?? by.Note);
    const id = c.request("agent-fill", {
      tab: idOf(signIn),
      fields: [{ label: note, value: "name street phone" }],
    });
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.tool === "vimma_fill"),
        "the fill asks",
      ),
    );
    Assert.equal(newSiteOf(q), "example.org", "for its site");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.deepEqual([r.error?.code, r.error?.reason], ["denied", "user"], "n: nothing typed");
  } finally {
    c.close();
  }
});

addTidyTask(async function test_the_show_question_names_a_new_site_and_a_password_field() {
  const home = await agentTab(HOME);
  const c = await grantedAgent(home);
  const signIn = await agentTab(SIGN_IN);
  try {
    const id = c.request("agent-show", { tab: idOf(signIn) });
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.tool === "vimma_show"),
        "the show asks",
      ),
    );
    Assert.equal(q.what.offTask, true, "the page is on a site the task has not used");
    Assert.deepEqual(q.what.secrets, { password: true, card: false }, "it asks for a password");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);

    const own = c.request("agent-show", { tab: idOf(home) });
    const plain = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.tool === "vimma_show"),
        "the show of the task's own page asks too",
      ),
    );
    Assert.equal(plain.what.offTask, undefined, "with no word about its site");
    Assert.equal(plain.what.secrets, undefined, "nor about fields it does not have");
    AgentGate.answer(plain.id, { kind: "deny" });
    await c.response(own);
  } finally {
    c.close();
  }
});

add_task(async function test_the_default_search_engines_site_is_every_tasks() {
  await until(() => SearchHost.defaultHost, "the search service is ready");
  Assert.ok(
    startsWith("any-connection", siteOfHost(SearchHost.defaultHost)),
    `the default engine's site (${SearchHost.defaultHost}) is a site of every task`,
  );
  Assert.ok(!startsWith("any-connection", "example.org"), "another site is not");
});

addTidyTask(async function test_a_fill_in_a_srcdoc_frame_asks_for_the_site_of_its_page() {
  const home = await agentTab(HOME);
  const c = await grantedAgent(home);
  const page = await agentTab(SRCDOC);
  try {
    const list = await c.call("agent-elements", { tab: idOf(page), full: true });
    /** @type {Record<string, string>} */
    const by = {};
    for (const line of String(list.result?.elements).split("\n").slice(1, -1)) {
      const e = JSON.parse(line);
      if ("label" in e) by[e.text || e.name || e.caption] = e.label;
    }
    const comment = found(by.comment ?? by.Comment);
    const id = c.request("agent-fill", {
      tab: idOf(page),
      fields: [{ label: comment, value: "name street phone" }],
    });
    const q = found(
      await TestUtils.waitForCondition(
        () => AgentGate.waiting.find((w) => w.tool === "vimma_fill"),
        "the fill into the frame asks",
      ),
    );
    Assert.equal(newSiteOf(q), "example.org", "for the site whose script reads the frame");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.deepEqual([r.error?.code, r.error?.reason], ["denied", "user"], "n: nothing typed");
  } finally {
    c.close();
  }
});
