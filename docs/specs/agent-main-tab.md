# Spec: agent-main-tab

Status: implemented · Area: `packages/vimma-core/src/agent/` (`agent-owners.ts`,
`agent-results.ts`, `agent-tools-data.ts`), `packages/vimma-core/src/control/control.ts`;
`src/browser/base/content/vimma/ctl/` (`agent-tabs.mts`, `agent-page-commands.mts`,
`agent-commands.mts`); `tools/vimma-ctl/src/mcp/` (`args.rs`, `command.rs`, `types.rs`,
`render.rs`, `tool_list.rs`, `tool_list_core.rs`, `instructions.rs`, `instructions_core.rs`);
`docs/guide.md`, `docs/security/12-agents-mcp.md` · Upstream patches: none · ADR:
[ADR-019](../adr/019-agents-over-mcp.md) (unchanged). No new dependency.

Issue: [#2729](https://github.com/vimma-browser/vimma/issues/2729)

Changes the tab an open without `tab` uses, which [agent-one-question](agent-one-question.md)
behaviours 15 to 17 and decisions 15 and 17 define. That spec is implemented and keeps its text,
with a "Since changed" note on each of those items. The security rules "M6" and "M114" are those
of [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md).

## Summary

An agent works in one tab of the agent workspace, its main tab, and Vimma keeps it there: every
`vimma_open` without `tab` loads into the main tab instead of adding a tab. A second tab opens
only when the agent asks for one with `new_tab: true`, to see two pages at once, or when a page
opens one itself, and Vimma still closes a task's extra tabs when the task ends. A task of
Vimma's own agent goes on in the tab its conversation already has.

## Problem

Before this change, only an agent's first `vimma_open` without `tab` reused a tab, and only a
blank one (agent-one-question behaviour 15). Every later open without `tab` added a tab, and the
system text's "work in one tab" asked the model to pass the tab's id, which models often left
out. A task of Vimma's own agent kept the tab its last task used, but the next task's first open
still added a new tab beside it, so the user, watching the tab they had, saw nothing happen there
while a new tab appeared. A task that visited five pages left up to five tabs open until it
ended.

## Behaviour

1. **One main tab.** Each MCP session, and each task of a conversation of Vimma's own agent, has
   one main tab of the agent workspace. A `vimma_open` without `tab` and without `new_tab`
   **must** load into the main tab when it has one, as an open that names that tab does: in
   place, in the background, asked as a load into that tab and counted as a load, not as a new
   tab. Its result says `loaded into your main tab`.
2. **More tabs only when asked for.** `vimma_open` takes `new_tab: true`, which opens a new tab
   in the background beside the main tab; with the agent workspace's idle tab
   (agent-one-question behaviour 15) it loads there instead, since that adds no tab. `tab` and
   `new_tab` together are refused before anything is asked. A tab a page opens itself (a link
   with a target, `window.open`) is the session's tab as before.
3. **Which tab becomes the main tab.** The session's first open without `tab` takes the idle
   tab, else opens a new tab, and that tab is the main tab. A main tab that is closed, has left
   the agent workspace, is no longer the session's, or is handed to the user (behaviours 5 to 8
   of agent-one-question) is passed by: the next open without `tab` opens a new tab, which
   becomes the main tab. An open without `tab` sent while another open loads into the main tab
   opens a new tab, which does not become the main tab.
4. **A conversation's task starts in its tab.** When the user starts a task of Vimma's own agent
   while the window's selected tab is a tab of that conversation, that tab is the task's main
   tab. Started while the selected tab is the agent workspace's idle tab, the task's first open
   takes that tab (reopened in the conversation's container, as behaviour 15 of
   agent-one-question does). Otherwise the main tab is the tab the conversation's agent used
   last, when it still has one. A tab of another workspace, or a tab of the agent workspace
   that the conversation does not own, **must not** become the main tab: the task then uses the
   idle tab, or opens one new tab of the agent workspace.
5. **The result says where.** `agent-open`'s result carries `main: true` for a load into the
   main tab, never together with `idle` or `count`.
6. **The model is told.** The system text, `vimma-ctl mcp`'s instructions (full and core) and
   `vimma_open`'s description say that an open without `tab` loads into the main tab and that
   `new_tab: true` is only for two pages at once.
7. **Closing is unchanged.** Vimma closes a task's tabs when it ends, but the one its agent used
   last, a tab handed to the user and the tab the user is looking at (agent-one-question
   behaviour 17), and an MCP session's tabs when it ends. The instructions still tell the agent
   to close each extra tab once it is done with it.

## Research

- Before this change, `agent-open` (`ctl/agent-page-commands.mts`) loaded into a named tab, else
  into `idleTab()` (`ctl/agent-tabs.mts`) once, else called `gBrowser.addTab`. A conversation's
  next task re-keyed the tab used last to the new task (`startTask` in `ctl/agent-tabs.mts`), but
  no open went there unless the model named it.
- The system text and `vimma-ctl mcp`'s instructions said to pass the tab's id to each next
  `vimma_open`; the built-in agent's model got no list of tabs at the start of a task (the
  task's messages are the conversation's and the user's text, `agent/AgentChat.sys.mts`), so a
  first `vimma_open` without `tab` was its usual first step.
- A task's end already closes the task's tabs but the one used last (`taskEnded` in
  `ctl/agent-commands.mts`), and an MCP session's end closes its tabs after the reconnect window
  (`endSession`). Those closes are kept as they are.

## Design

1. **Vimma picks the tab, not the prompt.** The main tab is chosen by Vimma for each open
   without `tab`, because a sentence in the system text does not hold a model that leaves `tab`
   out, which is what models did; the instruction now describes what Vimma does instead of
   asking the model to do it. Rejected: telling the model the tab's id at the start of a task
   only, because the model may still leave it out, and an MCP agent has no task start.
2. **A load into the main tab is a load into a named tab.** It goes through the same lookup
   (`findAgentTab`), hand-off refusal, question, rate (`[mcp] load_per_minute`) and checks as an
   open that names the tab, so that it gives an agent nothing it could not do by naming its own
   tab. It does not count toward `[mcp] max_tabs`, since it adds no tab.
3. **Only the session's own tab is a main tab.** The main tab is a tab the session opened, the
   idle tab it started in, or, for a conversation, the conversation's own tab, because a tab the
   user opened in the agent workspace may hold a page they kept to read, which decision 15 of
   agent-one-question keeps from being replaced. A tab outside the agent workspace never is,
   because the agent never reaches one (M2).
4. **`new_tab` is explicit.** A second tab needs `new_tab: true`, so that more tabs follow from
   the agent saying it needs two pages at once, the one case the instructions allow. Rejected: a
   new tab whenever the main tab shows a page from another site, because a task that moves from
   a search engine to a shop is still one line of work.
5. **Two opens at once are two pages at once.** An open sent while another loads into the main
   tab opens a new tab, because loading one over the other would lose a page the agent asked
   for in the same turn, and Vimma cannot tell which it needs. The main tab is marked before the
   open's first wait, so that the second open sees the mark.
6. **A handed or closed main tab is replaced.** The next open without `tab` opens a new tab that
   becomes the main tab, because a tab handed to the user is theirs until the hand-off ends, and
   a refusal there would stop a task that can go on elsewhere.
7. **A conversation's task starts where the user is.** A conversation's own tab selected when
   the user starts the task is its main tab, because the user who looks at that tab expects the
   task there; the agent workspace's idle tab selected is taken by the first open, as before;
   else the tab the conversation used last, because a follow-up task most often needs the last
   page (agent-one-question decision 17). The selected tab is the one of the normal window used
   last, where the chat's Enter was pressed.
8. **The result names the main tab.** `loaded into your main tab` tells the model where the page
   went without a new instruction, so that a model that expected a new tab learns otherwise from
   the result it reads next.

## Security and privacy

The change gives an agent no tab, page, history entry or cookie it could not already reach: a
load into the main tab is the load an agent could ask for by naming its own tab, with the same
checks (Design 2), and the main tab is only ever a tab the session or conversation already owns
in the agent workspace (Design 3). A tab handed to the user is never loaded over (Design 6). A
tab of another workspace, a private window or the user's own tabs in the agent workspace never
becomes a main tab. `new_tab` opens a tab exactly as an open without `tab` did before, under
`[mcp] max_tabs` and `[mcp] open_per_minute`. M6 and M114 say so.

## Tests

- vitest, `packages/vimma-core/test/agent-main-tab.test.ts`: `a named tab first, then the main
tab, then the idle tab, then a new tab`; `new_tab passes the main tab by, but still takes the
idle tab, which adds none`; `is kept by key, and the first one set stays until replaced`;
  `a session's end forgets its main tab, and every task's of a conversation`; `new_tab is a
boolean, and never comes with tab`; `the handler gets new_tab as checked, and only when true`;
  `a result says it loaded into the main tab, never with idle or count`; `the model reads that
the open used its main tab`; `both profiles' vimma_open take new_tab`; `the instructions say
every open goes to the main tab, and when to pass new_tab`.
- mochitest, `tests/browser/browser_vimma_agent_main_tab.ts`:
  `test_an_mcp_agent_loads_every_page_into_its_main_tab`;
  `test_the_first_open_takes_the_idle_tab_as_the_main_tab`;
  `test_a_closed_or_handed_main_tab_is_replaced_by_a_new_one`;
  `test_two_opens_at_once_are_two_tabs`;
  `test_a_conversation_works_in_one_tab_across_its_tasks`;
  `test_a_task_started_from_the_users_own_tab_never_uses_it`;
  `test_a_task_started_from_an_idle_agent_tab_works_there`.
- Rust, `tools/vimma-ctl`: `the_open_tools_tab_says_to_load_into_the_tab_in_use`,
  `core_says_to_work_in_one_tab`, the result texts in `render.rs`, and the tool list fixtures.

## Docs and changelog

`docs/guide.md` says that an agent works in one tab of the agent workspace. Changelog:
`feat(agent): an agent works in one main tab, and opens another only for two pages at once`.

## Delivery

One pull request: the core checks and texts, the browser's choice of tab, `vimma-ctl mcp`'s
argument and texts, the tests and the docs.

## Open questions

1. **A page the user opened in the agent workspace, selected when a task starts.** The task
   does not use it (Design 3): it starts in the conversation's tab, the idle tab or a new tab.
   Options: (a) keep it so, and the user gives the tab with `P` (`:agent give`) when the task is
   about that page; (b) take it as the main tab of Vimma's own agent, reopened in the
   conversation's container as `P` does, which drops its history and logins; (c) ask the user
   at the task's start. Recommendation: (a), because loading over a page the user kept to read
   is what agent-one-question decision 15 rejected, and `P` already does (b) when asked.
