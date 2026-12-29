/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// `vimma_keys`'s steps, run on one agent tab (docs/specs/mcp-drive.md D8, D11, D13, D16;
// security.md M16, M17). Each step is a Vimma action on that tab's <browser>, never a key event:
// no page script sees a keydown, nothing is typed. The tab is never selected, shown or focused,
// and the window's workspace, mode, find bar and hint mode are never touched: scrolls go to the
// top frame without smooth scrolling (a background tab's refresh driver is throttled), finds go
// through the tab's own finder, and history moves within the tab's own session history. Core
// (agent-keys.ts) parsed and whitelisted the steps; agent-page-commands.mts asked first.
//
// `f` lists the tab's visible links with labels (D12, D16; security.md M21), collected under the
// tab's own key so the user's hint mode is left alone, and kept per tab and connection, bound to
// the document they were collected from (for AGENT_LINKS.ttlMs at most; core's labelsCurrent). `f<label>` follows one as a load
// of its href with the page's own principal, in the same tab: no click event fires, so no page
// handler runs (M18). A link to another site is asked as a `vimma_open` of its URL first (D18).
// `vimma_elements` (ctl/AgentAct.sys.mts, docs/specs/mcp-forms.md F3) keeps its labels in the
// same store, each list replacing the other; `f<label>` follows only a link from either, and from
// an element list only while the link is still in the page (F4). `vimma_activate` clicks, and
// `vimma_fill` fills, only an element of a `vimma_elements` list (`element`).

import {
  AGENT_LINKS,
  AGENT_PAGE_URL_MAX,
  SCROLL_TO_LABEL,
  agentLinkList,
  agentTabTitle,
  agentUrl,
  labelAgentLinks,
  labelsCurrent,
} from "../core/agent-keys.mjs";
import { AGENT_ELEMENTS, labelRefusal, regionRefusal } from "../core/agent-act.mjs";
import { isBuiltinConn, wrapUntrusted } from "../core/agent.mjs";
import { isCaseSensitive } from "../core/find.mjs";
import { urlRoot, urlUp } from "../core/pageurl.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import { AgentAct } from "./AgentAct.sys.mjs";
import { AgentShot } from "./AgentShot.sys.mjs";
import type { AgentStep } from "../core/agent-keys.mjs";
import type { HintTarget, ScrollKind } from "../actors/VimmaActors.sys.mjs";
import type { ConnId } from "../core/agent.mjs";

const lazy = {} as Lazy<"setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How long a step waits for the page it loaded (agent-waits' LOAD_TIMEOUT_MS). */
const LOAD_TIMEOUT_MS = 20000;
/** How long a find waits for the finder's answer. */
const FIND_TIMEOUT_MS = 5000;
/** nsITypeAheadFind's results. */
const FIND_NOTFOUND = 1;
const FIND_WRAPPED = 2;

type Tab = MozTabbrowserTab;
type Browser = MozTabBrowser;
type StepResult = { keys: string; action: string; ok: boolean; note?: string };
type FindResult = { query: string; found: boolean; wrapped: boolean };
type KeysResult = {
  url: string;
  title: string;
  loading: boolean;
  scroll: { y: number };
  steps: StepResult[];
  stopped?: "changed" | "in-use" | "timeout" | "denied" | "payment";
  find?: FindResult;
  links?: string;
  dropped?: number;
};
/**
 * One `f`'s or `vimma_elements`' labels: the page they were collected on, when, by which
 * (D12; mcp-forms F3), and for a list, where the top frame was scrolled to (F20).
 */
type LinkSession = {
  mark: { doc: number; url: string };
  at: number;
  source: "links" | "elements";
  byLabel: Map<string, HintTarget>;
  scroll?: { x: number; y: number } | null;
  /**
   * a list's page zoom and viewport size when it was made: a change of either moves the page's
   * elements without a scroll (agent-browser-parity behaviour 9)
   */
  view?: { zoom: number; width: number; height: number } | null;
  /**
   * bound by a match (docs/specs/agent-act-by-match.md), not by a list the connection asked for:
   * no list the user allowed, so it does not let the connection see the page's candidates (M129)
   */
  matched?: boolean;
};
type DriveContext = {
  /** the agent connection: its labels are its own */
  conn: unknown;
  /**
   * asks a cross-site follow of `url` as a `vimma_open` (D18), or runs it under the connection's
   * grant, withdrawn at `until`; null when it may load, else the denial's reason
   */
  askOpen: (url: string, until: number) => Promise<string | null>;
  /** a follow loaded `url`: into `:mcp log`, and a grant's notice names its host (D14, M23) */
  followed: (url: string, keys: string) => void;
  /**
   * a step that acts (a follow, `gu`, `gU`, `H`, `L`) on a page where it pays is refused and its
   * tab handed to the user (docs/specs/agent-one-question.md behaviour 5): null when it may run,
   * else `payment`, or another reason a checker of the step gives. `found`: a follow's link and
   * whether it is from a `vimma_elements` list
   */
  askPay: (
    step: AgentStep,
    index: number,
    found: { target: HintTarget; elements: boolean } | null,
    until: number | undefined,
  ) => Promise<string | null>;
  /** whether the load rate has a slot left, without taking it */
  canLoad: () => boolean;
  /** the tab is still an agent tab (M2), checked before each step */
  stillAgent: () => boolean;
  /** Whether the tab has been handed to the user since the call began (security.md M112). */
  handed?: () => boolean;
  /**
   * loads `url` in the tab as the agent's (its principal, its downloads, a slot of the load
   * rate); false when the rate is used up
   */
  load: (url: string) => boolean;
  /**
   * a history load of `url`: a slot of the load rate, its downloads the agent's; false when the
   * rate is used up
   */
  countLoad: (url: string) => boolean;
  /** ms since the epoch: the call stops here (D15) */
  deadline: number;
};

/** The most the link list may take of the 1 MiB reply line (protocol decision 4). */
const LINKS_BYTES = 768 * 1024;

/** What a step says when a cross-site follow was not allowed, by the denial's reason. */
const NOT_ALLOWED = {
  user: "the user did not allow loading",
  timeout: "no answer in Vimma to loading",
  muted: "this agent is muted in Vimma; it did not load",
  ignored: "the user muted this agent in Vimma until it reconnects; it did not load",
  busy: "too many agent requests wait in Vimma; it did not load",
  cancelled: "the question was withdrawn; it did not load",
} as Record<string, string>;

/** What a step says when the user did not allow it at a payment checkpoint, by the reason. */
const NOT_PAID = {
  user: "the user said no at the payment checkpoint; nothing was loaded",
  timeout: "no answer in Vimma at the payment checkpoint; nothing was loaded",
  muted: "this agent is muted in Vimma; nothing was loaded",
  ignored: "the user muted this agent in Vimma until it reconnects; nothing was loaded",
  busy: "too many agent requests wait in Vimma; nothing was loaded",
  cancelled: "the payment question was withdrawn; nothing was loaded",
  // docs/specs/agent-one-question.md behaviour 5: refused, and the tab handed to the user.
  payment: "a payment step: Vimma never lets an agent pay; nothing was loaded",
} as Record<string, string>;

/**
 * A page links are listed and followed on: a web page (D12). A tab moved into the agent
 * workspace may show a file, about: or the start page, whose principals may load anything.
 */
const onTheWeb = (principal: nsIPrincipal | null | undefined) =>
  !!principal?.isContentPrincipal && (principal.schemeIs("http") || principal.schemeIs("https"));

/** Each connection's labels, per agent tab (D12). */
const sessions: Map<unknown, WeakMap<Browser, LinkSession>> = new Map();

/**
 * A URI's site, its registrable domain (eTLD+1, D18); its host when it has none (an IP address,
 * localhost).
 */
function siteOf(uri: nsIURI | null) {
  try {
    return Services.eTLD.getBaseDomain(uri);
  } catch {
    return String(uri?.asciiHost ?? "");
  }
}

const sleep = (ms: number) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

/** What a label of something other than a link names, in a refused follow (mcp-forms F3). */
const KIND_NAMES = {
  button: "a button",
  field: "a field",
  checkbox: "a checkbox",
  radio: "a radio button",
  select: "a select",
  click: "a clickable element",
  link: "a link without an address",
  // docs/specs/agent-browser-parity-2.md behaviour 4.
  option: "an option",
  tab: "a tab",
  menuitem: "a menu item",
  slider: "a slider",
  widget: "a widget that takes keys",
  // Behaviour 14: a region's label is followed by nothing, even when its element is a link.
  region: "a region",
} as Record<string, string>;

/** How long one query to the page's child may take: a hung content process must not hold a call. */
const ACTOR_TIMEOUT_MS = 5000;

/**
 * `promise`, or `fallback` after ACTOR_TIMEOUT_MS or once `deadline` passed, whichever is first.
 */
function bounded<T>(promise: Promise<T>, fallback: T, deadline: number): Promise<T> {
  const ms = Math.max(0, Math.min(ACTOR_TIMEOUT_MS, deadline - Date.now()));
  return Promise.race([promise, sleep(ms).then(() => fallback)]);
}

/** @param s well-formed, so the reply is one line vimma-ctl's parser takes */
const wf = (s: unknown) => String(s ?? "").toWellFormed();

const SCROLLS = {
  "scroll.down": "down",
  "scroll.up": "up",
  "scroll.left": "left",
  "scroll.right": "right",
  "scroll.half_down": "half_down",
  "scroll.half_up": "half_up",
  "scroll.top": "top",
  "scroll.bottom": "bottom",
} as Record<string, ScrollKind>;

/**
 * What the page is now, to see when a load it started is through: its document, and its URL
 * (a same-document navigation keeps the document).
 */
function pageMark(browser: Browser) {
  return {
    doc: browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0,
    url: String(browser.currentURI?.spec ?? ""),
  };
}

/**
 * Waits until the page left `mark` and is ready (AgentAct.ready: loaded, or past its
 * DOMContentLoaded and quiet a moment; issue #579), or until `until`. An initial about:blank
 * (a process switch makes one in the tab) is a step on the way, not the page.
 * @returns whether it was ready in time
 */
function loaded(
  browser: Browser,
  mark: { doc: number; url: string },
  until: number,
): Promise<boolean> {
  return AgentAct.ready(
    browser,
    (wg: WindowGlobalParent) => {
      const now = pageMark(browser);
      return (now.doc !== mark.doc || now.url !== mark.url) && !wg.isInitialDocument;
    },
    until,
  );
}

/**
 * One find on the tab's own finder, never the window's find bar (D11): resolves with
 * nsITypeAheadFind's result, or null if the finder did not answer.
 */
function findOnce(
  browser: Browser,
  query: string,
  again: boolean,
  backward: boolean,
): Promise<number | null> {
  const finder = browser.finder;
  return new Promise((resolve) => {
    let done = false;
    const listener = {
      // FinderParent passes on the page's process's answer (Finder.sys.mjs onFindResult).
      onFindResult(data: unknown) {
        if (typeof data !== "object" || data === null) return;
        const { searchString, result } = data as { searchString?: unknown; result?: unknown };
        if (done || String(searchString ?? "") !== query) return;
        finish(Number(result));
      },
      onMatchesCountResult() {},
      onHighlightFinished() {},
      onCurrentSelection() {},
      // The agent's find never moves focus into the page (M16).
      shouldFocusContent: () => false,
    };
    const finish = (result: number | null) => {
      done = true;
      finder.removeResultListener(listener);
      resolve(result);
    };
    finder.addResultListener(listener);
    finder.caseSensitive = isCaseSensitive(query);
    // The page's child may give back a focus this step's match takes (VimmaChild, #442).
    VimmaActors.findStep(browser);
    if (again) finder.findAgain(query, backward, false, false);
    else finder.fastFind(query, false, false);
    lazy.setTimeout(() => !done && finish(null), FIND_TIMEOUT_MS);
  });
}

export const AgentDrive = {
  /** Test-only: called after each step with the number of steps done. */
  _onStep: null as ((n: number) => void | Promise<void>) | null,
  /** Test-only: how long `f`'s labels live, in place of AGENT_LINKS.ttlMs. */
  _linkTtlMs: null as number | null,
  /** Test-only: how long a list's labels are drawn, in place of AGENT_ELEMENTS.drawMs. */
  _drawMs: null as number | null,
  /** Test-only: the wait for the page a step loaded. */
  _loaded: loaded,

  /** The connection closed: its labels go. */
  forget(conn: unknown) {
    sessions.delete(conn);
  },

  /**
   * A connection's labels for the page now in `browser`, in place of its last `f`'s or list's
   * (D12; mcp-forms F3).
   * @param scroll the top frame's scroll position when they were collected
   * @param view the page zoom and viewport size then
   * @param matched bound by a match rather than by a list the connection asked for
   */
  remember(
    conn: unknown,
    browser: Browser,
    byLabel: Map<string, HintTarget>,
    source: "links" | "elements",
    scroll: { x: number; y: number } | null = null,
    view: { zoom: number; width: number; height: number } | null = null,
    matched = false,
  ) {
    let labels = sessions.get(conn);
    if (!labels) sessions.set(conn, (labels = new WeakMap()));
    labels.set(browser, {
      mark: pageMark(browser),
      at: Date.now(),
      source,
      byLabel,
      scroll,
      view,
      ...(matched ? { matched } : {}),
    });
  },

  /**
   * The connection's labels for the page now in `browser`, while they are current: collected on
   * this document and URL, and an `f` list less than its lifetime ago (labelsCurrent); else null.
   */
  current(conn: unknown, browser: Browser): LinkSession | null {
    const session = sessions.get(conn)?.get(browser);
    const page = { now: Date.now(), mark: pageMark(browser) };
    return labelsCurrent(session, page, this._linkTtlMs ?? AGENT_LINKS.ttlMs)
      ? (session as LinkSession)
      : null;
  },

  /**
   * The labels of the connection's current `vimma_elements` list of the page now in `browser`,
   * to draw on a screenshot (mcp-forms F20), with the top frame's scroll position when it was
   * listed; null when there is none: `f`'s link list, a list of another page, or one older than
   * AGENT_ELEMENTS.drawMs, whose rects the page may have moved since.
   */
  elementLabels(conn: unknown, browser: Browser) {
    const session = this.current(conn, browser);
    if (session?.source !== "elements") return null;
    if (Date.now() - session.at >= (this._drawMs ?? AGENT_ELEMENTS.drawMs)) return null;
    return {
      byLabel: session.byLabel,
      scroll: session.scroll ?? null,
      view: session.view ?? null,
    };
  },

  /**
   * The generation of the collection behind the connection's current `vimma_elements` list of
   * the page now in `browser`, while it has a label; else undefined. A list whose filters match
   * nothing leaves that list as it was (agent-browser-parity P14, since changed), so the frames
   * keep its collection beside the new one.
   */
  listedGen(conn: unknown, browser: Browser): number | undefined {
    const session = this.current(conn, browser);
    if (session?.source !== "elements") return undefined;
    for (const target of session.byLabel.values()) return target.gen;
    return undefined;
  },

  /**
   * The element a label of the connection's last `vimma_elements` on the page now in `browser`
   * names (mcp-forms F3), for `vimma_activate` and `vimma_fill`; or why there is none. Only a `vimma_elements`
   * list's labels are clicked: it showed the agent each element's kind and details.
   */
  element(
    conn: unknown,
    browser: Browser,
    label: string,
    { acts = false }: { acts?: boolean } = {},
  ): { target: HintTarget } | { refused: string } {
    const session = this.current(conn, browser);
    if (!session) {
      // agent-browser-parity behaviour 3: a list of another document says a new page loaded;
      // none, or an f list past its lifetime, is no list of this page.
      const earlier = sessions.get(conn)?.get(browser)?.mark;
      const now = pageMark(browser);
      const moved = earlier && (earlier.doc !== now.doc || earlier.url !== now.url);
      return { refused: labelRefusal(label, moved ? "new-page" : "unlisted") };
    }
    if (session.source !== "elements") {
      return {
        refused:
          "labels from f's link list are followed with vimma_keys: call vimma_elements to click",
      };
    }
    const target = session.byLabel.get(label);
    if (!target) return { refused: labelRefusal(label, "unlisted") };
    // The element's frame shows another document now.
    if (target.bc.currentWindowGlobal !== target.wg) {
      return { refused: labelRefusal(label, "new-page") };
    }
    // agent-browser-parity-2 behaviour 14, decision 12: a region is listed for its image only.
    if (acts && target.info?.kind === "region") return { refused: regionRefusal(label) };
    return { target };
  },

  /**
   * Forgets the connection's labels for `browser`: its page moved on after a click. What is
   * kept is only that a list was made on a page before, so that a label of it is refused as of
   * an earlier page (agent-browser-parity behaviour 3); no label is left to name an element.
   */
  drop(conn: unknown, browser: Browser) {
    const session = sessions.get(conn)?.get(browser);
    if (!session) return;
    // No document has id -1, so the list is current on no page (labelsCurrent).
    session.mark = { doc: -1, url: session.mark.url };
    session.byLabel = new Map();
  },

  /**
   * The page zoom and viewport size of `browser` (CSS pixels of the chrome), which a list
   * records and an image of one of its elements compares (agent-browser-parity behaviour 9).
   */
  viewOf(browser: Browser) {
    const { width, height } = browser.getBoundingClientRect();
    return { zoom: browser.fullZoom, width, height };
  },

  /** Runs `steps` on `tab`, in order, in the background. */
  async run(
    tab: Tab,
    steps: AgentStep[],
    {
      conn,
      askOpen,
      askPay,
      followed,
      canLoad,
      stillAgent,
      handed,
      load,
      countLoad,
      deadline,
    }: DriveContext,
  ): Promise<KeysResult> {
    const browser = tab.linkedBrowser;
    const done: StepResult[] = [];
    let stopped: KeysResult["stopped"];
    /** the call's last search */
    let last: { query: string; backward: boolean } | null = null;
    let find: FindResult | undefined;
    /** the call's link list */
    let links: { text: string; dropped: number } | undefined;
    let labels = sessions.get(conn);
    if (!labels) sessions.set(conn, (labels = new WeakMap()));
    const ttl = this._linkTtlMs ?? AGENT_LINKS.ttlMs;
    /** Whether `session` still names the links of the page in the tab (D12). */
    const current = (session: LinkSession | undefined) =>
      labelsCurrent(session, { now: Date.now(), mark: pageMark(browser) }, ttl);

    /** Why the call must stop now, or null. */
    const halt = (): KeysResult["stopped"] | null =>
      Date.now() > deadline
        ? "timeout"
        : !stillAgent() || handed?.()
          ? "changed"
          : VimmaHost.inUse(browser) || AgentShot.capturing(browser)
            ? "in-use"
            : null;

    /**
     * A step that may pay asks first (mcp-checkpoints C1, C6): true when it may not run, its note
     * said and the call stopped.
     */
    const payStops = async (
      step: AgentStep,
      index: number,
      found: { target: HintTarget; elements: boolean } | null,
      result: StepResult,
    ) => {
      // A conversation's checkpoint waits until it is answered (agent-chat-v2 V1): it is asked
      // with no `until`, and the call's time limit moves on by the wait, which was the user's.
      const untimed = isBuiltinConn(conn as ConnId);
      const asked = Date.now();
      // The history too: a step back or forward found its entry by index before the question.
      const entries = () => {
        const h = browser.browsingContext?.sessionHistory;
        return h ? `${h.index}/${h.count}` : "";
      };
      const before = { ...pageMark(browser), entries: entries() };
      const refused = await askPay(step, index, found, untimed ? undefined : deadline);
      if (untimed) deadline += Date.now() - asked;
      if (refused === null) {
        // The question took a while: the call may have run out, or the tab moved on. A step
        // reuses what it found before the question (a history entry, a URL up), so the page
        // must still be the one the question showed, however long the user took.
        const now = pageMark(browser);
        const moved =
          now.doc !== before.doc || now.url !== before.url || entries() !== before.entries;
        const why = moved ? "changed" : halt();
        if (!why) return false;
        Object.assign(result, { ok: false, note: "the call stopped while it was asked" });
        stopped = why;
      } else {
        const note = NOT_PAID[refused] ?? `Vimma did not load (${refused})`;
        Object.assign(result, { ok: false, note });
        stopped =
          refused === "payment"
            ? "payment"
            : refused === "cancelled" && Date.now() >= deadline
              ? "timeout"
              : "denied";
      }
      done.push(result);
      return true;
    };

    for (const [index, step] of steps.entries()) {
      const why = halt();
      if (why) {
        stopped = why;
        break;
      }
      const result: StepResult = { keys: step.keys, action: step.action, ok: true };
      const count = step.count ?? 1;
      try {
        const id = step.action;
        // An own key only: core's parse names no other action, and `in` would take an Object
        // prototype's name too.
        const kind = Object.hasOwn(SCROLLS, id) ? SCROLLS[id] : undefined;
        if (id === SCROLL_TO_LABEL) {
          // agent-browser-parity P14: the element of a label of the connection's current
          // element list, a query's match off screen among them, scrolled into view; refused in
          // the one wording of a label that no longer works (behaviours 2 and 3).
          const label = step.label as string;
          const found = this.element(conn, browser, label);
          if ("refused" in found) {
            Object.assign(result, { ok: false, note: found.refused });
          } else {
            const { target } = found;
            const reply = await bounded(AgentActors.agentScrollIntoView(target), "gone", deadline);
            if (reply !== "ok") {
              const cause =
                reply === "hidden"
                  ? "hidden"
                  : target.bc.currentWindowGlobal !== target.wg
                    ? "new-page"
                    : "gone";
              Object.assign(result, { ok: false, note: labelRefusal(label, cause) });
            }
          }
        } else if (kind) {
          const moved = await bounded(
            VimmaActors.scroll(browser, kind, count, { instant: true, top: true }),
            false,
            deadline,
          );
          if (!moved) Object.assign(result, { ok: false, note: "nothing on the page scrolls" });
        } else if (id === "history.back" || id === "history.forward") {
          const history = browser.browsingContext?.sessionHistory;
          const delta = id === "history.back" ? -count : count;
          const here = history ? history.index : 0;
          const target = history ? Math.min(Math.max(here + delta, 0), history.count - 1) : here;
          if (!history || target === here) {
            const where = delta < 0 ? "back to" : "forward to";
            Object.assign(result, { ok: false, note: `no page to go ${where} in this tab` });
          } else if (!/^https?:/i.test(String(history.getEntryAtIndex(target)?.URI?.spec ?? ""))) {
            // An entry the user reached in this tab before it was the agent's (about:, file:).
            Object.assign(result, { ok: false, note: "that history entry is not a web page" });
          } else if (await payStops(step, index, null, result)) {
            break;
          } else if (!countLoad(String(history.getEntryAtIndex(target).URI.spec))) {
            Object.assign(result, {
              ok: false,
              note: "too many loads from this agent in the last minute",
            });
            done.push(result);
            stopped = "denied";
            break;
          } else {
            const mark = pageMark(browser);
            browser.gotoIndex(target);
            if (!(await loaded(browser, mark, Math.min(deadline, Date.now() + LOAD_TIMEOUT_MS)))) {
              result.note = "the page is still loading";
            }
          }
        } else if (id === "page.url_up" || id === "page.url_root") {
          const here = String(browser.currentURI?.spec ?? "");
          const url = id === "page.url_up" ? urlUp(here, count) : urlRoot(here);
          if (!url || !/^https?:/i.test(url)) {
            Object.assign(result, { ok: false, note: "already at the top of the site" });
          } else if (await payStops(step, index, null, result)) {
            break;
          } else {
            const mark = pageMark(browser);
            if (!load(url)) {
              Object.assign(result, {
                ok: false,
                note: "too many loads from this agent in the last minute",
              });
              done.push(result);
              stopped = "denied";
              break;
            }
            if (!(await loaded(browser, mark, Math.min(deadline, Date.now() + LOAD_TIMEOUT_MS)))) {
              result.note = "the page is still loading";
            }
          }
        } else if (id === "hint.follow" && !onTheWeb(browser.contentPrincipal)) {
          Object.assign(result, {
            ok: false,
            note: "links are listed and followed only on http and https pages",
          });
        } else if (id === "hint.follow" && step.label === undefined) {
          // `f`: the visible links, labelled (D12), as the call's link list (D16).
          const targets = await bounded(
            VimmaActors.collectHints(browser, "hint.follow", { agent: true }),
            [],
            deadline,
          );
          const { links: labelled, dropped } = labelAgentLinks(targets);
          // The reply is one line: links past its room are left out, and their labels too.
          const list = agentLinkList(labelled, LINKS_BYTES);
          const listed = labelled.slice(0, labelled.length - list.omitted);
          this.remember(conn, browser, new Map(listed.map((l) => [l.label, l.target])), "links");
          links = { text: wrapUntrusted(wf(list.text)), dropped: dropped + list.omitted };
          if (!labelled.length) result.note = "no links on screen";
        } else if (id === "hint.follow") {
          // `f<label>`: a load of the link's href, never a click (D12, D18; M18).
          const label = step.label as string;
          const session = labels.get(browser);
          const target = current(session) ? session?.byLabel.get(label) : undefined;
          const url = target ? URL.parse(target.href ?? "") : null;
          if (!current(session) || (target && target.bc.currentWindowGlobal !== target.wg)) {
            Object.assign(result, { ok: false, note: "stale labels: send f again" });
          } else if (!target) {
            Object.assign(result, { ok: false, note: `no link has the label "${label}"` });
          } else if (target.kind !== "link" || target.info?.kind === "region") {
            // mcp-forms F3: a label of a button never becomes a load.
            const what = KIND_NAMES[target.info?.kind ?? "click"] ?? "a clickable element";
            const note = `label "${label}" is ${what}, not a link: f follows links only`;
            Object.assign(result, { ok: false, note });
          } else if (
            session?.source === "elements" &&
            !(await bounded(AgentActors.agentElementAlive(target), false, deadline))
          ) {
            // mcp-forms F4: the page replaced the link since it was listed.
            Object.assign(result, {
              ok: false,
              note: labelRefusal(label, "gone"),
            });
          } else if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
            Object.assign(result, { ok: false, note: "only http and https links are followed" });
          } else {
            const wg = target.wg;
            const principal = wg.documentPrincipal;
            let linkable = true;
            try {
              Services.scriptSecurityManager.checkLoadURIWithPrincipal(
                principal,
                url.URI,
                Ci.nsIScriptSecurityManager.DISALLOW_INHERIT_PRINCIPAL,
              );
            } catch {
              linkable = false;
            }
            const elsewhere = linkable && siteOf(url.URI) !== siteOf(browser.currentURI);
            let refused: string | null = null;
            if (!linkable || !onTheWeb(principal)) {
              Object.assign(result, { ok: false, note: "the page may not link there" });
            } else if (!canLoad()) {
              // Before any question: a yes must not end in "too many loads".
              Object.assign(result, {
                ok: false,
                note: "too many loads from this agent in the last minute",
              });
              done.push(result);
              stopped = "denied";
              break;
            } else if (
              await payStops(
                step,
                index,
                { target, elements: session?.source === "elements" },
                result,
              )
            ) {
              break;
            } else if (elsewhere && (refused = await askOpen(url.href, deadline)) !== null) {
              // D18: another site is a vimma_open of its URL; a no stops the call.
              const why = NOT_ALLOWED[refused] ?? `Vimma did not load (${refused})`;
              Object.assign(result, { ok: false, note: `${why} ${wf(url.hostname)}` });
              done.push(result);
              // Withdrawn because the call's 60 s ran out: the call timed out (D15).
              stopped = refused === "cancelled" && Date.now() >= deadline ? "timeout" : "denied";
              break;
            } else if (elsewhere && halt()) {
              // The question took a while: the call may have run out, or the tab moved on.
              Object.assign(result, { ok: false, note: "the call stopped while it was asked" });
              done.push(result);
              stopped = halt() ?? undefined;
              break;
            } else if (!current(session) || target.bc.currentWindowGlobal !== wg) {
              Object.assign(result, { ok: false, note: "stale labels: send f again" });
            } else if (!countLoad(url.href)) {
              Object.assign(result, {
                ok: false,
                note: "too many loads from this agent in the last minute",
              });
              done.push(result);
              stopped = "denied";
              break;
            } else {
              const mark = pageMark(browser);
              labels.delete(browser);
              VimmaActors.loadLink(browser, target, url.URI);
              const until = Math.min(deadline, Date.now() + LOAD_TIMEOUT_MS);
              if (!(await loaded(browser, mark, until))) result.note = "the page is still loading";
              followed(url.href, step.keys);
            }
          }
        } else {
          // find.forward, find.backward, find.next, find.previous (D11).
          const fresh = id === "find.forward" || id === "find.backward";
          if (fresh) last = { query: step.query as string, backward: id === "find.backward" };
          if (!last) {
            Object.assign(result, { ok: false, note: "no search to repeat in this call" });
          } else if (VimmaHost.isFocusedPage(browser)) {
            // The finder focuses a text field its match is in when the page has the user's focus
            // (nsTypeAheadFind), and the page's focus handlers would run (M16): a find runs only
            // in a tab the user's focus is not in.
            Object.assign(result, {
              ok: false,
              note: "the user's focus is in this tab; a find runs only in the background",
            });
          } else {
            const backward = id === "find.previous" ? !last.backward : last.backward;
            let outcome = null;
            for (let i = 0; i < count; i++) {
              if (i > 0 && halt()) break;
              outcome = await findOnce(browser, last.query, !fresh || i > 0 || backward, backward);
              if (outcome === null || outcome === FIND_NOTFOUND) break;
            }
            const found = outcome !== null && outcome !== FIND_NOTFOUND;
            find = { query: wf(last.query), found, wrapped: outcome === FIND_WRAPPED };
            if (!found) {
              Object.assign(result, {
                ok: false,
                note: outcome === null ? "the page did not answer the find" : "not found",
              });
            }
          }
        }
      } catch (e) {
        // Fixed text: an error's message could carry the page's words past the untrusted header.
        console.error("vimma agent-keys:", step.action, e);
        Object.assign(result, { ok: false, note: "Vimma could not run this step" });
      }
      done.push(result);
      await this._onStep?.(done.length);
    }

    // The tab left the agent workspace on the last step: nothing of it is said (M2).
    if (!stillAgent()) {
      return {
        url: "",
        title: "",
        loading: false,
        scroll: { y: 0 },
        steps: done,
        stopped: "changed",
      };
    }
    const out: KeysResult = {
      // Without the page's user name and password (security.md M7, #1209).
      url: wf(agentUrl(browser.currentURI?.spec ?? "", AGENT_PAGE_URL_MAX)),
      title: wf(
        agentTabTitle(
          tab.label,
          tab.labelIsContentTitle,
          String(browser.currentURI?.spec ?? ""),
          // The URL it is loading, as agent-tabs' loadingUrl reads it (that module is
          // restricted): Firefox 163 renames userTypedValue urlbarOverrideValue.
          browser.urlbarOverrideValue ?? browser.userTypedValue,
        ),
      ),
      loading: !!browser.webProgress?.isLoadingDocument || tab.hasAttribute("busy"),
      scroll: {
        y:
          Math.round(
            (await bounded(VimmaActors.scrollFraction(browser), 0, Date.now() + ACTOR_TIMEOUT_MS)) *
              1000,
          ) / 1000,
      },
      steps: done,
    };
    if (stopped) out.stopped = stopped;
    if (find) out.find = find;
    if (links) Object.assign(out, { links: links.text, dropped: links.dropped });
    return out;
  },
};
