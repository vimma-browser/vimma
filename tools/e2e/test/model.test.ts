import { afterEach, describe, expect, it } from "vitest";
import { agentConfig, modelPort, modelScript, startScriptedModel } from "../model.ts";

const user = (content: string) => ({ role: "user", content });
const assistant = () => ({ role: "assistant", content: "" });
const tool = (content: string) => ({ role: "tool", content });

const TASKS = {
  "read the shop": [
    { call: "vimma_api_find", args: { service: "shop", query: "list items" } },
    { call: "vimma_api_call", args: { service: "shop", operation: "listItems" } },
    { reply: "Two items." },
  ],
  "read the shop again": [{ reply: "Again." }],
};

describe("modelScript", () => {
  it("answers the n-th turn after a task's message with the task's n-th step", () => {
    const { script } = modelScript(TASKS);
    const first = [user("read the shop")];
    expect(script({ messages: first, tools: [] })).toEqual({
      calls: [{ name: "vimma_api_find", args: { service: "shop", query: "list items" } }],
    });
    const second = [...first, assistant(), tool("listItems GET /items")];
    expect(script({ messages: second, tools: [] })).toEqual({
      calls: [{ name: "vimma_api_call", args: { service: "shop", operation: "listItems" } }],
    });
    const third = [...second, assistant(), tool('[{"name":"oat drink"}]')];
    expect(script({ messages: third, tools: [] })).toEqual({ text: "Two items." });
    // past the steps: a closing reply, so a task that runs on still ends
    expect(script({ messages: [...third, assistant(), user("more")], tools: [] })).toEqual({
      text: "done",
    });
  });

  it("follows the latest task in the conversation, and the longest key that starts it", () => {
    const { script } = modelScript(TASKS);
    const messages = [
      user("read the shop"),
      assistant(),
      tool("x"),
      assistant(),
      user("read the shop again, please"),
    ];
    expect(script({ messages, tools: [] })).toEqual({ text: "Again." });
  });

  it("reads a task in a content list, as a user message may carry it", () => {
    const { script } = modelScript(TASKS);
    const messages = [{ role: "user", content: [{ type: "text", text: "read the shop" }] }];
    expect(script({ messages, tools: [] }).calls?.[0]?.name).toBe("vimma_api_find");
  });

  it("says that no script answers a task it does not know, so the scenario's wait fails on it", () => {
    const { script } = modelScript(TASKS);
    expect(script({ messages: [user("buy a car")], tools: [] })).toEqual({
      text: "e2e: no scripted task starts this message",
    });
  });

  it("keeps every tool result it was sent, once each, oldest first", () => {
    const { script, results } = modelScript(TASKS);
    const messages = [user("read the shop"), assistant(), tool("one")];
    script({ messages, tools: [] });
    script({ messages: [...messages, assistant(), tool("two")], tools: [] });
    expect(results()).toEqual(["one", "two"]);
  });
});

describe("modelPort", () => {
  it("is the page port plus 1000, so the chat header names the same endpoint in every run", () => {
    expect(modelPort(28471)).toBe(29471);
    expect(modelPort(28472)).toBe(29472);
  });

  it("is any free port when the pages take any", () => {
    expect(modelPort(0)).toBe(0);
  });
});

describe("agentConfig", () => {
  it("makes the scripted model the built-in agent's default provider", () => {
    expect(agentConfig("http://127.0.0.1:29471/v1")).toBe(
      [
        "[agent]",
        'default = "scripted"',
        "",
        "[[agent.providers]]",
        'name = "scripted"',
        'kind = "openai"',
        'endpoint = "http://127.0.0.1:29471/v1"',
        'model = "scripted"',
        "",
      ].join("\n"),
    );
  });
});

describe("startScriptedModel", () => {
  const closers: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  it("answers chat completions on 127.0.0.1 from the tasks, and lists its model", async () => {
    const model = await startScriptedModel({ port: 0, tasks: TASKS });
    closers.push(() => model.close());
    expect(model.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/v1$/);
    const listed = await (await fetch(`${model.endpoint}/models`)).json();
    expect(listed.data[0].id).toBe("scripted");
    const reply = await fetch(`${model.endpoint}/chat/completions`, {
      method: "POST",
      body: JSON.stringify({ messages: [user("read the shop")], tools: [] }),
    });
    const json = await reply.json();
    expect(json.choices[0].message.tool_calls[0].function.name).toBe("vimma_api_find");
    expect(JSON.parse(json.choices[0].message.tool_calls[0].function.arguments)).toEqual({
      service: "shop",
      query: "list items",
    });
  });
});
