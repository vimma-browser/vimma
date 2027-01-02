/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Agents acting on a page of the agent workspace (docs/specs/mcp-forms.md). `elements` lists an
// agent tab's buttons, fields, links and other clickable elements on screen with hint labels
// (F2-F7; security.md M25, M31): collected under the tab's own key in each frame's child, which
// keeps the agent's elements apart from the user's hint mode (F4), described there with
// sensitive fields' values left out (F6), labelled and written out by core (agent-act.ts),
// inside the untrusted-content delimiters. Nothing on the page is touched: no element is
// focused, clicked or changed, and the tab is never selected or shown. agent-page-commands.mts
// asked first, and puts the labels into AgentDrive's store, where `f<label>` follows only links
// (F3).
//
// `activate` clicks one of those elements (F8-F11, F16; security.md M26, M28, M29): the frame's
// child checks it is still what the user was asked about and calls its `click()`, never an event
// through the widget or nsIDOMWindowUtils, so the page gets no user activation. Before the
// click the tab is marked in the parent, so that a form submission there afterwards, from any
// frame and however started, without the user's own activation and other than the one the
// question allowed, is cancelled at its request; the result names the hosts of those, whether a
// page loaded, and a dialog the page opened, which no agent answers. When no page loaded, the
// child compares the page with its state just before the click and the result names, in fixed
// words, what changed in place (#510), so an agent never reads an in-place update as a failure.
//
// `fill` sets fields of that list (F12-F14; security.md M27) as form autofill does: the field's
// child checks that it is still what the question showed and not sensitive, just before each
// set, and sets it with `setUserInput`, a select's own end of a user's choice, or a checkbox's
// `click()`, never focusing it. The tab is marked first, as for a click, and a submission the
// question allowed (a submit button's click, or the form's default submission) runs last.
//
// `payment` and `sent` say what a step's checkpoint shows (docs/specs/mcp-checkpoints.md;
// security.md M28, M33): whether it may pay, by a card field in any frame of the tab or the
// pressed control's words, with the total the page states, and what a submission sends.

import {
  AGENT_ELEMENTS,
  actRefusal,
  agentElementList,
  filterAgentElements,
  resolveAgentMatch,
  fillRefusal,
  fillSecret,
  pressRefusal,
  labelAgentElements,
  labelRefusal,
} from "../core/agent-act.mjs";
import {
  hasPayPhrase,
  isPayStep,
  mayPay,
  pageText,
  statedTotal,
} from "../core/agent-checkpoint.mjs";
import { AGENT_WAITS } from "../core/agent-wait.mjs";
import { ACTIVATE_CHANGES } from "../core/control.mjs";
import { ELEMENT_REPLY_CAPS } from "../core/agent-element.mjs";
import { cutTo, shown } from "../core/agent-keys.mjs";
import { wrapUntrusted } from "../core/agent.mjs";
import { NOT_LOADED, errorPageText, loadErrorOf } from "../core/load-errors.mjs";
import { AgentActors } from "../actors/AgentActors.sys.mjs";
import { VimmaActors } from "../actors/VimmaActors.sys.mjs";
import type { ListedField } from "../core/agent-site-notes.mjs";
import type { HintTarget } from "../actors/VimmaActors.sys.mjs";
import type {
  ActTarget,
  AgentMatch,
  FillTarget,
  PressKey,
  PressTarget,
} from "../core/agent-act.mjs";
import { HINT_REPLY_MAX_TARGETS } from "../core/hints.mjs";
import type { InspectFacts } from "../core/agent-inspect.mjs";
import type { OffscreenCount } from "../core/hints.mjs";
import type { SentFields } from "../core/agent-checkpoint.mjs";

const lazy = {} as Lazy<"clearTimeout" | "setTimeout">;

/**
 * Why an element of the agent's list is no longer there: its frame shows another document (a
 * new page loaded), or the page removed it (agent-browser-parity behaviour 3).
 */
const goneOf = (target: HintTarget) =>
  target.bc.currentWindowGlobal === target.wg ? "gone" : "new-page";
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** How long the page's frames may take to answer: a hung content process must not hold a call. */
const COLLECT_TIMEOUT_MS = 5000;
/** The kinds the actor gives a widget that takes keys (actors/agent-fields.mts, ELEMENT_ROLES). */
const KEY_WIDGETS: ReadonlySet<string> = new Set(["widget", "slider"]);
/** How long a click's call waits for a page it started (mcp-drive D13, mcp-forms F11). */
const LOAD_TIMEOUT_MS = 20000;
/**
 * The longest a wait goes without looking at the tab again: the user's input in it and a
 * dialog it opened are seen within this, and a load's progress events wake it sooner.
 */
const TICK_MS = 100;
/** The document each payment step was checked on, for site notes (behaviour 6). */
const payDocs: WeakMap<object, number> = new WeakMap();
/**
 * How long after a step ran the submission its question allowed stays open when the step has
 * started no load (security.md M28): the second it always had.
 */
const ALLOW_MS = 1000;
/** How much longer than its own limit a frame's answer may take to reach the parent. */
const ANSWER_MS = 500;
/** A dialog's text in the result, in code points (F11). */
const DIALOG_TEXT_MAX = 200;
/** The page dialogs a result names, by the prompt service's type (F11). */
const DIALOGS = {
  alert: "alert",
  alertCheck: "alert",
  confirm: "confirm",
  confirmCheck: "confirm",
  confirmEx: "confirm",
  prompt: "prompt",
} as Record<string, string>;

/**
 * `v`'s property `key`, or undefined when `v` is no object or has none: a dialog's subject is
 * commonDialog.xhtml's window (CommonDialog.sys.mjs notifies with its `ui.prompt`), whose
 * `Dialog` holds the prompt's arguments, read as the page gave them.
 */
const fieldOf = (v: unknown, key: string): unknown =>
  typeof v === "object" && v !== null ? (Reflect.get(v, key) as unknown) : undefined;

const sleep = (ms: number) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

/** `promise`, or `fallback` after `ms`. */
const bounded = <T,>(promise: Promise<T>, fallback: T, ms: number): Promise<T> =>
  Promise.race([promise, sleep(ms).then(() => fallback)]);

/**
 * Resolves at the first of: a progress event of `browser`'s page (a load starting, committing
 * or stopping, a location change), `ms` passing, or `wake` resolving; so a wait reacts to a
 * load at once without asking the tab every few milliseconds.
 */
function nextEvent(browser: MozTabBrowser, ms: number, wake?: Promise<unknown>): Promise<void> {
  // documentGlobal, not ownerGlobal: Firefox renamed it, and the old name reads undefined.
  const tabs = browser.documentGlobal?.gBrowser;
  return new Promise((resolve) => {
    let timer = 0;
    const done = () => {
      lazy.clearTimeout(timer);
      try {
        tabs?.removeTabsProgressListener(listener);
      } catch {
        // the window is closing
      }
      resolve();
    };
    const listener = {
      onStateChange: (b: MozBrowser) => b === browser && done(),
      onLocationChange: (b: MozBrowser) => b === browser && done(),
    };
    timer = lazy.setTimeout(done, Math.max(0, ms));
    try {
      tabs?.addTabsProgressListener(listener);
    } catch {
      // no tab browser: the timer alone wakes the wait
    }
    wake?.then(done, done);
  });
}

/**
 * A URI's site, its registrable domain (eTLD+1, mcp-drive D18); its host when it has none.
 */
function uriSite(uri: nsIURI | null | undefined) {
  try {
    return Services.eTLD.getBaseDomain(uri);
  } catch {
    return String(uri?.asciiHost ?? "");
  }
}

/** A URI's host, or "" for one without a host. */
function uriHost(uri: nsIURI | null | undefined) {
  try {
    return String(uri?.host ?? "");
  } catch {
    return "";
  }
}

/**
 * The host of a frame of another site than the tab's page, or "" when there is no frame, it is of
 * the same site, or either has no host (about:blank and about:srcdoc frames take their parent's
 * origin; data: and blob: frames name none), so that the tab's host is named as before.
 * @param wg the frame's document, or none
 */
function otherSiteHost(wg: WindowGlobalParent | null | undefined, tabUri: nsIURI | null) {
  try {
    const frameUri = wg?.documentURI;
    const host = uriHost(frameUri);
    if (!host || !uriHost(tabUri)) return "";
    return uriSite(frameUri) === uriSite(tabUri) ? "" : host;
  } catch {
    return "";
  }
}

/**
 * Where a link a click would follow goes, against the tab's page (F10): another site, or not a
 * web page at all. `javascript:` runs in the page and loads nothing, so it counts as neither.
 */
function linkWhere(browser: MozTabBrowser, href: string | undefined) {
  if (href === undefined) return { crossSite: false, otherScheme: false };
  let uri: nsIURI;
  try {
    uri = Services.io.newURI(href);
  } catch {
    return { crossSite: false, otherScheme: true };
  }
  if (uri.schemeIs("javascript")) return { crossSite: false, otherScheme: false };
  if (!uri.schemeIs("http") && !uri.schemeIs("https")) {
    return { crossSite: false, otherScheme: true };
  }
  return { crossSite: uriSite(uri) !== uriSite(browser.currentURI), otherScheme: false };
}

/**
 * What an element list says of where a link goes without its href (lean-page-reading Design 12):
 * the host of a link to another site, the scheme of one that is no web page, `invalid:` for an
 * href that is no URL, or nothing for a link of the page's own site, as F10 decides it
 * (`linkWhere`), so that the list tells the agent which links `vimma_activate` refuses. The host
 * is the ASCII one, so that a name spelled in look-alike letters reads as what it is; the scheme
 * is the parsed URL's, never words of the page's href.
 */
function linkSite(browser: MozTabBrowser, href: string | undefined): string | undefined {
  if (href === undefined) return undefined;
  const { crossSite, otherScheme } = linkWhere(browser, href);
  if (!crossSite && !otherScheme) return undefined;
  let uri: nsIURI;
  try {
    uri = Services.io.newURI(href);
  } catch {
    // linkWhere refuses it as no web page; a scheme read off it would pass for one.
    return "invalid:";
  }
  return crossSite ? uri.asciiHost : `${uri.scheme}:`;
}

/**
 * Each tab's running click, so that two calls on one tab never share its mark: the next waits
 * for the last to settle (F16).
 */
const running: WeakMap<MozBrowser, Promise<unknown>> = new WeakMap();

/**
 * The frames of each tab whose rich text editors an agent's fill wrote in (agent-browser-parity
 * P15): a click in another frame asks them what is still there, since a page's script may send
 * it from there (security.md M28, M97).
 */
// Keyed by the tab's browser id, which a browser swapped into another window keeps.
const editorFrames: Map<number, Set<CanonicalBrowsingContext>> = new Map();

/** The top document's id. */
const docOf = (browser: MozBrowser) =>
  browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0;

/** @param s well-formed, so the reply is one line vimma-ctl's parser takes */
const wf = (s: unknown) => String(s ?? "").toWellFormed();

/**
 * A web page (mcp-drive D12): a tab moved into the agent workspace may show a file, about: or
 * the start page, which is not the agent's to act on.
 */
const onTheWeb = (principal: nsIPrincipal | null | undefined) =>
  !!principal?.isContentPrincipal && (principal.schemeIs("http") || principal.schemeIs("https"));

/**
 * A document's site, from its principal (mcp-drive D18): a srcdoc or about:blank frame inherits
 * its parent's, which its URI does not say. Empty when it has none.
 */
function siteOf(principal: nsIPrincipal | null | undefined) {
  try {
    return String(principal?.baseDomain || principal?.host || "");
  } catch {
    return "";
  }
}

/** The principal's host, or "". */
function hostOf(principal: nsIPrincipal | null | undefined) {
  try {
    return String(principal?.asciiHost ?? "");
  } catch {
    return "";
  }
}

type FillResult =
  | { refused: string; filled: number; changed?: boolean; navigated?: boolean; blocked?: string }
  | {
      filled: number;
      reset?: string[];
      navigated: boolean;
      loading: boolean;
      dialog?: { type: string; text: string };
      blocked?: string;
      stopped?: "in-use";
    };

/** A field `fill` sets: its label, element, value, and what the question showed of it. */
type FillStep = {
  label: string;
  target: HintTarget;
  value: string | boolean;
  expect: { field: string; type: string | null };
};
type FillAsked = {
  submit: {
    by: "click" | "form";
    target: HintTarget;
    submit: { method: string; action: string };
  } | null;
  inUse: () => boolean;
  still: () => boolean;
  /** Every submission passes while it runs (AgentActors.agentMark). */
  open?: boolean;
};

/** The browser's top document and URL now. */
const pageOf = (browser: MozBrowser) => ({
  doc: docOf(browser),
  url: String(browser.currentURI?.spec ?? ""),
});

/** The browser's top document's title now, as the tab and the result show it. */
const titleOf = (browser: MozBrowser) => String(browser.contentTitle ?? "");

/**
 * Watches for a tab-modal dialog the page of `browser` opens (F11): the first one's type and
 * text, inside the untrusted-content delimiters.
 */
function watchDialogs(browser: MozTabBrowser) {
  const top = browser.browsingContext;
  const seen: { dialog: { type: string; text: string } | null; stop: () => void } = {
    dialog: null,
    stop: () => Services.obs.removeObserver(observer, "common-dialog-loaded"),
  };
  const observer = (subject: unknown) => {
    try {
      const args = fieldOf(fieldOf(subject, "Dialog"), "args") ?? fieldOf(subject, "args");
      const owner = fieldOf(args, "owningBrowsingContext");
      if (seen.dialog || fieldOf(owner, "top") !== top) return;
      const type = DIALOGS[String(fieldOf(args, "promptType"))];
      if (!type) return;
      const text = wf(cutTo(shown(String(fieldOf(args, "text") ?? "")), DIALOG_TEXT_MAX));
      seen.dialog = { type, text: wrapUntrusted(text) };
    } catch {
      // not a dialog of this tab
    }
  };
  Services.obs.addObserver(observer, "common-dialog-loaded");
  return seen;
}

/**
 * The page after an agent's step: whether a new document loaded and is still loading, the
 * dialog it opened, the first submission Vimma stopped, and why the wait stopped early.
 */
function afterStep(
  browser: MozTabBrowser,
  before: { doc: number },
  dialog: { type: string; text: string } | null,
  blocked: string[],
  stopped: "in-use" | undefined,
) {
  return {
    navigated: docOf(browser) !== before.doc,
    loading: !!browser.webProgress?.isLoadingDocument,
    ...(dialog ? { dialog } : {}),
    ...(blocked.length ? { blocked: blocked[0] } : {}),
    ...(stopped ? { stopped } : {}),
  };
}

export const AgentAct = {
  /**
   * Asks the top document of `browser` whether it is ready (AgentActors.agentQuiet with
   * `ready`), bounded in the parent as well: a page that busy-loops holds its own process, and
   * with it the child's limits, but never the call past `until`.
   * @param until ms since the epoch
   */
  askReady(browser: MozTabBrowser, until: number) {
    return bounded(
      AgentActors.agentQuiet(browser.browsingContext, {
        ready: true,
        quiet: AGENT_WAITS.readyQuiet,
        still: 0,
        max: AGENT_WAITS.readyBusy,
        until,
      }),
      null,
      Math.max(0, until - Date.now()),
    );
  },

  /**
   * Waits until the page of `browser` that `accept` takes is ready (mcp-drive D13, mcp-forms
   * F11; issue #579): it has finished loading, or its DOMContentLoaded has fired and it has
   * not changed for a moment since (AGENT_WAITS.readyQuiet, at most readyBusy). A page that
   * says it is complete while the tab still loads is the one before a load on its way, so the
   * wait goes on to the next. Never past `until`.
   * @param accept whether the top document is the page waited for
   * @param until ms since the epoch
   * @returns whether it was ready in time
   */
  async ready(
    browser: MozTabBrowser,
    accept: (wg: WindowGlobalParent) => boolean,
    until: number,
  ): Promise<boolean> {
    /** the document last asked whether it is ready */
    let asked: WindowGlobalParent | null = null;
    /** the document that answered it is ready */
    let readyDoc: WindowGlobalParent | null = null;
    /** the pending answer, which wakes the wait once */
    let wake: Promise<unknown> | undefined;
    for (;;) {
      const wg = browser.browsingContext?.currentWindowGlobal;
      if (wg && accept(wg)) {
        // The tab's own state answers first: a page that finished loading is ready whatever
        // its process says, or does not say.
        if (!(browser.webProgress?.isLoadingDocument ?? true)) return true;
        if (readyDoc === wg) return true;
        if (asked !== wg) {
          asked = wg;
          const w = this.askReady(browser, until).then((r) => {
            // A page complete while the tab still loads is the one before the next load.
            if (asked === wg && r && r.state !== "complete") readyDoc = wg;
            if (wake === w) wake = undefined;
          });
          wake = w;
        }
      }
      if (Date.now() > until) return false;
      await nextEvent(browser, Math.min(TICK_MS, until - Date.now() + 1), wake);
    }
  },

  /**
   * Waits until the page `browser` shows is ready, as `ready` judges a new page, before a
   * `vimma_elements` list of it (issue #2806): a `vimma_open` returns once its tab shows the
   * page, which can be before the page's body has come. A tab not loading answers at once, and so
   * does a page already complete while the tab loads the next one: that page is listed as it is,
   * and the list's own check refuses it once the next one replaces it. A document that replaces
   * the one waited for (a reload, an open of the same address) is waited for in turn. A closed
   * tab ends the wait, for the list's own check to refuse. Never past `until`.
   * @param until ms since the epoch
   * @returns false when the page was still loading at `until`
   */
  async shownReady(browser: MozTabBrowser, until: number): Promise<boolean> {
    /** the document last asked whether it is ready, asked once as in `ready` */
    let asked: WindowGlobalParent | null = null;
    for (;;) {
      const wg = browser.browsingContext?.currentWindowGlobal;
      if (!wg || !(browser.webProgress?.isLoadingDocument ?? false)) return true;
      if (wg !== asked) {
        asked = wg;
        // Null once the time is out, or when the document went away meanwhile.
        const ready = await this.askReady(browser, until);
        if (ready && browser.browsingContext?.currentWindowGlobal === wg) return true;
        if (ready) continue;
      }
      if (Date.now() >= until) return false;
      await nextEvent(browser, Math.min(TICK_MS, until - Date.now()));
    }
  },

  /**
   * Whether a step pays (docs/specs/mcp-checkpoints.md C5, C6, narrowed by
   * docs/specs/agent-one-question.md decision 4; security.md M111), and what its refusal and
   * hand-off show (C7): the tab's page shows a payment card field in any frame, or the control
   * the step presses has a pay phrase in its text, accessible name, title or value while the page
   * states a total before it. Nothing on the page changes.
   * @param step `target`: the element of the agent's `vimma_elements` it presses (`form`:
   *   through its form's default button); `text`: what the control says, as the parent knows it
   *   (a link of `f`'s list); `keys`: a key step's keys, shown when there is no text; `frame`:
   *   the WindowGlobalParent of a link of `f`'s list, which has no `target`
   * @returns `site`: the host of the control's frame; `top`: the tab's host, when that frame is
   *   of another site
   */
  async payment(
    browser: MozTabBrowser,
    {
      target = null,
      by = "click",
      text = "",
      keys = "",
      frame = null,
    }: {
      target?: HintTarget | null;
      by?: "click" | "form";
      text?: string;
      keys?: string;
      frame?: WindowGlobalParent | null;
    },
  ): Promise<{ text: string; site: string; top?: string; total?: string; keys?: string } | null> {
    // The tab's document the step is checked on (site notes behaviour 6): a refusal is noted only
    // while it still shows.
    const doc = Number(browser.browsingContext?.currentWindowGlobal?.innerWindowId ?? 0);
    const [cards, info] = await Promise.all([
      AgentActors.agentCards(browser, COLLECT_TIMEOUT_MS),
      target
        ? bounded(AgentActors.agentPayInfo(target, by), null, COLLECT_TIMEOUT_MS)
        : bounded(
            AgentActors.agentPageTotal(browser).then((total) => ({
              texts: [],
              ...(total ? { total } : {}),
            })),
            null,
            COLLECT_TIMEOUT_MS,
          ),
    ]);
    // A control whose words did not come back is judged by what the parent knows of it.
    const texts = [text, ...(info?.texts ?? [])];
    // A control in a payment provider's frame states no total of its own: the shop's page does
    // (agent-one-question decision 4). A read that did not come back fails closed (M111).
    let pageTotal: string | undefined;
    if (!cards && !info?.total && target && info && texts.some(hasPayPhrase)) {
      pageTotal =
        (await bounded(AgentActors.agentPageTotal(browser), null, COLLECT_TIMEOUT_MS)) ?? undefined;
    }
    const found = info?.total ?? pageTotal;
    if (!isPayStep({ cards, texts, total: found, unread: !info })) return null;
    const shownText = pageText(texts.find((t) => pageText(t)) ?? "");
    const total = statedTotal(found);
    const tabHost = uriHost(browser.currentURI);
    // A control in a frame of another site, such as a payment provider's hosted frame, pays that
    // site: the question names it, then the tab's (mcp-checkpoints Behaviour 3).
    const frameHost = otherSiteHost(target?.wg ?? frame, browser.currentURI);
    const payStep = {
      text: wf(cutTo(shownText, AGENT_ELEMENTS.text)),
      site: wf(frameHost || tabHost),
      ...(frameHost ? { top: wf(tabHost) } : {}),
      ...(total ? { total: wf(total) } : {}),
      ...(!shownText && keys ? { keys } : {}),
    };
    payDocs.set(payStep, doc);
    return payStep;
  },

  /** The tab's top document a payment step was checked on (site notes behaviour 6), or 0. */
  payDoc(pay: object) {
    return payDocs.get(pay) ?? 0;
  },

  /**
   * Where a step's control is, as a refusal and a hand-off name it (agent-one-question behaviours
   * 5 and 6): the host of its frame, and the tab's when that frame is of another site.
   */
  stepSite(browser: MozTabBrowser, target: HintTarget): { site: string; top?: string } {
    const tabHost = uriHost(browser.currentURI);
    const frameHost = otherSiteHost(target.wg, browser.currentURI);
    return { site: wf(frameHost || tabHost), ...(frameHost ? { top: wf(tabHost) } : {}) };
  },

  /**
   * Whether a double-click's element may pay by the wider test (security.md M110): a card field
   * on the page, or pay words on the element whether or not the page states a total.
   */
  async mayPay(browser: MozTabBrowser, target: HintTarget, text: string): Promise<boolean> {
    const [cards, info] = await Promise.all([
      AgentActors.agentCards(browser, COLLECT_TIMEOUT_MS),
      bounded(AgentActors.agentPayInfo(target, "click"), null, COLLECT_TIMEOUT_MS),
    ]);
    return mayPay({ cards, texts: [text, ...(info?.texts ?? [])] });
  },

  /**
   * What the agent's fills left in the document of `target`, for the question of a click a
   * script may send them from (docs/specs/agent-typed-sends.md Y1, Y2), or null when the page
   * did not say in time.
   */
  async typed(target: HintTarget) {
    const typed = await bounded(AgentActors.agentTyped(target), null, COLLECT_TIMEOUT_MS);
    if (!typed) return null;
    return {
      ...typed,
      fields: typed.fields.map((f) => ({
        ...f,
        name: wf(f.name),
        ...(f.value !== undefined ? { value: wf(f.value) } : {}),
      })),
    };
  },

  /**
   * The text the agent's fills inserted in rich text editors of the tab's frames other than
   * `target`'s (agent-browser-parity P15), one reply a frame, null for one that did not say in
   * time; only the frames a fill wrote an editor in are asked.
   */
  async typedElsewhere(browser: MozBrowser, target: HintTarget): Promise<(SentFields | null)[]> {
    const frames = editorFrames.get(browser.browserId);
    if (!frames) return [];
    for (const bc of frames) if (bc.isDiscarded) frames.delete(bc);
    if (!frames.size) editorFrames.delete(browser.browserId);
    const others = [...frames].filter((bc) => bc !== target.bc);
    if (!others.length) return [];
    const replies = await AgentActors.agentTypedEditors(others, COLLECT_TIMEOUT_MS);
    return replies.map((r) =>
      r
        ? {
            ...r,
            fields: r.fields.map((f) => ({
              ...f,
              name: wf(f.name),
              ...(f.value !== undefined ? { value: wf(f.value) } : {}),
            })),
          }
        : null,
    );
  },

  /**
   * The password and payment card fields `browser`'s page shows, for a show's or a payment's
   * question (docs/specs/agent-task-sites.md T7).
   */
  secretFields(browser: MozBrowser) {
    return AgentActors.agentSecretFields(browser, COLLECT_TIMEOUT_MS);
  },

  /**
   * What a submission by the control `target` presses sends, for its question (docs/specs/
   * mcp-checkpoints.md Behaviour 4), or null when the page did not say in time; `skip`: the
   * fields the same call fills, which its question shows with their new values.
   */
  async sent(
    target: HintTarget,
    by: "click" | "form",
    skip: HintTarget[] = [],
  ): Promise<SentFields | null> {
    const ids = skip.filter((t) => t.bc === target.bc && t.gen === target.gen).map((t) => t.id);
    const sent = await bounded(AgentActors.agentSent(target, by, ids), null, COLLECT_TIMEOUT_MS);
    if (!sent) return null;
    return {
      ...sent,
      fields: sent.fields.map((f) => ({
        ...f,
        name: wf(f.name),
        ...(f.value !== undefined ? { value: wf(f.value) } : {}),
      })),
    };
  },

  /**
   * The element a label names, as it is now, if an agent may click it (F4, F9, F10; security.md
   * M29): what the question shows, or why it is refused. Nothing on the page changes.
   */
  async clickable(
    browser: MozTabBrowser,
    target: HintTarget,
    label: string,
  ): Promise<{ element: ActTarget } | { refused: string }> {
    if (!onTheWeb(target.wg?.documentPrincipal) || !onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "elements are clicked only on http and https pages: open one with vimma_open",
      };
    }
    const element = await bounded(AgentActors.agentInspect(target), null, COLLECT_TIMEOUT_MS);
    if (!element) return { refused: "the page did not answer in time: try again" };
    if (!element.alive) return { refused: labelRefusal(label, goneOf(target)) };
    const refused = actRefusal(label, element, linkWhere(browser, element.href));
    if (refused) return { refused };
    // A destination cut to the child's cap could not be shown, nor matched at its request.
    if (element.submit && element.submit.action.length >= ELEMENT_REPLY_CAPS.action) {
      return {
        refused:
          "that form's destination is too long to show, so nothing was asked: tell the user, who can send it in Vimma",
      };
    }
    // Page strings for the question, as the list shows them (security.md M31).
    const text = cutTo(
      shown(element.text ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      AGENT_ELEMENTS.text,
    );
    return { element: { ...element, text } };
  },

  /**
   * The element a label names, as it is now, if an agent may send it `key` (docs/specs/
   * agent-browser-parity.md P16; security.md M108): only on an http or https page, never to a
   * password, one-time-code, payment card or file field, nor to an element the page removed,
   * hid or disabled; what the question shows, with Enter's submission, or why it is refused.
   * Nothing on the page changes.
   */
  async pressable(
    browser: MozTabBrowser,
    target: HintTarget,
    label: string,
    key: PressKey,
  ): Promise<{ element: PressTarget } | { refused: string }> {
    if (!onTheWeb(target.wg?.documentPrincipal) || !onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "keys go only to elements of http and https pages: open one with vimma_open",
      };
    }
    const element = await bounded(
      AgentActors.agentPressTarget(target, key),
      null,
      COLLECT_TIMEOUT_MS,
    );
    if (!element) return { refused: "the page did not answer in time: try again" };
    if (!element.alive) return { refused: labelRefusal(label, goneOf(target)) };
    const refused = pressRefusal(label, element, key);
    if (refused) return { refused };
    // A destination cut to the child's cap could not be shown, nor matched at its request.
    if (element.submit && element.submit.action.length >= ELEMENT_REPLY_CAPS.action) {
      return {
        refused: "that form's destination is too long to show; no key was sent: ask the user",
      };
    }
    // Page strings for the question, as the list shows them (security.md M31).
    const text = cutTo(
      shown(element.text ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      AGENT_ELEMENTS.text,
    );
    return { element: { ...element, text } };
  },

  /**
   * Whether the element a label names is still in its document and rendered, for an image of it
   * (agent-browser-parity behaviour 9): the refusal of a label that no longer works, or null.
   * Nothing on the page changes.
   */
  async shown(target: HintTarget, label: string): Promise<string | null> {
    const element = await bounded(AgentActors.agentInspect(target), null, COLLECT_TIMEOUT_MS);
    if (!element) return "the page did not answer in time: try again";
    if (!element.alive) return labelRefusal(label, goneOf(target));
    return element.hidden ? labelRefusal(label, "hidden") : null;
  },

  /**
   * The fixed facts about the element a label names, for an agent's `vimma_inspect`
   * (docs/specs/agent-browser-parity.md P22; security.md M105): only on an http or https page,
   * as a click's, and only while it is still the element listed; a hidden one is read, since
   * whether it shows is one of the facts. Its frame is given COLLECT_TIMEOUT_MS to answer, so a
   * page's process that never answers cannot hold the call. Nothing on the page changes.
   */
  async inspect(
    browser: MozTabBrowser,
    target: HintTarget,
    label: string,
  ): Promise<{ facts: InspectFacts } | { refused: string }> {
    if (!onTheWeb(target.wg?.documentPrincipal) || !onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "elements are inspected only on http and https pages: open one with vimma_open",
      };
    }
    const facts = await bounded(AgentActors.agentFacts(target), undefined, COLLECT_TIMEOUT_MS);
    if (facts === undefined) return { refused: "the page did not answer in time: try again" };
    if (facts === null) {
      return { refused: "Vimma could not read this element: call vimma_elements again" };
    }
    if (!facts.alive) return { refused: labelRefusal(label, goneOf(target)) };
    return { facts };
  },

  /**
   * The element a label names, as it is now, if an agent may hover it (docs/specs/hover.md
   * decision 9; security.md M67): only on an http or https page, and only while it is still the
   * element listed; nothing else about it is refused, since a hover does none of what makes
   * clicking a field, a file input, a disabled control or a link to another site dangerous.
   * What the question shows. Nothing on the page changes.
   */
  async hoverable(
    browser: MozTabBrowser,
    target: HintTarget,
    label: string,
  ): Promise<{ element: { kind: string; text: string } } | { refused: string }> {
    if (!onTheWeb(target.wg?.documentPrincipal) || !onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "elements are hovered only on http and https pages: open one with vimma_open",
      };
    }
    const element = await bounded(AgentActors.agentInspect(target), null, COLLECT_TIMEOUT_MS);
    if (!element) return { refused: "the page did not answer in time: try again" };
    if (!element.alive) return { refused: labelRefusal(label, goneOf(target)) };
    // agent-browser-parity behaviour 4: nothing the page does not show is hovered.
    if (element.hidden) return { refused: labelRefusal(label, "hidden") };
    // The list's kind (hover for what only hovering does something with); its text as now, as
    // the list shows page strings (security.md M31).
    const kind = target.info?.kind ?? element.kind ?? "click";
    const text = cutTo(
      shown(element.text ?? "")
        .replace(/\s+/g, " ")
        .trim(),
      AGENT_ELEMENTS.text,
    );
    return { element: { kind, text } };
  },

  /**
   * Clicks `target`'s element in the background (F8, F11, F16; security.md M26, M28), once
   * `clickable` said it may be and the user allowed it, then waits for a page the click started
   * (up to 20 s), a dialog it opened, or the user starting to use the tab; when none came, what
   * changed in place (`changed`).
   * @param asked `submit`: the submission the question named; `hover`: hover the element
   *   instead (docs/specs/hover.md decision 9); `still`: whether it may still run; `double`: a
   *   double-click (agent-browser-parity P17), whose result says `once` when the page let only
   *   its first press run
   */
  activate(
    browser: MozTabBrowser,
    target: HintTarget,
    asked: {
      label: string;
      submit: { method: string; action: string } | null;
      href: string | null;
      inUse: () => boolean;
      hover?: boolean;
      press?: PressKey;
      still?: () => boolean;
      typed?: number;
      double?: boolean;
      labels?: ReadonlyMap<string, HintTarget> | null;
      open?: boolean;
    },
  ): Promise<
    | { refused: string; blocked?: string }
    | {
        navigated: boolean;
        loading: boolean;
        dialog?: { type: string; text: string };
        blocked?: string;
        stopped?: "in-use";
        changed?: string[];
        on?: string[];
        focused?: string;
        once?: true;
      }
  > {
    const last = running.get(browser) ?? Promise.resolve();
    const run = last.then(() => this.activateNow(browser, target, asked));
    running.set(
      browser,
      run.catch(() => {}),
    );
    return run;
  },

  /**
   * `activate`, once no other click runs on the tab.
   * @param asked `typed`: the generation of the document's typed fields the question showed
   *   (docs/specs/agent-typed-sends.md Y4); `hover`: an agent's hover of the element
   *   (docs/specs/hover.md decision 9) in place of the click, waited for and reported the same
   *   way; `still`: whether it may still run, checked just before
   */
  async activateNow(
    browser: MozTabBrowser,
    target: HintTarget,
    {
      label,
      submit,
      href,
      inUse,
      hover = false,
      press,
      still = () => true,
      typed,
      double = false,
      labels = null,
      open = false,
    }: {
      label: string;
      submit: { method: string; action: string } | null;
      href: string | null;
      inUse: () => boolean;
      hover?: boolean;
      press?: PressKey;
      still?: () => boolean;
      typed?: number;
      double?: boolean;
      labels?: ReadonlyMap<string, HintTarget> | null;
      open?: boolean;
    },
  ): Promise<
    | { refused: string; blocked?: string }
    | {
        navigated: boolean;
        loading: boolean;
        dialog?: { type: string; text: string };
        blocked?: string;
        stopped?: "in-use";
        changed?: string[];
        on?: string[];
        focused?: string;
        once?: true;
      }
  > {
    const before = { ...pageOf(browser), title: titleOf(browser) };
    // A hover is marked too, with no submission allowed: one its handlers try is stopped (M67).
    const marked = await bounded(AgentActors.agentMark(browser, submit), false, COLLECT_TIMEOUT_MS);
    if (!marked) return { refused: "the page did not answer in time: try again" };
    // Checked again just before the step is sent: it may have waited behind another step.
    if (!still())
      return {
        refused:
          "the hover was released before it ran, so nothing was hovered: call vimma_hover again",
      };
    if (hover && inUse())
      return {
        refused:
          "the user started using the tab, so nothing was hovered: try again later, or work in another agent tab",
      };
    const dialogs = watchDialogs(browser);
    try {
      // M117: opened here, inside the try whose finally settles it, so that it never outlives
      // the call; a hover's mark never opens: what its handlers send is stopped (M67).
      if (open && !hover) AgentActors.agentOpen(browser);
      // The child clicks nothing once this call has stopped waiting for its answer.
      const until = Date.now() + COLLECT_TIMEOUT_MS - 1000;
      const reply = await bounded(
        hover
          ? AgentActors.agentHover(target, { until })
          : press
            ? AgentActors.agentPress(target, { key: press, submit, until, typed })
            : AgentActors.agentActivate(target, { submit, href, until, typed, double }),
        "gone",
        COLLECT_TIMEOUT_MS,
      );
      if (reply === "hidden") return { refused: labelRefusal(label, reply) };
      if (reply === "gone") return { refused: labelRefusal(label, goneOf(target)) };
      if (reply === "changed") {
        return {
          refused: press
            ? "the element changed since it was asked about; no key was sent: call vimma_elements again"
            : "the element changed since it was asked about; nothing was clicked: call vimma_elements again",
        };
      }
      const stopped = await this.waitForPage(browser, before, dialogs, inUse, target);
      const outcome =
        stopped === "skipped"
          ? "skipped"
          : await bounded(AgentActors.agentClickOutcome(target), "clicked", COLLECT_TIMEOUT_MS);
      const blocked = AgentActors.agentSettle(browser);
      if (stopped === "skipped" || outcome === "skipped") {
        // The page's handlers of the mouse events ran: what they tried to submit is still said.
        return {
          refused: hover
            ? "the element went away before it was hovered; nothing was hovered: call vimma_elements again"
            : press
              ? "the element changed as the key was sent; no key was sent: call vimma_elements again"
              : "the element changed as it was clicked; nothing was clicked: call vimma_elements again",
          ...(blocked.length ? { blocked: blocked[0] } : {}),
        };
      }
      const changed = stopped
        ? null
        : await this.changesAfter(browser, before, dialogs, target, labels);
      // A submission the page tried by itself during that wait was stopped too: it is said.
      blocked.push(...AgentActors.agentSettle(browser));
      const after = {
        ...afterStep(browser, before, dialogs.dialog, blocked, stopped),
        // agent-browser-parity P17: the second press of a double-click did not run; a frame's
        // `once` for a single click is not believed.
        ...(double && outcome === "once" ? { once: true as const } : {}),
      };
      return after.navigated || after.loading || !changed ? after : { ...after, ...changed };
    } finally {
      // On every path: no allowance outlives its call.
      AgentActors.agentSettle(browser);
      dialogs.stop();
    }
  },

  /**
   * Waits after an agent's step for a page it started (up to 20 s, until that page is ready:
   * `ready`), a dialog it opened, or the user starting to use the tab (F11, F27). A step that
   * has started no load is done once its frame's page has settled (issue #579): it has not
   * changed for a quiet period and no request the step started is open, waited for in the
   * page's process (AgentActors.agentQuiet; core AGENT_WAITS). That wait begins once the step
   * ran there: the child clicks or submits after its reply, and a busy process runs it later.
   * Counted from the reply, the call could end before the click, and with it the one
   * submission the question allowed (security.md M28), which would then be cancelled as the
   * page's own. A submission the step makes starts its load in the same process before the
   * quiet period ends, and that load goes over the same IPC channel ahead of the child's
   * answer, so the wait sees it and goes on for the page. A step the child skipped ends the
   * wait at once (`skipped`): the page changed the element as it was pressed, and the
   * allowance must close before the page can put it back and submit by itself. An address
   * changed in place (history.pushState, a fragment) waits a tick for a load, then settles too.
   * @param step the element the child clicks or submits after its reply; null when the step had
   *   run before its reply
   */
  async waitForPage(
    browser: MozTabBrowser,
    before: { doc: number; url: string },
    dialogs: { dialog: { type: string; text: string } | null },
    inUse: () => boolean,
    step: HintTarget | null = null,
  ): Promise<"in-use" | "skipped" | undefined> {
    const start = Date.now();
    const deadline = start + LOAD_TIMEOUT_MS;
    let started = false;
    /** When the step ran in the page's process (0: not yet). */
    let ranAt = step ? 0 : start;
    let withdrawn = false;
    /** the step's frame settling, once asked */
    let settling: Promise<unknown> | null = null;
    let settled = false;
    /** the new document last asked whether it is ready */
    let asked: WindowGlobalParent | null = null;
    let ready = false;
    /** When the address was first seen changed in place with no load (0: not seen). */
    let inPlaceAt = 0;
    /** what wakes the wait besides the tab's progress */
    let wake: Promise<unknown> | undefined;
    /**
     * `p` wakes the wait once, when it settles: a promise that has settled already would wake
     * every turn in a microtask and starve the event loop the load needs.
     */
    const arm = (p: Promise<unknown>) => {
      const w = p.then(() => {
        if (wake === w) wake = undefined;
      });
      wake = w;
    };
    for (;;) {
      if (dialogs.dialog) return undefined;
      if (inUse()) return "in-use";
      const loading = !!browser.webProgress?.isLoadingDocument;
      const now = pageOf(browser);
      if (loading || now.doc !== before.doc || now.url !== before.url) started = true;
      if (started) {
        // A load that ended on the address it started from was stopped (a cancelled submission);
        // once the address has changed in place, the page's own address no longer says so.
        const back = now.url === before.url && !inPlaceAt;
        if (!loading && (now.doc !== before.doc || back)) return undefined;
        if (!loading) {
          // The address changed in place (history.pushState) and nothing loads yet: the tab's
          // location change reaches the parent before the start of a load the same handler
          // goes on to make (a form.submit() after the pushState), and the allowance that ends
          // with this wait must still be open for it. A load that starts later than a tick is
          // cancelled, which fails closed. Counted once per wait, so a page that keeps changing
          // its address cannot stretch it.
          if (!inPlaceAt) inPlaceAt = Date.now();
          const left = inPlaceAt + TICK_MS - Date.now();
          if (left > 0) {
            await nextEvent(browser, left, wake);
            continue;
          }
          // No load came: the allowance closes now, and the step's frame settles as after any
          // click that changed its page in place (#1805), since a single-page app renders the
          // view of the address it pushed a moment later. The frame's settle counts from the
          // step, so its bound holds (core AGENT_WAITS.busy); the parent's own guard on that
          // answer adds at most this tick and ANSWER_MS.
          if (!withdrawn) {
            withdrawn = true;
            AgentActors.agentWithdraw(browser);
          }
          // A fill that sent nothing waits for no page of its own (#579), only for a load its
          // fields started: it has no step to settle.
          if (settled || !step) return undefined;
          if (!settling) {
            settling = this.settle(browser, step, deadline).then(() => {
              settled = true;
            });
            arm(settling);
          }
          if (Date.now() >= deadline) return undefined;
          await nextEvent(browser, TICK_MS, wake);
          continue;
        }
        const wg = browser.browsingContext?.currentWindowGlobal;
        if (ready && wg === asked) return undefined;
        if (now.doc !== before.doc && wg && !wg.isInitialDocument && wg !== asked) {
          asked = wg;
          ready = false;
          arm(
            this.askReady(browser, deadline).then((r) => {
              // A page complete while the tab still loads is the one before the next load.
              if (asked === wg && r && r.state !== "complete") ready = true;
            }),
          );
        }
      } else if (!ranAt) {
        // A process that does not answer has its step taken as run, as a hung page's would be.
        const outcome = step
          ? await bounded(AgentActors.agentClickOutcome(step), "clicked", 1000)
          : "clicked";
        if (outcome === "skipped") return "skipped";
        if (outcome !== "pending" || Date.now() - start >= COLLECT_TIMEOUT_MS) ranAt = Date.now();
        else await sleep(10);
        continue;
      } else if (settled) {
        return undefined;
      } else {
        // A step that started no load within the allowance's second has no submission of its
        // own to make: the allowance closes then, as it did before the wait became the page's,
        // so a page that keeps the wait going does not keep it open (security.md M28).
        if (!withdrawn && Date.now() - ranAt >= ALLOW_MS) {
          withdrawn = true;
          AgentActors.agentWithdraw(browser);
        }
        if (!settling) {
          settling = this.settle(browser, step, deadline).then(() => {
            settled = true;
          });
          arm(settling);
        }
      }
      if (Date.now() >= deadline) return undefined;
      await nextEvent(browser, TICK_MS, wake);
    }
  },

  /**
   * Resolves once the page of `browser` has gone AGENT_WAITS.listQuiet since its last change,
   * counted from the step's own settle of the page when there was one, with no request open that
   * it started since the step began; or listStill when it has not changed at all; for at most
   * listBusy (docs/specs/agent-browser-parity-2.md behaviour 22, decision 28). A step's element
   * list is made only then, so that a view a script draws after a request or a timer is the one
   * listed, not the one before it. A frame that cannot say gives no wait of its own; the bound
   * holds in the parent too, as for settle.
   */
  async listSettle(browser: MozTabBrowser) {
    const until = Date.now() + AGENT_WAITS.listBusy;
    await bounded(
      AgentActors.agentQuiet(browser.browsingContext, {
        after: true,
        net: true,
        quiet: AGENT_WAITS.listQuiet,
        still: AGENT_WAITS.listStill,
        max: AGENT_WAITS.listBusy,
        until,
      }),
      null,
      AGENT_WAITS.listBusy + ANSWER_MS,
    );
  },

  /**
   * Resolves once the frame of the step's element (the tab's top frame when there is none) has
   * settled (core AGENT_WAITS: quiet, still, busy). A frame that cannot say, having no actor or
   * no longer its document, is given the time a page that changed nothing would be.
   */
  async settle(browser: MozTabBrowser, step: HintTarget | null, until: number) {
    const from = Date.now();
    const bc = step && step.bc.currentWindowGlobal === step.wg ? step.bc : browser.browsingContext;
    // Bounded here too: the child's own limits hold only while its page lets its process run.
    const r = await bounded(
      AgentActors.agentQuiet(bc, {
        net: true,
        quiet: AGENT_WAITS.quiet,
        still: AGENT_WAITS.still,
        max: AGENT_WAITS.busy,
        until,
      }),
      null,
      Math.max(0, Math.min(AGENT_WAITS.busy + ANSWER_MS, until - from)),
    );
    if (!r) await sleep(Math.max(0, Math.min(from + AGENT_WAITS.still, until) - Date.now()));
  },

  /**
   * After a click that started no load (#510): which parts of the page changed in place, asked
   * of the clicked element's frame once it has settled (`waitForPage`), which waited past a
   * hidden tab's one-second timer clamp for a page that had not changed yet, so the result
   * never says "nothing changed" of a page that updated itself a moment late. The top
   * document's title and address are compared here (#1791): the result shows both, so a click
   * that changed only one of them must not read as one that did nothing. A widget's state that
   * changed names the listed elements it turned on or focused by their labels in `labels`, the
   * connection's list the step's target came from (#2618); one not in it is not named. Null
   * when a page or a dialog of the browser came instead, or the frame cannot say.
   */
  async changesAfter(
    browser: MozTabBrowser,
    before: { doc: number; url: string; title: string },
    dialogs: { dialog: { type: string; text: string } | null },
    target: HintTarget,
    labels: ReadonlyMap<string, HintTarget> | null = null,
  ): Promise<{ changed: string[]; on?: string[]; focused?: string } | null> {
    // A URL the page's script changed (history.pushState) loads nothing: its changes count.
    const moved = docOf(browser) !== before.doc;
    if (dialogs.dialog || moved || browser.webProgress?.isLoadingDocument) return null;
    const inFrame = await bounded(AgentActors.agentChanges(target), null, 1000);
    if (!inFrame) return null;
    // Read after the frame's answer: a title the page set before it reached the parent first,
    // over the same channel (WindowGlobalParent's documentTitle).
    const now = pageOf(browser);
    const here = [
      ...(titleOf(browser) !== before.title ? ["title"] : []),
      ...(now.url !== before.url ? ["url"] : []),
    ];
    const changed = ACTIVATE_CHANGES.filter((w) => inFrame.changed.includes(w) || here.includes(w));
    // The label of the element at `id` in the target's frame's list, as of the same list.
    const labelAt = (id: number) => {
      for (const [label, t] of labels ?? []) {
        if (t.bc === target.bc && t.wg === target.wg && t.gen === target.gen && t.id === id) {
          return label;
        }
      }
      return null;
    };
    const on = inFrame.on.map(labelAt).filter((l): l is string => l !== null);
    const focused = inFrame.focused === null ? null : labelAt(inFrame.focused);
    return {
      changed,
      ...(on.length ? { on } : {}),
      ...(focused !== null ? { focused } : {}),
    };
  },

  /**
   * The field a label names, as it is now, if an agent may fill it with `value` (F4, F6, F13;
   * security.md M27): what the question shows (its name and how it is set), or why it is
   * refused. Nothing on the page changes.
   */
  async fillable(
    browser: MozTabBrowser,
    target: HintTarget,
    label: string,
    value: string | boolean,
  ): Promise<{ field: FillTarget; name: string } | { refused: string; secret?: string }> {
    if (!onTheWeb(target.wg?.documentPrincipal) || !onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "fields are filled only on http and https pages: open one with vimma_open",
      };
    }
    const field = await bounded(
      AgentActors.agentInspectFill(target, value),
      null,
      COLLECT_TIMEOUT_MS,
    );
    if (!field) return { refused: "the page did not answer in time: try again" };
    if (!field.alive) return { refused: labelRefusal(label, goneOf(target)) };
    const refused = fillRefusal(label, field, value);
    if (refused) {
      // docs/specs/agent-site-notes.md behaviour 7: which secret stopped it, for the site's note.
      const secret = field.alive && !field.hidden ? fillSecret(field) : undefined;
      return { refused, ...(secret ? { secret } : {}) };
    }
    // The field's name for the question, as the list shows page text (security.md M31).
    const name = cutTo(
      shown(field.caption || field.name || "")
        .replace(/\s+/g, " ")
        .trim(),
      AGENT_ELEMENTS.text,
    );
    return { field, name };
  },

  /**
   * Fills fields in the background, in order (F12, F13, F16; security.md M27, M28), once
   * `fillable` said each may be and the user allowed it, then submits their form when the
   * question said so: through `submit.target`'s submit button (`click`) or the form's default
   * submission (`form`). Before each field the tab must still be the agent's (`still`) and not
   * in use; a field that changed since the question stops the call. Then waits as after a click
   * when it submitted or a field's handler started a load; otherwise it returns at once.
   */
  fill(browser: MozTabBrowser, steps: FillStep[], asked: FillAsked): Promise<FillResult> {
    const last = running.get(browser) ?? Promise.resolve();
    const run = last.then(() => this.fillNow(browser, steps, asked));
    running.set(
      browser,
      run.catch(() => {}),
    );
    return run;
  },

  /**
   * `fill`, once no other step runs on the tab.
   */
  async fillNow(
    browser: MozTabBrowser,
    steps: FillStep[],
    { submit, inUse, still, open = false }: FillAsked,
  ): Promise<FillResult> {
    const before = pageOf(browser);
    // No submission is allowed while the fields are set: only the last step's (F15, F16), but
    // for a fill a grant ran unasked in the mode `start` (agent-one-question behaviour 3), whose
    // mark opens inside the try below.
    const marked = await bounded(AgentActors.agentMark(browser, null), false, COLLECT_TIMEOUT_MS);
    if (!marked) return { refused: "the page did not answer in time: try again", filled: 0 };
    const dialogs = watchDialogs(browser);
    let filled = 0;
    const reset: string[] = [];
    /**
     * The call stops at `label`: what happened, how far it got, and `next`, the step after it.
     * `refusal`: a whole refusal, whose own next step stays last (agent-browser-parity
     * behaviour 2).
     */
    const stop = (
      why: string,
      label?: string,
      refusal = false,
      next = "call vimma_elements again before the next fill",
    ) => {
      const blocked = AgentActors.agentSettle(browser);
      const n = `${filled} of ${steps.length} field${steps.length === 1 ? " was" : "s were"}`;
      const at = refusal ? why.lastIndexOf(": ") : -1;
      const [what, step] = at < 0 ? [why, next] : [why.slice(0, at), why.slice(at + 2)];
      return {
        refused: `${label ? `field "${label}" ` : ""}${what}; ${n} filled, nothing more was done: ${step}`,
        filled,
        changed: true,
        navigated: docOf(browser) !== before.doc,
        ...(blocked.length ? { blocked: blocked[0] } : {}),
      };
    };
    try {
      // M117: settled by the finally below, so it never outlives the call.
      if (open) AgentActors.agentOpen(browser);
      let stopped: "in-use" | undefined;
      /** the submit the child runs after its reply */
      let sent: HintTarget | null = null;
      for (const step of steps) {
        if (dialogs.dialog) break;
        if (inUse()) {
          stopped = "in-use";
          break;
        }
        if (!still())
          return stop(
            "the tab changed since the user was asked",
            undefined,
            false,
            "list the tabs again with vimma_tabs",
          );
        // Noted before the set: a click in another frame asks this one what it holds (P15).
        if (step.expect.field === "editable") {
          // Tabs whose frames are all gone (closed) are forgotten here.
          for (const [id, set] of editorFrames) {
            if ([...set].every((bc) => bc.isDiscarded)) editorFrames.delete(id);
          }
          let frames = editorFrames.get(browser.browserId);
          if (!frames) editorFrames.set(browser.browserId, (frames = new Set()));
          frames.add(step.target.bc);
        }
        // The child sets nothing once this call has stopped waiting for its answer.
        const until = Date.now() + COLLECT_TIMEOUT_MS - 1000;
        const reply = await bounded(
          AgentActors.agentFill(step.target, { value: step.value, expect: step.expect, until }),
          "gone",
          COLLECT_TIMEOUT_MS,
        );
        if (reply === "gone" || reply === "hidden") {
          const cause = reply === "hidden" ? reply : goneOf(step.target);
          return stop(labelRefusal(step.label, cause), undefined, true);
        }
        if (reply === "changed") return stop("changed since the user was asked", step.label);
        let outcome = "pending";
        const start = Date.now();
        while (outcome === "pending" && !dialogs.dialog) {
          if (Date.now() - start >= COLLECT_TIMEOUT_MS) break;
          await sleep(10);
          outcome = await bounded(AgentActors.agentFillOutcome(step.target), "pending", 1000);
        }
        if (outcome === "skipped") return stop("changed since the user was asked", step.label);
        if (outcome === "gone") return stop("is gone: its page went away", step.label);
        if (outcome === "pending" && !dialogs.dialog) {
          return stop("did not answer in time", step.label);
        }
        // A dialog the page opened while the field was set: its value is in, its events ran.
        filled++;
        if (outcome === "reset") reset.push(step.label);
      }
      if (submit && filled === steps.length && !dialogs.dialog && !stopped) {
        // The question showed the values the form would send: the page's own are not those.
        if (reset.length) return stop("was put back by the page; the form was not sent", reset[0]);
        if (inUse()) stopped = "in-use";
        else if (!still())
          return stop(
            "the tab changed before the form was sent",
            undefined,
            false,
            "list the tabs again with vimma_tabs",
          );
        else if (!AgentActors.agentAllow(browser, submit.submit)) {
          return stop("the page changed before the form was sent");
        } else {
          const until = Date.now() + COLLECT_TIMEOUT_MS - 1000;
          const reply = await bounded(
            submit.by === "click"
              ? AgentActors.agentActivate(submit.target, {
                  submit: submit.submit,
                  href: null,
                  until,
                })
              : AgentActors.agentSubmit(submit.target, { submit: submit.submit, until }),
            "gone",
            COLLECT_TIMEOUT_MS,
          );
          if (reply !== "ok")
            return stop("the form changed since the user was asked; it was not sent");
          sent = submit.target;
        }
      }
      // A fill that sent nothing waits for no page (issue #579), only for a load its fields'
      // handlers started, so that a submission the page tried meanwhile is named.
      const now = pageOf(browser);
      // The parent learns of a load the fields' handlers started only after it began in the
      // page's process, so the last field's frame is asked too.
      const last = filled ? (steps[filled - 1]?.target ?? null) : null;
      const moving =
        !!browser.webProgress?.isLoadingDocument ||
        now.doc !== before.doc ||
        now.url !== before.url ||
        (!sent &&
          !!last &&
          (await bounded(AgentActors.agentLoading(last), false, COLLECT_TIMEOUT_MS)));
      const waited =
        sent || moving ? await this.waitForPage(browser, before, dialogs, inUse, sent) : undefined;
      // Asked again as a click's outcome is: a busy page can answer the wait's poll too late.
      const skipped =
        waited === "skipped" ||
        (sent !== null &&
          (await bounded(AgentActors.agentClickOutcome(sent), "clicked", COLLECT_TIMEOUT_MS)) ===
            "skipped");
      if (skipped) {
        return stop("the form changed since the user was asked; it was not sent");
      }
      stopped = waited ?? stopped;
      const blocked = AgentActors.agentSettle(browser);
      return {
        filled,
        ...(reset.length ? { reset } : {}),
        ...afterStep(browser, before, dialogs.dialog, blocked, stopped),
      };
    } finally {
      AgentActors.agentSettle(browser);
      dialogs.stop();
    }
  },

  /**
   * The LOAD_ERRORS code of the Firefox error page the browser's top document is, or null
   * (issue #643). The document's URI, not the tab's, which keeps the address that failed: the
   * top window global's, which is the document's from its creation, where the browser's own copy
   * comes with a later location change, after a wait that wakes on the load's end has looked.
   * The browser's is read when there is no window global or it has no document URI yet.
   */
  loadError(browser: MozBrowser) {
    const wg = browser.browsingContext?.currentWindowGlobal;
    return loadErrorOf(String((wg?.documentURI ?? browser.documentURI)?.spec ?? ""));
  },

  /**
   * The elements on screen in `tab`, labelled, as the reply's `elements`, `dropped`,
   * `repeated` and `offscreen` (how many more are above and below, when any are), and with a
   * `query` its matches anywhere on the page, those off screen marked and at most
   * AGENT_ELEMENTS.offscreen, `offscreen` then counting the matches past them
   * (agent-browser-parity P14), with the
   * labels for AgentDrive.remember once the caller has checked the tab again; or why nothing is
   * listed. `query` and `kinds` keep only the matching elements
   * (builtin-agent B2); `seen` gives the lines of the connection's last list of the page's origin,
   * which this one leaves out (agent-speed S4). `site` and `lines` are what the caller keeps for
   * the next list. Labels are counted over the whole page, so a filter or a left-out line never
   * changes another element's label; only the elements the list gave can be clicked by theirs.
   * Without `hrefs`, links are listed without their hrefs (lean-page-reading Design 12).
   * `keep` is the generation of the collection the agent's current labels name, which the frames
   * keep beside this one; `matched` how many elements the filters kept, given or left out;
   * `answered` whether the top frame answered this collection, and `kept` whether every frame
   * that answered still holds the collection of `keep`.
   */
  async elements(
    tab: MozTabbrowserTab,
    {
      query: listQuery,
      kinds: listKinds,
      matches,
      hrefs = true,
      seen,
      keep,
    }: {
      query?: string;
      kinds?: string[];
      /**
       * A step's matches (docs/specs/agent-act-by-match.md): in place of `query` and `kinds`,
       * each searched for as a query is; the list gives each match's one element, or the
       * candidates of the first that is not exactly one, and `resolved` says how each came out.
       */
      matches?: readonly AgentMatch[];
      hrefs?: boolean;
      seen?: (site: string) => Set<string> | undefined;
      keep?: number;
    } = {},
  ): Promise<
    | {
        elements: string;
        dropped: number;
        repeated: string[];
        offscreen?: OffscreenCount;
        alike?: number;
        site: string;
        lines: string[];
        labels: Map<string, HintTarget>;
        matched: number;
        widgets: boolean;
        answered: boolean;
        kept: boolean;
        topFields: ListedField[];
        resolved?: {
          verdict: "one" | "none" | "many";
          count: number;
          complete: boolean;
          label?: string;
        }[];
      }
    | { refused: string }
  > {
    const browser = tab.linkedBrowser;
    const first = matches?.[0];
    const query = first ? first.query : listQuery;
    const kinds = first ? [first.kind] : listKinds;
    // Firefox's error page, named as such (issue #643): "not an http page" sent models back to
    // the same open.
    const failed = AgentAct.loadError(browser);
    if (failed)
      return {
        refused: `${NOT_LOADED}${errorPageText(failed)}: load another address with vimma_open, or tell the user`,
      };
    if (!onTheWeb(browser.contentPrincipal)) {
      return {
        refused: "elements are listed only on http and https pages: open one with vimma_open",
      };
    }
    const late = new Promise((resolve) => lazy.setTimeout(resolve, COLLECT_TIMEOUT_MS, null));
    const offscreen: OffscreenCount = { above: 0, below: 0 };
    const alike = { count: 0 };
    const held: { answered: boolean; kept: boolean; missed?: boolean } = {
      answered: false,
      kept: keep !== undefined,
    };
    const collected = await Promise.race([
      VimmaActors.collectHints(browser, "hint.follow", {
        agent: true,
        elements: true,
        offscreen,
        alike,
        ...(keep !== undefined ? { keep } : {}),
        held,
        // docs/specs/hover.md decision 10: only a list that asks for them has hover targets.
        hoverToo: !!kinds?.includes("hover") || !!matches?.some((m) => m.kind === "hover"),
        // agent-browser-parity-2 behaviour 12: only a list that asks for them has regions.
        regionsToo: !!kinds?.includes("region"),
        // agent-browser-parity P14: a query reaches the whole page; each frame matches what it
        // finds off screen, and the list matches everything again below.
        ...(query !== undefined ? { query, ...(kinds ? { kinds } : {}) } : {}),
        ...(matches && matches.length > 1
          ? { also: matches.slice(1).map((m) => ({ query: m.query, kinds: [m.kind] })) }
          : {}),
      }),
      late,
    ]);
    if (!collected) return { refused: "the page did not answer in time: try again" };
    const targets = (collected as HintTarget[]).filter((t) => t.info);
    const top = browser.browsingContext?.currentWindowGlobal;
    const site = siteOf(top?.documentPrincipal);
    // An element in a frame of another site says so (F5): its text is that site's.
    const items = targets.map((hint) => {
      const principal = hint.wg?.documentPrincipal;
      const frame = hint.wg !== top && siteOf(principal) !== site ? hostOf(principal) : "";
      return {
        rect: hint.rect,
        href: hint.href,
        info: hint.info as NonNullable<HintTarget["info"]>,
        form: hint.form,
        ...(frame ? { frame } : {}),
        ...(hint.offscreen ? { offscreen: true as const } : {}),
        hint,
      };
    });
    const labelled = labelAgentElements(items);
    // P14: the matches off screen past the list's room, of all frames together, are counted
    // with those each frame left out, and not as dropped, which is of the screen's.
    let pastRoom = 0;
    if (query !== undefined) {
      const kept = new Set(labelled.elements.map((e) => e.target));
      for (const item of items) {
        if (!item.offscreen || kept.has(item)) continue;
        pastRoom++;
        if (item.rect.y < 0) offscreen.above++;
        else offscreen.below++;
      }
    }
    // docs/specs/agent-act-by-match.md behaviours 4 to 7 and decision 3: each match counted here,
    // on the checked copies, over everything the collection described; the search is whole only
    // when the top frame answered and every frame below it that was asked did, no frame's walk
    // stopped at its limits, no match lay past the list's room and the collection did not reach
    // its cap of targets.
    const complete =
      held.answered &&
      !held.missed &&
      !offscreen.capped &&
      offscreen.above + offscreen.below === 0 &&
      (collected as HintTarget[]).length < HINT_REPLY_MAX_TARGETS;
    const resolved = matches?.map((m) =>
      resolveAgentMatch(
        items.map((i) => i.info),
        labelled.elements,
        m,
        complete,
      ),
    );
    const open = resolved?.find((r) => r.verdict !== "one");
    const elements = resolved
      ? open
        ? open.verdict === "many"
          ? open.candidates
          : []
        : resolved.map((r) => (r as Extract<typeof r, { verdict: "one" }>).element)
      : filterAgentElements(labelled.elements, { query, kinds });
    // Only for the elements the list keeps: a page may have thousands of links.
    if (!hrefs) {
      for (const { target } of elements) {
        const site = linkSite(browser, target.href);
        if (site) Object.assign(target, { site });
      }
    }
    // The origin, not the site: a list of another host of the same site may differ entirely.
    const origin = String(top?.documentPrincipal?.originNoSuffix ?? "");
    const listedAs = /^https?:\/\//.test(origin) ? origin : "";
    const list = agentElementList(
      // Two matches of a fill that name one element give its line once.
      [...new Set(elements)],
      AGENT_ELEMENTS.bytes,
      listedAs && !matches ? seen?.(listedAs) : undefined,
      { hrefs },
    );
    // The reply is one line: elements past its room are left out, and their labels too.
    return {
      elements: wrapUntrusted(wf(list.text)),
      dropped: labelled.dropped - pastRoom + list.omitted,
      repeated: list.repeated,
      // Nothing off screen is said by saying nothing (behaviour 8); a query's search that
      // stopped at its limit says so (P14).
      ...(offscreen.above + offscreen.below > 0 || (query !== undefined && offscreen.capped)
        ? { offscreen }
        : {}),
      // m1-hints, "Follow-up: parts of a listening container": the nameless elements past the
      // cap of their run, which a query reaches.
      ...(alike.count > 0 ? { alike: alike.count } : {}),
      site: listedAs,
      lines: list.lines,
      labels: new Map(list.given.map((l) => [l.label, l.target.hint])),
      matched: elements.length,
      // docs/specs/agent-tools-core.md behaviour 6: a listed widget that takes keys, by the kind
      // the actor gave it (agent-browser-parity-2 behaviour 1), never by its line's text.
      widgets: list.given.some((e) => KEY_WIDGETS.has(e.target.info.kind)),
      answered: held.answered,
      kept: held.kept,
      // docs/specs/agent-site-notes.md behaviour 4: the top document's fields with their forms,
      // whose search forms witness a search address; their kind, type, name and form only.
      ...(resolved
        ? {
            resolved: resolved.map((r) =>
              r.verdict === "one"
                ? { verdict: r.verdict, count: 1, complete: true, label: r.element.label }
                : r.verdict === "none"
                  ? { verdict: r.verdict, count: 0, complete: true }
                  : { verdict: r.verdict, count: r.count, complete: r.complete },
            ),
          }
        : {}),
      topFields: targets
        .filter((t) => t.wg === top && t.info)
        .map((t) => ({
          kind: t.info!.kind,
          type: t.info!.type,
          name: t.info!.name,
          form: t.form
            ? { method: t.form.method, action: t.form.action, fixed: t.form.fixed === true }
            : null,
        })),
    };
  },
};
