/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The login wait (docs/specs/keyboard-logins.md behaviour 16, decision 22; security M93): from
// the user's login key, every agent command that names the tab is refused while a password
// manager's list of logins may be drawn there. A manager may draw that list in the page's own
// document (KeePassXC-Browser 1.10.4.1, content/autocomplete.js: a closed shadow root, not a
// frame of its own), where it is page content to every agent tool. Only the user's key arms it (runners.mjs, `login.fill`), never an agent or a page; the
// agent commands read it (ctl/agent-commands.mjs).
//
// It ends only where the list closes, or cannot have been drawn: an Esc that reached the page
// (VimmaHost, behaviour 17), the user leaving the fields with a click or Tab (`leftByUser`, after
// LEFT_GRACE_MS), or no field taking focus within LOGIN_GUARD_WAIT_MS of the key. Leaving insert
// mode another way (a remapped key, the page's own blur) does not end it: KeePassXC-Browser's
// list stays drawn then. Another top document holds it in abeyance, so that the same document,
// back from the back-forward cache with its list, is held again.

/**
 * How long the wait lasts after the key when no field takes focus: a key that focused no field
 * (a refusal, a manager whose vault is locked, a popup the user picks in) drew no list in the
 * page.
 */
export const LOGIN_GUARD_WAIT_MS = 10_000;

/**
 * How long the wait lasts after the user's click or Tab out of the fields: the focus moves on
 * the press, and KeePassXC-Browser closes its list on the click that follows it.
 */
const LEFT_GRACE_MS = 1000;

/**
 * @typedef {object} Guard
 * @property {number} doc  the inner window ID of the tab's top document at the key
 * @property {number} at  when the key was pressed, in ChromeUtils.now() ms
 * @property {boolean} inserted  the tab has been in insert mode since the key
 * @property {number | null} until  when the wait ends, once the user left the fields
 */

/**
 * By the tab's `permanentKey`, which a tab keeps when it moves to another window
 * (Tabbrowser's swapBrowsers), unlike its <browser>.
 * @type {WeakMap<object, Guard>}
 */
const guards = new WeakMap();

/** The last arming's number, for each tab. @type {WeakMap<object, number>} */
const armedAt = new WeakMap();

/** How many times the user's key armed a wait, in any tab. */
let armings = 0;

/** @type {number | null} */
let waitForTests = null;

/** @param {MozBrowser} browser */
const keyOf = (browser) =>
  /** @type {{ permanentKey?: object }} */ (/** @type {unknown} */ (browser)).permanentKey ??
  browser;

/** @param {MozBrowser} browser */
const topDoc = (browser) => browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0;

/**
 * `browser`'s wait while it is on, or null.
 * @param {MozBrowser} browser
 */
function live(browser) {
  const key = keyOf(browser);
  const g = guards.get(key);
  if (!g) return null;
  const now = ChromeUtils.now();
  const wait = waitForTests ?? LOGIN_GUARD_WAIT_MS;
  if ((g.until !== null && now >= g.until) || (!g.inserted && now - g.at > wait)) {
    guards.delete(key);
    return null;
  }
  return g.doc === topDoc(browser) ? g : null;
}

export const LoginGuard = {
  /**
   * The user pressed the login key on `browser`'s tab.
   * @param {MozBrowser} browser
   * @param {boolean} insert  the tab is in insert mode already (the caret in a field)
   */
  arm(browser, insert) {
    const key = keyOf(browser);
    guards.set(key, { doc: topDoc(browser), at: ChromeUtils.now(), inserted: insert, until: null });
    armedAt.set(key, ++armings);
  },

  /** @param {MozBrowser} browser */
  isOn(browser) {
    return live(browser) !== null;
  },

  /** The number of the last arming in any tab, for `armedSince`. */
  armings() {
    return armings;
  },

  /**
   * Whether the user's key armed `browser`'s wait after `armings()` gave `since`: a command
   * that began at `since` was running when the key came.
   * @param {MozBrowser} browser
   * @param {number} since
   */
  armedSince(browser, since) {
    return (armedAt.get(keyOf(browser)) ?? 0) > since;
  },

  /**
   * `browser`'s page mode changed: insert means a field took focus after the key, so the wait no
   * longer ends by LOGIN_GUARD_WAIT_MS.
   * @param {MozBrowser} browser
   * @param {string} mode
   */
  modeChanged(browser, mode) {
    if (mode === "insert") this.fieldFocused(browser);
  },

  /**
   * A field of `browser`'s tab took focus after the key, also when an Esc took that focus away
   * again before insert (VimmaHost's `loginInsertLater`): the wait no longer ends by
   * LOGIN_GUARD_WAIT_MS, since a manager may have drawn its list on that focus.
   * @param {MozBrowser} browser
   */
  fieldFocused(browser) {
    const g = live(browser);
    if (g) g.inserted = true;
  },

  /**
   * The user's click or Tab took focus out of the fields: the wait ends shortly.
   * @param {MozBrowser} browser
   */
  leftByUser(browser) {
    const g = live(browser);
    if (g && g.until === null) g.until = ChromeUtils.now() + LEFT_GRACE_MS;
  },

  /**
   * An Esc reached the page, which a manager closes its list on (behaviour 17).
   * @param {MozBrowser} browser
   */
  end(browser) {
    guards.delete(keyOf(browser));
  },

  /**
   * Tests only: how long a key that focused no field holds its tab; null restores the default.
   * @param {number | null} ms
   */
  _setWaitForTests(ms) {
    // Automation only (Cu.isInAutomation, read as restart.mjs does): a release keeps its wait.
    const inAutomation =
      /** @type {{ Cu?: { isInAutomation?: unknown } }} */ (globalThis).Cu?.isInAutomation === true;
    if (inAutomation) waitForTests = ms;
  },
};
