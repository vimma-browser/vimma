/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Loaded by browser.xhtml (browser-xhtml.patch) right after browser-main.js.

{
  // The script's own run, which tools/startup-bench reads (docs/specs/startup-benchmark.md,
  // decision 2): a mark costs microseconds and is visible only to chrome code.
  performance.mark("vimma-script-start");

  // browser.xhtml's window, which the type check otherwise knows only as a DOM Window.
  const win = /** @type {BrowserWindow} */ (/** @type {unknown} */ (window));

  // The modules loaded before this window's first paint, for the startup test
  // (docs/specs/startup-lazy-modules.md, decision 7): only under the pref its manifest sets. It
  // registers an observer and loads nothing that starts the shell service, so it may come first.
  if (Services.prefs.getBoolPref("browser.startup.record", false)) {
    const { StartupSnapshot } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/services/StartupSnapshot.sys.mjs",
    );
    StartupSnapshot.init(win);
  }

  // First: nothing may start Firefox's shell service before it knows its launcher (#855).
  // browser-before-ui-startup has normally done it already (jar.mn): then this is a no-op.
  const { AppLauncher } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/AppLauncher.sys.mjs",
  );
  AppLauncher.init();

  const { MozillaServices } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/MozillaServices.sys.mjs",
  );
  MozillaServices.init();

  // Video keeps the screen awake on Wayland (wake-lock): set before any page plays.
  const { WakeLock } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/WakeLock.sys.mjs",
  );
  WakeLock.init();

  // A download shown in a tab of its own (a PDF served as an attachment) opens no downloads
  // panel, which would take focus from that tab; once per process.
  const { ViewedDownloads } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/ViewedDownloads.sys.mjs",
  );
  ViewedDownloads.init();

  // Saved passwords as `[passwords]` last left them (password-storage), before this window loads
  // a page: config.toml is read asynchronously, later.
  const { Passwords } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/Passwords.sys.mjs",
  );
  Passwords.init();

  // The start page as the new-tab page, before this window opens its first tab (start-page).
  const { StartPage } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/start/StartPage.sys.mjs",
  );
  StartPage.init(win);

  // about:vimma, about:vimma-whatsnew, about:vimma-tutor and about:vimma-setup, registered at
  // runtime once per process (no upstream patch). The registrar loads none of their modules: each
  // page loads its own, and `:bug` about:vimma's through the registrar's loader
  // (docs/specs/startup-lazy-modules.md, decision 3).
  const { AboutPages } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/about-pages.sys.mjs",
  );
  AboutPages.register();

  // The address bar's pages get 4 of its rows and the search suggestions 5 (search-engines,
  // decision 10, since changed). Once per process, before the first query.
  const { UrlbarRows } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/search/UrlbarRows.sys.mjs",
  );
  UrlbarRows.init();

  // Once per process, before the host dispatches page keys (m1-actor-insert-scroll). The parent
  // actor is the host's (ADR-026), and actors/ does not name host/'s modules: its URL comes from
  // here.
  const { VimmaActors } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
  );
  VimmaActors.register("chrome://browser/content/vimma/host/VimmaParent.sys.mjs");

  // The theme tokens, before any UI uses them (m5-omarchy-theme): the built-in palette now, the
  // Omarchy theme once read, then whatever omarchy-theme-set switches to.
  const { ThemeHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ui/theme-host.mjs",
  );
  ThemeHost.init(win);

  // Instant theme reload (m5-omarchy-theme): `-vimma-reload-theme` from Omarchy's theme-set hook,
  // which this installs when it finds Omarchy. Once per process.
  const { OmarchyHook } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/omarchy/OmarchyHook.sys.mjs",
  );
  OmarchyHook.init();

  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  // The commands of higher folders the host runs (ADR-026): handed over before the host starts,
  // since its first window follows the conversations from init. Once per process; a later
  // window hands over the same ones, which changes nothing.
  const { HostServices } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/host-services.mjs",
  );
  const { ConfigHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
  );
  // The built-in agent's services as loaders, each imported on first use (startup-lazy-modules,
  // decision 5); ConfigHost loads before the first paint anyway (decision 2).
  const { AgentLoaders } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/agent/host-loaders.mjs",
  );
  HostServices.provideLoaders(AgentLoaders);
  HostServices.provide({
    addRoute: ConfigHost.addRoute,
    configRefused: ConfigHost.refused,
    addAgentProvider: ConfigHost.addAgentProvider,
    editSiteUnbind: ConfigHost.editSiteUnbind,
    bookmarksFileForget: ConfigHost.bookmarksForget,
    bookmarksFileExport: ConfigHost.bookmarksExport,
    bookmarksFileWords: ConfigHost.bookmarksWords,
    bugReport: AboutPages.reportNow,
  });
  VimmaHost.init(win);

  // The workspace definitions, once per app (m3-workspaces, sub-spec 2a): Tabbrowser-sys-mjs.patch
  // asks the store for the container of a tab or window opened without one. Not awaited: until
  // it is loaded, the store reads its file synchronously on the first such question.
  const { WorkspaceStore } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  );
  WorkspaceStore.init().catch((e) => console.error("vimma: workspaces not loaded", e));

  // Workspace routing (spec workspace-routing): `-vimma-from <app>` from vimma-open, once per
  // process; the [[routes]] rules come with config.toml below.
  const { WorkspaceRouter } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceRouter.sys.mjs",
  );
  WorkspaceRouter.init();

  // Split panes (spec m4-split-panes): the window's pane tree; sub-spec 3's keys drive it.
  const { PaneViews } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/split/PaneView.mjs",
  );
  PaneViews.init(win);

  // config.toml (spec m5-config-load), once its users exist: the keymap, [panes] max, hints,
  // [sites] and [theme]. Read asynchronously; until then the built-in defaults apply.
  ConfigHost.init(win);

  // Decision 30: the agent workspace's pages ask for no permission and open no pop-up. Before the
  // first paint, since session restore may load an agent workspace's tab as soon as the window is
  // up (docs/specs/startup-lazy-modules.md, decision 11).
  const { AgentPages } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/AgentPages.sys.mjs",
  );
  AgentPages.init();
  AgentPages.watchWindow(win);

  const { McpHost, MCP_CHANGED_TOPIC, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/mcp-ops.mjs",
  );
  const { CONFIG_READ_TOPIC } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
  );

  // The after-startup step (docs/specs/startup-lazy-modules.md, decisions 1 and 6): what every
  // start needs but nothing shows before the window is up, as this window's delayed startup ends,
  // when the control server started before. Each init is once per process, so a later window's
  // step only watches that window. The order is the security model's
  // (docs/security/01-control-socket.md, S16): the agent console records before any agent can
  // connect. A part that fails is logged and the others still run (behaviour 10). Not once a
  // quit has begun: nothing of it is needed to quit.
  win.delayedStartupPromise.then(() => {
    if (Services.startup.shuttingDown) return;
    /** @param {string} what  @param {() => void} run */
    const part = (what, run) => {
      try {
        run();
      } catch (e) {
        console.error(`vimma: ${what} did not start`, e);
      }
    };

    // docs/specs/mcp-forms.md F22: the agent workspace's failed requests, for vimma_console.
    part("the agent console", () => {
      const { AgentConsole } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/ctl/AgentConsole.sys.mjs",
      );
      AgentConsole.init();
    });

    // Update checks (spec m6a-updater), once per process: one a few seconds after the first
    // window is ready when due (spec update-notices), then every 12 hours. config.toml's
    // [updates] check comes with ConfigHost above.
    part("the update client", () => {
      const { VimmaUpdates } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
      );
      VimmaUpdates.init();
    });

    // One control server per app (spec m0-control-server); off unless vimma.control.enabled. Its
    // init first ends `:control on <minutes>` whose time passed, also across a restart
    // (docs/specs/vimma-mcp.md decision 29 D), then removes a discovery file a crash left,
    // whatever the prefs say (S6).
    part("the control server", () => {
      const { VimmaControl } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
      );
      VimmaControl.init(win);
    });

    // docs/specs/builtin-agent-cli.md C5: what Gemini CLI kept of runs a crash ended.
    part("the agent CLI's sweep", () => {
      const { AgentCli } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
      );
      AgentCli.init();
    });

    // Tabs unseen for `[tabs] sleep_after` minutes go to sleep (docs/specs/tab-sleep.md), once
    // per process. What it needs of higher folders is handed over here (ADR-026): module
    // singletons, not functions of this window's scope, which would keep the first window's
    // global alive and stop working once it closes.
    part("tab sleep", () => {
      const { TabSleep } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/services/TabSleep.sys.mjs",
      );
      TabSleep.init({
        configHost: ConfigHost,
        configTopic: CONFIG_READ_TOPIC,
        mcp: McpHost,
        workspaces: WorkspaceStore,
        panes: PaneViews,
      });
      TabSleep.watch(win);
    });

    // Recorded site APIs (docs/specs/recorded-apis.md): the recorder learns whether MCP is on,
    // the agent workspace, the caps, a page's card fields and the notice from the higher
    // folders, handed over here (ADR-026). Nothing records before it: a recording starts only by
    // `:api record` or an agent, and none survives a restart.
    part("recorded APIs", () => {
      const { ApiRecorder } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
      );
      const { CHANGED_TOPIC: WORKSPACES_CHANGED_TOPIC } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
      );
      const { AgentActors } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
      );
      const { askReplaceLater } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/host/api-ops.mjs",
      );
      ApiRecorder.init({
        mcp: McpHost,
        mcpTopic: MCP_CHANGED_TOPIC,
        mcpPref: MCP_ENABLED_PREF,
        workspaces: WorkspaceStore,
        workspacesTopic: WORKSPACES_CHANGED_TOPIC,
        configHost: ConfigHost,
        actors: AgentActors,
        host: VimmaHost,
        // Behaviour 30: a new recording of a kept service stopped by anything but the command.
        stopped: askReplaceLater,
      });
    });

    // The status bars follow the update client and the recordings from now on.
    part("the status bar's update and recording marks", () => VimmaHost.afterStartup());

    // The first-run setup (docs/specs/first-run-setup.md): the welcome screen in front on a
    // profile's first start, after the window's own first tab. A profile it was offered to
    // (SetupHost's `vimma.setup.offered`) does not load its module at all.
    part("the first-run setup", () => {
      if (Services.prefs.getBoolPref("vimma.setup.offered", false)) return;
      const { SetupHost } = ChromeUtils.importESModule(
        "chrome://browser/content/vimma/setup/SetupHost.sys.mjs",
      );
      if (!SetupHost.offerBlocked) SetupHost.offer(win);
    });
  });

  // The built-in agent's conversations, once the window is up and idle (startup-lazy-modules,
  // decision 1): their module clears the containers a crash left (agent-chat-v2 V26) and runs
  // `keep_days`, at every start whether or not the agent is used. Loaded once; a later window's
  // call changes nothing. Not once a quit has begun: no conversation is in memory to write, and
  // the module's cleanup and its wait for the saves at quit belong to a start.
  win.delayedStartupPromise.then(() =>
    Services.tm.idleDispatchToMainThread(() => {
      if (!Services.startup.shuttingDown) HostServices.load("agentChat");
    }, 5000),
  );

  // The private workspace in place of this window on Hyprland (spec private-swap): learns the
  // window's address while `[private] placement = "swap"` applies. Nothing without Hyprland.
  const { PrivateSwap } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/private-swap.mjs",
  );
  PrivateSwap.init(win);
  win.addEventListener("unload", () => VimmaHost.uninit(win), { once: true });

  performance.mark("vimma-script-end");
}
