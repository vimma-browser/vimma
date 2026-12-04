/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, decisions 5, 6 and 13, behaviour 13. The extension layer
// runs an add-on's command or its toolbar button through one function, runAddonTarget, with
// the checks Firefox's own key set makes: the add-on is looked up again through the add-on
// picker's filter, must be enabled, and must be allowed in a private window to run there. The
// command gets what its own shortcut gives it: commands.onCommand with activeTab on the selected
// tab. No key reaches the function until [addons.keys], the command picker and the login key are
// built, so these tests call it as those will, and run addons.run through the host for the pref.

"use strict";

/* global focusContent -- from head.js */
/* global installFixtureAddon, fixturePopupFocused, focusWindowContent -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { runAddonTarget, enabledAddonIds, addonCommandRecords, openAddonByName } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/host/addon-ops.mjs");

const PREF = "vimma.feature.keyboard_logins";
const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";

const CMD = { id: "commands@vimma.test", name: "Commands one" };
const POPUP = { id: "popup@vimma.test", name: "Popup two" };
const CLICK = { id: "click@vimma.test", name: "Click three" };
const PRIVATE = { id: "private@vimma.test", name: "Private four" };
// Disabled in setup and left so: a fixture's messages do not survive its restart.
const OFF = { id: "off@vimma.test", name: "Off five" };

/** @type {FixtureAddon} */
let cmd;
/** @type {FixtureAddon} */
let popup;
/** @type {FixtureAddon} */
let click;
/** @type {FixtureAddon} */
let allowed;
/** @type {MozTabbrowserTab} */
let tab;

/**
 * Resolves with the first truthy value of `cond`.
 * @template T
 * @param {() => T} cond
 * @param {string} msg
 */
function until(cond, msg, tries = 100) {
  return TestUtils.waitForCondition(cond, msg, 50, tries);
}

/** @param {Window} [win] */
const noticeText = (win = window) => win.document.getElementById(NOTICE_ID)?.textContent ?? "";
const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));

add_task(async function setup() {
  cmd = await installFixtureAddon({
    ...CMD,
    commands: [{ name: "go", description: "Go", shortcut: "Alt+Shift+U" }, "nokey", "field"],
    fieldCommand: "field",
    popup: true,
  });
  popup = await installFixtureAddon({ ...POPUP, popup: true });
  click = await installFixtureAddon({ ...CLICK, commands: ["go"] });
  allowed = await installFixtureAddon({
    ...PRIVATE,
    commands: ["go"],
    popup: true,
    privateAllowed: true,
  });
  await installFixtureAddon({ ...OFF, commands: ["go"] });
  await /** @type {TestAddon} */ (await AddonManager.getAddonByID(OFF.id)).disable();
  tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
});

registerCleanupFunction(async () => {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

/** The test page, selected and focused in normal mode. */
async function focusPage() {
  gBrowser.selectedTab = tab;
  await until(() => !tab.linkedBrowser.webProgress?.isLoadingDocument, "the page has loaded");
  await focusContent(tab.linkedBrowser);
  hostState().notice.hide();
}

/** Closes an open add-on popup with Esc and waits for focus to return. */
async function closePopup(win = window) {
  const hidden = BrowserTestUtils.waitForEvent(win.document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await hidden;
}

add_task(async function a_command_without_a_shortcut_fires_on_command() {
  await focusPage();
  const ran = cmd.command("nokey");
  Assert.equal(await runAddonTarget(window, { id: CMD.id, command: "nokey" }), null, "no notice");
  Assert.equal((await ran).n, 1, "commands.onCommand fired once with the command's name");
});

add_task(async function the_command_gets_active_tab() {
  // A tab of its own: activeTab, once given, stays with a tab until it navigates.
  const fresh = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(fresh.linkedBrowser);
  Assert.ok(
    (await cmd.probe()).startsWith("refused: "),
    "sanity: without a command the add-on cannot run a script in the page",
  );
  const ran = cmd.command("go");
  await runAddonTarget(window, { id: CMD.id, command: "go" });
  const run = await ran;
  Assert.equal(run.tabUrl, PAGE, "the event names the selected tab");
  Assert.equal(run.page, PAGE, "activeTab let it run a script in the selected tab");
  const other = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/");
  Assert.ok(
    (await cmd.probe()).startsWith("refused: "),
    "and nothing on another tab: only the one selected at the time of the command",
  );
  BrowserTestUtils.removeTab(other);
  BrowserTestUtils.removeTab(fresh);
});

add_task(async function the_button_opens_the_popup_with_focus() {
  await focusPage();
  const ready = popup.ext.awaitMessage("popup-ready");
  Assert.equal(await runAddonTarget(window, { id: POPUP.id, command: null }), null, "no notice");
  await ready;
  await until(() => fixturePopupFocused(), "focus is inside the popup");
  await closePopup();
  await until(() => document.activeElement === tab.linkedBrowser, "focus returns to the page");
});

add_task(async function a_button_without_a_popup_is_clicked() {
  await focusPage();
  const clicked = click.ext.awaitMessage("clicked");
  Assert.equal(await runAddonTarget(window, { id: CLICK.id, command: null }), null, "no notice");
  await clicked;
  Assert.ok(true, "the button's onClicked ran");
});

add_task(async function execute_action_is_the_button() {
  await focusPage();
  for (const name of ["_execute_action", "_execute_browser_action"]) {
    const clicked = click.ext.awaitMessage("clicked");
    Assert.equal(await runAddonTarget(window, { id: CLICK.id, command: name }), null, name);
    await clicked;
    Assert.ok(true, `${name} clicks the button`);
  }
  for (const name of ["_execute_page_action", "_execute_sidebar_action"]) {
    Assert.equal(
      await runAddonTarget(window, { id: CLICK.id, command: name }),
      `${name}: page actions and sidebars are not run from Vimma`,
      `${name} is refused`,
    );
  }
});

add_task(async function a_disabled_add_on_is_refused() {
  await focusPage();
  Assert.equal(
    await runAddonTarget(window, { id: OFF.id, command: "go" }),
    `${OFF.name} is disabled (x in ctrl+b e enables it)`,
    "the command is refused",
  );
  Assert.equal(
    await runAddonTarget(window, { id: OFF.id, command: null }),
    `${OFF.name} is disabled (x in ctrl+b e enables it)`,
    "and the button",
  );
});

add_task(async function a_private_window_refuses_an_add_on_not_allowed_there() {
  await focusPage();
  const before = cmd.command("nokey");
  await runAddonTarget(window, { id: CMD.id, command: "nokey" });
  const { n } = await before;
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const privTab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
    await focusWindowContent(privTab.linkedBrowser);
    let shown = 0;
    const onShown = () => shown++;
    win.document.addEventListener("popupshowing", onShown, true);
    const refused = `${CMD.name} is not allowed in private windows (P in ctrl+b e)`;
    Assert.equal(
      await runAddonTarget(win, { id: CMD.id, command: "nokey" }),
      refused,
      "the command is refused",
    );
    Assert.equal(await runAddonTarget(win, { id: CMD.id, command: null }), refused, "the button");
    Assert.equal(
      await runAddonTarget(win, { id: CMD.id, command: "absent" }, { missing: "popup" }),
      refused,
      "and the popup fallback",
    );

    // An add-on allowed in private windows runs there. Its command's round trip through the
    // extension's process is also long enough for a popup the refusals had opened to show.
    const ran = allowed.command("go");
    Assert.equal(await runAddonTarget(win, { id: PRIVATE.id, command: "go" }), null, "allowed");
    Assert.equal((await ran).n, 1, "its command ran");
    win.document.removeEventListener("popupshowing", onShown, true);
    Assert.equal(shown, 0, "no popup opened in the private window");
    Assert.ok(!fixturePopupFocused(win), "and none has focus");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
  // The add-on saw no command from the private window. Firefox would refuse activeTab on a private
  // tab too, so this alone does not show Vimma's check; the refusal texts above do.
  // Another command: a queued report of a refused "nokey" cannot answer for it.
  await focusPage();
  const next = cmd.command("go");
  await runAddonTarget(window, { id: CMD.id, command: "go" });
  Assert.equal((await next).n, n + 1, "nothing ran in the private window");
});

add_task(async function a_run_whose_tab_changed_during_the_lookup_runs_nothing() {
  await focusPage();
  const before = cmd.command("nokey");
  await runAddonTarget(window, { id: CMD.id, command: "nokey" });
  const { n } = await before;
  const other = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/");
  gBrowser.selectedTab = tab;
  // The key's tab is the test page; another is selected while the add-on is looked up.
  const said = runAddonTarget(window, { id: CMD.id, command: "nokey" });
  gBrowser.selectedTab = other;
  Assert.equal(await said, "the tab changed: press the key again", "the command is refused");
  gBrowser.selectedTab = tab;
  const button = runAddonTarget(window, { id: POPUP.id, command: null });
  gBrowser.selectedTab = other;
  Assert.equal(await button, "the tab changed: press the key again", "and the button");
  gBrowser.selectedTab = tab;
  // `:addon`, which looks the names up before the run: the tab is the one of the key.
  const byName = openAddonByName(window, POPUP.name);
  gBrowser.selectedTab = other;
  Assert.equal(await byName, "the tab changed: press the key again", "and :addon");
  BrowserTestUtils.removeTab(other);
  // Another command: a queued report of a refused "nokey" cannot answer for it.
  await focusPage();
  const next = cmd.command("go");
  await runAddonTarget(window, { id: CMD.id, command: "go" });
  Assert.equal((await next).n, n + 1, "the refused run reached the add-on not at all");
});

// K4 (docs/security/13-page-modes.md): after Esc a focus the page makes on its own does not put
// the tab back in insert. A run is the user's own action, as their key the page gets would be,
// so the field the extension focuses in answer is a place to type.
add_task(async function a_run_ends_the_hold_of_esc() {
  await focusPage();
  // A field of the page's own, which `gi` focuses and Esc then blurs.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.body.prepend(content.document.createElement("input"));
  });
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
  await until(() => VimmaHost.status(window).mode === "insert", "sanity: gi is insert");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => VimmaHost.status(window).mode === "normal", "sanity: normal after Esc");
  // Esc's blur has reached the page before the run, as for a user who presses the key later.
  await TestUtils.waitForCondition(
    () =>
      SpecialPowers.spawn(
        tab.linkedBrowser,
        [],
        () => content.document.activeElement === content.document.body,
      ),
    "Esc's blur reached the page",
  );
  const ran = cmd.command("field");
  Assert.equal(await runAddonTarget(window, { id: CMD.id, command: "field" }), null, "it ran");
  await ran;
  await until(
    () => VimmaHost.status(window).mode === "insert",
    "the field the extension focused takes the keys",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => VimmaHost.status(window).mode === "normal", "Esc leaves it");
});

add_task(async function a_system_add_on_is_not_installed() {
  await focusPage();
  const system = (await AddonManager.getAddonsByTypes(["extension"])).filter(
    (/** @type {{ isSystem: boolean, hidden: boolean, isBuiltin: boolean }} */ a) =>
      a.isSystem || a.hidden || a.isBuiltin,
  );
  Assert.greater(system.length, 0, "sanity: the build has system add-ons");
  for (const a of system) {
    Assert.equal(
      await runAddonTarget(window, { id: a.id, command: null }),
      `${a.id} is not installed`,
      `${a.id} is not run`,
    );
  }
  Assert.equal(
    await runAddonTarget(window, { id: "absent@vimma.test", command: null }, { label: "Absent" }),
    "Absent is not installed",
    "the label names an add-on that is not installed",
  );
});

add_task(async function a_command_the_add_on_does_not_declare_is_refused() {
  await focusPage();
  Assert.equal(
    await runAddonTarget(window, { id: CMD.id, command: "absent" }),
    `${CMD.name} has no command absent`,
    "refused, naming the command",
  );
  Assert.equal(
    await runAddonTarget(window, { id: POPUP.id, command: "go" }),
    `${POPUP.name} has no command go`,
    "an add-on that declares no commands has none",
  );
});

add_task(async function with_missing_popup_it_opens_the_popup() {
  await focusPage();
  const ready = cmd.ext.awaitMessage("popup-ready");
  Assert.equal(
    await runAddonTarget(window, { id: CMD.id, command: "absent" }, { missing: "popup" }),
    `${CMD.name} has no command absent: opened its popup`,
    "says so",
  );
  await ready;
  await until(() => fixturePopupFocused(), "focus is inside the popup");
  await closePopup();
});

add_task(async function enabled_add_on_ids_are_the_listed_enabled_ones() {
  const ids = await enabledAddonIds();
  for (const { id } of [CMD, POPUP, CLICK, PRIVATE]) Assert.ok(ids.includes(id), `${id} listed`);
  const system = (await AddonManager.getAddonsByTypes(["extension"])).filter(
    (/** @type {{ isSystem: boolean, hidden: boolean, isBuiltin: boolean }} */ a) =>
      a.isSystem || a.hidden || a.isBuiltin,
  );
  for (const a of system) Assert.ok(!ids.includes(a.id), `system add-on ${a.id} is not`);
  Assert.ok(!ids.includes(OFF.id), "a disabled one is not");
});

add_task(async function command_records_list_every_declared_command() {
  const page = await installFixtureAddon({
    id: "page@vimma.test",
    name: "Page five",
    commands: ["_execute_page_action", "_execute_browser_action", "sidebar"],
    manifest: { page_action: {} },
  });
  const records = await addonCommandRecords();
  const of = (/** @type {string} */ id) =>
    records.filter((r) => r.addonId === id).map((r) => [r.name, r.description, r.shortcut]);
  Assert.deepEqual(
    of(CMD.id),
    [
      ["go", "Go", "Alt+Shift+U"],
      ["nokey", "", ""],
      ["field", "", ""],
    ],
    "an add-on's commands, in its order, with description and shortcut or empty",
  );
  Assert.ok(
    records.filter((r) => r.addonId === CMD.id).every((r) => r.addon === CMD.name),
    "each names its add-on",
  );
  Assert.deepEqual(
    of(page.id),
    [
      ["_execute_browser_action", "", ""],
      ["sidebar", "", ""],
    ],
    "a page action is left out",
  );
  Assert.deepEqual(of(POPUP.id), [], "an add-on without commands has none");
  Assert.deepEqual(
    (await addonCommandRecords(CLICK.id)).map((r) => [r.addonId, r.name]),
    [[CLICK.id, "go"]],
    "one add-on's only, with its id",
  );
  Assert.deepEqual(await addonCommandRecords(OFF.id), [], "a disabled add-on's are not");
  await page.ext.unload();
});

add_task(async function with_the_pref_off_an_addons_keys_binding_runs_nothing() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, false]] });
  await focusPage();
  VimmaHost._run(hostState(), {
    kind: "action",
    action: { id: "addons.run", addon: { id: CLICK.id, command: "go" } },
  });
  await until(
    () => noticeText() === "[addons.keys] is not available in this build",
    "addons.run says the table is not available",
  );
  await SpecialPowers.popPrefEnv();

  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  const ran = click.command("go");
  VimmaHost._run(hostState(), {
    kind: "action",
    action: { id: "addons.run", addon: { id: CLICK.id, command: "go" } },
  });
  Assert.equal((await ran).n, 1, "with the pref on it runs the command, and the first time");
  await SpecialPowers.popPrefEnv();
});
