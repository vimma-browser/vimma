/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, Delivery 5: lesson 8, sent as a user would, ticks its steps and
// finishes the lesson from the window's workspaces. It ends with the workspaces the window had
// before, and the page names for deletion only the workspace made in the lesson (behaviour 25,
// decision 12).

"use strict";

/* global waitUntil, waitForMode, focusContent, runCommandLine, shownPromptText -- from head.js */
/* global FEATURE, DONE, isPage, state, ticked, lessonInView, tidy, openTutor -- from
   head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

/** The prefix, then `key`. */
function prefixed(key: string, mods: object = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

const finished = (n: number) => Services.prefs.getStringPref(DONE, "").split(",").includes(`${n}`);
const live = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const names = (): string[] => live().model?.workspaces.map((w) => w.name) ?? [];
const shown = (): string => live().status()?.name ?? "";
const eights = (doc: Document) => ticked(doc).filter((t) => t.startsWith("8."));
const madeLine = (doc: Document) => {
  const el = doc.getElementById("tutor-workspace-made");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/** Closes workspace `name` as the lesson does, from main: `:wsdelete` and `y`. */
async function closeWorkspace(name: string) {
  await runCommandLine(`wsdelete ${name}`);
  await waitUntil(() => /^Close "/.test(shownPromptText()), `:wsdelete ${name} asks`);
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !names().includes(name), `${name} closed`);
}

/** Back to main with one tab that is not the tutorial, and no workspace the test made. */
async function fresh(made: string[] = []) {
  if (shown() !== "main") {
    const main = live().model?.workspaces.find((w) => w.name === "main");
    if (main) live().switchTo({ id: main.id });
    await waitUntil(() => shown() === "main", "main is shown");
  }
  const blank = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  for (const t of [...gBrowser.visibleTabs]) if (t !== blank) BrowserTestUtils.removeTab(t);
  for (const name of made) if (names().includes(name)) await closeWorkspace(name);
  tidy();
}

/**
 * Lesson 8 by keys, making a workspace named `name`; `meanwhile` runs once the page is open,
 * before the lesson's first key.
 */
async function lessonEight(name: string, meanwhile: () => unknown = () => {}) {
  const { tab, doc } = await openTutor("tutor 8");
  await meanwhile();
  await waitUntil(() => lessonInView(doc) === "8", "behaviour 1: :tutor 8 opens lesson 8");
  await waitForMode(tab.linkedBrowser, "normal");
  const before = names();
  Assert.equal(madeLine(doc), "", "no workspace made yet: none is named");

  // ctrl+b shift+n: the command line with `wsnew ` typed, and the name.
  prefixed("N", { shiftKey: true });
  const input = document.getElementById("vimma-cmdline-input") as HTMLInputElement;
  await waitUntil(() => input?.value === "wsnew ", "ctrl+b shift+n asks for a name");
  EventUtils.sendString(name);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shown() === name, `the new workspace ${name} is shown`);
  await waitUntil(() => eights(doc).includes("8.make"), "a workspace made: ticked");
  Assert.ok(tab.hidden, "the tutorial stays in its own workspace");
  Assert.stringContains(
    madeLine(doc),
    `:wsdelete ${name}`,
    "decision 12: the page names the workspace made for deletion",
  );
  Assert.equal(
    doc.querySelector("#tutor-workspace-made")?.querySelectorAll(":not(code)").length,
    0,
    "the name goes in as text, never as markup",
  );
  for (const had of before) {
    Assert.ok(!madeLine(doc).includes(`:wsdelete ${had}`), `and never ${had}, which was there`);
  }

  // ctrl+^ comes back to the tutorial's workspace. It is a normal-mode key, unlike the prefix:
  // the reader presses it on the start page once it has the focus, which on macOS arrives
  // after the workspace shows.
  await waitUntil(
    () =>
      gBrowser.selectedBrowser.currentURI.spec.startsWith("chrome://browser/content/vimma/start/"),
    "the new workspace opens on its start page",
  );
  await focusContent(gBrowser.selectedBrowser);
  await waitForMode(gBrowser.selectedBrowser, "normal");
  EventUtils.synthesizeKey("^", { ctrlKey: true, shiftKey: true, code: "Digit6" });
  await waitUntil(() => shown() === "main", "ctrl+^: back to the tutorial's workspace");
  await waitUntil(() => gBrowser.selectedTab === tab, "on the tutorial");
  await waitUntil(() => eights(doc).includes("8.leave"), "the workspace left: ticked");
  await waitUntil(() => state().tutor !== null, "state.tutor while the tutorial shows");
  Assert.ok(!JSON.stringify(state().tutor).includes(name), "state.tutor never carries the name");

  await focusContent(tab.linkedBrowser);
  await waitForMode(tab.linkedBrowser, "normal");
  // Through the workspaces in order, the reader's own included, to the one made and back.
  for (let i = 0; i < 4 && shown() !== name; i++) {
    const from = shown();
    prefixed(")", { shiftKey: true });
    // The prefix works wherever the workspace's start page put the focus.
    await waitUntil(() => shown() !== from, "ctrl+b ): the next workspace");
  }
  Assert.equal(shown(), name, "ctrl+b ) reached the workspace made");
  await waitUntil(() => eights(doc).includes("8.enter"), "entered again: ticked");
  for (let i = 0; i < 4 && shown() !== "main"; i++) {
    const from = shown();
    prefixed("(", { shiftKey: true });
    await waitUntil(() => shown() !== from, "ctrl+b (: the previous workspace");
  }
  Assert.equal(shown(), "main", "ctrl+b ( came back");
  await waitUntil(() => gBrowser.selectedTab === tab, "on the tutorial again");

  await focusContent(tab.linkedBrowser);
  await waitForMode(tab.linkedBrowser, "normal");
  prefixed("w");
  await waitUntil(() => VimmaHostOf().workspaceList(window)?.picker, "ctrl+b w: the picker");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => eights(doc).includes("8.picker"), "the picker opened and closed: ticked");

  await closeWorkspace(name);
  await waitUntil(() => eights(doc).includes("8.delete"), "closed: ticked");
  await waitUntil(() => finished(8), "lesson 8 is finished");
  Assert.deepEqual(names(), before, "the window has the workspaces it had before");
  Assert.equal(madeLine(doc), "", "the workspace closed is named no more");
  Assert.ok(isPage(gBrowser.selectedTab), "the tutorial never left the view at the end");
}

function VimmaHostOf() {
  return ChromeUtils.importESModule("chrome://browser/content/vimma/host/VimmaHost.sys.mjs")
    .VimmaHost;
}

add_task(async function a_workspace_made_left_entered_and_closed_ticks_lesson_eight() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    await lessonEight("practice");
  } finally {
    await fresh(["practice"]);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_page_names_the_workspace_made_whatever_its_name_and_no_other() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    // A workspace the reader already had, made before the lesson.
    await runCommandLine("wsnew work");
    await waitUntil(() => shown() === "work", "work is shown");
    await fresh();
    // Renamed while the page is open, it is still the reader's (by its id), and a name with
    // markup in it is set as text.
    const { WorkspaceStore } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
    );
    const work = () =>
      WorkspaceStore.definitions.workspaces.find((w: { name: string }) => w.name === "work");
    await lessonEight("<b>mine</b>", async () => {
      WorkspaceStore.renameWorkspace(work()?.id ?? "", "renamed");
      await waitUntil(() => names().includes("renamed"), "work renamed");
    });
    Assert.ok(names().includes("renamed"), "the reader's workspace is still there");
  } finally {
    await fresh(["<b>mine</b>", "work", "renamed"]);
    await SpecialPowers.popPrefEnv();
  }
});

// While lesson 6 is unfinished, a workspace made or shown is no tab opened in the tutorial's
// workspace, not even for the moment its tab is selected and the tutorial's not yet hidden.
add_task(async function a_workspace_shown_during_lesson_six_ticks_none_of_it() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  let watch: MutationObserver | null = null;
  try {
    const { tab, doc } = await openTutor("tutor 6");
    await waitUntil(() => lessonInView(doc) === "6", "behaviour 1: :tutor 6 opens lesson 6");
    await waitForMode(tab.linkedBrowser, "normal");
    // Every value the page published, those it replaced within one task included.
    const seen = new Set<string>();
    const note = (records: MutationRecord[] = []) => {
      for (const r of records) for (const t of (r.oldValue ?? "").split(" ")) seen.add(t);
      for (const t of ticked(doc)) seen.add(t);
    };
    watch = new (doc.defaultView as Window & typeof globalThis).MutationObserver(note);
    watch.observe(doc.documentElement, {
      attributes: true,
      attributeOldValue: true,
      attributeFilter: ["data-ticked"],
    });

    // A workspace made from the tutorial, and the way back.
    await runCommandLine("wsnew practice");
    await waitUntil(() => shown() === "practice", "practice is shown");
    await waitUntil(
      () =>
        gBrowser.selectedBrowser.currentURI.spec.startsWith(
          "chrome://browser/content/vimma/start/",
        ),
      "the new workspace opens on its start page",
    );
    await runCommandLine("wsprev");
    await waitUntil(() => gBrowser.selectedTab === tab, "back on the tutorial");
    await TestUtils.waitForTick();
    // A workspace that has a tab, shown and left again.
    await focusContent(tab.linkedBrowser);
    await waitForMode(tab.linkedBrowser, "normal");
    prefixed(")", { shiftKey: true });
    await waitUntil(() => shown() === "practice", "ctrl+b ): practice again");
    await runCommandLine("wsprev");
    await waitUntil(() => gBrowser.selectedTab === tab, "back on the tutorial again");
    await TestUtils.waitForTick();
    note();

    Assert.deepEqual(
      [...seen].filter((t) => t.startsWith("6.")),
      [],
      "no step of lesson 6 was ticked, even for a moment",
    );
  } finally {
    watch?.disconnect();
    await fresh(["practice"]);
    await SpecialPowers.popPrefEnv();
  }
});
