// A CLI's line over the 1 MiB limit (docs/specs/builtin-agent-cli.md C8, decision 8; security M59):
// a tool's result the CLI echoes back, such as a screenshot's image, is skipped without being
// held whole, and the task goes on; a line the chat needs (a reply, a tool call, the run's start
// or end) still ends the run, with what to do next. The run's 64 MiB bound holds throughout.
import { describe, expect, test } from "vitest";
import {
  CLI_STREAM_LIMITS,
  ClaudeStream,
  CodexStream,
  GeminiStream,
  VibeStream,
} from "../src/agent/agent-cli.ts";

const LIMIT = CLI_STREAM_LIMITS.line;
/** Base64 of a screenshot: the largest vimma_screenshot sends is 700 KiB (AGENT_SCREENSHOT). */
const IMAGE = "iVBORw0KGgo".padEnd(700 * 1024, "A");
const CHUNK = 64 * 1024;

/** `text` pushed in 64 KiB pieces, as a pipe gives it; the events and the largest buffer. */
function feed(s: { push(c: string): unknown[]; end(): unknown[]; buffer: string }, text: string) {
  const out: unknown[] = [];
  let held = 0;
  for (let i = 0; i < text.length; i += CHUNK) {
    out.push(...s.push(text.slice(i, i + CHUNK)));
    held = Math.max(held, s.buffer.length);
  }
  out.push(...s.end());
  return { out, held };
}
const jsonl = (lines: unknown[]) => lines.map((l) => `${JSON.stringify(l)}\n`).join("");

const claudeInit = {
  type: "system",
  subtype: "init",
  model: "claude-x",
  claude_code_version: "2.1.303",
  tools: ["Bash"],
  mcp_servers: [{ name: "vimma", status: "connected" }],
};
const claudeReply = {
  type: "assistant",
  message: { content: [{ type: "text", text: "The page shows a cat." }] },
};
const claudeResult = { type: "result", subtype: "success", is_error: false, result: "ok" };
/** Claude Code's echo of a tool's result: the content, and again as `tool_use_result`. */
const screenshotEcho = (data = IMAGE) => {
  const content = [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
  return {
    type: "user",
    message: { role: "user", content: [{ tool_use_id: "t1", type: "tool_result", content }] },
    parent_tool_use_id: null,
    session_id: "s",
    tool_use_result: content,
  };
};

describe("claude-code: a line over 1 MiB (C8)", () => {
  test("a screenshot's result echoed back is skipped and the task goes on", () => {
    const echo = screenshotEcho();
    expect(JSON.stringify(echo).length).toBeGreaterThan(LIMIT);
    const s = new ClaudeStream();
    const { out, held } = feed(s, jsonl([claudeInit, echo, claudeReply, claudeResult]));
    expect(out.map((e) => (e as { type: string }).type)).toEqual(["init", "reply", "result"]);
    expect(out).not.toContainEqual(expect.objectContaining({ type: "fail" }));
    expect(s.ignored).toBe(1);
    // Never more of the long line than the limit and one piece of the pipe.
    expect(held).toBeLessThanOrEqual(LIMIT + CHUNK);
  });

  test("the event's kind is read wherever its key is, escaped or not", () => {
    const rest: Record<string, unknown> = { ...screenshotEcho() };
    delete rest.type;
    const last = JSON.stringify({ ...rest, type: "user" });
    const escaped = JSON.stringify(screenshotEcho()).replace(
      '"type":"user"',
      '"type":"us\\u0065r"',
    );
    // A kind inside the content, or in a string, is not the event's.
    const decoy = JSON.stringify({
      message: { content: [{ type: "assistant", text: `"type":"assistant"${IMAGE}` }] },
      type: "user",
      tool_use_result: IMAGE,
    });
    for (const line of [last, escaped, decoy]) {
      const s = new ClaudeStream();
      const { out } = feed(s, `${line}\n${JSON.stringify(claudeReply)}\n`);
      expect(out).toEqual([{ type: "reply", text: "The page shows a cat." }]);
    }
  });

  test("a message over 1 MiB ends the run with what to do next", () => {
    const long = {
      type: "assistant",
      message: { content: [{ type: "text", text: "a".repeat(LIMIT) }] },
    };
    const s = new ClaudeStream();
    const { out } = feed(s, jsonl([claudeInit, long, claudeReply]));
    expect(out).toEqual([
      expect.objectContaining({ type: "init" }),
      {
        type: "fail",
        error:
          "claude-code wrote a message over 1 MiB, more than Vimma reads: " +
          "ask for a shorter answer or smaller steps",
      },
    ]);
  });

  test("a result, a start or a line of no known kind over 1 MiB ends the run", () => {
    const fail = {
      type: "fail",
      error:
        "claude-code wrote a line over 1 MiB, more than Vimma reads: " +
        "try the task again, and report it if it repeats",
    };
    const pad = "p".repeat(LIMIT);
    for (const line of [
      { ...claudeResult, result: pad },
      { ...claudeInit, pad },
      { type: "system", subtype: "permission_denied", tool_use_id: "x", pad },
      { kind: "user", pad },
      { type: pad },
    ]) {
      expect(feed(new ClaudeStream(), jsonl([line])).out).toEqual([fail]);
    }
  });

  test("a long line that is not a JSON object ends the run before its end", () => {
    const s = new ClaudeStream();
    expect(s.push("x".repeat(LIMIT + 1))).toEqual([
      {
        type: "fail",
        error:
          "claude-code wrote a line over 1 MiB, more than Vimma reads: " +
          "try the task again, and report it if it repeats",
      },
    ]);
  });

  test("a long last line with no line feed is read at the end", () => {
    const s = new ClaudeStream();
    const { out } = feed(s, JSON.stringify(screenshotEcho()));
    expect(out).toEqual([]);
    expect(s.ignored).toBe(1);
  });
});

describe("the memory bound (C8, security M59)", () => {
  test("a 60 MiB line is skipped holding at most the limit, and 64 MiB still stops the run", () => {
    const s = new ClaudeStream();
    const piece = "A".repeat(CHUNK);
    let held = 0;
    s.push('{"type":"user","tool_use_result":"');
    for (let i = 0; i < (60 * 1024 * 1024) / CHUNK; i++) {
      expect(s.push(piece)).toEqual([]);
      held = Math.max(held, s.buffer.length);
    }
    expect(s.push('"}\n')).toEqual([]);
    expect(held).toBeLessThanOrEqual(LIMIT + CHUNK);
    expect(s.push(`${JSON.stringify(claudeReply)}\n`)).toEqual([
      { type: "reply", text: "The page shows a cat." },
    ]);
    // A second line of the kind skipped: the run's whole output is still bounded.
    s.push('{"type":"user","tool_use_result":"');
    let failed: unknown = null;
    for (let i = 0; i < 100 && !failed; i++) {
      failed = s.push(piece).find((e) => e.type === "fail") ?? null;
    }
    expect(failed).toEqual({ type: "fail", error: "claude-code wrote over 64 MiB" });
  });

  test("keys and values the reader keeps are cut short, however long", () => {
    const s = new ClaudeStream();
    const { out } = feed(
      s,
      `${JSON.stringify({ [`k${"k".repeat(LIMIT)}`]: 1, type: "user", v: "v".repeat(LIMIT) })}\n`,
    );
    expect(out).toEqual([]);
    expect(s.ignored).toBe(1);
  });
});

describe("what a long line's reader keeps (C8, security M59)", () => {
  test("a line of many keys keeps only the ones the readers use", () => {
    const s = new ClaudeStream();
    s.push('{"type":"user",');
    const keys = Array.from({ length: 20_000 }, (_, i) => `"k${i}":{"a":${i}},"f${i}":${i}`);
    for (let i = 0; i < keys.length; i += 1000) {
      expect(s.push(`${keys.slice(i, i + 1000).join(",")},`)).toEqual([]);
    }
    s.push(`"pad":"${"p".repeat(LIMIT)}"`);
    expect(Object.keys(s.long?.head ?? {})).toEqual(["type"]);
    expect(s.push("}\n")).toEqual([]);
    expect(s.ignored).toBe(1);
  });

  test("a line cut short, or with more after its object, ends the run", () => {
    const echo = JSON.stringify(screenshotEcho());
    const again =
      "claude-code wrote a line over 1 MiB, more than Vimma reads: " +
      "try the task again, and report it if it repeats";
    for (const text of [
      echo.slice(0, -2),
      `${echo.slice(0, -1)}\n`,
      `${echo}{}\n`,
      `${echo} x\n`,
    ]) {
      expect(feed(new ClaudeStream(), text).out).toEqual([{ type: "fail", error: again }]);
    }
    // White space after it is JSON still.
    expect(feed(new ClaudeStream(), `${echo}  \n`).out).toEqual([]);
  });
});

describe("codex: a line over 1 MiB (C8)", () => {
  const started = {
    type: "item.started",
    item: { id: "item_2", type: "command_execution", command: "ls" },
  };
  const completed = {
    type: "item.completed",
    item: { ...started.item, aggregated_output: "o".repeat(LIMIT), exit_code: 0 },
  };
  const vimma = {
    type: "item.completed",
    item: {
      id: "item_1",
      type: "mcp_tool_call",
      server: "vimma_chat",
      tool: "vimma_screenshot",
      result: {
        content: [
          { type: "image", data: IMAGE },
          { type: "image", data: IMAGE },
        ],
      },
    },
  };
  const reply = {
    type: "item.completed",
    item: { id: "item_3", type: "agent_message", text: "ok" },
  };

  test("a command's long output and Vimma's tool result are skipped", () => {
    const s = new CodexStream();
    const { out } = feed(s, jsonl([{ type: "thread.started" }, started, completed, vimma, reply]));
    expect(out.map((e) => (e as { type: string }).type)).toEqual(["init", "own-tool", "reply"]);
  });

  test("a long error keeps its short message for the run's end", () => {
    const s = new CodexStream();
    const error = { type: "error", message: "Reconnecting", detail: "d".repeat(LIMIT) };
    const { out } = feed(s, jsonl([{ type: "thread.started" }, error]));
    expect(out.at(-1)).toEqual(expect.objectContaining({ type: "result", error: "Reconnecting" }));
  });

  test("another server's call over 1 MiB still ends the run", () => {
    const other = { ...vimma, item: { ...vimma.item, server: "elsewhere" } };
    const { out } = feed(new CodexStream(), jsonl([other]));
    expect(out).toEqual([
      { type: "fail", error: "codex called an MCP server that is not Vimma's: elsewhere" },
    ]);
  });

  test("a reply over 1 MiB, or a command never started, ends the run", () => {
    const long = { ...reply, item: { ...reply.item, text: "a".repeat(LIMIT) } };
    expect(feed(new CodexStream(), jsonl([long])).out).toEqual([
      {
        type: "fail",
        error: "codex wrote a reply over 1 MiB, more than Vimma reads: ask for a shorter answer",
      },
    ]);
    expect(feed(new CodexStream(), jsonl([completed])).out).toEqual([
      {
        type: "fail",
        error: "codex wrote a tool call over 1 MiB, more than Vimma reads: ask for smaller steps",
      },
    ]);
  });
});

describe("gemini: a line over 1 MiB (C8)", () => {
  const use = {
    type: "tool_use",
    tool_name: "mcp_vimma_chat_vimma_screenshot",
    tool_id: "s1",
    parameters: {},
  };
  const result = { type: "tool_result", tool_id: "s1", status: "success", output: IMAGE + IMAGE };
  const piece = { type: "message", role: "assistant", content: "Looking", delta: true };
  const end = { type: "result", status: "success", stats: { input_tokens: 5, output_tokens: 1 } };

  test("Vimma's tool result is skipped, and the reply so far is kept", () => {
    const s = new GeminiStream();
    const { out } = feed(s, jsonl([{ type: "init" }, piece, use, result, end]));
    expect(out.map((e) => (e as { type: string }).type)).toEqual(["init", "reply", "result"]);
    expect(s.open.size).toBe(0);
  });

  test("another server's result over 1 MiB still ends the run", () => {
    const other = { ...use, tool_name: "mcp_elsewhere_fetch", tool_id: "o1" };
    const { out } = feed(new GeminiStream(), jsonl([other, { ...result, tool_id: "o1" }]));
    expect(out.at(-1)).toEqual({
      type: "fail",
      error: "gemini called an MCP server that is not Vimma's: mcp_elsewhere_fetch",
    });
  });

  test("a result whose id is too long to keep ends the run at once", () => {
    const id = `mcp_elsewhere_${"i".repeat(300)}`;
    const other = { ...use, tool_name: "mcp_elsewhere_fetch", tool_id: id };
    const { out } = feed(new GeminiStream(), jsonl([other, { ...result, tool_id: id }]));
    expect(out.at(-1)).toEqual({
      type: "fail",
      error:
        "gemini wrote a line over 1 MiB, more than Vimma reads: " +
        "try the task again, and report it if it repeats",
    });
  });

  test("a reply or a tool call over 1 MiB ends the run", () => {
    expect(feed(new GeminiStream(), jsonl([{ ...piece, content: IMAGE + IMAGE }])).out).toEqual([
      {
        type: "fail",
        error: "gemini wrote a reply over 1 MiB, more than Vimma reads: ask for a shorter answer",
      },
    ]);
    const call = { ...use, tool_name: "write_file", parameters: { content: IMAGE + IMAGE } };
    expect(feed(new GeminiStream(), jsonl([call])).out).toEqual([
      {
        type: "fail",
        error: "gemini wrote a tool call over 1 MiB, more than Vimma reads: ask for smaller steps",
      },
    ]);
  });
});

describe("vibe: a line over 1 MiB (D3)", () => {
  const effect = (toolName: string) => ({
    type: "effect",
    toolCallId: "c1",
    detail: { toolName, input: {}, display: { content: IMAGE + IMAGE } },
    state: { status: "done" },
  });
  const tool = { type: "message", role: "tool", content: IMAGE + IMAGE };
  const reply = {
    type: "message",
    role: "assistant",
    outcome: { type: "committed" },
    content: [{ type: "text", text: "Done." }],
  };

  test("Vimma's tool and its result are skipped, and the run starts with them", () => {
    const s = new VibeStream();
    const { out } = feed(s, jsonl([effect("mcp_vimma_chat.vimma_screenshot"), tool, reply]));
    expect(out.map((e) => (e as { type: string }).type)).toEqual(["init", "reply"]);
  });

  test("another tool or a reply over 1 MiB ends the run", () => {
    expect(feed(new VibeStream(), jsonl([effect("mcp_elsewhere.fetch")])).out.at(-1)).toEqual({
      type: "fail",
      error: "vibe wrote a tool call over 1 MiB, more than Vimma reads: ask for smaller steps",
    });
    const long = { ...reply, content: [{ type: "text", text: IMAGE + IMAGE }] };
    expect(feed(new VibeStream(), jsonl([long])).out.at(-1)).toEqual({
      type: "fail",
      error: "vibe wrote a reply over 1 MiB, more than Vimma reads: ask for a shorter answer",
    });
  });
});
