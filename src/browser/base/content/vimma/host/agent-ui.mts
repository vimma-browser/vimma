/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent question, run (docs/specs/vimma-mcp.md, decisions 13-16, 23-24, 29 C): AgentGate
// holds the questions; this shows the oldest in one window, the most recent normal one. It opens
// by itself only while that window is focused, out of fields, after 1,500 ms without a key and
// with nothing else open (core mayOpenByItself); otherwise it waits as `◇ agent 1?` for
// `ctrl+b shift+a` (`mcp.answer`). It never takes focus, raises the window or switches
// workspace: VimmaHost hands it the keys from its capture listener. A window not in front gets
// getAttention() and a desktop notification once per question, with no URL and no buttons.

import {
  agentAlertText,
  agentState,
  checkpointNotice,
  siteAddedNotice,
  deniedNotice,
  FULL_CONTROL,
  grantNotice,
  planNotice,
  isCheckpoint,
  isRecordAsk,
  isProposal,
  isSignInAsk,
  mayOpenByItself,
  moreNotice,
  noGrant,
  offersMore,
  offersKeep,
  offersReads,
  promptKey,
  questionLine,
  quietInMode,
  RAN_MS,
  ranNotice,
  opensRequestList,
  requestView,
  triesEnded,
} from "../core/agent-prompt.mjs";
import { chordFromEvent, formatKey } from "../core/keys.mjs";
import { isBuiltinConn } from "../core/agent.mjs";
import { PLAN_TOOL } from "../core/agent-plan.mjs";
import { builtinStatus } from "../core/agent-chat.mjs";
import { allowanceStatus } from "../core/api-allowance.mjs";
import { AgentGate } from "./AgentGate.sys.mjs";
import { AgentTabMarks } from "./agent-marks.mjs";
import { AgentHandoff } from "./agent-handoff.mjs";
import {
  handoffAlert,
  handoffKey,
  handoffLine,
  handoffNotice,
  handoffStatus,
} from "../core/agent-handoff.mjs";
import { fieldsOf } from "./browser-ops.mjs";
import { HostServices } from "./host-services.mjs";
import { McpHost } from "./mcp-ops.mjs";

import type { Question, GateEvent } from "./AgentGate.sys.mjs";
import type { HandoffEvent } from "./agent-handoff.mjs";
import type { AgentPrompt } from "../ui/agent-prompt.mjs";
import type { ConnId } from "../core/agent.mjs";
import type { ChatNotices } from "../core/agent-notices.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils" | "clearTimeout" | "setTimeout" | "ApiHost">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  ApiHost: "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
});

/** Firefox's own arming delay for security dialogs (modules/libpref/init/all.js). */
const ARMING_PREF = "security.dialog_enable_delay";
/** How often a waiting question checks whether it may open now. */
const POLL_MS = 250;
/** The same for a question with no time limit, which nothing hurries. */
const UNTIMED_POLL_MS = 1000;
/** How often the status bar's grant minutes are redrawn while a grant runs. */
const TICK_MS = 15_000;
/**
 * A held notice (spec ship-vimma-ctl, decision 9) shows this long after the line is free, so the
 * agent's first question, which follows its hello at once, comes first, and an answer's own
 * notice is read before it (showHeld also waits for that notice to go).
 */
const HELD_DELAY_MS = 1600;
/** How long a held notice stays: as long as an update announcement. */
const HELD_MS = 6000;

/** What the host tells the agent UI about one window. */
interface AgentWindow {
  prompt: AgentPrompt;
  /** focus is in an editable field (insert mode) */
  inField: () => boolean;
  /** a picker, prompt, panel or the command line is open */
  otherOpen: () => boolean;
  /** a key sequence is under way (after ctrl+b) */
  pending: () => boolean;
  /** `ms`: how long it stays */
  notice: (text: string, ms?: number) => void;
  /** a notice is on screen */
  noticeOpen: () => boolean;
  /** a y/N on the prompt line */
  ask: (question: string, yes: () => void) => void;
  /** redraw the status bar */
  emit: () => void;
  /** how a grant's notice says it ends: the key of agent_prompt in force (unbind-all 11) */
  agentKey: () => string | null;
  /** the chat window's prompt slot (docs/specs/builtin-agent.md Behaviour 27) */
  slot?: AgentPrompt;
  /** the connection of the conversation the chat window shows, while it is open */
  slotConn?: () => ConnId | null;
  /** focus is in the chat window */
  chatFocused?: () => boolean;
  /** the slot opened or closed */
  slotChanged?: () => void;
  /** focus the chat window (its question waits there) */
  focusChat?: () => void;
  /** the chat window's input, if it has focus, leaves it for the transcript (normal mode) */
  chatNormal?: () => void;
  /** opens `:mcp request`'s view (docs/specs/agent-export.md behaviour 7) */
  showRequest?: (view: { title: string; body: string }, waits: () => boolean) => boolean;
  /** that view is open: its keys are its own */
  requestOpen?: () => boolean;
}

const windows: Map<BrowserWindow, AgentWindow> = new Map();
/** When each window last had a key. */
const lastKey: WeakMap<BrowserWindow, number> = new WeakMap();
/**
 * The question on screen: which, where, the digits typed, and whether in a chat window's slot
 * rather than on the question line.
 */
let current: {
  id: number;
  win: BrowserWindow;
  count: string;
  question: Question;
  slot: boolean;
} | null = null;
/**
 * The hand-off line on screen (docs/specs/agent-one-question.md behaviour 7): which tab, in which
 * window. It shows only while no question waits, so that it never holds a question back.
 */
let line: { tab: MozTabbrowserTab; win: BrowserWindow } | null = null;
/** Each hand-off line's timeout, from when it first showed: then it closes unanswered. */
const lineTimers: Map<MozTabbrowserTab, number> = new Map();
/** Hand-offs the desktop notification was given for (once each). */
let alerts = 0;
/** Questions a window not in front was told about already (decision 15: once each). */
const alerted = new Set();
let poll: number | null = null;
let tick: number | null = null;
/** A notice that waits until no question waits, and its timer. */
let held: string | null = null;
let heldTimer: number | null = null;
/** Since when no question has waited (0 while one waits). */
let freeSince = 0;
let listening = false;

/** The window that asks: the most recent normal (non-private) browser window. */
function askingWindow() {
  let best = null;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (!windows.has(win) || lazy.PrivateBrowsingUtils.isWindowPrivate(win)) continue;
    best = win;
  }
  const top = Services.wm.getMostRecentWindow("navigator:browser");
  if (top && windows.has(top) && !lazy.PrivateBrowsingUtils.isWindowPrivate(top)) return top;
  return best;
}

const isFocused = (win: BrowserWindow) => Services.focus.activeWindow === win;

const isFullscreen = (win: BrowserWindow) =>
  win.document.documentElement.hasAttribute("inDOMFullscreen");

const grantMinutes = () => McpHost.config?.grantMinutes ?? 0;
const armMs = () => Services.prefs.getIntPref(ARMING_PREF, 1000);

/** Window events after which the line must arm again (security.md M4). */
const REARM_EVENTS = ["activate", "deactivate", "focus", "blur"];
const rearmers: WeakMap<BrowserWindow, (e: Event) => void> = new WeakMap();

/**
 * The window came to the front or left it, or its page was hidden or shown: a just-focused
 * window counts as one being typed in (no opening by itself for 1.5 s), and an open line arms
 * again, so a key meant for another window never answers it.
 */
function onWindowChange(win: BrowserWindow, e: Event) {
  // focus and blur bubble from every element: only the window's own count.
  if ((e.type === "focus" || e.type === "blur") && e.target !== win) return;
  lastKey.set(win, Date.now());
  if (current?.win === win) promptOf(current)?.rearm(armMs());
}

/**
 * Where a question shows: the line, or the chat window's slot.
 */
function promptOf({ win, slot }: { win: BrowserWindow; slot: boolean }) {
  const w = windows.get(win);
  return slot ? w?.slot : w?.prompt;
}

/**
 * The window whose chat shows the conversation that asks: its questions go to that window's
 * slot, not the line (docs/specs/builtin-agent.md Behaviour 27), one place at a time.
 */
function slotWindow(conn: ConnId): BrowserWindow | null {
  for (const [win, w] of windows) {
    if (w.slot && w.slotConn?.() === conn && !lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      return win;
    }
  }
  return null;
}

function open(win: BrowserWindow, q: Question, slot: boolean = false) {
  const w = windows.get(win);
  const prompt = slot ? w?.slot : w?.prompt;
  if (!w || !prompt) return false;
  const line = questionLine(q, {
    grantMinutes: grantMinutes(),
    agentWorkspace: McpHost.workspaceName,
    slot,
  });
  const shown = prompt.show(line, armMs());
  if (!shown) return false;
  current = { id: q.id, win, count: "", question: q, slot };
  if (slot) w.slotChanged?.();
  // agent-apis behaviour 51, decision 44: a batch's list of every request opens with its
  // question, each time the question shows, in this window or another, so that no request
  // waits behind a line the window cut; `q` closes it and the question is answered after, as
  // from `:mcp request`.
  const view = opensRequestList(q) ? requestView(q) : null;
  if (view) w.showRequest?.(view, () => AgentGate.waiting.some((x) => x.id === q.id));
  return true;
}

/** Back to waiting: the line or the slot closes, the question stays queued. */
function close() {
  if (!current) return;
  const was = current;
  promptOf(was)?.hide();
  current = null;
  if (was.slot) windows.get(was.win)?.slotChanged?.();
}

/**
 * Opens `tab`'s hand-off line in `win`, armed as a question is (security.md M4), and starts its
 * timeout the first time it shows: the ask timeout, within the question limit of the task that
 * handed the tab over (builtin-agent-cli-vibe D6).
 */
function openLine(win: BrowserWindow, tab: MozTabbrowserTab) {
  const w = windows.get(win);
  const what = AgentHandoff.what(tab);
  if (!w || !what) return false;
  if (!w.prompt.show(handoffLine(what), armMs())) return false;
  line = { tab, win };
  if (!lineTimers.has(tab)) {
    lineTimers.set(
      tab,
      lazy.setTimeout(
        () => {
          lineTimers.delete(tab);
          if (line?.tab === tab) closeLine();
          AgentHandoff.later(tab);
        },
        AgentGate.askTimeoutMs(AgentHandoff.conn(tab) ?? undefined),
      ),
    );
  }
  return true;
}

/** The hand-off line closes; the hand-off stays. */
function closeLine() {
  if (!line) return;
  windows.get(line.win)?.prompt.hide();
  line = null;
}

/** Show, hide or wait for the oldest hand-off line while no question waits or shows. */
function syncLine(head: Question | null) {
  const lines = AgentHandoff.lines();
  for (const [tab, timer] of lineTimers) {
    if (!lines.includes(tab)) {
      lazy.clearTimeout(timer);
      lineTimers.delete(tab);
    }
  }
  if (line && (head || current || !AgentHandoff.waiting().includes(line.tab))) closeLine();
  const next = lines[0];
  if (head || current || line || !next) return;
  const win = askingWindow();
  const w = win && windows.get(win);
  if (!win || !w) return;
  if (
    mayOpenByItself({
      focused: isFocused(win),
      inField: w.inField(),
      sinceKeyMs: Date.now() - (lastKey.get(win) ?? 0),
      otherOpen: w.otherOpen(),
      fullscreen: isFullscreen(win),
    })
  ) {
    openLine(win, next);
  }
  if (!line) {
    poll ??= lazy.setTimeout(() => {
      poll = null;
      sync();
    }, POLL_MS);
  }
}

function redraw() {
  for (const w of windows.values()) w.emit();
}

/** Show, hide or wait for the oldest question; mark a window not in front once per question. */
function sync() {
  const waiting = AgentGate.waiting;
  const head = waiting[0] ?? null;
  for (const id of alerted) if (!waiting.some((q) => q.id === id)) alerted.delete(id);
  // A hand-off line holds no question back (M112): it gives up its place before the question
  // looks for one, and comes back once nothing waits.
  if (head) closeLine();
  if (current && current.id !== head?.id) close();
  // A chat window opened or closed on the conversation that asks moves its question.
  const inSlot = head ? slotWindow(head.conn) : null;
  if (current && (current.slot ? current.win !== inSlot : !!inSlot)) close();
  if (head && !current && inSlot) open(inSlot, head, true);
  if (head && !current && !inSlot) {
    const win = askingWindow();
    const w = win && windows.get(win);
    if (win && w) {
      const focused = isFocused(win);
      const now = Date.now();
      if (
        mayOpenByItself({
          focused,
          inField: w.inField(),
          sinceKeyMs: now - (lastKey.get(win) ?? 0),
          otherOpen: w.otherOpen(),
          fullscreen: isFullscreen(win),
        })
      ) {
        open(win, head);
      } else if (!focused && !alerted.has(head.id)) {
        alerted.add(head.id);
        attention(win, head);
      }
    }
  }
  if (head && !current) {
    poll ??= lazy.setTimeout(
      () => {
        poll = null;
        sync();
      },
      // A conversation's checkpoint may wait for hours (agent-chat-v2 V1): it looks less often.
      head.deadline === null ? UNTIMED_POLL_MS : POLL_MS,
    );
  }
  syncLine(head);
  if (head) freeSince = 0;
  else freeSince ||= Date.now();
  if (held !== null) {
    heldTimer ??= lazy.setTimeout(showHeld, HELD_DELAY_MS);
  }
  if (AgentGate.grants().length) {
    tick ??= lazy.setTimeout(() => {
      tick = null;
      sync();
    }, TICK_MS);
  }
  redraw();
}

/**
 * The held notice, once no question has waited for HELD_DELAY_MS and no other notice is on
 * screen, so it never cuts short the notice of what an agent just did; until then, it tries
 * again.
 */
function showHeld() {
  heldTimer = null;
  if (held === null || AgentGate.waiting.length) return;
  const win = askingWindow();
  const w = win && windows.get(win);
  const wait = freeSince ? freeSince + HELD_DELAY_MS - Date.now() : HELD_DELAY_MS;
  if (!w || wait > 0 || w.noticeOpen()) {
    heldTimer = lazy.setTimeout(showHeld, Math.max(wait, POLL_MS));
    return;
  }
  w.notice(held, HELD_MS);
  held = null;
}

/**
 * Decision 15: the urgency hint, and a desktop notification with who and what, never a URL or
 * title, and no buttons (an approval outside Vimma's view and its arming delay).
 */
function attention(win: BrowserWindow, q: Question) {
  try {
    win.getAttention();
  } catch (e) {
    console.error("vimma agent: getAttention", e);
  }
  // A conversation's checkpoint has its own notification, without the conversation's title
  // (docs/specs/agent-chat-v2.md V5; AgentUi.chatNotice).
  if (isBuiltinConn(q.conn) && isCheckpoint(q)) return;
  desktopAlert(`vimma-agent-${q.id}`, agentAlertText(q));
}

/**
 * A desktop notification, unless `[mcp] notify = false`. `name`: a later one of the same name
 * replaces it.
 */
function desktopAlert(name: string, text: string) {
  if (McpHost.config?.notify === false) return;
  try {
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(name, "", "Vimma", text, false);
    Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService).showAlert(alert);
  } catch (e) {
    console.error("vimma agent: notification", e);
  }
}

/**
 * `q` with the start question's words for the notice after its `a`
 * (docs/specs/agent-one-question.md behaviour 1): a grant made on a later question says them too,
 * with the mode in force and no service, since only the start question named any.
 */
const withStart = (q: Question): Question =>
  q.start ? q : { ...q, start: { mode: McpHost.askMode, tokens: [] } };

/**
 * The notices for what the gate did (decisions 16, 20, 23), in the window that asks.
 */
function onGate(event: GateEvent | undefined) {
  const win = current?.win ?? askingWindow();
  const w = win && windows.get(win);
  // A built-in conversation's steps under its grant are in its transcript, and its running
  // task in the status bar (docs/specs/builtin-agent.md Behaviour 12, 35): no notice for each.
  // The sign-in question's notice says what its answer wrote, so it comes from the caller once
  // the line is written (docs/specs/recorded-apis.md behaviour 42), not at the key press.
  // A recording's start says it runs once it has started (recorded-apis behaviour 48), since
  // the checks after the yes may still refuse it.
  // docs/specs/agent-one-question.md decision 20: in the mode `start` a call under a grant and a
  // routine notice show nothing; `:mcp log`, the tab marks and the status bar keep them.
  const quiet =
    (event !== undefined && quietInMode(event, McpHost.askMode)) ||
    (event?.kind === "ran" && isBuiltinConn(event.conn)) ||
    ((event?.kind === "answered" || event?.kind === "timeout") && isSignInAsk(event.question)) ||
    (event?.kind === "answered" && event.answer === "once" && isRecordAsk(event.question));
  if (event && w && !quiet) {
    if (
      event.kind === "answered" &&
      (event.answer === "once" || event.answer === "grant") &&
      event.question.tool === PLAN_TOOL
    ) {
      // agent-browser-parity P23: the plan's sites are the task's, with the grant `a` made.
      w.notice(
        planNotice(withStart(event.question), event.length, event.released ?? 0, w.agentKey()),
      );
    } else if (
      event.kind === "answered" &&
      event.answer === "grant" &&
      (event.length || event.question.what?.token === true)
    ) {
      // A token service's `a` under a grant in force covers the service only: no length
      // (docs/specs/agent-apis.md behaviour 16).
      w.notice(
        grantNotice(withStart(event.question), event.length, event.released ?? 0, w.agentKey()),
      );
    } else if (
      event.kind === "answered" &&
      event.answer === "once" &&
      isCheckpoint(event.question)
    ) {
      // mcp-checkpoints Behaviour 6: where the form went, or where the payment was made; for a
      // proposal, whether it is tried or kept (agent-apis behaviour 30).
      w.notice(checkpointNotice(event.question, false, event.choice));
    } else if (
      event.kind === "answered" &&
      event.answer === "here" &&
      event.question.what?.newSite
    ) {
      // docs/specs/agent-task-sites.md T5: the site is the task's until the grant ends.
      w.notice(siteAddedNotice(event.question));
    } else if (event.kind === "answered" && event.answer === "here") {
      // mcp-consequence Behaviour 4: that button on that site, for the rest of the grant.
      w.notice(checkpointNotice(event.question, true));
    } else if (event.kind === "answered" && event.answer === "more") {
      // agent-apis behaviour 39: the write sent, and what may follow it unasked.
      w.notice(moreNotice(event.question, w.agentKey()));
    } else if (event.kind === "answered" && event.answer === "deny") {
      w.notice(deniedNotice(event.question, "user"));
    } else if (event.kind === "answered" && event.answer === "mute") {
      w.notice(deniedNotice(event.question, "mute"));
    } else if (event.kind === "timeout") {
      w.notice(deniedNotice(event.question, "timeout"));
    } else if (event.kind === "ran") {
      w.notice(ranNotice(event, event.until, Date.now()));
    } else if (event.kind === "allowed") {
      // agent-apis behaviour 42: every write a standing allowance covers is said as it happens,
      // a built-in conversation's too.
      w.notice(event.text);
    } else if (event.kind === "notice" && event.hold) {
      held = event.text;
    } else if (event.kind === "notice") {
      w.notice(event.text);
    }
  }
  if (
    event?.kind === "ran" ||
    event?.kind === "allowed" ||
    (event?.kind === "answered" && event.answer !== "deny")
  ) {
    // `◇ agent ·` for RAN_MS, then back.
    lazy.setTimeout(redraw, RAN_MS + 50);
  }
  sync();
}

/**
 * A payment step was refused and its tab handed to the user (agent-one-question behaviour 7): the
 * notice in the window that asks, and while that window is not in front, the urgency hint and a
 * desktop notification with no site or amount.
 */
function onHandoff(event: HandoffEvent) {
  if (event.kind === "handed") {
    const win = askingWindow();
    const w = win && windows.get(win);
    if (win && w) {
      w.notice(handoffNotice(event.what));
      if (!isFocused(win)) {
        try {
          win.getAttention();
        } catch (e) {
          console.error("vimma agent: getAttention", e);
        }
        desktopAlert(
          `vimma-agent-handoff-${++alerts}`,
          handoffAlert(event.what.who, event.what.kind),
        );
      }
    }
  }
  sync();
}

/**
 * A key while the hand-off line is open in `win`: `y` goes to the tab, `n`, Esc and Enter close
 * the line, and nothing answers it before it is armed (security.md M4), as on a question's line.
 * @returns whether the key was the line's
 */
function lineKey(win: BrowserWindow, e: KeyboardEvent): boolean {
  const w = windows.get(win);
  if (!line || !w?.prompt.isOpen) return false;
  if (w.requestOpen?.()) return false;
  const chord = chordFromEvent(e);
  if (!chord) return false;
  if (chord.ctrl || chord.alt || chord.meta) return false;
  if (w.pending()) return false;
  if (w.otherOpen()) {
    closeLine();
    sync();
    return false;
  }
  e.preventDefault();
  e.stopPropagation();
  if (!w.prompt.armed) {
    w.prompt.rearm(armMs());
    return true;
  }
  if (e.repeat) return true;
  const answer = handoffKey(formatKey(chord));
  if (!answer) return true;
  const { tab } = line;
  closeLine();
  if (answer === "go") {
    const refused = AgentHandoff.go(tab);
    if (refused) w.notice(`could not go to the tab: ${refused}`);
  } else {
    AgentHandoff.later(tab);
  }
  sync();
  return true;
}

export const AgentUi = {
  /**
   * A conversation's task ended or asks a checkpoint (docs/specs/agent-chat-v2.md Behaviours
   * 6-7): the notice in the window that asks, unless a chat window shows that conversation with
   * focus, where the user sees it already; and the desktop notification while that window is
   * not in front.
   */
  chatNotice(conn: ConnId, { notice, alert }: ChatNotices) {
    for (const [win, w] of windows) {
      if (w.slotConn?.() === conn && w.chatFocused?.() && isFocused(win)) return;
    }
    const win = askingWindow();
    const w = win && windows.get(win);
    if (!win || !w) return;
    w.notice(notice);
    if (!isFocused(win)) desktopAlert(`vimma-agent-chat-${conn}`, alert);
  },

  /**
   * A browser window's prompt and what the host knows about it (VimmaHost.init).
   */
  register(win: BrowserWindow, w: AgentWindow) {
    windows.set(win, w);
    const rearm = (e: Event) => onWindowChange(win, e);
    rearmers.set(win, rearm);
    for (const type of REARM_EVENTS) win.addEventListener(type, rearm, true);
    win.document.addEventListener("visibilitychange", rearm, true);
    if (!listening) {
      listening = true;
      AgentGate.addListener(onGate);
      // agent-browser-parity behaviour 13: the tab line and the status bar draw the agent mark.
      AgentTabMarks.addListener(redraw);
      AgentHandoff.addListener(onHandoff);
    }
  },

  /** @param win  closing (VimmaHost.uninit) */
  unregister(win: BrowserWindow) {
    const rearm = rearmers.get(win);
    if (rearm) {
      for (const type of REARM_EVENTS) win.removeEventListener(type, rearm, true);
      win.document.removeEventListener("visibilitychange", rearm, true);
    }
    if (current?.win === win) current = null;
    if (line?.win === win) line = null;
    windows.get(win)?.prompt.destroy();
    windows.delete(win);
    if (!windows.size && listening) {
      listening = false;
      AgentGate.removeListener(onGate);
      AgentTabMarks.removeListener(redraw);
      AgentHandoff.removeListener(onHandoff);
    }
    sync();
  },

  /**
   * Every keydown in `win`, before any binding: the open question's keys (consumed), or a
   * timestamp for the "no key for 1,500 ms" rule. Chords with ctrl, alt or meta go on to the
   * bindings. A held key never counts; nothing counts before the line is armed.
   * @returns whether the key was the question's
   */
  onKey(win: BrowserWindow, e: KeyboardEvent): boolean {
    lastKey.set(win, Date.now());
    if (line?.win === win) return lineKey(win, e);
    if (!current || current.win !== win) return false;
    const w = windows.get(win);
    const prompt = promptOf(current);
    if (!w || !prompt?.isOpen) return false;
    // `:mcp request` is open over the question: its keys scroll and close it (VimmaHost).
    if (w.requestOpen?.()) return false;
    // The slot takes keys only while focus is in its chat window (Behaviour 27).
    if (current.slot && !w.chatFocused?.()) return false;
    const chord = chordFromEvent(e);
    if (!chord) return false; // a bare modifier: shift for `Y`
    if (chord.ctrl || chord.alt || chord.meta) return false;
    // The rest of a sequence (the g of ctrl+b g) is the bindings' (security.md M4).
    if (w.pending()) return false;
    // Another prompt, picker or the command line opened over the line takes the keys; the line
    // goes back to waiting and comes back when it closes.
    if (!current.slot && w.otherOpen()) {
      close();
      sync();
      return false;
    }
    // A question with a text the line cannot show (a save's file): `:` opens the command line
    // over the line, for `:mcp request` (docs/specs/agent-export.md behaviour 7). `:` never
    // answers a question, so letting it through cannot answer this one. In the chat window's
    // slot, which takes every key while the window has focus, `:` opens the view itself.
    const view = formatKey(chord) === ":" ? requestView(current.question) : null;
    if (view && !current.slot) {
      close();
      sync();
      return false;
    }
    if (view && current.slot) {
      e.preventDefault();
      e.stopPropagation();
      const { id } = current;
      w.showRequest?.(view, () => AgentGate.waiting.some((q) => q.id === id));
      return true;
    }
    e.preventDefault();
    e.stopPropagation();
    // Not armed yet: the delay starts again, so typing on through the line never answers it.
    if (!prompt.armed) {
      prompt.rearm(armMs());
      return true;
    }
    if (e.repeat) return true;
    const q = current.question;
    const result = promptKey({ count: current.count }, formatKey(chord), {
      full: q.tool === FULL_CONTROL,
      noGrant: noGrant(q),
      dangerous: !!fieldsOf(q.what).danger,
      // mcp-consequence K5: a form checkpoint under a grant may offer `a`; a payment never.
      here: isCheckpoint(q) && !!fieldsOf(q.what).here && !fieldsOf(q.what).pay,
      // agent-apis behaviour 50: a single API write under a grant may offer `m`.
      more: offersMore(q),
      // agent-apis behaviour 30: a proposal is tried (`t`) or kept (`k`); a widening is only
      // tried (decision 48), but a kept recorded service's (recorded-apis decision 70).
      propose: isProposal(q),
      tryOnly: !offersKeep(q),
      // recorded-apis behaviour 68: `r` keeps a recorded proposal with its searches sent by
      // POST labelled reads, where the question offers it.
      reads: offersReads(q),
      // recorded-apis behaviour 48: a recording's start takes `y` and `n` only.
      yesNo: isRecordAsk(q),
    });
    if (result.kind === "count") {
      current.count = result.count;
      prompt.setCount(result.count);
    } else if (result.kind === "answer") {
      const { id, slot } = current;
      close();
      AgentGate.answer(id, result.answer);
      // Esc refuses, and in the chat window it also leaves the input, as it does with no
      // question: else the window's key that follows (`n`, a new conversation) is typed into
      // the input, which takes keys again once the slot closes.
      if (slot && formatKey(chord) === "esc") w.chatNormal?.();
    }
    return true;
  },

  /**
   * Focus moved in `win`: into a field, the line goes back to waiting (decision 14), so what
   * is typed there is never an answer.
   */
  onFocusChange(win: BrowserWindow) {
    if (line?.win === win && windows.get(win)?.inField()) {
      closeLine();
      sync();
      return;
    }
    if (current?.win !== win || current.slot) return;
    if (windows.get(win)?.inField()) {
      close();
      sync();
    }
  },

  /**
   * `ctrl+b shift+a` (`mcp.answer`): the waiting question opens here, whatever the guards say;
   * with none, every grant ends at once (docs/specs/mcp-grants.md G4: ending is the safe
   * direction, so it takes no second key).
   */
  answer(win: BrowserWindow) {
    const w = windows.get(win);
    if (!w) return;
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
      w.notice("agent requests are answered in a normal window");
      return;
    }
    const head = AgentGate.waiting[0];
    if (head) {
      // Its conversation's chat window shows it: it is answered there (Behaviour 27).
      if (current?.slot) {
        windows.get(current.win)?.focusChat?.();
        AgentUi.rearmSlot(current.win);
        return;
      }
      if (current?.win === win) return;
      close();
      if (!open(win, head)) w.notice("agent request: leave full screen to answer it");
      redraw();
      return;
    }
    // agent-one-question behaviour 7: a tab handed to the user and not yet visited opens its
    // line, as a waiting question does. A press while a hand-off line is open in this window
    // ends the grants, so the one-key stop (M5) never waits on a visit.
    const handed = AgentHandoff.oldest();
    if (handed && line?.win !== win) {
      closeLine();
      if (!openLine(win, handed)) w.notice("agent request: leave full screen to answer it");
      redraw();
      return;
    }
    closeLine();
    // The built-in agent's running tasks stop too (docs/specs/builtin-agent.md Behaviour 16).
    HostServices.agentChat.stopAll();
    const ended = AgentGate.revoke();
    // agent-apis decision 36: every agent's tried API ends with its grants.
    const tries = lazy.ApiHost.endAgentTries();
    w.notice(
      ended || tries
        ? `mcp: ended ${ended} agent grant${ended === 1 ? "" : "s"}${triesEnded(tries)}`
        : "no agent requests waiting and no grants",
    );
  },

  /**
   * The status bar's agent segment (decision 24), or null, with the built-in agent's running
   * tasks (docs/specs/builtin-agent.md Behaviour 35).
   */
  status() {
    const handoffs = handoffStatus(AgentHandoff.waiting().length);
    const state = agentState({
      connections: AgentGate.connections.length,
      waiting: AgentGate.waiting.length,
      grants: AgentGate.grants(),
      ranAt: AgentGate.ranAt,
      now: Date.now(),
    });
    // agent-one-question behaviour 7: a handed-over tab waits for the user after the agent quit.
    if (!state) {
      return handoffs
        ? { waiting: 0, minutes: null, ran: false, builtin: null, allowance: null, handoffs }
        : null;
    }
    const running = HostServices.agentChat
      .list()
      .flatMap((c) => (c.running && c.budget ? [c.budget] : []));
    // agent-apis behaviour 42: a standing write allowance in force, with the writes it has left.
    const allowance = allowanceStatus(AgentGate.writeAllowances());
    return { ...state, builtin: builtinStatus(running), allowance, handoffs };
  },

  /**
   * Focus came into `win`'s chat window: a question in its slot arms again (security.md M43).
   */
  rearmSlot(win: BrowserWindow) {
    if (current?.win === win && current.slot) windows.get(win)?.slot?.rearm(armMs());
  },

  /** A chat window opened, closed or switched conversation: its question may move. */
  refresh() {
    sync();
  },

  /**
   * The window that asks and shows the notices: where the user answers (mcp-drive D6 names
   * another window that a show switched).
   */
  askingWindow(): BrowserWindow | null {
    return askingWindow();
  },

  /** Test-only: the question on screen. */
  get _current() {
    return current;
  },

  /** Test-only: the hand-off line on screen. */
  get _line() {
    return line;
  },

  /**
   * Test-only: forget a held notice not yet shown (its timer then finds none), so that one test
   * file's notice never shows in the next file of the same browser.
   */
  _dropHeld() {
    held = null;
  },
};
