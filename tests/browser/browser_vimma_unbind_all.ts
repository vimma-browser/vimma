/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/unbind-all.md

"use strict";

/* global focusContent, waitUntil -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

/** A page with a text field, #box. */
const PAGE =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_find_field.html";

const dir = PathUtils.join(PathUtils.tempDir, `vimma-unbind-all-${Date.now()}`);
const file = PathUtils.join(dir, "config.toml");

/**
 * Writes config.toml. Each write gets a size of its own (a trailing comment), so the poll sees a
 * change even when two writes land in the same millisecond.
 */
let writes = 0;
async function writeConfig(text: string) {
  writes++;
  await IOUtils.writeUTF8(file, `${text}\n${"#".repeat(writes)}\n`);
}

function segText(id: string) {
  return (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)
      ?.textContent ?? null
  );
}

add_task(async function setup() {
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 100],
    ],
  });
  registerCleanupFunction(async () => {
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    // Back to the 2 s poll and the hermetic path before the harness looks for left-over timers.
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
});

// Behaviour 6: a file that removes the last key leaving insert mode is refused at its line, and
// the config in force, whose Esc still leaves insert mode, keeps working.
add_task(async function a_file_that_unbinds_inserts_esc_shows_the_error_and_keeps_the_config() {
  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the valid file loads");
  Assert.deepEqual(ConfigHost.errors, [], "and has no errors");

  await writeConfig(`[keys]\nnew_tab = "prefix+y"\n\n[unbind]\ninsert = ["<Esc>"]`);
  await waitUntil(() => ConfigHost.errors.length > 0, "the file without a way out is refused");
  await waitUntil(
    () => segText("error")?.startsWith("config.toml:5:"),
    "the status bar names the line that unbinds Esc",
  );
  Assert.stringContains(
    segText("error") ?? "",
    "<Esc> is the only key that leaves insert mode; bind normal_mode to another key in" +
      " [modal.insert] first",
    "with the action, the mode and the fix",
  );
  Assert.equal(ConfigHost.config?.keys.new_tab, "prefix+m", "the config in force stays");

  await BrowserTestUtils.withNewTab(PAGE, async (browser) => {
    await focusContent(browser);
    await BrowserTestUtils.synthesizeMouseAtCenter("#box", {}, browser);
    await waitUntil(() => VimmaHost.status(window).mode === "insert", "a click: insert mode");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => VimmaHost.status(window).mode === "normal", "Esc still leaves it");

    // With another key out of insert mode, the same line loads and that key leaves it.
    await writeConfig(`[unbind]\ninsert = ["<Esc>"]\n\n[modal.insert]\n"<C-c>" = "mode.normal"`);
    await waitUntil(() => segText("error") === null, "the fixed file clears the error");
    Assert.deepEqual(ConfigHost.errors, [], "and loads");
    await BrowserTestUtils.synthesizeMouseAtCenter("#box", {}, browser);
    await waitUntil(() => VimmaHost.status(window).mode === "insert", "insert mode again");
    EventUtils.synthesizeKey("c", { ctrlKey: true });
    await waitUntil(() => VimmaHost.status(window).mode === "normal", "ctrl+c leaves it");
  });
  await IOUtils.remove(file, { ignoreAbsent: true });
  await ConfigHost.reload();
  Assert.deepEqual(ConfigHost.errors, [], "no config file: no errors");
});
