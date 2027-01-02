// docs/specs/agent-tools-core.md behaviours 9 and 10: an agent CLI that Vimma starts gets
// `vimma-ctl mcp --tools core` only when the profile is `core`, and the chat header names a
// profile that is not the provider's default.
import { describe, expect, test } from "vitest";
import { CLIS, codexArguments, mcpConfig } from "../src/agent/agent-cli.ts";
import { chatHeader } from "../src/agent/agent-chat.ts";
import {
  AGENT_CORE_INSTRUCTIONS,
  AGENT_INSTRUCTIONS,
  defaultToolsProfile,
  shownToolsProfile,
  toolsProfileFor,
} from "../src/agent/agent-tools.ts";
import { parseToml } from "../src/config/toml.ts";

const CTL = "/opt/vimma/vimma-ctl";
const RUN = "/run/user/1000/vimma-agent-cli-3";
const TICKET = "ab".repeat(32);
const ticket = { vimmaCtl: CTL, ticket: TICKET, port: 4123 };
const CORE_ARGS = ["mcp", "--tools", "core"];

/** The `args` of Vimma's server in each CLI's run configuration, for `tools`. */
function serverArgs(tools?: "core" | "full") {
  const claude = mcpConfig({ ...ticket, tools }) as any;
  const gemini = CLIS.gemini!.mcpConfig({ ...ticket, tools }) as any;
  const vibe = parseToml(CLIS.vibe!.mcpConfig({ ...ticket, tools }) as string).value as any;
  const codex = codexArguments({
    mcpConfig: "",
    vimmaCtl: CTL,
    dir: RUN,
    model: "",
    others: [],
    tools,
  });
  const table = codex[codex.indexOf("-c") + 1]!;
  const parsed = parseToml(`t = ${table.slice(table.indexOf("=") + 1)}`).value as any;
  return {
    "claude-code": claude.mcpServers.vimma.args,
    gemini: gemini.mcpServers.vimma_chat.args,
    vibe: vibe.mcp_servers[0].args,
    codex: parsed.t.args,
  };
}

describe("behaviour 9: an agent CLI's vimma-ctl mcp", () => {
  test("gets --tools core with the core profile, for every CLI", () => {
    const args = serverArgs("core");
    expect(Object.keys(args).sort()).toEqual(Object.keys(CLIS).sort());
    for (const [id, a] of Object.entries(args)) expect(a, id).toEqual(CORE_ARGS);
  });

  test("keeps plain mcp with full or no profile", () => {
    for (const tools of ["full", undefined] as const) {
      for (const [id, a] of Object.entries(serverArgs(tools))) expect(a, id).toEqual(["mcp"]);
    }
  });

  test("a CLI's profile is [agent] tools, else full, whatever the CLI", () => {
    const claude = { kind: "cli" as const, cli: "claude-code", endpoint: "", model: "" };
    expect(toolsProfileFor(claude, "core")).toBe("core");
    expect(toolsProfileFor(claude, "full")).toBe("full");
    expect(toolsProfileFor(claude, null)).toBe("full");
    expect(toolsProfileFor(claude, undefined)).toBe("full");
  });

  test("vibe's run folder carries the instructions of the profile its server sends", () => {
    const core = CLIS.vibe!.runFiles({ tools: "core" })["AGENTS.md"]!;
    expect(core).toContain(AGENT_CORE_INSTRUCTIONS);
    expect(core).not.toContain(AGENT_INSTRUCTIONS);
    expect(core).toContain("mcp_vimma_chat");
    for (const o of [{ tools: "full" as const }, {}, undefined]) {
      const full = CLIS.vibe!.runFiles(o)["AGENTS.md"]!;
      expect(full).toContain(AGENT_INSTRUCTIONS);
      expect(full).not.toContain(AGENT_CORE_INSTRUCTIONS);
    }
  });

  test("the ticket stays out of every argument with core", () => {
    for (const cli of Object.values(CLIS)) {
      const args = cli.args({
        mcpConfig: `${RUN}/mcp.json`,
        vimmaCtl: CTL,
        dir: RUN,
        model: "",
        others: [],
        tools: "core",
      });
      expect(args.join(" "), cli.id).not.toContain(TICKET);
    }
  });
});

describe("behaviour 10: the header names a profile that is not the default", () => {
  const local = {
    name: "local",
    kind: "openai",
    endpoint: "http://127.0.0.1:11434/v1",
    model: "qwen2.5:3b",
  };
  const claude = { name: "claude", kind: "cli", cli: "claude-code", endpoint: "", model: "" };

  test("every provider's default is full until the bench turns on core (delivery 3)", () => {
    expect(defaultToolsProfile()).toBe("full");
  });

  test("only a profile that is not the default is shown", () => {
    expect(shownToolsProfile("core")).toBe("core");
    expect(shownToolsProfile("full")).toBeNull();
  });

  test("a model provider with core", () => {
    expect(chatHeader({ provider: local, granted: true, tools: "core" })).toEqual([
      "local · qwen2.5:3b · stays on this machine",
      "works in: agent workspace · tool profile: core · granted",
    ]);
  });

  test("an agent CLI with core", () => {
    expect(chatHeader({ provider: claude, granted: false, tools: "core" })[1]).toBe(
      "works in: agent workspace · tool profile: core · its own tools: as its configuration allows",
    );
  });

  test("no profile to show, or no provider, is left unsaid", () => {
    for (const tools of [null, undefined] as const) {
      expect(chatHeader({ provider: local, granted: false, tools })[1]).toBe(
        "works in: agent workspace",
      );
    }
    expect(chatHeader({ provider: null, granted: false, tools: "core" })[1]).toBe(
      "works in: agent workspace",
    );
  });
});
