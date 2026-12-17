/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/drop.md, delivery 1: `:drop` across windows and the private line. A match in
// this window wins over one in another window, which is raised only when this one has none; a
// normal window never goes to a private tab, and the private workspace matches and opens only
// its own, with no route applied. The tasks in one window are in browser_vimma_drop.js.

"use strict";

/* global waitUntil -- from head.js */
/* global DropTest -- from head_vimma_drop.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_drop.js", this);

const { WorkspaceRouter } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
);
const { resolveRoutes } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/routes.mjs",
);
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);

const { WorkspaceStore, def, ww, openAt, runIn, nextTab, countOpens, loadedUrl } = DropTest;

/** @param {Record<string, string>[]} rules */
const route = (rules) => WorkspaceRouter.setRoutes(resolveRoutes(rules));

/** @type {ContainedWorkspace} */
let work;

add_task(async function setup() {
  await ww().ready;
  work = /** @type {ContainedWorkspace} */ (
    WorkspaceStore.addWorkspace({ name: "drw-work", color: "blue", icon: "briefcase" })
  );
  await waitUntil(
    () => ww().model.workspaces.some((w) => w.name === "drw-work"),
    "drw-work is in the window",
  );
  registerCleanupFunction(async () => {
    route([]);
    ww().switchTo({ id: def("main").id });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
    await WorkspaceStore.deleteWorkspace(work.id, { confirmed: true });
    await SimpleTest.promiseFocus(window);
  });
});

/** Every tab of this window but the first closed, back in main. */
function tidy() {
  route([]);
  ww().switchTo({ id: def("main").id });
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
}

/** A page of example.org selected in main: where the tasks type in this window. */
async function startHere() {
  ww().switchTo({ id: def("main").id });
  const tab = await openAt("https://example.org/?start");
  gBrowser.selectedTab = tab;
  return tab;
}

add_task(async function drop_raises_another_window_only_when_this_one_has_no_match() {
  const start = await startHere();
  const win2 = await BrowserTestUtils.openNewBrowserWindow();
  const far = await openAt("https://example.com/?far", { win: win2 });
  far.updateLastAccessed(Date.now() + 60000);
  const near = await openAt("https://example.com/?near", { userContextId: work.userContextId });
  near.updateLastAccessed(Date.now() - 60000);

  await runIn("drop example.com", start);
  await waitUntil(() => gBrowser.selectedTab === near, "this window's match, in another workspace");
  Assert.equal(Services.focus.activeWindow, window, "this window stays in front");

  BrowserTestUtils.removeTab(near);
  await runIn("drop example.com", start);
  await waitUntil(
    () => win2.gBrowser.selectedTab === far && Services.focus.activeWindow === win2,
    "with none here, the other window comes to the front on its tab",
  );
  await BrowserTestUtils.closeWindow(win2);
  tidy();
});

add_task(async function drop_from_a_normal_window_never_goes_to_a_private_tab() {
  const start = await startHere();
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const secret = await openAt("https://example.com/?private", { win: priv });
  secret.updateLastAccessed(Date.now() + 60000);
  await SimpleTest.promiseFocus(window);
  const opened = nextTab();
  await runIn("drop example.com", start);
  const tab = await opened;
  Assert.equal(tab.ownerDocument.defaultView, window, "a new tab opens in this window");
  Assert.notEqual(priv.gBrowser.selectedTab, secret, "the private tab is not gone to");
  Assert.equal(Services.focus.activeWindow, window, "the private window stays behind");
  await BrowserTestUtils.closeWindow(priv);
  tidy();
});

add_task(async function drop_in_the_private_workspace_stays_there() {
  await startHere();
  const mine = await openAt("https://example.com/?normal");
  mine.updateLastAccessed(Date.now() + 60000);
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const pstart = await openAt("https://example.org/?pstart", { win: priv });
  const pmatch = await openAt("https://example.com/?pmatch", { win: priv });
  await runIn("drop example.com", pstart);
  await waitUntil(() => priv.gBrowser.selectedTab === pmatch, "the private tab is gone to");
  Assert.notEqual(gBrowser.selectedTab, mine, "not the normal window's");

  BrowserTestUtils.removeTab(pmatch);
  const opened = nextTab(priv);
  await runIn("drop example.com", pstart);
  const tab = await opened;
  Assert.ok(PrivateBrowsingUtils.isBrowserPrivate(tab.linkedBrowser), "a miss opens privately");
  Assert.equal(Services.focus.activeWindow, priv, "in the private window");
  await BrowserTestUtils.closeWindow(priv);
  tidy();
});

add_task(async function drop_in_the_private_workspace_follows_no_route() {
  await startHere();
  route([{ domain: "example.net", workspace: "drw-work" }]);
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const pstart = await openAt("https://example.org/?pstart", { win: priv });
  const opens = countOpens();
  const opened = nextTab(priv);
  await runIn("drop example.net/private", pstart);
  const tab = await opened;
  Assert.equal(await loadedUrl(tab), "http://example.net/private", "the miss opens");
  Assert.ok(PrivateBrowsingUtils.isBrowserPrivate(tab.linkedBrowser), "in the private window");
  Assert.equal(opens.count, 1, "and no tab opens in a normal window");
  opens.stop();
  Assert.ok(
    ![...gBrowser.tabs].some((t) => t.userContextId === work.userContextId),
    "nothing opened in drw-work",
  );
  await BrowserTestUtils.closeWindow(priv);
  tidy();
});
