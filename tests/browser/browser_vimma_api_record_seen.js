/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 13 and 14, decision 67 and Delivery. The
// recorder's seen lists: a stopped recording's shapes stay in the parent's memory until a keep,
// `:api remove` or a new recording of the name, and of the profile folder and the folder of
// config.toml only the list's own waiting file holds them (browser_vimma_api_record_waiting.js).
// No pref turns the feature on or off: a recording needs MCP on and nothing else. The list here
// is seeded as a recording of the fixture shop leaves it (head_vimma_api_record.js).

"use strict";

/* global shopDescription, seedShopSeen, addShopTask -- from head_vimma_api_record.js */

/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const RecorderModule = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { ApiRecorder } = RecorderModule;
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { readDescription } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

/** Turns MCP on or off, the one switch a recording needs. @param {boolean} mcp */
async function setMcp(mcp) {
  await SpecialPowers.pushPrefEnv({ set: [[MCP_ENABLED_PREF, mcp]] });
  await VimmaControl.settled();
}

add_setup(async function () {
  registerCleanupFunction(() => VimmaControl.settled());
});

addShopTask(async function no_pref_gates_recorded_apis() {
  const PREF = "vimma.feature.api_record";
  Assert.equal(
    Services.prefs.getPrefType(PREF),
    Services.prefs.PREF_INVALID,
    "the build ships no pref for the feature",
  );
  Assert.ok(
    !("API_RECORD_PREF" in RecorderModule),
    "and the recorder exports no pref name to read",
  );
  // A pref of that name left in a profile by an earlier build changes nothing.
  await setMcp(true);
  Services.prefs.setBoolPref(PREF, false);
  try {
    Assert.ok(ApiRecorder.enabled, "a recording may start with the old pref set to false");
    seedShopSeen("shop");
    Assert.deepEqual(ApiRecorder.seenNames, ["shop"], "and a seen list is listed");
    Assert.ok(ApiRecorder.seen("shop"), "and shown");
    ApiRecorder.forget("shop");
  } finally {
    Services.prefs.clearUserPref(PREF);
  }
  await SpecialPowers.popPrefEnv();
});

addShopTask(async function recording_needs_mcp_and_nothing_else() {
  await setMcp(true);
  Assert.ok(ApiRecorder.enabled, "on with MCP on");
  await setMcp(false);
  Assert.ok(!ApiRecorder.enabled, "off with MCP off");
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});

addShopTask(async function nothing_records_outside_the_agent_workspace() {
  await setMcp(true);
  Assert.strictEqual(ApiRecorder.running, null, "no recording runs");
  Assert.strictEqual(ApiRecorder.status(), null, "the status bar has no mark");
  const refused = {
    error: "this tab is not in the agent workspace. :ws agent, open the site there, then record",
  };
  Assert.deepEqual(ApiRecorder.check(window, "shop"), refused, "check");
  Assert.deepEqual(ApiRecorder.start(window, "shop"), refused, "start");
  ApiRecorder.stop();
  Assert.strictEqual(ApiRecorder.running, null, "a stop without a recording does nothing");
  await SpecialPowers.popPrefEnv();
});

addShopTask(async function a_seeded_seen_list_is_listed_and_forgotten() {
  await setMcp(true);
  Assert.ok(
    !("error" in readDescription(JSON.stringify(shopDescription()))),
    "the shop's list reads",
  );
  /** @type {string[]} */
  const told = [];
  const remove = ApiRecorder.onChanged((/** @type {string} */ name) => told.push(name));
  const before = Date.now();
  seedShopSeen("shop");
  Assert.deepEqual(ApiRecorder.seenNames, ["shop"], "listed by name");
  const seen = ApiRecorder.seen("shop");
  Assert.ok(seen, "the seen list is there");
  Assert.equal(seen?.name, "shop", "its name");
  Assert.equal(seen?.site, "example.com", "its site, from the description");
  Assert.equal(seen?.reason, "command", "stopped as by `:api record stop`");
  Assert.greaterOrEqual(seen?.stoppedAt ?? 0, before, "stopped now");
  Assert.deepEqual(seen?.description, shopDescription(), "the shapes as seeded");
  Assert.ok(Object.isFrozen(seen?.description.operations[0]), "no caller can change it");
  Assert.strictEqual(ApiRecorder.seen("other"), null, "another name has none");
  Assert.deepEqual(told, ["shop"], "the listeners are told of the new list");

  seedShopSeen("market", { ...shopDescription(), excluded: 0 });
  Assert.deepEqual(ApiRecorder.seenNames, ["market", "shop"], "two lists, by name");
  seedShopSeen("shop", { ...shopDescription(), excluded: 5 });
  Assert.equal(ApiRecorder.seen("shop")?.description.excluded, 5, "a new one replaces it");

  Assert.ok(ApiRecorder.forget("shop"), "forget answers that it removed one");
  Assert.strictEqual(ApiRecorder.seen("shop"), null, "forgotten");
  Assert.deepEqual(ApiRecorder.seenNames, ["market"], "the other stays");
  Assert.ok(!ApiRecorder.forget("shop"), "forgetting again removes nothing");
  Assert.deepEqual(told, ["shop", "market", "shop", "shop"], "told of each change, not more");
  remove();
  ApiRecorder.forget("market");
  Assert.equal(told.length, 4, "a removed listener is not told");
  await SpecialPowers.popPrefEnv();
});

addShopTask(async function a_bad_seed_is_refused() {
  await setMcp(true);
  Assert.throws(
    () => ApiRecorder.setSeenForTests("Shop!", shopDescription()),
    /name/,
    "a name a service cannot have",
  );
  Assert.throws(
    () => ApiRecorder.setSeenForTests("shop", { ...shopDescription(), site: "localhost" }),
    /site/,
    "a description readDescription refuses",
  );
  Assert.deepEqual(ApiRecorder.seenNames, [], "nothing was seeded");
  await SpecialPowers.popPrefEnv();
});

addShopTask(async function a_seen_list_stays_in_view_with_mcp_off() {
  await setMcp(true);
  seedShopSeen("shop");
  await setMcp(false);
  Assert.deepEqual(ApiRecorder.seenNames, ["shop"], "the list is still named");
  Assert.ok(ApiRecorder.seen("shop"), "MCP off leaves a stopped recording's list in view");
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});

/**
 * Every file under `dir` whose bytes hold `marker`, by path; files over 64 MB are skipped.
 * @param {string} dir @param {string} marker
 * @returns {Promise<string[]>}
 */
async function filesHolding(dir, marker) {
  /** @type {string[]} */
  const found = [];
  const decoder = new TextDecoder("latin1");
  /** @param {string} path */
  const walk = async (path) => {
    let info;
    try {
      info = await IOUtils.stat(path);
    } catch {
      return; // gone while the walk ran (a journal, a lock)
    }
    if (info.type === "directory") {
      for (const child of await IOUtils.getChildren(path)) await walk(child);
      return;
    }
    if ((info.size ?? 0) > 64 * 1024 * 1024) return;
    try {
      if (decoder.decode(await IOUtils.read(path)).includes(marker)) found.push(path);
    } catch {
      // A file another thread holds open exclusively; nothing Vimma writes is held so.
    }
  };
  await walk(dir);
  return found;
}

addShopTask(async function a_seen_list_reaches_no_file_but_its_waiting_file() {
  await setMcp(true);
  const marker = "seenmarker_7f3a9c";
  seedShopSeen("markershop", shopDescription({ marker }));
  Assert.ok(
    JSON.stringify(ApiRecorder.seen("markershop")).includes(marker),
    "the list holds the marker in memory",
  );
  Assert.ok(
    !(Services.console.getMessageArray() ?? []).some((m) => m.message?.includes(marker)),
    "nothing in the browser console",
  );
  // What is written at quit or on a timer, written now.
  Services.prefs.savePrefFile(null);
  const { SessionSaver } = ChromeUtils.importESModule(
    "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
  );
  await SessionSaver.run();
  await ApiRecorder.saved();

  const profile = PathUtils.profileDir;
  const waiting = PathUtils.join(profile, "vimma", "api-recordings", "markershop.json");
  // The control: the walk finds a marker that is in a file.
  const control = PathUtils.join(profile, "record-seen-control.txt");
  await IOUtils.writeUTF8(control, "controlmarker_2b8e");
  Assert.deepEqual(await filesHolding(profile, "controlmarker_2b8e"), [control], "the walk works");
  await IOUtils.remove(control);
  Assert.deepEqual(
    await filesHolding(profile, marker),
    [waiting],
    "in the profile folder, only its waiting file",
  );
  const { ConfigHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
  );
  const configDir = PathUtils.parent(ConfigHost.configFile) ?? "";
  if (configDir && !configDir.startsWith(profile) && (await IOUtils.exists(configDir))) {
    Assert.deepEqual(
      await filesHolding(configDir, marker),
      [],
      "nothing in the folder of config.toml",
    );
  }
  await SpecialPowers.popPrefEnv();
});
