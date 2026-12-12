/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// How an update offer reaches the user (docs/specs/update-notices.md), after VimmaUpdates found
// it. The first time a version is offered, a message shows for a few seconds in the focused
// window, once per version (vimma.update.announced). A security update also asks, once per
// session and per version, `Show the update command? (y/N)` on a question line built as the
// agent question's (ui/agent-prompt.mts): it opens by itself only in a focused normal window,
// out of fields, after 1,500 ms without a key and with nothing else open (core
// mayOpenByItself); it never takes focus; VimmaHost hands it the keys from its capture listener,
// and a key counts only once it is armed (security.dialog_enable_delay, as Firefox's security
// dialogs), so a key a page made the user press as it appeared never answers it. Once a security
// update is installed (an AppImage that replaced its file), the same line asks instead
// `Restart now? Tabs come back. (y/N)` (m6a-updater Behaviour 6): once per session, and again
// 24 hours after an answer in a session that runs on; `y` restarts. After an update, the message
// that names `:whatsnew` (docs/specs/whats-new.md, behaviour 3) waits the same way, and also for a
// window that is not private and does not show the agent workspace.

import { mayOpenByItself } from "../core/agent-prompt.mjs";
import { chordFromEvent, formatKey } from "../core/keys.mjs";
import {
  QUESTION_HINT,
  RESTART_HINT,
  RESTART_REASK_MS,
  announcement,
  questionAnswer,
  restartQuestion,
  securityQuestion,
  shouldAsk,
  shouldAskRestart,
} from "../core/update-notices.mjs";
import { messageMayShow } from "../core/whats-new.mjs";
import { VimmaUpdates } from "../updates/VimmaUpdates.sys.mjs";
import { WhatsNew } from "../updates/WhatsNew.sys.mjs";
import { openOrSay } from "./tab-ops.mjs";

/** @import { WindowState } from "./VimmaHost.sys.mjs" */

const lazy = /** @type {Lazy<"clearTimeout" | "PrivateBrowsingUtils" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** The last version the message was shown for. */
export const ANNOUNCED_PREF = "vimma.update.announced";
/** Firefox's own arming delay for security dialogs (modules/libpref/init/all.js). */
const ARMING_PREF = "security.dialog_enable_delay";
/** How long the message stays: long enough to read, short enough not to linger. */
export const ANNOUNCE_MS = 6000;
/** How often a waiting message or question checks whether it may show now, with a Vimma window
 * focused; slower while none is, so a session spent in another application costs few wakeups. */
const POLL_MS = 500;
const POLL_AWAY_MS = 5000;
/** Window events after which the line must arm again, as the agent question's. */
const REARM_EVENTS = ["activate", "deactivate", "focus", "blur"];

/**
 * What the host tells the update notices about one window.
 * @typedef {object} UpdateWindow
 * @property {import("../ui/agent-prompt.mjs").AgentPrompt} prompt  the question line
 * @property {() => boolean} inField  focus is in an editable field (insert mode)
 * @property {() => boolean} otherOpen  a picker, prompt, panel, the command line or the agent
 *   question is open
 * @property {() => boolean} pending  a key sequence is under way (after ctrl+b)
 * @property {(text: string) => boolean} notice  the message; false when it cannot show (full
 *   screen)
 * @property {(text: string) => void} hideNotice  hides the notice if it shows `text`: the
 *   question says what the message said
 * @property {() => boolean} agentWorkspace  the window shows the agent workspace, or may yet
 *   (its workspaces not built, a restore under way): the message after an update waits
 *   (whats-new decision 14)
 * @property {() => void} openSteps  what `:update` opens: about:vimma's Updates section
 * @property {(confirmed: boolean) => void} restart  `y` in the restart question: restarts at
 *   once when the question said everything a restart now loses (`confirmed`), else asks first as
 *   `:restart` does
 * @property {() => { privateTabs: boolean, tabsKept: boolean }} restartLoses  what a restart now
 *   loses: the private workspace's tabs, or every tab (core restartKeepsTabs)
 */

/** @type {Map<BrowserWindow, UpdateWindow>} */
const windows = new Map();
/** When each window last had a key, or came to the front. @type {WeakMap<BrowserWindow, number>} */
const lastKey = new WeakMap();
/** @type {WeakMap<BrowserWindow, (e: Event) => void>} */
const rearmers = new WeakMap();
/** The versions asked about in this session, answered either way. @type {string[]} */
let asked = [];
/** When each version's restart question was answered in this session.
 * @type {Record<string, number>} */
let dismissed = {};
/** The question on screen, and for the restart what it said is lost. @type {{ win: BrowserWindow,
 *   version: string, kind: "steps" | "restart",
 *   said?: { privateTabs: boolean, tabsKept: boolean } } | null} */
let current = null;
/** Looks again when an answered restart question is due once more. */
let reask = /** @type {number | null} */ (null);
let poll = /** @type {number | null} */ (null);
/** The delay of the pending poll. */
let pollMs = POLL_MS;
let listening = false;
/** @type {(() => boolean) | null} */
let removeListener = null;
/** @type {(() => void) | null} */
let removeWhatsNewListener = null;

const armMs = () => Services.prefs.getIntPref(ARMING_PREF, 1000);

/** @param {BrowserWindow} win */
const isFocused = (win) => Services.focus.activeWindow === win;

/** @param {BrowserWindow} win */
const isPrivate = (win) => lazy.PrivateBrowsingUtils.isWindowPrivate(win);

/** @param {BrowserWindow} win */
const isFullscreen = (win) => win.document.documentElement.hasAttribute("inDOMFullscreen");

/** The focused browser window Vimma runs in, if any. */
function focusedWindow() {
  const top = Services.wm.getMostRecentWindow("navigator:browser");
  return top && windows.has(top) && isFocused(top) ? top : null;
}

function offerState() {
  const status = VimmaUpdates.status();
  return {
    enabled: status.enabled,
    offer: status.offer,
    installType: VimmaUpdates.installType,
    stage: status.stage,
  };
}

/** The last message shown, so the question hides that one and no other notice. */
let lastMessage = "";
/** When the update message, and the message after an update, were last shown: each waits until
 * the other is gone, since the notice area holds one at a time. */
let announcedAt = 0;
let whatsNewAt = 0;

/** The message for a version not announced yet, in the focused window; true while one waits. */
function announce() {
  const { enabled, offer, installType, stage } = offerState();
  if (!installType || !offer) return false;
  const announced = Services.prefs.getStringPref(ANNOUNCED_PREF, "");
  const text = announcement({ enabled, installType, offer, announced, stage });
  if (!text) return false;
  if (Date.now() - whatsNewAt < ANNOUNCE_MS) return true;
  const win = focusedWindow();
  const w = win && windows.get(win);
  if (!w || !w.notice(text)) return true;
  lastMessage = text;
  announcedAt = Date.now();
  Services.prefs.setStringPref(ANNOUNCED_PREF, offer.displayVersion);
  return false;
}

/**
 * The message after an update (whats-new behaviour 3), once, in the focused window when it is
 * not private and does not show the agent workspace (decisions 8 and 14), after the update
 * message; true while one waits.
 */
function whatsNew() {
  const text = WhatsNew.message();
  if (!text) return false;
  if (Date.now() - announcedAt < ANNOUNCE_MS) return true;
  const win = focusedWindow();
  const w = win && windows.get(win);
  if (!w) return true;
  if (!messageMayShow({ privateWindow: isPrivate(win), agentWorkspace: w.agentWorkspace() })) {
    return true;
  }
  if (!w.notice(text)) return true;
  whatsNewAt = Date.now();
  WhatsNew.shown();
  return false;
}

/**
 * @param {BrowserWindow} win @param {string} version @param {"steps" | "restart"} kind
 * @param {string} question
 * @param {{ privateTabs: boolean, tabsKept: boolean }} [said]  what the restart question says
 *   is lost
 */
function open(win, version, kind, question, said) {
  const w = windows.get(win);
  if (!w) return false;
  const hint = kind === "restart" ? RESTART_HINT : QUESTION_HINT;
  const line = { parts: [{ text: question }], hint, label: question };
  if (!w.prompt.show(line, armMs())) return false;
  if (lastMessage) w.hideNotice(lastMessage);
  current = { win, version, kind, ...(said ? { said } : {}) };
  return true;
}

/** Back to waiting: the line closes, the question stays due. */
function close() {
  if (!current) return;
  windows.get(current.win)?.prompt.hide();
  current = null;
}

/**
 * Which question is due in a window of this kind: the steps of an urgent offer, or the restart
 * into an urgent update already installed; null for none.
 * @param {boolean} privateWindow
 * @returns {"steps" | "restart" | null}
 */
function dueQuestion(privateWindow) {
  const { enabled, offer, installType, stage } = offerState();
  if (!installType) return null;
  const now = Date.now();
  if (shouldAskRestart({ enabled, installType, offer, stage, dismissed, now, privateWindow })) {
    return "restart";
  }
  return shouldAsk({ enabled, installType, offer, asked, privateWindow, stage }) ? "steps" : null;
}

/** The question when it is due and may open; true while it waits. */
function ask() {
  const { offer } = offerState();
  const kind = dueQuestion(false);
  if (!kind || !offer) {
    close();
    return false;
  }
  if (current?.version === offer.displayVersion && current.kind === kind) return false;
  close();
  // It waits for a focused normal window: never asked in a private one.
  const win = focusedWindow();
  if (!win || !dueQuestion(isPrivate(win))) return true;
  const w = /** @type {UpdateWindow} */ (windows.get(win));
  const may = mayOpenByItself({
    focused: true,
    inField: w.inField(),
    sinceKeyMs: Date.now() - (lastKey.get(win) ?? 0),
    otherOpen: w.otherOpen(),
    fullscreen: isFullscreen(win),
  });
  if (!may) return true;
  if (kind === "restart") {
    const said = w.restartLoses();
    return !open(win, offer.displayVersion, kind, restartQuestion(offer, said), said);
  }
  return !open(win, offer.displayVersion, kind, securityQuestion(offer));
}

/** Shows what is due and may show; looks again shortly while something waits. */
function sync() {
  let waiting = false;
  try {
    waiting = [announce(), whatsNew(), ask()].some(Boolean);
  } catch (e) {
    // A pref of the wrong type (an about:config edit) must not break the window it runs in.
    console.error("vimma: update notices", e);
  }
  if (!waiting || !windows.size) return;
  const ms = focusedWindow() ? POLL_MS : POLL_AWAY_MS;
  // A window came to the front during a slow wait: look again soon, not 5 s later.
  if (poll && ms < pollMs) {
    lazy.clearTimeout(poll);
    poll = null;
  }
  pollMs = ms;
  poll ??= lazy.setTimeout(() => {
    poll = null;
    sync();
  }, ms);
}

/**
 * The window came to the front or left it: it counts as one being typed in (no question for
 * 1.5 s), and an open line arms again, so a key meant for another window never answers it.
 * @param {BrowserWindow} win @param {Event} e
 */
function onWindowChange(win, e) {
  if ((e.type === "focus" || e.type === "blur") && e.target !== win) return;
  lastKey.set(win, Date.now());
  if (current?.win === win) windows.get(win)?.prompt.rearm(armMs());
  // A window come to the front may now show what waits, without waiting for the slow poll.
  else if (e.type === "activate") sync();
}

export const UpdateUi = {
  /**
   * A browser window and what the host knows about it (VimmaHost.init).
   * @param {BrowserWindow} win @param {UpdateWindow} w
   */
  register(win, w) {
    windows.set(win, w);
    const rearm = (/** @type {Event} */ e) => onWindowChange(win, e);
    rearmers.set(win, rearm);
    for (const type of REARM_EVENTS) win.addEventListener(type, rearm, true);
    if (!listening) {
      listening = true;
      removeListener = VimmaUpdates.addListener(sync);
      removeWhatsNewListener = WhatsNew.addListener(sync);
    }
    sync();
  },

  /** @param {BrowserWindow} win  closing (VimmaHost.uninit) */
  unregister(win) {
    const rearm = rearmers.get(win);
    if (rearm) for (const type of REARM_EVENTS) win.removeEventListener(type, rearm, true);
    const wasAsking = current?.win === win;
    if (wasAsking) current = null;
    windows.get(win)?.prompt.destroy();
    windows.delete(win);
    // The question goes on to the window left in front.
    if (wasAsking && windows.size) sync();
    if (!windows.size) {
      listening = false;
      removeListener?.();
      removeListener = null;
      removeWhatsNewListener?.();
      removeWhatsNewListener = null;
      lazy.clearTimeout(poll);
      poll = null;
      lazy.clearTimeout(reask);
      reask = null;
    }
  },

  /**
   * Every keydown in `win`, before any binding: the open question's keys (consumed), or a
   * timestamp for the "no key for 1,500 ms" rule. Chords with ctrl, alt or meta go on to the
   * bindings. Nothing counts before the line is armed, and a held key never does.
   * @param {BrowserWindow} win @param {KeyboardEvent} e
   * @returns {boolean} whether the key was the question's
   */
  onKey(win, e) {
    lastKey.set(win, Date.now());
    if (!current || current.win !== win) return false;
    const w = windows.get(win);
    if (!w?.prompt.isOpen) return false;
    const chord = chordFromEvent(e);
    if (!chord) return false; // a bare modifier: shift for `Y`
    if (chord.ctrl || chord.alt || chord.meta) return false;
    if (w.pending()) return false;
    // Something opened over the line, focus went into a field (a page's focus report can come
    // after the key), or the page went full screen (which hides the line): the key is not the
    // question's, and the question comes back when it may.
    if (w.otherOpen() || w.inField() || isFullscreen(win)) {
      close();
      sync();
      return false;
    }
    e.preventDefault();
    e.stopPropagation();
    // Not armed yet: the delay starts again, so typing on through the line never answers it.
    if (!w.prompt.armed) {
      w.prompt.rearm(armMs());
      return true;
    }
    if (e.repeat) return true;
    const { version, kind, said } = current;
    close();
    const yes = questionAnswer(formatKey(chord)) === "yes";
    if (kind === "restart") {
      dismissed[version] = Date.now();
      // A session that runs on is asked again a day later, even with no window event between.
      lazy.clearTimeout(reask);
      reask = lazy.setTimeout(sync, RESTART_REASK_MS);
      if (yes) {
        // Private tabs opened, or history clearing turned on, while the line was open: the
        // answer did not cover that loss, so `:restart`'s y/N asks about it first.
        const now = w.restartLoses();
        const covered =
          !!said && (!said.tabsKept || (now.tabsKept && (!now.privateTabs || said.privateTabs)));
        w.restart(covered);
      }
      return true;
    }
    asked.push(version);
    if (yes) w.openSteps();
    return true;
  },

  /**
   * Focus moved in `win`: into a field, the line goes back to waiting, so what is typed there
   * is the field's.
   * @param {BrowserWindow} win
   */
  onFocusChange(win) {
    if (current?.win !== win) return;
    if (windows.get(win)?.inField()) {
      close();
      sync();
    }
  },

  /** Whether the question line is open in `win`. @param {BrowserWindow} win */
  isOpen(win) {
    return current?.win === win && !!windows.get(win)?.prompt.isOpen;
  },

  /** Test-only: look now whether something is due. */
  _sync() {
    sync();
  },

  /** Test-only: a new session, as after a restart: nothing asked or shown, no question open. */
  _reset() {
    close();
    asked = [];
    announcedAt = 0;
    whatsNewAt = 0;
    dismissed = {};
    lazy.clearTimeout(reask);
    reask = null;
  },

  /**
   * Test-only: the restart question of `version` answered `ms` ago, as if a day had passed.
   * @param {string} version @param {number} ms
   */
  _answeredAgo(version, ms) {
    dismissed[version] = Date.now() - ms;
  },
};

/**
 * `:update` (docs/specs/m6a-updater.md): checks now and says the result; an update opens
 * about:vimma's Updates section, which shows the exact steps for this install.
 * @param {WindowState} s
 */
export async function checkUpdates(s) {
  s.notice.show("checking for updates…");
  const r = await VimmaUpdates.check({ asked: true });
  switch (r.outcome) {
    case "offer": {
      const offer = /** @type {NonNullable<typeof r.offer>} */ (r.offer);
      // The AppImage replaces its own file (decision 19): say how far it got.
      const stage = VimmaUpdates.status().stage;
      if (stage === "staged") {
        s.notice.show(`Vimma ${offer.displayVersion} is installed · restart Vimma to use it`);
        return;
      }
      if (stage === "pending") {
        s.notice.show(`Vimma ${offer.displayVersion} is downloading; it replaces this AppImage`);
        return;
      }
      s.notice.show(`Vimma ${offer.displayVersion} is available`);
      openOrSay(s, "about:vimma#updates", "tab");
      return;
    }
    case "current":
      s.notice.show(`Vimma ${VimmaUpdates.runningVersion} is up to date`);
      return;
    case "off":
      s.notice.show("updates are off ([updates] check or vimma.update.enabled)");
      return;
    case "source":
      s.notice.show("a source build: pull and rebuild to update");
      return;
    default:
      s.notice.show(`update check ${r.outcome}: ${r.reason}`, { error: true });
  }
}
