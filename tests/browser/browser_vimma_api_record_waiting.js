/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md behaviour 14 and decision 67, docs/security/
// 23-recorded-apis.md RA24. A stopped recording that was not kept waits in the profile
// (vimma/api-recordings/<name>.json, mode 0600 in a folder of mode 0700) for 7 days: a restart
// reads it back as the startup does, with its shapes and the values the recording kept; an
// expired or unreadable file is removed instead, and every file at a start with the feature
// off; at most 20 wait; `:api remove <name>` asks
// before it forgets one, and the forget removes its file.

"use strict";

/* global installShop, openShop, shopCall, shopDescription, seedShopSeen, addShopTask,
   withShopRecording, startShopRecording, untilShopStopped, shopPromptText, shopNoticeText,
   typeShopCommand -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);

const DAY = 24 * 60 * 60 * 1000;
const folder = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-recordings");
/** @param {string} name */
const fileOf = (name) => PathUtils.join(folder(), `${name}.json`);
/** @param {string} path */
const mode = async (path) => (await IOUtils.stat(path)).permissions & 0o777;

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

const VALUES = {
  headers: /** @type {[string, string][]} */ ([["X-Edition", "web"]]),
  defaults: /** @type {[string, string | number | boolean][]} */ ([["store", 42]]),
  more: 1,
};

addShopTask(async function a_recording_that_was_not_kept_comes_back_after_a_restart() {
  await withShopRecording("", async () => {
    await installShop();
    const shop = await openShop();
    await startShopRecording(shop);
    await shopCall(shop, "search", ["oat"]);
    await shopCall(shop, "basket");
    await until(() => (ApiRecorder.status()?.count ?? 0) >= 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    await ApiRecorder.saved();

    Assert.ok(await IOUtils.exists(fileOf("shop")), "it waits in the profile");
    Assert.equal(await mode(fileOf("shop")), 0o600, "its file is the user's alone");
    Assert.equal(await mode(folder()), 0o700, "and so is its folder");

    // What the startup does: memory is empty, the folder is read.
    await ApiRecorder.reloadForTests();
    const back = ApiRecorder.seen("shop");
    Assert.ok(back, "the recording is back");
    Assert.ok(back !== seen, "read from the file, not kept in memory");
    Assert.deepEqual(back?.description, seen.description, "with its shapes");
    Assert.deepEqual(back?.constants, seen.constants, "and its kept values");
    Assert.equal(back?.stoppedAt, seen.stoppedAt, "stopped when it stopped");
    Assert.equal(back?.site, "example.com", "on its site");
    Assert.ok(Object.isFrozen(back?.description.operations[0]), "frozen, as a stop leaves it");
    Assert.ok(ApiHost.hasSeen("shop"), "`:api` lists it as recorded, not kept");
  });
});

addShopTask(async function its_values_come_back_and_a_forget_removes_its_file() {
  await withShopRecording("", async () => {
    seedShopSeen("shop", shopDescription(), VALUES);
    await ApiRecorder.saved();
    await ApiRecorder.reloadForTests();
    Assert.deepEqual(ApiRecorder.seen("shop")?.constants, VALUES, "the values it kept");

    seedShopSeen("shop", { ...shopDescription(), excluded: 5 });
    await ApiRecorder.saved();
    await ApiRecorder.reloadForTests();
    Assert.equal(ApiRecorder.seen("shop")?.description.excluded, 5, "a new one replaced it");

    Assert.ok(ApiRecorder.forget("shop"), "forgotten");
    await ApiRecorder.saved();
    Assert.ok(!(await IOUtils.exists(fileOf("shop"))), "its file is gone");
    await ApiRecorder.reloadForTests();
    Assert.strictEqual(ApiRecorder.seen("shop"), null, "and a restart does not bring it back");
  });
});

addShopTask(async function an_expired_or_unreadable_file_is_removed_at_the_start() {
  await withShopRecording("", async () => {
    seedShopSeen("old");
    seedShopSeen("recent", shopDescription(), undefined, { stoppedAt: Date.now() - 6 * DAY });
    await ApiRecorder.saved();
    // Stopped 8 days ago, as a file left by an earlier session reads.
    const old = JSON.parse(await IOUtils.readUTF8(fileOf("old")));
    await IOUtils.writeUTF8(
      fileOf("old"),
      JSON.stringify({ ...old, stoppedAt: Date.now() - 8 * DAY }),
    );
    await IOUtils.writeUTF8(fileOf("broken"), "{ not json");
    const other = PathUtils.join(folder(), "notes.txt");
    await IOUtils.writeUTF8(other, "the user's own");

    await ApiRecorder.reloadForTests();
    Assert.deepEqual(ApiRecorder.seenNames, ["recent"], "only the one within 7 days");
    Assert.ok(!(await IOUtils.exists(fileOf("old"))), "the expired file is removed");
    Assert.ok(!(await IOUtils.exists(fileOf("broken"))), "the unreadable one too");
    Assert.ok(await IOUtils.exists(other), "a file of another kind is left alone");
    await IOUtils.remove(other);
    ApiRecorder.forget("recent");
    await ApiRecorder.saved();
  });
});

addShopTask(async function at_most_twenty_wait_and_a_newer_stop_drops_the_oldest() {
  await withShopRecording("", async () => {
    const now = Date.now();
    for (let i = 0; i < 21; i++) {
      seedShopSeen(`shop${i}`, shopDescription(), undefined, {
        stoppedAt: now - (21 - i) * 1000,
      });
    }
    await ApiRecorder.saved();
    Assert.equal(ApiRecorder.seenNames.length, 20, "twenty wait");
    Assert.ok(!ApiRecorder.seen("shop0"), "the oldest went");
    Assert.ok(!(await IOUtils.exists(fileOf("shop0"))), "with its file");
    await ApiRecorder.reloadForTests();
    Assert.equal(ApiRecorder.seenNames.length, 20, "twenty after a restart");
  });
});

addShopTask(async function api_remove_asks_before_it_forgets_a_recording() {
  await withShopRecording("", async () => {
    await installShop();
    seedShopSeen("shop");
    await ApiRecorder.saved();
    const operations = shopDescription().operations.length;
    await typeShopCommand("api remove shop");
    await until(
      () =>
        shopPromptText().includes(
          `forget the recording shop (${operations} operations, not kept)? ` +
            "it cannot be brought back y/N",
        ),
      "it asks",
    );
    EventUtils.synthesizeKey("n", {});
    await until(() => shopNoticeText().includes("shop: nothing forgotten"), "n says so");
    Assert.ok(ApiRecorder.seen("shop"), "n keeps it");
    Assert.ok(await IOUtils.exists(fileOf("shop")), "and its file");

    await typeShopCommand("api remove shop");
    await until(() => shopPromptText().includes("forget the recording shop"), "it asks again");
    EventUtils.synthesizeKey("y", {});
    await until(() => shopNoticeText().includes("shop: recording forgotten"), "y says so");
    Assert.strictEqual(ApiRecorder.seen("shop"), null, "y forgets it");
    await ApiRecorder.saved();
    Assert.ok(!(await IOUtils.exists(fileOf("shop"))), "and removes its file");
  });
});

addShopTask(async function a_start_with_the_feature_off_removes_the_waiting_files() {
  await withShopRecording("", async () => {
    seedShopSeen("shop");
    await ApiRecorder.saved();
    Assert.ok(await IOUtils.exists(fileOf("shop")), "it waits");
    await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.api_record", false]] });
    try {
      await ApiRecorder.reloadForTests();
      Assert.ok(!(await IOUtils.exists(fileOf("shop"))), "nothing can show it, so its file goes");
    } finally {
      await SpecialPowers.popPrefEnv();
    }
    Assert.deepEqual(ApiRecorder.seenNames, [], "and it does not come back with the feature");
  });
});
