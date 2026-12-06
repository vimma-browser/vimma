/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 13 (a standing allowance for writes), behaviours 39
// to 42 and 50, decisions 37, 42 and 43. Under a grant, the question of a single write offers
// `m`, which sends it and lets up to 10 more writes of the same operation of the same service run
// without a question, each shaped like the one asked: the same body keys and query names, every
// path argument but the last as it was. Each covered write is a log row, a notice and a count in
// the status bar; the allowance ends after 10, with the grant, with a change to the service's
// file or token, and with a failed write. The fixture service takes the folder and its own file
// name as two path arguments, the first fixed under an allowance and the second free.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global writeApis -- from head_vimma_apis.js */

const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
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
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_batch.sjs`;
const FOLDER_URL = DIR.replace(/\/$/, "");
const FOLDER = FOLDER_URL.slice(FOLDER_URL.lastIndexOf("/") + 1);
const BASE = FOLDER_URL.slice(0, FOLDER_URL.lastIndexOf("/"));
const SCRIPT = "file_vimma_agent_apis_batch.sjs";
const ENTRY = `spec = "${SERVICE}?allowance"\nbase = "${BASE}"\n`;
const TOKEN = "allowance_Vimma0Test1Token";

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(async () => {
    for (const p of Services.perms.all) {
      if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
    }
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
    for (const l of await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" })) {
      await Services.logins.removeLoginAsync(l);
    }
    await OSKeyStoreTestUtils.cleanup();
  });
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById("vimma-notice")?.textContent ?? "";

/**
 * A throwaway config folder with the service file `fixture.toml` holding `entry`, in force for
 * `task` with the feature on.
 * @param {string} entry
 * @param {(dir: string) => Promise<void>} task
 */
async function withApis(entry, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-allowance");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, `[api.fixture]\n${entry}`);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload() (#1824).
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  ApiHost.rates.clear();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(dir);
  } finally {
    AgentGate.revoke();
    ApiHost.rates.clear();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/**
 * The writes the fixture got, in the order they came.
 * @returns {Promise<{ n: number, method: string, body: string }[]>}
 */
async function served() {
  const r = await fetch(`${SERVICE}?log`, { cache: "no-store" });
  return r.json();
}

/** An agent connection after its hello, with MCP on. */
async function agentClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "api-agent" } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/** A grant for `c`, made on a find answered `a`. @param {Client} c */
async function grant(c) {
  const id = c.request("agent-api-find", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
}

/**
 * A single write of the fixture.
 * @param {number} n
 * @param {{ operation?: string, folder?: string, body?: Record<string, unknown> }} [o]
 */
const write = (
  n,
  { operation = "addLabels", folder = FOLDER, body = { labels: ["triage"] } } = {},
) => ({
  service: "fixture",
  operation,
  args: { folder, script: SCRIPT, n },
  body,
});

/**
 * Sends `call` and waits for its question, which it returns with the request's id.
 * @param {Client} c @param {Record<string, unknown>} call
 */
async function asked(c, call) {
  const id = c.request("agent-api-call", call);
  return { id, q: await question() };
}

/**
 * Sends `call`, which must run without a question, and returns its response.
 * @param {Client} c @param {Record<string, unknown>} call
 */
async function unasked(c, call) {
  const r = await c.call("agent-api-call", call);
  Assert.equal(AgentGate.waiting.length, 0, "it ran without a question");
  return r;
}

/** `m` on a write of `n`, after its question showed it. @param {Client} c @param {number} n */
async function allow(c, n) {
  const { id, q } = await asked(c, write(n));
  Assert.equal(AgentGate.answer(q.id, { kind: "more" }), null);
  const r = await c.response(id);
  Assert.equal(r.result?.status, 201, "m sends the write it was pressed on");
  return q;
}

/** The allowances in force, as `service operation left`. */
const allowances = () =>
  AgentGate.writeAllowances().map((a) => {
    const d = /** @type {{ service: string, op: string }} */ (a.data);
    return `${d.service} ${d.op} ${a.left}`;
  });

add_task(async function m_sends_the_request_and_runs_the_next_writes_of_that_operation_unasked() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    // Without a grant the question has y and n only.
    const before = await asked(c, write(1));
    Assert.ok(!before.q.what.more, "no allowance is offered without a grant");
    Assert.equal(
      questionLine(before.q, { grantMinutes: 0 }).hint,
      "y send it · n stop · :mcp request shows it whole",
    );
    Assert.equal(AgentGate.answer(before.q.id, { kind: "more" }), null);
    Assert.equal(AgentGate.waiting.length, 1, "m answers nothing there");
    AgentGate.answer(before.q.id, { kind: "once" });
    await c.response(before.id);

    await grant(c);
    const { id, q } = await asked(c, write(2));
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      `y send it · m this and 10 more addLabels in ${FOLDER}, any script · n stop · ` +
        ":mcp request shows it whole",
    );
    Assert.equal(AgentGate.answer(q.id, { kind: "more" }), null);
    Assert.equal((await c.response(id)).result?.status, 201);
    await until(() => noticeText().includes("without asking"), "m says what it allows");
    Assert.stringContains(noticeText(), `and 10 more addLabels in ${FOLDER}, any script`);
    // The next writes of the operation run without a question; their bodies and numbers differ.
    Assert.equal((await unasked(c, write(3, { body: { labels: ["bug"] } }))).result?.status, 201);
    Assert.equal((await unasked(c, write(4))).result?.status, 201);
    Assert.deepEqual(
      (await served()).map((s) => [s.n, s.method, s.body]),
      [
        [1, "POST", '{"labels":["triage"]}'],
        [2, "POST", '{"labels":["triage"]}'],
        [3, "POST", '{"labels":["bug"]}'],
        [4, "POST", '{"labels":["triage"]}'],
      ],
    );
    Assert.deepEqual(allowances(), ["fixture addLabels 8"]);
    c.close();
  });
});

add_task(async function a_write_of_another_operation_still_asks() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    // Another operation of the same path and service asks, and offers its own `m`.
    // Three noes in a row would mute the agent (vimma-mcp decision 18): this one is a yes.
    const set = await asked(c, write(2, { operation: "setLabels" }));
    Assert.equal(/** @type {{ op?: string }} */ (set.q.what.more)?.op, "setLabels");
    AgentGate.answer(set.q.id, { kind: "once" });
    Assert.equal((await c.response(set.id)).result?.status, 201);
    // An operation that reads as lasting, and a DELETE, ask and never offer `m`.
    const remove = await asked(c, write(3, { operation: "removeLabels" }));
    Assert.ok(!remove.q.what.more, "removeLabels never offers m");
    Assert.ok(!questionLine(remove.q, { grantMinutes: 0 }).hint.includes(" m "));
    Assert.equal(AgentGate.answer(remove.q.id, { kind: "more" }), null, "m answers nothing there");
    AgentGate.answer(remove.q.id, { kind: "deny" });
    await c.response(remove.id);
    const clear = await asked(c, {
      service: "fixture",
      operation: "clearLabels",
      args: { folder: FOLDER, script: SCRIPT, n: 4 },
    });
    Assert.ok(!clear.q.what.more, "a DELETE never offers m");
    AgentGate.answer(clear.q.id, { kind: "deny" });
    await c.response(clear.id);
    Assert.deepEqual(allowances(), ["fixture addLabels 10"], "the allowance stays as it was");
    // A service whose file sets write_allowance = false never offers it.
    c.close();
  });
  await withApis(`${ENTRY}write_allowance = false\n`, async () => {
    const c = await agentClient();
    await grant(c);
    const { id, q } = await asked(c, write(1));
    Assert.ok(!q.what.more, "write_allowance = false: no m");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    c.close();
  });
});

add_task(async function the_eleventh_write_asks_again() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 0);
    for (let n = 1; n <= 10; n++) {
      Assert.equal((await unasked(c, write(n))).result?.status, 201, `write ${n} of 10`);
    }
    Assert.deepEqual(allowances(), [], "the allowance is spent");
    const { id, q } = await asked(c, write(11));
    Assert.ok(q.what.more, "the eleventh asks, and offers m again");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    Assert.equal((await served()).length, 11);
    c.close();
  });
});

add_task(async function each_covered_write_is_a_log_row_a_notice_and_a_status_bar_count() {
  const start = Date.now();
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    Assert.equal(AgentUi.status()?.allowance, "▲ fixture addLabels 10 left");
    await unasked(c, write(2));
    await unasked(c, write(3));
    const url = `${BASE}/${FOLDER}/${SCRIPT}?n=3`;
    await until(
      () => noticeText() === `fixture POST ${url} labels ["triage"] (allowed, 2 of 10)`,
      "each covered write is a notice with its fields and its number",
    );
    const rows = AgentGate.log.filter(
      (/** @type {GateLogRow} */ e) =>
        e.at >= start && e.tool === "vimma_api_call" && e.outcome === "allowance",
    );
    Assert.deepEqual(
      rows.map((/** @type {GateLogRow} */ e) => [e.detail, e.why]),
      [
        [`fixture POST ${url}  labels ["triage"]`, "writes of addLabels, 2 of 10"],
        [
          `fixture POST ${BASE}/${FOLDER}/${SCRIPT}?n=2  labels ["triage"]`,
          "writes of addLabels, 1 of 10",
        ],
      ],
      "a row each, with its method, whole address and body",
    );
    Assert.ok(
      AgentGate.log.some((/** @type {GateLogRow} */ e) => e.outcome === "more"),
      "the m is a row of its own",
    );
    Assert.equal(AgentUi.status()?.allowance, "▲ fixture addLabels 8 left");
    await until(
      () =>
        document
          .getElementById("vimma-statusbar")
          ?.textContent?.includes("fixture addLabels 8 left"),
      "the status bar shows the writes left",
    );
    // `:mcp` lists it with its count.
    const said = McpHost.run(
      "",
      () => {},
      () => {},
    );
    Assert.stringContains(said ?? "", "writes allowed: fixture addLabels 8 left");
    c.close();
  });
});

add_task(async function a_changed_service_file_or_token_ends_the_allowance_before_the_next_write() {
  await withApis(ENTRY, async (dir) => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    await writeApis(dir, `[api.fixture]\n${ENTRY}max_chars = 30000\n`);
    await ConfigHost.reload();
    Assert.deepEqual(allowances(), [], "a changed file ends it");
    const { id, q } = await asked(c, write(2));
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    c.close();
  });
  await withApis(`${ENTRY}auth = "token"\n`, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("fixture"));
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    Assert.deepEqual(allowances(), ["fixture addLabels 10"]);
    // The token entered again.
    Assert.ok(!(await ApiHost.storeToken("fixture", `${TOKEN}2`, s.origin)).error);
    Assert.deepEqual(allowances(), [], "a token entered again ends it");
    await allow(c, 2);
    await ApiHost.forgetToken("fixture");
    Assert.deepEqual(allowances(), [], "a token forgotten ends it");
    c.close();
  });
});

add_task(async function a_failed_covered_write_ends_the_allowance() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    const failed = await unasked(c, write(2, { body: { labels: ["fail"] } }));
    Assert.ok(failed.error || failed.result?.status === 422, "the service refused it");
    Assert.deepEqual(allowances(), [], "a failed write ends it");
    const { id, q } = await asked(c, write(3));
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    c.close();
  });
});

add_task(async function revoke_and_the_end_of_a_chat_task_end_the_allowance() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    AgentGate.revoke();
    Assert.deepEqual(allowances(), [], ":mcp revoke ends it");
    await grant(c);
    Assert.deepEqual(allowances(), [], "a new grant does not bring it back");
    const { id, q } = await asked(c, write(2));
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    await allow(c, 3);
    // A conversation's task ending ends its grant (builtin-agent B18), as endGrant does here.
    const conn = AgentGate.grants()[0]?.conn;
    Assert.ok(AgentGate.endGrant(conn));
    Assert.deepEqual(allowances(), [], "the grant's end ends it");
    c.close();
  });
});

add_task(async function a_write_with_another_body_key_or_repository_asks_and_keeps_the_allowance() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    // Another first path argument (a repository, here the folder).
    const elsewhere = await asked(c, write(2, { folder: "other" }));
    AgentGate.answer(elsewhere.q.id, { kind: "deny" });
    await c.response(elsewhere.id);
    // Another body key; a yes sends it, and makes no allowance for its shape.
    const extra = await asked(c, write(3, { body: { labels: ["x"], assignee: "me" } }));
    AgentGate.answer(extra.q.id, { kind: "once" });
    await c.response(extra.id);
    // A body longer than 2,000 characters, twice the one asked being less.
    const long = await asked(c, write(4, { body: { labels: ["x".repeat(2000)] } }));
    AgentGate.answer(long.q.id, { kind: "deny" });
    await c.response(long.id);
    Assert.deepEqual(allowances(), ["fixture addLabels 10"], "the allowance stays");
    Assert.equal((await unasked(c, write(5))).result?.status, 201, "one that fits is covered");
    Assert.deepEqual(
      (await served()).map((s) => s.n),
      [1, 3, 5],
    );
    c.close();
  });
});

add_task(async function a_list_body_is_refused_unasked_and_keeps_the_allowance() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    // recorded-apis decision 56: the standing allowance reads a published body as a JSON object;
    // a list is refused before anything is asked, so no allowance can cover one.
    const r = await c.call("agent-api-call", {
      ...write(2),
      body: [{ labels: ["triage"] }],
    });
    Assert.equal(r.error?.code, "invalid-args");
    Assert.stringContains(String(r.error?.message), "body is an object");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.deepEqual(allowances(), ["fixture addLabels 10"], "the allowance stays");
    Assert.deepEqual(
      (await served()).map((s) => s.n),
      [1],
    );
    c.close();
  });
});

add_task(async function covered_writes_count_towards_the_write_rate() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const service = ApiHost.service("fixture");
    // 28 writes of the service's 30 a minute, by another connection.
    Assert.ok("slot" in ApiHost.rates.take("write", "other", service, Date.now(), 120, 28));
    await allow(c, 1);
    Assert.equal((await unasked(c, write(2))).result?.status, 201, "the thirtieth is covered");
    const busy = await c.call("agent-api-call", write(3));
    Assert.equal(busy.error?.reason, "busy", "the thirty-first is over the write rate");
    Assert.equal(AgentGate.waiting.length, 0, "refused before anything is asked");
    Assert.deepEqual(allowances(), ["fixture addLabels 9"], "busy leaves the allowance as it was");
    Assert.equal((await served()).length, 2);
    c.close();
  });
});

// Review of Delivery 13: `m` pressed in the window, as a user answers, makes the allowance; the
// window reads every checkpoint's keys without a grant count, and `m` must still answer it.
add_task(async function m_pressed_in_the_window_makes_the_allowance() {
  await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 0]] });
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const { id } = await asked(c, write(1));
    AgentUi.answer(window);
    await until(
      () => document.getElementById("vimma-agent-prompt")?.hidden === false,
      "the line opens",
    );
    Assert.stringContains(
      document.getElementById("vimma-agent-prompt")?.textContent ?? "",
      "m this and 10 more addLabels",
      "its hint offers m",
    );
    // The arming delay is 0 here, which still waits for its timer.
    await TestUtils.waitForTick();
    await TestUtils.waitForTick();
    EventUtils.synthesizeKey("m", {});
    Assert.equal((await c.response(id)).result?.status, 201, "m sends it");
    Assert.deepEqual(allowances(), ["fixture addLabels 10"], "and makes the allowance");
    Assert.equal((await unasked(c, write(2))).result?.status, 201, "the next runs unasked");
    c.close();
  });
  await SpecialPowers.popPrefEnv();
});

add_task(async function an_operation_whose_method_changed_in_its_description_asks_again() {
  // A local description: refreshing it changes the index without changing the service's file.
  const text = await (await fetch(`${SERVICE}?allowance`, { cache: "no-store" })).text();
  const entry = `spec = "described.json"\nbase = "${BASE}"\n`;
  await withApis(entry, async (dir) => {
    const local = PathUtils.join(dir, "apis", "described.json");
    await IOUtils.writeUTF8(local, text);
    const c = await agentClient();
    await grant(c);
    await allow(c, 1);
    Assert.equal((await unasked(c, write(2))).result?.status, 201, "covered as it was");
    // addLabels becomes the PUT and setLabels the POST of the same path.
    const swapped = JSON.parse(text);
    const item = swapped.paths["/{folder}/{script}"];
    [item.post.operationId, item.put.operationId] = [item.put.operationId, item.post.operationId];
    await IOUtils.writeUTF8(local, JSON.stringify(swapped));
    Assert.ok(!(await ApiHost.refresh("fixture")).error, "the description is read again");
    const { id, q } = await asked(c, write(3));
    Assert.equal(q.what.method, "PUT", "the write asks, with the method it has now");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    Assert.deepEqual(
      (await served()).map((s) => [s.n, s.method]),
      [
        [1, "POST"],
        [2, "POST"],
      ],
    );
    c.close();
  });
});
