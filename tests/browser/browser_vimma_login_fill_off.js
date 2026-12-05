/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, Delivery part 1. The login key's and the command
// picker's actions and commands exist from the first pull request, behind
// vimma.feature.keyboard_logins (CONTRIBUTING.md, "Unfinished features"): while it is off,
// nothing of them shows, and a key a user bound to one says it is not a command. With the pref
// on, each answers: the login key with its own text, `:addoncommands` with the command picker
// (browser_vimma_addon_commands.js).

"use strict";

/* global focusContent -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);

const PREF = "vimma.feature.keyboard_logins";
const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";
const HELP_ID = "vimma-help";
const CMDLINE_ID = "vimma-cmdline";
const INPUT_ID = "vimma-cmdline-input";
const MAC = { mac: Services.appinfo.OS === "Darwin" };
/**
 * What login.fill says here (browser_vimma_login_fill.js): the test profile turns saving off
 * (testing/profiles/unittest-required/user.js).
 */
const SAVED_LOGINS_OFF = "saved logins are off ([passwords] save)";
const COMMANDS_ID = "vimma-command-picker";

const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
const cmdline = () => /** @type {HTMLElement} */ (document.getElementById(CMDLINE_ID));
const input = () => /** @type {HTMLInputElement} */ (document.getElementById(INPUT_ID));
const cmdlineOpen = () => !!cmdline() && !cmdline().hidden;
const errorText = () => cmdline().querySelector(".vimma-cmdline-error")?.textContent ?? "";
const options = () =>
  [.../** @type {NodeListOf<HTMLElement>} */ (cmdline().querySelectorAll("[role=option]"))].map(
    (o) => o.dataset.value,
  );
const help = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(HELP_ID));
const helpShown = () => !!help()?.open && BrowserTestUtils.isVisible(help());

/** @param {boolean} on */
async function feature(on) {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, on]] });
}

/** A page in normal mode, with no notice left from the task before. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  hostState().notice.hide();
  return tab;
}

/** `:` then `line`, typed. @param {string} line */
function typeCommand(line) {
  EventUtils.synthesizeKey(":", { shiftKey: true });
  Assert.ok(cmdlineOpen(), "the command line is open");
  EventUtils.sendString(line);
}

/** @param {string} line */
function runCommand(line) {
  typeCommand(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

/** Action names of the help overlay's rows a user can see, from ctrl+b ?. */
async function helpRows() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  await TestUtils.waitForCondition(helpShown, "ctrl+b ? opens the help overlay");
  const dialog = /** @type {HTMLDialogElement} */ (help());
  const names = [
    .../** @type {NodeListOf<HTMLElement>} */ (dialog.querySelectorAll("[data-action]")),
  ]
    .filter((row) => BrowserTestUtils.isVisible(row))
    .map((row) => row.dataset.action);
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !helpShown(), "Esc closes it");
  return names;
}

/**
 * Binds `prefix+o` to login_fill and `prefix+shift+o` to addon_commands, as a user's [keys]
 * would, and `gL` in normal mode to the command line `:login`, as a `[modal.normal]` binding
 * would.
 */
function bindKeys() {
  VimmaHost.configure({
    keymap: compileKeymap(
      {
        keys: { login_fill: ["prefix+o"], addon_commands: ["prefix+shift+o"] },
        modal: { normal: { gL: ":login" } },
      },
      MAC,
    ),
  });
}

registerCleanupFunction(() => {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  help()?.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

add_task(async function the_pref_is_off_by_default() {
  Assert.equal(Services.prefs.getBoolPref(PREF), false, "vimma.feature.keyboard_logins is off");
});

add_task(async function with_the_pref_off_login_and_addoncommands_are_not_commands() {
  await feature(false);
  const tab = await openPage();
  for (const word of ["login", "login_fill", "addoncommands", "addon_commands"]) {
    runCommand(word);
    Assert.ok(cmdlineOpen(), `:${word} keeps the line open with its error`);
    Assert.equal(errorText(), `not a command: "${word}"`, `:${word} is not a command`);
    EventUtils.synthesizeKey("KEY_Escape");
  }
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_tab_does_not_complete_them() {
  await feature(false);
  const tab = await openPage();
  typeCommand("logi");
  Assert.ok(!options().includes("login"), "the list does not offer login");
  Assert.ok(!options().includes("login_fill"), "nor login_fill");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(input().value, "logi", "Tab completes logi to nothing");
  EventUtils.synthesizeKey("KEY_Escape");
  typeCommand("addonc");
  Assert.ok(!options().includes("addoncommands"), "the list does not offer addoncommands");
  Assert.ok(!options().includes("addon_commands"), "nor addon_commands");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.ok(
    !["addoncommands", "addon_commands"].includes(input().value),
    `Tab completes addonc to neither (${input().value})`,
  );
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_ctrl_b_question_mark_lists_neither_action() {
  await feature(false);
  const tab = await openPage();
  bindKeys();
  const rows = await helpRows();
  Assert.ok(rows.includes("addon_popup"), "sanity: the Add-ons group is listed");
  Assert.ok(!rows.includes("login_fill"), "login_fill is not listed, even when bound");
  Assert.ok(!rows.includes("addon_commands"), "nor addon_commands");
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_about_vimma_lists_neither_action() {
  await feature(false);
  const listed = async () => (await AboutVimma.collect(window)).bindings.map((b) => b.name);
  let names = await listed();
  Assert.ok(names.includes("addon_popup"), "sanity: about:vimma lists the bindings");
  Assert.ok(!names.includes("login_fill"), "login_fill is not listed");
  Assert.ok(!names.includes("addon_commands"), "nor addon_commands");
  await SpecialPowers.popPrefEnv();
  await feature(true);
  names = await listed();
  Assert.ok(names.includes("login_fill"), "with the pref on login_fill is listed");
  Assert.ok(names.includes("addon_commands"), "and addon_commands");
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_a_bound_key_says_not_a_command() {
  await feature(false);
  const tab = await openPage();
  bindKeys();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("o");
  await TestUtils.waitForCondition(
    () => noticeText() === 'not a command: "login"',
    "a key bound to login_fill says :login is not a command",
  );
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("O", { shiftKey: true });
  await TestUtils.waitForCondition(
    () => noticeText() === 'not a command: "addoncommands"',
    "a key bound to addon_commands says :addoncommands is not a command",
  );
  hostState().notice.hide();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("L", { shiftKey: true });
  await TestUtils.waitForCondition(
    () => noticeText() === 'not a command: "login"',
    "a :login binding says :login is not a command",
  );
  Assert.equal(VimmaHost.status(window).mode, "normal", "the mode is as it was");
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_off_an_addons_keys_binding_is_not_available() {
  await feature(false);
  const tab = await openPage();
  // No [addons.keys] table compiles yet; the binding's action is what it will dispatch.
  VimmaHost._run(hostState(), {
    kind: "action",
    action: { id: "addons.run", addon: { id: "uBlock0@raymondhill.net", command: null } },
  });
  await TestUtils.waitForCondition(
    () => noticeText() === "[addons.keys] is not available in this build",
    "addons.run says the table is not available",
  );
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function with_the_pref_on_the_commands_keys_and_rows_answer() {
  await feature(true);
  const tab = await openPage();
  runCommand("login");
  await TestUtils.waitForCondition(
    () => noticeText() === SAVED_LOGINS_OFF,
    ":login runs login.fill",
  );
  runCommand("addoncommands");
  const commands = () =>
    /** @type {HTMLDialogElement | null} */ (document.getElementById(COMMANDS_ID));
  await TestUtils.waitForCondition(() => commands()?.open, ":addoncommands runs addons.commands");
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !commands()?.open, "Esc closes the command picker");
  typeCommand("logi");
  Assert.ok(options().includes("login"), "the list offers login");
  EventUtils.synthesizeKey("KEY_Escape");

  bindKeys();
  hostState().notice.hide();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("o");
  await TestUtils.waitForCondition(
    () => noticeText() === SAVED_LOGINS_OFF,
    "the bound key runs it",
  );
  const rows = await helpRows();
  Assert.ok(rows.includes("login_fill"), "ctrl+b ? lists login_fill");
  Assert.ok(rows.includes("addon_commands"), "and addon_commands");

  VimmaHost._run(hostState(), {
    kind: "action",
    action: { id: "addons.run", addon: { id: "uBlock0@raymondhill.net", command: null } },
  });
  // The extension layer runs it (browser_vimma_addon_run.js); this add-on is not installed here.
  await TestUtils.waitForCondition(
    () => noticeText() === "uBlock0@raymondhill.net is not installed",
    "addons.run runs its target",
  );
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});
