/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m1-hints.md; docs/specs/follow-link-switch.md (gF's upper-case last key)

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey, contextOf -- from head.js */
/* global windowGlobalOf, waitForMode -- from head.js */
/* global XULBrowserWindow -- a browser window global (browser.js) */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = DIR + "file_vimma_hints.html";
const MANY = DIR + "file_vimma_hints_many.html";
const MENU = DIR + "file_vimma_hints_menu.html";
const OVERLINK = DIR + "file_vimma_hints_overlink.html";
const CONSENT = DIR + "file_vimma_consent.html";
const CLIPPED = DIR + "file_vimma_hints_clipped.html";
const DELEGATED = DIR + "file_vimma_hints_delegated.html";
const BOARD = DIR + "file_vimma_hints_board.html";
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);
const { HintOverlay } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/hint-overlay.mjs",
);
const { ThemeHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ui/theme-host.mjs",
);

/** How long the parent waits for a frame's targets (VimmaActors). */
const FRAME_TIMEOUT_PREF = "vimma.hints.frameTimeoutMs";

/** Elements of file_vimma_hints.html that get a label with `f`; `framed` is in the iframe. */
const TARGETS = [
  ...["home", "l1", "l2", "l3", "field", "button", "role", "listener", "row", "rowcheck"],
  "shadow",
];
/** The links among them and `framed`: the only targets of `F`. */
const LINKS = ["home", "l1", "l2", "l3", "shadow", "framed"];

/** A bare key with no binding in normal mode: it reaches the page and flushes earlier events. */
const UNBOUND = "z";

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

/** The window's mode, as the host's dispatcher state has it. */
const windowMode = () => VimmaHost._mode(found(VimmaHost._state(window)));

/**
 * Opens `url` in a new tab with content focus, records the page's keydowns and its DOM
 * mutations, waits for normal mode, then runs `fn`.
 */
async function withPage(url: string, fn: (browser: XULBrowserElement) => Promise<void>) {
  // Generous for the tasks that expect the framed link: a loaded CI runner can be slow to
  // answer. The busy-frame task sets the shipped default back.
  await SpecialPowers.pushPrefEnv({ set: [[FRAME_TIMEOUT_PREF, 5000]] });
  await BrowserTestUtils.withNewTab(url, async (browser) => {
    await recordPageKeys(browser);
    await recordMutations(browser);
    await focusContent(browser);
    await waitForMode(browser, "normal");
    try {
      await fn(browser);
    } finally {
      // Never leave hint mode on for the next task.
      if (VimmaHost._hints(window)) EventUtils.synthesizeKey("KEY_Escape");
    }
  });
}

/**
 * A MutationObserver in the page over everything, including attributes and the open shadow
 * root, so the test can tell whether anything Vimma drew is visible to the page.
 */
async function recordMutations(browser: XULBrowserElement) {
  await SpecialPowers.spawn(browser, [], () => {
    const win = content.wrappedJSObject;
    win.vimmaMutations = [];
    const observer = new content.MutationObserver((records) => {
      for (const r of records) win.vimmaMutations.push(`${r.type} ${r.target.nodeName}`);
    });
    const options = { subtree: true, childList: true, attributes: true, characterData: true };
    observer.observe(content.document, options);
    const host = content.document.getElementById("host");
    if (host?.shadowRoot) observer.observe(host.shadowRoot, options);
    win.vimmaObserver = observer;
  });
}

function mutations(browser: XULBrowserElement) {
  return SpecialPowers.spawn(browser, [], () => {
    const win = content.wrappedJSObject;
    win.vimmaObserver.takeRecords().forEach((r: MutationRecord) => win.vimmaMutations.push(r.type));
    return [...win.vimmaMutations];
  });
}

/** The labels drawn in chrome, as their text, in document order. */
function drawnLabels() {
  const overlay = document.getElementById("vimma-hints");
  if (!overlay) return [];
  const shown = [...overlay.querySelectorAll(".vimma-hint:not([hidden])")] as HTMLElement[];
  return shown.map((el) => el.dataset.label);
}

/** Presses `f` (or `gF`, or `F`) and waits for the labels. */
async function startHints(key = "f") {
  for (const k of key) EventUtils.synthesizeKey(k, k === "F" ? { shiftKey: true } : {});
  await TestUtils.waitForCondition(
    () => VimmaHost._hints(window)?.hints.length && drawnLabels().length,
    "hints are drawn",
  );
  // The wait above read its labels.
  return VimmaHost._hints(window) as HostHints;
}

function type(label: string) {
  for (const c of label) EventUtils.synthesizeKey(c);
}

/**
 * Each element's centre in the top page's CSS pixels, by id; `framed` is inside the iframe.
 */
async function centres(
  browser: XULBrowserElement,
  ids: string[],
): Promise<Record<string, { x: number; y: number }>> {
  const top = await SpecialPowers.spawn(browser, [ids], (list) => {
    const doc = content.document;
    const out: Record<string, { x: number; y: number }> = {};
    for (const id of list) {
      // The fixture has #host with an open shadow root; a read through a missing one throws.
      const host = doc.getElementById("host") as HTMLElement;
      const el = doc.getElementById(id) ?? (host.shadowRoot as ShadowRoot).getElementById(id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      out[id] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    const f = (doc.getElementById("frame") as HTMLElement).getBoundingClientRect();
    out.frame = { x: f.x, y: f.y };
    return out;
  });
  const frameBC = contextOf(browser).children[0];
  const inner = await SpecialPowers.spawn(frameBC, [], () => {
    const framed = content.document.getElementById("framed") as HTMLElement;
    const r = framed.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  top.framed = { x: top.frame.x + inner.x, y: top.frame.y + inner.y };
  return top;
}

/**
 * The label of the innermost hint whose target rect holds the element's centre, or undefined.
 * Innermost: a control inside a clickable row is under both rects.
 * @param hints VimmaHost._hints(window)
 */
function labelAt(hints: HostHints, c: { x: number; y: number }): string | undefined {
  const area = (h: HostHint) => h.target.rect.width * h.target.rect.height;
  return hints.hints
    .filter(
      (h) =>
        c.x >= h.target.rect.x &&
        c.x <= h.target.rect.x + h.target.rect.width &&
        c.y >= h.target.rect.y &&
        c.y <= h.target.rect.y + h.target.rect.height,
    )
    .sort((a, b) => area(a) - area(b))[0]?.label;
}

/**
 * The label `f` (or `gF`) gives the element with this id.
 */
async function labelFor(browser: XULBrowserElement, id: string, key: string = "f") {
  const hints = await startHints(key);
  const label = labelAt(hints, (await centres(browser, [id]))[id]);
  Assert.ok(label, `${id} has a label`);
  return label as string;
}

/**
 * A label as the user sees it: its text with the case its style draws it in.
 */
function seenLabel(label: string) {
  const el = document.querySelector(
    `#vimma-hints .vimma-hint[data-label="${label}"]`,
  ) as HTMLElement;
  const transform = window.getComputedStyle(el).textTransform;
  const text = el.textContent as string;
  if (transform === "uppercase") return text.toUpperCase();
  Assert.equal(transform, "none", "labels are drawn upper case or as they are");
  return text;
}

/**
 * Types a label character by character as seen, with Shift on each upper-case letter.
 */
function typeAsSeen(seen: string) {
  for (const c of seen) {
    const upper = c !== c.toLowerCase();
    EventUtils.synthesizeKey(c, upper ? { shiftKey: true } : {});
  }
}

/**
 * `seen` with its last character upper case, as a user types `sD` to go there.
 */
function upperLastSeen(seen: string) {
  return seen.slice(0, -1) + seen.slice(-1).toUpperCase();
}

add_task(async function f_labels_every_visible_target_and_nothing_else() {
  await withPage(PAGE, async (browser) => {
    const hints = await startHints();
    const all = [...TARGETS, "framed"];
    Assert.equal(hints.hints.length, all.length, `${all.length} targets on screen`);
    Assert.equal(windowMode(), "hint", "hint mode");
    const labels = hints.hints.map((h) => h.label);
    Assert.deepEqual(drawnLabels().sort(), [...labels].sort(), "every label is drawn in chrome");
    for (const l of labels) Assert.equal(seenLabel(l), l.toUpperCase(), "f draws upper case");
    for (const a of labels) {
      for (const b of labels) {
        if (a !== b) Assert.ok(!b.startsWith(a), `${a} is not a prefix of ${b}`);
      }
    }
    const at = await centres(browser, [...all, "covered", "far1", "far2", "plain", "invisible"]);
    for (const id of all) Assert.ok(labelAt(hints, at[id]), `${id} has a label`);
    Assert.equal(new Set(all.map((id) => labelAt(hints, at[id]))).size, all.length, "one each");
    for (const id of ["covered", "far1", "far2", "plain", "invisible"]) {
      Assert.equal(labelAt(hints, at[id]), undefined, `${id} has no label`);
    }
  });
});

add_task(async function a_label_follows_the_link() {
  await withPage(PAGE, async (browser) => {
    const label = await labelFor(browser, "l2");
    const loaded = BrowserTestUtils.browserLoaded(browser, false, (url) => url.endsWith("?to=2"));
    type(label);
    await loaded;
    Assert.ok(found(browser.currentURI).spec.endsWith("?to=2"), "followed l2");
    Assert.strictEqual(VimmaHost._hints(window), null, "hints are gone");
  });
});

/**
 * The mouse events a link of file_vimma_hints_overlink.html got, in order.
 */
function linkEvents(browser: XULBrowserElement, id: string): Promise<string[]> {
  return SpecialPowers.spawn(browser, [id], (link) =>
    [...content.wrappedJSObject.seen].filter((e) => e.startsWith(`${link}:`)),
  );
}

/**
 * The label `f` gives the element with this id, on a page without frames.
 */
async function pageLabelFor(browser: XULBrowserElement, id: string) {
  const hints = await startHints();
  const label = labelAt(hints, (await pageCentres(browser, [id]))[id]);
  Assert.ok(label, `${id} has a label`);
  return label as string;
}

// Issue #1309: the link preview showed the URL of a link followed with a label until the page
// loaded another document, as if the pointer still rested on the link.
add_task(async function following_a_link_leaves_no_url_in_the_link_preview() {
  await withPage(OVERLINK, async (browser) => {
    for (const id of ["stay", "hash"]) {
      type(await pageLabelFor(browser, id));
      await TestUtils.waitForCondition(
        async () => (await linkEvents(browser, id)).includes(`${id}:click`),
        `${id} got its click`,
      );
      // A round trip through the page: what the page sent the parent before it has arrived.
      await SpecialPowers.spawn(browser, [], () => {});
      Assert.equal(XULBrowserWindow.overLink, "", `${id}: the link preview shows no URL`);
      // A menu that opened on the hover stays open: the page sees the pointer stay on the link.
      Assert.deepEqual(
        await linkEvents(browser, id),
        [`${id}:mouseover`, `${id}:click`],
        `${id}: the page got no mouseout or mouseleave`,
      );
      Assert.equal(VimmaHost._browserMode(browser), "normal", `${id}: back in normal mode`);
    }
    Assert.ok(found(browser.currentURI).spec.endsWith("#x"), "the same-document link went to #x");
    const loaded = BrowserTestUtils.browserLoaded(browser, false, (u) => u.endsWith("?to=away"));
    type(await pageLabelFor(browser, "away"));
    await loaded;
    // A top-level load clears the preview by itself (browser.js onLocationChange): this guards
    // the ordinary case, the two links above are the ones the fix is for.
    Assert.equal(XULBrowserWindow.overLink, "", "away: the link preview shows no URL");
  });
});

add_task(async function a_label_in_a_shadow_root_and_in_a_cross_origin_frame() {
  await withPage(PAGE, async (browser) => {
    const frameBC = contextOf(browser).children[0];
    const framed = await labelFor(browser, "framed");
    const frameLoaded = BrowserTestUtils.browserLoaded(browser, true, (u) =>
      u.endsWith("?to=framed"),
    );
    type(framed);
    await frameLoaded;
    Assert.ok(
      !!windowGlobalOf(frameBC).documentURI?.spec.endsWith("?to=framed"),
      "the frame followed its link",
    );
    Assert.ok(
      found(browser.currentURI).spec.endsWith("file_vimma_hints.html"),
      "the top page did not",
    );

    await focusContent(browser);
    const shadow = await labelFor(browser, "shadow");
    const loaded = BrowserTestUtils.browserLoaded(browser, false, (u) => u.endsWith("?to=shadow"));
    type(shadow);
    await loaded;
  });
});

add_task(async function a_label_clicks_buttons_and_listeners() {
  await withPage(PAGE, async (browser) => {
    type(await labelFor(browser, "button"));
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => !!content.wrappedJSObject.buttonClicked),
      "the button got a click",
    );
    type(await labelFor(browser, "listener"));
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => !!content.wrappedJSObject.listenerClicked),
      "the element with a click listener got a click",
    );
    Assert.equal(VimmaHost._browserMode(browser), "normal", "still normal");
  });
});

add_task(async function a_label_on_an_input_focuses_it_and_enters_insert() {
  await withPage(PAGE, async (browser) => {
    type(await labelFor(browser, "field"));
    await waitForMode(browser, "insert");
    Assert.equal(
      await SpecialPowers.spawn(browser, [], () => (content.document.activeElement as Element).id),
      "field",
      "the input has focus",
    );
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(
          browser,
          [],
          () => (content.document.getElementById("field") as HTMLInputElement).value,
        ),
      "j types into the field",
    );
  });
});

add_task(async function gF_opens_the_link_in_a_background_tab() {
  await withPage(PAGE, async (browser) => {
    const hints = await startHints("gF");
    Assert.equal(hints.action, "hint.follow_new_tab", "gF is background-tab hints");
    Assert.equal(hints.hints.length, LINKS.length, "gF labels links only");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "cancelled");

    const selected = gBrowser.selectedTab;
    const label = await labelFor(browser, "l3", "gF");
    // gF reads the case typed, so it draws the background form: typing what is seen opens there.
    const seen = seenLabel(label);
    Assert.equal(seen, label.toLowerCase(), "gF draws its labels lower case");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, (u) => u.endsWith("?to=3"), true);
    typeAsSeen(seen);
    const tab = await opened;
    Assert.equal(gBrowser.selectedTab, selected, "the new tab opened in the background");
    Assert.equal(tab.userContextId, selected.userContextId, "in the same container");
    Assert.ok(found(browser.currentURI).spec.endsWith("file_vimma_hints.html"), "this tab stayed");
    BrowserTestUtils.removeTab(tab);
  });
});

/**
 * `label` typed with its last character upper case (with Shift), as a user types `sD`.
 */
function typeUpperLast(label: string) {
  type(label.slice(0, -1));
  EventUtils.synthesizeKey(label.slice(-1).toUpperCase(), { shiftKey: true });
}

/**
 * Opens l3 from `gF`'s labels (or `key`'s), typed by `typeLabel`; returns the new tab.
 */
async function openL3(
  browser: XULBrowserElement,
  typeLabel: (label: string) => void,
  key: string = "gF",
) {
  const label = await labelFor(browser, "l3", key);
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, (u) => u.endsWith("?to=3"), true);
  typeLabel(label);
  return opened;
}

add_task(async function gF_with_an_upper_case_last_key_opens_and_selects_the_tab() {
  await withPage(PAGE, async (browser) => {
    const hinted = gBrowser.selectedTab;
    const tab = await openL3(browser, (l) => typeAsSeen(upperLastSeen(seenLabel(l))));
    await TestUtils.waitForCondition(() => gBrowser.selectedTab === tab, "the new tab is selected");
    Assert.equal(tab.userContextId, hinted.userContextId, "in the hinted tab's container");
    Assert.equal(tab.owner, hinted, "the hinted tab owns it");
    const at = (t: MozTabbrowserTab) => gBrowser.tabs.indexOf(t);
    Assert.greater(at(tab), at(hinted), "after the hinted tab in the strip");
    Assert.ok(
      found(browser.currentURI).spec.endsWith("file_vimma_hints.html"),
      "the hinted tab stayed",
    );
    await focusContent(tab.linkedBrowser);
    await waitForMode(tab.linkedBrowser, "normal");
    const closed = BrowserTestUtils.waitForTabClosing(tab);
    EventUtils.synthesizeKey("x");
    await closed;
    await TestUtils.waitForCondition(() => gBrowser.selectedTab === hinted, "x returns to it");
  });
});

add_task(async function gF_ignores_loadInBackground() {
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.loadInBackground", false]] });
  await withPage(PAGE, async (browser) => {
    const hinted = gBrowser.selectedTab;
    const tab = await openL3(browser, type);
    Assert.equal(gBrowser.selectedTab, hinted, "lower case: still in the background");
    BrowserTestUtils.removeTab(tab);
  });
  await SpecialPowers.pushPrefEnv({ set: [["browser.tabs.loadInBackground", true]] });
  await withPage(PAGE, async (browser) => {
    const tab = await openL3(browser, typeUpperLast);
    await TestUtils.waitForCondition(() => gBrowser.selectedTab === tab, "upper case: switched");
    BrowserTestUtils.removeTab(tab);
  });
  await SpecialPowers.popPrefEnv();
  await SpecialPowers.popPrefEnv();
});

add_task(async function the_switching_action_selects_the_tab_in_either_case() {
  const mac = Services.appinfo.OS === "Darwin";
  VimmaHost.configure({
    keymap: compileKeymap({ modal: { normal: { gl: "hint.follow_new_tab_fg" } } }, { mac }),
  });
  try {
    for (const typeLabel of [type, typeUpperLast]) {
      await withPage(PAGE, async (browser) => {
        const hints = await startHints("gl");
        Assert.equal(hints.action, "hint.follow_new_tab_fg", "the switching action's hints");
        Assert.equal(hints.hints.length, LINKS.length, "it labels links only");
        EventUtils.synthesizeKey("KEY_Escape");
        await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "cancelled");
        const tab = await openL3(browser, typeLabel, "gl");
        await TestUtils.waitForCondition(() => gBrowser.selectedTab === tab, "switched");
        BrowserTestUtils.removeTab(tab);
      });
    }
  } finally {
    VimmaHost.configure({ keymap: compileKeymap({}, { mac }) });
  }
});

add_task(async function gF_on_a_link_it_will_not_open_says_so_and_opens_nothing() {
  const notice = () => document.getElementById("vimma-notice")?.textContent ?? "";
  await withPage(PAGE, async (browser) => {
    // Links whose scheme gF does not open in a new tab: the page's own script, and a browser page.
    await SpecialPowers.spawn(browser, [], () => {
      (content.document.querySelector("main") as HTMLElement).insertAdjacentHTML(
        "afterbegin",
        '<p><a id="js" href="javascript:void 0">script</a> <a id="about" href="about:robots">robots</a></p>',
      );
    });
    for (const id of ["js", "about"]) {
      const tabs = gBrowser.tabs.length;
      const label = await labelFor(browser, id, "gF");
      VimmaHost._state(window)?.notice.hide();
      type(label);
      await TestUtils.waitForCondition(
        () => notice() === "gF opens only web and file links in a new tab",
        `${id}: the status bar says why nothing opened`,
      );
      await TestUtils.waitForTick();
      Assert.equal(gBrowser.tabs.length, tabs, `${id}: no tab opened`);
      Assert.ok(
        found(browser.currentURI).spec.endsWith("file_vimma_hints.html"),
        "this tab stayed",
      );
    }
  });
});

add_task(async function the_status_bar_shows_both_outcomes_in_gF() {
  const segment = () =>
    document.querySelector('#vimma-statusbar [data-segment="hint"]')?.textContent ?? null;
  // More links in view than the hint alphabet has keys, so that some labels take two keys and
  // a typed prefix leaves several of them.
  await withPage(MANY, async () => {
    const hints = await startHints("gF");
    const first = hints.hints[0].label;
    const upper = first.slice(0, -1) + first.slice(-1).toUpperCase();
    await TestUtils.waitForCondition(
      () => segment() === `${first} background · ${upper} go there`,
      "the bar names both outcomes",
    );
    const long = hints.hints.find((h) => h.label.length > 1);
    Assert.ok(long, "some labels have two keys");
    const prefix = found(long).label[0];
    type(prefix);
    const next = found(hints.hints.find((h) => h.label.startsWith(prefix))).label;
    await TestUtils.waitForCondition(
      () => segment()?.startsWith(`${next} background`),
      "it follows the typed prefix",
    );
    const typed = document.querySelector(".vimma-hint-typed") as HTMLElement;
    Assert.equal(window.getComputedStyle(typed).textTransform, "none", "the typed part too");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => segment() === null, "gone when hint mode ends");
    await startHints("f");
    Assert.equal(segment(), null, "f has no hint segment");
  });
});

add_task(async function esc_cancels_and_backspace_restores_the_filter() {
  await withPage(PAGE, async (browser) => {
    const hints = await startHints();
    const all = hints.hints.length;
    const long = hints.hints.filter((h) => h.label.length > 1);
    Assert.greater(long.length, 1, "some labels have two keys");
    const first = long[0].label[0];
    type(first);
    await TestUtils.waitForCondition(
      () => drawnLabels().length === long.length,
      `typing ${first} leaves ${long.length} labels`,
    );
    Assert.equal(found(VimmaHost._hints(window)).typed, first, "the filter");
    EventUtils.synthesizeKey("KEY_Backspace");
    await TestUtils.waitForCondition(() => drawnLabels().length === all, "backspace restores all");
    Assert.equal(found(VimmaHost._hints(window)).typed, "", "the filter is empty");

    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "Esc leaves hint mode");
    Assert.deepEqual(drawnLabels(), [], "the labels are gone");
    Assert.equal(windowMode(), "normal", "back in normal");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is normal");
    Assert.deepEqual(
      await (async () => {
        EventUtils.synthesizeKey(UNBOUND);
        Assert.ok(await waitForPageKey(browser, [UNBOUND]), `the page received ${UNBOUND}`);
        return pageKeys(browser);
      })(),
      [UNBOUND],
      "the page saw none of f, the label keys, Backspace or Esc",
    );
  });
});

add_task(async function the_status_bar_shows_hint_mode_while_labels_are_up() {
  const badge = () =>
    document.querySelector('#vimma-statusbar [data-segment="mode"]')?.textContent ?? null;
  await withPage(PAGE, async () => {
    await TestUtils.waitForCondition(() => badge() === "NORMAL", "the badge reads NORMAL");
    await startHints();
    await TestUtils.waitForCondition(() => badge() === "HINT", "the badge reads HINT");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => badge() === "NORMAL", "Esc: the badge reads NORMAL");
  });
  // With no targets, hint mode ends when the collection does, with no key to update the bar:
  // a page with nothing to hint but a busy frame, so the collection ends at the frame timeout.
  await withPage(DIR + "file_vimma_hints_frame.html?empty", async (browser) => {
    await SpecialPowers.pushPrefEnv({ clear: [[FRAME_TIMEOUT_PREF]] });
    const frameUrl = PAGE.replace("example.com", "example.org").replace(
      "file_vimma_hints.html",
      "file_vimma_hints_frame.html",
    );
    await SpecialPowers.spawn(browser, [frameUrl], async (url) => {
      const doc = content.document;
      (doc.getElementById("framed") as HTMLElement).remove();
      const frame = doc.createElement("iframe");
      frame.src = url;
      const loaded = new Promise((r) => frame.addEventListener("load", r, { once: true }));
      doc.body.append(frame);
      await loaded;
    });
    await SpecialPowers.spawn(contextOf(browser).children[0], [], () => {
      content.setTimeout(() => {
        const end = Date.now() + 2000;
        while (Date.now() < end);
      }, 50);
    });
    await new Promise((r) => setTimeout(r, 200));
    await TestUtils.waitForCondition(() => badge() === "NORMAL", "the badge reads NORMAL");
    const runs = VimmaHost._hintRuns;
    EventUtils.synthesizeKey("f");
    await TestUtils.waitForCondition(() => VimmaHost._hintRuns > runs, "the collection finished");
    await TestUtils.waitForCondition(
      () => badge() === "NORMAL",
      "no targets: the badge is back to NORMAL",
      100,
      20,
    );
  });
});

add_task(async function the_page_cannot_observe_the_hints() {
  await withPage(PAGE, async (browser) => {
    const hints = await startHints();
    type(found(hints.hints.find((h) => h.label.length > 1)).label[0]);
    await TestUtils.waitForCondition(() => VimmaHost._hints(window)?.typed, "filtered");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "cancelled");
    Assert.deepEqual(await mutations(browser), [], "no DOM mutation in the page");
    Assert.ok(
      !(await SpecialPowers.spawn(browser, [], () =>
        content.document.querySelector("[class*=vimma], [id*=vimma]"),
      )),
      "nothing of Vimma's in the page",
    );
  });
});

add_task(async function no_targets_stays_in_normal() {
  await withPage(DIR + "file_vimma_hints_frame.html?empty", async (browser) => {
    await SpecialPowers.spawn(browser, [], () =>
      (content.document.getElementById("framed") as HTMLElement).remove(),
    );
    const runs = VimmaHost._hintRuns;
    EventUtils.synthesizeKey("f");
    await TestUtils.waitForCondition(() => VimmaHost._hintRuns > runs, "the collection finished");
    EventUtils.synthesizeKey(UNBOUND);
    Assert.ok(await waitForPageKey(browser, [UNBOUND]), "the next key reaches the page");
    Assert.strictEqual(VimmaHost._hints(window), null, "no hint mode");
    Assert.equal(windowMode(), "normal", "normal");
  });
});

add_task(async function a_busy_frame_does_not_hold_up_the_hints() {
  await withPage(PAGE, async (browser) => {
    await SpecialPowers.pushPrefEnv({ clear: [[FRAME_TIMEOUT_PREF]] });
    const frameBC = contextOf(browser).children[0];
    // The cross-origin frame's process spins for 3 s, after this reply.
    await SpecialPowers.spawn(frameBC, [], () => {
      content.setTimeout(() => {
        const end = Date.now() + 3000;
        while (Date.now() < end);
      }, 50);
    });
    await new Promise((r) => setTimeout(r, 200));
    const t0 = performance.now();
    const hints = await startHints();
    const waited = performance.now() - t0;
    info(`labels after ${waited.toFixed(0)} ms with a busy frame`);
    Assert.less(waited, 1500, "the labels do not wait for the busy frame");
    const at = await centres(browser, TARGETS);
    Assert.equal(hints.hints.length, TARGETS.length, "every target but the framed link");
    const label = labelAt(hints, at.l1);
    Assert.ok(label, "l1 has a label");
    const loaded = BrowserTestUtils.browserLoaded(browser, false, (u) => u.endsWith("?to=1"));
    type(label as string);
    await loaded;
  });
});

add_task(async function labels_sit_on_their_targets_at_150_percent_zoom() {
  await withPage(PAGE, async (browser) => {
    const ratio = await SpecialPowers.spawn(browser, [], () => content.devicePixelRatio);
    browser.fullZoom = 1.5;
    try {
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [ratio],
            (r) => Math.abs(content.devicePixelRatio - 1.5 * r) < 0.01,
          ),
        "the page is zoomed",
      );
      const hints = await startHints();
      const at = await SpecialPowers.spawn(browser, [["l1", "button", "field"]], (ids) =>
        ids.map((id) => {
          const el = content.document.getElementById(id) as HTMLElement;
          const r = el.getBoundingClientRect();
          return { id, x: r.x, y: r.y, cx: r.x + r.width / 2, cy: r.y + r.height / 2 };
        }),
      );
      const box = browser.getBoundingClientRect();
      for (const t of at) {
        const label = labelAt(hints, { x: t.cx, y: t.cy });
        Assert.ok(label, `${t.id} has a label`);
        const el = found(document.querySelector(`#vimma-hints .vimma-hint[data-label="${label}"]`));
        const r = el.getBoundingClientRect();
        Assert.lessOrEqual(Math.abs(r.left - (box.left + t.x * 1.5)), 1.5, `${t.id}: label left`);
        Assert.lessOrEqual(Math.abs(r.top - (box.top + t.y * 1.5)), 1.5, `${t.id}: label top`);
      }
    } finally {
      browser.fullZoom = 1;
    }
  });
});

add_task(async function a_collection_in_one_window_leaves_another_windows_alone() {
  await withPage(PAGE, async (browser) => {
    const win2 = await BrowserTestUtils.openNewBrowserWindow();
    try {
      const browser2 = win2.gBrowser.selectedBrowser;
      BrowserTestUtils.startLoadingURIString(browser2, PAGE);
      await BrowserTestUtils.browserLoaded(browser2);
      // Both in flight at once: the second window's must not void the first's.
      const [one, two] = await Promise.all([
        VimmaActors.collectHints(browser, "hint.follow"),
        VimmaActors.collectHints(browser2, "hint.follow"),
      ]);
      Assert.equal(one.length, TARGETS.length + 1, "the first window got its targets");
      Assert.equal(two.length, TARGETS.length + 1, "and so did the second");
    } finally {
      await BrowserTestUtils.closeWindow(win2);
      await SimpleTest.promiseFocus(window);
    }
  });
});

add_task(async function collection_of_2000_links_stays_within_budget() {
  // Generous, to catch an order-of-magnitude regression without flaking on a loaded runner
  // (docs/specs/m1-hints.md, Performance, has the measured numbers). A screenful of links
  // must stay fast; 2,000 targets all on screen is the extreme case.
  const BUDGETS_MS: Record<string, number> = { "?dense": 1000, "": 250 };
  for (const variant of ["?dense", ""]) {
    const BUDGET_MS = BUDGETS_MS[variant];
    await withPage(MANY + variant, async (browser) => {
      const times = [];
      let count = 0;
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        const targets = await VimmaActors.collectHints(browser, "hint.follow");
        times.push(performance.now() - t0);
        count = targets.length;
      }
      times.sort((a, b) => a - b);
      const median = times[2];
      const child = VimmaActors._lastCollectMs;
      info(
        `2000 links${variant}: ${count} targets, median ${median.toFixed(1)} ms round trip, ` +
          `child ${child.toFixed(1)} ms; all: ${times.map((t) => t.toFixed(1)).join(", ")}`,
      );
      if (variant) Assert.equal(count, 2000, "all 2000 are on screen");
      else Assert.greater(count, 10, "the first screenful");
      Assert.less(median, BUDGET_MS, `collection under ${BUDGET_MS} ms`);
      const hints = await startHints();
      Assert.equal(drawnLabels().length, count, "every label is drawn");
      const overlay = new HintOverlay(window);
      const t1 = performance.now();
      overlay.show(browser, hints.hints);
      found(overlay.layer).getBoundingClientRect(); // flush style and layout of the labels
      const drawMs = performance.now() - t1;
      overlay.hide();
      info(`2000 links${variant}: drawing ${count} labels took ${drawMs.toFixed(1)} ms`);
      Assert.less(drawMs, 1000, "drawing under 1000 ms");
      Assert.ok(
        hints.hints.every((h) => h.label.length <= 4),
        "short labels",
      );
    });
  }
});

/** The entries of the open menu in file_vimma_hints_menu.html: every one gets a label. */
const MENU_ENTRIES = ["settings", "language", "help", "upgrade", "learn", "logout"];
/**
 * Its elements that must not get one: the menu's header, a hidden entry and the page under the
 * modal menu. The menu and its item wrapper hold the entries: the label count rules them out.
 */
const MENU_NONE = ["email", "hidden", "chats", "projects", "recent", "account"];

/**
 * Opens the menu fixture and waits for its open animation to end.
 */
function withMenu(fn: (browser: XULBrowserElement) => Promise<void>) {
  return withPage(MENU, async (browser) => {
    await SpecialPowers.spawn(browser, [], async () => {
      const menu = content.document.getElementById("menu") as HTMLElement;
      await Promise.all(menu.getAnimations().map((a) => a.finished));
    });
    await fn(browser);
  });
}

/**
 * Each element's centre in the page's CSS pixels, by id.
 */
function pageCentres(
  browser: XULBrowserElement,
  ids: string[],
): Promise<Record<string, { x: number; y: number }>> {
  return SpecialPowers.spawn(browser, [ids], (list) => {
    const out: Record<string, { x: number; y: number }> = {};
    for (const id of list) {
      const el = content.document.getElementById(id) as HTMLElement;
      const r = el.getBoundingClientRect();
      out[id] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return out;
  });
}

add_task(async function every_entry_of_an_open_dropdown_menu_gets_a_label() {
  await withMenu(async (browser) => {
    const hints = await startHints();
    const at = await pageCentres(browser, [...MENU_ENTRIES, ...MENU_NONE]);
    for (const id of MENU_ENTRIES) Assert.ok(labelAt(hints, at[id]), `${id} has a label`);
    for (const id of MENU_NONE) Assert.equal(labelAt(hints, at[id]), undefined, `${id} has none`);
    Assert.equal(hints.hints.length, MENU_ENTRIES.length, "one label per entry and no other");
  });
});

// A new selected tab's page can be loaded before the parent lays out its <browser> (#762), so a
// menu placed at load time is placed in a 0 by 0 viewport. The page must place it again once the
// viewport has its size, as Floating UI does, or the entries sit above the viewport (#605).
// Pausing the chrome refresh driver holds that layout back, as a busy macOS runner did.
add_task(async function a_menu_opened_in_a_tab_not_sized_yet_gets_its_labels() {
  // With Firefox's toolbar shown: with it hidden, the default (toolbar-toggle decision 3), the
  // window is laid out before the new tab's page loads even with the refresh driver paused, so
  // the page loads with its size and the race this reproduces does not happen.
  let tab: MozTabbrowserTab | undefined;
  try {
    await SpecialPowers.pushPrefEnv({ set: [["vimma.ui.toolbar.hidden", false]] });
    const utils = window.windowUtils;
    registerCleanupFunction(() => utils.restoreNormalRefresh());
    utils.advanceTimeAndRefresh(0);
    tab = gBrowser.addTab(MENU, {
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    gBrowser.selectedTab = tab;
    const browser = tab.linkedBrowser;
    try {
      await BrowserTestUtils.browserLoaded(browser, false, MENU);
      const size = await SpecialPowers.spawn(browser, [], () => content.innerHeight);
      Assert.equal(size, 0, "the page loaded before the parent sized it");
    } finally {
      utils.restoreNormalRefresh();
    }
    try {
      await TestUtils.waitForCondition(
        () => SpecialPowers.spawn(browser, [], () => content.innerHeight > 0),
        "the page gets its size",
      );
      await SpecialPowers.spawn(browser, [], async () => {
        const menu = content.document.getElementById("menu") as HTMLElement;
        await Promise.all(menu.getAnimations().map((a) => a.finished));
      });
      await focusContent(browser);
      await waitForMode(browser, "normal");
      const hints = await startHints();
      const at = await pageCentres(browser, MENU_ENTRIES);
      for (const id of MENU_ENTRIES) Assert.ok(labelAt(hints, at[id]), `${id} has a label`);
      Assert.equal(hints.hints.length, MENU_ENTRIES.length, "one label per entry");
    } finally {
      if (VimmaHost._hints(window)) EventUtils.synthesizeKey("KEY_Escape");
      if (tab) BrowserTestUtils.removeTab(tab);
    }
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_label_clicks_a_menu_entry_with_only_a_listener() {
  await withMenu(async (browser) => {
    const hints = await startHints();
    const label = labelAt(hints, (await pageCentres(browser, ["logout"])).logout);
    Assert.ok(label, "logout has a label");
    type(label as string);
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => content.wrappedJSObject.clicked === "logout"),
      "the entry got a click",
    );
  });
});

/**
 * Each control's centre in the consent fixture (inside its banner's root, light or shadow), by
 * id. A switch drawn by its <label> over a zero-size checkbox is reached through the label.
 */
function consentCentres(
  browser: XULBrowserElement,
  ids: string[],
): Promise<Record<string, { x: number; y: number }>> {
  return SpecialPowers.spawn(browser, [ids], (list) => {
    const root = content.wrappedJSObject.consentRoot;
    const out: Record<string, { x: number; y: number }> = {};
    for (const id of list) {
      const el = root.querySelector(`#${id}`);
      const r = (el.closest(".track") ?? el).getBoundingClientRect();
      out[id] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return out;
  });
}

/**
 * Whether each switch of the consent fixture is on, by id.
 */
function switchesOn(browser: XULBrowserElement, ids: string[]) {
  return SpecialPowers.spawn(browser, [ids], (list) => {
    const root = content.wrappedJSObject.consentRoot;
    return list.map((id) => {
      const el = root.querySelector(`#${id}`);
      return el.localName === "input" ? el.checked : el.getAttribute("aria-checked") === "true";
    });
  });
}

// A cookie banner's settings layer (issue #864): the buttons and every switch kind the consent
// platforms draw get a label and turn on from it. `G` goes to the end of the list of categories
// while focus is still in the layer's header, outside the list, so the last switches come on
// screen with labels of their own; a label on a switch drawn by its <label> then focuses its
// checkbox, which is why that kind comes last.
for (const shape of ["region", "shadow"]) {
  add_task(async function every_switch_and_button_of_a_cookie_settings_layer_gets_a_label() {
    await SpecialPowers.pushPrefEnv({ set: [["general.smoothScroll", false]] });
    await withPage(`${CONSENT}?${shape}`, async (browser) => {
      const ids = ["c0", "c1", "c2", "close", "deny", "save", "allow"];
      let hints = await startHints();
      let at = await consentCentres(browser, ids);
      for (const id of ids) Assert.ok(labelAt(hints, at[id]), `${shape}: ${id} has a label`);
      EventUtils.synthesizeKey("KEY_Escape");

      EventUtils.synthesizeKey("G", { shiftKey: true });
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(browser, [], () => {
            const root = content.wrappedJSObject.consentRoot;
            const list = root.querySelector("#list").getBoundingClientRect();
            const c7 = root.querySelector("#c7").getBoundingClientRect();
            return c7.top >= list.top && c7.bottom <= list.bottom;
          }),
        `${shape}: G brings the last categories into view`,
      );
      /** Turns each switch on from its label. */
      const turnOn = async (list: string[]) => {
        for (const id of list) {
          hints = await startHints();
          at = await consentCentres(browser, [id]);
          const label = labelAt(hints, at[id]);
          Assert.ok(label, `${shape}: ${id} has a label`);
          type(label as string);
          await TestUtils.waitForCondition(
            async () => (await switchesOn(browser, [id]))[0],
            `${shape}: ${id} turns on from its label`,
          );
        }
      };
      // A role=switch button, a visible styled checkbox, a transparent one over its slider.
      await turnOn(["c5", "c6", "c7"]);
      EventUtils.synthesizeKey("g");
      EventUtils.synthesizeKey("g");
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [],
            () => content.wrappedJSObject.consentRoot.querySelector("#list").scrollTop === 0,
          ),
        `${shape}: gg goes back to the top of the list`,
      );
      // A zero-size checkbox under its <label>.
      await turnOn(["c0"]);
    });
  });
}

/** The controls of file_vimma_hints_clipped.html, each clipped by its own or an ancestor's
 * clip-path or mask, and one plain button. */
const CLIPPED_TARGETS = [
  ...["own-clip", "round-link", "masked", "plain", "in-card", "nested", "shown-half"],
];

// A clip-path or mask is checked at the centre of an area hit test only
// (nsDisplayEffectsBase::HitTest), so the whole-viewport test left out every control that such a
// clip holds away from the viewport's centre (#2020: Zulip's "Copy link to topic" button).
add_task(async function controls_under_a_clip_path_or_a_mask_get_labels() {
  await withPage(CLIPPED, async (browser) => {
    const hints = await startHints();
    const at = await pageCentres(browser, CLIPPED_TARGETS);
    for (const id of CLIPPED_TARGETS) Assert.ok(labelAt(hints, at[id]), `${id} has a label`);
    // A second hit test over a clipped box finds what the clip hides in it too: the occlusion
    // check's point hit tests leave that out.
    const hidden = (await pageCentres(browser, ["hidden-half"]))["hidden-half"];
    Assert.equal(labelAt(hints, hidden), undefined, "what the clip hides has no label");
    Assert.equal(hints.hints.length, CLIPPED_TARGETS.length, "one label per control");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");

    const labelOf = async (id: string) => {
      const label = labelAt(await startHints(), (await pageCentres(browser, [id]))[id]);
      Assert.ok(label, `${id} has a label`);
      return label as string;
    };
    for (const id of ["own-clip", "nested"]) {
      type(await labelOf(id));
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [id],
            (i) => content.document.getElementById(i)?.dataset.clicks === "1",
          ),
        `${id} got a click`,
      );
    }
    type(await labelOf("round-link"));
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => content.location.hash === "#round"),
      "the clipped link was followed",
    );
  });
});

// A page cannot make the walk for clipped elements slow: thousands of boxes over the viewport,
// each clipped to leave out its own centre, are hit-tested again a bounded number of times.
add_task(async function many_clipped_boxes_keep_the_collection_within_budget() {
  await withPage(CLIPPED + "?many", async (browser) => {
    const times = [];
    let count = 0;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      count = (await VimmaActors.collectHints(browser, "hint.follow")).length;
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    info(
      `3000 clipped boxes: ${count} targets, child ${VimmaActors._lastCollectMs.toFixed(1)} ms; all: ${times.map((t) => t.toFixed(1)).join(", ")}`,
    );
    Assert.equal(count, CLIPPED_TARGETS.length, "the controls still have their labels");
    Assert.less(times[1], 1000, "collection under 1000 ms");
  });
});

// The walk's cap holds within one element's children too: a container with 200,000 children
// that are not displayed costs at most the cap's reads.
add_task(async function a_container_with_many_children_keeps_the_collection_within_budget() {
  await withPage(CLIPPED + "?wide", async (browser) => {
    const times = [];
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      await VimmaActors.collectHints(browser, "hint.follow");
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    info(
      `200,000 children: child ${VimmaActors._lastCollectMs.toFixed(1)} ms; all: ${times.map((t) => t.toFixed(1)).join(", ")}`,
    );
    Assert.less(times[1], 250, "collection under 250 ms");
  });
});

/** Controls of file_vimma_hints_delegated.html whose click handler is on an ancestor. */
const DELEGATED_TARGETS = ["chat-1", "chat-2", "chat-3", "row-1", "row-2", "pill"];

// #2020: rows and pills whose click handler is delegated to their list, the body or the document
// get a label each, the list gets none, and a label clicks its row.
add_task(async function rows_with_a_delegated_click_handler_get_labels() {
  await withPage(DELEGATED, async (browser) => {
    const hints = await startHints();
    const at = await pageCentres(browser, [...DELEGATED_TARGETS, "chat-1-text"]);
    for (const id of DELEGATED_TARGETS) Assert.ok(labelAt(hints, at[id]), `${id} has a label`);
    Assert.equal(hints.hints.length, DELEGATED_TARGETS.length, "one label per row and pill");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");

    const labelOf = async (id: string) => {
      const label = labelAt(await startHints(), (await pageCentres(browser, [id]))[id]);
      Assert.ok(label, `${id} has a label`);
      return label as string;
    };
    for (const id of ["chat-2", "row-1", "pill"]) {
      type(await labelOf(id));
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [id],
            (i) => content.document.getElementById(i)?.dataset.clicks === "1",
          ),
        `${id} got a click`,
      );
    }
  });
});

// The style read for delegated rows stays within budget: 2,000 pointer rows on screen.
add_task(async function many_delegated_rows_stay_within_budget() {
  await withPage(DELEGATED + "?many", async (browser) => {
    const times = [];
    let count = 0;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      count = (await VimmaActors.collectHints(browser, "hint.follow")).length;
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    info(
      `2000 pointer rows: ${count} targets, child ${VimmaActors._lastCollectMs.toFixed(1)} ms; all: ${times.map((t) => t.toFixed(1)).join(", ")}`,
    );
    Assert.equal(count, DELEGATED_TARGETS.length + 2000, "every row has a label");
    Assert.less(times[2], 1000, "collection under 1000 ms");
  });
});

/** Parts of file_vimma_hints_board.html that listen for a click inside a listening container. */
const BOARD_PARTS = [
  ...["key-1", "key-2", "key-3", "key-4", "key-5", "key-6"],
  ...["cell-1", "cell-2", "cell-3", "cell-4"],
];

// #2681: a container that listens for the mouse itself (a board's pan, zoom and selection) no
// longer hides the parts inside it that listen for a click of their own: each key of an SVG board
// and each cell of an HTML grid gets a label, the containers get none, and a label clicks its
// part. A container whose content has no listener of its own keeps its one label.
add_task(async function the_clickable_parts_of_a_listening_board_get_labels() {
  await withPage(BOARD, async (browser) => {
    const hints = await startHints();
    for (const id of BOARD_PARTS) {
      Assert.ok(await ownLabel(browser, hints, id), `${id} has a label of its own`);
    }
    Assert.ok(await ownLabel(browser, hints, "card"), "the plain card keeps its label");
    for (const id of ["board", "board-svg", "grid"]) {
      Assert.ok(!(await ownLabel(browser, hints, id)), `${id} has no label`);
    }
    Assert.equal(hints.hints.length, BOARD_PARTS.length + 1, "one label per part, and the card");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");

    for (const id of ["key-6", "cell-2", "card"]) {
      const label = await ownLabel(browser, await startHints(), id);
      type(label as string);
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [id],
            (i) => content.document.getElementById(i)?.dataset.clicks === "1",
          ),
        `${id} got a click`,
      );
      await waitForMode(browser, "normal");
    }
  });
});

/** Targets of file_vimma_hints_table_rows.html with no box of their own in a hit test. */
const TABLE_ROW_TARGETS = ["files", "commits", "branches", "click-row", "contents-link", "plain"];

/**
 * The label whose target is the element with this id: its rect is the element's own box (the
 * first child's for `display: contents`), not a container's around it.
 */
async function ownLabel(browser: XULBrowserElement, hints: HostHints, id: string) {
  const box = await SpecialPowers.spawn(browser, [id], (i) => {
    const el = content.document.getElementById(i) as HTMLElement;
    const r = (el.getClientRects()[0] ?? el.firstElementChild?.getClientRects()[0]) || null;
    return r && { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  if (!box) return undefined;
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  return hints.hints.find(
    ({ target: { rect } }) =>
      near(rect.x, box.x) &&
      near(rect.y, box.y) &&
      near(rect.width, box.width) &&
      near(rect.height, box.height),
  )?.label;
}

// #2392: a hover flyout rendered in a portal layer, whose menu is a focusable table and whose
// entries are links laid out as table rows, as table-based list components draw their menus. A
// table row adds nothing of its own to a hit test (nsTableRowFrame::BuildDisplayList builds only
// its cells), nor does an element with `display: contents`, so the viewport's hit test held
// their cells and never the links. Each entry gets a label, the menu that holds them gets none, and
// what is hidden or scrolled out of its box gets none either.
add_task(async function links_drawn_as_table_rows_get_labels() {
  await withPage(DIR + "file_vimma_hints_table_rows.html", async (browser) => {
    const hints = await startHints();
    for (const id of TABLE_ROW_TARGETS) {
      Assert.ok(await ownLabel(browser, hints, id), `${id} has a label of its own`);
    }
    Assert.equal(hints.hints.length, TABLE_ROW_TARGETS.length, "one label per target, no other");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForMode(browser, "normal");

    for (const id of ["commits", "click-row"]) {
      const label = await ownLabel(browser, await startHints(), id);
      Assert.ok(label, `${id} has a label of its own`);
      type(label as string);
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [id],
            (i) => content.document.getElementById(i)?.dataset.clicks === "1",
          ),
        `${id} got a click`,
      );
    }
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(browser, [], () => content.location.hash === "#commits"),
      "the table-row link was followed",
    );
  });
});

// Issue #2846: [theme.colors] hint_background, hint_text and hint_typed colour the labels and the
// letters typed so far, which stay underlined; left out, the typed letters are the label's text.
add_task(async function hint_colour_keys_colour_the_labels_and_the_typed_letters() {
  const theme = { source: "omarchy" as const, name: "vimma", font: "monospace", colors: {} };
  registerCleanupFunction(() => ThemeHost.setConfig(theme));
  /** The colours of a two-key label once its first key is typed. */
  const typedLabel = async () => {
    const hints = await startHints();
    const long = found(hints.hints.find((h) => h.label.length > 1));
    type(long.label[0] as string);
    const el = found(
      await TestUtils.waitForCondition(
        () =>
          document.querySelector(
            `#vimma-hints .vimma-hint[data-label="${long.label}"] .vimma-hint-typed`,
          ) as HTMLElement | null,
        "the typed letter has its own span",
      ),
    );
    const label = getComputedStyle(el.parentElement as HTMLElement);
    const typed = getComputedStyle(el);
    const out = {
      background: label.backgroundColor,
      text: label.color,
      typed: typed.color,
      underline: typed.textDecorationLine,
    };
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "hints end");
    return out;
  };
  await withPage(MANY, async () => {
    ThemeHost.setConfig({
      ...theme,
      colors: { hint_background: "#1e3a8a", hint_text: "#ffffff", hint_typed: "#f2c94c" },
    });
    await TestUtils.waitForCondition(
      () =>
        getComputedStyle(document.documentElement).getPropertyValue("--vimma-hint-bg") ===
        "#1e3a8a",
      "the theme takes the hint colours",
    );
    Assert.deepEqual(
      await typedLabel(),
      {
        background: "rgb(30, 58, 138)",
        text: "rgb(255, 255, 255)",
        typed: "rgb(242, 201, 76)",
        underline: "underline",
      },
      "the labels and the typed letters take the colours set",
    );
    ThemeHost.setConfig(theme);
    await TestUtils.waitForCondition(
      () =>
        getComputedStyle(document.documentElement).getPropertyValue("--vimma-hint-bg") !==
        "#1e3a8a",
      "the theme's own hint colour is back",
    );
    const unset = await typedLabel();
    const own = getComputedStyle(document.documentElement).getPropertyValue("--vimma-hint-bg");
    const probe = document.createElement("span");
    probe.style.color = own;
    Assert.equal(unset.background, probe.style.color, "unset: the theme's label colour");
    Assert.equal(unset.typed, unset.text, "unset: the typed letters are the label's text");
    Assert.equal(unset.underline, "underline", "and stay underlined");
  });
});
