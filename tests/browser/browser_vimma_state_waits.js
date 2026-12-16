/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The control socket's `state.grep`, `state.urlbar` and `state.pdf` (docs/specs/m0-control-
// protocol-and-vimma-ctl.md, "state"; #1006): whether live grep (its search, preview and jump),
// the address bar's suggestion list and the PDF viewer have drawn all they will for what was
// typed, so the e2e scenarios wait for that rather than for a time. One flag each, read from
// what the window draws, and null in a private window (security.md S9).

"use strict";

/* global focusContent, waitUntil -- from head.js */

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { UrlbarTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/UrlbarTestUtils.sys.mjs",
);
const { ProvidersManager } = ChromeUtils.importESModule(
  "moz-src:///browser/components/urlbar/UrlbarProvidersManager.sys.mjs",
);
const { SetupHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/setup/SetupHost.sys.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { PdfOps } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/pdf-ops.mjs");
const { PDF_OUTLINE_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/outline-ops.mjs",
);

const DIR = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
const PAGE = `https://example.com${DIR}file_vimma_grep.html`;
const PDF = `https://example.com${DIR}file_vimma_outline.pdf`;

/** The focused window's state, checked against the protocol as the server sends it. */
function state() {
  const result = VimmaControl._commands.state();
  const v = validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "state" },
  );
  Assert.ok(v.valid, `the state follows the protocol: ${v.errors.join("; ")}`);
  return result;
}

/** @param {string} text @param {Window} [win] */
function type(text, win = window) {
  for (const ch of text) EventUtils.synthesizeKey(ch, {}, win);
}

/** Live grep's dialog (ui/grep.mts), once a window has made it. @param {Window} [win] */
const grepDialog = (win = window) =>
  /** @type {HTMLDialogElement | null} */ (win.document.getElementById("vimma-grep"));

/**
 * ctrl+b f g from the selected page of `win`; waits for the dialog.
 * @param {BrowserWindow} [win]
 */
async function openGrep(win = window) {
  const browser = win.gBrowser.selectedBrowser;
  await waitUntil(() => !browser.webProgress?.isLoadingDocument, "the page has loaded");
  if (win === window) await focusContent(browser);
  else await SimpleTest.promiseFocus(browser);
  EventUtils.synthesizeKey("b", { ctrlKey: true }, win);
  EventUtils.synthesizeKey("f", {}, win);
  EventUtils.synthesizeKey("g", {}, win);
  await waitUntil(() => !!grepDialog(win)?.open, "ctrl+b f g opens live grep");
}

/** @param {Record<string, string>} params */
async function openFixture(params) {
  const url = `${PAGE}?${new URLSearchParams(params)}`;
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await waitUntil(() => tab.linkedBrowser.contentTitle === params.title, "titled");
  return tab;
}

add_task(async function test_state_reports_live_grep_as_drawn() {
  const tabs = [
    await openFixture({ title: "one", t: "credit one|nothing here|credit again" }),
    await openFixture({ title: "two", t: "credit two" }),
  ];
  Assert.strictEqual(state().grep, null, "closed: null");

  await openGrep();
  Assert.deepEqual(state().grep, { busy: false }, "open with nothing typed: nothing to come");

  type("credit");
  // Read at once: each key reaches the picker as it is typed, and the search waits a debounce.
  Assert.deepEqual(state().grep, { busy: true }, "typed: the search is still to come");
  await waitUntil(() => state().grep?.busy === false, "the search and the preview are drawn");
  const dialog = /** @type {Element} */ (grepDialog());
  Assert.equal(dialog.querySelectorAll("[role=option]").length, 3, "every match is listed");
  Assert.ok(!dialog.hasAttribute("busy"), "the list no longer says it is searching");
  Assert.ok(
    dialog.querySelector(".vimma-grep-preview-match"),
    "the selected result's preview is drawn, its line marked",
  );

  // Another result selected: its preview is still to come until it is drawn.
  EventUtils.synthesizeKey("KEY_ArrowUp");
  Assert.deepEqual(state().grep, { busy: true }, "another result: its preview is to come");
  await waitUntil(() => state().grep?.busy === false, "its preview is drawn");
  Assert.ok(dialog.querySelector(".vimma-grep-preview-match"), "its line is marked");

  // The first Esc may leave the query's insert for the picker's normal keys; the next closes.
  for (let i = 0; i < 3 && grepDialog()?.open; i++) {
    EventUtils.synthesizeKey("KEY_Escape");
  }
  await waitUntil(() => !grepDialog()?.open, "Esc closes it");
  Assert.strictEqual(state().grep, null, "closed again: null");

  // A private window's search is part of its browsing: the socket never hears of it.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const loaded = BrowserTestUtils.browserLoaded(priv.gBrowser.selectedBrowser);
  BrowserTestUtils.startLoadingURIString(
    priv.gBrowser.selectedBrowser,
    `${PAGE}?${new URLSearchParams({ title: "private", t: "credit private" })}`,
  );
  await loaded;
  await openGrep(priv);
  type("credit", priv);
  const hidden = state();
  Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
  Assert.strictEqual(hidden.grep, null, "a private window's grep stays out of state");
  EventUtils.synthesizeKey("KEY_Escape", {}, priv);
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  for (const tab of tabs) BrowserTestUtils.removeTab(tab);
});

add_task(async function test_state_reports_the_suggestion_list_as_drawn() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.urlbar.suggest.searches", false],
      ["browser.urlbar.suggest.history", false],
      ["browser.urlbar.suggest.bookmark", false],
      ["browser.urlbar.suggest.openpage", false],
      ["browser.urlbar.suggest.topsites", false],
    ],
  });
  Assert.strictEqual(state().urlbar, null, "the list closed: null");

  const bar = gURLBar;
  bar.focus();
  bar.select();
  type("about:blank");
  await waitUntil(() => state().urlbar?.settled === true, "the list draws the typed address");
  Assert.ok(bar.view.isOpen, "the list is open");
  const row = bar.view.panel.querySelector(".urlbarView-row[selected] .urlbarView-title");
  Assert.equal(row?.textContent, "about:blank", "its selected row is the address typed in full");

  // One more key: the rows on screen are the previous text's until its results are drawn.
  EventUtils.synthesizeKey("KEY_Backspace");
  Assert.deepEqual(state().urlbar, { settled: false }, "edited: its results are still to come");
  await waitUntil(() => state().urlbar?.settled === true, "drawn again");
  Assert.equal(
    bar.view.panel.querySelector(".urlbarView-row[selected] .urlbarView-title")?.textContent,
    "about:blan",
    "for the edited text",
  );

  bar.view.close();
  Assert.strictEqual(state().urlbar, null, "closed again: null");
  bar.handleRevert();
  gBrowser.selectedBrowser.focus();

  // What a private window's address bar suggests is part of its browsing: withheld.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SimpleTest.promiseFocus(priv);
  priv.gURLBar.focus();
  type("about:blank", priv);
  await waitUntil(() => priv.gURLBar.view.isOpen, "its list opens");
  const hidden = state();
  Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
  Assert.strictEqual(hidden.urlbar, null, "a private window's suggestions stay out of state");
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  await SpecialPowers.popPrefEnv();
});

// A query that has drawn its first results but not finished is not settled, also when the
// watcher starts listening in the middle of it: a window whose address bar took focus before
// Vimma's window init hears no focus before the first `state` read.
add_task(async function test_a_query_under_way_is_not_settled_even_heard_late() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.urlbar.suggest.searches", false],
      ["browser.urlbar.suggest.history", false],
      ["browser.urlbar.suggest.bookmark", false],
      ["browser.urlbar.suggest.openpage", false],
      ["browser.urlbar.suggest.topsites", false],
    ],
  });
  // A provider that holds every query open until released, after the heuristic row is drawn.
  const held = Promise.withResolvers();
  const provider = new UrlbarTestUtils.TestProvider({ delayResultsPromise: held.promise });
  const manager = ProvidersManager.getInstanceForSap("urlbar");
  manager.registerProvider(provider);

  const bar = gURLBar;
  bar.focus();
  bar.select();
  type("about:blank");
  await waitUntil(
    () => bar.view.isOpen && bar.view.queryContext?.searchString === "about:blank",
    "the heuristic row of the full address is drawn",
  );
  Assert.deepEqual(state().urlbar, { settled: false }, "heard from the start: still under way");

  // Listening only from now on, as on a window that heard no focus.
  // Not null: the state above read the list from it.
  const queries = /** @type {NonNullable<HostState["urlbarQueries"]>} */ (
    /** @type {HostState} */ (VimmaHost._state(window)).urlbarQueries
  );
  queries.destroy();
  Assert.deepEqual(state().urlbar, { settled: false }, "heard late: still under way");
  await TestUtils.waitForTick();
  Assert.deepEqual(state().urlbar, { settled: false }, "and still after a tick");

  held.resolve(undefined);
  await waitUntil(() => state().urlbar?.settled === true, "settled once the query has finished");

  manager.unregisterProvider(provider);
  bar.view.close();
  bar.handleRevert();
  gBrowser.selectedBrowser.focus();
  await SpecialPowers.popPrefEnv();
});

/**
 * Holds live grep's jumps until released: Enter's reply from the frame waits for `release`,
 * which can also stand in for a frame that has gone (null).
 * @param {BrowserWindow} [win]
 */
function holdJumps(win = window) {
  const session = /** @type {HostState} */ (VimmaHost._state(win)).grep;
  const ask = session.ask;
  /** @type {((reply?: unknown) => void)[]} */
  const waiting = [];
  session.ask = (
    /** @type {Parameters<GrepSession["ask"]>[0]} */ bc,
    /** @type {Parameters<GrepSession["ask"]>[1]} */ data,
    /** @type {string} */ name,
  ) =>
    name === "Vimma:GrepJump"
      ? new Promise((resolve) => waiting.push(resolve)).then((/** @type {unknown} */ reply) =>
          reply === undefined ? ask.call(session, bc, data, name) : reply,
        )
      : ask.call(session, bc, data, name);
  return {
    held: () => waiting.length,
    /** @param {unknown} [reply]  undefined: the frame's own reply */
    release: (reply) => waiting.splice(0).forEach((resolve) => resolve(reply)),
    restore: () => {
      session.ask = ask;
    },
  };
}

/** @param {BrowserWindow} [win] */
async function grepCredit(win = window) {
  await openGrep(win);
  type("credit", win);
  if (win === window) await waitUntil(() => state().grep?.busy === false, "the results are drawn");
  else await waitUntil(() => !grepDialog(win)?.hasAttribute("busy"), "the results are drawn");
}

// Enter on a result closes the picker and jumps: the tab is selected, then its frame selects
// and scrolls to the match. The jump is still to come until the frame has answered, whatever
// it answers; a read right after Enter already sees it under way.
add_task(async function test_state_reports_a_grep_jump_until_it_has_drawn() {
  const tabs = [
    await openFixture({ title: "one", t: "credit one|nothing here|credit again", pad: "60" }),
    await openFixture({ title: "two", t: "nothing here" }),
  ];
  const jumps = holdJumps();
  try {
    await grepCredit();
    EventUtils.synthesizeKey("KEY_Enter");
    Assert.ok(!grepDialog()?.open, "Enter closes the picker");
    Assert.deepEqual(state().grep, { busy: true }, "read at once: the jump is under way");
    await waitUntil(() => jumps.held() === 1, "the jump asks the frame");
    Assert.equal(gBrowser.selectedTab, tabs[0], "the match's tab is selected");
    Assert.deepEqual(state().grep, { busy: true }, "the frame has not answered yet");
    jumps.release();
    await waitUntil(() => state().grep === null, "the jump has drawn");
    const drawn = await SpecialPowers.spawn(tabs[0].linkedBrowser, [], () => {
      const sel = content.getSelection();
      const rect = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
      return {
        text: sel?.toString(),
        inView: !!rect && rect.top >= 0 && rect.bottom <= content.innerHeight,
      };
    });
    Assert.deepEqual(drawn, { text: "credit", inView: true }, "the match is selected, in view");

    // A frame that has gone answers nothing: the jump has nothing more to draw either.
    await grepCredit();
    EventUtils.synthesizeKey("KEY_Enter");
    Assert.deepEqual(state().grep, { busy: true }, "the next jump is under way");
    await waitUntil(() => jumps.held() === 1, "it asks the frame");
    jumps.release(null);
    await waitUntil(() => state().grep === null, "a jump that failed is not under way");
  } finally {
    jumps.restore();
  }

  // A private window's jumps are its browsing: the socket never hears of them.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const loaded = BrowserTestUtils.browserLoaded(priv.gBrowser.selectedBrowser);
  BrowserTestUtils.startLoadingURIString(
    priv.gBrowser.selectedBrowser,
    `${PAGE}?${new URLSearchParams({ title: "private", t: "credit private" })}`,
  );
  await loaded;
  const privJumps = holdJumps(priv);
  try {
    await grepCredit(priv);
    EventUtils.synthesizeKey("KEY_Enter", {}, priv);
    await waitUntil(() => privJumps.held() === 1, "the private window's jump asks its frame");
    const hidden = state();
    Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
    Assert.strictEqual(hidden.grep, null, "a private window's jump stays out of state");
    privJumps.release();
  } finally {
    privJumps.restore();
  }
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  for (const tab of tabs) BrowserTestUtils.removeTab(tab);
});

/**
 * The pages pdf.js shows in its view, and whether each has finished drawing, from the
 * viewer's own DOM.
 * @param {XULBrowserElement} browser
 */
function pagesInView(browser) {
  return SpecialPowers.spawn(browser, [], () => {
    const view = content.document.getElementById("viewerContainer")?.getBoundingClientRect();
    if (!view) return [];
    return [...content.document.querySelectorAll("#viewer .page")]
      .filter((div) => {
        const r = div.getBoundingClientRect();
        return r.bottom > view.top && r.top < view.bottom && r.right > view.left;
      })
      .map((div) => ({
        page: Number(div.getAttribute("data-page-number")),
        drawn: div.hasAttribute("data-loaded") && !div.classList.contains("loadingIcon"),
      }));
  });
}

// `state.pdf` says whether the selected tab's PDF viewer has drawn every page in view as the tab
// shows it now: not after an operation Vimma sent it until the viewer has reported since, nor
// after the tab was resized until a report at its new size.
add_task(async function test_state_reports_the_pdf_viewer_as_drawn() {
  // The outline beside the document would resize it at a time of its own.
  await SpecialPowers.pushPrefEnv({ set: [[PDF_OUTLINE_PREF, true]] });
  Assert.strictEqual(state().pdf, null, "a web page: null");
  const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
  gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  // The <browser> element, whose own width the test narrows (a XUL element: it has a style).
  const box = /** @type {ElementCSSInlineStyle} */ (/** @type {unknown} */ (browser));
  try {
    BrowserTestUtils.startLoadingURIString(browser, PDF);
    await waitUntil(() => state().pdf?.drawn === true, "the first page is drawn");
    for (const page of await pagesInView(browser)) {
      Assert.ok(page.drawn, `page ${page.page}, in view, has finished drawing`);
    }

    // An operation: the view is not drawn for it until the viewer has reported since.
    Assert.ok(PdfOps.run(browser, "last", 0), "G goes to the last page");
    Assert.deepEqual(state().pdf, { drawn: false }, "read at once: the last page is to come");
    await waitUntil(() => state().pdf?.drawn === true, "the last page is drawn");
    const last = await pagesInView(browser);
    Assert.ok(
      last.some((p) => p.page === 6),
      "the last page is in view",
    );
    Assert.ok(
      last.every((p) => p.drawn),
      "every page in view has finished drawing",
    );

    // The tab narrows (as when the outline opens beside it): the viewer draws again at the new
    // width, and a report from before says nothing of that.
    box.style.maxWidth = "520px";
    Assert.deepEqual(state().pdf, { drawn: false }, "resized: the new width is to come");
    await waitUntil(() => state().pdf?.drawn === true, "drawn at the new width");
    Assert.ok(
      (await pagesInView(browser)).every((p) => p.drawn),
      "every page in view has finished drawing at the new width",
    );
    box.style.maxWidth = "";
    Assert.deepEqual(state().pdf, { drawn: false }, "wide again: to come again");
    await waitUntil(() => state().pdf?.drawn === true, "drawn at the full width");

    BrowserTestUtils.startLoadingURIString(browser, "https://example.com/");
    await BrowserTestUtils.browserLoaded(browser);
    Assert.strictEqual(state().pdf, null, "a web page again: null");
  } finally {
    box.style.maxWidth = "";
    BrowserTestUtils.removeTab(tab);
  }

  // A private window's documents are its browsing: the socket never hears of them.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const privBrowser = priv.gBrowser.selectedBrowser;
  BrowserTestUtils.startLoadingURIString(privBrowser, PDF);
  await waitUntil(() => !!PdfOps.state(privBrowser)?.drawn, "the private window's PDF is drawn");
  const hidden = state();
  Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
  Assert.strictEqual(hidden.pdf, null, "a private window's PDF stays out of state");
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  await SpecialPowers.popPrefEnv();
});

// #1298: the setup page's screen as drawn, a fixed word (welcome, a step's id, stop), so an e2e
// scenario waits for the screen it photographs; null on any other page.
add_task(async function test_state_reports_the_setup_screen() {
  // The content blocker step asks AMO for its add-ons: a closed local port answers at once.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.setup.amoApi", "http://127.0.0.1:1/"]] });
  Assert.strictEqual(state().setup, null, "another page: null");
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma-setup");
  try {
    const browser = tab.linkedBrowser;
    const doc = /** @type {Document} */ (browser.contentDocument);
    await waitUntil(() => doc.documentElement.dataset.step === "welcome", "the welcome screen");
    await waitUntil(() => state().setup?.screen === "welcome", "named once painted");
    await focusContent(browser);
    // The content blocker's add-on list, held until the test lets it answer.
    const realCurated = SetupHost.curated;
    /** @type {(v?: unknown) => void} */
    let answer = () => {};
    const held = new Promise((resolve) => (answer = resolve));
    SetupHost.curated = async () => {
      await held;
      return realCurated.call(SetupHost);
    };
    const realStepView = SetupHost.stepView;
    let read = false;
    SetupHost.stepView = async (...args) => {
      const v = await realStepView.apply(SetupHost, args);
      read = true;
      return v;
    };
    registerCleanupFunction(() => {
      SetupHost.curated = realCurated;
      SetupHost.stepView = realStepView;
    });
    EventUtils.synthesizeKey("KEY_Enter", {}, /** @type {Window} */ (doc.defaultView));
    await waitUntil(() => doc.documentElement.dataset.step === "content_blocker", "the step opens");
    await waitUntil(() => read, "its choices are read");
    await TestUtils.waitForTick();
    Assert.equal(state().setup?.screen, "loading", "the add-on list still to come: loading");
    answer();
    SetupHost.curated = realCurated;
    SetupHost.stepView = realStepView;
    // The step's id is set as it opens, its choices once its view has loaded: `loading` until then.
    const seen = new Set();
    // Sampled every 20 ms, not waitUntil's 50: each sample is a chance to see a wrong word.
    await TestUtils.waitForCondition(
      () => {
        const screen = state().setup?.screen;
        if (screen) seen.add(screen);
        if (screen === "content_blocker") {
          Assert.equal(
            doc.documentElement.dataset.viewReady,
            "true",
            "named once its view is drawn",
          );
          Assert.greater(doc.querySelectorAll("#v2-addons li").length, 0, "with its add-on list");
        }
        return screen === "content_blocker";
      },
      "the first step",
      20,
      1000,
    );
    Assert.ok(
      [...seen].every((w) => ["welcome", "loading", "content_blocker"].includes(w)),
      `only these words on the way: ${[...seen].join(", ")}`,
    );
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
  Assert.strictEqual(state().setup, null, "closed: null");

  // A private window's pages stay out of state, the setup page too.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const privBrowser = priv.gBrowser.selectedBrowser;
  BrowserTestUtils.startLoadingURIString(privBrowser, "about:vimma-setup");
  await BrowserTestUtils.browserLoaded(privBrowser, false, "about:vimma-setup");
  await waitUntil(
    () => privBrowser.contentDocument?.documentElement?.dataset.step === "welcome",
    "the private window's setup page draws its welcome screen",
  );
  const hidden = state();
  Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
  Assert.strictEqual(hidden.setup, null, "a private window's setup page stays out of state");
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
  await SpecialPowers.popPrefEnv();
});

// A screen is named only once its paint has reached the screen: an e2e scenario photographs the
// framebuffer as soon as the state names it, and a screen drawn into the DOM but not yet painted
// showed the one before it (the welcome screen under load, in place of the content blocker).
// Checked against the transaction that carries the page's last change, not against any paint
// still to come: the window's other paints (its bars, the tab strip) can still be in flight when
// the page's has reached the screen, as on the macOS runner, whose compositor lags behind.
add_task(async function test_state_names_a_setup_screen_once_painted() {
  // Skipping the essentials marks that chapter in vimma.setup.chapters: popPrefEnv clears it.
  await SpecialPowers.pushPrefEnv({
    set: [["vimma.setup.amoApi", "http://127.0.0.1:1/"]],
    clear: [["vimma.setup.chapters"]],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma-setup");
  /** @type {MutationObserver | undefined} */
  let observer;
  /** @type {((e: Event) => void) | undefined} */
  let painted;
  try {
    const doc = /** @type {Document} */ (tab.linkedBrowser.contentDocument);
    const win = /** @type {Window} */ (doc.defaultView);
    const root = doc.documentElement;
    /** @type {string[]} */
    const early = [];
    // The newest transaction of the page that has reached the screen (MozAfterPaint, fired on
    // the page's chrome event handler, its browser), and the one that carries its last change.
    let composited = 0;
    let carries = 0;
    /** @param {Event} e */
    painted = (e) => {
      const id = /** @type {Event & { transactionId: number }} */ (e).transactionId;
      if (e.isTrusted) composited = Math.max(composited, id);
    };
    tab.linkedBrowser.addEventListener("MozAfterPaint", painted);
    const look = () => {
      // A layout flush first, so that a change still to be painted is known as one: it goes in
      // the next transaction.
      root.getBoundingClientRect();
      const utils = win.windowUtils;
      const screen = state().setup?.screen;
      if (!screen || screen === "loading") {
        carries = Math.max(
          carries,
          utils.lastTransactionId + (utils.isMozAfterPaintPending ? 1 : 0),
        );
        return;
      }
      if (composited < carries) early.push(screen);
    };
    // Each change of the page's screen marks is looked at before the next refresh can paint it.
    observer = new win.MutationObserver(look);
    observer.observe(root, { attributes: true, subtree: true, childList: true });
    await waitUntil(() => state().setup?.screen === "welcome", "the welcome screen");
    await focusContent(tab.linkedBrowser);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
    await waitUntil(() => state().setup?.screen === "content_blocker", "the first step");
    type("sssss", win);
    await waitUntil(() => state().setup?.screen === "stop", "the essentials' stop screen");
    Assert.deepEqual(early, [], "no screen named while its paint was still to reach the screen");
  } finally {
    observer?.disconnect();
    if (painted) tab.linkedBrowser.removeEventListener("MozAfterPaint", painted);
    BrowserTestUtils.removeTab(tab);
    await SpecialPowers.popPrefEnv();
  }
});

// The setup page runs in this process, but as a tab's top browsing context it has a refresh driver
// of its own (nsPresContext::Init shares the parent document's only below the top), ticked by its
// own vsync timer apart from the window's, which is the one that paints it. So a frame of the
// page says nothing about the window's paint: with the window's refresh held, the page's frames
// go on while the screen it drew is still to be painted, and it is not named until it is.
add_task(async function test_a_setup_screen_waits_for_the_window_to_paint_it() {
  await SpecialPowers.pushPrefEnv({
    set: [["vimma.setup.amoApi", "http://127.0.0.1:1/"]],
    clear: [["vimma.setup.chapters"]],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma-setup");
  const utils = window.windowUtils;
  let held = false;
  try {
    const doc = /** @type {Document} */ (tab.linkedBrowser.contentDocument);
    const win = /** @type {Window} */ (doc.defaultView);
    await waitUntil(() => state().setup?.screen === "welcome", "the welcome screen");
    await focusContent(tab.linkedBrowser);
    EventUtils.synthesizeKey("KEY_Enter", {}, win);
    await waitUntil(() => state().setup?.screen === "content_blocker", "the first step");
    // The window's refresh driver stops at one tick under test control; the page's runs on.
    utils.advanceTimeAndRefresh(0);
    held = true;
    type("sssss", win);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) =>
        win.requestAnimationFrame(() => Services.tm.dispatchToMainThread(() => resolve(null))),
      );
    }
    Assert.equal(doc.documentElement.dataset.step, "stop", "the page drew its stop screen");
    Assert.equal(state().setup?.screen, "loading", "not named while the window has not painted it");
    utils.restoreNormalRefresh();
    held = false;
    await waitUntil(() => state().setup?.screen === "stop", "named once the window has painted it");
  } finally {
    if (held) utils.restoreNormalRefresh();
    BrowserTestUtils.removeTab(tab);
    await SpecialPowers.popPrefEnv();
  }
});

// The downloads picker opens only once its rows are read, and draws them as it opens: `mode:
// "help"` is the e2e scenarios' wait for its rows, with `downloads: null` for the `↓` segment
// that opening it clears, drawn at the bar's next frame.
add_task(async function test_the_downloads_picker_opens_with_its_rows() {
  const s = /** @type {HostState} */ (VimmaHost._state(window));
  // A download that failed: `↓ failed` stays until the picker opens, as an end that an earlier
  // test file left in this window does (#1756), so the clearing is always what is checked.
  const list = await Downloads.getList(Downloads.PUBLIC);
  const failed = await Downloads.createDownload({
    source: "http://127.0.0.1:1/report.txt",
    target: PathUtils.join(PathUtils.tempDir, `vimma-state-waits-${Date.now()}.txt`),
  });
  await list.add(failed);
  await failed.start().catch(() => {});
  await waitUntil(() => state().downloads === "failed", "the bar draws `↓ failed`");
  const open = s.downloadRows.open;
  /** @type {PromiseWithResolvers<Awaited<ReturnType<typeof open>>>} */
  const rows = Promise.withResolvers();
  s.downloadRows.open = () => rows.promise;
  try {
    await focusContent(gBrowser.selectedBrowser);
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("d", {});
    await TestUtils.waitForTick();
    Assert.notEqual(state().mode, "help", "its rows not read yet: the picker is not open");
    rows.resolve([
      {
        kind: "download",
        downloadId: "1",
        display: "report.txt",
        state: "done",
        detail: "48 B",
        host: "example.com",
        ended: "12:00",
        workspace: null,
        agent: false,
        section: "recent",
        active: false,
      },
    ]);
    await waitUntil(() => state().mode === "help", "the picker opens");
    const picker = /** @type {Element} */ (document.getElementById("vimma-downloads-picker"));
    Assert.ok(picker.textContent?.includes("report.txt"), "open in help mode: its row is drawn");
    Assert.strictEqual(s.downloads.segment(), null, "opening it cleared the segment's end");
    // `state.downloads` is the segment as drawn, and the bar draws at its next animation frame
    // (statusbar.mts, schedule): its frame was asked for when the end cleared, before this one.
    await new Promise((resolve) => requestAnimationFrame(resolve));
    Assert.strictEqual(state().downloads, null, "no `↓` segment drawn");
  } finally {
    s.downloadRows.open = open;
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => state().mode !== "help", "Esc closes it");
    await list.remove(failed);
    await failed.finalize(true);
  }
});
