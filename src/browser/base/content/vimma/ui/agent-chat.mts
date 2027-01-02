/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's chat window (docs/specs/builtin-agent.md B1, B9, B16, B19, Behaviour
// 6-7, 10-17, 27-28): a box in the side panel's slot, about 420 px wide, styled by
// side-panel.css. Top to bottom: the header (where data goes, where the agent works), the
// transcript (core agent-chat.ts, from the loop's and the gate's events), the prompt slot (an
// AgentPrompt that only host/agent-ui.mts fills, with a question of the gate) and the input.
// Every value is set as text (security.md C1): no Markdown, HTML, image or link the model wrote
// becomes anything but characters; agent-chat-view.mts builds and draws the box from this
// window's state, through its one text-only `el`, agent-chat-key.mts holds the API key entry and
// its masked field (M46), and agent-chat-models.mts the model setup (the models view, a pick,
// setup's providers and agent CLIs). Keys reach it from VimmaHost's capture listener while focus
// is inside it; they are fixed, as a picker's are, because the window's key in the keymap comes
// in its own pull request (B13). The host that builds it hands it the agent's services (the
// conversations, the agent CLIs, the API keys, config.toml's refusal, setup's write to it and
// the [agent] providers): ui/ sits below agent/, config/ and host/, and reaches none of them
// (ADR-026).

import { chatKey, needsKey, noModelNotice, noticeTarget, sendNotice } from "../core/agent-chat.mjs";
import { NO_TAB } from "../core/agent-chat-tabs.mjs";
import { listRow } from "../core/agent-list.mjs";
import { restoredTabsQuestion } from "../core/agent-owners.mjs";
import { chordFromEvent, formatKey } from "../core/keys.mjs";
import { AgentPrompt } from "./agent-prompt.mjs";
import { historyKey, linkHintsKey, navAction, resetNav } from "./agent-chat-nav.mjs";
import { giveFocusBack, rememberFocus } from "./side-panel.mjs";
import {
  CHAT_SLOT_ID,
  build as buildView,
  refused,
  render as renderView,
} from "./agent-chat-view.mjs";
import { askKey, cancelKey, clearKey, deleteKey, storeKey } from "./agent-chat-key.mjs";
import {
  addProvider,
  askCliModel,
  askOtherModel,
  defaultProvider,
  findClis,
  loadModels,
  pick,
  remember,
  usePicked,
  useProvider,
} from "./agent-chat-models.mjs";
import type { AgentConfig, AgentProviderConfig, ConfigError } from "../core/config.mjs";
import type { BudgetStatus, Entry, Transcript } from "../core/agent-chat.mjs";
import type { HistoryState } from "../core/agent-chat-nav.mjs";
import type { LocalServer, ModelState, Placement } from "../core/agent-setup.mjs";
import type { Opener } from "./side-panel.mjs";

export { CHAT_ID, CHAT_INPUT_ID, CHAT_LOG_ID, CHAT_SLOT_ID } from "./agent-chat-view.mjs";

const lazy = {} as Lazy<"PrivateBrowsingUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/** Where a message that was not sent is when its conversation was deleted meanwhile. */
const DROPPED = "its conversation was deleted, and the message with it";

/** The chords that move a list's selection, as in every picker (issue #1847, #1990). */
const LIST_MOVES = new Map([
  ["ctrl+j", "down"],
  ["ctrl+n", "down"],
  ["ctrl+k", "up"],
  ["ctrl+p", "up"],
]);

/** What the window reads of a conversation (agent/AgentChat.sys.mts's view of one). */
export type ChatConversation = {
  id: number;
  /** its gate connection, whose questions the slot shows */
  conn: string;
  title: string;
  provider: AgentProviderConfig;
  /** what its agent CLI reported */
  cli: { model: string; tools: string[] | null } | null;
  running: boolean;
  granted: boolean;
  asking: boolean;
  /** a question of its connection waits in the gate */
  waiting: boolean;
  budget: BudgetStatus | null;
  /** its last use, ms since the epoch */
  used: number;
};

/** The built-in agent's conversations, as far as the window drives them (AgentChat). */
export type ChatConversations = {
  /** the stored conversations were read */
  restored: boolean;
  /** the model picked this session */
  chosen: AgentProviderConfig | null;
  /** no task was sent yet in this profile: the empty transcript shows starter tasks */
  firstUse: boolean;
  restore: () => Promise<void>;
  list: () => ChatConversation[];
  get: (id: number) => ChatConversation;
  create: (o: { provider: AgentProviderConfig }) => ChatConversation;
  addListener: (listener: () => void) => void;
  removeListener: (listener: () => void) => void;
  send: (
    id: number,
    text: string,
    o: { ask: boolean },
  ) => Promise<
    { started: true } | { steered: true } | { held: true } | { refused: string; pick?: true }
  >;
  stop: (id: number) => void;
  /** why not, or null */
  clear: (id: number) => string | null;
  /** `E`, or with `entry` `e` (agent-export behaviour 1): the notice */
  exportFile: (id: number, o?: { entry?: number }) => Promise<{ text: string; error?: true }>;
  /** the text of its last task, for `r` */
  lastTask: (id: number) => string | null;
  delete: (id: number) => Promise<void>;
  forgetAll: () => Promise<void>;
  transcript: (id: number) => Readonly<Transcript>;
  /** why not */
  setProvider: (id: number, provider: AgentProviderConfig) => string | null;
  choose: (provider: AgentProviderConfig | null) => void;
  /** Behaviour 5's notice comes before a send */
  needsNotice: (id: number) => boolean;
  /** the notice was answered y */
  confirm: (id: number, target: string) => void;
  /** restored tabs to offer back (agent-chat-v2 Behaviour 20) */
  tabsToOffer: (id: number) => number;
  /** that offer's answer */
  takeTabs: (id: number, yes: boolean) => void;
  /** the local model servers, only while the picker is open */
  probe: (o: { extra?: { server: string; endpoint: string }[] }) => Promise<LocalServer[]>;
  modelStates: (providers: AgentProviderConfig[]) => Promise<Map<string, ModelState>>;
  prepareLocal: (endpoint: string, model: string) => Promise<{ model: string }>;
  placeLocal: (endpoint: string, model: string) => Promise<Placement | null>;
};

/** The agent CLIs, as far as setup and the picker offer them (agent/AgentCli.sys.mts). */
export type ChatClis = {
  /** `vimma.agent.cli.enabled` */
  enabled: boolean;
  /** a search of PATH, only while setup asks */
  find: () => Promise<
    { cli: string; path: string; label: string; shim: string | null; problem: string | null }[]
  >;
  /** why setup lists none */
  noneFound: () => string;
  /** the path setup picked, kept as a pref */
  use: (cli: string, path: string) => void;
};

/**
 * The provider API keys, as far as the window asks for and shows them (agent/AgentKeys.sys.mts):
 * a stored key's last four characters, a typed key stored, a key deleted. Never the key itself
 * (docs/security/12-agents-mcp-built-in-agent.md M46).
 */
export type ChatKeys = {
  hint: (provider: string, endpoint: string) => Promise<string | null>;
  set: (provider: string, key: string, endpoint: string) => Promise<void>;
  /** whether there was a key */
  delete: (provider: string) => Promise<boolean>;
};

/**
 * What the window uses of higher folders, handed over by the host that builds it, which reads
 * each one when the window calls (host/agent-chat-ops.mts's CHAT_SERVICES).
 */
export type AgentChatServices = {
  chat: ChatConversations;
  cli: ChatClis;
  keys: ChatKeys;
  /**
   * the errors that kept config.toml from applying, and the file they are about (Behaviour 6)
   */
  configRefused: () => { errors: readonly ConfigError[]; file: string };
  /** setup's write of a provider to config.toml (B12) */
  addAgentProvider: (
    provider: AgentProviderConfig,
    opts: { makeDefault: boolean },
  ) => Promise<{ name: string } | { error: string }>;
  /** `[agent]` in force, null before the read */
  agentConfig: () => AgentConfig | null;
};

export type AgentChatHost = {
  /**
   * a y/N on the prompt line; `no`: any other answer, or the question closed unanswered;
   * `settleMs`: keys sooner are ignored
   */
  ask: (
    question: string,
    yes: () => void,
    no?: () => void,
    options?: { settleMs?: number },
  ) => void;
  /** a notice */
  say: (text: string, error?: boolean) => void;
  /** `P`, `:agent give`: the selected tab to conversation id */
  give: (id: number) => void;
  /** `gt`, `:agent tab`: to the tab conversation id used last */
  tab: (id: number) => void;
  /** `:agent release`: the selected tab back from conversation id */
  release: (id: number) => void;
  /** to the clipboard */
  copy: (text: string) => void;
  /**
   * `gx`, after the user's y: an http or https address as conversation id's tab in the agent
   * workspace (agent-chat-v2 V19)
   */
  openLink: (id: number, href: string) => void;
  /**
   * `gx` on a section of a source line (docs/specs/agent-help.md behaviour 24): the bundled guide
   * page at that section, in the workspace the window was opened from, never the agent one
   */
  openGuide: (url: string) => void;
  /** focus came into the window: its slot's question arms again */
  rearm: () => void;
  /**
   * a line of text on the prompt line (a hosted provider's endpoint and model, an agent CLI's
   * model)
   */
  prompt: (o: {
    label: string;
    value?: string;
    placeholder?: string;
    submit: (text: string) => void;
  }) => void;
  /**
   * the window opened, closed or switched conversation: the question may move between the line
   * and the slot, and the status bar redraws
   */
  changed: () => void;
};

/**
 * A row of the models or conversations list. `unavailable`: why it cannot be picked;
 * `otherModel`: the agent CLI provider whose model the row asks for by name.
 */
export type Row = {
  label: string;
  detail: string;
  provider?: AgentProviderConfig;
  add?: "anthropic" | "openai" | "cli";
  cliPick?: { cli: string; path: string };
  local?: { endpoint: string; model: string; server: string };
  id?: number;
  unavailable?: string;
  current?: boolean;
  otherModel?: AgentProviderConfig;
};

/** Keys this soon after the offer of restored tabs shows do not answer it (Behaviour 20). */
export const OFFER_SETTLE_MS = 1000;

export class AgentChatWindow {
  #conversation: number | null = null;
  declare win: BrowserWindow;
  declare host: AgentChatHost;
  declare services: AgentChatServices;
  declare box: HTMLElement | null;
  /** the header's two lines */
  declare head: HTMLElement[];
  declare log: HTMLElement | null;
  declare slotBox: HTMLElement | null;
  declare input: HTMLTextAreaElement | null;
  declare hint: HTMLElement | null;
  /** The question slot: shown and answered by host/agent-ui.mts only (B19). */
  declare slot: AgentPrompt;
  declare view: "chat" | "models" | "list" | "key";
  /** the masked key field (Behaviour 3) */
  declare keyInput: HTMLInputElement | null;
  declare keyLabel: HTMLElement | null;
  /** the provider whose key the field asks for */
  declare keyFor: AgentProviderConfig | null;
  /** A key is being stored. */
  declare storing: boolean;
  /**
   * The `listed` count of a send waiting for its provider's key hint, else -1: a second Enter in
   * the same view finds its message still in the input, and is not sent again (issue #1010).
   */
  declare sendingAt: number;
  /**
   * the input of each conversation not shown: the text belongs to the conversation it was typed
   * in, so that none of it is sent to another's provider (security.md M45, issue #1010)
   */
  declare drafts: Map<number, string>;
  /** the models or conversations listed */
  declare rows: Row[];
  /**
   * Which list the window shows, counted up each time it shows another: the model picker and
   * setup's agent CLI list are both the `models` view, and a probe, a search or a key hint
   * that answers late is drawn only into the list that asked for it (issue #1001).
   */
  declare listed: number;
  /** The `listed` count of the model list last shown: a late key deletion reloads only it. */
  declare modelsAt: number;
  /** Counted up by each pick: of picks that wait, only the latest is used (issue #1005). */
  declare picks: number;
  /**
   * Counted up by each prompt line a picker row opens: it takes focus, so no pick still
   * waiting is used under it, nor moves focus to the key field (issue #1005).
   */
  declare prompted: number;
  /** The `listed` count of a model list a key's deletion reloaded: its picks say why. */
  declare reloadedAt: number;
  /** The conversation list's filter by title (Behaviour 19), lower case. */
  declare filter: string;
  declare row: number;
  /** The entry selected in normal mode, for `y`; -1: none yet (the last). */
  declare entry: number;
  /** The reader is at the transcript's end, so a redraw keeps it there (#1885). */
  declare follow: boolean;
  /**
   * the entries whose detail Enter shows (#1696); a conversation's entries are its own objects,
   * so no other's opens
   */
  declare shown: WeakSet<Entry>;
  /** `g` waiting for a second `g`. */
  declare pending: string;
  /** The active find's text (agent-chat-v2 Behaviour 30); "": none. */
  declare find: string;
  /** ctrl+p's place */
  declare history: HistoryState | null;
  /**
   * the labels `gx` shows over an entry's links (Behaviour 33), with the entry and its text when
   * they were made
   */
  declare linkHints: {
    entry: number;
    ref: Entry;
    text: string;
    labels: string[];
    urls: string[];
    /** Whether each link is Vimma's own (a source line's section), not the reply's. */
    own: boolean[];
    typed: string;
  } | null;
  /** The transcript version last drawn, and whose. */
  declare drawn: number;
  declare drawnId: number | null;
  declare opened: boolean;
  declare opener: Opener | null;
  declare onChange: () => void;

  /** The conversation shown, or null. */
  get conversation() {
    return this.#conversation;
  }

  /**
   * Another conversation drops the selected entry: an index into one transcript selects an
   * unrelated entry of another, which `y`, `Y` and `e` would then act on (agent-export
   * behaviour 1).
   */
  set conversation(id: number | null) {
    if (id !== this.#conversation) this.entry = -1;
    this.#conversation = id;
  }

  /**
   * @param services  the agent's, from the host
   */
  constructor(win: BrowserWindow, host: AgentChatHost, services: AgentChatServices) {
    this.win = win;
    this.host = host;
    this.services = services;
    this.box = null;
    this.head = [];
    this.log = null;
    this.slotBox = null;
    this.input = null;
    this.hint = null;
    this.slot = new AgentPrompt(win, {
      id: CHAT_SLOT_ID,
      color: "var(--vimma-text-cyan)",
      parent: () => this.slotBox,
    });
    this.view = "chat";
    this.keyInput = null;
    this.keyLabel = null;
    this.keyFor = null;
    this.storing = false;
    this.sendingAt = -1;
    this.drafts = new Map();
    this.rows = [];
    this.listed = 0;
    this.modelsAt = -1;
    this.picks = 0;
    this.prompted = 0;
    this.reloadedAt = -1;
    this.filter = "";
    this.row = 0;
    this.entry = -1;
    this.follow = true;
    this.shown = new WeakSet();
    this.pending = "";
    this.find = "";
    this.history = null;
    this.linkHints = null;
    this.drawn = -1;
    this.drawnId = null;
    this.opened = false;
    this.opener = null;
    // The conversation list follows the tasks while it shows (agent-chat-v2 Behaviour 34).
    this.onChange = () => (this.view === "list" ? this.loadList({ keep: true }) : this.render());
  }

  get isOpen() {
    return this.opened;
  }

  /** Whether focus is in the window: its keys are its own then. */
  get focused() {
    const active = this.win.document.activeElement;
    return this.opened && !!this.box && !!active && this.box.contains(active);
  }

  /** The transcript has focus: the window's normal mode, for the status bar. */
  get inNormal() {
    return this.opened && !!this.log && this.win.document.activeElement === this.log;
  }

  /** The open conversation's gate connection, whose questions the slot shows (Behaviour 27). */
  get conn() {
    if (!this.opened || this.conversation === null) return null;
    try {
      return this.services.chat.get(this.conversation).conn;
    } catch {
      return null;
    }
  }

  /**
   * Opens the window on the last conversation shown, else a new one with the default provider.
   * @param opts  `then`: run once it is open, which waits for the stored conversations the
   *   first time; `ifMoved`: run instead of `then` when focus moved elsewhere during that wait,
   *   since the window then opens without taking focus; `focus`: false opens it so (that wait's
   *   own use)
   * @returns whether it opened
   */
  open({
    conversation,
    view = "chat",
    then,
    ifMoved,
    focus = true,
  }: {
    conversation?: number;
    view?: "chat" | "models" | "list";
    then?: () => void;
    ifMoved?: () => void;
    focus?: boolean;
  } = {}): boolean {
    if (lazy.PrivateBrowsingUtils.isWindowPrivate(this.win)) {
      this.host.say("the built-in agent works in a normal window");
      return false;
    }
    if (!this.services.chat.restored) {
      // The stored conversations are read (and decrypted) only when the window first opens,
      // so a user who never opens it is never asked for the keyring (B15). The read can wait on
      // the keyring: a user who clicked into a page or a field meanwhile keeps their focus
      // (security.md M46), and what was to follow, which would take it, is not done. A keyring
      // prompt taking OS focus leaves activeElement as it was, so it counts as staying.
      const from = this.win.document.activeElement;
      this.services.chat.restore().then(() => {
        const stayed = this.win.document.activeElement === from || this.focused;
        this.open({ conversation, view, then, ifMoved, focus: stayed });
      });
      return true;
    }
    const known = new Set(this.services.chat.list().map((c) => c.id));
    if (conversation !== undefined) this.show(conversation);
    if (this.conversation === null || !known.has(this.conversation)) {
      const last = this.services.chat.list().at(-1);
      this.show(last ? last.id : this.create());
    }
    const box = this.box ?? buildView(this);
    if (!this.opened) {
      this.opener = rememberFocus(this.win);
      this.opened = true;
      this.services.chat.addListener(this.onChange);
    }
    box.hidden = false;
    this.clearKey();
    this.view = view;
    this.drawn = -1;
    this.render();
    if (view === "chat") this.toTranscript({ focus });
    else if (focus) (this.log as HTMLElement).focus();
    if (view === "models") this.loadModels();
    if (view === "list") {
      this.filter = "";
      this.loadList();
    }
    this.host.changed();
    if (focus) then?.();
    else ifMoved?.();
    // What `then` does may ask on the prompt line itself; the offer waits for a plain open.
    if (focus && !then && view === "chat") this.offerTabs();
    return true;
  }

  /**
   * The first time a conversation read back after a restart is opened, the prompt line offers
   * the tabs it owned (docs/specs/agent-chat-v2.md Behaviour 20, V12): owned by none until `y`.
   */
  offerTabs() {
    const id = this.conversation;
    if (id === null) return;
    const n = this.services.chat.tabsToOffer(id);
    if (!n) return;
    const chat = this.services.chat;
    // It shows as the window opens, maybe late after a keyring wait, while the user may be
    // typing a task: the first letter of "yes, carry on" must not answer it.
    this.host.ask(
      restoredTabsQuestion(n),
      () => chat.takeTabs(id, true),
      () => chat.takeTabs(id, false),
      { settleMs: OFFER_SETTLE_MS },
    );
  }

  /**
   * Shows conversation `id`: the input keeps the text typed for the conversation it shows, and
   * the one left keeps its own, so a message typed for one provider is never sent to another's
   * (security.md M45). From no conversation (no model yet), what was typed stays.
   */
  show(id: number | null) {
    if (id === this.conversation) return;
    resetNav(this);
    const input = this.input;
    if (input && this.conversation !== null) {
      if (input.value) this.drafts.set(this.conversation, input.value);
      else this.drafts.delete(this.conversation);
      input.value = "";
    }
    this.conversation = id;
    if (input && id !== null && this.drafts.has(id)) {
      this.putBack(input, this.drafts.get(id) as string);
      this.drafts.delete(id);
    }
  }

  /**
   * Text that was not sent goes back in the input, before anything typed there since.
   * @returns whether the input was empty
   */
  putBack(input: HTMLTextAreaElement, text: string): boolean {
    if (!input.value) {
      input.value = text;
      return true;
    }
    // "preserve" keeps the caret and selection where the user had them.
    input.setRangeText(`${text}\n`, 0, 0, "preserve");
    return false;
  }

  /**
   * A message of conversation `id` that was not sent: back in its input, the shown one or the
   * one kept for its conversation, never over what the user typed since (issue #1010).
   * @returns the notice's words for where it is; `plain`: in the input shown, which was empty
   */
  keepUnsent(id: number, text: string): { where: string; plain: boolean } {
    const input = this.input as HTMLTextAreaElement;
    if (id === this.conversation) {
      if (input.value === text) return { where: "the message is still in the input", plain: true };
      return this.putBack(input, text)
        ? { where: "the message is still in the input", plain: true }
        : { where: "the message is back in the input, before what was typed since", plain: false };
    }
    const kept = this.keptIn(id);
    if (!kept) return { where: DROPPED, plain: false };
    const draft = this.drafts.get(id);
    this.drafts.set(id, draft ? `${text}\n${draft}` : text);
    return { where: kept, plain: false };
  }

  /**
   * The notice's words for where a message of conversation `id`, not the one shown, is kept.
   * @returns null once that conversation was deleted
   */
  keptIn(id: number): string | null {
    const c = this.services.chat.list().find((x) => x.id === id);
    return c ? `the message is kept in the input of "${c.title || "New conversation"}"` : null;
  }

  /** A new conversation with the default provider, or null when none is set up. */
  create() {
    const provider = defaultProvider(this.services);
    if (!provider) return null;
    return this.services.chat.create({ provider }).id;
  }

  close() {
    this.clearKey();
    this.listed++;
    if (!this.opened) return;
    resetNav(this);
    this.opened = false;
    this.services.chat.removeListener(this.onChange);
    const box = this.box as HTMLElement;
    giveFocusBack(this.win, box, this.opener);
    this.opener = null;
    box.hidden = true;
    this.host.changed();
  }

  destroy() {
    this.close();
    this.slot.destroy();
    this.box?.remove();
    this.box = null;
  }

  /** The input, in insert mode. */
  insert() {
    this.toTranscript({ focus: true });
  }

  /**
   * The transcript and its input, with focus in the input only if `focus`.
   */
  toTranscript({ focus }: { focus: boolean }) {
    // Every way out of the key field empties it (security.md M46), a late pick's included.
    this.clearKey();
    this.view = "chat";
    this.listed++;
    // Drawn first: the input is hidden in the other views, and a hidden field takes no focus.
    this.render();
    if (focus) this.input?.focus();
  }

  /** Normal mode: the transcript has focus. */
  normal() {
    this.log?.focus();
    this.render();
  }

  /** No model to act with: the setup hint, or the error that kept config.toml from applying. */
  sayNoModel() {
    const why = refused(this.services);
    this.host.say(noModelNotice(why), why !== null);
  }

  /** `n`, `:agent new`: a new conversation, with the default provider and no grant (B5). */
  newConversation() {
    const id = this.create();
    if (id === null) {
      this.sayNoModel();
      return;
    }
    this.open({ conversation: id });
  }

  /** `s`, `:agent stop` (Behaviour 16). */
  stop() {
    if (this.conversation === null) return;
    this.services.chat.stop(this.conversation);
  }

  /**
   * `r` (agent-chat-v2 Behaviour 14, V6): the last task's text in the input, focused and not
   * sent, so that a task still starts from Enter, its grant. It replaces nothing typed.
   */
  recall() {
    const id = this.conversation;
    const input = this.input;
    if (id === null || !input) return;
    if (this.services.chat.get(id).running) {
      this.host.say("agent: a task is running; s stops it");
      return;
    }
    if (input.value) {
      this.host.say("agent: the input is not empty");
      return;
    }
    const text = this.services.chat.lastTask(id);
    if (!text) {
      this.host.say("agent: no task to bring back");
      return;
    }
    input.value = text;
    this.insert();
  }

  /** `C`, `:agent clear` (Behaviour 22). */
  clear() {
    if (this.conversation === null) return;
    const refused = this.services.chat.clear(this.conversation);
    if (refused) this.host.say(`agent: ${refused}`);
  }

  /**
   * `:agent forget all` (Behaviour 23): after a y, running tasks stop and every conversation
   * goes, with every file of the store.
   */
  async forgetAll() {
    // The first read can wait on the keyring: a user who moved meanwhile is not handed a y/N
    // that takes their focus, where a typed y would delete everything (security.md M46).
    const from = this.win.document.activeElement;
    await this.services.chat.restore();
    if (this.win.document.activeElement !== from && !this.focused) {
      this.host.say("agent: not deleted: focus moved while the conversations were read");
      return;
    }
    const n = this.services.chat.list().length;
    if (!n) {
      this.host.say("agent: there are no conversations");
      return;
    }
    this.host.ask(`Delete all ${n} agent conversation${n === 1 ? "" : "s"}? y/N`, () => {
      this.conversation = null;
      this.drafts.clear();
      if (this.input) this.input.value = "";
      if (this.opened) this.close();
      this.services.chat.forgetAll().then(
        () => this.host.say(`agent: deleted ${n} conversation${n === 1 ? "" : "s"}`),
        (e: Thrown) => {
          console.error("vimma agent: forget all failed", e?.name);
          this.host.say("agent: some conversation files could not be deleted", true);
        },
      );
    });
  }

  /** `P`, `:agent give` (Behaviour 17). */
  give() {
    if (this.conversation === null) {
      this.sayNoModel();
      return;
    }
    this.host.give(this.conversation);
  }

  /** `gt`, `:agent tab` (agent-chat-v2 Behaviour 17); the window stays open. */
  tab() {
    if (this.conversation === null) this.host.say(`agent: ${NO_TAB}`);
    else this.host.tab(this.conversation);
  }

  /** `:agent release` (agent-chat-v2 Behaviour 18). */
  release() {
    if (this.conversation === null) this.host.say(`agent: ${NO_TAB}`);
    else this.host.release(this.conversation);
  }

  /**
   * A keydown while focus is in the window and no key sequence is under way. Plain keys and
   * the window's own chords are its; other chords (ctrl+b) go on to the keymap.
   * @returns whether the key was the window's
   */
  onKey(e: KeyboardEvent): boolean {
    if (!this.focused) return false;
    const chord = chordFromEvent(e);
    if (!chord) return false;
    const key = formatKey(chord);
    const consume = () => {
      e.preventDefault();
      e.stopPropagation();
      return true;
    };
    if (this.view === "key") {
      // Typing goes to the masked field; only Enter and Esc are the window's.
      if (key === "enter") {
        consume();
        this.storeKey();
        return true;
      }
      if (key === "esc") {
        consume();
        this.cancelKey();
        return true;
      }
      return false;
    }
    if (this.view !== "chat") {
      const move = LIST_MOVES.get(key);
      if (!move && (chord.ctrl || chord.alt || chord.meta)) return false;
      consume();
      this.listKey(move ?? key);
      return true;
    }
    if (this.win.document.activeElement === this.input) {
      // The input is read-only while a question waits in the slot (Behaviour 27): nothing
      // typed for the model is sent then, and the question takes its own keys first.
      if (key === "enter" || key === "ctrl+enter") {
        consume();
        if (!this.slot.isOpen) this.submit({ ask: key === "ctrl+enter" });
        return true;
      }
      if (key === "esc") {
        consume();
        this.normal();
        return true;
      }
      if ((key === "ctrl+p" || key === "ctrl+n") && !this.slot.isOpen) {
        consume();
        historyKey(this, key === "ctrl+p" ? "previous" : "next");
        return true;
      }
      return false;
    }
    if (chord.alt || chord.meta) return false;
    if (chord.ctrl && key !== "ctrl+d" && key !== "ctrl+u") return false;
    consume();
    if (this.linkHints) {
      linkHintsKey(this, key);
      return true;
    }
    const r = chatKey(this.pending, key, { finding: !!this.find });
    this.pending = r.kind === "pending" ? r.pending : "";
    if (r.kind === "do") this.normalAction(r.what);
    return true;
  }

  normalAction(what: string) {
    const log = this.log as HTMLElement;
    const entries = log.querySelectorAll(".vimma-agent-chat-entry");
    const last = entries.length - 1;
    // A redraw makes the entries anew, so the one to scroll to is looked up after it.
    const reveal = (i: number) =>
      log.querySelectorAll(".vimma-agent-chat-entry")[i]?.scrollIntoView({ block: "nearest" });
    const select = (i: number) => {
      this.entry = Math.max(0, Math.min(last, i));
      this.render();
      reveal(this.entry);
    };
    const at = this.entry < 0 ? last : this.entry;
    switch (what) {
      case "down":
        return select(at + 1);
      case "up":
        return select(at - 1);
      case "half-down":
        log.scrollBy(0, log.clientHeight / 2);
        return undefined;
      case "half-up":
        log.scrollBy(0, -log.clientHeight / 2);
        return undefined;
      case "top":
        return select(0);
      case "bottom":
        return select(last);
      case "insert":
        return this.insert();
      case "stop":
        return this.stop();
      case "model":
        return this.open({ view: "models" });
      case "new":
        return this.newConversation();
      case "list":
        return this.open({ view: "list" });
      case "clear":
        return this.clear();
      case "give":
        return this.give();
      case "recall":
        return this.recall();
      case "tab":
        return this.tab();
      case "detail": {
        const c = this.conversation;
        const entry = c === null ? undefined : this.services.chat.transcript(c).entries[at];
        if (!entry?.detail) return undefined;
        if (this.shown.has(entry)) this.shown.delete(entry);
        else this.shown.add(entry);
        this.drawn = -1;
        this.render();
        reveal(at);
        return undefined;
      }
      case "export":
        return this.exportFile();
      case "export-reply":
        return this.exportFile({ reply: true });
      case "yank": {
        const text = entries[at]?.getAttribute("data-text") ?? "";
        if (text) {
          this.host.copy(text);
          this.host.say("agent: copied the entry");
        }
        return undefined;
      }
      case "close":
        return this.close();
      default:
        navAction(this, what, at);
        return undefined;
    }
  }

  /**
   * `E`, `e`, `:agent export [reply]` (agent-export behaviours 1 to 5): the open conversation,
   * or with `reply` the final reply of the selected entry's task (the last entry's when none is
   * selected), to a file; the notice says where.
   */
  async exportFile({ reply = false }: { reply?: boolean } = {}) {
    const id = this.conversation;
    if (id === null || !this.services.chat.list().some((c) => c.id === id)) {
      this.host.say("nothing to export");
      return;
    }
    const last = this.services.chat.transcript(id).entries.length - 1;
    const entry = this.entry < 0 ? last : Math.min(this.entry, last);
    try {
      const r = await this.services.chat.exportFile(id, reply ? { entry } : {});
      this.host.say(r.text, r.error);
    } catch (e) {
      console.error("vimma agent: the export failed", e);
      this.host.say("the export failed", true);
    }
  }

  /**
   * Enter or ctrl+Enter in the input (Behaviour 14-15, 24-25): the text goes to the open
   * conversation, after Behaviour 5's notice for a provider off this machine.
   */
  submit({ ask }: { ask: boolean }) {
    const input = this.input as HTMLTextAreaElement;
    const text = input.value;
    if (!text.trim()) return;
    const id = this.conversation;
    if (id === null) {
      this.sayNoModel();
      return;
    }
    if (this.sendingAt === this.listed) {
      // Its message is still in the input, waiting for the key hint: sent once, not twice.
      this.host.say("agent: the message is already being sent; its key is still being read");
      return;
    }
    const go = () => {
      // Emptied at once, so a second Enter while the send settles sends nothing twice.
      input.value = "";
      this.history = null;
      // A refusal can come a second later (a local server is asked first): a user who left the
      // transcript meanwhile (a list, the key field) is not pulled into the picker (#1005).
      const sentAt = this.listed;
      this.services.chat.send(id, text, { ask }).then(
        (r) => {
          if ("refused" in r) {
            const { where, plain } = this.keepUnsent(id, text);
            // The model is not there: another is picked, and the message waits for it.
            const stayed = this.focused && this.conversation === id && this.listed === sentAt;
            if (r.pick && stayed) this.open({ view: "models" });
            const kept = (r.pick && !stayed) || !plain ? `; ${where}` : "";
            this.host.say(`agent: ${r.refused}${kept}`, true);
          }
        },
        (e: Thrown) => {
          console.error("vimma agent: send failed", e);
          const { where, plain } = this.keepUnsent(id, text);
          this.host.say(`agent: ${e?.message ?? e}${plain ? "" : `; ${where}`}`, true);
        },
      );
    };
    const chosen = this.services.chat.get(id).provider;
    if (needsKey(chosen)) {
      // A hosted provider without a key for its endpoint: the key first, and the task stays in
      // the input to be sent once it is stored (Behaviour 3).
      const shownAt = this.listed;
      this.sendingAt = shownAt;
      // The hint can wait on the keyring. A user who left the transcript meanwhile (another
      // list, the key field, another conversation, the window closed) gets neither the key
      // field nor Behaviour 5's notice over what they went to, and nothing is sent: the
      // message stays in its conversation's input, to be sent with Enter again (issue #1005).
      const left = () => {
        if (this.sendingAt === shownAt) this.sendingAt = -1;
        if (this.listed === shownAt && this.focused) return false;
        const where =
          this.conversation === id
            ? "the message is still in the input"
            : (this.keptIn(id) ?? DROPPED);
        this.host.say(`agent: not sent: the chat was left before its key was read; ${where}`);
        return true;
      };
      this.services.keys.hint(chosen.name, chosen.endpoint).then(
        (hint: string | null) => {
          if (left()) return;
          if (hint === null) this.askKey(chosen);
          else if (input.value !== text) {
            // The input stays editable while the hint waits: what is sent is what the user has
            // now, never the text of the first Enter over an edit (a password taken out).
            this.host.say(
              "agent: not sent: the message was changed while its key was read; it is still in the input",
            );
          } else this.afterKey(id, go);
        },
        (e: Thrown) => {
          console.error("vimma agent: the key could not be read", e?.name);
          if (!left()) this.askKey(chosen);
        },
      );
      return;
    }
    this.afterKey(id, go);
  }

  /**
   * The rest of a send once its provider has the key it needs: Behaviour 5's notice, then go.
   */
  afterKey(id: number, go: () => void) {
    if (this.services.chat.needsNotice(id)) {
      const provider = this.services.chat.get(id).provider;
      this.host.ask(sendNotice(provider), () => {
        this.services.chat.confirm(id, noticeTarget(provider));
        go();
      });
      return;
    }
    go();
  }

  listKey(key: string) {
    if (key === "j" || key === "down") this.row = Math.min(this.rows.length - 1, this.row + 1);
    else if (key === "k" || key === "up") this.row = Math.max(0, this.row - 1);
    else if (key === "esc" || key === "q") {
      this.insert();
      return;
    } else if (key === "enter") {
      this.pick();
      return;
    } else if (this.view === "list" && key === "n") {
      this.newConversation();
      return;
    } else if (this.view === "list" && key === "d") {
      this.deleteRow();
      return;
    } else if (this.view === "list" && key === "/") {
      this.host.prompt({
        label: "filter: ",
        value: this.filter,
        submit: (text) => {
          this.filter = text.trim().toLowerCase();
          this.loadList();
          this.log?.focus();
        },
      });
      return;
    } else if (this.view === "models" && key === "x") {
      this.deleteKey();
      return;
    } else if (this.view === "models" && (key === "D" || key === "shift+d")) {
      this.pick({ makeDefault: true });
      return;
    }
    this.render();
  }

  /** See agent-chat-models.mts. */
  loadModels() {
    loadModels(this);
  }

  /**
   * The conversations view (Behaviour 19): the stored ones and those of this session, newest
   * first, by title, provider, model and last use, filtered by title after `/`; a running one
   * by its progress (agent-chat-v2 Behaviour 34). `keep`: the same list drawn again as its
   * conversations change, with the selected row kept.
   */
  loadList({ keep = false }: { keep?: boolean } = {}) {
    const selected = keep ? this.rows[this.row]?.id : this.conversation;
    if (!keep) this.listed++;
    const now = Date.now();
    this.rows = this.services.chat
      .list()
      .filter((c) => (c.title || "New conversation").toLowerCase().includes(this.filter))
      .sort((a, b) => b.used - a.used || b.id - a.id)
      .map((c) => ({ ...listRow(c, now), id: c.id }));
    this.row = Math.max(
      0,
      this.rows.findIndex((r) => r.id === selected),
    );
    this.render();
  }

  /** See agent-chat-models.mts. */
  pick(opts?: { makeDefault?: boolean }) {
    return pick(this, opts);
  }

  /** See agent-chat-models.mts. */
  askCliModel(cli: string, path: string, opts: { makeDefault: boolean }, value?: string) {
    askCliModel(this, cli, path, opts, value);
  }

  /** See agent-chat-models.mts. */
  askOtherModel(base: AgentProviderConfig, opts: { makeDefault: boolean }, value?: string) {
    askOtherModel(this, base, opts, value);
  }

  /** See agent-chat-models.mts. */
  usePicked(picked: AgentProviderConfig, opts: { makeDefault: boolean; addedCli?: boolean }) {
    usePicked(this, picked, opts);
  }

  /** See agent-chat-models.mts. */
  findClis() {
    findClis(this);
  }

  /** See agent-chat-models.mts. */
  remember(provider: AgentProviderConfig, opts?: { makeDefault?: boolean }) {
    return remember(this, provider, opts);
  }

  /** See agent-chat-models.mts. */
  useProvider(provider: AgentProviderConfig) {
    return useProvider(this, provider);
  }

  /** See agent-chat-models.mts. */
  addProvider(kind: "anthropic" | "openai") {
    return addProvider(this, kind);
  }

  /**
   * The masked key field for `provider` (Behaviour 3); agent-chat-key.mts.
   */
  askKey(provider: AgentProviderConfig) {
    askKey(this, provider);
  }

  /** See agent-chat-key.mts. */
  cancelKey() {
    cancelKey(this);
  }

  /** See agent-chat-key.mts. */
  clearKey() {
    clearKey(this);
  }

  /** See agent-chat-key.mts. */
  storeKey() {
    return storeKey(this);
  }

  /** See agent-chat-key.mts. */
  deleteKey() {
    deleteKey(this);
  }

  deleteRow() {
    const row = this.rows[this.row];
    if (row?.id === undefined) return;
    const id = row.id;
    this.host.ask(`Delete "${row.label}"? y/N`, () => {
      this.services.chat.delete(id);
      this.drafts.delete(id);
      // Its unsent text goes with it: the input shows no other conversation's.
      if (this.conversation === id) {
        this.conversation = null;
        if (this.input) this.input.value = "";
      }
      this.loadList();
    });
  }

  /** The prompt slot opened or closed: the input is read-only while it shows (Behaviour 27). */
  slotChanged() {
    if (!this.input) return;
    this.input.readOnly = this.slot.isOpen;
    this.render();
  }

  render() {
    renderView(this);
  }
}
