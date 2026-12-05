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

/** Where a fixture's button sits: the Unified Extensions panel (Firefox's default) or pinned. */
/** @typedef {"menupanel" | "navbar"} Area */
const AREAS = /** @type {const} */ (["menupanel", "navbar"]);

/**
 * A fixture add-on whose button opens a popup with a search field.
 * @param {string} id
 * @param {Area} area
 * @param {number} slowMs  script time before the popup's page is parsed, as a heavy bundle's
 * @param {boolean} [ready]  false: the popup sends no `popup-ready`, for a popup closed before
 *   its page loaded (its page may load all the same)
 * @returns {Promise<ExtensionWrapper>}
 */
async function installPopupAddon(id, area, slowMs, ready = true) {
  /** @type {ExtensionWrapper} */
  const ext = ExtensionTestUtils.loadExtension({
    useAddonManager: "permanent",
    manifest: {
      name: id,
      version: "1.0",
      browser_specific_settings: { gecko: { id } },
      browser_action: { default_popup: "popup.html", default_area: area },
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

/**
 * The fixtures of one area: a quick popup, a slow one, and a slow one closed before it loads.
 * @typedef {{ id: string, ext: ExtensionWrapper }} Fixture
 * @typedef {{ quick: Fixture, slow: Fixture, closed: Fixture }} AreaFixtures
 */
/** @type {Partial<Record<Area, AreaFixtures>>} */
const fixtures = {};
/** @type {MozTabbrowserTab | undefined} */
let tab;

// The slow popups take longer than Firefox's 200 ms wait for the page (POPUP_LOAD_TIMEOUT_MS),
// so the panel opens first, small, and grows once the page has loaded, as it does for a large
// password manager.
const SLOW_MS = 800;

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
    if (tab) BrowserTestUtils.removeTab(tab);
    for (const set of Object.values(fixtures)) {
      for (const { ext } of Object.values(set)) await ext.unload();
    }
  });
  for (const area of AREAS) {
    /** @param {string} kind @param {number} ms @param {boolean} [ready] */
    const make = async (kind, ms, ready) => {
      const id = `${kind}-${area}@vimma.test`;
      return { id, ext: await installPopupAddon(id, area, ms, ready) };
    };
    // One at a time, each into `fixtures` as it starts, so cleanup unloads what did start.
    const set = /** @type {AreaFixtures} */ ({});
    fixtures[area] = set;
    set.quick = await make("quick", 0);
    set.slow = await make("slow", SLOW_MS);
    set.closed = await make("closed", SLOW_MS, false);
  }
  tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
});

/** @param {Area} area */
const fixturesOf = (area) => /** @type {AreaFixtures} */ (fixtures[area]);

/** The test page, selected and focused. */
async function focusPage() {
  const page = /** @type {MozTabbrowserTab} */ (tab);
  gBrowser.selectedTab = page;
  await focusContent(page.linkedBrowser);
}

/** The open add-on popup's browser, or null. */
const popupBrowser = () => document.querySelector(".webextension-popup-browser");

/**
 * Resolves once a popup is attached to its panel (`WebExtPopupLoaded`) and that panel is open:
 * the Unified Extensions panel is open before its subview has the popup.
 */
async function popupShown() {
  const loaded = await BrowserTestUtils.waitForEvent(document, "WebExtPopupLoaded", true);
  const panel = /** @type {XULPopupElement} */ (
    /** @type {Element} */ (loaded.target).closest("panel")
  );
  await TestUtils.waitForCondition(() => panel.state === "open", "the popup's panel is open");
  return panel;
}

/** Closes the open popup and waits for it to be gone. */
async function closePopup() {
  const hidden = BrowserTestUtils.waitForEvent(document, "popuphidden", true);
  EventUtils.synthesizeKey("KEY_Escape", {}, window);
  await hidden;
}

/** @param {Area} area */
const pageFocused = (area) =>
  TestUtils.waitForCondition(
    () => document.activeElement === tab?.linkedBrowser,
    `${area}: focus is back in the page`,
  );

add_task(async function a_popup_vimma_opens_takes_the_keys_once_loaded() {
  for (const area of AREAS) {
    for (const { id, ext } of [fixturesOf(area).quick, fixturesOf(area).slow]) {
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
      await pageFocused(area);
    }
  }
});

add_task(async function focus_the_user_moved_while_the_popup_loaded_stays() {
  for (const area of AREAS) {
    const { id, ext } = fixturesOf(area).slow;
    await focusPage();
    const shown = popupShown();
    const ready = ext.awaitMessage("popup-ready");
    Assert.equal(await runAddonTarget(window, { id, command: null }), null, `${id}: no notice`);
    const panel = await shown;
    // The panel is open and its page still loading: the user goes to the address bar.
    gURLBar.inputField.focus();
    await ready;
    Assert.equal(await addonOps.lastPopupFocus, "kept", `${id}: Vimma left the user's focus`);
    Assert.equal(document.activeElement, gURLBar.inputField, `${id}: it stays in the address bar`);
    // Esc there is the address bar's; the panel closes as a click elsewhere would close it.
    const hidden = BrowserTestUtils.waitForEvent(panel, "popuphidden");
    panel.hidePopup();
    await hidden;
  }
});

add_task(async function a_popup_closed_before_it_loaded_is_left_alone() {
  for (const area of AREAS) {
    const { id } = fixturesOf(area).closed;
    await focusPage();
    const shown = popupShown();
    Assert.equal(await runAddonTarget(window, { id, command: null }), null, `${id}: no notice`);
    // Shown after Firefox's 200 ms wait, while the page's 800 ms script still runs.
    await shown;
    await closePopup();
    Assert.equal(await addonOps.lastPopupFocus, "gone", `${id}: nothing to focus`);
    await pageFocused(area);
  }
});
