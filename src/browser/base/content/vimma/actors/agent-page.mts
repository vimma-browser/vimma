/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent's page work in one frame (docs/specs/mcp-forms.md, docs/specs/mcp-checkpoints.md;
// security.md section 12, M25 to M30): its listed elements, its clicks, fills and submissions
// after the reply with their re-checks, the wait for the page to settle, and its console read.
// VimmaChild owns one per actor and hands it the `Vimma:Agent*` messages; it reads only the
// actor's document, window and manager. An agent's click is the child's press (shared with the
// user's hints), handed in as a callback with the check that the element is still on the page.

import { isSensitiveAutocomplete } from "../core/agent-element.mjs";
import {
  AGENT_CONSOLE,
  DEFAULT_CONSOLE_LEVELS,
  consoleArgsText,
  isConsoleLevel,
  isPressKey,
  PRESS_KEY_EVENTS,
  isExtensionError,
  isExtensionScript,
  newestEntries,
  scriptErrorLevel,
  scriptErrorSource,
} from "../core/agent-act.mjs";
import { redactCut, redactUrl } from "../core/agent-redact.mjs";
import {
  isConsequential,
  mayAllowHere,
  parseSentFields,
  secretSend,
} from "../core/agent-checkpoint.mjs";
import { quietVerdict, textOnPage } from "../core/agent-wait.mjs";
import {
  MAX_STORAGE_ENTRIES,
  MAX_STORAGE_ITEM_CHARS,
  MAX_STORAGE_KEYS,
  storageStrings,
} from "../core/recorded-derive.mjs";
import {
  actTargetOf,
  changeLineOf,
  inspectFactsOf,
  cardFieldShown,
  passwordFieldShown,
  typedEditorsOf,
  typedEntriesOf,
  typedWithSecrets,
  typedValueOf,
  defaultSubmitOf,
  enterSubmitOf,
  fillField,
  fillTargetOf,
  formOf,
  pageChanges,
  pageMarks,
  pageOutlineOf,
  payInfoOf,
  pressTargetOf,
  sensitiveValueShown,
  sentFieldsOf,
  totalBefore,
} from "./agent-fields.mjs";
import { bringIntoView, reachableNow } from "./hint-collect.mjs";

const lazy = {} as Lazy<"setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

const isIndex = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** The parent's number for an agent's step, or -1 without one. */
const stepOf = (asked: { step?: unknown }) => (isIndex(asked.step) ? asked.step : -1);

/**
 * An agent's step that runs after the child's reply (AgentPage #afterReply): the element of
 * the agent's list it acts on, the parent's number for the step (-1 for a fill, which the
 * parent does not number), and its outcome so far.
 */
type AgentStep<T extends string> = {
  gen: number;
  id: number;
  step: number;
  outcome: "pending" | "skipped" | T;
};

/** What the helper needs of the child's private parts. */
export type AgentPageHooks = {
  /**
   * Whether `el` is still in the frame's document, and that document still the frame's
   * (VimmaChild #onPage, security.md M25).
   */
  onPage: (el: Element | null | undefined) => el is Element;
  /**
   * The child's click, as the user's hints make it (M26); `still` is checked after the mouse
   * events, and when false nothing is clicked.
   */
  press: (el: Element, still?: () => boolean, detail?: 1 | 2) => boolean;
  /**
   * The dblclick after an agent's double-click's two presses, dispatched as the page's own
   * (agent-browser-parity P17); whether it was sent.
   */
  dblclick: (el: Element) => boolean;
  /**
   * Runs `fn` as the agent's step: a focus the page makes in listeners it runs as "handling user
   * input" (a checkbox's click()) is not the user's.
   */
  asAgent: <T>(fn: () => T) => T;
  /**
   * The name of the page function the child's test hook names, read only in automation (M28);
   * null otherwise.
   */
  beforeSubmitCheck: () => string | null;
  /**
   * The child's hover as an agent's: the `:hover` lock and the pointer's events, dispatched as
   * the page's own (docs/specs/hover.md decision 3, M67).
   */
  hover: (el: Element) => boolean;
  /** Ends an agent's hover in this document, never the user's; whether there was one. */
  releaseHover: () => boolean;
  /**
   * One event of an agent's key (agent-browser-parity P16; security.md M108), built with the
   * page's own KeyboardEvent and dispatched as the page's script would, so untrusted: whether
   * the page prevented its default, or null when it was not sent.
   */
  key: (
    el: Element,
    type: "keydown" | "keypress" | "keyup",
    fields: { key: string; code: string; keyCode: number; charCode: number },
  ) => boolean | null;
};

/** What the parent may send with an agent's `Vimma:AgentElement`, unchecked. */
type ElementAsk = {
  op: string;
  gen: number;
  id: number;
  submit?: unknown;
  href?: unknown;
  until?: unknown;
  value?: unknown;
  expect?: unknown;
  by?: unknown;
  skip?: unknown;
  step?: unknown;
  typed?: unknown;
  count?: unknown;
  key?: unknown;
};

type StepWatch = {
  doc: Document;
  at: number;
  last: number | null;
  observer: MutationObserver | null;
};

/** Firefox's own pref: a form's navigation runs in a task of its own (nsDocShell::OnFormSubmit). */
const ASYNC_SUBMIT_PREF = "dom.forms.submit_async_navigation";

export class AgentPage {
  #actor: JSWindowActorChild;
  #hooks: AgentPageHooks;
  /**
   * An agent's last `vimma_elements` in this frame (docs/specs/mcp-forms.md F4): beside the
   * user's collection, never in its place, so neither voids the other.
   */
  #agentEls = { gen: -1, els: [] as WeakRef<Element>[] };
  /**
   * The agent's list before the last one, while the parent still names it: a list whose query or
   * kinds matched nothing leaves the agent's labels as they were (agent-browser-parity P14,
   * since changed), and the collection behind it has already replaced `#agentEls` here.
   */
  #agentKept: { gen: number; els: WeakRef<Element>[] } | null = null;
  /**
   * The agent's last click here (docs/specs/mcp-forms.md F8), or its fill's submission (F15): its
   * element and whether it ran or was skipped because the page changed the element before it,
   * or went away.
   */
  #agentClick: AgentStep<"clicked" | "once"> | null = null;
  /**
   * The page as it was just before the agent's last click here (#510), for `changes`: what
   * changed in place when the click loaded no page.
   */
  #agentWatch: { gen: number; id: number; before: ReturnType<typeof pageMarks> } | null = null;
  /**
   * The agent's last fill of one field here (docs/specs/mcp-forms.md F12): its element and
   * whether it is still to run, kept its value, was put back by the page, or was skipped because
   * the field changed or its page went away before it.
   */
  #agentFill: AgentStep<"kept" | "reset"> | null = null;
  /**
   * The fields an agent's fills set in this document (docs/specs/agent-typed-sends.md Y1): a
   * later click a script may send them from asks, unless the user allowed that button with them.
   */
  #typed: Set<Element> = new Set();
  /**
   * The number of the agent's last fill here: a click asked about what was typed names it, and
   * runs, and forgets the fields, only while no fill came after the question (Y4).
   */
  #typedGen = 0;
  /**
   * The value each typed field had when a click the user allowed with it ran (Y4): a field that
   * still holds it is not asked about again.
   */
  #typedSent: WeakMap<Element, string> = new WeakMap();
  /**
   * How to skip each agent step that is still to run after its reply here (#afterReply): the
   * page's trusted `pagehide` skips them all.
   */
  #toRun: Set<() => void> = new Set();
  /**
   * The requests this document had open just before the agent's last click or submission here
   * (issue #579): only the ones the step started keep its wait going, not a page's long poll.
   */
  #netBase = 0;
  /**
   * The changes to this document since the agent's last step here began (`#startStepWatch`).
   */
  #stepWatch: StepWatch | null = null;
  /**
   * The last settle's watch here: when it began and the page's last change it saw, so that a
   * step's list settles on from the step's own changes (docs/specs/agent-browser-parity-2.md
   * behaviour 18) instead of from nothing.
   */
  #lastSettle: { doc: Document; start: number; last: number | null; end: number } | null = null;
  /**
   * The listener that names the agent's own submission to the parent (`#claimSubmission`), kept
   * here while it listens: a docshell holds its progress listeners only weakly.
   */
  #claim: nsIWebProgressListener | null = null;

  /**
   * @param actor  the VimmaChild: its document, window, docshell and manager are read, and its
   *   skipped steps sent to the parent
   */
  constructor(actor: JSWindowActorChild, hooks: AgentPageHooks) {
    this.#actor = actor;
    this.#hooks = hooks;
  }

  /** The agent's last collection here: the child's hint collection reads it. */
  get listed() {
    return this.#agentEls;
  }

  /** Makes `value` the agent's only collection here. */
  set listed(value) {
    this.store(value, undefined);
  }

  /**
   * Makes `listed` the agent's last collection here, keeping the one of generation `keep`, the
   * list the parent's labels name now, should the new list leave those labels as they were;
   * whether this frame had it to keep.
   */
  store(listed: { gen: number; els: WeakRef<Element>[] }, keep: unknown): boolean {
    const was = [this.#agentEls, this.#agentKept].find((c) => isIndex(keep) && c?.gen === keep);
    this.#agentKept = was ?? null;
    this.#agentEls = listed;
    return !!was;
  }

  /** The agent's collection of generation `gen` here, the last or the kept one; else null. */
  #collection(gen: unknown) {
    if (!isIndex(gen)) return null;
    if (gen === this.#agentEls.gen) return this.#agentEls;
    return gen === this.#agentKept?.gen ? this.#agentKept : null;
  }

  /** The page's trusted `pagehide` (#afterReply): every step still to run is skipped. */
  pageHidden() {
    for (const skip of [...this.#toRun]) skip();
  }

  consoleEntries(data: { since?: unknown; max?: unknown; levels?: unknown }) {
    // An agent's vimma_console (docs/specs/mcp-forms.md F22, F23): this frame's own errors.
    try {
      return this.#agentConsole(data);
    } catch (e) {
      console.error("vimma agent-console:", e);
      return { entries: [], omitted: 0 };
    }
  }

  cards() {
    // A step that may pay (docs/specs/mcp-checkpoints.md C6): whether this frame shows a
    // payment card field. A failure answers yes, so that a doubt asks.
    const doc = this.#actor.document;
    if (!doc) return false;
    try {
      return cardFieldShown(doc);
    } catch (e) {
      console.error("vimma agent checkpoint: card fields", e);
      return true;
    }
  }

  /**
   * The page storage (localStorage) of this top-level page, for a recorded parameter the site's
   * page took from it (docs/specs/recorded-apis.md behaviour 71; security RA23). Without `keys`,
   * the values a recording compares, as storageStrings gives them; with `keys`, the text of each
   * of those entries, or null, for a call. Only a top-level page answers: a frame's storage is
   * partitioned under the page that embeds it. A failure, or storage the page may not use,
   * answers nothing.
   */
  pageStorage(
    data: { keys?: unknown } | undefined,
  ): [string, string, string][] | Record<string, string | null> | null {
    const win = this.#actor.contentWindow;
    if (!win || this.#actor.browsingContext?.parent) return null;
    try {
      const storage = win.localStorage;
      if (!storage) return null;
      if (data?.keys === undefined) {
        const items: [string, string][] = [];
        const n = Math.min(storage.length, MAX_STORAGE_ENTRIES);
        for (let i = 0; i < n; i++) {
          const key = storage.key(i);
          const value = key === null ? null : storage.getItem(key);
          if (key !== null && value !== null) items.push([key, value]);
        }
        return storageStrings(items);
      }
      if (!Array.isArray(data.keys) || data.keys.length > MAX_STORAGE_KEYS) return null;
      const out: Record<string, string | null> = Object.create(null);
      for (const key of data.keys) {
        if (typeof key !== "string") return null;
        const value = storage.getItem(key);
        out[key] =
          typeof value === "string" && value.length <= MAX_STORAGE_ITEM_CHARS ? value : null;
      }
      return out;
    } catch {
      return null; // storage turned off for the page, or its quota manager failed
    }
  }

  secretFields() {
    // A show's or a payment's question (docs/specs/agent-task-sites.md T7): whether this frame
    // shows a password or a payment card field. A failure says neither: the words only warn.
    const doc = this.#actor.document;
    if (!doc) return { password: false, card: false };
    try {
      return { password: passwordFieldShown(doc), card: cardFieldShown(doc) };
    } catch (e) {
      console.error("vimma agent: secret fields", e);
      return { password: false, card: false };
    }
  }

  /**
   * The text the agent's fills inserted in this document's rich text editors, for a click in
   * another frame of the tab (agent-browser-parity P15; security.md M28, M97).
   */
  typedEditors() {
    try {
      return typedEditorsOf(this.#typedEditors(), this.#typedSent);
    } catch (e) {
      console.error("vimma agent: typed editors", e);
      return null;
    }
  }

  total() {
    // A key step that may pay (mcp-checkpoints C7) has no control: the page's last total.
    const doc = this.#actor.document;
    try {
      return (doc && totalBefore(doc, null)) || null;
    } catch (e) {
      console.error("vimma agent checkpoint: total", e);
      return null;
    }
  }

  outline() {
    // An agent's read (docs/specs/lean-page-reading.md Design 3): the page's headings,
    // landmarks, forms and counts. A failure answers null; the parent reads on without them.
    const doc = this.#actor.document;
    try {
      return doc ? pageOutlineOf(doc) : null;
    } catch (e) {
      console.error("vimma agent-read: outline", e);
      return null;
    }
  }

  /**
   * An agent's read when Firefox's page extractor fails on an SVG link (issue #1830): its text,
   * extracted here and sent without the links it collects. The extractor keeps an SVG link's
   * `href`, an SVGAnimatedString, among them, and a reply that holds one cannot be cloned to the
   * parent (engine/dom/ipc/jsactor/JSActor.cpp, "message reply cannot be cloned"). Blocks inside
   * an SVG link it writes as a markdown link from that `href`, and fails on it (DOMExtractor's
   * escapeMarkdownLink calls `replace` on it): then the plain text, which writes no links. The
   * page is ready: the parent's first query, which failed, waited for it on this same actor.
   * Null on a failure.
   * @param data  the read's options, from the parent
   */
  async text(data: unknown): Promise<string | null> {
    const asked = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
    const options = {
      removeBoilerplate: asked.removeBoilerplate === true,
      useSimpleText: asked.useSimpleText === true,
      ...(typeof asked.sufficientLength === "number"
        ? { sufficientLength: asked.sufficientLength }
        : {}),
      ...(typeof asked.sourceUrl === "string" ? { sourceUrl: asked.sourceUrl } : {}),
    };
    const extractor = () => this.#actor.manager.getActor("PageExtractor");
    const textOf = (got: unknown) => {
      const text = got && typeof got === "object" && "text" in got ? got.text : null;
      return typeof text === "string" ? text : null;
    };
    try {
      return textOf(await extractor().getText(options));
    } catch (e) {
      if (options.useSimpleText) {
        console.error("vimma agent-read: text", e);
        return null;
      }
      console.warn("vimma agent-read: markdown failed, reading plain text", e);
    }
    try {
      return textOf(await extractor().getText({ ...options, useSimpleText: true }));
    } catch (e) {
      console.error("vimma agent-read: text", e);
      return null;
    }
  }

  /**
   * An agent's `vimma_wait` (docs/specs/agent-browser-parity.md behaviour 10): whether `text` is
   * in this document's rendered text, as the page shows it. innerText gives the text of what is
   * rendered, but an element that is not rendered at all answers its whole textContent (scripts
   * and hidden text included), so a root that is not rendered shows no text. Only the answer
   * leaves the page, and nothing is kept. Null when there is no document or the check fails.
   */
  waitText(data: { text?: unknown } | undefined): boolean | null {
    const doc = this.#actor.document;
    const text = data?.text;
    if (!doc || typeof text !== "string") return null;
    try {
      const root = doc.body ?? doc.documentElement;
      // An SVG or XML document's root has no innerText: such a page shows no text to wait for.
      const shown = root as (Element & { innerText?: unknown }) | null;
      if (!shown || typeof shown.innerText !== "string") return false;
      if (!shown.checkVisibility()) return false;
      return textOnPage(shown.innerText, text);
    } catch (e) {
      console.error("vimma agent-wait: text", e);
      return null;
    }
  }

  sensitiveShown() {
    // An agent's screenshot is about to be taken (docs/specs/mcp-forms.md F21): whether a
    // sensitive field with a value is in this frame's viewport. A failure answers yes, so
    // that it refuses rather than captures.
    const win = this.#actor.contentWindow;
    if (!win) return true;
    try {
      return sensitiveValueShown(win);
    } catch (e) {
      console.error("vimma agent-screenshot: sensitive fields", e);
      return true;
    }
  }

  /**
   * The agent's listed element `id`, while it is in this frame's document (#onPage).
   */
  #agentListed(id: number, listed: { els: WeakRef<Element>[] }) {
    const el = listed.els[id]?.deref();
    return el && this.#hooks.onPage(el) ? el : undefined;
  }

  /**
   * An element of the agent's last `vimma_elements` here (docs/specs/mcp-forms.md F4): `alive`
   * says whether it is still in the document, so a label never names an element the page has
   * replaced since.
   */
  element(data: ElementAsk) {
    const listed = this.#collection(data?.gen);
    const known = !!listed && isIndex(data?.id);
    const el = known ? this.#agentListed(data.id, listed) : undefined;
    switch (data?.op) {
      case "alive":
        return this.#hooks.onPage(el);
      case "inspect":
        return actTargetOf(el);
      case "facts":
        // agent-browser-parity P22: the fixed facts of an agent's vimma_inspect, nothing more.
        return inspectFactsOf(el);
      case "line":
        // agent-browser-parity-2 behaviour 10: a watched element's line, or that the page
        // removed it; nothing when the list is no longer this frame's, which tells nothing.
        if (!known) return null;
        return el ? changeLineOf(el) : { removed: true };
      case "activate":
        return this.#agentActivate(el, data);
      case "hover":
        return this.#agentHover(el, data);
      case "inspect-press":
        // agent-browser-parity P16: the element as a key would find it.
        return pressTargetOf(el, data.key);
      case "press":
        return this.#agentPress(el, data);
      case "scroll":
        return this.#agentScroll(el);
      case "hover-release":
        // docs/specs/hover.md decision 9: only the agent's own hover in this document.
        return this.#hooks.releaseHover();
      case "consume":
        // An agent is about to act here (mcp-forms F16): the user's activation from before its
        // step must not count as the user's for what the page does after it.
        this.#actor.document?.consumeTransientUserGestureActivation();
        return true;
      case "outcome": {
        const last = this.#agentClick;
        return last && last.gen === data.gen && last.id === data.id ? last.outcome : "pending";
      }
      case "changes": {
        const watch = this.#agentWatch;
        // Against the same list as before the click: a newer `vimma_elements` here ends it.
        if (!known || !watch || watch.gen !== data.gen || watch.id !== data.id) return null;
        try {
          return pageChanges(watch.before, this.#pageMarks(data.id, listed));
        } catch {
          return null;
        }
      }
      case "inspect-fill":
        return fillTargetOf(el, data.value);
      case "fill":
        return this.#agentFillField(el, data);
      case "loading":
        // After a fill (issue #579): whether the fields' handlers started a load in this frame.
        // Asked after their task, so a submission they queued has started by now.
        return !!this.#actor.docShell?.isLoadingDocument;
      case "fill-outcome": {
        const last = this.#agentFill;
        return last && last.gen === data.gen && last.id === data.id ? last.outcome : "pending";
      }
      case "submit":
        return this.#agentSubmit(el, data);
      case "pay":
        // docs/specs/mcp-checkpoints.md C6, C7: what the pressed control says, the total before it.
        return payInfoOf(el, data.by === "form" ? "form" : "click");
      case "typed":
        // docs/specs/agent-typed-sends.md Y1: what the agent's fills left in this document, and
        // their generation, which the click the question allows names (Y4).
        // agent-one-question behaviour 6: and the secrets its own form holds, which the page's
        // script may send with it.
        return {
          ...typedWithSecrets(el, typedEntriesOf([...this.#typed], this.#typedSent)),
          gen: this.#typedGen,
        };
      case "sent": {
        // Behaviour 4: what the form sends, but for the fields the same call fills.
        const skip: Set<Element> = new Set();
        for (const id of Array.isArray(data.skip) ? data.skip : []) {
          const field = isIndex(id) && listed ? this.#agentListed(id, listed) : undefined;
          if (field) skip.add(field);
        }
        return sentFieldsOf(el, data.by === "form" ? "form" : "click", skip, this.#typedEditors());
      }
    }
    return false;
  }

  /**
   * An agent's fill of one field (docs/specs/mcp-forms.md F12, F13; security.md M27): the field
   * must still be what the user was asked about and not sensitive, then it is set after this
   * reply, so that a dialog the page opens in its `input` or `change` handler never holds the
   * parent's call. It is checked again just before the set, which is skipped if it changed.
   * @param asked  `expect`: how the field was to be set (`field`) and its type, when the
   *   question was asked
   */
  #agentFillField(
    el: Element | undefined,
    asked: { gen: number; id: number; value?: unknown; expect?: unknown; until?: unknown },
  ): "ok" | "gone" | "hidden" | "changed" {
    if (!this.#hooks.onPage(el)) return "gone";
    if (typeof asked.until !== "number" || Date.now() > asked.until) return "gone";
    // agent-browser-parity behaviour 4: a field the page hid since the question is not set.
    if (fillTargetOf(el, undefined).hidden) return "hidden";
    const value = asked.value;
    if (typeof value !== "string" && typeof value !== "boolean") return "changed";
    if (!this.#fillAsAsked(el, asked)) return "changed";
    // agent-browser-parity P14: a field a query found off screen is filled where a person would
    // see it, and checked again once it is there.
    const moved = bringIntoView(el);
    if (moved === "unreachable") return "hidden";
    if (moved === "shown") {
      if (fillTargetOf(el, undefined).hidden) return "hidden";
      if (!this.#fillAsAsked(el, asked)) return "changed";
    }
    const fill: AgentStep<"kept" | "reset"> = {
      gen: asked.gen,
      id: asked.id,
      step: -1,
      outcome: "pending",
    };
    this.#agentFill = fill;
    const until = asked.until;
    this.#afterReply(fill, false, () => {
      // A busy page can delay this past the parent's wait: then nothing is set.
      if (Date.now() > until || !this.#hooks.onPage(el) || !this.#fillAsAsked(el, asked)) {
        return "skipped";
      }
      // Remembered before it is set, whatever the page then does with it: what the field holds
      // is judged at the click.
      this.#typed.add(el);
      this.#typedGen++;
      return this.#hooks.asAgent(() => fillField(el, value)) ? "kept" : "reset";
    });
    return "ok";
  }

  /**
   * The rich text editors the agent's fills wrote in, whose text is not the text a click the
   * user allowed sent (agent-browser-parity P15; Y4): a form that holds one sends what the agent
   * typed, as a form field it filled would (security.md M28).
   */
  #typedEditors(): Element[] {
    return [...this.#typed].filter(
      (el) =>
        el.isConnected &&
        !["input", "textarea", "select"].includes(el.localName) &&
        this.#typedSent.get(el) !== typedValueOf(el),
    );
  }

  /**
   * Whether `el` is still the field the agent's question showed: set the same way, of the same
   * type, not sensitive, disabled or read-only, and taking the value.
   */
  #fillAsAsked(el: Element, asked: { value?: unknown; expect?: unknown }) {
    const now = fillTargetOf(el, asked.value);
    const expect: { field?: unknown; type?: unknown } =
      asked.expect && typeof asked.expect === "object" ? asked.expect : {};
    if (!now.alive || now.hidden || now.secret || isSensitiveAutocomplete(now.autocomplete)) {
      return false;
    }
    if (now.disabled || now.readonly || now.accepts === false) return false;
    if (
      !["text", "textarea", "editable", "select", "checkbox", "radio"].includes(now.field ?? "")
    ) {
      return false;
    }
    return now.field === expect.field && (now.type ?? null) === (expect.type ?? null);
  }

  /**
   * An agent's submission of a field's form with its default button (docs/specs/mcp-forms.md
   * F15; security.md M28), after its fill: only to the method and destination the question
   * named, by `requestSubmit`, after this reply. No user activation is given: the parent lets
   * through only the submission the question allowed.
   * @param asked  `step`: the parent's number for this step, said back if it is skipped
   */
  #agentSubmit(
    el: Element | undefined,
    asked: { gen: number; id: number; submit?: unknown; until?: unknown; step?: unknown },
  ): "ok" | "gone" | "changed" {
    if (!this.#hooks.onPage(el)) return "gone";
    if (typeof asked.until !== "number" || Date.now() > asked.until) return "gone";
    const form = formOf(el);
    const now = form ? defaultSubmitOf(form) : null;
    const named: { method?: unknown; action?: unknown } | null =
      asked.submit && typeof asked.submit === "object" ? asked.submit : null;
    if (!now || !named || now.method !== named.method || now.action !== named.action) {
      return "changed";
    }
    // The parent's wait for a page counts from when this ran (`outcome`, as for a click).
    const sent: AgentStep<"clicked"> = {
      gen: asked.gen,
      id: asked.id,
      step: stepOf(asked),
      outcome: "pending",
    };
    this.#agentClick = sent;
    const until = asked.until;
    this.#afterReply(sent, true, () => {
      const test = this.#hooks.beforeSubmitCheck();
      if (test) {
        try {
          const page = this.#actor.contentWindow?.wrappedJSObject;
          const hook = page?.[test];
          if (typeof hook === "function") hook.call(page);
        } catch {
          // the test's page function threw: the check below sees what it left
        }
      }
      const again = this.#hooks.onPage(form) ? defaultSubmitOf(form) : null;
      if (
        Date.now() > until ||
        !form ||
        !again ||
        again.method !== named.method ||
        again.action !== named.action ||
        // agent-one-question behaviour 6 (M116): nor a secret entered since the parent's check.
        secretSend(parseSentFields(sentFieldsOf(el, "form", new Set(), this.#typedEditors())))
      ) {
        return "skipped";
      }
      sent.outcome = "clicked";
      this.#startStepWatch();
      this.#claimSubmission(sent.step, () => form.requestSubmit(again.submitter ?? undefined));
      return "clicked";
    });
    return "ok";
  }

  /**
   * An agent's click (docs/specs/mcp-forms.md F8; security.md M26): the element must still be
   * what the user was asked about, then the user's hint sequence runs on it, after this reply,
   * so that a dialog the page opens in its handler never holds the parent's call. The page may
   * change the element in its handlers of the untrusted mouse events, so it is checked again
   * before click(), which is skipped if it changed. Nothing is focused, and no event goes
   * through the widget or nsIDOMWindowUtils, so the page gets no user activation. A request
   * whose time is up (`until`, ms since the epoch) clicks nothing: the parent stopped waiting.
   * @param asked  `submit`: the method and destination the question named, or null; `step`: the
   *   parent's number for this step, said back if it is skipped; `typed`: the generation of the
   *   typed fields the click was judged with; `count`: 2 for a double-click
   *   (agent-browser-parity P17), which never submits
   */
  #agentActivate(
    el: Element | undefined,
    asked: {
      gen: number;
      id: number;
      submit?: unknown;
      href?: unknown;
      until?: unknown;
      step?: unknown;
      typed?: unknown;
      count?: unknown;
    },
  ): "ok" | "gone" | "hidden" | "changed" {
    const target = actTargetOf(el);
    if (!el || !target.alive) return "gone";
    if (typeof asked.until !== "number" || Date.now() > asked.until) return "gone";
    const double = asked.count === 2;
    // P17, M110: the parent refuses a double-click on a submission before asking; one named
    // with a submission all the same clicks nothing, so that one yes never sends a form twice.
    if (double && asked.submit) return "changed";
    // agent-browser-parity behaviour 4: an element the page hid since the question is not
    // clicked, nor anything that now shows in its place.
    if (target.hidden) return "hidden";
    if (!this.#asAsked(el, asked)) return "changed";
    // docs/specs/agent-typed-sends.md Y4: a click asked about what was typed runs only while no
    // fill came after the question, checked here and again just before the press.
    const typed = typeof asked.typed === "number" ? asked.typed : null;
    if (typed !== null && typed !== this.#typedGen) return "changed";
    // agent-browser-parity P14: an element a query found off screen is clicked where a person
    // would see it, so that the press's mouse events carry a point on screen, and checked again
    // once it is there, a click reaching it included; the press checks it once more.
    const moved = bringIntoView(el);
    if (moved === "unreachable") return "hidden";
    if (moved === "shown") {
      if (actTargetOf(el).hidden) return "hidden";
      if (!this.#asAsked(el, asked)) return "changed";
    }
    // One it scrolled to is pressed only while a click still reaches it: the page saw the scroll
    // and may cover it in answer before the press.
    const reaches = () => moved !== "shown" || reachableNow(el);
    const typedStill = () => typed === null || typed === this.#typedGen;
    const click: AgentStep<"clicked" | "once"> = {
      gen: asked.gen,
      id: asked.id,
      step: stepOf(asked),
      outcome: "pending",
    };
    this.#agentClick = click;
    this.#agentWatch = null;
    const until = asked.until;
    this.#afterReply(click, true, (): "clicked" | "once" | "skipped" | "pending" => {
      try {
        const listed = this.#collection(asked.gen);
        if (listed && Date.now() <= until && this.#hooks.onPage(el)) {
          this.#agentWatch = {
            gen: asked.gen,
            id: asked.id,
            before: this.#pageMarks(asked.id, listed),
          };
        }
      } catch {
        // The page's DOM broke the snapshot: the click and its outcome (M28) go on without it.
      }
      this.#startStepWatch();
      // A busy page can delay this past the parent's wait: then nothing is clicked.
      const may = () => {
        if (Date.now() > until || !this.#hooks.onPage(el) || !typedStill()) return false;
        // Checked before the press's mouse events too, not only before its click().
        return this.#asAsked(el, asked) && reaches();
      };
      const press = (detail?: 1 | 2) => {
        if (!may()) return false;
        // Y4: the values the question showed are sent now; a field that keeps its value is not
        // asked about again, and a new value is.
        if (typed !== null) for (const f of this.#typed) this.#typedSent.set(f, typedValueOf(f));
        return this.#hooks.press(el, () => this.#asAsked(el, asked) && reaches(), detail);
      };
      // P17, M110: what would make a click ask every time (its words, mcp-checkpoints C6, and
      // the page's card fields) as the first press found it; the second runs only while so.
      const looks = () =>
        JSON.stringify([actTargetOf(el).kind, payInfoOf(el, "click")?.texts ?? [], this.cards()]);
      const before = double ? looks() : "";
      // Only a click the question named as a submission has one to name (M28).
      const ran = asked.submit
        ? this.#claimSubmission(click.step, press)
        : press(double ? 1 : undefined);
      if (!ran) return "skipped";
      if (!double) return "clicked";
      // P17: the second press in a task of its own, as a person's comes after the page has
      // handled the first, checked again as the first was and against what it looked like then;
      // the dblclick after it, while the element is still on the page. The step stays pending until then, so the parent's wait
      // starts after the last event; `once` says the second press did not run.
      Services.tm.dispatchToMainThread(() => {
        let second = false;
        try {
          second = looks() === before && press(2);
          if (second) this.#hooks.dblclick(el);
        } catch {
          // The page broke the second press or its dblclick: what ran is said.
        }
        click.outcome = second ? "clicked" : "once";
      });
      return "pending";
    });
    return "ok";
  }

  /**
   * An agent's hover of its listed element (docs/specs/hover.md decision 9; security.md M67):
   * nothing about the element is refused but its being the listed one, on this page. It runs
   * after this reply, as a click does, so that a dialog a hover handler opens never holds the
   * parent's call, and its outcome is kept as a click's (`outcome`), with the page as it was
   * before it for `changes`.
   */
  #agentHover(
    el: Element | undefined,
    asked: { gen: number; id: number; until?: unknown; step?: unknown },
  ): "ok" | "gone" | "hidden" {
    if (!this.#hooks.onPage(el)) return "gone";
    if (typeof asked.until !== "number" || Date.now() > asked.until) return "gone";
    if (actTargetOf(el).hidden) return "hidden";
    // P14: hovered where a person would see it, as a click is.
    const moved = bringIntoView(el);
    if (moved === "unreachable" || (moved === "shown" && actTargetOf(el).hidden)) return "hidden";
    const step: AgentStep<"clicked"> = {
      gen: asked.gen,
      id: asked.id,
      step: stepOf(asked),
      outcome: "pending",
    };
    this.#agentClick = step;
    this.#agentWatch = null;
    const until = asked.until;
    this.#afterReply(step, true, () => {
      try {
        const listed = this.#collection(asked.gen);
        if (listed && Date.now() <= until && this.#hooks.onPage(el)) {
          this.#agentWatch = {
            gen: asked.gen,
            id: asked.id,
            before: this.#pageMarks(asked.id, listed),
          };
        }
      } catch {
        // The page's DOM broke the snapshot: the hover goes on without it.
      }
      this.#startStepWatch();
      const ran =
        Date.now() <= until &&
        this.#hooks.onPage(el) &&
        !actTargetOf(el).hidden &&
        (moved !== "shown" || reachableNow(el)) &&
        this.#hooks.hover(el);
      return ran ? "clicked" : "skipped";
    });
    return "ok";
  }

  /**
   * An agent's key to its listed element (docs/specs/agent-browser-parity.md P16; security.md
   * M108): the element must still be what the user was asked about and reach no secret, then
   * the key's keydown, keypress (for Enter and Space, unless the keydown was prevented) and
   * keyup are dispatched at it as the page's own, untrusted, after this reply, as a click runs,
   * so that a dialog the page opens never holds the parent's call. Firefox runs none of their
   * default actions; the one Vimma runs is Enter's submission of the element's form, as Firefox
   * makes it when the page prevents neither event, and only the submission the question named,
   * by `requestSubmit`. Nothing is focused. Checked again just before the keydown, and its
   * outcome is kept as a click's (`outcome`), with the page as it was before it for `changes`.
   * @param asked  `key`: one of PRESS_KEYS; `submit`: the method and destination of Enter's
   *   submission the question named, or null; `typed`: the generation of the typed fields the
   *   key was judged with (docs/specs/agent-typed-sends.md Y4)
   */
  #agentPress(
    el: Element | undefined,
    asked: {
      gen: number;
      id: number;
      key?: unknown;
      submit?: unknown;
      until?: unknown;
      step?: unknown;
      typed?: unknown;
    },
  ): "ok" | "gone" | "hidden" | "changed" {
    const key = asked.key;
    if (!isPressKey(key)) return "changed";
    const target = pressTargetOf(el, key);
    if (!el || !target.alive || !this.#hooks.onPage(el)) return "gone";
    if (typeof asked.until !== "number" || Date.now() > asked.until) return "gone";
    // agent-browser-parity behaviour 4: an element the page hid since the question gets no key.
    if (target.hidden) return "hidden";
    if (!this.#pressAsAsked(el, key, asked)) return "changed";
    // Y4: a key asked about what was typed runs only while no fill came after the question.
    const typed = typeof asked.typed === "number" ? asked.typed : null;
    if (typed !== null && typed !== this.#typedGen) return "changed";
    // P14: an element a query found off screen gets its key where a person would see it.
    const moved = bringIntoView(el);
    if (moved === "unreachable") return "hidden";
    if (moved === "shown") {
      if (pressTargetOf(el, key).hidden) return "hidden";
      if (!this.#pressAsAsked(el, key, asked)) return "changed";
    }
    const typedStill = () => typed === null || typed === this.#typedGen;
    const named: { method?: unknown; action?: unknown } | null =
      asked.submit && typeof asked.submit === "object" ? asked.submit : null;
    const step: AgentStep<"clicked"> = {
      gen: asked.gen,
      id: asked.id,
      step: stepOf(asked),
      outcome: "pending",
    };
    this.#agentClick = step;
    this.#agentWatch = null;
    const until = asked.until;
    const events = PRESS_KEY_EVENTS[key];
    const fields = { key: events.key, code: events.code, keyCode: events.keyCode, charCode: 0 };
    this.#afterReply(step, true, () => {
      try {
        const listed = this.#collection(asked.gen);
        if (listed && Date.now() <= until && this.#hooks.onPage(el)) {
          this.#agentWatch = {
            gen: asked.gen,
            id: asked.id,
            before: this.#pageMarks(asked.id, listed),
          };
        }
      } catch {
        // The page's DOM broke the snapshot: the key and its outcome go on without it.
      }
      this.#startStepWatch();
      // A busy page can delay this past the parent's wait: then no key is sent.
      const send = () => {
        if (Date.now() > until || !this.#hooks.onPage(el) || !typedStill()) return false;
        if (!this.#pressAsAsked(el, key, asked)) return false;
        // Y4: the values the question showed are sent now, as for a click.
        if (typed !== null) for (const f of this.#typed) this.#typedSent.set(f, typedValueOf(f));
        const down = this.#hooks.key(el, "keydown", fields);
        if (down === null) return false;
        // The page's keydown may have changed the element: its keypress and Enter's submission
        // go only to what the question showed (a link, a secret, another form: none).
        const still = this.#hooks.onPage(el) && this.#pressAsAsked(el, key, asked);
        // A keypress follows only an unprevented keydown, as for a real key.
        const press =
          !down && still && events.keypress
            ? this.#hooks.key(el, "keypress", { ...fields, ...events.keypress })
            : null;
        // Checked again after the page's keypress handlers too, as a click is just before it.
        if (
          named &&
          !down &&
          press === false &&
          this.#hooks.onPage(el) &&
          this.#pressAsAsked(el, key, asked)
        ) {
          // Enter's submission, only to the method and destination the question named.
          const now = enterSubmitOf(el);
          if (now && now.method === named.method && now.action === named.action) {
            now.form.requestSubmit(now.submitter ?? undefined);
          }
        }
        if (this.#hooks.onPage(el)) this.#hooks.key(el, "keyup", fields);
        return true;
      };
      // Only a key the question named as a submission has one to name (M28).
      const ran = named ? this.#claimSubmission(step.step, send) : send();
      return ran ? "clicked" : "skipped";
    });
    return "ok";
  }

  /**
   * Whether `el` is still what the question about a key showed (P16): in its document, shown,
   * enabled, reaching no secret and no file field, and for Enter making the submission the
   * question named and no other, judged again as it is just before the key when a grant ran
   * it unasked (mcp-consequence K1, K5).
   */
  #pressAsAsked(el: Element, key: string, asked: { submit?: unknown }) {
    const now = pressTargetOf(el, key);
    if (!now.alive || now.hidden || now.disabled || now.secret || now.field === "file") {
      return false;
    }
    if (now.type === "password") return false;
    // Firefox follows a link on an Enter keypress, untrusted or not; the parent refused one.
    if (key === "Enter" && now.href !== undefined) return false;
    const named: { method?: unknown; action?: unknown; check?: unknown } | null =
      asked.submit && typeof asked.submit === "object" ? asked.submit : null;
    if (!now.submit !== !named) return false;
    if (
      now.submit &&
      (now.submit.method !== named?.method || now.submit.action !== named?.action)
    ) {
      return false;
    }
    if (now.submit) {
      const sent = parseSentFields(sentFieldsOf(el, "form", new Set(), this.#typedEditors()));
      // agent-one-question behaviour 6 (M116): a secret the user or the page entered since the
      // parent's check is never sent by an agent's key either.
      if (secretSend(sent)) return false;
      const step = { pay: false, sent };
      if (named?.check === "harmless" && isConsequential(step)) return false;
      if (named?.check === "allowed" && !mayAllowHere(step)) return false;
    }
    return true;
  }

  /**
   * vimma_keys' `label` (docs/specs/agent-browser-parity.md P14): the agent's listed element,
   * still on this page and rendered, scrolled into view when none of it is on screen. Nothing
   * else on the page changes: no focus, no event of Vimma's own.
   */
  #agentScroll(el: Element | undefined): "ok" | "gone" | "hidden" {
    if (!el || !this.#hooks.onPage(el)) return "gone";
    if (actTargetOf(el).hidden) return "hidden";
    const moved = bringIntoView(el);
    return moved === "unreachable" || actTargetOf(el).hidden ? "hidden" : "ok";
  }

  /**
   * Runs an agent's step after this reply, so that a dialog the page opens never holds the
   * parent's call, and keeps its outcome in `step` for the parent to ask (`outcome`,
   * `fill-outcome`). No step stays "pending": one that throws is skipped, and so is one whose
   * page is hidden before it runs (a navigation, or the back-forward cache; issue #1028). A
   * navigation in this process can commit between the reply and the step, and from then on the
   * page is no longer the frame's; the skip is decided on the old page's `pagehide`, while this
   * actor can still message the parent, so a skipped click or submission (`tell`) reaches it
   * ahead of the next document (#skipped).
   * @param run  the step; returns its outcome, or pending for a step that sets it itself from a
   *   task it dispatched (a double-click's second press), which always sets it
   */
  #afterReply<T extends string>(
    step: AgentStep<T>,
    tell: boolean,
    run: () => T | "skipped" | "pending",
  ): void {
    const skipped = () => {
      step.outcome = "skipped";
      if (tell) this.#skipped(step);
    };
    const skip = () => {
      this.#toRun.delete(skip);
      if (step.outcome === "pending") skipped();
    };
    this.#toRun.add(skip);
    Services.tm.dispatchToMainThread(() => {
      // From here on the step is running: a page hidden by what it does was not skipped.
      if (!this.#toRun.delete(skip) || step.outcome !== "pending") return;
      try {
        step.outcome = run();
      } catch {
        // The page broke the step before it ran: nothing more of it runs.
        if (step.outcome === "pending") step.outcome = "skipped";
      }
      if (step.outcome === "skipped" && tell) this.#skipped(step);
    });
  }

  /**
   * Starts watching for changes to this document as the agent's step runs here, for
   * `#agentQuiet`, which the parent asks only once the step has run: the page's handlers may
   * have changed it by then. Also notes the requests open before the step.
   */
  #startStepWatch() {
    this.#endStepWatch();
    this.#netBase = this.#openRequests();
    const doc = this.#actor.document;
    const win = this.#actor.contentWindow;
    if (!doc || !win) return;
    const watch: StepWatch = { doc, at: Date.now(), last: null, observer: null };
    try {
      watch.observer = new win.MutationObserver(() => {
        watch.last = Date.now();
      });
      watch.observer.observe(doc, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    } catch {
      // no observer: the quiet wait sees only later changes
    }
    this.#stepWatch = watch;
  }

  #endStepWatch() {
    this.#stepWatch?.observer?.disconnect();
    this.#stepWatch = null;
  }

  /** How many requests this document has open: its loads, fetches and XHRs (its load group). */
  #openRequests() {
    try {
      // Every request, not `activeCount`: that counts only foreground ones, and fetches and
      // XHRs are background requests (nsLoadGroup::AddRequest, LOAD_BACKGROUND).
      const group = this.#actor.document?.documentLoadGroup;
      return group ? [...group.requests].length : 0;
    } catch {
      return 0;
    }
  }

  /**
   * Waits until this frame's page has settled after an agent's step (docs/specs/mcp-forms.md
   * F11, issue #579), so that the parent's call returns as soon as the page has, instead of
   * after a fixed second. With `ready`, a new page waits for its DOMContentLoaded first, and a
   * page already complete answers at once. Then it waits until the document has not changed
   * for `quiet` ms (`still` ms when it has not changed at all), and, with `net`, until no
   * request the step started is open, for at most `max` ms (core quietVerdict), and never
   * past `until` (ms since the epoch). A MutationObserver sees the changes, which the page
   * cannot hide from it; only whether the page changed is kept, none of what it shows.
   * @returns null: the document went away, or its time ran out before its DOMContentLoaded
   */
  async quiet(data: {
    ready?: unknown;
    after?: unknown;
    net?: unknown;
    quiet?: unknown;
    still?: unknown;
    max?: unknown;
    until?: unknown;
  }): Promise<{ settled: "quiet" | "busy"; state: string } | null> {
    const ms = (v: unknown, cap: number) =>
      typeof v === "number" && v >= 0 ? Math.min(v, cap) : 0;
    const limits = {
      quiet: ms(data?.quiet, 5000),
      still: ms(data?.still, 5000),
      max: ms(data?.max, 10000),
    };
    const until = Math.min(typeof data?.until === "number" ? data.until : 0, Date.now() + 30000);
    const doc = this.#actor.document;
    const win = this.#actor.contentWindow;
    if (!doc || !win) return null;
    const gone = () => {
      try {
        return !this.#actor.manager?.isCurrentGlobal || this.#actor.document !== doc;
      } catch {
        return true;
      }
    };
    // Chrome timers: a hidden tab's page timers are held to one a second, these are not.
    const tick = () => new Promise((resolve) => lazy.setTimeout(resolve, 25));
    if (data?.ready && doc.readyState === "complete")
      return { settled: "quiet", state: "complete" };
    while (data?.ready && doc.readyState === "loading") {
      if (gone() || Date.now() > until) return null;
      await tick();
    }
    if (gone()) return null;
    // After a step, its own watch saw what the page did as it was pressed, before this call.
    const step = !data?.ready && this.#stepWatch?.doc === doc ? this.#stepWatch : null;
    this.#endStepWatch();
    // `after`: a step's list goes on from the step's own settle of this document, its start and
    // its last change, with `max` counted from now (behaviour 18).
    // Only a settle that just ended: what the page did since an older one was not watched.
    const kept = this.#lastSettle;
    const prior = data?.after && kept?.doc === doc && Date.now() - kept.end < 1000 ? kept : null;
    const start = prior?.start ?? step?.at ?? Date.now();
    let last: number | null = data?.ready ? start : prior ? prior.last : (step?.last ?? null);
    if (prior) limits.max += Date.now() - start;
    const observer = new win.MutationObserver(() => {
      last = Date.now();
    });
    observer.observe(doc, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    try {
      for (;;) {
        if (gone()) return null;
        const now = Date.now();
        const netBusy = !!data?.net && this.#openRequests() > this.#netBase;
        const sinceChange = last === null ? null : now - last;
        const verdict = quietVerdict({ elapsed: now - start, sinceChange, netBusy }, limits);
        if (verdict) return { settled: verdict, state: doc.readyState };
        if (now > until) return { settled: "busy", state: doc.readyState };
        await tick();
      }
    } finally {
      observer.disconnect();
      this.#lastSettle = { doc, start, last, end: Date.now() };
    }
  }

  /**
   * This frame's page as a click on the listed element `id` could change it in place (#510).
   */
  #pageMarks(id: number, listed: { els: WeakRef<Element>[] }) {
    const els = listed.els.map((_, i) => this.#agentListed(i, listed));
    return pageMarks(this.#actor.document as Document, els, id);
  }

  /**
   * The agent's click or submission was skipped here: the parent withdraws the one submission
   * the question allowed (security.md M28). Sent in the task that decided it, before any page
   * script runs again, so it reaches the parent ahead of every later navigation or request this
   * process starts for the page: the actor's messages and the page's loads (DocumentChannel)
   * go over the same PContent channel, in order. A page that puts the form back and submits by
   * itself afterwards is then cancelled like any other submission. It names the step, so the
   * parent can tell the agent its click was skipped after the page went away (issue #1028), and
   * by the parent's own number for it, so that a late one is not taken for a later step's.
   */
  #skipped({ gen, id, step }: { gen: number; id: number; step: number }): void {
    try {
      this.#actor.sendAsyncMessage("Vimma:AgentSkipped", { gen, id, step });
    } catch {
      // The actor is going away with its document. For the top frame the mark goes with the
      // page; for a subframe removed this way the allowance stays open until the call ends,
      // still only for the method and destination the question named.
    }
  }

  /**
   * Runs `send`, the agent's submission or its click on a submit, and names the request it starts
   * to the parent (security.md M28), which lets through only the request with that channel id:
   * a page's submission to the same method and destination is never the asked one, however its
   * request is timed. The first document load this frame starts from here until the task queued
   * just after `send` is the step's. Firefox runs a form's navigation in a task of its own, queued
   * as the form is submitted (`nsDocShell::OnFormSubmit`), so before that end; any other load of
   * this frame that starts first cancels it (`nsDocShell::StopInternal`), and a submission the
   * page makes in a later task is queued after the end. So the load named is the step's, or one
   * the page's handlers started as the step ran, which can change the step's own anyway, or one
   * that stopped the step's; the parent checks the rest: a form submission, triggered from this
   * frame's process, to the method and destination the question named.
   * The name reaches the parent ahead of the request: the load group starts the document's
   * progress before `DocumentChannelChild` asks the parent to open it, and the actor's messages
   * and the page's loads go over the same PContent channel, in order.
   * @param step  the parent's number for this step
   */
  #claimSubmission<T>(step: number, send: () => T): T {
    this.#endClaim();
    const bc = this.#actor.browsingContext;
    let progress: nsIWebProgress | undefined;
    try {
      progress = this.#actor.docShell
        ?.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIWebProgress);
    } catch {
      // no docshell: nothing is named, and the parent lets nothing through
    }
    if (!bc || !progress) return send();
    const { STATE_START } = Ci.nsIWebProgressListener;
    const listener: nsIWebProgressListener = {
      QueryInterface: ChromeUtils.generateQI([
        "nsIWebProgressListener",
        "nsISupportsWeakReference",
      ]),
      onStateChange: (wp, request, flags) => {
        if (!(flags & STATE_START) || this.#claim !== listener || wp?.browsingContext !== bc) {
          return;
        }
        let channel: nsIIdentChannel;
        try {
          channel = request.QueryInterface(Ci.nsIIdentChannel);
        } catch {
          return;
        }
        if (!(channel.loadFlags & Ci.nsIChannel.LOAD_DOCUMENT_URI)) return;
        this.#endClaim();
        try {
          this.#actor.sendAsyncMessage("Vimma:AgentSubmitting", {
            step,
            channel: channel.channelId,
          });
        } catch {
          // The actor is going away with its document: nothing is named, nothing let through.
        }
      },
      onProgressChange() {},
      onLocationChange() {},
      onStatusChange() {},
      onSecurityChange() {},
      onContentBlockingEvent() {},
    };
    try {
      progress.addProgressListener(
        listener,
        Ci.nsIWebProgress.NOTIFY_STATE_DOCUMENT | Ci.nsIWebProgress.NOTIFY_STATE_REQUEST,
      );
    } catch {
      return send(); // nothing is named, and the parent lets nothing through
    }
    this.#claim = listener;
    try {
      const sent = send();
      // A step that did not run names nothing. With the form's navigation made at once (a user's
      // `dom.forms.submit_async_navigation` set to false), the step's own load has started
      // inside `send`, and a submission of a later task must not be named after it.
      if (sent === false || !Services.prefs.getBoolPref(ASYNC_SUBMIT_PREF, true)) {
        this.#endClaim();
      }
      return sent;
    } finally {
      Services.tm.dispatchToMainThread(() => {
        if (this.#claim === listener) this.#endClaim();
      });
    }
  }

  /** Stops listening for the agent's own submission (`#claimSubmission`). */
  #endClaim() {
    const listener = this.#claim;
    if (!listener) return;
    this.#claim = null;
    try {
      this.#actor.docShell
        ?.QueryInterface(Ci.nsIInterfaceRequestor)
        .getInterface(Ci.nsIWebProgress)
        .removeProgressListener(listener);
    } catch {
      // the docshell went away, and its listeners with it
    }
  }

  /**
   * Whether `el` is still what the agent's question showed: nothing an agent may not click, a
   * submit only if asked as one and to the same method and destination, the same link.
   */
  #asAsked(el: Element, asked: { submit?: unknown; href?: unknown }) {
    const now = actTargetOf(el);
    if (!now.alive || now.hidden || now.field || now.disabled) return false;
    const named: { method?: unknown; action?: unknown; check?: unknown } | null =
      asked.submit && typeof asked.submit === "object" ? asked.submit : null;
    if (!now.submit !== !named) return false;
    if (
      now.submit &&
      (now.submit.method !== named?.method || now.submit.action !== named?.action)
    ) {
      return false;
    }
    // mcp-consequence K1, K5: a form a grant runs unasked was judged by what it sent before the
    // click; another call (a fill) may have changed it since, so it is judged again here, just
    // before it is pressed, and skipped when it no longer passes.
    if (now.submit) {
      const sent = parseSentFields(sentFieldsOf(el, "click", new Set(), this.#typedEditors()));
      // agent-one-question behaviour 6 (M116): a password, card number, one-time code or file
      // the user or the page entered since the parent's check is never sent by an agent's click.
      if (secretSend(sent)) return false;
      const step = { pay: false, sent };
      if (named?.check === "harmless" && isConsequential(step)) return false;
      if (named?.check === "allowed" && !mayAllowHere(step)) return false;
    }
    return (now.href ?? null) === (asked.href ?? null);
  }

  /**
   * This frame's script errors and its page's console.error and console.warn calls (and its
   * console.info and console.log calls when `levels` asks, docs/specs/agent-browser-parity.md
   * behaviour 11), for an agent's `vimma_console` (docs/specs/mcp-forms.md F22, F23; security.md
   * M30, M99): read from this
   * process's console service and ConsoleAPIStorage, both of which Firefox fills whether or not
   * anyone asks, by this document's inner window id. Nothing runs in the page: a console call's
   * arguments are read only with `typeof` (consoleArgsText), and of a script error only its text
   * and position, never its exception or stack. Only the page's own entries: an add-on's content
   * script or injected code logs and throws under the page's window id, and is left out by its
   * file. Only the newest `max` entries after `since` are answered, each string cut, with how many
   * more there are, so a noisy page cannot make the parent copy everything it logged. Each
   * message and file is redacted before it is cut (P9), so a secret the cut splits is hidden
   * whole; the parent redacts again, since a content process's answer is never trusted.
   */
  #agentConsole(data: { since?: unknown; max?: unknown; levels?: unknown }) {
    const since = Number.isSafeInteger(data?.since) ? (data.since as number) : 0;
    const max = Math.min(
      Number.isSafeInteger(data?.max) ? (data.max as number) : AGENT_CONSOLE.errors,
      AGENT_CONSOLE.errors,
    );
    /** A count from Firefox's event, else 0. */
    const n = (v: unknown) =>
      typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    // Only the levels asked, so a page's many console.log calls never crowd out its errors.
    const asked = new Set<string>(
      Array.isArray(data?.levels) ? data.levels.filter(isConsoleLevel) : DEFAULT_CONSOLE_LEVELS,
    );
    const id = this.#actor.manager?.innerWindowId;
    if (!id) return { entries: [], omitted: 0 };
    const out = [];
    for (const m of Services.console.getMessageArray() ?? []) {
      if (!(m instanceof Ci.nsIScriptError) || m.innerWindowID !== id) continue;
      const own = { file: m.sourceName, category: m.category, hasException: m.hasException };
      if (isExtensionError({ ...own, fromChrome: m.isFromChromeContext })) continue;
      const level = scriptErrorLevel(m.flags);
      if (!level || !asked.has(level)) continue;
      out.push({
        level,
        source: scriptErrorSource(m.category),
        text: () => String(m.errorMessage),
        file: String(m.sourceName),
        line: m.lineNumber,
        column: m.columnNumber,
        time: m.timeStamp,
      });
    }
    const storage = Cc["@mozilla.org/consoleAPI-storage;1"].getService(Ci.nsIConsoleAPIStorage);
    for (const event of storage.getEvents(String(id)) ?? []) {
      // The event is Firefox's own object, made in a privileged scope (dom/console/Console.cpp);
      // only its `arguments` are the page's.
      const level = event?.level;
      if (!isConsoleLevel(level) || !asked.has(level)) continue;
      // An add-on's call, not the page's: its content script logs through the page's console,
      // under the page's window id, and only the call's file tells it apart (isExtensionScript).
      // An add-on id, an add-on's console or Firefox's own code is left out the same way.
      if (
        isExtensionScript(event.filename) ||
        event.addonId ||
        String(event.consoleID ?? "").startsWith("addon/") ||
        event.chromeContext
      ) {
        continue;
      }
      out.push({
        level,
        source: "console",
        text: () => consoleArgsText(event.arguments),
        file: typeof event.filename === "string" ? event.filename : "",
        line: n(event.lineNumber),
        column: n(event.columnNumber),
        time: n(event.timeStamp),
      });
    }
    const after = out.filter((e) => e.time > since);
    // Strings are made and redacted only for the entries answered, so a page that logs without
    // end costs at most `max` redactions.
    const entries = newestEntries(after, since, max).map(({ text, ...e }) => ({
      ...e,
      message: redactCut(text(), AGENT_CONSOLE.message),
      file: redactUrl(e.file, AGENT_CONSOLE.url),
    }));
    return { entries, omitted: after.length - entries.length };
  }
}
