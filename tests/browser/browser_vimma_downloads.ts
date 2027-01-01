/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/downloads.md: the status bar's `↓` segment for downloads in progress and the last
// end, announced once (Behaviour 12 and 13, decision 9); the `ctrl+b d` picker, its rows, live
// updates and keys (Behaviour 1-11, 15; decisions 3-5, 8, 12, 13, 19); blocked downloads, allowed
// or removed only through Firefox's own dialog (Behaviour 10, decision 7,
// docs/security/21-downloads-picker.md D3); and Firefox's downloads panel, which stays shut for an
// ordinary download and still opens for a blocked one (Behaviour 14, decision 10). An
// Integration.downloads override records what would reach the OS (launchFile,
// confirmLaunchExecutable, showContainingDirectory) instead of reaching it.

"use strict";

// Forty tasks, several of them waiting on a download or a window.
requestLongerTimeout(3);

/* global DownloadsPanel -- browser window global (browser.js) */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global focusContent, vimmaStateOf, waitUntil, runCommandLine, shownNoticeText, shownPromptText -- from head.js */

const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { Integration } = ChromeUtils.importESModule("resource://gre/modules/Integration.sys.mjs");
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { PrivateBrowsingUtils } = ChromeUtils.importESModule(
  "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
);
const { DownloadIntegration } = ChromeUtils.importESModule(
  "resource://gre/modules/DownloadIntegration.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { DownloadConfig } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/download-ops.mjs",
);

const HIDDEN = "vimma-toolbar-hidden";
const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = DIR + "file_vimma_downloads.sjs";
const PAGE = DIR + "file_vimma_plain.html";
const RUN = Date.now();
const saveDir = PathUtils.join(PathUtils.tempDir, `vimma-downloads-${RUN}`);

/**
 * The segment of one download held half way: its name, and the time left when Firefox measured
 * a speed before the hold (docs/specs/download-notifications.md behaviour 10).
 */
const halfWay = (name: string) => {
  const escaped = name.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&");
  return new RegExp(String.raw`^↓ ${escaped} 50%(?: · \d+:\d\d left)?$`);
};
/** The same for several downloads, which names none. */
const halfWayOf = (count: number) =>
  new RegExp(String.raw`^↓ ${count} · 50%(?: · \d+:\d\d left)?$`);

/** The `↓` segment on this window's status bar, or null. */
function segment() {
  return document.querySelector(
    '#vimma-statusbar [data-segment="downloads"]',
  ) as HTMLElement | null;
}

/** What the segment shows on screen, without its spoken text. */
function shown() {
  return segment()?.querySelector("[aria-hidden]")?.textContent ?? null;
}

/** What the fixture sends of a held download before `?release`: half of its 20000 bytes. */
const HELD_BYTES = 10000;

/**
 * A download of `name` that stops half way until `release`. `resumable` keeps its `.part` file
 * on a pause, as Firefox does for a download from a page (DownloadLegacy.sys.mjs).
 */
async function held(name: string, { resumable = false }: { resumable?: boolean } = {}) {
  const list = await Downloads.getList(Downloads.PUBLIC);
  const path = PathUtils.join(saveDir, name);
  const download = await Downloads.createDownload({
    source: `${SJS}?hold&name=${name}`,
    target: resumable ? { path, partFilePath: `${path}.part` } : path,
    ...(resumable ? { tryToKeepPartialData: true } : {}),
  });
  await list.add(download);
  const done = download.start();
  // Wait for the whole first half, not its first progress: httpd.js sends it as 8192 + 1808
  // bytes (its write segments), and Firefox throttles progress to every 400 ms, so the first
  // update can be 8192 bytes, and a test that reads the state word once would see 40%.
  await waitUntil(
    () => download.hasProgress && download.currentBytes === HELD_BYTES,
    `${name} is held half way`,
  );
  return { download, done };
}

/**
 * A finished download of `name`, made without the network: its file is written, then the
 * download is added to the window's list, as a session restore adds one.
 */
async function finished(
  name: string,
  options: {
    dir?: string;
    source?: object;
    contentType?: string;
    bytes?: Uint8Array;
    list?: string;
    startTime?: Date;
  } = {},
) {
  const path = PathUtils.join(options.dir ?? saveDir, name);
  await IOUtils.write(path, options.bytes ?? new TextEncoder().encode("hello"));
  const download = await Downloads.createDownload({
    source: { url: `${SJS}?now&name=${encodeURIComponent(name)}`, ...options.source },
    target: path,
    succeeded: true,
    startTime: options.startTime ?? new Date(),
    ...(options.contentType ? { contentType: options.contentType } : {}),
  });
  await download.refresh();
  const list = await Downloads.getList(options.list ?? Downloads.PUBLIC);
  await list.add(download);
  return download;
}

/** What reached DownloadIntegration's OS calls (the recorder below), in order. */
const calls: { op: string; path: string; system?: boolean }[] = [];
/** Records the calls that would reach the OS, and reaches nothing. */
const recorder = (base: object) => ({
  __proto__: base,
  launchFile(file: nsIFile, mimeInfo?: nsIMIMEInfo) {
    calls.push({
      op: "launch",
      path: file.path,
      system: mimeInfo?.preferredAction === Ci.nsIHandlerInfo.useSystemDefault,
    });
  },
  async confirmLaunchExecutable(path: string) {
    calls.push({ op: "confirm", path });
    return false;
  },
  async showContainingDirectory(path: string) {
    calls.push({ op: "show", path });
  },
});

const PICKER_ID = "vimma-downloads-picker";
const picker = () => document.getElementById(PICKER_ID) as HTMLDialogElement | null;
const isOpen = () => !!picker()?.open;
const rows = () => [...(picker()?.querySelectorAll("[role=option]") ?? [])];
const cell = (row: Element, name: string) =>
  row.querySelector(`.vimma-picker-${name}`)?.textContent ?? "";
const titles = () => rows().map((r) => cell(r, "title"));
const selectedTitle = () =>
  cell(picker()?.querySelector("[aria-selected=true]") as Element, "title");
const headings = () =>
  [...(picker()?.querySelectorAll(".vimma-picker-heading") ?? [])].map((h) => h.textContent);
/** The `y/N` line at the window's foot (ui/rename-prompt.mts). */
const promptOpen = () => document.getElementById("vimma-rename")?.hidden === false;

/** ctrl+b, then `key`. */
function prefix(key: string, mods: object = {}) {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey(key, mods);
}

async function openPicker() {
  prefix("d");
  await waitUntil(isOpen, "ctrl+b d opens the downloads picker");
}

async function closePicker() {
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !isOpen(), "Esc closes the picker");
}

/** Highlights the row titled `name`. */
async function highlight(name: string) {
  await waitUntil(() => titles().includes(name), `${name} is listed`);
  for (let i = 0; i < rows().length && selectedTitle() !== name; i++) {
    EventUtils.synthesizeKey("j");
  }
  Assert.equal(selectedTitle(), name, `${name} is highlighted`);
}

async function release() {
  await fetch(`${SJS}?release`);
}

async function clean() {
  if (isOpen()) await closePicker();
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) {
    await list.remove(d);
    await d.finalize(true);
  }
  await PlacesUtils.history.clear();
  calls.length = 0;
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

add_task(async function setup() {
  await IOUtils.makeDirectory(saveDir);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
      ["browser.download.always_ask_before_handling_new_types", false],
    ],
  });
  await clean();
  // The window's segment keeps a failed or blocked end from an earlier test file, such as an
  // agent's refused download, until the picker opens, and a later done never replaces it
  // (download-ops.mts): opening the picker clears it, so this file starts with no end.
  await openPicker();
  await closePicker();
  Assert.equal(segment(), null, "no end is left from an earlier file");
  Integration.downloads.register(recorder);
  registerCleanupFunction(async () => {
    Integration.downloads.unregister(recorder);
    await release();
    await clean();
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

/** Everything the status bar's live region says from now on, until `stop`. */
function listen() {
  const region = document.querySelector("#vimma-statusbar .vimma-sb-live") as Element;
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  return { said, stop: () => observer.disconnect() };
}

add_task(async function test_the_status_bar_shows_progress_then_done_failed_or_blocked() {
  // The status bar's live region says the end only with the notice off
  // (docs/specs/download-notifications.md design 2; browser_vimma_download_notices.ts).
  DownloadConfig.notice = false;
  registerCleanupFunction(() => {
    DownloadConfig.notice = true;
  });
  const first = await held("one.bin");
  await waitUntil(() => halfWay("one.bin").test(shown() ?? ""), "one download at half way");
  const spoken = segment()?.querySelector(".vimma-sb-sr")?.textContent ?? "";
  Assert.ok(
    /^downloading one\.bin 50%(?:, \d+:\d\d left)?$/.test(spoken),
    `the spoken text has no arrow: ${spoken}`,
  );

  const second = await held("two.bin");
  await waitUntil(() => halfWayOf(2).test(shown() ?? ""), "two downloads at half way");

  const region = listen();
  await release();
  await Promise.all([first.done, second.done]);
  await waitUntil(() => shown() === "↓ done", "then done");
  const words = region.said.join(" ").match(/download finished: \w+\.bin/g) ?? [];
  Assert.deepEqual(
    words.sort(),
    ["download finished: one.bin", "download finished: two.bin"],
    "each end is announced once",
  );

  // A failed download stays until the picker opens, in the error colour.
  const list = await Downloads.getList(Downloads.PUBLIC);
  const bad = await Downloads.createDownload({
    source: `${SJS}?short&run=${RUN}&name=short.bin`,
    target: PathUtils.join(saveDir, "short.bin"),
  });
  await list.add(bad);
  await bad.start().catch(() => {});
  await waitUntil(() => shown() === "↓ failed", "a failed download shows failed");
  await waitUntil(() => region.said.join(" ").includes("download failed: short.bin"), "said once");
  region.stop();
  await openPicker();
  await closePicker();
  await waitUntil(() => segment() === null, "the picker has shown it: the segment goes");
  DownloadConfig.notice = true;
  await clean();
});

add_task(async function test_a_private_window_counts_only_its_private_downloads() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const seg = (win: Window) =>
    win.document.querySelector('#vimma-statusbar [data-segment="downloads"] [aria-hidden]')
      ?.textContent ?? null;
  const list = await Downloads.getList(Downloads.PRIVATE);
  const download = await Downloads.createDownload({
    source: { url: `${SJS}?hold&name=private.bin`, isPrivate: true },
    target: PathUtils.join(saveDir, "private.bin"),
  });
  await list.add(download);
  const done = download.start();
  await waitUntil(
    () => halfWay("private.bin").test(seg(priv) ?? ""),
    "the private window shows its private download",
  );
  // The normal window may still say `↓ done` for an earlier download, never this one's progress.
  Assert.ok(!seg(window)?.includes("%"), "a normal window never counts a private download");

  const normal = await held("public.bin");
  await waitUntil(
    () => halfWay("public.bin").test(seg(window) ?? ""),
    "the normal window shows its own download",
  );
  Assert.ok(
    halfWay("private.bin").test(seg(priv) ?? ""),
    "the private window does not count the normal download",
  );

  await release();
  await Promise.all([done, normal.done]);
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});

// #1006: the control socket's `state.downloads` says which segment the focused window draws,
// as a word from a closed list, so that a script waits for `↓ done` rather than for a time;
// never a file's name, size or site, and `null` in a private window (security.md S9).
add_task(async function test_state_reports_the_segment_as_drawn() {
  const state = () => {
    const result = VimmaControl._commands.state();
    const v = validateMessage(
      { type: "response", id: 1, ok: true, result },
      { kind: "response", command: "state" },
    );
    Assert.ok(v.valid, `the state follows the protocol: ${v.errors.join("; ")}`);
    return result;
  };
  // The picker clears the last end, which an earlier task's `↓ done` may still show.
  await clean();
  await openPicker();
  await closePicker();
  await waitUntil(() => segment() === null, "no segment");
  Assert.strictEqual(state().downloads, null, "none drawn: null");

  const one = await held("state.bin");
  await waitUntil(() => halfWay("state.bin").test(shown() ?? ""), "one download at half way");
  Assert.equal(state().downloads, "progress", "in progress, never its percentage");
  await release();
  await one.done;
  await waitUntil(() => shown() === "↓ done", "then done");
  Assert.equal(state().downloads, "done", "done, as drawn");

  const list = await Downloads.getList(Downloads.PUBLIC);
  const bad = await Downloads.createDownload({
    source: `${SJS}?short&run=${RUN}&name=state-short.bin`,
    target: PathUtils.join(saveDir, "state-short.bin"),
  });
  await list.add(bad);
  await bad.start().catch(() => {});
  await waitUntil(() => shown() === "↓ failed", "a failed download");
  Assert.equal(state().downloads, "failed", "failed, as drawn");
  await openPicker();
  await closePicker();
  await waitUntil(() => segment() === null, "the picker has shown it: the segment goes");
  Assert.strictEqual(state().downloads, null, "and null again");

  // A private window draws its own downloads; the socket never hears of them.
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const privList = await Downloads.getList(Downloads.PRIVATE);
  const download = await Downloads.createDownload({
    source: { url: `${SJS}?hold&name=state-private.bin`, isPrivate: true },
    target: PathUtils.join(saveDir, "state-private.bin"),
  });
  await privList.add(download);
  const done = download.start();
  await waitUntil(
    () =>
      halfWay("state-private.bin").test(
        priv.document.querySelector('#vimma-statusbar [data-segment="downloads"] [aria-hidden]')
          ?.textContent ?? "",
      ),
    "the private window draws its download",
  );
  const hidden = state();
  Assert.strictEqual(hidden.private, true, "sanity: state reads the private window");
  Assert.strictEqual(hidden.downloads, null, "a private window's downloads stay out of state");
  // Back in the normal window, with the private download still running: state reports what
  // this window draws, never the private window's progress.
  await SimpleTest.promiseFocus(window);
  await waitUntil(() => !state().private, "state reads the normal window again");
  Assert.notEqual(state().downloads, "progress", "the private download is not counted here");
  Assert.strictEqual(state().downloads, null, "this window draws no segment");
  Assert.strictEqual(segment(), null, "sanity: nor does its status bar");
  await release();
  await done;
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});

add_task(async function test_a_new_profiles_first_download_opens_no_panel() {
  // Firefox opens its panel on a profile's first download whatever alwaysOpenPanel says, unless
  // the panel has shown before (DownloadsCommon.sys.mjs, _notifyDownloadEvent); both are needed.
  const defaults = Services.prefs.getDefaultBranch("");
  Assert.ok(
    defaults.getBoolPref("browser.download.panel.shown"),
    "Vimma's default marks the panel as shown",
  );
  Assert.ok(
    !defaults.getBoolPref("browser.download.alwaysOpenPanel"),
    "and does not open it for every new burst of downloads",
  );
  Assert.ok(
    !Services.prefs.prefHasUserValue("browser.download.alwaysOpenPanel"),
    "the test runs on Vimma's default",
  );
});

async function clickDownload(url: string) {
  const added: Promise<FirefoxDownload> = new Promise((resolve) => {
    Downloads.getList(Downloads.ALL).then((list) => {
      const view = {
        onDownloadAdded(d: FirefoxDownload) {
          list.removeView(view);
          resolve(d);
        },
      };
      list.addView(view);
    });
  });
  await SpecialPowers.spawn(gBrowser.selectedBrowser, [url], (u) => {
    const a = content.document.createElement("a");
    a.href = u;
    a.download = "";
    content.document.body.append(a);
    a.click();
  });
  return added;
}

add_task(async function test_starting_a_download_opens_no_panel_and_keeps_the_toolbar_hidden() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.ui.toolbar.hidden", true]] });
  await waitUntil(() => document.documentElement.hasAttribute(HIDDEN), "the toolbar is hidden");
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  const download = await clickDownload(`${SJS}?now&name=plain.bin`);
  await download.whenSucceeded();
  await TestUtils.waitForTick();
  Assert.ok(!DownloadsPanel.isPanelShowing, "no downloads panel for an ordinary download");
  Assert.ok(document.documentElement.hasAttribute(HIDDEN), "the toolbar stays hidden");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await clean();
});

add_task(async function test_a_blocked_download_still_opens_firefoxs_panel() {
  // The test harness turns the insecure-download block off; Firefox's default is on.
  // HTTPS-First would upgrade the http: link, so nothing would be insecure to block.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.block_download_insecure", true],
      ["dom.security.https_first", false],
    ],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  // An http: file from an https: page is blocked as Insecure (dom.block_download_insecure).
  const download = await clickDownload(`${SJS.replace("https://", "http://")}?now&name=bad.bin`);
  await waitUntil(() => !!download.error, "the download is blocked");
  Assert.equal(download.error?.reputationCheckVerdict, "Insecure", "blocked as Insecure");
  await waitUntil(() => DownloadsPanel.isPanelShowing, "Firefox's panel opens as its warning");
  const hidden = BrowserTestUtils.waitForEvent(DownloadsPanel.panel, "popuphidden");
  DownloadsPanel.hidePanel();
  await hidden;
  await waitUntil(() => shown() === "↓ blocked", "the status bar says blocked");
  Assert.equal(
    segment()?.querySelector(".vimma-sb-sr")?.textContent,
    "download blocked",
    "in words too",
  );
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await clean();
});

/** A tab on the plain page, focused, for the picker's keys. */
async function pageTab() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  return tab;
}

add_task(async function test_ctrl_b_d_opens_the_picker_and_esc_closes_it() {
  const tab = await pageTab();
  await finished("a.bin");
  await openPicker();
  Assert.deepEqual(titles(), ["a.bin"], "the download is listed");
  Assert.equal(picker()?.getAttribute("aria-label"), "Downloads", "the dialog says what it is");
  // A picker takes every key, ctrl+b included (Behaviour 1).
  prefix("d");
  await TestUtils.waitForTick();
  Assert.ok(isOpen(), "a second ctrl+b d does not close it");
  EventUtils.synthesizeKey("q");
  await waitUntil(() => !isOpen(), "q closes it");
  await openPicker();
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_the_picker_is_on_by_default_in_help_and_the_command_line() {
  Assert.equal(
    Services.prefs.getPrefType("vimma.feature.downloads"),
    Services.prefs.PREF_INVALID,
    "no feature pref is left for the downloads picker",
  );
  const tab = await pageTab();
  // Its help row is listed beside `downloads` (the Library).
  prefix("?", { shiftKey: true });
  // ui/help-overlay.mts makes it a <dialog>.
  const help = () => document.getElementById("vimma-help") as HTMLDialogElement | null;
  await waitUntil(() => !!help()?.open, "the help overlay opens");
  const listed = (name: string) =>
    BrowserTestUtils.isVisible(help()?.querySelector(`[data-action="${name}"]`) as Element);
  Assert.ok(listed("downloads_picker"), "the downloads_picker row");
  Assert.ok(listed("downloads"), "and the Library's row");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !help()?.open, "the help overlay closes");
  // `:downloads` opens it too.
  await runCommandLine("downloads");
  await waitUntil(isOpen, ":downloads opens the picker");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_lists_session_then_history_newest_first() {
  const tab = await pageTab();
  // A real download reaches Places history; removed from the session list, it stays there.
  const list = await Downloads.getList(Downloads.PUBLIC);
  const old = await Downloads.createDownload({
    source: `${SJS}?now&name=old.bin`,
    target: PathUtils.join(saveDir, "old.bin"),
  });
  await list.add(old);
  await old.start();
  await waitUntil(() => old.succeeded, "old.bin finished");
  await list.remove(old);
  // Start times after old.bin's Places visit, which is only milliseconds old here.
  await finished("middle.bin", { startTime: new Date(Date.now() + 1000) });
  await finished("new.bin", { startTime: new Date(Date.now() + 2000) });
  const running = await held("running.bin");
  await openPicker();
  await waitUntil(() => titles().length === 4, "four rows");
  Assert.deepEqual(
    titles(),
    ["running.bin", "new.bin", "middle.bin", "old.bin"],
    "in progress first, then newest first, history last",
  );
  Assert.deepEqual(headings(), ["Active · 1", "Recent · 3"], "two sections");
  Assert.equal(cell(rows()[0], "index"), "50%", "the state word");
  const parts = cell(rows()[1], "host").split(" · ");
  Assert.deepEqual(
    parts.slice(0, 2),
    ["5 B", "example.com"],
    "its size, then the host it came from",
  );
  Assert.ok(!cell(rows()[1], "host").includes("?now"), "never the URL");
  await closePicker();
  await release();
  await running.done;
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_progress_updates_live_and_the_highlight_stays() {
  const tab = await pageTab();
  await finished("done.bin");
  const one = await held("live.bin");
  await openPicker();
  await highlight("done.bin");
  const two = await held("second.bin");
  await waitUntil(() => titles().length === 3, "a new download is listed while open");
  Assert.equal(selectedTitle(), "done.bin", "the highlight stays on its download");
  await release();
  await Promise.all([one.done, two.done]);
  await waitUntil(
    () => rows().every((r) => cell(r, "index") === "done"),
    "progress and the end state update in place",
  );
  Assert.equal(selectedTitle(), "done.bin", "and the highlight still stays");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_enter_and_o_open_through_launchDownload() {
  const tab = await pageTab();
  const file = await finished("open-me.bin");
  await openPicker();
  EventUtils.synthesizeKey("o");
  await waitUntil(() => calls.length === 1, "o reaches launchFile");
  Assert.deepEqual([calls[0].op, calls[0].path], ["launch", file.target.path]);
  Assert.ok(!isOpen(), "the picker closes for the file");
  await openPicker();
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => calls.length === 2, "Enter opens a finished download too");
  Assert.equal(calls[1].path, file.target.path);
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_an_executable_asks_firefoxs_prompt_first() {
  const tab = await pageTab();
  const file = await finished("run-me.sh", { bytes: new TextEncoder().encode("#!/bin/sh\n") });
  await IOUtils.setPermissions(file.target.path, 0o755);
  await openPicker();
  EventUtils.synthesizeKey("o");
  await waitUntil(() => calls.length === 1, "o asks first");
  Assert.deepEqual(
    calls,
    [{ op: "confirm", path: file.target.path }],
    "and, refused, runs nothing",
  );
  BrowserTestUtils.removeTab(tab);
  await clean();
});

/** The test PDF's bytes. */
async function pdfBytes() {
  const dir = getChromeDir(getResolvedURI(gTestPath));
  dir.append("file_vimma_test.pdf");
  return IOUtils.read(dir.path);
}

add_task(async function test_a_pdf_opens_in_a_tab_and_O_uses_the_system_app() {
  const tab = await pageTab();
  const pdf = await finished("paper.pdf", {
    bytes: await pdfBytes(),
    contentType: "application/pdf",
  });
  await openPicker();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.endsWith("paper.pdf"));
  EventUtils.synthesizeKey("o");
  const pdfTab = await opened;
  Assert.equal(gBrowser.selectedTab, pdfTab, "Firefox shows the PDF in a tab, selected");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  BrowserTestUtils.removeTab(pdfTab);
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
  await openPicker();
  EventUtils.synthesizeKey("O", { shiftKey: true });
  await waitUntil(() => calls.length === 1, "shift+o opens it in the system's app");
  Assert.deepEqual(calls[0], { op: "launch", path: pdf.target.path, system: true });
  // shift+o is only for a file Firefox shows itself.
  await finished("plain.bin");
  await focusContent(tab.linkedBrowser);
  await openPicker();
  await highlight("plain.bin");
  EventUtils.synthesizeKey("O", { shiftKey: true });
  await waitUntil(() => shownNoticeText().includes("o opens it"), "says why");
  Assert.equal(calls.length, 1, "and opens nothing");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_o_on_another_workspaces_pdf_switches_to_it() {
  const tab = await pageTab();
  const work = WorkspaceStore.addWorkspace({
    name: "dlwork",
    color: "blue",
    icon: "briefcase",
  }) as ContainedWorkspace;
  const main = WorkspaceStore.definitions.workspaces.find(
    (w) => w.name === "main",
  ) as ContainedWorkspace;
  try {
    await finished("work.pdf", {
      bytes: await pdfBytes(),
      contentType: "application/pdf",
      source: { userContextId: work.userContextId },
    });
    await openPicker();
    Assert.ok(cell(rows()[0], "host").includes("dlwork"), "the row names its workspace");
    const opened = BrowserTestUtils.waitForNewTab(gBrowser, (url) => url.endsWith("work.pdf"));
    EventUtils.synthesizeKey("o");
    const pdfTab = await opened;
    Assert.equal(pdfTab.userContextId, work.userContextId, "in the download's container");
    await waitUntil(
      () => WindowWorkspaces.get(window)?.status()?.name === "dlwork",
      "Vimma switches to that workspace",
    );
    Assert.equal(gBrowser.selectedTab, pdfTab, "with the PDF selected");
    BrowserTestUtils.removeTab(pdfTab);
  } finally {
    WorkspaceStore.setActive(window, main.id);
    await WorkspaceStore.deleteWorkspace(work.id, { confirmed: true });
    // The workspace's home tab, if switching made one.
    for (const t of [...gBrowser.tabs]) {
      if (t !== gBrowser.tabs[0] && t !== tab) BrowserTestUtils.removeTab(t);
    }
  }
  BrowserTestUtils.removeTab(tab);
  await clean();
});

/** A 1x1 PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
/** A page whose script would change its title if it ran. */
const SCRIPTED = "<title>still</title><script>document.title = 'ran'</script>";

/** `t` on the highlighted row `name`, and the tab it opens at `url`. */
async function tOn(name: string, url: string) {
  await openPicker();
  await highlight(name);
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, url, true);
  EventUtils.synthesizeKey("t");
  return opened;
}

/** The content type of the document a tab shows. */
const contentTypeOf = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => content.document.contentType);

add_task(async function test_t_shows_an_image_an_svg_and_text_in_a_tab_next_to_this_one() {
  const tab = await pageTab();
  // A tab after this one, so that "next to it" is not the end of the strip.
  const after = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  gBrowser.selectedTab = tab;
  await focusContent(tab.linkedBrowser);
  const enc = new TextEncoder();
  // The server's type says HTML: `t` goes by the file on disk, never by what the server sent.
  const files = [
    ["cat.png", PNG, "image/png"],
    ["logo.svg", enc.encode(SVG), "image/svg+xml"],
    ["notes.txt", enc.encode(SCRIPTED), "text/plain"],
  ] as const;
  for (const [name, bytes, type] of files) {
    const d = await finished(name, { bytes, contentType: "text/html" });
    const url = PathUtils.toFileURI(d.target.path);
    const shown = await tOn(name, url);
    Assert.ok(!isOpen(), "the picker closes for the file");
    Assert.equal(gBrowser.selectedTab, shown, `${name} is shown, selected`);
    Assert.equal(
      gBrowser.tabs.indexOf(shown),
      gBrowser.tabs.indexOf(tab) + 1,
      "next to the tab it was opened from",
    );
    Assert.equal(shown.userContextId, tab.userContextId, "in this workspace");
    Assert.equal(await contentTypeOf(shown), type, `${name} as ${type}`);
    Assert.deepEqual(calls, [], "nothing reached the OS");
    BrowserTestUtils.removeTab(shown);
    gBrowser.selectedTab = tab;
    await focusContent(tab.linkedBrowser);
  }
  BrowserTestUtils.removeTab(after);
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_t_shows_html_and_markdown_as_source() {
  const tab = await pageTab();
  const enc = new TextEncoder();
  for (const name of ["page.html", "page.xhtml", "README.md"]) {
    const d = await finished(name, { bytes: enc.encode(SCRIPTED) });
    const shown = await tOn(name, `view-source:${PathUtils.toFileURI(d.target.path)}`);
    Assert.equal(gBrowser.selectedTab, shown, `${name} shows as source`);
    // tOn waited for the load: a script that ran would have set the title.
    Assert.notEqual(shown.label, "ran", "and its script did not run");
    Assert.deepEqual(calls, [], "nothing reached the OS");
    BrowserTestUtils.removeTab(shown);
    gBrowser.selectedTab = tab;
    await focusContent(tab.linkedBrowser);
  }
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_t_refuses_a_file_the_browser_cannot_show() {
  const tab = await pageTab();
  await finished("plain.bin", { bytes: Uint8Array.from([0, 1, 2, 3, 0, 255]) });
  await finished("binary.txt", { bytes: Uint8Array.from([104, 0, 105]) });
  const tabs = gBrowser.tabs.length;
  for (const [name, why] of [
    ["plain.bin", "the browser cannot show this file in a tab; o opens it"],
    ["binary.txt", "not a text file; o opens it"],
  ]) {
    await openPicker();
    await highlight(name);
    EventUtils.synthesizeKey("t");
    await waitUntil(() => shownNoticeText().includes(why), `${name}: says why`);
    Assert.ok(isOpen(), "the picker stays open");
    await closePicker();
  }
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  // A file gone from the disk since it was listed.
  const d = await finished("gone.txt");
  await openPicker();
  await highlight("gone.txt");
  await IOUtils.remove(d.target.path);
  EventUtils.synthesizeKey("t");
  await waitUntil(() => shownNoticeText().includes("the file is missing"), "a gone file");
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_t_in_a_private_window_opens_a_private_tab_there() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const d = await finished("private.txt", { source: { isPrivate: true }, list: Downloads.PRIVATE });
  const privTab = await BrowserTestUtils.openNewForegroundTab(priv.gBrowser, PAGE);
  await SimpleTest.promiseFocus(privTab.linkedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true }, priv);
  EventUtils.synthesizeKey("d", {}, priv);
  const privPicker = () => priv.document.getElementById(PICKER_ID) as HTMLDialogElement | null;
  await waitUntil(() => !!privPicker()?.open, "the private window's picker");
  const opened = BrowserTestUtils.waitForNewTab(
    priv.gBrowser,
    PathUtils.toFileURI(d.target.path),
    true,
  );
  EventUtils.synthesizeKey("t", {}, priv);
  const shown = await opened;
  Assert.ok(PrivateBrowsingUtils.isBrowserPrivate(shown.linkedBrowser), "a private tab");
  Assert.ok(priv.gBrowser.tabs.includes(shown), "in the private window");
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});

add_task(async function test_t_opens_nothing_from_an_agent_containers_tab() {
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  await finished("notes.txt");
  const tab = BrowserTestUtils.addTab(gBrowser, PAGE, { userContextId: agent.userContextId });
  gBrowser.selectedTab = tab;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  await focusContent(tab.linkedBrowser);
  const tabs = gBrowser.tabs.length;
  await openPicker();
  await highlight("notes.txt");
  EventUtils.synthesizeKey("t");
  await waitUntil(
    () => shownNoticeText().includes("t opens no local file in the agent workspace"),
    "says why",
  );
  Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_t_opens_no_local_file_in_the_agent_workspace() {
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const agent = WorkspaceStore.agent as ContainedWorkspace;
  await finished("notes.txt");
  try {
    ww.switchTo({ id: agent.id });
    await waitUntil(() => ww.model.active === agent.id, "the agent workspace is shown");
    const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
    await focusContent(tab.linkedBrowser);
    const tabs = gBrowser.tabs.length;
    await openPicker();
    await highlight("notes.txt");
    EventUtils.synthesizeKey("t");
    await waitUntil(
      () => shownNoticeText().includes("t opens no local file in the agent workspace"),
      "says why",
    );
    Assert.equal(gBrowser.tabs.length, tabs, "no tab opened");
    await closePicker();
    BrowserTestUtils.removeTab(tab);
  } finally {
    ww.switchTo({ id: (WorkspaceStore.definitions.workspaces[0] as ContainedWorkspace).id });
    await clean();
  }
});

add_task(async function test_s_shows_the_file_in_its_folder() {
  const tab = await pageTab();
  const file = await finished("show-me.bin");
  await openPicker();
  EventUtils.synthesizeKey("s");
  await waitUntil(() => calls.length === 1, "s reaches showContainingDirectory");
  Assert.deepEqual(calls[0], { op: "show", path: file.target.path });
  // macOS confirms with Finder; elsewhere Vimma only asked the file manager (decision 15).
  const said = AppConstants.platform === "macosx" ? "shown in Finder" : "file manager";
  await waitUntil(() => shownNoticeText().includes(said), "says what it asked");
  Assert.ok(isOpen(), "the picker stays open");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_y_copies_the_link_and_Y_the_path() {
  const tab = await pageTab();
  const file = await finished("copy-me.bin");
  await openPicker();
  await SimpleTest.promiseClipboardChange(file.source.url, () => EventUtils.synthesizeKey("y"));
  await SimpleTest.promiseClipboardChange(file.target.path, () =>
    EventUtils.synthesizeKey("Y", { shiftKey: true }),
  );
  Assert.ok(isOpen(), "the picker stays open");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_pause_resume_and_retry() {
  const tab = await pageTab();
  const one = await held("pause-me.bin", { resumable: true });
  await openPicker();
  await highlight("pause-me.bin");
  EventUtils.synthesizeKey("p");
  await waitUntil(() => one.download.stopped && one.download.hasPartialData, "p pauses it");
  await waitUntil(() => cell(rows()[0], "index") === "paused", "the row says paused");
  Assert.ok(await IOUtils.exists(`${one.download.target.path}.part`), "its partial file stays");
  // Enter on a paused download resumes it, from where it stopped.
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => one.download.succeeded, "Enter resumes it, and it finishes");
  Assert.equal((await IOUtils.stat(one.download.target.path)).size, 20000, "all of the file");
  Assert.ok(isOpen(), "the picker stays open");
  await closePicker();

  // The first answer for this name in this run is short, so it fails; a retry gets all of it.
  const list = await Downloads.getList(Downloads.PUBLIC);
  const failing = await Downloads.createDownload({
    source: `${SJS}?short&run=${RUN}&name=retry-me.bin`,
    target: PathUtils.join(saveDir, "retry-me.bin"),
  });
  await list.add(failing);
  await failing.start().catch(() => {});
  Assert.ok(failing.error, "the first attempt failed");
  await openPicker();
  await highlight("retry-me.bin");
  EventUtils.synthesizeKey("r");
  await waitUntil(() => failing.succeeded, "r retries it");
  // A finished download has nothing to pause: the key says why.
  EventUtils.synthesizeKey("p");
  await waitUntil(() => shownNoticeText().includes("cannot pause"), "p on a finished one says why");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_cancel_asks_and_removes_the_partial_file() {
  const tab = await pageTab();
  const one = await held("cancel-me.bin", { resumable: true });
  const part = `${one.download.target.path}.part`;
  await openPicker();
  await highlight("cancel-me.bin");
  EventUtils.synthesizeKey("c");
  await waitUntil(promptOpen, "c asks first");
  Assert.ok(!isOpen(), "with the picker closed");
  Assert.equal(shownPromptText(), 'cancel "cancel-me.bin" and remove its partial file? (y/N)');
  EventUtils.synthesizeKey("n");
  await waitUntil(() => !promptOpen(), "n answers no");
  Assert.ok(!one.download.stopped, "and the download runs on");
  await openPicker();
  await highlight("cancel-me.bin");
  EventUtils.synthesizeKey("c");
  await waitUntil(promptOpen, "c asks again");
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () => one.download.canceled && !one.download.hasPartialData,
    "y cancels it and removes its partial data",
  );
  await waitUntil(() => shownNoticeText().includes("canceled"), "the notice says so");
  Assert.ok(!(await IOUtils.exists(part)), "the .part file is gone");
  await openPicker();
  Assert.equal(cell(rows()[0], "index"), "canceled", "the row says canceled");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_d_removes_the_entry_and_keeps_the_file() {
  const tab = await pageTab();
  await finished("keep-me.bin");
  const gone = await finished("remove-me.bin");
  await openPicker();
  await highlight("remove-me.bin");
  EventUtils.synthesizeKey("d");
  await waitUntil(() => !titles().includes("remove-me.bin"), "d removes the row at once");
  Assert.ok(!promptOpen(), "with no question");
  Assert.ok(isOpen(), "and the picker stays open");
  Assert.deepEqual(titles(), ["keep-me.bin"], "the other download stays");
  Assert.ok(await IOUtils.exists(gone.target.path), "the file stays on disk");
  const list = await Downloads.getList(Downloads.ALL);
  Assert.ok(!(await list.getAll()).includes(gone), "and the download left Firefox's list");
  // A running download is not removed by mistake.
  const one = await held("running.bin");
  await waitUntil(() => titles().includes("running.bin"), "the running one is listed");
  // It heads the active section, above the highlight.
  EventUtils.synthesizeKey("k");
  await highlight("running.bin");
  EventUtils.synthesizeKey("d");
  await waitUntil(
    () => shownNoticeText().includes("still downloading"),
    "d on a running one says why",
  );
  await closePicker();
  await release();
  await one.done;
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_D_asks_and_deletes_the_file() {
  const tab = await pageTab();
  const file = await finished("delete-me.bin");
  await openPicker();
  await highlight("delete-me.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks first");
  Assert.ok(!isOpen(), "with the picker closed");
  Assert.equal(shownPromptText(), 'delete "delete-me.bin" from disk? (y/N)');
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !promptOpen(), "Esc answers no");
  Assert.ok(await IOUtils.exists(file.target.path), "and the file stays");
  await openPicker();
  await highlight("delete-me.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks again");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => file.deleted, "y deletes the file");
  Assert.ok(!(await IOUtils.exists(file.target.path)), "it is gone from disk");
  await waitUntil(() => shownNoticeText().includes("deleted"), "the notice says so");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_the_y_answer_goes_to_the_question_never_to_the_picker() {
  const tab = await pageTab();
  const file = await finished("answer-me.bin");
  await openPicker();
  await highlight("answer-me.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks");
  Assert.ok(!isOpen(), "the picker is closed before the question shows");
  // In the picker `y` would copy the link; here it is the answer.
  EventUtils.synthesizeKey("y");
  await waitUntil(() => file.deleted, "the y reached the question");
  Assert.ok(!isOpen(), "and the picker did not come back");
  // The notice shown or hidden: a "copied" notice hidden already still counts.
  Assert.ok(
    !document.getElementById("vimma-notice")?.textContent?.includes("copied"),
    "nothing was copied",
  );
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_an_answer_does_nothing_if_the_download_changed() {
  const tab = await pageTab();
  const one = await held("changes.bin");
  await openPicker();
  await highlight("changes.bin");
  EventUtils.synthesizeKey("c");
  await waitUntil(promptOpen, "c asks");
  // It finishes while the question is open: the yes was for a running download.
  await release();
  await one.done;
  EventUtils.synthesizeKey("y");
  await waitUntil(() => shownNoticeText().includes("changed"), "the notice says it changed");
  Assert.ok(one.download.succeeded && !one.download.canceled, "the download was not canceled");
  Assert.ok(await IOUtils.exists(one.download.target.path), "and its file stays");
  // Removed elsewhere while asked: nothing is deleted either.
  const file = await finished("removed-elsewhere.bin");
  await openPicker();
  await highlight("removed-elsewhere.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks");
  const list = await Downloads.getList(Downloads.PUBLIC);
  await list.remove(file);
  await PlacesUtils.history.clear();
  // The answer before said "changed" too.
  vimmaStateOf(window).notice.hide();
  EventUtils.synthesizeKey("y");
  await waitUntil(() => shownNoticeText().includes("changed"), "the notice says it changed");
  Assert.ok(await IOUtils.exists(file.target.path), "the file stays");
  // Its file deleted outside Firefox while asked: the answer finds it changed.
  const outside = await finished("deleted-outside.bin");
  await openPicker();
  await highlight("deleted-outside.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks");
  await IOUtils.remove(outside.target.path);
  vimmaStateOf(window).notice.hide();
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () => shownNoticeText().includes("changed"),
    "a file gone while asked counts as a change",
  );
  Assert.ok(!outside.deleted, "nothing was deleted");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

const referrerOf = (url: string) => {
  const info = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
  info.init(Ci.nsIReferrerInfo.EMPTY, true, Services.io.newURI(url));
  return info;
};

add_task(async function test_u_opens_the_referring_page() {
  const tab = await pageTab();
  const from = `${DIR}file_vimma_plain.html?from`;
  await finished("from-page.bin", { source: { referrerInfo: referrerOf(from) } });
  await openPicker();
  const opened = BrowserTestUtils.waitForNewTab(gBrowser, from, true);
  EventUtils.synthesizeKey("u");
  const page = await opened;
  Assert.ok(!isOpen(), "the picker closed for the page");
  const main = WorkspaceStore.definitions.workspaces.find(
    (w) => w.name === "main",
  ) as ContainedWorkspace;
  Assert.equal(page.userContextId, main.userContextId, "a download with no container: main's");
  BrowserTestUtils.removeTab(page);
  await clean();

  // A download from another workspace's container opens its page in that container, whatever
  // workspace is on screen (docs/security/21-downloads-picker.md D4).
  const work = WorkspaceStore.addWorkspace({
    name: "dlfrom",
    color: "blue",
    icon: "briefcase",
  }) as ContainedWorkspace;
  try {
    await finished("from-work.bin", {
      source: { referrerInfo: referrerOf(from), userContextId: work.userContextId },
    });
    gBrowser.selectedTab = tab;
    await focusContent(tab.linkedBrowser);
    await openPicker();
    const again = BrowserTestUtils.waitForNewTab(gBrowser, from, true);
    EventUtils.synthesizeKey("u");
    const workPage = await again;
    Assert.equal(workPage.userContextId, work.userContextId, "in the download's own container");
    BrowserTestUtils.removeTab(workPage);
  } finally {
    WorkspaceStore.setActive(window, main.id);
    await WorkspaceStore.deleteWorkspace(work.id, { confirmed: true });
    for (const t of [...gBrowser.tabs]) {
      if (t !== gBrowser.tabs[0] && t !== tab) BrowserTestUtils.removeTab(t);
    }
  }
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_names_with_html_stay_text() {
  const tab = await pageTab();
  const name = "<img src=x onerror=alert(1)>.bin";
  await finished(name);
  await openPicker();
  Assert.deepEqual(titles(), [name], "the name is text");
  Assert.equal(picker()?.querySelector("img"), null, "and never markup");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_L_opens_firefoxs_downloads_view() {
  const tab = await pageTab();
  await finished("library.bin");
  await openPicker();
  const library = BrowserTestUtils.domWindowOpenedAndLoaded(null, (win) =>
    win.location.href.startsWith("chrome://browser/content/places/places.xhtml"),
  );
  EventUtils.synthesizeKey("L", { shiftKey: true });
  const win = await library;
  Assert.ok(!isOpen(), "the picker closes");
  await BrowserTestUtils.closeWindow(win);
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_a_private_window_lists_only_private_downloads() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await finished("private.bin", { source: { isPrivate: true }, list: Downloads.PRIVATE });
  await finished("public.bin");
  const privTab = await BrowserTestUtils.openNewForegroundTab(priv.gBrowser, PAGE);
  await SimpleTest.promiseFocus(privTab.linkedBrowser);
  EventUtils.synthesizeKey("b", { ctrlKey: true }, priv);
  EventUtils.synthesizeKey("d", {}, priv);
  const privPicker = () => priv.document.getElementById(PICKER_ID) as HTMLDialogElement | null;
  await waitUntil(() => !!privPicker()?.open, "the private window's picker");
  const privTitles = () =>
    [...(privPicker()?.querySelectorAll("[role=option] .vimma-picker-title") ?? [])].map(
      (t) => t.textContent,
    );
  await waitUntil(() => privTitles().length === 1, "one row");
  Assert.deepEqual(privTitles(), ["private.bin"], "a private window lists only its own");
  await BrowserTestUtils.closeWindow(priv);

  const tab = await pageTab();
  await openPicker();
  Assert.deepEqual(titles(), ["public.bin"], "a normal window never lists a private one");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_the_picker_never_opens_an_agent_download() {
  const tab = await pageTab();
  // A path in the agent's folders makes it an agent download (docs/security/12-agents-mcp.md M11).
  const dir = PathUtils.join(PathUtils.profileDir, "vimma-agent-refused");
  await IOUtils.makeDirectory(dir, { ignoreExisting: true });
  const from = `${DIR}file_vimma_plain.html?agent`;
  await finished("agent.bin", { dir, source: { referrerInfo: referrerOf(from) } });
  await openPicker();
  Assert.ok(cell(rows()[0], "host").includes("◇ agent"), "the row carries the agent glyph");
  EventUtils.synthesizeKey("o");
  await waitUntil(() => shownNoticeText().includes("never opened by Vimma"), "o says why");
  EventUtils.synthesizeKey("KEY_Enter");
  EventUtils.synthesizeKey("O", { shiftKey: true });
  EventUtils.synthesizeKey("t");
  EventUtils.synthesizeKey("u");
  await waitUntil(() => shownNoticeText().includes("page is never opened"), "u says why");
  Assert.ok(isOpen(), "the picker stays open");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  Assert.equal(gBrowser.selectedTab, tab, "no page was opened");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
  await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
});

const REP = Ci.nsIApplicationReputationService;

/**
 * A download Firefox blocked by a verdict, through the integration points its reputation and
 * content-analysis checks ask (DownloadCore.sys.mjs, DownloadCopySaver). A reputation block keeps
 * its bytes in the `.part` file; a content-analysis `Malware` block never does.
 */
async function blockedDownload(
  name: string,
  {
    verdict = REP.VERDICT_UNCOMMON,
    by = "reputation",
  }: { verdict?: number; by?: "reputation" | "contentAnalysis" } = {},
) {
  const safe = { shouldBlock: false, verdict: REP.VERDICT_SAFE };
  const block = (base: object) => ({
    __proto__: base,
    async shouldBlockForReputationCheck() {
      return by === "reputation" ? { shouldBlock: true, verdict } : safe;
    },
    async shouldBlockForContentAnalysis() {
      return by === "contentAnalysis" ? { shouldBlock: true, verdict } : safe;
    },
    shouldKeepBlockedData: () => true,
  });
  Integration.downloads.register(block);
  try {
    const path = PathUtils.join(saveDir, name);
    const download = await Downloads.createDownload({
      source: `${SJS}?now&name=${name}`,
      target: { path, partFilePath: `${path}.part` },
    });
    await (await Downloads.getList(Downloads.PUBLIC)).add(download);
    const error = await download.start().then(
      () => null,
      (e: DownloadError) => e,
    );
    Assert.ok(error?.becauseBlocked, `${name} is blocked`);
    return download;
  } finally {
    Integration.downloads.unregister(block);
  }
}

/** Firefox's commonDialog window, once built (CommonDialog.onLoad). */
const nextDialog = () => TestUtils.topicObserved("common-dialog-loaded").then(([w]) => w);

const partOf = (download: FirefoxDownload) => download.target.partFilePath as string;

add_task(async function test_enter_on_a_blocked_download_says_why_and_the_keys() {
  const tab = await pageTab();
  const download = await blockedDownload("uncommon.bin");
  // Blocked after its transfer: Firefox sends `finish`, not `error`, so no panel; the status bar
  // is its warning (decision 10).
  await waitUntil(() => shown() === "↓ blocked", "the status bar says blocked");
  Assert.ok(!DownloadsPanel.isPanelShowing, "and Firefox's panel stays shut");
  await openPicker();
  await highlight("uncommon.bin");
  Assert.equal(cell(rows()[0], "index"), "blocked", "listed as blocked");
  Assert.deepEqual(headings(), ["Active · 1"], "under active while its data is kept");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shownNoticeText().startsWith("blocked: "), "Enter says why");
  Assert.ok(
    shownNoticeText().endsWith("! allow or remove · d remove · shift+d delete"),
    `and the keys that apply: ${shownNoticeText()}`,
  );
  Assert.ok(isOpen(), "the picker stays open");
  Assert.ok(download.hasBlockedData && !download.succeeded, "Enter never unblocks");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_a_blocked_download_unblocks_only_through_firefoxs_dialog() {
  const tab = await pageTab();
  const download = await blockedDownload("allow-me.bin");
  await openPicker();
  await highlight("allow-me.bin");
  // Esc in Firefox's dialog cancels: nothing changes.
  let shown = nextDialog();
  EventUtils.synthesizeKey("!", { shiftKey: true });
  let dialog = await shown;
  Assert.ok(!isOpen(), "the picker closed before Firefox's dialog");
  EventUtils.synthesizeKey("KEY_Escape", {}, dialog);
  await waitUntil(() => dialog.closed, "Esc closes the dialog");
  await TestUtils.waitForTick();
  Assert.ok(download.hasBlockedData && !download.succeeded, "Esc keeps it blocked");
  Assert.ok(await IOUtils.exists(partOf(download)), "and its data");
  Assert.ok(!isOpen(), "the picker does not come back");
  // Its allow button releases the file, and opens nothing, even for a download the page's
  // question was answered "open" for (Behaviour 10: an allowed file is opened with `o`).
  download.launchWhenSucceeded = true;
  await focusContent(tab.linkedBrowser);
  await openPicker();
  await highlight("allow-me.bin");
  shown = nextDialog();
  EventUtils.synthesizeKey("!", { shiftKey: true });
  dialog = await shown;
  dialog.document.getElementById("commonDialog").getButton("accept").click();
  // `succeeded` is set before Firefox's downloadDone, and the notice comes after it: on macOS
  // that writes the quarantine and origin metadata on a background thread
  // (DownloadPlatform.cpp), which a busy machine holds past a fixed wait. whenSucceeded resolves
  // once downloadDone has finished (DownloadCore.sys.mjs, _succeed).
  await download.whenSucceeded();
  Assert.ok(download.succeeded, "allowed, the download is done");
  Assert.ok(await IOUtils.exists(download.target.path), "its file is in place");
  await waitUntil(() => shownNoticeText().includes("allowed"), "the notice says so");
  Assert.deepEqual(calls, [], "nothing was opened or reached the OS");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_enter_in_firefoxs_unblock_dialog_never_reaches_the_picker() {
  const tab = await pageTab();
  const download = await blockedDownload("enter-me.bin");
  await openPicker();
  await highlight("enter-me.bin");
  const shown = nextDialog();
  EventUtils.synthesizeKey("!", { shiftKey: true });
  const dialog = await shown;
  // The chooseUnblock dialog's default button removes the file (decision 7).
  EventUtils.synthesizeKey("KEY_Enter", {}, dialog);
  await waitUntil(() => download.deleted, "Enter removes the blocked file");
  Assert.ok(!download.hasBlockedData && !download.succeeded, "nothing was allowed");
  Assert.ok(!(await IOUtils.exists(partOf(download))), "its data is gone");
  Assert.ok(!isOpen(), "the picker did not come back");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_no_unblock_when_allowOverride_is_false() {
  await SpecialPowers.pushPrefEnv({ set: [["browser.safebrowsing.allowOverride", false]] });
  const tab = await pageTab();
  const download = await blockedDownload("no-override.bin");
  await openPicker();
  await highlight("no-override.bin");
  EventUtils.synthesizeKey("!", { shiftKey: true });
  await waitUntil(() => shownNoticeText().includes("allowOverride"), "! says why");
  Assert.ok(isOpen(), "no dialog: the picker stays open");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => shownNoticeText().startsWith("blocked: "), "Enter says why");
  Assert.ok(!shownNoticeText().includes("allow or remove"), "and names no !");
  Assert.ok(download.hasBlockedData, "still blocked");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
  await clean();
});

add_task(async function test_a_malware_verdict_can_only_be_removed() {
  const tab = await pageTab();
  const download = await blockedDownload("malware.bin", { verdict: REP.VERDICT_DANGEROUS });
  Assert.equal(download.error?.reputationCheckVerdict, "Malware", "a Malware verdict");
  await openPicker();
  await highlight("malware.bin");
  EventUtils.synthesizeKey("!", { shiftKey: true });
  await waitUntil(() => shownNoticeText().includes("can only be removed"), "! says why");
  Assert.ok(isOpen(), "no dialog: the picker stays open");
  EventUtils.synthesizeKey("d");
  await waitUntil(() => !titles().includes("malware.bin"), "d removes it");
  await waitUntil(() => download.deleted, "with its blocked data");
  Assert.ok(!(await IOUtils.exists(partOf(download))), "the data is gone from disk");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_d_on_a_blocked_download_deletes_its_data() {
  const tab = await pageTab();
  const download = await blockedDownload("remove-blocked.bin");
  await openPicker();
  await highlight("remove-blocked.bin");
  EventUtils.synthesizeKey("d");
  await waitUntil(() => !titles().includes("remove-blocked.bin"), "d removes the row");
  await waitUntil(() => download.deleted && !download.hasBlockedData, "and confirms the block");
  Assert.ok(!(await IOUtils.exists(partOf(download))), "its data is gone");
  Assert.ok(!promptOpen(), "with no question, as Firefox's remove");
  await waitUntil(() => shownNoticeText().includes("and its blocked data"), "the notice says so");
  await closePicker();
  BrowserTestUtils.removeTab(tab);
  await clean();
});

add_task(async function test_D_on_a_blocked_download_confirms_the_block() {
  const tab = await pageTab();
  const download = await blockedDownload("delete-blocked.bin");
  await openPicker();
  await highlight("delete-blocked.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => download.deleted && !download.hasBlockedData, "y confirms the block");
  Assert.ok(!(await IOUtils.exists(partOf(download))), "its data is gone");
  Assert.ok(!download.succeeded, "and nothing was allowed");
  await waitUntil(() => shownNoticeText().includes("deleted"), "the notice says so");
  BrowserTestUtils.removeTab(tab);
  await clean();

  // An Insecure block keeps no bytes, yet stays blocked until its block is confirmed
  // (Download.refresh keeps hasBlockedData for that verdict).
  await SpecialPowers.pushPrefEnv({
    set: [
      ["dom.block_download_insecure", true],
      ["dom.security.https_first", false],
    ],
  });
  const page = await pageTab();
  const insecure = await clickDownload(`${SJS.replace("https://", "http://")}?now&name=http.bin`);
  await waitUntil(() => insecure.hasBlockedData, "blocked as Insecure");
  await waitUntil(() => DownloadsPanel.isPanelShowing, "Firefox's panel opens as its warning");
  const hidden = BrowserTestUtils.waitForEvent(DownloadsPanel.panel, "popuphidden");
  DownloadsPanel.hidePanel();
  await hidden;
  await focusContent(page.linkedBrowser);
  await openPicker();
  await highlight("http.bin");
  EventUtils.synthesizeKey("D", { shiftKey: true });
  await waitUntil(promptOpen, "shift+d asks");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => insecure.deleted && !insecure.hasBlockedData, "y confirms the block");
  Assert.ok(!insecure.succeeded, "and nothing was allowed");
  BrowserTestUtils.removeTab(page);
  await SpecialPowers.popPrefEnv();
  await clean();
});

add_task(
  async function test_a_content_analysis_malware_verdict_cannot_be_unblocked_removed_or_deleted() {
    const tab = await pageTab();
    const download = await blockedDownload("scanned.bin", {
      verdict: REP.VERDICT_DANGEROUS,
      by: "contentAnalysis",
    });
    Assert.ok(download.error?.becauseBlockedByContentAnalysis, "blocked by content analysis");
    await openPicker();
    await highlight("scanned.bin");
    EventUtils.synthesizeKey("!", { shiftKey: true });
    await waitUntil(() => shownNoticeText().includes("nothing blocked to allow"), "! says why");
    EventUtils.synthesizeKey("d");
    await waitUntil(() => shownNoticeText().includes("scanner keeps"), "d says why");
    // d said the same: shift+d's own notice is checked.
    vimmaStateOf(window).notice.hide();
    EventUtils.synthesizeKey("D", { shiftKey: true });
    await TestUtils.waitForTick();
    Assert.ok(!promptOpen(), "shift+d asks nothing");
    Assert.ok(shownNoticeText().includes("scanner keeps"), "and says why");
    Assert.ok(isOpen(), "the picker stays open");
    Assert.deepEqual(titles(), ["scanned.bin"], "the row stays");
    const list = await Downloads.getList(Downloads.ALL);
    Assert.ok((await list.getAll()).includes(download), "and so does the download");
    await closePicker();
    BrowserTestUtils.removeTab(tab);
    await clean();
  },
);

add_task(async function test_spam_blocks_are_not_listed() {
  const tab = await pageTab();
  await finished("real.bin");
  // As nsExternalAppHandler reports a page that started too many downloads.
  Services.obs.notifyObservers(
    tab.linkedBrowser.browsingContext,
    "blocked-automatic-download",
    `${DIR}spam.bin`,
  );
  const spam = DownloadIntegration.downloadSpamProtection;
  await waitUntil(() => DownloadsPanel.isPanelShowing, "Firefox's panel shows the spam block");
  const hidden = BrowserTestUtils.waitForEvent(DownloadsPanel.panel, "popuphidden");
  DownloadsPanel.hidePanel();
  await hidden;
  await focusContent(tab.linkedBrowser);
  await openPicker();
  await waitUntil(() => titles().length > 0, "the picker lists its rows");
  Assert.deepEqual(titles(), ["real.bin"], "the spam block is not listed");
  await closePicker();
  spam.removeDownloadSpamForWindow(`${DIR}spam.bin`, window);
  BrowserTestUtils.removeTab(tab);
  await clean();
});
