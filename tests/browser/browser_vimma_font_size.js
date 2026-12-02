/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/ui-font-size.md. `[theme] font_size` sets the size of Vimma's own text: the
// command line, pickers, help overlay and side panel at that size, every other surface in its
// proportion to 13; unset, every surface is today's size. Web pages and Firefox's own surfaces
// keep theirs.

"use strict";

/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global focusContent -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);

const PAGE = "https://example.com/";
const START = "chrome://browser/content/vimma/start/start.html";
/** Today's sizes in CSS px, at font_size 13 (Behaviour 1 and 2). */
const TODAY = {
  statusbar: 12,
  tabline: 12,
  cmdline: 13,
  picker: 13,
  help: 13,
  panel: 13,
  notice: 12,
  hint: 11,
  about: 14,
  setup: 15,
};
/** The bars' height at the default. */
const BAR_HEIGHT = 20;

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 100);

/** @param {Element | null} el */
const px = (el) => parseFloat(getComputedStyle(/** @type {Element} */ (el)).fontSize);
/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * Within Firefox's 1/60 px quantum of `expected` (Research, "Sizes are quantised").
 * @param {number} actual @param {number} expected @param {string} msg
 */
function near(actual, expected, msg) {
  Assert.lessOrEqual(Math.abs(actual - expected), 1 / 60 + 1e-6, `${msg}: ${actual} ≈ ${expected}`);
}

let dir = "";
let configPath = "";

/**
 * config.toml with `font_size = size` (null: the key left out), read now.
 * @param {number | null} size
 * @param {string} [extra]
 */
async function useSize(size, extra = "") {
  const line = size === null ? "" : `font_size = ${size}\n`;
  await IOUtils.writeUTF8(configPath, `[theme]\n${line}${extra}[ui]\ntabline = "always"\n`);
  await ConfigHost.poll();
  const want = TODAY.statusbar * ((size ?? 13) / 13);
  await until(
    () => Math.abs(px(byId("vimma-statusbar")) - want) <= 1 / 60 + 1e-6,
    `the status bar is at ${want}px`,
  );
}

/** ctrl+b, then `key`. @param {string} key @param {KeyEventOptions} [mods] */
function prefix(key, mods = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

async function normalMode() {
  await focusContent(gBrowser.selectedBrowser);
  await until(() => VimmaHost.status(window).mode === "normal", "normal mode");
}

/**
 * Opens a surface with keys, measures it, closes it with Escape.
 * @template T
 * @param {() => void} open
 * @param {() => HTMLElement | null | false | undefined} find
 * @param {(el: HTMLElement) => T} measure
 * @param {string} what
 * @returns {Promise<T>}
 */
async function opened(open, find, measure, what) {
  await normalMode();
  open();
  const el = /** @type {HTMLElement} */ (await until(find, `${what} opens`));
  const result = measure(el);
  EventUtils.synthesizeKey("KEY_Escape");
  await until(() => !find(), `${what} closes`);
  return result;
}

/** @param {HTMLElement} el */
const box = (el) => ({
  size: px(el),
  rect: el.getBoundingClientRect(),
  maxHeight: parseFloat(getComputedStyle(el).maxHeight),
});

/** The picker (tab search, ctrl+b g). */
const picker = () =>
  opened(
    () => prefix("g"),
    () => {
      const d = /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-picker"));
      return d?.open && d;
    },
    box,
    "tab search",
  );

/** The help overlay (ctrl+b ?). */
const help = () =>
  opened(
    () => prefix("?", { shiftKey: true }),
    () => {
      const d = /** @type {HTMLDialogElement | null} */ (document.getElementById("vimma-help"));
      return d?.open && d;
    },
    box,
    "the help overlay",
  );

/** The side panel (the bookmarks panel, ctrl+b B). */
const panel = () =>
  opened(
    () => prefix("B", { shiftKey: true }),
    () => {
      const p = document.getElementById("vimma-bookmarks");
      return p && !p.hidden && p;
    },
    box,
    "the bookmarks panel",
  );

/** The command line (`:`). */
const cmdline = () =>
  opened(
    () => EventUtils.synthesizeKey(":", { shiftKey: true }),
    () => {
      const p = /** @type {HTMLElement | null} */ (
        document.querySelector("#vimma-cmdline .vimma-cmdline-panel")
      );
      return p && p.checkVisibility() && p;
    },
    (el) => ({ ...box(el), bar: byId("vimma-statusbar").getBoundingClientRect() }),
    "the command line",
  );

/** A link-hint label (`f`). */
const hint = () =>
  opened(
    () => EventUtils.synthesizeKey("f"),
    () => /** @type {HTMLElement | null} */ (document.querySelector("#vimma-hints .vimma-hint")),
    px,
    "hint labels",
  );

/** The notice, as shown by any message. */
async function notice() {
  VimmaHost.say(window, "font size");
  const n = byId("vimma-notice");
  await until(() => n.matches(":popover-open"), "the notice shows");
  return { size: px(n), rect: n.getBoundingClientRect() };
}

/**
 * The root's and the body's font size of a page of Vimma's own, in a tab of its own.
 * @param {string} url
 */
async function pageSizes(url) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  const doc = /** @type {Document} */ (tab.linkedBrowser.contentDocument);
  // The theme's sheet reaches the page when it loads (theme-host attachPage).
  const win = /** @type {Window} */ (doc.defaultView);
  const root = parseFloat(win.getComputedStyle(doc.documentElement).fontSize);
  const body = parseFloat(win.getComputedStyle(/** @type {HTMLElement} */ (doc.body)).fontSize);
  BrowserTestUtils.removeTab(tab);
  return { root, body };
}

/** Every surface's size at the size in force. */
async function measureAll() {
  const bar = byId("vimma-statusbar");
  const line = byId("vimma-tabline");
  return {
    statusbar: px(bar),
    statusbarHeight: bar.getBoundingClientRect().height,
    tabline: px(line),
    tablineHeight: line.getBoundingClientRect().height,
    cmdline: (await cmdline()).size,
    picker: (await picker()).size,
    help: (await help()).size,
    panel: (await panel()).size,
    notice: (await notice()).size,
    hint: await hint(),
    about: (await pageSizes("about:vimma")).root,
    setup: (await pageSizes("about:vimma-setup")).root,
    start: await pageSizes(START),
  };
}

/** The start page's root without the change: `medium` for the default font, monospace. */
const startDefault = () => Services.prefs.getIntPref("font.size.monospace.x-western");

add_setup(async function () {
  dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-font-size");
  configPath = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(configPath, "");
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configPath],
      // Polled by hand (ConfigHost.poll), so that a step means one read.
      ["vimma.config.pollMs", 600000],
    ],
  });
  await ConfigHost.reload();
  const one = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const two = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  registerCleanupFunction(async () => {
    BrowserTestUtils.removeTab(one);
    BrowserTestUtils.removeTab(two);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  });
});

add_task(async function unset_every_surface_has_todays_computed_size() {
  await useSize(null);
  const m = await measureAll();
  for (const [key, size] of Object.entries(TODAY)) {
    Assert.equal(m[/** @type {keyof typeof TODAY} */ (key)], size, `${key} is ${size}px`);
  }
  Assert.equal(m.statusbarHeight, BAR_HEIGHT, "the status bar is 20px high");
  Assert.equal(m.tablineHeight, BAR_HEIGHT, "the tab line is 20px high");
  Assert.equal(m.start.root, startDefault(), "the start page's root is its font's default");
  Assert.equal(m.start.body, m.start.root, "and its body inherits it");
});

add_task(async function font_size_16_scales_every_surface() {
  await useSize(16);
  const m = await measureAll();
  for (const [key, size] of Object.entries(TODAY)) {
    near(m[/** @type {keyof typeof TODAY} */ (key)], (size * 16) / 13, key);
  }
  Assert.equal(m.start.root, startDefault(), "the start page's root keeps its default");
  near(m.start.body, (startDefault() * 16) / 13, "the start page's text");
  await useSize(null);
});

add_task(async function the_bars_height_follows_and_stays_whole() {
  await useSize(16);
  const bar = byId("vimma-statusbar").getBoundingClientRect();
  Assert.equal(bar.height, 25, "20px × 16/13, rounded up");
  Assert.equal(byId("vimma-tabline").getBoundingClientRect().height, 25, "the tab line too");
  const n = await notice();
  Assert.lessOrEqual(n.rect.bottom, bar.top, "the notice sits above the status bar");
  const c = await cmdline();
  Assert.lessOrEqual(c.rect.bottom, c.bar.top + 0.5, "the command line sits above it");
  await useSize(null);
});

/** The rect of the text in `el`, by its font's ascent and descent rather than its line box. */
function textRect(/** @type {Element} */ el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect();
}

add_task(async function the_bars_text_is_not_clipped_at_9_and_32() {
  for (const size of [9, 32]) {
    await useSize(size);
    for (const id of ["vimma-statusbar", "vimma-tabline"]) {
      const bar = byId(id);
      const outer = bar.getBoundingClientRect();
      const texts = [
        ...bar.querySelectorAll("[data-segment], .vimma-tabline-number, .vimma-tabline-name"),
      ].filter((el) => el.textContent?.trim());
      Assert.greater(texts.length, 0, `${id} at ${size}: text to check`);
      for (const el of texts) {
        const r = textRect(el);
        Assert.greaterOrEqual(r.top, outer.top - 0.5, `${id} at ${size}: the text's top is inside`);
        Assert.lessOrEqual(r.bottom, outer.bottom + 0.5, `${id} at ${size}: its bottom too`);
      }
    }
  }
  await useSize(null);
});

add_task(async function a_picker_stays_inside_the_window_at_32() {
  await useSize(32);
  const bar = byId("vimma-statusbar").getBoundingClientRect();
  const line = byId("vimma-tabline").getBoundingClientRect();
  const shown = { "tab search": await picker(), "the help overlay": await help() };
  for (const [what, m] of Object.entries(shown)) {
    Assert.greaterOrEqual(m.rect.left, 0, `${what}: inside on the left`);
    Assert.lessOrEqual(m.rect.right, window.innerWidth, `${what}: inside on the right`);
    Assert.lessOrEqual(m.rect.bottom, window.innerHeight, `${what}: inside at the foot`);
    Assert.lessOrEqual(m.rect.bottom, bar.top, `${what}: clear of the status bar`);
    Assert.greaterOrEqual(m.rect.top, line.bottom, `${what}: clear of the tab line`);
  }
  await useSize(null);
});

add_task(async function a_saved_change_applies_without_a_restart() {
  await useSize(null);
  const start = await BrowserTestUtils.openNewForegroundTab(gBrowser, START);
  const startDoc = /** @type {Document} */ (start.linkedBrowser.contentDocument);
  const startBody = () =>
    parseFloat(
      /** @type {Window} */ (startDoc.defaultView).getComputedStyle(
        /** @type {HTMLElement} */ (startDoc.body),
      ).fontSize,
    );
  const other = await BrowserTestUtils.openNewBrowserWindow();
  const otherBar = () =>
    parseFloat(
      other.getComputedStyle(
        /** @type {Element} */ (other.document.getElementById("vimma-statusbar")),
      ).fontSize,
    );
  Assert.equal(otherBar(), 12, "the other window starts at today's size");

  await useSize(20);
  await until(() => Math.abs(otherBar() - (12 * 20) / 13) < 0.02, "the other window follows");
  await until(
    () => Math.abs(startBody() - (startDefault() * 20) / 13) < 0.02,
    "the open start page follows",
  );

  await useSize(null);
  await until(() => otherBar() === 12, "the key removed: the other window is back");
  await until(() => startBody() === startDefault(), "and the start page");
  await BrowserTestUtils.closeWindow(other);
  BrowserTestUtils.removeTab(start);
});

add_task(async function the_status_bar_refits_its_columns() {
  const { outerWidth, outerHeight } = window;
  const resized = BrowserTestUtils.waitForEvent(window, "resize");
  window.resizeTo(600, outerHeight);
  await resized;
  // A long address, so that the bar has more to show than fits at 32.
  BrowserTestUtils.startLoadingURIString(
    gBrowser.selectedBrowser,
    `${PAGE}?${"a-long-query-string".repeat(6)}`,
  );
  await BrowserTestUtils.browserLoaded(gBrowser.selectedBrowser);
  const text = () =>
    [...byId("vimma-statusbar").querySelectorAll("[data-segment]")]
      .map((s) => s.textContent)
      .join("").length;
  await useSize(null);
  const at13 = text();
  await useSize(32);
  await until(() => text() < at13, "fewer columns fit at 32 than at 13");
  await useSize(null);
  const back = BrowserTestUtils.waitForEvent(window, "resize");
  window.resizeTo(outerWidth, outerHeight);
  await back;
});

add_task(async function a_bad_value_keeps_the_size_and_shows_the_error() {
  await useSize(16);
  await IOUtils.writeUTF8(configPath, `[theme]\nfont_size = 90\n[ui]\ntabline = "always"\n`);
  await ConfigHost.poll();
  const error = () =>
    byId("vimma-statusbar").querySelector('[data-segment="error"]')?.textContent ?? "";
  await until(() => error().includes("theme.font_size"), "the status bar names the key");
  Assert.ok(error().startsWith("config.toml:2"), `the file and the line: ${error()}`);
  near(px(byId("vimma-statusbar")), (12 * 16) / 13, "the size in force stays");
  await useSize(null);
  await until(() => !error(), "a good file clears the error");
});

add_task(async function the_same_size_under_an_omarchy_theme() {
  const theme = PathUtils.join(dir, "theme");
  await IOUtils.makeDirectory(theme);
  const keys = [
    'accent = "#7aa2f7"',
    'selection = "#292e42"',
    'muted = "#414868"',
    'background = "#202020"',
    'dark_background = "#101820"',
    'darker_background = "#0e0e14"',
    'lighter_background = "#24283b"',
    'foreground = "#a9b1d6"',
    'dark_foreground = "#565f89"',
    'light_foreground = "#b4bee6"',
    'bright_foreground = "#c0caf5"',
    ...["red", "yellow", "orange", "green", "cyan", "blue", "magenta", "brown"].map(
      (c) => `${c} = "#e0af68"`,
    ),
    ...["red", "yellow", "green", "cyan", "blue", "magenta"].map((c) => `bright_${c} = "#ff9e64"`),
  ];
  await IOUtils.writeUTF8(PathUtils.join(theme, "colors.toml"), `${keys.join("\n")}\n`);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.theme.source", "omarchy"],
      ["vimma.theme.omarchyPath", theme],
      ["vimma.theme.pollMs", 100],
    ],
  });
  await until(
    () => getComputedStyle(byId("vimma-statusbar")).backgroundColor === "rgb(16, 24, 32)",
    "the Omarchy theme is in force",
  );
  await useSize(18);
  near(px(byId("vimma-statusbar")), (12 * 18) / 13, "the status bar at 18 under Omarchy");
  near((await picker()).size, 18, "the picker at 18 under Omarchy");
  await useSize(null);
  await SpecialPowers.popPrefEnv();
});

add_task(async function web_page_text_and_firefox_settings_keep_their_sizes() {
  /** The page's root and body size, in its own process. */
  const pageSize = () =>
    SpecialPowers.spawn(gBrowser.selectedBrowser, [], () => [
      content.getComputedStyle(content.document.documentElement).fontSize,
      content.getComputedStyle(content.document.body).fontSize,
    ]);
  const settings = async () => {
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:preferences");
    const doc = /** @type {Document} */ (tab.linkedBrowser.contentDocument);
    const size = /** @type {Window} */ (doc.defaultView).getComputedStyle(
      doc.documentElement,
    ).fontSize;
    BrowserTestUtils.removeTab(tab);
    return size;
  };
  await useSize(null);
  await normalMode();
  const page = await pageSize();
  const prefs = await settings();
  await useSize(32);
  Assert.deepEqual(await pageSize(), page, "a web page's text keeps its size");
  Assert.equal(await settings(), prefs, "Settings keeps Firefox's size");
  await useSize(null);
});

add_task(async function the_pickers_and_the_panel_widen_with_the_text() {
  await useSize(null);
  const picker13 = (await picker()).rect.width;
  const panel13 = (await panel()).rect.width;
  await useSize(16);
  Assert.greater((await picker()).rect.width, picker13, "the picker is wider at 16");
  Assert.greater((await panel()).rect.width, panel13, "the side panel is wider at 16");
  await useSize(32);
  const p = await picker();
  Assert.lessOrEqual(p.rect.right, window.innerWidth, "the picker stays inside the window at 32");
  Assert.lessOrEqual(
    (await panel()).rect.width,
    window.innerWidth / 2 + 0.5,
    "the side panel is at most half the window",
  );
  await useSize(null);
});

add_task(async function at_the_default_widths_and_heights_stay_in_a_narrow_window() {
  const { outerWidth, outerHeight } = window;
  const resized = BrowserTestUtils.waitForEvent(window, "resize");
  window.resizeTo(500, outerHeight);
  await resized;
  await useSize(null);
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  Assert.equal((await panel()).rect.width, 18 * rem, "the side panel keeps its 18rem");
  const shown = { "tab search": await picker(), "the help overlay": await help() };
  for (const [what, m] of Object.entries(shown)) {
    Assert.equal(m.maxHeight, window.innerHeight - 4 * rem, `${what}: today's max-height`);
  }
  const back = BrowserTestUtils.waitForEvent(window, "resize");
  window.resizeTo(outerWidth, outerHeight);
  await back;
});

add_task(async function the_request_view_scrolls_by_a_line_of_its_text() {
  const { RequestView } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ui/request-view.mjs",
  );
  /** @param {number | null} size */
  async function step(size) {
    await useSize(size);
    const view = new RequestView(window);
    const text = Array.from({ length: 400 }, (_, i) => `line ${i}`).join("\n");
    view.open({ title: "font size", body: text }, () => true);
    const body = /** @type {HTMLElement} */ (view.body);
    await until(() => body.scrollHeight > body.clientHeight, "the body scrolls");
    view.key("j");
    const moved = body.scrollTop;
    view.close();
    return moved;
  }
  Assert.equal(await step(null), 20, "a line at the default is 20px, as before");
  near(await step(26), 40, "a line at 26 is twice that");
  await useSize(null);
});
