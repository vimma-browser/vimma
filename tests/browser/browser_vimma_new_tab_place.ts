/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/new-tab-place.md: `[tabs] new_tab` puts a new tab without a place of its own at
// the end, right after the current tab or right before it; new_tab_after and new_tab_before
// place one tab whatever the key says.

"use strict";

/* global focusContent, waitUntil, runCommandLine -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { NewTabPlacement } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/tab-ops.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);

const PAGE = "https://example.com/";
const mac = { mac: Services.appinfo.OS === "Darwin" };

const created: string[] = [];

registerCleanupFunction(async () => {
  NewTabPlacement.configure("end");
  VimmaHost.configure({ keymap: compileKeymap({}, mac) });
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  for (const id of created) await WorkspaceStore.deleteWorkspace(id, { confirmed: true });
  Services.prefs.clearUserPref("browser.tabs.splitview.hasUsed");
});

/** Each tab's URL query as its name; "start" for the first tab, "new" for any other tab. */
function names(tabs: MozTabbrowserTab[]) {
  return tabs.map((t, i) => {
    const query = t.linkedBrowser.currentURI.spec.split("?")[1];
    if (query) return query;
    return t === gBrowser.tabs[0] && i === 0 ? "start" : "new";
  });
}

/** The shown workspace's tabs by name, in order. */
const shown = () => names(gBrowser.visibleTabs);

/**
 * Back to `"end"`, then closes every tab but the first and opens loaded tabs `t1`..`t{n}`.
 */
async function fresh(n: number) {
  NewTabPlacement.configure("end");
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  const tabs: MozTabbrowserTab[] = [];
  for (let i = 1; i <= n; i++) {
    const tab = BrowserTestUtils.addTab(gBrowser, `${PAGE}?t${i}`);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
    tabs.push(tab);
  }
  return tabs;
}

/** Selects `tab` and focuses its page, so bare keys are normal mode's. */
async function selectPage(tab: MozTabbrowserTab) {
  if (gBrowser.selectedTab !== tab) await BrowserTestUtils.switchTab(gBrowser, tab);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
}

/** Runs `open` and returns the tab it opened, once it has its place. */
async function opened(open: () => unknown): Promise<MozTabbrowserTab> {
  const event = BrowserTestUtils.waitForEvent(gBrowser.tabContainer, "TabOpen");
  await open();
  return (await event).target as MozTabbrowserTab;
}

/** The index in the shown tabs that `tab` has. */
const at = (tab: MozTabbrowserTab) => gBrowser.visibleTabs.indexOf(tab);

/** Closes `tab` and selects `back`, so the next route starts from the same tabs. */
async function closeAndSelect(tab: MozTabbrowserTab, back: MozTabbrowserTab) {
  gBrowser.removeTab(tab);
  await selectPage(back);
}

add_task(async function end_keeps_firefoxs_place() {
  const tabs = await fresh(4);
  await selectPage(tabs[1]);
  const tab = await opened(() => EventUtils.synthesizeKey("t"));
  Assert.equal(at(tab), 5, '"end": t opens the new tab last, as Firefox does');
});

/** The routes of behaviour 3: each opens one tab with no place of its own. */
const ROUTES: [string, () => unknown][] = [
  ["t", () => EventUtils.synthesizeKey("t")],
  // new_tab's key is control+t on macOS too; Firefox's cmd+t is off there (firefox-keys.ts).
  ["ctrl+t", () => EventUtils.synthesizeKey("t", { ctrlKey: true })],
  [":tabnew", () => runCommandLine("tabnew")],
  [":tabnew <address>", () => runCommandLine(`tabnew ${PAGE}?typed`)],
  [
    "P",
    () => {
      SpecialPowers.clipboardCopyString(`${PAGE}?pasted`);
      EventUtils.synthesizeKey("P", { shiftKey: true });
    },
  ],
  [
    "a link from another app",
    () =>
      window.browserDOMWindow.openURI(
        Services.io.newURI(`${PAGE}?external`),
        null,
        Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
        Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL,
        Services.scriptSecurityManager.getSystemPrincipal(),
      ),
  ],
];

add_task(async function after_and_before_place_a_new_tab_next_to_the_current_one() {
  const tabs = await fresh(4);
  for (const place of ["after", "before"] as const) {
    NewTabPlacement.configure(place);
    for (const [route, open] of ROUTES) {
      await selectPage(tabs[1]);
      const tab = await opened(open);
      // start, t1, t2 (current), t3, t4: right after t2 is 3, right before it 2.
      Assert.equal(at(tab), place === "after" ? 3 : 2, `"${place}": ${route}`);
      Assert.equal(at(tabs[1]), place === "after" ? 2 : 3, `"${place}": ${route}, t2 stays`);
      await closeAndSelect(tab, tabs[1]);
    }
  }
});

// Behaviour 8: a background tab with no opener, as the side panel opens a bookmark.
add_task(async function a_background_tab() {
  const tabs = await fresh(3);
  for (const place of ["after", "before"] as const) {
    NewTabPlacement.configure(place);
    await selectPage(tabs[1]);
    const tab = await opened(() =>
      window.openTrustedLinkIn(`${PAGE}?bookmark`, "tab", { inBackground: true }),
    );
    Assert.equal(gBrowser.selectedTab, tabs[1], `"${place}": the tab opened in the background`);
    Assert.equal(at(tab), place === "after" ? 3 : 2, `"${place}": next to the current tab`);
    await closeAndSelect(tab, tabs[1]);
  }
});

// Behaviour 4: "right after" and "right before" are places in the shown workspace's tabs.
add_task(async function other_workspaces_tabs_are_stepped_over() {
  const other = WorkspaceStore.addWorkspace({
    name: "ntp-other",
    color: "blue",
    icon: "briefcase",
  });
  created.push(other.id);
  const tabs = await fresh(2);
  const hidden = BrowserTestUtils.addTab(gBrowser, `${PAGE}?h1`, {
    userContextId: other.userContextId ?? undefined,
  });
  await BrowserTestUtils.browserLoaded(hidden.linkedBrowser);
  const t3 = BrowserTestUtils.addTab(gBrowser, `${PAGE}?t3`);
  await BrowserTestUtils.browserLoaded(t3.linkedBrowser);
  await waitUntil(() => hidden.hidden, "h1 is hidden");
  Assert.deepEqual(shown(), ["start", "t1", "t2", "t3"], "sanity: this workspace's tabs");

  NewTabPlacement.configure("before");
  await selectPage(t3);
  const before = await opened(() => EventUtils.synthesizeKey("t"));
  Assert.deepEqual(shown(), ["start", "t1", "t2", "new", "t3"], '"before" t3: right before it');
  await closeAndSelect(before, tabs[1]);
  NewTabPlacement.configure("after");
  const after = await opened(() => EventUtils.synthesizeKey("t"));
  Assert.deepEqual(shown(), ["start", "t1", "t2", "new", "t3"], '"after" t2: right after it');
  Assert.ok(hidden.hidden, "h1 stays hidden");
  gBrowser.removeTab(after);

  // A background tab for the other workspace is not placed by this one's current tab.
  const elsewhere = await opened(() =>
    gBrowser.addTab(`${PAGE}?h2`, {
      userContextId: other.userContextId ?? undefined,
      inBackground: true,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    }),
  );
  Assert.equal(gBrowser.tabs.at(-1), elsewhere, "another workspace's tab goes to the end");
  gBrowser.removeTab(elsewhere);
  gBrowser.removeTab(hidden);
});

// Behaviour 5: a link, a reopened tab and an agent's quiet open keep their place.
add_task(async function a_link_a_reopened_tab_and_an_agents_tab_keep_their_place() {
  const tabs = await fresh(4);
  NewTabPlacement.configure("before");
  await selectPage(tabs[1]);
  const link = await opened(() =>
    gBrowser.addTab(`${PAGE}?link`, {
      relatedToCurrent: true,
      inBackground: true,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    }),
  );
  Assert.equal(at(link), 3, '"before": a tab opened from t2 still goes after its page');
  gBrowser.removeTab(link);

  NewTabPlacement.configure("after");
  gBrowser.removeTab(tabs[3]);
  await selectPage(tabs[0]);
  const reopened = await opened(() => SessionStore.undoCloseTab(window, 0));
  Assert.equal(at(reopened), 4, '"after": a reopened tab takes its old place, not after t1');
  gBrowser.removeTab(reopened);

  const ww = WindowWorkspaces.get(window) as { quietly<T>(open: () => T): T };
  const quiet = await opened(() =>
    ww.quietly(() =>
      gBrowser.addTab(`${PAGE}?agent`, {
        inBackground: true,
        triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      }),
    ),
  );
  Assert.equal(gBrowser.tabs.at(-1), quiet, "an agent's quiet background open goes to the end");
  gBrowser.removeTab(quiet);
});

// Behaviour 7: after the pinned tabs, the nearest place to a pinned current tab.
add_task(async function next_to_a_pinned_tab() {
  const tabs = await fresh(2);
  // Decision 11 of m3-workspaces unpins a tab in a window with workspaces; a tab pinned before
  // it, or in a window without them, stays pinned.
  const ww = WindowWorkspaces.get(window) as { unpinsPinnedTabs: boolean };
  ww.unpinsPinnedTabs = false;
  gBrowser.pinTab(tabs[0]);
  Assert.equal(gBrowser.tabs[0], tabs[0], "sanity: t1 is pinned, first");
  for (const place of ["after", "before"] as const) {
    NewTabPlacement.configure(place);
    if (gBrowser.selectedTab !== tabs[0]) await BrowserTestUtils.switchTab(gBrowser, tabs[0]);
    const tab = await opened(() => window.BrowserCommands.openTab());
    Assert.equal(gBrowser.tabs.indexOf(tab), 1, `"${place}": first place after the pinned tab`);
    Assert.ok(!tab.pinned, `"${place}": not pinned`);
    gBrowser.removeTab(tab);
  }
  gBrowser.unpinTab(tabs[0]);
  ww.unpinsPinnedTabs = true;
});

// Behaviour 6: a split counts as one; "end" and "after" keep the split rule, "before" goes
// right before the split's tabs.
add_task(async function a_new_tab_from_a_split_goes_beside_it() {
  const tabs = await fresh(4);
  const view = PaneViews.get(window) as {
    split(d: string, o: { tab: MozTabbrowserTab }): { ok: boolean };
  };
  await selectPage(tabs[1]);
  Assert.ok(view.split("vertical", { tab: tabs[2] }).ok, "t2 | t3");
  await waitUntil(() => !!tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "split");
  const want = { end: 4, after: 4, before: 2 };
  for (const place of ["end", "after", "before"] as const) {
    NewTabPlacement.configure(place);
    gBrowser.selectedTab = tabs[1];
    const tab = await opened(() => window.BrowserCommands.openTab());
    await waitUntil(() => at(tab) === want[place], `"${place}": at ${want[place]}`);
    Assert.ok(!tab.splitview, `"${place}": the new tab joined no split`);
    Assert.ok(tabs[1].splitview && tabs[2].splitview === tabs[1].splitview, "the split is whole");
    gBrowser.removeTab(tab);
  }
});

// Behaviour 9: the actions place one tab whatever the key says, by key and by name.
add_task(async function new_tab_after_and_before_ignore_the_key() {
  VimmaHost.configure({
    keymap: compileKeymap({ keys: { new_tab_after: ["F8"], new_tab_before: ["F9"] } }, mac),
  });
  const tabs = await fresh(4);
  for (const place of ["end", "after", "before"] as const) {
    NewTabPlacement.configure(place);
    await selectPage(tabs[1]);
    const after = await opened(() => EventUtils.synthesizeKey("KEY_F8"));
    Assert.equal(at(after), 3, `"${place}": new_tab_after's key, right after t2`);
    await closeAndSelect(after, tabs[1]);
    const before = await opened(() => EventUtils.synthesizeKey("KEY_F9"));
    Assert.equal(at(before), 2, `"${place}": new_tab_before's key, right before t2`);
    await closeAndSelect(before, tabs[1]);
    const named = await opened(() => runCommandLine("new_tab_before"));
    Assert.equal(at(named), 2, `"${place}": :new_tab_before`);
    await closeAndSelect(named, tabs[1]);
    const namedAfter = await opened(() => runCommandLine("new_tab_after"));
    Assert.equal(at(namedAfter), 3, `"${place}": :new_tab_after`);
    await closeAndSelect(namedAfter, tabs[1]);
  }
  // Only the one tab: the next ctrl+t follows the key again.
  NewTabPlacement.configure("end");
  const next = await opened(() => EventUtils.synthesizeKey("t"));
  Assert.equal(at(next), 5, "the next new tab follows the key");
});

// A new pane's tab is the split's own, placed right after the pane it was split from
// (docs/specs/m4-split-panes.md), whatever `[tabs] new_tab` says.
add_task(async function a_new_panes_tab_keeps_the_split_order() {
  for (const place of ["after", "before"] as const) {
    const tabs = await fresh(3);
    NewTabPlacement.configure(place);
    await selectPage(tabs[1]);
    const view = PaneViews.get(window) as { split(d: string): { ok: boolean } };
    const pane = await opened(() => Assert.ok(view.split("vertical").ok, "t2 | new pane"));
    await waitUntil(() => !!pane.splitview && pane.splitview === tabs[1].splitview, "split");
    Assert.equal(at(pane), at(tabs[1]) + 1, `"${place}": the pane's tab right after t2`);
    Assert.equal(at(tabs[0]) + 1, at(tabs[1]), `"${place}": t1 still right before t2`);
    Assert.equal(at(tabs[2]), at(pane) + 1, `"${place}": t3 right after the split`);
  }
});
