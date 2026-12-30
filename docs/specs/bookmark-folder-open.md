# Spec: bookmark-folder-open

Status: accepted (deliveries 1 to 4 of 5, the folder view, opening a set here, targets and
the bookmarks panel's marks, implemented)
· Area: core
(`packages/vimma-core/src/ui/bookmark-folder.ts` new, `ui/bookmark-open.ts`, `ui/bookmarks.ts`,
`ui/picker.ts`, `keys/actions.ts`, `keys/cmdline.ts`, `config/defaults.ts`), host
(`host/bookmark-actions.mts`, `host/bookmark-ops.mts`, `host/workspace-ops.mts`,
`host/runners.mts`), UI (`ui/picker.mts`, `ui/bookmarks-panel.mts`, `side-panel.css`) · Upstream
patches: none · ADR: none

Issue: [#2694](https://github.com/vimma-browser/vimma/issues/2694) (deliveries 1 to 4 done;
delivery 5 open)

Builds on [bookmarks](bookmarks.md) (the panel and the folder per workspace),
[bookmark-open](bookmark-open.md) (the bookmark picker),
[m4-side-panel-multiselect](m4-side-panel-multiselect.md) (marks) and [drop](drop.md).

## Summary

A bookmark folder becomes a set of pages that opens together. `:bookmarkfolder reading` lists
the bookmarks of one folder and nothing else; there you open one, mark several, or mark them
all, and open them as tabs in the workspace you are in, in another workspace, or in a new
workspace named after the folder. `:bookmarkfoldertabs reading` opens the whole folder at once,
so one key restores a set of pages. The bookmarks panel gains the same marks and targets. This
gives the saving and reopening that tab groups give in other browsers, without a tab strip.

## Problem

Vimma hides the tab strip and has no tab groups: a workspace is its unit for a set of tabs, and
a workspace is also a container with its own logins. A set of pages that belongs together but
is not worth a container of its own (the documentation for one task, the dashboards checked
each morning, a reading list) has no home that opens in one step.

A bookmark folder can hold such a set today, but opening it is slow:

- The panel opens one bookmark per key. `t` opens the highlighted bookmark in a background tab
  and keeps the panel open, so a folder of eight takes `t j` eight times. `t` on a folder row
  refuses with `<title> is a folder` (core `openEffect`, `packages/vimma-core/src/ui/bookmarks.ts`).
- Nothing shows one folder alone with one key. The panel shows the whole workspace folder, with
  subfolders closed. `:bookmarkopen 'reading '` narrows the picker by the folder's name, but it
  is a fuzzy match over every bookmark's title, host and folders, so bookmarks from elsewhere
  with similar letters are listed too.
- Nothing selects several bookmarks. `space` and `V` mark rows in the side panel; in the
  bookmarks panel they do nothing (`host/runners.mts`, `panel.mark` and `panel.visual`).
- A bookmark opens only in the workspace you are in. Opening a set in another workspace means
  switching there first, and opening it in a new workspace means `:wsnew`, then the panel, then
  each bookmark.
- Firefox's own "Open All Bookmarks" is a context-menu item of the Library and the Bookmarks
  Toolbar, reached with the mouse, and opens only into the current workspace.

## What exists

These already work and stay as they are; the guide names them in "Bookmarks" and "Workspaces".

- **Filing a page in a folder.** `ctrl+b a` (or `:bookmark`) opens a prompt with the page's
  title; folders typed in front of it, separated by `/`, are made as needed (`reading/My page`),
  and `Tab` completes a folder name. `:bookmark reading/` files the page under its title without
  the prompt. `@name/` at the start is another workspace's folder. In the panel, `a` adds the
  page in the highlighted folder, `A` adds a folder and `m` moves a bookmark to a folder.
- **Browsing folders.** `ctrl+b shift+b` (or `:bookmarks`) opens the bookmarks panel over the
  current workspace's folder. `l` opens a folder, `h` closes it, `/` filters every bookmark by
  title, address or folder with the pickers' fuzzy matcher.
- **Opening one bookmark.** In the panel `Enter` or `l` opens in this tab, `t` in a background
  tab with the panel kept open, `s` and `S` in a new pane to the right and below.
  `:bookmarkopen [title]` and `:bookmarktab [title]` open a bookmark by its title, with a fuzzy
  picker over every bookmark when the title is partial or missing; neither has a default key.
- **Going to a page that is already open.** `:drop <url or bookmark title>` selects the tab that
  shows the page, in any workspace, and opens it only when no tab shows it.
- **Switching workspace by sight and by name.** `ctrl+b w` (or `:workspaces`) opens the
  workspace picker: every workspace with its number, name and tab count; `j` / `k` and the
  arrows move, `/` filters by name with the fuzzy matcher (letters in order, core `scoreField`),
  `Enter` switches. `:ws name` with `Tab` completion, `ctrl+b )` / `(`, `]w` / `[w` and `ctrl+^`
  (the previous workspace) switch without the picker. `ctrl+b g` (tab search) finds a tab in any
  workspace and switches to it.
- **Moving a tab to another workspace.** `:wsmove name`, `m` in the workspace picker and `m` in
  the side panel reopen a tab in another workspace's container.

So the fourth need, a visual and fuzzy way to change workspace, is met today and this spec adds
nothing to it. The other three are the behaviours below.

## Behaviour

Terms: a **folder path** is written as in quick add ([bookmarks](bookmarks.md), decisions 5
and 11): segments separated by `/`, counted from the panel's root (the current workspace's
folder by default), with `@name/` at the start for workspace `name`'s folder. A **set** is the
bookmarks an open acts on: the marked rows, or the folder's bookmarks.

### The folder view

1. `:bookmarkfolder <path>` opens the bookmark picker over the bookmarks of that folder and of
   its subfolders, in the tree's order, headed `Bookmarks: <folder name>`. No other bookmark is
   listed. A row shows the bookmark's title, its host and, for a bookmark in a subfolder, the
   subfolder's path below the folder. `Tab` on the command line completes folder names. The
   action is `open_bookmark_folder` for `[keys]`; it has no default key, and a `:` binding
   gives a folder one key: `"<leader>r" = ":bookmarkfolder reading"`.
2. `:bookmarkfolder` without a path opens the view over the panel's root folder: the current
   workspace's folder with `[bookmarks] root = "workspace"`.
3. A path that names no folder says `bookmark folder: none at "<path>"` and opens nothing; a
   folder without bookmarks says `bookmark folder: "<path>" is empty`. The path is never
   matched fuzzily.
4. In the view, typing narrows the rows from the first key, `ctrl+n` / `ctrl+p` and the arrows
   move, and `Esc` closes, as in `:bookmarkopen`'s picker. `Enter` with no marks opens the
   selected bookmark in this tab, with every check `:bookmarkopen` makes.

### Marks

5. In the view, `ctrl+space` marks the selected row, or unmarks it, and moves down one row.
   `ctrl+a` marks every row shown; when every row shown is marked, it unmarks them. A marked
   row shows `●` before its title and the head says `3 marked`. Marks belong to bookmarks, not
   to row positions, so they survive narrowing: a marked row that the query hides stays marked
   and counted.
6. In the bookmarks panel, `space` marks the highlighted row, or unmarks it, and `V` starts a
   range that `j` / `k` stretch and `V` or `space` marks, as in the side panel. A marked folder
   row stands for every bookmark in it and its subfolders. The head says `3 marked`, counting
   bookmarks. `Esc` ends a range first, then clears the marks, then clears a filter, then
   closes the panel. A workspace switch drops the marks.
7. A marked row is announced as checked, and the mark does not rely on colour alone, as in the
   side panel.

### Opening a set

8. In the view, `Enter` with marks opens the marked bookmarks as new tabs in the current
   workspace and closes the view. In the panel, `Enter` with marks does the same and closes the
   panel; `t` with marks opens them in background tabs, clears the marks and keeps the panel
   open. `t` on a folder row with no marks opens every bookmark of that folder in background
   tabs.
9. `ctrl+o` in the view and `w` in the panel (action `bookmarks.open_in_workspace`) open the
   **target picker**, headed `open 3 bookmarks in`, for the marked rows, or for the selected
   row when nothing is marked (a bookmark, or in the panel a folder). It is the workspace
   picker's list: the window's workspaces in workspace order, the current one first selected
   and marked `current`, and a last row `+ new workspace "<folder name>"`. `j` / `k`, the
   arrows and `/` work as in the workspace picker. `Enter` opens the set in the selected
   workspace; `Esc` returns to the view or the panel with the marks kept.
10. The row `+ new workspace "<name>"` makes a workspace as `:wsnew <name>` does, at once and
    without a prompt, and opens the set there. A folder name that the workspace rules refuse
    (only digits, or empty after cleaning) gives a workspace named `ws-N`, as `:wsnew` alone
    does, and the row then reads `+ new workspace`. The row is not listed when a workspace of
    that name exists, because that workspace is in the list. The agent workspace and the
    private workspace are not listed.
11. `:bookmarkfoldertabs <path> [target]` opens every bookmark of the folder without showing
    the view. Without a target the tabs open in the current workspace. A target is a workspace
    name or number, as `:wsmove` takes; `+name` is the workspace `name`, made first when it does
    not exist, and `+` alone uses the folder's name, with behaviour 10's `ws-N` when that name
    is refused. The action is `open_bookmark_folder_tabs`, without a default key.
    One key then restores a set in a workspace of its own:
    `"<leader>R" = ":bookmarkfoldertabs reading +"`.
12. The tabs open in the tree's order, whatever order the rows were marked in. In the current
    workspace they are placed after the current tab; in another workspace, after its last tab.
    `Enter` and `:bookmarkfoldertabs` select the first tab opened; `t` selects none. A set
    opened in another workspace switches the window to that workspace, with the first tab
    opened selected. Only the selected tab loads: the others open asleep, showing the bookmark's
    title, and load when first selected. `t` in the panel loads its tabs.
13. A bookmarklet and a bookmark whose address does not open from Vimma (`data:` and the like)
    are left out of a set and counted as skipped. A set never runs a bookmarklet. A bookmark
    is not opened again when a tab of the target workspace shows exactly its address, the
    fragment aside; it is counted as already open. This holds for marked rows, for a folder
    and for `:bookmarkfoldertabs` alike.
14. The notice says what happened: `opened 5 in "reading"`, or
    `opened 3 in "reading", 2 already open, 1 skipped`. A set with nothing to open says
    `nothing to open: 2 already open, 1 skipped` and opens no tab.
15. A set that would open `browser.tabs.maxOpenBeforeWarn` tabs or more (15 by default) asks
    first, at the foot of the window, unless `browser.tabs.warnOnOpen` is `false`:
    `open 23 tabs in "reading"? y/N`. Bookmarks left out by behaviour 13 are not counted. `y`
    opens them; any other key opens nothing and keeps the marks. The answer stands only for the
    set and the target it named.
16. In the private workspace a set opens only there: `ctrl+o`, `w` and a target say
    `private: bookmarks open in this private window only`. In the agent workspace a set of two
    or more always asks: `open 4 tabs in "agent"? Agents you allow can read them there. y/N`.

### What stays unchanged

17. Without marks, `Enter`, `l`, `t` on a bookmark row, `s` and `S` do what they do today.
    `s`, `S`, `y`, `r`, `m`, `d`, `a` and `A` act on the highlighted row and leave the marks.
18. `:bookmarkopen`, `:bookmarktab` and `:drop` are unchanged, and `:drop` does not accept a
    folder.
19. `space` and `V` in the side panel, the workspace picker's own keys, and the keys of every
    other picker are unchanged. `ctrl+space`, `ctrl+a` and `ctrl+o` act only in the folder
    view.

## Research

Checked against Firefox 162.0.2 (`surfer.json`) as imported into `engine/`.

- **Firefox's "Open All Bookmarks".** `PlacesUIUtils.openMultipleLinksInTabs`
  (`engine/browser/components/places/PlacesUIUtils.sys.mjs:870`) collects the URLs, asks
  `OpenInTabsUtils.confirmOpenInTabs` (`:887`), then `openTabset` (`:783`) calls
  `gBrowser.loadTabs(urls, { inBackground, replace: false })` (`:840`). It opens into the
  window's current tab strip and takes no container.
- **Firefox's confirmation.** `confirmOpenInTabs`
  (`engine/browser/components/tabbrowser/OpenInTabsUtils.sys.mjs:20`) returns `true` at once
  when `browser.tabs.warnOnOpen` is `false` or the count is below
  `browser.tabs.maxOpenBeforeWarn`; otherwise it shows a modal dialog with a "warn me" checkbox.
  The defaults are `true` and `15` (`engine/browser/app/profile/firefox.js:1169`). The dialog is
  Firefox chrome that Vimma's keys do not style or drive.
- **Opening a tab in a container.** `gBrowser.addTab(uri, { userContextId, inBackground })`
  (`engine/browser/components/tabbrowser/Tabbrowser.sys.mjs:3838`, `userContextId` at `:3873`)
  and `addTrustedTab` (`:3715`) take the container. `:drop` already opens a tab in another
  workspace's container this way (`host/drop-ops.mts`, `openUrl` with `userContextId`), and a
  tab opened in the background with another workspace's container waits hidden in that
  workspace ([workspace-routing](workspace-routing.md), the `opened in "work"` notice).
- **Lazy tabs.** `addTab` takes `createLazyBrowser` (`Tabbrowser.sys.mjs:3845`): the tab has no
  loaded page until it is selected. Vimma calls such a tab asleep
  ([tab-sleep](tab-sleep.md)), and a lazy tab keeps its container
  ([m3-workspaces](m3-workspaces.md), Research). Creating a lazy tab with a title and a
  container outside session restore was not exercised for this spec; delivery 2's mochitest
  does (decision 18). (Since changed: delivery 2's mochitest,
  `only_the_selected_tab_of_a_set_loads_and_the_rest_are_asleep_with_their_titles`, shows that
  `addTrustedTab` with `createLazyBrowser` and `lazyTabTitle` makes such a tab, with the
  workspace's container and the bookmark's title, which loads when selected; so decision 18
  stands as written.)
- **Reading one folder.** `PlacesUtils.promiseBookmarksTree(guid)`
  (`engine/toolkit/components/places/PlacesUtils.sys.mjs:1726`) reads the tree below one folder;
  `host/bookmark-ops.mts` already calls it with a folder's guid.
- **Vimma today.** `bookmarkOpenItems` (`packages/vimma-core/src/ui/bookmark-open.ts`) builds
  the picker's rows from a tree, with each row's folders. `pickerKey`
  (`packages/vimma-core/src/ui/picker.ts`) handles `ctrl+n`, `ctrl+p`, `ctrl+j`, `ctrl+k`,
  `ctrl+x`, `ctrl+u`, `ctrl+w`, `tab` and `shift+tab`; `tab` and `shift+tab` move between the
  sections of tab search. `resolveFolders` and `parseBookmarkPath` (`ui/bookmarks.ts`) resolve a
  folder path. `workspacePickerItems`, `newWorkspace` and `workspaceRef`
  (`host/workspace-ops.mts`) list workspaces, make one and read a name or number. The side
  panel's `m` already opens the workspace picker to choose a target for a row.
- **Other tools.** fzf's `--multi` marks a row with `Tab` and has a `select-all` action without
  a default key (its man page, "KEY/EVENT BINDINGS"; not re-checked against a release for this
  spec). ranger marks with `space` and `V`, which the side panel follows.

## Design

1. **The folder view is the bookmark picker with other rows.** `:bookmarkfolder` opens
   `BookmarkPicker` (`ui/picker.mts`) over `bookmarkOpenItems` of one folder's tree, because
   that picker already types from the first key, keeps a long list out of the DOM, shows a
   bookmark's folders, and opens through `openUserBookmark` with its re-checks. Rejected:
   rooting the bookmarks panel at the folder (`:bookmarks reading`), because the panel's root
   follows the workspace and a second kind of root would need its own state, header and way
   back; and a query preset in `:bookmarkopen`, because a fuzzy match lists bookmarks outside
   the folder.
2. **A path names the folder, exactly.** The path is resolved with `resolveFolders`, the
   resolver of quick add, so that the name a page was filed under is the name that opens it,
   and `@name/` reaches another workspace's folder. A path that names no folder is an error
   rather than a list of near matches, so a typo in a binding shows the first time the key is
   pressed, as with `:drop`. A relative path means the current workspace's folder of that name,
   because each workspace can then keep a `reading` folder of its own under one key; a binding
   that must mean one folder everywhere writes `@work/reading`.
3. **Subfolders are part of the folder.** The view and a set include the bookmarks of
   subfolders, because a folder that was split into subfolders is still one set to its owner,
   and each row shows its subfolder so the query can narrow to one. Rejected: direct children
   only, because the bookmarks below would be reachable only by another command.
4. **Marks in the view use `ctrl+space` and `ctrl+a`.** The view types from the first key, so a
   plain `space` belongs to the query; `ctrl+space` keeps the side panel's mark key with a
   modifier, and `ctrl+a` is "select all" in most desktop programs. Rejected: `Tab`, fzf's key, because `tab`
   already moves between sections in tab search, which shares `pickerKey`, and one key would
   mean two things in two pickers; and a browse mode with plain `space` and `V`, because the
   view would then need a key to start typing, which `:bookmarkopen`'s picker does not; and
   both `ctrl+space` and `Tab`, because the second key adds nothing but that clash.
5. **Marks in the panel are the side panel's.** `space` and `V` run `panel.mark` and
   `panel.visual`, which the bookmarks panel ignores today, so the two panels of `[modal.panel]`
   mark alike and no key is added. The mark state and the range logic move from
   `ui/sidepanel.ts` into a shared core helper, so that the two cannot drift. A marked folder
   stands for its bookmarks, because marking a closed folder is the quickest way to say "all of
   these".
6. **Only opening reads the marks.** `d`, `m`, `r`, `y`, `s` and `S` keep acting on the
   highlighted row, because a delete or a move of many bookmarks at once is destructive and is
   not needed to open a set; a split of many bookmarks would hit `[panes] max`. Rejected:
   `Enter` with marks showing the bookmarks together in a split, the side panel's meaning,
   because a set is usually larger than a split can show.
7. **Targets are chosen in the workspace picker.** `ctrl+o` and `w` open the workspace picker
   with a heading and one added row, because it already lists, numbers and filters workspaces,
   and the side panel's `m` already uses it to choose a target. `w` is free in `[modal.panel]`
   and reads as "workspace"; `m` is taken there by "move to a folder". Rejected: a prompt that
   asks for a workspace name, because the picker shows the names instead of asking for one from
   memory.
8. **One command opens a whole folder.** `:bookmarkfoldertabs` exists beside the view because a
   set that is restored every morning should take one key, not a view, `ctrl+a` and `Enter`.
   `+name` makes the workspace only when it is missing, so the same binding works on the first
   press and on every later one. A plain name that matches no workspace is an error, because a
   mistyped name would otherwise make a workspace and a container. Two commands rather than a
   `!` form, for bookmark-open's reason: no command takes `!`.
9. **The order is the tree's.** Tabs open in the order the folder lists its bookmarks, because
   that order is the one the owner arranged and can see, and the side panel's marks already
   work this way. After the current tab in this workspace, as a link opened in a new tab is; at
   the end in another workspace, because no tab there is "current" to the open.
10. **A set never runs a bookmarklet.** A bookmarklet in a set is skipped and counted, because
    it runs script in the page that is selected, and in a set no page was chosen for it. The
    single open of behaviour 4 keeps `:bookmarkopen`'s path and `[bookmarks] bookmarklets`.
11. **A set is checked when it opens.** Each bookmark is read again by its guid before its tab
    is made, and one whose address changed since it was listed is skipped and counted, so that
    what opens is what was shown ([bookmark-open](bookmark-open.md), decision 6).
12. **The agent and private workspaces are not targets.** The target picker does not list
    them and `:bookmarkfoldertabs` refuses them as its target. A bookmark's address can carry a token, and agents the
    user allowed can read the pages of the agent workspace, so sending many addresses there
    takes a deliberate step: switch to the agent workspace and open the set there, which asks
    (behaviour 16). The private workspace is another window with no workspaces, so a set
    opened from it stays in it, because a private tab never leaves the private workspace.
13. **`:drop` stays a single destination.** `:drop` goes to one tab and a folder names many, so
    `:drop <folder>` is not added. The two meet in one place: whether a bookmark of a set that
    is already open is opened again (decision 17).

14. **The folder view has no default key.** `open_bookmark_folder` and
    `open_bookmark_folder_tabs` ship unbound, as `:bookmarkopen` does, and the guide shows the
    `:` binding for a folder, because which folders deserve a key is the user's choice. Rejected:
    a default key that opens the view over the current workspace's whole folder
    (`ctrl+b shift+o` is unbound), because it duplicates the bookmarks panel, which shows the
    same folder. `ctrl+o` in the view and `w` in the panel are keys inside their own surface,
    not global defaults.
15. **A workspace made for a set is named after the folder.** The row `+ new workspace "reading"`
    and `+` in `:bookmarkfoldertabs` make the workspace at once under the folder's name, because
    that is the name the set already has, and `ctrl+b shift+w` renames it afterwards. A name the
    workspace rules refuse falls back to `ws-N`, so that a folder named `2024` still opens.
    Rejected: a prompt with the folder's name to edit, because it costs one more key every time
    for a name that is rarely changed. Rejected: always `ws-N`, because the user would have to
    rename each one. The new workspace gets its own bookmarks folder under the Bookmarks Toolbar
    on its first bookmark, as every workspace does; the folder the set came from is not moved or
    linked.
16. **Opening a set in another workspace switches there.** The window shows the target
    workspace with the first tab opened selected, because opening a set is how one starts
    working on it, and `ctrl+^` returns in one key. Rejected: staying, with the notice
    `opened 5 in "reading"`, as a background open does, because the user would then switch by
    hand every time. Rejected: switching only for a new workspace, because one key would then
    do two things depending on whether the workspace existed.
17. **A bookmark already open in the target is skipped.** A bookmark is left out when a tab of
    the target workspace shows exactly its address, the fragment aside, and the notice counts
    it, so that a set's key restores what is missing and can be pressed at any time. The rule
    holds for marked rows too, so that one rule covers every way of opening a set. Rejected:
    always opening a new tab, as Firefox does, because pressing a set's key twice would double
    the tabs. Rejected: skipping for `:bookmarkfoldertabs` only, because the view and the panel
    would then follow another rule. Rejected: `:drop`'s looser match (same host, path prefix),
    because a bookmark of a site's front page would then be skipped whenever any page of the
    site is open.
18. **Only the selected tab of a set loads.** The other tabs open asleep with the bookmark's
    title and load when first selected, as the tabs of other workspaces do after a restart, so
    that a folder of thirty does not load thirty pages. `t` in the panel keeps loading its
    tabs, because it opens in the background for reading next. This depends on a lazy tab that
    can be made with a title and a container outside session restore (Research); delivery 2's
    mochitest shows whether it can. If it cannot, every tab of a set loads, as Firefox's "Open
    All Bookmarks" does, and this spec says so at that delivery. Rejected: loading up to a
    number and leaving the rest asleep, because it adds a setting for a cost that asleep tabs
    already remove.
19. **A large set asks under Firefox's prefs, in Vimma's prompt.** A set asks when
    `browser.tabs.warnOnOpen` is `true` and it would open `browser.tabs.maxOpenBeforeWarn` tabs
    or more (15 by default), the test of `confirmOpenInTabs` (Research), so that no setting is
    added and a user who turned the warning off in Firefox is not asked. The question is Vimma's
    `y/N` at the foot of the window instead of Firefox's dialog, because that dialog is Firefox
    chrome that Vimma's keys do not style or drive. Rejected: a config key
    (`[bookmarks] confirm_open = 15`), because it would be a second setting for what Firefox's
    prefs already say. Rejected: never asking, because a mistyped key on a folder of hundreds
    still makes hundreds of tabs, asleep or not.
20. **The guide gets a section on working without tab groups.** It maps what tab groups do (a
    named, saved, reopened set of pages) to workspaces, bookmark folders, the folder view,
    `:drop` and tab search. It is delivery 5, written once deliveries 1 to 4 are in, so that it
    describes keys that exist. Rejected: leaving it out, because the "Bookmarks" section's own
    paragraphs do not answer a reader who looks for tab groups. Rejected: a short section now,
    extended with each delivery, because it would describe a half-built workflow in between.
21. **The target is the last word only when the rest names a folder.** `:bookmarkfoldertabs`
    reads its whole text as a path first, and only when that names no folder reads the last
    word as the target, provided the text before it names a folder. A folder name may hold
    spaces, and the target syntax has no quoting, so this keeps `:bookmarkfoldertabs my reading`
    meaning the folder `my reading`. Neither reading: the refusal names the whole text, as
    behaviour 3's does. Naming the agent workspace is refused even from inside it, where it is
    the current workspace, because one rule with no exception is easier to check (decision 12);
    a set opens there without a target. A `+name` that the workspace rules refuse is refused
    before anything is asked. Rejected: a separator such as `>` between path and target, because a
    folder name may hold that too and the binding would be longer.
22. **A set with nothing new still goes to its workspace.** When every bookmark of a set is
    already open in an existing target workspace, the notice says
    `nothing to open: 3 already open` and the window switches there, because the key's purpose
    is to reach the set, and the tabs are there. A workspace still to be made is made only when
    a tab opens in it, and after the yes when the set asks, so a no or an empty set leaves no
    workspace behind.

23. **The panel's new-workspace row is named after the folder that holds the set.** For `w` in
    the bookmarks panel the row takes the name of the deepest folder that holds every marked row,
    a marked folder holding itself, because marking one folder is how a folder is chosen there,
    and marks spread over subfolders still belong to the folder above them. At the panel's top
    that is the workspace's own folder, whose name is a workspace already listed, so no row is
    added; the Bookmarks Toolbar and the Menu have no name of their own, so the row makes a
    `ws-N`. Rejected: the highlighted row's folder, because the highlight can rest anywhere after
    marking. Rows inside a marked folder show a dim `●` and are announced as checked, because
    opening the folder opens them too.

## Security and privacy

- No new way to run script: a set skips bookmarklets (decision 10), and the single open goes
  through `openUserBookmark` unchanged.
- Typed text only names a folder or a workspace. It is compared with stored folder and
  workspace names and is never loaded as an address (security.md U8).
- A set opens with the target workspace's container, so its pages see that workspace's cookies
  and logins. That is what a bookmark opened after switching workspace does today.
- The agent workspace: decision 12 and behaviour 16. Delivery 3 adds the rule to
  `docs/security/12-agents-mcp.md` and gets the separate review that an agent-facing change
  needs.
- Agents cannot reach the commands: `vimma_keys` runs only its whitelist of actions, which has
  no command line, and the new actions are not added to it. A test names them.
- The confirmation's answer stands for the set and target it named (behaviour 15), so a set
  that changes between the question and `y` opens nothing.

## Tests

Written first and seen to fail.

Vitest, `packages/vimma-core/test/bookmark-folder.test.ts`:

- `a folder's rows are its bookmarks and its subfolders', in tree order` (1, 3).
- `a path resolves as quick add's, with @name/` and `a path that names no folder is an error` (1,
  2, 3).
- `ctrl+space marks and moves down; ctrl+a marks all shown, then unmarks` (5).
- `marks survive narrowing` (5).
- `a set is in tree order whatever the marking order` (12).
- `a set leaves out bookmarklets and unopenable addresses and counts them` (13).
- `the notice names opened, already open and skipped` (14).
- `a set of maxOpenBeforeWarn tabs asks, one fewer does not, and warnOnOpen off never asks`
  (15).
- `a bookmark already open in the target is left out on an exact address match, the fragment
aside` and `another page of the same site is not a match` (13).
- `a folder name the workspace rules refuse gives ws-N` (10, 11).
- `the target list has the new-workspace row unless the name exists, and no agent or private row`
  (9, 10).
- `:bookmarkfoldertabs reads a name, a number, +name and +` and `a plain unknown name is an
error` (11).
- `the new actions are not agent key actions`.

Vitest, `bookmarks.test.ts`: `space and V mark rows in the bookmarks panel`,
`a marked folder counts its bookmarks`, `Esc ends a range, then marks, then the filter, then
closes`, `t on a folder opens its bookmarks`, `d, m, r and y ignore marks` (6, 8, 17).
`sidepanel.test.ts` keeps passing unchanged against the shared mark helper (19).

Mochitest, `tests/browser/browser_vimma_bookmark_folder.ts`:

- `the_view_lists_one_folder_only` (1, 2), `an_unknown_folder_says_so` (3).
- `enter_without_marks_opens_in_this_tab` (4).
- `marked_bookmarks_open_as_tabs_in_tree_order_after_the_current_tab` (5, 8, 12).
- `the_target_picker_opens_a_set_in_another_workspace_with_its_container` (9).
- `the_new_workspace_row_makes_a_workspace_named_after_the_folder` (10).
- `bookmarkfoldertabs_plus_makes_the_workspace_once_and_reuses_it` (11).
- `a_bookmarklet_in_a_set_never_runs` (13).
- `a_set_opened_twice_opens_nothing_new` (13, 14).
- `only_the_selected_tab_of_a_set_loads_and_the_rest_are_asleep_with_their_titles` (12).
- `a_set_opened_in_another_workspace_switches_there` (12).
- `a_large_set_asks_and_no_opens_nothing` (15).
- `a_set_in_the_agent_workspace_asks_and_is_not_a_target` and
  `a_private_window_opens_a_set_only_there` (16).
- `panel_marks_open_with_enter_and_with_t` and `panel_w_opens_the_target_picker` (6, 8, 9).
- `marks_are_announced_as_checked` (7), in `browser_vimma_a11y.js`'s pattern.
- `bookmarkopen_and_drop_are_unchanged` (18).

e2e, `tests/e2e/scenarios/issue-2694-bookmark-folder.json`: a profile with a folder of fixture
pages; the view, two marks, `Enter`, then `:bookmarkfoldertabs reading +`, with `state`
assertions on the tabs and workspaces and screenshots of the view with marks and of the target
picker, in the Omarchy theme and a stock theme.

## Docs and changelog

- `docs/guide.md`, "Bookmarks": the folder view, marks, targets and `:bookmarkfoldertabs`, the
  new rows of the panel's key table, and a short "Sets of pages" paragraph that links from
  "Workspaces". "Features at a glance" gains a line.
- `docs/guide.md`, a section on working without tab groups (decision 20), with delivery 5.
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md` and `defaults.toml` regenerated
  (`npm run gen-docs`), and the `ctrl+b ?` overlay's snapshot.
- `docs/security/12-agents-mcp.md`: the rule of decision 12.
- [bookmarks](bookmarks.md) and [m4-side-panel-multiselect](m4-side-panel-multiselect.md): a
  `(Since changed: …)` note where `space`, `V` and `t` on a folder are described.
- Changelog, from the commit subjects: "feat(bookmarks): :bookmarkfolder lists one folder's
  bookmarks", "feat(bookmarks): mark bookmarks and open them together", "feat(bookmarks): open a
  bookmark folder in another or a new workspace".

## Delivery

1. The folder view: core rows for one folder, `:bookmarkfolder` and `open_bookmark_folder`,
   single open (behaviours 1 to 4). A keymap change (a new action), so it goes alone.
2. Marks in the view and opening a set in the current workspace, with the notice, the skips and
   the confirmation; `:bookmarkfoldertabs` without a target (5, 8 in the view, 11 to 15).
   (Since changed: delivery 2 also has the view's checked state (7) and behaviour 16's question
   for a set opened inside the agent workspace, because from delivery 2 on a set can be opened
   there, and it must not open without that question in between. Its path is read whole, so a
   target follows with delivery 3.)
3. Targets: the target picker, the new-workspace row, `:bookmarkfoldertabs <path> <target>`,
   the agent and private rules, and the security rule with its review (9, 10, 11, 16).
   (Since changed: delivery 3 adds decisions 21 and 22, and the security rule is
   `docs/security/12-agents-mcp.md` M136.)
   (Since changed: delivery 4 adds decision 23. The shared mark helpers are functions of core
   `ui/sidepanel.ts` rather than a module of their own, because the side panel loads before the
   first paint and a new module would load with it (docs/specs/startup-lazy-modules.md). The
   action of `w` is named `bookmarks_workspace` in `[keys]`, after the panel's other actions.)
4. The bookmarks panel: the shared mark helper, `space` and `V`, `Enter` and `t` with marks,
   `t` on a folder, and `w` (6, 7, 8).
5. The guide's section on working without tab groups (decision 20).

Each is complete by itself, so no `vimma.feature.*` flag is needed.
