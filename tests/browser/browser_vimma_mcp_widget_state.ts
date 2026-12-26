/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2618: a `vimma_press` or `vimma_activate` whose only effect is a widget's state (an
// option's aria-selected, a button's aria-expanded or aria-pressed, a switch's aria-checked, a
// slider's aria-valuenow, the focus or the active option) says so in Vimma's fixed words, and
// names the listed element now selected, checked or focused by its label. Told that nothing
// changed, an agent checked every option or pressed again. Never the page's text
// (security.md M26).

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
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_widget_state.html`;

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
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
}

registerCleanupFunction(putBack);

/** add_task, with putBack after the task however it ends. */
const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, putBack));

/** The fixture in an agent tab, a connection granted for the session, and its element list. */
async function widgetsTab() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const tab = gBrowser.addTab(PAGE, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  const c = await connectAgent("state-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  const r = await c.response(id);
  Assert.ok(r.ok, `vimma_elements runs: ${JSON.stringify(r.error)}`);
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.caption || e.name] = e.label;
  }
  return { tab, c, by };
}

/** A step's result, checked against the protocol, with only what this file compares. */
async function step(
  c: Client,
  tab: MozTabbrowserTab,
  command: "agent-press" | "agent-activate",
  label: string | undefined,
  key?: string,
) {
  Assert.ok(label, "the list has the element");
  const r = await c.call(command, { tab: idOf(tab), label, ...(key ? { key } : {}) });
  Assert.ok(r.ok, `${command} ${key ?? ""} runs: ${JSON.stringify(r.error)}`);
  Assert.deepEqual(validateMessage(r, { command }).errors, [], `a valid ${command} result`);
  Assert.equal(r.result.navigated, false, "no page loaded");
  const { changed, on, focused } = r.result;
  return { changed, on, focused };
}

addTidyTask(async function a_key_that_changes_only_state_says_which() {
  const { tab, c, by } = await widgetsTab();

  // APG list box: the arrow moves aria-selected and aria-activedescendant, and no text changes.
  // The options are listed, not the box: a key to one reaches the box around it, so the step's
  // widget is watched as well as the element.
  Assert.deepEqual(
    await step(c, tab, "agent-press", by.Apple, "ArrowDown"),
    { changed: ["selected", "focus"], on: [by.Pear], focused: by.Pear },
    "the list box's selected and active option moved to Pear",
  );
  Assert.deepEqual(
    await step(c, tab, "agent-press", by.Pear, "ArrowDown"),
    { changed: ["selected", "focus"], on: [by.Plum], focused: by.Plum },
    "and on to Plum",
  );

  // APG tabs with a roving tabindex: the selection and the focus move together.
  Assert.deepEqual(
    await step(c, tab, "agent-press", by.Day, "ArrowRight"),
    { changed: ["selected", "focus"], on: [by.Week], focused: by.Week },
    "the tab list selected and focused Week",
  );

  Assert.deepEqual(
    await step(c, tab, "agent-press", by["Wi-Fi"], "Space"),
    { changed: ["element", "checked"], on: [by["Wi-Fi"]], focused: undefined },
    "the switch turned on",
  );
  Assert.deepEqual(
    await step(c, tab, "agent-press", by.Volume, "ArrowRight"),
    { changed: ["value"], on: undefined, focused: undefined },
    "the slider stepped, with no text of its own",
  );
});

addTidyTask(async function a_click_that_changes_only_state_says_which() {
  const { tab, c, by } = await widgetsTab();
  Assert.deepEqual(
    await step(c, tab, "agent-activate", by.More),
    { changed: ["expanded"], on: undefined, focused: undefined },
    "the disclosure button expanded",
  );
  Assert.deepEqual(
    await step(c, tab, "agent-activate", by.Bold),
    { changed: ["pressed"], on: [by.Bold], focused: undefined },
    "the toggle button is pressed",
  );
  // Turned off, nothing is newly on.
  Assert.deepEqual(
    await step(c, tab, "agent-activate", by.Bold),
    { changed: ["pressed"], on: undefined, focused: undefined },
    "the toggle button is no longer pressed",
  );
  Assert.deepEqual(
    await step(c, tab, "agent-activate", by.Nothing),
    { changed: [], on: undefined, focused: undefined },
    "a button that does nothing still says nothing changed",
  );
});
