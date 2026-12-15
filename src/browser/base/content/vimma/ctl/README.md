# `vimma/ctl/`

The control socket (`VimmaControl.sys.mts`, protocols 1 and 2) and the agent commands
(`agent-commands.mts`, which runs them and holds `ask`; `agent-page-commands.mts` and
`agent-api-commands.mts`, the page and the API commands; and the `Agent*.sys.mts` modules),
which ask the agent gate, `host/AgentGate.sys.mts`, before they act. `agent-tabs.mts` holds
which tabs an agent reaches and the check after the yes, `agent-errors.mts` the refusals, `agent-waits.mts` the load waits
and the raise of a tab's process, `agent-steps.mts` which key step acts first, whether it may
pay, and the cuts of a reply, `agent-sites.mts` the sites a task starts with and the guard on
the redirects of an agent's own loads (docs/specs/agent-task-sites.md); none of them imports the
gate
([ARCHITECTURE.md](../../../../../../ARCHITECTURE.md#module-map)).

**Entry points:** `VimmaControl.init(window)`, `AgentPages.init()` and `AgentConsole.init()`,
called by `vimma.js`; `runAgentCommand`, which the built-in agent calls too;
`AgentDownloads.isAgentDownload`, which `vimma.js` hands the host through
`host/host-services.mts` for the downloads picker.

**May import (layer 4, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/`, the layer 1 and
2 folders, and `host/` (the gate among them). Not `config/` (same layer) or above, with no
exception.

**Security:** this folder is a trust boundary. Read
[docs/security/](../../../../../../docs/security/README.md) sections 1 and 12 before changing it; a
change gets a separate security review, as does one to the gate in `host/`.

**Read more:** [An agent's call](../../../../../../docs/architecture/agent-call.md),
[ADR-019](../../../../../../docs/adr/019-agents-over-mcp.md), [vimma-mcp](../../../../../../docs/specs/vimma-mcp.md).
