/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The pop-up blocked bar's answers (y, n, Esc), the pop-up picker's operations and the bar's
// status bar cue (docs/specs/popup-blocked.md), over the selected browser's pop-up blocker
// (toolkit/actors/PopupAndRedirectBlockingParent.sys.mjs) and the bar's own options
// (browser/modules/PopupAndRedirectBlockerObserver.sys.mjs), so Firefox's logic decides what
// allowing or opening does. Chrome-only: VimmaHost runs these from keys and the command line; no
// control command or MCP tool reaches them.

import {
  AGENT_REFUSED,
  NOTHING_BLOCKED,
  parsePopupId,
  popupCue,
  popupItems,
} from "../core/popups.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { setSitePopups } from "./permission-ops.mjs";

import type { PopupItem } from "../core/popups.mjs";
import type { AnyItem } from "../core/picker.mjs";

const lazy = {} as Lazy<"PopupAndRedirectBlockerObserver">;
ChromeUtils.defineESModuleGetters(lazy, {
  PopupAndRedirectBlockerObserver: "resource:///modules/PopupAndRedirectBlockerObserver.sys.mjs",
});

/** The bar's value (PopupAndRedirectBlockerObserver.showBrowserMessage). */
const BAR = "popup-blocked";
const LOCK_PREF = "dom.disable_open_during_load";
const SHOW_PREF = "privacy.popups.showBrowserMessage";

/**
 * What the picker last listed, per window: the browser it read, its page's principal and
 * Firefox's own records, which a row's id indexes. The picker closes when the tab changes but not
 * when the page navigates, so a row runs only while the principal is the one listed.
 */
const listed: WeakMap<
  BrowserWindow,
  {
    browser: MozBrowser;
    principal: nsIPrincipal;
    popups: BlockedPopup[];
    redirect: BlockedRedirect | null;
  }
> = new WeakMap();

/** The permission manager, which types/firefox.d.ts does not describe. */
const perms = () => Services.perms;

/**
 * Whether `dom.disable_open_during_load` is locked (enterprise policy): Firefox's options menu
 * then hides "Allow pop-ups for <site>" and toggleAllowPopupsForSite does nothing, so no Vimma
 * path changes the site's pop-up permission either.
 */
export const popupLocked = () => Services.prefs.prefIsLocked(LOCK_PREF);

const gBrowserOf = (win: BrowserWindow) => win.gBrowser;

/**
 * Whether the selected tab is in the agent workspace, whose pages get no permissions
 * (docs/security/12-agents-mcp.md M10).
 */
export function inAgentTab(win: BrowserWindow) {
  return WorkspaceStore.isAgentContainer(gBrowserOf(win)?.selectedTab?.userContextId);
}

/**
 * The site's own pop-up permission, if it has one. Read exactly: SitePermissions reports a site
 * without one as blocked, Firefox's default for pop-ups.
 */
function sitePermission(browser: MozBrowser): "allow" | "block" | null {
  const principal = browser?.contentPrincipal;
  if (!principal?.isContentPrincipal) return null;
  const action = perms().testExactPermissionFromPrincipal(principal, "popup");
  if (action === perms().ALLOW_ACTION) return "allow";
  return action === perms().DENY_ACTION ? "block" : null;
}

/**
 * Allows the site's pop-ups without the bar, as the bar's allow does: the permission, then what
 * was blocked opens. The bar's own path (toggleAllowPopupsForSite) needs the bar to remove.
 */
function allowSite(browser: MozBrowser) {
  if (!setSitePopups(browser, "allow")) return;
  const blocker = browser.popupAndRedirectBlocker;
  blocker
    ?.unblockAllPopups()
    .then(() => blocker.unblockFirstRedirect())
    .catch((e: unknown) => console.error("vimma: pop-ups", e));
}

/**
 * The host the allow row names, as Firefox's options menu names it (onPopupShowing): the
 * address's display host, else the address itself (about: pages). Firefox's menu means to
 * prefer the principal's but reads `browser.isContentPrincipal`, which a <browser> does not
 * have (PopupAndRedirectBlockerObserver.sys.mjs), so it always names the address; so does this.
 */
function siteOf(browser: MozBrowser) {
  const uri = browser.currentURI;
  try {
    return uri?.asciiHost ? uri.displayHost : (uri?.spec ?? "");
  } catch {
    return uri?.spec ?? "";
  }
}

/**
 * The picker's rows for the selected page, read from its pop-up blocker. Empty when nothing is
 * blocked or the tab is the agent workspace's.
 */
export async function popupPickerItems(win: BrowserWindow): Promise<PopupItem[]> {
  listed.delete(win);
  if (inAgentTab(win)) return [];
  const browser = gBrowserOf(win)?.selectedBrowser;
  const blocker = browser?.popupAndRedirectBlocker;
  if (!blocker) return [];
  const principal = browser.contentPrincipal;
  const [popups, redirect] = await Promise.all([
    blocker.getBlockedPopups(),
    blocker.getBlockedRedirect(),
  ]);
  // The page navigated while Firefox answered: these records are no longer its own.
  if (!principal || !browser.contentPrincipal?.equals(principal)) return [];
  listed.set(win, { browser, principal, popups, redirect });
  return popupItems({
    site: siteOf(browser),
    // The content process's answers: each shown as text, as a template string would.
    popups: popups.map((p) => String(p.popupWindowURISpec)),
    redirect: redirect?.redirectURISpec == null ? null : String(redirect.redirectURISpec),
    allowLocked: popupLocked(),
    showMessage: Services.prefs.getBoolPref(SHOW_PREF, true),
    permission: sitePermission(browser),
  });
}

/**
 * Why the picker does not open on this page, or null when it has rows to show.
 * @param items  the rows popupPickerItems gave
 */
export function popupRefusal(win: BrowserWindow, items: readonly AnyItem[]): string | null {
  if (inAgentTab(win)) return AGENT_REFUSED;
  return items.length ? null : NOTHING_BLOCKED;
}

/**
 * Runs the row's bar action on the page it was listed for, and nothing once the tab or its page's
 * principal changed (a navigation under the open picker must not land Allow on another site) or
 * in the agent workspace. The observer's methods read only the event's window, so a stand-in
 * event runs them exactly as the bar's menu does.
 */
export function runPopupRow(win: BrowserWindow, id: string) {
  const op = parsePopupId(id);
  const snapshot = listed.get(win);
  listed.delete(win);
  const gBrowser = gBrowserOf(win);
  if (
    !op ||
    !snapshot ||
    snapshot.browser !== gBrowser?.selectedBrowser ||
    !snapshot.browser.contentPrincipal?.equals(snapshot.principal) ||
    inAgentTab(win)
  ) {
    return;
  }
  const observer = lazy.PopupAndRedirectBlockerObserver;
  const event = { originalTarget: { documentGlobal: win } };
  const blocker = snapshot.browser.popupAndRedirectBlocker;
  switch (op.op) {
    case "allow":
      if (popupBar(win)) answerPopupBar(win, "allow");
      else allowSite(snapshot.browser);
      break;
    case "block":
    case "reset":
      // The site permissions picker's writer (`:site`), so both pickers store the same block.
      setSitePopups(snapshot.browser, op.op);
      break;
    case "popup": {
      const p = snapshot.popups[op.index];
      if (p) blocker.unblockPopup(p.browsingContext, p.innerWindowId, p.reportIndex);
      break;
    }
    case "redirect": {
      const r = snapshot.redirect;
      if (r) blocker.unblockRedirect(r.browsingContext, r.innerWindowId, r.redirectURISpec);
      break;
    }
    case "hide":
      observer.dontShowMessage(event);
      break;
    case "settings":
      observer.editPopupSettings(event);
      break;
  }
}

/**
 * The selected browser's pop-up blocked bar, or null (each split pane has its own notification
 * box; the focused pane's browser is the selected one).
 */
export function popupBar(win: BrowserWindow): MozNotificationMessage | null {
  const gBrowser = gBrowserOf(win);
  const box = gBrowser?.readNotificationBox?.(gBrowser.selectedBrowser);
  return box?.getNotificationWithValue(BAR) ?? null;
}

/**
 * The selected browser's notification bar the keys answer, or null: its pop-up blocked bar,
 * else the one shown last, on top of the others (the box's `currentNotification`), such as
 * a private window's "Site looks broken? Reload" (docs/specs/notification-bars.md).
 */
export function pageBar(win: BrowserWindow): MozNotificationMessage | null {
  const gBrowser = gBrowserOf(win);
  const box = gBrowser?.readNotificationBox?.(gBrowser.selectedBrowser);
  const bar = box?.getNotificationWithValue(BAR) ?? box?.currentNotification ?? null;
  return bar?.isConnected ? bar : null;
}

/**
 * Whether `bar` is the pop-up blocked bar, with keys of its own (popupBarKey).
 */
export const isPopupBar = (bar: MozNotificationMessage) => bar.getAttribute("value") === BAR;

/**
 * Answers the selected page's bar as its own controls do. `allow` is the options menu's "Allow
 * pop-ups for <site>", which also opens what was blocked and closes the bar. `block` records the
 * block in the site's permission, then closes the bar; it is written as the pickers' block rows
 * write it (setSitePopups), so `:popups` and `:site` can undo it. `close` is the bar's close
 * button: no permission changes, and Firefox does not show the bar again for this page.
 */
export function answerPopupBar(win: BrowserWindow, kind: "allow" | "block" | "close") {
  const bar = popupBar(win);
  if (!bar || inAgentTab(win)) return;
  if (kind === "allow") {
    lazy.PopupAndRedirectBlockerObserver.toggleAllowPopupsForSite({
      originalTarget: { documentGlobal: win },
    }).catch((e: unknown) => console.error("vimma: pop-ups", e));
    return;
  }
  if (kind === "block") setSitePopups(gBrowserOf(win).selectedBrowser, "block");
  bar.dismiss();
}

/**
 * The status bar's cue for the selected page: the bar's, or the way to undo a block.
 * @param hint  the bar's keys line once armed (PromptKeys.popupHint)
 */
export function popupStatus(win: BrowserWindow, hint: string | null): string | null {
  return popupCue({
    bar: !!popupBar(win),
    hint,
    siteBlocked: sitePermission(gBrowserOf(win)?.selectedBrowser) === "block",
    agent: inAgentTab(win),
  });
}
