/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/command-chains.md, steps 1 and 2. A spaced `|` runs several commands from one typed
// line or one `:` binding, in order; a bad step runs nothing, a failed step ends the chain with
// one error notice, and a step that asks ends it with "<command> asks; N commands not run".

"use strict";

/* global focusContent, waitUntil, runCommandLine -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);

const PAGE = "https://example.com/";
const LABEL_KEY = "vimma.tabLabel";
const PROMPT_ID = "vimma-rename";
const INPUT_ID = "vimma-cmdline-input";

const dir = PathUtils.join(PathUtils.tempDir, `vimma-command-chains-${Date.now()}`);
const file = PathUtils.join(dir, "config.toml");
let writes = 0;

/**
 * Writes config.toml (each write differs, so a reload always reads it) and applies it.
 * @param options errors: the file is expected not to apply
 */
async function useConfig(text: string, { errors = false }: { errors?: boolean } = {}) {
  writes++;
  await IOUtils.writeUTF8(file, `${text}\n${"#".repeat(writes)}\n`);
  await ConfigHost.reload();
  if (!errors) Assert.deepEqual(ConfigHost.errors, [], "config.toml applies");
}

const state = () => VimmaHost._state(window) as HostState;
const live = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const active = () => live().model.active;
const def = (name: string) => WorkspaceStore.definitions.workspaces.find((w) => w.name === name);
const storedLabel = (tab = gBrowser.selectedTab) => SessionStore.getCustomTabValue(tab, LABEL_KEY);
const promptOpen = () => document.getElementById(PROMPT_ID)?.hidden === false;
const errorText = () => document.querySelector(".vimma-cmdline-error")?.textContent ?? "";
const input = () => document.getElementById(INPUT_ID) as HTMLInputElement | null;

/**
 * Every notice this window showed since setup, oldest first. Not the notice history, which
 * merges a repeated notice and keeps only the last 50, so an index into it moves.
 */
const shown: { text: string; error: boolean }[] = [];
/** The notices given since `from`, an index into `shown`. */
const noticesSince = (from: number) => shown.slice(from);
const noticeCount = () => shown.length;
/** Whether a `:tabline` ran since `from`: it always says what it did. */
const tablineRan = (from: number) =>
  noticesSince(from).some((n) => /^tab line (shown|hidden)$/.test(n.text));

/** A workspace besides main. */
function workspace(name: string) {
  return WorkspaceStore.addWorkspace({ name, color: "blue", icon: "briefcase" });
}

/** The window in main, with a loaded page focused in normal mode. */
async function inMain() {
  const main = def("main") as WorkspaceDefinition;
  live().switchTo({ id: main.id });
  await waitUntil(() => active() === main.id, "the window shows main");
  if (!gBrowser.selectedTab.linkedBrowser.currentURI.spec.startsWith(PAGE)) {
    BrowserTestUtils.startLoadingURIString(gBrowser.selectedBrowser, PAGE);
    await BrowserTestUtils.browserLoaded(gBrowser.selectedBrowser);
  }
  await focusContent(gBrowser.selectedBrowser);
}

/** Closes what a test left open: the prompt and the command line. */
async function closeAll() {
  if (promptOpen()) EventUtils.synthesizeKey("KEY_Escape");
  if (state().cmdline.isOpen) state().cmdline.close();
  await waitUntil(() => !promptOpen() && !state().cmdline.isOpen, "nothing is left open");
}

add_task(async function setup() {
  const notice = state().notice;
  // A full notice history, as after other test files in one run (CI's shards): nothing here may
  // depend on where in it a notice lands.
  for (let i = 0; i < 60; i++) notice.show(`earlier notice ${i}`);
  notice.hide();
  const show = notice.show;
  notice.show = function (text, options = {}) {
    shown.push({ text, error: !!options.error });
    return show.call(this, text, options);
  };
  registerCleanupFunction(() => {
    notice.show = show;
  });
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  // `:tabline` keeps its choice in a pref; the env gives the default back afterwards.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.ui.tabline", "auto"],
    ],
  });
  registerCleanupFunction(async () => {
    await closeAll();
    const main = def("main") as WorkspaceDefinition;
    live().switchTo({ id: main.id });
    for (const w of WorkspaceStore.definitions.workspaces.filter(
      (d) => d.name !== "main" && d.id !== WorkspaceStore.agent?.id,
    )) {
      await WorkspaceStore.deleteWorkspace(w.id, { confirmed: true });
    }
    while (gBrowser.tabs.length > 1) {
      BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    }
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
  workspace("chain-b");
  await useConfig(
    `[modal.normal]\n"<C-p>" = ":wsnext | tabrename Chained | tabline"\n` +
      `"<C-y>" = ":tabnew | tabline"`,
  );
});

// Behaviours 1 and 6: the steps run in order, in the window the key was pressed in.
add_task(async function a_bound_chain_runs_its_steps_in_order() {
  await inMain();
  const from = noticeCount();
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  const b = def("chain-b") as WorkspaceDefinition;
  await waitUntil(() => active() === b.id, "the first step went to the next workspace");
  await waitUntil(() => storedLabel() === "Chained", "the second step named that workspace's tab");
  await waitUntil(() => tablineRan(from), "the third step toggled the tab line");
  Assert.ok(
    noticesSince(from).every((n) => !n.error),
    "no step failed",
  );
  // Back as it was: the tab line toggled once more.
  state().cmdline.enter("tabline", { run: true });
});

// Behaviour 10: the typed line runs the same way and is one history entry, as typed.
add_task(async function a_typed_chain_runs_and_is_one_history_entry() {
  await inMain();
  await runCommandLine("wsnext | tabrename Typed");
  const b = def("chain-b") as WorkspaceDefinition;
  await waitUntil(() => active() === b.id, "the chain went to the next workspace");
  await waitUntil(() => storedLabel() === "Typed", "and named its tab");
  Assert.equal(
    state().cmdline.store.history.entries.at(-1),
    "wsnext | tabrename Typed",
    "the history holds the whole line once",
  );
  Assert.ok(
    !state().cmdline.store.history.entries.includes("tabrename Typed"),
    "and no entry per step",
  );
});

// Behaviour 3: nothing runs, and the line stays open with the error.
add_task(async function a_typed_chain_with_a_bad_step_runs_nothing_and_keeps_the_line_open() {
  await inMain();
  const before = active();
  await runCommandLine("wsnext | tabrenme X");
  await waitUntil(() => !!errorText(), "an error");
  Assert.ok(state().cmdline.isOpen, "the line stays open");
  Assert.equal(input()?.value, "wsnext | tabrenme X", "with the line as typed");
  Assert.stringContains(errorText(), 'step 2 (:tabrenme X): not a command: "tabrenme"');
  Assert.equal(active(), before, "the first step did not run");
  await closeAll();
});

// Behaviour 7, decision 16: the later steps do not run, and one error notice says why.
add_task(async function a_failed_step_ends_the_chain_and_the_notice_names_it() {
  await inMain();
  const tab = gBrowser.selectedTab;
  const label = storedLabel(tab);
  const from = noticeCount();
  await runCommandLine("workspace nosuch | tabrename Never | tabline");
  await waitUntil(
    () => noticesSince(from).some((n) => n.text.endsWith("commands not run")),
    "notice",
  );
  const last = noticesSince(from).at(-1) as { text: string; error: boolean };
  Assert.equal(last.text, ':workspace: no workspace "nosuch"; 2 commands not run');
  Assert.ok(last.error, "it is an error notice");
  Assert.equal(storedLabel(tab), label, "the later steps did not run");
  Assert.ok(!tablineRan(from), "nor the last one");
});

// Decision 16: a refused workspace switch is an error notice now, so a chain ends at it.
add_task(async function a_refused_workspace_switch_is_an_error_notice_and_ends_the_chain() {
  await inMain();
  const from = noticeCount();
  // `:ws #` in a window that has been in no other workspace since it opened is refused.
  const win = await BrowserTestUtils.openNewBrowserWindow();
  const winState = VimmaHost._state(win) as HostState;
  const winFrom = winState.notice.history.length;
  winState.cmdline.enter("workspace # | tabline", { run: true });
  await waitUntil(() => winState.notice.history.length > winFrom, "a notice in the new window");
  await waitUntil(() => winState.notice.history.length > winFrom + 1, "the chain's notice follows");
  const said = winState.notice.history.slice(winFrom);
  Assert.deepEqual(
    said.map((n) => [n.text, n.error]),
    [
      ["no previous workspace in this window", true],
      [":workspace: no previous workspace in this window; 1 command not run", true],
    ],
    "the refusal is an error notice, and the chain's notice keeps its text",
  );
  Assert.ok(!said.some((n) => n.text.startsWith("tab line")), "the tab line did not toggle");
  await BrowserTestUtils.closeWindow(win);
  Assert.ok(!tablineRan(from), "nothing ran here either");
});

// Behaviour 8: a step that opens the command line ends the chain, the line left for the user.
add_task(async function a_step_that_opens_the_command_line_ends_the_chain() {
  await inMain();
  const from = noticeCount();
  await runCommandLine("wsnew | tabline");
  await waitUntil(() => state().cmdline.isOpen, "the line is open again");
  Assert.equal(input()?.value, "wsnew ", ":wsnew asks for the name");
  await waitUntil(() => noticesSince(from).length > 0, "a notice");
  Assert.equal(noticesSince(from).at(-1)?.text, ":wsnew asks; 1 command not run");
  Assert.ok(!tablineRan(from), "the tab line did not toggle");
  await closeAll();
});

// Behaviour 8 and decision 9: a y/N question ends the chain; no later step runs behind it.
add_task(async function a_step_that_asks_a_question_ends_the_chain_and_no_later_step_runs() {
  await inMain();
  const doomed = workspace("chain-doomed");
  const before = active();
  const from = noticeCount();
  await runCommandLine("wsdelete chain-doomed | wsnext | tabline");
  await waitUntil(promptOpen, ":wsdelete asks y/N");
  Assert.ok(
    noticesSince(from).some((n) => n.text === ":wsdelete asks; 2 commands not run"),
    "the notice says how many did not run",
  );
  Assert.equal(active(), before, ":wsnext did not run");
  Assert.ok(!tablineRan(from), "nor :tabline");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "Esc says no");
  Assert.ok(def("chain-doomed"), "the workspace is still there");
  await WorkspaceStore.deleteWorkspace(doomed.id, { confirmed: true });
});

// Decision 9: whatever comes after it, a chain never types an answer into the question.
add_task(async function a_chain_does_not_answer_a_question() {
  await inMain();
  const doomed = workspace("chain-kept");
  await runCommandLine("wsdelete chain-kept | wsnext");
  await waitUntil(promptOpen, ":wsdelete asks y/N");
  // Give any step that might still run its turn.
  await new Promise((r) => setTimeout(r, 300));
  Assert.ok(promptOpen(), "the question is still open, unanswered");
  Assert.ok(def("chain-kept"), "and nothing was closed");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "Esc says no");
  Assert.ok(def("chain-kept"), "the workspace is still there");
  await WorkspaceStore.deleteWorkspace(doomed.id, { confirmed: true });
});

// Decision 15: a marked command ends the chain when it returns, whether or not it asks then.
add_task(async function a_marked_command_ends_the_chain_when_it_returns() {
  await inMain();
  const from = noticeCount();
  await runCommandLine("bookmarkopen no such bookmark title | tabline");
  await waitUntil(
    () => noticesSince(from).some((n) => n.text === ":bookmarkopen asks; 1 command not run"),
    "the chain ends at :bookmarkopen",
  );
  // The picker or the title's error comes once the bookmarks have loaded.
  await new Promise((r) => setTimeout(r, 500));
  Assert.ok(!tablineRan(from), "the tab line did not toggle");
  if (state().bookmarkPicker.isOpen) EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !state().bookmarkPicker.isOpen, "no picker left open");
});

// Behaviour 9: a count is ignored, as for any `:` binding.
add_task(async function a_count_before_a_chained_key_runs_it_once() {
  await inMain();
  const tabs = gBrowser.tabs.length;
  const from = noticeCount();
  EventUtils.synthesizeKey("3");
  EventUtils.synthesizeKey("y", { ctrlKey: true });
  await waitUntil(() => tablineRan(from), "the chain ran to its end");
  Assert.equal(gBrowser.tabs.length, tabs + 1, "one new tab, not three");
  Assert.equal(
    noticesSince(from).filter((n) => /^tab line/.test(n.text)).length,
    1,
    "the tab line toggled once",
  );
  BrowserTestUtils.removeTab(gBrowser.selectedTab);
  state().cmdline.enter("tabline", { run: true });
});

// Behaviour 3: a bad step in config.toml is a config error at its binding, naming the step, and
// the bindings last loaded stay in force.
add_task(async function a_chain_with_a_bad_step_in_config_toml_is_a_config_error() {
  await useConfig(`[modal.normal]\n"<C-p>" = ":wsnext | tabrenme X"`, { errors: true });
  Assert.equal(ConfigHost.errors.length, 1, "one error");
  const [error] = ConfigHost.errors;
  Assert.equal(error?.path, 'modal.normal."<C-p>"', "at the binding's path");
  Assert.equal(error?.message, 'step 2 (:tabrenme X): not a command: "tabrenme"');
  Assert.equal(error?.suggestion, "tabrename", "with the single command's suggestion");
  await inMain();
  const b = def("chain-b") as WorkspaceDefinition;
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  await waitUntil(() => active() === b.id, "the chain loaded before still runs");
});

// Decision 6: `:tabnew <text>` looks its text up before it opens the tab; the next step runs
// once the tab is open (not loaded), so it acts on the new tab, not the one before it.
add_task(async function a_step_after_tabnew_with_text_acts_on_the_new_tab() {
  await inMain();
  const before = gBrowser.selectedTab;
  const label = storedLabel(before);
  await runCommandLine(`tabnew ${PAGE}?q=a|b | tabrename Opened`);
  await waitUntil(() => gBrowser.selectedTab !== before, "a new tab is selected");
  const opened = gBrowser.selectedTab;
  await waitUntil(() => storedLabel(opened) === "Opened", "the second step named the new tab");
  Assert.equal(storedLabel(before), label, "the tab before it kept its name");
  await waitUntil(
    () => opened.linkedBrowser.currentURI?.spec === `${PAGE}?q=a|b`,
    "the bar inside the URL was no separator",
  );
  BrowserTestUtils.removeTab(opened);
});

// Step 2, behaviours 13 and 16: a `[commands]` name runs its chain from a `:` key and from the
// typed line, whole or abbreviated, and the typed name is one history entry.
add_task(async function a_named_command_runs_from_a_key_and_from_the_line() {
  await useConfig(
    `[commands]\nbrowse = "wsnext | tabrename Named | tabline"\n\n` +
      `[modal.normal]\n"<C-p>" = ":browse"`,
  );
  const b = def("chain-b") as WorkspaceDefinition;
  await inMain();
  let from = noticeCount();
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  await waitUntil(() => active() === b.id, "the key's first step went to the next workspace");
  await waitUntil(() => storedLabel() === "Named", "its second step named that workspace's tab");
  await waitUntil(() => tablineRan(from), "its third step toggled the tab line");
  state().cmdline.enter("tabrename Reset", { run: true });
  await waitUntil(() => storedLabel() === "Reset", "the tab is named something else again");

  await inMain();
  from = noticeCount();
  await runCommandLine("brow");
  await waitUntil(() => active() === b.id, "the typed abbreviation went to the next workspace");
  await waitUntil(() => storedLabel() === "Named", "and named its tab");
  await waitUntil(() => tablineRan(from), "and toggled the tab line back");
  Assert.ok(
    noticesSince(from).every((n) => !n.error),
    "no step failed",
  );
  Assert.equal(state().cmdline.store.history.entries.at(-1), "brow", "one entry, as typed");
});

// Behaviour 19: Tab completes a name, with its line as the description.
add_task(async function a_named_command_completes_with_its_line() {
  await inMain();
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("brow");
  EventUtils.synthesizeKey("KEY_Tab");
  Assert.equal(input()?.value, "browse", "Tab completed the name");
  const row = document.querySelector('#vimma-cmdline-completions li[data-value="browse"]');
  Assert.equal(
    row?.querySelector(".vimma-cmdline-description")?.textContent,
    "wsnext | tabrename Named | tabline",
    "the list shows what it runs",
  );
  await closeAll();
});

// Behaviour 15 (since changed): a name that clashes with Vimma's is left out with a warning
// that the status bar and about:vimma show, and the rest of the file applies. Behaviour 18: a
// line that names another of them is a config error at its key, and the names loaded before stay
// in force.
add_task(async function a_clashing_name_is_skipped_and_a_nested_name_is_a_config_error() {
  const { AboutVimma } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
  );
  const warning = `"tabnew" is Vimma's command :tabnew; rename it: skipped`;
  // The names and keys of the task before stay, so the nested name below keeps them.
  const browse = "wsnext | tabrename Named | tabline";
  await useConfig(
    `[commands]\ntabnew = "tabline"\nbrowse = "${browse}"\n\n[modal.normal]\n"<C-p>" = ":browse"\n` +
      `"<C-u>" = ":tabnew"`,
  );
  Assert.deepEqual(
    ConfigHost.warnings.map((e) => [e.path, e.message]),
    [
      ["commands.tabnew", warning],
      [
        'modal.normal."<C-u>"',
        "runs :tabnew, which is now Vimma's command :tabnew; your own was skipped: unbound",
      ],
    ],
    "a warning at its key, and at the key that ran it",
  );
  Assert.deepEqual(
    ConfigHost.config?.modal["normal"],
    { "<C-p>": ":browse" },
    "the key does not start Vimma's :tabnew",
  );
  Assert.deepEqual(state().keymap.userCommands(), { browse }, "the other name applies");
  const segment = () =>
    document.querySelector('#vimma-statusbar [data-segment="error"]')?.textContent ?? "";
  await waitUntil(
    () => segment().includes(`commands.tabnew: ${warning}`),
    "the status bar names it",
  );
  const about = await AboutVimma.collect(window);
  Assert.ok(
    about.config.warnings.some((w: string) => w.includes(warning)),
    "about:vimma lists it",
  );
  await useConfig(`[commands]\nouter = "tabline | inner"\ninner = "wsnext"`, { errors: true });
  Assert.deepEqual(
    ConfigHost.errors.map((e) => [e.path, e.message]),
    [["commands.outer", "step 2 (:inner): :inner is a name in [commands]; one cannot run another"]],
  );
  await inMain();
  const b = def("chain-b") as WorkspaceDefinition;
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  await waitUntil(() => active() === b.id, "the name loaded before still runs from its key");
  // Back as it was: the tab line toggled once more.
  state().cmdline.enter("tabline", { run: true });
});

// Behaviour 13: a reloaded config.toml replaces the names, on the typed line and on keys.
add_task(async function a_reloaded_config_replaces_the_named_commands() {
  await useConfig(`[commands]\nother = "tabline"`);
  await inMain();
  await runCommandLine("browse");
  await waitUntil(() => !!errorText(), "an error");
  Assert.stringContains(errorText(), 'not a command: "browse"', "the old name is gone");
  await closeAll();
  const from = noticeCount();
  await runCommandLine("other");
  await waitUntil(() => tablineRan(from), "the new name runs");
  state().cmdline.enter("tabline", { run: true });
});
