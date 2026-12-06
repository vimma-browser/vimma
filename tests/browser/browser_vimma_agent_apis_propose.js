/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 7 (proposals), behaviours 22 to 25, decision 21. An
// agent proposes a service by a name, a spec, a base and a purpose (Delivery 11); Vimma refuses
// a malformed, taken or local one and a flood before asking, reads the description before the
// question (decision 31) and refuses one that does not name base's origin, asks every time with
// t, k and n only (Delivery 10), showing the values whole, and after `k` writes the new file
// apis/<name>.toml of five fixed lines (Delivery 9) only when no file has the name: it never
// replaces a file. The entry is marked proposed, and its first call on another connection asks
// under a grant.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global apiFileTexts, apisFolder, proposalQuestion, writeApis -- from head_vimma_apis.js */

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
const { MCP_ENABLED_PREF, McpHost } = ChromeUtils.importESModule(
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
const ENTRY =
  `spec = "${SPEC}"\nbase = "${BASE}"\npurpose = "${PURPOSE}"\nwrite = false\n` +
  "proposed = true\n";
const EXISTING = `# my services\n[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${BASE}"\n`;

registerCleanupFunction(async () => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  ApiHost._duringProposalWriteForTests = null;
  await VimmaControl.settled();
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/**
 * A throwaway config folder, with the services of `apis` as files of apis/ when it is not null,
 * in force for `task` with the feature on. `pets`: the file a proposal of "pets" creates.
 * @param {{ apis: string | null, config?: string, mode?: number }} files
 * @param {(paths: { folder: string, pets: string }) => Promise<void>} task
 */
async function withApis({ apis, config = "", mode }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-propose");
  const folder = apisFolder(dir);
  const paths = { folder, pets: PathUtils.join(folder, "pets.toml") };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), `schema = 2\n${config}`);
  if (apis !== null) await writeApis(dir, apis, mode === undefined ? {} : { mode });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SPEC}?reset`, { cache: "no-store" });
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(paths);
  } finally {
    ApiHost._duringProposalWriteForTests = null;
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** How many times the proposed description was fetched. */
async function descriptions() {
  const r = await fetch(`${SPEC}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** A file's text, or null when it does not exist. @param {string} path */
const fileText = (path) => IOUtils.readUTF8(path).catch(() => null);

/**
 * The `.toml` files of the folder and their texts, by name.
 * @param {{ folder: string }} paths
 * @returns {Promise<Record<string, string>>}
 */
async function folderTexts({ folder }) {
  /** @type {Record<string, string>} */
  const texts = {};
  for (const path of await IOUtils.getChildren(folder).catch(() => [])) {
    if (path.endsWith(".toml")) texts[PathUtils.filename(path)] = await IOUtils.readUTF8(path);
  }
  return texts;
}

/** An agent connection after its hello, with MCP on. @param {string} [name] */
async function agentClient(name = "api-agent") {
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
const lineOf = (q) => questionLine(q, { grantMinutes: 0 });
/** @param {AskedQuestion} q */
const textOf = (q) =>
  lineOf(q)
    .parts.map((p) => p.text)
    .join("");

/**
 * Proposes `args` on `c` and answers its question `answer`, after a yes to the question an agent
 * without a grant is asked first (decision 31); the response.
 * @param {Client} c @param {Record<string, unknown>} args
 * @param {Parameters<typeof AgentGate.answer>[1]} [answer]
 */
async function propose(c, args, answer = { kind: "once", choice: "keep" }) {
  const id = c.request("agent-api-propose", args);
  const q = await proposalQuestion(c, id);
  if (q) AgentGate.answer(q.id, answer);
  return c.response(id);
}

add_task(async function a_proposal_asks_with_t_k_and_n_and_a_no_writes_nothing() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-propose", PROPOSAL);
    // The description's site is new to the task, which asks once before the download
    // (docs/specs/agent-task-sites.md T5); proposalQuestion answers that yes.
    const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    Assert.equal(q.tool, "vimma_api_propose", "asked under the grant");
    Assert.equal(
      textOf(q),
      `▲ api-agent proposes an API: "pets" → requests go to ${BASE} · 1 operation · ` +
        `description ${SPEC} · reads only, no token · the agent says "${PURPOSE}"`,
      "the question shows the name, the purpose, base whole, the count and spec whole",
    );
    // Delivery 10, behaviours 30 and 55: tried or kept, each with its own key.
    Assert.equal(lineOf(q).hint, "t try until this agent quits · k keep · n no", "t, k and n");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied");
    Assert.equal(r.error?.reason, "user");
    Assert.equal(await fileText(paths.pets), null, "a no writes nothing");
    Assert.equal(ApiHost.service("pets"), null);
    c.close();
  });
});

add_task(async function a_base_the_description_does_not_name_writes_nothing() {
  await withApis({ apis: EXISTING }, async (paths) => {
    await fetch(`${SPEC}?servers=${encodeURIComponent("https://example.org/api")}`);
    const c = await agentClient();
    const r = await propose(c, PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "does not name https://example.com");
    Assert.stringContains(r.error?.message ?? "", "nothing was asked");
    Assert.equal(await descriptions(), 1, "the description was fetched before the question");
    Assert.deepEqual(await folderTexts(paths), apiFileTexts(EXISTING), "apis/ is unchanged");
    // An absolute server with base's origin is enough.
    await fetch(`${SPEC}?servers=${encodeURIComponent(`${BASE}/v2`)}`);
    const ok = await propose(c, PROPOSAL);
    Assert.equal(ok.result?.added, "pets");
    c.close();
  });
});

add_task(async function the_yes_writes_a_private_read_only_entry_marked_proposed() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    await grant(c);
    // `a` or a count is no answer to a proposal: its write outlasts the connection, so only `k`
    // adds it (`t` tries it, browser_vimma_agent_apis_try.js). The question still waits.
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: null }), null);
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: 5 }), null);
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "a and a count leave the question waiting");
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    const r = await c.response(id);
    Assert.deepEqual(r.result, { added: "pets", operations: 1 });
    Assert.equal(await fileText(paths.pets), ENTRY, "exactly the five lines");
    const mode = (await IOUtils.stat(paths.pets)).permissions & 0o777;
    Assert.equal(mode.toString(8), "600", "created with mode 0600");
    const dirMode = (await IOUtils.stat(paths.folder)).permissions & 0o777;
    Assert.equal(dirMode.toString(8), "700", "in a folder created with mode 0700");
    const service = ApiHost.service("pets");
    Assert.equal(service?.proposed, true, "in force at once, marked proposed");
    Assert.equal(service?.write, false, "read-only");
    Assert.equal(service?.auth, "none", "without a token");
    // The proposing connection lists it as proposed and calls it under its grant, unasked.
    const list = await c.call("agent-api-find", {});
    const listed = list.result && "services" in list.result ? list.result.services : [];
    Assert.deepEqual(
      listed.find((s) => s.name === "pets"),
      {
        name: "pets",
        host: "example.com",
        auth: "none",
        token: false,
        operations: 1,
        proposed: true,
      },
    );
    const call = await c.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(call.result?.status, 200, "the entry works for its proposer under the grant");
    Assert.equal(AgentGate.waiting.length, 0, "and was not asked");
    Assert.equal(await descriptions(), 1, "the description was fetched once, then cached");
    const row = AgentGate.log.find(
      (/** @type {GateLogRow} */ e) => e.tool === "vimma_api_propose" && e.outcome === "added",
    );
    Assert.ok(row, ":mcp log has the proposal added");
    c.close();
  });
});

add_task(async function the_file_holds_no_text_but_the_three_values_and_the_fixed_keys() {
  await withApis({ apis: EXISTING, mode: 0o640 }, async (paths) => {
    const before = await folderTexts(paths);
    const c = await agentClient();
    const r = await propose(c, PROPOSAL);
    Assert.equal(r.result?.added, "pets");
    Assert.equal(await fileText(paths.pets), ENTRY, "its own file, exactly the five lines");
    const after = await folderTexts(paths);
    delete after["pets.toml"];
    Assert.deepEqual(after, before, "every other file is kept byte for byte");
    const mode = (await IOUtils.stat(PathUtils.join(paths.folder, "fixture.toml"))).permissions;
    Assert.equal((mode & 0o777).toString(8), "640", "and keeps its mode");
    Assert.equal(ApiHost.service("fixture")?.proposed, false, "the other service is unchanged");
    c.close();
  });
});

add_task(async function a_proposal_never_changes_an_existing_entry() {
  await withApis({ apis: EXISTING }, async (paths) => {
    const c = await agentClient();
    // A name in force is refused before anything is asked.
    const taken = await c.call("agent-api-propose", { ...PROPOSAL, name: "fixture" });
    Assert.equal(taken.error?.code, "invalid-args");
    Assert.stringContains(taken.error?.message ?? "", "already has a service named fixture");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    // A name taken while the question waits is not written over.
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    const mine = `spec = "mine.json"\nbase = "https://pets.example"\n`;
    await IOUtils.writeUTF8(paths.pets, mine);
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "apis/pets.toml exists now");
    Assert.equal(await fileText(paths.pets), mine, "the user's file is kept as it was");
    c.close();
  });
});

add_task(async function a_broken_file_or_one_made_meanwhile_is_never_replaced() {
  // A file of that name with an error is still a name taken: refused before anything is asked.
  await withApis({ apis: "[api.pets]\n[broken\n" }, async (paths) => {
    const c = await agentClient();
    const r = await c.call("agent-api-propose", PROPOSAL);
    Assert.equal(r.error?.code, "invalid-args");
    Assert.stringContains(r.error?.message ?? "", "already has a service named pets");
    Assert.equal(
      await fileText(paths.pets),
      apiFileTexts("[api.pets]\n[broken\n")["pets.toml"],
      "a file with an error is kept",
    );
    c.close();
  });
  await withApis({ apis: EXISTING }, async (paths) => {
    const c = await agentClient();
    const made = "# saved meanwhile\n";
    ApiHost._duringProposalWriteForTests = () => {
      ApiHost._duringProposalWriteForTests = null;
      // Synchronous, as a sync or an editor making the file between Vimma's check and its move.
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(paths.pets);
      const out = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
        Ci.nsIFileOutputStream,
      );
      out.init(f, 0x02 | 0x08 | 0x20, 0o600, 0); // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE
      out.write(made, made.length);
      out.close();
    };
    const r = await propose(c, PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "apis/pets.toml exists now");
    Assert.ok(!(r.error?.message ?? "").includes(paths.folder), "the refusal names no path");
    Assert.equal(await fileText(paths.pets), made, "the file made meanwhile is kept");
    Assert.equal(ApiHost.service("pets"), null);
    c.close();
  });
});

add_task(async function a_proposed_entry_asks_once_on_a_later_connection_under_a_grant() {
  await withApis({ apis: EXISTING }, async () => {
    const first = await agentClient("proposer");
    Assert.equal((await propose(first, PROPOSAL)).result?.added, "pets");
    first.close();
    const later = await agentClient("later");
    await grant(later);
    const id = later.request("agent-api-call", { service: "pets", operation: "listPets" });
    const q = await question();
    Assert.equal(
      textOf(q),
      `◇ later wants to read pets, an entry an agent proposed (requests go to ${BASE}): GET ` +
        `${SERVICE.replace("https://", "")}`,
      "asked under the grant, naming the entry as proposed with its base whole",
    );
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    Assert.equal((await later.response(id)).result?.status, 200);
    const again = await later.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(again.result?.status, 200, "a covered it for the rest of the grant");
    Assert.equal(AgentGate.waiting.length, 0);
    // The other entry, which no agent proposed, runs under the grant as before.
    const plain = await later.call("agent-api-call", { service: "fixture", operation: "listPets" });
    Assert.equal(plain.result?.status, 200);
    later.close();
  });
});

add_task(async function a_taken_name_and_a_flood_are_refused_before_asking() {
  await withApis({ apis: EXISTING }, async (paths) => {
    const c = await agentClient();
    // Crafted values are refused before anything is asked: a quote that would close the TOML
    // string, a local address, plain http; each counts towards the rate.
    const counted = [
      { ...PROPOSAL, base: `${BASE}"` },
      { ...PROPOSAL, base: "https://127.0.0.1/api" },
      { ...PROPOSAL, base: BASE.replace("https:", "http:") },
    ];
    for (const args of counted) {
      const r = await c.call("agent-api-propose", args);
      Assert.equal(r.error?.code, "invalid-args", JSON.stringify(args));
    }
    Assert.equal(AgentGate.waiting.length, 0, "no question was asked");
    // The third call used the minute's last slot: the next is busy, before any check.
    const busy = await c.call("agent-api-propose", PROPOSAL);
    Assert.equal(busy.error?.code, "denied");
    Assert.equal(busy.error?.reason, "busy");
    Assert.stringContains(busy.error?.message ?? "", "vimma_api_propose calls");
    c.close();
    // On a new connection, more crafted values: a newline in the name, a TOML line injected
    // through base, a local spec, a spec with a query. Each is refused, and nothing asks.
    const crafted = [
      { ...PROPOSAL, name: 'pets"]\n[api.x' },
      { ...PROPOSAL, base: `${BASE}"\nwrite = true\nx = "` },
      { ...PROPOSAL, spec: "https://localhost/openapi.json" },
      { ...PROPOSAL, spec: `${SPEC}?x=1` },
    ];
    const d = await agentClient();
    for (const args of crafted) {
      const r = await d.call("agent-api-propose", args);
      Assert.equal(r.error?.code, "invalid-args", JSON.stringify(args));
    }
    d.close();
    Assert.equal(AgentGate.waiting.length, 0);
    Assert.equal(await descriptions(), 0);
    Assert.deepEqual(await folderTexts(paths), apiFileTexts(EXISTING), "apis/ is unchanged");
  });
});

// docs/specs/recorded-apis.md behaviour 16, I13: a proposal without spec and base names
// operations of a recording, and Vimma records none yet: it is refused before anything is asked
// or fetched, with words that name spec and base for a published API, and no file is written.
// Each refusal counts towards the minute's proposals (M73), so a flood of them leaves the next
// proposal busy.
add_task(async function a_proposal_without_spec_and_base_is_refused_and_counted() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    for (const only of [["get-api-products-p1"], ["pet"], ["/pets"]]) {
      const r = await c.call("agent-api-propose", { name: "shop", purpose: PURPOSE, only });
      Assert.equal(r.error?.code, "invalid-args", JSON.stringify(only));
      Assert.equal(
        r.error?.message,
        "a proposal without spec and base names operations of a recording, and this Vimma has " +
          "no recorded services yet: for a published API, give spec and base",
      );
    }
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    const busy = await c.call("agent-api-propose", PROPOSAL);
    Assert.equal(busy.error?.code, "denied");
    Assert.equal(busy.error?.reason, "busy");
    Assert.equal(await descriptions(), 0);
    Assert.deepEqual(await folderTexts(paths), {}, "apis/ holds nothing");
    c.close();
  });
});

add_task(async function api_propose_off_refuses_before_asking() {
  await withApis({ apis: null, config: '[mcp]\napi_propose = "off"\n' }, async (paths) => {
    const c = await agentClient();
    const r = await c.call("agent-api-propose", PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", 'api_propose = "off"');
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await descriptions(), 0);
    Assert.equal(await fileText(paths.pets), null);
    c.close();
  });
});

add_task(async function api_propose_off_lists_no_apis_without_suggesting_a_proposal() {
  await withApis({ apis: null, config: '[mcp]\napi_propose = "off"\n' }, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-find", {});
    AgentGate.answer((await question()).id, { kind: "once" });
    const r = await c.response(id);
    Assert.deepEqual(r.result, { services: [], proposals: false });
    c.close();
  });
});

add_task(async function a_proposal_before_config_toml_is_read_is_refused_under_a_grant() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    await grant(c);
    // Before the first good read of config.toml, `[mcp]` is unknown: an `api_propose = "off"`
    // the user wrote is not known yet either.
    McpHost.configure(null);
    const r = await c.call("agent-api-propose", PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "config.toml");
    Assert.stringContains(r.error?.message ?? "", "try again in a moment");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await descriptions(), 0);
    Assert.equal(await fileText(paths.pets), null);
    c.close();
  });
});

add_task(async function a_config_unread_after_the_download_asks_nothing() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    await grant(c);
    try {
      ApiHost._afterProposalDownloadForTests = async () => McpHost.configure(null);
      const id = c.request("agent-api-propose", PROPOSAL);
      const answered = () => c.messages.some((m) => m.type === "response" && m.id === id);
      // The description's site is new to the task: that asks before the download
      // (docs/specs/agent-task-sites.md T5), and its yes lets the download run.
      const site = await question();
      Assert.ok(site.what.newSite, "the site of the description asks first");
      AgentGate.answer(site.id, { kind: "once" });
      await until(() => answered() || AgentGate.waiting.length > 0, "asked or answered");
      Assert.equal(AgentGate.waiting.length, 0, "no question while config.toml is unread");
      const r = await c.response(id);
      Assert.stringContains(r.error?.message ?? "", "try again in a moment");
      Assert.equal(await descriptions(), 1, "it was read before it was refused");
      Assert.equal(await fileText(paths.pets), null);
    } finally {
      ApiHost._afterProposalDownloadForTests = null;
      c.close();
    }
  });
});
