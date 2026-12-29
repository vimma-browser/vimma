# Spec: agent-export

Status: implemented (Delivery 1, the user's export, implemented in
[#1720](https://github.com/vimma-browser/vimma/issues/1720); Delivery 2, `vimma_save`,
implemented in [#1721](https://github.com/vimma-browser/vimma/issues/1721), and the task's
record line of a save with agent-chat-v2 Behaviour 21 in
[#1703](https://github.com/vimma-browser/vimma/issues/1703); Delivery 3, `save_as`, implemented
in [#1722](https://github.com/vimma-browser/vimma/issues/1722); Delivery 4, a service's pages,
implemented in [#1735](https://github.com/vimma-browser/vimma/issues/1735)) ·
Area:
`packages/vimma-core/src/agent/` (`agent-chat.mjs` for the keys and `:agent export`; new
`agent-export.mjs`: the Markdown of a conversation and its file names; `agent-save.mjs`:
`vimma_save`'s name rules, CSV, TSV and JSON writers and text checks; `agent.mjs`,
`agent-prompt.mjs` and `agent-tools.mjs` for `vimma_save`); `packages/vimma-core/src/api/` (`api-reply.mjs`, `api-agent.mjs` for `save_as`; new
`api-pages.mjs`: the `Link` header, the next page's rule, its request and the caps);
`packages/vimma-core/src/control/control.mjs` (the agent command `agent-save` and `save_as`'s
validation); `src/browser/base/content/vimma/` (`agent/AgentChat.sys.mjs`,
`ctl/AgentDownloads.sys.mjs`, `ctl/agent-commands.mjs`, `host/AgentGate.sys.mjs`,
`services/ApiHost.sys.mjs`, `ui/agent-chat*.mjs`, `ui/request-view.mjs` for `:mcp request`); `tools/vimma-ctl/src/mcp/` (`save_as` in
`vimma_api_call`'s schema); `docs/guide.md`, `docs/security/12-agents-mcp.md`, `docs/limits.md` ·
Upstream patches: none · ADR: none new ([019](../adr/019-agents-over-mcp.md) and
[023](../adr/023-in-browser-model-client.md) apply). No new dependency.

Issues: [#1719](https://github.com/vimma-browser/vimma/issues/1719),
[#1720](https://github.com/vimma-browser/vimma/issues/1720),
[#1721](https://github.com/vimma-browser/vimma/issues/1721),
[#1722](https://github.com/vimma-browser/vimma/issues/1722),
[#1735](https://github.com/vimma-browser/vimma/issues/1735)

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
   gives its name and folder: `saved "weekly-groceries-2026-11-29.md" to ~/Downloads`. The file
   is written with mode 0600, because its text was encrypted in the store (builtin-agent B15)
   and only its owner chose to take it out.
3. The name is the conversation's title in lower case with every run of characters other than
   letters and digits made one `-`, cut at 60 characters, then `-` and the date, then `.md`;
   a reply's file adds `-reply` before the date. An untitled conversation is `conversation`.
   Vimma **must not** replace a file: a name in use gets ` (1)`, ` (2)` and so on.
4. A conversation's file holds, in order: a heading with the title; a line with the model's
   label and the dates of the first and the last message; then for each task the user's
   message under `## You`, the agent's final reply under `## Agent` as the model wrote it,
   and the task's summary with its record lines (agent-chat-v2 Behaviour 21) as a list. Step
   lines are not in it, because they are not stored (builtin-agent Behaviour 20). A line of a
   message or a reply that would read as the file's own `## You` or `## Agent` heading or as a
   summary line gets a `\` before it, so that a reply a page steered cannot pass its text off
   as the user's. A reply's file holds the reply alone.
5. An export asks nothing and is no agent request: it is not a row of `:mcp log`, and the
   model is not told. It works while a task runs, and then leaves that task out. With no
   message yet it says `nothing to export`; `e` on an entry of a task without a final reply
   says `this task has no reply`.

### A file the agent writes: `vimma_save`

6. `vimma_save(name, content)` writes one file. `name` is a base name of at most 100
   characters that ends in `.csv`, `.tsv`, `.json`, `.yaml`, `.xml`, `.md` or `.txt`: no path
   separator, no leading dot, no control character. `content` is a string for `.yaml`, `.xml`,
   `.md` and `.txt`, any JSON value for `.json`, and for `.csv` and `.tsv` an array of rows,
   each an array of scalars or an object of scalars (the first object's keys are the header
   row). Anything else is a tool error before anything is asked, and the error names the
   allowed types. Only Vimma's own agent has the tool: it is not offered to MCP clients
   (decision 13).
7. A save **must** ask every time, under any grant, the conversation's grant included, with
   only `y` and `n`; its yes never makes or lengthens a grant. (Since changed, at
   [agent-one-question](agent-one-question.md) delivery 5: a grant, the conversation's included,
   covers a save, which asks as written here only without one; security.md M122.) The question shows the name
   Vimma will use, the type, the size, the number of rows or lines and the folder, and
   `:mcp request` shows the file's text whole while the question waits:

   ```text
   ▲ built-in · Weekly groceries wants to save a file: "prices.csv" text/csv (.csv) 4.2 kB, 38 rows, to ~/Downloads/vimma-agent   y save it · n stop
   ```

   (Since changed: the verb `wants to save a file` is in the warning colour with the `▲`, as
   every checkpoint's (mcp-checkpoints C3); and in the chat window's prompt slot, which takes
   every key while the window has focus so that `:` opens the text itself, the hint is
   `y save it · n stop · : shows the text`, which also fits the narrow slot; issues #1788 and
   #1789. While `:mcp request` is open, a notice sits above it, as above the command line,
   because one at the window's foot covered the end of the text and the view's keys row;
   issue #1815.)

8. The file is written only to the agent download folder (`[mcp] download_dir`, M12), with
   mode 0600, under a name Vimma chooses: the name asked for, or with ` (1)`, ` (2)` and so on
   when it is in use. Vimma **must not** replace or append to a file, set an exec bit, write
   outside that folder or open the file. When the folder cannot be used (M12), the save is
   refused with the notice M12 gives.
9. The text is checked before the question and the bytes after the yes. A string with a NUL
   or a control character other than tab, line feed and carriage return, text that is not
   valid Unicode, and text over `[mcp] save_max_chars` (below) are tool errors. The written
   file then goes through M13 as a download's `.part` does: a first line `#!` or bytes of a
   dangerous kind are refused and the file is deleted, and with ClamAV set up the file is
   scanned before it gets its name.

   `[mcp] save_max_chars` in `config.toml` (default 500,000, an integer from 1,000 to
   5,000,000) is the most characters a `vimma_save` file may hold, counted in the text Vimma
   writes (for `.csv`, `.tsv` and `.json`, after Vimma serialises the value). A value outside
   those bounds, or one that is not an integer, is a config error, as for every `[mcp]` key:
   the status bar names it and the config last loaded stays in force
   (`docs/security/08-config-toml.md`, F2). `save_as` is bounded by the reply limit of 5 MiB
   instead (behaviour 15), which this key does not change (decision 17).

   An `.xml` text is refused, as a tool error before anything is asked, when it holds a
   document type declaration (`<!DOCTYPE`, and with it any `<!ENTITY`), a processing
   instruction other than the XML declaration at its start (`<?xml-stylesheet` among them),
   or an `xmlns` attribute whose value holds `&` or names the XHTML, SVG, XSLT or XInclude
   namespace. The check matches in any case and anywhere in the text, comments and CDATA
   sections included, so it may refuse a harmless file but never lets one of these through
   (decision 15). A `.yaml` text has no check beyond those above (decision 16).

10. In a `.csv` file Vimma writes the rows itself (RFC 4180 quoting of every string cell,
    `\r\n` line ends, UTF-8; decision 21).
    A string cell that starts with `=`, `+`, `-`, `@`, a tab, a carriage return, a line feed or
    the full-width `＝`, `＋`, `－` or `＠` is written with a `'` before it (decision 19). A number
    is written as the number.

    In a `.tsv` file Vimma writes the rows itself too: cells joined by a tab, `\n` line ends,
    UTF-8, and no quoting, which the IANA registration of `text/tab-separated-values` does not
    have. A cell that holds a tab, a line feed or a carriage return is a tool error that names
    `.csv`, which can quote it. A string cell that starts with `=`, `+`, `-`, `@`, their
    full-width forms or `"` gets the same `'`, because a spreadsheet opens a `.tsv` file as it opens a
    `.csv` one.

11. A save is listed in the downloads picker with `◇ agent`, is a `:mcp log` row with its
    name, type and size (never its text), shows the notice a download's does
    (`saved "prices.csv" to ~/Downloads/vimma-agent, scanned (ClamAV)`), and is a record line
    of the task (`save a .csv file: yes`, agent-chat-v2 Behaviour 21; by its type, because the
    name is the model's text and the record holds only Vimma's, V13). The tool's result is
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
    the service, the name, the type, the size, the rows and the folder (since changed, at
    [agent-one-question](agent-one-question.md) delivery 5: only without a grant; under one it
    is written without a question):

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
18. In Delivery 3, `save_as` writes one reply, and a `Link` header in it is ignored.

### A service's pages in one file (Delivery 4)

19. When a read with `save_as` gets a reply with a `Link` header (RFC 8288) that has a
    `rel="next"` target, Vimma requests that target and the next page's, and so on, and writes
    every page to the one file. It follows a target only when, resolved against the address of
    the page that named it, it is `https` and under the service's `base` (agent-apis behaviour
    4): the same origin and a path that starts with `base`'s path. The target is the
    service's, never the model's: `vimma_api_call` gains no argument for it, and Vimma follows
    no cursor, offset or page parameter that a description declares.
20. Each page is requested as the first was, with the service's token and the scrub of
    agent-apis behaviour 8, without following a redirect, and counts as a read against the
    service's rates and its back-off (agent-apis behaviours 47 and 48). The read's question
    or grant covers the pages that follow it; no question is asked between pages.
21. Vimma stops following after 20 pages (the first included), when the pages' replies would
    pass 50 MiB together, after 5 minutes from the first request, and when a page names no next
    target or one outside `base`. The page that would pass a cap is not requested, or not kept.
    These limits are fixed and are no `config.toml` keys.
22. A page that fails (a status other than 2xx, a network error, a reply that is not JSON, a
    service's back-off, or a `.csv` page that is not an array of objects after `fields`) ends
    the call with that page's error, and nothing is saved or asked.
23. When following has ended, the save asks once, as behaviour 14 does. The question and the
    result line add the number of pages and, when a cap or a target outside `base` ended it,
    why, so that the model and the user know the file is not the whole list:
    `saved 4,800 rows from 20 pages to orders.csv (2.1 MB); more remain (20 pages)`.
24. `.csv` holds the rows of every page under the first page's columns. `.json` holds one array
    of every page's items when each page's reply after `fields` is an array, and otherwise an
    array with each page's reply as one element.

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
  `~/Downloads/vimma-agent` (Since changed: `<downloads>/vimma-agent`, in the system's
  downloads folder, #1984; vimma-mcp decision 31 b), checked by `resolveDownloadDir` and
  `quarantineProblem` and made private (0700) or refused
  (`packages/vimma-core/src/agent/agent-downloads.mjs`; M12). The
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
  `DownloadPaths.createNiceUniqueFile()` a free name, written `name(1).md` without a space
  (`toolkit/components/downloads/DownloadPaths.sys.mjs:66`). Delivery 1 builds the ` (1)` names
  of behaviour 3 itself and writes each with `IOUtils.writeUTF8`'s mode `create`, which refuses
  a file that exists (`dom/chrome-webidl/IOUtils.webidl`, `WriteMode`).
- A download is made with `Downloads.createDownload()` (`Downloads.sys.mjs:93`) and listed
  with `DownloadList.add()` (`toolkit/components/downloads/DownloadList.sys.mjs:181`). A saver
  is `DownloadCopySaver` or `DownloadLegacySaver`
  (`toolkit/components/downloads/DownloadCore.sys.mjs:2393`, `:3101`); both fetch or receive a
  network load.
- A file already written can be listed as a finished download without a saver (checked for
  Delivery 1). `Download.fromSerializable` copies `succeeded` and `contentType` from its
  argument (`toolkit/components/downloads/DownloadCore.sys.mjs`,
  `kPlainSerializableDownloadProperties`), and `DownloadStore.sys.mjs` lists a finished download
  it reads back that way: `createDownload`, then `refresh()`, then `DownloadList.add()`. Firefox's
  screenshots go the other way, a `blob:` source fetched by a `DownloadCopySaver`
  (`browser/components/screenshots/ScreenshotsUtils.sys.mjs`, `downloadScreenshot`), which
  would write the text a second time. Delivery 1 uses the first: the source is the file's own
  `file:` address, with no container or browsing context, so the agent mark's test
  (`ctl/AgentDownloads.sys.mjs`, `isAgentDownload`) is false. Such a download is in the session's
  list only: Firefox keeps a finished download across a restart in its history, which a download
  from a page is added to while its saver runs. (Since changed: an export and a save are added to
  history too, with `DownloadHistory.addDownloadToHistory` and `updateMetaData`, because without
  it both left the downloads picker at the next restart, which behaviours 2 and 11 and the
  picker's history list (downloads decision 3) do not intend
  ([#1793](https://github.com/vimma-browser/vimma/issues/1793)). History keys an entry by its
  source URL and stores no `about:` address (`docshell/base/BaseHistory.cpp`, `CanStore`), so a
  save's source is a `urn:uuid:` of its own, which locates nothing, in place of `about:blank`;
  `isAgentDownload` knows a save by that source too, because a history entry keeps no container
  and `download_dir` may name another folder later.)

### Spreadsheets and CSV

- A spreadsheet program treats a CSV cell that starts with `=`, `+`, `-` or `@` as a formula,
  which can read other cells or, in some programs, start another program; OWASP's "CSV
  Injection" page describes it and recommends a single quote before such a cell. This was not
  re-read or tried for this spec: Delivery 2 reads the page as it then stands and tries the
  characters of behaviour 10 in LibreOffice Calc, and records the version, before it fixes the
  list.
- Read for Delivery 2 (2026-11-29), OWASP's page (now at `community.owasp.org/attacks/CSV_Injection`)
  lists `=`, `+`, `-`, `@`, tab, carriage return, line feed and the full-width `＝`, `＋`, `－` and
  `＠` as dangerous at a cell's start, and recommends a `'` before the cell, quoting it and
  doubling its quotes; it warns that Microsoft Excel may lose the `'` after it saves and reopens
  the file. LibreOffice Calc 26.8.1.1, opening a `.csv` and a `.tsv` file headless with formula
  evaluation on, ran `=1+1` as a formula (2) and kept `+1+1`, `-1+1`, `@SUM(1;1)`, `＝1+1`, a cell
  starting with a line feed and one starting with a tab as text; a cell with `'` before it stayed
  text, `'` included. A `.tsv` file read with tab separators behaved as the `.csv` one. Behaviour
  10's list gains the line feed and the four full-width characters for that reason (decision 19).
- CSV has no schema: RFC 4180 defines the quoting and the line end that behaviour 10 uses.
- TSV, as registered with IANA for `text/tab-separated-values`, has no quoting: a field holds
  no tab or line end. Delivery 2 opens a `.tsv` file in LibreOffice Calc with the cells of
  behaviour 10 to confirm that it reads formulas there as it does in a `.csv` file.

### XML and YAML

- An XML document type declaration can declare internal entities, which expand in the parser
  (the "billion laughs" case), and external entities, which make a parser read a file or an
  address (XML external entities, XXE). The `xml-stylesheet` processing instruction attaches
  an XSLT or CSS style sheet that a browser applies when it opens the file, and a browser runs
  script in elements of the XHTML and SVG namespaces inside an XML document. XInclude makes a
  parser that supports it include another file. These are stated from the specifications and
  OWASP's XXE page, not tried for this spec: Delivery 2 opens a file with each construct in
  Firefox 161.0 from a `file:` address and records what ran before it fixes the check of
  behaviour 9.
- Tried for Delivery 2 in Firefox 161.0 (the lane's artifact build), each file opened from a
  `file:` address: a script in an XHTML element ran, and so did one in an SVG element inside a
  root of no namespace; an internal entity of a document type declaration expanded; an external
  entity was not loaded; an `xml-stylesheet` pointing at an XSLT file in the same folder was not
  applied, since each `file:` address is its own origin (`security.fileuri.strict_origin_policy`),
  though a style sheet from another kind of address or a program other than Firefox may apply it;
  and XInclude was not followed. The check of behaviour 9 stays as decision 15 states it.
- A YAML loader that builds language objects from tags (`!!python/object` and the like) runs
  code when it loads untrusted text, and aliases can expand as entities do; both need a
  program that loads the file, and safe loaders refuse the tags.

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
   M12 and M13 then cover a save without a rule of their own. Rejected: a path the agent
   names, because an agent that chooses where a file lands can place it where another program
   reads it (a shell start file, an autostart folder); a subfolder `exports/`, because the
   folder check of M12 would have to cover a second folder and the picker's `◇ agent` mark
   already tells a save from a download; and Firefox's download folder, because a file whose
   content an agent chose would then sit among the files Vimma opens from the picker.
6. **Asked every time, as a checkpoint.** A save asks with `▲`, `y` and `n` under any grant
   (mcp-checkpoints C1), because it leaves something on the user's disk that outlasts the
   grant and the conversation, which a grant for browsing in the agent workspace does not
   cover. A download the agent itself opened runs under a grant today (M11); a save does not,
   because its content is the agent's own and the question is the one place the user sees it.
   Rejected: a grant for saves, because a prompt-injected agent could then fill the folder
   with files that carry a page's text without one question.
7. **Seven inert types.** `.csv`, `.tsv`, `.json`, `.yaml`, `.xml`, `.md` and `.txt` are text
   that the programs opening them by default show and do not run, so that a yes cannot place
   a script, a page with script or an executable. They cover a table, structured data and
   prose in the forms other programs import, which is what a file from the agent is for.
   `.tsv` gets the formula rule of `.csv` (behaviour 10), because a spreadsheet opens both
   the same way, and `.xml` gets a check of its own (decision 15). Rejected: `.html` and
   `.svg`, and any other type M13 does not call dangerous, because they carry script and
   open in a browser outside the agent workspace.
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
    file that program can already make. Rejected: offering it to every agent, because an MCP
    client's program already writes files itself and the tool would be a second, stricter way
    to do the same; and to agent CLIs in the chat window, for the same reason.
14. **No feature pref for parts 1 and 2; part 3 follows agent-apis.** Each of the first two
    deliveries is complete and user-visible alone, so `main` stays releasable without a pref
    (`CONTRIBUTING.md`, "Unfinished features"). `save_as` is behind `vimma.feature.agent_apis`
    for as long as that pref exists, because it is part of `vimma_api_call`, and Delivery 4
    with it for the same reason.
15. **`.xml` is checked for what makes it more than text.** A document type declaration is
    refused because its entities expand in a program that parses the file (a billion-laughs
    expansion, or an external entity that reads a local file or an address); a processing
    instruction such as `<?xml-stylesheet` because it applies an XSLT style sheet that turns
    the file into a page; an XHTML or SVG namespace because a browser opening the file runs
    script in those elements, which is why `.html` and `.svg` are left out (decision 7); an
    XInclude namespace because some parsers pull in a local file through it; and `&` in a
    namespace's value because a character reference could spell one of those names past the
    check. Vimma never opens the file, but the user's file manager may hand an `.xml` file to
    a browser, so the check guards the program the user opens it with. The check is a scan of
    the text, without an XML parser, because Vimma's core ships none and adds no dependency;
    it errs towards refusing, since an agent that needs one of these constructs can write
    `.txt`. Rejected: writing `.xml` from a value as `.json` is written, because XML has no
    one mapping from JSON values that the programs reading it would expect.
16. **`.yaml` has no check of its own.** The risks of YAML, a tag that an unsafe loader turns
    into an object of a programming language and aliases that expand, act only in a program
    that loads the file as data; the file sits in a folder no program reads and that Vimma
    never opens, and a user who moves it into a program's settings moves text they can read,
    as with any `.txt`. Rejected: refusing text with `!!` tags or aliases, because a filter on
    a format Vimma does not parse is easy to get round and would promise a safety it does not
    give.
17. **A size cap the user can change.** `vimma_save` is capped at 500,000 characters by
    default, the largest `max_chars` of an API reply, and `save_as` at the reply limit of
    5 MiB, because both are limits Vimma already has for the same data. The user can change
    the first with `[mcp] save_max_chars`, because a long note or table may need more and a
    tighter cap suits a user who wants none. The bounds keep the key a cap: 1,000 characters
    keeps a save useful, and 5,000,000 keeps the text, which is held whole in memory and shown
    whole by `:mcp request`, within the order of `save_as`'s 5 MiB. Rejected:
    `[mcp] download_max_mb` for both, because 200 MB is no cap on text a model writes in one
    call.
18. **`save_as` follows `Link: rel="next"` under `base` only (Delivery 4).** The `Link` header
    is the one signal of a next page that the service gives and Vimma can follow without the
    model choosing an address, and staying under `base` keeps the token and the request with
    the service the user added. 20 pages, 50 MiB and 5 minutes bound what one question saves,
    so that one call cannot keep the service busy or fill the disk. A failed page saves
    nothing, because a file with a gap in the middle looks complete; a cap saves what came and
    says so, because the pages fetched are whole and the model and the user are told that more
    remain. Rejected: following the cursor and page parameters a description declares, because
    descriptions do not say in one way which parameter pages, and Vimma would have to guess;
    and an argument to turn following on, because `save_as` exists to export everything, a
    model that wants one page reads it without `save_as`, and every argument counts against
    agent-apis decision 11's budget.

19. **The formula list follows OWASP's (Delivery 2).** Behaviour 10 adds the line feed and the
    full-width `＝`, `＋`, `－` and `＠` to the characters that get a `'`, because OWASP's page
    lists them when Delivery 2 read it, and a spreadsheet other than the LibreOffice version tried
    may read them as a formula; a `'` before text that would not run costs one character the user
    sees. Rejected: only the characters LibreOffice ran, because other programs open the file too.
20. **`:mcp request` is one view for any question with a text (Delivery 2).** The view shows the
    waiting question's whole text from the gate's frozen copy, for a save its file, and closes
    once that question no longer waits, because a save's text needs it before agent-apis'
    write view lands, and one view keeps one command and one set of keys for both. In the chat
    window's prompt slot, which takes every key while the window has focus, `:` opens the view
    itself, because `:` could not reach the command line there and never answers a question. The
    `agent-save` command is refused to every connection but a `builtin:` one, as an unknown
    command, because decision 13 gives the tool to Vimma's own agent only and a socket client
    learns no more than of any command that does not exist. The rest of a save's code is a module
    of its own, `agent-save.mjs`, beside Delivery 1's `agent-export.mjs`, so that the two
    deliveries do not wait on each other.

21. **The review's limits (Delivery 2).** A separate review of Delivery 2 found ways round the
    first cut, each closed as follows, because each is reachable from text a page can put in
    the model's output. Every `.csv` string cell is quoted, because Excel in a locale whose list
    separator is `;` splits an unquoted `x;=cmd` into a second cell that starts a formula; a
    `.tsv` cell that starts with `"` gets a `'`, because a spreadsheet strips the quotes before
    it reads the rest. A name is at most 200 bytes in UTF-8, because 100 characters can pass a
    file system's 255-byte limit; it holds no format, separator or other whitespace character
    and starts with no dash or space, because those hide the extension or read as a command's
    option. A `.json` value nests at most 64 levels and its text is measured before it is built,
    because indenting grows with the square of the depth; a number must be finite. An `.xml`
    declaration names no encoding but UTF-8, because UTF-7 spells `<!DOCTYPE` past the scan.
    `:mcp request` spells out format and separator characters, because a bidi override can make
    the view read otherwise than the file. The final name is written with an exclusive create,
    not a rename, because a rename replaces what took the name after a check. The command is
    refused to every socket connection, an agent CLI's ticket included, because a ticket runs as
    its conversation's `builtin:` connection. Rejected: refusing a name that differs from the
    one the question showed, because two saves of one name asked together would then fail for
    no fault of either; the notice and the result name the file written.

22. **What Delivery 3 settles.** A read with `save_as` whose reply is not a success (a status
    other than 2xx, or a redirect) is returned as it would be without `save_as`, with nothing
    saved or asked, because such a reply says what was wrong with the call (agent-apis behaviour
    14), and a file of an error is no export. The token is scrubbed from each string of the reply
    after JSON has undone its escapes, rather than from its text, and a string that still spells
    the token once folded (NFKC) is folded too, because folding the whole reply would change
    every full-width letter the user keeps, and folding the text before it is parsed could turn a
    full-width quote into one that ends a string. The written text is then checked for the token
    in every spelling the scrub knows, as written and folded, and refused if any is there, because
    a `.csv` row joins cells (`1` and `2` read `1,2`) and a number is no string. The file is
    capped at four times the 5 MiB reply limit, measured before it is built, and a reply nested
    deeper than 64 levels is refused, because a `.json` file's indents and a `.csv` file's quotes
    grow a reply, and the text is held whole while its question waits and shown whole by
    `:mcp request`. An empty list is refused for `.csv`, because without `fields` it names no
    columns. The agent download folder is checked after the read's question and before it is
    sent too, so that a folder M12 refuses costs no request and an agent not yet allowed learns
    nothing of it. A no is a tool error, `the user declined to save the reply`, and a question
    that times out or is muted says that the read was sent and nothing was saved, rather than
    denying the call, because the read was allowed and sent. Rejected: saving a reply that is
    text or of another type, because `.csv` and `.json` are written from values (decision 8).

    A separate review of Delivery 3 found ways round the first cut, each closed as follows. A
    `.csv` file has at most 2,000,000 cells, counted from the reply's length and the number of
    columns before `fields` are applied, because a first object of many keys, or many `fields`,
    over a run of empty objects made a grid of gigabytes from a small reply before its text could
    be measured. The token's pattern is built once for a reply, because building it for each
    string took seconds on a reply of many strings. A `save_as` counts against behaviour 12's
    rates before the read is sent, because a granted agent could otherwise raise save questions,
    each holding a file, at the read rate; the threat table counts on those rates. Only a `.csv`
    file's columns are listed to the model, because a `.json` file has none and an object's keys
    may be its data. Accepted: a JSON number beyond 2^53 is written rounded, as JavaScript reads
    it, because keeping its digits needs a JSON reader of Vimma's own.

23. **What Delivery 4 settles.** The `Link` header is read by a parser of Vimma's own, not
    split on commas, because a comma may sit in a target (`?ids=1,2`) and a quoted value may hold
    text that reads as another link; only a link's first `rel` counts and a link with an
    `anchor` is not the page's next, as RFC 8288 section 3 says. The rule of behaviour 19 also
    refuses a target with a user name or password and one over 2,048 characters, because the
    first would send credentials the user did not enter and the second is no page address a
    service needs. A page whose address, without its fragment, was read already in the call ends
    the following and the result says that more may remain, because a service whose links loop
    would otherwise fill the 20 pages with copies. A query token the service echoes in its
    target is dropped and the host puts its place back, so that the token is sent only where the
    entry says, and the host checks the address against `base` again beside the token, as it
    does for the first request. Each page is sent with the token read for the first, so that
    one call asks the key store once. A page over the rates is a failed page, said as `busy`
    with its wait, rather than a wait inside the call, because the 20 pages fit within the read
    burst of 30 and an agent near its rate is told when to call again. A failed page is said in
    Vimma's words with its page number (the status and agent-apis behaviour 14's advice, or the
    network's or the check's refusal) and none of its body, because its address came from the
    service and would otherwise reach the model outside the untrusted-content delimiters. The
    header line counts the characters of every page and names the pages. A `.json` file of one
    page is the reply as in Delivery 3, and an empty page is kept, since a last page is often
    empty; a `.csv` file of no row at all is refused. A joined file is capped at 104,857,600 characters, twice the 50 MiB of pages,
    because a `.json` file's indents grow a reply and the text is held whole while its question
    waits; a joined `.csv` file at 10,000,000 cells, five times one reply's, measured before the
    grid is built, because each page is measured against 2,000,000 before `fields` already and
    the grid of many pages is held whole. A page keeps the method, headers and body of the
    first request, as behaviour 20 says, because a read whose operation is not `GET` names its
    next page in the same way.

    A separate review of Delivery 4 found ways round the first cut, each closed as follows. A
    target whose path, as written or resolved, holds an encoded slash, backslash, dot or percent
    sign, a backslash, or a dot segment, also one cut by `;`, is not followed, because the URL
    parser's `..` resolution is not a server's: one that decodes again or reads `..;` as `..`
    routes such a path outside `base`, and the request builder refuses the same in a path
    argument. The pages hold at most 10,000,000 values together, the page that would pass it
    not kept, because a `.json` page has no cell count and 50 MiB of `{}` would be millions of
    objects held while the question waits. A token entered, forgotten or moved during the
    following, and a connection that closed, end it, because the following lasts up to 5 minutes
    and the old token must not be sent on. The first page's status, pause and refused token are
    told before the next pages', so that its 2xx does not end the run of failures that a later
    page lengthened, and none of them is said twice. A failed page's text is Vimma's advice only
    where it holds without the reply (a token refused, a wait, the service failing); a redirect
    and a refusal of the arguments are said plainly, because the agent gets no body of a page. A
    `Link` header that could not be read whole says that more may remain, rather than that the
    list ended. An empty query is dropped, so that a query token gets a place of its own.
    Rejected: one `:mcp log` row for each page, because the call's row
    says the pages and the file, and the rows would push other requests out of the log.

## Security and privacy

A save is a file on the user's disk whose content an agent chose, possibly from a page's or a
service's text. What is exposed, and what limits it:

| Threat                                                                 | Mitigation                                                                                                                                                                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A prompt-injected agent writes a file that runs.                       | Seven text types by name, the `.xml` check, the M13 checks on the written bytes, mode 0600, never opened by Vimma (behaviours 6, 8 and 9).                                            |
| The agent places a file where another program reads it.                | The folder is fixed and the name is a base name; no path, no leading dot (behaviours 6 and 8).                                                                                        |
| The agent changes a file the user trusts.                              | Never replaced or appended to; a name in use gets a new name (behaviour 8).                                                                                                           |
| A cell runs as a formula when the CSV is opened.                       | Vimma writes the CSV, quotes every string cell and puts `'` before one that starts with `=`, `+`, `-`, `@`, tab, carriage return, line feed or their full-width forms (behaviour 10). |
| The user approves a file without seeing it.                            | The question shows name, type, size and rows; `:mcp request` shows the text whole; the file written is the text the question was asked about (behaviours 7 and 14).                   |
| Files fill the disk.                                                   | The size cap, 5 saves a minute and 50 a connection, a question for each, and 20 pages or 50 MiB for a followed reply (behaviours 9, 12 and 21).                                       |
| A service's token lands in a file.                                     | The file is written from the scrubbed reply, by the function that makes the agent's result (behaviour 16).                                                                            |
| A next-page link sends the token or a request elsewhere.               | A `rel="next"` target is followed only under the service's `base`, with no redirect, and counted against its rates (behaviours 19 and 20).                                            |
| Private data from an API is left on disk.                              | The user is asked for each file, the folder is private (0700) and the files 0600; the guide says that the files stay until the user deletes them.                                     |
| `save_as` is used to pull more of a reply than `max_chars` allows.     | The model receives no value of the reply, whether the answer is yes or no (behaviours 14 and 17).                                                                                     |
| The export of a conversation writes text that was encrypted in store.  | It is the user's own key press and file; the guide says that an exported conversation is plain text (decision 1).                                                                     |
| A steered reply in an export poses as the user's message or a summary. | A line that reads as the file's own heading or summary line gets a `\` before it (behaviour 4).                                                                                       |

Accepted: a `.md` or `.txt` file can hold any text, including a command a page asked the model
to write down for the user to run. The file is never run or opened by Vimma, and the question
and `:mcp request` show it; a file is no more persuasive than the same text in a reply.

Delivery 2 adds a rule to `docs/security/12-agents-mcp.md` for a file written from an agent's
data (the types, the folder, the question, never replaced, the M13 checks), with a test link
for each sentence, and Delivery 3 extends it to `save_as` (the scrub, the answer after the
reply, nothing of the reply in the result) and Delivery 4 to following pages (under `base`
only, the caps, nothing saved after a failed page). Each changes the agent gate and get a review by a
separate session before merging.

## Tests

Written first and seen to fail, per delivery.

### Vitest (`packages/vimma-core/test/`)

- `agent-export`: `a conversation's markdown holds messages, final replies, summaries and
record lines in order`; `a reply's file holds the reply alone`; `a file name is the title in
lower case, cut at 60, with the date`; `an untitled conversation is named conversation`;
  `a save's name is a base name with one of the seven extensions`; `a name with a separator, a
leading dot or a control character is refused`; `text with a NUL or a control character is
refused`; `csv rows are quoted per RFC 4180 with CRLF`; `a string cell that starts a formula
gets a quote, a number does not`; `csv from objects takes the first object's keys as its
header`; `tsv rows are joined by tabs, and a cell with a tab or a line break is refused and
names csv`; `a string tsv cell that starts a formula gets a quote`; `xml with a doctype, a
processing instruction, or an xhtml, svg, xslt or xinclude namespace is refused, in any case
and inside comments`; `xml with an ampersand in a namespace value is refused`; `a reply that
is no array of objects is refused for csv and names json`; `csv
columns follow fields in order, and a nested value is JSON text`.
- `agent-chat`: `chatKey` for `e` and `E`; `parseAgentCommand` for `export` and `export reply`;
  the notices of behaviours 2 and 5.
- `agent` (the gate's model): `a save asks under a grant and its yes makes none`; `a save's
question takes only y and n`; `saves over the rate are busy before anything is asked`.
- `control`: `agent-save` and `save_as` validate their arguments; `save_as with a write or
with calls is refused`.
- `api-reply`: `a saved reply is scrubbed before it is serialised`; `the result line holds
no value of the reply`.
- `config`: `[mcp] save_max_chars defaults to 500,000`; `save_max_chars outside 1,000 to
5,000,000, or not an integer, is an error and keeps the last config`.
- `api-pages` (Delivery 4): `a next target under base is followed`; `a next target on another
origin, outside base's path or not https is not followed`; `following stops at 20 pages, 50
MiB and 5 minutes and says why`; `a failed page saves nothing`; `pages join into one csv under
the first page's columns, and into one json array`.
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
- `browser_vimma_agent_apis_save_pages.js` (Delivery 4): a reply with `Link: rel="next"` is
  followed against a local test server and saved as one file after one question; a target on
  another host is not requested; a page that fails saves nothing; each page counts against the
  rate.

### e2e (`tools/e2e`, under Xvfb)

- Screenshots of the save question and of the downloads picker with an exported conversation
  and an agent's file, in the Omarchy theme and a stock theme.

## Docs and changelog

- `docs/guide.md`: "Vimma's own agent" (the keys `e` and `E`, `:agent export`, what the file
  holds, that it is plain text), "Downloads from the agent workspace" (a file the agent writes:
  the question, the types, the folder, never replaced), "APIs for agents" (`save_as`), the
  downloads picker's "Agent downloads" paragraph, and "Checkpoints" (a save asks every time).
- `docs/security/12-agents-mcp.md` as above; `docs/limits.md` for the size cap, the rates and
  Delivery 4's page limits; `docs/guide.md`'s `[mcp]` example gains `save_max_chars`.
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
   to 12). It changes the gate and gets the separate review. [#1721](https://github.com/vimma-browser/vimma/issues/1721)
3. **`save_as`.** The argument in vimma-core's validator and `vimma-ctl`, the regenerated
   built-in tool list, the question after the reply, the CSV and JSON of a reply and the
   result line (behaviours 13 to 18). It follows Delivery 2, whose writer, question and rule
   it uses, and agent-apis Delivery 12, because both add an argument to `vimma_api_call` in
   the same validator, schema and character budget (decision 11 there), and `save_as` must be
   refused together with that delivery's `calls`. It does not wait for agent-apis Delivery
   13, which changes a write's question only.
   [#1722](https://github.com/vimma-browser/vimma/issues/1722)

4. **A service's pages in one file.** `save_as` follows `Link: rel="next"` under `base`,
   within 20 pages, 50 MiB and 5 minutes (behaviours 19 to 24; decision 18). It follows
   Delivery 3, extends its security rule and gets the separate review.
   [#1735](https://github.com/vimma-browser/vimma/issues/1735)

## Open questions

None.
