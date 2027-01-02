/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The hand-off (docs/specs/agent-one-question.md behaviours 5 to 8, decision 10; security.md
// M19, M111, M112, M116): a payment step, or a send of a secret the user entered, that an agent
// tried is refused and its tab handed to the user, and a page an agent shows under a grant is
// offered to the user the same way, with no lock. This
// keeps core's Handoffs for the tabs of every window: the tab line's `▲`, the status bar's count,
// the line agent-ui opens, and the lock ctl/ checks before an agent acts in a tab. A hand-off
// changes no grant and blocks no call: the agent's call has been refused already.

import { Handoffs } from "../core/agent-handoff.mjs";
import { actingName } from "../core/agent-prompt.mjs";
import { AgentGate } from "./AgentGate.sys.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";

import type { HandoffKind, HandoffWhat } from "../core/agent-handoff.mjs";
import type { ConnId } from "../core/agent.mjs";

type Tab = MozTabbrowserTab;

/** A new hand-off, for the notice, the line and the desktop notification. */
export type HandoffEvent = { kind: "handed"; tab: Tab; what: HandoffWhat } | { kind: "changed" };

const book = new Handoffs<Tab>();
const listeners: Set<(event: HandoffEvent) => void> = new Set();
/** Tabs whose selection and close end their hand-off. */
const watched: WeakSet<Tab> = new WeakSet();
/** Windows whose page loads and tab selections end the hand-off of a tab the user has visited. */
const progress: WeakSet<BrowserWindow> = new WeakSet();

function changed(event: HandoffEvent = { kind: "changed" }) {
  for (const fn of listeners) {
    try {
      fn(event);
    } catch (e) {
      console.error("vimma: hand-off listener failed", e);
    }
  }
}

/** Whether `conn` holds a grant now. */
const hasGrant = (conn: ConnId) => AgentGate.grants().some((g) => g.conn === conn);
/** Whether any agent holds a grant now: while one does, a lock made under a grant holds. */
const anyGrant = () => AgentGate.grants().length > 0;

/** Whether the user is looking at `tab`: selected in the window in front. */
function inView(tab: Tab) {
  const win = tab.ownerDocument.defaultView as unknown as BrowserWindow;
  return tab.selected && Services.focus.activeWindow === win;
}

function watch(tab: Tab) {
  const win = tab.ownerDocument.defaultView as unknown as BrowserWindow;
  if (!progress.has(win)) {
    progress.add(win);
    win.gBrowser.addTabsProgressListener({
      onLocationChange(
        b: MozBrowser,
        wp: nsIWebProgress | null,
        _r: unknown,
        _l: unknown,
        flags: number,
      ) {
        // A load after the user's visit counts toward the end; a fragment or pushState is no load.
        if (!wp?.isTopLevel || flags & Ci.nsIWebProgressListener.LOCATION_CHANGE_SAME_DOCUMENT) {
          return;
        }
        const t = win.gBrowser.getTabForBrowser(b);
        if (t && book.get(t)) {
          book.loaded(t);
          changed();
        }
      },
    });
    // The user leaving a visited tab, once a page has loaded there, ends its hand-off: the
    // payment's own redirects load while the user is still there.
    win.gBrowser.tabContainer.addEventListener("TabSelect", () => {
      for (const t of win.gBrowser.tabs) if (!t.selected && book.get(t)) book.left(t);
      changed();
    });
  }
  if (watched.has(tab)) return;
  watched.add(tab);
  tab.addEventListener("TabSelect", () => {
    if (!book.get(tab)) return;
    book.selected(tab);
    changed();
  });
  tab.addEventListener(
    "TabClose",
    () => {
      book.closed(tab);
      changed();
    },
    { once: true },
  );
}

export const AgentHandoff = {
  /**
   * A payment step of `conn` in `tab`, or a send of a secret the user entered (behaviour 6), was
   * refused, or `conn` showed the tab under a grant (`kind` show, behaviour 8): the tab is handed
   * to the user. A tab already handed over announces nothing again (behaviour 7).
   * @param pay  what core's payment check found: the control's words or the keys, its frame's
   *   site, the tab's when that frame is of another site, and the total the page states; `kind`:
   *   what the user is left, a payment when not given; `url`, `offTask` and `secrets`: a shown
   *   page's address and what its question would have warned of
   * @param index  the tab's place in the agent workspace, as the call's question would show it
   */
  hand(
    conn: ConnId,
    tab: Tab,
    pay: {
      text?: string;
      site: string;
      top?: string;
      total?: string;
      keys?: string;
      kind?: HandoffKind;
      url?: string;
      offTask?: true;
      secrets?: { password: boolean; card: boolean };
    },
    index?: number,
  ) {
    if (tab.closing) return;
    const label = AgentGate.labelOf(conn);
    let host = "";
    try {
      host = tab.linkedBrowser.currentURI.host;
    } catch {
      // no host: about: and data: pages
    }
    const what: HandoffWhat = {
      ...(pay.kind && pay.kind !== "payment" ? { kind: pay.kind } : {}),
      who: actingName(label ?? { client: "" }, conn),
      ...(Number.isInteger(index) ? { index } : {}),
      title: String(tab.label ?? ""),
      host,
      site: pay.site,
      ...(pay.top ? { top: pay.top } : {}),
      ...(pay.text ? { text: pay.text } : {}),
      ...(pay.keys ? { keys: pay.keys } : {}),
      ...(pay.total ? { total: pay.total } : {}),
      ...(pay.url ? { url: pay.url } : {}),
      ...(pay.offTask === true ? { offTask: true as const } : {}),
      ...(pay.secrets
        ? { secrets: { password: !!pay.secrets.password, card: !!pay.secrets.card } }
        : {}),
    };
    if (!book.hand(tab, { conn, what }, Date.now(), hasGrant(conn))) return;
    watch(tab);
    // The user is on the tab already: nothing to go to, but the notice still says why it stopped.
    // A page shown there needs no word: the user sees it.
    if (inView(tab)) {
      book.selected(tab);
      if (what.kind === "show") {
        changed();
        return;
      }
    }
    changed({ kind: "handed", tab, what });
  },

  /** Whether the agents' acting calls in `tab` are refused (behaviour 7). */
  locked(tab: Tab): boolean {
    return book.locked(tab, anyGrant);
  },

  /** Whether `tab` carries `▲` in the tab line. */
  marked(tab: Tab): boolean {
    return book.marked(tab);
  },

  /** The tabs that wait for the user, oldest first. */
  waiting(): Tab[] {
    return book.waiting().filter((t) => !t.closing);
  },

  /** The tabs whose line is still offered, oldest first. */
  lines(): Tab[] {
    return book.lines().filter((t) => !t.closing);
  },

  /** The tab that has waited longest, for `ctrl+b shift+a`, or null. */
  oldest(): Tab | null {
    return this.waiting()[0] ?? null;
  },

  /** The connection that handed `tab` over, or null. */
  conn(tab: Tab): ConnId | null {
    return book.get(tab)?.conn ?? null;
  },

  /** What was handed over in `tab`, or null. */
  what(tab: Tab): HandoffWhat | null {
    return book.get(tab)?.what ?? null;
  },

  /** The line of `tab` was answered `n`, Esc or Enter, or timed out. */
  later(tab: Tab) {
    book.later(tab);
    changed();
  },

  /**
   * `y` on the line: the window shows the agent workspace with `tab` selected, through the same
   * switch as a shown page (mcp-drive D2), so `ctrl+^` goes back.
   * @returns why not, or null
   */
  go(tab: Tab): string | null {
    if (tab.closing) return "the tab is closed";
    const win = tab.ownerDocument.defaultView as unknown as BrowserWindow;
    const ww = WindowWorkspaces.get(win);
    const refused = ww ? ww.showTab(tab) : "no workspaces in that window";
    if (refused) return refused;
    // Selected already: no TabSelect comes.
    if (tab.selected) book.selected(tab);
    changed();
    return null;
  },

  /** @param fn  told of each new hand-off and each change */
  addListener(fn: (event: HandoffEvent) => void) {
    listeners.add(fn);
  },

  removeListener(fn: (event: HandoffEvent) => void) {
    listeners.delete(fn);
  },
};
