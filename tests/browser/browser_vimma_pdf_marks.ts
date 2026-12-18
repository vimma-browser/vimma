/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/pdf-mode.md (delivery PR 5, decisions 9, 11 and 16),
// docs/security/20-pdf-viewer.md section 20 (V3, V7, V11): marks with m and ', and the link keys F and
// c in the PDF viewer. file_vimma_pdf_links.pdf has 4 pages; page 1 has three links:
// https://example.org/vimma-pdf, an explicit destination on page 3, and the named destination
// chapter-two on page 4.

/* global add_setup -- the browser-chrome harness (browser-test.js) */

/* global historyOf, waitForNotice, vimmaStateOf -- from head.js */

"use strict";

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { PdfOps } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/pdf-ops.mjs");

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PDF = ROOT + "file_vimma_outline.pdf";
const LINKS = ROOT + "file_vimma_pdf_links.pdf";
const EXTERNAL = "https://example.org/vimma-pdf";

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    // The outline shown beside a PDF narrows the viewer as it opens (pdf-mode decision 19), and
    // marks are positions: browser_vimma_pdf_outline.ts covers the outline.
    set: [
      ["general.smoothScroll", false],
      ["vimma.ui.pdf_outline.hidden", true],
    ],
  });
});

/**
 * Resolves once every page pdf.js has drawn has its text layer and its annotation layer, which
 * holds its links, as pdfjs/test/head.js waitForPdfJSAnnotationLayer does. pdf.js draws the two
 * layers side by side (PDFPageView's draw), the annotations after a second request to its worker,
 * so on a slow runner the links come well after the text.
 */
function loadPdf(browser: XULBrowserElement, url: string) {
  const drawn = (name: string) =>
    BrowserTestUtils.waitForContentEvent(
      browser,
      name,
      false,
      // Run in the content process, as source: it checks the pages, not the event, as an event
      // can be for a page whose layer has not been added yet (pdfjs/test/head.js).
      (e) => {
        const doc = (e.target as Node).ownerDocument ?? (e.target as Document);
        const layer =
          e.type === "textlayerrendered"
            ? ".textLayer:not([hidden]) .endOfContent"
            : ".annotationLayer:not([hidden])";
        const pages = [...doc.querySelectorAll(".page[data-loaded='true']")];
        return pages.length > 0 && pages.every((page) => page.querySelector(layer));
      },
      true,
    );
  const rendered = Promise.all([drawn("textlayerrendered"), drawn("annotationlayerrendered")]);
  BrowserTestUtils.startLoadingURIString(browser, url);
  return rendered;
}

async function focusNormal(browser: XULBrowserElement) {
  await SimpleTest.promiseFocus(browser);
  browser.focus();
  await TestUtils.waitForCondition(
    () => VimmaHost._browserMode(browser) === "normal",
    "the PDF viewer is in normal mode",
  );
}

async function withPdf(
  fn: (browser: MozTabBrowser) => Promise<void>,
  url: string = PDF,
  win: BrowserWindow = window,
) {
  const tab = BrowserTestUtils.addTab(win.gBrowser, "about:blank");
  win.gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  try {
    await loadPdf(browser, url);
    await TestUtils.waitForCondition(() => PdfOps.state(browser), "the viewer reports");
    await focusNormal(browser);
    // The notice is the window's: a step's check must not pass on the one before's.
    vimmaStateOf(win).notice.hide();
    await fn(browser);
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
}

function view(browser: XULBrowserElement) {
  return SpecialPowers.spawn(browser, [], () => {
    const app = (content.wrappedJSObject as PdfJsWindow).PDFViewerApplication;
    // Both are there once a page has rendered; a read of a missing one throws.
    const viewer = app.pdfViewer as PdfJsViewer;
    const container = content.document.getElementById("viewerContainer") as HTMLElement;
    return { page: app.page, scale: viewer.currentScale, scrollTop: container.scrollTop };
  });
}

type View = Awaited<ReturnType<typeof view>>;
/**
 * The wanted fields of the view: each a value, or a test of the value.
 */
type Want = { [K in keyof View]?: View[K] | ((value: View[K]) => boolean) };

async function until(browser: XULBrowserElement, want: Want, what: string) {
  let last: View | null = null;
  await TestUtils.waitForCondition(
    async () => {
      const now = await view(browser);
      last = now;
      return Object.entries(want).every(([k, v]) => {
        const got = now[k as keyof View];
        return typeof v === "function" ? (v as (value: unknown) => boolean)(got) : got === v;
      });
    },
    `${what}: want ${JSON.stringify(want, (_k, v) => (typeof v === "function" ? "fn" : v))}`,
  ).catch((e) => {
    Assert.ok(false, `${what}: got ${JSON.stringify(last)}`);
    throw e;
  });
}

const type = (keys: string, win: Window = window) => EventUtils.sendString(keys, win);

/**
 * Types a key that jumps, and waits for the page and for the parent's session history to have
 * the jump's entry, which comes from the content process after pdf.js moved the view.
 */
async function jump(browser: XULBrowserElement, keys: string, page: number, what: string) {
  const sh = historyOf(browser);
  const before = sh.index;
  type(keys);
  await until(browser, { page }, what);
  await TestUtils.waitForCondition(() => sh.index === before + 1, `${what} is in the history`);
}

add_task(async function marks() {
  await withPdf(async (browser) => {
    type("3G");
    await until(browser, { page: 3 }, "3G");
    type("jj");
    await until(browser, { scrollTop: (t) => t > 0 }, "a little down page 3");
    const at = await view(browser);
    info(`ma at ${JSON.stringify(at)}`);
    type("ma");
    type("150=");
    await until(browser, { scale: 1.5 }, "150=");
    type("mb");
    type("=");
    type("G");
    await until(browser, { page: 6, scale: 1 }, "G at 100 %");
    type("'a");
    await until(
      browser,
      { page: 3, scale: at.scale, scrollTop: (t) => Math.abs(t - at.scrollTop) <= 2 },
      "'a goes back to the place and the zoom of ma",
    );
    type("'b");
    await until(browser, { page: 3, scale: 1.5 }, "'b comes back at 150 %");
    type("'c");
    await waitForNotice("no mark 'c'");
    // A mark is a jump (decision 9): ctrl+o comes back from it.
    type("'a");
    await until(browser, { scale: at.scale }, "'a");
    await jump(browser, "G", 6, "G");
    await jump(browser, "'a", 3, "'a from the last page");
    EventUtils.synthesizeKey("o", { ctrlKey: true });
    await until(browser, { page: 6 }, "ctrl+o comes back from the mark");
  });
});

// pdf.js renders a page over several animation frames, and goToDestination focuses the page's
// text layer once it has rendered, which scrolls the page back into view. A key that moves on
// before that render (`'a` then `G` while the viewer is busy, as on a slow machine) must not be
// undone by it.
add_task(async function a_key_right_after_a_mark_is_not_undone_by_its_page_rendering() {
  await withPdf(async (browser) => {
    type("3G");
    await until(browser, { page: 3 }, "3G");
    const marked = await view(browser);
    type("ma");
    type("150=");
    await until(browser, { scale: 1.5 }, "150=");
    type("G");
    await until(browser, { page: 6 }, "G");
    // Page 3 at the mark's zoom renders only once the viewer's frames run again.
    const rendered = BrowserTestUtils.waitForContentEvent(
      browser,
      "textlayerrendered",
      false,
      // Sent to the content process as source, where the event is pdf.js's CustomEvent.
      (e) => (e as CustomEvent<{ pageNumber?: number }>).detail?.pageNumber === 3,
      true,
    );
    await SpecialPowers.spawn(browser, [], () => content.windowUtils.advanceTimeAndRefresh(0));
    let last;
    try {
      type("'a");
      await until(browser, { page: 3, scale: marked.scale }, "'a");
      await jump(browser, "G", 6, "G before page 3 has rendered");
      last = await view(browser);
    } finally {
      await SpecialPowers.spawn(browser, [], () => content.windowUtils.restoreNormalRefresh());
    }
    await rendered;
    // The scroll position, which a focus moves at once; pdf.js updates its page a frame later.
    const at = await view(browser);
    Assert.equal(
      at.scrollTop,
      last.scrollTop,
      `page 3's rendering leaves the view on the last page: ${JSON.stringify(at)}`,
    );
  });
});

// The same with a link, which pdf.js follows itself (goToDestination, with its focus): the jump
// list's walk back (decision 9) found a jump the view had been pulled away from. Frames are held
// from the click, so page 4 starts drawing only when 2G brings pdf.js's record of the view up to
// date, and finishes once 2G has moved on.
add_task(async function a_key_right_after_a_link_is_not_undone_by_its_page_rendering() {
  await withPdf(async (browser) => {
    const sh = historyOf(browser);
    const label = await labelOf("f", (h) => h.endsWith("#chapter-two"));
    const rendered = BrowserTestUtils.waitForContentEvent(
      browser,
      "textlayerrendered",
      false,
      (e) => (e as CustomEvent<{ pageNumber?: number }>).detail?.pageNumber === 4,
      true,
    );
    await SpecialPowers.spawn(browser, [], () => content.windowUtils.advanceTimeAndRefresh(0));
    let last;
    try {
      const before = sh.index;
      type(label);
      await TestUtils.waitForCondition(() => sh.index === before + 1, "the link is in the history");
      await jump(browser, "2G", 2, "2G before page 4 has rendered");
      last = await view(browser);
    } finally {
      await SpecialPowers.spawn(browser, [], () => content.windowUtils.restoreNormalRefresh());
    }
    await rendered;
    const at = await view(browser);
    Assert.equal(
      at.scrollTop,
      last.scrollTop,
      `page 4's rendering leaves the view on page 2: ${JSON.stringify(at)}`,
    );
    // pdf.js still focuses the link's page, as it does without Vimma, only without scrolling.
    const focused = await SpecialPowers.spawn(
      browser,
      [],
      () =>
        content.document.activeElement?.closest(".page")?.getAttribute("data-page-number") ?? "",
    );
    Assert.equal(focused, "4", "the focus is on page 4's text layer");
  }, LINKS);
});

function goToPage(browser: XULBrowserElement, page: number) {
  return SpecialPowers.spawn(browser, [page], (p) => {
    (content.wrappedJSObject as PdfJsWindow).PDFViewerApplication.page = p;
  });
}

// V3: each text layer's own `focus` is defined, not assigned, so a setter the viewer puts on the
// prototype never runs in the adapter; a layer it cannot be defined on leaves the others theirs;
// and the function ignores its `this` and arguments.
add_task(async function a_hostile_viewer_cannot_turn_the_text_layers_focus() {
  await withPdf(async (browser) => {
    await SpecialPowers.spawn(browser, [], () => {
      const doc = content.document;
      Assert.equal(
        doc.querySelector('.page[data-page-number="6"] > .textLayer'),
        null,
        "page 6 has no text layer yet",
      );
      const w = content.wrappedJSObject as typeof globalThis & { setterRan?: number };
      w.setterRan = 0;
      const proto = w.HTMLElement.prototype;
      const native = (proto as { focus: unknown }).focus;
      Object.defineProperty(proto, "focus", {
        configurable: true,
        get: Cu.exportFunction(() => native, content),
        set: Cu.exportFunction(() => {
          w.setterRan = (w.setterRan ?? 0) + 1;
          throw new content.Error("hostile");
        }, content),
      });
      // Two text layers added in one batch, the first with a `focus` that cannot be redefined.
      const page = doc.querySelector('.page[data-page-number="1"]') as Element;
      const stuck = doc.createElement("div");
      const other = doc.createElement("div");
      for (const el of [stuck, other]) el.className = "textLayer vimma-test";
      Object.defineProperty(Cu.waiveXrays(stuck), "focus", { value: 1, configurable: false });
      page.append(stuck);
      page.append(other);
      Assert.equal(page.querySelectorAll(".textLayer").length, 3, "the layers are in the page");
    });
    const rendered = BrowserTestUtils.waitForContentEvent(
      browser,
      "textlayerrendered",
      false,
      (e) => (e as CustomEvent<{ pageNumber?: number }>).detail?.pageNumber === 6,
      true,
    );
    await goToPage(browser, 6);
    await rendered;
    await goToPage(browser, 1);
    await until(browser, { page: 1 }, "back on page 1");
    const seen = await SpecialPowers.spawn(browser, [], () => {
      const doc = content.document;
      const w = content.wrappedJSObject as typeof globalThis & { setterRan?: number };
      const own = (el: Element | null) =>
        el ? typeof Object.getOwnPropertyDescriptor(Cu.waiveXrays(el), "focus")?.value : "none";
      const six = doc.querySelector('.page[data-page-number="6"] > .textLayer') as HTMLElement;
      const container = doc.getElementById("viewerContainer") as HTMLElement;
      const top = container.scrollTop;
      // Arguments the native focus would read: each getter counts its reads.
      let reads = 0;
      const hostile = new w.Object() as object;
      for (const key of ["preventScroll", "focusVisible"]) {
        Object.defineProperty(hostile, key, {
          get: Cu.exportFunction(() => {
            reads++;
            return false;
          }, content),
        });
      }
      const focus = (Cu.waiveXrays(six) as { focus: unknown }).focus as Function;
      let threw = "";
      let returned;
      try {
        returned = focus.call(Cu.waiveXrays(doc.body), hostile, hostile);
      } catch (e) {
        threw = String(e);
      }
      return {
        setterRan: w.setterRan,
        six: own(six),
        other: own(doc.querySelectorAll(".textLayer.vimma-test")[1]),
        reads,
        threw,
        returned: typeof returned,
        moved: container.scrollTop - top,
        focused: doc.activeElement?.closest(".page")?.getAttribute("data-page-number") ?? "",
      };
    });
    Assert.equal(seen.setterRan, 0, "the viewer's focus setter never ran");
    Assert.equal(seen.six, "function", "a text layer added later has its own focus");
    Assert.equal(seen.other, "function", "a layer after one that refused it has its own focus");
    Assert.equal(seen.threw, "", "the focus throws nothing into the viewer");
    Assert.equal(seen.returned, "undefined", "and returns nothing");
    Assert.equal(seen.reads, 0, "it reads none of its arguments");
    Assert.equal(seen.moved, 0, "focusing page 6's text layer from page 1 scrolls nothing");
    Assert.equal(seen.focused, "6", "and focuses it, whatever its this");
    await goToPage(browser, 2);
    await TestUtils.waitForCondition(
      () => PdfOps.state(browser)?.page === 2,
      "the adapter still reports state",
    );
  });
});

add_task(async function marks_are_kept_per_document() {
  await withPdf(async (browser) => {
    type("4G");
    await until(browser, { page: 4 }, "4G");
    type("md");
  });
  // Another tab of the same PDF, at another fragment, has the mark.
  await withPdf(async (browser) => {
    type("'d");
    await until(browser, { page: 4 }, "'d in another tab of the PDF");
  }, PDF + "#page=2");
  // Another PDF does not.
  await withPdf(async () => {
    type("'d");
    await waitForNotice("no mark 'd'");
  }, LINKS);
});

// pdf_marks_and_outlines_are_not_written (V11): marks stay in memory; a private window's marks
// go with the private windows.
add_task(async function private_marks_go_with_the_private_windows() {
  const first = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await withPdf(
    async (browser) => {
      type("2G", first);
      await until(browser, { page: 2 }, "2G");
      type("mp", first);
      type("G", first);
      await until(browser, { page: 6 }, "G");
      type("'p", first);
      await until(browser, { page: 2 }, "'p in the private window");
    },
    PDF,
    first,
  );
  // The private marks go once Firefox says the last private context has gone.
  const gone = TestUtils.topicObserved("last-pb-context-exited");
  await BrowserTestUtils.closeWindow(first);
  await gone;
  const second = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  try {
    await withPdf(
      async () => {
        type("'p", second);
        await waitForNotice("no mark 'p'", second);
      },
      PDF,
      second,
    );
  } finally {
    await BrowserTestUtils.closeWindow(second);
  }
  // Nor does a normal window see it.
  await withPdf(async () => {
    type("'p");
    await waitForNotice("no mark 'p'");
  });
});

/**
 * Starts hints with `key` (a `:` command is typed and run) and returns the label of the link.
 */
async function labelOf(key: string, which: (href: string) => boolean) {
  if (key.startsWith(":")) {
    EventUtils.sendString(key);
    EventUtils.synthesizeKey("KEY_Enter");
  } else EventUtils.synthesizeKey(key, key === key.toUpperCase() ? { shiftKey: true } : {});
  await TestUtils.waitForCondition(() => VimmaHost._hints(window)?.hints.length, "hints");
  // The wait above saw them; a read of missing hints throws.
  const hints = (VimmaHost._hints(window) as HostHints).hints;
  const hit = hints.find((h) => which(h.target.href ?? ""));
  Assert.ok(hit, "a label on the link");
  return hit.label;
}

/**
 * Holds pdf.js's annotations for page 1 of the next document `browser` shows, so its links are
 * drawn only after its text layer: the order on a slow runner, where the annotations come from a
 * second request to pdf.js's worker. Resolves once the hold is in place, with what releases it.
 */
async function holdPageOneLinks(browser: XULBrowserElement) {
  await BrowserTestUtils.waitForContentEvent(
    browser,
    "pagerender",
    false,
    // Run in the content process, as source; pdf.js sends pagerender before it draws the page.
    (e) => {
      const detail = (e as CustomEvent<{ pageNumber?: number }>).detail;
      if (detail?.pageNumber !== 1) return false;
      const win = Cu.waiveXrays((e.target as Document).defaultView as Window) as PdfJsWindow & {
        vimmaReleaseLinks?: () => void;
      };
      const page = win.PDFViewerApplication.pdfViewer?.getPageView(0)?.pdfPage;
      if (!page) return false;
      const gate = win.Promise.withResolvers<void>();
      // Bound in the page, with no argument: an object from this sandbox would reach pdf.js as a
      // wrapper it cannot read, and the annotation layer asks with the default intent.
      const ask = page.getAnnotations.bind(page);
      page.getAnnotations = Cu.exportFunction(() => gate.promise.then(ask), win);
      win.vimmaReleaseLinks = gate.resolve;
      return true;
    },
    true,
  );
  return () =>
    SpecialPowers.spawn(browser, [], () => {
      (content.wrappedJSObject as { vimmaReleaseLinks: () => void }).vimmaReleaseLinks();
    });
}

// The macOS flake in links below: its wait for the PDF ended on the text layer, and `f` then
// labelled only pdf.js's toolbar, as page 1's links were drawn later. The load waits for them.
add_task(async function a_pdf_is_loaded_once_its_links_are_drawn() {
  const tab = BrowserTestUtils.addTab(gBrowser, "about:blank");
  gBrowser.selectedTab = tab;
  const browser = tab.linkedBrowser;
  try {
    const held = holdPageOneLinks(browser);
    const text = BrowserTestUtils.waitForContentEvent(
      browser,
      "textlayerrendered",
      false,
      (e) => (e as CustomEvent<{ pageNumber?: number }>).detail?.pageNumber === 1,
      true,
    );
    let loaded = false;
    const load = loadPdf(browser, LINKS).then(() => {
      loaded = true;
    });
    const release = await held;
    await text;
    // Any message the content process sent before this reply has been handled by now.
    await SpecialPowers.spawn(browser, [], () => {});
    Assert.ok(!loaded, "page 1's text is drawn and its links are not: the load waits");
    await release();
    await load;
    const links = await SpecialPowers.spawn(
      browser,
      [],
      () =>
        content.document.querySelectorAll(".page[data-page-number='1'] .linkAnnotation > a").length,
    );
    Assert.equal(links, 3, "page 1's three links are drawn once it is loaded");
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function links() {
  await withPdf(async (browser) => {
    // f labels the external link and the internal ones (decision 16's check).
    EventUtils.synthesizeKey("f");
    await TestUtils.waitForCondition(() => VimmaHost._hints(window)?.hints.length, "f labels");
    // pdf.js's toolbar buttons get labels too, without an href.
    const hrefs = (VimmaHost._hints(window) as HostHints).hints.map((h) => h.target.href ?? "");
    Assert.ok(
      hrefs.some((h) => h === EXTERNAL),
      "the external link",
    );
    Assert.equal(hrefs.filter((h) => h.startsWith(LINKS + "#")).length, 2, "two internal ones");
    EventUtils.synthesizeKey("KEY_Escape");
    await TestUtils.waitForCondition(() => !VimmaHost._hints(window), "hints end");

    // :show_link_target shows a target without following it; F stays the text-block hints
    // (decision 21).
    type(await labelOf(":show_link_target", (h) => h === EXTERNAL));
    await waitForNotice(EXTERNAL);
    Assert.equal(browser.currentURI.spec, LINKS, "and stays");
    type(await labelOf(":show_link_target", (h) => h.startsWith(LINKS + "#") && h.includes("%5B")));
    await waitForNotice("page 3");
    type(await labelOf(":show_link_target", (h) => h.endsWith("#chapter-two")));
    await waitForNotice("page 4");
    Assert.equal((await view(browser)).page, 1, "it follows nothing");

    // c copies a target.
    SpecialPowers.clipboardCopyString("before");
    type(await labelOf("c", (h) => h === EXTERNAL));
    await waitForNotice(`yanked ${EXTERNAL}`);
    Assert.equal(SpecialPowers.getClipboardData("text/plain"), EXTERNAL, "c copies the URL");
    type(await labelOf("c", (h) => h.endsWith("#chapter-two")));
    await waitForNotice(`yanked ${LINKS}#chapter-two`);
    Assert.equal((await view(browser)).page, 1, "c follows nothing");
  }, LINKS);
});

// Decision 9 with a link and a mark: ctrl+o walks back through each jump, then leaves the PDF.
add_task(async function jumps() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const browser = tab.linkedBrowser;
  try {
    await loadPdf(browser, LINKS);
    await TestUtils.waitForCondition(() => PdfOps.state(browser), "the viewer reports");
    await focusNormal(browser);
    type("mz");
    await jump(browser, await labelOf("f", (h) => h.endsWith("#chapter-two")), 4, "a link");
    await jump(browser, "2G", 2, "2G");
    await jump(browser, "'z", 1, "'z");
    EventUtils.synthesizeKey("o", { ctrlKey: true });
    await until(browser, { page: 2 }, "ctrl+o after the mark");
    EventUtils.synthesizeKey("o", { ctrlKey: true });
    await until(browser, { page: 4 }, "ctrl+o after 2G");
    EventUtils.synthesizeKey("o", { ctrlKey: true });
    await until(browser, { page: 1 }, "ctrl+o after the link");
    EventUtils.synthesizeKey("o", { ctrlKey: true });
    await TestUtils.waitForCondition(
      () => browser.currentURI.spec === "https://example.com/",
      "then ctrl+o leaves the PDF",
    );
  } finally {
    BrowserTestUtils.removeTab(tab);
  }
});
