/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 5, 14 to 19, 21 and 22, decisions 4, 7, 10 and
// 27. An agent proposes operations of a stopped recording's seen list (seeded here as a recording
// of the fixture shop leaves it, head_vimma_api_record.js); Vimma refuses an id it did not
// record before anything is asked, asks one question with t, k and n, and `k` writes the
// service's two files, mode 0600, with `write = true` when it kept a write. The calls of a kept
// recorded service are browser_vimma_api_record_call.js's.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder, proposalQuestion, writeApis -- from head_vimma_apis.js */
/* global shopDescription, seedShopSeen, tidyShop -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-commands.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { apiView } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/api-ops.mjs");
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

const PURPOSE = "weekly groceries";
const READ = "get-api-basket";
const READ2 = "get-api-products-p1";
const WRITE = "post-api-basket-items";
const WRITE2 = "patch-api-basket-items-p1";
const NOTICE_ID = "vimma-notice";

registerCleanupFunction(async () => {
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
/** The question line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/**
 * A throwaway config folder with `apis` as files of apis/ when it is not null, MCP on, and the
 * shop's seen list `shop` seeded, for `task`.
 * @param {{ apis?: string | null, seed?: boolean }} options
 * @param {(paths: { folder: string, toml: string, json: string }) => Promise<void>} task
 */
async function withRecorded({ apis = null, seed = true }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-api-record-propose");
  const folder = apisFolder(dir);
  const paths = {
    folder,
    toml: PathUtils.join(folder, "shop.toml"),
    json: PathUtils.join(folder, "shop.recorded.json"),
  };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  if (apis !== null) await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
      ["security.dialog_enable_delay", 0],
      [MCP_ENABLED_PREF, true],
    ],
  });
  await VimmaControl.settled();
  if (seed) seedShopSeen();
  try {
    await ConfigHost.reload();
    await task(paths);
  } finally {
    tidyShop();
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await VimmaControl.settled();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** An agent connection after its hello. @param {string} [name] */
async function agentClient(name = "shop-agent") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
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

/** @param {AskedQuestion} q */
const lineOf = (q) => questionLine(q, { grantMinutes: 0 });
/** @param {AskedQuestion} q */
const textOf = (q) =>
  lineOf(q)
    .parts.map((p) => p.text)
    .join("");

/**
 * Proposes `only` of the shop on `c` and answers its question `choice`; the response.
 * @param {Client} c @param {string[]} only @param {"try" | "keep" | "deny"} choice
 * @param {Record<string, unknown>} [more]
 */
async function propose(c, only, choice, more = {}) {
  const id = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only, ...more });
  const q = await proposalQuestion(c, id);
  Assert.ok(q, "the proposal is asked");
  if (q) {
    AgentGate.answer(q.id, choice === "deny" ? { kind: "deny" } : { kind: "once", choice: choice });
  }
  return c.response(id);
}

/** The services `c` lists. @param {Client} c */
async function listed(c) {
  const r = await c.call("agent-api-find", {});
  return r.result && "services" in r.result ? r.result.services : [];
}

/**
 * A find's operation lines or signature, as the result of a find of a service holds them.
 * @param {{ result?: unknown }} r
 */
const found = (r) =>
  /** @type {{ approved?: boolean, operations?: string, signature?: string }} */ (r.result ?? {});

/** A file's text, or null when it does not exist. @param {string} path */
const fileText = (path) => IOUtils.readUTF8(path).catch(() => null);
/** A file's mode, as octal text. @param {string} path */
const modeOf = async (path) => ((await IOUtils.stat(path)).permissions & 0o777).toString(8);

/**
 * `:line` Enter in the selected page, in normal mode.
 * @param {string} line
 */
async function runCommand(line) {
  const browser = gBrowser.selectedBrowser;
  await until(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
  const el = document.getElementById(NOTICE_ID);
  if (el) el.textContent = "";
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter", {});
}

/** The kept file `k` writes for `only`, reads first. @param {string[]} only @param {boolean} write */
const keptToml = (only, write) =>
  `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n` +
  `only = [${only.map((id) => `"${id}"`).join(", ")}]\nwrite = ${write}\n`;

// Behaviour 5, RA1: only the user starts a recording; a name nobody recorded is refused with the
// command that does, and no agent command starts one.
add_task(async function a_name_nobody_recorded_is_refused_with_the_users_command() {
  await withRecorded({ seed: false }, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.call("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [READ],
    });
    Assert.equal(r.error?.code, "invalid-args");
    Assert.equal(
      r.error?.message,
      "Vimma has no recording named shop: a recording comes first, with vimma_api_record when the user asked for one, or by the user's :api record shop",
    );
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(ApiRecorder.running, null, "and nothing records");
    const asked = await c.call("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [READ],
      record: true,
    });
    Assert.equal(asked.error?.code, "invalid-args", "an argument that asks for one is refused");
    Assert.equal(ApiRecorder.running, null);
    c.close();
  });
});

// Behaviours 15 and 44, gap G4: the list holds the seen list, marked recorded and not approved,
// with whose sign-in its calls would use; a find of it lists every seen operation, not approved.
add_task(async function find_lists_the_seen_list_and_its_operations_not_approved() {
  await withRecorded({}, async () => {
    const c = await agentClient();
    await grant(c);
    Assert.deepEqual(
      (await listed(c)).find((s) => s.name === "shop"),
      {
        name: "shop",
        host: "example.com",
        auth: "none",
        token: false,
        operations: 9,
        proposed: false,
        recorded: true,
        approved: false,
        sign_in: "workspace",
      },
    );
    const ops = await c.call("agent-api-find", { service: "shop", query: "basket" });
    Assert.equal(found(ops).approved, false, "the operations are not approved");
    Assert.stringContains(String(found(ops).operations), `${WRITE}  POST /api/basket/items`);
    const sig = await c.call("agent-api-find", { service: "shop", operation: READ2 });
    Assert.equal(found(sig).approved, false);
    Assert.stringContains(String(found(sig).signature), `${READ2}  GET /api/products/{p1}`);
    const call = await c.call("agent-api-call", { service: "shop", operation: READ });
    Assert.equal(call.error?.code, "failed", "a seen list is no service to call");
    c.close();
  });
});

// Behaviours 16 and 17, decision 7: an id the recording does not hold is refused before
// anything is asked; the question names the site, every operation, reads first, and the
// purpose last; `n` keeps nothing.
add_task(async function the_question_names_every_operation_and_a_no_keeps_nothing() {
  await withRecorded({}, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const unknown = await c.call("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [READ, "get-api-nothing"],
    });
    Assert.equal(unknown.error?.code, "invalid-args");
    Assert.stringContains(unknown.error?.message ?? "", 'has no operation "get-api-nothing"');
    Assert.equal(AgentGate.waiting.length, 0, "refused before anything was asked");
    const given = await c.call("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [READ],
      spec: "https://example.com/openapi.json",
    });
    Assert.equal(given.error?.code, "invalid-args", "a spec without base is refused");

    const id = c.request("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [WRITE, READ2, READ],
    });
    const q = await question();
    Assert.equal(q.tool, "vimma_api_propose", "asked under the grant");
    Assert.equal(
      textOf(q),
      `▲ shop-agent asks to use example.com as shop for "${PURPOSE}": 2 reads (GET ` +
        "/api/basket, GET /api/products/{p1}) · 1 change, asked each time (POST " +
        "/api/basket/items) · 3 of the 9 requests recorded",
    );
    Assert.equal(lineOf(q).hint, "k keep · t try, reads only, until this agent quits · n no");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied");
    Assert.equal(await fileText(paths.toml), null, "a no writes nothing");
    Assert.equal(await fileText(paths.json), null);
    Assert.ok(ApiRecorder.seen("shop"), "and the seen list stays");
    c.close();
  });
});

// Behaviour 18, decision 27, RA8, F11: `k` on a proposal that lists a write writes both files,
// mode 0600, with write = true and no proposed line, and says what it turned on.
add_task(async function k_keeps_both_files_and_turns_the_listed_writes_on() {
  await withRecorded({}, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const r = await propose(c, [WRITE, READ], "keep");
    Assert.deepEqual(r.result, {
      added: "shop",
      operations: 2,
      recorded: true,
      sign_in: "workspace",
    });
    Assert.equal(await fileText(paths.toml), keptToml([READ, WRITE], true), "the service file");
    Assert.equal(await modeOf(paths.toml), "600");
    Assert.equal(
      await fileText(paths.json),
      descriptionText(/** @type {never} */ (ApiRecorder.seen("shop")?.description)),
      "the description: every seen operation's shape",
    );
    Assert.equal(await modeOf(paths.json), "600");
    await until(() => noticeText().includes("kept shop"), "the keep's notice");
    Assert.stringContains(
      noticeText(),
      "kept shop: 1 read, 1 write · each write asks, and m on its question allows 50 more of " +
        "its operation (:api set shop write off · :api set shop write_allowance off)",
    );
    const service = ApiHost.service("shop");
    Assert.equal(service?.source, "recorded", "in force at once");
    Assert.equal(service?.write, true);
    Assert.equal(service?.proposed, false, "confirmed: no :api confirm follows");
    const row = (await listed(c)).find((s) => s.name === "shop");
    Assert.deepEqual(row, {
      name: "shop",
      host: "example.com",
      auth: "none",
      token: false,
      operations: 2,
      proposed: false,
      recorded: true,
      sign_in: "workspace",
    });
    // I13: every seen operation, those outside only marked.
    const ops = await c.call("agent-api-find", { service: "shop", query: "basket products" });
    Assert.equal(found(ops).approved, undefined);
    const lines = String(found(ops).operations).split("\n");
    Assert.ok(lines.some((l) => l.startsWith(`${READ}  `) && !l.endsWith("not approved")));
    Assert.ok(lines.some((l) => l.startsWith(`${WRITE2}  `) && l.endsWith("  not approved")));
    // Behaviour 24: with no sign-in in the agent workspace, a call sends nothing and says where
    // to sign in (browser_vimma_api_record_call.js reads with one).
    const call = await c.call("agent-api-call", { service: "shop", operation: READ });
    Assert.equal(call.error?.code, "failed");
    Assert.equal(call.error?.message, "sign in on the site's page in the agent workspace first");
    c.close();
  });
});

// Behaviour 18: a keep of reads only says write = false.
add_task(async function k_on_reads_only_keeps_write_off() {
  await withRecorded({}, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const r = await propose(c, [READ2, READ], "keep");
    Assert.equal(r.result?.added, "shop");
    Assert.equal(await fileText(paths.toml), keptToml([READ, READ2], false));
    await until(() => noticeText().includes("kept shop"), "the keep's notice");
    Assert.stringContains(noticeText(), "kept shop: 2 reads");
    Assert.ok(!noticeText().includes("write"), "nothing of writes");
    c.close();
  });
});

// Behaviour 18: `t` tries in memory for the proposing agent, reads only; `:api keep` then
// writes what `k` would have, with the same notice.
add_task(async function t_tries_and_api_keep_writes_what_k_would_have() {
  await withRecorded({}, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const r = await propose(c, [WRITE, READ], "try");
    Assert.deepEqual(r.result, {
      tried: "shop",
      operations: 2,
      recorded: true,
      sign_in: "workspace",
    });
    Assert.equal(await fileText(paths.toml), null, "a try writes nothing");
    const row = (await listed(c)).find((s) => s.name === "shop");
    Assert.equal(row?.tried, true);
    Assert.equal(row?.recorded, true);
    Assert.equal(row?.approved, undefined, "approved for this agent");
    const other = await agentClient("other-agent");
    await grant(other);
    Assert.equal(
      (await listed(other)).find((s) => s.name === "shop")?.approved,
      false,
      "another agent sees the seen list, not the try",
    );
    other.close();
    await runCommand("api keep shop");
    await until(() => noticeText().includes("kept shop"), "the keep's notice");
    Assert.stringContains(noticeText(), "kept shop: 1 read, 1 write · each write asks");
    Assert.equal(await fileText(paths.toml), keptToml([READ, WRITE], true));
    Assert.equal(await modeOf(paths.json), "600");
    Assert.equal(ApiHost.service("shop")?.write, true);
    c.close();
  });
});

// Nothing is recorded while MCP is off (`:api record` is refused), and a conversation of the
// built-in agent, which works with MCP off, is told so when it proposes a recording: nothing is
// asked or written, the list names no seen list, and the refusal sends an agent that forgot the
// two addresses of a published API back to them.
add_task(async function with_mcp_off_a_conversations_proposal_of_a_recording_is_refused() {
  await withRecorded({}, async (paths) => {
    const conn = "builtin:api-record-propose-mcp-off";
    /** @type {Parameters<typeof builtinHello>[1]} */
    const state = {};
    builtinHello(conn, state, { client: "built-in · mcp off" });
    AgentGate.grantConnection(conn);
    await SpecialPowers.pushPrefEnv({ set: [[MCP_ENABLED_PREF, false]] });
    await VimmaControl.settled();
    try {
      Assert.ok(!ApiRecorder.enabled, "nothing records with MCP off");
      Assert.ok(ApiRecorder.seen("shop"), "the seen list is still there");
      const refused = await runAgentCommand(conn, state, "agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: [READ],
      }).then(
        () => null,
        (/** @type {{ code?: string, message?: string }} */ e) => e,
      );
      Assert.equal(refused?.code, "invalid-args");
      Assert.equal(
        refused?.message,
        "a proposal without spec and base names operations of a recording, which Vimma takes " +
          "only while MCP is on: for a published API, give spec and base",
      );
      Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
      Assert.equal(await fileText(paths.toml), null, "nothing was written");
      const list = /** @type {{ services: { name: string }[] }} */ (
        await runAgentCommand(conn, state, "agent-api-find", {})
      );
      Assert.ok(!list.services.some((s) => s.name === "shop"), "the list names no seen list");
    } finally {
      await SpecialPowers.popPrefEnv();
      await VimmaControl.settled();
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
    }
  });
});

// Behaviour 19, decisions 27 and 70: a widening asks again; after `t`, `:api keep` sets write =
// true only when it adds a write to an only that held none, leaves a write off the user set, and
// says so.
add_task(async function a_kept_widening_turns_writes_on_only_when_only_held_none() {
  await withRecorded({}, async (paths) => {
    await IOUtils.writeUTF8(paths.json, descriptionText(shopDescription()));
    await IOUtils.writeUTF8(paths.toml, keptToml([READ], false));
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept file is in force");
    const c = await agentClient();
    await grant(c);
    // Adds a read: write stays off.
    let r = await propose(c, [READ2], "try");
    Assert.equal(r.result?.widened, "shop");
    await runCommand("api keep shop");
    await until(() => noticeText().includes("kept shop"), "the widening's keep");
    Assert.equal(await fileText(paths.toml), keptToml([READ, READ2], false));
    // Adds a write to an only of reads: the keep turns it on, and the hint said so.
    const id = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only: [WRITE] });
    const q = await question();
    Assert.equal(lineOf(q).hint, "k keep · t try, reads only, until this agent quits · n no");
    AgentGate.answer(q.id, { kind: "once", choice: "try" });
    Assert.equal((await c.response(id)).result?.widened, "shop");
    await runCommand("api keep shop");
    await until(() => noticeText().includes("kept shop"), "the widening's keep");
    Assert.equal(await fileText(paths.toml), keptToml([READ, READ2, WRITE], true));
    // The user turns writes off; a widening that adds a write leaves them off and says how.
    await runCommand("api set shop write off");
    await until(() => ApiHost.service("shop")?.write === false, "write off");
    const offId = c.request("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [WRITE2],
    });
    const offQ = await question();
    Assert.stringContains(textOf(offQ), "1 change, off until :api set shop write on (PATCH");
    AgentGate.answer(offQ.id, { kind: "once", choice: "try" });
    r = await c.response(offId);
    Assert.equal(r.result?.widened, "shop");
    await runCommand("api keep shop");
    await until(() => noticeText().includes("kept shop"), "the widening's keep");
    Assert.stringContains(noticeText(), ":api set shop write on");
    Assert.equal(ApiHost.service("shop")?.write, false, "the user's write off stays");
    c.close();
  });
});

// Decision 70, behaviour 19: `k` on a kept service's widening keeps it as `k` on a first proposal
// does, with no command typed: the file's only and purpose rewritten, writes on when only held
// none, the keep's notice, the agent told the service is kept, and the write it added no longer
// refused as a tried widening's. The question lists the kept value the added read sends.
add_task(async function k_keeps_a_widening_of_a_kept_service() {
  await withRecorded({}, async (paths) => {
    await IOUtils.writeUTF8(paths.json, descriptionText(shopDescription()));
    const defaults = '\n[defaults]\nlang = "fi"\n';
    await IOUtils.writeUTF8(paths.toml, keptToml([READ], false) + defaults);
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept file is in force");
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: [READ2, WRITE],
    });
    const q = await question();
    Assert.equal(lineOf(q).hint, "k keep · t try, reads only, until this agent quits · n no");
    Assert.stringContains(textOf(q), "1 change, asked each time (POST /api/basket/items)");
    Assert.stringContains(textOf(q), "always sends lang fi, as the site did");
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    Assert.deepEqual((await c.response(id)).result, {
      added: "shop",
      operations: 3,
      recorded: true,
      sign_in: "workspace",
    });
    await until(() => noticeText().includes("kept shop"), "the keep's notice");
    Assert.stringContains(
      noticeText(),
      "kept shop: 2 reads, 1 write · 1 value (:api shows them) · each write asks",
    );
    Assert.equal(await fileText(paths.toml), keptToml([READ, READ2, WRITE], true) + defaults);
    Assert.equal(ApiHost.service("shop")?.write, true);
    Assert.equal(ApiHost.isTried("shop", null), false);
    // Kept, the added write is a write of the file: not refused as a tried widening's.
    const call = c.request("agent-api-call", {
      service: "shop",
      operation: WRITE,
      body: { product: 1, quantity: 1 },
    });
    /** @type {{ r: { error?: { message?: string } } | null }} */
    const got = { r: null };
    c.response(call).then((x) => (got.r = x));
    await until(() => got.r || AgentGate.waiting.length > 0, "an answer or a question");
    if (!got.r)
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "deny" });
    await until(() => got.r, "the call's answer");
    Assert.ok(!(got.r?.error?.message ?? "").includes("reads only"), "not a tried widening's");
    c.close();
  });
});

// Decision 70: a widening over one this agent tried with `t` would also keep the first, which its
// question does not list, so it offers `t` alone and the gate takes no `k`.
add_task(async function a_widening_over_a_tried_widening_offers_no_k() {
  await withRecorded({}, async (paths) => {
    await IOUtils.writeUTF8(paths.json, descriptionText(shopDescription()));
    await IOUtils.writeUTF8(paths.toml, keptToml([READ], false));
    await ConfigHost.reload();
    const c = await agentClient();
    await grant(c);
    Assert.equal((await propose(c, [READ2], "try")).result?.widened, "shop");
    const id = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only: [WRITE] });
    const q = await question();
    Assert.ok(!lineOf(q).hint.includes("k keep"), "no k");
    Assert.equal(AgentGate.answer(q.id, { kind: "once", choice: "keep" }), null, "k is no answer");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
    Assert.equal(await fileText(paths.toml), keptToml([READ], false), "nothing was written");
    c.close();
  });
});

// Gap G11: `:api confirm` on a file with a hand-written `proposed = true` shows the site, the
// purpose and the operations; `:api token`, `:api refresh` and `:api rename` are refused.
add_task(async function api_commands_on_a_recorded_service() {
  await withRecorded({}, async (paths) => {
    await IOUtils.writeUTF8(paths.json, descriptionText(shopDescription()));
    await IOUtils.writeUTF8(paths.toml, `${keptToml([READ, WRITE], false)}proposed = true\n`);
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.proposed, true);
    await runCommand("api confirm shop");
    await until(() => promptText().includes("confirm API shop"), "the question");
    Assert.stringContains(
      promptText(),
      // recorded-apis decision 71: the purpose first and each operation by method and path,
      // as the proposal's question named them.
      `confirm API shop on example.com for "${PURPOSE}"? 2 operations (of 9; only) · ` +
        "1 read (GET /api/basket) · 1 change, asked each time (POST /api/basket/items) · " +
        "y removes proposed = true from apis/shop.toml y/N",
    );
    EventUtils.synthesizeKey("n", {});
    await until(() => !promptText(), "answered");
    for (const [line, says] of [
      ["api refresh shop", ":api record shop"],
      ["api rename shop market", "recorded"],
    ]) {
      await runCommand(line);
      await until(() => noticeText().includes(says), line);
    }
    await runCommand("api token shop");
    await until(() => noticeText().includes("no token"), "the token step is refused");
  });
});

// A file whose site is a public suffix puts only its own service out of force (I1).
add_task(async function a_site_that_is_a_public_suffix_is_out_of_force() {
  const toml = keptToml([READ], false).replace('"example.com"', '"github.io"');
  await withRecorded({ apis: `[api.shop]\n${toml}`, seed: false }, async () => {
    Assert.equal(ApiHost.service("shop"), null);
    const row = ApiHost.rows.find((x) => x.fileName === "shop.toml");
    Assert.stringContains(String(row?.errors[0]?.message), "github.io");
  });
});

// Behaviour 14: `:api` lists the seen list as `recorded, not kept` and its view shows every seen
// operation; `:api remove` asks, then forgets it, and moves a kept service's two files aside, which
// `:api restore` brings back.
add_task(async function the_seen_list_in_api_and_remove_and_restore() {
  await withRecorded({}, async (paths) => {
    const view = await apiView("seen:shop");
    const lines = (view?.lines ?? []).map(
      (/** @type {{ label: string, text: string }} */ l) => `${l.label} | ${l.text}`,
    );
    Assert.equal(lines[0], "state | recorded, not kept");
    Assert.ok(
      lines.includes(`operation | POST /api/basket/items · write · seen 2 times · id ${WRITE}`),
      lines.join("\n"),
    );
    // Decision 64: a recording that was not kept is asked about, since nothing brings it back.
    await runCommand("api remove shop");
    await until(() => promptText().includes("forget the recording shop"), "the question");
    EventUtils.synthesizeKey("y", {});
    await until(() => noticeText().includes("shop: recording forgotten"), "the remove's notice");
    Assert.equal(ApiRecorder.seen("shop"), null, "the seen list is forgotten");

    seedShopSeen();
    const c = await agentClient();
    await grant(c);
    Assert.equal((await propose(c, [READ], "keep")).result?.added, "shop");
    c.close();
    await runCommand("api remove shop");
    await until(() => promptText().includes("remove"), "the question");
    Assert.stringContains(promptText(), "apis/shop.toml and apis/shop.recorded.json");
    EventUtils.synthesizeKey("y", {});
    await until(() => noticeText().includes("removed"), "removed");
    Assert.equal(await fileText(paths.toml), null);
    Assert.equal(await fileText(paths.json), null);
    Assert.equal(ApiRecorder.seen("shop"), null, "its seen list is forgotten too");
    await runCommand("api restore shop");
    await until(() => noticeText().includes("restored"), "restored");
    Assert.ok(await fileText(paths.toml));
    Assert.ok(await fileText(paths.json));
    Assert.equal(ApiHost.service("shop")?.source, "recorded");
  });
});

// Decision recorded in docs/security/23-recorded-apis.md (RA8): an agent the user has not
// allowed learns nothing of the recordings before a yes. A proposal that the checks refuse asks
// as any command first; one that passes them is asked its own question alone.
add_task(async function an_agent_without_a_grant_learns_nothing_before_a_yes() {
  await withRecorded({}, async (paths) => {
    const c = await agentClient();
    const id = c.request("agent-api-propose", {
      name: "shop",
      purpose: PURPOSE,
      only: ["get-api-nothing"],
    });
    const first = await question();
    Assert.ok(first.what?.proposal !== true, "asked as any command, before the checks");
    AgentGate.answer(first.id, { kind: "deny" });
    const denied = await c.response(id);
    Assert.equal(denied.error?.code, "denied", "a no tells nothing of the recording");
    Assert.ok(!String(denied.error?.message).includes("get-api-nothing"));

    const ok = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only: [READ] });
    const q = await question();
    Assert.equal(q.what?.proposal, true, "a good proposal asks its own question alone");
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(ok)).error?.code, "denied");

    c.close();
    // Three noes in a row mute a connection's questions for a minute (decision 18).
    const d = await agentClient("other-agent");
    const find = d.request("agent-api-find", { service: "shop", query: "basket" });
    const asked = await question();
    Assert.equal(asked.tool, "vimma_api_find", "a find of a seen list asks first");
    AgentGate.answer(asked.id, { kind: "deny" });
    Assert.equal((await d.response(find)).error?.code, "denied");
    const none = d.request("agent-api-find", { service: "nothing", query: "basket" });
    const same = await question();
    Assert.equal(same.tool, "vimma_api_find", "and so does a find of a name with nothing");
    AgentGate.answer(same.id, { kind: "deny" });
    Assert.equal((await d.response(none)).error?.code, "denied");
    d.close();

    // A kept recorded service's call, refused with no sign-in in the agent workspace, says so
    // only after the same question.
    await IOUtils.writeUTF8(paths.json, descriptionText(shopDescription()));
    await IOUtils.writeUTF8(paths.toml, keptToml([READ], false));
    await ConfigHost.reload();
    const e = await agentClient("third-agent");
    const call = e.request("agent-api-call", { service: "shop", operation: READ });
    const before = await question();
    Assert.equal(before.tool, "vimma_api_call", "a call of a kept recorded service asks first");
    AgentGate.answer(before.id, { kind: "deny" });
    const r = await e.response(call);
    Assert.equal(r.error?.code, "denied");
    Assert.ok(!/recorded from/.test(String(r.error?.message)), "nothing of the recording is said");
    e.close();
  });
});
