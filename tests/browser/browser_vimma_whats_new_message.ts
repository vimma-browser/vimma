/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/whats-new.md, Delivery 7: after an update the release notes page opens once,
// selected, as the last tab of the workspace shown, in place of the message Delivery 4 to 6
// showed; `[updates] release_notes` (and `whats_new`, its older name) stops it. Each task is a
// first start: the prefs say which version the profile saw, the test's running version and notes
// stand in for the build's, and _resetForTests starts the session again, as a restart does.

"use strict";

/* global waitUntil, runCommandLine -- from head.js */

const { WhatsNew } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/WhatsNew.sys.mjs",
);
const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);
const { UpdateUi } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/update-ui.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const SEEN = "vimma.whatsnew.seen";
const PAGE = "about:vimma-whatsnew";
const SETUP = "about:vimma-setup";

/**
 * A bundled release, as tools/whats-new writes it.
 */
const rel = (version: string, highlights: string[] = []) => ({
  version,
  date: "2026-12-09",
  firefox: "162.0",
  security: false,
  highlights,
  added: [],
  changed: [],
  fixed: ["a fix"],
});

// 0.3.0 holds no hand-written line: an update to it alone has nothing to tell (decision 10).
const NOTES = {
  releases: [rel("0.3.1", ["The panel opens on the left"]), rel("0.3.0"), rel("0.2.7", ["x"])],
  unreleased: [],
};

const dir = PathUtils.join(PathUtils.tempDir, `vimma-whats-new-message-${Date.now()}`);

/** The tabs that show, or are loading, the page. */
const pageTabs = (win: Window = window) =>
  [...(win as BrowserWindow).gBrowser.tabs].filter(
    (t) =>
      t.linkedBrowser.currentURI.spec === PAGE ||
      // Firefox 163 renames userTypedValue urlbarOverrideValue.
      (t.linkedBrowser.urlbarOverrideValue ?? t.linkedBrowser.userTypedValue) === PAGE,
  );

/** What the window's notice area said this session, for `:messages`. */
const noticesSaid = (win: BrowserWindow = window) =>
  (VimmaHost._state(win) as { notice: { history: { text: string }[] } }).notice.history.map(
    (h) => h.text,
  );

/** The page's document once it has drawn its notes (it loads in the parent process). */
async function pageOf(tab: MozTabbrowserTab) {
  const browser = tab.linkedBrowser;
  await waitUntil(
    () =>
      browser.currentURI.spec === PAGE &&
      browser.contentDocument?.documentElement?.dataset.ready === "true",
    "the page drew its notes",
  );
  return browser.contentDocument as Document;
}

/** Closes every page tab, and every tab but the first, in each window. */
function closePages() {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    for (const tab of pageTabs(win)) BrowserTestUtils.removeTab(tab);
  }
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
}

/**
 * A first start of `running` with these prefs, as after a restart; looks at once whether the
 * page is due, as a new window does.
 * @param start newProfile null: as the build tells it
 */
async function startWith({
  running = "0.3.1",
  seen = null,
  newProfile = false,
  installType,
}: {
  running?: string;
  seen?: string | null;
  newProfile?: boolean | null;
  installType?: string;
}) {
  if (seen === null) Services.prefs.clearUserPref(SEEN);
  else Services.prefs.setStringPref(SEEN, seen);
  Services.prefs.setStringPref("vimma.update.installType", installType ?? "tarball");
  VimmaUpdates._reset();
  UpdateUi._reset();
  WhatsNew._runningForTests = running;
  WhatsNew._newProfileForTests = newProfile;
  WhatsNew._resetForTests();
  UpdateUi._sync();
}

/** The page tab once it opens in `win`. */
async function pageOpens(msg: string, win: Window = window) {
  await waitUntil(() => pageTabs(win).length > 0, msg);
  return pageTabs(win)[0] as MozTabbrowserTab;
}

/**
 * Nothing opens: once the decision is taken, a look at what is due, which opens a page that may
 * open at once, leaves no page tab in any window.
 */
async function nothingOpens(msg: string) {
  UpdateUi._sync();
  await WhatsNew._decisionForTests();
  UpdateUi._sync();
  let pages = 0;
  for (const win of Services.wm.getEnumerator("navigator:browser")) pages += pageTabs(win).length;
  Assert.equal(pages, 0, msg);
}

/**
 * VimmaUpdates' startup check fires once per process, 5 s after the first window, during whichever
 * test runs then: a later run of this file under --repeat, or another file in a suite. Wherever it
 * lands, it must find no check due, or it fetches the real manifest from updates.vimma.dev.
 */
async function startupCheckFindsNoneDue() {
  const before = VimmaUpdates.status().checkedAt;
  await VimmaUpdates._startupCheck();
  Assert.equal(VimmaUpdates.status().checkedAt, before, "the startup check would not check now");
}

add_task(async function setup() {
  await IOUtils.makeDirectory(dir);
  WhatsNew._notesForTests = NOTES;
  // No update check: a config.toml read may start one, and only the install type matters here.
  // Checks stay off in a layer of their own, popped last, after VimmaUpdates has dropped the
  // tarball it cached: the startup check may land anywhere in this file.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.enabled", false]] });
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.installType", "tarball"]] });
  registerCleanupFunction(async () => {
    // The build's own install type first (a source build, which records without opening), so
    // that a decision taken again after the reset below opens nothing in a later test.
    await SpecialPowers.popPrefEnv();
    VimmaUpdates._reset();
    await SpecialPowers.popPrefEnv();
    await startupCheckFindsNoneDue();
    WhatsNew._notesForTests = null;
    WhatsNew._runningForTests = null;
    WhatsNew._newProfileForTests = null;
    WhatsNew._resetForTests();
    Services.prefs.clearUserPref(SEEN);
    VimmaUpdates._reset();
    closePages();
    await IOUtils.remove(dir, { recursive: true });
  });
});

add_task(async function after_an_update_the_page_opens_selected_as_the_last_tab() {
  // Decision 18: no feature pref holds it back.
  Assert.equal(
    Services.prefs.getDefaultBranch("").getPrefType("vimma.feature.whatsNew"),
    Services.prefs.PREF_INVALID,
    "no feature pref is left",
  );
  const first = gBrowser.tabs[0] as MozTabbrowserTab;
  const second = BrowserTestUtils.addTab(gBrowser, "about:blank");
  const third = BrowserTestUtils.addTab(gBrowser, "about:blank");
  gBrowser.selectedTab = first;
  const said = noticesSaid().length;
  await startWith({ seen: "0.2.7" });
  const tab = await pageOpens("behaviour 11: the page opens after an update");
  Assert.equal(gBrowser.selectedTab, tab, "behaviour 12: selected");
  Assert.deepEqual(
    [...gBrowser.visibleTabs],
    [first, second, third, tab],
    "the last tab of the workspace shown; the restored tabs keep their order",
  );
  Assert.equal(tab.owner, first, "decision 20: owned by the tab selected before it");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is seen");
  const doc = await pageOf(tab);
  Assert.equal(
    doc.querySelector("main h2")?.textContent?.trim(),
    "Since 0.2.7",
    "decision 5: it opens on the releases since the seen version",
  );
  Assert.deepEqual(noticesSaid().slice(said), [], "decision 21: no message, and none in :messages");

  BrowserTestUtils.removeTab(tab);
  Assert.equal(gBrowser.selectedTab, first, "closing it selects the tab selected before it");

  await startWith({ seen: Services.prefs.getStringPref(SEEN) });
  await nothingOpens("once per version, across restarts");
  closePages();
});

add_task(async function an_open_page_is_selected_and_no_second_one_opens() {
  const open = BrowserTestUtils.addTab(gBrowser, PAGE);
  await BrowserTestUtils.browserLoaded(open.linkedBrowser, false, PAGE);
  gBrowser.selectedTab = gBrowser.tabs[0] as MozTabbrowserTab;
  await startWith({ seen: "0.2.7" });
  await waitUntil(() => gBrowser.selectedTab === open, "the open page is selected");
  Assert.equal(pageTabs().length, 1, "no second page");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is seen");
  closePages();
});

add_task(async function whatsnew_records_and_the_next_update_opens_on_its_releases_only() {
  // 0.3.0 alone has no hand-written line, so its start opens nothing (decision 10); `:whatsnew`
  // there records it, so the update to 0.3.1 groups one release, not the two since 0.2.7.
  await startWith({ running: "0.3.0", seen: "0.2.7" });
  await nothingOpens("nothing to tell about 0.3.0");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  BrowserTestUtils.removeTab(await opened);
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.0", "the page recorded the running one");
  await startWith({ running: "0.3.1", seen: Services.prefs.getStringPref(SEEN) });
  const doc = await pageOf(await pageOpens("the next update opens the page"));
  Assert.equal(doc.querySelector("main h2")?.textContent?.trim(), "Since 0.3.0", "since 0.3.0");
  closePages();
});

add_task(async function an_update_with_nothing_to_tell_keeps_the_seen_version() {
  await startWith({ running: "0.3.0", seen: "0.2.7" });
  await nothingOpens("decision 10: no hand-written line, no page");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "the next page groups it too");
  await startWith({ running: "0.3.1", seen: "0.2.7" });
  const doc = await pageOf(await pageOpens("the next update opens the page"));
  Assert.equal(doc.querySelector("main h2")?.textContent?.trim(), "Since 0.2.7", "both releases");
  closePages();
});

add_task(async function a_profile_from_before_the_feature_gets_the_page_once() {
  await startWith({ seen: null });
  const doc = await pageOf(await pageOpens("behaviour 10: the page opens"));
  Assert.equal(
    doc.querySelector("main h2")?.textContent?.trim(),
    "This version",
    "on the running release alone",
  );
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is seen");
  closePages();
  await startWith({ seen: "garbled" });
  await pageOpens("an unparsable seen version counts as none");
  closePages();
});

add_task(async function a_new_profile_records_silently() {
  await startWith({ seen: null, newProfile: true });
  await nothingOpens("behaviour 2: no page");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is recorded");
});

add_task(async function a_profile_started_only_with_an_address_counts_as_new() {
  // Firefox sets its first-run signal only for a first window opened without an address, and
  // saves its milestone then; a profile whose starts all named one has no milestone.
  const handler = Cc["@mozilla.org/browser/clh;1"].getService(Ci.nsIBrowserHandler);
  const firstRun = handler.firstRunProfile;
  handler.firstRunProfile = false;
  await SpecialPowers.pushPrefEnv({ clear: [["browser.startup.homepage_override.mstone"]] });
  try {
    await startWith({ seen: null, newProfile: null });
    await nothingOpens("decision 15: no page");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is recorded");
  } finally {
    handler.firstRunProfile = firstRun;
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function an_existing_profile_with_the_first_run_signal_off_gets_the_page() {
  const handler = Cc["@mozilla.org/browser/clh;1"].getService(Ci.nsIBrowserHandler);
  const firstRun = handler.firstRunProfile;
  handler.firstRunProfile = false;
  try {
    await startWith({ seen: null, newProfile: null });
    await pageOpens("a milestone and no first run: not new");
  } finally {
    handler.firstRunProfile = firstRun;
    closePages();
  }
});

add_task(async function turned_off_while_the_decision_is_taken_it_is_recorded_instead() {
  await startWith({ seen: "0.2.7" });
  // The decision is under way (it waits for the notes and the restore): config.toml now says
  // release_notes = false.
  WhatsNew.configure({ releaseNotes: false });
  try {
    await nothingOpens("behaviour 14: the setting read last decides");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "recorded instead");
  } finally {
    WhatsNew.configure({ releaseNotes: true });
  }
});

add_task(async function a_downgrade_resets_silently_and_an_equal_version_does_nothing() {
  await startWith({ running: "0.3.0", seen: "0.3.1" });
  await nothingOpens("behaviour 6: no page after a downgrade");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.0", "the seen version is the running one");
  await startWith({ running: "0.3.0", seen: "0.3.0" });
  await nothingOpens("no page for the same version");
});

add_task(async function a_source_build_records_without_a_page() {
  await startWith({ seen: "0.2.7", installType: "source" });
  await nothingOpens("behaviour 8: no page");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "recorded, so it is not replayed");
});

add_task(async function release_notes_false_stops_the_page_and_whatsnew_still_works() {
  const file = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(file, "[updates]\nrelease_notes = false\n");
  await ConfigHost.reload(file);
  try {
    Assert.deepEqual(ConfigHost.warnings, [], "the file loads without a warning");
    await startWith({ seen: "0.2.7" });
    await nothingOpens("behaviour 14: no page");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "still recorded");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
    await runCommandLine("whatsnew");
    BrowserTestUtils.removeTab(await opened);
  } finally {
    await ConfigHost.reload();
  }
  await startWith({ seen: "0.3.1" });
  await nothingOpens("turned back on, it does not replay old releases");
});

add_task(async function whats_new_the_older_name_still_stops_the_page() {
  // Decision 17: 0.1.32 and 0.1.33 documented `whats_new`; a file that sets it loads, with a
  // warning that names release_notes, and has the same effect. release_notes decides over it.
  const file = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(file, "[updates]\nwhats_new = false\n");
  await ConfigHost.reload(file);
  try {
    Assert.deepEqual(ConfigHost.errors, [], "the file loads");
    Assert.deepEqual(
      ConfigHost.warnings.map((w) => [w.path, w.message]),
      [
        [
          "updates.whats_new",
          '"whats_new" is the older name of "release_notes" and still works; ' +
            "rename it to release_notes",
        ],
      ],
      "with a warning that names release_notes",
    );
    await startWith({ seen: "0.2.7" });
    await nothingOpens("whats_new = false stops the page");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "still recorded");

    await IOUtils.writeUTF8(file, "[updates]\nwhats_new = false\nrelease_notes = true\n");
    await ConfigHost.reload(file);
    await startWith({ seen: "0.2.7" });
    await pageOpens("release_notes = true decides");
  } finally {
    closePages();
    await ConfigHost.reload();
  }
});

add_task(async function turned_off_while_the_page_waits_it_is_recorded_instead() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const file = PathUtils.join(dir, "config.toml");
  try {
    await SimpleTest.promiseFocus(priv);
    await startWith({ seen: "0.2.7" });
    await waitUntil(() => WhatsNew.due(), "the page waits for a normal window");
    await IOUtils.writeUTF8(file, "[updates]\nrelease_notes = false\n");
    await ConfigHost.reload(file);
    Assert.ok(!WhatsNew.due(), "it no longer waits");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await ConfigHost.reload();
  }
  await SimpleTest.promiseFocus(window);
  await nothingOpens("nothing opens once a normal window is in front");
});

add_task(async function a_private_window_gets_no_page_and_it_waits_for_a_normal_one() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await SimpleTest.promiseFocus(priv);
    await startWith({ seen: "0.2.7" });
    await nothingOpens("decision 23: no page in a private window");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
  }
  await SimpleTest.promiseFocus(window);
  const tab = await pageOpens("it opens in the normal window in front");
  Assert.equal(gBrowser.selectedTab, tab, "selected there");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded then");
  closePages();
});

add_task(async function it_waits_while_the_agent_workspace_is_shown() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  const first = WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace;
  try {
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await startWith({ seen: "0.2.7" });
    await nothingOpens("decision 23: no page over the agent workspace");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
    ww.switchTo({ id: first.id });
    const tab = await pageOpens("it opens once a user workspace is shown");
    Assert.notEqual(tab.userContextId, agent.userContextId, "not in the agent workspace");
    Assert.equal(gBrowser.selectedTab, tab, "selected in the workspace shown");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded then");
  } finally {
    if (ww.model.active !== first.id) ww.switchTo({ id: first.id });
    for (const tab of [...gBrowser.tabs]) {
      if (tab.userContextId === agent.userContextId) BrowserTestUtils.removeTab(tab);
    }
    closePages();
  }
});

add_task(async function it_waits_over_a_page_in_dom_full_screen() {
  // The attribute the window carries while a page is in DOM full screen (browser-fullScreen).
  document.documentElement.setAttribute("inDOMFullscreen", "true");
  try {
    await startWith({ seen: "0.2.7" });
    await nothingOpens("decision 23: no page under a full-screen page");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
  } finally {
    document.documentElement.removeAttribute("inDOMFullscreen");
  }
  UpdateUi._sync();
  await pageOpens("it opens once full screen is left");
  closePages();
});

add_task(async function with_the_setup_selected_it_opens_last_without_the_selection() {
  const after = BrowserTestUtils.addTab(gBrowser, "about:blank");
  // Selected as SetupHost.offer does, and not waited for: the offer comes at the window's delayed
  // startup, so the page may be due while the setup still loads.
  const setup = BrowserTestUtils.addTab(gBrowser, SETUP);
  gBrowser.selectedTab = setup;
  try {
    await startWith({ seen: "0.2.7" });
    const tab = await pageOpens("decision 26: the page opens");
    Assert.deepEqual(
      [...gBrowser.visibleTabs].slice(-3),
      [after, setup, tab],
      "as the last tab, after the tabs that were there",
    );
    Assert.equal(gBrowser.selectedTab, setup, "and the setup stays selected");
  } finally {
    closePages();
  }
});

add_task(async function a_popup_gets_no_page_and_it_waits_for_a_window_with_tabs() {
  // A window without a tab strip, as a page's window.open with popup features gives.
  await SpecialPowers.pushPrefEnv({ set: [["dom.disable_open_during_load", false]] });
  const tab = BrowserTestUtils.addTab(gBrowser, "https://example.com/");
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  const opened = BrowserTestUtils.waitForNewWindow();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.open("https://example.com/", "_blank", "popup,width=400,height=300");
  });
  const popup = (await opened) as BrowserWindow;
  try {
    Assert.ok(!popup.toolbar.visible, "the window has no tab strip");
    await SimpleTest.promiseFocus(popup);
    await startWith({ seen: "0.2.7" });
    await nothingOpens("decision 23: no page in a popup");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
  } finally {
    await BrowserTestUtils.closeWindow(popup);
    BrowserTestUtils.removeTab(tab);
    await SpecialPowers.popPrefEnv();
  }
  await SimpleTest.promiseFocus(window);
  await pageOpens("it opens in the normal window in front");
  closePages();
});
