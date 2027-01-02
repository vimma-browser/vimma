/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's conversations (docs/specs/builtin-agent.md B4, B5, B17, B18, Behaviour
// 24-26, 29-34). Each conversation is one gate connection, `builtin:<n>`, in this process: its
// tool calls run through runAgentCommand, as an MCP agent's do through the control socket, so
// the gate, the grants, the checkpoints, the rates, `:mcp log` and the checks after a yes are the
// same code; and it needs no `:mcp on`, which opens the socket to every local process. Sending
// a task with `Enter` grants the conversation's connection, with no question, until that task
// ends; `ask` (`ctrl+Enter`) ends that grant so every step asks. The model loop is vimma-core's,
// the one the bench measures. Each conversation keeps its transcript (core agent-chat.ts), built
// from the loop's events and the gate's events for its connection, which the chat window
// (ui/agent-chat.mts) draws. Each conversation is also kept across restarts (B15, Behaviour
// 19-23): its messages, the agent's replies and Vimma's own task summaries, never page text or
// tool output, encrypted in its own file (AgentStore.sys.mts). A reopened or cleared one sends the
// model only those. Its tabs are in a container of its own inside the agent workspace, made with
// its first tab and deleted with it (agent-chat-v2 Behaviours 36-41, WorkspaceStore). Until the feature is finished its pref keeps it off.

import { Budget, cliClockPaused } from "../core/agent-budget.mjs";
import { isContinue, lastTaskText } from "../core/agent-end.mjs";
import {
  CLIS,
  cliQuestionMs,
  DEFAULT_MAX_MINUTES,
  runStartedDetail,
  runStartedText,
} from "../core/agent-cli.mjs";
import { Transcript, isLocalEndpoint, needsKey, noticeTarget } from "../core/agent-chat.mjs";
import { firstUse } from "../core/agent-chat-intro.mjs";
import { chatAskNotices, chatEndNotices } from "../core/agent-notices.mjs";
import { isCheckpoint } from "../core/agent-prompt.mjs";
import { releaseRefusal, releasedNotice } from "../core/agent-chat-tabs.mjs";
import { sleepWith, startTask } from "../core/agent-loop.mjs";
import { checkEndpoint } from "../core/agent-providers.mjs";
import {
  cutOff,
  expired,
  hostsOf,
  addRecordLine,
  modelMessages,
  recordEntries,
  addCoveredWrite,
  recordLine,
  restoredEntries,
  stoppedAtCheckpoint,
  storedRecord,
  taskSummary,
} from "../core/agent-store.mjs";
import { failureResult, rateWaitMs, toolCommand, toolResult } from "../core/agent-results.mjs";
import {
  localModelState,
  modelChoices,
  ollamaPlacement,
  prepareLocalModel,
  probeLocal,
  providerKey,
  unavailableText,
} from "../core/agent-setup.mjs";
import { transcriptTabTitle } from "../core/agent-owners.mjs";
import { agentInstructions, agentTools, toolsProfileFor } from "../core/agent-tools.mjs";
import { CoreOffer, namesVimma, withAddedLine } from "../core/agent-tools-offer.mjs";
import { AGENT_HELP_PREF } from "../core/guide-page.mjs";
import { BUILTIN_CONN_PREFIX, builtinLabel } from "../core/agent.mjs";
import { AGENT_DEFAULTS } from "../core/config.mjs";
import { validateMessage } from "../core/control.mjs";
import {
  AgentError,
  AgentTabOwners,
  builtinHello,
  endRecordingOf,
  forgetAgentConnection,
  forgetListedSites,
  recordToolsOf,
  guideAnswer,
  runAgentCommand,
  widgetsListedOf,
} from "../ctl/agent-commands.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { bookmarkletsSetting } from "../host/bookmark-ops.mjs";
import { AgentStepAnswer } from "../ctl/agent-errors.mjs";
import { noteUserSite, noteUserText, siteOfUrl } from "../ctl/agent-sites.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { AgentUi } from "../host/agent-ui.mjs";
import { AGENT_CONFIG_TOPIC, McpHost } from "../host/mcp-ops.mjs";
import { taskOfEntry } from "../core/agent-export.mjs";
import { AgentCli, CLI_ENABLED_PREF } from "./AgentCli.sys.mjs";
import { exportConversation } from "./AgentExport.sys.mjs";
import { AgentKeys } from "./AgentKeys.sys.mjs";
import { AgentStore } from "./AgentStore.sys.mjs";

import type { TaskResult } from "../core/agent-loop.mjs";
import type { ChatMessage, Provider } from "../core/agent-providers.mjs";
import type { CoveredTally, StoredEntry } from "../core/agent-store.mjs";
import type { CallToolResult, Failure } from "../core/agent-results.mjs";
import type { ModelState } from "../core/agent-setup.mjs";
import type { AgentProviderConfig } from "../core/config.mjs";
import type { AgentConn } from "../ctl/agent-commands.mjs";
import type { GateEvent } from "../host/AgentGate.sys.mjs";

type LazyName = "AsyncShutdown" | "clearTimeout" | "setInterval" | "setTimeout" | "VimmaControl";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AsyncShutdown: "resource://gre/modules/AsyncShutdown.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  // Lazily: the control socket imports the host, which loads this module on demand.
  VimmaControl: "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
});

/**
 * `confirmed`: the endpoint (or `cli:<id>`, core noticeTarget) whose notice of what leaves the
 *   machine the user answered y to (Behaviour 5); `cli`: what an agent CLI reported when its
 *   last run started, for the header (builtin-agent-cli C7); `costNoted`: the transcript said
 *   that max_cost does not apply to its CLI (C13); `held`: messages sent while an agent CLI
 *   without a live input ran, which start its next run when it ends (builtin-agent-cli
 *   Behaviour 10); `granted`: whether it had a grant at the last
 *   change, for the transcript's notice when that changes; `asking`: its latest task was sent
 *   with ctrl+Enter, so the header says each step asks (Behaviour 6, 25); `uid`: its file's
 *   name; `stored`: what its file holds (B15);
 *   `taskStart`: where the running task begins in the transcript's log; `urls`: the pages its task
 *   was asked about, for the summary's hosts; `record`: the running task's record lines
 *   (agent-chat-v2 Behaviour 21), stored after its summary when it ends; `generation`: how many
 *   tasks it has started; `asked`: each waiting question's id and the generation it was asked in;
 *   `open`: the generations of tasks not yet summarized; `late`: the record lines of a stopped
 *   task that ends after the next one began, for its summary; `writes`: API writes allowed and
 *   not yet ended, with the generation each was asked in (agent-chat-v2 Behaviour 21);
 *   `storedWith`: where its last save went, as its transcript was told (tellStored); `help`: a
 *   message the user typed named Vimma while `[agent] help` was on, so its requests offer
 *   `vimma_help` until it ends (docs/specs/agent-help.md behaviour 12)
 */
type Conversation = {
  id: number;
  conn: string;
  title: string;
  provider: AgentProviderConfig;
  state: AgentConn;
  messages: ChatMessage[];
  task: { stop(): void; steer(text: string): void } | null;
  starting: boolean;
  attempt: number;
  stopped: boolean;
  budget: Budget | null;
  done: Promise<TaskResult> | null;
  last: { outcome: string; error?: string } | null;
  transcript: Transcript;
  confirmed: string | null;
  granted: boolean;
  asking: boolean;
  uid: string;
  created: number;
  used: number;
  stored: StoredEntry[];
  taskStart: number;
  urls: unknown[];
  record: string[];
  generation: number;
  asked: Map<number, number>;
  open: Set<number>;
  late: Map<number, string[]>;
  writes: { method: string; url: string; generation: number }[];
  cli: { model: string; tools: string[] | null } | null;
  costNoted: boolean;
  held: { text: string; ask: boolean }[];
  storedWith: string | null;
  help: boolean;
};

/** A conversation's title: the first line of its first message, cut at 40 columns (Behaviour 19). */
const TITLE_COLUMNS = 40;

const conversations: Map<number, Conversation> = new Map();
let nextId = 1;
/** Request ids for `agent-cancel`, unique across conversations. */
let nextRid = 1;
const listeners: Set<() => void> = new Set();
/** Saves under way, which `flush` waits for. */
const saves: Set<Promise<void>> = new Set();
/** The stored conversations' first read, once started. */
let restoring: Promise<void> | null = null;
/**
 * The model picked in the window this session (Behaviour 7), which new conversations use until
 * a restart; `[agent] default` changes only when the user asks for it.
 */
let chosen: AgentProviderConfig | null = null;
/** `[agent]`'s providers as last read, to tell a changed file from one read again. */
let providersRead = "";
/**
 * The conversations read back from the store whose restored tabs have not been offered yet
 * (agent-chat-v2 Behaviour 20), each with the tabs its open question counted: `y` gives those
 * only, so a tab that came to qualify after the question (a restore later in the session, an
 * undone close) is not given under a yes to fewer.
 */
const tabsToOffer: Map<number, WeakRef<MozTabbrowserTab>[]> = new Map();
/** `keep_days` runs at start and then once a day (Behaviour 20). */
const PRUNE_EVERY_MS = 86_400_000;

function changed() {
  for (const c of conversations.values()) {
    const granted = AgentGate.grants().some((g) => g.conn === c.conn);
    if (granted !== c.granted) {
      c.granted = granted;
      c.transcript.notice(
        granted
          ? "granted: this conversation may use the agent workspace until this task ends; " +
              "sending text or personal details still asks, and it never pays"
          : "grant ended: each step asks until you send with Enter",
      );
    }
  }
  for (const listener of listeners) {
    try {
      listener();
    } catch (e) {
      console.error("vimma agent chat:", e);
    }
  }
}

/**
 * What conversation `c`'s file holds: with the record lines of a stopped task still finishing,
 * oldest first, before the running task's, so that a line on disk stays there until its task's
 * summary takes it (M79).
 */
function fileOf(c: Conversation) {
  const late = [...c.late.keys()].sort((a, b) => a - b).flatMap((g) => c.late.get(g) ?? []);
  return storedRecord({ ...c, record: [...late, ...c.record] });
}

/**
 * The covered writes' lines of each running task's record (agent-chat-v2 V32), by its record
 * lines, which a new task replaces with an array of its own.
 */
const coveredTallies: WeakMap<string[], Map<string, CoveredTally>> = new WeakMap();

const isApiWrite = (q: { tool: string; what?: Record<string, unknown> }) =>
  q.tool === "vimma_api_call" && !!q.what?.write;

/**
 * Record line `line` of the task of `generation` (agent-chat-v2 Behaviour 21, M79): with the
 * running task's lines while that task runs, kept for its summary while a stopped task still
 * finishes after the next one began, else after the summary of the last task that ended. Saved
 * at once, so a line of a running task survives a crash.
 */
function addLine(c: Conversation, generation: number, line: string) {
  if (!c.open.has(generation)) c.stored = [...addRecordLine(c.stored, line)];
  else if (generation === c.generation) c.record.push(line);
  else c.late.set(generation, [...(c.late.get(generation) ?? []), line]);
  persist(c);
}

/**
 * The gate's events about a conversation's connection go into its transcript (a step's words
 * and outcome, a checkpoint); every gate change may end or make a grant, so the window redraws.
 */
function onGate(event?: GateEvent) {
  if (event?.kind === "wrote") {
    // agent-chat-v2 Behaviour 21: Vimma's line for an API write, made when the call ended, in
    // the task that asked it: the first write of the same request its yes left waiting. A write
    // that was not sent only leaves that list.
    const c = [...conversations.values()].find((x) => x.conn === event.conn);
    const { method, url, status, sent } = event;
    if (c) {
      const at = c.writes.findIndex((w) => w.method === method && w.url === url);
      const [asked] = at < 0 ? [] : c.writes.splice(at, 1);
      const generation = asked?.generation ?? c.generation;
      if (sent && event.under && generation === c.generation && c.open.has(generation)) {
        // agent-chat-v2 V32: the writes a standing allowance covered are one line, counted.
        let tallies = coveredTallies.get(c.record);
        if (!tallies) coveredTallies.set(c.record, (tallies = new Map()));
        addCoveredWrite(c.record, tallies, event.under.key, {
          method,
          url,
          path: event.under.path,
          status,
        });
        persist(c);
      } else {
        const line = sent ? recordLine({ kind: "api-write", method, url, status }) : null;
        if (line) addLine(c, generation, line);
      }
    }
  } else if (event?.kind === "allowed") {
    // agent-apis behaviour 42: a write a standing allowance covered is a line of the transcript,
    // with the text of its notice.
    const c = [...conversations.values()].find((x) => x.conn === event.conn);
    const e = { kind: event.kind, tool: event.tool, what: event.what, text: event.text };
    if (c?.provider.kind === "cli") c.transcript.cliGate(e);
    else c?.transcript.gate(e);
  } else if (event && event.kind !== "notice") {
    const q = event.kind === "ran" ? event : event.question;
    const c = [...conversations.values()].find((x) => x.conn === q.conn);
    const what = q.what;
    if (c?.task) c.urls.push(what?.url, what?.current);
    // agent-chat-v2 V13: Vimma's line for a checkpoint the user answered, written at once, so a
    // payment answered before a crash is on disk. It belongs to the task the question was asked
    // in: a download's question keeps waiting after its task ends, and may be answered then or
    // while the next task runs.
    if (c && event.kind === "asked") c.asked.set(event.question.id, c.generation);
    if (c && (event.kind === "answered" || event.kind === "timeout")) {
      const asked = c.asked.get(event.question.id) ?? c.generation;
      c.asked.delete(event.question.id);
      const line =
        event.kind === "answered"
          ? recordLine({ kind: "answered", tool: q.tool, what: q.what, answer: event.answer })
          : null;
      if (line) addLine(c, asked, line);
      // An API write's yes makes its line when the call ends, with its status (wrote above).
      if (
        event.kind === "answered" &&
        (event.answer === "once" || event.answer === "more") &&
        isApiWrite(q)
      ) {
        c.writes.push({
          method: String(q.what.method),
          url: String(q.what.url),
          generation: asked,
        });
      }
    }
    const e = {
      kind: event.kind,
      tool: q.tool,
      what: q.what,
      ...(event.kind === "answered" ? { answer: event.answer } : {}),
    };
    // An agent CLI's steps are the gate's alone: no loop's call starts them (builtin-agent-cli C8).
    if (c?.provider.kind === "cli") c.transcript.cliGate(e);
    else c?.transcript.gate(e);
    if (c && event.kind === "asked" && isCheckpoint(q)) {
      AgentUi.chatNotice(c.conn, chatAskNotices(c.title, q, c.provider));
    }
  }
  for (const c of conversations.values()) syncClock(c);
  changed();
}

/**
 * A task's end, told outside its chat window (docs/specs/agent-chat-v2.md Behaviours 6-7) by
 * its end line; a deleted conversation's task tells nothing.
 */
function noticeEnd(c: Conversation) {
  if (!conversations.has(c.id)) return;
  // The end line itself, not the hint under it (Behaviour 12).
  const end = [...c.transcript.entries].reverse().find((e) => e.kind === "end")?.text ?? "";
  const steps = c.budget?.steps ?? 0;
  const notices = chatEndNotices(c.title, c.last?.outcome ?? "error", end, steps, c.provider);
  AgentUi.chatNotice(c.conn, notices);
}
let gateListening = false;

/**
 * An agent CLI's max_minutes leaves out the time a checkpoint of its waits (agent-chat-v2
 * Behaviour 5, V3): its clock stands while every call it has in flight waits on one. Looked at
 * on every gate change and at the end of each of its calls; its next command or line of output
 * starts the clock again at once (startCli, AgentCli's onCommand).
 */
function syncClock(c: Conversation) {
  if (!c.task || !c.budget?.cli) return;
  const inFlight = lazy.VimmaControl.ticketInFlight(c.conn);
  c.budget.waiting(cliClockPaused(AgentGate.waiting, c.conn, inFlight), Date.now());
}

/** The parent process's fetch: requests from the system principal, with no page's cookies. */
const parentFetch = (url: string, init: RequestInit) => fetch(url, init);

const config = () => McpHost.agentConfig;

/** A signal that aborts after `ms`: this module's global has no AbortSignal.timeout. */
function timeout(ms: number) {
  const controller = new AbortController();
  lazy.setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function conversation(id: number) {
  const c = conversations.get(id);
  if (!c) throw new Error(`no agent conversation ${id}`);
  return c;
}

function titleOf(text: string) {
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  return [...line.trim()].slice(0, TITLE_COLUMNS).join("") || "New conversation";
}

/**
 * Vimma's line in a conversation that is not kept with the system keyring (B15, Since changed,
 * issue #1784), with the detail Enter shows: where it went, so that a conversation is never lost
 * at quit without a word.
 */
const STORED_LINES: Record<"passwords" | "NotEncrypted" | "unwritten", [string, string]> = {
  passwords: [
    "stored with the key of Firefox's saved passwords: the system keyring did not answer",
    "It is protected as saved passwords are: by the primary password when one is set, " +
      "otherwise readable by anything that can read the profile. The next save after the " +
      "keyring answers stores it with the keyring again.",
  ],
  NotEncrypted: [
    "not stored: kept only until Vimma quits, since nothing could encrypt it",
    "The system keyring did not answer, and the key of Firefox's saved passwords stays " +
      "locked until the primary password is entered, as Firefox asks for it when it fills or " +
      "shows a saved password. A save never asks for it; the next save after it is entered " +
      "stores the conversation.",
  ],
  unwritten: ["not stored: kept only until Vimma quits, since its file could not be written", ""],
};

/**
 * Tells conversation `c` where its last save went, or where its file was read from, when that
 * is not what it was last told: the keyring only when it was told otherwise before.
 */
function tellStored(c: Conversation, where: "keyring" | keyof typeof STORED_LINES) {
  const before = c.storedWith;
  if (before === where) return;
  c.storedWith = where;
  if (conversations.get(c.id) !== c || (where === "keyring" && before === null)) return;
  const [text, detail] =
    where === "keyring" ? ["stored with the system keyring again", ""] : STORED_LINES[where];
  c.transcript.notice(text, detail);
  changed();
}

/**
 * Writes conversation `c`'s file, encrypted, once it holds a message: what it stored, never its
 * tool results (B15). A save that fails (nothing to encrypt it with, a full disk) leaves it in
 * memory only, and the conversation says so.
 */
function persist(c: Conversation) {
  // A deleted conversation's task may still end after its file went: nothing comes back.
  if (!c.stored.length || conversations.get(c.id) !== c) return;
  const save = AgentStore.save(fileOf(c)).then(
    (where) => tellStored(c, where),
    (e) => {
      const name = (e as Thrown)?.name;
      // Only the error's name: its text could carry what was being written.
      console.error("vimma agent: a conversation could not be stored", name);
      tellStored(c, name === "NotEncrypted" ? "NotEncrypted" : "unwritten");
    },
  );
  saves.add(save);
  save.finally(() => saves.delete(save));
}

/**
 * A conversation's in-memory parts, on a connection of its own that starts without a grant (B5):
 * a new one, or a stored one read back.
 */
function make(o: {
  provider: AgentProviderConfig;
  title: string;
  uid?: string;
  created?: number;
  used?: number;
  stored?: StoredEntry[];
}): Conversation {
  const id = nextId++;
  const now = Date.now();
  const stored = o.stored ?? [];
  const c: Conversation = {
    id,
    conn: `${BUILTIN_CONN_PREFIX}${id}`,
    title: o.title,
    provider: o.provider,
    state: {},
    // A stored conversation starts with a clean context: what it stored, no page (Behaviour 21).
    messages: modelMessages(stored),
    task: null,
    starting: false,
    attempt: 0,
    stopped: false,
    budget: null,
    done: null,
    last: null,
    transcript: new Transcript(),
    confirmed: null,
    granted: false,
    asking: false,
    uid: o.uid ?? Services.uuid.generateUUID().toString().slice(1, -1),
    created: o.created ?? now,
    used: o.used ?? now,
    stored,
    taskStart: 0,
    urls: [],
    record: [],
    generation: 0,
    asked: new Map(),
    open: new Set(),
    late: new Map(),
    writes: [],
    cli: null,
    costNoted: false,
    held: [],
    help: false,
    storedWith: null,
  };
  for (const e of restoredEntries(stored)) {
    if (e.kind === "user") c.transcript.user(e.text);
    else if (e.kind === "agent") c.transcript.task({ type: "reply", text: e.text });
    else c.transcript.notice(e.text);
  }
  if (!gateListening) {
    gateListening = true;
    AgentGate.addListener(onGate);
  }
  builtinHello(c.conn, c.state, {
    client: builtinLabel(c.title || "New conversation", c.provider),
    via: `${o.provider.name} · ${o.provider.model || o.provider.cli || ""}`,
  });
  AgentTabOwners.storedId(c.conn, c.uid);
  conversations.set(id, c);
  return c;
}

/**
 * The conversation leaves memory with its connection, its grant and its claim on its tabs, and
 * its tabs lose their mark unless it leaves as a restart does (agent-chat-v2 V11).
 */
function drop(c: Conversation, restart = false) {
  AgentChat.stop(c.id);
  AgentGate.disconnect(c.conn);
  forgetAgentConnection(c.conn);
  AgentTabOwners.forget(c.conn, restart ? undefined : c.uid);
  AgentCli.forgetReads(c.conn);
  tabsToOffer.delete(c.id);
  conversations.delete(c.id);
}

/**
 * The summary Vimma stores for a task that ended (B15): outcome, counts and hosts, then the
 * task's record lines (agent-chat-v2 Behaviour 22).
 * @param generation  the task's: a stopped task may end after the next one began
 */
function summarize(c: Conversation, outcome: string, generation: number) {
  const status = c.budget?.status();
  const text = taskSummary({
    outcome,
    checkpoint: stoppedAtCheckpoint(c.transcript.log.slice(c.taskStart)),
    steps: status?.steps ?? 0,
    tokens: status?.tokens ?? 0,
    estimated: status?.estimated ?? false,
    hosts: hostsOf(c.urls),
  });
  const current = generation === c.generation;
  const lines = current ? c.record : (c.late.get(generation) ?? []);
  c.stored.push({ kind: "summary", text }, ...recordEntries(lines));
  if (current) c.record = [];
  c.late.delete(generation);
  c.open.delete(generation);
  c.used = Date.now();
  persist(c);
}

/**
 * Deletes conversation `uid`'s container with its tabs and site data (agent-chat-v2 Behaviour
 * 40). A failure is logged: the next start's cleanup deletes what is left.
 */
async function deleteContainer(uid: string) {
  try {
    await AgentTabOwners.deleteContainer(uid);
  } catch (e) {
    console.error("vimma agent: a conversation's container could not be deleted", e);
  }
}

/** `keep_days` in force when it last ran, so a changed value runs it again. */
let prunedWith: number | null | undefined = undefined;
let pruneTimer: number | null = null;

/** config.toml was read: `keep_days` runs at start, when it changes, and once a day. */
function onConfig() {
  // A provider removed or changed in config.toml is not used for new conversations: the
  // session's choice gives way to the file once its providers change.
  const providers = JSON.stringify(config()?.providers ?? []);
  if (providers !== providersRead) {
    providersRead = providers;
    chosen = null;
  }
  const keepDays = config()?.keepDays ?? null;
  if (pruneTimer === null) {
    pruneTimer = lazy.setInterval(() => AgentChat.prune(), PRUNE_EVERY_MS);
  }
  if (keepDays === prunedWith) return;
  prunedWith = keepDays;
  AgentChat.prune();
}

/**
 * A stopped task no longer counts: it starts no further step, though a step already running
 * finishes (Behaviour 16).
 */
const isRunning = (c: Conversation) => (c.task !== null && !c.stopped) || c.starting;

/**
 * Whether a task of `c` offers its model the API tools (docs/specs/agent-apis.md decision 11,
 * recorded-apis behaviour 45): while a service is in force for it, a service this conversation
 * tries included (agent-apis behaviour 31), and while a seen list waits that it could propose:
 * MCP on, proposals not off, a name nothing else holds, and the task sent with Enter, under the
 * conversation's grant. A task without the grant is offered them for no seen list, so that its
 * tool list tells it nothing of the user's recordings before a yes (RA8). Read for each request.
 */
/** docs/specs/agent-tools-core.md decision 11: `[agent] tools` is read only with it on. */
const TOOLS_CORE_PREF = "vimma.feature.agent_tools_core";

/**
 * The user has sent a task in this profile (agent-chat-v2 Behaviour 28, Since changed): state of
 * the profile, not a setting, as `vimma.setup.offered` is. Kept apart from the stored
 * conversations, because those go with `d`, `keep_days` and `:agent forget all`, and the starter
 * tasks must not come back with them.
 */
const SENT_PREF = "vimma.agent.sentTask";

const rememberSent = () => Services.prefs.setBoolPref(SENT_PREF, true);

/**
 * docs/specs/agent-help.md behaviour 12, decision 21: `text`, a message the user typed, names
 * Vimma while the feature and `[agent] help` are on, so `vimma_help` joins the conversation from
 * this message's first request and stays until it ends. Only the user's own text is tested: a
 * page, a tool's result or a reply never reaches this. An agent CLI's runs get the tool through
 * its server's flag (delivery 4), not here.
 */
function noteHelp(c: Conversation, text: string) {
  if (c.help || c.provider.kind === "cli" || !helpOn()) return;
  c.help = namesVimma(text);
}

/**
 * The feature and `[agent] help` are both on, read at each request: turned off during a
 * conversation, its next request holds nothing of the feature (behaviour 11, M140).
 */
const helpOn = () => Services.prefs.getBoolPref(AGENT_HELP_PREF, false) && config()?.help === true;

/**
 * The first turn for `text`, a question that names Vimma (docs/specs/agent-help.md behaviour 30,
 * security.md M140): the guide's answer to it as Vimma's marked text, then the message; null
 * when the guide has nothing for it or cannot be read, so the task goes on as typed.
 */
const BRIEF_QUESTION_CHARS = 2000;

async function briefFor(c: Conversation, text: string) {
  try {
    // The search reads words: a long message gives it nothing more than its start does.
    const answer = await guideAnswer({ about: text.slice(0, BRIEF_QUESTION_CHARS) });
    if ("refused" in answer) return null;
    const { briefed, guideBrief } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/core/guide-help.mjs",
    );
    const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const brief = guideBrief(answer.text, nonce, { tool: c.provider.kind !== "cli" });
    return {
      brief: brief as string,
      turn: briefed(brief, text) as string,
      source: { title: answer.section.title, url: answer.url },
    };
  } catch (e) {
    console.error("vimma: the guide brief failed", e);
    return null;
  }
}

function offersApis(c: Conversation) {
  if (ApiHost.servicesFor(c.conn).length > 0) return true;
  const mcp = McpHost.config;
  return (
    !!mcp &&
    mcp.apiPropose !== "off" &&
    AgentGate.grants().some((g) => g.conn === c.conn) &&
    ApiHost.offerableSeen(c.conn).length > 0
  );
}

/**
 * One tool call of conversation `c`, as an agent command on its connection, its result as the
 * text vimma-ctl mcp gives an MCP agent. Stopping the task withdraws a question it waits on.
 */
async function runTool(
  c: Conversation,
  name: string,
  args: Record<string, unknown>,
  { signal }: { signal: AbortSignal },
  offer: CoreOffer | null = null,
) {
  const mapped = toolCommand(name, args);
  if (!mapped) {
    return failureResult({
      kind: "refused",
      code: "failed",
      message: `there is no tool ${name}: call one of the tools listed`,
    });
  }
  const rid = nextRid++;
  // The checks a socket request gets (control protocol 2), before anything is asked.
  const check = validateMessage(
    { type: "request", id: rid, command: mapped.command, args: mapped.args },
    { kind: "request" },
  );
  if (!check.valid) {
    const message = check.errors.map((e) => e.replace(/^args\./, "")).join("; ");
    return failureResult({ kind: "refused", code: "invalid-args", message }, name);
  }
  let failure = await runOnce(c, name, args, mapped, rid, signal, offer);
  if ("content" in failure) return failure;
  // A used-up rate is waited out once and the call run again (agent-speed S7): the model cannot
  // wait, and one told to ends its task. Stopping the task ends the wait.
  const wait = rateWaitMs(failure);
  if (wait !== null && !signal.aborted) {
    c.transcript.rateWait(wait);
    changed();
    await new Promise((resolve) => {
      const abort = () => {
        lazy.clearTimeout(timer);
        resolve(undefined);
      };
      const timer = lazy.setTimeout(() => {
        signal.removeEventListener("abort", abort);
        resolve(undefined);
      }, wait);
      signal.addEventListener("abort", abort, { once: true });
    });
    if (!signal.aborted) failure = await runOnce(c, name, args, mapped, nextRid++, signal, offer);
    if ("content" in failure) return failure;
  }
  return failureResult(failure, name);
}

/** One run of a tool call: its result, or the failure that refused it. */
async function runOnce(
  c: Conversation,
  name: string,
  args: Record<string, unknown>,
  mapped: { command: string; args: Record<string, unknown> },
  rid: number,
  signal: AbortSignal,
  offer: CoreOffer | null,
): Promise<CallToolResult | Failure> {
  const withdraw = () => c.state.cancels?.get(rid)?.();
  signal.addEventListener("abort", withdraw);
  const asked = Date.now();
  // A list an earlier call made and that call's failure left untaken is not this call's.
  widgetsListedOf(c.conn);
  try {
    const result = await runAgentCommand(c.conn, c.state, mapped.command, mapped.args, rid);
    // docs/specs/agent-help.md behaviour 24: the step line names the section, and the task's
    // source line lists it, from the command's own record of what it read.
    if (mapped.command === "agent-help") {
      const section = (result as { section?: { title?: unknown; url?: unknown } }).section;
      if (typeof section?.title === "string" && typeof section.url === "string") {
        c.transcript.guideRead({ title: section.title, url: section.url });
      }
    }
    // agent-tools-core behaviour 6: Vimma's own facts after the call, never the page's words.
    const widgets = widgetsListedOf(c.conn);
    offer?.observe(name, args, result, {
      widgets,
      tabUrl: AgentTabOwners.lastTab(c.conn)?.linkedBrowser?.currentURI?.spec ?? null,
    });
    return toolResult(name, args, result);
  } catch (e) {
    // A step that did not run but answers with a result, as a match that named several elements
    // does (docs/specs/agent-act-by-match.md decision 16): the socket's reply is that result too.
    if (e instanceof AgentStepAnswer) return toolResult(name, args, e.result);
    if (!(e instanceof AgentError)) throw e;
    return e.code === "denied"
      ? {
          kind: "denied",
          reason: e.reason ?? "user",
          waitedS: (Date.now() - asked) / 1000,
          message: e.message,
          ...(e.retryAfter ? { retryAfterMs: e.retryAfter } : {}),
          ...(e.noRetry ? { noRetry: true } : {}),
        }
      : { kind: "refused", code: e.code, message: e.message };
  } finally {
    signal.removeEventListener("abort", withdraw);
  }
}

/**
 * Why a task may not go to `provider` now, or null: an endpoint that config.toml's rules
 * refuse, or an agent CLI while that feature is off or with `local_only`, since Vimma cannot
 * see where a CLI sends what it reads (builtin-agent-cli Behaviour 6, C11).
 */
function providerRefusal(provider: AgentProviderConfig, localOnly: boolean): string | null {
  if (provider.kind !== "cli") return checkEndpoint(provider.endpoint, { localOnly });
  if (!AgentCli.enabled) return `agent CLIs are turned off (${CLI_ENABLED_PREF})`;
  if (!Object.hasOwn(CLIS, provider.cli ?? "")) return "this provider names no supported CLI";
  if (localOnly) return "an agent CLI may send page text off this machine ([agent] local_only)";
  return null;
}

/**
 * Whether a message sent while `provider`'s task runs reaches that task: a model's loop and a
 * CLI with a live input take it at their next turn; a CLI without one (Codex) does not
 * (builtin-agent-cli Behaviour 10).
 */
function takesSteering(provider: AgentProviderConfig) {
  if (provider.kind !== "cli") return true;
  return Object.hasOwn(CLIS, provider.cli ?? "") && CLIS[provider.cli ?? ""]?.live === true;
}

/**
 * The messages held while `c`'s CLI ran (Behaviour 10), once its task ended: a task that ended
 * done starts the next run with them, in one message; any other end leaves them unsent, and
 * the transcript says so, since a task the user stopped, or that failed or met its budget,
 * should not be followed by one nobody started.
 */
function releaseHeld(c: Conversation, outcome: string) {
  const held = c.held.splice(0);
  if (!held.length || !conversations.has(c.id)) return;
  const what = held.length === 1 ? "the message" : `${held.length} messages`;
  if (outcome !== "done") {
    const ended =
      outcome === "stopped" ? "was stopped" : outcome === "budget" ? "met a limit" : "failed";
    c.transcript.notice(`${what} sent after the running task not sent: the task ${ended}`);
    changed();
    return;
  }
  const text = held.map((h) => h.text).join("\n\n");
  const ask = (held.at(-1) as { ask: boolean }).ask;
  AgentChat.send(c.id, text, { ask, held: true }).then(
    (r) => {
      if (!("refused" in r) || !conversations.has(c.id)) return;
      c.transcript.notice(`${what} sent after the running task not sent: ${r.refused}`);
      changed();
    },
    (e) => console.error("vimma agent: a held message could not be sent", e?.name),
  );
}

/**
 * An agent CLI's run of conversation `c` (builtin-agent-cli Behaviour 7-16): its stream's
 * replies and own-tool steps go into the transcript, its steps in the browser come from the
 * gate (onGate), and what it reported at its start is kept for the header.
 */
/**
 * @param brief  the guide's answer for `text` (docs/specs/agent-help.md behaviour 30), which only
 *   this run is given: the conversation keeps the message as typed
 */
function startCli(c: Conversation, text: string, budget: Budget, brief?: string) {
  const cli = CLIS[c.provider.cli ?? ""];
  if (cli && !c.costNoted) {
    c.costNoted = true;
    c.transcript.notice(
      `max_cost does not apply to ${cli.id}: the cost it reports is its own estimate`,
    );
  }
  const handle = AgentCli.start({
    provider: c.provider,
    conn: c.conn,
    state: c.state,
    text,
    ...(brief ? { brief } : {}),
    // What is stored, never this session's tool results: the CLI keeps no session (C5).
    messages: modelMessages(c.stored.slice(0, -1)),
    budget,
    onCommandEnd: () => syncClock(c),
    onEvent: (e) => {
      // Its own work: the time from here counts toward max_minutes, even while a checkpoint
      // of its waits (agent-chat-v2 V3). `tick` is Vimma's own clock.
      if (e.type !== "tick") budget.waiting(false, Date.now());
      if (e.type === "init") {
        c.cli = { model: e.model, tools: e.tools };
        if (cli) {
          c.transcript.notice(
            runStartedText(cli, e.version, e.model, e.tools),
            runStartedDetail(e.tools),
          );
        }
      } else if (e.type === "reply") c.transcript.task({ type: "reply", text: e.text });
      else if (e.type === "own-tool") c.transcript.ownTool(e.id, e.text, e.detail);
      else if (e.type === "own-tool-refused") c.transcript.ownToolRefused(e.id, e.allow);
      changed();
    },
  });
  return {
    stop: handle.stop,
    steer: handle.steer,
    done: handle.done.then((result) => {
      // A run that was stopped or failed had no result to report them in.
      if (!budget.tokensReported && (result.outcome === "done" || result.outcome === "budget")) {
        c.transcript.notice(`tokens not reported by ${cli?.id}`);
      }
      // The CLI's context is not Vimma's: only the message and its reply join the
      // conversation a model provider would be sent after a change of provider.
      const messages: ChatMessage[] = [...c.messages, { role: "user", text }];
      if (result.reply) messages.push({ role: "assistant", text: result.reply, toolCalls: [] });
      // Its own estimate, for the end line (Behaviour 15).
      const cost =
        cli && typeof budget.reportedCost === "number"
          ? { cost: { usd: budget.reportedCost, cli: cli.id } }
          : {};
      return { ...result, ...cost, messages };
    }),
  };
}

/**
 * The key for `provider`'s requests: the one stored for its name and endpoint, or none (a
 * local server takes none).
 */
async function keyFor(provider: AgentProviderConfig) {
  if (!(await AgentKeys.has(provider.name))) return "";
  return (await AgentKeys.get(provider.name, provider.endpoint)) ?? "";
}

/**
 * What a conversation shows of itself: never its key, which it does not hold. The provider is
 * whole (a copy): the window hands it back as the session's choice (`choose`), which new
 * conversations take, vision and prices included.
 */
function view(c: Conversation) {
  return {
    id: c.id,
    conn: c.conn,
    title: c.title,
    provider: { ...c.provider },
    cli: c.cli,
    running: isRunning(c),
    granted: AgentGate.grants().some((g) => g.conn === c.conn),
    asking: c.asking,
    waiting: AgentGate.waiting.some((q) => q.conn === c.conn),
    budget: c.budget?.status() ?? null,
    last: c.last,
    uid: c.uid,
    used: c.used,
  };
}

export const AgentChat = {
  /**
   * A new conversation, on a connection of its own that starts without a grant (B5).
   */
  create({ provider, title = "" }: { provider: AgentProviderConfig; title?: string }) {
    const c = make({ provider, title });
    changed();
    return view(c);
  },

  /**
   * The user sends `text` (Behaviour 15, 24-25, 32). With `ask` (ctrl+Enter) every step asks;
   * without (Enter) the key press grants the conversation's connection. A message sent while a
   * task runs reaches the model at its next turn; with an agent CLI without a live input, it
   * is held and starts the next run when the task ends (builtin-agent-cli Behaviour 10).
   * @param opts  `held`: the held messages' own run, whose transcript line was written when they
   *   were sent
   * @returns  `pick`: the conversation's model is not there, and the window opens the picker
   */
  async send(
    id: number,
    text: string,
    { ask = false, held = false }: { ask?: boolean; held?: boolean } = {},
  ): Promise<
    { started: true } | { steered: true } | { held: true } | { refused: string; pick?: true }
  > {
    const c = conversation(id);
    const max = config()?.maxRunning ?? AGENT_DEFAULTS.maxRunning;
    const localOnly = config()?.localOnly ?? false;
    // A task between Enter and its first request has nothing to steer yet, and a second start
    // would leave the first where `s` cannot reach it.
    if (c.starting && !c.task) return { refused: "a task is starting; s stops it" };
    if (!isRunning(c)) {
      if (this.running >= max) {
        return { refused: `${max} agent tasks are running ([agent] max_running); s stops one` };
      }
      const refused = providerRefusal(c.provider, localOnly);
      if (refused) return { refused };
      // Behaviour 5 is the window's question, and no other caller may skip it.
      if (this.needsNotice(id)) {
        return { refused: `nothing is sent to ${c.provider.name} before you say y to its notice` };
      }
    }
    if (!c.title) {
      c.title = titleOf(text);
      AgentGate.relabel(c.conn, builtinLabel(c.title, c.provider));
    }
    /** The send's effect on the grant: made by Enter, ended by ctrl+Enter (B18). */
    const applyGrant = () => {
      c.asking = ask;
      // docs/specs/agent-task-sites.md T2: the hosts the user names in the conversation, a
      // message restored from an earlier session included, are sites of its tasks.
      // A site `d` ended in `:mcp sites` stays ended until a new message names it.
      for (const m of c.stored) {
        if (m.kind === "user") noteUserText(c.conn, m.text, { restored: true });
      }
      noteUserText(c.conn, text);
      return ask ? AgentGate.endGrant(c.conn) : AgentGate.grantConnection(c.conn);
    };
    if (c.task && !c.stopped && !takesSteering(c.provider)) {
      // Kept out of the store until its run starts, so the stored order stays message, reply.
      c.transcript.user(text, { after: true });
      c.held.push({ text, ask });
      c.used = Date.now();
      changed();
      return { held: true };
    }
    if (c.task && !c.stopped) {
      c.transcript.user(text, { during: true });
      c.stored.push({ kind: "user", text });
      rememberSent();
      c.used = Date.now();
      persist(c);
      applyGrant();
      noteHelp(c, text);
      c.task.steer(text);
      changed();
      return { steered: true };
    }
    // Held from here, before the awaits, so two sends cannot both take the last place.
    c.starting = true;
    // This send's hold: a stop, then another send, during an await below makes it stale.
    const attempt = ++c.attempt;
    const stale = () => !conversations.has(id) || !c.starting || c.attempt !== attempt;
    changed();
    // Asked before the task, not found in its middle: a model its local server no longer lists
    // gets another picked, with the message kept (Behaviour 7).
    const state = await localModelState(parentFetch, c.provider, { timeout });
    if (stale()) return { refused: "the conversation was stopped" };
    const gone = unavailableText(c.provider, state);
    if (gone) {
      c.starting = false;
      changed();
      return { refused: `${gone}; pick another model`, pick: true };
    }
    let key;
    try {
      // An agent CLI keeps its own login.
      key = c.provider.kind === "cli" ? "" : await keyFor(c.provider);
    } catch (e) {
      if (stale()) return { refused: "the conversation was stopped" };
      c.starting = false;
      changed();
      console.error("vimma agent: the provider's key could not be read", (e as Thrown)?.name);
      return { refused: `the key of ${c.provider.name} could not be read` };
    }
    if (stale()) return { refused: "the conversation was stopped" };
    // A provider that needs a key gets no request without one (security.md M46).
    if (!key && needsKey(c.provider)) {
      c.starting = false;
      changed();
      return { refused: `${c.provider.name} has no API key; m in the window sets one` };
    }
    // docs/specs/agent-help.md behaviour 30: a question that names Vimma is looked up in the
    // guide by Vimma itself, before the first request, with no tool call and no question.
    const brief = helpOn() && namesVimma(text) ? await briefFor(c, text) : null;
    if (stale()) return { refused: "the conversation was stopped" };
    if (!held) c.transcript.user(text);
    if (brief) c.transcript.guideBrief(brief.source);
    noteHelp(c, text);
    const sent = brief ? brief.turn : text;
    // Where the message sits in the conversation: a task's end puts it back as typed there, so
    // that no later request is given the brief again.
    const at = c.messages.length;
    c.stored.push({ kind: "user", text });
    rememberSent();
    c.used = Date.now();
    c.taskStart = c.transcript.log.length;
    c.urls = [];
    // A stopped task still finishing keeps its lines for its own summary.
    if (c.open.has(c.generation)) c.late.set(c.generation, c.record);
    c.record = [];
    c.generation++;
    c.open.add(c.generation);
    const generation = c.generation;
    // A question withdrawn, or released by a grant, has no answer event: only those still
    // waiting are kept, so the map stays as small as the questions.
    const waiting = new Set(AgentGate.waiting.map((q) => q.id));
    for (const id of c.asked.keys()) if (!waiting.has(id)) c.asked.delete(id);
    persist(c);
    // Only now, so a send that starts no task leaves no grant behind.
    applyGrant();
    // docs/specs/agent-one-question.md behaviour 17: the tabs the task opens are its own.
    AgentTabOwners.taskStarted(c.conn);
    const limits = config() ?? AGENT_DEFAULTS;
    const isCli = c.provider.kind === "cli";
    // `continue` right after a budget stop goes on with the same budget again (agent-chat-v2 V7).
    const renewed = isContinue(text, c.last, c.provider.kind) ? c.budget : null;
    renewed?.renew();
    const budget =
      renewed ??
      new Budget(
        { maxSteps: limits.maxSteps, maxTokens: limits.maxTokens, maxCost: limits.maxCost },
        c.provider,
        isCli
          ? {
              cli: c.provider.cli ?? "",
              maxMinutes: c.provider.maxMinutes ?? DEFAULT_MAX_MINUTES,
            }
          : undefined,
      );
    // docs/specs/agent-tools-core.md behaviour 1, decision 11: the profile a task's model is
    // told, fixed for the task so the cached prefix stays; `full` while the pref is off.
    const profile = Services.prefs.getBoolPref(TOOLS_CORE_PREF, false)
      ? toolsProfileFor(c.provider, config()?.tools)
      : "full";
    // agent-tools-core behaviour 6: the tools `core` left out that this task has met the
    // condition of; a new task starts with none but the bookmarklet tool its setting offers.
    const offer =
      profile === "core"
        ? new CoreOffer({ bookmarklets: bookmarkletsSetting() === "agent" })
        : null;
    const handle = isCli
      ? startCli(c, text, budget, brief?.brief)
      : startTask({
          // A model provider: an agent CLI's kind went to startCli.
          provider: c.provider as Provider,
          fetch: parentFetch,
          key,
          // agent-tools-core decision 19: under `core`, the API sentences come with the API
          // tools, read for each request as the tools are.
          system: () => {
            const rec = recordToolsOf(c.conn);
            return agentInstructions(profile, { apis: rec.apis || rec.record || offersApis(c) });
          },
          // docs/specs/agent-apis.md decision 11, recorded-apis behaviour 45: the API tools while
          // offersApis says so, or while a recording this conversation asked for runs or its
          // seen list waits; vimma_api_record while a start could pass (recorded-apis behaviour
          // 54). Read for each request, so the API tools join a task from the request after its
          // recording started.
          tools: () => {
            const rec = recordToolsOf(c.conn);
            return agentTools({
              vision: c.provider.vision,
              apis: rec.apis || offersApis(c),
              record: rec.record,
              profile,
              added: offer?.tools ?? [],
              help: c.help && helpOn(),
            });
          },
          // agent-tools-core behaviour 7: a left-out tool's call is refused and the tool added.
          ...(offer ? { unoffered: (name: string) => offer.refuse(name) } : {}),
          messages: [...c.messages, { role: "user", text: sent }],
          runTool: async (name, args, opts) => {
            const result = await runTool(c, name, args, opts, offer);
            return offer ? withAddedLine(offer, result) : result;
          },
          budget,
          localOnly,
          keepResults: config()?.keepResults ?? null,
          // The lists a compact list would point at have left the model's context.
          onLeftOut: () => forgetListedSites(c.conn),
          // This module's global has no timers for the loop's waits for the provider.
          sleep: sleepWith(lazy.setTimeout, lazy.clearTimeout),
          onEvent: (e) => {
            c.transcript.task(e);
            changed();
          },
        });
    c.starting = false;
    c.stopped = false;
    c.task = handle;
    c.budget = budget;
    // Its checkpoints wait without a time limit (agent-chat-v2 V1), but for a CLI whose calls
    // end sooner (builtin-agent-cli-vibe D6). Set once the handle exists: no question can be
    // asked before the task's first await.
    AgentGate.task(c.conn, true, { questionMs: cliQuestionMs(c.provider) });
    // The header shows the new budget at once, a renewed one's limit included (agent-chat-v2 B13).
    changed();
    // However the task ends, its grant ends with it (B18), so a grant shows only while an agent
    // works with the user's permission; the next Enter grants again.
    const ended = () => {
      if (c.task !== handle) return;
      c.task = null;
      AgentGate.endGrant(c.conn);
      AgentGate.task(c.conn, false);
    };
    // docs/specs/recorded-apis.md behaviour 51: a recording the task asked for ends with it, here
    // when the task ended by its reply, its budget or an error, unless a newer task replaced it
    // (the user's stop ended its recording then). It ends after the chat's own end notice, so
    // that the recording's notice with its counts is not hidden by it, in a `finally`, so that
    // nothing before it keeps the recording running, and in the same turn, so that nothing more
    // is observed in between.
    const endRecording = (mine: boolean) => {
      if (mine) endRecordingOf(c.conn, "task-ended");
    };
    // docs/specs/agent-one-question.md behaviour 17: the task's tabs close with it, but the one
    // its agent used last, which the next task goes on in, and those left for the user.
    const closeTabs = (mine: boolean) => {
      if (!mine) return;
      const notice = AgentTabOwners.taskEnded(c.conn);
      if (notice) c.transcript.notice(notice);
    };
    c.done = handle.done.then(
      (result) => {
        c.messages = result.messages;
        const turn = c.messages[at];
        if (brief && turn?.role === "user" && turn.text === sent) {
          c.messages[at] = { role: "user", text };
        }
        const mine = c.task === handle;
        try {
          ended();
          c.last = { outcome: result.outcome, ...(result.error ? { error: result.error } : {}) };
          // Only the task's final reply is kept, not the text that came with its tool calls,
          // which most often restates the page it was reading.
          if (result.reply) c.stored.push({ kind: "agent", text: result.reply });
          summarize(c, result.outcome, generation);
          c.transcript.end(result);
          noticeEnd(c);
          closeTabs(mine);
        } finally {
          endRecording(mine);
        }
        changed();
        releaseHeld(c, result.outcome);
        return result;
      },
      (e) => {
        const mine = c.task === handle;
        try {
          ended();
          c.last = { outcome: "error", error: String(e?.message ?? e) };
          summarize(c, "error", generation);
          c.transcript.end(c.last);
          noticeEnd(c);
          closeTabs(mine);
        } finally {
          endRecording(mine);
        }
        changed();
        releaseHeld(c, "error");
        throw e;
      },
    );
    return { started: true };
  },

  /**
   * The text of the conversation's last task, for `r` (agent-chat-v2 Behaviour 14).
   */
  lastTask(id: number) {
    return lastTaskText(conversation(id).stored);
  },

  /**
   * The running task's result, once it ends; the last one when none runs.
   */
  done(id: number): Promise<TaskResult> {
    const c = conversation(id);
    if (!c.done) return Promise.reject(new Error("no task was sent"));
    return c.done;
  },

  /**
   * `s`, `:agent stop` (Behaviour 16): the request to the model is aborted, a question waiting
   * is withdrawn, no further step starts, and the conversation's grant ends.
   */
  stop(id: number) {
    const c = conversation(id);
    c.starting = false;
    if (c.task) c.stopped = true;
    // An agent CLI's connection closes first, before its process is signalled, so nothing it
    // sends after the stop reaches the browser (docs/specs/builtin-agent-cli.md C9).
    lazy.VimmaControl.revokeTickets(c.conn);
    c.task?.stop();
    for (const withdraw of [...(c.state.cancels?.values() ?? [])]) withdraw();
    AgentGate.withdraw(c.conn);
    AgentGate.endGrant(c.conn);
    // recorded-apis behaviour 51: the user's stop ends the task's recording at once, not when the
    // stopped task's last step finishes, since a new task may start before that. Only a running
    // task's: a conversation deleted while idle ends its recording as a connection does.
    if (c.task) endRecordingOf(c.conn, "task-ended");
    changed();
  },

  /**
   * A one-time ticket that lets an agent CLI's `vimma-ctl mcp` act as this conversation
   * (docs/specs/builtin-agent-cli.md C1, C3), until the conversation stops or is deleted.
   * @param label  the CLI's name, for the notice of a refused second connection
   */
  issueTicket(id: number, label: string): Promise<{ ticket: string; port: number }> {
    const c = conversation(id);
    return lazy.VimmaControl.issueTicket({ conn: c.conn, state: c.state, label });
  },

  /** `ctrl+b shift+a` with no question waiting: every running task stops (Behaviour 16). */
  stopAll() {
    for (const c of conversations.values()) if (isRunning(c)) this.stop(c.id);
  },

  /**
   * `d` (Behaviour 19): the conversation goes, with its file, its connection, its grant, its
   * claim on its tabs, and its container with those tabs, its cookies and its site data
   * (agent-chat-v2 Behaviour 40).
   * @returns  settled once its file and its container are removed
   */
  async delete(id: number): Promise<void> {
    const c = conversations.get(id);
    if (!c) return;
    drop(c);
    changed();
    // The file first, then the container (agent-chat-v2 V26): a crash between the two leaves a
    // container without its conversation, which the next start deletes.
    await AgentStore.remove(c.uid).catch((e) =>
      console.error("vimma agent: a conversation's file could not be removed", e?.name),
    );
    await deleteContainer(c.uid);
  },

  /**
   * `:agent forget all` (Behaviour 23): running tasks stop, and every conversation goes with
   * every file of the store, those it could not read included.
   */
  async forgetAll() {
    for (const c of [...conversations.values()]) drop(c);
    changed();
    await AgentStore.removeAll();
    // Every conversation's container goes too (agent-chat-v2 Behaviour 40), those of files it
    // could not read included: none of them has a stored conversation now.
    await AgentChat.cleanContainers();
  },

  /**
   * The conversations' containers whose conversation is neither stored nor in memory are
   * deleted, with their tabs and site data (agent-chat-v2 V26): at startup, and after
   * `:agent forget all`. A file the keyring cannot read still keeps its container.
   */
  async cleanContainers(): Promise<void> {
    try {
      const stored = await AgentStore.ids();
      // Read when the plan is made, after the workspaces are: a conversation that opened its
      // first tab meanwhile keeps its container.
      const keep = () => [...conversations.values()].map((c) => c.uid);
      await AgentTabOwners.cleanContainers({ stored, keep });
    } catch (e) {
      console.error("vimma agent: the conversations' containers could not be checked", e);
    }
  },

  /**
   * The stored conversations, read once (Behaviour 19-21): each starts with a clean context and
   * no grant. Settled when read, or when the store could not be read.
   */
  restore(): Promise<void> {
    restoring ??= (async () => {
      try {
        const known = new Set([...conversations.values()].map((c) => c.uid));
        for (const r of await AgentStore.loadAll()) {
          if (known.has(r.id)) continue;
          const stored = cutOff(r.entries);
          const c = make({
            provider: r.provider as AgentProviderConfig,
            title: r.title,
            uid: r.id,
            created: r.created,
            used: r.used,
            stored,
          });
          // The saved passwords' key is said again after a restart: lines are not stored.
          const key = AgentStore.storedWith(r.id);
          if (key) tellStored(c, key);
          // A task that was running at quit is named in the file too (agent-chat-v2 V15).
          if (stored !== r.entries) persist(c);
          tabsToOffer.set(c.id, []);
          // A profile from before the pref: its stored messages count as sent.
          if (!firstUse({ sentBefore: false, conversations: [stored] })) rememberSent();
        }
      } catch (e) {
        console.error("vimma agent: the stored conversations could not be read", e);
      }
      changed();
    })();
    return restoring;
  },

  /**
   * No task was sent yet in this profile, so an empty transcript shows the starter tasks
   * (agent-chat-v2 Behaviour 28, Since changed).
   */
  get firstUse() {
    return firstUse({
      sentBefore: Services.prefs.getBoolPref(SENT_PREF, false),
      conversations: [...conversations.values()].map((c) => c.stored),
    });
  },

  /** Whether the stored conversations were read, or are being read. */
  get restored() {
    return restoring !== null;
  },

  /**
   * What a restart does to the conversations in memory, which tests use to read the files
   * again: every one is dropped, its file kept.
   */
  reset() {
    for (const c of [...conversations.values()]) drop(c, true);
    restoring = null;
    chosen = null;
    changed();
  },

  /**
   * `keep_days` (Behaviour 20): conversations not used for that many days go, files and all.
   * A conversation's file is written whenever it is used, so its time is its last use.
   */
  async prune(): Promise<void> {
    // After a read under way, so a conversation whose file goes is not read back into memory.
    await restoring;
    const keepDays = config()?.keepDays ?? null;
    if (keepDays === null) return;
    const now = Date.now();
    let removed;
    try {
      removed = new Set(await AgentStore.prune((modified) => expired(modified, now, keepDays)));
    } catch (e) {
      console.error("vimma agent: keep_days could not run", e);
      return;
    }
    const running = new Set();
    for (const c of [...conversations.values()]) {
      if (!removed.has(c.uid)) continue;
      if (isRunning(c)) running.add(c.uid);
      else drop(c);
    }
    if (removed.size) changed();
    // Their containers go with them (agent-chat-v2 V26), read back or not; a running task keeps
    // its own until it ends and its conversation is written again.
    for (const uid of removed) if (!running.has(uid)) await deleteContainer(uid);
  },

  /**
   * Settled once every save under way is written or has failed, those that start meanwhile (a
   * task that ends while it waits) included.
   */
  async flush() {
    while (saves.size) await Promise.allSettled([...saves]);
  },

  /**
   * Makes `phase` wait for the saves under way (B15): a quit in the middle of one would lose the
   * conversation's last message. From then on a save waits for the keyring until `keyringMs`
   * after the phase began, no longer, and then uses the saved passwords' key; the phase waits
   * at most `waitMs`, so that a task still writing lines, or a keyring that answers just in time
   * to be asked again, never reaches AsyncShutdown's crash after 60 s.
   */
  blockShutdown(phase: AsyncShutdownClient, { keyringMs = 20_000, waitMs = 40_000 } = {}) {
    phase.addBlocker(
      "vimma: the agent's conversations are written",
      () => {
        AgentStore.quitBy(keyringMs);
        let timer: number | undefined;
        const late = new Promise<void>((resolve) => {
          timer = lazy.setTimeout(() => {
            console.error("vimma agent: a conversation's save was still under way at quit");
            resolve();
          }, waitMs);
        });
        return Promise.race([AgentChat.flush(), late]).finally(() => lazy.clearTimeout(timer));
      },
      { fetchState: () => ({ saves: saves.size }) },
    );
  },

  get(id: number) {
    return view(conversation(id));
  },

  /**
   * What the window draws of a conversation: its transcript, read only.
   */
  transcript(id: number): Readonly<Transcript> {
    return conversation(id).transcript;
  },

  /**
   * The model picker's choice (Behaviour 7): the conversation's next task goes to `provider`.
   * Refused while a task runs, so a task never changes where its page text goes.
   * @returns  why not
   */
  setProvider(id: number, provider: AgentProviderConfig): string | null {
    const c = conversation(id);
    if (isRunning(c)) return "a task is running; s stops it";
    const refused = providerRefusal(provider, config()?.localOnly ?? false);
    if (refused) return refused;
    c.provider = provider;
    c.cli = null;
    AgentCli.forgetReads(c.conn);
    AgentGate.relabel(c.conn, builtinLabel(c.title || "New conversation", provider));
    c.transcript.notice(`model: ${provider.name} · ${provider.model || provider.cli || ""}`);
    persist(c);
    changed();
    return null;
  },

  /** The model picked this session, which new conversations use; null: `[agent] default`. */
  get chosen() {
    return chosen;
  },

  /**
   * The picker's choice for new conversations until a restart (Behaviour 7).
   */
  choose(provider: AgentProviderConfig | null) {
    chosen = provider;
  },

  /**
   * Whether each local provider's server still lists its model, by providerKey (Behaviour 7):
   * asked only while the picker is open, and only of the providers' own endpoints.
   */
  async modelStates(providers: AgentProviderConfig[]): Promise<Map<string, ModelState>> {
    const states = await Promise.all(
      providers.map(
        async (p) =>
          [
            providerKey(p),
            // An agent CLI's model is its program, there or not (builtin-agent-cli C4).
            p.kind === "cli"
              ? await AgentCli.availability(p)
              : await localModelState(parentFetch, p, { timeout }),
          ] as const,
      ),
    );
    return new Map(states);
  },

  /**
   * Whether the next task must first say what leaves the machine (Behaviour 5): its provider
   * is off this machine and no y to it was given for this conversation and endpoint.
   */
  needsNotice(id: number) {
    const c = conversation(id);
    // An agent CLI is never local: Vimma cannot see where it sends (builtin-agent-cli C11).
    const local = c.provider.kind !== "cli" && isLocalEndpoint(c.provider.endpoint);
    return !local && c.confirmed !== noticeTarget(c.provider);
  },

  /**
   * `E`, `e`, `:agent export [reply]` (agent-export behaviours 1 to 5): the conversation as it
   * is stored, without a running task, or with `entry` (a transcript index) the final reply of
   * the task it belongs to, written to the download folder.
   * @returns  the notice
   */
  async exportFile(
    id: number,
    { entry }: { entry?: number } = {},
  ): Promise<{ text: string; error?: true }> {
    const c = conversation(id);
    const source = {
      title: c.title,
      model: `${c.provider.name} · ${c.provider.model || c.provider.cli || ""}`,
      first: c.created,
      last: c.used,
      // What the file of the store holds, cut to its newest entries as there, so an export
      // equals one after a restart.
      entries: fileOf(c).entries,
      running: isRunning(c),
    };
    return exportConversation(
      source,
      entry === undefined ? undefined : taskOfEntry(c.transcript.entries, entry),
    );
  },

  /**
   * `C`, `:agent clear` (Behaviour 22): the model is sent only the messages, replies and task
   * summaries from now on, not the pages read before, as a reopened conversation is. Refused
   * while a task runs.
   * @returns  why not
   */
  clear(id: number): string | null {
    const c = conversation(id);
    if (isRunning(c)) return "a task is running; s stops it";
    c.messages = modelMessages(c.stored);
    forgetListedSites(c.conn);
    AgentCli.forgetReads(c.conn);
    c.transcript.notice("context cleared: earlier page reads are no longer sent to the model");
    changed();
    return null;
  },

  /**
   * A y to Behaviour 5's notice: this conversation may send to the endpoint it named, or to
   * the agent CLI it named (`cli:<id>`, core noticeTarget).
   * @param target  as the notice named it
   */
  confirm(id: number, target: string) {
    const c = conversation(id);
    // Only for what the notice named: a provider changed while it was open is not.
    if (target === noticeTarget(c.provider)) c.confirmed = target;
  },

  /**
   * A tab moved to the agent workspace for this conversation (Behaviour 17): it is the
   * conversation's from now on, and the transcript says so.
   * @param tab  the tab in the agent workspace
   * @param title  as the transcript names it
   * @param line  the transcript's line, for a tab the user opened (agent-chat-v2 B33)
   */
  give(id: number, tab: MozTabbrowserTab, title: string, line = `you gave tab "${title}"`) {
    const c = conversation(id);
    AgentTabOwners.give(tab, c.conn);
    // docs/specs/agent-task-sites.md T2: a tab the user gives is on a site of the task.
    noteUserSite(c.conn, siteOfUrl(tab.linkedBrowser?.currentURI?.spec ?? ""));
    c.transcript.notice(line);
    changed();
  },

  /**
   * How many restored tabs to offer conversation `id` (agent-chat-v2 Behaviour 20): the first
   * time it is opened after a restart, those in the agent workspace that carry its stored id and
   * belong to no conversation; 0 otherwise. With none yet it stays offered for a later open,
   * since a session restored by hand brings its tabs after the window may have opened.
   */
  tabsToOffer(id: number) {
    const c = conversations.get(id);
    if (!c || !tabsToOffer.has(id)) return 0;
    const tabs = AgentTabOwners.marked(c.uid);
    tabsToOffer.set(
      id,
      tabs.map((t) => new WeakRef(t)),
    );
    return tabs.length;
  },

  /**
   * The answer to that offer, which is not asked again: `y` makes the tabs that still qualify the
   * conversation's (V12), anything else leaves them owned by none and removes their mark.
   */
  takeTabs(id: number, yes: boolean) {
    const c = conversations.get(id);
    const asked = tabsToOffer.get(id);
    if (!c || !asked) return;
    tabsToOffer.delete(id);
    if (!yes) {
      AgentTabOwners.unmark(c.uid);
      return;
    }
    // Those counted in the question that still qualify: still in the agent workspace, owned by
    // none and carrying the conversation's id.
    const still = new Set(AgentTabOwners.marked(c.uid));
    for (const tab of asked.map((r) => r.deref())) {
      if (tab && still.has(tab)) AgentChat.give(id, tab, transcriptTabTitle(tab.label));
    }
  },

  /**
   * `:agent release` (agent-chat-v2 Behaviour 18): conversation `id`'s tab goes to no one, and
   * the transcript says so. Returns why not, or null.
   * @param title  as the transcript names it
   */
  release(id: number, tab: MozTabbrowserTab, title: string) {
    const c = conversation(id);
    const refused = AgentChat.releaseRefusal(id, tab, title);
    if (refused) return refused;
    if (!AgentTabOwners.release(tab, c.conn)) return "that tab is no conversation's";
    c.transcript.notice(releasedNotice(title));
    changed();
    return null;
  },

  /**
   * Why `:agent release` of `tab` would be refused for conversation `id`, or null (Behaviour
   * 18); nothing changes, so that the host can reopen the tab first (Behaviour 39).
   */
  releaseRefusal(id: number, tab: MozTabbrowserTab, title: string) {
    const c = conversation(id);
    const conn = AgentTabOwners.ownerOf(tab);
    const owner = [...conversations.values()].find((o) => o.conn === conn);
    const o = { id, owner: owner?.id ?? null, ownerTitle: owner?.title ?? "", title };
    const ownerProvider = owner?.provider;
    // Until the task has ended, not only been stopped: a step already running finishes (B16).
    return releaseRefusal({ ...o, ownerProvider, running: c.task !== null || c.starting });
  },

  /**
   * Conversation `id`'s own container (agent-chat-v2 V22), made now if it has none: where `P`
   * reopens a tab and `gx` opens a link (Behaviours 36, 38).
   */
  container(id: number): number {
    return AgentTabOwners.container(conversation(id).conn);
  },

  /** The tab conversation `id`'s agent used last (Behaviour 17), or null. */
  lastTab(id: number) {
    return AgentTabOwners.lastTab(conversation(id).conn);
  },

  /**
   * The conversation that owns `tab`, or null.
   */
  ownerOf(tab: MozTabbrowserTab) {
    const conn = AgentTabOwners.ownerOf(tab);
    return [...conversations.values()].find((c) => c.conn === conn)?.id ?? null;
  },

  list() {
    return [...conversations.values()].map(view);
  },

  /** How many conversations run a task now. */
  get running() {
    return [...conversations.values()].filter(isRunning).length;
  },

  /**
   * Setup's probe of the local servers (Behaviour 2, 7): only on this machine, only while the
   * picker is open.
   * @param opts  `servers`: a test's own server; `extra`: the configured providers' local
   *   endpoints
   */
  probe(opts?: {
    servers?: { server: string; port: number }[];
    extra?: { server: string; endpoint: string }[];
  }) {
    return probeLocal(parentFetch, { ...opts, timeout });
  },

  /** The probe's servers as the picker lists them. */
  choices(found: Awaited<ReturnType<typeof probeLocal>>) {
    return modelChoices(found);
  },

  /**
   * A local model setup picked, with a context the tool definitions fit in (an Ollama model
   * gets a copy with `num_ctx` set).
   */
  prepareLocal(endpoint: string, model: string) {
    return prepareLocalModel(parentFetch, endpoint, model, { timeout });
  },

  /**
   * Where a local model setup picked runs, loaded once to ask (agent-speed Behaviour 7).
   */
  placeLocal(endpoint: string, model: string) {
    return ollamaPlacement(parentFetch, endpoint, model, { timeout });
  },

  addListener(listener: () => void) {
    listeners.add(listener);
  },

  removeListener(listener: () => void) {
    listeners.delete(listener);
  },
};

Services.obs.addObserver(onConfig, AGENT_CONFIG_TOPIC);
if (McpHost.agentConfig) onConfig();
try {
  // quit-application, not profileBeforeChange: the saved passwords' key, the fallback when the
  // keyring does not answer, is out of reach from profile-change-teardown, where LoginManager
  // drops its storage and `isLoggedIn` reads false (LoginManager.sys.mjs). The profile's folder,
  // IOUtils and OSKeyStore (which refuses from xpcom-will-shutdown, OSKeyStore.cpp) stay later.
  AgentChat.blockShutdown(lazy.AsyncShutdown.appShutdownConfirmed);
} catch (e) {
  // Loaded after the phase ended: no conversation was in memory to write.
  console.error("vimma agent: the conversations' saves are not awaited at quit", e);
}
// Once a start: containers a crash or a quit left without their conversation (V26).
AgentChat.cleanContainers();
