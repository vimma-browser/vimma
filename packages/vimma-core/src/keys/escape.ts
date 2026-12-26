/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What Esc does, as a pure function of the mode and what is pending.
 * See docs/specs/m1-core-logic.md § Esc.
 */
import { isMode } from "./modes.ts";

import type { Mode } from "./modes.ts";

export type EscapeResult =
  | { kind: "pass" }
  | { kind: "cancel"; mode: Mode }
  | {
      kind: "action";
      action: { id: string };
      mode: Mode;
      blur?: true;
      collapseSelection?: true;
      afterPage?: true;
    };

/** Per mode: the action Esc runs, and whether it returns to the mode an overlay came from. */
const EXITS: Record<Exclude<Mode, "normal">, { id: string; back?: true; extra?: object }> = {
  insert: { id: "mode.normal", extra: { blur: true } },
  visual: { id: "mode.normal", extra: { collapseSelection: true } },
  command: { id: "command.cancel" },
  hint: { id: "hint.cancel" },
  // Leaves a focused text block with nothing selected (docs/specs/element-focus.md decision 7).
  element: { id: "mode.normal" },
  help: { id: "help.close", back: true },
  panel: { id: "panel.close", back: true },
  resize: { id: "pane.resize_exit", back: true },
  index: { id: "index.close", back: true },
};

interface EscapeState {
  mode: Mode;
  pending?: boolean;
  previous?: Mode;
  hovering?: boolean;
}

/**
 * @param state
 *   `pending`: a prefix, key sequence or count is pending; `previous`: the mode an overlay
 *   (help, panel, resize) was opened from; `hovering`: the selected tab holds a hover
 *   (docs/specs/hover.md decision 5)
 */
export function resolveEscape({
  mode,
  pending = false,
  previous = "normal",
  hovering = false,
}: EscapeState): EscapeResult {
  for (const m of [mode, previous]) if (!isMode(m)) throw new Error(`unknown mode "${m}"`);
  if (pending) return Object.freeze({ kind: "cancel", mode });
  // Firefox's stop, once the page has had Esc and left it alone (docs/specs/firefox-keys.md
  // decisions 6 and 7). The blur takes away the focus a Tab or a click left on a link or button,
  // and its ring, as Esc in insert takes it out of a field (m1-core-logic.md, § Esc).
  // A held hover ends first, and the next Esc stops the page (docs/specs/hover.md decision 5).
  if (mode === "normal") {
    return Object.freeze({
      kind: "action",
      action: Object.freeze({ id: hovering ? "hover.release" : "page.stop" }),
      mode,
      afterPage: true,
      blur: true,
    });
  }
  const exit = EXITS[mode];
  return Object.freeze({
    kind: "action",
    action: Object.freeze({ id: exit.id }),
    mode: exit.back ? previous : "normal",
    ...exit.extra,
  });
}
