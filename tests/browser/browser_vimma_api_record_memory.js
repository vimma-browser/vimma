/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 10, 13 and 14, decision 5, and docs/security/
// 23-recorded-apis.md RA5 and RA6, 09-privacy-defaults.md P13. A recording keeps no value: after
// a stop, no value the traffic carried (a cookie, a query, a body, a header, a reply) is in the
// seen list, the browser console or `:mcp log`, and no value of a script's request is in the
// profile folder, its waiting file included, or the folder of config.toml.

"use strict";

/* global installShop, signInShop, openShop, shopCall, addShopTask, shopAgentContainer,
   withShopRecording, startShopRecording, untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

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

addShopTask(async function no_value_of_the_traffic_is_kept() {
  await installShop();
  // The session cookie and the session's reply carry the user's name.
  const user = "rawuser-5d81c";
  await signInShop(shopAgentContainer(), user);
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    const query = "rawquery-9e2a4";
    const lang = "rawlang-b7f03";
    await shopCall(shop, "search", [query]);
    await shopCall(shop, "product", [7, lang]);
    // A second language for the same read, so that lang is no value the site sends every time:
    // decision 61 keeps an edition's value, such as a language, from a single request.
    await shopCall(shop, "product", [8, "fi"]);
    // The session's one-use token goes out again as a header value.
    Assert.equal((await shopCall(shop, "favourite", [3])).status, 200, "a favourite");
    await shopCall(shop, "basket");
    await until(() => (ApiRecorder.status()?.count ?? 0) >= 5, "five operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();

    const markers = [user, query, lang, "Oat drink", "Blueberries"];
    const text = JSON.stringify(seen);
    for (const marker of markers) {
      Assert.ok(!text.includes(marker), `the seen list holds no ${marker}`);
    }
    Assert.ok(text.includes("csrfToken"), "it holds the names: the walk below is not empty");
    const consoleText = (Services.console.getMessageArray() ?? []).map((m) => m.message).join("\n");
    const logText = JSON.stringify(AgentGate.log);
    for (const marker of markers.slice(0, 3)) {
      Assert.ok(!consoleText.includes(marker), `nothing in the browser console: ${marker}`);
      Assert.ok(!logText.includes(marker), `nothing in :mcp log: ${marker}`);
    }

    // What is written at quit or on a timer, written now.
    Services.prefs.savePrefFile(null);
    const { SessionSaver } = ChromeUtils.importESModule(
      "moz-src:///browser/components/sessionstore/SessionSaver.sys.mjs",
    );
    await SessionSaver.run();
    // The seen list's waiting file (decision 64) is in the walk too.
    await ApiRecorder.saved();
    Assert.ok(
      await IOUtils.exists(
        PathUtils.join(PathUtils.profileDir, "vimma", "api-recordings", "shop.json"),
      ),
      "the seen list waits in the profile",
    );
    const profile = PathUtils.profileDir;
    const control = PathUtils.join(profile, "record-memory-control.txt");
    await IOUtils.writeUTF8(control, "controlmarker_4c1e");
    Assert.deepEqual(await filesHolding(profile, "controlmarker_4c1e"), [control], "the walk");
    await IOUtils.remove(control);
    // Not the user's name: the test's own load of the sign-in page put it in history.
    for (const marker of [query, lang]) {
      Assert.deepEqual(await filesHolding(profile, marker), [], `not in the profile: ${marker}`);
      Assert.deepEqual(await filesHolding(dir, marker), [], `not by config.toml: ${marker}`);
    }
  });
});
