/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tutor.md, behaviour 28 and decision 29: lessons 12 to 14, your keys, colours
// and where next, are read and never ticked. They show the keys in force, ask for no change, and
// leave config.toml, the theme and the progress as they were; lesson 14 links to the guide, the
// page's one address out of the browser (behaviour 17).

"use strict";

/* global waitUntil, waitForMode, runCommandLine -- from head.js */
/* global FEATURE, DONE, state, ticked, lessonInView, tidy, openTutor -- from
   head_vimma_tutor.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_tutor.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const GUIDE = "https://github.com/vimma-browser/vimma/blob/main/docs/guide.md";
const THEME_PREF = "vimma.theme.appearance";

const lessonOf = (doc: Document, n: number) => doc.getElementById(`lesson-${n}`) as HTMLElement;
const textOf = (doc: Document, n: number) => lessonOf(doc, n).textContent ?? "";

add_task(async function the_reading_lessons_are_read_and_never_ticked() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  try {
    const { tab, doc } = await openTutor("tutor 12");
    await waitUntil(() => lessonInView(doc) === "12", "behaviour 1: :tutor 12 opens lesson 12");
    await waitForMode(tab.linkedBrowser, "normal");

    // The contents list: a part of their own, after the first day's (decision 29).
    const parts = [...doc.querySelectorAll("#tutor-contents h2")].map((h) => h.textContent);
    Assert.equal(parts.at(-1), "To read: your keys, colours and where next", "the last part");
    const last = doc.querySelector("#tutor-contents .tutor-half:last-child") as HTMLElement;
    Assert.deepEqual(
      [...last.querySelectorAll("li[data-lesson]")].map((li) => li.getAttribute("data-lesson")),
      ["12", "13", "14"],
      "it lists lessons 12 to 14",
    );
    Assert.equal(last.querySelector("ol")?.getAttribute("start"), "12", "numbered on from 11");

    for (const n of [12, 13, 14]) {
      const lesson = lessonOf(doc, n);
      Assert.equal(lesson.querySelectorAll("[data-step]").length, 0, `${n}: no step to tick`);
      Assert.stringContains(textOf(doc, n), "nothing to tick", `${n}: says it is to read`);
    }
    Assert.stringContains(textOf(doc, 12), ":config opens it in a tab", "lesson 12: :config");
    Assert.stringContains(textOf(doc, 12), ":source reads it at once", "and :source");
    Assert.stringContains(textOf(doc, 12), "ctrl+b ?", "the key list, which names actions");
    const example = lessonOf(doc, 12).querySelector("pre")?.textContent ?? "";
    Assert.ok(example.startsWith("[keys]\n"), "a [keys] example");
    Assert.stringContains(example, 'prefix = "ctrl+a"', "that moves the prefix");
    Assert.stringContains(textOf(doc, 13), ":theme system follows the system again", "13");
    Assert.stringContains(textOf(doc, 13), "Omarchy", "lesson 13 names Omarchy");
    for (const words of [":setup", ":whatsnew", ":update", "gl fills", "ctrl+b d lists"]) {
      Assert.stringContains(textOf(doc, 14), words, `lesson 14: ${words}`);
    }
    Assert.stringContains(textOf(doc, 14), "ctrl+b i opens Vimma's own agent", "agents");

    // Behaviour 17: the guide is the one address out of the browser, linked from lesson 14.
    const guide = lessonOf(doc, 14).querySelector("a[href^='https:']");
    Assert.equal(guide?.getAttribute("href"), GUIDE, "lesson 14 links to the guide");
    const out = new Set(
      [...doc.querySelectorAll("a[href]")]
        .map((a) => a.getAttribute("href") ?? "")
        .filter((href) => !href.startsWith("#")),
    );
    Assert.deepEqual([...out], [GUIDE], "every link out goes to the guide");

    for (const n of [13, 14]) {
      await runCommandLine(`tutor ${n}`);
      await waitUntil(() => lessonInView(doc) === `${n}`, `:tutor ${n} opens lesson ${n}`);
    }
    Assert.deepEqual(
      ticked(doc).filter((t) => /^1[234]\./.test(t)),
      [],
      "nothing is ticked in a lesson to read",
    );
    Assert.equal(Services.prefs.getStringPref(DONE, ""), "", "and nothing is finished");
    Assert.deepEqual(state().tutor.done, [], "state.tutor says the same");
    Assert.ok(!Services.prefs.prefHasUserValue(THEME_PREF), "behaviour 12: no theme was set");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

// Decision 29: a lesson to read is never finished, so past lesson 11 :tutor shows the contents
// list, where every lesson that can be finished is done, and not lesson 12 for ever after.
add_task(async function past_the_last_practice_lesson_tutor_shows_the_contents_list() {
  await SpecialPowers.pushPrefEnv({
    set: [
      [FEATURE, true],
      [DONE, "1,2,3,4,5,6,7,8,9,10,11"],
    ],
  });
  try {
    const { doc } = await openTutor("tutor");
    await waitUntil(() => lessonInView(doc) === "contents", ":tutor shows the contents list");
    const marked = (n: number) =>
      !(doc.querySelector(`#tutor-contents li[data-lesson="${n}"] .tutor-done`) as HTMLElement)
        .hidden;
    for (const n of [1, 11]) Assert.ok(marked(n), `lesson ${n} is done`);
    for (const n of [12, 13, 14]) Assert.ok(!marked(n), `lesson ${n} is to read, never done`);
    Assert.equal(
      Services.prefs.getStringPref(DONE, ""),
      "1,2,3,4,5,6,7,8,9,10,11",
      "the progress is as it was",
    );
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
  }
});

// Behaviour 10: the commands the reading lessons name show as the keys a reader bound to them,
// and the page leaves config.toml as it found it (behaviour 12).
add_task(async function a_bound_command_shows_as_its_key_and_the_file_is_untouched() {
  await SpecialPowers.pushPrefEnv({ set: [[FEATURE, true]] });
  const file = PathUtils.join(PathUtils.tempDir, `vimma-tutor-reading-${Date.now()}.toml`);
  const text = '[keys]\nedit_config = ["prefix+shift+e"]\nagent_chat = ["prefix+y"]\n';
  await IOUtils.writeUTF8(file, text);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 600000],
    ],
  });
  try {
    await ConfigHost.reload();
    const { doc } = await openTutor("tutor 12");
    await waitUntil(() => lessonInView(doc) === "12", ":tutor 12 opens lesson 12");
    Assert.stringContains(
      textOf(doc, 12),
      "ctrl+b shift+e opens it in a tab",
      "the key bound to edit_config, in place of :config",
    );
    Assert.stringContains(textOf(doc, 14), "ctrl+b y opens Vimma's own agent", "and agent_chat's");
    Assert.ok(!textOf(doc, 14).includes("ctrl+b i"), "not the default");
    Assert.equal(await IOUtils.readUTF8(file), text, "behaviour 12: config.toml is unchanged");
  } finally {
    tidy();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await SpecialPowers.popPrefEnv();
    await IOUtils.remove(file);
  }
});
