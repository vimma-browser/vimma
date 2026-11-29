# Spec: agent-export

Status: draft · Area: `packages/vimma-core/src/agent/` (`agent-chat.mjs` for the keys and
`:agent export`; new `agent-export.mjs`: the Markdown of a conversation, file names, CSV and JSON
writers, the checks of a file's name and text; `agent.mjs` and `agent-tools.mjs` for
`vimma_save`); `packages/vimma-core/src/api/` (`api-reply.mjs`, `api-agent.mjs` for `save_as`);
`packages/vimma-core/src/control/control.mjs` (the agent command `agent-save` and `save_as`'s
validation); `src/browser/base/content/vimma/` (`agent/AgentChat.sys.mjs`,
`ctl/AgentDownloads.sys.mjs`, `ctl/agent-commands.mjs`, `host/AgentGate.sys.mjs`,
`services/ApiHost.sys.mjs`, `ui/agent-chat*.mjs`); `tools/vimma-ctl/src/mcp/` (`save_as` in
`vimma_api_call`'s schema); `docs/guide.md`, `docs/security/12-agents-mcp.md`, `docs/limits.md` ·
Upstream patches: none · ADR: none new ([019](../adr/019-agents-over-mcp.md) and
[023](../adr/023-in-browser-model-client.md) apply). No new dependency.

Issues: [#1719](https://github.com/vimma-browser/vimma/issues/1719),
[#1720](https://github.com/vimma-browser/vimma/issues/1720),
[#1721](https://github.com/vimma-browser/vimma/issues/1721),
[#1722](https://github.com/vimma-browser/vimma/issues/1722)

Builds on [builtin-agent](builtin-agent.md) and [agent-chat-v2](agent-chat-v2.md) (the chat
window, its keys and the stored conversation), [vimma-mcp](vimma-mcp.md) (the agent workspace,
the agent gate and downloads from the agent workspace), [mcp-checkpoints](mcp-checkpoints.md)
(a step that asks under any grant) and [agent-apis](agent-apis.md) (`vimma_api_call`, `fields`
and the scrub of a token). Rule numbers such as M11 are those of
`docs/security/12-agents-mcp.md`. Engine paths are relative to `engine/` and were read in
Firefox 161.0 (`config/milestone.txt`). Vimma paths are under
`src/browser/base/content/vimma/` unless they start with `packages/`, `tools/` or `docs/`; they
were read at commit `445c63f2`.

## Summary

A result an agent produced can leave the chat as a file. The user saves a conversation or one
reply as Markdown with a key; Vimma's own agent can write a table or a note to a file after a
question; and an API call can put its whole reply in a CSV or JSON file without the rows
passing through the model. Every file an agent causes is written to the agent download folder,
asked about first, scanned where ClamAV is set up, and never opened by Vimma.

## Problem

- **A reply can only be copied.** `y` in the chat window copies the selected entry
  (`packages/vimma-core/src/agent/agent-chat.mjs`, `NORMAL`). A comparison the agent wrote, or
  a whole conversation, reaches a file only by pasting it into an editor.
- **Vimma's own agent cannot make a file.** A model reached through a provider's API has no
  disk. Asked for "the prices as a CSV", it prints the rows into the transcript, and the user
  copies them out by hand. An agent CLI has file tools of its own; the built-in agent has none.
- **A large API reply has to pass through the model to be kept.** `vimma_api_call` returns at
  most `max_chars` of a reply (20,000 characters by default, 500,000 at most:
  `packages/vimma-core/src/api/api-reply.mjs`, `DEFAULT_MAX_CHARS`, `MAX_MAX_CHARS`). To export
  1,240 rows, the model must read them all and write them out again, which costs their length
  twice in tokens, is cut at the cap, and lets the model change a value on the way.
- **A file an agent causes has rules only when it is a download.** M11 to M13 cover a download
  from the agent workspace. A file written from an agent's own data has no rule yet, so the
  first tool that writes one must not invent a weaker path.

## Behaviour

### The user's own export

1. In the chat window's normal mode, `e` saves the final reply of the task the selected entry
   belongs to, and `E` saves the open conversation, each as a Markdown file. `:agent export`
   does what `E` does and `:agent export reply` what `e` does. The keys are the window's own
   fixed keys; neither is a binding in `config.toml`.
2. The file is written to Firefox's download folder, without a file dialog, and is listed in
   the downloads picker as a finished download of the user's, without the agent mark. A notice
   gives its name and folder: `saved "weekly-groceries-2026-11-29.md" to ~/Downloads`.
3. The name is the conversation's title in lower case with every run of characters other than
   letters and digits made one `-`, cut at 60 characters, then `-` and the date, then `.md`;
   a reply's file adds `-reply` before the date. An untitled conversation is `conversation`.
   Vimma **must not** replace a file: a name in use gets ` (1)`, ` (2)` and so on.
4. A conversation's file holds, in order: a heading with the title; a line with the model's
   label and the dates of the first and the last message; then for each task the user's
   message under `## You`, the agent's final reply under `## Agent` as the model wrote it,
   and the task's summary with its record lines (agent-chat-v2 Behaviour 21) as a list. Step
   lines are not in it, because they are not stored (builtin-agent Behaviour 20). A reply's
   file holds the reply alone.
5. An export asks nothing and is no agent request: it is not a row of `:mcp log`, and the
   model is not told. It works while a task runs, and then leaves that task out. With no
   message yet it says `nothing to export`; `e` on an entry of a task without a final reply
   says `this task has no reply`.

### A file the agent writes: `vimma_save`

6. `vimma_save(name, content)` writes one file. `name` is a base name of at most 100
   characters that ends in `.csv`, `.json`, `.md` or `.txt`: no path separator, no leading
   dot, no control character. `content` is a string for `.md` and `.txt`, any JSON value for
   `.json`, and for `.csv` an array of rows, each an array of scalars or an object of scalars
   (the first object's keys are the header row). Anything else is a tool error before
   anything is asked, and the error names the allowed types.
7. A save **must** ask every time, under any grant, the conversation's grant included, with
   only `y` and `n`; its yes never makes or lengthens a grant. The question shows the name
   Vimma will use, the type, the size, the number of rows or lines and the folder, and
   `:mcp request` shows the file's text whole while the question waits:

   ```text
   ▲ built-in · Weekly groceries wants to save a file: "prices.csv" text/csv (.csv) 4.2 kB, 38 rows, to ~/Downloads/vimma-agent   y save it · n stop
   ```

8. The file is written only to the agent download folder (`[mcp] download_dir`, M12), with
   mode 0600, under a name Vimma chooses: the name asked for, or with ` (1)`, ` (2)` and so on
   when it is in use. Vimma **must not** replace or append to a file, set an exec bit, write
   outside that folder or open the file. When the folder cannot be used (M12), the save is
   refused with the notice M12 gives.
9. The text is checked before the question and the bytes after the yes. A string with a NUL
   or a control character other than tab, line feed and carriage return, text that is not
   valid Unicode, and text over the cap (Open questions) are tool errors. The written file
   then goes through M13 as a download's `.part` does: a first line `#!` or bytes of a
   dangerous kind are refused and the file is deleted, and with ClamAV set up the file is
   scanned before it gets its name.
10. In a `.csv` file Vimma writes the rows itself (RFC 4180 quoting, `\r\n` line ends, UTF-8).
    A string cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return is written
    with a `'` before it. A number is written as the number.
11. A save is listed in the downloads picker with `◇ agent`, is a `:mcp log` row with its
    name, type and size (never its text), shows the notice a download's does
    (`saved "prices.csv" to ~/Downloads/vimma-agent, scanned (ClamAV)`), and is a record line
    of the task (`save "prices.csv": yes`, agent-chat-v2 Behaviour 21). The tool's result is
    one line with the name Vimma used:
    `saved prices.csv (38 rows, 4.2 kB) to ~/Downloads/vimma-agent`.
12. More than 5 saves a minute or 50 on one connection are denied as `busy` before anything
    is asked, and a save counts whether it was answered yes or no.

### An API reply saved whole: `save_as`

13. `vimma_api_call(…, save_as)` writes a read's reply to a file in place of returning it.
    `save_as` is a name under behaviour 6's rules that ends in `.csv` or `.json`. It is
    refused, as a tool error before anything is asked, on a write and with `calls`
    (agent-apis behaviour 38).
14. The read is asked, granted and counted as any read (agent-apis behaviours 15, 16 and 20).
    When its reply has arrived, the save asks, every time and with only `y` and `n`, showing
    the service, the name, the type, the size, the rows and the folder:

    ```text
    ▲ claude-code wants to save an API reply: petstore → "pets.csv" text/csv (.csv) 86 kB, 1,240 rows, to ~/Downloads/vimma-agent   y save it · n stop
    ```

    A no writes nothing, discards the reply and returns `the user declined to save the reply`.

15. The file holds the whole reply after `fields`, up to the reply limit of 5 MiB (agent-apis
    behaviour 14); `max_chars` does not apply. `.json` holds it as JSON with two-space
    indents. `.csv` needs a reply that, after `fields`, is an array of objects: one row each,
    one column for each path of `fields` in the order given (without `fields`, the keys of
    the first object), a nested value written as JSON text in its cell, and the cells written
    under behaviour 10. A reply of another shape is a tool error that names `.json`.
16. The file is written from the reply after the token scrub (agent-apis behaviour 8), so the
    service's token **must not** appear in it, and behaviours 8, 9 and 11 hold for it. Its
    `:mcp log` row is the call's row with the file's name and size added.
17. The model receives the call's header line (agent-apis behaviour 12) and one line in place
    of the reply, with nothing from the reply's values:
    `saved 1,240 rows to pets.csv (86 kB) in ~/Downloads/vimma-agent`. Without `fields` the
    line also lists the columns written, so that the model can describe the file.
18. `save_as` writes one reply. Following a service's pages into one file is specified as an
    open question and built, if at all, as a later step with limits of its own.

## Research

### Vimma at `445c63f2`

- The chat window's normal-mode keys are the table `NORMAL` in
  `packages/vimma-core/src/agent/agent-chat.mjs`: `j`, `k`, `ctrl+d`, `ctrl+u`, `G`, `i`, `a`,
  `s`, `m`, `n`, `c`, `C`, `P`, `y`, `q`, and `gg` through `chatKey`. agent-chat-v2 adds `gt`,
  `gx`, `r`, `Y`, `/` and, in a find, `N`. Neither `e` nor `E` is taken or planned.
- `:agent`'s words are parsed by `parseAgentCommand` in the same file (`stop`, `new`, `model`,
  `list`, `clear`, `give`, `forget all`); an unknown word is refused with a suggestion.
- A stored conversation holds the user's messages, the replies and each task's summary
  (`packages/vimma-core/src/agent/agent-store.mjs`, `storedRecord`, `taskSummary`), encrypted
  on disk; step lines are not stored.
- An agent download is one from the agent workspace's container or tab, or one being written
  to the quarantine folder (M11). The folder is `[mcp] download_dir`, by default
  `~/Downloads/vimma-agent`, checked by `resolveDownloadDir` and `quarantineProblem` and made
  private (0700) or refused (`packages/vimma-core/src/agent/agent-downloads.mjs`; M12). The
  downloads picker marks a row from `HostServices.isAgentDownload` (`host/download-ops.mjs`).
- `dangerousName`, `dangerousType`, `dangerousContent` and the ClamAV steps of M13 are pure
  functions of a name, a type, the first 512 bytes and a scanner's output (`agent-downloads.mjs`),
  so they apply to a file Vimma wrote as they do to a `.part`.
- A line of the control protocol is at most 1 MiB
  (`packages/vimma-core/src/control/control.mjs`, `MAX_LINE_LENGTH`), which bounds what one
  `vimma_save` call from an MCP client could carry.
- An API reply is at most 5 MiB (`api-reply.mjs`, `MAX_REPLY_BYTES`); `selectFields` keeps the
  paths of `fields`, and `scrubToken` replaces the token in every spelling before a reply
  leaves `shapeReply`.
- agent-apis decision 11 keeps the definitions of the three API tools together under 4,500
  characters, which every new argument of `vimma_api_call` counts against.

### Firefox 161.0

- `Downloads.getPreferredDownloadsDirectory()` gives the folder Firefox saves to
  (`toolkit/components/downloads/Downloads.sys.mjs:271`), and
  `DownloadPaths.createNiceUniqueFile()` the ` (1)` naming
  (`toolkit/components/downloads/DownloadPaths.sys.mjs:66`).
- A download is made with `Downloads.createDownload()` (`Downloads.sys.mjs:93`) and listed
  with `DownloadList.add()` (`toolkit/components/downloads/DownloadList.sys.mjs:181`). A saver
  is `DownloadCopySaver` or `DownloadLegacySaver`
  (`toolkit/components/downloads/DownloadCore.sys.mjs:2393`, `:3101`); both fetch or receive a
  network load.
- Not checked: whether a file Vimma has already written can be listed as a finished download
  without a saver running, or whether the text must be handed to a `DownloadCopySaver` as a
  source. Delivery 1 checks this first, and the choice does not change a behaviour above.

### Spreadsheets and CSV

- A spreadsheet program treats a CSV cell that starts with `=`, `+`, `-` or `@` as a formula,
  which can read other cells or, in some programs, start another program; OWASP's "CSV
  Injection" page describes it and recommends a single quote before such a cell. This was not
  re-read or tried for this spec: Delivery 2 reads the page as it then stands and tries the
  characters of behaviour 10 in LibreOffice Calc, and records the version, before it fixes the
  list.
- CSV has no schema: RFC 4180 defines the quoting and the line end that behaviour 10 uses.

## Design

1. **The user's export is the user's file.** `e` and `E` write to Firefox's download folder
   and list the file as the user's own download, because the user pressed the key and chose
   what to keep, as Save Page in an agent tab is the user's and asks nothing (M11). It is
   plain text the user reads in an editor, so no question, scan or agent mark is added.
   Rejected: writing it to the agent download folder with the agent mark, because the rule
   that Vimma never opens a file there would keep the user from opening their own notes from
   the picker.
2. **No file dialog.** The export goes to the download folder under a name Vimma builds,
   because the chat window is driven from the keyboard and a notice with the path is enough to
   find the file; a dialog would also be a native window in front of a keyboard-only one.
   Rejected: following Firefox's "always ask where to save", because that pref describes
   downloads from pages.
3. **`e` and `E`, as fixed keys of the window.** They sit in `NORMAL` beside `y`, and `E` is
   the wider of the two as `Y` is the wider copy (agent-chat-v2 Behaviour 32), because the
   window's keys are a fixed table, as a picker's are, and a pair that mirrors `y`/`Y` needs
   no new idea. No entry is added to the default keymap, because the keys act only inside the
   window. Rejected: `w`, as Vim's write, because `:w` in Vim replaces a file and this never
   does; `ctrl+s`, because it is Firefox's Save Page and stays bound to it.
4. **Markdown, and what the store holds.** The export is Markdown because replies are written
   in it and the result reads well as text. It holds what the store holds, so an export after
   a restart equals one before it; step lines are left out for that reason.
5. **A file from an agent's data is an agent download.** `vimma_save` and `save_as` write to
   `[mcp] download_dir` and go through M12 and M13, because M11 already counts a file being
   written to that folder as the agent workspace's, and one folder with one set of rules is
   what the user has learnt: private, never opened by Vimma, scanned, marked in the picker.
   Rejected: a path the agent names, because an agent that chooses where a file lands can
   place it where another program reads it (a shell start file, an autostart folder).
6. **Asked every time, as a checkpoint.** A save asks with `▲`, `y` and `n` under any grant
   (mcp-checkpoints C1), because it leaves something on the user's disk that outlasts the
   grant and the conversation, which a grant for browsing in the agent workspace does not
   cover. A download the agent itself opened runs under a grant today (M11); a save does not,
   because its content is the agent's own and the question is the one place the user sees it.
   Rejected: a grant for saves, because a prompt-injected agent could then fill the folder
   with files that carry a page's text without one question.
7. **Four inert types.** `.csv`, `.json`, `.md` and `.txt` are text that the programs opening
   them by default show and do not run, so that a yes cannot place a script, a page with
   script or an executable. `.html` and `.svg` carry script and open in a browser outside the
   agent workspace; they are left out for that reason. The list is an open question.
8. **Vimma writes CSV and JSON from values.** `content` for `.csv` is rows and for `.json` a
   value, and Vimma serialises them, because a file Vimma wrote is well formed, and only then
   can Vimma tell a string from a number and put `'` before a string a spreadsheet would read
   as a formula without changing `-5`. Rejected: taking CSV as text, because Vimma would have
   to parse it to make it safe, and a second parser is a second way to differ from the program
   that opens the file.
9. **Never replaced, never executable.** A new name for a name in use and mode 0600, because
   an agent that could replace a file could change one the user already trusts, and M12 already
   saves every agent download without an exec bit.
10. **`save_as` asks after the reply has arrived.** The read runs under the rules of a read,
    and the save's question then shows the real size and row count, because a question asked
    before the request could name only the file and a limit, and M11's question shows a
    download's size for the same reason. A no discards the reply and returns none of it, so
    that `save_as` followed by a no is not a way round `max_chars`.
11. **The model gets a line, not the rows.** The result names the file, its rows, its size and
    its columns, because the reason for `save_as` is that the data is not read twice and
    cannot be changed on the way; a model that needs to look at the data asks again with
    `fields` and without `save_as`.
12. **`save_as` is for reads, one call at a time.** It is refused on a write and in a batch,
    because a write has its own always-ask question and two questions for one call, or one
    question standing for both, would hide one of the two steps.
13. **`save_as` reaches every agent; `vimma_save` is proposed for Vimma's own agent only.**
    `save_as` is an argument of `vimma_api_call` for MCP clients and the chat alike, because
    keeping a large reply out of the context helps every agent. `vimma_save` is a tool of the
    built-in agent with a model provider, because an MCP client's program writes files with
    its own tools, and a fourth tool description would be sent with every MCP session for a
    file that program can already make. Whether MCP clients get it is an open question.
14. **No feature pref for parts 1 and 2; part 3 follows agent-apis.** Each of the first two
    deliveries is complete and user-visible alone, so `main` stays releasable without a pref
    (`CONTRIBUTING.md`, "Unfinished features"). `save_as` is behind `vimma.feature.agent_apis`
    for as long as that pref exists, because it is part of `vimma_api_call`.

## Security and privacy

A save is a file on the user's disk whose content an agent chose, possibly from a page's or a
service's text. What is exposed, and what limits it:

| Threat                                                                | Mitigation                                                                                                                                                          |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A prompt-injected agent writes a file that runs.                      | Four text types by name, the M13 checks on the written bytes, mode 0600, never opened by Vimma (behaviours 6, 8 and 9).                                             |
| The agent places a file where another program reads it.               | The folder is fixed and the name is a base name; no path, no leading dot (behaviours 6 and 8).                                                                      |
| The agent changes a file the user trusts.                             | Never replaced or appended to; a name in use gets a new name (behaviour 8).                                                                                         |
| A cell runs as a formula when the CSV is opened.                      | Vimma writes the CSV and puts `'` before a string that starts with `=`, `+`, `-`, `@`, tab or carriage return (behaviour 10).                                       |
| The user approves a file without seeing it.                           | The question shows name, type, size and rows; `:mcp request` shows the text whole; the file written is the text the question was asked about (behaviours 7 and 14). |
| Files fill the disk.                                                  | The size cap, 5 saves a minute and 50 a connection, and a question for each (behaviours 9 and 12).                                                                  |
| A service's token lands in a file.                                    | The file is written from the scrubbed reply, by the function that makes the agent's result (behaviour 16).                                                          |
| Private data from an API is left on disk.                             | The user is asked for each file, the folder is private (0700) and the files 0600; the guide says that the files stay until the user deletes them.                   |
| `save_as` is used to pull more of a reply than `max_chars` allows.    | The model receives no value of the reply, whether the answer is yes or no (behaviours 14 and 17).                                                                   |
| The export of a conversation writes text that was encrypted in store. | It is the user's own key press and file; the guide says that an exported conversation is plain text (decision 1).                                                   |

Accepted: a `.md` or `.txt` file can hold any text, including a command a page asked the model
to write down for the user to run. The file is never run or opened by Vimma, and the question
and `:mcp request` show it; a file is no more persuasive than the same text in a reply.

Delivery 2 adds a rule to `docs/security/12-agents-mcp.md` for a file written from an agent's
data (the types, the folder, the question, never replaced, the M13 checks), with a test link
for each sentence, and Delivery 3 extends it to `save_as` (the scrub, the answer after the
reply, nothing of the reply in the result). Both change the agent gate and get a review by a
separate session before merging.

## Tests

Written first and seen to fail, per delivery.

### Vitest (`packages/vimma-core/test/`)

- `agent-export`: `a conversation's markdown holds messages, final replies, summaries and
record lines in order`; `a reply's file holds the reply alone`; `a file name is the title in
lower case, cut at 60, with the date`; `an untitled conversation is named conversation`;
  `a save's name is a base name with one of the four extensions`; `a name with a separator, a
leading dot or a control character is refused`; `text with a NUL or a control character is
refused`; `csv rows are quoted per RFC 4180 with CRLF`; `a string cell that starts a formula
gets a quote, a number does not`; `csv from objects takes the first object's keys as its
header`; `a reply that is no array of objects is refused for csv and names json`; `csv
columns follow fields in order, and a nested value is JSON text`.
- `agent-chat`: `chatKey` for `e` and `E`; `parseAgentCommand` for `export` and `export reply`;
  the notices of behaviours 2 and 5.
- `agent` (the gate's model): `a save asks under a grant and its yes makes none`; `a save's
question takes only y and n`; `saves over the rate are busy before anything is asked`.
- `control`: `agent-save` and `save_as` validate their arguments; `save_as with a write or
with calls is refused`.
- `api-reply`: `a saved reply is scrubbed before it is serialised`; `the result line holds
no value of the reply`.
- Fuzz: `a file name never leaves the folder`; `a csv cell never starts with a formula
character unquoted`.

### Rust (`tools/vimma-ctl`)

- `vimma_api_call`'s schema carries `save_as`, and the tool descriptions stay within the
  budget of agent-apis decision 11.

### Mochitests (`tests/browser/`)

- `browser_vimma_agent_export.js`: `e` and `E` write the files to the download folder and list
  them without the agent mark; a second export gets ` (1)`; nothing is asked and `:mcp log`
  gains no row.
- `browser_vimma_agent_save.js`: the question with name, type, size and rows; a yes writes to
  the quarantine folder with mode 0600 and lists the file with the agent mark; a no writes
  nothing; a grant does not cover it; a name in use is never replaced; a `#!` first line is
  refused and leaves no file; the ClamAV verdicts as a download's; `:mcp request` shows the
  text; the log row holds no text.
- `browser_vimma_agent_apis_save.js`: a read with `save_as` asks after the reply, writes the
  CSV and returns one line without a value; a no returns no part of the reply; a token echoed
  in the reply is not in the file; a write with `save_as` is refused before anything is asked.

### e2e (`tools/e2e`, under Xvfb)

- Screenshots of the save question and of the downloads picker with an exported conversation
  and an agent's file, in the Omarchy theme and a stock theme.

## Docs and changelog

- `docs/guide.md`: "Vimma's own agent" (the keys `e` and `E`, `:agent export`, what the file
  holds, that it is plain text), "Downloads from the agent workspace" (a file the agent writes:
  the question, the types, the folder, never replaced), "APIs for agents" (`save_as`), the
  downloads picker's "Agent downloads" paragraph, and "Checkpoints" (a save asks every time).
- `docs/security/12-agents-mcp.md` as above; `docs/limits.md` for the size cap and the rates.
- [agent-chat-v2](agent-chat-v2.md) Behaviour 21's record gains the line of a save, and
  [agent-apis](agent-apis.md) names `save_as` under "The tools", each in the delivery that
  builds it.
- The changelog lines come from the squash subjects, one per delivery.

## Delivery

Each item is one pull request, mergeable and tested alone, in this order.

1. **The user's export.** `e`, `E`, `:agent export` and `:agent export reply`, the Markdown and
   the file name (behaviours 1 to 5). It changes `agent-chat.mjs` and `AgentChat.sys.mjs`, so
   it runs one after the other with agent-chat-v2's deliveries that change them.
   [#1720](https://github.com/vimma-browser/vimma/issues/1720)
2. **`vimma_save`.** The agent command, the tool of the built-in agent, the question, the
   writer and its checks, the downloads list, the log row and the security rule (behaviours 6
   to 12). It follows the answers to open questions 1, 2, 3 and 5, changes the gate and gets
   the separate review. [#1721](https://github.com/vimma-browser/vimma/issues/1721)
3. **`save_as`.** The argument in vimma-core's validator and `vimma-ctl`, the regenerated
   built-in tool list, the question after the reply, the CSV and JSON of a reply and the
   result line (behaviours 13 to 18). It follows Delivery 2, whose writer, question and rule
   it uses, and agent-apis Delivery 12, because both add an argument to `vimma_api_call` in
   the same validator, schema and character budget (decision 11 there), and `save_as` must be
   refused together with that delivery's `calls`. It does not wait for agent-apis Delivery
   13, which changes a write's question only.
   [#1722](https://github.com/vimma-browser/vimma/issues/1722)

Following a service's pages into one file (open question 4) is a fourth pull request, when its
question is answered with a yes.

## Open questions

1. **Which folder do an agent's files go to?**
   - (a) `[mcp] download_dir`, beside agent downloads. One folder and one rule for everything
     an agent caused; a save and a download share names and the size of the folder.
   - (b) A subfolder of it, `exports/`. Tells the two apart on disk; the folder check of M12
     has to cover a second folder.
   - (c) Firefox's download folder. Where the user looks first; a file with agent-chosen
     content then sits among files Vimma opens from the picker.

   Recommendation: (a), because M12 already makes that folder private and never opened, the
   picker's `◇ agent` mark tells a save from the user's files, and the guide has one place to
   explain.

2. **Which types may an agent write?**
   - (a) `.csv`, `.json`, `.md`, `.txt`.
   - (b) Those and `.tsv`, `.yaml`, `.xml`: still text that is shown and not run; more names
     to check and, for `.xml`, a type some programs render with script.
   - (c) Any type M13 does not call dangerous, `.html` and `.svg` included, which open in a
     browser outside the agent workspace with script.

   Recommendation: (a), because the four cover a table, structured data and prose, and a type
   is easier to add once asked for than to withdraw.

3. **How large may a file be?**
   - (a) 500,000 characters for `vimma_save`, the largest `max_chars` and within one line of
     the control protocol; the reply limit of 5 MiB for `save_as`.
   - (b) `[mcp] download_max_mb` (200 MB by default) for both. One setting; far more than a
     model can write in a call, and a `save_as` reply is bounded by 5 MiB anyway.
   - (c) A new key, `[mcp] save_max_kb`.

   Recommendation: (a), because both figures are limits Vimma already has for the same data,
   so no new setting is needed; the figures are recorded in `docs/limits.md`.

4. **May `save_as` follow a service's pages, and within what limits?**
   - (a) No: one reply a file. The model pages with separate calls, each asked.
   - (b) Yes, in a later pull request, for services that send `Link: <…>; rel="next"`
     (RFC 8288) only: Vimma follows it while the address stays under `base`, for at most 20
     pages, 50 MiB and five minutes, each page counted as a read against the service's rate
     and its back-off, with one question at the end that says how many pages and rows were
     fetched; a failure part-way saves nothing.
   - (c) Yes, also with the cursor and page parameters a description declares. Reaches more
     services; Vimma has to guess which parameter pages, which descriptions do not say in one
     way.

   Recommendation: (a) for Delivery 3 and (b) as the later step, because the `Link` header is
   the one signal Vimma can follow without the model choosing addresses, and "export
   everything" is the task `save_as` exists for.

5. **Is `vimma_save` offered to MCP clients, or only to Vimma's own agent?**
   - (a) Only the built-in agent with a model provider, which has no other way to make a file.
   - (b) Every agent. An MCP client's program can already write files itself, without a
     question or a scan; the tool would add its description to every MCP session and a second,
     stricter way to do the same thing.
   - (c) The built-in agent and agent CLIs in the chat window.

   Recommendation: (a), because the tool exists to give a model without a disk a way to hand
   over a file, and `save_as` already covers the case where a file helps an MCP client.
