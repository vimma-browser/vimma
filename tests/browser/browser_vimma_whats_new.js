/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/whats-new.md, Delivery 3: `:whatsnew` and about:vimma-whatsnew, behind
// vimma.feature.whatsNew. The notes and the running version are the test's own, so that the page
// does not change with every release.

"use strict";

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

const FEATURE = "vimma.feature.whatsNew";
const SEEN = "vimma.whatsnew.seen";
const PAGE = "about:vimma-whatsnew";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-whatsnew";

/**
 * A bundled release, as tools/whats-new writes it.
 * @param {string} version
 * @param {Partial<import("../../packages/vimma-core/src/updates/whats-new.ts").BundledRelease>} [o]
 */
const rel = (version, o = {}) => ({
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

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 100);

/**
 * `:`, the line, Enter, in `win`.
 * @param {string} line
 * @param {Window} [win]
 */
function runCommand(line, win = window) {
  EventUtils.synthesizeKey(":", { shiftKey: true }, win);
  EventUtils.sendString(line, win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
}

/** @param {Window} [win] */
const pageTabs = (win = window) =>
  [.../** @type {BrowserWindow} */ (win).gBrowser.tabs].filter(
    (t) => t.linkedBrowser.currentURI.spec === PAGE,
  );

/**
 * The page's document once it has drawn its notes. It loads in the parent process, so the
 * browser has its document.
 * @param {MozTabbrowserTab} tab
 */
async function pageOf(tab) {
  const browser = tab.linkedBrowser;
  await until(
    () =>
      browser.currentURI.spec === PAGE &&
      browser.contentDocument?.documentElement?.dataset.ready === "true",
    "the page drew its notes",
  );
  return /** @type {Document} */ (browser.contentDocument);
}

/** @param {Document} doc */
const headings = (doc) => [...doc.querySelectorAll("main h2")].map((h) => h.textContent?.trim());

/**
 * The feature on, with this install type (behaviour 8: a source build lists its unreleased
 * lines); VimmaUpdates caches the type it found, so it looks again.
 * @param {string} installType
 */
async function featureOn(installType = "source") {
  await SpecialPowers.pushPrefEnv({
    set: [
      [FEATURE, true],
      ["vimma.update.installType", installType],
    ],
  });
  VimmaUpdates._reset();
}

/**
 * Whether ctrl+b ? shows the whats_new row: opens the help overlay, reads, closes it.
 */
async function helpShowsWhatsNew() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  const help = () =>
    /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-help"));
  await until(() => help()?.open, "the help overlay opens");
  const row = /** @type {HTMLElement | null} */ (
    help()?.querySelector('[data-action="whats_new"]')
  );
  const shown = !!row && BrowserTestUtils.isVisible(row);
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !help()?.open, "the help overlay closes");
  return shown;
}

/** Back to one tab, the page's tabs closed, the test's values forgotten. */
async function tidy() {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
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

add_task(async function with_the_feature_off_nothing_of_it_shows() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, false]] });
  Services.prefs.setStringPref(SEEN, "0.2.7");
  const count = gBrowser.tabs.length;
  runCommand("whatsnew");
  const error = /** @type {HTMLElement | null} */ (document.querySelector(".vimma-cmdline-error"));
  await until(() => error && !error.hidden, "the command line says why");
  Assert.stringContains(error?.textContent ?? "", 'not a command: "whatsnew"', "no :whatsnew");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.equal(gBrowser.tabs.length, count, "no tab opened");
  Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "the seen version is left alone");
  Assert.ok(!Cc[CONTRACT], "about:vimma-whatsnew does not exist");
  Assert.ok(!(await helpShowsWhatsNew()), "ctrl+b ? lists no whats_new row");
  const data = await AboutVimma.collect(window);
  Assert.ok(
    !data.bindings.some((b) => b.name === "whats_new"),
    "about:vimma lists no whats_new action",
  );
  await tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function whatsnew_opens_the_page_since_the_seen_version() {
  // Set before the feature is on: turning it on lets the session read the seen version, as a
  // start does, for the message after an update (Delivery 4).
  Services.prefs.setStringPref(SEEN, "0.2.7");
  await featureOn();
  Assert.ok(await helpShowsWhatsNew(), "ctrl+b ? lists whats_new while the feature is on");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  runCommand("whatsnew");
  const tab = await opened;
  Assert.equal(gBrowser.selectedTab, tab, "the page's tab is selected");
  const doc = await pageOf(tab);
  Assert.deepEqual(
    headings(doc),
    ["Not released yet", "Since 0.2.7", "Earlier releases"],
    "a source build's unreleased lines, then the releases since the seen version, then the rest",
  );
  const since = /** @type {Element} */ (doc.querySelectorAll("main h2")[1]).closest("section");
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
  Assert.equal(
    /** @type {{ vimmaPwned?: number }} */ (doc.defaultView)?.vimmaPwned,
    undefined,
    "nothing ran",
  );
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
  Assert.stringContains(
    doc.body.textContent ?? "",
    "whats_new = false",
    "the page names the config.toml line that turns the message off",
  );

  // Open: selected again, not a second tab; and still grouped since the version seen before.
  gBrowser.selectedTab = /** @type {MozTabbrowserTab} */ (gBrowser.tabs[0]);
  const count = gBrowser.tabs.length;
  runCommand("whatsnew");
  await until(() => gBrowser.selectedTab === tab, "the open page is selected");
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
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_profile_from_before_the_feature_sees_the_running_release_first() {
  await featureOn("tarball");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
  runCommand("whatsnew");
  const doc = await pageOf(await opened);
  Assert.deepEqual(
    headings(doc),
    ["This version", "Earlier releases"],
    "behaviour 10: the running release alone, then the earlier ones; no unreleased lines",
  );
  await tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function web_content_and_agents_cannot_open_the_page() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  Assert.ok(Cc[CONTRACT], "the page exists while the feature is on");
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
  await SpecialPowers.popPrefEnv();
});

add_task(async function from_the_agent_workspace_the_page_opens_where_the_user_came_from() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  const ww = /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  const home = /** @type {ContainedWorkspace} */ (
    WorkspaceStore.addWorkspace({ name: "wn-home", color: "green", icon: "tree" })
  );
  try {
    ww.switchTo({ id: home.id });
    await until(() => ww.model.active === home.id, "wn-home is shown");
    ww.switchTo({ id: agent.id });
    await until(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, PAGE, true);
    runCommand("whatsnew");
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
      id: /** @type {ContainedWorkspace} */ (WorkspaceStore.definitions.workspaces[0]).id,
    });
    await tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_private_window_shows_no_seen_version_and_records_none() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  Services.prefs.setStringPref(SEEN, "0.2.7");
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const opened = BrowserTestUtils.waitForNewTab(priv.gBrowser, PAGE, true);
    // A new window focuses its address bar, which would take the keys as a search.
    await SimpleTest.promiseFocus(priv);
    priv.gBrowser.selectedBrowser.focus();
    runCommand("whatsnew", priv);
    const doc = await pageOf(await opened);
    Assert.ok(
      !headings(doc).some((h) => h?.startsWith("Since")),
      "decision 8: nothing that depends on the profile's history",
    );
    Assert.equal(Services.prefs.getStringPref(SEEN), "0.2.7", "the seen version stays");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
    await tidy();
    await SpecialPowers.popPrefEnv();
  }
});
