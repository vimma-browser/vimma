/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/keyboard-logins.md, behaviour 9 and decision 8: while keyboard focus is in an
// extension's frame embedded in a web page, the tab is in insert mode. Behaviour 10 and decisions
// 9 and 17: `f` labels what can be clicked in such a frame, through the VimmaFrameHints actor,
// whose reply carries rectangles and kinds and no text. Security: docs/security/13-page-modes.md,
// K17 and K18; docs/security/12-agents-mcp.md, M92.

/* global focusContent -- from head.js */
/* global FRAME_PAGE, installFrameAddon, frameAddonFrame, clickInFrame, focusInFrame
   -- from head_vimma_extension_frames.js */

"use strict";

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_extension_frames.js",
  this,
);

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);
const { parseFrameHintsReply } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/frame-hints.mjs",
);

const OTHER_ORIGIN = FRAME_PAGE.replace("https://example.com/", "https://example.org/");

const FRAME_TIMEOUT_PREF = "vimma.hints.frameTimeoutMs";

/** Vimma's j step, in CSS pixels. */
const STEP = 60;

/**
 * Opens the fixture page with the add-on's frame in it, focused in normal mode, and runs `fn`.
 * @param {(browser: XULBrowserElement, frame: BrowsingContext, activated: () => Promise<string>)
 *   => Promise<void>} fn  `activated`: the id of the menu's next activated element
 */
async function withFramedPage(fn) {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["general.smoothScroll", false],
      // A frame's hints that come after vimma.hints.frameTimeoutMs (150 ms) are left out, and the
      // add-on's frame is a new document in the extension process for each task: on a busy
      // runner its first answer can take longer (0 of 4 labels on the macOS job). These tasks
      // check what the frame's answer holds, not the deadline, which browser_vimma_hints.js does.
      [FRAME_TIMEOUT_PREF, 5000],
    ],
  });
  const ext = await installFrameAddon();
  try {
    await BrowserTestUtils.withNewTab(FRAME_PAGE, async (browser) => {
      const frame = await frameAddonFrame(browser);
      await focusContent(browser);
      await waitForMode(browser, "normal");
      await fn(browser, frame, () => ext.awaitMessage("activated"));
    });
  } finally {
    await ext.unload();
    await SpecialPowers.popPrefEnv();
  }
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

/**
 * The mode the status bar's badge reads, as drawn: the host's status is computed when asked,
 * the badge only when something tells the bar that it may have changed.
 */
const shownMode = () =>
  document.getElementById("vimma-statusbar")?.querySelector('[data-segment="mode"]')?.textContent;

/** @param {"normal" | "insert"} mode */
function waitForShownMode(mode) {
  return TestUtils.waitForCondition(
    () => shownMode() === mode.toUpperCase(),
    `the status bar shows ${mode}`,
  );
}

/** @param {XULBrowserElement} browser */
function pageScrollY(browser) {
  return SpecialPowers.spawn(browser, [], () => content.scrollY);
}

/** @param {BrowsingContext} frame */
function searchValue(frame) {
  return SpecialPowers.spawn(
    frame,
    [],
    () => /** @type {HTMLInputElement} */ (content.document.getElementById("search")).value,
  );
}

/**
 * Lets the messages a focus change caused reach the parent before the mode is read.
 * @param {XULBrowserElement} browser
 */
async function settle(browser) {
  await SpecialPowers.spawn(browser, [], () => {});
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

add_task(async function focus_in_an_extension_frame_is_insert_mode() {
  await withFramedPage(async (browser, frame, activated) => {
    // A button, not a text field: the menu's rows are buttons, and the mode comes from the
    // frame, not from what kind of element has focus in it.
    await clickInFrame("#pick", frame);
    Assert.equal(await activated(), "pick", "the click pressed the menu's button");
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
    // The user is in the menu: an agent's keys wait, as they do while the user types in a field.
    Assert.ok(VimmaHost.inUse(browser), "the tab is in use");

    // A click on the page's text takes focus out of the menu: normal again, and shown so.
    await clickInFrame("#text", /** @type {BrowsingContext} */ (browser.browsingContext));
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function tab_from_normal_mode_into_the_frame_is_insert() {
  await withFramedPage(async (browser, frame) => {
    // Tab is not Vimma's in normal mode: the page moves focus, here into the menu, first in
    // the page's order. Only the keyboard moves focus, so no click redraws the status bar.
    EventUtils.synthesizeKey("KEY_Tab");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === frame,
      "Tab moved focus into the menu",
    );
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function a_script_focusing_the_frame_shows_insert() {
  await withFramedPage(async (browser, frame) => {
    await waitForShownMode("normal");
    // No key and no click: the page's window losing focus is the only sign the parent gets.
    await focusInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function focus_leaving_the_frame_by_script_shows_normal() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForShownMode("insert");
    // The page takes focus back to its own document, with no key and no click.
    await SpecialPowers.spawn(browser, [], () => Services.focus.clearFocus(content));
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
  });
});

add_task(async function a_letter_reaches_the_frame_and_runs_no_vimma_action() {
  await withFramedPage(async (browser, frame, activated) => {
    const tabs = gBrowser.tabs.length;
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    EventUtils.sendString("jx");
    Assert.deepEqual([await activated(), await activated()], ["search", "search"], "two inputs");
    await TestUtils.waitForCondition(
      async () => (await searchValue(frame)) === "jx",
      "j and x were typed into the menu's field",
    );
    Assert.equal(gBrowser.tabs.length, tabs, "x closed no tab");
    Assert.ok(gBrowser.selectedBrowser === browser, "the tab is still selected");
    Assert.equal(await pageScrollY(browser), 0, "j did not scroll the page");
  });
});

add_task(async function esc_returns_to_normal_and_to_the_page() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    await waitForMode(browser, "normal");
    await waitForShownMode("normal");
    EventUtils.synthesizeKey("j");
    await TestUtils.waitForCondition(
      async () => (await pageScrollY(browser)) === STEP,
      "j scrolls the page",
    );
    Assert.equal(await searchValue(frame), "", "nothing was typed into the menu");

    // The user's next click into the menu is insert again; j took the menu out of view.
    await SpecialPowers.spawn(browser, [], () => content.scrollTo(0, 0));
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function after_esc_a_script_focusing_the_frame_stays_in_normal() {
  await withFramedPage(async (browser, frame) => {
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === browser.browsingContext,
      "focus is back on the page",
    );
    // Script, not the user, puts focus back in the menu (a page that frames an extension's
    // page and refocuses it on blur): Esc is not undone (K4 for these frames).
    await focusInFrame("#search", frame);
    await settle(browser);
    Assert.equal(VimmaHost._browserMode(browser), "normal", "the tab stays in normal");
    Assert.equal(shownMode(), "NORMAL", "and the status bar says so");

    // The user's own click into the menu is insert again.
    await clickInFrame("#search", frame);
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function a_frame_the_page_focused_does_not_hold_an_agent_back() {
  await withFramedPage(async (browser, frame) => {
    // No key or click of the user's for a while: the focus is the page's own (mcp-drive D13).
    VimmaHost._forgetUserInputTimeForTests(browser);
    await focusInFrame("#search", frame);
    await waitForMode(browser, "insert");
    Assert.ok(!VimmaHost.inUse(browser), "an agent may still act on the page");
    // The user's click into the menu makes it theirs.
    await clickInFrame("#search", frame);
    await TestUtils.waitForCondition(() => VimmaHost.inUse(browser), "the tab is in use");
  });
});

add_task(async function the_users_frame_stays_theirs_while_they_read_it() {
  await withFramedPage(async (browser, frame, activated) => {
    await clickInFrame("#pick", frame);
    await activated();
    await waitForShownMode("insert");
    Assert.ok(VimmaHost.inUse(browser), "the user's click made the menu theirs");
    // The user reads the menu for longer than a recent input lasts: still theirs (D13).
    VimmaHost._forgetUserInputTimeForTests(browser);
    Assert.ok(VimmaHost.inUse(browser), "an agent still waits");
  });
});

add_task(async function a_page_cannot_claim_an_extension_frame() {
  await withFramedPage(async (browser) => {
    // The page draws frames of its own the way the add-on draws its menu: in a closed shadow
    // root, one cross-origin and one data: document, neither of which an extension owns.
    await SpecialPowers.spawn(browser, [OTHER_ORIGIN], async (other) => {
      const doc = content.document;
      const host = doc.createElement("div");
      const root = host.attachShadow({ mode: "closed" });
      const loads = [other, "data:text/html,<p id=text>not an extension</p>"].map((src) => {
        const frame = doc.createElement("iframe");
        frame.src = src;
        frame.style = "width: 300px; height: 120px";
        root.append(frame);
        return new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
      });
      doc.body.prepend(host);
      await Promise.all(loads);
      doc.body.getBoundingClientRect();
    });
    const top = /** @type {BrowsingContext} */ (browser.browsingContext);
    const pageFrames = top.children.filter(
      (c) =>
        !(
          /** @type {CanonicalBrowsingContext} */ (c).currentWindowGlobal?.documentPrincipal
            ?.addonPolicy
        ),
    );
    Assert.equal(pageFrames.length, 2, "sanity: the page's two frames");
    for (const frame of pageFrames) {
      await clickInFrame("#text", frame);
      await settle(browser);
      Assert.equal(VimmaHost._browserMode(browser), "normal", "a page's frame stays in normal");
      Assert.equal(shownMode(), "NORMAL", "and the status bar says so");
    }
  });
});

add_task(async function a_top_level_extension_page_is_unchanged() {
  await withFramedPage(async (_browser, frame) => {
    const url = /** @type {CanonicalBrowsingContext} */ (frame).currentURI?.spec ?? "";
    // An extension's own page in a tab: a page without Vimma's actor, in insert as before.
    await BrowserTestUtils.withNewTab(url, async (tab) => {
      Assert.equal(VimmaHost._browserMode(tab), "insert", "a whole extension page is insert");
    });
  });
});

/** The menu's elements `f` labels: its field, its two buttons and its link; not its text. */
const MENU_TARGETS = ["search", "pick", "other", "open"];

/** The labels drawn in chrome, as their text. */
function drawnLabels() {
  const overlay = document.getElementById("vimma-hints");
  if (!overlay) return [];
  return /** @type {HTMLElement[]} */ ([
    ...overlay.querySelectorAll(".vimma-hint:not([hidden])"),
  ]).map((el) => el.dataset.label);
}

/**
 * Presses `keys` in normal mode and waits for hint mode with its labels drawn.
 * @param {string[]} keys
 */
async function startHints(keys) {
  for (const k of keys) EventUtils.synthesizeKey(k, k === "F" ? { shiftKey: true } : {});
  await TestUtils.waitForCondition(
    () => VimmaHost._hints(window)?.hints.length && drawnLabels().length,
    "hints are drawn",
  );
  return /** @type {NonNullable<ReturnType<typeof VimmaHost._hints>>} */ (VimmaHost._hints(window));
}

/** Leaves hint mode, if it is on. */
async function endHints() {
  if (!VimmaHost._hints(window)) return;
  EventUtils.synthesizeKey("KEY_Escape");
  await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "hint mode ended");
}

/**
 * The centre of each of `ids` in `frame`, in the top page's CSS pixels.
 * @param {XULBrowserElement} browser @param {BrowsingContext} frame @param {string[]} ids
 * @returns {Promise<Record<string, { x: number, y: number }>>}
 */
async function centresInFrame(browser, frame, ids) {
  const inner = await SpecialPowers.spawn(frame, [ids], (list) => {
    /** @type {Record<string, { x: number, y: number }>} */
    const out = {};
    for (const id of list) {
      const r = /** @type {Element} */ (
        content.document.getElementById(id)
      ).getBoundingClientRect();
      out[id] = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }
    return out;
  });
  // The frame's place in the page: its viewport's origin, from the screen.
  const at = await SpecialPowers.spawn(frame, [], () => {
    const w = /** @type {{ mozInnerScreenX: number, mozInnerScreenY: number }} */ (
      /** @type {unknown} */ (content)
    );
    return { x: w.mozInnerScreenX, y: w.mozInnerScreenY };
  });
  const page = await SpecialPowers.spawn(browser, [], () => {
    const w = /** @type {{ mozInnerScreenX: number, mozInnerScreenY: number }} */ (
      /** @type {unknown} */ (content)
    );
    return { x: w.mozInnerScreenX, y: w.mozInnerScreenY };
  });
  /** @type {Record<string, { x: number, y: number }>} */
  const out = {};
  for (const [id, c] of Object.entries(inner)) {
    out[id] = { x: at.x - page.x + c.x, y: at.y - page.y + c.y };
  }
  return out;
}

/**
 * The hint whose target rect holds `c` and whose target is in `frame`.
 * @param {NonNullable<ReturnType<typeof VimmaHost._hints>>} hints
 * @param {BrowsingContext} frame @param {{ x: number, y: number }} c
 */
function hintAt(hints, frame, c) {
  return hints.hints.find(
    (h) =>
      h.target.bc === frame &&
      c.x >= h.target.rect.x &&
      c.x <= h.target.rect.x + h.target.rect.width &&
      c.y >= h.target.rect.y &&
      c.y <= h.target.rect.y + h.target.rect.height,
  );
}

add_task(async function the_page_names_the_frame_in_its_closed_shadow_root() {
  await withFramedPage(async (browser, frame) => {
    // The embedding page's own reply must name the menu's frame with its rectangle, or the
    // parent never reaches it (keyboard-logins I9).
    const raw = await /** @type {CanonicalBrowsingContext} */ (
      browser.browsingContext
    ).currentWindowGlobal
      ?.getActor("Vimma")
      .sendQuery("Vimma:CollectHints", { gen: 1, linksOnly: false });
    const named = /** @type {{ frames: { id: number, rect: { width: number } }[] }} */ (
      raw
    ).frames.find((f) => f.id === frame.id);
    Assert.ok(named, "the page's reply names the frame in its closed shadow root");
    Assert.greater(named?.rect.width ?? 0, 0, "with its rectangle");
  });
});

add_task(async function f_labels_the_buttons_in_the_frame() {
  await withFramedPage(async (browser, frame) => {
    const hints = await startHints(["f"]);
    const inFrame = hints.hints.filter((h) => h.target.bc === frame);
    Assert.equal(inFrame.length, MENU_TARGETS.length, "a label on each of the menu's targets");
    const centres = await centresInFrame(browser, frame, MENU_TARGETS);
    for (const id of MENU_TARGETS) {
      Assert.ok(hintAt(hints, frame, centres[id]), `${id} has a label over it`);
    }
    for (const h of inFrame) {
      Assert.ok(h.target.frameHints, "each is the frame actor's");
      Assert.ok(["click", "input"].includes(h.target.kind), "with a kind of the two");
      Assert.equal(h.target.href, undefined, "and no address");
      Assert.equal(h.target.text, undefined, "and no text");
    }
    Assert.ok(
      hints.hints.some((h) => h.target.bc !== frame),
      "the page's own field keeps its label",
    );
    await endHints();
  });
});

add_task(async function a_label_presses_the_button() {
  await withFramedPage(async (browser, frame, activated) => {
    let hints = await startHints(["f"]);
    let centres = await centresInFrame(browser, frame, ["pick", "search"]);
    const pick = /** @type {{ label: string }} */ (hintAt(hints, frame, centres.pick));
    for (const c of pick.label) EventUtils.synthesizeKey(c);
    Assert.equal(await activated(), "pick", "the label pressed the menu's button");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "hint mode ended");

    // The field's label gives it focus: the tab is in insert mode in the menu.
    hints = await startHints(["f"]);
    centres = await centresInFrame(browser, frame, ["search"]);
    const search = /** @type {{ label: string }} */ (hintAt(hints, frame, centres.search));
    for (const c of search.label) EventUtils.synthesizeKey(c);
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === frame,
      "focus is in the menu",
    );
    Assert.ok(
      await SpecialPowers.spawn(frame, [], () => content.document.activeElement?.id === "search"),
      "on its field",
    );
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
  });
});

add_task(async function the_reply_carries_no_text() {
  await withFramedPage(async (_browser, frame) => {
    const actor = /** @type {CanonicalBrowsingContext} */ (frame).currentWindowGlobal?.getActor(
      "VimmaFrameHints",
    );
    // A value in the menu's field, as a vault search would have.
    await SpecialPowers.spawn(frame, [], () => {
      /** @type {HTMLInputElement} */ (content.document.getElementById("search")).value =
        "secret-search-term";
    });
    const raw = await actor?.sendQuery("VimmaFrameHints:Collect", { gen: 7 });
    // The real child's reply passes the parent's check whole: a refusal would read as no target.
    const reply = parseFrameHintsReply(raw);
    Assert.ok(reply, "the child's reply passes parseFrameHintsReply");
    Assert.equal(reply?.targets.length, MENU_TARGETS.length, "with a target for each");
    Assert.deepEqual(Object.keys(/** @type {object} */ (raw)).sort(), ["ms", "targets"]);
    const sent = JSON.stringify(raw);
    for (const text of [
      "user@example.com",
      "other@example.com",
      "Open the vault",
      "#vault",
      "Search the vault",
      "Pick a login",
      "secret-search-term",
    ]) {
      Assert.ok(!sent.includes(text), `the reply holds no "${text}"`);
    }
    for (const t of /** @type {{ targets: object[] }} */ (raw).targets) {
      Assert.deepEqual(Object.keys(t).sort(), ["id", "kind", "rect"], "a target is id, rect, kind");
    }
    // A press of a stale collection does nothing.
    Assert.equal(
      await actor?.sendQuery("VimmaFrameHints:Press", { gen: 6, id: 0 }),
      false,
      "an older collection's press is refused",
    );
  });
});

add_task(async function a_top_level_extension_page_gets_no_labels() {
  await withFramedPage(async (_browser, frame) => {
    const url = /** @type {CanonicalBrowsingContext} */ (frame).currentURI?.spec ?? "";
    await BrowserTestUtils.withNewTab(url, async (tab) => {
      const wg = /** @type {CanonicalBrowsingContext} */ (tab.browsingContext).currentWindowGlobal;
      const raw = await wg
        ?.getActor("VimmaFrameHints")
        .sendQuery("VimmaFrameHints:Collect", { gen: 1 });
      Assert.strictEqual(raw, null, "the actor answers nothing in a top-level extension page");
      const targets = await VimmaActors.collectHints(tab, "hint.follow");
      Assert.equal(targets.length, 0, "and f collects nothing there");
    });
  });
});

add_task(async function other_hint_actions_label_nothing_in_the_frame() {
  await withFramedPage(async (browser, frame) => {
    // gF, gh, F and the target actions need an address or a text, which never leave the frame.
    for (const action of [
      "hint.follow_new_tab",
      "hint.hover",
      "hint.element",
      "hint.show_target",
      "hint.copy_target",
    ]) {
      const targets = await VimmaActors.collectHints(browser, action);
      Assert.ok(!targets.some((t) => t.bc === frame), `${action} labels nothing in the frame`);
    }
    const hints = await startHints(["g", "h"]);
    Assert.ok(!hints.hints.some((h) => h.target.bc === frame), "gh labels nothing in the frame");
    await endHints();
  });
});

add_task(async function an_agents_collection_holds_nothing_of_the_frame() {
  await withFramedPage(async (browser, frame) => {
    for (const options of [{ agent: true }, { agent: true, elements: true }]) {
      const targets = await VimmaActors.collectHints(browser, "hint.follow", options);
      Assert.ok(
        !targets.some((t) => t.bc === frame),
        `an agent's collection (${JSON.stringify(options)}) holds nothing of the frame`,
      );
    }
  });
});

add_task(async function a_label_into_the_frame_after_esc_is_insert() {
  await withFramedPage(async (browser, frame) => {
    // Esc first holds the tab in normal against the page's own focus (K4); the user's label is
    // their own move into the menu, which ends that hold as their click would.
    EventUtils.synthesizeKey("KEY_Escape");
    await settle(browser);
    const hints = await startHints(["f"]);
    const centres = await centresInFrame(browser, frame, ["search"]);
    const search = /** @type {{ label: string }} */ (hintAt(hints, frame, centres.search));
    for (const c of search.label) EventUtils.synthesizeKey(c);
    await TestUtils.waitForCondition(
      () => Services.focus.focusedContentBrowsingContext === frame,
      "focus is in the menu",
    );
    await waitForMode(browser, "insert");
    await waitForShownMode("insert");
    Assert.ok(VimmaHost.inUse(browser), "the menu is the user's (D13)");
  });
});

// docs/specs/hint-text-filter.md decision 17: with `hint_filter = "text"` the frame's targets get
// numbers, carry no text, so match only the empty filter, and a number presses one.
add_task(async function with_text_filtering_the_frames_targets_get_numbers_and_no_text() {
  VimmaHost.configure({ hintFilter: "text" });
  try {
    await withFramedPage(async (browser, frame, activated) => {
      const hints = await startHints(["f"]);
      const inFrame = hints.hints.filter((h) => h.target.bc === frame);
      Assert.equal(inFrame.length, MENU_TARGETS.length, "a number on each of the menu's targets");
      for (const h of inFrame) {
        Assert.ok(/^[0-9]+$/.test(h.label), `${h.label} is a number`);
        Assert.equal(h.target.text, undefined, "no text of the frame reached the parent");
      }
      const centres = await centresInFrame(browser, frame, ["pick"]);
      const pick = /** @type {{ label: string }} */ (hintAt(hints, frame, centres.pick));
      for (const c of pick.label) EventUtils.synthesizeKey(c);
      Assert.equal(await activated(), "pick", "the number pressed the menu's button");
    });
  } finally {
    VimmaHost.configure({ hintFilter: "label" });
  }
});
