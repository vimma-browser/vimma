/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/whats-new.md, Delivery 4 to 6: the message after an update, on by default, and
// `[updates] release_notes`, with `whats_new` read as its older name. Each task is a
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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const SEEN = "vimma.whatsnew.seen";
const PAGE = "about:vimma-whatsnew";

/**
 * A bundled release, as tools/whats-new writes it.
 * @param {string} version
 * @param {string[]} [highlights]
 */
const rel = (version, highlights = []) => ({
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

/** @param {Window} [win] */
const notice = (win = window) =>
  /** @type {HTMLElement | null} */ (win.document.getElementById("vimma-notice"));
/** The notice's text while it shows, else "". @param {Window} [win] */
const shown = (win = window) => {
  const n = notice(win);
  return n?.matches(":popover-open") ? (n.textContent ?? "") : "";
};

/**
 * A first start of `running` with these prefs, as after a restart; looks at once whether the
 * message is due, as a new window does.
 * @param {{ running?: string, seen?: string | null, newProfile?: boolean | null,
 *   installType?: string }} start  newProfile null: as the build tells it
 */
async function startWith({ running = "0.3.1", seen = null, newProfile = false, installType }) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) notice(win)?.hidePopover?.();
  if (seen === null) Services.prefs.clearUserPref(SEEN);
  else Services.prefs.setStringPref(SEEN, seen);
  Services.prefs.setStringPref("vimma.update.installType", installType ?? "tarball");
  VimmaUpdates._reset();
  // No message of an earlier test, such as the update message, holds this one back.
  UpdateUi._reset();
  WhatsNew._runningForTests = running;
  WhatsNew._newProfileForTests = newProfile;
  WhatsNew._resetForTests();
  UpdateUi._sync();
}

/**
 * Nothing shows: once the decision is taken, a look at what is due, which shows a message that
 * may show at once, leaves none.
 * @param {string} msg @param {Window} [win]
 */
async function noMessage(msg, win = window) {
  UpdateUi._sync();
  await WhatsNew._decisionForTests();
  UpdateUi._sync();
  Assert.ok(!shown(win).includes(":whatsnew"), msg);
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
    // The build's own install type first (a source build, which records without a message), so
    // that a decision taken again after the reset below shows nothing in a later test.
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
    await IOUtils.remove(dir, { recursive: true });
  });
});

add_task(async function with_the_default_prefs_the_message_shows() {
  // Decision 18: no feature pref holds the message back.
  Assert.equal(
    Services.prefs.getDefaultBranch("").getPrefType("vimma.feature.whatsNew"),
    Services.prefs.PREF_INVALID,
    "no feature pref is left",
  );
  await startWith({ seen: "0.2.7" });
  await waitUntil(() => shown().includes(":whatsnew"), "the message shows after an update");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and records the running version");

  // `:whatsnew` records the notes as seen (behaviour 1), so the next update does not tell of
  // releases already read: read at 0.3.0, the update to 0.3.1 counts one release, not the two
  // since 0.2.7. 0.3.0 alone has no hand-written line, so its start shows nothing (decision 10).
  await startWith({ running: "0.3.0", seen: "0.2.7" });
  await noMessage("nothing to tell about 0.3.0");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  BrowserTestUtils.removeTab(await opened);
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.0", "the page recorded the running one");
  await startWith({ running: "0.3.1", seen: Services.prefs.getStringPref(SEEN) });
  await waitUntil(() => shown().includes(":whatsnew"), "the next update is told");
  Assert.equal(
    shown(),
    "Vimma 0.3.1 · :whatsnew shows what changed",
    "only the release after the one the page showed",
  );
});

add_task(async function after_an_update_one_message_names_the_version_and_the_count() {
  const focused = document.activeElement;
  await startWith({ seen: "0.2.7" });
  await waitUntil(() => shown().includes(":whatsnew"), "behaviour 3: the message shows");
  Assert.equal(
    shown(),
    "Vimma 0.3.1 · :whatsnew shows what changed in 2 releases",
    "the running version, :whatsnew and the releases since the seen one",
  );
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is seen");
  Assert.equal(document.activeElement, focused, "it takes no focus");

  // :whatsnew still groups the releases since the version seen before the message.
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  const tab = await opened;
  await waitUntil(
    () => tab.linkedBrowser.contentDocument?.documentElement?.dataset.ready === "true",
    "the page drew its notes",
  );
  Assert.equal(
    tab.linkedBrowser.contentDocument?.querySelector("main h2")?.textContent?.trim(),
    "Since 0.2.7",
    "decision 5: the page opens on the releases the message counted",
  );
  BrowserTestUtils.removeTab(tab);

  await startWith({ seen: Services.prefs.getStringPref(SEEN) });
  await noMessage("shown once per version, across restarts");
});

add_task(async function an_update_with_nothing_to_tell_keeps_the_seen_version() {
  await startWith({ running: "0.3.0", seen: "0.2.7" });
  await noMessage("decision 10: no hand-written line, no message");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "the next message counts it too");
  await startWith({ running: "0.3.1", seen: "0.2.7" });
  await waitUntil(() => shown().includes("in 2 releases"), "the next update counts both releases");
});

add_task(async function a_profile_from_before_the_feature_is_told_once_without_a_count() {
  await startWith({ seen: null });
  await waitUntil(() => shown().includes(":whatsnew"), "behaviour 10: the message shows");
  Assert.equal(shown(), "Vimma 0.3.1 · :whatsnew shows what changed", "no count");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is seen");
  await startWith({ seen: "garbled" });
  await waitUntil(() => shown().includes(":whatsnew"), "an unparsable seen version counts as none");
});

add_task(async function a_new_profile_records_silently() {
  await startWith({ seen: null, newProfile: true });
  await noMessage("behaviour 2: no message");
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
    await noMessage("decision 15: no message");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the running version is recorded");
  } finally {
    handler.firstRunProfile = firstRun;
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function an_existing_profile_with_the_first_run_signal_off_is_told() {
  const handler = Cc["@mozilla.org/browser/clh;1"].getService(Ci.nsIBrowserHandler);
  const firstRun = handler.firstRunProfile;
  handler.firstRunProfile = false;
  try {
    await startWith({ seen: null, newProfile: null });
    await waitUntil(() => shown().includes(":whatsnew"), "a milestone and no first run: not new");
  } finally {
    handler.firstRunProfile = firstRun;
  }
});

add_task(async function turned_off_while_the_decision_is_taken_it_is_recorded_instead() {
  await startWith({ seen: "0.2.7" });
  // The decision is under way (it waits for the notes and the restore): config.toml now says
  // release_notes = false.
  WhatsNew.configure({ releaseNotes: false });
  try {
    await noMessage("behaviour 7: the setting read last decides");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "recorded instead");
  } finally {
    WhatsNew.configure({ releaseNotes: true });
  }
});

add_task(async function a_downgrade_resets_silently_and_an_equal_version_does_nothing() {
  await startWith({ running: "0.3.0", seen: "0.3.1" });
  await noMessage("behaviour 6: no message after a downgrade");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.0", "the seen version is the running one");
  await startWith({ running: "0.3.0", seen: "0.3.0" });
  await noMessage("no message for the same version");
});

add_task(async function a_source_build_records_without_a_message() {
  await startWith({ seen: "0.2.7", installType: "source" });
  await noMessage("behaviour 8: no message");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "recorded, so it is not replayed");
});

add_task(async function release_notes_false_stops_the_message_and_whatsnew_still_works() {
  const file = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(file, "[updates]\nrelease_notes = false\n");
  await ConfigHost.reload(file);
  try {
    Assert.deepEqual(ConfigHost.warnings, [], "the file loads without a warning");
    await startWith({ seen: "0.2.7" });
    await noMessage("behaviour 7: no message");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "still recorded");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
    await runCommandLine("whatsnew");
    BrowserTestUtils.removeTab(await opened);
  } finally {
    await ConfigHost.reload();
  }
  await startWith({ seen: "0.3.1" });
  await noMessage("turned back on, it does not replay old releases");
});

add_task(async function whats_new_the_older_name_still_stops_the_message() {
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
    await noMessage("whats_new = false stops the message");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "still recorded");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
    await runCommandLine("whatsnew");
    BrowserTestUtils.removeTab(await opened);

    await IOUtils.writeUTF8(file, "[updates]\nwhats_new = false\nrelease_notes = true\n");
    await ConfigHost.reload(file);
    await startWith({ seen: "0.2.7" });
    await waitUntil(() => shown().includes(":whatsnew"), "release_notes = true decides");
  } finally {
    await ConfigHost.reload();
  }
});

add_task(async function turned_off_while_a_message_waits_it_is_recorded_instead() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const file = PathUtils.join(dir, "config.toml");
  try {
    await SimpleTest.promiseFocus(priv);
    await startWith({ seen: "0.2.7" });
    await waitUntil(() => WhatsNew.message() !== null, "the message waits for a normal window");
    await IOUtils.writeUTF8(file, "[updates]\nrelease_notes = false\n");
    await ConfigHost.reload(file);
    Assert.equal(WhatsNew.message(), null, "it no longer waits");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await ConfigHost.reload();
  }
  await SimpleTest.promiseFocus(window);
  await noMessage("nothing shows once a normal window is in front");
});

add_task(async function a_private_window_shows_nothing_and_the_message_waits() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await SimpleTest.promiseFocus(priv);
    await startWith({ seen: "0.2.7" });
    await noMessage("decision 8: no message in a private window", priv);
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
  }
  await SimpleTest.promiseFocus(window);
  await waitUntil(() => shown().includes(":whatsnew"), "it shows in the normal window in front");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded then");
});

add_task(async function the_message_waits_while_the_agent_workspace_is_shown() {
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const first = /** @type {ContainedWorkspace} */ (WorkspaceStore.definitions.workspaces[0]);
  try {
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await startWith({ seen: "0.2.7" });
    await noMessage("decision 14: no message over the agent workspace");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "nothing recorded yet");
    ww.switchTo({ id: first.id });
    await waitUntil(() => shown().includes(":whatsnew"), "it shows once a user workspace is shown");
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "and is recorded then");
  } finally {
    if (ww.model.active !== first.id) ww.switchTo({ id: first.id });
    for (const tab of [...gBrowser.tabs]) {
      if (tab.userContextId === agent.userContextId) BrowserTestUtils.removeTab(tab);
    }
  }
});
