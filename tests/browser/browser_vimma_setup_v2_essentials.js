/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Setup v2's first chapter, Essentials (docs/specs/setup-v2.md): the content blocker and the
// search engine steps, and the password manager and saved passwords steps
// (docs/specs/password-storage.md, behaviour 5).

"use strict";

/* global SetupHost, ConfigHost, SearchService, found -- from head_vimma_setup_chapters.js */
/* global configFile, press, step, openFlow, closeFlow -- from head_vimma_setup_chapters.js */
/* global atStep, current, writes, notice, toEngines -- from head_vimma_setup_chapters.js */
/* global toSavedPasswords -- from head_vimma_setup_chapters.js */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_setup_chapters.js",
  this,
);

const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
const { ExtensionTestCommon } = ChromeUtils.importESModule(
  "resource://testing-common/ExtensionTestCommon.sys.mjs",
);

// AMO answered by a local .sjs; the page appends `search/?…`, which the .sjs ignores.
const AMO_LOCAL =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_setup_amo.sjs?";
const UBLOCK = "uBlock0@raymondhill.net";
const BITWARDEN = "{446900e4-71c2-419f-a6a7-df9c091e268b}";
const { LoginTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/LoginTestUtils.sys.mjs",
);
const SAVE_PREF = "signon.rememberSignons";
const { EnterprisePolicyTesting } = ChromeUtils.importESModule(
  "resource://testing-common/EnterprisePolicyTesting.sys.mjs",
);

/**
 * Replaces SetupHost.installFor with an install of a local unsigned XPI that has
 * uBlock Origin's GUID, because the AMO file URL cannot be fetched under test. Everything after
 * it (installAddonFromAOM, the prompt) is Firefox's own path. Returns the URLs it was asked for.
 */
async function stubInstall(id = UBLOCK) {
  const xpi = ExtensionTestCommon.generateXPI({
    manifest: {
      name: "uBlock Origin (test)",
      browser_specific_settings: { gecko: { id } },
      permissions: ["tabs"],
    },
  });
  registerCleanupFunction(() => IOUtils.remove(xpi.path, { ignoreAbsent: true }));
  const real = SetupHost.installFor;
  /** @type {string[]} */
  const asked = [];
  SetupHost.installFor = async (entry) => {
    asked.push(entry.url);
    return AddonManager.getInstallForFile(xpi);
  };
  registerCleanupFunction(() => (SetupHost.installFor = real));
  return { asked, restore: () => (SetupHost.installFor = real) };
}

add_task(async function an_engine_removed_before_enter_is_not_written() {
  const real = SetupHost.engines;
  const gone = "Vimma Test Engine That Went Away";
  SetupHost.engines = async () => {
    const r = await real.call(SetupHost);
    return { ...r, names: [...r.names, gone] };
  };
  registerCleanupFunction(() => (SetupHost.engines = real));
  const { tab, doc } = await openFlow();
  await toEngines(doc);
  const rows = doc.querySelectorAll("#v2-choices li").length;
  await press(doc, ...Array(rows).fill("j"));
  Assert.equal(current(doc), gone);
  SetupHost.engines = real;
  await press(doc, "KEY_Enter");
  await TestUtils.waitForCondition(
    () => notice(doc).textContent.includes("no longer installed"),
    "says so",
  );
  Assert.equal(step(doc), "search_engine");
  Assert.ok(
    ![...doc.querySelectorAll("#v2-choices .name")].some((n) => n.textContent === gone),
    "drawn with the current list",
  );
  Assert.ok(!(await IOUtils.exists(configFile())), "nothing written");
  await closeFlow(tab);
});

add_task(async function content_blocker_installs_on_enter_with_the_permission_prompt() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.setup.amoApi", AMO_LOCAL],
      ["xpinstall.signatures.required", false],
    ],
  });
  const stub = await stubInstall();
  const { tab, doc } = await openFlow();
  await press(doc, "KEY_Enter");
  await atStep(doc, "content_blocker");
  await TestUtils.waitForCondition(() =>
    doc.querySelector(`#v2-addons li[data-guid="${UBLOCK}"]:not(.disabled)`),
  );
  await press(doc, " ");
  const shown = BrowserTestUtils.waitForEvent(window.PopupNotifications.panel, "popupshown");
  await press(doc, "KEY_Enter");
  await shown;
  Assert.deepEqual(stub.asked, ["https://addons.mozilla.org/f/ublock.xpi"], "installs on enter");
  Assert.ok(
    window.PopupNotifications.getNotification("addon-webext-permissions", tab.linkedBrowser),
    "Firefox's permission prompt, on the setup page's tab",
  );
  Assert.equal(step(doc), "content_blocker", "the step waits for the answer");
  found(
    /** @type {MozPopupNotification | null} */ (window.PopupNotifications.panel.firstElementChild),
  ).secondaryButton.click();
  await atStep(doc, "password_manager");
  Assert.ok(
    found(doc.getElementById("v2-last")).textContent.includes("uBlock Origin declined"),
    "the result is reported",
  );
  Assert.strictEqual(await AddonManager.getAddonByID(UBLOCK), null, "declining installs nothing");
  stub.restore();
  await closeFlow(tab);
  await SpecialPowers.popPrefEnv();
});

// The prompt anchors to the page's browser; without one (browserFor found none, as after a
// process switch) the add-on is reported failed and the step still goes on, rather than handing
// Firefox a null anchor.
add_task(async function install_without_the_pages_browser_fails_and_finishes() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.setup.amoApi", AMO_LOCAL],
      ["xpinstall.signatures.required", false],
    ],
  });
  const stub = await stubInstall();
  const realInstall = SetupHost.install;
  SetupHost.install = (_browser, guid) => realInstall.call(SetupHost, null, guid);
  registerCleanupFunction(() => (SetupHost.install = realInstall));
  const { tab, doc } = await openFlow();
  await press(doc, "KEY_Enter");
  await atStep(doc, "content_blocker");
  await TestUtils.waitForCondition(() =>
    doc.querySelector(`#v2-addons li[data-guid="${UBLOCK}"]:not(.disabled)`),
  );
  await press(doc, " ");
  await press(doc, "KEY_Enter");
  await atStep(doc, "password_manager");
  SetupHost.install = realInstall;
  Assert.ok(
    found(doc.getElementById("v2-last")).textContent.includes("uBlock Origin failed"),
    "reported failed",
  );
  Assert.deepEqual(stub.asked, [], "AMO never asked: install fails before AddonManager");
  Assert.strictEqual(await AddonManager.getAddonByID(UBLOCK), null, "nothing installed");
  stub.restore();
  await closeFlow(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function esc_in_the_search_field_leaves_the_field_first() {
  const { tab, doc } = await openFlow();
  await press(doc, "KEY_Enter");
  await atStep(doc, "content_blocker");
  await press(doc, "/");
  const field = found(doc.getElementById("v2-search"));
  Assert.equal(doc.activeElement, field, "/ focuses the search field");
  await press(doc, "q");
  Assert.equal(/** @type {HTMLInputElement} */ (field).value, "q", "q is typed there");
  await press(doc, "KEY_Escape");
  Assert.notEqual(doc.activeElement, field, "the first esc leaves the field");
  Assert.equal(step(doc), "content_blocker", "and keeps the page");
  const closed = BrowserTestUtils.waitForTabClosing(tab);
  await press(doc, "KEY_Escape");
  await closed;
  await closeFlow(tab);
});

add_task(async function a_list_drawn_again_keeps_the_row_and_an_old_index_is_stale() {
  await IOUtils.writeUTF8(configFile(), "schema = 2\n");
  await ConfigHost.reload();
  const { tab, doc } = await openFlow();
  await toEngines(doc);
  const row = current(doc);
  Assert.ok(row, "the cursor is on an engine");
  const before = /** @type {{ serial: number }} */ (
    await SetupHost.stepView(tab.linkedBrowser, "search_engine")
  ).serial;
  // Another program names an engine that is not installed: the list gains Keep, first.
  const gone = 'schema = 2\n[search]\ndefault = "Gone"\n';
  await IOUtils.writeUTF8(configFile(), gone);
  await ConfigHost.reload();
  await TestUtils.waitForCondition(
    () => doc.querySelector('#v2-choices li[data-keep="true"]'),
    "drawn again with Keep",
  );
  Assert.equal(current(doc), row, "the cursor stays on its row, not its index");
  Assert.deepEqual(
    await SetupHost.saveStep(tab.linkedBrowser, "search_engine", 1, before),
    { stale: true },
    "an index into the list drawn before is refused",
  );
  Assert.equal(await IOUtils.readUTF8(configFile()), gone, "nothing written");
  await closeFlow(tab);
});

add_task(async function an_engine_named_in_another_case_is_the_one_in_force() {
  const engines = (await SearchService.getVisibleEngines()).map((e) => e.name);
  const name = found(engines.find((n) => n !== n.toLowerCase()));
  const text = `schema = 2\n[search]\ndefault = ${JSON.stringify(name.toLowerCase())}\n`;
  await IOUtils.writeUTF8(configFile(), text);
  await ConfigHost.reload();
  const { tab, doc } = await openFlow();
  await toEngines(doc);
  Assert.equal(current(doc), name, "selected as the installed engine");
  Assert.ok(!doc.querySelector('#v2-choices li[data-keep="true"]'), "no Keep row");
  Assert.equal(writes(doc), "Writes nothing");
  await press(doc, "KEY_Enter");
  await atStep(doc, "colours");
  Assert.equal(await IOUtils.readUTF8(configFile()), text, "enter wrote nothing");
  await closeFlow(tab);
});

/** Presses a XUL dialog's accept button. @param {Element | null} dialog */
const accept = (dialog) =>
  /** @type {{ acceptDialog(): void }} */ (/** @type {unknown} */ (found(dialog))).acceptDialog();

/** The saved passwords step's list, the cursor's row, and what the page says it writes. */
const choiceNames = (/** @type {Document} */ doc) =>
  [...doc.querySelectorAll("#v2-choices .name")].map((n) => n.textContent);

add_task(async function the_saved_passwords_step_saves_its_choice_to_config_toml() {
  const { tab, doc } = await openFlow();
  await toSavedPasswords(doc);
  Assert.equal(
    found(doc.getElementById("v2-question")).textContent,
    "Turn off passwords saved in Vimma?",
  );
  Assert.deepEqual(choiceNames(doc), ["Keep saving passwords in Vimma", "Turn them off"]);
  Assert.equal(current(doc), "Keep saving passwords in Vimma", "saving is on: keep is in force");
  await press(doc, "j");
  Assert.equal(writes(doc), "Writes [passwords] save = false");
  await press(doc, "KEY_Enter");
  await atStep(doc, "search_engine");
  Assert.ok(
    (await IOUtils.readUTF8(configFile())).includes("[passwords]\nsave = false"),
    "written to config.toml",
  );
  await TestUtils.waitForCondition(
    () => !Services.prefs.getDefaultBranch("").getBoolPref(SAVE_PREF),
    "and in force: Firefox's password saving is off",
  );
  // Back to the step: off is in force, and keep writes save = true.
  await press(doc, "h");
  await atStep(doc, "saved_passwords");
  Assert.equal(current(doc), "Turn them off");
  await press(doc, "k");
  Assert.equal(writes(doc), "Writes [passwords] save = true");
  await closeFlow(tab);
  await TestUtils.waitForCondition(
    () => Services.prefs.getDefaultBranch("").getBoolPref(SAVE_PREF),
    "the key removed, saving is on again",
  );
});

add_task(
  async function keeping_saved_passwords_offers_the_primary_password_dialog_when_none_is_set() {
    const { tab, doc } = await openFlow();
    const browser = tab.linkedBrowser;
    await toSavedPasswords(doc);
    Assert.ok(found(doc.getElementById("v2-status")).hidden, "nothing said of a primary password");
    await press(doc, "KEY_Enter");
    await TestUtils.waitForCondition(() => doc.documentElement.dataset.offer === "true", "offers");
    Assert.equal(step(doc), "saved_passwords", "the step stays open");
    Assert.equal(found(doc.getElementById("v2-question")).textContent, "Set a primary password?");
    Assert.ok(
      found(doc.getElementById("v2-text")).textContent.includes("can read them"),
      "says what a primary password protects",
    );
    Assert.deepEqual(choiceNames(doc), ["Set a primary password now", "Not now"]);
    Assert.ok(!(await IOUtils.exists(configFile())), "keep wrote nothing: saving was on already");
    await press(doc, "KEY_Enter");
    const dialogs = () => gBrowser.getTabDialogBox(browser).getContentDialogManager().dialogs;
    await TestUtils.waitForCondition(() => dialogs().length === 1, "the dialog opens");
    const dialog = dialogs()[0];
    await dialog._dialogReady;
    Assert.equal(
      dialog._frame.contentDocument.documentURI,
      "chrome://mozapps/content/preferences/changemp.xhtml",
      "Firefox's own primary password dialog",
    );
    Assert.ok(gBrowser.selectedTab === tab, "over the setup tab");
    Assert.equal(step(doc), "saved_passwords", "the step waits for the dialog");
    dialog._frame.contentWindow.close();
    await atStep(doc, "search_engine");
    Assert.ok(
      found(doc.getElementById("v2-last")).textContent.includes("no primary password set"),
      "the result is reported",
    );
    await TestUtils.waitForCondition(() => doc.hasFocus(), "the setup page has the focus back");
    // Not now moves on without the dialog; h goes back to the step's own choices.
    await press(doc, "h");
    await atStep(doc, "saved_passwords");
    await press(doc, "KEY_Enter");
    await TestUtils.waitForCondition(() => doc.documentElement.dataset.offer === "true", "again");
    await press(doc, "h");
    Assert.deepEqual(choiceNames(doc), ["Keep saving passwords in Vimma", "Turn them off"]);
    await press(doc, "KEY_Enter");
    await TestUtils.waitForCondition(() => doc.documentElement.dataset.offer === "true", "again");
    await press(doc, "j", "KEY_Enter");
    await atStep(doc, "search_engine");
    Assert.equal(dialogs().length, 0, "no dialog");
    await closeFlow(tab);
  },
);

// The dialog announces a new password in an alert of its own, which opens as the dialog closes:
// the step waits for it, and the page takes the focus back only once it is answered, so that
// the alert keeps the keys until then.
add_task(async function setting_a_primary_password_waits_for_its_alert_then_moves_on() {
  registerCleanupFunction(() => LoginTestUtils.primaryPassword.disable());
  const { tab, doc } = await openFlow();
  const box = gBrowser.getTabDialogBox(tab.linkedBrowser);
  /** @returns {SubDialog[]} every dialog open over the setup tab */
  const open = () => [
    ...box.getContentDialogManager().dialogs,
    .../** @type {{ dialogs: SubDialog[] }} */ (box.getTabDialogManager()).dialogs,
  ];
  await toSavedPasswords(doc);
  await press(doc, "KEY_Enter");
  await TestUtils.waitForCondition(() => doc.documentElement.dataset.offer === "true", "offers");
  await press(doc, "KEY_Enter");
  await TestUtils.waitForCondition(
    () => open().some((d) => d._openedURL?.endsWith("changemp.xhtml")),
    "the dialog opens",
  );
  const dialog = found(open().find((d) => d._openedURL?.endsWith("changemp.xhtml")));
  await TestUtils.waitForCondition(
    () => dialog._frame.contentDocument?.getElementById("pw1"),
    "the dialog is drawn",
  );
  const mp = found(dialog._frame.contentDocument);
  for (const id of ["pw1", "pw2"]) {
    const field = /** @type {HTMLInputElement} */ (found(mp.getElementById(id)));
    field.value = "omgsecret!";
    field.dispatchEvent(new Event("input"));
  }
  accept(mp.getElementById("changemp"));
  // The alert opens in a window of its own: the dialog's frame has no dialog box for it.
  /** @returns {Window | undefined} */
  const alertWindow = () =>
    [...Services.wm.getEnumerator(null)].find(
      (w) =>
        w.document?.documentURI === "chrome://global/content/commonDialog.xhtml" &&
        w.document.readyState === "complete",
    );
  await TestUtils.waitForCondition(alertWindow, "the dialog's alert opens");
  await TestUtils.waitForCondition(() => !open().includes(dialog), "the dialog closed");
  // The dialog's close has been handled: a page that did not wait would have the focus now.
  await TestUtils.waitForTick();
  await TestUtils.waitForTick();
  Assert.equal(step(doc), "saved_passwords", "the step waits for the alert");
  Assert.ok(Services.focus.focusedWindow !== doc.defaultView, "and leaves the alert the focus");
  const closing = BrowserTestUtils.domWindowClosed(found(alertWindow()));
  accept(found(alertWindow()).document.querySelector("dialog"));
  await closing;
  await atStep(doc, "search_engine");
  Assert.ok(
    found(doc.getElementById("v2-last")).textContent.includes("primary password set"),
    "the result is reported",
  );
  await TestUtils.waitForCondition(() => doc.hasFocus(), "the setup page has the focus back");
  await closeFlow(tab);
  await LoginTestUtils.primaryPassword.disable();
});

add_task(async function the_primary_password_offer_is_absent_when_one_is_set() {
  await LoginTestUtils.primaryPassword.enable(true);
  registerCleanupFunction(() => LoginTestUtils.primaryPassword.disable());
  const { tab, doc } = await openFlow();
  await toSavedPasswords(doc);
  const status = found(doc.getElementById("v2-status"));
  Assert.ok(
    !status.hidden && status.textContent.includes("A primary password protects"),
    "says so",
  );
  await press(doc, "KEY_Enter");
  await atStep(doc, "search_engine");
  Assert.ok(!doc.documentElement.dataset.offer, "and offers nothing more");
  await closeFlow(tab);
  await LoginTestUtils.primaryPassword.disable();
});

add_task(async function the_password_manager_step_installs_with_the_permission_prompt() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.setup.amoApi", AMO_LOCAL],
      ["xpinstall.signatures.required", false],
    ],
  });
  const stub = await stubInstall(BITWARDEN);
  const { tab, doc } = await openFlow();
  await press(doc, "KEY_Enter");
  await atStep(doc, "content_blocker");
  await press(doc, "KEY_Enter");
  await atStep(doc, "password_manager");
  Assert.equal(
    found(doc.getElementById("v2-question")).textContent,
    "Keep your passwords in a password manager add-on?",
  );
  await TestUtils.waitForCondition(() =>
    doc.querySelector(`#v2-addons li[data-guid="${BITWARDEN}"]:not(.disabled)`),
  );
  Assert.ok(!doc.querySelector(`#v2-addons li[data-guid="${UBLOCK}"]`), "its own list");
  await press(doc, " ");
  const shown = BrowserTestUtils.waitForEvent(window.PopupNotifications.panel, "popupshown");
  await press(doc, "KEY_Enter");
  await shown;
  Assert.deepEqual(stub.asked, ["https://addons.mozilla.org/f/bitwarden.xpi"], "installs on enter");
  Assert.ok(
    window.PopupNotifications.getNotification("addon-webext-permissions", tab.linkedBrowser),
    "Firefox's permission prompt, on the setup page's tab",
  );
  Assert.equal(step(doc), "password_manager", "the step waits for the answer");
  found(
    /** @type {MozPopupNotification | null} */ (window.PopupNotifications.panel.firstElementChild),
  ).secondaryButton.click();
  await atStep(doc, "saved_passwords");
  Assert.ok(
    found(doc.getElementById("v2-last")).textContent.includes("Bitwarden declined"),
    "the result is reported",
  );
  Assert.strictEqual(
    await AddonManager.getAddonByID(BITWARDEN),
    null,
    "declining installs nothing",
  );
  stub.restore();
  await closeFlow(tab);
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_skipped_setup_leaves_saving_on() {
  const defaults = Services.prefs.getDefaultBranch("");
  // Left on the welcome screen, and the saved passwords step skipped with s.
  let { tab, doc } = await openFlow();
  const closed = BrowserTestUtils.waitForTabClosing(tab);
  await press(doc, "q");
  await closed;
  await closeFlow(tab);
  ({ tab, doc } = await openFlow());
  await toEngines(doc);
  Assert.ok(!(await IOUtils.exists(configFile())), "nothing written");
  Assert.ok(defaults.getBoolPref(SAVE_PREF), "saving stays on");
  await closeFlow(tab);
});

// docs/security/09-privacy-defaults.md P11: the dialog opens only over the setup page, outside a
// private window, and never where policy forbids creating a primary password.
add_task(async function primary_password_dialog_opens_only_over_the_setup_page() {
  Assert.equal(await SetupHost.openPrimaryPassword(null), "unavailable");
  const blank = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  Assert.equal(await SetupHost.openPrimaryPassword(blank.linkedBrowser), "unavailable");
  Assert.equal(
    gBrowser.getTabDialogBox(blank.linkedBrowser).getContentDialogManager().dialogs.length,
    0,
    "no dialog over another page",
  );
  BrowserTestUtils.removeTab(blank);
  const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, "about:vimma-setup");
  Assert.equal(
    await SetupHost.openPrimaryPassword(tab.linkedBrowser),
    "unavailable",
    "never from a private window",
  );
  Assert.equal(
    win.gBrowser.getTabDialogBox(tab.linkedBrowser).getContentDialogManager().dialogs.length,
    0,
  );
  await BrowserTestUtils.closeWindow(win);
});

add_task(async function primary_password_offer_respects_the_policy() {
  await EnterprisePolicyTesting.setupPolicyEngineWithJson({
    policies: { DisableMasterPasswordCreation: true },
  });
  try {
    const { tab, doc } = await openFlow();
    await toSavedPasswords(doc);
    await press(doc, "KEY_Enter");
    await atStep(doc, "search_engine");
    Assert.ok(!doc.documentElement.dataset.offer, "keep offers no primary password");
    Assert.equal(await SetupHost.openPrimaryPassword(tab.linkedBrowser), "unavailable");
    Assert.equal(
      gBrowser.getTabDialogBox(tab.linkedBrowser).getContentDialogManager().dialogs.length,
      0,
      "and no dialog opens",
    );
    await closeFlow(tab);
  } finally {
    await EnterprisePolicyTesting.setupPolicyEngineWithJson("");
  }
});
