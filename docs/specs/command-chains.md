# Spec: command chains

Status: implemented · Area: `packages/vimma-core/src/` (`keys/cmdline.ts`, `keys/keymap.ts`,
`config/config.ts` and `config/defaults.ts` for `[commands]`, `ui/help.ts`);
`src/browser/base/content/vimma/` (`host/runners.mts`, `host/VimmaHost.sys.mts`,
`ui/cmdline.mts`); `docs/guide.md`, `docs/security/08-config-toml.md`, the generated config docs
· Upstream patches: none · ADR: none. No new dependency, no pref, no new action.

Issue: [#2360](https://github.com/vimma-browser/vimma/issues/2360)

Builds on [m1-cmdline](m1-cmdline.md) (the `:` command line) and on
[firefox-keys](firefox-keys.md) decision 5 (a `[modal.<mode>]` value that starts with `:` binds a
key to a command line). Both are implemented and stay as they are; this spec adds to them.

## Summary

One key, or one typed line, runs several commands in order: `:wsnext | tabrename WS-Browse |
tabline` goes to the next workspace, names the tab and shows the tab line. In a second step a
chain gets a name in a `[commands]` table of `config.toml`, so the same chain can sit on several
keys and be typed by name. A workflow that takes three commands today then takes one key.

## Problem

- A `:` binding runs exactly one command. `"<C-p>" = ":wsnext"` works; there is no way to add a
  second command to the same key. A user who always follows one command with another types
  both, every time.
- The typed command line also holds one command. `parseCommandLine` takes the first word as the
  command and the whole rest of the line as its argument
  (`packages/vimma-core/src/keys/cmdline.ts:510-515`), so `:tabnew a | b` opens a search for
  `a | b`.
- The commands are a fixed table (`cmdline.ts:100-271`) plus every action name
  (`cmdline.ts:525-532`). `config.toml` cannot define a command, so a sequence needed on
  two keys, or in two modes, is written out twice.

## Behaviour

Step 1, the separator:

1. A `|` with whitespace on both sides separates two commands, on the typed command line and in
   a `:` binding alike (decisions 12 and 13):

   ```toml
   [modal.normal]
   "<C-p>" = ":wsnext | tabrename WS-Browse | tabline"
   ```

   The commands of a chain are its steps. A line without a separator is a chain of one step and
   behaves exactly as today. Whitespace is a space or a tab, and the start and the end of the
   line count as whitespace. A `\|` standing alone in the same way is a literal bar: the
   backslash is dropped and the step goes on (`:tabnew a \| b` searches for `a | b`). A bar
   inside a word (`https://example.com/?q=a|b`, `:grep a|b`, `:grep a\|b`) is never a separator
   and is left as typed. Quotes do not hide a spaced bar: `tabrename 'a | b'` is two steps, and
   `tabrename 'a \| b'` names the tab `a | b`.

2. Each step is parsed as a whole command line is today: a leading `:` is allowed, the command
   word may be abbreviated, an action name is a command, and an argument wrapped in one pair of
   quotes loses them (`tabrename 'WS Browse'`).
3. The whole chain is parsed before anything runs. In a binding, a step that does not parse
   **must** be a config error at the binding's path that names the step, with the suggestion the
   single command gives today, and the config last loaded stays in force. On the typed line it
   **must** show the usual error with the line left open for editing. In both cases no step has
   run.
4. An empty step (`a | | b`, a line that starts or ends with a separator) **must** be an error
   (`empty command in a chain`), found before anything runs.
5. A chain **must not** hold more than 16 steps; a longer one is an error that names the limit,
   found before anything runs.
6. The steps run in order, one after the other, in the window the key was pressed or the line
   was entered in. A step is done when its command returns: a chain does not wait for a page to
   load, a sleeping tab to wake or a notice to clear.
7. A step that fails ends the chain: the later steps **must not** run, and one error notice
   names the failed step, keeps its error text and says how many steps were left
   (`:wsnext: <the step's error>; 2 commands not run`; decision 16). When the failed step is the
   last one, its own error notice shows unchanged.
8. A step that opens the command line, a picker or a y/N question ends the chain: the later
   steps **must not** run, and a notice says so (`:wsdelete asks; 2 commands not run`;
   decision 14). The question, picker or prompt stays open for the user. A command that may ask
   only after it has returned (`:restart`, `:bookmarkopen`, `:bookmarktab`, `:drop` with a
   bookmark's title) ends the chain in the same way whether or not it asks this time
   (decision 15). When such a step is the last one, nothing is left to run and no notice is
   added. A chain never answers a question and never types into a prompt.
9. A count typed before a key bound to a chain is ignored, as it is for a `:` binding today.
10. The typed line is saved in the command line's history as one entry, as typed. Tab completes
    the command after the last separator and leaves the earlier steps as they are.
11. The `ctrl+b ?` overlay lists a chained binding in its "Commands" group as one row with the
    whole line as its description, as it lists a `:` binding today.
12. `vimma_keys`, the agents' key tool, **must** keep refusing every key that runs a command
    line, chained or not.

Step 2, named commands (decision 17):

13. A `[commands]` table of `config.toml` gives a chain a name:

    ```toml
    [commands]
    browse = "wsnext | tabrename WS-Browse | tabline"

    [modal.normal]
    "<C-p>" = ":browse"
    ```

    `:browse` then runs on the typed line, in a `:` binding and as a step of a typed or bound
    chain.

14. A name is 1 to 32 characters: a lower-case letter, then lower-case letters, digits and `_`.
    Any other name **must** be a config error at its key.
15. A name equal to a built-in command, one of its aliases or an action name **must** be a
    config error at its key that says what it clashes with. (Since changed, issue #2533: such a
    name is a warning at its key that says what it clashes with and to rename it, and only that
    name is left out; the rest of the file, its imports included, applies, because a new
    built-in command must never cost a user the rest of their config on update. A `:` binding or
    a `[commands]` line with a step that ran a skipped name, by its full name or a short form read
    with the names as written, is left out too, with a
    warning at its line, because a key or chain meant for the user's own command must never start
    a different, possibly destructive, built-in one.)
16. A built-in command and its abbreviations win over an abbreviation of a user command:
    `:br` runs `:browse` only when no built-in command starts with `br`. A user command's name
    typed in full is that command even where it also abbreviates a built-in one (a name `bo`
    and `:bo`, otherwise `:bookmark`), because names resolve right after the built-in command
    word (decision 17), and a name written in full for a line means that line; the built-in command keeps
    its full name and aliases.
17. A user command takes no argument: `:browse x` is the error `:browse takes no argument`.
18. A user command's value is checked when the config loads, as a `:` binding's line is
    (behaviours 3 to 5). A step of it that names a user command **must** be a config error, so a
    user command never runs another one. A line or binding that uses user commands counts each
    one as its steps against behaviour 5's limit, so one key or line still runs at most 16
    commands (decision 4).
19. Tab completes a user command's name, with its definition as the description. The overlay
    lists a key bound to `:browse` in "Commands", as any `:` binding.

## Research

Vimma's code was read on `main` at `ad32fabc`; Vim's rules in Neovim 0.12.6's own help
(`/usr/share/nvim/runtime/doc/`).

- **A key runs one command line today.** `compileKeymap` turns a `[modal.<mode>]` value that
  starts with `:` into a `cmdline.run` binding (`packages/vimma-core/src/keys/keymap.ts:368-370`);
  `commandOrThrow` (`keymap.ts:127-141`) parses the line with `parseCommandLine` and throws a
  `KeymapError` at the binding's path, with the first suggestion, when it does not parse. The
  host's `cmdline.run` runner parses the line again and runs it, or shows the parse error
  (`src/browser/base/content/vimma/host/runners.mts:573-577`). The action's count is not read.
  `[keys]` does not take `:` values (firefox-keys decision 5,
  `docs/specs/firefox-keys.md:404-413`).
- **A line is one command.** `parseCommandLine` matches the first word and takes the rest of
  the line, trimmed, as the argument (`cmdline.ts:510-515`), then unquotes it when one pair of
  quotes wraps all of it (`unwrap`, `cmdline.ts:450-457`). No character separates commands.
- **The typed line.** The command line's `submit` parses the line, saves it in the history,
  shows a parse error with the line left open, and otherwise closes the line before it runs the
  command, so the command finds focus where `:` was pressed (`ui/cmdline.mts:339-355`).
  Completion works on the first word and its argument (`completeCommandLine`,
  `cmdline.ts:795-797`).
- **A command does not report how it ended.** `_run` calls the action's runner and returns
  nothing (`host/VimmaHost.sys.mts:2760-2778`); `_runCommand` adds only the check for a pending
  action (`VimmaHost.sys.mts:2785-2794`). A runner says what happened in a notice. An error
  notice carries `{ error: true }` (`runners.mts:576`), but a refusal is often a plain notice: a
  workspace switch that is refused shows its text without the flag (`runners.mts:186`). Some
  commands finish later: `:sleep` shows its notice from a promise (`runners.mts:353-358`).
- **Commands that ask.** A workspace command without its argument opens the command line with
  the command typed (`workspaceRunner`, `runners.mts:199-203`), and `:tabrename` without a name
  opens a prompt. `:mcp on`, `:mcp forget`, `:control on`, `:private close`, `:wsdelete` and
  `:restart` ask a y/N question through `ask(question, yes)`, which the rename prompt shows
  (`ui/rename-prompt.mts:122`). Most ask before the runner returns (`host/mcp-ops.mts:288`,
  `host/control-ops.mts:118`, `host/private-ops.mts:243`). `:restart` does not: it awaits the
  AppImage check first (`host/restart.mts:224-231`), and `:bookmarkopen` without a title opens
  its picker after the bookmarks have loaded (`runners.mts:278-284`). The same place shows the
  check that tells whether something has taken the keys: the command line is open, the prompt
  is open, or a `dialog[open]` exists (`runners.mts:282-283`).
- **Agents.** `vimma_keys` parses an agent's keys over Vimma's default keymap, never the
  user's (`packages/vimma-core/src/agent/agent-keys.ts:107-111`, `275-276`), and refuses the
  actions `command.open` and `cmdline.run` with "the command line is the user's"
  (`agent-keys.ts:114-115`; `packages/vimma-core/test/agent-keys.test.ts:184` covers `:`).
  Nothing under `ctl/` or `agent/` calls `cmdline.open`, `cmdline.run` or `_runCommand`. The
  defaults bind no `:` line; `:` itself is `command.open`
  (`packages/vimma-core/src/config/defaults.ts:394`).
- **The config's tables.** A top-level table must be one of `TOP_KEYS`
  (`packages/vimma-core/src/config/config.ts:334-358`). A name that is not, and is not a near
  miss of one, is skipped with a warning, so that a file shared with a newer Vimma still loads
  (`config.ts:680-685`).
- **Vim.** `|` separates commands, and `\|` puts a bar in an argument (`cmdline.txt`, `:bar`,
  lines 601-603). A list of commands sees the bar as part of their argument and cannot be
  followed by another command (`cmdline.txt:605-639`). User-defined commands must start with an
  upper-case letter so that they never clash with a built-in one (`map.txt:1252-1253`). Vim
  stops a `|` sequence at the first command that fails; this was not checked in the help text
  and is stated from use.

## Design

A chain is split and parsed in core and run by the host. `cmdline.ts` gains a pure function that
splits a line into its steps and one that parses every step with `parseCommandLine`, returning
either all the steps ready to run or the first error with the number of its step. `commandOrThrow`
and the command line's `submit` call it in place of `parseCommandLine`, so a binding and a typed
line cannot disagree. The host gains one function that runs the steps through `_runCommand`,
checking after each whether the chain goes on.

1. **One parser for the binding and the typed line.** The keymap check, the `cmdline.run`
   runner and the command line all go through the same core function, because a `:` binding is
   defined as a line run as if typed (firefox-keys decision 5), and a second parser would let
   the two drift apart. Rejected: splitting in the host, because the keymap check runs in core
   when the config loads and must see the same steps.
2. **Parse everything, then run.** No step runs until every step has parsed, so that a typo in
   the third command cannot leave the first two done and the user in a half-changed state.
   Rejected: parsing each step as it is reached, because a binding's error would then appear
   only when the key is pressed, not when the config loads.
3. **An empty step is an error.** `a | | b` and a trailing separator are refused, because an
   empty step is far more often a deleted command or a slip than an intention, and a silent
   skip would hide it. Rejected: ignoring empty steps as Vim does, since Vim's reason (a bare
   `|` is itself a command there) does not apply.
4. **At most 16 steps.** A longer chain is refused when it is parsed, so that one key cannot
   start an unbounded amount of work and an error message stays readable. Sixteen is far above
   any chain a person reads at a glance; a longer sequence belongs in several keys.
5. **A chain is not an action.** It adds no entry to `actions.ts`: a bound chain stays the
   `cmdline.run` binding with a longer line, because the overlay, the bindings docs and the
   agents' refusal already handle that id, and a new id would need each of them taught again.
6. **A step is done when its command returns.** The chain does not wait for a load, a wake or a
   notice, because runners do not report completion (Research), and making each of them do so
   is a change across the host that the common chains (switch, rename, toggle) do not need.
   The guide says so, with `:open` as the example: the step after it runs before the page has
   loaded.
7. **Steps run in the window that started the chain.** Each step gets the same window state, as
   if typed there one after the other, so that a step which opens another window does not move
   the rest of the chain into it. Reason: the result is then the same as typing the commands by
   hand in that window.
8. **A count is ignored.** `3<key>` on a chain runs the chain once, because a count has no
   single meaning across several commands (repeat the chain, or pass 3 to one step), and a
   `:` binding ignores it today.
9. **The chain never feeds keys or text to a step.** A step that asks gets its answer from the
   keyboard only, because a chain that could answer `y` would turn every y/N question in Vimma
   into a line in a config file. Reason: the questions guard actions that cannot be undone
   (`:wsdelete`, `:private close`) or that widen what an agent reaches (`:mcp on`,
   `:control on`).
10. **Agents gain nothing.** `vimma_keys` keeps its own dispatcher over the default keymap and
    its refusal of `cmdline.run` and `command.open`, and no agent tool or control command
    reaches the chain parser, so that a chain in the user's config is not a way around the
    agent gate. A test pins it (Tests).
11. **One history entry per typed line.** The line is saved as typed, separators included,
    because recalling it should run the same chain again, and one entry per step would lose
    the order.

12. **The separator is a bar with whitespace on both sides.** A `|` separates two steps only
    when a space, a tab, or the start or end of the line stands on each side of it; a `\|`
    standing alone in the same way is a literal bar with the backslash dropped; a bar inside a
    word is never a separator and is left as typed, backslash included. This is Vim's character
    with a rule that fits in one sentence, and it leaves every URL alone, because a URL holds
    no space, and every pattern written without spaces around its bar. It changes today's behaviour only for a line
    with a spaced bar in its argument (`:tabnew a | b`), which `\|` restores. The line is split
    before any step is unquoted, so quotes do not hide a spaced bar: the command line has no
    quoting of its own (a step loses one pair of quotes only when it wraps the whole argument,
    Research), and a second rule for quotes would have to say what an unpaired quote means. The
    slip is loud, since `tabrename 'a | b'` leaves a second step `b'` that does not parse, and
    nothing runs (decision 2). Rejected: `|` exactly as Vim, where any bar separates and a fixed
    list of commands takes the rest of the line, because the list must be learned and a bar in a
    URL given to any other command splits the line. Rejected: `;`, as the request writes it,
    because it is not Vim's and is at least as common as a bar in URLs and text, so it needs
    the same escape rule. Rejected: a TOML array as the binding's value, because it works only
    in the config, not on the typed line, and is a second form of binding to document.
13. **Chains work in `:` bindings and on the typed line.** Both take a chain from step 1 on,
    because a `:` binding is defined as a line run as if typed (firefox-keys decision 5), two
    parsers would break that (decision 1), and typing a chain is how a user tries it before
    binding it. Rejected: bindings only, with the typed line keeping today's meaning of a spaced
    bar, because the same text would then mean one thing on a key and another when typed.
14. **A step that takes the keys ends the chain.** After each step the host checks whether
    something has taken the keys: the command line is open, the prompt is open, a picker is
    open, or a `dialog[open]` exists (the check `openByTitle` makes, Research). If so, the later
    steps do not run and a notice says how many (`:wsdelete asks; 2 commands not run`), so that
    no command ever runs behind an open question, and the user sees that the chain did not
    finish. With no step left, no notice is added, because nothing was skipped and the notice
    would cover the question's own text for no gain. Rejected: waiting until the picker or
    prompt closes and then going on, which is what the request asks for, because it needs every
    runner to report when it is done and every picker and question to report its outcome, a
    change across the host; it is left to a later spec, and this decision already covers the
    chains whose asking command is the last step. Rejected: refusing such a command anywhere
    but last when the config loads, because that cannot be decided at load: whether
    `:tabrename` asks depends on its argument, and whether a move asks depends on its target.
15. **A command that may ask after it has returned is marked in the command table.** The check
    of decision 14 runs when the runner returns, so it misses a command that asks later:
    `:restart` awaits the AppImage check first, and `:bookmarkopen`, `:bookmarktab` and `:drop`
    with a bookmark's title open a picker only once the bookmarks have loaded (Research). Each
    such command carries a mark on its row of the command table in `cmdline.ts`, and a marked
    step ends the chain when it returns, whether or not it asks this time, because the host
    cannot know then, and running the next step in the meantime is exactly what decision 14
    forbids. The mark is on the command whatever its argument, except `:drop`, where it holds
    only when the text is taken as a bookmark's title, since core already tells a URL pattern
    from a title before anything runs and a URL pattern never asks. The first implementing pull
    request reads every runner for a prompt, picker or question opened from a promise or a
    callback and marks what it finds, so that the list above is a minimum, not the whole set.
    Rejected: a timed wait after such a command, because any delay is a guess and a slow disk
    would still let a step through.
16. **The first failing step ends the chain.** The later steps do not run, because a later step
    usually assumes the earlier one worked: in `wsnext | tabrename X`, carrying on after a
    refused switch renames the wrong tab. This is also what Vim does. A step has failed when its
    command showed an error notice (`{ error: true }`) before its runner returned. The chain
    then shows one error notice that names the step, keeps the command's own text and adds the
    number of steps left, so that the reason is not replaced by the count; a failed last step
    shows its own notice unchanged. A refusal that is a plain notice today (a refused workspace
    switch, Research) gets the error flag in the same pull request, since the chain would
    otherwise run on past it; that pull request lists each notice it changes, and changes the
    flag only where the command did not do what it was asked. A failure that arrives later,
    from a promise, is not seen (decision 6). Rejected: carrying on with the remaining steps,
    each failure showing its own notice, because the notices would replace one another and the
    later steps would act on a state the user did not ask for.
17. **Named commands are step 2 of this spec, in a `[commands]` table with lower-case names.**
    They are part of this spec because the request asks for a name, and one name on several
    keys or in several modes is the gain over repeating a chain. A name is lower-case letters,
    digits and `_` (behaviour 14), because that matches every other Vimma command. A name equal
    to a built-in command, one of its aliases or an action name is a config error, and a
    built-in command and its abbreviations win over a user command's abbreviation, so that a
    config can never change what a built-in command does. A user command takes no argument and
    cannot name another user command, so a config cannot recurse and the 16-step limit bounds
    what one name runs. Names resolve in `parseCommandLine` after the built-in command word and
    before action names are tried as prefixes, from a list the host passes in as it passes
    `hidden` today (`cmdline.ts:502-510`), so core holds no config state. `[commands]` becomes
    a `TOP_KEYS` entry checked in `config.ts`, and its lines are checked with the keymap, where
    a binding's line is checked. A Vimma update that adds a command with a user's name turns
    that name into a config error at the next start, and the error says which name to change.
    Rejected: names that must start with an upper-case letter, as Vim requires, because its one
    advantage (never clashing with a later built-in command) is covered by that error, at the
    cost of commands that look unlike every other one. Rejected: delivering only the separator
    and waiting for a second request, because the request already asks for a name.
18. **Two pull requests, and no `vimma.feature.*` pref.** The separator and the named commands
    each merge as a finished, documented feature (Delivery), so `main` stays releasable after
    either one, which is the reason unfinished features go behind a pref (`CONTRIBUTING.md`,
    "Unfinished features"). Rejected: a `vimma.feature.chains` pref around step 1 until step 2
    lands, because step 1 leaves nothing half-built for it to hide, and it would only delay a
    working feature.

## Security and privacy

- **Agents.** No new reach (decision 10). An agent's keys never run a command line, and the
  chain parser is called from the keymap check, the `cmdline.run` runner and the command line
  only. `docs/security/12-agents-mcp.md` needs no new rule; the existing refusal gets a test
  with a chained binding in the user's config.
- **Full control.** `vimma-ctl send-keys` in the full role already acts as the user
  (`docs/security/01-control-socket.md`), so it can type a chain as it can type each command.
  Nothing is added to the socket.
- **Questions.** Decision 9 and behaviour 8 keep every y/N question the user's, and keep steps
  from running unseen behind an open question or picker. A command that asks after its runner
  has returned (`:restart`, Research) is not caught by a check made when the runner returns, so
  it is marked in the command table and always ends the chain (decision 15).
- **The config file.** `config.toml` is a file the user trusts and edits
  (`docs/security/08-config-toml.md`), and none of the writers that page lists (F1) writes a
  binding or would write `[commands]`. A page cannot define or change a chain. The page gains a
  rule with the implementation: a chain is parsed whole when the file loads, holds at most 16
  steps, and a `[commands]` value cannot name another user command, so a config cannot loop or
  recurse; a name is a checked string (behaviours 14 and 15). The implementing pull requests
  get the separate security review, because they change what that page covers.
- **Privacy.** A typed chain is stored where a typed command is stored today. Nothing new is
  logged or sent.

## Tests

Written first and seen to fail.

Vitest, `packages/vimma-core/test/` (step 1):

- `a spaced bar splits a line into its steps`
- `a bar without whitespace on both sides is part of the argument` (`a|b`, `a |b`, a URL with
  `?q=a|b`)
- `a backslash-bar on its own is a literal bar and the backslash is dropped`
- `a backslash-bar inside a word is left as typed` (`:grep a\|b`)
- `a spaced bar inside quotes still separates, and a backslash-bar there is a literal bar`
- `a line without a separator parses as it did`
- `the command table marks the commands that end a chain, and drop only with a title`
- `every step is parsed before the chain is returned, and an error names its step`
- `an empty step is an error`
- `a chain of 16 steps parses and one of 17 is refused`
- `each step is unquoted on its own`
- `a chained binding is one cmdline.run binding with the whole line`
- `a bad step in a binding is a KeymapError at the binding's path with a suggestion`
- `completion works on the step after the last separator`
- `vimma_keys refuses a key the user bound to a chain, and the default keymap binds none`
- `the overlay's Commands row shows the whole chain`

Mochitest, `tests/browser/browser_vimma_command_chains.js` (step 1):

- `a_bound_chain_runs_its_steps_in_order`
- `a_typed_chain_runs_and_is_one_history_entry`
- `a_typed_chain_with_a_bad_step_runs_nothing_and_keeps_the_line_open`
- `a_failed_step_ends_the_chain_and_the_notice_names_it`
- `a_step_that_opens_the_command_line_ends_the_chain`
- `a_step_that_asks_a_question_ends_the_chain_and_no_later_step_runs`
- `a_marked_command_ends_the_chain_when_it_returns` (`:bookmarkopen` with a title, then a step)
- `a_refused_workspace_switch_is_an_error_notice_and_ends_the_chain`
- `a_chain_does_not_answer_a_question`
- `a_count_before_a_chained_key_runs_it_once`
- `a_chain_with_a_bad_step_in_config_toml_is_a_config_error`

Vitest (step 2):

- `a [commands] name runs its chain from the line, a binding and a step`
- `a name with an upper-case letter, a leading digit or 33 characters is a config error`
- `a name equal to a command, an alias or an action name is a config error naming the clash`
  (since changed: `a name equal to a command, an alias or an action name is skipped with a
warning`)
- `a built-in abbreviation wins over a user command's prefix`
- `a user command with an argument is refused`
- `a user command that names a user command is a config error`
- `a user command's bad step is a config error at its key`
- `completion lists a user command with its definition`

Mochitest (step 2): `a_named_command_runs_from_a_key_and_from_the_line`,
`a_reloaded_config_replaces_the_named_commands`.

`docs/security/08-config-toml.md`'s new rule links the tests that prove it, and
`npm run security-links` checks the links.

## Docs and changelog

- `docs/guide.md`: "The command line" gains the separator, the literal bar, what ends a chain
  and that a chain does not wait for a page; the `:` binding paragraph under "Any Firefox
  command from a key" gains a chained example; with step 2, "config.toml" gains `[commands]`.
  "Features at a glance" gains one line.
- `docs/security/08-config-toml.md`: the new rule (Security and privacy).
- Step 2 adds `[commands]` to the `:config` template and `defaults.toml`, so `npm run gen-docs`
  regenerates `docs/config.md` and `defaults.toml`. Step 1 changes no action or default, so the
  bindings docs and the help snapshot stay as they are.
- The changelog lines come from the two squash subjects, for example
  `feat(cmdline): run several commands from one line or key with |` and
  `feat(config): name a chain of commands in [commands]`.

## Delivery

Two pull requests, in this order. Each is complete and useful by itself, so neither sits behind
a `vimma.feature.*` pref (decision 18). The first changes the notices of some refusals to error
notices (decision 16), so it carries screenshots of one of them.

1. **The separator.** The splitter and chain parser in `cmdline.ts`, `commandOrThrow`, the
   `cmdline.run` runner, the command line's submit and completion, what ends a chain, the mark
   in the command table, the error flag on refusals that lack it, the agent test, the guide
   and the security rule.
   Behaviours 1 to 12. Sets this spec's status note to "step 1 built".
2. **Named commands.** `[commands]` in the config, its checks, resolution on the line and in
   bindings, completion, the guide and generated docs. Behaviours 13 to 19. Sets the status to
   `implemented` and closes the issue.

Waiting for a picker or a prompt and then going on with the chain (decision 14, rejected for
now), and arguments for user commands, are not part of this spec; each gets a spec or an issue
of its own if it is asked for again.
