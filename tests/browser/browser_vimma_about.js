/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/m5-about-vimma.md

"use strict";

/* global focusContent -- from head.js */
/* global waitUntil, runCommandLine -- from head.js */
/* global writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const ABOUT = "about:vimma";
const PAGE = "https://example.com/";
const DISCOVERY = PathUtils.join(PathUtils.profileDir, "vimma-control.json");

const dir = PathUtils.join(PathUtils.tempDir, `vimma-about-${Date.now()}`);
const file = PathUtils.join(dir, "config.toml");

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 * @template T
 * @param {T | null | undefined} value
 */
function found(value) {
  return /** @type {T} */ (value);
}

/**
 * about:vimma's document. The page loads in the parent process (AboutVimma.sys.mts's
 * getURIFlags has no URI_MUST_LOAD_IN_CHILD), so the browser has it; contentDocument is null only
 * for a remote page, where a read through it throws.
 * @param {XULBrowserElement} browser
 */
const docOf = (browser) => found(browser.contentDocument);

/** The repository, found through `surfer import`'s symlink to this test file. */
function repoDir() {
  const self = getChromeDir(getResolvedURI(gTestPath));
  self.append(gTestPath.split("/").at(-1) ?? "");
  self.normalize();
  const repo = self.parent?.parent?.parent; // tests/browser/<file>
  if (!repo) throw new Error("the test file is not inside the repository");
  return repo;
}

/**
 * Every *.patch under `path`, recursively.
 * @param {string} path
 * @returns {Promise<number>}
 */
async function countPatches(path) {
  let n = 0;
  for (const child of await IOUtils.getChildren(path)) {
    const info = await IOUtils.stat(child);
    if (info.type === "directory") n += await countPatches(child);
    else if (child.endsWith(".patch")) n++;
  }
  return n;
}

/** Opens about:vimma in a new tab and waits for its sections to be filled in. */
async function openAbout() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, ABOUT);
  await ready(tab.linkedBrowser);
  return tab;
}

/** @param {XULBrowserElement} browser */
async function ready(browser) {
  await waitUntil(
    () => browser.contentDocument?.documentElement?.dataset.ready === "true",
    "about:vimma rendered",
  );
}

/** @param {XULBrowserElement} browser @param {string} id */
function section(browser, id) {
  return docOf(browser).getElementById(id)?.textContent ?? "";
}

add_task(async function setup() {
  await IOUtils.makeDirectory(dir, { createAncestors: true });
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1) {
      gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
    }
    await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function the_url_opens_the_page_with_versions_and_patches() {
  const tab = await openAbout();
  const browser = tab.linkedBrowser;
  Assert.equal(browser.currentURI.spec, ABOUT, "the URL stays about:vimma");
  Assert.equal(docOf(browser).title, "about:vimma", "the page's title");
  const version = section(browser, "version");
  Assert.stringContains(version, Services.appinfo.version, "the Firefox version");
  Assert.stringContains(version, Services.appinfo.appBuildID, "the build ID");
  const { AppConstants } = ChromeUtils.importESModule(
    "resource://gre/modules/AppConstants.sys.mjs",
  );
  Assert.stringContains(version, AppConstants.MOZ_APP_VERSION_DISPLAY, "Vimma's version");
  Assert.stringContains(version, AppConstants.MOZ_UPDATE_CHANNEL, "the update channel");

  const expected = await countPatches(PathUtils.join(repoDir().path, "src"));
  Assert.greater(expected, 0, "sanity: the repository carries patches");
  const count = docOf(browser).getElementById("patch-count")?.textContent;
  Assert.equal(count, String(expected), "the patch count is the number of src/**/*.patch");
  const rows = docOf(browser).querySelectorAll("#patches tbody tr");
  Assert.equal(rows.length, expected, "one row per patch");
  Assert.stringContains(section(browser, "patches"), "browser-xhtml.patch", "patches by name");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function the_command_opens_it() {
  const page = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(page.linkedBrowser);
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, ABOUT, true);
  await runCommandLine("about");
  const tab = await opened;
  await ready(tab.linkedBrowser);
  Assert.equal(gBrowser.selectedTab, tab, ":about selects the new tab");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(page);
});

// docs/specs/tutor.md behaviour 6: the tutorial beside the setup.
add_task(async function it_links_to_the_tutorial_beside_the_setup() {
  const tab = await openAbout();
  const doc = docOf(tab.linkedBrowser);
  const link = /** @type {HTMLAnchorElement | null} */ (
    doc.querySelector('a[href="about:vimma-tutor"]')
  );
  Assert.ok(link, "a link to about:vimma-tutor");
  const setup = doc.querySelector('a[href="about:vimma-setup"]');
  Assert.ok(
    link?.parentElement && link.parentElement === setup?.parentElement,
    "in the setup link's line",
  );
  Assert.stringContains(link?.parentElement?.textContent ?? "", "(:tutor)", "with its command");
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, (url) =>
    url.startsWith("about:vimma-tutor"),
  );
  link?.click();
  await loaded;
  Assert.equal(
    tab.linkedBrowser.currentURI.spec,
    "about:vimma-tutor",
    "following it opens the tutorial",
  );
  BrowserTestUtils.removeTab(tab);
  // The tutorial records its first draw (docs/specs/tutor.md, decision 13).
  Services.prefs.clearUserPref("vimma.tutor.opened");
});

add_task(async function config_errors_show_with_file_and_line() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", file]] });
  await IOUtils.writeUTF8(file, `[keys]\nnew_tab = "prefix+y"\nnew_tabb = "x"\n`);
  await ConfigHost.reload();
  Assert.equal(ConfigHost.errors.length, 1, "sanity: one error");
  const tab = await openAbout();
  const config = section(tab.linkedBrowser, "config");
  Assert.stringContains(config, file, "the config path");
  Assert.stringContains(config, `${file}:3`, "the error with file:line");
  Assert.stringContains(config, "new_tabb", "the error's key");
  BrowserTestUtils.removeTab(tab);

  // A good file: loaded, and the override marked in the binding table. An older file's
  // `schema` line is ignored, and the page shows no schema (#1379).
  await IOUtils.writeUTF8(file, `schema = 2\n[keys]\nnew_tab = "prefix+y"\n`);
  await ConfigHost.reload();
  const again = await openAbout();
  const doc = docOf(again.linkedBrowser);
  Assert.stringContains(section(again.linkedBrowser, "config"), "loaded", "the file is loaded");
  Assert.equal(doc.getElementById("config-schema"), null, "no schema field");
  const overridden = [...doc.querySelectorAll("#bindings tr.overridden")].map((r) => r.textContent);
  Assert.equal(overridden.length, 1, "one override");
  Assert.stringContains(overridden[0], "new_tab", "new_tab is the override");
  Assert.stringContains(overridden[0], "ctrl+b y", "with its binding, as keys to press");
  BrowserTestUtils.removeTab(again);

  // #742: a provider whose CLI this build does not know is left out of a file that loads.
  await IOUtils.writeUTF8(
    file,
    `[[agent.providers]]\nname = "x"\nkind = "cli"\ncli = "opencode"\n`,
  );
  await ConfigHost.reload();
  Assert.equal(ConfigHost.warnings.length, 1, "sanity: one warning");
  const skipped = await openAbout();
  const text = section(skipped.linkedBrowser, "config");
  Assert.stringContains(text, "loaded", "the file is loaded");
  Assert.stringContains(text, `${file}:4: agent.providers[0].cli`, "the warning with file:line");
  Assert.stringContains(text, "this provider is skipped", "and what it left out");
  BrowserTestUtils.removeTab(skipped);

  await SpecialPowers.popPrefEnv();
  await ConfigHost.reload();
});

add_task(async function workspaces_and_the_last_keys() {
  await WorkspaceStore.init();
  const page = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(page.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  EventUtils.synthesizeKey("j");
  EventUtils.synthesizeKey("k");
  EventUtils.synthesizeKey("j");
  const tab = await openAbout();
  const browser = tab.linkedBrowser;
  const n = WorkspaceStore.definitions.workspaces.length;
  Assert.equal(
    docOf(browser).getElementById("workspace-count")?.textContent,
    String(n),
    "the workspace count",
  );
  const keys = [...docOf(browser).querySelectorAll("#keys li")].map((li) => li.textContent);
  Assert.lessOrEqual(keys.length, 20, "at most the last 20 key events");
  Assert.deepEqual(
    keys.slice(-3),
    ["j → scroll.down", "k → scroll.up", "j → scroll.down"],
    "the last keys, with what each did",
  );
  Assert.stringContains(section(browser, "modes"), "normal", "the window's mode");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(page);
});

add_task(async function the_control_token_never_appears() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.control.enabled", true]] });
  await VimmaControl.settled();
  const { token, port } = JSON.parse(await IOUtils.readUTF8(DISCOVERY));
  Assert.ok(token, "sanity: the server has a token");
  const tab = await openAbout();
  const html = docOf(tab.linkedBrowser).documentElement.outerHTML;
  Assert.stringContains(section(tab.linkedBrowser, "control"), "enabled", "the socket is on");
  Assert.stringContains(section(tab.linkedBrowser, "control"), String(port), "its port");
  Assert.ok(!html.includes(token), "the token is nowhere in the page");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await VimmaControl.settled();
});

add_task(async function bug_copies_a_redacted_report() {
  const page = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?secret-page`);
  await focusContent(page.linkedBrowser);
  await SimpleTest.promiseClipboardChange(
    (text) => text.startsWith("about:vimma report"),
    () => runCommandLine("bug"),
  );
  const text = SpecialPowers.getClipboardData("text/plain");
  const home = Services.dirsvc.get("Home", Ci.nsIFile).path;
  Assert.stringContains(text, Services.appinfo.version, "the report has the versions");
  Assert.ok(!text.includes(home + "/"), "no path under $HOME");
  Assert.ok(!text.includes("secret-page") && !/https?:\/\//.test(text), "no URLs");
  while (gBrowser.tabs.length > 1) {
    gBrowser.removeTab(/** @type {MozTabbrowserTab} */ (gBrowser.tabs.at(-1)));
  }
});

add_task(async function the_report_counts_open_tabs_beside_the_workspace_model() {
  // Issue #546: tab search and the side panel list the model's tabs, the status bar the open
  // ones. The report says both, so a model out of step shows in the next `:bug`.
  const { AboutVimma } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
  );
  const { WindowWorkspaces } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
  );
  await WorkspaceStore.init();
  const page = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${PAGE}?count`);
  // Vimma made the window's workspaces when it started this window.
  const ww = found(WindowWorkspaces.get(window));
  await waitUntil(
    () => ww.idOf(page) && ww.model?.workspaces.some((w) => w.tabs.includes(ww.idOf(page))),
    "the tab is in the model",
  );
  const live = gBrowser.tabs.filter((t) => !t.pinned && !t.closing).length;
  const text = AboutVimma.report(await AboutVimma.collect(window));
  Assert.stringContains(text, `; open tabs ${live}, in workspaces ${live}\n`, "both counts");
  Assert.ok(!text.includes("restore pending"), "no restore under way");

  // A restore under way: the report says so, and for how long.
  window.dispatchEvent(new window.Event("SSWindowStateBusy"));
  try {
    const pending = AboutVimma.report(await AboutVimma.collect(window));
    Assert.stringMatches(
      pending,
      /\n {2}restore pending: \d+s \(SessionStore/,
      "the pending restore",
    );
  } finally {
    window.dispatchEvent(new window.Event("SSWindowStateReady"));
  }
  BrowserTestUtils.removeTab(page);
});

/**
 * A config folder whose apis/ holds a kept service with a purpose, a proposed one, one turned off
 * and a file with an error, and a service tried with `:api add`, in force for `task`
 * (docs/specs/agent-apis.md behaviour 67). Each name, address, purpose and the file's error is
 * one the page and the report must never show.
 * @param {() => Promise<void>} task
 */
async function withApiServices(task) {
  const { ApiHost } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
  );
  const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/services/api-net.mjs",
  );
  const at = PathUtils.join(dir, "apis-counts");
  await IOUtils.makeDirectory(at, { createAncestors: true });
  await IOUtils.writeUTF8(PathUtils.join(at, "config.toml"), "schema = 2\n");
  await writeApis(
    at,
    [
      '[api.secretshop]\nspec = "https://api.secretshop.example/openapi.json"',
      'base = "https://api.secretshop.example"\npurpose = "find my hidden gifts"\n',
      '[api.quietpets]\nspec = "https://quietpets.example/openapi.json"',
      'base = "https://api.quietpets.example"\nproposed = true\n',
      '[api.offthing]\nspec = "https://offthing.example/openapi.json"',
      'base = "https://api.offthing.example"\nenabled = false\n',
      '[api.brokenthing]\nspec = "https://brokenthing.example/openapi.json"',
      'base = "http://brokenthing.example"\n',
    ].join("\n"),
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(at, "config.toml")],
      ["vimma.config.pollMs", 600000],
    ],
  });
  try {
    await ConfigHost.reload();
    // A description an address without a query serves, its server on its own path (the
    // fixture's `servers=`), as `:api add` takes it.
    const folder = getRootDirectory(gTestPath).replace(
      "chrome://mochitests/content",
      "https://example.com",
    );
    const spec = `${folder}file_vimma_agent_apis_propose.sjs`;
    await fetch(`${spec}?reset`, { cache: "no-store" });
    await fetch(`${spec}?servers=${encodeURIComponent(new URL(folder).pathname)}`, {
      cache: "no-store",
    });
    const prepared = await ApiHost.prepareAdd(spec, "triedpets");
    if ("error" in prepared) throw new Error(prepared.error);
    Assert.ok(!ApiHost.tryAdded(prepared).error, "a service is tried");
    await task();
  } finally {
    ApiHost.forgetTriesForTests();
    // The agent APIs' request principal keeps session-only denies (api-net.mts).
    for (const p of Services.perms.all) {
      if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
    }
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(at, { recursive: true });
  }
}

/** What no part of about:vimma's APIs section or the report may hold. */
const API_SECRETS = [
  "secretshop",
  "quietpets",
  "brokenthing",
  "offthing",
  "triedpets",
  "example",
  "hidden gifts",
  "/apis/",
  "must start with",
];

// docs/specs/agent-apis.md behaviour 67, decision 58: the section counts the services kept, tried
// and off, the files with an error and the services paused, says that :api lists them, and names
// none; in a private window it says that APIs are not used there.
add_task(async function the_apis_section_counts_services_and_names_none() {
  await withApiServices(async () => {
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, `${ABOUT}#apis`);
    await ready(tab.linkedBrowser);
    const doc = docOf(tab.linkedBrowser);
    Assert.equal(doc.getElementById("apis-heading")?.textContent, "APIs", "the heading");
    const text = section(tab.linkedBrowser, "apis");
    Assert.stringContains(text, "2 kept, 1 tried, 1 off, 1 file with an error, 0 paused");
    Assert.stringContains(text, ":api lists them");
    const html = doc.documentElement.outerHTML;
    for (const secret of API_SECRETS) {
      Assert.ok(!html.includes(secret), `the page does not hold "${secret}"`);
    }
    BrowserTestUtils.removeTab(tab);

    const win = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    try {
      const priv = await BrowserTestUtils.openNewForegroundTab(win.gBrowser, `${ABOUT}#apis`);
      await ready(priv.linkedBrowser);
      Assert.equal(
        section(priv.linkedBrowser, "apis"),
        "APIsAPIs are not used in a private window.",
        "a private window says that APIs are not used there",
      );
    } finally {
      await BrowserTestUtils.closeWindow(win);
    }
  });
});

// Behaviour 67, decision 58: `:bug`'s report holds the same counts, and no service's name,
// purpose, address or file path, and no text of a file's error; with no service, it counts none.
add_task(async function the_report_holds_no_service_name_purpose_or_address() {
  const { AboutVimma } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/about/AboutVimma.sys.mjs",
  );
  const none = AboutVimma.report(await AboutVimma.collect(window));
  Assert.stringContains(none, "\nAPIs: 0 kept, 0 tried, 0 off, 0 files with an error, 0 paused\n");
  await withApiServices(async () => {
    const text = AboutVimma.report(await AboutVimma.collect(window));
    Assert.stringContains(
      text,
      "\nAPIs: 2 kept, 1 tried, 1 off, 1 file with an error, 0 paused\n",
      "the counts",
    );
    for (const secret of API_SECRETS) {
      Assert.ok(!text.includes(secret), `the report does not hold "${secret}"`);
    }
  });
});

add_task(async function vim_keys_scroll_it() {
  const tab = await openAbout();
  const browser = tab.linkedBrowser;
  await focusContent(browser);
  await waitUntil(
    () => VimmaHost.status(window).mode === "normal",
    "about:vimma is in normal mode",
  );
  const win = found(browser.contentWindow);
  Assert.equal(win.scrollY, 0, "starts at the top");
  EventUtils.synthesizeKey("j");
  await waitUntil(() => win.scrollY > 0, "j scrolls down");
  const down = win.scrollY;
  EventUtils.synthesizeKey("k");
  await waitUntil(() => win.scrollY < down, "k scrolls up");
  BrowserTestUtils.removeTab(tab);
});
