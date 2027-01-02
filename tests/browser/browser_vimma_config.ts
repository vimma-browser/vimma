/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m5-config-load.md

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine, shownNoticeText, waitForNotice, vimmaStateOf -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { NewTabPlacement } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/tab-ops.mjs",
);
const { PaneViews } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/split/PaneView.mjs",
);
const { leaves } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/panes.mjs");
const { VIMMA_DARK } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/theme.mjs");

const PAGE = "https://example.com/";
const START = "chrome://browser/content/vimma/start/start.html";

const dir = PathUtils.join(PathUtils.tempDir, `vimma-config-${Date.now()}`);
const file = PathUtils.join(dir, "config.toml");
const themeDir = PathUtils.join(dir, "omarchy");

/**
 * A value the test's own lookup found, or the config its reload or wait put in force. It changes
 * nothing at run time: a read through a missing one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

/** The config in force; each read follows a wait or a reload that put one there. */
const config = () => found(ConfigHost.config);

function segText(id: string) {
  return (
    document.getElementById("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)
      ?.textContent ?? null
  );
}

/**
 * "#rrggbb" → "rgb(r, g, b)", as getComputedStyle reports it.
 */
function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
}

const barBackground = () =>
  getComputedStyle(found(document.getElementById("vimma-statusbar"))).backgroundColor;

/**
 * Writes config.toml. Each write gets a size of its own (a trailing comment), so the poll sees a
 * change even when two writes land in the same millisecond.
 */
let writes = 0;
async function writeConfig(text: string) {
  writes++;
  await IOUtils.writeUTF8(file, `${text}\n${"#".repeat(writes)}\n`);
}

/**
 * ctrl+b, then `key`.
 */
function prefix(key: string) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key);
}

/**
 * The number of tabs after ctrl+b `key` and a moment for a tab to open.
 */
async function tabsAfterPrefix(key: string) {
  const before = gBrowser.tabs.length;
  const opened = BrowserTestUtils.waitForEvent(gBrowser.tabContainer, "TabOpen").then(() => true);
  prefix(key);
  // A key that opens nothing has no event to wait for: a second without a TabOpen means none.
  const timeout = new Promise((r) => setTimeout(() => r(false), 1000));
  const did = await Promise.race([opened, timeout]);
  const after = gBrowser.tabs.length;
  while (gBrowser.tabs.length > before) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  return { did, delta: after - before };
}

/**
 * An example.com tab, selected and focused, in normal mode.
 */
async function openPage(name: string) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?${name}`);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

/** Back to the defaults: no config file, nothing reported. */
async function resetConfig() {
  await IOUtils.remove(file, { ignoreAbsent: true });
  await ConfigHost.reload();
  Assert.deepEqual(ConfigHost.errors, [], "no config file: no errors");
}

add_task(async function setup() {
  await IOUtils.makeDirectory(themeDir, { createAncestors: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", file],
      ["vimma.config.pollMs", 100],
    ],
  });
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    }
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    // Back to the 2 s poll and the hermetic path before the harness looks for left-over timers.
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
  await resetConfig();
});

add_task(async function a_remapped_key_applies_after_the_poll() {
  const tab = await openPage("remap");
  Assert.equal((await tabsAfterPrefix("m")).delta, 0, "sanity: prefix+m is unbound by default");

  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the poll loads the file");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("m")).delta, 1, "ctrl+b m opens a tab");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("c")).delta, 0, "ctrl+b c no longer does (list replaced)");

  BrowserTestUtils.removeTab(tab);
  await resetConfig();
});

add_task(async function the_help_overlay_marks_and_lists_an_override() {
  const tab = await openPage("help");
  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the poll loads the file");
  await focusContent(tab.linkedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  // help-overlay.mts: a modal <dialog>.
  const help = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
  await waitUntil(() => !!help()?.open, "ctrl+b ? opens the overlay");
  const row = (name: string) => found(found(help()).querySelector(`[data-action="${name}"]`));
  const part = (name: string, cls: string) =>
    found(row(name).querySelector(`.vimma-help-${cls}`)).textContent;
  Assert.equal(part("new_tab", "override"), "*", "the overridden action is marked *");
  Assert.stringContains(part("new_tab", "keys"), "ctrl+b m", "with the file's binding");
  Assert.ok(!part("new_tab", "keys").includes("ctrl+b c"), "not the default one it replaced");
  Assert.equal(part("close_tab", "override"), "", "a default binding is not marked");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "Esc closes it");
  BrowserTestUtils.removeTab(tab);
  await resetConfig();
});

add_task(async function a_broken_line_keeps_the_old_config_and_shows_file_and_line() {
  const tab = await openPage("broken");
  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the valid file loads");

  await writeConfig(`[keys]\nnew_tab = "prefix+y"\nnew_tabb = "prefix+u"`);
  await waitUntil(() => ConfigHost.errors.length > 0, "the broken file is rejected");
  await waitUntil(
    () => segText("error")?.startsWith("config.toml:3:"),
    "the status bar shows config.toml:3:",
  );
  Assert.ok(found(segText("error")).includes('did you mean "new_tab"'), "with the suggestion");
  Assert.equal(config().keys.new_tab, "prefix+m", "the old config stays active");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("m")).delta, 1, "the old mapping still opens a tab");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("y")).delta, 0, "the broken file's mapping does not");

  await writeConfig(`[keys]\nnew_tab = "prefix+y"`);
  await waitUntil(() => segText("error") === null, "fixing the file clears the error");
  Assert.equal(config().keys.new_tab, "prefix+y", "and the fixed file is active");

  BrowserTestUtils.removeTab(tab);
  await resetConfig();
});

// #1528 follow-up: the status bar counts skipped bindings as warnings, not errors; the file applied.
add_task(async function skipped_bindings_count_as_warnings() {
  await writeConfig(
    [
      "[keys]",
      'summon_hologram = "prefix+h"',
      'teleport_tab = "prefix+j"',
      'new_tab = "prefix+m"',
    ].join("\n"),
  );
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the file applies");
  await waitUntil(
    () => segText("error")?.startsWith("2 warnings: config.toml:2: keys.summon_hologram:"),
    "the count says warnings",
  );
  await resetConfig();
});

// #742: a provider naming a CLI this build does not know (a newer build's config, or dotfiles
// shared between versions) is left out with a notice; the rest of the file applies.
add_task(async function an_unknown_agent_cli_skips_its_provider_and_the_file_applies() {
  const tab = await openPage("unknown-cli");
  await writeConfig(
    [
      "[keys]",
      'new_tab = "prefix+m"',
      "[[agent.providers]]",
      'name = "later"',
      'kind = "cli"',
      'cli = "opencode"',
    ].join("\n"),
  );
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", "the file applies");
  Assert.deepEqual(ConfigHost.errors, [], "an unknown cli is no error");
  Assert.deepEqual(config().agent.providers, [], "its provider is left out");
  Assert.equal(ConfigHost.warnings.length, 1, "it is a warning");
  await waitUntil(
    () => segText("error")?.startsWith("config.toml:6: agent.providers[0].cli: unknown agent CLI"),
    "the status bar names the file, the line and the CLI",
  );
  Assert.ok(found(segText("error")).includes("this provider is skipped"), "and says what happened");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("m")).delta, 1, "the file's mapping works");

  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await waitUntil(() => segText("error") === null, "removing the provider clears the notice");
  Assert.deepEqual(ConfigHost.warnings, [], "and the warning");

  BrowserTestUtils.removeTab(tab);
  await resetConfig();
});

// A repeating timer leaves the timer list while it fires and comes back after its callback.
// browser-test.js lists the repeating timers once, as the run starts, and reports any timer
// not in that list after each file: a poll firing at that moment was reported as left by the
// first file (browser_vimma_a11y.ts on the macOS runner). The poll is a one-shot timer, set
// again at each tick, so the list never depends on that moment.
add_task(async function the_poll_is_not_a_repeating_timer_a_test_could_be_blamed_for() {
  const repeating = () =>
    Cc["@mozilla.org/timer-manager;1"]
      .getService(Ci.nsITimerManager)
      .getTimers()
      .filter(
        (t: nsITimer) =>
          t.type !== Ci.nsITimer.TYPE_ONE_SHOT &&
          t.type !== Ci.nsITimer.TYPE_ONE_SHOT_LOW_PRIORITY &&
          t.name.includes("ConfigHost"),
      )
      .map((t: nsITimer) => `${t.name} ${t.delay}`);
  const busyUntil = Date.now() + 300;
  while (Date.now() < busyUntil) {
    // The poll (every 100 ms here) fires meanwhile; its callback waits for the main thread.
  }
  const listed = repeating();
  await TestUtils.waitForTick();
  await new Promise((r) => setTimeout(r, 150));
  Assert.deepEqual(repeating(), listed, "the harness's list of repeating timers holds");
});

add_task(async function colon_source_reloads_at_once() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.pollMs", 600000]] });
  const tab = await openPage("source");
  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  Assert.equal(ConfigHost.config?.keys.new_tab, undefined, "not loaded before :source");
  await runCommandLine("source");
  await waitUntil(() => ConfigHost.config?.keys.new_tab === "prefix+m", ":source loads the file");
  await waitForNotice("sourced config.toml");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await resetConfig();
});

add_task(async function colon_source_a_path_replaces_the_config_and_reports_that_file() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.pollMs", 600000]] });
  const tab = await openPage("source-path");
  await writeConfig(`[keys]\nnew_tab = "prefix+m"`);
  await ConfigHost.reload();
  Assert.equal(config().keys.new_tab, "prefix+m", "sanity: config.toml is in force");

  // Relative: next to config.toml. The file replaces the config, it is not merged into it.
  await IOUtils.writeUTF8(PathUtils.join(dir, "work.toml"), `[keys]\nclose_tab = "prefix+q"\n`);
  await runCommandLine("source work.toml");
  await waitUntil(
    () => ConfigHost.config?.keys.close_tab === "prefix+q",
    ":source work.toml loads",
  );
  await waitForNotice("sourced work.toml");
  Assert.ok(!Object.hasOwn(config().keys, "new_tab"), "config.toml's binding is gone");
  Assert.equal(ConfigHost.path, PathUtils.join(dir, "work.toml"), "the file in force");
  await focusContent(tab.linkedBrowser);
  Assert.equal((await tabsAfterPrefix("m")).delta, 0, "ctrl+b m no longer opens a tab");

  // A missing file: said in the status bar as a config error is, and nothing changes.
  await focusContent(tab.linkedBrowser);
  await runCommandLine("source nope.toml");
  await waitUntil(() => segText("error") === "nope.toml: no such file", "a missing file is said");
  Assert.equal(config().keys.close_tab, "prefix+q", "the config in force stays");

  // A broken file: its own name and line, and nothing changes.
  await IOUtils.writeUTF8(PathUtils.join(dir, "bad.toml"), `[keys]\nnew_tabb = "prefix+u"\n`);
  await focusContent(tab.linkedBrowser);
  await runCommandLine(`source ${PathUtils.join(dir, "bad.toml")}`);
  await waitUntil(() => segText("error")?.startsWith("bad.toml:2:"), "bad.toml:2: in the bar");
  Assert.ok(found(segText("error")).includes('did you mean "new_tab"'), "with the suggestion");
  Assert.equal(config().keys.close_tab, "prefix+q", "the config in force stays");

  // Plain :source goes back to config.toml.
  await focusContent(tab.linkedBrowser);
  await runCommandLine("source");
  await waitUntil(
    () => ConfigHost.config?.keys.new_tab === "prefix+m",
    ":source reads config.toml",
  );
  Assert.equal(segText("error"), null, "and the error is gone");
  Assert.equal(ConfigHost.path, file, "config.toml is the file in force again");

  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await resetConfig();
});

add_task(async function colon_config_opens_the_file_and_creates_it_from_the_template() {
  const fresh = PathUtils.join(dir, "fresh", "vimma", "config.toml");
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", fresh]] });
  await ConfigHost.reload();
  const tab = await openPage("config");
  const url = `view-source:${PathUtils.toFileURI(fresh)}`;

  const opened = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
  await runCommandLine("config");
  const shown = await opened;
  Assert.ok(await IOUtils.exists(fresh), "the missing file was created, folders too");
  const text = await IOUtils.readUTF8(fresh);
  Assert.ok(text.startsWith("# Vimma config"), "from the commented template");
  Assert.stringContains(
    text,
    '# new_tab = ["prefix+c", "ctrl+t"]',
    "listing the defaults, commented",
  );
  await ConfigHost.reload();
  Assert.deepEqual(ConfigHost.errors, [], "the template is a valid config");
  BrowserTestUtils.removeTab(shown);

  // An existing file is opened as it is, never rewritten.
  await IOUtils.writeUTF8(fresh, `[keys]\nnew_tab = "prefix+m"\n`);
  await focusContent(tab.linkedBrowser);
  const again = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
  await runCommandLine("config");
  BrowserTestUtils.removeTab(await again);
  Assert.equal(await IOUtils.readUTF8(fresh), `[keys]\nnew_tab = "prefix+m"\n`, "untouched");

  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await resetConfig();
});

// #1474: a config.toml the setup cannot write (a read-only folder or store) is said so, with the
// lines to add by hand, as `:route add` does.
add_task(async function a_read_only_config_toml_says_what_to_add_by_hand() {
  const ro = PathUtils.join(dir, "ro");
  const roFile = PathUtils.join(ro, "config.toml");
  await IOUtils.makeDirectory(ro);
  await IOUtils.writeUTF8(roFile, "[ui]\n");
  await IOUtils.setPermissions(ro, 0o500);
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", roFile]] });
  try {
    await ConfigHost.reload();
    Assert.equal(
      await ConfigHost.setConfigKeys([{ table: "scroll", key: "step", value: 7 }]),
      "cannot write config.toml (read-only?); add by hand: [scroll] step = 7",
    );
    const r = await ConfigHost.addAgentProvider(
      {
        name: "local",
        kind: "openai",
        endpoint: "http://127.0.0.1:8080/v1",
        model: "m",
        vision: false,
      },
      { makeDefault: true },
    );
    Assert.deepEqual(r, {
      error:
        'cannot write config.toml (read-only?); add by hand: [agent] default = "local" / [[agent.providers]] / name = "local" / kind = "openai" / endpoint = "http://127.0.0.1:8080/v1" / model = "m" / vision = false',
    });
    Assert.equal(await IOUtils.readUTF8(roFile), "[ui]\n", "config.toml as it was");
  } finally {
    await IOUtils.setPermissions(ro, 0o700);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  }
});

add_task(async function panes_max_refuses_a_third_split() {
  const tab = await openPage("panes");
  await writeConfig(`[panes]\nmax = 2`);
  /** The window's pane view, which Vimma made when it started this window. */
  const paneView = () => found(PaneViews.get(window));
  await waitUntil(() => paneView().max === 2, "[panes] max reaches the pane view");

  prefix("v");
  await waitUntil(
    () =>
      gBrowser.selectedTab !== tab &&
      gBrowser.selectedTab.linkedBrowser.currentURI.spec === START &&
      gBrowser.selectedTab.linkedBrowser.contentDocument?.readyState === "complete",
    "the second pane's start page has loaded",
  );
  const view = paneView();
  // leaves() of no panes throws (it reads `.root`), as it did before.
  Assert.equal(leaves(found(view.panes)).length, 2, "two panes");
  const tabs = gBrowser.tabs.length;
  prefix("v");
  await waitUntil(
    () => shownNoticeText().includes("at most 2 panes"),
    "the third split is refused",
  );
  Assert.equal(leaves(found(view.panes)).length, 2, "still two panes");
  Assert.equal(gBrowser.tabs.length, tabs, "and no tab was opened");

  while (view.panes) view.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  vimmaStateOf(window).notice.hide();
  await resetConfig();
  Assert.equal(paneView().max, 8, "the default comes back without the file");
});

// docs/specs/pane-order.md behaviour 18, decision 8: the pane cycling actions ship unbound, and
// bind from config.toml under [keys] and [modal.normal].
add_task(async function the_pane_cycle_actions_bind_from_config_toml_and_have_no_default_key() {
  const { DEFAULT_CONFIG, defaultKeys } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/defaults.mjs",
  );
  const keys = defaultKeys({ mac: Services.appinfo.OS === "Darwin" });
  for (const name of ["next_pane", "previous_pane"]) {
    Assert.ok(!(name in keys), `${name} has no default key`);
  }
  const modal = JSON.stringify(DEFAULT_CONFIG.modal);
  for (const id of ["pane.next", "pane.previous"]) {
    Assert.ok(!modal.includes(`"${id}"`), `no default [modal] key runs ${id}`);
  }

  const tab = await openPage("cycle");
  await writeConfig(`[keys]\nnext_pane = ["prefix+o"]\n[modal.normal]\n"<C-w>W" = "pane.previous"`);
  await waitUntil(() => ConfigHost.config?.keys.next_pane?.[0] === "prefix+o", "the poll loads it");
  Assert.deepEqual(ConfigHost.errors, [], "both bindings are accepted");
  const paneView = () => found(PaneViews.get(window));
  prefix("v");
  await waitUntil(
    () =>
      gBrowser.selectedTab !== tab &&
      gBrowser.selectedTab.linkedBrowser.currentURI.spec === START &&
      gBrowser.selectedTab.linkedBrowser.contentDocument?.readyState === "complete",
    "the second pane's start page has loaded",
  );
  const second = gBrowser.selectedTab;
  await focusContent(second.linkedBrowser);
  prefix("o");
  await waitUntil(() => gBrowser.selectedTab === tab, "ctrl+b o wraps to the first pane");
  await focusContent(tab.linkedBrowser);
  EventUtils.synthesizeKey("w", { ctrlKey: true });
  EventUtils.synthesizeKey("W", { shiftKey: true });
  await waitUntil(() => gBrowser.selectedTab === second, "ctrl+w W wraps back to the second pane");

  const view = paneView();
  while (view.panes) view.close();
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
  await resetConfig();
});

// docs/specs/new-tab-in-split.md behaviour 5: [panes] new_tab applies live.
add_task(async function panes_new_tab_reaches_the_pane_view() {
  const paneView = () => found(PaneViews.get(window));
  Assert.equal(paneView().newTab, "alone", "alone without the file");
  await writeConfig(`[panes]\nnew_tab = "pane"`);
  await waitUntil(() => paneView().newTab === "pane", "[panes] new_tab reaches the pane view");
  await resetConfig();
  Assert.equal(paneView().newTab, "alone", "the default comes back without the file");
});

// docs/specs/new-tab-place.md behaviour 1: [tabs] new_tab applies live, and its default comes
// back without the file.
add_task(async function tabs_new_tab_applies_live() {
  const a = await openPage("a");
  const b = await openPage("b");
  await BrowserTestUtils.switchTab(gBrowser, a);
  await focusContent(a.linkedBrowser);
  const newTabAt = async () => {
    const event = BrowserTestUtils.waitForEvent(gBrowser.tabContainer, "TabOpen");
    prefix("c");
    const tab = (await event).target as MozTabbrowserTab;
    const index = gBrowser.tabs.indexOf(tab);
    gBrowser.removeTab(tab);
    if (gBrowser.selectedTab !== a) await BrowserTestUtils.switchTab(gBrowser, a);
    await focusContent(a.linkedBrowser);
    return index;
  };
  const end = gBrowser.tabs.length;
  Assert.equal(await newTabAt(), end, '"end" without the file: ctrl+b c opens it last');
  await writeConfig(`[tabs]\nnew_tab = "before"`);
  await waitUntil(
    () => NewTabPlacement.setting === "before",
    "[tabs] new_tab reaches the host without a restart",
  );
  Assert.equal(await newTabAt(), gBrowser.tabs.indexOf(a), '"before": right before tab a');
  await resetConfig();
  Assert.equal(NewTabPlacement.setting, "end", "the default comes back without the file");
  Assert.equal(await newTabAt(), end, '"end" again: last');
  gBrowser.removeTab(a);
  gBrowser.removeTab(b);
});

add_task(async function theme_source_and_colors_feed_the_theme() {
  // An Omarchy theme with its own status bar colour, followed as by default.
  const palette = { ...VIMMA_DARK, dark_background: "#405060" };
  const omarchy = Object.entries(palette)
    .map(([k, v]) => `${k} = "${v}"`)
    .join("\n");
  await IOUtils.writeUTF8(PathUtils.join(themeDir, "colors.toml"), omarchy);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.theme.source", "omarchy"],
      ["vimma.theme.omarchyPath", themeDir],
      ["vimma.theme.pollMs", 100],
      // a dark desktop: the built-in vimma palette's dark variant
      ["ui.systemUsesDarkTheme", 1],
    ],
  });
  await waitUntil(() => barBackground() === rgb("#405060"), "the Omarchy theme is followed");

  await writeConfig(`[theme]\nsource = "file"`);
  await waitUntil(
    () => barBackground() === rgb(VIMMA_DARK.dark_background),
    '"file": the built-in vimma',
  );

  await writeConfig(`[theme]\nsource = "file"\n[theme.colors]\ndark_background = "#203040"`);
  await waitUntil(() => barBackground() === rgb("#203040"), "[theme.colors] overrides it");

  // #1383: the removed "tokyo-night" is not refused with the file: vimma's palette applies.
  await writeConfig(`[theme]\nsource = "file"\nname = "tokyo-night"`);
  await waitUntil(
    () => barBackground() === rgb(VIMMA_DARK.dark_background),
    'name = "tokyo-night", removed: the file applies, with the built-in vimma',
  );
  Assert.deepEqual(
    ConfigHost.warnings.map((w) => w.path),
    ["theme.name"],
    "and a warning says it was removed",
  );

  await writeConfig(`[theme]\nname = "tokyo-night"`);
  await waitUntil(
    () => barBackground() === rgb("#405060"),
    "an Omarchy theme wins: Omarchy users see no change",
  );

  await resetConfig();
  await waitUntil(() => barBackground() === rgb("#405060"), "no config: Omarchy again");
  await SpecialPowers.popPrefEnv();
});

add_task(async function workspaces_from_the_file_apply_live() {
  const { WorkspaceStore } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
  );
  const { WindowWorkspaces } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  );
  const def = () => WorkspaceStore.definitions.workspaces.find((w) => w.name === "cfgws");
  /** The workspace a wait saw in the store. */
  const seen = () => found(def());
  await writeConfig(`[workspaces.cfgws]\ncolor = "green"\nicon = "tree"`);
  await waitUntil(() => def()?.source === "config", "[workspaces] reaches the store");
  Assert.equal(seen().color, "green", "with its colour");
  Assert.greater(seen().userContextId ?? 0, 0, "and a container of its own");
  await waitUntil(
    () =>
      found(found(WindowWorkspaces.get(window)).model).workspaces.some((w) => w.id === seen().id),
    "the window has the new workspace",
  );

  await resetConfig();
  await waitUntil(() => def()?.source === "runtime", "out of the file it becomes runtime");
  await WorkspaceStore.deleteWorkspace(seen().id, { confirmed: true });
});
