/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, behaviour 77 (Delivery 10, "Additions to managing services").
// `:api add` with no address takes the selected tab's address when that tab shows a JSON
// document and the address passes the rules for `spec`; Vimma downloads the description itself,
// never reads it from the tab, and the question shows the address whole. A tab showing anything
// else, a tab of the agent workspace and a private window are refused, and nothing is asked.

"use strict";

/* global focusContent -- from head.js */
/* global apisFolder -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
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
const { runApi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/api-ops.mjs");

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SPEC = `${DIR}file_vimma_agent_apis_propose.sjs`;
const BASE = DIR.replace(/\/$/, "");
const NOTICE_ID = "vimma-notice";
const NO_JSON = ":api add needs an address: this tab shows no JSON description";

registerCleanupFunction(async () => {
  // Vimma's own downloads ask for the local-network permissions of its request origin.
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
/** The question line's text while it is shown, else "". */
const promptText = () => {
  const el = document.getElementById("vimma-rename");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/**
 * A throwaway config folder with no service, in force for `task` with the feature on; every try
 * ends before and after, as at a restart. The config poll is held off, so that it cannot read
 * the folder while a task's keep writes in it.
 * @param {(paths: { folder: string }) => Promise<void>} task
 */
async function withApis(task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-add-tab");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
      ["security.dialog_enable_delay", 0],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SPEC}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task({ folder: apisFolder(dir) });
  } finally {
    // A tab a failed step left open.
    while (gBrowser.tabs.length > 1)
      BrowserTestUtils.removeTab(gBrowser.tabs[gBrowser.tabs.length - 1]);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    ApiHost.forgetTriesForTests();
    await ApiHost.clearCacheForTests();
    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** How many times the description was fetched, by a tab or by Vimma. */
async function descriptions() {
  const r = await fetch(`${SPEC}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** The names of the `.toml` files of the folder. @param {string} folder */
async function tomlFiles(folder) {
  const children = await IOUtils.getChildren(folder).catch(() => []);
  return children.map((p) => PathUtils.filename(p)).filter((n) => n.endsWith(".toml"));
}

/**
 * `:line` Enter in the selected page, in normal mode.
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
  EventUtils.synthesizeKey("KEY_Enter", {});
}

/** A selected tab on `url`, loaded. @param {string} url */
function openTab(url) {
  return BrowserTestUtils.openNewForegroundTab(gBrowser, url);
}

// Behaviour 77: a tab that shows the description as JSON gives its address, without its
// fragment; Vimma downloads the description itself (what the tab shows is never read: the
// servers changed after the tab loaded give the question's base), and the question shows the
// address whole and takes t, k and n as for a typed address.
add_task(async function api_add_without_an_address_takes_the_json_tabs_address() {
  await withApis(async ({ folder }) => {
    const tab = await openTab(`${SPEC}#/paths`);
    Assert.equal(await descriptions(), 1, "the tab loaded the description");
    // What Vimma downloads now names a server the tab's copy did not.
    const path = new URL(BASE).pathname;
    await fetch(`${SPEC}?servers=${encodeURIComponent(path)}`, { cache: "no-store" });

    await runCommand("api add");
    await until(() => promptText().includes('add API "example"'), "it asks");
    Assert.equal(await descriptions(), 2, "Vimma downloaded the description itself");
    Assert.stringContains(promptText(), `description ${SPEC} ·`, "the address whole, no fragment");
    Assert.stringContains(promptText(), `requests go to ${BASE} ·`, "base from Vimma's download");
    Assert.stringContains(promptText(), "t try until Vimma quits · k keep · n no");
    EventUtils.synthesizeKey("k", {});
    await until(() => !!ApiHost.service("example"), "k keeps it");
    Assert.equal(
      await IOUtils.readUTF8(PathUtils.join(folder, "example.toml")),
      `spec = "${SPEC}"\nbase = "${BASE}"\nwrite = false\n`,
      "no proposed line: the user chose the tab",
    );

    // A name alone after the command names the service, with the tab's address.
    await runCommand("api add pets");
    await until(() => promptText().includes('add API "pets"'), "it asks for the name given");
    EventUtils.synthesizeKey("t", {});
    await until(() => noticeText().includes("pets: tried"), "t tries it");
    Assert.ok(ApiHost.serviceFor("pets", null), "tried for every connection");

    await runCommand("api add cats");
    await until(() => promptText().includes('add API "cats"'), "it asks");
    EventUtils.synthesizeKey("n", {});
    await until(() => noticeText().includes("cats: not added"), "n adds nothing");
    Assert.deepEqual(await tomlFiles(folder), ["example.toml"]);
    BrowserTestUtils.removeTab(tab);
  });
});

// Behaviour 77: a tab that shows no JSON document is refused whatever its address, as is a JSON
// document at an address that fails spec's rules, with the same reason as a typed address; nothing
// is downloaded or asked. A typed address still works from any tab.
add_task(async function api_add_without_an_address_refuses_a_tab_without_a_json_description() {
  await withApis(async ({ folder }) => {
    await fetch(`${SPEC}?type=text/html`, { cache: "no-store" });
    const html = await openTab(SPEC);
    Assert.equal(gBrowser.selectedBrowser.documentContentType, "text/html");
    const loaded = await descriptions();
    await runCommand("api add");
    await until(() => noticeText().includes(NO_JSON), "an HTML page at the same address");
    Assert.equal(promptText(), "", "nothing was asked");
    Assert.equal(await descriptions(), loaded, "nothing was downloaded");
    BrowserTestUtils.removeTab(html);

    await fetch(`${SPEC}?type=text/plain`, { cache: "no-store" });
    const plain = await openTab(SPEC);
    Assert.equal(gBrowser.selectedBrowser.documentContentType, "text/plain");
    await runCommand("api add");
    await until(() => noticeText().includes(NO_JSON), "a text document at the same address");
    Assert.equal(await descriptions(), loaded + 1, "nothing was downloaded");
    BrowserTestUtils.removeTab(plain);

    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    // HTTPS-First would load the https address in place of the http one.
    await SpecialPowers.pushPrefEnv({ set: [["dom.security.https_first", false]] });
    const insecure = SPEC.replace("https://", "http://");
    const http = await openTab(insecure);
    Assert.equal(gBrowser.selectedBrowser.currentURI.spec, insecure, "the tab stays on http");
    await runCommand("api add");
    await until(
      () => noticeText().includes("api add: the address must start with https://"),
      "a JSON document whose address is not https, refused as a typed one",
    );
    Assert.equal(promptText(), "", "nothing was asked");
    Assert.equal(await descriptions(), 1, "only the tab's load reached the server");
    await SpecialPowers.popPrefEnv();

    // From the same tab, a typed address is taken as before.
    await fetch(`${SPEC}?reset`, { cache: "no-store" });
    await runCommand(`api add ${SPEC} typed`);
    await until(() => promptText().includes('add API "typed"'), "a typed address asks");
    EventUtils.synthesizeKey("n", {});
    await until(() => noticeText().includes("typed: not added"), "and n adds nothing");
    BrowserTestUtils.removeTab(http);
    Assert.deepEqual(await tomlFiles(folder), [], "nothing was written");
  });
});

// Behaviour 77: a tab of the agent workspace is refused even on a JSON description, because an
// agent may have chosen its address, and what an agent chooses goes through a proposal; a
// private window has no APIs at all.
add_task(async function api_add_without_an_address_refuses_an_agent_tab_and_a_private_window() {
  await withApis(async ({ folder }) => {
    Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
    await VimmaControl.settled();
    const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
    const tab = BrowserTestUtils.addTab(gBrowser, SPEC, {
      userContextId: agent.userContextId,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SPEC);
    // A conversation's container of Vimma's own agent is the agent workspace's too.
    const uid = Services.uuid.generateUUID().toString().slice(1, -1);
    const conversation = WorkspaceStore.createConversationContainer(uid);
    const chatTab = BrowserTestUtils.addTab(gBrowser, SPEC, {
      userContextId: conversation,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    await BrowserTestUtils.browserLoaded(chatTab.linkedBrowser, false, SPEC);
    const before = gBrowser.selectedTab;
    /** @type {string[]} */
    const said = [];
    let asked = false;
    for (const t of [tab, chatTab]) {
      gBrowser.selectedTab = t;
      Assert.equal(gBrowser.selectedBrowser.documentContentType, "application/json");
      const r = runApi(window, "add", (text) => said.push(text), {
        choose: () => (asked = true),
      });
      Assert.stringContains(r?.text ?? "", "agent workspace", "refused");
      Assert.stringContains(r?.text ?? "", "let the agent propose", "and says what to do");
      Assert.equal(r?.error, true);
    }
    gBrowser.selectedTab = before;
    Assert.ok(!asked, "nothing was asked");
    Assert.deepEqual(said, [], "nothing was downloaded");
    BrowserTestUtils.removeTab(tab);
    BrowserTestUtils.removeTab(chatTab);
    await WorkspaceStore.deleteConversationContainer(uid);
    Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
    await VimmaControl.settled();

    const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      const json = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, SPEC);
      const p = runApi(win, "add", () => {}, { choose: () => (asked = true) });
      Assert.stringContains(p?.text ?? "", "private window", "a private window has no APIs");
      Assert.ok(!asked, "nothing was asked");
      BrowserTestUtils.removeTab(json);
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
    Assert.deepEqual(await tomlFiles(folder), [], "nothing was written");
  });
});
