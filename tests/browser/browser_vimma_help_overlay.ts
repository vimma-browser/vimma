/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m0-help-overlay.md

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey, bindUnbuiltPrefixKey -- from head.js */

"use strict";

// ctrl+b o: a key under the prefix the host has not built (head.js).
bindUnbuiltPrefixKey();

const { DEFAULT_CONFIG, bindingTable, compileKeymap, filterBindings, keyLegend } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/core/index.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { HelpOverlay } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/help-overlay.mjs",
);

const OVERLAY_ID = "vimma-help";
const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);

registerCleanupFunction(() => {
  // If a test fails half-way, do not leave the modal overlay over the next test file.
  overlay()?.close();
  SidebarController.hide();
});

function overlay() {
  return document.getElementById(OVERLAY_ID) as HTMLDialogElement | null;
}

/** The overlay while it is open; a read through a missing one throws, as it did before. */
function shown() {
  return overlay() as HTMLDialogElement;
}

function isShown() {
  const o = overlay();
  return !!o && o.open && BrowserTestUtils.isVisible(o);
}

/** The filter field (help-overlay.mts makes an <input>); null in an overlay without one. */
function filterInput() {
  return shown().querySelector("input");
}

/**
 * A node the test's own lookup found; a read through a missing one throws, as it did before.
 */
function found<T>(node: T | null) {
  return node as T;
}

/**
 * An action's row (help-overlay.mts makes each a <div>).
 */
function rowOf(dialog: Element, name: string) {
  return found(dialog.querySelector(`[data-action="${name}"]`) as HTMLElement | null);
}

/** Action names of the rows a user can see. */
function visibleNames() {
  return [...(shown().querySelectorAll("[data-action]") as NodeListOf<HTMLElement>)]
    .filter((row) => BrowserTestUtils.isVisible(row))
    .map((row) => row.dataset.action);
}

function pressPrefixQuestionMark() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
}

async function openHelp() {
  pressPrefixQuestionMark();
  await TestUtils.waitForCondition(isShown, "help overlay opens on ctrl+b ?");
}

async function closeHelp() {
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !isShown(), "help overlay closes on Esc");
}

/**
 * Like pdfjs/test/head.js waitForPdfJS: resolves once the text layer has rendered.
 */
function loadPdf(browser: XULBrowserElement, url: string) {
  const rendered = BrowserTestUtils.waitForContentEvent(
    browser,
    "textlayerrendered",
    false,
    null,
    true,
  );
  BrowserTestUtils.startLoadingURIString(browser, url);
  return rendered;
}

add_task(async function shows_bindings_over_about_preferences() {
  await BrowserTestUtils.withNewTab("about:preferences", async (browser) => {
    await SimpleTest.promiseFocus(browser.contentWindow);
    await openHelp();
    Assert.ok(visibleNames().includes("new_tab"), "overlay lists new_tab");
    Assert.ok(
      rowOf(shown(), "new_tab").textContent.includes("ctrl+b c"),
      "new_tab row shows its binding",
    );
    await closeHelp();
  });
});

add_task(async function shows_bindings_over_the_pdf_viewer() {
  await BrowserTestUtils.withNewTab("about:blank", async (browser) => {
    await loadPdf(browser, TEST_ROOT + "file_vimma_test.pdf");
    const isPdfJs = await SpecialPowers.spawn(
      browser,
      [],
      () => !!content.document.querySelector("div#viewer"),
    );
    Assert.ok(isPdfJs, "the PDF is open in pdf.js");
    browser.focus();
    await openHelp();
    Assert.ok(visibleNames().includes("new_tab"), "overlay lists new_tab over pdf.js");
    await closeHelp();
  });
});

add_task(async function slash_filters_the_rows() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    EventUtils.synthesizeKey("/");
    // Strict: a window with nothing focused and an overlay without its field are both null.
    Assert.strictEqual(document.activeElement, filterInput(), "/ focuses the filter input");
    EventUtils.sendString("rename");
    Assert.equal(
      found(filterInput()).value,
      "rename",
      "typed text lands in the filter, without the /",
    );

    const expected = filterBindings(bindingTable(compileKeymap()), "rename").map((r) => r.name);
    Assert.ok(expected.includes("rename_tab"), "sanity: rename_tab matches rename");
    Assert.deepEqual(visibleNames(), expected, "only rows matching rename are shown");
    Assert.ok(!visibleNames().includes("new_tab"), "new_tab is filtered out");

    await closeHelp();
    Assert.equal(document.activeElement, browser, "Esc from the filter returns focus to content");
  });
});

// docs/specs/m0-help-overlay.md, "Looking a key up".
add_task(async function a_key_in_the_filter_puts_its_rows_first() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    EventUtils.synthesizeKey("/");
    EventUtils.sendString("p");
    const matches = () => shown().querySelector(".vimma-help-key-matches") as HTMLElement | null;
    Assert.equal(visibleNames()[0], "open_clipboard", "/p lists the row bound to p first");
    Assert.ok(visibleNames().includes("previous_tab"), "rows that only mention p follow");
    const top = found(matches());
    Assert.ok(BrowserTestUtils.isVisible(top), "the key's rows have a section of their own");
    Assert.equal(found(top.querySelector("h2")).textContent, "Bound to p", "it names the key");
    Assert.equal(
      visibleNames().filter((n) => n === "open_clipboard").length,
      1,
      "the row moves to the top rather than showing twice",
    );

    const input = found(filterInput());
    input.value = "";
    EventUtils.sendString("key:p");
    Assert.deepEqual(visibleNames(), ["open_clipboard"], "key:p lists only the rows bound to p");

    input.value = "";
    EventUtils.sendString("key:v");
    const keysOf = (name: string) =>
      found(top.querySelector(`[data-action="${name}"] .vimma-help-keys`)).textContent;
    Assert.equal(keysOf("toggle_selection"), "v [visual]", "a mode's binding shows its mode");
    Assert.equal(keysOf("copy_mode_select"), "v", "the row shows the key it is bound to");
    Assert.ok(
      [...shown().querySelectorAll("section")].every(
        (section) => section === top || !BrowserTestUtils.isVisible(section),
      ),
      "key: shows no other section",
    );

    await closeHelp();
  });
});

add_task(async function a_filter_that_matches_nothing_says_so() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    /** The line the overlay shows when no row is left; null while it has none. */
    const emptyLine = () => shown().querySelector(".vimma-help-empty") as HTMLElement | null;
    Assert.ok(
      !emptyLine() || !BrowserTestUtils.isVisible(emptyLine()),
      "no empty-match line while every row shows",
    );

    EventUtils.synthesizeKey("/");
    EventUtils.sendString("zqxw");
    Assert.deepEqual(visibleNames(), [], "sanity: nothing matches zqxw");
    const line = found(emptyLine());
    Assert.ok(BrowserTestUtils.isVisible(line), "a filter that matches nothing shows a line");
    Assert.equal(
      line.textContent,
      'No binding matches "zqxw" · commands: Esc, then : and Tab',
      "it names the filter and where commands are listed",
    );
    Assert.equal(line.getAttribute("role"), "status", "screen readers hear it");

    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.sendString("rename");
    Assert.ok(visibleNames().length > 0, "sanity: rename matches rows");
    Assert.ok(!BrowserTestUtils.isVisible(line), "the line goes once a row matches again");

    await closeHelp();
  });
});

// docs/specs/recorded-apis.md: recording is found by filtering for "record", and its row is
// listed in every build; a vimma.feature.api_record pref left in a profile by an earlier build
// hides nothing.
add_task(async function the_record_row_is_listed_in_every_build() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    for (const old of [null, false]) {
      if (old !== null) {
        await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.api_record", old]] });
      }
      browser.focus();
      await openHelp();
      EventUtils.synthesizeKey("/");
      EventUtils.sendString("record");
      Assert.ok(
        visibleNames().includes("api_record"),
        `the record row is listed${old === null ? "" : " with the old pref set to false"}`,
      );
      Assert.stringContains(
        found(rowOf(shown(), "api_record").textContent),
        ":api record",
        "the row names the command",
      );
      await closeHelp();
      if (old !== null) await SpecialPowers.popPrefEnv();
    }
  });
});

/**
 * The text of a row's keys column.
 */
function keysOf(dialog: Element, name: string) {
  return found(dialog.querySelector(`[data-action="${name}"] .vimma-help-keys`)).textContent;
}

/**
 * A HelpOverlay's dialog, which open() builds.
 */
function dialogOf(help: InstanceType<typeof HelpOverlay>) {
  return found(help.dialog);
}

add_task(async function rows_show_the_keys_to_press_under_a_legend() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    const legend = shown().querySelector(".vimma-help-key-legend");
    Assert.ok(legend && BrowserTestUtils.isVisible(legend), "a legend heads the overlay");
    Assert.equal(legend.textContent, keyLegend(compileKeymap()), "the legend of the live keymap");
    Assert.equal(
      legend.textContent,
      "prefix = ctrl+b",
      "the prefix; no default binding uses the leader",
    );
    Assert.equal(
      found(shown().querySelector("header")).nextElementSibling,
      legend,
      "the legend comes right under the header",
    );
    Assert.ok(keysOf(shown(), "toggle_sidebar").startsWith("ctrl+b b"), "the sidebar keys");
    Assert.equal(keysOf(shown(), "close_tab"), "ctrl+b shift+x, ctrl+f4, x", "close_tab's keys");
    // docs/specs/firefox-keys.md: Firefox's keys are listed next to Vimma's (history_back is
    // rebound in this file: bindUnbuiltPrefixKey), Firefox's macOS keys on macOS (macos-build
    // decision 29), named cmd there (#2565).
    Assert.equal(
      keysOf(shown(), "history_forward"),
      Services.appinfo.OS === "Darwin"
        ? "cmd+right, cmd+], L, ctrl+i, ctrl+]"
        : "alt+right, L, ctrl+i, ctrl+]",
      "Go forward lists every key that goes forward",
    );
    Assert.ok(!shown().textContent.includes("prefix+"), "no prefix+ notation anywhere");
    Assert.ok(!shown().textContent.includes("<leader>"), "no <leader> notation anywhere");

    for (const query of ["ctrl+b b", "sidebar"]) {
      EventUtils.synthesizeKey("/");
      found(filterInput()).value = "";
      EventUtils.sendString(query);
      Assert.ok(visibleNames().includes("toggle_sidebar"), `"${query}" finds toggle_sidebar`);
    }
    Assert.ok(!visibleNames().includes("new_tab"), "and filters new_tab out");
    await closeHelp();
  });
});

add_task(async function a_remapped_prefix_and_leader_show_in_the_rows_and_legend() {
  const km = compileKeymap({
    keys: { prefix: "ctrl+a", toggle_sidebar: ["prefix+b", "<leader>n"] },
    modal: { leader: "," },
  });
  const help = new HelpOverlay(window, compileKeymap());
  help.setKeymap(km);
  gBrowser.selectedBrowser.focus();
  help.open();
  try {
    Assert.equal(keysOf(dialogOf(help), "toggle_sidebar"), "ctrl+a b, , n", "the remapped keys");
    Assert.equal(
      found(dialogOf(help).querySelector(".vimma-help-key-legend")).textContent,
      "prefix = ctrl+a · leader = ,",
    );
  } finally {
    help.close();
    help.destroy();
  }
});

add_task(async function the_legend_leaves_out_a_leader_nothing_uses() {
  // Every default list without its leader bindings, so no binding uses the leader.
  const defaults = DEFAULT_CONFIG.keys;
  Assert.ok(defaults, "the default config has keys");
  const keys = Object.fromEntries(
    Object.entries(defaults)
      .filter(([, v]) => [v].flat().some((b) => /<leader>/i.test(b)))
      .map(([k, v]) => [k, [v].flat().filter((b) => !/<leader>/i.test(b))]),
  );
  const help = new HelpOverlay(window, compileKeymap({ keys }));
  gBrowser.selectedBrowser.focus();
  help.open();
  try {
    Assert.equal(keysOf(dialogOf(help), "toggle_sidebar"), "ctrl+b b", "only the prefix binding");
    Assert.equal(
      found(dialogOf(help).querySelector(".vimma-help-key-legend")).textContent,
      "prefix = ctrl+b",
    );
  } finally {
    help.close();
    help.destroy();
  }
});

add_task(async function esc_closes_and_restores_focus() {
  await BrowserTestUtils.withNewTab("about:preferences", async (browser) => {
    await SimpleTest.promiseFocus(browser.contentWindow);
    // about:preferences runs in the parent process and has #searchInput; a missing document or
    // field throws on the next lines, as before.
    const searchInput = found(found(browser.contentDocument).getElementById("searchInput"));
    searchInput.focus();
    const before = Services.focus.focusedElement;
    Assert.ok(
      before && (before === searchInput || searchInput.shadowRoot?.contains(before)),
      `focus starts in the preferences search box (got ${before?.localName})`,
    );

    await openHelp();
    Assert.ok(shown().contains(Services.focus.focusedElement), "the overlay has focus");

    await closeHelp();
    Assert.equal(Services.focus.focusedElement, before, "focus returns to the search box");
  });
});

add_task(async function help_show_while_open_closes_it() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    pressPrefixQuestionMark();
    await TestUtils.waitForCondition(() => !isShown(), "ctrl+b ? toggles the overlay");
    Assert.equal(document.activeElement, browser, "focus returns to content");
  });
});

/**
 * Presses z (unbound, so never ours outside help) and returns the page's keys (recordPageKeys),
 * ending with "z". A key that is not ours proves the listener works and flushes any in-flight
 * events. Gives up after 5 s, so a swallowed z fails the assertion instead of timing out the
 * whole file. (Not j: since M1 it scrolls in normal mode.)
 */
async function pageKeysThenZ(browser: XULBrowserElement) {
  EventUtils.synthesizeKey("z");
  await waitForPageKey(browser, ["z", "!z"]);
  return pageKeys(browser);
}

add_task(async function page_receives_no_keydown_for_the_chord() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    await openHelp();
    await closeHelp();
    Assert.deepEqual(
      await pageKeysThenZ(browser),
      ["z"],
      "the page saw neither ctrl+b nor ? (nor Esc)",
    );
    Assert.ok(!SidebarController.isOpen, "ctrl+b no longer toggles the bookmarks sidebar");
  });
});

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

add_task(async function bare_prefix_does_not_time_out() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    await wait(compileKeymap().timeoutMs + 400);
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await TestUtils.waitForCondition(isShown, "ctrl+b, a pause, then ? still opens help");
    await closeHelp();
    Assert.deepEqual(await pageKeysThenZ(browser), ["z"], "the page saw neither key");
  });
});

add_task(async function esc_in_normal_mode_reaches_the_page() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    // Esc is bound only in the other modes (escape.mjs: normal with nothing pending passes).
    EventUtils.synthesizeKey("KEY_Escape");
    Assert.deepEqual(
      await pageKeysThenZ(browser),
      ["Escape", "z"],
      "Esc reaches the page, not default-prevented",
    );
  });
});

add_task(async function unrunnable_key_inside_a_prefix_sequence_is_consumed() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    const tabs = gBrowser.tabs.length;
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("o"); // history_back: not runnable yet (head.js)
    Assert.deepEqual(await pageKeysThenZ(browser), ["z"], "ctrl+b o leaks no o to the page");
    Assert.equal(gBrowser.tabs.length, tabs, "and does nothing else yet");
  });
});

add_task(async function tab_select_resets_a_pending_prefix() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    const tab = gBrowser.selectedTab;
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    await BrowserTestUtils.switchTab(gBrowser, gBrowser.tabs[0]);
    await BrowserTestUtils.switchTab(gBrowser, tab);
    await focusContent(browser);
    // `?` is normal mode's backward find since m1-find: it opens the find bar, not help.
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await TestUtils.waitForCondition(
      () => gBrowser.getCachedFindBar()?.hidden === false,
      "after a tab switch ? is normal mode's ?, not ctrl+b ?",
    );
    Assert.ok(!isShown(), "help did not open");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => document.activeElement === browser, "find cancelled");
    Assert.deepEqual(await pageKeysThenZ(browser), ["z"], "neither ? nor Esc reached the page");
  });
});

add_task(async function q_closes_the_overlay() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    EventUtils.synthesizeKey("q");
    await TestUtils.waitForCondition(() => !isShown(), "q closes the overlay");
    Assert.equal(document.activeElement, browser, "focus returns to content");
  });
});

// Issue #2517: the overlay scrolls with the keys of its read-only sibling, `:mcp request`'s view
// (request-view.mts): j and k a line, ctrl+d and ctrl+u a page, gg (or g) and G the ends.
add_task(async function vim_motions_scroll_the_overlay() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    const dialog = shown();
    Assert.greater(dialog.scrollHeight, dialog.clientHeight, "the rows overflow the overlay");
    Assert.equal(dialog.scrollTop, 0, "opens at the top");

    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(() => dialog.scrollTop > 0, "j scrolls down");
    const line = dialog.scrollTop;
    EventUtils.synthesizeKey("k");
    await TestUtils.waitForCondition(() => dialog.scrollTop === 0, "k scrolls back up");

    EventUtils.synthesizeKey("d", { ctrlKey: true });
    await TestUtils.waitForCondition(() => dialog.scrollTop > line, "ctrl+d scrolls a page");
    const page = dialog.scrollTop;
    EventUtils.synthesizeKey("G", { shiftKey: true });
    const bottom = () => dialog.scrollTop + dialog.clientHeight >= dialog.scrollHeight - 1;
    await TestUtils.waitForCondition(bottom, "G goes to the end");
    const end = dialog.scrollTop;
    EventUtils.synthesizeKey("u", { ctrlKey: true });
    await TestUtils.waitForCondition(() => dialog.scrollTop < end, "ctrl+u scrolls a page up");
    Assert.lessOrEqual(Math.abs(end - dialog.scrollTop - page), 1, "a page each way");
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("g");
    await TestUtils.waitForCondition(() => dialog.scrollTop === 0, "gg goes to the top");

    // In the filter, j is a letter of the query, not a motion. A line down first, so a j that
    // scrolled would show: the rows matching "j" still overflow the overlay.
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(() => dialog.scrollTop === line, "j scrolls a line again");
    EventUtils.synthesizeKey("/");
    await TestUtils.waitForCondition(() => document.activeElement === filterInput(), "filter");
    EventUtils.synthesizeKey("j");
    Assert.equal(filterInput()?.value, "j", "j types into the filter");
    Assert.equal(dialog.scrollTop, line, "and does not scroll");
    Assert.ok(isShown(), "the overlay stays open");
    await closeHelp();
  });
});

add_task(async function help_mode_consumes_unbound_chords() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    const tabs = gBrowser.tabs.length;
    await openHelp();
    EventUtils.synthesizeKey("w", { ctrlKey: true });
    await wait(500); // tab closing is asynchronous; give a leaked ctrl+w time to land
    Assert.equal(gBrowser.tabs.length, tabs, "ctrl+w does not close the tab under the overlay");
    Assert.ok(isShown(), "the overlay stays open");
    await closeHelp();
    Assert.equal(document.activeElement, browser, "focus returns to content");
  });
});

add_task(async function closing_the_tab_underneath_closes_help_and_refocuses() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  tab.linkedBrowser.focus();
  await openHelp();
  BrowserTestUtils.removeTab(tab);
  await TestUtils.waitForCondition(() => !isShown(), "help closes with its tab");
  Assert.equal(
    document.activeElement,
    gBrowser.selectedBrowser,
    "focus lands on the now-selected browser",
  );
});

add_task(async function reinit_leaves_one_overlay() {
  await BrowserTestUtils.withNewTab("https://example.com/", async (browser) => {
    browser.focus();
    await openHelp();
    await closeHelp();
    VimmaHost.uninit(window);
    Assert.equal(document.querySelectorAll(`#${OVERLAY_ID}`).length, 0, "uninit removes it");
    VimmaHost.init(window);
    await openHelp();
    Assert.equal(
      document.querySelectorAll(`#${OVERLAY_ID}`).length,
      1,
      "one overlay after re-init",
    );
    await closeHelp();
  });
});

add_task(async function overrides_are_marked() {
  const help = new HelpOverlay(window, compileKeymap({ keys: { new_tab: ["ctrl+alt+c"] } }));
  gBrowser.selectedBrowser.focus();
  help.open();
  try {
    const marker = (name: string) =>
      found(dialogOf(help).querySelector(`[data-action="${name}"] .vimma-help-override`))
        .textContent;
    Assert.equal(marker("new_tab"), "*", "an overridden action is marked *");
    Assert.equal(marker("close_tab"), "", "a default one is not");
  } finally {
    help.close();
    help.destroy();
  }
});

add_task(async function rows_mark_what_the_host_can_run() {
  await BrowserTestUtils.withNewTab("about:preferences", async (browser) => {
    await SimpleTest.promiseFocus(browser.contentWindow);
    await openHelp();
    const row = (name: string) => rowOf(shown(), name);
    // Host actions and page actions (scroll, Esc/i) alike: the overlay is not about focus.
    for (const name of [
      "show_keybinds",
      "new_tab",
      "next_tab",
      "select_tab_3",
      "close_tab",
      "split_vertical",
      "focus_pane_left",
      "zoom",
      "break_pane",
      "next_workspace",
      "new_workspace",
      "rename_workspace",
      "close_workspace",
      "scroll_down",
      "scroll_top",
      "normal_mode",
      "insert_mode",
      "workspace_picker",
      "toggle_sidebar",
    ]) {
      Assert.equal(row(name).dataset.runnable, "true", `${name} is marked implemented`);
    }
    for (const name of ["history_back"]) {
      Assert.equal(row(name).dataset.runnable, "false", `${name} is marked not yet`);
    }
    // Dimmed by colour, never by opacity, so the text keeps its contrast (spec m7-a11y).
    const keys = (name: string) =>
      getComputedStyle(found(row(name).querySelector(".vimma-help-keys"))).color;
    const opacity = (name: string) => Number(getComputedStyle(row(name)).opacity);
    Assert.equal(opacity("new_tab"), 1, "an implemented row is not dimmed");
    Assert.equal(opacity("history_back"), 1, "a not-yet row keeps full opacity");
    Assert.notEqual(keys("history_back"), keys("new_tab"), "a not-yet row is dimmed");
    const legend = shown().querySelector(".vimma-help-legend");
    Assert.ok(legend && BrowserTestUtils.isVisible(legend), "a legend explains the dimming");
    Assert.stringContains(legend.textContent, "not implemented yet");
    await closeHelp();
  });
});

add_task(async function a_given_runnable_set_decides_the_marks() {
  const help = new HelpOverlay(window, compileKeymap(), new Set(["tab.rename"]));
  gBrowser.selectedBrowser.focus();
  help.open();
  try {
    const mark = (name: string) => rowOf(dialogOf(help), name).dataset.runnable;
    Assert.equal(mark("rename_tab"), "true", "an id in the set is implemented");
    Assert.equal(mark("new_tab"), "false", "an id outside it is not");
  } finally {
    help.close();
    help.destroy();
  }
});

// Start-up: every window makes its overlay, and each config read gives it a new keymap, before
// the window first paints. Listing every binding then cost about a tenth of Vimma's own window
// start-up in a startup profile, for rows the first open rebuilt anyway (it adds Firefox's keys).
// The rows are listed when the overlay opens.
add_task(async function the_rows_are_listed_when_the_overlay_opens() {
  const help = new HelpOverlay(window, compileKeymap());
  Assert.equal(help.rows.length, 0, "a new overlay lists no rows");
  help.setKeymap(compileKeymap({ keys: { new_tab: ["ctrl+alt+c"] } }));
  Assert.equal(help.rows.length, 0, "nor does a new keymap");
  gBrowser.selectedBrowser.focus();
  help.open();
  try {
    Assert.greater(help.rows.length, 0, "opening lists them");
    Assert.equal(
      found(rowOf(dialogOf(help), "new_tab").querySelector(".vimma-help-override")).textContent,
      "*",
      "from the keymap last given",
    );
  } finally {
    help.close();
  }
  help.setKeymap(compileKeymap());
  Assert.equal(help.rows.length, 0, "a keymap given after an open drops the rows it listed");
  help.open();
  try {
    Assert.equal(
      found(rowOf(dialogOf(help), "new_tab").querySelector(".vimma-help-override")).textContent,
      "",
      "and the next open lists the new keymap's",
    );
  } finally {
    help.close();
    help.destroy();
  }
});
