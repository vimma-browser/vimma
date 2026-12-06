/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The login key, `login.fill` and `:login` (docs/specs/keyboard-logins.md behaviours 1 to 8): one
// key fills the page's login form from Firefox's saved logins or from a password manager add-on,
// which it runs through the extension layer (host/addon-ops.mjs). Chrome-only: VimmaHost runs it
// from the user's key and command line, never from a page or an agent (behaviour 14).
//
// A password manager add-on (behaviours 2 and 4 to 8, decisions 7, 15 and 20): core's table
// (page/logins.mjs) turns `[passwords] manager` into a target, and runAddonTarget runs it with
// the layer's checks, as every other user of the layer does; this module runs no extension
// itself. A command the add-on does not declare opens its popup (`missing: "popup"`).
//
// Firefox's saved logins (behaviour 3, decisions 3, 4 and 16): the child in each frame finds the
// login field as Firefox's login manager does (actors/login-field.mjs); this side counts the
// logins of that frame's site (siteOrigins), from the origin of its principal, and asks the child
// to focus the field and open Firefox's own list. The logins stay in Firefox's code: Vimma counts
// them and never reads one, and logs nothing of a field, a user name or an origin.
//
// The manager's list in the page (behaviour 18, decision 24): when the manager the key resolves to
// has drawn its list as a frame of its own under the focused field, the key labels that list's
// entries instead of running the manager, so the user picks a login with a label while focus
// stays in the field, which a manager such as Proton Pass needs to keep its list open. The frame
// is the manager's by its document's principal, read here (isEmbeddedExtensionFrame); that it
// is under the field is read from rectangles the page's process reports, checked in core
// (parseLoginListReply, isLoginList). A press goes through the frame's own hints actor, as `f`
// does there; the manager is not run.

import { HINT_TOP_TIMEOUT_MS } from "../core/hints.mjs";
import {
  NO_LOGIN_FIELD,
  SAVED_LOGINS_OFF,
  isLoginList,
  noSavedLoginText,
  parseLoginFieldReply,
  parseLoginListReply,
  resolveLoginManager,
} from "../core/logins.mjs";
import { actorFor } from "../actors/actor-for.mjs";
import { isEmbeddedExtensionFrame } from "../actors/extension-frame.mjs";
import { Passwords, SAVE_PREF } from "../services/Passwords.sys.mjs";
import { enabledAddonIds, runAddonTarget } from "./addon-ops.mjs";

/** @import { WindowState } from "./VimmaHost.sys.mjs" */
/** @import { LoginListRect } from "../core/logins.mjs" */

const { clearTimeout, setTimeout } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs",
);

const lazy = /** @type {Lazy<"LoginHelper">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  LoginHelper: "resource://gre/modules/LoginHelper.sys.mjs",
});

/**
 * How long the key waits for each frame's answer, in ms: as long as hints wait for the top frame,
 * for the same reason, since the key has nothing to show until it knows which frame holds the
 * field. Not hint collection's 150 ms for a subframe: a frame of another site answers from a
 * process of its own, which a busy machine can keep past that, and the key would then say there
 * is no login field on a page with one.
 */
export const LOGIN_FRAME_WAIT_MS = HINT_TOP_TIMEOUT_MS;
/**
 * How long the key waits for Firefox's list to show before it stops waiting to select the first
 * login: the list waits for a primary password the user is typing.
 */
const LIST_WAIT_MS = 60_000;
/** The first row of Firefox's list on a page that is not secure (LoginAutoComplete.sys.mjs). */
const INSECURE_ROW = "insecureWarning";
/** A saved login's row of Firefox's list; its other rows are actions (LoginAutoComplete.sys.mjs). */
const LOGIN_ROW = "loginWithOrigin";

/**
/**
 * The login key's insert mode in its tab, taken at the key (VimmaHost's `loginInsertLater`):
 * `escaped` says whether the user pressed Esc there since the key; `enter`, once the login field
 * has focus, puts the tab in insert mode as `gi` does, or after such an Esc takes that focus away
 * again, and returns whether it entered.
 * @typedef {{ escaped: () => boolean, enter: () => boolean }} LoginInsert
 */

/**
 * `login.fill`. Resolves to the notice's text, or null.
 * @param {WindowState} s
 * @param {{ insert: LoginInsert | null,
 *   labelList: (browser: MozBrowser, frames: LoginListFrames) => Promise<boolean> }} options
 *   `insert` is the key's insert mode in the selected tab, null with no tab;
 *   `labelList` labels the targets of these extension frames only, each while it still shows
 *   the document that was checked, and resolves false when it labelled nothing
 * @returns {Promise<string | null>}
 */
export async function fillLogin(s, { insert, labelList }) {
  const { win } = s;
  // The tab of the key, before the add-ons are read.
  const tab = win.gBrowser.selectedTab;
  const setting = Passwords.loginManager();
  // Only "auto" chooses among the installed add-ons, so only it reads them.
  const choice = resolveLoginManager(
    setting,
    setting.manager === "auto" ? await enabledAddonIds() : [],
  );
  if (choice.kind === "refuse") return choice.text;
  if (choice.kind === "addon") {
    // The manager's list under the focused field gets labels instead (behaviour 18), also for a
    // manager with a fill command: the user is looking at the list, and may want another login
    // than the command would fill.
    const browser = win.gBrowser.selectedBrowser;
    const frames =
      win.gBrowser.selectedTab === tab ? await findLoginList(browser, choice.target.id) : null;
    if (frames?.size && win.gBrowser.selectedTab === tab && (await labelList(browser, frames))) {
      return null;
    }
    return runAddonTarget(win, choice.target, { missing: "popup", label: choice.label, tab });
  }
  // The user moved on while the add-ons were read: the key was for the tab they left. The same
  // words as the layer's (runAddonTarget), whichever store the key was for.
  if (win.gBrowser.selectedTab !== tab) return "the tab changed: press the key again";
  if (!insert) return null;
  return fillSavedLogin(win, insert);
}

/**
 * The saved-login path of the key (docs/specs/keyboard-logins.md behaviour 3). Each refusal
 * leaves focus and mode as they were.
 * @param {BrowserWindow} win
 * @param {LoginInsert} insert  the selected tab's
 * @returns {Promise<string | null>}
 */
async function fillSavedLogin(win, insert) {
  if (!Services.prefs.getBoolPref(SAVE_PREF, true)) return SAVED_LOGINS_OFF;
  const browser = win.gBrowser.selectedBrowser;
  const found = await findLoginFrame(browser);
  if (!found) return NO_LOGIN_FIELD;
  const { bc, wg, origin } = found;
  let count = 1;
  try {
    // A count reads no login and asks for no primary password (browser_vimma_login_fill.js).
    const counts = await Promise.all(
      // "" for the realm as well: Firefox's list offers a site's HTTP-auth logins too
      // (LoginManagerParent.searchAndDedupeLogins with ignoreActionAndRealm).
      siteOrigins(origin).map((o) => Services.logins.countLoginsAsync(o, "", "")),
    );
    count = counts.reduce((/** @type {number} */ a, /** @type {number} */ b) => a + b, 0);
  } catch {
    // Storage that cannot count: Firefox's list says what it has.
  }
  if (count === 0) return noSavedLoginText(hostOf(wg.documentPrincipal) || origin);
  // The user moved on while the frames answered or the count ran: another tab, or another page
  // in this frame.
  if (win.gBrowser.selectedBrowser !== browser || bc.currentWindowGlobal !== wg) return null;
  // An Esc pressed after the key, while the frames answered or the count ran, is the last word:
  // the field is not focused (insert-focus decision 38).
  if (insert.escaped()) return null;
  const select = selectFirstLogin(win, browser, wg);
  let focused = false;
  try {
    focused = (await actorFor(bc)?.sendQuery("Vimma:LoginOpen")) === true;
  } catch {
    // The frame navigated or its process went away.
  }
  if (!focused) {
    select.cancel();
    return NO_LOGIN_FIELD;
  }
  // A content process that answered late, after the user moved on, gets no insert mode.
  if (win.gBrowser.selectedBrowser !== browser || bc.currentWindowGlobal !== wg) {
    select.cancel();
    return null;
  }
  // An Esc pressed while the field took focus took it away again.
  if (!insert.enter()) {
    select.cancel();
    return null;
  }
  select.listShownAlready();
  return null;
}

/**
 * The frames of a manager's list, by browsing context id, each with the document that was
 * checked: a frame that shows another document by the time it is asked for its targets (the
 * page pointed the same frame elsewhere) is not labelled.
 * @typedef {ReadonlyMap<number, WindowGlobalParent>} LoginListFrames
 */

/**
 * `Vimma:LoginList` to `bc`'s document, checked: null when it does not answer in
 * LOGIN_FRAME_WAIT_MS, navigates, or sends anything but rectangles.
 * @param {CanonicalBrowsingContext} bc
 * @param {{ field: boolean, frames: number[] }} data
 */
async function askLoginList(bc, data) {
  const wg = bc.currentWindowGlobal;
  const actor = actorFor(bc);
  if (!wg || !actor) return null;
  /** @type {number | undefined} */
  let timer;
  try {
    /** @type {Promise<null>} */
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, LOGIN_FRAME_WAIT_MS, null);
    });
    const reply = parseLoginListReply(
      await Promise.race([actor.sendQuery("Vimma:LoginList", data), late]),
    );
    if (!reply || bc.currentWindowGlobal !== wg) return null;
    // Only the frames asked about count; a field only when asked for.
    const asked = new Set(data.frames);
    return {
      field: data.field ? reply.field : null,
      frames: reply.frames.filter((f) => asked.has(f.id)),
    };
  } catch {
    return null; // the frame navigated or its process went away
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The frames of add-on `addonId` that are the list it draws for the focused field of
 * `browser`'s page (behaviour 18, decision 24), as browsing context ids: frames of that add-on
 * embedded in the page (isEmbeddedExtensionFrame, read from each frame's principal), in the
 * field's document or in a document around it (Proton Pass draws a framed field's list in the
 * top document), drawn, and under or over the field (core isLoginList). Empty when focus is on
 * no text field of the page, or no such frame is drawn. The field's rectangle is carried up
 * from its document to each document around it by the rectangle of the frame it is in, as
 * those documents report it. CSS transforms and zoom on the frames between are not applied:
 * a list misjudged that way is either not labelled, and the key runs the manager, or labelled
 * though it is the manager's own frame elsewhere in the page.
 * @param {MozBrowser} browser
 * @param {string} addonId
 * @returns {Promise<Map<number, WindowGlobalParent>>}
 */
export async function findLoginList(browser, addonId) {
  const top = browser.browsingContext;
  const focused = Services.focus.focusedContentBrowsingContext;
  /** @type {Map<number, WindowGlobalParent>} */
  const found = new Map();
  if (!top || !focused || focused.top !== top || isEmbeddedExtensionFrame(focused)) return found;
  /** @type {CanonicalBrowsingContext[]} the field's document, then each one around it */
  const chain = [];
  for (let c = /** @type {CanonicalBrowsingContext | null} */ (focused); c; c = c.parent) {
    chain.push(c);
  }
  // Each frame with the document whose add-on was checked, read together before any await: a
  // frame the page points elsewhere while the replies come is no longer that document.
  const ours = top
    .getAllBrowsingContextsInSubtree()
    .map((bc) => ({ bc, wg: bc.currentWindowGlobal }))
    .filter(
      ({ bc, wg }) =>
        isEmbeddedExtensionFrame(bc) &&
        /** @type {WebExtensionPolicy | null | undefined} */ (wg?.documentPrincipal?.addonPolicy)
          ?.id === addonId &&
        chain.includes(/** @type {CanonicalBrowsingContext} */ (bc.parent)),
    );
  if (!ours.length) return found;
  /** @param {CanonicalBrowsingContext} doc */
  const framesOf = (doc) => ours.filter(({ bc }) => bc.parent === doc).map(({ bc }) => bc.id);
  const first = await askLoginList(focused, { field: true, frames: framesOf(focused) });
  let field = first?.field;
  if (!first || !field) return found;
  /** @param {{ id: number, rect: LoginListRect }} f @param {LoginListRect} at */
  const take = (f, at) => {
    const frame = ours.find(({ bc }) => bc.id === f.id);
    if (!frame?.wg || frame.bc.currentWindowGlobal !== frame.wg) return;
    if (isLoginList(at, f.rect)) found.set(f.id, frame.wg);
  };
  for (const f of first.frames) take(f, field);
  // Up from the field's document while a frame of the add-on is in a document further up.
  const highest = Math.max(
    ...ours.map(({ bc }) => chain.indexOf(/** @type {CanonicalBrowsingContext} */ (bc.parent))),
  );
  let below = focused;
  for (const doc of chain.slice(1, highest + 1)) {
    const reply = await askLoginList(doc, { field: false, frames: [below.id, ...framesOf(doc)] });
    const at = reply?.frames.find((f) => f.id === below.id);
    if (!reply || !at) break;
    field = { ...field, x: field.x + at.rect.x, y: field.y + at.rect.y };
    for (const f of reply.frames) if (f.id !== below.id) take(f, field);
    below = doc;
  }
  return found;
}

/**
 * The host and port the notice names, or "" for a principal without them.
 * @param {nsIPrincipal} principal
 */
function hostOf(principal) {
  try {
    return principal.hostPort;
  } catch {
    return "";
  }
}

/**
 * The login origins whose logins Firefox's list offers on a page of `origin` and that can be
 * named without listing the store: the origin; its http: twin on an https: page while
 * signon.schemeUpgrades is on; and while signon.includeOtherSubdomainsInLookup is on, each parent
 * host down to the base domain and www. of it (LoginManagerParent.searchAndDedupeLogins matches
 * more widely, but only searchLoginsAsync, which decrypts, lists the store: #1964).
 * @param {string} origin  a login origin (LoginHelper.getLoginOrigin)
 * @returns {string[]}
 */
function siteOrigins(origin) {
  const url = new URL(origin);
  const port = url.port ? `:${url.port}` : "";
  const schemes = [url.protocol];
  if (url.protocol === "https:" && lazy.LoginHelper.schemeUpgrades) schemes.push("http:");
  const hosts = [url.hostname];
  if (url.hostname && lazy.LoginHelper.includeOtherSubdomainsInLookup) {
    let base = "";
    try {
      base = Services.eTLD.getBaseDomainFromHost(url.hostname);
    } catch {
      // An IP address or a single-label host has no base domain.
    }
    if (base) {
      for (let host = url.hostname; host !== base && host.endsWith(`.${base}`);) {
        host = host.slice(host.indexOf(".") + 1);
        hosts.push(host);
      }
      hosts.push(`www.${base}`);
    }
  }
  return [...new Set(schemes.flatMap((s) => hosts.map((h) => `${s}//${h}${port}`)))];
}

/**
 * The frame of the selected tab whose login field the key uses: the focused frame first, then the
 * tab's frames in document order (behaviour 3). Every frame is asked at once and given
 * LOGIN_FRAME_WAIT_MS to answer. The first in that order whose reply passes the check wins as soon
 * as each frame before it has answered or run out of time, so a slow frame after it does not hold
 * the key.
 * @param {MozBrowser} browser
 * @returns {Promise<{ bc: CanonicalBrowsingContext, wg: WindowGlobalParent, origin: string }
 *   | null>}
 */
async function findLoginFrame(browser) {
  const top = browser.browsingContext;
  if (!top) return null;
  const frames = top.getAllBrowsingContextsInSubtree();
  const focused = Services.focus.focusedContentBrowsingContext;
  if (focused && focused.top === top) {
    const at = frames.indexOf(focused);
    if (at > 0) frames.unshift(...frames.splice(at, 1));
  }
  const replies = frames.map(async (bc) => {
    /** @type {number | undefined} */
    let timer;
    // All of it in the try: the replies after the winner are never awaited, so none may reject.
    try {
      const wg = bc.currentWindowGlobal;
      const actor = actorFor(bc);
      // Saved logins are kept by origin, read here from the frame's principal: a frame without
      // one (sandboxed, about:, data:) has none, and the next frame is asked instead.
      const principal = wg?.documentPrincipal;
      const origin = principal?.isContentPrincipal
        ? lazy.LoginHelper.getLoginOrigin(principal.spec)
        : null;
      if (!wg || !actor || !origin) return null;
      /** @type {Promise<null>} */
      const late = new Promise((resolve) => {
        timer = setTimeout(resolve, LOGIN_FRAME_WAIT_MS, null);
      });
      // From a content process, which may be compromised: checked, and nothing of it is kept
      // but whether it found a field.
      const reply = parseLoginFieldReply(
        await Promise.race([actor.sendQuery("Vimma:LoginField"), late]),
      );
      return reply && bc.currentWindowGlobal === wg ? { bc, wg, origin } : null;
    } catch {
      return null; // the frame navigated or its process went away
    } finally {
      clearTimeout(timer);
    }
  });
  for (const reply of replies) {
    const found = await reply;
    if (found) return found;
  }
  return null;
}

/**
 * Whether the window's popup shows the list of `wg`'s document: its AutoComplete actor opened it
 * (AutoCompleteParent.sys.mjs, showPopupWithResults).
 * @param {WindowGlobalParent} wg
 * @param {AutoCompletePopupElement} popup
 */
function listOf(wg, popup) {
  try {
    return wg.getActor("AutoComplete").openedPopup === popup;
  } catch {
    return false; // the document is gone, or has no AutoComplete actor
  }
}

/**
 * Selects the first login of Firefox's list once it shows for `browser` (decision 16), unless
 * its first row is the "connection is not secure" warning, so that `Enter` alone fills nothing
 * there; a list without a login gets no selection either. Only the list of `wg`'s document
 * counts: the window's one popup also shows other frames' lists and an extension popup's. The
 * wait ends at the first key the user presses in the window, a tab switch, or after
 * LIST_WAIT_MS, so a list that shows later for another reason is left as Firefox opens it.
 * @param {BrowserWindow} win
 * @param {MozBrowser} browser
 * @param {WindowGlobalParent} wg  the login field's document
 * @returns {{ cancel: () => void, listShownAlready: () => void }}
 */
function selectFirstLogin(win, browser, wg) {
  const popup = browser.autoCompletePopup;
  let waiting = !!popup;
  /** @type {number | undefined} */
  let timer;
  const cancel = () => {
    if (!waiting) return;
    waiting = false;
    clearTimeout(timer);
    popup?.removeEventListener("popupshown", onShown);
    win.removeEventListener("keydown", cancel, true);
    win.gBrowser.tabContainer.removeEventListener("TabSelect", cancel);
  };
  const onShown = () => {
    if (!waiting || !popup || !listOf(wg, popup)) return;
    const ours = win.gBrowser.selectedBrowser === browser;
    cancel();
    if (!ours) return;
    try {
      const view = popup.view;
      // Firefox selects the first row itself when the field is not the focused element of its
      // process (AutoCompleteChild.sys.mjs, openAutocompletePopup): nothing, unless a login.
      let index = -1;
      if (view?.matchCount && view.getStyleAt(0) !== INSECURE_ROW) {
        // The first login, never an action row (the footer opens the password manager, another
        // row fills a generated password).
        for (let i = 0; i < view.matchCount && index < 0; i++) {
          if (view.getStyleAt(i) === LOGIN_ROW) index = i;
        }
      }
      popup.selectedIndex = index;
    } catch {
      // The list closed or changed under the key: it stays as Firefox shows it.
    }
  };
  if (popup) {
    popup.addEventListener("popupshown", onShown);
    win.addEventListener("keydown", cancel, true);
    win.gBrowser.tabContainer.addEventListener("TabSelect", cancel);
    timer = setTimeout(cancel, LIST_WAIT_MS);
  }
  return {
    cancel,
    // The field showed its list before the key, so no popupshown comes.
    listShownAlready: () => {
      if (waiting && popup?.state === "open") onShown();
    },
  };
}
