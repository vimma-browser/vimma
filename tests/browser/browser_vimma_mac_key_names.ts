/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m0-core-dispatcher.md, Key notation (#2565). The host shows keys as the
// keymap's platform names them: macOS's keymap is installed here on any platform, so the key
// list and the status bar can be checked for cmd and opt on Linux too.

/* global focusContent, waitUntil -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const PAGE = "https://example.com/";
const HELP_ID = "vimma-help";
const MAC = { mac: Services.appinfo.OS === "Darwin" };

const help = () => document.getElementById(HELP_ID) as HTMLDialogElement | null;
const helpShown = () => !!help()?.open && BrowserTestUtils.isVisible(help());

function segText(id: string) {
  return (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)
      ?.textContent ?? null
  );
}

function rowText(name: string) {
  return help()?.querySelector(`[data-action="${name}"]`)?.textContent ?? "";
}

registerCleanupFunction(() => {
  help()?.close();
  VimmaHost.configure({ keymap: compileKeymap({}, MAC) });
});

async function withKeymap(mac: boolean, run: () => Promise<void>) {
  // alt+k starts a sequence: alt+k reaches the keymap as alt+k on Linux, where Option composes
  // nothing.
  VimmaHost.configure({ keymap: compileKeymap({ keys: { reload: ["alt+k r"] } }, { mac }) });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  try {
    await focusContent(tab.linkedBrowser);
    await run();
  } finally {
    help()?.close();
    BrowserTestUtils.removeTab(tab);
  }
}

add_task(async function macos_keymap_shows_cmd_and_opt() {
  await withKeymap(true, async () => {
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await waitUntil(helpShown, "ctrl+b ? opens the key list");
    Assert.stringContains(rowText("focus_urlbar"), "cmd+l", "the address bar's key is cmd+l");
    Assert.stringContains(rowText("select_tab_1"), "cmd+1", "tab 1's key is cmd+1");
    Assert.stringContains(rowText("reload"), "opt+k r", "an alt binding shows with opt");
    Assert.ok(!/\bmeta\+/.test(help()?.textContent ?? ""), "no key in the list says meta");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !helpShown(), "esc closes the key list");

    EventUtils.synthesizeKey("k", { altKey: true });
    await waitUntil(() => segText("pending") === "opt+k", "the bar shows the pending opt+k");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => segText("pending") === null, "esc clears the pending key");
  });
});

add_task(async function linux_keymap_shows_meta_and_alt() {
  await withKeymap(false, async () => {
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await waitUntil(helpShown, "ctrl+b ? opens the key list");
    Assert.stringContains(rowText("select_tab_1"), "alt+1", "tab 1's key is alt+1");
    Assert.stringContains(rowText("reload"), "alt+k r", "an alt binding shows with alt");
    Assert.ok(!/\b(cmd|opt)\+/.test(help()?.textContent ?? ""), "no key says cmd or opt");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !helpShown(), "esc closes the key list");

    EventUtils.synthesizeKey("k", { altKey: true });
    await waitUntil(() => segText("pending") === "alt+k", "the bar shows the pending alt+k");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => segText("pending") === null, "esc clears the pending key");
  });
});
