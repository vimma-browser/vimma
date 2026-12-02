/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 9 (one file per service), behaviours 27 to 29 and 68
// to 71, decisions 27 and 59 to 62. Each `apis/<name>.toml` beside config.toml is a service; a
// file with an error puts only its own out of force and shows its line; apis.toml is not read; a
// kept proposal creates its own file (mode 0600, in a folder made 0700) and never replaces one.
// `:api` and `:api list` list every file, a broken one with its error; `d` there and
// `:api remove <name>` ask once, then move the file (and its own description) aside to
// `.removed`, forget the service's token and end its state; `:api restore <name>` brings it
// back; a file Vimma did not write is said once when it first appears.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder, proposalQuestion, readApisFolder, writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ApiKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiKeys.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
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

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const BASE = DIR.replace(/\/$/, "");
const PROPOSED = { spec: SPEC, base: BASE, purpose: "list the pets" };
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const NOTICE_ID = "vimma-notice";
const TOKEN = "vimma-folder-test-token-7f3a";

/** @param {string} name @param {string} [more] */
const service = (name, more = "") =>
  `[api.${name}]\nspec = "${SERVICE}?description"\nbase = "${BASE}"\n${more}`;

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
const statusText = () => document.getElementById("vimma-statusbar")?.textContent ?? "";
/** @param {string} path */
const exists = (path) => IOUtils.exists(path);
/** @param {string} path */
const modeOf = async (path) => ((await IOUtils.stat(path)).permissions & 0o777).toString(8);

/**
 * A throwaway config folder with the services of `apis` (as `[api.<name>]` tables, written one
 * file each), in force for `task` with the feature on; the cache, the memory and the tokens are
 * emptied before and after.
 * @param {string | null} apis
 * @param {(paths: { dir: string, folder: string }) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-folder");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  if (apis !== null) await writeApis(dir, apis);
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
    await task({ dir, folder: apisFolder(dir) });
  } finally {
    for (const name of ["one", "two", "gh"]) await ApiKeys.delete(name);
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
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

/** The list's dialog. */
const listDialog = () =>
  /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-api-list"));
/** The list's rows' text, one string a row. */
const listRows = () =>
  [...(listDialog()?.querySelectorAll(".vimma-picker-row") ?? [])].map((r) => r.textContent ?? "");
/** The question line's text. */
const promptText = () => document.getElementById("vimma-rename")?.textContent ?? "";

/** Opens `:api list` and waits for its rows. @param {number} rows */
async function openList(rows) {
  await runCommand("api list");
  await until(() => listDialog()?.open && listRows().length === rows, "the list opens");
}

/** An agent connection after its hello, with MCP on. */
async function agentClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "folder-agent" } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * Every new-file notice (decision 61) ConfigHost takes from ApiHost while `task` runs, with what
 * is left after it.
 * @param {() => Promise<void>} task
 */
async function newFileNotices(task) {
  /** @type {string[]} */
  const said = [];
  const real = ApiHost.takeNewFilesNotice;
  ApiHost.takeNewFilesNotice = () => {
    const text = real.call(ApiHost);
    if (text) said.push(text);
    return text;
  };
  try {
    await task();
    ApiHost.takeNewFilesNotice();
  } finally {
    ApiHost.takeNewFilesNotice = real;
  }
  return said;
}

// Behaviour 27: each `.toml` file of apis/ is a service named after it; a description beside
// it is not a service.
add_task(async function each_file_in_apis_is_a_service() {
  await withApis(`${service("one")}${service("two", "write = false\n")}`, async ({ folder }) => {
    await IOUtils.writeUTF8(PathUtils.join(folder, "one.json"), "{}");
    await ConfigHost.reload();
    Assert.deepEqual(
      ApiHost.services.map((s) => [s.name, s.file, s.write]),
      [
        ["one", "apis/one.toml", true],
        ["two", "apis/two.toml", false],
      ],
    );
    Assert.deepEqual(ApiHost.errors, []);
  });
});

// Behaviour 29: a file with an error puts its own service out of force, and no other; the status
// bar shows its error with the file and line; several broken files are one segment.
add_task(async function an_error_in_one_file_leaves_the_other_services_in_force() {
  await withApis(
    `${service("one")}[api.two]\nspec = "x.json"\nbase = "http://example.com"\n`,
    async ({ folder }) => {
      Assert.deepEqual(
        ApiHost.services.map((s) => s.name),
        ["one"],
        "only the good file's service is in force",
      );
      Assert.deepEqual(
        ApiHost.statusErrors.map((e) => [e.file, e.line]),
        [["apis/two.toml", 2]],
      );
      await until(
        () => statusText().includes("apis/two.toml:2"),
        "the status bar names the file and line",
      );
      await IOUtils.writeUTF8(PathUtils.join(folder, "three.toml"), "nope =\n");
      await ConfigHost.reload();
      Assert.deepEqual(
        ApiHost.services.map((s) => s.name),
        ["one"],
      );
      Assert.deepEqual(
        ApiHost.statusErrors.map((e) => `${e.file}: ${e.message}`),
        ["apis: 2 files with errors · :api"],
      );
      await until(
        () => statusText().includes("apis: 2 files with errors · :api"),
        "one segment for several files",
      );
      // Fixed, the service is in force again.
      await IOUtils.writeUTF8(
        PathUtils.join(folder, "two.toml"),
        `spec = "${SERVICE}?description"\nbase = "${BASE}"\n`,
      );
      await IOUtils.remove(PathUtils.join(folder, "three.toml"));
      await ConfigHost.reload();
      Assert.deepEqual(
        ApiHost.services.map((s) => s.name),
        ["one", "two"],
      );
      Assert.deepEqual(ApiHost.statusErrors, []);
    },
  );
});

// Behaviour 29: removing a file removes its service and its cached index.
add_task(async function a_removed_file_removes_its_service_and_its_index() {
  // Another description for two, so that one's index is its own.
  const two = `[api.two]\nspec = "two.json"\nbase = "${BASE}"\n`;
  await withApis(`${service("one")}${two}`, async ({ folder }) => {
    Assert.ok("index" in (await ApiHost.index("one")), "one is indexed");
    Assert.equal((await IOUtils.getChildren(ApiHost.cacheDir)).length, 1, "and cached");
    await IOUtils.remove(PathUtils.join(folder, "one.toml"));
    await ConfigHost.reload();
    Assert.deepEqual(
      ApiHost.services.map((s) => s.name),
      ["two"],
    );
    await until(
      async () => (await IOUtils.getChildren(ApiHost.cacheDir)).length === 0,
      "its index is deleted",
    );
  });
});

// Decision 27: apis.toml is dropped without a migration.
add_task(async function apis_toml_is_not_read() {
  await withApis(null, async ({ dir }) => {
    await IOUtils.writeUTF8(PathUtils.join(dir, "apis.toml"), service("old"));
    await ConfigHost.reload();
    Assert.deepEqual(ApiHost.services, [], "no service from apis.toml");
    Assert.deepEqual(ApiHost.errors, [], "and no error about it");
  });
});

// Behaviour 24, decision 27: a kept proposal creates apis/<name>.toml, mode 0600, in a folder
// made 0700, and never replaces a file.
add_task(async function a_kept_proposal_creates_its_own_file_and_never_replaces_one() {
  await withApis(null, async ({ folder }) => {
    Assert.ok(!(await exists(folder)), "no folder before the first kept service");
    const c = await agentClient();
    const id = c.request("agent-api-propose", { ...PROPOSED, name: "pets" });
    const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
    const r = await c.response(id);
    Assert.deepEqual(r.result, { added: "pets", operations: 1 });
    const file = PathUtils.join(folder, "pets.toml");
    Assert.equal(
      await IOUtils.readUTF8(file),
      `spec = "${SPEC}"\nbase = "${BASE}"\npurpose = "${PROPOSED.purpose}"\nwrite = false\n` +
        "proposed = true\n",
      "exactly the five lines",
    );
    Assert.equal(await modeOf(file), "600", "the file is 0600");
    Assert.equal(await modeOf(folder), "700", "the folder Vimma made is 0700");
    Assert.equal(ApiHost.service("pets")?.proposed, true, "in force, marked proposed");
    Assert.equal(noticeText().includes("new API file"), false, "a file Vimma wrote is not said");

    // A file of that name, made while the question waited, is never replaced.
    const again = { ...PROPOSED, name: "cats" };
    const id2 = c.request("agent-api-propose", again);
    const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id2));
    const mine = `# mine\nspec = "${SERVICE}?description"\nbase = "${BASE}"\n`;
    await IOUtils.writeUTF8(PathUtils.join(folder, "cats.toml"), mine);
    AgentGate.answer(q.id, { kind: "once", choice: "keep" });
    const refused = await c.response(id2);
    Assert.stringContains(refused.error?.message ?? "", "apis/cats.toml exists now");
    Assert.equal(await IOUtils.readUTF8(PathUtils.join(folder, "cats.toml")), mine, "kept");
    c.close();
  });
});

// Decision 61: a poll whose read of apis/ lands while Vimma writes a kept service's file, the
// folder listed before the file was there, neither makes that file new nor keeps a file of that
// name that Vimma did not write from being said.
add_task(async function a_poll_during_vimmas_write_says_only_a_file_vimma_did_not_write() {
  await withApis(service("one"), async ({ folder }) => {
    ApiHost.takeNewFilesNotice(); // one.toml, said at the first read
    const c = await agentClient();
    /** @type {Promise<void>[]} */
    const polls = [];
    /**
     * A poll that read `read` lands inside the next write, before the file is there.
     * @param {Awaited<ReturnType<typeof readApisFolder>>} read
     */
    const pollDuringWrite = (read) => {
      ApiHost._duringProposalWriteForTests = () => {
        ApiHost._duringProposalWriteForTests = null;
        polls.push(ApiHost.folderRead(read));
      };
    };
    try {
      pollDuringWrite(await readApisFolder(folder));
      const said = await newFileNotices(async () => {
        const id = c.request("agent-api-propose", { ...PROPOSED, name: "pets" });
        const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
        AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
        Assert.deepEqual((await c.response(id)).result, { added: "pets", operations: 1 });
        await Promise.all(polls);
        await ConfigHost.reload();
      });
      Assert.equal(polls.length, 1, "the poll ran during the write");
      Assert.deepEqual(said, [], "the file Vimma wrote is not said");
      Assert.ok(ApiHost.service("pets"), "and is in force");
      const seen = JSON.parse(
        await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "vimma", "apis-seen.json")),
      );
      Assert.deepEqual(seen.files, ["one.toml", "pets.toml"], "the seen record has it");

      // A file of that name made while the question waited, which the poll saw: the keep is
      // refused and the file, not Vimma's, is said once.
      const id2 = c.request("agent-api-propose", { ...PROPOSED, name: "cats" });
      const q = /** @type {AskedQuestion} */ (await proposalQuestion(c, id2));
      const mine = `spec = "${SERVICE}?description"\nbase = "${BASE}"\n`;
      await IOUtils.writeUTF8(PathUtils.join(folder, "cats.toml"), mine);
      pollDuringWrite(await readApisFolder(folder));
      const saidMine = await newFileNotices(async () => {
        AgentGate.answer(q.id, { kind: "once", choice: "keep" });
        const refused = await c.response(id2);
        Assert.stringContains(refused.error?.message ?? "", "apis/cats.toml exists now");
        await Promise.all(polls);
      });
      Assert.equal(polls.length, 2, "the poll ran during the second write");
      Assert.deepEqual(saidMine, [`new API file cats.toml → ${BASE}`], "said");
      Assert.deepEqual(await newFileNotices(() => ConfigHost.reload()), [], "and only once");
    } finally {
      ApiHost._duringProposalWriteForTests = null;
      c.close();
    }
  });
});

// Decision 61: a poll that listed apis/ before one of Vimma's own writes and lands just before the
// write reads the folder again, as one in flight does, says nothing: not the file a kept proposal
// wrote, not the file `:api remove` moved aside, not the file `:api restore` brought back.
add_task(async function a_poll_in_flight_says_nothing_of_vimmas_own_writes() {
  await withApis(service("one"), async ({ folder }) => {
    ApiHost.takeNewFilesNotice(); // one.toml, said at the first read
    let polls = 0;
    /** The folder as it is now, read in by a poll that lands at the end of the next write. */
    const pollInFlight = async () => {
      const read = await readApisFolder(folder);
      ApiHost._beforeReadAgainForTests = async () => {
        ApiHost._beforeReadAgainForTests = null;
        polls++;
        await ApiHost.folderRead(read);
      };
    };
    const c = await agentClient();
    try {
      await pollInFlight();
      const kept = await newFileNotices(async () => {
        const id = c.request("agent-api-propose", { ...PROPOSED, name: "pets" });
        const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
        AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
        Assert.deepEqual((await c.response(id)).result, { added: "pets", operations: 1 });
        await ConfigHost.reload();
      });
      Assert.deepEqual(kept, [], "the file a kept proposal wrote is not said");
      Assert.ok(ApiHost.service("pets"), "and is in force");

      await pollInFlight();
      const removed = await newFileNotices(async () => {
        await runCommand("api remove one");
        await until(() => promptText().includes("remove API one?"), "it asks");
        EventUtils.synthesizeKey("y", {});
        await until(() => noticeText().includes("one: removed"), "removed");
        await ConfigHost.reload();
      });
      Assert.deepEqual(removed, [], "the file moved aside is not said");
      Assert.equal(ApiHost.service("one"), null, "and is out of force");

      await pollInFlight();
      const restored = await newFileNotices(async () => {
        await runCommand("api restore one");
        await until(() => noticeText().includes("one: restored"), "restored");
        await ConfigHost.reload();
      });
      Assert.deepEqual(restored, [], "the file brought back is not said");
      Assert.ok(ApiHost.service("one"), "and is in force");
      Assert.equal(polls, 3, "a poll landed at the end of each write");
    } finally {
      ApiHost._beforeReadAgainForTests = null;
      c.close();
    }
  });
});

// Decision 61: a file Vimma wrote that is deleted before the write reads the folder again leaves
// the seen record, so a file of that name put there later, not Vimma's, is said.
add_task(async function a_file_vimma_wrote_and_that_went_meanwhile_is_not_left_seen() {
  await withApis(null, async ({ folder }) => {
    const pets = PathUtils.join(folder, "pets.toml");
    let deleted = false;
    ApiHost._beforeReadAgainForTests = async () => {
      ApiHost._beforeReadAgainForTests = null;
      await IOUtils.remove(pets);
      deleted = true;
    };
    const c = await agentClient();
    try {
      const id = c.request("agent-api-propose", { ...PROPOSED, name: "pets" });
      const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
      AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
      Assert.deepEqual((await c.response(id)).result, { added: "pets", operations: 1 });
      Assert.ok(deleted, "the file went before the write read the folder again");
      Assert.equal(ApiHost.service("pets"), null, "nothing is in force under its name");
      const seen = JSON.parse(
        await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "vimma", "apis-seen.json")),
      );
      Assert.deepEqual(seen.files, [], "the seen record does not keep it");

      const said = await newFileNotices(async () => {
        await IOUtils.writeUTF8(pets, `spec = "${SERVICE}?description"\nbase = "${BASE}"\n`);
        await ConfigHost.reload();
      });
      Assert.deepEqual(
        said,
        [`new API file pets.toml → ${BASE}`],
        "a file put there later is said",
      );
    } finally {
      ApiHost._beforeReadAgainForTests = null;
      c.close();
    }
  });
});

// Decision 60: `:api list` lists each file by name, with its state; a proposed one says so and a
// broken one shows its error with its line, never left out.
add_task(async function api_list_shows_every_file_a_proposed_one_and_a_broken_one_with_its_error() {
  await withApis(
    `${service("one", "proposed = true\n")}[api.broken]\nspec = "x.json"\nbase = "http://a.example"\n${service("two")}`,
    async () => {
      await openList(3);
      const rows = listRows();
      Assert.stringContains(rows[0], "broken");
      Assert.stringContains(rows[0], "error");
      Assert.stringContains(rows[0], "broken.toml:2");
      // Behaviour 68: the error and its line in the error colour, as the state word is.
      const row = listDialog()?.querySelectorAll(".vimma-picker-row")[0];
      const color = (/** @type {string} */ sel) =>
        getComputedStyle(/** @type {Element} */ (row?.querySelector(sel))).color;
      const kept = listDialog()
        ?.querySelectorAll(".vimma-picker-row")[2]
        ?.querySelector(".vimma-picker-host");
      Assert.equal(color(".vimma-picker-host"), color(".vimma-picker-index"), "the error's colour");
      Assert.notEqual(
        color(".vimma-picker-host"),
        getComputedStyle(/** @type {Element} */ (kept)).color,
        "not a kept row's colour",
      );
      Assert.stringContains(rows[1], "proposed");
      Assert.stringContains(rows[1], "not indexed yet");
      Assert.stringContains(rows[2], "kept");
      Assert.stringContains(rows[2], "apis/two.toml");
      EventUtils.synthesizeKey("KEY_Escape", {});
      await until(() => !listDialog()?.open, "Esc closes it");
      // Plain `:api` is the same list.
      await runCommand("api");
      await until(() => listDialog()?.open && listRows().length === 3, ":api opens it");
      EventUtils.synthesizeKey("q", {});
      await until(() => !listDialog()?.open, "q closes it");
    },
  );
});

// Decision 59: `d` asks once, naming the file; `n` keeps it, `y` moves it aside, forgets the
// service's token, and the list shows the rest.
add_task(async function d_in_the_list_asks_and_y_removes_the_file_and_forgets_its_token() {
  await OSKeyStoreTestUtils.setup();
  try {
    await withApis(`${service("gh", 'auth = "token"\n')}${service("two")}`, async ({ folder }) => {
      await ApiKeys.set("gh", TOKEN, new URL(BASE).origin);
      Assert.ok(await ApiHost.hasToken("gh"), "a token is stored");
      await openList(2);
      EventUtils.synthesizeKey("d", {});
      await until(() => promptText().includes("remove API gh?"), "d asks");
      Assert.stringContains(promptText(), "apis/gh.toml is moved aside");
      Assert.stringContains(promptText(), "must be entered again after a restore");
      EventUtils.synthesizeKey("n", {});
      await until(() => listDialog()?.open && listRows().length === 2, "n: the list again");
      Assert.ok(await exists(PathUtils.join(folder, "gh.toml")), "n keeps the file");
      Assert.ok(await ApiHost.hasToken("gh"), "and the token");

      EventUtils.synthesizeKey("d", {});
      await until(() => promptText().includes("remove API gh?"), "d asks again");
      EventUtils.synthesizeKey("y", {});
      await until(() => listDialog()?.open && listRows().length === 1, "the list updates");
      Assert.ok(!(await exists(PathUtils.join(folder, "gh.toml"))), "the file is gone");
      Assert.ok(await exists(PathUtils.join(folder, "gh.toml.removed")), "moved aside");
      Assert.ok(!(await ApiHost.hasToken("gh")), "the token is forgotten");
      Assert.deepEqual(
        ApiHost.services.map((s) => s.name),
        ["two"],
      );
      await until(() => noticeText().includes("gh: removed"), "a notice says so");
      EventUtils.synthesizeKey("KEY_Escape", {});
    });
  } finally {
    await OSKeyStoreTestUtils.cleanup();
  }
});

// Decision 59: `:api remove` takes its own description with it, refuses an unknown name with
// the names, and `:api restore` brings both back, never over a file that is there.
add_task(async function api_remove_and_restore_move_the_file_and_its_description() {
  await withApis(
    '[api.one]\nspec = "one.json"\nbase = "https://petstore3.swagger.io/api/v3"\n',
    async ({ folder }) => {
      await IOUtils.writeUTF8(PathUtils.join(folder, "one.json"), "{}");
      await IOUtils.writeUTF8(PathUtils.join(folder, "other.json"), "{}");
      await ConfigHost.reload();
      await runCommand("api remove nope");
      await until(() => noticeText().includes("no service nope in apis/: one"), "names listed");
      await runCommand("api remove one");
      await until(() => promptText().includes("remove API one?"), "it asks");
      Assert.stringContains(promptText(), "apis/one.toml and apis/one.json are moved aside");
      EventUtils.synthesizeKey("y", {});
      await until(() => !ApiHost.service("one"), "removed");
      Assert.deepEqual(
        (await IOUtils.getChildren(folder)).map((p) => PathUtils.filename(p)).sort(),
        ["one.json.removed", "one.toml.removed", "other.json"],
        "both moved aside; another file is untouched",
      );
      Assert.deepEqual(ApiHost.removedNames, ["one"], "restore completes it");

      // Removed again after a restore, the first copies stay: a second number is taken.
      await runCommand("api restore one");
      await until(() => !!ApiHost.service("one"), "restored");
      Assert.ok(await exists(PathUtils.join(folder, "one.json")), "with its description");
      await runCommand("api restore one");
      await until(() => noticeText().includes("is there; nothing was restored"), "never over");
    },
  );
});

// Decision 61: a service file Vimma did not write is said once, when it first appears.
add_task(async function a_new_file_vimma_did_not_write_is_said_once() {
  await withApis(null, async ({ dir, folder }) => {
    await writeApis(dir, service("synced"));
    await ConfigHost.reload();
    await until(
      () => noticeText().includes(`new API file synced.toml → ${BASE}`),
      "the notice names the file and its base",
    );
    const el = document.getElementById(NOTICE_ID);
    if (el) el.textContent = "";
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "synced.toml"),
      `${service("synced").split("\n").slice(1).join("\n")}# edited\n`,
    );
    await ConfigHost.reload();
    Assert.ok(!noticeText().includes("new API file"), "not said again for the same file");
  });
});

// Decision 27: the index cache is the profile's and the service files are the user's, so the
// cache's pruning and its removal never reach a service file, even with config.toml in the
// profile's own vimma/ folder (as `npm start` and the e2e profiles have it).
add_task(async function the_index_cache_never_touches_the_service_files() {
  const dir = PathUtils.join(PathUtils.profileDir, "vimma");
  const folder = apisFolder(dir);
  await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
  const file = PathUtils.join(folder, "inprofile.toml");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await IOUtils.writeUTF8(file, `spec = "${SERVICE}?description"\nbase = "${BASE}"\n`);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, true],
    ],
  });
  try {
    await ConfigHost.reload();
    Assert.ok("index" in (await ApiHost.index("inprofile")), "indexed and cached");
    await ConfigHost.reload();
    await TestUtils.waitForTick();
    Assert.ok(await exists(file), "pruning the cache leaves the service file");
    await SpecialPowers.pushPrefEnv({ set: [[AGENT_APIS_PREF, false]] });
    await ConfigHost.reload();
    await until(async () => !(await IOUtils.exists(ApiHost.cacheDir)), "the cache goes");
    Assert.ok(await exists(file), "turning the feature off leaves the service file");
    await SpecialPowers.popPrefEnv();
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(folder, { recursive: true, ignoreAbsent: true });
    await IOUtils.remove(PathUtils.join(dir, "config.toml"), { ignoreAbsent: true });
  }
});

/** A grant for `c`, made on a find answered `a`. @param {Client} c */
async function grant(c) {
  const id = c.request("agent-api-find", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
}

// Review of Delivery 9: a service that leaves the folder by any way, here a file deleted by hand,
// takes the proposer's record with it, so a file of that name later asks as a new one.
add_task(async function a_file_deleted_by_hand_ends_its_records_and_allowances() {
  await withApis(null, async ({ folder }) => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-propose", { ...PROPOSED, name: "pets" });
    const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
    AgentGate.answer(asked.id, { kind: "once", choice: "keep" });
    Assert.equal((await c.response(id)).result?.added, "pets");
    const call = () => c.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal((await call()).result?.status, 200, "its proposer calls it under the grant");
    const file = PathUtils.join(folder, "pets.toml");
    const text = await IOUtils.readUTF8(file);
    await IOUtils.remove(file);
    await ConfigHost.reload();
    await IOUtils.writeUTF8(file, text);
    await ConfigHost.reload();
    const again = c.request("agent-api-call", { service: "pets", operation: "listPets" });
    const q = await question();
    Assert.equal(q.tool, "vimma_api_call", "the same name, back by hand, asks again");
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(again);
    c.close();
  });
});

// Review of Delivery 9: a token the login store could not forget is said, never hidden behind
// "removed".
add_task(async function a_token_that_cannot_be_forgotten_is_said() {
  await withApis(service("gh", 'auth = "token"\n'), async () => {
    const real = ApiKeys.delete;
    ApiKeys.delete = async () => {
      throw new Error("the primary password was refused");
    };
    try {
      const said = await ApiHost.remove("gh.toml");
      Assert.deepEqual(said, {
        text: "gh: removed, but its token could not be forgotten (:api token gh --forget)",
        error: true,
      });
    } finally {
      ApiKeys.delete = real;
    }
  });
});

/** The lines of the service's view in the open list, `label | text` each. */
function viewLines() {
  const view = /** @type {HTMLElement | null} */ (listDialog()?.querySelector(".vimma-api-view"));
  if (!view || view.hidden) return [];
  return [...view.querySelectorAll("li")].map((li) => {
    const [label, text] = [...li.querySelectorAll("span")].map((s) => s.textContent ?? "");
    return `${label} | ${text}`;
  });
}

// Behaviour 56, decision 49: operations a refreshed description adds under a service's `only`
// are in force at once; `:api` counts them on the service's row and its view names them, with
// those gone, until `:api confirm`, which records the present operations as seen. The record is
// the profile's, never the service's file.
add_task(async function api_shows_operations_added_since_the_user_last_confirmed() {
  const FLIP = `${DIR}file_vimma_agent_apis.sjs`;
  // The base its relative server names, so that no operation is left out for its server.
  const text = `[api.pets]\nspec = "${FLIP}?flip"\nbase = "https://example.com/api/v3"\nonly = ["pet"]\n`;
  await withApis(text, async ({ folder }) => {
    await fetch(`${FLIP}?reset`, { cache: "no-store" });
    const file = PathUtils.join(folder, "pets.toml");
    const written = await IOUtils.readUTF8(file);
    try {
      Assert.equal((await ApiHost.refresh("pets")).text, "pets: 2 operations (of 3; only)");
      await openList(1);
      Assert.ok(!listRows()[0]?.includes("since you approved"), "nothing new at first");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !listDialog()?.open, "the list closes");

      // The description adds addPet and findPetsByStatus under the tag `pet`, and drops deletePet.
      await fetch(`${FLIP}?flip=2`, { cache: "no-store" });
      Assert.equal(
        (await ApiHost.refresh("pets")).text,
        "pets: 2 new, 1 gone; 2 new operations since you approved",
      );
      const index = await ApiHost.index("pets");
      Assert.deepEqual(
        "index" in index && index.index.operations.map((o) => o.id).sort(),
        ["addPet", "findPetsByStatus", "getPetById"],
        "the new operations are in force at once",
      );
      await openList(1);
      Assert.stringContains(
        listRows()[0] ?? "",
        "3 operations (of 4; only) · 2 new operations since you approved · ",
        "the row counts them beside the operations in force",
      );
      EventUtils.synthesizeKey("KEY_Enter");
      await until(() => viewLines().length > 0, "Enter shows the service's view");
      const lines = viewLines();
      const only = lines.findIndex((l) => l.startsWith("only |"));
      Assert.deepEqual(lines.slice(only + 1, only + 3), [
        "added | 2 since you approved: addPet, findPetsByStatus (:api confirm pets)",
        "gone | 1 since you approved: deletePet",
      ]);

      const record = PathUtils.join(PathUtils.profileDir, "vimma", "api-operations-seen.json");
      Assert.equal(((await IOUtils.stat(record)).permissions & 0o777).toString(8), "600");
      // Ids and a digest of spec and only, and nothing else: no address.
      const kept = await IOUtils.readJSON(record);
      Assert.deepEqual(Object.keys(kept.services), ["pets"]);
      Assert.deepEqual(Object.keys(kept.services.pets).sort(), ["known", "scope", "seen"]);
      Assert.stringMatches(kept.services.pets.scope, /^[0-9a-f]{64}$/, "the scope is a digest");
      Assert.deepEqual(kept.services.pets.seen, ["getPetById", "deletePet"]);
      Assert.equal(await IOUtils.readUTF8(file), written, "the service's file is not touched");

      // c in the view records them as seen: nothing is asked, the view stays and is read again.
      EventUtils.synthesizeKey("c");
      await until(
        () =>
          noticeText() ===
          "pets: confirmed 2 new (addPet, findPetsByStatus) and 1 gone; 3 operations in force",
        "c confirms what the view showed",
      );
      const prompt = document.getElementById("vimma-rename");
      Assert.ok(!prompt || prompt.hidden, "nothing is asked");
      await until(
        () => viewLines().length > 0 && !viewLines().some((l) => /^(added|gone) \|/.test(l)),
        "the view no longer lists them",
      );
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => listRows().length === 1, "back to the list");
      Assert.ok(!listRows()[0]?.includes("since you approved"), "nor the row");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !listDialog()?.open, "the list closes");
      Assert.equal(await IOUtils.readUTF8(file), written, "confirming does not touch the file");

      await runCommand("api confirm pets");
      await until(
        () => noticeText() === "pets: not proposed by an agent; there is nothing to confirm",
        "once seen, there is nothing to confirm",
      );

      // A scope the user changes is approved as written: the operations it adds are not counted.
      await IOUtils.writeUTF8(file, written.replace('only = ["pet"]', 'only = ["pet", "store"]'));
      await ConfigHost.reload();
      Assert.equal((await ApiHost.refresh("pets")).text, "pets: unchanged");
      await openList(1);
      Assert.ok(!listRows()[0]?.includes("since you approved"), "a widened scope is not new");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !listDialog()?.open, "the list closes");

      // deletePet comes back, unseen since the widened scope was approved.
      await fetch(`${FLIP}?flip=1`, { cache: "no-store" });
      Assert.equal(
        (await ApiHost.refresh("pets")).text,
        "pets: 1 new, 2 gone; 1 new operation since you approved",
      );

      // A rename moves the record with the file, also when a poll that listed the folder before
      // the move lands during it or at its end.
      const listed = await readApisFolder(folder);
      /** @type {Promise<void>[]} */
      const polls = [];
      ApiHost._duringRenameForTests = () => {
        ApiHost._duringRenameForTests = null;
        polls.push(ApiHost.folderRead(listed));
      };
      ApiHost._beforeReadAgainForTests = async () => {
        ApiHost._beforeReadAgainForTests = null;
        const landed = ApiHost.folderRead(listed);
        polls.push(landed);
        await landed;
      };
      try {
        Assert.equal((await ApiHost.rename("pets", "cats")).text, "pets → cats: renamed");
        await Promise.all(polls);
      } finally {
        ApiHost._duringRenameForTests = null;
        ApiHost._beforeReadAgainForTests = null;
      }
      Assert.equal(polls.length, 2, "both polls ran");
      await ConfigHost.reload();
      const moved = await IOUtils.readUTF8(record);
      Assert.ok(
        moved.includes('"cats"') && !moved.includes('"pets"'),
        `the record moved: ${moved}`,
      );
      await openList(1);
      Assert.stringContains(listRows()[0] ?? "", "1 new operation since you approved");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !listDialog()?.open, "the list closes");

      // A service whose file is removed leaves no record behind.
      await ApiHost.remove("cats.toml");
      await ConfigHost.reload();
      Assert.ok(!(await IOUtils.readUTF8(record)).includes('"cats"'), "the record goes with it");
    } finally {
      await fetch(`${FLIP}?reset`, { cache: "no-store" });
    }
  });
});
