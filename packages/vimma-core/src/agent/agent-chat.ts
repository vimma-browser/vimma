/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's chat window, pure (docs/specs/builtin-agent.md B9, B19, Behaviour 6,
// 12-17, 34-35): the transcript, the header, the status bar's text, `:agent` and the window's
// keys in normal mode. The transcript is built from the model loop's task events (a reply, a
// call, its result) and the gate's events for the conversation (asked, answered, ran under the
// grant), never from a tool's own result format, so a step reads the same whatever the tool
// returns and page text never reaches it except as the gate's notice words name a tab or a
// button. Every value is plain text; the browser's ui/agent-chat.mts sets it as text.

import { closest } from "../keys/actions.ts";
import { asLines } from "../text/unsafe-chars.ts";
import { AGENT_GLYPH } from "./agent.ts";
import { budgetLimitText } from "./agent-budget.ts";
import { endHint } from "./agent-end.ts";
import { CLIS, cliNotice, cliWhere, ownToolsText } from "./agent-cli.ts";
import {
  checkpointText,
  isCheckpoint,
  moreAnswerText,
  refusedCall,
  stepText,
} from "./agent-prompt.ts";
import { LOCAL_SERVERS } from "./agent-setup.ts";
import { formatConfigError } from "../config/config.ts";
import type { TaskEvent } from "./agent-loop.ts";
import type { Exceeded } from "./agent-budget.ts";
import type { ToolCall } from "./agent-providers.ts";
import type { ConfigError } from "../config/config.ts";

/**
 * `outcome`: a step's or a checkpoint's, as it changes; `warn`: an end the user should read;
 * `detail`: more than the line says (a run's tool list, an own tool's whole input), shown with
 * Enter in normal mode (#1696); `own`: a step an agent CLI took with a tool of its own, never in
 * the browser, `id` its call's id in the CLI's stream; `hint`: how to go on, under an end line
 * (agent-chat-v2 B12).
 */
export type Entry = {
  kind: "user" | "agent" | "step" | "checkpoint" | "notice" | "end" | "own" | "hint";
  text: string;
  outcome?: string;
  warn?: boolean;
  id?: string;
  detail?: string;
  /** A step that ran without a question: kept, but drawn only in the task's live line. */
  quiet?: boolean;
  /**
   * The sections of the guide the task read, on its reply or, without one, on a line of their
   * own (docs/specs/agent-help.md behaviour 24): written from the record of the calls, never
   * from the reply, so their addresses are Vimma's.
   */
  sources?: GuideSource[];
};
/** A section of the guide a `vimma_help` call read: its title and its address in the page. */
export type GuideSource = { title: string; url: string };
/**
 * One of AgentGate's events about this conversation's connection; `allowed`: an API write a
 * standing allowance covered, with its notice's `text` (agent-apis behaviour 42).
 */
export type ConvGateEvent = {
  kind: "asked" | "ran" | "timeout" | "answered" | "allowed";
  tool: string;
  what: Record<string, unknown>;
  answer?: string;
  text?: string;
};
/**
 * `cost`: what an agent CLI reported as its own estimate of the task's cost; `by: "you"`: an
 * agent CLI's run the user stopped; the rest, agent-end.ts's.
 */
export type TaskEnd = {
  outcome: string;
  after?: ToolCall | null;
  exceeded?: Exceeded;
  error?: string;
  cost?: { usd: number; cli: string };
  by?: string;
  status?: number;
  waited?: boolean;
  login?: string;
};
/** `cli` and after: an agent CLI's task (agent-budget.ts). */
export type BudgetStatus = {
  steps: number;
  /** Null: no step limit. */
  maxSteps: number | null;
  tokens: number;
  estimated: boolean;
  cost: number | null;
  cli?: string;
  tokensReported?: boolean;
  reportedCost?: number | null;
  minutes?: number;
};
export type HeaderProvider = {
  name: string;
  kind: string;
  endpoint: string;
  model: string;
  cli?: string;
};
type EntryView = {
  label: string | null;
  lines: string[];
  indent: boolean;
  tone: "normal" | "dim" | "warn";
};

/** The label above the agent's replies (B19): a reply never starts at the window's edge. */
export const AGENT_LABEL = "agent";
export const USER_LABEL = "you";
/** Marks an agent CLI's own tool step, which a step in the browser (`·`) never has. */
export const OWN_TOOL_GLYPH = "◆";

/**
 * The user's or the model's text as the window shows it: line breaks and tabs kept, `\r\n`,
 * U+2028 and U+2029 as a line break, every other control and bidi character removed, since a bidi
 * control could make a line of the model's read in another order than it is stored (security
 * M42; text/unsafe-chars.ts asLines).
 */
export function chatText(text: unknown) {
  return asLines(String(text ?? "").replace(/\r\n?/g, "\n"));
}

/** What the gate's answers make of a step (Behaviour 12). */
const ANSWERS: Readonly<Record<string, string>> = Object.freeze({
  once: "asked → yes",
  grant: "asked → yes, granted",
  // docs/specs/agent-task-sites.md T5: `y` on an open of a site new to the task, which also
  // adds the site (its notice says so).
  here: "asked → yes",
  deny: "denied",
  mute: "denied (muted)",
});

/** What the gate's answer makes of a step; none is "denied". */
// Stryker disable next-line StringLiteral: no answer is named "Stryker was here!" either
const answerText = (answer: string | undefined) => ANSWERS[answer ?? ""] ?? "denied";

/**
 * The start of the line that lists the sections a task read (docs/specs/agent-help.md behaviour
 * 24), under its reply: it names gx, so that the section is one key away whatever the model
 * wrote.
 */
export const SOURCES_HEAD = "in the guide, gx opens it: ";

/** The line that lists the sections a task read, under its reply. */
export const sourcesLine = (sources: readonly GuideSource[]) =>
  `${SOURCES_HEAD}${sources.map((s) => s.title).join(" · ")}`;

/** Columns a tool's name keeps in a step's line. */
const NAME_COLUMNS = 40;

/**
 * A tool's name as the model sent it, on one line and cut (security.md M42): a made-up name with
 * line breaks would otherwise draw lines at the window's edge, where Vimma's own start.
 */
const toolName = (name: unknown) => {
  const one = chatText(name).replace(/\s+/g, " ").trim();
  const chars = [...one];
  return chars.length > NAME_COLUMNS ? `${chars.slice(0, NAME_COLUMNS).join("")}…` : one;
};

export class Transcript {
  /**
   * Every entry, the quiet steps included: the end line and the task's summary read the steps
   * (Behaviour 16; agent-store.ts stoppedAtCheckpoint), the window only `entries`.
   */
  declare log: Entry[];
  /** The step running now: the gate's events while it runs are about it. */
  declare step: Entry | null;
  /** Every change raises it, so a window redraws only when it moved. */
  declare version: number;
  /** The line of a wait for the provider, until the turn is answered. */
  declare wait: Entry | null;
  /**
   * The running task's live line, `working · 12 steps`, until a reply or the end replaces it
   * (Behaviour 12, since changed); never kept in `log`.
   */
  declare progress: Entry | null;
  /** The running task's steps so far, for its live line. */
  declare taskSteps: number;
  /** The sections of the guide the running task read, each once, in the order read. */
  declare read: GuideSource[];
  /** The running task's last reply, which its source line goes under. */
  declare reply: Entry | null;

  constructor() {
    this.log = [];
    this.step = null;
    this.version = 0;
    this.wait = null;
    this.progress = null;
    this.taskSteps = 0;
    this.read = [];
    this.reply = null;
  }

  /**
   * What the window draws: the conversation and its questions, then the live line. A step that
   * ran without a question has no line, because a line per step buried the replies and the
   * questions; `:mcp log` lists each one.
   */
  get entries(): Entry[] {
    const shown = this.log.filter((e) => !e.quiet);
    return this.progress ? [...shown, this.progress] : shown;
  }

  /** The wait's line leaves when the turn is answered or the task ends (agent-chat-v2 B10). */
  dropWait() {
    if (!this.wait) return;
    this.log.splice(this.log.indexOf(this.wait), 1);
    this.wait = null;
    this.version++;
  }

  push(entry: Entry) {
    this.log.push(entry);
    this.version++;
    return entry;
  }

  /** A step with no line of its own, counted on the task's live line. */
  quietStep(text: string, outcome: string) {
    this.taskSteps++;
    this.progress ??= { kind: "step", text: "" };
    this.progress.text = `working · ${stepsText({ steps: this.taskSteps, maxSteps: null })}`;
    return this.push({ kind: "step", text, outcome, quiet: true });
  }

  /** The live line leaves: a reply or the task's end takes its place. */
  dropProgress() {
    if (!this.progress) return;
    this.progress = null;
    this.version++;
  }

  /**
   * A message the user sent; `during`: while a task ran (Behaviour 15); `after`: while an
   * agent CLI without a live input ran, so it waits for a run of its own (builtin-agent-cli
   * Behaviour 10).
   */
  user(
    text: string,
    { during = false, after = false }: { during?: boolean; after?: boolean } = {},
  ) {
    const mark = after
      ? " (sent after the running task)"
      : during
        ? " (added during the task)"
        : "";
    // A reply before the user's message is not the one a source line goes under.
    this.reply = null;
    this.push({ kind: "user", text: chatText(text) + mark });
  }

  /**
   * A notice of Vimma's: a grant made or ended, a page given (Behaviour 12, 17); `detail` shows
   * with Enter.
   */
  notice(text: string, detail = "") {
    this.push({
      kind: "notice",
      text: chatText(text),
      ...(detail ? { detail: chatText(detail) } : {}),
    });
  }

  /**
   * A step an agent CLI took with a tool of its own, as its stream reported it
   * (docs/specs/builtin-agent-cli.md Behaviour 9): Vimma shows it and neither approves nor
   * refuses it. `text`: agent-cli.ts's ownToolText; `detail`: ownToolDetail's, shown with Enter.
   */
  ownTool(id: string, text: string, detail = "") {
    this.push({
      kind: "own",
      id,
      text: chatText(text).replace(/\s+/g, " "),
      ...(detail ? { detail: chatText(detail) } : {}),
    });
  }

  /** The CLI's own settings refused that step; `allow`: agent-cli.ts's claudeAllowText (#1728). */
  ownToolRefused(id: string, allow: string | null = null) {
    const entry = [...this.log].reverse().find((e) => e.kind === "own" && e.id === id);
    if (!entry) return;
    entry.outcome = `refused by its settings${allow ? `; to allow it, ${chatText(allow)}` : ""}`;
    this.version++;
  }

  /**
   * The running step was a `vimma_help` call that read `section` (docs/specs/agent-help.md
   * behaviour 24): its line names the section and shows though no question was asked, and the
   * section joins the task's source line.
   */
  guideRead(section: GuideSource) {
    const title = chatText(section.title).replace(/\s+/g, " ").trim();
    if (this.step) {
      this.step.text = `guide: ${title}`;
      delete this.step.quiet;
    }
    if (!this.read.some((r) => r.url === section.url)) {
      this.read.push({ title, url: section.url });
    }
    this.version++;
  }

  /**
   * Vimma read `section` for the user's question before the task's first request
   * (docs/specs/agent-help.md behaviour 30): a done step line, and the section joins the task's
   * source line.
   */
  guideBrief(section: GuideSource) {
    const title = chatText(section.title).replace(/\s+/g, " ").trim();
    this.push({ kind: "step", text: `guide: ${title}`, outcome: "done" });
    if (!this.read.some((r) => r.url === section.url)) {
      this.read.push({ title, url: section.url });
    }
  }

  /** The running step waits out a used-up rate before it runs again (agent-speed S7). */
  rateWait(ms: number) {
    if (!this.step) return;
    this.step.outcome = `waiting ${Math.ceil(ms / 1000)} s (rate limit)`;
    if (this.progress) this.progress.outcome = this.step.outcome;
    this.version++;
  }

  /** One of the loop's events. */
  task(e: TaskEvent) {
    // `usage` shows in the header and the status bar; `steer` was shown when it was sent.
    if (e.type === "waiting") {
      const text = `waiting ${e.seconds} s (${e.reason})`;
      if (this.wait) {
        this.wait.text = text;
        this.version++;
      } else this.wait = this.push({ kind: "step", text });
      return;
    }
    this.dropWait();
    switch (e.type) {
      case "reply":
        this.dropProgress();
        this.reply = this.push({ kind: "agent", text: chatText(e.text) });
        return;
      case "call":
        this.step = this.quietStep(toolName(e.call.name), "…");
        return;
      case "refused":
        // The model's own mistake, told to it; a repeat that ends the task has its end line.
        this.quietStep(toolName(e.call.name), `refused: ${chatText(e.reason)}`);
        return;
      case "result": {
        const step = this.step;
        this.step = null;
        // The step's own change below raises the version.
        if (this.progress) delete this.progress.outcome;
        if (!step) return;
        // The gate's outcome stays; a step it never asked about either ran or was refused by
        // the agent commands (a tab that is not the conversation's, arguments out of range).
        if (
          step.outcome === "…" ||
          step.outcome === "asking you" ||
          // Stryker disable next-line OptionalChaining: a running step always has an outcome
          step.outcome?.endsWith("(rate limit)")
        ) {
          step.outcome = e.result.isError ? "refused" : "done";
        } else if (step.outcome === "waiting for you") {
          // A checkpoint has no timeout (agent-chat-v2 V1): its call returns unanswered only
          // when a stop withdrew it.
          step.outcome = "withdrawn";
        }
        this.version++;
        return;
      }
      case "server-error":
        this.notice(`the model server failed (${e.error}); it is asked again`);
    }
  }

  /** One of the gate's events for this conversation, while a step runs. */
  gate(e: ConvGateEvent) {
    const step = this.step;
    if (!step) return;
    // A step run under the grant after a checkpoint of the same call (a link `vimma_keys`
    // followed after its payment question, mcp-drive D14) leaves the answered checkpoint's line:
    // it is the one that says what the user allowed.
    if (e.kind === "ran" && step.kind === "checkpoint") return;
    // A question, and how it was answered, is what the user needs to see of a step.
    if (e.kind === "asked" || e.kind === "answered" || e.kind === "timeout") delete step.quiet;
    // docs/specs/recorded-apis.md behaviour 24: while M1's question waits, a call Vimma will
    // refuse reads as the call asked for; its reason shows once the user answered.
    const { refused, ...unrefused } = e.what ?? {};
    const asked = {
      tool: e.tool,
      label: null,
      what: e.kind === "asked" && refused !== undefined ? unrefused : (e.what ?? {}),
    };
    // docs/specs/agent-apis.md behaviour 42: a write a standing allowance covered ran without a
    // question; its line says so in its notice's words.
    if (e.kind === "allowed") {
      step.text = stepText(asked);
      step.outcome = chatText(e.text ?? "");
      this.version++;
      return;
    }
    // A form the grant covers (mcp-consequence K1, K5) has a checkpoint's shape but runs with
    // no question: its line is a step's, run under the grant, so that neither the transcript
    // nor the task's summary says the user refused it (#1783).
    if (e.kind !== "ran" && isCheckpoint(asked)) {
      step.kind = "checkpoint";
      step.text = checkpointText(asked);
      step.outcome =
        e.kind === "asked"
          ? "waiting for you"
          : e.kind === "timeout"
            ? "→ no answer, stopped"
            : // `more`: `m` on an API write, a yes that says what else it allows
              // (agent-apis behaviour 42).
              e.answer === "more"
              ? moreAnswerText(asked)
              : // `here`: `a` on a form checkpoint, which allows it (mcp-consequence K5).
                e.answer === "once" || e.answer === "grant" || e.answer === "here"
                ? "→ you said yes"
                : "→ you said no";
    } else {
      step.text = stepText(asked);
      step.outcome =
        e.kind === "asked"
          ? "asking you"
          : // docs/specs/recorded-apis.md behaviour 24: a call refused before anything was sent
            // ran nothing; its text says why.
            e.kind === "ran" && refusedCall(asked)
            ? ""
            : e.kind === "ran"
              ? "ran under grant"
              : e.kind === "timeout"
                ? "denied (no answer)"
                : answerText(e.answer);
    }
    this.version++;
  }

  /**
   * One of the gate's events for an agent CLI's conversation (docs/specs/builtin-agent-cli.md
   * C8): there is no loop's call to hang it on, so a question or a step run under the grant
   * starts a step of its own, and an answer or a timeout ends the one asked.
   */
  cliGate(e: ConvGateEvent) {
    // gate() gives the step its outcome, and does nothing without a step.
    if (e.kind === "asked" || e.kind === "ran" || e.kind === "allowed") {
      this.step = this.quietStep(toolName(e.tool), "…");
    }
    this.gate(e);
    if (e.kind !== "asked") this.step = null;
  }

  /** The task ended (Behaviour 16, 34). */
  end(result: TaskEnd) {
    this.dropWait();
    this.dropProgress();
    this.taskSteps = 0;
    // docs/specs/agent-help.md behaviour 24: the sections the task read, under its reply, or on
    // a line of their own when it ended without one.
    if (this.read.length) {
      const sources = this.read;
      if (this.reply) this.reply.sources = sources;
      else this.push({ kind: "notice", text: sourcesLine(sources), sources });
    }
    this.read = [];
    this.reply = null;
    const running = this.step;
    this.step = null;
    // A checkpoint still waiting is withdrawn by the end too (agent-chat-v2 Behaviour 2).
    if (
      running &&
      (running.outcome === "…" ||
        running.outcome === "asking you" ||
        running.outcome === "waiting for you" ||
        // Stryker disable next-line OptionalChaining: a running step always has an outcome
        running.outcome?.endsWith("(rate limit)"))
    ) {
      running.outcome = "withdrawn";
    }
    // docs/specs/builtin-agent-cli.md Behaviour 15: kept on the end line, which stays after the
    // status bar clears, and named as the CLI's estimate, since it is not a bill.
    const cost = result.cost
      ? ` · ≈ $${result.cost.usd.toFixed(2)} (${chatText(result.cost.cli)} estimate)`
      : "";
    if (result.outcome === "done") {
      this.push({ kind: "end", text: `done${cost}` });
    } else if (result.outcome === "stopped") {
      const last = result.after
        ? [...this.log].reverse().find((e) => e.kind === "step" || e.kind === "checkpoint")
        : null;
      const stopped = result.by === "you" ? "stopped by you" : "stopped";
      this.push({
        kind: "end",
        text: `${last ? `stopped after "${last.text}"` : stopped}${cost}`,
      });
    } else if (result.outcome === "budget" && result.exceeded) {
      this.push({ kind: "end", text: budgetLimitText(result.exceeded) + cost, warn: true });
    } else {
      const error = chatText(result.error ?? "the task failed");
      this.push({
        kind: "end",
        text: (error.startsWith("stopped") ? error : `stopped: ${error}`) + cost,
        warn: true,
      });
    }
    const hint = endHint(result);
    if (hint) this.push({ kind: "hint", text: hint });
  }
}

/**
 * How the window draws one entry: the user's messages and the agent's replies under a label,
 * indented, so that no line of the model's starts at the window's edge where Vimma's own lines
 * do (B19); a step on one line after `·`, dimmed; a checkpoint in the warning colour. An entry
 * with a detail carries it, for Enter to show.
 */
export function entryView(entry: Entry): EntryView & { detail?: string } {
  const view = viewOf(entry);
  return entry.detail ? { ...view, detail: entry.detail } : view;
}

function viewOf(entry: Entry): EntryView {
  if (entry.kind === "user" || entry.kind === "agent") {
    return {
      label: entry.kind === "agent" ? AGENT_LABEL : USER_LABEL,
      lines: entry.text.split("\n"),
      indent: true,
      tone: "normal",
    };
  }
  if (entry.kind === "checkpoint") {
    return {
      label: null,
      lines: [`${entry.text} ${entry.outcome ?? ""}`.trimEnd()],
      indent: false,
      tone: "warn",
    };
  }
  if (entry.kind === "step") {
    return {
      label: null,
      lines: [`· ${entry.text}${entry.outcome ? ` — ${entry.outcome}` : ""}`],
      indent: false,
      tone: "dim",
    };
  }
  if (entry.kind === "own") {
    return {
      label: null,
      lines: [`${OWN_TOOL_GLYPH} ${entry.text}${entry.outcome ? ` — ${entry.outcome}` : ""}`],
      indent: false,
      tone: "dim",
    };
  }
  return { label: null, lines: [entry.text], indent: false, tone: entry.warn ? "warn" : "dim" };
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);
const PROBED_PORTS = new Set(LOCAL_SERVERS.map((s) => String(s.port)));

function parse(endpoint: string): URL | null {
  let url: URL | null = null;
  try {
    url = new URL(endpoint);
  } catch {
    // not a URL: null
  }
  return url;
}

/**
 * Whether requests to `endpoint` stay on this machine as far as Vimma can see: a loopback
 * address (a local server may still forward them, which the header says).
 */
export function isLocalEndpoint(endpoint: string) {
  const url = parse(endpoint);
  return !!url && LOOPBACK.has(url.hostname);
}

/**
 * Whether a provider's requests need an API key: Anthropic's always, an OpenAI-compatible
 * endpoint off this machine (a local server takes none).
 * An agent CLI keeps its own login (docs/specs/builtin-agent-cli.md Summary).
 */
export const needsKey = (p: { kind: string; endpoint: string }) =>
  p.kind !== "cli" && (p.kind === "anthropic" || !isLocalEndpoint(p.endpoint));

/** A supported agent CLI's entry by its id, or null. */
// Stryker disable next-line StringLiteral: no CLI is named "Stryker was here!" either
const cliEntry = (id: string | undefined) => CLIS[id ?? ""] ?? null;

const cliOf = (p: { kind: string; cli?: string }) => (p.kind === "cli" ? cliEntry(p.cli) : null);

/**
 * What a y to the notice before the first task covers: the endpoint, or for an agent CLI the
 * CLI itself, which decides where its requests go.
 */
export const noticeTarget = (p: { kind: string; endpoint: string; cli?: string }) =>
  p.kind === "cli" ? `cli:${p.cli ?? ""}` : p.endpoint;

/** The notice before a conversation's first task (Behaviour 5; builtin-agent-cli Behaviour 4). */
export function sendNotice(p: { kind: string; endpoint: string; cli?: string }) {
  const cli = cliOf(p);
  return cli ? cliNotice(cli) : externalNotice(p);
}

/** Where a provider's data goes, as the header and the picker say it. */
export function providerWhere(p: { kind: string; endpoint: string; cli?: string }) {
  const cli = cliOf(p);
  return cli ? cliWhere(cli) : whereDataGoes(p.endpoint);
}

/** Who runs an API, for the hosts Vimma knows; another host is named by its address only. */
const VENDORS = Object.freeze({ "api.anthropic.com": "Anthropic" });

/**
 * What the window asks before a conversation's first task to a provider off this machine
 * (Behaviour 5), with `y` and `n`.
 */
export function externalNotice(provider: { kind: string; endpoint: string }) {
  const host = parse(provider.endpoint)?.host ?? chatText(provider.endpoint);
  const vendor = Object.hasOwn(VENDORS, host) ? (VENDORS as Record<string, string>)[host] : "";
  return (
    "Page text the agent reads, field values it sees, screenshots and your messages are sent " +
    `to ${host}${vendor ? ` (${vendor})` : ""}. y send · n cancel`
  );
}

/**
 * Where the provider's requests go, as the header says it: a probed local server's model stays
 * on this machine; another local address is named, since Vimma cannot see whether that server
 * forwards to a hosted model; a hosted endpoint receives page text.
 */
export function whereDataGoes(endpoint: string) {
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return "no endpoint";
  }
  if (!LOOPBACK.has(url.hostname)) return `page text sent to ${url.host}`;
  if (url.hostname === "127.0.0.1" && PROBED_PORTS.has(url.port)) return "stays on this machine";
  return `local endpoint ${url.host}`;
}

/**
 * Why no model is set up when config.toml was refused (Behaviour 6): a file with errors applies
 * none of its tables, `[agent]` included, so the setup hint would mislead. The `[agent]` error
 * when there is one, else the file's first, with the count as the status bar gives it. Null when
 * the file was applied.
 */
export function noModelReason(errors: readonly ConfigError[], file: string): string | null {
  const first = errors.find((e) => /^agent(?:$|[.[])/.test(e.path)) ?? errors[0];
  if (!first) return null;
  // An error from an imported file names that file, as the status bar does (config-imports B20).
  const text = formatConfigError(first, first.file ?? file);
  return errors.length > 1 ? `${errors.length} errors: ${text}` : text;
}

/**
 * The notice when an action needs a model and there is none (`:agent`, `n`, `P`, Enter);
 * `refused`: noModelReason's text.
 */
export function noModelNotice(refused: string | null) {
  return refused
    ? `agent: no model: ${refused}`
    : "agent: no model is set up; add one under [agent] in config.toml";
}

/**
 * The window's body with no model: the refused file's error and how it comes into force, or
 * the setup steps when the file was applied. `refused`: noModelReason's text; `file`: the file it
 * is about.
 */
export function noModelLines(refused: string | null, file: string): string[] {
  if (!refused) {
    return [
      "No model is set up for the built-in agent.",
      "Add a provider under [agent] in config.toml, or press Esc, then m to look for a " +
        "local model server (Ollama, LM Studio, llama.cpp) on this machine.",
    ];
  }
  return [
    `No model: ${file} has errors, so none of it applies, [agent] included.`,
    refused,
    "Fix it and save the file, then press Esc, then n for a new conversation.",
  ];
}

type HeaderState = {
  provider: HeaderProvider | null;
  granted: boolean;
  asking?: boolean;
  localOnly?: boolean;
  budget?: BudgetStatus | null;
  refused?: string | null;
  cli?: { model: string; tools: string[] | null } | null;
};

/**
 * The window's two header lines (Behaviour 6): the provider, the model and where data goes;
 * where the agent works, its grant and, while a task runs, its steps. `asking`: the latest task
 * was sent with ctrl+Enter. Without a grant or such a task the approval is left unsaid, because
 * the next task sent with Enter is itself the grant (Behaviour 24). `refused`: noModelReason's
 * text, shown in place of the setup hint; `cli`: what an agent CLI reported when its last run
 * started.
 */
export function chatHeader({
  provider,
  granted,
  asking = false,
  localOnly = false,
  budget = null,
  refused = null,
  cli = null,
}: HeaderState): [string, string] {
  const approval = granted ? ["granted"] : asking ? ["asks every step"] : [];
  const info = provider?.kind === "cli" ? cliEntry(provider.cli) : null;
  if (provider && info) {
    // docs/specs/builtin-agent-cli.md Behaviour 5: the CLI, the model it reported (else the
    // one the provider names), and that the CLI decides where data goes; then its own tools.
    const model = chatText(cli?.model || provider.model);
    return [
      [info.id, ...(model ? [model] : []), cliWhere(info)].join(" · "),
      [
        "works in: agent workspace",
        ...approval,
        ...(budget ? [stepsText(budget, " steps")] : []),
        `its own tools: ${ownToolsText(cli ? cli.tools : null)}`,
      ].join(" · "),
    ];
  }
  const first = provider
    ? `${chatText(provider.name)} · ${chatText(provider.model)} · ${whereDataGoes(provider.endpoint)}`
    : refused
      ? `no model: ${chatText(refused)}`
      : "no model set up";
  const second = [
    "works in: agent workspace",
    ...approval,
    ...(budget ? [stepsText(budget, " steps")] : []),
  ].join(" · ");
  return [localOnly ? `${first} · local only` : first, second];
}

/**
 * A task's steps against its limit, `14/60` (then `suffix`), or with no limit `14 steps`.
 */
export function stepsText(b: { steps: number; maxSteps: number | null }, suffix = ""): string {
  if (b.maxSteps === null) return `${b.steps} ${b.steps === 1 ? "step" : "steps"}`;
  return `${b.steps}/${b.maxSteps}${suffix}`;
}

function tokens(n: number) {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  // Below 1e27 tokens, where toFixed turns to exponents, it writes one dot, so ".0" ends it.
  // Stryker disable next-line Regex: the `/\.0/` case, as above
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

/**
 * The status bar's text for the running tasks (Behaviour 35): one task's steps, tokens (`~` an
 * estimate) and cost when prices are set; several, how many. Null with none.
 */
export function builtinStatus(running: BudgetStatus[]) {
  if (!running.length) return null;
  if (running.length > 1) return `${AGENT_GLYPH} ${running.length} agents`;
  const b = running[0]!;
  if (b.cli) {
    // docs/specs/builtin-agent-cli.md Behaviour 15, C13: the CLI's own estimate, named as such;
    // with no report, steps and time.
    if (!b.tokensReported) return `${AGENT_GLYPH} built-in ${stepsText(b)} · ${b.minutes} min`;
    const estimate =
      typeof b.reportedCost === "number"
        ? ` · ≈ $${b.reportedCost.toFixed(2)} (${chatText(b.cli)})`
        : "";
    return `${AGENT_GLYPH} built-in ${stepsText(b)} · ${tokens(b.tokens)} tok${estimate}`;
  }
  const cost = b.cost === null ? "" : ` · ${b.cost.toFixed(2)}`;
  return `${AGENT_GLYPH} built-in ${stepsText(b)} · ${b.estimated ? "~" : ""}${tokens(
    b.tokens,
  )} tok${cost}`;
}

const WORDS = Object.freeze([
  "stop",
  "new",
  "model",
  "list",
  "clear",
  "give",
  "tab",
  "release",
  "forget all",
  "export",
  "export reply",
]);

type AgentCommand =
  | {
      kind:
        | "open"
        | "stop"
        | "new"
        | "model"
        | "list"
        | "clear"
        | "give"
        | "tab"
        | "release"
        | "forget"
        | "export"
        | "export-reply";
    }
  | { kind: "refuse"; text: string };

/**
 * `:agent [stop | new | model | list | clear | give | tab | release | forget all | export |
 * export reply]` (Behaviour 14; agent-chat-v2 Behaviours 17-18; agent-export behaviour 1);
 * without a word it opens the window.
 */
export function parseAgentCommand(text: string | undefined): AgentCommand {
  // trim() and \s know the same white space, so no word is empty unless the text is.
  const words = (text ?? "").trim().toLowerCase().split(/\s+/).join(" ");
  if (!words) return { kind: "open" };
  if (words === "forget all") return { kind: "forget" };
  if (words === "export reply") return { kind: "export-reply" };
  if (WORDS.includes(words)) {
    const kind = words as
      "stop" | "new" | "model" | "list" | "clear" | "give" | "tab" | "release" | "export";
    return { kind };
  }
  const refusal = `:agent takes ${WORDS.map((w) => `"${w}"`).join(", ")} or nothing`;
  const near = closest(words, [...WORDS]);
  return { kind: "refuse", text: near ? `${refusal}: did you mean "${near}"?` : refusal };
}

/** The window's keys in normal mode (Behaviour 14): fixed, as a picker's are. */
const NORMAL = Object.freeze({
  j: "down",
  k: "up",
  "ctrl+d": "half-down",
  "ctrl+u": "half-up",
  G: "bottom",
  "shift+g": "bottom",
  i: "insert",
  a: "insert",
  s: "stop",
  m: "model",
  n: "new",
  c: "list",
  C: "clear",
  "shift+c": "clear",
  P: "give",
  "shift+p": "give",
  y: "yank",
  // agent-chat-v2 Behaviours 30, 32: find, and the task's final reply.
  "/": "find",
  Y: "yank-reply",
  "shift+y": "yank-reply",
  // agent-export behaviour 1: e the selected entry's task's reply, E the conversation, as y and
  // Y copy (decision 3).
  e: "export-reply",
  E: "export",
  "shift+e": "export",
  q: "close",
  // #1696: the selected entry's detail; Enter opens a list's row too, and the window's keys are
  // its own, so no key of the keymap changes.
  enter: "detail",
  // agent-chat-v2 Behaviour 14: the last task back in the input, not sent (V6).
  r: "recall",
});

/** While a find is active (agent-chat-v2 Behaviour 30, V18): `n` is "new" again after it. */
const FINDING = Object.freeze({
  n: "find-next",
  N: "find-previous",
  "shift+n": "find-previous",
  esc: "find-end",
});

type ChatKeyResult =
  { kind: "do"; what: string } | { kind: "pending"; pending: string } | { kind: "none" };

/**
 * What a key does in the window's normal mode; `g` waits for a second key: `gg` goes to the
 * top, `gt` to the conversation's tab (agent-chat-v2 Behaviour 17), `gx` follows a reply's link
 * (Behaviour 33). `pending`: `g` after a first g, else ""; `key`: core formatKey's; `finding`: a
 * find is active.
 */
export function chatKey(
  pending: string,
  key: string,
  { finding = false }: { finding?: boolean } = {},
): ChatKeyResult {
  if (pending === "g") {
    if (key === "g") return { kind: "do", what: "top" };
    if (key === "t") return { kind: "do", what: "tab" };
    return key === "x" ? { kind: "do", what: "link" } : { kind: "none" };
  }
  if (key === "g") return { kind: "pending", pending: "g" };
  const table = finding && Object.hasOwn(FINDING, key) ? FINDING : NORMAL;
  // Own keys only: "toString" is no key of the window.
  const what = Object.hasOwn(table, key) ? (table as Record<string, string>)[key] : undefined;
  return what ? { kind: "do", what } : { kind: "none" };
}
