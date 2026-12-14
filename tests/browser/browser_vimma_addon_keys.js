/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md behaviour 12, decisions 10 and 18. `[addons.keys]` in
// config.toml binds a key to an add-on's popup or one of its commands; ctrl+b ? lists the
// bindings in the Add-ons group. A press runs the add-on through the extension layer
// (runAddonTarget, decision 13).

"use strict";

/* global focusContent -- from head.js */
/* global installFixtureAddon, fixturePopupFocused -- from head_vimma_extensions.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_extensions.js", this);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const PAGE = "https://example.com/";
const NOTICE_ID = "vimma-notice";
const HELP_ID = "vimma-help";
const MAC = { mac: Services.appinfo.OS === "Darwin" };
const UBLOCK = "uBlock0@raymondhill.net";
const KEEPASS = "keepassxc-browser@keepassxc.org";

const hostState = () => /** @type {HostState} */ (VimmaHost._state(window));
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";
const noticeShown = () => !!document.getElementById(NOTICE_ID)?.matches(":popover-open");
const help = () => /** @type {HTMLDialogElement | null} */ (document.getElementById(HELP_ID));
const helpShown = () => !!help()?.open && BrowserTestUtils.isVisible(help());

/**
 * The keymap of a config.toml with this `[addons.keys]` table.
 * @param {Record<string, string | string[]>} keys
 */
function bindAddonKeys(keys) {
  VimmaHost.configure({ keymap: compileKeymap({ addons: { keys } }, MAC) });
}

/** A page in normal mode, with no notice left from the task before. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  hostState().notice.hide();
  return tab;
}

registerCleanupFunction(() => {
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
  help()?.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

add_task(async function ctrl_b_question_mark_lists_the_bindings_in_the_add_ons_group() {
  bindAddonKeys({
    [UBLOCK]: ["prefix+shift+u"],
    [`${KEEPASS}/show_password_generator`]: ["prefix+shift+g"],
  });
  const tab = await openPage();
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  await TestUtils.waitForCondition(helpShown, "ctrl+b ? opens the help overlay");
  const dialog = /** @type {HTMLDialogElement} */ (help());
  const rows = [
    .../** @type {NodeListOf<HTMLElement>} */ (dialog.querySelectorAll(".vimma-help-row")),
  ].filter((row) => row.dataset.action?.startsWith("addon:"));
  Assert.deepEqual(
    rows.map((row) => [
      row.querySelector(".vimma-help-keys")?.textContent,
      row.dataset.action,
      row.querySelector(".vimma-help-description")?.textContent,
      row.dataset.runnable,
    ]),
    [
      ["ctrl+b shift+u", `addon:${UBLOCK}`, `Open the popup of ${UBLOCK}`, "true"],
      [
        "ctrl+b shift+g",
        `addon:${KEEPASS}/show_password_generator`,
        `Run show_password_generator of ${KEEPASS}`,
        "true",
      ],
    ],
    "one row per entry, with its keys and what it runs",
  );
  Assert.equal(
    rows[0]?.closest("section")?.querySelector("h2")?.textContent,
    "Add-ons",
    "in the Add-ons group",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !helpShown(), "Esc closes it");
  BrowserTestUtils.removeTab(tab);
});

const CMD = { id: "keys-commands@vimma.test", name: "Keys one" };
const POPUP = { id: "keys-popup@vimma.test", name: "Keys two" };

add_task(async function an_addons_keys_binding_runs_the_command() {
  const addon = await installFixtureAddon({ ...CMD, commands: ["go"] });
  bindAddonKeys({ [`${CMD.id}/go`]: ["prefix+shift+g"] });
  const tab = await openPage();
  const ran = addon.command("go");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("G", { shiftKey: true });
  const run = await ran;
  Assert.equal(run.n, 1, "commands.onCommand fired once with the entry's command");
  Assert.equal(run.tabUrl, PAGE, "on the selected tab, as its own shortcut would");
  Assert.ok(!noticeShown(), "and no notice");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function an_addons_keys_binding_opens_the_popup() {
  const addon = await installFixtureAddon({ ...POPUP, popup: true });
  bindAddonKeys({ [POPUP.id]: "ctrl+alt+9" });
  const tab = await openPage();
  const ready = addon.ext.awaitMessage("popup-ready");
  EventUtils.synthesizeKey("9", { ctrlKey: true, altKey: true });
  await ready;
  await TestUtils.waitForCondition(() => fixturePopupFocused(), "focus is inside the popup");
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape");
  await hidden;
  await TestUtils.waitForCondition(
    () => document.activeElement === tab.linkedBrowser,
    "Esc returns focus to the page",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_binding_for_an_add_on_not_installed_says_so() {
  bindAddonKeys({ "missing@vimma.test/go": "ctrl+alt+9" });
  const tab = await openPage();
  EventUtils.synthesizeKey("9", { ctrlKey: true, altKey: true });
  await TestUtils.waitForCondition(
    () => noticeText() === "missing@vimma.test is not installed",
    "the key loads and says, when pressed, that the add-on is not installed",
  );
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_command_the_add_on_no_longer_declares_runs_nothing_and_says_so() {
  bindAddonKeys({ [`${CMD.id}/gone`]: "ctrl+alt+9" });
  const tab = await openPage();
  EventUtils.synthesizeKey("9", { ctrlKey: true, altKey: true });
  await TestUtils.waitForCondition(
    () => noticeText() === `${CMD.name} has no command gone`,
    "behaviour 12: a command the add-on does not declare is refused by name",
  );
  BrowserTestUtils.removeTab(tab);
});

// An [addons.keys] key is a Vimma key, which the page never sees, so it would not end the hold
// of an earlier Esc (insert-focus behaviour 6, K4): a menu the command then draws and focuses in
// the page would stay in normal mode, and the user's next letters would run Vimma's actions.
/**
 * An add-on whose command `show` focuses the search field of a menu it draws in the page, in a
 * frame of its own (keys-menu@vimma.test, bound to ctrl+alt+9), and the fixture page with that
 * menu, focused in normal mode.
 */
async function withKeysMenu(
  /** @type {(tab: MozTabbrowserTab, ext: ExtensionWrapper) => Promise<void>} */ fn,
) {
  const MENU = "keys-menu@vimma.test";
  const ext = ExtensionTestUtils.loadExtension({
    useAddonManager: "permanent",
    manifest: {
      name: "Keys menu",
      version: "1.0",
      browser_specific_settings: { gecko: { id: MENU } },
      commands: { show: {} },
      background: { scripts: ["background.js"] },
      content_scripts: [
        { matches: ["https://example.com/*file_vimma_extension_frame.html*"], js: ["content.js"] },
      ],
      web_accessible_resources: ["menu.html"],
    },
    files: {
      // The menu's frame keeps a port open, as a manager's menu does to hear from its extension.
      "background.js": `const ports = [];
        browser.runtime.onConnect.addListener((port) => {
          ports.push(port);
          port.postMessage("connected");
        });
        browser.commands.onCommand.addListener((name) => {
          for (const port of ports) port.postMessage(name);
          browser.test.sendMessage("command:" + name);
        });
        browser.test.sendMessage("background-ready");`,
      "content.js": `
        const host = document.createElement("div");
        const root = host.attachShadow({ mode: "closed" });
        const frame = document.createElement("iframe");
        frame.src = browser.runtime.getURL("menu.html");
        root.append(frame);
        document.body.prepend(host);`,
      "menu.html": `<!doctype html><meta charset=utf-8><input id="search"><script src="menu.js"></script>`,
      "menu.js": `
        browser.runtime.connect().onMessage.addListener((m) => {
          if (m === "connected") browser.test.sendMessage("menu-ready");
          if (m === "show") document.getElementById("search").focus();
        });
        document.getElementById("search").addEventListener("input", (e) =>
          browser.test.sendMessage("typed", e.target.value));`,
    },
  });
  let unloaded = false;
  registerCleanupFunction(() => (unloaded ? undefined : ext.unload()));
  await ext.startup();
  await ext.awaitMessage("background-ready");
  bindAddonKeys({ [`${MENU}/show`]: "ctrl+alt+9" });
  const menuReady = ext.awaitMessage("menu-ready");
  const page = `https://example.com${getRootDirectory(gTestPath).replace(
    "chrome://mochitests/content",
    "",
  )}file_vimma_extension_frame.html`;
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, page);
  await menuReady;
  await focusContent(tab.linkedBrowser);
  await fn(tab, ext);
  BrowserTestUtils.removeTab(tab);
  await ext.unload();
  unloaded = true;
}

/**
 * After the user's ctrl+alt+9, the menu's field has focus in insert mode, and a letter reaches it.
 * @param {MozTabbrowserTab} tab @param {ExtensionWrapper} ext @param {Promise<unknown>} ran
 */
async function menuTakesTheKeys(tab, ext, ran) {
  await ran;
  await TestUtils.waitForCondition(
    () => Services.focus.focusedContentBrowsingContext?.currentURI?.spec.endsWith("/menu.html"),
    "the command put focus in the add-on's menu",
  );
  await TestUtils.waitForCondition(
    () => VimmaHost._browserMode(tab.linkedBrowser) === "insert",
    "the menu the user's key opened is insert mode",
  );
  await TestUtils.waitForCondition(
    () =>
      document.getElementById("vimma-statusbar")?.querySelector('[data-segment="mode"]')
        ?.textContent === "INSERT",
    "and the status bar says so",
  );
  const typed = ext.awaitMessage("typed");
  EventUtils.synthesizeKey("x");
  Assert.equal(await typed, "x", "a letter reaches the menu and closes no tab");
}

add_task(async function a_menu_the_command_focuses_after_esc_is_insert_mode() {
  await withKeysMenu(async (tab, ext) => {
    EventUtils.synthesizeKey("KEY_Escape");
    // Esc's blur, and its hold, come once the page has answered the key.
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {});
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    Assert.equal(VimmaHost._browserMode(tab.linkedBrowser), "normal", "Esc: normal mode, held");
    const ran = ext.awaitMessage("command:show");
    EventUtils.synthesizeKey("9", { ctrlKey: true, altKey: true });
    await menuTakesTheKeys(tab, ext, ran);
  });
});

// The add-on's key pressed before the page has answered Esc (a busy page, a slow runner): Esc's
// late answer must not hold the tab in normal mode against the menu the later key opened, as a
// late answer leaves the insert of `i` pressed after Esc alone (insert-focus behaviour 11).
add_task(async function a_menu_the_command_focuses_before_the_page_answered_esc_is_insert_mode() {
  await withKeysMenu(async (tab, ext) => {
    const busy = SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const end = Date.now() + 500;
      while (Date.now() < end) {
        // Busy on purpose: the page answers Esc only after the add-on's key ran.
      }
    });
    EventUtils.synthesizeKey("KEY_Escape");
    const ran = ext.awaitMessage("command:show");
    EventUtils.synthesizeKey("9", { ctrlKey: true, altKey: true });
    await busy;
    await menuTakesTheKeys(tab, ext, ran);
  });
});
