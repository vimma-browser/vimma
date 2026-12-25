/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 5 (behaviour 11, P9). vimma_console takes
// `pattern` (words an entry must hold), `limit` (at most so many entries) and `levels` (adding
// console.log and console.info), and every message, file and address it returns has its secrets
// redacted: token and key parameters, bearer credentials, JSON Web Tokens, keyed JSON, cookies,
// card numbers, in any encoding and across the cut of a long message. A pattern matches only the
// redacted text, so it cannot probe a hidden value.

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
const { AgentConsole } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentConsole.sys.mjs",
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
const { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
// The page's own address carries a secret too: the result's header shows it redacted.
const PAGE = `${DIR}file_vimma_agent_parity_console.html?session=PAGESECRET1&view=2`;

/** Every secret the fixture writes, each a part no redacted text may hold. */
const SECRETS = [
  "TOKSECRET1",
  "BEARERSECRET1",
  "eyJ",
  "PWSECRET1",
  "4111",
  "COOKIESECRET1",
  "CODESECRET1",
  "FULLWIDTHSECRET1",
  "ZEROWIDTHSECRET1",
  "REQSECRET1",
  "THROWSECRET1",
  "PAGESECRET1",
];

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

/** The fixture in an agent tab, once its failed request and its thrown error are in. */
async function openFixture() {
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  await waitUntil(
    () => AgentConsole._requestsForTests(tab.linkedBrowser.browserId).length >= 1,
    "the fixture's failed request is logged",
  );
  // The uncaught error is thrown from a timer after the load.
  await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => new Promise((r) => content.setTimeout(r, 100)),
  );
  return tab;
}

/** A connection with a grant for the session, so each read runs without a question. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-console", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_console runs: ${r.error?.message}`);
  return c;
}

/** `agent-console` on `tab` with `args`, checked against the protocol. */
async function read(c: Client, tab: MozTabbrowserTab, args: object = {}) {
  const r = await c.response(c.request("agent-console", { tab: idOf(tab), ...args }));
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-console" });
    Assert.deepEqual(v.errors, [], "a valid agent-console result");
  }
  return r;
}

/** The JSON lines inside one list's delimiters. */
function lines(wrapped: string) {
  Assert.ok(wrapped.startsWith(`${UNTRUSTED_OPEN}\n`), "the list opens the delimiters");
  Assert.ok(wrapped.endsWith(`\n${UNTRUSTED_CLOSE}`), "and closes them");
  const inner = wrapped.slice(UNTRUSTED_OPEN.length + 1, -UNTRUSTED_CLOSE.length - 1);
  return inner ? inner.split("\n").map((l) => JSON.parse(l)) : [];
}

const messages = (r: { result: { errors: string } }) =>
  lines(r.result.errors).map((e: { message: string }) => e.message);

addTidyTask(async function console_pattern_limit_levels() {
  await mcp(true);
  const tab = await openFixture();
  const c = await granted(tab);

  const plain = await read(c, tab);
  Assert.ok(plain.ok, "a read without filters");
  Assert.ok(!messages(plain).includes("plain log line"), "no console.log by default");
  Assert.ok(messages(plain).includes("save failed: draft 7"), "console.error by default");

  const logs = await read(c, tab, { levels: ["log", "info"] });
  Assert.ok(logs.ok, `levels: ${logs.error?.message}`);
  const logged = messages(logs);
  Assert.ok(logged.includes("plain log line"), "console.log when asked");
  Assert.ok(logged.includes("plain info line"), "console.info when asked");
  Assert.ok(!logged.includes("save failed: draft 7"), "only the asked levels");
  Assert.ok(
    lines(logs.result.errors).every((e: { level: string }) => ["log", "info"].includes(e.level)),
    "each entry of an asked level",
  );
  Assert.equal(lines(logs.result.requests).length, 1, "failed requests are no level");

  const drafts = await read(c, tab, { pattern: "DRAFT 7", levels: ["error", "log"] });
  Assert.ok(drafts.ok, `pattern: ${drafts.error?.message}`);
  Assert.deepEqual(
    messages(drafts).sort(),
    ["save failed: draft 7", "saved draft 7"],
    "every word of the pattern, ignoring case, in an asked level",
  );
  Assert.deepEqual(lines(drafts.result.requests), [], "no request holds those words");

  const url = await read(c, tab, { pattern: "status=500" });
  Assert.equal(lines(url.result.requests).length, 1, "a pattern matches a request's address");

  const two = await read(c, tab, { limit: 2, levels: ["error", "warn", "info", "log"] });
  Assert.ok(two.ok, `limit: ${two.error?.message}`);
  const listed = lines(two.result.errors).length + lines(two.result.requests).length;
  Assert.equal(listed, 2, "at most limit entries of both lists");
  Assert.ok(two.result.dropped > 0, "the rest counted as left out");

  const none = await read(c, tab, { pattern: "no entry has these words" });
  Assert.ok(none.ok, "a pattern that matches nothing is a result");
  Assert.deepEqual(
    [lines(none.result.errors), lines(none.result.requests), none.result.dropped],
    [[], [], 0],
    "with empty lists",
  );

  for (const args of [{ limit: 0 }, { levels: ["debug"] }, { pattern: "" }]) {
    const bad = await read(c, tab, args);
    Assert.ok(!bad.ok, `refused: ${JSON.stringify(args)}`);
  }
});

addTidyTask(async function console_redacts_secrets() {
  await mcp(true);
  const tab = await openFixture();
  const c = await granted(tab);
  const r = await read(c, tab, { levels: ["error", "warn", "info", "log"] });
  Assert.ok(r.ok, `vimma_console runs: ${r.error?.message}`);
  const text = [r.result.url, r.result.title, r.result.errors, r.result.requests].join("\n");
  for (const secret of SECRETS) {
    Assert.ok(!text.includes(secret), `no part of ${secret} reaches the agent`);
  }
  Assert.ok(
    r.result.url.endsWith("?session=[redacted]&view=2"),
    `the page's address, redacted: ${r.result.url}`,
  );
  const said = messages(r);
  for (const want of [
    "login with token=[redacted] failed",
    "sending Authorization: [redacted]",
    "jwt [redacted]",
    '{"password":"[redacted]","user":"ann"}',
    "card [redacted] declined",
    "cookie sessionid=[redacted]; theme=dark",
    "next=https%3A%2F%2Fa.example%2Fcb%3Fcode%3D[redacted]%26s%3D1",
    "token=[redacted]",
  ]) {
    Assert.ok(said.includes(want), `${want} in ${JSON.stringify(said)}`);
  }
  Assert.ok(
    said.some((m: string) => m.includes("auth failed for api_key=[redacted]")),
    "a script error's message",
  );
  const [request] = lines(r.result.requests);
  Assert.ok(
    request?.url.endsWith("?status=500&access_token=[redacted]&page=2"),
    `a failed request's address: ${request?.url}`,
  );
  // A pattern holding a secret finds nothing: it matches only the redacted text.
  for (const pattern of ["TOKSECRET1", "REQSECRET1", "PWSECRET1"]) {
    const probe = await read(c, tab, { pattern, levels: ["error", "warn", "info", "log"] });
    Assert.deepEqual(
      [lines(probe.result.errors), lines(probe.result.requests), probe.result.dropped],
      [[], [], 0],
      `pattern ${pattern} matches nothing`,
    );
  }
});
