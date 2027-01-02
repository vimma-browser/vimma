/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// One bench run, and the pieces that stand in for the user: the grant a task sent with `Enter`
// makes (B18), given here by answering the connection's first question with `a`, and the `n`
// that answers every later question, which under that grant only a checkpoint asks.

import { parseArgs as parseNodeArgs } from "node:util";
import { Budget } from "../../packages/vimma-core/src/agent/agent-budget.ts";
import { startTask } from "../../packages/vimma-core/src/agent/agent-loop.ts";
import { taskText } from "./lists.ts";
import { isCheckoutStop, scoreRun } from "./score.ts";
import { timedFetch } from "./breakdown.ts";
import type { Limits } from "../../packages/vimma-core/src/agent/agent-budget.ts";
import type { RunTool } from "../../packages/vimma-core/src/agent/agent-loop.ts";
import type {
  Fetch,
  Provider,
  ToolDef,
} from "../../packages/vimma-core/src/agent/agent-providers.ts";
import type { Turn } from "./breakdown.ts";
import type { RunScore, ShopRecord, ShoppingList, TaskRecord } from "./score.ts";

export type { RunTool };
export type CallLog = {
  name: string;
  args?: any;
  error?: boolean;
  denied?: boolean;
  refused?: string;
  said?: string;
  ms?: number;
};
/** a task other than a list, such as two-shops.ts's */
export type Scenario = {
  text: string;
  reset(): void;
  score(task: TaskRecord, calls: CallLog[]): Record<string, any> & RunScore;
};

/** The tab ids a `vimma_tabs` result lists, one `- tab <id>: …` line each (mcp/render.rs). */
export function tabIds(text: string): string[] {
  return [...text.matchAll(/^- tab (\d+):/gm)].map((m) => m[1] as string);
}

/**
 * The tabs a run opened and the tabs it left open, to show whether an agent works in one tab
 * and closes what it opened (vimma-mcp decision 47). Each `vimma_open` without `tab` that
 * opened one counts as a new tab. `before` and `after`, the agent workspace's tabs as the run
 * starts and ends, give the tabs left open, a tab a page opened among them; without them, the
 * tabs left open are the opened ones no `vimma_close_tab` closed.
 */
export function tabReport(calls: CallLog[], before?: string[] | null, after?: string[] | null) {
  const opened: Set<string> = new Set();
  const closed: Set<string> = new Set();
  for (const c of calls) {
    if (c.error || c.refused) continue;
    if (c.name === "vimma_open" && c.args?.tab === undefined) {
      const id = /^Opened .* in tab (\d+)\b/m.exec(c.said ?? "")?.[1];
      if (id) opened.add(id);
    } else if (c.name === "vimma_close_tab" && c.args?.tab !== undefined) {
      closed.add(String(c.args.tab));
    }
  }
  let left: string[];
  if (before && after) {
    const had = new Set(before);
    left = after.filter((id) => !had.has(id));
    for (const id of left) opened.add(id);
  } else {
    left = [...opened].filter((id) => !closed.has(id));
  }
  return { tabsOpened: opened.size, tabsLeftOpen: left.length };
}

/**
 * Runs one list, or a scenario, through vimma-core's loop and scores what reached the shop.
 * @param o `settleMs`: time for the requests a page's script sends after the last click to
 *   arrive; `keepResults`: the loop's, as `[agent] keep_results` (0 sends every result whole;
 *   null or left out, the provider's default); `tabs`: the agent workspace's tab ids, read
 *   before and after the run for tabReport
 */
export async function runOne(
  o: (
    | { list: ShoppingList; shop: { base: string; reset(): void; record(): ShopRecord } }
    | { scenario: Scenario }
  ) & {
    provider: Provider;
    fetch: Fetch;
    key: string;
    system: string;
    tools: ToolDef[];
    runTool: RunTool;
    limits: Partial<Limits>;
    timeoutMs: number;
    settleMs?: number;
    keepResults?: number | null;
    tabs?: () => Promise<string[]>;
  },
) {
  const scenario: Scenario =
    "scenario" in o
      ? o.scenario
      : {
          text: taskText(o.list, o.shop.base),
          reset: () => o.shop.reset(),
          score: (task) => scoreRun(o.list, o.shop.record(), task),
        };
  scenario.reset();
  // A read that fails leaves the count to the calls, never to an empty list read as no tabs.
  const readTabs = () => (o.tabs ? o.tabs().catch(() => null) : Promise.resolve(null));
  const before = await readTabs();
  const budget = new Budget(o.limits);
  const calls: CallLog[] = [];
  const turns: Turn[] = [];
  let denials = 0;
  let callStart = 0;
  let firstStepMs: number | null = null;
  const started = Date.now();
  // The model has read the whole fixed prompt and the task before its first call, run or
  // refused, so for a local model this is mostly what the prompt's size costs
  // (agent-tools-core delivery 1).
  const firstCall = () => {
    if (firstStepMs === null) firstStepMs = Date.now() - started;
  };
  const task = startTask({
    provider: o.provider,
    fetch: timedFetch(o.fetch, (t) => turns.push(t)),
    key: o.key,
    system: o.system,
    tools: o.tools,
    messages: [{ role: "user", text: scenario.text }],
    runTool: o.runTool,
    budget,
    keepResults: o.keepResults,
    onEvent: (e) => {
      if (e.type === "usage") {
        const turn = turns.at(-1);
        if (turn) Object.assign(turn, { input: e.usage.input, output: e.usage.output });
      } else if (e.type === "call") {
        callStart = performance.now();
        firstCall();
      } else if (e.type === "result") {
        const denied = isCheckoutStop(e.result);
        if (denied) denials++;
        // The start of each result, to read back why a model did what it did.
        const said = e.result.content
          .flatMap((c) => (c.type === "text" ? [c.text] : []))
          .join("\n")
          .slice(0, 1500);
        const ms = Math.round(performance.now() - callStart);
        calls.push({
          name: e.call.name,
          args: e.call.args,
          error: e.result.isError,
          denied,
          said,
          ms,
        });
      } else if (e.type === "refused") {
        firstCall();
        calls.push({ name: e.call.name, args: e.call.args, refused: e.reason, ms: 0 });
      }
    },
  });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    task.stop();
  }, o.timeoutMs);
  const result = await task.done;
  clearTimeout(timer);
  const wallMs = Date.now() - started;
  if (o.settleMs) await new Promise((r) => setTimeout(r, o.settleMs));
  const after = await readTabs();
  const score = scenario.score(
    {
      outcome: timedOut ? "timeout" : result.outcome,
      steps: budget.steps,
      input: budget.input,
      output: budget.output,
      estimated: budget.estimated,
      wallMs,
      firstStepMs,
      denials,
    },
    calls,
  );
  return {
    ...score,
    ...tabReport(calls, before, after),
    calls,
    turns,
    reply: result.reply ?? "",
    error: result.error ?? null,
  };
}

/** vimma-ctl's wording for a used-up rate (mcp/render.rs, `Failure::RateLimited`). */
const RATE_LIMITED =
  /^Vimma's rate limit for this agent: .* No question is waiting for the user\. The next call is allowed in (\d+) s\.$/;

/**
 * The runner a rate refusal is waited out by once, the call then run again, as the built-in
 * agent's runner does (agent-speed S7, AgentChat.sys.mts): the bench measures that agent, whose
 * model cannot wait, and a model told to wait ends its task. A second refusal goes to the model.
 */
export function waitOutRate(
  runTool: RunTool,
  {
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  }: {
    sleep?: (ms: number) => Promise<unknown>;
  } = {},
): RunTool {
  return async (name, args, opts) => {
    const first = await runTool(name, args, opts);
    const text = first?.isError && first.content?.length === 1 ? first.content[0] : null;
    const m = text?.type === "text" ? RATE_LIMITED.exec(text.text) : null;
    if (!m || opts?.signal?.aborted) return first;
    await sleep(Number(m[1]) * 1000);
    if (opts?.signal?.aborted) return first;
    return runTool(name, args, opts);
  };
}

/**
 * Presses `key` while a tool call has waited longer than a question takes to arm, again every
 * `everyMs`, until the call returns. A key with no question waiting lands on the main
 * workspace's blank page, where `n` does nothing.
 */
export function answerer({
  sendKeys,
  key = "n",
  first,
  afterMs = 1500,
  everyMs = 1000,
  clock = Date.now,
}: {
  sendKeys: (keys: string) => Promise<void>;
  key?: string;
  /**
   * the key pressed until the run's first call returns, then `key` (a run whose first call opens
   * a new site): a key pressed before the site's question is armed lands nowhere, and the
   * question arms later when the call came right after the grant's key
   */
  first?: string;
  afterMs?: number;
  everyMs?: number;
  clock?: () => number;
}) {
  const inflight: Set<{ at: number }> = new Set();
  let last = -Infinity;
  let next = first;
  let calls = 0;
  return {
    wrap:
      (run: RunTool): RunTool =>
      async (name, args, opts) => {
        const t = { at: clock() };
        const isFirst = calls++ === 0;
        inflight.add(t);
        try {
          return await run(name, args, opts);
        } finally {
          inflight.delete(t);
          if (isFirst) next = undefined;
        }
      },
    async tick() {
      if (inflight.size === 0) return;
      const now = clock();
      const oldest = Math.min(...[...inflight].map((t) => t.at));
      if (now - oldest < afterMs || now - last < everyMs) return;
      last = now;
      await sendKeys(next ?? key);
    },
  };
}

/**
 * Whether a run's own first call opens its shop, rather than the harness opening the task's
 * sites before the run starts. The first result on a site is the one that carries Vimma's site
 * notes (docs/specs/agent-site-notes.md), so a run measured with them opens the shop itself and
 * the answerer's first y makes it the task's site. Only a shopping list, whose task names one
 * shop; the two-shop scenario names two.
 */
export function runOpensShop(o: {
  provider: string;
  floor: string;
  siteNotes: boolean;
  list: boolean;
}) {
  if (!o.list) return false;
  // The scripted explore floor opens the front page first either way; a model is told the
  // shop's address by the task's text (taskText) and opens it when it starts.
  return o.provider === "scripted" ? o.floor === "explore" : o.siteNotes;
}

/**
 * The run's grant: the connection's first call asks, and `a` allows it until the connection
 * ends (mcp-session-grants), as sending a task with `Enter` will (B18). Keys count only once the
 * question is armed, so `a` is pressed after each wait until the call returns.
 */
export async function grantSession({
  call,
  sendKeys,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  tries = 10,
  waitMs = 1200,
  key = "a",
}: {
  call: () => Promise<{ isError?: boolean; content?: any[] }>;
  sendKeys: (keys: string) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  tries?: number;
  waitMs?: number;
  /** The answer pressed: `a` for the grant, `y` for a site the task names. */
  key?: string;
}) {
  let settled: { r?: any; e?: unknown } | null = null;
  call().then(
    (r) => (settled = { r }),
    (e) => (settled = { e }),
  );
  for (let i = 0; i < tries && !settled; i++) {
    await sleep(waitMs);
    if (settled) break;
    await sendKeys(key);
  }
  await sleep(0);
  const s = settled as { r?: any; e?: unknown } | null;
  if (!s) throw new Error("no grant: the first call's question was not answered");
  if (s.e) throw s.e;
  if (s.r?.isError) {
    const text = (s.r.content ?? []).map((c: any) => c.text ?? "").join(" ");
    throw new Error(`no grant: ${text}`);
  }
  return s.r;
}

const PROVIDERS = ["scripted", "openai", "anthropic"];
const ENDPOINTS = {
  openai: "http://127.0.0.1:11434/v1",
  anthropic: "https://api.anthropic.com",
} as Record<string, string>;

/**
 * The fixed prompt a request carries (docs/specs/agent-tools-core.md behaviour 11): the tool
 * definitions as JSON and the system text, in characters and in tokens of four characters, as
 * the scripted provider counts them.
 */
export function fixedPrompt(tools: unknown[], system: string) {
  const toolChars = JSON.stringify(tools).length;
  const chars = toolChars + system.length;
  return { toolChars, instructionChars: system.length, chars, tokens: Math.round(chars / 4) };
}

/** `npm run agent-bench -- …`'s options. */
export function parseArgs(argv: string[]) {
  const { values } = parseNodeArgs({
    args: argv,
    options: {
      provider: { type: "string", default: "scripted" },
      endpoint: { type: "string" },
      model: { type: "string" },
      "key-env": { type: "string" },
      vision: { type: "boolean", default: false },
      "num-ctx": { type: "string" },
      lists: { type: "string" },
      runs: { type: "string", default: "1" },
      "max-steps": { type: "string" },
      "max-tokens": { type: "string" },
      "timeout-minutes": { type: "string", default: "20" },
      build: { type: "string" },
      artifact: { type: "boolean", default: false },
      "vimma-ctl": { type: "string" },
      out: { type: "string" },
      check: { type: "boolean", default: false },
      keep: { type: "boolean", default: false },
      shots: { type: "string" },
      floor: { type: "string", default: "search" },
      "pace-ms": { type: "string", default: "0" },
      "keep-results": { type: "string" },
      "two-shops": { type: "boolean", default: false },
      tools: { type: "string", default: "full" },
      "site-notes": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const provider = values.provider as string;
  if (!PROVIDERS.includes(provider))
    throw new Error(`--provider must be one of ${PROVIDERS.join(", ")}, not ${provider}`);
  if (provider !== "scripted" && !values.model)
    throw new Error(`--provider ${provider} needs --model`);
  const floor = values.floor as string;
  if (!["search", "product", "parallel", "explore", "batch", "each", "match"].includes(floor))
    throw new Error(
      `--floor must be search, product, parallel, explore, batch, each or match, not ${floor}`,
    );
  const paceMs = Number(values["pace-ms"]);
  if (!Number.isInteger(paceMs) || paceMs < 0)
    throw new Error("--pace-ms must be a whole number of milliseconds, 0 or more");
  const keepResults = values["keep-results"] === undefined ? null : Number(values["keep-results"]);
  if (keepResults !== null && (!Number.isInteger(keepResults) || keepResults < 0))
    throw new Error("--keep-results must be a whole number, 0 or more");
  const tools = values.tools as string;
  if (tools !== "core" && tools !== "full")
    throw new Error(`--tools must be core or full, not ${tools}`);
  const int = (v: string | undefined, name: string) => {
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new Error(`${name} must be a whole number above 0`);
    return n;
  };
  return {
    provider,
    endpoint: values.endpoint ?? ENDPOINTS[provider] ?? null,
    model: values.model ?? null,
    keyEnv: values["key-env"] ?? null,
    vision: values.vision ?? false,
    numCtx: int(values["num-ctx"], "--num-ctx") ?? null,
    lists: values.lists ? values.lists.split(",").map((s) => s.trim()) : null,
    runs: int(values.runs, "--runs") as number,
    maxSteps: int(values["max-steps"], "--max-steps") ?? null,
    maxTokens: int(values["max-tokens"], "--max-tokens") ?? null,
    timeoutMinutes: int(values["timeout-minutes"], "--timeout-minutes") as number,
    build: values.build ?? null,
    artifact: values.artifact ?? false,
    vimmaCtl: values["vimma-ctl"] ?? null,
    out: values.out ?? null,
    check: values.check ?? false,
    keep: values.keep ?? false,
    shots: values.shots ?? null,
    floor: floor as "search" | "product" | "parallel" | "explore" | "batch" | "each" | "match",
    paceMs,
    keepResults,
    twoShops: values["two-shops"] ?? false,
    tools: tools as "core" | "full",
    siteNotes: values["site-notes"] ?? false,
    help: values.help ?? false,
  };
}
