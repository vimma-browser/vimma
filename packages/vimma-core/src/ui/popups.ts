/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pop-up picker (`:popups`) and the bar's status bar cue
 * (docs/specs/popup-blocked.md): the rows of Firefox's "pop-up blocked" bar options menu
 * (PopupAndRedirectBlockerObserver.sys.mjs onPopupShowing) and the action each row runs. The host
 * reads the selected browser's popupAndRedirectBlocker into BlockedPopups; nothing here knows
 * Firefox.
 */

/** What the host reads for the selected page. */
export type BlockedPopups = {
  /** the host the allow row names (Firefox's uriHost) */
  site: string;
  /** each blocked pop-up's URL, in Firefox's report order */
  popups: readonly string[];
  /** the blocked redirect's URL, or null when there is none */
  redirect: string | null;
  /** `dom.disable_open_during_load` is locked: Firefox hides allow */
  allowLocked: boolean;
  /** `privacy.popups.showBrowserMessage`: the bar is on */
  showMessage: boolean;
  /** the site's own pop-up permission, when it has one */
  permission: "allow" | "block" | null;
};
export type PopupItem = {
  kind: "popup";
  /** `allow`, `block`, `reset`, `popup:<n>`, `redirect`, `hide` or `settings` */
  popupId: string;
  display: string;
  /** the row's right-hand cell */
  detail: string;
  /** never */
  active: boolean;
};
type BarOp = "allow" | "block" | "reset" | "redirect" | "hide" | "settings";
export type PopupOp = { op: BarOp } | { op: "popup"; index: number };

export const NOTHING_BLOCKED = "no pop-ups blocked on this page";
export const AGENT_REFUSED = "pop-ups stay blocked in the agent workspace";

const row = (popupId: string, display: string, detail: string): PopupItem =>
  Object.freeze({ kind: "popup", popupId, display, detail, active: false });

/**
 * The rows for the site's own permission. A site blocked with `n` can be allowed again or reset
 * to Firefox's default, an allowed one blocked, so a mistaken answer is undone here rather than in
 * Firefox's settings. A locked `dom.disable_open_during_load` leaves the permission alone, as
 * Firefox's Page Info does.
 */
function siteRows(b: BlockedPopups): PopupItem[] {
  if (b.allowLocked) return [];
  const detail = b.popups.length > 0 || b.redirect ? "opens them all" : "this site";
  if (b.permission === "allow") return [row("block", `Block pop-ups for ${b.site}`, "this site")];
  const allow = row("allow", `Allow pop-ups for ${b.site}`, detail);
  if (b.permission !== "block") return [allow];
  return [allow, row("reset", `Reset pop-ups for ${b.site} to default`, "this site")];
}

/**
 * The picker's rows, in the order of Firefox's options menu, after the site's permission rows.
 * None when nothing is blocked and the site has no permission of its own.
 */
export function popupItems(b: BlockedPopups): PopupItem[] {
  const blocked = b.popups.length > 0 || !!b.redirect;
  if (!blocked && !b.permission) return [];
  return [
    ...siteRows(b),
    ...(b.redirect ? [row("redirect", `Go to ${b.redirect}`, "blocked redirect")] : []),
    ...b.popups.map((url, i) => row(`popup:${i}`, `Open ${url}`, "pop-up")),
    ...(b.showMessage && blocked
      ? [row("hide", "Don't show this message when pop-ups are blocked", "every site")]
      : []),
    row("settings", "Pop-up settings", "about:preferences"),
  ];
}

/** The bar action a row's id stands for, or null. */
export function parsePopupId(id: string): PopupOp | null {
  if (["allow", "block", "reset", "redirect", "hide", "settings"].includes(id)) {
    return { op: id as BarOp };
  }
  const m = /^popup:(\d+)$/.exec(id);
  return m ? { op: "popup", index: Number(m[1]) } : null;
}

type PopupCueState = { bar: boolean; hint: string | null; siteBlocked?: boolean; agent?: boolean };

/**
 * The status bar's cue. While the selected page has the bar: the bar's keys once they count
 * (popupBarHint), none before, and none in the agent workspace, where nothing answers the bar.
 * Without the bar, on a site blocked with `n`: the way to undo it. Else none.
 */
export function popupCue({ bar, hint, siteBlocked = false, agent = false }: PopupCueState) {
  if (bar) return !agent && hint ? `${BAR_CUE}${hint}` : "pop-up blocked";
  return siteBlocked && !agent ? "pop-ups blocked · :popups to allow" : null;
}

/** The cue while the bar's keys count: what popupCue puts before them. */
const BAR_CUE = "pop-up blocked · ";

/**
 * Whether the cue holds the hidden status bar (docs/specs/statusbar-hide.md behaviour 7): while
 * the pop-up bar's keys count, because the bar is where they are learned; the cue without them
 * only shows it briefly.
 */
export function popupCueHolds(cue: string) {
  return cue.startsWith(BAR_CUE);
}
