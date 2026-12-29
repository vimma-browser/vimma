/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The Vimma modules loaded before the first window's first paint stay under the number
// startup-modules.json records (docs/specs/startup-lazy-modules.md, behaviour 2, decision 7).
// The manifest sets browser.startup.record, so vimma.js loads StartupSnapshot, which copies the
// loaded modules at that paint: what this start loaded, whatever earlier tests loaded since.

"use strict";

const { StartupSnapshot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/StartupSnapshot.sys.mjs",
);

const VIMMA_URL = "chrome://browser/content/vimma/";
const RECORD = "startup-modules.json";

interface Ratchet {
  limit: number;
  modules: string[];
}

async function firstPaintRecord(): Promise<Ratchet> {
  const response = await fetch(getRootDirectory(gTestPath) + RECORD);
  return ((await response.json()) as { firstPaint: Ratchet }).firstPaint;
}

/** The Vimma modules of the snapshot, relative to vimma/, without the snapshot's own. */
function vimmaModules(snapshot: readonly string[]): string[] {
  return snapshot
    .filter((url) => url.startsWith(VIMMA_URL))
    .map((url) => url.slice(VIMMA_URL.length))
    .filter((m) => m !== StartupSnapshot.MODULE)
    .sort();
}

add_task(async function the_modules_before_first_paint_stay_under_the_ratchet() {
  const snapshot = StartupSnapshot.modules;
  Assert.ok(
    snapshot !== null,
    "the first window's first paint was recorded (browser.startup.record)",
  );
  const loaded = vimmaModules(snapshot ?? []);
  const record = await firstPaintRecord();
  const known = new Set(record.modules);
  const added = loaded.filter((m) => !known.has(m));
  Assert.ok(loaded.length > 0, "the snapshot lists Vimma's modules");
  Assert.lessOrEqual(
    loaded.length,
    record.limit,
    `Vimma modules before the first paint, at most ${record.limit} (${RECORD}); new since ` +
      `the record: ${added.join(", ") || "none"}`,
  );
});
