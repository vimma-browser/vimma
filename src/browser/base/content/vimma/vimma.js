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

  // about:vimma, registered at runtime once per process (spec m5-about-vimma): no upstream patch.
  const { AboutVimma } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
  );
  AboutVimma.register();

  // about:vimma-whatsnew, the release notes `:whatsnew` opens (docs/specs/whats-new.md).
  const { AboutWhatsNew } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/AboutWhatsNew.sys.mjs",
  );
  AboutWhatsNew.init();

  // about:vimma-tutor and the lesson `:tutor` asks it to show (docs/specs/tutor.md).
  const { Tutor } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/tutor/Tutor.sys.mjs",
  );
  Tutor.init();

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
  const { AgentChat } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
  );
  const { AgentDownloads } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
  );
  const { ConfigHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
  );
  const { AgentCli } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/agent/AgentCli.sys.mjs",
  );
  const { AgentKeys } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/agent/AgentKeys.sys.mjs",
  );
  HostServices.provide({
    agentChat: AgentChat,
    isAgentDownload: AgentDownloads.isAgentDownload,
    addRoute: ConfigHost.addRoute,
    // The chat window's, which the host hands it when it builds it.
    agentCli: AgentCli,
    agentKeys: AgentKeys,
    configRefused: ConfigHost.refused,
    addAgentProvider: ConfigHost.addAgentProvider,
    editSiteUnbind: ConfigHost.editSiteUnbind,
    bookmarksFileForget: ConfigHost.bookmarksForget,
    bookmarksFileExport: ConfigHost.bookmarksExport,
    bookmarksFileWords: ConfigHost.bookmarksWords,
    bugReport: AboutVimma.reportNow,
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

  // Tabs unseen for `[tabs] sleep_after` minutes go to sleep (docs/specs/tab-sleep.md), once per
  // process. What it needs of higher folders is handed over here (ADR-026).
  const { TabSleep } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/TabSleep.sys.mjs",
  );
  const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
  const { CONFIG_READ_TOPIC } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
  );
  // Module singletons, not functions of this window's scope, which would keep the first window's
  // global alive and stop working once it closes.
  TabSleep.init({
    configHost: ConfigHost,
    configTopic: CONFIG_READ_TOPIC,
    mcp: McpHost,
    workspaces: WorkspaceStore,
    panes: PaneViews,
  });
  TabSleep.watch(win);

  // Recorded site APIs (docs/specs/recorded-apis.md): the recorder learns whether MCP is on, the
  // agent workspace, the caps, a page's card fields and the notice from the higher folders,
  // handed over here (ADR-026).
  const { ApiRecorder } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
  );
  const { MCP_CHANGED_TOPIC, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/mcp-ops.mjs",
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

  // The first-run setup (docs/specs/first-run-setup.md): about:vimma-setup once per process, and
  // the welcome screen in front on a profile's first start, after the window's own first tab.
  const { SetupHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/setup/SetupHost.sys.mjs",
  );
  SetupHost.register();
  if (!SetupHost.offerBlocked) {
    win.delayedStartupPromise.then(() => SetupHost.offer(win));
  }

  // Update checks (spec m6a-updater), once per process: one a few seconds after the first
  // window is ready when due (spec update-notices), then every 12 hours. config.toml's
  // [updates] check comes with ConfigHost above.
  const { VimmaUpdates } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/updates/VimmaUpdates.sys.mjs",
  );
  VimmaUpdates.init();

  // One control server per app (spec m0-control-server); off unless vimma.control.enabled.
  const { VimmaControl } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
  );
  VimmaControl.init(win);

  // docs/specs/vimma-mcp.md decision 29 D: `:control on <minutes>` ends, also across a restart.
  const { ControlHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/control-ops.mjs",
  );
  ControlHost.init();

  // Decision 30: the agent workspace's pages ask for no permission and open no pop-up.
  const { AgentPages } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/AgentPages.sys.mjs",
  );
  AgentPages.init();
  AgentPages.watchWindow(win);

  // docs/specs/mcp-forms.md F22: the agent workspace's failed requests, for vimma_console.
  const { AgentConsole } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/AgentConsole.sys.mjs",
  );
  AgentConsole.init();

  // docs/specs/builtin-agent-cli.md C5: what Gemini CLI kept of runs a crash ended.
  AgentCli.init();

  // The private workspace in place of this window on Hyprland (spec private-swap): learns the
  // window's address while `[private] placement = "swap"` applies. Nothing without Hyprland.
  const { PrivateSwap } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/private-swap.mjs",
  );
  PrivateSwap.init(win);
  win.addEventListener("unload", () => VimmaHost.uninit(win), { once: true });

  performance.mark("vimma-script-end");
}
