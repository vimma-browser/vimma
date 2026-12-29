/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-one-question.md, delivery 8 (decision 7; security.md M72, M85, M128). In
// the mode `[mcp] ask = "start"` a write through a service that does not read as irreversible
// runs under the grant, and without a grant still asks with `y` and `n`; a `DELETE`, or a write
// whose operation, address or a short value reads as deleting, sending and the like, asks under
// the grant too; a token service's write runs only when its file says `write = true` and the
// token's cover holds. A write that reads as paying is refused in both modes, for every agent,
// before anything is asked or sent, and the user is told. The mode `sends` keeps every write's
// question. The fixture service echoes what a write sent.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global waitUntil, shownNoticeText, question, runCommandLine -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */
/* global apisFolder, writeApis -- from head_vimma_apis.js */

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
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_ENTRY = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
const TOKEN = "ghp_Vimma0Test1Token2/+=~xyz";

const clients: Client[] = [];

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(async () => {
    McpHost._askForTests = "sends";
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

async function tidy() {
  for (const c of clients.splice(0)) c.close();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  McpHost._askForTests = "sends";
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

/**
 * A throwaway config folder with the services of `apis` as files of apis/, in force for `task`
 * with the feature on; the cache, the stored tokens and the fixture's counters are emptied
 * before and after.
 */
async function withApis(apis: string, task: (apis: string) => Promise<void>) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-api-write-start");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  ApiHost.rates.clear();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(apisFolder(dir));
  } finally {
    AgentGate.revoke();
    for (const s of ApiHost.services) await ApiHost.forgetToken(s.name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    ApiHost.rates.clear();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** The fixture service's operation requests so far. */
async function calls() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return ((await r.json()) as { count: number }).count;
}

/** An agent connection after its hello, with MCP on. */
const agentClient = () => connectAgent("api-agent", { mcpOn: true, track: clients });

/** A grant for `c`, made on a find answered `a`; returns that question. */
async function grant(c: Client) {
  const id = c.request("agent-api-find", {});
  const q = await question();
  AgentGate.answer(q.id, { kind: "grant", minutes: null });
  await c.response(id);
  Assert.equal(AgentGate.grants().length, 1, "the connection has a grant");
  return q;
}

/**
 * `agent-api-call` with `args`, expected to run without a question: a question that comes is
 * answered no and fails the check, so that a test of a call that should not ask never hangs.
 */
async function callUnasked(c: Client, args: Record<string, unknown>) {
  const id = c.request("agent-api-call", args);
  let done = false;
  const response = c.response(id).finally(() => {
    done = true;
  });
  await waitUntil(() => done || AgentGate.waiting.length > 0, "the call ran or asked");
  const q = AgentGate.waiting[0];
  Assert.ok(done || !q, "it ran without a question");
  if (!done && q) AgentGate.answer(q.id, { kind: "deny" });
  return response;
}

/** The `:mcp log` rows of the API tool, newest first. */
const apiRows = () => AgentGate.log.filter((e: GateLogRow) => e.tool === "vimma_api_call");

const ADD = { service: "fixture", operation: "addPet", body: { name: "Rex", note: "a good dog" } };
const PAYS = { ...ADD, body: { name: "Rex", action: "buy" } };

addTidyTask(async function a_write_runs_under_a_grant() {
  McpHost._askForTests = "start";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await callUnasked(c, ADD);
    Assert.equal(r.result?.status, 200, `the write ran: ${JSON.stringify(r.error)}`);
    Assert.equal(AgentGate.waiting.length, 0, "unasked under the grant");
    Assert.equal(await calls(), 1, "sent once");
    Assert.ok(
      apiRows().some((e: GateLogRow) => e.outcome === "grant"),
      ":mcp log says it ran under the grant",
    );
    // A text value with spaces is free text, not an action: it runs too.
    const note = await callUnasked(c, {
      ...ADD,
      body: { name: "Rex", note: "delete the old one and send a note" },
    });
    Assert.equal(note.result?.status, 200, "free text is not read as an action");
    Assert.equal(await calls(), 2);
  });
});

addTidyTask(async function without_a_grant_a_write_asks_and_its_yes_makes_no_grant() {
  McpHost._askForTests = "start";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-call", ADD);
    const q = await question();
    Assert.equal(questionLine(q, { grantMinutes: 0 }).hint.startsWith("y send it · n stop"), true);
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(id)).result?.status, 200, "the yes sends it");
    Assert.equal(AgentGate.grants().length, 0, "and makes no grant");
  });
});

addTidyTask(async function a_delete_asks_under_a_grant() {
  McpHost._askForTests = "start";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const del = c.request("agent-api-call", { service: "fixture", operation: "deletePets" });
    const q = await question();
    Assert.equal(q.tool, "vimma_api_call", "a DELETE asks under the grant");
    Assert.equal(await calls(), 0, "nothing sent before the yes");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.equal((await c.response(del)).result?.status, 200);
    // A short value that names a lasting action asks too.
    const archived = c.request("agent-api-call", {
      ...ADD,
      body: { name: "Rex", status: "archived" },
    });
    const q2 = await question();
    AgentGate.answer(q2.id, { kind: "deny" });
    Assert.equal((await c.response(archived)).error?.code, "denied");
    Assert.equal(await calls(), 1, "a no sends nothing");
  });
});

addTidyTask(async function the_mode_sends_asks_for_every_write() {
  McpHost._askForTests = "sends";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", ADD);
    const q = await question();
    Assert.stringContains(questionLine(q, { grantMinutes: 0 }).hint, "m this and 10 more addPet");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.equal((await c.response(id)).result?.status, 200);
  });
});

addTidyTask(async function a_write_that_pays_is_refused_in_both_modes() {
  await withApis(SERVICE_ENTRY, async () => {
    for (const mode of ["start", "sends"] as const) {
      McpHost._askForTests = mode;
      const c = await agentClient();
      await grant(c);
      const r = await callUnasked(c, PAYS);
      Assert.equal(r.error?.code, "failed", `${mode}: refused`);
      Assert.stringContains(
        r.error?.message ?? "",
        `fixture's operation "addPet" reads as a payment, and Vimma never lets an agent pay`,
      );
      Assert.equal(AgentGate.waiting.length, 0, `${mode}: nothing asked`);
      Assert.equal(await calls(), 0, `${mode}: nothing sent`);
      Assert.equal(apiRows()[0]?.outcome, "paid-write", `${mode}: the log says so`);
      await waitUntil(
        () => shownNoticeText().includes("'s write through fixture"),
        `${mode}: the user is told`,
      );
      Assert.equal(AgentGate.grants().length, 1, `${mode}: the grant is as it was`);
      c.close();
      AgentGate.revoke();
    }
    // Without a grant too, and no answer is asked for. An agent the user has not allowed makes
    // no notice and no log row (M1), so that it cannot fill the user's screen with them.
    McpHost._askForTests = "start";
    const c = await agentClient();
    const rows = apiRows().length;
    const r = await callUnasked(c, PAYS);
    Assert.equal(r.error?.code, "failed", "refused without a grant");
    Assert.equal(AgentGate.waiting.length, 0, "unasked");
    Assert.equal(apiRows().length, rows, "no log row without a grant");
    // A batch with one such item is refused whole, the item named.
    await grant(c);
    const b = await callUnasked(c, {
      service: "fixture",
      calls: [
        { operation: "addPet", body: ADD.body },
        { operation: "addPet", body: PAYS.body },
      ],
    });
    Assert.stringContains(b.error?.message ?? "", "calls[1]: fixture's operation");
    Assert.stringContains(b.error?.message ?? "", "the whole batch was not sent");
    Assert.equal(await calls(), 0, "no item sent");
  });
});

addTidyTask(async function the_end_of_the_grant_stops_a_batch_it_let_run() {
  // A batch that ran under the grant, not on the user's answer, sends nothing more once the
  // user ends the grants (ctrl+b shift+a), as a withdrawal stops it.
  McpHost._askForTests = "start";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", {
      service: "fixture",
      calls: ["Rex", "Tom", "Kit"].map((name) => ({ operation: "addPet", body: { name } })),
    });
    await waitUntil(async () => (await calls()) >= 1, "the first item was sent");
    AgentGate.revoke();
    const r = await c.response(id);
    Assert.equal(await calls(), 1, "nothing more was sent after the grant ended");
    Assert.stringContains(JSON.stringify(r), "the grant ended");
    // A batch that waited without a grant and ran when `a` on another question made one is
    // under that grant too, and stops when it ends.
    const d = await agentClient();
    const batch = d.request("agent-api-call", {
      service: "fixture",
      calls: ["Ann", "Bob", "Cid"].map((name) => ({ operation: "addPet", body: { name } })),
    });
    await waitUntil(() => AgentGate.waiting.length === 1, "the batch waits");
    const find = d.request("agent-api-find", {});
    await waitUntil(() => AgentGate.waiting.length === 2, "the find waits");
    const fq = AgentGate.waiting.find((q: { tool: string }) => q.tool !== "vimma_api_call");
    if (!fq) throw new Error("no find question");
    AgentGate.answer(fq.id, { kind: "grant", minutes: null });
    await d.response(find);
    await waitUntil(async () => (await calls()) >= 2, "the batch's first item was sent");
    AgentGate.revoke();
    await d.response(batch);
    Assert.equal(await calls(), 2, "the released batch stopped when the grant ended");
  });
});

addTidyTask(async function a_batch_runs_under_a_grant_when_no_item_would_ask() {
  McpHost._askForTests = "start";
  await withApis(SERVICE_ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await callUnasked(c, {
      service: "fixture",
      calls: [
        { operation: "addPet", body: { name: "Rex" } },
        { operation: "addPet", body: { name: "Tom" } },
      ],
    });
    Assert.equal(r.error, undefined, `the batch ran: ${JSON.stringify(r.error)}`);
    Assert.equal(AgentGate.waiting.length, 0, "unasked");
    Assert.equal(await calls(), 2);
    // One item that would ask makes the batch ask once.
    const id = c.request("agent-api-call", {
      service: "fixture",
      calls: [{ operation: "addPet", body: { name: "Kit" } }, { operation: "deletePets" }],
    });
    const q = await question();
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.code, "denied");
    Assert.equal(await calls(), 2, "nothing more sent");
  });
});

addTidyTask(async function a_token_services_write_runs_only_with_write_true_and_its_cover() {
  McpHost._askForTests = "start";
  const token = (more: string) =>
    `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n${more}`;
  await withApis(token(""), async () => {
    const s = ApiHost.service("fixture") as { origin: string };
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    const c = await agentClient();
    const start = await grant(c);
    Assert.deepEqual(start.start?.tokens, ["fixture"], "the start question named the service");
    // Without `write = true` in its file the write asks.
    const id = c.request("agent-api-call", ADD);
    const q = await question();
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.code, "denied");
    Assert.equal(await calls(), 0);
  });
  await withApis(token("write = true\n"), async () => {
    const s = ApiHost.service("fixture") as { origin: string };
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    const c = await agentClient();
    const start = await grant(c);
    // The start question names it as one the agent may change things through.
    Assert.deepEqual(start.start?.writes, ["fixture"], "named as writing");
    const r = await callUnasked(c, ADD);
    Assert.equal(r.result?.status, 200, `runs under the grant: ${JSON.stringify(r.error)}`);
    Assert.equal(AgentGate.waiting.length, 0, "unasked");
    Assert.equal(await calls(), 1);
  });
  // A token stored after the start question: `a` on its first read, whose question says read,
  // covers the reads alone, and a write still asks.
  await withApis(token("write = true\n"), async () => {
    const c = await agentClient();
    await grant(c);
    const s = ApiHost.service("fixture") as { origin: string };
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    const read = c.request("agent-api-call", { service: "fixture", operation: "listPets" });
    const q = await question();
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(read)).error, undefined, "the read ran");
    const id = c.request("agent-api-call", ADD);
    const w = await question();
    AgentGate.answer(w.id, { kind: "deny" });
    Assert.equal((await c.response(id)).error?.code, "denied", "the write asked");
    Assert.equal(await calls(), 1, "only the read was sent");
  });
});

// A token service's writes run under a grant only by the user's `write = true`: `:api set <name>
// write on` writes that line also where the file has none and writes are on by default, and its
// notice says what then becomes of a write.
addTidyTask(async function write_on_writes_the_line_a_token_service_needs() {
  McpHost._askForTests = "start";
  const entry = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n`;
  await withApis(entry, async (folder) => {
    Assert.equal(ApiHost.service("fixture")?.write, true, "writes are on by default");
    Assert.equal(ApiHost.service("fixture")?.writeOn, undefined, "with no line");
    await runCommandLine("api set fixture write on");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          "fixture: write on; its writes run under an agent's grant, and one that deletes, " +
            "sends or the like asks",
        ),
      "the notice says what becomes of a write",
    );
    const text = await IOUtils.readUTF8(PathUtils.join(folder, "fixture.toml"));
    Assert.ok(text.endsWith("write = true\n"), "the line is written");
    Assert.equal(ApiHost.service("fixture")?.writeOn, true, "in force");
  });
});
