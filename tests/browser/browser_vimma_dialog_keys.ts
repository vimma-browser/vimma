/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/firefox-dialogs.md. Firefox's dialogs over a tab or over the window ("Leave
// page?", a page's alert, confirm and prompt) are answered as Vimma's other browser questions
// are: `y` runs the main button, `n` the button Esc runs (the safe choice: "Stay on page"), with
// the permission prompt's guards (armed after security.notification_enable_delay with no key in
// between, never from the dialog's own text fields). A line inside the dialog names the keys
// once they count; a dialog with a text field names Enter and Esc instead.

"use strict";

/* global waitUntil -- from head.js */

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const LEAVE = ROOT + "file_vimma_leave_page.html";
const PAGE = "https://example.com/";
const DELAY = 400;
const LINE_CLASS = "vimma-prompt-keys";

/** The next commonDialog's window, once Firefox has built it (CommonDialog.onLoad). */
const nextDialog = () => TestUtils.topicObserved("common-dialog-loaded").then(([w]) => w);

/** @param w a commonDialog window */
const line = (w: Window) => w.document.querySelector(`.${LINE_CLASS}`);
/**
 * The line says `text` and shows: armed, and visible.
 */
const lineShows = (w: Window, text: string) => {
  const el = line(w);
  return (
    el?.textContent === text &&
    el.hasAttribute("armed") &&
    w.getComputedStyle(el).visibility === "visible"
  );
};
/**
 * The line is there, keeping its place, but hidden while the keys wait.
 */
const lineWaits = (w: Window) => {
  const el = line(w);
  return !!el && !el.hasAttribute("armed") && w.getComputedStyle(el).visibility === "hidden";
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const gone = (w: Window) =>
  waitUntil(() => w.closed || !w.document?.documentElement, "the dialog closed");

const press = (key: string, w: Window) => EventUtils.synthesizeKey(key, {}, w);

/**
 * Closes `tab` as the user would, asking its page first. Firefox asks in a nested event loop
 * (browser-custom-element.mjs, permitUnload), so the close runs on its own turn.
 */
const closeTab = (tab: MozTabbrowserTab) => setTimeout(() => gBrowser.removeTab(tab), 0);

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.require_user_interaction_for_beforeunload", false],
      // The test profile turns the delay off; the keys' wait is under test.
      ["security.notification_enable_delay", DELAY],
    ],
  });
});

add_task(async function leave_page_n_stays_y_leaves() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, LEAVE);
  let shown = nextDialog();
  closeTab(tab);
  let w = await shown;
  Assert.ok(lineWaits(w), "the keys line waits, hidden, while the dialog is not armed");
  await waitUntil(() => lineShows(w, "y leave page · n stay on page"), "the line names the keys");

  press("n", w);
  await gone(w);
  await wait(100);
  Assert.ok(tab.isConnected && !tab.closing, "n stays on the page");

  shown = nextDialog();
  closeTab(tab);
  w = await shown;
  press("y", w);
  await wait(50);
  Assert.ok(!w.closed && tab.isConnected, "y before the dialog is armed does not leave");
  // A key typed on through the dialog starts the wait again.
  await wait(DELAY - 150);
  press("j", w);
  await wait(250);
  press("y", w);
  await wait(50);
  Assert.ok(!w.closed && tab.isConnected, "a key typed on through it restarts the wait");
  await waitUntil(() => lineShows(w, "y leave page · n stay on page"), "armed again");
  const closed = BrowserTestUtils.waitForEvent(tab, "TabClose");
  press("y", w);
  await closed;
  Assert.ok(true, "y leaves the page");
});

/**
 * A page's confirm(), alert() or prompt() over the selected tab; resolves with its result.
 */
async function pageDialog(kind: "confirm" | "alert" | "prompt") {
  const browser = gBrowser.selectedBrowser;
  const shown = nextDialog();
  const result = SpecialPowers.spawn(browser, [kind], (k) =>
    k === "prompt" ? content.prompt("Name?", "") : content[k](`${k}?`),
  );
  return { w: await shown, result };
}

add_task(async function confirm_and_alert() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);

  let { w, result } = await pageDialog("confirm");
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "confirm names y and n");
  press("y", w);
  Assert.equal(await result, true, "y accepts a confirm");

  ({ w, result } = await pageDialog("confirm"));
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "armed");
  press("n", w);
  Assert.equal(await result, false, "n cancels a confirm");

  ({ w, result } = await pageDialog("alert"));
  await waitUntil(() => lineShows(w, "y ok"), "an alert names only y");
  press("y", w);
  await result;
  Assert.ok(true, "y closes an alert");

  BrowserTestUtils.removeTab(tab);
});

add_task(async function prompt_field_types() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const { w, result } = await pageDialog("prompt");
  await waitUntil(() => lineShows(w, "Enter ok · Esc cancel"), "a prompt names Enter and Esc");
  press("y", w);
  press("n", w);
  await wait(50);
  Assert.ok(!w.closed, "y and n type into the field");
  EventUtils.synthesizeKey("KEY_Enter", {}, w);
  Assert.equal(await result, "yn", "the letters went into the field");
  BrowserTestUtils.removeTab(tab);
});

// A dialog over the `:` line (issue #1304). The line stays open behind the dialog, as the `/`
// prompt does: the dialog's keys stay its own (Esc cancels it, not the line), and once it is
// answered focus is back on the line with what was typed, in command mode.

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const cmdline = () => document.getElementById("vimma-cmdline") as HTMLElement | null;
const cmdInput = () => document.getElementById("vimma-cmdline-input") as HTMLInputElement;
const lineOpen = () => !!cmdline() && !(cmdline() as HTMLElement).hidden;
const mode = () => VimmaHost.status(window).mode;

/**
 * Opens a tab on `url`, focuses its page (normal mode), then opens the `:` line and types `tab`.
 */
async function typeOnTheLine(url: string) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await SimpleTest.promiseFocus(tab.linkedBrowser);
  await waitUntil(() => mode() === "normal", "the page is in normal mode");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  Assert.ok(lineOpen(), ": opens the command line");
  EventUtils.sendString("tab");
  return tab;
}

/**
 * The dialog `w` was answered: focus comes back to the line, still open with `tab` on it, in
 * command mode; then Esc, j and : work as in normal mode.
 */
async function backOnTheLine(tab: MozTabbrowserTab) {
  await waitUntil(() => document.activeElement === cmdInput(), "focus is back on the line");
  Assert.ok(lineOpen(), "the line is still open");
  Assert.equal(cmdInput().value, "tab", "with what was typed on it");
  Assert.equal(mode(), "command", "in command mode");

  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(!lineOpen(), "Esc closes the line");
  await normalKeysWork(tab);
}

/**
 * Focus is on `tab`'s page in normal mode, where j scrolls and : opens the line.
 */
async function normalKeysWork(tab: MozTabbrowserTab) {
  await waitUntil(() => document.activeElement === tab.linkedBrowser, "focus is back on the page");
  Assert.equal(mode(), "normal", "normal mode");

  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.body.style.height = "5000px";
  });
  EventUtils.synthesizeKey("j");
  await TestUtils.waitForCondition(
    () => SpecialPowers.spawn(tab.linkedBrowser, [], () => content.scrollY > 0),
    "j scrolls the page",
  );
  EventUtils.synthesizeKey(":", { shiftKey: true });
  Assert.ok(lineOpen(), ": opens the line again");
  Assert.equal(mode(), "command", "in command mode");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.ok(!lineOpen(), "and Esc closes it");
}

add_task(async function alert_over_the_command_line() {
  const tab = await typeOnTheLine(PAGE);
  const shown = nextDialog();
  // The page's own timer, as a page that alerts while the user types.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.setTimeout(() => content.alert("alert?"), 0);
  });
  const w = await shown;
  await waitUntil(() => w.document.hasFocus(), "the alert has focus");
  Assert.notEqual(mode(), "command", "not command mode while the alert has focus");
  await waitUntil(() => lineShows(w, "y ok"), "the alert's keys count");
  EventUtils.synthesizeKey("KEY_Enter", {}, w);
  await gone(w);
  await backOnTheLine(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function confirm_over_the_command_line_takes_y_and_esc() {
  const tab = await typeOnTheLine(PAGE);
  for (const [key, answer] of [
    ["y", true],
    ["KEY_Escape", false],
  ] as const) {
    const shown = nextDialog();
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      content.setTimeout(() => {
        content.wrappedJSObject.answer = content.confirm("confirm?");
      }, 0);
    });
    const w = await shown;
    await waitUntil(() => lineShows(w, "y ok · n cancel"), "the confirm's keys count");
    EventUtils.synthesizeKey(key, {}, w);
    await gone(w);
    Assert.equal(
      await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.wrappedJSObject.answer),
      answer,
      `${key} answers the confirm, not the line`,
    );
    await waitUntil(() => document.activeElement === cmdInput(), "focus is back on the line");
    Assert.equal(cmdInput().value, "tab", "with what was typed on it");
  }
  await backOnTheLine(tab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function a_tab_switch_under_the_dialog_closes_the_line_and_leaves_normal_mode() {
  const other = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const tab = await typeOnTheLine(PAGE);
  const shown = nextDialog();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.setTimeout(() => content.alert("alert?"), 0);
  });
  const w = await shown;
  await waitUntil(() => w.document.hasFocus(), "the alert has focus");
  await BrowserTestUtils.switchTab(gBrowser, other);
  Assert.ok(!lineOpen(), "a tab switch closes the line");
  await BrowserTestUtils.switchTab(gBrowser, tab);
  await waitUntil(() => w.document.hasFocus(), "the alert has focus again");
  await waitUntil(() => lineShows(w, "y ok"), "the alert's keys count");
  press("y", w);
  await gone(w);
  // Firefox gives focus back to the line's input it had before, hidden now.
  await normalKeysWork(tab);
  BrowserTestUtils.removeTab(other);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function focus_moving_on_from_the_dialog_closes_the_line() {
  const tab = await typeOnTheLine(PAGE);
  const shown = nextDialog();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.setTimeout(() => content.alert("alert?"), 0);
  });
  const w = await shown;
  await waitUntil(() => w.document.hasFocus(), "the alert has focus");
  Assert.ok(lineOpen(), "the line stays open behind the alert");
  gURLBar.focus();
  await waitUntil(() => !lineOpen(), "focus moving on to the address bar closes the line");
  // The keys go to the address bar now: OK as a click would.
  w.document.getElementById("commonDialog").getButton("accept").click();
  await gone(w);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function leave_page_over_the_command_line() {
  const tab = await typeOnTheLine(LEAVE);
  const shown = nextDialog();
  closeTab(tab);
  const w = await shown;
  await waitUntil(() => lineShows(w, "y leave page · n stay on page"), "the keys count");
  press("n", w);
  await gone(w);
  Assert.ok(tab.isConnected && !tab.closing, "n stays on the page");
  await backOnTheLine(tab);
  const closed = BrowserTestUtils.waitForEvent(tab, "TabClose");
  gBrowser.removeTab(tab, { skipPermitUnload: true });
  await closed;
});

add_task(async function window_dialog() {
  // Firefox's own questions over the window (gDialogBox), such as the caret browsing one.
  for (const [key, expected] of [
    ["n", false],
    ["y", true],
  ] as [string, boolean][]) {
    const shown = nextDialog();
    let answer: boolean | undefined;
    // Services.prompt.confirm spins a nested event loop until the dialog closes.
    setTimeout(() => (answer = Services.prompt.confirm(window, "Vimma", "Turn it on?")), 0);
    const w = await shown;
    await waitUntil(() => lineShows(w, "y ok · n cancel"), "a window dialog names the keys");
    press(key, w);
    await waitUntil(() => answer !== undefined, "the dialog answered");
    Assert.equal(answer, expected, `${key} answers the window's dialog`);
  }
});

// A dialog opened from the hidden toolbar's address bar (#1387 re-review L2): SubDialog gives
// focus back to the field directly, which the collapsed bar refuses, so Vimma gives it back
// through gURLBar.focus(), which reveals the minimal bar, instead of to the page.
add_task(async function a_dialog_closed_gives_focus_back_to_the_hidden_address_bar() {
  Assert.ok(
    Services.prefs.getBoolPref("vimma.ui.toolbar.hidden", false),
    "the toolbar is hidden by default",
  );
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the address bar has focus");
  const shown = nextDialog();
  let answer: boolean | undefined;
  setTimeout(() => (answer = Services.prompt.confirm(window, "Vimma", "Turn it on?")), 0);
  const w = await shown;
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "a window dialog names the keys");
  press("n", w);
  await waitUntil(() => answer !== undefined, "the dialog answered");
  await waitUntil(() => gURLBar.focused, "the address bar has focus again");
  Assert.ok(
    gURLBar.inputField.checkVisibility({ visibilityProperty: true }),
    "in the minimal bar, visible",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  gBrowser.selectedBrowser.focus();
});

// Firefox gives focus back from the window-modal <dialog>'s close (gDialogBox.open, after the
// dialog's frame unloads), some time after SubDialog's `dialogclose`; until then the rest of the
// window is inert and refuses focus. On a slow runner (#1423, macOS) that close came after the
// address bar's reveal had already settled back to hidden, and focus was lost.
add_task(async function a_window_dialog_slow_to_close_gives_focus_back_to_the_hidden_address_bar() {
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the address bar has focus");
  const shown = nextDialog();
  let answer: boolean | undefined;
  setTimeout(() => (answer = Services.prompt.confirm(window, "Vimma", "Turn it on?")), 0);
  const w = await shown;
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "a window dialog names the keys");
  const modal = document.getElementById("window-modal-dialog") as HTMLDialogElement;
  modal.close = () => setTimeout(() => HTMLDialogElement.prototype.close.call(modal), 200);
  try {
    press("n", w);
    await waitUntil(() => answer !== undefined, "the dialog answered");
  } finally {
    // @ts-expect-error -- drops the own property, back to HTMLDialogElement.prototype.close
    delete modal.close;
  }
  await waitUntil(() => gURLBar.focused, "the address bar has focus again");
  Assert.ok(
    gURLBar.inputField.checkVisibility({ visibilityProperty: true }),
    "in the minimal bar, visible",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  gBrowser.selectedBrowser.focus();
});

// A caller that asks again as soon as its first window dialog is answered (the caret browsing
// question came twice for one F7 sent over the control socket) opens the second before Vimma
// has looked at the focus, with the first dialog's elements as what had focus before it: focus
// goes back to the address bar the first one was opened from once the second is answered too.
add_task(async function a_window_dialog_asked_again_gives_focus_back_to_the_address_bar() {
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the address bar has focus");
  const answers: (boolean | undefined)[] = [];
  let shown = nextDialog();
  setTimeout(() => {
    answers[0] = Services.prompt.confirm(window, "Vimma", "First?");
    answers[1] = Services.prompt.confirm(window, "Vimma", "Second?");
  }, 0);
  const first = await shown;
  await waitUntil(() => lineShows(first, "y ok · n cancel"), "the first dialog names the keys");
  shown = nextDialog();
  press("n", first);
  const second = await shown;
  await waitUntil(() => lineShows(second, "y ok · n cancel"), "the second dialog names the keys");
  press("n", second);
  await waitUntil(() => answers[1] !== undefined, "both dialogs answered");
  await waitUntil(() => gURLBar.focused, "the address bar has focus again");
  Assert.ok(
    gURLBar.inputField.checkVisibility({ visibilityProperty: true }),
    "in the minimal bar, visible",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  gBrowser.selectedBrowser.focus();
});

// The window may not be the active one when its dialog closes (another window in front, or the
// window manager slow to give the activation back, as on a loaded macOS runner): the address bar
// still has the focus once the window is in front again (#1423).
add_task(async function a_dialog_closed_behind_another_window_gives_the_address_bar_focus_later() {
  gURLBar.focus();
  await waitUntil(() => gURLBar.focused, "the address bar has focus");
  const shown = nextDialog();
  let answer: boolean | undefined;
  setTimeout(() => (answer = Services.prompt.confirm(window, "Vimma", "Turn it on?")), 0);
  const w = await shown;
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "a window dialog names the keys");
  const other = await BrowserTestUtils.openNewBrowserWindow();
  await SimpleTest.promiseFocus(other);
  Assert.ok(!document.hasFocus(), "another window is in front");
  w.document.getElementById("commonDialog").getButton("cancel").click();
  await waitUntil(() => answer !== undefined, "the dialog answered");
  await BrowserTestUtils.closeWindow(other);
  await SimpleTest.promiseFocus(window);
  await waitUntil(() => gURLBar.focused, "the address bar has focus once the window is in front");
  Assert.ok(
    gURLBar.inputField.checkVisibility({ visibilityProperty: true }),
    "in the minimal bar, visible",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  gBrowser.selectedBrowser.focus();
});

// The external protocol questions (permissionDialog.xhtml, "Allow this site to open the link
// with ...?", and appChooser.xhtml, the application list) open in the tab's SubDialog as the
// page's dialogs do, and take the same keys: `y` opens the link, `n` cancels.
const SCHEME = "vimmatest";
const HANDLED = "https://example.org/";
const PERMISSION_DIALOG = "chrome://mozapps/content/handling/permissionDialog.xhtml";
const APP_CHOOSER = "chrome://mozapps/content/handling/appChooser.xhtml";

/**
 * A web handler for SCHEME, as a user who picked one has; removed when the test ends.
 */
function storeHandler({ alwaysAsk }: { alwaysAsk: boolean }) {
  const handlers = Cc["@mozilla.org/uriloader/handler-service;1"].getService(Ci.nsIHandlerService);
  const info = Cc["@mozilla.org/uriloader/external-protocol-service;1"]
    .getService(Ci.nsIExternalProtocolService)
    .getProtocolHandlerInfo(SCHEME);
  const web = Cc["@mozilla.org/uriloader/web-handler-app;1"].createInstance(Ci.nsIWebHandlerApp);
  web.name = "Vimma test handler";
  web.uriTemplate = HANDLED + "?url=%s";
  info.possibleApplicationHandlers.appendElement(web);
  info.preferredApplicationHandler = web;
  info.preferredAction = Ci.nsIHandlerInfo.useHelperApp;
  info.alwaysAskBeforeHandling = alwaysAsk;
  handlers.store(info);
  registerCleanupFunction(() => handlers.remove(info));
}

/**
 * The next SubDialog of the window that loads `url`, once SubDialog has shown it.
 */
async function nextSubDialog(url: string) {
  const e = await BrowserTestUtils.waitForEvent(
    document.documentElement as Element,
    "dialogopen",
    true,
    (ev: CustomEvent<{ dialog: SubDialog }>) => ev.detail.dialog?._openedURL === url,
  );
  // The dialog has loaded (SubDialog fires dialogopen from its frame's load), so its frame, a
  // parent-process browser, has a window.
  return e.detail.dialog._frame.contentWindow as Window;
}

/**
 * The page follows a SCHEME link, as a click on one does.
 */
function followLink(browser: MozTabBrowser) {
  return SpecialPowers.spawn(browser, [SCHEME], (s) => {
    const a = content.document.createElement("a");
    a.href = `${s}://x`;
    content.document.body.append(a);
    a.click();
  });
}

/**
 * The dialog's OK button is enabled. Its <dialog> is a XUL one, which querySelector types as an
 * HTML element.
 */
const acceptEnabled = (w: Window) => {
  const dialog = w.document.querySelector("dialog") as Element as MozDialogElement;
  return !dialog.getButton("accept").disabled;
};

add_task(async function protocol_permission_n_cancels_y_opens() {
  storeHandler({ alwaysAsk: false });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const browser = tab.linkedBrowser;

  let shown = nextSubDialog(PERMISSION_DIALOG);
  await followLink(browser);
  let w = await shown;
  Assert.ok(lineWaits(w), "the keys line waits while the question is not armed");
  await waitUntil(() => lineShows(w, "y open link · n cancel"), "the line names the keys");
  // The "always allow" checkbox is no text field: the keys answer from it.
  (w.document.getElementById("remember") as HTMLInputElement).focus();
  press("n", w);
  await gone(w);
  await wait(100);
  Assert.equal(browser.currentURI.spec, PAGE, "n leaves the link unopened");

  shown = nextSubDialog(PERMISSION_DIALOG);
  await followLink(browser);
  w = await shown;
  press("y", w);
  await wait(50);
  Assert.ok(!w.closed && w.document.documentElement, "y before the question is armed waits");
  await waitUntil(() => lineShows(w, "y open link · n cancel") && acceptEnabled(w), "armed");
  const opened = BrowserTestUtils.browserLoaded(browser, false, (url) => url.startsWith(HANDLED));
  press("y", w);
  await opened;
  Assert.ok(true, "y opens the link with the handler");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function protocol_app_chooser() {
  storeHandler({ alwaysAsk: true });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const browser = tab.linkedBrowser;
  // A site already allowed to open the scheme goes straight to the application list. The
  // page's own principal: a workspace's tab carries its container in it.
  const principal = browser.contentPrincipal;
  const key = `open-protocol-handler^${SCHEME}`;
  Services.perms.addFromPrincipal(principal, key, Services.perms.ALLOW_ACTION);
  registerCleanupFunction(() => Services.perms.removeFromPrincipal(principal, key));

  let shown = nextSubDialog(APP_CHOOSER);
  await followLink(browser);
  let w = await shown;
  await waitUntil(() => lineShows(w, "y open link · n cancel"), "the list names the keys");
  press("n", w);
  await gone(w);
  await wait(100);
  Assert.equal(browser.currentURI.spec, PAGE, "n leaves the link unopened");

  shown = nextSubDialog(APP_CHOOSER);
  await followLink(browser);
  w = await shown;
  await waitUntil(() => lineShows(w, "y open link · n cancel") && acceptEnabled(w), "armed");
  const opened = BrowserTestUtils.browserLoaded(browser, false, (url) => url.startsWith(HANDLED));
  press("y", w);
  await opened;
  Assert.ok(true, "y opens the link with the chosen application");
  BrowserTestUtils.removeTab(tab);
});

// The download question (unknownContentType.xhtml, "What should Firefox do with this file?") is a
// window of its own, opened over the browser window, and takes the same keys: `y` presses OK
// (open or save, as picked), `n` cancels the download.
const DOWNLOAD_DIALOG = "chrome://mozapps/content/downloads/unknownContentType.xhtml";

/**
 * A download launcher that only records what the question asks of it, so that no file is saved
 * and no application started (the shape uriloader/exthandler's tests mock).
 */
function mockLauncher() {
  const mime = Cc["@mozilla.org/mime;1"]
    .getService(Ci.nsIMIMEService)
    .getFromTypeAndExtension("text/x-vimma-test", null);
  mime.alwaysAskBeforeHandling = true;
  mime.preferredAction = Ci.nsIHandlerInfo.saveToDisk;
  mime.appendExtension("vimmatest");
  registerCleanupFunction(() => {
    const handlers = Cc["@mozilla.org/uriloader/handler-service;1"].getService(
      Ci.nsIHandlerService,
    );
    if (handlers.exists(mime)) handlers.remove(mime);
  });
  const calls: string[] = [];
  const launcher = {
    MIMEInfo: mime,
    source: Services.io.newURI("https://example.com/report.vimmatest"),
    suggestedFileName: "report.vimmatest",
    targetFileIsExecutable: false,
    contentLength: 42,
    targetFile: null,
    timeDownloadStarted: Date.now() * 1000,
    cancel: () => calls.push("cancel"),
    promptForSaveDestination: () => calls.push("save"),
    setDownloadToLaunch: () => calls.push("open"),
    launchLocalFile: () => calls.push("open"),
    setWebProgressListener() {},
    saveDestinationAvailable() {},
    QueryInterface: ChromeUtils.generateQI(["nsICancelable", "nsIHelperAppLauncher"]),
  };
  return { launcher, calls };
}

/**
 * Shows the download question for `launcher` over this window; resolves with its window.
 */
async function downloadDialog(launcher: ReturnType<typeof mockLauncher>["launcher"]) {
  const opened = BrowserTestUtils.domWindowOpenedAndLoaded(
    null,
    (w) => w.document.documentURI === DOWNLOAD_DIALOG,
  );
  Cc["@mozilla.org/helperapplauncherdialog;1"]
    .createInstance(Ci.nsIHelperAppLauncherDialog)
    .show(launcher, window, null);
  const w = await opened;
  await SimpleTest.promiseFocus(w);
  return w;
}

add_task(async function download_n_cancels_y_saves() {
  let { launcher, calls } = mockLauncher();
  let w = await downloadDialog(launcher);
  Assert.ok(lineWaits(w), "the keys line waits while the question is not armed");
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "the line names the keys");
  let closed = BrowserTestUtils.windowClosed(w);
  press("n", w);
  await closed;
  Assert.deepEqual(calls, ["cancel"], "n cancels the download");

  ({ launcher, calls } = mockLauncher());
  w = await downloadDialog(launcher);
  press("y", w);
  await wait(50);
  Assert.ok(!w.closed && calls.length === 0, "y before the question is armed waits");
  await waitUntil(() => lineShows(w, "y ok · n cancel") && acceptEnabled(w), "armed");
  // A XUL <radiogroup>, which getElementById types as an HTML element.
  const mode = w.document.getElementById("mode") as Element as MozRadiogroupElement;
  mode.selectedItem = w.document.getElementById("save");
  closed = BrowserTestUtils.windowClosed(w);
  press("y", w);
  await closed;
  await waitUntil(() => calls.includes("save"), "the save runs on its own timer");
  Assert.ok(!calls.includes("cancel"), "y saves the file");
});

add_task(async function download_y_waits_for_firefoxs_ok_button() {
  // Firefox keeps OK disabled until the window has had focus for this long (EnableDelayHelper).
  await SpecialPowers.pushPrefEnv({ set: [["security.dialog_enable_delay", 60000]] });
  const { launcher, calls } = mockLauncher();
  const w = await downloadDialog(launcher);
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "Vimma's wait is over");
  Assert.ok(!acceptEnabled(w), "Firefox still keeps OK disabled");
  press("y", w);
  await wait(100);
  Assert.ok(!w.closed && calls.length === 0, "y waits for Firefox's OK button");
  const closed = BrowserTestUtils.windowClosed(w);
  await waitUntil(() => lineShows(w, "y ok · n cancel"), "armed again after the y");
  press("n", w);
  await closed;
  Assert.deepEqual(calls, ["cancel"], "n still cancels");
  await SpecialPowers.popPrefEnv();
});
