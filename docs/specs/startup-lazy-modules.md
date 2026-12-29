# Spec: startup-lazy-modules

Status: draft · Area: chrome (`src/browser/base/content/vimma/vimma.js`, `about/`,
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
- Not checked: how long the first use of each lazily loaded module takes (open question 6), and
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
4. **Lazy getters by default, dynamic `import()` where the caller is already asynchronous.** A
   static import of a module that is not eager becomes an entry in a `lazy` object defined with
   `ChromeUtils.defineESModuleGetters`, because the getter is synchronous: the call sites keep
   their order and stay unchanged but for the `lazy.` prefix, and no synchronous key path becomes
   asynchronous. Where the caller already awaits (a page's data collection, a command that
   answers later), `await import()` is used, because it does not block the main thread on the
   first load. Types are imported with `import type`, which costs nothing at run time. Rejected:
   dynamic `import()` everywhere, because it would make key handling asynchronous in places where
   Vimma relies on handling a key before the next one arrives.
5. **The host is handed loaders, not modules.** `HostServices.provide` in `vimma.js` receives
   functions that import `AgentChat`, `AgentCli`, `AgentKeys`, `AgentDownloads` and the
   `ConfigHost` commands on first call, so that handing a service over no longer loads it. The
   layers of ADR-026 are unchanged, because the host still names no module of a higher folder:
   the URLs stay in `vimma.js`. Rejected: letting `host/` import `agent/` lazily by URL, because
   it would break the layering rule that `npm run layering` checks.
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
      downloads, external protocols and modified clicks in the agent workspace) stay eager unless
      open question 2 is answered otherwise, because session restore can load an agent
      workspace's tab as soon as the window is up, and a guard that registers after the page
      started loading does not apply to it.
   7. The update client's verification code does not change; `VimmaUpdates.init` moves to the
      after-startup step, and the check still runs when due (behaviour 9). A check that ran
      before the first paint was never needed: it is scheduled a few seconds after the first
      window is ready ([update-notices](update-notices.md)).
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
   number would depend on the order of the suite.
8. **`WorkspaceRouter` is split in two.** The part that `browser-before-ui-startup` needs (taking
   `-vimma-from <app>` from the command line) moves to a small module that imports neither the
   routes cache nor `WorkspaceStore`; the route rules and the cache load when the first URL is
   routed or `config.toml` delivers its `[[routes]]`. The 31 ms import is paid before any window
   exists, so no later change to `vimma.js` can remove it.
9. **No feature flag.** Each delivery changes no behaviour and is complete by itself, so `main`
   stays releasable without one, and a flag would need both import graphs to exist side by side.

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
- **vitest** `tools/layering/test/eager-closure.test.ts`, if open question 5 is answered yes:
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
3. Loaders in place of modules for the host's services, and the agent chat, CLI and keys on first use (decision 5).
4. `VimmaHost`'s static imports of `ApiHost`, `VimmaUpdates`, the update UI, the agent UI and the
   pickers behind lazy getters (decision 4).
5. The after-startup step: `ControlHost`, `VimmaControl`, `AgentConsole`, `AgentCli.init`,
   `VimmaUpdates.init`, `TabSleep`, the setup's offer, and `ApiRecorder` if no recording can be
   active at start (decision 6). Security review.
6. `WorkspaceRouter`'s split (decision 8).
7. The docs of "Docs and changelog", the targets checked against open question 1, and
   `Status: implemented`.

## Open questions

1. **Which targets does the work aim at?** Today: 299 modules before the first paint, `vimma.js`
   about 92 ms warm and about 359 ms with the startup cache dropped.
   - (a) No target: each delivery lowers the ratchet, and the work stops when the deliveries are
     done.
   - (b) At most 150 modules, 60 ms warm and 200 ms with the cache dropped, checked after
     delivery 4 against what was measured.
   - (c) At most 100 modules and 45 ms warm, which needs the host's own `*-ops` modules split as
     well.
   - Recommendation: (b), because the modules named in this spec are about half of the 299, and
     a number makes it clear when the work is done; (c) is a second spec if (b) is reached and
     the host still dominates.
2. **Do the agent workspace's page guards (`AgentPages`) stay eager?**
   - (a) Eager, as today.
   - (b) Loaded when the agent workspace first has a tab, through a light observer.
   - Recommendation: (a), because a guard installed late is a security bug and the saving is one
     module's import; revisit only if the measurement shows it among the largest that remain.
3. **When does the control server's module load?**
   - (a) Eager, as today: no change to the control socket's start.
   - (b) Always in the after-startup step.
   - (c) Only when one of its prefs is on or an agent CLI asks for a ticket, with the stale-file
     removal and the pref observers in a light module.
   - Recommendation: (b), because it takes the module off the path to the first paint with one
     ordering rule to review; (c) saves memory but no startup time, and splits security-relevant
     code over two modules.
4. **Where is the ratchet's snapshot taken?**
   - (a) At the first-paint notification, under `browser.startup.record` (decision 7).
   - (b) At the end of `vimma.js`: simpler and always the same, but blind to a module that an
     observer loads between the script and the paint.
   - (c) When the test runs, with no code in the product: counts what earlier tests loaded.
   - Recommendation: (a), because it measures what the behaviour says.
5. **Is the eager set also checked without a browser?** `tools/layering` can compute the modules
   reachable from `vimma.js` through static imports.
   - (a) Yes: a vitest ratchet beside the mochitest.
   - (b) No: the mochitest alone.
   - Recommendation: (a), because it fails in seconds in `npm test` and names the import chain,
     while the mochitest runs only in the browser jobs; the mochitest stays as the measurement of
     what a real start loads.
6. **Are lazily loaded modules warmed up after startup?** The first use of a lazy module pays
   its import: the first `about:vimma`, the first agent chat.
   - (a) No: first use pays.
   - (b) An idle task after startup imports the ones most used.
   - Recommendation: (a), then measure each first use against the 25 ms key-to-action budget
     (`docs/runbook/ci-key-to-paint-timings.md`) and warm up only a module that exceeds it,
     because a general warm-up brings back the memory and the post-update compile cost this spec
     removes.
