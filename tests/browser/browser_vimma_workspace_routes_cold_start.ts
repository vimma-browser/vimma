/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/workspace-routing.md (decision 8), docs/specs/app-routes.md. A link that
// starts Vimma on a profile whose routes were never read (no `vimma.routes.cache` yet) waits for
// the first read of config.toml, then opens as a link from another program does, in the
// workspace its rule names (#1898): the first window's first tab is set up before the read
// arrives, whenever startup wins that race. The command line is run as nsCommandLine::Run runs
// it at a cold start: every command-line handler, in the order of their category entries.

"use strict";

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { WorkspaceRouter } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
);
const { resolveRoutes } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/routes.mjs",
);

const WORK = "https://example.com/";
const CACHE_PREF = "vimma.routes.cache";

const def = (name: string) => WorkspaceStore.definitions.workspaces.find((w) => w.name === name);
const known = (name: string) => def(name) as ContainedWorkspace;
const ww = (win: BrowserWindow = window) => WindowWorkspaces.get(win) as LiveWorkspaces;
const route = (rules: Record<string, string>[]) => WorkspaceRouter.setRoutes(resolveRoutes(rules));

let work: ContainedWorkspace;
let home: ContainedWorkspace;

add_task(async function setup() {
  work = WorkspaceStore.addWorkspace({
    name: "cs-work",
    color: "blue",
    icon: "briefcase",
  }) as ContainedWorkspace;
  home = WorkspaceStore.addWorkspace({
    name: "cs-home",
    color: "green",
    icon: "tree",
  }) as ContainedWorkspace;
  Assert.greater(work.userContextId ?? 0, 0, "work has a container");
  Assert.greater(home.userContextId ?? 0, 0, "home has a container");
  registerCleanupFunction(async () => {
    route([]);
    Services.env.set("VIMMA_FROM", "");
    ww().switchTo({ id: known("main").id });
    for (const w of WorkspaceStore.definitions.workspaces.filter(
      (d) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
    )) {
      await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
    }
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    }
  });
});

/**
 * Runs `args` as a cold start's command line (or `state`'s): each command-line handler in turn,
 * ordered by its category entry as nsCommandLine::Run orders them. The last one (x-default)
 * opens the first window.
 */
function runInitialLaunch(args: string[], state: number = Ci.nsICommandLine.STATE_INITIAL_LAUNCH) {
  const cmdLine = Cu.createCommandLine(args, null, state);
  const entries = [...Services.catMan.enumerateCategory("command-line-handler")]
    .map((e) => ({ name: e.entry, contract: e.value }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const { contract } of entries) {
    Cc[contract].getService(Ci.nsICommandLineHandler).handle(cmdLine);
  }
}

/** As a profile that has never read its config: no rule in memory, none cached. */
function neverRead() {
  route([]);
  Services.prefs.clearUserPref(CACHE_PREF);
}

/** The tab, in any window, whose page is `url`, once there is one. */
async function tabOn(url: string): Promise<MozTabbrowserTab> {
  let found: MozTabbrowserTab | null = null;
  await TestUtils.waitForCondition(() => {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const tab = (win as BrowserWindow).gBrowser?.tabs.find(
        (t) => t.linkedBrowser.currentURI?.spec === url,
      );
      if (tab) {
        found = tab;
        return true;
      }
    }
    return false;
  }, `a tab on ${url}`);
  return found as unknown as MozTabbrowserTab;
}

/** Closes the windows opened since `before`, and every tab of this one but the first. */
async function closeNew(before: Set<unknown>) {
  for (const win of [...Services.wm.getEnumerator("navigator:browser")]) {
    if (!before.has(win)) await BrowserTestUtils.closeWindow(win as BrowserWindow);
  }
  ww().switchTo({ id: known("main").id });
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
}

const windows = () => new Set<unknown>(Services.wm.getEnumerator("navigator:browser"));

add_task(async function a_cold_start_link_waits_for_the_first_read_of_the_routes() {
  const before = windows();
  try {
    neverRead();
    WorkspaceRouter.resetStartupAppForTesting();
    const url = `${WORK}?cold-unread`;
    // Linux: `vimma <url>`, the link a bare argument.
    const opened = BrowserTestUtils.waitForNewWindow();
    runInitialLaunch([url]);
    await opened;
    // config.toml's first read arrives after the first window.
    route([{ domain: "example.com", workspace: "cs-work" }]);
    const tab = await tabOn(url);
    Assert.equal(tab.userContextId, work.userContextId, "the link opens in its rule's workspace");
    Assert.ok(Services.prefs.prefHasUserValue(CACHE_PREF), "the read rules are cached");
  } finally {
    await closeNew(before);
  }
});

add_task(async function a_cold_start_link_from_an_app_waits_with_its_names() {
  const before = windows();
  try {
    neverRead();
    // macOS: AppKit's startup URL as `-url`, the sending app's names in VIMMA_FROM.
    Services.env.set("VIMMA_FROM", "coldapp");
    WorkspaceRouter.resetStartupAppForTesting();
    const url = `${WORK}?cold-unread-app`;
    const opened = BrowserTestUtils.waitForNewWindow();
    runInitialLaunch(["-url", url]);
    await opened;
    route([
      { app: "coldapp", workspace: "cs-home" },
      { domain: "example.com", workspace: "cs-work" },
    ]);
    const tab = await tabOn(url);
    Assert.equal(tab.userContextId, home.userContextId, "the app's rule, above the domain rule");
    Assert.equal(Services.env.get("VIMMA_FROM"), "", "the names are read once and cleared");
  } finally {
    Services.env.set("VIMMA_FROM", "");
    await closeNew(before);
  }
});

add_task(async function a_cold_start_link_with_cached_routes_opens_in_the_first_tab() {
  const before = windows();
  try {
    // A profile that has read its routes before: the cache routes the first tab at once.
    route([{ domain: "example.com", workspace: "cs-work" }]);
    WorkspaceRouter.resetStartupAppForTesting();
    const url = `${WORK}?cold-cached`;
    const opened = BrowserTestUtils.waitForNewWindow({ url });
    runInitialLaunch([url]);
    const win = await opened;
    Assert.equal(win.gBrowser.tabs.length, 1, "one tab");
    Assert.equal(win.gBrowser.selectedTab.userContextId, work.userContextId, "in cs-work");
  } finally {
    await closeNew(before);
  }
});

add_task(async function a_link_from_another_program_during_startup_waits_too() {
  const before = windows();
  try {
    // macOS: an Apple Event that comes once AppKit's startup run loop has stopped reaches the
    // browser as a remote command line, which can be before config.toml's first read.
    neverRead();
    WorkspaceRouter.resetStartupAppForTesting();
    const url = `${WORK}?remote-unread`;
    runInitialLaunch(["-url", url], Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
    Assert.equal(windows().size, before.size, "no empty window for the held line");
    route([{ domain: "example.com", workspace: "cs-work" }]);
    const tab = await tabOn(url);
    Assert.equal(tab.userContextId, work.userContextId, "the link opens in its rule's workspace");
  } finally {
    await closeNew(before);
  }
});

add_task(async function each_held_link_keeps_its_own_programs() {
  const before = windows();
  try {
    neverRead();
    Services.env.set("VIMMA_FROM", "coldapp");
    WorkspaceRouter.resetStartupAppForTesting();
    const first = `${WORK}?held-first`;
    const second = `${WORK}?held-second`;
    const opened = BrowserTestUtils.waitForNewWindow();
    runInitialLaunch(["-url", first]);
    await opened;
    // A second link, from a program that names nothing, while the first is held.
    runInitialLaunch([second], Ci.nsICommandLine.STATE_REMOTE_EXPLICIT);
    route([
      { app: "coldapp", workspace: "cs-home" },
      { domain: "example.com", workspace: "cs-work" },
    ]);
    Assert.equal((await tabOn(first)).userContextId, home.userContextId, "the app's link");
    Assert.equal(
      (await tabOn(second)).userContextId,
      work.userContextId,
      "the next link does not take the first one's names",
    );
  } finally {
    Services.env.set("VIMMA_FROM", "");
    await closeNew(before);
  }
});
