/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/hint-text-filter.md. With `[modal] hint_filter = "text"` the hint keys draw
// numbers, letters filter the targets by their text, a number picks, a filter that leaves one
// target follows it, and the keys that finish the word after that follow are swallowed.

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey, contextOf -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { KeyLog } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/key-log.mjs");
const { compileKeymap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/keymap.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = DIR + "file_vimma_hints_text.html";
const MANY = DIR + "file_vimma_hints_many.html";
const FIELDS = DIR + "file_vimma_hints_text_fields.html";

/** How long the keys after an automatic follow are swallowed (decision 10). */
const GUARD_PREF = "vimma.hints.textFollowGuardMs";
/** How long the parent waits for a frame's targets (VimmaActors). */
const FRAME_TIMEOUT_PREF = "vimma.hints.frameTimeoutMs";
const MAC = Services.appinfo.OS === "Darwin";

/** The fixture's targets of `f`: its links, field and button, and the framed link. */
const TARGET_COUNT = 20;
/** A bare key with no binding in normal mode: it reaches the page. */
const UNBOUND = "z";

/**
 * A value the test's own lookup found.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

add_setup(async function () {
  VimmaHost.configure({ hintFilter: "text" });
  // Long enough that a busy runner never ends the guard between two synthesized keys; the task
  // about the pause sets a short one.
  await SpecialPowers.pushPrefEnv({
    set: [
      [GUARD_PREF, 60000],
      [FRAME_TIMEOUT_PREF, 5000],
    ],
  });
  registerCleanupFunction(() => {
    VimmaHost.configure({ hintFilter: "label", keymap: compileKeymap({}, { mac: MAC }) });
  });
});

/**
 * A DOM mutation recorder over the whole page.
 * @param {XULBrowserElement} browser
 */
async function recordMutations(browser) {
  await SpecialPowers.spawn(browser, [], () => {
    const win = content.wrappedJSObject;
    win.vimmaMutations = [];
    const observer = new content.MutationObserver((records) => {
      for (const r of records) win.vimmaMutations.push(`${r.type} ${r.target.nodeName}`);
    });
    observer.observe(content.document, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    win.vimmaObserver = observer;
  });
}

/** @param {XULBrowserElement} browser */
function mutations(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const win = content.wrappedJSObject;
    win.vimmaObserver
      .takeRecords()
      .forEach((/** @type {MutationRecord} */ r) => win.vimmaMutations.push(r.type));
    return [...win.vimmaMutations];
  });
}

/**
 * @param {XULBrowserElement} browser
 * @param {string} mode
 */
function waitForMode(browser, mode) {
  return TestUtils.waitForCondition(
    () => VimmaHost._browserMode(browser) === mode,
    `the tab is in ${mode} mode`,
  );
}

/**
 * Opens `url` in a new tab with content focus and its frame loaded, records the page's keys and
 * mutations, waits for normal mode, then runs `fn`.
 * @param {string} url
 * @param {(browser: XULBrowserElement) => Promise<void>} fn
 */
async function withPage(url, fn) {
  await BrowserTestUtils.withNewTab(url, async (browser) => {
    if (url.startsWith(PAGE)) {
      await TestUtils.waitForCondition(
        () => contextOf(browser).children[0]?.currentURI?.spec.includes("frame"),
        "the frame loaded",
      );
      await SpecialPowers.spawn(contextOf(browser).children[0], [], () =>
        ContentTaskUtils.waitForCondition(
          () => content.document.readyState === "complete",
          "the frame's document is complete",
        ),
      );
    }
    await recordPageKeys(browser);
    await recordMutations(browser);
    await focusContent(browser);
    await waitForMode(browser, "normal");
    try {
      await fn(browser);
    } finally {
      // Esc ends hint mode and the guard alike.
      if (VimmaHost._hints(window) || VimmaHost._hintGuarded(window)) {
        EventUtils.synthesizeKey("KEY_Escape");
      }
    }
  });
}

/** The hints drawn in chrome and not hidden, as their text, in document order. */
function drawnLabels() {
  const overlay = document.getElementById("vimma-hints");
  if (!overlay) return [];
  return /** @type {HTMLElement[]} */ ([
    ...overlay.querySelectorAll(".vimma-hint:not([hidden])"),
  ]).map((el) => /** @type {string} */ (el.textContent));
}

/** The window's hint session (VimmaHost._hints). */
const session = () => /** @type {HostHints} */ (VimmaHost._hints(window));

/**
 * Presses `keys` and waits for the hints.
 * @param {string} [keys]
 */
async function startHints(keys = "f") {
  for (const k of keys) EventUtils.synthesizeKey(k, k === "F" ? { shiftKey: true } : {});
  await TestUtils.waitForCondition(
    () => VimmaHost._hints(window)?.hints.length && drawnLabels().length,
    "hints are drawn",
  );
  return session();
}

/** @param {string} keys */
function type(keys) {
  for (const c of keys) EventUtils.synthesizeKey(c);
}

/**
 * The hint on the element with this id in the top page, by its link's address.
 * @param {string} hash
 */
const hintFor = (hash) =>
  session().hints.find((h) => new URL(h.target.href ?? "about:blank").hash === hash);

/** The status bar's hint segment. */
const segment = () =>
  document.querySelector('#vimma-statusbar [data-segment="hint"]')?.textContent ?? null;

/** @param {XULBrowserElement} browser */
const pageHash = (browser) => SpecialPowers.spawn(browser, [], () => content.location.hash);

add_task(async function f_draws_digits_with_text_filtering_and_letters_without() {
  await withPage(PAGE, async () => {
    const hints = await startHints();
    Assert.equal(hints.hints.length, TARGET_COUNT, "a hint on every target");
    Assert.ok(hints.text, "a text-filtering session");
    for (const h of hints.hints) Assert.ok(/^[0-9]+$/.test(h.label), `${h.label} is a number`);
    const labels = hints.hints.map((h) => h.label);
    Assert.deepEqual(labels.slice(0, 8), ["1", "2", "3", "4", "5", "6", "7", "8"], "reading order");
    Assert.ok(
      labels.some((l) => l.length === 2),
      "past ten targets the later numbers have two digits",
    );
    for (const a of labels) {
      for (const b of labels) if (a !== b) Assert.ok(!b.startsWith(a), `${a} starts no ${b}`);
    }
    Assert.deepEqual(drawnLabels().sort(), [...labels].sort(), "every number is drawn");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "Esc leaves hint mode");

    VimmaHost.configure({ hintFilter: "label" });
    try {
      const letters = await startHints();
      Assert.ok(!letters.text, "a label session");
      for (const h of letters.hints) Assert.ok(/^[a-z]+$/.test(h.label), `${h.label} is letters`);
    } finally {
      VimmaHost.configure({ hintFilter: "text" });
    }
  });
});

add_task(async function letters_hide_the_targets_that_do_not_match_and_renumber_the_rest() {
  await withPage(PAGE, async () => {
    await startHints();
    type("set");
    await TestUtils.waitForCondition(() => drawnLabels().length === 2, "two hints left");
    Assert.deepEqual(drawnLabels(), ["1", "2"], "numbered again from 1");
    Assert.equal(session().filter, "set", "the filter");
    Assert.equal(found(hintFor("#settings-page")).label, "1", "Settings is 1");
    Assert.equal(found(hintFor("#reference-page")).label, "2", "Settings reference is 2");
    await TestUtils.waitForCondition(
      () => segment() === `"set" · 2 of ${TARGET_COUNT}`,
      "the status bar shows the filter and the count",
    );
    // No target contains "setr": the key is ignored and the filter stays.
    type("r");
    Assert.equal(session().filter, "set", "a key that matches nothing is ignored");
    EventUtils.synthesizeKey("KEY_Backspace");
    await TestUtils.waitForCondition(() => session().filter === "se", "backspace drops a letter");
    Assert.greater(drawnLabels().length, 2, "more targets show again");
  });
});

add_task(async function a_digit_follows_after_a_filter() {
  await withPage(PAGE, async (browser) => {
    await startHints();
    type("set");
    await TestUtils.waitForCondition(() => drawnLabels().length === 2, "two hints left");
    type("2");
    await TestUtils.waitForCondition(
      async () => (await pageHash(browser)) === "#reference-page",
      "2 followed Settings reference",
    );
    Assert.strictEqual(VimmaHost._hints(window), null, "hint mode ended");
    Assert.ok(!VimmaHost._hintGuarded(window), "a digit starts no guard");
  });
});

add_task(async function a_unique_match_is_followed_and_the_guard_swallows_the_rest_of_the_word() {
  await withPage(PAGE, async (browser) => {
    await startHints();
    KeyLog.note("before the word");
    // "rel" leaves "Release notes" alone; "ease" finishes the word. `e`, `a` and `s` would act
    // in normal mode if they got there; the page would see them otherwise.
    type("release");
    await TestUtils.waitForCondition(
      async () => (await pageHash(browser)) === "#notes",
      "rel followed Release notes",
    );
    Assert.strictEqual(VimmaHost._hints(window), null, "hint mode ended");
    Assert.ok(VimmaHost._hintGuarded(window), "the guard is on");
    Assert.deepEqual(await pageKeys(browser), [], "the page saw none of the keys");
    const entries = KeyLog.entries();
    const after = entries.slice(entries.findIndex((e) => e.outcome === "before the word") + 1);
    Assert.deepEqual(
      after.map((e) => `${e.mode}:${e.key}`),
      ["hint:·", "hint:·", "hint:·"],
      "only r, e, l were dispatched: the swallowed keys are in no record",
    );
    Assert.equal(VimmaHost._mode(found(VimmaHost._state(window))), "normal", "normal mode");
    Assert.deepEqual(
      found(VimmaHost._state(window)).dispatcher.pending(),
      [],
      "no key waits in normal mode",
    );
  });
});

add_task(async function a_key_after_the_pause_reaches_normal_mode() {
  await SpecialPowers.pushPrefEnv({ set: [[GUARD_PREF, 200]] });
  try {
    await withPage(PAGE, async (browser) => {
      await startHints();
      type("rel");
      await TestUtils.waitForCondition(
        async () => (await pageHash(browser)) === "#notes",
        "rel followed Release notes",
      );
      await TestUtils.waitForCondition(() => !VimmaHost._hintGuarded(window), "the pause");
      EventUtils.synthesizeKey(UNBOUND);
      Assert.ok(await waitForPageKey(browser, [UNBOUND]), "the key after the pause reaches it");
    });
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_unique_field_is_focused_and_the_guarded_keys_are_not_typed_into_it() {
  await withPage(PAGE, async (browser) => {
    await startHints();
    // "sea" leaves the field alone, by its placeholder "search the docs".
    type("search");
    await waitForMode(browser, "insert");
    Assert.ok(
      await SpecialPowers.spawn(browser, [], () => content.document.activeElement?.id === "field"),
      "the field has focus",
    );
    Assert.ok(VimmaHost._hintGuarded(window), "the guard is on");
    Assert.equal(
      await SpecialPowers.spawn(
        browser,
        [],
        () => /** @type {HTMLInputElement} */ (content.document.getElementById("field")).value,
      ),
      "secret-value-xyz",
      "r, c, h are not in the field",
    );
    Assert.deepEqual(await pageKeys(browser), [], "the page saw none of the keys");
  });
});

add_task(async function esc_and_ctrl_b_end_the_guard() {
  await withPage(PAGE, async (browser) => {
    await startHints();
    type("rel");
    await TestUtils.waitForCondition(
      async () => (await pageHash(browser)) === "#notes",
      "rel followed",
    );
    Assert.ok(VimmaHost._hintGuarded(window), "the guard is on");
    EventUtils.synthesizeKey("KEY_Escape");
    Assert.ok(!VimmaHost._hintGuarded(window), "Esc ends it");
    EventUtils.synthesizeKey(UNBOUND);
    Assert.ok(await waitForPageKey(browser, [UNBOUND]), "the next key reaches the page");

    await startHints();
    type("rel");
    await TestUtils.waitForCondition(() => VimmaHost._hintGuarded(window), "the guard is on");
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    Assert.ok(!VimmaHost._hintGuarded(window), "ctrl+b ends it");
    Assert.equal(
      found(VimmaHost._state(window)).dispatcher.pending().length,
      1,
      "and acts: the prefix waits for its next key",
    );
    EventUtils.synthesizeKey("KEY_Escape");
  });
});

add_task(async function a_fields_value_is_not_in_the_reply_and_its_placeholder_is() {
  await withPage(PAGE, async (browser) => {
    const raw = await contextOf(browser)
      .currentWindowGlobal?.getActor("Vimma")
      .sendQuery("Vimma:CollectHints", { gen: 1, linksOnly: false, filterTexts: true });
    const sent = JSON.stringify(raw);
    Assert.ok(!sent.includes("secret-value-xyz"), "the field's value is not sent");
    Assert.ok(sent.includes("search the docs"), "its placeholder is");
    const texts = /** @type {{ targets: { text?: string }[] }} */ (raw).targets.map((t) => t.text);
    for (const t of ["Guide", "Release notes", "Zebra mail", "Zebra stripes", "Quokka button"]) {
      Assert.ok(texts.includes(t), `"${t}" is a target's text`);
    }
    Assert.ok(texts.includes(""), "the image link without alt has none");
    const plain = await contextOf(browser)
      .currentWindowGlobal?.getActor("Vimma")
      .sendQuery("Vimma:CollectHints", { gen: 2, linksOnly: false });
    Assert.ok(
      /** @type {{ targets: { text?: string }[] }} */ (plain).targets.every(
        (t) => t.text === undefined,
      ),
      "without the flag no text is collected",
    );
  });
});

// What the user wrote stays in the page (decision 6; K20): text fields, text areas, list boxes,
// editable regions, an editor inside a clickable wrapper, inside a block, and in a shadow tree.
add_task(async function no_field_or_editable_text_is_in_the_reply() {
  await withPage(FIELDS, async (browser) => {
    const actor = contextOf(browser).currentWindowGlobal?.getActor("Vimma");
    for (const [gen, data] of /** @type {[number, object][]} */ ([
      [1, { linksOnly: false }],
      [2, { linksOnly: false, blocks: true }],
      [3, { linksOnly: false, hover: true }],
    ])) {
      const raw = await actor?.sendQuery("Vimma:CollectHints", { gen, ...data, filterTexts: true });
      const sent = JSON.stringify(raw);
      for (const secret of [
        "secret-input",
        "secret-area",
        "secret-editor",
        "secret-wrapped",
        "secret-inline",
        "secret-shadow",
        "page default",
        "page blue",
      ]) {
        Assert.ok(!sent.includes(secret), `${JSON.stringify(data)}: no "${secret}"`);
      }
      const texts = /** @type {{ targets: { text?: string }[] }} */ (raw).targets.map(
        (t) => t.text,
      );
      Assert.ok(
        texts.every((t) => typeof t === "string"),
        `${JSON.stringify(data)}: every target has its text`,
      );
      if (gen === 1) {
        for (const t of [
          "page placeholder",
          "area placeholder",
          "Colour choice",
          "Wrapper card",
          "Shadow card",
          "Plain link",
        ]) {
          Assert.ok(texts.includes(t), `"${t}" is a target's text`);
        }
      }
      if (gen === 2) Assert.ok(texts.includes("Block text"), "the block's own text");
    }
  });
});

add_task(async function a_link_in_a_cross_origin_frame_is_found_by_its_text() {
  await withPage(PAGE, async (browser) => {
    const hints = await startHints();
    const frame = contextOf(browser).children[0];
    const framed = hints.hints.find((h) => h.target.bc === frame);
    Assert.ok(framed, "the framed link has a number");
    Assert.ok(/^[0-9]+$/.test(found(framed).label), "numbered with the top frame's");
    // "fr": only "in a frame" ("f" also leaves "Settings reference").
    const loaded = BrowserTestUtils.browserLoaded(browser, true, (url) =>
      url.endsWith("?to=framed"),
    );
    type("fr");
    await loaded;
    Assert.strictEqual(VimmaHost._hints(window), null, "followed it");
  });
});

add_task(async function seven_identical_links_stay_numbered_1_to_7() {
  await withPage(PAGE, async () => {
    await startHints();
    type("more");
    await TestUtils.waitForCondition(() => drawnLabels().length === 7, "seven left");
    Assert.deepEqual(drawnLabels(), ["1", "2", "3", "4", "5", "6", "7"], "numbered 1 to 7");
    Assert.deepEqual(
      session().hints.map((h) => new URL(found(h.target.href)).hash),
      ["#more-1", "#more-2", "#more-3", "#more-4", "#more-5", "#more-6", "#more-7"],
      "in reading order",
    );
  });
});

add_task(
  async function an_image_link_with_alt_matches_and_one_without_text_hides_on_the_first_letter() {
    await withPage(PAGE, async () => {
      await startHints();
      const bare = found(hintFor("#bare-page"));
      Assert.ok(bare, "the image link without text has a number before any letter");
      type("z");
      await TestUtils.waitForCondition(() => drawnLabels().length === 2, "z leaves two");
      Assert.deepEqual(
        session()
          .hints.map((h) => new URL(found(h.target.href)).hash)
          .sort(),
        ["#mail-page", "#zebra-page"],
        "the icon link by its aria-label and the image link by its alt",
      );
      Assert.ok(!hintFor("#bare-page"), "the link without text is hidden");
      EventUtils.synthesizeKey("KEY_Backspace");
      await TestUtils.waitForCondition(
        () => drawnLabels().length === TARGET_COUNT,
        "backspace to an empty filter",
      );
      Assert.ok(hintFor("#bare-page"), "shows it again");
    });
  },
);

add_task(async function the_page_sees_no_key_and_no_mutation() {
  await withPage(PAGE, async (browser) => {
    await startHints();
    type("set");
    EventUtils.synthesizeKey("KEY_Backspace");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "cancelled");
    EventUtils.synthesizeKey(UNBOUND);
    Assert.ok(await waitForPageKey(browser, [UNBOUND]), "the next key reaches the page");
    Assert.deepEqual(await pageKeys(browser), [UNBOUND], "the page saw only that key");
    Assert.deepEqual(await mutations(browser), [], "no DOM mutation in the page");
  });
});

add_task(async function a_wheel_keeps_the_filter_and_draws_new_numbers() {
  await withPage(PAGE + "?tall", async (browser) => {
    // The fixture made tall, so that a wheel moves its targets.
    await SpecialPowers.spawn(browser, [], () => {
      content.document.body.style.paddingBottom = "3000px";
    });
    await startHints();
    type("se");
    await TestUtils.waitForCondition(() => session().filter === "se", "the filter is se");
    const runs = VimmaHost._hintRuns;
    const box = browser.getBoundingClientRect();
    EventUtils.synthesizeWheel(browser, box.width / 2, box.height / 2, {
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      deltaY: 40,
    });
    await TestUtils.waitForCondition(
      () => VimmaHost._hintRuns > runs && drawnLabels().length > 0,
      "hints are drawn again after the wheel",
    );
    Assert.equal(session().filter, "se", "the filter is kept");
    Assert.equal(session().typed, "", "no digit");
    Assert.ok(
      session().hints.every((h) => /^[0-9]+$/.test(h.label)),
      "the targets left are numbered",
    );
    Assert.equal(drawnLabels()[0], "1", "from 1");
  });
});

add_task(async function gb_draws_letters_with_text_filtering() {
  await withPage(PAGE, async () => {
    type("gb");
    await TestUtils.waitForCondition(
      () => found(VimmaHost._state(window)).tabLabels,
      "gb's labels show",
    );
    const labels = found(found(VimmaHost._state(window)).tabLabels).labels;
    Assert.ok(
      labels.every((l) => /^[a-z]+$/.test(l.label)),
      "gb keeps the letters of hint_chars",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => !found(VimmaHost._state(window)).tabLabels,
      "gb's labels are gone",
    );
  });
});

add_task(async function filter_keys_are_dots_in_the_last_keys_and_digits_are_named() {
  await withPage(PAGE, async () => {
    await startHints();
    type("set");
    await TestUtils.waitForCondition(() => drawnLabels().length === 2, "two hints left");
    EventUtils.synthesizeKey("KEY_Backspace");
    type("t1");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "1 picked");
    const last = KeyLog.entries()
      .slice(-6)
      .map((e) => `${e.mode}:${e.key}`);
    Assert.deepEqual(
      last,
      ["hint:·", "hint:·", "hint:·", "hint:backspace", "hint:·", "hint:1"],
      "filter keys are dots; Backspace and the digit are named",
    );
  });
  VimmaHost.configure({ hintFilter: "label" });
  try {
    await withPage(PAGE, async () => {
      const hints = await startHints();
      const label = found(hints.hints.find((h) => h.label.length > 1)).label;
      type(label[0]);
      await TestUtils.waitForCondition(() => session().typed === label[0], "narrowed");
      Assert.equal(KeyLog.entries().at(-1)?.key, label[0], "label typing names the key");
    });
  } finally {
    VimmaHost.configure({ hintFilter: "text" });
  }
});

add_task(async function a_key_bound_in_modal_hint_runs_its_binding_with_a_filter_typed() {
  VimmaHost.configure({
    keymap: compileKeymap({ modal: { hint: { k: "hint.cancel" } } }, { mac: MAC }),
  });
  try {
    await withPage(PAGE, async (browser) => {
      await startHints();
      type("o");
      await TestUtils.waitForCondition(() => session().filter === "o", "a filter is typed");
      // As a filter key `k` would leave "Quokka button" alone and press it: its binding runs.
      type("k");
      await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "k left hint mode");
      Assert.notEqual(
        await SpecialPowers.spawn(browser, [], () => content.document.title),
        "pressed",
        "the button was not pressed",
      );
      Assert.ok(!VimmaHost._hintGuarded(window), "no guard");
    });
  } finally {
    VimmaHost.configure({ keymap: compileKeymap({}, { mac: MAC }) });
  }
});

add_task(async function two_thousand_links_with_text_stay_within_the_collection_budget() {
  // As browser_vimma_hints.js's budget for the same page without text: generous, to catch an
  // order-of-magnitude regression without flaking on a loaded runner.
  /** @type {Record<string, number>} */
  const BUDGETS_MS = { "?dense": 1000, "": 250 };
  for (const variant of ["?dense", ""]) {
    const budget = BUDGETS_MS[variant];
    await withPage(MANY + variant, async (browser) => {
      const times = [];
      /** @type {Awaited<ReturnType<typeof VimmaActors.collectHints>>} */
      let targets = [];
      for (let i = 0; i < 5; i++) {
        const t0 = performance.now();
        targets = await VimmaActors.collectHints(browser, "hint.follow", { filterTexts: true });
        times.push(performance.now() - t0);
      }
      times.sort((a, b) => a - b);
      const median = /** @type {number} */ (times[2]);
      info(`2000 links${variant} with text: median ${median.toFixed(1)} ms`);
      if (variant) Assert.equal(targets.length, 2000, "all 2000 are on screen");
      Assert.ok(
        targets.every((t) => typeof t.text === "string"),
        "every target carries its text",
      );
      Assert.less(median, budget, `collection under ${budget} ms`);
    });
  }
});
