/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 10, "Managing services from Vimma", behaviours 60 to
// 62 and decisions 53 and 54. `Enter` on a row of `:api` shows that service's view in place of
// the list, one line each: its state, `base` and `spec` whole, where the token goes and the dates
// it was entered and expires (never the token), the purpose, the operations under `only`, a
// pause, each agent the loop breaker holds off it, the last call, and its file; a file with an
// error shows what could still be read, then its error. `Esc` or `q` returns to the list. The row
// keys `t w c r l o y Y` run their commands from the list and the view, and `:mcp log <text>`,
// `:api log <name>` and `l` list only the matching rows of `:mcp log`.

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
const { ApiKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiKeys.sys.mjs",
);
const { apiCompletions, runApiRowKey } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/api-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_service.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
/** A description `:api add` takes: its server is set to SERVICE_BASE's path before each use. */
const ADD_SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const TOKEN = "ghp_Vimma0View1Token2/+=~xyz";
const LIST_ID = "vimma-api-list";
const LOG_ID = "vimma-mcp-log";
// recorded-apis decision 69: only the keys that act on the service shown, then how to scroll and
// go back; `w` says what it does now.
const VIEW_HINT =
  "t token · w turn writes off · c confirm · r refresh · l log · o file · y name · Y path · " +
  "j/k scroll · Esc or q back to the list";
const CLOCK = /^\d\d:\d\d$/;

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

/**
 * A throwaway config folder with the services of `apis` (head_vimma_apis.js) and, beside them,
 * the files of `extra` as written, in force for `task` with the feature on; the cache, the rates,
 * the stored tokens and the fixture's counters are emptied before and after.
 * @param {string} apis @param {Record<string, string>} extra
 * @param {() => Promise<void>} task
 */
async function withApis(apis, extra, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-manage");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
  for (const [name, text] of Object.entries(extra)) {
    await IOUtils.writeUTF8(PathUtils.join(apisFolder(dir), name), text);
  }
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task();
  } finally {
    AgentGate.revoke();
    for (const s of ApiHost.services) await ApiHost.forgetToken(s.name);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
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
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

const list = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(LIST_ID));
const view = () => /** @type {HTMLElement | null} */ (list()?.querySelector(".vimma-api-view"));
const shown = (/** @type {HTMLElement | null | undefined} */ el) => !!el && !el.hidden;

/**
 * The view's lines as `label | text`, each with ` !` when it is in the error colour.
 * @returns {string[]}
 */
function viewLines() {
  return [...(view()?.querySelectorAll("li") ?? [])].map((li) => {
    const [label, text] = [...li.querySelectorAll("span")].map((s) => s.textContent ?? "");
    return `${label} | ${text}${li.classList.contains("vimma-picker-problem") ? " !" : ""}`;
  });
}

/** Opens `:api` and waits for the row of `name`, then selects it with `j`. */
async function openList(/** @type {string} */ name) {
  await runCommand("api");
  await selectRow(name);
}

/** In the open list, waits for the row of `name` and selects it with `j`. */
async function selectRow(/** @type {string} */ name) {
  await until(() => list()?.open && list()?.textContent?.includes(name), ":api lists the service");
  const rows = () => [...(list()?.querySelectorAll('[role="option"]') ?? [])];
  // From the first row, since the list may have opened again.
  for (let i = 0; i < rows().length; i++) EventUtils.synthesizeKey("k");
  for (let i = 0; i < rows().length; i++) {
    const selected = rows().find((r) => r.getAttribute("aria-selected") === "true");
    if (selected?.querySelector(".vimma-picker-title")?.textContent === name) return;
    EventUtils.synthesizeKey("j");
  }
  Assert.ok(false, `the row of ${name} is selected`);
}

/** Enter on the selected row, and the view's lines once it shows. */
async function enterView() {
  EventUtils.synthesizeKey("KEY_Enter");
  await until(() => shown(view()), "Enter shows the service's view");
  return viewLines();
}

const noticeText = () => document.getElementById("vimma-notice")?.textContent ?? "";
/** The question line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};
const tokenField = () =>
  /** @type {HTMLElement | null} */ (document.getElementById("vimma-api-token"));
const logPicker = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(LOG_ID));
/** The rows `:mcp log` shows, as their middle cell's text. */
const logRows = () =>
  [...(logPicker()?.querySelectorAll('[role="option"] .vimma-picker-title') ?? [])].map(
    (t) => t.textContent ?? "",
  );

/**
 * An agent connection after its hello, with MCP on, and a grant made on a find answered `a`, so
 * that its reads run unasked.
 * @param {string} name
 */
async function grantedClient(name) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
  const id = c.request("agent-api-find", {});
  await until(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
  return c;
}

/**
 * One read of the fixture under the connection's grant: its status, or its error's reason.
 * @param {Client} c @param {Record<string, unknown>} [args]
 */
async function read(c, args = {}) {
  const r = await c.call("agent-api-call", { service: "fixture", operation: "listPets", args });
  return r.error
    ? r.error.reason
    : /** @type {{ status: number }} */ (/** @type {unknown} */ (r.result)).status;
}

// Behaviour 60, decision 53: a kept token service's view, with base and spec whole, where the
// token goes, the dates it was entered and expires and never the token, the purpose, the count
// under `only`, no call yet, and the file; Esc returns to the list as it was, and a broken file's
// view shows what could still be read, then its error with its line in the error colour.
add_task(
  async function enter_opens_the_service_view_with_base_token_state_only_counts_and_the_file() {
    const gh =
      `[api.gh]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n` +
      `purpose = "list the pets"\nonly = ["pet"]\nproposed = true\n`;
    const broken =
      'spec = "https://example.com/openapi.json"\nbase = "http://a.example"\nwrite = false\n';
    ApiHost.setTodayForTests("2026-12-01");
    try {
      await withApis(gh, { "broken.toml": broken }, async () => {
        const s = /** @type {{ origin: string }} */ (ApiHost.service("gh"));
        const said = await ApiHost.storeToken("gh", TOKEN, s.origin, "2027-02-27");
        Assert.ok(!said.error, said.text);
        Assert.ok(!("error" in (await ApiHost.index("gh"))), "the description is indexed");

        await openList("gh");
        const listHint = list()?.querySelector(".vimma-picker-hint")?.textContent;
        const lines = await enterView();
        Assert.deepEqual(lines, [
          "state | kept, proposed",
          `base | ${SERVICE_BASE}`,
          `spec | ${SERVICE}?description`,
          "auth | token, sent as Authorization: Bearer",
          "token | entered 2026-12-01, expires 2027-02-27",
          'purpose | the agent says "list the pets"',
          "only | 3 of 3 operations (pet)",
          "write | on",
          "write_allowance | on: m on a write's question allows 10 more of its operation under a grant",
          "last call | none since Vimma started",
          `file | ${(await ApiHost.list()).find((r) => r.name === "gh")?.file}`,
        ]);
        Assert.equal(list()?.querySelector("h1")?.textContent, "API gh", "the heading names it");
        Assert.equal(list()?.getAttribute("aria-label"), "API gh");
        Assert.equal(list()?.querySelector(".vimma-picker-hint")?.textContent, VIEW_HINT);
        Assert.equal(view()?.getAttribute("role"), "list", "a list of lines, nothing selected");
        Assert.ok(!shown(list()?.querySelector('[role="listbox"]')), "in place of the list");
        Assert.equal(document.activeElement, view(), "the view has focus");
        Assert.ok(!list()?.textContent?.includes(TOKEN), "the token is never shown");

        // A letter of the list's does nothing in the view: `d` asks nothing and removes nothing.
        EventUtils.synthesizeKey("d");
        Assert.ok(shown(view()) && list()?.open, "d leaves the view as it is");
        Assert.ok(ApiHost.service("gh"), "and removes nothing");

        EventUtils.synthesizeKey("KEY_Escape");
        await until(() => !shown(view()), "Esc returns to the list");
        Assert.ok(list()?.open, "the list stays open");
        Assert.equal(list()?.querySelector("h1")?.textContent, "APIs for agents");
        Assert.equal(list()?.querySelector(".vimma-picker-hint")?.textContent, listHint);
        // The view's lines go with it, so that the list's rows are the only rows in the dialog.
        Assert.equal(viewLines().length, 0, "no line of the view stays behind");
        Assert.equal(
          list()?.querySelectorAll(".vimma-picker-row").length,
          2,
          "the list's two rows",
        );
        const selected = list()?.querySelector('[aria-selected="true"] .vimma-picker-title');
        Assert.equal(selected?.textContent, "gh", "the same row is selected");

        EventUtils.synthesizeKey("k");
        const brokenLines = await enterView();
        Assert.deepEqual(brokenLines.slice(0, -2), [
          "state | error, not in force",
          "base | not read",
          "spec | https://example.com/openapi.json",
          "auth | none",
          "token | none",
          "purpose | none",
          "only | none: every operation (not indexed yet)",
          "write | off",
          "write_allowance | on: m on a write's question allows 10 more of its operation under a grant",
          "last call | none since Vimma started",
        ]);
        Assert.stringMatches(brokenLines.at(-1) ?? "", /^error \| broken\.toml:2: base: .* !$/);
        EventUtils.synthesizeKey("q");
        await until(() => !shown(view()), "q returns to the list");
        EventUtils.synthesizeKey("KEY_Escape");
        await until(() => !list()?.open, "Esc in the list closes it");
      });
    } finally {
      ApiHost.setTodayForTests(null);
    }
  },
);

// Behaviours 60, 66 and 49, decision 57: the loop breaker's pause holds one connection, so it has
// no notice and is shown in the service's view with the agent and the rule; the service's own
// pause and the last call, with its agent, method and status, are there too.
add_task(async function the_loop_breakers_pause_is_in_the_service_view() {
  const fixture = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
  await withApis(fixture, {}, async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("agent-b");
    for (let i = 0; i < 3; i++) Assert.equal(await read(a, { as: "same" }), 200);
    Assert.equal(await read(a, { as: "same" }), "busy", "the fourth identical read is refused");
    Assert.equal(await read(b, { case: "status", code: 429 }), 429, "b's read pauses the service");
    // A call refused before it was sent is no call to the service: the 429 stays the last.
    Assert.equal(await read(a, { as: "other" }), "busy", "a is held off");
    Assert.equal(await read(b, { as: "later" }), "busy", "b waits for the pause");

    await openList("fixture");
    const lines = await enterView();
    const at = (/** @type {string} */ label) =>
      lines.find((l) => l.startsWith(`${label} | `))?.slice(label.length + 3) ?? "";
    Assert.stringMatches(at("paused"), /^until \d\d:\d\d \(429\)$/, "the service's pause");
    Assert.stringMatches(
      at("loop"),
      /^agent-a paused until \d\d:\d\d: the same read four times$/,
      "agent-a's pause, its end and the rule",
    );
    Assert.equal(lines.filter((l) => l.startsWith("loop | ")).length, 1, "b is not held off");
    const call = /^(\d\d:\d\d) GET 429, by agent-b$/.exec(at("last call"));
    Assert.ok(call, "the last call: its time, method, status and agent");
    Assert.stringMatches(call?.[1] ?? "", CLOCK);
    Assert.ok(
      lines.indexOf(`paused | ${at("paused")}`) < lines.findIndex((l) => l.startsWith("loop |")),
      "the service's pause comes first",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(view()), "Esc returns to the list");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");

    // A closed connection's pause goes with it.
    a.close();
    await until(async () => {
      const v = await ApiHost.view("fixture.toml");
      return v && !v.loops.length;
    }, "agent-a's pause goes when it disconnects");
    b.close();
  });
});

// Behaviour 60: a call that ApiNet refuses before it opens a connection (Firefox's local network
// check changed, so nothing is sent) is no call to the service, while one sent is.
add_task(async function a_call_refused_before_it_is_sent_is_not_the_last_call() {
  const fixture = `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
  await withApis(fixture, {}, async () => {
    const a = await grantedClient("agent-a");
    Assert.equal(await read(a, { as: "sent" }), 200, "a read is sent");
    await SpecialPowers.pushPrefEnv({ set: [["network.lna.skip-domains", "unrelated.invalid"]] });
    try {
      Assert.notEqual(await read(a, { as: "unsent" }), 200, "nothing is sent while it is changed");
    } finally {
      await SpecialPowers.popPrefEnv();
    }
    await openList("fixture");
    const lines = await enterView();
    Assert.ok(
      lines.some((l) => /^last call \| \d\d:\d\d GET 200, by agent-a$/.test(l)),
      `the read sent stays the last call: ${lines.join("; ")}`,
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(view()), "Esc returns to the list");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");
    a.close();
  });
});

// Behaviour 60: a try has a view too, from its row: who tried it, reads only, no file.
add_task(async function a_tried_service_has_a_view() {
  await withApis("", {}, async () => {
    await fetch(`${ADD_SPEC}?reset`, { cache: "no-store" });
    const server = encodeURIComponent(new URL(SERVICE_BASE).pathname);
    await fetch(`${ADD_SPEC}?servers=${server}`, { cache: "no-store" });
    const prepared = await ApiHost.prepareAdd(ADD_SPEC, "pets");
    Assert.ok(!("error" in prepared), JSON.stringify(prepared));
    if ("error" in prepared) return;
    Assert.ok(!ApiHost.tryAdded(prepared).error, "tried");
    await openList("pets");
    const lines = await enterView();
    Assert.equal(lines[0], "state | tried · by you (:api add)");
    Assert.ok(lines.includes("write | off: a try reads only"), lines.join("\n"));
    Assert.ok(lines.includes("only | none: every operation (1)"), lines.join("\n"));
    Assert.ok(
      lines.includes("file | none: a try has no file (:api keep pets writes one)"),
      lines.join("\n"),
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(view()), "Esc returns to the list");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");
    ApiHost.drop("pets");
    ApiHost.forgetTriesForTests();
    await fetch(`${ADD_SPEC}?reset`, { cache: "no-store" });
  });
});

// Behaviour 60, docs/security/12-agents-mcp.md M82: opening the view of a token service whose
// description is not indexed downloads nothing and decrypts nothing; it says `not indexed yet`.
add_task(async function the_view_makes_no_request_and_decrypts_nothing() {
  await fetch(`${ADD_SPEC}?reset`, { cache: "no-store" });
  const counted = `[api.counted]\nspec = "${ADD_SPEC}"\nbase = "${SERVICE_BASE}"\nauth = "token"\n`;
  await withApis(counted, {}, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("counted"));
    Assert.ok(!(await ApiHost.storeToken("counted", TOKEN, s.origin)).error, "a token is stored");
    const fetched = async () =>
      /** @type {{ count: number }} */ (
        await (await fetch(`${ADD_SPEC}?count`, { cache: "no-store" })).json()
      ).count;
    const before = await fetched();
    const get = ApiKeys.get;
    let decrypted = 0;
    ApiKeys.get = async (...args) => {
      decrypted++;
      return get.apply(ApiKeys, args);
    };
    try {
      await openList("counted");
      const lines = await enterView();
      Assert.ok(lines.includes("only | none: every operation (not indexed yet)"), lines.join("\n"));
      Assert.stringMatches(
        lines.find((l) => l.startsWith("token | ")) ?? "",
        /^token \| entered \d{4}-\d\d-\d\d$/,
      );
      Assert.ok(!list()?.textContent?.includes(TOKEN), "the token is never shown");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !shown(view()), "Esc returns to the list");
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !list()?.open, "the list closes");
    } finally {
      ApiKeys.get = get;
    }
    Assert.equal(await fetched(), before, "the description was not downloaded");
    Assert.equal(decrypted, 0, "no token was decrypted");
  });
  await fetch(`${ADD_SPEC}?reset`, { cache: "no-store" });
});

// Behaviour 61, decision 53: each row key does what its command does, with the same question,
// refusals and notice, from the list and from the view; a key that does not apply says why in
// the notice line and leaves the list open.
add_task(async function the_row_keys_run_their_commands_and_say_why_when_they_do_not_apply() {
  const gh =
    `[api.gh]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\nauth = "token"\n` +
    "write = false\nproposed = true\n";
  const broken = 'spec = "https://example.com/openapi.json"\nbase = "http://a.example"\n';
  await withApis(gh, { "broken.toml": broken }, async () => {
    Assert.ok(!("error" in (await ApiHost.index("gh"))), "the description is indexed");
    await openList("gh");
    // recorded-apis decision 69: the hint names the keys that act on the selected row, and
    // follows the selection: a file with an error takes no token, write, confirm or refresh.
    const listHint = () => list()?.querySelector(".vimma-picker-hint")?.textContent;
    Assert.equal(
      listHint(),
      "Enter view · t token · w turn writes on · c confirm · r refresh · l log · o file · " +
        "y name · Y path · d remove · j/k move · / search · Esc close",
      "the hint names the keys of the proposed service's row",
    );
    EventUtils.synthesizeKey("k");
    await until(
      () =>
        listHint() ===
        "Enter view · l log · o file · y name · Y path · d remove · j/k move · / search · Esc close",
      "the broken file's row names only the keys that act on it",
    );
    EventUtils.synthesizeKey("j");
    await until(() => listHint()?.startsWith("Enter view · t token"), "and back on gh");

    // w on a proposed service: the command's refusal, and the list stays open.
    EventUtils.synthesizeKey("w");
    await until(() => noticeText().includes(":api confirm gh"), "w waits for :api confirm");
    Assert.ok(list()?.open, "the list stays open");
    Assert.equal(ApiHost.service("gh")?.write, false, "write is still off");

    // c asks :api confirm's question with the list closed; a y typed as it shows answers
    // nothing (security.dialog_enable_delay, as :api add's question), a later y confirms, and
    // the list comes back.
    await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 500]] });
    EventUtils.synthesizeKey("c");
    await until(() => promptText().includes("confirm API gh?"), "c asks the question");
    Assert.ok(!list()?.open, "the list closed for the question");
    EventUtils.synthesizeKey("y");
    Assert.ok(promptText().includes("confirm API gh?"), "a y at once answers nothing");
    Assert.equal(ApiHost.service("gh")?.proposed, true, "nothing is confirmed");
    await until(() => {
      if (promptText()) EventUtils.synthesizeKey("y");
      return !promptText();
    }, "a y after the delay answers");
    await SpecialPowers.popPrefEnv();
    await until(() => noticeText().includes("gh: confirmed"), "y confirms");
    await until(() => list()?.open, "the list opens again");
    Assert.equal(ApiHost.service("gh")?.proposed, false, "the marker is gone");
    await until(
      () =>
        list()?.querySelector('[aria-selected="true"] .vimma-picker-title')?.textContent === "gh",
      "with the same row selected",
    );

    // Now c does not apply: said, nothing asked, the list open.
    EventUtils.synthesizeKey("c");
    await until(() => noticeText().includes("nothing to confirm"), "c says why");
    Assert.ok(list()?.open && !promptText(), "nothing asked; the list stays");

    EventUtils.synthesizeKey("w");
    await until(() => ApiHost.service("gh")?.write === true, "w turns writes on");
    await until(() => noticeText().includes("gh: write on"), "with the command's notice");
    Assert.ok(list()?.open, "the list stays open");

    EventUtils.synthesizeKey("r");
    await until(
      () => /^gh: (\d+ operations?|unchanged|\d+ new|\d+ gone)/.test(noticeText()),
      "r refreshes the description",
    );

    EventUtils.synthesizeKey("y");
    await until(() => SpecialPowers.getClipboardData("text/plain") === "gh", "y copies the name");
    Assert.equal(noticeText(), "copied the name gh");
    const path = PathUtils.join(
      apisFolder(PathUtils.parent(ConfigHost.path ?? "") ?? ""),
      "gh.toml",
    );
    EventUtils.synthesizeKey("Y", { shiftKey: true });
    await until(() => SpecialPowers.getClipboardData("text/plain") === path, "Y copies the path");
    Assert.stringContains(noticeText(), "copied the path ");

    // The same keys in the view, which is read again after a key that changes the service.
    const lines = await enterView();
    Assert.ok(lines.includes("write | on"), lines.join("\n"));
    EventUtils.synthesizeKey("w");
    await until(() => viewLines().includes("write | off"), "w in the view turns writes off");
    Assert.equal(ApiHost.service("gh")?.write, false);
    Assert.ok(shown(view()), "the view stays");
    // d removes only from the list.
    EventUtils.synthesizeKey("d");
    Assert.ok(shown(view()) && !promptText(), "d in the view asks nothing");

    // t opens the token field in place of the list; Esc leaves it with nothing stored.
    EventUtils.synthesizeKey("t");
    await until(() => shown(tokenField()), "t opens the token field");
    Assert.ok(!list()?.open, "the list closed for the field");
    Assert.stringContains(tokenField()?.textContent ?? "", "token for gh");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(tokenField()), "Esc closes the field");

    // A file with an error: the keys that act on the service say why.
    await openList("broken");
    for (const key of ["t", "w", "c", "r"]) {
      EventUtils.synthesizeKey(key);
      await until(
        () =>
          noticeText() ===
          "broken: apis/broken.toml has an error (Enter shows it); nothing was done",
        `${key} on a broken file says why`,
      );
      Assert.ok(list()?.open, `${key} leaves the list open`);
    }
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");
  });
});

// Behaviour 61, decision 53: o opens the service's file in a tab as a read-only view, as `:config`
// does; never in the agent workspace, where an agent could read it.
add_task(async function o_opens_the_service_file_as_a_read_only_view() {
  const gh = `[api.gh]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
  await withApis(gh, {}, async () => {
    const path = PathUtils.join(
      apisFolder(PathUtils.parent(ConfigHost.path ?? "") ?? ""),
      "gh.toml",
    );
    const url = `view-source:${PathUtils.toFileURI(path)}`;
    await openList("gh");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
    EventUtils.synthesizeKey("o");
    const tab = await opened;
    Assert.ok(!list()?.open, "the list closed");
    const text = await SpecialPowers.spawn(
      tab.linkedBrowser,
      [],
      () => content.document.body.textContent,
    );
    Assert.stringContains(text, `base = "${SERVICE_BASE}"`, "the file's text");
    BrowserTestUtils.removeTab(tab);

    Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
    await VimmaControl.settled();
    const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
    const agentTab = BrowserTestUtils.addTab(gBrowser, "about:blank", {
      userContextId: agent.userContextId,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    const before = gBrowser.selectedTab;
    gBrowser.selectedTab = agentTab;
    /** @type {string[]} */
    const said = [];
    const tabs = gBrowser.tabs.length;
    runApiRowKey(window, "o", "gh.toml", { say: (t) => said.push(t), close: () => {} });
    Assert.equal(gBrowser.tabs.length, tabs, "no tab opens in the agent workspace");
    Assert.deepEqual(said, [
      "gh: o opens the file outside the agent workspace; switch workspace first",
    ]);
    gBrowser.selectedTab = before;
    BrowserTestUtils.removeTab(agentTab);
    Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
    await VimmaControl.settled();
  });
});

// Behaviour 62, decision 54: one log, filtered: `:mcp log <text>` by service, agent or host
// without regard to case, `:api log <name>` and `l` by one service.
add_task(async function mcp_log_with_text_and_api_log_list_only_matching_rows() {
  const two =
    `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n` +
    `[api.other]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n`;
  await withApis(two, {}, async () => {
    const a = await grantedClient("agent-a");
    const b = await grantedClient("Bot-B");
    Assert.equal(await read(a), 200);
    const r = await b.call("agent-api-call", { service: "other", operation: "listPets", args: {} });
    Assert.ok(!r.error, "b reads the other service");

    /** @param {string} line @param {string} title */
    const logOf = async (line, title) => {
      await runCommand(line);
      await until(() => logPicker()?.open, `${line} opens the log`);
      Assert.equal(logPicker()?.querySelector("h1")?.textContent, title, `${line}: its heading`);
      const rows = logRows();
      EventUtils.synthesizeKey("KEY_Escape");
      await until(() => !logPicker()?.open, "the log closes");
      return rows;
    };
    const all = await logOf("mcp log", "Agent calls");
    Assert.ok(all.some((t) => t.includes("fixture")) && all.some((t) => t.includes("other")));

    const fixture = await logOf("mcp log FIXTURE", 'Agent calls with "FIXTURE"');
    Assert.ok(fixture.length > 0, "the service's rows");
    Assert.ok(
      fixture.every((t) => t.includes("fixture") && !t.includes("other")),
      fixture.join("\n"),
    );

    const bot = await logOf("mcp log bot-b", 'Agent calls with "bot-b"');
    Assert.ok(bot.length >= 2 && bot.every((t) => t.startsWith("\u2068Bot-B")), bot.join("\n"));

    const host = new URL(SERVICE_BASE).host;
    const byHost = await logOf(`mcp log ${host}`, `Agent calls with "${host}"`);
    Assert.ok(byHost.some((t) => t.includes("fixture")) && byHost.some((t) => t.includes("other")));
    Assert.ok(
      !byHost.some((t) => t.includes("the list of APIs")),
      "a find of no service has no host",
    );

    // `:api log ` completes each service's name.
    Assert.ok(
      ["log fixture", "log other"].every((c) => apiCompletions().includes(c)),
      "the names complete",
    );
    const api = await logOf("api log other", "Agent calls of API other");
    Assert.ok(api.length > 0 && api.every((t) => t.includes("other")), api.join("\n"));

    await runCommand("mcp log nothing-matches");
    await until(() => logPicker()?.open, "the log opens with no row");
    Assert.deepEqual(logRows(), [], "no row");
    Assert.equal(
      logPicker()?.querySelector(".vimma-picker-empty")?.textContent,
      'No agent calls with "nothing-matches" since :mcp on.',
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !logPicker()?.open, "the log closes");

    // l on a row of :api, and in its view, opens the same filtered log.
    await openList("other");
    EventUtils.synthesizeKey("l");
    await until(() => logPicker()?.open, "l opens the log");
    Assert.ok(!list()?.open, "the list closed");
    Assert.equal(logPicker()?.querySelector("h1")?.textContent, "Agent calls of API other");
    Assert.deepEqual(logRows(), api);
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !logPicker()?.open, "the log closes");
    await openList("other");
    await enterView();
    EventUtils.synthesizeKey("l");
    await until(() => logPicker()?.open, "l in the view opens the log");
    Assert.deepEqual(logRows(), api);
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !logPicker()?.open, "the log closes");
    a.close();
    b.close();
  });
});

const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");

/**
 * Runs `task` with OSKeyStore's decrypt counted: what would ask for a keyring.
 * @param {(decrypted: () => number) => Promise<void>} task
 */
async function countingDecrypts(task) {
  const decrypt = OSKeyStore.decrypt;
  let n = 0;
  OSKeyStore.decrypt = async (...args) => {
    n++;
    return decrypt.apply(OSKeyStore, args);
  };
  try {
    await task(() => n);
  } finally {
    OSKeyStore.decrypt = decrypt;
  }
}

/** The rows of the open list as `state | name | detail`, and its section headings. */
function listLines() {
  return [...(list()?.querySelectorAll(".vimma-picker-heading, [role='option']") ?? [])].map(
    (li) =>
      li.classList.contains("vimma-picker-heading")
        ? `# ${li.textContent}`
        : [...li.querySelectorAll("span")].map((s) => s.textContent ?? "").join(" | "),
  );
}

// Behaviour 63, decision 55: a 401 to a request that carried the token marks the service
// `token refused <time>` on its row and in its view, with one notice that names the command; a
// second 401 says nothing more, a reply below 400 ends the mark, and so does entering the token
// again. The agent's error is unchanged, and nothing shown holds the token.
add_task(async function a_401_marks_the_token_refused_with_one_notice_and_a_success_clears_it() {
  const fixture =
    `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n` +
    `auth = "token"\n`;
  await withApis(fixture, {}, async () => {
    const s = /** @type {{ origin: string }} */ (ApiHost.service("fixture"));
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error, "a token is stored");
    const a = await grantedClient("agent-a");
    const rowOf = async () => (await ApiHost.list()).find((r) => r.name === "fixture");
    // A token service's read asks under a grant until `a` covers the service (behaviour 16).
    const covered = a.request("agent-api-call", { service: "fixture", operation: "listPets" });
    await until(() => AgentGate.waiting.length > 0, "the first read asks");
    AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
      kind: "grant",
      minutes: null,
    });
    Assert.equal((await a.response(covered)).result?.status, 200, "covered");
    Assert.ok(!(await rowOf())?.refused, "no mark before a 401");

    document.getElementById("vimma-notice")?.replaceChildren();
    Assert.equal(await read(a, { case: "status", code: 401 }), 401, "the agent sees the 401");
    await until(
      () => noticeText().includes("fixture: token refused (401), run :api token fixture"),
      "the notice names the service and the command",
    );
    await openList("fixture");
    const row = listLines().find((l) => l.includes("| fixture |")) ?? "";
    Assert.stringMatches(row, /· token refused \d\d:\d\d \(:api token fixture\) ·/, row);
    const lines = await enterView();
    const token = lines.find((l) => l.startsWith("token | ")) ?? "";
    Assert.stringMatches(
      token,
      /^token \| refused \d\d:\d\d, entered \d{4}-\d\d-\d\d \(:api token fixture\) !$/,
      "the view says when, the date entered, the command, in the error colour",
    );
    Assert.ok(!list()?.textContent?.includes(TOKEN), "the token is never shown");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !shown(view()), "Esc returns to the list");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !list()?.open, "the list closes");

    // A second 401 keeps the mark and says nothing more.
    document.getElementById("vimma-notice")?.replaceChildren();
    Assert.equal(await read(a, { case: "status", code: 401, as: "again" }), 401);
    Assert.ok((await rowOf())?.refused, "still marked");
    Assert.ok(!noticeText().includes("token refused"), "no second notice");
    // Another failure is not the token's refusal: the mark stays.
    Assert.equal(await read(a, { case: "status", code: 404 }), 404);
    Assert.ok((await rowOf())?.refused, "a 404 leaves the mark");
    // A reply below 400 ends it.
    Assert.equal(await read(a, { as: "ok" }), 200);
    Assert.ok(!(await rowOf())?.refused, "a 200 ends the mark");

    // The notice is said once for a token entered: a 401 after a 200 marks it again silently, so
    // an agent cannot make Vimma repeat it.
    document.getElementById("vimma-notice")?.replaceChildren();
    Assert.equal(await read(a, { case: "status", code: 401, as: "third" }), 401);
    Assert.ok((await rowOf())?.refused, "marked again");
    Assert.ok(!noticeText().includes("token refused"), "and not said again");
    // The token entered again ends it, and its first 401 is said.
    Assert.ok(!(await ApiHost.storeToken("fixture", TOKEN, s.origin)).error);
    Assert.ok(!(await rowOf())?.refused, "entering the token again ends the mark");
    // Forgetting it ends it as well.
    document.getElementById("vimma-notice")?.replaceChildren();
    Assert.equal(await read(a, { case: "status", code: 401, as: "fourth" }), 401);
    Assert.ok((await rowOf())?.refused, "marked again");
    await until(
      () => noticeText().includes("token refused (401)"),
      "a new token's refusal is said",
    );
    await ApiHost.forgetToken("fixture");
    Assert.ok(!(await rowOf())?.refused, "forgetting the token ends the mark");
    a.close();
  });
});

// Behaviour 64, decision 55: a stored token that no service uses is listed after the services
// under "Tokens without a service", with its name, the origin it is bound to and the date it was
// entered, read without decrypting anything; `d` forgets it after a y/N question.
add_task(async function tokens_without_a_service_are_listed_without_decrypting_and_d_forgets_one() {
  const entry = (/** @type {string} */ base) =>
    `[api.gh]\nspec = "${SERVICE}?description"\nbase = "${base}"\nauth = "token"\n`;
  const gh = entry(SERVICE_BASE);
  ApiHost.setTodayForTests("2026-12-01");
  try {
    await withApis(gh, {}, async () => {
      const s = /** @type {{ origin: string }} */ (ApiHost.service("gh"));
      Assert.ok(!(await ApiHost.storeToken("gh", TOKEN, s.origin)).error, "gh's token");
      // A token whose file was removed, and one stored before Vimma kept its record.
      await ApiKeys.set("old", TOKEN, "https://api.old.example", { entered: "2026-10-02" });
      await ApiKeys.set("legacy", TOKEN, "https://legacy.example");
      // gh's base moves to another origin: its token is bound to the old one.
      const other = SERVICE_BASE.replace("example.com", "example.org");
      await writeApis(PathUtils.parent(ApiHost.file) ?? "", entry(other));
      await ConfigHost.reload();
      try {
        await countingDecrypts(async (decrypted) => {
          await openList("old");
          Assert.deepEqual(listLines(), [
            `kept | gh | ${other} · token not set (:api token gh) · write on · not indexed yet · ${(await ApiHost.list())[0]?.file}`,
            "# Tokens without a service · 3",
            "token | gh | bound to https://example.com · entered 2026-12-01 · its base is on https://example.org now · d forgets it",
            "token | legacy | origin not known (stored before Vimma kept its date) · no service file · d forgets it",
            "token | old | bound to https://api.old.example · entered 2026-10-02 · no service file · d forgets it",
          ]);
          Assert.ok(!list()?.textContent?.includes(TOKEN), "no token is shown");

          // Enter has no view to open on such a row.
          EventUtils.synthesizeKey("KEY_Enter");
          await until(
            () => noticeText().includes("old: a token without a service has no view; d forgets it"),
            "Enter says why",
          );
          Assert.ok(!shown(view()), "no view");
          // The row keys act on a service, which such a row has none of.
          EventUtils.synthesizeKey("w");
          await until(
            () => noticeText().includes("old: a token without a service; only d applies"),
            "w says why",
          );
          Assert.ok(list()?.open, "the list stays open");

          EventUtils.synthesizeKey("d");
          await until(() => promptText().includes("forget the token stored under old"), "d asks");
          Assert.stringContains(
            promptText(),
            "(bound to https://api.old.example, entered 2026-10-02)? a forgotten token cannot be restored y/N",
          );
          EventUtils.synthesizeKey("n");
          await until(
            () => list()?.open && !promptText() && listLines().some((l) => l.includes("| old |")),
            "n: the list again",
          );
          Assert.ok(await ApiKeys.exists("old"), "n keeps the token");

          await selectRow("old");
          EventUtils.synthesizeKey("d");
          await until(() => promptText().includes("forget the token stored under old"), "again");
          EventUtils.synthesizeKey("y");
          await until(() => noticeText().includes("api old: token forgotten"), "forgotten");
          await until(
            () =>
              list()?.open &&
              listLines().length === 4 &&
              !listLines().some((l) => l.includes("| old |")),
            "the list again, without it",
          );
          Assert.equal(await ApiKeys.exists("old"), false, "its login is gone");
          Assert.ok(!(await ApiKeys.records()).has("old"), "and its record");
          Assert.ok(await ApiKeys.exists("legacy"), "the others stay");
          EventUtils.synthesizeKey("KEY_Escape");
          await until(() => !list()?.open, "the list closes");
          Assert.equal(decrypted(), 0, "listing, asking and forgetting decrypted no token");
        });
      } finally {
        await ApiKeys.delete("old");
        await ApiKeys.delete("legacy");
      }
    });
  } finally {
    ApiHost.setTodayForTests(null);
  }
});

// Behaviours 56 and 65, decisions 49 and 56: a refresh that adds operations under a service's
// `only` says how many the user has not seen since they approved, in the notice of `:api
// refresh` and, for the daily revalidation that otherwise says nothing, in a notice of its own,
// once; a service without `only` keeps every operation and has no such count.
add_task(async function new_operations_under_only_show_a_notice() {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  /** What `:messages` lists: this window's notices, oldest first. */
  const notices = () =>
    /** @type {{ notice: { history: { text: string }[] } }} */ (
      VimmaHost._state(window)
    ).notice.history.map((n) => n.text);
  // The history keeps the last 50 (NOTICE_HISTORY), so an earlier file of a full run can leave it
  // full and a count of new notices would not grow: emptied, as browser_vimma_agent_apis_refresh.js
  // does.
  /** @type {{ notice: { history: { text: string }[] } }} */ (
    VimmaHost._state(window)
  ).notice.history = [];
  const FLIP = `${DIR}file_vimma_agent_apis.sjs`;
  /** @param {string} name @param {string} more */
  const flipped = (name, more) =>
    `[api.${name}]\nspec = "${FLIP}?flip"\nbase = "https://example.com/api/v3"\n${more}`;
  await withApis(`${flipped("pets", 'only = ["pet"]\n')}${flipped("all", "")}`, {}, async () => {
    await fetch(`${FLIP}?reset`, { cache: "no-store" });
    try {
      Assert.equal((await ApiHost.refresh("pets")).text, "pets: 2 operations (of 3; only)");
      // The same description, so the same cached index: nothing to download for it.
      Assert.equal((await ApiHost.refresh("all")).text, "all: unchanged");

      await fetch(`${FLIP}?flip=2`, { cache: "no-store" });
      await runCommand("api refresh pets");
      await until(
        () => noticeText() === "pets: 2 new, 1 gone; 2 new operations since you approved",
        "the user's refresh says the count in its notice",
      );
      // The service without only takes the same second version in force, so that the first one
      // coming back below would add an operation to it too.
      Assert.ok("index" in (await ApiHost.index("all")));

      // The daily revalidation, in an agent's call: deletePet comes back, which the user's
      // confirmation of the second version did not see.
      await runCommand("api confirm pets");
      await until(
        () =>
          noticeText() ===
          "pets: confirmed 2 new (addPet, findPetsByStatus) and 1 gone; 3 operations in force",
        ":api confirm records them as seen",
      );
      await fetch(`${FLIP}?flip=1`, { cache: "no-store" });
      for (const file of await IOUtils.getChildren(ApiHost.cacheDir)) {
        const cached = await IOUtils.readJSON(file);
        cached.checked = Date.now() - 2 * 24 * 60 * 60 * 1000;
        await IOUtils.writeJSON(file, cached);
      }
      ApiHost.forgetMemoryForTests();
      const before = notices().length;
      Assert.ok("index" in (await ApiHost.index("pets")), "the revalidation serves the index");
      Assert.equal(notices().length, before, "said by the next poll, not by the agent's call");
      await ConfigHost.reload();
      await until(() => notices().length > before, "the poll says it");
      Assert.deepEqual(notices().slice(before), ["pets: 1 new operation since you approved"]);

      // Said once: the same index again, and the next poll, say nothing more.
      ApiHost.forgetMemoryForTests();
      Assert.ok("index" in (await ApiHost.index("pets")));
      await ConfigHost.reload();
      Assert.equal(notices().length, before + 1, "the count is said once");
      // The service without only, whose index the same download renewed, says nothing.
      ApiHost.forgetMemoryForTests();
      Assert.ok("index" in (await ApiHost.index("all")));
      await ConfigHost.reload();
      Assert.equal(notices().length, before + 1, "nothing for a service without only");
    } finally {
      await fetch(`${FLIP}?reset`, { cache: "no-store" });
    }
  });
});
