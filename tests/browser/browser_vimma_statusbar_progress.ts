/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/statusbar-load-progress.md. `[statusbar] progress` shows how far the selected
// tab's load has come: a line along the bar's top edge, a percentage in place of `loading`, or
// both; "off" leaves the bar as it was. file_vimma_progress.sjs sends its page in parts on
// request, so each task decides when the estimate moves and when the load ends.

"use strict";

/* global requestLongerTimeout, add_setup -- the browser-chrome harness (browser-test.js) */
requestLongerTimeout(3);

/* global waitUntil -- from head.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

const ROOT = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SJS = `${ROOT}file_vimma_progress.sjs`;
const LOADED_PAGE = `${ROOT}file_vimma_title.html`;
const dir = PathUtils.join(PathUtils.tempDir, `vimma-progress-${Date.now()}`);
const configFile = PathUtils.join(dir, "config.toml");

type Setting = "off" | "line" | "percent" | "both";

const bar = () => document.getElementById("vimma-statusbar") as HTMLElement;
const progressLine = () => bar().querySelector(".vimma-sb-progress") as HTMLElement | null;
const lineShown = () => {
  const line = progressLine();
  return !!line && !line.hidden;
};
/** The line's width as a share of the bar, 0..100. */
const lineWidth = () => parseFloat(progressLine()?.style.width || "0");
const segText = (id: string) => bar().querySelector(`[data-segment="${id}"]`)?.textContent ?? null;
const nextFrames = (n = 2) =>
  new Promise<void>((resolve) => {
    const step = (left: number) => (left ? requestAnimationFrame(() => step(left - 1)) : resolve());
    step(n);
  });

let pages = 0;

async function setProgress(setting: Setting) {
  await IOUtils.writeUTF8(configFile, `[statusbar]\nprogress = "${setting}"\n`);
  await ConfigHost.reload();
  Assert.equal(ConfigHost.config?.statusbar.progress, setting, `[statusbar] progress = ${setting}`);
}

/** Sends the page `id` up to `percent` of its body, or the rest with "finish". */
async function step(id: string, percent: number | "finish") {
  const query = percent === "finish" ? "finish=1" : `step=${percent}`;
  const reply = await (await fetch(`${SJS}?id=${id}&${query}`, { cache: "no-store" })).text();
  Assert.equal(reply, "ok", `the page ${id} took ${query}`);
}

/** Ends a page that may already have stopped (its answer is then "none"). */
async function finishQuietly(id: string) {
  await fetch(`${SJS}?id=${id}&finish=1`, { cache: "no-store" });
}

/** Opens a page that loads in parts, in a new tab, selected unless `background`. */
async function openSlow({ background = false } = {}) {
  const id = `p${++pages}-${Date.now()}`;
  const tab = BrowserTestUtils.addTab(gBrowser, `${SJS}?id=${id}`);
  if (!background) gBrowser.selectedTab = tab;
  await waitUntil(() => tab.hasAttribute("busy"), "the page loads");
  await waitUntil(() => tab.label === `progress ${id}`, "its first part arrived");
  return { id, tab };
}

/** Every width and state the line takes until `stop()` is called. */
function record() {
  const widths: number[] = [];
  const states: { state: string | null; width: number }[] = [];
  const observer = new MutationObserver(() => {
    const line = progressLine();
    if (!line) return;
    if (!line.hidden && line.getAttribute("state") === "loading") widths.push(lineWidth());
    states.push({ state: line.hidden ? "hidden" : line.getAttribute("state"), width: lineWidth() });
  });
  observer.observe(bar(), { attributes: true, subtree: true, childList: true });
  const seen = (state: string) => states.filter((s) => s.state === state);
  return { widths, seen, stop: () => observer.disconnect() };
}

/** The computed colour of `--vimma-accent` in the bar, as a background. */
function accentColour() {
  const probe = document.createElement("div");
  probe.style.backgroundColor = "var(--vimma-accent)";
  bar().append(probe);
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return colour;
}

add_setup(async function () {
  await IOUtils.makeDirectory(dir);
  // Motion as by default, whatever the machine's own setting: the macOS runners ask for reduced
  // motion, which reduced_motion_has_no_transition turns on itself.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", configFile],
      ["ui.prefersReducedMotion", 0],
    ],
  });
  registerCleanupFunction(async () => {
    while (gBrowser.tabs.length > 1)
      BrowserTestUtils.removeTab(gBrowser.tabs.at(-1) as MozTabbrowserTab);
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
  });
});

// Behaviours 1 and 2: the default is "off", and "off" draws the bar as before.
add_task(async function off_shows_loading_and_no_line() {
  await IOUtils.remove(configFile, { ignoreAbsent: true });
  await ConfigHost.reload();
  Assert.equal(ConfigHost.config?.statusbar.progress, "off", "the default is off");
  const { id, tab } = await openSlow();
  await step(id, 60);
  await waitUntil(() => segText("loading") === "loading", "the segment reads loading");
  await new Promise((r) => setTimeout(r, 400));
  await nextFrames();
  Assert.equal(segText("loading"), "loading", "still loading, no percentage");
  Assert.ok(!lineShown(), "no line");
  await step(id, "finish");
  await waitUntil(() => !tab.hasAttribute("busy"), "the load ends");
  await waitUntil(() => segText("loading") === null, "the segment goes");
  Assert.ok(!lineShown(), "never a line");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 3: the percentage in place of `loading`, and no line.
add_task(async function percent_shows_a_number() {
  await setProgress("percent");
  const { id, tab } = await openSlow();
  await waitUntil(() => /^[1-9]\d?%$/.test(segText("loading") ?? ""), "the segment reads NN%");
  Assert.ok(!lineShown(), "no line");
  await step(id, "finish");
  await waitUntil(() => segText("loading") === null, "the segment goes, never at 100%");
  Assert.ok(!lineShown(), "never a line");
  BrowserTestUtils.removeTab(tab);
});

// Behaviours 4, 6, 7 and 12: the line along the top edge, in the accent, only forwards, filled
// and faded at the end; nothing announced.
add_task(async function line_grows_fills_and_fades() {
  await setProgress("line");
  const live = bar().querySelector(".vimma-sb-live") as HTMLElement;
  const { id, tab } = await openSlow();
  const seen = record();
  const spoken = live.textContent;
  await waitUntil(() => lineShown() && lineWidth() > 0, "the line shows");
  const line = progressLine() as HTMLElement;
  Assert.equal(line.getAttribute("aria-hidden"), "true", "the line is aria-hidden");
  Assert.equal(line.getAttribute("state"), "loading", "its state is loading");
  Assert.less(lineWidth(), 100, "below the bar's width");
  Assert.equal(segText("loading"), "loading", "the segment still reads loading");
  Assert.equal(getComputedStyle(line).backgroundColor, accentColour(), "in the accent colour");
  const lineBox = line.getBoundingClientRect();
  const barBox = bar().getBoundingClientRect();
  Assert.equal(lineBox.top, barBox.top, "along the bar's top edge");
  Assert.equal(lineBox.left, barBox.left, "from the inline start");
  Assert.greaterOrEqual(lineBox.height, 2, "at least 2 px high");
  // The first width is set without a transition (decision 11); the next frame restores it.
  await waitUntil(() => !line.hasAttribute("instant"), "the first width is set");
  Assert.equal(getComputedStyle(line).transitionDuration.split(",")[0], "0.25s", "it moves");

  const before = lineWidth();
  await step(id, 70);
  await waitUntil(() => lineWidth() > before, "a later part widens it");
  await step(id, "finish");
  await waitUntil(() => line.getAttribute("state") === "done", "the end of the load fills it");
  Assert.equal(lineWidth(), 100, "to the whole width");
  await waitUntil(() => line.hidden, "then it fades and goes");
  Assert.equal(segText("loading"), null, "the loading segment is gone");
  seen.stop();
  // This page's totals only rise; falling ones are nextEstimate's unit test (load-progress.test.ts).
  for (let i = 1; i < seen.widths.length; i++) {
    Assert.greaterOrEqual(seen.widths[i], seen.widths[i - 1], "the line never went back");
  }
  Assert.equal(live.textContent, spoken, "the live region said nothing about the load");
  BrowserTestUtils.removeTab(tab);
});

// Behaviours 5 and 8: both together; a stopped load fades at its width, without filling.
add_task(async function both_and_a_stopped_load() {
  await setProgress("both");
  const { id, tab } = await openSlow();
  await waitUntil(() => lineShown() && lineWidth() > 0, "the line shows");
  await waitUntil(() => /^[1-9]\d?%$/.test(segText("loading") ?? ""), "and the percentage");
  const line = progressLine() as HTMLElement;
  const seen = record();
  const width = lineWidth();
  tab.linkedBrowser.stop();
  await waitUntil(() => !tab.hasAttribute("busy"), "the load stops");
  await waitUntil(() => line.hidden, "it fades and goes");
  seen.stop();
  Assert.ok(seen.seen("stopped").length > 0, "the state was stopped");
  Assert.equal(seen.seen("done").length, 0, "never done");
  for (const { width: w } of seen.seen("stopped")) {
    Assert.equal(w, width, "it faded at the width it had, never the whole width");
  }
  Assert.equal(segText("loading"), null, "the percentage goes with the load");
  await finishQuietly(id);
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 8: a load another navigation replaces fades at its width too, and the new load's
// line then starts again from its own estimate, set at once.
add_task(async function a_replaced_load_fades() {
  await setProgress("line");
  const { id, tab } = await openSlow();
  await step(id, 70);
  await waitUntil(() => lineShown() && lineWidth() >= 60, "the first load's line shows");
  const line = progressLine() as HTMLElement;
  const width = lineWidth();
  const seen = record();
  const next = `held-${Date.now()}`;
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, `${SJS}?id=${next}&hold=1`);
  await waitUntil(() => seen.seen("stopped").length > 0, "the replaced load fades");
  for (const { width: w } of seen.seen("stopped")) {
    Assert.equal(w, width, "at the width it had");
  }
  Assert.equal(seen.seen("done").length, 0, "never filled");
  await waitUntil(() => line.hidden, "and goes");
  await step(next, 40);
  await waitUntil(() => lineShown(), "the new load draws its own line");
  Assert.less(lineWidth(), width, "below the old load's width");
  seen.stop();
  await step(next, "finish");
  await finishQuietly(id);
  await waitUntil(() => !tab.hasAttribute("busy"), "the new load ends");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 9: no transition with reduced motion, and no fill at the end.
add_task(async function reduced_motion_has_no_transition() {
  await SpecialPowers.pushPrefEnv({ set: [["ui.prefersReducedMotion", 1]] });
  await setProgress("line");
  const { id, tab } = await openSlow();
  await waitUntil(() => lineShown() && lineWidth() > 0, "the line shows");
  const line = progressLine() as HTMLElement;
  for (const duration of getComputedStyle(line).transitionDuration.split(", ")) {
    Assert.equal(duration, "0s", "no transition");
  }
  const seen = record();
  await step(id, "finish");
  await waitUntil(() => !tab.hasAttribute("busy"), "the load ends");
  await waitUntil(() => line.hidden, "the line goes");
  seen.stop();
  Assert.equal(seen.seen("done").length, 0, "at once, without the done state");
  Assert.equal(seen.seen("stopped").length, 0, "and without a fade");
  BrowserTestUtils.removeTab(tab);
  await SpecialPowers.popPrefEnv();
});

// Behaviour 10: the selected tab's load only; a switch shows the new tab's state at once.
add_task(async function the_selected_tab_only() {
  await setProgress("both");
  const loaded = BrowserTestUtils.addTab(gBrowser, LOADED_PAGE);
  gBrowser.selectedTab = loaded;
  await BrowserTestUtils.browserLoaded(loaded.linkedBrowser);
  await waitUntil(() => segText("loading") === null, "the loaded tab shows no load");
  const { id, tab } = await openSlow({ background: true });
  await step(id, 50);
  await new Promise((r) => setTimeout(r, 400));
  await nextFrames();
  Assert.ok(!lineShown(), "a background load draws no line");
  Assert.equal(segText("loading"), null, "nor a percentage");

  gBrowser.selectedTab = tab;
  await nextFrames(3);
  Assert.ok(lineShown(), "selecting it shows its line at once");
  Assert.greater(lineWidth(), 0, "at the estimate so far");
  Assert.ok(/^[1-9]\d?%$/.test(segText("loading") ?? ""), "and its percentage");

  // From one loading tab to another: the width is set without sliding from the old one.
  const other = await openSlow();
  await step(other.id, 90);
  await waitUntil(() => lineWidth() >= 80, "the other tab's line is wider");
  const line = progressLine() as HTMLElement;
  await waitUntil(() => !line.hasAttribute("instant"), "and settled");
  gBrowser.selectedTab = tab;
  // The bar renders in the first frame after the switch, before this callback.
  await nextFrames(1);
  Assert.ok(line.hasAttribute("instant"), "the switch suppresses the transition");
  Assert.less(lineWidth(), 80, "the selected tab's own width");
  await step(other.id, "finish");
  BrowserTestUtils.removeTab(other.tab);

  gBrowser.selectedTab = loaded;
  await nextFrames(3);
  Assert.ok(!lineShown(), "selecting a loaded tab hides it");
  Assert.equal(segText("loading"), null, "and the percentage");

  await step(id, "finish");
  BrowserTestUtils.removeTab(tab);
  BrowserTestUtils.removeTab(loaded);
});

// Behaviour 11: a fragment navigation shows neither.
add_task(async function same_document_navigation_shows_nothing() {
  await setProgress("both");
  const tab = BrowserTestUtils.addTab(gBrowser, LOADED_PAGE);
  gBrowser.selectedTab = tab;
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  // The page's own load may still draw and fade its line: it ends before the fragment changes.
  await waitUntil(() => !tab.hasAttribute("busy") && !lineShown(), "loaded, its line gone");
  await waitUntil(() => segText("loading") === null, "and the segment");
  const seen = record();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.location.hash = "#further";
  });
  await waitUntil(
    () => tab.linkedBrowser.currentURI.spec.endsWith("#further"),
    "the fragment changed",
  );
  await new Promise((r) => setTimeout(r, 300));
  await nextFrames();
  seen.stop();
  Assert.equal(seen.seen("loading").length + seen.seen("done").length, 0, "no line at any time");
  Assert.equal(segText("loading"), null, "no percentage");
  BrowserTestUtils.removeTab(tab);
});

// Behaviour 1: a saved change applies in the middle of a load.
add_task(async function a_config_change_applies_mid_load() {
  await setProgress("line");
  const { id, tab } = await openSlow();
  await waitUntil(() => lineShown(), "the line shows");
  Assert.equal(segText("loading"), "loading", "with the word");
  await setProgress("percent");
  await waitUntil(() => !lineShown(), "percent: the line goes");
  await waitUntil(() => /^[1-9]\d?%$/.test(segText("loading") ?? ""), "the number shows");
  await setProgress("off");
  await waitUntil(() => segText("loading") === "loading", "off: the word again");
  Assert.ok(!lineShown(), "and no line");
  await setProgress("both");
  await waitUntil(() => lineShown(), "both: the line again");
  await waitUntil(() => /^[1-9]\d?%$/.test(segText("loading") ?? ""), "and the number");
  await step(id, "finish");
  await waitUntil(() => !tab.hasAttribute("busy"), "the load ends");
  BrowserTestUtils.removeTab(tab);
  await IOUtils.remove(configFile, { ignoreAbsent: true });
  await ConfigHost.reload();
});
