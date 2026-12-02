/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 3 (the host). With vimma.feature.agent_apis on,
// the service files of apis/ beside config.toml are read and polled (Delivery 9: one file per
// service, written here from `[api.<name>]` tables by head_vimma_apis.js), a file with an error
// shows the error with its line, about:vimma counts the services, and
// `:api refresh <name>` downloads the description in a worker, converts it and caches the
// compiled index in the profile, keyed by the spec address and the converter's version. The
// download is https only, follows no redirect, stops at a byte limit and a time limit, and
// refuses a local address before any request. With the feature off nothing is read or
// downloaded and `:api` does not exist; without a service file nothing is downloaded.
//
// Delivery 8: a page tool on a service's site names its API (behaviour 21).
//
// Delivery 4 (reads without a token): the agent commands `agent-api-find` and `agent-api-call`
// over the control socket's agent role, asked through the gate and run under a grant, rated,
// logged, with the reply shaped and delimited, no redirect followed, and the byte and time
// limits held on the channel. The local-address check at connect time has its own file,
// browser_vimma_agent_apis_local.js, since it needs direct connections.

"use strict";

/* global focusContent -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global ChromeWorker -- a chrome window's global */
/* global apisFolder, writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = `${DIR}file_vimma_agent_apis.sjs`;
const NOTICE_ID = "vimma-notice";
const BASE = "https://petstore3.swagger.io/api/v3";
/** The fixture service: its description, and its operations on its own path under DIR. */
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_ENTRY = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;

// The agent APIs' request principal keeps session-only denies (api-net.mjs); none outlives the
// file, as the harness checks.
registerCleanupFunction(async () => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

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
 * A throwaway config folder with config.toml and, when given, the services of `apis` as files
 * of apis/, in force for `task`
 * with the feature `on` or off; the cache and the memory are emptied before and after.
 * The tasks read the folder with ConfigHost.reload(), and the 2 s poll timer is held off: a
 * poll landing while writeApis rewrites the folder would see a service missing and prune its
 * index.
 * @param {{ apis?: string | null, on?: boolean, config?: string }} files  `config`: more of
 *   config.toml
 * @param {(paths: { dir: string, apis: string }) => Promise<void>} task  `apis`: the folder
 */
async function withApis({ apis = null, on = true, config = "" }, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis");
  const paths = { dir, apis: apisFolder(dir) };
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), `schema = 2\n${config}`);
  if (apis !== null) await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      ["vimma.config.pollMs", 600000],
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
    ApiHost.limits.replyBytes = null;
    ApiHost.limits.callTimeoutMs = null;
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

// Behaviour 27, decision 9: without a service file no service is in force and nothing is
// downloaded; `:api` lists nothing.
add_task(async function without_service_files_nothing_is_in_force_or_downloaded() {
  await withApis({}, async () => {
    Assert.deepEqual(ApiHost.services, [], "no service without a service file");
    Assert.deepEqual(ApiHost.errors, [], "and no error: the folder is optional");
    Assert.equal(
      (await ApiHost.refresh("pets")).text,
      "no service pets in apis/ (:api lists them)",
    );
    await runCommand("api");
    const list = () =>
      /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-api-list"));
    // Only the open list: a closed one keeps its last rows until `:api` has read new ones.
    await until(
      () => list()?.open && list()?.textContent?.includes("No APIs added"),
      ":api opens the list, which says none is added",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    Assert.equal((await served()).count, 0, "no description was downloaded");
  });
});

add_task(async function the_feature_off_has_no_command_and_makes_no_request() {
  await withApis({ apis: entry("pets", `${SJS}?ok`), on: false }, async () => {
    Assert.deepEqual(ApiHost.services, [], "apis/ is not read while the feature is off");
    Assert.equal(
      (await ApiHost.refresh("pets")).text,
      "no service pets in apis/ (:api lists them)",
    );
    await runCommand("api");
    const error = () =>
      document.querySelector("#vimma-cmdline .vimma-cmdline-error")?.textContent ?? "";
    await until(() => error().startsWith('not a command: "api"'), "the command line says so");
    EventUtils.synthesizeKey("KEY_Escape");
    Assert.deepEqual(
      runApi(window, "", () => {}),
      { text: 'not a command: "api"', error: true, ms: 5000 },
      "the action refuses too, bound to a key",
    );
    Assert.equal(gBrowser.tabs.length, 1, "no about:vimma tab opened");
    Assert.equal((await served()).count, 0, "no description was downloaded");
  });
});

add_task(async function service_files_are_read_and_an_error_puts_only_its_own_out_of_force() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async ({ dir, apis }) => {
    Assert.deepEqual(
      ApiHost.services.map((/** @type {{ name: string }} */ s) => s.name),
      ["pets"],
    );
    Assert.equal(ApiHost.services[0].base, BASE);
    Assert.deepEqual(ApiHost.errors, []);
    await writeApis(
      dir,
      `${entry("pets", `${SJS}?ok`)}\n[api.bad]\nspec = "x.json"\nbase = "http://example.com"\n`,
    );
    await ConfigHost.reload();
    Assert.deepEqual(
      ApiHost.services.map((/** @type {{ name: string }} */ s) => s.name),
      ["pets"],
      "the good file's service stays in force",
    );
    Assert.equal(ApiHost.errors.length, 1);
    Assert.equal(ApiHost.errors[0].file, "apis/bad.toml");
    Assert.equal(ApiHost.errors[0].line, 2, "the error is at base's line");
    const bar = /** @type {HTMLElement} */ (document.getElementById("vimma-statusbar"));
    await until(() => bar.textContent?.includes("apis/bad.toml:2"), "the status bar shows it");
    await IOUtils.remove(apis, { recursive: true });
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
      Assert.equal((await ApiHost.refresh("pets")).text, "pets: 2 operations (of 3; only)");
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

// Decision 45: a description published only as YAML is read in the index worker, through the
// vendored parser, and indexes as its JSON does; a custom tag is refused there.
add_task(async function a_yaml_description_indexes_and_a_tagged_or_missing_one_says_why() {
  const apis = [
    entry("pets", `${SJS}?ok`),
    entry("yml", `${SJS}?yaml`),
    entry("tagged", `${SJS}?yaml-tag`),
    entry("gone", `${SJS}?missing`),
  ].join("\n");
  await withApis({ apis }, async () => {
    const ids = async (/** @type {string} */ name) => {
      const got = await ApiHost.index(name);
      Assert.ok("index" in got, `${name} indexes: ${"error" in got ? got.error : ""}`);
      return "index" in got ? got.index.operations.map((o) => o.id) : [];
    };
    Assert.deepEqual(await ids("yml"), await ids("pets"), "the YAML indexes as its JSON");
    Assert.deepEqual(await ids("yml"), ["getPetById", "deletePet", "getInventory"]);
    Assert.stringContains((await ApiHost.refresh("tagged")).text, "a YAML tag Vimma does not read");
    Assert.stringContains((await ApiHost.refresh("gone")).text, "404");
  });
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

add_task(async function a_file_spec_beside_the_service_file_is_read_and_converted() {
  await withApis({ apis: entry("pets", "pets.json") }, async ({ apis }) => {
    const description = await (await fetch(`${SJS}?ok`, { cache: "no-store" })).text();
    await IOUtils.writeUTF8(PathUtils.join(apis, "pets.json"), description);
    Assert.equal((await ApiHost.refresh("pets")).text, "pets: 3 operations");
    await IOUtils.writeUTF8(PathUtils.join(apis, "pets.json"), "openapi: 3.0.3\n");
    ApiHost.forgetMemoryForTests();
    const got = await ApiHost.index("pets");
    Assert.ok("error" in got, "a changed file is converted again");
  });
});

// Behaviour 67, decision 58: about:vimma counts the services and the files with an error, and
// names none; `:api` is where they are listed.
add_task(async function about_vimma_counts_services_and_errors() {
  const text = `${entry("pets", `${SJS}?ok`, "proposed = true\n")}\n${entry("later", `${SJS}?yaml`)}`;
  await withApis({ apis: text }, async ({ apis }) => {
    await ApiHost.refresh("pets");
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma#apis");
    const doc = () => /** @type {Document} */ (tab.linkedBrowser.contentDocument);
    const section = () => doc().getElementById("apis")?.textContent ?? "";
    await until(() => section().includes(" kept, "), "the services are counted");
    // The whole section, so that no name or address can be in it.
    Assert.equal(
      section(),
      "APIsServices2 kept, 0 tried, 0 off, 0 files with an error, 0 paused" +
        ":api lists them, with their addresses and files.",
    );

    await IOUtils.writeUTF8(PathUtils.join(apis, "Bad.toml"), "x = 1\n");
    await ConfigHost.reload();
    doc().getElementById("refresh")?.click();
    await until(() => section().includes("1 file with an error"), "the broken file is counted");
    Assert.ok(!section().includes("Bad.toml"), "and not named");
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
      Assert.ok(
        !(
          /** @type {HTMLDialogElement | null} */ (win.document.getElementById("vimma-api-list"))
            ?.open
        ),
        "no list opened",
      );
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
    await IOUtils.writeUTF8(PathUtils.join(apis, "pets.json"), description);
    await ApiHost.refresh("pets");
    await ApiHost.refresh("file");
    Assert.equal((await IOUtils.getChildren(ApiHost.cacheDir)).length, 2);
    await writeApis(dir, entry("pets", `${SJS}?ok`));
    await ConfigHost.reload();
    await until(
      async () => (await IOUtils.getChildren(ApiHost.cacheDir)).length === 1,
      "the removed service's index is deleted",
    );
    const [kept] = await IOUtils.getChildren(ApiHost.cacheDir);
    Assert.ok((await IOUtils.readJSON(kept)).key.endsWith(`${SJS}?ok`), "the other one stays");
    // P12: with the folder gone, no index of the services it held stays.
    await IOUtils.remove(apis, { recursive: true });
    await ConfigHost.reload();
    await until(
      async () => (await IOUtils.getChildren(ApiHost.cacheDir)).length === 0,
      "a removed folder leaves no cached index",
    );
  });
});

// Decision 18: turning the feature off forgets the services and removes the cache.
add_task(async function turning_the_feature_off_empties_the_cache() {
  await withApis({ apis: entry("pets", `${SJS}?ok`) }, async () => {
    await ConfigHost.reload();
    Assert.ok("index" in (await ApiHost.index("pets")), "indexed with the feature on");
    Assert.ok(await IOUtils.exists(ApiHost.cacheDir), "and cached");
    await SpecialPowers.pushPrefEnv({ set: [[AGENT_APIS_PREF, false]] });
    await ConfigHost.reload();
    Assert.deepEqual(ApiHost.services, [], "no service in force");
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

// ---------------------------------------------------------------------------------------------
// Delivery 4: the agent commands.

const agentWs = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);

/** The fixture service's operation requests so far. */
async function calls() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** An agent connection after its hello, with MCP on. */
async function agentClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "api-agent" } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * What `agent-api-find` answers, any of its three kinds, as a test reads it.
 * @typedef {{ services: { name: string, host: string, auth: string, token: boolean,
 *   operations: number | null, proposed: boolean }[], operations: string, count: number,
 *   signature: string }} FindResult
 * @typedef {{ header: string, body: string, status: number, next?: string,
 *   retryAfter?: string, problem?: string }} CallResult
 */

/**
 * `command` with `args`, its question answered `answer`; the response.
 * @template {"agent-api-find" | "agent-api-call"} C
 * @param {Client} c @param {C} command @param {Record<string, unknown>} args
 * @param {GateAnswer} answer
 * @returns {Promise<{ q: AskedQuestion, r: ControlReply<C> }>}
 */
async function asked(c, command, args, answer) {
  const id = c.request(command, args);
  const q = await question();
  AgentGate.answer(q.id, answer);
  return { q, r: await c.response(id) };
}

/**
 * `agent-api-find`, asked and answered; its result in `result` when it ran.
 * @param {Client} c @param {Record<string, unknown>} args
 * @param {GateAnswer} [answer]
 * @returns {Promise<{ q: AskedQuestion, r: ControlReply<"agent-api-find">, result: FindResult }>}
 */
async function findAsked(c, args, answer = { kind: "once" }) {
  const got = await asked(c, "agent-api-find", args, answer);
  return {
    ...got,
    result: /** @type {FindResult} */ (/** @type {unknown} */ (got.r.result ?? {})),
  };
}

/**
 * `agent-api-call`, asked and answered; its result in `result` when it ran.
 * @param {Client} c @param {Record<string, unknown>} args
 * @param {GateAnswer} [answer]
 * @returns {Promise<{ q: AskedQuestion, r: ControlReply<"agent-api-call">, result: CallResult }>}
 */
async function callAsked(c, args, answer = { kind: "once" }) {
  const got = await asked(c, "agent-api-call", args, answer);
  return {
    ...got,
    result: /** @type {CallResult} */ (/** @type {unknown} */ (got.r.result ?? {})),
  };
}

/** @param {unknown} s */
const delimited = (s) =>
  typeof s === "string" &&
  s.startsWith(`${UNTRUSTED_OPEN}\n`) &&
  s.endsWith(`\n${UNTRUSTED_CLOSE}`) &&
  s.split(UNTRUSTED_OPEN).length === 2 &&
  s.split(UNTRUSTED_CLOSE).length === 2;

/** @param {{ r: object }} got @param {string} command */
const validResult = ({ r }, command) => validateMessage(r, { kind: "response", command }).errors;

async function resetService() {
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
}

/** The services a page tool's result names (behaviour 21). @param {unknown} result */
const apiOf = (result) => /** @type {{ api?: string[] }} */ (result ?? {}).api;

// Behaviour 21, decision 23: a page tool's result for a page whose host a service's `sites`
// holds names that service, once per service and connection; another host names none.
add_task(async function a_page_tool_names_the_api_of_its_site_once() {
  await withApis({ apis: `${SERVICE_ENTRY}sites = ["example.com"]\n` }, async () => {
    const page = `${DIR}file_vimma_agent_page.html`;
    const other = page.replace("https://example.com", "http://mochi.test:8888");
    try {
      const c = await agentClient();
      // With elements, the open waits for the page and its result names the page's address.
      const id = c.request("agent-open", { url: page, elements: true });
      AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
      const opened = await c.response(id);
      Assert.deepEqual(apiOf(opened.result), ["fixture"], "the open names the site's API");
      Assert.deepEqual(validResult({ r: opened }, "agent-open"), []);
      const tab = String(opened.result?.tab);
      const read = await c.call("agent-read", { tab });
      Assert.equal(read.result?.url, page);
      Assert.equal(apiOf(read.result), undefined, "named once a connection");
      const elsewhere = await c.call("agent-open", { url: other });
      Assert.equal(apiOf(elsewhere.result), undefined, "another host names no API");
      c.close();
      AgentGate.revoke();
      // A new connection is told again, also by an open that waits for no page.
      const d = await agentClient();
      const again = d.request("agent-open", { url: page });
      AgentGate.answer((await question()).id, { kind: "once" });
      Assert.deepEqual(
        apiOf((await d.response(again)).result),
        ["fixture"],
        "a new connection is told again",
      );
      d.close();
      Assert.equal(await calls(), 0, "the hint makes no request");
    } finally {
      for (const t of [...gBrowser.tabs]) {
        const url = t.linkedBrowser.currentURI.spec;
        if (url === page || url === other || url === "about:blank") {
          if (gBrowser.tabs.length > 1 && t !== gBrowser.tabs[0]) BrowserTestUtils.removeTab(t);
        }
      }
    }
  });
});

add_task(async function the_feature_off_has_no_agent_command() {
  await withApis({ apis: SERVICE_ENTRY, on: false }, async () => {
    await resetService();
    const c = await agentClient();
    for (const [command, args] of /** @type {[string, Record<string, unknown>][]} */ ([
      ["agent-api-find", {}],
      ["agent-api-call", { service: "fixture", operation: "listPets" }],
    ])) {
      const r = await c.call(command, args);
      Assert.equal(r.error?.code, "unknown-command", `${command} does not exist`);
    }
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await calls(), 0, "no request");
    c.close();
  });
});

add_task(async function find_lists_services_and_operations() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const c = await agentClient();
    const list = await findAsked(c, {});
    Assert.equal(list.q.tool, "vimma_api_find");
    Assert.equal(list.q.what.detail, "the list of APIs");
    Assert.deepEqual(validResult(list, "agent-api-find"), []);
    Assert.deepEqual(list.result.services, [
      {
        name: "fixture",
        host: "example.com",
        auth: "none",
        token: false,
        operations: null,
        proposed: false,
      },
    ]);
    const found = await findAsked(c, { service: "fixture", query: "list pets" });
    Assert.equal(found.q.what.detail, 'fixture "list pets"', "the question names the words");
    Assert.deepEqual(validResult(found, "agent-api-find"), []);
    Assert.ok(delimited(found.result.operations), "the lines are untrusted content");
    Assert.stringContains(
      found.result.operations,
      "listPets  GET /file_vimma_agent_apis_service.sjs",
    );
    const sig = await findAsked(c, { service: "fixture", operation: "listPets" });
    Assert.ok(delimited(sig.result.signature), "the signature is untrusted content");
    Assert.stringContains(sig.result.signature, "case");
    const again = await findAsked(c, {});
    Assert.equal(again.result.services[0].operations, 3, "the count once indexed");
    const none = c.request("agent-api-find", { service: "nope", query: "x" });
    const refused = await c.response(none);
    Assert.equal(refused.error?.code, "failed");
    Assert.stringContains(refused.error?.message ?? "", "no service nope in Vimma");
    Assert.equal(AgentGate.waiting.length, 0, "an unknown service is refused before asking");
    Assert.equal(await calls(), 0, "a find sends no operation request");
    c.close();
  });
});

add_task(async function a_read_returns_the_reply_marked_untrusted_and_capped() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    await resetService();
    const c = await agentClient();
    const got = await callAsked(c, { service: "fixture", operation: "listPets" });
    const url = `${SERVICE_BASE}/file_vimma_agent_apis_service.sjs`;
    Assert.equal(got.q.tool, "vimma_api_call");
    Assert.deepEqual(
      { service: got.q.what.service, method: got.q.what.method, url: got.q.what.url },
      { service: "fixture", method: "GET", url },
      "the question names the service, the method and the whole address",
    );
    Assert.deepEqual(validResult(got, "agent-api-call"), []);
    Assert.equal(got.result.status, 200);
    Assert.ok(got.result.header.startsWith(`GET ${url} → 200 application/json`));
    Assert.ok(delimited(got.result.body), "the reply is untrusted content");
    Assert.equal(JSON.parse(got.result.body.split("\n")[1]).length, 3);
    Assert.ok(delimited(got.result.next), "the next page's address too");

    const forged = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "forged" },
    });
    Assert.ok(delimited(forged.result.body), "a reply cannot close the delimiters");

    const capped = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "big" },
      max_chars: 1000,
    });
    Assert.stringContains(capped.result.header, "cut at 1,000.");
    Assert.stringContains(capped.result.header, "Shape: object with keys pad");

    const bad = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "status", code: 400 },
    });
    Assert.equal(bad.result.status, 400, "a 4xx comes back as a result");
    Assert.stringContains(bad.result.body, "status must be available or sold");
    Assert.equal(bad.result.problem, "the service refused the arguments (400): its reply says why");
    const png = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "png" },
    });
    Assert.equal(png.r.error?.code, "failed");
    Assert.stringContains(png.r.error?.message ?? "", "JSON and text replies only");

    // Last: a 429 pauses the service (behaviour 48, browser_vimma_agent_apis_rate.js).
    const busy = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "status", code: 429 },
    });
    Assert.equal(busy.result.problem, "the service asks to wait 30 s before the next call (429)");

    const rows = AgentGate.log.filter((/** @type {GateLogRow} */ e) => e.tool === "vimma_api_call");
    Assert.ok(
      rows.some(
        (/** @type {GateLogRow} */ e) =>
          e.outcome === "replied" && e.why === "200" && e.detail === `fixture GET ${url}`,
      ),
      ":mcp log has the call's method, address and status",
    );
    Assert.ok(
      rows.some((/** @type {GateLogRow} */ e) => e.outcome === "yes"),
      "and its answer",
    );
    c.close();
  });
});

add_task(async function fields_cut_the_reply() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const c = await agentClient();
    const got = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { status: "available" },
      fields: ["name", "owner.login"],
    });
    Assert.deepEqual(JSON.parse(got.result.body.split("\n")[1]), [
      { name: "Rex", owner: { login: "ann" } },
      { name: "Kit", owner: { login: "cid" } },
    ]);
    Assert.stringContains(got.result.header, "after fields");
    c.close();
  });
});

add_task(async function the_request_carries_the_agent_container_and_no_cookie() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const c = await agentClient();
    const userContextId = agentWs().userContextId;
    // A cookie for the service's host in the agent container: a request that sent cookies would
    // carry it.
    Services.cookies.add(
      "example.com",
      "/",
      "vimma_agent_api_call",
      "1",
      true,
      false,
      true,
      Date.now() + 60 * 60 * 1000,
      { userContextId },
      Ci.nsICookie.SAMESITE_NONE,
      Ci.nsICookie.SCHEME_HTTPS,
    );
    /** @type {nsIHttpChannel[]} */
    const seen = [];
    /** @type {nsIObserver} */
    const observer = {
      observe(subject) {
        const ch = /** @type {nsIHttpChannel} */ (subject.QueryInterface(Ci.nsIHttpChannel));
        if (ch.URI.spec.includes("case=headers")) seen.push(ch);
      },
    };
    Services.obs.addObserver(observer, "http-on-modify-request");
    try {
      const got = await callAsked(c, {
        service: "fixture",
        operation: "listPets",
        args: { case: "headers" },
      });
      const echoed = JSON.parse(got.result.body.split("\n")[1]);
      Assert.equal(echoed.cookie, "", "no cookie");
      Assert.equal(echoed.authorization, "", "no Authorization header");
      Assert.equal(echoed.origin, "", "no Origin");
      Assert.equal(echoed.referer, "", "no Referer");
      Assert.equal(seen.length, 1, "one request");
      const ch = seen[0];
      Assert.equal(
        ch.loadInfo.originAttributes.userContextId,
        userContextId,
        "in the agent container",
      );
      Assert.ok(ch.loadFlags & Ci.nsIRequest.LOAD_ANONYMOUS, "anonymous");
      Assert.ok(ch.loadFlags & Ci.nsIRequest.INHIBIT_CACHING, "kept out of the cache");
      Assert.equal(
        ch.loadInfo.parentIpAddressSpace,
        Ci.nsILoadInfo.Public,
        "checked as from a public page",
      );
      Assert.equal(
        ch.loadInfo.triggeringPrincipal.originNoSuffix,
        REQUEST_ORIGIN,
        "made by the API principal, never the system principal",
      );
    } finally {
      Services.obs.removeObserver(observer, "http-on-modify-request");
      Services.cookies.remove("example.com", "vimma_agent_api_call", "/", { userContextId });
    }
    c.close();
  });
});

// docs/specs/agent-chat-v2.md V27: a conversation's call carries its own container, so that its
// connections are partitioned with its pages; still anonymous, with no cookie.
add_task(async function a_conversations_call_carries_its_own_container() {
  const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
    ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const conn = "builtin:api-container-test";
    const uid = Services.uuid.generateUUID().toString().slice(1, -1);
    /** @type {Parameters<typeof builtinHello>[1]} */
    const state = {};
    builtinHello(conn, state, { client: "built-in · API test" });
    AgentTabOwners.storedId(conn, uid);
    AgentGate.grantConnection(conn);
    /** @type {nsIHttpChannel[]} */
    const seen = [];
    /** @type {nsIObserver} */
    const observer = {
      observe(subject) {
        const ch = /** @type {nsIHttpChannel} */ (subject.QueryInterface(Ci.nsIHttpChannel));
        if (ch.URI.spec.includes("case=headers")) seen.push(ch);
      },
    };
    Services.obs.addObserver(observer, "http-on-modify-request");
    try {
      const got = /** @type {{ body: string }} */ (
        await runAgentCommand(conn, state, "agent-api-call", {
          service: "fixture",
          operation: "listPets",
          args: { case: "headers" },
        })
      );
      Assert.equal(JSON.parse(got.body.split("\n")[1]).cookie, "", "no cookie");
      const own = WorkspaceStore.conversationContainer(uid);
      Assert.ok(own !== null && own !== agentWs().userContextId, "the call made its container");
      Assert.equal(seen.length, 1, "one request");
      Assert.equal(
        /** @type {nsIHttpChannel} */ (seen[0]).loadInfo.originAttributes.userContextId,
        own,
        "in the conversation's container, not the agent workspace's",
      );
    } finally {
      Services.obs.removeObserver(observer, "http-on-modify-request");
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      await WorkspaceStore.deleteConversationContainer(uid);
    }
  });
});

add_task(async function a_call_redirect_is_not_followed() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const c = await agentClient();
    const got = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "redirect" },
    });
    Assert.deepEqual(validResult(got, "agent-api-call"), []);
    Assert.equal(got.result.status, 302);
    Assert.stringContains(got.result.header, "a redirect, not followed");
    Assert.stringContains(got.result.body, "Location: https://example.org/elsewhere");
    c.close();
  });
});

add_task(async function a_reply_over_the_byte_limit_is_stopped() {
  await withApis({ apis: SERVICE_ENTRY }, async () => {
    const c = await agentClient();
    ApiHost.limits.replyBytes = 64 * 1024;
    for (const kind of ["big", "bomb"]) {
      const got = await callAsked(c, {
        service: "fixture",
        operation: "listPets",
        args: { case: kind },
      });
      Assert.equal(got.r.error?.code, "failed", `${kind}: a tool error`);
      Assert.stringContains(
        got.r.error?.message ?? "",
        "the reply is over",
        `${kind}: over the limit`,
      );
    }
    // The bomb is 1 KiB on the wire: only counting the unpacked body stops it.
    ApiHost.limits.callTimeoutMs = 300;
    const started = Date.now();
    const slow = await callAsked(c, {
      service: "fixture",
      operation: "listPets",
      args: { case: "slow" },
    });
    Assert.stringContains(slow.r.error?.message ?? "", "did not answer within");
    Assert.less(Date.now() - started, 2500, "stopped at the limit");
    const rows = AgentGate.log.filter((/** @type {GateLogRow} */ e) => e.outcome === "stopped");
    Assert.ok(
      rows.some((/** @type {GateLogRow} */ e) => e.why === "over 5 MiB"),
      "logged as stopped",
    );
    Assert.ok(rows.some((/** @type {GateLogRow} */ e) => e.why === "timeout"));
    c.close();
  });
});

add_task(async function a_compressed_description_is_counted_unpacked() {
  await withApis(
    { apis: `[api.bomb]\nspec = "${SERVICE}?case=bomb"\nbase = "${SERVICE_BASE}"\n` },
    async () => {
      ApiHost.limits.maxBytes = 256 * 1024;
      const said = (await ApiHost.refresh("bomb")).text;
      Assert.stringContains(said, "larger than 256 KiB", "1 KiB on the wire, 1 MiB unpacked");
    },
  );
});

add_task(async function bad_arguments_and_token_services_are_refused_before_asking() {
  const apis = `${SERVICE_ENTRY}\n[api.tok]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n`;
  await withApis({ apis }, async () => {
    await resetService();
    const c = await agentClient();
    for (const [args, code, words] of /** @type {[Record<string, unknown>, string, string][]} */ ([
      [{ service: "fixture", operation: "nope" }, "invalid-args", 'has no operation "nope"'],
      [
        { service: "fixture", operation: "listPets", args: { colour: "red" } },
        "invalid-args",
        "not a parameter",
      ],
      [
        { service: "fixture", operation: "listPets", body: { a: 1 } },
        "invalid-args",
        "takes no body",
      ],
      [{ service: "tok", operation: "listPets" }, "failed", 'needs a token (auth = "token")'],
      [{ service: "fixture", operation: "listPets", fields: ["a..b"] }, "invalid-args", "dots"],
    ])) {
      const r = await c.call("agent-api-call", args);
      Assert.equal(r.error?.code, code, JSON.stringify(args));
      Assert.stringContains(r.error?.message ?? "", words);
    }
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_grant_covers_reads_and_the_rate_holds() {
  await withApis({ apis: SERVICE_ENTRY, config: "[mcp]\napi_per_minute = 2\n" }, async () => {
    await resetService();
    const c = await agentClient();
    await asked(
      c,
      "agent-api-call",
      { service: "fixture", operation: "listPets" },
      { kind: "grant", minutes: null },
    );
    const second = await c.call("agent-api-call", { service: "fixture", operation: "listPets" });
    Assert.equal(second.result?.status, 200, "the grant covers the next read, unasked");
    await until(
      () => noticeText().includes("called the fixture API at example.com"),
      "a notice names it",
    );
    const third = await c.call("agent-api-call", { service: "fixture", operation: "listPets" });
    Assert.equal(third.error?.code, "denied");
    Assert.equal(third.error?.reason, "busy");
    Assert.stringContains(third.error?.message ?? "", "[mcp] api_per_minute");
    Assert.equal(await calls(), 2, "the third was not sent");
    // Finds have their own 120 a minute (behaviour 47).
    for (let i = 0; i < 120; i++) {
      Assert.ok((await c.call("agent-api-find", {})).result, `find ${i + 1} runs under the grant`);
    }
    const over = await c.call("agent-api-find", {});
    Assert.equal(over.error?.reason, "busy", "the 121st find in a minute is refused");
    c.close();
  });
});

add_task(async function a_changed_entry_after_the_question_sends_nothing() {
  await withApis({ apis: SERVICE_ENTRY }, async ({ dir }) => {
    await resetService();
    const c = await agentClient();
    const id = c.request("agent-api-call", { service: "fixture", operation: "listPets" });
    const q = await question();
    await writeApis(dir, `${SERVICE_ENTRY}max_chars = 5000\n`);
    await ConfigHost.reload();
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.reason, "changed");
    Assert.stringContains(r.error?.message ?? "", "changed after the user was asked");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});
