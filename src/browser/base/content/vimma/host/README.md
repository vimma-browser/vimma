# `vimma/host/`

The orchestrator of each browser window: key capture and dispatch in `VimmaHost.sys.mts`, the
action tables in `runners.mts`, one area's actions per `*-ops.mts` module
([ARCHITECTURE.md](../../../../../../ARCHITECTURE.md#module-map)). `key-log.mts` keeps the last
key events the host dispatched, which `about:vimma` shows. `hint-ops.mts` is hint mode (`f` and
its kin, `gb`'s labels), which the host forwards to and passes itself, as to `runners.mts`.
`window-state.mts` builds a window's
widgets (help, command line, pickers, prompts, panels, element focus, the agent chat) and wires
their callbacks to the host, which it takes as an argument; `VimmaHost.init` then adds the
listeners and registrations whose order matters. `urlbar-queries.mts` follows the address
bar's queries for the control socket's `state.urlbar`; `urlbar-commands.mts` runs a `:` line
typed in the start page's address bar as a command line instead of a search. `VimmaParent.sys.mts` is the parent
side of the JSWindowActor pair `actors/` registers: it checks the page reports (focus, clicks,
mouse selections, text blocks, the PDF viewer's state and outline) and hands them to the host
and `pdf-ops.mts`. `AgentGate.sys.mts` is the agent gate: every agent command of `ctl/` and
the built-in agent asks it, and it holds the questions the agent line (`agent-ui.mts`) shows,
the grants and `:mcp log` (`mcp-ops.mts`), beside `[mcp]` and full control's state.
`host-services.mts` holds the
commands of higher folders the host runs: the built-in agent's conversations, the agent-download
test and `:route add`'s write to `config.toml`; and what the agent chat window it builds uses of
them (the agent CLIs, the API keys, `config.toml`'s refusal and setup's write to it), which
`agent-chat-ops.mts` hands the window as `CHAT_SERVICES`. Only `host/` imports the registry,
which serves the agent's objects narrowed to the members used (no key, no CLI start, no ticket).

**Entry points:** `VimmaHost.init(win)` and `VimmaHost.uninit(win)`, called by `vimma.js`;
`runners.mts`, `window-state.mts` and `hint-ops.mts`, which take the host as an argument instead
of importing it; `VimmaParent`,
which Firefox loads from the URL `vimma.js` hands `VimmaActors.register()`;
`HostServices.provide`, which `vimma.js`, the window script, calls before the first window's
host starts. Each service is provided once and never replaced; one asked for before that gives
the answer that does the least (every download counts as an agent's, no key is known or stored,
`config.toml` counts as refused, nothing is written).

**May import (layer 3, [ADR-026](../../../../../../docs/adr/026-module-layering.md)):** `core/`, `services/`,
`search/`, `updates/`, `split/`, `ui/`, `workspaces/` and `actors/`. Not `config/`, `ctl/`,
`agent/` or `about/`, with no exception. To reach a higher folder, take a callback or an
interface object from it, or observe a topic it sends; a command the host runs for a higher
folder comes through `host-services.mts`.

**Security:** `VimmaParent.sys.mts` is where content-process messages enter the parent; what it
takes from a page is checked as [docs/security/](../../../../../../docs/security/README.md) sections 13
and 20 say. `AgentGate.sys.mts` decides what an agent may do and asks you (section 12): a change
to it gets a separate security review, as one to `ctl/` does. `hint-ops.mts` sends the user's
activation for a label (section 13): only `VimmaHost.sys.mts` may import it. Only the modules
`RESTRICTED` lists
in `tools/layering/layers.ts` may import it (three here, three in `ctl/`, `agent/AgentChat.sys.mts`),
and `npm run layering` fails on any other module or page that loads it or names its file,
`VimmaParent.sys.mts` included, and on a module that hands it on (exports, returns, passes or
stores it, or takes a method of it without calling it, by a member read or by destructuring at
any depth): a new caller needs a security review, then a line there.
[docs/security/12-agents-mcp.md](../../../../../../docs/security/12-agents-mcp.md) section 12 lists
everything the check reads, with its tests; what a call or a getter of the gate returns, and a
function that calls it for someone else, are for that review (ADR-026, "Limits of the check").

**Read more:** [The life of a keypress](../../../../../../docs/architecture/keypress.md),
[Workspaces and panes](../../../../../../docs/architecture/workspaces-and-panes.md).
