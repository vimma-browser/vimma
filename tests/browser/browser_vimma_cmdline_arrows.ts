/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/cmdline-arrow-completion.md (#1222): Up / Down in the completion list.

"use strict";

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { completeCommandLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/cmdline.mjs",
);

const PAGE = "https://example.org/";

const input = () => document.getElementById("vimma-cmdline-input") as HTMLInputElement;
const isOpen = () => {
  const el = document.getElementById("vimma-cmdline");
  return !!el && !el.hidden;
};
const options = () => [...document.querySelectorAll("#vimma-cmdline [role=option]")];
const selectedValue = () =>
  (document.querySelector("#vimma-cmdline [role=option][aria-selected=true]") as HTMLElement | null)
    ?.dataset.value ?? null;

const press = (key: string, mods: object = {}) => EventUtils.synthesizeKey(key, mods);

/** A page in normal mode that records its keys. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await recordPageKeys(tab.linkedBrowser);
  await focusContent(tab.linkedBrowser);
  Assert.equal(VimmaHost.status(window).mode, "normal", "sanity: the page is in normal mode");
  return tab;
}

/** `:` then `line`, key by key. */
function typeCommand(line: string) {
  EventUtils.synthesizeKey(":", { shiftKey: true });
  Assert.ok(isOpen(), "the command line is open");
  EventUtils.sendString(line);
}

/** z in the page: everything it saw, so a test can check that no line key reached it. */
async function pageKeysThenZ(tab: MozTabbrowserTab) {
  await focusContent(tab.linkedBrowser);
  press("z");
  await waitForPageKey(tab.linkedBrowser, ["z", "!z"]);
  return pageKeys(tab.linkedBrowser);
}

add_task(async function down_enters_the_list_and_arrows_move_in_it() {
  const tab = await openPage();
  // A prefix no test runs as a line, so Up finds no history whatever ran before this file.
  const expected = completeCommandLine("mvt").candidates.map((c) => c.value);
  Assert.greater(expected.length, 2, "sanity: several candidates for mvt");

  typeCommand("mvt");
  Assert.equal(options().length, expected.length, "the list follows the typed text");
  Assert.equal(selectedValue(), null, "no row is selected yet");

  press("KEY_ArrowDown");
  Assert.equal(input().value, expected[0], "Down selects the first match, as Tab");
  Assert.equal(selectedValue(), expected[0], "the list marks it");
  Assert.equal(document.activeElement, input(), "focus stays in the line");
  press("KEY_ArrowDown");
  Assert.equal(input().value, expected[1], "Down again moves to the next match");
  press("KEY_ArrowUp");
  Assert.equal(input().value, expected[0], "Up moves back");
  press("KEY_ArrowUp");
  Assert.equal(input().value, "mvt", "Up on the first row goes back to the typed text");
  Assert.equal(selectedValue(), null, "and leaves the list");
  Assert.equal(options().length, expected.length, "which still shows the matches");

  const last = expected[expected.length - 1];
  press("KEY_ArrowUp");
  Assert.equal(input().value, last, "Up from the typed text goes on to the last match");
  press("KEY_ArrowDown");
  Assert.equal(input().value, "mvt", "Down on the last match goes back to the typed text");
  Assert.equal(selectedValue(), null, "with no row selected");
  press("KEY_ArrowDown");
  Assert.equal(input().value, expected[0], "Down from the typed text enters the list again");

  for (let i = 1; i < expected.length; i++) press("KEY_ArrowDown");
  Assert.equal(input().value, last, "Down reaches the last match");
  press("KEY_ArrowDown");
  Assert.equal(input().value, "mvt", "one Down too many is the typed text (#2355)");
  press("KEY_ArrowUp");
  Assert.equal(input().value, last, "and Up undoes it");
  Assert.equal(selectedValue(), last, "the list marks the last match again");

  press("KEY_ArrowDown");
  press("KEY_Tab", { shiftKey: true });
  Assert.equal(input().value, last, "shift+Tab from the typed text is the last match too");
  press("KEY_Tab");
  Assert.equal(input().value, expected[0], "and Tab still wraps from the last to the first");

  press("KEY_Escape");
  Assert.ok(!isOpen(), "Esc closes the line");
  Assert.deepEqual(await pageKeysThenZ(tab), ["z"], "the page saw none of the line's keys");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function enter_runs_the_match_the_arrows_selected() {
  const tab = await openPage();
  const expected = completeCommandLine("tabn").candidates.map((c) => c.value);
  Assert.equal(expected[0], "tabnew", "sanity: the first match");
  Assert.greater(expected.length, 1, "sanity: a second match to move to and back from");
  typeCommand("tabn");
  press("KEY_ArrowDown");
  press("KEY_ArrowDown");
  press("KEY_ArrowUp");
  Assert.equal(input().value, "tabnew", "the arrows selected tabnew");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser);
  press("KEY_Enter");
  const newTab = await opened;
  Assert.ok(!isOpen(), "Enter ran the selected command and closed the line");
  BrowserTestUtils.removeTab(newTab);
  BrowserTestUtils.removeTab(tab);
});

add_task(async function down_enters_the_list_after_an_error() {
  const tab = await openPage();
  // `ta`, not `tab`: `:tab` is a command of its own (issue #1302), `ta` still ambiguous.
  const expected = completeCommandLine("ta").candidates.map((c) => c.value);
  Assert.greater(expected.length, 0, "sanity: ta has matches");
  typeCommand("ta");
  press("KEY_Enter");
  Assert.ok(isOpen(), "sanity: the ambiguous line stays open with its error");
  Assert.equal(input().value, "ta", "with its text");
  press("KEY_ArrowDown");
  Assert.equal(input().value, expected[0], "Down still selects the first match, as Tab would");
  press("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function typing_after_down_refines_the_list() {
  const tab = await openPage();
  typeCommand("tab");
  press("KEY_ArrowDown");
  Assert.equal(selectedValue(), input().value, "Down entered the list");
  EventUtils.sendString("x");
  const refined = completeCommandLine(input().value).candidates.map((c) => c.value);
  Assert.deepEqual(
    options().map((o) => (o as HTMLElement).dataset.value),
    refined,
    "typing ends the selection and the list follows the new text",
  );
  Assert.equal(selectedValue(), null, "with no row selected");
  press("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function history_keeps_up_and_down_on_an_empty_line_and_while_recalled() {
  const tab = await openPage();
  typeCommand("scroll_top");
  press("KEY_Enter");
  Assert.ok(!isOpen(), "sanity: it ran and closed");
  await focusContent(tab.linkedBrowser);

  typeCommand("");
  press("KEY_ArrowUp");
  Assert.equal(input().value, "scroll_top", "Up on an empty line recalls the last command");
  Assert.ok(options().length > 0, "sanity: the recalled line shows its matches");
  press("KEY_ArrowDown");
  Assert.equal(input().value, "", "Down walks history back to the empty line, not into the list");
  press("KEY_Escape");

  await focusContent(tab.linkedBrowser);
  typeCommand("scr");
  press("KEY_ArrowUp");
  Assert.equal(input().value, "scroll_top", "Up with typed text is still the prefix search");
  press("KEY_ArrowDown");
  Assert.equal(input().value, "scr", "and Down returns to the typed text");
  press("KEY_Escape");

  await focusContent(tab.linkedBrowser);
  typeCommand("");
  press("KEY_ArrowUp");
  Assert.equal(input().value, "scroll_top", "sanity: Up recalls the last command");
  press("KEY_Backspace");
  const edited = completeCommandLine("scroll_to").candidates.map((c) => c.value);
  press("KEY_ArrowDown");
  Assert.equal(input().value, edited[0], "after an edit, Down enters the list, not history");
  press("KEY_Escape");

  await focusContent(tab.linkedBrowser);
  typeCommand("qqqqqq");
  Assert.equal(options().length, 0, "sanity: no matches");
  press("KEY_ArrowDown");
  Assert.equal(input().value, "qqqqqq", "Down with no matches changes nothing");
  press("KEY_Escape");
  BrowserTestUtils.removeTab(tab);
});

// Issue #2518: ctrl+n and ctrl+p are Down and Up on the line, as in Vim's command line.
add_task(async function ctrl_n_and_ctrl_p_move_as_down_and_up() {
  const tab = await openPage();
  const expected = completeCommandLine("tabn").candidates.map((c) => c.value);
  Assert.equal(expected[0], "tabnew", "sanity: the first match");
  Assert.greater(expected.length, 1, "sanity: a second match to move to and back from");

  const tabs = gBrowser.tabs.length;
  typeCommand("tabn");
  press("n", { ctrlKey: true });
  Assert.equal(input().value, expected[0], "ctrl+n selects the first match, as Down");
  Assert.equal(selectedValue(), expected[0], "the list marks it");
  press("n", { ctrlKey: true });
  Assert.equal(input().value, expected[1], "ctrl+n again moves to the next match");
  press("p", { ctrlKey: true });
  Assert.equal(input().value, expected[0], "ctrl+p moves back");
  Assert.ok(isOpen(), "the line stays open");
  Assert.equal(document.activeElement, input(), "with focus in it");
  Assert.equal(gBrowser.tabs.length, tabs, "and neither key opened a tab");

  const opened = BrowserTestUtils.waitForNewTab(gBrowser);
  press("KEY_Enter");
  const newTab = await opened;
  Assert.ok(!isOpen(), "Enter ran the selected command and closed the line");
  BrowserTestUtils.removeTab(newTab);

  await focusContent(tab.linkedBrowser);
  typeCommand("");
  press("p", { ctrlKey: true });
  Assert.equal(input().value, "tabnew", "ctrl+p on an empty line recalls history, as Up");
  press("n", { ctrlKey: true });
  Assert.equal(input().value, "", "and ctrl+n walks it back");
  press("KEY_Escape");
  Assert.ok(!isOpen(), "Esc closes the line");
  Assert.deepEqual(await pageKeysThenZ(tab), ["z"], "the page saw none of the line's keys");
  BrowserTestUtils.removeTab(tab);
});
