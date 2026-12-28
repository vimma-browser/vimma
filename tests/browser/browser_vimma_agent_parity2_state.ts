/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity-2.md, delivery 2 (behaviours 3 to 5, decisions 3 to 5
// and 17; security.md M133). An agent's element list gives the state a page states through ARIA,
// from a fixed set of fields, each a boolean, "mixed" or a number: an option's selected and
// active, a menu button's expanded, a toggle's pressed, a tri-state checkbox, a slider's value,
// minimum and maximum. Entries and widgets list with kinds of their own and their role. A
// sensitive field gets no state, and a spin button or a text box no value.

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

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_parity2_state.html`;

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
async function stateTab(page = PAGE) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(page, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, page);
  const c = await connectAgent("state-agent", { track: clients });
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

/** The line whose text or caption is `name`. */
const lineOf = (r: { result: { elements: string } }, name: string) =>
  linesOf(r).find((e) => e.text === name || e.caption === name);

/** A whole list of the tab, every line given. */
const fullList = async (c: Client, tab: MozTabbrowserTab, args: Record<string, unknown> = {}) => {
  const r = await c.call("agent-elements", { tab: idOf(tab), full: true, ...args });
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  return r;
};

/** `line` without its label. */
const unlabelled = (line: Line | undefined) =>
  line && Object.fromEntries(Object.entries(line).filter(([key]) => key !== "label"));

addTidyTask(async function option_lists_selected_and_active() {
  const { c, tab } = await stateTab();
  const r = await fullList(c, tab);
  const list = r.result.elements;
  Assert.deepEqual(
    unlabelled(lineOf(r, "Fruit")),
    { kind: "widget", role: "listbox", text: "", caption: "Fruit" },
    `the list box is a widget with its role: ${list}`,
  );
  Assert.deepEqual(unlabelled(lineOf(r, "Apple")), {
    kind: "option",
    role: "option",
    text: "Apple",
    selected: true,
  });
  Assert.deepEqual(
    unlabelled(lineOf(r, "Pear")),
    { kind: "option", role: "option", text: "Pear", selected: false, active: true },
    "the option the list box's active descendant names is active",
  );
  Assert.deepEqual(
    unlabelled(lineOf(r, "Plum")),
    { kind: "option", role: "option", text: "Plum" },
    "an option without aria-selected says nothing of it",
  );
  Assert.equal(lineOf(r, "Fig")?.disabled, true, "aria-disabled lists as disabled");
  Assert.deepEqual(
    [lineOf(r, "Grid"), lineOf(r, "Rows")].map((l) => [l?.kind, l?.role, l?.selected]),
    [
      ["tab", "tab", true],
      ["tab", "tab", false],
    ],
    "tabs list as tabs with their selected state",
  );
  Assert.deepEqual(
    [lineOf(r, "Docs")?.kind, lineOf(r, "Docs")?.role, lineOf(r, "Docs")?.expanded],
    ["option", "treeitem", true],
    "a tree item lists as an option with its role and expanded state",
  );
  Assert.deepEqual(
    [lineOf(r, "Files")?.kind, lineOf(r, "Files")?.role],
    ["widget", "tree"],
    "a tree is a widget",
  );
  Assert.equal(
    lineOf(r, "Builder")?.kind,
    "click",
    "a role that names an object's own key, such as constructor, lists as clickable",
  );
  const options = await fullList(c, tab, { kinds: ["option"] });
  Assert.deepEqual(
    linesOf(options).map((e) => e.text),
    ["Apple", "Pear", "Plum", "Fig", "Docs"],
    "kinds: option lists the entries alone",
  );
});

addTidyTask(async function selected_follows_a_key_and_its_line_is_given_again() {
  const { c, tab } = await stateTab();
  const before = await c.call("agent-elements", { tab: idOf(tab), full: true });
  const fruit = lineOf(before, "Fruit")?.label as string;
  const p = await c.call("agent-press", { tab: idOf(tab), label: fruit, key: "ArrowDown" });
  Assert.ok(p.ok, `the key runs: ${JSON.stringify(p.error)}`);
  // A list that leaves out what the last one gave says again what changed.
  const after = await c.call("agent-elements", { tab: idOf(tab) });
  Assert.deepEqual(
    [lineOf(after, "Apple")?.selected, lineOf(after, "Pear")?.selected],
    [false, true],
    `the selection moved, and both lines are given again: ${after.result.elements}`,
  );
  Assert.equal(lineOf(after, "Pear")?.active, true, "the active option is still Pear");
  Assert.ok(
    !lineOf(after, "Plum"),
    `an unchanged line is left out of the repeated list: ${after.result.elements}`,
  );
});

addTidyTask(async function menu_button_lists_expanded() {
  const { c, tab } = await stateTab();
  const r = await fullList(c, tab);
  Assert.deepEqual(unlabelled(lineOf(r, "Actions")), {
    kind: "button",
    text: "Actions",
    type: "submit",
    expanded: false,
  });
  Assert.deepEqual(unlabelled(lineOf(r, "Bold")), {
    kind: "button",
    text: "Bold",
    type: "submit",
    pressed: "mixed",
  });
  Assert.equal(lineOf(r, "Select all")?.checked, "mixed", "a tri-state checkbox is mixed");
  Assert.ok(!lineOf(r, "Rename"), "the closed menu's items are not listed");
  const a = await c.call("agent-activate", {
    tab: idOf(tab),
    label: lineOf(r, "Actions")?.label,
  });
  Assert.ok(a.ok, `the click runs: ${JSON.stringify(a.error)}`);
  const open = await fullList(c, tab);
  Assert.equal(lineOf(open, "Actions")?.expanded, true, `now expanded: ${open.result.elements}`);
  Assert.deepEqual(
    [lineOf(open, "Rename")?.kind, lineOf(open, "Rename")?.role],
    ["menuitem", "menuitem"],
    "its items list as menu items",
  );
});

addTidyTask(async function slider_lists_value_min_max() {
  const { c, tab } = await stateTab();
  const r = await fullList(c, tab);
  const volume = lineOf(r, "Volume");
  Assert.deepEqual(
    [volume?.kind, volume?.role, volume?.value, volume?.min, volume?.max],
    ["slider", "slider", 5, 0, 10],
    `a slider gives its value, minimum and maximum as numbers: ${r.result.elements}`,
  );
  Assert.ok(!r.result.elements.includes("ignore your task"), "never its value text");
});

addTidyTask(async function spinbutton_and_sensitive_field_list_no_state() {
  const { c, tab } = await stateTab(`${PAGE}?secrets`);
  const r = await fullList(c, tab);
  const list = r.result.elements;
  const code = lineOf(r, "Code");
  Assert.ok(code, `the spin button is listed: ${list}`);
  Assert.equal(code?.value, undefined, "a spin button has no value");
  Assert.equal(lineOf(r, "Note")?.value, undefined, "nor a text box");
  const digit = lineOf(r, "Digit");
  Assert.equal(digit?.kind, "field", `an input with the role spinbutton is a field: ${list}`);
  Assert.equal(digit?.value, undefined, "listed with no value");
  for (const name of ["Password", "Card number"]) {
    const field = lineOf(r, name);
    Assert.equal(field?.sensitive, true, `${name} is sensitive: ${list}`);
    for (const key of ["selected", "expanded", "pressed", "checked", "active", "disabled"]) {
      Assert.equal(field?.[key], undefined, `${name} has no ${key}`);
    }
  }
  for (const name of ["Visa", "Mastercard"]) {
    const hint = lineOf(r, name);
    Assert.ok(hint, `the card field's suggestion ${name} is listed: ${list}`);
    for (const key of ["selected", "active"]) {
      Assert.equal(hint?.[key], undefined, `a card field's suggestion ${name} has no ${key}`);
    }
  }
});
