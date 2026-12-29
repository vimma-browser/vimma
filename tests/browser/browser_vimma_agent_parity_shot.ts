/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 3. `vimma_screenshot` with `label` returns
// an image of that element's box from the agent's current `vimma_elements` list, with a margin,
// cut to the viewport (behaviour 9). It is refused in every case a whole screenshot is
// (mcp-forms F21; security.md M32): a password or payment card value anywhere on screen refuses
// it, though the field is outside the box. A label the page removed, hid or moved since the list
// is refused in the one refusal form (behaviours 2 and 3), before the question and again after.

"use strict";

/* global waitUntil, question, contextOf -- from head.js */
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
const { AgentShot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentShot.sys.mjs",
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

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOT = `${DIR}file_vimma_agent_shot.html`;
const SENSITIVE =
  "a payment or password field on screen has a value; Vimma does not capture it: call " +
  "vimma_read_page to read the page instead";
/** The margin around the box, in the page's CSS pixels (AGENT_SCREENSHOT_CROP). */
const MARGIN = 16;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  AgentDrive._drawMs = null;
  AgentShot._beforeDraw = null;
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

/**
 * A tab in the agent workspace showing the screenshot fixture, its payment frame loaded, with
 * the Go button red, a fixed size and clear of the page's edge, so that its box and the margin
 * around it can be told apart in the image.
 */
async function openAgentTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(SHOT, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, SHOT);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  await waitUntil(
    () =>
      contextOf(tab.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.spec?.endsWith(
        "file_vimma_agent_shot_card.html",
      ),
    "the payment frame loaded",
  );
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("go") as HTMLElement).style.cssText =
      "margin-left: 60px; width: 80px; height: 40px; border: 0; padding: 0; " +
      "background: rgb(255, 0, 0); color: rgb(255, 0, 0)";
  });
  return tab;
}

/** A connection allowed for the session, and the tab's labels by what their elements say. */
async function listed(tab: MozTabbrowserTab, c?: Client) {
  const conn = c ?? (await connectAgent("example-agent", { track: clients }));
  const id = conn.request("agent-elements", { tab: idOf(tab) });
  if (!c) AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await conn.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  // A repeated list leaves out the lines it already sent (agent-speed S4): only element lines.
  for (const line of r.result.elements.split("\n").filter((l: string) => l.startsWith("{"))) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return { c: conn, by };
}

/** `agent-screenshot` on `tab` under the session's grant, its result checked when it ran. */
async function shot(c: Client, tab: MozTabbrowserTab, args: object) {
  const r = await c.response(c.request("agent-screenshot", { tab: idOf(tab), ...args }));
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

/** The Go button's box in the page's CSS pixels. */
const goBox = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const b = (content.document.getElementById("go") as HTMLElement).getBoundingClientRect();
    return { x: b.x, y: b.y, width: b.width, height: b.height };
  });

addTidyTask(async function screenshot_of_label_is_cropped() {
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const go = by.Go;
  Assert.ok(go, "the Go button has a label");
  const box = await goBox(tab);
  const whole = await shot(c, tab, { full: true });
  Assert.ok(whole.ok, `a whole screenshot runs: ${JSON.stringify(whole.error)}`);
  const r = await shot(c, tab, { label: go, full: true });
  Assert.ok(r.ok, `a screenshot of the label runs: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.crop, true, "it says it is of one element");
  Assert.ok(!("labels" in r.result), "and draws no labels");
  const image = await decode(r.result);
  Assert.deepEqual([image.width, image.height], [r.result.width, r.result.height], "its size");
  // The box with the margin on every side, at the device's pixels: far smaller than the page.
  const scale = window.devicePixelRatio;
  const wide = (box.width + 2 * MARGIN) * scale;
  const high = (box.height + 2 * MARGIN) * scale;
  Assert.lessOrEqual(Math.abs(image.width - wide), 2, `the box and margins wide: ${image.width}`);
  Assert.lessOrEqual(Math.abs(image.height - high), 2, `and high: ${image.height}`);
  Assert.less(image.width * image.height * 8, whole.result.width * whole.result.height, "small");
  Assert.ok(
    near(image.at(image.width / 2, image.height / 2), [255, 0, 0]),
    `the button in the middle: ${image.at(image.width / 2, image.height / 2)}`,
  );
  // Left of the button, in the margin: the page's white, which the button does not cover.
  const left = image.at((MARGIN / 2) * scale, image.height / 2);
  Assert.ok(near(left, [255, 255, 255]), `the page in the margin: ${left}`);
  // The default size is the same image: a box this small fits 1,024 pixels.
  const small = await shot(c, tab, { label: go });
  Assert.ok(small.ok && small.result.crop, "without full too");
  Assert.lessOrEqual(Math.abs(small.result.width - wide), 2, "at the same size");
  // A zoomed page: the element is larger on screen, and so is its image.
  tab.linkedBrowser.fullZoom = 2;
  await listed(tab, c);
  const zoomed = await shot(c, tab, { label: go, full: true });
  tab.linkedBrowser.fullZoom = 1;
  Assert.ok(zoomed.ok && zoomed.result.crop, `a zoomed page's element: ${zoomed.error?.message}`);
  const big = await decode(zoomed.result);
  Assert.lessOrEqual(Math.abs(big.width - 2 * wide), 3, `twice as wide zoomed: ${big.width}`);
  Assert.ok(near(big.at(big.width / 2, big.height / 2), [255, 0, 0]), "the button, zoomed");
  await listed(tab, c);
  // agent-browser-parity-2 behaviour 20 (since changed): a label with labels draws the labels of
  // the elements inside it, and a button holds none.
  const both = await shot(c, tab, { label: go, labels: true });
  Assert.ok(both.ok && both.result.crop, `label and labels together: ${both.error?.message}`);
  Assert.equal(both.result.labels, 0, "no element is inside the button");
});

addTidyTask(async function screenshot_of_label_refused_beside_password() {
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  // A card number in the hosted payment frame, on screen but outside the button's box.
  const frame = contextOf(tab.linkedBrowser).children[0];
  await SpecialPowers.spawn(frame, [], () => {
    (content.document.getElementById("hosted") as HTMLInputElement).setUserInput(
      "5555444433331111",
    );
  });
  const r = await shot(c, tab, { label: by.Go });
  Assert.equal(r.error?.code, "failed", "the crop is refused (F21)");
  Assert.equal(r.error?.message, SENSITIVE, "as a whole screenshot is");
  Assert.equal(AgentGate.log[0].outcome, "failed", ":mcp log says it failed");
  await SpecialPowers.spawn(frame, [], () => {
    (content.document.getElementById("hosted") as HTMLInputElement).setUserInput("");
  });
  // A value typed while the image is drawn is not sent either: the check runs again after it.
  AgentShot._beforeDraw = () =>
    SpecialPowers.spawn(frame, [], () => {
      (content.document.getElementById("hosted") as HTMLInputElement).setUserInput(
        "5555444433331111",
      );
    });
  const late = await shot(c, tab, { label: by.Go });
  AgentShot._beforeDraw = null;
  Assert.equal(late.error?.message, SENSITIVE, "a value that appears during the drawing too");
});

addTidyTask(async function screenshot_of_label_refuses_a_label_that_moved() {
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const go = by.Go;
  let r = await shot(c, tab, { label: "kkk" });
  Assert.equal(
    r.error?.message,
    'label "kkk" is not in your last vimma_elements list of this page: call vimma_elements again',
    "a label of no list",
  );
  // The page scrolled since the list: the box the list gave is no longer where the element is.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.scrollTo(0, 40));
  r = await shot(c, tab, { label: go });
  const moved =
    `label "${go}" may have moved (the page scrolled, zoomed or resized after the list, or the ` +
    "list is over 2 minutes old): call vimma_elements again";
  Assert.equal(r.error?.message, moved, "a label of a list from before a scroll");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.scrollTo(0, 0));
  // A list past the time its boxes are trusted.
  AgentDrive._drawMs = 0;
  r = await shot(c, tab, { label: go });
  AgentDrive._drawMs = null;
  Assert.equal(r.error?.message, moved, "a label of an old list");
  // The page zoomed since the list: it reflows without a scroll.
  await listed(tab, c);
  tab.linkedBrowser.fullZoom = 1.5;
  r = await shot(c, tab, { label: go });
  tab.linkedBrowser.fullZoom = 1;
  Assert.equal(r.error?.message, moved, "a label of a list from before a zoom");
  // The page hid the element after the list.
  await listed(tab, c);
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("go") as HTMLElement).style.visibility = "hidden";
  });
  r = await shot(c, tab, { label: go });
  Assert.equal(
    r.error?.message,
    `label "${go}" is hidden (the page hid it after the list): call vimma_elements again`,
    "a hidden element",
  );
  // And removed it.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    content.document.getElementById("go")?.remove();
  });
  r = await shot(c, tab, { label: go });
  Assert.equal(
    r.error?.message,
    `label "${go}" is gone (the page removed it): call vimma_elements again`,
    "a removed element",
  );
});

addTidyTask(async function screenshot_of_label_checks_again_after_the_question() {
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  // Asked once, not under the grant: the page hides the element while the question waits.
  AgentGate.revoke();
  const id = c.request("agent-screenshot", { tab: idOf(tab), label: by.Go });
  const q = await question();
  Assert.equal(q.tool, "vimma_screenshot", "the screenshot is asked");
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    (content.document.getElementById("go") as HTMLElement).style.display = "none";
  });
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.equal(
    r.error?.message,
    `label "${by.Go}" is hidden (the page hid it after the list): call vimma_elements again`,
    "an element hidden while the user was asked is refused",
  );
});
