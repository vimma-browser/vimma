# Spec: agent-help

Status: draft · Area: `packages/vimma-core/src/` (a new `system/guide-index.ts` and
`system/guide-search.ts`; `agent/agent-tools.ts`, `agent/agent-chat.ts`,
`agent/agent-chat-links.ts`;
`keys/cmdline.ts`; `system/tutor.ts`); `src/browser/base/content/vimma/` (a new
`services/GuideDocs.sys.mts`, `about/AboutGuide.sys.mts` and `about/guide.mts`;
`agent/AgentChat.sys.mts`; `tutor/tutor.mts`; `jar.mn`); a new `tools/sync-docs.ts`;
`tools/agent-bench/`; `docs/guide.md`, `docs/security/12-agents-mcp-built-in-agent.md`,
`docs/limits.md` · Upstream patches: none · ADR: none. No new dependency.

Issue: [#2780](https://github.com/vimma-browser/vimma/issues/2780)

Builds on [builtin-agent](builtin-agent.md) (the chat window, the model loop and the conversation
grant, "B18"), [agent-chat-v2](agent-chat-v2.md) (the lines Vimma writes in a transcript, and `gx`
on a reply's links, "V19"), [agent-tools-core](agent-tools-core.md) (the `core` tool profile and
its size limits) and [tutor](tutor.md) (the tutorial's link to the guide). The security rules "M7",
"M42" and so on are those of [docs/security/12-agents-mcp.md](../security/12-agents-mcp.md) and
[12-agents-mcp-built-in-agent.md](../security/12-agents-mcp-built-in-agent.md). Vimma's code and
documents were read and measured at commit `3647b152`; a token is counted as four characters, as
agent-tools-core counts them.

## Summary

Vimma answers questions about itself from its own documentation. Each build carries the guide it
was built with, and two things read it: `:help <words>` opens the matching section in a page of
the browser, with no model and no network, and the built-in agent gets one tool, `vimma_help`,
that returns the matching section together with the keys and settings in force in this profile,
so that a question written in the chat window ("how do I rename a workspace?") is answered from
the guide and names the section it came from. The guide is 9,834 lines; finding one answer in it
should not take reading it.

## Problem

- **The guide is too long to search by eye.** `docs/guide.md` is 9,834 lines and 752,287 bytes,
  under 179 headings. Its section "Agent workspace" alone is 4,153 lines (lines 3061 to 7213),
  nested under "Workspaces".
- **Nothing in the browser searches it.** `:help` takes no argument and shows the key list
  (`cmd("help", "none", "help.show", …)`, `packages/vimma-core/src/keys/cmdline.ts`). The key list
  and the command line's completion describe each key and command in one line; neither explains
  how a feature works.
- **The guide a user reaches is not their build's.** The tutorial links to
  `https://github.com/vimma-browser/vimma/blob/main/docs/guide.md` (`GUIDE_URL`,
  `packages/vimma-core/src/system/tutor.ts`), the guide of the development branch, which describes
  changes no release has yet, and which needs the network.
- **The built-in agent can answer only by browsing.** It can open the guide's web page in the
  agent workspace and read it with section and find reads, which takes several model turns, the
  network, the page tools' fixed prompt and the agent gate, for text that is already Vimma's own.
- **The guide shows default keys.** A user who remapped a key reads a key that does nothing. The
  running browser knows the keys in force (`bindingsJson(keymap)`,
  `packages/vimma-core/src/ui/help.ts`); the guide's page cannot.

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

### In the chat window

10. A model of the built-in agent is offered `vimma_help` in every conversation, in both tool
    profiles. It takes `about` (words, at most 200 characters), or `section` (a number from an
    earlier result), and `offset` to read on.
11. A call with `about` returns, in this order: the best matching section's text, at most 6,000
    characters, with a line that names the offset to read on from when it was cut; up to eight
    matching keys, each with its action's description and the keys bound to it in this profile; up
    to five matching settings, each with its description, its default and, where behaviour 13
    allows, its value in this profile; and the numbers and titles of up to five other matching
    sections. A call with `section` returns that section's text alone.
12. The key rows come from the keymap in force, so a remapped or unbound key is reported as it is.
    When a section's text is returned and the profile's keymap differs from the defaults, the
    result says in one line that the guide shows the default keys.
13. A setting's value in this profile is given only when the setting is a boolean, a number or
    one of a fixed set of words. A value the user typed freely (a name, an address, a path, a
    command, a list or a table) **must not** appear in a result.
14. A `vimma_help` call asks no question, needs no grant, counts against no rate, and runs whether
    or not `:mcp on` was given, in a conversation with or without tabs.
15. A call that matches nothing answers with a refusal in the one refusal form: nothing in the
    guide matches, try other words, and the titles of the guide's top-level sections.
16. The transcript shows each call as a step line that Vimma writes: `guide: <section title>`.
    After the task's reply Vimma writes one line that lists the sections the task read. `gx` on
    the reply labels these sections with the reply's links, and choosing one opens
    `about:vimma-guide#<anchor>` in the workspace the chat window was opened from, without the
    full-address confirmation a reply's own link gets.
17. `vimma_help`'s definition **must** fit a fixed size, checked by a test: its description at
    most 300 characters and each argument's description at most 80, in both profiles.
18. A conversation whose provider is an agent CLI is not offered the tool.

### Without a provider, and offline

19. With no provider configured, behaviours 3 to 9 work unchanged. The chat window's setup says in
    one line that `:help <words>` searches the guide without a model.
20. With a model on this machine, a question is answered with no request leaving the machine.
    With a hosted provider, the question and the tool results go to the provider like any tool
    result.

### Text

21. Every string this feature adds to Vimma's own interface (the page's headings and links, the
    command descriptions, the messages, the step and source lines, the tool's description)
    **must not** name another program, by the rule and the check for Vimma's own text. The guide's
    own text is shown as written.

## Research

- **Sizes.** `docs/guide.md`: 752,287 bytes, about 188,000 tokens, 9,834 lines, 179 headings (1
  of level 1, 25 of level 2, 50 of level 3, 62 of level 4, 41 of level 5). The text directly
  under a heading has a median of 3,136 characters and a 90th percentile of 8,318; six headings
  hold more than 12,000 ("Keys" 39,084, "The command line" 22,812, "Using an agent CLI in the chat
  window" 20,105, "Updates" 15,363, "Bookmarks in a file" 14,097, "Features at a glance" 12,233).
  All 179 headings together are 4,742 characters. No two headings give the same anchor today.
  `docs/limits.md` is 49,361 bytes.
- **What the guide is written in.** Headings, paragraphs, lists, code blocks and tables (631
  table lines); no image, and one line of HTML. `parseMarkdown`
  (`packages/vimma-core/src/agent/agent-markdown.ts`) already parses these block and inline kinds
  for the chat window's replies.
- **The fixed prompt.** The built-in agent sends 35,026 characters of tool definitions and 9,652
  of instructions in the `full` profile, and 6,455 and 1,491 in `core` (`agentTools`,
  `agentInstructions`, `packages/vimma-core/src/agent/agent-tools.ts`). agent-tools-core limits
  the `core` instructions to 1,500 characters, so nine are free.
- **Context sizes.** The guide sets an Ollama model to 32,768 tokens of context ("Vimma's own
  agent"). The whole guide is more than five times that, and more than the context of most hosted
  models.
- **Every tool goes through the gate today.** `runTool`
  (`src/browser/base/content/vimma/agent/AgentChat.sys.mts`) maps each call to an agent command
  and runs it with `runAgentCommand` on the conversation's connection; `vimma_save` too. No tool
  of the built-in agent runs outside the gate.
- **Keys and settings are functions of the running code.** `bindingsJson(keymap)` and
  `searchBindings` (`packages/vimma-core/src/ui/help.ts`) build and search the key table for any
  keymap; `configTables()` (`packages/vimma-core/src/config/defaults.ts`) holds each setting's
  description and default. `docs/bindings.json`, `docs/bindings.md` and `docs/config.md` are
  written from them by `npm run gen-docs`.
- **About pages.** `about:vimma-whatsnew` is registered at runtime with no upstream patch, loads a
  `chrome://` document in the parent process, and carries text from the build
  (`src/browser/base/content/vimma/about/AboutWhatsNew.sys.mts`).
- **Links to the guide.** In Vimma's code, one: `GUIDE_URL`, used twice by the tutorial
  (`src/browser/base/content/vimma/tutor/tutor.mts`), with no anchor. The config template names
  `https://vimma.dev/docs/config/`. Inside the guide, 498 links point at its own anchors. Other
  documents of the repository hold 58 links of the form `guide.md#…`, and specs two.
- **vimma.dev.** The site's documentation pages are cut from a synced copy of `guide.md` by
  heading (`scripts/docs-pages.ts` in `vimma-browser/vimma-site`, read on its `main`); a heading
  it names that is missing upstream fails the site's build. The site syncs the guide of the
  latest release.
- **The check for Vimma's own text.** `tools/test/in-app-names.test.ts` is added by pull request
  #2779, which was open and not on `main` at this commit. The guide itself names Vim on 65 lines
  and tmux on 32, since user documentation frames the keys as Vim- and tmux-style.
- **Not checked.** How much the guide adds to the installed size after the package's
  compression; whether a local model of the bench's set answers from one section's text. Delivery
  1 measures the first and delivery 4 the second.

## Design

Data flow: `tools/sync-docs.ts` copies the two documents and writes the heading index into the
git-ignored `src/browser/base/content/vimma/docs/`, which `jar.mn` packages.
`services/GuideDocs.sys.mts` loads them on first use and answers two questions with core's pure
functions: the sections that match some words, and a section's text. The about page, the command
line's completion and `vimma_help` all ask it.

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
   earlier section. It needs no model and no new dependency, runs in a few milliseconds over
   752 kB, and gives the same answer every time, so a test can hold it: a set of questions with
   the section each must find among the first three (Tests). Rejected: an embedding index,
   because it needs a second model in the build or on the machine, a new dependency, and cannot be
   checked without it. Rejected: the whole guide in the model's context, because it is about
   188,000 tokens. Rejected: the heading list in every request's system text, because its 1,200
   tokens would be more than half of the `core` profile's fixed prompt and `core`'s instructions
   have nine characters free.
4. **One tool, one main argument.** `vimma_help` takes words and returns the section, the keys and
   the settings in one result, so that a small model needs one call and no plan; `section` and
   `offset` follow `vimma_read_page`'s arguments of the same names, so that the model uses a
   pattern it already knows. Rejected: separate tools for sections, keys and settings, because each
   costs every request its definition and a small model must choose between them.
5. **Keys and settings come from the running code, not from bundled files.** The result's key
   rows are `searchBindings` over the keymap in force and its settings are `configTables()`, since
   the generated documents are written from the same functions and only the running ones know the
   user's keymap. `docs/bindings.md`, `docs/bindings.json` and `docs/config.md` are therefore not
   bundled.
6. **No question and no grant.** `vimma_help` runs in `AgentChat.sys.mts` beside `runTool`, not as
   an agent command, because the gate guards what an agent does to pages and the agent workspace,
   and this call reads text that ships in the build and reaches no page, file, tab or network. It
   is the only tool outside the gate, and it stays that way by having no argument that names an
   address, a path or a tab: a test fails if its schema gains one.
7. **Results are Vimma's text, and say so.** A result starts with `Vimma's guide, this build:`
   and is not wrapped in the untrusted-content delimiters, because wrapping the build's own text
   would teach a model to treat delimited text as reliable. What comes from the profile is limited
   by behaviour 13 so that it cannot carry a sentence: a key in Vimma's notation, a boolean, a
   number or a word from a fixed set.
8. **Free-text settings never enter a result.** Behaviour 13 leaves them out because workspace
   names, routing rules, search engines, providers and paths describe the user, and a model that
   a page has steered (M7) could write
   them into an address it opens. Closed values cannot identify a person or carry an instruction,
   and they answer the common question ("is the tab line on?").
9. **Sources are Vimma's lines, not the model's.** The step line and the source line are written
   from the record of the calls, so that a small model that cites nothing, or cites wrongly, still
   leaves the user a way to the section. They open with `gx` without the confirmation of a
   reply's own link (M42), because their addresses are built by Vimma from the index, never from
   model output.
10. **The section opens in the user's workspace.** `about:vimma-guide` never opens in the agent
    workspace, because a tab there appears in an agent's tab list and may be closed by it, and an
    agent loads only `http` and `https`.
11. **`:help <words>` asks no model.** It opens the section at once, so that help costs no
    provider, no tokens and no wait, and works before any provider is set up. A question that needs
    an answer in words belongs in the chat window, which says what it read.
12. **One section at a time in the page.** The page draws a section with its subsections rather
    than the whole guide, because one document of 752 kB is slow to draw and as hard to scan as
    the file is. It draws Markdown with the chat window's parser and `textContent`, so that no
    markup in the guide becomes markup in a chrome page.
13. **The tool is described by its definition alone.** No sentence is added to the agent's
    instructions, since those are generated from `vimma-ctl mcp`'s, which an MCP agent reads and
    which has no such tool, and since `core`'s have no room. `vimma_save` is offered the same way.
14. **Behind a flag until the last delivery.** `vimma.feature.agent_help` defaults to `false`
    while deliveries 1 to 3 land, so that `main` stays releasable; delivery 4 removes it.
15. **The guide keeps its voice.** The bundled guide is shown as written, with its Vim- and
    tmux-style framing, because it is one document for the repository, the site and the build, and
    a second wording for the build would drift from it. The rule for Vimma's own text applies to
    the strings this feature adds (behaviour 21).

## Security and privacy

- **New surface.** One tool call that runs outside the agent gate. It reads two documents and an
  index from the build's own package, the keymap, and the closed-valued settings. It writes
  nothing, opens nothing and requests nothing. Decision 6's schema test keeps it from growing an
  argument that could.
- **Prompt injection.** A page read in the same conversation can tell the model to call
  `vimma_help`. The call returns public documentation, key bindings and closed-valued settings
  (decision 8); none of it is a secret, and the model's only ways to send anything remain the
  agent workspace, behind the gate, and its endpoint. The guide's text contains sentences that
  read as instructions ("run `:mcp on`"); the built-in agent has no tool that runs a command or
  changes a setting, so a model cannot act on them.
- **What a hosted provider receives.** The user's question, the section texts read, and the key
  and setting rows of behaviours 11 to 13. The guide is public; the rows say which keys the user
  remapped and how closed-valued settings are set.
- **The page.** `about:vimma-guide` is registered as `about:vimma-whatsnew` is: a `chrome://`
  document in the parent process, not linkable from the web and not loadable by an agent, its
  text set with `textContent`. Its only request is a link to GitHub that the user follows.
- **`docs/security/`.** The implementation adds a rule to `12-agents-mcp-built-in-agent.md`,
  numbered with the next free identifier at that time, that names the tool, what it may read and
  the tests that hold it. The change is to the built-in agent, so it gets the separate review.

## Tests

Vitest (`packages/vimma-core/test/`, `tools/test/`):

- `guide_index_lists_every_heading_with_its_path_and_anchor`,
  `guide_index_fails_on_two_headings_with_one_anchor`,
  `guide_index_ignores_headings_inside_code_blocks` (behaviours 1, 2).
- `guide_search_finds_the_expected_section_for_each_question`: a fixture of at least forty
  questions, each with the section that must be among the first three; a question is never
  removed to make the test pass (behaviours 4, 11).
- `guide_search_prefers_a_heading_match_to_a_text_match`,
  `guide_search_with_no_match_returns_nothing` (behaviours 6, 15).
- `help_result_holds_section_keys_settings_and_other_sections_in_order`,
  `help_result_cuts_a_section_at_6000_characters_and_names_the_offset`,
  `help_result_reports_a_remapped_key_and_an_unbound_one`,
  `help_result_says_when_the_keymap_differs_from_the_defaults` (behaviours 11, 12).
- `help_result_never_holds_a_free_text_setting`: every setting of `configTables()` is classed as
  closed or free, and an unclassed setting fails the test (behaviour 13).
- `vimma_help_definition_fits_its_size_in_both_profiles`,
  `vimma_help_schema_names_no_address_path_or_tab` (behaviour 17, decision 6).
- `help_command_completes_sections_best_first`, `help_without_words_shows_the_key_list`,
  `guide_without_words_opens_the_contents` (behaviours 3 to 5).
- `source_lines_are_built_from_the_calls_not_the_reply` (behaviour 16).
- The check for Vimma's own text covers the new modules' strings (behaviour 21).

Mochitests (`tests/browser/`):

- `browser_vimma_guide_page.ts`: `help_words_opens_the_matching_section`,
  `a_section_link_stays_in_the_page`, `the_page_never_opens_in_the_agent_workspace`,
  `the_page_makes_no_request`, `the_tutor_links_open_the_page` (behaviours 4, 7 to 9).
- `browser_vimma_agent_help.ts`, with the scripted provider:
  `a_help_call_runs_without_a_grant_or_a_question`, `a_help_call_runs_with_mcp_off`,
  `the_transcript_names_the_section_and_gx_opens_it`, `a_cli_conversation_is_not_offered_the_tool`,
  `nothing_of_the_guide_loads_before_the_first_use` (behaviours 1, 10, 14, 16, 18).

e2e (`tests/e2e/`): `guide-section`, which runs `:help` with words and screenshots the page in the
built-in palette and with Omarchy.

The bench (`tools/agent-bench`): a `help` task set of questions about Vimma, scored by whether the
reply names the right key or setting, for each model the guide lists (behaviour 20).

## Docs and changelog

- `docs/guide.md`: "The command line" gains `:help <words>` and `:guide`; "Vimma's own agent"
  gains a part on asking about Vimma, what is sent to a provider, and which models the bench
  showed can answer; "Features at a glance" gains a line.
- `docs/limits.md`, "Vimma's own agent": answers come from one section at a time; an agent CLI
  is not offered the tool.
- `docs/security/12-agents-mcp-built-in-agent.md`: the rule of "Security and privacy".
- [tutor](tutor.md) gets a `(Since changed: …)` note at its behaviour 17.
- Changelog, from the squash subjects: "`:help <words>` opens the guide's matching section, from
  the build" and "the built-in agent answers questions about Vimma from the guide".

## Delivery

1. The index, the search and `tools/sync-docs.ts`, with the question fixture; the measured
   change in the package's size goes in the pull request. No user-visible change.
2. `about:vimma-guide`, `:help <words>`, `:guide` and the tutorial's links, behind the flag.
3. `vimma_help` in the built-in agent with its step and source lines, behind the flag; the
   security rule and its review.
4. The bench's `help` set and its results in the guide; the flag is removed.

Each delivery is tested and mergeable alone. Deliveries 3 and 4 change the built-in agent, so
they stop at ready for a try in a real build before they merge.

## Open questions

1. **How does the agent find the answer?**
   - (a) A word search over sections as a tool (decision 3): deterministic, testable, no
     dependency, about 1,500 tokens a result; it misses a question that shares no word with the
     section.
   - (b) The whole guide in the context: no retrieval to get wrong, but about 188,000 tokens, more
     than a local model holds.
   - (c) The heading list in the system text and a tool that reads by number: the model picks the
     section itself, at 1,200 tokens in every request of every task.
   - (d) An embedding index: finds reworded questions, but needs a second model and a new
     dependency.
   - Recommendation: (a), with the question fixture as the measure; add synonyms to the index
     where the fixture shows a miss.
2. **Which conversations offer the tool?**
   - (a) Every conversation of the built-in agent: a question works wherever it is asked, at the
     cost of one definition (at most 300 characters) in each request.
   - (b) A help conversation only, opened by a command, which offers `vimma_help` and no page
     tool: a fixed prompt of about 500 tokens in place of 2,000 (`core`) or 11,000 (`full`), so a
     local model answers in seconds, but a second kind of conversation to explain.
   - (c) Both.
   - Recommendation: (a) now. Add the help conversation only if delivery 4's bench shows that a
     local model on the `core` profile answers too slowly or picks the wrong tool.
3. **What does `:help <words>` do?**
   - (a) Opens the bundled section in `about:vimma-guide`, with no model (decision 11).
   - (b) Opens the guide's page on the web at the anchor: no new page to build, but it needs the
     network and shows another version's guide.
   - (c) Opens the chat window and sends the words as a question: an answer in words, but it needs
     a provider, costs tokens and waits for a model.
   - Recommendation: (a).
4. **Which command names?**
   - (a) `:help <words>` only. (b) `:guide` only, leaving `:help` as the key list. (c) Both, with
     `:guide` alone opening the contents.
   - Recommendation: (c), because `:help <topic>` is where a keyboard user looks first, and the
     contents need a name of their own.
5. **Which of the user's settings may a result hold?**
   - (a) None: descriptions and defaults only. (b) Closed values only: booleans, numbers and
     fixed words (behaviour 13). (c) Every value.
   - Recommendation: (b). (c) would put workspace names, routes and endpoints in front of a model
     that a page can steer; (a) cannot answer "why does this not happen for me".
6. **Do agent CLIs and MCP agents get the tool?**
   - (a) No: the built-in agent's model providers only. (b) An agent command and a
     `vimma-ctl mcp` tool, so every agent can ask.
   - Recommendation: (a). An MCP agent's tool list is fixed and every tool costs each of its
     requests; such an agent can read the public guide. Revisit if agent CLI users ask.
7. **Is splitting the guide a prerequisite?**
   - (a) No split first. The index is keyed by file and anchor, so a later split changes only the
     generator's file list.
   - (b) Move "Agent workspace" (4,153 lines, 42 % of the guide) to its own document first. It
     moves 77 anchors (37 of level 4, 40 of level 5) to another file: links inside the guide and
     from other documents are rewritten in the same change, links from released notes and issues
     land on the guide's top,
     and vimma.dev's build fails at its next release sync until `docs-pages.ts` reads the new
     file. `GUIDE_URL` has no anchor and is unaffected.
   - (c) Split the guide by topic into a page for each top-level section: the same costs for
     every anchor.
   - Recommendation: (a). Retrieval depends on a section's size, not on its file, so the split
     does not improve answers. Do (b) as a documentation change of its own, after delivery 1, when
     the index's anchor test can prove that no link of the build broke.
8. **Does the bundled guide follow the rule against naming other programs?**
   - (a) No: the guide is documentation shown as written, and only the strings Vimma adds around
     it are checked (decision 15). (b) Rewrite the guide without the names, against its voice
     rule. (c) Remove the names while bundling, which leaves sentences that no longer read.
   - Recommendation: (a).
9. **Which documents does the build carry?**
   - (a) The guide only. (b) The guide and `docs/limits.md`, which answers "why does this not
     work". (c) Also `docs/security/` and the specs, which are written for contributors and are
     several times the guide's size.
   - Recommendation: (b).
10. **Do the tutorial's guide links open the bundled page?**
    - (a) Yes (behaviour 9): the tutorial then makes no request at all. (b) No, they keep opening
      the guide on GitHub.
    - Recommendation: (a).
