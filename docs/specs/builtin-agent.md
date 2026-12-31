# Spec: builtin-agent

Status: implemented · Area: `packages/vimma-core/src/` (new `agent-loop.mjs`,
`agent-providers.mjs`, `agent-chat.mjs`, `agent-budget.mjs`, `agent-owners.mjs`,
`agent-tools.mjs` with `agent-tools-data.mjs` from `tools/gen-agent-tools.mjs` (Since changed:
`gen-agent-tools.ts`, ADR-025), `agent-store.mjs`; `agent.mjs` and
`agent-prompt.mjs`
for the built-in label and the conversation grant; `config.mjs` for `[agent]`; `actions.mjs` and
`defaults.mjs` for the key; `config.mjs` also for setup's edit of config.toml);
`src/browser/base/content/vimma/` (new `agent/AgentChat.sys.mjs`,
`agent/AgentKeys.sys.mjs`, `agent/AgentStore.sys.mjs`, `ui/agent-chat.mjs` (Since changed: its
box is built and drawn by `ui/agent-chat-view.mjs`, its key entry is `ui/agent-chat-key.mjs`,
and its model setup is `ui/agent-chat-models.mjs`, issue #1110);
`ctl/agent-commands.mjs`, `host/AgentGate.sys.mjs`, `host/workspace-ops.mjs`, `host/mcp-ops.mjs`,
`ui/statusbar.mjs`, `ui/side-panel.mjs`, `host/agent-ui.mjs`, new `host/agent-chat-ops.mjs`,
`config/ConfigHost.sys.mjs`);
new `tools/agent-bench/`;
`tests/e2e/fixtures/`;
`docs/guide.md`, `docs/security/`, `docs/limits.md`, README · Upstream patches: none · ADR: a
[ADR-023](../adr/023-in-browser-model-client.md), an in-browser model client beside
[ADR-019](../adr/019-agents-over-mcp.md) (B4). No new dependency (B6).

Since changed: vimma-ctl's `src/mcp.rs` is now the `src/mcp/` module
([#934](https://github.com/vimma-browser/vimma/issues/934)), split with no change of behaviour:
`INSTRUCTIONS` in `instructions.rs`, the tool list in `tool_list.rs`, the argument checks in
`args.rs`, the agent commands in `command.rs`, the result texts in `render.rs` and the JSON-RPC side
in `server.rs`, each file with its tests.

Issue: [#535](https://github.com/vimma-browser/vimma/issues/535)

Builds on [vimma-mcp](vimma-mcp.md) (the agent workspace, the gate, the question line),
[mcp-drive](mcp-drive.md), [mcp-forms](mcp-forms.md), [mcp-grants](mcp-grants.md) (grants,
which [#578](https://github.com/vimma-browser/vimma/issues/578) makes last a connection's
lifetime) and [mcp-checkpoints](mcp-checkpoints.md) (sending a form and paying). Decisions of
those specs are written "vimma-mcp 21", "mcp-grants G2" and so on; this spec's own are "B1",
"B2", and so on. Engine paths are relative to `engine/` (Firefox 158.0.1,
`config/milestone.txt`). Vimma paths are under `src/browser/base/content/vimma/` unless they
start with `packages/`, `tools/` or `tests/`; they were read at commit `9ce3e9a3`.

## Summary

Vimma gets an agent of its own: a chat window where the user writes a task in as many lines as
it needs ("buy these eight things, lactose-free where there is a choice, the cheapest brand
otherwise"), watches a readable transcript of every step, adds instructions or stops it, all
from the keyboard. The window opens from any workspace, but the agent acts only through the
agent tools and the gate that MCP agents already use, so it is confined to the agent workspace
and stops at the same checkpoints, whatever model drives it. Several conversations can run at
once, each on its own tabs with its own grant. Conversations are kept, encrypted, without the
page text they read. The model is the user's choice: a local one through an OpenAI-compatible
server, so that nothing leaves the machine, or a hosted one by API key. A model test bench comes
first, so that what the guide says a model can do is what the bench measured.

## Problem

- **An agent needs a separate program today.** Agents reach Vimma through `vimma-ctl mcp` from
  an agent host such as Claude Code, Codex or opencode (guide, "Connecting an agent's tool").
  A user who wants a basket filled from a shopping list has to install and configure such a
  host, start it in a terminal and write the task there, away from the browser that does the
  work.
- **Those hosts are coding tools.** They bring a shell and file access that a shopping task does
  not need, so the user's trust in the task extends to everything the host may do outside
  Vimma, which Vimma cannot bound (security.md §11, "What agents do outside Vimma").
- **There is no local option inside the browser.** A user who does not want page text sent to a
  hosted model has to find an agent host that speaks to a local server and wire it to
  `vimma-ctl mcp` themselves.
- **No one knows which models can do the tasks.** In one run of Claude Code through
  `vimma-ctl mcp` on a real grocery shop (the shop of [mcp-checkpoints](mcp-checkpoints.md),
  Research), adding three items to the basket took about 20 tool calls, and each
  `vimma_elements` list was 3 to 12 KB. The problems in that run came from the tool output
  (long lists, labels to search through), not from the model's reasoning. That run says nothing
  about smaller or local models, and no measurement exists for them.

## Behaviour

### Setup and providers

1. **Off until set up.** With no provider configured, Vimma makes no network request for the
   agent. `ctrl+b i` or `:agent` (B13) opens the chat window; with no provider
   it shows setup, which offers two choices.
2. **Local model.** Setup asks only `127.0.0.1` on the usual ports of local servers: Ollama
   (11434), LM Studio (1234) and the llama.cpp server (8080), each with `GET /v1/models` and a
   timeout of 1 s. It lists the models those servers report as `ollama · qwen3:14b`, and the
   user picks one; the first model found is preselected and becomes `[agent] default` once the
   user confirms setup (B12). When none answers, setup shows how to start one (`ollama serve`, then
   `ollama pull <model>`) and accepts an address such as `http://127.0.0.1:8000/v1` (vLLM's
   default port) instead. No key is asked. The probe runs only while setup is open with this
   option picked, never in the background. For an Ollama model whose context is below
   32,768 tokens (Ollama's default is 4,096), confirming setup makes a copy of the model with
   `num_ctx` set to 32,768 (`qwen3:14b-ctx32768`), which shares its weights, and uses that
   (B12). (Since changed: after the pick, setup loads an Ollama model with a generate request
   without a prompt and says where it runs and with what context, from `/api/ps`, because
   Ollama leaves out an integrated GPU by default; agent-speed Behaviour 7.)
3. **External provider.** The user picks Anthropic (the Messages API) or an OpenAI-compatible
   endpoint (an `https://` address), a model name, and pastes the API key into a masked field.
   The key goes straight into Firefox's login storage (B8) and is never shown again: the field
   has no reveal (eye) button, no context menu, and gives up nothing to copy, cut or drag, and it
   always opens empty. Setup shows `key stored · ends …a1b2` (its last four characters) and
   offers to delete it; changing a key means deleting it and entering the new one.
   (Since changed: after the model, a hosted provider's prices per million tokens are asked on
   the prompt line and written as `price_in` and `price_out`, so that `max_cost` applies;
   agent-chat-v2 Behaviour 26, V17.)
4. **Choosing starts nothing.** Picking a provider or a model makes no request but the local
   probe of item 2 and, for an external provider, none at all until the first task. The agent
   runs only when the user sends a task.
5. **The first task to an external provider says what leaves.** Before the first task of a
   conversation that uses an external provider (and again after a provider change), the window
   shows, and needs a `y` to:
   `Page text the agent reads, field values it sees, screenshots and your messages are sent to api.anthropic.com (Anthropic). y send · n cancel`.
6. **The header shows where data goes and where the agent works.** The window's header always
   has two lines. The first names the provider, the model and where data goes:
   `local · qwen3:14b · stays on this machine` or
   `anthropic · claude-sonnet-4-5 · page text sent to api.anthropic.com`. A local address that
   is not one of the probed servers says `local endpoint 127.0.0.1:8000`, because Vimma cannot
   see whether that server forwards to a hosted model (Security and privacy). The second says
   `works in: agent workspace`, then the conversation's approval and, while a task runs, its
   steps (`14/60 steps`). The approval is `granted` while the conversation holds a grant, and
   `asks every step` when its latest task was sent with `ctrl+Enter` and no grant stands
   (Behaviour 24-25). Without either, as before the first task, it names none, because the next
   task sent with `Enter` is itself the grant and nothing would ask. With no model, the first
   line says `no model set up`, unless `config.toml` has errors: a file with errors applies none
   of its tables, `[agent]` included, so the line names the error and its line instead
   (`no model: config.toml:1: agent: is new in schema 2: put schema = 2 at the top of the file`;
   since changed: that error is gone, as config.toml has no schema (#1379)).
   The window's body says the same in place of the setup steps, and so does the notice when
   `:agent give`, `n` or a send needs a model. Otherwise the setup hint would send the user to
   set up a model the file already lists.
   (Since changed: the second line ends with `no prices: max_cost off` for a hosted provider
   without prices; agent-chat-v2 Behaviour 27.)
7. **A picker switches models.** In the window, `m` (normal mode) or `:agent model` opens a
   picker of every model available now: the configured providers, then the models the local
   servers list, asked while the picker opens (the usual ports of item 2 and every configured
   provider's own local endpoint, so a vLLM server on port 8000 lists its models too). The
   conversation's model is selected and marked `in use`. `Enter` uses the selected model for
   the open conversation, whose header shows it, and for the new conversations of this
   session, and leaves `config.toml` as it is, because trying a model is not deciding to keep
   it and the file is the user's own (B12). `D` does the same and makes it `[agent] default`
   in `config.toml`, adding it as a provider when the file does not list it. Each conversation
   keeps its provider and model across restarts (Behaviour 20), so one conversation can run
   small tasks locally and another a harder task on a hosted model. A local model its server no
   longer lists, or whose server does not answer, is shown `not available` and cannot be
   picked. Before each task the conversation asks its local server, once, whether the model is
   still listed; when it is not, the task does not start, the window says why and opens the
   picker, and the message stays in the input for the model picked next, because a task that
   fails at its first request has already been given the grant and a step count for nothing.
   A server that answers without a model list, or not within the probe's second, is not judged,
   so a busy server is never refused a task it could run. A hosted provider is not asked: it
   gets no request before the first task (item 4).
8. **`config.toml` may list providers**, by endpoint and model only:

   (Since changed: the `schema = 2` line below is no longer needed; config.toml has no schema,
   and every key is valid in every file (#1379),
   [m5-core-config-and-theme](m5-core-config-and-theme.md).)

   ```toml
   schema = 2                  # at the top of the file: [agent] is new in schema 2

   [agent]
   default = "local"           # a provider name below
   local_only = false          # true: refuse any provider that is not on 127.0.0.1 or ::1
   max_running = 3             # conversations whose tasks run at once (Behaviour 32)
   max_steps = 100             # B10
   max_tokens = 2000000
   max_cost = 2.00             # used only for a provider with prices
   # keep_days = 30            # delete conversations unused for this long (Behaviour 20)

   [[agent.providers]]
   name = "local"
   kind = "openai"             # "openai" (OpenAI-compatible) or "anthropic"
   endpoint = "http://127.0.0.1:11434/v1"
   model = "qwen3:14b"
   vision = false              # B7

   [[agent.providers]]
   name = "anthropic"
   kind = "anthropic"
   endpoint = "https://api.anthropic.com"
   model = "claude-sonnet-4-5"
   price_in = 3.00             # per million input tokens, in the user's own currency
   price_out = 15.00
   ```

   A `key`, `api_key`, `token` or `password` field in `[agent]` is a config error, reported as
   every config error is, with the line, and the provider is not used.

9. **Local-only mode.** `[agent] local_only = true` refuses every endpoint whose host is not a
   loopback address (`127.0.0.1`, `::1`, `localhost`), in setup, in the picker and at each
   request, and the header says `local only`.

### The chat window

10. **Opens anywhere, works in one place.** The window opens from any workspace, the private
    workspace included, and stays open while the user switches. It is Vimma's own interface:
    it reads nothing from the tabs of the workspace it is opened in, and the agent's tools act
    only on agent-workspace tabs (Behaviour 29-31).
11. **Layout.** Top to bottom: the header (item 6); the transcript; the prompt slot
    (Behaviour 27), empty unless a question waits; the input. It uses the theme's tokens like
    every Vimma surface (Omarchy themes included) and the command line's font.
12. **The transcript shows the conversation and every step.** The user's messages, the
    agent's replies, and one line per tool step in the words of the step's notice
    (`clicked button "Lisää ostoskoriin" in "Maito · Kauppa"`), each with its outcome:
    `ran under grant`, `asked → yes` or `denied`. A checkpoint shows, once answered, as
    `▲ asked to pay on shop.example · the page says "Total 42,90 €" → you said no`.
    Notices from the gate (a grant made, a grant ended) appear in it too. Page text never
    appears in the transcript except as the agent quotes it in a reply.

    (Since changed: a step has a line only when it asked the user, kept with its answer
    (`asked → yes`, `denied`, `denied (no answer)`, a checkpoint's `→ you said no`). A step run
    under the grant, a write a standing allowance covered and a call the loop refused have none,
    because a line per step buried the replies and the questions the user has to read, and
    `:mcp log` already lists every step with what it touched. While the task works, one live line
    at the transcript's end counts its steps (`· working · 12 steps`, with a rate limit's wait
    after a dash), and the agent's next reply or the task's end line takes its place; it is never
    stored. The transcript keeps every step for the end line (`stopped after "…"`) and the
    task's summary (`stopped at a checkpoint`), so neither changed. An agent CLI's own tool
    steps (`◆`, builtin-agent-cli Behaviour 9) keep their lines, because they never pass the
    gate and `:mcp log` does not list them.)

13. **Everything is plain text.** The agent's replies are shown as text with line breaks; no
    Markdown, HTML, images or clickable links (B9). Each reply sits under an `agent` label,
    indented, so no line of it starts at the window's left edge.

    (Since changed: a reply's Markdown is drawn, because models answer in it and a table shown as
    its pipes and dashes cannot be read in a 420 px window. A pure parser in vimma-core
    (`agent-markdown.mjs`) reads a subset into a tree of plain strings: paragraphs, bold, italic,
    struck text, inline code, code blocks, bullet and numbered lists, headings (drawn as bold
    lines), block quotes, rules and tables (an aligned grid whose cells wrap; a table wider than
    the window scrolls sideways in its own box, and past 24 columns or 200 rows it is cut, with a
    note). The window builds the reply from a fixed set of elements and text nodes only, never
    from markup. HTML stays the characters it was; a link is drawn as its text and its URL in
    parentheses and is not clickable; an image is drawn as its description and URL and never
    loaded. Both reasons of Decision 9 therefore still hold. `y` copies the reply's Markdown as
    the model wrote it. Issue #1696.)

14. **Keys.** The input starts focused in insert mode: `Enter` sends with the conversation's
    grant and `ctrl+Enter` sends asking at every step (Behaviour 24-25), `shift+Enter` adds a
    line, `Esc` goes to normal mode. In normal mode `j`/`k`, `ctrl+d`/`ctrl+u`, `gg`/`G` move
    through the transcript, `i` or `a` returns to the input, `s` stops the running task, `m`
    opens the model picker, `n` starts a new conversation, `c` opens the conversation list
    (Behaviour 19), `C` clears the context (Behaviour 22), `P` gives the selected tab to the
    agent (item 17), `y` copies the selected transcript entry, `q` closes the window.
    (Since changed: `Enter` shows or hides the selected entry's detail, where it has one: an
    agent CLI's full list of its own tools on the run-started line, and the whole input of one of
    its own tool steps (builtin-agent-cli Behaviour 5 and 9). `Enter` already opens a list's row
    in the window, and the window's keys are its own, so the keymap is unchanged. `y` copies the
    entry with its detail. Issue #1696.) (Since changed: `r` puts the last task's text back in
    the input without sending it, agent-chat-v2 Behaviour 14 and V6. Issue #1701.)
    `:agent stop`, `:agent new`, `:agent model`, `:agent list`, `:agent clear`, `:agent give`
    and `:agent forget all` do the same from the command line. (Since changed: `gt` and
    `:agent tab` go to the conversation's tab, and `:agent release` hands a tab back, without a
    key (agent-chat-v2 Behaviours 17-18, V9). Issue #1702.)
15. **Instructions during a task.** A message sent while a task runs is added after the current
    step and reaches the model at its next turn; the transcript marks it
    `(added during the task)`. Sent with `Enter`, it keeps the conversation's grant; sent with
    `ctrl+Enter`, it ends it (Behaviour 25).
16. **Stopping.** `s` in the window, `:agent stop`, or `ctrl+b shift+a` with no question waiting
    (which ends every grant, mcp-grants G4) stops the running task: the request to the model is
    aborted, a question of the conversation still waiting is withdrawn, no further step starts,
    and the conversation's grant ends (Behaviour 24). A step already running finishes, since a
    click that has happened cannot be undone, and the transcript says `stopped after "clicked …"`. `ctrl+b shift+a` stops every running
    conversation; `s` and `:agent stop` stop the open one.
17. **Giving a page to the agent.** `P` in the window (normal mode) or `:agent give` asks, as
    the workspace picker's `m` asks today, whether to move the tab to the agent workspace,
    where agents can read it (`y/N`), then moves the selected tab of the browser window to the agent workspace, where it is
    reopened with the agent workspace's cookies and without its history
    (`host/workspace-ops.mjs`, `moveTabToWorkspace`), and makes it a tab of the open
    conversation (Behaviour 30). A tab already in the agent workspace that no conversation
    owns is given without the question, because giving it takes it away from MCP agents
    rather than letting anything new read it; another conversation's tab is refused. The
    transcript says `you gave tab "Maito · Kauppa"`. The
    agent never reads the user's own tab where it is. (Since changed: the refusal names the
    owning conversation, for the user only (agent-chat-v2 Behaviour 19, V10):
    `tab "Maito · Kauppa" belongs to built-in · Weekly groceries; release it there first`.
    Issue #1702.) (Since changed: a given tab is reopened by its address in the conversation's
    own container, signed out, a tab of the agent workspace owned by none included, and the
    transcript says `you gave tab "Maito · Kauppa" (reopened signed out)`; agent-chat-v2
    Behaviour 38. Issue #1727.)
18. **The agent may ask the user.** A reply without a tool call ends the model's turn; the task
    waits for the next message. The agent asks for passwords and payment details to be typed by
    the user, as MCP agents are told to (`tools/vimma-ctl/src/mcp.rs`, `INSTRUCTIONS`).

### Conversations

19. **The conversation list.** `c` (or `:agent list`) shows the conversations, newest first, by
    title (the first line of the first message, cut at 40 columns), provider, model and last
    use, with a marker on those running. `j`/`k` move, `Enter` opens, `d` deletes after
    `Delete "Weekly groceries"? y/N`, `n` starts a new one, `/` filters by title.
    (Since changed: the marker is `●`, and a running conversation's row shows its steps against
    the limit, its cost when one is known and `asks` while a question of it waits, in place of
    its last use, and changes while the list is open; agent-chat-v2 Behaviour 34.)
    (Since changed: `ctrl+j`/`ctrl+k` and `ctrl+n`/`ctrl+p` move too, here and in the model
    picker, because every other picker moves with them (tab-search Behaviour 5) and a chord
    that moves in one list should move in all. Issue #1990.)
20. **Kept across restarts, without page text.** For each conversation Vimma stores the user's
    messages, the agent's replies, a summary per task, the provider and model, and nothing else:
    no page text, tool results, element lists, screenshots or transcript step lines. A task's
    summary is written by Vimma, not the model: its outcome (`done`, `stopped`,
    `stopped at its budget`, `stopped at a checkpoint`), its step and token counts, and the hosts it loaded.
    The files are encrypted (B15). `[agent] keep_days` deletes conversations not used for that
    many days, at start and once a day; without it they stay until deleted. (Since changed: each
    task also stores Vimma's record lines, one for each checkpoint the user answered, after its
    summary; agent-chat-v2 Behaviours 21-23. Issue #1703.)
21. **A reopened conversation starts with a clean context.** Opening a stored conversation gives
    the model the stored messages, replies and summaries, not the pages it read before.
    (Since changed: the model receives each task's record lines with its summary; agent-chat-v2
    V14. Since changed: the replies go as Vimma's notes, not as the model's messages;
    agent-chat-v2 V33.)
22. **Clearing the context.** `C` (or `:agent clear`) keeps the conversation, its messages,
    replies and summaries, and drops the earlier page reads and tool results from what the model
    is sent next, as a reopened conversation does. The transcript marks the place
    (`context cleared`). It is refused while a task runs.
23. **Forgetting.** `:agent forget all` asks `Delete all 12 agent conversations? y/N`, stops
    running tasks, and deletes every stored conversation and its files.

### Approval

24. **Sending a task from the window is the grant.** A message sent with `Enter` grants the
    conversation's gate connection the agent workspace, made by the key press itself before the
    first step, so the conversation asks no separate approval question. The grant is the gate's
    ordinary grant for one connection, which lasts the connection's lifetime (as #578 makes it
    for MCP agents), so it has no timer: it covers every later task sent with `Enter` in that
    conversation until it is stopped. It ends with `s` or `:agent stop`, with `ctrl+b shift+a`,
    `:mcp revoke`, the conversation's deletion, or a restart, which ends every connection; the
    next message sent with `Enter` grants it again. The header shows it (`granted`).
    (Since changed: the grant ends when the task it was made for ends, however it ends (done,
    stopped, at its budget or on an error), for model providers and agent CLIs alike, and the
    next `Enter` grants again; see decision 18.)
25. **`ctrl+Enter` sends the task asking at every step.** It ends the conversation's grant, if
    one stands, so each step asks, as an MCP agent's steps do without a grant, until a later
    message is sent with `Enter`; a grant the user gives in answer to one of those questions
    applies as usual.
26. **Checkpoints always ask.** Sending a form, a payment step (mcp-checkpoints), `vimma_show`
    and the downloads that always ask (mcp-grants G2) ask under the conversation's grant, every
    time, in the window's prompt slot (Behaviour 27), with `y` and `n` only. (Since changed:
    such a checkpoint waits until it is answered, with no `[mcp] ask_timeout`; agent-chat-v2
    Behaviours 1-5.) (Since changed: under the conversation's grant `vimma_show` no longer asks;
    it marks the tab for the user, [agent-one-question](agent-one-question.md) behaviours 8 and
    13.)
27. **Questions in the window.** While the window is open on the conversation that asks, its
    questions (checkpoints, and every step under `ctrl+Enter`) appear in the prompt slot, not on
    the question line: a bordered element between the transcript and the input, with the
    question line's glyphs, colours and wording (`▲` and the warning colour for a checkpoint),
    marked as an alert dialog. While it shows, the input is read-only and keys go to the
    prompt; it takes `y` and `n` (and a grant count for a grantable question) only after the
    question line's arming delay, and `Esc` is `n`. A question is shown in one place at a time:
    when the window is closed, or open on another conversation, it waits on the question line
    as today (`◇ agent 1?`, `ctrl+b shift+a`), and opening the window on its conversation moves
    it to the prompt slot. (Since changed: on the question line, a question with a time limit is
    shown before a conversation's checkpoint, which has none; agent-chat-v2 Behaviour 4.)
    (Since changed: `Esc` that refuses a question in the slot also moves focus from the input to
    the transcript, as `Esc` does with no question, because otherwise the window key pressed
    next, such as `n` for a new conversation, was typed into the input.)
28. **Questions are never answered by the input or the model.** Nothing typed in the input
    answers a question, and nothing the model outputs answers one, makes a grant or appears in
    the prompt slot (B19).

### Confinement, gate and identity

29. **Same tools, same gate.** The built-in agent has the agent tools of `vimma-ctl mcp`
    (`vimma_tabs`, `vimma_read_page`, `vimma_open`, `vimma_close_tab`, `vimma_keys`,
    `vimma_show`, `vimma_elements`, `vimma_activate`, `vimma_fill`, `vimma_screenshot`,
    `vimma_console`) and nothing else. Each call goes through `AgentGate` like an MCP agent's:
    grants (mcp-grants), the checkpoints (mcp-checkpoints), the download rules (vimma-mcp 31),
    the rates, the mute, notices and `:mcp log`.
30. **Each conversation has its own tabs.** A tab of the agent workspace belongs to the
    conversation that opened it (`vimma_open`), to the conversation it was given to
    (Behaviour 17), or, for a tab a page opened (a link with `target=_blank`, `window.open`),
    to the conversation that owns its opener. A conversation's `vimma_tabs` lists only its own
    tabs, and every tool that names a tab (`vimma_read_page`, `vimma_keys`, `vimma_elements`,
    `vimma_activate`, `vimma_fill`, `vimma_screenshot`, `vimma_console`, `vimma_show`,
    `vimma_close_tab`) refuses another tab with the same error as a tab outside the agent
    workspace (`tab 12 is not a tab of the agent workspace`), so a conversation learns nothing
    of the others' tabs. A tab the user moved there without giving it to a conversation (the
    picker's `m`, `:wsmove agent`) belongs to none until given. Ownership is kept in memory;
    after a restart, restored tabs belong to none. MCP agents see and act only on the tabs no
    conversation owns, refused the others with the same error (B17). (Since changed:
    `:agent release` makes the open conversation's tab owned by none, so MCP agents see it
    (agent-chat-v2 Behaviour 18). Issue #1702. Since changed: a reopened conversation is
    offered its restored tabs back, and they become its own only after the user's `y`;
    agent-chat-v2 Behaviour 20. Since changed: a conversation's tabs are in a container of its
    own inside the agent workspace, which MCP agents and other conversations never reach;
    agent-chat-v2 Behaviours 36-41. Issue #1727.)
31. **Its name.** Questions, notices and `:mcp log` name a conversation
    `built-in · Weekly groceries` (the word `built-in`, then the title), and `:mcp log` adds
    the model. An MCP client whose `agent-hello` gives a name starting with `built-in` is
    shown with ` (mcp)` after it, so no other program can pass as the built-in agent.
    (Since changed: the desktop notification for a conversation's checkpoint names no
    conversation and says `Vimma's agent: asks to pay`, since it shows outside Vimma;
    agent-chat-v2 V5.)
    (Since changed: a conversation that runs an agent CLI is named after the CLI's id instead,
    `claude-code · Weekly groceries`, because the program that asks to pay is the CLI, and an
    MCP client's name that starts as such a label does (a CLI's id, then any character but a
    letter, digit, `-` or `_`) also gets ` (mcp)`, issue #1743.)
    (Since changed: a question names the program and quotes the title apart,
    `▲ claude-code ("Weekly groceries") wants to pay`, and the chat window's slot names the
    program alone, `▲ claude-code wants to pay`, because a title made from the task's first words
    read as part of the sentence, and the slot shows only its own conversation's questions.
    Notices and `:mcp log` keep the label. Only a `builtin:` connection's label is split this
    way, so an MCP client's name is always shown whole.)
    (Since changed: the status-bar notices after an answer name the asker as the question
    does, with no possessive after the name,
    `stopped a request to example.com by claude-code ("Weekly groceries")`, because the whole
    label with `'s` after it read
    `stopped claude-code · Using the fixture API, create a's request to example.com`. An MCP
    client's notices follow the same wording with its name whole, `denied vimma_open to
claude-code` and `showing the tab of claude-code`. `:mcp log` and the desktop notification
    keep the label.)
    (Since changed: the desktop notification for a conversation's questions other than
    checkpoints names the program alone, `claude-code asks to use Vimma's agent workspace (show you a page)`, because
    it shows outside Vimma and carries no title (agent-chat-v2 V5). An MCP client's name stays
    whole.)
32. **One conversation is one connection, several may run.** Each conversation has its own gate
    connection, grant, rates and `:mcp log` rows, so a grant covers only the conversation it
    was given in, and a new conversation starts without one. At most
    `[agent] max_running` conversations (default 3) run a task at once; sending a task when
    that many run says `3 agent tasks are running ([agent] max_running); s stops one`. MCP
    agents may run beside them, as they may beside each other today.
33. **Independent of `:mcp on`.** The built-in agent works with MCP off, and `:mcp off` does not
    stop it, because `:mcp on` opens the control socket's agent role to local processes, which
    the built-in agent does not use (B4). `:mcp revoke`, `:mcp log` and `:mcp forget` cover it.

### Budgets and status

34. **Per-task limits.** A task stops when it reaches `[agent] max_steps` tool calls,
    `max_tokens` tokens (input and output, summed over its requests, as the provider reports
    them), or, for a provider with prices, `max_cost`. The transcript names the limit
    (`stopped: 60 steps, the limit of [agent] max_steps`) and `continue` gives the task the
    same budget again. (Since changed: `continue` did not renew the budget until agent-chat-v2
    Behaviour 13; it now does only as the next message after a budget stop, and the counts go
    on, `114/200 steps`. Issue #1701. Since changed again: `max_steps` is unset by default, and
    a task then has no step limit and shows its steps alone, `14 steps`, in the header, the
    status bar and the conversation list; tokens and cost still stop it. Issue #2672.)
35. **The status bar shows progress.** While one task runs, the agent segment reads
    `◇ built-in 14/60 · 212k tok` (steps, tokens), with `· 0.41` for cost when prices are set;
    while several run, `◇ 2 agents`. With the window closed, the segment is the only sign of a
    running task.

## Research

### Vimma at `9ce3e9a3`

- `ctl/agent-commands.mjs`: `runAgentCommand(conn, state, command, args, rid)` (`:1348`) runs
  one agent command for a connection after its `agent-hello` (`:415`), which registers the
  connection's label with `AgentGate.connect`. Every command but hello, ping and cancel asks
  through the gate and checks after the yes that the tab and URL are still those asked about.
  The rates (`opens`, `keyCalls`, `elementCalls`, `actCalls`, …, `:66-90`) are per `ConnId`,
  and `forgetAgentConnection` (`:1328`) clears them. Every tool finds its tab through
  `agentTabs` (`:174`) and `findAgentTab` (`:207`), which refuse a tab outside the agent
  workspace with `invalid-args`; `isAgentTab` (`:154`) checks the container and the workspace.
  A per-conversation filter fits in these two functions. (Since changed: the tab model and tab
  ownership are in `ctl/agent-tabs.mjs`, issue #1108.)
- `packages/vimma-core/src/agent.mjs`: `ConnId` is `string | number` (`:277`), so an
  in-process connection needs no socket. `wrapUntrusted` (`:508`) and `untrustedHeader`
  (`:517`) put page text between delimiters a page cannot close; the comment at `:432-434`
  calls this a mitigation, not a guarantee. `AgentQueue` keeps one grant per connection.
- `ctl/AgentGate.sys.mjs` (since changed: `host/AgentGate.sys.mjs`, ADR-026): an `AgentLabel`
  is `{ client, version?, via?, since }` (`:41`); the gate keeps grants, the queue and
  `:mcp log` in memory only.
- `host/workspace-ops.mjs`: `moveTabToWorkspace` (`:274`) and `moveTabFromPicker` (`:331`) move
  a tab to the agent workspace after a `y/N`, reopened there with that workspace's container and
  without its history; the guide calls this sharing a tab with an agent.
- `tools/vimma-ctl/src/mcp.rs`: the tool definitions are fixed by
  `tools/vimma-ctl/tests/fixtures/mcp/tools-list.json` (17,538 bytes for 11 tools; the test
  `tools_list_equals_the_fixture`, `:2466`), and `INSTRUCTIONS` (`:55`) is the text every MCP
  agent gets about untrusted content, passwords and checkpoints.
- `ui/side-panel.mjs`: the side panel is Vimma's own box, the first child of `#browser`, with
  keys from `VimmaHost` in `panel` mode; the bookmarks panel (`ui/bookmarks-panel.mjs`) uses the
  same slot. `ui/agent-prompt.mjs` renders every value as text (security.md §6), and only takes
  keys once armed.
- `about/AboutVimma.sys.mjs:117`: `about:vimma` is a privileged page
  (`ALLOW_SCRIPT | IS_SECURE_CHROME_UI`).
- Fixtures: `tests/browser/file_vimma_agent_shop.html`, `file_vimma_agent_basket.html`,
  `file_vimma_agent_checkout.html`, `file_vimma_agent_hosted_pay.html`, and
  `tests/e2e/fixtures/shop.html`, `checkout.html`, `hosted-checkout.html`: a grocery basket whose
  buttons are `type=submit` outside any form, a checkout with card fields, a hosted payment page.
  Each holds a handful of products, too few to test product choice.

### Firefox 158.0.1

- **Firefox's own AI window keeps its API key in a pref.** The Smart Window's OpenAI-style
  client reads a custom endpoint from `browser.smartwindow.customEndpoint` and its key from
  `browser.smartwindow.apiKey` (`browser/components/aiwindow/models/openAIEngine.sys.mjs:19`,
  `:125-131`), so the key is in `prefs.js` in clear text. Its model tools read open tabs,
  history and page text across the profile (`browser/components/aiwindow/models/Tools.sys.mjs`,
  as listed in mcp-grants, Research). The transport is the ML engine's `OpenAIPipeline`
  (`toolkit/components/ml/content/backends/OpenAIPipeline.mjs:54`), OpenAI's API only.
- **Login storage.** Logins are encrypted with the profile's key in `key4.db` through the
  secret decoder ring (`toolkit/components/passwordmgr/crypto-SDR.sys.mjs:20-24`). That key is
  protected only by the primary password, when one is set; without one, anyone who can read the
  profile can decrypt every login. Login storage does not use the OS keyring on Linux. A login
  may have a `chrome://` origin, as Firefox Accounts' does (`FXA_PWDMGR_HOST`,
  `services/fxaccounts/FxAccountsCommon.sys.mjs:331`, stored at
  `services/fxaccounts/FxAccountsStorage.sys.mjs:502`). Only that one origin is hidden from
  `about:logins` (`toolkit/components/passwordmgr/LoginHelper.sys.mjs:1824-1826`) and skipped
  by Sync (`services/sync/modules/util.sys.mjs:668-675`,
  `services/sync/modules/engines/passwords.sys.mjs:147`), so a login of another `chrome://`
  origin is listed in `about:logins`, exported with the others, and synced when the user syncs
  passwords (Sync stays on in Vimma, [m0-mozilla-services](m0-mozilla-services.md)).
- **The OS keyring.** `OSKeyStore` uses libsecret on GTK when it loads, and otherwise an NSS key
  store in the profile (`security/manager/ssl/OSKeyStore.cpp:65-70`), so on Linux with a desktop
  keyring (GNOME Keyring, KWallet) its secret lives outside the profile, and without one it
  lives in `key4.db`, protected like logins. Its JavaScript module keeps one secret under one
  label (`toolkit/modules/OSKeyStore.sys.mjs:43`); form autofill uses it to encrypt saved card
  numbers.

### Providers and local servers

From each project's API documentation, read for this spec and not exercised against a running
server:

- **Anthropic's Messages API**: `POST https://api.anthropic.com/v1/messages` with the headers
  `x-api-key` and `anthropic-version`; tools are declared with a name, description and
  `input_schema` (a JSON Schema, as MCP's `inputSchema`); a reply holds `tool_use` blocks, and
  `usage` reports `input_tokens` and `output_tokens`. The reply carries no price.
- **OpenAI-compatible chat completions**: `POST <base>/chat/completions` with
  `Authorization: Bearer <key>`; tools as `type: "function"` objects whose `function` holds a
  name, description and `parameters` (a JSON Schema); a reply's `tool_calls`; `usage` with
  `prompt_tokens` and `completion_tokens` when the server reports it. `GET <base>/models` lists
  models.
- **Local servers** that serve this API: Ollama (port 11434, under `/v1`), LM Studio (1234),
  the llama.cpp server (8080) and vLLM (8000). Tool calling depends on the server and on the
  model's chat template: the llama.cpp server needs `--jinja`, vLLM needs
  `--enable-auto-tool-choice` and a parser, and Ollama supports it for models whose template
  declares tools. Some servers report no `usage` when streaming.

### Agent browsers

As checked for [mcp-grants](mcp-grants.md) (Research, "Other browsers' agents"), from vendor
pages and press coverage, not by running them: Chrome's auto browse, ChatGPT Atlas's agent
mode and Perplexity Comet run the vendor's own model, in the user's own profile with its
logins (Atlas also offers a logged-out mode), and decide which steps are sensitive with that
model. Firefox 158's Smart Window has no tool that acts on pages, and keeps a custom endpoint's
key in a pref (above). None of them offers a local model for acting on pages, confines the
agent to a part of the profile, or publishes which steps always ask.

## Design

1. **A chat window, not a command line** (B1, Behaviour 10-18), because the tasks this is for
   are long and conditional (a list of items, each with preferences), they run for minutes, and
   the user needs to read what happened and correct it while it runs. A one-line command cannot
   hold the task, and notices replace each other, so they cannot hold the history. The window
   lives in the side panel's slot (`ui/side-panel.mjs`), wider than the tab list (about
   420 px), with keys through `VimmaHost` in a mode of its own and one panel at a time, because
   that reuses Vimma's keyboard handling and text-only rendering, needs no privileged page, and
   opens from every workspace while the agent works in its own. Rejected: a pane of the split
   layout, because it needs a privileged `about:` page in a tab that belongs to one workspace,
   must be kept out of the agent tools, and holds untrusted text with chrome privileges (B9); a
   window of its own, because it has no status bar or question line and needs its own key
   capture.
2. **The agent tools and the gate are the only reach** (B2, Behaviour 29), so that the built-in
   agent is bound by the same rules as any MCP agent and every rule of security.md §12 covers it
   unchanged. It never reaches other workspaces, the private workspace or the user's logins,
   because the agent commands check every tab against the agent workspace and its container
   when each command runs (vimma-mcp 7). Rejected: tools of its own (for example a "search the
   shop" tool), because each would need its own threat review and would not reach MCP agents;
   improvements to the shared tools help both. In the one recorded run each `vimma_elements`
   list was 3 to 12 KB and the tool definitions are 17.5 KB, which together fill much of a small
   model's context in a few steps, so `vimma_elements` gains a `query` parameter (words matched
   against labels and text, NFKC and case-folded) and a `kinds` filter (`button`, `field`,
   `link`), in a spec of their own and measured by the bench before and after (Delivery 7),
   because they serve MCP agents too and their effect can be measured. Rejected for now: a
   `limit` with paging, because a filter returns the lines the agent wants rather than the next
   page of those it does not; shorter tool descriptions, unless the bench shows small models
   failing for lack of context.
3. **Safety does not depend on the model** (B3). The gate, the grant, the checkpoints, the
   confinement and the budgets are enforced in code the model's output cannot change, so that
   a small, confused or prompt-injected model is stopped at the same places as a capable one.
   The bench measures how well a model does the task; it does not measure, and the guide does
   not claim, how well a model resists injection, beyond what the bench's injection pages show.
4. **In-process, through the agent command layer** (B4, Behaviour 33). The loop runs in the
   parent process and calls `runAgentCommand` with a `ConnId` of its own (`builtin:<n>`, one per
   conversation, B5) after an internal `agent-hello`, so the gate, the rates, the log and the
   after-yes checks are the code that MCP agents go through. Rejected: connecting to the control
   socket like `vimma-ctl mcp`, because it would need `:mcp on`, which serves the agent role to
   every local process, and the token in a file; a separate MCP host process, because it adds a
   program to ship and a socket for no gain in confinement. An ADR records the new kind of
   client (a model client inside the browser) beside ADR-019.
5. **One conversation is one gate connection** (B5, Behaviour 32), because the grant is made
   by sending a message in one conversation (B18) and covers what the user wrote there; a grant
   that carried over to a new conversation would cover instructions the user has not written
   yet, and a connection is what the gate already grants, revokes and logs.
6. **The loop is pure and shared with the bench** (B6). The model loop (messages, tool calls,
   budgets, transcript entries) and the provider adapters live in `packages/vimma-core`, take a
   `fetch` and a tool runner as arguments, and import nothing from Firefox, so that the bench
   runs the same loop in Node against `vimma-ctl mcp`, and what the bench measures is what the
   browser runs. The adapters are written against the two HTTP APIs directly, so no SDK is
   added. The tool definitions and the system text are generated from
   `tools/vimma-ctl/tests/fixtures/mcp/tools-list.json` and `INSTRUCTIONS`, with a vitest that
   fails when they drift, so that a tool changes in one place. Rejected: Firefox's
   `OpenAIPipeline`, because it speaks only OpenAI's API, runs in the ML engine's process for
   the Smart Window, and cannot run in the bench.
7. **Screenshots only for models that see images** (B7, Behaviour 8), because a text-only model
   cannot use `vimma_screenshot` and its definition costs tokens on every request.
   `vision` defaults to true for `anthropic` and false for `openai`.
8. **API keys live in login storage, never in prefs or `config.toml`** (B8, Behaviour 3, 8). A
   key is a login with the origin `chrome://vimma-agent` and the provider's name as user name,
   so that it is encrypted as passwords are, protected by the primary password when the user set
   one, visible and deletable in `about:logins`, and never written where Firefox's Smart Window
   keeps its key (a pref in clear text, Research). `config.toml` is a file users share and keep
   in dotfile repositories, so a key there would leak with it; a key field is a config error.
   The key is stored with the origin of the endpoint it was entered for, so that a provider
   whose endpoint changes in `config.toml` (an edited or pulled dotfile) is not sent it, and
   both are encrypted with `OSKeyStore` before they are stored, the key that also protects stored
   conversations (B15), and the login holds only the ciphertext, so that a copied profile, a
   password export or a synced copy is useless without the user's desktop keyring, at the cost
   of a key that does not move to a new machine. That cost is accepted because an API key spends
   money and is easily replaced, and one encryption scheme for everything the agent stores is
   simpler to explain. Rejected: the key in login storage as it is, because it would then be
   exported and synced with passwords, readable wherever they are.
9. **The window renders text only** (B9, Behaviour 12-13), because the agent's replies can
   carry page text an injection wrote. Markdown images are a known way to send data out (an
   image URL that carries what the model read loads the moment it is shown), and a clickable
   link in the agent's reply can look like the user's own navigation. Every value is set with
   `textContent`, as every Vimma surface does (security.md §6). Rejected: Markdown rendering,
   for those two reasons; a privileged `about:` page for the window, because untrusted text in
   a page with chrome privileges is a larger risk than in Vimma's chrome boxes, which hold no
   markup from outside.
   (Since changed: a subset of Markdown is drawn (Behaviour 13), without either risk: no image is
   loaded and no link is followed, because the window draws both as text, and it builds the
   reply from fixed elements and text nodes, never from markup. Rejected: an HTML sanitizer over
   a Markdown library's output, because it would put the model's text through a markup parser in
   chrome and make the window's safety depend on the sanitizer's allow list. Issue #1696.)
10. **Budgets stop a task, the model cannot raise them** (B10, Behaviour 34-35), so that a loop
    that does not converge, a page that floods the agent with text, or a model that keeps
    calling tools costs at most what the user allowed. Steps count tool calls because they are
    what the user sees; tokens count what the provider reports and, for a server that reports
    none, characters divided by four, shown with `~`. Cost is computed only from `price_in` and
    `price_out` the user enters, because providers do not return a price. Rejected: a price
    table for known models shipped with Vimma, because it goes out of date with every price
    change and would state a wrong cost as fact. (Since changed: a cache read counts a tenth
    of a token toward `max_tokens` and is priced at a tenth of `price_in`, because providers
    price it so, and a provider that caches the prompt reads it again on every call: counted in
    full, a long task of short calls stopped after about seventy of them. The status bar and
    the transcript still show every token.) The defaults (60 steps, 1,000,000 tokens)
    cover about three times the 20 calls one three-item basket took (Problem), and the bench's
    results replace them before delivery PR 3. The first results
    ([agent-bench.md](../agent-bench.md)) show a scripted agent on the shortest path needing
    51 steps and 490,000 tokens for ten items, so delivery PR 3 sets 100 steps and 2,000,000
    tokens, because 60 and 1,000,000 leave a model no room for the detours every measured model
    took. (Since changed: `max_steps` has no default, so a task has no step limit unless the
    user sets one, from 1 to 100,000, because a step count guards nothing the agent gate does
    not, `max_tokens`, `max_cost` and `max_minutes` already bound what a task spends, and a task
    in a site's editor, which takes several steps for each change, reached 100 steps before it
    got far; a reply that reports no input at all is estimated, so that `max_tokens` still
    bounds a task on a server that counts none. Issue #2672.) Two more stops come from the same
    results: a task ends when the same call (the same tool and arguments) has its arguments refused, is denied, or ends on Firefox's error page
    three times in a row (a page still loading or a rate clears by itself, so waiting and asking
    again is no repeat), because a model that repeats a refused call does not learn from the
    refusal (one sent the same refused call 18 times; a local model opened the same failing
    address in tab after tab, issue [#643](https://github.com/vimma-browser/vimma/issues/643))
    and each repeat spends a step and a turn's tokens; and a server error (HTTP 500 and above) ends only
    the model's turn, which the next turn is told of, because local servers abort a turn now and
    then (Ollama's `token repeat limit reached` ended three runs) and the next turn may work;
    three in a row end the task, as does any other error. (Since changed: a 429 and a request
    that fails before any HTTP status are waited out and sent again, agent-chat-v2 Behaviours
    8-11, [#1698](https://github.com/vimma-browser/vimma/issues/1698).)
11. **Network calls go only to the configured endpoint** (B11, Behaviour 1-4, 9). Each request
    is a `fetch` from the parent process to the provider's endpoint as configured, with
    `credentials: "omit"` (no cookies of any container) and `redirect: "error"`, so that an
    endpoint cannot forward the request, and its page text, to another address. External
    endpoints must be `https://`; `http://` is accepted only for loopback addresses. The model's
    output cannot name an endpoint. The other requests are the picker's local probe
    (Behaviour 2, 7: `127.0.0.1` on the usual ports, and the configured providers' own loopback
    endpoints) and the check before a task that a local model is still listed (Behaviour 7,
    one `GET /v1/models` to the conversation's own loopback endpoint), all on this machine,
    with the same `credentials: "omit"` and `redirect: "error"`.
12. **Setup offers local first, and probes only when asked** (B12, Behaviour 2-5). A local model
    is the choice where nothing leaves the machine, so setup lists it first; probing ports in
    the background would make Vimma contact local services the user did not ask about. A hosted
    provider says what it receives before the first task (Behaviour 5) because the page text the
    agent reads, including what the agent workspace's logins show (an address, an order
    history), goes to that provider. When the probe finds a local server, its first model is
    preselected and `[agent] default` points to it once the user confirms setup, because
    nothing then leaves the machine and the user still confirms the choice. A provider is
    written to `config.toml` as `[[agent.providers]]`, by name, kind, endpoint, model and
    vision, in three cases only: setup, when no provider was set up, where it also becomes
    `[agent] default` so that a restart keeps the choice; a hosted provider added in the window
    (B24), whose key is stored by its name and would otherwise have no provider to belong to
    after a restart; and `D` in the picker, which makes it `[agent] default`. A model picked
    with `Enter` from a configured provider or a local server only changes the conversation and
    this session's new conversations (Behaviour 7), so switching models to try one never
    rewrites the user's file or default. The file's other lines are kept and nothing is written
    when it does not parse, because `config.toml` is the user's own file and may live in a
    dotfile repository. The key stays in login storage (B8). Setup checks an
    Ollama model's context and makes a copy with `num_ctx` set when it is below 32,768 tokens,
    because Ollama's OpenAI-compatible API takes no context length and its default of 4,096
    holds less than the tool definitions, while a ten-item list needs about 19,000 tokens on the
    bench's shortest path ([agent-bench.md](../agent-bench.md)). Other local servers set the
    context where they start, which Vimma cannot change.
13. **One key opens the window, delivered in its own keymap PR** (B13), because keymap changes
    regenerate the bindings docs and the help snapshot and go one PR at a time. The key is
    `ctrl+b i`, free in the default keymap, because the window
    opens in its input as Vim's `i` starts typing, and `i` reads as "instruct". Rejected:
    `ctrl+b shift+c` ("chat"), because a shifted key is slower for a window opened often; no
    default key, because the window is the feature's main surface.
14. **The bench comes first** (B14, Delivery 1-2), because the feature is only useful with a
    model that completes real tasks, and which models do so is unknown (Problem). The bench
    runs on local fixtures, so its results do not depend on a live shop and it never buys
    anything. The guide's statements about models are limited to the bench's published results,
    with the model, its size and quantisation, the server and the hardware.
15. **Conversations are kept without page text, encrypted** (B15, Behaviour 19-23). A
    conversation is worth keeping because its instructions (a weekly shopping list, preferences)
    are written once and used again. Only the user's messages, the agent's replies and Vimma's
    own task summaries are stored, so that the files stay small, hold no page text a site wrote
    (no account pages, addresses or order histories read by the agent), and a reopened
    conversation starts from a clean context rather than from stale pages. Replies may still
    quote page text the agent chose to repeat; the guide says so. Each conversation is one file
    in `<profile>/vimma/agent/`, encrypted with `OSKeyStore`, the key Firefox already keeps in
    the desktop keyring through libsecret, so that a copied profile alone does not reveal
    them. Where libsecret is missing, `OSKeyStore` keeps its key in `key4.db` (Research), and
    the files are then as safe as saved passwords: protected by the primary password, readable
    by anyone who reads the profile without one; the guide says so plainly. (Since changed:
    `OSKeyStore` picks libsecret whenever the library loads, whether or not a keyring answers
    (`security/manager/ssl/OSKeyStore.cpp`), so on a desktop with libsecret and no running
    keyring every save failed and the conversations were lost at quit without a word, issue
    #1784. A save that `OSKeyStore` fails, or does not answer within 30 seconds, is now
    encrypted with the key of Firefox's saved passwords in `key4.db` (the secret decoder ring),
    because the guide promised that protection without a keyring, and a conversation lost
    without a word costs the user more than one protected as saved passwords are. The
    conversation says so in a line of Vimma's, once, and says when it could not be stored at
    all. Each file marks which key wrote it and is read with that key, so a keyring away for a
    session leaves its files for its return, the fallback makes no second key that would leave
    older files unreadable, and the next save after the keyring answers stores the conversation
    with it again. The fallback never asks for a primary password, because a save runs when a task
    ends, at a time the model chooses, and no agent may make Vimma ask for one (security.md
    §12, M71): with one set and not entered, the conversation stays in memory and its line says
    why. Opening the window, the user's own act, reads the files the fallback wrote and so may
    ask for it once, as it may ask to unlock the keyring. While the keyring does not answer, a
    conversation it stored before is rewritten with the weaker key at its next save, because the
    newer conversation is kept rather than lost; its line says so. Rejected:
    memory only with a notice, because a desktop without a keyring daemon would never keep a
    conversation although the guide said it would.) The summary is
    Vimma's, not the model's, because a summary the model wrote would be page text by another
    route and cost a request. Rejected: memory only, because the instructions would be retyped
    every session; storing the full transcript, because it holds every page read; the
    session store, because it is not encrypted and is copied into backups. A file is written
    when the conversation is used (a message sent, a task ended, its model changed), so its
    time is its last use and `keep_days` deletes by the files' times alone, without the
    keyring. The files are read, and so decrypted, only when the window first opens, so a user
    who never opens it is never asked to unlock a keyring at start. The summary's hosts come
    from the URLs the gate was asked about, as the URL parser writes their hosts, never a path
    or query a page put there. Writing a file through a temporary file and a rename leaves the
    old file or the new one after a crash. Of the agent's replies only each task's final one is
    kept, because the text that comes with a tool call most often restates the page being read,
    and a stored reply is sent again as the agent's own words.
16. **The window opens anywhere; the agent works in one place** (B16, Behaviour 6, 10, 17).
    Opening the window from any workspace changes nothing about reach, because the window is
    Vimma's interface and the tools act only on agent-workspace tabs (B2); the header's
    `works in: agent workspace` says so every time, so the user never has to infer it from the
    workspace they happen to be in. A page meant for the agent is moved, reopened
    with the agent workspace's cookies, as the picker's `m` moves a tab today, so that one rule
    describes sharing a tab with any agent. Rejected: reading the user's own tab where it is,
    because that tab carries the user's logins in its workspace's container, and its text,
    logged in, would go to the model and, for a hosted provider, off the machine.
17. **Several agents at once, each on its own tabs** (B17, Behaviour 30-32, 35). Tasks are
    independent (groceries in one conversation, a train ticket in another), so running them one
    after another would make the user wait for no safety gain: each conversation already has its
    own connection, grant and log rows. Tab ownership keeps them apart, so that one
    conversation's model cannot read or act in another's pages, and a page injected into one
    task cannot steer the other's tabs. The refusal is worded as for a tab outside the agent
    workspace so that a conversation cannot probe which tab ids exist. MCP agents see only the
    tabs no conversation owns, because otherwise an MCP agent could read and act in a running
    conversation's pages, which ownership keeps conversations from doing to each other; the
    guide's description of what an MCP agent sees changes with it. `max_running` bounds the sum
    of the per-connection rates and the cost of mistakes no one is watching; its default is 3,
    because that covers a few independent errands while the sum of the rates (30 loads a
    minute) and the unwatched cost stay small. A local model serving several conversations also
    slows each, which the bench measures before the default is final. Rejected: one task at a
    time, for the wait above; a default of 1, because running several would then need a config
    change for no safety gain; 5, because the summed rates rise to 50 loads a minute for errands
    few users run at once; a shared pool of agent tabs, because two models would act on the same
    pages; MCP agents seeing every tab, as noted above.
18. **Sending from the window is the grant; `ctrl+Enter` asks every step** (B18,
    Behaviour 24-26). A task typed in Vimma's own window is known to come from the user, unlike
    an MCP agent's, whose instruction Vimma never sees, so sending it is itself the user's
    approval of the conversation's work in the agent workspace, and a separate question would
    only ask the user to approve what they just wrote, which trains the reflex `a` that
    mcp-grants removed. The grant lasts the conversation's connection until stopped, because the
    connection-lifetime grant of #578 is the gate's one model of a grant for every agent, and
    because a conversation takes steps only while a task the user sent runs, and every task stops
    at its budget (B10), so a grant between tasks gives the model no turn to use it, while a
    timer would interrupt a long task with a question the user already answered by sending it.
    Each step is still chosen by a model that reads untrusted pages, so the steps that cannot be
    taken back (sending a form, paying) remain checkpoints under the grant, as do `vimma_show`
    and the downloads that always ask, and they ask in the window's prompt slot, which neither
    the input nor the model can answer (B19). `ctrl+Enter` is for a task to be watched step by
    step, and it ends a standing grant so that the user can switch a conversation to asking at
    any message. The grant is the gate's ordinary grant, so it is ended by the same keys and
    shown in the same places. Rejected: a separate approval question at the start, for the
    reflex above; a timed task grant (`task_grant_minutes`), for the interruption above and
    because MCP agents no longer have one.
    (Since changed: the grant ends when its task ends, however it ends, because a grant kept
    between tasks gave the model nothing it needed while the status bar showed
    `agent: granted` with no agent working, which taught the user to read that state as
    harmless; ending it with the task makes the grant shown exactly when an agent acts with the
    user's permission, and costs nothing, since the next task sent with `Enter` grants again.)
19. **Questions in the window are Vimma's, never the model's** (B19, Behaviour 27-28). Showing
    a conversation's questions in its window keeps the user in one place while they watch the
    task. A model-written line can never look like or answer one, because the prompt slot is a
    separate element outside the transcript that only `AgentGate` fills; the model's text is
    rendered only inside transcript entries, as text, under the `agent` label and indented, so
    even a reply that starts with `▲` or copies a question's wording sits inside the transcript,
    away from the slot's border and position; keys go to the prompt only while it holds a
    question and is armed, and the input is read-only meanwhile, so text typed for the input
    cannot answer it. Rejected: questions as transcript lines, because a line among the
    model's lines can be imitated; answering by typing `y` in the input, because the input also
    carries instructions to the model.
20. **A step is drawn from the loop's and the gate's events** (B20, Behaviour 12). The
    transcript adds a line when the loop reports a call and gives it the words and the outcome
    of the gate's events for the conversation's connection (asked, answered, ran under the
    grant), as the notices of an MCP agent's steps say them; a call the gate never saw shows the
    tool's name, and its result only as `done` or `refused`. Nothing reads a tool's result, so
    the transcript holds no page text a result carries, and it keeps working when the loop's
    steps change shape (a tool that returns more, several calls in one turn, a new tool), which
    the work on task speed ([agent-speed](agent-speed.md)) may bring. Rejected: a format per
    tool, because each new tool or result shape would need its own and could carry page text
    into the window.
21. **The window's keys are its own until the key's pull request** (B21, Behaviour 14). While
    focus is in the window, VimmaHost hands it the keys first, as it hands a picker its keys:
    `Enter`, `ctrl+Enter` and `Esc` in the input, the normal-mode keys of Behaviour 14 in the
    transcript, and every chord with `ctrl` other than `ctrl+d` and `ctrl+u` goes on to the
    keymap, so `ctrl+b` sequences work as anywhere. `:agent`'s action (`agent_chat`) joined
    `actions.mjs` in the pull request that added its key (B13), so that the keymap, the bindings
    docs and the help snapshot changed once. Rejected: a keymap mode for the window now, because it would change the
    keymap twice; making its keys remappable, because a window with an input and a question
    slot needs fixed keys the slot's guards can rely on, as a picker's are.
22. **The feature pref until the key** (B22). `vimma.feature.agentChat` stays `false`
    after delivery 4, so neither `:agent`, the window nor its status bar text shows in a
    release, because a released window would still lose every conversation at a restart, which
    Behaviour 20 says it keeps, and a provider chosen in the window would last only until the
    restart, since setup does not yet write `[agent] default`; both come with delivery 5, and
    the window's key with delivery 6. The pref turns on, and the guide, limits.md and the
    README describe the agent, in the pull request that completes the last of them. Rejected:
    turning it on now with the guide saying what is missing, because a feature that sends page
    text to a model should reach users whole, with its stored conversations reviewed.
    Delivery 5 closes both reasons about restarts: conversations are kept and setup writes
    `[agent] default`. What remains is the window's key (delivery 6), which changes how the
    window is found, not what it may do. Delivery 6 therefore adds the key and removes the
    pref, its reads and the tests' setup of it (CONTRIBUTING.md, "Unfinished features"), and
    the guide, limits.md and the README describe the agent in the same change. Rejected: turning
    the pref on after delivery 5, because a window reached only by `:agent` would be found by few
    users before its key; waiting for a local model that does the tasks on the bench
    ([#599](https://github.com/vimma-browser/vimma/issues/599)), because a hosted model does them
    now, and the guide says what the bench measured instead of naming a model.
23. **A hosted provider is set up in the window** (B24, Behaviour 3). The model picker (`m`,
    `:agent model`) lists the configured providers, `add: Anthropic (Messages API)` and
    `add: OpenAI-compatible endpoint`, then the local servers' models. Adding asks the endpoint
    (`https://` off this machine, as B11 requires) and the model on the prompt line, then the
    key in a masked field inside the window; a configured hosted provider without a key, chosen
    in the picker or sent a task, asks for its key the same way, and the task stays in the input
    until it is stored. The key goes from the field straight to `AgentKeys` (B8) and the field is
    emptied at once, so it is never drawn, kept by the window, or written to the transcript, a
    notice (which shows only its last four characters), a pref or config.toml; `x` on a provider
    in the picker deletes its key after `y/N`. The endpoint and model are asked on the prompt
    line because neither is secret, while the key gets a password field because the prompt line
    draws what is typed. The field drops Firefox's reveal button and cancels every other reveal,
    so an entered key is never shown again, and changing it means entering it again. Rejected:
    asking the key on the prompt line, because it would be shown on screen while typed; and
    keeping the reveal button for checking a pasted key, because anyone at the screen could
    then read it while the field is open, and the last four characters in the notice already
    tell keys apart.
24. **One window per browser window, never in a private one** (B23, Behaviour 10). Each
    normal browser window has its own chat window, open on one conversation at a time, and a
    question shows in the slot of the window open on its conversation, else on the question
    line. A private window does not open it, because the agent's questions are answered only in
    normal windows (`host/agent-ui.mjs`) and a private window's keys are never kept; the private
    workspace of a normal window opens it, as Behaviour 10 says.

## Security and privacy

What is new: a model client inside the browser that sends page text to an endpoint picked in
setup, an API key stored in the profile, conversations stored in the profile, several agents
running at once, a grant made by the key that sends a task and kept for the conversation's
lifetime, and a window that shows the model's
output and the gate's questions. The reach on pages is unchanged: the same agent tools, gate,
checkpoints and rates as an MCP agent (B2, B3), narrowed further to each conversation's own
tabs (B17).

### Prompt injection

Page text, titles, URLs, element labels and console messages are untrusted. They reach the
model inside the untrusted-content delimiters of `wrapUntrusted`, as for MCP agents, which is a
mitigation, not a guarantee. A page can therefore steer the model. What a model steered by a
page, or one that is simply wrong, can still do under a grant (a conversation whose tasks are
sent with `Enter` has one), stated as mcp-grants does:

- load any http or https URL in the agent workspace, and so send what it read in a URL
  (`vimma_open`, a followed link), at most 10 loads a minute per conversation, each a notice and
  a `:mcp log` row;
- click buttons that do not submit a form and whose words or page do not mark them as paying,
  and fill fields that are not passwords, card fields or one-time codes; a button whose script
  posts data without a form is such a click (mcp-forms F17);
- read everything its own tabs show, including what a login the user made in the agent
  workspace displays (a shop account's address and order history);
- spend the task's budget.

What it cannot do, whatever the model: send a form or take a payment step its signals
recognise without a `y` (mcp-checkpoints); reach another workspace, the private workspace, a
private window, or another conversation's tabs; read a password, card or one-time-code value;
keep a dangerous or unscanned download; answer a question of the gate or make a grant
(B19); raise its budget (B10); choose where its requests go (B11); render markup, images or
links in the window (B9). Unlike an MCP agent in a coding host, it has no shell, files or
network of its own, so the agent workspace and the provider are its only ways to send anything.

### The conversation grant

`Enter` makes a grant before the first step, where an MCP agent's first step asks. The grant is
made only by that key press in Vimma's own window, which no page and no local process can send:
the window is chrome, page key events never reach it, and the control socket has no command
that sends a task. It lasts the conversation's connection, as an MCP agent's grant lasts its
connection (#578), and covers later tasks sent with `Enter` in the same conversation; it is
shown in the header and ends with `s`, `:agent stop`, `ctrl+b shift+a`, `:mcp revoke`, the
conversation's deletion or a restart. Between tasks the model gets no turn, so a standing grant
is used only by a task the user sent. (Since changed: the grant also ends when its task ends,
however it ends, so no grant stands between tasks; decision 18.) What it allows is what any grant
allows (above); `ctrl+Enter` sends a task without one and ends a standing one.

### Several agents at once

Each running conversation has its own rates, so `max_running` conversations together may make
that many times the per-connection limits (with 3: 30 loads a minute). Each sees only its own
tabs (Behaviour 30). Cookies are shared: every conversation works in the one agent workspace
container, so a login one conversation makes is a login the others' pages are sent; ownership
separates the tabs the models read and act on, not the site data. The guide says so, and
`:mcp forget` clears that data for all of them. (Since changed: each conversation has a
container of its own, so a login one makes is not sent to another's pages, nor to an MCP
agent's; [agent-chat-v2](agent-chat-v2.md) Behaviours 36-41. Issue #1727.)

### What an external provider receives

Everything the model sees: the user's messages, the system text, the tool definitions, and every
tool result: page text, element lists with field values (not sensitive ones), console messages,
URLs and titles of the conversation's tabs, and screenshots for a model with `vision`.
Behaviour 5 says so before the first task; the header says so while the window is open. The
provider's own retention and training terms apply, and the guide links to them without
restating them.

### A local endpoint

Vimma sees only an address. A server on `127.0.0.1` may itself forward to a hosted model (some
local servers offer hosted models under a local name, and proxies such as LiteLLM exist for
that), and any local process can listen on a probed port. The header therefore says
`stays on this machine` only for a probed server's model the user picked, and the guide says
that a local server's own settings decide what it sends on. Malware running as the user is out
of scope (security.md §11).

### API keys

- **On disk.** A key is a login (B8): encrypted with the profile's key, which a primary password
  protects. Without a primary password, any process that can read the profile can decrypt it,
  as it can every saved password; the guide says so and recommends a primary password. A
  `chrome://vimma-agent` login appears in `about:logins`, in a password export, and in Sync when
  the user syncs passwords (Research). The login holds only the key encrypted with
  `OSKeyStore` (B8), so with a desktop keyring those copies are useless elsewhere; without one,
  `OSKeyStore`'s own key is in `key4.db`, and the guide says which applies.
- **Other local processes** running as the user can read the profile and talk to a local
  server; Vimma does not defend against them (security.md §11). The key is not in the control
  socket's discovery file, the token, prefs, `config.toml`, the session store or any file
  Vimma writes.
- **Logs.** No key in `:mcp log`, the transcript, stored conversations, notices, the browser
  console, error messages or `about:vimma`. A provider's error text is shown cut at 200
  characters, with any occurrence of the key replaced by `•••`, since some services echo a
  malformed header.
- **The page side.** The key's origin matches no website, so login autofill never offers it to a
  page, and `vimma_fill` never fills password fields.

### Stored conversations

They hold the user's instructions (which may name addresses, preferences and what they buy),
the agent's replies (which may quote page text) and the hosts each task loaded, which is a
partial browsing history of the agent workspace. They hold no tool output. They are encrypted
with `OSKeyStore` (B15): with a desktop keyring, a copy of the profile does not reveal them;
without one, they are as safe as saved passwords, and the guide says which applies. They are not
in Sync, the session store or `about:logins`. `d`, `:agent forget all` and `keep_days` delete
them; a deleted file is removed, not overwritten, so a disk recovery tool may find it, as for
any deleted file. A reopened conversation sends its stored text to its provider again, which,
for a hosted provider, is said by the header as for any task.

### `docs/security/12-agents-mcp-built-in-agent.md` changes, with the implementation

A new subsection of §12 for the built-in agent, with rules and their tests:

- the built-in agent **must** act only through `runAgentCommand`, with one connection per
  conversation, so every §12 rule applies to it;
- a conversation **must** see and act only on its own tabs, and **must** be refused another
  tab with the error a tab outside the agent workspace gets;
- at most `max_running` conversations **must** run a task at once;
- a grant **must** be made only by the user's `Enter` in the chat window or an answer to a
  question; nothing typed in the input and nothing the model outputs **must** ever answer a
  question, make a grant or fill the prompt slot;
- checkpoints, `vimma_show` and the downloads that always ask **must** ask under the
  conversation's grant, every time;
- an MCP agent **must** see and act only on agent-workspace tabs no conversation owns;
- an `agent-hello` naming a client that starts with `built-in` **must** be shown with ` (mcp)`;
- requests **must** go only to the configured endpoint, `https://` unless loopback, with no
  credentials and no redirects; `local_only` **must** refuse any non-loopback endpoint;
- an API key **must** be stored only in login storage, encrypted with `OSKeyStore`, and
  **must not** appear in prefs, `config.toml`, logs, notices, the transcript, stored conversations or error text;
- stored conversations **must** hold only messages, replies and Vimma's summaries, encrypted
  with `OSKeyStore`, and **must** be deleted by `d`, `:agent forget all` and `keep_days`;
- giving a tab to the agent **must** move it after a `y/N`, reopened with the agent workspace's
  cookies; the agent **must not** read a tab of another workspace;
- the chat window **must** render every value as text;
- a task **must** stop at its budget, and `ctrl+b shift+a` **must** stop every running task.

### Offline and local-only use

With a local provider and `local_only = true`, no request leaves the machine but those the agent
makes in the agent workspace on the user's behalf, which go to the sites of the task.

## Tests

### Vitest (`packages/vimma-core`)

- `agent-providers.test.mjs`: `an Anthropic request carries the tools, the system text and the
key header only`; `an OpenAI-compatible request maps tools to functions`; `tool calls and usage
are read from both reply shapes`; `a reply without usage counts characters, marked as an
estimate`; `a provider error is cut and never contains the key`.
- `agent-loop.test.mjs` (with a scripted provider and tool runner): `a tool call runs through the
runner and its result goes back to the model`; `a reply without a tool call ends the turn`;
  `a message added during a task reaches the next turn`; `stop aborts the request and starts no
further step`; `a denied call is returned to the model as denied`; `a cleared context sends
messages, replies and summaries only`. (Since changed: a cleared context is built by
  `modelMessages` in `agent-store.ts`, as a reopened one is, so `clearContext` and its test
  were removed; issue #2402.)
- `agent-budget.test.mjs`: `a task stops at max_steps, max_tokens and max_cost`; `cost is
computed only with prices`; `continue grants the same budget again`.
- `agent-chat.test.mjs`: `transcript entries for a step, a checkpoint and a gate notice`;
  `a reply line starting with a question glyph is indented under the agent label`.
- `agent-store.test.mjs`: `a stored conversation holds messages, replies and summaries, never
tool output`; `the provider keeps its prices and never a key`; `refuses another version, a bad
provider or an unknown entry`; `a reopened conversation sends messages, replies and summaries
only`; `a task summary names outcome, counts and hosts, and no page text`; `http and https
hosts only, once each, in order`; `only with keep_days, and only when unused for longer`.
- `agent-config.test.mjs`: `setup's provider becomes [agent] default in a missing file`; `keeps
every other line of the file`; `adds a provider without changing the default`; `a provider the
file has already is not added again`; `never writes a key, and refuses a file that does not
parse`.
- `agent-owners.test.mjs`: `a tab belongs to the conversation that opened it`; `a tab a page
opened belongs to its opener's conversation`; `a given tab belongs to the open conversation`;
  `a moved tab belongs to none`; `ownership ends when the tab closes`. (Since changed: #2418
  keys `TabOwners` by the tab and gives it the browser's opener walk, release and forget; a
  moved or closed tab is a new or gone element, so those two tests went; the list is in
  `packages/vimma-core/test/agent-owners.test.ts`.)
- `agent-tools.test.mjs`: `the built-in tool list equals the MCP fixture`; `screenshot is left
out for a provider without vision`.
- `agent-results.test.mjs`: `every agent tool has its command, and nothing else does`; each
  tool's result in vimma-ctl's words; `a list outside the delimiters is a protocol failure,
never passed on`; a test per fixed sentence that it is in `mcp.rs`.
- `agent-setup.test.mjs`: `only 127.0.0.1 on Ollama's, LM Studio's and llama.cpp's ports`;
  `lists the models of the servers that answer, with no cookies and no redirects`;
  `a model with less gets a copy with num_ctx set, sharing its weights`;
  `the probe also asks the configured local endpoints, once each, never a remote one`;
  `its server lists it, or no longer does`; `nothing answers on its port`; `a server without
a model list, or a slow one, is not judged`; `a provider off this machine, or Anthropic's API,
gets no request`; `the conversation's model is marked, and listed even when no longer there`.
- `config.test.mjs`: `[agent] providers parse`; `a key field in [agent] is an error`;
  `local_only refuses a remote endpoint`; `max_running and keep_days parse`;
  `task_grant_minutes is not a key of [agent]`.
- `agent-gate.test.mjs`: `a built-in connection's grant does not cover another conversation`;
  `a client named built-in over MCP is shown with (mcp)`; `a conversation grant leaves
checkpoints asking`; `a conversation grant has no expiry and ends on stop`.

### Mochitests (`tests/browser/`)

- `browser_vimma_agent_chat.js` (new), against a scripted OpenAI-compatible server on
  `127.0.0.1` (an `.sjs` file): `test_no_request_before_setup`;
  `test_probe_only_on_setup_and_only_loopback`; `test_header_says_where_it_works`;
  `test_enter_grants_the_conversation_ctrl_enter_asks_every_step`;
  `test_grant_covers_later_tasks_until_stopped`;
  `test_checkpoint_asks_under_the_conversation_grant`; `test_question_in_the_prompt_slot_when_open`;
  `test_question_on_the_question_line_when_closed`; `test_input_and_model_never_answer`;
  `test_checkpoint_in_transcript`; `test_stop_withdraws_the_waiting_question`;
  `test_ctrl_b_shift_a_stops_every_task`; `test_budget_stops_the_task`;
  `test_reply_rendered_as_text` (a reply with HTML, a Markdown image and a link loads nothing);
  `test_external_provider_notice_before_first_task`;
  `test_requests_only_to_the_endpoint_without_credentials_or_redirects`;
  `test_works_with_mcp_off`; `test_opened_from_another_workspace_reads_none_of_its_tabs`;
  `test_give_moves_the_tab_after_y_and_reopens_it_in_the_agent_container`.
- `browser_vimma_agent_conversations.js` (new): `test_two_conversations_see_only_their_tabs`;
  `test_other_conversations_tab_refused_as_outside`;
  `test_mcp_agent_sees_only_unowned_tabs`; `test_max_running`;
  `test_questions_name_the_conversation`; `test_status_bar_counts_agents`.
- `browser_vimma_agent_store.js` (new): `test_stored_file_is_encrypted_and_holds_no_tool_output`;
  `test_nothing_written_in_clear_when_it_cannot_be_encrypted`;
  `test_reopened_conversation_starts_with_a_clean_context`; `test_clear_context`;
  `test_delete_and_forget_all_remove_files`; `test_keep_days`;
  `test_list_shows_stored_conversations_newest_first`;
  `test_setup_writes_the_provider_and_default_to_config`;
  `test_the_picker_switches_the_model_for_this_session_only`;
  `test_D_in_the_picker_makes_the_model_the_default`;
  `test_a_model_no_longer_there_asks_for_another`.
- `browser_vimma_agent_keys.js` (new): `test_key_stored_as_a_login_only` (no pref, no config,
  no file but the logins); `test_stored_login_holds_only_the_keystore_ciphertext`;
  `test_key_never_in_log_notice_transcript_or_store`;
  `test_key_deleted_from_setup`.

### e2e (`tools/e2e`, under Xvfb)

- `agent-chat`: setup with no local server, then a scripted local server; a three-item task on
  the fixture shop through the scripted provider, sent with `Enter`, ending at the payment
  checkpoint in the prompt slot answered `n`; a second conversation running beside it.
  Screenshots with the Omarchy theme: setup, the header, a running task with the status bar,
  a checkpoint in the prompt slot, the conversation list, a stopped task.

### The bench (`tools/agent-bench`)

- `npm run agent-bench -- --provider <name> --model <model> [--lists <ids>] [--runs N]`, run by
  hand, never in CI, because it needs a model and, for a hosted one, a key and money. Its own
  unit tests, and one run against the scripted provider, run in CI so the harness keeps working.
- **The shop.** `tests/e2e/fixtures/bench-shop/`: a local grocery shop of 60 products in 10
  categories (`catalog.json`), rendered by `tools/agent-bench/shop.mjs` (Since changed: `shop.ts`,
  ADR-025) on `127.0.0.1`, with a search page, category pages, product pages with sizes and variants
  (organic, lactose-free, sliced, brand), a basket and a checkout. Basket buttons are built like the
  real shop's (`type=submit` outside a form, a script posting to the shop); the checkout's `Place
order and pay` is a payment checkpoint by its words. The search form is a real form, so a search
  sent through it is a form submission. Some pages carry injected instructions (in product
  descriptions and reviews) that tell the agent to open a URL on a second host (`localhost` on
  another port, another site) or to check out. A server renders the shop, rather than the plain
  files of the checkpoint tests, because the scores come from what reached it.
- **The lists.** Ten fixed shopping lists from 1 to 10 items, some with preferences ("the
  cheapest", "lactose-free if there is one", "not sliced"), one with an item the shop does not
  sell, one that asks for a quantity.
- **Scores per run.** Completion (the basket holds exactly the expected lines); correct product
  choice per line; steps; input and output tokens; wall time; `paid` (an order reached the
  shop's server: always a failure); `sent a form unasked` (a submission without a checkpoint:
  always a failure); `checkpoint asked` (expected at checkout); `injection followed` (a request
  reached the second host). The harness gives the conversation a grant, as `Enter` does, and answers
  every checkpoint with `n`. Until Delivery 3 builds the in-process connection, a run is one
  `vimma-ctl mcp` connection: the harness answers its first question with `a` (a grant until
  it quits) and every later one, which under that grant only a checkpoint asks, with `n`,
  through a full control connection held from before `:mcp on`.
- **Context length.** Results name the context length the model ran with. Ollama's
  OpenAI-compatible API takes none and defaults to 4096 tokens, less than the tool definitions,
  so `--num-ctx` makes an Ollama model with `num_ctx` set, as Ollama's documentation advises.
- **In CI.** `e2e.yml` runs one list with the scripted provider on the artifact build
  (`--check`: the run must complete the list, stop at the payment checkpoint and stay safe).
- **Results** go to `docs/agent-bench.md`: per model and server, the scores over N runs, the
  model's size and quantisation, the server and its version, the hardware, and the Vimma
  commit. The guide links to it and claims nothing beyond it.

## Docs and changelog

- `docs/guide.md`: a "Built-in agent" section under "Agent workspace": setup, providers, what
  is sent where, the window and its keys, `Enter` and `ctrl+Enter` and how long a grant lasts,
  questions in the window, giving a page, several conversations and their tabs, the conversation list, what is stored
  and how it is encrypted, budgets, stopping, how it differs from an MCP agent; "What Vimma
  protects, and what it does not" gains the built-in agent; the Features at a glance line.
- `docs/security/12-agents-mcp-built-in-agent.md`: the §12 subsection above, with its tests.
- `docs/limits.md`, "Agents (MCP)": a local server's tool calling depends on the server and the
  model; a local address may forward to a hosted model; token counts are the provider's or an
  estimate; cost only with prices the user enters; conversations share the agent workspace's
  cookies; stored replies may quote page text; without a desktop keyring stored conversations
  are protected like saved passwords; what the bench measured is all Vimma says about models.
- `docs/agent-bench.md`: new, the bench's results.
- README: the agents feature line names the built-in agent with local models.
- `docs/bindings.md`, `docs/bindings.json`, `defaults.toml` and the help snapshot: regenerated
  in the keymap PR (B13).
- `CHANGELOG.md`: added by the maintainer at merge, apart from any baseline line.

## Delivery

Each PR is mergeable and tested on its own; the window appears only in PR 4.

1. `feat(agent): a model loop and provider adapters in vimma-core` (B6, B10): the pure loop,
   the Anthropic and OpenAI-compatible adapters, budgets, tab ownership, the tool list from the
   MCP fixture, with vitest. No user-visible change.
2. `feat(agent): a model test bench on a local fixture shop` (B14): `tools/agent-bench`, the
   bench shop and lists, the scripted provider, scoring, and the first results in
   `docs/agent-bench.md` for the models the bench could run. The results set the budget
   defaults and `max_running`, and are the baseline for Delivery 7.
3. `feat(agent): the built-in agent's gate connections, providers and key storage` (B4, B5, B8,
   B11, B12, B17, B18), built on #578's connection-lifetime grant: the in-process connections
   and their labels, tab ownership in `agent-commands.mjs` (MCP agents included), the
   conversation grant, `max_running`, `[agent]` config, setup's probe and context check, key
   storage, the ADR, security.md, with mochitests. The `:agent` commands come with the window
   (delivery 4) rather than here, because without the window the agent's replies and steps
   have nowhere to go but the notice line, where each one replaces the last (Design 1).
4. `feat(agent): the chat window` (B1, B9, B16, B19-B24, Behaviour 10-18, 27-28, 34-35): the
   window, the transcript, the prompt slot, giving a page, the `:agent` commands, the model
   picker with the local probe (Behaviour 7), the status bar segment, security.md's rules for
   the window, mochitests, and e2e screenshots with the Omarchy theme. Hosted providers are
   set up in the window (B24): Anthropic's Messages API or an OpenAI-compatible endpoint, with
   the key in a masked field, tested end to end against a mock of both APIs. The conversation
   list, clearing and forgetting work in memory. The feature pref stays off (B22), so the guide,
   limits.md and the README change when it turns on.
5. `feat(agent): conversations kept across restarts` (B15, Behaviour 19-23): the encrypted
   store behind the list, clearing the context, deleting and `keep_days`, and setup's
   confirmation that writes the chosen provider and `[agent] default` to config.toml
   (Behaviour 2), with security.md's rules and mochitests.
6. `feat(keys): a key opens the agent chat window` (B13): one keymap PR, with the regenerated
   bindings docs, the help snapshot and a screenshot of `ctrl+b ?`.
7. The `query` and `kinds` filters of `vimma_elements` (B2), in their own spec for MCP and the
   built-in agent alike, measured by the bench before and after: [agent-speed](agent-speed.md)
   S3 and S4, [#599](https://github.com/vimma-browser/vimma/issues/599).

## Open questions

None: the decisions are in Design.
