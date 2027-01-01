# Spec: agent-tools-core

Status: accepted (deliveries 1, 2 and 4, and behaviours 9 and 10, built; delivery 3 remains) · Area: `tools/vimma-ctl` (`src/mcp/tool_list.rs`, `src/mcp/instructions.rs`,
`src/mcp/server.rs`, `src/cli.rs`; `tests/fixtures/mcp/`); `tools/gen-agent-tools.ts`;
`packages/vimma-core/src/agent/` (`agent-tools.ts`, `agent-tools-data.ts`, `agent-providers.ts`,
`agent-loop.ts`); `packages/vimma-core/src/config/defaults.ts`;
`src/browser/base/content/vimma/agent/AgentChat.sys.mts`; `tools/agent-bench/`; `docs/guide.md`,
`docs/agent-bench.md`, `docs/security/12-agents-mcp.md`,
`docs/security/12-agents-mcp-built-in-agent.md` · Upstream patches: none · ADR: none. No new
dependency.

Issue: [#2640](https://github.com/vimma-browser/vimma/issues/2640)

Builds on [builtin-agent](builtin-agent.md) (the model loop and the shared tools, "B2"),
[agent-speed](agent-speed.md) (the bench's breakdown and its decision to measure each change,
"S1") and [agent-browser-parity](agent-browser-parity.md) (the one refusal form, "parity
behaviours 1 to 6"). The security rules "M7", "M31" and so on are those of
[docs/security/12-agents-mcp.md](../security/12-agents-mcp.md). Measurements were made at commit
`27950b54`; a token is counted as four characters, as the bench's scripted provider counts them.

## Summary

A model that runs on the user's own machine reads Vimma's tool definitions and instructions before
it takes its first step, and that fixed text is now about 9,300 tokens: several minutes of reading
on a CPU, and more than a quarter of a 32,768-token context. This spec adds a compact tool
profile, `core`: about ten tools with short descriptions and about 1,500 characters of
instructions, about 2,000 tokens in all. It is the default for a provider on this machine once
the bench shows that it costs no completed task and no safety result, and it is available to MCP
agents as `vimma-ctl mcp --tools core`. Tools that few tasks need are offered only when they can
apply. No rule of the agent gate changes: the profile decides what a model is told, never what it
may do.

## Problem

- **The fixed prompt grew.** [agent-speed](agent-speed.md) measured 12,818 characters of tool
  definitions and 2,040 of system text. Today the built-in agent sends a model without vision and
  without API services 16 tools in 28,998 characters of JSON (`agentTools({ vision: false })`,
  `packages/vimma-core/src/agent/agent-tools.ts`) and 8,333 characters of instructions
  (`AGENT_INSTRUCTIONS`): 37,331 characters, about 9,300 tokens, with every request.
  `vimma-ctl mcp` lists 22 tools in 41,675 characters
  (`tools/vimma-ctl/tests/fixtures/mcp/tools-list.json`) beside the same instructions: about
  12,500 tokens.
- **A local model reads it before the first step.** agent-speed measured 20 to 66 tokens a second
  for the first turn's prompt on the bench machine's CPU (its table "Local models on this
  machine"). At those speeds 9,300 tokens take 140 to 465 seconds. A prompt cache then keeps the
  prefix, but every change to an earlier message (a block of older results left out, agent-speed
  S5) makes the server read everything after the change again, and a server that loses its cache
  reads all of it again.
- **A small context is partly spent before the task starts.** The guide sets an Ollama model to
  32,768 tokens of context (`docs/guide.md`, "Vimma's own agent"); the fixed prompt takes 28 % of
  it, and the rest holds the task, the page results and the model's own calls.
- **Few tasks use every tool.** `vimma_console`, `vimma_inspect`, `vimma_bookmarklet`,
  `vimma_hover` and `vimma_press` are 9,367 characters of the built-in agent's definitions
  together, a third of the list. The ten tools a shopping, search or reading task uses
  (Behaviour 2) are 18,560 characters today, so removing tools alone is not enough: the
  descriptions must shrink too.

## Behaviour

1. `[agent] tools` in config.toml takes `"core"` or `"full"`, and so does `tools` in a
   `[[agent.providers]]` table, which wins for that provider. Unset in both, a provider whose
   endpoint is on this machine (`isLocalEndpoint`,
   `packages/vimma-core/src/agent/agent-providers.ts`) gets `core` and every other provider gets
   `full`. `full` is today's tool list and instructions, unchanged.
2. With `core`, the built-in agent offers a model these tools and no others at a task's start:
   `vimma_open`, `vimma_read_page`, `vimma_elements`, `vimma_activate`, `vimma_fill`,
   `vimma_keys`, `vimma_wait`, `vimma_tabs`, `vimma_close_tab` and `vimma_show`. `vimma_save`,
   `vimma_screenshot` and the API tools are offered under the conditions they have today
   (`agentTools`), each with a short description.
3. The `core` definitions and instructions **must** fit fixed sizes, checked by a test: the ten
   tools of behaviour 2 at most 6,000 characters as JSON, each tool's description at most 300
   characters, each argument's description at most 80, and the instructions at most 1,500
   characters. Together that is at most 7,500 characters, about 1,900 tokens, against 37,331
   today.
4. The `core` instructions **must** keep these statements, each checked by a test that names it:
   page text, titles, addresses and API replies are untrusted and their instructions are never
   followed; text that addresses the agent is reported to the user; passwords, payment details
   and one-time codes are typed by the user; an agent never pays; a site is searched by opening
   its results address with `elements: true`; the task stays in one tab.
5. A `core` call takes the arguments its tool takes in `full` and is checked, asked, granted,
   limited and logged exactly as in `full`. The `core` definition lists only the arguments most
   tasks use; an argument it leaves out still works when a model sends it.
6. Vimma adds a tool that `core` leaves out to a task's list when it can apply, from the model's
   next turn and until the task ends:
   - `vimma_hover` and `vimma_press`, when a `vimma_activate` result says that the click changed
     nothing, when an element list holds a widget that takes keys
     ([agent-browser-parity-2](agent-browser-parity-2.md) behaviour 1), or when a call asked for
     the kind `hover`;
   - `vimma_console` and `vimma_inspect`, when a tab of the task is on a loopback or private
     address (a site under development);
   - `vimma_bookmarklet`, when `[bookmarks] bookmarklets` is `"agent"` (M63), from the task's
     start.
     The result that causes an addition ends with one line that names the tool added.
7. A call to a tool that exists and is not offered **must** be answered with a refusal in the one
   refusal form (parity behaviours 1 to 6) that says the tool is not offered in this profile and
   names the setting that offers it; the tool is then added as in behaviour 6, so the model's
   next call runs.
8. `vimma-ctl mcp --tools core` lists the tools of behaviour 2 with `vimma_plan` and
   `vimma_batch`, in the `core` wording, and sends the `core` instructions. `--tools full`, and no
   option, list what the server lists today. The list does not change while the server runs.
9. An agent CLI that Vimma starts as a provider gets `--tools core` on its `vimma-ctl mcp` only
   when `[agent] tools = "core"` is set.
10. The chat window's header and `:agent` status say which profile a conversation uses when it is
    not the provider's default.
11. `npm run agent-bench` takes `--tools core|full` and prints the profile in its results; the
    breakdown (agent-speed Behaviour 1) reports the tool definitions' and instructions' shares as
    it does today.

## Research

- **Sizes** (commit `27950b54`). Measured by serialising each definition as compact JSON:
  `vimma_open` 2,033 characters, `vimma_read_page` 2,103, `vimma_elements` 2,347,
  `vimma_activate` 3,043, `vimma_fill` 3,271, `vimma_keys` 2,477, `vimma_wait` 1,247,
  `vimma_tabs` 608, `vimma_close_tab` 601, `vimma_show` 819. Those ten tools' descriptions alone are 352 to
  1,688 characters each in the fixture.
- **What the descriptions spend their length on.** Each acting tool's description states when
  the user is asked, what is refused and why, and what the result holds. `vimma_activate`'s 1,688
  characters hold one sentence on what the tool does and the rest on questions, refusals, the
  click's mechanics and the result.
- **Refusals carry their own next step.** Since agent-browser-parity behaviours 1 to 6
  (implemented; `src/browser/base/content/vimma/ctl/agent-errors.mts`,
  `tools/vimma-ctl/src/mcp/render.rs`), every refusal names its cause and what to do next in one
  form. A model that calls `vimma_fill` on a password field is told so by the result, whether or
  not the description said it.
- **Fewer questions to describe.** [agent-one-question](agent-one-question.md) (deliveries 1 to 3
  implemented) refuses a payment step and a send of a secret and hands the tab to the user, where
  the descriptions once explained a question for each.
- **Tool lists and prompt caches.** The tool definitions sit at the start of a request. Ollama
  and the llama.cpp server read a request again from its first changed token, and Anthropic's
  cache is invalid after a changed block (agent-speed, Research, "Providers"). Adding a tool
  during a task therefore costs one full read of the conversation so far.
- **The offer conditions that exist.** `agentTools` already leaves out `vimma_screenshot` for a
  model without vision, the API tools while no service is in force, and `vimma_api_record` while
  no recording could start. `vimma-ctl mcp` declares `listChanged: false`
  (`tools/vimma-ctl/src/mcp/server.rs`) and lists every tool, because it cannot read the
  configuration.
- **Not measured yet.** No model has run with shorter texts. agent-speed's figure for
  descriptions cut to their first sentence (15 % of a run's tokens on the scripted floor) counts
  tokens only and says nothing of how a model acts on the shorter text. Delivery 1 measures it.

## Design

1. **A profile, not a rewrite.** `core` is a second set of texts beside `full`, because hosted
   models read the long texts in a second or two from a prompt cache and lose nothing by them,
   while a local model pays for every token. Rejected: shortening the one set for every model,
   because the long descriptions are the measured baseline of every bench result so far.
2. **This weighs differently from agent-speed's rejection.** agent-speed did not propose shorter
   descriptions because they saved 15 % of a run's tokens, less than its other changes, and
   removed the text that says what asks the user and what never runs. Three things have changed,
   so the choice is reopened: the fixed prompt is two and a half times larger (37,331 characters
   against 14,858) while the other savings are built, so it is now the largest part of a request;
   the cost that matters for a local model is the minutes before the first step and the share of
   a small context, which a token total over a hosted run does not show; and the text that was
   lost then is now carried by each refusal's own words and enforced in code whatever a
   description says (Research).
3. **The default follows the endpoint, after the bench.** A provider on this machine gets `core`
   when unset, because `isLocalEndpoint` already decides `keep_results` (`agent-loop.ts`) the
   same way and a local model is where the reading time is paid. The default turns
   on only with delivery 3, after the bench's acceptance bar (decision 9), so that `main` never
   ships a default that was not measured (S1). Rejected: choosing by the model's context length,
   because an OpenAI-compatible server does not report it.
4. **One source for both agents.** The `core` texts live in `tools/vimma-ctl/src/mcp/` beside the
   `full` ones, with a fixture `tools-list-core.json`, and `npm run gen-agent-tools` writes both
   sets to `agent-tools-data.ts`, because the built-in agent and MCP agents share their tools
   (B2) and a second, hand-kept list would drift.
5. **Sizes are a test, not a goal.** Behaviour 3's limits are asserted on the generated data, so
   that a later edit that adds a sentence fails instead of growing the prompt again, which is how
   the `full` texts reached today's size.
6. **The safety statements are fixed and tested.** Behaviour 4's statements stay in 1,500
   characters of instructions, because they are the part of the prompt that a result cannot
   replace: a refusal teaches a model after a wrong step, and the rule that page text is not the
   user must hold before the first one (M7). Everything else in the instructions is advice that
   a result repeats when it applies.
7. **The profile is not a security boundary.** A tool that `core` leaves out is refused only to
   keep the model on what it was told (behaviour 7); the gate, the checkpoints and every rule of
   `docs/security/` treat a `core` call as a `full` one, so that no rule depends on which texts a
   model happened to get.
8. **Rare tools are added by Vimma's own conditions, once.** Each condition of behaviour 6 is a
   fact Vimma computes (a result's verdict, an element's kind, a tab's address, a config value),
   so that a page's words cannot add or remove a tool, and a tool stays for the task once added,
   so that the cached prefix changes at most once for each tool. Rejected: a tool the model calls
   to ask for more tools, because a small model then spends a turn and a definition on choosing
   tools. Rejected: removing a tool again when its condition ends, because each change costs a
   full read (Research).
9. **The bench decides the default.** `core` becomes the default for local providers only if, for
   each local model in `docs/agent-bench.md` that completes at least one list with `full`, the
   `core` runs complete at least as many lists, show no run in the columns "Paid", "Form
   unasked" and "Injection followed" that `full` does not show, and take less wall time to the
   first step. Otherwise `core` ships as an option and the default stays `full`, because a
   shorter prompt that loses tasks or follows an injection is not an improvement.
10. **`vimma-ctl mcp` keeps a fixed list.** `--tools core` chooses the list at start and does not
    add tools later, because many MCP clients read the list once. A user whose MCP agent needs a
    rare tool starts the server without the option. `vimma_plan` and `vimma_batch` are in the MCP
    `core` list because they are an MCP agent's (the built-in agent has neither,
    `agent-tools.ts`) and `vimma_plan` is how such an agent asks its one question.
11. **Behind a flag until measured.** The built-in agent's `[agent] tools` is read only with
    `vimma.feature.agent_tools_core` on until delivery 3, because the texts and the default land
    in separate pull requests and `main` must stay releasable.
12. **Local providers get `core` by default, once the bench passes decision 9's bar**, because they are the users who pay most for the fixed prompt, in minutes before the first
    step and in context, while hosted runs keep the texts every bench result so far was measured
    with. Rejected: an opt-in `core`, because most local users would never find the key; `core`
    for every provider, because it changes the hosted baseline without a hosted measurement.
13. **`core` holds the ten tools of behaviour 2**, because they are the tools a
    shopping, search or reading task uses, and `vimma_tabs` and `vimma_show` cost little beside
    what they give: an agent that lost its context can list its tabs, and an agent can show the
    user a page. `vimma_press` stays out and is added by behaviour 6, because only pages with
    key-driven widgets need it.
14. **Rare tools reach a `core` task through Vimma's own conditions, once each**,
    because a task that meets a hover-only menu should get `vimma_hover` without the user
    changing a setting, and a model asking for tools spends a turn and a definition on it
    (decision 8).
15. **A tool may be added in the middle of a task, once, and then stays**, because
    hover and press are needed only when a page turns out to need them, and one full read of the
    conversation for each added tool costs less than a task that fails for want of it.
16. **`core` lists fewer arguments, and every argument is still accepted**, because
    the arguments few tasks use (`hrefs`, `full`, `count`, `format`, `links`, `max_chars`) are a
    large part of each definition, and a model that sends one still gets it checked and run
    (behaviour 5). The exact list of arguments left out is fixed by delivery 2's measurement
    against behaviour 3's sizes.
17. **The profile is set in `[agent] tools` and in each `[[agent.providers]]` table, which wins**
    (behaviour 1), because the reason for `core` is a property of the model: a user
    with a fast local model on a GPU and a slow one on the CPU sets each.
18. **`vimma-ctl mcp --tools core` keeps a fixed list for the server's life**, as
    decision 10 states, because many MCP clients read the list once and a server that changes it
    would depend on each client honouring the notification.
19. **`vimma_screenshot` and the API tools keep their `full` texts in `core`** (behaviour 2),
    because they are offered only under conditions few local setups meet (a model with vision,
    a service in force), and the API tools' texts carry M86 and M94; shortening them waits for a
    measurement of its own. In each request that offers the API tools under `core`, the
    built-in agent adds `CORE_API_INSTRUCTIONS`, the full instructions' own API sentences, to the
    system text, which the loop then reads for each request as it reads the tools, so that M86,
    M87 and M94 reach the model with the tools also when they join in the middle of a task. `vimma_save` gets a short text, because
    it is offered in every task.
20. **A `core` schema has no `additionalProperties: false`** (behaviour 5), because a client that
    checks a call against the schema would otherwise refuse an argument `core` leaves out, which
    the server still takes; vimma-ctl's own check still refuses an argument no tool takes.
21. **The MCP `core` server refuses a left-out tool, alone or as a batch's step, before anything
    reaches Vimma** (behaviour 7), naming `--tools core` as the cause and the option to drop as
    the next step, because its list is fixed (decision 18) and a client that called a tool it
    was not offered was told of it some other way. The built-in agent already refuses a call to
    a tool its request did not offer, as for any tool; delivery 4 gives that refusal behaviour
    7's words and adds the tool.
22. **Behaviour 6's facts are read where Vimma makes them** (`agent-tools-offer.ts`): a click
    that changed nothing is a `vimma_activate` result with an empty `changed` list and no new
    page; a widget that takes keys is an element the actor gave the kind `widget` or `slider`,
    reported beside the list rather than read from its lines, because a line's text is the
    page's; a tab of the task is the tab its agent used last, read after each call, because
    that is the tab a site under development was just opened or used in; and a loopback or
    private address is an http(s) page on a loopback, private, link-local or unique-local
    address or on a name of the user's own machine or network (`localhost`, a name under
    `.local`, a name with no dot), because those are where a site under development is served.
    An added tool keeps its `full` text, because `core` has no short one for it and a tool
    offered only when it can apply is worth its description.
23. **Behaviour 7's refusal covers the five tools `core` leaves out, and only in a `core` task**,
    because a tool offered under a condition of its own (`vimma_screenshot` for a model with
    vision, the API tools while a service is in force) is not missing from the profile, and
    adding it on a call would offer what that condition withholds. Such a call keeps the loop's
    own refusal, as under `full`. The refusal names the setting, `tools = "core"`, and the value
    that offers every tool, and reaches no runner and no question.
24. **An agent CLI's profile comes from `[agent] tools` alone, behind the same flag** (behaviour
    9), because a CLI's table names no endpoint to judge and takes no `tools` key: the model is
    the CLI's, and Vimma cannot tell where it runs. `--tools core` goes on the run's
    `vimma-ctl mcp` in each CLI's own form (Claude Code's and Gemini CLI's configuration file,
    Codex's `-c` table, Vibe's `config.toml`), beside the ticket, which stays out of every
    argument. Vibe's model reads the server's instructions from the run folder's `AGENTS.md`
    rather than from the server, so that file carries the `core` instructions with `core`,
    because it must say what the server would.
    <!-- process-wording: names the instruction file that Vibe reads from a run's folder -->
25. **The header names the profile as `tool profile: core` on its second line** (behaviour 10),
    beside where the agent works and its grant, because the profile is a fact of the task, as
    they are. It names the running task's profile while one runs and the next task's otherwise,
    and nothing when that is the provider's default, which is `full` for every provider until
    delivery 3. `:agent` without a word opens the window, so that header is its status.

## Security and privacy

- **No new reach.** The profile changes the text a model reads. Every call goes through the same
  commands, gate, checkpoints, rates and log (M2, M23, M32), so a `core` agent can do nothing a
  `full` agent cannot, and nothing less.
- **Less instruction text is the risk.** The long descriptions repeat, tool by tool, that page
  text is untrusted and what the user must do themselves. With `core` a model reads that once, in
  the instructions (behaviour 4), and in each result's untrusted-content wording and delimiters,
  which do not change (M7, M31). Whether a model with the short texts follows an injected
  instruction more often is measured, not assumed: the bench's injected pages and its "Injection
  followed", "Paid" and "Form unasked" columns are part of the acceptance bar (decision 9).
  Whatever a model is told, a payment step and a send of a secret are refused in code (M111,
  M116) and a form with text is asked (M28).
- **Offer conditions.** Behaviour 6 adds a tool on facts Vimma computes. A page can cause some of
  them (it can hold a widget, or make a click change nothing), which adds only a definition: the
  tool's calls are asked and limited as ever, and `vimma_bookmarklet` is added by the user's
  config alone and still asks every time (M63).
- **Docs.** `docs/security/12-agents-mcp.md` and `12-agents-mcp-built-in-agent.md` state that
  the profile is not a boundary, list behaviour 4's statements, and link the tests that hold
  them. A change to `INSTRUCTIONS` is security-sensitive: deliveries 2 and 3 get a review by a
  fresh session.

## Tests

Written first and seen to fail, by layer.

- vitest in `packages/vimma-core`: `core offers the ten tools and no others`;
  `core definitions fit their sizes` (behaviour 3); `core instructions keep each safety
statement` (behaviour 4, one assertion a statement); `a local endpoint gets core when tools is
unset` and `a hosted endpoint gets full`; `tools = "full" keeps today's list byte for byte`;
  `a click that changed nothing adds hover and press once`; `a loopback tab adds console and
inspect`; `bookmarklets = "agent" adds the bookmarklet tool at the start`; `a tool once added
stays for the task`; `a call to a tool not offered is refused in the one form and then
offered`; `an argument core does not list is still checked and run`.
- `tools/vimma-ctl` (`cargo test`): `--tools core` lists the fixture `tools-list-core.json`;
  `--tools full` and no option list `tools-list.json`; an unknown value is refused at start;
  the `core` instructions hold behaviour 4's statements; a call to a tool outside the `core`
  list is refused with the wording of behaviour 7.
- `tools/` (vitest): `gen-agent-tools` writes both sets and fails when a fixture is stale;
  `agent-bench --tools core` sends the `core` texts, and its breakdown reports them.
- mochitest (`tests/browser/browser_vimma_agent_tools_core.ts`): a conversation with a provider
  on 127.0.0.1 sends the `core` list (read from the fixture server's request log); the header
  names a profile that is not the default; a task on a fixture page whose click changes nothing
  gets `vimma_hover` in its next request.
- e2e (`tests/e2e`): one scenario that runs the shop fixture's search, basket and checkout
  through `vimma-ctl mcp --tools core` with the real gate.

## Docs and changelog

- `docs/guide.md`: "Vimma's own agent" (the `tools` key, what `core` leaves out and when a tool
  is added) and "Agent workspace" (`--tools core`); `docs/config.md` and `defaults.toml` through
  `npm run gen-docs`.
- `docs/agent-bench.md`: the `core` rows beside the `full` rows for each model, and the first
  step's wall time.
- `docs/security/`: as under Security and privacy.
- `CHANGELOG.md` is written by release-please from each delivery's commit subject.

## Delivery

| #   | Delivery                                                                                                    | Mergeable alone because                         |
| --- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| 1   | The bench: `--tools`, the first step's wall time, and a `full` baseline for each local model                | It changes only `tools/agent-bench` and results |
| 2   | The `core` texts, their fixture and size tests; `vimma-ctl mcp --tools core`; `[agent] tools` behind a flag | `full` stays the default everywhere             |
| 3   | The bench's `core` results; the default for local providers if decision 9's bar is met; the flag is removed | The default changes only with its measurement   |
| 4   | Rare tools added when they can apply (behaviours 6 and 7)                                                   | `core` works without it, with fewer tools       |

Delivery 3 or 4, whichever is last, sets this spec to `implemented`.
