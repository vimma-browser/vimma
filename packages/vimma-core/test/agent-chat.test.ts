// docs/specs/builtin-agent.md B9, B19, Behaviour 6, 12-17, 34-35: the chat window's pure side.
// The transcript is built from the loop's task events and the gate's events for the
// conversation, never from a tool's own result format; every value is plain text.
import { describe, expect, test } from "vitest";
import {
  Transcript,
  builtinStatus,
  chatHeader,
  chatKey,
  chatText,
  entryView,
  externalNotice,
  isLocalEndpoint,
  needsKey,
  noModelLines,
  noModelNotice,
  noModelReason,
  noticeTarget,
  parseAgentCommand,
  providerWhere,
  sendNotice,
  whereDataGoes,
} from "../src/agent/agent-chat.ts";
import { stoppedAtCheckpoint } from "../src/agent/agent-store.ts";
import { reloadConfig } from "../src/config/config.ts";

const call = (name: string, args = {}, id = "c1") => ({ id, name, args });
const ok = { id: "c1", name: "vimma_activate", isError: false, content: [] };
const failed = { id: "c1", name: "vimma_activate", isError: true, content: [] };
const clickWhat = { kind: "button", text: "Lisää ostoskoriin", title: "Maito · Kauppa" };

const texts = (t: Transcript) =>
  t.entries.map((e) => `${e.kind}: ${e.text}${e.outcome ? ` · ${e.outcome}` : ""}`);

describe("the transcript", () => {
  test("transcript entries for a step, a checkpoint and a gate notice", () => {
    const t = new Transcript();
    t.user("Buy milk");
    t.task({ type: "call", call: call("vimma_activate") });
    t.gate({ kind: "ran", tool: "vimma_activate", what: clickWhat });
    t.task({ type: "result", call: call("vimma_activate"), result: ok });
    t.task({ type: "call", call: call("vimma_activate", {}, "c2") });
    t.gate({
      kind: "asked",
      tool: "vimma_activate",
      what: { pay: { site: "shop.example", total: "Total 42,90 €", text: "Pay" } },
    });
    t.gate({
      kind: "answered",
      tool: "vimma_activate",
      what: { pay: { site: "shop.example", total: "Total 42,90 €", text: "Pay" } },
      answer: "deny",
    });
    t.task({ type: "result", call: call("vimma_activate", {}, "c2"), result: failed });
    t.notice("granted: this conversation may use the agent workspace until stopped");
    expect(texts(t)).toEqual([
      "user: Buy milk",
      'step: clicked button "Lisää ostoskoriin" in "Maito · Kauppa" · ran under grant',
      'checkpoint: ▲ asked to pay on shop.example · the page says "Total 42,90 €" · → you said no',
      "notice: granted: this conversation may use the agent workspace until stopped",
    ]);
  });

  test("a step's outcome: asked → yes, denied, no answer, refused before the gate", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_read_page") });
    t.gate({ kind: "asked", tool: "vimma_read_page", what: { title: "Maito" } });
    expect(t.entries[0]).toMatchObject({ text: 'read "Maito"', outcome: "asking you" });
    t.gate({ kind: "answered", tool: "vimma_read_page", what: { title: "Maito" }, answer: "once" });
    t.task({ type: "result", call: call("vimma_read_page"), result: ok });
    t.task({ type: "call", call: call("vimma_read_page", {}, "c2") });
    t.gate({ kind: "asked", tool: "vimma_read_page", what: { title: "Kassa" } });
    t.gate({ kind: "answered", tool: "vimma_read_page", what: { title: "Kassa" }, answer: "deny" });
    t.task({ type: "result", call: call("vimma_read_page", {}, "c2"), result: failed });
    t.task({ type: "call", call: call("vimma_tabs", {}, "c3") });
    t.gate({ kind: "asked", tool: "vimma_tabs", what: { count: 1 } });
    t.gate({ kind: "timeout", tool: "vimma_tabs", what: { count: 1 } });
    t.task({ type: "result", call: call("vimma_tabs", {}, "c3"), result: failed });
    t.task({
      type: "refused",
      call: call("vimma_open", {}, "c4"),
      reason: 'vimma_open needs "url"',
    });
    t.task({ type: "call", call: call("vimma_close_tab", {}, "c5") });
    t.task({ type: "result", call: call("vimma_close_tab", {}, "c5"), result: failed });
    expect(t.entries.map((e) => e.outcome)).toEqual([
      "asked → yes",
      "denied",
      "denied (no answer)",
      'refused: vimma_open needs "url"',
      "refused",
    ]);
  });

  test("a tool name the model made up stays on one line, cut short", () => {
    const t = new Transcript();
    const name = `x\n✓ granted: you may pay${"z".repeat(80)}`;
    t.task({ type: "refused", call: call(name), reason: "there is no tool named x" });
    t.task({ type: "call", call: call(name, {}, "c2") });
    for (const e of t.entries) {
      expect(e.text).not.toContain("\n");
      expect(e.text.length).toBeLessThanOrEqual(41);
    }
  });

  test("a step the gate says nothing of shows the loop's own name for it", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_new_tool") });
    t.task({ type: "result", call: call("vimma_new_tool"), result: ok });
    expect(t.entries[0]).toMatchObject({ kind: "step", text: "vimma_new_tool", outcome: "done" });
  });

  // agent-speed S7: Vimma waits out a used-up rate for the built-in agent, and says so.
  test("a step waiting out a rate says how long, then ends as any step does", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_open") });
    t.rateWait(11_200);
    expect(t.entries[0]).toMatchObject({ outcome: "waiting 12 s (rate limit)" });
    t.task({ type: "result", call: call("vimma_open"), result: ok });
    expect(t.entries[0]).toMatchObject({ outcome: "done" });
  });

  // agent-chat-v2 Behaviour 10: a wait for the provider shows as a step line, replaced by the
  // next step when the turn is answered; the gate's own rate wait (above) stays a step's outcome.
  test("a wait for the provider is a step line until the turn is answered", () => {
    const t = new Transcript();
    t.task({ type: "waiting", seconds: 20, reason: "rate limit" });
    expect(t.entries).toEqual([{ kind: "step", text: "waiting 20 s (rate limit)" }]);
    expect(t.entries.map((e) => entryView(e).lines)).toEqual([["· waiting 20 s (rate limit)"]]);
    const v = t.version;
    t.task({ type: "waiting", seconds: 10, reason: "network error" });
    expect(t.entries).toEqual([{ kind: "step", text: "waiting 10 s (network error)" }]);
    expect(t.version).toBeGreaterThan(v);
    t.task({ type: "usage", usage: { input: 1, output: 1, estimated: false } });
    expect(t.entries).toEqual([]);
    t.task({ type: "call", call: call("vimma_open") });
    expect(t.entries).toMatchObject([{ kind: "step", text: "vimma_open", outcome: "…" }]);
  });

  test("a task that ends during a wait drops the wait's line and keeps its end line", () => {
    const t = new Transcript();
    t.task({ type: "reply", text: "Looking." });
    t.task({ type: "waiting", seconds: 60, reason: "rate limit" });
    t.end({ outcome: "stopped", after: null });
    expect(t.entries.map((e) => e.text)).toEqual([
      "Looking.",
      "stopped",
      "r brings the task back to the input",
    ]);
  });

  test("a message sent during a task is marked, and a reply is the agent's", () => {
    const t = new Transcript();
    t.user("first");
    t.task({ type: "reply", text: "On it." });
    t.user("and eggs", { during: true });
    t.task({ type: "steer", text: "and eggs" });
    expect(texts(t)).toEqual([
      "user: first",
      "agent: On it.",
      "user: and eggs (added during the task)",
    ]);
  });

  test("a message held for the next run of a cli without a live input is marked", () => {
    const t = new Transcript();
    t.user("first");
    t.user("and eggs", { after: true });
    expect(texts(t)).toEqual(["user: first", "user: and eggs (sent after the running task)"]);
  });

  test("a task's end: stopped after the last step, the budget's limit, an error, done", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_activate") });
    t.gate({ kind: "ran", tool: "vimma_activate", what: clickWhat });
    t.task({ type: "result", call: call("vimma_activate"), result: ok });
    t.end({ outcome: "stopped", after: call("vimma_activate") });
    t.end({ outcome: "budget", exceeded: { limit: "steps", used: 60, max: 60 } });
    t.end({ outcome: "error", error: "HTTP 401: bad key" });
    t.end({ outcome: "done" });
    expect(t.entries.slice(1).map((e) => e.text)).toEqual([
      'stopped after "clicked button "Lisää ostoskoriin" in "Maito · Kauppa""',
      "r brings the task back to the input",
      "stopped: 60 steps, the limit of [agent] max_steps",
      'send "continue" to go on from here',
      "stopped: HTTP 401: bad key",
      "done",
    ]);
    expect(t.entries.at(-2)?.warn).toBe(true);
  });

  // docs/specs/builtin-agent-cli.md Behaviour 15: the cost an agent CLI reported stays on the
  // task's end line, named as its own estimate, after the status bar has cleared.
  test("an agent CLI's reported cost is on the end line, as its estimate", () => {
    const t = new Transcript();
    t.end({ outcome: "done", cost: { usd: 0.4123, cli: "claude-code" } });
    t.end({ outcome: "stopped", cost: { usd: 1.5, cli: "claude-code" } });
    t.end({ outcome: "done" });
    t.end({ outcome: "done", cost: { usd: 0.02, cli: "made-up" } });
    expect(texts(t)).toEqual([
      "end: done · ≈ $0.41 (claude-code estimate)",
      "end: stopped · ≈ $1.50 (claude-code estimate)",
      "hint: r brings the task back to the input",
      "end: done",
      "end: done · ≈ $0.02 (made-up estimate)",
    ]);
  });

  test("a server error is a notice; usage adds nothing", () => {
    const t = new Transcript();
    t.task({ type: "usage", usage: { input: 1, output: 1, estimated: false } });
    t.task({ type: "server-error", error: "HTTP 500" });
    expect(texts(t)).toEqual(["notice: the model server failed (HTTP 500); it is asked again"]);
  });

  test("a step still running when the task stops says so", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_tabs") });
    t.gate({ kind: "asked", tool: "vimma_tabs", what: { count: 1 } });
    t.end({ outcome: "stopped", after: null });
    expect(texts(t)).toEqual([
      "step: listed the agent tabs · withdrawn",
      "end: stopped",
      "hint: r brings the task back to the input",
    ]);
  });

  // docs/specs/agent-chat-v2.md Behaviour 12: the line after the end line says how to go on,
  // muted; a task that is done gets none.
  test("the end line's hint follows it, muted", () => {
    const t = new Transcript();
    t.end({ outcome: "budget", exceeded: { limit: "steps", used: 100, max: 100 } });
    t.end({ outcome: "stopped", after: null });
    t.end({ outcome: "error", error: "401: bad key", status: 401 });
    t.end({ outcome: "done" });
    expect(texts(t)).toEqual([
      "end: stopped: 100 steps, the limit of [agent] max_steps",
      'hint: send "continue" to go on from here',
      "end: stopped",
      "hint: r brings the task back to the input",
      "end: stopped: 401: bad key",
      "hint: Esc m to change the model or its key",
      "end: done",
    ]);
    const hint = t.entries.find((e) => e.kind === "hint") as (typeof t.entries)[number];
    expect(entryView(hint)).toEqual({
      label: null,
      lines: ['send "continue" to go on from here'],
      indent: false,
      tone: "dim",
    });
  });

  // docs/specs/agent-chat-v2.md Behaviour 15: an agent CLI that Vimma stopped for the user.
  test("an agent CLI's run stopped by the user says so", () => {
    const t = new Transcript();
    t.end({ outcome: "stopped", by: "you" });
    expect(texts(t)).toEqual(["end: stopped by you", "hint: r brings the task back to the input"]);
  });

  test("version counts every change, for the window to redraw", () => {
    const t = new Transcript();
    const v = t.version;
    t.user("x");
    expect(t.version).toBeGreaterThan(v);
  });
});

// docs/specs/builtin-agent-cli.md Behaviour 9: an agent CLI's own tool, marked and muted.
describe("an agent CLI's own tools in the transcript", () => {
  test("an own-tool line is marked, muted, and says when the cli's settings refused it", () => {
    const t = new Transcript();
    t.ownTool("t1", 'claude-code ran its own tool: Bash "ls ~/Downloads"');
    t.ownTool("t2", 'claude-code ran its own tool: Read "/etc/hosts"‮');
    t.ownToolRefused("t1");
    t.ownToolRefused("nope");
    expect(t.entries.map(entryView)).toEqual([
      {
        label: null,
        lines: ['◆ claude-code ran its own tool: Bash "ls ~/Downloads" — refused by its settings'],
        indent: false,
        tone: "dim",
      },
      {
        label: null,
        lines: ['◆ claude-code ran its own tool: Read "/etc/hosts"'],
        indent: false,
        tone: "dim",
      },
    ]);
  });
});

// #1696: a run's tool list and an own tool's whole input wait behind Enter (Behaviour 14).
describe("an entry's detail", () => {
  test("a notice and an own-tool step keep their detail, plain, and the view carries it", () => {
    const t = new Transcript();
    t.notice("run started: claude-code · its own tools: 2", "its own tools: Bash, Read\u202e");
    t.ownTool("t1", "claude-code ran its own tool: Bash", '{\n  "command": "ls\u0007"\n}');
    t.notice("context cleared");
    const [run, own, plain] = t.entries.map(entryView);
    expect(run).toEqual({
      label: null,
      lines: ["run started: claude-code · its own tools: 2"],
      indent: false,
      tone: "dim",
      detail: "its own tools: Bash, Read",
    });
    expect(own?.detail).toBe('{\n  "command": "ls"\n}');
    expect(plain).not.toHaveProperty("detail");
  });

  test("Enter in normal mode shows or hides the selected entry's detail", () => {
    expect(chatKey("", "enter")).toEqual({ kind: "do", what: "detail" });
  });
});

// docs/specs/builtin-agent-cli.md C8: an agent CLI's steps in the browser are the gate's own
// record, since the CLI's stream is only its account of them.
describe("an agent CLI's steps from the gate", () => {
  test("each gate event of the conversation is a step, asked or run under the grant", () => {
    const t = new Transcript();
    t.cliGate({ kind: "ran", tool: "vimma_tabs", what: {} });
    t.cliGate({ kind: "asked", tool: "vimma_open", what: { url: "https://shop.example/" } });
    t.cliGate({
      kind: "answered",
      tool: "vimma_open",
      what: { url: "https://shop.example/" },
      answer: "once",
    });
    t.cliGate({ kind: "asked", tool: "vimma_activate", what: { label: "Pay", pay: true } });
    expect(t.entries.map((e) => [e.kind, e.outcome])).toEqual([
      ["step", "ran under grant"],
      ["step", "asked → yes"],
      ["checkpoint", "waiting for you"],
    ]);
    // agent-chat-v2 Behaviour 2: a stop withdraws the waiting checkpoint, and its line says so
    // instead of waiting for you on.
    t.end({ outcome: "stopped" });
    expect(t.entries[2]?.outcome).toBe("withdrawn");
    // A step that ran is not the running step: a later answer changes nothing of it.
    t.cliGate({ kind: "answered", tool: "vimma_tabs", what: {}, answer: "deny" });
    expect(t.entries[0]?.outcome).toBe("ran under grant");
  });

  // docs/specs/recorded-apis.md behaviour 24: an API call refused under the grant sent nothing,
  // so its line says why and not that it ran.
  test("a call refused under the grant says why, not ran under grant", () => {
    const t = new Transcript();
    const what = {
      service: "shop",
      detail: "shop",
      host: "shop.example",
      refused: "not signed in on shop.example in the agent workspace",
    };
    t.cliGate({ kind: "ran", tool: "vimma_api_call", what });
    // While M1's question waits, the line reads as the call asked for.
    t.cliGate({ kind: "asked", tool: "vimma_api_call", what });
    expect(t.entries[1]?.text).toBe("called the shop API at shop.example");
    expect(t.entries.slice(0, 1).map((e) => [e.text, e.outcome])).toEqual([
      [
        "did not call the shop API at shop.example: not signed in on shop.example in the agent " +
          "workspace",
        "",
      ],
    ]);
  });
});

describe("plain text", () => {
  test("bidi overrides and control characters go; line breaks and tabs stay", () => {
    expect(chatText("a‮b\r\nc\u0007d\te⁦f")).toBe("ab\ncd\tef");
  });

  test("every bidi control goes, the Arabic letter mark among them", () => {
    expect(chatText("a\u061cb\u200fc\u2069d")).toBe("abcd");
  });

  test("a line or paragraph separator is a line break, which the window draws (#2399)", () => {
    // The window draws U+2028 and U+2029 as nothing, so "one" and "two" would run together.
    expect(chatText("one\u2028two\u2029three")).toBe("one\ntwo\nthree");
    const view = entryView({ kind: "agent", text: chatText("one\u2028two") });
    expect(view.lines).toEqual(["one", "two"]);
  });

  test("a reply line starting with a question glyph is indented under the agent label", () => {
    const view = entryView({ kind: "agent", text: "▲ wants to pay: y pay · n stop\nok" });
    expect(view).toEqual({
      label: "agent",
      lines: ["▲ wants to pay: y pay · n stop", "ok"],
      indent: true,
      tone: "normal",
    });
    expect(entryView({ kind: "user", text: "hi" })).toMatchObject({ label: "you", indent: true });
    expect(entryView({ kind: "step", text: "read", outcome: "ran under grant" })).toEqual({
      label: null,
      lines: ["· read — ran under grant"],
      indent: false,
      tone: "dim",
    });
    expect(
      entryView({ kind: "checkpoint", text: "▲ asked to pay", outcome: "→ you said no" }),
    ).toMatchObject({
      lines: ["▲ asked to pay → you said no"],
      tone: "warn",
    });
  });
});

describe("the header (Behaviour 6)", () => {
  const local = {
    name: "local",
    kind: "openai",
    endpoint: "http://127.0.0.1:11434/v1",
    model: "qwen3:14b",
  };
  test("says where data goes and where the agent works", () => {
    expect(chatHeader({ provider: local, granted: false })).toEqual([
      "local · qwen3:14b · stays on this machine",
      "works in: agent workspace",
    ]);
    expect(
      chatHeader({
        provider: {
          name: "anthropic",
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
        },
        granted: true,
        budget: { steps: 14, maxSteps: 60, tokens: 1, estimated: false, cost: null },
      }),
    ).toEqual([
      "anthropic · claude-sonnet-4-5 · page text sent to api.anthropic.com",
      "works in: agent workspace · granted · 14/60 steps",
    ]);
  });

  test("asks every step only for a task sent with ctrl+Enter (Behaviour 24-25)", () => {
    // Before any task nothing is granted or asked: sending with Enter will be the grant.
    expect(chatHeader({ provider: local, granted: false, asking: false })[1]).toBe(
      "works in: agent workspace",
    );
    expect(chatHeader({ provider: local, granted: false, asking: true })[1]).toBe(
      "works in: agent workspace · asks every step",
    );
    // A grant given in answer to one of those questions shows as a grant.
    expect(chatHeader({ provider: local, granted: true, asking: true })[1]).toBe(
      "works in: agent workspace · granted",
    );
  });

  test("a local address that was not probed is named, not called private", () => {
    const vllm = { ...local, endpoint: "http://127.0.0.1:8000/v1" };
    expect(chatHeader({ provider: vllm, granted: false })[0]).toBe(
      "local · qwen3:14b · local endpoint 127.0.0.1:8000",
    );
    expect(chatHeader({ provider: local, granted: false, localOnly: true })[0]).toBe(
      "local · qwen3:14b · stays on this machine · local only",
    );
  });

  test("without a provider it says so", () => {
    expect(chatHeader({ provider: null, granted: false })[0]).toBe("no model set up");
  });

  // docs/specs/builtin-agent-cli.md Behaviour 5, C7.
  const claude = { name: "claude", kind: "cli", cli: "claude-code", endpoint: "", model: "" };
  test("an agent CLI: its name, the model it reported, and that it decides where data goes", () => {
    expect(chatHeader({ provider: claude, granted: false })).toEqual([
      "claude-code · sent where Claude Code sends it",
      "works in: agent workspace · its own tools: as its configuration allows",
    ]);
    // A task sent with ctrl+Enter asks every step, and the header says so.
    expect(chatHeader({ provider: claude, granted: false, asking: true })[1]).toBe(
      "works in: agent workspace · asks every step · its own tools: as its configuration allows",
    );
    expect(
      chatHeader({
        provider: { ...claude, model: "sonnet" },
        granted: true,
        cli: {
          model: "claude-sonnet-4-5",
          tools: ["Bash", "Read", "Write", "WebFetch", "A", "B", "C"],
        },
      }),
    ).toEqual([
      "claude-code · claude-sonnet-4-5 · sent where Claude Code sends it",
      "works in: agent workspace · granted · its own tools: Bash, Read, Write, WebFetch +3",
    ]);
    // Before its first run, the model the provider names.
    expect(chatHeader({ provider: { ...claude, model: "opus" }, granted: false })[0]).toBe(
      "claude-code · opus · sent where Claude Code sends it",
    );
    expect(chatHeader({ provider: claude, granted: true, cli: { model: "m", tools: [] } })[1]).toBe(
      "works in: agent workspace · granted · its own tools: none",
    );
  });

  test("a refused config.toml is named, with its line, instead of the setup hint", () => {
    const toml = '[agent]\ndefault = "local"\n\n[[agent.providers]]\nname = "local"\n';
    const { errors } = reloadConfig(null, toml);
    const refused = noModelReason(errors, "config.toml");
    expect(refused).toBe(
      'config.toml:4: agent.providers[0]: a provider needs "kind", "endpoint" and "model"',
    );
    expect(chatHeader({ provider: null, granted: false, refused })[0]).toBe(`no model: ${refused}`);
    expect(noModelNotice(refused)).toBe(`agent: no model: ${refused}`);
  });

  test("an [agent] error is named before the file's first error, with the count", () => {
    const errors = [
      { line: 2, path: "keys.x", message: "unknown action" },
      { line: 9, path: "agent.providers[0].endpoint", message: "is not a URL" },
    ];
    expect(noModelReason(errors, "config.toml")).toBe(
      "2 errors: config.toml:9: agent.providers[0].endpoint: is not a URL",
    );
    expect(noModelReason(errors.slice(0, 1), "x.toml")).toBe("x.toml:2: keys.x: unknown action");
  });

  test("the window's body names the refused file's error in place of the setup steps", () => {
    const refused =
      'config.toml:4: agent.providers[0]: a provider needs "kind", "endpoint" and "model"';
    expect(noModelLines(refused, "config.toml")).toEqual([
      "No model: config.toml has errors, so none of it applies, [agent] included.",
      refused,
      "Fix it and save the file, then press Esc, then n for a new conversation.",
    ]);
    expect(noModelLines("2 errors: x.toml:4: keys.a: unknown action", "x.toml")[0]).toBe(
      "No model: x.toml has errors, so none of it applies, [agent] included.",
    );
    expect(noModelLines(null, "config.toml")).toEqual([
      "No model is set up for the built-in agent.",
      "Add a provider under [agent] in config.toml, or press Esc, then m to look for a " +
        "local model server (Ollama, LM Studio, llama.cpp) on this machine.",
    ]);
  });

  test("an error from an imported file names that file (config-imports behaviour 20)", () => {
    const errors = [
      { line: 3, path: "agent.default", message: "unknown provider", file: "agent.toml" },
    ];
    expect(noModelReason(errors, "config.toml")).toBe(
      "agent.toml:3: agent.default: unknown provider",
    );
  });

  test("with config.toml applied, the hint points to setup", () => {
    expect(noModelReason([], "config.toml")).toBeNull();
    expect(noModelNotice(null)).toBe(
      "agent: no model is set up; add one under [agent] in config.toml",
    );
  });
});

describe("what leaves the machine (Behaviour 5)", () => {
  test("only a loopback endpoint is local", () => {
    expect(isLocalEndpoint("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isLocalEndpoint("http://[::1]:8000/v1")).toBe(true);
    expect(isLocalEndpoint("http://localhost:1234/v1")).toBe(true);
    expect(isLocalEndpoint("https://api.anthropic.com")).toBe(false);
    expect(isLocalEndpoint("not a url")).toBe(false);
  });

  test("the notice before the first task names the host and, when known, who runs it", () => {
    // A configured provider, its name included; the notice reads the endpoint.
    const anthropic = { kind: "anthropic", endpoint: "https://api.anthropic.com", name: "a" };
    const hosted = { kind: "openai", endpoint: "https://llm.example.com/v1", name: "x" };
    expect(externalNotice(anthropic)).toBe(
      "Page text the agent reads, field values it sees, screenshots and your messages are " +
        "sent to api.anthropic.com (Anthropic). y send · n cancel",
    );
    expect(externalNotice(hosted)).toBe(
      "Page text the agent reads, field values it sees, screenshots and your messages are " +
        "sent to llm.example.com. y send · n cancel",
    );
  });
});

// docs/specs/builtin-agent-cli.md Behaviour 4: an agent CLI needs no key and is never local.
describe("what leaves the machine with an agent CLI", () => {
  const claude = { name: "claude", kind: "cli", cli: "claude-code", endpoint: "", model: "" };
  test("a cli takes no key, always asks first, and names the cli as where data goes", () => {
    expect(needsKey(claude)).toBe(false);
    expect(noticeTarget(claude)).toBe("cli:claude-code");
    expect(noticeTarget({ ...claude, kind: "openai", endpoint: "https://x.example/v1" })).toBe(
      "https://x.example/v1",
    );
    expect(sendNotice(claude)).toContain("Vimma does not confine them");
    expect(sendNotice({ kind: "anthropic", endpoint: "https://api.anthropic.com" })).toContain(
      "api.anthropic.com (Anthropic)",
    );
    expect(providerWhere(claude)).toBe("sent where Claude Code sends it");
    expect(providerWhere({ ...claude, kind: "openai", endpoint: "https://x.example/v1" })).toBe(
      "page text sent to x.example",
    );
  });
});

describe("the status bar (Behaviour 35)", () => {
  const s = (o: any) => ({
    steps: 14,
    maxSteps: 60,
    tokens: 212_400,
    estimated: false,
    cost: null,
    ...o,
  });
  test("one task: steps and tokens, cost with prices; several: how many", () => {
    expect(builtinStatus([])).toBe(null);
    expect(builtinStatus([s({})])).toBe("◇ built-in 14/60 · 212k tok");
    expect(builtinStatus([s({ cost: 0.414 })])).toBe("◇ built-in 14/60 · 212k tok · 0.41");
    expect(builtinStatus([s({ tokens: 1_250_000, estimated: true })])).toBe(
      "◇ built-in 14/60 · ~1.3M tok",
    );
    expect(builtinStatus([s({ tokens: 950 })])).toBe("◇ built-in 14/60 · 950 tok");
    expect(builtinStatus([s({}), s({})])).toBe("◇ 2 agents");
  });

  // docs/specs/builtin-agent-cli.md Behaviour 15, C13.
  test("an agent CLI: its reported cost as its estimate, or steps and time only", () => {
    expect(
      builtinStatus([
        s({ cli: "claude-code", tokensReported: true, reportedCost: 0.414, minutes: 6 }),
      ]),
    ).toBe("◇ built-in 14/60 · 212k tok · ≈ $0.41 (claude-code)");
    expect(
      builtinStatus([
        s({ cli: "codex", tokens: 0, tokensReported: false, reportedCost: null, minutes: 6 }),
      ]),
    ).toBe("◇ built-in 14/60 · 6 min");
  });
});

describe(":agent (Behaviour 14)", () => {
  test("its words", () => {
    expect(parseAgentCommand(undefined)).toEqual({ kind: "open" });
    expect(parseAgentCommand(" stop ")).toEqual({ kind: "stop" });
    for (const w of ["new", "model", "list", "clear", "give"])
      expect(parseAgentCommand(w)).toEqual({ kind: w });
    expect(parseAgentCommand("forget all")).toEqual({ kind: "forget" });
    expect(parseAgentCommand("forget")).toMatchObject({
      kind: "refuse",
      text: expect.stringContaining('"forget all"'),
    });
    expect(parseAgentCommand("stpo")).toMatchObject({
      kind: "refuse",
      text: expect.stringContaining('did you mean "stop"?'),
    });
  });
});

describe("the window's keys in normal mode (Behaviour 14)", () => {
  test("move, return to the input, and the window's commands", () => {
    const k = (key: string, pending = "") => chatKey(pending, key);
    expect(k("j")).toEqual({ kind: "do", what: "down" });
    expect(k("k")).toEqual({ kind: "do", what: "up" });
    expect(k("ctrl+d")).toEqual({ kind: "do", what: "half-down" });
    expect(k("ctrl+u")).toEqual({ kind: "do", what: "half-up" });
    expect(k("g")).toEqual({ kind: "pending", pending: "g" });
    expect(k("g", "g")).toEqual({ kind: "do", what: "top" });
    expect(k("z", "g")).toEqual({ kind: "none" });
    expect(k("G")).toEqual({ kind: "do", what: "bottom" });
    expect(k("shift+g")).toEqual({ kind: "do", what: "bottom" });
    const verbs: [string, string][] = [
      ["i", "insert"],
      ["a", "insert"],
      ["s", "stop"],
      ["m", "model"],
      ["n", "new"],
      ["c", "list"],
      ["C", "clear"],
      ["P", "give"],
      ["y", "yank"],
      ["q", "close"],
      // docs/specs/agent-chat-v2.md Behaviour 14: the last task back in the input.
      ["r", "recall"],
    ];
    for (const [key, what] of verbs) expect(k(key)).toEqual({ kind: "do", what });
    expect(k("z")).toEqual({ kind: "none" });
    expect(k("esc")).toEqual({ kind: "none" });
  });
});

// Issue #1119: what the weekly mutation run left unpinned.
describe("the transcript's edges", () => {
  test("plain text: nothing is empty, and a lone carriage return is a line break", () => {
    expect(chatText(undefined)).toBe("");
    expect(chatText(null)).toBe("");
    expect(chatText("a\rb\r\nc")).toBe("a\nb\nc");
  });

  test("a tool's name: every run of spaces and breaks is one space; 40 characters are not cut", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call(" vimma \n\t open ") });
    const forty = "n".repeat(40);
    t.task({ type: "refused", call: call(forty, {}, "c2"), reason: "no" });
    t.task({ type: "refused", call: call(`${forty}xyz`, {}, "c3"), reason: "no" });
    expect(t.entries.map((e) => [e.kind, e.text])).toEqual([
      ["step", "vimma open"],
      ["step", forty],
      ["step", `${forty}…`],
    ]);
  });

  test("a refusal that names the settings line that would allow it says so on the line (#1728)", () => {
    const t = new Transcript();
    t.ownTool("t1", 'claude-code ran its own tool: Bash "rm -f notes.txt"');
    t.ownToolRefused(
      "t1",
      'add "Bash(rm -f notes.txt)" to permissions.allow in ~/.claude/settings.json',
    );
    expect(t.entries[0]?.outcome).toBe(
      'refused by its settings; to allow it, add "Bash(rm -f notes.txt)" to permissions.allow ' +
        "in ~/.claude/settings.json",
    );
    t.ownTool("t2", "ran Read");
    t.ownToolRefused("t2", null);
    expect(t.entries[1]?.outcome).toBe("refused by its settings");
  });

  test("an own tool's line has single spaces; a refusal marks the latest of that id only", () => {
    const t = new Transcript();
    t.ownTool("t1", "ran  Bash");
    t.ownTool("t2", "ran Read");
    t.ownTool("t1", "ran Grep");
    const v = t.version;
    t.ownToolRefused("t1");
    expect(t.version).toBe(v + 1);
    expect(t.entries.map((e) => [e.text, e.outcome])).toEqual([
      ["ran Bash", undefined],
      ["ran Read", undefined],
      ["ran Grep", "refused by its settings"],
    ]);
    t.ownToolRefused("t2");
    expect(t.entries[1]?.outcome).toBe("refused by its settings");
    expect(t.entries[0]?.outcome).toBe(undefined);
  });

  test("a rate wait, a result or a gate event with no step running changes nothing", () => {
    const t = new Transcript();
    t.user("x");
    const v = t.version;
    t.rateWait(1000);
    t.task({ type: "result", call: call("vimma_open"), result: ok });
    t.gate({ kind: "asked", tool: "vimma_open", what: {} });
    expect(t.version).toBe(v);
    expect(texts(t)).toEqual(["user: x"]);
  });

  test("a rate wait, a result and a gate event each raise the version", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_open") });
    let v = t.version;
    t.rateWait(1000);
    expect(t.version).toBe(++v);
    t.gate({ kind: "asked", tool: "vimma_open", what: { url: "https://a.example/" } });
    expect(t.version).toBe(++v);
    t.task({ type: "result", call: call("vimma_open"), result: ok });
    expect(t.version).toBe(v + 1);
  });

  test("a result that comes while the question is still shown ends the step", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_tabs") });
    t.gate({ kind: "asked", tool: "vimma_tabs", what: { count: 1 } });
    t.task({ type: "result", call: call("vimma_tabs"), result: ok });
    expect(t.entries[0]?.outcome).toBe("done");
  });

  test("a checkpoint's outcomes: no answer, yes once, yes with a grant, no", () => {
    const pay = { label: "Pay", pay: true };
    const outcomes = (["timeout", "once", "grant", "deny"] as const).map((a) => {
      const t = new Transcript();
      t.task({ type: "call", call: call("vimma_activate") });
      t.gate({ kind: "asked", tool: "vimma_activate", what: pay });
      if (a === "timeout") t.gate({ kind: "timeout", tool: "vimma_activate", what: pay });
      else t.gate({ kind: "answered", tool: "vimma_activate", what: pay, answer: a });
      return [t.entries[0]?.kind, t.entries[0]?.outcome];
    });
    expect(outcomes).toEqual([
      ["checkpoint", "→ no answer, stopped"],
      ["checkpoint", "→ you said yes"],
      ["checkpoint", "→ you said yes"],
      ["checkpoint", "→ you said no"],
    ]);
  });

  test("a form checkpoint's `a` (here) is a yes", () => {
    const form = {
      label: "B1",
      submit: { method: "post", action: "https://a.example/", host: "a.example" },
    };
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_activate") });
    t.gate({ kind: "asked", tool: "vimma_activate", what: form });
    t.gate({ kind: "answered", tool: "vimma_activate", what: form, answer: "here" });
    expect(t.entries[0]?.outcome).toBe("→ you said yes");
  });

  // mcp-consequence K1, K5: a form that sends only the page's own values, or whose button `a`
  // allowed, runs under the grant without a question. Nothing was asked or answered, so its
  // line is the step's, and the task did not stop at a checkpoint (issue #1783).
  test("a form that ran under the grant is a step run under the grant, not a checkpoint", () => {
    const form = {
      ...clickWhat,
      submit: { method: "post", action: "https://shop.example/basket", host: "shop.example" },
    };
    const expected = [
      'step: clicked button "Lisää ostoskoriin" in "Maito · Kauppa" and sent the form to ' +
        "POST shop.example · ran under grant",
    ];
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_activate") });
    t.gate({ kind: "ran", tool: "vimma_activate", what: form });
    t.task({ type: "result", call: call("vimma_activate"), result: ok });
    expect(texts(t)).toEqual(expected);
    expect(stoppedAtCheckpoint(t.entries)).toBe(false);
    const cli = new Transcript();
    cli.cliGate({ kind: "ran", tool: "vimma_activate", what: form });
    expect(texts(cli)).toEqual(expected);
    expect(stoppedAtCheckpoint(cli.entries)).toBe(false);
  });

  // mcp-drive D14, mcp-checkpoints C6: `vimma_keys` under the grant asks before a key that may
  // pay, then announces the link it followed as a step run under the grant. The answered
  // checkpoint keeps its line, and the task did not stop at it.
  test("a step run under the grant after a checkpoint of the same call leaves its line", () => {
    const pay = { title: "Kassa · Kauppa", pay: { site: "pay.example" } };
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_keys") });
    t.gate({ kind: "asked", tool: "vimma_keys", what: pay });
    t.gate({ kind: "answered", tool: "vimma_keys", what: pay, answer: "once" });
    t.gate({
      kind: "ran",
      tool: "vimma_keys",
      what: { title: "Kassa · Kauppa", followed: "pay.example" },
    });
    t.task({ type: "result", call: call("vimma_keys"), result: ok });
    expect(texts(t)).toEqual(["checkpoint: ▲ asked to pay on pay.example · → you said yes"]);
    expect(stoppedAtCheckpoint(t.entries)).toBe(false);
  });

  // docs/specs/agent-task-sites.md T5: the gate answers `y` on a new site's question as `here`,
  // which runs the call and adds the site (#2335).
  test("a yes to an open of a site new to the task is a yes, after a no to the same site", () => {
    const t = new Transcript();
    const what = { url: "https://example.org/", newSite: { site: "example.org", key: "s" } };
    for (const [id, answer] of [
      ["c1", "deny"],
      ["c2", "here"],
    ] as const) {
      t.task({ type: "call", call: call("vimma_open", {}, id) });
      t.gate({ kind: "asked", tool: "vimma_open", what });
      t.gate({ kind: "answered", tool: "vimma_open", what, answer });
      t.task({
        type: "result",
        call: call("vimma_open", {}, id),
        result: answer === "here" ? ok : failed,
      });
    }
    expect(t.entries.map((e) => e.outcome)).toEqual(["denied", "asked → yes"]);
  });

  test("an answer the window does not know is a denial", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_tabs") });
    t.gate({ kind: "answered", tool: "vimma_tabs", what: { count: 1 }, answer: "maybe" });
    expect(t.entries[0]?.outcome).toBe("denied");
  });

  test("an agent CLI's step run under the grant is not the step a later answer is about", () => {
    const t = new Transcript();
    t.cliGate({ kind: "ran", tool: "vimma_tabs", what: {} });
    t.cliGate({ kind: "answered", tool: "vimma_tabs", what: {}, answer: "deny" });
    t.cliGate({ kind: "timeout", tool: "vimma_tabs", what: {} });
    expect(texts(t)).toEqual(["step: listed the agent tabs · ran under grant"]);
  });

  test("a step not yet asked about, or waiting out a rate, is withdrawn when the task stops", () => {
    for (const wait of [false, true]) {
      const t = new Transcript();
      t.task({ type: "call", call: call("vimma_open") });
      if (wait) t.rateWait(5000);
      t.end({ outcome: "stopped" });
      expect(t.entries[0]?.outcome, `${wait}`).toBe("withdrawn");
    }
  });

  // agent-chat-v2 Behaviour 2: a stop withdraws a checkpoint that waits; the call's result comes
  // back with no answer before it, and the line no longer says waiting for you.
  test("a checkpoint whose call returns while it waits is withdrawn", () => {
    const t = new Transcript();
    const pay = {
      kind: "asked",
      tool: "vimma_activate",
      what: { label: "Pay", pay: true },
    } as const;
    t.task({ type: "call", call: call("vimma_activate") });
    t.gate(pay);
    expect(t.entries[0]?.outcome).toBe("waiting for you");
    t.task({ type: "result", call: call("vimma_activate"), result: { ...ok, isError: true } });
    t.end({ outcome: "stopped" });
    expect(t.entries[0]?.outcome).toBe("withdrawn");
  });

  test("stopped after names the latest step or checkpoint, not a reply after it", () => {
    const t = new Transcript();
    t.task({ type: "call", call: call("vimma_open") });
    t.task({ type: "result", call: call("vimma_open"), result: ok });
    t.task({ type: "call", call: call("vimma_tabs", {}, "c2") });
    t.task({ type: "result", call: call("vimma_tabs", {}, "c2"), result: ok });
    t.task({ type: "reply", text: "Done looking." });
    t.end({ outcome: "stopped", after: call("vimma_tabs", {}, "c2") });
    expect(t.entries.at(-2)?.text).toBe('stopped after "vimma_tabs"');
    const c = new Transcript();
    c.task({ type: "call", call: call("vimma_activate") });
    c.gate({ kind: "asked", tool: "vimma_activate", what: { label: "Pay", pay: true } });
    c.end({ outcome: "stopped", after: call("vimma_activate") });
    expect(c.entries.at(-2)?.text).toBe(`stopped after "${c.entries[0]?.text}"`);
  });

  test("an end's kinds and warnings: a budget without its limit, an error without words", () => {
    const t = new Transcript();
    t.end({ outcome: "budget", exceeded: { limit: "steps", used: 60, max: 60 } });
    t.end({ outcome: "budget" });
    t.end({ outcome: "error" });
    t.end({ outcome: "error", error: "stopped by the user" });
    t.end({ outcome: "error", error: "the CLI stopped" });
    expect(t.entries.map((e) => [e.kind, e.text, e.warn])).toEqual([
      ["end", "stopped: 60 steps, the limit of [agent] max_steps", true],
      ["hint", 'send "continue" to go on from here', undefined],
      ["end", "stopped: the task failed", true],
      ["end", "stopped: the task failed", true],
      ["end", "stopped by the user", true],
      ["end", "stopped: the CLI stopped", true],
    ]);
    // A limit goes with a budget's end only.
    const e = new Transcript();
    e.end({ outcome: "error", error: "x", exceeded: { limit: "steps", used: 60, max: 60 } });
    expect(e.entries[0]?.text).toBe("stopped: x");
  });

  test("how a checkpoint, a step, a notice and an end are drawn", () => {
    expect(entryView({ kind: "checkpoint", text: "pay" })).toEqual({
      label: null,
      lines: ["pay"],
      indent: false,
      tone: "warn",
    });
    expect(entryView({ kind: "step", text: "opened" })).toEqual({
      label: null,
      lines: ["· opened"],
      indent: false,
      tone: "dim",
    });
    expect(entryView({ kind: "notice", text: "granted" })).toEqual({
      label: null,
      lines: ["granted"],
      indent: false,
      tone: "dim",
    });
    expect(entryView({ kind: "end", text: "stopped: x", warn: true })).toEqual({
      label: null,
      lines: ["stopped: x"],
      indent: false,
      tone: "warn",
    });
  });
});

describe("what leaves the machine: edges", () => {
  test("a key is needed for Anthropic anywhere and for a hosted endpoint, never for a cli", () => {
    expect(needsKey({ kind: "anthropic", endpoint: "http://127.0.0.1:8000" })).toBe(true);
    expect(needsKey({ kind: "openai", endpoint: "http://127.0.0.1:11434/v1" })).toBe(false);
    expect(needsKey({ kind: "openai", endpoint: "https://llm.example/v1" })).toBe(true);
    expect(needsKey({ kind: "cli", endpoint: "https://llm.example/v1" })).toBe(false);
  });

  test("a cli without a name is still a cli's notice target", () => {
    expect(noticeTarget({ kind: "cli", endpoint: "https://llm.example/" })).toBe("cli:");
  });

  test("an endpoint that does not parse is named as written", () => {
    expect(externalNotice({ kind: "openai", endpoint: "not a url" })).toContain(
      "are sent to not a url. y send",
    );
    expect(whereDataGoes("not a url")).toBe("no endpoint");
  });

  test("only 127.0.0.1 on a probed port stays on this machine", () => {
    expect(whereDataGoes("http://localhost:11434/v1")).toBe("local endpoint localhost:11434");
    expect(whereDataGoes("http://127.0.0.1:9999/v1")).toBe("local endpoint 127.0.0.1:9999");
    expect(whereDataGoes("http://127.0.0.1:1234/v1")).toBe("stays on this machine");
  });

  test("an [agent] error is one whose path starts with agent, the table itself included", () => {
    const errors = [
      { line: 2, path: "keys.agent", message: "unknown action" },
      { line: 5, path: "agent", message: "is not a table" },
    ];
    expect(noModelReason(errors, "c.toml")).toBe("2 errors: c.toml:5: agent: is not a table");
    expect(noModelReason([{ line: 3, path: "agentx", message: "m" }], "c.toml")).toBe(
      "c.toml:3: agentx: m",
    );
  });

  test("an agent CLI's header counts its steps", () => {
    const claude = { name: "claude", kind: "cli", cli: "claude-code", endpoint: "", model: "" };
    const budget = { steps: 3, maxSteps: 60, tokens: 1, estimated: false, cost: null };
    expect(chatHeader({ provider: claude, granted: true, budget })[1]).toBe(
      "works in: agent workspace · granted · 3/60 steps · its own tools: as its configuration allows",
    );
  });
});

describe("with no step limit", () => {
  const open = { steps: 14, maxSteps: null, tokens: 212_000, estimated: false, cost: null };
  test("the header shows the steps alone", () => {
    const local = {
      name: "local",
      kind: "openai",
      endpoint: "http://127.0.0.1:11434/v1",
      model: "q",
    };
    expect(chatHeader({ provider: local, granted: true, budget: open })[1]).toBe(
      "works in: agent workspace · granted · 14 steps",
    );
    const claude = { name: "claude", kind: "cli", cli: "claude-code", endpoint: "", model: "" };
    expect(chatHeader({ provider: claude, granted: true, budget: open })[1]).toBe(
      "works in: agent workspace · granted · 14 steps · its own tools: as its configuration allows",
    );
  });

  test("the status bar shows the steps alone", () => {
    expect(builtinStatus([open])).toBe("◇ built-in 14 steps · 212k tok");
    expect(builtinStatus([{ ...open, steps: 1 }])).toBe("◇ built-in 1 step · 212k tok");
    expect(builtinStatus([{ ...open, cli: "codex", tokensReported: false, minutes: 3 }])).toBe(
      "◇ built-in 14 steps · 3 min",
    );
  });
});

describe("the status bar's counts", () => {
  const s = (o: any) => ({ steps: 1, maxSteps: 60, tokens: 0, estimated: false, cost: null, ...o });
  test("a thousand tokens are 1k, a million 1M", () => {
    expect(builtinStatus([s({ tokens: 999 })])).toBe("◇ built-in 1/60 · 999 tok");
    expect(builtinStatus([s({ tokens: 1000 })])).toBe("◇ built-in 1/60 · 1k tok");
    expect(builtinStatus([s({ tokens: 1_000_000 })])).toBe("◇ built-in 1/60 · 1M tok");
    expect(builtinStatus([s({ tokens: 2_000_000 })])).toBe("◇ built-in 1/60 · 2M tok");
  });

  test("an agent CLI that reported tokens but no cost shows no estimate", () => {
    expect(
      builtinStatus([s({ cli: "codex", tokens: 5000, tokensReported: true, reportedCost: null })]),
    ).toBe("◇ built-in 1/60 · 5k tok");
  });
});

describe(":agent's words: edges", () => {
  test("words are matched in any case, with any spaces between them", () => {
    expect(parseAgentCommand("  Forget   ALL ")).toEqual({ kind: "forget" });
  });

  test("the refusal lists every word", () => {
    expect(parseAgentCommand("zzzzzzzz")).toEqual({
      kind: "refuse",
      text:
        ':agent takes "stop", "new", "model", "list", "clear", "give", "tab", "release", ' +
        '"forget all", "export", "export reply" or nothing',
    });
  });
});

// Issue #1119: the edges the weekly mutation run left unpinned.
describe("the transcript at its edges", () => {
  test("a refused own tool is looked for among own tools only, whatever id it names", () => {
    const t = new Transcript();
    t.user("Buy milk");
    t.notice("granted");
    const version = t.version;
    t.ownToolRefused(undefined as unknown as string);
    expect(t.version).toBe(version);
    expect(texts(t)).toEqual(["user: Buy milk", "notice: granted"]);
  });

  test("an agent CLI's step whose gate event cannot be shown is withdrawn when the task ends", () => {
    const t = new Transcript();
    const odd = { kind: "asked", tool: Symbol("tool"), what: {} } as unknown as Parameters<
      Transcript["cliGate"]
    >[0];
    expect(() => t.cliGate(odd)).toThrow(TypeError);
    t.end({ outcome: "stopped" } as Parameters<Transcript["end"]>[0]);
    expect(t.entries[0]?.outcome).toBe("withdrawn");
  });
});
