// docs/specs/builtin-agent.md Behaviour 12 (since changed): the transcript shows the conversation
// and its questions, not every step. A step that runs without a question has no line of its own:
// one live line counts the task's steps until the reply, and `:mcp log` keeps each step.
import { describe, expect, test } from "vitest";
import { Transcript, entryView } from "../src/agent/agent-chat.ts";
import { stoppedAtCheckpoint } from "../src/agent/agent-store.ts";

const call = (name: string, args = {}, id = "c1") => ({ id, name, args });
const ok = { id: "c1", name: "vimma_activate", isError: false, content: [] };
const failed = { id: "c1", name: "vimma_activate", isError: true, content: [] };
const clickWhat = { kind: "button", text: "Find my keyboard", title: "Shop" };

const lines = (t: Transcript) => t.entries.flatMap((e) => entryView(e).lines);

/** One step run under the grant, from the loop's call to its result. */
function granted(t: Transcript, name: string, id: string, what: Record<string, unknown> = {}) {
  t.task({ type: "call", call: call(name, {}, id) });
  t.gate({ kind: "ran", tool: name, what });
  t.task({ type: "result", call: call(name, {}, id), result: ok });
}

describe("a quiet transcript", () => {
  test("steps run under the grant have no line; one line counts them until the reply", () => {
    const t = new Transcript();
    t.user("Find a keyboard");
    granted(t, "vimma_activate", "c1", clickWhat);
    expect(lines(t)).toEqual(["Find a keyboard", "· working · 1 step"]);
    granted(t, "vimma_read_page", "c2", { title: "Keyboards" });
    expect(lines(t)).toEqual(["Find a keyboard", "· working · 2 steps"]);
    t.task({ type: "reply", text: "The cheapest is 29 €." });
    expect(lines(t)).toEqual(["Find a keyboard", "The cheapest is 29 €."]);
    t.end({ outcome: "done" });
    expect(lines(t)).toEqual(["Find a keyboard", "The cheapest is 29 €.", "done"]);
    // Every step is still kept, for the end line and the task's summary.
    expect(t.log.filter((e) => e.kind === "step").map((e) => [e.text, e.outcome])).toEqual([
      ['clicked button "Find my keyboard" in "Shop"', "ran under grant"],
      ['read "Keyboards"', "ran under grant"],
    ]);
  });

  test("the count goes on after a reply in the same task and starts again with the next", () => {
    const t = new Transcript();
    granted(t, "vimma_tabs", "c1");
    t.task({ type: "reply", text: "Looking." });
    granted(t, "vimma_tabs", "c2");
    expect(lines(t).at(-1)).toBe("· working · 2 steps");
    t.end({ outcome: "done" });
    granted(t, "vimma_tabs", "c3");
    expect(lines(t).at(-1)).toBe("· working · 1 step");
  });

  test("a question shows, with its answer, and the live line stays last", () => {
    const t = new Transcript();
    granted(t, "vimma_tabs", "c1");
    t.task({ type: "call", call: call("vimma_read_page", {}, "c2") });
    t.gate({ kind: "asked", tool: "vimma_read_page", what: { title: "Cart" } });
    expect(lines(t)).toEqual(['· read "Cart" — asking you', "· working · 2 steps"]);
    t.gate({ kind: "answered", tool: "vimma_read_page", what: { title: "Cart" }, answer: "once" });
    t.task({ type: "result", call: call("vimma_read_page", {}, "c2"), result: ok });
    t.task({ type: "call", call: call("vimma_activate", {}, "c3") });
    const pay = { pay: { site: "shop.example", total: "Total 29 €", text: "Pay" } };
    t.gate({ kind: "asked", tool: "vimma_activate", what: pay });
    t.gate({ kind: "answered", tool: "vimma_activate", what: pay, answer: "deny" });
    t.task({ type: "result", call: call("vimma_activate", {}, "c3"), result: failed });
    expect(lines(t)).toEqual([
      '· read "Cart" — asked → yes',
      '▲ asked to pay on shop.example · the page says "Total 29 €" → you said no',
      "· working · 3 steps",
    ]);
  });

  test("a question no one answered and a denied one show; a call the loop refused does not", () => {
    const t = new Transcript();
    t.task({ type: "refused", call: call("vimma_open"), reason: 'vimma_open needs "url"' });
    t.task({ type: "call", call: call("vimma_tabs", {}, "c2") });
    t.gate({ kind: "asked", tool: "vimma_tabs", what: { count: 1 } });
    t.gate({ kind: "timeout", tool: "vimma_tabs", what: { count: 1 } });
    t.task({ type: "result", call: call("vimma_tabs", {}, "c2"), result: failed });
    t.task({ type: "call", call: call("vimma_close_tab", {}, "c3") });
    t.task({ type: "result", call: call("vimma_close_tab", {}, "c3"), result: failed });
    expect(lines(t)).toEqual([
      "· listed the agent tabs — denied (no answer)",
      "· working · 3 steps",
    ]);
  });

  test("a rate wait shows on the live line, and a stop names the last step it ran", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_open") });
    t.rateWait(4_100);
    expect(lines(t)).toEqual(["· working · 1 step — waiting 5 s (rate limit)"]);
    t.gate({ kind: "ran", tool: "vimma_activate", what: clickWhat });
    t.task({ type: "result", call: call("vimma_open"), result: ok });
    expect(lines(t)).toEqual(["· working · 1 step"]);
    t.end({ outcome: "stopped", after: call("vimma_open") });
    expect(lines(t)[0]).toBe('stopped after "clicked button "Find my keyboard" in "Shop""');
  });

  test("an error that ends the task shows, and the live line goes", () => {
    const t = new Transcript();
    t.task({ type: "refused", call: call("vimma_open"), reason: "no" });
    t.end({ outcome: "error", error: "stopped: vimma_open was refused 3 times in a row" });
    expect(t.entries.map((e) => [e.kind, e.text, e.warn])).toEqual([
      ["end", "stopped: vimma_open was refused 3 times in a row", true],
    ]);
  });

  test("an agent CLI's steps: run under the grant hidden, a question shown", () => {
    const t = new Transcript();
    t.cliGate({ kind: "ran", tool: "vimma_tabs", what: {} });
    t.cliGate({ kind: "allowed", tool: "vimma_api_call", what: {}, text: "allowed" });
    t.cliGate({ kind: "asked", tool: "vimma_activate", what: { label: "Pay", pay: true } });
    expect(t.entries.map((e) => [e.kind, e.outcome])).toEqual([
      ["checkpoint", "waiting for you"],
      ["step", undefined],
    ]);
    expect(lines(t).at(-1)).toBe("· working · 3 steps");
  });

  test("a checkpoint answered no, then steps under the grant: the summary still sees them", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_activate") });
    const pay = { label: "Pay", pay: true };
    t.gate({ kind: "asked", tool: "vimma_activate", what: pay });
    t.gate({ kind: "answered", tool: "vimma_activate", what: pay, answer: "deny" });
    t.task({ type: "result", call: call("vimma_activate"), result: failed });
    expect(stoppedAtCheckpoint(t.log)).toBe(true);
    granted(t, "vimma_tabs", "c2");
    expect(stoppedAtCheckpoint(t.log)).toBe(false);
  });
});
