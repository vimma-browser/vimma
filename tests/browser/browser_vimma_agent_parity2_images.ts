/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity-2.md, delivery 3 (behaviours 6, 7 and 18, decisions 6, 7
// and 22; security.md M135). A link or a button that shows only images is named in an agent's list
// by its images' alt, accessible label and title, an svg's title among them, each image once in
// document order; it carries `image`, its first image's file name, which a query finds. A listed
// svg shape is named by its own or its group's label and title. The payment check reads the same
// names, so an image-only button that says "Place order" is a payment step.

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
const { payRefusal } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-handoff.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity2_images.html`;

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
async function imagesTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  const c = await connectAgent("images-agent", { track: clients });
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

/** The line with this text, without its label. */
const byText = (r: { result: { elements: string } }, text: string) => {
  const line = linesOf(r).find((e) => e.text === text);
  return (
    line &&
    Object.fromEntries(Object.entries(line).filter(([key]) => key !== "label" && key !== "href"))
  );
};

addTidyTask(async function image_only_link_is_named_by_alt_title_and_svg_title() {
  const { c, tab } = await imagesTab();
  const r = await fullList(c, tab);
  const list = r.result.elements;
  Assert.deepEqual(
    byText(r, "Oat drink"),
    { kind: "link", text: "Oat drink", image: "oat-drink.jpg" },
    `an image's alt names its link, and its file name comes without query and fragment: ${list}`,
  );
  Assert.ok(!list.includes("s3cret"), "the image address's query is never listed");
  Assert.deepEqual(
    byText(r, "Home page"),
    { kind: "link", text: "Home page", image: "logo.png" },
    "an image's own title names its link when its alt is empty",
  );
  Assert.deepEqual(
    byText(r, "Search"),
    { kind: "link", text: "Search" },
    "an inline svg's title names its link; an svg has no file name",
  );
  Assert.deepEqual(
    byText(r, "Rated 4 of 5"),
    { kind: "link", text: "Rated 4 of 5" },
    "an element with the img role is named by its accessible label",
  );
  Assert.deepEqual(
    byText(r, "Front view, Back view"),
    { kind: "link", text: "Front view, Back view", image: "front.jpg" },
    "each image once, in document order; the file name is the first image's",
  );
  Assert.deepEqual(
    byText(r, "Close dialog"),
    { kind: "button", text: "Close dialog", type: "button" },
    "an svg's accessible label names its button",
  );
  Assert.deepEqual(
    byText(r, "Shop"),
    { kind: "link", text: "Shop" },
    "a link with text of its own carries no file name",
  );
  const nameless = linesOf(r).find((e) => e.image === "IMG_0412.jpg");
  Assert.equal(nameless?.text, "", `an image with no name gives its link no text: ${list}`);
  Assert.equal(nameless?.kind, "link", "but its file name");
});

addTidyTask(async function query_finds_a_link_by_its_image_file() {
  const { c, tab } = await imagesTab();
  const r = await c.call("agent-elements", { tab: idOf(tab), query: "img_0412", full: true });
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  const lines = linesOf(r);
  Assert.deepEqual(
    lines.map((l) => [l.kind, l.image]),
    [["link", "IMG_0412.jpg"]],
    `the query finds the link by its image's file name, and nothing else: ${r.result.elements}`,
  );
  const sig = await c.call("agent-elements", { tab: idOf(tab), query: "s3cret", full: true });
  Assert.deepEqual(linesOf(sig), [], "an address's query is no name a query finds");
});

addTidyTask(async function svg_shape_is_named_by_its_own_or_its_group_title_and_label() {
  const { c, tab } = await imagesTab();
  const r = await fullList(c, tab);
  const list = r.result.elements;
  for (const name of ["Q1: 42 sales", "Q2: 57 sales", "Q3: 61 sales", "Q4: 70 sales"]) {
    Assert.equal(
      byText(r, name)?.kind,
      "click",
      `the bar "${name}" is listed by its name: ${list}`,
    );
  }
  Assert.ok(
    !linesOf(r).some((l) => l.text === "Sales by quarter"),
    "a shape takes its nearest group's name, never the whole drawing's",
  );
  const q1 = linesOf(r).find((l) => l.text === "Q1: 42 sales") as Line;
  const click = await c.call("agent-activate", { tab: idOf(tab), label: q1.label });
  Assert.ok(click.ok, `a bar is clicked by its label: ${JSON.stringify(click.error)}`);
  const log = await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    [...content.document.querySelectorAll("#log li")].map((li) => li.textContent),
  );
  Assert.deepEqual(log, ["Q1: 42 sales"], "the click reached that bar");
  const found = await c.call("agent-elements", { tab: idOf(tab), query: "q2 57", full: true });
  Assert.deepEqual(
    linesOf(found).map((l) => l.text),
    ["Q2: 57 sales"],
    "a query finds a bar by its group's title",
  );
});

addTidyTask(async function image_only_pay_button_is_asked_as_a_payment() {
  const { c, tab } = await imagesTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const total = d.createElement("p");
    total.textContent = "Order total: 12,90 €";
    const button = d.createElement("button");
    button.type = "button";
    button.id = "order";
    // An icon button whose only name is its svg's title.
    button.innerHTML =
      '<svg width="20" height="20"><title>Place order</title><rect width="20" height="20"/></svg>';
    button.addEventListener("click", () => (d.title = "ordered"));
    d.body.prepend(total, button);
  });
  const r = await fullList(c, tab);
  const order = linesOf(r).find((l) => l.text === "Place order");
  Assert.ok(order, `the button is listed by its image's name: ${r.result.elements}`);
  const pay = await c.call("agent-activate", { tab: idOf(tab), label: order?.label });
  Assert.equal(
    pay.error?.message,
    payRefusal({ label: order?.label, site: "example.com" }),
    "the click is refused as a payment step, as one with the words as its text is",
  );
  Assert.notEqual(tab.linkedBrowser.contentTitle, "ordered", "and not clicked");
});

// Review of M135: a button named only by its image's file name is read by that name too.
addTidyTask(async function image_file_name_pay_button_is_asked_as_a_payment() {
  const { c, tab } = await imagesTab();
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const d = content.document;
    const button = d.createElement("button");
    button.type = "button";
    button.innerHTML = '<img src="/buttons/pay-now.png" alt="" style="width:20px;height:20px">';
    button.addEventListener("click", () => (d.title = "paid"));
    const total = d.createElement("p");
    total.textContent = "Order total: 12,90 €";
    d.body.prepend(total, button);
  });
  const again = await fullList(c, tab);
  const file = linesOf(again).find((l) => l.image === "pay-now.png");
  Assert.ok(file, `the button lists its image's file name: ${again.result.elements}`);
  const byFile = await c.call("agent-activate", { tab: idOf(tab), label: file?.label });
  Assert.equal(
    byFile.error?.message,
    payRefusal({ label: file?.label, site: "example.com" }),
    "a button whose file name says pay is a payment step",
  );
  Assert.notEqual(tab.linkedBrowser.contentTitle, "paid", "and not clicked");
});
