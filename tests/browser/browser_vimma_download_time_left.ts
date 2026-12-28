/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/download-notifications.md, delivery 3: while a download runs, the status bar's `↓`
// segment shows the time left, and the file's name for a single download (behaviour 10,
// decision 16), changing at most once a second (design 6). The fixture trickles a 4 MB file, so
// that Firefox measures a speed.

"use strict";

/* global waitUntil -- from head.js */

const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = DIR + "file_vimma_download_trickle.sjs";
const RUN = Date.now();
const saveDir = PathUtils.join(PathUtils.tempDir, `vimma-download-time-left-${RUN}`);

/** The `↓` segment as `win`'s status bar shows it, and as it is read out. */
function segment(win: Window = window) {
  const el = win.document.querySelector('#vimma-statusbar [data-segment="downloads"]');
  return {
    shown: el?.querySelector("[aria-hidden]")?.textContent ?? null,
    spoken: el?.querySelector(".vimma-sb-sr")?.textContent ?? null,
  };
}

/** The names this run has trickled, each released once the test is done with it. */
const names = new Set<string>();

/** A trickling download of `name`, started; `done` settles when it ends. */
async function trickle(name: string, { isPrivate = false }: { isPrivate?: boolean } = {}) {
  names.add(name);
  const d = await Downloads.createDownload({
    source: { url: `${SJS}?run=${RUN}&name=${name}`, isPrivate },
    target: PathUtils.join(saveDir, name),
  });
  await (await Downloads.getList(isPrivate ? Downloads.PRIVATE : Downloads.PUBLIC)).add(d);
  const done = d.start().catch(() => {});
  return { d, done };
}

async function clean() {
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) {
    await list.remove(d);
    await d.finalize(true);
  }
  await PlacesUtils.history.clear();
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

/** Lets every trickling download of this run finish at once. */
const release = () =>
  Promise.all([...names].map((name) => fetch(`${SJS}?release&run=${RUN}&name=${name}`)));

const LEFT = String.raw`\d+% · \d+:\d\d left`;

add_task(async function setup() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
      ["browser.download.always_ask_before_handling_new_types", false],
    ],
  });
  await clean();
  registerCleanupFunction(async () => {
    await release();
    await clean();
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

add_task(async function test_a_running_download_shows_its_name_and_time_left() {
  const { done } = await trickle("report.iso");
  const shown = new RegExp(`^↓ report\\.iso ${LEFT}$`);
  await waitUntil(() => shown.test(segment().shown ?? ""), "the name and the time left show");
  Assert.ok(
    /^downloading report\.iso \d+%, \d+:\d\d left$/.test(segment().spoken ?? ""),
    `read out in words: ${segment().spoken}`,
  );
  await release();
  await done;
  await clean();
});

add_task(async function test_the_segment_changes_at_most_once_a_second() {
  const { done } = await trickle("steady.iso");
  await waitUntil(() => /left$/.test(segment().shown ?? ""), "the time left shows");
  const bar = document.querySelector("#vimma-statusbar") as Element;
  const changes: number[] = [];
  let last = segment().shown;
  const observer = new MutationObserver(() => {
    const now = segment().shown;
    if (now === last) return;
    last = now;
    changes.push(performance.now());
  });
  observer.observe(bar, { childList: true, characterData: true, subtree: true });
  try {
    // Firefox reports progress every 400 ms; the fixture moves the percentage every 200 ms.
    await waitUntil(() => changes.length >= 3, "the segment changes as the download runs");
  } finally {
    observer.disconnect();
  }
  for (let i = 1; i < changes.length; i++) {
    const gap = changes[i]! - changes[i - 1]!;
    Assert.greaterOrEqual(gap, 900, `change ${i} came ${Math.round(gap)} ms after the one before`);
  }
  await release();
  await done;
  await clean();
});

add_task(async function test_several_downloads_show_the_count_and_the_longest_time_left() {
  const one = await trickle("one.iso");
  const two = await trickle("two.iso");
  const shown = new RegExp(`^↓ 2 · ${LEFT}$`);
  await waitUntil(() => shown.test(segment().shown ?? ""), "the count and the time left show");
  Assert.ok(!segment().shown?.includes(".iso"), "several downloads name no file");
  await release();
  await Promise.all([one.done, two.done]);
  await clean();
});

add_task(async function test_a_private_window_names_its_own_download_only() {
  const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
  const { done } = await trickle("private.iso", { isPrivate: true });
  const shown = new RegExp(`^↓ private\\.iso ${LEFT}$`);
  await waitUntil(
    () => shown.test(segment(priv).shown ?? ""),
    "the private window's own bar names its download",
  );
  Assert.ok(
    !segment(window).shown?.includes("private.iso"),
    "a normal window never shows a private download's name",
  );
  await release();
  await done;
  await BrowserTestUtils.closeWindow(priv);
  await clean();
});
