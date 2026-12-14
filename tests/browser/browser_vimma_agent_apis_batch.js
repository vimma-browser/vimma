/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 12 (batches of writes), behaviour 38, decisions 34
// and 44. `vimma_api_call` with `calls` sends 2 to 20 writes of one service under one question,
// asked every time with y and n only, with `:mcp request`'s list of every body opening with it.
// A yes sends exactly those requests, in order, one a second; Vimma checks the service again
// before each, and the batch stops at the first request that fails. The result says what became
// of each item. The fixture service logs each write with its number and when it came; the pace
// is timed where Vimma sends each write (sendTimes).
// Behaviour 51 (Delivery 12's second pull request): a batch of one operation is summed up and
// opens no list, a 429 with a short wait is waited out and its request sent once more, and an
// operation that declares `Idempotency-Key` gets a key, the same one again after an unknown
// outcome.

"use strict";

/* global add_setup, requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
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

// The batches are sent one request a second, and three tasks wait out a service's Retry-After
// (decision 44), so the file runs for about 45 s of real time.
requestLongerTimeout(2);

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
const { questionLine, isCheckpoint } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_batch.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_URL = `${SERVICE_BASE}/file_vimma_agent_apis_batch.sjs`;
const ENTRY = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
const TOKEN_ENTRY = `${ENTRY}auth = "token"\n`;
const TOKEN = "batch_Vimma0Test1Token";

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

/**
 * A throwaway config folder with `apis` as files of apis/, in force for `task` with the feature
 * on.
 * @param {string} apis
 * @param {(dir: string) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-batch");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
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
 * @returns {Promise<{ n: number, method: string, body: string, key: string, at: number }[]>}
 */
async function served() {
  const r = await fetch(`${SERVICE}?log`, { cache: "no-store" });
  return r.json();
}

/**
 * Starts noting when each write's channel opens, on the monotonic clock the pace keeps; `stop`
 * ends it and returns the times in order. Decision 44's second is between the requests Vimma
 * sends: ApiHost.call takes a batch's turn and then opens the channel, with nothing between them
 * that waits for a timer, a lookup or the store, and Firefox notifies http-on-opening-request
 * inside asyncOpen (nsHttpChannel::AsyncOpen). The fixture's log says when each request reached
 * the test server instead, after proxy resolution, the connection, the TLS tunnel and the
 * server's own queue: a delay that differs from one request to the next, so that two requests
 * sent a second apart may arrive closer. A wait Vimma itself added after asyncOpen would not
 * show here; ApiHost.call adds none.
 */
function sendTimes() {
  /** @type {number[]} */
  const times = [];
  /** @param {nsISupports} subject */
  const opened = (subject) => {
    const url = subject.QueryInterface(Ci.nsIChannel).URI.spec;
    if (url.startsWith(`${SERVICE}?n=`)) times.push(ChromeUtils.now());
  };
  let on = true;
  const stop = () => {
    if (on) Services.obs.removeObserver(opened, "http-on-opening-request");
    on = false;
    return times;
  };
  Services.obs.addObserver(opened, "http-on-opening-request");
  // A task that fails before its stop does not leave the observer to the next files.
  registerCleanupFunction(stop);
  return { stop };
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

/** @param {number} n @param {string} [label] @param {string} [operation] */
const item = (n, label = "triage", operation = "addLabel") => ({
  operation,
  args: { n },
  body: { labels: [label] },
});
/** @param {...[number, string?, string?]} items */
const batch = (...items) => ({
  service: "fixture",
  calls: items.map(([n, label, operation]) => item(n, label, operation)),
});
/** @param {{ items?: { header: string }[] }} [result] */
const headers = (result) => (result?.items ?? []).map((i) => i.header.replace(/ → .*$/, ""));
const lineText = (/** @type {AskedQuestion} */ q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((/** @type {{ text: string }} */ p) => p.text)
    .join("");

add_task(async function a_batch_asks_once_under_a_grant_and_sends_every_request_in_order() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    // Two operations: not summed up, so one numbered line a request (behaviour 51).
    const id = c.request("agent-api-call", batch([1], [2, "bug", "setLabels"], [3]));
    const q = await question();
    Assert.ok(isCheckpoint(q), "the batch is asked under the grant, as a checkpoint");
    Assert.equal(
      lineText(q),
      `▲ api-agent wants to send 3 requests: fixture → 1. POST ${SERVICE_URL}?n=1  labels ` +
        `["triage"] · 2. PUT ${SERVICE_URL}?n=2  labels ["bug"] · 3. POST ${SERVICE_URL}?n=3  ` +
        'labels ["triage"]',
    );
    Assert.equal((await served()).length, 0, "nothing is sent before the yes");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(AgentGate.waiting.length, 0, "one question for the whole batch");
    Assert.equal(r.result?.complete, true);
    Assert.equal(r.result?.summary, "all 3 requests sent");
    Assert.deepEqual(headers(r.result), [
      `1. sent: POST ${SERVICE_URL}?n=1`,
      `2. sent: PUT ${SERVICE_URL}?n=2`,
      `3. sent: POST ${SERVICE_URL}?n=3`,
    ]);
    Assert.deepEqual(
      (await served()).map((s) => [s.n, s.method, s.body]),
      [
        [1, "POST", '{"labels":["triage"]}'],
        [2, "PUT", '{"labels":["bug"]}'],
        [3, "POST", '{"labels":["triage"]}'],
      ],
      "exactly those requests, in that order",
    );
    // Each request is a log row with the batch it belongs to.
    const rows = AgentGate.log.filter(
      (/** @type {GateLogRow} */ e) => e.tool === "vimma_api_call" && e.outcome === "replied",
    );
    Assert.equal(rows.length, 3);
    for (const [i, row] of [...rows].reverse().entries()) {
      Assert.stringMatches(
        row.detail,
        new RegExp(`^batch \\d+, ${i + 1} of 3: fixture (POST|PUT) `),
      );
      Assert.equal(row.why, "201");
    }
    // The next batch asks again.
    const again = c.request("agent-api-call", batch([4], [5]));
    AgentGate.answer((await question()).id, { kind: "deny" });
    Assert.equal((await c.response(again)).error?.reason, "user");
    Assert.equal((await served()).length, 3, "a no sends nothing");
    c.close();
  });
});

add_task(async function a_batch_is_sent_one_request_a_second() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const sent = sendTimes();
    const id = c.request("agent-api-call", batch([1], [2], [3]));
    AgentGate.answer((await question()).id, { kind: "once" });
    Assert.equal((await c.response(id)).result?.complete, true);
    const at = sent.stop();
    Assert.equal(at.length, 3);
    Assert.equal((await served()).length, 3, "the service got each request");
    for (let i = 1; i < at.length; i++) {
      // The turn is taken on the same clock; 50 ms is left for the steps from it to the
      // channel's open, which wait for nothing but run on a main thread that the system or a
      // garbage collection may hold (997 ms was seen on two busy CPUs).
      Assert.greaterOrEqual(at[i] - at[i - 1], 950, `request ${i + 1} a second after the last`);
    }
    c.close();
  });
});

// Decision 44 is a second between writes, not a slot each second: a timer that fires late (a
// busy main thread, or macOS coalescing timers on a loaded machine) must not leave the next
// request less than a second after the late one.
add_task(async function a_late_turn_still_leaves_a_second_before_the_next() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const sent = sendTimes();
    const id = c.request("agent-api-call", batch([1], [2], [3]));
    // Holds the main thread across request 2's turn, so that its timer fires about 300 ms late:
    // from 500 ms after request 1's channel opens to 1300 ms after, timed from that channel
    // rather than from a poll of the fixture's log, so that the block covers the turn (due a
    // second after request 1) with room on both sides.
    const held = new Promise((resolve) => {
      /** @param {nsISupports} subject */
      const opened = (subject) => {
        const url = /** @type {nsIChannel} */ (subject).URI?.spec ?? "";
        if (!url.startsWith(`${SERVICE}?n=`)) return;
        Services.obs.removeObserver(opened, "http-on-modify-request");
        const first = Date.now();
        setTimeout(() => {
          while (Date.now() < first + 1300) {
            // Busy on purpose: a sleep would let the timer fire on time.
          }
          resolve(undefined);
        }, 500);
      };
      Services.obs.addObserver(opened, "http-on-modify-request");
    });
    AgentGate.answer((await question()).id, { kind: "once" });
    await held;
    Assert.equal((await c.response(id)).result?.complete, true);
    const at = sent.stop();
    Assert.equal(at.length, 3);
    Assert.equal((await served()).length, 3, "the service got each request");
    Assert.greater(at[1] - at[0], 1200, "request 2 was held up");
    Assert.greaterOrEqual(at[2] - at[1], 950, "request 3 a second after the late request 2");
    c.close();
  });
});

// Decision 44's second counts from the channel's open, not from the turn taken just before it:
// the main thread held between the two (a garbage collection, a busy runner; 987 ms between two
// writes on the macOS job) must not shorten the gap to the next request. The first channel's
// open is held here for 100 ms, in the observer the open notifies.
add_task(async function a_channel_held_at_its_open_still_leaves_a_second_before_the_next() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    /** @type {number[]} */
    const at = [];
    /** @param {nsISupports} subject */
    const opening = (subject) => {
      if (!subject.QueryInterface(Ci.nsIChannel).URI.spec.startsWith(`${SERVICE}?n=`)) return;
      if (at.length === 0) {
        const until = ChromeUtils.now() + 100;
        while (ChromeUtils.now() < until) {
          // Busy on purpose: the open itself is what is held.
        }
      }
      at.push(ChromeUtils.now());
    };
    Services.obs.addObserver(opening, "http-on-opening-request");
    try {
      const id = c.request("agent-api-call", batch([1], [2]));
      AgentGate.answer((await question()).id, { kind: "once" });
      Assert.equal((await c.response(id)).result?.complete, true);
    } finally {
      Services.obs.removeObserver(opening, "http-on-opening-request");
    }
    Assert.equal(at.length, 2);
    Assert.greaterOrEqual(
      /** @type {number} */ (at[1]) - /** @type {number} */ (at[0]),
      1000,
      "request 2 a whole second after request 1's channel opened",
    );
    c.close();
  });
});

add_task(async function mcp_request_shows_every_body_of_the_batch() {
  await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 0]] });
  const view = () =>
    /** @type {HTMLElement | null} */ (document.getElementById("vimma-request-view"));
  const viewOpen = () => view()?.hidden === false;
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2, "bug", "setLabels"]));
    const q = await question();
    AgentUi.answer(window);
    // Behaviour 51: a batch that is not summed up opens the list with its question.
    await until(viewOpen, "the list opens with the question");
    const shown = /** @type {HTMLElement} */ (view());
    Assert.equal(
      shown.querySelector(".vimma-request-view-title")?.textContent,
      "▲ api-agent wants to send 2 requests: fixture",
    );
    Assert.equal(
      shown.querySelector(".vimma-request-view-body")?.textContent,
      [
        `1. POST ${SERVICE_URL}?n=1`,
        '{\n  "labels": [\n    "triage"\n  ]\n}',
        "",
        `2. PUT ${SERVICE_URL}?n=2`,
        '{\n  "labels": [\n    "bug"\n  ]\n}',
      ].join("\n"),
      "every request, numbered, with its body whole",
    );
    // Its keys are its own: y does not answer the question behind it.
    EventUtils.synthesizeKey("y");
    Assert.deepEqual(
      AgentGate.waiting.map((/** @type {AskedQuestion} */ w) => w.id),
      [q.id],
      "the question still waits",
    );
    EventUtils.synthesizeKey("q");
    await until(() => !viewOpen(), "q closes the list");
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.reason, "user");
    Assert.ok(!viewOpen(), "the list does not come back");
    c.close();
  });
  await SpecialPowers.popPrefEnv();
});

add_task(async function the_request_list_opens_with_a_batch_that_is_not_summed_up() {
  const viewOpen = () => document.getElementById("vimma-request-view")?.hidden === false;
  await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 0]] });
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    // A single write's question opens no list.
    const one = c.request("agent-api-call", { service: "fixture", ...item(1) });
    const single = await question();
    AgentUi.answer(window);
    await until(
      () => document.getElementById("vimma-agent-prompt")?.hidden === false,
      "the line opens",
    );
    Assert.ok(!viewOpen(), "a single write opens no list");
    AgentGate.answer(single.id, { kind: "deny" });
    await c.response(one);
    // A batch of one operation is summed up, and its question opens no list (behaviour 51).
    const summed = c.request("agent-api-call", batch([1], [2]));
    const sq = await question();
    AgentUi.answer(window);
    await until(
      () => document.getElementById("vimma-agent-prompt")?.hidden === false,
      "the summed-up batch's line opens",
    );
    Assert.stringContains(lineText(sq), `2× POST ${SERVICE_URL}?n={n}`);
    Assert.ok(!viewOpen(), "a summed-up batch opens no list");
    AgentGate.answer(sq.id, { kind: "deny" });
    await c.response(summed);
    const id = c.request("agent-api-call", batch([1], [2, "triage", "setLabels"]));
    const q = await question();
    AgentUi.answer(window);
    await until(viewOpen, "the batch's list opens with its question");
    EventUtils.synthesizeKey("q");
    await until(() => !viewOpen(), "q closes it");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    c.close();
  });
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_changed_file_or_token_while_the_batch_waits_sends_nothing() {
  await withApis(ENTRY, async (dir) => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2]));
    const q = await question();
    await writeApis(dir, `${ENTRY}max_chars = 5000\n`);
    await ConfigHost.reload();
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.reason, "changed", "the batch is denied as changed");
    Assert.equal((await served()).length, 0, "nothing was sent");
    c.close();
  });
  await withApis(TOKEN_ENTRY, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("fixture"));
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2]));
    const q = await question();
    await ApiHost.forgetToken("fixture");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.complete, false);
    Assert.deepEqual(headers(r.result), [
      '1. failed: fixture needs a token (auth = "token") and has none: tell the user to run ' +
        ":api token fixture on its own and type the token in the masked field it opens; nothing " +
        "was sent",
      "2. not sent",
    ]);
    Assert.equal((await served()).length, 0, "nothing was sent without the token");
    c.close();
  });
});

// agent-apis behaviour 63: a write of a batch whose 401 refuses the token marks the service and
// says so once, as a single call does.
add_task(async function a_401_in_a_batch_marks_the_token_refused_with_its_notice() {
  await withApis(TOKEN_ENTRY, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("fixture"));
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    document.getElementById("vimma-notice")?.replaceChildren();
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1, "refused"], [2]));
    AgentGate.answer((await question()).id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.complete, false, "the batch stops at the 401");
    await until(
      () =>
        (document.getElementById("vimma-notice")?.textContent ?? "").includes(
          "fixture: token refused (401), run :api token fixture",
        ),
      "the notice names the service and the command",
    );
    Assert.ok(
      (await ApiHost.list()).find((row) => row.name === "fixture")?.refused,
      "the service is marked",
    );
    await ApiHost.forgetToken("fixture");
    c.close();
  });
});

add_task(async function a_change_during_the_batch_stops_it_there() {
  await withApis(ENTRY, async (dir) => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2], [3]));
    AgentGate.answer((await question()).id, { kind: "once" });
    await until(async () => (await served()).length === 1, "the first request is sent");
    // Within the second before the next request, the user changes the service's file.
    await writeApis(dir, `${ENTRY}max_chars = 5000\n`);
    await ConfigHost.reload();
    const r = await c.response(id);
    Assert.equal(r.result?.complete, false);
    Assert.equal(
      r.result?.summary,
      "the batch stopped at request 2 of 3 (failed): 1 sent before it, 1 not sent",
    );
    Assert.deepEqual(headers(r.result), [
      `1. sent: POST ${SERVICE_URL}?n=1`,
      "2. failed: fixture's file or its token changed after the user was asked; nothing was sent",
      "3. not sent",
    ]);
    Assert.equal((await served()).length, 1, "nothing after the change");
    c.close();
  });
});

add_task(async function the_batch_stops_at_the_first_failed_request() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2, "fail"], [3]));
    AgentGate.answer((await question()).id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.complete, false);
    Assert.deepEqual(headers(r.result), [
      `1. sent: POST ${SERVICE_URL}?n=1`,
      `2. failed: POST ${SERVICE_URL}?n=2`,
      "3. not sent",
    ]);
    Assert.stringContains(
      r.result?.items?.[1]?.header ?? "",
      "422 application/json, 27 characters · the service refused the arguments (422)",
    );
    Assert.stringContains(r.result?.items?.[1]?.body ?? "", "no such label", "with its reply");
    Assert.deepEqual(
      (await served()).map((s) => s.n),
      [1, 2],
      "the rest are not sent",
    );
    const row = AgentGate.log.find(
      (/** @type {GateLogRow} */ e) => e.tool === "vimma_api_call" && e.why === "not sent",
    );
    Assert.stringMatches(row?.detail ?? "", /^batch \d+, 3 of 3: /, "the unsent one is logged");
    Assert.equal(row?.outcome, "stopped");
    c.close();
  });
});

add_task(async function a_timeout_is_reported_as_outcome_unknown() {
  const before = ApiHost.limits.callTimeoutMs;
  ApiHost.limits.callTimeoutMs = 1500;
  try {
    await withApis(ENTRY, async () => {
      const c = await agentClient();
      const id = c.request("agent-api-call", batch([1], [2, "slow"], [3]));
      AgentGate.answer((await question()).id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(
        r.result?.summary,
        "the batch stopped at request 2 of 3 (outcome unknown): 1 sent before it, 1 not sent",
      );
      Assert.equal(
        r.result?.items?.[1]?.header,
        "2. outcome unknown: example.com did not answer within 2 s, and the service may have " +
          "made the change: read it before you send this write again",
      );
      Assert.equal(r.result?.items?.[2]?.header, "3. not sent");
      // A single write that times out says the same.
      const one = c.request("agent-api-call", { service: "fixture", ...item(4, "slow") });
      AgentGate.answer((await question()).id, { kind: "once" });
      const single = await c.response(one);
      Assert.stringContains(single.error?.message ?? "", "outcome unknown: example.com");
      Assert.deepEqual(
        (await served()).map((s) => s.n),
        [1, 2, 4],
      );
      c.close();
    });
  } finally {
    ApiHost.limits.callTimeoutMs = before;
  }
});

add_task(async function n_sends_nothing_and_counts_once_towards_the_mute() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const deny = async (/** @type {object} */ args) => {
      const id = c.request("agent-api-call", args);
      AgentGate.answer((await question()).id, { kind: "deny" });
      return c.response(id);
    };
    Assert.equal((await deny(batch([1], [2], [3]))).error?.reason, "user");
    // Three noes in a row mute: the batch's no is one of them, not three.
    Assert.equal((await deny({ service: "fixture", ...item(4) })).error?.reason, "user");
    Assert.equal((await deny({ service: "fixture", ...item(5) })).error?.reason, "user");
    const muted = await c.call("agent-api-call", batch([6], [7]));
    Assert.equal(muted.error?.reason, "muted", "the fourth is denied unasked");
    Assert.equal((await served()).length, 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_batch_over_the_write_rate_is_refused_before_asking() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const twenty = Array.from({ length: 20 }, (_, i) => /** @type {[number]} */ ([i + 1]));
    const id = c.request("agent-api-call", batch(...twenty));
    AgentGate.answer((await question()).id, { kind: "deny" });
    await c.response(id);
    // A batch counts each item towards the 30 writes a minute, asked or not.
    const eleven = twenty.slice(0, 11);
    const r = await c.call("agent-api-call", batch(...eleven));
    Assert.equal(r.error?.reason, "busy");
    Assert.stringContains(r.error?.message ?? "", "too many vimma_api_call writes");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal((await served()).length, 0, "nothing was sent");
    c.close();
  });
});

// Its security review: an agent that withdraws the call (MCP's notifications/cancelled, or the
// stop of Vimma's own agent) or disconnects gets nothing more sent after the yes.
add_task(async function a_withdrawn_or_closed_batch_sends_nothing_more() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2], [3]));
    AgentGate.answer((await question()).id, { kind: "once" });
    await until(async () => (await served()).length === 1, "the first request is sent");
    const cancelled = await c.call("agent-cancel", { id });
    Assert.equal(cancelled.result?.cancelled, true, "the running batch takes the cancel");
    const r = await c.response(id);
    Assert.deepEqual(headers(r.result), [
      `1. sent: POST ${SERVICE_URL}?n=1`,
      "2. failed: the agent withdrew the call; nothing more was sent",
      "3. not sent",
    ]);
    const d = await agentClient();
    d.request("agent-api-call", batch([4], [5], [6]));
    AgentGate.answer((await question()).id, { kind: "once" });
    await until(async () => (await served()).length === 2, "the second batch's first is sent");
    d.close();
    // Past the second in which the next request would have gone.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    Assert.deepEqual(
      (await served()).map((s) => s.n),
      [1, 4],
      "nothing more after the withdrawal or the close",
    );
    c.close();
  });
});

// Its security review: two batches to one service share the pace of one request a second.
add_task(async function two_batches_to_one_service_share_the_pace() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const d = await agentClient();
    const sent = sendTimes();
    const one = c.request("agent-api-call", batch([1], [2]));
    AgentGate.answer((await question()).id, { kind: "once" });
    const two = d.request("agent-api-call", batch([3], [4]));
    AgentGate.answer((await question()).id, { kind: "once" });
    await c.response(one);
    await d.response(two);
    const at = sent.stop();
    Assert.equal(at.length, 4);
    Assert.equal((await served()).length, 4, "the service got each request");
    for (let i = 1; i < at.length; i++) {
      Assert.greaterOrEqual(at[i] - at[i - 1], 950, `request ${i + 1} a second after the last`);
    }
    c.close();
    d.close();
  });
});

// agent-apis behaviour 58 (M84) for a batch, as for a single call: a service the user turned
// off is refused before anything is asked, with the words that say so.
add_task(async function a_batch_to_a_turned_off_service_is_refused_unasked() {
  await withApis(`${ENTRY}enabled = false\n`, async () => {
    const c = await agentClient();
    const r = await c.call("agent-api-call", batch([1], [2]));
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "is turned off by the user");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal((await served()).length, 0, "nothing was sent");
    c.close();
  });
});

// Behaviour 51: a batch of one operation is summed up in its question, what is equal once and
// what differs as a range or a list, and `:mcp log` keeps the same words.
add_task(async function a_batch_of_one_operation_is_summed_up() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([31], [32], [33], [34]));
    const q = await question();
    Assert.equal(
      lineText(q),
      `▲ api-agent wants to send 4 requests: fixture → 4× POST ${SERVICE_URL}?n={n}  labels ` +
        '["triage"] · n 31–34',
    );
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      "y send all 4 · n stop · :mcp request shows them whole",
    );
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    const row = AgentGate.log.find(
      (/** @type {GateLogRow} */ e) =>
        e.tool === "vimma_api_call" && /^batch \d+: /.test(e.detail ?? ""),
    );
    Assert.stringMatches(row?.detail ?? "", /^batch \d+: fixture 4 requests: 4× POST /);
    // Labels that differ are listed, in order.
    const two = c.request("agent-api-call", batch([1, "a"], [2, "b"]));
    const listed = await question();
    Assert.stringContains(lineText(listed), 'labels ["a"], ["b"] · n 1–2');
    AgentGate.answer(listed.id, { kind: "deny" });
    await c.response(two);
    Assert.equal((await served()).length, 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_429_with_a_short_wait_is_waited_out_and_the_request_sent_once_more() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1], [2, "busy-once"], [3]));
    AgentGate.answer((await question()).id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.complete, true, "the batch went on after the wait");
    Assert.deepEqual(headers(r.result), [
      `1. sent: POST ${SERVICE_URL}?n=1`,
      `2. sent after a wait of 1 s (429): POST ${SERVICE_URL}?n=2`,
      `3. sent: POST ${SERVICE_URL}?n=3`,
    ]);
    const log = await served();
    Assert.deepEqual(
      log.map((s) => s.n),
      [1, 2, 2, 3],
      "the refused request once more, then the rest",
    );
    Assert.greaterOrEqual(log[2].at - log[1].at, 950, "after the wait the service named");
    c.close();
  });
});

add_task(async function a_long_wait_or_a_second_refusal_stops_the_batch() {
  /** @type {[string, number[], string][]} */
  const cases = [
    ["busy", [1, 2, 2], `2. failed after a wait of 1 s (429): POST ${SERVICE_URL}?n=2`],
    ["busy-long", [1, 2], `2. failed: POST ${SERVICE_URL}?n=2`],
    ["busy-unnamed", [1, 2], `2. failed: POST ${SERVICE_URL}?n=2`],
  ];
  for (const [label, sent, header] of cases) {
    await withApis(ENTRY, async () => {
      const c = await agentClient();
      const id = c.request("agent-api-call", batch([1], [2, label], [3]));
      AgentGate.answer((await question()).id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.result?.complete, false, `${label}: the batch stopped`);
      Assert.deepEqual(headers(r.result), [
        `1. sent: POST ${SERVICE_URL}?n=1`,
        header,
        "3. not sent",
      ]);
      Assert.deepEqual(
        (await served()).map((s) => s.n),
        sent,
        `${label}: what the service got`,
      );
      // Behaviour 48: the service is paused, so the next call is refused unsent.
      const next = await c.call("agent-api-call", batch([4], [5]));
      Assert.equal(next.error?.reason, "busy", `${label}: the service is paused`);
      c.close();
    });
  }
});

add_task(async function an_idempotency_key_is_sent_where_the_operation_declares_one() {
  const before = ApiHost.limits.callTimeoutMs;
  ApiHost.limits.callTimeoutMs = 1500;
  try {
    await withApis(ENTRY, async () => {
      const c = await agentClient();
      /** @param {object} args */
      const write = async (args) => {
        const id = c.request("agent-api-call", { service: "fixture", ...args });
        AgentGate.answer((await question()).id, { kind: "once" });
        return c.response(id);
      };
      // A write that timed out, sent again byte for byte, carries the same key.
      Assert.stringContains((await write(item(1, "slow"))).error?.message ?? "", "outcome unknown");
      await write(item(1, "slow"));
      // Answered, the same write gets a new key the next time.
      await write(item(2));
      await write(item(2));
      // An operation that declares no key gets none.
      await write(item(3, "triage", "setLabels"));
      const keys = (await served()).map((s) => s.key);
      Assert.equal(keys.length, 5);
      Assert.stringMatches(
        keys[0],
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
      Assert.equal(keys[1], keys[0], "the same key after an unknown outcome");
      Assert.notEqual(keys[2], keys[1], "another write, another key");
      Assert.notEqual(keys[3], keys[2], "a new key after an answer");
      Assert.equal(keys[4], "", "no key where none is declared");
      c.close();
    });
  } finally {
    ApiHost.limits.callTimeoutMs = before;
  }
});

// Its review: a withdrawal while the batch waits out a 429 ends the wait at once, and nothing
// more is sent.
add_task(async function a_withdrawal_ends_the_wait_after_a_429() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", batch([1, "busy-30"], [2]));
    AgentGate.answer((await question()).id, { kind: "once" });
    await until(async () => (await served()).length === 1, "the first request is refused");
    const at = Date.now();
    Assert.equal((await c.call("agent-cancel", { id })).result?.cancelled, true);
    const r = await c.response(id);
    Assert.less(Date.now() - at, 5000, "the wait ended at once");
    Assert.deepEqual(headers(r.result), [
      "1. failed after a wait of 30 s (429): the agent withdrew the call; nothing more was sent",
      "2. not sent",
    ]);
    Assert.equal((await served()).length, 1, "nothing more was sent");
    c.close();
  });
});
