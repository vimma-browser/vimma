/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity-2.md, delivery 5 (behaviours 12 to 15 and 19 to 21,
// decisions 11 to 14 and 23 to 26; security.md M135). `vimma_elements` with the kind region also
// lists the figures, tables and images on screen, each named by its caption; a graphic inside a
// listed element that holds no other listed element is not one, a graphic inside a listed widget
// whose entries are listed is. `vimma_screenshot` with a region's label is a crop of its box under
// every refusal of a screenshot, clipped to the screen and saying so; with labels too, it draws the
// labels of the listed elements inside it. The action tools refuse a region's label. A nameless
// element's line carries its box on screen, `at`.

"use strict";

/* global question, waitUntil -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentDrive } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDrive.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { regionRefusal } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-act.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity2_regions.html`;
const SENSITIVE =
  "a payment or password field on screen has a value; Vimma does not capture it: call " +
  "vimma_read_page to read the page instead";
/** The margin around a crop, in CSS pixels (AGENT_SCREENSHOT_CROP). */
const MARGIN = 16;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of clients.splice(0)) c.close();
  AgentDrive._drawMs = null;
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** A tab in the agent workspace with the fixture, and a connection granted for the session. */
async function regionsTab(search = "") {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const url = `${PAGE}${search}`;
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  const c = await connectAgent("regions-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const first = await c.response(id);
  Assert.ok(first.ok, `vimma_elements runs: ${JSON.stringify(first.error)}`);
  return { tab, c };
}

type Line = Record<string, unknown> & { label: string; kind: string; text: string };

/** A list's element lines. */
const linesOf = (r: { result: { elements: string } }): Line[] =>
  r.result.elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e);

/** A whole list of the tab, every line given. */
const fullList = async (c: Client, tab: MozTabbrowserTab, args: Record<string, unknown> = {}) => {
  const r = await c.call("agent-elements", { tab: idOf(tab), full: true, ...args });
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  return r;
};

/** `agent-screenshot` on `tab` under the session's grant, its result checked when it ran. */
async function shot(c: Client, tab: MozTabbrowserTab, args: object) {
  const r = await c.call("agent-screenshot", { tab: idOf(tab), ...args });
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-screenshot" });
    Assert.deepEqual(v.errors, [], "a valid agent-screenshot result");
  }
  return r;
}

/** The image of a result, to read pixels from. */
async function decode(result: { data: string; mimeType: string }) {
  const bitmap = await createImageBitmap(
    new Blob([Uint8Array.fromBase64(result.data)], { type: result.mimeType }),
  );
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  ctx.drawImage(bitmap, 0, 0);
  return {
    width: bitmap.width,
    height: bitmap.height,
    at: (x: number, y: number) => [
      ...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3),
    ],
  };
}

/** Whether two colours are within `d` of each other in every channel. */
const near = (a: number[], b: number[], d = 24) => a.every((v, i) => Math.abs(v - b[i]) <= d);

/** An element's box in the page's CSS pixels. */
const boxOf = (tab: MozTabbrowserTab, selector: string) =>
  SpecialPowers.spawn(tab.linkedBrowser, [selector], (s: string) => {
    const b = (content.document.querySelector(s) as Element).getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });

addTidyTask(async function regions_are_listed_only_on_request() {
  const { c, tab } = await regionsTab();
  const plain = await fullList(c, tab);
  Assert.ok(
    !linesOf(plain).some((l) => l.kind === "region"),
    `a list without region in kinds holds none: ${plain.result.elements}`,
  );
  const r = await fullList(c, tab, { kinds: ["region"] });
  const lines = linesOf(r);
  Assert.ok(
    lines.every((l) => l.kind === "region"),
    `only regions with kinds region: ${r.result.elements}`,
  );
  const texts = lines.map((l) => l.text);
  Assert.ok(texts.includes("Sales by month"), `a figure, by its figcaption: ${texts}`);
  Assert.ok(texts.includes("Opening hours"), `a table, by its caption: ${texts}`);
  Assert.ok(!texts.includes("Bars"), "a graphic inside a figure is not listed apart");
  Assert.ok(!texts.includes("Home"), "an image inside a listed link is not a region");
  Assert.ok(!texts.includes("Small"), "an image under 48 by 48 is not a region");
  const nameless = lines.filter((l) => l.text === "");
  Assert.equal(
    nameless.length,
    2,
    `the board's drawing and the swatches' drawing, a graphic inside a listed widget whose ` +
      `entries are listed: ${r.result.elements}`,
  );
  for (const l of nameless) {
    Assert.ok(String(l.caption).startsWith("svg"), `described by its element: ${l.caption}`);
    Assert.equal((l.at as number[]).length, 4, "with its box");
  }
  // A query finds a region only when kinds holds region.
  const q = await fullList(c, tab, { kinds: ["region"], query: "sales" });
  Assert.deepEqual(
    linesOf(q).map((l) => l.text),
    ["Sales by month"],
    "a query of a region's caption",
  );
  const noKinds = await fullList(c, tab, { query: "opening hours" });
  Assert.ok(!linesOf(noKinds).some((l) => l.kind === "region"), "and none without region in kinds");
});

addTidyTask(async function nameless_element_carries_its_box() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab);
  const keys = linesOf(r).filter((l) => String(l.caption ?? "").startsWith("rect "));
  Assert.equal(keys.length, 64, `each key of the board is listed: ${r.result.elements}`);
  const first = await boxOf(tab, "#keys rect");
  const key = keys.find((l) => String(l.caption).startsWith("rect 1 of 64"));
  Assert.deepEqual(
    key?.at,
    [first.x, first.y, first.width, first.height].map(Math.round),
    "the first key's box on screen, in whole CSS pixels",
  );
  const go = linesOf(r).find((l) => l.text === "Go");
  Assert.ok(go && !("at" in go), "a named element carries no box");
});

addTidyTask(async function screenshot_of_a_region_is_cropped() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region"], query: "sales" });
  const [sales] = linesOf(r);
  const box = await boxOf(tab, "#sales");
  const s = await shot(c, tab, { label: sales.label, full: true });
  Assert.ok(s.ok, `a region's image is taken: ${JSON.stringify(s.error)}`);
  Assert.equal(s.result.crop, true, "of the region");
  Assert.ok(!("clipped" in s.result), "a region on screen is whole");
  const image = await decode(s.result);
  const scale = window.devicePixelRatio;
  // The margin, cut at the page's edge: nothing beyond the screen is drawn.
  const left = Math.min(box.x, MARGIN);
  const top = Math.min(box.y, MARGIN);
  Assert.lessOrEqual(
    Math.abs(image.width - (left + box.width + MARGIN) * scale),
    2,
    `the figure and its margin wide: ${image.width}`,
  );
  // A bar of the chart, in the figure.
  const bar = image.at((left + 30) * scale, (top + 140) * scale);
  Assert.ok(near(bar, [255, 0, 0]), `the chart's bar is in it: ${bar}`);
  // vimma_inspect and vimma_keys with label take a region's label.
  const inspected = await c.call("agent-inspect", { tab: idOf(tab), label: sales.label });
  Assert.ok(inspected.ok, `vimma_inspect takes it: ${JSON.stringify(inspected.error)}`);
  const keys = await c.call("agent-keys", { tab: idOf(tab), label: sales.label });
  Assert.ok(keys.ok, `vimma_keys takes it: ${JSON.stringify(keys.error)}`);
});

addTidyTask(async function table_region_holds_its_caption() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region"], query: "opening hours" });
  const [hours] = linesOf(r);
  const table = await boxOf(tab, "#hours");
  const caption = await boxOf(tab, "#hours caption");
  const s = await shot(c, tab, { label: hours.label, full: true });
  Assert.ok(s.ok, `a table's image is taken: ${JSON.stringify(s.error)}`);
  const top = Math.min(table.y, caption.y);
  const bottom = Math.max(table.y + table.height, caption.y + caption.height);
  const scale = window.devicePixelRatio;
  // A caption Gecko draws outside the table's own box is in the image: its words name it.
  Assert.lessOrEqual(
    Math.abs(s.result.height - (bottom - top + 2 * MARGIN) * scale),
    2,
    `the table, its caption and the margins high: ${s.result.height}, ${JSON.stringify(caption)}`,
  );
});

addTidyTask(async function labelled_crop_draws_the_labels_inside() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region", "click", "button"] });
  const lines = linesOf(r);
  const board = lines.find((l) => l.kind === "region" && String(l.caption).startsWith("svg 1"));
  Assert.ok(board, `the board's drawing is a region: ${r.result.elements}`);
  const s = await shot(c, tab, { label: board!.label, labels: true, full: true });
  Assert.ok(s.ok, `a labelled crop is taken: ${JSON.stringify(s.error)}`);
  Assert.equal(s.result.crop, true, "of the region");
  Assert.equal(s.result.labels, 64, "the labels of the 64 keys inside it, and of nothing else");
  const image = await decode(s.result);
  const scale = window.devicePixelRatio;
  // The first key's label, at its top left corner, in the hint colour.
  const svg = await boxOf(tab, "#keys");
  const key = await boxOf(tab, "#keys rect");
  const x = (key.x - svg.x + MARGIN + 3) * scale;
  const y = (key.y - svg.y + MARGIN + 3) * scale;
  Assert.ok(
    !near(image.at(x, y), [0, 0, 255]),
    `a label covers the key's corner: ${image.at(x, y)}`,
  );
  // A stale list refuses the crop, labels and all: no scroll since the list, 120 s.
  AgentDrive._drawMs = 0;
  const old = await shot(c, tab, { label: board!.label, labels: true });
  AgentDrive._drawMs = null;
  Assert.equal(
    old.error?.message,
    `label "${board!.label}" may have moved (the page scrolled, zoomed or resized after the ` +
      "list, or the list is over 2 minutes old): call vimma_elements again",
    "an old list",
  );
});

addTidyTask(async function region_crop_is_refused_beside_a_password() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region"], query: "sales" });
  const [sales] = linesOf(r);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("pw") as HTMLInputElement).setUserInput("hunter2");
  });
  const s = await shot(c, tab, { label: sales.label });
  Assert.equal(s.error?.code, "failed", "the crop is refused (F21)");
  Assert.equal(s.error?.message, SENSITIVE, "as a whole screenshot is");
  const labelled = await shot(c, tab, { label: sales.label, labels: true });
  Assert.equal(labelled.error?.message, SENSITIVE, "with labels too");
});

addTidyTask(async function tall_region_is_clipped_and_says_so() {
  const { c, tab } = await regionsTab("?tall");
  const r = await fullList(c, tab, { kinds: ["region"], query: "long chart" });
  const [tall] = linesOf(r);
  Assert.ok(tall, `the tall region is listed: ${r.result.elements}`);
  const s = await shot(c, tab, { label: tall.label, full: true });
  Assert.ok(s.ok, `its image is taken: ${JSON.stringify(s.error)}`);
  Assert.equal(s.result.clipped, true, "it says the image is only the part on screen");
  const viewport = await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.innerHeight);
  Assert.lessOrEqual(
    s.result.height,
    Math.ceil(viewport * window.devicePixelRatio) + 1,
    "no taller than the screen",
  );
});

// Behaviour 21, decision 25: a picture that is itself a listed control holding listed controls
// is listed twice, once as the control, which acts, and once as a region, which does not.
addTidyTask(async function listed_container_is_also_a_region_apart() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region", "click"], query: "map" });
  const lines = linesOf(r).filter((l) => l.text === "Map" || l.caption === "Map");
  const control = lines.find((l) => l.kind !== "region");
  const picture = lines.find((l) => l.kind === "region");
  Assert.ok(control && picture, `the map as a control and as a region: ${r.result.elements}`);
  Assert.notEqual(control!.label, picture!.label, "two labels");
  const refused = await c.call("agent-activate", { tab: idOf(tab), label: picture!.label });
  Assert.equal(refused.error?.message, regionRefusal(picture!.label), "the region does not act");
  const clicked = await c.call("agent-activate", { tab: idOf(tab), label: control!.label });
  Assert.ok(clicked.ok, `the control acts: ${JSON.stringify(clicked.error)}`);
  const done = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    content.document.getElementById("map")!.getAttribute("data-clicked"),
  );
  Assert.equal(done, "1", "the click reached the map");
  const follow = await c.call("agent-keys", { tab: idOf(tab), keys: `f${picture!.label}` });
  const [step] = follow.result.steps;
  Assert.equal(step.ok, false, "f does not follow a region's label");
  Assert.ok(
    String(step.note).startsWith(`label "${picture!.label}" is a region, not a link`),
    `in the refused follow's words: ${step.note}`,
  );
});

addTidyTask(async function activate_refuses_a_region() {
  const { c, tab } = await regionsTab();
  const r = await fullList(c, tab, { kinds: ["region"], query: "sales" });
  const [sales] = linesOf(r);
  const label = sales.label;
  for (const [command, args] of [
    ["agent-activate", { label }],
    ["agent-hover", { label }],
    ["agent-press", { label, key: "Enter" }],
    ["agent-fill", { fields: [{ label, value: "x" }] }],
  ] as [string, object][]) {
    const refused = await c.call(command, { tab: idOf(tab), ...args });
    Assert.equal(refused.error?.code, "failed", `${command} refuses a region`);
    Assert.equal(refused.error?.message, regionRefusal(label), `${command}: in the one form`);
  }
});
