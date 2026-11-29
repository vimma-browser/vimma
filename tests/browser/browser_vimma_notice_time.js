/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #1686, docs/specs/m2-tab-keys.md (Since changed): a notice stays 1.5 s plus 50 ms a
// character, at least 3 s and at most 10 s; an error at least 6 s; `[ui] notice_ms` scales it;
// `:messages` lists the window's last notices with their time. Screen readers still hear each one.

"use strict";

/* global focusContent -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const PAGE = "https://example.com/";
const MESSAGES_ID = "vimma-messages";
const dir = PathUtils.join(PathUtils.tempDir, `vimma-notice-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);
const notice = () =>
  /** @type {NonNullable<ReturnType<typeof VimmaHost._state>>} */ (VimmaHost._state(window)).notice;
const toastOpen = () => !!document.getElementById("vimma-notice")?.matches(":popover-open");
const messages = () =>
  /** @type {HTMLDialogElement | null} */ (document.getElementById(MESSAGES_ID));
const rows = () =>
  [...(messages()?.querySelectorAll("[role=option]") ?? [])].map((r) =>
    [...r.children].map((c) => c.textContent),
  );
/** @param {number} ms */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

registerCleanupFunction(async () => {
  if (messages()?.open) EventUtils.synthesizeKey("KEY_Escape");
  notice().hide();
  await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
});

async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "normal mode");
  return tab;
}

/** @param {string} line */
async function runCommand(line) {
  await focusContent(gBrowser.selectedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString(line);
  EventUtils.synthesizeKey("KEY_Enter");
}

add_task(async function a_notice_stays_long_enough_to_read() {
  const tab = await openPage();
  const polite = () => document.getElementById("vimma-notice-live")?.textContent;
  const alert = () => document.getElementById("vimma-notice-alert")?.textContent;

  notice().show("tab 3");
  Assert.equal(notice().ms, 3000, "a short notice: at least 3 s");
  await wait(2000);
  Assert.ok(toastOpen(), "still shown after 2 s, where it went at 1.5 s");
  await until(() => !toastOpen(), "gone after its 3 s");
  await until(() => polite() === "tab 3", "the polite region said it");

  const long = `${"a sentence long enough to need reading time ".repeat(3)}`.trim();
  notice().show(long);
  Assert.equal(notice().ms, 1500 + 50 * long.length, "1.5 s plus 50 ms a character");
  await until(() => polite() === long, "said politely");

  notice().show("x".repeat(400));
  Assert.equal(notice().ms, 10000, "at most 10 s");

  notice().show("blocked: javascript:void(0)", { error: true });
  Assert.equal(notice().ms, 6000, "an error: at least 6 s");
  await until(() => alert() === "blocked: javascript:void(0)", "said assertively");

  notice().show("update ready", { ms: 20000 });
  Assert.equal(notice().ms, 20000, "a longer explicit time is kept");
  notice().show("update ready", { ms: 500 });
  Assert.equal(notice().ms, 3000, "a shorter one is not");

  notice().show("refused: press q", { error: true, untilKey: true });
  Assert.equal(notice().timer, null, "until the next key: no timer");
  EventUtils.synthesizeKey("KEY_Shift");
  Assert.ok(toastOpen(), "a bare modifier keeps it");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !toastOpen(), "the next key takes it");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function ui_notice_ms_scales_the_times() {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
    ],
  });
  // The defaults come back even when the poll times out, so later tasks see a 1.5 s base.
  try {
    await IOUtils.writeUTF8(configFile, "[ui]\nnotice_ms = 3000\n");
    await until(() => ConfigHost.config?.ui.noticeMs === 3000, "the poll reads the file");
    notice().show("tab 3");
    Assert.equal(notice().ms, 6000, "twice the base: twice the time");
    notice().hide();
  } finally {
    await IOUtils.remove(configFile);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  }
  await until(() => ConfigHost.config?.ui.noticeMs === 1500, "no config: the default");
  notice().show("tab 3");
  Assert.equal(notice().ms, 3000, "back to 3 s");
  notice().hide();
});

add_task(async function messages_lists_the_last_notices_newest_first() {
  const tab = await openPage();
  notice().show("first of two");
  notice().show("second, an error", { error: true });
  await runCommand("messages");
  await until(() => !!messages()?.open, ":messages opens the list");
  const shown = rows();
  const time = /^\d\d:\d\d:\d\d$/;
  Assert.equal(shown[0][1], "second, an error", "newest first");
  Assert.ok(
    shown[0].some((c) => time.test(c ?? "")),
    "with its time",
  );
  Assert.ok(
    shown[0].some((c) => c === "error"),
    "an error says so",
  );
  Assert.equal(shown[1][1], "first of two", "then the one before");
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !messages()?.open, "Esc closes it");
  await until(() => VimmaHost.status(window).mode === "normal", "back in normal mode");
  BrowserTestUtils.removeTab(tab);
});
