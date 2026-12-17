/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// about:vimma-tutor's page script (spec: docs/specs/tutor.md, behaviours 8 to 16). It runs with
// the system principal (Tutor.sys.mjs), so every part of a lesson's text goes in through
// textContent, split by core's textParts; no element is made from the text.
//
// The page only observes (decision 9): it adds no key listener, imports no host operation and
// runs no action. It reads its own scroll position, address fragment and practice field, the
// keymap in force, the lesson `:tutor` asks for and, through Tutor.sys.mjs, its tab's mode,
// whether the address bar or the page has the focus, whether the key list is open and filtered,
// the ids of its workspace's tabs and of the split it is in, and the window's workspaces by
// name; it feeds what it sees through core's checks
// (decision 10), and writes its progress through Tutor.sys.mjs, which writes nothing in a private
// window (behaviour 14). The practice field's text is read for its check and never kept.

import type { TutorCheck, TutorLesson, TutorObservation } from "../core/tutor.mjs";

type PanesSeen = Extract<TutorObservation, { kind: "panes" }>;

const { Tutor } = ChromeUtils.importESModule("chrome://browser/content/vimma/tutor/Tutor.sys.mjs");
const {
  HALVES,
  LESSONS,
  NO_CHECK,
  PRACTICE_TARGET,
  backLine,
  checkLesson,
  lessonDone,
  lessonText,
  startLesson,
  strayLine,
  strayPane,
} = ChromeUtils.importESModule("chrome://browser/content/vimma/core/tutor.mjs");
const { textParts } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/setup-steps.mjs",
);
const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);

ThemeHost.attachDocument(document);

const lessons = LESSONS as readonly TutorLesson[];

const done = new Set<number>(Tutor.done(window));
/** Each lesson's check state: a lesson finished before starts with every step ticked. */
const checks = new Map<number, TutorCheck>(
  lessons.map((l) => [
    l.n,
    done.has(l.n) ? { ...NO_CHECK, ticked: l.steps.map((s) => s.id) } : NO_CHECK,
  ]),
);

function el(tag: string, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** A line of lesson text as nodes: its keys as <kbd>, its commands as <code>, the rest text. */
function parts(text: string): Node[] {
  return textParts(text).map((p: { tag: "kbd" | "code" | null; text: string }) =>
    p.tag ? el(p.tag, {}, p.text) : document.createTextNode(p.text),
  );
}

/** The word "done" beside a step, a lesson or a contents entry (behaviour 11), hidden until then. */
const doneMark = () => {
  const mark = el("span", { class: "tutor-done" }, "done");
  mark.hidden = true;
  return mark;
};

function drawContents(): void {
  const nav = document.getElementById("tutor-contents") as HTMLElement;
  const halves = Object.entries(HALVES as Record<string, string>).map(([half, title]) => {
    const of = (LESSONS as readonly TutorLesson[]).filter((l) => l.half === half);
    // The list numbers the lessons, the second half going on from the first.
    return el(
      "div",
      { class: "tutor-half" },
      el("h2", {}, title),
      el(
        "ol",
        { start: String(of[0]?.n ?? 1) },
        ...of.map((l) =>
          el(
            "li",
            { "data-lesson": String(l.n) },
            el("a", { href: `#lesson-${l.n}` }, l.title),
            " ",
            doneMark(),
          ),
        ),
      ),
    );
  });
  nav.replaceChildren(...halves);
}

/** Lesson 2's practice links: places on this page, so following one requests nothing. */
const TARGETS = ["one", "two", "three"];
const targetId = (name: string) => `${PRACTICE_TARGET.slice(1)}${name}`;

/** Lesson 3's practice field, whose text is read for the check and never stored. */
const FIELD_ID = "tutor-field";

/**
 * Lines a lesson shows from what the window shows: lesson 7's focus key back to the tutorial
 * and its pane showing the reader's own tab (open question 1), lesson 8's workspace made.
 */
const BACK_ID = "tutor-pane-back";
const STRAY_ID = "tutor-pane-stray";
const MADE_ID = "tutor-workspace-made";
const live = (id: string) => {
  const line = el("p", { id, class: "tutor-live" });
  line.hidden = true;
  return line;
};

/** Each lesson's practice area, drawn after its text. */
function practiceOf(lesson: TutorLesson): Node[] {
  switch (lesson.n) {
    // Room to scroll through, so that the page's bottom is never in the first view.
    case 1:
      return [
        el(
          "div",
          { class: "tutor-track" },
          el("p", { class: "hint" }, "This space is here to scroll through."),
        ),
      ];
    // The links, then room before their targets, so that following one visibly moves the page.
    case 2:
      return [
        el(
          "ul",
          { class: "tutor-links" },
          ...TARGETS.map((name) =>
            el("li", {}, el("a", { href: `#${targetId(name)}` }, `Practice link ${name}`)),
          ),
        ),
        el(
          "div",
          { class: "tutor-targets" },
          ...TARGETS.map((name) =>
            el(
              "p",
              { id: targetId(name), class: "tutor-target" },
              `You followed practice link ${name} to this place on the page. Now go back, as ` +
                "the lesson's next step says.",
            ),
          ),
        ),
      ];
    case 3:
      return [
        el(
          "p",
          { class: "tutor-field" },
          el("label", { for: FIELD_ID }, "Practice field "),
          el("input", {
            id: FIELD_ID,
            type: "text",
            autocomplete: "off",
            spellcheck: "false",
          }),
        ),
      ];
    case 7:
      return [live(BACK_ID), live(STRAY_ID)];
    case 8:
      return [live(MADE_ID)];
    default:
      return [];
  }
}

function drawLesson(lesson: TutorLesson): HTMLElement {
  const text = lessonText(lesson, Tutor.keymap(), Tutor.textOptions(window));
  const id = `lesson-${lesson.n}`;
  return el(
    "section",
    { id, "data-lesson": String(lesson.n), "aria-labelledby": `${id}-title` },
    el("h2", { id: `${id}-title` }, `Lesson ${lesson.n}: ${lesson.title} `, doneMark()),
    el("p", { class: "tutor-goal" }, ...parts(text.goal)),
    ...text.tmux.map((line: string) => el("p", { class: "tutor-tmux" }, ...parts(line))),
    el(
      "ol",
      { class: "tutor-steps" },
      ...text.steps.map((s: { id: string; text: string }) =>
        el("li", { "data-step": s.id }, ...parts(s.text), " ", doneMark()),
      ),
    ),
    ...(text.notes.length
      ? [
          el(
            "ul",
            { class: "tutor-notes" },
            ...text.notes.map((n: string) => el("li", {}, ...parts(n))),
          ),
        ]
      : []),
    ...practiceOf(lesson),
  );
}

/** Shows each tick, and publishes the progress for `state.tutor` (VimmaHost.screen). */
function drawTicks(): void {
  const ticked: string[] = [];
  for (const lesson of lessons) {
    const check = checks.get(lesson.n) ?? NO_CHECK;
    for (const id of check.ticked) ticked.push(`${lesson.n}.${id}`);
    for (const step of lesson.steps) {
      const mark = document.querySelector(
        `#lesson-${lesson.n} [data-step="${step.id}"] .tutor-done`,
      );
      if (mark) (mark as HTMLElement).hidden = !check.ticked.includes(step.id);
    }
    const heading = document.querySelector(`#lesson-${lesson.n}-title .tutor-done`);
    if (heading) (heading as HTMLElement).hidden = !done.has(lesson.n);
  }
  for (const entry of document.querySelectorAll("#tutor-contents li[data-lesson]")) {
    const mark = entry.querySelector(".tutor-done") as HTMLElement | null;
    if (mark) mark.hidden = !done.has(Number((entry as HTMLElement).dataset.lesson));
  }
  const root = document.documentElement;
  root.dataset.done = [...done].sort((a, b) => a - b).join(",");
  root.dataset.ticked = ticked.join(" ");
}

/** The last split the window showed, and the focus key back to it, for drawLive. */
let split: PanesSeen | null = null;
let back: PanesSeen["back"] = null;

/** A line's text, or hidden while it has none. */
function setLine(id: string, nodes: (Node | string)[] | null): void {
  const line = document.getElementById(id);
  if (!line) return;
  line.hidden = !nodes;
  line.replaceChildren(...(nodes ?? []));
}

/**
 * Lesson 7's focus key back here once a split shows (behaviour 24) and, while a pane of it shows
 * a tab the reader had, the key that closes that pane and keeps the tab (open question 1);
 * lesson 8's workspace made, named for deletion, the only one the page ever names (decision 12).
 * The name is the reader's and goes in as text.
 */
function drawLive(): void {
  const keymap = Tutor.keymap();
  const seven = lessons.find((l) => l.n === 7) as TutorLesson;
  const eight = lessons.find((l) => l.n === 8) as TutorLesson;
  const panes = checks.get(7) ?? NO_CHECK;
  const inSplit = !!split && split.shown.length > 1 && !done.has(7);
  setLine(BACK_ID, inSplit && back ? parts(backLine(keymap, back)) : null);
  const stray = !!split && !lessonDone(seven, panes) && strayPane(panes, split);
  setLine(STRAY_ID, stray ? parts(strayLine(keymap)) : null);
  const workspaces = checks.get(8) ?? NO_CHECK;
  const made = workspaces.practice !== null ? workspaces.name : null;
  const showMade = made !== null && !lessonDone(eight, workspaces);
  setLine(
    MADE_ID,
    showMade
      ? [
          "The workspace you made is ",
          el("code", {}, made),
          ": the command that closes it is ",
          el("code", {}, `:wsdelete ${made}`),
          ".",
        ]
      : null,
  );
}

/**
 * The guide, the page's one link out of the browser (behaviour 17): an ordinary link, followed
 * only when the reader asks, and nothing is requested before.
 */
const GUIDE_URL = "https://github.com/vimma-browser/vimma/blob/main/docs/guide.md";

/** Behaviour 8: the line between the halves, after the last lesson of the first. */
const halfWay = () =>
  el(
    "p",
    { class: "tutor-bridge" },
    "You can now read and follow pages from the keyboard. The second half is the window: " +
      "tabs, panes and workspaces, after the prefix.",
  );

/** Behaviour 8: the line after the last lesson, with the link to the guide. */
const theRest = () =>
  el(
    "p",
    { class: "tutor-bridge" },
    "The first steps are done. The rest is there when you want it: find, copying, the " +
      "side panel, bookmarks, your own keys and colours, in ",
    el("a", { href: GUIDE_URL }, "the guide"),
    ".",
  );

/** Draws the page for the keymap in force; config.toml read again draws it again (behaviour 10). */
function draw(): void {
  drawContents();
  const lastOfFirst = lessons.filter((l) => l.half === "page").at(-1)?.n;
  (document.getElementById("tutor-lessons") as HTMLElement).replaceChildren(
    ...lessons.flatMap((l) => [
      drawLesson(l),
      ...(l.n === lastOfFirst ? [halfWay()] : []),
      ...(l === lessons.at(-1) ? [theRest()] : []),
    ]),
  );
  drawTicks();
  drawLive();
}

/** Says each newly ticked step once, politely (behaviour 16). */
function announce(lesson: TutorLesson, ids: readonly string[], finished: boolean): void {
  const steps = ids.map((id) => lesson.steps.findIndex((s) => s.id === id) + 1);
  const said = steps.map((n) => `Lesson ${lesson.n}: step ${n} of ${lesson.steps.length} done.`);
  if (finished) said.push(`Lesson ${lesson.n} done.`);
  (document.getElementById("tutor-announce") as HTMLElement).textContent = said.join(" ");
}

/** One observation through each lesson's checks (decision 10). */
function observe(obs: TutorObservation): void {
  if (obs.kind === "panes") {
    split = obs;
    if (obs.back) back = obs.back;
    if (obs.shown.length < 2) back = null;
  }
  let changed = false;
  for (const lesson of lessons) {
    const before = checks.get(lesson.n) ?? NO_CHECK;
    const after = checkLesson(lesson, before, obs);
    if (after === before) continue;
    checks.set(lesson.n, after);
    const fresh = after.ticked.filter((id) => !before.ticked.includes(id));
    if (!fresh.length) continue;
    changed = true;
    const finished = lessonDone(lesson, after) && !done.has(lesson.n);
    if (finished) {
      done.add(lesson.n);
      Tutor.finish(window, lesson.n);
    }
    announce(lesson, fresh, finished);
  }
  if (changed) drawTicks();
  if (obs.kind === "panes" || obs.kind === "workspaces") drawLive();
}

/** Lesson 1's checks: the page at its top, and its bottom marker in view. */
function scrolled(): void {
  const marker = document.getElementById("tutor-bottom") as HTMLElement;
  observe({
    kind: "scroll",
    top: window.scrollY <= 0,
    bottom: marker.getBoundingClientRect().top < window.innerHeight,
  });
}

/**
 * Lesson 2's checks: the address fragment after each move in the page's history. Following a
 * link and going back both fire popstate, so each history entry is marked once it has been seen:
 * an entry already marked was reached by going back or forward (core's `traversal`).
 */
function moved(): void {
  const traversal = (history.state as { tutorSeen?: unknown } | null)?.tutorSeen === true;
  if (!traversal) history.replaceState({ tutorSeen: true }, "");
  observe({ kind: "hash", hash: location.hash, traversal });
}

/** Lesson 3's check on the practice field's text. */
function typed(e: Event): void {
  if ((e.target as Element | null)?.id !== FIELD_ID) return;
  observe({ kind: "field", text: (e.target as HTMLInputElement).value });
}

/** Scrolls to the lesson `:tutor` asked for, or to the contents list (behaviour 1). */
function show(lesson: number | null): void {
  observe({ kind: "opened", lesson });
  const section = lesson !== null ? document.getElementById(`lesson-${lesson}`) : null;
  // Nothing animates (behaviour 16).
  if (section) section.scrollIntoView({ block: "start", behavior: "instant" });
  else window.scrollTo({ top: 0, behavior: "instant" });
}

draw();
const asked = Tutor.attach(window, { show, redraw: draw });
show(asked === undefined ? startLesson([...done]) : asked);
Tutor.opened(window);
history.replaceState({ tutorSeen: true }, "");
window.addEventListener("scroll", scrolled, { passive: true });
window.addEventListener("popstate", moved);
// On the document, so that a redraw's new field is read too.
document.addEventListener("input", typed);
// Lessons 3 to 8: the tab's mode, where the window's focus is, the key list, the tabs, the split
// and the workspaces, as the host has them.
Tutor.watch(window, observe);
document.documentElement.dataset.ready = "true";
