# Spec: agent-help

Status: accepted (delivery 3 of 6 built: the index, the search and `tools/sync-docs.ts`;
`about:vimma-guide`, `:help <words>`, `:guide` and the tutorial's links; the agent command
`agent-help`, `[agent] help`, `vimma_help` in a conversation of Vimma's own agent, the guide's
answer in the first turn of every provider of the chat window, and the step and source lines; all
behind `vimma.feature.agent_help`) ·
Area: `packages/vimma-core/src/` (a new `system/guide-index.ts`, `system/guide-search.ts`,
`system/guide-page.ts` and `system/guide-help.ts`; `agent/agent.ts`, `agent/agent-tools.ts`,
`agent/agent-tools-offer.ts`, `agent/agent-chat.ts`, `agent/agent-chat-links.ts`,
`agent/agent-cli.ts`; `control/control.ts`; `config/defaults.ts`; `config/apis-file.ts`;
`keys/cmdline.ts`; `system/tutor.ts`); `src/browser/base/content/vimma/` (a new
`services/GuideDocs.sys.mts`, `host/guide-ops.mts`, `about/guide.mts` and `about/guide.html`;
`about/about-pages.sys.mts`; `host/window-state.mts` and `host/runners.mts`;
`ctl/agent-commands.mts` and the API commands beside it; `host/AgentGate.sys.mts`;
`agent/AgentChat.sys.mts`; `tutor/tutor.mts`; `jar.mn`); `tools/vimma-ctl/src/mcp/` (the flag, the
tool and its result); a new `tools/sync-docs.ts`; `tools/agent-bench/`; a new
`docs/apis/vimma-issues.json`; `docs/guide.md`, `docs/security/12-agents-mcp.md`,
`docs/security/12-agents-mcp-built-in-agent.md`, `docs/limits.md` · Upstream patches: none · ADR:
none. No new dependency.

Issue: [#2780](https://github.com/vimma-browser/vimma/issues/2780)

Builds on [builtin-agent](builtin-agent.md) (the chat window, the model loop and the conversation
grant, "B18"), [agent-chat-v2](agent-chat-v2.md) (the lines Vimma writes in a transcript, and `gx`
on a reply's links, "V19"), [agent-tools-core](agent-tools-core.md) (the `core` tool profile, its
size limits, the tools Vimma adds on its own conditions and `vimma-ctl mcp --tools`),
[builtin-agent-cli](builtin-agent-cli.md) (an agent CLI
in the chat window), [agent-apis](agent-apis.md) (a service file, `vimma_api_find` and
`vimma_api_call`) and [tutor](tutor.md) (the tutorial's link to the guide). The security rules
"M7", "M42" and so on are those of [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md)
and [12-agents-mcp-built-in-agent.md](../security/12-agents-mcp-built-in-agent.md). Vimma's code
and documents were read and measured at commit `47c289b7`; a token is counted as four characters,
as agent-tools-core counts them, unless a model's own count is given.

## Summary

Vimma answers questions about itself from its own documentation. Each build carries the guide it
was built with, and `:help <words>` opens the matching section in a page of the browser, with no
model and no network. An agent can be given the same search as one tool, `vimma_help`, which
returns the matching section together with the keys and settings in force in this profile. The
tool is off until the user sets `[agent] help = true`, and its definition then joins a
conversation only when the user's own message names Vimma, so a task about anything else carries
nothing of it. The call needs no grant, because it only answers from the build's documentation.
Problems that became known after a build was made are not in the build: while `[agent] help` is
on, a built-in service lets an agent read them from Vimma's issue tracker through the API tools
it already has, with read operations only. The guide is 10,123 lines; finding one answer in it
should not take reading it.

## Problem

- **The guide is too long to search by eye.** `docs/guide.md` is 10,123 lines and 775,375 bytes,
  under 183 headings. Its section "Agent workspace" alone is 4,157 lines (lines 3210 to 7366),
  nested under "Workspaces".
- **Nothing in the browser searches it.** `:help` takes no argument and shows the key list
  (`cmd("help", "none", "help.show", …)`, `packages/vimma-core/src/keys/cmdline.ts`). The key list
  and the command line's completion describe each key and command in one line; neither explains
  how a feature works.
- **The guide a user reaches is not their build's.** The tutorial links to
  `https://github.com/vimma-browser/vimma/blob/main/docs/guide.md` (`GUIDE_URL`,
  `packages/vimma-core/src/system/tutor.ts`), the guide of the development branch, which describes
  changes no release has yet, and which needs the network.
- **An agent can answer only by browsing.** It can open the guide's web page in the agent
  workspace and read it with section and find reads, which takes several model turns, the
  network and the page tools' fixed prompt, for text that is already Vimma's own, and it reads
  the guide of another version.
- **The guide shows default keys.** A user who remapped a key reads a key that does nothing. The
  running browser knows the keys in force (`bindingsJson(keymap)`,
  `packages/vimma-core/src/ui/help.ts`); the guide's page cannot.
- **A build cannot know what was found after it.** A problem reported last week, and the release
  that fixes it, are in the issue tracker and the release notes, not in the guide the build
  carries.

## Behaviour

### What a build carries

1. A build carries `docs/guide.md` and `docs/limits.md` as they were at the commit it was built
   from, and an index of their headings. Nothing of them is read at startup: the files load on the
   first `:help <words>`, `:guide` or `vimma_help` call of a session.
2. Each heading is a section with a number, its title, the titles above it ("Workspaces › Agent
   workspace › Reading a page"), its file, and its anchor, which is the anchor GitHub gives the
   heading. Two headings of one file **must not** share an anchor; the build fails when they do.

### Without a model

3. `:help` with no word shows the key list, as today.
4. `:help <words>` and `:guide <words>` open the section that matches the words best, in
   `about:vimma-guide#<anchor>`, in the active workspace. While the words are typed, the command
   line's completion lists up to ten matching sections, best first, each with the titles above it;
   `Tab` and `Enter` choose one as for any completion. No request is made and no model is asked.
5. `:guide` with no word opens the guide's contents: every heading as a link, indented by level.
6. With no match, the command line says `no section of the guide matches <words>` and opens
   nothing.
7. `about:vimma-guide` draws one section with its subsections, the titles above it, and links to
   the section before and after. The keys of a page (scrolling, hints, find, copy mode) work on it
   as on `about:vimma-whatsnew`. A link to another section opens that section in the page; a link
   to a document the build does not carry opens that document on GitHub at the build's release
   tag, and is the only request the page can cause.
8. The page **must not** open in the agent workspace: run there, the commands open it in the
   workspace that was active before, as `:tutor` does (tutor decision 18).
9. The tutorial's two links to the guide open `about:vimma-guide`.
10. Behaviours 3 to 9 depend on no setting of behaviours 11 to 13 and on no provider: they work
    with agents off, with no provider configured and with no network.

### Turning the tool on

11. `[agent] help` in `config.toml` is `false` unless the user sets it. While it is `false`, no
    conversation of the chat window is offered `vimma_help`, no request to a provider holds
    anything of this feature, and an `agent-help` command from any agent is refused in the one
    refusal form, which names the setting.
12. With `[agent] help = true`, Vimma adds `vimma_help` to a conversation of the chat window when
    a message that the user types there holds a word that begins with `vimma`, in any letter
    case ("Vimma", "vimma's", "Vimmassa"). The tool is in the conversation's tool list from that
    message's first request until the conversation ends, in both tool profiles. Before such a
    message, no request of the conversation holds anything of this feature. Only the text that
    the user typed is tested: a page the user gave, a tool's result and a model's reply **must
    not** add the tool. An agent CLI that Vimma starts for the chat window gets behaviour 13's
    flag on the server Vimma starts for each run from that message on, and on no earlier run.
    (Since changed: an agent CLI of the chat window gets the guide's answer in its first turn
    instead, behaviour 30, and no flag, because a try of delivery 3 with an agent CLI took many
    steps and a question for a page of Vimma's site; the tool stays for Vimma's own agent with a
    model provider, to read on past the first section.)
13. `vimma-ctl mcp --help-tool` lists `vimma_help` after the other tools, in the profile that
    `--tools` names. Without the flag, the tool list and the instructions **must** be the same
    bytes as before this feature. The flag decides only what that agent's list holds: the
    browser answers the tool's calls only while `[agent] help = true` (behaviour 11).
14. The chat window's setup says that `:help <words>` searches the guide without a model, that
    with `[agent] help` a question that names Vimma is answered from the guide, and that known
    problems are then read from Vimma's issue tracker on GitHub.

### What the tool returns

15. `vimma_help` takes `about` (words, at most 200 characters), or `section` (a number from an
    earlier result), and `offset` to read on.
16. A call with `about` returns, in this order: the best matching section's text, at most 6,000
    characters, with a line that names the offset to read on from when it was cut; up to eight
    matching keys, each with its action's description and the keys bound to it in this profile; up
    to five matching settings, each with its description, its default and, where behaviour 18
    allows, its value in this profile; and the numbers and titles of up to five other matching
    sections. A call with `section` returns that section's text alone.
17. The key rows come from the keymap in force, so a remapped or unbound key is reported as it is.
    When a section's text is returned and the profile's keymap differs from the defaults, the
    result says in one line that the guide shows the default keys.
18. A setting's value in this profile is given only when the setting is a boolean, a number or
    one of a fixed set of words. A value the user typed freely (a name, an address, a path, a
    command, a list or a table) **must not** appear in a result.
19. A result holds only text of the build and the rows of behaviours 16 to 18. It **must not**
    hold a page's text, an API reply or anything fetched, and a call makes no request.
20. A call that matches nothing answers with a refusal in the one refusal form: nothing in the
    guide matches, try other words, and the titles of the guide's top-level sections.
21. `vimma_help`'s definition **must** fit a fixed size, checked by a test: its description at
    most 300 characters and each argument's description at most 80, in both profiles.

### Beside the gate

22. A `vimma_help` call is the agent command `agent-help`. It **must not** ask a question, it needs
    no grant and it makes none, for Vimma's own agent and for an MCP agent alike: a call before an
    agent's first grant, and a call in a task sent with `ctrl+Enter`, which asks every other step,
    run at once. It is the only tool whose every call runs without a grant; every other call of the
    same agent is asked and granted as before. Vimma's own agent can call it with MCP off, as it can
    every tool; an MCP agent has a connection only while MCP is on, so `:mcp off` ends its calls
    with its connection.
23. The command takes no tab and needs no agent tab to exist. It is limited to 30 calls a minute
    for each agent, and a call over the limit is refused in the one refusal form. `:mcp log`
    lists each call with its words or its section's title, marked as run without a grant.

### In the chat window

24. The transcript shows each call as a step line that Vimma writes: `guide: <section title>`.
    After the task's reply Vimma writes one line that lists the sections the task read. `gx` on
    the reply labels these sections with the reply's links, and choosing one opens
    `about:vimma-guide#<anchor>` in the workspace the chat window was opened from, without the
    full-address confirmation a reply's own link gets. (Since changed: the line reads
    `in the guide, gx opens it: <titles>`, and a section the first turn brought (behaviour 30)
    is listed as a call's is, so that the right section is one key away whatever the model
    wrote.)
25. With a model on this machine, a question is answered from the guide with no request leaving
    the machine; a read of known problems (behaviour 27) is a request to GitHub with any
    provider. With a hosted provider or an agent CLI, the question and the tool results go to
    that provider like any tool result.

### Known problems

26. A build carries `docs/apis/vimma-issues.json`, an OpenAPI 3.1 description of five read
    operations of GitHub's REST API, each a `GET` that needs no token: the issues of
    `vimma-browser/vimma` as a list and one by number, GitHub's issue search, and Vimma's latest
    release and a release by tag.
27. While `[agent] help` and `[agent] help_issues` are both `true`, that description is the
    service `vimma-issues`, in force without `:api add` and without a question. The second
    setting is `true` unless the user sets it, and has no effect while `[agent] help` is
    `false`. `:api` lists the service as `built in`. In a conversation of Vimma's own agent the
    service is in force from the message that adds `vimma_help` (behaviour 12), and the API
    tools join the tool list with it when no other service had brought them; for an MCP agent
    it is in force while the two settings are. A service file of the user's named
    `vimma-issues` takes its place, under the rules of every service file.
28. The built-in service **must** send only `GET` requests, only to `https://api.github.com`,
    with no token, cookie or header of the user's. Its description is read from the build and
    is never downloaded. The `:api` commands that change a service, and an agent's proposal,
    **must not** change it: each refuses and names `[agent] help_issues`. A call to it is a
    `vimma_api_call` like any other: it goes through the gate, under the agent's grant or asked,
    is limited as a read of a kept service, is listed in the transcript and in `:mcp log`, and
    its reply comes inside the untrusted-content delimiters. `vimma_help` **must not** call the
    service, and its results **must not** hold a reply of it.

### Text

29. Every string this feature adds to Vimma's own interface (the page's headings and links, the
    command descriptions, the messages, the step and source lines, the tool's description)
    **must not** name another program, by the rule and the check for Vimma's own text
    (`tools/test/in-app-names.test.ts`). The guide's own text is shown as written.

### The first turn

(Since changed: added after the maintainer's try of delivery 3, decision 29.)

30. While the flag and `[agent] help` are on, a message that the user types in the chat window
    and that names Vimma (behaviour 12's test) starts its task with the guide's answer to it:
    Vimma searches the guide with the message's text before the task's first request, with no
    tool call, no question and no grant, and the first turn holds that answer (behaviour 15's
    result) between two marker lines that carry a nonce made for the message, then a short
    instruction, then the message as typed (for an agent CLI, the answer comes before the line that
    opens the user's new message). The instruction asks for an answer of 2 to 4
    sentences that starts with the key, command or `config.toml` line the guide gives, with no
    page opened and no web search, and, when the guide does not cover the question, for a reply
    that says so and names the closest section. This holds for every provider of the chat
    window, an agent CLI first among them. The text between the markers loses the nonce and the
    line that opens the user's message, so it can neither end its block early nor stand in for
    the message; no page's text is ever in it. The transcript shows the message as typed, a
    step line `guide: <section title>`, and the section on the task's source line (behaviour
    24). The conversation keeps the message as typed: no later request or run is given
    the answer again. A message that does not name Vimma, or one sent with the feature or the
    setting off, starts its task as before.

## Research

### The documents

- **Sizes.** `docs/guide.md`: 775,375 bytes, about 194,000 tokens, 10,123 lines, 183 headings (1
  of level 1, 26 of level 2, 52 of level 3, 63 of level 4, 41 of level 5). The text directly
  under a heading has a median of 2,993 characters and a 90th percentile of 7,961; seven headings
  hold more than 12,000 ("Keys" 40,325, "The command line" 24,032, "Using an agent CLI in the chat
  window" 20,104, "Updates" 15,362, "Bookmarks" 15,298, "Bookmarks in a file" 14,096, "Features at
  a glance" 13,190). All 183 headings together are 4,841 characters, and 9,621 when each is
  numbered and carries the titles above it. `docs/limits.md` is 49,361 bytes under 14 headings.
- **What the guide is written in.** Headings, paragraphs, lists, code blocks and tables (651
  table lines); no image. `parseMarkdown` (`packages/vimma-core/src/agent/agent-markdown.ts`)
  already parses these block and inline kinds for the chat window's replies.
- **Keys and settings are functions of the running code.** `bindingsJson(keymap)` and
  `searchBindings` (`packages/vimma-core/src/ui/help.ts`) build and search the key table for any
  keymap; `configTables()` (`packages/vimma-core/src/config/defaults.ts`) holds each setting's
  description and default. `docs/bindings.json` (89,699 bytes), `docs/bindings.md` (77,466) and
  `docs/config.md` (30,733) are written from them by `npm run gen-docs`, for the default keymap.
- **About pages.** `about:vimma-whatsnew` is registered at runtime with no upstream patch, loads a
  `chrome://` document in the parent process, and carries text from the build
  (`src/browser/base/content/vimma/about/AboutWhatsNew.sys.mts`).
- **Links to the guide.** In Vimma's code, one: `GUIDE_URL`, used twice by the tutorial
  (`src/browser/base/content/vimma/tutor/tutor.mts`), with no anchor. Inside the guide, 527 links
  point at its own anchors. Other documents of the repository hold 69 links of the form
  `guide.md#…`, and specs three.
- **vimma.dev.** The site's documentation pages are cut from a synced copy of `guide.md` by
  heading (`scripts/docs-pages.ts` in `vimma-browser/vimma-site`, read on its `main`); a heading
  it names that is missing upstream fails the site's build. The site syncs the guide of the
  latest release. It is served as static files; its script runs first only for the paths
  `wrangler.jsonc` lists (Firefox's help links and retired pages), so the site answers no query.
- **The guide names other programs.** It names Vim on 63 lines and tmux on 29, since user
  documentation frames the keys as Vim- and tmux-style.

### The fixed prompt

- Vimma's own agent sends, as JSON text, 48,054 characters of tool definitions and 9,652 of
  instructions in the `full` profile, and 9,074 and 1,491 in `core` (`AGENT_TOOL_LIST`,
  `AGENT_CORE_TOOL_LIST`, `AGENT_INSTRUCTIONS`, `AGENT_CORE_INSTRUCTIONS`,
  `packages/vimma-core/src/agent/agent-tools-data.ts`). agent-tools-core limits the `core`
  instructions to 1,500 characters, so nine are free.
- The three API tools are 3,971 characters, and `core` adds 997 characters of API sentences with
  them (`AGENT_CORE_API_INSTRUCTIONS`). Vimma's own agent is offered them only while a service
  is in force or a recording waits (`agentTools`, `packages/vimma-core/src/agent/agent-tools.ts`);
  an MCP agent's list always holds them.
- `vimma-ctl mcp` cannot read `config.toml`, so its list does not follow a setting; it takes
  `--tools core|full` (`tools/vimma-ctl/src/mcp/tool_list_core.rs`). Vimma starts an agent CLI's
  server itself, with the arguments `["mcp"]` (`packages/vimma-core/src/agent/agent-cli.ts`).
- Every tool of Vimma's own agent goes through the gate: `runTool`
  (`src/browser/base/content/vimma/agent/AgentChat.sys.mts`) maps each call to an agent command
  and runs it with `runAgentCommand` on the conversation's connection.
- Three agent commands ask nothing and need no grant today: `agent-hello`, `agent-ping` and
  `agent-cancel`, and an agent's stop of the recording it asked for (M1). None of them returns
  text of the build or of the profile.
- A task that the user sends with `Enter` in the chat window has the conversation's grant; one
  sent with `ctrl+Enter` asks every step (builtin-agent, decision 18).
- A task of an agent CLI in the chat window is one run of the CLI, and Vimma writes the server's
  arguments for each run (builtin-agent-cli, behaviour 7).
- agent-tools-core adds a tool to a running task only on a fact that Vimma computes, and keeps
  it once added, because a changed tool list costs one full read of the conversation so far
  (its behaviour 6, its decision 8 and its Research, "Tool lists and prompt caches").
- The guide sets an Ollama model to 32,768 tokens of context ("Vimma's own agent"). The whole
  guide is about six times that.

### A service file as the agent's way to the documentation

The API tools already let any agent read a service the user has set up: a service file names an
OpenAPI description and the one `https` address requests go to. A documentation service was
evaluated first, because it would need no new tool and no code in the browser: vimma.dev would
publish the heading index and each section as JSON files with a description of them, and the
user would add it with `:api add`.

| For one answer         | A documentation service on vimma.dev                               | `vimma_help` over the build's guide         |
| ---------------------- | ------------------------------------------------------------------ | ------------------------------------------- |
| Calls                  | 3: find the operation, read the index, read the section            | 1                                           |
| Result text            | the found operations, 4,841 to 9,621 for the index, then a section | a section of at most 6,000, and the rows    |
| New fixed prompt       | none for an MCP agent; 4,968 for Vimma's own agent on `core`       | at most 300 and the arguments, only when on |
| Network                | every call                                                         | none                                        |
| Version                | the latest release's guide                                         | the running build's guide                   |
| Keys and settings      | the defaults                                                       | those in force in this profile              |
| Search                 | none: the model picks from the heading list                        | a word search over sections                 |
| How the text is marked | as untrusted content, like every API reply                         | as the build's own text                     |
| Code                   | none in Vimma; the files and their description in the site         | the index, the search, one agent command    |

- **What it cannot do.** `base` must be an `https` address that is not local (`checkBase`,
  `packages/vimma-core/src/config/apis-file.ts`), so a service cannot read the build's own files:
  it needs the network, and it serves the guide of whichever release the site holds. The site
  answers no query, so a search would need a new server route that receives users' questions.
  The keys and settings in force are in the profile, which no service reads. `:help <words>`
  needs none of the agent tools and cannot use it.
- **What it costs a local model.** Each call is a model turn that sends the fixed prompt again.
  `qwen2.5:3b` (Ollama, Q4_K_M, on an AMD Ryzen AI 7 PRO 350) counts the heading list with the
  titles above each heading as 2,432 tokens and a median section as 675. Given one section of
  4,257 characters and the question "how do I rename a workspace?", it read 1,125 tokens and
  answered with the right command in 3.7 seconds, 2.3 of them reading the prompt. The same
  answer through three calls reads the fixed prompt three times and the heading list once.
- **What it does well.** A service reaches what no build holds: text that changed after the
  build was made. GitHub publishes a description of its API, and its issue and release
  operations need no token for a public repository, within 60 requests an hour and 10 searches
  a minute for one address (`https://api.github.com/rate_limit`, read without a token on
  1 January 2027). GitHub's full description is 14.55 MB with 1,288 operations
  (agent-apis, "Published descriptions"), of which a task about Vimma's issues needs five.
- **Today's way.** An agent can already open a documentation page of vimma.dev and read it by
  outline and section, in two calls. A documentation service would save one read of a page's
  outline over that and add the site's work; it has the same limits of network, version and
  defaults.

### The search

A first, untuned version of decision 3's scoring was run over the 197 sections of the two
documents with 25 trial questions. Each search took less than a millisecond once the sections'
words were split. The expected section was among the first three for 18 questions by a strict
check of the title, and several of the other seven found the right section under a title the
check did not expect ("Text size" for "zoom", "Every key is yours" for "change the prefix key").
Delivery 1's fixture replaces this trial and is the measure: 62 questions, each with its
section among the first three, with decision 3's refinements. A second fixture of 14
questions, written after the scoring was settled, several in words that no heading of their
section holds, is never used to tune it: 7 find their section among the first three, and a
test keeps that floor.

### A general documentation system

A design for a general, locally hosted documentation system was read as input: many products,
each with an index of its documentation, source code, settings, tests and issue history; a
local model with embeddings, a vector store and a reranker; a page, a command-line tool and an
HTTP server over one backend; and an optional central repository of users' anonymised
questions. AnythingLLM (MIT, its README read on 1 January 2027) is an application of that kind:
its own server, embedding model and vector database, with usage telemetry that is on until
turned off.

- **What fits Vimma, and is in this spec.** Answers that name their source (behaviour 24). A
  lookup of settings and keys that is computed and not generated (`configTables()`,
  `searchBindings`). Answers for the exact version that is running, offline, on a machine with
  no GPU and with no model at all (`:help <words>`). A set of benchmark questions that a test
  holds (Tests). A page in the browser and a way in for command-line agents (behaviour 13).
- **What does not, in this version.** Source code as a source, because the guide and the tables
  generated from the code are the reviewed description of it, and an index of the code would be
  several times their size. Issue history carried in the build, because it is written by
  anyone, grows stale with the build and is read fresher where it lives (behaviour 27). An
  embedding model, a vector store and a reranker, because each is a new dependency and a second
  model (decision 3). A central repository of questions, because it sends what users ask off
  their machine and needs a server, consent and moderation that Vimma does not have. A
  fine-tuned model, because its answers cannot be traced to a section. Several products and an
  HTTP server, because Vimma documents one program and its only local endpoint is the control
  socket. Nothing stops a user from pointing such an application at the public guide.

### Not checked

How much the guide adds to the installed size after the package's compression (delivery 1
measures it). Whether a local model of the bench's set picks `vimma_help` and answers from it in
a real task, and what the API tools beside it cost a model on the `core` profile (delivery 6).
Whether the API index keeps every operation of `docs/apis/vimma-issues.json` as written
(delivery 5 tries it in a build). How often a question about Vimma is typed without its name
(decision 21): no record of users' questions exists to count it from.

## Design

Data flow: `tools/sync-docs.ts` copies the two documents and writes the heading index into the
git-ignored `src/browser/base/content/vimma/docs/`, which `jar.mn` packages.
`services/GuideDocs.sys.mts` loads them on first use and answers two questions with core's pure
functions: the sections that match some words, and a section's text. The about page, the command
line's completion and the agent command `agent-help` all ask it. `agent-help` is answered before the
gate's question and grant (decision 9). `agent-tools-offer.ts` holds the test of the user's message
that adds the tool to a conversation (decision 21). `system/guide-help.ts` builds the tool's result
from a section, the keymap and the settings.

1. **The build carries its own guide.** `npm run import` and the launch scripts run
   `tools/sync-docs.ts` as they run sync-core, so that what Vimma answers describes the version
   that is running, works offline, and is text the build's own review covered. Rejected: reading
   the guide from GitHub or vimma.dev at question time, because it needs the network, describes
   another version, and would put fetched text in a trusted place.
2. **The index is generated at build time and not committed.** It is written beside the copied
   documents and is git-ignored, because the guide changes in most pull requests and a committed
   index would conflict between them. Its generator is a pure function of the documents' text,
   tested in `npm test` against `docs/guide.md` itself.
3. **Retrieval is a word search over sections.** `guide-search.ts` scores each section by the
   question's words: most for a word in the heading, less for one in a heading above it or in a
   code span, least for one in the text, with a bonus when every word is found; ties go to the
   earlier section. It needs no model and no new dependency, runs in under a millisecond a
   search, and gives the same answer every time, so a test can hold it: a set of questions with
   the section each must find among the first three (Tests). Delivery 1 settles the weights
   on that fixture, with five refinements a plain count of places missed questions without:
   a word most sections hold (the product's own name) weighs next to nothing, as in Okapi
   BM25's inverse document frequency, because it names no section; a long section's count is
   discounted against the average length, as BM25 does, because the longest sections say
   everything a little; two words of the question found within three words of each other
   count once more, so that the section that says the question's phrase outranks one that
   holds its words apart; a word matches a longer word it begins ("pay" and "payment") at half
   weight, because the command line searches while the last word is still being typed; and a
   word the question capitalises inside a sentence ("Windows") matches that name fully and the
   plain word at a quarter, because the guide's lower-case "windows" are Vimma's, when the
   documents also capitalise it inside a sentence (otherwise, as "Theme" typed in title case,
   it is searched as a word). A section's score is also multiplied by the share of the
   question's words it holds, each counted at the weight it matched with. Rejected: an
   embedding index,
   because it needs a second model in the build or on the machine, a new dependency, and cannot be
   checked without it. Rejected: the whole guide in the model's context, because it is about
   194,000 tokens. Rejected: the heading list in every request's system text, because its 1,200
   tokens would add nearly half to the `core` profile's fixed prompt of about 2,600, and `core`'s
   instructions have nine characters free.
4. **The build's documents reach an agent through a tool of Vimma's, not through a service
   file.** A service can only name a public `https` address, so it cannot give the running
   build's guide, work offline, search, or report the keys in force, and it takes three calls
   where the tool takes one (Research, "A service file as the agent's way to the
   documentation"). Rejected: letting a service's `base` name the build's own files, because
   `base` is the one rule that keeps every API request on the public network and away from
   local addresses, and an exception to it would be reviewed for ever after.
5. **Off until the user turns it on, and then only where Vimma is asked about.** `[agent] help`
   defaults to `false`, because the rows of behaviours 16 to 18 tell a hosted provider how this
   profile is set up, and so that nothing an agent is told changes under a user who did not ask.
   With the setting on, the definition still joins a conversation only by behaviour 12, because
   a tool's definition is paid in every request of every task whether or not the task is about
   Vimma, and a setting that put it in every conversation would charge each task on the web for
   an occasional question about the browser. `:help <words>` costs none of these and is always
   on. Rejected: on in every conversation unless turned off, because of both costs.
6. **One setting in the browser, and one flag for an MCP agent's list.** `vimma-ctl mcp` cannot
   read `config.toml`, its tool list does not change while it runs (agent-tools-core,
   behaviour 8), and Vimma never sees what the user writes to an MCP agent, so behaviour 12's
   condition cannot apply there: the flag in that agent's own configuration is the user's
   statement that this agent's list holds the tool, as `--tools` is for the profile. For an
   agent CLI of the chat window Vimma adds the flag itself, run by run, since a task is one run
   and Vimma sees the user's message, so that behaviour 12 holds for every provider of the chat
   window. The browser answers the command only while `[agent] help = true`, on every path,
   because the call needs no grant (decision 9), which leaves the setting as the user's one
   consent in the browser, and a flag in another program's configuration cannot stand for it.
   Rejected: a second MCP server that serves only the guide from a copy inside `vimma-ctl`,
   because the search would be written twice, in TypeScript and in Rust, and a server with no
   connection to the running browser cannot report the keys in force.
7. **One tool, one main argument.** `vimma_help` takes words and returns the section, the keys and
   the settings in one result, so that a small model needs one call and no plan; `section` and
   `offset` follow `vimma_read_page`'s arguments of the same names, so that the model uses a
   pattern it already knows. Rejected: separate tools for sections, keys and settings, because each
   costs every request its definition and a small model must choose between them.
8. **Keys and settings come from the running code, not from bundled files.** The result's key
   rows are `searchBindings` over the keymap in force and its settings are `configTables()`, since
   the generated documents are written from the same functions and only the running ones know the
   user's keymap. `docs/bindings.md`, `docs/bindings.json` and `docs/config.md` are therefore not
   bundled.
9. **The call runs beside the gate, without a grant.** `agent-help` asks nothing and needs no
   grant (behaviour 22), because a grant is the user's approval of work in the agent workspace
   (loading pages, acting on them, sending requests) and this call does none of it: it only
   answers from the documentation the build carries. Under the grant, a task sent with
   `ctrl+Enter` would ask before each lookup, and an MCP agent's user would have to grant the
   agent workspace to learn how a key works; both are questions about reading text that shipped
   with the browser. The rule is the same for Vimma's own agent and for an MCP agent, because an
   agent CLI of the chat window reaches the tool through `vimma-ctl mcp`, and a rule that
   differed by path would ask with one provider and not with another. The command joins the
   commands that M1 already lets run unasked, and is the only one of them that returns text, so
   these constraints hold it, each with a test:
   - it reads the build's two documents and their index, the keymap and the settings, and
     nothing else: no page, tab, file of the user's, history or network (behaviour 19);
   - it writes nothing and changes no state but its own log row and rate count;
   - of the profile it returns only key bindings and closed-valued settings (behaviour 18,
     decision 11);
   - its arguments are words, a section number and an offset, and a test fails if they gain one
     that names an address, a path or a tab;
   - it is refused while `[agent] help` is `false` (behaviour 11), limited to 30 calls a minute
     and listed in `:mcp log` (behaviour 23);
   - it makes no grant and counts as no step of one, so it widens nothing for the calls that
     follow it.

   Rejected: under the grant like every other tool, for one rule without an exception, because
   of the questions above; the exception is instead one named command in M1's list, held by a
   test that fails when a second tool joins it.

10. **Results are Vimma's text, and say so.** A result starts with `Vimma's guide, this build:`
    and is not wrapped in the untrusted-content delimiters, because wrapping the build's own text
    would teach a model to treat delimited text as reliable. Behaviour 19 keeps it that way:
    nothing fetched may enter a result. What comes from the profile is limited by behaviour 18 so
    that it cannot carry a sentence: a key in Vimma's notation, a boolean, a number or a word
    from a fixed set.
11. **Free-text settings never enter a result.** Behaviour 18 leaves them out because workspace
    names, routing rules, search engines, providers and paths describe the user, and a model that
    a page has steered (M7) could write them into an address it opens. Closed values cannot
    identify a person or carry an instruction, and they answer the common question ("is the tab
    line on?").
12. **Sources are Vimma's lines, not the model's.** The step line and the source line are written
    from the record of the calls, so that a small model that cites nothing, or cites wrongly, still
    leaves the user a way to the section. They open with `gx` without the confirmation of a
    reply's own link (M42), because their addresses are built by Vimma from the index, never from
    model output.
13. **The section opens in the user's workspace.** `about:vimma-guide` never opens in the agent
    workspace, because a tab there appears in an agent's tab list and may be closed by it, and an
    agent loads only `http` and `https`.
14. **`:help <words>` asks no model.** It opens the section at once, so that help costs no
    provider, no tokens and no wait, and works before any provider is set up. A question that needs
    an answer in words belongs in the chat window, which says what it read.
15. **One section at a time in the page.** The page draws a section with its subsections rather
    than the whole guide, because one document of 775 kB is slow to draw and as hard to scan as
    the file is. It draws Markdown with the chat window's parser and `textContent`, so that no
    markup in the guide becomes markup in a chrome page.
16. **The tool is described by its definition alone.** No sentence is added to the agents'
    instructions, since `core`'s have no room and a sentence there would be sent whether or not
    the tool is listed. `vimma_save` is offered the same way.
17. **Known problems come through a service of the API tools.** Issues and releases change
    after a build is made, are public, and have a published API, which is what a service is
    for; the agent then reads them with the two API tools it has, and Vimma gains no tool.
    `docs/apis/vimma-issues.json` describes five operations instead of GitHub's 1,288, so that
    Vimma indexes a few kilobytes instead of 14.55 MB and the agent finds the operation in one
    search. Rejected: issue text inside the build or inside a `vimma_help` result, because
    anyone can write an issue, and it would arrive in the one result a model is told to trust
    (decision 10).
18. **Vimma brings that service itself.** `vimma-issues` is in force with `[agent] help`, with
    no `:api add` (behaviour 27), because an agent that answers about Vimma should know of a
    problem found after the build without a step of setup that few users would find, and the
    setting is already the user's statement that agents may answer about Vimma. The consequence
    is that for this one service Vimma, and not the user, decides where an agent's requests go:
    a request to GitHub tells GitHub the machine's address and the words searched for, and no
    `:api add` question showed the user that address first. Behaviour 28 is the guard that
    follows from it: the host, the method and the absence of a token are fixed in the build, so
    that what Vimma decided cannot grow into a write, another host or a request that names the
    user's account; no command and no agent's proposal can change the service; and each call
    still passes the gate as any API read does. The setup and the guide say what GitHub learns
    (behaviour 14). Rejected: a recipe that the user runs with `:api add`, because the answer
    to "is this a known problem" would then depend on a step most users never take. Rejected:
    the service in force without `[agent] help`, because a browser whose user turned on nothing
    would then hold a route for agents to GitHub.
19. **Behind a flag until the last delivery.** `vimma.feature.agent_help` defaults to `false`
    while deliveries 1 to 5 land, so that `main` stays releasable; delivery 6 removes it.
    `[agent] help`, `[agent] help_issues` and `--help-tool` stay the user's own switches after
    that (decisions 5, 6 and 23).
20. **The guide keeps its voice.** The bundled guide is shown as written, with its Vim- and
    tmux-style framing, because it is one document for the repository, the site and the build, and
    a second wording for the build would drift from it. The rule for Vimma's own text applies to
    the strings this feature adds (behaviour 29).
21. **The user's own message that names Vimma adds the tool.** Behaviour 12 tests the text the user
    typed for a word that begins with `vimma`, because it is a fact Vimma computes from what the
    user wrote, as agent-tools-core requires of every tool added to a task (its decision 8), so that
    a page's words cannot add a tool. It is a name and not a list of topic words, so that it works
    in any language and in an inflected form, and does not match a task on the web that says "open a
    tab". It is decided before the message's first request, so a new conversation pays no second
    read of its prompt and a running one pays one. The tool stays for the conversation, because a
    follow-up question seldom repeats the name, and so that the cached start of the requests changes
    at most once. A question that does not name Vimma is answered without the guide; the setup says
    to name it (behaviour 14), and `:help <words>` needs no name. Rejected: a command or a key of
    the chat window that turns help on for a conversation, because it is a second thing to learn
    where the question's own words already say it. Rejected: a word search of the message against
    the guide's index, because common words match some section and the tool would join nearly every
    task. Rejected: asking a model whether the message is about Vimma, because that is a request
    before the request and costs more than the definition it saves. Rejected: a sentence in the
    instructions that says help can be asked for, because it is text in every request and `core` has
    nine characters free.
22. **The service joins a conversation with `vimma_help`.** In Vimma's own agent the built-in
    service is in force from the same message (behaviour 27), because the API tools are offered
    while a service is in force, and a service in force in every conversation would put their
    3,971 characters, and 997 more of instructions on `core`, into every task, which is what
    behaviour 12 prevents for a definition of 300. One condition also means one change of the
    tool list. Delivery 6's bench runs its `help` set on `core` with `[agent] help_issues` on
    and off and puts both results in the guide, so that a user of a small model can choose.
    Rejected: adding the API tools after the first `vimma_help` call, because a tool list that
    changes during a task costs a full read of the conversation so far.
23. **`[agent] help_issues` turns the service off alone.** It defaults to `true`, because known
    problems are part of an answer about Vimma and one setting should give the whole answer,
    and it exists because a user may want the guide searched with no request to GitHub. It is a
    setting and not a service file, since the built-in service has no file for `:api set` to
    write to.
24. **Both command names.** `:help <words>` and `:guide <words>` do the same, and `:guide` alone
    opens the contents, because `:help <topic>` is where a keyboard user looks first, and the
    contents need a name that `:help` alone, the key list, does not take.
25. **The guide is not split first.** The index is keyed by file and anchor, so a later split
    changes only the generator's list of files, and retrieval depends on a section's size, not
    on its file, so a split would not improve an answer. Rejected: moving "Agent workspace" to
    its own document before delivery 1, because its anchors would move to another file, links
    from released notes and issues would land on the guide's top, and vimma.dev's build would
    fail at its next sync until `docs-pages.ts` read the new file; after delivery 1 the index's
    anchor test can prove that such a change breaks no link of the build.
26. **The build carries the guide and `docs/limits.md`.** `limits.md` is carried because it answers
    "why does this not work", a question the guide does not. Rejected: `docs/security/` and the
    specs as well, because they are written for contributors and are several times the guide's size.
27. **The tutorial's links open the bundled page.** Behaviour 9 replaces `GUIDE_URL`, so that
    the tutorial makes no request at all and shows the guide of the build it teaches.
28. **The page's addresses and the command line's names.** Delivery 2 settles what behaviours 4
    to 7 leave open:
    - A section of the guide is `about:vimma-guide#<anchor>`, and one of `docs/limits.md` is
      `#limits:<anchor>`, because the two documents share five anchors ("Copy mode", "Bookmarks")
      and an anchor never holds `:`, while the guide's own sections keep the fragment GitHub
      gives them.
    - A completion writes the section's title, or its titles above it too
      (`Known limits › Copy mode`) when another section has the same title, and `:help` opens a
      section whose name is the words exactly before it searches, because a chosen completion
      must open the section it named, whatever the search ranks first for its words.
    - A document's own title (its level-1 heading) draws its text and links to its sections, not
      the whole document, which decision 15 keeps the page from drawing.
    - A web address in the guide stays a link to itself: the page itself loads nothing, and a
      link is followed only when the user follows it, as the GitHub links are (behaviour 7).
      Any other scheme is drawn as text.
    - The page is registered by the registrar of the other about pages
      (`about/about-pages.sys.mts`) and only while the flag is on, because that registrar is the
      one module of `about/` that loads before the first paint, and a module of its own would add
      one more there.
    - While the flag is off, `:help` alone shows the key list as before and `:help <words>` says
      it takes no argument, because `:help` must not disappear with the feature that adds its
      argument; a command can now mark its text's action as a feature of its own (`textFeature`
      in `keys/cmdline.ts`).

29. **The guide's answer goes into the first turn.** (Since changed: added after the
    maintainer's try of delivery 3.) With an agent CLI, "how do I hide the toolbar in Vimma"
    asked to allow the agent workspace, searched for tools, opened two pages of Vimma's site and
    answered after many steps; with a small local model it called no tool and wrote a long answer
    that did not answer. A question about Vimma must take one step with no question, for every
    provider, and be answered from the build's own guide, never the web. So Vimma runs the
    search itself, as `:help <words>` does, and puts the best section into the first turn
    (behaviour 30): a model that never calls a tool still has the answer in front of it, an agent
    CLI needs no flag of its own, and no step asks. The instruction stays short and comes after
    the guide's text, nearest the question, because a small model reads a long prompt slowly and
    follows the last instruction best; it forbids pages and the web for the question, because an
    agent CLI's own note sends it to the web through the agent workspace. The source line names
    `gx`, so the right section is one key away whatever the model writes. The maintainer's
    earlier decision holds: nothing of the guide enters a request before the user's message names
    Vimma. `vimma_help` stays for Vimma's own agent with a model provider, because a section
    longer than the cut, or a second question in the same task, needs a way to read on.
    Rejected: the tool alone, because the try showed that a model does not reliably call it.

## Security and privacy

- **New surface.** One agent command, `agent-help`, which runs without a grant and is refused
  unless the user set `[agent] help = true`. It reads two documents and an index from the
  build's own package, the keymap, and the closed-valued settings. It writes nothing, opens
  nothing and requests nothing. Decision 9 lists the constraints that make running it unasked
  safe, and each has a test.
- **A call without a grant.** Every other call that returns text waits for the user's yes or a
  grant (M1). What a connection can do before any grant grows by this one read: an agent that
  the user has not yet granted, and any local process that can open the agent role of the control socket while
  MCP is on, learns the guide's text, which is public, the keys the user remapped and the
  values of closed-valued settings. It learns them only when the user turned the setting on,
  and it cannot load, read or change a page with the call, nor get a grant from it. A process
  that can open the socket runs as the user and can read `config.toml` itself.
- **Prompt injection.** A page read in the same task can tell the model to call `vimma_help`;
  it cannot add the tool to a conversation, which only the user's typed message does (behaviour
  12). The call returns public documentation, key bindings and closed-valued settings (decision
  11); none of it is a secret, and the model's only ways to send anything remain the agent
  workspace, behind the gate, and its provider. The guide's text contains sentences that read
  as instructions ("run `:mcp on`"); no agent tool runs a command of Vimma's command line or
  writes `config.toml`, so a model cannot act on them.
- **What a provider receives.** The user's question, the section texts read, and the key and
  setting rows of behaviours 16 to 18. The guide is public; the rows say which keys the user
  remapped and how closed-valued settings are set. This is why the tool is off until the user
  turns it on (decision 5). With a model on this machine nothing of them leaves it.
- **No request from the guide.** `:help <words>` and `vimma_help` make no request. The only
  request the page can cause is a link to GitHub that the user follows (behaviour 7).
- **A service the user did not add.** With `[agent] help` on, agents can send requests to
  `api.github.com` through a service that no `:api add` question showed the user (decision 18).
  Each request tells GitHub the machine's address and, for a search, the words searched for;
  the setup and the guide say so, and `[agent] help_issues = false` ends it. The build fixes
  the host, the `GET` method and the absence of a token, and nothing at run time can change
  them (behaviour 28), so the service cannot write, reach another host or carry the user's
  GitHub identity. The search operation takes the model's own words, so a model that a page
  has steered can send words of its choosing to GitHub's search, as it can through a read of
  any service or by opening an address; it reaches no other host that way, and each call
  passes the gate.
- **Known problems are untrusted content.** An issue's title and text are written by anyone with
  a GitHub account. They reach an agent only as an API reply, inside the untrusted-content
  delimiters and under the rules for every service (M7), never in a `vimma_help` result. The
  description lists read operations only and the service takes no token, so a reply steers
  nothing that a web page the agent reads could not.
- **The page.** `about:vimma-guide` is registered as `about:vimma-whatsnew` is: a `chrome://`
  document in the parent process, not linkable from the web and not loadable by an agent, its
  text set with `textContent`.
- **`docs/security/`.** Delivery 3 changes `12-agents-mcp.md`: M1's list of commands that run
  unasked gains `agent-help`, with the statement that no other command on it returns text; a new
  rule states decision 9's constraints (what the command may read, that it returns no fetched text,
  that it needs the setting, its limit and its log row, that it makes no grant) and links the tests
  that hold each; and the rules that describe what a connection can do before a grant say what this
  read adds. It adds a rule to `12-agents-mcp-built-in-agent.md` for the condition that adds the
  tool (the user's typed text only) and for the transcript's source lines. Delivery 5 adds a rule
  beside the rules for API services: the one built-in service, what the build fixes of it, that no
  command or proposal changes it, and that its calls are asked and limited as any read. Each rule is
  numbered with the next free identifier at that time. Deliveries 3, 4 and 5 change the agent gate,
  `vimma-ctl mcp` and the API services, so each gets the separate review.

## Tests

Vitest (`packages/vimma-core/test/`, `tools/test/`):

- `guide_index_lists_every_heading_with_its_path_and_anchor`,
  `guide_index_fails_on_two_headings_with_one_anchor`,
  `guide_index_ignores_headings_inside_code_blocks` (behaviours 1, 2).
- `guide_search_finds_the_expected_section_for_each_question`: a fixture of at least forty
  questions, each with the section that must be among the first three; a question is never
  removed to make the test pass (behaviours 4, 16).
- `guide_search_prefers_a_heading_match_to_a_text_match`,
  `guide_search_with_no_match_returns_nothing` (behaviours 6, 20).
- `help_result_holds_section_keys_settings_and_other_sections_in_order`,
  `help_result_cuts_a_section_at_6000_characters_and_names_the_offset`,
  `help_result_reports_a_remapped_key_and_an_unbound_one`,
  `help_result_says_when_the_keymap_differs_from_the_defaults` (behaviours 15 to 17).
- `help_result_never_holds_a_free_text_setting`: every setting of `configTables()` is classed as
  closed or free, and an unclassed setting fails the test (behaviour 18).
- `help_result_is_built_from_the_build_and_the_profile_alone` (behaviour 19).
- `vimma_help_definition_fits_its_size_in_both_profiles`,
  `vimma_help_arguments_name_no_address_path_or_tab` (behaviour 21, decision 9).
- `agent_help_defaults_to_false_and_offers_no_tool`,
  `agent_help_true_offers_no_tool_before_a_message_names_vimma`,
  `a_typed_message_that_names_vimma_adds_the_tool_in_both_profiles`,
  `an_inflected_or_capitalised_name_adds_the_tool`,
  `a_given_page_a_result_or_a_reply_that_names_vimma_adds_nothing`,
  `the_tool_stays_for_the_conversation_once_added`,
  `an_agent_cli_run_gets_the_flag_only_after_such_a_message` (behaviours 11, 12).
- `the_built_in_service_is_in_force_only_with_both_settings`,
  `the_built_in_service_joins_a_conversation_with_the_help_tool`,
  `a_user_file_of_the_same_name_takes_the_built_in_service_s_place` (behaviour 27).
- `help_command_completes_sections_best_first`, `help_without_words_shows_the_key_list`,
  `guide_without_words_opens_the_contents` (behaviours 3 to 5).
- `source_lines_are_built_from_the_calls_not_the_reply` (behaviour 24).
- `vimma_issues_description_converts_to_five_read_operations_under_api_github_com`,
  `vimma_issues_description_holds_no_method_but_get_and_no_security_scheme` (behaviours 26,
  28).
- The check for Vimma's own text covers the new modules' strings (behaviour 29).

Rust (`tools/vimma-ctl`):

- `tools_list_without_the_flag_is_unchanged`, `help_tool_flag_lists_vimma_help_last`,
  `help_tool_fits_its_size_in_core_and_full`, `help_result_is_not_marked_untrusted` (behaviours
  13, 21, decision 10).

Mochitests (`tests/browser/`):

- `browser_vimma_guide_page.ts`: `help_words_opens_the_matching_section`,
  `a_section_link_stays_in_the_page`, `the_page_never_opens_in_the_agent_workspace`,
  `the_page_makes_no_request`, `the_tutor_links_open_the_page`,
  `help_words_work_with_agents_off_and_no_provider` (behaviours 4, 7 to 10).
- `browser_vimma_agent_help.ts`, with the scripted provider and a socket agent:
  `a_help_call_without_a_grant_asks_nothing_and_makes_no_grant`,
  `a_help_call_in_a_task_that_asks_every_step_asks_nothing`,
  `the_call_after_a_help_call_is_still_asked`,
  `a_help_call_with_the_setting_off_is_refused_and_names_it`,
  `no_other_tool_returns_text_without_a_grant`, `a_help_call_needs_no_agent_tab`,
  `the_thirty_first_call_in_a_minute_is_refused`,
  `the_log_names_the_words_and_that_no_grant_was_used`, `a_help_call_makes_no_request`,
  `no_request_holds_the_tool_before_the_user_names_vimma`,
  `the_setup_names_help_the_setting_and_the_issue_tracker`,
  `the_transcript_names_the_section_and_gx_opens_it`,
  `a_local_model_task_that_reads_the_guide_sends_nothing_off_the_machine`,
  `nothing_of_the_guide_loads_before_the_first_use` (behaviours 1, 11, 12, 14, 19, 22 to 25).
- `browser_vimma_agent_help_issues.ts`, with a local server in GitHub's place:
  `the_service_is_listed_as_built_in_without_api_add`,
  `help_issues_false_takes_the_service_away`, `a_call_to_it_is_asked_without_a_grant`,
  `a_call_sends_get_to_the_fixed_host_with_no_token_or_cookie`,
  `the_api_commands_and_a_proposal_cannot_change_it`,
  `its_reply_comes_inside_the_untrusted_delimiters`,
  `a_help_result_never_holds_its_reply` (behaviours 27, 28).

e2e (`tests/e2e/`): `guide-section`, which runs `:help` with words and screenshots the page in the
built-in palette and with Omarchy.

The bench (`tools/agent-bench`): a `help` task set of questions about Vimma, scored by whether the
reply names the right key or setting, for each model the guide lists (behaviour 25).

## Docs and changelog

- `docs/guide.md`: "The command line" gains `:help <words>` and `:guide`; "Vimma's own agent"
  gains a part on asking about Vimma: `[agent] help`, that a question names Vimma, that the
  call needs no grant, what is sent to a provider, and which models the bench showed can
  answer; "Connecting an agent's tool" gains `--help-tool` and that it needs `[agent] help`;
  "APIs for agents" gains the built-in service for known problems, what GitHub learns from a
  request and `[agent] help_issues`; "Features at a glance" gains a line.
- `docs/config.md` and `defaults.toml`, regenerated for `[agent] help` and
  `[agent] help_issues`.
- `docs/limits.md`, "Vimma's own agent": answers come from one section at a time, a question
  must name Vimma for the agent to search the guide, and known problems come only through the
  built-in service.
- `docs/security/`: the rules of "Security and privacy".
- [tutor](tutor.md) gets a `(Since changed: …)` note at its behaviour 17.
- Changelog, from the squash subjects: "`:help <words>` opens the guide's matching section, from
  the build", "an agent can search the guide of the running build" and "an agent can read
  Vimma's known problems from its issue tracker".

## Delivery

1. The index, the search and `tools/sync-docs.ts`, with the question fixture; the measured
   change in the package's size goes in the pull request. No user-visible change.
2. `about:vimma-guide`, `:help <words>`, `:guide` and the tutorial's links, behind the flag.
3. The agent command `agent-help` beside the gate, `[agent] help`, the condition that adds
   `vimma_help` to a conversation of Vimma's own agent, the guide's answer in the first turn of
   every provider of the chat window, agent CLIs included (behaviour 30), and the step and source
   lines, behind the flag; the security rules and their review. (Since changed: the first turn
   and the agent CLIs' part of delivery 4 joined it, decision 29.)
4. `vimma-ctl mcp --help-tool`, for an MCP agent outside the chat window; its review. (Since
   changed: the flag on an agent CLI's runs in the chat window is no longer needed, since their
   first turn carries the answer.)
5. The built-in service: `docs/apis/vimma-issues.json` in the build, `[agent] help_issues`, its
   guards and its security rule, behind the flag; its review. It depends on delivery 3.
6. The bench's `help` set, with the service on and off, and its results in the guide; the flag
   is removed.

Each delivery is tested and mergeable alone. Deliveries 3 to 6 change what agents can do, so
they stop at ready for a try in a real build before they merge.

## Open questions

None. The answers are decisions in Design: 3 to 6, 9, 11, 14, 17, 18 and 20 to 27.
