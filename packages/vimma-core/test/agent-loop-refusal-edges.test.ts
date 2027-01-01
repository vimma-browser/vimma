// Edges of the loop's refusals that the weekly mutation run (#1693) found unpinned: a refused
// call that names its element by its own match, by a field's match among other fields or
// values, or by none; a call the loop refuses itself, or whose tool the profile left out; and the
// events and repeat count those refusals give. docs/specs/agent-act-by-match.md behaviour 14,
// docs/specs/agent-tools-core.md behaviour 7; the main suites are agent-loop.test.ts and
// agent-match-builtin.test.ts.
import { describe, expect, test } from "vitest";
import { Budget } from "../src/agent/agent-budget.ts";
import { REPEAT_LIMIT, startTask } from "../src/agent/agent-loop.ts";
import type { TaskEvent } from "../src/agent/agent-loop.ts";
import type { ToolDef } from "../src/agent/agent-providers.ts";

const tool = (name: string): ToolDef => ({
  name,
  description: name,
  inputSchema: { type: "object", properties: {} },
});
const TOOLS = ["vimma_activate", "vimma_fill", "vimma_read_page"].map(tool);
const call = (id: string, name: string, args: unknown) => ({
  id,
  type: "function",
  function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
});
const search = { query: "search", kind: "button" };
const refused = {
  isError: true,
  content: [{ type: "text" as const, text: "Vimma could not do it: no button matches." }],
};
const NOT_RUN = "Not run: an earlier call of this turn was refused.";
const LEFT_OUT = { content: [{ type: "text" as const, text: "left out of this profile" }] };

/** One turn of `calls`, then a reply; `refuse` says which runs return a refusal. */
async function run(
  calls: unknown[],
  refuse: (name: string, args: any) => boolean = () => false,
  unoffered?: (name: string) => typeof LEFT_OUT | null,
) {
  const script: unknown[] = [{ content: "", tool_calls: calls }, { content: "Done." }];
  const fetch: any = async () => {
    const message = script.shift();
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 1 },
        }),
    };
  };
  const ran: string[] = [];
  const events: TaskEvent[] = [];
  const res = await startTask({
    provider: { kind: "openai", endpoint: "http://127.0.0.1:11434/v1", model: "m" },
    fetch,
    key: "",
    system: "SYS",
    tools: TOOLS,
    messages: [{ role: "user", text: "Search" }],
    budget: new Budget(),
    onEvent: (e) => events.push(e),
    ...(unoffered ? { unoffered } : {}),
    runTool: async (name, args) => {
      ran.push(name);
      return refuse(name, args) ? refused : { content: [{ type: "text" as const, text: "ok" }] };
    },
  }).done;
  const tool = res.messages.find((m) => m.role === "tool");
  if (tool?.role !== "tool") throw new Error("no results");
  const texts = tool.results.map((r) => (r.content[0] as { text: string }).text);
  return { ran, events, results: tool.results, texts, res };
}

describe("which refused calls stop the turn's later actions", () => {
  test("a refused click named by its own match stops the next click", async () => {
    const r = await run(
      [
        call("a", "vimma_activate", { tab: "1", match: search }),
        call("b", "vimma_activate", { tab: "1", label: "sd" }),
      ],
      (_name, args) => Object.hasOwn(args, "match"),
    );
    expect(r.ran).toEqual(["vimma_activate"]);
    expect(r.texts[1]).toBe(NOT_RUN);
    const refusal = r.events.find((e) => e.type === "refused");
    expect(refusal).toEqual({
      type: "refused",
      call: expect.objectContaining({ id: "b" }),
      reason: "an earlier call of this turn was refused",
    });
  });

  test("a refused fill with one matched field among others stops the next click", async () => {
    const r = await run(
      [
        call("a", "vimma_fill", {
          tab: "1",
          fields: [null, 5, "x", { label: "q", value: "a" }, { match: search, value: "b" }],
        }),
        call("b", "vimma_activate", { tab: "1", label: "sd" }),
      ],
      (name) => name === "vimma_fill",
    );
    expect(r.ran).toEqual(["vimma_fill"]);
    expect(r.texts[1]).toBe(NOT_RUN);
  });

  test("a refused fill whose fields name no match stops nothing", async () => {
    const r = await run(
      [
        call("a", "vimma_fill", { tab: "1", fields: [null, { label: "q", value: "a" }] }),
        call("b", "vimma_activate", { tab: "1", label: "sd" }),
      ],
      (name) => name === "vimma_fill",
    );
    expect(r.ran).toEqual(["vimma_fill", "vimma_activate"]);
  });

  test("a call whose arguments are no JSON object stops nothing", async () => {
    const r = await run([
      call("a", "vimma_activate", "{"),
      call("b", "vimma_activate", { tab: "1", label: "sd" }),
    ]);
    expect(r.ran).toEqual(["vimma_activate"]);
    expect(r.texts).toEqual(["Not run: its arguments are not valid JSON.", "ok"]);
  });

  test("a call the loop refuses stops later actions only when it names a match", async () => {
    const unknown = await run([
      call("a", "vimma_press", { tab: "1", match: search }),
      call("b", "vimma_activate", { tab: "1", label: "sd" }),
    ]);
    expect(unknown.ran).toEqual([]);
    expect(unknown.texts).toEqual(['Not run: there is no tool named "vimma_press".', NOT_RUN]);

    const labelled = await run([
      call("a", "vimma_press", { tab: "1", label: "sd" }),
      call("b", "vimma_activate", { tab: "1", label: "sd" }),
    ]);
    expect(labelled.ran).toEqual(["vimma_activate"]);
  });
});

describe("a call to a tool the profile left out (agent-tools-core behaviour 7)", () => {
  const leftOut = (name: string) => (name === "vimma_press" ? LEFT_OUT : null);

  test("is refused with the profile's result and its own event", async () => {
    const r = await run([call("a", "vimma_press", { tab: "1", label: "sd" })], undefined, leftOut);
    expect(r.ran).toEqual([]);
    expect(r.results).toEqual([
      { id: "a", name: "vimma_press", isError: true, content: LEFT_OUT.content },
    ]);
    expect(r.events.filter((e) => e.type === "refused")).toEqual([
      {
        type: "refused",
        call: expect.objectContaining({ id: "a", name: "vimma_press" }),
        reason: "vimma_press is not offered in this profile",
      },
    ]);
  });

  test("stops later actions only when it names a match", async () => {
    const matched = await run(
      [
        call("a", "vimma_press", { tab: "1", match: search }),
        call("b", "vimma_activate", { tab: "1", label: "sd" }),
      ],
      undefined,
      leftOut,
    );
    expect(matched.ran).toEqual([]);
    expect(matched.texts[1]).toBe(NOT_RUN);

    const labelled = await run(
      [
        call("a", "vimma_press", { tab: "1", label: "sd" }),
        call("b", "vimma_activate", { tab: "1", label: "sd" }),
      ],
      undefined,
      leftOut,
    );
    expect(labelled.ran).toEqual(["vimma_activate"]);
  });

  test("counts as a refusal of the same call, which ends the task when repeated", async () => {
    const same = Array.from({ length: REPEAT_LIMIT }, (_, i) =>
      call(`c${i}`, "vimma_press", { tab: "1", label: "sd" }),
    );
    const r = await run(same, undefined, leftOut);
    expect(r.res).toMatchObject({
      outcome: "error",
      error: `stopped: vimma_press was refused ${REPEAT_LIMIT} times in a row with the same arguments`,
    });
  });
});
