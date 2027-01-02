# Spec: drop

Status: implemented · Area: `packages/vimma-core/src/` (`ui/drop.ts` new, `keys/actions.ts`,
`keys/cmdline.ts`); `src/browser/base/content/vimma/host/` (`drop-ops.mts` new, `runners.mts`,
`ui/picker.mts` and core `ui/bookmark-open.ts` for the bookmark step) and `workspaces/WorkspaceRouter.sys.mts` (the
route a miss follows); `docs/guide.md`, the generated bindings docs · Upstream patches: none ·
ADR: none. No new dependency.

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
of the page. The address may hold `*` to match part of a host or a path, a second press steps
through the other tabs that match, and, as a second step, the command takes a bookmark's title in
place of an address.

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
   of the window the command ran in, in front, as `:tabnew <url>` opens it, in the active
   workspace unless a `[[routes]]` rule names another (Behaviour 13).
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
   private tab. Run in the agent workspace, the command behaves as in any other workspace: its
   own tabs do not match, a match takes the user to that tab's workspace, and a miss opens a new
   tab.
6. When several tabs match and the selected tab is not one of them, a tab in the active
   workspace wins over a tab in another workspace of the same window, which wins over a tab in
   another window; among those the most recently used tab wins. When the selected tab is itself
   a match, the command goes to the next match in a fixed order (windows from the oldest to the
   youngest, each window's workspaces in their listed order, each workspace's tabs in tab
   order), and from the last match to the first. With one match, which is then the selected
   tab, nothing happens.
7. `javascript:` and `data:` URLs are refused with the message `:open` and `:tabnew` show for
   them, and nothing opens.
8. A pattern with `*` that no tab matches, given without a second argument (Behaviour 14),
   opens nothing and says `drop: no tab matches "<pattern>"`.
9. Bookmarks (second delivery step). Text that is not a URL is taken as a bookmark's title. When
   exactly one bookmark has that title, ignoring case and outer spaces, the command behaves as
   if the bookmark's URL had been typed, except that a tab is compared with the bookmark's host
   and path only, without its query and fragment; a miss opens the bookmark's full URL. When
   several bookmarks share the title, the bookmark picker opens with the title as its query, and
   `Enter` there does the same with the chosen bookmark. A bookmarklet is refused:
   `drop: a bookmarklet has no tab: :bookmarkopen runs it`.
10. Text that is neither a URL nor a bookmark's exact title says
    `drop: "<text>" is not a URL or a bookmark's title`. It is never sent to a search engine.
11. The action is `drop_tab` (id `tab.drop`) and has no default key. A key is bound to a
    destination with a `:` binding in `config.toml`, for example
    `"<leader>c" = ":drop calendar.google.com"`, and quoting works as for every command
    (`":drop 'Team calendar'"`). `:drop` without text says what the command line says for every
    command that needs an argument.
12. `:tabsearch`, `:ts`, `:b` and `ctrl+b g` are unchanged.
13. The tab a miss opens follows `[[routes]]`: when a rule matches its URL, the tab opens in the
    rule's workspace and that workspace becomes the active one; when none does, it opens in the
    active workspace. A rule that names the agent workspace is passed over. In a window of the
    private workspace no rule applies, and no rule opens a tab there.
14. `:drop <pattern> <url>` takes a second argument, the URL a miss opens in place of the
    pattern: `:drop facebook.com/*/messages facebook.com/messages` goes to a tab on any
    `facebook.com/<segment>/messages` page, or opens `facebook.com/messages`. It is allowed after
    any pattern, with or without `*`. An argument is a run of characters without a space, or text
    in one pair of quotes; a second argument that is not a URL gets Behaviour 10's message, and
    a third argument says `drop: takes a pattern and at most one URL to open`. Both are reported
    before any tab is looked for.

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
  (`workspaces/WorkspaceRouter.sys.mts:398-405`). (Since changed: `routeLinkIn` and its call are
  gone, and `openLinkIn` has no routing point.) A URL opened by `:drop` through the same path
  would therefore not be routed; decision 18 routes it. A link from another program is matched
  by `WorkspaceRouter.match(url, apps, { external: true })` (`:277-291`), which passes over a
  rule naming the agent workspace, and no rule applies in a private window (`unroutable`,
  `:162-164`).
- **The order of windows and tabs.** `BrowserWindowTracker.orderedWindows` is most recently used
  first, so it changes whenever another window is focused.
  `Services.wm.getEnumerator("navigator:browser")` lists windows "from the oldest window to the
  youngest" (`xpfe/appshell/nsIWindowMediator.idl:37-38`), which does not. Within a window,
  `pickerWorkspaces` (`host/goto.mts:36-48`) gives the workspaces in their listed order, each
  with its tabs in tab-strip order.
- **A command's argument.** A command that takes text gets the rest of the line, with one pair
  of quotes removed only when it wraps all of it (`unwrap`,
  `packages/vimma-core/src/keys/cmdline.ts:446-457`); no command takes two arguments today.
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
workspace rank, `lastAccessed`, selected, place in the fixed order). The host module
`host/drop-ops.mts` gathers the candidates, goes to the winner with tab search's `goToTab`, or
opens the URL with `openUrl`.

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
   The one difference from `:tabnew` is the workspace the tab opens in (decision 18).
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
   is also what `switchToTabHavingURI` does. Within this window the active workspace comes first
   (decision 19). Going to the tab is tab search's `goToTab`, so a tab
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
    the user reads the `◇ agent` mark before choosing; a bound key shows no row to read. This
    holds inside the agent workspace too (decision 22).
12. **Among several matches, the most recently used.** Within the winning tier (decision 19)
    the tab with the greatest `lastAccessed` wins, because the tab used last is the likeliest to
    be the one meant, and the order needs no state of Vimma's own. This picks the tab only when
    the selected tab is not a match; when it is, decision 17 applies. Rejected: the first in tab
    order, which is `switchToTabHavingURI`'s rule, because it would prefer an old forgotten tab
    over the one in use.
13. **A glob alone with no match opens nothing.** `*.google.com` names no address to open, so
    without a second argument (decision 20) the command says `drop: no tab matches "<pattern>"`,
    because guessing an address from a pattern (cutting at the `*`) would open pages the user
    did not name.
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
    URL is compared is decision 21.
16. **Tab search stays the way to find a tab.** `:tabsearch`, `:b` and `ctrl+b g` keep their
    fuzzy matching and their list, and gain nothing from this spec, because finding a tab whose
    address is not known in advance needs a list to read, while `:drop` is for an address fixed
    in a binding and shows no list. Rejected: making `:b <text>` go straight to a single match,
    because its result would depend on which tabs happen to be open.
17. **A press on a tab that matches goes to the next match.** When the selected tab is a match,
    the command selects the match after it in a fixed ring and wraps from the last to the first,
    so that a pattern such as `github.com/*/*/pull` walks the open pull requests with one key.
    With one match, the common case, the ring has one tab and nothing happens, so a single
    destination's key stays safe to press twice. The ring's order is: windows from the oldest to
    the youngest (`Services.wm.getEnumerator`), in each window the workspaces in their listed
    order, in each workspace the tabs in tab order (`pickerWorkspaces`). It must not be the
    order of decisions 9, 12 and 19, because every step changes what that order is built from:
    recency would make the key alternate between the two newest matches, and "this window first"
    or "the active workspace first" would start the ring again from each window or workspace
    the key lands in, so some matches would never be reached. The ring holds the same candidates
    as the first press (decisions 8, 10 and 11). Rejected: doing nothing on a tab that matches,
    because with several matches it leaves a dead key and no way to reach the rest from the
    binding.
18. **The tab a miss opens follows `[[routes]]`.** `host/drop-ops.mts` asks `WorkspaceRouter`
    for the rule that matches the URL about to open, as a link from another program is matched
    but with no program named, and opens the tab in that rule's workspace, which becomes the
    active one as for any selected tab; without a matching rule the tab opens in the active
    workspace. `:drop` is the one typed open that is routed, which workspace-routing decision
    9's reason allows: opening a site from inside a workspace is a choice of workspace, and a
    destination bound once and pressed anywhere makes no such choice. A hit already takes the
    user to another workspace, so a miss that lands in the workspace the user's own rule names
    is the same promise kept; unrouted, the calendar key pressed in `personal` would open the
    calendar signed in to the wrong account although a rule says it belongs in `work`. The
    limits are those of a link from another program, so that no new routing case exists: a rule
    naming the agent workspace is passed over (`match` with `external`), because the agent's
    container holds none of the user's logins and agents read it; and the private workspace is
    never routed into or out of (`unroutable`), because a rule must not move a private open to
    a normal window or the reverse. A rule with an `app` condition does not match, because no
    program sent the URL, and `[routing] default_workspace` does not apply, because it says
    where other programs' links land and a command has an active workspace to fall back on. The
    URL routed is the one a miss opens: the pattern, the second argument (decision 20) or the
    bookmark's URL (decision 15). Rejected: opening in the active workspace as `:tabnew` does,
    because it needs the user to be in the right workspace before pressing a key whose purpose
    is not to care where they are.
19. **The active workspace's match wins, then this window's, then another window's.** The
    first press picks from three tiers: the active workspace of the window the command ran in,
    that window's other workspaces, then the other windows (decision 9); within a tier the most
    recently used (decision 12). Reason: the workspace is the account, so the same site is
    often open in two workspaces (a work and a personal calendar), and the calendar key pressed
    in `work` must land on the work calendar when one is open there, not on whichever was looked
    at last. A window of the private workspace has no workspaces, so its tiers are this window
    and the other private windows. Rejected: this window's most recently used match whatever
    its workspace, because the result would depend on what was last looked at.
20. **A second argument names the URL a miss opens.** `:drop <pattern> <url>` matches tabs with
    the first argument and opens the second when none matches, because the address is then
    stated, not guessed, and one-argument commands behave as before. It is accepted after any
    pattern, not only a glob, because a rule that depended on whether the first argument holds
    a `*` would be a special case to explain, and a plain pattern gains from it too (match
    `calendar.google.com`, open its week view). The second argument is a URL by decision 14's
    test and is opened by decision 5's path, so it is never a pattern, a title or a search, and
    `javascript:` and `data:` are refused. The text is split into arguments by core `drop.ts`:
    an argument is a run without a space or text in one pair of quotes, so a title with a space
    is quoted, as Behaviour 11's example is. Reason: two arguments need a boundary, the command
    line hands a command its text whole (Research), and a URL or pattern never holds a space.
    Both arguments are checked before any tab is looked for, and a third is an error, so that a
    mistake in a binding shows on the first press and not only on the day no tab matches.
    Rejected: opening the pattern up to its first `*`, because `*.google.com` has nothing
    before the `*` and `facebook.com/*/messages` would open a page the user did not name.
21. **A bookmark is compared by its host and path.** In the second step, the pattern a
    bookmark's title stands for is its URL without the query and the fragment, and the URL a
    miss opens is the whole one, because a title names a site to return to, and the query and
    fragment are where a single-page app keeps its current view: compared whole,
    `https://mail.google.com/mail/u/0/#inbox` would not match the mail tab on `#label/work`, and
    a second mail tab would open. A typed pattern still compares a query or fragment it names
    (decision 6), because there the user wrote it. Rejected: the whole URL, as if typed.
22. **In the agent workspace the command behaves as everywhere.** No rule is added for it: its
    tabs never match (decision 11), a hit leaves for the user's tab, and a miss opens a new tab
    by decisions 5 and 18, in the agent workspace unless a rule names another. Reason: the
    user's destinations are in their own workspaces, so a hit that leaves the agent workspace is
    the useful outcome, and a miss repeated on each press is no worse than `:tabnew` there.
    Rejected: matching the agent workspace's own tabs when run inside it, as the private
    workspace matches its own, because an agent's tab could then win over the user's signed-in
    one; and refusing the command there, because it would be a special case with nothing to
    protect.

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
- **A route cannot send a miss where a typed open may not go.** The routed open (decision 18)
  uses the rules as a link from another program does: a rule naming the agent workspace is
  passed over, so no rule puts a page the user opens, with any token in its URL, in the
  container agents read, and a window of the private workspace neither follows a rule nor
  receives a tab by one. The rules are the user's own `config.toml`.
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
  - `the active workspace's match wins, then this window's, then another window's, then the
most recently used` (6);
  - `a selected match goes to the next match in the fixed order and wraps` and `a single
selected match stays` (6);
  - `the text splits into a pattern and a URL to open, quotes kept together, a third argument
refused` and `a second argument that is not a URL is refused before any match` (14);
  - `a bookmark's pattern drops its query and fragment, and its miss opens the whole URL` (9);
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
  - `drop_prefers_the_active_workspace_then_the_most_recently_used_match`,
    `drop_on_a_matching_tab_goes_to_the_next_match_and_wraps` and
    `drop_on_the_only_matching_tab_does_nothing` (6);
  - `drop_never_goes_to_an_agent_tab` and `drop_in_the_agent_workspace_leaves_for_the_users_tab`
    (5);
  - `drop_miss_opens_in_the_workspace_a_route_names`,
    `drop_miss_passes_over_a_route_to_the_agent_workspace` and
    `drop_in_the_private_workspace_follows_no_route` (13);
  - `drop_with_a_second_argument_opens_it_when_no_tab_matches` (14);
  - `drop_from_a_normal_window_never_goes_to_a_private_tab` and
    `drop_in_the_private_workspace_stays_there` (5);
  - `drop_refuses_javascript_and_data_urls` (7);
  - `drop_with_a_glob_and_no_match_opens_nothing` (8);
  - `drop_never_searches_for_text` (10);
  - `a_key_bound_to_drop_in_config_goes_to_the_tab` (11);
  - second step, in `tests/browser/browser_vimma_drop_bookmarks.js`:
    `drop_by_bookmark_title_goes_to_its_tab_or_opens_it`,
    `drop_with_a_shared_title_opens_the_bookmark_picker`, `drop_refuses_a_bookmarklet`,
    `drop_by_bookmark_title_ignores_the_query_and_fragment` (9).
- `tests/browser/browser_vimma_tab_search.js` stays green unchanged (12).

## Docs and changelog

- `docs/guide.md`: a short section under the tab commands, "A key for a site", with one line on
  the name (Vim's `:drop`: go to where it is already open, else open it), the matching rule, `*`,
  the second argument, the second press, and a `config.toml` example; "Features at a glance"
  gains a line. The command table lists `:drop`. The guide's section on `[[routes]]` says that a
  tab `:drop` opens follows the rules. The second step adds the bookmark title.
- `docs/specs/workspace-routing.md` is implemented and frozen: the first pull request adds a
  `(Since changed: …)` note at its decision 9, naming `:drop`'s miss as a routed open and this
  spec's decision 18.
- `docs/bindings.md`, `docs/bindings.json`, `docs/config.md`, `defaults.toml` and the help
  snapshot: the action `drop_tab` (`npm run gen-docs`).
- `docs/security/04-opening-urls-from-untrusted-text.md`: `:drop` beside `:open` and `:tabnew`
  in U4 and U5.
- CHANGELOG (from the commits): `feat(tabs): go to the tab showing a site, or open it, with
:drop` and `feat(tabs): :drop takes a bookmark's title`.

## Delivery

Two pull requests, each complete without the other, so neither needs a feature flag. Each is a
keymap change (a new action), so they land one at a time.

1. **`:drop` for URLs and globs.** Core `ui/drop.ts`, the action and the command,
   `host/drop-ops.mts`, the route a miss follows (`WorkspaceRouter`), the guide, the bindings
   docs and the security rules. Behaviour 1 to 8 and 10 to 14 (decisions 1 to 14, 16 to 20 and 22), with Behaviour
   10's message for any text that is not a URL.
2. **Bookmark titles.** Decisions 15 and 21 and Behaviour 9: the exact-title lookup, the
   comparison by host and path, the picker for a shared title, the bookmarklet refusal, the
   guide.

## Open questions

None. The answers are decisions 17 to 22.
