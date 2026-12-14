# Spec: drop

Status: draft · Area: `packages/vimma-core/src/` (`ui/drop.ts` new, `keys/actions.ts`,
`keys/cmdline.ts`); `src/browser/base/content/vimma/host/` (`drop-ops.mts` new, `runners.mts`,
`bookmark-actions.mts` for the bookmark step); `docs/guide.md`, the generated bindings docs ·
Upstream patches: none · ADR: none. No new dependency.

Issue: [#2272](https://github.com/vimma-browser/vimma/issues/2272)

Builds on [tab-search](tab-search.md) (the tabs it looks through and how it goes to one),
[bookmark-open](bookmark-open.md) (a bookmark by its exact title),
[workspace-routing](workspace-routing.md) (decision 9: what `[[routes]]` apply to),
[private-workspace](private-workspace.md) and [vimma-mcp](vimma-mcp.md) (the agent workspace), and
[mcp-drive](mcp-drive.md) (D9: the actions `vimma_keys` runs). Vimma paths were checked on `main`
at 1226d72a and are under `src/browser/base/content/vimma/` unless they start with `packages/`,
`docs/` or `tests/`. Engine paths are relative to `engine/` and were read in Firefox 162.0, the
version `main` builds (`surfer.json`).

## Summary

`:drop <url>` goes to the tab that already shows a site, or opens the site in a new tab when no
tab shows it. Bound to a key in `config.toml`, it makes a site a fixed destination: one key always
lands on the calendar, the mail or the issue tracker, wherever its tab is, without a second copy
of the page. The address may hold `*` to match part of a host or a path, and, as a second step,
the command takes a bookmark's title in place of an address.

## Problem

A site used all day lives in one tab among many, in some workspace of some window. Reaching it
takes tab search (`ctrl+b g`, a few letters, `Enter`), which is a search to read and confirm each
time, not a key. The other route, a key bound to `:tabnew calendar.google.com` or to
`:bookmarktab`, opens another copy on every press, so the tab count grows and the page's state
(a half-written mail, a scrolled list) is in the copy left behind.

Firefox has the behaviour for a few of its own pages (about:addons, an add-on's options) but
offers no command for it, and what it has compares whole URLs (Research), so a calendar tab on
`/calendar/u/0/r/week` is not found by `calendar.google.com`.

## Behaviour

1. `:drop <pattern>` with a tab that matches the pattern goes to that tab: its window comes to
   the front if it is another window, its workspace becomes the active one if it is another
   workspace, and the tab is selected. The tab is not reloaded and does not navigate; a sleeping
   tab loads as it does when selected in any other way.
2. With no matching tab, and a pattern without `*`, the pattern is opened as a URL in a new tab
   of the window the command ran in, in front, as `:tabnew <url>` opens it.
3. A pattern without `*` matches a tab whose address has the same host and whose path starts
   with the pattern's path. The scheme (`http`, `https`) and a leading `www.` are ignored on both
   sides. So `calendar.google.com` matches `https://calendar.google.com/calendar/u/0/r/week`,
   `github.com/vimma-browser` matches `https://github.com/vimma-browser/vimma/pulls` and does
   not match `https://github.com/vimma-browser-fork`, and `google.com` does not match
   `calendar.google.com`.
4. `*` in a pattern stands for one or more characters other than `/`, `?` and `#`:
   `*.google.com` matches every subdomain of `google.com` (not `google.com` itself), and
   `facebook.com/*/messages` matches `https://www.facebook.com/groups/messages/t/1`.
5. The tabs looked through are the open tabs of every workspace of every normal window, except
   the agent workspace's. Run in a window of the private workspace, the command looks through the
   private workspace's tabs only, and opens there. A normal window's `:drop` never goes to a
   private tab.
6. When several tabs match, a tab in the window the command ran in wins over a tab in another
   window, and among those the most recently used tab wins. When the selected tab is itself a
   match, nothing happens.
7. `javascript:` and `data:` URLs are refused with the message `:open` and `:tabnew` show for
   them, and nothing opens.
8. A pattern with `*` that no tab matches opens nothing and says
   `drop: no tab matches "<pattern>"`.
9. Bookmarks (second delivery step). Text that is not a URL is taken as a bookmark's title. When
   exactly one bookmark has that title, ignoring case and outer spaces, the command behaves as
   if the bookmark's URL had been typed. When several bookmarks share the title, the bookmark
   picker opens with the title as its query, and `Enter` there does the same with the chosen
   bookmark. A bookmarklet is refused: `drop: a bookmarklet has no tab: :bookmarkopen runs it`.
10. Text that is neither a URL nor a bookmark's exact title says
    `drop: "<text>" is not a URL or a bookmark's title`. It is never sent to a search engine.
11. The action is `drop_tab` (id `tab.drop`) and has no default key. A key is bound to a
    destination with a `:` binding in `config.toml`, for example
    `"<leader>c" = ":drop calendar.google.com"`, and quoting works as for every command
    (`":drop 'Team calendar'"`). `:drop` without text says what the command line says for every
    command that needs an argument.
12. `:tabsearch`, `:ts`, `:b` and `ctrl+b g` are unchanged.

## Research

### Firefox's `switchToTabHavingURI`

`URILoadingHelper.switchToTabHavingURI(window, aURI, aOpenNew, aOpenParams, aUserContextId,
aSplitView)` (`browser/modules/URILoadingHelper.sys.mjs:989-1155`) is Firefox's "go to the tab
showing this URL, or open it". Vimma already calls it once, for an add-on's options page
(`host/addon-ops.mts:526`). What it does, and why `:drop` cannot be built on it:

- **It compares whole URLs.** Each tab's `currentURI.displaySpec` must equal the requested URL's
  (`:1051-1068`); the only relaxations are dropping the query (`ignoreQueryString`,
  `replaceQueryString`) and the fragment (`ignoreFragment`) (`:1028-1044`). There is no host or
  path-prefix comparison and no pattern.
- **The first tab in tab-strip order wins**, not the most recently used: it walks
  `aWindow.gBrowser.browsers` from index 0 (`:1056-1057`).
- **It knows containers only as a filter.** `aUserContextId` restricts the match to one container
  (`:1064-1067`); nothing excludes one, so the agent workspace's tabs cannot be left out.
- **Two of its options navigate the tab found** (`ignoreFragment: "whenComparingAndReplace"`,
  `replaceQueryString`, `:1090-1099`), which `:drop` must never do.
- **It selects by index** (`aWindow.gBrowser.tabContainer.selectedIndex = i`, `:1112`) after
  `aWindow.focus()` (`:1087`).

What `:drop` takes from it as precedent: the current window is tried first, then
`BrowserWindowTracker.orderedWindows`, most recently used first, skipping closed windows
(`:1127-1140`); a tab is switched to only when the two windows are on the same side of private
browsing (`:1019-1025`); and a miss opens the URL with `openTrustedLinkIn(…, "tab")`
(`:1143-1152`).

### Most recently used

A tab's `lastAccessed` (`browser/components/tabbrowser/content/tab.mjs:381`) is the time it was
last selected, and the current time for the selected tab; `Tabbrowser` updates it for both tabs on
every switch (`browser/components/tabbrowser/Tabbrowser.sys.mjs:2051-2052`). It is restored with
the session, so the order survives a restart.

### Vim's `:drop`

Neovim 0.12.6, `runtime/doc/windows.txt:791-805`: `:dr[op] {file}` edits the file in a window;
"If the file is already open in a window change to that window", else it edits the file in the
current window, and with `:tab` each argument opens in a tab page. The help gives the purpose as
"it can be used from a program that wants Vim to edit another file, e.g., a debugger". The name is
commonly explained as dropping a file onto the editor; the help does not state the origin, and it
was not checked further.

### Vimma today

- **The tabs of every window.** Tab search lists the window it runs in first, then the other
  browser windows from `BrowserWindowTracker.orderedWindows` (`host/tab-search.mts:50-55`
  `windowsFrom`), keeps only the windows on the same side of the private line
  (`tabSearchList`, `:112`; `isPrivateWorkspace`, `host/private-ops.mts:65`), and reads each
  tab's URL from `linkedBrowser.currentURI` without loading a sleeping tab
  (`host/goto.mts:86-124` `gotoItems`). Reader view's `about:reader?url=…` is shown as the page
  it reads (`pageUrl`, `packages/vimma-core/src/page/pageurl.ts:110`).
- **Going to a tab.** `goToTab` (`host/tab-search.mts:133-139`) focuses the tab's window when it
  is another and sets `gBrowser.selectedTab`; `WindowWorkspaces` makes the tab's workspace the
  active one on any selection.
- **The agent workspace.** `WorkspaceStore.isAgentContainer`
  (`workspaces/WorkspaceStore.sys.mts:750`) is true for the agent workspace's container and for
  each conversation's container. Tab search lists these tabs, marked (tab-search decision 6).
- **Opening typed text.** `:tabnew <text>` is the action `tab.new`
  (`packages/vimma-core/src/keys/cmdline.ts:102`, `host/runners.mts:336`), which ends in `openUrl`
  (`host/tab-ops.mts:167-175`): `openTrustedLinkIn(text, "tab", { allowThirdPartyFixup: true,
inBackground: false })` after `refusedScheme` (`packages/vimma-core/src/page/pageurl.ts:131`)
  has refused `javascript:` and `data:`. The new tab takes the active workspace's container.
  With keyword lookup on, text that is not a URL becomes a search.
- **`[[routes]]` and typed opens.** Since workspace-routing decision 9, rules route only links
  from other programs. `:open`, `:tabnew`, bookmarks and the address bar open in the active
  workspace, and `WorkspaceRouter.routeLinkIn` returns the container it is given
  (`workspaces/WorkspaceRouter.sys.mts:398-405`). A URL opened by `:drop` through the same path
  is therefore not routed today (Open questions, 2).
- **Route patterns.** A rule's `domain` matches the host and its subdomains, `*.host` only the
  subdomains (`packages/vimma-core/src/config/routes.ts:94-110`, `:239-246`); a rule's `url` is
  a prefix that must end on a boundary, so `/app` is not `/apples` (`urlHit`, `:252-256`).
- **A bookmark by its title.** `bookmarkOpenTarget`
  (`packages/vimma-core/src/ui/bookmark-open.ts:113-135`) answers "open this one" for a title
  exactly one bookmark has, and "pick" for a shared or partial title; typed text is only ever
  compared with titles, never loaded (bookmark-open decision 6).
- **Agents and keys.** `vimma_keys` runs only the action ids in `AGENT_KEY_ACTIONS`
  (`packages/vimma-core/src/agent/agent-keys.ts:27-47`), parsed over Vimma's default keymap. Every
  id starting with `tab.` is refused with "the tabs, workspaces, windows and layout are the
  user's" (`:137-138`), and the command line with "the command line is the user's" (`:113`).
- **Command names.** No command starts with `dr` (`packages/vimma-core/src/keys/cmdline.ts`;
  `downloads` and `dual` are the ones starting with `d`), so `:dr`, Vim's abbreviation, resolves
  to `:drop` by the command line's prefix rule.

## Design

A pure core module, `packages/vimma-core/src/ui/drop.ts`, parses the text into a pattern, tells a
URL from a title, and picks the winning tab from a list of candidates (URL, window rank,
`lastAccessed`, selected). The host module `host/drop-ops.mts` gathers the candidates, goes to the
winner with tab search's `goToTab`, or opens the URL with `openUrl`.

1. **The command is `:drop`, after Vim's.** Vim's `:drop` and `:tab drop` are the same idea, go
   to where the file is already shown or else open it, so a Vim user's habit carries over and the
   name fits the command line's Vim vocabulary. The name is not widely known even among Vim
   users, and it says little by itself, so the guide explains it in one line where it introduces
   the command. Rejected: `:openorfocus` and `:switch`, because neither exists in Vim, and
   "switch" already means workspaces (`:workspace`); a flag on `:tabnew`, because no command takes
   flags.
2. **The action is `tab.drop`, with the config name `drop_tab`.** It selects and opens tabs, so
   it belongs with `tab.new` and `tab.goto`, and the `tab.` prefix is what `vimma_keys` refuses
   as a group (Research), so that an agent can never reach it, with no new rule to add or forget.
3. **No default key.** The action ships unbound, because which sites deserve a key is each
   user's choice, made with a `:` binding, as for `:bookmarkopen` (bookmark-open decision 8). A
   default key could only prompt for the address, which is what `:` already does.
4. **A match is switched to and left alone.** The tab is selected and nothing else: no reload, no
   navigation to the typed address. Reason: the point of a fixed destination is to return to the
   page as it was left (a draft, a scroll position), and a tab on a deeper page of the site is
   still the user's place in that site. Rejected: navigating the tab to the exact address, which
   `switchToTabHavingURI`'s `replaceQueryString` does for Firefox's own pages, because it
   discards that state.
5. **A miss opens a new tab through `:tabnew`'s path.** `openUrl(win, text, "tab")` opens the
   text in front, in the window the command ran in, so that URL fixup (`example.com` gets a
   scheme), the refusal of `javascript:` and `data:`, and the workspace's container are those of
   every other typed open and cannot drift from them. Always a new tab, also when the selected
   tab is blank, because that is what `:tabnew` does; `switchToTabHavingURI` reuses an empty
   selected tab, and following it would make `:drop` differ from `:tabnew` in one case only.
   What `[[routes]]` do to this open is Open questions, 2.
6. **The default match is the host and a path prefix.** Both sides are reduced to
   `host[:port]/path?query#fragment`: the scheme is dropped for `http` and `https`, the host is
   lower-cased, a leading `www.` and a trailing dot are removed, and a default port is left out.
   The tab matches when its reduced address starts with the pattern and the pattern ends on a
   boundary: at the address's end, or before `/`, `?` or `#`. This is the rule `[[routes]]` use
   for `url` (`urlHit`), so the two config features read alike. A prefix rather than equality,
   because the tab to return to has usually moved on within the site (`/calendar/u/0/r/week`);
   the exact host rather than a domain and its subdomains, because `google.com` naming the mail,
   the calendar and the search page at once would make the destination depend on which was used
   last. A pattern that names a query or a fragment compares them too, as part of the same
   prefix. An address with another scheme (`about:addons`, `file:///…`, `moz-extension://…`) is
   compared whole, scheme included, by the same prefix rule.
7. **`*` is the only wildcard, and it stays inside one part.** It stands for one or more
   characters other than `/`, `?` and `#`, so `*.google.com` cannot match a path that happens to
   contain `.google.com`, and `facebook.com/*/messages` means exactly one path segment. The
   boundary rule of decision 6 still applies at the pattern's end, so a glob is a prefix too.
   `*.host` excludes the bare host, as a route's `domain = "*.host"` does. One wildcard, because
   it covers the cases asked for (any subdomain, any segment) and needs no escaping rules;
   regular expressions were rejected because `.` and `?` are ordinary characters in every URL.
8. **A tab is matched by the address tab search shows for it.** The candidates are tab search's
   open rows (`gotoItems` for each window of `windowsFrom`), so a sleeping tab is found without
   being loaded, and a page in reader view is found by the address of the page it reads. Reason:
   what `:drop` finds must be what the user would find by searching for the same address.
   Recently closed tabs are not candidates, because reopening one is not "the tab already
   showing it"; a miss opens the address fresh.
9. **This window first, then the other normal windows.** The order is tab search's: the window
   the command ran in, then `BrowserWindowTracker.orderedWindows`. A match in this window wins
   over any match in another, because bringing another window forward is the larger jump, and it
   is also what `switchToTabHavingURI` does. Going to the tab is tab search's `goToTab`, so a tab
   in another workspace switches the workspace and a tab in another window raises that window in
   exactly the way `Enter` in tab search does. Limiting the command to the current workspace was
   rejected, because a destination key that opens a second calendar when the first is one
   workspace away defeats its purpose.
10. **The private line is tab search's.** A normal window never matches a private tab, and a
    window of the private workspace matches only private tabs and opens its miss there, because
    a key pressed in a normal window must not reveal, by where it lands, that a private tab shows
    a given site, and private-workspace decision 5b already draws this line for tab search.
11. **The agent workspace's tabs never match.** A tab whose container is the agent workspace's or
    a conversation's (`isAgentContainer`) is not a candidate, although tab search lists it,
    because an agent can open any site in its workspace: if such a tab could match, an agent
    could decide where the user's destination key lands, and the user would arrive on a page
    signed in to nothing, in the workspace agents read. Tab search may list them because there
    the user reads the `◇ agent` mark before choosing; a bound key shows no row to read.
12. **Among several matches, the most recently used.** Within the winning window the tab with
    the greatest `lastAccessed` wins, because the tab used last is the likeliest to be the one
    meant, and the order needs no state of Vimma's own. Since the selected tab has the greatest
    value, a selected tab that matches wins and nothing happens. Rejected: the first in tab
    order, which is `switchToTabHavingURI`'s rule, because it would prefer an old forgotten tab
    over the one in use.
13. **A glob with no match opens nothing.** `*.google.com` names no address to open, so the
    command says `drop: no tab matches "<pattern>"`, because guessing an address from a pattern
    (cutting at the `*`) would open pages the user did not name. Whether a second argument may
    name the address to open is Open questions, 4.
14. **Text is a URL only when it reads as one, and is never searched for.** One word with a
    scheme or a dot between characters is a URL, the test `p` already uses for clipboard text
    (`looksLikeUrl`, `packages/vimma-core/src/page/pageurl.ts:165`); anything else is a title
    (decision 15) or an error. Reason: `openUrl` runs URL fixup with keyword lookup, which would
    turn a mistyped title into a web search from a key press, sending the text to a search
    engine each time. A host without a dot is written with its scheme (`http://localhost`).
15. **A bookmark's exact title stands for its URL.** In the second step, text that is not a URL
    goes to core `bookmarkOpenTarget`'s exact-title rule: one bookmark with that title gives its
    URL, and the command continues as if that URL had been typed, so the same matching, scope and
    opening apply. Several bookmarks with the title open the bookmark picker with the title as
    its query, so the user chooses, as `:bookmarkopen` does; `Enter` there drops to the chosen
    bookmark. A partial title is an error rather than a picker, unlike `:bookmarkopen`, because
    `:drop` is for fixed destinations and a typo in a binding should say so, not open a list. A
    bookmarklet is refused, because it is a script to run on a page, not a page to go to, and
    `:bookmarkopen` already runs it under `[bookmarks] bookmarklets`. How much of the bookmark's
    URL is compared is Open questions, 5.
16. **Tab search stays the way to find a tab.** `:tabsearch`, `:b` and `ctrl+b g` keep their
    fuzzy matching and their list, and gain nothing from this spec, because finding a tab whose
    address is not known in advance needs a list to read, while `:drop` is for an address fixed
    in a binding and shows no list. Rejected: making `:b <text>` go straight to a single match,
    because its result would depend on which tabs happen to be open.

## Security and privacy

- **No new way to open or run anything.** A miss opens through `openUrl`, the path of `:open`
  and `:tabnew`, so `javascript:` and `data:` are refused by the same check (security rules U4
  and U5 in `docs/security/04-opening-urls-from-untrusted-text.md`; the implementing pull request
  adds `:drop` to the commands those rules name). A bookmarklet is refused outright
  (decision 15), so `:drop` never runs script.
- **Agents cannot reach it.** `vimma_keys` runs a fixed list of action ids over the default
  keymap; `tab.drop` is not on it, the `tab.` prefix is refused as a group, and the command line
  is refused (Research). No agent command or MCP tool calls the action. Full control
  (`:control on`) can already select any tab and open any URL.
- **Agents cannot steer it.** Agent tabs never match (decision 11), so a page an agent opened
  cannot become where the user's key lands.
- **The private line holds.** A normal window's `:drop` neither goes to nor reveals a private tab
  (decision 10); its messages quote only the text the user typed, never a tab's title or URL.
- **Nothing leaves the browser on a typo.** Text that is not a URL is never sent to a search
  engine (decision 14).
- **A `:` binding is the user's own file.** A binding that opens a site when pressed is the same
  trust as a binding to `:tabnew`.

## Tests

Written first and seen to fail.

- Vitest `packages/vimma-core/test/drop.test.ts`:
  - `a pattern matches the same host and a path prefix on a boundary` (Behaviour 3);
  - `the scheme and a leading www. are ignored on both sides` (3);
  - `a host does not match its subdomains` (3);
  - `a star matches within one host label run or path segment, never across / ? #` (4);
  - `*.host excludes the bare host` (4);
  - `a pattern with a query or fragment compares it` and `another scheme is compared whole`
    (decision 6);
  - `this window's match wins over another window's, then the most recently used` (6);
  - `a selected tab that matches wins` (6);
  - `agent and private candidates are never chosen from a normal window` (5);
  - `text with a scheme or a dot is a URL, anything else is a title` (9, 10);
  - `a glob that matches nothing is refused with its text` (8);
  - `an exact bookmark title gives its URL, a shared one picks, a partial one is refused, a
bookmarklet is refused` (9, 10);
  - `:drop parses to tab.drop with its text, quoted text included, and :dr abbreviates it` (11);
  - in `agent-keys.test.ts`: `vimma_keys refuses tab.drop` (11, Security).
- Mochitest `tests/browser/browser_vimma_drop.js`:
  - `drop_selects_the_tab_showing_the_site_without_loading_it_again` (1);
  - `drop_opens_a_new_tab_in_front_when_no_tab_matches` (2);
  - `drop_switches_workspace_for_a_tab_in_another_workspace` (1, 5);
  - `drop_raises_another_window_only_when_this_one_has_no_match` (1, 6);
  - `drop_prefers_the_most_recently_used_match` and `drop_on_a_matching_tab_does_nothing` (6);
  - `drop_never_goes_to_an_agent_tab` (5);
  - `drop_from_a_normal_window_never_goes_to_a_private_tab` and
    `drop_in_the_private_workspace_stays_there` (5);
  - `drop_refuses_javascript_and_data_urls` (7);
  - `drop_with_a_glob_and_no_match_opens_nothing` (8);
  - `drop_never_searches_for_text` (10);
  - `a_key_bound_to_drop_in_config_goes_to_the_tab` (11);
  - second step: `drop_by_bookmark_title_goes_to_its_tab_or_opens_it`,
    `drop_with_a_shared_title_opens_the_bookmark_picker`, `drop_refuses_a_bookmarklet` (9).
- `tests/browser/browser_vimma_tab_search.js` stays green unchanged (12).

## Docs and changelog

- `docs/guide.md`: a short section under the tab commands, "A key for a site", with one line on
  the name (Vim's `:drop`: go to where it is already open, else open it), the matching rule, `*`,
  and a `config.toml` example; "Features at a glance" gains a line. The command table lists
  `:drop`. The second step adds the bookmark title.
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md`, `defaults.toml` and the help
  snapshot: the action `drop_tab` (`npm run gen-docs`).
- `docs/security/04-opening-urls-from-untrusted-text.md`: `:drop` beside `:open` and `:tabnew`
  in U4 and U5.
- CHANGELOG (from the commits): `feat(tabs): go to the tab showing a site, or open it, with
:drop` and `feat(tabs): :drop takes a bookmark's title`.

## Delivery

Two pull requests, each complete without the other, so neither needs a feature flag. Each is a
keymap change (a new action), so they land one at a time.

1. **`:drop` for URLs and globs.** Core `ui/drop.ts`, the action and the command, `host/drop-ops.mts`,
   the guide, the bindings docs and the security rules. Behaviour 1 to 8 and 10 to 12, with
   Behaviour 10's message for any text that is not a URL.
2. **Bookmark titles.** Decision 15 and Behaviour 9: the exact-title lookup, the picker for a
   shared title, the bookmarklet refusal, the guide.

## Open questions

1. **Does a second press step through the other matches?** With several matching tabs, a press
   on a tab that already matches does nothing (decision 12).
   - (a) Nothing happens, as specified. The key is idempotent: pressed twice by mistake, it
     leaves the user where they are. The other matches are reached with tab search.
   - (b) When the selected tab matches, go to the next match, in a fixed order (this window's
     tabs in tab search's order, then the other windows'), wrapping at the end. A pattern such as
     `github.com/*/*/pull` then walks the open pull requests with one key. The order must be
     fixed and not most-recently-used, because each visit changes the recency order and the key
     would only alternate between the two newest matches.
   - Recommendation: (b). With one match, the common case, it is the same as (a); with several,
     (a) leaves a dead key and no way to reach the rest from the binding.
2. **Do `[[routes]]` apply to the tab a miss opens?** Since workspace-routing decision 9, rules
   route only links from other programs; `:tabnew` opens in the active workspace whatever the
   rules say, and `:drop` through the same path does too (Research).
   - (a) As `:tabnew`: the new tab opens in the active workspace. Consistent with every other
     typed open, and no new code. But a destination key pressed in `personal` with no calendar
     tab open opens the calendar in `personal`'s container, signed in to the wrong account or to
     none, although a rule says `calendar.google.com` belongs in `work`.
   - (b) A miss follows `[[routes]]`: when a rule matches the URL, the tab opens in that rule's
     workspace and the workspace becomes active, as a link from another program does; without a
     matching rule, the active workspace. A rule naming the agent workspace stays inert, and the
     private workspace is never routed into or out of. This makes `:drop` the one typed open that
     is routed, which decision 9's reason allows: that reason is that opening a site from inside
     a workspace is a choice of workspace, and a destination bound once and pressed anywhere
     makes no such choice.
   - Recommendation: (b), because a hit already takes the user to another workspace, so a miss
     that lands in the workspace the user's own rule names is the same promise kept.
3. **Does a match in the active workspace win over a more recently used match elsewhere?** The
   same site is often open in two workspaces under two accounts (a work and a personal calendar).
   - (a) As specified: this window's most recently used match, whatever its workspace.
   - (b) Three tiers: the active workspace, then this window's other workspaces, then other
     windows; most recently used within a tier.
   - Recommendation: (b), because the workspace is the account: pressing the calendar key in
     `work` should land on the work calendar when one is open there, and under (a) it lands on
     whichever calendar was looked at last.
4. **May a glob name what to open when nothing matches?** `*.google.com` cannot be opened
   (decision 13).
   - (a) No: a glob with no match only reports it.
   - (b) An optional second argument is the URL to open on a miss:
     `:drop facebook.com/*/messages facebook.com/messages`.
   - (c) Open the pattern up to its first `*`. `facebook.com/*/messages` would open
     `facebook.com/`; `*.google.com` has nothing before the `*`.
   - Recommendation: (b), with (a)'s message when the second argument is absent, because the
     address is then stated, not guessed, and one-argument patterns behave as specified.
5. **How much of a bookmark's URL is compared (second step)?** A bookmark holds a full URL, often
   with a query or a fragment (`https://mail.google.com/mail/u/0/#inbox`). Compared whole by
   decision 6, a mail tab on `#label/work` does not match and a second mail tab opens.
   - (a) The whole URL, as if it had been typed.
   - (b) The bookmark's host and path, without its query and fragment; the URL opened on a miss
     stays the full one.
   - Recommendation: (b), because a title names a site to return to, and the query and fragment
     are where a single-page app keeps its current view.
6. **What does `:drop` do when run inside the agent workspace?** Agent tabs never match
   (decision 11), so inside the agent workspace a miss opens a new tab there on every press, and
   a hit leaves for the user's own tab.
   - (a) As specified, the same everywhere.
   - (b) Inside the agent workspace, its own tabs match too (and only they open there), as the
     private workspace matches its own.
   - (c) Refuse there: `drop: not in the agent workspace`.
   - Recommendation: (a), because the user's destinations are in their own workspaces, a hit
     that leaves the agent workspace is the useful outcome, and the repeated miss is no worse
     than `:tabnew` there. (b) would let an agent's tab win over the user's signed-in one.
