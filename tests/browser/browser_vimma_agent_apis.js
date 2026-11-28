/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 3 (the host). With vimma.feature.agent_apis on,
// apis.toml beside config.toml is read and polled, a file with an error keeps the last good
// services and shows the error with its line, `:api` lists the services in about:vimma, and
// `:api refresh <name>` downloads the description in a worker, converts it and caches the
// compiled index in the profile, keyed by the spec address and the converter's version. The
// download is https only, follows no redirect, stops at a byte limit and a time limit, and
// refuses a local address before any request. With the feature off nothing is read or
// downloaded and `:api` does not exist.

"use strict";

/* global focusContent -- from head.js */
/* global ChromeWorker -- a chrome window's global */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { runApi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/api-ops.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = `${DIR}file_vimma_agent_apis.sjs`;
const NOTICE_ID = "vimma-notice";
const BASE = "https://petstore3.swagger.io/api/v3";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
/** @param {Window} [win] */
const noticeText = (win = window) => win.document.getElementById(NOTICE_ID)?.textContent ?? "";

/** @param {string} name @param {string} spec @param {string} [more] */
const entry = (name, spec, more = "") =>
  `[api.${name}]\nspec = ${JSON.stringify(spec)}\nbase = "${BASE}"\n${more}`;

/** The fixture's counters: descriptions asked for, the last If-None-Match, a cookie seen. */
async function served() {
  const r = await fetch(`${SJS}?count`, { cache: "no-store" });
  return /** @type {{ count: number, ifNoneMatch: string, cookie: boolean }} */ (await r.json());
}

/**
 * `:line` Enter in `win`'s selected page, in normal mode.
 * @param {string} line
 * @param {BrowserWindow} [win]
 */
async function runCommand(line, win = window) {
  const browser = win.gBrowser.selectedBrowser;
  await until(() => !browser.webProgress?.isLoadingDocument, "the selected page has loaded");
  if (win === window) await focusContent(browser);
  else await SimpleTest.promiseFocus(browser);
  const el = win.document.getElementById(NOTICE_ID);
  if (el) el.textContent = "";
  EventUtils.synthesizeKey(":", { shiftKey: true }, win);
  EventUtils.sendString(line, win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
}

/**
 * A throwaway config folder with config.toml and, when given, apis.toml, in force for `task`
 * with the feature `on` or off; the cache and the memory are emptied before and after.
 * @param {{ apis?: string | null, on?: boolean }} files
 * @param {(paths: { dir: string, apis: string }) => Promise<void>} task
 */
async function withApis({ apis = null, on = true }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis");
  const paths = { dir, apis: PathUtils.join(dir, "apis.toml") };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  if (apis !== null) await IOUtils.writeUTF8(paths.apis, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, on],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SJS}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(paths);
  } finally {
    ApiHost.limits.maxBytes = null;
    ApiHost.limits.timeoutMs = null;
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

add_task(async function the_feature_off_has_no_command_and_makes_no_request() {
  await withApis({ apis: entry("pets", `${SJS}?ok`), on: false }, async () => {
    Assert.deepEqual(ApiHost.services, [], "apis.toml is not read while the feature is off");
    Assert.equal((await ApiHost.refresh("pets")).text, "no service pets in apis.toml");
    await runCommand("api");
    const error = () =>
      document.querySelector("#vimma-cmdline .vimma-cmdline-error")?.textContent ?? "";
    await until(() => error().startsWith('not a command: "api"'), "the command line says so");
    EventUtils.synthesizeKey("KEY_Escape");
    Assert.deepEqual(
      runApi(window, "", () => {}),
      { text: 'not a command: "api"', error: true },
      "the action refuses too, bound to a key",
    );
    Assert.equal(gBrowser.tabs.length, 1, "no about:vimma tab opened");
    Assert.equal((await served()).count, 0, "no description was downloaded");
  });
});

add_task(async function apis_toml_is_read_and_an_error_keeps_the_last_good_services() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async ({ apis }) => {
    Assert.deepEqual(
      ApiHost.services.map((/** @type {{ name: string }} */ s) => s.name),
      ["pets"],
    );
    Assert.equal(ApiHost.services[0].base, BASE);
    Assert.deepEqual(ApiHost.errors, []);
    await IOUtils.writeUTF8(
      apis,
      `${entry("pets", `${SJS}?ok`)}\n[api.bad]\nspec = "x.json"\nbase = "http://example.com"\n`,
    );
    await ConfigHost.reload();
    Assert.deepEqual(
      ApiHost.services.map((/** @type {{ name: string }} */ s) => s.name),
      ["pets"],
      "the last good services stay in force",
    );
    Assert.equal(ApiHost.errors.length, 1);
    Assert.equal(ApiHost.errors[0].file, "apis.toml");
    Assert.equal(ApiHost.errors[0].line, 7, "the error is at base's line");
    const bar = /** @type {HTMLElement} */ (document.getElementById("vimma-statusbar"));
    await until(() => bar.textContent?.includes("apis.toml:7"), "the status bar shows it");
    await IOUtils.remove(apis);
    await ConfigHost.reload();
    Assert.deepEqual(ApiHost.services, [], "a removed file has no services");
    Assert.deepEqual(ApiHost.errors, []);
    Assert.equal((await served()).count, 0, "reading the file downloads nothing");
  });
});

add_task(async function refresh_downloads_converts_and_caches_the_index() {
  await withApis({ apis: entry("pets", `${SJS}?ok`, 'only = ["pet"]\n') }, async () => {
    const before = await ApiHost.list();
    Assert.equal(before[0].operations, null, "not downloaded before the first use");
    Assert.equal((await served()).count, 0, "listing downloads nothing");

    // A cookie the description's host would get from a request that sends one.
    const added = /** @type {{ result: number }} */ (
      Services.cookies.add(
        "example.com",
        "/",
        "vimma_agent_apis",
        "1",
        true,
        false,
        true,
        Date.now() + 60 * 60 * 1000,
        {},
        Ci.nsICookie.SAMESITE_NONE,
        Ci.nsICookie.SCHEME_HTTPS,
      )
    );
    Assert.equal(added.result, Ci.nsICookieValidation.eOK, "the cookie is stored");
    try {
      await fetch(`${SJS}?ok`, { cache: "no-store", credentials: "include" });
      Assert.ok((await served()).cookie, "a request with credentials carries it");
      await fetch(`${SJS}?reset`, { cache: "no-store" });
      Assert.equal((await ApiHost.refresh("pets")).text, "api pets: 2 operations (of 3; only)");
    } finally {
      Services.cookies.remove("example.com", "vimma_agent_apis", "/", {});
    }
    const fixture = await served();
    Assert.equal(fixture.count, 1);
    Assert.ok(!fixture.cookie, "the download carries no cookie");
    const rows = await ApiHost.list();
    Assert.equal(rows[0].operations, "2 operations (of 3; only)");
    Assert.equal(rows[0].error, null);

    const files = await IOUtils.getChildren(ApiHost.cacheDir);
    Assert.equal(files.length, 1, "one cached index");
    Assert.ok(/[0-9a-f]{64}\.json$/.test(files[0]), "named by a hash of its key");
    const cached = await IOUtils.readJSON(files[0]);
    Assert.ok(cached.key.endsWith(` url ${SJS}?ok`), "keyed by the spec address");
    Assert.equal(cached.etag, '"fixture-v1"');
    Assert.equal(cached.index.operations.length, 3, "the whole index, before only");
    Assert.ok(!("paths" in cached) && !("paths" in cached.index), "not the description");

    // A new session: the index comes from the cache, without a request.
    ApiHost.forgetMemoryForTests();
    const got = await ApiHost.index("pets");
    Assert.ok("index" in got, "the cached index loads");
    Assert.equal(got.index.operations.length, 2, "only applies to the cached index");
    Assert.equal((await served()).count, 1, "no request for a fresh cached index");
  });
});

add_task(async function a_stale_index_is_revalidated_with_its_etag() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async () => {
    await ApiHost.refresh("pets");
    const [file] = await IOUtils.getChildren(ApiHost.cacheDir);
    const cached = await IOUtils.readJSON(file);
    cached.checked = Date.now() - 2 * 24 * 60 * 60 * 1000;
    await IOUtils.writeJSON(file, cached);
    ApiHost.forgetMemoryForTests();
    const got = await ApiHost.index("pets");
    Assert.ok("index" in got);
    const fixture = await served();
    Assert.equal(fixture.count, 2, "a day-old index is checked again");
    Assert.equal(fixture.ifNoneMatch, '"fixture-v1"', "with its ETag");
    const after = await IOUtils.readJSON(file);
    Assert.greater(after.checked, cached.checked, "a 304 renews the check time");
    Assert.equal(after.index.operations.length, 3, "and keeps the index");
  });
});

add_task(async function a_redirect_is_not_followed() {
  await withApis({ apis: entry("pets", `${SJS}?redirect`) }, async () => {
    const said = (await ApiHost.refresh("pets")).text;
    Assert.stringContains(said, "redirect");
    Assert.equal((await served()).count, 1, "the redirect's target was never asked for");
    const rows = await ApiHost.list();
    Assert.equal(rows[0].operations, null);
    Assert.stringContains(rows[0].error ?? "", "redirect");
    Assert.deepEqual(await IOUtils.getChildren(ApiHost.cacheDir).catch(() => []), []);
  });
});

add_task(async function a_description_over_the_byte_limit_is_stopped() {
  await withApis({ apis: entry("pets", `${SJS}?big`) }, async () => {
    ApiHost.limits.maxBytes = 16 * 1024;
    const said = (await ApiHost.refresh("pets")).text;
    Assert.stringContains(said, "larger than");
    Assert.deepEqual(await IOUtils.getChildren(ApiHost.cacheDir).catch(() => []), []);
  });
});

add_task(async function a_download_that_takes_too_long_is_stopped() {
  await withApis({ apis: entry("pets", `${SJS}?slow`) }, async () => {
    ApiHost.limits.timeoutMs = 300;
    const started = Date.now();
    const said = (await ApiHost.refresh("pets")).text;
    Assert.stringContains(said, "took longer than");
    Assert.less(Date.now() - started, 2500, "stopped at the limit, not at the answer");
  });
});

add_task(async function a_yaml_or_missing_description_says_why() {
  await withApis(
    { apis: `${entry("yml", `${SJS}?yaml`)}\n${entry("gone", `${SJS}?missing`)}` },
    async () => {
      Assert.stringContains((await ApiHost.refresh("yml")).text, "YAML is not supported");
      Assert.stringContains((await ApiHost.refresh("gone")).text, "404");
    },
  );
});

add_task(async function a_local_spec_address_is_refused_before_any_request() {
  await withApis({ apis: entry("loop", "https://127.0.0.1:8888/openapi.json") }, async () => {
    const said = (await ApiHost.refresh("loop")).text;
    Assert.stringContains(said, "local address or name");
    Assert.stringContains((await ApiHost.list())[0].error ?? "", "local address or name");
  });
});

/**
 * A job posted straight to the index worker, and its answer (an error event answers as one).
 * @param {unknown} job @param {Transferable[]} [transfer]
 * @returns {Promise<{ index?: { operations: unknown[] }, error?: string }>}
 */
function askWorker(job, transfer = []) {
  return new Promise((resolve) => {
    const worker = new ChromeWorker(
      "chrome://browser/content/vimma/services/api-index-worker.mjs",
      { type: "module" },
    );
    /** @param {{ index?: { operations: unknown[] }, error?: string }} r */
    const done = (r) => {
      worker.terminate();
      resolve(r);
    };
    worker.onmessage = (/** @type {MessageEvent} */ e) => done(e.data);
    worker.onerror = (/** @type {Event} */ e) => {
      e.preventDefault();
      done({ error: "the worker threw" });
    };
    worker.postMessage(job, transfer);
  });
}

add_task(async function the_index_worker_converts_bytes_and_makes_no_request() {
  await withApis({}, async ({ dir }) => {
    const description = await (await fetch(`${SJS}?ok`, { cache: "no-store" })).text();
    await fetch(`${SJS}?reset`, { cache: "no-store" });
    const file = PathUtils.join(dir, "pets.json");
    await IOUtils.writeUTF8(file, description);

    const byUrl = await askWorker({ url: `${SJS}?ok`, etag: null, maxBytes: 1 << 20 });
    Assert.ok(!("index" in byUrl) && "error" in byUrl, "a job naming an address is refused");
    Assert.equal((await served()).count, 0, "and the worker downloads nothing");
    const byPath = await askWorker({ path: file, maxBytes: 1 << 20 });
    Assert.ok(!("index" in byPath) && "error" in byPath, "a job naming a file is refused");
    for (const odd of [null, "bytes", 7, {}, { bytes: "not a buffer" }]) {
      Assert.ok("error" in (await askWorker(odd)), `${JSON.stringify(odd)} is refused`);
    }

    const bytes = new TextEncoder().encode(description).buffer;
    const got = await askWorker({ bytes }, [bytes]);
    Assert.equal(got.index?.operations.length, 3, "the description's bytes are converted");
    const latin = new Uint8Array([0xff, 0xfe, 0x7b]).buffer;
    Assert.equal(
      (await askWorker({ bytes: latin }, [latin])).error,
      "the description is not UTF-8 text",
    );
  });
});

add_task(async function a_file_spec_beside_apis_toml_is_read_and_converted() {
  await withApis({ apis: entry("pets", "pets.json") }, async ({ dir }) => {
    const description = await (await fetch(`${SJS}?ok`, { cache: "no-store" })).text();
    await IOUtils.writeUTF8(PathUtils.join(dir, "pets.json"), description);
    Assert.equal((await ApiHost.refresh("pets")).text, "api pets: 3 operations");
    await IOUtils.writeUTF8(PathUtils.join(dir, "pets.json"), "openapi: 3.0.3\n");
    ApiHost.forgetMemoryForTests();
    const got = await ApiHost.index("pets");
    Assert.ok("error" in got, "a changed file is converted again");
  });
});

add_task(async function api_lists_services_operations_and_errors_in_about_vimma() {
  const text = `${entry("pets", `${SJS}?ok`, "proposed = true\n")}\n${entry("later", `${SJS}?yaml`)}`;
  await withApis({ apis: text }, async ({ apis }) => {
    await ApiHost.refresh("pets");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, "about:vimma#apis", true);
    await runCommand("api");
    const tab = await opened;
    const doc = () => /** @type {Document} */ (tab.linkedBrowser.contentDocument);
    await until(() => doc().querySelector("#apis tbody tr"), "the services are listed");
    const rows = [...doc().querySelectorAll("#apis tbody tr")].map((r) =>
      [...r.querySelectorAll("td")].map((td) => td.textContent),
    );
    Assert.equal(rows.length, 2);
    Assert.equal(rows[0][0], "pets (proposed)");
    Assert.equal(rows[0][1], BASE);
    Assert.equal(rows[0][2], "none");
    Assert.equal(rows[0][3], "3 operations");
    Assert.equal(rows[0][4], "apis.toml:1");
    Assert.equal(rows[1][3], "not downloaded yet (:api refresh later)");

    await IOUtils.writeUTF8(apis, `${text}\n[api.Bad]\n`);
    await ConfigHost.reload();
    doc().getElementById("refresh")?.click();
    await until(() => doc().querySelector("#apis li.error"), "the error is shown");
    Assert.stringContains(doc().querySelector("#apis li.error")?.textContent ?? "", "apis.toml:10");
    Assert.equal(doc().querySelectorAll("#apis tbody tr").length, 2, "the last good services");
    BrowserTestUtils.removeTab(tab);

    await runCommand("api refresh nope");
    await until(() => noticeText().includes("no service nope"), "an unknown name is said");
  });
});

add_task(async function api_lists_nothing_in_a_private_window() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async () => {
    const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      await runCommand("api", win);
      await until(
        () => noticeText(win).includes("private window"),
        "the private window has no APIs",
      );
      Assert.equal(win.gBrowser.tabs.length, 1, "nothing opened");
      await runCommand("api refresh pets", win);
      await until(() => noticeText(win).includes("private window"), "nor a refresh");
      Assert.equal((await served()).count, 0);
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  });
});

add_task(async function a_removed_service_leaves_no_cached_index() {
  const two = `${entry("pets", `${SJS}?ok`)}\n${entry("file", "pets.json")}`;
  await withApis({ apis: two }, async ({ dir, apis }) => {
    const description = await (await fetch(`${SJS}?ok`, { cache: "no-store" })).text();
    await IOUtils.writeUTF8(PathUtils.join(dir, "pets.json"), description);
    await ApiHost.refresh("pets");
    await ApiHost.refresh("file");
    Assert.equal((await IOUtils.getChildren(ApiHost.cacheDir)).length, 2);
    await IOUtils.writeUTF8(apis, entry("pets", `${SJS}?ok`));
    await ConfigHost.reload();
    await until(
      async () => (await IOUtils.getChildren(ApiHost.cacheDir)).length === 1,
      "the removed service's index is deleted",
    );
    const [kept] = await IOUtils.getChildren(ApiHost.cacheDir);
    Assert.ok((await IOUtils.readJSON(kept)).key.endsWith(`${SJS}?ok`), "the other one stays");

    await SpecialPowers.pushPrefEnv({ set: [[AGENT_APIS_PREF, false]] });
    await ConfigHost.reload();
    Assert.deepEqual(
      await ApiHost.index("pets"),
      { error: "agent APIs are off (vimma.feature.agent_apis)" },
      "nothing is fetched with the feature off",
    );
    await until(
      async () => !(await IOUtils.exists(ApiHost.cacheDir)),
      "turning the feature off empties the cache",
    );
    await SpecialPowers.popPrefEnv();
  });
});

add_task(async function index_refuses_while_the_feature_is_off_before_the_next_read() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async () => {
    await SpecialPowers.pushPrefEnv({ set: [[AGENT_APIS_PREF, false]] });
    // No poll yet: the services read with the feature on are still held.
    const got = await ApiHost.index("pets");
    Assert.ok("error" in got && got.error.includes("off"), "refused at once");
    Assert.equal((await served()).count, 0, "no request");
    await SpecialPowers.popPrefEnv();
  });
});
