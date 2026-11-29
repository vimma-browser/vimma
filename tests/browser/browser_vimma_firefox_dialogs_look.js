/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/firefox-surfaces-trim.md, decision 8 (Since changed, #1617), and
// docs/specs/firefox-surfaces-theme.md, behaviour 4 (Since changed, #1617). The dialogs Settings
// opens (here Change Primary Password, and the web page languages with their list and drop-down)
// and a page's prompt over a tab look like Settings: square corners and the theme's font, with
// the buttons that are not the main one bordered --vimma-muted, as a prompt in a window of its
// own draws them, and a disabled main button the accent dimmed instead of Firefox's violet.
// Text selected in a dialog's field is --vimma-selection with --vimma-fg-bright, not the
// system's Highlight. The print preview is on --vimma-bg around the paper, not Firefox's grey.
// A XUL tree's scrollbar in a dialog (the certificate manager's) is the dialog's, not the
// system's.

"use strict";

const PLAIN =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_plain.html";

const style = (/** @type {Element} */ el) =>
  /** @type {Window} */ (el.ownerDocument.defaultView).getComputedStyle(el);
const token = (/** @type {string} */ name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** "#rrggbb" → "rgb(r, g, b)", as getComputedStyle reports it. */
function rgb(/** @type {string} */ hex) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

/**
 * Settings' gSubDialog (engine/toolkit/modules/SubDialog.sys.mjs, SubDialogManager): the tests
 * open a dialog, wait for its top one to be ready and close it.
 * @typedef {object} SubDialogManager
 * @property {(url: string) => void} open
 * @property {SubDialog & { _dialogReady: Promise<void>, close(): void }} _topDialog
 */

/**
 * Opens `url` as a dialog of Settings and hands its document to `check`.
 * @param {string} url
 * @param {(doc: Document) => void | Promise<void>} check
 */
async function withSettingsDialog(url, check) {
  await BrowserTestUtils.withNewTab("about:preferences#privacy", async (browser) => {
    const win = /** @type {{ gSubDialog: SubDialogManager }} */ (
      /** @type {unknown} */ (browser.contentWindow)
    );
    info(`Opening ${url} over Settings`);
    win.gSubDialog.open(url);
    const dialog = win.gSubDialog._topDialog;
    await dialog._dialogReady;
    const doc = /** @type {Document} */ (dialog._frame.contentDocument);
    await TestUtils.waitForCondition(
      () => doc.documentElement.hasAttribute("subdialog"),
      "the dialog is marked as a subdialog",
    );
    try {
      await check(doc);
    } finally {
      dialog.close();
    }
  });
}

/**
 * The theme's font on the document's text and on `fields`, square corners on `square`.
 * @param {string} label
 * @param {Document} doc
 * @param {Element[]} fields
 * @param {Element[]} square
 */
function assertLook(label, doc, fields, square) {
  const name = (/** @type {Element} */ el) =>
    `${el.localName}#${el.id || el.getAttribute("dlgtype")}`;
  // A moz-input-* field draws its <input> in its shadow root.
  const inner = (/** @type {Element} */ el) => el.shadowRoot?.querySelector("input") ?? el;
  const font = token("--vimma-font");
  Assert.ok(font, `the theme's font token is set: ${font}`);
  Assert.equal(
    style(doc.documentElement).fontFamily,
    font,
    `${label}: its text is the theme's font`,
  );
  for (const el of fields) {
    Assert.equal(style(inner(el)).fontFamily, font, `${label}: ${name(el)} has the font`);
  }
  for (const el of square) {
    Assert.equal(style(inner(el)).borderTopLeftRadius, "0px", `${label}: ${name(el)} is square`);
  }
}

/**
 * Text selected in `field` is --vimma-selection with --vimma-fg-bright.
 * @param {string} label
 * @param {Element} field
 */
function assertSelection(label, field) {
  const selected = /** @type {Window} */ (field.ownerDocument.defaultView).getComputedStyle(
    field,
    "::selection",
  );
  Assert.equal(
    selected.backgroundColor,
    rgb(token("--vimma-selection")),
    `${label}: selected text in ${field.id} is on --vimma-selection`,
  );
  Assert.equal(
    selected.color,
    rgb(token("--vimma-fg-bright")),
    `${label}: selected text in ${field.id} is --vimma-fg-bright`,
  );
}

add_task(async function settings_primary_password_dialog_looks_like_vimma() {
  await withSettingsDialog("chrome://mozapps/content/preferences/changemp.xhtml", (doc) => {
    const label = "Change Primary Password";
    const fields = /** @type {Element[]} */ ([
      doc.getElementById("oldpw"),
      doc.getElementById("pw1"),
      doc.getElementById("pw2"),
    ]);
    Assert.ok(fields.every(Boolean), `${label}: has its three password fields`);
    const dialog = /** @type {MozDialogElement} */ (
      /** @type {unknown} */ (doc.querySelector("dialog"))
    );
    const accept = dialog.getButton("accept");
    const cancel = dialog.getButton("cancel");
    assertLook(label, doc, [...fields, accept], [...fields, accept, cancel]);
    assertSelection(label, fields[0]);

    Assert.equal(
      style(cancel).borderTopColor,
      rgb(token("--vimma-muted")),
      `${label}: the button that is not the main one is bordered --vimma-muted`,
    );
    // OK waits for a password: the accent, dimmed by the disabled opacity, not Firefox's violet.
    Assert.ok(accept.disabled, `${label}: OK is disabled while the fields are empty`);
    Assert.equal(
      style(accept).backgroundColor,
      rgb(token("--vimma-mode-normal")),
      `${label}: the disabled main button is the accent`,
    );
  });
});

add_task(async function settings_list_dialog_looks_like_vimma() {
  await withSettingsDialog("chrome://browser/content/preferences/dialogs/languages.xhtml", (d) => {
    const list = /** @type {Element} */ (d.getElementById("activeLanguages"));
    const menu = /** @type {Element} */ (d.getElementById("availableLanguages"));
    const add = /** @type {Element} */ (d.getElementById("addButton"));
    assertLook("Languages", d, [menu, add], [list, menu, add]);
  });
});

add_task(async function settings_dialog_trees_scrollbars_follow_the_theme() {
  // A XUL <tree> draws its <scrollbar> from its shadow root, where the UA sheet resets it to
  // initial values (scrollbars.css): without a colour of its own it is the system's scrollbar,
  // not the dialog's --vimma-muted on --vimma-bg-dark.
  const scrollbarColor = `${rgb(token("--vimma-muted"))} ${rgb(token("--vimma-bg-dark"))}`;
  for (const [label, url, count] of /** @type {const} */ ([
    ["Certificate Manager", "chrome://pippki/content/certManager.xhtml", 3],
    ["Device Manager", "chrome://pippki/content/device_manager.xhtml", 2],
  ])) {
    await withSettingsDialog(url, (doc) => {
      const trees = [...doc.querySelectorAll("tree")];
      Assert.equal(trees.length, count, `${label}: has its trees`);
      for (const tree of trees) {
        const bar = /** @type {Element} */ (tree.shadowRoot?.querySelector("scrollbar"));
        Assert.ok(bar, `${label}: tree#${tree.id} has its scrollbar`);
        Assert.equal(
          style(bar).scrollbarColor,
          scrollbarColor,
          `${label}: tree#${tree.id}'s scrollbar is --vimma-muted on --vimma-bg-dark`,
        );
      }
    });
  }
});

add_task(async function tab_prompt_looks_like_vimma() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    const loaded = TestUtils.topicObserved("common-dialog-loaded");
    await SpecialPowers.spawn(browser, [], () => {
      content.setTimeout(() => content.prompt("a prompt over the tab", "text"), 0);
    });
    const [win] = /** @type {[Window]} */ (/** @type {unknown} */ (await loaded));
    const doc = win.document;
    const field = /** @type {Element} */ (doc.getElementById("loginTextbox"));
    const dialog = /** @type {MozDialogElement} */ (
      /** @type {unknown} */ (doc.querySelector("dialog"))
    );
    const accept = dialog.getButton("accept");
    assertSelection("A page's prompt", field);
    assertLook(
      "A page's prompt",
      doc,
      [field, accept],
      [field, accept, dialog.getButton("cancel")],
    );
    dialog.acceptDialog();
  });
});

add_task(async function clear_data_delete_button_is_the_theme_red() {
  await withSettingsDialog("chrome://browser/content/sanitize_v2.xhtml", (doc) => {
    const label = "Delete browsing data";
    const dialog = /** @type {MozDialogElement} */ (
      /** @type {unknown} */ (doc.querySelector("dialog"))
    );
    const accept = dialog.getButton("accept");
    // A destructive button (sanitizeDialog_v2.css), where Firefox paints its own red.
    Assert.equal(
      style(accept).backgroundColor,
      rgb(token("--vimma-error")),
      `${label}: Delete is the theme's error red`,
    );
    Assert.equal(
      style(accept).color,
      rgb(token("--vimma-error-fg")),
      `${label}: Delete's text is picked for contrast on it`,
    );
  });
});

/**
 * The colour painted at (x, y) of a document, from a snapshot of it: what shows, whatever set
 * it.
 * @param {WindowGlobalParent} global
 * @param {number} x
 * @param {number} y
 */
async function pixel(global, x, y) {
  const bitmap = await global.drawSnapshot(new DOMRect(x, y, 1, 1), 1, "rgb(255, 0, 255)");
  const canvas = /** @type {HTMLCanvasElement} */ (
    document.createElementNS("http://www.w3.org/1999/xhtml", "canvas")
  );
  canvas.width = 1;
  canvas.height = 1;
  const ctx = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
  ctx.drawImage(bitmap, 0, 0);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * The print dialog over a tab (engine/toolkit/components/printing/content/printUtils.js) and the
 * window of its settings browser (print.js), which holds the preview's <browser>.
 * @typedef {SubDialog & {
 *   _box: Element, _dialogReady: Promise<void>, _closingPromise: Promise<void>, close(): void
 * }} PrintDialog
 * @typedef {Window & {
 *   _initialized: Promise<void>,
 *   PrintEventHandler: { printPreviewEl: { lastPreviewBrowser: MozBrowser | null } }
 * }} PrintWindow
 */

add_task(async function print_preview_is_on_the_theme_background() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    const label = "Print preview";
    // engine/toolkit/components/printing/tests/head.js (PrintHelper): the print dialog is the
    // tab's dialog that holds the settings browser, and its window shows the preview.
    const manager = /** @type {{ _dialogs: PrintDialog[] }} */ (
      /** @type {{ getTabDialogManager(): unknown }} */ (
        /** @type {unknown} */ (gBrowser.getTabDialogBox(browser))
      ).getTabDialogManager()
    );
    /** @type {XULElement} */ (
      /** @type {Element} */ (document.getElementById("cmd_print"))
    ).doCommand();
    const dialog = /** @type {PrintDialog} */ (
      await TestUtils.waitForCondition(
        () => manager._dialogs.find((d) => d._box.querySelector(".printSettingsBrowser")),
        "the print dialog opens",
      )
    );
    await dialog._dialogReady;
    const win = /** @type {PrintWindow} */ (/** @type {unknown} */ (dialog._frame.contentWindow));
    await win._initialized;
    const preview = /** @type {MozBrowser} */ (
      await TestUtils.waitForCondition(
        () => win.PrintEventHandler.printPreviewEl.lastPreviewBrowser,
        "the preview is shown",
      )
    );
    try {
      const global = /** @type {WindowGlobalParent} */ (
        preview.browsingContext?.currentWindowGlobal
      );
      // Left of the paper, which the preview centres: the page sequence, where Firefox paints a
      // grey gradient (ua.css, ::-moz-page-sequence).
      Assert.equal(
        await pixel(global, 4, Math.round(preview.clientHeight / 2)),
        rgb(token("--vimma-bg")),
        `${label}: the area around the paper is --vimma-bg`,
      );
      // Behind the preview while it renders (printPreview.css, .previewStack).
      Assert.equal(
        style(/** @type {Element} */ (dialog._box.querySelector(".previewStack"))).backgroundColor,
        rgb(token("--vimma-bg")),
        `${label}: the preview's frame is --vimma-bg while it renders`,
      );
      const scrollbar = await SpecialPowers.spawn(
        preview,
        [],
        () => content.getComputedStyle(content.document.documentElement).scrollbarColor,
      );
      Assert.equal(
        scrollbar,
        `${rgb(token("--vimma-muted"))} ${rgb(token("--vimma-bg"))}`,
        `${label}: its scrollbar is --vimma-muted on --vimma-bg`,
      );
      // The sheet applies only under -moz-print-preview: the page itself has no tokens.
      Assert.equal(
        await SpecialPowers.spawn(browser, [], () =>
          content.getComputedStyle(content.document.documentElement).getPropertyValue("--vimma-bg"),
        ),
        "",
        `${label}: the page itself does not get the tokens`,
      );
    } finally {
      dialog.close();
      await dialog._closingPromise;
    }
  });
});
