/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, decision 5; docs/security/05-add-ons.md, A5. A popup
// Vimma opens through runAddonTarget takes the keys once its page has loaded, also when
// Firefox's own focus grab did not land: Firefox asks for focus once, on the panel's first
// `popuppositioned` (ExtensionPopups.sys.mjs, BasePopup.handleEvent), and the keyboard path
// opens the panel before the page loads; on Hyprland such a popup was seen to open without the
// keys. These tests turn Firefox's grab off to stand for that, so what they see is Vimma's own
// grab. It never takes focus the user moved elsewhere, nor acts on a popup that closed first.

"use strict";

/* global focusContent -- from head.js */

const { ViewPopup } = ChromeUtils.importESModule("resource:///modules/ExtensionPopups.sys.mjs");
const addonOps = ChromeUtils.importESModule("chrome://browser/content/vimma/host/addon-ops.mjs");
const { runAddonTarget } = addonOps;

const PAGE = "https://example.com/";

/**
 * The popup's page: its search field takes focus as Proton Pass's does (its popup.js): at once,
 * and again when the window gets focus if the document had none, since a field focused in a
 * document without focus does not keep it.
 */
const popupJs = (/** @type {boolean} */ ready) => `"use strict";
const search = document.getElementById("s");
search.addEventListener("input", () => browser.test.sendMessage("typed", search.value));
const focusSearch = () => search.focus();
focusSearch();
if (!document.hasFocus()) window.addEventListener("focus", focusSearch, { once: true });
${ready ? 'browser.test.sendMessage("popup-ready");' : ""}
`;

/**
 * A fixture add-on whose button opens a popup with a search field.
 * @param {string} id
 * @param {number} slowMs  script time before the popup's page is parsed, as a heavy bundle's
 * @param {boolean} [ready]  false: the popup sends no `popup-ready`, for a popup closed before
 *   its page loaded (its page may load all the same)
 * @returns {Promise<ExtensionWrapper>}
 */
async function installPopupAddon(id, slowMs, ready = true) {
  /** @type {ExtensionWrapper} */
  const ext = ExtensionTestUtils.loadExtension({
    useAddonManager: "permanent",
    manifest: {
      name: id,
      version: "1.0",
      browser_specific_settings: { gecko: { id } },
      browser_action: { default_popup: "popup.html" },
    },
    files: {
      "popup.html": `<!doctype html><meta charset=utf-8>
<script src=slow.js></script>
<body style="width:400px;height:300px"><input id=s placeholder=search></body>
<script src=popup.js></script>`,
      "slow.js": `const until = Date.now() + ${slowMs}; while (Date.now() < until) {}`,
      "popup.js": popupJs(ready),
    },
  });
  await ext.startup();
  return ext;
}

/** @type {ExtensionWrapper} */
let quick;
/** @type {ExtensionWrapper} */
let slow;
/** @type {ExtensionWrapper} */
let closedEarly;
/** @type {MozTabbrowserTab} */
let tab;

const QUICK = "quick-popup@vimma.test";
// Slower than Firefox's 200 ms wait for the page (POPUP_LOAD_TIMEOUT_MS), so the panel opens
// first, small, and grows once the page has loaded, as it does for a large password manager.
const SLOW = "slow-popup@vimma.test";
const CLOSED = "closed-popup@vimma.test";

add_task(async function setup() {
  // Firefox's own grab, off for the whole file and put back at its end.
  const proto = /** @type {{ handleEvent: (event: Event) => void }} */ (ViewPopup.prototype);
  const own = Object.getOwnPropertyDescriptor(proto, "handleEvent");
  const firefoxHandler = proto.handleEvent;
  proto.handleEvent = function (/** @type {Event} */ event) {
    if (event.type === "popuppositioned") return;
    firefoxHandler.call(this, event);
  };
  // Cleanup functions run in the order registered: this one before ExtensionTestUtils' own
  // check that every fixture was unloaded.
  registerCleanupFunction(async () => {
    if (own) Object.defineProperty(proto, "handleEvent", own);
    else delete (/** @type {{ handleEvent?: unknown }} */ (proto).handleEvent);
    BrowserTestUtils.removeTab(tab);
    for (const ext of [quick, slow, closedEarly]) await ext.unload();
  });
  quick = await installPopupAddon(QUICK, 0);
  slow = await installPopupAddon(SLOW, 800);
  closedEarly = await installPopupAddon(CLOSED, 800, false);
  tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
});

/** The test page, selected and focused. */
async function focusPage() {
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
}

/** The open add-on popup's browser, or null. */
const popupBrowser = () => document.querySelector(".webextension-popup-browser");

/** Closes the open popup and waits for it to be gone. */
async function closePopup() {
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape", {}, window);
  await hidden;
}

add_task(async function a_popup_vimma_opens_takes_the_keys_once_loaded() {
  for (const [id, ext] of /** @type {const} */ ([
    [QUICK, quick],
    [SLOW, slow],
  ])) {
    await focusPage();
    const ready = ext.awaitMessage("popup-ready");
    Assert.equal(await runAddonTarget(window, { id, command: null }), null, `${id}: no notice`);
    await ready;
    await TestUtils.waitForCondition(
      () => popupBrowser() && document.activeElement === popupBrowser(),
      `${id}: focus is in the popup`,
    );
    const typed = ext.awaitMessage("typed");
    EventUtils.sendString("x", window);
    Assert.equal(await typed, "x", `${id}: a typed letter reaches the popup's search field`);
    Assert.equal(await addonOps.lastPopupFocus, "focused", `${id}: Vimma's grab focused it`);
    await closePopup();
    await TestUtils.waitForCondition(
      () => document.activeElement === tab.linkedBrowser,
      "focus returns to the page",
    );
  }
});

add_task(async function focus_the_user_moved_while_the_popup_loaded_stays() {
  await focusPage();
  const shown = BrowserTestUtils.waitForEvent(document, "popupshown", true);
  const ready = slow.awaitMessage("popup-ready");
  Assert.equal(await runAddonTarget(window, { id: SLOW, command: null }), null, "no notice");
  await shown;
  // The panel is open and its page still loading: the user goes to the address bar.
  gURLBar.inputField.focus();
  await ready;
  Assert.equal(await addonOps.lastPopupFocus, "kept", "Vimma left focus where the user put it");
  Assert.equal(document.activeElement, gURLBar.inputField, "focus stays in the address bar");
  // Esc there is the address bar's; the panel closes as a click elsewhere would close it.
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  const panel = /** @type {XULPopupElement | null} */ (popupBrowser()?.closest("panel") ?? null);
  Assert.ok(panel, "the popup's panel");
  panel?.hidePopup();
  await hidden;
});

add_task(async function a_popup_closed_before_it_loaded_is_left_alone() {
  await focusPage();
  const shown = BrowserTestUtils.waitForEvent(document, "popupshown", true);
  Assert.equal(await runAddonTarget(window, { id: CLOSED, command: null }), null, "no notice");
  await shown;
  await closePopup();
  Assert.equal(await addonOps.lastPopupFocus, "gone", "nothing to focus");
  await TestUtils.waitForCondition(
    () => document.activeElement === tab.linkedBrowser,
    "focus is back in the page",
  );
});
