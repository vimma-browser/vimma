/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// An agent's screenshot of a tab of the agent workspace (docs/specs/mcp-forms.md F18-F21;
// security.md M25, M31). The tab's top window global draws its viewport in the parent with
// `drawSnapshot`, frames of other sites included and never the browser's chrome or another tab,
// as WebExtensions' `tabs.captureTab` does; a background tab draws its current page, so the tab
// is never selected or shown. First every frame's child says whether a password or payment card
// field with a value is on screen, and if one is, or a frame cannot say, nothing is drawn. The
// labels of the connection's current `vimma_elements` list may be drawn on the image in the
// theme's hint colours. The image is a PNG, or a JPEG when the PNG's base64 does not fit the
// reply line. Only an http or https page is captured, and the check of secret fields runs
// again after the drawing; meanwhile the agent's own keys, clicks and fills on that tab are
// `in-use`, and while one of them runs a screenshot is refused. agent-page-commands.mts asked first
// and checks the tab again afterwards. While a frame of an extension is in the page, drawn or
// hidden, nothing is drawn either (keyboard-logins behaviour 15, decision 21; security.md M92):
// Firefox paints such a frame into the image of the page that embeds it, and a password
// manager's menu there lists the user's account names.

import {
  AGENT_SCREENSHOT,
  AGENT_SCREENSHOT_SMALL,
  labelRefusal,
  screenshotCrop,
  screenshotCropScale,
  screenshotEncodings,
  screenshotLabels,
  screenshotLabelsIn,
  screenshotScale,
} from "../core/agent-act.mjs";
import { SCREENSHOT_SAVE_MAX_BYTES } from "../core/agent-save.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { isEmbeddedExtensionFrame } from "../host/extension-frames.mjs";

import type { HintTarget } from "../actors/VimmaActors.sys.mjs";

const lazy = {} as Lazy<"clearTimeout" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How long the frames may take to answer, and the page to draw: a hung page must not hold it. */
const FRAME_TIMEOUT_MS = 5000;
const DRAW_TIMEOUT_MS = 10000;

/** Why a screenshot is refused (F18, F19, F21; keyboard-logins behaviour 15). */
export const SHOT_REFUSALS = Object.freeze({
  sensitive:
    "a payment or password field on screen has a value; Vimma does not capture it: call " +
    "vimma_read_page to read the page instead",
  unchecked:
    "not every frame of this page could be checked for payment fields: call vimma_read_page to " +
    "read the page instead",
  extensionFrame:
    "an extension has a frame of its own on this page, such as a password manager's menu; " +
    "Vimma takes no screenshot of the page while it is there: ask the user to close it, then " +
    "try again",
  notWeb: "screenshots are taken only of http and https pages: open one with vimma_open",
  scrolled: "the page scrolled while the screenshot was taken: try again",
  acting: "the agent is acting on this tab: try again when that call is done",
  unpainted: "the tab is not painted in the background: call vimma_show first",
  tooLarge:
    "the screenshot is too large: call vimma_screenshot with label for one element of the page",
  // agent-browser-parity P19: a saved PNG over SCREENSHOT_SAVE_MAX_BYTES.
  fileTooLarge:
    "the PNG file would be over 16 MiB: call vimma_screenshot with label for one element of the page",
  failed:
    "this page's screenshot could not be taken: try again in a moment, or read the page with " +
    "vimma_read_page",
});

/**
 * An image of one element (agent-browser-parity behaviour 9): its label, its box as the agent's
 * list gave it in the top frame's CSS pixels, and the top frame's scroll position then. The box
 * is trusted only while the page has not scrolled since. `clipped`: its frame said that its box
 * reaches past the frame's viewport (agent-browser-parity-2 behaviour 15).
 */
export type ShotCrop = {
  label: string;
  rect: { x: number; y: number; width: number; height: number };
  scroll: { x: number; y: number };
  clipped?: boolean;
};

/**
 * A screenshot, or why there is none: an image in base64 to return, or with `save`, its PNG's
 * bytes to write to a file (agent-browser-parity P19).
 */
type Shot =
  | {
      mimeType: string;
      data: string;
      width: number;
      height: number;
      drawn: number;
      clipped: boolean;
    }
  | { png: Uint8Array; width: number; height: number; drawn: number; clipped: boolean }
  | { refused: string };

/**
 * A page screenshots are taken of: a web page, as for `vimma_elements` (F2). A tab moved into the
 * agent workspace may show a privileged about: page, the start page or a local file.
 */
const onTheWeb = (principal: nsIPrincipal | null | undefined) =>
  !!principal?.isContentPrincipal && (principal.schemeIs("http") || principal.schemeIs("https"));

/**
 * Whether any browsing context under `top`, the tab's page or any frame of it, is a frame of an
 * extension, hidden ones included. Read in the parent from each context's document principal; no
 * content process is asked. A sandboxed document of an extension has a null principal and is not
 * one: F21's check refuses it as a frame it cannot check.
 * @param top in the parent, so each is a canonical one
 */
const extensionFrameIn = (top: BrowsingContext | null | undefined) =>
  ((top?.getAllBrowsingContextsInSubtree() ?? []) as CanonicalBrowsingContext[]).some((bc) =>
    isEmbeddedExtensionFrame(bc),
  );

/** The built-in vimma hint colours (hints.css), for a theme that sets none. */
const HINT_BG = "#ff4fb8";
const HINT_FG = "#071011";

/** `promise`, or `fallback` after `ms`. */
async function within<T>(promise: Promise<T>, ms: number, fallback: T) {
  let timer: number | undefined;
  const late: Promise<T> = new Promise((resolve) => {
    timer = lazy.setTimeout(resolve, ms, fallback);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    lazy.clearTimeout(timer);
  }
}

/**
 * Draws each label as the user's hint mode does (hints.css): bold monospace capitals on the
 * theme's hint colour, at its element's top left corner.
 */
function drawLabels(
  ctx: OffscreenCanvasRenderingContext2D,
  labels: { label: string; x: number; y: number }[],
  scale: number,
  colours: { bg: string; fg: string },
) {
  // agent-browser-parity-2 behaviour 20 asks for full-size labels on a crop: callers pass a
  // scale of at least 1 there, so that a wide crop does not shrink them below the hints' size.
  const size = 11 * scale;
  const pad = 3 * scale;
  const height = Math.ceil(size * 1.4);
  ctx.font = `bold ${size}px monospace`;
  ctx.textBaseline = "middle";
  for (const { label, x, y } of labels) {
    const text = label.toUpperCase();
    const width = Math.ceil(ctx.measureText(text).width + 2 * pad);
    ctx.fillStyle = colours.bg;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, 3 * scale);
    ctx.fill();
    ctx.fillStyle = colours.fg;
    ctx.fillText(text, x + pad, y + height / 2);
  }
}

/** The theme's hint colours in `win`, as hints.css takes them. */
function hintColours(win: BrowserWindow) {
  const style = win.getComputedStyle(win.document.documentElement);
  /** A canvas keeps its last colour for one it cannot parse: the default instead. */
  const colour = (name: string, fallback: string) => {
    const v = style.getPropertyValue(name).trim();
    return v && win.CSS.supports("color", v) ? v : fallback;
  };
  return { bg: colour("--vimma-hint-bg", HINT_BG), fg: colour("--vimma-hint-fg", HINT_FG) };
}

/**
 * The image in an encoding whose base64 is at most `max` characters (F19; issue #584): the
 * smallest of screenshotEncodings' `smallest` (a full image: PNG; the default one: PNG or
 * JPEG), else the first of its `then` that fits; null when none fits.
 */
async function encode(
  canvas: OffscreenCanvas,
  max: number,
  full: boolean,
): Promise<{ mimeType: string; data: string } | null> {
  const { smallest, then } = screenshotEncodings(full);
  const fits = (blob: Blob) => 4 * Math.ceil(blob.size / 3) <= max;
  const encoded = async (blob: Blob, type: string) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return { mimeType: type, data: bytes.toBase64() };
  };
  let best = null;
  for (const options of smallest) {
    const blob = await canvas.convertToBlob(options);
    if (fits(blob) && (!best || blob.size < best.blob.size)) best = { blob, type: options.type };
  }
  if (best) return encoded(best.blob, best.type);
  for (const options of then) {
    const blob = await canvas.convertToBlob(options);
    if (fits(blob)) return encoded(blob, options.type);
  }
  return null;
}

/**
 * Tabs, by <browser>, whose screenshot runs from its first check to its last, and those an
 * agent's keys, click or fill runs in, with how many: the two exclude each other, so the agent
 * cannot scroll or change a tab between the checks of its own screenshot (F21).
 */
const capturing: WeakSet<MozBrowser> = new WeakSet();
const acting: WeakMap<MozBrowser, number> = new WeakMap();

export const AgentShot = {
  /** Test-only: the longest base64 in place of AGENT_SCREENSHOT.base64. */
  _base64Max: null as number | null,
  /** Test-only: the largest saved PNG in place of SCREENSHOT_SAVE_MAX_BYTES. */
  _saveMax: null as number | null,
  /** Test-only: runs between the check and the drawing. */
  _beforeDraw: null as (() => unknown) | null,

  /**
   * A screenshot of `tab`'s viewport, in the background (F18-F21), with `labels` drawn on it;
   * or why there is none. At most AGENT_SCREENSHOT_SMALL.width pixels wide unless `full`
   * (issue #584). With `crop`, only that part of the viewport, under the same checks. With
   * `save`, the same image as a PNG's bytes, to be written to a file (agent-browser-parity P19).
   * @param win the browser window that holds the tab
   * @param labels the labels to draw, or none
   */
  async capture(
    win: BrowserWindow,
    tab: MozTabbrowserTab,
    labels: Map<string, HintTarget> | null,
    full: boolean = false,
    crop: ShotCrop | null = null,
    save: boolean = false,
  ): Promise<Shot> {
    const browser = tab.linkedBrowser;
    if (!onTheWeb(browser.contentPrincipal)) return { refused: SHOT_REFUSALS.notWeb };
    if (acting.get(browser) || capturing.has(browser)) return { refused: SHOT_REFUSALS.acting };
    capturing.add(browser);
    try {
      return await this.draw(win, browser, labels, full, crop, save);
    } finally {
      capturing.delete(browser);
    }
  },

  /**
   * Whether a screenshot of the tab of `browser` is being taken: the agent's keys, clicks and
   * fills there are then `in-use`.
   */
  capturing(browser: MozBrowser) {
    return capturing.has(browser);
  },

  /**
   * Runs an agent's keys, click or fill on the tab of `browser`; a screenshot of it meanwhile
   * is refused.
   */
  async acting<T>(browser: MozBrowser, run: () => Promise<T>): Promise<T> {
    acting.set(browser, (acting.get(browser) ?? 0) + 1);
    try {
      return await run();
    } finally {
      const n = (acting.get(browser) ?? 1) - 1;
      if (n > 0) acting.set(browser, n);
      else acting.delete(browser);
    }
  },

  /** The drawing of `capture`, once the tab is held. */
  async draw(
    win: BrowserWindow,
    browser: MozTabBrowser,
    labels: Map<string, HintTarget> | null,
    full: boolean,
    crop: ShotCrop | null,
    save: boolean,
  ): Promise<Shot> {
    const web = () => onTheWeb(browser.contentPrincipal);
    // The <browser>'s box is the viewport's size in the chrome's CSS pixels; a hidden tab
    // panel keeps it (Firefox lays out background tabs). Reading it also flushes the chrome's
    // layout, which `drawSnapshot` needs (as `tabs.captureTab` does). A box with no room draws
    // nothing.
    const box = browser.getBoundingClientRect();
    const wide = full ? AGENT_SCREENSHOT.width : AGENT_SCREENSHOT_SMALL.width;
    // The page's CSS pixels are the chrome's times its zoom, as `tabs.captureTab` scales: the
    // image shows the zoomed page at the viewport's size, and labels' rects scale the same way.
    const zoom = browser.fullZoom > 0 ? browser.fullZoom : 1;
    // agent-browser-parity behaviour 9: one element's box with a margin, cut to the viewport
    // (in the page's CSS pixels), so that nothing the checks below do not cover is drawn. The
    // part is scaled to fit as a whole viewport is, so a small element is drawn at the device's
    // pixels rather than shrunk with the page, within a bound on the whole drawing.
    const area = crop
      ? screenshotCrop(crop.rect, { width: box.width / zoom, height: box.height / zoom })
      : null;
    if (crop && !area) return { refused: labelRefusal(crop.label, "off-screen") };
    const fit = area
      ? screenshotCropScale(
          { width: area.width * zoom, height: area.height * zoom },
          box,
          win.devicePixelRatio,
          wide,
        )
      : screenshotScale(box.width, win.devicePixelRatio, box.height, wide);
    const wg = browser.browsingContext?.currentWindowGlobal;
    if (fit === null || !wg) return { refused: SHOT_REFUSALS.unpainted };
    const scale = fit * zoom;
    /** Checked before and again after the drawing: a value typed meanwhile is not sent. */
    const secret = async () => {
      const found = await AgentActors.agentSensitiveShown(browser, FRAME_TIMEOUT_MS);
      if (found === "shown") return SHOT_REFUSALS.sensitive;
      return found === "unchecked" ? SHOT_REFUSALS.unchecked : null;
    };
    // Before any frame is asked about its fields, so that this refusal is the one given and not
    // F21's for a frame without Vimma's actor.
    if (extensionFrameIn(wg.browsingContext)) return { refused: SHOT_REFUSALS.extensionFrame };
    const before = await secret();
    if (before) return { refused: before };
    const scrolled = await within(VimmaActors.scrollPosition(browser), FRAME_TIMEOUT_MS, null);
    // The box is the list's: drawn only while the page is where it was when listed.
    if (crop && (!scrolled || scrolled.x !== crop.scroll.x || scrolled.y !== crop.scroll.y)) {
      return { refused: labelRefusal(crop.label, "moved") };
    }
    await this._beforeDraw?.();
    const bitmap = await within(
      wg.drawSnapshot(null, scale, "white").catch(() => null),
      DRAW_TIMEOUT_MS,
      null,
    );
    if (!bitmap) return { refused: SHOT_REFUSALS.unpainted };
    // A frame that arrived after the first look may be in the image: the contexts under the
    // document that was drawn, and the tab's, in case its page was replaced meanwhile.
    if (extensionFrameIn(wg.browsingContext) || extensionFrameIn(browser.browsingContext)) {
      bitmap.close();
      return { refused: SHOT_REFUSALS.extensionFrame };
    }
    const after = await secret();
    const now = await within(VimmaActors.scrollPosition(browser), FRAME_TIMEOUT_MS, null);
    // The drawing shows the page between the two checks; a scroll between them may have shown
    // what neither check saw.
    const moved = !scrolled || !now || now.x !== scrolled.x || now.y !== scrolled.y;
    const refused =
      after ?? (moved ? SHOT_REFUSALS.scrolled : null) ?? (web() ? null : SHOT_REFUSALS.notWeb);
    if (refused) {
      bitmap.close();
      return { refused };
    }
    // The part's pixels in the drawn viewport, kept inside it: drawSnapshot truncates the
    // scaled size to whole pixels.
    const left = area ? Math.min(Math.round(area.x * scale), bitmap.width - 1) : 0;
    const top = area ? Math.min(Math.round(area.y * scale), bitmap.height - 1) : 0;
    const width = Math.min(
      area ? Math.max(1, Math.round(area.width * scale)) : bitmap.width,
      bitmap.width - left,
      wide,
    );
    const height = Math.min(
      area ? Math.max(1, Math.round(area.height * scale)) : bitmap.height,
      bitmap.height - top,
      AGENT_SCREENSHOT.height,
    );
    const canvas = new win.OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) {
      // No 2D context (out of memory): what a failed draw below threw for, said the same way.
      bitmap.close();
      return { refused: SHOT_REFUSALS.failed };
    }
    ctx.drawImage(bitmap, left, top, width, height, 0, 0, width, height);
    bitmap.close();
    let drawn = 0;
    if (labels) {
      // agent-browser-parity-2 behaviour 20: on a crop, the labels of the elements inside it,
      // at full size.
      const placed =
        crop && area
          ? screenshotLabelsIn(labels, crop, area, scale, { width, height })
          : screenshotLabels(labels, scale, { width, height });
      drawLabels(ctx, placed, crop ? Math.max(scale, 1) : scale, hintColours(win));
      drawn = placed.length;
    }
    // agent-browser-parity-2 behaviour 15: the element's box reaches past its frame's viewport,
    // or past the tab's, so the image is only the part on screen.
    const view = { width: box.width / zoom, height: box.height / zoom };
    const r = crop?.rect;
    const clipped =
      !!crop &&
      (!!crop.clipped ||
        !!(
          r &&
          (r.x < 0 || r.y < 0 || r.x + r.width > view.width || r.y + r.height > view.height)
        ));
    if (save) {
      // A file is a PNG whatever its size (P19): it never passes the reply line, so the base64
      // bound and the JPEG fallback do not apply; its own bound keeps one question's write small.
      const blob = await canvas.convertToBlob({ type: "image/png" });
      if (blob.size > (this._saveMax ?? SCREENSHOT_SAVE_MAX_BYTES)) {
        return { refused: SHOT_REFUSALS.fileTooLarge };
      }
      return { png: new Uint8Array(await blob.arrayBuffer()), width, height, drawn, clipped };
    }
    const image = await encode(canvas, this._base64Max ?? AGENT_SCREENSHOT.base64, full);
    if (!image) return { refused: SHOT_REFUSALS.tooLarge };
    return { ...image, width, height, drawn, clipped };
  },
};
