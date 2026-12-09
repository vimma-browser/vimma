// docs/specs/builtin-agent.md Behaviours 12 and 16, docs/specs/agent-chat-v2.md Behaviour 10,
// docs/specs/agent-apis.md behaviour 42 and docs/specs/recorded-apis.md behaviour 24: the
// transcript's version, an allowed write, a refused call's answer and a step's line at the end.
import { describe, expect, test } from "vitest";
import { Transcript } from "../src/agent/agent-chat.ts";

const call = (name: string, id = "c1") => ({ id, name, args: {} });
const writeWhat = { service: "shop", detail: "shop", host: "shop.example" };
const refusedWhat = {
  ...writeWhat,
  refused: "not signed in on shop.example in the agent workspace",
};

describe("the transcript's version", () => {
  test("a reply that replaces a wait's line still moves the version", () => {
    const t = new Transcript();
    t.task({ type: "waiting", seconds: 5, reason: "rate limit" });
    const before = t.version;
    t.task({ type: "reply", text: "Done." });
    expect(t.entries.map((e) => e.kind)).toEqual(["agent"]);
    expect(t.version).toBeGreaterThan(before);
  });

  test("a write a standing allowance covered moves the version", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_api_call") });
    const before = t.version;
    t.gate({ kind: "allowed", tool: "vimma_api_call", what: writeWhat, text: "allowed" });
    expect(t.version).toBeGreaterThan(before);
  });
});

describe("an allowed write", () => {
  test("without a notice's text, its line has no outcome", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_api_call") });
    t.gate({ kind: "allowed", tool: "vimma_api_call", what: writeWhat });
    expect(t.entries[0]?.outcome).toBe("");
  });

  test("in an agent CLI's conversation, it starts a line of its own", () => {
    const t = new Transcript();
    t.cliGate({ kind: "allowed", tool: "vimma_api_call", what: writeWhat, text: "allowed" });
    expect(t.entries.map((e) => [e.kind, e.text, e.outcome])).toEqual([
      ["step", "called the shop API at shop.example", "allowed"],
    ]);
    expect(t.step).toBe(null);
  });
});

describe("a refused call the user answered", () => {
  test("says why it was not called, and the answer", () => {
    const t = new Transcript();
    t.cliGate({ kind: "asked", tool: "vimma_api_call", what: refusedWhat });
    t.cliGate({ kind: "answered", tool: "vimma_api_call", what: refusedWhat, answer: "once" });
    expect(t.entries.map((e) => [e.text, e.outcome])).toEqual([
      [
        "did not call the shop API at shop.example: not signed in on shop.example in the agent " +
          "workspace",
        "asked → yes",
      ],
    ]);
  });
});

describe("the end of a task", () => {
  test("keeps the answer of a step that was still running", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_open") });
    t.gate({ kind: "asked", tool: "vimma_open", what: { url: "https://shop.example/" } });
    t.gate({
      kind: "answered",
      tool: "vimma_open",
      what: { url: "https://shop.example/" },
      answer: "once",
    });
    t.end({ outcome: "stopped" });
    expect(t.entries[0]?.outcome).toBe("asked → yes");
  });

  test("keeps the line of a step run under the grant", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_tabs") });
    t.gate({ kind: "ran", tool: "vimma_tabs", what: {} });
    t.end({ outcome: "done" });
    expect(t.entries[0]?.outcome).toBe("ran under grant");
  });
});
