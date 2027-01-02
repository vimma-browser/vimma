/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-help.md, delivery 2: `:help <words>`, `:guide` and about:vimma-guide,
// the guide the build carries (behaviours 3 to 10), behind vimma.feature.agent_help (decision 19).
// The page reads the documents tools/sync-docs.ts bundled from docs/, so the sections named here
// are the guide's own.

"use strict";

/* global waitUntil, runCommandLine, waitForNotice, focusContent -- from head.js */
/* global Components -- the component registrar, which says whether the page is registered */

const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { AboutVimma } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/control.mjs",
);

const FLAG = "vimma.feature.agent_help";
const PAGE = "about:vimma-guide";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-guide";

/** Whether about:vimma-guide resolves now: Cc keeps a contract it has looked up once. */
const registered = () =>
  Components.manager.QueryInterface(Ci.nsIComponentRegistrar).isContractIDRegistered(CONTRACT);

const guideTabs = () =>
  [...gBrowser.tabs].filter((t) => t.linkedBrowser.currentURI.specIgnoringRef === PAGE);

/** The page's document once it has drawn the section its address names (in the parent). */
async function pageOf(tab: MozTabbrowserTab, section: string) {
  const browser = tab.linkedBrowser;
  await waitUntil(
    () => {
      const root = browser.contentDocument?.documentElement;
      return (
        browser.currentURI.specIgnoringRef === PAGE &&
        root?.dataset.ready === "true" &&
        root.dataset.section === section
      );
    },
    `the page drew ${section || "its contents"}`,
  );
  return browser.contentDocument as Document;
}

/** Runs `line` from a web page's tab and resolves with the page's tab once it has drawn. */
async function openFromCommand(line: string, section: string) {
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.startsWith(PAGE), true);
  await runCommandLine(line);
  const tab = await opened;
  return { tab, doc: await pageOf(tab, section) };
}

/** The completion list's rows while the command line is open: each name and description. */
const completions = () =>
  [...document.querySelectorAll("#vimma-cmdline [role=option]")].map((row) => [
    row.querySelector(".vimma-cmdline-name")?.textContent,
    row.querySelector(".vimma-cmdline-description")?.textContent,
  ]);

/** The command line's error as it shows. */
const cmdlineError = () =>
  document.querySelector("#vimma-cmdline .vimma-cmdline-error")?.textContent ?? "";

/** Whether ctrl+b ? shows the guide row: opens the help overlay, reads, closes it. */
async function helpShowsGuide() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("?", { shiftKey: true });
  const help = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
  await waitUntil(() => help()?.open, "the help overlay opens");
  const row = help()?.querySelector('[data-action="guide"]') as HTMLElement | null;
  const shown = !!row && BrowserTestUtils.isVisible(row);
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "the help overlay closes");
  return shown;
}

/** Back to one tab. */
function tidy() {
  while (gBrowser.tabs.length > 1) {
    BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
  }
}

add_task(async function with_the_flag_off_the_commands_and_the_page_are_absent() {
  Assert.equal(Services.prefs.getBoolPref(FLAG, false), false, "decision 19: off by default");
  Assert.ok(!registered(), "about:vimma-guide is not registered");
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  for (const [line, said] of [
    ["guide", 'not a command: "guide"'],
    ["help tab line", ":help takes no argument"],
  ]) {
    await runCommandLine(line as string);
    await waitUntil(() => cmdlineError().includes(said as string), `:${line} says ${said}`);
    EventUtils.synthesizeKey("KEY_Escape");
  }
  Assert.deepEqual(guideTabs(), [], "nothing opened");
  Assert.ok(!(await helpShowsGuide()), "ctrl+b ? lists no guide row");
  Assert.ok(
    !(await AboutVimma.collect(window)).bindings.some((b) => b.name === "guide"),
    "about:vimma lists no guide action",
  );
  tidy();
});

add_task(async function the_flag_registers_the_page_and_takes_it_away() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  Assert.ok(registered(), "about:vimma-guide exists while the flag is on");
  Assert.ok(await helpShowsGuide(), "ctrl+b ? lists the guide row");
  Assert.ok(
    (await AboutVimma.collect(window)).bindings.some((b) => b.name === "guide"),
    "about:vimma lists the guide action",
  );
  await SpecialPowers.popPrefEnv();
  Assert.ok(!registered(), "and not once it is off again");
});

add_task(async function help_words_opens_the_matching_section() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  const { tab, doc } = await openFromCommand("help tab line", "tab-line");
  Assert.equal(gBrowser.selectedTab, tab, "the page's tab is selected");
  Assert.equal(tab.linkedBrowser.currentURI.spec, `${PAGE}#tab-line`, "at the section's anchor");
  Assert.equal(doc.querySelector("main h2")?.textContent, "Tab line", "it draws the section");
  const path = [...doc.querySelectorAll(".guide-path a")].map((a) => a.textContent);
  Assert.equal(path[0], "Contents", "the way back to the contents");
  Assert.ok(path.length > 1, "and the titles above the section, each a link");
  const turn = doc.querySelectorAll(".guide-turn a");
  Assert.equal(turn.length, 2, "links to the section before and after");
  // `:h` with other words reuses the workspace's page (behaviour 4).
  await runCommandLine("h Managing workspaces");
  await pageOf(tab, "managing-workspaces");
  Assert.deepEqual(guideTabs(), [tab], "the same tab shows the new section");
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function guide_alone_opens_the_contents_and_guide_words_a_section() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  const { doc } = await openFromCommand("guide", "");
  const links = [...doc.querySelectorAll(".guide-contents a")];
  Assert.greater(links.length, 150, "behaviour 5: every heading as a link");
  Assert.ok(
    links.every((a) => a.getAttribute("href")?.startsWith("#")),
    "each opens in the page",
  );
  Assert.ok(
    links.some((a) => a.getAttribute("href") === "#limits:copy-mode"),
    "docs/limits.md's headings are there too",
  );
  tidy();
  await openFromCommand("guide tab line", "tab-line");
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function no_match_opens_nothing_and_says_so() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  await runCommandLine("help qwzxvj");
  await waitForNotice("no section of the guide matches qwzxvj");
  Assert.deepEqual(guideTabs(), [], "behaviour 6: nothing opened");
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function help_command_completes_sections_best_first() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.com/");
  await focusContent(gBrowser.selectedBrowser);
  EventUtils.synthesizeKey(":", { shiftKey: true });
  EventUtils.sendString("help tab line");
  await waitUntil(() => completions().length > 0, "the sections are listed");
  const rows = completions();
  Assert.lessOrEqual(rows.length, 10, "at most ten");
  Assert.deepEqual(
    rows[0],
    ["Tab line", "Vimma user guide › Status bar"],
    "the best first, with its path",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_section_link_stays_in_the_page_and_the_page_makes_no_request() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  const requests: string[] = [];
  const seen = (subject: nsISupports) => {
    requests.push(subject.QueryInterface(Ci.nsIChannel).URI.spec);
  };
  Services.obs.addObserver(seen, "http-on-opening-request");
  try {
    const { tab, doc } = await openFromCommand("help tab line", "tab-line");
    const before = tab.linkedBrowser.browsingContext?.currentWindowGlobal;
    const next = doc.querySelector(".guide-turn span:last-child a") as HTMLAnchorElement;
    const hash = (next.getAttribute("href") ?? "").slice(1);
    next.click();
    await pageOf(tab, hash);
    Assert.equal(
      tab.linkedBrowser.browsingContext?.currentWindowGlobal,
      before,
      "behaviour 7: the same document draws the other section",
    );
    const contents = doc.querySelector(".guide-path a") as HTMLAnchorElement;
    contents.click();
    await pageOf(tab, "");
    Assert.deepEqual(guideTabs(), [tab], "one page tab");
    const web = [...doc.querySelectorAll("a[href]")].filter(
      (a) => !a.getAttribute("href")?.startsWith("#"),
    );
    Assert.deepEqual(web, [], "the contents link nowhere but the page");
  } finally {
    Services.obs.removeObserver(seen, "http-on-opening-request");
  }
  Assert.deepEqual(
    requests.filter((u) => !u.startsWith("https://example.com/")),
    [],
    "the page made no request",
  );
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function a_link_out_of_the_build_goes_to_github_at_the_release_tag() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  // "config.toml" links docs/config.md, which the build does not carry.
  await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}#configtoml`);
  const doc = await pageOf(gBrowser.selectedTab, "configtoml");
  const out = [...doc.querySelectorAll("main a[href]")]
    .map((a) => a.getAttribute("href") ?? "")
    .filter((href) => !href.startsWith("#"));
  Assert.ok(
    out.some((href) =>
      /^https:\/\/github\.com\/vimma-browser\/vimma\/blob\/(v\d[^/]*|main)\/docs\/config\.md/.test(
        href,
      ),
    ),
    `docs/config.md opens on GitHub: ${out.join(", ")}`,
  );
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function the_keys_of_a_page_work_on_it() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  const { VimmaHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
  );
  const { tab, doc } = await openFromCommand("help tab line", "tab-line");
  await focusContent(tab.linkedBrowser);
  const next = doc.querySelector(".guide-turn span:last-child a") as HTMLAnchorElement;
  const hash = (next.getAttribute("href") ?? "").slice(1);
  next.scrollIntoView();
  EventUtils.synthesizeKey("f");
  await waitUntil(() => VimmaHost._hints(window)?.hints.length, "f draws the links' labels");
  const hints = VimmaHost._hints(window) as HostHints;
  const r = next.getBoundingClientRect();
  const label = hints.hints.find(
    (h) =>
      r.x + 1 >= h.target.rect.x &&
      r.x + 1 <= h.target.rect.x + h.target.rect.width &&
      r.y + 1 >= h.target.rect.y &&
      r.y + 1 <= h.target.rect.y + h.target.rect.height,
  )?.label as string;
  Assert.ok(label, "the next section's link has a label");
  for (const c of label) EventUtils.synthesizeKey(c);
  await pageOf(tab, hash);
  tidy();
  await SpecialPowers.popPrefEnv();
});

add_task(async function the_page_never_opens_in_the_agent_workspace() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  const home = WorkspaceStore.addWorkspace({
    name: "gd-home",
    color: "green",
    icon: "tree",
  }) as ContainedWorkspace;
  try {
    ww.switchTo({ id: home.id });
    await waitUntil(() => ww.model.active === home.id, "gd-home is shown");
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    await BrowserTestUtils.openNewForegroundTab(gBrowser, "https://example.org/?agent");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.startsWith(PAGE), true);
    await runCommandLine("help tab line");
    const tab = await opened;
    Assert.equal(ww.model.active, home.id, "behaviour 8: it switched to the workspace before");
    Assert.equal(tab.userContextId, home.userContextId, "the page is in that workspace");
    Assert.ok(
      !guideTabs().some((t) => t.userContextId === agent.userContextId),
      "no page tab in the agent workspace",
    );
  } finally {
    ww.switchTo({ id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id });
    tidy();
    await WorkspaceStore.deleteWorkspace(home.id, { confirmed: true });
    await SpecialPowers.popPrefEnv();
  }
  const open = validateMessage({
    type: "request",
    id: 1,
    command: "agent-open",
    args: { url: `${PAGE}#tab-line` },
  });
  Assert.deepEqual(open.errors, ["url scheme must be http or https"], "an agent cannot open it");
});

add_task(async function the_tutor_links_open_the_page() {
  await SpecialPowers.pushPrefEnv({ set: [[FLAG, true]] });
  await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:vimma-tutor");
  const browser = gBrowser.selectedBrowser;
  await waitUntil(
    () => browser.contentDocument?.querySelectorAll("a[href='about:vimma-guide']").length === 2,
    "behaviour 9: both links to the guide open the page",
  );
  const out = [...(browser.contentDocument as Document).querySelectorAll("a[href]")]
    .map((a) => a.getAttribute("href") ?? "")
    .filter((href) => !href.startsWith("#") && href !== PAGE);
  Assert.deepEqual(out, [], "decision 27: the tutorial has no address out of the browser");
  tidy();
  // Opening the tutorial records that it was opened (docs/specs/tutor.md).
  Services.prefs.clearUserPref("vimma.tutor.opened");
  await SpecialPowers.popPrefEnv();
});

add_task(async function help_words_work_with_agents_off_and_no_provider() {
  await SpecialPowers.pushPrefEnv({
    set: [
      [FLAG, true],
      ["vimma.mcp.enabled", false],
    ],
  });
  // The suite's config.toml does not exist (browser.toml), so no provider is set up either.
  Assert.equal(
    Services.prefs.getStringPref("vimma.config.path"),
    "/nonexistent/vimma-test/config.toml",
    "no config.toml, so no provider",
  );
  await openFromCommand("help copy mode", "copy-mode");
  tidy();
  await SpecialPowers.popPrefEnv();
});
