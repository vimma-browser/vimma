# Spec: builtin-agent-cli-vibe

Status: implemented · Area: `packages/vimma-core/src/agent/agent-cli.ts` (a `CLIS` entry:
arguments, the run folder's configuration, the stream reader); `src/browser/base/content/vimma/agent/`
(`AgentCli.sys.mts`: the run's report file, the user's server names; `AgentChat.sys.mts`: the
question limit passed to the gate); `src/browser/base/content/vimma/host/AgentGate.sys.mts` (the
question limit, D6); `tests/browser/` (a scripted `vibe`);
`docs/guide.md`, `docs/limits.md`, `docs/security/12-agents-mcp-built-in-agent.md` · Upstream
patches: none · ADR: none. No new dependency.

Issue: [#2647](https://github.com/vimma-browser/vimma/issues/2647)

Builds on [builtin-agent-cli](builtin-agent-cli.md), whose decisions are written "C1", "C2" and
so on here, and on [agent-chat-v2](agent-chat-v2.md) ("V1"). Rules of `docs/security/` are
written by their numbers there (M51). This spec's own decisions are "D1", "D2", and so on.

## Summary

The chat window's agent CLIs gain Mistral Vibe: a user who has `vibe` set up, with a Mistral
account, an API key or a model of their own, writes a task in the window and Vibe does it in
the agent workspace, as Claude Code, Codex and Gemini CLI do. Vibe 3.2.9 can be given Vimma's
tools from the run's folder alone, keeps no session when asked, and reports each tool call and
its token use. It differs from the other CLIs in three ways, each settled in Design: it ends a
tool call after 60 seconds (D6), it has no option that leaves the user's other MCP servers out
of a run (D7), and its model reaches MCP tools only through a search tool and a code tool (D8).

## Problem

- **Vibe users have no way into the window.** The window offers three CLIs
  (builtin-agent-cli C12). A user whose plan or key is Mistral's runs Vibe in a terminal with
  `vimma-ctl mcp` added by hand, with MCP turned on for every local process, and writes the
  task away from the browser, which is what builtin-agent-cli's Problem describes for the
  others.
- **Vibe does not fit the existing entry unchanged.** Adding a CLI is one `CLIS` entry (C12),
  but that entry assumes a CLI whose stream ends with its token use, whose calls to Vimma's
  server may wait as long as the user takes to answer a question (V1), and whose other MCP
  servers can be left out or listed. Vibe 3.2.9 meets none of the three as the others do
  (Research).

## Behaviour

1. **Setup offers `vibe`.** Setup's `agent CLI` list (builtin-agent-cli Behaviour 1) lists
   `vibe` when `PATH` holds it, titled `Mistral Vibe`, with `vibe --version` as its version
   call; setup's line shows the version, as for the other CLIs.
   `config.toml` names it as `cli = "vibe"` in an `[[agent.providers]]` table of
   `kind = "cli"`; `model` is one of Vibe's own model aliases, or empty for Vibe's active
   model.
2. **A task is one headless run.** Sending a task starts `vibe` with D1's arguments in the
   run's folder, with the task on its input. Its replies, its own tool steps and its refused
   steps appear in the transcript as for the other CLIs (builtin-agent-cli Behaviour 9).
3. **Vibe reaches the browser only through the conversation's gate connection.** Its steps in
   the browser are the gate's, under the conversation's grant, checkpoints and step budget
   (C1). A tool of another MCP server that ran ends the run with
   `vibe called an MCP server that is not Vimma's: <name>` (D7).
4. **A question in the window is answered within Vibe's limit, or the step fails cleanly**
   (D6): a question still open after 50 s ends as not answered, the step does not run, and
   the transcript says so.
5. **A message sent while a task runs waits for a run of its own**, as for Codex and Gemini
   CLI (builtin-agent-cli Behaviour 10), because Vibe reads its task once.
6. **Tokens and the cost are known when the task ends.** `max_tokens` counts them then, with
   cached input at a tenth (C10); the end line shows Vibe's cost when it is above zero, as
   `≈ $0.02 (vibe estimate)` (C13). `max_steps` and `max_minutes` apply during the run.
7. **Errors say what to do.** A missing key or login ends the task with Vibe's own message and
   the hint `run vibe --setup`; a run that Vibe ends itself (exit 1, 2 or 3) shows Vibe's
   outcome and message from its report.
8. **`local_only` refuses it**, as every CLI (C11), also when Vibe is set up for a model on
   this machine.

## Research

Checked against Mistral Vibe 3.2.9 (the newest release; `CHANGELOG.md` dates it 2026-12-23),
installed with `uv tool install mistral-vibe`. Sources: its `--help`,
`vibe config schema`, the repository's `README.md`, `docs/programmatic-mode.md` and
`docs/reference/configuration.md`, its source at `main` (`vibe/cli-rust/src/headless*.rs`,
`vibe/core/config/vibe_schema.py`, `harness/core/src/core/features/programmatic_tool_calling/`),
and runs against a scripted chat-completions server on 127.0.0.1 (a provider entry with
`api_style = "openai"`, a made-up key in the environment, a throwaway `HOME`, in a network
namespace that has only loopback), with one-tool MCP servers and the task on stdin. No run
used a Mistral account or a real key, so what depends on one (Mistral's hosted connectors, the
model catalog, the keyring login) was read but not run.

- **Install, licence, login.** Mistral's install script (its `README.md`), or
  `uv tool install --python 3.14 mistral-vibe`; `vibe` is a small Python launcher that starts
  a bundled program. Apache-2.0. `vibe --setup` signs in with a Mistral account in the
  browser or with a device code, or takes an API key; credentials are kept in the system
  keyring or in `$VIBE_HOME/.env`, and a provider's `api_key_env_var` names the variable a key
  is read from. A run with no key exits 1 with
  `Error: Missing <VAR> environment variable for <provider> provider`; a refused key exits 1
  with `Error: Invalid API key (from env var <VAR>)` and the report's error code
  `invalid_api_key`.
- **Models on this machine.** `[[providers]]` in `~/.vibe/config.toml` takes any
  `api_base` with `api_style = "openai"`, so Vibe runs against a model server on the user's
  machine; the scripted server above was reached that way. Usage telemetry is on unless
  `enable_telemetry = false`; what it sends was not examined.
- **Headless mode.** `vibe -p` with no text reads the task from stdin (at most 1 MiB, else
  exit 1) and exits when the task ends. There is no live input. `--output streaming` prints
  one JSON object a line. `--output-dir DIR` writes `DIR/export.json` however the run ends.
  `--trust` trusts the working directory for that run only and loads its `.vibe/config.toml`
  and `AGENTS.md`; without it both are ignored with a warning. Nothing was written to
  `trusted_folders.toml`. Exit codes: 0 finished, 1 usage or configuration error, 2 the model
  API or the runtime failed, 3 stopped at a limit or by `SIGTERM`.
- **The stream.** Each line is one finished entry of the session's history, with `id`,
  `sessionId`, `turnId`, `type` and `generationStatus` `completed`. There is no line for the
  run's start, its model, its version, its tools or its end.
  - `type` `message`: `role` `user` (the task, `source` `turn_start`) or `assistant`, with
    `content` a list of `{type: "text", text}` blocks and `outcome` `{type: "committed"}`, or
    `{type: "discarded", …}` for a reply cut off by a stop.
  - `type` `effect`: one tool call, printed when it has ended. `detail.toolName` is
    `<group>.<tool>`: `file_system.bash`, `file_system.read_file`, `vibe.web_fetch`, and
    `mcp_<server>.<tool>` for an MCP server's tool; `detail.kind` (`shell`, `file_read`,
    `web_fetch`, `tool`) and `detail.input` describe it. `state.status` is `completed`,
    `failed` or `cancelled`; a refused call has `state.error.code` `tool_denied`, with
    `state.approvalSource` `user` when it needed an approval that a headless run cannot give.
    The tool search prints an effect named `search_tool_functions`; the code tool prints none
    of its own, only one for each call its program made.
  - `type` `callback`: the approval a refused call asked for, answered `deny`.
- **The report.** `export.json` has `outcome` (`finished`, `usage_error`, `config_error`,
  `infrastructure_failure`, `turn_limit`, `token_limit`, `price_limit`, `deadline`,
  `terminated`, `length`, `refusal`), `error` (`message`, `code`), `vibe_version`, `steps`,
  `cost_usd`, `warnings`, and `usage` with `input_tokens`, `output_tokens`,
  `cached_input_tokens` and `total_tokens`. `input_tokens` includes the cached ones: seven
  calls of 1,000 to 1,006 prompt tokens with 800 cached each gave 7,021 and 5,600. The cost
  is computed from the prices of the model's entry, which are zero unless the catalog or the
  user sets them. The report also holds the run's effective configuration, with the values of
  each server's `env` replaced by `<redacted>`.
- **MCP servers.** `mcp_servers` entries (`name`, `transport = "stdio"`, `command`, `args`,
  `env`, `tool_timeout_sec`, `startup_timeout_sec`, `disabled`) merge across the user's
  `config.toml`, its `config.d/*.toml` and the trusted folder's `.vibe/config.toml` by `name`:
  a folder entry replaced the user's entry of the same name whole (its `env`, `cwd` and
  `disabled_tools` were gone), and every other server of the user's still started. A server
  receives only its entry's `env`, not Vibe's environment. A name holds only letters, digits,
  `_` and `-` (`normalize_mcp_server_name`), so `mcp_vimma_chat.` begins the tools of a
  server named exactly `vimma_chat` and of no other.
  - Vibe starts each server twice: once to list its tools, a process that ends at once, and
    once for the run's calls. `vimma-ctl mcp` opens its connection at its first call
    (`tools/vimma-ctl/src/mcp_serve.rs`, `dispatch`), so the listing process uses no ticket
    (M51); this was read, not run with Vimma.
  - A server whose command does not exist, or that takes longer than `startup_timeout_sec`
    (10 s) to start, is reported on stderr and in the report's `warnings`
    (`MCP server 'vimma_chat' failed to connect: mcp_transport_failed.`), and the run goes on
    without its tools.
  - No option leaves the configured servers out of a run, and no command lists them:
    `vibe mcp` has `add` and `remove` only. A folder entry with the same `name` and
    `disabled = true` removed a user's server from the run. `--disabled-tools 'other_*'`
    hid the tools of a server named `other`, since the filter's names are
    `<server>_<tool>` with no mark that tells an MCP tool from one of Vibe's own. A run with
    `--max-turns 0` still called the model once, so the report's configuration cannot be had
    without a model call.
- **How the model reaches MCP tools.** The model is offered eleven tools of Vibe's own
  (`todo`, `unified_harness_scratchpad`, `web_fetch`, `search_tool_functions`,
  `run_typescript`, `wait`, `read_file`, `write_file`, `edit`, `bash`, `skill`) and no MCP
  tool. Its system text lists `mcp_vimma_chat` as a searchable group; the model finds a tool
  with `search_tool_functions` and calls it from a `run_typescript` program as
  `tools.mcp_vimma_chat.<tool>(…)`. The server's MCP `instructions` reached no request. An
  `AGENTS.md` in the trusted run folder did reach the system text; one in the folder above
  did not.
- **The 60-second limit.** A `run_typescript` program has a time budget of 60,000 ms
  (`max_elapsed_ms` in `programmatic_tool_calling/settings.rs`), paused only while Vibe's own
  approval or a hook waits. A call to the scripted MCP server that took 100 s was cancelled
  after 60 s with `state.error.code` `tool_timeout` and the message
  `mcp_vimma_chat.vimma_open ran for the program's whole time budget of 60000 ms and was
cancelled.`, although its entry's `tool_timeout_sec` was 2,000,000. `vibe config schema`
  has no key for the budget. When it cancels, Vibe sends the server `notifications/cancelled`
  with the call's request id (seen by a stand-in server that logged each message as it
  arrived, about 65 s after the call), which vimma-ctl passes on as `agent-cancel`, so a
  question still waiting is withdrawn.
- **Approvals.** A headless run uses the user's `default_approval_policy` (`accept-edits`
  unless changed): `read_file` runs, an edit inside the working directory runs, and a call
  that would ask (`bash` outside its allowlist, every MCP tool) is refused with
  `tool_denied`. A tool runs unasked when its `[tools.<name>]` table has
  `permission = "always"`; for an MCP tool the table's name is `<server>_<tool>`
  (`[tools.vimma_chat_vimma_open]`), and neither `mcp_vimma_chat.vimma_open`, the server's
  name alone nor a pattern worked.
- **What a run leaves.** By default the whole conversation, tool results included, is kept in
  `~/.vibe/logs/session/unified/<session>/`. With `[session_logging] enabled = false` in the
  run folder's configuration, neither the task's text nor a tool result was in any file under
  the home folder after the run, and `--output-dir` copied no session. `~/.vibe/logs/vibe.log`
  and a cache of each server's tool descriptions remain.
- **Stopping.** `SIGTERM` during a tool call: Vibe printed `Stopped: terminated`, wrote its
  report with `outcome` `terminated`, and exited after about 7 s. Killed outright, it takes
  its helper process with it (`docs/programmatic-mode.md`, not run).
  <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->

## Design

1. **Vibe gets a `CLIS` entry of its own shape** (D1). The run is
   `vibe -p --output streaming --output-dir <run folder>/out --trust [--model <alias>]`, with
   the task on stdin, because these are fixed arguments with no value parsed by a shell and
   the task never on the command line (C2). `--trust` is passed because Vimma made the run's
   folder itself, empty, a moment earlier (C6), so trusting it loads nothing but Vimma's own
   two files. Rejected: `--auto-approve`, `--approval-policy` and the tool filters, because
   Vimma passes nothing that adds or removes a CLI's own tools (C7).
2. **Vimma's server and its settings are the run folder's `.vibe/config.toml`** (D2), written
   mode 0600 before the run: a server named `vimma_chat` with the ticket and the port in its
   `env`, so that the ticket is in no argument and not in Vibe's own environment (C3);
   `tool_timeout_sec` at C1's call limit; a `[tools.vimma_chat_<tool>]` table with
   `permission = "always"` for each tool of Vimma's list, because a headless run refuses a
   tool that would ask and the gate is what decides Vimma's steps; `[session_logging]`
   `enabled = false`, because a session file holds every page the task read (C5); and
   `enable_connectors = false`, because Mistral's hosted connectors are tool servers outside
   the gate (C7). The name is `vimma_chat`, as for Codex and Gemini CLI, so that a `vimma`
   server of the user's own configuration is not merged into it.
3. **The stream's entries map to the transcript; Vibe's report ends the run** (D3). The first
   line is the run's start, with the provider's model and no tool list, so the header says
   `as its configuration allows` (C7). An assistant `message` whose outcome is `committed` is
   a reply. An `effect` whose name starts with `mcp_vimma_chat.` is ignored, because the gate
   shows those steps (C8); `search_tool_functions` is ignored, since it is how Vibe finds
   tools and not a step; any other `effect` is one of Vibe's own tool lines, refused when its
   error code is `tool_denied`. When the process exits, the runner reads
   `<run folder>/out/export.json` (at most 1 MiB) before it removes the folder and hands it to
   the reader as the run's last event: tokens with the cached part taken from `input_tokens`,
   the cost, the outcome and the error. This is new in the runner, because every other CLI
   prints its result on its output. A warning that names `vimma_chat` as failed to connect
   ends the task as failed with `vibe could not start vimma-ctl`, so that a task that ran
   without the browser's tools is not shown as done. A task that Vimma stops is killed after
   C9's 3 s, which is before Vibe writes its report (Research), so a stopped task counts no
   tokens, as a stopped Codex task counts none.
4. **Tokens are counted at the task's end, and Vimma passes no `--max-tokens`** (D4), because
   Vibe's count takes cached input in full while `max_tokens` takes it at a tenth (C10), so a
   limit handed to Vibe would stop a task that Vimma's own count allows; Codex and Gemini CLI
   are counted at the end too. `--max-price` is not passed either, for C13's reasons.
5. **`local_only` still refuses Vibe** (D5), because Vimma cannot see which provider a run
   uses or what Vibe's telemetry sends (C11); a model of the user's own is reached through
   the window's own provider kinds instead.
6. **Under Vibe, Vimma ends a question to the user at 50 s, as not answered** (D6), because
   Vibe cancels a call to an MCP server at the end of its program's 60 s budget, with no setting
   for it (Research), and a step
   that ran after Vibe gave up would leave a result no one reads and a model that may repeat
   it. The step does not run, the transcript says so, and the model reads Vimma's own refusal;
   a slow answer is asked again. The limit is the provider's, passed to the question with the
   conversation, so the other CLIs keep their questions open as long as the user takes. A step
   that itself takes close to a minute can still be cut off by Vibe, and so can a question in a
   program whose earlier calls used part of its 60 s, since the budget is the program's and not
   the call's; questions are rare once a
   task's start is the one time Vimma asks ([agent-one-question](agent-one-question.md)).
   Rejected: no limit, because a step could run twice; not offering Vibe, because the limit
   is Vibe's and a 50-second question covers the common case.
7. **Vimma turns the user's other MCP servers off by name, and the stream check stays** (D7),
   because Vibe has no option that leaves them out and a folder entry with the same name and
   `disabled = true` removes a server from the run (Research). Before the run, Vimma reads
   `config.toml` and `config.d/*.toml` under `VIBE_HOME` (default `~/.vibe`) with its own TOML
   reader, only reads them and never writes them, and the run folder's configuration has one
   such entry for each name other than `vimma_chat`. A file that cannot be read or parsed
   adds no names, and the run goes on. A call to any other server that the stream shows ends
   the run, as for Codex, because a server that a plugin or an administrator's file adds is
   not in those files. Rejected: the stream check alone, because a tool the user allowed
   unasked would run once outside the gate; a `VIBE_HOME` of the run's own, because the
   user's login, models and settings would be gone.
8. **Vibe is offered, and the run folder carries Vimma's instructions** (D8), because each of
   its calls is its own line in the stream, so C8 holds, and the tools are listed before the
   model's first step. The server's MCP instructions do not reach Vibe's model (Research), so
   the run folder gets an `AGENTS.md` with the text of Vimma's MCP instructions and a line
   naming the `mcp_vimma_chat` group, which Vibe puts in its system text for a trusted folder;
   the task's note tells the model to find Vimma's tools with its search. It costs a turn or
   two of searching in each task. Rejected: the task's note alone, because the rules about
   untrusted page text would reach the model only as far as the note repeats them.
   <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->
9. **What the run turns off is also set in Vibe's environment, and the report must agree**
   (D9), because Vibe ranks its `VIBE_*` variables, an agent profile, a managed file and an
   administrator's configuration above the run folder's file, and reads `VIBE_*` lines of
   `$VIBE_HOME/.env` into its environment (Vibe 3.2.9's configuration layers). The run's
   environment drops every `VIBE_*` variable of Vimma's own but `VIBE_HOME`, and sets
   `VIBE_ENABLE_CONNECTORS=false`, `VIBE_SESSION_LOGGING__ENABLED=false` and `VIBE_MCP_SERVERS`
   with the same disabled entries as the file. A variable that is set wins over a `.env` line,
   and Vibe merges a variable's servers with the file's by name, so Vimma's entry stays and its
   ticket stays out of Vibe's environment; a run with a `.env` that turns all three back on kept
   them off. An agent profile (even one named `default`, which replaces Vibe's own), a managed
   file and an administrator's configuration still rank above the environment, so the report's
   `config`, the settings Vibe ran with, is checked when the run ends: session logging,
   connectors or a server other than `vimma_chat` left on fails the task with an error that
   names them and says the session may be in Vibe's logs, its tokens still counted, and a
   report that does not say fails it too. A connector's call (`connector_<alias>.<tool>`) that
   the stream shows ran ends the run, as another server's does. Rejected: `--agent default` or
   `VIBE_DEFAULT_AGENT`, because a user's file can replace the `default` agent and a
   `default_agent` naming an approval policy would lose that policy; a list of Vibe's own tool
   groups with every other group ending the run, because Vibe's own groups change between
   versions (`browser.`, `subagent.`, `skill.` in 3.2.9) and a server reaches the stream only as
   `mcp_` or `connector_`.

## Security and privacy

- Nothing changes for the gate: Vibe is an MCP client of the conversation's connection, with a
  one-time ticket (C1, C3, M51). The ticket is in a file of the run's 0700 folder, which the
  model can read with Vibe's file tool, as it can read the other CLIs' configuration; a
  process that holds it reaches only what the conversation reaches (C3).
- Vibe's own tools stay as the user's configuration allows (C7). In a headless run that is
  narrower than in a terminal: what would ask is refused.
- What is new is the four differences D6 to D9 settle: another server's tools, a question
  that outlives Vibe's limit, Vimma's instructions reaching the model, and Vibe's own settings
  that rank above the run's. Each becomes a rule
  of `docs/security/12-agents-mcp-built-in-agent.md` with the implementation, which gets a
  fresh security review before it merges.
- A run with a real model sends the task and every page it reads to the provider Vibe is set
  up for, and Vibe's telemetry to Mistral unless the user turned it off; the first-task notice
  (builtin-agent-cli Behaviour 4) says so in its usual words.

## Tests

Written first and seen to fail, with the implementation.

- Vitest (`packages/vimma-core/test/agent-cli.test.ts`): `vibe arguments are fixed and carry
no ticket`; `vibe's run configuration names one server, allows only Vimma's tools and keeps
no session`; `a model name with a control character is refused`; `VibeStream` over lines
  recorded in the runs above: a reply, an own tool, a refused own tool, Vimma's own effects
  ignored, a discarded reply ignored, another server's call ends the run, a line over 1 MiB;
  `vibe's report gives tokens with the cached part, cost and outcome`; `a report that names
vimma_chat as not connected fails the task`; the `CLIS` entry check covers `vibe`.
- Mochitests (`tests/browser/browser_vimma_agent_cli_vibe.ts`, with a scripted
  `fake_vimma_agent_vibe.py` that prints recorded lines and writes a report):
  `test_vibe_task_runs_through_the_gate`, `test_vibe_tokens_come_from_its_report`,
  `test_vibe_run_folder_config_is_private_and_removed`,
  `test_vibe_other_server_call_ends_the_run`, `test_vibe_question_ends_unanswered_at_50s`
  (D6), `test_vibe_user_servers_are_turned_off` (D7) and
  `test_vibe_run_folder_has_vimma_instructions` (D8),
  `test_vibe_settings_hold_against_the_users_vibe_variables` and
  `test_a_managed_setting_that_keeps_vibe_sessions_fails_the_task` (D9).
- Vitest for D9 (`packages/vimma-core/test/agent-cli-vibe.test.ts`): `a VIBE_ variable cannot
turn back on what the run turns off`; `a hosted connector's call that ran ends the run; a
refused one is an own line`; `a run whose own settings turned back on what the run turns off
fails (D9)`, over two runs of the real Vibe 3.2.9 with Vimma's run folder and a `.env` that
  turns all three back on, one with Vimma's variables and one without.
- Manual, by the maintainer: one task with a real Vibe login, since no test may use a key.

## Docs and changelog

`docs/guide.md` ("Using an agent CLI in the chat window"): Vibe in the list, its install and login, what
differs from the others. `docs/limits.md`: the 50-second question limit (D6) and the servers
that are turned off by name (D7). `docs/config.md`
through `npm run gen-docs`. Changelog line: `feat(agent): mistral vibe runs as an agent cli`.

## Delivery

One pull request, `feat(agent): mistral vibe runs as an agent cli`: the `CLIS` entry, the
reader and the report in the runner, the scripted `vibe`, the tests above, the guide,
`docs/limits.md` and the security rules. It stops at ready for the maintainer's run with a real
login.
