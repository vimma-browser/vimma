// docs/specs/builtin-agent.md B10 and docs/specs/agent-chat-v2.md Behaviours 8 to 12: the edges
// of the loop's waits for the provider, its sleep, and an error that is no server's.
import { describe, expect, test } from "vitest";
import { Budget } from "../src/agent/agent-budget.ts";
import {
  MAX_RETRY_AFTER,
  retryAfterSeconds,
  sleepWith,
  startTask,
} from "../src/agent/agent-loop.ts";
import type { Provider } from "../src/agent/agent-providers.ts";

const provider: Provider = { kind: "openai", endpoint: "http://127.0.0.1:11434/v1", model: "m" };

const ok = () => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  text: async () =>
    JSON.stringify({
      choices: [{ message: { content: "Done." }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 10 },
    }),
});

/** A fetch that answers with each of `answers` in turn, counting the requests. */
function answering(answers: (() => any)[]) {
  const sent: string[] = [];
  const fetch: any = async (_url: string, init: any) => {
    sent.push(init.body);
    const next = answers.shift();
    if (!next) throw new Error("the script ran out");
    return next();
  };
  return { fetch, sent };
}

const start = (fetch: any, extra: Record<string, unknown> = {}) =>
  startTask({
    provider,
    fetch,
    key: "",
    system: "SYS",
    tools: [],
    messages: [{ role: "user", text: "Buy milk" }],
    runTool: async () => ({ content: [] }),
    budget: new Budget(),
    ...extra,
  });

describe("the loop's waits at their edges", () => {
  test("a Retry-After of exactly the longest wait is waited out", async () => {
    expect(MAX_RETRY_AFTER).toBe(120);
    const limited = () => ({
      ok: false,
      status: 429,
      headers: { get: (h: string) => (h.toLowerCase() === "retry-after" ? "120" : null) },
      text: async () => "slow down",
    });
    const f = answering([limited, ok]);
    const waits: number[] = [];
    const res = await start(f.fetch, { sleep: async (ms: number) => void waits.push(ms) }).done;
    expect(res).toMatchObject({ outcome: "done", reply: "Done." });
    expect(waits).toEqual([120_000]);
  });

  test("a refusal that is no server error is not sent again", async () => {
    const f = answering([
      () => ({ ok: false, status: 401, headers: { get: () => null }, text: async () => "bad key" }),
      ok,
    ]);
    const events: any[] = [];
    const res = await start(f.fetch, { onEvent: (e: any) => events.push(e) }).done;
    expect(f.sent).toHaveLength(1);
    expect(events.filter((e) => e.type === "server-error")).toEqual([]);
    expect(res).toMatchObject({ outcome: "error", error: "401: bad key", status: 401 });
  });

  test("Retry-After with a fraction, or digits followed by letters, is no number of seconds", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(retryAfterSeconds("1.5", now)).toBe(null);
    expect(retryAfterSeconds("12abc", now)).toBe(null);
  });
});

describe("sleepWith", () => {
  test("an aborted signal ends the sleep at once, with no timer set", async () => {
    const set: number[] = [];
    const sleep = sleepWith(
      (_f: () => void, ms: number) => set.push(ms),
      () => {},
    );
    const abort = new AbortController();
    abort.abort();
    await sleep(1000, abort.signal);
    expect(set).toEqual([]);
  });

  test("a sleep that ended on its timer ignores a later abort", async () => {
    let fire = () => {};
    let cleared = 0;
    const sleep = sleepWith(
      (f: () => void) => {
        fire = f;
        return 1;
      },
      () => void cleared++,
    );
    const abort = new AbortController();
    const done = sleep(1000, abort.signal);
    fire();
    await done;
    abort.abort();
    expect(cleared).toBe(1);
  });
});
