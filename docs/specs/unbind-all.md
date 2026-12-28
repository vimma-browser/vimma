# Spec: unbind-all

Status: implemented · Area: core (`packages/vimma-core/src/keys/keymap.ts`, `config/config.ts`,
`config/defaults.ts`, `ui/help.ts`, `ui/key-hints.ts`), `ui/help-overlay.mts`, `tools/gen-docs.ts`, `docs/guide.md` ·
Upstream patches: none · ADR: none

Issue: [#2656](https://github.com/vimma-browser/vimma/issues/2656)

## Summary

One line in `config.toml`, `[unbind] all = true`, switches off every default key, so that the
keys Vimma answers to are exactly the ones the file binds. A few keys stay so that no config can
leave the user without a way back: `Esc` out of each mode, `:` for the command line, `ctrl+b ?`
for the list of keys, and the prefix. The same protection applies to a file that removes those
keys one at a time, which is possible today.

## Problem

Vimma's defaults can be removed only one at a time (`packages/vimma-core/src/keys/keymap.ts`,
`compileKeymap`):

- `[keys] new_tab = []` replaces one action's list of keys with an empty one.
- `[unbind] normal = ["gt", "d"]` removes sequences from one mode's defaults.

Someone who wants to design a keymap from nothing, or who brings a layout from another tool and
does not want Vimma's `d`, `x` or `gt` to fire by accident, has to list every default: several
hundred lines, which go stale each time a release adds a default key.

Nothing protects the way out, either. `[unbind] insert = ["<Esc>"]` loads today, and so does
`[unbind] normal = [":"]` with `[keys] show_keybinds = []`. `Esc` in insert mode (`mode.normal`)
and in the command line (`command.cancel`) are ordinary defaults in
`packages/vimma-core/src/config/defaults.ts`. The dispatcher's own `Esc` only cancels a
half-typed sequence (`keys/dispatcher.ts`, `busy && isEsc`); it does not leave a mode. A file with
those lines leaves a user in insert mode with no key that leaves it, and the file that must be
fixed is opened with `:config`.

## Behaviour

1. `[unbind] all = true` removes every default binding in every mode: the defaults of `[keys]`
   (Vimma's own and the Firefox keys Vimma binds, such as `ctrl+t`) and of every
   `[modal.<mode>]` table, `[modal.pdf]` included. `all = false`, the default, changes nothing.
2. `[unbind] <mode> = "all"` does the same for one mode, in both layers: `[unbind] normal = "all"`
   leaves insert mode's defaults as they are. As with a list, `normal` covers the PDF viewer's
   share of normal mode, and `pdf = "all"` removes only what `[modal.pdf]` adds. A mode still
   takes a list (`[unbind] visual = ["y"]`), and `all = true` beside a list or a per-mode `"all"`
   is accepted without a warning, since the list is then only redundant.
3. Every binding the file writes stays, in `[keys]`, `[modal.<mode>]` and `[addons.keys]`,
   whether or not it repeats a default. Copying the wanted lines from `defaults.toml` under
   `all = true` therefore gives exactly those keys.
4. Each **way out** below must have at least one key in its mode, in every config:

   | Mode                       | Action (config name)                | Default key |
   | -------------------------- | ----------------------------------- | ----------- |
   | insert, visual, element    | `mode.normal` (`normal_mode`)       | `Esc`       |
   | command                    | `command.cancel` (`command_cancel`) | `Esc`       |
   | hint                       | `hint.cancel` (`hint_cancel`)       | `Esc`       |
   | help                       | `help.close` (`help_close`)         | `Esc`       |
   | panel                      | `panel.close` (`panel_close`)       | `Esc`       |
   | index                      | `index.close` (`index_close`)       | `Esc`       |
   | resize                     | `pane.resize_exit` (`resize_exit`)  | `Esc`       |
   | normal, and the PDF viewer | `command.open` (`command_line`)     | `:`         |
   | normal, and the PDF viewer | `help.show` (`show_keybinds`)       | `prefix+?`  |

   The prefix itself stays as well: `[keys] prefix` is always one chord, which `compileKeymap`
   already enforces (`oneChord`).

5. Under `all` (global or for that mode), a way out keeps its default keys (help mode's `Esc` and `q`, for example) when the file gives its
   action no key in that mode. When the file does (`[modal.insert] "<C-c>" = "mode.normal"`), the
   default goes with the rest, so the user's key is the only one.
6. Removing a way out's last key one at a time is a config error at the line that does it:
   `[unbind] insert = ["<Esc>"]`, `[modal.insert] "<Esc>" = "scroll.down"` or
   `[keys] show_keybinds = []`, with no other key for the action in that mode. The message names
   the action, the mode and the fix, for example
   `<Esc> is the only key that leaves insert mode; bind normal_mode to another key in
[modal.insert] first`. With another key bound, the same lines load.
7. A wrong value is a config error with a suggestion where one is close: `[unbind] normal = "al"`
   (`expected a list of keys or "all"`), `[unbind] all = "yes"` (`expected true or false`),
   `[unbind] al = true` (`unknown mode "al"`, suggesting `all`). As with every config error, the
   status bar shows it with its line and the config in force keeps working.
8. `[firefox]`, `[sites."<host>"] unbind`, `:siteunbind`, `[commands]`, `[modal] insert_editing`
   and the dispatcher's counts keep their meaning. With the default `[firefox] disable = "all"`,
   a Firefox key that lost its binding does nothing: `ctrl+t` opens a tab again when the file
   binds it (`new_tab = ["ctrl+t"]`) or gives it back to Firefox (`[firefox] enable =
["ctrl+t"]`).
9. Every `:` command keeps working, since commands are not bindings: `:config`, `:source`, `:map`,
   `:tabnew` and the rest run from the command line whatever is bound.
10. The `ctrl+b ?` overlay, which `:map` also opens, lists the keymap in force. With the switch on, a line under
    the key legend says `default keys are off ([unbind] all)`, or names the modes for a per-mode
    switch. An action without a key shows `(unbound)`, as today. A default key that stayed under
    behaviour 5 is followed by `(kept)`. The `*` that marks an action changed by `config.toml` is
    drawn only on actions whose keys the file wrote, because with the switch on every other action
    differs from its default and the mark would say nothing. A per-mode switch keeps the mark as
    without the switch, since the other modes' defaults are still there to differ from.
11. Places that name an action's key (the status bar's hints, the start page, the tutor) show the
    key in force, and where the action has none, its `:` command or no key. They never show a
    default key that no longer works.
12. The built-in agent's `vimma_keys` is unaffected: it parses its keys over the default keymap,
    never the user's (`packages/vimma-core/src/agent/agent-keys.ts`).

## Research

- `compileKeymap` (`packages/vimma-core/src/keys/keymap.ts`) builds one list of entries: the
  `[keys]` layer (a user list replaces the default list per action), then each mode's
  `[modal.<mode>]` table (user entries merged over defaults per sequence), then `[unbind]`, which
  deletes a mode from every entry with that sequence, and then `[firefox] enable`. Each entry
  carries `user`, true when the file wrote it, also when it repeats a default. The switch can
  therefore be applied in the `[unbind]` step: delete the mode from every entry whose `user` is
  false.
- `validate` (`packages/vimma-core/src/config/config.ts`) accepts under `[unbind]` only a mode
  name with a list of strings, and answers an unknown mode with the closest name.
- The way-out bindings are plain entries of `DEFAULT_CONFIG.modal`
  (`packages/vimma-core/src/config/defaults.ts`): `<Esc>` in insert, visual, command, hint,
  element, help, panel, index and resize, and `:` in normal. Help is `show_keybinds =
["prefix+?"]` in `[keys]`. Normal mode's `<Esc>` is `page.stop` and leaves nothing.
- The overlay draws `*` for `keymap.isOverridden(name)` and `(unbound)` for an action without
  keys (`src/browser/base/content/vimma/ui/help-overlay.mts`, `packages/vimma-core/src/ui/help.ts`).
- `[sites."<host>"] unbind` already refuses `esc` and the prefix with a reason (`KEPT_KEYS` in
  `keymap.ts`, [site-unbind](site-unbind.md) decision 3). That rule covers what a page receives
  and is separate from this one.
- `formatConfigTemplate` (`defaults.ts`) is what `:config` writes when `config.toml` does not
  exist: `defaults.toml` with every setting commented out. `:config` never rewrites an existing
  file (`ConfigHost.sys.mts`, `mode: "create"`).
- Surfaces that name a default key without asking the keymap (behaviour 11), found with the
  first delivery and left for the second: the agent-request line and notices (`ctrl+b shift+a`
  in `ui/statusbar.ts` and `agent/agent-prompt.ts`), the split notice (`ctrl+b b`,
  `split/PaneView.mts`), the bookmarks toolbar notice (`ctrl+b shift+b`,
  `ui/bookmarks-toolbar.ts`), the add-on notices (`ctrl+b e`, `ui/addon-run.ts`), the side
  panel's header and footer (`ui/side-panel.mts`), the bookmarks panel's footer and empty text
  (`ui/bookmarks-panel.mts`), the PDF outline's footer (`ui/pdf-outline.mts`) and the help
  overlay's filter placeholder and empty-result line (`ui/help-overlay.mts`). The start page, the
  tutor, the setup's step text and the overlay's prefix legend already ask the keymap.
- Other tools, from their documentation and not checked against a version: Vim starts without its
  defaults file under `-u NONE`, tmux has `unbind-key -a`, and Vimium has `unmapAll`. All three
  remove everything and leave the way back to the user. Vimma keeps a way out instead, because
  its config is edited from inside the browser it configures.

## Design

1. **Defaults are removed after both layers are built.** The switch deletes modes from entries
   whose `user` flag is false, in the existing `[unbind]` step, so that shadowing, the
   `insert_editing` rule and the `[firefox] enable` check run on the same entries as today and no
   second code path builds a keymap. Rejected: compiling against an empty default table, because
   the default prefix, leader and the action table are still needed, and the kept keys would have
   to be added back by a separate list.
2. **A binding the file writes is the user's, even when it repeats a default.** This is the
   `user` flag's meaning today, and it makes "copy the lines you want from `defaults.toml`" work,
   because the file then reads as the whole keymap. Rejected: treating a repeated default as a
   default, because the switch would then delete lines the user can see in their own file.
3. **The ways out are checked on the finished keymap.** After every step, each row of behaviour
   4 must have an entry in its mode, so that the rule holds however the key was lost: a list, the
   switch, an override of the sequence or an empty `[keys]` list. Under the switch the default
   entry is kept rather than reported, because the file says "all" and its author cannot be expected to
   know the exceptions; removed one at a time it is an error, because the line names the key and
   is a mistake unless another key exists.
4. **Removing a way out one at a time is an error, not a warning.** A config that loads must
   behave as written, so Vimma does not load the file while quietly keeping a key the file
   removed. A file that loads today with such a line stops loading; the error names the line and
   the fix, and the release notes say so. Rejected: a warning that keeps the key, because the
   user's file and the keymap would then disagree with only a status bar line to say why.
5. **The prefix is not part of the switch.** `[keys] prefix` is a setting, not a binding, and
   every `prefix+…` binding the user writes needs it, so `all` leaves it at `ctrl+b` or at the
   user's chord.
6. **`[firefox]` is unchanged.** `disable` and `enable` decide what Firefox does with a key
   Vimma does not bind, and the switch only changes which keys Vimma binds, so the two stay
   independent and a user can combine them (`all = true` with `[firefox] disable = []` gives
   Firefox's shortcuts and nothing of Vimma's but the kept keys). Rejected: the switch also
   turning Firefox's shortcuts back on, because "no defaults" would then silently mean "Firefox's
   defaults".
7. **Generated references stay the defaults.** `docs/bindings.md`, `docs/bindings.json` and the
   tables of `docs/config.md` are generated from `DEFAULT_CONFIG` and describe the defaults,
   because they are the reference a user copies from; `config.md`'s `[unbind]` table gains the
   `all` row and the `"all"` value.
8. **A global switch and a per-mode one.** `[unbind] all = true` clears every mode and
   `[unbind] <mode> = "all"` one mode, because the per-mode form costs one branch in the same
   `[unbind]` step, and the common wish "my own normal mode, Vimma's pickers and hints as they
   are" would otherwise need dozens of lines. Rejected: the global switch alone, because keeping
   Vimma's panel and hint keys would then mean rebinding them by hand. Rejected: the per-mode form
   alone, because a clean slate would take ten lines and miss a mode a later release adds.
9. **At least one key per way out, not a fixed set of kept keys.** Each way out of behaviour 4
   needs some key in its mode, and its default stays only when the file gives it none (behaviours
   5 and 6), because "every key is yours" then holds for `Esc`, `:` and `?` too while a lockout
   stays impossible. Rejected: always keeping the default `Esc`, `:` and `prefix+?` and refusing
   any line that removes or overrides them, because a user could then never give insert mode's
   `Esc` to anything else.
10. **`:config`'s template is unchanged.** It lists `# all = false` under `[unbind]` with a
    one-line note, like every other setting, because the template already has every binding
    commented out, which is the state the switch needs; for an existing file the guide points to
    `packages/vimma-core/defaults.toml` in the repository. Rejected: a `:config defaults` command
    that opens the current `defaults.toml`, because the guide's pointer serves the same need
    without a new command. Rejected: rewriting the binding lines of an existing file when the
    switch turns on, because Vimma edits only its own lines in a user's file.
11. **The names are `[unbind] all` and `[unbind] <mode> = "all"`.** `"all"` already means "every
    one" in `[firefox] disable = "all"`, and `[unbind]` is where removing defaults is written
    today. Rejected: `[keys] defaults = false` with `[modal.<mode>] defaults = false`, because it
    puts a setting among binding names in tables whose every other key is an action or a
    sequence, and `defaults` could then never be an action's name. Rejected: `[keys]
disable_default` with `[modal] disable_default`, because two switches for one intent invite
    setting only one of them, and `[modal]` holds settings while bindings live in
    `[modal.<mode>]`.

12. **Hints and notices ask the keymap at the time they are shown.** The panels' footers, the
    side panel's header, the help overlay's filter text and the notices that named a default key
    take it from the keymap in force (`packages/vimma-core/src/ui/key-hints.ts`, and
    `keymap.howToRun` for a notice), because a text written once would name a key a reload of
    `config.toml` removed. A footer leaves out a part whose action has no key in its mode; a
    notice names the action's `:` command instead (`:bookmarks`, `:sidebar`, `:addons`, and
    `:mcp revoke` for the key that ends a grant), because a notice says what to do next and a
    command always works. Rejected: keeping the default key's name with a note that it may be
    unbound, because it would still name a key that does nothing.
    `agent_prompt`, which answers a waiting agent request, has no `:` command: under the switch
    the request line says only that a request waits, and a file that wants to answer requests
    binds it (`agent_prompt = ["prefix+shift+a"]` under `[keys]`).

## Security and privacy

No new surface. The switch reads a value from the user's own `config.toml`, which a page, an
add-on and the AI agent cannot write (`docs/security/08-config-toml.md`). The agent's key tool does
not use the user's keymap (behaviour 12), so the switch neither widens nor narrows what an agent
can do. The way-out rule removes a way for a config, the user's own or one copied from elsewhere,
to leave the browser without keyboard control.

## Tests

Vitest, `packages/vimma-core/test/keymap-unbind-all.test.ts`:

- `all = true leaves no default binding in any mode but the ways out` (behaviours 1, 4, 5)
- `normal = "all" clears normal and its pdf context and leaves insert's defaults` (2)
- `pdf = "all" removes only what [modal.pdf] adds` (2)
- `all = true beside a mode list or a per-mode "all" compiles` (2)
- `a binding the file writes stays under all, also one that repeats a default` (3)
- `a way out the file binds elsewhere loses its default under all` (5)
- `the prefix stays under all, at the default and at the user's chord` (4)
- `unbinding a way out's last key is an error that names the action, the mode and the fix`, one
  case per row of behaviour 4 and per way of losing the key (list, override, empty `[keys]` list)
  (6)
- `unbinding a way out that has another key compiles` (6)
- `[firefox] enable and [sites] unbind behave the same with the switch on` (8)
- `the agent's keys parse the same with the switch on` (12)

Vitest, `config-unbind-all.test.ts` and `help.test.ts`:

- `[unbind] all takes a boolean, a mode takes a list or "all"; other values fail with a
suggestion` (7)
- `the help model marks kept keys, says the defaults are off, and stars only the user's actions`
  (10)
- `config.md's [unbind] table lists all and "all"` (decision 7, `config-reference.test.ts`)

Mochitest, `tests/browser/browser_vimma_unbind_all.ts`:

- `with all = true, j does not scroll, a key from [modal.normal] runs, Esc leaves insert mode, :
opens the command line and ctrl+b ? opens the overlay` (1, 3, 4)
- `ctrl+t does nothing under all, and opens a tab once [keys] binds it` (8)
- `a file that unbinds insert's Esc shows the error and keeps the config in force` (6, 7)
- `the overlay shows the defaults-off line, (kept) and (unbound)` (10)
- `the status bar hints and the start page name no key that is unbound` (11)

e2e, `tests/e2e/scenarios/issue-2656-unbind-all.json`: a profile whose `config.toml` has `all = true` and
three bindings; the scenario presses a removed default, a user key and each way out, and takes
the overlay's screenshot.

## Docs and changelog

- `docs/guide.md`: "Every key is yours" gains a short example (`[unbind] all = true` with a few
  bindings) and the sentence on what stays; "config.toml" gains the way-out rule under its
  mistakes; "Firefox's keys are Vimma bindings" says what `ctrl+t` does with the switch on.
- `docs/config.md` and `defaults.toml`: regenerated (`npm run gen-docs`), with the `all` row.
- Changelog, from the commit subjects: `feat(keys): [unbind] all = true switches off every
default key` and `fix(keys): a config can no longer remove the last key out of a mode`.

## Delivery

1. The way-out rule (behaviours 4 and 6): `compileKeymap`'s final check, its errors, the guide's
   config section. It changes no default key and stands alone as a fix.
2. The switch (behaviours 1 to 3, 5, 7 to 12): config check, keymap step, help model and overlay,
   generated docs, the guide, mochitest and e2e scenario with the overlay's screenshot in the
   Omarchy theme and a stock theme.

Neither part needs a feature pref, because each is complete when it merges.
