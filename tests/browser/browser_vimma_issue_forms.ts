/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2533: `:bug`, `:feature` and `:version` (docs/specs/m5-about-vimma.md, Since changed;
// docs/security/22-bug-report.md BG9). The forms are on github.com, which a test must not reach:
// the window's own opener is replaced by one that keeps the address and opens it on example.com.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice, shownPromptText -- from head.js */

const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { MockRegistrar } = ChromeUtils.importESModule(
  "resource://testing-common/MockRegistrar.sys.mjs",
);

const FORM = "https://github.com/vimma-browser/vimma/issues/new";
const STAND_IN = "https://example.com/";
const VERSION =
  `Vimma ${AppConstants.MOZ_APP_VERSION_DISPLAY}, Firefox ${Services.appinfo.version}, ` +
  `Build ID ${Services.appinfo.appBuildID}`;
const COPIED = "report copied: read it before you paste it into the form";
const NOT_COPIED = "the form is open, but the report was not copied";

type Opener = (url: string, where: string, params: object) => void;
type OpenerWindow = { openTrustedLinkIn: Opener };

/** Runs `line` in `win` and gives the address it opened and the tab it opened it in. */
async function opens(line: string, win: BrowserWindow = window) {
  const w = win as unknown as OpenerWindow;
  const open = w.openTrustedLinkIn;
  const urls: string[] = [];
  w.openTrustedLinkIn = (url, where, params) => {
    urls.push(url);
    open.call(win, STAND_IN + new URL(url).search, where, params);
  };
  const before = win.gBrowser.tabs.length;
  try {
    await runCommandLine(line, win);
    await waitUntil(() => urls.length > 0, `:${line} opened an address`);
    await waitUntil(() => win.gBrowser.tabs.length === before + 1, "in one new tab");
    // The new tab shows its initial about:blank first, not always loading yet: a command run
    // next (runCommandLine) would then ask that document's actor, which the stand-in's load
    // destroys mid-query ("Actor 'SpecialPowers' destroyed before query 'Spawn' was resolved").
    const browser = win.gBrowser.selectedBrowser;
    await waitUntil(
      () => browser.currentURI.spec.startsWith(STAND_IN) && !browser.webProgress?.isLoadingDocument,
      "the form's stand-in has loaded",
    );
    return { url: urls[0] as string, urls, tab: win.gBrowser.selectedTab };
  } finally {
    w.openTrustedLinkIn = open;
  }
}

const clipboard = () => SpecialPowers.getClipboardData("text/plain");

function tidy() {
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
}

add_task(async function bug_opens_the_form_and_copies_the_redacted_report() {
  await BrowserTestUtils.openNewForegroundTab(gBrowser, `${STAND_IN}?secret-page`);
  SpecialPowers.clipboardCopyString("before");
  const { url, urls, tab } = await opens("bug");
  await waitForNotice(COPIED);
  Assert.equal(urls.length, 1, "one page, not about:vimma too");
  Assert.equal(gBrowser.selectedTab, tab, "the form is the tab shown");
  const address = new URL(url);
  Assert.equal(address.origin + address.pathname, FORM, "the repository's new issue page");
  const params = Object.fromEntries(address.searchParams);
  const system = params["system"];
  delete params["system"];
  // Everything the address holds: this build runs from its objdir, so it is a source build.
  Assert.deepEqual(
    params,
    { template: "bug_report.yml", version: VERSION, install: "Built from source" },
    "the version and the install type, and nothing else",
  );
  if (AppConstants.platform === "linux") {
    Assert.equal(system, String(Services.sysinfo.getProperty("distroDesc")), "the distribution");
  } else Assert.ok(!address.searchParams.has("system"), "no system it does not know");

  const report = clipboard();
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  Assert.ok(report.startsWith("about:vimma report\n"), "the report is on the clipboard");
  Assert.ok(!report.includes(`${home}/`), "no path under $HOME");
  Assert.ok(!report.includes("secret-page") && !/https?:\/\//.test(report), "no URLs");
  tidy();
});

add_task(async function bug_still_opens_the_form_when_the_report_is_not_copied() {
  const about = AboutVimma as { report: typeof AboutVimma.report };
  const report = about.report;
  about.report = () => {
    throw new Error("no report in this test");
  };
  SpecialPowers.clipboardCopyString("before");
  try {
    const { url } = await opens("bug");
    Assert.ok(url.startsWith(`${FORM}?template=bug_report.yml&`), "the form opened");
    await waitForNotice(NOT_COPIED);
    Assert.equal(clipboard(), "before", "the clipboard is as it was");
  } finally {
    about.report = report;
    tidy();
  }
});

// A report that never comes (a hung read) must not leave the user without an answer.
add_task(async function bug_says_the_report_was_not_copied_when_it_takes_too_long() {
  const about = AboutVimma as { collect: typeof AboutVimma.collect };
  const collect = about.collect;
  about.collect = () => new Promise(() => {});
  SpecialPowers.clipboardCopyString("before");
  try {
    const { url } = await opens("bug");
    Assert.ok(url.startsWith(`${FORM}?template=bug_report.yml&`), "the form opened");
    await waitForNotice(NOT_COPIED);
    Assert.equal(clipboard(), "before", "the clipboard is as it was");
  } finally {
    about.collect = collect;
    tidy();
  }
});

add_task(async function feature_opens_the_feature_form() {
  SpecialPowers.clipboardCopyString("before");
  const { url } = await opens("feature");
  Assert.equal(url, `${FORM}?template=feature_request.yml`, "the form, nothing filled in");
  Assert.equal(clipboard(), "before", "nothing is copied");
  tidy();
});

add_task(async function version_shows_the_versions_and_enter_copies_them() {
  SpecialPowers.clipboardCopyString("before");
  await runCommandLine("version");
  await waitUntil(() => shownPromptText() !== "", "the line shows");
  Assert.equal(shownPromptText(), `${VERSION} (enter copies)`, "what it says");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => shownPromptText() === "", "Esc closes it");
  Assert.equal(clipboard(), "before", "and copies nothing");

  await runCommandLine("version");
  await waitUntil(() => shownPromptText() !== "", "the line shows again");
  await SimpleTest.promiseClipboardChange(VERSION, () => EventUtils.synthesizeKey("KEY_Enter"));
  await waitForNotice(`copied ${VERSION}`);
  Assert.equal(shownPromptText(), "", "enter closes it");
});

add_task(async function from_the_agent_workspace_the_forms_open_where_the_user_came_from() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  const home = WorkspaceStore.addWorkspace({
    name: "forms-home",
    color: "green",
    icon: "tree",
  }) as ContainedWorkspace;
  try {
    for (const line of ["bug", "feature"]) {
      ww.switchTo({ id: home.id });
      await waitUntil(() => ww.model.active === home.id, "forms-home is shown");
      ww.switchTo({ id: agent.id });
      await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
      await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
      const { tab } = await opens(line);
      Assert.equal(ww.model.active, home.id, `:${line} left the agent workspace`);
      Assert.equal(tab.userContextId, home.userContextId, "for the workspace shown before");
      if (line === "bug") await waitForNotice(COPIED);
    }
  } finally {
    ww.switchTo({ id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id });
    tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
  }
});

/** The window contexts the clipboard helper was given while `run` ran, with the helper replaced. */
async function copiedFrom(run: () => Promise<void>) {
  const contexts: unknown[] = [];
  const cid = MockRegistrar.register("@mozilla.org/widget/clipboardhelper;1", {
    QueryInterface: ChromeUtils.generateQI(["nsIClipboardHelper"]),
    copyString(_text: string, context: unknown) {
      contexts.push(context);
    },
    copyStringToClipboard() {},
  });
  try {
    await run();
  } finally {
    MockRegistrar.unregister(cid);
  }
  return contexts;
}

// The copy names the window it came from, as Vimma's other copies do (copy-mode, element-focus):
// Firefox's clipboard checks, such as Content Analysis, read the window context.
add_task(async function the_copies_name_their_window() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await SimpleTest.promiseFocus(priv);
    priv.gBrowser.selectedBrowser.focus();
    const context = priv.browsingContext.currentWindowContext;
    const fromBug = await copiedFrom(async () => {
      await opens("bug", priv);
      await waitForNotice(COPIED, priv);
    });
    Assert.equal(fromBug.length, 1, ":bug copied once");
    Assert.strictEqual(fromBug[0], context, "naming the private window");
    const fromVersion = await copiedFrom(async () => {
      await runCommandLine("version", priv);
      await waitUntil(() => shownPromptText(priv) !== "", "the line shows");
      EventUtils.synthesizeKey("KEY_Enter", {}, priv);
      await waitForNotice(`copied ${VERSION}`, priv);
    });
    Assert.equal(fromVersion.length, 1, ":version copied once");
    Assert.strictEqual(fromVersion[0], context, "naming it too");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
  }
});

add_task(async function in_a_private_window_the_form_opens_there() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const before = gBrowser.tabs.length;
  try {
    await SimpleTest.promiseFocus(priv);
    priv.gBrowser.selectedBrowser.focus();
    const { url } = await opens("bug", priv);
    Assert.ok(url.startsWith(`${FORM}?template=bug_report.yml&`), "the form, in that window");
    await waitForNotice(COPIED, priv);
    Assert.equal(gBrowser.tabs.length, before, "none in the normal window");
  } finally {
    await BrowserTestUtils.closeWindow(priv);
  }
});
