/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, behaviour 11 and decision 11; docs/security/05-add-ons.md,
// A4. `:addoncommands` (addons.commands) lists every command of the enabled, listed add-ons: the
// description (or the name), the add-on and the shortcut, with `key taken by Vimma: <action>` on a
// shortcut a Vimma binding has. Enter runs the row's command through the extension layer
// (runAddonTarget), with activeTab on the selected tab; `c` on a row of the add-on picker
// (ctrl+b e) lists that add-on's commands only. A private window lists every command and refuses
// to run one of an add-on not allowed there (behaviour 13). Behind vimma.feature.keyboard_logins.

"use strict";

/* global focusContent -- from head.js */
/* global installFixtureAddon, fixturePopupFocused, focusWindowContent -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { addonCommandRecords } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/addon-ops.mjs",
);

const PREF = "vimma.feature.keyboard_logins";
const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";
const COMMANDS_ID = "vimma-command-picker";
const ADDONS_ID = "vimma-addon-picker";

const ALPHA = { id: "alpha@vimma.test", name: "Alpha one" };
const BETA = { id: "beta@vimma.test", name: "Beta two" };
const PLAIN = { id: "plain@vimma.test", name: "Plain three" };
// Disabled in setup and left so: a fixture's messages do not survive its restart.
const OFF = { id: "off@vimma.test", name: "Off four" };
// Firefox takes any manifest name; one the layer could not run (ADDON_COMMAND_MAX) is no row.
const LONG = "x".repeat(129);

/** @type {FixtureAddon} */
let alpha;
/** @type {FixtureAddon} */
let beta;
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

/** @param {string} id @param {Window} [win] */
const dialog = (id, win = window) =>
  /** @type {HTMLDialogElement | null} */ (win.document.getElementById(id));
/** @param {string} id @param {Window} [win] */
const isOpen = (id, win = window) => !!dialog(id, win)?.open;
/** @param {Window} [win] */
const commandsOpen = (win = window) => isOpen(COMMANDS_ID, win);
/** @param {Window} [win] */
const rows = (win = window) =>
  /** @type {HTMLElement[]} */ ([
    ...(dialog(COMMANDS_ID, win)?.querySelectorAll("[role=option]") ?? []),
  ]);
/** @param {HTMLElement} row @param {string} name */
const cell = (row, name) => row.querySelector(`.vimma-picker-${name}`)?.textContent ?? "";
/**
 * The rows of the test's own add-ons, as [id, title, right-hand cell].
 * @param {Window} [win]
 */
const fixtureRows = (win = window) =>
  rows(win)
    .filter((r) => /^(alpha|beta|plain|off)@vimma\.test/.test(r.dataset.id ?? ""))
    .map((r) => [r.dataset.id, cell(r, "title"), cell(r, "host")]);
/** @param {string} id @param {Window} [win] */
const selectedId = (id, win = window) =>
  /** @type {HTMLElement | null} */ (
    dialog(id, win)?.querySelector("[role=option][aria-selected=true]")
  )?.dataset.id;
/** @param {Window} [win] */
const noticeText = (win = window) => win.document.getElementById(NOTICE_ID)?.textContent ?? "";
/** @param {BrowserWindow} [win] */
const hostState = (win = window) => /** @type {HostState} */ (VimmaHost._state(win));

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, true]] });
  alpha = await installFixtureAddon({
    ...ALPHA,
    commands: [
      // Its button, as a command without a description (Firefox lists it with the others).
      "_execute_browser_action",
      { name: "go", description: "Go somewhere", shortcut: "Alt+Shift+U" },
      "nokey",
      // Vimma's focus_urlbar: Ctrl is accel in a manifest, ctrl+l here and cmd+l on macOS.
      { name: "taken", description: "Taken key", shortcut: "Ctrl+L" },
    ],
    popup: true,
  });
  beta = await installFixtureAddon({ ...BETA, commands: ["run", LONG] });
  await installFixtureAddon({ ...PLAIN, popup: true });
  await installFixtureAddon({ ...OFF, commands: ["go"] });
  await /** @type {TestAddon} */ (await AddonManager.getAddonByID(OFF.id)).disable();
  tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
});

registerCleanupFunction(async () => {
  for (const id of [COMMANDS_ID, ADDONS_ID]) dialog(id)?.close();
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

/**
 * The test page, selected and focused in normal mode, with no picker or notice left over.
 * @param {MozTabbrowserTab} [inTab]
 * @param {BrowserWindow} [win]  the tab's window
 */
async function focusPage(inTab = tab, win = window) {
  for (const id of [COMMANDS_ID, ADDONS_ID]) {
    if (isOpen(id, win)) EventUtils.synthesizeKey("KEY_Escape", {}, win);
  }
  win.gBrowser.selectedTab = inTab;
  await until(() => !inTab.linkedBrowser.webProgress?.isLoadingDocument, "the page has loaded");
  if (win === window) await focusContent(inTab.linkedBrowser);
  else await focusWindowContent(inTab.linkedBrowser);
  hostState(win).notice.hide();
}

/** `:addoncommands`, typed, waiting for the picker. @param {Window} [win] */
async function openCommands(win = window) {
  EventUtils.synthesizeKey(":", { shiftKey: true }, win);
  EventUtils.sendString("addoncommands", win);
  EventUtils.synthesizeKey("KEY_Enter", {}, win);
  await until(() => commandsOpen(win), ":addoncommands opens the command picker");
}

/**
 * `/query`, then Esc back to moving, until the row `id` is selected.
 * @param {string} pickerId
 * @param {string} query
 * @param {string} id
 * @param {Window} [win]
 */
async function select(pickerId, query, id, win = window) {
  EventUtils.synthesizeKey("/", {}, win);
  EventUtils.sendString(query, win);
  EventUtils.synthesizeKey("KEY_Escape", {}, win);
  await until(() => selectedId(pickerId, win) === id, `"${query}" selects ${id}`);
  Assert.ok(isOpen(pickerId, win), "Esc in the filter keeps the picker open");
}

/** ctrl+b e, waiting for the add-on picker's rows. */
async function openAddons() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("e");
  await until(() => isOpen(ADDONS_ID), "ctrl+b e opens the add-on picker");
}

const addonHint = () => dialog(ADDONS_ID)?.querySelector(".vimma-picker-hint")?.textContent ?? "";

add_task(async function the_picker_lists_every_command_of_enabled_add_ons() {
  await focusPage();
  await openCommands();
  Assert.deepEqual(
    fixtureRows(),
    [
      [`${ALPHA.id}/_execute_browser_action`, "Activate toolbar button", ALPHA.name],
      [`${ALPHA.id}/go`, "Go somewhere", `${ALPHA.name} · Alt+Shift+U`],
      [`${ALPHA.id}/nokey`, "nokey", ALPHA.name],
      [
        `${ALPHA.id}/taken`,
        "Taken key",
        `${ALPHA.name} · Ctrl+L · key taken by Vimma: focus_urlbar`,
      ],
      [`${BETA.id}/run`, "run", BETA.name],
    ],
    "by add-on, in each add-on's order: description or name, add-on and shortcut; no row of a " +
      "disabled add-on, of one without commands or of a name the layer cannot run",
  );
  const system = (await AddonManager.getAddonsByTypes(["extension"])).filter(
    (/** @type {{ isSystem: boolean, hidden: boolean, isBuiltin: boolean }} */ a) =>
      a.isSystem || a.hidden || a.isBuiltin,
  );
  Assert.greater(system.length, 0, "sanity: the build has system add-ons");
  for (const a of system) {
    Assert.ok(
      !rows().some((r) => (r.dataset.id ?? "").split("/")[0] === a.id),
      `no command of system add-on ${a.id}`,
    );
  }
  Assert.equal(VimmaHost.status(window).mode, "help", "modal while open");
  const first = selectedId(COMMANDS_ID);
  EventUtils.synthesizeKey("j");
  Assert.notEqual(selectedId(COMMANDS_ID), first, "j moves");
  Assert.ok(commandsOpen(), "and keeps it open");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !commandsOpen(), "Esc closes");
  Assert.equal(document.activeElement, tab.linkedBrowser, "focus is back on the page");
});

add_task(async function enter_runs_a_command_without_a_shortcut() {
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "nokey", `${ALPHA.id}/nokey`);
  const ran = alpha.command("nokey");
  const history = hostState().notice.history;
  EventUtils.synthesizeKey("KEY_Enter");
  const run = await ran;
  Assert.ok(!commandsOpen(), "Enter closes the picker");
  Assert.equal(run.tabUrl, PAGE, "the command names the selected tab");
  Assert.equal(run.page, PAGE, "with activeTab on it, as the add-on's own shortcut gives");
  await TestUtils.waitForTick();
  Assert.strictEqual(hostState().notice.history, history, "no notice");
});

add_task(async function enter_on_the_button_row_opens_the_popup() {
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "toolbar", `${ALPHA.id}/_execute_browser_action`);
  const ready = alpha.ext.awaitMessage("popup-ready");
  EventUtils.synthesizeKey("KEY_Enter");
  await ready;
  await until(() => fixturePopupFocused(), "focus is inside the popup");
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape");
  await hidden;
  await until(() => document.activeElement === tab.linkedBrowser, "focus returns to the page");
});

// Decision 11: Vimma keeps its own binding of the chord, and the picker still runs the command.
add_task(async function a_shortcut_on_a_vimma_chord_is_marked_and_runs() {
  await focusPage();
  EventUtils.synthesizeKey("l", { accelKey: true });
  await until(() => gURLBar.focused, "the chord is still Vimma's focus_urlbar");
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "taken", `${ALPHA.id}/taken`);
  const row = /** @type {HTMLElement} */ (rows().find((r) => r.dataset.id === `${ALPHA.id}/taken`));
  Assert.equal(
    cell(row, "host"),
    `${ALPHA.name} · Ctrl+L · key taken by Vimma: focus_urlbar`,
    "the row names the action that has the chord",
  );
  const ran = alpha.command("taken");
  EventUtils.synthesizeKey("KEY_Enter");
  const { n } = await ran;
  // Another command: the chord pressed above must not have reached the add-on.
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "nokey", `${ALPHA.id}/nokey`);
  const next = alpha.command("nokey");
  EventUtils.synthesizeKey("KEY_Enter");
  Assert.equal((await next).n, n + 1, "the add-on ran only what the picker ran");
});

add_task(async function c_in_the_add_on_picker_lists_that_add_ons_commands() {
  await focusPage();
  await openAddons();
  Assert.ok(addonHint().includes("c commands"), "the hint names c");
  await select(ADDONS_ID, "beta", BETA.id);
  EventUtils.synthesizeKey("c");
  await until(() => commandsOpen(), "c opens the command picker");
  Assert.ok(!isOpen(ADDONS_ID), "in place of the add-on picker");
  Assert.deepEqual(
    rows().map((r) => r.dataset.id),
    [`${BETA.id}/run`],
    "that add-on's commands only",
  );
  const ran = beta.command("run");
  EventUtils.synthesizeKey("KEY_Enter");
  Assert.equal((await ran).tabUrl, PAGE, "Enter runs it");

  // c, then Esc before the rows are read: the user has gone on, and nothing opens.
  await focusPage();
  await openAddons();
  await select(ADDONS_ID, "beta", BETA.id);
  EventUtils.synthesizeKey("c");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(!isOpen(ADDONS_ID), "Esc closed the add-on picker");
  // The lookups the command picker makes before it opens, so that it had their time.
  await addonCommandRecords(BETA.id);
  await addonCommandRecords(BETA.id);
  await TestUtils.waitForTick();
  Assert.ok(!commandsOpen(), "no command picker opens after Esc");

  // An add-on without commands, and a disabled one: the add-on picker stays and says why.
  await focusPage();
  await openAddons();
  await select(ADDONS_ID, "plain", PLAIN.id);
  EventUtils.synthesizeKey("c");
  await until(() => noticeText() === `${PLAIN.name} has no commands`, "says it has none");
  Assert.ok(isOpen(ADDONS_ID) && !commandsOpen(), "the add-on picker stays open");
  await focusPage();
  await openAddons();
  await select(ADDONS_ID, "off", OFF.id);
  EventUtils.synthesizeKey("c");
  await until(
    () => noticeText() === `${OFF.name} is disabled (x in ctrl+b e enables it)`,
    "says it is disabled",
  );
  Assert.ok(isOpen(ADDONS_ID) && !commandsOpen(), "the add-on picker stays open");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !isOpen(ADDONS_ID), "Esc closes it");
});

// Behaviour 13: a private window lists every command, and Enter on one of an add-on not allowed
// there says the layer's refusal and runs nothing.
add_task(async function a_private_window_lists_every_command_and_refuses_one_not_allowed() {
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "nokey", `${ALPHA.id}/nokey`);
  const before = alpha.command("nokey");
  EventUtils.synthesizeKey("KEY_Enter");
  const { n } = await before;
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    const privTab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PAGE);
    await focusPage(privTab, win);
    await openCommands(win);
    Assert.deepEqual(
      fixtureRows(win).map(([id]) => id),
      [
        `${ALPHA.id}/_execute_browser_action`,
        `${ALPHA.id}/go`,
        `${ALPHA.id}/nokey`,
        `${ALPHA.id}/taken`,
        `${BETA.id}/run`,
      ],
      "every command is listed",
    );
    await select(COMMANDS_ID, "nokey", `${ALPHA.id}/nokey`, win);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
    await until(
      () => noticeText(win) === `${ALPHA.name} is not allowed in private windows (P in ctrl+b e)`,
      "Enter says the refusal",
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
  }
  await focusPage();
  await openCommands();
  await select(COMMANDS_ID, "Go some", `${ALPHA.id}/go`);
  const next = alpha.command("go");
  EventUtils.synthesizeKey("KEY_Enter");
  Assert.equal((await next).n, n + 1, "nothing ran from the private window");
});

add_task(async function with_the_pref_off_c_does_nothing_and_the_hint_names_no_c() {
  await SpecialPowers.pushPrefEnv({ set: [[PREF, false]] });
  try {
    await focusPage();
    await openAddons();
    Assert.ok(addonHint().startsWith("Enter popup"), "sanity: the hint");
    Assert.ok(!addonHint().includes("c commands"), "the hint names no c");
    await select(ADDONS_ID, "beta", BETA.id);
    // Each notice makes a new history (ui/notice.mjs), so the same one means none was shown.
    const history = hostState().notice.history;
    EventUtils.synthesizeKey("c");
    // The lookups the command picker would make before it opens, so that it had their time.
    await addonCommandRecords(BETA.id);
    await addonCommandRecords(BETA.id);
    await TestUtils.waitForTick();
    Assert.ok(isOpen(ADDONS_ID), "the add-on picker stays open");
    Assert.ok(!commandsOpen(), "no command picker");
    Assert.strictEqual(hostState().notice.history, history, "and no notice");
    EventUtils.synthesizeKey("KEY_Escape");
    await until(() => !isOpen(ADDONS_ID), "Esc closes it");
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});
