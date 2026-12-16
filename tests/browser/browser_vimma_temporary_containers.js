/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/temporary-containers.md, Delivery 1: `:tmp` opens a tab in a new temporary
// container in the current workspace; what its page opens joins it, what the user opens is the
// workspace's; its last close deletes the container and its site data; a crash's leftovers go at
// the next start; moving one, and opening one in the agent or private workspace, is refused;
// links from other apps never land in one; `vimma-ctl state` marks them and agents never see one.
// Delivery 4: their visits, and those of what their pages open, stay out of history.

"use strict";

/* global focusContent, waitUntil, runCommandLine, shownNoticeText, vimmaStateOf -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

const { WorkspaceStore, WorkspaceStoreImpl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { WorkspaceRouter } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
);
const WorkspaceOps = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/workspace-ops.mjs",
);
/** `:tmp`'s action, as the host runs it. @param {BrowserWindow} win @returns {string | null} */
const openTemporaryTab = (win) => WorkspaceOps.openTemporaryTab(win);
const { agentTabs, agentWorkspace } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-tabs.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs");
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);
const { ContextualIdentityService: CIS } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
);

const { BrowserWindowTracker } = ChromeUtils.importESModule(
  "resource:///modules/BrowserWindowTracker.sys.mjs",
);
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);

const SITE = "https://example.com/";

const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const mainDef = () =>
  /** @type {ContainedWorkspace} */ (
    WorkspaceStore.definitions.workspaces.find(
      (/** @type {WorkspaceDefinition} */ w) => w.name === "main",
    )
  );

/** @type {string[]} */
const files = [];

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    // window.open from a spawned script has no user gesture.
    set: [["dom.disable_open_during_load", false]],
  });
  registerCleanupFunction(async () => {
    ww().switchTo({ id: mainDef().id });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
    for (const f of files) await IOUtils.remove(f, { ignoreAbsent: true });
  });
});

/** A loaded tab of the main workspace, selected. */
async function workspaceTab(url = SITE) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  Assert.equal(tab.userContextId, mainDef().userContextId, "a tab of main's container");
  return tab;
}

/** Runs `:tmp [text]` and returns the new temporary tab once it has loaded `url`. */
async function tmp(text = "", url = "") {
  const before = gBrowser.selectedTab;
  await runCommandLine(text ? `tmp ${text}` : "tmp");
  await waitUntil(() => gBrowser.selectedTab !== before, ":tmp selected a new tab");
  const tab = gBrowser.selectedTab;
  if (url) await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

const tabsOf = (/** @type {number} */ ucid) =>
  gBrowser.tabs.filter((t) => t.userContextId === ucid && !t.closing);

const cookieCount = (/** @type {number} */ userContextId) =>
  Services.cookies.getCookiesWithOriginAttributes(JSON.stringify({ userContextId }), "example.com")
    .length;

/** Sets a cookie from the page of `tab`. @param {MozTabbrowserTab} tab @param {string} name */
function pageCookie(tab, name) {
  return SpecialPowers.spawn(tab.linkedBrowser, [name], (n) => {
    content.document.cookie = `${n}=1; Secure; SameSite=None; Path=/`;
  });
}

/** @param {MozTabbrowserTab} tab */
function pageCookies(tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.cookie);
}

const closedOf = (/** @type {number} */ ucid) =>
  SessionStore.getClosedTabDataForWindow(window).filter((t) => t.state?.userContextId === ucid);

add_task(async function tmp_opens_a_tab_in_a_new_container_in_the_current_workspace() {
  const home = await workspaceTab();
  const tab = await tmp();
  const ucid = tab.userContextId;
  Assert.ok(ucid > 0, "in a container");
  Assert.notEqual(ucid, mainDef().userContextId, "not the workspace's");
  Assert.ok(
    !WorkspaceStore.definitions.workspaces.some(
      (/** @type {WorkspaceDefinition} */ w) => w.userContextId === ucid,
    ),
    "no workspace's container",
  );
  Assert.ok(CIS.getPublicIdentityFromId(ucid), "a real Firefox container");
  Assert.ok(WorkspaceStore.isTemporaryContainer(ucid), "recorded as temporary");
  Assert.ok(ww().isTemporary(tab), "the window knows it is temporary");
  Assert.ok(!ww().isForeign(tab), "not a foreign tab");
  const w = ww().model.workspaces.find((x) => x.id === mainDef().id);
  Assert.ok(w?.tabs.includes(ww().idOf(tab)), "in the workspace it was opened in");
  Assert.equal(ww().model.active, mainDef().id, "which stays shown");
  Assert.ok(!tab.hidden, "and the tab is visible");

  const second = await tmp();
  Assert.notEqual(second.userContextId, ucid, "a second :tmp makes a second container");
  BrowserTestUtils.removeTab(second);
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function tmp_with_text_opens_that_page_in_it() {
  const home = await workspaceTab();
  const tab = await tmp(SITE, SITE);
  Assert.equal(tab.linkedBrowser.currentURI.spec, SITE, "the page loaded");
  Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), "in a temporary container");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function a_cookie_set_in_a_temporary_tab_is_not_seen_by_the_workspace_and_back() {
  const home = await workspaceTab();
  await pageCookie(home, "signedin");
  const tab = await tmp(SITE, SITE);
  Assert.equal(await pageCookies(tab), "", "the temporary tab sees none of the workspace's");
  await pageCookie(tab, "throwaway");
  Assert.equal(await pageCookies(home), "signedin=1", "the workspace sees none of its cookies");
  Assert.equal(await pageCookies(tab), "throwaway=1", "it keeps its own");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.spawn(home.linkedBrowser, [], () => {
    content.document.cookie = "signedin=; Max-Age=0; Secure; SameSite=None; Path=/";
  });
  BrowserTestUtils.removeTab(home);
});

add_task(async function a_popup_from_a_temporary_tab_shares_its_container() {
  const home = await workspaceTab();
  const tab = await tmp(SITE, SITE);
  const ucid = tab.userContextId;
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, `${SITE}?child`, true);
  await SpecialPowers.spawn(tab.linkedBrowser, [`${SITE}?child`], (url) => {
    content.open(url);
  });
  const child = await opened;
  Assert.equal(child.userContextId, ucid, "a tab its page opens joins its container");
  Assert.ok(ww().isTemporary(child), "and is temporary");

  const popupOpened = BrowserTestUtils.waitForNewWindow({ url: `${SITE}?popup` });
  await SpecialPowers.spawn(tab.linkedBrowser, [`${SITE}?popup`], (url) => {
    content.open(url, "", "popup,width=300,height=300");
  });
  const popup = await popupOpened;
  Assert.equal(popup.gBrowser.selectedTab.userContextId, ucid, "so does a pop-up window");

  // The container stays while any of its tabs is open, in any window.
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(child);
  await new Promise((r) => setTimeout(r, 500));
  Assert.ok(CIS.getPublicIdentityFromId(ucid), "the pop-up keeps the container");
  await BrowserTestUtils.closeWindow(popup);
  await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "closing the pop-up deletes it");
  BrowserTestUtils.removeTab(home);
});

// A window that closes with its temporary tabs fires no TabClose. SessionStore decides at the
// close whether the window is worth keeping from the updates it has, and again once it has the
// tabs' last updates, which can come after their browsers are gone: a pop-up that closes before
// its first update arrives (no_auto_updates holds the updates until a flush) is kept only then.
// The container is deleted after that, so nothing of the window is left to reopen (W10).
add_task(async function a_window_closed_with_its_temporary_tab_leaves_nothing_to_reopen() {
  await SpecialPowers.pushPrefEnv({ set: [["browser.sessionstore.debug.no_auto_updates", true]] });
  const home = await workspaceTab();
  try {
    const tab = await tmp(SITE, SITE);
    const ucid = tab.userContextId;
    const url = `${SITE}?popup-closed`;
    const popupOpened = BrowserTestUtils.waitForNewWindow({ url });
    await SpecialPowers.spawn(tab.linkedBrowser, [url], (u) => {
      content.open(u, "", "popup,width=300,height=300");
    });
    const popup = await popupOpened;
    const browser = popup.gBrowser.selectedBrowser;
    const updated = TestUtils.topicObserved(
      "sessionstore-browser-shutdown-flush",
      (s) => s === browser,
    );
    BrowserTestUtils.removeTab(tab);
    await BrowserTestUtils.closeWindow(popup);
    await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "closing the pop-up deletes it");
    await updated;
    await TestUtils.waitForTick();
    Assert.deepEqual(
      SessionStore.getClosedWindowData().filter((w) =>
        (w.tabs ?? []).some((t) => t.userContextId === ucid),
      ),
      [],
      "undo-close-window cannot bring the pop-up back",
    );
    Assert.deepEqual(closedOf(ucid), [], "nor undo-close-tab its opener");
  } finally {
    await SpecialPowers.popPrefEnv();
    BrowserTestUtils.removeTab(home);
  }
});

// A closing window's other tabs hold SessionStore's decision to keep it: it is kept once every
// tab of the window has its last update. A temporary container in it is deleted only after
// that, or the window would be kept with its temporary tab once a slower tab's update came.
add_task(async function a_window_closed_with_a_temporary_and_another_tab_keeps_neither_back() {
  await SpecialPowers.pushPrefEnv({ set: [["browser.sessionstore.debug.no_auto_updates", true]] });
  const home = await workspaceTab();
  try {
    const tab = await tmp(SITE, SITE);
    const ucid = tab.userContextId;
    const url = `${SITE}?popup-two-tabs`;
    const popupOpened = BrowserTestUtils.waitForNewWindow({ url });
    await SpecialPowers.spawn(tab.linkedBrowser, [url], (u) => {
      content.open(u, "", "popup,width=300,height=300");
    });
    const popup = await popupOpened;
    // A tab of the workspace's container beside it, whose last update comes 300 ms late.
    const other = BrowserTestUtils.addTab(popup.gBrowser, `${SITE}?other`, {
      userContextId: mainDef().userContextId,
    });
    await BrowserTestUtils.browserLoaded(other.linkedBrowser, false, `${SITE}?other`);
    const slow = other.linkedBrowser;
    const TOPIC = "browser-shutdown-tabstate-updated";
    /** @type {nsIObserver[]} */
    const observers = [...Services.obs.enumerateObservers(TOPIC)].map((o) =>
      o.QueryInterface(Ci.nsIObserver),
    );
    const delay = {
      observe(/** @type {nsISupports} */ s, /** @type {string} */ t, /** @type {string} */ d) {
        const pass = () => observers.forEach((o) => o.observe(s, t, d));
        if (/** @type {unknown} */ (s) === slow) setTimeout(pass, 300);
        else pass();
      },
    };
    for (const o of observers) Services.obs.removeObserver(o, TOPIC);
    Services.obs.addObserver(delay, TOPIC);
    const slowUpdated = TestUtils.topicObserved(
      "sessionstore-browser-shutdown-flush",
      (s) => s === slow,
    );
    try {
      BrowserTestUtils.removeTab(tab);
      await BrowserTestUtils.closeWindow(popup);
      await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "closing the pop-up deletes it");
      await slowUpdated;
      await TestUtils.waitForTick();
    } finally {
      Services.obs.removeObserver(delay, TOPIC);
      // SessionStore holds it weakly (SessionStore.sys.mjs, its observer registration).
      for (const o of observers) Services.obs.addObserver(o, TOPIC, true);
    }
    Assert.deepEqual(
      SessionStore.getClosedWindowData().filter((w) =>
        (w.tabs ?? []).some((t) => t.userContextId === ucid),
      ),
      [],
      "undo-close-window cannot bring the temporary tab back",
    );
  } finally {
    await SpecialPowers.popPrefEnv();
    BrowserTestUtils.removeTab(home);
  }
});

/** Whether history has a visit to `url`. @param {string} url */
const visited = (url) => PlacesUtils.history.hasVisits(url);

/** @param {MozBrowser} browser */
const keepsHistory = (browser) =>
  /** @type {BrowsingContext} */ (browser.browsingContext).useGlobalHistory;

add_task(async function a_visit_in_a_temporary_tab_or_its_popup_is_not_in_history() {
  const OTHER = "https://example.org/";
  const tag = `tmp-history-${Date.now()}`;
  const url = (/** @type {string} */ site, /** @type {string} */ what) => `${site}?${tag}-${what}`;
  registerCleanupFunction(() => PlacesUtils.history.clear());
  const home = await workspaceTab();
  Assert.ok(keepsHistory(home.linkedBrowser), "a workspace tab keeps history");

  const tab = await tmp(url(SITE, "tab"), url(SITE, "tab"));
  Assert.ok(!keepsHistory(tab.linkedBrowser), "a temporary tab keeps no history");
  // A cross-site load switches process, and may replace the browsing context, which reads the
  // attribute again.
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, url(OTHER, "next"));
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url(OTHER, "next"));
  Assert.ok(!keepsHistory(tab.linkedBrowser), "nor after a cross-site load");

  const opened = BrowserTestUtils.waitForNewTab(gBrowser, url(OTHER, "child"), true);
  await SpecialPowers.spawn(tab.linkedBrowser, [url(OTHER, "child")], (u) => {
    content.open(u);
  });
  const child = await opened;
  Assert.equal(
    child.userContextId,
    tab.userContextId,
    "the tab its page opens is in its container",
  );
  Assert.ok(!keepsHistory(child.linkedBrowser), "and keeps no history");

  // A noopener open takes its container from the triggering principal, not from an opener.
  const lone = BrowserTestUtils.waitForNewTab(gBrowser, url(OTHER, "lone"), true);
  await SpecialPowers.spawn(tab.linkedBrowser, [url(OTHER, "lone")], (u) => {
    content.open(u, "_blank", "noopener");
  });
  const loneTab = await lone;
  Assert.equal(loneTab.userContextId, tab.userContextId, "a noopener tab is in its container");
  Assert.ok(!keepsHistory(loneTab.linkedBrowser), "and keeps no history either");

  // Tabbrowser passes numbers today, but a `usercontextid` attribute is a string.
  Assert.ok(
    WorkspaceStore.keepsNoHistory(String(tab.userContextId)),
    "the check takes the container as a string too",
  );
  const copy = gBrowser.duplicateTab(tab, true);
  await BrowserTestUtils.browserLoaded(copy.linkedBrowser, false, url(OTHER, "next"));
  Assert.equal(copy.userContextId, tab.userContextId, "a duplicate is in its container");
  Assert.ok(!keepsHistory(copy.linkedBrowser), "and keeps no history");

  const popupOpened = BrowserTestUtils.waitForNewWindow({ url: url(OTHER, "popup") });
  await SpecialPowers.spawn(tab.linkedBrowser, [url(OTHER, "popup")], (u) => {
    content.open(u, "", "popup,width=300,height=300");
  });
  const popup = await popupOpened;
  Assert.ok(!keepsHistory(popup.gBrowser.selectedBrowser), "nor does a pop-up window");

  // A backstop only: the useGlobalHistory checks above carry the guarantee, since this one
  // assumes that visits from different content processes reach Places in the order they happen.
  // A workspace visit made after them is recorded; the temporary visits came first and are not.
  BrowserTestUtils.startLoadingURIString(home.linkedBrowser, url(SITE, "home"));
  await BrowserTestUtils.browserLoaded(home.linkedBrowser, false, url(SITE, "home"));
  await waitUntil(() => visited(url(SITE, "home")), "the workspace tab's visit is in history");
  for (const what of ["tab", "next", "child", "lone", "popup"]) {
    const site = what === "tab" ? SITE : OTHER;
    Assert.ok(!(await visited(url(site, what))), `no ${what} visit in history`);
  }

  await BrowserTestUtils.closeWindow(popup);
  BrowserTestUtils.removeTab(copy);
  BrowserTestUtils.removeTab(loneTab);
  BrowserTestUtils.removeTab(child);
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function a_tab_restored_into_a_deleted_container_keeps_no_history() {
  const home = await workspaceTab();
  // Session restore may bring back a tab of a container the startup cleanup deleted; it is no
  // temporary container any more, and keeps no history until its window closes it.
  const name = "vimma temporary 4157";
  const { userContextId } = CIS.create(name, "fence", "toolbar");
  WorkspaceStore.cleanTemporary([{ userContextId, name }]);
  const restored = BrowserTestUtils.addTab(gBrowser, `${SITE}?purged`, { userContextId });
  Assert.ok(WorkspaceStore.keepsNoHistory(userContextId), "a deleted container keeps no history");
  Assert.ok(!keepsHistory(restored.linkedBrowser), "nor does a tab restored into it");
  await waitUntil(() => !restored.isConnected, "and is closed");
  BrowserTestUtils.removeTab(home);
});

add_task(async function closing_the_last_temporary_tab_removes_the_container_and_its_cookies() {
  const home = await workspaceTab();
  const tab = await tmp(SITE, SITE);
  const ucid = tab.userContextId;
  await pageCookie(tab, "throwaway");
  Assert.equal(cookieCount(ucid), 1, "the temporary container has a cookie");
  BrowserTestUtils.removeTab(tab);
  await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "the container is deleted");
  Assert.equal(cookieCount(ucid), 0, "with its cookies");
  Assert.ok(!WorkspaceStore.isTemporaryContainer(ucid), "and no longer recorded");
  // Late session updates from the closed tab must not put it back in the closed-tab list.
  await new Promise((r) => setTimeout(r, 1000));
  Assert.deepEqual(closedOf(ucid), [], "undo-close-tab cannot bring it back");
  Assert.ok(CIS.getPublicIdentityFromId(mainDef().userContextId), "main's container stays");
  BrowserTestUtils.removeTab(home);
});

add_task(async function a_new_tab_from_a_temporary_tab_takes_the_workspace_container() {
  const home = await workspaceTab();
  const tab = await tmp(SITE, SITE);
  const main = mainDef().userContextId;

  let opened = BrowserTestUtils.waitForNewTab(gBrowser);
  await focusContent(tab.linkedBrowser);
  EventUtils.synthesizeKey("t", { ctrlKey: true });
  let fresh = await opened;
  Assert.equal(fresh.userContextId, main, "ctrl+t opens in the workspace's container");
  BrowserTestUtils.removeTab(fresh);

  gBrowser.selectedTab = tab;
  opened = BrowserTestUtils.waitForNewTab(gBrowser, `${SITE}?new`);
  await runCommandLine(`tabnew ${SITE}?new`);
  fresh = await opened;
  Assert.equal(fresh.userContextId, main, ":tabnew opens in the workspace's container");
  BrowserTestUtils.removeTab(fresh);

  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

const view = () => /** @type {PaneView} */ (PaneViews.get(window));
/** How the split's top level lays out its panes: `x` side by side, `y` stacked. */
const rootAxis = () => {
  const root = view().panes?.root;
  return root?.type === "split" ? root.axis : null;
};
/** The tabs the shown panes show, in order, or [] with one pane. */
const paneTabs = () => {
  const panes = view().panes;
  if (!panes || panes.hidden) return [];
  return leaves(panes).map((l) => gBrowser.tabs.find((t) => t.linkedPanel === l.tab));
};

/**
 * Runs `:tmp <word>` from `home` and returns the new pane's tab once two panes show.
 * @param {string} word
 * @param {MozTabbrowserTab} home
 */
async function tmpSplit(word, home) {
  gBrowser.selectedTab = home;
  await runCommandLine(`tmp ${word}`);
  await waitUntil(() => paneTabs().length === 2, `:tmp ${word} made a split`);
  return /** @type {MozTabbrowserTab} */ (gBrowser.selectedTab);
}

/** Closes `tab`'s pane, as closing its tab does, and waits for its container to go. */
async function closeTemporaryPane(/** @type {MozTabbrowserTab} */ tab) {
  const ucid = tab.userContextId;
  BrowserTestUtils.removeTab(tab);
  await waitUntil(() => paneTabs().length === 0, "back to one pane");
  await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "its container is deleted");
}

add_task(async function tmp_vsplit_puts_a_temporary_pane_beside_a_workspace_pane() {
  const home = await workspaceTab();
  await pageCookie(home, "signedin");
  const tab = await tmpSplit("vsplit", home);
  Assert.deepEqual(paneTabs(), [home, tab], "the new pane is right of the workspace's");
  Assert.equal(rootAxis(), "x", "side by side");
  const ucid = tab.userContextId;
  Assert.notEqual(ucid, mainDef().userContextId, "not the workspace's container");
  Assert.ok(WorkspaceStore.isTemporaryContainer(ucid), "a new temporary container");
  Assert.ok(ww().isTemporary(tab) && !ww().isForeign(tab), "the window knows it is temporary");
  const w = ww().model.workspaces.find((x) => x.id === mainDef().id);
  Assert.ok(w?.tabs.includes(ww().idOf(tab)), "in the workspace the split is in");
  Assert.equal(home.userContextId, mainDef().userContextId, "the other pane keeps its container");

  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, SITE);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SITE);
  Assert.equal(await pageCookies(tab), "", "the temporary pane is signed out");
  Assert.equal(await pageCookies(home), "signedin=1", "the workspace pane stays signed in");

  await closeTemporaryPane(tab);
  Assert.ok(home.isConnected && !home.closing, "the workspace pane stays");
  await SpecialPowers.spawn(home.linkedBrowser, [], () => {
    content.document.cookie = "signedin=; Max-Age=0; Secure; SameSite=None; Path=/";
  });
  BrowserTestUtils.removeTab(home);
});

add_task(async function tmp_split_puts_a_temporary_pane_below() {
  const home = await workspaceTab();
  for (const word of ["split", "sp", "vs"]) {
    const tab = await tmpSplit(word, home);
    Assert.deepEqual(paneTabs(), [home, tab], `:tmp ${word}: the new pane follows`);
    const axis = word === "vs" ? "x" : "y";
    Assert.equal(rootAxis(), axis, word);
    Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), `${word}: temporary`);
    await closeTemporaryPane(tab);
  }
  BrowserTestUtils.removeTab(home);
});

add_task(async function a_refused_tmp_split_makes_no_tab_and_no_container() {
  const home = await workspaceTab();
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  // Showing the agent workspace may open its first tab; only the other tabs are counted.
  const ours = () => gBrowser.tabs.filter((t) => t.userContextId !== agent.userContextId).length;
  const count = ours();
  const containers = CIS.getPublicIdentities().length;
  const max = view().max;
  view().max = 1;
  try {
    const said = WorkspaceOps.openTemporaryTab(window, "vsplit");
    Assert.ok(said?.includes("pane"), `past [panes] max, refused as :vsplit is: ${said}`);
  } finally {
    view().max = max;
  }
  ww().switchTo({ id: agent.id });
  try {
    Assert.equal(
      WorkspaceOps.openTemporaryTab(window, "split"),
      "no temporary containers in the agent workspace",
      "refused in the agent workspace as :tmp is",
    );
  } finally {
    ww().switchTo({ id: mainDef().id });
  }
  Assert.equal(ours(), count, "no tab opened");
  Assert.equal(CIS.getPublicIdentities().length, containers, "and no container made");
  Assert.deepEqual(paneTabs(), [], "and no split");
  BrowserTestUtils.removeTab(home);
});

add_task(async function tmp_vsplit_on_a_lone_tab_starts_a_new_split_with_a_temporary_pane() {
  const a = /** @type {SplitTab} */ (await workspaceTab());
  const b = /** @type {SplitTab} */ (await workspaceTab());
  Assert.ok(view().showTabs([a, b], a).ok, "S1: a | b");
  await waitUntil(() => view().splits.shown === 1, "S1 shows");
  const lone = await workspaceTab();
  await waitUntil(() => view().hidden, "the third tab shows alone, S1 hidden");
  const tab = await tmpSplit("vsplit", lone);
  Assert.equal(view().splits.shown, 2, "the lone tab and the new pane are a new split");
  Assert.deepEqual(paneTabs(), [lone, tab], "the new pane is right of the lone tab");
  Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), "in a temporary container");
  Assert.equal(lone.userContextId, mainDef().userContextId, "the lone tab keeps its container");
  Assert.equal(view().splits.splits.length, 2, "S1 is kept, hidden");

  const ucid = tab.userContextId;
  BrowserTestUtils.removeTab(tab);
  await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "its container is deleted");
  for (const t of [lone, b, a]) BrowserTestUtils.removeTab(t);
  await waitUntil(() => !view().panes, "no split left");
});

add_task(async function a_temporary_tab_cannot_move_workspace() {
  const home = await workspaceTab();
  const other = WorkspaceStore.newWorkspace("tmp-target");
  try {
    const tab = await tmp(SITE, SITE);
    await runCommandLine("wsmove tmp-target");
    await waitUntil(
      () => shownNoticeText().includes("stays in its workspace"),
      "the move is refused",
    );
    Assert.equal(
      shownNoticeText(),
      "a temporary tab stays in its workspace: open it again with :tmp there",
      "with the spec's text",
    );
    Assert.ok(tab.isConnected && !tab.closing, "the tab stays open");
    Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), "in its container");
    Assert.equal(
      ww().moveTab(tab, { id: other.id }),
      "a temporary tab stays in its workspace: open it again with :tmp there",
      "WindowWorkspaces refuses every move of it, whatever asks",
    );
    BrowserTestUtils.removeTab(tab);
  } finally {
    await WorkspaceStore.deleteWorkspace(other.id, { confirmed: true });
    BrowserTestUtils.removeTab(home);
  }
});

const PICKER_ID = "vimma-workspace-picker";
const PANEL_ID = "vimma-panel";
const PROMPT_ID = "vimma-rename";
const pickerOpen = () =>
  !!(/** @type {HTMLDialogElement | null} */ (document.getElementById(PICKER_ID))?.open);
const pickerRowCount = () =>
  document.getElementById(PICKER_ID)?.querySelectorAll(".vimma-picker-row").length ?? 0;
const panelOpen = () => document.getElementById(PANEL_ID)?.hidden === false;
const promptOpen = () => document.getElementById(PROMPT_ID)?.hidden === false;

/** ctrl+b `key`. @param {string} key */
function prefix(key) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key);
}

const NOTICE_ID = "vimma-notice";
/** The notice's text while it shows, else null. */
const notice = () => {
  const n = document.getElementById(NOTICE_ID);
  return n && n.matches(":popover-open") ? n.textContent : null;
};

/** ctrl+b t from the focused page, and the new pane's tab once it has focus. */
async function prefixT() {
  const before = gBrowser.selectedTab;
  await focusContent(before.linkedBrowser);
  prefix("t");
  await waitUntil(() => gBrowser.selectedTab !== before, "ctrl+b t focused a new pane");
  const tab = /** @type {MozTabbrowserTab} */ (gBrowser.selectedTab);
  // The next ctrl+b t focuses this page, which needs its document first.
  await waitUntil(
    () =>
      !!tab.linkedBrowser.browsingContext?.currentWindowGlobal &&
      !tab.linkedBrowser.webProgress?.isLoadingDocument,
    "the new pane's page has loaded",
  );
  return tab;
}

// Decision 14 (since changed): ctrl+b t is temporary_pane, ctrl+b enter's pane in a temporary
// container.
add_task(async function prefix_t_opens_a_temporary_pane_along_the_longer_side() {
  const home = await workspaceTab();
  await pageCookie(home, "signedin");
  const mode = view().mode;
  view().mode = "dwindle";
  try {
    Assert.deepEqual(paneTabs(), [], "a lone tab");
    const right = await prefixT();
    Assert.deepEqual(paneTabs(), [home, right], "from a lone tab, two panes");
    Assert.equal(rootAxis(), "x", "the wide pane splits side by side");
    Assert.ok(WorkspaceStore.isTemporaryContainer(right.userContextId), "in a temporary container");
    Assert.ok(ww().isTemporary(right) && !ww().isForeign(right), "a temporary tab of the window");
    const w = ww().model.workspaces.find((x) => x.id === mainDef().id);
    Assert.ok(w?.tabs.includes(ww().idOf(right)), "in the workspace the split is in");
    Assert.equal(home.userContextId, mainDef().userContextId, "the old pane keeps its container");
    Assert.equal(home.linkedBrowser.currentURI.spec, SITE, "and its page");
    Assert.equal(await pageCookies(home), "signedin=1", "and its sign-in");
    Assert.equal(gURLBar.value, "", "its URL bar ready for an address, as after ctrl+b enter");

    const panel = /** @type {Element} */ (
      document.getElementById(/** @type {string} */ (right.linkedPanel))
    );
    const { width, height } = panel.getBoundingClientRect();
    Assert.less(width, height, `the new pane is tall (${width}x${height})`);
    const below = await prefixT();
    Assert.deepEqual(paneTabs(), [home, right, below], "a third pane");
    const root = view().panes?.root;
    const inner = root?.type === "split" ? root.children[1] : null;
    Assert.equal(inner?.type === "split" ? inner.axis : null, "y", "the tall pane splits below");
    Assert.notEqual(below.userContextId, right.userContextId, "each ctrl+b t a new container");
    Assert.ok(WorkspaceStore.isTemporaryContainer(below.userContextId), "also temporary");

    // From the tall pane, where dwindle would stack: manual puts the new pane right of it.
    view().mode = "manual";
    gBrowser.selectedTab = home;
    const right2 = await prefixT();
    const rect = (/** @type {MozTabbrowserTab} */ t) =>
      /** @type {Element} */ (
        document.getElementById(/** @type {string} */ (t.linkedPanel))
      ).getBoundingClientRect();
    Assert.greater(rect(right2).x, rect(home).x, "with layout = manual, right of the pane");
    Assert.equal(rect(right2).y, rect(home).y, "and beside it, not below");
    Assert.ok(WorkspaceStore.isTemporaryContainer(right2.userContextId), "temporary too");

    for (const t of [right2, below, right]) {
      const ucid = t.userContextId;
      BrowserTestUtils.removeTab(t);
      await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "closing it deletes its container");
    }
    await waitUntil(() => paneTabs().length === 0, "back to one pane");
    Assert.ok(home.isConnected && !home.closing, "the workspace pane stays");
  } finally {
    view().mode = mode;
    await SpecialPowers.spawn(home.linkedBrowser, [], () => {
      content.document.cookie = "signedin=; Max-Age=0; Secure; SameSite=None; Path=/";
    });
    BrowserTestUtils.removeTab(home);
  }
});

add_task(async function prefix_t_past_the_pane_max_is_refused_as_ctrl_b_enter_is() {
  const home = await workspaceTab();
  const max = view().max;
  view().max = 1;
  document.getElementById(NOTICE_ID)?.hidePopover?.();
  const tabs = gBrowser.tabs.length;
  const containers = CIS.getPublicIdentities().length;
  try {
    await focusContent(home.linkedBrowser);
    prefix("KEY_Enter");
    await waitUntil(() => notice() !== null, "ctrl+b enter is refused with a notice");
    const reason = /** @type {string} */ (notice()).replace(/^.*?: /, "");
    Assert.equal(reason, "at most 1 pane", `ctrl+b enter's reason: ${notice()}`);
    document.getElementById(NOTICE_ID)?.hidePopover?.();
    prefix("t");
    await waitUntil(() => notice() !== null, "ctrl+b t is refused with a notice");
    Assert.equal(
      notice(),
      "New pane in a new temporary container: at most 1 pane",
      "saying why, as ctrl+b enter does",
    );
    Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
    Assert.equal(CIS.getPublicIdentities().length, containers, "no container made");
    Assert.deepEqual(paneTabs(), [], "and no split");
  } finally {
    view().max = max;
    document.getElementById(NOTICE_ID)?.hidePopover?.();
    BrowserTestUtils.removeTab(home);
  }
});

add_task(async function tmp_pane_opens_the_same_temporary_pane() {
  const home = await workspaceTab();
  const tab = await tmpSplit("pane", home);
  Assert.deepEqual(paneTabs(), [home, tab], "the new pane follows");
  Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), "in a temporary container");
  await closeTemporaryPane(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function tmp_still_opens_a_temporary_tab() {
  const home = await workspaceTab();
  const tab = await tmp();
  Assert.deepEqual(paneTabs(), [], "a tab, not a pane");
  Assert.ok(WorkspaceStore.isTemporaryContainer(tab.userContextId), "in a temporary container");
  const ucid = tab.userContextId;
  BrowserTestUtils.removeTab(tab);
  await waitUntil(() => !CIS.getPublicIdentityFromId(ucid), "closing it deletes its container");
  BrowserTestUtils.removeTab(home);
});

/** In the open workspace picker, down to its last row: the private workspace's. */
async function toPrivateRow() {
  await waitUntil(() => pickerOpen() && pickerRowCount() > 1, "the workspace picker is open");
  for (let i = 0; i < pickerRowCount(); i++) EventUtils.synthesizeKey("j");
}

/**
 * The refusal of a move into the private workspace, before the y/N: the URL of a throwaway
 * session never reaches the private window, and no tab is left in its container.
 * @param {MozTabbrowserTab} tab
 */
async function refusedIntoPrivate(tab) {
  await waitUntil(
    () => shownNoticeText().includes("stays in its workspace"),
    "the move is refused",
  );
  Assert.equal(
    shownNoticeText(),
    "a temporary tab stays in its workspace: open it again with :tmp there",
    "with the spec's text",
  );
  Assert.ok(!promptOpen(), "before the y/N");
  Assert.ok(tab.isConnected && !tab.closing, "the tab stays open");
  Assert.ok(
    !BrowserWindowTracker.orderedWindows.some((w) => PrivateBrowsingUtils.isWindowPrivate(w)),
    "no private window opened",
  );
}

add_task(async function a_temporary_tab_cannot_move_into_the_private_workspace() {
  const home = await workspaceTab();
  try {
    const tab = await tmp(SITE, SITE);
    // An earlier task's refusal may still show.
    vimmaStateOf(window).notice.hide();
    await focusContent(tab.linkedBrowser);
    // The workspace picker's m on the private row.
    prefix("w");
    await toPrivateRow();
    EventUtils.synthesizeKey("m");
    await refusedIntoPrivate(tab);
    if (pickerOpen()) EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !pickerOpen(), "the picker closed");

    // The side panel's m on the tab's row, then the private row.
    vimmaStateOf(window).notice.hide();
    await focusContent(tab.linkedBrowser);
    prefix("b");
    await waitUntil(panelOpen, "the side panel is open");
    EventUtils.synthesizeKey("m");
    await toPrivateRow();
    EventUtils.synthesizeKey("KEY_Enter");
    await refusedIntoPrivate(tab);
    if (pickerOpen()) EventUtils.synthesizeKey("KEY_Escape");
    BrowserTestUtils.removeTab(tab);
  } finally {
    BrowserTestUtils.removeTab(home);
  }
});

// Delivery 2 (decision 16): numbered text markers in the tab line, the side panel, the status
// bar and the workspace picker, in a theme colour of their own.
const segment = (/** @type {string} */ id) =>
  /** @type {HTMLElement | null} */ (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`) ?? null
  );
/** The tab line's entry of `tab`, by its number in the workspace. @param {MozTabbrowserTab} tab */
const lineEntry = (tab) =>
  document
    .getElementById("vimma-tabline")
    ?.querySelector(`.vimma-tabline-tab[data-number="${gBrowser.visibleTabs.indexOf(tab) + 1}"]`);
/** @param {MozTabbrowserTab} tab */
const lineMarker = (tab) => lineEntry(tab)?.querySelector(".vimma-tabline-temporary")?.textContent;
/** @param {MozTabbrowserTab} tab */
const panelMarker = (tab) =>
  document
    .getElementById(PANEL_ID)
    ?.querySelector(`.vimma-panel-row:nth-child(${gBrowser.visibleTabs.indexOf(tab) + 1})`)
    ?.querySelector(".vimma-panel-temporary")?.textContent;
const pickerRowTexts = () =>
  [...(document.getElementById(PICKER_ID)?.querySelectorAll(".vimma-picker-row") ?? [])].map(
    (r) => r.textContent ?? "",
  );

add_task(async function markers_number_temporary_tabs_in_the_bar_line_panel_and_picker() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.ui.tabline", "always"]] });
  const home = await workspaceTab();
  try {
    const a = await tmp(SITE, SITE);
    const b = await tmp(SITE, SITE);

    await waitUntil(
      () => segment("temporary")?.textContent?.startsWith("◇ tmp2"),
      "the bar: ◇ tmp2",
    );
    const seg = /** @type {HTMLElement} */ (segment("temporary"));
    Assert.equal(seg.style.color, "var(--vimma-text-bright-green)", "in its own colour");
    Assert.equal(
      seg.querySelector(".vimma-sb-sr")?.textContent,
      "temporary container tmp2",
      "read in words",
    );
    await waitUntil(
      () => lineMarker(a) === "tmp1" && lineMarker(b) === "tmp2",
      "the line: tmp1, tmp2",
    );
    Assert.equal(lineMarker(home), undefined, "no marker on a workspace tab");

    await focusContent(b.linkedBrowser);
    prefix("b");
    await waitUntil(panelOpen, "the side panel is open");
    await waitUntil(
      () => panelMarker(a) === "tmp1" && panelMarker(b) === "tmp2",
      "the panel: tmp1/2",
    );
    Assert.equal(panelMarker(home), undefined, "no marker on a workspace tab's row");
    Assert.equal(
      document
        .getElementById(PANEL_ID)
        ?.querySelector(".vimma-panel-temporary")
        ?.getAttribute("aria-label"),
      "temporary tmp1",
      "the row reads the marker as the tab line does",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !panelOpen(), "the side panel closed");

    await focusContent(b.linkedBrowser);
    prefix("w");
    await waitUntil(() => pickerOpen() && pickerRowCount() > 0, "the workspace picker is open");
    Assert.ok(
      pickerRowTexts().some((t) => t.includes("main") && t.includes(", 2 temporary")),
      `main's row counts 2 temporary: ${JSON.stringify(pickerRowTexts())}`,
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !pickerOpen(), "the picker closed");

    gBrowser.selectedTab = home;
    await waitUntil(() => !segment("temporary"), "no temporary segment on a workspace tab");

    // A closed container's number is free again; an open one's stays with it.
    BrowserTestUtils.removeTab(a);
    gBrowser.selectedTab = b;
    const c = await tmp(SITE, SITE);
    await waitUntil(
      () => lineMarker(c) === "tmp1" && lineMarker(b) === "tmp2",
      "tmp1 again, tmp2 kept",
    );
    BrowserTestUtils.removeTab(c);
    BrowserTestUtils.removeTab(b);
  } finally {
    BrowserTestUtils.removeTab(home);
  }
});

add_task(async function tmp_refuses_javascript_and_data_urls() {
  const count = gBrowser.tabs.length;
  const containers = CIS.getPublicIdentities().length;
  for (const text of ["javascript:alert(1)", " data:text/html,<p>x</p>"]) {
    Assert.equal(
      WorkspaceOps.openTemporaryTab(window, text),
      "blocked: javascript: and data: URLs can't be opened from the command line",
      `${text.trim()} is refused, as :open refuses it`,
    );
  }
  Assert.equal(gBrowser.tabs.length, count, "no tab opened");
  Assert.equal(CIS.getPublicIdentities().length, containers, "and no container made");
});

add_task(async function tmp_is_refused_in_the_agent_workspace() {
  const agent = /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
  ww().switchTo({ id: agent.id });
  try {
    const count = gBrowser.tabs.length;
    // Earlier tasks' containers may still be going away: only a new one counts.
    const ids = () =>
      CIS.getPublicIdentities().map((/** @type {{userContextId: number}} */ i) => i.userContextId);
    const known = new Set(ids());
    Assert.equal(
      openTemporaryTab(window),
      "no temporary containers in the agent workspace",
      "refused with the spec's text",
    );
    Assert.equal(gBrowser.tabs.length, count, "no tab opened");
    await focusContent(gBrowser.selectedBrowser);
    prefix("t");
    await waitUntil(
      () => shownNoticeText().includes("no temporary containers in the agent workspace"),
      "ctrl+b t is refused with the same text",
    );
    Assert.equal(gBrowser.tabs.length, count, "and opens no tab");
    Assert.deepEqual(
      ids().filter((id) => !known.has(id)),
      [],
      "nor a container",
    );
    Assert.deepEqual(paneTabs(), [], "nor a pane");
  } finally {
    ww().switchTo({ id: mainDef().id });
  }
});

add_task(async function tmp_is_refused_in_the_private_workspace() {
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const count = win.gBrowser.tabs.length;
    const containers = CIS.getPublicIdentities().length;
    for (const text of ["", "vsplit", "split", "pane"]) {
      Assert.equal(
        WorkspaceOps.openTemporaryTab(win, text),
        "the private workspace is discarded when it closes already",
        `:tmp ${text}: refused with the spec's text`,
      );
    }
    await SimpleTest.promiseFocus(win);
    win.gBrowser.selectedBrowser.focus();
    EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
    EventUtils.synthesizeKey("t", {}, win);
    await waitUntil(() => {
      const n = win.document.getElementById(NOTICE_ID);
      return (
        !!n?.matches(":popover-open") &&
        n.textContent === "the private workspace is discarded when it closes already"
      );
    }, "ctrl+b t is refused with the same text");
    Assert.equal(win.gBrowser.tabs.length, count, "no tab opened");
    Assert.equal(CIS.getPublicIdentities().length, containers, "and no container made");
    Assert.ok(!PaneViews.get(win)?.panes, "and no split");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
});

add_task(async function an_external_link_never_lands_in_a_temporary_container() {
  const home = await workspaceTab();
  const tab = await tmp(`${SITE}?ext`, `${SITE}?ext`);
  const uri = Services.io.newURI(`${SITE}?ext`);
  // Firefox's guess picks the container of a visible tab showing the site: here, only the
  // temporary one does.
  Assert.equal(
    WorkspaceRouter.externalUserContextId(uri, window, true),
    mainDef().userContextId,
    "the link takes the workspace's container",
  );
  const { OPEN_CURRENTWINDOW, OPEN_NEWTAB } = Ci.nsIBrowserDOMWindow;
  Assert.equal(
    WorkspaceRouter.externalWhere(OPEN_CURRENTWINDOW, window),
    OPEN_NEWTAB,
    "and never loads in the temporary tab that is selected",
  );
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function ctl_state_marks_temporary_tabs() {
  const home = await workspaceTab(`${SITE}?ws`);
  const tab = await tmp(`${SITE}?tmp`, `${SITE}?tmp`);
  const state = VimmaControl._commands.state();
  const listed = /** @type {{ url: string, temporary?: boolean }[]} */ (state.tabs);
  const temp = listed.find((t) => t.url === `${SITE}?tmp`);
  const ws = listed.find((t) => t.url === `${SITE}?ws`);
  Assert.strictEqual(temp?.temporary, true, "the temporary tab is listed temporary: true");
  Assert.ok(ws && !("temporary" in ws), "a workspace tab has no temporary field");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

add_task(async function agent_tabs_list_no_temporary_tab() {
  const home = await workspaceTab();
  const tab = await tmp(SITE, SITE);
  const listed = agentTabs(agentWorkspace(1), 1).map((/** @type {{ tab: unknown }} */ r) => r.tab);
  Assert.ok(!listed.includes(tab), "agents never see a temporary tab");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(home);
});

/** A fresh definitions path in the profile, removed at the end. */
function freshPath() {
  const path = PathUtils.join(PathUtils.profileDir, `vimma-tmp-test-${files.length}.json`);
  files.push(path, `${path}.bak`, `${path}.tmp`);
  return path;
}

/** Writes a definitions file recording `temporary`. @param {object[]} temporary */
async function fileRecording(temporary) {
  const path = freshPath();
  await IOUtils.writeJSON(path, { schema: 1, lastActive: null, workspaces: [], temporary });
  return path;
}

/** A cookie in container `userContextId`. @param {number} userContextId */
function setCookie(userContextId) {
  Services.cookies.add(
    "example.com",
    "/",
    "left",
    "1",
    true,
    false,
    false,
    Date.now() + 86400000,
    { userContextId },
    Ci.nsICookie.SAMESITE_NONE,
    Ci.nsICookie.SCHEME_HTTPS,
  );
}

add_task(async function a_recorded_container_left_by_a_crash_is_removed_at_startup() {
  const name = "vimma temporary 0badc0de";
  const { userContextId } = CIS.create(name, "fence", "toolbar");
  setCookie(userContextId);
  const path = await fileRecording([{ userContextId, name }]);
  const store = new WorkspaceStoreImpl({ path });
  await store.init();
  Assert.ok(!CIS.getPublicIdentityFromId(userContextId), "the container is deleted");
  Assert.equal(cookieCount(userContextId), 0, "with its cookies");
  await store.finalize();
  const onDisk = await IOUtils.readJSON(path);
  Assert.ok(!("temporary" in onDisk), "the file no longer records it");
  for (const w of store.definitions.workspaces) {
    if (w.userContextId) CIS.remove(w.userContextId);
  }
});

add_task(async function a_renamed_recorded_container_is_kept() {
  const name = "vimma temporary 5eed";
  const { userContextId } = CIS.create(name, "fence", "toolbar");
  CIS.update(userContextId, "bank", "dollar", "green");
  setCookie(userContextId);
  const path = await fileRecording([{ userContextId, name }]);
  const store = new WorkspaceStoreImpl({ path });
  await store.init();
  Assert.equal(CIS.getPublicIdentityFromId(userContextId)?.name, "bank", "the container stays");
  Assert.equal(cookieCount(userContextId), 1, "with its cookies");
  await store.finalize();
  Assert.ok(!("temporary" in (await IOUtils.readJSON(path))), "and is no longer recorded");
  for (const w of store.definitions.workspaces) {
    if (w.userContextId) CIS.remove(w.userContextId);
  }
  CIS.remove(userContextId);
});

add_task(async function a_temporary_tab_restored_into_a_deleted_container_is_closed() {
  const home = await workspaceTab();
  // What session restore brings back after a quit: a tab of a recorded container, which the
  // startup cleanup deletes.
  const name = "vimma temporary feed";
  const { userContextId } = CIS.create(name, "fence", "toolbar");
  const restored = BrowserTestUtils.addTab(gBrowser, `${SITE}?restored`, { userContextId });
  await BrowserTestUtils.browserLoaded(restored.linkedBrowser);
  setCookie(userContextId);
  WorkspaceStore.cleanTemporary([{ userContextId, name }]);
  await waitUntil(() => !restored.isConnected, "the restored tab is closed");
  Assert.ok(!CIS.getPublicIdentityFromId(userContextId), "its container is gone");
  await waitUntil(() => cookieCount(userContextId) === 0, "and what it stored meanwhile");
  await new Promise((r) => setTimeout(r, 500));
  Assert.deepEqual(closedOf(userContextId), [], "it is not in the recently closed tabs");
  Assert.equal(tabsOf(userContextId).length, 0, "no tab of it is left");
  BrowserTestUtils.removeTab(home);
});
