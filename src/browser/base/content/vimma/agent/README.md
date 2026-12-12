# `vimma/agent/`

The built-in agent ([ADR-023](../../../../../../docs/adr/023-in-browser-model-client.md)): a model client in the
browser. `AgentChat.sys.mts` runs conversations and their tool calls through the agent commands;
`AgentCli.sys.mts` runs installed agent CLIs; `AgentKeys.sys.mts` keeps API keys in the OS
keyring; `AgentStore.sys.mts` stores conversations encrypted in the profile;
`AgentExport.sys.mts` saves a conversation or a reply on the user's `e` or `E` as a Markdown
file in Firefox's download folder.

**Entry points:** `AgentChat` (created, listed and stopped by the chat window and the agent
line, which reach it through `host/host-services.mts`, where `vimma.js` puts it); `AgentCli`
and `AgentKeys` (setup's CLIs and the API keys in the chat window, which the host hands it from
the same registry; the keys only as `hint`, `set` and `delete`); `AgentCli.init()`, called by
`vimma.js`.

**May import (layer 5, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** everything below it:
`core/`, the layer 1 and 2 folders, `host/`, `config/` and `ctl/`. Its tools act on pages
through `ctl/agent-commands.mjs` (`runAgentCommand`), under the same rules as an MCP agent's.
`AgentChat.sys.mts` also calls `host/AgentGate.sys.mjs` directly: sending a task with `Enter`
in the chat window grants that conversation's connection until the task ends, and it labels
the connection; it uses `ctl/VimmaControl.sys.mts` for the connection itself. `AgentCli.sys.mts`
uses `ctl/VimmaControl.sys.mts` and `ctl/AgentDownloads.sys.mjs` for the CLIs it starts.

**Security:**
[docs/security/12-agents-mcp-built-in-agent.md](../../../../../../docs/security/12-agents-mcp-built-in-agent.md)
section 12, "The built-in agent".

**Read more:** [builtin-agent](../../../../../../docs/specs/builtin-agent.md),
[builtin-agent-cli](../../../../../../docs/specs/builtin-agent-cli.md),
[agent-export](../../../../../../docs/specs/agent-export.md).
