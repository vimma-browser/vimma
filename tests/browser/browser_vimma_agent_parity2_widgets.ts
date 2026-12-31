/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity-2.md, delivery 1 (behaviours 1 and 2, decisions 1, 2 and
// 18; security.md M132). An agent's element list gives a widget that takes keys (a list box, a
// menu, a tab list, a radio group, a slider in the tab order or naming its active entry) a line
// of its own, captioned by its accessible label and with no text when its entries are listed,
// and keeps it, findable by a query for its caption, after every key, however the page rewrites
// its entries. The user's own hints are as they were: a list's wrapper gets no label there.

"use strict";

/* global question -- from head.js */
/* global connectAgent, tidyTask -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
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
const { VimmaActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/VimmaActors.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity2_widgets.html`;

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
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of clients.splice(0)) c.close();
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
async function widgetsTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  const c = await connectAgent("widgets-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const first = await c.response(id);
  Assert.ok(first.ok, `vimma_elements runs: ${JSON.stringify(first.error)}`);
  return { tab, c, first };
}

type Line = { label: string; kind: string; text: string; caption?: string; offscreen?: true };

/** A list's element lines, and the labels it gives as in the last list of the site. */
function linesOf(r: { result: { elements: string; repeated?: string[] } }) {
  const lines: Line[] = r.result.elements
    .split("\n")
    .slice(1, -1)
    .filter((l) => l)
    .map((l) => JSON.parse(l))
    .filter((e) => "label" in e);
  return { lines, repeated: r.result.repeated ?? [] };
}

/** The line captioned `caption` of a list. */
const byCaption = (r: { result: { elements: string } }, caption: string) =>
  linesOf(r).lines.find((e) => e.caption === caption);

/** A whole list of the tab, every line given (an agent's list after the first leaves some out). */
const fullList = async (c: Client, tab: MozTabbrowserTab, args: Record<string, unknown> = {}) => {
  const r = await c.call("agent-elements", { tab: idOf(tab), full: true, ...args });
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  return r;
};

addTidyTask(async function listbox_is_listed_with_its_caption() {
  const { c, tab } = await widgetsTab();
  const r = await fullList(c, tab);
  const fruit = byCaption(r, "Fruit");
  Assert.ok(fruit, `the list box in the tab order is listed: ${r.result.elements}`);
  Assert.equal(fruit?.text, "", "with no text: its options are listed, each with its own");
  const texts = linesOf(r).lines.map((e) => e.text);
  Assert.ok(texts.includes("Apple") && texts.includes("Pear"), "its options are still listed");
  Assert.equal(byCaption(r, "Volume")?.text, "5", "a slider, which has no entries, keeps its text");
  Assert.ok(byCaption(r, "Edit"), "a menu that names its active item is listed");
  Assert.ok(byCaption(r, "Views"), "a tab list in the tab order is listed");
  Assert.equal(byCaption(r, "Size")?.text, "", "a radio group too, with no text: its radios have");
  Assert.ok(
    byCaption(r, "Colours"),
    "a list box inside a container that listens for the mouse is listed",
  );
  Assert.ok(
    !byCaption(r, "Not a key target"),
    "a list box neither in the tab order nor naming an active option is not",
  );
  Assert.ok(!byCaption(r, "Hidden"), "a list box that is not rendered is not");
  Assert.ok(!byCaption(r, "Mentions"), "nor one inside an editor: the editor is listed instead");
  Assert.equal(
    byCaption(r, "Outline")?.text,
    "",
    "a widget holding an editor has no text: never what the user typed there",
  );
  Assert.ok(
    !r.result.elements.includes("typed by the user"),
    "the editor's content is nowhere in the list",
  );
  const asked = await fullList(c, tab, { query: "typed by the user" });
  Assert.ok(!byCaption(asked, "Outline"), "nor does a query match the widget by it");
  Assert.equal(linesOf(r).lines.filter((e) => e.caption === "Fruit").length, 1, "each widget once");
});

addTidyTask(async function listbox_stays_listed_after_each_key() {
  const { c, tab } = await widgetsTab();
  const caption = "Transuranium elements:";
  // Far below the screen, a query finds the list box as the off-screen search finds anything
  // focusable.
  const found = await fullList(c, tab, { query: "transuranium" });
  const before = byCaption(found, caption);
  Assert.equal(before?.offscreen, true, `found below the screen: ${found.result.elements}`);
  let label = before?.label as string;
  for (const step of [1, 2, 3]) {
    const p = await c.call("agent-press", { tab: idOf(tab), label, key: "ArrowDown" });
    Assert.ok(p.ok, `key ${step} runs: ${JSON.stringify(p.error)}`);
    // On screen now, after its options were rebuilt and its active option moved.
    const again = await fullList(c, tab, { query: "transuranium" });
    const line = byCaption(again, caption);
    Assert.ok(
      line,
      `after key ${step}, a query for its caption finds it: ${again.result.elements}`,
    );
    Assert.ok(!line?.offscreen, `after key ${step}, on screen`);
    const plain = await fullList(c, tab);
    const listed = byCaption(plain, caption);
    Assert.ok(listed, `after key ${step}, a list without a query has it: ${plain.result.elements}`);
    Assert.equal(listed?.text, "", "with no text, since its options are listed");
    if (step > 1) Assert.equal(listed?.label, label, `after key ${step}, its label is the same`);
    label = listed?.label as string;
  }
  const seen = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    JSON.parse(JSON.stringify(content.wrappedJSObject.seen)),
  );
  Assert.deepEqual(
    seen,
    ["ArrowDown 0", "ArrowDown 1", "ArrowDown 2"],
    "each key reached the list box",
  );
  // A list that leaves out what the last one gave still names it as listed.
  const repeated = await c.call("agent-elements", { tab: idOf(tab) });
  const { lines, repeated: same } = linesOf(repeated);
  Assert.ok(
    lines.some((e) => e.label === label) || same.includes(label),
    "a repeated list still gives its label",
  );
});

addTidyTask(async function user_hints_give_a_list_wrapper_no_label() {
  const { tab } = await widgetsTab();
  const browser = tab.linkedBrowser;
  const box = await SpecialPowers.spawn(browser, [], () => {
    const r = content.document.getElementById("fruit")!.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
  const targets = await VimmaActors.collectHints(browser, "hint.follow");
  const same = (a: number, b: number) => Math.abs(a - b) < 1;
  Assert.ok(targets.length > 0, "the user's hints are collected");
  Assert.ok(
    !targets.some(
      (t) =>
        same(t.rect.x, box.x) &&
        same(t.rect.y, box.y) &&
        same(t.rect.width, box.width) &&
        same(t.rect.height, box.height),
    ),
    "the list box itself has no hint of the user's",
  );
  const agentTargets = await VimmaActors.collectHints(browser, "hint.follow", {
    agent: true,
    elements: true,
  });
  Assert.ok(
    agentTargets.some(
      (t) => same(t.rect.x, box.x) && same(t.rect.y, box.y) && same(t.rect.width, box.width),
    ),
    "while the agent's collection has it",
  );
});
