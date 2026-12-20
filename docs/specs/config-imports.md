# Spec: config-imports

Status: implemented · Area:
`packages/vimma-core/src/config/` (new `imports.ts`: the paths an `import` line names, the order
of the files, the merge and each value's file; `config.ts` for parsing the merged files, the
update opt-out across files and error positions per file; `defaults.ts` for the template's line),
`packages/vimma-core/src/keys/keymap.ts` (a key bound in two files);
`src/browser/base/content/vimma/` (`config/ConfigHost.sys.mts`: reading and polling every file,
`:source`, the writers; `setup/SetupHost.sys.mts`; `about/` for the list of files);
`docs/guide.md`, `docs/config.md` (generated), `docs/security/08-config-toml.md` · Upstream
patches: none · ADR: [ADR-008](../adr/008-config-toml.md) (one `config.toml`), which this spec
amends when it is implemented

Issue: [#2440](https://github.com/vimma-browser/vimma/issues/2440)

## Summary

`config.toml` can name other TOML files with one `import` line, and Vimma reads them as parts of
the same config. One set of dotfiles then serves several machines: the shared keys and settings
live in one file, and each machine keeps its own keys, workspaces or agent settings in another.
A file that should not be published, such as one with intranet host names, can stay outside the
shared repository. `config.toml` stays the file Vimma creates, opens and writes.

## Problem

Every setting and key lives in one file today ([ADR-008](../adr/008-config-toml.md)). Two side
files exist for two kinds of data, `routes.toml` and `bookmarks.toml`
([routes-file](routes-file.md), [bookmarks-file](bookmarks-file.md)), and the folder `apis/`
holds one file per agent service. Nothing splits the rest:

- A user who shares `config.toml` between a work and a home machine cannot give one key a
  different action on each, or define a workspace on only one of them, without keeping two copies
  of the whole file or rendering it with an outside tool.
- A user who publishes their dotfiles cannot keep a part of the config private, such as
  `[workspaces]` with an intranet `home`, or `[agent]` with an internal endpoint.
- A long file cannot be split by topic (keys in one file, the theme in another).

`:source <file>` and the pref `vimma.config.path` each replace the whole config with another
file; neither merges two files (`ConfigHost.sys.mts`, `source` and `configPath`).
[routes-file](routes-file.md) decision 12 rejected a general include, because `:route add` and
the setup page need one known file to write to; this spec keeps that property by another rule
(decision 6 below).

## Behaviour

Until the last pull request of Delivery, all of this applied only while the pref
`vimma.feature.configImports` was `true`. (Since changed: the last pull request removed the pref,
and every build reads the `import` line.)

### The line

1. A top-level key `import` in `config.toml` takes an array of strings, each a file path:

   ```toml
   import = ["keys.toml", "~/dotfiles/vimma/work.toml", "?local.toml"]

   [scroll]
   step = 5
   ```

   Each file is a TOML file that takes the same tables and keys as `config.toml`, with the
   exceptions of behaviour 9.

2. `import` **must** come before the first `[table]` header, as TOML requires of a top-level
   key. An `import` key inside a table (`[tabs]` followed by `import = [...]`) is an error at its
   line: `import belongs at the top of the file, before the first [table]`. It is never skipped
   as an unknown key. A top-level key that is a near miss of `import` (decision 23), such as
   `imports = [...]` or `Import = [...]`, is an error at its line too
   (`unknown key "imports" (did you mean "import"?)`), and the files it names are not read.
3. A value that is not an array of strings, an empty string, a string that holds `://`, and more
   than 16 entries are errors at the line.

### Paths

4. A path starting with `/` is absolute. `~`, `~/`, `$HOME` and `$XDG_CONFIG_HOME` (also as
   `${…}`) expand at the start of a path, as they do for `:source <file>`. Any other path is
   relative to the folder of the file that holds the `import` line, by that file's path as it
   was named, not by the target of a symbolic link. `.` and `..` are resolved. No other variable,
   `~user` or pattern character (`*`, `[`) is expanded: a path names exactly one file.
5. A file may be anywhere the user can read, also outside Vimma's config folder. A symbolic link
   is followed, as it is for `config.toml`.
6. A path that starts with `?` names an optional file: the rest of the string is the path, and a
   file that does not exist is left out without an error or a warning. A path without `?`
   **must** exist: a missing file is an error (`config.toml:1: import: work.toml: no such file`), and the config in
   force stays (behaviour 19). A file whose own name starts with `?` is written with a folder
   (`./?name.toml`).
7. An imported file may hold an `import` line of its own. The files form a tree that is read
   depth first: a file's imports in the order listed, then the file itself.
8. Limits: at most 16 files besides `config.toml`; each at most 1 MiB, and all of them with
   `config.toml` at most 1 MiB together; each a regular file of strict UTF-8. A file that names
   itself, or a file that is already being imported further up the chain, is an error that names
   the chain (`import cycle: config.toml → a.toml → config.toml`). A file named a second time
   outside such a chain (two files that both import a third) takes part once, at its first place
   in the order, and the later line gets a warning (`common.toml is already imported; skipped`).
9. An imported file **must not** hold `[[routes]]`, `[routing]` or a `[bookmarks.<name>]` table:
   each is an error at its line that names where it belongs (`config.toml` or `routes.toml`;
   `config.toml` or `bookmarks.toml`). `[bookmarks]` settings (`root`, `bookmarklets`,
   `write_back`) are allowed.

### Merging

10. The files are merged into one config before validation, in the order of behaviour 7. A later
    file wins over an earlier one, and the importing file wins over every file it imports, so
    `config.toml` has the last word.
11. Tables merge key by key at every depth: `[scroll] step = 5` in a later file leaves the other
    keys of an earlier `[scroll]` as they are. Any other value (a string, number, boolean or
    array) in a later file replaces the earlier value whole. An array is never appended to: a
    later `new_tab = ["ctrl+t"]` leaves `new_tab` with that one key, and a later
    `[[agent.providers]]` list replaces the earlier list. A key that is a table in one file and
    another type in a later one is an error at the later line.
12. Keys: when a later file binds a key that an earlier file bound to another action, in `[keys]`
    or a `[modal.<mode>]` table, the later file's action gets the key and the earlier action
    keeps its other keys, without a warning. (Since changed: an action listed under two of its
    names, such as `break_pane` and its old name `close_pane`, has the later list, #2460.) Keys are compared as the keymap compares them, by the
    key sequence and not by the text written. Within one file, one key bound to two actions stays
    the error it is today.
13. `[commands]`: a name in a later file replaces the same name from an earlier file. The checks
    on names and on the commands a line runs apply to the merged result, so a key in one file
    may run a name another file defines.
14. Everything else is judged on the merged config exactly as on a single file today: validation,
    unknown keys, defaults for what no file sets, `[unbind]`, and the warning for a default's
    key.

### Reading and reloading

15. Vimma checks every file of the last read on each poll (every 2 seconds, pref
    `vimma.config.pollMs`), optional files that were absent included. When any of them changed,
    appeared or went away, all files are read again and the config is applied or refused as a
    whole.
16. An imported file that is gone for one check is not yet treated as missing, as for
    `config.toml` today, so an editor that saves by replacing the file causes no error.
17. A plain `:source` reads every file at once and says `sourced config.toml`. `:source <file>`
    applies that file with its own imports, relative to its folder, and nothing of `config.toml`.
18. `:config` opens `config.toml`, never an imported file, and creates only `config.toml`. Vimma
    never creates an imported file.

### Errors

19. An error in any file refuses the whole config: the last good config, from all its files,
    stays in force, or the defaults when none has loaded since Vimma started. Vimma never applies
    some of the files without the others.
20. Every error and warning names its file and line, such as
    `keys.toml:12: keys.new_tabb: unknown action "new_tabb"`. The status bar shows the file's name, and about:vimma
    its path. An error about a path in an `import` line is located at that line of the importing
    file.
21. The rules that refuse a file instead of skipping a key apply to every file: an unknown key in
    `[updates]`, a boolean `check` in another table, a table's name under another table, and a
    credential-looking name in `[agent]`, a provider or `[mcp]` are errors in whichever file
    holds them.
22. Update checks: when the config is refused, `[updates] check` is still read from the files as
    written. The last file in merge order that states a boolean `check` decides. When any file
    cannot be read or parsed, a required file is missing, or any file's `check` is unreadable in
    the sense of [m6a-updater](m6a-updater.md) decision 31, the files never turn checks on: the
    setting in effect stays, or checks are held when the defaults stand in. An optional file that
    is absent says nothing.

### Vimma's own writes

23. Every write Vimma makes today goes to the same file as today, never to an imported file:
    the setup page's steps, the built-in agent's setup, `:siteunbind --save` and
    `:sitebind --delete` write `config.toml`; `:route add` writes `routes.toml` or `config.toml`;
    the bookmarks write-back writes `bookmarks.toml` or `config.toml`'s inline tables.
24. A writer judges the value in force from the merged config, and checks that the merged config
    still loads with its edit before writing. A scalar it writes to `config.toml` is in force
    afterwards, because `config.toml` wins.
25. A writer that would add to, or remove from, a list whose value in force comes from an
    imported file (`[[agent.providers]]`, `[sites."<host>"] unbind`) writes nothing and says
    which file holds the list and the lines to change there by hand. A list that `config.toml`
    holds, or that no file holds yet, is written in `config.toml` as today.

### Seeing what is in force

26. about:vimma's Config section lists the files in merge order, each with its path and state:
    read, optional and absent, or its error.

## Research

Vimma's code, as on `main` when this spec was written:

- `parseConfig(text)` in `packages/vimma-core/src/config/config.ts` parses one text, validates
  it, compiles the keymap and locates each problem with `locateKeys(text)` from `toml.ts`.
  `reloadConfig` keeps the previous config when the text has any error.
- An unknown top-level key with no near match among `TOP_KEYS` is skipped with a warning
  (`validate`, `unknownKey`). Run against that code: `import = ["keys.toml"]` gives the warning
  `unknown key "import"; skipped`, at the top level and inside `[tabs]` alike, and the rest of
  the file applies.
- `rawUpdatesCheck(text)` reads `[updates] check` from a text that has errors elsewhere, and
  `updatesCheckAfterRead` (`packages/vimma-core/src/updates/updates.ts`) decides what an
  unreadable value means; `ConfigHost`'s `use` and `refuse` call them.
- `ConfigHost.sys.mts`: `check` runs on a 2 s one-shot timer (`DEFAULT_POLL_MS`), reads
  `config.toml` (`readConfig`: regular file, at most `MAX_CONFIG_FILE_BYTES` = 1 MiB, strict
  UTF-8) and stats `routes.toml` by a signature; a `config.toml` gone for one check is not yet
  acted on (`goneOnce`). `source` reads a named file. `edit` (`:config`) creates `config.toml`
  from the template when it is missing and opens it read-only.
- `resolveSourcePath` in `config.ts` expands `~`, `$HOME` and `$XDG_CONFIG_HOME` at the start of
  a path, resolves a relative path against a given folder and folds `.` and `..`.
- `routesPath` locates `routes.toml` beside `config.toml`'s path, not a link's target, so that a
  folder of links finds it ([routes-file](routes-file.md) decision 1).
- The writers of `config.toml` are `rewriteConfig`'s callers (`addRoute`, `setConfigKeys`,
  `addAgentProvider`, `editSiteUnbind`), the bookmarks write-back in `BookmarksFile.sys.mts`,
  and `createFromTemplate` (first run and `:config`). All go through `writeFileNow` in one edit
  queue. `SetupHost.sys.mts` plans a step's keys with `parseConfig` over `config.toml`'s text
  alone. `:theme` writes the pref `vimma.theme.appearance`, not the file (`docs/guide.md`,
  "Colours and themes").
- `compileKeymap` in `packages/vimma-core/src/keys/keymap.ts` refuses one key bound to two of
  the user's actions (`"prefix+x" is already bound to new_tab in normal mode`), and lets a user
  binding take a default action's key with a warning.
- `[bookmarks]` settings are read only from the last `config.toml` that applied, never from
  `bookmarks.toml` or a sourced file ([bookmarks-file](bookmarks-file.md) D12, D13;
  `appliedBookmarklets` in `ConfigHost.sys.mts`).

Other tools:

- **Alacritty 0.17.0** (`man 5 alacritty`, and the source at tag `v0.17.0`): `[general]` holds
  `import = ["<string>",]`. "Imports are loaded in order, skipping all missing files, with the
  importing file being loaded last." Paths are absolute, start with `~/`, or are relative to the
  current config file. Imports nest to a depth of 5 (`IMPORT_RECURSION_LIMIT` in
  `alacritty/src/config/mod.rs`). Tables merge key by key and arrays are appended
  (`alacritty/src/config/serde_utils.rs`, `merge`).
- **Ghostty 1.4.0** (`ghostty +show-config --default --docs`, `config-file`): a path with a `?`
  in front is optional; a cycle is an error; an included file is loaded after the file that
  names it, so the included file wins. Its config is not TOML.
- **tmux 3.8** (`man tmux`, `source-file`): runs the commands of one or more files, takes
  `glob(7)` patterns, and `-q` makes a missing file no error. It is a command, not a TOML key.
- **Helix** (its configuration page, which names no version): no import key. A project's
  `.helix/config.toml` is merged with the user's `config.toml`, and `-c` names another file.
- **starship 1.27.0** (`starship print-config --default`, and the start of its configuration
  page): no import key; `STARSHIP_CONFIG` names one other file.

TOML itself defines no include, so each tool that has one picks its own key. A top-level key must
come before the first table header, which is the reason Alacritty's and Vimma's lines differ
(decision 21).

## Design

1. **Valid TOML, one key.** The import is a TOML key with an array of paths, because the file
   must stay readable by every TOML tool (formatters, dotfile managers, editors). Rejected: a
   bare `source <file>` line as in tmux, because it is not TOML and `:source <file>` already
   means "replace the config in force with this file".
2. **Imports first, the importing file last.** A file's imports are merged in order and the file
   itself over them, so that the file a user opens with `:config` has the last word and a value
   Vimma writes there is always in force (decision 6). This is Alacritty's order. A machine's own
   settings go either in a small `config.toml` that imports the shared file, or in an imported
   file for keys the shared `config.toml` leaves unset. Rejected: imports that win over the file
   that names them, as in Ghostty, because a setup step could then write a value to
   `config.toml` that an import silently overrides, and every writer would need a refusal for
   scalars as well as for lists (behaviour 25).
3. **Tables merge, everything else replaces.** Tables merge key by key so that a file can change
   one key of a table without repeating the rest. Arrays replace because one rule is easier to
   predict than a rule per key, because a later file can then shorten a list, and because the
   order of a list can matter. Rejected: appending arrays as Alacritty does, because a later file
   could then never remove a key from `new_tab = [...]` or an entry from `[firefox] disable`.
   Also rejected: replacing in general but merging `[[agent.providers]]` by provider `name`,
   because it adds a rule for one key before anyone has split providers across files; it can
   follow as a later change without altering the rest.
4. **A later file may take a key.** A key bound in two files goes to the later file's action,
   since giving a shared key another action on one machine is the main use of the feature, and
   the error for one key on two actions would forbid it. `compileKeymap` gets each binding's
   place in the merge order and resolves a conflict between two places for the later one; the
   error stays for two bindings from the same file, because there it is still a mistake.
5. **Routes and inline bookmarks stay out of imported files.** `[[routes]]`, `[routing]` and
   `[bookmarks.<name>]` tables are errors in an imported file, because Vimma writes all three
   (`:route add`, the bookmarks write-back) and each already has a file of its own with a
   precedence rule; a third place would need a three-way rule, and an appended `[[routes]]` rule
   in `config.toml` would replace an imported list whole under decision 3.
6. **Vimma writes only the files it writes today.** No writer creates or changes an imported
   file, so that the list of files Vimma can change ([08](../security/08-config-toml.md) F1)
   stays as it is and a file a user keeps in another repository is never edited behind their
   back. This answers [routes-file](routes-file.md) decision 12's objection: there is still one
   known file per write. Because `config.toml` wins (decision 2), a scalar written there takes
   effect. A list is refused instead (behaviour 25), because writing the list to `config.toml`
   would silently fork it from the imported file under decision 3.
7. **Writers and the setup read the merged config.** The setup page's plan and every writer's
   "does the file still load" check use the merged config with the imported files as last read,
   because judging `config.toml`'s text alone would report a value as in force, or as loading,
   that the merge changes.
8. **Paths are relative to the importing file's path as named.** A relative path resolves
   against the folder of the path the importing file was named by, not a link's target, so that
   a folder of links made by `stow` finds its neighbours, as `routes.toml` is found today.
   `resolveSourcePath` is reused with that folder, so `:source` and `import` expand paths the
   same way.
9. **Files outside the config folder are allowed, links followed.** A path may leave the config
   folder, because the feature exists for dotfile repositories and private files that live
   elsewhere. A limit to the folder would not limit where the bytes come from, since
   `config.toml` and its neighbours may already be links, so none is claimed.
10. **A missing file is an error unless marked optional.** A plain path must exist, because an
    imported file can hold a setting that tightens something (`[mcp]`, `[agent]`,
    `[updates] check = false`), and skipping it silently would loosen the config; refusing keeps
    the last good config instead. The `?` prefix states that absence is fine, for a machine-local
    file. Rejected: skipping every missing file with a warning, close to Alacritty, which skips
    silently, because a mistyped path or a file lost in a move would drop its settings,
    restrictions included, with only a warning. Also rejected: an inline table
    (`{ path = "local.toml", optional = true }`), because it is long for the common case of one
    machine-local file.
11. **One cap, no separate depth limit.** At most 16 imported files and 1 MiB in total, because
    each file costs one stat per poll and the whole config is parsed on the main thread within
    the bound `MAX_CONFIG_FILE_BYTES` sets today. The cap also bounds the depth of nesting, so a
    second limit would add a message without adding protection. Cycles are found by the resolved
    path of each file on the current chain; a cycle through differently named links is stopped by
    the cap.
12. **A file takes part once.** A file reached a second time outside a cycle is skipped with a
    warning, because merging it at every mention lets 16 files cause an exponential number of
    merges, and its place in the order would be hard to predict.
13. **All or nothing across files.** An error in one file keeps the whole previous config,
    because applying the other files alone would move keys and could drop a restriction the
    failed file holds. This is the rule a single `config.toml` follows today, applied to the set.
14. **Fail-closed rules run per file and on the merge.** The update opt-out is read from every
    file's raw text (`rawUpdatesCheck` per file, combined as behaviour 22 says), so that a
    refused config, an unreadable file or a missing required file never turns update checks on.
    The other fail-closed errors come from validating the merged config, since each key keeps
    its file and line.
15. **Each value keeps its file and line.** The merge records, for every key path, the file it
    came from, and problems are located with that file's `locateKeys`, because an error without
    its file sends the user to the wrong file. `ConfigError` already has a `file` field, which
    the errors of `routes.toml` and `bookmarks.toml` use.
16. **One poll over every file.** The existing 2 s check stats each file of the last read and
    reads all of them again when one changed, because a change in one file can change which
    files are imported, and a second timer would double the wakeups. The one-check grace for a
    missing file covers every file, since editors replace imported files the same way.
17. **`:source <file>` follows that file's imports.** A sourced file is applied as written, and
    its `import` line is part of what is written. `config.toml` and its imports are left out, as
    `config.toml` is today. `[bookmarks]` settings still count only from the config that
    `config.toml` roots ([bookmarks-file](bookmarks-file.md) D12), because a file tried out with
    `:source` must not allow bookmarklets.
18. **`:config` opens config.toml only.** It is the root of the tree and the one file Vimma
    creates; about:vimma lists the others with their paths, because a command that opened an
    arbitrary imported file would need a picker and completion for a rare need. Rejected for the
    first version: `:config <file>` with completion, because it can follow later without
    changing anything here.
19. **The pref names the root.** `vimma.config.path` and `$XDG_CONFIG_HOME` choose the root file
    as today, and its `import` line is followed from there, so tests and alternative setups get
    imports without another pref. `routes.toml`, `bookmarks.toml` and `apis/` stay beside the
    root file and take no `import` line, because each holds one kind of data and refuses other
    keys already.
20. **Behind `vimma.feature.configImports`.** The feature lands in several pull requests, so the
    pref keeps `main` releasable (`CONTRIBUTING.md`, "Unfinished features"). While it is off, an
    `import` key is the unknown key it is today. The last pull request removes the pref.
21. **The line is a top-level key.** `import = [...]` stands at the top level of the file, before
    the first table (behaviours 1 and 2), because every other top-level name in `config.toml` is
    a feature's table, and one line is what a reader of someone else's dotfiles recognises. TOML
    makes a key written lower in the file part of the table above it; behaviour 2 turns that
    mistake into an error that states the fix, so the line is never skipped unnoticed. Rejected:
    a table `[import]` with `files = [...]`, because it costs a second line and a table that
    holds one key, for the freedom to sit anywhere in the file. Rejected: `[general] import`, as
    Alacritty writes it, because Vimma has no other use for a `[general]` table.
22. **An imported file may set every table.** `[mcp]`, `[agent]`, `[passwords]`, `[updates]` and
    the `[bookmarks]` settings are allowed in an imported file as they are in `config.toml`,
    because a private file for `[agent]` or a work file for `[mcp]` is a stated use of the
    feature, and the user vouches for each file by naming it. The rules that refuse a file
    instead of skipping a key apply in every file (behaviour 21), and a required file that is
    missing refuses the config (decision 10), so a restriction held in an imported file is not
    lost silently. Rejected: reading those tables only from `config.toml`, as
    [bookmarks-file](bookmarks-file.md) D12 does for `bookmarks.toml`, because the split could
    then not move exactly the settings people most want to keep out of a public repository, and
    a user who imports another person's file can inspect one file as easily as two.

23. **A near miss of `import` is an error.** A top-level key other than `import` whose name,
    lower-cased, is at most two single-character edits (an insertion, a deletion or a
    replacement) from `import` is an error at its line in any file, whatever its value, and the
    paths it names are never followed. Examples: `imports`, `Import`, `IMPORT`, `imprt`,
    `improt`. A key three or more edits away (`importing`, `include`) stays an unknown key,
    skipped with a warning as any other (behaviour 14), and the rule does not reach below the top
    level, where a table such as `[commands]` takes names the user chooses. No table of
    `config.toml` is within two edits of `import`, and a unit test holds the list of tables to
    that. The reason is decision 10's: a misspelt line would otherwise leave its files unread
    with only a warning, and with them any setting that tightens the config (`[updates]
check = false`, `[mcp]`, `[agent]`). Because a path was never followed, the update opt-out
    across files reads as unknown (behaviour 22), so update checks are never turned on by it.
    While the feature is off (decision 20), the key is the unknown key it is today.
24. **A file named a second time keeps its first place.** Behaviour 8 stays as written: a file
    reached again outside a cycle takes part once, at its first place in the order, and the later
    line gets a warning. Moving it to its last place would let a later line silently change which
    file wins a key, and decision 12's reason against merging a file at every mention applies to
    choosing between its places too. A user who wants a shared file to win over another names it
    later and only once. The guide and `docs/security/08-config-toml.md` state the rule, since a
    reader of a file that imports a shared file a second time may expect the later place to
    count (Delivery, sub-PR 4).

## Security and privacy

`config.toml` is "a local file you trust and edit" ([08](../security/08-config-toml.md)). An
imported file becomes part of it, with the same trust: the user names it in their own
`config.toml`, or in a file that one names. The points that change, each for a new rule in
`docs/security/08-config-toml.md`:

- **Settings from another file.** An imported file can set anything `config.toml` can, `[mcp]`,
  `[agent]`, `[passwords]`, `[updates]` and `[bookmarks] bookmarklets` included (decision 22).
  It gets the same validation; nothing in it is executed (F3). A user who imports a file
  from someone else's repository trusts that file as they would trust pasting it into
  `config.toml`; the guide must say so.
- **No silent loss of a restriction.** A required file that is missing, unreadable or wrong
  refuses the whole config (decisions 10 and 13), a misspelt `import` line refuses it too
  (decision 23), and the update opt-out fails closed across files (decision 14).
- **Older builds.** A build without this feature skips `import` with a warning and applies the
  rest of `config.toml`, so settings held only in an imported file do not apply there. This is
  F2's accepted risk for a key a newer build added; the guide tells users to keep
  `[updates] check = false` in `config.toml` itself while machines run older versions.
- **Reads outside the config folder.** Vimma reads files the user names, with the user's own
  access, as `:source <file>` does today. Each is read only as a regular file within the size
  cap, as strict UTF-8 (F5); a FIFO or device is never opened. Accepted risk, as in F5 and now
  for any named path: a file swapped between the stat and the read, or a path on a network mount
  that hangs, can block IOUtils' background queue; only someone who can write `config.toml` or a
  file it names can cause it.
- **What an error shows.** A file that is not Vimma config (an import line that names the wrong
  file) is reported by parse position, key names and value types, as `config.toml`'s errors are,
  in the status bar, about:vimma and the browser console. Whether any agent-reachable surface
  shows config errors must be checked in the security review.
- **Writers.** No new write target: decision 6. No page, control-socket command or MCP tool can
  add an `import` line or name a file: the setup page sends only a step and a choice, and F1
  lists `apis/<name>.toml` as the only write whose values come from an agent. `apis/` files take
  no `import`.
- **File modes.** Vimma does not check the mode or owner of `config.toml` today and does not for
  imported files; it creates none of them.

The implementation touches a security area, so its pull requests get a fresh review, and
`docs/security/08-config-toml.md` gains the rule with links to the tests below.

## Tests

Vitest (`packages/vimma-core/test/config-imports.test.ts`, with the readable files given as a
map of path to text):

- `an import line merges the named files, config.toml last` (1, 7, 10)
- `import inside a table is an error at its line, never skipped` (2)
- `a value that is not a list of paths, a URL and a 17th entry are errors` (3)
- `a near miss of import is an error, never a skipped key, and checks stay off` (2, decision 23)
- `paths: absolute, ~, $HOME, $XDG_CONFIG_HOME and relative to the importing file` (4)
- `a missing file is an error, and a ? file is left out silently` (6)
- `nested imports are read depth first` (7)
- `a cycle is an error that names the chain` (8)
- `a file imported twice takes part once, with a warning` (8)
- `more than 1 MiB in total is refused` (8)
- `routes, routing and inline bookmarks in an imported file are errors` (9)
- `tables merge key by key; scalars and arrays replace` (11)
- `a table over a scalar is an error at the later line` (11)
- `a key bound in two files goes to the later file's action` (12)
- `one key on two actions in one file is still an error` (12)
- `a later [commands] name replaces an earlier one, and the merged result is checked` (13)
- `an error names its file and line` (20)
- `an unknown key in an imported [updates] refuses the config` (21)
- `the update opt-out across files never turns checks on when a file is unreadable` (22)
- Fuzz (`test/fuzz/config.fuzz.test.ts`): `merging never throws, on any texts`, and
  `an accepted merge holds only what the schema allows`.

Vitest (`packages/vimma-core/test/config-import-writes.test.ts`), the writers' text edits with
the imported files as last read (behaviours 23 to 25): the setup's keys, `:route add`, the agent's
setup and `[sites."<host>"] unbind`, each judged on the merge, and the two lists refused with
their file and lines.

Mochitests (`tests/browser/browser_vimma_config_imports.js`):

- `an_imported_file_applies_and_its_change_reloads_within_the_poll` (15)
- `an_optional_file_that_appears_is_applied` (6, 15)
- `an_imported_file_replaced_by_an_editor_causes_no_error` (16)
- `config_toml_gone_for_one_poll_while_an_import_changes_keeps_the_config` (16)
- `an_unreadable_imported_file_is_an_error_and_holds_update_checks` (8, 22)
- `an_error_in_an_imported_file_keeps_the_whole_config_and_names_the_file` (19, 20)
- `a_near_miss_of_import_is_an_error_and_its_files_are_not_read` (2, decision 23)
- `a_missing_required_file_never_turns_update_checks_on` (22; a cold start's hold is
  `updatesCheckAfterRead`'s, unit-tested with an unreadable value)
- `source_with_a_file_follows_its_imports` (17)
- `config_opens_config_toml_and_creates_no_imported_file` (18)
- `the_setup_writes_config_toml_and_the_value_is_in_force` (23, 24)
- `a_list_from_an_imported_file_is_refused_with_the_file_and_lines` (25)
- `route_add_and_the_bookmarks_write_back_never_write_an_imported_file` (23)
- `a_bookmarks_write_back_that_would_break_the_merged_config_writes_nothing` (24)
- `a_fifo_named_by_import_is_not_read` (8)
- `a_symlinked_folder_resolves_relative_imports_beside_the_link` (4, 5)
- `about_vimma_lists_the_files_in_order` (26)
- `with_the_feature_off_import_is_an_unknown_key` (decision 20; removed with the pref)
- `search_errors_from_an_imported_file_name_it_and_its_line` (20)
- `source_reads_its_file_as_config_toml_is_read` (8, 17)

e2e (`tests/e2e/scenarios/issue-2440-cold-start-imports.json`): a cold start whose `[workspaces]`
come from an imported file shows the first of them, as with the table in `config.toml`, because
WorkspaceStore's init waits for the first config read, at most one second (15).

## Docs and changelog

- `docs/guide.md`, "config.toml": a "Several files" part with the line, the order, optional
  files, the two layouts for several machines, what Vimma writes where, and the note on importing
  someone else's file. "Features at a glance" gets a line.
- `packages/vimma-core/src/config/defaults.ts`: the template gets a commented `import` line at
  the top; `npm run gen-docs` then regenerates `docs/config.md` and `defaults.toml`. Because
  `defaults.ts` feeds the bindings docs too, that pull request runs alone among keymap changes.
- `docs/security/08-config-toml.md`: the new rule, and F1, F2 and F5 reworded where they say
  "config.toml" and mean every file; `docs/architecture/config-and-theme.md`.
- [ADR-008](../adr/008-config-toml.md) gets an "amended by" note, and
  [routes-file](routes-file.md) decision 12 a `(Since changed: …)` note.
- Changelog, from the commit subject: `config.toml can import other files with an import line`.

## Delivery

1. **Core.** `imports.ts` (paths, order, cycle and caps, merge with each key's file),
   `parseConfig` over merged files, the update opt-out across files, the keymap's rule for two
   files; unit and fuzz tests. Nothing calls it from the browser yet.
2. **Reading.** `ConfigHost` reads and polls every file behind `vimma.feature.configImports`,
   errors with their file in the status bar, `:source`; a near miss of `import` refused in core
   (decision 23); mochitests.
3. **Writers.** The setup, the agent's setup, `:siteunbind`, `:route add` and the bookmarks
   write-back under imports (behaviours 23 to 25); mochitests.
4. **Finish.** about:vimma's list, the template line and generated docs, the guide, the security
   page after a fresh review, the pref removed. The guide and the security page also state
   decision 24: a file named a second time keeps its first place in the order.

## Open questions

None. The questions this spec raised are answered in Design, decisions 2, 3, 10, 18, 21, 22, 23
and 24.
