# Spec: keyboard-logins

Status: implemented (Delivery parts 1 to 10; part 9 turns the login key on for everyone, with
`gl` and `ctrl+b s`, and removes `vimma.feature.keyboard_logins`) · Area: core (`packages/vimma-core/src/keys/actions.mjs`, `keys/keymap.mjs`,
`keys/dispatcher.mjs`, `keys/cmdline.mjs`, `config/defaults.mjs`, `config/config.mjs`,
`ui/addons.mjs`, `ui/picker.mjs`, `ui/help.mjs`, and new `ui/addon-run.mjs`,
`ui/addon-commands.mjs`, `page/logins.mjs` and `page/frame-hints.mjs`), chrome
(`host/addon-ops.mjs`, `host/runners.mjs`, `host/window-state.mjs`, `host/VimmaHost.sys.mjs`,
`host/VimmaParent.sys.mjs`, new `host/login-ops.mjs` and `host/extension-frames.mjs`,
`actors/VimmaChild.sys.mjs`, `actors/login-field.mjs`, `actors/VimmaActors.sys.mjs`, a new actor
`actors/VimmaFrameHints*.sys.mjs`, `services/Passwords.sys.mjs`, `config/ConfigHost.sys.mjs`,
`ctl/AgentShot.sys.mjs`, `ui/picker.mjs`), docs (`docs/guide.md`, `docs/limits.md`,
`docs/security/05-add-ons.md`, `08-config-toml.md`, `09-privacy-defaults.md`,
`12-agents-mcp.md`, `13-page-modes.md`) · Upstream patches: none · ADR: none

Issue: [#1964](https://github.com/vimma-browser/vimma/issues/1964)

Engine paths are relative to `engine/` and were read in Firefox 161.0 (`config/milestone.txt`).
Vimma paths are under `src/browser/base/content/vimma/` unless they start with `packages/`,
`tests/` or `docs/`; they were read at commit `b53387d2`. Add-on facts were read from the packages
addons.mozilla.org serves (`manifest.json` and the content scripts), at the versions named with
them. Anything not confirmed from source or by a run is marked **unverified**.

## Summary

One key fills the login form of the page from the password manager the user keeps their logins
in. With Firefox's saved logins it puts the caret in the login field and opens Firefox's list of
logins; with a password manager extension it runs that extension's own fill command, or opens its
popup with the caret in it when the extension has no such command; when the manager already
shows its list of logins under the field, the key puts a label on each entry of that list. Eight
common managers,
Bitwarden, 1Password, Proton Pass and KeePassXC-Browser among them, work without any
configuration. The menus those extensions draw inside
a page become reachable with hints, and every command an extension declares can be run from a
picker or bound to a Vimma key, so an extension that needs active use no longer needs the mouse.

These parts are one extension layer, not a password feature. Vimma runs an installed extension's
toolbar button or one of its commands through one path with one set of checks, and treats every
extension's frame in a page alike; the login key is one user of that layer, beside the add-on
picker, `:addon`, the command picker and the keys of `[addons.keys]`.

## Problem

Filling a login is the most common thing a user does with an extension, and in a keyboard-driven
browser it is the step that still sends the hand to the mouse: the manager's icon inside the
field, the menu under the field and the toolbar button are all drawn for a pointer. Vimma has
parts of an answer, and each stops short.

- **No key says "fill this login".** With Firefox's saved logins and several logins for a site, or
  with `[passwords] fill_on_load = false`, the user has to focus the right field first (`gi`
  takes the first text field, which on many pages is a search box), and in a password field has
  to know that `Down` opens the list ([password-storage](password-storage.md), behaviour 2).
- **A manager's own shortcut may be a key Vimma binds.** Vimma handles a chord it binds before
  Firefox's key sets see it, so the extension never gets it (`docs/guide.md`, "Add-ons"; measured,
  Research, "Extension commands today"). Proton Pass's "Open Proton Pass" is `Ctrl+Shift+Y`, which
  is Vimma's `downloads` (`packages/vimma-core/src/config/defaults.mjs:192`); Bitwarden's popup has
  the same default on every system but Linux. The user finds out by pressing it, and the fix is
  in `about:addons`.
- **Most of the common managers have no fill command.** 1Password, Proton Pass, LastPass, NordPass,
  Dashlane and Keeper declare no command that fills (Research, "The common managers"). Their
  keyboard path is the popup, and the popup takes `ctrl+b e`, a few letters and `Enter`, or
  `:addon name`. A `[keys]` entry cannot carry an add-on's name
  ([addon-manager](addon-manager.md), decision 12). The one key that can is a `:` binding in a
  `[modal.<mode>]` table, such as `"<leader>p" = ":addon proton"`
  ([firefox-keys](firefox-keys.md), decision 5; `packages/vimma-core/src/keys/keymap.mjs`,
  `commandOrThrow`): it works in that one mode, names the add-on by the best match of typed
  letters, not by its id, and opens a popup only.
- **Hints stop at an extension's frame.** A manager's menu under a field is a frame from the
  extension, usually inside a closed shadow root. `f` labels nothing in it (measured), and while
  focus is in it Vimma treats the page as being in normal mode, so a letter typed there runs a
  Vimma action instead of reaching the menu (measured).
- **A manager's list under the field closes before hints reach it.** Proton Pass opens its list
  of logins when the field takes focus, and closes it when the field or the window loses focus
  and on an `Escape` keydown (Research, "A manager's list in a frame"). The field puts the tab
  in insert mode, where `f` types; the `Esc` that leaves insert closes the list, so the `f` that
  follows finds nothing to label. The list is on screen, and no key reaches it.
- **An extension command without a usable shortcut cannot be run at all.** KeePassXC-Browser
  declares twelve commands and gives four a default shortcut; Bitwarden's "Lock the vault" has
  none. Running one means opening `about:addons` → Manage Extension Shortcuts with the mouse, and
  the shortcut it accepts is one chord with a modifier or a function key, never a Vim-style
  sequence or a `ctrl+b` chord.

## Behaviour

Every key below can be remapped in `config.toml`, as every Vimma key can.

### The login key

1. **`login_fill`** (action id `login.fill`; command line `:login`) fills the login form of the
   selected tab's page from the user's password manager. It **must** work in normal and in insert
   mode, since the caret is often already in the login field: its default keys are `gl` in normal
   mode and `ctrl+b s` in every mode (decision 14). It works in every workspace, the agent
   workspace included (decision 19).
2. **`[passwords] manager`** (string; default `"auto"`) names the password manager the key uses:
   `"browser"` for Firefox's saved logins, a name from the table in behaviour 6, or the id of any
   installed add-on. `"auto"` means: the one enabled add-on of the table, when exactly one is
   enabled; otherwise Firefox's saved logins. With two or more of the table's add-ons enabled,
   `"auto"` **must** fill nothing and say
   `several password managers: set [passwords] manager in config.toml` (decision 15). An add-on
   counts as enabled for `"auto"` only while Firefox runs it: one that is enabled but not running
   (blocked, or failed to start) is left out, so `"auto"` takes the next choice without a notice,
   because the key cannot run that add-on either; naming it in `manager` says
   `<name> is not running`.
3. **Firefox's saved logins.** The key puts the caret in the page's login field and opens
   Firefox's own list of the logins saved for the site, with its first login selected. `Enter`
   fills that login; `Down` / `Up` and the suggestion keys (`ctrl+n` / `ctrl+p`,
   [page-suggestions](page-suggestions.md)) move; `Esc` closes the list. Nothing is written into
   the page before `Enter` (decision 16).
   - The login field is the focused field when Firefox's login manager treats it as a login
     field; otherwise the first visible username field of the focused frame, then of the tab's
     other frames in document order; a password field when the form has no username field.
   - On a page where Firefox's list starts with its "connection is not secure" row, no row is
     selected, so that `Enter` alone fills nothing there.
   - It **must** say `no login field on this page` when there is none,
     `no saved login for <host>` when Firefox has none for the field's origin, and
     `saved logins are off ([passwords] save)` when `signon.rememberSignons` is `false`; in each
     case focus and mode stay as they were.
   - (Since changed: an `Esc` pressed right after the key, before the field has focus, is the
     last word: the field is not focused, or loses its focus again, and the tab stays in normal
     mode; [insert-focus](insert-focus.md), decision 38.)
4. **A manager with a fill command.** The key runs the extension's command, exactly as that
   command's own shortcut would: the extension fills the form, and what it does with several
   matches or a locked vault is its own behaviour.
5. **A manager without a fill command.** The key opens the extension's popup with the caret in
   it, as `:addon name` does, so the user types to search and picks an item there. An add-on
   whose toolbar button has no popup gets that button's click instead, as there
   ([addon-manager](addon-manager.md), decision 5).
6. **The managers Vimma knows**, by add-on id (decision 20):

   | `manager`       | Add-on            | The key runs                         |
   | --------------- | ----------------- | ------------------------------------ |
   | `"bitwarden"`   | Bitwarden         | its command `autofill_login`         |
   | `"keepassxc"`   | KeePassXC-Browser | its command `fill_username_password` |
   | `"1password"`   | 1Password         | its popup                            |
   | `"proton-pass"` | Proton Pass       | its popup                            |
   | `"lastpass"`    | LastPass          | its popup                            |
   | `"nordpass"`    | NordPass          | its popup                            |
   | `"dashlane"`    | Dashlane          | its popup                            |
   | `"keeper"`      | Keeper            | its popup                            |

7. **`[passwords] fill_command`** (string; default empty) names the command the key runs for an
   add-on given by id, or instead of the table's. Empty means the table's command for a manager
   of the table, and the popup for an add-on given by id. A command the add-on
   does not declare (after an update, for example) **must** open the popup instead and say
   `<add-on> has no command <name>: opened its popup`.
8. **Refusals.** A manager add-on that is disabled, or not allowed in private windows while the
   window is private, fills nothing and says so (`<name> is disabled (x in ctrl+b e enables it)`,
   `<name> is not allowed in private windows (P in ctrl+b e)`).

### Menus an extension draws in the page

9. **Insert mode in an extension's frame.** While keyboard focus is in a frame of an extension
   that is embedded in a web page, the tab **must** be in insert mode: every key except `Esc` and
   Vimma's global chords reaches the frame. `Esc` returns to normal mode and gives focus back to
   the page.
   (Since changed: an add-on's options page that about:addons shows inline counts as such a
   frame of about:addons, though it sits in a `<browser>` of about:addons' own rather than in a
   frame of its tree: focus in it is insert mode, and `Esc` returns to normal mode with focus on
   about:addons, #2567.)
10. **Hints.** `f` **must** label what can be clicked inside an extension's frame that is embedded
    in the page and on screen, and typing a label presses that element, as in any other frame
    (decision 17). Top-level extension pages (an options page in a tab, a popup) stay as they
    are: pages Vimma does not reach.

### Any extension's commands

11. **The command picker.** `addon_commands` (action id `addons.commands`; `:addoncommands`; no
    default key) opens a picker of every command the enabled, listed add-ons declare
    ([addon-manager](addon-manager.md), decision 3): the add-on's name, the command's description
    (its name when it has none), and its shortcut. A shortcut that Vimma's own binding takes is
    marked `key taken by Vimma: <action>`, where `<action>` may also be `prefix` or `leader` when
    the shortcut is the prefix or the leader itself. `j` / `k` and `/` move and filter as in every
    picker; `Enter` runs the command; `Esc` closes. In the add-on picker (`ctrl+b e`), `c` on a row
    opens the command picker with that add-on's commands only.
    - A toolbar button's command without a description (`_execute_action`,
      `_execute_browser_action`) reads `Activate toolbar button`, about:addons' own label
      (`aboutAddons.ftl`, `shortcuts-browserAction2`), because the command's name means nothing
      to a user. Page actions and sidebars (`_execute_page_action`, `_execute_sidebar_action`)
      are not listed, since the extension layer does not run them (decision 5).
    - `c` on an add-on with no command the layer would run, or on one that is disabled or not
      running, keeps the add-on picker open with a notice (`<name> has no commands`, the
      disabled text of behaviour 8, `<name> is not running`), because an empty command picker
      says less and loses the user's place.
    - The rows are read once while the add-on picker stays open, and the command picker takes
      its place only if the add-on picker is still open when they arrive: `Esc`, `Enter` or a tab
      change meanwhile means the user has gone on.
    - The add-on's name, descriptions and shortcuts are shown without control or bidi
      characters, and a long add-on name is cut to 24 columns so that it never hides the taken
      mark.
      (Since changed: the add-on column shows the add-on's id when the name shows as nothing,
      and `Unnamed add-on` when the id does too (`addonLabel` in
      `packages/vimma-core/src/ui/addon-run.ts`, #2224); the notices of `c` name such an add-on
      by its id, else `This add-on` (#2221). A blank or bidi-reversed name gave a blank column
      and notices without a subject.)
12. **Keys for an add-on.** `[addons.keys]` in `config.toml` binds a Vimma key, in Vimma's key
    notation, to an add-on's popup or to one of its commands (decision 18):

    ```toml
    [addons.keys]
    "uBlock0@raymondhill.net" = ["<leader>u"]                                        # its popup
    "keepassxc-browser@keepassxc.org/show_password_generator" = ["prefix+shift+g"]   # a command
    ```

    The keys are written and behave as the keys of a `[keys]` entry do. A key that `[keys]`,
    `[modal]` or a default already binds is a config error that names both, and the rest of the
    file still loads. A binding whose add-on does not declare the command (after an update, for
    example) runs nothing and says `<add-on> has no command <name>`. `ctrl+b ?` lists these
    keys in the Add-ons group.

13. **Private windows.** A command or popup of an add-on that is not allowed in private windows
    **must not** run in a private window, from any of the paths above, from `Enter` in the
    add-on picker or from `:addon`.

### Never for agents

14. None of `login.fill`, `addons.commands`, the `[addons.keys]` actions or `:login` is available
    to an agent: `vimma_keys` refuses them, no MCP tool and no agent-role control command runs
    them, and an agent's element list never includes anything inside an extension's frame.
15. **Screenshots.** `vimma_screenshot` **must** be refused, and no image returned, while a
    frame of an extension is embedded in the tab's page or in any frame of it, whether that
    frame is drawn or hidden (decision 21). The refusal says
    `an extension has a frame of its own on this page, such as a password manager's menu; Vimma takes no screenshot of the page while it is there`.
    A sandboxed document of an extension is refused too, with the text of a frame Vimma cannot
    check ([mcp-forms](mcp-forms.md), F21). It landed outside the feature's pref (decision 12),
    since add-ons draw these frames whether or not the login key exists.

### While the user fills a login

16. **Agents wait.** From the user's login key in a tab until an `Esc` reaches that tab's page
    (behaviour 17), the user leaves its fields with a click or `Tab`, or 10 s pass with no field
    of it focused, every agent tool that names the tab (`vimma_read_page`, `vimma_elements`,
    `vimma_screenshot`, `vimma_activate`, `vimma_fill`, `vimma_hover`, `vimma_keys`,
    `vimma_console`, `vimma_bookmarklet`, `vimma_show`, `vimma_open` into the tab,
    `vimma_close_tab`) **must** be refused before anything is asked, as `in-use`, with the text
    `the user is filling a login in this tab in Vimma; try again shortly`, and logged so in
    `:mcp log`. While another page is shown in the tab the wait is in abeyance. It holds for an
    MCP agent and for Vimma's own agent, with Firefox's saved logins and with a manager add-on
    (decision 22).
17. **`Esc` closes a manager's list.** While behaviour 16 holds for the tab, or while focus is in
    an extension's frame (behaviour 9), `Esc` in insert mode **must** reach the page before Vimma
    leaves insert, so that a password manager closes the list it draws there, also when
    Firefox's own list of the field was open and took that `Esc`; and the tab **must** be in
    normal mode after that one `Esc`, whatever the page does with the key (decision 23).

### A manager's list under the field

18. **The login key labels the manager's list.** While focus is on a text field of the page and
    the manager the key resolves to (behaviour 2: the one `[passwords] manager` names, or
    `"auto"`'s one add-on) has drawn its list of logins as a frame of its own under or over that
    field, the key **must** put a label on each entry of that list, and only there, instead of
    running the manager (decision 24). Keyboard focus stays in the field, so the manager keeps
    its list open. Typing a label presses that entry, as `f` does in an extension's frame
    (behaviour 10); the tab is then in insert mode in the field again. `Esc` takes the labels
    away and leaves the list and the field as they were. This holds for every manager, with a
    fill command (Bitwarden) or without one (Proton Pass, 1Password). With no such list, or a
    list with nothing to press, the key does what behaviours 3 to 8 say. KeePassXC-Browser's
    list is part of the page, not a frame, and gets no labels: `Down` and `Enter` pick from it
    in the field (decision 24).

## Research

### What Vimma has today

- **Popups.** `ctrl+b e`, `Enter` and `:addon name` open an add-on's popup through
  `gUnifiedExtensions.browserActionFor(policy).triggerAction(win)` (`host/addon-ops.mjs:146-157`),
  the call an `_execute_action` shortcut makes; focus lands in the popup
  ([addon-manager](addon-manager.md), decision 5; `browser/components/extensions/ExtensionPopups.sys.mjs:256`,
  `Extension:GrabFocus`). `addon_popup` has no default key, and a key can carry an add-on's
  name only as a `:` binding (Problem).
- **Fields.** `gi` (`focus_input`) focuses the first text field; `i` the last-used one; `f` labels
  fields. After `i` or `gi` the tab stays in insert mode until `Esc`, wherever the page moves
  focus (`docs/security/13-page-modes.md`, K2).
- **Firefox's list.** In insert mode `Down`, `Up` and `Enter` reach the page and Firefox's
  autocomplete popup; `ctrl+n` and `ctrl+p` move in it while it is open
  (`actors/VimmaChild.sys.mjs:566-590`, `#suggestionsOpen`, reads the frame's `AutoComplete`
  actor). The saved-login list is that same popup;
  `tests/browser/browser_vimma_passwords.js:134-156` picks a login with `Down` and `Enter`. The
  suggestion keys were not run against a login list (**unverified**).
- **Hints and shadow roots.** `f` collects with one hit test over the viewport
  (`nodesFromRect`), which does not retarget, so elements in open and closed shadow roots are
  labelled (`actors/hint-collect.mjs:190-209`;
  `a_label_in_a_shadow_root_and_in_a_cross_origin_frame` in `tests/browser/browser_vimma_hints.js`).
  A subframe is asked through its own child actor, and a frame without Vimma's actor gives no
  targets (`actors/VimmaActors.sys.mjs`, `collectHints`, `visit`). The actor matches `http`,
  `https`, `file`, `about:` and `view-source:` documents and the start page
  (`actors/VimmaActors.sys.mjs:237-244`), never `moz-extension:`.
- **Agents.** `vimma_keys` runs only the action ids in `AGENT_KEY_ACTIONS`
  (`packages/vimma-core/src/agent/agent-keys.mjs:25-45`), and `vimma_fill` never fills a password
  field (`docs/security/12-agents-mcp.md`, M25 and the rules after it).

### Firefox's saved logins

- Focusing a username field that is not already filled opens the list
  (`toolkit/components/passwordmgr/LoginManagerChild.sys.mjs:682-740`, `onFocus` and
  `#onUsernameFocus`, which ends in `gFormFillService.showPopup()`); a password field's list opens
  on `Down` ([password-storage](password-storage.md), Research). `showPopup()` is a method of the
  form fill controller that any chrome-privileged code in the content process may call
  (`toolkit/components/satchel/nsIFormFillController.idl:59`).
- The login manager's child actor says whether an input is one of its login fields
  (`LoginManagerChild.forWindow(win).isLoginManagerField(input)`,
  `LoginManagerChild.sys.mjs:1373` and `:3287-3289`: a field that has been a password field, or a
  username field it marked) and finds a form's username and password fields
  (`LoginFormState.getUserNameAndPasswordFields`, `:1237`).
- On a page that is not secure, the list's first row is a warning, not a login
  (`toolkit/components/passwordmgr/LoginAutoComplete.sys.mjs:109` and `:362`,
  `InsecureLoginFormAutocompleteItem`).
- The popup's selected row can be set from chrome
  (`toolkit/content/widgets/autocomplete-popup.js:189`, the `selectedIndex` setter). That `Enter`
  then fills the selected login without a `Down` first was not run (**unverified**).
- `Services.logins.countLoginsAsync(origin, "", null)` counts the logins of an origin without
  returning them (`toolkit/components/passwordmgr/LoginManager.sys.mjs:444`). Whether it asks for
  a primary password that has not been entered was not checked (**unverified**).
- The page context menu's "Use Saved Password" fills a chosen login from the parent process:
  `LoginManagerContextMenu._fillTargetField` → `LoginManagerParent.fillForm`
  (`LoginManagerContextMenu.sys.mjs:172-200`, `LoginManagerParent.sys.mjs:602-627`). The parent
  reads the logins there (`_findLogins`, `:110-122`).

### Extension commands today

- Firefox turns each `commands` entry with a shortcut into a `<key>` in a per-extension key set.
  Its `command` listener calls `triggerAction` for `_execute_action`, `_execute_browser_action`,
  `_execute_page_action` and `_execute_sidebar_action`, and `this.onCommand(name)` for every other
  command (`toolkit/components/extensions/ExtensionShortcuts.sys.mjs:449-476`). `onCommand` emits
  the event whose listener gives the extension `activeTab` on the selected tab and then fires
  `commands.onCommand` (`browser/components/extensions/parent/ext-commands.js:13-21` and `:49-56`).
- `extension.shortcuts.allCommands()` lists every command with its description and shortcut,
  those without a shortcut included (`ExtensionShortcuts.sys.mjs:157-166`).
- A window that is private gets no key set from an extension that is not allowed in private
  windows (`ExtensionShortcuts.sys.mjs:393-399`).
- **Measured** on the artifact build of Firefox 161.0 with a temporary mochitest and a fixture
  extension (a button, three commands, a content script that adds a frame of the extension to
  `https://example.com/` inside a closed shadow root):
  - A command whose shortcut is `Ctrl+Shift+Y` (Vimma's `downloads`) did not reach the extension
    when the chord was pressed; one on `Alt+Shift+U`, which Vimma does not bind, did, in normal
    mode.
  - `WebExtensionPolicy.getByID(id).extension.shortcuts.onCommand("nokey")`, called from chrome
    for a command with no shortcut, fired the extension's `commands.onCommand` with the selected
    tab, and the extension could then run a script in that tab through `activeTab`.
  - `f` gave labels to the page's field and links and none to the two buttons in the extension's
    frame.
  - With focus moved into the extension's frame from normal mode, the tab's mode stayed normal
    (`host/VimmaHost.sys.mjs:1520-1529`, `_browserMode`, knows only whole pages without an actor).
    `Down`, `Up`, `Enter`, `Space`, `Tab`, `Esc` and an unbound letter reached the frame; `j`,
    which normal mode binds, did not.

### The common managers

Daily users are addons.mozilla.org's `average_daily_users` for the version read.

| Add-on (version read)      | Id                                           | Daily users | Commands with their default shortcut on Linux                                                                                                                                                                      |
| -------------------------- | -------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bitwarden 2026.11.0        | `{446900e4-71c2-419f-a6a7-df9c091e268b}`     | 1,051,000   | `autofill_login` `Ctrl+Shift+L`; popup `Ctrl+Shift+U` (`Ctrl+Shift+Y` on other systems); `generate_password` `Ctrl+Shift+9`; sidebar `Alt+Shift+U`; `autofill_card`, `autofill_identity`, `lock_vault` without one |
| LastPass 4.157.0           | `support@lastpass.com`                       | 380,000     | none declared                                                                                                                                                                                                      |
| 1Password 8.12.46.29       | `{d634138d-c276-4fc8-924b-40a0ea21d284}`     | 375,000     | popup `Ctrl+Period`; `lock` `Ctrl+Shift+L`                                                                                                                                                                         |
| Proton Pass 1.45.0         | `78272b6fa58f4a1abaac99321d503a20@proton.me` | 202,000     | popup `Ctrl+Shift+Y`; `open-larger-window` `Ctrl+Shift+L`                                                                                                                                                          |
| KeePassXC-Browser 1.10.4.1 | `keepassxc-browser@keepassxc.org`            | 157,000     | `fill_username_password` `Alt+Shift+U`; `fill_password` `Alt+Shift+I`; `fill_totp` `Alt+Shift+O`; `show_password_generator` `Alt+Shift+G`; eight more without one                                                  |
| NordPass 7.13.7            | `nordpassStandalone@nordsecurity.com`        | 148,000     | none declared                                                                                                                                                                                                      |
| Dashlane 6.2649.0          | `jetpack-extension@dashlane.com`             | 109,000     | popup `Ctrl+Shift+L`                                                                                                                                                                                               |
| Keeper 18.3.1              | `KeeperFFStoreExtension@KeeperSecurityInc`   | 66,000      | popup `Alt+K`                                                                                                                                                                                                      |

- `Ctrl+Shift+L` means four different things in these add-ons: fill (Bitwarden), lock
  (1Password), a larger window (Proton Pass) and the popup (Dashlane).
- Bitwarden's documentation says a second press of its fill shortcut moves to the next match
  (bitwarden.com/help/keyboard-shortcuts). 1Password's lists `Ctrl+.` for the popup in Firefox and
  a system-wide fill shortcut of its desktop app, `Ctrl+\`, outside the browser
  (support.1password.com/keyboard-shortcuts). Proton Pass's documentation was not read.
- **Menus in the page**, read from each package's scripts and not run with an account
  (**unverified** at run time):
  - Bitwarden draws its menu as frames of the extension inside shadow roots
    (`overlay/menu-button.html`, `overlay/menu-list.html`). In the field, a trusted `ArrowDown` moves focus into the list and
    `Escape` closes the menu (`content/bootstrap-autofill-overlay.js`,
    `handleFormFieldKeyupEvent`).
  - 1Password draws frames inside closed shadow roots (`inline/menu/menu.html`). In the field,
    `ArrowDown` opens the menu or moves focus into it, and `ArrowUp` or `Escape` closes it
    (`inline/injected.js`, `onKeyDown` and `onActiveInputKeyDown`).
  - Proton Pass draws a frame (`dropdown.html`) inside a closed shadow root. Its page script
    (`client.js`) has no arrow-key handler for the field; the frame's own list handles `ArrowDown`
    and `ArrowUp` once focus is in it (`dropdown.js`). How focus gets there from the keyboard was
    not found.
  - KeePassXC-Browser draws its list in the page itself, in a shadow root, not in a frame.
    `ArrowDown` in the field shows it and moves down, and `Enter` or `Tab` picks
    (`content/autocomplete.js`, `keyDown`).
- Bitwarden's and KeePassXC-Browser's handlers above act only on trusted key events. The keys
  Vimma lets through in insert mode, and the arrow presses of its suggestion keys, are trusted
  ([page-suggestions](page-suggestions.md), Research).

### Screenshots of an agent tab

Read in Firefox 161.0.1 and at Vimma's commit `9a2dc824`. What is marked measured was run in
an artifact build of that commit, with a fixture extension that adds a frame of its own to an
`https` page in a background agent tab. No manager of the table was run (**unverified** for
them).

- **Vimma today: refused, as a side effect.** `vimma_screenshot` draws the tab's viewport in
  the parent with `currentWindowGlobal.drawSnapshot(null, scale, "white")` on the tab's top
  document (`ctl/AgentShot.sys.mjs`, `draw`). Just before and again just after the drawing,
  every frame's child is asked whether a password or payment card field with a value is on
  screen; a frame without Vimma's main content actor counts as `unchecked`, which refuses the
  screenshot (`actors/AgentActors.sys.mjs`, `agentSensitiveShown`; [mcp-forms](mcp-forms.md),
  F21), and that actor never matches an extension's document (`actors/VimmaActors.sys.mjs`,
  `register`). Measured: with the fixture extension's frame in the top page, whether drawn,
  `visibility: hidden`, inserted with `display: none`, or `opacity: 0`, `agent-screenshot`
  fails with `Vimma could not check every frame of this page for payment fields`, and the
  same page without the extension gives an image. So no image of a menu that is an
  extension's frame reaches an agent today, but no rule or test says so for an extension's
  frame, and the refusal's text names payment fields.
- **`drawSnapshot` cannot leave a frame out.** Its options are `resetScrollPosition` and
  `drawView` (`dom/chrome-webidl/WindowGlobalActors.webidl:89-102`); none names a frame.
- **An extension's frame is painted as part of the page that embeds it.** Firefox loads an
  extension's frame inside a web page in that page's own content process
  (`dom/ipc/ProcessIsolation.cpp:736-750`, whose comment calls this a temporary measure), and
  the content of a frame in the same process goes into the embedding document's display list
  (`layout/generic/nsSubDocumentFrame.cpp:463`), which `PaintFragment::Record` records in one
  piece (`gfx/ipc/CrossProcessPaint.cpp:42-178`). Only a frame in another process is a piece
  of its own (`nsDisplayRemote`, `nsSubDocumentFrame.cpp:371`), and the drawing fails whole
  when one of those is missing (`CrossProcessPaint.cpp:541-562`, `ResolveInternal`).
- **The parent can tell whose frame it is, but not whether it is drawn.**
  `isEmbeddedExtensionFrame` (`host/extension-frames.mjs`) reads whose it is from a browsing
  context's document principal, and `getAllBrowsingContextsInSubtree()` lists a tab's contexts
  (`dom/chrome-webidl/BrowsingContext.webidl:103`). A sandboxed extension document has a null
  principal, whose `addonPolicy` is null (`caps/BasePrincipal.cpp:1245-1250`) and whose
  `precursorPrincipal` is the extension's (`caps/nsIPrincipal.idl:732`); the main content
  actor does not match it either (read, not run). `isUnderHiddenEmbedderElement`
  (`BrowsingContext.webidl:508-512`) is a field the embedding page's process sets
  (`docshell/base/BrowsingContext.h:343`) and every frame below inherits
  (`nsSubDocumentFrame.cpp:183-185`). Measured, it is true for a frame with
  `visibility: hidden` and false for one inserted with `display: none` and for one with
  `opacity: 0`; a frame that had a box and lost it is marked too
  (`nsSubDocumentFrame.cpp:940-946`, not run). So a frame without the mark may still not be
  drawn. The frame's element, and so its rectangle, is in the page's process.

### A manager's list while the user fills a login

Tried in an artifact build of `d2b357c0` (part 4's branch) with KeePassXC-Browser 1.10.4.1,
KeePassXC 2.7.12 and a throwaway database holding two logins for a fixture site, and with
Bitwarden 2026.11.0 against a local Vaultwarden server. Read from the add-ons' packages where
marked.

- **KeePassXC-Browser's list is part of the page.** It is a `popover` element in a closed shadow
  root of the page's own document (`content/autocomplete.js`, `showList`), not a frame of the
  extension, so it is page content like any other: neither the screenshot refusal of decision 21
  nor the exclusion of extension frames from an agent's collection (behaviour 14) applies to it.
- **`Esc` left it drawn.** KeePassXC-Browser closes the list on a trusted `Escape` or `Tab`
  keydown in the field (`content/autocomplete.js`, `keyDown`), and on a trusted click outside
  the field (`handleOutsideClick`); not on blur. In
  insert mode Vimma takes `Esc` before the page (`host/VimmaHost.sys.mjs`, `_dispatch`), so the
  field never got it: the tab returned to normal mode and the list stayed until the next fill or
  a click elsewhere.
- **Bitwarden's menu with focus in it.** Its menu is a frame of the extension (decision 21 covers
  it). Its frame's document handles a trusted `Escape` keydown by asking for focus back in the
  field (`overlay/menu-list.js`, `handleDocumentKeyDownEvent`), and the field closes the menu on
  `Escape` keyup (`content/bootstrap-autofill-overlay.js`, `handleFormFieldKeyupEvent`). With
  `Esc` taken by Vimma (behaviour 9) the menu stayed drawn (19 s and 32 s observed) until the
  field was focused and left again. With focus in the field, its menu went about 0.2 s after
  `Esc` took focus away.
- **The order of a key and a message.** Firefox sends a key to a remote page as an input-priority
  message (`dom/ipc/PBrowser.ipdl`, `RealKeyEvent`), and the page's process may run it before a
  message an actor sent earlier, so a blur sent from the parent while it handles the keydown can
  reach the page before the key. A keydown whose reply the parent asked for
  (`requestReplyFromRemoteContent`) comes back once the page has had it, whether or not the page
  called `preventDefault` (`dom/ipc/BrowserChild.cpp`, `RecvRealKeyEvent`).

### A manager's list in a frame

Read from Proton Pass 1.45.0 (`client.js`, `manifest.json`), as addons.mozilla.org serves it;
what was run is marked.

- **Proton Pass closes its list whenever focus or a key moves.** Its content script closes the
  list (`dropdown.html`, a frame of the extension) on the field's `blur` and `focusout`, on the
  window's `blur` and `focus`, on an `Escape` keydown in the document's capture phase, on a
  `mousedown` outside it, on a `wheel`, and on `popstate`, `hashchange` and `beforeunload`. So
  in insert mode the `Esc` that leaves the field closes it: Vimma's `Esc` blurs the field, and
  while the login wait is on it also sends the page the `Escape` (decision 23). An `f` after
  that has no list to label, and an `f` in insert mode is typed into the field. This is how a
  user found that no key reached the list on a login page.
- **The list's frame is 250 by 60 CSS pixels when it opens** (`dimensions: () => ({ width:
250, height: 60 })`), then sized to its entries, and is anchored to the field or to the box
  around it. For a field inside a frame of the page, the list is drawn in the top document
  (the field's frame sends `INLINE_DROPDOWN_OPENED` with its frame id), not in the field's.
- **The frame's own keys.** Once focus is in the list's document, its list handles `ArrowDown`
  and `ArrowUp` (`dropdown.js`); `DROPDOWN_FOCUS_REQUEST` and `DROPDOWN_FOCUSED` messages let
  the list take focus without closing, but no key in the field asks for it.
- **Run in an artifact build** with Proton Pass 1.45.0 installed and signed out, on
  `https://www.linkedin.com/login`: the username field shows Proton Pass's icon; a click on
  the icon draws the list under the field as a frame 250 pixels wide, right-aligned to the
  field and touching its lower edge, with one entry ("Enable Proton Pass by connecting your
  Proton account"), a `<button>` filling the frame inside React's root element, which holds the
  click listener. A mouse click on the entry opened Proton's sign-in page in a new tab.
- Bitwarden keeps a frame of its own inside the focused field as well, the button that opens its
  menu (`overlay/menu-button.html`, about 24 pixels square), beside the menu's frame
  (`overlay/menu-list.html`) when that is open.

## Design

The add-on picker with `:addon`, the login key, the command picker and `[addons.keys]` are
users of one extension layer (decision 13), and insert mode and hints in an extension's frame
apply to every extension's frame. Only the table of decision 7 and the saved-login path of
decisions 3 and 4 are about passwords.

1. **One action for every manager.** `login.fill` is a single action whose effect depends on
   `[passwords] manager`, because the user's intent is the same whatever stores the logins, and a
   key per manager would make the user learn Vimma's key again after changing managers. Rejected:
   leaving each manager to its own shortcut, because three of the four most used have no fill
   command, one of them opens its popup on a chord Vimma binds, and none can use a Vim-style key.
2. **`"auto"` is the default.** Vimma picks the manager from what is installed, so that the key
   works without editing `config.toml`: a user who installed one known manager add-on gets that
   one, and a user with none gets Firefox's saved logins. Rejected: defaulting to `"browser"`,
   because the key would then open an empty list for every user of an extension until they found
   the setting.
3. **Firefox's own list, not a picker of Vimma's.** For saved logins the key only focuses the
   field and calls the form fill controller's `showPopup()` in that frame, so the list, the fill,
   the primary password prompt, the "not secure" warning row and the rule for which origins'
   logins are offered all stay Firefox's, and Vimma's code never holds a saved login. Rejected: a
   Vimma picker filled through `LoginManagerParent.fillForm`, as the context menu does, because
   Vimma's parent code would then read the user's logins and would have to reproduce each of
   those safeguards.
4. **The field comes from Firefox's login manager.** Vimma's child asks the frame's
   `LoginManagerChild` which inputs are login fields instead of guessing from `type` and
   `autocomplete`, so that the key and Firefox's fill agree on which form is the login form,
   two-step logins with only a username field included. Vimma's focus on it counts as `gi` does:
   the tab is in insert mode until `Esc` (`docs/security/13-page-modes.md`, K2).
5. **An extension's command is run through its `shortcuts` object.** Vimma calls
   `extension.shortcuts.onCommand(name)` for a command and `triggerAction` for the popup, the two
   calls Firefox's own key listener makes (`ExtensionShortcuts.sys.mjs:449-476`), so the
   extension sees exactly what its shortcut would give it: the `commands.onCommand` event and
   `activeTab` on the selected tab. Rejected: synthesising the extension's shortcut as key
   events, because a command without a shortcut has no key, and a shortcut on a chord Vimma binds
   would come back to Vimma. Rejected: rewriting the extension's shortcut
   (`shortcuts.updateCommand`), because Firefox accepts only modifier chords there, and the
   change would outlive the `config.toml` that asked for it.
   A popup opened this way takes the keys once its page has loaded and its panel has stopped
   resizing: Vimma focuses the popup's `<browser>` then, if focus in the window is on nothing.
   Firefox asks for focus only once, after the page's load (`ExtensionPopups.sys.mjs`,
   `Extension:GrabFocus`), and from the keyboard the panel opens small and grows and moves
   around that time; on Hyprland such a popup was seen to open without the keys, while a click
   on the button worked. Focus the user moved elsewhere in the meantime stays there.
6. **Vimma checks what Firefox's key set would have checked.** Before running a command or
   popup Vimma looks the add-on up again by id through the add-on picker's filter (enabled, not
   system, built-in or hidden) and refuses a private window for an add-on not allowed there,
   because calling `onCommand` directly skips the key set that Firefox does not install in that
   case (`ExtensionShortcuts.sys.mjs:393-399`).
7. **The table holds ids and command names only.** Each entry of behaviour 6 is an add-on id, the
   name of its fill command or none, the short name `config.toml` uses, and the add-on version
   it was read at; it lives in `packages/vimma-core/src/page/logins.mjs`. Vimma ships no code of
   a manager and reads nothing from its vault, so that an entry can go stale but cannot do harm:
   a command the installed version no longer declares falls back to the popup with a notice
   (behaviour 7), which still gives the user a keyboard path and says that the entry is out of
   date.
8. **An extension's frame in a page is insert mode.** When the focused frame of a tab belongs to
   an extension, the parent treats the tab as it treats a whole page without Vimma's actor
   (`_browserMode`): insert. The parent decides this from the focused browsing context's
   principal, never from a report by the page, so that a page cannot claim it. Reason: a menu the
   user moved into is a place to type and pick, and a `j` that scrolls the page under it, or an
   `x` that closes the tab, is never what was meant.
   (Since changed: an extension's document in a `<browser>` that a page of the tab holds, as
   about:addons holds an add-on's inline options page, counts too, while the parent's focused
   element is that `<browser>`. Its context tree is apart from the tab's, and about:addons runs in
   the parent process, whose own focus moves `focusedContentBrowsingContext` does not follow; the
   parent's focused element does. Reason: an options page is a place to type, as a menu is, and
   before this the tab stayed in normal mode with the field focused, so letters ran Vimma's
   actions and `Esc` did not leave it, #2567.)
9. **Hints in an extension's frame come from an actor of their own.** A second, smaller actor
   pair, `VimmaFrameHints`, is registered for `moz-extension:` documents with `allFrames`, and
   answers only in a frame embedded in a web page. It handles two messages: collect the targets'
   rectangles and kinds, and press one. It returns no text, link address or field value, because
   an extension's menu lists the user's account names, and nothing Vimma collects for live grep,
   page reads or an agent may ever include them. Rejected: adding `moz-extension:` to the main
   actor's `matches`, because every message that actor handles (text for live grep, an agent's
   page read and element list, scrolling, copy mode) would then run in the extension's frames
   and pages. Rejected: one label for the whole frame that moves focus into it, because a menu
   that does not handle focus arriving from outside leaves the user in a frame with no visible
   caret.
10. **`[addons.keys]` compiles into the keymap as actions with fixed data.** Each entry becomes
    a binding of `addons.run` carrying the add-on id and command from `config.toml`, so that the
    dispatcher, `ctrl+b ?` and the conflict check treat it as any other binding. The data is
    fixed when the file loads; no key typed later and no page supplies it. This is the mechanism
    [addon-manager](addon-manager.md) decision 12 left out of scope. An entry naming an add-on
    that is not installed is kept and says `<id> is not installed` when pressed, so that one
    `config.toml` works on machines with different add-ons.
11. **Vimma keeps its own bindings.** A manager's shortcut that Vimma's binding takes
    (`Ctrl+Shift+Y`) stays Vimma's, and the command picker marks it and runs it, because a
    default that changed with the installed add-ons would make Vimma's keys differ between two
    machines with the same `config.toml`.
12. **Behind `vimma.feature.keyboard_logins`.** The feature lands over several pull requests and
    is off until the last one, so that `main` stays releasable (`CONTRIBUTING.md`, "Unfinished
    features"). Delivery part 9 removes the pref, every read of it and the test setup that turned
    it on; from then on `[passwords] manager` and `fill_command` are in `defaults.toml` and the
    `:config` template, and `[addons.keys]` is there as a commented example.
13. **One extension layer, with the login key as one of its users.** What Vimma runs for an
    extension is a target: an add-on id with either one of the add-on's commands or its toolbar
    button. Every path that runs one (`Enter` in the add-on picker, `:addon`, the command
    picker, an `[addons.keys]` binding, and `login.fill` with a manager add-on) calls the same
    function of `host/addon-ops.mjs`, which applies decision 6's checks and makes decision 5's
    two calls. Its pure half, the target with its `config.toml` notation and the refusal texts,
    is core `ui/addon-run.mjs`, and its actions are `addons.*` (`addons.picker`, `addons.popup`,
    `addons.commands`, `addons.run`). The rules for an extension's frame in a page (decisions 8
    and 9) ask whose frame it is, never what the extension does. `login.fill` adds only what is
    about logins: the table of decision 7 in core `page/logins.mjs`, which turns
    `[passwords] manager` into a target, and the saved-login path in `host/login-ops.mjs`.
    Reason: a password manager is the extension used most, not another kind of extension, so a
    path of its own would hold the filter and private-window checks a second time, where the two
    copies can drift apart; and a content blocker, a translator or a reader extension needs the
    same keys. Rejected: a login module that runs extensions itself, because the command picker
    and `[addons.keys]` would then depend on password code or copy it.
14. **`gl` in normal mode and `ctrl+b s` in every mode.** `login_fill` has two default keys:
    `gl` in `[modal.normal]`, a `g` sequence beside `gi`, and `prefix+s` in `[keys]`. Reason:
    the key is most often wanted with the caret already in the login field, where `gl` types
    text, and a `ctrl+b` chord works in every mode without taking a chord from pages or
    extensions; in normal mode the two letters are the shorter way. No default binds either
    (`packages/vimma-core/src/config/defaults.mjs`). Rejected: `gl` alone, because in
    a focused field it types text; no default key, because a feature whose point is one key
    would then start with an edit of `config.toml`; `ctrl+shift+l`, because it is Bitwarden's
    fill but 1Password's lock, Proton Pass's larger window and Dashlane's popup.
15. **`"auto"` prefers the one installed manager add-on to Firefox's saved logins.** When exactly
    one add-on of the table is enabled, `"auto"` uses it, whether or not Firefox also holds
    saved logins, because a user who installed a password manager uses it, first-run setup
    already offers to turn Vimma's saving off for them ([password-storage](password-storage.md),
    behaviour 5), and `manager = "browser"` is one line for the rest. Rejected: Firefox's saved
    logins first, because a manager's user whose profile still holds a few saved logins would
    get Firefox's list instead of their vault until they found the setting; neither, with a
    notice, because the key would then do nothing for the same user until `config.toml` is
    edited. With two or more of the table's add-ons enabled `"auto"` still fills nothing and
    says so (behaviour 2), since Vimma cannot tell which vault is meant.
16. **The list of saved logins opens with its first login selected.** For Firefox's saved logins
    the key opens the list and selects its first login, so that one `Enter` fills it; on a
    page whose list starts with the "connection is not secure" row it selects nothing
    (behaviour 3). Reason: it is one key more than filling at once, it keeps decision 3's
    promise that Vimma never reads a saved login, and the user sees which login, saved for
    which site, before it is written into the page. Rejected: the list with nothing selected,
    as Firefox opens it on focus, because `Down` and `Enter` are a key more for the same
    information;
    filling at once when exactly one login is saved for the page's exact origin, because
    Vimma's parent code would have to fetch the login and hand it to
    `LoginManagerParent.fillForm`.
17. **Hints label each entry of an extension's frame, in a pull request of their own.** `f`
    labels every element that can be clicked in an embedded extension frame, through the actor
    of decision 9, because hints are how Vimma replaces the pointer everywhere else, a
    manager's menu and the icon in its field are drawn for a pointer, and Proton Pass's menu
    has no keyboard path from the field that could be found (Research, "The common managers").
    The actor lands late and alone (Delivery), because a content actor in extension frames is
    the most security-sensitive part of this spec and gets a review of its own. Rejected: one
    label per extension frame, for the reason decision 9 gives; no hints, because the managers'
    own arrow keys do not reach every menu.
18. **`[addons.keys]` belongs to this spec.** Keys for an add-on's popup and commands (behaviour
    12, decision 10) are built here, because they run on the layer of decision 13 that the
    login key and the command picker already need, and without them an extension that needs
    active use still has no Vim- or tmux-style key: a `:` binding reaches a popup only, in one
    mode, by a match of the add-on's name (Problem). Rejected: a spec of its own later, because
    it would add no design beyond decision 10; never, because an add-on's own shortcut in
    `about:addons` is one chord with a modifier or a function key, and cannot be a sequence or
    a `ctrl+b` chord.
19. **The login key works in the agent workspace.** In an agent tab the user brought forward,
    `login.fill` behaves as in any other tab, because the key is the user's own and grants a
    site nothing; Firefox's fill on page load and an extension's own shortcut already work
    there, so a refusal would add a step for the user without closing anything. An agent still
    cannot press the key, read a password field or fill one (behaviour 14). Rejected: refusing
    the key there with a notice, for that reason.
20. **The table lists eight managers.** Bitwarden, KeePassXC-Browser, 1Password, Proton Pass,
    LastPass, NordPass, Dashlane and Keeper (behaviour 6), the last six as popup entries,
    because the table only recognises what the user already installed, so a longer table makes
    `"auto"` work for more users at the cost of one line each. It recommends nothing: first-run
    setup's list of managers stays as it is ([password-storage](password-storage.md),
    decision 10). Rejected: a table of Bitwarden, 1Password, Proton Pass and KeePassXC-Browser
    only, because a user of one of the other four would then have to find `manager` and their
    add-on's id.
21. **A screenshot is refused while an extension's frame is in the page, as a stated rule.**
    A password manager's menu over a login field lists the user's account names, which
    nothing Vimma collects for an agent may include (decision 9), and a screenshot would hand
    them over as an image. `vimma_screenshot` is therefore refused while any browsing context
    of the tab is a frame of an extension embedded in a page (behaviour 15). The parent reads
    it from each context's document principal (`isEmbeddedExtensionFrame`, as decision 8
    reads whose frame has focus). It looks before any frame is asked about its fields, so
    that the refusal is this one and not F21's, and again as soon as the drawing is done,
    before the frames are asked a second time, so that a frame added during the drawing
    discards the image; a frame that arrives while the frames are first asked may still get
    F21's text. Today such a screenshot is already refused, but only because Vimma's main
    content actor does not match an extension's document and F21 refuses a page with a frame
    it cannot check (Research, "Screenshots of an agent tab"): the refusal speaks of payment
    fields, and no rule or test names an extension's frame, so a change to that actor's
    matches or to F21 would open it unnoticed. The rule is therefore stated on its own, with
    its own notice and tests. Refusing was chosen over drawing the page without the frame
    because it needs only what the parent already knows and fails towards no image.
    Rejected: leaving the frame out of the drawing, because Firefox paints an extension's
    frame into the same piece as the page that embeds it and `drawSnapshot` has no option
    that names a frame, so it would take a patch to Firefox's layout painting. Rejected:
    painting over the frame's rectangle in the finished image, because the frame's element
    is in the page's process, which would report the rectangle in a message separate from
    the drawing, and a menu that opens, moves or grows between the two is drawn uncovered
    with nothing to show that it was. Rejected: hiding the frame in the page while the
    screenshot is taken, because that changes a document the page and the extension both
    watch and can change back. Rejected: leaving it to F21's refusal, for the reasons above.
    Not built: a screenshot while the extension's frame is hidden, because Firefox's mark of
    a hidden frame is set for only some of them (measured: not for a frame inserted with
    `display: none`, nor for `opacity: 0`) and is a report of the page's process, so the
    exception would help little, and today's refusal makes none either. Not built: watching
    for a frame that is attached and removed again during the drawing, between the two
    looks, because F21 accepts the same moment for a value, and the order in which the
    parent hears of a new frame and of the finished drawing was not checked.

    The cost, as today, is that an extension which keeps a frame of its own in every page,
    drawn or hidden, leaves an agent no screenshot there, and that a manager refuses for as
    long as its menu, or the icon in its field, is a frame in the page (Bitwarden's
    `overlay/menu-button.html`); how long the managers of the table keep their frames in a
    page was not run. The notice also tells the agent that some extension has a frame in the
    page, which today's text does not; it names no extension, and the agent needs the reason
    to stop asking. F21's refusal of a frame Vimma cannot check stays as it is, and covers a
    sandboxed document of an extension with its own text, because `isEmbeddedExtensionFrame`
    is shared with decision 8 and reads `addonPolicy` only. Not covered, because Firefox
    cannot tell it from the page's content: what an extension draws in the page's own
    document (KeePassXC-Browser's list), in a frame of the page's own origin that its script
    fills (`about:blank`, `srcdoc`), or in a frame of a website that it adds to the page (no
    manager of the table was checked for one). The refusal is outside
    `vimma.feature.keyboard_logins`, because add-ons draw these menus in an agent tab whether
    or not the login key exists.

22. **Agent tools wait on the tab while the user fills a login.** From the user's login key in a
    tab, every agent command that names that tab is refused (behaviour 16), because a password
    manager may draw its list of logins in the page's own document, where it is page content to
    every agent tool and neither decision 21 nor the exclusion of extension frames applies
    (Research, "A manager's list while the user fills a login"), and the user's logins are the
    user's business while they pick one. Vimma cannot tell a manager's elements from the page's, so
    it holds the whole tab for as long as such a list can be drawn.
    - **It starts** at the key, for either store, before the key runs anything, and only from the
      user's key or `:login` (`host/runners.mjs`); no agent tool and no page can start it
      (behaviour 14).
    - **It ends** only where a list closes or cannot have been drawn: when an `Esc` reached the
      page (decision 23), since a manager closes its list on it; 1 s after the user's click or
      `Tab` takes focus out of the fields, since KeePassXC-Browser closes its list on both
      (Research) and the click comes after the press that moved focus; and 10 s after the key if
      no field of the tab took focus by then, because a key that focused nothing (a refusal, a
      locked vault, a manager's popup) drew no list in the page. Leaving insert mode another way
      does not end it, since the list stays drawn then: a remapped `normal_mode` key sends the
      page no `Escape`, and a page's own blur closes no KeePassXC-Browser list. That the user
      left the fields is read from what the parent saw, a trusted press on the page or a `Tab`
      the window let through to it within 0.5 s before a report that focus left the fields,
      because the page's own report counts as the user's any focus its script makes while it
      handles the user's keys. Another top document holds the wait in abeyance rather than
      ending it, so that the same document, back from the back-forward cache with its list, is
      held again. Switching to another tab does not end it either, since the field keeps its
      focus there. The wait follows the tab, not its `<browser>`, which a tab moved to another
      window changes.
    - **One check for every agent.** `runAgentCommand` refuses a command that names the tab
      before anything is asked, and MCP agents and Vimma's own agent both run through it. Only
      the agent workspace's tabs the connection may name are looked at: a tab id of any other
      tab gets the command's own refusal, so that an agent cannot learn when the user logs in
      elsewhere. A question that was waiting when the key came is not withdrawn, because the
      agent question already goes back to waiting while a field has focus (decision 14 of
      [vimma-mcp](vimma-mcp.md)), and the user may answer it after the login, when it runs as
      asked; a yes while the wait is on is refused before anything runs. A command that was
      running when the key came gets the refusal in place of its result or error, so that no
      list drawn meanwhile reaches the agent; a click or fill it made before the key stays made.
      Each refusal is logged in `:mcp log` as `in-use`, the last as stopped by it.
    - **The refusal is `in-use`**, because the user is using the tab and every agent client
      already words that reason (an older `vimma-ctl` too); Vimma's own text and the reason's
      text for the model name the login.
    - **What still runs:** commands that name no tab (`vimma_tabs`, `vimma_open` of a new tab,
      the API tools), because they read nothing of the tab's page; an API call is tied to a
      service's sign-in, not to a tab ([agent-apis](agent-apis.md)).

    Rejected: refusing only the screenshot, the page read and the element list, because the
    list's entries are elements a click reaches too; looking for a manager's list in the page, because it is the
    page's own markup; a fixed time after the key, because the list stays as long as the field
    has focus; ending the wait whenever the tab leaves insert, because the list stays drawn
    after a remapped key or the page's own blur. Its cost: after a remapped `normal_mode` key the
    agent waits until the user's next click or `Tab` out of the fields, or another page.

23. **`Esc` reaches the page first while the user fills a login, and in an extension's frame.**
    While the wait of decision 22 is on, or while focus is in an extension's frame (decision 8),
    `Esc` in insert mode goes on to the page, so that KeePassXC-Browser's field and Bitwarden's
    menu get the `Escape` keydown they close on (Research). The tab is in normal mode from the
    keydown on, held there against the page's own focus as after any `Esc` (K4), so the next key
    is Vimma's; the field or frame loses focus when the page's reply to the key comes back, or
    after 5 s without one, whatever the page did with the key, so a page cannot keep the tab in
    insert by taking `Esc`. The blur waits for the reply because a blur sent with the key could
    reach the page first (Research, "The order of a key and a message"), and the key would then
    go to the page's body. The wait of decision 22 ends with that blur, unless no reply came.
    - **When Firefox's own list of the field is open** (the saved-login list the key opens, or
      one that opened on focus), Firefox's form fill takes that `Esc`, closes its list and
      withholds the key from the page (`nsFormFillController::KeyDown`), so a manager's list in
      the page would stay. Vimma then presses another `Esc` for the page, as a keyboard's key
      (`actors/enter-key.mjs`), once the reply says the first was handled: the page's process
      already counts Firefox's list as closed (`AutoCompleteChild.closePopup`), so it reaches
      the field, and its reply blurs it and ends the wait. At most two are pressed, since an
      `Esc` on a row's secondary action only leaves that action; when Firefox's list is still
      open after them the wait stays. The page so gets an `Escape` that plain Firefox keeps from
      it after closing its list, so a login dialog that closes on `Escape` closes too; that is
      the key the manager's list needs, and the user pressed `Esc`.
    - **The page's own focus while the key is on its way** is not the user's, though the page
      handles the user's key then: the hold of `Esc` stays, and the tab stays in normal mode. A
      late reply leaves alone an insert the user entered after the `Esc` (`i`, a click into a
      field) and a newer login key. Rejected: closing Firefox's
      list from the parent before the key, because that message can reach the page's process
      after the key, which goes with input priority; a second `Esc` for the user to press,
      because one `Esc` leaving insert is a promise of insert mode
      (`docs/security/13-page-modes.md`, K4).
    - Only `Esc` goes to the page: a remapped `normal_mode` key would send the page another key,
      which no manager closes its list on (decision 22 keeps the wait then).

    One `Esc` still leaves insert mode, and the address bar's `Esc` is not a page's. Rejected:
    `Esc` to the page in every insert mode, because web apps act on `Escape` in a field (closing
    a dialog, cancelling an edit), which Vimma's `Esc` has never done. That Bitwarden's menu,
    with focus in it, closes on this `Esc` was read from its scripts, not run (**unverified**).

24. **The login key labels the manager's list when one is open.** With the list of logins of the
    manager the key resolves to drawn as a frame under or over the focused field, the key labels
    that list's entries, f-style, with focus left in the field (behaviour 18), because the list
    is what the user is looking at, and one key for "log in" is easier to learn than two. A
    manager that closes its list when the field loses focus or gets `Escape`, as Proton Pass
    does (Research, "A manager's list in a frame"), can be reached only by a key that sends the
    page neither: the labels are drawn in chrome and hint mode keeps every key from the page
    ([m1-hints](m1-hints.md)), so the field keeps its focus and hears nothing. Rejected: a new
    hint key for insert mode, because it would be one more key to learn and to keep off the
    page's own chords, for the one case of a manager's list.
    - **Which frames count:** only a frame embedded in the page whose document's principal
      belongs to the add-on the key resolves to, read in the parent from the browsing context
      (`isEmbeddedExtensionFrame`, as decision 8); never a frame of another add-on, a web
      page's frame or the page's own elements, since another add-on's frame could be any
      extension's and the user named one manager. The frame is in the field's document or in
      one around it, since Proton Pass draws a framed field's list in the top document. It must
      be drawn (no `visibility: hidden` or `opacity: 0` on its element) and lie under or over
      the field: from 96 to 640 CSS pixels wide (or as wide as the field and 48 pixels on each side, for a list
      sized to a wide field), starting at most 48 pixels left of the field and sharing some of its width, overlapping the field's edge by at most 4 pixels and at
      most 48 pixels from it. Reason: a manager keeps other frames in the page, such as
      Bitwarden's button inside the field and a save prompt or notification bar across the top
      of the page, and labelling one of those would take the key from the fill command or the
      popup; the narrowest list read is 250 pixels wide and every list read is drawn against
      the field. The frame is labelled only while it shows the document whose add-on was checked, read
      before any reply of the page is awaited, so a page that points the same frame at another
      add-on's page meanwhile gets no label on it.
      The rectangles come from the page's process and are checked in core
      (`parseLoginListReply`, `isLoginList`): a page that misreports them can only make the key
      label that manager's own frame or not label it. Where the labels are drawn is the page's
      report too, as for `f` (`docs/security/13-page-modes.md`, K18): a page can move the
      manager's labels over a list of its own, so that a label the user reads as one login
      presses another of the manager's entries. Accepted, because those entries are the logins
      the manager offers for this site, a page that wants a login filled needs no trick for
      it, and the user sees the field filled before sending anything.
    - **A box that only listens holds no label of its own when its entries fill it.** In an
      extension's frame, an element found only by its listeners, half or more of whose box the
      targets inside it cover (the root element a framework listens on, as React's in Proton
      Pass's list), gets no label: its label would press the root, which none of the entries'
      handlers answers, while a press on an entry reaches the root's listener as the click
      bubbles. A row that listens itself and holds a small button keeps its own label, because
      the button covers little of it and may do something else than the row. This holds for
      `f` in such a frame too (decision 17). Measured: with Proton Pass 1.45.0 signed out, the
      list's one entry and its root were both labelled at the same place, and the label drawn
      on top pressed the root, which did nothing.
    - **Focus must be on a text field of the page.** A list still drawn after its field lost
      focus, or with focus on nothing, is not the list the key was pressed for; the key then
      runs the manager as before.
    - **Only that frame's entries are labelled**, because a few short labels on the list are
      what the user scans, and the page's own targets would push longer labels onto the list's
      entries. `f` in normal mode still labels the whole page with the frame (behaviour 10).
    - **A list with nothing to press** (a line of text, a prompt to sign in to the manager drawn
      as text) gets no labels, and the key runs the manager as with no list, because the
      command or the popup still offers a way in from the keyboard and labels on nothing do not.
    - **`Esc` in hint mode is Vimma's.** The page gets no `Escape`, so the list stays open and
      the field keeps its focus; the next `Esc` leaves insert mode and reaches the page as
      decision 23 says, which closes the list.
    - **A manager with a fill command gets its list labelled too**, because the user is looking
      at the list and may want another login than the command would fill; with the list
      closed, the key runs the command as before.
    - **KeePassXC-Browser's list is not labelled**, because it is drawn in the page's own
      document (Research, "A manager's list while the user fills a login"), where Vimma cannot
      tell its elements from the page's, and because `Down` and `Enter` in the field already
      pick from it; the key keeps running its fill command.
    - **Nothing runs the manager.** A label presses the entry through the frame's own hints actor
      (`VimmaFrameHints:Press`, decision 9), as the user's `f` does, so the manager gets a click
      on its own entry and no `activeTab`; nothing but rectangles and kinds leaves the frame,
      and an agent's collection never asks for them (behaviour 14).

## Security and privacy

- **Who can start it.** Only the user's key or command line in the focused window starts a
  fill, a command or a popup. `login.fill`, `addons.commands` and `addons.run` are not in
  `AGENT_KEY_ACTIONS`; the agent role of the control socket and the MCP tools get no command for
  them; a page reaches none of it. A full-control connection (`send-keys`) types as the user's
  keyboard, as for every other key (`docs/security/01-control-socket.md`).
- **Vimma never holds a password.** For Firefox's saved logins Vimma focuses a field and opens
  Firefox's list; the login objects stay in Firefox's own code (decision 3). For an extension
  Vimma sends an event; the vault is the extension's. No user name, origin of a login or command
  argument is written to a log or to `about:vimma`.
- **`activeTab`.** Running an extension's command gives that extension `activeTab` on the
  selected tab, as its own shortcut does (measured). Vimma therefore runs only commands of
  add-ons the user installed and that pass the add-on picker's filter, named by the table, by
  `config.toml` or by the user's choice in the picker, and never from text a page or an agent
  supplies.
- **Filling still shows the page the password.** A filled password is a field value the page's
  scripts can read, with this key as with a click. The key adds no new exposure, and with
  `fill_on_load = false` it keeps that setting's promise: nothing is written before the user's
  `Enter`.
- **Extension frames.** The hints actor in an extension's frame answers only the parent's
  request for the user's own `f` or login key (decision 24), with rectangles and kinds. The parent **must not** ask it for
  an agent's collection (`vimma_elements`, `vimma_keys`' `f`, a screenshot's labels), so an
  agent cannot list or press an entry of a password manager's menu, and a screenshot is
  refused while such a frame is in the page, so the account names in the menu do not reach an
  agent as an image either (behaviour 15, decision 21). A menu drawn in the page's own
  document is not a frame and is not covered. Insert mode in an extension's frame gives keys to that
  extension's document, not to the page embedding it: the page cannot read them across the
  origin boundary. A page can embed an extension's web-accessible page and focus it from
  script; the cost is that the user's next keys go to that extension's frame until `Esc`, which
  the status bar's mode shows, and that an agent's screenshot of that page is refused while the
  frame is there, as it is of a page with a `data:` frame.
- **The agent workspace.** Add-ons run in every workspace and saved logins are shared by all of
  them (`docs/limits.md`). The login key works in an agent tab the user brought forward as in
  any other tab (decision 19); an agent still cannot press it (behaviour 14), and every agent
  tool on that tab waits while a manager's list may be drawn (behaviour 16, decision 22),
  because a manager's list in the page's own document is page content to an agent's tools.
- **Review.** Parts 2 to 5, 7 and 8 of Delivery change a content actor, the page modes, what
  runs with an extension's `activeTab`, the text of `config.toml` that reaches such a command, or
  the agent exclusions: each updates its page of `docs/security/` and gets a review by a fresh
  session before merging.

## Tests

Written first and seen to fail.

### Vitest (`packages/vimma-core`)

- `logins.test.ts` (new): `auto picks the one known manager that is installed and enabled`;
  `auto picks the browser when no known manager is installed`; `auto with two known managers
picks none and says so`; `a known name resolves to its add-on id and fill command`; `an unknown
value is an add-on id`; `fill_command overrides the table`; `every entry of the table names the
version it was read at`.
- `addon-run.test.ts` (new): `a key without a command means the button`; `a key splits at its
first slash into id and command`; `a disabled add-on is refused`; `a private window refuses an
add-on not allowed there`; `a command the add-on does not declare is refused`; `for the login
key a command the add-on does not declare opens the popup with a notice`; `an add-on that is
not installed says so`.
- `frame-hints.test.ts` (new): `a reply of rectangles and kinds is kept`; `a reply with a text,
an address or a value is refused whole`.
- `logins.test.ts`, for behaviour 18: `a frame drawn under the field is its list`; `a frame inside
the field, the manager's icon, is not a list`; `a frame narrower than a list, such as the icon
of the next field, is not one`; `a frame farther from the field than the gap is not its list`;
  `a bar across the page just above the field is not its list`; `a list as wide as a wide field is
its list`;
  `parseLoginListReply`: `a key more anywhere, a text in it, refuses the whole reply`.
- `config-passwords.test.ts`: `manager defaults to auto and fill_command to empty`; `a manager
that is not a string is a config error`; `defaults.toml lists them under [passwords] with their
defaults`; `an invisible or bidi character in either is a config error, as in [addons.keys]`.
- `defaults.test.ts`: `login_fill is gl in normal mode and prefix+s in every mode`.
- `addons.test.ts`: `the command rows show the add-on, the description and the shortcut`; `a
shortcut Vimma binds is marked with the action that takes it`; `commands of disabled, system
and hidden add-ons are not listed`.
- `keymap.test.ts`: `[addons.keys] binds addons.run with the id and command`; `an [addons.keys]
key that another binding has is refused, naming both`; `an entry without a command means the
popup`.
- `agent-keys.test.ts`: `login.fill, addons.commands and addons.run are not agent actions`.
- `help.test.ts`: `ctrl+b ? lists login_fill and the [addons.keys] bindings`.

### Mochitests (`tests/browser/`)

- `browser_vimma_login_fill.js` (new), with a saved login and
  `tests/browser/file_vimma_login_form.html`: `the_key_focuses_the_username_field_and_opens_the_list`;
  `enter_fills_the_selected_login`; `nothing_is_filled_before_enter`;
  `from_a_search_field_it_moves_to_the_login_field`; `a_password_only_form_gets_the_list`;
  `the_field_in_a_cross_origin_frame_is_found`; `an_insecure_page_selects_no_row`;
  `no_login_field_says_so_and_keeps_the_mode`; `no_saved_login_says_so`;
  `save_false_says_saved_logins_are_off`; `the_key_works_from_insert_mode`;
  `the_key_works_in_the_agent_workspace`.
- `browser_vimma_login_fill_addons.js` (new), with fixture extensions under the table's ids:
  `auto_runs_the_one_known_managers_fill_command`; `the_command_gets_active_tab`;
  `a_manager_without_a_fill_command_opens_its_popup_with_focus`;
  `two_known_managers_fill_nothing_and_say_so`; `a_missing_command_opens_the_popup_and_says_so`;
  `a_disabled_manager_is_refused`; `a_private_window_refuses_a_manager_not_allowed_there`;
  `fill_command_names_the_command_for_an_add_on_by_id`.
- `browser_vimma_login_list.js` (new), with a fixture manager under the table's ids that draws its
  list as a frame of its own in a closed shadow root when the username field takes focus, and
  closes it on the field's blur and on `Escape`, as Proton Pass does:
  `the_key_labels_the_managers_list_and_a_label_picks_a_login`;
  `esc_takes_the_labels_away_and_leaves_the_list`;
  `a_manager_with_a_fill_command_gets_its_list_labelled_too`; `the_managers_icon_alone_is_no_list`;
  `a_list_with_nothing_to_press_runs_the_manager_as_without_one`;
  `another_add_ons_list_is_not_the_managers`; `with_no_field_focused_the_list_is_not_labelled`;
  `a_list_in_the_frame_of_the_field_is_labelled`;
  `a_list_the_manager_draws_in_the_top_document_for_a_framed_field`;
  `a_list_of_one_entry_in_its_root_gets_one_label_on_the_entry`;
  `a_list_frame_showing_another_document_is_not_labelled`;
  `rows_that_listen_keep_their_labels_beside_their_buttons`.
- `browser_vimma_addon_run.js` (new), with a fixture extension that has a button and commands:
  `a_command_without_a_shortcut_fires_on_command`; `the_button_opens_the_popup_with_focus`;
  `a_disabled_add_on_is_refused`; `a_private_window_refuses_an_add_on_not_allowed_there`;
  `a_command_the_add_on_does_not_declare_is_refused`. In `browser_vimma_addons.js`:
  `colon_addon_and_enter_refuse_a_private_window_for_an_add_on_not_allowed_there`.
- `browser_vimma_addon_commands.js` (new): `the_picker_lists_every_command_of_enabled_add_ons`;
  `enter_runs_a_command_without_a_shortcut`; `a_shortcut_on_a_vimma_chord_is_marked_and_runs`;
  `c_in_the_add_on_picker_lists_that_add_ons_commands`; `enter_on_the_button_row_opens_the_popup`;
  `a_private_window_lists_every_command_and_refuses_one_not_allowed`;
  `an_addons_keys_binding_runs_the_command`; `an_addons_keys_binding_opens_the_popup`;
  `a_binding_for_an_add_on_not_installed_says_so`.
- `browser_vimma_extension_frames.js` (new), with a fixture extension that adds its frame to a
  page inside a closed shadow root: `focus_in_an_extension_frame_is_insert_mode`;
  `a_letter_reaches_the_frame_and_runs_no_vimma_action`; `esc_returns_to_normal_and_to_the_page`;
  `a_page_cannot_claim_an_extension_frame`; `f_labels_the_buttons_in_the_frame`;
  `a_label_presses_the_button`; `the_reply_carries_no_text`;
  `a_top_level_extension_page_gets_no_labels`.
- `browser_vimma_login_keys.js` (Delivery part 9): `there_is_no_feature_pref`;
  `gl_in_normal_mode_runs_the_login_key`;
  `ctrl_b_s_runs_the_login_key_in_normal_and_insert_mode`;
  `login_and_addoncommands_are_commands_and_complete`;
  `ctrl_b_question_mark_and_about_vimma_list_both_actions`; `an_addons_keys_binding_runs_its_target`.
- `browser_vimma_mcp_elements.js`: `test_an_agents_list_has_nothing_from_an_extension_frame`;
  `browser_vimma_mcp_keys.js`: `test_keys_refuses_the_login_key`.
- `browser_vimma_login_guard.js` (new), with a fixture add-on that draws a list of logins in a
  closed shadow root of the page when the username field takes focus, and closes it on
  `Escape` in the field and on a click outside it, as KeePassXC-Browser does:
  `every_agent_command_on_the_tab_waits_while_the_user_fills_a_login`;
  `esc_closes_the_managers_list_and_ends_the_wait` (with Firefox's own list open too);
  `a_page_that_focuses_a_field_on_esc_stays_in_normal_mode`;
  `a_click_out_of_the_field_ends_the_wait`;
  `a_page_moving_focus_while_the_user_types_does_not_end_the_wait`;
  `a_question_asked_before_the_key_is_refused_after_the_yes`;
  `a_command_running_when_the_key_comes_gets_the_refusal`;
  `another_page_suspends_the_wait_which_holds_only_its_own_tab` (a tab outside the agent
  workspace gets the command's own refusal);
  `a_key_that_focuses_no_field_waits_only_a_moment`;
  `esc_in_an_extensions_frame_reaches_the_frame_first`.
- `browser_vimma_mcp_screenshot.js`, with the fixture extension's frame:
  `test_screenshot_refused_while_an_extension_frame_is_in_the_page` (the refusal's own text;
  the frame drawn, hidden, and in a cross-origin frame of the page), which
  today is refused with F21's text (measured in the top page, read for a frame of it);
  `test_screenshot_refused_when_an_extension_frame_arrives_during_the_drawing`;
  `test_screenshot_of_a_sandboxed_extension_frame_is_refused`.

### E2E (`tests/e2e/`)

- `issue-1964-login-fill`: a fixture login page with a saved login; the key, a screenshot of the
  open list with its first login selected, `Enter`, the filled form. In the Omarchy theme and the
  built-in one. (Not built: the e2e harness has no way to put a saved login into its profile,
  which Firefox keeps encrypted with the profile's own key. `browser_vimma_login_fill.js` covers
  the list and the fill, and Delivery part 9 was checked by hand in a build with a login saved
  through Firefox's own API.)

## Docs and changelog

- `docs/guide.md`: "Saved passwords" gains the login key and `[passwords] manager` and
  `fill_command`; "Add-ons" gains the command picker, `[addons.keys]`, the table of known
  managers with what the key does for each, and replaces the sentence that keys cannot carry a
  name; "Link hints" says that a password manager's menu in the page is labelled, and that the
  login key labels a manager's open list of logins (behaviour 18); "Normal and insert
  mode" names the extension frame; the `vimma_screenshot` section's "Not while a secret shows"
  names the refusal of behaviour 15, and the agent pages say that a tab's tools wait while the
  user fills a login there (behaviour 16); "Features at a glance" gets a line. The docs frame the
  keys as Vim- and tmux-style and say that each can be remapped.
- `docs/limits.md`: what Vimma cannot do for a manager (a popup-only manager needs a pick in the
  popup; a menu that takes no keyboard focus is reached with hints only), and that an agent gets
  no screenshot of a page while an extension has a frame of its own in it.
- [mcp-forms](mcp-forms.md): F21 gets a `(Since changed: …)` note for the refusal of behaviour
  15 and its text.
- `docs/security/05-add-ons.md` (commands run only from the user's key, the filter, private
  windows), `08-config-toml.md` (what `[addons.keys]` and `[passwords] manager` may name),
  `09-privacy-defaults.md` (Vimma holds no login), `12-agents-mcp.md` (the exclusions
  of behaviour 14, the screenshot refusal of behaviour 15 and the wait of behaviour 16),
  `13-page-modes.md` (the extension frame rule, and `Esc` reaching the page first, behaviour
  17).
- `docs/bindings.md`, `docs/bindings.json` and `defaults.toml` regenerated with
  `npm run gen-docs`; the help snapshot re-recorded with the reason in the commit body.
- `CHANGELOG.md`, from the commit subjects, for example
  `feat(passwords): one key fills a login from Firefox's saved logins or a password manager`.

## Delivery

Everything new is behind `vimma.feature.keyboard_logins` until the last pull request, except
part 3's path for `:addon` and the add-on picker and the screenshot refusal of part 7. Only
parts 1, 8 and 9 change `actions.mjs` or `defaults.mjs`: each is a keymap pull request, one at a
time. The others touch no keymap file, so that those that share no host file can be built side
by side, and a part may land as more than one pull request, its pure core module before the
chrome code that uses it.

1. `feat(keys): the actions, commands and config keys of keyboard logins` (behaviours 1, 2, 7
   and 11 as declarations, behaviour 14's key list, decision 12): `login_fill` and
   `addon_commands` without default keys, `:login` and `:addoncommands`, `[passwords] manager`
   and `fill_command`, and the pref, which hides all of it while off.
2. `feat(passwords): the login key for Firefox's saved logins` (behaviours 1 and 3, decisions 3,
   4, 16 and 19): `host/login-ops.mjs`, the child's field lookup and `showPopup`, with
   `"browser"` and `"auto"` both meaning Firefox's saved logins until part 4. Settles the three
   unverified points of "Firefox's saved logins" with tests first. Security review by a fresh
   session.
3. `feat(addons): one path runs an add-on's button or command` (behaviour 13 and decisions 5,
   6 and 13): core `ui/addon-run.mjs` and the function of `host/addon-ops.mjs` every later
   part calls. `Enter` in the add-on picker and `:addon` call it from this part on, outside the
   pref, so that decision 6's checks hold for them; what changes for a user is the notice of
   behaviour 8 in a private window, and [addon-manager](addon-manager.md) gets its
   `(Since changed: …)` note. Security review by a fresh session.
4. `feat(passwords): the login key runs a password manager's fill command or popup` (behaviours
   2, 4 to 8 and 18, decisions 1, 2, 7, 15, 20 and 24): the table, `"auto"` and `fill_command`,
   built on part 3, and the labels on a manager's open list, built on part 7's actor. Security
   review by a fresh session.
5. `feat(keys): an extension's frame in a page is insert mode` (behaviour 9, decision 8):
   `host/extension-frames.mjs`, which tells whose frame has focus, with
   `docs/security/13-page-modes.md`. Security review by a fresh session.
6. `feat(addons): a picker of every add-on's commands` (behaviour 11, decision 11): core
   `ui/addon-commands.mjs` for its rows, built on part 3.
7. `feat(hints): labels inside an extension's frame` (behaviours 10 and 14, decisions 9
   and 17): the `VimmaFrameHints` actor, core `page/frame-hints.mjs`, which checks its reply,
   the agent exclusions and their tests, after part 5. Security review by a fresh session.
   The screenshot refusal (behaviour 15, decision 21) is a pull request of its own in this
   part, for example `fix(mcp): a screenshot refused for an extension's frame says so`, so
   that the actor still lands alone (decision 17): `ctl/AgentShot.sys.mjs`, its tests, and
   its lines of the guide, `docs/limits.md` and `docs/security/12-agents-mcp.md`. It is
   outside the pref and needs part 5 only. Security review by a fresh session.
8. `feat(addons): [addons.keys] binds a key to an add-on's popup or command` (behaviour 12,
   decisions 10 and 18), built on part 3. Security review by a fresh session.
9. `feat(passwords): the login key is on, with gl and ctrl+b s` (decision 14): the default
   keys, the guide and limits pages, and removal of the feature pref. `[passwords] manager` and
   `fill_command` also refuse the characters an add-on target may not hold (format and bidi
   characters as well as controls, as `[addons.keys]` does), since either can name an add-on
   in a notice.

10. `fix(mcp): agent tools wait while the user fills a login` (behaviours 16 and 17, decisions
    22 and 23): `host/login-guard.mjs`, its checks in `ctl/agent-commands.mjs`, `Esc` in
    `host/VimmaHost.sys.mjs` and `actors/enter-key.mjs`, with `docs/security/12-agents-mcp.md`
    (M93) and `13-page-modes.md` (K19). Only the login key starts the wait, so it is behind the
    pref with it, and it serves both stores, so it lands before or after part 4 and before part 9.
    Security review by a fresh session.

Before part 4 merges, Bitwarden, 1Password, Proton Pass and KeePassXC-Browser are tried by hand
with a real vault each, since no test can sign in to one: the key with one match, with several,
and with the vault locked. What each does goes into the guide's table.

## Open questions

None.
