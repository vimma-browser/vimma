/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The control socket's server, protocols 1 and 2 (specs: docs/specs/m0-control-server.md,
// docs/specs/m0-control-protocol-and-vimma-ctl.md; ADR-007; protocol 2's roles:
// docs/specs/vimma-mcp.md, ADR-019). One per app, not per window. JSON lines over TCP on
// 127.0.0.1, a token from <profile>/vimma-control.json (0600) required before any command.
//
// Two switches, two roles (vimma-mcp decision 3): `vimma.control.enabled` serves `full` (v1's
// commands: keys, state, open, theme), `[mcp] enabled` / `:mcp on` serves `agent` (the agent
// commands only, confined to the agent workspace and confirmed, ctl/agent-commands.mts). Either
// starts the server; it stops when both are off. A connection's role is fixed by its hello, and
// every command is checked against it.
//
// A third way in, for an agent CLI the built-in agent runs (docs/specs/builtin-agent-cli.md C1,
// C3): a one-time ticket bound to one conversation's gate connection (`builtin:<n>`). While a
// ticket is live the server listens even with both switches off, and then takes nothing but a
// ticket; no discovery file names it. A ticket's connection acts as the conversation, on its
// tabs and under its grant, never as an MCP agent of its own.

import {
  AGENT_COMMANDS,
  CONTROL_COMMANDS,
  CONTROL_PROTOCOL,
  LATEST_PROTOCOL,
  LineFramer,
  PROTOCOLS,
  ROLES,
  MAX_LINE_LENGTH,
  RESERVED_COMMANDS,
  tokensEqual,
  validateMessage,
  CHALLENGE_CONTEXT,
  TICKET_CONTEXT,
  controlUpdateState,
} from "../core/control.mjs";
import { isCtlVersion } from "../core/ctl-version.mjs";
import { parseKey } from "../core/keys.mjs";
import { VimmaHost } from "../host/VimmaHost.sys.mjs";
import { PaneViews } from "../split/PaneView.mjs";
import { tabAsleep } from "../services/TabSleep.sys.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { MCP_CHANGED_TOPIC, MCP_ENABLED_PREF, McpHost } from "../host/mcp-ops.mjs";
import { ControlHost } from "../host/control-ops.mjs";
import { VimmaUpdates } from "../updates/VimmaUpdates.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { AgentError, forgetAgentConnection, runAgentCommand } from "./agent-commands.mjs";
import { AgentStepAnswer } from "./agent-errors.mjs";

import type { Chord } from "../core/keys.mjs";
import type { Axis, Leaf, PaneNode, Panes } from "../core/panes.mjs";
import type { AgentConn } from "./agent-commands.mjs";

type LazyName =
  | "AppConstants"
  | "AsyncShutdown"
  | "BrowserWindowTracker"
  | "clearTimeout"
  | "PrivateBrowsingUtils"
  | "SessionStore"
  | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  SessionStore: "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const ENABLED_PREF = "vimma.control.enabled";
/** Test-only overrides of the spec's 5 s and 60 s. */
const HELLO_TIMEOUT_PREF = "vimma.control.helloTimeoutMs";
const IDLE_TIMEOUT_PREF = "vimma.control.idleTimeoutMs";
const HELLO_TIMEOUT_MS = 5000;
const IDLE_TIMEOUT_MS = 60000;
/** Authenticated connections; the next hello is told busy. */
const MAX_CONNECTIONS = 8;
/**
 * Of those, agent connections (security.md S5): agents never take every slot, so vimma-ctl
 * still gets in.
 */
const MAX_AGENT_CONNECTIONS = 4;
/** An agent connection's requests waiting or running at once; beyond, `busy`. */
const MAX_AGENT_INFLIGHT = 4;
/**
 * Connections still waiting for their hello. Anyone local can open those, so they are capped
 * apart from the authenticated ones and a new one evicts the oldest that has not spoken yet (else
 * the oldest): a flood of idle connections cannot lock out a client with the token, whose hello
 * may be in its socket before the server has read it (security.md S5, #1344).
 */
const MAX_WAITING = 2;
/** Unsent output beyond this means the client is not reading: close it. */
const MAX_PENDING_OUT = 4 * 1024 * 1024;
/** Refused connections allowed to linger for their answer at once. */
const MAX_CLOSING = 16;
const BACKLOG = 16;
const DISCOVERY_FILE = "vimma-control.json";
/** After an error that ends the connection: how long to wait for the client to close first. */
const DRAIN_MS = 1000;

/**
 * A refusal: `retryAfter` (milliseconds) only on a used-up rate's busy denial, to a client new
 * enough to read it (ctl/agent-commands.mts rateDenied).
 */
export type ProtocolError = { code: string; message: string; reason?: string; retryAfter?: number };
type Role = "agent" | "full";

/** What a hello for a role that is off is told: the switch that turns it on. */
const ROLE_OFF = {
  agent: "MCP is off in Vimma: run :mcp on (or set [mcp] enabled = true)",
  full: "the control socket is off: set the pref vimma.control.enabled to true",
};

/** The roles the switches serve now, in ROLES order. */
function enabledRoles(): Role[] {
  const on = {
    agent: McpHost.state.enabled,
    full: Services.prefs.getBoolPref(ENABLED_PREF, false),
  };
  return ROLES.filter((r) => on[r as Role]) as Role[];
}

let connectionIds = 0;

/**
 * A one-time ticket (docs/specs/builtin-agent-cli.md C3): `conn` and `state` are its
 * conversation's gate connection; `label` names the CLI in a notice; `live` is the connection
 * using it; `used` is set once one has; `session` is that connection's `vimma-ctl mcp` session
 * id, which only a reconnect of the same process knows. `onCommand` is the run's budget: told of
 * each command that reaches the gate, it returns why the command may not run, or null
 * (builtin-agent-cli C10). `inFlight` counts its commands running, and `onCommandEnd` is told
 * when one ends, so the run's clock can stand while every one waits on a checkpoint
 * (docs/specs/agent-chat-v2.md V3). `onResult` is told of each command's result on its way to the CLI,
 * for the page reads its next run is given (agent-chat-v2 Behaviour 24).
 */
type Ticket = {
  ticket: string;
  id: string;
  conn: string;
  state: AgentConn;
  label: string;
  live: Connection | null;
  used: boolean;
  session: string | null;
  onCommand: ((command: string) => string | null) | null;
  onCommandEnd: (() => void) | null;
  inFlight: number;
  onResult: ((command: string, args: Record<string, unknown>, result: unknown) => void) | null;
};
/** Live tickets, by id (HMAC-SHA256(ticket, TICKET_CONTEXT)). */
const tickets: Map<string, Ticket> = new Map();
/**
 * A new full connection asks the user first while an agent may be running with a shell that can
 * read the token (vimma-mcp decision 29): MCP is on, or an agent CLI's ticket is live, since a
 * CLI the built-in agent runs has its shell with MCP off too. With neither, nothing asks.
 */
const fullAsks = () => McpHost.state.enabled || tickets.size > 0;
/**
 * Request ids that a ticket connection's commands run under in its conversation's state:
 * negative, so they never meet the ids the conversation's own model loop uses (AgentChat).
 */
let ticketRids = 0;

/**
 * A failure the client caused (or `failed`): answered with `code`, not logged as a bug.
 */
class ControlError extends Error {
  declare code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/** Bytes as a hex string. */
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * HMAC-SHA256(key, message) over their UTF-8 bytes, as lowercase hex (protocol v1's `proof`).
 */
async function hmacHex(key: string, message: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(message))));
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * An XPCOM exception's result code (`Components.Exception`'s `result`), or undefined for
 * anything else thrown.
 */
const resultOf = (e: unknown) =>
  typeof e === "object" && e !== null && "result" in e ? e.result : undefined;

/** The browser window keys and state are for: the most recently focused one. */
function topWindow() {
  const win =
    lazy.BrowserWindowTracker.getTopWindow({ allowPopups: false }) ??
    Services.wm.getMostRecentWindow("navigator:browser");
  if (!win) throw new ControlError("failed", "no browser window");
  return win;
}

// ---------------------------------------------------------------------------------------------
// Key injection: chords become real key presses through a TextInputProcessor, so the host's
// keydown listener, Firefox's shortcuts and the page see what a keyboard would have produced.

/** vimma-core's named keys → DOM KeyboardEvent key and code. */
const NAMED_DOM_KEYS: Record<string, [string, string]> = {
  esc: ["Escape", "Escape"],
  enter: ["Enter", "Enter"],
  tab: ["Tab", "Tab"],
  space: [" ", "Space"],
  backspace: ["Backspace", "Backspace"],
  delete: ["Delete", "Delete"],
  up: ["ArrowUp", "ArrowUp"],
  down: ["ArrowDown", "ArrowDown"],
  left: ["ArrowLeft", "ArrowLeft"],
  right: ["ArrowRight", "ArrowRight"],
  home: ["Home", "Home"],
  end: ["End", "End"],
  pageup: ["PageUp", "PageUp"],
  pagedown: ["PageDown", "PageDown"],
  insert: ["Insert", "Insert"],
};
for (let i = 1; i <= 12; i++) NAMED_DOM_KEYS[`f${i}`] = [`F${i}`, `F${i}`];

/** US-layout keyCodes for printable characters that are not letters or digits. */
const PUNCTUATION_KEYCODES: Record<string, number> = {
  ";": 59,
  ":": 59,
  "=": 61,
  "+": 61,
  ",": 188,
  "<": 188,
  "-": 173,
  _: 173,
  ".": 190,
  ">": 190,
  "/": 191,
  "?": 191,
  "`": 192,
  "~": 192,
  "[": 219,
  "{": 219,
  "\\": 220,
  "|": 220,
  "]": 221,
  "}": 221,
  "'": 222,
  '"': 222,
  "!": 49,
  "@": 50,
  "#": 51,
  $: 52,
  "%": 53,
  "^": 54,
  "&": 55,
  "*": 56,
  "(": 57,
  ")": 48,
};

/** Chord flag, DOM key, DOM code. */
const MODIFIER_KEYS: Array<[keyof Chord, string, string]> = [
  ["ctrl", "Control", "ControlLeft"],
  ["alt", "Alt", "AltLeft"],
  ["shift", "Shift", "ShiftLeft"],
  ["meta", "Meta", "MetaLeft"],
];

/**
 * The KeyboardEvent init for a chord's key (modifiers are pressed separately).
 */
function keyInit(chord: Chord) {
  const named = NAMED_DOM_KEYS[chord.key];
  if (named) {
    const [key, code] = named;
    return key === " " ? { key, code, keyCode: 32 } : { key, code };
  }
  const ch = chord.key;
  if (/^[a-z]$/.test(ch)) {
    return {
      key: chord.shift ? ch.toUpperCase() : ch,
      code: `Key${ch.toUpperCase()}`,
      keyCode: ch.toUpperCase().charCodeAt(0),
    };
  }
  if (/^[0-9]$/.test(ch)) return { key: ch, code: `Digit${ch}`, keyCode: ch.charCodeAt(0) };
  return { key: ch, keyCode: PUNCTUATION_KEYCODES[ch] ?? 0 };
}

/**
 * The one processor every send-keys presses through, with its one callback. A key can open a
 * dialog that Firefox runs in a nested event loop ("Leave page?" in permitUnload, a window's
 * prompt): the key is still being dispatched until the dialog is answered, and while it is, no
 * other processor can begin a transaction on the window, but this one, with the same callback,
 * still can (TextInputProcessor::BeginInputTransactionInternal). So a later send-keys can answer
 * the dialog (#1306).
 * Its transaction is never ended, on purpose: ending it from a later send-keys while a key of an
 * earlier one is still being dispatched would leave that key's keyup to a processor that no
 * longer owns the window. Holding it takes nothing from anyone: a keyboard's IME or another
 * processor still takes the window whenever no key of ours is being dispatched, and a closed
 * window's widget unlinks it (TextInputProcessor::OnRemovedFrom).
 */
let processor: nsITextInputProcessor | null = null;
const processorCallback = () => true;

function beginInput(win: BrowserWindow) {
  processor ??= Cc["@mozilla.org/text-input-processor;1"].createInstance(Ci.nsITextInputProcessor);
  let begun = false;
  try {
    begun = processor.beginInputTransaction(win, processorCallback);
  } catch {
    // NS_ERROR_ALREADY_INITIALIZED: a key of ours waits on a dialog in another window.
  }
  if (!begun) {
    throw new ControlError("failed", "another input method owns the window's keyboard input");
  }
  return processor;
}

/**
 * Press and release each chord in `win`, holding its modifiers like a person would; resolves
 * with how many chords were pressed. The keys go in a task of their own, so that the result can
 * be answered while a key waits on a dialog it opened: then it is `{ sent, dialog: true }`, with
 * that key counted, and the keys after it are not pressed, because a dialog takes its keys only
 * after a wait (docs/specs/firefox-dialogs.md, decision 3) and would drop them (#1306). A
 * `dialogopen` while the keys are being pressed is a dialog in a nested event loop: one that
 * opens later, after the keys, does not hold them, and the result is then plain `{ sent }`.
 */
function pressChords(
  win: BrowserWindow,
  chords: Chord[],
): Promise<{ sent: number; dialog?: true }> {
  return new Promise((resolve, reject) => {
    let sent = 0;
    let dialog = false;
    const onDialog = () => {
      dialog = true;
      resolve({ sent, dialog: true });
    };
    Services.tm.dispatchToMainThread(() => {
      try {
        if (win.closed) throw new ControlError("failed", "the window closed");
        win.addEventListener("dialogopen", onDialog, true);
        const tip = beginInput(win);
        // Start with no modifier held: a send-keys whose key waits on a dialog still holds its
        // own (ctrl of ctrl+f4) in this shared processor, and the answer would go as ctrl+n.
        tip.shareModifierStateOf(null);
        const KeyboardEvent = win.KeyboardEvent;
        for (const chord of chords) {
          if (dialog) break;
          sent++;
          /** Modifiers pressed and not yet released. */
          const down: Array<[string, string]> = [];
          try {
            for (const [flag, key, code] of MODIFIER_KEYS) {
              if (!chord[flag]) continue;
              tip.keydown(new KeyboardEvent("", { key, code }));
              down.push([key, code]);
            }
            const event = new KeyboardEvent("", keyInit(chord));
            tip.keydown(event);
            tip.keyup(event);
          } finally {
            // Released even when a key threw, so no later send-keys inherits them.
            for (const [key, code] of down.reverse()) {
              try {
                tip.keyup(new KeyboardEvent("", { key, code }));
              } catch (e) {
                console.warn("vimma control: releasing", key, e);
              }
            }
          }
        }
        resolve({ sent });
      } catch (e) {
        // Already answered when a dialog opened: the window may have closed meanwhile.
        if (dialog) console.warn("vimma control: send-keys after its dialog:", e);
        reject(e);
      } finally {
        win.removeEventListener("dialogopen", onDialog, true);
      }
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Commands

/**
 * `state.panes`: the window's pane tree with state's tab ids, or null with one pane (protocol
 * spec, "state"). The tree names tabs by panel; a leaf also gets its place in `tabs` (-1 when
 * its tab is not visible), so a scenario can match a layout without knowing the ids.
 * @param visible gBrowser.visibleTabs
 */
function paneState(win: BrowserWindow, visible: MozTabbrowserTab[]) {
  const panes = PaneViews.get(win)?.panes;
  if (!panes) return null;
  const { root, focus, zoomed } = treeState(win, visible, panes);
  // docs/specs/side-panel-unsplit.md decision 28: a split kept as a hidden view.
  return { focus, zoomed, hidden: panes.hidden === true, root };
}

/**
 * `state.splits`: every split of the window's workspace in number order, each with the shape of
 * `panes` and `number` and `shown` in place of `hidden` (docs/specs/multiple-splits.md, "Control
 * protocol"), as `{ splits }` to spread into the result; `{}` without a PaneView, so the key is
 * absent. Tab ids and places only: a private window's entry names no URL or title.
 * @param visible gBrowser.visibleTabs
 */
function splitsState(win: BrowserWindow, visible: MozTabbrowserTab[]) {
  const view = PaneViews.get(win);
  if (!view) return {};
  const { splits, shown } = view.splits;
  return {
    splits: splits.map((x) => {
      const { root, focus, zoomed } = treeState(win, visible, x);
      return { number: x.number, shown: x.number === shown, focus, zoomed, root };
    }),
  };
}

/** A pane of `state.panes`' tree: a tab (its id and visible index), or a split of panes. */
type PaneState =
  { tab: string | null; index: number } | { axis: Axis; ratios: number[]; children: PaneState[] };

/** One pane tree with state's tab ids (see paneState). */
function treeState(win: BrowserWindow, visible: MozTabbrowserTab[], panes: Panes) {
  // A split that is not shown names a lazy tab by its uuid (multiple-splits behaviour 10).
  const view = PaneViews.get(win);
  const tabOf = (panel: string | undefined) =>
    panel === undefined
      ? undefined
      : (win.gBrowser.tabs.find((t) => t.linkedPanel === panel) ?? view?.tabOf(panel));
  const idOf = (tab: MozTabbrowserTab | undefined) => (tab ? stateTabId(win, tab) : null);
  const node = (n: PaneNode): PaneState => {
    if (n.type === "leaf") {
      const tab = tabOf(n.tab);
      // indexOf(undefined) is -1, a tab that is not visible.
      return { tab: idOf(tab), index: tab ? visible.indexOf(tab) : -1 };
    }
    return { axis: n.axis, ratios: [...n.ratios], children: n.children.map(node) };
  };
  const focused = (n: PaneNode): Leaf | null | undefined =>
    n.type === "leaf" ? (n.pane === panes.focus ? n : null) : n.children.map(focused).find(Boolean);
  return {
    focus: idOf(tabOf(focused(panes.root)?.tab)),
    zoomed: panes.zoom !== null,
    root: node(panes.root),
  };
}

/**
 * `state.tabs[].id` and the panes' tab ids: the tab's browser id, which a lazy tab (restored on
 * demand, or unloaded) does not have yet (0, the same for all of them); such a tab gets its
 * workspace uuid instead, so that its panes and its row stay apart from every other lazy tab's,
 * until it loads (docs/specs/m0-control-protocol-and-vimma-ctl.md, "state"; issue #1332). Read
 * only: no uuid is handed out here.
 */
function stateTabId(win: BrowserWindow, tab: MozTabbrowserTab) {
  const id = tab.linkedBrowser.browserId;
  if (id) return String(id);
  const uuid = PaneViews.get(win)?.adoption?.idOf?.(tab) ?? "";
  // A uuid comes from a session value: one edited into digits could pass for another tab's id.
  return uuid && !/^\d+$/.test(uuid) ? uuid : String(id);
}

/**
 * `state.tabs[].loading`: the tab's page is loading or still to load. It names no page, so a
 * private window keeps it, where it is the only sign of a loaded page (#567). A new window is
 * listed before it starts to load its first page, which it does in delayed startup
 * (browser-init.js): until then its tabs are on their initial about:blank and not busy yet.
 */
function tabLoading(win: BrowserWindow, tab: MozTabbrowserTab) {
  if (tab.hasAttribute("busy")) return true;
  // A lazy (restored or unloaded) tab loads nothing, and reading its browser's webProgress
  // would insert the browser and start a content process: `state` stays read-only (S9).
  if (!tab.linkedPanel || tab.hasAttribute("pending")) return false;
  const browser = tab.linkedBrowser;
  // SessionStore takes `pending` away as it starts to restore a tab (one woken by selecting it,
  // or the selected tab of a restored window), and the tab turns busy only once its load has
  // started, if at all (browser_vimma_control_state_read.ts). Until its page commits, a
  // restoring browser sits on its initial document or about:blank (Tabbrowser.sys.mjs,
  // #uriForDuplicateCheck), and read as loaded there (#1863). After the commit the checks below
  // hold again, so a restore stopped then reads as stopped; one stopped before its page committed
  // (a download, a hand-off to another app) stays loading, as SessionStore still counts it
  // restoring.
  if (
    lazy.SessionStore.isTabRestoring(tab) &&
    (browser.currentURI?.spec === "about:blank" ||
      browser.browsingContext?.currentWindowGlobal?.isInitialDocument !== false)
  ) {
    return true;
  }
  if (browser.webProgress?.isLoadingDocument) return true;
  if (win.gBrowserInit?.delayedStartupFinished === true) return false;
  return browser.browsingContext?.currentWindowGlobal?.isInitialDocument ?? true;
}

/**
 * Each command's own return type is kept (`_commands` exposes them to the tests); `run` looks a
 * command up by name through the Record type.
 * The arguments are the request's, checked by the validator; each command narrows what it
 * reads again.
 */
type Commands = Record<string, (args: Record<string, unknown>) => object>;
const COMMANDS = {
  "send-keys"({ keys }) {
    if (typeof keys !== "string") throw new ControlError("invalid-args", "keys must be a string");
    // The validator has already parsed every chord; parse again for the values.
    const chords = keys.split(/\s+/).filter(Boolean).map(parseKey);
    return pressChords(topWindow(), chords);
  },

  state() {
    const win = topWindow();
    const host = VimmaHost.socketStatus(win);
    const { gBrowser } = win;
    const visible = gBrowser.visibleTabs;
    // docs/specs/private-workspace.md decision 8d: a private window's pages stay unnamed; the
    // ids and the pane structure are kept, so scripts can still drive it.
    const hidden = lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    // Named one by one: the validator lets unknown top-level fields through, so a field the host
    // added to screen() later would otherwise reach the socket unchecked (security.md S9).
    const { notice, prompt, chat, agent, downloads, grep, urlbar, pdf, setup, tutor } =
      VimmaHost.screen(win);
    return {
      mode: host.mode,
      pending: host.pending.length ? host.pending.join(" ") : null,
      workspace: host.workspace,
      ...(hidden ? { private: true } : {}),
      tabs: visible.map((tab, index) => ({
        id: stateTabId(win, tab),
        index,
        url: hidden ? null : tab.linkedBrowser.currentURI.spec,
        title: hidden ? null : tab.label,
        selected: tab.selected,
        pinned: tab.pinned,
        loading: tabLoading(win, tab),
        // Read from the tab's attributes as `loading` is, so a sleeping tab stays asleep; left
        // out for an awake tab (docs/specs/tab-sleep.md, behaviour 15). It names no page, so a
        // private window keeps it.
        ...(tabAsleep(tab) ? { asleep: true } : {}),
        // A tab in a temporary container (docs/specs/temporary-containers.md, decision 17): a
        // flag, left out for every other tab. The agent role never reaches `state`.
        ...(WorkspaceStore.isTemporaryContainer(tab.userContextId) ? { temporary: true } : {}),
      })),
      panes: paneState(win, visible),
      ...splitsState(win, visible),
      // The update check (docs/specs/m6a-updater.md, decision 41): the full role's only, as all
      // of `state`; the agent role never reaches `state` (security.md S12).
      update: controlUpdateState(VimmaUpdates.status(), VimmaUpdates.installType),
      // What is on screen for a moment (a notice, the agent chat window's list and question),
      // as flags and counts, so that a script waits for it rather than for a time (#981).
      notice,
      prompt,
      chat,
      agent,
      // Which `↓` segment the bar draws, as a word; a private window's downloads are part of
      // its browsing, withheld as its URLs and titles are (security.md S9).
      downloads: hidden ? null : downloads,
      // Whether live grep and the address bar's suggestions have drawn all they will for what
      // was typed; a private window's search and typing are its browsing too (security.md S9).
      grep: hidden ? null : grep,
      urlbar: hidden ? null : urlbar,
      // Whether the selected tab's PDF viewer has drawn the pages in view; a private window's
      // documents are its browsing too (security.md S9).
      pdf: hidden ? null : pdf,
      // The setup page's screen as drawn, a fixed word (#1298); null in a private window too.
      setup: hidden ? null : setup,
      // The tutorial's lessons done and steps ticked (docs/specs/tutor.md); null in a private
      // window, whose page reads and writes no progress.
      tutor: hidden ? null : tutor,
    };
  },

  open({ url, where = "tab" }) {
    if (typeof url !== "string") throw new ControlError("invalid-args", "url must be a string");
    let uri;
    try {
      uri = Services.io.newURI(url);
    } catch {
      throw new ControlError("invalid-args", "url is not a valid URL");
    }
    // The validator checked the text; check what the URL parser made of it too.
    if (!["http", "https", "file", "about"].includes(uri.scheme)) {
      throw new ControlError("invalid-args", "url scheme must be http, https, file or about");
    }
    const win = topWindow();
    // The system principal, as BrowserContentHandler uses for `vimma <url>`: the token holder
    // is the user, and javascript: and data: are refused above, so no script runs in a page's
    // context. Not through browserDOMWindow.openURI(OPEN_EXTERNAL) like the command line:
    // that turns an external about:blank into the new-tab page with the URL bar focused, and
    // lets the external-link prefs pick another window; `where` is explicit here.
    const { gBrowser } = win;
    const principal = Services.scriptSecurityManager.getSystemPrincipal();
    // Never in the agent workspace (docs/specs/vimma-mcp.md, decision 42): agents read its
    // pages, and the URL may carry a login. "current" on an agent tab becomes a new tab.
    const current =
      where === "current" && !WorkspaceStore.isAgentContainer(gBrowser.selectedTab.userContextId);
    const tab = current
      ? gBrowser.selectedTab
      : gBrowser.addTab(uri.spec, {
          triggeringPrincipal: principal,
          inBackground: false,
          userContextId: WorkspaceStore.nonAgentUserContextId(win) ?? undefined,
        });
    if (current) {
      tab.linkedBrowser.loadURI(uri, { triggeringPrincipal: principal });
    }
    return { tab: String(tab.linkedBrowser.browserId) };
  },

  // Omarchy's theme-set hook (spec m5-omarchy-theme). No args: the browser reads only the
  // theme directory its own prefs name, with the same validation as the poll.
  "reload-theme"() {
    return ThemeHost.reload();
  },
} satisfies Commands;

// ---------------------------------------------------------------------------------------------
// Connections

class Connection {
  declare server: Server;
  declare transport: nsISocketTransport;
  declare input: nsIAsyncInputStream;
  declare binary: nsIBinaryInputStream;
  declare output: nsIAsyncOutputStream;
  declare framer: LineFramer;
  declare authenticated: boolean;
  declare stage: "hello" | "auth";
  declare closed: boolean;
  declare heard: boolean;
  declare pendingOut: string;
  declare closeAfterWrite: boolean;
  declare stopping: boolean;
  declare draining: boolean;
  declare running: boolean;
  declare queue: Promise<void>;
  declare timer: ReturnType<typeof lazy.setTimeout> | null;
  declare decoder: TextDecoder;
  declare id: number;
  declare role: Role | null;
  declare protocol: number;
  declare agentState: AgentConn;
  declare inflight: number;
  /** The ids of this connection's agent requests in flight (agentRequest). */
  declare agentIds: Set<unknown>;
  declare cancelAsk: (() => void) | null;
  declare ticket: Ticket | null;
  declare reconnect: boolean;
  declare helloed: boolean;
  declare rids: Map<number, number>;

  constructor(server: Server, transport: nsISocketTransport) {
    this.server = server;
    this.transport = transport;
    this.input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
    this.binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    this.binary.setInputStream(this.input);
    this.output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
    /** Bytes in, lines out (core control.ts; fuzzed in its tests). */
    this.framer = new LineFramer();
    this.authenticated = false;
    /** Which handshake line comes next. */
    this.stage = "hello";
    this.closed = false;
    /** Some of its bytes have been read. */
    this.heard = false;
    /** Binary string waiting for the socket to accept it. */
    this.pendingOut = "";
    this.closeAfterWrite = false;
    /** The server is stopping: finish the command in flight, answer it, then close. */
    this.stopping = false;
    /** After an error that ends the connection: input is read and dropped until the close. */
    this.draining = false;
    this.running = false;
    /** Requests run in order: each waits for the one before. */
    this.queue = Promise.resolve();
    this.timer = null;
    this.decoder = new TextDecoder("utf-8", { fatal: true });
    /** Its key in AgentGate. */
    this.id = ++connectionIds;
    /** Fixed by the hello: protocol 1 is `full`. */
    this.role = null;
    this.protocol = CONTROL_PROTOCOL;
    /** An agent connection's labels, once its agent-hello is in. */
    this.agentState = {};
    /** Agent requests waiting for an answer or running: they do not wait for each other. */
    this.inflight = 0;
    this.agentIds = new Set();
    /** Withdraws a full-control question still waiting (decision 29 C). */
    this.cancelAsk = null;
    /** The ticket its hello named: it then acts as that ticket's conversation. */
    this.ticket = null;
    /** A ticket's connection after one before it: its agent-hello must carry their session. */
    this.reconnect = false;
    /** A ticket's connection has said its agent-hello. */
    this.helloed = false;
    /** A ticket's requests running: the client's id → the id it runs under. */
    this.rids = new Map();
  }

  /** The idle limit closes a connection, unless an agent request of it is waiting or running. */
  armIdle() {
    this.arm(Services.prefs.getIntPref(IDLE_TIMEOUT_PREF, IDLE_TIMEOUT_MS), () => {
      if (this.inflight > 0) this.armIdle();
      else this.close();
    });
  }

  start() {
    this.arm(Services.prefs.getIntPref(HELLO_TIMEOUT_PREF, HELLO_TIMEOUT_MS), () =>
      this.fail(null, "bad-request", "no hello within the deadline"),
    );
    this.waitForInput();
  }

  arm(ms: number, onTimeout: () => void) {
    if (this.timer !== null) lazy.clearTimeout(this.timer);
    this.timer = lazy.setTimeout(() => {
      this.timer = null;
      if (!this.closed) onTimeout();
    }, ms);
  }

  waitForInput() {
    if (!this.closed) this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  /** nsIInputStreamCallback */
  onInputStreamReady() {
    if (this.closed) return;
    let bytes;
    try {
      // available() is 0 both at EOF and before the transport is attached; a read tells them
      // apart: 0 bytes is EOF, "would block" means wait.
      const size = Math.min(Math.max(this.input.available(), 1), MAX_LINE_LENGTH + 2);
      const buffer = new ArrayBuffer(size);
      bytes = new Uint8Array(buffer, 0, this.binary.readArrayBuffer(size, buffer));
    } catch (e) {
      if (resultOf(e) === Cr.NS_BASE_STREAM_WOULD_BLOCK) this.waitForInput();
      else this.close(); // the peer closed or reset
      return;
    }
    if (bytes.length === 0) {
      this.close();
      return;
    }
    this.heard = true;
    if (!this.draining) this.receive(bytes);
    this.waitForInput();
  }

  /**
   * It has sent something, read or still in its socket: the server takes new connections before
   * it reads the ones it has, so a client's hello can wait there behind newer connections.
   */
  spoke() {
    if (this.heard) return true;
    try {
      return this.input.available() > 0;
    } catch {
      return false; // closed or reset: nothing to keep
    }
  }

  receive(bytes: Uint8Array) {
    for (const line of this.framer.push(bytes)) {
      // A line that ended the connection drops the rest.
      if (this.closed || this.draining) return;
      this.onLine(line);
    }
    if (this.framer.overflow && !this.closed && !this.draining) {
      this.fail(null, "bad-request", `line longer than ${MAX_LINE_LENGTH} bytes`);
    }
  }

  /** @param bytes one line without its newline, at most MAX_LINE_LENGTH bytes */
  onLine(bytes: Uint8Array) {
    let message: unknown;
    try {
      message = JSON.parse(this.decoder.decode(bytes));
    } catch {
      message = undefined;
    }
    if (this.stopping) return;
    if (!this.authenticated) {
      // In order, like requests: the challenge's HMAC is computed asynchronously.
      this.queue = this.queue.then(() => this.handshake(message));
      return;
    }
    this.armIdle();
    // An agent's requests wait for the user, each on its own (vimma-mcp decision 17): they
    // run side by side and are answered by id. A full connection's run in order.
    if (this.role === "agent") this.request(message);
    else this.queue = this.queue.then(() => this.request(message));
  }

  /**
   * hello {nonce} → challenge {proof} → auth {token} → welcome (spec
   * m0-control-protocol-and-vimma-ctl). The server proves it knows the token before the client
   * sends it, so a squatter on a stale port never sees it. One deadline (`start`) covers the
   * whole handshake; anything out of order ends the connection.
   */
  async handshake(m: unknown) {
    if (this.closed || this.draining) return;
    if (this.stage === "hello") {
      if (!isObject(m) || m.type !== "hello") {
        this.fail(null, "bad-request", "the first line must be a hello");
        return;
      }
      if (Number.isInteger(m.protocol) && !PROTOCOLS.includes(m.protocol as number)) {
        this.fail(
          null,
          "unsupported-protocol",
          `this server speaks protocols ${PROTOCOLS.join(" and ")}`,
        );
        return;
      }
      const v = validateMessage(m, { kind: "hello" });
      if (!v.valid) {
        this.fail(null, "bad-request", v.errors.join("; "));
        return;
      }
      // An agent CLI's ticket, named by its id: served whatever the switches say, since only
      // Vimma handed it out, for one run (builtin-agent-cli C3). The validator allowed it with
      // protocol 2 and the agent role only.
      if (typeof m.ticket === "string") {
        const ticket = tickets.get(m.ticket);
        if (!ticket) {
          this.fail(null, "unauthorized", "no such ticket: the task it was made for has ended");
          return;
        }
        this.ticket = ticket;
        this.role = "agent";
        this.protocol = 2;
        this.stage = "auth";
        // S4 with the ticket as the key: the client sends the ticket only after this proof.
        const proof = await hmacHex(ticket.ticket, CHALLENGE_CONTEXT + m.nonce);
        this.write({ type: "challenge", protocol: this.protocol, proof });
        return;
      }
      // Protocol 1 is the full role (vimma-mcp decision 2).
      const role = (m.protocol === 1 ? "full" : m.role) as Role;
      if (!this.server.roles.includes(role)) {
        this.fail(null, "role-off", ROLE_OFF[role]);
        return;
      }
      this.role = role;
      this.protocol = m.protocol as number;
      this.stage = "auth";
      // Domain-separated, so this answer to an unauthenticated nonce is good for nothing else.
      const proof = await hmacHex(this.server.token, CHALLENGE_CONTEXT + m.nonce);
      this.write({ type: "challenge", protocol: this.protocol, proof });
      return;
    }
    if (!isObject(m) || m.type !== "auth") {
      this.fail(null, "bad-request", "expected auth after the challenge");
      return;
    }
    if (this.ticket) {
      this.ticketAuth(m);
      return;
    }
    // Constant time in where the tokens differ; a malformed token simply does not match.
    if (typeof m.token !== "string" || !tokensEqual(m.token, this.server.token)) {
      this.fail(null, "unauthorized", "bad token");
      return;
    }
    const v = validateMessage(m, { kind: "auth" });
    if (!v.valid) {
      this.fail(null, "bad-request", v.errors.join("; "));
      return;
    }
    const { server: srv } = this;
    // The role's switch may have gone off during the handshake.
    if (!srv.roles.includes(this.role as Role)) {
      this.fail(null, "role-off", ROLE_OFF[this.role as Role]);
      return;
    }
    srv.waiting.delete(this);
    if (srv.connections.size >= MAX_CONNECTIONS) {
      srv.refuse(this, "busy", `${srv.connections.size} connections open`);
      return;
    }
    // A ticket's connection is not counted: one per running CLI task, so MCP agents cannot
    // take the place a task Vimma started needs.
    const agents = [...srv.connections].filter((c) => c.role === "agent" && !c.ticket).length;
    if (this.role === "agent" && agents >= MAX_AGENT_CONNECTIONS) {
      srv.refuse(this, "busy", `${agents} agent connections open`);
      return;
    }
    srv.connections.add(this);
    // While an agent may be running, a new full connection asks first (vimma-mcp decision 29 C):
    // an agent with a shell can read the token. The question waits as long as the agent role's do.
    if (this.role === "full" && fullAsks()) {
      if (this.timer !== null) lazy.clearTimeout(this.timer);
      this.timer = null;
      // The code the client printed, shown in the question (security.md S13).
      const code = typeof m.code === "string" ? m.code : null;
      const outcome = await AgentGate.askFull(code, (cancel) => (this.cancelAsk = cancel));
      this.cancelAsk = null;
      if (this.closed) return;
      if (!outcome.allow) {
        const message =
          outcome.reason === "timeout"
            ? "no answer in Vimma in time: full control refused"
            : outcome.reason === "busy"
              ? "another full-control question is waiting in Vimma"
              : "the user refused full control in Vimma";
        this.fail(null, "denied", message, outcome.reason);
        return;
      }
      // The switches may have changed while the user was asked.
      if (!srv.roles.includes("full")) {
        this.fail(null, "role-off", ROLE_OFF.full);
        return;
      }
    }
    this.authenticated = true;
    this.armIdle();
    this.write({
      type: "welcome",
      protocol: this.protocol,
      app: "Vimma",
      version: lazy.AppConstants.MOZ_APP_VERSION_DISPLAY,
      ...(this.protocol >= 2 ? { role: this.role } : {}),
    });
  }

  /**
   * The auth of a ticket's connection: the ticket itself, once. A second connection while one
   * lives, or after one that kept no session id, is refused with a notice; a later one is let
   * in to prove with its agent-hello that it is the same `vimma-ctl mcp` reconnecting.
   */
  ticketAuth(m: Record<string, unknown>) {
    const ticket = this.ticket as Ticket;
    if (typeof m.ticket !== "string" || !tokensEqual(m.ticket, ticket.ticket)) {
      this.fail(null, "unauthorized", "bad ticket");
      return;
    }
    const v = validateMessage(m, { kind: "auth" });
    if (!v.valid) {
      this.fail(null, "bad-request", v.errors.join("; "));
      return;
    }
    // Revoked during the handshake: the task ended.
    if (tickets.get(ticket.id) !== ticket) {
      this.fail(null, "unauthorized", "no such ticket: the task it was made for has ended");
      return;
    }
    if ((ticket.live && !ticket.live.closed) || (ticket.used && ticket.session === null)) {
      this.refuseTicket(null);
      return;
    }
    const { server: srv } = this;
    srv.waiting.delete(this);
    if (srv.connections.size >= MAX_CONNECTIONS) {
      srv.refuse(this, "busy", `${srv.connections.size} connections open`);
      return;
    }
    this.reconnect = ticket.used;
    ticket.used = true;
    ticket.live = this;
    srv.connections.add(this);
    this.authenticated = true;
    this.armIdle();
    this.write({
      type: "welcome",
      protocol: this.protocol,
      app: "Vimma",
      version: lazy.AppConstants.MOZ_APP_VERSION_DISPLAY,
      role: "agent",
    });
  }

  /**
   * Another program has the ticket (any process of the user can read the CLI's environment):
   * refused, and the user told, never with the ticket's value.
   */
  refuseTicket(id: unknown) {
    const { label } = this.ticket as Ticket;
    AgentGate.notify(`a second program used ${label}'s ticket and was refused`);
    this.fail(id, "unauthorized", "this ticket is already in use");
  }

  /**
   * A command of a ticket's connection, run as its conversation (builtin-agent-cli C1): on the
   * conversation's connection and state, so its tabs, grant, rates and budget are the
   * conversation's. Its agent-hello labels nothing: the conversation keeps its own label.
   */
  async ticketCommand(command: string, args: Record<string, unknown>, id: number) {
    const ticket = this.ticket as Ticket;
    if (command === "agent-hello") {
      if (this.helloed) throw new AgentError("bad-request", "agent-hello was already sent");
      this.helloed = true;
      ticket.session ??= typeof args.session === "string" ? args.session : null;
      const agent = WorkspaceStore.agent;
      return { workspace: agent?.name ?? WorkspaceStore.agentName ?? "agent", exists: !!agent };
    }
    if (!this.helloed) {
      throw new AgentError("bad-request", "agent-hello must be the connection's first command");
    }
    if (command === "agent-cancel") {
      // The validator took an integer id.
      const rid = typeof args.id === "number" ? this.rids.get(args.id) : undefined;
      const cancel = rid === undefined ? undefined : ticket.state.cancels?.get(rid);
      if (!cancel) {
        // A request between questions (a step whose read would ask next) asks no more.
        if (rid !== undefined) (ticket.state.withdrawn ??= new Set()).add(rid);
        return { cancelled: false };
      }
      ticket.state.cancels?.delete(rid as number);
      cancel();
      return { cancelled: true };
    }
    // One request per id at a time: a second would take the first's entry, leaving its
    // question beyond agent-cancel and the withdrawal when the connection drops.
    if (this.rids.has(id)) throw new AgentError("bad-request", `request id ${id} is in flight`);
    // The run's step budget is counted here, by what reaches the gate, so a CLI cannot
    // under-report it (builtin-agent-cli C10). `agent-ping` never reaches the gate: it is
    // vimma-ctl's keep-alive, sent every 30 s while a checkpoint waits, which may be hours
    // (agent-chat-v2 V3).
    const over = command === "agent-ping" ? null : (ticket.onCommand?.(command) ?? null);
    if (over) throw new AgentError("failed", over);
    const rid = --ticketRids;
    this.rids.set(id, rid);
    const counted = command !== "agent-ping";
    if (counted) ticket.inFlight++;
    try {
      const result = await runAgentCommand(ticket.conn, ticket.state, command, args, rid);
      // After revokeTicket nothing of the run is kept: a result that lands late is not.
      if (tickets.get(ticket.id) === ticket) ticket.onResult?.(command, args, result);
      return result;
    } finally {
      this.rids.delete(id);
      ticket.state.withdrawn?.delete(rid);
      if (counted) {
        ticket.inFlight--;
        try {
          ticket.onCommandEnd?.();
        } catch (e) {
          console.error("vimma control: a ticket's command end", e);
        }
      }
    }
  }

  async request(m: unknown) {
    if (this.closed) return;
    if (!isObject(m)) {
      this.respond(null, { error: { code: "bad-request", message: "not a JSON object" } });
      return;
    }
    const id = Number.isInteger(m.id) && (m.id as number) >= 1 ? m.id : null;
    const extra = Object.keys(m).filter((k) => !["type", "id", "command", "args"].includes(k));
    if (m.type !== "request" || id === null || extra.length || !isObject(m.args)) {
      const v = validateMessage(m, { kind: "request" });
      this.respond(id, { error: { code: "bad-request", message: v.errors.join("; ") } });
      return;
    }
    const command = m.command as string;
    // Only the commands of the connection's role exist for it (security.md S7, S12): an agent
    // connection never reaches send-keys, state or open, and a full one no agent command.
    const agent = this.role === "agent";
    // `agent-save` is Vimma's own agent's, run in this process (docs/specs/agent-export.md
    // decisions 13 and 20): no socket connection has it, an agent CLI's ticket included, and it
    // is refused before validation, so a client learns no more than of an unknown command.
    if (agent !== AGENT_COMMANDS.includes(command) || command === "agent-save") {
      this.respond(id, {
        error: {
          code: "unknown-command",
          message:
            typeof command === "string" ? `unknown command ${command}` : "command must be a string",
        },
      });
      return;
    }
    if (agent) {
      await this.agentRequest(id, m);
      return;
    }
    if (RESERVED_COMMANDS.includes(command)) {
      this.respond(id, { error: { code: "not-implemented", message: `${command} is reserved` } });
      return;
    }
    if (!CONTROL_COMMANDS.includes(command)) {
      this.respond(id, {
        error: {
          code: "unknown-command",
          // Not String(command): a parsed object can carry a toString that is not a function.
          message:
            typeof command === "string" ? `unknown command ${command}` : "command must be a string",
        },
      });
      return;
    }
    const v = validateMessage(m, { kind: "request" });
    if (!v.valid) {
      this.respond(id, { error: { code: "invalid-args", message: v.errors.join("; ") } });
      return;
    }
    this.running = true;
    try {
      const result = await (COMMANDS as Commands)[command]?.(m.args);
      this.respond(id, { result });
    } catch (e) {
      if (e instanceof ControlError) {
        this.respond(id, { error: { code: e.code, message: e.message } });
      } else {
        console.error("vimma control:", command, e);
        this.respond(id, { error: { code: "internal", message: String(e) } });
      }
    } finally {
      this.running = false;
    }
    // `send-keys ctrl+q` quits the app while it runs: still answer it before closing.
    if (this.stopping) this.stop();
  }

  /**
   * An agent command: validated, then run; it may wait for the user (AgentGate) while the
   * connection's other requests go on.
   */
  async agentRequest(id: unknown, m: Record<string, unknown>) {
    const v = validateMessage(m, { kind: "request" });
    if (!v.valid) {
      this.respond(id, { error: { code: "invalid-args", message: v.errors.join("; ") } });
      return;
    }
    const command = m.command as string;
    // An object: the validator refuses a request whose args are not.
    const args = isObject(m.args) ? m.args : {};
    // A ticket's later connection must be the same vimma-ctl process: its session id says so.
    if (this.ticket && this.reconnect && !this.helloed) {
      const session = typeof args.session === "string" ? args.session : "";
      if (command !== "agent-hello" || !tokensEqual(session, this.ticket.session ?? "")) {
        this.refuseTicket(id);
        return;
      }
    }
    // A withdrawal never waits and must reach a connection whose requests all wait.
    const counted = command !== "agent-cancel";
    if (counted && this.inflight >= MAX_AGENT_INFLIGHT) {
      const message = `${this.inflight} requests of this agent are already waiting or running`;
      this.respond(id, { error: { code: "denied", message, reason: "busy" } });
      return;
    }
    // One request per id at a time, as for a ticket (ticketCommand): a second would share the
    // first's withdrawal and its agent tab mark, whose end would end the other's
    // (docs/specs/agent-browser-parity.md behaviour 13).
    if (counted && this.agentIds.has(id)) {
      this.respond(id, {
        error: { code: "bad-request", message: `request id ${String(id)} is in flight` },
      });
      return;
    }
    if (counted) {
      this.inflight++;
      this.agentIds.add(id);
    }
    try {
      const rid = id as number;
      const result = this.ticket
        ? await this.ticketCommand(command, args, rid)
        : await runAgentCommand(this.id, this.agentState, command, args, rid);
      this.respond(id, { result });
    } catch (e) {
      if (e instanceof AgentStepAnswer) {
        this.respond(id, { result: e.result });
      } else if (e instanceof AgentError) {
        const error = {
          code: e.code,
          message: e.message,
          ...(e.reason ? { reason: e.reason } : {}),
          ...(e.retryAfter ? { retryAfter: e.retryAfter } : {}),
        };
        this.respond(id, { error });
      } else {
        console.error("vimma control (agent):", command, e);
        this.respond(id, { error: { code: "internal", message: "internal error" } });
      }
    } finally {
      if (counted) {
        this.inflight--;
        this.agentIds.delete(id);
      }
    }
  }

  /** Close now, or after answering the command in flight. */
  stop() {
    this.stopping = true;
    if (this.running) return;
    this.closeAfterWrite = true;
    this.flush();
  }

  respond(id: unknown, body: { result?: object; error?: ProtocolError }) {
    this.write({ type: "response", id, ok: !body.error, ...body });
  }

  /**
   * Answer with an error (`id`), then close: once the client has closed its end, or after
   * DRAIN_MS. Whatever the client still sends meanwhile is read and dropped. Closing at once
   * loses the answer now and then: with unread input the kernel resets the connection (RST),
   * and a client may see the close before it has read the line.
   * @param reason  a denial's (`denied` needs one)
   */
  fail(id: unknown, code: string, message: string, reason?: string) {
    this.respond(id, { error: { code, message, ...(reason ? { reason } : {}) } });
    this.draining = true;
    this.arm(DRAIN_MS, () => this.stop());
    this.waitForInput();
  }

  /** @param message  one protocol line */
  write(message: { type: string } & Record<string, unknown>) {
    if (this.closed || this.closeAfterWrite) return;
    const bytes = new TextEncoder().encode(JSON.stringify(message) + "\n");
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    this.pendingOut += s;
    if (this.pendingOut.length > MAX_PENDING_OUT) {
      this.close(); // the client stopped reading
      return;
    }
    this.flush();
  }

  flush() {
    while (!this.closed && this.pendingOut.length) {
      let n;
      try {
        n = this.output.write(this.pendingOut, this.pendingOut.length);
      } catch (e) {
        if (resultOf(e) === Cr.NS_BASE_STREAM_WOULD_BLOCK) {
          this.output.asyncWait(
            { onOutputStreamReady: () => this.flush() },
            0,
            0,
            Services.tm.mainThread,
          );
          return;
        }
        this.close();
        return;
      }
      this.pendingOut = this.pendingOut.slice(n);
    }
    if (this.closeAfterWrite) this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancelAsk?.();
    this.cancelAsk = null;
    // A ticket's connection is not its conversation: the questions it waits on go, and the
    // conversation, its grant and its tabs stay, so the same vimma-ctl can reconnect.
    if (this.ticket) {
      for (const rid of this.rids.values()) this.ticket.state.cancels?.get(rid)?.();
      this.rids.clear();
      if (this.ticket.live === this) this.ticket.live = null;
    } else if (this.role === "agent") {
      // Its waiting questions go, and its grants end (vimma-mcp decision 22).
      AgentGate.disconnect(this.id);
      forgetAgentConnection(this.id);
    }
    if (this.timer !== null) lazy.clearTimeout(this.timer);
    this.timer = null;
    this.input.close();
    this.output.close();
    this.transport.close(Cr.NS_OK);
    this.server.connections.delete(this);
    this.server.waiting.delete(this);
    this.server.closing.delete(this);
  }
}

// ---------------------------------------------------------------------------------------------
// Server

class Server {
  declare token: string;
  declare roles: Role[];
  declare fullAsks: boolean | null;
  declare connections: Set<Connection>;
  declare waiting: Set<Connection>;
  declare closing: Set<Connection>;
  declare socket: nsIServerSocket;
  declare port: number;

  constructor(token: string, roles: Role[]) {
    this.token = token;
    /** The roles served now; a hello for any other is told `role-off`. */
    this.roles = roles;
    /**
     * Whether the discovery file says a new full connection asks (`fullAsks`); null while it
     * is being written.
     */
    this.fullAsks = false;
    /** Authenticated. */
    this.connections = new Set();
    /** Waiting for a hello, oldest first. */
    this.waiting = new Set();
    /** Refused (busy) connections waiting to close. */
    this.closing = new Set();
    // Loopback only: Init(…, true, …) binds 127.0.0.1 (PR_IpAddrLoopback, AF_INET;
    // netwerk/base/nsServerSocket.cpp InitSpecialConnection). Port -1: the OS picks one.
    this.socket = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
    this.socket.init(-1, true, BACKLOG);
    this.socket.asyncListen(this);
    this.port = this.socket.port;
  }

  /** nsIServerSocketListener */
  onSocketAccepted(_socket: unknown, transport: nsISocketTransport) {
    const connection = new Connection(this, transport);
    if (this.waiting.size >= MAX_WAITING) {
      // Evict the oldest waiting connection that has not spoken (else the oldest), answering
      // busy so its client can retry; it lingers in `closing` (not counted) until its client
      // closes or DRAIN_MS pass.
      const waiting = [...this.waiting];
      const evicted = waiting.find((c) => !c.spoke()) ?? (waiting[0] as Connection);
      this.waiting.delete(evicted);
      this.refuse(evicted, "busy", `evicted: ${MAX_WAITING} newer connections are waiting`);
    }
    this.waiting.add(connection);
    connection.start();
  }

  /**
   * Answer `code` and close. Up to MAX_CLOSING refused connections linger to let their client
   * read the answer (see Connection.fail); beyond that a flood gets the answer written and an
   * immediate close, so refused connections cannot pile up either.
   */
  refuse(connection: Connection, code: string, message: string) {
    if (this.closing.size >= MAX_CLOSING) {
      connection.respond(null, { error: { code, message } });
      connection.closeAfterWrite = true;
      connection.flush();
      return;
    }
    this.closing.add(connection);
    connection.fail(null, code, message);
  }

  /**
   * A switch flipped while running: serve `roles` from now on, and close every connection of a
   * role that went off (`:mcp off` ends the agents' connections, and with them their grants).
   */
  setRoles(roles: Role[]) {
    this.roles = roles;
    // A ticket's connection does not depend on a switch: it ends with its ticket.
    for (const c of [...this.connections, ...this.waiting]) {
      if (c.role && !c.ticket && !roles.includes(c.role)) c.stop();
    }
  }

  onStopListening() {}

  stop() {
    this.socket.close();
    for (const c of [...this.connections, ...this.waiting, ...this.closing]) c.stop();
  }
}

let server: Server | null = null;
let initialised = false;
/** quit-application-granted and the shutdown blocker are registered once per process. */
let hooksAdded = false;
/** The pref observer is registered (init) and not yet removed (shutdown). */
let watching = false;
/** After shutdown nothing starts again (until _restartForTests). */
let quitting = false;
/** Resolves once the first browser window has finished its delayed startup, or at shutdown. */
let windowReady = Promise.resolve();
let releaseWindowWait: (() => void) | null = null;
/** start/stop run one after another, so quick pref flips settle in order. */
let chain = Promise.resolve();
/**
 * Resolves once init has run, or at shutdown. The after-startup step sets the server up
 * (docs/specs/startup-lazy-modules.md, decision 6), and the built-in agent can ask for a ticket
 * before it: the ticket's server waits for the set-up, so that it never starts before the first
 * window is ready or ahead of the removal of a stale discovery file.
 */
let setUp: Promise<void>;
let releaseSetUp: () => void;
function awaitSetUp() {
  setUp = new Promise((resolve) => {
    releaseSetUp = resolve;
  });
}
awaitSetUp();

const discoveryPath = () => PathUtils.join(PathUtils.profileDir, DISCOVERY_FILE);

/**
 * Remove whatever a previous run left at the discovery path, so no client ever dials a port
 * from a dead run (another local user could have bound it; security.md S6). A symlink is
 * removed, not followed. A real directory is left alone and reported: false means "do not
 * write the file" (a rename would move it into the directory).
 */
function removeDiscoveryFile() {
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(discoveryPath());
  // isSymlink() throws for a path that does not exist at all (not even a dangling link).
  let link;
  try {
    link = file.isSymlink();
  } catch (e) {
    if (resultOf(e) === Cr.NS_ERROR_FILE_NOT_FOUND) return true;
    throw e;
  }
  if (link) {
    file.remove(false);
    return true;
  }
  if (file.isDirectory()) {
    console.error(`vimma control: ${file.path} is a directory; not starting the control socket`);
    return false;
  }
  file.remove(false);
  return true;
}

/**
 * The discovery file's contents for `s`: protocol 2 lists the roles (vimma-mcp decision 2), and
 * Vimma's version lets `vimma-ctl mcp` say it is older before it connects (spec ship-vimma-ctl,
 * behaviour 5). A build whose display version is not X.Y.Z leaves it out.
 */
function discoveryOf(s: Server) {
  const version = lazy.AppConstants.MOZ_APP_VERSION_DISPLAY;
  return {
    protocol: LATEST_PROTOCOL,
    port: s.port,
    token: s.token,
    pid: Services.appinfo.processID,
    roles: s.roles,
    ...(isCtlVersion(version) ? { version } : {}),
    // So vimma-ctl sends its code and waits for the answer (decision 29).
    ...(fullAsks() ? { fullAsks: true } : {}),
  };
}

/**
 * Start the server, or bring a running one up to date: it serves the switches' roles, and runs
 * with none while a ticket is live. The discovery file exists only while a role is served: a
 * ticket's CLI gets the port from Vimma, and no other process needs to find a listener that
 * takes nothing but tickets.
 */
async function startServer() {
  await windowReady;
  // Before init (the after-startup step) nothing listens: a ticket revoked meanwhile must not
  // start the switches' server ahead of the expiry check and the stale file's removal (S16).
  if (!initialised) return;
  const roles = enabledRoles();
  if (quitting || (!roles.length && !tickets.size)) return;
  if (server) {
    // Running: only the roles, or whether a full connection asks, changed. The file says so;
    // the token and port stay.
    if (server.roles.join() === roles.join() && server.fullAsks === fullAsks()) return;
    server.setRoles(roles);
    // Recorded only once the file says it, so a failed write is tried again on the next start.
    const asks = fullAsks();
    server.fullAsks = null;
    if (roles.length) await writeDiscovery(discoveryOf(server));
    else removeDiscoveryFile();
    server.fullAsks = asks;
    return;
  }
  // A directory where the file goes keeps the switches' roles off (S6); tickets need no file.
  if (!removeDiscoveryFile() && roles.length) return;
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const s = new Server(hex(bytes), roles);
  s.fullAsks = fullAsks();
  if (roles.length) {
    try {
      await writeDiscovery(discoveryOf(s));
    } catch (e) {
      s.stop();
      throw e;
    }
  }
  server = s;
}

/** The server runs while a switch is on or a ticket is live. */
const wanted = () => enabledRoles().length > 0 || tickets.size > 0;

/**
 * The ticket ends: its connection, and any still in its handshake, close at once, and the
 * listener stops if nothing else needs it.
 */
function revoke(ticket: Ticket) {
  tickets.delete(ticket.id);
  for (const c of server ? [...server.connections, ...server.waiting] : []) {
    if (c.ticket === ticket) c.close();
  }
  ticket.live?.close();
  // The last ticket gone: the listener stops, or the file stops saying a full connection asks.
  if (!tickets.size) enqueue(() => (wanted() ? startServer() : stopServer()));
}

/**
 * Atomically, and 0600 from the first byte: create the temporary file with mode 0600, write
 * into it (an "overwrite" write keeps the file's mode), then rename it over the real name.
 * IOUtils.writeJSON's tmpPath would create the temporary file 0644 first.
 */
async function writeDiscovery(discovery: ReturnType<typeof discoveryOf>) {
  const tmp = await IOUtils.createUniqueFile(PathUtils.profileDir, `${DISCOVERY_FILE}.tmp`, 0o600);
  try {
    await IOUtils.writeUTF8(tmp, JSON.stringify(discovery) + "\n");
    await IOUtils.move(tmp, discoveryPath());
  } catch (e) {
    await IOUtils.remove(tmp, { ignoreAbsent: true });
    throw e;
  }
}

/** The file goes first, then the socket: no moment where the file names a free port. */
async function stopServer() {
  removeDiscoveryFile();
  if (!server) return;
  const s = server;
  server = null;
  s.stop();
}

function enqueue(step: () => Promise<void> | void) {
  chain = chain.then(step).catch((e) => console.error("vimma control:", e));
  return chain;
}

function apply() {
  // `:mcp off` (or [mcp] enabled = false): the log of agent calls goes too (mcp-drive D14), and
  // so do the grants, a dropped link's included (mcp-session-grants S5).
  if (McpHost.state.enabled) AgentGate.on();
  else AgentGate.off();
  return enqueue(() => (wanted() ? startServer() : stopServer()));
}

export const VimmaControl = {
  /**
   * Called by every browser window. The first call removes a discovery file left by an earlier
   * run (whatever the pref says) and starts watching the pref, but the server starts only once
   * that window has finished its delayed startup: a client that sees the discovery file must
   * find a window to send keys to and report on (the e2e harness saw "no browser window").
   */
  init(win: BrowserWindow | { gBrowserInit?: { delayedStartupFinished?: boolean } }) {
    if (initialised) return;
    // `:control on <minutes>` that ended while Vimma was closed turns full control off before
    // the switches are read (docs/specs/startup-lazy-modules.md, decision 6.5). If that cannot be
    // checked, this throws and nothing starts: the caller logs it.
    ControlHost.init();
    initialised = true;
    const w = win;
    if (!w.gBrowserInit?.delayedStartupFinished) {
      windowReady = new Promise((resolve) => {
        const observer = (subject: unknown) => {
          if (subject !== win) return;
          release();
        };
        const release = () => {
          Services.obs.removeObserver(observer, "browser-delayed-startup-finished");
          releaseWindowWait = null;
          resolve(undefined);
        };
        releaseWindowWait = release;
        Services.obs.addObserver(observer, "browser-delayed-startup-finished");
      });
    }
    // A server a ticket started already removed what was there before it wrote its own file.
    enqueue(() => {
      if (!server) removeDiscoveryFile();
    });
    Services.prefs.addObserver(ENABLED_PREF, apply);
    Services.prefs.addObserver(MCP_ENABLED_PREF, apply);
    Services.obs.addObserver(apply, MCP_CHANGED_TOPIC);
    watching = true;
    if (!hooksAdded) {
      hooksAdded = true;
      Services.obs.addObserver(() => this.shutdown(), "quit-application-granted");
      // In case quit-application-granted was skipped (e.g. a forced quit): the file must go.
      lazy.AsyncShutdown.profileBeforeChange.addBlocker(
        "VimmaControl: remove the discovery file",
        () => this.shutdown(),
      );
    }
    apply();
    releaseSetUp();
  },

  /**
   * Stop the server and remove the discovery file. Never waits for a window: if the first one
   * closed before its delayed startup, a pending start is released and does nothing.
   */
  shutdown() {
    quitting = true;
    releaseWindowWait?.();
    releaseSetUp();
    if (watching) {
      Services.prefs.removeObserver(ENABLED_PREF, apply);
      Services.prefs.removeObserver(MCP_ENABLED_PREF, apply);
      Services.obs.removeObserver(apply, MCP_CHANGED_TOPIC);
      watching = false;
    }
    return enqueue(stopServer);
  },

  /**
   * A one-time ticket for an agent CLI's run (docs/specs/builtin-agent-cli.md C3): 256 random
   * bits bound to the conversation's gate connection, good for one connection (and its
   * reconnects by session id) until `revokeTicket`. Starts the listener if it is off. The
   * ticket goes only into the run's 0600 MCP configuration, for the CLI's `vimma-ctl mcp`
   * (security.md M53, M56): never a pref, a profile file, a log or a notice.
   * @param binding  the conversation's connection and state, the CLI's name for a notice, the
   *   run's budget, told of each command before it reaches the gate, and what is told of each
   *   result
   */
  async issueTicket({
    conn,
    state,
    label,
    onCommand,
    onCommandEnd,
    onResult,
  }: {
    conn: string;
    state: AgentConn;
    label: string;
    onCommand?: (command: string) => string | null;
    onCommandEnd?: () => void;
    onResult?: (command: string, args: Record<string, unknown>, result: unknown) => void;
  }): Promise<{ ticket: string; port: number }> {
    if (quitting) throw new Error("Vimma is shutting down");
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const ticket = hex(bytes);
    const id = await hmacHex(ticket, TICKET_CONTEXT);
    const t: Ticket = {
      ticket,
      id,
      conn,
      state,
      label,
      live: null,
      used: false,
      session: null,
      onCommand: onCommand ?? null,
      onCommandEnd: onCommandEnd ?? null,
      inFlight: 0,
      onResult: onResult ?? null,
    };
    tickets.set(id, t);
    await setUp;
    await enqueue(startServer);
    if (!server || tickets.get(id) !== t) {
      tickets.delete(id);
      throw new Error("the control socket could not start for the agent CLI");
    }
    return { ticket, port: server.port };
  },

  /**
   * The commands of `conn`'s tickets running now, pings aside (agent-chat-v2 V3).
   */
  ticketInFlight(conn: string) {
    let n = 0;
    for (const t of tickets.values()) if (t.conn === conn) n += t.inFlight;
    return n;
  },

  /** The run ended: its ticket and its connection go at once. */
  revokeTicket(ticket: string) {
    for (const t of tickets.values()) if (t.ticket === ticket) revoke(t);
  },

  /** Every ticket of a conversation's connection goes (a stop, a delete). */
  revokeTickets(conn: string) {
    for (const t of [...tickets.values()]) if (t.conn === conn) revoke(t);
  },

  /** Resolves once pending starts and stops are done (tests). */
  settled() {
    return chain;
  },

  /**
   * Test-only: shut down, run `before` (e.g. leave a stale file), then start over as at app
   * startup with `win` as the first window.
   */
  async _restartForTests(
    win: BrowserWindow | { gBrowserInit?: { delayedStartupFinished?: boolean } },
    before?: () => Promise<unknown> | unknown,
  ) {
    await this.shutdown();
    await before?.();
    initialised = false;
    quitting = false;
    awaitSetUp();
    this.init(win);
    if (win.gBrowserInit?.delayedStartupFinished) await chain;
  },

  /** Test-only: the tickets issued and not yet revoked. */
  get _tickets() {
    return tickets.size;
  },

  /** Test-only: shut down and start over as before the after-startup step has set it up. */
  async _resetForTests() {
    // Read as restart.mts reads it: this module has no Cu global of its own.
    if ((globalThis as { Cu?: { isInAutomation?: unknown } }).Cu?.isInAutomation !== true) {
      throw new Error("tests only");
    }
    await this.shutdown();
    initialised = false;
    quitting = false;
    awaitSetUp();
  },

  /** Test-only: the commands, to check their own argument checks. */
  _commands: COMMANDS,

  /** The listening port, or null while stopped. */
  get port() {
    return server?.port ?? null;
  },

  /** Authenticated connections (tests). */
  get connections() {
    return server?.connections.size ?? 0;
  },

  /** Refused connections lingering for their answer (tests). */
  get closing() {
    return server?.closing.size ?? 0;
  },

  /** Connections waiting for a hello (tests). */
  get waiting() {
    return server?.waiting.size ?? 0;
  },
};
