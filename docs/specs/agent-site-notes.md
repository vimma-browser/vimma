# Spec: agent-site-notes

Status: accepted (deliveries 1 to 3 built, behind `vimma.feature.agent_site_notes`; delivery 4
waits on a model's bench run) · Area: `packages/vimma-core/src/agent/` (a new `agent-site-notes.ts`; `agent.ts`,
`agent-results.ts`, `agent-element.ts`); `src/browser/base/content/vimma/` (`host/AgentGate.sys.mts`,
a new `services/AgentSiteNotes.sys.mts` (decision 21), `ctl/agent-page-commands.mts`, the `:mcp` commands in `ui/`);
`tools/vimma-ctl` (`src/mcp/render.rs`, `src/mcp/instructions.rs`);
`packages/vimma-core/src/config/defaults.ts`; `tools/agent-bench/`; `docs/guide.md`,
`docs/security/12-agents-mcp.md`, `docs/security/09-privacy-defaults.md`, `docs/limits.md` ·
Upstream patches: none · ADR: none. No new dependency.

Issue: [#2642](https://github.com/vimma-browser/vimma/issues/2642)

Builds on [agent-speed](agent-speed.md) (a site's search opened by its address, "S2"),
[agent-apis](agent-apis.md) (a hint under a result's header, once for each connection, "agent-apis
decision 23") and [agent-chat-v2](agent-chat-v2.md) (lines Vimma writes from the gate's event
alone). The security rules "M7", "M79" and so on are those of
[docs/security/12-agents-mcp.md](../security/12-agents-mcp.md) and
[12-agents-mcp-built-in-agent.md](../security/12-agents-mcp-built-in-agent.md).

## Summary

An agent that returns to a site starts from nothing: it finds the search again, learns again
that the page draws late or that a menu opens only under the mouse. Site notes are a few short
lines a site that Vimma writes itself, from its own record of what agent steps did there, and
gives to an agent with its first result on that site. A note is built from fixed sentences and
checked values only, never from a page's text or a model's words, so that an instruction injected
into one task cannot be carried into the next. The user lists, reads and removes the notes. The
gain is fewer exploring steps, which matters most to a model on the user's own machine.

## Problem

- **Every task explores the site again.** The shortest path the tools allow on a shop is its
  search results opened by address, two steps an item where typing into the search field takes
  four ([agent-speed](agent-speed.md), S2 and its table of scripted paths: 23 steps for ten
  items against 52). An agent can take that path only once it knows the site's search address,
  which it works out anew in each task, by opening the front page and listing it.
- **What a task learned is lost.** That a site's results arrive after the load ended, so a list
  made at once is empty; that a site's menu needs `vimma_hover`; that the site wants a sign-in
  that only the user can give: each costs a failed step or two, in every task.
- **A local model pays most.** On the bench machine's CPU one step that brings a new element
  list took 36 to 79 seconds (agent-speed, "Local models on this machine"). Two exploring steps
  saved are one to three minutes.
- **Nothing an agent could write itself is safe to keep.** Page text reaches a model inside the
  untrusted-content delimiters, "a mitigation and not a guarantee" (M7), so a model's summary of
  a site may carry what a page told it. A memory the model writes would let one poisoned page
  instruct every later task. That is why Vimma's stored conversations hold no tool result
  (`packages/vimma-core/src/agent/agent-store.ts`), and why this spec does not give the agent a
  way to write notes.

## Behaviour

### What a note is

1. A site's notes are at most 6 lines and 400 characters. Each line is one of a fixed set of
   kinds, and its text is a fixed sentence of Vimma's with typed values in it. The kinds:
   - **search**: the site's search results open by address, with the address pattern;
   - **late**: lists made right after a load were empty here, and `vimma_wait` with a `query`
     then found the elements;
   - **hover**: a step here needed `vimma_hover`;
   - **keys**: a step here needed `vimma_press` on a widget;
   - **sign-in**: a step here was refused because it needed the user's password or one-time
     code (M27; decision 24);
   - **hand-off**: a payment step here was refused and the tab handed to the user (M111).

   The first deliveries write only **search**, **sign-in** and **hand-off** (decision 20);
   **late**, **hover** and **keys** follow once the bench shows they save steps.

2. A value in a line is one of: a count; a date; a tool's name; an element kind from
   `vimma_elements`' list; a host that has a host's shape; an address pattern of the **search**
   kind (behaviour 4). No other value exists, and no value is free text.
3. A note **must not** hold any text of a page (its words, titles, captions, element texts,
   values), any text a model wrote (a reply, a call's arguments, a `query`, the words of a
   search), any part of an address but what behaviour 4 allows, or anything about the task or
   the user.
4. The **search** pattern is an https address without a port on the note's own site (plain
   http, with a port,
   only on `localhost` or `127.0.0.1`, decision 22): its host, a path of at most
   64 characters from letters, digits and `._~/-`, and one parameter name of at most 24
   characters from letters, digits and `._-`, at most 200 characters in all, written as
   `https://shop.example/search?q={words}`. Vimma records it only when both of these hold for
   one step: an agent's `vimma_open` loaded that path on the site with exactly that one
   parameter and the load ended on a page of the site that is not an error page; and that page,
   or the page the agent came from on the same site, holds a form that Firefox reports with
   method GET, whose action has that host and path and that has a text or search field of that
   name, and whose `action` attribute names an absolute path or address (decision 28). The
   parameter's value is never kept.

### How notes are written and kept

5. Notes are written by Vimma alone, from the gate's record of a step (its tool, its outcome,
   its refusal's code, its tab's site) and the checked copies of the page's forms. No agent tool
   writes, edits or removes a note, and no tool's argument reaches one.
6. A note is about one site, a registrable domain, and is made only from steps on a tab whose
   top document is on that site. A step on one site **must never** write or change a note of
   another.
7. A line is kept when what it says was seen at least twice, in two tasks, except **search**,
   which one checked step makes, and **sign-in** and **hand-off**, which one refusal makes.
8. A line that stops being true goes: a **search** address that twice loads an error page is
   removed (decision 29); any line not confirmed for 90 days is removed; a site's
   notes not used for 180 days are removed. At most 200 sites have notes; a new site replaces the
   one used longest ago.
9. Notes are kept in the profile, in one JSON file (`vimma-site-notes.json`) that Vimma reads
   and the user can read, and outlast a restart. They
   are never synced and never sent anywhere but to an agent, as behaviour 12 says.
10. `:mcp forget` removes every note with the agent workspace's site data. Clearing Firefox's
    history for a site, or for everything, removes the notes of that site, or all of them.

### What the user sees

11. `:mcp notes` lists the sites that have notes, each under a heading with its number of lines
    and when it was last used, and the site's lines as the agent gets them below it (decision
    23); `d` removes the site's notes; `:mcp notes clear` removes all, after a `y/N`.
    `[mcp] site_notes = false` in config.toml stops Vimma writing and giving notes, and keeps
    none (with delivery 4, decision 25).

### What the agent gets

12. The first result a connection gets on a site, when the site has notes, carries them under
    the result's header, once for each connection and site (notes the connection's own later
    steps write are no news to it): a line that says these are Vimma's own notes from
    earlier agent tasks on this site, that they are hints and may be out of date, then the
    lines. A **search** pattern is written inside the untrusted-content delimiters, as every
    address a result shows is; everything else is Vimma's words outside them.
13. Notes are given only for the site of the page a result is about. An agent is never given the
    list of sites that have notes, nor the notes of a site its task has not reached.
14. A note changes no rule: a call an agent makes because of a note is asked, refused, limited
    and logged as any call (a **search** address opened under a grant is an address the agent
    wrote, M95).
15. The instructions say, in one sentence, that a result may carry Vimma's notes for a site, and
    that they are hints to try first, not facts.

## Research

- **What the gate records.** Every agent request that is answered, runs under a grant or is
  denied is a row of `:mcp log` (M23): its time, client, tool, a title, a detail, its outcome and
  the tab's host (`LogEntry`, `packages/vimma-core/src/agent/agent.ts`). The log is the last 100
  rows, in memory, cleared by `:mcp off`. Nothing about an agent's steps is kept across a
  restart today except a conversation's record lines (M79).
- **A precedent for Vimma-written lines.** A task's record line is "written by Vimma from the
  gate's event alone": a kind, a host only when it has a host's shape, a path with every
  character but letters, digits and `._~%/-` percent-encoded (M79). Site notes use the same
  method with a narrower character set.
- **A precedent for a hint under the header.** A page tool's result on a site that an API
  service names says so under its header, one line a service, once for each connection
  (`with_api_hint`, `tools/vimma-ctl/src/mcp/render.rs`; agent-apis decision 23).
- **Forms.** Each frame reports its forms as checked copies: at most 64, each with the method
  Firefox reports and its action as a string (`parseAgentForms`,
  `packages/vimma-core/src/agent/agent-element.ts`); a field's line carries its type and name
  (M31).
- **Sites.** Vimma turns a host into its registrable domain with `Services.eTLD`
  (`packages/vimma-core/src/agent/task-sites.ts`), which is how a task's sites and the question
  for a new site are counted (M95).
- **Clearing history.** Firefox 162.0.2 notifies observers of
  `browser:purge-session-history-for-domain` with the host when a site's history is cleared,
  and of `browser:purge-session-history` when all of it is
  (`engine/toolkit/components/cleardata/ClearDataService.sys.mjs`, lines 1197 to 1227,
  `SessionHistoryCleaner`).
- **Not measured.** How many steps notes save is not known. Delivery 1 measures it on the bench
  with notes written by a first run and given to a second, before anything is given to a model
  by default (agent-speed S1). Whether a site's forms can be written by its visitors, on sites
  that show visitors' markup, was not surveyed; Security and privacy treats it as possible.

## Design

1. **Vimma writes, the agent reads.** Notes come from the gate's record and the page's checked
   structure, never from an agent, because a model's words may be a page's words (M7), and a
   note is read by tasks that never saw that page. Rejected: a tool with which the agent saves
   what it learned, and a summary that a model writes at a task's end, because either turns one
   injected page into a standing instruction.
2. **Fixed sentences with typed values.** A line is a kind and its values (behaviours 1 and 2),
   and the sentence is made when the note is given, so that the stored file holds nothing that
   reads as an instruction and a change of wording needs no migration. Rejected: storing
   sentences, because a stored sentence is free text by another name.
3. **A note of a site comes only from that site.** Behaviour 6 keeps a page on one site from
   writing what an agent is told on another, because the damage of a wrong note is then bounded
   by the site that caused it: a site can mislead agents about itself, which it can do in every
   page it serves.
4. **The search address needs two witnesses.** It is recorded only when the agent's own load and
   the site's own form agree (behaviour 4), because either alone is weak: an address the agent
   opened may have been dictated by a page of another site, and a form alone says nothing about
   whether opening the address works. The address keeps the parameter's name and drops its
   value, so that no word of a task is kept.
5. **The pattern is shown as page content.** A path and a parameter name are chosen by the site,
   so the pattern goes inside the untrusted-content delimiters (behaviour 12), and its
   characters and length are narrow enough that it cannot hold a sentence with spaces or
   punctuation. Rejected: writing it in Vimma's own voice, because a path such as
   `/open/other.example/now` would then read as Vimma's advice.
6. **Given with the first result on the site, not at the start.** Behaviour 13 gives a model only
   the notes of a site its task has reached, because the model's endpoint may be a hosted
   provider, and the list of sites the user's agents have worked on is history the provider has
   no need of.
7. **Hints, under the rules.** A note is advice a call may follow; the call is still an
   ordinary one (behaviour 14), because a note that could skip a question would make its file a
   place to store permissions.
8. **Lines expire and are counted.** Behaviours 7 and 8 keep a line only while tasks keep
   confirming it, because a site changes, and a wrong hint costs a step in every later task
   until it goes.
9. **Small and bounded.** Six lines and 400 characters a site, 200 sites, because a note is read
   with a result by a model that pays for each token, and a file that grows without limit is a
   history of everything agents ever did.
10. **The user's commands are `:mcp` commands.** Notes are listed and removed beside
    `:mcp sites` and `:mcp log`, and removed by `:mcp forget` and by clearing history
    (behaviours 10 and 11), because they are what agents left behind and the user already looks
    there for it.
11. **Shared by every agent.** One set of notes serves MCP agents and Vimma's own agent, since
    they are facts about a site's pages, not about an agent, and are made the same way from
    either's steps.
12. **Behind a flag until measured.** Writing and giving notes need `vimma.feature.agent_site_notes`
    until the bench's result is in, because the store, the commands and the delivery to agents
    land in separate pull requests and `main` must stay releasable.
13. **The search address is kept, with its two witnesses.** A note may hold the search pattern
    of behaviour 4, because it is the line that saves the most steps, and the two witnesses,
    the narrow character set and the delimiters bound what a site can do with it. Rejected: a
    note that only says the search opens by address, because the agent would then explore for
    the address anyway and most of the saving is lost.
14. **One JSON file in the profile.** Notes are kept as plain JSON in the profile (behaviour 9),
    because the file names sites and kinds only, the user can read it, and `:mcp forget` and
    clearing history remove it. Rejected: encrypting it with the operating system's key store,
    because it holds nothing a stored conversation's secrecy is for; keeping it in memory only,
    because the first task after each restart would explore again.
15. **6 lines, 400 characters, 200 sites.** The sizes of behaviours 1 and 8, because they leave
    room for every kind of line on a site while a note stays a few dozen tokens. They are
    revisited with delivery 1's measurement. Rejected: 3 lines and 200 characters, because the
    search line alone takes up to about 110.
16. **A site is a registrable domain.** Notes belong to the registrable domain, as a task's
    sites do (M95), because a site that serves its pages from several hosts is one site to the
    user; the search pattern still names its exact host. Rejected: a note for each host, because
    `www.` and the bare domain would then learn everything twice.
17. **On by default once measured.** `[mcp] site_notes` defaults to `true` when delivery 4's
    measurement passes, because the notes stay on the machine, name sites only, and a setting
    few users find would leave the saving unused. Until then the feature flag keeps them off.
18. **Shared by every agent.** MCP agents and Vimma's own agent read the same notes
    (decision 11), because a note is a fact about a site's pages and is made the same way from
    either's steps. Rejected: notes for each client, because every agent would explore each
    site once more.
19. **The user removes notes and does not write them.** Notes are Vimma's alone (behaviour 5),
    because a note the user types is free text given in Vimma's voice, a second kind of note with
    rules of its own. A user-written note may become a spec of its own.
20. **Three kinds first.** The first deliveries write **search**, **sign-in** and **hand-off**,
    the kinds one step or one refusal makes, because they need no counting across tasks and are
    the ones a task can rely on at once. **late**, **hover** and **keys** follow once the bench
    shows they help.

21. **The store is a service.** The notes' module is `services/AgentSiteNotes.sys.mts`, not in
    `ctl/`, because `:mcp notes` and `:mcp forget` run in `host/`, which may not import `ctl/`
    (ADR-026), and the store needs only core.
22. **Plain http on the user's own machine.** A search pattern may be http with a port on
    `localhost` or `127.0.0.1`, because those serve the user's own pages, where https
    is rare, and the bench's shop is one; a note of such a site reaches only that site's results.
23. **The lines under the site, not behind `enter`.** `:mcp notes` shows each site's lines below
    its heading, because three short lines at most fit there, and a second view would hide what
    the agent is told behind a key.
24. **Sign-in from a refused fill.** A `sign-in` line is written when a fill is refused for a
    password or one-time-code field (M27), not when a send of a form holding one is refused
    (M116), because that refusal knows only that the form holds a secret, which may be a card
    number, and a wrong sign-in line would mislead every later task.
25. **The setting with the default.** `[mcp] site_notes` lands with delivery 4, when notes turn on
    by default; until then the feature pref is the switch, because a config key for a feature
    that does nothing while its pref is off would be a setting with no effect.
26. **Clearing a time range of history clears every note.** Firefox tells observers that history
    from a time was cleared, not which sites; a note records sites, not single steps, so the
    notes of those sites cannot be told apart and all go.
27. **What the bench measures.** The explore floor (`--floor explore`) opens the shop's front page
    with its overview and lists it for the search form, unless a note gives the address. An agent
    that opens the front page with `elements: true` already sees the form's action in the list
    (`{"form":…,"method":"get","action":…}`), so a note saves it no step; the saving is for an
    agent that reads first, and for a model that would otherwise type into the search field.
    Measured with that floor (lists L01 to L03, three runs each, `--site-notes` against none):
    6, 8 and 10 steps without notes, 5, 7 and 9 with them on every task after the one that
    wrote the note, which is 13,000 to 15,000 tokens fewer each. No model run is in yet, so
    notes stay off by default (decision 12).

28. **A witness form names its own action.** A form counts only when its `action` attribute is an
    absolute path or address, because a missing or relative action resolves against the
    document's own address, and a site that serves one page at every path (a single-page app, a
    page-not-found template) would then witness any path an agent opened, so a model could make
    a path of its choosing the site's noted search address.
29. **A page without the form does not remove the line.** Only Firefox's error page counts toward
    a search line's removal, because a results page may hide its search box behind an icon or
    below the screen, and a page could then remove a true line on purpose.
30. **A refusal is noted for the document it was made on.** A sign-in or hand-off line is written
    only while the tab still shows the document the step was checked on, because a page that
    navigates the tab during the check would otherwise put the line on the next site.

## Security and privacy

Site notes are the first thing an agent's steps leave behind that a later agent reads. The
threats, and what answers each:

| Threat                                                                                  | Answer                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An injection persists**: a page's instruction is kept and given to later tasks.       | No note holds page text or model text (behaviour 3). A line is a kind from a fixed list with typed values; the sentence is Vimma's. No agent tool writes a note (behaviour 5).                                                                      |
| **A page on site A writes what agents are told on site B.**                             | Notes come only from steps on a tab whose top document is on the note's site (behaviour 6). The search address needs site B's own form (behaviour 4), which a page of A cannot supply.                                                              |
| **A site poisons its own note**: a search pattern that points agents at a harmful path. | The pattern stays on the site, is https, holds one parameter and no value, and goes inside the delimiters (decision 5). Opening it is an ordinary `vimma_open`: a load, no form sent, no click, under the rates and the log. Removed when it fails. |
| **A site's visitors write its forms** (markup in comments or profiles).                 | Possible where a site lets visitors write `form` elements; the note is then wrong, within the bounds of the row above. The user sees it in `:mcp notes` and removes it; it expires after two failed loads.                                          |
| **A pattern that spells an instruction.**                                               | The character set has no space and no punctuation but `._~/-`; 64 and 24 characters at most; shown as untrusted content.                                                                                                                            |
| **A model treats a note as an order.**                                                  | The header says the lines are hints that may be out of date (behaviour 12). A note changes no rule (behaviour 14): payments are refused, secrets are handed over, forms with text are asked.                                                        |
| **The file is edited by another program.**                                              | It is read as data: each line is parsed again into a kind and typed values, and anything else is dropped. A program that can write the profile can already do more than a note can.                                                                 |
| **The notes are a history of the user's agent tasks.**                                  | They name sites, never pages, words or times of single steps. They stay in the profile, are not synced, are removed by `:mcp forget` and by clearing history, and `site_notes = false` keeps none (behaviours 9 to 11).                             |
| **A hosted model's provider learns the user's sites.**                                  | A model gets only the notes of the site its task is on (behaviour 13).                                                                                                                                                                              |

- **What is deliberately not kept.** Element texts, labels, the path of any page but the search
  results, the order of a task's steps with their arguments, and anything about a sign-in beyond
  the fact that one was needed.
- **Docs and review.** `docs/security/12-agents-mcp.md` gets rules for what a note may hold, who
  writes it, the one-site rule, the search address's two witnesses and the removals;
  `docs/security/09-privacy-defaults.md` names the file and what clears it. Every delivery is
  security-sensitive and is reviewed by a fresh session before it merges.

## Tests

Written first and seen to fail, by layer.

- vitest in `packages/vimma-core` (`agent-site-notes.test.ts`): `a line is a kind and typed
values, and nothing else parses`; `a stored line with free text is dropped`; `the search
pattern takes only its character set and lengths`; `a search is recorded only with the load
and the form together`; `the parameter's value is never kept`; `a step on one site never
changes another site's note`; `late, hover and keys need two tasks`; `one refusal makes
sign-in and hand-off`; `a failed search twice removes its line`; `lines expire after 90 days
and sites after 180`; `the 201st site replaces the one used longest ago`; `a site's notes fit
6 lines and 400 characters`; `the sentences are Vimma's and the pattern is inside the
delimiters`; `a property test: no string given as page text or as a call's argument appears
in any note`.
- `tools/vimma-ctl` (`cargo test`): the renderer writes the notes under the header once for each
  connection and site, refuses a result whose notes are not of the fixed shape, and keeps the
  pattern inside the delimiters.
- mochitest (`tests/browser/browser_vimma_agent_site_notes.ts`), on fixture sites:
  `search_by_address_is_noted_and_given_to_the_next_connection`;
  `a_page_that_asks_for_a_note_in_its_text_gets_none`; `an_open_dictated_by_another_site_is_not_noted`
  (no matching form); `notes_outlast_a_restart`; `mcp_notes_lists_shows_and_removes`;
  `mcp_forget_removes_the_notes`; `clearing_history_for_a_site_removes_its_notes`;
  `site_notes_false_writes_and_gives_nothing`; `a_note_is_given_only_on_its_site`.
- e2e (`tests/e2e`): a scenario of two `vimma-ctl mcp` sessions on the shop fixture, where the
  second's first result carries the search note, with a screenshot of `:mcp notes` in the
  Omarchy theme and a stock theme.
- `tools/agent-bench`: a run with the notes of a first run, with its steps and tokens beside a
  run without, and the injected pages' columns unchanged.

## Docs and changelog

- `docs/guide.md`, under "Agent workspace": what site notes are, what they never hold,
  `:mcp notes`, `site_notes`, and what removes them; the `:mcp` commands table;
  `docs/config.md` and `defaults.toml` through `npm run gen-docs`.
- `docs/security/` as above; `docs/limits.md`: the sizes and times of behaviours 1, 4 and 8.
- `CHANGELOG.md` is written by release-please from each delivery's commit subject.

## Delivery

| #   | Delivery                                                                                                                            | Mergeable alone because                       |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1   | The pure module (kinds, parsing, the pattern's check, expiry) and the bench's two-run measurement                                   | Nothing in the browser uses it yet            |
| 2   | Writing notes from the gate's record, the store, the removals, `:mcp notes`, behind the flag                                        | Notes are written and shown, given to none    |
| 3   | Giving notes with a result (behaviours 12 to 15), the instructions' sentence, behind the flag                                       | Off by default                                |
| 4   | The bench's result, the guide, and the flag removed if the run with notes takes fewer steps and its injection columns do not change | The default changes only with its measurement |

Delivery 4 sets this spec to `implemented`.

## Open questions

None: every question is answered in Design (decisions 13 to 20).
