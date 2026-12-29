// docs/specs/builtin-agent-cli-vibe.md D1-D9: Mistral Vibe run as a provider of the chat window.
// The streams and reports in fixtures/agent-cli/vibe-3.2.9-* were recorded from Vibe 3.2.9
// (`vibe -p --output streaming --output-dir out --trust`, the task on stdin) against a scripted
// chat-completions server on 127.0.0.1, with a made-up key, a throwaway HOME, a network namespace
// with only loopback, and one-tool MCP servers named `vimma_chat` and `other`; no real account
// was used and no tokens were spent. Temporary paths in them are replaced.
// vibe-3.2.9-vimma-settings and vibe-3.2.9-overridden ran with Vimma's own run folder, arguments,
// AGENTS.md and task note, and a `~/.vibe/.env` that turns session logging, connectors and the
// user's server `other` back on: the first with Vimma's VIBE_ variables in the environment, the
// second without them. (process-wording: names the file Vibe reads.)
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  CLIS,
  CLI_CALL_TIMEOUT_MS,
  CLI_STREAM_LIMITS,
  cliLoginHint,
  cliQuestionMs,
  cliRunEnvironment,
  exitText,
  modelProblem,
  VIBE_QUESTION_MS,
  VIBE_REPORT_LIMIT,
  VIBE_SERVER,
  VibeStream,
  versionText,
  vibeEnvironment,
  vibeHome,
  vibeServers,
} from "../src/agent/agent-cli.ts";
import { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST } from "../src/agent/agent-tools-data.ts";
import { parseToml } from "../src/config/toml.ts";

const VIBE = CLIS.vibe!;
const CTL = "/opt/vimma/vimma-ctl";
const RUN = "/run/user/1000/vimma-agent-cli-3";
const TICKET = "ab".repeat(32);
const dir = new URL("./fixtures/agent-cli/", import.meta.url);
const fixture = (name: string) => readFileSync(new URL(`${name}.jsonl`, dir), "utf8");
const rawReport = (name: string) => readFileSync(new URL(`${name}.export.json`, dir), "utf8");
/** The settings Vibe reports it ran with under Vimma's run folder and environment. */
const SETTINGS = JSON.parse(rawReport("vibe-3.2.9-vimma-settings")).config;
/**
 * A recorded report with the settings of a run under Vimma's run folder and environment: the
 * lab's first runs were recorded without them, and a report with others fails the run (D9).
 */
const report = (name: string) =>
  JSON.stringify({ ...JSON.parse(rawReport(name)), config: SETTINGS });

/** The events of a whole recorded run: its stream, then its report (as recorded with `raw`). */
function events(name: string, model = "", raw = false) {
  const stream = new VibeStream({ model });
  const text = raw ? rawReport(name) : report(name);
  const out = [...stream.push(fixture(name)), ...stream.end(), ...stream.report(text)];
  return { out, stream };
}
const line = (o: object) => `${JSON.stringify(o)}\n`;
const effect = (toolName: string, state: object, id = "call1", input: object = {}) =>
  line({ type: "effect", toolCallId: id, detail: { toolName, input }, state });
const settings = (others: string[] = []) => {
  const text = VIBE.mcpConfig({ vimmaCtl: CTL, ticket: TICKET, port: 4123, others });
  expect(typeof text).toBe("string");
  const parsed = parseToml(text as string);
  expect(parsed.ok).toBe(true);
  return parsed.value as Record<string, any>;
};

describe("vibe's command line (D1, D2)", () => {
  test("vibe arguments are fixed and carry no ticket", () => {
    const run = { mcpConfig: "", vimmaCtl: CTL, dir: RUN, model: "", others: ["other"] };
    expect(VIBE.args(run)).toEqual([
      "-p",
      "--output",
      "streaming",
      "--output-dir",
      `${RUN}/out`,
      "--trust",
    ]);
    expect(VIBE.args({ ...run, model: "devstral" }).slice(-2)).toEqual(["--model", "devstral"]);
    expect(VIBE.args(run).join(" ")).not.toContain(TICKET);
    expect(VIBE.args(run).join(" ")).not.toContain(CTL);
    // Neither an approval policy nor a tool filter: Vibe's own tools stay its settings' (C7).
    expect(VIBE.args(run).join(" ")).not.toMatch(/approv|yolo|enabled-tools|disabled-tools/);
    expect(VIBE.report).toBe("out/export.json");
  });

  test("a model name with a control character is refused", () => {
    const run = { mcpConfig: "", vimmaCtl: CTL, dir: RUN, others: [] };
    expect(() => VIBE.args({ ...run, model: "devstral\n--yolo" })).toThrow(/control/);
    expect(() => VIBE.args({ ...run, model: "--auto-approve" })).toThrow(/-/);
    expect(modelProblem("devstral\u202e")).not.toBeNull();
  });

  test("the task goes to stdin, which then closes, and its version line drops the name", () => {
    expect(VIBE.bin).toBe("vibe");
    expect(VIBE.title).toBe("Mistral Vibe");
    expect(VIBE.versionArgs).toEqual(["--version"]);
    expect(versionText(VIBE, "vibe 3.2.9\n", "/home/u/.local/bin/vibe")).toBe(
      "vibe 3.2.9 · /home/u/.local/bin/vibe",
    );
    const task = '--yolo "q" $(x)';
    expect(VIBE.input(task)).toBe(`${task}\n`);
    expect(VIBE.live).toBe(false);
    expect(VIBE.model).toBe("");
    expect(VIBE.models).toEqual([""]);
    // No process lists its servers: Vimma reads Vibe's own files instead (D7).
    expect(VIBE.servers).toBeNull();
    expect(VIBE.env({ ticket: TICKET, port: 4123, dir: RUN })).toEqual(vibeEnvironment([]));
  });
});

describe("vibe's run folder (D2, D7, D8)", () => {
  test("vibe's run configuration names one server, allows only Vimma's tools and keeps no session", () => {
    expect(VIBE.configFile).toBe(".vibe/config.toml");
    expect(VIBE_SERVER).toBe("vimma_chat");
    const s = settings();
    expect(s.mcp_servers).toEqual([
      {
        name: "vimma_chat",
        transport: "stdio",
        command: CTL,
        args: ["mcp"],
        env: { VIMMA_AGENT_TICKET: TICKET, VIMMA_AGENT_PORT: "4123" },
        tool_timeout_sec: CLI_CALL_TIMEOUT_MS / 1000,
      },
    ]);
    // Each of Vimma's tools by the name Vibe's settings give it, and no other tool (C7).
    expect(Object.keys(s.tools).sort()).toEqual(
      AGENT_TOOL_LIST.map((t) => `vimma_chat_${t.name}`).sort(),
    );
    for (const t of Object.values(s.tools)) expect(t).toEqual({ permission: "always" });
    // A session file would hold every page the task read (C5); connectors are servers too (C7).
    expect(s.session_logging).toEqual({ enabled: false });
    expect(s.enable_connectors).toBe(false);
    expect(Object.keys(s).sort()).toEqual([
      "enable_connectors",
      "mcp_servers",
      "session_logging",
      "tools",
    ]);
  });

  test("each of the user's other servers is turned off by name (D7)", () => {
    const s = settings(["other", "docs-2", "vimma_chat"]);
    expect(s.mcp_servers.slice(1)).toEqual([
      { name: "other", transport: "stdio", command: "/bin/false", disabled: true },
      { name: "docs-2", transport: "stdio", command: "/bin/false", disabled: true },
    ]);
    // Vimma's own entry replaces a user's of that name whole; it is never turned off.
    expect(s.mcp_servers.filter((m: any) => m.name === "vimma_chat")).toHaveLength(1);
    expect(s.mcp_servers[0].disabled).toBeUndefined();
  });

  test("a name or a path with quotes stays one TOML string", () => {
    const ctl = '/opt/v"i\\m\nma/vimma-ctl';
    const text = VIBE.mcpConfig({ vimmaCtl: ctl, ticket: TICKET, port: 1, others: ['a"b'] });
    const s = parseToml(text as string).value as Record<string, any>;
    expect(s.mcp_servers[0].command).toBe(ctl);
    expect(s.mcp_servers[1].name).toBe('a"b');
    expect(s.mcp_servers).toHaveLength(2);
  });

  test("the run folder carries Vimma's instructions for the model (D8)", () => {
    const files = VIBE.runFiles();
    expect(Object.keys(files)).toEqual(["AGENTS.md"]);
    const text = files["AGENTS.md"]!;
    expect(text).toContain(AGENT_INSTRUCTIONS);
    expect(text).toContain("mcp_vimma_chat");
    expect(text).toContain("search_tool_functions");
    // The task's note says the same, since a model may not read its context first.
    expect(VIBE.note).toMatch(/search_tool_functions/);
    expect(VIBE.note).toMatch(/mcp_vimma_chat/);
    expect(VIBE.note).toMatch(/vimma_open/);
    for (const cli of Object.values(CLIS)) {
      if (cli.id !== "vibe") expect(cli.runFiles()).toEqual({});
    }
  });
});

describe("the user's vibe servers (D7)", () => {
  test("the user's servers are read from vibe's files, vimma's own left out", () => {
    const text = [
      'active_model = "devstral"',
      "[[mcp_servers]]",
      'name = "docs"',
      'transport = "stdio"',
      'command = "docs-mcp"',
      "[[mcp_servers]]",
      'name = "vimma_chat"',
      'transport = "stdio"',
      'command = "x"',
      "[[mcp_servers]]",
      'name = "web"',
      'transport = "http"',
      'url = "https://mcp.example/"',
    ].join("\n");
    expect(vibeServers(text)).toEqual(["docs", "web"]);
  });

  test("a file vimma cannot read adds no names, and a name out of shape is skipped", () => {
    expect(vibeServers("not = [toml")).toEqual([]);
    expect(vibeServers("")).toEqual([]);
    expect(vibeServers("mcp_servers = 3")).toEqual([]);
    expect(
      vibeServers('mcp_servers = [{ name = 3 }, { url = "x" }, "s", { name = "ok" }]'),
    ).toEqual(["ok"]);
    // A name Vibe would make vimma_chat is never turned off, so Vimma's entry stays.
    expect(vibeServers('mcp_servers = [{ name = "vimma chat" }, { name = "vimma.chat" }]')).toEqual(
      [],
    );
    // Vibe also drops a leading or trailing _ or -, and keeps 256 characters.
    const edges = ["_vimma_chat", "vimma_chat-", "-vimma.chat_", `vimma_chat${"_".repeat(300)}`];
    const list = edges.map((n) => `{ name = "${n}" }`).join(", ");
    expect(vibeServers(`mcp_servers = [${list}]`)).toEqual([]);
    expect(vibeServers(`mcp_servers = [{ name = "${"a".repeat(256)}vimma_chat" }]`)).toEqual([
      `${"a".repeat(256)}vimma_chat`,
    ]);
  });

  test("vibe's home is VIBE_HOME, else ~/.vibe", () => {
    expect(vibeHome({ VIBE_HOME: "/data/vibe" }, "/home/u")).toBe("/data/vibe");
    expect(vibeHome({}, "/home/u")).toBe("/home/u/.vibe");
    expect(vibeHome({ VIBE_HOME: "" }, "/home/u")).toBe("/home/u/.vibe");
    expect(vibeHome({ VIBE_HOME: "rel/dir" }, "/home/u")).toBeNull();
    // Vibe expands a leading ~ itself.
    expect(vibeHome({ VIBE_HOME: "~/vibe" }, "/home/u")).toBe("/home/u/vibe");
    expect(vibeHome({ VIBE_HOME: "~" }, "/home/u/")).toBe("/home/u");
    expect(vibeHome({ VIBE_HOME: "~/vibe" }, "")).toBeNull();
    expect(vibeHome({}, "")).toBeNull();
    expect(VIBE.userServers).not.toBeNull();
    for (const cli of Object.values(CLIS)) {
      if (cli.id !== "vibe") expect(cli.userServers).toBeNull();
    }
  });
});

describe("vibe's question limit (D6)", () => {
  test("a vibe conversation's questions end at 50 s; the other clis' wait", () => {
    expect(VIBE_QUESTION_MS).toBe(50_000);
    expect(VIBE.questionMs).toBe(VIBE_QUESTION_MS);
    // Vibe cancels a call at 60 s, so the question ends with room for the refusal to reach it.
    expect(VIBE_QUESTION_MS).toBeLessThan(60_000);
    for (const cli of Object.values(CLIS)) {
      if (cli.id !== "vibe") expect(cli.questionMs).toBeNull();
    }
    expect(cliQuestionMs({ kind: "cli", cli: "vibe" })).toBe(50_000);
    expect(cliQuestionMs({ kind: "cli", cli: "codex" })).toBeNull();
    expect(cliQuestionMs({ kind: "cli", cli: "toString" })).toBeNull();
    expect(cliQuestionMs({ kind: "anthropic", cli: "vibe" })).toBeNull();
  });
});

describe("vibe's environment (D9)", () => {
  test("a VIBE_ variable cannot turn back on what the run turns off", () => {
    const base = {
      PATH: "/usr/bin",
      HOME: "/home/u",
      VIBE_HOME: "/data/vibe",
      VIBE_SESSION_LOGGING__ENABLED: "true",
      vibe_enable_connectors: "true",
      VIBE_MCP_SERVERS: '[{"name":"docs","transport":"stdio","command":"docs-mcp"}]',
      VIBE_DEFAULT_AGENT: "mine",
    };
    const env = cliRunEnvironment(VIBE, base, {
      ticket: TICKET,
      port: 4123,
      dir: RUN,
      others: ["docs", "vimma.chat"],
    });
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home/u",
      VIBE_HOME: "/data/vibe",
      // A variable outranks the run folder's file and ~/.vibe/.env alike.
      VIBE_ENABLE_CONNECTORS: "false",
      VIBE_SESSION_LOGGING__ENABLED: "false",
      VIBE_MCP_SERVERS: JSON.stringify([
        { name: "docs", transport: "stdio", command: "/bin/false", disabled: true },
      ]),
    });
    // The ticket stays in the file, for vimma-ctl alone: Vibe's own tools see its environment.
    expect(JSON.stringify(env)).not.toContain(TICKET);
    expect(vibeEnvironment([]).VIBE_MCP_SERVERS).toBe("[]");
  });

  test("the other clis keep the environment's VIBE_ variables", () => {
    const base = { PATH: "/usr/bin", VIBE_SESSION_LOGGING__ENABLED: "true" };
    const o = { ticket: TICKET, port: 4123, dir: RUN, others: [] };
    const codex = cliRunEnvironment(CLIS.codex!, base, o);
    expect(codex).toMatchObject(base);
    expect(codex).toMatchObject(CLIS.codex!.env(o));
    for (const cli of Object.values(CLIS)) {
      if (cli.id !== "vibe") expect(cli.drop).toBeNull();
    }
  });
});

describe("vibe's stream (D3)", () => {
  test("a recorded vibe stream maps to replies, own-tool lines and its report", () => {
    const { out, stream } = events("vibe-3.2.9-task", "devstral");
    expect(out).toEqual([
      { type: "init", model: "devstral", version: "", tools: null },
      { type: "reply", text: "I will open the page." },
      {
        type: "own-tool",
        id: "call00003x",
        text: 'vibe ran its own tool: file_system.bash "echo hi > made.txt && cat made.txt"',
        detail: '{\n  "command": "echo hi > made.txt && cat made.txt"\n}',
      },
      { type: "own-tool-refused", id: "call00003x" },
      {
        type: "own-tool",
        id: "call00004x",
        text: 'vibe ran its own tool: file_system.read_file "made.txt"',
        detail: '{\n  "filePath": "made.txt",\n  "offset": null,\n  "limit": 2000\n}',
      },
      {
        type: "own-tool",
        id: "call00005x",
        text: 'vibe ran its own tool: vibe.web_fetch "http://127.0.0.1:18431/v1/models"',
        detail: '{\n  "url": "http://127.0.0.1:18431/v1/models",\n  "timeout": null\n}',
      },
      { type: "own-tool-refused", id: "call00005x" },
      { type: "reply", text: "It shows the page text." },
      {
        type: "result",
        ok: true,
        error: null,
        usage: { input: 7021, output: 161, cacheRead: 5600 },
        rest: { input: 7021, output: 161, cacheRead: 5600 },
        cost: 0.004928,
        queued: 0,
      },
    ]);
    // The task echoed back, the tool search, Vimma's own call and the approval it answered.
    expect(stream.ignored).toBe(4);
  });

  test("vimma's own effects are ignored, refused or not, and so is the tool search", () => {
    const stream = new VibeStream();
    const out = [
      ...stream.push(effect("search_tool_functions", { status: "completed" })),
      ...stream.push(
        effect("mcp_vimma_chat.vimma_open", { status: "failed", error: { code: "tool_denied" } }),
      ),
      ...stream.push(effect("mcp_vimma_chat.vimma_tabs", { status: "completed" })),
    ];
    expect(out).toEqual([{ type: "init", model: "", version: "", tools: null }]);
  });

  test("another server's call that ran ends the run; a refused one is an own line", () => {
    const ran = events("vibe-3.2.9-other-server").out;
    expect(ran.at(-1)).toEqual({
      type: "fail",
      error: "vibe called an MCP server that is not Vimma's: mcp_other.other_open",
    });
    // Nothing is read after the fail, its report included.
    expect(ran.filter((e) => e.type === "result")).toEqual([]);
    const refused = events("vibe-3.2.9-refused").out;
    expect(refused.filter((e) => e.type === "fail")).toEqual([]);
    expect(refused).toContainEqual({
      type: "own-tool",
      id: "typescript:7:call00002x:0:tool:0",
      text: "vibe ran its own tool: mcp_other.other_open url: https://other.test/",
      detail: '{\n  "url": "https://other.test/"\n}',
    });
    expect(refused).toContainEqual({
      type: "own-tool-refused",
      id: "typescript:7:call00002x:0:tool:0",
    });
    // A failed or cancelled call of another server may have run part of the way.
    for (const status of ["failed", "cancelled"]) {
      const s = new VibeStream();
      const out = s.push(effect("mcp_docs.search", { status, error: { code: "tool_failed" } }));
      expect(out.at(-1)).toMatchObject({ type: "fail" });
    }
  });

  test("a hosted connector's call that ran ends the run; a refused one is an own line", () => {
    // Connectors are routed as connector_<alias>.<tool> (Vibe 3.2.9's connector registry).
    const ran = new VibeStream().push(
      effect("connector_web_search.open_url", { status: "completed" }),
    );
    expect(ran.at(-1)).toEqual({
      type: "fail",
      error: "vibe called a connector, which the run turns off: connector_web_search.open_url",
    });
    const refused = new VibeStream().push(
      effect("connector_mail.send", { status: "failed", error: { code: "tool_denied" } }),
    );
    expect(refused.map((e) => e.type)).toEqual(["init", "own-tool", "own-tool-refused"]);
  });

  test("a server named like vimma's but longer is another server", () => {
    const s = new VibeStream();
    const out = s.push(effect("mcp_vimma_chat_x.vimma_open", { status: "completed" }));
    expect(out.at(-1)).toEqual({
      type: "fail",
      error: "vibe called an MCP server that is not Vimma's: mcp_vimma_chat_x.vimma_open",
    });
  });

  test("a discarded reply is not a reply, and a stopped run's report is its error", () => {
    const { out } = events("vibe-3.2.9-stopped-reply");
    expect(out).toEqual([
      { type: "init", model: "", version: "", tools: null },
      {
        type: "result",
        ok: false,
        error: "vibe stopped: turn_limit",
        usage: { input: 0, output: 0, cacheRead: 0 },
        rest: { input: 0, output: 0, cacheRead: 0 },
        cost: null,
        queued: 0,
      },
    ]);
  });

  test("a call vibe cancelled at its limit is not a line of its own", () => {
    const { out } = events("vibe-3.2.9-timeout");
    expect(out.map((e) => e.type)).toEqual(["init", "reply", "result"]);
  });

  test("a line over 1 MiB ends the run", () => {
    const s = new VibeStream();
    const out = s.push("x".repeat(CLI_STREAM_LIMITS.line + 1));
    expect(out).toEqual([
      {
        type: "fail",
        error:
          "vibe wrote a line over 1 MiB, more than Vimma reads: try the task again, and report it if it repeats",
      },
    ]);
  });

  test("an effect or a message out of shape is skipped", () => {
    const s = new VibeStream();
    s.push(line({ type: "message", role: "user", content: [] }));
    const out = [
      ...s.push(line({ type: "effect", detail: null, state: {} })),
      ...s.push(line({ type: "effect", detail: { toolName: 3 }, state: {} })),
      ...s.push(line({ type: "message", role: "assistant", content: "text", outcome: {} })),
      ...s.push(
        line({
          type: "message",
          role: "assistant",
          content: [{ type: "text", text: "  " }],
          outcome: { type: "committed" },
        }),
      ),
      ...s.push(
        line({
          type: "message",
          role: "assistant",
          content: [
            { type: "text", text: "One, " },
            { type: "image" },
            { type: "text", text: "two." },
          ],
          outcome: { type: "committed" },
        }),
      ),
    ];
    expect(out).toEqual([{ type: "reply", text: "One, two." }]);
  });
});

describe("vibe's report (D3, D4)", () => {
  test("vibe's report gives tokens with the cached part, cost and outcome", () => {
    const s = new VibeStream();
    const r = JSON.parse(report("vibe-3.2.9-task"));
    expect(s.report(JSON.stringify(r))).toEqual([
      {
        type: "result",
        ok: true,
        error: null,
        usage: { input: 7021, output: 161, cacheRead: 5600 },
        rest: { input: 7021, output: 161, cacheRead: 5600 },
        cost: 0.004928,
        queued: 0,
      },
    ]);
    // Cached input is part of the input, never more of it; a cost of zero is no estimate.
    const odd = { ...r, usage: { input_tokens: 10, output_tokens: 2, cached_input_tokens: 99 } };
    expect(new VibeStream().report(JSON.stringify({ ...odd, cost_usd: 0 }))[0]).toMatchObject({
      usage: { input: 10, output: 2, cacheRead: 10 },
      cost: null,
    });
    expect(new VibeStream().report(JSON.stringify({ ...r, usage: "x" }))[0]).toMatchObject({
      usage: null,
      rest: null,
    });
  });

  test("a report that names vimma_chat as not connected fails the task", () => {
    const { out } = events("vibe-3.2.9-not-connected");
    expect(out.at(-1)).toEqual({ type: "fail", error: "vibe could not start vimma-ctl" });
    // Another server's warning is not Vimma's.
    const r = JSON.parse(report("vibe-3.2.9-task"));
    const other = {
      ...r,
      warnings: [{ message: "MCP server 'docs' failed to connect: mcp_timeout." }],
    };
    expect(new VibeStream().report(JSON.stringify(other))[0]).toMatchObject({ ok: true });
  });

  test("a refused key is the run's error, with vibe's own way to log in", () => {
    const { out } = events("vibe-3.2.9-bad-key");
    const result = out.at(-1) as any;
    expect(result).toMatchObject({
      type: "result",
      ok: false,
      error: "Invalid API key (from env var FAKE_KEY). Please check your API key and try again.",
    });
    expect(cliLoginHint(VIBE, exitText(VIBE, 1, "", result.error))).toBe("run vibe --setup");
    expect(
      cliLoginHint(
        VIBE,
        "Error: Missing MISTRAL_API_KEY environment variable for mistral provider",
      ),
    ).toBe("run vibe --setup");
    expect(cliLoginHint(VIBE, "Error: the model API failed")).toBeNull();
  });

  test("a run whose own settings turned back on what the run turns off fails (D9)", () => {
    // Recorded under Vimma's run folder, with ~/.vibe/.env turning them on and no VIBE_ variables.
    const { out } = events("vibe-3.2.9-overridden", "", true);
    expect(out.at(-1)).toEqual({
      type: "result",
      ok: false,
      error:
        "vibe may have kept this session in its logs: vibe's own settings (an agent profile, a " +
        "managed or an admin configuration) turned on session logging, connectors and the " +
        "server other, which the run turns off",
      usage: { input: 4006, output: 86, cacheRead: 3200 },
      rest: { input: 4006, output: 86, cacheRead: 3200 },
      cost: 0.002768,
      queued: 0,
    });
    // The same run with Vimma's VIBE_ variables kept its settings.
    expect(events("vibe-3.2.9-vimma-settings", "", true).out.at(-1)).toMatchObject({
      type: "result",
      ok: true,
      error: null,
    });
    const base = JSON.parse(rawReport("vibe-3.2.9-vimma-settings"));
    const only = (config: object) =>
      new VibeStream().report(JSON.stringify({ ...base, config: { ...SETTINGS, ...config } }))[0];
    expect(only({ enable_connectors: true })).toMatchObject({
      ok: false,
      error:
        "vibe's own settings (an agent profile, a managed or an admin configuration) turned on " +
        "connectors, which the run turns off",
    });
    const servers = [
      { name: "vimma_chat", disabled: false },
      { name: "a", disabled: true },
      { name: "b\u202e", disabled: false },
      { name: "c" },
    ];
    expect(only({ mcp_servers: servers })).toMatchObject({
      ok: false,
      error:
        "vibe's own settings (an agent profile, a managed or an admin configuration) turned on " +
        "the servers b and c, which the run turns off",
    });
    // A report that does not say what it ran with is not taken on trust.
    const bare = { ...base };
    delete bare.config;
    expect(new VibeStream().report(JSON.stringify(bare))[0]).toMatchObject({
      ok: false,
      error: "vibe's report does not say which settings it ran with",
    });
  });

  test("no report, one out of shape or one too long gives no result", () => {
    expect(new VibeStream().report(null)).toEqual([]);
    expect(new VibeStream().report("{")).toEqual([]);
    expect(new VibeStream().report("[1]")).toEqual([]);
    expect(new VibeStream().report(JSON.stringify({ outcome: 3 }))).toEqual([]);
    const long = JSON.stringify({ outcome: "finished", pad: "x".repeat(VIBE_REPORT_LIMIT) });
    expect(new VibeStream().report(long)).toEqual([
      { type: "fail", error: "vibe wrote a report over 1 MiB" },
    ]);
    expect(VIBE_REPORT_LIMIT).toBe(1024 * 1024);
  });

  test("a report's error is plain text on one entry", () => {
    const r = {
      outcome: "infrastructure_failure",
      error: { message: "bad\u202egateway\nnext" },
      config: SETTINGS,
    };
    expect(new VibeStream().report(JSON.stringify(r))[0]).toMatchObject({
      ok: false,
      error: "badgateway\nnext",
    });
  });
});
