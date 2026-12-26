/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The scroll keys of Vimma's read-only text surfaces: `:mcp request`'s view (request-view.mts)
// and the bindings overlay (help-overlay.mts, issue #2517). One table, so the two never drift.

/** One line's scroll at the default 13px text, in CSS pixels, where the line height is `normal`. */
const LINE_PX = 20;
const LINE_FONT_PX = 13;

/**
 * Scroll `el` for a key: j and k (or the arrows) a line, space and ctrl+d or ctrl+u (or the page
 * keys) a page, g and G (or home and end) the ends; `gg` is g twice.
 * @param key  as formatKey writes it
 * @returns whether the key is one of these
 */
export function scrollKey(win: BrowserWindow, el: HTMLElement, key: string): boolean {
  // A line of the text at the size in force (`[theme] font_size`, ui-font-size decision 14): its
  // line height, or 20px in proportion where that is `normal`.
  const style = win.getComputedStyle(el);
  const line =
    parseFloat(style.lineHeight) ||
    (parseFloat(style.fontSize) * LINE_PX) / LINE_FONT_PX ||
    LINE_PX;
  const page = Math.max(line, el.clientHeight - line);
  switch (key) {
    case "j":
    case "down":
      el.scrollTop += line;
      return true;
    case "k":
    case "up":
      el.scrollTop -= line;
      return true;
    case "space":
    case "ctrl+d":
    case "pagedown":
      el.scrollTop += page;
      return true;
    case "ctrl+u":
    case "pageup":
      el.scrollTop -= page;
      return true;
    case "g":
    case "home":
      el.scrollTop = 0;
      return true;
    case "G":
    case "shift+g":
    case "end":
      el.scrollTop = el.scrollHeight;
      return true;
    default:
      return false;
  }
}
