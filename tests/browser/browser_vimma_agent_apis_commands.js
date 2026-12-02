/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 10 (the commands of decision 38), behaviours 43 to 46.
// No step needs a file edit: `:api confirm` shows a proposed service's base and asks, then
// removes its `proposed` line; `:api set <name> write on|off` rewrites the `write` line, and waits
// for the confirmation; `:api token` on a service without `auth` sets `auth = "token"` when a
// token is entered; a service tried after `:api add` holds a token in memory until the try ends;
// and `:api add`'s question says how the description signs in, which a kept file then holds.
// Every one of these is the user's: no agent command reaches them.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder, proposalQuestion, writeApis -- from head_vimma_apis.js */

const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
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
const { AGENT_COMMANDS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const BASE = DIR.replace(/\/$/, "");
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const PROPOSAL = { name: "pets", spec: SPEC, base: BASE, purpose: "list the pets" };
const TOKEN = "vimma_Test0Token1_for/commands=";
const NOTICE_ID = "vimma-notice";
/** A kept file as an agent's proposal writes it, with a comment the edits must keep. */
const PROPOSED = `# from an agent\nspec = "${SPEC}"\nbase = "${BASE}"\nwrite = false\nproposed = true\n`;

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
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
/** The question line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};
const fieldBox = () =>
  /** @type {HTMLElement | null} */ (document.getElementById("vimma-api-token"));
const dateLine = () =>
  /** @type {HTMLElement | null} */ (document.getElementById("vimma-api-token-date-row"));

/**
 * A throwaway config folder with `files` (name → text) in apis/, in force for `task` with the
 * feature on; every try, token and cached index ends before and after, as at a restart.
 * @param {Record<string, string>} files
 * @param {(paths: { folder: string }) => Promise<void>} task
 */
async function withApis(files, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-commands");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, "");
  const folder = apisFolder(dir);
  for (const [name, text] of Object.entries(files)) {
    await IOUtils.writeUTF8(PathUtils.join(folder, name), text);
  }
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(): a timer's poll is not waited for.
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
      // `:api add`'s question takes no key within this delay.
      ["security.dialog_enable_delay", 0],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SPEC}?reset`, { cache: "no-store" });
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task({ folder });
  } finally {
    AgentGate.revoke();
    for (const name of ["pets", "example"]) await ApiHost.forgetToken(name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** An agent connection after its hello, with MCP on. @param {string} [name] */
async function agentClient(name = "commands-agent") {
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

/** The text of `pets.toml` in `folder`. @param {string} folder */
const petsFile = (folder) => IOUtils.readUTF8(PathUtils.join(folder, "pets.toml"));

/**
 * Types `token` in the open field, skips its date, and waits for the notice that says what
 * happened.
 * @param {string} token @param {string} said
 */
async function typeToken(token, said) {
  await until(() => fieldBox() && !fieldBox()?.hidden, "the token field opens");
  EventUtils.sendString(token);
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => dateLine() && !dateLine()?.hidden, "the date line opens");
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => noticeText().includes(said), said);
}

/**
 * `:api add` of the fixture's description, answered `key`, with its question's text.
 * @param {string} key @param {string} [name]
 */
async function apiAdd(key, name = "pets") {
  await runCommand(`api add ${SPEC} ${name}`);
  await until(() => promptText().includes(`add API "${name}"`), "it asks");
  const text = promptText();
  EventUtils.synthesizeKey(key, {});
  await until(() => !promptText(), "answered");
  return text;
}

// Behaviour 43, decision 38: `:api confirm` shows base and spec whole and asks; `y` removes the
// `proposed` line alone, `n` keeps it, and the command is refused for a service without the
// marker, a try and a broken file.
add_task(async function api_confirm_shows_base_and_removes_the_marker_on_y() {
  const files = {
    "pets.toml": PROPOSED,
    "mine.toml": `spec = "${SPEC}"\nbase = "${BASE}"\n`,
    "broken.toml": `spec = "${SPEC}"\nbase = "http://example.com"\n`,
  };
  await withApis(files, async ({ folder }) => {
    Assert.ok(ApiHost.service("pets")?.proposed, "proposed before");
    await runCommand("api confirm pets");
    await until(() => promptText().includes("confirm API pets?"), "it asks");
    const asked = promptText();
    Assert.stringContains(asked, `requests go to ${BASE}`, "base whole");
    Assert.stringContains(asked, `description ${SPEC}`, "spec whole");
    Assert.stringContains(asked, "y removes proposed = true from apis/pets.toml");
    EventUtils.synthesizeKey("n", {});
    await until(() => noticeText().includes("not confirmed"), "n keeps it");
    Assert.equal(await petsFile(folder), PROPOSED, "n writes nothing");

    await runCommand("api confirm pets");
    await until(() => promptText().includes("confirm API pets?"), "it asks again");
    EventUtils.synthesizeKey("y", {});
    await until(() => noticeText().includes("pets: confirmed"), "y confirms");
    Assert.equal(
      await petsFile(folder),
      PROPOSED.replace("proposed = true\n", ""),
      "only the proposed line went",
    );
    Assert.equal(ApiHost.service("pets")?.proposed, false, "in force without the marker");
    Assert.ok(
      (await ApiHost.list()).some((r) => r.name === "pets" && r.state === "kept"),
      ":api lists it as kept",
    );

    // Nothing to confirm, a try, a broken file and an unknown name: refused, nothing asked.
    for (const [name, said] of [
      ["pets", "pets: not proposed by an agent; there is nothing to confirm"],
      ["mine", "mine: not proposed by an agent"],
      ["broken", "broken: apis/broken.toml has an error"],
      ["nope", "no service nope in apis/"],
    ]) {
      await runCommand(`api confirm ${name}`);
      await until(() => noticeText().includes(said), said);
      Assert.equal(promptText(), "", `${name}: nothing asked`);
    }
    await fetch(`${SPEC}?servers=${encodeURIComponent(BASE)}`, { cache: "no-store" });
    await apiAdd("t", "tried");
    await runCommand("api confirm tried");
    await until(() => noticeText().includes("keep it with :api keep tried"), "a try is refused");

    // A file whose service changed while the question waited is not written over.
    await IOUtils.writeUTF8(PathUtils.join(folder, "pets.toml"), PROPOSED);
    await ConfigHost.reload();
    await runCommand("api confirm pets");
    await until(() => promptText().includes("confirm API pets?"), "it asks");
    const edited = PROPOSED.replace("write = false", "write = true");
    await IOUtils.writeUTF8(PathUtils.join(folder, "pets.toml"), edited);
    EventUtils.synthesizeKey("y", {});
    await until(() => noticeText().includes("changed since it was read"), "refused");
    Assert.equal(await petsFile(folder), edited, "the user's edit is kept, unchanged");
  });
});

// Behaviour 44, decision 38: `:api set <name> write on|off` rewrites the `write` line, or adds
// it, and nothing else; `write on` waits for `:api confirm`, and a try reads only.
add_task(async function api_set_write_rewrites_one_line_and_is_refused_before_confirm() {
  const mine = `spec = "${SPEC}"   # mine\nbase = "${BASE}"\n`;
  await withApis({ "pets.toml": PROPOSED, "mine.toml": mine }, async ({ folder }) => {
    await runCommand("api set pets write on");
    await until(() => noticeText().includes(":api confirm pets"), "refused before confirm");
    Assert.equal(await petsFile(folder), PROPOSED, "nothing written");
    Assert.equal(ApiHost.service("pets")?.write, false);

    await runCommand("api set mine write off");
    await until(() => noticeText().includes("mine: write off"), "write off");
    const mineFile = () => IOUtils.readUTF8(PathUtils.join(folder, "mine.toml"));
    Assert.equal(await mineFile(), `${mine}write = false\n`, "the line is added at the end");
    Assert.equal(ApiHost.service("mine")?.write, false, "in force");
    await runCommand("api set mine write on");
    await until(() => noticeText().includes("mine: write on; each write still asks"), "on");
    Assert.equal(await mineFile(), `${mine}write = true\n`, "the line is rewritten in place");
    Assert.equal(ApiHost.service("mine")?.write, true);
    await runCommand("api set mine write on");
    await until(() => noticeText().includes("write is on already"), "nothing to change");
    Assert.equal(await mineFile(), `${mine}write = true\n`);

    // Another key is an edit of the file.
    await runCommand("api set mine spec https://example.org/x.json");
    await until(() => noticeText().includes("change other keys in apis/mine.toml"), "other keys");

    await fetch(`${SPEC}?servers=${encodeURIComponent(BASE)}`, { cache: "no-store" });
    await apiAdd("t", "tried");
    await runCommand("api set tried write on");
    await until(() => noticeText().includes("keep it with :api keep tried"), "a try reads only");
  });
});

// Behaviour 45, decision 38: `:api token` on a kept service with `auth = "none"` opens the field,
// which says that storing also sets auth; the line is written, and the token stored, only when a
// token is entered.
add_task(async function api_token_on_an_auth_none_service_sets_auth_when_a_token_is_entered() {
  const mine = `spec = "${SPEC}"\nbase = "${BASE}"\nwrite = false\n`;
  await withApis({ "mine.toml": mine }, async ({ folder }) => {
    const file = () => IOUtils.readUTF8(PathUtils.join(folder, "mine.toml"));
    await runCommand("api token mine");
    await until(() => fieldBox() && !fieldBox()?.hidden, "the field opens");
    Assert.stringContains(
      fieldBox()?.textContent ?? "",
      'storing a token also sets auth = "token" in apis/mine.toml',
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => fieldBox()?.hidden, "Esc closes it");
    Assert.equal(await file(), mine, "Esc writes nothing");
    Assert.equal(ApiHost.service("mine")?.auth, "none");

    await runCommand("api token mine");
    await typeToken(TOKEN, "token stored");
    Assert.stringContains(noticeText(), 'auth = "token" is set in apis/mine.toml');
    Assert.ok(!noticeText().includes(TOKEN), "the notice never holds the token");
    Assert.equal(await file(), `${mine}auth = "token"\n`, "one line added, the rest kept");
    Assert.equal(ApiHost.service("mine")?.auth, "token");
    Assert.ok(await ApiHost.hasToken("mine"), "stored for the base's origin");
    Assert.ok(!(await file()).includes(TOKEN), "never in the file");

    // A token service's first read asks, and the service gets the token.
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", {
      service: "mine",
      operation: "listPets",
      args: { case: "headers" },
    });
    AgentGate.answer((await question()).id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200);
    Assert.stringContains(JSON.stringify(r.result), "Bearer [token]", "sent, and scrubbed");
    await ApiHost.forgetToken("mine");
    c.close();
  });
});

// Behaviours 16 and 45 (review of this delivery): `a` on a proposed entry's read, given before
// it had a token, does not cover the first read with the token the user enters afterwards.
add_task(async function a_cover_given_before_the_token_step_does_not_cover_the_token() {
  await withApis({ "pets.toml": PROPOSED }, async () => {
    const c = await agentClient("reader");
    await grant(c);
    const args = { service: "pets", operation: "listPets", args: { case: "headers" } };
    const first = c.request("agent-api-call", args);
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(first)).result?.status, 200);
    const covered = await c.call("agent-api-call", args);
    Assert.equal(covered.result?.status, 200, "covered: no question");
    await runCommand("api token pets");
    await typeToken(TOKEN, "token stored");
    Assert.equal(ApiHost.service("pets")?.auth, "token");
    const id = c.request("agent-api-call", args);
    const q = await question();
    Assert.equal(q.tool, "vimma_api_call", "the first read with the token asks");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.stringContains(JSON.stringify((await c.response(id)).result), "Bearer [token]");
    await ApiHost.forgetToken("pets");
    c.close();
  });
});

// Behaviour 45, decision 38: a service tried after `:api add` takes a token in the field, held in
// memory only and sent to its base while the try runs; it ends with the try, and `:api keep`
// stores it as any token is stored.
add_task(async function a_service_tried_after_api_add_holds_a_token_in_memory_until_the_try_ends() {
  await withApis({}, async ({ folder }) => {
    await fetch(`${SPEC}?servers=${encodeURIComponent(BASE)}`, { cache: "no-store" });
    await apiAdd("t");
    await runCommand("api token pets");
    await until(() => fieldBox() && !fieldBox()?.hidden, "the field opens for the try");
    const info = fieldBox()?.textContent ?? "";
    Assert.stringContains(info, "tried, no file");
    Assert.stringContains(info, "held in memory until the try ends; :api keep pets stores it");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => fieldBox()?.hidden, "closed");
    await runCommand("api token pets");
    await typeToken(TOKEN, "token held until the try ends");
    Assert.ok(!noticeText().includes(TOKEN));
    const logins = await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" });
    Assert.equal(logins.length, 0, "nothing stored");
    Assert.deepEqual(
      (await IOUtils.getChildren(folder)).filter((p) => p.endsWith(".toml")),
      [],
      "nothing written",
    );
    const row = (await ApiHost.list()).find((x) => x.name === "pets");
    Assert.equal(row?.token, true, ":api says it holds a token");
    Assert.ok(!JSON.stringify(row).includes(TOKEN));

    const c = await agentClient();
    await grant(c);
    const found = (await c.call("agent-api-find", {})).result;
    const listedPets =
      found && "services" in found ? found.services.find((s) => s.name === "pets") : undefined;
    Assert.equal(listedPets?.token, true, "the agent sees that a token is set, never the token");
    const id = c.request("agent-api-call", {
      service: "pets",
      operation: "listPets",
      args: { case: "headers" },
    });
    const q = await question();
    // Under a grant a read runs unasked; a token service's first read asks all the same.
    Assert.equal(q.tool, "vimma_api_call", "a token service's first read asks under a grant");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200);
    Assert.stringContains(JSON.stringify(r.result), "Bearer [token]", "sent from memory, scrubbed");
    Assert.ok(!JSON.stringify(r.result).includes(TOKEN));

    // The try ends: its token goes with it.
    await runCommand("api drop pets");
    await until(() => noticeText().includes("try ended"), "dropped");
    const after = (await ApiHost.list()).find((x) => x.name === "pets");
    Assert.equal(after?.token, false, "the token ended with the try");
    await runCommand("api keep pets");
    await until(() => noticeText().includes("pets: kept"), "kept after the try ended");
    Assert.stringContains(noticeText(), "run :api token pets", "no token came with it");
    Assert.ok(!(await ApiHost.hasToken("pets")));
    await runCommand("api remove pets");
    await until(() => promptText().includes("remove API pets"), "asks");
    EventUtils.synthesizeKey("y", {});
    await until(() => !ApiHost.service("pets"), "removed");

    // A token forgotten before `:api keep` is not stored by it.
    await apiAdd("t");
    await runCommand("api token pets");
    await typeToken(TOKEN, "token held");
    await runCommand("api token pets --forget");
    await until(() => noticeText().includes("token removed"), "forgotten");
    Assert.equal((await ApiHost.list()).find((x) => x.name === "pets")?.token, false);
    await runCommand("api drop pets");
    await until(() => noticeText().includes("try ended"), "dropped");
    ApiHost.forgetTriesForTests();

    // A try still running when `:api keep` comes stores the token it holds.
    await apiAdd("t");
    await runCommand("api token pets");
    await typeToken(TOKEN, "token held");
    await runCommand("api keep pets");
    await until(() => noticeText().includes("pets: kept"), "kept");
    Assert.stringContains(noticeText(), "its token is stored");
    Assert.ok(!noticeText().includes(TOKEN));
    Assert.ok(await ApiHost.hasToken("pets"), "stored for the base's origin");
    const kept = await petsFile(folder);
    Assert.stringContains(kept, 'auth = "token"', "the kept file sends it");
    Assert.ok(!kept.includes("proposed"), "a service the user added is not proposed");
    Assert.ok(!kept.includes(TOKEN), "never in the file");
    c.close();
  });
  // A restart forgets a try, and its token with it (forgetTriesForTests in withApis).
  Assert.equal(ApiHost.serviceFor("pets", null), null);
});

// Behaviours 31 and 45, decision 35: a service tried from an agent's proposal still refuses the
// field, naming `:api keep` and then `:api token`.
add_task(async function a_service_tried_from_a_proposal_still_refuses_the_token_field() {
  await withApis({}, async () => {
    const c = await agentClient();
    const id = c.request("agent-api-propose", PROPOSAL);
    const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    AgentGate.answer(asked.id, { kind: "once", choice: "try" });
    Assert.equal((await c.response(id)).result?.tried, "pets");
    await runCommand("api token pets");
    await until(() => noticeText().includes("api pets:"), "refused");
    Assert.stringContains(noticeText(), "an agent proposed it");
    Assert.stringContains(noticeText(), "keep it with :api keep pets, then run :api token pets");
    Assert.ok(!noticeText().includes("apis/pets.toml"), "no file is named");
    Assert.ok(fieldBox()?.hidden ?? true, "no field");
    Assert.ok("error" in ApiHost.tryTokenTarget("pets"), "the host refuses it too");
    c.close();
  });
});

// Behaviour 46: `:api add` says how the description signs in, and `k` keeps it in the file; a
// scheme Vimma cannot send is said, and kept as no token. An agent's proposal never carries one,
// whatever its description says.
add_task(async function api_add_shows_how_the_description_signs_in_and_keeps_it() {
  await withApis({}, async ({ folder }) => {
    await fetch(`${SPEC}?servers=${encodeURIComponent(BASE)}`, { cache: "no-store" });
    await fetch(`${SPEC}?security=header`, { cache: "no-store" });
    const asked = await apiAdd("k");
    Assert.stringContains(asked, "reads only, token in header X-Api-Key?");
    await until(() => noticeText().includes("pets: kept"), "kept");
    Assert.stringContains(noticeText(), "run :api token pets");
    const kept = await petsFile(folder);
    Assert.stringContains(kept, 'auth = "token"\ntoken_header = "X-Api-Key"\n');
    Assert.equal(ApiHost.service("pets")?.tokenHeader, "X-Api-Key");

    for (const [kind, said] of [
      ["bearer", "reads only, token in Authorization: Bearer?"],
      ["query", "reads only, token in query parameter api_key?"],
      ["basic", "reads only, user name and password?"],
      ["cookie", "reads only, no token?"],
    ]) {
      await fetch(`${SPEC}?security=${kind}`, { cache: "no-store" });
      const text = await apiAdd("n", `s-${kind}`);
      Assert.stringContains(text, said, kind);
    }
    // Behaviour 53: a query parameter and basic authentication are kept as the question said.
    for (const [kind, line] of [
      ["query", 'auth = "token"\ntoken_query = "api_key"\n'],
      ["basic", 'auth = "basic"\n'],
    ]) {
      await fetch(`${SPEC}?security=${kind}`, { cache: "no-store" });
      await apiAdd("k", `k-${kind}`);
      await until(() => noticeText().includes(`k-${kind}: kept`), `${kind} kept`);
      const file = await IOUtils.readUTF8(PathUtils.join(folder, `k-${kind}.toml`));
      Assert.stringContains(file, line, kind);
    }
    Assert.equal(ApiHost.service("k-query")?.tokenQuery, "api_key");
    Assert.equal(ApiHost.service("k-basic")?.auth, "basic");
    await fetch(`${SPEC}?security=bearer`, { cache: "no-store" });
    await apiAdd("t", "bearer");
    Assert.equal(ApiHost.serviceFor("bearer", null)?.auth, "token", "a try signs in the same");
    Assert.equal(ApiHost.serviceFor("bearer", null)?.tokenHeader, null);

    // An agent's proposal of the same description is read-only and without a token.
    const c = await agentClient();
    const id = c.request("agent-api-propose", { ...PROPOSAL, name: "proposed" });
    const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    await c.response(id);
    const file = await IOUtils.readUTF8(PathUtils.join(folder, "proposed.toml"));
    Assert.ok(!file.includes("auth"), "no auth line");
    Assert.equal(ApiHost.service("proposed")?.auth, "none");
    c.close();
  });
});

// Decisions 22 and 38: every one of these commands is the user's. No agent command confirms,
// sets, keeps or adds a service, and agent keys never reach the command line.
add_task(async function no_agent_command_runs_confirm_set_or_keep() {
  Assert.ok(
    AGENT_COMMANDS.every(
      (/** @type {string} */ c) => !/confirm|keep|api-set|api-add|token/i.test(c),
    ),
    "no agent command confirms, sets, keeps or adds",
  );
  await withApis({ "pets.toml": PROPOSED }, async ({ folder }) => {
    const c = await agentClient();
    const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
    const tab = gBrowser.addTab(SPEC, {
      userContextId: agent.userContextId,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SPEC);
    for (const keys of [
      ":api confirm pets<CR>",
      ":api set pets write on<CR>",
      ":api set pets off<CR>",
      ":api set pets base https://example.org<CR>",
      ":api keep pets<CR>",
      ":",
    ]) {
      const r = await c.call("agent-keys", { tab: String(tab.linkedBrowser.browserId), keys });
      Assert.equal(r.error?.code, "invalid-args", `${keys}: refused`);
    }
    // Commands the socket does not know are refused too.
    for (const cmd of ["agent-api-confirm", "agent-api-set", "agent-api-keep", "agent-api-add"]) {
      const r = await c.call(cmd, { name: "pets" });
      Assert.ok(r.error, `${cmd}: refused`);
    }
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(promptText(), "", "no question of the user's opened");
    Assert.equal(await petsFile(folder), PROPOSED, "the file is as it was");
    BrowserTestUtils.removeTab(tab);
    c.close();
  });
});
