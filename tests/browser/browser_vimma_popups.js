/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/popup-blocked.md. Firefox's "pop-up blocked" bar is answered as Vimma's other
// browser questions are: `y` allows the site, `n` blocks it, Esc closes the bar, with the
// permission prompt's guards (armed after security.notification_enable_delay with no key in
// between, never from a field or the command line). The status bar names the keys. :popups opens
// a picker over the bar's other options (open one pop-up, stop showing the bar, settings), run
// through Firefox's PopupAndRedirectBlockerObserver. Nothing blocked: a notice. In the agent
// workspace no key answers the bar and the picker refuses: nothing is granted
// (docs/security/12-agents-mcp.md M10). A mistaken n is undone from :popups, without the bar: allow
// the site, or reset it.
// The bar names its keys too, in a line beside its button, as the permission prompts do.

"use strict";

/* global PopupNotifications -- the browser window's doorhanger prompts (browser.js) */
/* global waitUntil, runCommandLine, shownNoticeText -- from head.js */

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const BLOCKING = ROOT + "file_vimma_popups.html";
const PAGE = "https://example.com/";
const PICKER_ID = "vimma-popup-picker";
const DELAY = 400;
const UNARMED = "pop-up blocked";
const CUE = "pop-up blocked · y allow · n block · Esc close";
const FIELD_CUE = "pop-up blocked · Esc, then y allow · n block";
const UNDO_CUE = "pop-ups blocked · :popups to allow";
const LOCKED_CUE = "pop-up blocked · Esc close";
const LOCK_PREF = "dom.disable_open_during_load";

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

/** The picker, a <dialog> (ui/picker.mts); null until its first opening makes it. */
const picker = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(PICKER_ID));
const isOpen = () => !!picker()?.open;
const rows = () => [
  .../** @type {NodeListOf<HTMLElement>} */ (picker()?.querySelectorAll("[role=option]") ?? []),
];
const ids = () => rows().map((r) => r.dataset.id);
const title = (/** @type {Element} */ row) =>
  found(row.querySelector(".vimma-picker-title")).textContent;
const cue = () =>
  document.querySelector('#vimma-statusbar [data-segment="popups"]')?.textContent ?? null;
const bar = (browser = gBrowser.selectedBrowser) =>
  gBrowser.readNotificationBox(browser)?.getNotificationWithValue("popup-blocked") ?? null;
/** The keys line inside the bar, the permission prompt's (host/prompt-keys.mts). */
const line = () => bar()?.querySelector(".vimma-prompt-keys") ?? null;
/** The line says `text` and shows: armed, and visible. @param {string} text */
const lineShows = (text) =>
  line()?.textContent === text &&
  found(line()).hasAttribute("armed") &&
  getComputedStyle(found(line())).visibility === "visible";
/** The line is there, keeping its place, but hidden while the keys wait. */
const lineWaits = () =>
  !!line() &&
  !found(line()).hasAttribute("armed") &&
  getComputedStyle(found(line())).visibility === "hidden";

/** @param {number} ms */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const openPicker = () => runCommandLine("popups");

const cmdlineOpen = () => {
  const el = document.getElementById("vimma-cmdline");
  return !!el && !el.hidden;
};

/**
 * The open picker's rows. The dialog keeps its last rows after it closes, so a count alone can
 * pass before the rows load and the picker opens.
 * @param {number} n
 */
const pickerShows = (n) => waitUntil(() => isOpen() && rows().length === n, `${n} rows`);

/** A foreground tab on the fixture, once Firefox shows its bar. */
async function blockingTab(options = {}) {
  const tab = BrowserTestUtils.addTab(gBrowser, BLOCKING, options);
  gBrowser.selectedTab = tab;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  await waitUntil(() => !!bar(tab.linkedBrowser), "Firefox shows the pop-up blocked bar");
  return tab;
}

/**
 * The pop-up's tab. waitForAnyTab, because without it a waiter takes the first tab that opens,
 * and the two pop-ups open together.
 * @param {string} query
 */
const popupTab = (query) =>
  BrowserTestUtils.waitForNewTab(gBrowser, (url) => url === `${BLOCKING}?${query}`, true, true);

/**
 * Selects `tab`. Closing a pop-up's tab gives the selection back to its opener, and switchTab to
 * the selected tab waits for a TabSwitchDone that never comes.
 * @param {MozTabbrowserTab} tab
 */
async function select(tab) {
  if (gBrowser.selectedTab !== tab) await BrowserTestUtils.switchTab(gBrowser, tab);
}

const permission = (/** @type {MozTabbrowserTab} */ tab) =>
  Services.perms.testPermissionFromPrincipal(tab.linkedBrowser.contentPrincipal, "popup");
const allowed = (/** @type {MozTabbrowserTab} */ tab) =>
  permission(tab) === Services.perms.ALLOW_ACTION;
const forget = (/** @type {MozTabbrowserTab} */ tab) =>
  Services.perms.removeFromPrincipal(tab.linkedBrowser.contentPrincipal, "popup");

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.disable_open_during_load", true],
      ["privacy.popups.showBrowserMessage", true],
      // Pop-ups open in background tabs, so the blocking page stays selected. Selecting it again
      // would bring its bar back: Firefox keeps the blocked list after "allow", and a switch
      // between pages with different counts re-raises the bar (Tabbrowser.sys.mjs,
      // updateCurrentBrowser).
      ["browser.tabs.loadDivertedInBackground", true],
      // The test profile turns the delay off; the keys' wait is under test.
      ["security.notification_enable_delay", DELAY],
    ],
  });
  registerCleanupFunction(() => {
    for (const perm of Services.perms.all) {
      if (perm.type === "popup") Services.perms.removePermission(perm);
    }
    // Selecting the agent's tab moved the window into the agent workspace; the next test file
    // expects the user's.
    const main = WorkspaceStore.definitions.workspaces.find((w) => w.name === "main");
    if (main) found(WindowWorkspaces.get(window)).switchTo({ id: main.id });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
  });
});

add_task(async function nothing_blocked_says_so_and_opens_no_picker() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  // The cue is a segment of the status bar: without the bar itself there would be none to miss.
  Assert.ok(document.getElementById("vimma-statusbar"), "the status bar is there");
  Assert.strictEqual(cue(), null, "no cue without the bar");
  await openPicker();
  await waitUntil(
    () => shownNoticeText().includes("no pop-ups blocked on this page"),
    "the notice",
  );
  Assert.ok(!isOpen(), "no picker");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_cue_follows_the_selected_tab() {
  const blocking = await blockingTab();
  await waitUntil(() => cue() === CUE, "the status bar names the keys");
  const plain = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await waitUntil(() => cue() === null, "another tab: no cue");
  await BrowserTestUtils.switchTab(gBrowser, blocking);
  await waitUntil(() => cue() === CUE, "back: the cue again");

  // Firefox's own close button on the bar: the cue goes with it.
  const close = found(found(bar()).shadowRoot).querySelector("moz-button.close");
  found(/** @type {HTMLElement | null} */ (close)).click();
  await waitUntil(() => cue() === null, "the bar closed: no cue");
  BrowserTestUtils.removeTab(plain);
  BrowserTestUtils.removeTab(blocking);
});

add_task(async function the_picker_lists_the_bar_options_and_opens_one_popup() {
  const tab = await blockingTab();
  await openPicker();
  await waitUntil(isOpen, ":popups opens the picker");
  await pickerShows(5);
  Assert.deepEqual(ids(), ["allow", "popup:0", "popup:1", "hide", "settings"]);
  Assert.equal(title(rows()[0]), "Allow pop-ups for example.com");
  Assert.equal(title(rows()[1]), `Open ${BLOCKING}?a`);
  Assert.equal(title(rows()[2]), `Open ${BLOCKING}?b`);

  const opened = popupTab("a");
  EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  const a = await opened;
  Assert.ok(!isOpen(), "Enter closes the picker");
  Assert.ok(!allowed(tab), "opening one pop-up grants nothing");
  BrowserTestUtils.removeTab(a);

  await select(tab);
  await openPicker();
  await waitUntil(isOpen, "it opens again");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes it");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function allow_grants_the_site_and_opens_the_blocked_popups() {
  const tab = await blockingTab();
  await openPicker();
  await pickerShows(5);
  const a = popupTab("a");
  const b = popupTab("b");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => allowed(tab), "pop-ups are allowed for the site");
  BrowserTestUtils.removeTab(await a);
  BrowserTestUtils.removeTab(await b);
  await select(tab);
  await waitUntil(() => !bar() && cue() === null, "the bar and the cue are gone");
  forget(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function hide_turns_the_bar_off_and_settings_opens_preferences() {
  const tab = await blockingTab();
  await openPicker();
  await pickerShows(5);
  for (let i = 0; i < 3; i++) EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => !Services.prefs.getBoolPref("privacy.popups.showBrowserMessage"),
    "the bar is turned off",
  );
  await waitUntil(() => !bar() && cue() === null, "the bar and the cue are gone");

  await openPicker();
  await pickerShows(4);
  Assert.deepEqual(ids(), ["allow", "popup:0", "popup:1", "settings"]);
  const prefs = BrowserTestUtils.waitForNewTab(gBrowser, (url) =>
    url.startsWith("about:preferences"),
  );
  for (let i = 0; i < 3; i++) EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  BrowserTestUtils.removeTab(await prefs);
  Services.prefs.setBoolPref("privacy.popups.showBrowserMessage", true);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function y_answers_only_once_the_bar_is_armed_and_allows_the_site() {
  const tab = await blockingTab();
  await waitUntil(() => cue() === UNARMED, "no keys named before the bar is armed");
  Assert.ok(lineWaits(), "the bar's keys line waits too");
  Assert.equal(found(line()).getAttribute("aria-hidden"), "true", "the buttons stay the labels");
  Assert.equal(
    found(line()).parentNode,
    found(found(bar()).buttonContainer),
    "the line sits beside the bar's button",
  );
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.ok(bar() && !allowed(tab), "y before the bar is armed answers nothing");
  await waitUntil(() => cue() === CUE, "the keys are named once it is armed");
  await waitUntil(() => lineShows("y allow · n block · Esc close"), "and in the bar");
  EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("y");
  await wait(DELAY / 4);
  Assert.ok(bar() && !allowed(tab), "a key typed on through the bar starts the wait again");
  Assert.ok(lineWaits(), "the bar's line hides again while the keys wait");
  await waitUntil(() => cue() === CUE, "armed again");
  await waitUntil(() => lineShows("y allow · n block · Esc close"), "the line shows again");

  const a = popupTab("a");
  const b = popupTab("b");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => allowed(tab), "y allows pop-ups for the site");
  BrowserTestUtils.removeTab(await a);
  BrowserTestUtils.removeTab(await b);
  await select(tab);
  await waitUntil(() => !bar() && cue() === null, "Firefox opened them and closed the bar");
  forget(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_permission_prompt_over_the_bar_hides_its_keys_line() {
  const { ExtensionsUI } = ChromeUtils.importESModule("resource:///modules/ExtensionsUI.sys.mjs");
  const tab = await blockingTab();
  await waitUntil(() => lineShows("y allow · n block · Esc close"), "the bar names its keys");
  // The add-on install prompt takes y and n first (host/prompt-keys.mts), so the bar must not
  // offer them while it is open.
  const panel = PopupNotifications.panel;
  const shown = BrowserTestUtils.waitForEvent(panel, "popupshown");
  const strings = ExtensionsUI._buildStrings({
    addon: { name: "Vimma Test Add-on" },
    permissions: { permissions: ["tabs"], origins: [] },
  });
  const answer = ExtensionsUI.showPermissionsPrompt(tab.linkedBrowser, strings, null);
  await shown;
  await waitUntil(() => lineWaits(), "the bar's line hides while the prompt is open");
  Assert.equal(cue(), UNARMED, "as the status bar's cue names no key");
  // Firefox's buttons refuse a click until the prompt's own delay has passed.
  const prompt = /** @type {MozPopupNotification} */ (panel.firstElementChild);
  await waitUntil(() => !!prompt.querySelector(".vimma-prompt-keys[armed]"), "the prompt is armed");
  const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
  prompt.secondaryButton.click();
  await hidden;
  Assert.strictEqual(await answer, false, "the prompt is cancelled");
  await waitUntil(() => lineShows("y allow · n block · Esc close"), "and the bar's keys again");
  Assert.ok(bar() && !allowed(tab), "nothing decided for the bar");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function n_blocks_the_site_and_esc_only_closes_the_bar() {
  let tab = await blockingTab();
  await waitUntil(() => cue() === CUE, "armed");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !bar() && cue() === UNDO_CUE, "n closes the bar and names the undo");
  Assert.equal(permission(tab), Services.perms.DENY_ACTION, "and blocks pop-ups for the site");
  forget(tab);
  BrowserTestUtils.removeTab(tab);

  tab = await blockingTab();
  await waitUntil(() => cue() === CUE, "armed");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !bar() && cue() === null, "Esc closes the bar");
  Assert.equal(permission(tab), Services.perms.UNKNOWN_ACTION, "and changes no permission");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function keys_typed_in_a_field_or_the_command_line_are_theirs() {
  const tab = await blockingTab();
  const browser = tab.linkedBrowser;
  await SpecialPowers.spawn(browser, [], () => {
    const input = content.document.createElement("input");
    input.id = "vimma-popups-field";
    content.document.body.append(input);
    input.focus();
  });
  await waitUntil(() => cue() === FIELD_CUE, "from a field the keys line starts with the way out");
  await waitUntil(() => lineShows("Esc, then y allow · n block"), "the bar's line says so too");
  EventUtils.synthesizeKey("y");
  EventUtils.synthesizeKey("n");
  EventUtils.synthesizeKey("KEY_Escape");
  // Esc's blur comes after the keys typed before it (insert-focus behaviour 10). A read of the
  // field could come before them: the page's process may run a message ahead of input.
  await TestUtils.waitForCondition(
    () =>
      SpecialPowers.spawn(
        browser,
        [],
        () => content.document.activeElement?.id !== "vimma-popups-field",
      ),
    "Esc left the field",
  );
  const typed = await SpecialPowers.spawn(
    browser,
    [],
    () =>
      /** @type {HTMLInputElement} */ (content.document.getElementById("vimma-popups-field")).value,
  );
  Assert.equal(typed, "yn", "y and n were typed in the field");
  Assert.ok(bar(), "and Esc left the field, not the bar");
  Assert.equal(permission(tab), Services.perms.UNKNOWN_ACTION, "nothing decided");

  // The command line, once the bar is armed: its keys are its own.
  await waitUntil(() => cue() === CUE, "armed outside the field");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  await waitUntil(cmdlineOpen, "the command line opens");
  EventUtils.sendString("yn");
  await wait(DELAY + 100);
  Assert.equal(
    /** @type {HTMLInputElement} */ (document.getElementById("vimma-cmdline-input")).value,
    "yn",
    "typed there",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !cmdlineOpen(), "Esc closes the command line");
  Assert.ok(bar(), "and not the bar");
  Assert.equal(permission(tab), Services.perms.UNKNOWN_ACTION, "nothing decided");

  await waitUntil(() => cue() === CUE, "armed again");
  const a = popupTab("a");
  const b = popupTab("b");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => allowed(tab), "y in normal mode allows the site");
  BrowserTestUtils.removeTab(await a);
  BrowserTestUtils.removeTab(await b);
  forget(tab);
  await select(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function popups_undoes_n_without_the_bar() {
  const blocking = await blockingTab();
  await waitUntil(() => cue() === CUE, "armed");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !bar(), "n closes the bar");
  await waitUntil(() => cue() === UNDO_CUE, "the status bar says how to undo it");
  BrowserTestUtils.removeTab(blocking);

  // The same site, nothing blocked and no bar: :popups opens for the site's permission.
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await waitUntil(() => cue() === UNDO_CUE, "the site's block shows on its other pages");
  await openPicker();
  await pickerShows(3);
  Assert.deepEqual(ids(), ["allow", "reset", "settings"]);
  Assert.equal(title(rows()[0]), "Allow pop-ups for example.com");
  Assert.equal(title(rows()[1]), "Reset pop-ups for example.com to default");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => allowed(tab), "allowed again");
  await waitUntil(() => cue() === null, "no cue for an allowed site");

  await openPicker();
  await pickerShows(2);
  Assert.deepEqual(ids(), ["block", "settings"]);
  Assert.equal(title(rows()[0]), "Block pop-ups for example.com");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => permission(tab) === Services.perms.DENY_ACTION, "blocked again");
  await waitUntil(() => cue() === UNDO_CUE, "and the way to undo it");

  await openPicker();
  await pickerShows(3);
  EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => permission(tab) === Services.perms.UNKNOWN_ACTION,
    "reset removes the site's permission",
  );
  await waitUntil(() => cue() === null, "back to the default: no cue");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_row_never_lands_on_a_site_the_page_navigated_to() {
  const tab = await blockingTab();
  const listedFor = tab.linkedBrowser.contentPrincipal;
  await openPicker();
  await pickerShows(5);
  Assert.equal(ids()[0], "allow", "the allow row is selected");
  // Another site, which blocks pop-ups and raises its own bar, loads under the open picker.
  const other = BLOCKING.replace("https://example.com", "https://example.org");
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, other);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, other);
  await waitUntil(() => !!bar(), "the other site's bar");
  const otherPrincipal = tab.linkedBrowser.contentPrincipal;
  Assert.ok(isOpen(), "the picker is still open");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !isOpen(), "Enter closes the picker");
  await wait(DELAY);
  const action = (/** @type {unknown} */ p) =>
    Services.perms.testPermissionFromPrincipal(p, "popup");
  Assert.equal(action(otherPrincipal), Services.perms.UNKNOWN_ACTION, "the new site gets nothing");
  Assert.equal(action(listedFor), Services.perms.UNKNOWN_ACTION, "nor the listed one");
  Assert.ok(bar(), "and the new site's bar stays");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_locked_popup_pref_leaves_the_site_permission_alone() {
  Services.prefs.lockPref(LOCK_PREF);
  try {
    const tab = await blockingTab();
    await waitUntil(() => cue() === LOCKED_CUE, "only Esc is named");
    await waitUntil(() => lineShows("Esc close"), "in the bar as well");
    for (const key of ["y", "n"]) {
      EventUtils.synthesizeKey(key);
      await wait(DELAY + 100);
    }
    Assert.ok(bar(), "y and n do not answer the bar");
    Assert.equal(permission(tab), Services.perms.UNKNOWN_ACTION, "nor change the permission");

    // The host's own guard, below the keys: block writes nothing either.
    const { answerPopupBar } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/host/popup-ops.mjs",
    );
    answerPopupBar(window, "block");
    await waitUntil(() => !bar(), "block still closes the bar");
    Assert.equal(permission(tab), Services.perms.UNKNOWN_ACTION, "but records no block");
    BrowserTestUtils.removeTab(tab);

    const again = await blockingTab();
    await waitUntil(() => cue() === LOCKED_CUE, "armed");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !bar(), "Esc closes the bar");
    Assert.equal(permission(again), Services.perms.UNKNOWN_ACTION, "with no permission");
    BrowserTestUtils.removeTab(again);
  } finally {
    Services.prefs.unlockPref(LOCK_PREF);
  }
});

add_task(async function the_agent_workspace_refuses_and_grants_nothing() {
  const container = WorkspaceStore.agent?.userContextId ?? 0;
  Assert.greater(container, 0, "the agent workspace has its container");
  const tab = BrowserTestUtils.addTab(gBrowser, BLOCKING, { userContextId: container });
  gBrowser.selectedTab = tab;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  await waitUntil(() => !!bar(), "Firefox shows the bar");
  // A block on the agent's site: nothing here may turn it into an allow, or reset it.
  const DENY = Services.perms.DENY_ACTION;
  Services.perms.addFromPrincipal(tab.linkedBrowser.contentPrincipal, "popup", DENY);
  await waitUntil(() => cue() === UNARMED, "the cue names no key");
  await wait(DELAY + 100);
  for (const key of ["y", "KEY_Escape", "n", "KEY_Escape"]) {
    EventUtils.synthesizeKey(key);
    await wait(DELAY + 100);
  }
  Assert.ok(bar(), "no key answers the bar");
  Assert.equal(line(), null, "and the bar names none");
  Assert.equal(permission(tab), DENY, "y and n decide nothing");
  await openPicker();
  await waitUntil(
    () => shownNoticeText().includes("pop-ups stay blocked in the agent workspace"),
    "the refusal",
  );
  Assert.ok(!isOpen(), "no picker, so no row to allow or reset the site");
  Assert.equal(permission(tab), DENY, "the permission is as it was");
  found(bar()).dismiss();
  await waitUntil(() => !bar(), "the bar closed");
  // The bar leaves its box after its closing animation; the status bar redraws then.
  await waitUntil(() => cue() === null, "no way to allow is named in the agent workspace");
  await wait(DELAY);
  Assert.equal(cue(), null, "and none appears later");
  await openPicker();
  await wait(DELAY);
  Assert.ok(!isOpen(), "still no picker without the bar");
  Assert.equal(permission(tab), DENY, "nothing granted");
  BrowserTestUtils.removeTab(tab);
});
