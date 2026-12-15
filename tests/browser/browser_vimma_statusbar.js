/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m2-statusbar-whichkey.md

/* global focusContent, bindUnbuiltPrefixKey, waitUntil, vimmaStateOf -- from head.js */

"use strict";

// ctrl+b o: a key under the prefix the host has not built (head.js).
bindUnbuiltPrefixKey();

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { DOMFullscreenTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/DOMFullscreenTestUtils.sys.mjs",
);
DOMFullscreenTestUtils.init(this, window);

const TEST_ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const TITLE_PAGE = `${TEST_ROOT}file_vimma_title.html`;
const LONG_TITLE = "Vimma status bar test page with a deliberately long title for width fitting";

const $ = (/** @type {string} */ id) => document.getElementById(id);

function bar() {
  return $("vimma-statusbar");
}

/** The status bar, which every window has (bar_is_visible_at_the_window_bottom asserts it). */
function shownBar() {
  return /** @type {HTMLElement} */ (bar());
}

/**
 * The bar's segments (statusbar.mts makes each a <span>).
 * @param {Element} b
 */
function segments(b) {
  return /** @type {NodeListOf<HTMLElement>} */ (b.querySelectorAll("[data-segment]"));
}

/** The help overlay (help-overlay.mts makes a <dialog>), or null before its first opening. */
function help() {
  return /** @type {HTMLDialogElement | null} */ ($("vimma-help"));
}

/** #browser, which browser.xhtml always has. */
function browserArea() {
  return /** @type {Element} */ ($("browser"));
}

/** @param {string} id segment id from vimma-core's statusSegments */
function seg(id) {
  return bar()?.querySelector(`[data-segment="${id}"]`) ?? null;
}

/** @param {string} id */
function segText(id) {
  return seg(id)?.textContent ?? null;
}

/** @param {Element | null} el */
function hasSize(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

// The bar with Firefox's toolbar shown, as m2 specs it: the hidden toolbar, the default since
// toolbar-toggle decision 3 changed, keeps the URL over the title and adds its security cues
// (decision 12), which browser_vimma_toolbar.js and statusbar.test.ts cover.
Services.prefs.setBoolPref("vimma.ui.toolbar.hidden", false);

registerCleanupFunction(() => {
  Services.prefs.clearUserPref("vimma.ui.toolbar.hidden");
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
  const overlay = help();
  if (overlay?.open) overlay.close();
  const b = bar();
  if (b) {
    b.style.removeProperty("width");
    b.style.removeProperty("font-size");
    b.style.removeProperty("padding-inline");
  }
});

// A download an earlier test file left failed or blocked keeps `↓ failed` or `↓ blocked` on this
// window's bar until the downloads picker opens (docs/specs/downloads.md decision 9), and that
// segment takes width the fitting tasks measure. Opening the picker once clears it, as for a user.
add_task(async function no_download_end_on_the_bar() {
  if (!seg("downloads")) return;
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("d");
  // picker.mts makes a <dialog>.
  const picker = () => /** @type {HTMLDialogElement | null} */ ($("vimma-downloads-picker"));
  await waitUntil(() => !!picker()?.open, "the downloads picker opens");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !picker()?.open, "and closes");
  await waitUntil(() => !seg("downloads"), "the bar has no downloads segment");
});

add_task(async function bar_is_visible_at_the_window_bottom() {
  const b = bar();
  Assert.ok(b, "#vimma-statusbar exists");
  Assert.ok(hasSize(b), "the bar has a size");
  // Only our zero-height prompt rows (the command line, the rename prompt, the agent question,
  // and the request view and the `:api token` field, which stay in the window, hidden, once an
  // earlier file of the shard opened them) may sit between.
  const rows = [
    "vimma-cmdline",
    "vimma-rename",
    "vimma-agent-prompt",
    "vimma-request-view",
    "vimma-api-token",
  ];
  let prev = b.previousElementSibling;
  while (prev && rows.includes(prev.id)) {
    Assert.equal(prev.getBoundingClientRect().height, 0, `#${prev.id} takes no height`);
    prev = prev.previousElementSibling;
  }
  Assert.equal(prev?.id, "browser", "it follows #browser in the body");
  const browserBox = browserArea().getBoundingClientRect();
  const r = b.getBoundingClientRect();
  Assert.lessOrEqual(Math.abs(r.top - browserBox.bottom), 1, "directly below the browser area");
  Assert.lessOrEqual(
    Math.abs(r.bottom - document.documentElement.getBoundingClientRect().bottom),
    1,
    "at the bottom of the window",
  );
  Assert.ok(hasSize(seg("mode")), "mode badge visible");
});

add_task(async function bar_uses_theme_tokens() {
  // a dark desktop: the built-in vimma palette's dark variant
  await SpecialPowers.pushPrefEnv({ set: [["ui.systemUsesDarkTheme", 1]] });
  await TestUtils.waitForCondition(
    () =>
      getComputedStyle(document.documentElement).getPropertyValue("--vimma-color-scheme").trim() ===
      "dark",
    "the dark scheme applies",
  );
  const style = getComputedStyle(document.documentElement);
  Assert.equal(
    style.getPropertyValue("--vimma-statusbar-bg").trim(),
    "#050c0d",
    "the built-in vimma tokens are defined on the window root",
  );
  const b = getComputedStyle(shownBar());
  Assert.equal(b.backgroundColor, "rgb(5, 12, 13)", "the bar's background is the token");
  await SpecialPowers.popPrefEnv();
});

add_task(async function mode_follows_the_host_and_help() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async () => {
    const mode = VimmaHost.status(window).mode;
    await waitUntil(() => segText("mode") === mode.toUpperCase(), `mode badge reads ${mode}`);
    // The page's mode (normal, insert in a field) or insert while chrome has focus.
    Assert.ok(["normal", "insert"].includes(mode), `base mode is normal or insert (${mode})`);
    // The wait above read the badge; getComputedStyle throws on a missing one, as before.
    const badgeBg = getComputedStyle(/** @type {Element} */ (seg("mode"))).backgroundColor;
    const token = getComputedStyle(document.documentElement)
      .getPropertyValue(`--vimma-mode-${mode}`)
      .trim();
    const probe = document.createElement("div");
    probe.style.color = token;
    document.body.append(probe);
    Assert.equal(badgeBg, getComputedStyle(probe).color, `badge uses --vimma-mode-${mode}`);
    probe.remove();

    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await waitUntil(() => segText("mode") === "HELP", "HELP while the overlay is open");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => segText("mode") === mode.toUpperCase(), "back after Esc");
  });
});

add_task(async function mode_follows_focus_into_a_page_input() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async (browser) => {
    await focusContent(browser);
    await waitUntil(() => segText("mode") === "NORMAL", "NORMAL on a page");
    // No key is pressed: only the actor's focus report (VimmaHost.onModeChange) can tell the bar.
    let told = 0;
    const off = VimmaHost.onStateChange(window, () => told++);
    await SpecialPowers.spawn(browser, [], () =>
      // file_vimma_title.html has #field; a missing one throws, as before.
      /** @type {HTMLElement} */ (content.document.getElementById("field")).focus(),
    );
    await waitUntil(() => VimmaHost.status(window).mode === "insert", "the host is in insert");
    await waitUntil(() => told > 0, "the host tells its listeners about the focus report");
    off();
    await waitUntil(() => segText("mode") === "INSERT", "INSERT after focusing an input");
    await waitUntil(
      () =>
        // A bar without its live region throws, as before.
        /** @type {Element} */ (shownBar().querySelector("[aria-live=polite]")).textContent ===
        "insert mode",
      "the mode change is announced",
    );
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => segText("mode") === "NORMAL", "NORMAL again after Esc");
  });
});

add_task(async function font_change_re_measures_the_column() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async () => {
    const b = shownBar();
    b.style.width = "600px";
    b.style.paddingInline = "8px"; // padding in ch would resize the content box with the font
    await waitUntil(() => segText("title")?.endsWith("…"), "title shortened in a 600px bar");
    const before = segText("title");
    // Same bar size, twice the glyph width: only the probe's ResizeObserver entry sees it.
    b.style.fontSize = "24px";
    // A dropped title (null) is not a fitted one.
    await waitUntil(() => {
      const now = segText("title");
      return now !== null && now !== before;
    }, "the title is fitted again");
    const right = b.getBoundingClientRect().right - parseFloat(getComputedStyle(b).paddingRight);
    for (const s of segments(b)) {
      Assert.lessOrEqual(
        s.getBoundingClientRect().right,
        right + 1,
        `${s.dataset.segment} fits after the font change`,
      );
    }
    b.style.removeProperty("font-size");
    b.style.removeProperty("padding-inline");
    b.style.removeProperty("width");
  });
});

/**
 * Visible and on top: elementFromPoint at its centre lands on it or inside it.
 * @param {Element | null} el
 */
function onTop(el) {
  if (!el || /** @type {HTMLElement} */ (el).hidden) return false;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0 || getComputedStyle(el).visibility !== "visible") return false;
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!top && (top === el || el.contains(top));
}

function noticeShown() {
  const n = $("vimma-notice");
  return !!n?.matches(":popover-open") && getComputedStyle(n).visibility === "visible";
}

/** Everything that could list keys or sit over a list: the overlay, a strip, the toast. */
function lists() {
  const found = [];
  if (onTop($("vimma-help"))) found.push("vimma-help");
  if ($("vimma-whichkey") || document.documentElement.hasAttribute("vimma-whichkey-open")) {
    found.push("vimma-whichkey");
  }
  if (noticeShown()) found.push("vimma-notice");
  return found;
}

/** @param {number} n */
async function afterFrames(n) {
  for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r));
}

add_task(async function notice_sits_above_the_bar() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async (browser) => {
    await focusContent(browser);
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("o"); // history_back: not implemented yet (head.js)
    await waitUntil(noticeShown, "ctrl+b o shows the notice");
    // noticeShown() found the notice.
    const notice = /** @type {HTMLElement} */ ($("vimma-notice"));
    Assert.lessOrEqual(
      notice.getBoundingClientRect().bottom,
      shownBar().getBoundingClientRect().top,
      "the notice is above the status bar",
    );
    vimmaStateOf(window).notice.hide();
  });
});

// Only prefix+? lists the bindings; there is no which-key strip
// (docs/specs/m2-statusbar-whichkey.md).
add_task(async function prefix_alone_shows_no_list() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async (browser) => {
    await focusContent(browser);
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    await waitUntil(() => segText("pending") === "prefix", "the bar shows the pending prefix");
    await afterFrames(3); // time to render a list, were one coming
    Assert.deepEqual(lists(), [], "ctrl+b alone shows no keybinding list");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => segText("pending") === null, "Esc clears the pending segment");
  });
});

add_task(async function prefix_question_shows_exactly_one_list() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async (browser) => {
    await focusContent(browser);
    // A toast from an earlier key must not linger over the overlay.
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("o");
    await waitUntil(noticeShown, "ctrl+b o shows the notice");
    EventUtils.synthesizeKey("b", { ctrlKey: true });
    EventUtils.synthesizeKey("?", { shiftKey: true });
    await waitUntil(() => help()?.open, "ctrl+b ? opens the help overlay");
    await afterFrames(2);
    Assert.deepEqual(lists(), ["vimma-help"], "the overlay is the one list on screen");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(() => !help()?.open, "help closed");
  });
});

add_task(async function tab_position_follows_open_and_select() {
  const first = gBrowser.selectedTab;
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  await waitUntil(() => segText("tab") === "tab 3/3", "tab 3/3 after opening two tabs");
  gBrowser.selectedTab = first;
  await waitUntil(() => segText("tab") === "tab 1/3", "tab 1/3 after selecting the first");
  gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  await waitUntil(() => segText("tab") === "tab 1/2", "tab 1/2 after closing one");
  gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
});

add_task(async function title_and_url_after_load() {
  await BrowserTestUtils.withNewTab("about:blank", async (browser) => {
    BrowserTestUtils.startLoadingURIString(browser, TITLE_PAGE);
    await BrowserTestUtils.browserLoaded(browser);
    await waitUntil(() => segText("title") === LONG_TITLE, "the title shows after load");
    const url = TITLE_PAGE.replace(/^https:\/\//, "");
    await waitUntil(() => segText("url") === url, "the URL shows without its scheme");
    // The wait above read the URL segment; a missing one throws, as before.
    Assert.ok(
      /** @type {string} */ (segText("url")).startsWith("example.com/"),
      "with the host first",
    );
    // busy goes after the load event, with the network stop.
    await waitUntil(() => seg("loading") === null, "no loading indicator once loaded");
  });
});

add_task(async function narrow_bar_drops_url_and_keeps_mode() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async () => {
    await waitUntil(() => segText("url") !== null, "URL shown at full width");
    // 40ch: the workspace segment (m3-workspaces 2b) takes nine columns of the old 30.
    const b = shownBar();
    b.style.width = "40ch";
    await waitUntil(() => seg("url") === null, "URL dropped in a narrow bar");
    Assert.ok(seg("mode"), "mode badge stays");
    Assert.ok(hasSize(seg("mode")), "and is visible");
    Assert.ok(segText("title")?.endsWith("…"), "the title is shortened to fit, not dropped");
    // Every segment ends inside the bar's content box: fitted, not clipped.
    const box = b.getBoundingClientRect();
    const right = box.right - parseFloat(getComputedStyle(b).paddingRight);
    for (const s of segments(b)) {
      Assert.lessOrEqual(
        s.getBoundingClientRect().right,
        right + 1,
        `${s.dataset.segment} fits in the narrow bar`,
      );
    }
    b.style.removeProperty("width");
    await waitUntil(() => segText("url") !== null, "URL back at full width");
  });
});

add_task(async function dom_fullscreen_hides_the_bar() {
  await BrowserTestUtils.withNewTab(TITLE_PAGE, async (browser) => {
    const before = browserArea().getBoundingClientRect().height;
    await DOMFullscreenTestUtils.changeFullscreen(browser, true);
    await waitUntil(() => !hasSize(bar()), "bar hidden in DOM fullscreen");
    const winBottom = document.documentElement.getBoundingClientRect().bottom;
    await waitUntil(
      () => Math.abs(browserArea().getBoundingClientRect().bottom - winBottom) <= 1,
      "#browser reaches the window bottom",
    );
    await DOMFullscreenTestUtils.changeFullscreen(browser, false);
    await waitUntil(() => hasSize(bar()), "bar back after leaving fullscreen");
    await waitUntil(
      () => Math.abs(browserArea().getBoundingClientRect().height - before) <= 1,
      "the browser area has its old height again",
    );
  });
});

add_task(async function browser_fullscreen_keeps_the_bar() {
  const entered = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = true;
  await entered;
  await waitUntil(() => document.documentElement.hasAttribute("inFullscreen"), "F11 fullscreen");
  Assert.ok(hasSize(bar()), "the bar stays in browser fullscreen");
  const left = BrowserTestUtils.waitForEvent(window, "fullscreen");
  window.fullScreen = false;
  await left;
  await waitUntil(() => !document.documentElement.hasAttribute("inFullscreen"), "left fullscreen");
  Assert.ok(hasSize(bar()), "and after it");
});

add_task(async function bar_announces_mode_only() {
  const b = shownBar();
  Assert.equal(b.getAttribute("role"), "status", "role=status");
  Assert.equal(b.getAttribute("aria-live"), "off", "title and URL changes are not announced");
  const live = b.querySelectorAll("[aria-live=polite]");
  Assert.equal(live.length, 1, "one polite live region");
  Assert.equal(
    live[0].textContent.toLowerCase(),
    `${VimmaHost.status(window).mode} mode`,
    "it holds the mode",
  );
});

/**
 * The host as the status bar shows it: the URL up to its path, without a cut's ellipses.
 * @param {string | null | undefined} url
 */
function hostShown(url) {
  if (!url) return null;
  return (
    url
      .replace(/^https?:\/\//, "")
      .split(/[/…]/)
      .find(Boolean) ?? null
  );
}

// The same bar with Firefox's toolbar hidden, the default (toolbar-toggle decisions 3 and 12):
// the URL with its host outlasts the title in a narrow bar, and the mode badge stays.
add_task(async function the_default_hidden_toolbar_keeps_the_url() {
  Services.prefs.clearUserPref("vimma.ui.toolbar.hidden");
  try {
    await BrowserTestUtils.withNewTab(TITLE_PAGE, async () => {
      await waitUntil(() => segText("title") === LONG_TITLE, "the title shows");
      await waitUntil(
        () => hostShown(segText("url")) === "example.com",
        "and the URL with its host",
      );
      Assert.equal(seg("security"), null, "an https: page says nothing more");
      const b = shownBar();
      b.style.width = "40ch";
      await waitUntil(() => segText("title") !== LONG_TITLE, "the title gives way");
      Assert.equal(hostShown(segText("url")), "example.com", "the URL keeps its host");
      Assert.ok(hasSize(seg("mode")), "the mode badge stays");
      b.style.removeProperty("width");
    });
  } finally {
    Services.prefs.setBoolPref("vimma.ui.toolbar.hidden", false);
  }
});
