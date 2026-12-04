/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/vimma-mcp.md decision 31 b and its note on when the folder is made (#1984);
// docs/security/12-agents-mcp.md M12. The agent download folder is checked and made only once
// config.toml has been read, and only while agents are on, a tab of the agent workspace is open,
// or at the first agent save; until it is checked, an agent tab's bytes go to the profile's
// refusal folder. The default is `vimma-agent` in the system's downloads folder (Firefox's
// `DfltDwnld`, which follows XDG_DOWNLOAD_DIR), not a fixed `~/Downloads`.
//
// The home and downloads folders are the directory service's, set to a throwaway folder here, so
// that nothing is made in the real ones. It sits in the real home because a quarantine is never
// in /tmp (M12), and is removed afterwards (a run that crashes first leaves `~/vimma-test-home*`).

"use strict";

const { AgentDownloads } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { parseConfig } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);

// The directory service is an nsIProperties too; the harness's types name only its `get`.
const props =
  /** @type {{ set(key: string, file: unknown): void, undefine(key: string): void }} */ (
    /** @type {unknown} */ (Services.dirsvc)
  );
/** Where an agent tab's download goes while the folder is unchecked or not usable. */
const refused = PathUtils.join(PathUtils.profileDir, "vimma-agent-refused");

let fakeHome = "";
/**
 * The fake system downloads folder, as XDG_DOWNLOAD_DIR="$HOME/dl" gives it: not `downloads`,
 * which is `~/Downloads` itself on a case-insensitive file system (macOS).
 */
let xdg = "";

/**
 * Forgets the directory service's value for `key`, so that its provider gives it again. A key
 * never asked for, or one its provider does not cache (`DfltDwnld`), has none to forget.
 * @param {string} key
 */
function unsetDir(key) {
  try {
    props.undefine(key);
  } catch {
    // Not cached.
  }
}

/** @param {string} key @param {string} path */
function setDir(key, path) {
  unsetDir(key);
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  props.set(key, file);
}

/**
 * `[mcp]` as a read of config.toml gives it.
 * @param {string} [dir]  `download_dir`, or the default when left out
 */
function readConfig(dir) {
  const text = ["schema = 2", "[mcp]", ...(dir ? [`download_dir = ${JSON.stringify(dir)}`] : [])];
  const r = parseConfig(`${text.join("\n")}\n`);
  Assert.deepEqual(r.errors, [], "the config parses");
  if (!r.config) throw new Error("no config");
  McpHost.configure(r.config.mcp);
}

/** @param {boolean} on */
async function agents(on) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** @param {string} path */
const exists = (path) => IOUtils.exists(path);

add_task(async function setup() {
  const saved = McpHost.config;
  fakeHome = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-home",
  );
  xdg = PathUtils.join(fakeHome, "dl");
  await IOUtils.makeDirectory(xdg);
  registerCleanupFunction(async () => {
    unsetDir("DfltDwnld");
    unsetDir("Home");
    AgentDownloads._forgetFolderForTests();
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    McpHost.configure(saved);
    await VimmaControl.settled();
    await IOUtils.remove(fakeHome, { recursive: true });
  });
  setDir("Home", fakeHome);
  setDir("DfltDwnld", xdg);
});

add_task(async function test_no_folder_before_config_toml_is_read() {
  await agents(true);
  // Startup: the agent pages' hooks check the folder before config.toml has been read.
  McpHost.configure(null);
  await AgentDownloads.ensureQuarantine();
  Assert.ok(!(await exists(PathUtils.join(fakeHome, "Downloads"))), "no ~/Downloads is made");
  Assert.ok(!(await exists(PathUtils.join(xdg, "vimma-agent"))), "nor the default folder");
  Assert.equal(AgentDownloads.overrideDir(), refused, "an agent tab's bytes go nowhere unchecked");
  const early = await AgentDownloads.saveFolder();
  Assert.ok(early.problem?.includes("config.toml"), `a save is refused: ${early.problem}`);
  Assert.ok(!(await exists(PathUtils.join(xdg, "vimma-agent"))), "and makes no folder");

  // The read: only the folder it names is made.
  const mine = PathUtils.join(fakeHome, "mine", "agent");
  readConfig(mine);
  await AgentDownloads.ensureQuarantine();
  Assert.ok(await exists(mine), "the configured folder is made");
  Assert.equal(((await IOUtils.stat(mine)).permissions ?? 0) & 0o777, 0o700, "private");
  Assert.ok(!(await exists(PathUtils.join(fakeHome, "Downloads"))), "still no ~/Downloads");
  Assert.ok(!(await exists(PathUtils.join(xdg, "vimma-agent"))), "nor the default folder");
  Assert.equal(AgentDownloads.overrideDir(), mine, "agent tabs download into it");
});

add_task(async function test_agents_off_make_no_folder_until_the_first_agent_use() {
  await agents(false);
  const later = PathUtils.join(fakeHome, "later");
  readConfig(later);
  await AgentDownloads.ensureQuarantine();
  Assert.ok(!(await exists(later)), "agents off: no folder");
  Assert.equal(AgentDownloads.overrideDir(), refused, "and agent tabs' bytes go nowhere unchecked");

  // The first agent save (or download) checks and makes it.
  const folder = await AgentDownloads.saveFolder();
  Assert.equal(folder.problem, null, "usable");
  Assert.equal(folder.dir, later, "the configured folder");
  Assert.ok(await exists(later), "made at the first use");
  Assert.equal(AgentDownloads.overrideDir(), later, "agent tabs download into it from then on");

  // A tab of the agent workspace is an agent use too: its folder is checked at once, so that a
  // download Firefox opens without the dialog (written straight to the tab's folder) lands in it.
  const tabs = PathUtils.join(fakeHome, "tabs");
  readConfig(tabs);
  await AgentDownloads.ensureQuarantine();
  Assert.ok(!(await exists(tabs)), "agents off, no agent tab: no folder");
  const agent = WorkspaceStore.agent;
  Assert.ok(agent?.userContextId, "the agent workspace has a container");
  const tab = gBrowser.addTab("about:blank", {
    userContextId: agent?.userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  registerCleanupFunction(() => {
    if (!tab.closing && tab.linkedBrowser) BrowserTestUtils.removeTab(tab);
  });
  await TestUtils.waitForCondition(() => IOUtils.exists(tabs), "made for the agent tab");
  await TestUtils.waitForCondition(
    () => tab.linkedBrowser.browsingContext?.downloadFolderOverride === tabs,
    "and the tab downloads into it",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function test_the_default_is_vimma_agent_in_the_system_downloads_folder() {
  await agents(true);
  readConfig();
  Assert.equal(McpHost.config?.downloadDir, "<downloads>/vimma-agent", "the default, as written");
  await AgentDownloads.ensureQuarantine();
  const dir = PathUtils.join(xdg, "vimma-agent");
  Assert.ok(await exists(dir), "made in the system's downloads folder");
  Assert.ok(!(await exists(PathUtils.join(fakeHome, "Downloads"))), "no ~/Downloads");
  Assert.equal(AgentDownloads.overrideDir(), dir, "agent tabs download into it");
  const folder = await AgentDownloads.saveFolder();
  Assert.equal(folder.shown, "~/dl/vimma-agent", "shown with ~");

  // Never the downloads folder itself, however it is named.
  readConfig(xdg);
  const problem = (await AgentDownloads.saveFolder()).problem;
  Assert.equal(problem, "must not be the Downloads folder itself", "the folder itself is refused");
  Assert.equal(AgentDownloads.overrideDir(), refused, "and agent tabs' bytes go to the refusal");
  await agents(false);
});

// An earlier check of the folder is no check of a folder `[mcp]` does not name yet: while
// config.toml is unread, agent tabs' bytes go to the refusal folder even when the default's
// folder was checked before (as a test before this one may leave it).
add_task(async function test_an_unread_config_reuses_no_earlier_check() {
  await agents(true);
  readConfig();
  await AgentDownloads.ensureQuarantine();
  const dir = PathUtils.join(xdg, "vimma-agent");
  Assert.equal(AgentDownloads.overrideDir(), dir, "the default's folder, checked");
  McpHost.configure(null);
  Assert.equal(AgentDownloads.overrideDir(), refused, "unread: the refusal folder");
  await agents(false);
});
