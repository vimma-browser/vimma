/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A window's built-in keymap is compiled only when something needs it before config.toml's
// arrives (keymap.ts lazyKeymap): config.toml is normally read before the window's document has
// loaded, and compiling the built-in keymap at the window's start cost about 15 ms before its
// first paint.

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const PLAIN =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_plain.html";
const MAC = { mac: Services.appinfo.OS === "Darwin" };

/**
 * Opens a window as the first one of a start opens, before config.toml is read. `atLoad` runs
 * at its document's DOMContentLoaded, before Vimma's own listeners there (Firefox's keys are
 * turned off then).
 */
async function openBeforeConfig(atLoad?: () => void): Promise<BrowserWindow> {
  const restore = VimmaHost._withoutConfigKeymap();
  const observer = {
    observe(subject: nsISupports, topic: string) {
      if (topic !== "domwindowopened" || !atLoad) return;
      (subject as unknown as Window).addEventListener("DOMContentLoaded", atLoad, {
        capture: true,
        once: true,
      });
    },
  };
  Services.ww.registerNotification(observer);
  try {
    return await BrowserTestUtils.openNewBrowserWindow();
  } finally {
    Services.ww.unregisterNotification(observer);
    restore();
  }
}

/**
 * Whether `key` (as typed) opens the command line on a page of `win`; closes it again. `expect`
 * false waits a second for it, true as long as any other wait.
 */
async function opensCommandLine(win: BrowserWindow, key: string, expect: boolean, options = {}) {
  const tab = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, PLAIN);
  await SimpleTest.promiseFocus(win);
  await SimpleTest.promiseFocus(tab.linkedBrowser);
  await TestUtils.waitForCondition(
    () => win.document.activeElement === tab.linkedBrowser,
    "focus is in the page",
  );
  const state = VimmaHost._state(win) as NonNullable<ReturnType<typeof VimmaHost._state>>;
  EventUtils.synthesizeKey(key, options, win);
  const wait = expect ? [] : [50, 20];
  const open = await TestUtils.waitForCondition(() => state.cmdline.isOpen, "", ...wait).then(
    () => true,
    () => false,
  );
  if (open) {
    EventUtils.synthesizeKey("KEY_Escape", {}, win);
    await TestUtils.waitForCondition(() => !state.cmdline.isOpen, "Esc closes the command line");
  }
  BrowserTestUtils.removeTab(tab);
  return open;
}

/** Firefox's keys a window turned off because Vimma binds their chords. */
const firefoxKeysOff = (win: BrowserWindow) =>
  win.document.querySelectorAll("key[vimma-disabled]").length;

add_task(async function the_keymap_is_compiled_once_when_the_config_comes_first() {
  const saved = VimmaHost.baseKeymap();
  const before = VimmaHost._defaultKeymapCompiles;
  const win = await openBeforeConfig(() => VimmaHost.configure({ keymap: compileKeymap({}, MAC) }));
  try {
    Assert.equal(
      VimmaHost._defaultKeymapCompiles,
      before,
      "the window compiled no built-in keymap of its own",
    );
    Assert.greater(firefoxKeysOff(win), 0, "Firefox's keys on Vimma's chords are off");
    Assert.ok(
      await opensCommandLine(win, ":", true, { shiftKey: true }),
      ": opens the command line",
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    VimmaHost.configure({ keymap: saved });
  }
});

add_task(async function a_key_before_the_config_works_and_the_config_then_replaces_it() {
  const saved = VimmaHost.baseKeymap();
  const before = VimmaHost._defaultKeymapCompiles;
  const win = await openBeforeConfig();
  try {
    Assert.equal(
      VimmaHost._defaultKeymapCompiles,
      before + 1,
      "the built-in keymap was compiled once, for Firefox's keys at the document's load",
    );
    Assert.greater(firefoxKeysOff(win), 0, "Firefox's keys on Vimma's chords are off");
    Assert.ok(
      await opensCommandLine(win, ":", true, { shiftKey: true }),
      "a key before config.toml works: :",
    );
    Assert.ok(!(await opensCommandLine(win, "KEY_F8", false)), "f8 is not bound yet");

    VimmaHost.configure({ keymap: compileKeymap({ keys: { command_line: ["f8"] } }, MAC) });
    Assert.ok(
      await opensCommandLine(win, "KEY_F8", true),
      "config.toml's keymap replaced the built-in one: f8 works",
    );
    Assert.equal(
      VimmaHost._defaultKeymapCompiles,
      before + 1,
      "the built-in keymap was not compiled again",
    );
  } finally {
    await BrowserTestUtils.closeWindow(win);
    VimmaHost.configure({ keymap: saved });
  }
});
