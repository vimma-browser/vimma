/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tutorial's mochitests' shared helpers (docs/specs/tutor.md): the page opened with `:tutor`,
// its ticks, the lesson in view, and the labels `f` gives its links and field. Loaded with
// Services.scriptloader.loadSubScript into the test's scope.

"use strict";

/* exported FEATURE, DONE, OPENED, TUTOR_PAGE, isPage, pageTabs, pageOf, state, ticked, lessonInView,
   tidy, openTutor, hintFor, typeLabel */
/* global waitUntil, runCommandLine, focusContent -- from head.js */

const FEATURE = "vimma.feature.tutor";
const DONE = "vimma.tutor.done";
const OPENED = "vimma.tutor.opened";
const TUTOR_PAGE = "about:vimma-tutor";

const isPage = (t: MozTabbrowserTab) => t.linkedBrowser.currentURI.specIgnoringRef === TUTOR_PAGE;
const pageTabs = (win: BrowserWindow = window as BrowserWindow) =>
  [...win.gBrowser.tabs].filter(isPage);

/**
 * The page's document once it has drawn. It loads in the parent process, so the browser has
 * its document.
 */
async function pageOf(tab: MozTabbrowserTab) {
  const browser = tab.linkedBrowser;
  await waitUntil(
    () => isPage(tab) && browser.contentDocument?.documentElement?.dataset.ready === "true",
    "the tutorial drew its lessons",
  );
  return browser.contentDocument as Document;
}

/** The focused window's state, checked against the protocol as the server sends it. */
function state() {
  const { VimmaControl } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
  );
  const { validateMessage } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/control.mjs",
  );
  const result = VimmaControl._commands.state();
  const v = validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "state" },
  );
  Assert.ok(v.valid, `the state follows the protocol: ${v.errors.join("; ")}`);
  return result;
}

const ticked = (doc: Document) =>
  (doc.documentElement.dataset.ticked ?? "").split(" ").filter(Boolean);

/**
 * The lesson whose heading is nearest the top of the page's view.
 */
function lessonInView(doc: Document) {
  const win = doc.defaultView as Window;
  const top = (el: Element) => Math.abs(el.getBoundingClientRect().top);
  const sections = [...doc.querySelectorAll("section[data-lesson]")];
  const contents = doc.getElementById("tutor-contents") as Element;
  if (win.scrollY === 0) return "contents";
  const near = sections.sort((a, b) => top(a) - top(b))[0];
  return near && top(near) < top(contents) ? near.getAttribute("data-lesson") : "contents";
}

/** Back to one tab, the progress forgotten. */
function tidy() {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  Services.prefs.clearUserPref(DONE);
  Services.prefs.clearUserPref(OPENED);
}

/**
 * Opens the page with `:tutor` from a fresh tab and returns it, drawn and with focus.
 */
async function openTutor(line = "tutor") {
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const opened = BrowserTestUtils.waitForNewTab(
    gBrowser,
    (url) => url.startsWith(TUTOR_PAGE),
    true,
  );
  await runCommandLine(line);
  const tab = await opened;
  const doc = await pageOf(tab);
  await focusContent(tab.linkedBrowser);
  return { tab, doc };
}

/** The label `f` gives `el`, a link or field on the tutorial page, with the labels drawn. */
async function hintFor(el: Element) {
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  EventUtils.synthesizeKey("f");
  await waitUntil(() => VimmaHost._hints(window)?.hints.length, "the labels are drawn");
  const hints = VimmaHost._hints(window) as HostHints;
  const r = el.getBoundingClientRect();
  const c = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  const label = hints.hints.find(
    (h) =>
      c.x >= h.target.rect.x &&
      c.x <= h.target.rect.x + h.target.rect.width &&
      c.y >= h.target.rect.y &&
      c.y <= h.target.rect.y + h.target.rect.height,
  )?.label;
  Assert.ok(label, `${el.localName} has a label`);
  return label as string;
}

const typeLabel = (label: string) => {
  for (const c of label) EventUtils.synthesizeKey(c);
};
