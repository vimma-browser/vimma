/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-one-question.md, delivery 7 (security.md M95, M109, new rule D): in the
// mode `[mcp] ask = "start"`, the default, an agent's first question says what a yes allows, a
// new public site and a plan under a grant ask nothing, the user's own hosts ask once and a
// redirect there is stopped, and a call under the grant shows no notice (decision 20). The mode
// `sends` keeps the site question and the redirect guard for every site (behaviour 14).

"use strict";

/* global waitUntil, shownNoticeText, question -- from head.js */

/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { parseConfig } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { questionLine, startNote } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

const PATH = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const HOME = `https://example.com${PATH}file_vimma_agent_page.html`;
const OTHER = `https://example.org${PATH}file_vimma_agent_page.html`;
const LOCAL = `http://127.0.0.1:8888${PATH}file_vimma_agent_page.html`;
/** Redirects to the test server's own address of numbers. */
const TO_LOCAL = `https://example.com${PATH}file_vimma_agent_redirect_local.sjs`;
/** Redirects to example.org. */
const TO_OTHER = `https://example.com${PATH}file_vimma_agent_userinfo_redirect.sjs`;

const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);

const clients: Client[] = [];

async function tidy() {
  for (const c of clients.splice(0)) c.close();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  McpHost._askForTests = "sends";
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  registerCleanupFunction(async () => {
    McpHost._askForTests = "sends";
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

/** An agent whose first call, an open of HOME, is answered `a`. */
async function grantedAgent() {
  const c = await connectAgent("claude-code", { track: clients });
  const id = c.request("agent-open", { url: HOME });
  const q = await question();
  AgentGate.answer(q.id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `the first open runs: ${JSON.stringify(r.error)}`);
  return { c, tab: r.result.tab as string };
}

addTidyTask(async function test_the_first_question_says_what_the_grant_allows() {
  McpHost._askForTests = "start";
  const c = await connectAgent("claude-code", { track: clients });
  const id = c.request("agent-open", { url: HOME });
  const q = await question();
  Assert.deepEqual(q.start, { mode: "start", tokens: [] }, "the first question is the start");
  const note = startNote({ mode: "start", tokens: [] }, McpHost.config?.grantMinutes ?? 0);
  Assert.equal(questionLine(q, { grantMinutes: 0 }).note, note, "with its second line");
  // ctrl+b shift+a opens it whatever the focus: the line draws the second line under it.
  AgentUi.answer(window);
  const line = document.getElementById("vimma-agent-prompt") as HTMLElement;
  await waitUntil(() => !line.hidden, "the question line is open");
  const shown = line.querySelector(".vimma-agent-prompt-note") as HTMLElement;
  Assert.ok(!shown.hidden, "the second line is drawn");
  Assert.equal(shown.textContent, note, "in Vimma's own words");
  AgentGate.answer(q.id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "y lets the open run");
  // The next question of the session has no second line.
  const again = c.request("agent-tabs", {});
  const next = await question();
  Assert.equal(next.start, undefined, "a later question is not the start");
  AgentGate.answer(next.id, { kind: "grant", minutes: null });
  await c.response(again);
  await waitUntil(() => shownNoticeText().endsWith(note), "the notice after a says it again");
});

addTidyTask(async function test_a_new_public_site_asks_nothing_in_the_mode_start() {
  McpHost._askForTests = "start";
  const { c, tab } = await grantedAgent();
  const r = await c.call("agent-open", { url: OTHER, tab });
  Assert.ok(r.ok, `another public site opens under the grant: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
});

addTidyTask(async function test_a_new_public_site_asks_in_the_mode_sends() {
  McpHost._askForTests = "sends";
  const { c, tab } = await grantedAgent();
  const id = c.request("agent-open", { url: OTHER, tab });
  const q = await question();
  Assert.equal(q.what.newSite?.site, "example.org", "another site asks under the grant");
  AgentGate.answer(q.id, { kind: "deny" });
  Assert.equal((await c.response(id)).error?.reason, "user", "a no");
});

addTidyTask(async function test_a_local_host_asks_once_in_the_mode_start() {
  McpHost._askForTests = "start";
  const { c, tab } = await grantedAgent();
  const id = c.request("agent-open", { url: LOCAL, tab });
  const q = await question();
  Assert.equal(q.what.newSite?.site, "127.0.0.1", "the user's own host asks under the grant");
  AgentGate.answer(q.id, { kind: "once" });
  Assert.ok((await c.response(id)).ok, "y lets it run");
  const r = await c.call("agent-open", { url: `${LOCAL}?again`, tab });
  Assert.ok(r.ok, "once: the host is the task's for the rest of the grant");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
});

addTidyTask(async function test_a_redirect_to_a_local_host_is_stopped_in_the_mode_start() {
  McpHost._askForTests = "start";
  const { c, tab } = await grantedAgent();
  const r = await c.call("agent-open", { url: TO_LOCAL, tab });
  Assert.equal(r.error?.code, "failed", `the open fails: ${JSON.stringify(r)}`);
  Assert.equal(
    r.error?.message,
    "Vimma stopped a redirect to 127.0.0.1, one of the user's own hosts (a local address): open " +
      "that address with vimma_open to ask the user",
  );
  Assert.ok(
    agentTabs().every((t) => !t.linkedBrowser.currentURI.spec.startsWith("http://127.0.0.1")),
    "no agent tab reached the local host",
  );
  // A redirect to another public site is the agent's own load, and runs.
  const other = await c.call("agent-open", { url: TO_OTHER, tab });
  Assert.ok(other.ok, `a redirect to a public site runs: ${JSON.stringify(other.error)}`);
});

addTidyTask(async function test_a_redirect_to_another_site_is_stopped_in_the_mode_sends() {
  McpHost._askForTests = "sends";
  const { c, tab } = await grantedAgent();
  const r = await c.call("agent-open", { url: TO_OTHER, tab });
  Assert.equal(r.error?.code, "failed", `the open fails: ${JSON.stringify(r)}`);
  Assert.ok(r.error?.message.includes("a site this task has not used"), "and says why");
});

addTidyTask(async function test_a_plan_under_a_grant_asks_nothing_in_the_mode_start() {
  McpHost._askForTests = "start";
  const { c } = await grantedAgent();
  const r = await c.call("agent-plan", { task: "compare oat drinks", sites: ["example.net"] });
  Assert.ok(r.ok, `the plan runs under the grant: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  Assert.equal(AgentGate.log[0].outcome, "grant", ":mcp log: run under the grant");
});

addTidyTask(async function test_a_call_under_a_grant_shows_no_notice_in_the_mode_start() {
  McpHost._askForTests = "start";
  const { c, tab } = await grantedAgent();
  const r = await c.call("agent-read", { tab });
  Assert.ok(r.ok, "a read runs under the grant");
  Assert.ok(
    !/vimma_read_page|read the page|\(grant/.test(shownNoticeText()),
    "and shows no notice",
  );
  Assert.equal(AgentGate.log[0].outcome, "grant", ":mcp log keeps it");
  // The mode `sends` says each call, as before.
  McpHost._askForTests = "sends";
  await c.call("agent-read", { tab });
  await waitUntil(() => /\(grant/.test(shownNoticeText()), "the notice names the grant");
});

// security.md M118: `[mcp]` unknown, as after a read of config.toml with errors anywhere in it,
// is the mode `sends`, so that a mistake elsewhere in the file never widens a grant; a file
// that leaves the key out is `start`.
add_task(async function test_a_config_with_errors_is_the_mode_sends() {
  const before = McpHost.config;
  McpHost._askForTests = null;
  try {
    // A file of its own: a test before this one in the same run may leave no [mcp] in force.
    McpHost.configure(parseConfig("[mcp]\nmax_tabs = 30\n").config?.mcp ?? null);
    Assert.equal(McpHost.askMode, "start", "a file that leaves the key out: start");
    McpHost.configure(parseConfig('[mcp]\nask = "sends"\n').config?.mcp ?? null);
    Assert.equal(McpHost.askMode, "sends", "the file's mode");
    McpHost.configure(null);
    Assert.equal(McpHost.askMode, "sends", "no [mcp] in force: sends");
  } finally {
    McpHost.configure(before);
    McpHost._askForTests = "sends";
  }
});
