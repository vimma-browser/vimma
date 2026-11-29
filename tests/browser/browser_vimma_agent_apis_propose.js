/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 7 (proposals), behaviours 22 to 25, decision 21. An
// agent proposes a service by a name, a spec and a base; Vimma refuses a malformed, taken or
// local one and a flood before asking, asks every time with y and n only, showing the three
// values whole, fetches nothing before the yes, and after it appends five fixed lines to
// apis.toml only when the description names base's origin and the file reads with the entry as
// proposed. The entry is marked proposed, and its first call on another connection asks under a
// grant.

"use strict";

/* global Client -- from head_vimma_control.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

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
const PROPOSAL = { name: "pets", spec: SPEC, base: BASE };
const ENTRY = `[api.pets]\nspec = "${SPEC}"\nbase = "${BASE}"\nwrite = false\nproposed = true\n`;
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
 * A throwaway config folder, with apis.toml `apis` when it is not null, in force for `task` with
 * the feature on.
 * @param {{ apis: string | null, config?: string, mode?: number }} files
 * @param {(paths: { apis: string }) => Promise<void>} task
 */
async function withApis({ apis, config = "", mode }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-propose");
  const paths = { apis: PathUtils.join(dir, "apis.toml") };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), `schema = 2\n${config}`);
  if (apis !== null) {
    await IOUtils.writeUTF8(paths.apis, apis);
    if (mode !== undefined) await IOUtils.setPermissions(paths.apis, mode);
  }
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, true],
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

/** apis.toml's text, or null when it does not exist. @param {string} path */
const fileText = (path) => IOUtils.readUTF8(path).catch(() => null);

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
 * Proposes `args` on `c` and answers its question `answer`; the response.
 * @param {Client} c @param {Record<string, unknown>} args
 * @param {Parameters<typeof AgentGate.answer>[1]} [answer]
 */
async function propose(c, args, answer = { kind: "once" }) {
  const id = c.request("agent-api-propose", args);
  const q = await question();
  Assert.equal(q.tool, "vimma_api_propose", "the proposal is asked");
  AgentGate.answer(q.id, answer);
  return c.response(id);
}

add_task(async function a_proposal_asks_and_fetches_nothing_before_the_yes() {
  await withApis({ apis: null }, async (paths) => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = await question();
    Assert.equal(q.tool, "vimma_api_propose", "asked under the grant");
    Assert.equal(
      textOf(q),
      `▲ api-agent proposes an API for apis.toml: "pets" → requests go to ${BASE} · ` +
        `description ${SPEC} · reads only, no token, kept until you remove it`,
      "the question shows the name, base whole and spec whole",
    );
    Assert.equal(lineOf(q).hint, "y add it · n stop", "y and n only");
    Assert.equal(await descriptions(), 0, "nothing is fetched before the yes");
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "denied");
    Assert.equal(r.error?.reason, "user");
    Assert.equal(await descriptions(), 0, "a no fetches nothing");
    Assert.equal(await fileText(paths.apis), null, "and writes nothing");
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
    Assert.equal(await descriptions(), 1, "the description was fetched after the yes");
    Assert.equal(await fileText(paths.apis), EXISTING, "apis.toml is unchanged");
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
    // `a` or a count is no answer to a proposal: its write outlasts the connection, so only `y`
    // adds it. The question still waits.
    const id = c.request("agent-api-propose", PROPOSAL);
    const q = await question();
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: null }), null);
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: 5 }), null);
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "a and a count leave the question waiting");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.deepEqual(r.result, { added: "pets", operations: 1 });
    Assert.equal(await fileText(paths.apis), ENTRY, "exactly the five lines");
    const mode = (await IOUtils.stat(paths.apis)).permissions & 0o777;
    Assert.equal(mode.toString(8), "600", "created with mode 0600");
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

add_task(async function the_entry_holds_no_text_but_the_three_values_and_the_fixed_keys() {
  for (const before of [EXISTING, EXISTING.trimEnd()]) {
    await withApis({ apis: before, mode: 0o640 }, async (paths) => {
      const c = await agentClient();
      const r = await propose(c, PROPOSAL);
      Assert.equal(r.result?.added, "pets");
      const after = await fileText(paths.apis);
      Assert.equal(
        after,
        `${before}${before.endsWith("\n") ? "\n" : "\n\n"}${ENTRY}`,
        "the file's text before is kept byte for byte and the five lines appended",
      );
      const mode = (await IOUtils.stat(paths.apis)).permissions & 0o777;
      Assert.equal(mode.toString(8), "640", "an existing file keeps its mode");
      Assert.equal(ApiHost.service("fixture")?.proposed, false, "the other entry is unchanged");
      c.close();
    });
  }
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
    const q = await question();
    const mine = `${EXISTING}\n[api.pets]\nspec = "mine.json"\nbase = "https://pets.example"\n`;
    await IOUtils.writeUTF8(paths.apis, mine);
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "has a service named pets now");
    Assert.equal(await fileText(paths.apis), mine, "the user's entry is kept as it was");
    c.close();
  });
});

add_task(async function a_file_with_an_error_or_changed_meanwhile_is_not_written() {
  await withApis({ apis: "[api.broken\n" }, async (paths) => {
    const c = await agentClient();
    const r = await propose(c, PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "has an error at line 1");
    Assert.equal(await fileText(paths.apis), "[api.broken\n", "a file with an error is kept");
    c.close();
  });
  await withApis({ apis: EXISTING }, async (paths) => {
    const c = await agentClient();
    const edited = `${EXISTING}# saved meanwhile\n`;
    ApiHost._duringProposalWriteForTests = () => {
      ApiHost._duringProposalWriteForTests = null;
      // Synchronous, as an editor's save between Vimma's read and its rename would be.
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(paths.apis);
      const out = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
        Ci.nsIFileOutputStream,
      );
      out.init(f, 0x02 | 0x10, 0o600, 0); // PR_WRONLY | PR_APPEND, as an editor saving
      out.write("# saved meanwhile\n", 18);
      out.close();
    };
    const r = await propose(c, PROPOSAL);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "apis.toml changed meanwhile");
    Assert.ok(!(r.error?.message ?? "").includes(paths.apis), "the refusal names no path");
    Assert.equal(await fileText(paths.apis), edited, "the edit made meanwhile is kept");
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
    Assert.equal(await fileText(paths.apis), EXISTING, "apis.toml is unchanged");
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
    Assert.equal(await fileText(paths.apis), null);
    c.close();
  });
});

add_task(async function the_feature_off_has_no_propose_command() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  const c = await agentClient();
  const r = await c.call("agent-api-propose", PROPOSAL);
  Assert.equal(r.error?.code, "unknown-command");
  c.close();
});
