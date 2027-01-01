/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/tab-colors.md, sub-PRs 1 and 2. `tab_color` in a `[sites."<host>"]` table draws
// the number and name of every tab of that host in the colour's text token, in the tab line and
// the side panel: the current tab keeps its block and bold, a sleeping tab its muted name, gb's
// labels their hint colours. The colour follows the committed address, also of a background tab,
// and the config; it is the same in a private window, and shows nowhere else. `[[tab_rules]]`
// colour tabs by a domain or a URL prefix, the first rule that matches winning over `[sites]`.

"use strict";

/* global requestLongerTimeout, add_setup -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(3);

/* global focusContent, waitUntil -- from head.js */

const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

type Tab = MozTabbrowserTab;

const TABLINE = "vimma.ui.tabline";
const FIXTURE = "file_vimma_tab_colors.html";
const PATH = getRootDirectory(gTestPath).replace("chrome://mochitests/content", "");
/** The fixture on `origin`: titled "same page" on every host. */
const page = (origin: string) => `${origin}${PATH}${FIXTURE}`;
const RED = "https://example.com";
const RED_SUB = "https://test1.example.com";
const GREEN = "https://example.org";
/** A subdomain of the red site whose own table has no tab_color. */
const PLAIN_SUB = "https://test2.example.com";
const PLAIN = "http://mochi.test:8888";
const RULES = [
  '[sites."example.com"]',
  'tab_color = "red"',
  '[sites."example.org"]',
  'tab_color = "green"',
  '[sites."test2.example.com"]',
  "sleep = false",
].join("\n");

const dir = PathUtils.join(PathUtils.tempDir, `vimma-tab-colors-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");
let writes = 0;
/** Writes config.toml and waits for the poll to apply it. */
async function useConfig(text: string) {
  const marker = `# ${++writes}`;
  await IOUtils.writeUTF8(configFile, `${text}\n${marker}\n`);
  await waitUntil(
    () => JSON.stringify(ConfigHost.config?.sites ?? []) === JSON.stringify(sitesOf(text)),
    "the poll applies config.toml",
  );
}
/** The `[sites]` tables RULES-like text resolves to, as ConfigHost.config lists them. */
function sitesOf(text: string) {
  const out: { match: string; insert: string; sleep: boolean; tabColor?: string }[] = [];
  for (const line of text.split("\n")) {
    const table = /^\[sites\."(.+)"\]$/.exec(line);
    if (table) out.push({ match: table[1] as string, insert: "auto", sleep: true });
    const colour = /^tab_color = "(.+)"$/.exec(line);
    // `turquoise` is another name for cyan (behaviour 4).
    if (colour) {
      (out.at(-1) as { tabColor?: string }).tabColor =
        colour[1] === "turquoise" ? "cyan" : colour[1];
    }
    if (line === "sleep = false") (out.at(-1) as { sleep: boolean }).sleep = false;
  }
  return out;
}

const line = (win: Window = window) => win.document.getElementById("vimma-tabline") as HTMLElement;
const panel = (win: BrowserWindow = window) => (VimmaHost._state(win) as HostState).panel;
const numberOf = (tab: Tab) =>
  (tab.ownerDocument.defaultView as unknown as BrowserWindow).gBrowser.visibleTabs.indexOf(tab) + 1;
/** The tab line's entry for `tab`. */
const entry = (tab: Tab) =>
  line(tab.ownerDocument.defaultView as Window).querySelector(
    `.vimma-tabline-tab[data-number="${numberOf(tab)}"]`,
  ) as HTMLElement | null;
/** The side panel's row for `tab`, by its number. */
const row = (tab: Tab) =>
  ((tab.ownerDocument.defaultView as Window).document.querySelectorAll(
    "#vimma-panel .vimma-panel-row",
  )[numberOf(tab) - 1] ?? null) as HTMLElement | null;
const colour = (el: Element | null | undefined) => (el ? getComputedStyle(el).color : "");
const part = (el: Element | null, name: string) => el?.querySelector(name) ?? null;

/** What `var(token)` computes to as a text colour in `win`'s chrome. */
function tokenColour(token: string, win: Window = window) {
  const probe = win.document.createElement("span");
  probe.style.color = `var(${token})`;
  line(win).append(probe);
  const value = win.getComputedStyle(probe).color;
  probe.remove();
  return value;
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
  await useConfig(RULES);
  registerCleanupFunction(async () => {
    panel().close();
    closeOthers();
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
  });
});

add_task(
  async function a_tab_of_a_coloured_site_has_its_colour_in_the_tab_line_and_the_side_panel() {
    const red = await openTab(page(RED));
    const sub = await openTab(page(RED_SUB));
    const green = await openTab(page(GREEN));
    const plainSub = await openTab(page(PLAIN_SUB));
    const plain = await openTab(page(PLAIN));
    Assert.ok(panel().open(), "the side panel opens");
    const want = [
      [red, "red", tokenColour("--vimma-text-red")],
      [sub, "red", tokenColour("--vimma-text-red")],
      [green, "green", tokenColour("--vimma-text-green")],
    ] as const;
    await waitUntil(
      () => want.every(([t, name]) => entry(t)?.dataset.color === name),
      "the tab line marks each coloured tab",
    );
    for (const [t, name, value] of want) {
      const e = entry(t);
      Assert.equal(colour(part(e, ".vimma-tabline-number")), value, `${name}: the number`);
      Assert.equal(colour(part(e, ".vimma-tabline-name")), value, `${name}: the name`);
      const r = row(t);
      Assert.equal(r?.dataset.color, name, `${name}: the panel's row`);
      Assert.equal(colour(part(r, ".vimma-panel-number")), value, `${name}: the row's number`);
      Assert.equal(colour(part(r, ".vimma-panel-title")), value, `${name}: the row's title`);
    }
    // The most specific table is the site's whole rule, and a site without one has no colour.
    for (const t of [plainSub, plain]) {
      Assert.ok(!entry(t)?.hasAttribute("data-color"), `${t.linkedBrowser.currentURI?.host}: none`);
      Assert.ok(!row(t)?.hasAttribute("data-color"), "nor its row");
      Assert.equal(
        colour(part(entry(t), ".vimma-tabline-number")),
        tokenColour("--vimma-fg-dim"),
        "its number in the usual muted text",
      );
    }
    panel().close();
    closeOthers();
  },
);

add_task(async function the_current_tab_keeps_its_block_and_bold_with_the_colour_on_its_text() {
  const plain = await openTab(page(PLAIN), { select: true });
  const red = await openTab(page(RED), { select: true });
  await waitUntil(
    () => entry(red)?.hasAttribute("current") && entry(red)?.dataset.color === "red",
    "the current tab is coloured",
  );
  gBrowser.selectedTab = plain;
  await waitUntil(() => entry(plain)?.hasAttribute("current"), "the plain tab is current");
  const uncoloured = getComputedStyle(entry(plain) as HTMLElement);
  const block = { bg: uncoloured.backgroundColor, weight: uncoloured.fontWeight };
  gBrowser.selectedTab = red;
  await waitUntil(() => entry(red)?.hasAttribute("current"), "the red tab is current");
  const e = entry(red) as HTMLElement;
  Assert.equal(getComputedStyle(e).backgroundColor, block.bg, "the same block");
  Assert.equal(getComputedStyle(e).fontWeight, block.weight, "the same weight");
  Assert.greaterOrEqual(Number(getComputedStyle(e).fontWeight), 700, "bold");
  const value = tokenColour("--vimma-text-red");
  Assert.equal(colour(part(e, ".vimma-tabline-number")), value, "its number in the colour");
  Assert.equal(colour(part(e, ".vimma-tabline-name")), value, "its name in the colour");
  closeOthers();
});

add_task(async function a_background_tab_that_navigates_to_another_site_changes_colour() {
  const here = await openTab(page(PLAIN), { select: true });
  const t = await openTab(page(RED));
  Assert.ok(panel().open(), "the side panel opens");
  await waitUntil(() => entry(t)?.dataset.color === "red", "red at first");
  await waitUntil(() => row(t)?.dataset.color === "red", "in the panel too");
  // Same title on both hosts: only the address changes, in a tab that is not selected.
  const url = page(GREEN);
  BrowserTestUtils.startLoadingURIString(t.linkedBrowser, url);
  await BrowserTestUtils.browserLoaded(t.linkedBrowser, false, url);
  Assert.equal(gBrowser.selectedTab, here, "the tab stayed in the background");
  await waitUntil(() => entry(t)?.dataset.color === "green", "the tab line follows the address");
  await waitUntil(() => row(t)?.dataset.color === "green", "and the side panel");
  const none = page(PLAIN);
  BrowserTestUtils.startLoadingURIString(t.linkedBrowser, none);
  await BrowserTestUtils.browserLoaded(t.linkedBrowser, false, none);
  await waitUntil(() => !entry(t)?.hasAttribute("data-color"), "a site without one: no colour");
  await waitUntil(() => !row(t)?.hasAttribute("data-color"), "in either list");
  panel().close();
  closeOthers();
});

add_task(async function a_sleeping_tab_keeps_the_colour_on_its_number_and_a_muted_name() {
  await openTab(page(PLAIN), { select: true });
  const t = await openTab(page(RED));
  Assert.ok(panel().open(), "the side panel opens");
  await gBrowser.prepareDiscardBrowser(t);
  Assert.ok(gBrowser.discardBrowser(t, false), "Firefox discards the tab");
  await waitUntil(
    () =>
      entry(t)?.hasAttribute("asleep") &&
      row(t)?.hasAttribute("asleep") &&
      entry(t)?.dataset.color === "red",
    "asleep, and still red by the address it will load",
  );
  const red = tokenColour("--vimma-text-red");
  const dim = tokenColour("--vimma-fg-dim");
  Assert.equal(colour(part(entry(t), ".vimma-tabline-number")), red, "its number keeps the colour");
  Assert.equal(colour(part(entry(t), ".vimma-tabline-name")), dim, "its name stays muted");
  Assert.equal(colour(part(row(t), ".vimma-panel-number")), red, "the row's number too");
  Assert.equal(colour(part(row(t), ".vimma-panel-title")), dim, "the row's title stays muted");
  panel().close();
  closeOthers();
});

// Behaviour 9: a tab restored at startup has never loaded; its lazy browser answers the address
// it will load, which colours it.
add_task(async function a_tab_that_never_loaded_is_coloured_by_the_address_it_will_load() {
  await openTab(page(PLAIN), { select: true });
  const t = BrowserTestUtils.addTab(gBrowser, page(GREEN), { createLazyBrowser: true }) as Tab;
  Assert.ok(!t.linkedPanel, "the tab has no loaded page");
  await waitUntil(() => entry(t)?.dataset.color === "green", "green before it loads");
  Assert.ok(!t.linkedPanel, "and it is still not loaded");
  closeOthers();
});

add_task(async function gb_labels_keep_the_hint_colours_beside_a_coloured_entry() {
  await openTab(page(PLAIN), { select: true });
  const t = await openTab(page(RED));
  await waitUntil(() => entry(t)?.dataset.color === "red", "coloured");
  await focusContent(gBrowser.selectedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("b");
  await waitUntil(() => !!part(entry(t), ".vimma-tabline-label"), "gb labels the tabs");
  const label = part(entry(t), ".vimma-tabline-label") as HTMLElement;
  Assert.equal(colour(label), tokenColour("--vimma-hint-fg"), "the label's text: the hint's");
  Assert.equal(
    getComputedStyle(label).backgroundColor,
    (() => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--vimma-hint-bg)";
      line().append(probe);
      const value = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return value;
    })(),
    "the label's background: the hint's",
  );
  const red = tokenColour("--vimma-text-red");
  Assert.equal(colour(part(entry(t), ".vimma-tabline-number")), red, "the number beside it: red");
  Assert.equal(colour(part(entry(t), ".vimma-tabline-name")), red, "the name beside it: red");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !part(entry(t), ".vimma-tabline-label"), "Esc ends the labels");
  closeOthers();
});

add_task(async function a_config_change_recolours_the_open_tabs() {
  const t = await openTab(page(RED));
  const g = await openTab(page(GREEN));
  Assert.ok(panel().open(), "the side panel opens");
  await waitUntil(
    () => entry(t)?.dataset.color === "red" && entry(g)?.dataset.color === "green",
    "the first rules",
  );
  await useConfig(
    ['[sites."example.com"]', 'tab_color = "turquoise"', '[sites."example.org"]'].join("\n"),
  );
  await waitUntil(
    () => entry(t)?.dataset.color === "cyan" && !entry(g)?.hasAttribute("data-color"),
    "the open tabs take the new rules in the tab line",
  );
  await waitUntil(
    () => row(t)?.dataset.color === "cyan" && !row(g)?.hasAttribute("data-color"),
    "and in the open side panel",
  );
  Assert.equal(
    colour(part(entry(t), ".vimma-tabline-name")),
    tokenColour("--vimma-text-cyan"),
    "turquoise draws as cyan",
  );
  await useConfig(RULES);
  await waitUntil(() => entry(g)?.dataset.color === "green", "back to the first rules");
  panel().close();
  closeOthers();
});

add_task(async function a_private_window_colours_its_tabs_by_the_same_rules() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await SpecialPowers.pushPrefEnv({ set: [[TABLINE, "always"]] });
  const t = await openTab(page(GREEN), { win: priv, select: true });
  await openTab(page(PLAIN), { win: priv });
  await waitUntil(() => entry(t)?.dataset.color === "green", "the private window colours it");
  Assert.equal(
    colour(part(entry(t), ".vimma-tabline-name")),
    tokenColour("--vimma-text-green", priv),
    "in the private window's green",
  );
  await SpecialPowers.popPrefEnv();
  await BrowserTestUtils.closeWindow(priv);
  await SimpleTest.promiseFocus(window);
});

add_task(async function the_status_bar_and_the_tab_search_rows_carry_no_tab_colour() {
  await openTab(page(RED), { select: true });
  await openTab(page(GREEN));
  const bar = document.getElementById("vimma-statusbar") as HTMLElement;
  await waitUntil(() => !!line().querySelector("[data-color]"), "the tab line is coloured");
  Assert.equal(bar.querySelectorAll("[data-color]").length, 0, "nothing in the status bar");
  const colours = new Set(
    ["red", "green"].map((c) => tokenColour(`--vimma-text-${c}`)).filter(Boolean),
  );
  for (const seg of bar.querySelectorAll("[data-segment]")) {
    const text = seg.textContent ?? "";
    if (!text.includes("same page")) continue;
    Assert.ok(!colours.has(colour(seg)), "the status bar's title is not drawn in a tab's colour");
  }
  await focusContent(gBrowser.selectedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "normal mode");
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("g");
  const picker = () => document.getElementById("vimma-picker") as HTMLDialogElement | null;
  await waitUntil(() => !!picker()?.open, "ctrl+b g opens tab search");
  const rows = [...(picker() as HTMLElement).querySelectorAll("[role=option]")];
  Assert.greater(rows.length, 1, "tab search lists the tabs");
  Assert.equal(
    (picker() as HTMLElement).querySelectorAll("[data-color]").length,
    0,
    "its rows carry no tab colour",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !picker()?.open, "Esc closes it");
  closeOthers();
});

add_task(
  async function a_coloured_entrys_text_for_a_screen_reader_is_its_name_without_the_colour() {
    const red = await openTab(page(RED));
    const plain = await openTab(page(PLAIN));
    Assert.ok(panel().open(), "the side panel opens");
    // The line draws a title on the frame after the tab takes it: both entries by title first.
    const name = (t: Tab) => part(entry(t), ".vimma-tabline-name")?.textContent;
    await waitUntil(
      () =>
        entry(red)?.dataset.color === "red" &&
        name(red) === "same page" &&
        name(plain) === "same page",
      "both entries drawn by their title, the red one coloured",
    );
    const said = (e: Element | null) =>
      (e?.textContent ?? "").replace(
        String(e?.querySelector(".vimma-tabline-number")?.textContent),
        "",
      );
    Assert.equal(said(entry(red)), said(entry(plain)), "the same words as an uncoloured tab's");
    Assert.ok(!/red/i.test(entry(red)?.textContent ?? ""), "the colour is not said");
    Assert.ok(!entry(red)?.hasAttribute("aria-label"), "nor given as a label");
    Assert.equal(
      row(red)?.querySelector(".vimma-panel-title")?.textContent,
      "same page",
      "the row says its title",
    );
    Assert.ok(!/red/i.test(row(red)?.textContent ?? ""), "and not its colour");
    panel().close();
    closeOthers();
  },
);

/** Writes config.toml with `count` `[[tab_rules]]` rules, and waits until they apply. */
async function useTabRules(text: string, count: number) {
  await useConfig(text);
  await waitUntil(
    () => ConfigHost.config?.tabRules?.length === count,
    "the poll applies the [[tab_rules]] rules",
  );
}

// Behaviours 2 and 3: the list colours by domain and by URL prefix, the first matching rule
// wins, and it wins over [sites]; a tab that moves to another prefix of the same host, in the
// background or by pushState, takes the new rule's colour.
add_task(async function tab_rules_colour_by_domain_and_url_prefix_before_sites() {
  const work = `${page(RED)}?work`;
  await useTabRules(
    [
      '[sites."example.com"]',
      'tab_color = "red"',
      '[sites."example.org"]',
      'tab_color = "green"',
      "[[tab_rules]]",
      `url = "${work}"`,
      'color = "blue"',
      "[[tab_rules]]",
      'domain = "*.example.com"',
      'color = "yellow"',
      "[[tab_rules]]",
      `url = "${page(RED)}"`,
      'color = "pink"',
      "[[tab_rules]]",
      'url = "about:robots"',
      'color = "purple"',
    ].join("\n"),
    4,
  );
  const plain = await openTab(page(PLAIN), { select: true });
  const blue = await openTab(work);
  const pink = await openTab(page(RED));
  const other = await openTab(`${page(RED)}?workshop`);
  const sub = await openTab(page(RED_SUB));
  const green = await openTab(page(GREEN));
  const robots = BrowserTestUtils.addTab(gBrowser, "about:robots") as Tab;
  await BrowserTestUtils.browserLoaded(robots.linkedBrowser, false, "about:robots");
  Assert.ok(panel().open(), "the side panel opens");
  const want = [
    [blue, "blue", "the first rule, over a later prefix and over [sites]"],
    [pink, "pink", "a URL prefix over [sites]"],
    [other, "pink", "a prefix ends on a boundary: ?workshop is not ?work"],
    [sub, "yellow", "*. matches a subdomain"],
    [green, "green", "[sites] colours what no rule matches"],
    [robots, "purple", "a url rule colours an about: page"],
  ] as const;
  await waitUntil(
    () => want.every(([t, name]) => entry(t)?.dataset.color === name),
    "the tab line colours each tab by its rule",
  );
  // pink and purple draw in the magentas (vimma-core's WORKSPACE_COLOR_TOKENS).
  const token = (name: string) =>
    ({ pink: "--vimma-text-bright-magenta", purple: "--vimma-text-magenta" })[name] ??
    `--vimma-text-${name}`;
  for (const [t, name, why] of want) {
    const value = tokenColour(token(name));
    Assert.equal(colour(part(entry(t), ".vimma-tabline-name")), value, `${why}: the tab line`);
    Assert.equal(row(t)?.dataset.color, name, `${why}: the side panel's row`);
    Assert.equal(colour(part(row(t), ".vimma-panel-title")), value, `${why}: the row's title`);
  }
  Assert.ok(!entry(plain)?.hasAttribute("data-color"), "a page no rule matches has none");

  // A background tab that loads another prefix of the same host changes colour.
  BrowserTestUtils.startLoadingURIString(pink.linkedBrowser, work);
  await BrowserTestUtils.browserLoaded(pink.linkedBrowser, false, work);
  Assert.equal(gBrowser.selectedTab, plain, "the tab stayed in the background");
  await waitUntil(() => entry(pink)?.dataset.color === "blue", "it takes the new prefix's colour");
  await waitUntil(() => row(pink)?.dataset.color === "blue", "in the side panel too");
  // So does a change of address within the document.
  await SpecialPowers.spawn(other.linkedBrowser, [], () => {
    content.history.pushState(null, "", "?work");
  });
  await waitUntil(() => entry(other)?.dataset.color === "blue", "pushState to ?work: blue");

  // A config change: without the list, [sites] colours the host again.
  await useTabRules(RULES, 0);
  await waitUntil(
    () =>
      [blue, pink, other, sub].every((t) => entry(t)?.dataset.color === "red") &&
      !entry(robots)?.hasAttribute("data-color"),
    "the open tabs take [sites]' colours once the rules are gone",
  );
  panel().close();
  closeOthers();
});
