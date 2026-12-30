# Spec: tutor

Status: implemented (sub-PRs 1 to 6 and the later lessons 9 to 14; on with no pref since
Delivery 6) · Area: `packages/vimma-core/src/system/tutor.ts` (new),
`src/browser/base/content/vimma/tutor/` (new: the page, its script and its host module),
`src/browser/themes/shared/vimma/tutor.css` (new), `packages/vimma-core/src/keys/actions.ts`,
`packages/vimma-core/src/keys/cmdline.ts`, `src/browser/base/content/vimma/host/` (the command's
runner and the state the page reads), `ui/side-panel.mts`, `setup/`, `start/`, `about/about.html`, `jar.mn`,
`src/browser/branding/vimma/pref/firefox-branding.js`; `docs/guide.md`, `docs/bindings.md`,
`docs/security/06-chrome-ui-rendering.md`, `ARCHITECTURE.md` · Upstream patches: none · ADR: none

Issue: [#2436](https://github.com/vimma-browser/vimma/issues/2436)

Vimma facts were checked against this repository's `main` at release 0.1.33 (`8264bf26`); every
key below is a default from `docs/bindings.md`, which is generated from
`packages/vimma-core/src/keys/actions.ts` and `packages/vimma-core/src/config/defaults.ts`. Engine
paths are relative to `engine/` and were checked against Firefox 162.0.1
(`config/milestone.txt`). tmux's keys were read from `tmux list-keys -T prefix` of tmux 3.8
started with an empty configuration. Vim's `vimtutor` is named as the model for the format and
was **not checked** against an installed Vim. Anything read from code or a spec but not run in a
build is marked **not run**.

## Summary

`:tutor` opens a local page that teaches Vimma's keys by having the user press them: eight short
lessons, about ten minutes, in two halves that follow the guide's two layers. The first half is
the Vim-style keys that act on the page, the second the tmux-style keys that act on the window
after the prefix. Six later lessons follow on the same page: three for every day (find, copy, the
side panel and bookmarks) and three to read (decisions 21, 26 and 29). The page shows the keys in force, so a remapped key, prefix or leader shows as
the user bound it, and a lesson is ticked when its result is there, whichever key produced it.
The tutorial is offered and never starts by itself.

## Problem

- A new profile is set up well and then left alone with the whole keymap. The first-run setup
  ([setup-v2](setup-v2.md)) asks about settings; three of its steps name a Vimma key. The start
  page ([start-page](start-page.md)) names four keys (`ctrl+b ?`, `:`, `f`, `ctrl+b shift+b`;
  `start/start.html`) and opens with the focus in the address bar, where the bare keys do
  nothing until `Esc`, which the page does not say. The key list (`ctrl+b ?`) is a reference:
  it answers "which key does X", not "what do I learn first".
- Nothing in the browser teaches that there are two layers of keys, which is the idea the rest
  of Vimma is built on (`docs/guide.md`, "The two layers").
- The text that does teach it, `docs/guide.md` (8,353 lines), is outside the browser. The setup
  page, the key list, `about:vimma` and the release notes page do not link to it, and it prints
  the default keys, not the reader's.
- Three defaults differ from what a user of a Vim-style browser extension expects, and nothing
  says so where a new user would see it: no key is bound to `o` or `O` (the address bar is `I`,
  `ctrl+l` or `alt+d`, and `t` opens a tab); `F` is element focus, and `gF` follows a link in a
  new tab; `?` searches backwards as in Vim, and the key list is `ctrl+b ?` as in tmux.

## Behaviour

Every behaviour holds only while `vimma.feature.tutor` is `true`, until Delivery 6 removes the
pref. While it is `false` there is no command, action, page, key list row, start page item or
line on the setup page (behaviour 7). (Since changed: Delivery 6 removed the pref, so every
behaviour holds in every profile and behaviour 7 no longer applies.)

### Starting it

1. **`:tutor`.** The command opens the page `about:vimma-tutor` in a tab of the current
   workspace, or selects that tab when it is already open, and scrolls to the lesson after the
   highest finished one (lesson 1 when none is finished, the contents list past the last lesson
   that can be finished; decisions 13 and 29).
   `:tutor N` opens lesson N; a number that names no lesson is an error on the command line that
   names the range. `:tutorial` is the same command.
2. **The action.** `tutor` is an action with no default key. The key list and
   `docs/bindings.md` list it, and a user can bind it under `[keys]`.
3. **Offered, never started.** Nothing opens the page except the command, the action and the
   link of behaviour 6. No start of Vimma, no end of the setup and no update opens it or shows
   anything that has to be dismissed.
4. **The setup page.** The setup's welcome screen and its last stop screen ("The setup is
   done") each carry one line that names `:tutor` and says that it teaches the first steps in
   about ten minutes, the time of the first eight lessons. The setup **must not** open the tutorial.
5. **The start page.** The start page's hint line has one more item, `:tutor` first steps, until
   the tutorial has been opened once in the profile. After that the item is not shown.
6. **`about:vimma`.** The page links to `about:vimma-tutor` beside its link to the setup.
7. **Off while unfinished.** With `vimma.feature.tutor` `false`, `:tutor` is an unknown command,
   `about:vimma-tutor` is not registered, and none of the pointers of behaviours 4 to 6 show.

### The page

8. **One page, a section per lesson.** The page starts with a contents list in two halves
   ("On the page: Vim-style keys", "In the window: tmux-style keys") that links to every lesson
   and shows which are done; the later lessons follow in parts of their own (decisions 26 and
   29). (Since changed: the halves are "On the page: move, follow links, type and go somewhere"
   and "In the window: the prefix, tabs, panes and workspaces", because the text Vimma shows
   describes its keys in its own terms and names no other program; the README, the guide and
   vimma.dev keep the Vim- and tmux-style framing. `tools/test/in-app-names.test.ts` holds the
   strings of vimma-core, the browser modules and Vimma's own pages to that.)
   Each lesson has a goal in one sentence, its keys, a practice area and its checks. After
   lesson 4 one line says that the reader can now read and follow pages, and that the second
   half is the window. After lesson 8 one line says that the rest is there
   when wanted and links to the guide.
9. **An ordinary page to the dispatcher.** The page takes no keys of its own: `j` scrolls it,
   `f` labels its links and the key that closes a tab closes it, because they do so on every
   page. The page **must not** listen for key events.
10. **The keys in force.** Every key the page names comes from the keymap in force: the defaults
    of the platform plus the user's `config.toml`. A rebound key shows as bound; an action with
    no key is named by its `:` command; the page is redrawn when `config.toml` is read again. A
    line that compares a key with tmux's or Vim's shows only while that key is the default.
    (Since changed: no line compares with another program; a note that names a default key
    still shows only while that key is the default.)
11. **Checks look at the result.** A step is ticked when its result is observed (the page
    scrolled, a field lost focus, a pane exists), **never** because a certain key was pressed,
    so a remapped key, a typed command or the mouse passes too. A tick is the word "done"
    beside the step. No check blocks the next lesson: every lesson can be read and passed over.
12. **Nothing is left behind.** Each tab, pane and workspace a lesson asks the user to make is
    closed by that lesson's last step. The tutorial writes nothing to `config.toml` or to the
    bookmarks.
13. **Progress.** The profile keeps which lessons are finished and whether the page was ever
    opened (decision 13). Nothing else is stored.
14. **Private windows.** `:tutor` works in a private window. Progress is neither read nor
    written there, the start page item's state is not changed, and the workspaces lesson says
    that a private window has no workspaces to practise with.
15. **The agent workspace.** Run in the agent workspace, `:tutor` opens the page in the
    workspace that was active before it and switches to it; the page **must not** open in the
    agent workspace.
16. **Theme and accessibility.** The page uses the theme's tokens only and follows the built-in
    palette and Omarchy. Each lesson is a region with a heading; a tick is text and is announced
    politely once; nothing animates and nothing is timed. The hints lesson says that hint
    labels are hidden from screen readers and names the screen reader's own link navigation.
17. **No request.** The page and its text are in the build. Its only link out of the browser
    goes to the guide, and nothing is requested until the user follows it.

### The lessons of the first version

The keys are the defaults; the page shows the keys in force (behaviour 10). "Done when" is what
the checks observe (behaviour 11).

| #   | Lesson                          | Keys taught (action)                                                                                                                                                                                                                                                                         | Done when                                                                                                                     |
| --- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1   | Move                            | `j` `k` (`scroll_down`, `scroll_up`), `d` `u` (`scroll_half_down`, `scroll_half_up`), `G` (`scroll_bottom`), `gg` (`scroll_top`), a count (`3j`)                                                                                                                                             | The page reached its bottom marker and came back to the top.                                                                  |
| 2   | Follow a link                   | `f` and a label (`follow_link`), `esc` (`hint_cancel`), `H` (`history_back`), `L` (`history_forward`)                                                                                                                                                                                        | A practice link was followed and the page went back.                                                                          |
| 3   | Type, and get unstuck           | `gi` (`focus_input`) or `f` into the field, `esc` (`normal_mode`), `i` (`insert_mode`); the mode in the status bar                                                                                                                                                                           | A word is in the practice field and the tab is in normal mode again.                                                          |
| 4   | Go somewhere                    | `I` or `ctrl+l` (`focus_urlbar`) and one `esc` back; `:` (`command_line`), `tab` to complete, `:open`                                                                                                                                                                                        | The address bar had the focus and the page has it again, and `:tutor 5` was run from the command line.                        |
| 5   | The prefix, and every other key | `ctrl+b ?` (`show_keybinds`), `/` (`help_filter`), `q` or `esc` (`help_close`); `esc` cancels a prefix                                                                                                                                                                                       | The key list was opened, filtered and closed.                                                                                 |
| 6   | Tabs, as tmux windows           | `ctrl+b c` (`new_tab`), `ctrl+b p` (`previous_tab`), `ctrl+b n` (`next_tab`), `ctrl+b 1` to `9` (`select_tab_1` to `select_tab_9`), `ctrl+b shift+x` (`close_tab`); names `t`, `gt`, `gT` and `x`                                                                                            | A tab was opened, left, visited again and closed.                                                                             |
| 7   | Panes                           | `ctrl+b enter` (`new_pane`) first; then `ctrl+b v` (`split_vertical`) and `ctrl+b -` (`split_horizontal`); `ctrl+b h` `j` `k` `l` (`focus_pane_left` and its three siblings), `ctrl+b z` (`zoom`), `ctrl+b space` (`next_layout`), `ctrl+b shift+x` (`close_tab`), `ctrl+b x` (`break_pane`) | Three panes existed, the layout changed, a pane was zoomed and unzoomed, and one pane is left with no practice tab behind it. |
| 8   | Workspaces, as tmux sessions    | `ctrl+b shift+n` (`new_workspace`), `ctrl+^` (`last_workspace`), `ctrl+b )` and `ctrl+b (` (`next_workspace`, `previous_workspace`), `ctrl+b w` (`workspace_picker`); `:wsdelete`                                                                                                            | A workspace was made, left and entered again, the picker was opened and closed, and the workspace made is closed.             |

18. **Lesson 1, move.** The lesson's text is long enough to scroll. It says that `d` and `u`
    scroll half a page and do not delete or undo, for a reader coming from Vim.
19. **Lesson 2, follow a link.** The practice links lead to places on the tutorial page itself,
    so following one requests nothing and `H` comes back. The lesson says that `F` is element
    focus and that `gF` (`follow_link_new_tab`) opens a link to another web page in a new tab,
    so the practice links are for `f`: `gF` opens only `http:`, `https:` and `file:` links, and
    on a practice link it says so in the status bar (docs/specs/m1-hints.md, Since changed).
20. **Lesson 3, type and get unstuck.** The practice field is a text field on the page. The
    lesson ends with the rule: when keys do nothing, press `esc` and read the mode in the status
    bar.
21. **Lesson 4, go somewhere.** The lesson says that no key is bound to `o`, names `:open` and
    `:tabnew` with an address or a search, and ends by asking for `:tutor 5`, which is the first
    command the reader types and opens the second half.
22. **Lesson 5, the prefix.** The lesson says that the prefix works in every mode, in a text
    field and in the address bar too, waits with no timeout, and that `?` alone searches
    backwards.
23. **Lesson 6, tabs.** Before the step that opens a tab, the lesson states the one key to
    remember while the tutorial is out of view (`ctrl+b p`, which comes back while the tutorial
    is the last tab), and that `:tutor 6` comes back to the lesson from anywhere. Every later
    step is read from the tutorial again. The lesson says that the new tab opens at the end of
    the tab line, that its address bar has the focus and that the prefix works there, that the
    tab line, which shows from two tabs up, carries the numbers `ctrl+b 1` to `9` use, and which
    tab shows after the practice tab closes (decision 23). (Since changed: `ctrl+b p`, `ctrl+b n`
    and `ctrl+b 1` to `9` are the view keys ([next-view](next-view.md), decision 11), which do
    what the tab keys do while no split exists, so the lesson teaches them as the view actions
    and its checks still read tab selections. A note says that after lesson 7's split they take
    the whole split as one stop, while `gt` and `gT` step through its tabs.)
24. **Lesson 7, panes.** The tutorial stays in view in its own pane for the whole lesson:
    - First, `ctrl+b enter` opens a pane beside the tutorial, on the start page and with the
      focus. The page reads where the new pane went and names the focus key that leads back.
    - A focus key comes back to the tutorial and its opposite goes to the new pane again.
    - In the new pane, `ctrl+b v` or `ctrl+b -` makes a third pane in the chosen direction;
      either passes.
    - Back in the tutorial's pane, `ctrl+b z` zooms it and `ctrl+b z` again brings the panes
      back.
    - `ctrl+b space` moves the panes into the next preset; the page says that its text may now
      be narrower or lower and that the key goes on through the presets.
    - Last, the practice panes and their tabs are closed: `ctrl+b shift+x` in each practice
      pane closes its tab and the pane with it, and a pane that shows one of the reader's own
      tabs is named on the page with `ctrl+b x` (decision 25).

    The sentence about the longer side shows only while `[panes] layout` is `"dwindle"`; with
    `"manual"` the page says that `ctrl+b enter` splits right. The lesson says that `ctrl+b x`
    closes a pane and keeps its tab open, and that on the last pane it closes the tab, so the
    lesson **must not** ask for `ctrl+b x` while one pane is left.

25. **Lesson 8, workspaces.** `ctrl+b shift+n` opens the command line with `:wsnew ` typed; the
    reader types a name (the lesson suggests `practice`) and lands on the start page of the new
    workspace. Before that step the lesson states the one key to remember, `ctrl+^`, which
    returns to the tutorial. From the tutorial, `ctrl+b )` and `ctrl+b (` go through the
    workspaces to the one made and back,
    `ctrl+b w` opens the picker and `esc` closes it, and `:wsdelete` with the name of the
    workspace made, answered with `y`, closes it without leaving the tutorial. The lesson says
    what the question says: closing a workspace deletes its container, here an empty one. The
    page names for deletion only the workspace that was made during the lesson, **never** one
    that existed before. One line says that the picker's `agent` row is the agent workspace.
26. **What differs from tmux.** Lessons 5 to 8 each open with one line for a tmux user and one
    for everyone else, from this table, shown only while the keys are the defaults
    (behaviour 10). (Since changed: each of lessons 5 to 8 opens with one line that says what
    its subject is, the same for every reader and every keymap, and names no other program; the
    comparison with tmux lives in the guide. Lessons 6 and 8 are titled "Tabs" and
    "Workspaces", the notes of lessons 1, 5, 6 and 10 compare with no other program, and
    lesson 6 names the key that renames a tab in a note of its own; behaviour 8 says why.)

    | tmux    | Vimma                             | The same                                                                                  | Different                                                                                                                                                                                                           |
    | ------- | --------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | Prefix  | The same keys                     | `ctrl+b`, no timeout, `ctrl+b ?` for the keys.                                            | The key list filters with `/`. Bare keys act too: that is the Vim layer.                                                                                                                                            |
    | Window  | Tab                               | `ctrl+b c` new, `ctrl+b n` and `p` next and previous, a digit to jump.                    | Tabs count from 1 and tmux's windows from 0. Close is `ctrl+b shift+x`, not `&`; rename is `ctrl+b shift+t`, not `,`.                                                                                               |
    | Pane    | Pane: a tab shown beside another  | `ctrl+b z` zoom, `ctrl+b !` break pane, `ctrl+b space` next layout, `ctrl+b [` copy mode. | `ctrl+b enter` makes a pane along the focused pane's longer side; tmux has no such key. `ctrl+b v` and `ctrl+b -` stand for `%` and `"`. Focus is `ctrl+b h` `j` `k` `l`, not `o`. `ctrl+b x` keeps the pane's tab. |
    | Session | Workspace: a container of its own | `ctrl+b )` and `(` next and previous, `ctrl+b w` to pick one.                             | A workspace has its own cookies and logins. `ctrl+^` returns to the last one. New is `ctrl+b shift+n`. There is nothing to detach from: `ctrl+b d` lists downloads.                                                 |

### Later lessons

27. **First day (lessons 9 to 11).** Find (`/`, `enter`, `n`, `N`, `esc`; names `ctrl+b f g`),
    copy (`yy`; `F` then `y`; `v`, motions, `y`), and the side panel and bookmarks (`ctrl+b b`,
    `ctrl+b a`, `ctrl+b shift+b`). The copy lesson's check is the copied text pasted into a
    practice field, so the page never reads the clipboard. Bookmarking is described, not
    practised, so that the tutorial leaves no bookmark behind. Lessons 9 to 11 are built as
    follows (decisions 27 and 28):

    | #   | Lesson                       | Keys taught (action)                                                                                                                                                                                                                                                      | Done when                                                                                                         |
    | --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
    | 9   | Find                         | `/` (`find_forward`), `enter`, `n` (`find_next`), `N` (`find_previous`), `esc`; names `?` (`find_backward`) and `ctrl+b f g` (`live_grep`)                                                                                                                                | The practice word was selected, the selection went to another match and came back, and then nothing was selected. |
    | 10  | Copy                         | `yy` (`yank_url`); `F` (`focus_element`) then `y` (`element_yank`); `v` (`copy_mode`), `j` and `0` (`caret_down`, `caret_line_start`), `iw` (`select_inner_word`), `y` (`yank_selection`); `f` and a label (`follow_link`) into the practice field, `esc` (`normal_mode`) | The practice field holds the page's address, the practice paragraph and the practice word, in any order.          |
    | 11  | The side panel and bookmarks | `ctrl+b b` (`toggle_sidebar`), `j` `k` (`panel_down`, `panel_up`), `enter` (`panel_open`), `esc` (`panel_close`); `ctrl+b shift+b` (`toggle_bookmarks`); names `l` and `h` (`bookmarks_expand`, `bookmarks_collapse`) and `ctrl+b a` (`add_bookmark`)                     | The side panel was open and then closed, and the bookmarks panel was open and then closed, in either order.       |

    Lesson 9's practice word, `marmot`, stands in three lines with a view's room between them, so
    that `n` visibly moves the page; the word in the lesson's own text is a match too, as the
    find takes it. Lesson 10 has a practice paragraph, a line that starts with the word `lantern`,
    so that `0` and `iw` take it, and a field to paste into, and says in one line that the page never reads the clipboard and in another
    that after a find `v` starts copy mode on the match, so `y` copies it.

    Lesson 11 has no practice area: the panels open beside the page. Its notes say that
    `ctrl+b a` bookmarks the page from anywhere and that the lesson asks for no bookmark, that
    `l` in the bookmarks panel opens a folder, or a bookmark in the same tab, and `h` closes the
    folder, and that one of the two panels shows at a time, that prefix keys and `:` commands
    work while one is open, and that a click into the page closes it.

28. **Reading (lessons 12 to 14).** Your keys (`:config`, a `[keys]` example, `:source`), colours
    (`:theme`, `[theme]`), and where next (`:setup`, `:whatsnew`, `:update`, `gl`, `ctrl+b d`,
    agents in two lines, the guide). They have no checks. Lessons 12 to 14 are built as follows
    (decision 29):

    | #   | Lesson     | Keys and commands named (action)                                                                                                                                                    | Done when                |
    | --- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
    | 12  | Your keys  | `:config` (`edit_config`), `ctrl+b ?` (`show_keybinds`), `:source` (`reload_config`); a `[keys]` example                                                                            | Never: a lesson to read. |
    | 13  | Colours    | `:theme` (`theme_appearance`), `:theme dark`, `:theme light`, `:theme system`; `[theme] appearance`                                                                                 | Never: a lesson to read. |
    | 14  | Where next | `:setup` (`setup`), `:whatsnew` (`whats_new`), `:update` (`check_updates`), `gl` (`login_fill`), `ctrl+b d` (`downloads_picker`), `:mcp` (`mcp_command`), `ctrl+b i` (`agent_chat`) | Never: a lesson to read. |

    They are listed under "To read: your keys, colours and where next", after the first day's
    part. Each says in one line that it has nothing to tick, and its notes are its text. Lesson
    12 shows its `[keys]` example as a block of text, the prefix moved to `ctrl+a` and a second
    key for the side panel, as the guide's "Every key is yours" writes them, and says that the
    page never changes the file. Lesson 13 says that `:theme system` follows the system again
    and that the page changes no colour. Lesson 14 gives agents the two lines of decision 14
    and links to the guide, the page's one address out of the browser (behaviour 17). A command
    a reader has bound to a key shows as that key (behaviour 10).

## Research

### What a new profile is shown

- **The setup** (`about:vimma-setup`) is offered once per profile, not under automation and not
  when `vimma.config.path` is set ([first-run-setup](first-run-setup.md)). Its welcome screen
  says that the setup is optional (`setup/setup.html`), and its last stop screen says "The
  setup is done" and "Type `:setup` to come back to it." (`setup/flow.mts`). The page takes its
  own keys.
- **The start page** draws its hint line from the keymap in force: each item names an action,
  `stepKeys(keymap, action)` (`packages/vimma-core/src/system/setup-steps.ts`) gives its keys,
  an item with no key is hidden, and the line is redrawn on `CONFIG_READ_TOPIC`
  (`start/start.mts`).
- **`stepKeys` gives normal-mode keys only.** It keeps the keys of an action that normal mode
  runs. `help_close` (`q [help]`), `help_filter` (`/ [help]`), `hint_cancel` (`esc [hint]`) and
  `normal_mode` (`esc [insert]`) are bound in other modes, so `stepKeys` returns nothing for
  them (decision 6).
- **Release notes.** `:whatsnew` opens `about:vimma-whatsnew`, and after an update one message
  names it when the releases since the profile's last one carry a hand-written line
  ([whats-new](whats-new.md), decisions 10 and 18; the message is its Delivery 6, not yet built).

### Pages of Vimma's own

- `about:vimma-whatsnew` is registered at runtime as an `nsIAboutModule` whose flags are
  `ALLOW_SCRIPT | IS_SECURE_CHROME_UI` (`about/AboutWhatsNew.sys.mts`). It is a `chrome://`
  document in the parent process. Without `URI_SAFE_FOR_UNTRUSTED_CONTENT`
  (`netwerk/protocol/about/nsIAboutModule.idl:33`) web content cannot load or link to an
  `about:` page, and `MAKE_LINKABLE` (line 75) is ignored unless that flag is set (line 70).
- Its page and the start page share one content security policy:
  `default-src 'none'; script-src chrome:; style-src chrome: 'unsafe-inline'; img-src chrome:; object-src 'none'`
  (`about/whats-new.html`, `start/start.html`).
- On `about:vimma-whatsnew` the scroll keys move the page and link hints follow its links
  ([whats-new](whats-new.md), behaviour 5). A text field on such a page puts its tab in insert
  mode, `esc` brings it back to normal mode, and `gi`, `i` and a hint label reach the field, as
  on a web page: the content actor is registered for `about:` pages in the parent process too
  (`actors/VimmaActors.sys.mts`, its `matches`). Run in a build in Delivery 3 (decision 22).
- The setup page's e2e scenarios drive the page by keys, wait on `state.setup.screen`, and take
  baselines in the built-in palette and in Omarchy
  (`tests/e2e/scenarios/issue-1298-setup-page.json` and its `-omarchy` twin).

### Panes, tabs and workspaces

- `ctrl+b enter` (`new_pane`, `pane.new`) splits the focused pane along its longer side with
  `[panes] layout = "dwindle"`, the default, and to the right with `"manual"`; the new pane
  shows the start page and has the focus, with the address bar selected (`newPane`,
  `host/pane-ops.mts`; `docs/guide.md`, "Layouts"). Past `[panes] max` (8 by default,
  `PANES_MAX_DEFAULT`) it is refused with a notice. `ctrl+b v` and `ctrl+b -` split right and
  down whatever the pane's shape.
- `ctrl+b x` (also `ctrl+b !`) is `break_pane`, "Take the pane out of the split (its tab stays
  open); the last pane closes the tab" (`actions.ts`; `:q`; `close_pane` before #2460). A pane it
  takes out keeps its tab open ([m4-split-panes](m4-split-panes.md)).
- **Opening a tab.** `ctrl+b c` (`new_tab`) is Firefox's own new-tab command
  (`BrowserCommands.openTab`, `host/tab-ops.mts`), which puts the tab at the end of the tab line
  (`browser.tabs.insertAfterCurrent` is `false`, and Vimma does not set it). Run in a build in
  Delivery 4: with a tab after the tutorial, `ctrl+b c` then `ctrl+b p` shows that tab, not the
  tutorial (decision 23).
- **Closing a tab.** Core's `closeTab` (`packages/vimma-core/src/workspaces/workspaces.ts`)
  passes the active tab to its right neighbour, else its left. Run in a build in Delivery 4 for a
  tab with no split: closing the practice tab, the last one, shows the tab to its left, the
  tutorial only when it was right before it (decision 23). When that neighbour is shown in
  another pane, the focused pane closes and the focus goes to the neighbour's pane. When the
  neighbour is not shown in any pane, the focused pane stays and shows it. So
  `ctrl+b shift+x` in a pane removes the pane only when the next tab is already in the split.
  (Since changed: run in a build in Delivery 5, `ctrl+b shift+x` in a pane of a split takes the
  pane with its tab whatever the tab order: the host makes the tab of the pane that absorbs it
  the successor (`PaneView.successorOf`, issue #1426), so the focus goes to that pane. The
  split's tabs sit together in the tab line in reading order after the tab that was split, with
  no other tab, a tab to the left and a tab to the right of the tutorial; decision 25.)
- `[panes] new_tab` is `"alone"` by default: a new tab opened while a split shows is shown
  alone and the split waits ([new-tab-in-split](new-tab-in-split.md)).
- `ctrl+b shift+n` opens the command line with `wsnew ` typed (`host/runners.mts`).
  `:wsdelete [name]` closes the current or the named workspace after a `y/N` question, and
  closing a workspace made at run time deletes its container; the last workspace cannot be
  closed (`docs/guide.md`, "Managing workspaces"). A new profile has one workspace, `main`
  (`DEFAULT_WORKSPACE_NAME`). A private window has no workspaces (`docs/guide.md`,
  "Bookmarks").
- **macOS.** The defaults that differ are `select_tab_1` to `select_tab_8`, `select_last_tab`,
  `history_back`, `history_forward` and `focus_urlbar`, whose `alt` chords are `meta` chords
  there (`MAC_KEYS`, `defaults.ts`). The prefix, every key after it, `H`, `L`, `I` and `ctrl+l`
  are the same on both. (Since changed: lesson 4 names `meta+l` in place of `ctrl+l` on macOS,
  decision 15's note, shown as `cmd+l` since #2565.)

### tmux 3.8

`c` `new-window`, `n` and `p` `next-window` and `previous-window`, `0` to `9` `select-window`
(`base-index` is 0), `&` `kill-window`, `,` `rename-window`, `%` and `"` `split-window`, `o`
`select-pane`, `z` `resize-pane -Z`, `x` `kill-pane`, `Space` `next-layout`, `[` `copy-mode`,
`(` and `)` `switch-client`, `w` `choose-tree`, `d` `detach-client`, `?` `list-keys`.

## Design

1. **A page worked through with the real keys.** The tutorial is a local page in the style of
   Vim's `vimtutor`: its text says what to press, the dispatcher's keys act on the page as on
   any page, and a tick marks each result, because practising with the same keys and code paths
   as on the web is what teaches them, and the people Vimma is for know that model. Rejected:
   callouts drawn over the window on the first run, because they cover what the user started
   Vimma to do and are a second place where keys are captured, the reasons
   [whats-new](whats-new.md) decision 9 rejected an overlay; a list of steps on the start page
   ticked as the user does each anywhere, because it stays until finished, needs the browser to
   watch what the user does everywhere, and the start page has nothing to scroll or follow; a
   guide section alone, because nothing in the browser links to the guide and it prints the
   defaults; tips in the notice area, because they are unasked, repeat and teach in no order.
2. **`:tutor`, `about:vimma-tutor`, and `:tutorial` as the same command.** The name is
   `:tutor`, because a Vim user types it unprompted and it frames the feature as Vim-style like
   the rest of Vimma; `:tutorial` is accepted so that a reader who never used `vimtutor` finds
   it by typing the plain word. Rejected: `:tour`, because the setup already describes itself
   as a tour ([setup-v2](setup-v2.md), Summary).
3. **An action with no default key.** `tutor` is an action so that the key list and
   `docs/bindings.md` list it and a user can bind it, and it has no default key because it is
   used a few times in a profile's life, as `setup` and `whats_new` have none.
4. **Offered only.** The tutorial is named in four places and opens only when asked (behaviours
   3 to 6), because nothing in Vimma takes the focus at startup or has to be dismissed, the
   rule [whats-new](whats-new.md) decision 9 set. Rejected: opening it from the setup's last
   screen on `enter`, because only those who finish all five chapters would see it and the
   setup would start something the user did not ask for; a tab opened at the first start,
   because it takes the focus when the user knows least about leaving it.
5. **The start page item goes away once the tutorial was opened.** The item reaches the user
   who left the setup at its welcome screen, and one look removes it, so that the hint line
   stays short. Rejected: always shown, because the line is meant to hold the few keys to start
   from; never shown, because the setup page and the key list would then be the only pointers.
6. **Keys are filled per action and mode.** Each key in the lesson text is an action name and
   the mode the lesson uses it in. Normal-mode keys are filled with `stepKeys`, as the setup
   and the start page do; a key of another mode (`help_close`, `help_filter`, `hint_cancel`,
   `normal_mode`) is filled from that mode's bindings by a function beside the lesson table,
   because `stepKeys` returns only keys that normal mode runs (Research). An action with no key
   is named by its `:` command, as [setup-v2](setup-v2.md) behaviour 17 rules.
7. **Eight lessons in two halves.** The first version teaches the Vim layer (move, follow a
   link, type and get unstuck, go somewhere) and the tmux layer (the prefix and the key list,
   tabs, panes, workspaces), because a new user then meets both halves of what Vimma is in
   about ten minutes, and either half can be passed over by someone who knows it. Rejected:
   seven lessons with workspaces only described, because the container is the one idea new to
   every reader and would be read instead of tried; all eleven practice lessons, because about
   sixteen minutes is long for a first sitting; the halves as two commands or pages, because a
   second entry point is one more thing to find.
8. **One page with a section per lesson.** The lessons are sections of one scrolling page, so
   that scrolling, hints and later find are practised on the tutorial itself, and in a narrow
   pane the current lesson stays in view after a scroll. Rejected: one screen per lesson, as
   the setup has, because moving between screens needs keys of the page's own, which the page
   must not have (decision 9).
9. **The page only observes.** The page binds no key and calls no host command: the user's own
   keys do every action, and the page reads state to tick the result, because a tutorial that
   took keys would teach its own keys and not Vimma's, and a page that cannot act is a smaller
   surface than the setup page (Security and privacy). The key log that `about:vimma` shows is
   not read, since a check on keys would fail a remapped key and would have the page watch
   typing.
10. **Checks are pure functions of observed state.** Results inside the page (scroll position,
    focus, the practice field's text) are read from the document. Results in the window (the
    mode, the address bar's focus, the key list and its filter, the tabs, the panes, their
    layout and zoom, the workspaces, the picker) are read from the host through one read-only
    module. Each lesson's checks are a reducer in vimma-core over those observations, so that
    Vitest covers every check without a browser and a check cannot depend on which key was
    pressed. Rejected: text only, as `vimtutor` itself, because a tick is what makes it a
    tutorial and not a page of the guide, and the checks are what lets CI walk the lessons.
11. **The panes lesson leads with `ctrl+b enter`.** `new_pane` is the lesson's first and main
    key and the two direction keys come after it, because it is the key used day to day and
    needs no direction to choose. Every split key puts a new tab in the new pane, so the
    tutorial stays on screen in its own pane, and the prefix works from the new pane's address
    bar, so a focus key comes back without an `esc`.
12. **The workspaces lesson makes and deletes a real workspace.** The reader makes a workspace
    and closes it in the lesson's last step, because a new profile has only `main`, so there is
    nothing to switch to otherwise, and the `y/N` question is itself worth meeting where
    nothing is lost. The page suggests the name `practice` and afterwards names for deletion
    the workspace that was made, whatever it was called, so that it never names one the user
    already had. Rejected: switching to the private workspace and back, because it teaches a
    different thing and opens a private window; describing workspaces only (decision 7).
13. **Progress is two prefs.** `vimma.tutor.done` holds the numbers of the finished lessons and
    `vimma.tutor.opened` whether the page was opened once (the start page item, behaviour 5),
    because they are state of the profile and not settings, as `vimma.setup.offered` and
    `vimma.whatsnew.seen` are. Neither is on Firefox Sync's list, and neither is read or
    written in a private window. `vimma.tutor.done` is a string of the finished lessons' numbers
    (`"1,2,5"`), and `:tutor` opens the lesson after the highest finished one, because skipping
    is a stated use (behaviour 11) and the ticks should say what was done: the contents list is
    exact, and a reader who skipped the Vim half is never sent back to it. An unreadable value
    reads as nothing finished, and a number with no lesson is left out, so that a profile a
    later version with more lessons has used still reads. Rejected: the same string with
    `:tutor` opening the lowest unfinished lesson, because a reader who skipped lessons would be
    sent back to them each time; one integer, the highest lesson finished, because the contents
    list would tick lessons that were passed over. The choice is reversible until Delivery 6
    turns the tutorial on, since no released build reads the pref before then.
14. **Agents get two lines.** The tutorial does not teach the agent workspace: the last reading
    lesson points to `:mcp` and `ctrl+b i` in two lines, and the workspaces lesson says that the
    picker's `agent` row is that workspace, because turning agents on is a consent step that
    belongs to `:mcp on` and the setup's Agents step, and a tutorial page must not be a second
    place that leads to it. Rejected: a practice lesson with the built-in agent, because it
    needs a model and an account, so it could be neither offline nor tested end to end.
15. **macOS is in the first version.** The page shows the Mac's keys with no text of its own,
    because the keymap in force already holds the platform's defaults (`MAC_KEYS`), and the
    lessons ask for keys that are the same on both platforms. A Vitest snapshot of the lesson
    text under the macOS defaults keeps that true, and one manual pass on a Mac comes before
    Delivery 6. Rejected: hiding the command on macOS until that pass, because the feature is
    behind its pref until then on every platform.
    (Since changed: lesson 4 teaches `I` and `meta+l` on macOS, through a lesson key's own macOS
    list, because a Mac reader knows `cmd+l` as the address bar's key, and `ctrl+l`, which
    Vimma also binds there, reads as a Linux key
    ([#2561](https://github.com/vimma-browser/vimma/issues/2561)). The key is written `meta+l`
    as the key list writes it. The snapshot test now holds that this is the only difference.
    Since changed again: the key list and the tutor show it as `cmd+l` on macOS, as every key
    Vimma shows there names Command `cmd` and Option `opt`
    ([#2565](https://github.com/vimma-browser/vimma/issues/2565)).)
16. **Existing profiles learn of it from the release notes.** The release that turns the
    tutorial on carries one hand-written changelog line, so `:whatsnew` shows it and the update
    message names the page ([whats-new](whats-new.md), decision 10), because existing users
    know the basics and the release notes exist to say what is new. Rejected: the start page
    item for them too, because it would show a first-steps pointer to people past their first
    steps.
17. **Registered as `about:vimma-whatsnew` is.** The page is a `chrome://` document in the
    parent process behind an `nsIAboutModule` with `ALLOW_SCRIPT | IS_SECURE_CHROME_UI` and
    neither `URI_SAFE_FOR_UNTRUSTED_CONTENT` nor `MAKE_LINKABLE`, with the content security
    policy of the start page, so that no web page can link to or frame it and the registration
    is one that is already reviewed and tested. All its text is in the build and set with
    `textContent`.
18. **Never in the agent workspace.** `:tutor` run in the agent workspace opens the page in the
    workspace the user came from, as `:whatsnew` does ([whats-new](whats-new.md), decision 14),
    because a tab there appears in an agent's tab list and screenshots and an agent may close
    it. An agent cannot open the page by address, since `agent-open` loads only http and https,
    and the control socket gets no command for the tutorial.
19. **A folder of its own, the rules in core.** The page lives in
    `src/browser/base/content/vimma/tutor/` at the layer of `setup/` and `start/`
    ([ADR-026](../adr/026-module-layering.md)), and the lesson table, the key fill and the
    checks in `packages/vimma-core/src/system/tutor.ts`, because the rules are pure and core is
    where Vitest reaches them.
20. **Behind `vimma.feature.tutor`.** Sub-PRs 2 to 5 land behind the pref, default `false`,
    and sub-PR 1 is core that nothing reads, so that `main` stays releasable while the lessons are built (`CONTRIBUTING.md`,
    "Unfinished features"). The sixth removes it and stops at ready for the maintainer, because
    it changes what every new user is shown first.
21. **Later lessons are finished pull requests.** Lessons 9 to 11 and 12 to 14 each land as a
    complete change with no pref, because a lesson added to a tutorial that is already on is
    releasable by itself.
22. **The practice field is a field of the tutorial page, and the modes follow it.** Lesson 3
    practises insert mode in a text field on `about:vimma-tutor` itself, a parent-process page,
    because a red test in Delivery 3 showed that `gi`, `i` and a hint label reach the field, the
    status bar names insert mode while it has the focus and normal mode after `esc`, as on a web
    page (Research, "Pages of Vimma's own"), so the lesson teaches the real behaviour and no host
    change is needed. This answers open question 3 with its option A, whose fix turned out to be
    unnecessary. Rejected: loading the page in a content process (option B), because the modes
    already work and an actor to carry the host's state would be a larger surface; describing
    insert mode without a field (option C), because "keys do nothing" is what lesson 3 is for and
    has to be met where it happens.

23. **Lesson 6 says where Vimma's tab rules lead.** Opening a tab and closing one follow
    Vimma's rules as they are, and the lesson's steps say where they lead: the new tab opens at
    the end of the tab line, so `ctrl+b p` comes back to the tutorial while it is the last tab
    and `:tutor 6` comes back from anywhere; closing the practice tab shows the tab to its right,
    or to its left when it was the last, so the tutorial when it was right before it. The checks
    tick wherever the reader lands. Red tests in Delivery 4 recorded which tab shows in both
    orders, with the tutorial last and with a tab after it (Research). This answers open
    question 2 with its option A, because the tutorial then teaches the rules the reader meets
    everywhere else and changes nothing outside itself. Rejected: making the tutorial the
    successor of its practice tab (option B), because the page would act on the window, against
    decision 9, and the lesson would show a rule that holds nowhere else.
24. **The window is read as flags and ids, never as text.** Lessons 5 and 6 are the first read
    from the host's window. The key list is read as two flags, whether it is open and whether its
    filter holds more than spaces (`VimmaHost.keyList`), not as the filter's text, because the
    check needs only that a filter was typed and the page then never holds what the reader typed
    in the window's own surfaces. The tabs are read as the ids of their browsers
    (`browserId`), in the tab line's order, and the selected one, and only while the tutorial's
    tab is shown in the tab line, because a workspace hides the others' tabs and the lesson's
    keys act only on the workspace shown. They are read on the host's change callback and on the
    tab line's `TabOpen`, `TabClose`, `TabSelect`, `TabMove`, `TabShow` and `TabHide`, because
    a tab closed or moved need not change the host's state. Lesson 6's check counts a tab that
    appears unselected as there only once it is selected, since the tab line says a tab opened
    before it says the tab is selected. Its practice tab is one selected in place of the
    tutorial: the tabs are read with the split the tutorial is shown in, and a tab in that split
    is a pane's, which lesson 7 teaches and which leaves the tutorial in view, so it counts as
    the reader's and lesson 7's keys tick nothing of lesson 6. The one text read is the shown
    workspace's name, for lesson 8 (decision 25).
25. **Lesson 7 closes each practice pane with its tab.** The last step asks for `ctrl+b shift+x`
    in each practice pane and never in the tutorial's, because red tests in Delivery 5 showed
    that with no other tab, with a tab to the left and with a tab to the right of the tutorial
    the pane goes with its tab and the focus moves to the pane beside it (Research, "Closing a
    tab"), so the tutorial stays in view and no practice tab is left. While a pane of the split
    shows a tab the reader had before the lesson, as when the lesson began in a split, the page
    adds one line that names `ctrl+b x` for that pane, which closes the pane and keeps the tab;
    the lesson never asks for `ctrl+b x` while one pane is left. This answers open question 1
    with its option A, whose second shape turned out to arise only from a split the reader
    already had. Rejected: closing the panes with `ctrl+b x` and then the practice tabs from the
    tab line (option B), because the reader would leave the tutorial twice in the lesson that
    promises it stays in view; ticking the lesson with practice tabs left (option C), because it
    breaks behaviour 12. The window is read for it as decision 24 reads it: the split the
    tutorial is in as its tabs' browser ids, its last preset's name, a zoom flag and the
    direction of the focus key back to the tutorial (`VimmaHost.splitOf`), which the page names
    once the new pane opens (behaviour 24). Lesson 8 reads the window's workspaces by id and the
    shown one's name (`VimmaHost.workspaceList`), the one text decision 24 lets in, because the
    page must name the workspace made for deletion. A workspace counts as made only when it is
    shown straight from the tutorial and its id is new, because one the reader had, renamed or
    made from another tab while the page was open, must never be named; the name stays on the
    page, set as text, and `state.tutor` carries only step ids.

26. **The later lessons are a third part of the contents list.** Lessons 9 and 10 are listed
    under "Every day: find and copy", after the two halves, because they are neither the first
    sitting's Vim half nor its tmux half, and a reader who finished the first version sees at a
    glance what is new. Lesson 11 adds its subject to the part's title. Rejected: listing them in
    the first half, because its numbering would break and the halves are the first version's
    ten minutes; a page of their own, because `:tutor` already opens the lesson after the last
    finished one, so the new lessons are found where the reader left off.
27. **Lessons 9 and 10 check what the page itself holds.** Lesson 9 reads the page's own
    selection, since a find selects its match on the page and `esc` takes the selection away,
    and passes on only which occurrence of the practice word, counted from the page's top, the
    selection is exactly on, or that it is on something else or on nothing; so `n` and `N` are
    told from one match staying selected, and a remapped key or a find typed some other way
    passes too. Lesson 10 ticks on what the reader pastes into its practice field: the page's
    address, the practice paragraph and the word, each wherever the field holds it, so that the
    page never reads the clipboard (behaviour 27). The paste key is not named, because it is the
    system's own, which every reader knows, and naming it would make the macOS text differ from
    Linux's (decision 15). The field is reached with `f` and its label, not `gi`, because `gi`
    focuses the first field in the page's order, lesson 3's, and would scroll the reader away.
    Rejected: reading the find's state from the host (the status bar's match count), because a
    count says nothing about which match is selected and the page's selection is already its
    own; a check on the clipboard, because the page must not read it.

28. **Lesson 11 opens and closes both panels and reads two flags.** The lesson's steps open
    the side panel and close it, then the bookmarks panel and close it, and tick on whether each
    is open, read from the host as two flags (`VimmaHost.panels`), never as its rows, because the
    rows hold the reader's tab titles, addresses and bookmarks, which the check has no need of;
    the key list is read the same way (decision 24). A panel counts as closed once it was seen
    open and then not, whichever way it closed: its own key, `esc`, `enter` on a row, the other
    panel taking its place or a click into the page, so a remapped key and the mouse pass too
    (behaviour 11). The step that closes the side panel teaches `j`, `k` and `enter` by asking
    for the highlight to be brought back to the tutorial's row, and the move itself is not
    checked, because a workspace with only the tutorial's tab has no row to move to, and reading
    the highlight would bring the rows' text in. `ctrl+b a` and the bookmarks panel's `l` are
    named in notes and asked for by no step, because a bookmark saved is the reader's to delete
    (behaviour 12) and `l` on a bookmark leaves the tutorial. The third part of the contents list
    becomes "Every day: find, copy, the side panel and bookmarks" (decision 26). A red test in
    this lesson showed that a click into a page loaded in the parent process, as the tutorial
    is, left either panel open, because the chrome window sees that click on the page's own node
    and not on its `<browser>`; the panels now close on it as on any page, so the note holds on
    the tutorial itself. Rejected: saving a bookmark in the lesson and deleting it in the panel
    with `d`, because a reader who stops between the two keeps it, against behaviour 12; a check
    on the highlighted row, for the reasons above.

29. **Lessons 12 to 14 are read, never ticked, and change nothing.** A reading lesson has no
    steps and no check, so it is never finished: `vimma.tutor.done` and `state.tutor.done` hold
    only lessons with steps, and its heading and its contents entry carry no done mark. `:tutor`
    opens the lesson after the highest finished one and the contents list past lesson 11, the
    last that can be finished, because a reader who finished every practice lesson would
    otherwise be sent to lesson 12 at every `:tutor`, and the contents list shows the lessons to
    read beside the ticks. The lessons describe `config.toml` and `:theme` and ask for no change:
    the page writes no `config.toml` and sets no theme (behaviour 12), and a reader who edits the
    file or runs `:theme` does so by their own command, with the way back named beside it
    (`:theme system`). No window state is read for them, so the host module's reads stay those
    of decisions 24 and 28. Rejected: finishing a reading lesson once its end is in view, because
    lesson 1's `G` scrolls past every lesson and would finish lesson 14 before lesson 2; ticking
    it when `:tutor` opens it, because the tick would then say nothing about what was read; a
    check that the reader changed a key or the theme, because the lesson would ask for a change
    the tutorial must not leave behind, and reading the reader's file is the kind of read
    decision 24 keeps out.

## Security and privacy

- **A privileged page that cannot be reached from the web.** The registration is
  `about:vimma-whatsnew`'s (decision 17): no web page can link to or frame it, and an agent can
  neither open it nor see it in the agent workspace (decision 18). (Since changed: from
  Delivery 6 the page is registered in every profile, and about:vimma, itself privileged, links
  to it.)
- **No host commands.** The page's script and its host module **must not** import a host
  operation or run an action: they read the keymap and window state and write the two progress
  prefs. That is a smaller surface than the setup page, which installs add-ons and writes
  `config.toml`. No `config.toml` write, no install, no bookmark, and the page neither reads nor writes
  the clipboard.
- **No key listener.** The page adds no key event listener (behaviour 9), so it does not see
  what the user types outside its own practice fields, and the practice fields' text is not
  stored. Lesson 10's field holds what the reader pasted, read for its check only. Of the page's
  own selection, lesson 9 keeps only which occurrence of its practice word it is on (decision
  27). Of the side panel and the bookmarks panel, lesson 11 reads only whether each is open
  (decision 28). Lessons 12 to 14 read nothing, and the page writes no `config.toml` and sets
  no theme (decision 29).
- **Two prefs.** `vimma.tutor.done` and `vimma.tutor.opened` hold lesson numbers and a boolean.
  They leave the machine only as any pref does, and are not touched in a private window.
- **No request.** Text and images are in the build; the policy allows `chrome:` sources only.
  The one link to the guide is an ordinary navigation made by the user.
- **The workspaces lesson deletes a container.** It is the one the reader made minutes before,
  through `:wsdelete` and its own `y/N` question; the page names no other (decision 12).
- Recorded in `docs/security/06-chrome-ui-rendering.md` with the other pages of Vimma's own, by
  the sub-PR that adds the page (Delivery 2), which gets a review by a fresh session. No control
  socket command, MCP tool, content actor, updater path or workflow secret is added.

## Tests

Written first and seen to fail.

- **Vitest (`packages/vimma-core/test/tutor.test.ts`):** every action a lesson names
  exists in `actions.ts`; every key resolves under the Linux defaults, the macOS defaults and a
  remapped keymap with another prefix; a key of another mode (`help_close`) is filled from that
  mode; an unbound action is named by its command; a tmux line shows only with the default
  keys (since changed: lessons 5 to 8 have one opening line each, under every keymap);
  snapshots of the lesson text under the Linux and the macOS defaults; each lesson's
  checks tick on the observations of its result and on no others, in any order of steps;
  `:tutor` picks the lesson after the highest finished one, and `:tutor N` refuses a number out
  of range; the progress value round-trips and an unreadable one reads as nothing finished.
- **Mochitest (`tests/browser/browser_vimma_tutor.js`):** with the pref off, `:tutor` is unknown
  and `about:vimma-tutor` does not load; with it on, `:tut` completes, the key list and
  `about:vimma` list the action, `:tutor` opens the page, selects it when open and scrolls to
  the next lesson, and `:tutor 5` and `:tutorial` work; the page has no `keydown`, `keyup` or
  `keypress` listener; a remapped key shows after `config.toml` is read again; a web page's
  link to `about:vimma-tutor` does not load and a frame of it stays empty; `agent-open` refuses the
  address; with the agent workspace active the page opens in the workspace
  that was active before it; in a private window the page opens and no pref is written; the
  page requests nothing; a tick is announced once.
- **Mochitest, per lesson (`browser_vimma_tutor_lessons.js`; `_window.js` for lessons 5 and 6,
  `_panes.js` for 7 and `_workspaces.js` for 8):** the keys of each lesson, sent as a user would, tick its steps and set the progress
  pref; the same lesson passes with a remapped key and with the typed command; lesson 7 ends
  with one pane and no practice tab, in a workspace with other tabs on each side of the
  tutorial, and never sends `ctrl+b x` with one pane; lesson 8 ends with the workspaces the
  window had before, and the page names for deletion only the workspace made in the lesson.
- **Mochitest (`browser_vimma_tutor_find_copy.ts`):** lesson 9 by `/`, `enter`, `n`, `N` and
  `esc` ticks its steps, and a find of another word ticks nothing; lesson 10 by `yy`, `F` and
  `y`, and a find, `v` and `y`, each pasted into the field, ticks its steps, and part of the
  paragraph typed by hand ticks nothing.
- **Mochitest (`browser_vimma_tutor_panels.ts`):** lesson 11 by `ctrl+b b`, `k`, `j`, `enter`,
  `ctrl+b shift+b` and `esc` ticks its steps and leaves no bookmark; the bookmarks panel opened
  in the side panel's place and a click into the page tick too; a remapped `toggle_sidebar` shows
  and ticks. `browser_vimma_side_panel.ts` checks that a click into a page of the parent process
  closes the panel.
- **Mochitest (`browser_vimma_tutor_reading.ts`):** lessons 12 to 14 open by `:tutor N`, list
  under their own part, have no step and tick nothing, and leave the progress and the theme pref
  as they were; past lesson 11, `:tutor` shows the contents list; a command bound to a key shows
  as that key, and `config.toml` is unchanged; every link out goes to the guide.
- **Mochitest (`browser_vimma_start_page.js`, `browser_vimma_setup*.js`):** the start page item
  shows until the tutorial was opened and not after; the setup's welcome and last stop screens name `:tutor` and neither opens it.
- **e2e (`tests/e2e/scenarios/issue-2436-tutor.json` and `issue-2436-tutor-omarchy.json`):** one
  scenario walks lessons 1 to 11, the lessons with steps, by keys, waiting on `state.tutor`, with baselines in the built-in palette and
  in Omarchy: the contents list, a lesson with ticks, the split with the tutorial in its left
  pane, and the finished contents list.
- **`tools/test/feature-prefs.test.ts`** already fails if the pref's default is not `false`.
- **Manual:** one pass of the lessons on macOS before Delivery 6, and one with a screen
  reader (Orca).

## Docs and changelog

- `docs/guide.md`: a section "The tutorial" after "The start page" that mirrors the lessons, a
  line in "Features at a glance", `:tutor` in the command table, and the pointer lines in
  "First-run setup" and "The start page" (Delivery 6).
- `docs/bindings.md`, `docs/bindings.json` and the help snapshot (generated): the `tutor`
  action (Delivery 2).
- `docs/security/06-chrome-ui-rendering.md`: the page among Vimma's own pages (Delivery 2).
- `ARCHITECTURE.md`: a line for `tutor/` (Delivery 2; arch-lint requires it).
- `CHANGELOG.md`: nothing while the feature is behind its pref; one hand-written line under
  `[Unreleased]` when it is turned on (decision 16).

## Delivery

Sub-PRs 2 to 5 land behind `vimma.feature.tutor`, and sub-PR 1 adds only core that nothing reads;
each is independently mergeable and tested.
Sub-PRs 3 to 5 edit the same page and lesson table, so they run one after the other.

1. **Core.** `tutor.ts` with the lesson table for lessons 1 to 8, the key fill, the checks and
   the tmux lines; the reading and writing of `vimma.tutor.done`'s value; the Vitest tests with
   the remapped and macOS snapshots. No UI and no pref yet, because nothing reads one before
   the command and the page.
2. **The page and the command.** `vimma.feature.tutor`, the registration, `:tutor [N]`,
   `:tutorial` and the `tutor` action, the contents list, lesson 1, progress, the theme, the roles for screen readers, the
   private-window and agent-workspace rules, and `state.tutor`. A keymap change (bindings docs,
   help snapshot, a screenshot of the key list) and a new privileged page (the security page,
   the tests that it cannot be linked or opened by an agent, a review by a fresh session).
   Built as follows. `:tutor` (`host/tutor-ops.mts`) hands the lesson to the page through an
   observer topic, `vimma-tutor-show`, with the tab's browser as its subject, because `host/` is
   a lower layer than `tutor/` ([ADR-026](../adr/026-module-layering.md)) and an import upwards is
   refused. `state.tutor` is `{ done, ticked }`: the finished lessons' numbers and the steps
   ticked on the page, as `<lesson>.<step id>`, because those are what a scenario waits for and
   both come from the lesson table, so the socket carries nothing the reader typed. Lessons 2 to
   8 are listed in the contents list as coming in a later version, and `:tutor N` for one of them
   shows the contents list, so that the command and its range are final from this sub-PR on.
3. **The Vim half.** Lessons 2 to 4, with the answer to open question 3 (decision 22). Built as
   follows. Lesson 2's practice links lead to places on the page whose ids start with
   `tutor-target-`, below room enough that following one moves the page. The page reads its
   address fragment on `popstate`, which Firefox fires both when a link is followed and when the
   history is traversed (`nsDocShell::HandleSameDocumentNavigation`), so it marks each history
   entry it has seen with `history.replaceState`: an entry already marked was reached by going
   back or forward. Lesson 3's check reads the practice field's text on `input` and never keeps
   it. The tab's mode and whether the address bar or the page has the focus are read in
   `Tutor.sys.mts` from `VimmaHost.socketStatus`, the read the control socket's `state` makes,
   on the host's change callback and on the window's and the page's `focus` events, and follow
   the tab to another window; the address bar counts only while it is the tutorial tab's. The last lesson on the page is at least a view high, so that
   `:tutor N` brings it to the top.
4. **The tmux half, part 1.** Lessons 5 and 6: the first window state read from the host, with
   the answer to open question 2 (decision 23). Built as follows. `Tutor.sys.mts` reads the key
   list's two flags and the tabs of the tutorial's workspace (decision 24) beside the focus and
   the mode, and the source test (`tools/security/test/chrome-source.test.ts`) holds it to
   `VimmaHost.keyList`, the tab line's six events and the browser-window reads it lists. The key
   list tells the host's state listeners when its filter changes or it closes, since typing into
   the filter ends no key the host handles. A drawn page is found by its own window and not by
   its tab's browser element, so that `:tutor` still reaches it after the tab moved to another
   window, where Firefox gives the page a new browser element.
5. **The tmux half, part 2.** Lessons 7 and 8, with the answer to open question 1, the
   sentence of behaviour 24 that follows `[panes] layout`, and screenshots of the split with the tutorial in its left pane.
   Built as follows (decision 25). `Tutor.sys.mts` reads the split and the workspaces beside
   the tabs; core's `window` observation is split into `panes`, read while the tutorial's tab
   is shown, and `workspaces`, read whichever workspace is shown, since lesson 8 leaves the
   tutorial's. A note with `{if:dwindle}` or `{if:manual}` shows only under that
   `[panes] layout`, which the page reads at each draw. The host module reads the window once
   the change in hand is over, because a pane's new tab says `TabOpen` before its split is set.
   Lesson 8 counts a workspace that appears while the tutorial is selected as not yet the
   reader's, because the window lists a new workspace before it shows it, and the
   step that goes and comes back with `ctrl+b )` and `ctrl+b (` says to repeat the key, since
   the reader's own workspaces may lie between.
6. **Turned on.** The lines on the setup page, the start page item, the `about:vimma` link, the
   guide section and "Features at a glance", the e2e scenarios with their baselines, the pref
   and its reads removed, the changelog line, and this spec `implemented`. It stops at ready
   with notes on how to try it, after the manual pass on macOS.
   Built as follows. The start page's item names the command, since `tutor` has no default key,
   and follows `vimma.tutor.opened` while the page is open. The e2e harness's profile sets
   `vimma.tutor.opened`, so the item shows only in the scenarios that turn it back off and no
   other baseline changes. The two lines of behaviour 8, between the halves and after lesson 8,
   are drawn with the lessons; the second names the lessons below it, which were finished before
   this sub-PR, and links to `docs/guide.md` on GitHub, the guide this spec names, as lesson 14
   does, in the same tab, so `H` comes back. The setup's lines say the first steps take about ten minutes,
   because the first eight lessons do and the fourteen take longer.

After the first version, each as one finished pull request: lessons 9 and 10, lesson 11, then
lessons 12 to 14 (decision 21). Lessons 9 and 10 were finished before Delivery 6 and are shown with
the rest of the page while `vimma.feature.tutor` is on; they add no pref of their own. Lesson 11
and lessons 12 to 14 were finished the same way.

## Open questions

None.
