// docs/specs/vimma-mcp.md, sub-PR 1: the agent workspace's commands (`:mcp on|off|forget`),
// their questions, and its picker row.
import { describe, test, expect } from "vitest";
import {
  AGENT_GLYPH,
  MCP_FORGET_QUESTION,
  mcpOnQuestion,
  mcpStatus,
  parseMcpCommand,
  planMcpSwitch,
  mcpState,
} from "../src/agent/agent.ts";
import { logMatches, logPlace } from "../src/agent/agent-prompt.ts";
import { workspaceItems } from "../src/ui/picker.ts";
import { parseCommandLine as parseCommand } from "../src/keys/cmdline.ts";
import { ACTIONS, getAction } from "../src/keys/actions.ts";
import { compileKeymap } from "../src/keys/keymap.ts";

describe(":mcp words", () => {
  test("nothing is the status; on, off and forget in any case; anything else is refused", () => {
    expect(parseMcpCommand(undefined)).toEqual({ kind: "status" });
    expect(parseMcpCommand("  ")).toEqual({ kind: "status" });
    expect(parseMcpCommand("on")).toEqual({ kind: "on" });
    expect(parseMcpCommand(" OFF ")).toEqual({ kind: "off" });
    expect(parseMcpCommand("forget")).toEqual({ kind: "forget" });
    expect(parseMcpCommand("revoke")).toEqual({ kind: "revoke" });
    // docs/specs/mcp-drive.md D14: the last 100 agent calls.
    expect(parseMcpCommand("log")).toEqual({ kind: "log" });
    // docs/specs/agent-apis.md behaviour 62: the rows whose service, agent or host has the text.
    expect(parseMcpCommand("log  Shop ")).toEqual({ kind: "log", filter: "Shop" });
    expect(parseMcpCommand("LOG claude  code")).toEqual({ kind: "log", filter: "claude code" });
    expect(parseMcpCommand("on now")).toEqual({
      kind: "refuse",
      text: ":mcp takes on, off, revoke, forget, log [<text>], request or sites",
    });
    // docs/specs/agent-apis.md Delivery 8: the waiting write through an API, whole.
    expect(parseMcpCommand("request")).toEqual({ kind: "request" });
    expect(parseMcpCommand("maybe")).toEqual({
      kind: "refuse",
      text: ":mcp takes on, off, revoke, forget, log [<text>], request or sites",
    });
  });
});

// docs/specs/agent-apis.md behaviour 62, decision 54: one log, filtered.
describe(":mcp log <text> and :api log <name>", () => {
  const row = {
    at: 0,
    client: "Claude-Code",
    tool: "vimma_api_call",
    title: "",
    detail: "shop GET https://api.shop.example/items",
    outcome: "replied" as const,
    why: "200",
    service: "shop",
    host: "api.shop.example",
  };
  const page = {
    ...row,
    client: "",
    tool: "vimma_keys",
    detail: "3j",
    outcome: "yes" as const,
    service: undefined,
    host: "news.example",
  };

  test("the log filter matches a row's service, agent or host without case", () => {
    expect(logMatches(row, { text: "SHOP" })).toBe(true);
    expect(logMatches(row, { text: "claude" })).toBe(true);
    expect(logMatches(row, { text: "api.shop.EX" })).toBe(true);
    // The detail, the tool and the outcome are not what the filter reads.
    expect(logMatches(row, { text: "items" })).toBe(false);
    expect(logMatches(row, { text: "vimma_api" })).toBe(false);
    expect(logMatches(row, { text: "200" })).toBe(false);
    expect(logMatches(page, { text: "news" })).toBe(true);
    expect(logMatches(page, { text: "shop" })).toBe(false);
    // A row without a client is "an agent", as the log shows it.
    expect(logMatches(page, { text: "an agent" })).toBe(true);
  });

  test(":api log <name> lists the rows of that service alone", () => {
    expect(logMatches(row, { service: "shop" })).toBe(true);
    // Not a part of a name, an agent or a host: `git` is not `github`'s rows.
    expect(logMatches({ ...row, service: "github" }, { service: "git" })).toBe(false);
    expect(logMatches(row, { service: "claude-code" })).toBe(false);
    expect(logMatches(page, { service: "news" })).toBe(false);
  });

  test("a row's service and host come from what its question showed", () => {
    expect(
      logPlace({ service: "shop", host: "api.shop.example", url: "https://x.example/" }),
    ).toEqual({ service: "shop", host: "api.shop.example" });
    expect(logPlace({ service: "shop" })).toEqual({ service: "shop" });
    // A proposal names its service, and its base's host.
    expect(logPlace({ proposal: true, name: "pets", host: "pets.example" })).toEqual({
      service: "pets",
      host: "pets.example",
    });
    // A page step names its tab's address.
    expect(logPlace({ tab: 3, title: "News", url: "https://news.example:8443/a?b" })).toEqual({
      host: "news.example:8443",
    });
    expect(logPlace({ url: "about:blank" })).toEqual({});
    expect(logPlace({ url: "not a url" })).toEqual({});
    expect(logPlace({ name: "pets" })).toEqual({});
  });
});

describe(":mcp on|off (decision 26; setup-v2 decision 16: :mcp off wins over the file)", () => {
  test("on asks first; off turns agents off at once; the same state says so", () => {
    expect(planMcpSwitch("on", { pref: false, off: false })).toEqual({ kind: "ask" });
    expect(planMcpSwitch("off", { pref: true, off: false })).toEqual({
      kind: "off",
      pref: true,
      text: "mcp off: agents cannot reach Vimma",
    });
    expect(planMcpSwitch("on", { pref: true, off: false })).toEqual({
      kind: "say",
      text: "mcp is already on",
    });
    expect(planMcpSwitch("off", { pref: false, off: false })).toEqual({
      kind: "off",
      pref: false,
      text: "mcp is already off",
    });
  });

  test("with [mcp] enabled = true in config.toml, :mcp off turns agents off until restart", () => {
    expect(planMcpSwitch("off", { pref: false, config: true, off: false })).toEqual({
      kind: "off",
      pref: false,
      text:
        "mcp off until :mcp on or a restart; config.toml's [mcp] enabled = true turns agents " +
        "on again at the next start",
    });
    // The pref goes off too, so that taking the line out of the file later keeps agents off.
    expect(planMcpSwitch("off", { pref: true, config: true, off: true })).toEqual({
      kind: "off",
      pref: true,
      text: "mcp is already off",
    });
  });

  test(":mcp on after :mcp off asks again, whatever the file says", () => {
    expect(planMcpSwitch("on", { pref: false, config: true, off: true })).toEqual({ kind: "ask" });
    expect(planMcpSwitch("on", { pref: true, off: true })).toEqual({ kind: "ask" });
    expect(planMcpSwitch("on", { pref: false, config: true, off: false })).toEqual({
      kind: "say",
      text: "mcp is already on",
    });
  });

  test("with [mcp] enabled = false in config.toml, :mcp on changes nothing and says to edit it", () => {
    for (const off of [true, false]) {
      expect(planMcpSwitch("on", { pref: true, config: false, off })).toEqual({
        kind: "say",
        text: "mcp: config.toml sets [mcp] enabled = false; change it there",
      });
    }
    expect(planMcpSwitch("off", { pref: true, config: false, off: false })).toEqual({
      kind: "off",
      pref: true,
      text: "mcp is already off",
    });
  });

  test("the state: :mcp off first, then the file, then the pref", () => {
    expect(mcpState({ pref: true, off: false })).toEqual({ enabled: true, from: "pref" });
    expect(mcpState({ pref: false, config: true, off: false })).toEqual({
      enabled: true,
      from: "config",
    });
    expect(mcpState({ pref: true, config: false, off: false })).toEqual({
      enabled: false,
      from: "config",
    });
    expect(mcpState({ pref: false, config: true, off: true })).toEqual({
      enabled: false,
      from: "session",
    });
    expect(mcpState({ pref: true, off: true })).toEqual({ enabled: false, from: "session" });
    // Off either way: the file or the pref says why.
    expect(mcpState({ pref: false, config: false, off: true })).toEqual({
      enabled: false,
      from: "config",
    });
    expect(mcpState({ pref: false, off: true })).toEqual({ enabled: false, from: "pref" });
  });

  test("the question names the workspace; an adopted one of your own is warned about", () => {
    expect(mcpOnQuestion("agent", null)).toBe(
      'Let AI agents ask to use the "agent" workspace? Nothing runs until you allow it. y/N',
    );
    expect(mcpOnQuestion("agent", { tabs: 3 })).toBe(
      '"agent" is your own workspace (3 tabs, its own logins). Agents will be able to read it. y/N',
    );
    expect(mcpOnQuestion("bots", { tabs: 1 })).toBe(
      '"bots" is your own workspace (1 tab, its own logins). Agents will be able to read it. y/N',
    );
  });

  test(":mcp forget asks before the agent's cookies and site data go", () => {
    expect(MCP_FORGET_QUESTION).toBe(
      "Delete the agent workspace's cookies and site data (its logins and every conversation's)? y/N",
    );
  });

  test("the status says on or off, where that comes from, and the workspace", () => {
    expect(mcpStatus({ enabled: false, from: "pref", workspace: "agent" })).toBe(
      'mcp off · agent workspace "agent" · :mcp on lets agents ask to use it',
    );
    expect(mcpStatus({ enabled: true, from: "pref", workspace: "agent" })).toBe(
      'mcp on · agent workspace "agent" · nothing runs until you allow it',
    );
    expect(mcpStatus({ enabled: true, from: "config", workspace: "bots" })).toBe(
      'mcp on (config.toml) · agent workspace "bots" · nothing runs until you allow it',
    );
    expect(mcpStatus({ enabled: false, from: "session", workspace: "agent" })).toBe(
      'mcp off (until :mcp on or a restart) · agent workspace "agent" · :mcp on lets agents ask to use it',
    );
  });
});

describe("the agent workspace's picker row (decision 9)", () => {
  const model = {
    active: "w1",
    workspaces: [
      { id: "w1", name: "main", tabs: ["t1"], activeTab: "t1" },
      { id: "w2", name: "agent", tabs: ["t2", "t3", "t4"], activeTab: "t2" },
    ],
  };

  test("its row reads ◇ agent, keeps its place and is marked; the others are as before", () => {
    const items = workspaceItems(model as any, () => false, "w2");
    expect(items[1]).toEqual({
      kind: "workspace",
      workspaceId: "w2",
      workspaceName: "agent",
      workspaceIndex: 2,
      tabCount: 3,
      foreignCount: 0,
      temporaryCount: 0,
      display: `${AGENT_GLYPH} agent`,
      active: false,
      agent: true,
    });
    expect(AGENT_GLYPH).toBe("◇");
    expect(items[0]).toEqual(workspaceItems(model as any)[0]);
    expect(workspaceItems(model as any)[1]?.display).toBe("agent");
  });
});

describe(":mcp and its action (group Agents, no default key)", () => {
  test(":mcp runs mcp.command, with its word as text", () => {
    expect(parseCommand(":mcp")).toMatchObject({ kind: "run", action: { id: "mcp.command" } });
    expect(parseCommand(":mcp on")).toMatchObject({
      kind: "run",
      command: "mcp",
      action: { id: "mcp.command" },
      text: "on",
    });
    expect(parseCommand(":mcp forget")).toMatchObject({ text: "forget" });
  });

  test("mcp_command is in the Agents group and unbound", () => {
    expect(getAction("mcp_command")).toMatchObject({ id: "mcp.command", group: "Agents" });
    // agent_chat (prefix+i), agent_prompt (prefix+shift+a), control_command (:control) and
    // api_command (:api, docs/specs/agent-apis.md) and api_record (:api record,
    // docs/specs/recorded-apis.md) share the group.
    expect(ACTIONS.filter((a) => a.group === "Agents").map((a) => a.name)).toEqual([
      "agent_chat",
      "mcp_command",
      "agent_prompt",
      "control_command",
      "api_command",
      "api_record",
    ]);
    expect(compileKeymap().bindingsFor("api_command")).toEqual([]);
    expect(compileKeymap().bindingsFor("api_record")).toEqual([]);
    expect(compileKeymap().bindingsFor("mcp_command")).toEqual([]);
  });
});
