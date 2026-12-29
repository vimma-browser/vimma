/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/download-notifications.md, delivery 1: the notice when a download ends (behaviours
// 1, 3, 4, 9 and 12, decisions 8, 13 and 14), `[downloads] notice = false`, and `:downloadopen`
// and `:downloadshow` (behaviour 2, decision 9). An Integration.downloads override records what
// would reach the OS instead of reaching it.

"use strict";

/* global vimmaStateOf, waitUntil, waitForNotice, runCommandLine -- from head.js */

const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { Integration } = ChromeUtils.importESModule("resource://gre/modules/Integration.sys.mjs");
const { DownloadConfig } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/download-ops.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = DIR + "file_vimma_downloads.sjs";
const RUN = Date.now();
const saveDir = PathUtils.join(PathUtils.tempDir, `vimma-download-notices-${RUN}`);

/** What reached DownloadIntegration's OS calls, in order. */
const calls: { op: string; path: string }[] = [];
const recorder = (base: object) => ({
  __proto__: base,
  launchFile(file: nsIFile) {
    calls.push({ op: "launch", path: file.path });
  },
  async confirmLaunchExecutable(path: string) {
    calls.push({ op: "confirm", path });
    return false;
  },
  async showContainingDirectory(path: string) {
    calls.push({ op: "show", path });
  },
});

/** A download of `name` from the fixture, started; `short` fails it half way. */
async function download(
  name: string,
  { short = false, list = Downloads.PUBLIC }: { short?: boolean; list?: string } = {},
) {
  const query = short ? `short&run=${RUN}` : "now";
  const d = await Downloads.createDownload({
    source: { url: `${SJS}?${query}&name=${name}`, isPrivate: list === Downloads.PRIVATE },
    target: PathUtils.join(saveDir, name),
  });
  await (await Downloads.getList(list)).add(d);
  await d.start().catch(() => {});
  return d;
}

/** A download that holds half way until `release`. */
async function held(name: string) {
  const d = await Downloads.createDownload({
    source: `${SJS}?hold&name=${name}`,
    target: PathUtils.join(saveDir, name),
  });
  await (await Downloads.getList(Downloads.PUBLIC)).add(d);
  const done = d.start();
  await waitUntil(() => d.hasProgress && d.currentBytes > 0, `${name} runs`);
  return { done };
}

async function clean() {
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) {
    await list.remove(d);
    await d.finalize(true);
  }
  await PlacesUtils.history.clear();
  calls.length = 0;
  vimmaStateOf(window).notice.hide();
  // A failed end stays on the status bar until the picker opens (docs/specs/downloads.md): clear
  // it as the picker does, so that the next file's `↓ done` is not held behind `↓ failed`.
  vimmaStateOf(window).downloads.clearEnd();
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

/** The texts of the window's `:messages`. */
const messages = (win: BrowserWindow = window) =>
  vimmaStateOf(win).notice.history.map((e: { text: string }) => e.text);

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
      ["browser.download.always_ask_before_handling_new_types", false],
    ],
  });
  await clean();
  Integration.downloads.register(recorder);
  registerCleanupFunction(async () => {
    Integration.downloads.unregister(recorder);
    DownloadConfig.notice = true;
    await fetch(`${SJS}?release`);
    await clean();
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function test_a_finished_download_shows_a_notice_with_its_name() {
  await download("report.txt");
  const text = "downloaded report.txt (5 B) · :downloadopen · :downloadshow";
  await waitForNotice(text);
  Assert.ok(messages().includes(text), ":messages keeps it");
  await clean();
});

add_task(async function test_a_failed_download_is_an_error_notice_that_a_later_end_joins() {
  await download("short.bin", { short: true });
  await waitForNotice("download failed: short.bin · ctrl+b d");
  Assert.ok(vimmaStateOf(window).notice.lastError.includes("short.bin"), "it is an error notice");
  // A later `downloaded` does not hide the failure while it shows: it joins it.
  await download("after.txt");
  await waitForNotice("2 downloads ended: 1 failed · ctrl+b d");
  await clean();
});

add_task(async function test_ends_in_the_same_second_share_one_notice() {
  const first = await held("one.bin");
  const second = await held("two.bin");
  await fetch(`${SJS}?release`);
  await Promise.all([first.done, second.done]);
  await waitForNotice("downloaded 2 files · ctrl+b d");
  await clean();
});

add_task(async function test_the_end_is_announced_once() {
  const region = document.querySelector("#vimma-statusbar .vimma-sb-live") as Element;
  const said: string[] = [];
  const observer = new MutationObserver(() => said.push(region.textContent ?? ""));
  observer.observe(region, { childList: true, characterData: true, subtree: true });
  try {
    await download("spoken.txt");
    await waitForNotice(/^downloaded spoken\.txt/);
    const live = document.getElementById("vimma-notice-live");
    await waitUntil(
      () => live?.textContent?.startsWith("downloaded spoken.txt"),
      "the notice says it",
    );
    Assert.ok(!said.join(" ").includes("spoken.txt"), "the status bar does not say it again");

    // `[downloads] notice = false`: no notice, and the status bar says it as before.
    DownloadConfig.notice = false;
    vimmaStateOf(window).notice.hide();
    await download("quiet.txt");
    await waitUntil(
      () => said.join(" ").includes("download finished: quiet.txt"),
      "the status bar announces it",
    );
    Assert.ok(!messages().some((t: string) => t.includes("quiet.txt")), "no notice");
  } finally {
    DownloadConfig.notice = true;
    observer.disconnect();
  }
  await clean();
});

add_task(async function test_a_canceled_download_raises_no_notice() {
  const d = await Downloads.createDownload({
    source: `${SJS}?hold&name=canceled.bin`,
    target: PathUtils.join(saveDir, "canceled.bin"),
  });
  await (await Downloads.getList(Downloads.PUBLIC)).add(d);
  d.start().catch(() => {});
  await waitUntil(() => d.hasProgress && d.currentBytes > 0, "it runs");
  await d.cancel();
  await download("marker.txt");
  await waitForNotice(/^downloaded marker\.txt/);
  Assert.ok(!messages().some((t: string) => t.includes("canceled.bin")), "no notice for it");
  await fetch(`${SJS}?release`);
  await clean();
});

add_task(async function test_a_private_download_is_never_noticed_in_a_normal_window() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  await download("secret.txt", { list: Downloads.PRIVATE });
  await waitForNotice(/^downloaded secret\.txt/, priv);
  Assert.ok(
    !messages(window).some((t: string) => t.includes("secret.txt")),
    "the normal window never shows a private download's name",
  );
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});

add_task(async function test_the_notice_shows_in_the_most_recent_window_only() {
  const other = await BrowserTestUtils.openNewBrowserWindow();
  await download("once.txt");
  await waitForNotice(/^downloaded once\.txt/, other);
  Assert.ok(!messages(window).some((t: string) => t.includes("once.txt")), "not in the other");
  await BrowserTestUtils.closeWindow(other);
  await clean();
});

add_task(async function test_downloadopen_opens_the_last_finished_file() {
  await clean();
  await runCommandLine("downloadopen");
  await waitForNotice("no finished download");

  await download("first.txt");
  await download("last.txt");
  await waitForNotice(/last\.txt|2 files/);
  await runCommandLine("downloadopen");
  await waitUntil(() => calls.length > 0, "the file was handed to Firefox's open");
  Assert.deepEqual(calls, [{ op: "launch", path: PathUtils.join(saveDir, "last.txt") }]);

  calls.length = 0;
  await runCommandLine("downloadshow");
  await waitUntil(() => calls.length > 0, "the folder was asked for");
  Assert.deepEqual(calls, [{ op: "show", path: PathUtils.join(saveDir, "last.txt") }]);
  await clean();
});

add_task(async function test_downloadshow_refuses_a_missing_file() {
  await download("gone.txt");
  await waitForNotice(/^downloaded gone\.txt/);
  await IOUtils.remove(PathUtils.join(saveDir, "gone.txt"));
  await runCommandLine("downloadshow");
  await waitForNotice("the file is missing");
  await runCommandLine("downloadopen");
  await waitForNotice("the file is missing");
  Assert.deepEqual(calls, [], "nothing reached the OS");
  await clean();
});

add_task(async function test_an_agent_download_raises_no_notice_and_is_never_the_last() {
  // A path in the agent's folders makes it an agent download (docs/security/12-agents-mcp.md M11).
  const dir = PathUtils.join(PathUtils.profileDir, "vimma-agent-refused");
  await IOUtils.makeDirectory(dir);
  const path = PathUtils.join(dir, "agent.bin");
  await IOUtils.write(path, new TextEncoder().encode("hello"));
  const agent = await Downloads.createDownload({
    source: `${SJS}?now&name=agent.bin`,
    target: path,
    succeeded: true,
    startTime: new Date(),
  });
  await agent.refresh();
  await (await Downloads.getList(Downloads.PUBLIC)).add(agent);
  await download("marker2.txt");
  await waitForNotice(/^downloaded marker2\.txt/);
  Assert.ok(!messages().some((t: string) => t.includes("agent.bin")), "no notice for it");
  // The agent's file is never the target: the last is marker2.txt, whose file is gone.
  await IOUtils.remove(PathUtils.join(saveDir, "marker2.txt"));
  await runCommandLine("downloadopen");
  await waitForNotice("the file is missing");
  Assert.deepEqual(calls, [], "the agent's file was not opened");
  await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
  await clean();
});
