/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, "Additions to managing services (Delivery 10)", behaviour 75.
// `:api rename <old> <new>` moves a kept service's file, its stored token (without decrypting it)
// and its record of the files seen in one step, never over a file or a token of the new name;
// the cached index, keyed by the description's address, serves the new name without a download.
// The old name's allowances end and a question that waits for it is denied as changed. A try, a
// taken name, a bad name and an unknown name are refused with nothing moved, and a token that
// cannot be moved moves the file back.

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
const { ApiKeys, TOKEN_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiKeys.sys.mjs",
);
const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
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
const ORIGIN = new URL(BASE).origin;
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const NOTICE_ID = "vimma-notice";
const TOKEN = "vimma-rename-test-token-5c1e";
/** Every name a task stores a token under, forgotten after each. */
const TOKEN_NAMES = ["github", "gh", "hub", "free", "one", "two", "pets", "cats"];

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
/** @param {string} path */
const exists = (path) => IOUtils.exists(path);
/** The names of the folder's files, sorted. @param {string} folder */
const filesOf = async (folder) =>
  (await IOUtils.getChildren(folder)).map((p) => PathUtils.filename(p)).sort();
/** The logins of the API tokens, by service name, without decrypting any. */
const tokenNames = async () =>
  (await Services.logins.searchLoginsAsync({ origin: TOKEN_ORIGIN }))
    .map((/** @type {nsILoginInfo} */ l) => l.username)
    .sort();

/**
 * A throwaway config folder with the services of `apis` (as `[api.<name>]` tables, written one
 * file each), in force for `task` with the feature on and a test key store; the cache, the
 * memory and the tokens are emptied before and after.
 * @param {string | null} apis
 * @param {(paths: { dir: string, folder: string }) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-rename");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  if (apis !== null) await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a poll between a test's write and
      // the rename would put the changed file in force before the rename checks it (#1827).
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
    ],
  });
  await OSKeyStoreTestUtils.setup();
  await ApiHost.clearCacheForTests();
  await fetch(`${SPEC}?reset`, { cache: "no-store" });
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task({ dir, folder: apisFolder(dir) });
  } finally {
    for (const name of TOKEN_NAMES) await ApiKeys.delete(name);
    AgentGate.revoke();
    ApiHost.forgetTriesForTests();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await OSKeyStoreTestUtils.cleanup();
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

/** An agent connection after its hello, with MCP on. */
async function agentClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "rename-agent" } });
  return c;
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

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

// Behaviour 75: the file moves as it is, `proposed` with it; the token moves with its origin and
// is never decrypted to move; the renamed file is not said as a new one; the index cached for its
// description serves the new name.
add_task(async function rename_moves_the_file_its_token_and_its_seen_record_and_keeps_the_index() {
  await withApis(
    `${service("github", 'auth = "token"\nproposed = true\n')}${service("two")}`,
    async ({ folder }) => {
      await IOUtils.setPermissions(PathUtils.join(folder, "github.toml"), 0o600);
      const text = await IOUtils.readUTF8(PathUtils.join(folder, "github.toml"));
      await ApiKeys.set("github", TOKEN, ORIGIN);
      Assert.ok("index" in (await ApiHost.index("github")), "github is indexed and cached");
      const cache = await IOUtils.getChildren(ApiHost.cacheDir);
      const operations = await ApiHost.cachedCount("github");
      Assert.greater(operations ?? 0, 0, "its count is read from the cache");
      // Said once already when the folder was first read; cleared so a second notice would show.
      ApiHost.takeNewFilesNotice();

      let decrypted = 0;
      const decrypt = OSKeyStore.decrypt;
      OSKeyStore.decrypt = async (...args) => {
        decrypted++;
        return decrypt.apply(OSKeyStore, args);
      };
      let notices;
      try {
        notices = await newFileNotices(async () => {
          await runCommand("api rename github gh");
          await until(() => noticeText().includes("github → gh: renamed"), "the notice says so");
        });
      } finally {
        OSKeyStore.decrypt = decrypt;
      }
      Assert.deepEqual(notices, [], "the renamed file is not said as new");
      Assert.equal(decrypted, 0, "the token moved without being decrypted");

      Assert.deepEqual(await filesOf(folder), ["gh.toml", "two.toml"], "the file has moved");
      Assert.equal(
        await IOUtils.readUTF8(PathUtils.join(folder, "gh.toml")),
        text,
        "every line as it was",
      );
      Assert.equal(
        ((await IOUtils.stat(PathUtils.join(folder, "gh.toml"))).permissions & 0o777).toString(8),
        "600",
        "and its mode",
      );
      Assert.deepEqual(
        ApiHost.services.map((s) => [s.name, s.proposed]),
        [
          ["gh", true],
          ["two", false],
        ],
        "the service is in force under its new name, proposed as before",
      );
      Assert.equal(ApiHost.service("github"), null, "and not under the old one");
      Assert.deepEqual(await tokenNames(), ["gh"], "the token is under the new name alone");
      Assert.equal(await ApiKeys.get("gh", ORIGIN), TOKEN, "bound to the same origin");

      const seen = JSON.parse(
        await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "vimma", "apis-seen.json")),
      );
      Assert.deepEqual(seen.files, ["gh.toml", "two.toml"], "the seen record has the new name");

      Assert.deepEqual(await IOUtils.getChildren(ApiHost.cacheDir), cache, "the cache stays");
      Assert.equal(await ApiHost.cachedCount("gh"), operations, "and serves the new name");
    },
  );
});

// Behaviour 75, decision 61: a poll whose read of apis/ lands during the move, the folder listed
// before it, does not make the renamed file new.
add_task(async function a_poll_during_the_move_does_not_say_the_renamed_file() {
  await withApis(`${service("github")}${service("two")}`, async ({ folder }) => {
    ApiHost.takeNewFilesNotice(); // said once already when the folder was first read
    const before = await readApisFolder(folder);
    /** @type {Promise<void>[]} */
    const polls = [];
    ApiHost._duringRenameForTests = () => {
      ApiHost._duringRenameForTests = null;
      polls.push(ApiHost.folderRead(before));
    };
    try {
      const notices = await newFileNotices(async () => {
        await runCommand("api rename github gh");
        await until(() => noticeText().includes("github → gh: renamed"), "the notice says so");
        await Promise.all(polls);
        await ConfigHost.reload();
      });
      Assert.equal(polls.length, 1, "the poll ran during the move");
      Assert.deepEqual(notices, [], "the renamed file is not said as new");
      Assert.deepEqual(await filesOf(folder), ["gh.toml", "two.toml"], "the file has moved");
      Assert.ok(ApiHost.service("gh"), "in force under its new name");

      // A poll that listed the folder before the move and lands just before the rename reads it
      // again, as one in flight does: neither the old name nor the new one is said.
      const listed = await readApisFolder(folder);
      ApiHost._beforeReadAgainForTests = async () => {
        ApiHost._beforeReadAgainForTests = null;
        const landed = ApiHost.folderRead(listed);
        polls.push(landed);
        await landed;
      };
      const back = await newFileNotices(async () => {
        await runCommand("api rename gh hub");
        await until(() => noticeText().includes("gh → hub: renamed"), "the notice says so");
        await ConfigHost.reload();
      });
      Assert.equal(polls.length, 2, "the poll landed at the end of the rename");
      Assert.deepEqual(back, [], "neither name is said as new");
      Assert.deepEqual(await filesOf(folder), ["hub.toml", "two.toml"], "the file has moved");
      Assert.ok(ApiHost.service("hub"), "in force under its new name");
    } finally {
      ApiHost._duringRenameForTests = null;
      ApiHost._beforeReadAgainForTests = null;
    }
  });
});

// Decision 61: a file that takes the new name while the rename runs, which a poll during it read,
// is not Vimma's: the rename is refused and the file is said.
add_task(async function a_file_that_takes_the_new_name_during_the_rename_is_said() {
  await withApis(`${service("github")}${service("two")}`, async ({ folder }) => {
    ApiHost.takeNewFilesNotice(); // said once already when the folder was first read
    const before = await readApisFolder(folder);
    const path = PathUtils.join(folder, "gh.toml");
    const made = service("gh").split("\n").slice(1).join("\n");
    /** @type {Promise<void>[]} */
    const polls = [];
    ApiHost._duringRenameForTests = () => {
      ApiHost._duringRenameForTests = null;
      // Synchronous, as a sync or an editor making the file between Vimma's check and its move.
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(path);
      const out = Cc["@mozilla.org/network/file-output-stream;1"].createInstance(
        Ci.nsIFileOutputStream,
      );
      out.init(f, 0x02 | 0x08 | 0x20, 0o600, 0); // PR_WRONLY | PR_CREATE_FILE | PR_TRUNCATE
      out.write(made, made.length);
      out.close();
      const files = [...before.files, { fileName: "gh.toml", path, text: made }];
      polls.push(ApiHost.folderRead({ ...before, names: [...before.names, "gh.toml"], files }));
    };
    try {
      const notices = await newFileNotices(async () => {
        await runCommand("api rename github gh");
        await until(() => noticeText().includes("apis/gh.toml exists now"), "refused");
        await Promise.all(polls);
      });
      Assert.equal(polls.length, 1, "the poll ran during the rename");
      Assert.deepEqual(notices, [`new API file gh.toml → ${BASE}`], "the file made is said");
      Assert.deepEqual(await newFileNotices(() => ConfigHost.reload()), [], "and only once");
      Assert.equal(await IOUtils.readUTF8(path), made, "it is kept");
      Assert.ok(ApiHost.service("github"), "the old name stays in force");
    } finally {
      ApiHost._duringRenameForTests = null;
    }
  });
});

// Behaviour 76: a token's expiry date and the stage already said move with it.
add_task(async function a_renamed_token_keeps_its_expiry_date() {
  ApiHost.setTodayForTests("2026-12-01");
  try {
    await withApis(service("github", 'auth = "token"\n'), async () => {
      const said = await ApiHost.storeToken("github", TOKEN, ORIGIN, "2026-12-04");
      Assert.stringContains(said.text, "it expires in 3 days");
      await runCommand("api rename github gh");
      await until(() => noticeText().includes("github → gh: renamed"), "renamed");
      const { tokens } = JSON.parse(
        await IOUtils.readUTF8(PathUtils.join(PathUtils.profileDir, "vimma", "api-tokens.json")),
      );
      Assert.equal(tokens.github, undefined, "no record under the old name");
      Assert.deepEqual(
        tokens.gh,
        { origin: ORIGIN, entered: "2026-12-01", expires: "2026-12-04", said: "soon" },
        "the record moved whole",
      );
      Assert.equal((await ApiHost.list())[0]?.expires, "2026-12-04", "the row has the date");
      // The next stage is said under the new name.
      ApiHost.setTodayForTests("2026-12-04");
      const el = document.getElementById(NOTICE_ID);
      if (el) el.textContent = "";
      await ConfigHost.reload();
      await until(
        () => noticeText().includes("gh: token expires today, run :api token gh"),
        "said",
      );
    });
  } finally {
    ApiHost.setTodayForTests(null);
  }
});

// Behaviour 75: what was given for the old name ends with it. Renamed back, the old name asks
// again; a question that waited for the old name is denied as changed, and nothing is sent.
add_task(async function rename_ends_the_old_names_allowance_and_a_waiting_question_is_changed() {
  await withApis(service("one", 'auth = "token"\n'), async () => {
    await ApiKeys.set("one", TOKEN, ORIGIN);
    const c = await agentClient();
    const call = () => c.request("agent-api-call", { service: "one", operation: "listPets" });
    const first = call();
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    Assert.equal((await c.response(first)).result?.status, 200, "a covers one's reads");
    Assert.equal(
      (await c.call("agent-api-call", { service: "one", operation: "listPets" })).result?.status,
      200,
      "the next read runs unasked",
    );

    Assert.deepEqual(await ApiHost.rename("one", "two"), {
      text: "one → two: renamed",
      error: false,
    });
    // Nothing given for the old name carries over to the new one.
    const renamed = c.request("agent-api-call", { service: "two", operation: "listPets" });
    const q2 = await question();
    Assert.equal(q2.what.service, "two", "the new name asks");
    AgentGate.answer(q2.id, { kind: "deny" });
    await c.response(renamed);
    Assert.deepEqual(await ApiHost.rename("two", "one"), {
      text: "two → one: renamed",
      error: false,
    });
    const again = call();
    const asked = await question();
    Assert.equal(asked.what.service, "one", "the allowance ended: the same name asks again");

    // The question waits while the service is renamed: its yes sends nothing.
    await fetch(`${SERVICE}?reset`, { cache: "no-store" });
    await ApiHost.rename("one", "two");
    AgentGate.answer(asked.id, { kind: "once" });
    const r = await c.response(again);
    Assert.equal(r.error?.reason, "changed");
    const count = await (await fetch(`${SERVICE}?count`, { cache: "no-store" })).json();
    Assert.equal(count.count, 0, "nothing reached the service");
    c.close();
  });
});

// Behaviour 75: a taken name (a file, one with an error, a try or a stored token), a bad name, an
// unknown name, a try and a file that changed since it was read are refused, and nothing moves.
add_task(async function rename_is_refused_for_a_taken_name_a_bad_name_an_unknown_name_and_a_try() {
  await withApis(
    `${service("github", 'auth = "token"\n')}${service("gh")}[api.broken]\nnope = 1\n`,
    async ({ folder }) => {
      await ApiKeys.set("github", TOKEN, ORIGIN);
      await ApiKeys.set("free", TOKEN, ORIGIN);
      const before = await filesOf(folder);
      /** @param {string} line @param {string} said */
      const refused = async (line, said) => {
        await runCommand(line);
        await until(() => noticeText().includes(said), `${line}: ${said}`);
        Assert.deepEqual(await filesOf(folder), before, `${line}: nothing moved`);
      };
      await refused("api rename github gh", "gh: apis/gh.toml exists; nothing was renamed");
      await refused(
        "api rename github broken",
        "broken: apis/broken.toml exists; nothing was renamed",
      );
      await refused(
        "api rename github free",
        "free: a token is stored under that name (:api token free --forget removes it); nothing was renamed",
      );
      await refused("api rename github Bad", ":api rename takes a service's name and its new name");
      await refused("api rename github", ":api rename takes a service's name and its new name");
      await refused("api rename nope x", "no service nope in apis/: broken, gh, github");
      await refused(
        "api rename broken fixed",
        "broken: apis/broken.toml has an error (:api lists it); nothing was renamed",
      );
      Assert.deepEqual(await tokenNames(), ["free", "github"], "no token moved");

      // A try has no file to move.
      const c = await agentClient();
      const id = c.request("agent-api-propose", {
        name: "pets",
        spec: SPEC,
        base: BASE,
        purpose: "list the pets",
      });
      const asked = /** @type {AskedQuestion} */ (await proposalQuestion(c, id));
      AgentGate.answer(asked.id, { kind: "once", choice: "try" });
      Assert.equal((await c.response(id)).result?.tried, "pets", "pets is tried");
      await refused(
        "api rename pets cats",
        "pets: a tried service has no file to rename; keep it with :api keep pets first",
      );
      await refused("api rename github pets", "pets: a tried service has that name");
      c.close();

      // Changed on disk since the folder was read: refused inside the edit queue.
      await IOUtils.writeUTF8(
        PathUtils.join(folder, "github.toml"),
        `spec = "${SERVICE}?description"\nbase = "https://example.org"\n`,
      );
      Assert.deepEqual(await ApiHost.rename("github", "hub"), {
        text: "github: apis/github.toml changed since it was read; nothing was renamed",
        error: true,
      });
      Assert.ok(await exists(PathUtils.join(folder, "github.toml")), "it stays");
      Assert.ok(!(await exists(PathUtils.join(folder, "hub.toml"))), "and nothing is made");
    },
  );
});

// Behaviour 75: the file moves first and moves back when the token cannot be moved, so that a
// failure leaves the service as it was.
add_task(async function a_token_that_cannot_be_moved_moves_the_file_back() {
  await withApis(service("github", 'auth = "token"\n'), async ({ folder }) => {
    await ApiKeys.set("github", TOKEN, ORIGIN);
    const real = ApiKeys.rename;
    ApiKeys.rename = async () => {
      throw new Error("the primary password was refused");
    };
    try {
      Assert.deepEqual(await ApiHost.rename("github", "gh"), {
        text: "github: its token could not be moved; nothing was renamed",
        error: true,
      });
    } finally {
      ApiKeys.rename = real;
    }
    Assert.deepEqual(await filesOf(folder), ["github.toml"], "the file is back");
    Assert.ok(ApiHost.service("github"), "in force under its name");
    Assert.deepEqual(await tokenNames(), ["github"], "with its token");
  });
});

// Review of behaviour 75: the login store refuses a token moved over another, also when the old
// name has none, and leaves both as they were.
add_task(async function a_token_is_never_moved_over_another() {
  await withApis(null, async () => {
    await ApiKeys.set("one", TOKEN, ORIGIN);
    await ApiKeys.set("two", "another-token", ORIGIN);
    await Assert.rejects(ApiKeys.rename("one", "two"), /new name/, "refused");
    await Assert.rejects(ApiKeys.rename("free", "two"), /new name/, "also with none to move");
    Assert.deepEqual(await tokenNames(), ["one", "two"]);
    Assert.equal(await ApiKeys.get("one", ORIGIN), TOKEN, "one keeps its token");
    Assert.equal(await ApiKeys.get("two", ORIGIN), "another-token", "and two its own");
  });
});

// Review of behaviour 75: when the move back finds a file that took the old name meanwhile, the
// renamed file stays, the notice says so, and the newcomer is said as a new file.
add_task(async function a_failed_move_back_is_said_and_the_newcomer_is_announced() {
  await withApis(service("github", 'auth = "token"\n'), async ({ folder }) => {
    await ApiKeys.set("github", TOKEN, ORIGIN);
    ApiHost.takeNewFilesNotice();
    const real = ApiKeys.rename;
    ApiKeys.rename = async () => {
      await IOUtils.writeUTF8(
        PathUtils.join(folder, "github.toml"),
        `spec = "${SERVICE}?description"\nbase = "https://example.org"\n`,
      );
      throw new Error("the primary password was refused");
    };
    let notices;
    try {
      notices = await newFileNotices(async () => {
        Assert.deepEqual(await ApiHost.rename("github", "gh"), {
          text: "github: its token could not be moved, and apis/gh.toml could not be moved back (rename it to github.toml by hand)",
          error: true,
        });
      });
    } finally {
      ApiKeys.rename = real;
    }
    Assert.deepEqual(await filesOf(folder), ["gh.toml", "github.toml"], "nothing replaced");
    Assert.deepEqual(
      notices,
      ["new API file github.toml → https://example.org"],
      "the file Vimma did not write is said, the one it moved is not",
    );
    Assert.deepEqual(await tokenNames(), ["github"], "the token kept its name");
  });
});

// Behaviour 75 and 08-config-toml.md F10: a link is moved as a link, and a link at the new name,
// even one to nothing, is never replaced.
add_task(async function a_link_moves_as_a_link_and_one_at_the_new_name_is_never_replaced() {
  await withApis(null, async ({ dir, folder }) => {
    const target = PathUtils.join(dir, "elsewhere.toml");
    await IOUtils.makeDirectory(folder, { ignoreExisting: true });
    await IOUtils.writeUTF8(target, `spec = "${SERVICE}?description"\nbase = "${BASE}"\n`);
    const linked = (/** @type {string} */ at) => {
      const f = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      f.initWithPath(at);
      return f.isSymlink();
    };
    // IOUtils makes no links: the system's `ln`, run without a shell.
    const ln = (/** @type {string} */ to, /** @type {string} */ at) => {
      const exe = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      exe.initWithPath("/bin/ln");
      const p = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
      p.init(exe);
      p.run(true, ["-s", to, at], 3);
      Assert.ok(linked(at), `ln -s ${to} ${at}`);
    };
    ln(target, PathUtils.join(folder, "one.toml"));
    ln(PathUtils.join(dir, "nothing.toml"), PathUtils.join(folder, "dangling.toml"));
    await ConfigHost.reload();
    Assert.ok(ApiHost.service("one"), "the linked service is in force");

    const refused = await ApiHost.rename("one", "dangling");
    Assert.ok(refused.error, refused.text);
    Assert.ok(linked(PathUtils.join(folder, "dangling.toml")), "the link at the new name stays");

    Assert.deepEqual(await ApiHost.rename("one", "two"), {
      text: "one → two: renamed",
      error: false,
    });
    Assert.ok(linked(PathUtils.join(folder, "two.toml")), "moved as a link");
    Assert.ok(await exists(target), "the file it points to stays where it was");
    Assert.ok(ApiHost.service("two"), "in force under the new name");
  });
});
