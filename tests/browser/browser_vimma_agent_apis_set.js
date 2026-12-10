/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, "Managing services from Vimma", behaviours 57 to 59, decisions
// 50 to 52. `:api set <name> purpose|sites|max_chars|only` rewrites or adds one line of a kept
// service's file and says the new value; `base` asks first, with both addresses whole, and the
// token stays bound to the old origin. `:api set <name> off` writes `enabled = false`: agents no
// longer find or call the service, nothing is downloaded for it, a question that waits is denied
// as changed, and its token and cached index stay; `on` writes `enabled = true`. `:api remove`
// ends a try at once, as `:api drop` does. Every form is the user's; no agent command reaches it.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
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
const { runApi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/api-ops.mjs");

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
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const BASE = DIR.replace(/\/$/, "");
const ORIGIN = new URL(BASE).origin;
const PAGE = `${DIR}file_vimma_agent_page.html`;
const TOKEN = "vimma_Test0Token1_for/set=";
const NOTICE_ID = "vimma-notice";
/** A kept file with a comment that every edit must keep. */
const PETS = `# mine\nspec = "${SPEC}"\nbase = "${BASE}"   # the API\n`;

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
/** How many times the description was downloaded. */
const downloads = async () =>
  /** @type {{ count: number }} */ (await (await fetch(`${SPEC}?count`)).json()).count;
/** How many operation requests reached the service. */
const calls = async () =>
  /** @type {{ count: number }} */ (await (await fetch(`${SERVICE}?count`)).json()).count;

/**
 * A throwaway config folder with `files` (name → text) in apis/, in force for `task` with the
 * feature on; every try, token and cached index ends before and after, as at a restart.
 * @param {Record<string, string>} files
 * @param {(paths: { folder: string }) => Promise<void>} task
 */
async function withApis(files, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-set");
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
    for (const name of ["pets", "other"]) await ApiHost.forgetToken(name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await ApiHost.clearCacheForTests();
    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** An agent connection after its hello, with MCP on. */
async function agentClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "set-agent" } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * `:line` Enter in the selected page, in normal mode.
 * @param {string} line
 */
async function runCommand(line) {
  await openCommandLine();
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter", {});
}

/** `:` in the selected page, in normal mode, with the notice cleared. */
async function openCommandLine() {
  const browser = gBrowser.selectedBrowser;
  await until(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  await focusContent(browser);
  const el = document.getElementById(NOTICE_ID);
  if (el) el.textContent = "";
  EventUtils.synthesizeKey(":", { shiftKey: true });
}

/**
 * `:line` typed while the question of the request `send` makes waits, as a user types it when
 * the question comes: the command line opens first, and the question waits behind it. Typed
 * after the question, the keys raced it: its line opens by itself once no key has come for
 * QUIET_MS (1.5 s), and then takes every key, so a slow step before `:` left the command line
 * shut and the notice unsaid.
 * @template T
 * @param {() => T} send @param {string} line @param {string} text
 * @returns {Promise<{ sent: T, asked: AskedQuestion }>}
 */
async function saidWhileAsked(send, line, text) {
  await openCommandLine();
  await until(() => VimmaHost.status(window).mode === "command", "the command line is open");
  const sent = send();
  const asked = await question();
  Assert.equal(promptText(), "", "the question waits behind the command line");
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter", {});
  await until(() => noticeText().includes(text), `${line}: ${text}`);
  return { sent, asked };
}

/**
 * Runs `:line` and waits for the notice that says `text`.
 * @param {string} line @param {string} text
 */
async function said(line, text) {
  await runCommand(line);
  await until(() => noticeText().includes(text), `${line}: ${text}`);
}

/** The text of `name` in `folder`. @param {string} folder @param {string} [name] */
const fileOf = (folder, name = "pets.toml") => IOUtils.readUTF8(PathUtils.join(folder, name));

/**
 * `:api add` of the fixture's description as `name`, answered `t`: a try of the user's.
 * @param {string} name
 */
async function tryAdded(name) {
  await fetch(`${SPEC}?servers=${encodeURIComponent(BASE)}`, { cache: "no-store" });
  await runCommand(`api add ${SPEC} ${name}`);
  await until(() => promptText().includes(`add API "${name}"`), "it asks");
  EventUtils.synthesizeKey("t", {});
  await until(() => ApiHost.isTried(name, null), `${name} is tried`);
}

// Behaviour 57, decision 50: each form rewrites or adds one line, keeps every other line as it
// is, puts the value in force and says it; `only`'s notice gives the operations before and after,
// and removing its last entry is refused, since a file without `only` keeps every operation.
add_task(async function api_set_writes_purpose_sites_max_chars_and_only_with_a_notice() {
  await withApis({ "pets.toml": PETS }, async ({ folder }) => {
    await fetch(`${SPEC}?writes`, { cache: "no-store" });
    Assert.ok("index" in (await ApiHost.index("pets")), "the index is cached");

    await said("api set pets purpose list the pets", 'pets: purpose "list the pets"');
    Assert.equal(await fileOf(folder), `${PETS}purpose = "list the pets"\n`, "a line is added");
    Assert.equal(ApiHost.service("pets")?.purpose, "list the pets", "in force");
    await said("api set pets purpose check the shop", 'pets: purpose "check the shop"');
    Assert.equal(await fileOf(folder), `${PETS}purpose = "check the shop"\n`, "rewritten in place");

    await said(
      "api set pets sites example.com shop.example.com",
      "pets: sites example.com, shop.example.com",
    );
    Assert.deepEqual(ApiHost.service("pets")?.sites, ["example.com", "shop.example.com"]);
    await said("api set pets sites", "pets: sites removed; no page names it");
    Assert.equal(await fileOf(folder), `${PETS}purpose = "check the shop"\n`, "the line went");

    await said("api set pets max_chars 20000", "pets: max_chars 20000");
    Assert.equal(ApiHost.service("pets")?.maxChars, 20000);
    await said("api set pets max_chars 999", "max_chars takes a whole number from 1000 to 500000");

    await said("api set pets only +pet", "pets: only +pet, 2 → 2 operations");
    await said("api set pets only +gone", "pets: only +gone, 2 → 2 operations");
    Assert.deepEqual(ApiHost.service("pets")?.only, ["pet", "gone"]);
    await said("api set pets only +pet", "pets: only has pet already");
    await said("api set pets only -pet", "pets: only -pet, 2 → 0 operations");
    await said(
      "api set pets only -gone",
      "gone is only's one entry, and a file without only keeps every operation: add another " +
        "entry first, or remove only in apis/pets.toml",
    );
    await said("api set pets only -nope", "pets: only has no entry nope; it has gone");

    // Delivery 13: whether a write's question may offer the standing allowance (behaviour 50).
    Assert.equal(ApiHost.service("pets")?.writeAllowance, true, "on by default");
    await said("api set pets write_allowance off", "pets: write_allowance off; every write asks");
    Assert.equal(ApiHost.service("pets")?.writeAllowance, false);
    await said("api set pets write_allowance off", "pets: write_allowance is off already");
    await said(
      "api set pets write_allowance on",
      "pets: write_allowance on; under a grant, m on a write's question sends it and 10 more of " +
        "its operation without asking",
    );
    Assert.equal(ApiHost.service("pets")?.writeAllowance, true);
    await said("api set pets write_allowance maybe", "write_allowance takes on or off");
    Assert.equal(
      await fileOf(folder),
      `${PETS}purpose = "check the shop"\nmax_chars = 20000\nonly = ["gone"]\n` +
        "write_allowance = true\n",
      "every other line as it was",
    );
  });
});

// Behaviour 57, decision 50: `base` asks with both addresses whole; a new origin leaves the
// stored token bound to the old one, so the service has none until `:api token` is run again.
add_task(
  async function api_set_base_asks_with_both_addresses_and_leaves_the_service_without_a_token() {
    const pets = `${PETS}auth = "token"\n`;
    await withApis({ "pets.toml": pets }, async ({ folder }) => {
      const elsewhere = "https://example.org/apis";
      // Without a stored token the question has no token to speak of.
      await runCommand(`api set pets base ${elsewhere}`);
      await until(() => promptText().includes("change the base of API pets?"), "it asks");
      Assert.ok(!promptText().includes("token stays"), promptText());
      EventUtils.synthesizeKey("n", {});
      await until(() => noticeText().includes("pets: base unchanged"), "n changes nothing");
      Assert.ok(!(await ApiHost.storeToken("pets", TOKEN, ORIGIN)).error, "a token is stored");
      await runCommand(`api set pets base ${elsewhere}`);
      await until(() => promptText().includes("change the base of API pets?"), "it asks");
      Assert.stringContains(promptText(), `${BASE} → ${elsewhere}`, "both addresses whole");
      Assert.stringContains(
        promptText(),
        `the token stays bound to ${ORIGIN}: pets has no token until :api token pets`,
      );
      EventUtils.synthesizeKey("n", {});
      await until(() => noticeText().includes("pets: base unchanged"), "n changes nothing");
      Assert.equal(await fileOf(folder), pets, "nothing written");

      await runCommand(`api set pets base ${elsewhere}`);
      await until(() => promptText().includes("change the base of API pets?"), "it asks again");
      EventUtils.synthesizeKey("y", {});
      await until(
        () => noticeText().includes(`pets: base ${elsewhere}; run :api token pets`),
        "y writes it",
      );
      Assert.equal(await fileOf(folder), pets.replace(`"${BASE}"`, `"${elsewhere}"`));
      Assert.equal(ApiHost.service("pets")?.base, elsewhere, "in force");
      Assert.equal(
        (await ApiHost.list()).find((r) => r.name === "pets")?.token,
        false,
        "no token for the new origin",
      );

      // The same origin: the token still fits, and the question does not speak of it.
      await runCommand("api set pets base https://example.org/v2");
      await until(() => promptText().includes("change the base of API pets?"), "asks");
      Assert.ok(!promptText().includes("token stays"), promptText());
      EventUtils.synthesizeKey("y", {});
      await until(() => noticeText().includes("pets: base https://example.org/v2"), "written");

      // A base the rules refuse is refused before anything is asked.
      await said("api set pets base http://example.org", "base must start with https://");
      Assert.equal(promptText(), "", "nothing asked");

      // The file changed while the question waited: nothing is written over the user's edit.
      await runCommand("api set pets base https://example.org/v3");
      await until(() => promptText().includes("change the base of API pets?"), "asks");
      const edited = (await fileOf(folder)).replace("# mine", "# mine, edited\nwrite = false");
      await IOUtils.writeUTF8(PathUtils.join(folder, "pets.toml"), edited);
      await ConfigHost.reload();
      EventUtils.synthesizeKey("y", {});
      await until(() => noticeText().includes("changed since it was read"), "refused");
      Assert.equal(await fileOf(folder), edited, "the user's edit is kept, unchanged");
    });
  },
);

// Behaviour 57: every form is refused on a tried service, naming `:api keep`, on a file with an
// error and in a private window.
add_task(
  async function api_set_is_refused_on_a_tried_service_a_broken_file_and_in_a_private_window() {
    const broken = `spec = "${SPEC}"\nbase = "http://example.com"\n`;
    await withApis({ "pets.toml": PETS, "broken.toml": broken }, async ({ folder }) => {
      await tryAdded("tried");
      for (const form of ["purpose x", "sites example.com", "max_chars 5000", "only +pet", "off"]) {
        await said(`api set tried ${form}`, "keep it with :api keep tried");
        await said(`api set broken ${form}`, "broken: apis/broken.toml has an error");
      }
      await said("api set tried base https://example.org", "keep it with :api keep tried");
      Assert.equal(promptText(), "", "nothing asked");
      Assert.equal(await fileOf(folder, "broken.toml"), broken, "nothing written");

      const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
      try {
        const r = runApi(win, "set pets off", () => {}, {});
        Assert.stringContains(r?.text ?? "", "private window", "a private window has no APIs");
      } finally {
        await BrowserTestUtils.closeWindow(win);
      }
      Assert.equal(await fileOf(folder), PETS, "nothing written");
    });
  },
);

// Behaviour 58, decision 51: off leaves the service out of the agent's list, refuses a find or a
// call that names it before anything is asked or sent, downloads nothing for it and gives no
// hint for it, and keeps its token and its cached index; the user's commands still work on it,
// and on puts it back.
add_task(async function api_set_off_hides_the_service_refuses_its_calls_and_keeps_its_token() {
  const pets = `${PETS}auth = "token"\nsites = ["example.com"]\n`;
  const other = `spec = "${SPEC}"\nbase = "${BASE}"\n`;
  await withApis({ "pets.toml": pets, "other.toml": other }, async ({ folder }) => {
    Assert.ok(!(await ApiHost.storeToken("pets", TOKEN, ORIGIN)).error, "a token is stored");
    Assert.ok("index" in (await ApiHost.index("pets")), "the index is cached");

    await said("api set pets off", "pets: off; agents cannot find or call it (:api set pets on)");
    Assert.equal(await fileOf(folder), `${pets}enabled = false\n`, "enabled = false is added");
    const row = (await ApiHost.list()).find((r) => r.name === "pets");
    Assert.equal(row?.off, true, "the list says off");
    await said("api set pets off", "pets: off already");

    const before = await downloads();
    const c = await agentClient();
    const id = c.request("agent-api-find", {});
    AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
    const listed = /** @type {{ services: { name: string }[] }} */ ((await c.response(id)).result);
    Assert.deepEqual(
      listed.services.map((s) => s.name),
      ["other"],
      "the agent's list leaves it out",
    );
    const turnedOff =
      "pets is turned off by the user: do not call or propose it; use the service's pages instead";
    const find = await c.call("agent-api-find", { service: "pets", query: "pets" });
    Assert.equal(find.error?.message, turnedOff, "a find that names it is refused");
    const call = await c.call("agent-api-call", { service: "pets", operation: "listPets" });
    Assert.equal(call.error?.message, turnedOff, "a call that names it is refused");
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await calls(), 0, "nothing was sent");

    // No hint for its site.
    const opened = c.request("agent-open", { url: PAGE, elements: true });
    const shown = await c.response(opened);
    Assert.equal(
      /** @type {{ api?: string[] }} */ (shown.result ?? {}).api,
      undefined,
      "no hint for a service that is off",
    );

    // Nothing is downloaded for it; the user's refresh says why.
    Assert.ok("error" in (await ApiHost.index("pets")), "no index for an agent");
    await said(
      "api refresh pets",
      "pets is off: its description is not downloaded (:api set pets on)",
    );
    Assert.equal(await downloads(), before, "nothing downloaded");

    // Its token and its cached index stay, and the user's commands work on it.
    Assert.ok(await ApiHost.hasToken("pets"), "the token stays");
    Assert.notEqual(await ApiHost.cachedCount("pets"), null, "the cached index stays");
    await said("api set pets max_chars 5000", "pets: max_chars 5000");

    await said("api set pets on", "pets: on; agents can find and call it");
    Assert.equal(
      await fileOf(folder),
      `${pets}enabled = true\nmax_chars = 5000\n`,
      "enabled = true in place",
    );
    const again = await c.call("agent-api-find", {});
    Assert.deepEqual(
      /** @type {{ services: { name: string }[] }} */ (again.result).services.map((s) => s.name),
      ["other", "pets"],
      "listed again",
    );
    const reopened = await c.call("agent-open", { url: PAGE, elements: true });
    Assert.deepEqual(
      /** @type {{ api?: string[] }} */ (reopened.result ?? {}).api,
      ["pets"],
      "its site names it again",
    );
    c.close();
    for (const t of [...gBrowser.tabs]) {
      if (t.linkedBrowser.currentURI.spec === PAGE && t !== gBrowser.tabs[0]) {
        BrowserTestUtils.removeTab(t);
      }
    }
  });
});

// Behaviour 58: a question that waits when its service is turned off is denied as changed, and
// nothing is sent.
add_task(async function a_question_that_waits_is_denied_when_its_service_is_turned_off() {
  await withApis({ "pets.toml": PETS }, async () => {
    const c = await agentClient();
    const { sent: id, asked } = await saidWhileAsked(
      () => c.request("agent-api-call", { service: "pets", operation: "listPets" }),
      "api set pets off",
      "pets: off",
    );
    AgentGate.answer(asked.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.reason, "changed", "denied as changed");
    Assert.equal(await calls(), 0, "nothing reached the service");

    // A find whose question waits is told the service is off, in the agent's words, and gets no
    // operation, nor the command that turns the service on.
    await said("api set pets on", "pets: on");
    const before = await downloads();
    const { sent: find, asked: findAsked } = await saidWhileAsked(
      () => c.request("agent-api-find", { service: "pets", query: "pets" }),
      "api set pets off",
      "pets: off",
    );
    AgentGate.answer(findAsked.id, { kind: "once" });
    const found = await c.response(find);
    Assert.equal(
      found.error?.message,
      "pets is turned off by the user: do not call or propose it; use the service's pages instead",
    );
    Assert.equal(await downloads(), before, "nothing downloaded");
    c.close();
  });
});

// Behaviour 59, decision 52: `:api remove` ends a try at once, without a question, as `:api drop`
// does; the ended try can still be kept, and then `:api remove` asks as for any kept service.
add_task(async function api_remove_ends_a_try_and_drop_is_the_same_command() {
  await withApis({ "pets.toml": PETS }, async ({ folder }) => {
    await tryAdded("tried");
    await said("api remove tried", "tried: try ended (:api keep tried keeps it until Vimma quits)");
    Assert.equal(promptText(), "", "nothing asked");
    Assert.ok(!ApiHost.isTried("tried", null), "the try ended");
    Assert.equal(
      (await ApiHost.list()).find((r) => r.name === "tried")?.state,
      "tried, ended",
      "listed as ended",
    );
    await said("api remove tried", "tried: its try has ended already");
    await said("api drop tried", "tried: its try has ended already");

    // `:api drop` is the same command.
    ApiHost.forgetTriesForTests();
    await tryAdded("other");
    await said("api drop other", "other: try ended");

    // An ended try can still be kept; then remove asks, as for any kept file.
    await said("api keep other", "other: kept");
    Assert.ok(await IOUtils.exists(PathUtils.join(folder, "other.toml")), "kept as a file");
    await runCommand("api remove other");
    await until(() => promptText().includes("remove API other?"), "a kept service asks");
    EventUtils.synthesizeKey("n", {});
    await until(() => noticeText().includes("other: kept"), "n keeps it");

    await said("api remove nope", "no service nope in apis/: other, pets");
  });
});
