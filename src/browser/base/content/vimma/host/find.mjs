/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `/`, `?`, `n`, `N` over Firefox's own find bar and finder (spec: docs/specs/m1-find.md).
// The find bar is the input: it already searches frames (cross-origin too), shadow DOM and
// pdf.js, and counts matches. This module adds Vim's Enter (accept) and Esc (cancel, back to
// where the search started), `?`, smartcase for n/N and pdf.js, and the status bar's state.

import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { isCaseSensitive } from "../core/find.mjs";
import { markPrompt, openPrompt, watchFindBars } from "./find-bar.mjs";
import { PdfOps } from "./pdf-ops.mjs";
import { TabLine } from "../ui/tabline.mjs";

/** @import { FindStatus } from "../core/find.mjs" */

/** nsITypeAheadFind.FIND_NOTFOUND */
const FIND_NOTFOUND = 1;
/** How long Enter waits for the incremental find's result before closing anyway. */
const ACCEPT_WAIT_MS = 1000;
/** The longest `/` waits for the anchor on a page in the parent process (`start`). */
const ANCHOR_WAIT_MS = 250;

/**
 * @typedef {MozFinder} Finder
 * @typedef {MozTabBrowser} Browser
 * @typedef {MozFindbar} FindBar
 * @typedef {Tabbrowser} TabBrowser
 */

/**
 * @typedef {object} Session  a `/` or `?` being typed
 * @property {Browser} browser
 * @property {boolean} backward
 * @property {FindBar | null} findbar   null until the prompt opens: while Firefox creates the
 *   bar (one frame, on first use per tab) and, on a page in the parent process, the anchor is set
 * @property {string} buffer   keys typed before the find bar had focus
 * @property {"accept" | null} queued   Enter pressed before the find bar had focus
 * @property {string | null} accepting   Enter pressed: the query whose result we wait for
 * @property {number} timer   gives up waiting for that result
 * @property {Promise<{ x: number, y: number } | null>} mark   where the search started
 * @property {() => void} onClose
 */

/** @typedef {FindStatus & { uri: string }} Entry */

/** @param {KeyboardEvent} e */
const plain = (e) => !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey;

/** pdf.js takes the find bar's events itself (PdfJsParent); the finder does not reach it. */
const isPdf = (/** @type {Browser} */ b) => b.documentContentType === "application/pdf";

export class Find {
  /**
   * @param {BrowserWindow} win
   * @param {() => void} onChange  the host re-reads `status()` (the status bar)
   */
  constructor(win, onChange) {
    this.win = win;
    this.onChange = onChange;
    /** @type {Session | null} */
    this.session = null;
    /** @type {{ query: string, backward: boolean } | null} Vim's last search pattern */
    this.last = null;
    /** @type {WeakMap<Browser, Entry>} the status per tab */
    this.entries = new WeakMap();
    /** @type {WeakMap<Browser, FinderResultListener>} our finder result listener per tab */
    this.listeners = new WeakMap();
    /** @type {WeakSet<Browser>} tabs whose finder results we show */
    this.active = new WeakSet();
    this.suppressFocus = false;
    this.onFindEvent = (/** @type {Event} */ e) =>
      this.#onFindEvent(/** @type {CustomEvent} */ (e));
    win.addEventListener("find", this.onFindEvent, true);
    win.addEventListener("findagain", this.onFindEvent, true);
    this.onMouseDown = (/** @type {MouseEvent} */ e) => this.#onMouseDown(e);
    win.addEventListener("mousedown", this.onMouseDown, true);
    this.stopFindBars = watchFindBars(win);
  }

  destroy() {
    this.win.removeEventListener("find", this.onFindEvent, true);
    this.win.removeEventListener("findagain", this.onFindEvent, true);
    this.win.removeEventListener("mousedown", this.onMouseDown, true);
    this.stopFindBars();
    for (const b of /** @type {Browser[]} */ (this.#gBrowser().browsers ?? [])) {
      const l = this.listeners.get(b);
      if (l) b.finder.removeResultListener(l);
    }
    this.session = null;
  }

  /** @returns {TabBrowser & { browsers?: Browser[] }} */
  #gBrowser() {
    return this.win.gBrowser;
  }

  /** Whether keys go to a search being typed: the status bar says `command`, as Vim. */
  get typing() {
    const s = this.session;
    if (!s) return false;
    return !s.findbar || this.win.document.activeElement === s.findbar._findField;
  }

  /**
   * What the status bar shows for `browser`: the search being typed, else the last one in this
   * page, if any.
   * @param {Browser} browser
   * @returns {FindStatus | null}
   */
  status(browser) {
    const s = this.session;
    const entry = this.entries.get(browser);
    if (s?.browser === browser) {
      const query = s.findbar ? s.findbar._findField.value : s.buffer;
      const known = this.#known(browser, query);
      if (known) return { ...known, query, backward: s.backward };
      return { query, backward: s.backward };
    }
    if (!entry || entry.uri !== browser.currentURI?.spec) return null;
    return entry;
  }

  /**
   * `/` or `?`: opens the find bar for the tab and remembers where the page was.
   * @param {Browser} browser
   * @param {boolean} backward
   */
  start(browser, backward) {
    // A tab closed mid-find takes its find bar without a findbarclose event.
    if (this.session && !this.session.browser.isConnected) this.#closedElsewhere(this.session);
    if (this.session) {
      this.#resume(this.session, browser, backward);
      return;
    }
    const gBrowser = this.#gBrowser();
    const tab = gBrowser.getTabForBrowser(browser);
    if (!tab) return;
    this.#watch(browser);
    this.active.add(browser);
    // A new search counts its own matches (#1307). The last search's count is carried over to a
    // result for the same text so that n and N keep it until theirs is in (#onResult); here it
    // would stay, as #finish asks for a count only when it has none.
    this.entries.delete(browser);
    /** @type {Session} */
    const session = {
      browser,
      backward,
      findbar: null,
      buffer: "",
      queued: null,
      accepting: null,
      timer: 0,
      mark: VimmaActors.scrollPosition(browser),
      onClose: () => this.#closedElsewhere(session),
    };
    // Before the first search: it starts where Vim's would, not at the document's first match.
    VimmaActors.findStep(browser);
    // On a page in the parent process (about:vimma, the start page) the find bar waits for the
    // anchor (#1307): Firefox's in-process Finder searches as the bar's input event runs, and with
    // the bar cached it would search before the anchor's message arrives; the anchor would then
    // collapse the match. That actor runs in this process, so its answer is a task away; the cap
    // only keeps `/` from ever hanging on it. A remote page's finder messages queue behind the
    // anchor's on the same channel, so its prompt does not wait on a page that may be busy.
    const anchoring = VimmaActors.findAnchor(browser);
    const anchored = browser.isRemoteBrowser
      ? null
      : Promise.race([anchoring, new Promise((r) => this.win.setTimeout(r, ANCHOR_WAIT_MS))]);
    this.session = session;
    this.onChange();
    const created = gBrowser.getFindBar(tab).then((findbar) => {
      // The prompt's style while it waits for the anchor (markPrompt).
      if (findbar && this.session === session && findbar.hidden) markPrompt(findbar);
      return findbar;
    });
    Promise.all([created, anchored]).then(([findbar]) => {
      if (this.session !== session) return;
      if (!findbar) {
        this.session = null;
        this.onChange();
        return;
      }
      session.findbar = findbar;
      findbar.addEventListener("findbarclose", session.onClose);
      // open() (openPrompt), not startFind(): Vim's `/` starts empty, and startFind's prefill
      // with the page's selection arrives later and takes focus back into the bar (after Enter,
      // in pdf.js).
      openPrompt(findbar);
      const field = findbar._findField;
      field.focus();
      // Keys typed while the bar was created come first.
      field.value = session.buffer;
      if (session.buffer) field.dispatchEvent(new this.win.Event("input"));
      if (session.queued === "accept") this.accept();
      this.onChange();
    });
  }

  /**
   * `/` or `?` while this tab's search is open and the focus has left its field without a click
   * (a click closes it, `#onMouseDown`): back into the field, its text selected, so the next keys replace it. The search keeps
   * where it started, for Esc; it takes the direction of the key, as Vim's `?` starts a backward
   * search.
   * @param {Session} s
   * @param {Browser} browser
   * @param {boolean} backward
   */
  #resume(s, browser, backward) {
    if (s.browser !== browser || !s.findbar || s.accepting !== null) return;
    s.backward = backward;
    const field = s.findbar._findField;
    field.focus();
    field.select();
    this.onChange();
  }

  /**
   * The selected tab changed. A search whose prompt has not opened yet is cancelled: keys typed
   * from now on are the new tab's, and the prompt would open in a tab no longer shown. An open
   * prompt stays with its tab, as Firefox's find bar does.
   */
  onTabSelect() {
    const s = this.session;
    if (s && !s.findbar && s.browser !== this.#gBrowser().selectedBrowser) {
      this.cancel({ scrollBack: false });
    }
  }

  /**
   * Enter, Esc and the keys typed before the prompt opens. Returns whether the key
   * was ours (consumed).
   * @param {KeyboardEvent} e
   */
  onKeyDown(e) {
    const s = this.session;
    if (!s) return false;
    if (!s.findbar) {
      // Until the prompt opens (Session.findbar): the keys belong to the search, as in Vim.
      if (e.key === "Escape") this.cancel();
      else if (e.key === "Enter") s.queued = "accept";
      else if (e.key === "Backspace") s.buffer = s.buffer.slice(0, -1);
      else if (!e.ctrlKey && !e.altKey && !e.metaKey && [...e.key].length === 1) s.buffer += e.key;
      else return false;
      consume(e);
      this.onChange();
      return true;
    }
    if (this.win.document.activeElement !== s.findbar._findField || !plain(e)) return false;
    if (e.key === "Enter") this.accept();
    else if (e.key === "Escape") this.cancel();
    else return false;
    consume(e);
    return true;
  }

  /**
   * Enter: stay on the match, back to the page. `?` searches forward as it is typed, as the
   * find bar does, and Enter steps back once: the last match before where the search started.
   */
  accept() {
    const s = this.session;
    if (!s?.findbar || s.accepting !== null) return;
    const query = s.findbar._findField.value;
    if (!query) {
      this.cancel();
      return;
    }
    this.last = { query, backward: s.backward };
    if (isPdf(s.browser)) {
      // pdf.js debounces a typed search and closing the bar drops it: search now, as the bar's
      // own Enter does (a "findagain" event, which pdf.js runs at once for a new query).
      // A search hit is a jump: ctrl+o comes back to where it started (pdf-mode decision 9).
      PdfOps.run(s.browser, "jump");
      s.findbar.onFindAgainCommand(s.backward);
      // The finder never reports for pdf.js: the search stays in the status bar as on a page,
      // with pdf.js's own count when the PDF mode reports it (docs/specs/pdf-mode.md 13).
      const uri = s.browser.currentURI?.spec ?? "";
      this.entries.set(s.browser, { query, backward: s.backward, notFound: false, uri });
      this.#finish(s, query, false);
      return;
    }
    const known = this.#known(s.browser, query);
    if (known) {
      this.#finish(s, query, known.notFound ?? false);
      return;
    }
    // The incremental find's result is on its way. Close once it is in: Firefox reopens the
    // find bar when a search fails, and a failed search goes back to where it started (Vim).
    s.accepting = query;
    s.timer = this.win.setTimeout(() => this.#finish(s, query, false), ACCEPT_WAIT_MS);
  }

  /**
   * The finished search's result, if the finder has given it: this query's, or a failed
   * shorter one it extends (the find bar does not search again until the text changes back).
   * @param {Browser} browser
   * @param {string} query
   * @returns {Entry | null}
   */
  #known(browser, query) {
    const entry = this.entries.get(browser);
    if (!entry) return null;
    if (entry.query === query) return entry;
    return entry.notFound && entry.query && query.startsWith(entry.query) ? entry : null;
  }

  /**
   * @param {Session} s
   * @param {string} query
   * @param {boolean} notFound
   */
  #finish(s, query, notFound) {
    if (this.session !== s || !s.findbar) return;
    this.win.clearTimeout(s.timer);
    this.session = null;
    s.findbar.removeEventListener("findbarclose", s.onClose);
    if (notFound) {
      this.entries.set(s.browser, {
        query,
        backward: s.backward,
        notFound: true,
        uri: s.browser.currentURI?.spec ?? "",
      });
      this.#close(s);
    } else {
      // close() makes the finder forget the frame of the match, so n and N would search again
      // from the top frame's selection, forward only (FinderParent.doFind).
      const finder = s.browser.finder;
      const frame = finder._lastFoundBrowsingContext;
      s.findbar.close();
      if (frame && !finder._lastFoundBrowsingContext) finder._lastFoundBrowsingContext = frame;
      // close() sent Finder:FocusContent to this frame (FinderParent.sendMessageToContext).
      VimmaActors.findClosed(frame ?? s.browser.browsingContext);
      // close() focuses the page only while focus is in the find bar (shouldFocusContent); an
      // Enter typed before it took focus, or pdf.js's own close, can leave it in chrome.
      if (this.win.document.activeElement !== s.browser) s.browser.focus();
      // pdf.js has searched already (accept).
      if (s.backward && !isPdf(s.browser)) this.#findAgain(s.browser, query, true);
      // Closing stops a count still running; the status bar wants it.
      else if (!isPdf(s.browser) && !this.entries.get(s.browser)?.total) {
        s.browser.finder.requestMatchesCount(query, { linksOnly: false });
      }
    }
    this.onChange();
  }

  /**
   * Closes the find bar back to where the search started: no match selected, the page
   * scrolled back (unless `scrollBack` is false), focus on the page as it was.
   * @param {Session} s
   * @param {boolean} [scrollBack]
   */
  #close(s, scrollBack = true) {
    const findbar = /** @type {FindBar} */ (s.findbar);
    // Before close(): it forgets the frame that holds the match.
    s.browser.finder.removeSelection();
    // close() would focus the matched link.
    this.suppressFocus = true;
    try {
      findbar.close();
    } finally {
      this.suppressFocus = false;
    }
    s.browser.focus();
    this.#restore(s.browser, scrollBack ? s.mark : Promise.resolve(null));
  }

  /**
   * Esc: close the find bar, unselect the match, scroll back to where the search started.
   * @param {{ scrollBack?: boolean }} [options]
   */
  cancel({ scrollBack = true } = {}) {
    const s = this.session;
    if (!s) return;
    this.win.clearTimeout(s.timer);
    this.session = null;
    this.active.delete(s.browser);
    this.entries.delete(s.browser);
    if (s.findbar) {
      s.findbar.removeEventListener("findbarclose", s.onClose);
      this.#close(s, scrollBack);
    }
    this.onChange();
  }

  /**
   * A click outside the open prompt ends the search as Esc does, as a picker closes, because the
   * user has moved on (docs/specs/m1-find.md). The page stays where it is: the click acts on
   * what is on screen. Focusing the page here comes before the click's own default action, so
   * a click on a field (the address bar, a page's input) still focuses that field.
   * @param {MouseEvent} e
   */
  #onMouseDown(e) {
    const s = this.session;
    if (!s?.findbar || s.findbar.hidden || s.accepting !== null) return;
    if (e.composedPath().includes(s.findbar)) return;
    // A press the tab line takes leaves the search as it is (docs/specs/tab-line-mouse.md 11).
    if (TabLine.get(/** @type {BrowserWindow} */ (this.win))?.takes(e)) return;
    this.cancel({ scrollBack: false });
  }

  /**
   * `n` (`reverse` false) and `N`: the last search again, in its direction or against it.
   * Nothing when it found nothing in this page (no find bar popping up, as Firefox's F3 does).
   * @param {Browser} browser
   * @param {boolean} reverse
   */
  again(browser, reverse) {
    if (this.session) return;
    // Firefox's own find bar (ctrl+f) is open, or was the only search: its query, as Firefox's
    // ctrl+g and F3 ran (docs/specs/firefox-keys.md). Vimma's `/` closes the bar when it ends.
    const tab = this.#gBrowser().getTabForBrowser(browser);
    const findbar = tab ? this.#gBrowser().getCachedFindBar(tab) : undefined;
    if (findbar?._findField.value && (!findbar.hidden || !this.last)) {
      VimmaActors.findStep(browser);
      findbar.onFindAgainCommand(reverse);
      return;
    }
    if (!this.last) return;
    const { query, backward } = this.last;
    const known = this.#known(browser, query);
    if (known?.notFound && known.uri === browser.currentURI?.spec) {
      this.onChange();
      return;
    }
    this.#watch(browser);
    this.active.add(browser);
    this.#findAgain(browser, query, backward !== reverse);
  }

  /**
   * @param {Browser} browser
   * @param {string} query
   * @param {boolean} backward
   */
  #findAgain(browser, query, backward) {
    const gBrowser = this.#gBrowser();
    const tab = gBrowser.getTabForBrowser(browser);
    const findbar = tab && gBrowser.getCachedFindBar(tab);
    if (findbar && isPdf(browser)) {
      findbar._findField.value = query;
      // Since Firefox 160, PdfJsParent opens and focuses a hidden find bar on "findagain", so
      // that Esc can clear pdf.js's highlights. n and N keep it closed, as on a web page: close
      // it again, which gives the focus back to the page (findbar.close, Finder.focusContent).
      const hidden = findbar.hidden;
      PdfOps.run(browser, "jump");
      findbar.onFindAgainCommand(backward);
      if (hidden && !findbar.hidden) findbar.close(true);
      return;
    }
    browser.finder.caseSensitive = isCaseSensitive(query);
    VimmaActors.findStep(browser);
    browser.finder.findAgain(query, backward, false, false);
  }

  /**
   * @param {Browser} browser
   * @param {Session["mark"]} mark
   */
  async #restore(browser, mark) {
    const at = await mark;
    if (at) VimmaActors.scrollTo(browser, at);
    // n after Esc searches from where the page is again. Not awaited, unlike `/`'s (#1307): on a
    // page in the parent process an n could search before the anchor is set, but n comes at
    // human speed after Esc, and the anchor's message is a task away.
    VimmaActors.findAnchor(browser);
  }

  /**
   * The find bar closed by other means (its close button, ctrl+f, a tab closing).
   * @param {Session} session
   */
  #closedElsewhere(session) {
    if (this.session !== session) return;
    this.session = null;
    this.onChange();
  }

  /**
   * The find bar's own events: pdf.js gets smartcase (the bar sends it `caseSensitive: true`
   * in its "auto" mode, PdfJsParent forwards that as is).
   * @param {CustomEvent} e
   */
  #onFindEvent(e) {
    const findbar = /** @type {FindBar} */ (e.target);
    const detail = e.detail;
    if (detail && findbar._typeAheadCaseSensitive === 2) {
      detail.caseSensitive = isCaseSensitive(String(detail.query ?? ""));
    }
  }

  /** @param {Browser} browser */
  #watch(browser) {
    if (this.listeners.has(browser)) return;
    const listener = {
      onFindResult: (/** @type {{ result: number, searchString: string }} */ data) =>
        this.#onResult(browser, data),
      onMatchesCountResult: (
        /** @type {{ searchString: string, current: number, total: number, limit: number }} */ r,
      ) => this.#onCount(browser, r),
      onHighlightFinished() {},
      onCurrentSelection() {},
      shouldFocusContent: () => !this.suppressFocus,
    };
    browser.finder.addResultListener(listener);
    this.listeners.set(browser, listener);
  }

  /** @param {Browser} browser */
  #backward(browser) {
    if (this.session?.browser === browser) return this.session.backward;
    return this.last?.backward ?? false;
  }

  /**
   * @param {Browser} browser
   * @param {{ result: number, searchString: string }} data
   */
  #onResult(browser, data) {
    if (!this.active.has(browser)) return;
    const query = String(data.searchString ?? "");
    const notFound = data.result === FIND_NOTFOUND;
    const old = this.entries.get(browser);
    this.entries.set(browser, {
      query,
      backward: this.#backward(browser),
      notFound,
      current: old?.query === query && !notFound ? (old.current ?? 0) : 0,
      total: old?.query === query && !notFound ? (old.total ?? 0) : 0,
      uri: browser.currentURI?.spec ?? "",
    });
    const s = this.session;
    const waiting = s?.browser === browser ? s.accepting : null;
    if (waiting !== null && (waiting === query || (notFound && waiting.startsWith(query)))) {
      // After the other listeners: the find bar reopens itself on a failure it is told of.
      const session = /** @type {Session} */ (s);
      Promise.resolve().then(() => this.#finish(session, waiting, notFound));
    }
    this.onChange();
  }

  /**
   * @param {Browser} browser
   * @param {{ searchString: string, current: number, total: number, limit: number }} r
   */
  #onCount(browser, r) {
    const query = String(r.searchString ?? "");
    const entry = this.entries.get(browser);
    // Only for the search the finder last answered; a count of 0 also comes for a count that
    // another search interrupted, so it never turns a match into "not found".
    if (!this.active.has(browser) || entry?.query !== query || !r.total) return;
    this.entries.set(browser, { ...entry, current: r.current, total: r.total, limit: r.limit });
    this.onChange();
  }
}

/** @param {Event} e */
function consume(e) {
  e.preventDefault();
  e.stopPropagation();
}
