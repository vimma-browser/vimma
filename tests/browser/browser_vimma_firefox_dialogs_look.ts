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

const style = (el: Element) => (el.ownerDocument.defaultView as Window).getComputedStyle(el);
const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** "#rrggbb" → "rgb(r, g, b)", as getComputedStyle reports it. */
function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

/**
 * Settings' gSubDialog (engine/toolkit/modules/SubDialog.sys.mjs, SubDialogManager): the tests
 * open a dialog, wait for its top one to be ready and close it.
 */
type SubDialogManager = {
  open: (url: string) => void;
  _topDialog: SubDialog & { _dialogReady: Promise<void>; close(): void };
};

/**
 * Opens `url` as a dialog of Settings and hands its document to `check`.
 */
async function withSettingsDialog(url: string, check: (doc: Document) => void | Promise<void>) {
  await BrowserTestUtils.withNewTab("about:preferences#privacy", async (browser) => {
    const win = browser.contentWindow as unknown as { gSubDialog: SubDialogManager };
    info(`Opening ${url} over Settings`);
    win.gSubDialog.open(url);
    const dialog = win.gSubDialog._topDialog;
    await dialog._dialogReady;
    const doc = dialog._frame.contentDocument as Document;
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
 */
function assertLook(label: string, doc: Document, fields: Element[], square: Element[]) {
  const name = (el: Element) => `${el.localName}#${el.id || el.getAttribute("dlgtype")}`;
  // A moz-input-* field draws its <input> in its shadow root.
  const inner = (el: Element) => el.shadowRoot?.querySelector("input") ?? el;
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
 */
function assertSelection(label: string, field: Element) {
  const selected = (field.ownerDocument.defaultView as Window).getComputedStyle(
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
    const fields = [
      doc.getElementById("oldpw"),
      doc.getElementById("pw1"),
      doc.getElementById("pw2"),
    ] as Element[];
    Assert.ok(fields.every(Boolean), `${label}: has its three password fields`);
    const dialog = doc.querySelector("dialog") as unknown as MozDialogElement;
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
    const list = d.getElementById("activeLanguages") as Element;
    const menu = d.getElementById("availableLanguages") as Element;
    const add = d.getElementById("addButton") as Element;
    assertLook("Languages", d, [menu, add], [list, menu, add]);
  });
});

add_task(async function settings_dialog_trees_scrollbars_follow_the_theme() {
  // A XUL <tree> draws its <scrollbar> from its shadow root, where the UA sheet resets it to
  // initial values (scrollbars.css): without a colour of its own it is the system's scrollbar,
  // not the dialog's --vimma-muted on --vimma-bg-dark.
  const scrollbarColor = `${rgb(token("--vimma-muted"))} ${rgb(token("--vimma-bg-dark"))}`;
  for (const [label, url, count] of [
    ["Certificate Manager", "chrome://pippki/content/certManager.xhtml", 3],
    ["Device Manager", "chrome://pippki/content/device_manager.xhtml", 2],
  ] as const) {
    await withSettingsDialog(url, (doc) => {
      const trees = [...doc.querySelectorAll("tree")];
      Assert.equal(trees.length, count, `${label}: has its trees`);
      for (const tree of trees) {
        const bar = tree.shadowRoot?.querySelector("scrollbar") as Element;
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
    const [win] = (await loaded) as unknown as [Window];
    const doc = win.document;
    const field = doc.getElementById("loginTextbox") as Element;
    const dialog = doc.querySelector("dialog") as unknown as MozDialogElement;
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
    const dialog = doc.querySelector("dialog") as unknown as MozDialogElement;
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
 */
async function pixel(global: WindowGlobalParent, x: number, y: number) {
  const bitmap = await global.drawSnapshot(new DOMRect(x, y, 1, 1), 1, "rgb(255, 0, 255)");
  const canvas = document.createElementNS(
    "http://www.w3.org/1999/xhtml",
    "canvas",
  ) as HTMLCanvasElement;
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext("2d") as CanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * The print dialog over a tab (engine/toolkit/components/printing/content/printUtils.js) and the
 * window of its settings browser (print.js), which holds the preview's <browser>.
 */
type PrintDialog = SubDialog & {
  _box: Element;
  _dialogReady: Promise<void>;
  _closingPromise: Promise<void>;
  close(): void;
};
type PrintWindow = Window & {
  _initialized: Promise<void>;
  PrintEventHandler: { printPreviewEl: { lastPreviewBrowser: MozBrowser | null } };
};

add_task(async function print_preview_is_on_the_theme_background() {
  await BrowserTestUtils.withNewTab(PLAIN, async (browser) => {
    const label = "Print preview";
    // engine/toolkit/components/printing/tests/head.js (PrintHelper): the print dialog is the
    // tab's dialog that holds the settings browser, and its window shows the preview.
    const manager = (
      gBrowser.getTabDialogBox(browser) as unknown as { getTabDialogManager(): unknown }
    ).getTabDialogManager() as { _dialogs: PrintDialog[] };
    (document.getElementById("cmd_print") as Element as XULElement).doCommand();
    const dialog = (await TestUtils.waitForCondition(
      () => manager._dialogs.find((d) => d._box.querySelector(".printSettingsBrowser")),
      "the print dialog opens",
    )) as PrintDialog;
    await dialog._dialogReady;
    const win = dialog._frame.contentWindow as unknown as PrintWindow;
    await win._initialized;
    const preview = (await TestUtils.waitForCondition(
      () => win.PrintEventHandler.printPreviewEl.lastPreviewBrowser,
      "the preview is shown",
    )) as MozBrowser;
    try {
      const global = preview.browsingContext?.currentWindowGlobal as WindowGlobalParent;
      // Left of the paper, which the preview centres: the page sequence, where Firefox paints a
      // grey gradient (ua.css, ::-moz-page-sequence).
      Assert.equal(
        await pixel(global, 4, Math.round(preview.clientHeight / 2)),
        rgb(token("--vimma-bg")),
        `${label}: the area around the paper is --vimma-bg`,
      );
      // Behind the preview while it renders (printPreview.css, .previewStack).
      Assert.equal(
        style(dialog._box.querySelector(".previewStack") as Element).backgroundColor,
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
