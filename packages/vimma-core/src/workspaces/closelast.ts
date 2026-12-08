/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `[tabs] close_last` (docs/specs/close-last-tab.md): what a user close of a window's last tab
 * does, from the setting and what else is open. The host closes the tab first and then carries
 * out the outcome (decision 3), so every rule here is about what happens after the close.
 */

import type { WorkspaceItem } from "../ui/picker.mjs";

export type CloseLast = "picker" | "new_tab" | "ask" | "quit" | "keep";

/** The values `close_last` takes (behaviour 1), in the order the docs list them. */
export const CLOSE_LAST_VALUES = Object.freeze<CloseLast[]>([
  "picker",
  "new_tab",
  "ask",
  "quit",
  "keep",
]);
/** Decision 2. */
export const CLOSE_LAST_DEFAULT: CloseLast = "picker";

/** The notice of a refused close (behaviour 7, decision 8). */
export const KEEP_TEXT = "last tab: not closed";
/** The picker's heading (behaviour 3). */
export const LAST_TAB_TITLE = "last tab closed";
/** The id of the picker's last row, which quits Vimma or closes the window. */
export const CLOSE_LAST_QUIT_ID = "vimma-close-last-quit";

/** What is open besides the closing tab, read before it closes. */
export type CloseLastWindow = {
  /** the window is the private workspace's */
  inPrivate: boolean;
  /** open tabs of the window's other workspaces, the agent workspace's included (a normal window) */
  otherTabs: number;
  /** how many of the window's other workspaces have tabs */
  otherWorkspaces: number;
  /** tabs of the private workspace, 0 when it is closed */
  privateTabs: number;
  /** no other normal window is open */
  lastNormalWindow: boolean;
  /** in a private window: other private windows' tabs */
  otherPrivateTabs: number;
};

/**
 * `privateQuestion`: what the picker's `quit Vimma` row asks first, when private tabs would be
 * discarded (decision 7).
 */
export type CloseLastOutcome =
  | { kind: "new_tab" }
  | { kind: "keep" }
  | { kind: "quit" }
  | { kind: "close_window" }
  | { kind: "close_private" }
  | { kind: "picker"; quitRow: "quit Vimma" | "close this window"; privateQuestion: string | null }
  | { kind: "ask"; question: string }
  | { kind: "ask_close_window"; question: string };

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** `14 tabs in 3 other workspaces`. */
const othersText = (tabs: number, workspaces: number) =>
  `${count(tabs, "tab", "tabs")} in ${count(workspaces, "other workspace", "other workspaces")}`;

/**
 * Behaviour 5's question before a quit: the other workspaces' tabs come back, private tabs are
 * discarded; either part is left out when it counts nothing.
 */
export function quitQuestion({
  otherTabs,
  otherWorkspaces,
  privateTabs,
}: {
  otherTabs: number;
  otherWorkspaces: number;
  privateTabs: number;
}) {
  const parts = [];
  if (otherTabs > 0) {
    const verb = otherTabs === 1 ? "comes" : "come";
    parts.push(`${othersText(otherTabs, otherWorkspaces)} ${verb} back at the next start`);
  }
  if (privateTabs > 0) {
    const verb = privateTabs === 1 ? "is" : "are";
    parts.push(`${count(privateTabs, "private tab", "private tabs")} ${verb} discarded`);
  }
  return `quit Vimma? ${parts.join("; ")} y/N`;
}

/**
 * Behaviour 5's question before closing a window that is not the last normal one.
 */
export function closeWindowQuestion({
  otherTabs,
  otherWorkspaces,
}: {
  otherTabs: number;
  otherWorkspaces: number;
}) {
  const verb = otherTabs === 1 ? "goes" : "go";
  return (
    `close this window? ${othersText(otherTabs, otherWorkspaces)} ${verb} to the recently ` +
    "closed windows y/N"
  );
}

/**
 * What a user close of the last tab of a window does (behaviours 2 to 7 and 11). A value that
 * would quit closes only the window unless it is the last normal one (decision 9); private tabs
 * count as the window's other tabs only in the last normal window, the only one whose close
 * discards them.
 */
export function closeLastOutcome(setting: CloseLast, w: CloseLastWindow): CloseLastOutcome {
  if (setting === "keep") return { kind: "keep" };
  if (setting === "new_tab") return { kind: "new_tab" };
  if (w.inPrivate) {
    // Decision 10: the private workspace closes, not Vimma; its other windows keep it open.
    return w.otherPrivateTabs > 0 ? { kind: "close_window" } : { kind: "close_private" };
  }
  const last = w.lastNormalWindow;
  const privateTabs = last ? w.privateTabs : 0;
  const hasOthers = w.otherTabs > 0 || privateTabs > 0;
  const ending: CloseLastOutcome = last ? { kind: "quit" } : { kind: "close_window" };
  const asked = { otherTabs: w.otherTabs, otherWorkspaces: w.otherWorkspaces, privateTabs };
  switch (setting) {
    case "picker":
      if (!hasOthers) return ending;
      return {
        kind: "picker",
        quitRow: last ? "quit Vimma" : "close this window",
        privateQuestion: privateTabs ? quitQuestion({ ...asked, otherTabs: 0 }) : null,
      };
    case "ask":
      if (!last) {
        return w.otherTabs > 0
          ? { kind: "ask_close_window", question: closeWindowQuestion(asked) }
          : ending;
      }
      return hasOthers ? { kind: "ask", question: quitQuestion(asked) } : ending;
    case "quit":
      // Only private tabs, which cannot come back, are asked about (decision 7).
      return privateTabs ? { kind: "ask", question: quitQuestion(asked) } : ending;
    default:
      // A value the config check let through would otherwise quit: keep today's new tab.
      return { kind: "new_tab" };
  }
}

/**
 * The picker's rows after the last tab closed (behaviour 3, decision 4): the window's other
 * workspaces that have tabs, in workspace order, none marked current; the private row when it
 * is among the window's other tabs; and the row that quits or closes the window.
 * @param items the window's workspace rows (`prefix+w`'s)
 */
export function lastTabRows(
  items: readonly WorkspaceItem[],
  {
    closedWorkspaceId,
    quitRow,
    privateRow,
  }: { closedWorkspaceId: string | null; quitRow: string; privateRow?: WorkspaceItem },
): WorkspaceItem[] {
  const rows: WorkspaceItem[] = items
    .filter((i) => i.workspaceId !== closedWorkspaceId && i.tabCount > 0)
    .map((i) => Object.freeze({ ...i, active: false }));
  if (privateRow) rows.push(Object.freeze({ ...privateRow, active: false }));
  rows.push(
    Object.freeze({
      kind: "workspace",
      workspaceId: CLOSE_LAST_QUIT_ID,
      workspaceName: quitRow,
      workspaceIndex: 0,
      tabCount: 0,
      foreignCount: 0,
      display: quitRow,
      active: false,
      // Rendered as the private row is: no index, no count.
      countText: "",
    }),
  );
  return rows;
}
