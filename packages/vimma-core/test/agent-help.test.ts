// docs/specs/agent-help.md, delivery 3: the `vimma_help` tool of Vimma's own agent, the condition
// that adds it to a conversation (behaviour 12, decision 21), its agent command `agent-help`
// beside the gate (behaviours 22 and 23, decision 9), and its step and source lines
// (behaviour 24, decision 12).
import { describe, expect, test } from "vitest";
import { HELP_TOOL_CORE_DEF, HELP_TOOL_DEF, agentTools } from "../src/agent/agent-tools.ts";
import { namesVimma } from "../src/agent/agent-tools-offer.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { AGENT_COMMANDS, parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { AGENT_TOOLS, TEXT_WITHOUT_GRANT, UNASKED_COMMANDS } from "../src/agent/agent.ts";
import { logCells } from "../src/agent/agent-prompt.ts";
import { Transcript, entryView, sourcesLine } from "../src/agent/agent-chat.ts";
import { entryTargets, guideTarget } from "../src/agent/agent-chat-links.ts";
import { HELP_HEAD, HELP_RATE } from "../src/system/guide-help.ts";
import { parseConfig } from "../src/config/config.ts";

const chars = (s: string) => [...s].length;
const request = (args: unknown) =>
  validateMessage({ type: "request", id: 1, command: "agent-help", args }, { kind: "request" });
const response = (result: unknown) =>
  validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "agent-help" },
  );

describe("vimma_help's definition", () => {
  test("vimma_help_definition_fits_its_size_in_both_profiles", () => {
    for (const def of [HELP_TOOL_DEF, HELP_TOOL_CORE_DEF]) {
      expect(def.name).toBe("vimma_help");
      expect(chars(def.description)).toBeLessThanOrEqual(300);
      for (const [name, p] of Object.entries(def.inputSchema.properties)) {
        expect(chars((p as { description: string }).description), name).toBeLessThanOrEqual(80);
      }
    }
    expect(chars(HELP_TOOL_CORE_DEF.description)).toBeLessThan(chars(HELP_TOOL_DEF.description));
  });

  test("vimma_help_arguments_name_no_address_path_or_tab", () => {
    for (const def of [HELP_TOOL_DEF, HELP_TOOL_CORE_DEF]) {
      expect(Object.keys(def.inputSchema.properties)).toEqual(["about", "section", "offset"]);
      expect(def.inputSchema.additionalProperties).toBe(false);
    }
    // The command takes the same three and refuses any other, an address or a tab above all.
    for (const extra of ["url", "tab", "path", "file", "href"]) {
      expect(request({ about: "tabs", [extra]: "x" }).valid, extra).toBe(false);
    }
  });

  test("the definition names no other program", () => {
    for (const def of [HELP_TOOL_DEF, HELP_TOOL_CORE_DEF]) {
      const text = JSON.stringify(def).toLowerCase();
      for (const name of ["vim ", "neovim", "tmux", "firefox", "chrome", "claude"]) {
        expect(text, name).not.toContain(name);
      }
    }
  });
});

describe("offering vimma_help", () => {
  test("agent_help_defaults_to_false_and_offers_no_tool", () => {
    const parsed = parseConfig("");
    expect(parsed.config?.agent.help).toBe(false);
    expect(parseConfig("[agent]\nhelp = true\n").config?.agent.help).toBe(true);
    expect(parseConfig('[agent]\nhelp = "yes"\n').errors.length).toBeGreaterThan(0);
    for (const profile of ["full", "core"] as const) {
      const names = agentTools({ vision: false, profile }).map((t) => t.name);
      expect(names).not.toContain("vimma_help");
    }
  });

  test("a_typed_message_that_names_vimma_adds_the_tool_in_both_profiles", () => {
    for (const profile of ["full", "core"] as const) {
      const tools = agentTools({ vision: false, profile, help: true });
      expect(tools.at(-1)?.name, profile).toBe("vimma_help");
      expect(tools.at(-1)?.description).toBe(
        profile === "core" ? HELP_TOOL_CORE_DEF.description : HELP_TOOL_DEF.description,
      );
      expect(tools.filter((t) => t.name === "vimma_help")).toHaveLength(1);
    }
  });

  test("an_inflected_or_capitalised_name_adds_the_tool", () => {
    for (const text of [
      "How do I rename a workspace in Vimma?",
      "vimma's tab line",
      "Miten Vimmassa vaihdetaan välilehteä?",
      "VIMMA",
      "(vimma) keys",
      "is this a vimma-thing",
    ]) {
      expect(namesVimma(text), text).toBe(true);
    }
  });

  test("a message that does not name vimma adds nothing", () => {
    for (const text of [
      "open a tab and find the cheapest oat drink",
      "how do I rename a workspace",
      "myvimma is a word that only holds the name",
      "vim keys",
      "",
    ]) {
      expect(namesVimma(text), text).toBe(false);
    }
  });
});

describe("agent-help, the command", () => {
  test("agent-help is an agent command that asks nothing and the only one that returns text", () => {
    expect(AGENT_COMMANDS).toContain("agent-help");
    // It is no tool of the gate's: nothing asks for it.
    expect(Object.keys(AGENT_TOOLS)).not.toContain("agent-help");
    expect([...UNASKED_COMMANDS]).toEqual([
      "agent-hello",
      "agent-ping",
      "agent-cancel",
      "agent-help",
    ]);
    // no_other_tool_returns_text_without_a_grant: every agent command asks but these four.
    const unasked = AGENT_COMMANDS.filter((c) => !Object.hasOwn(AGENT_TOOLS, c));
    expect(unasked.sort()).toEqual([...UNASKED_COMMANDS].sort());
    expect([...TEXT_WITHOUT_GRANT]).toEqual(["agent-help"]);
  });

  test("its arguments: words, or a section, with an offset", () => {
    expect(request({ about: "rename a workspace" }).errors).toEqual([]);
    expect(request({ about: "tabs", offset: 6000 }).errors).toEqual([]);
    expect(request({ section: 12 }).errors).toEqual([]);
    expect(request({ section: 12, offset: 0 }).errors).toEqual([]);
    for (const bad of [
      {},
      { about: "tabs", section: 3 },
      { about: "" },
      { about: "x".repeat(201) },
      { about: "tab\u0000line" },
      // Format characters would make its :mcp log row read otherwise than it is.
      { about: "tab\u202eenil" },
      { about: "tab\u200bline" },
      { about: 3 },
      { section: 0 },
      { section: 1.5 },
      { section: "3" },
      { section: 3, offset: -1 },
      { section: 3, offset: 1.5 },
    ]) {
      expect(request(bad).valid, JSON.stringify(bad)).toBe(false);
    }
    expect(request({ about: "x".repeat(200) }).errors).toEqual([]);
    expect(parseAgentRequest("agent-help", { about: "tabs", offset: 6000 })).toEqual({
      command: "agent-help",
      args: { about: "tabs", offset: 6000 },
    });
    expect(parseAgentRequest("agent-help", { section: 4 })).toEqual({
      command: "agent-help",
      args: { section: 4 },
    });
  });

  test("its result: Vimma's text and the section it read", () => {
    const ok = {
      text: `${HELP_HEAD} section 4, "Tabs"`,
      section: { number: 4, title: "Tabs", url: "about:vimma-guide#tabs" },
    };
    expect(response(ok).errors).toEqual([]);
    for (const bad of [
      { ...ok, extra: 1 },
      { ...ok, text: 3 },
      { ...ok, section: { ...ok.section, url: "https://example.com/" } },
      { ...ok, section: { ...ok.section, number: 0 } },
      { text: ok.text },
    ]) {
      expect(response(bad).valid, JSON.stringify(bad)).toBe(false);
    }
  });

  test("a tool call maps to the command and its result is not marked untrusted", () => {
    expect(toolCommand("vimma_help", { about: "tabs" })).toEqual({
      command: "agent-help",
      args: { about: "tabs" },
    });
    const text = `${HELP_HEAD} section 4, "Tabs"\nSome text.`;
    const r = toolResult(
      "vimma_help",
      { about: "tabs" },
      { text, section: { number: 4, title: "Tabs", url: "about:vimma-guide#tabs" } },
    );
    expect(r).toEqual({ content: [{ type: "text", text }] });
  });

  test("thirty calls a minute for each agent", () => {
    expect(HELP_RATE).toEqual({ max: 30, ms: 60_000 });
  });

  test("the_log_names_the_words_and_that_no_grant_was_used", () => {
    const cells = logCells({
      at: 0,
      client: "claude",
      tool: "vimma_help",
      title: "",
      detail: "rename a workspace",
      outcome: "unasked",
    });
    expect(cells.text).toContain("vimma_help");
    expect(cells.text).toContain("rename a workspace");
    expect(cells.outcome).toBe("ran without a grant (reads the build's guide)");
  });
});

describe("the step and source lines", () => {
  const SECTION = { title: "Renaming a workspace", url: "about:vimma-guide#renaming-a-workspace" };

  /** A task of one help call, then the model's reply. */
  function task(reply: string) {
    const t = new Transcript();
    t.task({ type: "call", call: { id: "1", name: "vimma_help", args: {} } });
    t.guideRead(SECTION);
    t.task({ type: "result", call: { id: "1", name: "vimma_help", args: {} }, result: ok });
    t.task({ type: "reply", text: reply });
    t.end({ outcome: "done" });
    return t;
  }
  const ok = {
    id: "1",
    name: "vimma_help",
    isError: false,
    content: [{ type: "text" as const, text: "x" }],
  };

  test("the transcript names the section read as a step line", () => {
    const t = task("Press ctrl+b , to rename it.");
    const step = t.entries.find((e) => e.kind === "step");
    expect(step && entryView(step).lines).toEqual(["· guide: Renaming a workspace — done"]);
  });

  test("source_lines_are_built_from_the_calls_not_the_reply", () => {
    const t = task(
      "See [the tab line](about:vimma-guide#the-tab-line) and [x](https://example.com/).",
    );
    const reply = t.entries.find((e) => e.kind === "agent")!;
    expect(reply.sources).toEqual([SECTION]);
    expect(sourcesLine(reply.sources!)).toBe("in the guide, gx opens it: Renaming a workspace");
    // gx labels the reply's own links first, then the sections; only the sections are Vimma's.
    expect(entryTargets(reply)).toEqual([
      { url: "about:vimma-guide#the-tab-line", own: false },
      { url: "https://example.com/", own: false },
      { url: SECTION.url, own: true },
    ]);
  });

  test("a section read twice is listed once, and the next task starts with none", () => {
    const t = new Transcript();
    for (const id of ["1", "2"]) {
      t.task({ type: "call", call: { id, name: "vimma_help", args: {} } });
      t.guideRead(SECTION);
      t.task({ type: "result", call: { id, name: "vimma_help", args: {} }, result: ok });
    }
    t.task({ type: "reply", text: "done" });
    t.end({ outcome: "done" });
    t.task({ type: "reply", text: "a second task's reply" });
    t.end({ outcome: "done" });
    const replies = t.entries.filter((e) => e.kind === "agent");
    expect(replies[0]?.sources).toEqual([SECTION]);
    expect(replies[1]?.sources).toBeUndefined();
  });

  test("a task without a help call writes no source line", () => {
    const t = new Transcript();
    t.task({ type: "reply", text: "about:vimma-guide#tabs" });
    t.end({ outcome: "done" });
    expect(t.entries.some((e) => e.sources)).toBe(false);
  });

  test("a task that ended without a reply lists the sections on a line of their own", () => {
    const t = new Transcript();
    t.task({ type: "reply", text: "an earlier task's reply" });
    t.end({ outcome: "done" });
    t.user("how do tabs work in vimma");
    t.task({ type: "call", call: { id: "1", name: "vimma_help", args: {} } });
    t.guideRead(SECTION);
    t.end({ outcome: "stopped", by: "you" });
    const line = t.entries.find((e) => e.sources);
    expect(line?.kind).toBe("notice");
    expect(line?.text).toBe("in the guide, gx opens it: Renaming a workspace");
    expect(t.entries.find((e) => e.kind === "agent")?.sources).toBeUndefined();
  });

  test("gx opens only a section's address of Vimma's, built from the index", () => {
    expect(guideTarget("about:vimma-guide#renaming-a-workspace")).toBe(
      "about:vimma-guide#renaming-a-workspace",
    );
    expect(guideTarget("about:vimma-guide#limits:copy-mode")).toBe(
      "about:vimma-guide#limits:copy-mode",
    );
    for (const bad of [
      "about:vimma-guide",
      "about:vimma-guide#",
      "about:config",
      "https://example.com/#x",
      "about:vimma-guide#a b",
      "about:vimma-guide#x?y",
    ]) {
      expect(guideTarget(bad), bad).toBeNull();
    }
  });
});

describe("the brief's lines", () => {
  test("a_brief_writes_its_step_line_and_the_source_line_under_the_reply", () => {
    const t = new Transcript();
    t.user("how do i hide toolbar in vimma");
    t.guideBrief({ title: "Hiding the toolbar", url: "about:vimma-guide#hiding-the-toolbar" });
    t.task({ type: "reply", text: "Press ctrl+b u." } as never);
    t.end({ outcome: "done" } as never);
    const entries = t.entries;
    const step = entries.find((e) => e.kind === "step");
    expect(step?.text).toBe("guide: Hiding the toolbar");
    expect(step?.quiet).toBeUndefined();
    const reply = entries.find((e) => e.kind === "agent");
    expect(reply?.sources).toEqual([
      { title: "Hiding the toolbar", url: "about:vimma-guide#hiding-the-toolbar" },
    ]);
  });
});
