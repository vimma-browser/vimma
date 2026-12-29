/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Sends the agent's requests to the Vimma actor of a page's frames and checks their answers, for
// the agent commands of ctl/ (docs/specs/mcp-forms.md, mcp-checkpoints.md; security.md M26-M28).
// The actor pair itself is registered by VimmaActors.sys.mts, which sends the host's requests.

import { parseActTarget, parseFillTarget, parsePressTarget } from "../core/agent-act.mjs";
import { parseInspectReply } from "../core/agent-inspect.mjs";
import { parsePayInfo, parseSentFields } from "../core/agent-checkpoint.mjs";
import { FRAME_CHANGES, MAX_TURNED_ON, TURNED_ON } from "../core/control.mjs";
import { parseOutlineReply } from "../core/page-parts.mjs";
import { parseLineReply } from "../core/agent-wait.mjs";
import type { LineReply } from "../core/agent-wait.mjs";
import {
  MAX_STORAGE_ENTRIES,
  MAX_STORAGE_ITEM_CHARS,
  MAX_STORAGE_KEYS,
  storageEntryOk,
} from "../core/recorded-derive.mjs";
import { NAME, actorFor } from "./actor-for.mjs";
import {
  markOf,
  newAllowed,
  nextStep,
  noteSkipped,
  noteSubmitting,
  saidSkipped,
  openMark,
  setMark,
  stillEnding,
  whereOf,
} from "./submit-marks.mjs";

import type { ActTarget, FillTarget, PressKey, PressTarget } from "../core/agent-act.mjs";
import type { InspectFacts } from "../core/agent-inspect.mjs";
import type { SentFields } from "../core/agent-checkpoint.mjs";
import type { HintTarget } from "./VimmaActors.sys.mjs";

/**
 * The most entries a frame may say it left out of a console read: more than its console service
 * and console calls hold, and small enough that the sum over AGENT_CONSOLE.frames stays exact.
 */
const OMITTED_MAX = 1_000_000;

// System modules have no timer globals; Firefox's actors import them the same way.
const { clearTimeout, setTimeout } = ChromeUtils.importESModule(
  "resource://gre/modules/Timer.sys.mjs",
);

/**
 * Waits, until `until` (ms since the epoch) at most, for a submission the blocker cancelled in
 * `target`'s frame to have ended there (issue #1587): until then Firefox refuses another
 * submission of the same form, so the asked one, sent earlier, would silently do nothing.
 */
async function afterCancelledSubmissions(target: HintTarget, until: number): Promise<void> {
  const id = target.bc.top?.browserId;
  while (id && stillEnding(id, target.bc) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

export const AgentActors = {
  /**
   * Whether the element of a target from an agent's `vimma_elements` is still in its document
   * (docs/specs/mcp-forms.md F4): false when its frame shows another document, the page removed
   * or replaced it, or the frame did not answer.
   */
  async agentElementAlive(target: HintTarget): Promise<boolean> {
    if (target.bc.currentWindowGlobal !== target.wg) return false;
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "alive",
        gen: target.gen,
        id: target.id,
      });
      return reply === true;
    } catch {
      return false; // the frame navigated or its process went away
    }
  },

  /**
   * What the element of a target from an agent's `vimma_elements` is now, just before a click
   * (docs/specs/mcp-forms.md F4, F9, F10, F15), checked like any reply from a content process;
   * `{ alive: false }` when it is gone, its frame shows another document or did not answer.
   * @returns null: a malformed reply
   */
  async agentInspect(target: HintTarget): Promise<ActTarget | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return { alive: false };
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "inspect",
        gen: target.gen,
        id: target.id,
      });
      return raw === undefined ? { alive: false } : parseActTarget(raw);
    } catch {
      return { alive: false }; // the frame navigated or its process went away
    }
  },

  /**
   * The fixed facts about the element of a target from an agent's `vimma_elements`, for its
   * `vimma_inspect` (docs/specs/agent-browser-parity.md P22; security.md M105), checked like any
   * reply from a content process: a reply with anything past them is malformed (null).
   * `{ alive: false }` when it is gone, or its frame shows another document or went away.
   */
  async agentFacts(target: HintTarget): Promise<InspectFacts | { alive: false } | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return { alive: false };
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "facts",
        gen: target.gen,
        id: target.id,
      });
      return raw === undefined ? { alive: false } : parseInspectReply(raw);
    } catch {
      return { alive: false }; // the frame navigated or its process went away
    }
  },

  /**
   * Clicks the element of a target from an agent's `vimma_elements` with the child's `click()`
   * (docs/specs/mcp-forms.md F8; security.md M26), once the child has seen it is still what the
   * user was asked about: a submit only when `submit`, to the method and destination it names,
   * and the same link. The child answers before it clicks, so a dialog the click opens never
   * holds the reply.
   * @param asked  `until`: ms since the epoch; the child clicks nothing later; `typed`: the
   *   generation of the document's typed fields the question showed
   *   (docs/specs/agent-typed-sends.md Y4); `double`: two presses and a dblclick
   *   (agent-browser-parity P17)
   */
  async agentActivate(
    target: HintTarget,
    {
      submit,
      href,
      until,
      typed,
      double = false,
    }: {
      submit: { method: string; action: string } | null;
      href: string | null;
      until: number;
      typed?: number;
      double?: boolean;
    },
  ): Promise<"ok" | "gone" | "hidden" | "changed"> {
    if (submit) await afterCancelledSubmissions(target, until);
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "activate",
        gen: target.gen,
        id: target.id,
        step: nextStep(target),
        submit,
        href,
        until,
        ...(typed === undefined ? {} : { typed }),
        ...(double ? { count: 2 } : {}),
      });
      return reply === "ok" || reply === "hidden" || reply === "changed" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * What the element of a target from an agent's `vimma_elements` is now, just before a key to
   * it (agent-browser-parity P16; security.md M108): a click's account of it, the secret it
   * reaches, and for Enter the submission it makes; checked like any reply from a content
   * process. `{ alive: false }` when it is gone, its frame shows another document or did not
   * answer.
   * @returns null: a malformed reply
   */
  async agentPressTarget(target: HintTarget, key: PressKey): Promise<PressTarget | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return { alive: false };
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "inspect-press",
        gen: target.gen,
        id: target.id,
        key,
      });
      return raw === undefined ? { alive: false } : parsePressTarget(raw);
    } catch {
      return { alive: false }; // the frame navigated or its process went away
    }
  },

  /**
   * Sends one key to the element of a target from an agent's `vimma_elements` (agent-browser-
   * parity P16; security.md M108): the `press` op of `Vimma:AgentElement`, whose events the
   * child dispatches as the page's own, once it has seen the element is still what the user
   * was asked about: for Enter, a submission only when `submit`, to the method and destination
   * it names. The child answers before it sends the key, as for a click, so a dialog the page
   * opens never holds the reply; whether it ran is the step's outcome (agentClickOutcome).
   * @param asked  `until`: ms since the epoch; the child sends nothing later; `typed`: the
   *   generation of the document's typed fields the question showed
   */
  async agentPress(
    target: HintTarget,
    {
      key,
      submit,
      until,
      typed,
    }: {
      key: PressKey;
      submit: { method: string; action: string } | null;
      until: number;
      typed?: number;
    },
  ): Promise<"ok" | "gone" | "hidden" | "changed"> {
    if (submit) await afterCancelledSubmissions(target, until);
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "press",
        gen: target.gen,
        id: target.id,
        step: nextStep(target),
        key,
        submit,
        until,
        ...(typed === undefined ? {} : { typed }),
      });
      return reply === "ok" || reply === "hidden" || reply === "changed" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * Scrolls the element of a target from an agent's `vimma_elements` into view, for
   * vimma_keys' `label` (docs/specs/agent-browser-parity.md P14), while it is still in its
   * document and rendered; `gone` when its frame shows another document or did not answer.
   */
  async agentScrollIntoView(target: HintTarget): Promise<"ok" | "gone" | "hidden"> {
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "scroll",
        gen: target.gen,
        id: target.id,
      });
      return reply === "ok" || reply === "hidden" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * Hovers the element of a target from an agent's `vimma_elements` (docs/specs/hover.md
   * decision 9; security.md M67): the `hover` op of `Vimma:AgentElement`, never the user's
   * `Vimma:Hover`, so the child dispatches its events as the page's own. The child answers
   * before it hovers, as for a click; whether it hovered is the step's outcome
   * (agentClickOutcome).
   * @param asked  `until`: ms since the epoch; the child hovers nothing later
   */
  async agentHover(
    target: HintTarget,
    { until }: { until: number },
  ): Promise<"ok" | "gone" | "hidden"> {
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "hover",
        gen: target.gen,
        id: target.id,
        step: nextStep(target),
        until,
      });
      return reply === "ok" || reply === "hidden" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * Ends an agent's hover in frame `bc` while it shows document `wg` (docs/specs/hover.md
   * decision 9): the child ends only an agent's hover, never the user's. A frame showing
   * another document by now holds no hover of the agent's.
   * @returns whether the frame held one
   */
  async agentHoverRelease(bc: CanonicalBrowsingContext, wg: WindowGlobalParent): Promise<boolean> {
    if (bc.currentWindowGlobal !== wg) return false;
    try {
      const reply = await actorFor(bc)?.sendQuery("Vimma:AgentElement", { op: "hover-release" });
      return reply === true;
    } catch {
      return false; // the frame navigated or its process went away, and the hover with it
    }
  },

  /**
   * An agent is about to act in the browser's page (docs/specs/mcp-forms.md F16; security.md
   * M28): from now until the user's own activation or another page, a form submission there is
   * cancelled, but for `allowed`, the one the question named, once, during this call. The
   * user's activation from before the step is consumed in every frame first, so that only their
   * input after it counts as theirs.
   * @returns false when the page has no document to mark
   */
  async agentMark(
    browser: MozBrowser,
    allowed: { method: string; action: string } | null,
  ): Promise<boolean> {
    const top = browser.browsingContext;
    const doc = top?.currentWindowGlobal?.innerWindowId ?? 0;
    if (!top || !doc) return false;
    let contexts: CanonicalBrowsingContext[];
    try {
      contexts = top.getAllBrowsingContextsInSubtree();
    } catch {
      return false;
    }
    await Promise.all(
      contexts.map((bc) =>
        actorFor(bc)
          ?.sendQuery("Vimma:AgentElement", { op: "consume" })
          .catch(() => {}),
      ),
    );
    setMark(top, doc, allowed);
    return true;
  },

  /**
   * Opens the tab's mark for the running step, one a grant ran unasked in the mode `start`
   * (docs/specs/agent-one-question.md behaviour 3; security.md M117), so that a form the page's
   * script submits as its result is sent. Called once the mark is set; settled with it.
   * @returns false when the tab has no mark of its current page
   */
  agentOpen(browser: MozBrowser): boolean {
    const top = browser.browsingContext;
    const doc = top?.currentWindowGlobal?.innerWindowId ?? 0;
    return !!top && !!doc && openMark(top, doc);
  },

  /**
   * Opens the one submission a question allowed, on a tab already marked (docs/specs/
   * mcp-forms.md F15, F16): a fill marks the tab before its first field and allows the
   * submission only for its last step, so a page that submits the form while it is being
   * filled sends nothing in its place.
   * @returns false when the tab has no mark of this page
   */
  agentAllow(browser: MozBrowser, allowed: { method: string; action: string }): boolean {
    const mark = markOf(browser);
    const top = browser.browsingContext;
    if (!top || !mark || top.currentWindowGlobal?.innerWindowId !== mark.doc) return false;
    try {
      mark.allowed = newAllowed(allowed.method, whereOf(Services.io.newURI(allowed.action)));
    } catch {
      return false;
    }
    return true;
  },

  /**
   * The child skipped the agent's click or submission (VimmaParent, `Vimma:AgentSkipped`): the
   * submission the question allowed is withdrawn at once, before the call ends, so the page cannot
   * send it by itself (docs/specs/mcp-forms.md F16; security.md M28). The mark stays. The number
   * of the step it names is kept for that document alone (agentClickOutcome), only when it is the
   * last step sent there: a frame that sends a forged one can only make its own click read as
   * skipped, as its outcome reply already could.
   * @param bc  the frame that skipped it
   * @param wg  its window global, the sender's own
   * @param data  `{ gen, id, step }`: `step` is the number the parent sent it with
   */
  agentSkipped(
    bc: CanonicalBrowsingContext | null | undefined,
    wg: WindowGlobalParent | null,
    data: unknown,
  ): void {
    noteSkipped(bc, wg, data);
  },

  /**
   * The child names the request of the agent's submission it just started (VimmaParent,
   * `Vimma:AgentSubmitting`): the tab's allowed submission is that request alone (security.md
   * M28). A forged one from another frame of the tab is ignored, as it names no step sent there.
   * @param bc  the frame that started it
   * @param wg  its window global, the sender's own
   * @param data  `{ step, channel }`: the step's number and the request's channel id
   */
  agentSubmitting(
    bc: CanonicalBrowsingContext | null | undefined,
    wg: WindowGlobalParent | null,
    data: unknown,
  ): void {
    noteSubmitting(bc, wg, data);
  },

  /**
   * The submission a question allowed is withdrawn before the call ends (security.md M28): a
   * step that started no load within a second has none of its own to make, and a page that
   * keeps the call's wait going must not keep the allowance open with it. The mark and the
   * hosts of the submissions stopped stay for the call's result.
   */
  agentWithdraw(browser: MozBrowser): void {
    const mark = markOf(browser);
    if (!mark) return;
    mark.allowed = null;
    mark.open = null;
  },

  /**
   * The agent's call is over: the allowed submission is no longer allowed, and the hosts of the
   * submissions stopped since the mark are returned (the mark stays).
   */
  agentSettle(browser: MozBrowser): string[] {
    const mark = markOf(browser);
    if (!mark) return [];
    mark.allowed = null;
    mark.open = null;
    const blocked = mark.blocked;
    mark.blocked = [];
    return blocked;
  },

  /**
   * Whether any frame of `browser` shows a sensitive field with a value in its viewport, just
   * before and just after an agent's screenshot is drawn (docs/specs/mcp-forms.md F21). Every
   * frame is asked in its own process: `shown` when one says so or fails; `unchecked` when a
   * frame has no actor (a data: or blob: document) or does not answer within `ms`, which refuses
   * too; else `clear`.
   */
  async agentSensitiveShown(
    browser: MozBrowser,
    ms: number,
  ): Promise<"shown" | "unchecked" | "clear"> {
    const frames = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [];
    let timer: number | undefined;
    const late: Promise<"late"> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, "late");
    });
    try {
      const answers = await Promise.all(
        frames
          .filter((bc) => bc.currentWindowGlobal)
          .map(async (bc) => {
            const actor = actorFor(bc);
            if (!actor) return "unchecked";
            try {
              const r = await Promise.race([actor.sendQuery("Vimma:AgentSensitiveShown"), late]);
              if (r === "late") return "unchecked";
              return r === false ? "clear" : "shown";
            } catch {
              return "shown"; // the frame navigated or its process went away mid-check
            }
          }),
      );
      if (answers.includes("shown")) return "shown";
      return answers.includes("unchecked") ? "unchecked" : "clear";
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Each frame's own script errors and console messages of `levels`, for an agent's
   * `vimma_console` (docs/specs/mcp-forms.md F22, F24; agent-browser-parity behaviour 11): the
   * first `frames` frames are asked, each in its own process, for its newest `max` entries of
   * those levels after `since` and how many more it holds.
   * The answer is the child's, which the caller checks entry by entry. A frame that has no actor
   * (a data: or blob: document), fails or does not answer within `ms` answers nothing; a frame
   * `skip` names is not asked and does not count.
   */
  async agentConsole(
    browser: MozBrowser,
    ms: number,
    {
      since,
      max,
      levels,
      frames: most = 100,
      skip,
    }: {
      since: number;
      max: number;
      levels?: readonly string[];
      frames?: number;
      skip?: (bc: BrowsingContext) => boolean;
    },
  ): Promise<{ entries: unknown[]; omitted: number }[]> {
    const frames = (browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [])
      .filter((bc) => !skip?.(bc))
      .slice(0, most);
    let timer: number | undefined;
    const late: Promise<null> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, null);
    });
    try {
      return await Promise.all(
        frames.map(async (bc) => {
          const none = { entries: [], omitted: 0 };
          const actor = actorFor(bc);
          if (!actor) return none;
          try {
            const r = await Promise.race([
              // Without levels, the child lists errors and warnings (DEFAULT_CONSOLE_LEVELS).
              actor.sendQuery("Vimma:AgentConsole", {
                since,
                max,
                ...(levels ? { levels: [...levels] } : {}),
              }),
              late,
            ]);
            if (!r || typeof r !== "object" || !("entries" in r)) return none;
            const { entries } = r;
            if (!Array.isArray(entries)) return none;
            const more = "omitted" in r ? r.omitted : undefined;
            const omitted = typeof more === "number" && Number.isSafeInteger(more) && more > 0;
            // At most what a frame's console holds, so the frames' sum stays a safe integer.
            return {
              entries: entries.slice(0, max),
              omitted: omitted ? Math.min(more, OMITTED_MAX) : 0,
            };
          } catch {
            return none; // the frame navigated or its process went away
          }
        }),
      );
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * Whether `text` is in the rendered text of `wg`'s document, for an agent's `vimma_wait`
   * (docs/specs/agent-browser-parity.md behaviour 10): only the top document is asked, as a read
   * gives only its text. The child's answer is read as a boolean, nothing else; a document that
   * is gone, fails or answers anything else found nothing. The caller bounds the wait for it.
   */
  async agentWaitText(wg: WindowGlobalParent, text: string): Promise<boolean | null> {
    try {
      const actor = wg.getActor(NAME);
      const found = await actor.sendQuery("Vimma:AgentWaitText", { text });
      // agent-browser-parity-2 behaviour 8: a frame that could not tell is not "the text went".
      return typeof found === "boolean" ? found : null;
    } catch {
      return null; // the document went away, or has no Vimma actor
    }
  },

  /**
   * The line of the element of a target from an agent's `vimma_elements` that a `vimma_wait`
   * with `changes` watches (docs/specs/agent-browser-parity-2.md behaviour 10, decision 9),
   * checked like any reply from a content process (core parseLineReply): `{ removed: true }`
   * when its frame shows another document or went away; null when the frame could not tell.
   */
  async agentLine(target: HintTarget): Promise<LineReply | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return { removed: true };
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "line",
        gen: target.gen,
        id: target.id,
      });
      return parseLineReply(raw);
    } catch {
      // A frame that navigated or whose process went away has removed the element; one still
      // showing the same document did not answer (M131: a look that did not answer ends no wait).
      return target.bc.currentWindowGlobal === target.wg ? null : { removed: true };
    }
  },

  /**
   * Whether the agent's last click on `target` ran, or was skipped because the page changed
   * the element under the mouse events (docs/specs/mcp-forms.md F8). A frame that went away ran
   * it (the click loaded a page), unless its child said it skipped it: the child skips a step
   * whose page is hidden before it runs, and says so as the page is hidden, ahead of the next
   * document over the same IPC channel (issue #1028).
   */
  async agentClickOutcome(target: HintTarget): Promise<"clicked" | "once" | "skipped" | "pending"> {
    const gone = () => (saidSkipped(target) ? "skipped" : "clicked");
    if (target.bc.currentWindowGlobal !== target.wg) return gone();
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "outcome",
        gen: target.gen,
        id: target.id,
      });
      // `once`: a double-click whose second press did not run (agent-browser-parity P17).
      return reply === "skipped" || reply === "pending" || reply === "once" ? reply : "clicked";
    } catch {
      // The frame went away mid-question: its skip, if it said one, arrived before this.
      return gone();
    }
  },

  /**
   * Whether the frame of `target` has a load under way, as its own process sees it (issue #579):
   * a load its page's handlers started reaches the parent's progress a moment later.
   */
  async agentLoading(target: HintTarget): Promise<boolean> {
    if (target.bc.currentWindowGlobal !== target.wg) return true; // it navigated already
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", { op: "loading" });
      return reply === true;
    } catch {
      return true; // the frame went away mid-question: a load took it
    }
  },

  /**
   * Waits in a frame's own process until its page has settled after an agent's step (issue
   * #579; docs/specs/mcp-forms.md F11): `ready`, from its DOMContentLoaded; `net`, until no
   * request the step started is open; then a quiet period, bounded (core AGENT_WAITS). The
   * answer is checked like any reply from a content process.
   * @param bc  none (a browser without a frame loader): null
   * @param ask  `until`: ms since the epoch, past which the child stops waiting
   * @returns null: the frame has no actor, its document went away, or the reply was malformed
   */
  async agentQuiet(
    bc: CanonicalBrowsingContext | null,
    ask: {
      ready?: boolean;
      after?: boolean;
      net?: boolean;
      quiet: number;
      still: number;
      max: number;
      until: number;
    },
  ): Promise<{ settled: "quiet" | "busy"; state: string } | null> {
    const actor = actorFor(bc);
    if (!actor) return null;
    try {
      const r = await actor.sendQuery("Vimma:AgentQuiet", ask);
      if (!r || typeof r !== "object" || !("settled" in r) || !("state" in r)) return null;
      const { settled, state } = r;
      if (settled !== "quiet" && settled !== "busy") return null;
      if (state !== "loading" && state !== "interactive" && state !== "complete") return null;
      return { settled, state };
    } catch {
      return null; // the frame navigated or its process went away
    }
  },

  /**
   * Which parts of the page changed in place since the agent's last click on `target` (#510),
   * in core's fixed words (FRAME_CHANGES), checked like any reply from a content process; null
   * when the frame has another document, did not watch that click, or answered wrongly. The
   * title and the address are the parent's to compare (#1791): a frame naming them is malformed.
   * `on` and `focused` (#2618) are indexes into the frame's list of the agent's elements: those
   * a state change turned selected, checked or pressed, and the one the focus moved to.
   */
  async agentChanges(
    target: HintTarget,
  ): Promise<{ changed: string[]; on: number[]; focused: number | null } | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return null;
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "changes",
        gen: target.gen,
        id: target.id,
      });
      if (!reply || typeof reply !== "object") return null;
      const { changed, on, focused } = reply as Record<string, unknown>;
      if (!Array.isArray(changed) || new Set(changed).size !== changed.length) return null;
      if (!changed.every((w) => FRAME_CHANGES.includes(w))) return null;
      const index = (i: unknown): i is number => Number.isInteger(i) && (i as number) >= 0;
      if (!Array.isArray(on) || on.length > MAX_TURNED_ON || !on.every(index)) return null;
      if (focused !== null && !index(focused)) return null;
      return {
        changed: FRAME_CHANGES.filter((w) => changed.includes(w)),
        on: changed.some((w) => TURNED_ON.includes(w)) ? [...new Set(on)] : [],
        focused: changed.includes("focus") ? focused : null,
      };
    } catch {
      return null;
    }
  },

  /**
   * What the field of a target from an agent's `vimma_elements` is now, for a fill with `value`
   * (docs/specs/mcp-forms.md F4, F6, F12, F13), checked like any reply from a content process;
   * `{ alive: false }` when it is gone, its frame shows another document or did not answer.
   * @returns null: a malformed reply
   */
  async agentInspectFill(target: HintTarget, value: string | boolean): Promise<FillTarget | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return { alive: false };
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "inspect-fill",
        gen: target.gen,
        id: target.id,
        value,
      });
      return raw === undefined ? { alive: false } : parseFillTarget(raw);
    } catch {
      return { alive: false };
    }
  },

  /**
   * Sets the field of a target from an agent's `vimma_elements` to `value` (docs/specs/
   * mcp-forms.md F12; security.md M27), once the child has seen it is still what the user was
   * asked about and not sensitive. The child answers before it sets the field, so a dialog the
   * page opens never holds the reply; `agentFillOutcome` says how it went.
   * @param asked  `until`: ms since the epoch; the child sets nothing later
   */
  async agentFill(
    target: HintTarget,
    {
      value,
      expect,
      until,
    }: {
      value: string | boolean;
      expect: { field: string; type: string | null };
      until: number;
    },
  ): Promise<"ok" | "gone" | "hidden" | "changed"> {
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "fill",
        gen: target.gen,
        id: target.id,
        value,
        expect,
        until,
      });
      return reply === "ok" || reply === "hidden" || reply === "changed" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * How the agent's last fill of `target`'s field went (docs/specs/mcp-forms.md F12): still to
   * run, the field kept its value, the page put it back, or it was skipped because the field
   * changed. A frame that went away is `gone`.
   */
  async agentFillOutcome(
    target: HintTarget,
  ): Promise<"pending" | "kept" | "reset" | "skipped" | "gone"> {
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "fill-outcome",
        gen: target.gen,
        id: target.id,
      });
      return reply === "pending" || reply === "kept" || reply === "reset" || reply === "skipped"
        ? reply
        : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * Submits the form of `target`'s field with its default button (docs/specs/mcp-forms.md F15;
   * security.md M28), once the child has seen that it still goes to the method and destination
   * the question named; the child answers before it submits.
   */
  async agentSubmit(
    target: HintTarget,
    { submit, until }: { submit: { method: string; action: string }; until: number },
  ): Promise<"ok" | "gone" | "changed"> {
    await afterCancelledSubmissions(target, until);
    if (target.bc.currentWindowGlobal !== target.wg) return "gone";
    try {
      const reply = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "submit",
        gen: target.gen,
        id: target.id,
        step: nextStep(target),
        submit,
        until,
      });
      return reply === "ok" || reply === "changed" ? reply : "gone";
    } catch {
      return "gone";
    }
  },

  /**
   * Whether any frame of `browser` shows a payment card field (docs/specs/mcp-checkpoints.md C6),
   * payment providers' frames of other sites included: each frame answers in its own process.
   * A frame that fails or does not answer within `ms` counts as one, so that a doubt asks; one
   * that navigated away mid-check, or has no actor (a data: or blob: document), does not. With
   * `lateMs` (the recorder's call, docs/specs/recorded-apis.md behaviour 8), a frame still to
   * answer at `ms` is waited for that much longer before it counts, and its answer then counts
   * as any other; a frame that goes away at any time, or no frame to ask, counts as one, since
   * a doubt costs the recorder only a request left out, where it would cost the agent a question.
   */
  async agentCards(
    browser: MozBrowser,
    ms: number,
    { lateMs = 0 }: { lateMs?: number } = {},
  ): Promise<boolean> {
    const frames = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [];
    const doubt = lateMs > 0;
    const timers: number[] = [];
    const after = (wait: number) =>
      new Promise((resolve) => {
        timers.push(setTimeout(resolve, wait, "late"));
      }) as Promise<"late">;
    const late = after(ms);
    /** The second wait, from the first frame found late. */
    let later: Promise<"late"> | null = null;
    try {
      const answers = await Promise.all(
        frames
          .filter((bc) => bc.currentWindowGlobal)
          .map(async (bc) => {
            const actor = actorFor(bc);
            if (!actor) return false;
            try {
              const query = actor.sendQuery("Vimma:AgentCards");
              let r = await Promise.race([query, late]);
              if (r === "late" && doubt) {
                r = await Promise.race([query, (later ??= after(lateMs))]);
              }
              return r !== false;
            } catch {
              return doubt; // the frame navigated, its process went away or its check threw
            }
          }),
      );
      return answers.includes(true) || (doubt && answers.length === 0);
    } finally {
      for (const t of timers) clearTimeout(t);
    }
  },

  /**
   * The page storage of the top-level document `wg` (docs/specs/recorded-apis.md behaviour 71;
   * security RA23), checked like any reply from a content process. Without `keys`, the values a
   * recording compares (recorded-derive.ts storageStrings, each held here to storageEntryOk so
   * that a page's process cannot hand in more or other entries); with `keys`, the text of each of those entries
   * or null. Null when the page did not answer within `ms`, navigated, or answered malformed.
   */
  async agentStorage(
    wg: WindowGlobalParent,
    keys: string[] | undefined,
    ms: number,
  ): Promise<[string, string, string][] | Map<string, string> | null> {
    if (keys !== undefined && keys.length > MAX_STORAGE_KEYS) return null;
    let timer: number | undefined;
    const late: Promise<"late"> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, "late");
    });
    try {
      const raw = await Promise.race([
        wg.getActor(NAME).sendQuery("Vimma:AgentStorage", keys === undefined ? {} : { keys }),
        late,
      ]);
      if (raw === "late" || raw === null || typeof raw !== "object") return null;
      if (keys === undefined) {
        // Each entry checked as the tracker would take it, so that a page's process cannot make
        // the parent hold more, or longer, strings than a derived value can be.
        if (!Array.isArray(raw) || raw.length > MAX_STORAGE_ENTRIES) return null;
        const out: [string, string, string][] = [];
        for (const e of raw) {
          if (!Array.isArray(e) || e.length !== 3 || !storageEntryOk(e[0], e[1], e[2])) return null;
          out.push([e[0], e[1], e[2]] as [string, string, string]);
        }
        return out;
      }
      const out: Map<string, string> = new Map();
      for (const key of keys) {
        const value = Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : null;
        if (typeof value === "string" && value.length <= MAX_STORAGE_ITEM_CHARS)
          out.set(key, value);
      }
      return out;
    } catch {
      return null; // the page navigated or its process went away
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * The password and payment card fields any frame of `browser` shows, for the words of a show's
   * or a payment's question (docs/specs/agent-task-sites.md T7). A frame that fails or does not
   * answer within `ms` adds nothing: the words warn, and no step waits on them.
   */
  async agentSecretFields(
    browser: MozBrowser,
    ms: number,
  ): Promise<{ password: boolean; card: boolean }> {
    const frames = browser.browsingContext?.getAllBrowsingContextsInSubtree() ?? [];
    let timer: number | undefined;
    const late: Promise<null> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, null);
    });
    try {
      const answers = await Promise.all(
        frames
          .filter((bc) => bc.currentWindowGlobal)
          .map(async (bc) => {
            try {
              const r = await Promise.race([
                actorFor(bc)?.sendQuery("Vimma:AgentSecretFields"),
                late,
              ]);
              return r && typeof r === "object"
                ? (r as { password?: unknown; card?: unknown })
                : null;
            } catch {
              return null; // the frame navigated or its process went away
            }
          }),
      );
      return {
        password: answers.some((a) => a?.password === true),
        card: answers.some((a) => a?.card === true),
      };
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * The text the agent's fills inserted in rich text editors of the frames `frames`
   * (agent-browser-parity P15; security.md M28, M97), one reply a frame, each checked like any
   * reply from a content process: null for a frame that did not answer within `ms`, answered
   * malformed, or went away, so that a doubt asks. A frame with no document now has nothing.
   */
  async agentTypedEditors(
    frames: CanonicalBrowsingContext[],
    ms: number,
  ): Promise<(SentFields | null)[]> {
    let timer: number | undefined;
    const late: Promise<null> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, null);
    });
    try {
      return await Promise.all(
        frames.map(async (bc) => {
          if (!bc.currentWindowGlobal) return { fields: [], hidden: 0, more: 0 };
          try {
            const raw = await Promise.race([
              actorFor(bc)?.sendQuery("Vimma:AgentTypedEditors"),
              late,
            ]);
            return parseSentFields(raw);
          } catch {
            return null; // the frame navigated or its process went away
          }
        }),
      );
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * What a payment's question needs of the control an agent's step presses (docs/specs/
   * mcp-checkpoints.md C6, C7): its words and the total the page states before it, checked like
   * any reply from a content process; null when it is gone or the reply is malformed.
   * @param target  an element of the agent's `vimma_elements`
   * @param by  `form`: its form's default button is pressed
   */
  async agentPayInfo(
    target: HintTarget,
    by: "click" | "form",
  ): Promise<{ texts: string[]; total?: string } | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return null;
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "pay",
        gen: target.gen,
        id: target.id,
        by,
      });
      return parsePayInfo(raw);
    } catch {
      return null;
    }
  },

  /**
   * The top page's headings, landmarks, forms and counts, for an agent's read (docs/specs/
   * lean-page-reading.md Design 3), checked like any reply from a content process (security.md
   * M7); null when the page did not answer within `ms`, failed or answered malformed. Asked of
   * `wg`, the document the read's text came from, so that no other document answers.
   */
  async agentOutline(
    wg: WindowGlobalParent,
    ms: number,
  ): Promise<ReturnType<typeof parseOutlineReply>> {
    let timer: number | undefined;
    const late: Promise<"late"> = new Promise((resolve) => {
      timer = setTimeout(resolve, ms, "late");
    });
    try {
      const actor = wg.getActor(NAME);
      const raw = await Promise.race([actor.sendQuery("Vimma:AgentOutline"), late]);
      return raw === "late" ? null : parseOutlineReply(raw);
    } catch {
      return null; // the page navigated or its process went away
    } finally {
      clearTimeout(timer);
    }
  },

  /**
   * The text of the page in `wg`, read by Firefox's page extractor in the page's own process,
   * for a read whose own reply could not be cloned (AgentPage#text, issue #1830); null when
   * the page did not answer with a string. Capped and wrapped by the caller as the extractor's
   * text is (security.md M7).
   */
  async agentText(
    wg: WindowGlobalParent,
    options: Parameters<PageExtractorParent["getText"]>[0],
  ): Promise<string | null> {
    try {
      const raw = await wg.getActor(NAME).sendQuery("Vimma:AgentText", options);
      return typeof raw === "string" ? raw : null;
    } catch {
      return null; // the page navigated or its process went away
    }
  },

  /**
   * The total the top page of `browser` states last (docs/specs/mcp-checkpoints.md C7), for a
   * key step, which presses no control; null when none, or the reply is malformed.
   */
  async agentPageTotal(browser: MozBrowser): Promise<string | null> {
    try {
      const raw = await actorFor(browser.browsingContext)?.sendQuery("Vimma:AgentTotal");
      return parsePayInfo({ texts: [], total: raw ?? undefined })?.total ?? null;
    } catch {
      return null;
    }
  },

  /**
   * What the agent's fills left in the document of `target` (docs/specs/agent-typed-sends.md
   * Y1), checked like any reply from a content process; null when the frame does not say.
   * @returns `gen`: the generation of the document's typed fields, which the click names
   */
  async agentTyped(target: HintTarget): Promise<(SentFields & { gen: number }) | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return null;
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "typed",
        gen: target.gen,
        id: target.id,
      });
      const fields = parseSentFields(raw);
      const gen = (raw as { gen?: unknown })?.gen;
      if (!fields || typeof gen !== "number" || !Number.isSafeInteger(gen) || gen < 0) return null;
      return { ...fields, gen };
    } catch {
      return null;
    }
  },

  /**
   * What a submission by the control an agent's step presses sends (docs/specs/
   * mcp-checkpoints.md Behaviour 4): the form's fields by name and value, no sensitive value,
   * hidden ones counted, but for `skip`, the fields of that frame's list the same call fills.
   * Checked like any reply from a content process; null when it is gone or malformed.
   */
  async agentSent(
    target: HintTarget,
    by: "click" | "form",
    skip: number[],
  ): Promise<SentFields | null> {
    if (target.bc.currentWindowGlobal !== target.wg) return null;
    try {
      const raw = await actorFor(target.bc)?.sendQuery("Vimma:AgentElement", {
        op: "sent",
        gen: target.gen,
        id: target.id,
        by,
        skip,
      });
      return parseSentFields(raw);
    } catch {
      return null;
    }
  },
};
