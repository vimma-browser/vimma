# Spec: agent-help

Status: draft · Area: `packages/vimma-core/src/` (a new `system/guide-index.ts`,
`system/guide-search.ts` and `system/guide-help.ts`; `agent/agent.ts`, `agent/agent-tools.ts`,
`agent/agent-chat.ts`, `agent/agent-chat-links.ts`, `agent/agent-cli.ts`; `control/control.ts`;
`config/defaults.ts`; `keys/cmdline.ts`; `system/tutor.ts`); `src/browser/base/content/vimma/`
(a new `services/GuideDocs.sys.mts`, `about/AboutGuide.sys.mts` and `about/guide.mts`;
`ctl/agent-commands.mts`; `host/AgentGate.sys.mts`; `agent/AgentChat.sys.mts`;
`tutor/tutor.mts`; `jar.mn`); `tools/vimma-ctl/src/mcp/` (the flag, the tool and its result); a
new `tools/sync-docs.ts`; `tools/agent-bench/`; a new `docs/apis/vimma-issues.json`;
`docs/guide.md`, `docs/security/12-agents-mcp.md`,
`docs/security/12-agents-mcp-built-in-agent.md`, `docs/limits.md` · Upstream patches: none ·
ADR: none. No new dependency.

Issue: [#2780](https://github.com/vimma-browser/vimma/issues/2780)

Builds on [builtin-agent](builtin-agent.md) (the chat window, the model loop and the conversation
grant, "B18"), [agent-chat-v2](agent-chat-v2.md) (the lines Vimma writes in a transcript, and `gx`
on a reply's links, "V19"), [agent-tools-core](agent-tools-core.md) (the `core` tool profile, its
size limits and `vimma-ctl mcp --tools`), [builtin-agent-cli](builtin-agent-cli.md) (an agent CLI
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
returns the matching section together with the keys and settings in force in this profile; the
tool is off until the user turns it on, for Vimma's own agent with one setting and for an MCP
agent with one flag. Problems that became known after a build was made are not in the build: an
optional service file lets an agent read them from Vimma's issue tracker through the API tools
it already has. The guide is 10,123 lines; finding one answer in it should not take reading it.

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
    conversation of the chat window is offered `vimma_help`, and no request to a provider holds
    anything of this feature.
12. With `[agent] help = true`, a model of Vimma's own agent is offered `vimma_help` in every
    conversation, in both tool profiles, and an agent CLI that Vimma starts for the chat window
    gets it too (behaviour 13's flag on the server Vimma starts for it).
13. `vimma-ctl mcp --help-tool` lists `vimma_help` after the other tools, in the profile that
    `--tools` names. Without the flag, the tool list and the instructions **must** be the same
    bytes as before this feature.
14. The chat window's setup says in one line that `:help <words>` searches the guide without a
    model, and that `[agent] help` lets the agent search it.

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

### The gate

22. A `vimma_help` call is the agent command `agent-help` and goes through the agent gate as
    every tool does. Under the agent's grant it runs without a question; a task sent with `Enter`
    in the chat window has that grant. Without a grant it asks as a first call of any tool asks.
    With agents off it is refused like any call.
23. The command takes no tab and needs no agent tab to exist. It is limited to 30 calls a minute
    for each agent, and `:mcp log` lists each call with its words or its section's title.

### In the chat window

24. The transcript shows each call as a step line that Vimma writes: `guide: <section title>`.
    After the task's reply Vimma writes one line that lists the sections the task read. `gx` on
    the reply labels these sections with the reply's links, and choosing one opens
    `about:vimma-guide#<anchor>` in the workspace the chat window was opened from, without the
    full-address confirmation a reply's own link gets.
25. With a model on this machine, a question is answered with no request leaving the machine.
    With a hosted provider or an agent CLI, the question and the tool results go to that
    provider like any tool result.

### Known problems

26. The repository holds `docs/apis/vimma-issues.json`, an OpenAPI 3.1 description of five read
    operations of GitHub's REST API: the issues of `vimma-browser/vimma` as a list and one by
    number, GitHub's issue search, and Vimma's latest release and a release by tag. The guide
    says how to add it as a service with `:api add`, which asks before anything is kept.
27. Vimma **must not** add, try or propose this service itself, and `vimma_help` **must not**
    call it or name it: only the user's `:api add` brings it.

### Text

28. Every string this feature adds to Vimma's own interface (the page's headings and links, the
    command descriptions, the messages, the step and source lines, the tool's description)
    **must not** name another program, by the rule and the check for Vimma's own text
    (`tools/test/in-app-names.test.ts`). The guide's own text is shown as written.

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
Delivery 1's fixture replaces this trial and is the measure.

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
  anyone, grows stale with the build and is read fresher where it lives (behaviour 26). An
  embedding model, a vector store and a reranker, because each is a new dependency and a second
  model (decision 3). A central repository of questions, because it sends what users ask off
  their machine and needs a server, consent and moderation that Vimma does not have. A
  fine-tuned model, because its answers cannot be traced to a section. Several products and an
  HTTP server, because Vimma documents one program and its only local endpoint is the control
  socket. Nothing stops a user from pointing such an application at the public guide.

### Not checked

How much the guide adds to the installed size after the package's compression (delivery 1
measures it). Whether a local model of the bench's set picks `vimma_help` and answers from it in
a real task (delivery 5). Whether `:api add` keeps every operation of
`docs/apis/vimma-issues.json` as written (delivery 6 tries it in a build).

## Design

Data flow: `tools/sync-docs.ts` copies the two documents and writes the heading index into the
git-ignored `src/browser/base/content/vimma/docs/`, which `jar.mn` packages.
`services/GuideDocs.sys.mts` loads them on first use and answers two questions with core's pure
functions: the sections that match some words, and a section's text. The about page, the command
line's completion and the agent command `agent-help` all ask it. `system/guide-help.ts` builds
the tool's result from a section, the keymap and the settings.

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
   the section each must find among the first three (Tests). Rejected: an embedding index,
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
5. **Off until the user turns it on.** `[agent] help` defaults to `false` and `vimma-ctl mcp`
   lists the tool only with `--help-tool`, because a tool's definition is paid in every request
   of every task whether or not the task is about Vimma, because the rows of behaviours 16 to 18
   tell a hosted provider how this profile is set up, and so that an MCP agent's tool list does
   not change under a user who did not ask. `:help <words>` costs none of these and is always on.
6. **One setting for the chat window, one flag for an MCP agent.** `vimma-ctl mcp` cannot read
   `config.toml`, so an agent that the user starts takes the flag in its own configuration, as
   it takes `--tools`. Vimma adds the flag itself when it starts an agent CLI for the chat
   window, so that `[agent] help` covers every provider of the chat window. Rejected: a second
   MCP server that serves only the guide from a copy inside `vimma-ctl`, because the search
   would be written twice, in TypeScript and in Rust, and a server with no connection to the
   running browser cannot report the keys in force.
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
9. **The call goes through the gate, under the grant.** `agent-help` is an agent command like
   every other, so that no tool of any agent runs outside the gate, each call is in `:mcp log`,
   and `:mcp off` ends it with everything else. It asks no question of its own, because it reads
   text that ships in the build and reaches no page, file, tab or network, and a test fails if
   its arguments gain one that names an address, a path or a tab. Rejected: running it beside
   the gate so that it works with agents off, because that would be the one tool with its own
   rule, and a user with agents off has `:help <words>`.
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
17. **Known problems come through a service file the user adds.** Issues and releases change
    after a build is made, are public, and have a published API, which is what a service file is
    for; the agent then reads them with the two API tools it has, and Vimma gains no code.
    `docs/apis/vimma-issues.json` describes five operations instead of GitHub's 1,288, so that
    Vimma downloads and indexes a few kilobytes instead of 14.55 MB and the agent finds the
    operation in one search. Rejected: issue text inside the build or inside a `vimma_help`
    result, because anyone can write an issue, and it would arrive in the one result a model is
    told to trust (decision 10).
18. **Vimma never adds that service itself.** Behaviour 27 leaves it to `:api add`, because a
    service file decides where an agent's requests go, and a request to GitHub tells GitHub the
    user's address and the words searched for.
19. **Behind a flag until the last delivery.** `vimma.feature.agent_help` defaults to `false`
    while deliveries 1 to 4 land, so that `main` stays releasable; delivery 5 removes it.
    `[agent] help` and `--help-tool` stay the user's own switches after that (decision 5).
20. **The guide keeps its voice.** The bundled guide is shown as written, with its Vim- and
    tmux-style framing, because it is one document for the repository, the site and the build, and
    a second wording for the build would drift from it. The rule for Vimma's own text applies to
    the strings this feature adds (behaviour 28).

## Security and privacy

- **New surface.** One agent command, `agent-help`, behind the gate and off by default. It reads
  two documents and an index from the build's own package, the keymap, and the closed-valued
  settings. It writes nothing, opens nothing and requests nothing. Decision 9's test keeps it
  from growing an argument that could, and behaviour 19 keeps fetched text out of its results.
- **Prompt injection.** A page read in the same task can tell the model to call `vimma_help`.
  The call returns public documentation, key bindings and closed-valued settings (decision 11);
  none of it is a secret, and the model's only ways to send anything remain the agent workspace,
  behind the gate, and its provider. The guide's text contains sentences that read as
  instructions ("run `:mcp on`"); no agent tool runs a command of Vimma's command line or writes
  `config.toml`, so a model cannot act on them.
- **What a provider receives.** The user's question, the section texts read, and the key and
  setting rows of behaviours 16 to 18. The guide is public; the rows say which keys the user
  remapped and how closed-valued settings are set. This is why the tool is off until the user
  turns it on (decision 5). With a model on this machine nothing leaves it.
- **No new network reach.** `:help <words>` and `vimma_help` make no request. The only request
  the page can cause is a link to GitHub that the user follows (behaviour 7).
- **Known problems are untrusted content.** An issue's title and text are written by anyone with
  a GitHub account. They reach an agent only as an API reply, inside the untrusted-content
  delimiters and under the rules for every service (M7), and only after the user added the
  service. The description lists read operations only and the service takes no token, so a
  reply steers nothing that a web page the agent reads could not. Each request tells GitHub the
  machine's address and the words searched for; the guide's recipe says so.
- **The page.** `about:vimma-guide` is registered as `about:vimma-whatsnew` is: a `chrome://`
  document in the parent process, not linkable from the web and not loadable by an agent, its
  text set with `textContent`.
- **`docs/security/`.** Delivery 3 adds a rule to `12-agents-mcp.md` for the command (what it
  may read, that it is off by default, the tests that hold it) and one to
  `12-agents-mcp-built-in-agent.md` for the transcript's source lines, each numbered with the
  next free identifier at that time. Deliveries 3 and 4 change the agent gate and `vimma-ctl
mcp`, so each gets the separate review.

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
  `agent_help_true_offers_the_tool_in_both_profiles`,
  `an_agent_cli_run_gets_the_flag_only_with_agent_help` (behaviours 11, 12).
- `help_command_completes_sections_best_first`, `help_without_words_shows_the_key_list`,
  `guide_without_words_opens_the_contents` (behaviours 3 to 5).
- `source_lines_are_built_from_the_calls_not_the_reply` (behaviour 24).
- `vimma_issues_description_converts_to_five_read_operations_under_api_github_com` (behaviour
  26).
- The check for Vimma's own text covers the new modules' strings (behaviour 28).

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
  `a_help_call_under_a_grant_asks_nothing`, `a_help_call_without_a_grant_asks_once`,
  `a_help_call_with_agents_off_is_refused`, `a_help_call_needs_no_agent_tab`,
  `the_thirty_first_call_in_a_minute_is_refused`, `the_log_names_the_words`,
  `a_help_call_makes_no_request`, `the_setup_names_help_and_the_setting`,
  `the_transcript_names_the_section_and_gx_opens_it`,
  `a_local_model_task_sends_nothing_off_the_machine`,
  `nothing_of_the_guide_loads_before_the_first_use`,
  `no_service_is_added_or_proposed_by_vimma` (behaviours 1, 14, 19, 22 to 25, 27).

e2e (`tests/e2e/`): `guide-section`, which runs `:help` with words and screenshots the page in the
built-in palette and with Omarchy.

The bench (`tools/agent-bench`): a `help` task set of questions about Vimma, scored by whether the
reply names the right key or setting, for each model the guide lists (behaviour 25).

## Docs and changelog

- `docs/guide.md`: "The command line" gains `:help <words>` and `:guide`; "Vimma's own agent"
  gains a part on asking about Vimma, `[agent] help`, what is sent to a provider, and which
  models the bench showed can answer; "Connecting an agent's tool" gains `--help-tool`; "APIs
  for agents" gains the known-problems service with its `:api add` line and what GitHub learns
  from a request; "Features at a glance" gains a line.
- `docs/config.md` and `defaults.toml`, regenerated for `[agent] help`.
- `docs/limits.md`, "Vimma's own agent": answers come from one section at a time, and known
  problems only through the service the user adds.
- `docs/security/`: the rules of "Security and privacy".
- [tutor](tutor.md) gets a `(Since changed: …)` note at its behaviour 17.
- Changelog, from the squash subjects: "`:help <words>` opens the guide's matching section, from
  the build", "an agent can search the guide of the running build" and "a service file for
  Vimma's known problems".

## Delivery

1. The index, the search and `tools/sync-docs.ts`, with the question fixture; the measured
   change in the package's size goes in the pull request. No user-visible change.
2. `about:vimma-guide`, `:help <words>`, `:guide` and the tutorial's links, behind the flag.
3. The agent command `agent-help`, `[agent] help` and `vimma_help` in Vimma's own agent with its
   step and source lines, behind the flag; the security rules and their review.
4. `vimma-ctl mcp --help-tool`, and the flag on an agent CLI that the chat window starts; its
   review.
5. The bench's `help` set and its results in the guide; the flag is removed.
6. `docs/apis/vimma-issues.json`, its test and the guide's recipe. It depends on no other
   delivery and changes no code of the browser.

Each delivery is tested and mergeable alone. Deliveries 3 to 5 change what agents can do, so
they stop at ready for a try in a real build before they merge.

## Open questions

1. **Where do an agent's answers about Vimma come from?**
   - (a) A service file only: vimma.dev publishes the guide as JSON with a description, and the
     agent reads it with the API tools. No new tool and no browser code, but three calls an
     answer, the network, the latest release's guide in place of the build's, the default keys,
     and no search (Research).
   - (b) A tool over the build's guide only (decision 4): one call, offline, the build's own
     version, the keys in force; it knows nothing newer than the build.
   - (c) The tool for the build's documents, and a service file for known problems (decision
     17).
   - Recommendation: (c). The two cover different text: what the build holds, and what was
     learned after it. (a) alone cannot answer offline or for the running version.
2. **How does the tool find the answer?**
   - (a) A word search over sections (decision 3): deterministic, testable, no dependency, about
     1,500 tokens a result; it misses a question that shares no word with the section.
   - (b) The whole guide in the context: no retrieval to get wrong, but about 194,000 tokens, more
     than a local model holds.
   - (c) The heading list in the system text and a tool that reads by number: the model picks the
     section itself, at 1,200 tokens in every request of every task.
   - (d) An embedding index: finds reworded questions, but needs a second model and a new
     dependency.
   - Recommendation: (a), with the question fixture as the measure; add synonyms to the index
     where the fixture shows a miss.
3. **Is the tool on or off by default, and where?**
   - (a) Off; `[agent] help = true` offers it in every conversation of the chat window (decision
     5).
   - (b) On in every conversation, with `[agent] help = false` to turn it off: a question works
     with no setup, at one definition in each request and the rows of behaviour 16 sent to a
     hosted provider unasked.
   - (c) Neither: a help conversation, opened by a command, which offers `vimma_help` and no
     page tool. A fixed prompt of about 500 tokens in place of 2,600 (`core`) or 14,400
     (`full`), and no page that could steer the model, but a second kind of conversation to
     build and explain.
   - Recommendation: (a). Add (c) only if delivery 5's bench shows that a local model on the
     `core` profile answers too slowly or picks the wrong tool.
4. **Do agent CLIs and MCP agents get the tool?**
   - (a) No: the built-in agent's model providers only.
   - (b) Yes, with `vimma-ctl mcp --help-tool`, which Vimma adds for the chat window's agent
     CLIs under `[agent] help` (decision 6). An agent that is not given the flag sees no change.
   - (c) A second MCP server with the guide inside `vimma-ctl`: it works with Vimma closed, but
     the search exists twice and it cannot report the keys in force.
   - Recommendation: (b).
5. **Does the call go through the gate?**
   - (a) Yes, as the agent command `agent-help` under the grant (decision 9): one rule for every
     tool, each call logged, ended by `:mcp off`.
   - (b) No: it runs beside the gate for Vimma's own agent, so that the chat window answers
     about Vimma with agents off. It would be the only tool outside the gate.
   - Recommendation: (a).
6. **Is there a service file for known problems?**
   - (a) No: an agent that needs them opens the issue tracker's pages, as today.
   - (b) A description of five read operations in the repository, and a recipe in the guide
     that the user runs with `:api add` (behaviours 26 and 27).
   - (c) The same, added by Vimma when `[agent] help` is turned on: no step for the user, but
     Vimma would decide where an agent's requests go.
   - Recommendation: (b). It is a JSON file and a guide section, and it can land before or
     after every other delivery.
7. **What does `:help <words>` do?**
   - (a) Opens the bundled section in `about:vimma-guide`, with no model (decision 14).
   - (b) Opens the guide's page on the web at the anchor: no new page to build, but it needs the
     network and shows another version's guide.
   - (c) Opens the chat window and sends the words as a question: an answer in words, but it needs
     a provider, costs tokens and waits for a model.
   - Recommendation: (a).
8. **Which command names?**
   - (a) `:help <words>` only. (b) `:guide` only, leaving `:help` as the key list. (c) Both, with
     `:guide` alone opening the contents.
   - Recommendation: (c), because `:help <topic>` is where a keyboard user looks first, and the
     contents need a name of their own.
9. **Which of the user's settings may a result hold?**
   - (a) None: descriptions and defaults only. (b) Closed values only: booleans, numbers and
     fixed words (behaviour 18). (c) Every value.
   - Recommendation: (b). (c) would put workspace names, routes and endpoints in front of a model
     that a page can steer; (a) cannot answer "why does this not happen for me".
10. **Is splitting the guide a prerequisite?**
    - (a) No split first. The index is keyed by file and anchor, so a later split changes only the
      generator's file list.
    - (b) Move "Agent workspace" (4,157 lines, 41 % of the guide) to its own document first. Its
      anchors move to another file: links inside the guide and from other documents are
      rewritten in the same change, links from released notes and issues land on the guide's
      top, and vimma.dev's build fails at its next release sync until `docs-pages.ts` reads the
      new file. `GUIDE_URL` has no anchor and is unaffected.
    - (c) Split the guide by topic into a page for each top-level section: the same costs for
      every anchor.
    - Recommendation: (a). Retrieval depends on a section's size, not on its file, so the split
      does not improve answers. Do (b) as a documentation change of its own, after delivery 1,
      when the index's anchor test can prove that no link of the build broke.
11. **Does the bundled guide follow the rule against naming other programs?**
    - (a) No: the guide is documentation shown as written, and only the strings Vimma adds around
      it are checked (decision 20). (b) Rewrite the guide without the names, against its voice
      rule. (c) Remove the names while bundling, which leaves sentences that no longer read.
    - Recommendation: (a).
12. **Which documents does the build carry?**
    - (a) The guide only. (b) The guide and `docs/limits.md`, which answers "why does this not
      work". (c) Also `docs/security/` and the specs, which are written for contributors and are
      several times the guide's size.
    - Recommendation: (b).
13. **Do the tutorial's guide links open the bundled page?**
    - (a) Yes (behaviour 9): the tutorial then makes no request at all. (b) No, they keep opening
      the guide on GitHub.
    - Recommendation: (a).
