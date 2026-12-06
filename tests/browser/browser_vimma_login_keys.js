/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, Delivery part 9 and decision 14. The login key is on for
// everyone, with no pref: `gl` in normal mode and `ctrl+b s` in every mode run it, `:login` and
// `:addoncommands` are commands, ctrl+b ? and about:vimma list both actions, and an
// `[addons.keys]` binding runs its target. What each does is in browser_vimma_login_fill.js,
// browser_vimma_login_fill_addons.js and browser_vimma_addon_commands.js.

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

/** The pref that kept the feature hidden while it was unfinished (CONTRIBUTING.md). */
const OLD_PREF = "vimma.feature.keyboard_logins";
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
const options = () =>
  [.../** @type {NodeListOf<HTMLElement>} */ (cmdline().querySelectorAll("[role=option]"))].map(
    (o) => o.dataset.value,
  );
const help = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(HELP_ID));
const helpShown = () => !!help()?.open && BrowserTestUtils.isVisible(help());

/** A page in normal mode with Vimma's default keys, and no notice left from the task before. */
async function openPage() {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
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

/** Waits for the login key's answer on this page, then clears it. @param {string} what */
async function answered(what) {
  await TestUtils.waitForCondition(() => noticeText() === SAVED_LOGINS_OFF, what);
  hostState().notice.hide();
}

/** The help overlay's rows a user can see, from ctrl+b ?, by action name. */
async function helpRows() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  await TestUtils.waitForCondition(helpShown, "ctrl+b ? opens the help overlay");
  const dialog = /** @type {HTMLDialogElement} */ (help());
  const rows = new Map(
    [.../** @type {NodeListOf<HTMLElement>} */ (dialog.querySelectorAll("[data-action]"))]
      .filter((row) => BrowserTestUtils.isVisible(row))
      .map((row) => [row.dataset.action, row.textContent ?? ""]),
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !helpShown(), "Esc closes it");
  return rows;
}

registerCleanupFunction(() => {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  help()?.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

add_task(async function there_is_no_feature_pref() {
  Assert.equal(
    Services.prefs.getPrefType(OLD_PREF),
    Services.prefs.PREF_INVALID,
    "vimma.feature.keyboard_logins is gone",
  );
});

add_task(async function gl_in_normal_mode_runs_the_login_key() {
  const tab = await openPage();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("l");
  await answered("gl runs login.fill");
  Assert.equal(VimmaHost.status(window).mode, "normal", "the mode is as it was");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function ctrl_b_s_runs_the_login_key_in_normal_and_insert_mode() {
  const tab = await openPage();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("s");
  await answered("ctrl+b s runs login.fill in normal mode");
  EventUtils.synthesizeKey("i");
  await TestUtils.waitForCondition(
    () => VimmaHost.status(window).mode === "insert",
    "i enters insert mode",
  );
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("s");
  await answered("ctrl+b s runs login.fill in insert mode");
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function login_and_addoncommands_are_commands_and_complete() {
  const tab = await openPage();
  runCommand("login");
  await answered(":login runs login.fill");
  runCommand("addoncommands");
  const commands = () =>
    /** @type {HTMLDialogElement | null} */ (document.getElementById(COMMANDS_ID));
  await TestUtils.waitForCondition(() => commands()?.open, ":addoncommands runs addons.commands");
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !commands()?.open, "Esc closes the command picker");
  typeCommand("logi");
  Assert.ok(options().includes("login"), "the list offers login");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(input().value, "login", "Tab completes logi to login");
  EventUtils.synthesizeKey("KEY_Escape");
  typeCommand("addonc");
  Assert.ok(options().includes("addoncommands"), "the list offers addoncommands");
  EventUtils.synthesizeKey("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function ctrl_b_question_mark_and_about_vimma_list_both_actions() {
  const tab = await openPage();
  const rows = await helpRows();
  Assert.ok(rows.has("login_fill"), "ctrl+b ? lists login_fill");
  Assert.ok(rows.has("addon_commands"), "and addon_commands");
  const names = (await AboutVimma.collect(window)).bindings.map((b) => b.name);
  Assert.ok(names.includes("login_fill"), "about:vimma lists login_fill");
  Assert.ok(names.includes("addon_commands"), "and addon_commands");
  const fill = (await AboutVimma.collect(window)).bindings.find((b) => b.name === "login_fill");
  Assert.deepEqual(
    [...(fill?.bindings ?? [])].sort(),
    ["ctrl+b s", "gl"],
    "with its two default keys, as about:vimma writes them",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function an_addons_keys_binding_runs_its_target() {
  const tab = await openPage();
  VimmaHost._run(hostState(), {
    kind: "action",
    action: { id: "addons.run", addon: { id: "uBlock0@raymondhill.net", command: null } },
  });
  // The extension layer runs it (browser_vimma_addon_run.js); this add-on is not installed here.
  await TestUtils.waitForCondition(
    () => noticeText() === "uBlock0@raymondhill.net is not installed",
    "addons.run runs its target",
  );
  BrowserTestUtils.removeTab(tab);
});
