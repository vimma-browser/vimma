/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 16 (P19); docs/security/12-agents-mcp.md
// M106. `vimma_screenshot` with `save_as` writes the image as a PNG to the agent download folder
// in place of returning it. The screenshot is asked, granted and refused as any screenshot is;
// the file runs under a grant and is asked each time without one (agent-one-question row 26), as
// a vimma_save file is, and written as one: a
// base name of Vimma's rules, never a path, mode 0600, never over a file that is there, listed as
// an agent download. The agent gets one line with the name used and nothing of the image.

"use strict";

/* global waitUntil, question, contextOf -- from head.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentShot } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentShot.sys.mjs",
);
const { AgentDownloads } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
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
const { questionLine, isCheckpoint, requestView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { formatBytes } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-downloads.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOT = `${DIR}file_vimma_agent_shot.html`;
const SENSITIVE =
  "a payment or password field on screen has a value; Vimma does not capture it: call " +
  "vimma_read_page to read the page instead";
/** A PNG file's first eight bytes. */
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

/** The agent download folder of this file, in home: never in /tmp (M12). */
let quarantine = "";

add_setup(async () => {
  quarantine = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-shot-save",
  );
  // Nothing scans: a missing clamscan is no scan, as without ClamAV set up.
  AgentDownloads._clamForTests = {
    paths: [PathUtils.join(quarantine, "no-clamscan")],
    trusted: true,
  };
  registerCleanupFunction(async () => {
    AgentDownloads._clamForTests = null;
    McpHost.configure(null);
    const list = await Downloads.getList(Downloads.ALL);
    for (const d of await list.getAll()) await list.remove(d);
    // Each save is in history too, which would outlast this file in later tests' lists.
    await PlacesUtils.history.clear();
    await IOUtils.remove(quarantine, { recursive: true, ignoreAbsent: true });
  });
});

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
  for (const c of clients.splice(0)) c.close();
  AgentShot._saveMax = null;
  AgentShot._beforeDraw = null;
  AgentGate.revoke();
  if (ww().model.active !== mainId()) ww().switchTo({ id: mainId() });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  for (const p of await IOUtils.getChildren(quarantine)) await IOUtils.remove(p);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** The agent download folder's files, sorted. */
async function filesIn() {
  return (await IOUtils.getChildren(quarantine)).map((p) => PathUtils.filename(p)).sort();
}

/** MCP on, with this file's agent download folder, and a tab of the agent workspace on SHOT. */
async function openAgentTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  McpHost.configure({
    workspace: "agent",
    askTimeout: 50,
    grantMinutes: 0,
    grantMaxMinutes: 480,
    maxReadChars: 200000,
    notify: false,
    downloadDir: quarantine,
    downloadMaxMb: 200,
    clamavMaxAgeDays: 7,
    openPerMinute: 15,
    loadPerMinute: 60,
    saveMaxChars: 500000,
  });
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
  return tab;
}

/** A connection allowed for the session, and the tab's labels by what their elements say. */
async function granted(tab: MozTabbrowserTab) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").filter((l: string) => l.startsWith("{"))) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return { c, by };
}

const lineText = (q: AskedQuestion) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p: { text: string }) => p.text)
    .join("");

/** The PNG at `path`: its first bytes and its size in pixels. */
async function pngAt(path: string) {
  const bytes = await IOUtils.read(path);
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
  return { magic: [...bytes.slice(0, 8)], width: bitmap.width, height: bitmap.height, bytes };
}

addTidyTask(async function save_as_asks_nothing_under_a_grant() {
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  const notices: string[] = [];
  const heard = (e?: { kind?: string; text?: string }) => {
    if (e?.kind === "notice" && e.text) notices.push(e.text);
  };
  AgentGate.addListener(heard);
  registerCleanupFunction(() => AgentGate.removeListener(heard));
  // docs/specs/agent-one-question.md row 26: the screenshot and its file run under the grant.
  const r = await c.response(c.request("agent-screenshot", { tab: idOf(tab), save_as: "bug.png" }));
  Assert.ok(r.ok, `saved: ${JSON.stringify(r.error)}`);
  Assert.equal(AgentGate.waiting.length, 0, "nothing is asked");
  Assert.deepEqual(
    validateMessage(r, { command: "agent-screenshot" }).errors,
    [],
    "a valid agent-screenshot result",
  );
  Assert.ok(!("data" in (r.result ?? {})), "the agent gets no image");
  Assert.ok(!("mimeType" in (r.result ?? {})), "nor its type");
  const { shown } = await AgentDownloads.saveFolder();
  const path = PathUtils.join(quarantine, "bug.png");
  const png = await pngAt(path);
  Assert.equal(
    r.result?.saved,
    `saved bug.png (${png.width} x ${png.height} pixels, ${formatBytes(png.bytes.length)}) ` +
      `to ${shown}`,
    "one line with the name used",
  );
  Assert.deepEqual(png.magic, PNG_MAGIC, "the file is a PNG");
  Assert.deepEqual([png.width, png.height], [r.result?.width, r.result?.height], "of its size");
  Assert.equal((await IOUtils.stat(path)).permissions & 0o777, 0o600, "mode 0600");
  Assert.deepEqual(await filesIn(), ["bug.png"], "no part file is left");
  const list = await Downloads.getList(Downloads.PUBLIC);
  const listed = (await list.getAll()).find((d) => d.target.path === path);
  Assert.ok(listed && AgentDownloads.isAgentDownload(listed), "listed with the agent mark");
  const row = AgentGate.log.find((e) => e.tool === "vimma_save");
  Assert.equal(row?.outcome, "grant", "its :mcp log row says it ran under the grant");
  AgentGate.removeListener(heard);
  Assert.ok(
    notices.some((t) => t.startsWith('saved "bug.png" to ')),
    `the notice says where it is: ${notices.join(" | ")}`,
  );
  // A second one is not asked either, and takes the next free name.
  const again = await c.response(
    c.request("agent-screenshot", { tab: idOf(tab), save_as: "bug.png" }),
  );
  Assert.ok(again.ok, `saved again: ${JSON.stringify(again.error)}`);
  Assert.stringContains(String(again.result?.saved), "saved bug (1).png (");
  Assert.equal(AgentGate.waiting.length, 0, "nothing is asked");
  Assert.deepEqual(await filesIn(), ["bug (1).png", "bug.png"], "both are in the folder");
});

addTidyTask(async function save_as_asks_each_time_without_a_grant() {
  const tab = await openAgentTab();
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-screenshot", { tab: idOf(tab), save_as: "bug.png" });
  // The screenshot is asked as any call without a grant; then the file, as a checkpoint.
  const shot = await question();
  Assert.equal(shot.tool, "vimma_screenshot", "the screenshot is asked first");
  AgentGate.answer(shot.id, { kind: "once" });
  const q = (await waitUntil(
    () => AgentGate.waiting.find((w) => w.tool === "vimma_save"),
    "the save is asked",
  )) as AskedQuestion;
  Assert.ok(isCheckpoint(q), "as a checkpoint");
  Assert.deepEqual(await filesIn(), [], "nothing is written before the yes");
  const { shown } = await AgentDownloads.saveFolder();
  const w = q.what as { size: number; width: number; height: number };
  Assert.equal(
    lineText(q),
    `▲ example-agent wants to save a screenshot: example.com → "bug.png" image/png (.png) ` +
      `${formatBytes(w.size)}, ${w.width} x ${w.height} pixels, to ${shown}`,
    "the question names the site, the file, its size and the folder",
  );
  Assert.equal(requestView(q), null, ":mcp request has no text to show");
  // `a` is no answer to a save: it never makes a grant.
  AgentGate.answer(q.id, { kind: "grant", minutes: null });
  await TestUtils.waitForTick();
  Assert.equal(AgentGate.waiting.length, 1, "`a` is no answer to a save");
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.ok(r.ok, `saved: ${JSON.stringify(r.error)}`);
  const png = await pngAt(PathUtils.join(quarantine, "bug.png"));
  Assert.deepEqual([png.width, png.height], [w.width, w.height], "of the size asked about");
  Assert.equal(png.bytes.length, w.size, "and the bytes asked about");
  Assert.deepEqual(AgentGate.grants(), [], "no grant was made");
  // A second one is asked again, and a no writes nothing.
  const again = c.request("agent-screenshot", { tab: idOf(tab), save_as: "bug.png" });
  AgentGate.answer((await question()).id, { kind: "once" });
  const q2 = (await waitUntil(
    () => AgentGate.waiting.find((x) => x.tool === "vimma_save"),
    "asked again",
  )) as AskedQuestion;
  Assert.stringContains(lineText(q2), '"bug (1).png"', "under the next free name");
  AgentGate.answer(q2.id, { kind: "deny" });
  const r2 = await c.response(again);
  Assert.equal(r2.error?.code, "failed");
  Assert.equal(
    r2.error?.message,
    "the user declined to save the screenshot: save it again only if they ask you to",
  );
  Assert.deepEqual(await filesIn(), ["bug.png"], "a no writes nothing");
});

addTidyTask(async function save_as_stays_in_the_agent_download_folder() {
  const tab = await openAgentTab();
  const { c, by } = await granted(tab);
  // A name that is a path, hidden or of another type never reaches the browser's handler.
  for (const save_as of ["../bug.png", "/tmp/bug.png", ".bug.png", "bug.sh", "a/b.png"]) {
    const r = await c.response(c.request("agent-screenshot", { tab: idOf(tab), save_as }));
    Assert.equal(r.error?.code, "invalid-args", `${save_as} is refused`);
    Assert.equal(AgentGate.waiting.length, 0, `${save_as}: nothing is asked`);
  }
  Assert.deepEqual(await filesIn(), [], "nothing is written");
  // A file already there is never written over: the save takes the next free name.
  const mine = PathUtils.join(quarantine, "bug.png");
  await IOUtils.writeUTF8(mine, "the user's own file");
  // With a label: the element's image is what is saved.
  const r = await c.response(
    c.request("agent-screenshot", { tab: idOf(tab), label: by.Go, save_as: "bug.png" }),
  );
  Assert.ok(r.ok, `saved: ${JSON.stringify(r.error)}`);
  Assert.equal(r.result?.crop, true, "of the element");
  Assert.stringContains(String(r.result?.saved), "saved bug (1).png (");
  Assert.equal(await IOUtils.readUTF8(mine), "the user's own file", "the file there is as it was");
  const png = await pngAt(PathUtils.join(quarantine, "bug (1).png"));
  Assert.deepEqual(png.magic, PNG_MAGIC, "a PNG");
  Assert.deepEqual([png.width, png.height], [r.result?.width, r.result?.height], "the crop's size");
  Assert.deepEqual(await filesIn(), ["bug (1).png", "bug.png"], "only in the folder, by name");
});

addTidyTask(async function save_as_is_refused_as_a_screenshot_is() {
  const tab = await openAgentTab();
  const { c } = await granted(tab);
  // A card number on screen: nothing is drawn, so nothing is asked or written.
  const frame = contextOf(tab.linkedBrowser).children[0];
  await SpecialPowers.spawn(frame, [], () => {
    (content.document.getElementById("hosted") as HTMLInputElement).setUserInput(
      "5555444433331111",
    );
  });
  const r = await c.response(
    c.request("agent-screenshot", { tab: idOf(tab), save_as: "card.png" }),
  );
  Assert.equal(r.error?.message, SENSITIVE, "refused as a screenshot is (F21)");
  Assert.equal(AgentGate.waiting.length, 0, "the save is not asked");
  Assert.deepEqual(await filesIn(), [], "nothing is written");
  await SpecialPowers.spawn(frame, [], () => {
    (content.document.getElementById("hosted") as HTMLInputElement).setUserInput("");
  });
  // A PNG over the bound is refused before the question too.
  AgentShot._saveMax = 10;
  const big = await c.response(
    c.request("agent-screenshot", { tab: idOf(tab), save_as: "big.png" }),
  );
  Assert.equal(
    big.error?.message,
    "the PNG file would be over 16 MiB: call vimma_screenshot with label for one element of " +
      "the page",
  );
  Assert.equal(AgentGate.waiting.length, 0, "not asked");
  Assert.deepEqual(await filesIn(), [], "nothing is written");
});
