/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent-cli.md, delivery 2 (C2, C4-C13 for Claude Code). A conversation
// with an agent CLI provider runs the program setup confirmed, with fixed arguments and the task
// on stdin, in an empty private folder that goes with the run; its only MCP server is the real
// vimma-ctl mcp with the run's ticket, so its steps are the conversation's, under its grant, and
// counted by the gate. A stop closes the ticket's connection before the signal. The CLI is
// fake_vimma_agent_cli.py, which speaks Claude Code's stream-json and runs no model.

"use strict";

/* global focusContent, waitUntil, runCommandLine, shownNoticeText, shownPromptText, repoPath -- from head.js */
/* global tidyTask -- from head_vimma_control.js */
/* global installTools -- from head_vimma_agent_cli.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global AppConstants, FileUtils -- the browser window's */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_agent_cli.js", this);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentCli, CLI_ENABLED_PREF, VIMMA_CTL_PREF, pathPref } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
);
const { endProcess } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/end-process.mjs",
);
const { AgentHandoff } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/agent-handoff.mjs",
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
const { providerKey } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-setup.mjs",
);
const { CLIS, claudeArguments, searchFolders } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-cli.mjs",
);
const { chatHeader, sendNotice: windowNotice } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-chat.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { AgentStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentStore.sys.mjs",
);
const { OSKeyStore } = ChromeUtils.importESModule("resource://gre/modules/OSKeyStore.sys.mjs");
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const { Budget } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-budget.mjs",
);
const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const CLI: AgentProviderConfig = {
  name: "claude",
  kind: "cli",
  cli: "claude-code",
  endpoint: "",
  model: "",
  vision: false,
  maxMinutes: 30,
};

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

/**
 * `[agent]` as config.toml resolves it with only `over` set: AGENT_DEFAULTS' budgets, no default
 * provider, local_only off and no keep_days or keep_results (the product reads each of these
 * with `??`, so a config that leaves them out works the same).
 */
const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

// A conversation's tabs are in its own container of the agent workspace (agent-chat-v2 V22).
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId));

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

/**
 * Starts the fake once, untimed, with the PATH its setup test gives it, so that its interpreter
 * has started before setup's `--version` gets VERSION_MS: the first python3 start of a fresh
 * macOS runner took 2 to 5 s, and the first fake the suite runs was listed with no version
 * (#917).
 * @param dir the fake's PATH
 */
async function startInterpreter(bin: string, dir: string) {
  const proc = await Subprocess.call({
    command: bin,
    arguments: ["--version"],
    environment: { PATH: dir },
    environmentAppend: true,
  });
  await proc.wait();
}

/**
 * The fake CLI, copied as `claude` into a fresh 0700 folder; its report file beside it, and
 * `path`, a PATH that finds it and the programs it runs but no agent CLI of the machine's.
 */
async function installFake() {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-fake-cli", 0o700);
  const bin = PathUtils.join(dir, "claude");
  await IOUtils.copy(repoPath("tests", "browser", "fake_vimma_agent_cli.py"), bin);
  await IOUtils.setPermissions(bin, 0o700);
  const path = `${dir}:${await installTools(dir)}`;
  await startInterpreter(bin, path);
  const report = PathUtils.join(dir, "report.json");
  Services.env.set("FAKE_CLI_REPORT", report);
  Services.prefs.setStringPref(pathPref("claude-code"), bin);
  return { dir, bin, report, path };
}

/**
 * What the fake CLI wrote of its run (fake_vimma_agent_cli.py): its arguments, folder and
 * environment's names, the lines on its input, each vimma-ctl call it made, its MCP
 * configuration, its PATH, and the times it ignored SIGTERM and saw its input close.
 */
type FakeReport = {
  args: string[];
  cwd: string;
  env: string[];
  path: string | null;
  lines: { message: { content: string } }[];
  calls: { name: string; isError: boolean; text: string; at: number }[];
  mcp_config_mode: string | null;
  dir_mode: string | null;
  mcp_servers: string[];
  server_command: string;
  server_args: string[];
  server_env_keys: string[];
  ignoring_term?: boolean;
  stdin_closed?: number;
};

async function readReport(path: string): Promise<FakeReport> {
  return IOUtils.readJSON(path);
}

/** A conversation with the CLI provider whose notice was answered, as the window does on y. */
function conversation(provider = CLI) {
  const c = AgentChat.create({ provider });
  AgentChat.confirm(c.id, "cli:claude-code");
  return c;
}

/** Sends `text` and waits for the task's end. */
async function run(id: number, text: string) {
  const sent = await AgentChat.send(id, text);
  Assert.ok("started" in sent, `the task started: ${JSON.stringify(sent)}`);
  return AgentChat.done(id);
}

/** The transcript's log: its steps run under the grant included, which have no line. */
const entries = (id: number) => AgentChat.transcript(id).log;
/** Steps the gate recorded for the conversation, as its transcript keeps them. */
const stepCount = (id: number) =>
  entries(id).filter((e) => e.kind === "step" || e.kind === "checkpoint").length;
const texts = (id: number) =>
  entries(id).map((e) => `${e.kind}: ${e.text}${e.outcome ? ` — ${e.outcome}` : ""}`);

/**
 * The fake CLI that setup installs.
 */
let fake: { dir: string; bin: string; report: string; path: string };
let savedConfig: AgentConfig | null = null;

async function tidy() {
  AgentChat.stopAll();
  for (const c of AgentChat.list()) await AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  McpHost.configureAgent(agentConfig({ default: "claude", providers: [CLI] }));
  // Every window of these tests has its workspaces, main among them.
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await IOUtils.remove(fake.report, { ignoreAbsent: true });
  Services.prefs.setStringPref(pathPref("claude-code"), fake.bin);
  await VimmaControl.settled();
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [["vimma.mcp.askTimeoutMs", 20000]],
  });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
  Services.prefs.setBoolPref(ENABLED_PREF, false);
  // The machine's own login shell and install folders stay out of every test but those that
  // stand in for them (installLoginShell), on macOS too.
  AgentCli._macOS = false;
  fake = await installFake();
  const ctl = await vimmaCtl();
  if (ctl) Services.prefs.setStringPref(VIMMA_CTL_PREF, ctl);
  savedConfig = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "claude", providers: [CLI] }));
  registerCleanupFunction(async () => {
    McpHost.configureAgent(savedConfig);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    Services.prefs.clearUserPref(pathPref("claude-code"));
    Services.prefs.clearUserPref(VIMMA_CTL_PREF);
    Services.env.set("FAKE_CLI_REPORT", "");
    AgentCli._macOS = null;
    await IOUtils.remove(fake.dir, { recursive: true, ignoreAbsent: true });
  });
  await VimmaControl.settled();
});

addTidyTask(async function test_setup_lists_only_found_clis_and_stores_the_path() {
  const path = Services.env.get("PATH");
  try {
    // The fake's own folder and the programs it runs: no real CLI of the machine's.
    Services.env.set("PATH", fake.path);
    const found = await AgentCli.find();
    Assert.deepEqual(
      found.map((f) => f.cli),
      ["claude-code"],
      "the one supported CLI on PATH is listed",
    );
    // The path PATH holds, links kept (C4).
    Assert.equal(found[0].label, `claude 2.1.303 · ${fake.bin}`, "with its version and path");
    Assert.equal(found[0].problem, null, "and nothing wrong with its file");
    Services.env.set("PATH", "/nonexistent-vimma-test");
    Assert.deepEqual(await AgentCli.find(), [], "none found, none listed");
    Assert.equal(
      AgentCli.noneFound(),
      "no agent CLI found on PATH (looked for claude, codex, gemini, vibe); install one and log in to it first",
      "and setup says which names it looked for",
    );
  } finally {
    Services.env.set("PATH", path);
  }
  Services.prefs.clearUserPref(pathPref("claude-code"));
  AgentCli.use("claude-code", fake.bin);
  Assert.equal(
    Services.prefs.getStringPref(pathPref("claude-code"), ""),
    fake.bin,
    "picking it stores the absolute path in its pref",
  );
});

const $ = (id: string) => document.getElementById(id);
/** The window's state: VimmaHost has started this window. */
const hostState = () => found(VimmaHost._state(window));
const promptOpen = () => {
  const el = $("vimma-rename");
  return !!el && !el.hidden;
};
const promptInput = () => $("vimma-rename-input") as HTMLInputElement;
const chatRows = () => [
  ...document.querySelectorAll("#vimma-agent-chat-log .vimma-agent-chat-row"),
];

/**
 * The window's setup of the fake CLI, as a user does it: `:agent model` from a page, the
 * `add: agent CLI` row, then the CLI it found, with the fake first on PATH. A config.toml of
 * the test's own takes what setup saves. Resolves with that file's path.
 */
async function inWindowSetup(task: (path: string) => Promise<void>) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-cli-config");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n");
  const PATH = Services.env.get("PATH");
  Services.env.set("PATH", `${fake.dir}:${PATH}`);
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", path]] });
  try {
    await ConfigHost.reload();
    McpHost.configureAgent(agentConfig({ default: null, providers: [] }));
    Services.prefs.clearUserPref(pathPref("claude-code"));
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
    await focusContent(tab.linkedBrowser);
    await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
    await task(path);
  } finally {
    hostState().openChat().close();
    Services.env.set("PATH", PATH);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** `:agent model`, then `add: agent CLI` and the CLI it lists first. */
async function pickFoundCli() {
  // From the page, so `:` is Vimma's command line and not text in the window's input.
  hostState().openChat().close();
  await runCommandLine("agent model");
  await waitUntil(
    () =>
      chatRows().some((r) =>
        r.textContent.includes("add: agent CLI (Claude Code, Codex, Gemini CLI, Mistral Vibe)"),
      ),
    "the picker offers an agent CLI",
  );
  const at = chatRows().findIndex((r) => r.textContent.includes("add: agent CLI"));
  for (let i = 0; i < chatRows().length; i++) EventUtils.synthesizeKey("k");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => chatRows()[0]?.textContent.includes("claude 2.1.303"),
    "setup lists the CLI found on PATH",
  );
  EventUtils.synthesizeKey("KEY_Enter");
}

/** Replaces the prompt line's text with `text` and submits it. */
function answerPrompt(text: string) {
  promptInput().select();
  if (text) EventUtils.sendString(text);
  else EventUtils.synthesizeKey("KEY_Backspace");
  EventUtils.synthesizeKey("KEY_Enter");
}

addTidyTask(async function test_setup_asks_the_clis_model_and_saves_it() {
  await inWindowSetup(async (path) => {
    await pickFoundCli();
    await waitUntil(promptOpen, "picking a new CLI asks for its model on the prompt line");
    Assert.equal(shownPromptText().startsWith("agent model:"), true);
    Assert.equal(promptInput().value, "sonnet", "suggesting Claude Code's model");
    Assert.equal(
      promptInput().placeholder,
      "empty: Claude Code's own default model",
      "and saying what empty means",
    );
    Assert.equal(
      Services.prefs.getStringPref(pathPref("claude-code"), ""),
      "",
      "nothing is stored while the model is asked",
    );
    answerPrompt("--bare");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          'the model "--bare" is not a model name: it cannot start with "-"',
        ),
      `an option as a model is refused where it is typed: ${shownNoticeText()}`,
    );
    await waitUntil(promptOpen, "and asked again");
    Assert.equal(promptInput().value, "--bare", "with what was typed, to correct");
    answerPrompt("opus");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          "agent: claude · opus · saved to config.toml as [agent] default",
        ),
      `the notice names the model and where it went: ${shownNoticeText()}`,
    );
    const id = hostState().openChat().conversation as number;
    Assert.equal(AgentChat.get(id).provider.model, "opus", "the conversation uses it");
    Assert.equal(
      Services.prefs.getStringPref(pathPref("claude-code"), "") !== "",
      true,
      "and the CLI's path is stored",
    );
    const text = await IOUtils.readUTF8(path);
    Assert.ok(
      text.includes(
        '[[agent.providers]]\nname = "claude"\nkind = "cli"\ncli = "claude-code"\nmodel = "opus"',
      ),
      `config.toml lists the provider with its model: ${text}`,
    );
    Assert.equal(McpHost.agentConfig?.providers[0]?.model, "opus", "as read back");

    // The CLI listed now: picking it again uses it and asks nothing.
    await pickFoundCli();
    await waitUntil(
      () => shownNoticeText().includes("agent: claude · opus"),
      `the listed provider is used: ${shownNoticeText()}`,
    );
    Assert.ok(!promptOpen(), "no model is asked for a CLI config.toml lists");
    Assert.equal(await IOUtils.readUTF8(path), text, "and config.toml is unchanged");
  });
});

/** `:agent model` from the page, with the CLI's rows listed. */
async function openModels() {
  hostState().openChat().close();
  await runCommandLine("agent model");
  await waitUntil(
    () => chatRows().some((r) => r.textContent.includes("claude · other model…")),
    "the picker lists the CLI's models",
  );
}

/** Moves the picker's selection to the row whose label starts with `label`. */
function selectRow(label: string) {
  const at = chatRows().findIndex((r) => r.textContent.startsWith(label));
  Assert.greaterOrEqual(at, 0, `a row ${label}: ${chatRows().map((r) => r.textContent)}`);
  for (let i = 0; i < chatRows().length; i++) EventUtils.synthesizeKey("k");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
}

// Behaviour 17: a CLI's model is chosen in the window's picker, as another provider's is.
addTidyTask(async function test_the_picker_lists_the_clis_models_and_uses_one() {
  await inWindowSetup(async (path) => {
    await pickFoundCli();
    await waitUntil(promptOpen, "the model is asked");
    answerPrompt("sonnet");
    await waitUntil(
      () => shownNoticeText().includes("saved to config.toml"),
      `saved: ${shownNoticeText()}`,
    );
    const text = await IOUtils.readUTF8(path);
    await openModels();
    const labels = chatRows().map((r) => r.textContent);
    for (const label of [
      "claude · sonnet",
      "claude · opus",
      "claude · haiku",
      "claude · its default model",
      "claude · other model…",
    ]) {
      Assert.ok(
        labels.some((l) => l.startsWith(label)),
        `a row ${label}: ${labels}`,
      );
    }
    const sonnet = chatRows().find((r) => r.textContent.startsWith("claude · sonnet"));
    Assert.ok(
      sonnet?.textContent.includes("in use · config.toml"),
      `the configured model is marked, and in use: ${sonnet?.textContent}`,
    );

    selectRow("claude · opus");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          "agent: claude · opus until a restart; D in the picker makes it the default",
        ),
      `picking a model uses it for this session: ${shownNoticeText()}`,
    );
    const id = hostState().openChat().conversation as number;
    Assert.equal(AgentChat.get(id).provider.model, "opus", "the conversation uses it");
    Assert.equal(AgentChat.get(id).provider.cli, "claude-code", "with the same CLI");
    Assert.equal(await IOUtils.readUTF8(path), text, "and config.toml is unchanged");

    await openModels();
    const opus = chatRows().find((r) => r.textContent.startsWith("claude · opus"));
    Assert.ok(opus?.textContent.includes("in use"), `in use: ${opus?.textContent}`);

    selectRow("claude · haiku");
    EventUtils.synthesizeKey("D", { shiftKey: true });
    await waitUntil(
      () =>
        shownNoticeText().includes(
          "agent: claude · haiku · saved to config.toml as [agent] default",
        ),
      `D keeps it: ${shownNoticeText()}`,
    );
    const saved = await IOUtils.readUTF8(path);
    Assert.ok(
      saved.includes('kind = "cli"\ncli = "claude-code"\nmodel = "haiku"'),
      `config.toml lists it: ${saved}`,
    );
    Assert.equal(McpHost.agentConfig?.default, "claude-2", "as [agent] default");

    await openModels();
    selectRow("claude · other model…");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(promptOpen, "another model is asked by name");
    Assert.equal(shownPromptText().startsWith("agent model:"), true);
    answerPrompt("--bare");
    await waitUntil(
      () =>
        shownNoticeText().includes(
          'the model "--bare" is not a model name: it cannot start with "-"',
        ),
      `the same rule refuses it: ${shownNoticeText()}`,
    );
    await waitUntil(promptOpen, "and asks again");
    answerPrompt("claude-opus-4-1");
    await waitUntil(
      () => shownNoticeText().includes("agent: claude · claude-opus-4-1 until a restart"),
      `the typed model is used: ${shownNoticeText()}`,
    );
    const now = hostState().openChat().conversation as number;
    Assert.equal(AgentChat.get(now).provider.model, "claude-opus-4-1");
  });
});

addTidyTask(async function test_an_empty_model_leaves_it_to_the_cli() {
  await inWindowSetup(async (path) => {
    await pickFoundCli();
    await waitUntil(promptOpen, "the model is asked");
    answerPrompt("");
    await waitUntil(
      () => shownNoticeText().includes("agent: claude · Claude Code's own default model · saved"),
      `the notice says the CLI picks the model: ${shownNoticeText()}`,
    );
    const id = hostState().openChat().conversation as number;
    Assert.equal(AgentChat.get(id).provider.model, "", "no model of Vimma's");
    Assert.ok(!(await IOUtils.readUTF8(path)).includes("model ="), "none in config.toml");
  });
});

addTidyTask(async function test_path_checks_refuse_a_file_others_can_write() {
  Assert.equal(await AgentCli.check(fake.bin), null, "the user's own 0700 file in a 0700 folder");
  await IOUtils.setPermissions(fake.bin, 0o722, false);
  try {
    Assert.equal(await AgentCli.check(fake.bin), "other users can write it");
    Assert.equal(await AgentCli.version(fake.bin), null, "nor is it asked its version");
    const c = conversation();
    const result = await run(c.id, "hello");
    Assert.equal(result.outcome, "error", "the task does not start the file");
    Assert.equal(
      result.error,
      `claude-code at ${fake.bin} is refused: other users can write it`,
      "and says why",
    );
    Assert.ok(!(await IOUtils.exists(fake.report)), "the program never ran");
  } finally {
    await IOUtils.setPermissions(fake.bin, 0o700);
  }
  await IOUtils.setPermissions(fake.dir, 0o777, false);
  try {
    Assert.equal(await AgentCli.check(fake.bin), "a folder it is in can be written by other users");
  } finally {
    await IOUtils.setPermissions(fake.dir, 0o700);
  }
  // A folder higher up that others can write (and that is not sticky) could be swapped.
  const outer = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-open", 0o700);
  const inner = PathUtils.join(outer, "bin");
  await IOUtils.makeDirectory(inner, { permissions: 0o700 });
  const deep = PathUtils.join(inner, "claude");
  await IOUtils.copy(fake.bin, deep);
  await IOUtils.setPermissions(deep, 0o700);
  try {
    Assert.equal(await AgentCli.check(deep), null, "every folder above it is sound");
    await IOUtils.setPermissions(outer, 0o777, false);
    Assert.equal(
      await AgentCli.check(deep),
      "a folder it is in can be written by other users",
      "a folder two levels up counts",
    );
    await IOUtils.setPermissions(outer, 0o1777, false);
    Assert.equal(await AgentCli.check(deep), null, "a sticky folder, as /tmp is, does not");
  } finally {
    await IOUtils.setPermissions(outer, 0o700);
    await IOUtils.remove(outer, { recursive: true });
  }
  Assert.equal(await AgentCli.check("claude"), "its path is not absolute");
  Assert.equal(await AgentCli.check("/nonexistent/claude"), "it does not exist");
});

/**
 * A version manager's layout, as mise's: its program, `fakemise`, which runs a tool by the name
 * it is started as, and `shims/claude`, a relative link to it. The fake CLI sits beside it.
 */
async function installShim() {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-fake-mise", 0o700);
  const program = PathUtils.join(dir, "fakemise");
  await IOUtils.copy(repoPath("tests", "browser", "fake_vimma_agent_dispatcher.py"), program);
  await IOUtils.copy(fake.bin, PathUtils.join(dir, "fake_vimma_agent_cli.py"));
  await IOUtils.setPermissions(program, 0o700);
  const shims = PathUtils.join(dir, "shims");
  await IOUtils.makeDirectory(shims, { permissions: 0o700 });
  const link = PathUtils.join(shims, "claude");
  const ln = await Subprocess.call({ command: "/bin/ln", arguments: ["-s", "../fakemise", link] });
  Assert.equal((await ln.wait()).exitCode, 0, "the shim is made");
  return { dir, program, shims, link };
}

addTidyTask(async function test_a_shim_runs_as_the_cli_it_is_named_after() {
  const shim = await installShim();
  const path = Services.env.get("PATH");
  // PATH's other folders keep python3, which runs the fakes, but no agent CLI of the machine's.
  const rest: string[] = [];
  for (const dir of path.split(":")) {
    let cli = false;
    for (const { bin } of Object.values(CLIS)) {
      if (await IOUtils.exists(PathUtils.join(dir, bin))) cli = true;
    }
    if (dir && !cli) rest.push(dir);
  }
  try {
    // Setup keeps the link PATH holds and says what it runs; PATH's own copy of the CLI wins.
    Services.env.set("PATH", [shim.shims, fake.dir, ...rest].join(":"));
    let found = await AgentCli.find();
    Assert.equal(found.length, 1, "one row per CLI");
    Assert.equal(found[0].path, fake.bin, "a CLI that is no shim comes first");
    Assert.equal(found[0].shim, null, "and is no shim");
    Services.env.set("PATH", [shim.shims, ...rest].join(":"));
    found = await AgentCli.find();
    Assert.equal(found[0].path, shim.link, "the shim is listed as PATH holds it");
    // The program as it resolves (on macOS /var is a link to /private/var).
    const real = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    real.initWithPath(shim.program);
    real.normalize();
    Assert.equal(
      found[0].label,
      `claude 2.1.303 · ${shim.link} · a fakemise shim (runs ${real.path} as claude)`,
      "and its row says which program it runs, and as what",
    );
    Assert.equal(found[0].shim, "fakemise", "named apart, for the row's detail");
    Assert.equal(found[0].problem, null, "and it may run");
  } finally {
    Services.env.set("PATH", path);
  }
  AgentCli.use("claude-code", shim.link);
  Assert.equal(
    Services.prefs.getStringPref(pathPref("claude-code"), ""),
    shim.link,
    "picking it keeps the link, not the program it resolves to",
  );
  Assert.equal(await AgentCli.check(shim.link), null, "the link and its program are sound");
  await IOUtils.setPermissions(shim.shims, 0o777, false);
  try {
    Assert.equal(
      await AgentCli.check(shim.link),
      "a folder it is in can be written by other users",
      "the folder holding the link is judged as the program's is",
    );
  } finally {
    await IOUtils.setPermissions(shim.shims, 0o700);
  }
  try {
    if (await needCtl()) {
      const c = conversation();
      const result = await run(c.id, "hello");
      Assert.equal(result.outcome, "done", `the shim ran the CLI: ${result.error}`);
      Assert.ok((await readReport(fake.report)).args.includes("-p"), "with its arguments");
      await IOUtils.remove(fake.report);
    }
    // 0.1.13 kept the program a link resolved to: the dispatcher itself, which fails.
    Services.prefs.setStringPref(pathPref("claude-code"), shim.program);
    Assert.equal(
      await AgentCli.availability(CLI),
      "gone",
      "the picker does not offer the dispatcher",
    );
    const c = conversation();
    const refused = await run(c.id, "hello");
    Assert.equal(
      refused.error,
      `claude-code at ${shim.program} is refused: it is fakemise, which runs claude only ` +
        "through a link named claude; add: agent CLI finds it again",
      "a stored dispatcher is refused, with the way to repair it",
    );
    Assert.ok(!(await IOUtils.exists(fake.report)), "and it never ran");
  } finally {
    await IOUtils.remove(shim.dir, { recursive: true });
  }
});

/** launchd's PATH: what a macOS app started from the Dock, Finder or `open` gets. */
const LAUNCHD_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/**
 * A home-like folder whose `bin/claude` is the fake, found only on the login shell's PATH, and a
 * login shell, `sh`, that prints a banner as an rc file may, then runs the command it is given
 * with that PATH (C4, Since changed: issue #1518). It touches `ran` when it runs.
 * @param mode the shell file's
 */
async function installLoginShell(mode = 0o700) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-login", 0o700);
  const bin = PathUtils.join(dir, "bin");
  await IOUtils.makeDirectory(bin, { permissions: 0o700 });
  const cli = PathUtils.join(bin, "claude");
  await IOUtils.copy(fake.bin, cli);
  await IOUtils.setPermissions(cli, 0o700);
  const ran = PathUtils.join(dir, "ran");
  const shell = PathUtils.join(dir, "sh");
  await IOUtils.writeUTF8(
    shell,
    [
      "#!/bin/sh",
      `/usr/bin/touch '${ran}'`,
      'echo "Welcome: a banner an rc file prints"',
      '[ "$1 $2 $3" = "-l -i -c" ] || exit 3',
      `PATH='${bin}:/usr/bin:/bin'; export PATH`,
      'exec /bin/sh -c "$4"',
      "",
    ].join("\n"),
  );
  await IOUtils.setPermissions(shell, mode, false);
  return { dir, bin, cli, shell, ran, login: [bin, "/usr/bin", "/bin"] };
}

/**
 * Runs `task` as macOS Vimma started from the Dock: launchd's PATH, `SHELL` the given one.
 */
async function asDockApp(shell: string, task: () => Promise<void>) {
  const saved = { PATH: Services.env.get("PATH"), SHELL: Services.env.get("SHELL") };
  Services.env.set("PATH", LAUNCHD_PATH);
  Services.env.set("SHELL", shell);
  AgentCli._macOS = true;
  try {
    await task();
  } finally {
    AgentCli._macOS = false;
    Services.env.set("PATH", saved.PATH);
    Services.env.set("SHELL", saved.SHELL);
  }
}

addTidyTask(async function test_on_macos_setup_searches_the_login_shells_path() {
  const login = await installLoginShell();
  try {
    await asDockApp(login.shell, async () => {
      const found = await AgentCli.find();
      const claude = found.find((f) => f.cli === "claude-code");
      Assert.equal(claude?.path, login.cli, "the CLI on the login shell's PATH is listed");
      Assert.equal(claude?.label, `claude 2.1.303 · ${login.cli}`, "with its version and path");
      Assert.strictEqual(claude?.problem, null, "and nothing wrong with its file");
    });
  } finally {
    await IOUtils.remove(login.dir, { recursive: true });
  }
});

addTidyTask(async function test_on_macos_the_cli_runs_with_the_login_shells_path() {
  if (!(await needCtl())) return;
  const login = await installLoginShell();
  try {
    await asDockApp(login.shell, async () => {
      AgentCli.use("claude-code", login.cli);
      const result = await run(conversation().id, "hello");
      Assert.equal(result.outcome, "done", `done: ${result.error}`);
      const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
      Assert.equal(
        (await readReport(fake.report)).path,
        searchFolders({ login: login.login, env: LAUNCHD_PATH, home }).join(":"),
        "its PATH is the one it was found on, so a script's interpreter is found as in a terminal",
      );
    });
  } finally {
    await IOUtils.remove(login.dir, { recursive: true });
  }
});

addTidyTask(async function test_on_macos_a_login_shell_others_can_write_is_not_run() {
  const login = await installLoginShell(0o722);
  try {
    await asDockApp(login.shell, async () => {
      const found = await AgentCli.find();
      Assert.ok(!(await IOUtils.exists(login.ran)), "the shell never ran");
      Assert.ok(
        !found.some((f) => f.path === login.cli),
        "and nothing on its PATH is listed; the install folders still are searched",
      );
    });
  } finally {
    await IOUtils.remove(login.dir, { recursive: true });
  }
});

addTidyTask(async function test_elsewhere_the_login_shell_is_never_run() {
  const login = await installLoginShell();
  const saved = Services.env.get("SHELL");
  const savedPath = Services.env.get("PATH");
  try {
    Services.env.set("SHELL", login.shell);
    AgentCli._macOS = false;
    await AgentCli.find();
    Assert.ok(!(await IOUtils.exists(login.ran)), "Linux's PATH is the session's own");
    // A macOS Vimma started from a terminal has that terminal's PATH, and an interactive shell
    // it started would share the terminal.
    Services.env.set("PATH", fake.path);
    AgentCli._macOS = true;
    const found = await AgentCli.find();
    Assert.ok(!(await IOUtils.exists(login.ran)), "nor on macOS when a terminal gave the PATH");
    Assert.equal(
      found.find((f) => f.cli === "claude-code")?.path,
      fake.bin,
      "which is searched as it is",
    );
  } finally {
    AgentCli._macOS = false;
    Services.env.set("PATH", savedPath);
    Services.env.set("SHELL", saved);
    await IOUtils.remove(login.dir, { recursive: true });
  }
});

add_task(async function test_agent_clis_are_on_with_a_pref_to_turn_them_off() {
  // builtin-agent-cli, Delivery: Claude Code ships turned on; the pref stays as a way to turn
  // every agent CLI off, and the unfinished-feature pref is gone.
  const defaults = Services.prefs.getDefaultBranch("");
  Assert.equal(CLI_ENABLED_PREF, "vimma.agent.cli.enabled");
  Assert.equal(defaults.getBoolPref(CLI_ENABLED_PREF, false), true, "on by default");
  Assert.equal(
    Services.prefs.getPrefType("vimma.feature.agentCli"),
    Services.prefs.PREF_INVALID,
    "no vimma.feature.agentCli",
  );
  Assert.ok(AgentCli.enabled, "so the window offers agent CLIs");
});

addTidyTask(async function test_turned_off_starts_nothing() {
  const c = conversation();
  await SpecialPowers.pushPrefEnv({ set: [[CLI_ENABLED_PREF, false]] });
  try {
    Assert.deepEqual(await AgentChat.send(c.id, "hello"), {
      refused: "agent CLIs are turned off (vimma.agent.cli.enabled)",
    });
    const direct = await AgentCli.start({
      provider: CLI,
      conn: c.conn,
      state: {},
      text: "hello",
      messages: [],
      budget: new Budget(),
      onEvent() {},
    }).done;
    Assert.equal(direct.outcome, "error", "the runner refuses too");
    Assert.deepEqual(await AgentCli.find(), [], "and setup finds nothing");
    Assert.equal(await AgentCli.version(fake.bin), null, "nor asks a program its version");
    Assert.equal(await AgentCli.availability(CLI), "gone", "and the picker offers no CLI");
    Assert.throws(() => AgentCli.use("claude-code", fake.bin), /off/, "nor keeps a path");
    Assert.ok(!(await IOUtils.exists(fake.report)), "nothing ran");
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

addTidyTask(async function test_a_child_holding_the_output_does_not_keep_the_run() {
  if (!(await needCtl())) return;
  const c = conversation();
  const started = Date.now();
  const result = await run(c.id, "[[orphan]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  Assert.less(Date.now() - started, 10000, "the run ended with the CLI, not with its child");
  Assert.ok(!AgentChat.get(c.id).running, "and the conversation is not left running");
});

addTidyTask(async function test_a_cli_whose_program_is_gone_is_not_available() {
  const key = providerKey(CLI);
  Assert.equal(
    (await AgentChat.modelStates([CLI])).get(key),
    "available",
    "its program is set up and sound",
  );
  Services.prefs.clearUserPref(pathPref("claude-code"));
  Assert.equal((await AgentChat.modelStates([CLI])).get(key), "gone", "no program set up");
  Services.prefs.setStringPref(pathPref("claude-code"), "/nonexistent/claude");
  Assert.equal((await AgentChat.modelStates([CLI])).get(key), "gone", "its program is gone");
  Assert.ok(!(await IOUtils.exists(fake.report)), "and nothing ran to find out");
});

addTidyTask(async function test_no_process_before_a_task() {
  conversation();
  await new Promise((r) => setTimeout(r, 300));
  Assert.ok(!(await IOUtils.exists(fake.report)), "creating a conversation starts nothing");
});

addTidyTask(async function test_task_on_stdin_and_fixed_arguments() {
  if (!(await needCtl())) return;
  const c = conversation({ ...CLI, model: "sonnet" });
  const task = '--dangerously-skip-permissions "quoted" $(rm -rf ~)';
  const result = await run(c.id, task);
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  const report = await readReport(fake.report);
  const config = report.args[report.args.indexOf("--mcp-config") + 1];
  Assert.deepEqual(
    report.args,
    claudeArguments({ mcpConfig: config, model: "sonnet" }),
    "the fixed arguments, with the provider's model",
  );
  Assert.ok(!report.args.join(" ").includes("rm -rf"), "the task is not an argument");
  Assert.equal(
    report.lines[0].message.content,
    `${CLIS["claude-code"].note}\n\n${task}`,
    "it is the first line on stdin, after the CLI's note on Vimma's tools",
  );
  Assert.deepEqual(report.mcp_servers, ["vimma"], "one MCP server");
  Assert.ok(
    !report.env.some((k) => /^(MOZ_|VIMMA_)/.test(k)),
    "no MOZ_ or VIMMA_ variable reaches the CLI",
  );
});

// docs/specs/agent-help.md behaviour 30, security.md M140: a question that names Vimma reaches the
// CLI with the guide's answer before it, as Vimma's marked text, so it needs no tool and no
// question; the conversation keeps the message as typed.
addTidyTask(async function test_a_vimma_question_reaches_the_cli_with_the_guides_answer() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.agent_help", true]] });
  McpHost.configureAgent(agentConfig({ default: "claude", providers: [CLI], help: true }));
  try {
    const c = conversation();
    const task = "how do i hide toolbar in vimma";
    const result = await run(c.id, task);
    Assert.equal(result.outcome, "done", `done: ${result.error}`);
    const text = await lastTaskText();
    const nonce = /<<<vimma-guide ([0-9a-f]{32})>>>/.exec(text)?.[1];
    Assert.ok(nonce, `the task holds the guide's block: ${text.slice(0, 300)}`);
    Assert.ok(text.includes(`<<<vimma-guide ${nonce}>>>\nVimma's guide, this build:`));
    Assert.ok(text.includes("Hiding the toolbar"), "the section that answers it");
    Assert.ok(
      text.endsWith(`\n\nThe user's new message:\n\n${task}`),
      "then the message, as the user's new message",
    );
    Assert.ok(text.indexOf("<<<vimma-guide") < text.indexOf("The user's new message:"), "after it");
    Assert.ok(!text.includes("vimma_help"), "no tool the CLI is not given is named");
    Assert.ok(
      texts(c.id).includes("step: guide: Hiding the toolbar — done"),
      `the step line: ${texts(c.id).join(" | ")}`,
    );
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    // The next run is given the message as typed, not the brief again.
    const next = await run(c.id, "thanks");
    Assert.equal(next.outcome, "done", `done: ${next.error}`);
    const later = await lastTaskText();
    Assert.ok(!later.includes("<<<vimma-guide"), "the brief went with its run");
    Assert.ok(later.includes(`User: ${task}`), "the message is kept as typed");
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

addTidyTask(async function test_runs_in_an_empty_private_directory_removed_after() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "hello");
  const report = await readReport(fake.report);
  // Claude Code reads instruction files from every folder above its working folder, so no
  // folder above it may be one another user can write, as the shared temporary folder is.
  Assert.ok(!report.cwd.startsWith(PathUtils.tempDir), `not in the shared /tmp: ${report.cwd}`);
  Assert.ok(!report.cwd.startsWith(PathUtils.profileDir), "never in the profile");
  for (let dir = PathUtils.parent(report.cwd); dir; dir = PathUtils.parent(dir)) {
    const { permissions } = await IOUtils.stat(dir);
    Assert.equal(permissions & 0o022, 0, `${dir} cannot be written by other users`);
  }
  Assert.equal(report.dir_mode, "0o700", "a 0700 folder");
  Assert.equal(report.mcp_config_mode, "0o600", "its MCP configuration 0600");
  Assert.ok(!(await IOUtils.exists(report.cwd)), "removed when the run ended");
});

addTidyTask(async function test_a_run_folder_others_can_write_above_is_refused() {
  if (!(await needCtl())) return;
  const runtime = Services.env.get("XDG_RUNTIME_DIR");
  const shared = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-shared", 0o700);
  const base = PathUtils.join(shared, "run");
  await IOUtils.makeDirectory(base, { permissions: 0o700 });
  try {
    // A sticky folder others can write counts too: they could add an instruction file there.
    await IOUtils.setPermissions(shared, 0o1777, false);
    Services.env.set("XDG_RUNTIME_DIR", base);
    const c = conversation();
    const result = await run(c.id, "hello");
    Assert.equal(result.outcome, "error");
    Assert.ok(
      found(result.error).endsWith(`${base} is not a private folder of yours`),
      result.error,
    );
    Assert.ok(!(await IOUtils.exists(fake.report)), "the CLI never ran");
  } finally {
    Services.env.set("XDG_RUNTIME_DIR", runtime);
    await IOUtils.setPermissions(shared, 0o700);
    await IOUtils.remove(shared, { recursive: true });
  }
});

addTidyTask(async function test_ticket_never_in_cmdline_prefs_or_log() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "[[tabs]]");
  const report = await readReport(fake.report);
  Assert.deepEqual(
    report.server_env_keys,
    ["VIMMA_AGENT_PORT", "VIMMA_AGENT_TICKET"],
    "the ticket goes in vimma-ctl's own environment",
  );
  Assert.ok(!report.args.some((a) => /[0-9a-f]{64}/.test(a)), "and in no argument");
  Assert.deepEqual(report.server_args, ["mcp"]);
  const prefs = Services.prefs.getChildList("vimma.");
  for (const name of prefs) {
    if (Services.prefs.getPrefType(name) !== Services.prefs.PREF_STRING) continue;
    Assert.ok(!/[0-9a-f]{64}/.test(Services.prefs.getStringPref(name)), `not in ${name}`);
  }
  for (const row of AgentGate.log) {
    Assert.ok(!/[0-9a-f]{64}/.test(JSON.stringify(row)), "not in :mcp log");
  }
  for (const line of texts(c.id)) Assert.ok(!/[0-9a-f]{64}/.test(line), "not in the transcript");
});

// agent-one-question behaviours 8 and 13: under the conversation's grant a show asks nothing
// and hands the tab to the user, named after the CLI that asks.
addTidyTask(async function test_enter_grant_covers_cli_steps_and_a_show_is_handed_over() {
  if (!(await needCtl())) return;
  const c = conversation();
  const sent = await AgentChat.send(c.id, `[[open ${PAGE}]] [[tabs]] [[show]]`);
  Assert.ok("started" in sent);
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  const [tab] = AgentHandoff.waiting();
  Assert.ok(tab, "the shown tab is marked for the user");
  Assert.equal(
    AgentHandoff.what(tab)?.who,
    "claude-code",
    "named as the tab mark names it, after the CLI that asks (builtin-agent-cli decision 1)",
  );
  const lines = texts(c.id);
  Assert.ok(
    lines.some((l) => /^step: opened example\.com — ran under grant$/.test(l)),
    `the open ran under the grant, from the gate: ${lines.join(" | ")}`,
  );
  const report = await readReport(fake.report);
  const last = report.calls.at(-1);
  Assert.ok(!last?.isError, "the show is no error");
  Assert.stringContains(last?.text ?? "", "the tab is marked for them", "the CLI read it");
  Assert.equal(agentTabs().length, 1, "its tab is in the agent workspace");
});

addTidyTask(async function test_the_label_follows_the_conversations_provider() {
  const model: AgentProviderConfig = {
    name: "m",
    kind: "openai",
    endpoint: "http://127.0.0.1:9/v1",
    model: "fake",
    vision: false,
  };
  const labelled = (client: string) =>
    AgentGate.connections.filter((l) => l.client === client).length;
  const c = AgentChat.create({ provider: model });
  Assert.equal(labelled("built-in · New conversation"), 1, "a model provider's is built-in");
  Assert.equal(AgentChat.setProvider(c.id, CLI), null, "the picker moves it to the CLI");
  Assert.equal(labelled("claude-code · New conversation"), 1, "and it is named after the CLI");
  Assert.equal(labelled("built-in · New conversation"), 0, "no longer built-in");
  Assert.equal(AgentChat.setProvider(c.id, model), null, "and back");
  Assert.equal(labelled("built-in · New conversation"), 1, "built-in again");
  AgentChat.create({ provider: CLI });
  Assert.equal(labelled("claude-code · New conversation"), 1, "a new CLI conversation too");
});

addTidyTask(async function test_own_tool_lines_are_marked() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "[[own Bash ls ~/Downloads]]");
  const own = entries(c.id).find((e) => e.kind === "own");
  Assert.equal(own?.text, 'claude-code ran its own tool: Bash "ls ~/Downloads"');
  Assert.ok(own?.detail?.includes('"command": "ls ~/Downloads"'), "its whole input is its detail");
  Assert.ok(!entries(c.id).some((e) => e.kind === "step"), "it is not a step in the browser");
  Assert.equal(own?.outcome, undefined, "a step its settings allowed has no outcome");
  Assert.ok(
    entries(c.id).some((e) => e.kind === "agent" && e.text === "fake reply: done"),
    "and the reply is the agent's",
  );
});

// docs/specs/agent-chat-v2.md Behaviour 42 (#1728): a call no rule allowed names the rule.
addTidyTask(async function test_refused_own_tool_names_the_settings_line() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "[[own-denied Bash rm -f notes.txt]]");
  const own = entries(c.id).find((e) => e.kind === "own");
  Assert.equal(own?.text, 'claude-code ran its own tool: Bash "rm -f notes.txt"');
  Assert.equal(
    own?.outcome,
    'refused by its settings; to allow it, add "Bash(rm -f notes.txt)" to permissions.allow ' +
      "in ~/.claude/settings.json",
    "the line names the rule and the file it goes in",
  );
  // A path rule covers a folder's whole tree, so a folder's refusal names none (V30).
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-1728");
  const file = PathUtils.join(dir, "notes.txt");
  await IOUtils.writeUTF8(file, "x");
  try {
    const d = conversation();
    await run(d.id, `[[own-denied Read ${dir}]] [[own-denied Read ${file}]]`);
    const own = () => entries(d.id).filter((e) => e.kind === "own");
    const rule =
      `refused by its settings; to allow it, add "Read(/${file})" to permissions.allow ` +
      "in ~/.claude/settings.json";
    // The rule joins the line once the browser has looked at the file.
    await TestUtils.waitForCondition(
      () => own()[1]?.outcome === rule,
      "a file's line names its rule",
    );
    Assert.equal(own()[0]?.outcome, "refused by its settings", "a folder's line names no rule");
  } finally {
    await IOUtils.remove(dir, { recursive: true });
  }
});

addTidyTask(async function test_first_task_notice_says_the_clis_own_tools_are_not_confined() {
  const c = AgentChat.create({ provider: CLI });
  Assert.ok(AgentChat.needsNotice(c.id), "a CLI's first task asks first");
  Assert.equal(
    windowNotice(CLI),
    "Page text the agent reads, field values it sees, screenshots and your messages go to " +
      "Claude Code, which sends them to the model it is set up for. Claude Code also keeps the " +
      "tools its own settings allow (shell, files, web); Vimma does not confine them. " +
      "y send · n cancel",
    "the window's notice says where data goes and that the CLI's own tools are not confined",
  );
  const refused = await AgentChat.send(c.id, "hello");
  Assert.ok("refused" in refused, "send itself refuses a task the notice was not answered for");
  Assert.ok(!(await IOUtils.exists(fake.report)), "and starts nothing");
  AgentChat.confirm(c.id, "cli:claude-code");
  Assert.ok(!AgentChat.needsNotice(c.id), "a y covers the conversation's later tasks");
});

addTidyTask(async function test_header_lists_the_clis_own_tools_from_its_init() {
  if (!(await needCtl())) return;
  const c = conversation();
  const before = AgentChat.get(c.id);
  Assert.equal(
    chatHeader({ provider: before.provider, granted: false, cli: before.cli })[1],
    "works in: agent workspace · its own tools: as its configuration allows",
    "before its first run",
  );
  await run(c.id, "hello");
  Assert.ok(
    !AgentGate.grants().some((g) => g.conn === c.conn),
    "an agent CLI's task that finished leaves no grant (B18)",
  );
  const after = AgentChat.get(c.id);
  Assert.deepEqual(after.cli, {
    model: "fake-model-1",
    tools: ["Bash", "Read", "Write", "WebFetch", "Edit", "Glob", "Grep"],
  });
  const lines = chatHeader({ provider: after.provider, granted: after.granted, cli: after.cli });
  Assert.equal(lines[0], "claude-code · fake-model-1 · sent where Claude Code sends it");
  Assert.ok(lines[1].endsWith("its own tools: Bash, Read, Write, WebFetch +3"), lines[1]);
  Assert.ok(
    texts(c.id).some(
      (l) => l === "notice: run started: claude-code 2.1.303 · fake-model-1 · its own tools: 7",
    ),
    `the run-started line counts them (#1696): ${texts(c.id).join(" | ")}`,
  );
  Assert.ok(
    entries(c.id).some(
      (e) => e.detail === "its own tools: Bash, Read, Write, WebFetch, Edit, Glob, Grep",
    ),
    "and lists them all in its detail, for Enter",
  );
});

addTidyTask(async function test_only_vimmas_mcp_server_is_given() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "hello");
  const report = await readReport(fake.report);
  Assert.deepEqual(report.mcp_servers, ["vimma"]);
  Assert.ok(report.args.includes("--strict-mcp-config"), "and every other server left out");
  Assert.equal(report.server_command, Services.prefs.getStringPref(VIMMA_CTL_PREF));
});

addTidyTask(async function test_max_cost_set_is_reported_as_not_applying() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "hello");
  Assert.ok(
    texts(c.id).includes(
      "notice: max_cost does not apply to claude-code: the cost it reports is its own estimate",
    ),
    `the first task says so: ${texts(c.id).join(" | ")}`,
  );
  // The conversation's budget, from its first task.
  const budget = found(AgentChat.get(c.id).budget);
  Assert.equal(budget.reportedCost, 0.41, "its reported cost is kept for the status bar");
  Assert.equal(budget.tokens, 1800, "and its tokens count");
  await run(c.id, "again");
  Assert.equal(
    texts(c.id).filter((l) => l.startsWith("notice: max_cost")).length,
    1,
    "once per conversation",
  );
});

addTidyTask(async function test_the_reported_cost_stays_on_the_end_line() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "hello");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  // Behaviour 15: the status bar clears when the task ends; the end line keeps the estimate.
  Assert.equal(
    texts(c.id).at(-1),
    "end: done · ≈ $0.41 (claude-code estimate)",
    `the end line names the CLI's own estimate: ${texts(c.id).join(" | ")}`,
  );
});

addTidyTask(async function test_vimma_ctl_beside_the_binary_is_judged_as_the_binary_is() {
  const ctl = await needCtl();
  if (!ctl) return;
  // A folder others can write above the binary's: Vimma's own binary is in it too, so whoever
  // can swap it can change Vimma itself; /Applications on macOS is such a folder.
  const outer = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-app", 0o700);
  const binDir = PathUtils.join(outer, "MacOS");
  await IOUtils.makeDirectory(binDir, { permissions: 0o755 });
  const beside = PathUtils.join(binDir, "vimma-ctl");
  await IOUtils.copy(ctl, beside);
  await IOUtils.setPermissions(beside, 0o755);
  await IOUtils.setPermissions(outer, 0o775, false);
  const real = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  real.initWithPath(beside);
  real.normalize();
  Services.prefs.clearUserPref(VIMMA_CTL_PREF);
  try {
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      { path: real.path },
      "beside the binary, a folder above that others can write does not refuse it",
    );
    await IOUtils.setPermissions(beside, 0o775, false);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      { problem: `vimma-ctl at ${beside} is refused: other users can write it` },
      "its own file is still checked",
    );
    await IOUtils.setPermissions(beside, 0o755);
    Services.prefs.setStringPref(VIMMA_CTL_PREF, beside);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(PathUtils.join(outer, "elsewhere")),
      {
        problem: `vimma-ctl at ${beside} is refused: a folder it is in can be written by other users`,
      },
      "the pref's file is judged with every folder above it",
    );
    Services.prefs.clearUserPref(VIMMA_CTL_PREF);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(PathUtils.join(outer, "elsewhere")),
      { problem: "vimma-ctl is not next to Vimma" },
      "none beside the binary and no pref",
    );
  } finally {
    await IOUtils.setPermissions(outer, 0o700);
    await IOUtils.remove(outer, { recursive: true });
    Services.prefs.setStringPref(VIMMA_CTL_PREF, ctl);
  }
});

addTidyTask(async function test_a_link_beside_the_binary_is_judged_where_it_leads() {
  // M56: the folders above the binary's go unjudged only for a file in the binary's own folder;
  // a link there to a file elsewhere has that file's folders judged in full.
  const outer = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-app", 0o700);
  const binDir = PathUtils.join(outer, "MacOS");
  await IOUtils.makeDirectory(binDir, { permissions: 0o755 });
  const shared = PathUtils.join(outer, "shared");
  await IOUtils.makeDirectory(shared, { permissions: 0o755 });
  const away = PathUtils.join(shared, "vimma-ctl");
  const near = PathUtils.join(binDir, "vimma-ctl-real");
  for (const file of [away, near]) {
    await IOUtils.copy(repoPath("tests", "browser", "fake_vimma_agent_cli.py"), file);
    await IOUtils.setPermissions(file, 0o755);
  }
  const link = PathUtils.join(binDir, "vimma-ctl");
  const linkTo = async (target: string) => {
    await IOUtils.remove(link, { ignoreAbsent: true });
    const ln = await Subprocess.call({ command: "/bin/ln", arguments: ["-s", target, link] });
    Assert.equal((await ln.wait()).exitCode, 0, `ln -s ${target}`);
  };
  try {
    await linkTo("../shared/vimma-ctl");
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      { path: link },
      "a link to a file in sound folders elsewhere is followed",
    );
    await IOUtils.setPermissions(shared, 0o775, false);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      {
        problem: `vimma-ctl at ${link} is refused: a folder it is in can be written by other users`,
      },
      "a link beside the binary to a file in a group-writable folder is refused",
    );
    await IOUtils.setPermissions(shared, 0o755);
    await IOUtils.setPermissions(outer, 0o775, false);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      {
        problem: `vimma-ctl at ${link} is refused: a folder it is in can be written by other users`,
      },
      "the folders above it are judged too once the file is not in the binary's folder",
    );
    await linkTo("vimma-ctl-real");
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      { path: link },
      "a link to a file in the binary's own folder is judged as that file is",
    );
    // A chain that comes back to the binary's folder through a hop elsewhere: whoever can
    // write that hop's folder could repoint it before the kernel follows it at the run.
    await IOUtils.setPermissions(outer, 0o700);
    const hop = PathUtils.join(shared, "hop");
    const ln = await Subprocess.call({
      command: "/bin/ln",
      arguments: ["-s", "../MacOS/vimma-ctl-real", hop],
    });
    Assert.equal((await ln.wait()).exitCode, 0, "the hop is made");
    await linkTo("../shared/hop");
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      { path: link },
      "a hop through sound folders back to the binary's folder is followed",
    );
    await IOUtils.setPermissions(shared, 0o775, false);
    Assert.deepEqual(
      await AgentCli.findVimmaCtl(binDir),
      {
        problem: `vimma-ctl at ${link} is refused: a folder it is in can be written by other users`,
      },
      "a hop in a group-writable folder is refused, though the chain ends beside the binary",
    );
  } finally {
    await IOUtils.setPermissions(outer, 0o700);
    await IOUtils.setPermissions(shared, 0o700);
    await IOUtils.remove(outer, { recursive: true });
  }
});

addTidyTask(async function test_local_only_refuses_a_cli() {
  const c = conversation();
  McpHost.configureAgent(agentConfig({ localOnly: true, providers: [CLI] }));
  const sent = await AgentChat.send(c.id, "hello");
  Assert.deepEqual(sent, {
    refused: "an agent CLI may send page text off this machine ([agent] local_only)",
  });
  const other = AgentChat.create({
    provider: {
      name: "l",
      kind: "openai",
      endpoint: "http://127.0.0.1:9/v1",
      model: "m",
      vision: false,
    },
  });
  Assert.equal(
    AgentChat.setProvider(other.id, CLI),
    "an agent CLI may send page text off this machine ([agent] local_only)",
    "nor is one picked",
  );
  Assert.ok(!(await IOUtils.exists(fake.report)), "nothing started");
});

addTidyTask(async function test_max_steps_counted_by_the_gate() {
  if (!(await needCtl())) return;
  McpHost.configureAgent(agentConfig({ maxSteps: 2, default: "claude", providers: [CLI] }));
  const c = conversation();
  AgentGate.grantConnection(c.conn);
  const result = await run(c.id, "[[tabs]] [[tabs]] [[tabs]] [[tabs]]");
  Assert.equal(result.outcome, "budget", `stopped at its budget: ${JSON.stringify(result)}`);
  Assert.deepEqual(result.exceeded, { limit: "steps", used: 2, max: 2 });
  const steps = entries(c.id).filter((e) => e.kind === "step");
  Assert.equal(steps.length, 2, "two steps reached the gate");
  Assert.ok(
    !AgentGate.grants().some((g) => g.conn === c.conn),
    "a task stopped at its budget leaves no grant (B18)",
  );
});

addTidyTask(async function test_max_tokens_stops_a_turn_before_it_ends() {
  if (!(await needCtl())) return;
  McpHost.configureAgent(agentConfig({ maxTokens: 1000, default: "claude", providers: [CLI] }));
  const c = conversation();
  const started = Date.now();
  const result = await run(c.id, "[[usage 1500]] [[sleep 30]]");
  Assert.equal(result.outcome, "budget", `stopped by its tokens: ${JSON.stringify(result)}`);
  Assert.equal(found(result.exceeded).limit, "tokens");
  Assert.less(Date.now() - started, 15000, "at the model call, not at the turn's end");
});

addTidyTask(async function test_cache_reads_count_a_tenth_toward_max_tokens() {
  if (!(await needCtl())) return;
  // A CLI reads its cached prompt again on every model call, at a tenth of the input price.
  McpHost.configureAgent(agentConfig({ maxTokens: 1000, default: "claude", providers: [CLI] }));
  const c = conversation();
  const result = await run(c.id, "[[cached 4000]] [[cached 4000]] [[no-usage]]");
  Assert.equal(result.outcome, "done", `two calls count 802 tokens: ${JSON.stringify(result)}`);
  Assert.equal(AgentChat.get(c.id).budget?.tokens, 8002, "the status bar shows every token");
});

addTidyTask(async function test_another_mcp_servers_tools_are_listed_as_its_own() {
  if (!(await needCtl())) return;
  Services.env.set("FAKE_CLI_TOOLS", "Bash,mcp__other__fetch");
  try {
    const c = conversation();
    await run(c.id, "hello");
    Assert.deepEqual(AgentChat.get(c.id).cli?.tools, ["Bash", "mcp__other__fetch"]);
  } finally {
    Services.env.set("FAKE_CLI_TOOLS", "");
  }
});

addTidyTask(async function test_max_minutes_stops_the_task() {
  if (!(await needCtl())) return;
  const c = conversation({ ...CLI, maxMinutes: 0.02 });
  const started = Date.now();
  const result = await run(c.id, "[[sleep 30]]");
  Assert.equal(result.outcome, "budget", `stopped by time: ${JSON.stringify(result)}`);
  Assert.equal(found(result.exceeded).limit, "minutes");
  Assert.less(Date.now() - started, 15000, "well before the CLI would have ended");
  // docs/specs/agent-chat-v2.md Behaviour 15: a stop Vimma made names its reason, not the
  // exit code its signal left; Behaviour 12: the hint under it says how to go on.
  Assert.ok(
    texts(c.id).at(-2)?.startsWith("end: stopped: 0.02 minutes, the limit of max_minutes"),
    texts(c.id).at(-2),
  );
  Assert.equal(texts(c.id).at(-1), 'hint: send "continue" to go on from here');
});

addTidyTask(async function test_stop_closes_the_connection_before_the_signal() {
  if (!(await needCtl())) return;
  const c = conversation();
  AgentGate.grantConnection(c.conn);
  await AgentChat.send(c.id, "[[loop]]");
  await waitUntil(() => stepCount(c.id) >= 2, "it runs steps");
  AgentChat.stop(c.id);
  const atStop = stepCount(c.id);
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "stopped");
  Assert.lessOrEqual(
    stepCount(c.id),
    atStop + 1,
    "no step after the stop but one already past the gate",
  );
  // docs/specs/agent-chat-v2.md Behaviour 15: the user's stop is named as theirs.
  Assert.deepEqual(texts(c.id).slice(-2), [
    "end: stopped by you",
    "hint: r brings the task back to the input",
  ]);
});

addTidyTask(async function test_cli_that_ignores_sigterm_is_killed_and_takes_no_step() {
  if (!(await needCtl())) return;
  const c = conversation();
  AgentGate.grantConnection(c.conn);
  await AgentChat.send(c.id, "[[ignore-term]] [[loop]]");
  await waitUntil(() => stepCount(c.id) >= 2, "it runs steps");
  const stoppedAt = Date.now();
  AgentChat.stop(c.id);
  const atStop = stepCount(c.id);
  const result = await AgentChat.done(c.id);
  const took = Date.now() - stoppedAt;
  Assert.equal(result.outcome, "stopped");
  Assert.greaterOrEqual(took, 2500, `it was given 3 s after SIGTERM: ${took} ms`);
  Assert.less(took, 10000, "then killed");
  Assert.lessOrEqual(stepCount(c.id), atStop + 1, "and took no step in the browser meanwhile");
  const report = await readReport(fake.report);
  Assert.ok(report.ignoring_term, "the fake ignored SIGTERM");
  const after = report.calls.filter((x) => x.at * 1000 > stoppedAt + 200);
  Assert.ok(after.length > 0, "it kept calling after the stop");
  Assert.ok(
    after.every((x) => x.isError),
    "and every call after the stop failed",
  );
});

// docs/specs/builtin-agent-cli.md C8, decision 8: a tool's result the CLI echoes back over
// 1 MiB, as a screenshot's image is, is skipped and the task goes on; a reply that long ends it,
// saying what to do.
addTidyTask(async function test_a_tool_result_over_a_mib_does_not_stop_the_task() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[big-result 1500000]]");
  Assert.equal(result.outcome, "done", `done: ${result.error}`);
  Assert.ok(
    texts(c.id).some((t) => t.includes("fake reply: done")),
    `the reply after it is shown: ${texts(c.id)}`,
  );
  const long = await run(c.id, "[[big-reply 1100000]]");
  Assert.equal(long.outcome, "error");
  Assert.equal(
    long.error,
    "claude-code wrote a message over 1 MiB, more than Vimma reads: " +
      "ask for a shorter answer or smaller steps",
  );
});

// docs/specs/agent-chat-v2.md Behaviour 15, V8: Vimma names every stop it makes, so an exit by
// a signal it did not send says so.
addTidyTask(async function test_an_exit_by_a_signal_vimma_did_not_send_says_so() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[fail 143 Terminated]]");
  Assert.equal(
    result.error,
    `claude-code at ${fake.bin} exited (143): ended by a signal Vimma did not send; Terminated`,
  );
});

addTidyTask(async function test_missing_or_failing_cli_reports_its_error() {
  if (!(await needCtl())) return;
  const c = conversation();
  const result = await run(c.id, "[[fail 1 Invalid API key · Please run /login]]");
  Assert.equal(result.outcome, "error");
  // It printed nothing before it failed: the line names the program that ran.
  const failed = `claude-code at ${fake.bin} exited (1): Invalid API key · Please run /login`;
  Assert.equal(result.error, failed);
  // docs/specs/agent-chat-v2.md Behaviour 12: the CLI's own login command under the end line.
  Assert.deepEqual(texts(c.id).slice(-2), [`end: stopped: ${failed}`, "hint: run claude /login"]);
  Services.prefs.clearUserPref(pathPref("claude-code"));
  const missing = await run(c.id, "again");
  Assert.equal(missing.error, "claude-code is not set up: m in the window finds it");
  Services.prefs.setStringPref(pathPref("claude-code"), "/nonexistent/claude");
  const gone = await run(c.id, "again");
  Assert.equal(
    gone.error,
    "claude-code at /nonexistent/claude is refused: it does not exist; " +
      "add: agent CLI finds it again",
  );
});

addTidyTask(async function test_added_instruction_reaches_the_running_cli() {
  if (!(await needCtl())) return;
  const c = conversation();
  await AgentChat.send(c.id, "[[sleep 2]]");
  await waitUntil(() => AgentChat.get(c.id).running, "running");
  const steered = await AgentChat.send(c.id, "also this");
  Assert.ok("steered" in steered, "a message during the task is added to it");
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done");
  const report = await readReport(fake.report);
  Assert.deepEqual(
    report.lines.map((l) => l.message.content),
    [`${CLIS["claude-code"].note}\n\n[[sleep 2]]`, "also this"],
    "written to the CLI's input, the added one as it was typed",
  );
  Assert.ok(report.stdin_closed, "whose input closed with the result");
  Assert.ok(texts(c.id).includes("user: also this (added during the task)"));
});

addTidyTask(async function test_a_later_task_is_a_new_run_given_the_conversation() {
  if (!(await needCtl())) return;
  const c = conversation();
  await run(c.id, "first message");
  await run(c.id, "second message");
  const report = await readReport(fake.report);
  const prompt = report.lines[0].message.content;
  Assert.ok(prompt.includes("first message"), "the stored conversation comes first");
  Assert.ok(prompt.includes("fake reply: done"), "with the reply");
  Assert.ok(prompt.endsWith("second message"), "then the new message");
});

// Issue #1758: a run's stop can reach a CLI that has just exited on its own (its connection
// closed first, C9). Subprocess's worker forgets a process once it has exited and its pipes have
// closed, but this thread hears of the exit only when it handles the worker's answer to its wait,
// which may still be queued; a kill sent in between makes the worker throw "Invalid process ID", which ChildProcess.kill leaves uncaught.
// Holding this thread until the worker has reaped the process makes that window certain.
add_task(async function test_ending_a_process_the_worker_has_forgotten_rejects_nothing() {
  if (AppConstants.platform !== "linux") {
    info("skipped: /proc tells when the process has been reaped");
    return;
  }
  const proc = await Subprocess.call({
    command: "/bin/sh",
    arguments: ["-c", "exit 0"],
    stderr: "pipe",
  });
  await proc.stdin.close();
  const out = proc.stdout.readString();
  const err = proc.stderr.readString();
  const entry = new FileUtils.File(`/proc/${proc.pid}`);
  const until = Date.now() + 10_000;
  // Busy, not awaited: a turn of the event loop would deliver the exit to this thread.
  while (entry.exists() && Date.now() < until);
  // Reaped; the worker drops the process in the same poll pass, once the pipes' ends are read.
  const settle = Date.now() + 200;
  while (Date.now() < settle);
  Assert.ok(!entry.exists(), "the worker reaped the process");
  Assert.equal(proc.exitCode, null, "while this thread had not yet heard of the exit");
  endProcess(proc, 100);
  // Sent in the same turn, so it reaches the worker right after endProcess's SIGTERM: proof that
  // the worker had already forgotten the process, and that the window was hit.
  const { worker, id } = proc as unknown as ChildProcessInternals;
  await Assert.rejects(worker.call("kill", [id, false]), /Invalid process ID/, "in the window");
  Assert.deepEqual(await proc.wait(), { exitCode: 0 }, "it had exited by itself");
  await Promise.all([out, err]);
  // The worker answers in order: a later process's exit comes after the kill's reply.
  const after = await Subprocess.call({
    command: "/bin/sh",
    arguments: ["-c", "exit 0"],
    stderr: "pipe",
  });
  await after.stdin.close();
  await Promise.all([after.stdout.readString(), after.stderr.readString(), after.wait()]);
  // The SIGKILL's timer, past its 100 ms, sends nothing to a process this thread knows ended.
  await new Promise((resolve) => setTimeout(resolve, 300));
});

// docs/specs/agent-chat-v2.md Behaviours 24-25 (V16): the next run's task text carries the last
// task's page reads, kept in memory only, until C, a change of model or the tab's close.
const READ_DIRECTIVES = `[[open-loaded ${PAGE}]] [[read]]`;
const PAGE_TEXT = "Serde is a framework for serializing";

/** The first line on the fake's input in its last run: the task text Vimma wrote. */
async function lastTaskText() {
  return (await readReport(fake.report)).lines[0].message.content;
}

/** A conversation whose first task read the fixture page. */
async function afterARead() {
  const c = conversation();
  const first = await run(c.id, `read it ${READ_DIRECTIVES}`);
  Assert.equal(first.outcome, "done", `the reading task is done: ${first.error}`);
  const report = await readReport(fake.report);
  const call = found(report.calls.find((k) => k.name === "vimma_read_page"));
  Assert.ok(!call.isError && call.text.includes(PAGE_TEXT), `the page was read: ${call.text}`);
  return c;
}

addTidyTask(async function test_a_follow_up_is_given_the_last_tasks_page_reads() {
  if (!(await needCtl())) return;
  const c = await afterARead();
  await run(c.id, "make the table shorter");
  const text = await lastTaskText();
  const kept = text.indexOf("Pages read earlier in this conversation");
  Assert.ok(kept > text.indexOf("fake reply: done"), "the reads come after the conversation");
  Assert.ok(text.indexOf(PAGE_TEXT, kept) > kept, "and hold the page's text");
  Assert.ok(text.includes("untrusted web content"), "marked as untrusted web content");
  Assert.ok(/<<<vimma-read [0-9a-f]{32} tab \d+>>>/.test(text), "between the run's markers");
  Assert.ok(
    text.endsWith("The user's new message:\n\nmake the table shorter"),
    "the new message comes last",
  );
  // A follow-up that read nothing still has them: the reads it was given count as its own.
  await run(c.id, "and in French");
  Assert.ok((await lastTaskText()).includes(PAGE_TEXT), "the third run has them too");
  await AgentChat.flush();
  const uid = AgentChat.get(c.id).uid;
  const cipher = await IOUtils.readUTF8(PathUtils.join(AgentStore.dir, `${uid}.conv`));
  const bytes = await OSKeyStore.decrypt(cipher, "test");
  const plain = new TextDecoder().decode(Uint8Array.from(bytes, (ch) => ch.charCodeAt(0)));
  Assert.ok(plain.includes("make the table shorter"), "the stored file holds the messages");
  Assert.ok(!plain.includes(PAGE_TEXT), "but never the page text");
});

addTidyTask(async function test_clear_drops_the_kept_reads() {
  if (!(await needCtl())) return;
  const c = await afterARead();
  Assert.equal(AgentChat.clear(c.id), null, "C clears");
  await run(c.id, "make the table shorter");
  const text = await lastTaskText();
  Assert.ok(!text.includes(PAGE_TEXT), "the next run is not given the read");
  Assert.ok(!text.includes("Pages read earlier"), "nor the block that would hold it");
});

addTidyTask(async function test_a_change_of_model_drops_the_kept_reads() {
  if (!(await needCtl())) return;
  const c = await afterARead();
  Assert.equal(AgentChat.setProvider(c.id, { ...CLI, model: "opus" }), null, "the model changed");
  Assert.equal(AgentChat.setProvider(c.id, CLI), null, "and changed back");
  await run(c.id, "make the table shorter");
  Assert.ok(!(await lastTaskText()).includes(PAGE_TEXT), "the read is not sent again");
});

addTidyTask(async function test_closing_the_read_tab_drops_its_read() {
  if (!(await needCtl())) return;
  const c = await afterARead();
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  await run(c.id, "make the table shorter");
  Assert.ok(!(await lastTaskText()).includes(PAGE_TEXT), "a closed tab's read is not sent");
});

addTidyTask(async function test_another_conversation_is_not_given_the_reads() {
  if (!(await needCtl())) return;
  await afterARead();
  const other = conversation();
  await run(other.id, "what did you read?");
  const text = await lastTaskText();
  Assert.ok(!text.includes(PAGE_TEXT), "a second conversation's run has none of the first's reads");
  Assert.ok(!text.includes("Pages read earlier"), "nor the block");
});
