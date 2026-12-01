/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 6 (writes), behaviours 17 to 19, decisions 15, 16 and
// 25. A write (an operation that is not a read) asks every time, under any grant, with y and n
// only, showing the method, the whole address and the body's top-level fields; its yes makes no
// grant. `write = false` refuses it before anything is asked. Vimma builds the request before
// the question and sends exactly that request after the yes, only while the service's entry is
// still the one it was built from. The fixture service echoes what a write sent.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder, writeApis -- from head_vimma_apis.js */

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
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_URL = `${SERVICE_BASE}/file_vimma_agent_apis_service.sjs`;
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
 * A throwaway config folder with the services of `apis` as files of apis/, in force for `task`
 * with the feature on.
 * @param {string} apis
 * @param {(paths: { dir: string, apis: string }) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-write");
  const paths = { dir, apis: apisFolder(dir) };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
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
    await task(paths);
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

/**
 * A grant for `c`, made on a find answered `a`.
 * @param {Client} c
 */
async function grant(c) {
  const id = c.request("agent-api-find", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
  Assert.equal(AgentGate.grants().length, 1, "the connection has a grant");
}

/** @param {AskedQuestion} q */
const lineOf = (q) => questionLine(q, { grantMinutes: 0 });

/** What the fixture echoes of a write. */
/** @typedef {{ method: string, body: string, contentType: string, origin: string, cookie: string }} Echo */

/** @param {{ body?: string }} result */
const echoOf = (result) => {
  const body = String(result.body ?? "");
  const json = body.slice(body.indexOf("\n") + 1, body.lastIndexOf("\n"));
  return /** @type {Echo} */ (JSON.parse(json));
};

const ADD = { service: "fixture", operation: "addPet", body: { name: "Rex", note: "a good dog" } };

add_task(async function a_write_asks_under_a_grant_with_method_address_and_body() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", ADD);
    const q = await question();
    Assert.equal(q.tool, "vimma_api_call", "the write is asked under the grant");
    const line = lineOf(q);
    Assert.equal(
      line.parts.map((p) => p.text).join(""),
      `▲ api-agent wants to send a request: fixture → POST ${SERVICE_URL}` +
        '  name "Rex", note "a good dog"',
      "the question shows the method, the whole address and each field",
    );
    // Delivery 13 (behaviour 50): under a grant the question also offers `m`, the standing
    // allowance of browser_vimma_agent_apis_allowance.js; no other key sends it.
    Assert.equal(
      line.hint,
      "y send it · m this and 10 more addPet · n stop · :mcp request shows it whole",
      "y, m and n only",
    );
    Assert.equal(await calls(), 0, "nothing is sent before the yes");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200);
    await until(
      () => noticeText().includes("allowed sending the request to POST example.com"),
      "the yes's notice says where the request goes",
    );
    // A DELETE without a body asks too, and says it has none.
    const delId = c.request("agent-api-call", { service: "fixture", operation: "deletePets" });
    const del = await question();
    Assert.stringContains(
      lineOf(del)
        .parts.map((p) => p.text)
        .join(""),
      `→ DELETE ${SERVICE_URL}  no body`,
    );
    AgentGate.answer(del.id, { kind: "once" });
    Assert.equal((await c.response(delId)).result?.status, 200);
    Assert.equal(await calls(), 2);
    c.close();
  });
});

add_task(async function its_yes_makes_no_grant_and_the_body_shown_is_the_body_sent() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", ADD);
    const q = await question();
    // `a` on a write is a yes for that request only: it makes no grant (behaviour 17).
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200);
    Assert.equal(AgentGate.grants().length, 0, "the yes made no grant");
    const echo = echoOf(/** @type {{ body?: string }} */ (r.result));
    Assert.equal(echo.method, "POST");
    Assert.equal(echo.body, JSON.stringify(ADD.body), "the body sent is the body asked about");
    Assert.equal(echo.contentType, "application/json");
    Assert.equal(echo.origin, REQUEST_ORIGIN, "a write carries Vimma's own request origin");
    Assert.equal(echo.cookie, "", "and no cookie");
    const row = AgentGate.log.find(
      (/** @type {GateLogRow} */ e) => e.tool === "vimma_api_call" && e.outcome !== "replied",
    );
    Assert.equal(
      row?.detail,
      `fixture POST ${SERVICE_URL}  name "Rex", note "a good dog"`,
      ":mcp log has the body as the question showed it",
    );
    Assert.equal(row?.outcome, "checkpoint-yes");
    // The next write asks again.
    const again = c.request("agent-api-call", ADD);
    const q2 = await question();
    AgentGate.answer(q2.id, { kind: "deny" });
    Assert.equal((await c.response(again)).error?.code, "denied");
    c.close();
  });
});

add_task(async function n_sends_nothing() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", ADD);
    AgentGate.answer((await question()).id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied");
    Assert.equal(r.error?.reason, "user");
    Assert.equal(await calls(), 0, "nothing was sent");
    Assert.equal(AgentGate.grants().length, 1, "a no to a write leaves the grant in force");
    Assert.equal(
      (await c.call("agent-api-call", { service: "fixture", operation: "listPets" })).result
        ?.status,
      200,
      "reads still run under the grant",
    );
    c.close();
  });
});

add_task(async function write_false_refuses_before_asking() {
  await withApis(`${SERVICE_ENTRY}write = false\n`, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.call("agent-api-call", ADD);
    Assert.equal(r.error?.code, "invalid-args");
    Assert.stringContains(r.error?.message ?? "", "write = false in its file");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_changed_entry_after_the_question_sends_nothing() {
  await withApis(SERVICE_ENTRY, async ({ dir }) => {
    const c = await agentClient();
    for (const changed of [
      // Reads only now: the write must not go out on the yes given before.
      `${SERVICE_ENTRY}write = false\n`,
      // Any other change to the entry, such as its reply cap.
      `${SERVICE_ENTRY}max_chars = 5000\n`,
    ]) {
      await writeApis(dir, SERVICE_ENTRY);
      await ConfigHost.reload();
      const id = c.request("agent-api-call", ADD);
      const q = await question();
      await writeApis(dir, changed);
      await ConfigHost.reload();
      AgentGate.answer(q.id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.error?.reason, "changed", changed);
      Assert.stringContains(r.error?.message ?? "", "changed after the user was asked");
    }
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});

add_task(async function three_noes_mute_as_for_page_tools() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    for (let i = 0; i < 3; i++) {
      const id = c.request("agent-api-call", ADD);
      AgentGate.answer((await question()).id, { kind: "deny" });
      Assert.equal((await c.response(id)).error?.reason, "user");
    }
    const muted = await c.call("agent-api-call", ADD);
    Assert.equal(muted.error?.reason, "muted", "the fourth is denied unasked");
    Assert.equal(AgentGate.waiting.length, 0);
    Assert.equal(await calls(), 0);
    c.close();
  });
});

// Delivery 6's security review: `x` on a write is a plain no that mutes nothing, `a` there
// neither makes nor lengthens a grant, and a body with more fields than the question can show is
// refused before anything is asked.
add_task(async function x_and_a_on_a_write_change_no_grant_or_mute() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const before = AgentGate.grants().map((/** @type {{ until: number }} */ g) => g.until);
    const xId = c.request("agent-api-call", ADD);
    AgentGate.answer((await question()).id, { kind: "mute" });
    Assert.equal((await c.response(xId)).error?.reason, "user", "x is a plain no");
    const aId = c.request("agent-api-call", ADD);
    AgentGate.answer((await question()).id, { kind: "grant", minutes: 600 });
    Assert.equal((await c.response(aId)).result?.status, 200, "a sends that one write");
    Assert.deepEqual(
      AgentGate.grants().map((/** @type {{ until: number }} */ g) => g.until),
      before,
      "the grant is as it was",
    );
    const read = await c.call("agent-api-call", { service: "fixture", operation: "listPets" });
    Assert.equal(read.result?.status, 200, "not muted: reads still run under the grant");
    Assert.equal(await calls(), 2);
    c.close();
  });
});

add_task(async function a_body_with_more_fields_than_the_question_shows_is_refused() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    const body = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`f${i}`, i]));
    const r = await c.call("agent-api-call", { service: "fixture", operation: "addPet", body });
    Assert.equal(r.error?.code, "invalid-args");
    Assert.stringContains(r.error?.message ?? "", "33 top-level fields");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});

// Delivery 8 (behaviour 17): the question cuts each body value at 40 columns, so `:mcp request`
// shows the waiting write whole, as the frozen request a yes sends; `:` on the write's question
// opens the command line for it. Neither answers the question, and keys in the view are its own.
add_task(async function mcp_request_shows_the_waiting_write_whole() {
  await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 0]] });
  const line = () =>
    /** @type {HTMLElement | null} */ (document.getElementById("vimma-agent-prompt"));
  const view = () =>
    /** @type {HTMLElement | null} */ (document.getElementById("vimma-request-view"));
  const viewOpen = () => view()?.hidden === false;
  await withApis(SERVICE_ENTRY, async () => {
    await focusContent(gBrowser.selectedBrowser);
    EventUtils.synthesizeKey(":", { shiftKey: true });
    EventUtils.sendString("mcp request");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(() => noticeText() === "mcp: no agent question is waiting", "nothing waits yet");
    const c = await agentClient();
    const note = "n".repeat(120);
    const body = { name: "Rex\u200b", note, tags: [{ id: 1, name: "dog" }] };
    const id = c.request("agent-api-call", { service: "fixture", operation: "addPet", body });
    const q = await question();
    Assert.stringContains(
      lineOf(q)
        .parts.map((p) => p.text)
        .join(""),
      "(120 characters)",
      "the question cuts the long value",
    );
    AgentUi.answer(window);
    await until(() => line()?.hidden === false, "the question line opens");
    EventUtils.synthesizeKey(":", { shiftKey: true });
    await until(() => line()?.hidden !== false, "':' sends the line back to waiting");
    EventUtils.sendString("mcp request");
    EventUtils.synthesizeKey("KEY_Enter");
    await until(viewOpen, "the request opens");
    const shown = /** @type {HTMLElement} */ (view());
    Assert.equal(
      shown.querySelector(".vimma-request-view-title")?.textContent,
      `▲ api-agent wants to send a request: fixture → POST ${SERVICE_URL}`,
    );
    Assert.equal(
      shown.querySelector(".vimma-request-view-body")?.textContent,
      [
        "{",
        '  "name": "Rex\\u200b",',
        `  "note": "${note}",`,
        '  "tags": [',
        "    {",
        '      "id": 1,',
        '      "name": "dog"',
        "    }",
        "  ]",
        "}",
      ].join("\n"),
      "every value whole, the invisible character escaped",
    );
    // The view's keys are its own: y does not answer, j scrolls, q closes.
    for (const key of ["y", "a", "j"]) EventUtils.synthesizeKey(key);
    Assert.deepEqual(
      AgentGate.waiting.map((/** @type {AskedQuestion} */ w) => w.id),
      [q.id],
      "the question still waits, unanswered",
    );
    EventUtils.synthesizeKey("q");
    await until(() => !viewOpen(), "q closes the view");
    Assert.equal(AgentGate.waiting.length, 1, "the question still waits");
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.reason, "user");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
  await SpecialPowers.popPrefEnv();
});

// Delivery 8's review: the view shows one question, the one the line shows, and only while it
// waits: once that question is answered, withdrawn or timed out the view closes and says so, so
// a new question with other values never sits behind an old body. Not in a private window.
add_task(async function the_request_view_follows_its_question_and_stays_out_of_private_windows() {
  const view = () =>
    /** @type {HTMLElement | null} */ (document.getElementById("vimma-request-view"));
  const viewOpen = () => view()?.hidden === false;
  /** @param {string} line @param {BrowserWindow} win */
  const run = async (line, win) => {
    if (win === window) await focusContent(win.gBrowser.selectedBrowser);
    else await SimpleTest.promiseFocus(win.gBrowser.selectedBrowser);
    EventUtils.synthesizeKey(":", { shiftKey: true }, win);
    EventUtils.sendString(line, win);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
  };
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    // A read waits first: the line shows it, so there is no write to show.
    const readId = c.request("agent-api-call", { service: "fixture", operation: "listPets" });
    const read = await question();
    const writeId = c.request("agent-api-call", ADD);
    await until(() => AgentGate.waiting.length === 2, "the write waits behind the read");
    await run("mcp request", window);
    await until(
      () => noticeText() === "mcp: the waiting question has no text to show",
      "only the question the line shows",
    );
    Assert.ok(!viewOpen());
    AgentGate.answer(read.id, { kind: "deny" });
    await c.response(readId);
    const write = await question();
    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      await run("mcp request", priv);
      await until(
        () =>
          (priv.document.getElementById(NOTICE_ID)?.textContent ?? "") ===
          "mcp: agent requests are shown in a normal window",
        "refused in a private window",
      );
      Assert.ok(priv.document.getElementById("vimma-request-view")?.hidden !== false);
    } finally {
      await BrowserTestUtils.closeWindow(priv);
    }
    await run("mcp request", window);
    await until(viewOpen, "the write's view opens");
    // Its question ends while the view is open, as a timeout or a withdrawn call would end it.
    AgentGate.answer(write.id, { kind: "deny" });
    await until(() => !viewOpen(), "the view closes with its question");
    await until(() => noticeText() === "mcp: that question is no longer waiting", "and says why");
    Assert.equal((await c.response(writeId)).error?.reason, "user");
    Assert.equal(await calls(), 0);
    c.close();
  });
});

// agent-apis behaviour 56, decision 49: a write whose body is longer than 500 characters says on
// its question that the body is not shown whole; `:mcp request` shows it.
add_task(async function a_long_body_says_it_is_not_shown_whole() {
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    const note = Array.from({ length: 70 }, (_, i) => `part ${i}`).join(", ");
    const id = c.request("agent-api-call", { ...ADD, body: { name: "Rex", note } });
    const q = await question();
    const line = lineOf(q);
    const text = line.parts.map((p) => p.text).join("");
    const chars = JSON.stringify({ name: "Rex", note }).length;
    Assert.greater(chars, 500);
    Assert.ok(
      text.endsWith(` · the body (${chars} characters) is not shown whole`),
      `the question says so: ${text}`,
    );
    Assert.equal(line.hint, "y send it · n stop · :mcp request shows it whole");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    // A short body says nothing of the kind.
    const short = c.request("agent-api-call", ADD);
    const sq = await question();
    Assert.ok(
      !lineOf(sq)
        .parts.map((p) => p.text)
        .join("")
        .includes("not shown whole"),
    );
    AgentGate.answer(sq.id, { kind: "deny" });
    await c.response(short);
    c.close();
  });
});
