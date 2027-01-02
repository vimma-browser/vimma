# Spec: startup-lazy-modules

Status: implemented (deliveries 1 to 5 and 7; delivery 6 dropped, decision 8) · Area: chrome (`src/browser/base/content/vimma/vimma.js`, `about/`,
`host/VimmaHost.sys.mts`, `host/host-services.mts`, `ctl/VimmaControl.sys.mts`,
`host/control-ops.mts`, `workspaces/WorkspaceRouter.sys.mts`, `updates/`, `tutor/`, `setup/`,
`agent/`, `services/ApiHost.sys.mts`, `services/ApiRecorder.sys.mts`,
`config/BookmarksFile.sys.mts`), tests (`tests/browser/`, `tools/layering/`), docs
(`docs/security/`, `ARCHITECTURE.md`, `CONTRIBUTING.md`) · Upstream patches: none · ADR:
[ADR-026](../adr/026-module-layering.md) (the layers stay as they are)

Issue: [#2738](https://github.com/vimma-browser/vimma/issues/2738)

## Summary

Vimma's window opens sooner, because the window script loads only the modules the first paint
needs: key capture, the status bar and tab line, the theme and the workspaces. Everything a
window does not use until later (the about pages, the agent, the control socket, recorded APIs,
the bookmarks file, updates, the tutor and the first-run setup) loads when it is first used or
once the window is up. A test holds the number of modules loaded before the first paint, so that
a new static import cannot quietly bring them back.

## Problem

Vimma starts slower than the Firefox it is built on, and most of the difference is its own window
script. Measured on Linux under Xvfb with a warm profile, 20 launches a configuration, medians
(Firefox 162.0.2; the machine ran other jobs, so the absolute numbers are high and the
differences are what counts):

| Configuration                                                 | First paint |
| ------------------------------------------------------------- | ----------- |
| Firefox 162.0.2                                               | 950 ms      |
| Vimma 0.1.35, release build                                   | 1270 ms     |
| Artifact build (Firefox's optimised binaries, Vimma's chrome) | 1186 ms     |
| The same artifact build with `vimma.js` skipped               | 954 ms      |

On a quiet machine the same comparison is about 365 ms for Firefox and about 555 ms for the
release build.

`vimma.js` is the script `browser.xhtml` runs in its head, synchronously, before the window can
paint. Timed with temporary `performance.now()` probes it took about 116 ms, and about 92 ms
since #2733 moved two pieces of work out of it. Of that:

- **About 65 ms is importing modules.** 299 of Vimma's modules (7.1 MB of source) are loaded
  before the first paint. `vimma.js` imports `about/AboutVimma.sys.mjs` to register `about:vimma`,
  and that module statically imports the control server, `ApiHost` (260 KB), the update client,
  the search host and the host (`about/AboutVimma.sys.mts`, its import block). `VimmaHost` itself
  statically imports `ApiHost`, `ApiRecorder`, `VimmaUpdates`, the agent gate and the agent UI
  (`host/VimmaHost.sys.mts`, its import block). `vimma.js` also imports `AgentChat`, `AgentCli`,
  `AgentKeys` and `AgentDownloads` only to hand them to the host (`HostServices.provide`).
- **31 ms is `WorkspaceRouter`**, imported at `browser-before-ui-startup` through its category
  line in `jar.mn`, before any window exists.
- **The first start after each update costs about 240 ms more:** `vimma.js` took 359 ms against
  116 ms. A new build ID makes Firefox ignore the startup cache (Research), so every module is
  compiled from source again, and the cost follows the amount of source loaded.

Session restore is not a cause: `browser.sessionstore.restore_on_demand` works in Vimma, and the
tabs of hidden workspaces load nothing at start.

A user who never opens `about:vimma`, never turns on the control socket and never talks to an
agent pays for all of them at every start.

## Behaviour

1. Every key, command, page and control-socket command **must** behave as before: the change
   moves when a module loads, not what it does.
2. In a build's first window, the number of Vimma modules (`chrome://browser/content/vimma/…`)
   loaded before the first paint **must not** exceed the number recorded in the ratchet
   (Design, decision 7).
3. Before the first paint, no module of `about/` other than the registrar, and no module of
   `agent/`, `ctl/` (except what decision 6 keeps), `updates/`, `tutor/` or `setup/`, nor
   `services/ApiHost.sys.mjs` or `config/BookmarksFile.sys.mjs`, **must** be loaded.
   (Since changed: `config/BookmarksFile.sys.mjs` still loads before the first paint, because `ConfigHost`, which stays eager (decision
   2), builds the bookmarks file as it loads and feeds it every read of `config.toml`; no delivery
   moved it. The other modules this behaviour names load after the first paint, and the two
   ratchet tests check it.)
4. `about:vimma`, `about:vimma-whatsnew`, `about:vimma-tutor` and `about:vimma-setup` **must**
   resolve from the first window's start: typed into the address bar, opened by their commands,
   and as session-restored tabs.
5. With `vimma.control.enabled` or `vimma.mcp.enabled` set at start, the control server **must**
   be listening no later than it is today: once the first window has finished its delayed
   startup.
6. A discovery file left by a crash **must** be removed at start, whatever the prefs say
   (`docs/security/01-control-socket.md`, S6), before the server can write a new one.
7. `:control on <minutes>` **must** still end on time across a restart: its timer is armed before
   the server listens.
8. The agent workspace's pages **must** be guarded (no permission prompt, no pop-up, guarded
   downloads and external protocols) before any of them loads, session-restored tabs included.
9. The update check **must** run when it is due, a few seconds after the first window is ready,
   and the first-run welcome **must** show on a new profile's first start.
10. When a lazily loaded module fails to load, the command that needed it **must** fail with an
    error notice (a control-socket command with an error reply), and key capture, the status bar
    and every other command **must** keep working.

## Research

Checked against the engine tree of Firefox 162.0.2 and Vimma's `main` at #2733.

- **`ChromeUtils.defineESModuleGetters`** defines a getter that imports the module synchronously
  on first access. Vimma's modules already use it for Firefox's own modules (for example
  `about/AboutVimma.sys.mts`, the `lazy` object), so the pattern and its typing (`Lazy<…>`) exist.
- **The startup cache and a new build.** `toolkit/xre/nsAppRunner.cpp:6126` calls
  `StartupCache::IgnoreDiskCache()` when the profile's `compatibility.ini` does not match the
  running build, which is the case on the first start after an update. Modules are then compiled
  from source (`js/xpconnect/loader/mozJSModuleLoader.cpp:889` onward reads the preloader cache
  or the startup cache when it can).
- **Listing loaded modules.** `Cu.loadedESModules` (`js/xpconnect/idl/xpccomponents.idl:789`)
  lists the URLs of the ES modules loaded so far; its comment says it is for startup testing.
  Vimma's modules are all ES modules, so `Cu.loadedJSModules` adds nothing for them.
- **Firefox's own startup recorder is not available.** `browser/components/StartupRecorder.sys.mjs`
  snapshots `Cu.loadedESModules` at each startup phase when `browser.startup.record` is true, but
  the component exists only in Nightly, Developer Edition and debug builds
  (`browser/base/content/test/browser-performance/browser_startup.js:136-147`). Vimma's builds
  are none of these, so the ratchet takes its own snapshot. The recorder uses `document-shown`
  as the first-paint notification on Linux and `xul-window-visible` elsewhere
  (`StartupRecorder.sys.mjs:27-31`).
- **The control server already waits.** `VimmaControl.init` only removes a stale discovery file
  and watches the prefs; the server starts once the first window has finished its delayed startup
  (`ctl/VimmaControl.sys.mts`, `init`). Nothing of it is needed before the first paint.
- **About pages register a factory at run time.** `AboutVimma.register` calls
  `nsIComponentRegistrar.registerFactory` with an object that answers `getURIFlags` and
  `newChannel` (`about/AboutVimma.sys.mts`). Only `newChannel` needs the page's code.
- **Import edges are already parsed and classified.** `tools/layering/scan.ts` (`importsOf`)
  reads every module's imports for the layering check and marks each as eager (followed when the
  importer loads) or lazy (ADR-026, decision 2), so the set of modules reachable from `vimma.js`
  through eager imports can be computed without a browser. The same decision counts a lazy import
  of a higher layer as a breach, so laziness does not let `host/` name `agent/`.
- Not checked: how long the first use of each lazily loaded module takes (decision 14), and
  whether a recording of `ApiRecorder` can be active at start (delivery 5 checks it before moving
  its `init`).

## Design

1. **Three load points.** Each module loads at one of three points, because a module's cost
   should fall where its first use is. _Eager_: imported by `vimma.js` before the first paint.
   _After startup_: imported in one step that runs once per process after the first window's
   `browser-delayed-startup-finished`, from an idle callback, for work that must happen at every
   start but that no user sees before the window is up. _First use_: imported by the code path
   that needs it. Rejected: importing everything from an idle callback after startup, because it
   moves the cost instead of removing it, and a user who never uses the agent still pays for it.
   (Since changed: the after-startup step runs as the window's delayed startup ends, in a
   callback of its `delayedStartupPromise`, not from an idle callback, because behaviour 5 wants
   the control server listening no later than before, when it started at that moment; the
   conversations alone still load from an idle callback. Each window runs the step: its parts
   are once per process, so a later window's step only watches that window, and a first window
   closed before its delayed startup leaves the step to the next one. A part that fails is logged
   and the others still run, as behaviour 10 asks.)
2. **What stays eager.** Key capture and dispatch (`host/VimmaHost.sys.mts` with the dispatcher,
   keymap and key notation of `core/`), the status bar, tab line and toolbar (`ui/`), the theme
   (`ui/theme-host.mts`, `omarchy/OmarchyHook.sys.mts`), the workspaces (`WorkspaceStore`,
   `WindowWorkspaces`, the command-line part of `WorkspaceRouter`), the split panes
   (`split/PaneView.mts`), the page actors' registration (`actors/VimmaActors.sys.mts`),
   `ConfigHost` (which reads `config.toml` asynchronously) and the services that set a default
   before a page loads (`AppLauncher`, `MozillaServices`, `WakeLock`, `ViewedDownloads`,
   `Passwords`, `StartPage`, `UrlbarRows`). They stay because the first paint draws them, the
   first key press needs them, or Firefox asks them a question while it opens the first tab (the
   workspace of a new tab, the new-tab page, the password setting). A window that painted without
   its status bar and drew it a frame later would flicker, and a key pressed before its handler
   loaded would reach the page.
3. **The about pages register through one light module.** A new `about/about-pages.sys.mts`
   registers the four factories. It holds each page's contract ID and URI flags as constants and
   imports the page's own module in `newChannel`, with a dynamic `import()` or a lazy getter. It
   imports nothing else of Vimma. The registration must exist before the first navigation, so
   that a restored `about:vimma` tab resolves, but the page's code is only needed when a page
   loads, so the two are split. `AboutVimma.reportNow`, which `vimma.js` hands to the host for
   `:bugreport`, becomes a function that imports the module when called. Rejected: registering
   later, after startup, because a session-restored about tab would then load as an unknown
   address.
   (Since changed: a factory needs only its page's `chrome://` address, because each page's
   document imports its own module, so `newChannel` imports nothing and no factory can fail to
   load a module; `browser_vimma_about_lazy.ts` tests `:bug`'s loader instead of
   `a_page_module_that_fails_to_load_says_so`, and a rejected loader is the notice
   `browser_vimma_host_services.ts` already tests. `about/AboutWhatsNew.sys.mts` held nothing
   but its factory and is removed. The lesson `:tutor` asks for before its page has drawn waits
   in core's `tutor` module (`askLesson`) rather than in `tutor/Tutor.sys.mts`, because that
   module now loads with the page, after `:tutor` opened it, and the page may neither import the
   host nor notify a topic (`docs/security/06-chrome-ui-rendering.md`, C6); a drawn page still
   hears of each later `:tutor` through the observer topic.)
4. **Lazy getters by default, dynamic `import()` where the caller is already asynchronous.** A
   static import of a module that is not eager becomes an entry in a `lazy` object defined with
   `ChromeUtils.defineESModuleGetters`, because the getter is synchronous: the call sites keep
   their order and stay unchanged but for the `lazy.` prefix, and no synchronous key path becomes
   asynchronous. Where the caller already awaits (a page's data collection, a command that
   answers later), `await import()` is used, because it does not block the main thread on the
   first load. Types are imported with `import type`, which costs nothing at run time. Rejected:
   dynamic `import()` everywhere, because it would make key handling asynchronous in places where
   Vimma relies on handling a key before the next one arrives.
   (Since changed: a getter alone moves nothing where the host calls the module as a window
   starts, draws its status bar or takes a key, so delivery 4 moves the call as well. The agent's
   chat window (`ui/agent-chat.mts` and the eleven modules only it imports) is built when `:agent`
   first opens it: until then the host reads a closed window's answers, so a key, a redraw or a
   window that closes never builds it. The update message and question (`host/update-ui.mts`) are
   registered once the window has finished its delayed startup, because a check is due seconds
   after it; until then the line has no question open and takes no key, and `:update` loads it
   itself. `ApiHost`, `ApiRecorder` and `VimmaUpdates` stay static imports of the host until
   delivery 5: `vimma.js` and the control server import them before the first paint whatever the
   host does, and the host's status bar listens to them from its first window, so their
   listeners move with the after-startup step that starts them. The agent line
   (`host/agent-ui.mts`) stays with them, because the control server's page commands import it and
   it shows the agent gate's questions, an order delivery 5's review covers. The pickers'
   module (`ui/picker.mts`) stays, because each window builds its tab search and the other
   pickers as it starts. The ratchet goes from 310 to 297 eager modules and from 312 to 299 at the
   first paint.)
   (Since changed: delivery 5 puts `ApiHost`, `ApiRecorder`, `VimmaUpdates` and `WhatsNew` behind
   getters in the host, `ConfigHost` and the host's `*-ops` modules. The status bar reads the
   update notice and the recording marks only once `VimmaHost.afterStartup`, run by the
   after-startup step, has subscribed to them; before it neither module has started, so they
   would show nothing either. The folder `apis/`'s writer and the `[mcp] ask` reader, which
   `ConfigHost` and `host/mcp-ops.mts` hand in as they load, are held by a small module of their
   own (`services/api-hooks.mts`), because `ApiHost` no longer loads before them; it still takes
   one writer only. `ConfigHost` tells the update client and the release notes what a read
   decided, and reads `apis/`, once a window has finished its delayed startup, because a read
   that ends before the first paint would otherwise load them there; the update check waits for
   that read anyway. The agent line (`host/agent-ui.mts`) and the pickers stay: each is one or
   two modules, the agent line must be registered in a window before any agent can ask there,
   and a picker built on first use would change every picker's caller for two modules.)
5. **The host is handed loaders, not modules.** `HostServices.provide` in `vimma.js` receives
   functions that import `AgentChat`, `AgentCli`, `AgentKeys`, `AgentDownloads` and the
   `ConfigHost` commands on first call, so that handing a service over no longer loads it. The
   layers of ADR-026 are unchanged, because the host still names no module of a higher folder:
   the URLs stay in `vimma.js`. Rejected: letting `host/` import `agent/` lazily by URL, because
   it would break the layering rule that `npm run layering` checks.
   (Since changed: the loaders and their URLs are in `agent/host-loaders.mts`, which `vimma.js`
   hands over with `HostServices.provideLoaders`, because each window runs `vimma.js`: a loader
   written there would differ in each window, which the registry refuses as a second service, and
   the first window's would keep that window's global alive after it closed. The `ConfigHost`
   commands are handed over as before, because `ConfigHost` loads before the first paint
   (decision 2). Adding or removing a listener of the conversations does not load them: the host
   adds its listener at its start, and the registry passes it on when they load. A service that
   fails to load answers as an unprovided one does, which does the least (every download counts as
   an agent's, no key is known, nothing is sent), and the command that needed it says why. The
   conversations load in the after-startup step of decision 1 rather than on first use, because
   their module clears the containers a crash left (agent-chat-v2 V26) and runs `keep_days` at
   every start, whether or not the agent is used; `AgentCli` stays loaded for its own start-up
   sweep until delivery 5.)
6. **The control socket, the agent gate and the agent pages keep their order.** These are the
   rules the change must hold; each is tested (Tests) and written into `docs/security/` with the
   delivery that moves the module.
   1. The stale discovery file is removed at start whatever the prefs say, and before the server
      can write a new one (S6). The removal and the pref observers move to the after-startup
      step. The server already starts no earlier than that step, so no client can find a server
      earlier than today, and a file left by a crash stays on disk a few hundred milliseconds
      longer than today. That file names a port nobody listens on, and a process that took the
      port cannot use it, because the client checks the server's proof before it sends the token
      (S4).
   2. The token file's mode, the loopback address, the handshake and the limits (S2 to S5) are
      code inside `VimmaControl.sys.mts` and do not change; only the time its module loads does.
   3. The server's module imports the agent gate (`host/AgentGate.sys.mts`) and the agent command
      table statically, as today, so that no state exists in which the server accepts an agent
      hello while the gate is not loaded. A module the agent commands load lazily is loaded with
      a synchronous getter inside the gated call, never before the gate's decision, and a failed
      load refuses the command (behaviour 10): the gate fails closed.
   4. A gate module keeps no asynchronous `init`: whatever state it reads (grants, the MCP
      switch) is read synchronously when first asked, so that a command arriving right after the
      module loaded cannot see a half-initialised gate. The implementation checks each module it
      makes lazy for this and changes the ones that do not hold.
   5. `ControlHost.init` (the timer of `:control on <minutes>`) runs before `VimmaControl.init`
      in the after-startup step, so that an expired switch is turned off before the server reads
      it (behaviour 7).
   6. `AgentPages.init` and `AgentPages.watchWindow` (no permission prompts, no pop-ups, guarded
      downloads, external protocols and modified clicks in the agent workspace) stay eager
      (decision 11), because session restore can load an agent
      workspace's tab as soon as the window is up, and a guard that registers after the page
      started loading does not apply to it.
   7. The update client's verification code does not change; `VimmaUpdates.init` moves to the
      after-startup step, and the check still runs when due (behaviour 9). A check that ran
      before the first paint was never needed: it is scheduled a few seconds after the first
      window is ready ([update-notices](update-notices.md)).
      (Since changed: `VimmaControl.init` runs `ControlHost.init` itself, before it reads a switch,
      so that order (6.5) holds wherever the server is set up, and a failed check leaves the server
      off. The built-in agent can ask for a ticket before the step: the ticket then waits for the
      set-up, and one revoked meanwhile starts nothing, so no listener starts before a window is
      ready, and the set-up's removal of a stale discovery file (6.1) never takes the file of a
      server that a ticket started. A `vimma-ctl` started before the step finds no discovery file of
      this run, or the stale one, whose port no one listens on, and says that Vimma cannot be
      reached. `VimmaUpdates.init` times its startup check at once when a window has already
      finished its delayed startup, since the notification it waited for has passed by then (6.7);
      `ConfigHost` tells it what `config.toml` says once a window is up, and a `:update` typed
      before that waits for it, so `[updates] check = false` holds for it. `AgentConsole.init` runs
      before `VimmaControl.init`, so the agent workspace's failed requests are recorded before any
      agent can connect.)
7. **A ratchet on the modules loaded before the first paint.** Vimma takes its own snapshot,
   because Firefox's recorder is not in Vimma's builds (Research): when `browser.startup.record`
   is true, `vimma.js` loads a small test-only module that copies `Cu.loadedESModules` at the
   first-paint notification Firefox's recorder uses. A mochitest filters the copy to Vimma's
   URLs and fails when their number exceeds the number in
   `tests/browser/startup-modules.json`, or when a module of behaviour 3 is in it; the failure
   lists the modules that are new against the file's recorded list. The number only goes down: a
   delivery that removes modules lowers it in the same pull request, and raising it needs the
   reason in the commit body, as for a screenshot baseline. The pref is Firefox's own name, so no
   new pref is added, and without it the module is never loaded. Rejected: counting the modules
   at the time the test runs, because modules that earlier tests loaded would be counted, and the
   number would depend on the order of the suite. Rejected: a snapshot at the end of `vimma.js`,
   because it is blind to a module that an observer loads between the script and the paint.
8. **`WorkspaceRouter` is split in two.** The part that `browser-before-ui-startup` needs (taking
   `-vimma-from <app>` from the command line) moves to a small module that imports neither the
   routes cache nor `WorkspaceStore`; the route rules and the cache load when the first URL is
   routed or `config.toml` delivers its `[[routes]]`. The 31 ms import is paid before any window
   exists, so no later change to `vimma.js` can remove it.
   (Since changed: dropped, because the split saves nothing at the first paint. Built and measured
   against the build before it (two runs of 20 pairs of the benchmark's `warm` case), it took the
   87 modules out of `browser-before-ui-startup`, and the window was created about 5 % sooner
   (-4.7 % [-6.2, -3.0] and -5.9 % [-7.7, -4.2]). But `vimma.js` loads `WorkspaceStore`, core's
   routes and the action list before its first paint anyway (decision 2), so the same 8 to 11 ms
   moved into `vimma.js` (+40.1 % [+33.2, +45.1] and +41.8 % [+26.8, +70.4]), the first paint
   changed within the benchmark's noise (-0.9 % [-2.4, +1.1] and -1.4 % [-2.8, +0.5]), and the
   number of modules before the first paint stayed the same, because the small module replaced
   `WorkspaceRouter` in it. The split would add a module and a cached fast path for reading the
   routes to the security model for no measured gain. `WorkspaceRouter` stays one module imported
   at `browser-before-ui-startup`; a change that makes `WorkspaceStore` and the routes lazy in the
   window is what would let a split save time.)
9. **No feature flag.** Each delivery changes no behaviour and is complete by itself, so `main`
   stays releasable without one, and a flag would need both import graphs to exist side by side.

10. **The targets are 150 modules, 60 ms and 200 ms.** The work aims at no more than 150 Vimma
    modules before the first paint (299 today), and at `vimma.js` taking no more than 60 ms on a
    warm start (about 92 ms today) and 200 ms with the startup cache dropped (about 359 ms
    today). The numbers are checked after delivery 4 against what was measured. A target is set
    because the modules named in this spec are about half of the 299, and a number makes it
    clear when the work is done. Rejected: no target, with the ratchet alone, because the work
    would then have no end to measure against. Rejected: 100 modules and 45 ms, because it also
    needs the host's own `*-ops` modules split, which is a second spec if these targets are
    reached and the host still dominates.
    (Since changed: checked after delivery 5, the module target is not reached and the time
    targets are reached only because the measurement changed. 266 modules load before the first
    paint, against 315 when the ratchet was recorded (delivery 1) and 150 aimed at: the host, its
    `*-ops` modules, `ConfigHost` and core's modules they import are most of what is left. The
    startup benchmark (#2739), which replaced the probes of #2733, measured `main` at 44e6dd15
    against delivery 1's build, 20 pairs a case on a quiet developer machine: `vimma.js` took
    18 ms against 23 ms warm (-20.8 % [-22.1, -19.1]) and 85 ms against 112 ms with the startup
    cache dropped (-24.8 % [-25.4, -24.2]), and 82 ms against 111 ms on a new profile's first
    start (-26.1 % [-27.5, -25.1]). Both are under 60 ms and 200 ms, but delivery 1's build is
    under them as well on that machine, so the reduction the targets stood for (92 to 60 ms, a
    third) is not reached: a fifth to a quarter is. The first paint moved -1.5 % [-2.7, +1.1]
    warm, within the benchmark's noise, -4.9 % [-6.0, -3.6] with the startup cache dropped and
    -3.4 % [-4.7, -2.2] on a first start. The spec ends here rather than at its targets, because
    the next step is the split this decision rejected, the host's `*-ops` modules, which is a
    second spec of its own; the ratchet and the benchmark's nightly run keep what was gained.)
11. **The agent workspace's page guards stay eager.** `AgentPages` loads before the first paint,
    as today, because a guard installed after the page it guards started loading is a security
    bug, and the saving would be one module's import. Rejected: loading it through a light
    observer when the agent workspace first has a tab, because it adds a second place where the
    order can go wrong for that small saving.
12. **The control server's module always loads in the after-startup step.** `VimmaControl` and
    `ControlHost` are imported there whatever the prefs say, because this takes the module off
    the path to the first paint with one ordering rule to review (decision 6). Rejected: keeping
    it eager, because nothing of it is needed before the first paint. Rejected: loading it only
    when a pref is on or an agent CLI asks for a ticket, because that saves memory but no startup
    time, and splits security-relevant code (the stale-file removal and the pref observers) over
    two modules.
13. **The eager set is also checked without a browser.** A vitest ratchet computes the modules
    reachable from `vimma.js` through eager imports from `tools/layering`'s import graph, beside
    the mochitest of decision 7, because it fails in seconds in `npm test` and names the import
    chain that brought a module in, while the mochitest runs only in the browser jobs. The
    mochitest stays, because it measures what a real start loads, observers included. Rejected:
    the mochitest alone, because its failure comes late and names the module but not the chain.
14. **No general warm-up of lazy modules.** The first use of a lazily loaded module pays its
    import, because an idle task that imports the most used modules after startup would bring
    back the memory and the post-update compile cost this spec removes. Each delivery measures
    the first use of what it makes lazy against the 25 ms key-to-action budget
    (`docs/runbook/ci-key-to-paint-timings.md`); only a module whose first use exceeds the budget
    is imported from an idle task after startup.

## Security and privacy

No new surface: no command, pref, file or permission is added, and no check is removed. The risk
is ordering: a guard that used to be installed before the first paint could be installed after
the thing it guards. Decision 6 lists the orders that must hold, and each has a test. The
deliveries that move a module of `ctl/`, `agent/`, `host/AgentGate.sys.mts`,
`ctl/AgentPages.sys.mts`, `updates/` or `services/ApiRecorder.sys.mts` are security-sensitive:
each updates `docs/security/` (a rule for the start order in section 1, and one in section 12)
and gets a review by a separate session before it merges. The test-only snapshot module reads a
list of module URLs, runs only under a pref a user never sets, and sends nothing anywhere.

## Tests

Written first and seen to fail.

- **mochitest** `browser_vimma_startup_modules.ts` (manifest pref `browser.startup.record=true`):
  - `the_modules_before_first_paint_stay_under_the_ratchet` (behaviour 2)
  - `no_agent_ctl_update_tutor_or_setup_module_loads_before_first_paint` (behaviour 3)
- **mochitest** `browser_vimma_about_lazy.ts`:
  - `each_about_page_resolves_before_its_module_is_loaded` (behaviour 4)
  - `a_restored_about_vimma_tab_loads` (behaviour 4)
  - `a_page_module_that_fails_to_load_says_so` (behaviour 10)
- **mochitest**, added to `browser_vimma_control.ts` and `browser_vimma_mcp_agent.ts`:
  - `the_server_listens_after_the_first_windows_delayed_startup` (behaviour 5)
  - `test_stale_discovery_file_removed_at_start` still passes, and
    `a_stale_discovery_file_is_removed_before_the_server_writes_one` (behaviour 6)
  - `control_on_minutes_that_ended_while_closed_is_off_before_the_server_reads_it` (behaviour 7)
  - `an_agent_command_whose_module_fails_to_load_is_refused` (behaviour 10, decision 6.3)
  - `a_restored_agent_workspace_tab_asks_no_permission` (behaviour 8)
- **mochitest**, existing files, unchanged and green (behaviours 1 and 9): the suites of the
  about pages, the control socket, MCP, updates, the tutor, the setup and recorded APIs.
- **vitest** `tools/layering/test/eager-closure.test.ts` (decision 13):
  `the_modules_reachable_from_vimma_js_stay_under_the_ratchet`, which names the import chain that
  brought a new module in.
- **e2e**: the existing scenarios, unchanged, as the check that the window draws the same.

Each delivery reports its measurement in its pull request: the number of modules before the
first paint, and `vimma.js` in milliseconds warm and with the startup cache dropped, measured as
in #2733 until the startup benchmark (#2739) provides the tool.

## Docs and changelog

- `ARCHITECTURE.md`: the three load points and which folder loads at which.
- `CONTRIBUTING.md`: how to add a module that is not needed before the first paint, and what the
  ratchet test's failure means.
- `docs/security/01-control-socket.md` and `docs/security/12-agents-mcp.md`: the start-order
  rules of decision 6, with their tests.
- `docs/guide.md`: nothing; no behaviour changes.
- Changelog: one `perf(startup):` line per delivery, written by its commit subject.

## Delivery

Each is one pull request, mergeable and measured alone.

1. The ratchet: the snapshot module, `browser_vimma_startup_modules.ts` and
   `startup-modules.json` with today's number and list. No module moves.
2. The about pages' registrar (decision 3).
3. Loaders in place of modules for the host's services, and the agent chat, CLI and keys on
   first use (decision 5).
4. `VimmaHost`'s static imports of `ApiHost`, `VimmaUpdates`, the update UI, the agent UI and the
   pickers behind lazy getters (decision 4).
5. The after-startup step: `ControlHost`, `VimmaControl`, `AgentConsole`, `AgentCli.init`,
   `VimmaUpdates.init`, `TabSleep`, the setup's offer, and `ApiRecorder` if no recording can be
   active at start (decision 6). Security review.
6. `WorkspaceRouter`'s split (decision 8). (Since changed: not delivered; decision 8 says why.)
7. The docs of "Docs and changelog", the targets of decision 10 checked, and
   `Status: implemented`.

## Open questions

None.
