/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/local-text-files.md, behaviour 11 and decision 9 (#2744, delivery 2):
// `:viewsource <path>` opens a local file of any kind under view-source: in a new tab, with `~`
// and a path relative to the tab's own folder; a missing file, a folder, a device and the agent
// workspace get a notice instead. The home folder is the test's own temporary folder.

/* global FileUtils -- the browser window's */
/* global waitUntil, runCommandLine, waitForNotice, vimmaStateOf, focusContent -- from head.js */

"use strict";

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const home = PathUtils.join(PathUtils.tempDir, `vimma-viewsource-${Date.now()}`);
const realHome = Services.dirsvc.get("Home", Ci.nsIFile);

const TOML = '# vimma-viewsource-toml\n[ui]\ntabline = "auto"\n';

// The directory service is an nsIProperties too; the harness's types name only its `get`.
const props = Services.dirsvc as unknown as {
  set(key: string, file: unknown): void;
  undefine(key: string): void;
};

/** Points the home folder at `dir`, as `$HOME` would, for `~` in the command. */
function useHome(dir: string) {
  props.undefine("Home");
  props.set("Home", new FileUtils.File(dir));
}

/** The tabs past the first, closed; the notice hidden. */
function tidy() {
  while (gBrowser.tabs.length > 1) gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  vimmaStateOf(window).notice.hide();
}

/** Runs `:line` and resolves with the new tab once it shows `url`, and with its text. */
async function openedBy(line: string, url: string) {
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
  await runCommandLine(line);
  const tab = await opened;
  const text = await SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.document.body?.textContent ?? "",
  );
  return { tab, text };
}

add_task(async function setup() {
  await IOUtils.makeDirectory(PathUtils.join(home, "My Notes"), { createAncestors: true });
  await IOUtils.writeUTF8(PathUtils.join(home, "x.toml"), TOML);
  await IOUtils.write(
    PathUtils.join(home, "My Notes", "data.bin"),
    new Uint8Array([0x76, 0x69, 0x6d, 0x6d, 0x61, 0x00, 0x01, 0x02]),
  );
  useHome(home);
  registerCleanupFunction(async () => {
    props.undefine("Home");
    props.set("Home", realHome);
    tidy();
    await IOUtils.remove(home, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function viewsource_tilde_opens_the_file_under_view_source() {
  const url = `view-source:${PathUtils.toFileURI(PathUtils.join(home, "x.toml"))}`;
  const before = gBrowser.selectedTab;
  const { tab, text } = await openedBy("viewsource ~/x.toml", url);
  Assert.equal(tab.linkedBrowser.currentURI.spec, url, "the tab shows view-source:file://…");
  Assert.ok(text.includes("vimma-viewsource-toml"), "with the file's text");
  Assert.notEqual(tab, before, "in a new tab, as gf opens a page's source");
  tidy();
});

add_task(async function a_binary_file_in_a_folder_with_a_space_opens_as_text_too() {
  const path = PathUtils.join(home, "My Notes", "data.bin");
  const url = `view-source:${PathUtils.toFileURI(path)}`;
  Assert.ok(url.includes("My%20Notes"), "the space is escaped in the address");
  const { text } = await openedBy(`viewsource ${path}`, url);
  Assert.ok(text.startsWith("vimma"), "the file's bytes show as text, whatever its extension");
  tidy();
});

add_task(async function a_relative_path_starts_at_the_tabs_own_folder() {
  const folder = `${PathUtils.toFileURI(PathUtils.join(home, "My Notes"))}/`;
  await BrowserTestUtils.openNewForegroundTab(gBrowser, folder);
  const url = `view-source:${PathUtils.toFileURI(PathUtils.join(home, "My Notes", "data.bin"))}`;
  await openedBy("viewsource data.bin", url);
  tidy();
});

add_task(async function a_missing_file_a_folder_and_a_device_get_a_notice() {
  const tabs = gBrowser.tabs.length;
  await runCommandLine("viewsource ~/missing.toml");
  await waitForNotice("no such file: ~/missing.toml");
  await runCommandLine("viewsource ~/My Notes");
  await waitForNotice("~/My Notes is a folder: :open shows its listing");
  await runCommandLine("viewsource /dev/zero");
  await waitForNotice("/dev/zero is not a regular file");
  await runCommandLine("viewsource https://example.com/x.toml");
  await waitForNotice(":viewsource takes a local path, such as ~/notes.toml");
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
});

add_task(async function the_path_completes_from_the_typed_folder() {
  const state = vimmaStateOf(window);
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey(":", { shiftKey: true });
  await waitUntil(() => VimmaHost._mode(state) === "command", "the command line opens");
  EventUtils.sendString("viewsource ~/");
  const names = () =>
    [...document.querySelectorAll("#vimma-cmdline [role=option] .vimma-cmdline-name")].map(
      (el) => el.textContent,
    );
  await waitUntil(
    () => names().includes("x.toml") && names().includes("My Notes/"),
    "the home folder's names are listed",
  );
  EventUtils.sendString("x");
  await waitUntil(() => names().join() === "x.toml", "only the names that start with x");
  EventUtils.synthesizeKey("KEY_Tab");
  const input = document.getElementById("vimma-cmdline-input") as HTMLInputElement;
  Assert.equal(input.value, "viewsource ~/x.toml", "Tab completes the path");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => VimmaHost._mode(state) !== "command", "the command line closes");
});

add_task(async function the_agent_workspace_gets_no_local_file() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  try {
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const tabs = gBrowser.tabs.length;
    await runCommandLine("viewsource ~/x.toml");
    await waitForNotice(":viewsource opens no local file in the agent workspace");
    Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  } finally {
    ww.switchTo({ id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id });
    tidy();
  }
});

add_task(async function a_chain_that_switches_to_the_agent_workspace_opens_nothing_there() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  try {
    await runCommandLine(`viewsource ~/x.toml | workspace ${agent.name}`);
    await waitUntil(() => ww.model.active === agent.id, "the chain went on to the agent workspace");
    const url = `view-source:${PathUtils.toFileURI(PathUtils.join(home, "x.toml"))}`;
    // The file opened in the workspace it was typed in, before the chain's next step.
    const shown = (t: MozTabbrowserTab) =>
      t.linkedBrowser.currentURI?.spec === url ||
      (t.linkedBrowser as MozTabBrowser).userTypedValue === url;
    await waitUntil(() => gBrowser.tabs.some(shown), "the file opened");
    Assert.ok(
      !gBrowser.tabs.some((t) => shown(t) && t.userContextId === agent.userContextId),
      "not in the agent workspace",
    );
  } finally {
    ww.switchTo({ id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id });
    tidy();
  }
});
