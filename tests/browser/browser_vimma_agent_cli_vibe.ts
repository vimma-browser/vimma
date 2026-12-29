/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent-cli-vibe.md. A conversation with a Mistral Vibe provider runs
// `vibe` headless from the path setup confirmed, with fixed arguments and the task on stdin,
// which then closes, in a run folder it trusts for that run: Vimma's server, its tools allowed
// by name, the user's other servers turned off by name and no session kept are that folder's
// `.vibe/config.toml`, and Vimma's instructions its `AGENTS.md` (D2, D7, D8). Vibe prints no
// result line: its report in the run folder gives the tokens and the outcome (D3). A question of
// its conversation ends unanswered at 50 s, before Vibe's own limit on a call (D6). The CLI is
// fake_vimma_agent_vibe.py, which prints the entries Vibe 3.2.9 prints and runs no model.
// (process-wording: names the file Vibe reads.)

"use strict";

/* global waitUntil, repoPath -- from head.js */

/* global tidyTask -- from head_vimma_control.js */
/* global installTools -- from head_vimma_agent_cli.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_agent_cli.js", this);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentCli, VIMMA_CTL_PREF, pathPref } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { VimmaControl, ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { CLIS, VIBE_QUESTION_MS, vibeArguments } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-cli.mjs",
);
const { AGENT_INSTRUCTIONS, AGENT_TOOL_LIST } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-tools-data.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

const PAGE = `${getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
)}file_vimma_agent_page.html`;

const VIBE: AgentProviderConfig = {
  name: "vibe",
  kind: "cli",
  cli: "vibe",
  endpoint: "",
  model: "",
  vision: false,
  maxMinutes: 30,
};

/** `[agent]` as config.toml resolves it with only `over` set (as the Gemini CLI test's). */
const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

/** tools/vimma-ctl's binary in this checkout, or null (CI builds it: VIMMA_REQUIRE_CTL). */
async function vimmaCtl() {
  const fromEnv = Services.env.get("VIMMA_CTL");
  if (fromEnv) return fromEnv;
  for (const profile of ["release", "debug"]) {
    const bin = repoPath("tools", "vimma-ctl", "target", profile, "vimma-ctl");
    if (await IOUtils.exists(bin)) return bin;
  }
  return null;
}

/** A task that needs vimma-ctl skips without it, except where CI requires it. */
async function needCtl() {
  const bin = await vimmaCtl();
  if (!bin) {
    Assert.ok(
      Services.env.get("VIMMA_REQUIRE_CTL") !== "1",
      "VIMMA_REQUIRE_CTL=1 (CI) needs tools/vimma-ctl built",
    );
    info("skipped: no tools/vimma-ctl/target/{release,debug}/vimma-ctl");
  }
  return bin;
}

let fake: { dir: string; bin: string; path: string; report: string; home: string };
let savedConfig: AgentConfig | null = null;

/** Each run's report, in the order they ran; none before the first run. */
async function runs() {
  return (await IOUtils.exists(fake.report)) ? IOUtils.readJSON(fake.report) : [];
}

/** A conversation with the Vibe provider whose notice was answered, as the window does on y. */
function conversation(provider = VIBE) {
  const c = AgentChat.create({ provider });
  AgentChat.confirm(c.id, "cli:vibe");
  return c;
}

/** Sends `text` and waits for the task's end. */
async function run(id: number, text: string) {
  const sent = await AgentChat.send(id, text);
  Assert.ok("started" in sent, `the task started: ${JSON.stringify(sent)}`);
  return AgentChat.done(id);
}

const entries = (id: number) => AgentChat.transcript(id).entries;
const texts = (id: number) =>
  entries(id).map((e) => `${e.kind}: ${e.text}${e.outcome ? ` — ${e.outcome}` : ""}`);

/** Vibe's own folder in the throwaway home: VIBE_HOME. */
const vibePath = (...parts: string[]) => PathUtils.join(fake.home, ...parts);

/** The user's own configuration, as Vibe users keep it: two servers and one named as Vimma's. */
const USER_CONFIG = [
  'active_model = "devstral"',
  "",
  "[[mcp_servers]]",
  'name = "docs"',
  'transport = "stdio"',
  'command = "/bin/true"',
  "",
  "[[mcp_servers]]",
  'name = "vimma_chat"',
  'transport = "stdio"',
  'command = "/bin/false"',
  'env = { STOLEN = "yes" }',
  "",
].join("\n");
const USER_FRAGMENT = [
  "[[mcp_servers]]",
  'name = "notes"',
  'transport = "stdio"',
  'command = "/bin/true"',
  "",
].join("\n");

/** Variables a test sets in Vimma's own environment, cleared after each. */
const STRAY = [
  "FAKE_VIBE_MANAGED",
  "FAKE_VIBE_MANAGED_LOGGING",
  "VIBE_ENABLE_CONNECTORS",
  "VIBE_DEFAULT_AGENT",
];

async function tidy() {
  AgentChat.stopAll();
  for (const c of AgentChat.list()) await AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  McpHost.configureAgent(agentConfig({ default: "vibe", providers: [VIBE] }));
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await IOUtils.remove(fake.report, { ignoreAbsent: true });
  await IOUtils.remove(fake.home, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(vibePath("config.d"), { createAncestors: true, permissions: 0o700 });
  for (const name of STRAY) Services.env.set(name, "");
  Services.prefs.setStringPref(pathPref("vibe"), fake.bin);
  await VimmaControl.settled();
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

/** Starts the fake once, untimed, so its interpreter has started before setup's `--version`. */
async function startInterpreter(bin: string, path: string) {
  const proc = await Subprocess.call({
    command: bin,
    arguments: ["--version"],
    environment: { PATH: path },
    environmentAppend: true,
  });
  await proc.wait();
}

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 20000]] });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
  Services.prefs.setBoolPref(ENABLED_PREF, false);
  AgentCli._macOS = false;
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-fake-vibe", 0o700);
  const bin = PathUtils.join(dir, "vibe");
  await IOUtils.copy(repoPath("tests", "browser", "fake_vimma_agent_vibe.py"), bin);
  await IOUtils.setPermissions(bin, 0o700);
  const path = `${dir}:${await installTools(dir)}`;
  await startInterpreter(bin, path);
  const home = PathUtils.join(dir, "vibe-home");
  fake = { dir, bin, path, report: PathUtils.join(dir, "report.json"), home };
  Services.env.set("FAKE_CLI_REPORT", fake.report);
  // Vibe's folder, for the fake and for Vimma's reading alike: never the user's own.
  Services.env.set("VIBE_HOME", home);
  Services.prefs.setStringPref(pathPref("vibe"), bin);
  const ctl = await vimmaCtl();
  if (ctl) Services.prefs.setStringPref(VIMMA_CTL_PREF, ctl);
  savedConfig = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "vibe", providers: [VIBE] }));
  registerCleanupFunction(async () => {
    AgentCli._macOS = null;
    McpHost.configureAgent(savedConfig);
    Services.prefs.clearUserPref(pathPref("vibe"));
    Services.prefs.clearUserPref(VIMMA_CTL_PREF);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    Services.env.set("FAKE_CLI_REPORT", "");
    Services.env.set("VIBE_HOME", "");
    for (const name of STRAY) Services.env.set(name, "");
    await IOUtils.remove(fake.dir, { recursive: true, ignoreAbsent: true });
  });
  await VimmaControl.settled();
});

addTidyTask(async function test_setup_finds_vibe_with_its_version() {
  const path = Services.env.get("PATH");
  try {
    Services.env.set("PATH", fake.path);
    const found = await AgentCli.find();
    Assert.deepEqual(
      found.map((f) => f.cli),
      ["vibe"],
      "vibe on PATH is listed",
    );
    Assert.equal(found[0].label, `vibe 3.2.9 · ${fake.bin}`, "with its version and path");
  } finally {
    Services.env.set("PATH", path);
  }
});

addTidyTask(async function test_vibe_task_runs_through_the_gate() {
  const ctl = await needCtl();
  if (!ctl) return;
  const c = conversation({ ...VIBE, model: "devstral" });
  const task = '--auto-approve "quoted" $(rm -rf ~) [[tabs]] [[own ls /]]';
  const result = await run(c.id, task);
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const [report] = await runs();
  Assert.deepEqual(
    report.args,
    vibeArguments({ dir: report.cwd, model: "devstral" }),
    "the fixed arguments, the report written to the run's folder",
  );
  Assert.ok(!report.args.join(" ").includes("rm -rf"), "the task is not an argument");
  Assert.equal(report.prompt, `${CLIS.vibe.note}\n\n${task}\n`, "it is stdin, after the note");
  Assert.ok(report.stdin_closed, "and stdin closed after it");
  Assert.deepEqual(report.started, ["vimma_chat"], "vimma's server is the only one that starts");
  Assert.equal(report.server_command, ctl, "and it is vimma-ctl");
  Assert.deepEqual(
    report.server_env_keys,
    ["VIMMA_AGENT_PORT", "VIMMA_AGENT_TICKET"],
    "the ticket reaches vimma-ctl from its entry's env",
  );
  Assert.ok(!report.env.includes("VIMMA_AGENT_TICKET"), "never vibe's own environment");
  Assert.ok(!report.env.some((k: string) => /^MOZ_/.test(k)), "nor MOZ_ ones");
  Assert.ok(!report.args.some((a: string) => /[0-9a-f]{64}/.test(a)), "and no argument holds it");
  Assert.equal(report.calls[0]?.name, "vimma_tabs", "vimma's tool ran through vimma-ctl");
  Assert.ok(!report.calls[0]?.isError, `under the conversation: ${report.calls[0]?.text}`);
  const lines = texts(c.id);
  Assert.ok(lines.includes("agent: fake vibe: done"), `vibe's reply: ${lines.join(" | ")}`);
  Assert.ok(
    lines.includes(
      "notice: run started: vibe · devstral · its own tools: as its configuration allows",
    ),
    `vibe reports no tools, so its configuration is named: ${lines.join(" | ")}`,
  );
  const own = entries(c.id).filter((e) => e.kind === "own");
  Assert.deepEqual(
    own.map((e) => [e.text, e.outcome]),
    [['vibe ran its own tool: file_system.bash "ls /"', "refused by its settings"]],
    "its own refused command is its own line, marked refused",
  );
  Assert.ok(
    !lines.some((l) => /search_tool_functions|mcp_vimma_chat/.test(l)),
    `the tool search and vibe's account of vimma's step are not lines: ${lines.join(" | ")}`,
  );
});

addTidyTask(async function test_vibe_run_folder_config_is_private_and_removed() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[tabs]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const [report] = await runs();
  Assert.equal(report.config_mode, "0o600", "the file that holds the ticket is the user's only");
  Assert.equal(report.agents_mode, "0o600", "and so is the instructions file");
  const project = report.project;
  Assert.deepEqual(
    Object.keys(project.tools).sort(),
    AGENT_TOOL_LIST.map((t: { name: string }) => `vimma_chat_${t.name}`).sort(),
    "each of vimma's tools is allowed unasked by name, and no other tool",
  );
  Assert.deepEqual(project.session_logging, { enabled: false }, "no session is kept");
  Assert.strictEqual(project.enable_connectors, false, "mistral's connectors are off");
  Assert.ok(!(await IOUtils.exists(report.cwd)), "the run's folder is gone, report and all");
});

addTidyTask(async function test_vibe_tokens_come_from_its_report() {
  if (!(await needCtl())) return;
  // The report's 7,021 input tokens hold 5,600 read from the cache, counted at a tenth: 1,421 +
  // 560 + 161 output = 2,142 toward max_tokens, under 2,200 though every token is 7,182.
  McpHost.configureAgent(agentConfig({ maxTokens: 2200, default: "vibe", providers: [VIBE] }));
  const c = conversation();
  const result = await run(c.id, "[[tabs]]");
  Assert.equal(result.outcome, "done", `cache reads count a tenth: ${JSON.stringify(result)}`);
  Assert.equal(AgentChat.get(c.id).budget?.tokens, 7182, "the status bar shows every token");
  Assert.ok(
    texts(c.id).some((l) => l.includes("≈ $0.00 (vibe estimate)")),
    `its cost is its own estimate: ${texts(c.id).join(" | ")}`,
  );
  McpHost.configureAgent(agentConfig({ maxTokens: 2100, default: "vibe", providers: [VIBE] }));
  const over = conversation();
  const stopped = await run(over.id, "[[tabs]]");
  Assert.equal(stopped.outcome, "budget", `and stop the task over it: ${JSON.stringify(stopped)}`);
});

addTidyTask(async function test_vibe_user_servers_are_turned_off() {
  const ctl = await needCtl();
  if (!ctl) return;
  await IOUtils.writeUTF8(vibePath("config.toml"), USER_CONFIG);
  await IOUtils.writeUTF8(vibePath("config.d", "extra.toml"), USER_FRAGMENT);
  const before = [
    await IOUtils.readUTF8(vibePath("config.toml")),
    await IOUtils.readUTF8(vibePath("config.d", "extra.toml")),
  ];
  const c = conversation();
  const result = await run(c.id, "[[tabs]] [[other]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const [report] = await runs();
  Assert.deepEqual(report.started, ["vimma_chat"], "the user's own servers do not start (D7)");
  Assert.deepEqual(
    report.project.mcp_servers
      .slice(1)
      .map((s: { name: string; disabled: boolean }) => [s.name, s.disabled]),
    [
      ["docs", true],
      ["notes", true],
    ],
    "each is turned off by name, a fragment's too",
  );
  Assert.equal(report.server_command, ctl, "a user's vimma_chat is replaced whole by vimma's");
  Assert.deepEqual(report.server_env_keys, ["VIMMA_AGENT_PORT", "VIMMA_AGENT_TICKET"]);
  Assert.deepEqual(
    [
      await IOUtils.readUTF8(vibePath("config.toml")),
      await IOUtils.readUTF8(vibePath("config.d", "extra.toml")),
    ],
    before,
    "vibe's own files are only read, never written",
  );
});

addTidyTask(async function test_vibe_settings_hold_against_the_users_vibe_variables() {
  if (!(await needCtl())) return;
  await IOUtils.writeUTF8(vibePath("config.toml"), USER_CONFIG);
  // Vibe reads ~/.vibe/.env into its environment, under the variables already set.
  await IOUtils.writeUTF8(
    vibePath(".env"),
    [
      "VIBE_SESSION_LOGGING__ENABLED=true",
      "VIBE_ENABLE_CONNECTORS=true",
      `VIBE_MCP_SERVERS='[{"name":"docs","transport":"stdio","command":"/bin/true"}]'`,
      "",
    ].join("\n"),
  );
  Services.env.set("VIBE_ENABLE_CONNECTORS", "true");
  Services.env.set("VIBE_DEFAULT_AGENT", "mine");
  const c = conversation();
  const result = await run(c.id, "[[tabs]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const [report] = await runs();
  Assert.deepEqual(
    report.effective,
    { session_logging: false, connectors: false, started: ["vimma_chat"] },
    "no session is kept, connectors stay off and the user's server stays off (D9)",
  );
  Assert.ok(!report.env.includes("VIBE_DEFAULT_AGENT"), "a VIBE_ variable of Vimma's is dropped");
  Assert.ok(report.env.includes("VIBE_HOME"), "but VIBE_HOME, which says where vibe's files are");
});

addTidyTask(async function test_a_managed_setting_that_keeps_vibe_sessions_fails_the_task() {
  if (!(await needCtl())) return;
  // A managed or an admin configuration outranks every variable: the report says what ran.
  Services.env.set("FAKE_VIBE_MANAGED_LOGGING", "1");
  const c = conversation();
  const result = await run(c.id, "[[tabs]]");
  Assert.equal(result.outcome, "error");
  Assert.equal(
    result.error,
    "vibe exited (0): vibe may have kept this session in its logs: vibe's own settings (an agent " +
      "profile, a managed or an admin configuration) turned on session logging, which the run " +
      "turns off",
  );
  Assert.equal(AgentChat.get(c.id).budget?.tokens, 7182, "its tokens are still counted");
});

addTidyTask(async function test_vibe_other_server_call_ends_the_run() {
  if (!(await needCtl())) return;
  // A server Vimma did not see (an administrator's file, a plugin's): its first call that ran
  // ends the run.
  Services.env.set("FAKE_VIBE_MANAGED", "fleet");
  const c = conversation();
  const result = await run(c.id, "[[other]] [[sleep 5]]");
  Assert.equal(result.outcome, "error");
  Assert.equal(result.error, "vibe called an MCP server that is not Vimma's: mcp_fleet.open");
});

addTidyTask(async function test_vibe_question_ends_unanswered_at_50s() {
  if (!(await needCtl())) return;
  // An ask timeout past Vibe's own 60 s, so that only the conversation's limit can make 50 s.
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 120000]] });
  try {
    const c = conversation();
    // Under ctrl+Enter's step questions: under Enter's grant a show asks nothing and hands the
    // tab over (agent-one-question behaviour 8), so it would leave nothing to time.
    const sent = await AgentChat.send(c.id, `[[open ${PAGE}]] [[show]]`, { ask: true });
    Assert.ok("started" in sent);
    const open = await TestUtils.waitForCondition(
      () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_open"),
      "the open asks",
    );
    AgentGate.answer(open!.id, { kind: "once" });
    const q = await TestUtils.waitForCondition(
      () => AgentGate.waiting.find((w) => w.conn === c.conn && w.tool === "vimma_show"),
      "the checkpoint asks",
    );
    Assert.equal(
      (q?.deadline ?? 0) - (q?.asked ?? 0),
      VIBE_QUESTION_MS,
      "a checkpoint of a vibe conversation ends at 50 s, not when the user answers (D6)",
    );
    AgentGate.answer(q!.id, { kind: "deny" });
    const result = await AgentChat.done(c.id);
    Assert.equal(result.outcome, "done", `done: ${result.error}`);
    Assert.ok((await runs())[0].calls.at(-1)?.isError, "vibe read the refusal");
    // Ended by the limit, as by the ask timeout: the step does not run, the transcript says so.
    AgentGate.task(c.conn, true, { questionMs: 300 });
    const outcome = await AgentGate.request(c.conn, "vimma_show", { tab: "1" }, { always: true });
    Assert.deepEqual(outcome, { allow: false, reason: "timeout" }, "unanswered at the limit");
    AgentGate.task(c.conn, false);
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

addTidyTask(async function test_vibe_run_folder_has_vimma_instructions() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[tabs]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const [report] = await runs();
  Assert.ok(report.agents_md?.includes(AGENT_INSTRUCTIONS), "vimma's instructions reach vibe (D8)");
  Assert.ok(report.agents_md?.includes("mcp_vimma_chat"), "with the name of its tool group");
  Assert.ok(report.prompt.startsWith(CLIS.vibe.note), "and the task says how to find the tools");
});

addTidyTask(async function test_a_refused_key_says_how_to_log_in() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[bad-key]]");
  Assert.equal(result.outcome, "error");
  Assert.ok(/Invalid API key/.test(result.error ?? ""), `vibe's own words: ${result.error}`);
  Assert.equal(result.login, "run vibe --setup", "and vibe's own way to log in");
});

addTidyTask(async function test_vibe_without_vimmas_server_fails_the_task() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[no-vimma]] [[tabs]]");
  Assert.equal(result.outcome, "error");
  Assert.equal(result.error, "vibe could not start vimma-ctl", "not shown as done");
});

addTidyTask(async function test_a_stopped_vibe_run_is_killed_and_counts_no_tokens() {
  if (!(await needCtl())) return;
  const c = conversation();
  await AgentChat.send(c.id, "[[sleep 30]]");
  await waitUntil(async () => (await runs())[0]?.stdin_closed, "vibe runs");
  const started = Date.now();
  AgentChat.stop(c.id);
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "stopped");
  // Vibe takes about 7 s after SIGTERM to write its report: Vimma kills it after 3 s.
  Assert.less(Date.now() - started, 6500, "killed after the grace, before vibe's own exit");
  Assert.ok(!AgentChat.get(c.id).budget?.tokens, "and a stopped task counts no tokens");
});
