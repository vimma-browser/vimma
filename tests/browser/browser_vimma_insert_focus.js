/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/insert-focus.md

/* global focusContent, recordPageKeys, pageKeys, waitForPageKey, contextOf, windowGlobalOf -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = ROOT + "file_vimma_insert_focus.html";
const LOGIN = ROOT + "file_vimma_insert_autofocus.html";
const TRAP = ROOT + "file_vimma_insert_trap.html";
const TAB_FRAME = ROOT + "file_vimma_insert_tab_frame.html";
const CARET = ROOT + "file_vimma_insert_caret.html";
const CHAT = ROOT + "file_vimma_insert_chat.html";
const DIALOG = ROOT + "file_vimma_insert_dialog.html";

/** Vimma's j step, in CSS pixels. */
const STEP = 60;

/** A bare key with no binding in normal mode: it reaches the page. */
const UNBOUND = "z";

/**
 * Opens `url` in a new tab with content focus and records the page's keydowns, then runs `fn`.
 * @param {(browser: XULBrowserElement) => Promise<void>} fn
 * @param {string} [url]
 * @param {"normal" | "insert"} [mode] the mode the page opens in
 */
async function withPage(fn, url = PAGE, mode = "normal") {
  await SpecialPowers.pushPrefEnv({ set: [["general.smoothScroll", false]] });
  await BrowserTestUtils.withNewTab(url, async (browser) => {
    await recordPageKeys(browser);
    await focusContent(browser);
    await waitForMode(browser, mode);
    await fn(browser);
  });
}

/**
 * @param {XULBrowserElement} browser
 * @param {"normal" | "insert"} mode
 */
function waitForMode(browser, mode) {
  return TestUtils.waitForCondition(
    () => VimmaHost._browserMode(browser) === mode,
    `the tab is in ${mode} mode`,
  );
}

/** @param {XULBrowserElement | BrowsingContext} target */
function activeId(target) {
  return SpecialPowers.spawn(target, [], () => content.document.activeElement?.id ?? "");
}

/**
 * @param {XULBrowserElement | BrowsingContext} target
 * @param {string} id
 */
function waitForActive(target, id) {
  return TestUtils.waitForCondition(async () => (await activeId(target)) === id, `#${id} focused`);
}

/**
 * Focuses `#id` from the page's own script, with no user input.
 * @param {XULBrowserElement | BrowsingContext} target
 * @param {string} id
 */
function pageFocuses(target, id) {
  return SpecialPowers.spawn(target, [id], (i) =>
    /** @type {HTMLElement} */ (content.document.getElementById(i)).focus(),
  );
}

/** @param {XULBrowserElement} browser */
function pageScrollY(browser) {
  return SpecialPowers.spawn(browser, [], () => content.scrollY);
}

/**
 * Leaves insert with Esc and waits for normal mode. The page's blur can still be on its way.
 * @param {XULBrowserElement} browser
 */
async function leaveInsert(browser) {
  EventUtils.synthesizeKey("KEY_Escape");
  await waitForMode(browser, "normal");
}

// Behaviour 1: a page that moves focus off the field after `i` or `gi` does not end insert.
add_task(async function after_i_the_page_moving_focus_off_the_field_keeps_insert() {
  await withPage(async (browser) => {
    const tabs = gBrowser.tabs.length;
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "first");
    // The page's script answers "go" by focusing its result list, a file finder's pattern.
    EventUtils.sendString("go");
    await waitForActive(browser, "results");
    EventUtils.synthesizeKey("t");
    EventUtils.synthesizeKey("j");
    Assert.ok(await waitForPageKey(browser, ["j"]), "the page received j");
    Assert.equal(VimmaHost._browserMode(browser), "insert", "the tab is still in insert");
    Assert.deepEqual(await pageKeys(browser), ["g", "o", "t", "j"], "the page got every key");
    Assert.equal(gBrowser.tabs.length, tabs, "t opened no tab");
    Assert.equal(await pageScrollY(browser), 0, "j did not scroll");

    await leaveInsert(browser);
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await pageScrollY(browser)) === STEP,
      "j scrolls",
    );
  });
});

add_task(async function after_i_the_page_blurring_the_field_keeps_insert() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "first");
    await SpecialPowers.spawn(browser, [], () =>
      /** @type {HTMLElement} */ (content.document.activeElement).blur(),
    );
    EventUtils.synthesizeKey("j");
    Assert.ok(await waitForPageKey(browser, ["j"]), "j reached the page");
    Assert.equal(VimmaHost._browserMode(browser), "insert", "the tab is still in insert");
  });
});

add_task(async function after_i_on_a_page_with_no_field_a_page_focus_keeps_insert() {
  await withPage(async (browser) => {
    await SpecialPowers.spawn(browser, [], () => {
      for (const el of content.document.querySelectorAll("input, [contenteditable], iframe")) {
        el.remove();
      }
    });
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await pageFocuses(browser, "button");
    EventUtils.synthesizeKey("j");
    Assert.ok(await waitForPageKey(browser, ["j"]), "j reached the page");
    Assert.equal(VimmaHost._browserMode(browser), "insert", "the tab is still in insert");
  });
});

add_task(async function after_gi_the_page_moving_focus_off_the_field_keeps_insert() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("2");
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "second");
    await pageFocuses(browser, "results");
    EventUtils.synthesizeKey("j");
    Assert.ok(await waitForPageKey(browser, ["j"]), "j reached the page");
    Assert.equal(VimmaHost._browserMode(browser), "insert", "the tab is still in insert");
  });
});

// Behaviour 3: `i` goes back to the field the user was last in.
add_task(async function i_focuses_the_field_last_used() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "second");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "second");
  });
});

add_task(async function i_focuses_the_editor_last_used() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "editor");
  });
});

add_task(async function i_focuses_the_field_last_used_in_a_cross_origin_frame() {
  await withPage(async (browser) => {
    const frame = contextOf(browser).children[0];
    await pageFocuses(frame, "framed");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === frame,
      "the frame has focus",
    );
    await waitForActive(frame, "framed");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(
          frame,
          [],
          () => /** @type {HTMLInputElement} */ (content.document.activeElement).value === "j",
        ),
      "j is typed into the frame's field",
    );
  });
});

add_task(async function i_falls_back_to_the_first_field_when_the_last_frame_navigated() {
  await withPage(async (browser) => {
    const frame = contextOf(browser).children[0];
    await pageFocuses(frame, "framed");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    const before = windowGlobalOf(frame).innerWindowId;
    // The page loads a new document into its frame; the field the user typed in is gone.
    await SpecialPowers.spawn(browser, [], async () => {
      const el = /** @type {HTMLIFrameElement} */ (content.document.getElementById("frame"));
      const loaded = new Promise((resolve) => el.addEventListener("load", resolve, { once: true }));
      el.src = el.src + "?again";
      await loaded;
    });
    Assert.notEqual(windowGlobalOf(frame).innerWindowId, before, "the frame has a new document");
    // The frame still holds the focus, so Firefox focuses its new document once painting starts
    // (nsFocusManager::WindowShown), which can come after the load event. That focus reaches this
    // tab's process late and blurs whatever its own focus did meanwhile: an `i` pressed before it
    // loses #first to the frame (#1843). The frame's reply below follows its focus messages.
    await TestUtils.waitForCondition(
      () => SpecialPowers.spawn(frame, [], () => !content.windowUtils.paintingSuppressed),
      "the frame's new document is shown",
    );
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "first");
  });
});

add_task(async function i_falls_back_to_the_first_field_when_the_last_is_gone() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "second");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    await SpecialPowers.spawn(browser, [], () =>
      /** @type {HTMLElement} */ (content.document.getElementById("second")).remove(),
    );
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "first");
  });
});

// Behaviour 4: insert entered by focusing a field follows the focus.
add_task(async function an_autofocused_login_form_opens_in_insert_and_enter_keeps_it() {
  await withPage(
    async (browser) => {
      await waitForActive(browser, "user");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitForActive(browser, "pass");
      EventUtils.synthesizeKey("j");
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [],
            () => /** @type {HTMLInputElement} */ (content.document.activeElement).value === "j",
          ),
        "j is typed into the password field",
      );
      Assert.equal(VimmaHost._browserMode(browser), "insert", "the tab is in insert");
    },
    LOGIN,
    "insert",
  );
});

add_task(async function a_page_moving_focus_from_a_field_to_a_button_leaves_insert() {
  await withPage(
    async (browser) => {
      await pageFocuses(browser, "submit");
      await waitForMode(browser, "normal");
    },
    LOGIN,
    "insert",
  );
});

// Behaviour 2: explicit insert belongs to the page it was entered on.
add_task(async function explicit_insert_ends_with_the_page() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "first");
    const loaded = BrowserTestUtils.browserLoaded(browser, false, LOGIN);
    BrowserTestUtils.startLoadingURIString(browser, LOGIN);
    await loaded;
    await pageFocuses(browser, "submit");
    await waitForMode(browser, "normal");
  });
});

/**
 * Counts the focusin events `#id` gets from now on, in the page.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
function countFocusins(browser, id) {
  return SpecialPowers.spawn(browser, [id], (i) => {
    const win = content.wrappedJSObject;
    win.vimmaFocusins = 0;
    /** @type {HTMLElement} */ (content.document.getElementById(i)).addEventListener(
      "focusin",
      () => win.vimmaFocusins++,
    );
  });
}

/**
 * Resolves once `#id` has had a focusin since countFocusins and has focus, and the parent has
 * handled the page's focus report for it: a report is sent in the focusin, and a task answers
 * after the messages the page process sent before it.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
async function waitForPageRefocus(browser, id) {
  await TestUtils.waitForCondition(
    () =>
      SpecialPowers.spawn(
        browser,
        [id],
        (i) =>
          content.wrappedJSObject.vimmaFocusins > 0 && content.document.activeElement?.id === i,
      ),
    `the page focused #${id} again`,
  );
  await SpecialPowers.spawn(browser, [], () => {});
}

/**
 * The value of the field `#id`.
 * @param {XULBrowserElement | BrowsingContext} target
 * @param {string} id
 */
function fieldValue(target, id) {
  return SpecialPowers.spawn(
    target,
    [id],
    (i) => /** @type {HTMLInputElement} */ (content.document.getElementById(i)).value,
  );
}

// Behaviour 6: after Esc, the page focusing a field from its own script does not enter insert.
add_task(async function after_esc_a_page_refocusing_its_field_stays_in_normal() {
  await withPage(
    async (browser) => {
      await waitForActive(browser, "name");
      await countFocusins(browser, "name");
      await leaveInsert(browser);
      // The dialog's script puts the focus back into its field after the blur.
      await waitForPageRefocus(browser, "name");
      Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab stays in normal");

      EventUtils.synthesizeKey("j");
      await SpecialPowers.spawn(browser, [], () => {});
      Assert.equal(await fieldValue(browser, "name"), "", "j is not typed into the field");
      Assert.ok(!(await pageKeys(browser)).includes("j"), "j is Vimma's");

      // The second Esc is normal mode's: the page has it first, and the dialog closes.
      EventUtils.synthesizeKey("KEY_Escape");
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [],
            () =>
              !(/** @type {HTMLDialogElement} */ (content.document.getElementById("dialog")).open),
          ),
        "the page's Esc closes its dialog",
      );
      Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
    },
    TRAP,
    "insert",
  );
});

// Behaviour 7: `gi` enters insert twice, by the field's focus report and by its own answer that a
// field took focus, which comes after it. Esc pressed between the two leaves insert, and the late
// answer does not undo it (#1873: on a busy runner a test's Esc came between them).
add_task(async function esc_before_gi_s_answer_stays_in_normal() {
  const focusNthInput = VimmaActors.focusNthInput;
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => (release = () => resolve(undefined)));
  /** @type {Promise<boolean> | null} */
  let answered = null;
  VimmaActors.focusNthInput = (/** @type {Parameters<typeof focusNthInput>} */ ...args) =>
    (answered = (async () => {
      const took = await focusNthInput.apply(VimmaActors, args);
      await held;
      return took;
    })());
  try {
    await withPage(async (browser) => {
      EventUtils.synthesizeKey("g");
      EventUtils.synthesizeKey("i");
      await waitForMode(browser, "insert");
      await waitForActive(browser, "first");
      await leaveInsert(browser);
      release();
      Assert.ok(await answered, "gi's field took focus");
      await TestUtils.waitForTick();
      Assert.equal(VimmaHost._browserMode(browser), "normal", "gi's answer leaves Esc's normal");
      await pageFocuses(browser, "first");
      await SpecialPowers.spawn(browser, [], () => {});
      Assert.equal(VimmaHost._browserMode(browser), "normal", "Esc's hold is still on");
    });
  } finally {
    VimmaActors.focusNthInput = focusNthInput;
  }
});

/**
 * Waits until the page has had Esc and Esc's blur has run there: nothing is focused, and the
 * blur's own focus report has reached the parent, since it was sent before the last answer.
 * @param {XULBrowserElement} browser
 */
async function escapeBlurred(browser) {
  await TestUtils.waitForCondition(
    async () => (await pageKeys(browser)).includes("Escape"),
    "the page had the Esc",
  );
  await waitForActive(browser, "");
  // Every message the parent sent after the page's reply has reached the page.
  await SpecialPowers.spawn(browser, [], () => {});
}

// Behaviour 11: `gi` and Esc sent together (a script's keys, a very fast typist). The page focuses
// gi's field and answers before it gets the Esc, which went to it in normal mode, so the field's
// focus and gi's insert come in before the Esc's blur. Esc, the last key, wins: normal mode,
// nothing focused, and j is Vimma's (#2060).
add_task(async function gi_and_esc_sent_together_end_in_normal() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("i");
    EventUtils.synthesizeKey("KEY_Escape");
    await escapeBlurred(browser);
    Assert.equal(VimmaHost._browserMode(browser), "normal", "Esc, the last key, leaves insert");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await pageScrollY(browser)) === STEP,
      "j scrolls",
    );
    Assert.ok(!(await pageKeys(browser)).includes("j"), "the page did not get j");
  });
});

/**
 * Presses Esc in normal mode and then `keys` before the page's reply to the Esc, and waits until
 * every message the parent sent after that reply has reached the page.
 * @param {XULBrowserElement} browser
 * @param {string[]} keys
 */
async function escThen(browser, keys) {
  EventUtils.synthesizeKey("KEY_Escape");
  for (const key of keys) EventUtils.synthesizeKey(key);
  await TestUtils.waitForCondition(
    async () => (await pageKeys(browser)).includes("Escape"),
    "the page had the Esc",
  );
  await SpecialPowers.spawn(browser, [], () => {});
  await SpecialPowers.spawn(browser, [], () => {});
}

/**
 * The tab is in insert with `#id` focused, and typed text goes into it.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
async function typesInto(browser, id) {
  Assert.equal(VimmaHost._browserMode(browser), "insert", "the last key, i or gi, enters insert");
  Assert.equal(await activeId(browser), id, "its field keeps its focus");
  EventUtils.sendString("ab");
  Assert.ok(await waitForPageKey(browser, ["b"]), "the page got the keys");
  Assert.equal(await fieldValue(browser, id), "ab", "they went into its field");
}

// Behaviour 11, the other order: Esc in normal mode, then `i` or `gi` before the page's reply to
// the Esc. The last key asks for insert, so its insert and its field's focus stay; the Esc's blur
// does not take them (#2060).
add_task(async function esc_and_i_sent_together_end_in_insert() {
  await withPage(async (browser) => {
    await escThen(browser, ["i"]);
    await typesInto(browser, "first");
  });
});

add_task(async function esc_and_gi_sent_together_end_in_insert() {
  await withPage(async (browser) => {
    await escThen(browser, ["2", "g", "i"]);
    // gi's answer, which comes after its field's focus report.
    await waitForMode(browser, "insert");
    await typesInto(browser, "second");
  });
});

add_task(async function after_esc_on_a_trapping_page_i_click_and_tab_enter_insert() {
  await withPage(
    async (browser) => {
      await waitForActive(browser, "name");
      await countFocusins(browser, "name");
      await leaveInsert(browser);
      await waitForPageRefocus(browser, "name");

      EventUtils.synthesizeKey("i");
      await waitForMode(browser, "insert");
      EventUtils.synthesizeKey("a");
      await TestUtils.waitForCondition(
        async () => (await fieldValue(browser, "name")) === "a",
        "after i, a is typed",
      );

      await countFocusins(browser, "name");
      await leaveInsert(browser);
      await waitForPageRefocus(browser, "name");
      // A click on the field the page focused: it already has focus, so only the click tells.
      await BrowserTestUtils.synthesizeMouseAtCenter("#name", {}, browser);
      await waitForMode(browser, "insert");
      EventUtils.synthesizeKey("b");
      await TestUtils.waitForCondition(
        async () => (await fieldValue(browser, "name")) === "ab",
        "after a click, b is typed",
      );

      await countFocusins(browser, "name");
      await leaveInsert(browser);
      await waitForPageRefocus(browser, "name");
      EventUtils.synthesizeKey("KEY_Tab");
      await waitForActive(browser, "email");
      await waitForMode(browser, "insert");
      EventUtils.synthesizeKey("c");
      await TestUtils.waitForCondition(
        async () => (await fieldValue(browser, "email")) === "c",
        "after Tab, c is typed",
      );
    },
    TRAP,
    "insert",
  );
});

add_task(async function a_page_focusing_a_field_after_a_click_enters_insert() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    // A click on the page, then its script focuses a field: the user acted after the Esc.
    await SpecialPowers.spawn(browser, [], () => {
      const doc = content.document;
      /** @type {HTMLElement} */ (doc.getElementById("button")).addEventListener("click", () => {
        content.setTimeout(
          () => /** @type {HTMLElement} */ (doc.getElementById("second")).focus(),
          0,
        );
      });
    });
    await BrowserTestUtils.synthesizeMouseAtCenter("#button", {}, browser);
    await waitForActive(browser, "second");
    await waitForMode(browser, "insert");
  });
});

add_task(async function a_page_focusing_a_field_after_a_click_on_no_control_enters_insert() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    // A click on something that takes no focus (a toolbar item that prevents its mousedown),
    // then the page focuses a field a task later: the click is the user's.
    await SpecialPowers.spawn(browser, [], () => {
      const doc = content.document;
      const item = doc.createElement("div");
      item.id = "item";
      item.textContent = "item";
      item.addEventListener("mousedown", (e) => e.preventDefault());
      item.addEventListener("click", () => {
        content.setTimeout(
          () => /** @type {HTMLElement} */ (doc.getElementById("second")).focus(),
          0,
        );
      });
      doc.body.prepend(item);
    });
    await BrowserTestUtils.synthesizeMouseAtCenter("#item", {}, browser);
    await waitForActive(browser, "second");
    await waitForMode(browser, "insert");
  });
});

/**
 * Notes in `frame` when its field gets focus, for `frameHadFocus`.
 * @param {BrowsingContext} frame
 */
function noteFrameFocus(frame) {
  return SpecialPowers.spawn(frame, [], () => {
    const win = content.wrappedJSObject;
    win.vimmaFocused = false;
    content.document.getElementById("framed")?.addEventListener("focus", () => {
      win.vimmaFocused = true;
    });
  });
}

/**
 * Waits until the field of `frame` has had focus since `noteFrameFocus`, whether or not it
 * still has it.
 * @param {BrowsingContext} frame
 */
function frameHadFocus(frame) {
  return SpecialPowers.spawn(frame, [], () =>
    ContentTaskUtils.waitForCondition(
      () => content.wrappedJSObject.vimmaFocused,
      "Tab has moved focus into the frame",
    ),
  );
}

// Behaviour 7: a focus report the frame sent before Esc reached it does not undo the Esc.
add_task(async function esc_right_after_tab_into_a_cross_origin_frame_stays_in_normal() {
  await withPage(async (browser) => {
    const frame = contextOf(browser).children[0];
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    await noteFrameFocus(frame);
    EventUtils.synthesizeKey("KEY_Tab");
    // Esc before the frame's process has reported the focus Tab gave it.
    /** @type {string[]} */
    const seen = [];
    const original = VimmaHost.onModeChange;
    VimmaHost.onModeChange = (b, mode) => {
      if (b === browser) seen.push(mode);
      original.call(VimmaHost, b, mode);
    };
    try {
      EventUtils.synthesizeKey("KEY_Escape");
      EventUtils.synthesizeKey("j");
      // Not that the frame keeps it: when the Tab, which came before Esc, reached the frame
      // before Esc's blur reached the page (seen on the macOS runner), the blur takes it
      // (behaviour 8; `the_blur_after_the_frame_took_the_tab_focus_takes_it`).
      await frameHadFocus(frame);
      // Every report either document sent before these round trips has been handled.
      await SpecialPowers.spawn(frame, [], () => {});
      await SpecialPowers.spawn(browser, [], () => {});
      await SpecialPowers.spawn(frame, [], () => {});
      Assert.deepEqual(seen, ["normal"], "after Esc the tab never went back to insert");
      Assert.equal(await fieldValue(frame, "framed"), "", "j is not typed into the frame");
      Assert.equal(await fieldValue(browser, "first"), "", "nor into the page");
    } finally {
      VimmaHost.onModeChange = original;
    }
  }, TAB_FRAME);
});

// Tab, then Esc, where the Tab's focus reaches the cross-origin frame before Esc's blur reaches
// the page, as the macOS runner has it: the Tab came before Esc, so the blur takes the frame's
// focus (behaviour 8), and the tab stays in normal.
add_task(async function the_blur_after_the_frame_took_the_tab_focus_takes_it() {
  await withPage(async (browser) => {
    const frame = contextOf(browser).children[0];
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    // Esc's blur, kept from the page until the frame has the Tab's focus.
    const actor = windowGlobalOf(contextOf(browser)).getActor("Vimma");
    /** @type {{ blur: { gen?: number; keys?: number } | null }} */
    const held = { blur: null };
    const send = actor.sendAsyncMessage;
    actor.sendAsyncMessage = function (name, data) {
      if (name === "Vimma:Blur" && !held.blur) {
        held.blur = /** @type {{ gen?: number; keys?: number }} */ (data);
        return undefined;
      }
      return send.call(this, name, data);
    };
    EventUtils.synthesizeKey("KEY_Tab");
    /** @type {string[]} */
    const seen = [];
    const original = VimmaHost.onModeChange;
    VimmaHost.onModeChange = (b, mode) => {
      if (b === browser) seen.push(mode);
      original.call(VimmaHost, b, mode);
    };
    try {
      EventUtils.synthesizeKey("KEY_Escape");
      actor.sendAsyncMessage = send;
      Assert.equal(held.blur?.keys, 1, "the blur counts the Tab before it");
      EventUtils.synthesizeKey("j");
      await waitForActive(frame, "framed");
      // The child's own handling of a blur that came late, as the parent's message would run.
      await SpecialPowers.spawn(browser, [held.blur], (data) => {
        const child = /** @type {{ receiveMessage(msg: object): unknown }} */ (
          /** @type {unknown} */ (content.windowGlobalChild?.getActor("Vimma"))
        );
        child.receiveMessage({ name: "Vimma:Blur", data });
      });
      await TestUtils.waitForCondition(
        () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
        "the blur took the frame's focus",
      );
      await SpecialPowers.spawn(frame, [], () => {});
      await SpecialPowers.spawn(browser, [], () => {});
      await SpecialPowers.spawn(frame, [], () => {});
      Assert.deepEqual(seen, ["normal"], "after Esc the tab never went back to insert");
      Assert.equal(await activeId(frame), "", "nothing is focused in the frame");
      Assert.equal(await fieldValue(frame, "framed"), "", "j is not typed into the frame");
      Assert.equal(await fieldValue(browser, "first"), "", "nor into the page");
    } finally {
      actor.sendAsyncMessage = send;
      VimmaHost.onModeChange = original;
    }
  }, TAB_FRAME);
});

// After Esc, Tab into a cross-origin frame's field enters insert: its process handles no input,
// but the parent passed the page a key.
add_task(async function after_esc_tab_into_a_cross_origin_frame_enters_insert() {
  await withPage(async (browser) => {
    const frame = contextOf(browser).children[0];
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    await pageFocuses(browser, "first");
    await SpecialPowers.spawn(browser, [], () => {});
    Assert.equal(VimmaHost._browserMode(browser), "normal", "a scripted focus stays in normal");
    EventUtils.synthesizeKey("KEY_Tab");
    await waitForActive(frame, "framed");
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await fieldValue(frame, "framed")) === "j",
      "j is typed into the frame",
    );
  }, TAB_FRAME);
});

/**
 * Whether `#id` has focus and draws its keyboard focus ring.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
function focusVisible(browser, id) {
  return SpecialPowers.spawn(browser, [id], (i) => {
    const el = /** @type {HTMLElement} */ (content.document.getElementById(i));
    return content.document.activeElement === el && el.matches(":focus-visible");
  });
}

// Esc in normal mode clears the page's focus, so the ring Tab drew goes away (m1-core-logic,
// § Esc).
add_task(async function esc_in_normal_mode_blurs_what_tab_focused() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    EventUtils.synthesizeKey("KEY_Tab");
    await waitForActive(browser, "button");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "a focused button stays in normal");
    Assert.ok(await focusVisible(browser, "button"), "Tab draws the button's focus ring");

    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(browser, [], () => {
          const doc = content.document;
          return doc.activeElement === doc.body && !doc.querySelector(":focus-visible");
        }),
      "Esc leaves nothing focused in the page",
    );
    Assert.ok((await pageKeys(browser)).includes("Escape"), "the page still had the Esc");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

/**
 * Keeps the page's process busy for half a second from its next task, so that the keys pressed next
 * and Esc's blur all wait there: the process then handles input first (#850).
 * @param {XULBrowserElement} browser
 */
function busyPage(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    content.setTimeout(() => {
      const end = Date.now() + 500;
      while (Date.now() < end) {
        // busy
      }
    }, 0);
  });
}

/**
 * Waits for the Tab pressed right after Esc to have moved focus to #button, then for Esc's blur
 * to have run, so that the focus read next is the one the blur left. A read right after the
 * keys is not enough: a page whose refresh driver waits for its next tick runs messages, a
 * test's read among them, ahead of the keys it has received (`animatingPage`), and the read
 * then sees the blur's focus before the Tab's (the macOS runner's `"" == "button"`).
 * @param {XULBrowserElement} browser
 */
async function tabFocusAfterTheBlur(browser) {
  // Each read is a message sent after the blur, which runs, or is held, before it.
  await waitForActive(browser, "button");
  // A held blur is a task of input priority (VimmaChild, #afterInput): one queued after it.
  await SpecialPowers.spawn(
    browser,
    [],
    () =>
      new Promise((resolve) =>
        Services.tm.dispatchToMainThread(
          () => resolve(undefined),
          Ci.nsIRunnablePriority.PRIORITY_INPUT_HIGH,
        ),
      ),
  );
}

// Tab right after Esc: the page's process can handle the Tab before Esc's blur, which must
// then leave the focus Tab gave (#850).
add_task(async function tab_right_after_esc_on_a_busy_page_keeps_its_focus() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    // The order the page had its keys and focus changes in, logged for a failure on the macOS
    // runner, which cannot be watched (it failed there once with nothing focused).
    await SpecialPowers.spawn(browser, [], () => {
      const win = content.wrappedJSObject;
      win.vimmaOrder = [];
      for (const type of ["keydown", "focusin", "focusout"]) {
        content.addEventListener(
          type,
          (/** @type {Event} */ e) => {
            const what =
              e instanceof content.KeyboardEvent ? e.key : /** @type {Element} */ (e.target).id;
            win.vimmaOrder.push(`${type} ${what}`);
          },
          true,
        );
      }
    });
    await busyPage(browser);
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("KEY_Tab");
    await tabFocusAfterTheBlur(browser);
    const order = await SpecialPowers.spawn(browser, [], () => [
      ...content.wrappedJSObject.vimmaOrder,
    ]);
    info(`the page had: ${order.join(", ")}`);
    Assert.equal(await activeId(browser), "button", "Tab's focus stays");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

/**
 * Makes the page draw a frame on every refresh, until it closes. While its refresh driver
 * waits for the next tick, its process runs messages (Vimma:Blur, a test's reads) ahead of the
 * keys it has received, as a page with an animation does (InputTaskManager.cpp,
 * GetPriorityModifierForEventLoopTurnForStrictVsyncAlignment).
 * @param {XULBrowserElement} browser
 */
function animatingPage(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const tick = () => content.requestAnimationFrame(tick);
    tick();
  });
}

// Tab right after Esc on a page that draws on every refresh: the blur can run before the Tab,
// and the Tab then moves focus on from the field it left.
add_task(async function tab_right_after_esc_on_an_animating_page_keeps_its_focus() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    await animatingPage(browser);
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("KEY_Tab");
    await tabFocusAfterTheBlur(browser);
    Assert.equal(await activeId(browser), "button", "Tab's focus stays");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

// Tab right before Esc: the page handled it before the blur was asked for, so the blur takes
// the focus Tab gave.
add_task(async function tab_right_before_esc_on_a_busy_page_is_blurred() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "first");
    await waitForMode(browser, "insert");
    // Where the Tab found focus: Esc's blur waits for it (behaviour 10).
    await SpecialPowers.spawn(browser, [], () => {
      const win = content.wrappedJSObject;
      content.addEventListener("keydown", (e) => {
        if (e.key === "Tab") win.vimmaTabFrom = content.document.activeElement?.id ?? "";
      });
    });
    await busyPage(browser);
    EventUtils.synthesizeKey("KEY_Tab");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitForActive(browser, "");
    const from = await SpecialPowers.spawn(browser, [], () => content.wrappedJSObject.vimmaTabFrom);
    Assert.equal(from, "first", "the Tab ran before the blur");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

// A key right after Esc that the page gets but that moves no focus: the late blur still
// takes the field's.
add_task(async function a_key_right_after_esc_on_a_busy_page_still_blurs() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    await busyPage(browser);
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("KEY_Shift");
    await SpecialPowers.spawn(browser, [], () => {});
    Assert.ok((await pageKeys(browser)).includes("Shift"), "the page got the key");
    Assert.equal(await activeId(browser), "", "nothing is focused in the page");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

/**
 * Keeps the page painting a frame that takes most of each refresh interval, until `stop()`: keys
 * and Esc's blur then arrive while it paints, and wait there together. Within a refresh interval
 * of its last paint the process runs messages, such as the blur, before input
 * (InputTaskManager, GetPriorityModifierForEventLoopTurnForStrictVsyncAlignment).
 * @param {XULBrowserElement} browser
 */
async function busyFrames(browser) {
  await SpecialPowers.spawn(browser, [], () => {
    const win = content;
    /** @type {{ vimmaBusyFrames?: boolean }} */ (win.wrappedJSObject).vimmaBusyFrames = true;
    const frame = () => {
      if (!(/** @type {{ vimmaBusyFrames?: boolean }} */ (win.wrappedJSObject).vimmaBusyFrames)) {
        return;
      }
      const end = win.performance.now() + 12;
      while (win.performance.now() < end) {
        // busy
      }
      win.requestAnimationFrame(frame);
    };
    win.requestAnimationFrame(frame);
  });
  return {
    stop: () =>
      SpecialPowers.spawn(browser, [], () => {
        /** @type {{ vimmaBusyFrames?: boolean }} */ (content.wrappedJSObject).vimmaBusyFrames =
          false;
      }),
  };
}

// Keys typed right before Esc: on a busy page they and Esc's blur wait in the page's process
// together, and the blur must not run before them, or the last letters typed are lost
// (behaviour 10).
add_task(async function keys_right_before_esc_on_a_busy_page_reach_the_field() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "second");
    await waitForMode(browser, "insert");
    const frames = await busyFrames(browser);
    // At a refresh of this window, when the page starts painting the same one.
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    EventUtils.sendString("ab");
    EventUtils.synthesizeKey("KEY_Escape");
    // Esc's blur, which comes after the keys.
    await waitForActive(browser, "");
    await frames.stop();
    Assert.equal(await fieldValue(browser, "second"), "ab", "the field got both keys");
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
  });
});

// A Vimma key right after Esc (`j`, a message to the page as the blur is) waits behind the held
// blur too: the keys typed before Esc are in first, then the blur, then the scroll.
add_task(async function a_vimma_key_right_after_esc_on_a_busy_page_comes_after_the_keys() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "second");
    await waitForMode(browser, "insert");
    // Where the page was scrolled to as each key typed into the field.
    await SpecialPowers.spawn(browser, [], () => {
      const win = content.wrappedJSObject;
      win.vimmaTypedAt = [];
      content.document.getElementById("second")?.addEventListener("input", () => {
        win.vimmaTypedAt.push(content.scrollY);
      });
    });
    const frames = await busyFrames(browser);
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    EventUtils.sendString("ab");
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await pageScrollY(browser)) === STEP,
      "j scrolls",
    );
    await waitForActive(browser, "");
    await frames.stop();
    Assert.equal(await fieldValue(browser, "second"), "ab", "the field got both keys");
    const typedAt = await SpecialPowers.spawn(browser, [], () =>
      Array.from(content.wrappedJSObject.vimmaTypedAt),
    );
    Assert.deepEqual(typedAt, [0, 0], "both before the scroll");
  });
});

/**
 * @typedef {{ sendAsyncMessage(name: string, data?: object): void,
 *   sendQuery(name: string, data?: object): Promise<unknown> }} PageActor
 */

/**
 * The parent's side of the page's actor, to send Esc's blur as the parent does, with `keys` above
 * any count the page can have, so that the page holds it (behaviour 10).
 * @param {XULBrowserElement} browser
 * @returns {PageActor}
 */
function pageActor(browser) {
  const actor = browser.browsingContext?.currentWindowGlobal?.getActor("Vimma");
  return /** @type {PageActor} */ (/** @type {unknown} */ (actor));
}

/**
 * Resolves once the page has painted two more frames: input tasks still waiting have run by then,
 * since the page runs input ahead of a waiting refresh.
 * @param {XULBrowserElement} browser
 */
function twoFrames(browser) {
  return SpecialPowers.spawn(
    browser,
    [],
    () =>
      new Promise((resolve) =>
        content.requestAnimationFrame(() => content.requestAnimationFrame(resolve)),
      ),
  );
}

// A blur that waited behind a held one runs in its turn: holding it again would put it behind the
// messages after it, and `i` after two quick Escs would end with nothing focused (decision 23).
add_task(async function a_blur_queued_behind_a_held_one_runs_before_the_messages_after_it() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "second");
    await waitForMode(browser, "insert");
    // A key still held down: no keyup, so a blur waits for its keypress.
    EventUtils.synthesizeKey("a", { type: "keydown" });
    await waitForPageKey(browser, ["a"]);
    const frames = await busyFrames(browser);
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    const actor = pageActor(browser);
    actor.sendAsyncMessage("Vimma:Blur", { gen: 1000, keys: 1000 });
    actor.sendAsyncMessage("Vimma:Blur", { gen: 1001, keys: 1000 });
    actor.sendAsyncMessage("Vimma:FocusInput", {});
    await actor.sendQuery("Vimma:ScrollFraction");
    await frames.stop();
    await twoFrames(browser);
    EventUtils.synthesizeKey("a", { type: "keyup" });
    // `i` focuses the page's first field: the user was in none.
    Assert.equal(await activeId(browser), "first", "i's focus stays");
  });
});

// A page that takes Esc itself (preventDefault, as a menu that closes on Esc) keeps its focus.
add_task(async function esc_the_page_takes_keeps_its_focus() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "editor");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    await SpecialPowers.spawn(browser, [], () => {
      content.document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") e.preventDefault();
      });
    });
    EventUtils.synthesizeKey("KEY_Tab");
    await waitForActive(browser, "button");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      async () => (await pageKeys(browser)).includes("Escape"),
      "the page had the Esc",
    );
    // Every message the parent sent after the page's reply has reached the page.
    await SpecialPowers.spawn(browser, [], () => {});
    await SpecialPowers.spawn(browser, [], () => {});
    Assert.equal(await activeId(browser), "button", "the button keeps focus");
  });
});

/**
 * The caret of the text field `#id`: its selection's start and end.
 * @param {XULBrowserElement} browser
 * @param {string} id
 * @returns {Promise<{ start: number, end: number, length: number }>}
 */
function fieldCaret(browser, id) {
  return SpecialPowers.spawn(browser, [id], (i) => {
    const el = /** @type {HTMLInputElement} */ (content.document.getElementById(i));
    return { start: el.selectionStart ?? -1, end: el.selectionEnd ?? -1, length: el.value.length };
  });
}

/**
 * Asserts that `#id`'s caret is collapsed at the end of its text.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
async function assertCaretAtEnd(browser, id) {
  const { start, end, length } = await fieldCaret(browser, id);
  Assert.deepEqual([start, end], [length, length], `#${id}'s caret is at the end of its text`);
}

// Behaviour 9: `i` and `gi` put the caret at the end of a field the user has not been in.
add_task(async function i_puts_the_caret_at_the_end_of_a_prefilled_field() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "query");
    await assertCaretAtEnd(browser, "query");
    EventUtils.sendString("x");
    await TestUtils.waitForCondition(
      async () => (await fieldValue(browser, "query")) === "vimma queryx",
      "the typed text follows the field's text",
    );
  }, CARET);
});

add_task(async function gi_puts_the_caret_at_the_end_of_a_prefilled_textarea() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("2");
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "notes");
    await assertCaretAtEnd(browser, "notes");
  }, CARET);
});

add_task(async function gi_puts_the_caret_at_the_end_of_an_editor() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("3");
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "editor");
    const after = await SpecialPowers.spawn(browser, [], () => {
      const doc = content.document;
      const editor = /** @type {HTMLElement} */ (doc.getElementById("editor"));
      const sel = /** @type {Selection} */ (doc.getSelection());
      if (!sel.isCollapsed || !sel.focusNode) return null;
      const rest = doc.createRange();
      rest.setStart(sel.focusNode, sel.focusOffset);
      rest.setEnd(editor, editor.childNodes.length);
      return rest.toString();
    });
    Assert.strictEqual(after, "", "the editor's caret is collapsed after all of its text");
  }, CARET);
});

add_task(async function i_puts_the_caret_at_the_end_of_a_last_field_the_page_focused() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "notes");
    await waitForMode(browser, "insert");
    await leaveInsert(browser);
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "notes");
    await assertCaretAtEnd(browser, "notes");
  }, CARET);
});

add_task(async function i_keeps_the_caret_the_user_left_in_the_last_field() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "query");
    await SpecialPowers.spawn(browser, [], () =>
      /** @type {HTMLInputElement} */ (content.document.getElementById("query")).setSelectionRange(
        5,
        5,
      ),
    );
    EventUtils.synthesizeKey("KEY_ArrowRight");
    await TestUtils.waitForCondition(
      async () => (await fieldCaret(browser, "query")).start === 6,
      "the user's key moved the caret",
    );
    await leaveInsert(browser);
    await waitForActive(browser, "");
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "query");
    const { start, end } = await fieldCaret(browser, "query");
    Assert.deepEqual([start, end], [6, 6], "the caret is where the user left it");
  }, CARET);
});

/**
 * Presses `<count>gi`.
 * @param {number} count
 */
function countGi(count) {
  EventUtils.synthesizeKey(String(count));
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("i");
}

add_task(async function gi_puts_the_caret_at_the_end_of_an_editor_s_last_block() {
  await withPage(async (browser) => {
    countGi(4);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "blocks");
    EventUtils.sendString("x");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(browser, [], () =>
          content.document.getElementById("blocks")?.textContent?.includes("x"),
        ),
      "the editor has the typed text",
    );
    const blocks = await SpecialPowers.spawn(browser, [], () => {
      const editor = /** @type {HTMLElement} */ (content.document.getElementById("blocks"));
      return [...editor.children].map((p) => p.textContent);
    });
    Assert.deepEqual(blocks, ["one", "twox"], "the text went at the end of the last paragraph");
  }, CARET);
});

add_task(async function gi_puts_the_caret_at_the_end_of_an_email_field() {
  await withPage(async (browser) => {
    countGi(5);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "mail");
    EventUtils.sendString("x");
    await TestUtils.waitForCondition(
      async () => (await fieldValue(browser, "mail")) === "a@example.comx",
      "the typed text follows the field's text",
    );
  }, CARET);
});

add_task(async function gi_keeps_the_selection_a_page_makes_on_focus() {
  await withPage(async (browser) => {
    countGi(6);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "picked");
    const { start, end, length } = await fieldCaret(browser, "picked");
    Assert.deepEqual([start, end], [0, length], "the page's select-all stays");
  }, CARET);
});

add_task(async function gi_scrolls_a_long_textarea_to_its_caret() {
  await withPage(async (browser) => {
    countGi(7);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "long");
    await assertCaretAtEnd(browser, "long");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(browser, [], () => {
          const el = /** @type {HTMLTextAreaElement} */ (content.document.getElementById("long"));
          // Its last line is in view; the field's bottom padding may stay below it.
          return el.scrollTop > 0 && el.scrollTopMax - el.scrollTop < el.clientHeight;
        }),
      "the textarea shows its last line",
    );
  }, CARET);
});

add_task(async function a_hint_on_a_prefilled_field_puts_the_caret_at_the_end() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("f");
    await TestUtils.waitForCondition(
      () => VimmaHost._hints(window)?.hints.length,
      "hints are drawn",
    );
    const rect = await SpecialPowers.spawn(browser, [], () => {
      const r = /** @type {HTMLElement} */ (
        content.document.getElementById("query")
      ).getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    const hint = /** @type {HostHints} */ (VimmaHost._hints(window)).hints.find(
      (h) =>
        rect.x >= h.target.rect.x &&
        rect.x <= h.target.rect.x + h.target.rect.width &&
        rect.y >= h.target.rect.y &&
        rect.y <= h.target.rect.y + h.target.rect.height,
    );
    Assert.ok(hint, "the field has a label");
    for (const c of /** @type {HostHint} */ (hint).label) EventUtils.synthesizeKey(c);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "query");
    await assertCaretAtEnd(browser, "query");
  }, CARET);
});

/**
 * Clicks `#query` at its left edge, before its text, and waits for the caret the click puts at 0.
 * @param {XULBrowserElement} browser
 */
async function clickBeforeQueryText(browser) {
  await BrowserTestUtils.synthesizeMouse("#query", 2, 8, {}, browser);
  await waitForActive(browser, "query");
  const { start, end } = await fieldCaret(browser, "query");
  Assert.deepEqual([start, end], [0, 0], "the click put the caret before the text");
}

/**
 * Leaves insert, presses `i`, and asserts that `#query`'s caret is still at 0, where the user put
 * it: a caret at 0 is the one `i` moves unless the field counts as been in.
 * @param {XULBrowserElement} browser
 */
async function assertIKeepsCaretAtStart(browser) {
  await leaveInsert(browser);
  await waitForActive(browser, "");
  EventUtils.synthesizeKey("i");
  await waitForMode(browser, "insert");
  await waitForActive(browser, "query");
  const { start, end } = await fieldCaret(browser, "query");
  Assert.deepEqual([start, end], [0, 0], "the caret is where the user put it");
}

add_task(async function i_keeps_a_caret_the_user_moved_to_the_start_with_keys() {
  await withPage(async (browser) => {
    EventUtils.synthesizeKey("i");
    await waitForMode(browser, "insert");
    await waitForActive(browser, "query");
    await assertCaretAtEnd(browser, "query");
    for (let n = 0; n < "vimma query".length; n++) EventUtils.synthesizeKey("KEY_ArrowLeft");
    await TestUtils.waitForCondition(
      async () => (await fieldCaret(browser, "query")).start === 0,
      "the user's keys moved the caret to the start",
    );
    await assertIKeepsCaretAtStart(browser);
  }, CARET);
});

add_task(async function i_keeps_a_caret_a_click_into_the_field_put_at_the_start() {
  await withPage(async (browser) => {
    await clickBeforeQueryText(browser);
    await waitForMode(browser, "insert");
    await assertIKeepsCaretAtStart(browser);
  }, CARET);
});

add_task(async function i_keeps_a_caret_a_click_put_at_the_start_of_a_field_the_page_focused() {
  await withPage(async (browser) => {
    await pageFocuses(browser, "query");
    await waitForMode(browser, "insert");
    await clickBeforeQueryText(browser);
    await assertIKeepsCaretAtStart(browser);
  }, CARET);
});

add_task(async function gi_puts_the_caret_after_a_non_editable_chip_at_an_editor_s_end() {
  await withPage(async (browser) => {
    countGi(8);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "chip");
    EventUtils.sendString("x");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(browser, [], () =>
          content.document.getElementById("chip")?.textContent?.includes("x"),
        ),
      "the editor has the typed text",
    );
    const parts = await SpecialPowers.spawn(browser, [], () => {
      const chip = /** @type {HTMLElement} */ (content.document.getElementById("chip"));
      return [chip.textContent, chip.querySelector("span")?.textContent];
    });
    Assert.deepEqual(parts, ["Hi @alicex", "@alice"], "the text went after the chip");
  }, CARET);
});

add_task(async function gi_scrolls_the_caret_at_the_end_of_a_tall_editor_into_view() {
  await withPage(async (browser) => {
    countGi(9);
    await waitForMode(browser, "insert");
    await waitForActive(browser, "tall");
    await TestUtils.waitForCondition(
      () =>
        SpecialPowers.spawn(browser, [], () => {
          const doc = content.document;
          const sel = /** @type {Selection} */ (doc.getSelection());
          if (!sel.isCollapsed || sel.focusNode?.textContent !== "paragraph 80") return false;
          // The caret's own box: the line it is on is on screen.
          const caret = sel.getRangeAt(0).getBoundingClientRect();
          return caret.top >= 0 && caret.top < doc.documentElement.clientHeight;
        }),
      "the caret's line is in view",
    );
  }, CARET);
});

/**
 * The text of `#id`, an editor.
 * @param {XULBrowserElement} browser
 * @param {string} id
 */
function editorText(browser, id) {
  return SpecialPowers.spawn(
    browser,
    [id],
    (i) => /** @type {HTMLElement} */ (content.document.getElementById(i)).textContent,
  );
}

// Behaviour 13 (#2020): a chat composer focuses itself again when it loses focus, at once, in a
// task or 400 ms later. After Esc the tab stays in normal; the first key the page gets ends the
// hold, and the composer it was typed into then puts the tab in insert, so the keys after it are
// typed too rather than run as Vimma's (`d` scrolled the message list).
add_task(async function a_key_the_page_gets_after_esc_types_on_in_the_field_it_refocused() {
  for (const variant of ["?now", "", "?late"]) {
    await withPage(async (browser) => {
      EventUtils.synthesizeKey("i");
      await waitForMode(browser, "insert");
      await waitForActive(browser, "composer");
      EventUtils.sendString("ab");
      await countFocusins(browser, "composer");
      await leaveInsert(browser);
      await waitForPageRefocus(browser, "composer");
      Assert.equal(VimmaHost._browserMode(browser), "normal", `${variant}: normal after Esc`);

      EventUtils.synthesizeKey(UNBOUND);
      await waitForMode(browser, "insert");
      EventUtils.sendString("jd");
      await TestUtils.waitForCondition(
        async () => (await editorText(browser, "composer")) === `ab${UNBOUND}jd`,
        `${variant}: the keys after the page's key are typed`,
      );
      Assert.equal(
        await SpecialPowers.spawn(
          browser,
          [],
          () => /** @type {HTMLElement} */ (content.document.getElementById("messages")).scrollTop,
        ),
        0,
        `${variant}: d did not scroll the list`,
      );
    }, CHAT + variant);
  }
});

// Behaviour 14 (#2020): a dialog whose Escape listener is on the dialog element, not on the
// document (Element's ctrl+k search). Esc leaves its field for the dialog, not for the body, so
// the second Esc, which the page has first, reaches the dialog's listener and closes it.
add_task(async function esc_esc_closes_a_dialog_that_listens_on_itself() {
  await withPage(
    async (browser) => {
      await waitForActive(browser, "search");
      await leaveInsert(browser);
      // Esc's blur has reached the page: the field has lost focus.
      await TestUtils.waitForCondition(
        async () => (await activeId(browser)) !== "search",
        "the field lost focus",
      );

      EventUtils.synthesizeKey("KEY_Escape");
      await TestUtils.waitForCondition(
        () =>
          SpecialPowers.spawn(
            browser,
            [],
            () => /** @type {HTMLElement} */ (content.document.getElementById("dialog")).hidden,
          ),
        "the second Esc closes the dialog",
      );
      Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab is in normal");
    },
    DIALOG,
    "insert",
  );
});

/**
 * Esc in the dialog fixture's field, then a key the page gets: the tab stays in normal.
 * @param {XULBrowserElement} browser
 */
async function escThenAPageKeyStaysNormal(browser) {
  await waitForActive(browser, "search");
  await leaveInsert(browser);
  await TestUtils.waitForCondition(
    async () => (await activeId(browser)) !== "search",
    "the field lost focus",
  );
  EventUtils.synthesizeKey(UNBOUND);
  Assert.ok(await waitForPageKey(browser, [UNBOUND]), "the page got the key");
  await SpecialPowers.spawn(browser, [], () => {});
  Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab stays in normal");
}

// Decision 36: a dialog that is an editing host is not where Esc leaves focus, or the next key
// the page gets would put the tab back in insert there (behaviour 13).
add_task(async function esc_in_an_editable_dialog_leaves_no_editable_focus() {
  await withPage(escThenAPageKeyStaysNormal, DIALOG + "?editable", "insert");
});

// Decision 37: the dialog's focus is reported as a recheck, which is never set aside, so on a
// site whose every focus counts as a text field (`insert = "always"`) a key after Esc leaves the
// tab in normal.
add_task(async function esc_in_a_dialog_on_an_always_site_stays_in_normal() {
  VimmaHost.configure({ sites: [{ match: "example.com", insert: "always" }] });
  try {
    await withPage(escThenAPageKeyStaysNormal, DIALOG, "insert");
  } finally {
    VimmaHost.configure({ sites: [] });
  }
});

// Decision 37 reports only the dialog's own focus as a recheck: a field the page's handler
// focuses from it is the page's focus after Esc, which a key the page gets then types into
// (behaviour 13).
add_task(async function a_field_the_dialog_hands_focus_to_takes_the_keys_after_a_page_key() {
  await withPage(
    async (browser) => {
      await waitForActive(browser, "search");
      await leaveInsert(browser);
      await waitForActive(browser, "other");
      Assert.equal(VimmaHost._browserMode(browser), "normal", "Esc leaves insert");
      EventUtils.synthesizeKey(UNBOUND);
      await waitForMode(browser, "insert");
      EventUtils.sendString("jd");
      await TestUtils.waitForCondition(
        async () => (await fieldValue(browser, "other")) === `${UNBOUND}jd`,
        "the keys after the page's key are typed into the field",
      );
    },
    DIALOG + "?redirect",
    "insert",
  );
});
