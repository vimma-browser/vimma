/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/mcp-forms.md, sub-PR 4: `vimma_screenshot` (`agent-screenshot`) returns an
// image of an agent tab's viewport, taken in the background without selecting or showing the tab
// (F18; security.md M25), as a PNG, or a JPEG when the PNG does not fit the reply line (F19), with
// the labels of the connection's current `vimma_elements` list drawn on it when asked (F20). It is
// refused while a password or payment card field on screen, in any frame, has a value, and at
// most 12 are taken a connection a minute (F21; security.md M32). It is refused too while a frame
// of an extension is in the page, drawn or hidden (docs/specs/keyboard-logins.md, behaviour 15
// and decision 21; security.md M92).

/* global contextOf -- from head.js */

"use strict";

/* global Client -- from head_vimma_control.js */
/* global FRAME_PAGE, installFrameAddon -- from head_vimma_extension_frames.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_extension_frames.js",
  this,
);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentShot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentShot.sys.mjs",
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
const { MAX_LINE_LENGTH, validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOT = `${DIR}file_vimma_agent_shot.html`;
const NOTICE_ID = "vimma-notice";
const ASK_TIMEOUT = "vimma.mcp.askTimeoutMs";
const SENSITIVE = "a payment or password field on screen has a value; Vimma does not capture it";
const UNCHECKED = "Vimma could not check every frame of this page for payment fields";
const EXTENSION_FRAME =
  "an extension has a frame of its own on this page, such as a password manager's menu; " +
  "Vimma takes no screenshot of the page while it is there";
const LOGINS_PREF = "vimma.feature.keyboard_logins";

registerCleanupFunction(async () => {
  AgentDrive._drawMs = null;
  AgentShot._beforeDraw = null;
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  await VimmaControl.settled();
  ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
});

const agent = () => /** @type {ContainedWorkspace} */ (WorkspaceStore.agent);
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const activeName = () =>
  ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.id === ww().model.active)?.name;
const mainId = () =>
  /** @type {string} */ (
    ww().model.workspaces.find((/** @type {WorkspaceState} */ w) => w.name === "main")?.id
  );
const noticeText = () => document.getElementById(NOTICE_ID)?.textContent ?? "";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);

/** @param {boolean} on */
async function mcp(on) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = SHOT) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await until(() => tab.hidden, "the agent tab is hidden in its workspace");
  if (url.startsWith(SHOT)) {
    await until(
      () =>
        contextOf(tab.linkedBrowser).children[0]?.currentWindowGlobal?.documentURI?.spec?.endsWith(
          "file_vimma_agent_shot_card.html",
        ),
      "the payment frame loaded",
    );
  }
  return tab;
}

/** An agent connection, after its agent-hello. */
async function agentClient(name = "example-agent") {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name } });
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/**
 * `agent-screenshot` on `tab`, answered with `answer` (null: not asked, a grant runs it).
 * @param {Client} c @param {MozTabbrowserTab} tab @param {object} [args] @param {GateAnswer | null} [answer]
 */
async function screenshot(c, tab, args = {}, answer = { kind: "once" }) {
  const id = c.request("agent-screenshot", { tab: idOf(tab), ...args });
  if (answer) {
    const q = await question();
    Assert.equal(q.tool, "vimma_screenshot", "agent-screenshot asks as vimma_screenshot");
    AgentGate.answer(q.id, answer);
  }
  const r = await c.response(id);
  if (r.ok) {
    const v = validateMessage(r, { command: "agent-screenshot" });
    Assert.deepEqual(v.errors, [], "a valid agent-screenshot result");
  }
  return r;
}

/** `agent-elements` on `tab`, answered once. @param {Client} c @param {MozTabbrowserTab} tab */
async function elements(c, tab) {
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "once" });
  return c.response(id);
}

/**
 * The image of a result, to read pixels from.
 * @param {{ data: string, mimeType: string }} result
 */
async function decode(result) {
  const bytes = Uint8Array.fromBase64(result.data);
  const bitmap = await createImageBitmap(new Blob([bytes], { type: result.mimeType }));
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  // A fresh canvas: getContext("2d") is null only after another context type.
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext("2d"));
  ctx.drawImage(bitmap, 0, 0);
  return {
    width: bitmap.width,
    height: bitmap.height,
    /** @param {number} x @param {number} y */
    at: (x, y) => [...ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3)],
  };
}

/** A CSS colour as [r, g, b]. @param {string} css */
function rgb(css) {
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (
    new OffscreenCanvas(1, 1).getContext("2d")
  );
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)];
}

/** Whether two colours are within `d` of each other in every channel. */
const near = (/** @type {number[]} */ a, /** @type {number[]} */ b, d = 3) =>
  a.every((v, i) => Math.abs(v - b[i]) <= d);

/**
 * Sets a field of the page, or of its payment frame, as the user's typing would, and scrolls the
 * page to it or back to the top.
 * @param {MozTabbrowserTab} tab @param {string} id @param {string} value @param {{ frame?: boolean, scroll?: boolean }} [o]
 */
async function typeInto(tab, id, value, { frame = false, scroll = true } = {}) {
  // A loaded tab's browser has its context.
  const top = /** @type {CanonicalBrowsingContext} */ (tab.linkedBrowser.browsingContext);
  const bc = frame ? top.children[0] : top;
  await SpecialPowers.spawn(bc, [id, value], (fid, v) => {
    const el = /** @type {HTMLInputElement} */ (content.document.getElementById(fid));
    el.setUserInput(v);
  });
  if (!frame) {
    await SpecialPowers.spawn(tab.linkedBrowser, [id, scroll], (fid, s) => {
      if (s)
        /** @type {HTMLElement} */ (content.document.getElementById(fid)).scrollIntoView({
          block: "center",
        });
      else content.scrollTo(0, 0);
    });
  }
}

add_task(async function test_screenshot_of_a_background_tab_shows_its_page() {
  await mcp(true);
  const tab = await openAgentTab();
  // The page changes after its load, while it is in the background: the image must show it now.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    /** @type {HTMLElement} */ (content.document.getElementById("band")).style.background =
      "rgb(255, 0, 0)";
  });
  const before = { workspace: activeName(), selected: gBrowser.selectedTab };
  const c = await agentClient();
  const r = await screenshot(c, tab, { full: true });
  Assert.ok(r.ok, `vimma_screenshot runs: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.url, SHOT, "the page");
  Assert.equal(r.result.title, "Screenshot agent fixture", "its title");
  Assert.equal(r.result.mimeType, "image/png", "a PNG");
  Assert.ok(!("labels" in r.result), "no labels unless asked");
  const image = await decode(r.result);
  Assert.deepEqual([image.width, image.height], [r.result.width, r.result.height], "its size");
  const { width, height } = tab.linkedBrowser.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio, 1280 / width);
  Assert.ok(image.width <= 1280, "at most 1,280 pixels wide");
  // drawSnapshot truncates the scaled size to whole pixels (CrossProcessPaint.cpp, surfaceSize),
  // and the scaled box need not be whole: with the toolbar hidden, the default, a 747 px high
  // page at 1280/1366 is 699.97 px and draws 699. The image is the viewport to its last pixel.
  Assert.less(Math.abs(image.width - width * scale), 1, "the whole viewport's width");
  Assert.less(Math.abs(image.height - height * scale), 1, "and height");
  Assert.deepEqual(image.at(10, 10), [255, 0, 0], "shows the page as it is now (F18)");
  Assert.deepEqual(image.at(10, 125 * scale + 40), [255, 255, 255], "below the band, the page");
  Assert.deepEqual(
    { workspace: activeName(), selected: gBrowser.selectedTab },
    before,
    "the window kept its workspace and tab (M25)",
  );
  Assert.ok(tab.hidden, "the agent tab stayed hidden");
  Assert.ok(!tab.linkedBrowser.docShellIsActive, "and inactive");
  // A zoomed page is captured as it shows: the same viewport, its contents larger.
  tab.linkedBrowser.fullZoom = 2;
  const zoomed = await screenshot(c, tab, { full: true });
  tab.linkedBrowser.fullZoom = 1;
  const big = await decode(zoomed.result);
  // The zoomed viewport is a whole number of the page's CSS pixels: a pixel more at most.
  Assert.ok(
    Math.abs(big.width - image.width) <= 1 && Math.abs(big.height - image.height) <= 1,
    `the same size zoomed: ${big.width}x${big.height}`,
  );
  Assert.deepEqual(big.at(10, 200 * scale), [255, 0, 0], "with the band twice as high");
  Assert.deepEqual(image.at(10, 200 * scale), [255, 255, 255], "where unzoomed is the page");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

// Issue #584: by default the image is at most 1,024 pixels wide, and the smaller of a PNG and a
// JPEG: a flat page stays a PNG, a busy one becomes a JPEG of far fewer bytes than the full
// image; labels are drawn on it all the same, scaled to it.
add_task(async function test_screenshot_is_smaller_unless_asked_full() {
  await mcp(true);
  const tab = await openAgentTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    /** @type {HTMLElement} */ (content.document.getElementById("band")).style.background =
      "rgb(255, 0, 0)";
  });
  const c = await agentClient();
  const small = await screenshot(c, tab);
  Assert.ok(small.ok, `the default screenshot runs: ${JSON.stringify(small.error)}`);
  const { width, height } = tab.linkedBrowser.getBoundingClientRect();
  const scale = Math.min(window.devicePixelRatio, 1024 / width);
  const image = await decode(small.result);
  Assert.deepEqual([image.width, image.height], [small.result.width, small.result.height]);
  Assert.ok(image.width <= 1024, `at most 1,024 pixels wide: ${image.width}`);
  // drawSnapshot rounds a scaled size to whole pixels: one pixel either way.
  Assert.ok(Math.abs(image.width - width * scale) < 1, `the viewport's width: ${image.width}`);
  Assert.ok(Math.abs(image.height - height * scale) < 1, `and height: ${image.height}`);
  Assert.ok(near(image.at(10, 10), [255, 0, 0], 24), `the page: ${image.at(10, 10)}`);
  const full = await screenshot(c, tab, { full: true });
  Assert.equal(full.result.mimeType, "image/png", "full: a PNG");
  Assert.ok(full.result.width > small.result.width, "wider");
  info(
    `flat page: default ${small.result.data.length} B of base64, full ${full.result.data.length} B`,
  );
  Assert.equal(small.result.mimeType, "image/png", "a flat page is smaller as a PNG");
  Assert.ok(small.result.data.length < full.result.data.length, "and smaller than the full one");
  const noisy = await openAgentTab(`${SHOT}?noise=4`);
  const busy = await screenshot(c, noisy);
  const busyFull = await screenshot(c, noisy, { full: true });
  info(`busy page: default ${busy.result.data.length} B, full ${busyFull.result.data.length} B`);
  Assert.equal(busy.result.mimeType, "image/jpeg", "a busy page is smaller as a JPEG");
  Assert.ok(busy.result.data.length < busyFull.result.data.length, "and smaller than the full");
  BrowserTestUtils.removeTab(noisy);
  // Labels are drawn on the default image too, at their elements' corners scaled to it.
  const go = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const b = /** @type {HTMLElement} */ (
      content.document.getElementById("go")
    ).getBoundingClientRect();
    return { x: b.x, y: b.y };
  });
  Assert.ok((await elements(c, tab)).ok, "vimma_elements lists the page");
  const r = await screenshot(c, tab, { labels: true });
  Assert.ok((r.result.labels ?? 0) > 0, "labels are drawn");
  const labelled = await decode(r.result);
  const style = getComputedStyle(document.documentElement);
  const hint = rgb(style.getPropertyValue("--vimma-hint-bg").trim() || "#ff4fb8");
  // In the label's left padding, halfway down: its colour, clear of the letters and corners.
  const at = labelled.at(go.x * scale + 1, go.y * scale + 7 * scale);
  Assert.ok(near(at, hint, 24), `the button's label at its scaled corner: ${at} vs ${hint}`);
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_screenshot_fits_the_reply_line() {
  await mcp(true);
  const c = await agentClient();
  // Coarse noise: too much for a PNG within the reply, not for a JPEG.
  const tab = await openAgentTab(`${SHOT}?noise=4`);
  let r = await screenshot(c, tab, { full: true });
  Assert.ok(r.ok, `a noisy page is captured: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result.mimeType, "image/jpeg", "as a JPEG (F19)");
  Assert.ok(r.result.data.length <= 700 * 1024, "whose base64 fits 700 KiB");
  Assert.ok(r.bytes <= MAX_LINE_LENGTH, "in one reply line");
  const image = await decode(r.result);
  Assert.equal(image.width, r.result.width, "a whole image");
  // An image that fits no encoding is refused, with nothing sent. The real limit takes a
  // screen larger than the test window's, so the test lowers it.
  AgentShot._base64Max = 64 * 1024;
  r = await screenshot(c, tab, { full: true });
  AgentShot._base64Max = null;
  Assert.equal(r.error?.code, "failed", "a screenshot too large for the reply is refused");
  Assert.equal(r.error?.message, "the screenshot is too large", "and says so");
  Assert.equal(AgentGate.log[0].outcome, "failed", ":mcp log says it failed");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_screenshot_draws_labels() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  // Without a current element list nothing is drawn, and the result says so (F20).
  let r = await screenshot(c, tab, { labels: true, full: true });
  Assert.ok(r.ok, "a screenshot with labels runs");
  Assert.deepEqual([r.result.labels, r.result.stale], [0, true], "no list: stale, none drawn");
  const go = await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const b = /** @type {HTMLElement} */ (
      content.document.getElementById("go")
    ).getBoundingClientRect();
    return { x: b.x, y: b.y };
  });
  const plain = await decode(r.result);
  const listed = await elements(c, tab);
  Assert.ok(listed.ok, "vimma_elements lists the page");
  const count = listed.result.elements
    .split("\n")
    .filter((/** @type {string} */ l) => l.includes('"label"')).length;
  r = await screenshot(c, tab, { labels: true, full: true });
  Assert.ok(r.ok, "and the screenshot runs");
  Assert.equal(r.result.labels, count, "every listed label on screen is drawn");
  Assert.ok(!("stale" in r.result), "from a current list");
  const labelled = await decode(r.result);
  const scale = r.result.width / tab.linkedBrowser.getBoundingClientRect().width;
  const style = getComputedStyle(document.documentElement);
  const hint = rgb(style.getPropertyValue("--vimma-hint-bg").trim() || "#ff4fb8");
  const corner = /** @type {[number, number]} */ ([go.x * scale + 2, go.y * scale + 2]);
  Assert.ok(
    near(labelled.at(...corner), hint),
    `the button's label in the hint colour at its corner: ${labelled.at(...corner)} vs ${hint}`,
  );
  Assert.ok(!near(plain.at(...corner), hint), "where the page alone draws no hint colour");
  // Without labels asked, the same page has none.
  r = await screenshot(c, tab, { full: true });
  Assert.ok(!near((await decode(r.result)).at(...corner), hint), "no labels unless asked");
  // A list older than the draw limit may have moved under a page's own updates: stale (F20).
  AgentDrive._drawMs = 0;
  r = await screenshot(c, tab, { labels: true, full: true });
  AgentDrive._drawMs = null;
  Assert.deepEqual([r.result.labels, r.result.stale], [0, true], "an old list: stale");
  // Once the page scrolled, the list's places are wrong: nothing is drawn, and it is stale.
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => content.scrollTo(0, 40));
  r = await screenshot(c, tab, { labels: true });
  Assert.deepEqual([r.result.labels, r.result.stale], [0, true], "a scrolled page: stale");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_screenshot_refused_while_a_sensitive_value_is_on_screen() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  // A card form without autocomplete attributes, found by form autofill's heuristics.
  await typeInto(tab, "cardno", "4111111111111111");
  let r = await screenshot(c, tab);
  Assert.equal(r.error?.code, "failed", "a card number on screen is refused (F21)");
  Assert.equal(r.error?.message, SENSITIVE, "and says why");
  Assert.equal(AgentGate.log[0].outcome, "failed", ":mcp log says it failed");
  // The same value scrolled out of the viewport is not captured, so the screenshot runs.
  await typeInto(tab, "cardno", "4111111111111111", { scroll: false });
  r = await screenshot(c, tab);
  Assert.ok(r.ok, `with the field off screen it runs: ${JSON.stringify(r.error)}`);
  // An empty card field on screen is fine; a password with a value is not.
  await typeInto(tab, "cardno", "");
  r = await screenshot(c, tab);
  Assert.ok(r.ok, "an empty card field on screen is captured");
  await typeInto(tab, "pw", "hunter2-secret");
  r = await screenshot(c, tab);
  Assert.equal(r.error?.message, SENSITIVE, "a password with a value on screen is refused");
  await typeInto(tab, "pw", "", { scroll: false });
  // A hosted payment frame of another site is checked in its own process.
  await typeInto(tab, "hosted", "5555444433331111", { frame: true });
  r = await screenshot(c, tab);
  Assert.equal(r.error?.message, SENSITIVE, "a card number in a frame of another site too");
  await typeInto(tab, "hosted", "", { frame: true });
  r = await screenshot(c, tab);
  Assert.ok(r.ok, "and once it is empty, the page is captured");
  // A card number a number field cannot parse shows, though its value is empty.
  await typeInto(tab, "ccnum", "4111 1111 1111 1111");
  r = await screenshot(c, tab);
  Assert.equal(r.error?.message, SENSITIVE, "a number field showing a card number is refused");
  await typeInto(tab, "ccnum", "", { scroll: false });
  // A value typed into the viewport while the image is drawn is not sent (the check runs again).
  AgentShot._beforeDraw = () => typeInto(tab, "cardno", "4111111111111111");
  r = await screenshot(c, tab);
  AgentShot._beforeDraw = null;
  Assert.equal(r.error?.message, SENSITIVE, "a value that appears during the drawing too");
  await typeInto(tab, "cardno", "", { scroll: false });
  // The page scrolled during the drawing: what was checked is not what was drawn.
  AgentShot._beforeDraw = () =>
    SpecialPowers.spawn(tab.linkedBrowser, [], () => content.scrollTo(0, 30));
  r = await screenshot(c, tab);
  AgentShot._beforeDraw = null;
  Assert.equal(r.error?.message, "the page scrolled while the screenshot was taken; try again");
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_screenshot_and_the_agents_own_steps_exclude_each_other() {
  await mcp(true);
  const tab = await openAgentTab();
  const c = await agentClient();
  // A grant, so the calls below run unasked; it covers keys too (mcp-grants G1).
  /** @type {ControlReply<"agent-screenshot" | "agent-keys">} */
  let r = await screenshot(c, tab, {}, { kind: "grant", minutes: 5 });
  Assert.ok(r.ok, "a screenshot grant");
  Assert.ok((await c.call("agent-keys", { tab: idOf(tab), keys: "gg" })).ok, "keys run under it");
  // While a screenshot is taken, the agent's keys on that tab are refused: it could scroll a
  // filled card field into view between the checks and back (F21).
  // Set by the hook below, which the type checker does not follow.
  let during = /** @type {ControlResponse | null} */ (null);
  AgentShot._beforeDraw = async () => {
    during = await c.call("agent-keys", { tab: idOf(tab), keys: "G" });
  };
  r = await screenshot(c, tab, {}, null);
  AgentShot._beforeDraw = null;
  Assert.ok(r.ok, "the screenshot runs");
  Assert.equal(during?.error?.reason, "in-use", "keys during it are denied as in-use");
  // While the agent's keys run on the tab, a screenshot of it is refused.
  // Set by the hook below, which the type checker does not follow.
  let shot = /** @type {ControlResponse | null} */ (null);
  AgentDrive._onStep = async () => {
    AgentDrive._onStep = null;
    shot = await c.call("agent-screenshot", { tab: idOf(tab) });
  };
  r = await c.call("agent-keys", { tab: idOf(tab), keys: "j" });
  AgentDrive._onStep = null;
  Assert.ok(r.ok, "the keys run");
  Assert.equal(shot?.error?.code, "failed", "a screenshot meanwhile is refused");
  Assert.equal(
    shot?.error?.message,
    "the agent is acting on this tab; try again when that call is done",
  );
  c.close();
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

add_task(async function test_screenshot_only_of_agent_tabs() {
  await mcp(true);
  const c = await agentClient();
  // A tab of the user's own workspace is unknown to the agent (M2), and nothing is asked.
  const mine = await BrowserTestUtils.openNewForegroundTab(gBrowser, SHOT);
  const r = await c.call("agent-screenshot", { tab: idOf(mine) });
  Assert.equal(r.error?.code, "invalid-args", "the user's tab is refused");
  Assert.equal(AgentGate.waiting.length, 0, "unasked");
  BrowserTestUtils.removeTab(mine);
  // A tab the user moved into the agent workspace may show a page that is not on the web, such
  // as a privileged about: page: never captured.
  const about = gBrowser.addTab("about:robots", {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(about.linkedBrowser, false, "about:robots");
  await until(() => about.hidden, "the agent tab is hidden in its workspace");
  let x = await c.call("agent-screenshot", { tab: idOf(about) });
  Assert.equal(AgentGate.waiting.length, 0, "before anything is asked");
  Assert.equal(x.error?.code, "failed", "an about: page is refused");
  Assert.equal(x.error?.message, "screenshots are taken only of http and https pages");
  BrowserTestUtils.removeTab(about);
  // A frame Vimma cannot check refuses, and says so.
  const framed = await openAgentTab(`${SHOT}?dataframe`);
  x = await screenshot(c, framed);
  Assert.equal(x.error?.message, UNCHECKED, "a page with a data: frame is refused");
  BrowserTestUtils.removeTab(framed);
  c.close();
  await mcp(false);
});

add_task(async function test_screenshot_under_a_grant_notice_log_and_rate() {
  await mcp(true);
  Services.prefs.setIntPref(ASK_TIMEOUT, 200);
  const tab = await openAgentTab();
  const c = await agentClient("claude-code");
  let r = await screenshot(c, tab, {}, { kind: "grant", minutes: 12 });
  Assert.ok(r.ok, "a grants vimma_screenshot");
  r = await screenshot(c, tab, {}, null);
  Assert.ok(r.ok, "the next screenshot runs unasked");
  await until(
    () => noticeText().startsWith('claude-code took a screenshot of "Screenshot agent fixture"'),
    "with a notice naming the page",
  );
  Assert.equal(AgentGate.log[0].tool, "vimma_screenshot", "and a row in :mcp log (M23)");
  Assert.equal(AgentGate.log[0].outcome, "grant", "that ran under the grant");
  // The grant covers the other tools too (mcp-grants G1).
  Assert.ok((await c.call("agent-elements", { tab: idOf(tab) })).ok, "a list runs under it");
  Assert.equal(AgentGate.log[0].outcome, "grant", "as a row run under the grant");
  // 12 a minute, counted when asked (F21): 2 so far.
  let busy = null;
  for (let i = 0; i < 11 && !busy; i++) {
    const x = await c.call("agent-screenshot", { tab: idOf(tab) });
    if (!x.ok) busy = { i, x };
  }
  Assert.equal(busy?.i, 10, "the 13th screenshot in a minute is refused");
  Assert.equal(busy?.x.error?.reason, "busy", "as busy");
  Assert.equal(AgentGate.log[0].outcome, "busy", "and logged");
  c.close();
  Services.prefs.clearUserPref(ASK_TIMEOUT);
  BrowserTestUtils.removeTab(tab);
  await mcp(false);
});

/**
 * The fixture add-on's menu frame anywhere in `tab`'s page, once its own document is in.
 * @param {MozTabbrowserTab} tab
 */
async function menuFrame(tab) {
  /** @type {CanonicalBrowsingContext | undefined} */
  let frame;
  await until(() => {
    const top = /** @type {CanonicalBrowsingContext | null} */ (tab.linkedBrowser.browsingContext);
    frame = /** @type {CanonicalBrowsingContext[]} */ (
      top?.getAllBrowsingContextsInSubtree() ?? []
    ).find((bc) => bc.currentWindowGlobal?.documentURI?.spec.endsWith("/menu.html"));
    return !!frame;
  }, "the add-on's frame is in the page");
  return /** @type {CanonicalBrowsingContext} */ (frame);
}

add_task(async function test_screenshot_refused_while_an_extension_frame_is_in_the_page() {
  // The refusal does not depend on the keyboard-logins feature.
  await SpecialPowers.pushPrefEnv({ set: [[LOGINS_PREF, false]] });
  await mcp(true);
  const c = await agentClient();
  // The fixture page without the add-on is captured.
  let tab = await openAgentTab(FRAME_PAGE);
  let r = await screenshot(c, tab);
  Assert.ok(r.ok, `the page alone is captured: ${JSON.stringify(r.error)}`);
  BrowserTestUtils.removeTab(tab);
  /** @type {[string, Parameters<typeof installFrameAddon>[0], string][]} */
  const cases = [
    ["drawn in a closed shadow root", {}, FRAME_PAGE],
    ["hidden", { style: "width: 300px; height: 120px; visibility: hidden" }, FRAME_PAGE],
    ["inserted with display: none", { style: "display: none" }, FRAME_PAGE],
    ["at opacity 0", { style: "width: 300px; height: 120px; opacity: 0" }, FRAME_PAGE],
    [
      "in a frame of another site",
      { matches: "https://example.org/*file_vimma_agent_shot_card.html*", allFrames: true },
      SHOT,
    ],
  ];
  for (const [what, options, url] of cases) {
    const ext = await installFrameAddon(options);
    tab = await openAgentTab(url);
    await menuFrame(tab);
    r = await screenshot(c, tab);
    Assert.equal(r.error?.code, "failed", `${what}: refused`);
    Assert.equal(r.error?.message, EXTENSION_FRAME, `${what}: with its own notice`);
    Assert.equal(AgentGate.log[0].outcome, "failed", `${what}: :mcp log says it failed`);
    BrowserTestUtils.removeTab(tab);
    await ext.unload();
  }
  // With the feature on, the same.
  await SpecialPowers.pushPrefEnv({ set: [[LOGINS_PREF, true]] });
  const ext = await installFrameAddon();
  tab = await openAgentTab(FRAME_PAGE);
  await menuFrame(tab);
  r = await screenshot(c, tab);
  Assert.equal(r.error?.message, EXTENSION_FRAME, "with the feature on too");
  BrowserTestUtils.removeTab(tab);
  await ext.unload();
  await SpecialPowers.popPrefEnv();
  c.close();
  await mcp(false);
  await SpecialPowers.popPrefEnv();
});

add_task(
  async function test_screenshot_refused_when_an_extension_frame_arrives_during_the_drawing() {
    await mcp(true);
    const c = await agentClient();
    const ext = await installFrameAddon({ when: "vimma-test-draw-menu" });
    const tab = await openAgentTab(FRAME_PAGE);
    let r = await screenshot(c, tab);
    Assert.ok(r.ok, `before the add-on draws its frame, the page is captured: ${r.error?.message}`);
    // The frame arrives after the first look, while the screenshot is under way, and before the
    // drawing itself: the image would show it, and only the look after the drawing can catch it.
    AgentShot._beforeDraw = async () => {
      await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
        content.document.dispatchEvent(new content.Event("vimma-test-draw-menu"));
      });
      await menuFrame(tab);
    };
    r = await screenshot(c, tab);
    AgentShot._beforeDraw = null;
    Assert.equal(r.error?.code, "failed", "the image is discarded");
    Assert.equal(r.error?.message, EXTENSION_FRAME, "with the extension frame's notice");
    BrowserTestUtils.removeTab(tab);
    await ext.unload();
    c.close();
    await mcp(false);
  },
);

add_task(async function test_screenshot_of_a_sandboxed_extension_frame_is_refused() {
  await mcp(true);
  const c = await agentClient();
  const ext = await installFrameAddon({ sandbox: true });
  const tab = await openAgentTab(FRAME_PAGE);
  const frame = await menuFrame(tab);
  // A sandboxed document of an extension has a null principal with no add-on policy: it is not
  // known as the extension's, and is refused as a frame Vimma cannot check (mcp-forms F21).
  const principal = frame.currentWindowGlobal?.documentPrincipal;
  Assert.ok(principal?.isNullPrincipal, "the sandboxed menu has a null principal");
  Assert.ok(!principal?.addonPolicy, "with no add-on policy");
  const r = await screenshot(c, tab);
  Assert.equal(r.error?.code, "failed", "refused");
  Assert.equal(r.error?.message, UNCHECKED, "as a frame Vimma cannot check");
  BrowserTestUtils.removeTab(tab);
  await ext.unload();
  c.close();
  await mcp(false);
});
