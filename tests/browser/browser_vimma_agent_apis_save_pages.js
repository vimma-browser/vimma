/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-export.md, Delivery 4, behaviours 19 to 24, decision 18;
// docs/security/12-agents-mcp.md M75. A read with `save_as` follows the service's own
// `Link: <…>; rel="next"` to every page under its base and saves them as one file after one
// question; a next page on another host, over http or outside the base is not requested, and the
// result says more remain; 20 pages at most; a page that fails saves nothing and asks nothing;
// each page carries the token, is scrubbed of it, and counts against the rates and back-off.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global writeApis -- from head_vimma_apis.js */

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
const { AgentDownloads } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { questionLine, requestView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const ENTRY = `[api.petstore]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
const TOKEN_ENTRY = `${ENTRY}auth = "token"\n`;
const TOKEN = "ghp_Vimma0Test1Token2/+=~xyz";
/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

let quarantine = "";

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  // In home: the folder is never in /tmp, /var/tmp or /dev/shm (M12).
  quarantine = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-apis-save-pages",
  );
  // Nothing scans: a missing clamscan is no scan, as without ClamAV set up.
  AgentDownloads._clamForTests = {
    paths: [PathUtils.join(quarantine, "no-clamscan")],
    trusted: true,
  };
  registerCleanupFunction(async () => {
    AgentDownloads._clamForTests = null;
    for (const p of Services.perms.all) {
      if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
    }
    McpHost.configure(null);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
    const list = await Downloads.getList(Downloads.ALL);
    for (const d of await list.getAll()) await list.remove(d);
    // Each save is in history too, which would outlast this file in later tests' lists.
    await PlacesUtils.history.clear();
    for (const l of await Services.logins.searchLoginsAsync({ origin: "chrome://vimma-api" })) {
      await Services.logins.removeLoginAsync(l);
    }
    await OSKeyStoreTestUtils.cleanup();
    await IOUtils.remove(quarantine, { recursive: true, ignoreAbsent: true });
  });
});

/** The agent download folder's files, sorted. */
async function filesIn() {
  return (await IOUtils.getChildren(quarantine)).map((p) => PathUtils.filename(p)).sort();
}

/**
 * A throwaway config folder with `apis` as files of apis/, in force for `task` with the feature
 * and MCP on and the agent download folder set; emptied afterwards.
 * @param {string} apis @param {() => Promise<void>} task
 */
async function withApis(apis, task, { downloadDir = quarantine } = {}) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-save-pages");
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
  ApiHost.rates.clear();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
    await VimmaControl.settled();
    McpHost.configure({
      workspace: "agent",
      askTimeout: 50,
      grantMinutes: 0,
      grantMaxMinutes: 480,
      maxReadChars: 200000,
      notify: false,
      downloadDir,
      downloadMaxMb: 200,
      clamavMaxAgeDays: 7,
      openPerMinute: 15,
      loadPerMinute: 60,
      saveMaxChars: 500000,
    });
    await task();
  } finally {
    AgentGate.revoke();
    ApiHost.rates.clear();
    for (const s of ApiHost.services) await ApiHost.forgetToken(s.name);
    for (const p of await IOUtils.getChildren(quarantine)) await IOUtils.remove(p);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** How many operation requests the fixture got. */
async function served() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** An agent connection after its hello. */
async function agentClient() {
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

/** A grant for `c`, made on a find answered `a`. @param {Client} c */
async function grant(c) {
  const id = c.request("agent-api-find", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
}

/** @param {AskedQuestion} q */
const lineText = (q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((/** @type {{ text: string }} */ p) => p.text)
    .join("");

/**
 * Sends a read of the fixture's `case` with `save_as`; the caller answers its questions.
 * @param {Client} c @param {string} kind @param {string} [name] @param {string} [status]
 */
function savePages(c, kind, name = "pets.csv", status = "") {
  return c.request("agent-api-call", {
    service: "petstore",
    operation: "listPets",
    // `status` makes each read differ, so the same-read limit (behaviour 49) is not what stops it.
    args: { case: kind, ...(status ? { status } : {}) },
    save_as: name,
  });
}

/** The pets of pages `from` to `to` as the CSV file holds them. */
const petsCsv = (/** @type {number} */ to) =>
  '"id","name"\r\n' +
  Array.from({ length: 2 * to }, (_, i) => `${i + 1},"pet ${i + 1}"\r\n`).join("");

/** The fixture's counts. */
async function seen() {
  const r = await fetch(`${SERVICE}?seen`, { cache: "no-store" });
  return /** @type {{ elsewhere: number, authorization: string }} */ (await r.json());
}

add_task(async function the_next_pages_under_base_are_saved_as_one_file_after_one_question() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = savePages(c, "pages");
    const q = await question();
    Assert.equal(await served(), 3, "the three pages were read before the one question");
    Assert.equal(q.tool, "vimma_save");
    const csv = petsCsv(3);
    const bytes = new TextEncoder().encode(csv).length;
    const { shown } = await AgentDownloads.saveFolder();
    Assert.equal(
      lineText(q),
      `▲ api-agent wants to save an API reply: petstore → "pets.csv" text/csv (.csv) ` +
        `${bytes} B, 6 rows from 3 pages, to ${shown}`,
    );
    Assert.equal(requestView(q)?.body, csv, ":mcp request shows the joined file");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(AgentGate.waiting.length, 0, "no question between pages or after");
    Assert.ok(
      /^GET \S+ → 200 application\/json, [\d,]+ characters in 3 pages$/.test(
        String(r.result?.header),
      ),
      `the call's header: ${r.result?.header}`,
    );
    Assert.equal(
      r.result?.saved,
      `saved 6 rows from 3 pages to pets.csv (${bytes} B) in ${shown}; columns: id, name`,
    );
    Assert.equal(await IOUtils.readUTF8(PathUtils.join(quarantine, "pets.csv")), csv);
    Assert.ok(!JSON.stringify(r).includes("pet 4"), "the agent gets no value");
    // JSON: one array of every page's items (behaviour 24).
    const j = savePages(c, "pages", "pets.json");
    AgentGate.answer((await question()).id, { kind: "once" });
    Assert.equal((await c.response(j)).result?.status, 200);
    const items = JSON.parse(await IOUtils.readUTF8(PathUtils.join(quarantine, "pets.json")));
    Assert.deepEqual(
      items.map((/** @type {{ id: number }} */ p) => p.id),
      [1, 2, 3, 4, 5, 6],
    );
    c.close();
  });
});

add_task(async function a_next_page_elsewhere_is_not_requested_and_the_result_says_more_remain() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    for (const kind of ["pagesaway", "pageshttp", "pagesout"]) {
      const before = await served();
      const id = savePages(c, kind, `${kind}.csv`);
      const q = await question();
      Assert.equal((await served()) - before, 1, `${kind}: only the first page was read`);
      Assert.stringContains(
        lineText(q),
        "2 rows, more remain (the next page is outside the service's base)",
      );
      AgentGate.answer(q.id, { kind: "once" });
      const r = await c.response(id);
      Assert.stringContains(
        String(r.result?.saved),
        `saved 2 rows to ${kind}.csv`,
        `${kind}: one page saved`,
      );
      Assert.ok(
        String(r.result?.saved).endsWith(
          "; more remain (the next page is outside the service's base); columns: id, name",
        ),
        `${kind}: ${r.result?.saved}`,
      );
    }
    Assert.equal((await seen()).elsewhere, 0, "nothing reached example.org");
    c.close();
  });
});

add_task(async function following_stops_at_twenty_pages() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = savePages(c, "pages30");
    const q = await question();
    Assert.equal(await served(), 20, "the twenty-first page is not requested");
    Assert.stringContains(lineText(q), "40 rows from 20 pages, more remain (20 pages)");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.stringContains(String(r.result?.saved), "saved 40 rows from 20 pages to pets.csv");
    Assert.stringContains(String(r.result?.saved), "; more remain (20 pages)");
    Assert.equal(await IOUtils.readUTF8(PathUtils.join(quarantine, "pets.csv")), petsCsv(20));
    c.close();
  });
});

add_task(async function a_page_that_fails_saves_nothing_and_asks_nothing() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.response(savePages(c, "pagesfail"));
    Assert.equal(await served(), 2, "the failed page ended the following");
    Assert.equal(AgentGate.waiting.length, 0, "no save is asked");
    Assert.equal(r.error?.code, "failed");
    Assert.equal(
      r.error?.message,
      "page 2 of petstore's reply failed: the service failed (500): try again later, or use " +
        "the service's pages; nothing was saved",
    );
    Assert.ok(!JSON.stringify(r).includes("pet 1"), "no part of the pages read");
    Assert.deepEqual(await filesIn(), [], "nothing is written");
    const row = AgentGate.log.find((e) => e.tool === "vimma_api_call");
    Assert.equal(row?.outcome, "stopped");
    c.close();
  });
});

add_task(async function each_page_carries_the_token_and_is_scrubbed_of_it() {
  await withApis(TOKEN_ENTRY, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("petstore"));
    const said = await ApiHost.storeToken("petstore", TOKEN, s.origin);
    Assert.ok(!said.error, said.text);
    const c = await agentClient();
    const id = savePages(c, "pagestoken", "pets.json");
    AgentGate.answer((await question()).id, { kind: "once" });
    const q = await question();
    Assert.equal(q.tool, "vimma_save");
    Assert.equal(await served(), 3);
    Assert.equal((await seen()).authorization, `Bearer ${TOKEN}`, "the last page had the token");
    Assert.ok(!JSON.stringify(q).includes("Vimma0Test1"), "the question has no token");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200);
    const text = await IOUtils.readUTF8(PathUtils.join(quarantine, "pets.json"));
    Assert.ok(!text.includes("Vimma0Test1"), `no spelling of the token in the file: ${text}`);
    Assert.stringContains(text, "Bearer [token]", "page 2's echo is marked where it was");
    Assert.ok(!JSON.stringify(r).includes("Vimma0Test1"), "nor in the result");
    Assert.ok(!JSON.stringify(AgentGate.log).includes("Vimma0Test1"), "nor in the log");
    c.close();
  });
});

add_task(async function each_page_counts_against_the_rates_and_the_back_off() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    // Behaviour 47: the service takes 30 reads in 10 s from every agent; 25 from another leave
    // room for the first page and four more, so the sixth page is refused by the rate.
    const service =
      /** @type {import("../../src/browser/base/content/vimma/core/apis-file.mjs").ApiService} */ (
        ApiHost.service("petstore")
      );
    for (let i = 0; i < 25; i++) ApiHost.rates.take("read", "another", service, Date.now(), 120);
    const busy = await c.response(savePages(c, "pages30"));
    Assert.equal(busy.error?.reason, "busy", `over the rate: ${busy.error?.message}`);
    Assert.equal(await served(), 5, "the pages within the rate were read, then none");
    Assert.equal(AgentGate.waiting.length, 0, "no save is asked");
    Assert.deepEqual(await filesIn(), []);
    ApiHost.rates.clear();
    // Behaviour 48: a page whose service says no request is left pauses the service, and the
    // next page is not sent; nothing is saved.
    const before = await served();
    const r = await c.response(savePages(c, "pagesspent"));
    Assert.equal(r.error?.reason, "busy", `paused: ${r.error?.message}`);
    Assert.equal((await served()) - before, 1, "only the first page was sent");
    Assert.deepEqual(await filesIn(), []);
    c.close();
  });
});

// The review of Delivery 4: a page that fails lengthens the connection's run of failures on the
// service (agent-apis behaviour 49), and the first page's 2xx, told before the following, does
// not end the run afterwards: a save whose second page failed, then four failed reads, are five
// failures in a row.
add_task(async function a_failed_page_is_the_last_reply_of_the_run_of_failures() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.response(savePages(c, "pagesfail"));
    Assert.equal(r.error?.code, "failed", "the save failed on page 2");
    for (const code of [400, 404, 409, 422]) {
      const failed = await c.call("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        args: { case: "status", code },
      });
      Assert.equal(failed.result?.status, code, `a failed read (${code})`);
    }
    const sixth = await c.call("agent-api-call", {
      service: "petstore",
      operation: "listPets",
      args: { case: "pages" },
    });
    Assert.equal(sixth.error?.reason, "busy", `the loop breaker: ${sixth.error?.message}`);
    Assert.stringContains(String(sixth.error?.message), "five");
    Assert.equal(await served(), 6, "the call after five failures sent nothing");
    c.close();
  });
});

// The review of Delivery 4: a token entered again while the pages are read ends the following,
// so the old token is not sent on to the next pages.
add_task(async function a_token_changed_while_following_ends_it() {
  await withApis(TOKEN_ENTRY, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("petstore"));
    Assert.ok(!(await ApiHost.storeToken("petstore", TOKEN, s.origin)).error);
    const c = await agentClient();
    const id = savePages(c, "pagesslow");
    AgentGate.answer((await question()).id, { kind: "once" });
    await until(async () => (await served()) === 2, "page 2 is on its way");
    Assert.ok(!(await ApiHost.storeToken("petstore", `${TOKEN}2`, s.origin)).error);
    const r = await c.response(id);
    Assert.equal(r.error?.reason, "changed", `ended: ${r.error?.message}`);
    Assert.equal(await served(), 2, "page 3 was not sent with the old token");
    Assert.equal(AgentGate.waiting.length, 0, "no save is asked");
    Assert.deepEqual(await filesIn(), []);
    c.close();
  });
});
