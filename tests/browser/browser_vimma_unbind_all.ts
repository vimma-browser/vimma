/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/unbind-all.md

"use strict";

/* global focusContent, waitUntil, runCommandLine, vimmaStateOf -- from head.js */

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

/** A long page, for keys that scroll. */
const LONG =
  getRootDirectory(gTestPath).replace("chrome://mochitests/content", "https://example.com") +
  "file_vimma_insert_scroll.html";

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

/** Writes `text` and waits until the keymap in force is the one it makes. */
async function loadConfig(text: string, loaded: () => boolean) {
  await writeConfig(text);
  await waitUntil(() => loaded() && ConfigHost.errors.length === 0, "the file loads");
}

const pageY = (browser: XULBrowserElement) =>
  SpecialPowers.spawn(browser, [], () => content.scrollY);

/** The page's scroll position once it is past `above` and the same on two reads in a row. */
async function settled(browser: XULBrowserElement, above: number) {
  let last = -1;
  await waitUntil(async () => {
    const y = await pageY(browser);
    const still = y > above && y === last;
    last = y;
    return still;
  }, `the page scrolls past ${above} and stops`);
  return last;
}

// Behaviours 1, 3 and 4: with every default off, a default key does nothing, the file's own key
// runs, and each way out still works.
add_task(async function with_all_true_only_the_files_keys_and_the_ways_out_work() {
  await loadConfig(
    `[unbind]\nall = true\n\n[modal.normal]\nn = "scroll.down"`,
    () =>
      !VimmaHost.baseKeymap()
        .sequences("normal")
        .some((s) => s.seq === "j"),
  );
  await BrowserTestUtils.withNewTab(LONG, async (browser) => {
    await focusContent(browser);
    const state = vimmaStateOf(window);
    await waitUntil(() => VimmaHost._mode(state) === "normal", "normal mode");
    // One n's step, then j and n: a j that scrolled would make that three steps.
    EventUtils.synthesizeKey("n");
    const step = await settled(browser, 0);
    EventUtils.synthesizeKey("j");
    EventUtils.synthesizeKey("n");
    const after = await settled(browser, step);
    Assert.less(after, step * 2.5, "j, a default key, scrolled nothing; n, the file's, did");

    // Esc leaves insert mode. The field is at the top of the page.
    await SpecialPowers.spawn(browser, [], () => content.scrollTo(0, 0));
    await BrowserTestUtils.synthesizeMouseAtCenter("#text", {}, browser);
    await waitUntil(() => VimmaHost.status(window).mode === "insert", "a click: insert mode");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => VimmaHost.status(window).mode === "normal", "Esc leaves it");

    // : opens the command line, and Esc closes it.
    EventUtils.synthesizeKey(":", { shiftKey: true });
    await waitUntil(() => VimmaHost._mode(state) === "command", ": opens the command line");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => VimmaHost._mode(state) === "normal", "Esc closes it");

    // ctrl+b ? opens the key list, which says the defaults are off and marks the kept keys.
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("?", { shiftKey: true });
    const dialog = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
    await waitUntil(() => dialog()?.open, "ctrl+b ? opens the key list");
    const help = dialog() as HTMLDialogElement;
    Assert.equal(
      help.querySelector(".vimma-help-defaults-off")?.textContent,
      "default keys are off ([unbind] all)",
      "the line under the legend says the defaults are off",
    );
    const row = (name: string) => help.querySelector(`[data-action="${name}"]`);
    const keys = (name: string) => row(name)?.querySelector(".vimma-help-keys")?.textContent;
    const star = (name: string) => row(name)?.querySelector(".vimma-help-override")?.textContent;
    Assert.equal(keys("command_line"), ": (kept)", "the kept : is marked");
    Assert.equal(keys("scroll_down"), "n", "scroll_down has only the file's key");
    Assert.equal(star("scroll_down"), "*", "and is starred, as the file wrote its keys");
    Assert.equal(keys("new_tab"), "(unbound)", "a default without a key is unbound");
    Assert.equal(star("new_tab"), "", "and is not starred");
    Assert.equal(
      (help.querySelector("input") as HTMLInputElement).placeholder,
      "Esc to close",
      "the filter names no unbound key",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !dialog()?.open, "Esc closes the key list");
  });
});

// Behaviour 8: ctrl+t, a Firefox key Vimma binds by default, does nothing under all, and opens a
// tab once [keys] binds it.
add_task(async function ctrl_t_does_nothing_under_all_and_opens_a_tab_once_bound() {
  await loadConfig(
    `[unbind]\nall = true`,
    () =>
      !VimmaHost.baseKeymap()
        .sequences("normal")
        .some((s) => s.seq === "ctrl+t"),
  );
  await BrowserTestUtils.withNewTab(PAGE, async (browser) => {
    await focusContent(browser);
    const tabs = gBrowser.tabs.length;
    EventUtils.synthesizeKey("t", { ctrlKey: true });
    // A tab ctrl+t opened would be there by the time : opens the command line after it.
    EventUtils.synthesizeKey(":", { shiftKey: true });
    const state = vimmaStateOf(window);
    await waitUntil(() => VimmaHost._mode(state) === "command", "the command line opens");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => VimmaHost._mode(state) === "normal", "and closes");
    Assert.equal(gBrowser.tabs.length, tabs, "ctrl+t opened no tab");

    await loadConfig(`[unbind]\nall = true\n\n[keys]\nnew_tab = ["ctrl+t"]`, () =>
      VimmaHost.baseKeymap()
        .sequences("normal")
        .some((s) => s.seq === "ctrl+t"),
    );
    await focusContent(browser);
    const opened = BrowserTestUtils.waitForNewTab(gBrowser);
    EventUtils.synthesizeKey("t", { ctrlKey: true });
    BrowserTestUtils.removeTab(await opened);
  });
});

// Behaviour 11: the side panel's footer names only keys in force.
add_task(async function the_side_panels_footer_names_no_key_that_is_unbound() {
  await loadConfig(`[unbind]\nall = true\n\n[modal.panel]\nn = "panel.down"\ne = "panel.up"`, () =>
    VimmaHost.baseKeymap()
      .sequences("panel")
      .some((s) => s.seq === "n"),
  );
  await BrowserTestUtils.withNewTab(PAGE, async () => {
    await runCommandLine("sidebar");
    const panel = () => document.getElementById("vimma-panel");
    await waitUntil(() => panel() && !panel()?.hidden, ":sidebar opens the side panel");
    Assert.equal(
      panel()?.querySelector(".vimma-panel-hint")?.textContent,
      "n/e move, 4n · Esc close",
      "the footer names the file's keys and the kept Esc",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => panel()?.hidden, "Esc closes it");
  });
  await IOUtils.remove(file, { ignoreAbsent: true });
  await ConfigHost.reload();
});
