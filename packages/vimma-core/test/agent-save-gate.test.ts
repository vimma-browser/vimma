// `vimma_save` at the agent gate (docs/specs/agent-export.md, behaviours 6, 7, 11 and 12,
// decisions 6 and 13; docs/security/12-agents-mcp.md M75): the agent command and its
// validation, the built-in agent's tool and its result line, the checkpoint question with `y` and
// `n` only, the notices, `:mcp request`'s view of the text, and `[mcp] save_max_chars`.
import { describe, expect, test } from "vitest";
import { AGENT_COMMANDS, parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { AGENT_TOOLS, ALWAYS_ASK, builtinLabel, parseMcpCommand } from "../src/agent/agent.ts";
import {
  agentAlertText,
  checkpointNotice,
  checkpointText,
  deniedNotice,
  isCheckpoint,
  noGrant,
  promptKey,
  questionLine,
  requestView,
  stepText,
} from "../src/agent/agent-prompt.ts";
import { TOOL_COMMANDS, toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { AGENT_TOOL_LIST, SAVE_TOOL_DEF, agentTools } from "../src/agent/agent-tools.ts";
import { parseConfig, reloadConfig } from "../src/config/config.ts";
import { prepareSave, saveWhat } from "../src/agent/agent-save.ts";

const req = (args: unknown) => ({ type: "request", id: 1, command: "agent-save", args });
const errorsOf = (args: unknown) => validateMessage(req(args), { kind: "request" }).errors;

describe("the agent command agent-save", () => {
  test("agent-save validates its arguments: a name under behaviour 6's rules and a content", () => {
    expect(AGENT_COMMANDS).toContain("agent-save");
    expect(errorsOf({ name: "prices.csv", content: [["a", 1]] })).toEqual([]);
    expect(errorsOf({ name: "notes.md", content: "# notes" })).toEqual([]);
    expect(errorsOf({ name: "a.json", content: null })).toEqual([]);
    expect(errorsOf({ name: "prices.html", content: "x" })).toEqual([
      "name must end in .csv, .tsv, .json, .yaml, .xml, .md or .txt",
    ]);
    expect(errorsOf({ name: "../x.csv", content: "x" })).toEqual([
      "name must be a file name, with no path separator",
    ]);
    expect(errorsOf({ name: "a.txt" })).toEqual(["content is required"]);
    expect(errorsOf({ name: "a.txt", content: "x", path: "/tmp" })).toEqual([
      'unknown field "args.path"',
    ]);
    expect(parseAgentRequest("agent-save", { name: "a.csv", content: [["x"]] })).toEqual({
      command: "agent-save",
      args: { name: "a.csv", content: [["x"]] },
    });
    expect(parseAgentRequest("agent-save", { name: "a.exe", content: "x" })).toBeNull();
  });

  test("its result: the name used, rows or lines, bytes, the folder and the scan; no text", () => {
    const res = (result: unknown) =>
      validateMessage(
        { type: "response", id: 1, ok: true, result },
        { kind: "response", command: "agent-save" },
      ).errors;
    const good = {
      saved: "prices (1).csv",
      rows: 2,
      lines: 3,
      bytes: 31,
      dir: "~/Downloads/vimma-agent",
    };
    expect(res(good)).toEqual([]);
    expect(res({ ...good, rows: null })).toEqual([]);
    expect(res({ ...good, text: "a,b" })).toEqual(['unknown field "result.text"']);
    expect(res({ ...good, bytes: -1 })).toEqual(["result.bytes must be a non-negative integer"]);
  });
});

describe("the built-in agent's tool", () => {
  test("vimma_save is Vimma's own agent's only: offered to the model, not in the MCP tool list", () => {
    expect(AGENT_TOOL_LIST.map((t) => t.name)).not.toContain("vimma_save");
    expect(agentTools({ vision: false }).map((t) => t.name)).toContain("vimma_save");
    expect(SAVE_TOOL_DEF.inputSchema.required).toEqual(["name", "content"]);
    expect(SAVE_TOOL_DEF.description).toMatch(
      /Enter saves it without a question; otherwise the user is asked/,
    );
    expect(TOOL_COMMANDS.vimma_save).toBe("agent-save");
    expect(toolCommand("vimma_save", { name: "a.md", content: "x" })).toEqual({
      command: "agent-save",
      args: { name: "a.md", content: "x" },
    });
    expect(AGENT_TOOLS["agent-save"]).toBe("vimma_save");
  });

  test("the tool's result is one line with the name Vimma used", () => {
    const out = toolResult(
      "vimma_save",
      { name: "prices.csv" },
      { saved: "prices (1).csv", rows: 38, lines: 39, bytes: 4200, dir: "~/Downloads/vimma-agent" },
    );
    expect(out).toEqual({
      content: [
        { type: "text", text: "saved prices (1).csv (38 rows, 4.2 kB) to ~/Downloads/vimma-agent" },
      ],
    });
    expect(toolResult("vimma_save", {}, { saved: 1 }).isError).toBe(true);
  });
});

describe("the question", () => {
  const p = prepareSave(
    "prices.csv",
    [
      ["milk", 1.09],
      ["=1+1", 2],
    ],
    { maxChars: 500_000 },
  );
  const save = {
    tool: "vimma_save",
    label: { client: builtinLabel("Weekly groceries") },
    what: saveWhat(p, { name: "prices.csv", dir: "~/Downloads/vimma-agent" }),
  };
  const text = (l: { parts: { text: string }[] }) => l.parts.map((x) => x.text).join("");

  test("a save asks under a grant and its yes makes none: a checkpoint with y and n only", () => {
    expect(isCheckpoint(save)).toBe(true);
    expect(noGrant(save)).toBe(true);
    expect(ALWAYS_ASK).not.toContain("vimma_save");
    const line = questionLine(save, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ built-in · Weekly groceries wants to save a file: "prices.csv" text/csv (.csv) 24 B, ' +
        "2 rows, to ~/Downloads/vimma-agent",
    );
    expect(line.hint).toBe("y save it · n stop · :mcp request shows the text");
    // Issue #1789: the glyph and the verb in the warning colour, as every other checkpoint.
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲",
      "wants to save a file",
    ]);
  });

  test("in the chat window's slot, where `:` opens the text, the hint names that key", () => {
    // Issue #1788: the slot takes every key while its window has focus, so `:mcp request`
    // cannot be typed there; the shorter hint also fits the narrow slot.
    const slot = questionLine(save, { grantMinutes: 0, slot: true });
    expect(slot.hint).toBe("y save it · n stop · : shows the text");
    expect(text(slot)).toBe(text(questionLine(save, { grantMinutes: 0 })));
    const unscanned = { ...save, what: { ...save.what, unscanned: "ClamAV failed" } };
    expect(questionLine(unscanned, { grantMinutes: 0, slot: true }).hint).toBe(
      "y keep it unscanned · n delete",
    );
  });

  test("a save's question takes only y and n", () => {
    const opts = { noGrant: noGrant(save) };
    expect(promptKey({ count: "" }, "y", opts)).toEqual({
      kind: "answer",
      answer: { kind: "once" },
    });
    expect(promptKey({ count: "" }, "n", opts)).toEqual({
      kind: "answer",
      answer: { kind: "deny" },
    });
    expect(promptKey({ count: "" }, "a", opts)).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "5", opts)).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "x", opts)).toEqual({
      kind: "answer",
      answer: { kind: "deny" },
    });
  });

  test("an unscanned file asks to keep it, as a download's does", () => {
    const unscanned = { ...save, what: { ...save.what, unscanned: "ClamAV failed" } };
    const line = questionLine(unscanned, { grantMinutes: 0 });
    expect(text(line)).toMatch(/— ⚠ not scanned: ClamAV failed; keep it\?$/);
    expect(line.hint).toBe("y keep it unscanned · n delete");
  });

  test("the notices, the transcript's line and the desktop notification; never the text", () => {
    expect(checkpointNotice(save)).toBe('allowed saving "prices.csv" to ~/Downloads/vimma-agent');
    expect(deniedNotice(save, "user")).toBe(
      'stopped a save of "prices.csv" by built-in · Weekly groceries',
    );
    expect(checkpointText(save)).toBe('▲ asked to save "prices.csv" (text/csv, 24 B, 2 rows)');
    expect(stepText(save)).toBe('saved "prices.csv"');
    expect(agentAlertText(save)).toBe("built-in · Weekly groceries asks to save a file");
    for (const s of [checkpointNotice(save), checkpointText(save), agentAlertText(save)]) {
      expect(s).not.toContain("milk");
    }
  });

  test(":mcp request shows the file's text whole while the question waits", () => {
    expect(parseMcpCommand("request")).toEqual({ kind: "request" });
    expect(requestView(save)).toEqual({
      title:
        '▲ built-in · Weekly groceries wants to save a file: "prices.csv" text/csv (.csv) ' +
        "24 B, 2 rows, to ~/Downloads/vimma-agent",
      body: '"milk",1.09\r\n"\'=1+1",2\r\n',
    });
    expect(
      requestView({ tool: "vimma_open", label: null, what: { url: "https://a.example/" } }),
    ).toBeNull();
  });
});

describe("[mcp] save_max_chars", () => {
  const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

  test("[mcp] save_max_chars defaults to 500,000", () => {
    expect(parseConfig(cfg("[mcp]")).config?.mcp.saveMaxChars).toBe(500_000);
    expect(parseConfig(cfg("[mcp]", "save_max_chars = 1000")).config?.mcp.saveMaxChars).toBe(1000);
    expect(parseConfig(cfg("[mcp]", "save_max_chars = 5000000")).config?.mcp.saveMaxChars).toBe(
      5_000_000,
    );
  });

  test("save_max_chars outside 1,000 to 5,000,000, or not an integer, is an error and keeps the last config", () => {
    for (const v of ["999", "5000001", "1.5", '"1000"']) {
      const r = parseConfig(cfg("[mcp]", `save_max_chars = ${v}`));
      expect(r.config, v).toBeNull();
      expect(r.errors[0]?.path).toBe("mcp.save_max_chars");
    }
    expect(parseConfig(cfg("[mcp]", "save_max_chars = 0")).errors[0]?.message).toBe(
      "must be an integer between 1000 and 5000000 (characters)",
    );
    const first = parseConfig(cfg("[mcp]", "save_max_chars = 2000"));
    const active = { config: first.config!, keymap: first.keymap! };
    const kept = reloadConfig(active, cfg("[mcp]", "save_max_chars = 10"));
    expect(kept.kept).toBe(true);
    expect(kept.active.config.mcp.saveMaxChars).toBe(2000);
  });
});

describe(":mcp request's view of the text", () => {
  test("bidi and invisible characters are shown, so the text cannot read otherwise than the file", () => {
    const p = prepareSave("a.txt", "safe \u202Eexe.txt\u200b \u2066x\u2069\n", {
      maxChars: 500_000,
    });
    const view = requestView({
      tool: "vimma_save",
      label: null,
      what: saveWhat(p, { name: "a.txt", dir: "~/x" }),
    });
    expect(view?.body).toBe("safe ⟨U+202E⟩exe.txt⟨U+200B⟩ ⟨U+2066⟩x⟨U+2069⟩\n");
  });
});

test("blank fillers are spelt out in :mcp request's view too", () => {
  const p = prepareSave("a.txt", "aㅤb⠀cﾠdᅟeᅠf", { maxChars: 500_000 });
  const view = requestView({
    tool: "vimma_save",
    label: null,
    what: saveWhat(p, { name: "a.txt", dir: "~/x" }),
  });
  expect(view?.body).toBe("a⟨U+3164⟩b⟨U+2800⟩c⟨U+FFA0⟩d⟨U+115F⟩e⟨U+1160⟩f");
});
