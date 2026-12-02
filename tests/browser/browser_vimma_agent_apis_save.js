/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-export.md, Delivery 3 (`save_as`), behaviours 13 to 18, decisions 10 to
// 12 and 14; docs/security/12-agents-mcp.md M75. A read with `save_as` is asked, granted and
// counted as any read; once its reply has arrived the save asks every time, under any grant,
// with y and n only, showing the service, the name, the type, the size and the rows. A yes
// writes the whole reply after `fields` as CSV or JSON to the agent download folder, from the
// reply after the token scrub, as a vimma_save file is written, and the agent gets the header
// and one line with nothing of the reply's values; a no writes nothing and returns none of it.
// A write with `save_as` is refused before anything is asked.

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
/** The agent gate's question timeout in milliseconds, for tests (host/AgentGate.sys.mjs). */
const ASK_TIMEOUT_PREF = "vimma.mcp.askTimeoutMs";
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { questionLine, isCheckpoint, requestView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_URL = `${SERVICE_BASE}/file_vimma_agent_apis_service.sjs`;
const ENTRY = `[api.petstore]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
const TOKEN_ENTRY = `${ENTRY}auth = "token"\n`;
const TOKEN = "ghp_Vimma0Test1Token2/+=~xyz";
/** The fixture's three pets as the CSV file holds them, every column of the first object. */
const PETS_CSV =
  '"id","name","status","owner"\r\n' +
  '1,"Rex","available","{""login"":""ann"",""id"":10}"\r\n' +
  '2,"Tom","sold","{""login"":""bob"",""id"":20}"\r\n' +
  '3,"Kit","available","{""login"":""cid"",""id"":30}"\r\n';

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

let quarantine = "";

add_setup(async () => {
  OSKeyStoreTestUtils.setup();
  // In home: the folder is never in /tmp, /var/tmp or /dev/shm (M12).
  quarantine = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-apis-save",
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
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-save");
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

add_task(async function a_read_with_save_as_asks_after_the_reply_and_writes_the_csv() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", {
      service: "petstore",
      operation: "listPets",
      save_as: "pets.csv",
    });
    const q = await question();
    // Delivery 4: the fixture's Link names an empty second page, read before the question too.
    Assert.equal(await served(), 2, "the read went out under the grant before the question");
    Assert.equal(q.tool, "vimma_save");
    Assert.ok(isCheckpoint(q), "the save asks under the grant, as a checkpoint");
    const bytes = new TextEncoder().encode(PETS_CSV).length;
    const { shown } = await AgentDownloads.saveFolder();
    Assert.equal(
      lineText(q),
      `▲ api-agent wants to save an API reply: petstore → "pets.csv" text/csv (.csv) ` +
        `${bytes} B, 3 rows from 2 pages, to ${shown}`,
    );
    Assert.equal(requestView(q)?.body, PETS_CSV, ":mcp request shows the file's text whole");
    Assert.deepEqual(await filesIn(), [], "nothing is written before the yes");
    AgentGate.answer(q.id, { kind: "grant", minutes: null });
    await TestUtils.waitForTick();
    Assert.equal(AgentGate.waiting.length, 1, "`a` is no answer to a save");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.deepEqual(Object.keys(r.result ?? {}).sort(), ["header", "saved", "status"]);
    Assert.ok(
      /^GET \S+ → 200 application\/json, [\d,]+ characters in 2 pages$/.test(
        String(r.result?.header),
      ),
      `the call's header, uncut: ${r.result?.header}`,
    );
    Assert.equal(
      r.result?.saved,
      `saved 3 rows from 2 pages to pets.csv (${bytes} B) in ${shown}; ` +
        "columns: id, name, status, owner",
    );
    for (const value of ["Rex", "ann", "available"]) {
      Assert.ok(!JSON.stringify(r).includes(value), `the agent gets no value: ${value}`);
    }
    const path = PathUtils.join(quarantine, "pets.csv");
    Assert.equal(await IOUtils.readUTF8(path), PETS_CSV, "the whole reply as CSV");
    Assert.equal((await IOUtils.stat(path)).permissions & 0o777, 0o600, "mode 0600");
    Assert.deepEqual(await filesIn(), ["pets.csv"], "no part file is left");
    const list = await Downloads.getList(Downloads.PUBLIC);
    const listed = (await list.getAll()).find((d) => d.target.path === path);
    Assert.ok(listed && AgentDownloads.isAgentDownload(listed), "listed with the agent mark");
    const row = AgentGate.log.find((e) => e.tool === "vimma_api_call");
    Assert.equal(row?.outcome, "replied");
    Assert.equal(row?.detail, `petstore GET ${SERVICE_URL} → "pets.csv" ${bytes} B`);
    Assert.ok(!JSON.stringify(AgentGate.log).includes("Rex"), "no log row holds a value");
    // A second save of the name is never written over it (behaviour 8).
    const again = c.request("agent-api-call", {
      service: "petstore",
      operation: "listPets",
      fields: ["name", "owner.login"],
      save_as: "pets.csv",
    });
    const q2 = await question();
    Assert.stringContains(lineText(q2), '"pets (1).csv"');
    AgentGate.answer(q2.id, { kind: "once" });
    const r2 = await c.response(again);
    Assert.stringContains(String(r2.result?.saved), "saved 3 rows from 2 pages to pets (1).csv");
    Assert.ok(!String(r2.result?.saved).includes("columns"), "fields named the columns");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(quarantine, "pets (1).csv")),
      '"name","owner.login"\r\n"Rex","ann"\r\n"Tom","bob"\r\n"Kit","cid"\r\n',
    );
    Assert.equal(await IOUtils.readUTF8(path), PETS_CSV, "the first file is as it was");
    c.close();
  });
});

add_task(async function a_no_writes_nothing_and_returns_no_part_of_the_reply() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const id = c.request("agent-api-call", {
      service: "petstore",
      operation: "listPets",
      save_as: "pets.json",
    });
    const q = await question();
    AgentGate.answer(q.id, { kind: "deny" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.equal(r.error?.message, "the user declined to save the reply");
    Assert.ok(!JSON.stringify(r).includes("Rex"), "no part of the reply");
    Assert.deepEqual(await filesIn(), [], "nothing is written");
    c.close();
  });
});

add_task(async function a_token_echoed_in_the_reply_is_not_in_the_file() {
  await withApis(TOKEN_ENTRY, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("petstore"));
    const said = await ApiHost.storeToken("petstore", TOKEN, s.origin);
    Assert.ok(!said.error, said.text);
    const c = await agentClient();
    for (const name of ["echo.json", "echo.csv"]) {
      const id = c.request("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        args: { case: "echo" },
        // The echo is one object: a CSV file takes a list of them, so the JSON one is kept.
        ...(name.endsWith(".csv") ? { fields: ["authorization"] } : {}),
        save_as: name,
      });
      // A token service's read asks first (agent-apis behaviour 16).
      const read = await question();
      Assert.equal(read.tool, "vimma_api_call");
      AgentGate.answer(read.id, { kind: "once" });
      if (name.endsWith(".csv")) {
        const r = await c.response(id);
        Assert.equal(r.error?.code, "failed", "an object is no list of rows");
        Assert.stringContains(String(r.error?.message), "use .json");
        continue;
      }
      const q = await question();
      Assert.equal(q.tool, "vimma_save");
      Assert.ok(!JSON.stringify(q).includes("Vimma0Test1"), "the question has no token");
      AgentGate.answer(q.id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.result?.status, 200);
      const text = await IOUtils.readUTF8(PathUtils.join(quarantine, name));
      Assert.ok(!text.includes("Vimma0Test1"), `no spelling of the token in the file: ${text}`);
      Assert.ok(!text.includes(encodeURIComponent(TOKEN)), "not percent-encoded either");
      Assert.stringContains(text, "[token]", "marked where it was");
      Assert.ok(!JSON.stringify(r).includes("Vimma0Test1"), "nor in the result");
      Assert.ok(!JSON.stringify(AgentGate.log).includes("Vimma0Test1"), "nor in the log");
    }
    c.close();
  });
});

add_task(async function a_write_with_save_as_is_refused_before_anything_is_asked() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.call("agent-api-call", {
      service: "petstore",
      operation: "addPet",
      body: { name: "Rex" },
      save_as: "pet.json",
    });
    Assert.equal(AgentGate.waiting.length, 0, "nothing is asked");
    Assert.equal(r.error?.code, "invalid-args");
    Assert.stringContains(String(r.error?.message), "save_as saves a read's reply");
    Assert.equal(await served(), 0, "nothing is sent");
    Assert.deepEqual(await filesIn(), []);
    c.close();
  });
});

add_task(async function a_failed_read_is_returned_as_without_save_as_and_nothing_is_asked() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    const r = await c.response(
      c.request("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        args: { case: "status", code: 404 },
        save_as: "pets.csv",
      }),
    );
    Assert.equal(AgentGate.waiting.length, 0, "no save is asked");
    Assert.equal(r.result?.status, 404);
    Assert.stringContains(String(r.result?.problem), "404");
    Assert.ok(r.result?.body, "the reply says what was wrong (agent-export decision 22)");
    Assert.deepEqual(await filesIn(), []);
    c.close();
  });
});

// The review of Delivery 3: save_as counts against vimma_save's rates (behaviour 12), before
// the read is sent, so that a granted agent cannot raise save questions at the read rate.
add_task(async function save_as_counts_against_the_save_rate_before_the_read_is_sent() {
  await withApis(ENTRY, async () => {
    const c = await agentClient();
    await grant(c);
    for (let i = 1; i <= 5; i++) {
      // Each read differs, so the loop breaker's same-read limit (agent-apis behaviour 49) is
      // not what stops the sixth.
      const id = c.request("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        args: { status: `s${i}` },
        save_as: `pets-${i}.json`,
      });
      AgentGate.answer((await question()).id, { kind: "once" });
      Assert.equal((await c.response(id)).result?.status, 200, `save ${i}`);
    }
    const r = await c.call("agent-api-call", {
      service: "petstore",
      operation: "listPets",
      args: { status: "s6" },
      save_as: "pets-6.json",
    });
    Assert.equal(r.error?.code, "denied");
    Assert.equal(r.error?.reason, "busy");
    Assert.equal(AgentGate.waiting.length, 0, "nothing is asked");
    // Each save read the fixture's two pages (Delivery 4).
    Assert.equal(await served(), 10, "the sixth read is not sent");
    c.close();
  });
});

// The review of Delivery 3: an agent without a grant learns nothing of the folder, and no notice
// names its file, before the call is asked (M1).
add_task(async function the_folder_is_checked_after_the_calls_question() {
  // /tmp by name, not PathUtils.tempDir: macOS's temp folder is the user's own
  // /var/folders/…/T, which M12 accepts, so the read would go out and the save be asked.
  const bad = "/tmp/vimma-apis-save-bad";
  await withApis(
    ENTRY,
    async () => {
      const c = await agentClient();
      const id = c.request("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        save_as: "pets.csv",
      });
      const q = await question();
      Assert.equal(q.tool, "vimma_api_call", "the call is asked first");
      AgentGate.answer(q.id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.error?.code, "failed");
      Assert.stringContains(String(r.error?.message), "is not usable");
      Assert.equal(await served(), 0, "nothing is sent");
      c.close();
    },
    { downloadDir: bad },
  );
});

// The review of Delivery 3: a save question that times out is no denial of the call, which was
// sent: the agent is told the read went out and nothing was saved.
add_task(async function a_save_question_that_times_out_says_the_read_was_sent() {
  await SpecialPowers.pushPrefEnv({ set: [[ASK_TIMEOUT_PREF, 1500]] });
  try {
    await withApis(ENTRY, async () => {
      const c = await agentClient();
      await grant(c);
      const r = await c.call("agent-api-call", {
        service: "petstore",
        operation: "listPets",
        save_as: "pets.csv",
      });
      Assert.equal(r.error?.code, "failed");
      Assert.equal(
        r.error?.message,
        "the read was sent and nothing was saved: no answer in Vimma in time; treated as denied",
      );
      Assert.ok(!JSON.stringify(r).includes("Rex"), "no part of the reply");
      Assert.deepEqual(await filesIn(), []);
      c.close();
    });
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});
