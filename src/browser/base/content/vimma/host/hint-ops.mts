/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Hint mode in a window (docs/specs/m1-hints.md, docs/specs/hint-text-filter.md): `f` and its
// kin collect the targets through the actor, draw a label on each, read the keys typed toward
// them, follow the chosen one, and look again after a wheel moved the page under the labels;
// `gb`'s labels on the tab line (docs/specs/tab-line.md). VimmaHost keeps a member forwarding to
// each function here (`_startHints` to `start`, `_hintKey` to `key`, and so on), which tests and
// the runners reach by name; the host is passed in, never imported, so the module adds no import
// cycle and the host's load order stays.

import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import {
  DEFAULT_HINT_CHARS,
  HintError,
  hintKey,
  hintLabelCase,
  newTabRefusal,
  refilterHints,
  startHints,
} from "../core/hints.mjs";
import { chordFromEvent } from "../core/keys.mjs";
import { stepKeys } from "../core/setup-steps.mjs";
import { startTabLabels, tabCountRefusal, tabLabelKey } from "../core/tabline.mjs";
import { stripInvisible } from "../core/pdf.mjs";
import { selectTab, selectableTabs } from "./tab-ops.mjs";
import { tabById } from "./goto.mjs";
import { HoverOps } from "./hover-ops.mjs";
import { PdfOps } from "./pdf-ops.mjs";

import type { Action } from "../core/dispatcher.mjs";
import type { Chord } from "../core/keys.mjs";
import type { HintAction, HintState } from "../core/hints.mjs";
import type { HintTarget } from "../actors/VimmaActors.sys.mjs";
import type { VimmaHost, WindowState } from "./VimmaHost.sys.mjs";

/**
 * Hint mode in one window (m1-hints): from `f` until a label is chosen or Esc. While the
 * targets are being collected, keys are kept and replayed once the labels are up.
 */
export interface HintSession {
  /** the <browser> the hints are on */
  browser: MozBrowser;
  action: HintAction;
  /** null while collecting */
  hs: HintState<HintTarget> | null;
  /** keys typed while collecting, or while `wheel` */
  buffered: Chord[];
  /**
   * a wheel over the page: its labels are hidden until it is known whether the wheel moved their
   * targets (#1337)
   */
  wheel?: boolean;
  /** a wheel came while collecting: the labels are looked at for it before they are shown */
  wheelAt?: HintWheel;
  /**
   * the login key's labels on a password manager's list (docs/specs/keyboard-logins.md, decision
   * 24): the extension frames, by browsing context id with the document checked, whose targets
   * alone are labelled
   */
  frames?: ReadonlyMap<number, WindowGlobalParent>;
  /**
   * numbers and a filter by the targets' text (docs/specs/hint-text-filter.md), as `hint_filter`
   * was when the session started
   */
  text: boolean;
}

/**
 * A wheel over the page while hints are up: its point in the page's CSS pixels, its deltas,
 * whether shift was down, and whether ctrl, alt or meta was (VimmaActors.hintsMoved).
 */
export interface HintWheel {
  x: number;
  y: number;
  dx: number;
  dy: number;
  shift: boolean;
  other: boolean;
}

/** Element focus with no text block on screen, and in the PDF viewer (element-focus 14). */
export const NO_BLOCKS = "no text blocks on screen";
export const NO_BLOCKS_PDF = "no text blocks here (PDF: use v)";

/**
 * How long after a filter key picked the last target the keys that go on typing are swallowed,
 * counted again from each one (docs/specs/hint-text-filter.md decision 10). A pref, as
 * `vimma.hints.frameTimeoutMs`, so that tests set it and nobody needs a config key for it.
 */
const TEXT_FOLLOW_GUARD_PREF = "vimma.hints.textFollowGuardMs";
const TEXT_FOLLOW_GUARD_MS = 300;

/** `HintOps.start`'s options, as its doc says. */
export interface StartHintsOptions {
  restart?: boolean;
  buffered?: Chord[];
  frames?: ReadonlyMap<number, WindowGlobalParent>;
  settled?: (labelled: boolean) => void;
  previous?: HintState<HintTarget>;
}

/** The host's members the hint functions call: the host is passed in (see the header). */
export type HintHost = Pick<
  typeof VimmaHost,
  | "_emit"
  | "_cancelHints"
  | "_startHints"
  | "_wheelCheck"
  | "_drawHints"
  | "_hintKey"
  | "_linkTarget"
  | "_cancelTabLabels"
  | "_goToTab"
  | "onUserClick"
  | "_hintRuns"
  | "_hintWheels"
>;

/** The host's module state the hint functions read: VimmaHost.sys.mts keeps it. */
export interface HintEnv {
  /** every window's state, by window */
  states: { get(win: Window): WindowState | undefined };
  stateOfBrowser: (browser: MozBrowser | null | undefined) => WindowState | undefined;
  /** config.toml's settings, as they are now */
  settings: { readonly hintChars: string | undefined; readonly hintFilter: "label" | "text" };
}

function consume(e: Event) {
  e.preventDefault();
  e.stopPropagation();
}

export const HintOps = {
  /**
   * Test-only: the window's hint mode, or null.
   */
  hints({ states }: HintEnv, win: BrowserWindow) {
    const hint = states.get(win)?.hint;
    if (!hint) return null;
    return {
      action: hint.action,
      typed: hint.hs?.typed ?? "",
      hints: hint.hs?.hints ?? [],
      text: hint.text,
      filter: hint.hs?.filter ?? "",
    };
  },

  /**
   * Test-only: whether keys typed now would be swallowed after an automatic follow.
   */
  guarded({ states }: HintEnv, win: BrowserWindow): boolean {
    const state = states.get(win);
    return !!state && state.hintGuardUntil > ChromeUtils.now();
  },

  /**
   * `f` / `gF` / `F`: collects the targets, then enters hint mode with a label on each. With none,
   * the tab stays in normal (the status bar will say so, M2).
   * @param options
   *   `restart`: a wheel moved the targets
   *   under the labels, which are collected again; `buffered`: keys for the new labels;
   *   `frames`: label only these extension frames (the login key's list, keyboard-logins
   *   decision 24); `settled`: told false when no label was drawn (nothing to label, or the
   *   collection failed), which then says nothing, so the caller does what it would without a
   *   list; and true once the labels are up or the user left hint mode first. Keys typed while
   *   collecting are for the labels, and are dropped with them when there are none.
   *   `previous`: on a restart, the session before the wheel, whose text filter carries over
   *   (docs/specs/hint-text-filter.md decision 13).
   */
  start(
    host: HintHost,
    { stateOfBrowser, settings }: HintEnv,
    browser: MozBrowser,
    action: Pick<Action, "id">,
    { restart = false, buffered = [], frames, settled, previous }: StartHintsOptions = {},
  ): void {
    const state = stateOfBrowser(browser);
    if (!state) {
      settled?.(false);
      return;
    }
    // A restart after a wheel stays in hint mode: the status bar never shows normal between.
    host._cancelHints(state, { emit: !restart });
    state.element.leave();
    const id = action.id as HintAction;
    // pdf.js draws lines, not paragraphs: copy mode is the way to copy there (decision 14).
    if (id === "hint.element" && browser.documentContentType === "application/pdf") {
      state.notice.show(NO_BLOCKS_PDF);
      settled?.(false);
      return;
    }
    // A restart keeps the way its session started; a new session follows the setting now.
    const text = previous ? !!previous.text : settings.hintFilter === "text";
    const session: HintSession = {
      browser,
      action: id,
      hs: null,
      buffered,
      text,
      ...(frames ? { frames } : {}),
    };
    state.hint = session;
    host._emit(state);
    VimmaActors.collectHints(browser, id, {
      ...(frames ? { extensionFrames: frames } : {}),
      ...(text ? { filterTexts: true } : {}),
    })
      .then((targets) => {
        if (state.hint !== session) {
          settled?.(true);
          return;
        }
        try {
          session.hs = previous?.text
            ? refilterHints(previous, targets)
            : startHints(targets, {
                action: id,
                chars: settings.hintChars,
                filter: text ? "text" : "label",
              });
        } catch (e) {
          if (!(e instanceof HintError && e.code === "no-targets")) throw e;
          state.hint = null;
          host._emit(state);
          if (settled) {
            settled(false);
            return;
          }
          if (id === "hint.element") state.notice.show(NO_BLOCKS);
          console.info("vimma: no hint targets");
          return;
        }
        settled?.(true);
        host._emit(state); // the status bar's hint segment names a label now
        // A wheel while collecting may have moved the targets: the labels wait for its check.
        if (session.wheelAt) {
          host._wheelCheck(state, session, session.wheelAt);
          return;
        }
        host._drawHints(state, session);
        for (const chord of session.buffered.splice(0)) {
          if (state.hint !== session) break;
          host._hintKey(state, chord);
        }
      })
      .catch((e) => {
        console.error("vimma: hints failed", e);
        const current = state.hint === session;
        if (current) host._cancelHints(state);
        // A collection that failed drew no label: the login key then runs the manager, unless
        // the user left hint mode first.
        settled?.(!!session.hs || !current);
      })
      .finally(() => host._hintRuns++);
  },

  /**
   * A wheel over the page while hints are up (issues #1308, #1337): the labels were drawn for
   * the layout before it. They are hidden, and the page says, once the scroll the wheel
   * started has ended, whether their targets moved (_wheelCheck). A wheel while the labels are
   * still being collected is kept for when they arrive. Further wheels meanwhile change
   * nothing: the page waits for the last scroll's end. The wheel's target in chrome is the
   * <browser> only for a remote page; over a page in the parent process (about: pages without
   * hints) it is an element inside it, and nothing happens.
   */
  scrolled(host: HintHost, state: WindowState, e: WheelEvent): void {
    const session = state.hint;
    if (!session || session.wheel || session.wheelAt || e.target !== session.browser) return;
    const { browser } = session;
    // The wheel's point in the page's CSS pixels, as the labels' rects are.
    const box = browser.getBoundingClientRect();
    const zoom = Number(browser.fullZoom) || 1;
    const wheel: HintWheel = {
      x: (e.clientX - box.left) / zoom,
      y: (e.clientY - box.top) / zoom,
      dx: e.deltaX,
      dy: e.deltaY,
      shift: e.shiftKey,
      other: e.ctrlKey || e.altKey || e.metaKey,
    };
    if (session.hs) host._wheelCheck(state, session, wheel);
    else session.wheelAt = wheel;
  },

  /**
   * Hides the session's labels and asks the page whether `wheel` moved their
   * targets. If they moved, the labels are collected and drawn again where the scroll ended,
   * and the keys typed toward the old ones are dropped with them, also those typed while the
   * labels were hidden: they were aimed from memory at labels that now name other targets
   * (only `Esc` is kept). If nothing moved (the page's end, or a page that takes the wheel
   * itself, such as a map), the same labels come back with the keys typed so far, then those
   * typed meanwhile.
   * @param session  with its labels collected
   */
  wheelCheck(host: HintHost, state: WindowState, session: HintSession, wheel: HintWheel): void {
    const hs = session.hs;
    const gen = hs?.hints[0]?.target.gen;
    delete session.wheelAt;
    if (!hs || gen === undefined) return;
    const { browser } = session;
    session.wheel = true;
    state.hintOverlay.hide();
    VimmaActors.hintsMoved(browser, gen, wheel)
      .then((moved) => {
        if (state.hint !== session) return;
        host._hintWheels++;
        if (moved) {
          const buffered = session.buffered.filter((c) => c.key === "esc");
          const { frames } = session;
          host._startHints(
            browser,
            { id: session.action },
            { restart: true, buffered, frames, ...(hs.text ? { previous: hs } : {}) },
          );
          return;
        }
        // Keys are buffered while `wheel`, so `hs` is still the session's.
        session.wheel = false;
        host._drawHints(state, session);
        state.hintOverlay.filter(hs.typed);
        for (const chord of session.buffered.splice(0)) {
          if (state.hint !== session) break;
          host._hintKey(state, chord);
        }
      })
      .catch((err) => {
        console.error("vimma: hints after a wheel failed", err);
        if (state.hint === session) host._cancelHints(state);
      });
  },

  /**
   * Draws the session's hints: labels on its targets, or, with text filtering, a box on every
   * target and numbers on those its filter leaves.
   * @param session  with its hints collected
   */
  draw(state: WindowState, session: HintSession): void {
    const hs = session.hs as HintState<HintTarget>;
    if (hs.text) {
      const all = (hs.all ?? []).map((e) => e.target);
      state.hintOverlay.showText(session.browser, all, hs.hints);
    } else {
      state.hintOverlay.show(session.browser, hs.hints, hintLabelCase(session.action));
    }
  },

  /**
   * The keys typed on after a filter key followed the last target (docs/specs/hint-text-filter.md
   * decision 10): every key without ctrl, alt or meta within the guard's time of the follow, or
   * of the last key swallowed, is dropped before anything else sees it, the dispatcher and the
   * page included. Esc and a chord with a modifier end the guard and go on as usual, so the
   * user is never locked out; a bare modifier (shift for a capital) changes nothing.
   * @returns whether the key was swallowed
   */
  guard(state: WindowState, e: KeyboardEvent): boolean {
    if (!state.hintGuardUntil) return false;
    const chord = chordFromEvent(e);
    if (!chord) return false;
    const now = ChromeUtils.now();
    if (
      now >= state.hintGuardUntil ||
      chord.ctrl ||
      chord.alt ||
      chord.meta ||
      chord.key === "esc"
    ) {
      state.hintGuardUntil = 0;
      return false;
    }
    consume(e);
    state.hintGuardUntil =
      now + Services.prefs.getIntPref(TEXT_FOLLOW_GUARD_PREF, TEXT_FOLLOW_GUARD_MS);
    return true;
  },

  /**
   * One key in hint mode (core hintKey): narrow, follow, or nothing.
   */
  key(host: HintHost, state: WindowState, chord: Chord): void {
    const session = state.hint;
    if (!session) return;
    if (!session.hs || session.wheel) {
      session.buffered.push(chord);
      return;
    }
    const { state: next, result } = hintKey(session.hs, chord);
    session.hs = next;
    switch (result.kind) {
      case "cancel":
        host._cancelHints(state);
        return;
      case "narrow":
        state.hintOverlay.filter(next.typed);
        host._emit(state); // the hint segment names the first label left
        return;
      case "renumber":
        // The filter changed: the targets left are numbered again (hint-text-filter decision 8).
        state.hintOverlay.relabel(next.hints);
        host._emit(state);
        return;
      case "select":
        host._cancelHints(state);
        // A filter key picked the last target: the rest of the word must not act on the page
        // it leads to, nor be typed into the field it focuses (hint-text-filter decision 10).
        if (result.byFilter) {
          const ms = Services.prefs.getIntPref(TEXT_FOLLOW_GUARD_PREF, TEXT_FOLLOW_GUARD_MS);
          state.hintGuardUntil = ChromeUtils.now() + ms;
        }
        if (result.action === "hint.element") {
          // Never followed: the block is focused in its frame and outlined in chrome, where
          // the page sees nothing (element-focus decision 5).
          if (result.target.kind === "block") state.element.start(session.browser, result.target);
          return;
        }
        if (result.action === "hint.hover") {
          // docs/specs/hover.md: the page shows its hover state; normal mode stays (decision 7).
          HoverOps.hover(session.browser, result.target).catch((e) =>
            console.error("vimma: hover failed", e),
          );
          return;
        }
        if (result.action === "hint.show_target" || result.action === "hint.copy_target") {
          host._linkTarget(state, session.browser, result.target, result.action);
          return;
        }
        if (result.action === "hint.follow_new_tab" || result.action === "hint.follow_new_tab_fg") {
          // docs/specs/follow-link-switch.md: an upper-case last key, or the switching action.
          const opened = VimmaActors.openInNewTab(session.browser, result.target, {
            background: !result.switch,
          });
          if (opened === "refused") {
            const keysOf = (name: string) => stepKeys(state.keymap, name);
            state.notice.show(newTabRefusal(result.action, keysOf), { error: true });
          }
        } else {
          // A label over an extension's frame is the user's move into it, as their click would
          // be: it ends Esc's hold, and the frame is theirs (keyboard-logins decision 9; K4).
          if (result.target.frameHints) host.onUserClick(session.browser);
          VimmaActors.activateHint(result.target);
        }
    }
  },

  /**
   * `F` and `c` in the PDF viewer (docs/specs/pdf-mode.md decision 16): a link's target shown or
   * copied as text, never followed. An internal link of the PDF is shown as the page it goes to,
   * which the viewer resolves; its URL, with the fragment that reopens that place, is what `c`
   * copies.
   */
  async linkTarget(
    state: WindowState,
    browser: MozBrowser,
    target: HintTarget,
    action: "hint.show_target" | "hint.copy_target",
  ): Promise<void> {
    // From the content process (bounded by parseHintReply): shown and copied as text only, with
    // no control or format characters (docs/security/20-pdf-viewer.md section 20, V8).
    // A URL as the URL parser writes it, so a content process cannot put free text there.
    const href = URL.parse(stripInvisible(target.href ?? ""))?.href ?? "";
    if (!href) return;
    if (action === "hint.copy_target") {
      Cc["@mozilla.org/widget/clipboardhelper;1"]
        .getService(Ci.nsIClipboardHelper)
        .copyString(href);
      state.notice.show(`yanked ${href}`);
      return;
    }
    const here = browser.currentURI?.specIgnoringRef;
    const own = !!here && href.startsWith(`${here}#`);
    const page = own ? await PdfOps.linkPage(browser, target) : 0;
    // The answer can come after the user has gone to another tab or pressed another key.
    if (state.hint || browser !== state.win.gBrowser?.selectedBrowser) return;
    state.notice.show(page ? `page ${page}` : href);
  },

  /**
   * `gb` (docs/specs/tab-line.md decisions 12 to 15): with a count, that tab at once; else a
   * label on every tab in the tab line, which shows meanwhile even when it is off.
   */
  tabLineHint(host: HintHost, { settings }: HintEnv, state: WindowState, action: Action): void {
    if (action.count !== undefined) {
      const n = action.count;
      const refused = tabCountRefusal(n, selectableTabs(state.win).length);
      if (refused) state.notice.show(refused);
      else host._goToTab(state, () => selectTab(state.win, { id: "tab.goto", arg: n }));
      return;
    }
    const ids = state.tabLine?.tabIds() ?? [];
    if (!ids.length) return;
    state.tabLabels = startTabLabels(ids, settings.hintChars ?? DEFAULT_HINT_CHARS);
    state.tabLine?.schedule();
    host._emit(state);
  },

  /**
   * One key while gb's labels show (core tabLabelKey).
   */
  tabLabelKey(host: HintHost, state: WindowState, chord: Chord): void {
    if (!state.tabLabels) return;
    const { state: next, result } = tabLabelKey(state.tabLabels, chord);
    if (result.kind === "narrow") {
      state.tabLabels = next;
      state.tabLine?.schedule();
      return;
    }
    host._cancelTabLabels(state);
    if (result.kind === "select") {
      const tab = tabById(state.win, result.tabId);
      if (tab) host._goToTab(state, () => (state.win.gBrowser.selectedTab = tab));
    }
  },

  /**
   * Leaves hint mode, if on: removes the labels and drops a collection in flight.
   * @param options  `emit: false` when hint mode starts again at once
   */
  cancel(host: HintHost, state: WindowState, { emit = true }: { emit?: boolean } = {}): void {
    host._cancelTabLabels(state);
    if (!state.hint) return;
    state.hint = null;
    state.hintOverlay.hide();
    if (emit) host._emit(state); // the status bar leaves HINT, also when no key ended hint mode
    VimmaActors.cancelHints(state.win);
  },
};
