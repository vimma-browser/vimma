/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 10 (try, keep and `:api add`), behaviours 30 to 34
// and 55, decisions 28, 29, 35, 36 and 48. A proposal's question takes `t`, `k` or `n`: `t`
// tries the service in memory for the proposing agent alone, read-only and without a token, and
// writes nothing; the try ends with the agent's connection, `:mcp revoke`, `:api drop` and a
// restart; `:api keep` writes its file, also after the try ended. `:api add` downloads a
// description the user names, derives its base and name, and asks the same question; its try is
// for every agent until Vimma quits. `:api` marks each service kept, tried or tried, ended.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apiFileTexts, apisFolder, proposalQuestion, writeApis -- from head_vimma_apis.js */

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

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const BASE = DIR.replace(/\/$/, "");
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const PURPOSE = "list the pets that are sold";
const PROPOSAL = { name: "pets", spec: SPEC, base: BASE, purpose: PURPOSE };
const KEPT =
  `spec = "${SPEC}"\nbase = "${BASE}"\npurpose = "${PURPOSE}"\nwrite = false\n` +
  "proposed = true\n";
const FIXTURE = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${BASE}"\n`;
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
/** The question line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/**
 * A throwaway config folder with the services of `apis` as files of apis/, in force for `task`
 * with the feature on; every try ends before and after, as at a restart.
 * @param {string | null} apis
 * @param {(paths: { folder: string }) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-try");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  if (apis !== null) await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
      // `:api add`'s question takes no key within this delay; the test that needs it sets it.
      ["security.dialog_enable_delay", 0],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SPEC}?reset`, { cache: "no-store" });
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task({ folder: apisFolder(dir) });
  } finally {
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** How many times the proposed description was fetched. */
async function descriptions() {
  const r = await fetch(`${SPEC}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** How many requests reached the service's operations. */
async function serviceCalls() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** The names of the `.toml` files of the folder. @param {string} folder */
async function tomlFiles(folder) {
  const children = await IOUtils.getChildren(folder).catch(() => []);
  return children.map((p) => PathUtils.filename(p)).filter((n) => n.endsWith(".toml"));
}

/** The files of the index cache. */
async function cacheFiles() {
  return IOUtils.getChildren(ApiHost.cacheDir).catch(() => []);
}

/** An agent connection after its hello, with MCP on. @param {string} [name] */
async function agentClient(name = "try-agent") {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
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

/**
 * Proposes `args` on `c` and answers its question `choice`, after a yes to the question an agent
 * without a grant is asked first (decision 31); the response.
 * @param {Client} c @param {"try" | "keep"} choice @param {Record<string, unknown>} [args]
 */
async function propose(c, choice, args = PROPOSAL) {
  const id = c.request("agent-api-propose", args);
  const q = await proposalQuestion(c, id);
  Assert.ok(q, "the proposal is asked");
  if (q) AgentGate.answer(q.id, { kind: "once", choice });
  return c.response(id);
}

/** The services `c` lists. @param {Client} c */
async function listed(c) {
  const r = await c.call("agent-api-find", {});
  return r.result && "services" in r.result ? r.result.services : [];
}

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

/**
 * The open list's rows' text, one string a row; none while it is closed. A closed list keeps
 * its last rows in the DOM, and `:api` opens it only once the new rows are read, so rows read
 * from it before then are an earlier list's, and an Escape sent then reaches the page instead.
 */
const listRows = () => {
  const list = /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-api-list"));
  return list?.open
    ? [...list.querySelectorAll(".vimma-picker-row")].map((r) => r.textContent ?? "")
    : [];
};

/** @param {AskedQuestion} q */
const textOf = (q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

// Behaviours 30 and 31, decision 28: `t` tries the service for the proposing agent alone, in
// memory; nothing reaches apis/ or the index cache; `y`, `a` and a count are no answer.
add_task(async function t_tries_the_service_for_the_proposing_agent_only_and_writes_nothing() {
  await withApis(FIXTURE, async ({ folder }) => {
    const before = await tomlFiles(folder);
    const c = await agentClient("proposer");
    await grant(c);
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = await question();
    Assert.equal(
      textOf(q),
      `▲ proposer proposes an API: "pets" → requests go to ${BASE} · 1 operation · ` +
        `description ${SPEC} · reads only, no token · purpose "${PURPOSE}"`,
      "the question shows the name, the purpose, base whole, the count and spec whole",
    );
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      "t try until this agent quits · k keep · n no",
      "the hint names the try's lifetime (behaviour 55)",
    );
    /** @type {Parameters<typeof AgentGate.answer>[1][]} */
    const noAnswers = [
      { kind: "once" },
      { kind: "grant", minutes: null },
      { kind: "grant", minutes: 5 },
    ];
    for (const answer of noAnswers) {
      Assert.equal(AgentGate.answer(q.id, answer), null, JSON.stringify(answer));
    }
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "y, a and a count leave the question waiting");
    // `a` on a form checkpoint (`here`) is no answer either.
    Assert.equal(AgentGate.answer(q.id, { kind: "here" }), null, "here");
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "still waiting");
    // Decision 31: the description is read before the question, and kept in memory only.
    Assert.equal(await descriptions(), 1, "the description is read before the question");
    Assert.deepEqual(await cacheFiles(), [], "and not cached while the question waits");
    AgentGate.answer(q.id, { kind: "once", choice: "try" });
    const r = await c.response(id);
    Assert.deepEqual(r.result, { tried: "pets", operations: 1 });
    Assert.deepEqual(await tomlFiles(folder), before, "nothing is written to apis/");
    Assert.deepEqual(await cacheFiles(), [], "nor to the index cache");
    Assert.equal(ApiHost.service("pets"), null, "it is no kept service");
    Assert.deepEqual(
      (await listed(c)).find((s) => s.name === "pets"),
      {
        name: "pets",
        host: "example.com",
        auth: "none",
        token: false,
        operations: 1,
        proposed: false,
        tried: true,
      },
      "the proposer lists it as tried",
    );
    const call = await c.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(call.result?.status, 200, "the proposer calls it under its grant");
    Assert.equal(AgentGate.waiting.length, 0, "and is not asked at its first call");
    Assert.equal(await descriptions(), 1, "the description was fetched once, held in memory");

    const other = await agentClient("other");
    await grant(other);
    Assert.equal(
      (await listed(other)).some((s) => s.name === "pets"),
      false,
      "another agent does not see it",
    );
    const refused = await other.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(refused.error?.code, "failed");
    Assert.stringContains(refused.error?.message ?? "", "no service pets");
    // The name is taken while it is tried: another agent cannot propose it.
    const taken = await other.call("agent-api-propose", PROPOSAL);
    Assert.equal(taken.error?.code, "invalid-args");
    Assert.stringContains(taken.error?.message ?? "", "already has a service named pets");
    // `t` or `k` answers a proposal only: on another question it is no answer.
    const fresh = await agentClient("fresh");
    const findId = fresh.request("agent-api-find", {});
    const find = await question();
    Assert.equal(AgentGate.answer(find.id, { kind: "once", choice: "try" }), null);
    Assert.equal(AgentGate.waiting[0]?.id, find.id, "the find still waits");
    AgentGate.answer(find.id, { kind: "deny" });
    await fresh.response(findId);
    fresh.close();
    other.close();
    c.close();
  });
});

// Behaviour 31, decision 36: a try ends with its connection and with `:mcp revoke`; it is held in
// memory only, so a restart ends it too.
add_task(async function a_tried_service_ends_with_its_connection_and_with_mcp_revoke() {
  await withApis(null, async () => {
    const c = await agentClient();
    Assert.equal((await propose(c, "try")).result?.tried, "pets");
    Assert.ok(ApiHost.serviceFor("pets", null) === null, "no other agent sees it");
    c.close();
    await until(
      async () =>
        (await ApiHost.list()).some((r) => r.name === "pets" && r.state === "tried, ended"),
      "the try ends with its connection",
    );
    const later = await agentClient("later");
    await grant(later);
    const r = await later.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.stringContains(r.error?.message ?? "", "no service pets");
    // A new try of the same name, ended by `:mcp revoke`, which ends every grant too.
    Assert.equal((await propose(later, "try")).result?.tried, "pets");
    const ok = await later.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(ok.result?.status, 200);
    await runCommand("mcp revoke");
    await until(() => noticeText().includes("mcp:"), "a notice says what ended");
    Assert.stringContains(noticeText(), "1 tried API");
    const after = await later.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.stringContains(after.error?.message ?? "", "no service pets");
    later.close();
  });
});

// Behaviour 31, decision 35: a tried service reads only and has no token: a write is refused
// before anything is asked, and `:api token` is refused, naming `:api keep`.
add_task(async function a_tried_service_reads_only_and_has_no_token() {
  await withApis(null, async () => {
    await fetch(`${SPEC}?writes`, { cache: "no-store" });
    const c = await agentClient();
    Assert.deepEqual((await propose(c, "try")).result, { tried: "pets", operations: 2 });
    await grant(c);
    const calls = await serviceCalls();
    const write = await c.call("agent-api-call", {
      service: "pets",
      operation: "addPet",
      body: { name: "Rex" },
    });
    Assert.equal(write.error?.code, "invalid-args");
    Assert.stringContains(write.error?.message ?? "", "pets is tried and reads only");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await serviceCalls(), calls, "nothing was sent");
    await runCommand("api token pets");
    await until(() => noticeText().includes("api pets:"), "the token step is refused");
    Assert.stringContains(noticeText(), ":api keep pets");
    Assert.equal(document.getElementById("vimma-api-token")?.hidden ?? true, true, "no field");
    c.close();
  });
});

// Behaviour 32, decision 28: `:api keep` writes a tried service's file with what its question
// showed and `proposed = true`, also after the try ended; never over a file.
add_task(async function api_keep_writes_the_tried_service_after_the_try_ended() {
  await withApis(null, async ({ folder }) => {
    const c = await agentClient();
    Assert.equal((await propose(c, "try")).result?.tried, "pets");
    c.close();
    await until(
      async () => (await ApiHost.list()).some((r) => r.state === "tried, ended"),
      "the try ended",
    );
    await runCommand("api keep pets");
    await until(() => noticeText().includes("pets: kept"), "a notice says it was kept");
    Assert.stringContains(noticeText(), "apis/pets.toml");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "pets.toml")),
      KEPT,
      "the five lines of a kept proposal",
    );
    Assert.equal(ApiHost.service("pets")?.proposed, true, "in force for every agent, proposed");
    Assert.equal((await cacheFiles()).length, 1, "its index is cached once kept");
    Assert.equal(await descriptions(), 1, "without a second download");
    Assert.ok(
      !(await ApiHost.list()).some((r) => r.state !== "proposed"),
      "the try is gone from the list",
    );
    await runCommand("api keep pets");
    await until(() => noticeText().includes("pets: kept already"), "a second keep is refused");
    await runCommand("api keep nope");
    await until(() => noticeText().includes("nope:"), "a name never tried is refused");
    Assert.equal(await tomlFiles(folder).then((f) => f.join()), "pets.toml");

    // A file of that name made meanwhile is never replaced.
    const d = await agentClient();
    Assert.equal((await propose(d, "try", { ...PROPOSAL, name: "cats" })).result?.tried, "cats");
    const mine = `# mine\nspec = "${SERVICE}?description"\nbase = "${BASE}"\n`;
    await IOUtils.writeUTF8(PathUtils.join(folder, "cats.toml"), mine);
    await runCommand("api keep cats");
    await until(() => noticeText().includes("cats:"), "the keep is refused");
    Assert.stringContains(noticeText(), "apis/cats.toml exists");
    Assert.equal(await IOUtils.readUTF8(PathUtils.join(folder, "cats.toml")), mine, "kept as is");

    // A try that starts while another proposal of its name waits is never shadowed by a `k`.
    const e = await agentClient("e");
    const keepId = e.request("agent-api-propose", { ...PROPOSAL, name: "owls" });
    const keepQ = /** @type {AskedQuestion} */ (await proposalQuestion(e, keepId));
    const tryId = d.request("agent-api-propose", { ...PROPOSAL, name: "owls" });
    const tryQ = /** @type {AskedQuestion} */ (await proposalQuestion(d, tryId, [keepQ.id]));
    Assert.equal(AgentGate.waiting.length, 2, "both proposals wait");
    AgentGate.answer(tryQ.id, { kind: "once", choice: "try" });
    Assert.equal((await d.response(tryId)).result?.tried, "owls");
    AgentGate.answer(keepQ.id, { kind: "once", choice: "keep" });
    const shadow = await e.response(keepId);
    Assert.stringContains(shadow.error?.message ?? "", "a tried service is named owls now");
    Assert.ok(!(await IOUtils.exists(PathUtils.join(folder, "owls.toml"))), "nothing written");
    e.close();
    d.close();
  });
});

// Behaviour 33, decisions 29 and 48: `:api add` downloads the description at once, takes base
// from its servers (a relative one on the description's origin), derives the name from base's
// host, and asks with the operations counted; `t` tries it for every agent until Vimma quits,
// `k` writes its file without `proposed`, `n` drops it.
add_task(async function api_add_downloads_derives_base_and_name_and_asks() {
  await withApis(null, async ({ folder }) => {
    const path = new URL(BASE).pathname;
    await fetch(`${SPEC}?servers=${encodeURIComponent(path)}`, { cache: "no-store" });
    // A key within the arming delay, and `T` for `t`, are no answer: the question follows a
    // download, and a key typed meanwhile must not keep a service.
    await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 1500]] });
    await runCommand(`api add ${SPEC}`);
    await until(() => promptText().includes('add API "example"'), "it asks");
    const shown = Date.now();
    EventUtils.synthesizeKey("k", {});
    Assert.stringContains(promptText(), 'add API "example"', "k at once is no answer");
    await TestUtils.waitForCondition(() => Date.now() - shown > 1600, "the delay passes");
    EventUtils.synthesizeKey("K", { shiftKey: true });
    await until(() => !promptText(), "a key that answers nothing closes the question");
    Assert.deepEqual(await tomlFiles(folder), [], "and nothing was written");
    await SpecialPowers.popPrefEnv();

    await runCommand(`api add ${SPEC}`);
    await until(() => promptText().includes('add API "example"'), "it asks");
    Assert.equal(await descriptions(), 2, "the description was downloaded before the question");
    Assert.stringContains(promptText(), `requests go to ${BASE}`);
    Assert.stringContains(promptText(), `description ${SPEC}`);
    Assert.stringContains(promptText(), "1 operation");
    Assert.stringContains(promptText(), "t try until Vimma quits · k keep · n no");
    EventUtils.synthesizeKey("t", {});
    await until(() => noticeText().includes("example: tried"), "t tries it");
    Assert.deepEqual(await tomlFiles(folder), [], "nothing is written");
    const a = await agentClient("a");
    const b = await agentClient("b");
    for (const c of [a, b]) {
      await grant(c);
      const listedHere = (await listed(c)).find((s) => s.name === "example");
      Assert.equal(listedHere?.tried, true, "every agent lists it as tried");
      const r = await c.call("agent-api-call", { service: "example", operation: "listPets" });
      Assert.equal(r.result?.status, 200, "and calls it under its grant");
    }
    Assert.equal(AgentGate.waiting.length, 0, "unasked: its address came from the user");
    await runCommand("mcp revoke");
    await until(() => noticeText().includes("mcp:"), "revoked");
    Assert.ok(ApiHost.serviceFor("example", null), ":mcp revoke leaves the user's try");
    a.close();
    b.close();

    // `k`: its file, without `proposed`, under the name given.
    await runCommand(`api add ${SPEC} pets`);
    await until(() => promptText().includes('add API "pets"'), "it asks for the name given");
    EventUtils.synthesizeKey("k", {});
    await until(() => !!ApiHost.service("pets"), "k keeps it");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "pets.toml")),
      `spec = "${SPEC}"\nbase = "${BASE}"\nwrite = false\n`,
      "no proposed line: the address came from the user",
    );
    Assert.equal(ApiHost.service("pets")?.proposed, false);

    // `n`: nothing.
    await runCommand(`api add ${SPEC} cats`);
    await until(() => promptText().includes('add API "cats"'), "it asks");
    EventUtils.synthesizeKey("n", {});
    await until(() => noticeText().includes("cats: not added"), "n adds nothing");
    Assert.equal(ApiHost.serviceFor("cats", null), null);
    Assert.deepEqual(await tomlFiles(folder), ["pets.toml"]);
  });
});

// Behaviour 33: a base that fails behaviour 4, a taken name and a description that does not
// index are refused with the reason, and nothing is asked.
add_task(async function api_add_refuses_a_local_base_and_a_taken_name_without_asking() {
  await withApis(FIXTURE, async ({ folder }) => {
    await fetch(`${SPEC}?servers=${encodeURIComponent("https://127.0.0.1/api")}`, {
      cache: "no-store",
    });
    await runCommand(`api add ${SPEC}`);
    await until(
      () => noticeText().includes("no server of the description passes"),
      "a local base is refused",
    );
    Assert.equal(promptText(), "", "nothing was asked");

    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    await runCommand(`api add ${SPEC} fixture`);
    await until(
      () => noticeText().includes("already has a service named fixture"),
      "a taken name is refused",
    );
    Assert.equal(await descriptions(), 0, "a taken name downloads nothing");

    await runCommand("api add https://localhost/openapi.json");
    await until(() => noticeText().includes("local"), "a local address is refused");
    await runCommand(`api add ${SERVICE}`);
    await until(
      () => /api add: .*(convert|description)/.test(noticeText()) && !noticeText().includes("…"),
      "a description that does not index is refused",
    );
    Assert.equal(promptText(), "", "nothing was asked");
    Assert.deepEqual(await tomlFiles(folder), ["fixture.toml"], "nothing was written");
  });
});

// Behaviour 54, decision 47: a description with several servers names no base of its own, so
// `:api add` lists them and takes the one the user gives, held to behaviour 4; an operation whose
// own servers name another address is left out, and `:api`, the question and an agent's list
// count it.
add_task(async function api_add_lists_several_servers_and_takes_a_base() {
  await withApis(null, async ({ folder }) => {
    const sandbox = "https://test1.example.com/api";
    await fetch(
      `${SPEC}?templates=${encodeURIComponent(JSON.stringify([{ url: BASE }, { url: sandbox }]))}`,
      {
        cache: "no-store",
      },
    );
    await fetch(`${SPEC}?outside`, { cache: "no-store" });
    await runCommand(`api add ${SPEC}`);
    await until(
      () => noticeText().includes("the description names several servers"),
      "several servers are listed",
    );
    Assert.stringContains(noticeText(), `${BASE}, ${sandbox};`);
    Assert.stringContains(noticeText(), "give the one you mean after the address");
    Assert.equal(promptText(), "", "nothing was asked");

    await runCommand(`api add ${SPEC} pets https://127.0.0.1/api`);
    await until(() => noticeText().includes("base must"), "a local base is refused");
    Assert.equal(promptText(), "", "nothing was asked");

    await runCommand(`api add ${SPEC} ${BASE}/`);
    await until(() => promptText().includes('add API "example"'), "a base given is asked");
    Assert.stringContains(promptText(), `requests go to ${BASE} ·`);
    Assert.stringContains(promptText(), "1 operation, 1 left out: on another server than base");
    EventUtils.synthesizeKey("t", {});
    await until(() => noticeText().includes("example: tried"), "t tries it");
    const c = await agentClient("lister");
    await grant(c);
    const row = (await listed(c)).find((s) => s.name === "example");
    Assert.equal(row?.operations, 1, "the agent's list counts what is in force");
    Assert.equal(row?.left_out, 1, "and what was left out");
    const call = await c.call("agent-api-call", { service: "example", operation: "uploadPets" });
    Assert.stringContains(
      call.error?.message ?? "",
      "no operation",
      "a left-out one is not called",
    );
    Assert.equal(
      (await c.call("agent-api-call", { service: "example", operation: "listPets" })).result
        ?.status,
      200,
    );
    c.close();
    await runCommand("api");
    await until(() => listRows().length === 1, "the list shows the try");
    Assert.stringContains(listRows()[0] ?? "", "1 left out: on another server than base");
    EventUtils.synthesizeKey("KEY_Escape", {});

    // `k` writes the base the user gave, with the name before it.
    await runCommand(`api add ${SPEC} sandbox ${sandbox}`);
    await until(() => promptText().includes('add API "sandbox"'), "it asks");
    Assert.stringContains(promptText(), `requests go to ${sandbox} ·`);
    EventUtils.synthesizeKey("k", {});
    await until(() => !!ApiHost.service("sandbox"), "k keeps it");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "sandbox.toml")),
      `spec = "${SPEC}"\nbase = "${sandbox}"\nwrite = false\n`,
    );
  });
});

// Behaviour 34: `:api` marks each service kept, tried (with the agent that tried it, or
// `:api add`) or tried, ended.
add_task(async function api_lists_kept_tried_and_ended_services() {
  await withApis(FIXTURE, async () => {
    const c = await agentClient("lister");
    Assert.equal((await propose(c, "try")).result?.tried, "pets");
    const path = new URL(BASE).pathname;
    await fetch(`${SPEC}?servers=${encodeURIComponent(path)}`, { cache: "no-store" });
    await runCommand(`api add ${SPEC}`);
    await until(() => promptText().includes('add API "example"'), "it asks");
    EventUtils.synthesizeKey("t", {});
    await until(() => !!ApiHost.serviceFor("example", null), "tried");
    await runCommand("api");
    await until(() => listRows().length === 3, "the list shows the file and both tries");
    const [example, fixture, pets] = listRows();
    Assert.stringContains(example, "tried");
    Assert.stringContains(example, "by you (:api add)");
    Assert.stringContains(fixture, "kept");
    Assert.stringContains(pets, "tried");
    Assert.ok(!pets.includes("ended"), "its try runs while its connection is open");
    Assert.stringContains(pets, "by agent lister");
    Assert.stringContains(pets, ":api keep pets");
    EventUtils.synthesizeKey("KEY_Escape", {});
    c.close();
    await until(
      async () =>
        (await ApiHost.list()).some((r) => r.name === "pets" && r.state === "tried, ended"),
      "ended with its connection",
    );
    await runCommand("api");
    await until(() => listRows()[2]?.includes("tried, ended"), "the list says it ended");
    EventUtils.synthesizeKey("KEY_Escape", {});
  });
});

// Behaviour 34: `:api drop` ends a try at once and is refused on a kept service.
add_task(async function api_drop_ends_a_try_and_refuses_a_kept_service() {
  await withApis(FIXTURE, async ({ folder }) => {
    const c = await agentClient();
    Assert.equal((await propose(c, "try")).result?.tried, "pets");
    await grant(c);
    await runCommand("api drop pets");
    await until(() => noticeText().includes("pets: try ended"), "the try ends");
    const r = await c.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.stringContains(r.error?.message ?? "", "no service pets");
    await runCommand("api drop fixture");
    await until(() => noticeText().includes("fixture:"), "a kept service is refused");
    Assert.stringContains(noticeText(), ":api remove fixture");
    Assert.ok(ApiHost.service("fixture"), "and stays");
    Assert.deepEqual(await tomlFiles(folder), Object.keys(apiFileTexts(FIXTURE)));
    await runCommand("api drop nope");
    await until(() => noticeText().includes("nope:"), "an unknown name is refused");
    c.close();
  });
});
