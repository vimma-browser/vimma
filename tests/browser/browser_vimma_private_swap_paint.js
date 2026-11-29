/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/private-swap-macos.md, the mechanism's (Since changed) note on #773. A window
// the macOS swap shows at another size than it was hidden at is shown only once the page in it
// has painted at the new size, or after a short timeout. The page's resize reaches its content
// process after the window's own layout, so a window shown at once drew its page at the old
// size until the content process painted. Headless, so the backend is forced by a test hook,
// and the test slows the page's paint after a resize to tell the two orders apart.

"use strict";

const { NativeSwap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/native-swap.mjs",
);
const { PrivateSwap } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/private-swap.mjs",
);
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PLAIN = ROOT + "file_vimma_plain.html";
/** The normal window's frame before any switch, and the private window's smaller one. */
const FRAME = { x: 40, y: 60, width: 900, height: 700 };
const SMALL = { x: 120, y: 100, width: 700, height: 560 };
/** How long the page takes to paint after its resize: far more than a swap takes without it. */
const SLOW_PAINT_MS = 300;
/** How long the parent stays busy right after a page woke late (pagesWakeAfterARefresh). */
const WAKE_BUSY_MS = 100;

/** @param {() => unknown} cond @param {string} msg */
function until(cond, msg) {
  return TestUtils.waitForCondition(cond, msg, 25, 400);
}

function privateWindows() {
  return [...Services.wm.getEnumerator("navigator:browser")].filter(
    (w) => !w.closed && PrivateBrowsingUtils.isWindowPrivate(w),
  );
}

/** ctrl+b, then shift+p, in `win`. @param {Window} win */
function togglePrivate(win) {
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey("P", { shiftKey: true }, win);
}

/** @param {Window} win */
const frameOf = (win) => ({
  x: win.screenX,
  y: win.screenY,
  width: win.outerWidth,
  height: win.outerHeight,
});

/** @param {BrowserWindow} win */
const hidden = (win) => NativeSwap._windowForTests(win).hidden;

/** Two turns of the event loop: past the swap's frame check, a turn after its show. */
async function settled() {
  for (let i = 0; i < 2; i++) {
    await new Promise((r) => Services.tm.dispatchToMainThread(() => r(undefined)));
  }
}

/** @param {Window} win @param {{ x: number, y: number, width: number, height: number }} f */
async function place(win, f) {
  win.moveTo(f.x, f.y);
  win.resizeTo(f.width, f.height);
  await until(
    () => JSON.stringify(frameOf(win)) === JSON.stringify(f),
    `the window is at ${JSON.stringify(f)}`,
  );
}

/** When each window was shown, by the clock content uses too. */
/** @type {Map<Window, number>} */
const shownAt = new Map();
/**
 * Each visibility write. Ordered out, a window on macOS is fully occluded, so its browsing
 * context goes inactive (AppWindow::OcclusionStateChanged) and its pages stop painting; headless
 * has no occlusion, so each hidden window is deactivated here as macOS does. Only the swap's
 * forceAppWindowActive then lets its pages paint before it is shown.
 * @type {{ win: BrowserWindow, visible: boolean }[]}
 */
const log = [];
log.push = function (/** @type {{ win: BrowserWindow, visible: boolean }} */ e) {
  if (e.visible) shownAt.set(e.win, Date.now());
  else e.win.browsingContext.isActive = false;
  return Array.prototype.push.call(this, e);
};

const startFrame = frameOf(window);
const FRAME_ATTRS = ["screenX", "screenY", "width", "height"];
const startAttrs = FRAME_ATTRS.map((a) => document.documentElement.getAttribute(a));

async function teardown() {
  NativeSwap._resetForTests({ force: true, log: [] });
  for (const w of privateWindows()) await BrowserTestUtils.closeWindow(w);
  NativeSwap._resetForTests();
  window.browsingContext.isActive = true;
  await SimpleTest.promiseFocus(window);
}

registerCleanupFunction(async () => {
  await teardown();
  await place(window, startFrame);
  FRAME_ATTRS.forEach((a, i) => {
    const v = startAttrs[i];
    if (v === null) document.documentElement.removeAttribute(a);
    else document.documentElement.setAttribute(a, v);
  });
});

/**
 * From the next resize on, `browser`'s page paints only `ms` later, and records when it first
 * painted at a new size, as `data-painted` on its root.
 * @param {MozBrowser} browser
 * @param {number} [ms]
 */
function slowNextPaint(browser, ms = SLOW_PAINT_MS) {
  return SpecialPowers.spawn(browser, [ms], (ms) => {
    const root = content.document.documentElement;
    const width = content.innerWidth;
    delete root.dataset.painted;
    content.addEventListener(
      "resize",
      () => {
        // The resize event runs in the refresh tick before its paint: the paint waits for it.
        const t = Date.now();
        while (Date.now() - t < ms);
      },
      { once: true },
    );
    content.addEventListener("MozAfterPaint", function onPaint() {
      if (content.innerWidth === width) return;
      root.dataset.painted = String(Date.now());
      content.removeEventListener("MozAfterPaint", onPaint);
    });
  });
}

/** When `browser`'s page first painted at its new size. @param {MozBrowser} browser */
function paintedAt(browser) {
  return SpecialPowers.spawn(browser, [], async () => {
    const root = content.document.documentElement;
    await ContentTaskUtils.waitForCondition(() => root.dataset.painted, "painted", 25, 400);
    return Number(root.dataset.painted);
  });
}

/**
 * The normal window with `PLAIN` selected, in the private workspace, hidden at FRAME while the
 * private window shows at SMALL; a swap waits at most `paintTimeout` ms for a page to paint.
 */
async function enterThenShrink(paintTimeout = 30_000) {
  NativeSwap._resetForTests({ force: true, log, paintTimeout });
  await place(window, FRAME);
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PLAIN);
  await SimpleTest.promiseFocus(window);
  const opened = BrowserTestUtils.waitForNewWindow();
  togglePrivate(window);
  const priv = await opened;
  await until(() => hidden(window) && !hidden(priv), "private is shown in the normal place");
  await settled();
  await place(priv, SMALL);
  return { tab, priv };
}

add_task(async function setup() {
  // MozAfterPaint reaches the page's own listeners, where the test times the page's paints.
  await SpecialPowers.pushPrefEnv({ set: [["dom.send_after_paint_to_content", true]] });
});

add_task(async function a_window_shown_at_a_new_size_waits_for_its_page_to_paint_there() {
  const { tab, priv } = await enterThenShrink();
  try {
    await slowNextPaint(tab.linkedBrowser);
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    togglePrivate(priv);
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    Assert.deepEqual(frameOf(window), SMALL, "the normal window is at the private window's frame");
    const painted = await paintedAt(tab.linkedBrowser);
    const shown = shownAt.get(window) ?? 0;
    Assert.greaterOrEqual(
      shown,
      painted,
      `the normal window is shown after its page painted at its new size (shown ${
        shown - painted
      } ms after it)`,
    );
  } finally {
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

/**
 * Makes `win`'s pages wake one refresh after the window does, the next time it is made active.
 * Made active, a window updates its document's visibility in a runnable of its own
 * (nsDocShell::ActivenessMaybeChanged, Document::PostVisibilityUpdateEvent), and its pages
 * become active only in that event (Tabbrowser's on_visibilitychange); a refresh of the window
 * can run first, as on the macOS runner (#1625, #1626). This makes that order certain. Every
 * visibilitychange until then waits too: the window's document gets more than one.
 * @param {BrowserWindow} win
 * @returns {() => void} puts Tabbrowser's own handler back, if no visibilitychange did
 */
function pagesWakeAfterARefresh(win) {
  // Tabbrowser's handleEvent calls `this["on_" + type]`: an own property shadows its method.
  const g = /** @type {{ on_visibilitychange?: (e: Event) => void }} */ (
    /** @type {unknown} */ (win.gBrowser)
  );
  const wake = /** @type {(e: Event) => void} */ (g.on_visibilitychange);
  let waiting = false;
  g.on_visibilitychange = (/** @type {Event} */ e) => {
    if (waiting) return;
    waiting = true;
    win.requestAnimationFrame(() =>
      Services.tm.dispatchToMainThread(() => {
        delete g.on_visibilitychange;
        wake.call(g, e);
        // Busy a while, as a loaded runner is: the woken page paints meanwhile, before this
        // window's next refresh could send it a size.
        const t = Date.now();
        while (Date.now() - t < WAKE_BUSY_MS);
      }),
    );
  };
  return () => {
    delete g.on_visibilitychange;
  };
}

add_task(async function a_window_whose_page_wakes_late_waits_for_its_paint_at_the_new_size() {
  // An inactive page gets no new size (Document::UpdateEffectsOnBrowsingContext skips an
  // inactive top), so a refresh of the window before its page woke sent none, and the page's
  // first paint once awake is still at the old size.
  const { tab, priv } = await enterThenShrink();
  let restore = () => {};
  try {
    await slowNextPaint(tab.linkedBrowser);
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    restore = pagesWakeAfterARefresh(window);
    togglePrivate(priv);
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    const painted = await paintedAt(tab.linkedBrowser);
    const shown = shownAt.get(window) ?? 0;
    Assert.greaterOrEqual(
      shown,
      painted,
      `shown after its page painted at its new size (shown ${shown - painted} ms after it)`,
    );
  } finally {
    restore();
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

/**
 * Keeps the parent busy for `WAKE_BUSY_MS` as the swap asks the window's pages whether they
 * painted, as a loaded runner can be: before the question goes out (`first`), or after it
 * (`then`). Either way the page's process meanwhile handles what the parent sent before that
 * busy spell, and paints.
 * @param {"first" | "then"} when
 * @returns {() => void} puts VimmaActors' own method back, if no swap asked
 */
function busyWhileAsking(when) {
  const { VimmaActors } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
  );
  const actors = /** @type {{ painted: (browser: MozBrowser) => Promise<void> }} */ (VimmaActors);
  const own = actors.painted;
  const busy = () => {
    const t = Date.now();
    while (Date.now() - t < WAKE_BUSY_MS);
  };
  actors.painted = (browser) => {
    actors.painted = own;
    if (when === "first") busy();
    const answer = own.call(VimmaActors, browser);
    if (when === "then") busy();
    return answer;
  };
  return () => {
    actors.painted = own;
  };
}

add_task(async function a_page_that_painted_while_the_parent_was_busy_does_not_hold_the_swap() {
  // Asked after the window's refresh that sent the size, as before #1680, the page painted at
  // its new size while the parent was busy, before it read the question, and then made no
  // other paint: it waited for one until a timeout ended the wait. Asked now, it answers once
  // its paint at the new size is on screen.
  const { tab, priv } = await enterThenShrink();
  let restore = () => {};
  try {
    await slowNextPaint(tab.linkedBrowser, 0);
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    restore = busyWhileAsking("first");
    togglePrivate(priv);
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    const painted = await paintedAt(tab.linkedBrowser);
    const shown = shownAt.get(window) ?? 0;
    Assert.greaterOrEqual(
      shown,
      painted,
      `shown after its page painted at its new size (shown ${shown - painted} ms after it)`,
    );
    // The swap's own timeout outside this test: a wait this long would have ended there.
    Assert.less(shown - painted, 300, "shown without waiting for a paint that does not come");
  } finally {
    restore();
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

add_task(async function a_paint_at_the_old_size_after_the_question_does_not_end_the_wait() {
  // The page reads the question before it has its new size and keeps painting at its old size
  // while the parent is busy, before the parent's refresh sends the size: none of those paints
  // answers the question.
  const { tab, priv } = await enterThenShrink();
  let restore = () => {};
  try {
    await slowNextPaint(tab.linkedBrowser);
    await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const root = content.document.documentElement;
      let n = 0;
      const step = () => {
        if (root.dataset.painted) return;
        root.style.outline = `${1 + (n++ % 2)}px solid`;
        content.requestAnimationFrame(step);
      };
      content.requestAnimationFrame(step);
    });
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    restore = busyWhileAsking("then");
    togglePrivate(priv);
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    const painted = await paintedAt(tab.linkedBrowser);
    const shown = shownAt.get(window) ?? 0;
    Assert.greaterOrEqual(
      shown,
      painted,
      `shown after its page painted at its new size (shown ${shown - painted} ms after it)`,
    );
  } finally {
    restore();
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

add_task(async function a_page_that_does_not_paint_does_not_hold_the_swap() {
  // The page's process is busy for 3 s, so its actor cannot answer at all: the swap shows the
  // window anyway once its own timeout (100 ms here) has passed.
  const { tab, priv } = await enterThenShrink(100);
  /** @type {Promise<unknown> | null} */
  let busy = null;
  try {
    await SimpleTest.promiseFocus(priv);
    busy = SpecialPowers.spawn(tab.linkedBrowser, [], () => {
      const t = Date.now();
      while (Date.now() - t < 3000);
    });
    shownAt.clear();
    const toggled = Date.now();
    togglePrivate(priv);
    Assert.ok(hidden(window), "the normal window waits for its page first");
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    const after = (shownAt.get(window) ?? Infinity) - toggled;
    Assert.less(after, 1000, `shown after the timeout, while the page is still busy (${after} ms)`);
  } finally {
    await busy;
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

add_task(async function a_second_switch_during_the_wait_waits_for_the_same_paint() {
  // Going back twice in a row: the second switch finds the window already resized, and still
  // shows it only once its page has painted there.
  const { tab, priv } = await enterThenShrink();
  try {
    await slowNextPaint(tab.linkedBrowser);
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    togglePrivate(priv);
    togglePrivate(priv);
    Assert.ok(hidden(window), "still hidden while its page paints");
    await until(() => hidden(priv) && !hidden(window), "back to the normal window");
    await settled();
    const painted = await paintedAt(tab.linkedBrowser);
    const shown = shownAt.get(window) ?? 0;
    Assert.greaterOrEqual(shown, painted, `shown after its page painted (${shown - painted} ms)`);
  } finally {
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

add_task(async function a_window_shown_at_its_own_size_does_not_wait() {
  // Same size: the page needs no new paint, and the swap stays synchronous.
  NativeSwap._resetForTests({ force: true, log, paintTimeout: 30_000 });
  await place(window, FRAME);
  await SimpleTest.promiseFocus(window);
  const opened = BrowserTestUtils.waitForNewWindow();
  togglePrivate(window);
  const priv = await opened;
  try {
    await until(() => hidden(window) && !hidden(priv), "private is shown in the normal place");
    await SimpleTest.promiseFocus(priv);
    togglePrivate(priv);
    Assert.ok(hidden(priv) && !hidden(window), "back to the normal window at once");
  } finally {
    await teardown();
  }
});

add_task(async function a_switch_begun_during_the_wait_leaves_the_window_hidden_and_inactive() {
  // Going back starts waiting for the normal window's slow page; going to private again before
  // it has painted drops that swap. The normal window stays hidden, and nothing keeps it active.
  const { tab, priv } = await enterThenShrink();
  try {
    await slowNextPaint(tab.linkedBrowser);
    shownAt.clear();
    await SimpleTest.promiseFocus(priv);
    togglePrivate(priv);
    Assert.ok(hidden(window), "the normal window is still hidden while its page paints");
    Assert.ok(
      window.browsingContext.forceAppWindowActive,
      "and kept active meanwhile, so that its page can paint",
    );
    PrivateSwap.enter(window, priv, false);
    await paintedAt(tab.linkedBrowser);
    await until(() => !window.browsingContext.forceAppWindowActive, "the normal window let go");
    Assert.ok(hidden(window) && !hidden(priv), "the private window stays in the normal place");
    Assert.ok(!shownAt.has(window), "the normal window was never shown");
  } finally {
    BrowserTestUtils.removeTab(tab);
    await teardown();
  }
});

add_task(async function a_page_whose_window_goes_away_during_the_wait_answers_at_once() {
  // A same-origin frame, in the page's process, loses its docshell in the refresh after its
  // "Vimma:Painted" came: its window has none when the wait next checks for a paint (#1521).
  // The wait ends there with an answer, not by its 1 s timer, and logs no error.
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PLAIN);
  try {
    const result = await SpecialPowers.spawn(tab.linkedBrowser, [PLAIN], async (url) => {
      const doc = content.document;
      const frame = doc.createElement("iframe");
      const loaded = new Promise((r) => frame.addEventListener("load", r, { once: true }));
      // In view: the frame callbacks of a frame out of view run only about once a second.
      frame.style = "position: fixed; top: 0; left: 0; width: 200px; height: 200px";
      frame.src = url;
      doc.body.append(frame);
      await loaded;
      const win = /** @type {Window} */ (frame.contentWindow);
      // Painted and settled, so that no paint of the load ends the wait before its check.
      for (let i = 0; i < 3; i++) await new Promise((r) => win.requestAnimationFrame(r));
      await ContentTaskUtils.waitForCondition(
        () => !content.windowUtils.isMozAfterPaintPending,
        "the page's paints are on screen",
      );
      const actor = /** @type {VimmaChildActor} */ (
        /** @type {WindowGlobalChild} */ (win.windowGlobalChild).getActor("Vimma")
      );
      /** @type {string[]} */
      const errors = [];
      const listener = {
        /** @param {nsIConsoleMessage} m */
        observe(m) {
          if (/lastTransactionId|isMozAfterPaintPending|VimmaChild/.test(m.message)) {
            errors.push(m.message);
          }
        },
      };
      Services.console.registerListener(listener);
      try {
        const asked = Date.now();
        const answer = actor.receiveMessage(
          /** @type {VimmaChildMessage} */ ({ name: "Vimma:Painted", data: undefined }),
        );
        // Registered after the actor's own frame callback, so it runs right after it in the same
        // refresh, before the check that callback queues. Removing the frame destroys its
        // docshell only later (nsFrameLoader::StartDestroy), so the test destroys it here, as a
        // closing tab's does when its teardown comes between the callback and the check.
        const shell = /** @type {nsIDocShell} */ (win.docShell);
        win.requestAnimationFrame(() => {
          shell.QueryInterface(Ci.nsIBaseWindow).destroy();
          frame.remove();
        });
        await answer;
        const after = Date.now() - asked;
        // Errors from that check reach the console listener a turn later.
        await new Promise((r) => content.setTimeout(r, 200));
        return { after, errors };
      } finally {
        Services.console.unregisterListener(listener);
      }
    });
    Assert.deepEqual(result.errors, [], "no error from the wait");
    Assert.less(result.after, 500, `answered without its timer (${result.after} ms)`);
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
});
