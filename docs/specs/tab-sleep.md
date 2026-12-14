# Spec: tab-sleep

Status: implemented · Area: core (`packages/vimma-core/src/workspaces/tabsleep.mjs` (new),
`packages/vimma-core/src/config/config.mjs`, `packages/vimma-core/defaults.toml`,
`packages/vimma-core/src/keys/actions.mjs`, `packages/vimma-core/src/keys/cmdline.mjs`,
`packages/vimma-core/src/ui/tabline.mjs`, `packages/vimma-core/src/ui/sidepanel.mjs`), chrome
(`services/TabSleep.sys.mjs` (new), `host/sleep-ops.mjs` (new), `split/PaneView.mjs`,
`ctl/VimmaControl.sys.mjs`, `config/ConfigHost.sys.mjs`), theme
(`src/browser/themes/shared/vimma/tabline.css`, `side-panel.css`) · Upstream patches: none · ADR: none

Issue: [#1404](https://github.com/vimma-browser/vimma/issues/1404)

## Summary

A tab nobody has looked at for two hours goes to sleep: Firefox unloads its page, the tab stays
in its workspace, the tab line and the side panel with its title, and selecting it loads the page
again where it was. The time is `[tabs] sleep_after` in `config.toml`, a site can be kept awake
with `[sites."<host>"] sleep = false`, and `:sleep` puts tabs to sleep at once. Tabs on screen,
tabs playing sound or sharing a camera, microphone or screen, pinned tabs, private tabs and the
agent workspace's tabs while an agent is connected never sleep on their own. Firefox's
low-memory unloader is turned on for Linux too, within the same protections.

## Problem

Firefox restores a session lazily: after a restart only the selected tab of each window loads,
and the others load when they are selected (`browser.sessionstore.restore_on_demand`). Nothing
unloads a tab after that. A user who works through a hundred tabs in a day, spread over several
workspaces and splits, ends the day with a hundred loaded pages, each holding memory and, for
pages with timers or open connections, processor time. Most of them are in workspaces the user
has not opened for hours, which are hidden and invisible in the tab line.

Firefox's own answer, the low-memory tab unloader, does not help on Linux: it is off there by
default (Research), and when it is on it waits until the machine is nearly out of memory, unloads
one tab at a time and knows nothing about Vimma's panes or agent workspace.

## Behaviour

Terms: a tab is **asleep** when it has no loaded page (Firefox's lazy tab: it has no browser, or
its browser is pending). A tab is **on screen** when it is the selected tab of a window, or a pane
of the split a window currently shows (zoomed-away panes included). A tab was **last seen** when
it was last selected, or at the last check that found it on screen, whichever is later.

### Sleeping on its own

1. Every 5 minutes Vimma checks every tab of every normal window. A tab **must** be put to sleep
   when it was last seen more than `[tabs] sleep_after` minutes ago (default 120) and none of the
   rules in behaviour 2 keeps it awake.
2. A tab **must not** be put to sleep on its own while any of these holds:
   - it is on screen;
   - it is pinned;
   - it plays sound, is shown in Picture-in-Picture, or uses the camera, microphone or screen
     sharing, or holds an open WebRTC connection;
   - it is in a private window (the private workspace);
   - it is in the agent workspace and an agent is connected (`:mcp` shows the connection);
   - its page is not a web page: only `http:`, `https:` and `file:` pages sleep, so `about:`
     pages (setup, `about:vimma`, Settings, the start page) and Firefox's own pages stay;
   - its site has `sleep = false` (behaviour 6);
   - it is loading;
   - its page would ask before leaving (a `beforeunload` handler, typically unsaved changes), or
     a dialog is open over it; the page is not asked, and nothing is shown.
3. `sleep_after = 0` turns sleeping on its own off: no check runs. Tabs already asleep stay
   asleep until selected.
4. A tab opened in the background counts as seen when it opens, so a link opened in a new tab and
   left there sleeps `sleep_after` minutes later, not at the next check.
5. A change to `[tabs]` or `[sites]` applies at the next check after the config is read (on its
   own poll or `:source`); it never wakes a tab.

### Per site

6. `[sites."<host>"] sleep = false` keeps every tab whose page is on that host, or a subdomain of
   it, awake. The most specific table wins, as for `insert` and `unbind`. `sleep = true` is the
   default and may be written to override a parent domain's `false`.

### Waking

7. A sleeping tab wakes when it is selected (any key, the side panel, the tab line, tab search,
   a workspace switch that lands on it), when a split that holds it is shown, or when an agent
   lists or reads it (agent workspace only). It loads its page from its session history: the
   same URL, back and forward history, scroll position and the text typed into form fields
   (Research, "What a discard keeps").
8. Listing tabs never wakes them: the tab line, the side panel, tab search, `vimma-ctl state`
   and `:ls` show a sleeping tab without loading it.

   (Since changed: `:wake` loads the current workspace's sleeping tabs in the background,
   `:wake N` tab N, and `:wake all` every workspace's in every normal window, the agent
   workspace's and private windows' left out, so that a command typed elsewhere never starts
   pages under the agent's logins. No tab is selected. Each tab is restored from its session
   history as selecting it would restore it, three at a time, Firefox's own limit for restoring
   tabs. Waking counts as seen, so the tab sleeps again `sleep_after` minutes later unless it is
   looked at, which keeps one rule for sleep; `[sites."<host>"] sleep = false` is what keeps a
   site loaded. `:wake all` asks `Load N tabs? y/N` above 20 tabs, because a slip across every
   workspace can fill memory. The action is `tab.wake` (config name `wake_tabs`), with no
   default key and a count as `sleep_tabs` takes. Issue
   [#2357](https://github.com/vimma-browser/vimma/issues/2357).)

### By hand

9. `:sleep` puts to sleep the current workspace's tabs that behaviour 2 allows, regardless of
   time. It reports `N tabs asleep` and, when some stayed awake, how many and the most common
   reason (`3 stay awake: on screen`).
10. `:sleep all` does the same for every workspace of every normal window.
11. `:sleep N` puts tab N of the current workspace to sleep (the number `alt+N` and `{N}gt`
    use). Because the user named the tab, its pin and its site's `sleep = false` do not keep it
    awake; the other rules of behaviour 2 do, and the message says which
    (`Tab 4 stays awake: it is playing sound`). `:sleep` on the tab that is on screen says
    `Tab 2 is on screen` and does nothing.
12. The action `tab.sleep` (config name `sleep_tabs`) runs `:sleep` and has no default key. In
    the side panel, `panel.sleep` puts the highlighted tab, or the marked tabs, to sleep as
    `:sleep N` does for each; its default key is `z`. A key bound to `sleep_tabs` takes a count
    as `{N}gt` does: `3<key>` is `:sleep 3`.
13. In a private window, `:sleep` says `Private tabs do not sleep` and does nothing.

### Showing it

14. In the tab line and the side panel, a sleeping tab's row **must** be drawn in the theme's
    muted text colour (`--vimma-fg-dim`, decision 17), with nothing else changed, so the layout
    does not move when a tab wakes. The row's accessible description says `asleep`, so the
    state is not shown by colour alone. This holds for every tab without a loaded page, including tabs a restart left
    lazy.
15. `vimma-ctl state` lists `asleep: true` for each sleeping tab, and leaves the field out for
    others. Its `id` already changes while a tab is asleep (Research, Vimma); this spec does not
    change that.

### Firefox's low-memory unloading

16. On Linux, Firefox's low-memory unloader is on: when the machine is nearly out of memory
    (Research), it unloads the least recently used tab, one per signal. It **must not** unload a
    tab that behaviour 2 keeps awake for being on screen or in the agent workspace while an
    agent is connected.
17. `[tabs] sleep_on_low_memory = false` turns the low-memory unloader off; the default is
    `true`. It applies at the next config read, like `sleep_after`, and is independent of it:
    `sleep_after = 0` with the default still unloads tabs when memory runs out.

## Research

Firefox paths are in Vimma's engine tree at Firefox 160.0.1 (`surfer.json`,
`engine/config/milestone.txt`).

### Discarding a tab

- **`gBrowser.discardBrowser(tab, force)`**
  (`browser/components/tabbrowser/Tabbrowser.sys.mjs:3542-3622`) is Firefox's unload. It refuses
  (`#mayDiscardBrowser`, lines 3500-3526) a selected, closing or already lazy tab, a tab in a
  closing window, a tab whose browser is not remote (a page in the parent process, such as
  `about:preferences` or `about:vimma`), and a tab whose page refuses
  `browser.permitUnload(action)`. Without `force`, the action is `"dontUnload"`, and an open tab
  dialog also refuses (lines 3516-3521).
- **`beforeunload`.** `permitUnload` returns `permitUnload: true` at once when no frame of the
  page has a `beforeunload` handler (`toolkit/content/widgets/browser-custom-element.mjs:1788-1792`,
  the `hasBeforeUnload` getter at 1768). With `"dontUnload"`, a page whose handler asks to
  prompt gets no prompt and the unload is refused (`docshell/base/nsIDocumentViewer.idl:65-67`).
  A handler's request counts only after the user has interacted with the page
  (`dom.require_user_interaction_for_beforeunload`, true,
  `modules/libpref/init/StaticPrefList.yaml:2849-2852`), so this is the page saying it has
  unsaved input. Vimma can therefore detect "unsaved" only for pages that register a
  `beforeunload` handler, which is what web editors do.
- **What `discardBrowser` does** (lines 3542-3622): it resets sharing state and forgets WebRTC
  streams, aborts tab dialogs, calls `SessionStore.resetBrowserToLazyState`, sets the
  `discarded` attribute only when forced (lines 3567-3571), closes the tab's find bar, removes
  the `soundplaying`, `busy` and progress attributes, destroys the browser (line 3609), creates a
  lazy browser in its place (line 3615) and fires `TabBrowserDiscarded` on the tab (line 3619).
  There is no `browser-discarded` observer topic in Firefox 160; the event is the signal.
- **`prepareDiscardBrowser(tab)`** (lines 3528-3540) flushes the tab's session state first, so
  the restore has the latest scroll and form data. Firefox's unloader calls it before
  `discardBrowser` (`TabUnloader.sys.mjs:335-336`); Vimma does the same.
- **Firefox's "Unload Tab"** (`explicitUnloadTabs`, lines 7124-7190) runs `beforeunload` with a
  prompt first, selects another tab when the selected one, or a tab of the shown split view, is
  unloaded, and then discards with `force`.
- **What a discard keeps.** SessionStore keeps the tab's session history entries
  (`browser/components/sessionstore/SessionStore.sys.mjs:3307-3360`, `resetBrowserToLazyState`),
  and its cached state includes `scroll` and `formdata`
  (`browser/components/sessionstore/TabState.sys.mjs:52-54`). Form data covers text fields,
  text areas, checkboxes, radio buttons and selects, but not password, hidden or
  `autocomplete="off"` fields (`toolkit/components/sessionstore/SessionStoreUtils.cpp:545-567`),
  and no `contenteditable` content (none is collected in that file, checked by search). What
  the page held only in script (an unsent chat message in an editor that does not use a form
  field, a paused video's position, an open WebSocket) is lost; the page starts again from its
  URL.
- **A woken tab has a new browser id.** The lazy browser is replaced by a new one when the tab
  is inserted again, and a new top-level browsing context gets a new `browserId`
  (`docshell/base/BrowsingContext.cpp:489`). Checked by reading, not by a test.

### When a tab was last used

- `tab.lastAccessed` is set when the tab element is created (`content/tab.mjs:172-173`) and when
  the selection changes, for the old and the new tab (`Tabbrowser.sys.mjs:2079-2081`). The
  selected tab of every window reports the current time (`content/tab.mjs:369-371` and 479-481:
  it stores `Infinity`). Nothing else updates it.
- A pane of a split that is on screen but not focused is not the selected tab, so its
  `lastAccessed` stays at the moment focus left it, however long it stays on screen. Hidden
  tabs in other workspaces and hidden splits keep the time they were last selected.
- SessionStore saves `lastAccessed` with the tab, so a restored tab keeps its time.

### Firefox's low-memory unloader

- `TabUnloader` (`browser/components/tabbrowser/TabUnloader.sys.mjs`) is registered at idle
  startup (`browser/components/BrowserComponents.manifest:204`). It never unloads a tab that is
  selected or has the `undiscardable` attribute (lines 53-59; `content/tab.mjs:315-325`), plays
  sound, is in Picture-in-Picture, uses WebRTC streams or peer connections, or is private
  (lines 32-40, 69-96). A pinned tab only weighs more (line 38). Tabs used in the last
  `browser.tabs.min_inactive_duration_before_unload` milliseconds (600000, 10 minutes,
  `browser/app/profile/firefox.js:1226`) are skipped (lines 249-255). It unloads one tab per
  low-memory signal, without `force` (line 336), and only when `browser.tabs.unloadOnLowMemory`
  is true (line 184). It does not know about panes: a non-selected pane on screen can be
  unloaded.
- `browser.tabs.unloadOnLowMemory` is true on macOS and Windows and false elsewhere
  (`firefox.js:1218-1222`). The pref is the only thing missing on Linux: low-memory detection
  exists there. `xpcom/base/AvailableMemoryWatcherLinux.cpp` polls `/proc/meminfo` every 5
  seconds (every second while memory is low, lines 165 and 169), counts memory as low when
  `MemAvailable` is at most 5 % of `MemTotal` or under 200 MB (lines 285-302;
  `browser.low_commit_space_threshold_percent` and `_mb`, `StaticPrefList.yaml:1832-1845`), then
  asks the unloader for one tab (line 381). It stops polling while the user is inactive (lines
  503-507). No reason for the Linux default was found in the source.

### Vimma

- **Panes.** `split/PaneView.mjs` listens for `TabBrowserDiscarded` (lines 300-304). When a tab
  of the split on screen is discarded, it gives the tab a browser back at once
  (`#onBrowserDiscarded`, lines 1208-1215, through `#asCurrent` and `#wake`, lines 1172-1181 and
  1226), so discarding a pane on screen only reloads it. A hidden split keeps its discarded tabs
  lazy, named by their workspace uuid, until it shows (issues #1318, #1332).
- **PaneView's other "asleep".** `#asleep` and `#keepAsleep` (lines 1460-1479) deactivate the
  docshell of zoomed-away and hidden panes, which stops their rendering but keeps them loaded.
  That is a different state from this spec's sleep.
- **Agents.** Agent tools name a tab by its `browserId` (`ctl/agent-tabs.mjs:136`). Listing
  agent tabs with names gives a lazy tab a browser, and a read loads it in the background
  ([vimma-mcp](vimma-mcp.md), B2; `ctl/agent-tabs.mjs:124-133`). `AgentGate.connections`
  (`host/AgentGate.sys.mjs:575`) lists the open agent connections.
- **`vimma-ctl state`** names a lazy tab by its workspace uuid until it loads
  (`ctl/VimmaControl.sys.mjs:469`, `stateTabId`) and reports it `loading: false` without
  touching its browser (line 484, `tabLoading`).
- **Config.** `[sites."<host>"]` accepts `insert` and `unbind` today (`config/config.mjs:239`,
  `SITE_KEYS`, validated at 746-775) and is matched with `matchSiteRule`
  (`keys/editable.mjs:292`): a host covers its subdomains and the most specific table wins.
  There is no `[tabs]` table. `ConfigHost` re-reads the file on a poll and on `:source`
  ([m5-config-load](m5-config-load.md)).
- **Workspaces.** [m3-workspaces](m3-workspaces.md) (Research, "Memory") left unloading hidden
  tabs to a later spec; this is that spec.

## Design

1. **Sleep is Firefox's discard, not a new state.** Vimma calls `prepareDiscardBrowser` and then
   `discardBrowser(tab, false)`, because that is the unload Firefox's own unloader, session
   restore and the tab strip already handle: the tab keeps its place, title, icon and history,
   and selecting it restores it. Rejected: closing the tab and keeping a placeholder, because it
   loses back and forward history and breaks every place that holds the tab (workspaces, panes,
   agent ownership).
2. **One check every 5 minutes, not a timer per tab.** A single interval in
   `services/TabSleep.sys.mjs` walks every tab, so that the cost is one pass over a few hundred
   tabs every 5 minutes and nothing has to be rescheduled when a tab is selected. A tab sleeps
   between `sleep_after` and `sleep_after` + 5 minutes after it was last seen, which is precise
   enough for a limit counted in hours. Rejected: a timer per tab, because each selection would
   cancel and restart one, and a hundred timers do the same work as one pass.
3. **The decision is a pure function in core.** `planSleep({ now, sleepAfterMs, tabs, sites })`
   in `packages/vimma-core/src/workspaces/tabsleep.mjs` takes plain facts per tab (last seen, on
   screen, pinned, sound, Picture-in-Picture, sharing, private, agent tab, agent connected, URL,
   loading, asleep) and returns the tabs to put to sleep and, for each kept tab, the first rule
   that keeps it. The host gathers the facts and calls Firefox, so that every rule is tested
   with vitest, and `:sleep` and the automatic check use the same rules.
4. **"Last seen" is `lastAccessed`, or the last check that found the tab on screen.** The host
   keeps a `WeakMap` from tab to the time of the last check that found it on screen, and a tab's
   last seen is the later of that and `tab.lastAccessed`, because `lastAccessed` changes only on
   selection (Research): a pane watched for three hours without focus would otherwise sleep at
   the first check after the user leaves its split. The map is not saved; after a restart only
   loaded tabs can sleep, and those were selected or shown after the restart.
5. **Every pane of the current split stays awake, zoomed-away panes included.** A tab of the
   split a window currently shows is skipped, whether or not the window is visible, because
   PaneView gives such a tab its browser back as soon as it is discarded (Research), which
   would turn a sleep into a reload. Hidden splits and other workspaces sleep like any other
   tab; PaneView already keeps their discarded tabs lazy until they show.
6. **Firefox's protections, kept and extended.** Sound, Picture-in-Picture, WebRTC streams or
   peer connections and private windows keep a tab awake, as they do for Firefox's unloader
   (`TabUnloader.sys.mjs:32-40`), because unloading them stops something the user is using.
   Vimma reads the same signals (`tab.soundPlaying`, `tab.pictureinpicture`,
   `webrtcUI.browserHasStreams`, `hasActivePeerConnections`) instead of importing Firefox's
   method table, which the module does not export. Pinned tabs never sleep on their own,
   because a pinned tab is a page kept open on purpose, usually mail or chat that should keep
   notifying; `:sleep N` can still put one to sleep (decision 14). Rejected: sleeping them
   like other tabs with `sleep = false` per site for the ones that must stay, because pinning is
   already the user's way of saying "keep this", and a second rule for the same wish is one
   more thing to set.
7. **Private tabs never sleep.** The private workspace follows Firefox's unloader, which never
   unloads a private tab (`TabUnloader.sys.mjs:39`), so that a private page is never reloaded
   behind the user's back, and because the private workspace is meant to be short-lived.
   Rejected: sleeping them too, because the gain is small and a private page that has to be
   reloaded may need its login again.
8. **The agent workspace stays awake while an agent is connected.** While
   `AgentGate.connections` is not empty, the agent workspace's tabs are skipped, because agents
   name tabs by browser id and a woken tab gets a new one (Research): a tab put to sleep between
   two calls would vanish from the agent's view. With no agent connected they sleep like other
   tabs, and the next agent lists them with fresh ids ([vimma-mcp](vimma-mcp.md), B2). Rejected:
   protecting only while a request runs, because ids must stay valid between requests of one
   session.
9. **Only web pages sleep.** A tab sleeps only when its URL is `http:`, `https:` or `file:`,
   because the `about:` pages are Firefox's and Vimma's own UI: most of them run in the parent
   process, which `discardBrowser` refuses anyway (Research), and the others (the start page, a
   reader view) cost little and keep state that is not in session history, such as a setup step
   in progress. PDFs opened from the web are `http:` or `https:` and sleep.
10. **Pages that would ask stay awake, without asking.** The discard is not forced, so a page
    whose `beforeunload` handler would prompt, or that has a dialog open, keeps its tab awake
    and nothing is shown (Research, "`beforeunload`"). This is the only signal of unsaved work a
    browser has; a page without the handler keeps the text of its form fields through session
    restore, and loses what it held only in script. Rejected: forcing the discard after a
    prompt, as Firefox's "Unload Tab" does, because a prompt from a tab the user is not looking
    at, at an arbitrary time, is worse than keeping the tab loaded.
11. **The time is in minutes, generous by default.** `[tabs] sleep_after` is an integer number of
    minutes, `0` (off) or 5 to 10080 (a week), default `120`, because most tabs a user comes
    back to are reopened within the hour, while a tab unseen for two hours has usually been left.
    A limit under 5 minutes would make tabs sleep between two checks of one task. Rejected:
    seconds, because no useful value needs them; a boolean plus a fixed time, because how much
    to keep loaded depends on the machine.
12. **The site rule is a boolean.** `[sites."<host>"] sleep = false` keeps a site awake, because
    the need is "this site must keep running" (a chat, a dashboard, a music player between
    tracks). A per-site number of minutes was rejected, because nothing asks for it and it can be
    added later without breaking `false`.
13. **Changes apply at the next check and wake nothing.** `TabSleep` reads `sleep_after` and the
    site rules from the config in force at each check, so a reload needs no extra code; setting
    `0` stops the interval and setting a value starts it. No tab is woken by a config change,
    because waking means loading pages the user did not ask for.
14. **`:sleep` uses the same rules, without the time.** `:sleep`, `:sleep all` and `:sleep N`
    call `planSleep` with the time rule off, so that by hand and on its own never disagree about
    what is safe. A tab named by number ignores its pin and its site rule, because naming one tab is an explicit
    choice; it still respects on screen, sound, sharing, private, agent and
    `beforeunload`, because those protect something the user may not have in mind. The current
    tab is refused rather than switched away from, because `:sleep` should never move the user.
    The name follows the issue's wording and Vimma's "asleep"; Vim's `:sleep` (wait N seconds)
    has no use in a browser. Rejected: `:unload` and `:discard`, because the guide calls the
    state "asleep" and one word should name it.
15. **No default key in normal mode; `z` in the side panel.** `tab.sleep` has a config name and
    no key, because putting tabs to sleep by hand is occasional and every free prefix key is
    worth more elsewhere. `panel.sleep` gets `z` in `[modal.panel]`, because the side panel is
    where several tabs are marked at once, `z` is free there, and it reads as "zzz". Rejected:
    no panel key, because marking tabs and then typing `:sleep N` for each defeats the marks.
16. **Asleep means "no loaded page", whoever unloaded it.** The tab line, the side panel and
    `vimma-ctl state` show every lazy tab as asleep, whether a restart, Vimma or Firefox's
    unloader left it so, because for the user they are the same: no memory used, a reload on
    select. Firefox's `discarded` attribute is not used, because it is set only by a forced
    discard (Research).
17. **Muted colour, no icon.** A sleeping row keeps its text and width and only takes
    `--vimma-fg-dim`, so that the line does not reflow when a tab wakes and the look follows the
    theme, as every other Vimma surface does. `--vimma-fg-dim` is the theme's muted text: it is
    made readable on every surface Vimma draws text on, the selected row included
    (`packages/vimma-core/src/config/theme.mjs`, `readable`). Rejected: `--vimma-muted`, the
    theme's border colour, because it is not a text colour (Vimma's dark palette draws it
    `#234040` on `#050c0d`, far under WCAG's 4.5:1) and the chrome's CSS may colour text only
    with the text tokens (`tools/test/chrome-css.test.ts`, [m7-a11y](m7-a11y.md)). The
    accessible description carries the state for screen readers (WCAG 1.4.1,
    [m7-a11y](m7-a11y.md)). Rejected: a `z` marker, because it
    takes a column from every title in the narrow tab line.
18. **`state` gains `asleep`, without a version bump.** `vimma-ctl state` adds `asleep: true` to a
    sleeping tab, read without touching the browser as `loading` is, because clients ignore
    fields they do not know, as for `loading` and `panes`
    ([m0-control-protocol-and-vimma-ctl](m0-control-protocol-and-vimma-ctl.md), "state"). No
    control command puts a tab to sleep; a script uses `vimma-ctl send-keys ':sleep 3<CR>'`.
19. **One word, one meaning.** PaneView's `#asleep` and `#keepAsleep`, which only deactivate a
    docshell, are renamed `#deactivate` and `#keepInactive` in the first slice, so that "asleep"
    in the code means what it means in the guide.
20. **Behind a feature pref until the last slice.** `vimma.feature.tabSleep` (default `false`)
    gates the check, `:sleep`, the panel key, the muted rows and `state.tabs[].asleep`, because
    the feature lands over several pull requests and `main` must stay releasable
    (`CONTRIBUTING.md`, "Unfinished features"). The tests set it, and set
    `vimma.tabs.sleepCheckMs` (default 300000) to run checks in milliseconds; the host also exposes `TabSleep._check(now)` so a test can move the clock.
    Slice 4 removes the pref before slice 2 lands, because the time limit, the muted rows and
    low-memory unloading are whole without `:sleep`, which only adds a way to do the same by
    hand; slice 2 then lands without a pref and stops at ready for its default key.
21. **Firefox's low-memory unloader is on, and respects Vimma's rules.** Vimma sets
    `browser.tabs.unloadOnLowMemory` from `[tabs] sleep_on_low_memory` (default `true`) in
    `TabSleep`, because the time limit protects against slow growth while only the low-memory
    signal protects a machine about to swap, and Linux already has the detection (Research).
    `TabUnloader` reads the pref at each signal (`TabUnloader.sys.mjs:184`), so a config change
    applies without a restart. Since the unloader knows nothing of panes or agents, `TabSleep`
    keeps the `undiscardable` attribute (`content/tab.mjs:315-325`), which the unloader honours
    (lines 53-59), on every pane of each window's current split and, while an agent is
    connected, on the agent workspace's tabs, updated at each check and when the split shown or
    the agent connections change, and on an agent's tab as it opens; otherwise it would unload a
    pane that PaneView reloads at once (seen in the test: a loop of unload and reload every few
    milliseconds), or an agent's tab under its id. The pref is set on the default branch, because
    then nothing is written to `prefs.js`, a value the user sets in `about:config` still wins, and
    Firefox's own default comes back when `vimma.feature.tabSleep` is off. `TabSleep` clears only
    the marks it set, remembered by each browser's permanent key, because an add-on can set the
    same attribute (`autoDiscardable: false`) and Firefox moves the key and the attribute together
    when a tab changes window; an add-on's mark set while Vimma's is already there is cleared with
    it, which loses nothing an add-on could not already do with `tabs.discard`. The marks follow
    the pref in force, not the config key, because a value set in `about:config` turns the
    unloader on all the same. An enterprise policy that locks the pref wins, since Firefox does
    not change the default of a locked pref; an unlocked policy default is replaced by the
    config's value. Its other rules (sound, Picture-in-Picture, WebRTC, private)
    already match decision 6. Rejected: leaving it off as Firefox does on Linux, because no
    reason for that default was found and a sleep limit counted in hours cannot help a sudden
    spike; setting it in `firefox-branding.js`, because the config key could then not turn it
    off.
22. **The default time is 120 minutes.** Decision 11's value, kept after weighing 60 and 240,
    because 60 reloads tabs a user returns to after a long meeting, and 240 leaves most of a
    working day's tabs loaded.
23. **`z` takes the marks only once they are the user's.** With marks that differ from the
    split's panes (an open `V` range is marked first), `z` puts the marked tabs to sleep; else
    the highlighted row's tab. A split's panes start marked (side-panel-unsplit) and are on
    screen, so taking them would refuse every tab and never the one the highlight is on. The
    marks are spent, as `Enter` spends them, and go back to the panes; the highlight stays on
    its row, which turns muted in place, and the panel stays open, as after `x`. Each tab is
    said by its row number, the one `4 Enter` uses. Rejected: moving the highlight down after
    `z`, as `x` does, because the row stays where it was and moving would hide the result. A
    row's id is its browser's panel, which the discard takes away, so a refresh that finds the
    highlighted id gone, and in its place a row new to the list that is asleep now, was awake
    before and has the same name, keeps the highlight there instead of going back to the active
    tab; a tab closed as another opens fails that test and is not mistaken for it.
24. **The messages name what happened to each tab.** `:sleep N` and a lone `z` say
    `Tab 4 asleep`, `Tab 4 is asleep already`, `Tab 4 closed`, `Tab 2 is on screen` or
    `Tab 4 stays awake: <reason>`; several tabs (`:sleep`, `:sleep all`, `z` on marks) are
    reported as `N tabs asleep; M stay awake: <the most common reason>`, on a tie the one
    Behaviour 2 lists first (with the start page beside the tab on screen, "on screen" is the
    one the user is looking at), the tabs that were asleep already or closed left out of both
    counts. A tab Firefox refuses after the plan (a page that would ask before leaving, or a
    dialog over it) reads `it would ask before leaving`; a tab that closed during the flush is
    `closed`, and one that something else (the check, Firefox's unloader) put to sleep during it
    is asleep already, because neither stayed awake for its page. `:sleep N` past the last
    tab says `no tab N (this workspace has M)`, as `:tab N` does. `:sleep` in any form, and `z`,
    in a private window say `Private tabs do not sleep`, because a private window has no other
    workspaces to reach and its own tabs never sleep.
25. **By hand, the flushes run together.** `TabSleep.sleepTabs` flushes the session state of
    every planned tab at once and then discards each, because `:sleep all` over a hundred tabs
    would otherwise wait for a hundred flushes one after the other; the check, which nobody
    waits for, keeps flushing one at a time.

## Security and privacy

No new surface beyond the agent workspace. Sleeping only unloads pages the user opened, through
Firefox's own discard, and never sends anything anywhere; waking loads the same URL the tab
already showed. The rules come from the user's own `config.toml`.

- **Agent tabs.** Decision 8 keeps agent tabs awake while an agent is connected, so an agent
  never loses a tab id in the middle of a session. Waking an agent tab is done only by the agent
  tools that already wake lazy tabs, after the user's answer ([vimma-mcp](vimma-mcp.md), B2).
- **Private windows.** Private tabs never sleep (decision 7), and `state.tabs[].asleep` names no
  page, so a private window gains nothing a script could read about its pages.
- **Unsaved input.** A page that registers `beforeunload` is never unloaded (decision 10). Form
  text kept for restore is SessionStore's existing, unchanged behaviour, with passwords left
  out by Firefox.

## Tests

vitest, `packages/vimma-core/test/tabsleep.test.ts` (`planSleep`):

- `a tab unseen longer than sleep_after sleeps; one seen within it stays`
- `sleep_after 0 plans nothing`
- `last seen is the later of lastAccessed and the last on-screen check`
- `on screen, pinned, sound, picture-in-picture, sharing, private and loading keep a tab awake`
- `agent workspace tabs stay awake only while an agent is connected`
- `only http, https and file pages sleep`
- `a site with sleep = false stays awake, its subdomains too; the most specific table wins`
- `a tab already asleep is not planned again`
- `by hand: the time rule is off`
- `by number: pin and site rule are ignored; on screen, sound, sharing, private and agent are not`
- `each kept tab reports the first rule that keeps it`

vitest, `packages/vimma-core/test/config.test.ts`:

- `[tabs] sleep_after accepts 0 and 5 to 10080, and rejects other numbers and types`
- `[tabs] sleep_on_low_memory accepts a boolean and rejects other types`
- `[sites."<host>"] sleep accepts a boolean and rejects other types`
- `defaults.toml sets [tabs] sleep_after = 120`

vitest, `packages/vimma-core/test/cmdline.test.ts`:

- `:sleep, :sleep all and :sleep N parse to tab.sleep with their scope`
- `:sleep with any other argument is an error that names the forms`

vitest, `packages/vimma-core/test/tabsleep.test.ts` ("sleep messages") and `sidepanel.test.ts`
("panel.sleep"):

- `:sleep reports the count and, when some stayed awake, how many and the most common reason`
- `:sleep N says the tab is asleep, on screen, asleep already, or what keeps it awake`
- `without marks, the highlighted row's tab; the highlight stays`
- `with a split and its panes still the marks, the highlighted row's tab`
- `Given the highlighted tab is listed under a new id in the same place, then the highlight stays
on its row`
- `Given the highlighted tab closed as another opened, then the highlight goes to the active tab`
- `a tab closed while it was being put to sleep is named as closed, and left out of a report`

vitest, `packages/vimma-core/test/tabline.test.ts` and `sidepanel.test.ts`:

- `a sleeping tab's item is marked asleep and keeps its width`

mochitest, `tests/browser/browser_vimma_tab_sleep.js` (feature pref on, `TabSleep._check(now)`
with a clock moved past `sleep_after`, `fixture:` pages served by the test server):

- `a background tab unseen past sleep_after is discarded and keeps its history and scroll`
- `selecting a sleeping tab restores its page, scroll position and typed field text`
- `the selected tab and every pane of the shown split stay loaded, zoomed-away panes included`
- `a pane watched without focus does not sleep at the first check after its split is hidden`
- `a hidden split's tabs sleep and wake when the split is shown`
- `a pinned tab, a tab playing sound and a private window's tabs stay loaded`
- `a page with a beforeunload handler and user input stays loaded, and no prompt is shown`
- `an about: page stays loaded`
- `[sites."<host>"] sleep = false keeps that host's tab loaded`
- `sleep_after = 0 stops the check; a new value starts it at the next config read`
- `a download started from a tab continues while the tab sleeps`
- `the interval set by vimma.tabs.sleepCheckMs runs a check`

mochitest, `tests/browser/browser_vimma_tab_sleep_command.js`:

- `:sleep puts the workspace's other tabs to sleep and reports the count and a reason`
- `:sleep all reaches every workspace of every window`
- `:sleep N sleeps that tab; :sleep on the tab on screen refuses` (a pinned tab named by its
  number is planSleep's "named" mode in vitest: a window with workspaces unpins its tabs)
- `panel.sleep sleeps the highlighted or the marked tabs`
- `sleep keeps the shown split's panes awake`
- `a tab closed or put to sleep during the flush is not blamed on its page`
- `:sleep in a private window says private tabs do not sleep`

mochitest, `tests/browser/browser_vimma_agent_tab_sleep.js`:

- `agent workspace tabs stay loaded while an agent is connected, and sleep after it leaves`
- `an agent listing a sleeping agent tab wakes it with a new id`

mochitest, `tests/browser/browser_vimma_control_state_read.js` and the contract fixtures in
`tests/contract/control/v1/`:

- `state lists asleep: true for a sleeping tab and does not load it`

e2e, `tests/e2e/scenarios/issue-1404-tab-sleep.json`: the tab line (`[ui] tabline = "always"`)
and the side panel with one sleeping and two loaded tabs, in the Vimma theme and an Omarchy
theme; baselines in `tests/e2e/baselines/`.

mochitest, `tests/browser/browser_vimma_low_memory.js` (Linux) brings Firefox's own memory watcher
to low memory by raising `browser.low_commit_space_threshold_percent` to 100, with
`nsIAvailableMemoryWatcherTestingLinux` (`xpcom/base/nsIAvailableMemoryWatcherTestingLinux.idl`)
for the pressure file, so the real `TabUnloader` runs:

- `sleep_on_low_memory_turns_firefoxs_unloader_on_and_off`: on by default, off with
  `sleep_on_low_memory = false`, independent of `sleep_after`, never in `prefs.js`, and Firefox's
  default with the feature pref off
- `low_memory_unloads_other_tabs_but_never_a_shown_pane_or_an_agents_tab`
- `the_mark_follows_the_split_the_agent_and_the_config`: a hidden split's tabs and a disconnected
  agent's are unmarked, an add-on's mark stays

## Docs and changelog

The implementing pull requests add:

- `docs/guide.md`: a "Sleeping tabs" section under the tabs chapter (what sleeps, what never
  does, what is kept and lost, `[tabs] sleep_after`, `sleep_on_low_memory`, `sleep = false` per site, `:sleep` and its
  forms, the muted rows); `:sleep` in the command table; `sleep` in the `[sites]` key list; the
  `asleep` field in the `vimma-ctl state` section.
- `packages/vimma-core/defaults.toml`: a commented `[tabs]` table with `sleep_after = 120` and
  `sleep_on_low_memory = true`, and
  `sleep = false` in the commented `[sites]` example.
- `docs/bindings.md` and `docs/bindings.json` (generated): `sleep_tabs`, and `z` for
  `panel.sleep`.
- [vimma-mcp](vimma-mcp.md) B2 and [m3-workspaces](m3-workspaces.md) "Memory": a "Since changed"
  note pointing here.
- Changelog, from the last slice's commit subject: "feat(tabs): put tabs to sleep after two hours
  unseen".

## Delivery

Slices 1, 3 and 5 merge when green and verified, behind `vimma.feature.tabSleep`. Slice 2 stops
at ready for the maintainer, because it adds a default key, and slice 4 does too, because it
turns the feature on for every user; both with notes on how to try them. Slice 5 merges before
slice 4. Slice 4 may land before slice 2 (decision 20).

1. **Core rules and the check.** `planSleep`, `[tabs] sleep_after` and `[sites] sleep` in the
   config validator and `defaults.toml` (commented), `services/TabSleep.sys.mjs` with the
   interval, the last-seen map and the protections, the PaneView rename (decision 19), the test
   prefs and `browser_vimma_tab_sleep.js` and `browser_vimma_agent_tab_sleep.js`.
2. **By hand.** `:sleep` and its forms, `tab.sleep`, `panel.sleep` on `z`,
   the messages, `browser_vimma_tab_sleep_command.js`.
3. **Showing it.** The muted rows in the tab line and the side panel with their accessible
   description, `state.tabs[].asleep` with its contract fixture, the e2e scenario and baselines.
4. **Turn it on.** Remove `vimma.feature.tabSleep`, uncomment `[tabs] sleep_after = 120` in
   `defaults.toml`, the guide section, the "Since changed" notes, status `implemented` (landed
   before slice 2, the status note names slice 2 instead).
5. **Low-memory unloading.** `[tabs] sleep_on_low_memory` in the config validator and
   `defaults.toml`, `TabSleep` setting `browser.tabs.unloadOnLowMemory` from it and keeping
   `undiscardable` on the tabs decisions 5 and 8 protect (decision 21),
   `browser_vimma_low_memory.js`.

## Open questions

None. Decisions 6 (pinned tabs), 15 (the side panel's `z`), 21 (low-memory unloading on) and 22
(120 minutes) record the answers to the four questions asked on #1404.
