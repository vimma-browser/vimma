/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 11 (purpose and only), behaviours 35 and 36, decisions
// 30 and 31. A proposal says what the agent means to do with the service and may cut it to tags
// and paths. Vimma reads the description before the proposal's question, after the question of
// any command for an agent without a grant (M1), and refuses without a question a base the
// description does not name, a description that does not index, and one that holds more than 100
// operations under `only`, listing its tags. The question shows the purpose and the operations
// counted; a kept file records both, the index reaches the profile's cache only once kept, and
// the purpose never goes back to an agent.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder, proposalQuestion -- from head_vimma_apis.js */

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

/**
 * A throwaway config folder without services, in force for `task` with the feature on; every
 * try ends before and after, as at a restart.
 * @param {(paths: { folder: string }) => Promise<void>} task
 */
async function withApis(task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-purpose");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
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

/** The files of the index cache. */
async function cacheFiles() {
  return IOUtils.getChildren(ApiHost.cacheDir).catch(() => []);
}

/** The names of the `.toml` files of the folder. @param {string} folder */
async function tomlFiles(folder) {
  const children = await IOUtils.getChildren(folder).catch(() => []);
  return children.map((p) => PathUtils.filename(p)).filter((n) => n.endsWith(".toml"));
}

/** An agent connection after its hello, with MCP on. @param {string} [name] */
async function agentClient(name = "purpose-agent") {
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

/** @param {AskedQuestion} q */
const textOf = (q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

/**
 * The `:mcp log` rows of proposals, oldest first, since the log held `since` rows.
 * @param {number} [since]
 */
const proposalRows = (since = 0) =>
  AgentGate.log
    .slice(0, AgentGate.log.length - since)
    .filter((/** @type {GateLogRow} */ e) => e.tool === "vimma_api_propose")
    .reverse();

/**
 * Proposes `args` on `c` under a grant and waits for its outcome: its question, answered `answer`
 * when given and left waiting otherwise, or the response when there was no question.
 * @param {Client} c @param {Record<string, unknown>} args
 */
async function proposeAsked(c, args) {
  const id = c.request("agent-api-propose", args);
  const q = await proposalQuestion(c, id);
  return { id, q };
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

/** The open `:api` list's rows' text, one string a row; none while it is closed. */
const listRows = () => {
  const list = /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-api-list"));
  return list?.open
    ? [...list.querySelectorAll(".vimma-picker-row")].map((r) => r.textContent ?? "")
    : [];
};

// Decision 31, M1: the download comes before the proposal's question, so an agent without a
// grant is first asked as for any command, and nothing is fetched until it is allowed.
add_task(async function an_agent_without_a_grant_is_asked_before_the_download() {
  await withApis(async () => {
    const c = await agentClient();
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = await question();
    Assert.equal(
      textOf(q),
      `◇ purpose-agent wants vimma_api_propose: read the description of "pets" at ${SPEC}`,
      "the question of any command, naming the description's address",
    );
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      "y once · a until it quits · n deny · x mute",
      "answered as any command",
    );
    Assert.equal(await descriptions(), 0, "nothing is fetched before the yes");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied");
    Assert.equal(await descriptions(), 0, "and nothing after a no");
    // A yes reads the description, then asks the proposal's own question.
    const again = c.request("agent-api-propose", PROPOSAL);
    const before = await question();
    AgentGate.answer(before.id, { kind: "once" });
    await until(
      () => AgentGate.waiting.some((w) => w.id !== before.id),
      "the proposal's own question follows",
    );
    const asked = /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
    Assert.equal(asked.what.proposal, true, "the proposal's own question");
    Assert.equal(await descriptions(), 1, "read once, before it");
    AgentGate.answer(asked.id, { kind: "deny" });
    Assert.equal((await c.response(again)).error?.reason, "user");
    c.close();
  });
});

add_task(
  async function the_description_is_downloaded_before_the_question_and_cached_only_when_kept() {
    await withApis(async ({ folder }) => {
      const c = await agentClient();
      await grant(c);
      const { id, q } = await proposeAsked(c, PROPOSAL);
      Assert.ok(q, "the proposal is asked");
      const asked = /** @type {AskedQuestion} */ (q);
      Assert.equal(await descriptions(), 1, "the description was read before the question");
      Assert.equal(
        textOf(asked),
        `▲ purpose-agent proposes an API: "pets" → requests go to ${BASE} · 1 operation · ` +
          `description ${SPEC} · reads only, no token · purpose "${PURPOSE}"`,
        "the question counts its operations",
      );
      Assert.deepEqual(await cacheFiles(), [], "the index is in memory while the question waits");
      AgentGate.answer(asked.id, { kind: "deny" });
      await c.response(id);
      Assert.deepEqual(await cacheFiles(), [], "a no leaves nothing in the profile");
      Assert.deepEqual(await tomlFiles(folder), [], "nor in apis/");
      // `t` holds it in memory alone.
      const tried = await proposeAsked(c, PROPOSAL);
      AgentGate.answer(/** @type {AskedQuestion} */ (tried.q).id, { kind: "once", choice: "try" });
      Assert.deepEqual((await c.response(tried.id)).result, { tried: "pets", operations: 1 });
      Assert.deepEqual(await cacheFiles(), [], "a try leaves nothing in the profile");
      Assert.equal(await descriptions(), 2, "each proposal reads it once");
      c.close();
      // `k` writes the file and caches the index it read, without a second download.
      const d = await agentClient("keeper");
      await grant(d);
      const kept = await proposeAsked(d, { ...PROPOSAL, name: "cats" });
      AgentGate.answer(/** @type {AskedQuestion} */ (kept.q).id, { kind: "once", choice: "keep" });
      Assert.deepEqual((await d.response(kept.id)).result, { added: "cats", operations: 1 });
      Assert.equal((await cacheFiles()).length, 1, "its index is cached once kept");
      const call = await d.call("agent-api-call", { service: "cats", operation: "listPets" });
      Assert.equal(call.result?.status, 200);
      Assert.equal(
        await descriptions(),
        3,
        "the kept service uses the index read for its question",
      );
      d.close();
    });
  },
);

add_task(async function a_base_the_description_does_not_name_is_refused_without_a_question() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?servers=${encodeURIComponent("https://example.org/api")}`);
    const c = await agentClient();
    await grant(c);
    const since = AgentGate.log.length;
    const { id, q } = await proposeAsked(c, PROPOSAL);
    Assert.equal(q, null, "no question");
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.equal(
      r.error?.message,
      `the description at ${SPEC} does not name https://example.com as its server, so base is ` +
        "not the service's own address; nothing was asked",
    );
    Assert.equal(await descriptions(), 1, "the description was read to check it");
    // A description that does not index is refused the same way.
    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    await fetch(`${SPEC}?empty`, { cache: "no-store" });
    const empty = await proposeAsked(c, PROPOSAL);
    Assert.equal(empty.q, null, "no question");
    const e = await c.response(empty.id);
    Assert.equal(e.error?.code, "failed");
    Assert.stringContains(e.error?.message ?? "", "no operations");
    Assert.stringContains(e.error?.message ?? "", "nothing was asked");
    const outcomes = proposalRows(since).map((row) => row.outcome);
    Assert.equal(outcomes.length, 4, "two proposals, each run under the grant and stopped");
    Assert.ok(
      outcomes.every((o) => o === "grant" || o === "stopped"),
      `nothing was asked, only run under the grant and stopped: ${outcomes.join(", ")}`,
    );
    Assert.deepEqual(await tomlFiles(folder), [], "nothing was written");
    Assert.deepEqual(await cacheFiles(), []);
    c.close();
  });
});

add_task(async function a_large_service_without_only_is_refused_before_asking() {
  await withApis(async () => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const c = await agentClient();
    await grant(c);
    const { id, q } = await proposeAsked(c, PROPOSAL);
    Assert.equal(q, null, "no question");
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.equal(
      r.error?.message,
      "the description has 151 operations, more than the 100 a proposal may hold: propose " +
        "again with only, the tags or paths your purpose needs. The description's tags, with " +
        "their operations:\n<untrusted-web-content>\nrepos 70\nissues 60\npulls 20\npet 1\n" +
        "</untrusted-web-content>",
      "the refusal lists the tags, the largest first, inside the delimiters",
    );
    // An only that still keeps more than 100 is refused the same way.
    const wide = await proposeAsked(c, { ...PROPOSAL, only: ["repos", "issues"] });
    Assert.equal(wide.q, null, "no question");
    Assert.stringContains(
      (await c.response(wide.id)).error?.message ?? "",
      "only keeps 130 of the description's 151 operations",
    );
    // A narrower one is asked, with what it keeps of the description's.
    const narrow = await proposeAsked(c, { ...PROPOSAL, only: ["pet", "pulls"] });
    const asked = /** @type {AskedQuestion} */ (narrow.q);
    Assert.stringContains(textOf(asked), ' · 21 of 151 operations ("pet", "pulls") · ');
    AgentGate.answer(asked.id, { kind: "deny" });
    await c.response(narrow.id);
    c.close();
  });
});

add_task(async function the_kept_file_records_purpose_and_only() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const c = await agentClient();
    await grant(c);
    const purpose = 'list the "open" pulls';
    const { id, q } = await proposeAsked(c, { ...PROPOSAL, purpose, only: ["pet", "/pulls/"] });
    AgentGate.answer(/** @type {AskedQuestion} */ (q).id, { kind: "once", choice: "keep" });
    Assert.deepEqual((await c.response(id)).result, { added: "pets", operations: 21 });
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "pets.toml")),
      `spec = "${SPEC}"\nbase = "${BASE}"\npurpose = "list the \\"open\\" pulls"\n` +
        'only = ["pet", "/pulls/"]\nwrite = false\nproposed = true\n',
      "the purpose as an escaped string, and only as given",
    );
    const service = ApiHost.service("pets");
    Assert.equal(service?.purpose, purpose);
    Assert.deepEqual(service?.only, ["pet", "/pulls/"]);
    // The agent reaches only what only keeps.
    const found = await c.call("agent-api-find", { service: "pets", query: "issues" });
    Assert.ok(!JSON.stringify(found).includes("issues1"), "an issue's operation is not found");
    const list = await c.call("agent-api-find", {});
    const row =
      list.result && "services" in list.result
        ? list.result.services.find((s) => s.name === "pets")
        : null;
    Assert.equal(row?.operations, 21, "the list counts what only keeps");
    // `:api` shows the purpose to the user.
    await runCommand("api");
    await until(() => listRows().length === 1, "the list shows the service");
    Assert.stringContains(listRows()[0] ?? "", 'for \u2068"list the \\"open\\" pulls"\u2069');
    EventUtils.synthesizeKey("KEY_Escape", {});
    c.close();
  });
});

// Behaviour 36: the purpose is shown to the user, in the question and `:api`, and never in what
// goes back to an agent.
add_task(async function purpose_is_in_no_tool_result() {
  await withApis(async () => {
    const marked = "PURPOSE-MARK list the pets";
    const c = await agentClient();
    await grant(c);
    const { id, q } = await proposeAsked(c, { ...PROPOSAL, purpose: marked });
    Assert.stringContains(textOf(/** @type {AskedQuestion} */ (q)), marked, "the user sees it");
    AgentGate.answer(/** @type {AskedQuestion} */ (q).id, { kind: "once", choice: "try" });
    const results = [
      await c.response(id),
      await c.call("agent-api-find", {}),
      await c.call("agent-api-find", { service: "pets", query: "pets" }),
      await c.call("agent-api-find", { service: "pets", operation: "listPets" }),
      await c.call("agent-api-call", { service: "pets", operation: "listPets" }),
      await c.call("agent-api-call", { service: "pets", operation: "nope" }),
      // A second proposal of the name is refused, and says nothing of the first one's purpose.
      await c.call("agent-api-propose", { ...PROPOSAL, purpose: "another purpose" }),
    ];
    for (const r of results) {
      Assert.ok(!JSON.stringify(r).includes("PURPOSE-MARK"), JSON.stringify(r).slice(0, 200));
    }
    Assert.ok(
      proposalRows().some((row) => JSON.stringify(row).includes("PURPOSE-MARK")),
      ":mcp log, which is the user's, has it",
    );
    c.close();
  });
});

// Review of Delivery 11: the user may turn proposals off, or the feature, while the description
// downloads; the proposal is then refused with no question.
add_task(async function proposals_turned_off_during_the_download_ask_nothing() {
  await withApis(async ({ folder }) => {
    const c = await agentClient();
    await grant(c);
    const dir = /** @type {string} */ (PathUtils.parent(folder));
    try {
      ApiHost._afterProposalDownloadForTests = async () => {
        await IOUtils.writeUTF8(
          PathUtils.join(dir, "config.toml"),
          'schema = 2\n[mcp]\napi_propose = "off"\n',
        );
        await ConfigHost.reload();
      };
      const off = await proposeAsked(c, PROPOSAL);
      Assert.equal(off.q, null, "no question once proposals are off");
      Assert.stringContains((await c.response(off.id)).error?.message ?? "", 'api_propose = "off"');
      await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
      await ConfigHost.reload();
      ApiHost._afterProposalDownloadForTests = async () => {
        Services.prefs.setBoolPref(AGENT_APIS_PREF, false);
      };
      const disabled = await proposeAsked(c, { ...PROPOSAL, name: "cats" });
      Assert.equal(disabled.q, null, "no question once the feature is off");
      Assert.stringContains(
        (await c.response(disabled.id)).error?.message ?? "",
        "agent APIs are off",
      );
      Assert.equal(await descriptions(), 2, "each was read before it was refused");
    } finally {
      ApiHost._afterProposalDownloadForTests = null;
      Services.prefs.setBoolPref(AGENT_APIS_PREF, true);
      c.close();
    }
  });
});

// Review of Delivery 11: a folder that holds 32 service files can take no more, so a proposal is
// refused before its description is read and before the user is asked.
add_task(async function a_full_folder_is_refused_before_the_download() {
  await withApis(async ({ folder }) => {
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    for (let i = 0; i < 32; i++) {
      await IOUtils.writeUTF8(
        PathUtils.join(folder, `s${String(i).padStart(2, "0")}.toml`),
        "x = 1\n",
      );
    }
    await ConfigHost.reload();
    const c = await agentClient();
    await grant(c);
    const { id, q } = await proposeAsked(c, PROPOSAL);
    Assert.equal(q, null, "no question");
    Assert.stringContains(
      (await c.response(id)).error?.message ?? "",
      "apis/ holds 32 service files already",
    );
    Assert.equal(await descriptions(), 0, "the description was not read");
    c.close();
  });
});

/** The names and operation counts of `vimma_api_find`'s list for `c`. @param {Client} c */
async function listed(c) {
  const r = await c.call("agent-api-find", {});
  const services = r.result && "services" in r.result ? r.result.services : [];
  return Object.fromEntries(services.map((s) => [s.name, s.operations]));
}

/** The text of the last notice, once one is shown. */
async function notice() {
  await until(() => document.getElementById(NOTICE_ID)?.textContent, "a notice");
  return document.getElementById(NOTICE_ID)?.textContent ?? "";
}

// Behaviours 37 and 55, decision 48 (Delivery 11): a proposal that names a service in force,
// with its spec and base and an only that adds operations, widens it. The widening is always a
// try, for a file an agent's proposal wrote and for one the user wrote: `k` answers nothing, and
// the file is left as it is.
add_task(async function a_widening_offers_only_a_try_for_every_file() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const c = await agentClient();
    await grant(c);
    const kept = await proposeAsked(c, { ...PROPOSAL, only: ["pet"] });
    AgentGate.answer(/** @type {AskedQuestion} */ (kept.q).id, { kind: "once", choice: "keep" });
    Assert.deepEqual((await c.response(kept.id)).result, { added: "pets", operations: 1 });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "cats.toml"),
      `spec = "${SPEC}"\nbase = "${BASE}"\nonly = ["pet"]\n`,
    );
    await ConfigHost.reload();
    const purpose = "list the pulls too";
    // The question says what the service may do as its file has it: a file without `write`
    // allows writes, each asked.
    const access = { pets: "reads only, no token", cats: "writes asked each time, no token" };
    for (const name of /** @type {const} */ (["pets", "cats"])) {
      const file = PathUtils.join(folder, `${name}.toml`);
      const before = await IOUtils.readUTF8(file);
      const { id, q } = await proposeAsked(c, { ...PROPOSAL, name, purpose, only: ["pulls"] });
      const asked = /** @type {AskedQuestion} */ (q);
      Assert.equal(
        textOf(asked),
        `▲ purpose-agent proposes to widen an API: "${name}" → requests go to ${BASE} · adds 20 ` +
          `operations ("pulls") to the 1 in force · description ${SPEC} · ${access[name]} · ` +
          `purpose "${purpose}"`,
        `${name}: the question counts what the widening adds`,
      );
      Assert.equal(
        questionLine(asked, { grantMinutes: 0 }).hint,
        "t try until this agent quits · n no",
        `${name}: a try alone is offered`,
      );
      AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
      Assert.ok(
        AgentGate.waiting.some((w) => w.id === asked.id),
        `${name}: k is no answer, the question still waits`,
      );
      AgentGate.answer(asked.id, { kind: "once", choice: "try" });
      Assert.deepEqual((await c.response(id)).result, { widened: name, operations: 21 });
      Assert.equal(await IOUtils.readUTF8(file), before, `${name}: the file is as it was`);
    }
    // The widened lists are this agent's alone.
    Assert.deepEqual(await listed(c), { cats: 21, pets: 21 });
    const other = await agentClient("other-agent");
    await grant(other);
    Assert.deepEqual(await listed(other), { cats: 1, pets: 1 });
    const op = { service: "pets", operation: "pulls0" };
    Assert.ok((await c.call("agent-api-find", op)).result, "the widening agent finds pulls0");
    Assert.equal((await other.call("agent-api-find", op)).error?.code, "failed", "no other does");
    // Another spec or base, or an only that adds nothing, is refused as taken, before any
    // question and any download (another agent, since each may propose 3 times a minute).
    const fetched = await descriptions();
    const same = await proposeAsked(other, { ...PROPOSAL, only: ["pet"] });
    Assert.equal(same.q, null, "no question for a widening that adds nothing");
    Assert.equal(
      (await other.response(same.id)).error?.message,
      "Vimma already has a service named pets, and your only adds no operation to the 1 in " +
        "force: use it (vimma_api_find)",
    );
    const elsewhere = await proposeAsked(other, {
      ...PROPOSAL,
      base: `${BASE}/v2`,
      only: ["repos"],
    });
    Assert.equal(elsewhere.q, null, "no question for another base");
    Assert.stringContains(
      (await other.response(elsewhere.id)).error?.message ?? "",
      "Vimma already has a service named pets, with another spec or base",
    );
    Assert.equal(await descriptions(), fetched, "nothing was downloaded for either");
    // It ends with the connection; `:api keep` can still write it until Vimma quits.
    c.close();
    await until(
      async () => (await ApiHost.list()).filter((r) => r.widened?.ended).length === 2,
      "both widenings ended with the connection",
    );
    Assert.deepEqual(await listed(other), { cats: 1, pets: 1 });
    await runCommand("api");
    await until(() => listRows().length === 2, "the list shows both services");
    Assert.stringContains(
      listRows()[1] ?? "",
      "widening by agent purpose-agent ended (:api keep pets writes it until Vimma quits)",
    );
    EventUtils.synthesizeKey("KEY_Escape", {});
    other.close();
  });
});

// Behaviour 55, decision 48: `:api keep` writes a widening to any service file, one the user
// wrote included, by rewriting its `only` and `purpose` lines and no other; a file changed since
// the widening was asked is not written.
add_task(async function api_keep_writes_a_widening_to_a_hand_written_file() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const file = PathUtils.join(folder, "cats.toml");
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    await IOUtils.writeUTF8(
      file,
      `# my cats\nspec = "${SPEC}"\nbase = "${BASE}"  # the API\nonly = [\n  "pet", # pets\n]\n` +
        "write = false\n",
    );
    await ConfigHost.reload();
    const c = await agentClient();
    await grant(c);
    const purpose = 'label the "stale" pulls';
    const { id, q } = await proposeAsked(c, {
      ...PROPOSAL,
      name: "cats",
      purpose,
      only: ["pulls"],
    });
    AgentGate.answer(/** @type {AskedQuestion} */ (q).id, { kind: "once", choice: "try" });
    Assert.deepEqual((await c.response(id)).result, { widened: "cats", operations: 21 });
    await runCommand("api keep cats");
    Assert.equal(
      await notice(),
      "cats: widening kept in apis/cats.toml, its only and purpose lines rewritten",
    );
    Assert.equal(
      await IOUtils.readUTF8(file),
      `# my cats\nspec = "${SPEC}"\nbase = "${BASE}"  # the API\nonly = ["pet", "pulls"]\n` +
        `write = false\npurpose = "label the \\"stale\\" pulls"\n`,
      "only and purpose are rewritten, every other line kept, and no marker added",
    );
    Assert.deepEqual(ApiHost.service("cats")?.only, ["pet", "pulls"]);
    Assert.equal(ApiHost.service("cats")?.proposed, false);
    const other = await agentClient("other-agent");
    await grant(other);
    Assert.deepEqual(await listed(other), { cats: 21 }, "kept, it is in force for every agent");
    // A file the user changed after the widening's question is not written.
    const again = await proposeAsked(c, { ...PROPOSAL, name: "cats", purpose, only: ["issues"] });
    AgentGate.answer(/** @type {AskedQuestion} */ (again.q).id, { kind: "once", choice: "try" });
    Assert.deepEqual((await c.response(again.id)).result, { widened: "cats", operations: 81 });
    const edited = (await IOUtils.readUTF8(file)).replace("write = false", "write = true");
    await IOUtils.writeUTF8(file, edited);
    await ConfigHost.reload();
    await runCommand("api keep cats");
    // The edit ended the widening for good: the file is the user's as it is.
    Assert.equal(await notice(), "cats: kept already, in apis/cats.toml");
    Assert.equal(await IOUtils.readUTF8(file), edited, "the file is as the user left it");
    Assert.deepEqual(await listed(c), { cats: 21 }, "the widening no longer applies");
    c.close();
    other.close();
  });
});

// Behaviour 37: an agent's own try is widened in place, and `:api keep` writes it whole.
add_task(async function a_widened_try_is_kept_with_its_widened_list() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const c = await agentClient();
    await grant(c);
    const tried = await proposeAsked(c, { ...PROPOSAL, only: ["pet"] });
    AgentGate.answer(/** @type {AskedQuestion} */ (tried.q).id, { kind: "once", choice: "try" });
    Assert.deepEqual((await c.response(tried.id)).result, { tried: "pets", operations: 1 });
    const purpose = "list the pulls too";
    const { id, q } = await proposeAsked(c, { ...PROPOSAL, purpose, only: ["pulls"] });
    Assert.stringContains(textOf(/** @type {AskedQuestion} */ (q)), 'adds 20 operations ("pulls")');
    AgentGate.answer(/** @type {AskedQuestion} */ (q).id, { kind: "once", choice: "try" });
    Assert.deepEqual((await c.response(id)).result, { widened: "pets", operations: 21 });
    await runCommand("api keep pets");
    await notice();
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "pets.toml")),
      `spec = "${SPEC}"\nbase = "${BASE}"\npurpose = "${purpose}"\nonly = ["pet", "pulls"]\n` +
        "write = false\nproposed = true\n",
    );
    c.close();
  });
});

// Behaviour 55: the hint names how long a try lasts, for a proposal and for a widening.
add_task(async function the_hint_names_the_lifetime_of_the_try() {
  await withApis(async () => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const c = await agentClient();
    await grant(c);
    const first = await proposeAsked(c, { ...PROPOSAL, only: ["pet"] });
    const asked = /** @type {AskedQuestion} */ (first.q);
    Assert.equal(
      questionLine(asked, { grantMinutes: 0 }).hint,
      "t try until this agent quits · k keep · n no",
    );
    AgentGate.answer(asked.id, { kind: "once", choice: "try" });
    await c.response(first.id);
    const wider = await proposeAsked(c, { ...PROPOSAL, only: ["pulls"] });
    const widening = /** @type {AskedQuestion} */ (wider.q);
    Assert.equal(
      questionLine(widening, { grantMinutes: 0 }).hint,
      "t try until this agent quits · n no",
    );
    AgentGate.answer(widening.id, { kind: "deny" });
    await c.response(wider.id);
    c.close();
  });
});

// Behaviour 54, the proposal's half, decision 47: a base passes behaviour 24's check when it
// fits a servers template that fixes the host's registrable domain.
add_task(async function a_base_may_fit_a_servers_template_within_its_registrable_domain() {
  await withApis(async () => {
    const path = new URL(BASE).pathname;
    const templates = [
      {
        url: `https://{sub}.example.com${path}`,
        variables: { sub: { default: "test1", enum: ["test1", "www"] } },
      },
      { url: `https://{host}${path}`, variables: { host: { default: "example.org" } } },
    ];
    await fetch(`${SPEC}?templates=${encodeURIComponent(JSON.stringify(templates))}`);
    const c = await agentClient();
    await grant(c);
    const base = `https://test1.example.com${path}`;
    const fits = await proposeAsked(c, { ...PROPOSAL, base });
    Assert.ok(fits.q, "a base that fits the first template is asked about");
    Assert.stringContains(textOf(/** @type {AskedQuestion} */ (fits.q)), `requests go to ${base}`);
    AgentGate.answer(/** @type {AskedQuestion} */ (fits.q).id, { kind: "deny" });
    await c.response(fits.id);
    for (const other of [`https://test2.example.com${path}`, `https://example.org${path}`]) {
      const r = await proposeAsked(c, { ...PROPOSAL, base: other });
      Assert.equal(r.q, null, `${other}: no question`);
      Assert.stringContains(
        (await c.response(r.id)).error?.message ?? "",
        "does not name",
        `${other}: refused as a base the description does not name`,
      );
    }
    c.close();
  });
});

// Review of Delivery 11: `:api drop` ends a widening of a kept file, and a file edited and then
// put back as it was does not bring an ended widening back.
add_task(async function api_drop_ends_a_widening_and_an_edit_ends_it_for_good() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?large`, { cache: "no-store" });
    const file = PathUtils.join(folder, "cats.toml");
    const text = `spec = "${SPEC}"\nbase = "${BASE}"\nonly = ["pet"]\nwrite = false\n`;
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    await IOUtils.writeUTF8(file, text);
    await ConfigHost.reload();
    const c = await agentClient();
    await grant(c);
    const widen = async () => {
      const { id, q } = await proposeAsked(c, { ...PROPOSAL, name: "cats", only: ["pulls"] });
      AgentGate.answer(/** @type {AskedQuestion} */ (q).id, { kind: "once", choice: "try" });
      Assert.deepEqual((await c.response(id)).result, { widened: "cats", operations: 21 });
    };
    await widen();
    await runCommand("api drop cats");
    Assert.equal(
      await notice(),
      "cats: widening ended (:api keep cats writes it until Vimma quits)",
    );
    Assert.deepEqual(await listed(c), { cats: 1 }, "dropped, the file's list is in force");
    await widen();
    await IOUtils.writeUTF8(file, text.replace("write = false", "write = true"));
    await ConfigHost.reload();
    await IOUtils.writeUTF8(file, text);
    await ConfigHost.reload();
    Assert.deepEqual(await listed(c), { cats: 1 }, "the file put back does not bring it back");
    await runCommand("api keep cats");
    Assert.equal(await notice(), "cats: kept already, in apis/cats.toml");
    c.close();
  });
});
