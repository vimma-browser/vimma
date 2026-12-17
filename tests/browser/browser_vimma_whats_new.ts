/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/whats-new.md, Delivery 3, 5, 6 and 7: `:whatsnew` and about:vimma-whatsnew, on
// with the default prefs and whatever `[updates] release_notes` says (the page opened after an
// update is browser_vimma_whats_new_message.ts). The notes and the running version are the test's own,
// so that the page does not change with every release.

"use strict";

/* global waitUntil, runCommandLine -- from head.js */

const { WhatsNew } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/WhatsNew.sys.mjs",
);
const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/control.mjs",
);
const { VimmaUpdates } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
);

const SEEN = "vimma.whatsnew.seen";
const PAGE = "about:vimma-whatsnew";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-whatsnew";

/**
 * A bundled release, as tools/whats-new writes it.
 */
const rel = (
  version: string,
  o: Partial<import("../../packages/vimma-core/src/updates/whats-new.ts").BundledRelease> = {},
) => ({
  version,
  date: "2026-12-09",
  firefox: "162.0",
  security: false,
  highlights: [],
  added: [],
  changed: [],
  fixed: [],
  ...o,
});

const SCRIPT_LINE = '<script>window.vimmaPwned = 1</script><b>bold</b> <img src=x onerror="x">';
const NOTES = {
  releases: [
    rel("0.3.1", {
      security: true,
      highlights: ["**tabs:** `gt` moves to the next tab (#1234)", SCRIPT_LINE],
      added: ["a key for the panel"],
    }),
    rel("0.3.0", { fixed: ["a crash on start"] }),
    rel("0.2.7", { highlights: ["The start page shows the time"], firefox: "161.0" }),
  ],
  unreleased: ["Not released yet"],
};

const pageTabs = (win: Window = window) =>
  [...(win as BrowserWindow).gBrowser.tabs].filter((t) => t.linkedBrowser.currentURI.spec === PAGE);

/**
 * The page's document once it has drawn its notes. It loads in the parent process, so the
 * browser has its document.
 */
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

const headings = (doc: Document) =>
  [...doc.querySelectorAll("main h2")].map((h) => h.textContent?.trim());

/**
 * This install type (behaviour 8: a source build lists its unreleased lines); VimmaUpdates caches
 * the type it found, so it looks again. Update checks are off meanwhile: a forced tarball with
 * nothing checked yet is a check due, and the startup check may land here.
 */
async function installType(installType: string = "source") {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.enabled", false]] });
  await SpecialPowers.pushPrefEnv({ set: [["vimma.update.installType", installType]] });
  VimmaUpdates._reset();
}

/**
 * The build's own install type again. The cached type outlives the pref, so it is dropped before
 * checks are on again.
 */
async function buildsInstallType() {
  await SpecialPowers.popPrefEnv();
  VimmaUpdates._reset();
  await SpecialPowers.popPrefEnv();
}

/**
 * Whether ctrl+b ? shows the whats_new row: opens the help overlay, reads, closes it.
 */
async function helpShowsWhatsNew() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  const help = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
  await waitUntil(() => help()?.open, "the help overlay opens");
  const row = help()?.querySelector('[data-action="whats_new"]') as HTMLElement | null;
  const shown = !!row && BrowserTestUtils.isVisible(row);
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "the help overlay closes");
  return shown;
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

/** Back to one tab, the page's tabs closed, the test's values forgotten. */
async function tidy() {
  await startupCheckFindsNoneDue();
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  Services.prefs.clearUserPref(SEEN);
  WhatsNew._resetForTests();
}

add_task(async function setup() {
  WhatsNew._notesForTests = NOTES;
  WhatsNew._runningForTests = "0.3.1";
  registerCleanupFunction(async () => {
    WhatsNew._notesForTests = null;
    WhatsNew._runningForTests = null;
    await tidy();
    VimmaUpdates._reset();
  });
});

add_task(async function with_the_default_prefs_the_command_and_the_page_are_there() {
  Assert.equal(
    Services.prefs.getDefaultBranch("").getPrefType("vimma.feature.whatsNew"),
    Services.prefs.PREF_INVALID,
    "decision 18: no feature pref is left",
  );
  Assert.ok(Cc[CONTRACT], "about:vimma-whatsnew exists");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("whatsn");
  const names = () =>
    [...document.querySelectorAll("#vimma-cmdline [role=option] .vimma-cmdline-name")].map(
      (n) => n.textContent,
    );
  await waitUntil(() => names().includes("whatsnew"), "`:whatsn` completes to whatsnew");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(await helpShowsWhatsNew(), "ctrl+b ? lists the whats_new row");
  const data = await AboutVimma.collect(window);
  Assert.ok(
    data.bindings.some((b) => b.name === "whats_new"),
    "about:vimma lists the whats_new action",
  );
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  const doc = await pageOf(await opened);
  Assert.deepEqual(
    [...doc.querySelectorAll("main h3 a")].map((a) => a.textContent),
    ["0.3.1", "0.3.0", "0.2.7"],
    "the page lists the release notes",
  );
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "behaviour 1: the notes were seen");
  await tidy();
});

add_task(async function whatsnew_opens_the_page_since_the_seen_version() {
  Services.prefs.setStringPref(SEEN, "0.2.7");
  await installType();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  const tab = await opened;
  Assert.equal(gBrowser.selectedTab, tab, "the page's tab is selected");
  const doc = await pageOf(tab);
  Assert.deepEqual(
    headings(doc),
    ["Not released yet", "Since 0.2.7", "Earlier releases"],
    "a source build's unreleased lines, then the releases since the seen version, then the rest",
  );
  const since = (doc.querySelectorAll("main h2")[1] as Element).closest("section");
  Assert.deepEqual(
    [...(since?.querySelectorAll("h3 a") ?? [])].map((a) => a.textContent),
    ["0.3.1", "0.3.0"],
    "both unseen releases under one heading, newest first",
  );
  Assert.stringContains(
    since?.querySelector("h3")?.textContent ?? "",
    "security",
    "a release with security fixes says so on its heading",
  );
  Assert.equal(
    since?.querySelector("h3 a")?.getAttribute("href"),
    "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
    "the version links to its release",
  );
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.3.1", "the seen version is the running one");

  // Decision 7: the notes are text, never markup.
  const text = doc.querySelector("main")?.textContent ?? "";
  Assert.stringContains(text, SCRIPT_LINE, "a line holding markup shows as its text");
  Assert.equal(doc.querySelectorAll("main script, main img, main b").length, 0, "no element");
  Assert.equal((doc.defaultView as { vimmaPwned?: number })?.vimmaPwned, undefined, "nothing ran");
  Assert.equal(doc.querySelector("main strong")?.textContent, "tabs:", "bold is drawn as bold");
  Assert.equal(doc.querySelector("main code")?.textContent, "gt", "backticks as code");
  const issue = [...doc.querySelectorAll("main li a")].find((a) => a.textContent === "#1234");
  Assert.equal(
    issue?.getAttribute("href"),
    "https://github.com/vimma-browser/vimma/issues/1234",
    "an issue number links to its issue",
  );
  for (const a of doc.querySelectorAll("a[href]")) {
    Assert.ok(
      (a.getAttribute("href") ?? "").startsWith("https://github.com/vimma-browser/vimma/"),
      `every link goes to the project on GitHub: ${a.getAttribute("href")}`,
    );
  }
  // Behaviour 15: the line that stops the page is under its title, before any release.
  const top = doc.querySelector("header + p, header > p");
  Assert.stringContains(top?.textContent ?? "", "release_notes = false", "the top line names it");
  Assert.stringContains(top?.textContent ?? "", "[updates]", "under [updates]");
  Assert.stringContains(top?.textContent ?? "", ":whatsnew", "and :whatsnew");
  Assert.ok(
    !(doc.querySelector("footer")?.textContent ?? "").includes("release_notes"),
    "the footer no longer carries it",
  );

  // Open: selected again, not a second tab; and still grouped since the version seen before.
  gBrowser.selectedTab = gBrowser.tabs[0] as MozTabbrowserTab;
  const count = gBrowser.tabs.length;
  await runCommandLine("whatsnew");
  await waitUntil(() => gBrowser.selectedTab === tab, "the open page is selected");
  Assert.equal(gBrowser.tabs.length, count, "no second tab");
  const reloaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  tab.linkedBrowser.reload();
  await reloaded;
  Assert.equal(
    headings(await pageOf(tab))[1],
    "Since 0.2.7",
    "the session keeps the version seen before the page recorded the running one",
  );
  await tidy();
  await buildsInstallType();
});

add_task(async function a_profile_from_before_the_feature_sees_the_running_release_first() {
  await installType("tarball");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  await runCommandLine("whatsnew");
  const doc = await pageOf(await opened);
  Assert.deepEqual(
    headings(doc),
    ["This version", "Earlier releases"],
    "behaviour 10: the running release alone, then the earlier ones; no unreleased lines",
  );
  await tidy();
  await buildsInstallType();
});

add_task(async function web_content_and_agents_cannot_open_the_page() {
  Assert.ok(Cc[CONTRACT], "the page exists with the default prefs");
  const web = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI("https://example.com/"),
    {},
  );
  Assert.throws(
    () =>
      Services.scriptSecurityManager.checkLoadURIWithPrincipal(
        web,
        Services.io.newURI(PAGE),
        Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
      ),
    /NS_ERROR_DOM_BAD_URI/,
    "a web page cannot link to it",
  );
  const open = validateMessage({
    type: "request",
    id: 1,
    command: "agent-open",
    args: { url: PAGE },
  });
  Assert.deepEqual(open.errors, ["url scheme must be http or https"], "an agent cannot open it");
});

add_task(async function from_the_agent_workspace_the_page_opens_where_the_user_came_from() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  const home = WorkspaceStore.addWorkspace({
    name: "wn-home",
    color: "green",
    icon: "tree",
  }) as ContainedWorkspace;
  try {
    ww.switchTo({ id: home.id });
    await waitUntil(() => ww.model.active === home.id, "wn-home is shown");
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
    await runCommandLine("whatsnew");
    const tab = await opened;
    Assert.equal(ww.model.active, home.id, "it switched to the workspace used before");
    Assert.equal(tab.userContextId, home.userContextId, "the page is in that workspace");
    Assert.equal(gBrowser.selectedTab, tab, "and selected");
    Assert.ok(
      !pageTabs().some((t) => t.userContextId === agent.userContextId),
      "no page tab in the agent workspace",
    );
  } finally {
    ww.switchTo({
      id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id,
    });
    await tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
  }
});

add_task(async function a_private_window_shows_no_seen_version_and_records_none() {
  // The session's start decision, taken at the first look after tidy() and recording the running
  // version in this build, is taken first: only the private window's :whatsnew is watched here.
  WhatsNew.due();
  await WhatsNew._decisionForTests();
  Services.prefs.setStringPref(SEEN, "0.2.7");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const opened = BrowserTestUtils.waitForNewTab(priv.gBrowser, PAGE, true);
    // A new window focuses its address bar, which would take the keys as a search.
    await SimpleTest.promiseFocus(priv);
    priv.gBrowser.selectedBrowser.focus();
    await runCommandLine("whatsnew", priv);
    const doc = await pageOf(await opened);
    Assert.ok(
      !headings(doc).some((h) => h?.startsWith("Since")),
      "decision 8: nothing that depends on the profile's history",
    );
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "the seen version stays");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await tidy();
  }
});
