# Spec: tab-colors

Status: implemented · Area: `packages/vimma-core/src/config/config.ts`, `config/routes.ts`, a new
`config/tab-rules.ts`, `workspaces/tablabels.ts`, `ui/sidepanel.ts`, `ui/tabline.ts`,
`ui/picker.ts`, `ui/statusbar.ts` (`WORKSPACE_COLOR_TOKENS`), `config/defaults.ts`;
`src/browser/base/content/vimma/ui/tabline.mts`, `ui/side-panel.mts`, a new `ui/tab-colors.mts`,
`host/window-state.mts`, `config/ConfigHost.sys.mts`;
`src/browser/themes/shared/vimma/tabline.css`, `side-panel.css` ·
Upstream patches: none · ADR: none

Issues: [#2811](https://github.com/vimma-browser/vimma/issues/2811) (tab colours, sub-PRs 1 and 2),
[#2836](https://github.com/vimma-browser/vimma/issues/2836) (tab names from rules, sub-PR 3)

Builds on the tab line of [tab-line](tab-line.md), the side panel of
[m3-workspaces](m3-workspaces.md), the tab rename of [m2-picker-rename](m2-picker-rename.md), the
per-site tables of [site-unbind](site-unbind.md) and
[tab-sleep](tab-sleep.md), the URL rules of [workspace-routing](workspace-routing.md) and the
theme tokens of [m5-core-config-and-theme](m5-core-config-and-theme.md) and
[m7-a11y](m7-a11y.md). Engine paths are relative to `engine/` and were checked against Firefox
162.0.2.

## Summary

A line in `config.toml` gives the tabs of a site a colour, so that the mail tab, the tracker tab
or the staging site stands out in the tab line and the side panel, and its number can be read at
a glance for `{N}gt` or `alt+N`. The colour is one of nine names that follow the theme, and the
site is named by its host or by a URL prefix. The same rules can also name a site's tabs: a
fixed text before or after the page's title, or in its place, so that `[GH] Pull requests` or
`calendar` shows wherever the tab's name does, on every tab of the site and without a rename by
hand. Nothing changes for a profile whose config has no such line.

## Problem

- The tab line and the side panel are text only: a number and a name for each tab, with no
  favicons ([tab-line](tab-line.md), behaviour 5). With ten tabs whose names are cut to 14
  columns, finding one of them means reading every entry.
- A rename (`ctrl+b shift+t`) gives one tab a short fixed name, but it is set by hand on each
  tab, is not there on the next tab of the same site, and does not make the entry stand out among
  the others.
- Many pages have a short or shared title (`Home`, `Inbox`, `Pull requests`), so several tabs
  read the same, and a title that starts with a count or ends with the site's name loses its
  telling part when it is cut to `tabline_width` columns. Nothing in `config.toml` changes a
  tab's name by its address: `[sites]` has `insert`, `unbind` and `sleep`, and `[[routes]]`
  chooses a workspace.
- A workspace has a colour, but every tab of the workspace shares it, and it is drawn only on
  the workspace's name. There is no way to mark the tabs of one site.

## Behaviour

1. `tab_color` in a `[sites."<host>"]` table of `config.toml` colours every tab that shows a
   page of that host:

   ```toml
   [sites."mail.example.com"]
   tab_color = "red"
   ```

   The host matches as the table's other keys do: the host and its subdomains, on label
   boundaries, and the most specific table that matches is the site's whole rule, so a
   `[sites."gist.github.com"]` table without `tab_color` leaves gist's tabs uncoloured whatever
   `[sites."github.com"]` says.

2. `[[tab_rules]]` tables colour tabs by a domain or by a URL prefix, for a part of a site and
   for pages without a host:

   ```toml
   [[tab_rules]]
   url = "https://github.com/vimma-browser/"   # a URL prefix
   color = "green"

   [[tab_rules]]
   domain = "*.corp.example"                    # subdomains only
   color = "orange"

   [[tab_rules]]
   url = "file:///home/me/notes/"
   color = "blue"
   ```

   `domain` and `url` are written and matched as in `[[routes]]`
   ([workspace-routing](workspace-routing.md), decision 1): `domain` matches `http:` and `https:`
   pages on label boundaries, with `*.` for subdomains only, and `url` is a prefix of the parsed
   URL that ends on a boundary (`/app` matches `/app/x` and `/app?q`, not `/apples`). A rule has
   exactly one of the two, and at least one of `color` and the name keys of behaviour 16.

3. The first `[[tab_rules]]` rule that matches, in file order, and has `color` gives the tab its
   colour. When none does, the `[sites]` table of behaviour 1 does. When neither does, the tab is
   drawn as today.
4. A colour is one of nine names: `yellow`, `orange`, `red`, `pink`, `purple`, `violet`, `blue`,
   `cyan`, `green`, and `turquoise` as another name for `cyan`. They are the names a workspace's
   `color` takes, without `gray`. Each name draws in the theme's colour of that name, so a
   coloured tab follows a theme change at once, in the built-in themes, with
   `[theme] source = "omarchy"` and with `[theme.colors]`.
5. In the tab line, a coloured tab's number and name are drawn in its colour. The current tab
   keeps its solid block and bold text, with its number and name in the tab's colour on the
   block. The marks keep their own colours: `♪`, `▪`, a temporary tab's `tmp1`, the agent marks.
6. In the side panel's tab list, a coloured tab's number and title are drawn in its colour, on
   the highlighted row too. The marks of a marked row, and the rows of other panels (bookmarks,
   workspaces), are unchanged.
7. A sleeping tab ([tab-sleep](tab-sleep.md), behaviour 14) keeps its colour on its number, and
   its name stays muted, so both facts can be read from the entry.
8. While `gb` shows its labels, each label keeps the hint colours and the number and name
   beside it keep the tab's colour.
9. The colour follows the page the tab shows. A tab that navigates to a page of another site
   takes that site's colour, or none, when the new address is committed. A sleeping tab and a
   tab restored at startup are coloured by the address they will load, before they load it.
10. The colour is the same in every window, in a private window and in the agent workspace,
    since it depends only on the address and on `config.toml`.
11. A change to `tab_color` or `[[tab_rules]]` in the file applies at the next read of the
    config, to the tabs already open.
12. A tab's colour shows nowhere else: the status bar, the tab search picker, the workspace
    picker and the page are drawn without it.
13. A value that is not one of the names is reported on its line with the closest name:
    `unknown colour "rd" (did you mean "red"?)`. A hex value, `gray`, a `[[tab_rules]]` rule
    with both `domain` and `url`, with neither, or with none of `color`, `prefix`, `suffix` and
    `label`, and an unknown key are reported too, as warnings that `:config` lists: the value
    or rule is left out and the rest of the file still applies.
14. Colour is never the only sign of anything: a coloured tab keeps its number and name, the
    current tab keeps its block and bold, and a screen reader hears the tab's name as it is
    shown, without the colour.
15. `docs/config.md` and the generated `defaults.toml` list `tab_color` and `[[tab_rules]]`
    with an example.

### Names

16. A `[[tab_rules]]` rule may name the tabs it matches, with or without `color`:

    ```toml
    [[tab_rules]]
    domain = "github.com"
    prefix = "[GH] "              # "[GH] Pull requests"

    [[tab_rules]]
    domain = "mail.example.com"
    suffix = " · mail"            # "Inbox (3) · mail"
    color = "red"

    [[tab_rules]]
    url = "https://calendar.example.com/"
    label = "calendar"            # in place of the page's title
    ```

    `prefix` is put before the page's title and `suffix` after it; a rule may have both. `label`
    replaces the title, and a rule with `label` must not have `prefix` or `suffix`. Each is fixed
    text: it has no placeholders, and `{` and `}` in it are drawn as written.

17. The name a tab shows is, in this order: its rename (`ctrl+b shift+t`, `:tabrename`); the name
    its rule makes; the page's title; the address. A rule's `prefix` and `suffix` are put around
    the page's title, or around the address while the page has no title. A rename is shown as it
    was typed, without the rule's text, and clearing the rename brings the rule's name back.
18. The first `[[tab_rules]]` rule that matches, in file order, and has `prefix`, `suffix` or
    `label` names the tab. The colour and the name are looked up separately, so a tab may take its
    name from one rule and its colour from a later one, or from its `[sites]` table. `[sites]`
    tables have no name keys.
19. The rule's name shows wherever the tab's name does: the tab line (cut to `tabline_width`, as
    any name), the side panel's tab list, the status bar's title and the open tabs of tab search
    (`ctrl+b g`), which also finds the tab by the text its rule adds. A recently
    closed tab's row shows the page's title, as it does for a tab that had a rename.
    (Since changed: the list `Tab` shows after `:tab ` is one of these places too. It lists each
    tab by number with its name, a rename bare, and typing finds a tab by that name or by the
    page's title that a `label` or a rename hides, as tab search does, because the same tab should
    read the same in every list that picks it.)
20. The name follows the page. A tab that navigates, also within one document
    (`history.pushState`), takes the name of the rule that matches the new address, or none, when
    the address is committed. When the page changes its title, a `prefix` and a `suffix` stay
    around the new title and a `label` stays as it is. A sleeping tab and a tab restored at
    startup are named by the address they will load. A change to the rules in the file applies at
    the next read of the config, to the tabs already open.
21. A rule's text is cleaned as a rename is: control characters, invisible characters and the
    characters that change the direction of text are removed, and a run of spaces becomes one
    space. The space at the end of a `prefix` and at the start of a `suffix` is kept. The name
    that results is cut at 100 characters (grapheme clusters), the limit of a rename.
22. A rule names the tab only in Vimma's own lists. The page's `document.title`, the address,
    the address the status bar shows, history, bookmarks, the saved session, and the `title` and
    `url` that the control socket and the agent tools report are unchanged.
23. A `label`, `prefix` or `suffix` that is not a string, that is empty after the cleaning of
    behaviour 21, or that is longer than 100 characters is an error on its line, as is a rule
    with `label` and either of the other two. The errors are reported as those of behaviour 13,
    and the rest of the file still applies.
24. The names are the same in every window, in a private window and in the agent workspace, as
    the colours are (behaviour 10). A screen reader hears the name that is shown.

## Research

### What Vimma draws for a tab

- The tab line's entries come from the side panel's rows: `packages/vimma-core/src/ui/tabline.ts`
  `tabLineEntries` maps each row (`tabId`, `number`, `display`, `active`, `playing`, `asleep`,
  `temporary`) to a `TabLineEntry`, so a field added to the row in `ui/sidepanel.ts` reaches both
  surfaces from one place.
- `src/browser/base/content/vimma/ui/tabline.mts` draws an entry as a `.vimma-tabline-tab` span
  holding a `.vimma-tabline-number` and a `.vimma-tabline-name`.
  `src/browser/themes/shared/vimma/tabline.css` gives the number `--vimma-fg-dim`, the current
  tab `--vimma-selection` as its background with `--vimma-fg-bright` bold text and its number in
  `--vimma-text-accent`, and a sleeping tab that is not current `--vimma-fg-dim` for all its
  text.
- The host gives the panel each tab's title, address (`browser.currentURI.spec`), rename and
  state through `info` in `host/window-state.mts`, so the address is already at hand where the
  rows are built.
- The line redraws on tab events (`TAB_EVENTS` in `ui/tabline.mts`: `TabSelect`,
  `TabAttrModified` and others) and on the host's state changes. It has no listener for a
  background tab's address; the status bar listens only for the selected tab's
  (`ui/statusbar.mts`, `onLocationChange`). A page whose title does not change when its address
  does would therefore keep a stale colour without a listener of its own.

### A tab's name

- Every list takes a tab's name from one function: `displayLabel`
  (`packages/vimma-core/src/workspaces/tablabels.ts`) returns the rename, else the page's title
  when it is not blank, else the address, else `New Tab`. The side panel's rows
  (`ui/sidepanel.ts`), and through them the tab line, the pickers' items (`ui/picker.ts`) and the
  status bar's `title` segment (`ui/statusbar.ts`) call it. A recently closed tab's item
  (`ui/tabsearch.ts` `closedTabItem`) passes no rename.
- A rename is cleaned by `normalizeTabLabel` in the same module: format characters (bidi
  overrides and isolates, zero-width characters) are removed except inside an emoji sequence,
  control characters and runs of whitespace become one space, the text is trimmed, and it is cut
  at `MAX_TAB_LABEL`, 100 grapheme clusters.
- The status bar draws the address in a segment of its own, and with the toolbar hidden that
  segment is the origin indicator; the `title` segment is separate, and is left out while the
  tab line shows the tab (`ui/statusbar.ts`).
- The control socket reports a tab's `title` from Firefox's own `tab.label`
  (`src/browser/base/content/vimma/ctl/VimmaControl.sys.mts`), not from `displayLabel`, so a
  rename does not reach it today.
- `onLocationChange` is also called for a change within one document, with
  `LOCATION_CHANGE_SAME_DOCUMENT` among its flags (`uriloader/base/nsIWebProgressListener.idl`),
  so the listener of decision 8 sees a `history.pushState`.

### Colours that follow the theme

- A workspace's `color` is one of Firefox's ten container colour names
  (`packages/vimma-core/src/config/config.ts` `CONTAINER_COLORS`, with the aliases `turquoise`
  and `toolbar`). `ui/statusbar.ts` `WORKSPACE_COLOR_TOKENS` maps each name to a theme text
  token: `red` to `--vimma-text-red`, `pink` to `--vimma-text-bright-magenta`, `gray` to
  `--vimma-fg-dim`, and so on.
- Every `--vimma-text-*` token is one of `TEXT_TOKENS` (`config/theme.ts`): its value is the
  palette's colour moved toward black or white just far enough to reach a contrast of 4.5:1 on
  each of `SURFACE_TOKENS`, which are `--vimma-bg`, `--vimma-bg-dark`, `--vimma-statusbar-bg` and
  `--vimma-selection`. Text in such a token is therefore readable on the tab line, on the side
  panel and on the current tab's block in every theme, and `packages/vimma-core/test/a11y.test.ts`
  checks it.
- A background colour has no such guarantee. `CONTRAST_PAIRS` in `config/theme.ts` lists the
  text and background pairs that are checked, and a tab drawn on a colour of the user's choice
  would add a pair for every colour and every text colour that can sit on it (the number, the
  name, the marks, the muted text of a sleeping tab, the hint label).
- `gray` maps to `--vimma-fg-dim`, the colour a tab's number has already and the colour of a
  sleeping tab.

### Matching an address

- A `[sites."<host>"]` table is found by `matchSiteRule` (`packages/vimma-core/src/keys/editable.ts`):
  the host or any subdomain on label boundaries, IP literals exactly, the longest match wins.
  The table is the site's whole rule, as `docs/guide.md` says of `insert` and `unbind`, and as
  `sleep` is read (`workspaces/tabsleep.ts`). Its keys are `SITE_KEYS` in `config/config.ts`:
  `insert`, `unbind`, `sleep`.
- `[[routes]]` rules are parsed and matched in `config/routes.ts`: `parseDomain` and `domainHit`
  for `domain`, `parseUrlPrefix` and `urlHit` for `url`. Both compare parts of the parsed URL
  and never search its text.
- [workspace-routing](workspace-routing.md) lists regex rules as out of scope, and its research
  records what goes wrong when a rule is tested against the whole URL string: a rule meant for
  `github.com` also matches `https://evil.example/?github.com`.
- A regular expression from the config would run in the parent process, on the thread that
  draws the window, once for each rule on each address. JavaScript's `RegExp` backtracks, has no
  time limit and cannot be interrupted, so a pattern such as `(a+)+$` freezes every window on an
  address made to defeat it, and an address is chosen by the page, not by the user.

### Firefox

- Firefox colours a tab by its container only: a line on the tab in the container's colour
  (`browser/themes/shared/tabbrowser/tabs.css:1204`, `.tab-context-line`, coloured from the
  classes of `browser/components/contextualidentity/content/usercontext.css`). Vimma hides the
  tab strip ([m0-tabstrip-hidden](m0-tabstrip-hidden.md)) and shows the container as the
  workspace. No pref or setting that colours a tab by its address was found in
  `browser/components/tabbrowser/`.
- `gBrowser.addTabsProgressListener` (`browser/components/tabbrowser/Tabbrowser.sys.mjs:7783`)
  reports `onLocationChange` for every tab of a window, selected or not.
- A sleeping tab's browser answers `currentURI` from the session's saved address without
  loading the page (`Tabbrowser.sys.mjs:3278`), so the address of a tab that has not loaded is
  known.

## Design

`packages/vimma-core/src/config/tab-rules.ts` (new, pure) holds the rules and the lookup:
`validateTabRules` checks the `[[tab_rules]]` value, `resolveTabRules` turns it and the
`[sites]` tables into the form matching uses, `tabColorFor(url, rules)` returns a colour name
or `null`, and `tabNameFor(url, rules)` returns the rule that names the tab or `null`.
`ui/sidepanel.ts` adds `color` to each tab row, `ui/tabline.ts` copies it to the entry, and the
two browser modules set it as a `data-color` attribute that the stylesheets turn into a text
token. `src/browser/base/content/vimma/ui/tab-colors.mts` holds the rules ConfigHost applies,
each tab's colour with the address it was looked up for, and the listener of decision 8, which
`host/window-state.mts` starts for each window. A `tab_color` that is not a name is a warning
that `:config` lists at its line and the key is left out, because that is how a config problem
is reported while the rest of the file still applies (behaviour 13). `displayLabel` in
`workspaces/tablabels.ts` takes the naming rule beside the rename, the title and the address.

1. **One colour for a tab, drawn as its text.** A rule names one colour, and the tab's number
   and name are drawn in it, because a text colour from `TEXT_TOKENS` is readable on every
   surface the entry can sit on, the current tab's block included, in every theme. Rejected: a
   background and a foreground colour for each rule, because any pair can be unreadable, the
   pair cannot follow a theme change from dark to light, and a coloured background competes
   with the block that marks the current tab. Rejected: a tinted background derived from the
   colour, because it adds a background under five kinds of text that the contrast check does
   not cover. Rejected: the number alone in the colour, because one or two characters are easy
   to miss. Rejected: a coloured bar under or before the entry, because the tab line is one text
   row of the status bar's height and the bar would be a pixel or two.
2. **Palette names, not hex values.** A colour is a name that maps to a theme token through
   `WORKSPACE_COLOR_TOKENS`, so that a coloured tab changes with the theme and stays readable,
   and so that a workspace and a tab given the same name show the same colour. Rejected: hex
   values, because a fixed value cannot be readable on both a dark and a light theme, and Vimma
   would have to adjust it for contrast, so the colour drawn would not be the colour written. A
   user who wants another shade changes the palette's colour in `[theme.colors]`, which changes
   it everywhere at once.
3. **`gray` is not a tab colour.** The nine other names are accepted, because `gray` draws in
   `--vimma-fg-dim`, which is what a number has without a rule and what a sleeping tab has, so
   it would mark nothing. `toolbar`, the alias of `gray`, is refused with it.
4. **The key is `tab_color`, and a rule's is `color`.** The spelling follows a workspace's
   `color` key, so that the file has one spelling of the word.
5. **A host rule lives in `[sites]`.** `tab_color` joins `insert`, `unbind` and `sleep`, because
   the table is where a user already writes what holds for one site, and its matching is
   already defined and tested. The most specific table stays the site's whole rule, so that
   `tab_color` reads as the other three keys do.
6. **Parts of a site take `[[tab_rules]]`, matched as `[[routes]]`.** `config/routes.ts` exports
   its domain and URL-prefix parsing and matching, and `tab-rules.ts` uses them, so that a
   `domain` or `url` written for a route means the same thing in a colour rule and the edge
   cases are tested once. The list wins over `[sites]`, because it is the more specific of the
   two: it is the only one that can tell two paths of one host apart. Both forms exist, because
   the common case is one line where the site's other settings are, and the list covers what a
   host cannot express. Rejected: the list alone, because a plain colour for a site would take
   three lines in a second place beside the site's `[sites]` table.
7. **No regular expressions.** A rule is a host, a domain or a URL prefix, because a pattern
   from the file would run without a time limit on the thread that draws the window, on
   addresses that pages choose, and because a pattern tested against the whole address matches
   places its author did not mean (Research, "Matching an address"). The three forms cover
   colouring by site, by subdomain and by path. Rejected: a `regex` key tested against the host
   and path only, with a pattern of at most 200 characters, because a length limit does not stop
   a slow pattern; it can be added when a case is shown that a prefix cannot express.
8. **The colour is computed when the address changes, not when the line is drawn.** The host
   keeps each tab's colour beside its address and looks it up again only when
   `onLocationChange` reports a new address for that tab, or when the config is read, so that a
   redraw costs nothing more than today and the work is one lookup for each navigation. The
   listener is `gBrowser.addTabsProgressListener`, since a background tab's address change must
   recolour it and no tab event is certain to follow.
9. **The address is the tab's committed address.** The lookup takes `browser.currentURI.spec`,
   so that a tab is coloured by the page it shows and not by a link that is still loading, and
   so that a sleeping tab is coloured without being woken.
10. **A sleeping tab keeps the colour on its number only.** Its name stays in the muted colour,
    because the muted name is the visible sign that the tab is asleep, and tabs sleep after two
    hours by default, so a rule that lost its colour then would fail for the tab it was written
    for. Rejected: the full colour as if awake, because sleep would then be told only to a
    screen reader.
11. **Hint labels and marks keep their colours.** `gb`'s labels, `♪`, `▪`, `tmp1` and the agent
    marks are drawn as today, because each of them carries a meaning of its own that a tab's
    colour must not hide.
12. **The same colour in every window and workspace.** A private window and the agent workspace
    colour their tabs by the same rules, because the rules are the user's own and read only the
    address the tab already shows in that window.
13. **No pref and no feature flag.** The feature is off for every profile whose `config.toml`
    has no `tab_color` and no `[[tab_rules]]`, so `main` stays releasable between the three
    deliveries without a `vimma.feature.*` pref.
14. **The colour shows in the tab line and the side panel only.** Those are the two lists a user
    scans by eye to pick a tab, so the colour helps there. The tab search picker is left alone,
    because a tab is found in it by typing and its rows also hold closed tabs and the highlights
    of matched characters; the status bar is left alone, because it shows one tab, and a colour
    there helps nobody choose among tabs.
15. **Colours come from `config.toml` only.** No command colours a single tab, because a colour
    kept for one tab needs session state and a rule for which of the two wins. A command such as
    `:tabcolor` can follow as its own spec if the rules prove too coarse.
16. **One list holds a site's colour and its name.** The list is `[[tab_rules]]`, and a rule
    carries `color`, `prefix`, `suffix` and `label` in any allowed combination, because both say
    how the tabs of some addresses look, so the address is written once and there is one file
    order to reason about. Rejected: a second list for names, because a site with a colour and a
    name would appear in both, matched twice, with two orders that can disagree. The list is not
    called `[[tab_colors]]`, so that its name stays true of a rule without a colour.
17. **One matcher for the list: `domain` or `url`, as `[[routes]]`.** A naming rule is matched
    exactly as a colour rule, so that the list has one pattern language, already defined and
    tested for routes. Rejected: a `match` key with `*` wildcards inside the host and path,
    because it is a second pattern language in one list, and a wildcard in the middle of a path
    belongs with the question of patterns that decision 7 leaves for a shown need.
18. **A name is fixed text: a prefix, a suffix or a replacement.** A rule has no placeholders
    (`{title}`, `{host}`, a captured part of the address) and no script, because a placeholder
    needs a pattern to capture from and an escaping rule for text that contains braces, and a
    script would be the user's code run in the parent process for each tab at each navigation.
    The three keys cover a site tag, a role tag and a short fixed name. Templates can follow as
    their own spec once the fixed forms are in use.
19. **The colour and the name are each taken from the first rule that sets them.** The two are
    looked up separately, so that adding a prefix for a whole site does not remove the colour a
    later or a `[sites]` rule gives one of its paths, and a rule written for a colour does not
    hide a name. Rejected: the first matching rule as the tab's whole rule, because every
    specific rule would then have to repeat the general rule's keys. `prefix`, `suffix` and
    `label` count as one property, so that a name is always one rule's and never a mix of two.
20. **The rule's name sits between the rename and the page's title, in `displayLabel`.** Every
    list already takes the name from that one function, so the rule's name reaches the tab line,
    the side panel, the status bar and tab search from one change, and search matches what is
    shown. A rename wins and is shown bare, because it is the user's explicit choice for that
    one tab, and a prefix around it would change a name the user typed in full.
21. **Names are list rules only; `[sites]` takes `tab_color` alone.** A `domain` rule names a
    host in the same three lines, so three more keys in `[sites]` would give a second place with
    another precedence (the most specific table as the site's whole rule) for the same result.
    `tab_color` stays in `[sites]` because a colour for a host is the one-line common case
    (decision 6).
22. **A rule's text is cleaned and limited as a rename is.** `normalizeTabLabel`'s rules apply to
    `prefix`, `suffix` and `label`, so that text pasted into the file cannot be invisible or
    reorder the entries beside it, and the joined name keeps the 100-character limit, so that
    every list's width rules hold as for a rename. The one difference is the space at the end of
    a `prefix` and at the start of a `suffix`, which is kept, because it is what separates the
    tag from the title.
23. **A name is display only.** The rule changes what `displayLabel` returns and nothing else:
    the page, the address, the status bar's address segment, history, bookmarks, the session and
    the control socket's `title` keep the page's own data, because the address segment is the
    origin indicator and must not depend on a naming rule, and because an agent or a script that
    reads a tab's title must get what the page set, whatever the user's display rules are.
24. **A recently closed tab's row keeps the page's title.** The row is a record of what was
    closed and shows no rename today, so the rule's name is left out in the same way, and
    reopening the tab names it again by its address.
25. **The name is computed with the colour, when the address changes.** The host keeps the
    matching naming rule beside the tab's colour (decision 8) and `displayLabel` joins it with
    the current title at each draw, so that a title change costs no lookup and a `prefix` stays
    on the new title.

## Security and privacy

No new surface. The rules come from `config.toml`, which is the user's own file
(`docs/security/08-config-toml.md`), and they are read by the parent process only. The result is
a colour name from a fixed list, set as an attribute in Vimma's chrome: nothing reaches a page,
an agent, the control socket or the network, and no text from a page is drawn that was not drawn
before. Decision 7 keeps a page from stalling the window through its address.

A naming rule adds text that the user wrote in their own file, drawn only where a tab's name is
drawn already, and cleaned as a rename is (decision 22). It cannot change the address the status
bar shows, which is the origin indicator while the toolbar is hidden (decision 23), and a page
cannot set or read it. The page's title is still drawn, as today, with the rule's text around
it; a `label` shows less of the page's text than today, not more.

## Tests

vitest, `packages/vimma-core/test/tab-rules.test.ts` (new):

- `tab_color in a [sites] table colours the host and its subdomains` (behaviour 1)
- `the most specific [sites] table decides, also when it has no tab_color` (1)
- `a [[tab_rules]] domain rule matches on label boundaries, and *. only subdomains` (2)
- `a [[tab_rules]] url rule is a prefix that ends on a boundary` (2)
- `a url rule colours a file: and an about: address` (2)
- `the first matching [[tab_rules]] rule wins, and the list wins over [sites]` (3)
- `no rule gives null` (3)
- `turquoise is cyan` (4)
- `every colour name maps to a token of TEXT_TOKENS` (4)

vitest, `packages/vimma-core/test/config.test.ts`:

- `tab_color takes the nine names and refuses gray, toolbar, a hex value and a number` (4, 13)
- `an unknown tab colour suggests the closest name` (13)
- `a [[tab_rules]] rule needs exactly one of domain and url, and a key to set` (13)
- `an unknown key in a [[tab_rules]] rule is a warning with a suggestion` (13)
- `a bad tab colour leaves the rest of the config applied` (13)

vitest, `packages/vimma-core/test/sidepanel.test.ts` and `tabline.test.ts`:

- `a row carries its tab's colour, and none without a rule` (6)
- `an entry carries its row's colour, current, asleep and labelled too` (5, 7, 8)
- `a coloured entry takes the same columns as an uncoloured one` (5)

vitest, `packages/vimma-core/test/tab-rules-names.test.ts`, for the names:

- `a rule's prefix and suffix go around the title, and a label replaces it` (16, 17)
- `a prefix goes around the address while the page has no title` (17)
- `a rename wins over a rule and is shown without its text` (17)
- `the name comes from the first matching rule that has a name key` (18)
- `the colour and the name can come from different rules` (18)
- `a rule's text is cleaned as a rename, and a prefix keeps its last space` (21)
- `the joined name is cut at 100 grapheme clusters` (21)
- `a rule with label and prefix, an empty label and a rule with nothing to set are errors` (13, 23)
- `braces in a rule's text are drawn as written` (16)

vitest, `packages/vimma-core/test/tab-rules-names.test.ts`, for the lists:

- `a row, a picker item and the status bar's title carry the rule's name` (19)
- `tab search finds a tab by its rule's text, and by the page's title under a label` (19)
- `a closed tab's item keeps the page's title` (19)
- `the status bar's address segment is the same with and without a naming rule` (22)

vitest, `tools/test/chrome-css.test.ts` (the existing check that the chrome CSS draws text only
in `TEXT_TOKENS`) covers the new rules of `tabline.css` and `side-panel.css` (4, 14).

mochitest, `tests/browser/browser_vimma_tab_colors.ts` (new):

- `a tab of a coloured site has its colour in the tab line and the side panel` (5, 6)
- `the current tab keeps its block and bold, with the colour on its text` (5)
- `a background tab that navigates to another site changes colour` (9)
- `a sleeping tab keeps the colour on its number and a muted name` (7, 9)
- `gb's labels keep the hint colours beside a coloured entry` (8)
- `a config change recolours the open tabs` (11)
- `a private window colours its tabs by the same rules` (10)
- `the status bar and the tab search rows carry no tab colour` (12)
- `a coloured entry's text for a screen reader is its name without the colour` (14)

mochitest, `tests/browser/browser_vimma_tab_rules_names.ts` (new):

- `a tab of a named site shows its rule's name in every list` (16, 19)
- `a pushState to another path changes the name and a title keeps the prefix` (20)
- `a rename hides the rule's name and clearing it brings the name back` (17)
- `a sleeping tab is named by its address` (20)
- `a config change renames the open tabs` (20)
- `document.title and the control socket's title are the page's own` (22)
- `a private window names its tabs by the same rules` (24)

No committed e2e scenario: the committed scenarios already fill the e2e job's time budget
(`tools/e2e/test/runner.test.ts`, "fits every committed scenario at the slowest measured CI
pace"), so the tab line and the side panel with three coloured tabs, one current and one asleep,
in the built-in theme and with an Omarchy theme (5, 6, 7), are checked with throwaway scenarios
when a change touches them, and the mochitest compares each entry's computed colour with its
token's.

`docs/config.md` and `defaults.toml` are generated, and the existing gen-docs check fails when
they are stale (15).

## Docs and changelog

- `docs/guide.md`: a paragraph and an example under "Tab line", a line under the side panel's
  tab list, `tab_color` in the `[sites]` section's list of keys, and a line in "Features at a
  glance".
- `docs/config.md` and `defaults.toml`: regenerated with `npm run gen-docs`.
- `docs/guide.md`, with sub-PR 3: a paragraph and an example of `prefix`, `suffix` and `label`
  beside the rename's description, saying that a rename wins.
- `CHANGELOG.md`, from the commit subjects: "a site's tabs can have a colour in the tab line and
  the side panel", "tab rules colour tabs by domain or URL prefix" and "tab rules name a site's
  tabs with a prefix, a suffix or a fixed name".

## Delivery

1. `tab_color` in `[sites]`: `tab-rules.ts` with the host lookup, the config key, the row and
   entry field, the stylesheets, the listener, the guide, and the tests of behaviours 1 and 3 to 15.
2. `[[tab_rules]]` with `color`: the list, its validation, the matchers exported from
   `routes.ts`, the guide and the tests of behaviour 2. It completes #2811.
3. Names: `prefix`, `suffix` and `label` in `[[tab_rules]]`, `tabNameFor`, the rule in
   `displayLabel`, the guide and the tests of behaviours 16 to 24, and the status change to
   `implemented`. It completes #2836.

Each is user-visible alone and merges with its docs. Sub-PRs 1 and 3 both change
`host/window-state.mts` and the rows of `ui/sidepanel.ts`, so they run one after the other.

## Open questions

None.
