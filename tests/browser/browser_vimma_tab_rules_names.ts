/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tab-colors.md, sub-PR 3 (behaviours 16 to 24). `prefix`, `suffix` and `label`
// in a `[[tab_rules]]` rule name the tabs it matches wherever a tab's name shows: the tab line,
// the side panel, the status bar's title and tab search. The name follows the committed address
// (pushState too) and the config, a rename wins over it, and it is display only: the page's
// title, Firefox's tab label and what the control socket and the agent tools report stay the
// page's own.

"use strict";

/* global requestLongerTimeout, add_setup -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(3);

/* global focusContent, runCommandLine, waitUntil -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { tabTitle, describeTab } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-tabs.mjs",
);

type Tab = MozTabbrowserTab;

const TABLINE = "vimma.ui.tabline";
const FIXTURE = "file_vimma_tab_colors.html";
const PATH = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
/** The fixture on `origin`: titled "same page" on every host. */
const page = (origin: string) => `${origin}${PATH}${FIXTURE}`;
const EX = "https://example.com";
const EX_SUB = "https://test1.example.com";
const ORG = "https://example.org";
const PLAIN = "http://mochi.test:8888";
const RULES = [
  "[ui]",
  "tabline_width = 40",
  "[[tab_rules]]",
  'domain = "test1.example.com"',
  'suffix = " · one"',
  'color = "blue"',
  "[[tab_rules]]",
  'domain = "example.com"',
  'prefix = "[EX] "',
  "[[tab_rules]]",
  'domain = "example.org"',
  'label = "org page"',
].join("\n");

const dir = PathUtils.join(PathUtils.tempDir, `vimma-tab-rules-names-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
let writes = 0;
/** Writes config.toml and waits for the poll to apply its `count` rules. */
async function useConfig(text: string, count: number) {
  const marker = `# ${++writes}`;
  await IOUtils.writeUTF8(configFile, `${text}\n${marker}\n`);
  const want = JSON.stringify(text.split("\n").filter((l) => /^(prefix|suffix|label) = /.test(l)));
  await waitUntil(() => {
    const rules = ConfigHost.config?.tabRules ?? [];
    const names = rules.flatMap((r: Record<string, unknown>) =>
      ["suffix", "prefix", "label"]
        .filter((k) => r[k] !== undefined)
        .map((k) => `${k} = ${JSON.stringify(r[k])}`),
    );
    return rules.length === count && JSON.stringify(names.sort()) === sortedJson(want);
  }, "the poll applies config.toml");
}
const sortedJson = (json: string) => JSON.stringify((JSON.parse(json) as string[]).sort());

const line = (win: Window = window) => win.document.getElementById("vimma-tabline") as HTMLElement;
const panel = (win: BrowserWindow = window) => (VimmaHost._state(win) as HostState).panel;
const winOf = (tab: Tab) => tab.ownerDocument.defaultView as unknown as BrowserWindow;
const numberOf = (tab: Tab) => winOf(tab).gBrowser.visibleTabs.indexOf(tab) + 1;
/** The name the tab line shows for `tab`. */
const lineName = (tab: Tab) =>
  line(winOf(tab))
    .querySelector(`.vimma-tabline-tab[data-number="${numberOf(tab)}"] .vimma-tabline-name`)
    ?.textContent?.trim() ?? null;
/** The title the side panel's row shows for `tab`. */
function rowName(tab: Tab) {
  const rows = winOf(tab).document.querySelectorAll("#vimma-panel .vimma-panel-row");
  return rows[numberOf(tab) - 1]?.querySelector(".vimma-panel-title")?.textContent?.trim() ?? null;
}

/** A tab showing `url`, in the background unless `select`. */
async function openTab(url: string, { select = false, win = window as BrowserWindow } = {}) {
  const t = BrowserTestUtils.addTab(win.gBrowser, url) as Tab;
  await BrowserTestUtils.browserLoaded(t.linkedBrowser, false, url);
  if (select) win.gBrowser.selectedTab = t;
  await waitUntil(() => t.label === "same page" && !t.hasAttribute("busy"), "the tab is titled");
  return t;
}

function closeOthers(win: BrowserWindow = window) {
  while (win.gBrowser.tabs.length > 1) win.gBrowser.removeTab(win.gBrowser.tabs.at(-1) as Tab);
}

add_setup(async function () {
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  await SpecialPowers.pushPrefEnv({
    set: [
      [TABLINE, "always"],
      ["vimma.config.path", configFile],
      ["vimma.config.pollMs", 100],
    ],
  });
  await (WindowWorkspaces.get(window) as WindowWorkspacesImpl).ready;
  await useConfig(RULES, 3);
  registerCleanupFunction(async () => {
    panel().close();
    closeOthers();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
});

add_task(async function a_tab_of_a_named_site_shows_its_rules_name_in_every_list() {
  const plain = await openTab(page(PLAIN), { select: true });
  const ex = await openTab(page(EX));
  const sub = await openTab(page(EX_SUB));
  const org = await openTab(page(ORG));
  Assert.ok(panel().open(), "the side panel opens");
  const want = [
    [ex, "[EX] same page", "a prefix"],
    [sub, "same page · one", "the first rule with a name: a suffix"],
    [org, "org page", "a label in place of the title"],
    [plain, "same page", "a page no rule names"],
  ] as const;
  await waitUntil(
    () => want.every(([t, name]) => lineName(t) === name),
    "the tab line shows each rule's name",
  );
  for (const [t, name, why] of want) {
    Assert.equal(rowName(t), name, `${why}: the side panel's row`);
  }
  // The colour of the suffix's rule still applies (behaviour 18).
  Assert.equal(
    line()
      .querySelector(`.vimma-tabline-tab[data-number="${numberOf(sub)}"]`)
      ?.getAttribute("data-color"),
    "blue",
    "the naming rule's colour",
  );
  panel().close();

  // The status bar's title, with the tab line off so that the bar shows it.
  await SpecialPowers.pushPrefEnv({ set: [[TABLINE, "never"]] });
  gBrowser.selectedTab = ex;
  const bar = document.getElementById("vimma-statusbar") as HTMLElement;
  const title = () => bar.querySelector('[data-segment="title"]')?.textContent?.trim();
  await waitUntil(() => title() === "[EX] same page", "the status bar's title has the prefix");
  await SpecialPowers.popPrefEnv();

  // Tab search shows the name and finds the tab by the rule's text.
  gBrowser.selectedTab = plain;
  await focusContent(gBrowser.selectedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("g");
  const picker = () => document.getElementById("vimma-picker") as HTMLDialogElement | null;
  const titles = () =>
    [...(picker()?.querySelectorAll("[role=option] .vimma-picker-title") ?? [])].map((e) =>
      e.textContent?.trim(),
    );
  await waitUntil(() => !!picker()?.open, "ctrl+b g opens tab search");
  await waitUntil(
    () => ["[EX] same page", "same page · one", "org page"].every((n) => titles().includes(n)),
    "tab search shows each rule's name",
  );
  for (const ch of "org") EventUtils.synthesizeKey(ch);
  await waitUntil(
    () => titles().length === 1 && titles()[0] === "org page",
    "typing the label finds that tab alone",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !picker()?.open, "Esc closes it");
  closeOthers();
});

add_task(async function the_tab_commands_list_shows_each_tabs_name_and_finds_it_by_that_name() {
  const plain = await openTab(page(PLAIN), { select: true });
  const ex = await openTab(page(EX));
  const org = await openTab(page(ORG));
  const renamed = await openTab(page(EX), { select: true });
  await focusContent(renamed.linkedBrowser);
  await runCommandLine("tabrename mine");
  await waitUntil(() => lineName(renamed) === "mine", "the rename shows");
  gBrowser.selectedTab = plain;
  await focusContent(plain.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("tab ");
  const rows = () =>
    [...document.querySelectorAll("#vimma-cmdline [role=option]")].map((r) => [
      (r as HTMLElement).dataset.value,
      r.querySelector(".vimma-cmdline-description")?.textContent,
    ]);
  const want = [
    [plain, "same page"],
    [ex, "[EX] same page"],
    [org, "org page"],
    [renamed, "mine"],
  ] as const;
  await waitUntil(
    () =>
      want.every(([t, name]) => rows().some(([v, d]) => v === `tab ${numberOf(t)}` && d === name)),
    "`:tab ` lists each tab with its rule's name, and a rename bare",
  );
  EventUtils.sendString("org");
  await waitUntil(
    () => rows().length === 1 && rows()[0]![0] === `tab ${numberOf(org)}`,
    "typing the label leaves that tab alone",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  closeOthers();
});

add_task(
  async function a_pushstate_to_another_path_changes_the_name_and_a_title_keeps_the_prefix() {
    const ex = `${page(EX)}?ex`;
    // The url rule comes first: a later one would never name a tab the domain rule names.
    await useConfig(
      [
        "[ui]",
        "tabline_width = 40",
        "[[tab_rules]]",
        `url = "${page(EX)}?work"`,
        'label = "work"',
        "[[tab_rules]]",
        'domain = "example.com"',
        'prefix = "[EX] "',
      ].join("\n"),
      2,
    );
    await openTab(page(PLAIN), { select: true });
    const t = await openTab(ex);
    await waitUntil(() => lineName(t) === "[EX] same page", "the domain rule's prefix at first");
    await SpecialPowers.spawn(t.linkedBrowser, [], () => {
      content.history.pushState(null, "", "?work");
    });
    await waitUntil(() => lineName(t) === "work", "a pushState to ?work takes that rule's label");
    await SpecialPowers.spawn(t.linkedBrowser, [], () => {
      content.history.pushState(null, "", "?home");
    });
    await waitUntil(() => lineName(t) === "[EX] same page", "and back to the prefix");
    await SpecialPowers.spawn(t.linkedBrowser, [], () => {
      content.document.title = "new title";
    });
    await waitUntil(() => lineName(t) === "[EX] new title", "a new title keeps the prefix");
    await useConfig(RULES, 3);
    closeOthers();
  },
);

add_task(async function a_rename_hides_the_rules_name_and_clearing_it_brings_the_name_back() {
  await openTab(page(PLAIN));
  const t = await openTab(page(EX), { select: true });
  await waitUntil(() => lineName(t) === "[EX] same page", "the rule's name");
  await focusContent(t.linkedBrowser);
  await runCommandLine("tabrename mine");
  await waitUntil(() => lineName(t) === "mine", "a rename is shown bare in the tab line");
  Assert.ok(panel().open(), "the side panel opens");
  await waitUntil(() => rowName(t) === "mine", "and in the side panel");
  panel().close();
  // An empty name in the rename prompt clears the rename.
  await focusContent(t.linkedBrowser);
  await runCommandLine("tabrename");
  const input = () => document.getElementById("vimma-rename-input") as HTMLInputElement | null;
  await waitUntil(() => !!input() && document.activeElement === input(), "the rename prompt");
  (input() as HTMLInputElement).select();
  EventUtils.synthesizeKey("KEY_Backspace");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => lineName(t) === "[EX] same page", "clearing it brings the name back");
  closeOthers();
});

add_task(async function a_sleeping_tab_is_named_by_its_address() {
  await openTab(page(PLAIN), { select: true });
  const t = await openTab(page(EX));
  await gBrowser.prepareDiscardBrowser(t);
  Assert.ok(gBrowser.discardBrowser(t, false), "Firefox discards the tab");
  await waitUntil(() => t.hasAttribute("pending") || !t.linkedPanel, "the tab sleeps");
  await waitUntil(() => lineName(t) === "[EX] same page", "asleep, still named by its address");
  const lazy = BrowserTestUtils.addTab(gBrowser, page(ORG), { createLazyBrowser: true }) as Tab;
  await waitUntil(() => lineName(lazy) === "org page", "a lazy tab is named");
  Assert.ok(!lazy.linkedPanel, "and it is still not loaded");
  closeOthers();
});

add_task(async function a_config_change_renames_the_open_tabs() {
  const t = await openTab(page(EX));
  const o = await openTab(page(ORG));
  await waitUntil(
    () => lineName(t) === "[EX] same page" && lineName(o) === "org page",
    "the first rules",
  );
  await useConfig(
    ["[ui]", "tabline_width = 40", "[[tab_rules]]", 'domain = "example.com"', 'label = "ex"'].join(
      "\n",
    ),
    1,
  );
  await waitUntil(
    () => lineName(t) === "ex" && lineName(o) === "same page",
    "the open tabs take the new rules",
  );
  await useConfig(RULES, 3);
  await waitUntil(() => lineName(o) === "org page", "back to the first rules");
  closeOthers();
});

// Behaviour 22 and decision 23: an agent or a script that reads a tab's title gets what the page
// set, whatever the user's display rules are.
add_task(async function document_title_and_the_control_sockets_title_are_the_pages_own() {
  const t = await openTab(page(EX), { select: true });
  const o = await openTab(page(ORG));
  await waitUntil(
    () => lineName(t) === "[EX] same page" && lineName(o) === "org page",
    "both tabs named by their rules",
  );
  for (const tab of [t, o]) {
    const title = await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.title);
    Assert.equal(title, "same page", "document.title is the page's");
    Assert.equal(tab.label, "same page", "Firefox's tab label is the page's");
    Assert.equal(tabTitle(tab), "same page", "the agent tools' title is the page's");
    Assert.equal(describeTab(tab).title, "same page", "and the agent's tab description");
  }
  const state = VimmaControl._commands.state() as { tabs: { url: string; title: string }[] };
  for (const tab of [t, o]) {
    const spec = tab.linkedBrowser.currentURI?.spec;
    const entry = state.tabs.find((x) => x.url === spec);
    Assert.equal(entry?.title, "same page", "the control socket's title is the page's");
    Assert.equal(entry?.url, spec, "and its address");
  }
  closeOthers();
});

add_task(async function a_private_window_names_its_tabs_by_the_same_rules() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SpecialPowers.pushPrefEnv({ set: [[TABLINE, "always"]] });
  const t = await openTab(page(EX), { win: priv, select: true });
  await openTab(page(PLAIN), { win: priv });
  await waitUntil(() => lineName(t) === "[EX] same page", "the private window names it");
  await SpecialPowers.popPrefEnv();
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
});
