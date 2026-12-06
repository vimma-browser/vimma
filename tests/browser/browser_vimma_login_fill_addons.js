/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md behaviours 2 and 4 to 8, decisions 1, 2, 7, 15 and 20
// (Delivery part 4). With a password manager add-on the login key runs that add-on's fill command,
// or opens its popup when it has none, through the extension layer (runAddonTarget) with its
// checks. `[passwords] manager = "auto"` takes the one enabled add-on of the table of managers,
// and Firefox's saved logins when there is none. The fixture add-ons stand in for the managers
// under the table's add-on ids (core page/logins.mjs). The key is bound here as a user's [keys]
// would bind it: it has no default key until the feature is on (Delivery part 9).

"use strict";

/* global focusContent -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global installFixtureAddon, fixturePopupFocused, focusWindowContent -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { Passwords, LAST_SAVE_PREF, LAST_FILL_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/Passwords.sys.mjs",
);

const SAVE = "signon.rememberSignons";
const MAC = { mac: Services.appinfo.OS === "Darwin" };
const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";
const SEVERAL = "several password managers: set [passwords] manager in config.toml";
const NO_FIELD = "no login field on this page";

// The table's ids (core page/logins.mjs, LOGIN_MANAGERS), under the managers' own names.
const BITWARDEN = { id: "{446900e4-71c2-419f-a6a7-df9c091e268b}", name: "Bitwarden" };
const ONEPASSWORD = { id: "{d634138d-c276-4fc8-924b-40a0ea21d284}", name: "1Password" };
const KEEPASSXC = { id: "keepassxc-browser@keepassxc.org", name: "KeePassXC-Browser" };
// Add-ons the table does not know, named by their ids in config.toml.
const OTHER = { id: "other-manager@vimma.test", name: "Other manager" };
const BUTTON = { id: "button-manager@vimma.test", name: "Button manager" };

const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));
/** @param {BrowserWindow} [win] */
const mode = (win = window) => VimmaHost.status(win).mode;
/** The notice shown, or "" (a hidden notice keeps its last text). @param {Window} [win] */
const noticeText = (win = window) => {
  const el = win.document.getElementById(NOTICE_ID);
  return el?.matches(":popover-open") ? (el.textContent ?? "") : "";
};

/**
 * Resolves with the first truthy value of `cond`.
 * @template T
 * @param {() => T} cond
 * @param {string} msg
 */
function until(cond, msg, tries = 100) {
  return TestUtils.waitForCondition(cond, msg, 50, tries);
}

/** @type {{ save: boolean, fillOnLoad: boolean }} */
let signonDefaults;

/**
 * `[passwords] manager` and `fill_command` as a read of config.toml applies them, with the
 * signon prefs' defaults as they were.
 * @param {string} manager
 * @param {string} [fillCommand]
 */
function setManager(manager, fillCommand = "") {
  Passwords.configure({ ...signonDefaults, manager, fillCommand });
}

/**
 * The login key, ctrl+b s, its default.
 * @param {Window & typeof globalThis} [win]
 */
function pressTheKey(win = window) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey("s", {}, win);
}

/**
 * Removes a fixture add-on, enabled or disabled, so that the next test sees only its own.
 * @param {FixtureAddon} addon
 */
async function removeAddon(addon) {
  await addon.ext.unload().catch(() => {});
  await (await AddonManager.getAddonByID(addon.id))?.uninstall();
}

/**
 * installFixtureAddon, after removing an add-on a failed task left with the same id.
 * @param {Parameters<typeof installFixtureAddon>[0]} options
 */
async function install(options) {
  await (await AddonManager.getAddonByID(options.id))?.uninstall();
  return installFixtureAddon(options);
}

/**
 * A new tab of PAGE, selected, focused, in normal mode, with no notice.
 * @param {BrowserWindow} [win]
 */
async function openPage(win = window) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
  if (win === window) await focusContent(tab.linkedBrowser);
  else await focusWindowContent(tab.linkedBrowser);
  await until(() => mode(win) === "normal", "the page is in normal mode");
  /** @type {HostState} */ (VimmaHost._state(win)).notice.hide();
  return tab;
}

/**
 * The login key, then the next run of `addon`'s `command`, or the notice that says why none came.
 * @param {FixtureAddon} addon
 * @param {string} command
 * @returns {Promise<FixtureCommandRun>}
 */
async function pressForRun(addon, command) {
  /** @type {FixtureCommandRun | null} */
  let run = null;
  addon.command(command).then((r) => (run = r));
  pressTheKey();
  await until(() => run || noticeText(), `${command} runs, or the key says why not`);
  Assert.ok(run, `${command} ran (notice: "${noticeText()}")`);
  return /** @type {FixtureCommandRun} */ (/** @type {unknown} */ (run));
}

/**
 * The login key, then focus in `addon`'s popup, or a notice other than `notice` that says why not.
 * @param {FixtureAddon} addon
 * @param {string} [notice]  the notice the key gives with the popup
 */
async function pressForPopup(addon, notice = "") {
  let ready = false;
  addon.ext.awaitMessage("popup-ready").then(() => (ready = true));
  pressTheKey();
  await until(
    () => (ready && fixturePopupFocused()) || (!ready && noticeText() && noticeText() !== notice),
    "focus goes into the popup, or the key says why not",
  );
  Assert.ok(fixturePopupFocused(), `focus is inside the popup (notice: "${noticeText()}")`);
}

/** Closes an open add-on popup with Esc and waits for focus to return. */
async function closePopup(win = window) {
  if (!fixturePopupFocused(win)) return;
  const hidden = BrowserTestUtils.waitForEvent(win.document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await hidden;
}

/**
 * Counts the popups that open in `win` until the returned function is called.
 * @param {Window} [win]
 * @returns {() => number}
 */
function countPopups(win = window) {
  let shown = 0;
  const onShown = () => shown++;
  win.document.addEventListener("popupshowing", onShown, true);
  return () => {
    win.document.removeEventListener("popupshowing", onShown, true);
    return shown;
  };
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({
    set: [[SAVE, true]],
  });
  const defaults = Services.prefs.getDefaultBranch("");
  signonDefaults = {
    save: defaults.getBoolPref(SAVE, true),
    fillOnLoad: defaults.getBoolPref("signon.autofillForms", true),
  };
  const lastSave = Services.prefs.prefHasUserValue(LAST_SAVE_PREF);
  const lastFill = Services.prefs.prefHasUserValue(LAST_FILL_PREF);
  // Vimma's default keys: the login key is ctrl+b s (keyboard-logins decision 14).
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  registerCleanupFunction(() => {
    setManager("auto");
    if (!lastSave) Services.prefs.clearUserPref(LAST_SAVE_PREF);
    if (!lastFill) Services.prefs.clearUserPref(LAST_FILL_PREF);
    VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
  });
});

add_task(async function auto_runs_the_one_known_managers_fill_command() {
  setManager("auto");
  const bitwarden = await install({
    ...BITWARDEN,
    commands: ["autofill_login"],
    fieldCommand: "autofill_login",
    popup: true,
  });
  // An add-on the table does not know is no manager for "auto".
  const other = await install({ ...OTHER, popup: true });
  const tab = await openPage();
  const run = await pressForRun(bitwarden, "autofill_login");
  Assert.equal(run.n, 1, "the key ran Bitwarden's fill command once");
  await until(() => mode() === "insert", "the field the manager focused takes the keys");
  Assert.equal(noticeText(), "", "no notice");
  Assert.ok(!fixturePopupFocused(), "no popup opened");
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
  await removeAddon(other);
});

add_task(async function the_command_gets_active_tab() {
  setManager("auto");
  const bitwarden = await install({ ...BITWARDEN, commands: ["autofill_login"] });
  const tab = await openPage();
  Assert.ok(
    (await bitwarden.probe()).startsWith("refused: "),
    "sanity: without a command the add-on cannot run a script in the page",
  );
  const run = await pressForRun(bitwarden, "autofill_login");
  Assert.equal(run.tabUrl, PAGE, "the event names the selected tab");
  Assert.equal(run.page, PAGE, "activeTab let it run a script in the selected tab");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function a_manager_without_a_fill_command_opens_its_popup_with_focus() {
  setManager("auto");
  const onepassword = await install({ ...ONEPASSWORD, popup: true });
  const tab = await openPage();
  await pressForPopup(onepassword);
  Assert.equal(noticeText(), "", "no notice");
  await closePopup();
  await until(() => document.activeElement === tab.linkedBrowser, "focus returns to the page");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(onepassword);
});

add_task(async function two_known_managers_fill_nothing_and_say_so() {
  setManager("auto");
  const bitwarden = await install({ ...BITWARDEN, commands: ["autofill_login"] });
  const onepassword = await install({ ...ONEPASSWORD, popup: true });
  const tab = await openPage();
  const popups = countPopups();
  pressTheKey();
  await until(() => noticeText() === SEVERAL, "the key says to choose one in config.toml");
  // A command the key had sent would reach the add-on before this one.
  setManager("bitwarden");
  hostState().notice.hide();
  Assert.equal(
    (await pressForRun(bitwarden, "autofill_login")).n,
    1,
    "the first key ran no command",
  );
  Assert.equal(popups(), 0, "and opened no popup");
  Assert.equal(mode(), "normal", "the mode is as it was");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
  await removeAddon(onepassword);
});

add_task(async function a_missing_command_opens_the_popup_and_says_so() {
  // The table's command, gone from the installed version (decision 7).
  setManager("auto");
  const keepass = await install({ ...KEEPASSXC, commands: ["other"], popup: true });
  const tab = await openPage();
  const gone = "KeePassXC-Browser has no command fill_username_password: opened its popup";
  await pressForPopup(keepass, gone);
  Assert.equal(noticeText(), gone, "the key says the command is gone");
  await closePopup();
  BrowserTestUtils.removeTab(tab);
  await removeAddon(keepass);
});

add_task(async function a_disabled_manager_is_refused() {
  const bitwarden = await install({ ...BITWARDEN, commands: ["autofill_login"] });
  await /** @type {TestAddon} */ (await AddonManager.getAddonByID(BITWARDEN.id)).disable();
  const tab = await openPage();
  setManager("bitwarden");
  const popups = countPopups();
  pressTheKey();
  await until(
    () => noticeText() === "Bitwarden is disabled (x in ctrl+b e enables it)",
    "a manager named in config.toml and disabled is refused",
  );
  Assert.equal(popups(), 0, "no popup opened");
  Assert.equal(mode(), "normal", "the mode is as it was");
  // "auto" takes only an enabled manager: Firefox's saved logins, which find no field here.
  hostState().notice.hide();
  setManager("auto");
  pressTheKey();
  await until(() => noticeText() === NO_FIELD, "auto passes over the disabled manager");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function a_named_manager_that_is_not_installed_says_so() {
  const tab = await openPage();
  setManager("proton-pass");
  pressTheKey();
  await until(
    () => noticeText() === "Proton Pass is not installed",
    "the table's label, and no fall back to Firefox's saved logins",
  );
  Assert.equal(mode(), "normal", "the mode is as it was");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_private_window_refuses_a_manager_not_allowed_there() {
  setManager("auto");
  const bitwarden = await install({
    ...BITWARDEN,
    commands: ["autofill_login"],
    popup: true,
  });
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await openPage(win);
    const popups = countPopups(win);
    pressTheKey(/** @type {Window & typeof globalThis} */ (/** @type {unknown} */ (win)));
    await until(
      () => noticeText(win) === "Bitwarden is not allowed in private windows (P in ctrl+b e)",
      "the key is refused in the private window",
    );
    Assert.equal(popups(), 0, "no popup opened in the private window");
    Assert.equal(mode(win), "normal", "the mode is as it was");
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
  // A command the key had sent from the private window would reach the add-on before this one.
  const tab = await openPage();
  hostState().notice.hide();
  Assert.equal(
    (await pressForRun(bitwarden, "autofill_login")).n,
    1,
    "nothing ran in the private window",
  );
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function fill_command_names_the_command_for_an_add_on_by_id() {
  const other = await install({ ...OTHER, commands: ["fill"], popup: true });
  const tab = await openPage();
  setManager(OTHER.id, "fill");
  const run = await pressForRun(other, "fill");
  Assert.equal(run.n, 1, "the add-on's command named by fill_command ran");
  // Without fill_command, an add-on given by id opens its popup.
  hostState().notice.hide();
  setManager(OTHER.id);
  await pressForPopup(other);
  await closePopup();
  BrowserTestUtils.removeTab(tab);
  await removeAddon(other);
});

add_task(async function fill_command_naming_the_button_or_a_page_action() {
  // fill_command reaches the layer as written: Firefox's button names are the popup, and page
  // actions and sidebars are refused (gap G1).
  const other = await install({ ...BUTTON, popup: true });
  const tab = await openPage();
  setManager(BUTTON.id, "_execute_action");
  await pressForPopup(other);
  await closePopup();
  hostState().notice.hide();
  setManager(BUTTON.id, "_execute_page_action");
  const popups = countPopups();
  pressTheKey();
  await until(
    () => noticeText() === "_execute_page_action: page actions and sidebars are not run from Vimma",
    "a page action is refused",
  );
  Assert.equal(popups(), 0, "no popup opened");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(other);
});

add_task(async function a_tab_switch_while_auto_reads_the_add_ons_runs_nothing() {
  // "auto" awaits the add-on list; the manager gets activeTab only on the tab of the key
  // (security A5), and the saved-login path focuses nothing in a tab the user left.
  setManager("auto");
  const bitwarden = await install({ ...BITWARDEN, commands: ["autofill_login"] });
  const tab = await openPage();
  const other = await openPage();
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
  hostState().notice.hide();
  const popups = countPopups();
  pressTheKey();
  gBrowser.selectedTab = other;
  await until(
    () => noticeText() === "the tab changed: press the key again",
    "the manager's run is refused",
  );
  Assert.equal(popups(), 0, "no popup opened");
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
  hostState().notice.hide();
  Assert.equal(
    (await pressForRun(bitwarden, "autofill_login")).n,
    1,
    "the refused key ran no command",
  );
  await removeAddon(bitwarden);

  // No manager: Firefox's saved logins, on a page with a login form.
  const form = `${getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com")}file_vimma_login_form.html`;
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, form);
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, form);
  await focusContent(tab.linkedBrowser);
  await until(() => mode() === "normal", "normal mode");
  hostState().notice.hide();
  pressTheKey();
  gBrowser.selectedTab = other;
  await until(
    () => noticeText() === "the tab changed: press the key again",
    "the saved-login path says so too",
  );
  const focused = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    content.document.hasFocus() ? (content.document.activeElement?.localName ?? "") : "",
  );
  Assert.notEqual(focused, "input", "no field of the left tab took focus");
  Assert.notEqual(
    /** @type {{ state?: string } | null} */ (document.getElementById("PopupAutoComplete"))?.state,
    "open",
    "no list opened",
  );
  BrowserTestUtils.removeTab(other);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_key_and_esc_sent_together_end_in_normal() {
  // insert-focus behaviour 11: keys sent together keep their order. The manager focuses its
  // field once it ran, after the Esc pressed right after the key: the Esc, the last key, wins.
  setManager("auto");
  const bitwarden = await install({
    ...BITWARDEN,
    commands: ["autofill_login"],
    fieldCommand: "autofill_login",
  });
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  /** @type {FixtureCommandRun | null} */
  let run = null;
  bitwarden.command("autofill_login").then((r) => (run = r));
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("l");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => run, "the manager ran its fill command");
  await SpecialPowers.spawn(browser, [], () => {});
  await SpecialPowers.spawn(browser, [], () => {});
  Assert.equal(mode(), "normal", "Esc, the last key, leaves the tab in normal mode");
  if (mode() === "insert") EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});

add_task(async function after_esc_the_key_runs_the_manager_and_its_field_takes_the_keys() {
  // Esc holds the tab in normal mode against the page's own focus (security K4); the key is the
  // user's own action, so a field the manager focuses in answer takes the keys.
  setManager("auto");
  const bitwarden = await install({
    ...BITWARDEN,
    commands: ["autofill_login"],
    fieldCommand: "autofill_login",
  });
  const tab = await openPage();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.body.prepend(content.document.createElement("input"));
  });
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
  await until(() => mode() === "insert", "sanity: gi is insert");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => mode() === "normal", "sanity: normal after Esc");
  await TestUtils.waitForCondition(
    () =>
      SpecialPowers.spawn(
        tab.linkedBrowser,
        [],
        () => content.document.activeElement === content.document.body,
      ),
    "Esc's blur reached the page",
  );
  await pressForRun(bitwarden, "autofill_login");
  await until(() => mode() === "insert", "the field the manager focused takes the keys");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => mode() === "normal", "Esc leaves it");
  BrowserTestUtils.removeTab(tab);
  await removeAddon(bitwarden);
});
