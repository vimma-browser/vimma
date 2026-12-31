# Spec: tab-colors

Status: draft · Area: `packages/vimma-core/src/config/config.ts`, `config/routes.ts`, a new
`config/tab-colors.ts`, `ui/sidepanel.ts`, `ui/tabline.ts`, `ui/statusbar.ts`
(`WORKSPACE_COLOR_TOKENS`), `config/defaults.ts`; `src/browser/base/content/vimma/ui/tabline.mts`,
`ui/side-panel.mts`, `host/window-state.mts`, `config/ConfigHost.sys.mts`;
`src/browser/themes/shared/vimma/tabline.css`, `side-panel.css` · Upstream patches: none · ADR:
none

Issue: [#2811](https://github.com/vimma-browser/vimma/issues/2811)

Builds on the tab line of [tab-line](tab-line.md), the side panel of
[m3-workspaces](m3-workspaces.md), the per-site tables of [site-unbind](site-unbind.md) and
[tab-sleep](tab-sleep.md), the URL rules of [workspace-routing](workspace-routing.md) and the
theme tokens of [m5-core-config-and-theme](m5-core-config-and-theme.md) and
[m7-a11y](m7-a11y.md). Engine paths are relative to `engine/` and were checked against Firefox
162.0.2.

## Summary

A line in `config.toml` gives the tabs of a site a colour, so that the mail tab, the tracker tab
or the staging site stands out in the tab line and the side panel, and its number can be read at
a glance for `{N}gt` or `alt+N`. The colour is one of nine names that follow the theme, and the
site is named by its host or by a URL prefix. Nothing changes for a profile whose config names no
colour.

## Problem

- The tab line and the side panel are text only: a number and a name for each tab, with no
  favicons ([tab-line](tab-line.md), behaviour 5). With ten tabs whose names are cut to 14
  columns, finding one of them means reading every entry.
- A rename (`ctrl+b shift+t`) gives one tab a short fixed name, but it is set by hand on each
  tab and does not make the entry stand out among the others.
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

2. `[[tab_colors]]` tables colour tabs by a domain or by a URL prefix, for a part of a site and
   for pages without a host:

   ```toml
   [[tab_colors]]
   url = "https://github.com/vimma-browser/"   # a URL prefix
   color = "green"

   [[tab_colors]]
   domain = "*.corp.example"                    # subdomains only
   color = "orange"

   [[tab_colors]]
   url = "file:///home/me/notes/"
   color = "blue"
   ```

   `domain` and `url` are written and matched as in `[[routes]]`
   ([workspace-routing](workspace-routing.md), decision 1): `domain` matches `http:` and `https:`
   pages on label boundaries, with `*.` for subdomains only, and `url` is a prefix of the parsed
   URL that ends on a boundary (`/app` matches `/app/x` and `/app?q`, not `/apples`). A rule has
   exactly one of the two, and `color`.

3. The first `[[tab_colors]]` rule that matches, in file order, gives the tab its colour. When
   none matches, the `[sites]` table of behaviour 1 does. When neither does, the tab is drawn as
   today.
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
11. A change to `tab_color` or `[[tab_colors]]` in the file applies at the next read of the
    config, to the tabs already open.
12. The status bar, the tab search picker, the workspace picker and the page are unchanged.
13. A value that is not one of the names is an error on its line with the closest name:
    `unknown colour "rd" (did you mean "red"?)`. A hex value, `gray`, a `[[tab_colors]]` rule
    with both `domain` and `url`, with neither, or without `color`, and an unknown key are errors
    too, reported as the config's other errors are (`:config`), and the rest of the file still
    applies.
14. Colour is never the only sign of anything: a coloured tab keeps its number and name, the
    current tab keeps its block and bold, and a screen reader hears what it heard before.
15. `docs/config.md` and the generated `defaults.toml` list `tab_color` and `[[tab_colors]]`
    with an example.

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

`packages/vimma-core/src/config/tab-colors.ts` (new, pure) holds the rules and the lookup:
`validateTabColors` checks the `[[tab_colors]]` value, `resolveTabColors` turns it and the
`[sites]` tables into the form matching uses, and `tabColorFor(url, rules)` returns a colour name
or `null`. `ui/sidepanel.ts` adds `color` to each tab row, `ui/tabline.ts` copies it to the
entry, and the two browser modules set it as a `data-color` attribute that the stylesheets turn
into a text token.

1. **One colour for a tab, drawn as its text.** A rule names one colour, and the tab's number
   and name are drawn in it, because a text colour from `TEXT_TOKENS` is readable on every
   surface the entry can sit on, the current tab's block included, in every theme. Rejected: a
   background and a foreground colour for each rule, because any pair can be unreadable, the
   pair cannot follow a theme change from dark to light, and a coloured background competes
   with the block that marks the current tab. Rejected: a tinted background derived from the
   colour, because it adds a background under five kinds of text that the contrast check does
   not cover.
2. **Palette names, not hex values.** A colour is a name that maps to a theme token through
   `WORKSPACE_COLOR_TOKENS`, so that a coloured tab changes with the theme and stays readable,
   and so that a workspace and a tab given the same name show the same colour. Rejected: hex
   values, because a fixed value cannot be readable on both a dark and a light theme.
3. **`gray` is not a tab colour.** The nine other names are accepted, because `gray` draws in
   `--vimma-fg-dim`, which is what a number has without a rule and what a sleeping tab has, so
   it would mark nothing. `toolbar`, the alias of `gray`, is refused with it.
4. **The key is `tab_color`, and a rule's is `color`.** The spelling follows a workspace's
   `color` key, so that the file has one spelling of the word.
5. **A host rule lives in `[sites]`.** `tab_color` joins `insert`, `unbind` and `sleep`, because
   the table is where a user already writes what holds for one site, and its matching is
   already defined and tested. The most specific table stays the site's whole rule, so that
   `tab_color` reads as the other three keys do.
6. **Parts of a site take `[[tab_colors]]`, matched as `[[routes]]`.** `config/routes.ts` exports
   its domain and URL-prefix parsing and matching, and `tab-colors.ts` uses them, so that a
   `domain` or `url` written for a route means the same thing in a colour rule and the edge
   cases are tested once. The list wins over `[sites]`, because it is the more specific of the
   two: it is the only one that can tell two paths of one host apart.
7. **No regular expressions.** A rule is a host, a domain or a URL prefix, because a pattern
   from the file would run without a time limit on the thread that draws the window, on
   addresses that pages choose, and because a pattern tested against the whole address matches
   places its author did not mean (Research, "Matching an address"). The three forms cover
   colouring by site, by subdomain and by path.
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
    for.
11. **Hint labels and marks keep their colours.** `gb`'s labels, `♪`, `▪`, `tmp1` and the agent
    marks are drawn as today, because each of them carries a meaning of its own that a tab's
    colour must not hide.
12. **The same colour in every window and workspace.** A private window and the agent workspace
    colour their tabs by the same rules, because the rules are the user's own and read only the
    address the tab already shows in that window.
13. **No pref and no feature flag.** The feature is off for every profile whose `config.toml`
    names no colour, so `main` stays releasable between the two deliveries without a
    `vimma.feature.*` pref.

## Security and privacy

No new surface. The rules come from `config.toml`, which is the user's own file
(`docs/security/08-config-toml.md`), and they are read by the parent process only. The result is
a colour name from a fixed list, set as an attribute in Vimma's chrome: nothing reaches a page,
an agent, the control socket or the network, and no text from a page is drawn that was not drawn
before. Decision 7 keeps a page from stalling the window through its address.

## Tests

vitest, `packages/vimma-core/test/tab-colors.test.ts` (new):

- `tab_color in a [sites] table colours the host and its subdomains` (behaviour 1)
- `the most specific [sites] table decides, also when it has no tab_color` (1)
- `a [[tab_colors]] domain rule matches on label boundaries, and *. only subdomains` (2)
- `a [[tab_colors]] url rule is a prefix that ends on a boundary` (2)
- `a url rule colours a file: and an about: address` (2)
- `the first matching [[tab_colors]] rule wins, and the list wins over [sites]` (3)
- `no rule gives null` (3)
- `turquoise is cyan` (4)
- `every colour name maps to a token of TEXT_TOKENS` (4)

vitest, `packages/vimma-core/test/config.test.ts`:

- `tab_color takes the nine names and refuses gray, toolbar, a hex value and a number` (4, 13)
- `an unknown tab colour suggests the closest name` (13)
- `a [[tab_colors]] rule needs exactly one of domain and url, and color` (13)
- `an unknown key in a [[tab_colors]] rule is an error with a suggestion` (13)
- `a bad tab colour leaves the rest of the config applied` (13)

vitest, `packages/vimma-core/test/sidepanel.test.ts` and `tabline.test.ts`:

- `a row carries its tab's colour, and none without a rule` (6)
- `an entry carries its row's colour, current, asleep and labelled too` (5, 7, 8)
- `a coloured entry takes the same columns as an uncoloured one` (5)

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
- `a coloured entry's text for a screen reader is unchanged` (14)

e2e, `tests/e2e/scenarios/tab-colors.json` and `tab-colors-omarchy.json`: the tab line and the
side panel with three coloured tabs, one of them current and one asleep, in the built-in theme
and with the Omarchy theme (5, 6, 7).

`docs/config.md` and `defaults.toml` are generated, and the existing gen-docs check fails when
they are stale (15).

## Docs and changelog

- `docs/guide.md`: a paragraph and an example under "Tab line", a line under the side panel's
  tab list, `tab_color` in the `[sites]` section's list of keys, and a line in "Features at a
  glance".
- `docs/config.md` and `defaults.toml`: regenerated with `npm run gen-docs`.
- `CHANGELOG.md`, from the commit subjects: "a site's tabs can have a colour in the tab line and
  the side panel".

## Delivery

1. `tab_color` in `[sites]`: `tab-colors.ts` with the host lookup, the config key, the row and
   entry field, the stylesheets, the listener, the guide, and the tests of behaviours 1 and 3 to 15.
2. `[[tab_colors]]`: the list, its validation, the matchers exported from `routes.ts`, the guide
   and the tests of behaviour 2.

Each is user-visible alone and merges with its docs.

## Open questions

1. **How is a site named?**
   - (a) By host only: `tab_color` in `[sites."<host>"]` (behaviour 1). One key in a table users
     already have; it cannot tell two paths of one host apart.
   - (b) By a list only: `[[tab_colors]]` with `domain` or `url` (behaviour 2). One place for
     every rule, and paths and `file:` pages work; a plain per-site colour takes three lines
     in a second place beside the site's `[sites]` table.
   - (c) Both, the list first (behaviours 1 to 3, decisions 5 and 6).
   - Recommendation: (c), delivered in that order, because the common case is one line where the
     site's other settings are, and the list is there for the cases a host cannot express.
2. **Are regular expressions accepted?**
   - (a) No: host, domain and URL prefix only (decision 7).
   - (b) Yes, in a `[[tab_colors]]` rule as `regex`, tested against the host and path only, with
     a pattern of at most 200 characters and a config error for a pattern that does not compile.
     It covers shapes a prefix cannot (a path segment in the middle), but the length limit does
     not stop a slow pattern, and the address is the page's choice.
   - (c) Yes, tested against the whole address without limits. The most expressive, with the
     freeze and the wrong matches of Research, "Matching an address".
   - Recommendation: (a). Add (b) only when a real case is shown that a prefix cannot express.
3. **Which values does a colour take?**
   - (a) The nine palette names (decisions 2 and 3): the colour follows the theme and is always
     readable; no exact shade.
   - (b) The names, and hex values too: any shade, but a fixed value can be unreadable after a
     theme change, and Vimma would have to adjust it for contrast as it does a palette's, so the
     colour drawn is not the colour written.
   - Recommendation: (a). A user who wants another shade changes the palette's colour in
     `[theme.colors]`, which changes it everywhere at once.
4. **One colour, or a foreground and a background?**
   - (a) One colour (decision 1).
   - (b) `tab_fg` and `tab_bg`, either of which may be left out: the most visible mark, but pairs
     that cannot be checked for contrast, a background that competes with the current tab's
     block, and five kinds of text on it.
   - Recommendation: (a).
5. **How is the colour drawn?**
   - (a) The number and the name in the colour (behaviour 5).
   - (b) The number only: the smallest change, and the current tab's accent number would be the
     one thing replaced; one or two characters are easy to miss.
   - (c) A tinted background behind the entry: the strongest mark; needs a derived colour for
     each name and new contrast pairs.
   - (d) A coloured bar under or before the entry: keeps all text as it is; the tab line is one
     text row of the status bar's height, so the bar is a pixel or two.
   - Recommendation: (a), because it is visible at a glance and uses only colours whose contrast
     is already checked on every surface.
6. **Where does the colour show?**
   - (a) The tab line and the side panel's tab list (behaviours 5, 6 and 12).
   - (b) Those, and the rows of the tab search picker (`b`): the same tab looks the same in every
     list, but the picker's rows also hold closed tabs and matched-character highlights.
   - (c) Those, and the status bar's title of the current tab.
   - Recommendation: (a). The picker is found by typing, not by looking, and the status bar
     shows one tab, so a colour there helps nobody pick among tabs.
7. **What does a sleeping tab show?**
   - (a) Its colour on the number, a muted name (decision 10).
   - (b) Its full colour, as if awake: sleep is then told only to a screen reader.
   - (c) No colour while asleep: the entry looks as today, and the colour comes back when the
     tab wakes.
   - Recommendation: (a).
8. **Can a tab be coloured without the file?**
   - (a) No: `config.toml` only.
   - (b) A command, `:tabcolor red`, colours the current tab until it closes, as a rename names
     it, and `:tabcolor` alone clears it.
   - Recommendation: (a) in this spec, because a per-tab colour needs session state and a rule
     for which of the two wins; it can follow as its own spec if the rules prove too coarse.
