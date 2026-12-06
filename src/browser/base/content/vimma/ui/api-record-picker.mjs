/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The picker of a seen list's operations (docs/specs/recorded-apis.md behaviour 20, decisions 8
// and 20), drawn in `:api`'s dialog in place of the seen list's view: a row a seen operation,
// with its mark, its id and whether it reads or writes, and the selected row's method, path
// template and field names under it. What the keys do is core api-list.mjs (pickKey); this module
// only draws a PickState, as text, never markup: every id, path and name came from a page's
// requests.

import { pickLines } from "../core/api-list.mjs";

/** @import { PickState } from "../core/api-list.mjs" */

const HTML_NS = "http://www.w3.org/1999/xhtml";

/** The hint of a seen list's view: `p` opens the picker; the keys of a service do not apply. */
export const SEEN_VIEW_HINT =
  "j/k scroll · p pick operations to keep · l log · y name · Esc or q back to the list";

/**
 * The picker's hint (decision 65): `j` and `k` move as in the list and the view, and Enter keeps.
 * `r` is named by what it does for the user, a search that runs without a question.
 */
export const PICK_HINT =
  "j/k move · space mark · r no question for a search · Enter keep · Esc back";

export class ApiRecordPick {
  /**
   * @param {BrowserWindow} win
   * @param {HTMLDialogElement} dialog  `:api`'s, whose header stays above the rows
   */
  constructor(win, dialog) {
    this.win = win;
    this.dialog = dialog;
    /** @type {HTMLElement | null} */
    this.list = null;
  }

  get isShown() {
    return !!this.list && !this.list.hidden;
  }

  /**
   * Draws `state` and brings its selected row into view. Returns the title, for the dialog's
   * heading.
   * @param {PickState} state
   * @returns {string}
   */
  show(state) {
    const doc = this.win.document;
    /** @param {string} tag @param {string} className @param {string} [text] */
    const el = (tag, className, text = "") => {
      const node = /** @type {HTMLElement} */ (doc.createElementNS(HTML_NS, tag));
      node.className = className;
      node.textContent = text;
      return node;
    };
    let list = this.list;
    if (!list) {
      list = el("ul", "vimma-api-pick");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-multiselectable", "true");
      // Focusable by script only: keys reach the picker through VimmaHost, not Tab.
      list.tabIndex = -1;
      this.dialog.append(list);
      this.list = list;
    }
    const { title, rows } = pickLines(state);
    list.setAttribute("aria-label", title);
    /** @type {HTMLElement | null} */
    let selected = null;
    list.replaceChildren(
      ...rows.map((r, i) => {
        const li = el("li", `vimma-picker-row${r.problem ? " vimma-picker-problem" : ""}`);
        li.id = `vimma-api-pick-${i}`;
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", String(r.selected));
        // The mark, said to a screen reader as a checked option.
        li.setAttribute("aria-checked", String(r.marked));
        li.append(
          el("span", "vimma-picker-index", r.marked ? "✓" : ""),
          el("span", "vimma-picker-title", r.text),
          el("span", "vimma-picker-host", r.kind),
        );
        if (r.detail !== null) li.append(el("span", "vimma-api-pick-detail", r.detail));
        if (r.selected) selected = li;
        return li;
      }),
    );
    if (selected) {
      list.setAttribute("aria-activedescendant", /** @type {HTMLElement} */ (selected).id);
      /** @type {HTMLElement} */ (selected).scrollIntoView({ block: "nearest" });
    } else list.removeAttribute("aria-activedescendant");
    list.hidden = false;
    list.focus();
    return title;
  }

  /** Hides the rows and empties them, so they are not rows of the dialog beside the list's. */
  hide() {
    if (!this.list) return;
    this.list.hidden = true;
    this.list.replaceChildren();
  }
}
