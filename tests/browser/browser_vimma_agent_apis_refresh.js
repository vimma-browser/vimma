/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 10, "Managing services from Vimma", behaviour 65 and
// decision 56. `:api refresh <name>` ends in a notice that says what it found among the
// operations in force (`pets: unchanged`, `pets: 2 new, 1 gone`) or why it failed; a refresh that
// fails, the user's or the daily revalidation, keeps the last good index in force and in the
// cache, and the service's row says `description unreachable since <time>` until a refresh
// succeeds. `:api refresh` with no name refreshes every kept service, each with its notice.

"use strict";

/* global focusContent -- from head.js */
/* global apisFolder, writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = `${DIR}file_vimma_agent_apis.sjs`;
const BASE = "https://petstore3.swagger.io/api/v3";
const NOTICE_ID = "vimma-notice";
const LIST_ID = "vimma-api-list";

// The agent APIs' request principal keeps session-only denies (api-net.mjs); none outlives the
// file, as the harness checks.
registerCleanupFunction(() => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
/**
 * This window's notice history, which `:messages` lists, oldest first. It keeps the last 50
 * (NOTICE_HISTORY), so an earlier file of a full run can leave it full; withApis empties it, so
 * that a count of new notices grows.
 */
const hostNotice = () =>
  /** @type {{ notice: { history: { text: string }[] } }} */ (VimmaHost._state(window)).notice;
/** What `:messages` lists: this window's notices, oldest first. */
const notices = () =>
  /** @type {{ notice: { history: { text: string }[] } }} */ (
    VimmaHost._state(window)
  ).notice.history.map((n) => n.text);

/** @param {string} name @param {string} spec @param {string} [more] */
const entry = (name, spec, more = "") =>
  `[api.${name}]\nspec = ${JSON.stringify(spec)}\nbase = "${BASE}"\n${more}`;

/** How many descriptions the fixture served (file_vimma_agent_apis.sjs `count`). */
async function served() {
  const r = await fetch(`${SJS}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json());
}

/** `flip`'s version from now on: 1, 2 or down (file_vimma_agent_apis.sjs). */
const flip = (/** @type {string} */ version) =>
  fetch(`${SJS}?flip=${version}`, { cache: "no-store" });

/**
 * A throwaway config folder with the services of `apis` (head_vimma_apis.js), in force for
 * `task` with the feature on; the cache, the failures and the fixture's state are emptied before
 * and after. The 2 s poll is held off, as in browser_vimma_agent_apis.js.
 * @param {string} apis
 * @param {(paths: { dir: string, apis: string }) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-refresh");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SJS}?reset`, { cache: "no-store" });
  hostNotice().history = [];
  try {
    await ConfigHost.reload();
    await task({ dir, apis: apisFolder(dir) });
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await fetch(`${SJS}?reset`, { cache: "no-store" });
    await IOUtils.remove(dir, { recursive: true });
  }
}

/**
 * `:line` Enter in the selected page, in normal mode, with the notice emptied first.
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
  EventUtils.synthesizeKey("KEY_Enter");
}

/** The detail line of `name`'s row in `:api`, read from the open list, which is then closed. */
async function rowOf(/** @type {string} */ name) {
  const list = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(LIST_ID));
  await runCommand("api");
  /** @returns {Element | undefined} */
  const row = () =>
    [...(list()?.querySelectorAll('[role="option"]') ?? [])].find(
      (r) => r.querySelector(".vimma-picker-title")?.textContent === name,
    );
  await until(() => list()?.open && row(), `:api lists ${name}`);
  const text = row()?.querySelector(".vimma-picker-host")?.textContent ?? "";
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !list()?.open, "the list closes");
  return text;
}

/** The operation ids of the cached index of the only service, read from the file. */
async function cachedIds() {
  const [file] = await IOUtils.getChildren(ApiHost.cacheDir);
  const cached = await IOUtils.readJSON(/** @type {string} */ (file));
  return cached.index.operations.map((/** @type {{ id: string }} */ o) => o.id).sort();
}

// Behaviour 65, decision 56: a refresh says what it found; one that fails keeps the index in
// force and in the cache, and the row says since when until a refresh succeeds; the daily
// revalidation's failure marks the row too, with no notice.
add_task(async function a_failed_refresh_keeps_the_index_and_marks_the_row() {
  await withApis(entry("pets", `${SJS}?flip`), async () => {
    Assert.equal((await ApiHost.refresh("pets")).text, "pets: 3 operations", "a first index");
    await runCommand("api refresh pets");
    await until(() => noticeText() === "pets: unchanged", "the same description is unchanged");

    await flip("down");
    await runCommand("api refresh pets");
    await until(
      () =>
        noticeText() === "pets: description unreachable (the description's server answered 503)",
      "a failed refresh says why",
    );
    const got = await ApiHost.index("pets");
    Assert.ok(!("error" in got), "the last good index stays in force");
    Assert.equal("index" in got && got.index.operations.length, 3, "with its operations");
    Assert.deepEqual(
      await cachedIds(),
      ["deletePet", "getInventory", "getPetById"],
      "and in the cache",
    );
    const marked = await rowOf("pets");
    Assert.stringMatches(
      marked,
      /^https:\/\/petstore3\.swagger\.io\/api\/v3 · description unreachable since \d\d:\d\d · no token · write on · 3 operations · /,
      "the row says since when",
    );
    Assert.ok(!marked.includes("503"), "the reason is the notice's, not the row's");
    // An index served from the cache, as an agent's call has it, leaves the mark.
    ApiHost.forgetMemoryForTests();
    Assert.ok("index" in (await ApiHost.index("pets")));
    Assert.stringContains(await rowOf("pets"), "description unreachable since");

    await flip("2");
    await runCommand("api refresh pets");
    await until(() => noticeText() === "pets: 2 new, 1 gone", "what the new version changed");
    Assert.deepEqual(
      await cachedIds(),
      ["addPet", "findPetsByStatus", "getInventory", "getPetById"],
      "the new index is cached",
    );
    Assert.ok(!(await rowOf("pets")).includes("unreachable"), "a refresh that worked clears it");

    // The daily revalidation: a day-old index whose description is down still serves, marks the
    // row, and says nothing.
    await flip("down");
    const [file] = await IOUtils.getChildren(ApiHost.cacheDir);
    const cached = await IOUtils.readJSON(/** @type {string} */ (file));
    cached.checked = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await IOUtils.writeJSON(/** @type {string} */ (file), cached);
    ApiHost.forgetMemoryForTests();
    const said = notices().length;
    const daily = await ApiHost.index("pets");
    Assert.equal("index" in daily && daily.index.operations.length, 4, "the old index serves");
    Assert.stringContains(await rowOf("pets"), "description unreachable since");
    Assert.equal(notices().length, said, "the daily revalidation shows no notice");
    // P12: while the server fails, an agent's next calls do not download it again each time.
    const tried = (await served()).count;
    ApiHost.forgetMemoryForTests();
    Assert.ok("index" in (await ApiHost.index("pets")), "the old index still serves");
    Assert.equal((await served()).count, tried, "no second download within minutes");
    Assert.stringContains(await rowOf("pets"), "description unreachable since");
  });
});

// Behaviour 65 and decision 27: a description file beside the service file is the user's own, so
// one that no longer converts leaves no index in force, and its row says why with no count.
add_task(async function a_broken_description_file_keeps_no_index_and_says_so() {
  await withApis(entry("pets", "pets.json"), async ({ apis }) => {
    const description = await (await fetch(`${SJS}?ok`, { cache: "no-store" })).text();
    await IOUtils.writeUTF8(PathUtils.join(apis, "pets.json"), description);
    Assert.equal((await ApiHost.refresh("pets")).text, "pets: 3 operations");
    await IOUtils.writeUTF8(PathUtils.join(apis, "pets.json"), "openapi: 3.0.3\n");
    Assert.stringContains((await ApiHost.refresh("pets")).text, "pets: description unreachable (");
    Assert.ok("error" in (await ApiHost.index("pets")), "no index is in force");
    const row = await rowOf("pets");
    Assert.ok(!row.includes("unreachable since"), `no last good index is claimed: ${row}`);
    Assert.ok(!row.includes("3 operations"), "nor its count");
    Assert.stringContains(row, "not indexed yet");
  });
});

// Behaviour 65: `:api refresh` with no name refreshes every kept service that is on, one after
// the other, and each ends in its own notice, which `:messages` keeps.
add_task(async function api_refresh_without_a_name_refreshes_all_and_each_ends_in_a_notice() {
  const three = [
    entry("alpha", `${SJS}?flip`),
    entry("beta", `${SJS}?ok`, 'only = ["pet"]\n'),
    entry("gamma", `${SJS}?missing`),
    // Behaviour 58: a service that is off downloads nothing, and is left out.
    entry("delta", `${SJS}?ok`, "enabled = false\n"),
  ].join("\n");
  await withApis(three, async () => {
    await ApiHost.refresh("alpha");
    await flip("2");
    const before = notices().length;
    const asked = (await served()).count;
    await runCommand("api refresh");
    await until(() => notices().length >= before + 4, "a notice for each service");
    Assert.deepEqual(notices().slice(before), [
      "api: refreshing 3 services…",
      "alpha: 2 new, 1 gone",
      "beta: 2 operations (of 3; only)",
      "gamma: description unreachable (the description's server answered 404)",
    ]);
    Assert.equal((await served()).count, asked + 3, "one download each, none for delta");
  });
  await withApis("", async () => {
    await runCommand("api refresh");
    await until(
      () => noticeText() === "api: no service to refresh (:api lists them)",
      "with no service, nothing to refresh",
    );
  });
});
