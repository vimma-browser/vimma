/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 10, behaviours 47 to 49 and 66, decisions 39 to 41
// and 57. Each limit of the API tools holds for one connection and for one service across
// connections; a service's 429, Retry-After and spent rate headers pause it for every
// connection, with a notice and a mark on its row of `:api`; a connection that sends the same
// read a fourth time in a minute, or calls after five failures in a row, is paused on that
// service for a minute while another connection is not. A refused call sends nothing.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_ENTRY = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
const NOTICE_ID = "vimma-notice";

registerCleanupFunction(async () => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";

/**
 * A throwaway config folder with config.toml (with `config` in it) and the fixture service, in
 * force for `task` with the feature on; the rates, pauses and caches are emptied before and after.
 * @param {string} config
 * @param {() => Promise<void>} task
 */
async function withApis(config, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-rate");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), `schema = 2\n${config}`);
  await writeApis(dir, SERVICE_ENTRY);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task();
  } finally {
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** The fixture service's operation requests so far. */
async function calls() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/**
 * An agent connection after its hello, with MCP on, and a grant made on a find answered `a`, so
 * that its reads run unasked.
 * @param {string} name
 */
async function grantedClient(name) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
  const id = c.request("agent-api-find", {});
  await until(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
  return c;
}

/**
 * One read of the fixture under the connection's grant.
 * @param {Client} c @param {Record<string, unknown>} [args]
 * @returns {Promise<{ status?: number, error?: { code: string, reason?: string, message: string } }>}
 */
async function read(c, args = {}) {
  const waiting = AgentGate.waiting.length;
  const r = await c.call("agent-api-call", { service: "fixture", operation: "listPets", args });
  Assert.equal(AgentGate.waiting.length, waiting, "nothing was asked");
  return r.error
    ? { error: r.error }
    : { status: /** @type {{ status: number }} */ (/** @type {unknown} */ (r.result)).status };
}

/**
 * `:line` Enter in the selected page, in normal mode.
 * @param {string} line
 */
async function runCommand(line) {
  const browser = gBrowser.selectedBrowser;
  await until(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

// Behaviour 47, decision 39: a service's quota is one, so two agents on it draw on one count;
// each connection's own count holds as well.
add_task(async function two_connections_share_the_rate_of_a_service() {
  await withApis("[mcp]\napi_per_minute = 3\n", async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("agent-b");
    Assert.equal((await read(a, { as: "1" })).status, 200);
    Assert.equal((await read(a, { as: "2" })).status, 200);
    Assert.equal((await read(b, { as: "3" })).status, 200, "b's first read has room");
    const over = await read(b, { as: "4" });
    Assert.equal(over.error?.code, "denied");
    Assert.equal(over.error?.reason, "busy");
    Assert.equal(
      over.error?.message,
      "too many vimma_api_call reads of fixture from every agent in the last minute " +
        "(at most 3, [mcp] api_per_minute)",
      "b has made one read, and is refused for the service's count",
    );
    Assert.equal((await read(a, { as: "5" })).error?.reason, "busy", "and so is a");
    Assert.equal(await calls(), 3, "the refused reads were not sent");
    a.close();
    b.close();
  });
});

// Behaviours 48 and 66, decisions 40 and 57: a 429 pauses the service for every connection for
// the wait it names, and spent rate headers do too; a refused call sends nothing, and the pause
// is said once, with no address.
add_task(async function a_paused_service_sends_nothing_and_says_how_long() {
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("agent-b");
    Assert.equal((await read(a, { case: "status", code: 429 })).status, 429);
    await until(
      () => /^fixture paused until \d\d:\d\d \(429\)$/.test(noticeText()),
      "a notice names the service, the time it resumes and the cause",
    );
    const sent = await calls();
    for (const c of [a, b]) {
      const r = await read(c, { as: "later" });
      Assert.equal(r.error?.reason, "busy", "every connection is refused");
      Assert.stringMatches(
        r.error?.message ?? "",
        /^fixture asked Vimma to wait \(429\): calls to it are refused for (?:29|30) s more\. /,
        "with the wait",
      );
    }
    Assert.equal(await calls(), sent, "nothing was sent while it is paused");
    a.close();
    b.close();
  });
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    Assert.equal((await read(a, { case: "spent" })).status, 200, "the reply itself comes back");
    await until(
      () => /^fixture paused until \d\d:\d\d \(rate headers\)$/.test(noticeText()),
      "the rate headers' pause is said",
    );
    Assert.stringContains((await read(a)).error?.message ?? "", "(rate headers)");
    Assert.equal(await calls(), 1, "nothing was sent after it");
    a.close();
  });
});

// Behaviour 48 (Delivery 14's measurement): the other forms services send reach the reader, so
// each pauses the service: OpenAI's duration, Sentry's names, Discord's reset with a fraction,
// Jira's ISO 8601 reset on a 429, and Notion's 529.
add_task(async function each_measured_form_of_back_off_pauses_the_service() {
  for (const [args, status, cause] of /** @type {const} */ ([
    [{ case: "spent", as: "openai" }, 200, "rate headers"],
    [{ case: "spent", as: "sentry" }, 200, "rate headers"],
    [{ case: "spent", as: "discord" }, 200, "rate headers"],
    [{ case: "spent", as: "jira" }, 429, "429"],
    [{ case: "status", code: 529 }, 529, "529"],
  ])) {
    const form = JSON.stringify(args);
    await withApis("", async () => {
      const a = await grantedClient("agent-a");
      Assert.equal((await read(a, args)).status, status, `${form}: the reply comes back`);
      const r = await read(a, { as: "later" });
      Assert.equal(r.error?.reason, "busy", `${form} pauses the service`);
      Assert.stringContains(r.error?.message ?? "", `fixture asked Vimma to wait (${cause})`);
      // The fixture names 45 s from now in each form but the 529's Retry-After of 30: the wait
      // read, not the default minute or a misread capped at 5 minutes.
      Assert.stringMatches(
        r.error?.message ?? "",
        "code" in args ? /refused for (?:29|30) s more/ : /refused for (?:4[4-6]) s more/,
        `${form}: the wait is the one the reply named`,
      );
      Assert.equal(await calls(), 1, `${form}: nothing was sent after it`);
      a.close();
    });
  }
});

// Behaviours 48 and 66: `:api` marks a paused service with the time it resumes and the cause.
add_task(async function api_lists_a_paused_service() {
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    Assert.equal((await read(a, { case: "status", code: 429 })).status, 429);
    await runCommand("api");
    const list = () =>
      /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-api-list"));
    await until(() => list()?.textContent?.includes("fixture"), ":api lists the service");
    // The base is found as text, not as a pattern, and what follows it is read.
    const text = list()?.textContent ?? "";
    const at = text.indexOf(SERVICE_BASE);
    Assert.greater(at, -1, "the row shows the base");
    Assert.stringMatches(
      text.slice(at + SERVICE_BASE.length),
      /^ · paused until \d\d:\d\d \(429\) · /,
      "its row says paused, until when and why, after its base",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");
    a.close();
  });
});

// Behaviour 49, decision 41: the fourth identical read in a minute, and a call after five
// failures in a row, pause that connection's calls to the service for a minute; another
// connection on the same service is not paused.
add_task(async function a_looping_agent_is_paused_and_another_agent_is_not() {
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("agent-b");
    for (let i = 0; i < 3; i++) {
      Assert.equal((await read(a, { as: "same" })).status, 200, `identical read ${i + 1} is sent`);
    }
    const fourth = await read(a, { as: "same" });
    Assert.equal(fourth.error?.reason, "busy");
    Assert.equal(
      fourth.error?.message,
      "the same read of fixture was sent three times in the last minute: this agent's calls to " +
        "fixture are refused for 60 s. Change the request, wait, or use the service's pages",
    );
    Assert.stringMatches(
      (await read(a, { as: "other" })).error?.message ?? "",
      /^this agent's calls to fixture are refused for (?:59|60) s more \(the same read four times\)/,
      "a's other reads of the service are paused too",
    );
    Assert.equal(await calls(), 3, "the refused reads were not sent");
    Assert.equal((await read(b, { as: "same" })).status, 200, "b is not paused");

    // Five failures in a row on one connection; a 404 with Retry-After pauses no service.
    const c = await grantedClient("agent-c");
    for (let i = 0; i < 5; i++) {
      Assert.equal((await read(c, { case: "status", code: 404, as: String(i) })).status, 404);
    }
    const sixth = await read(c, { as: "fine" });
    Assert.equal(sixth.error?.reason, "busy");
    Assert.stringContains(
      sixth.error?.message ?? "",
      "the last five calls of this agent to fixture failed (400 or above)",
    );
    Assert.equal(await calls(), 9, "the sixth was not sent");
    Assert.equal((await read(b, { as: "fine" })).status, 200, "b still reads the service");
    Assert.ok(!noticeText().includes("paused until"), "the loop breaker's pause has no notice");
    for (const conn of [a, b, c]) conn.close();
  });
});

// Behaviours 48 and 49 (security review): a pause that starts while a call waits for its question
// holds for that call too, and nothing is sent after the yes.
add_task(async function a_call_asked_before_a_pause_is_not_sent_after_it() {
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("agent-b");
    // A write asks under any grant, so it waits while b's call pauses the service.
    const id = a.request("agent-api-call", {
      service: "fixture",
      operation: "addPet",
      body: { name: "Rex" },
    });
    await until(() => AgentGate.waiting.length > 0, "the write asks");
    Assert.equal((await read(b, { case: "status", code: 429 })).status, 429);
    const sent = await calls();
    AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
    const r = await a.response(id);
    Assert.equal(r.error?.reason, "busy", "the write is refused after the yes");
    Assert.stringContains(r.error?.message ?? "", "fixture asked Vimma to wait (429)");
    Assert.equal(await calls(), sent, "and not sent");
    a.close();
    b.close();
  });
});

// Behaviour 49 (security review): a failed reply counts towards the run of failures even when
// its body is one the agent's result refuses.
add_task(async function a_failure_with_a_body_the_result_refuses_still_counts() {
  await withApis("", async () => {
    const a = await grantedClient("agent-a");
    for (let i = 0; i < 5; i++) {
      const r = await read(a, { case: "status", code: 500, as: "png", status: String(i) });
      Assert.equal(r.error?.code, "failed", `failure ${i + 1} is a tool error`);
    }
    const sixth = await read(a, { as: "fine" });
    Assert.equal(sixth.error?.reason, "busy");
    Assert.stringContains(sixth.error?.message ?? "", "the last five calls of this agent");
    Assert.equal(await calls(), 5, "the sixth was not sent");
    a.close();
  });
});
