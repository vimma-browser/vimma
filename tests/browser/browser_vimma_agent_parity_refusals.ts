/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-browser-parity.md, delivery 1. `vimma_activate`, `vimma_hover` and
// `vimma_fill` refuse an element the page hid after `vimma_elements` listed it, whether it was
// hidden before the call or between the question and the click, and touch nothing in its place
// (behaviour 4). A refused label reads the same from every tool and says what the page did
// (behaviours 2 and 3), and a value a select does not have is refused with its options
// (behaviour 5).

"use strict";

/* global waitUntil, question -- from head.js */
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
const PAGE = `${DIR}file_vimma_agent_parity.html`;
const OTHER = `${DIR}file_vimma_agent_page.html`;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);
const idOf = (tab: MozTabbrowserTab) => String(tab.linkedBrowser.browserId);
const ww = () => WindowWorkspaces.get(window) as LiveWorkspaces;
const mainId = () =>
  ww().model.workspaces.find((w: WorkspaceState) => w.name === "main")?.id as string;

async function mcp(on: boolean) {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, on);
  await VimmaControl.settled();
}

/** The connections the running task opened. */
const clients: Client[] = [];

/** What a task leaves when it ends, passed or not (tidyTask): this file's state at its start. */
async function putBack() {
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

/** A tab in the agent workspace, loaded with `url`, hidden while the window shows `main`. */
async function openAgentTab(url = PAGE) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  await waitUntil(() => tab.hidden, "the agent tab is hidden in its workspace");
  return tab;
}

/**
 * A connection and the tab's elements by what they say, after the first call's question was
 * answered with a grant for the session when `grant`, else once.
 */
async function listed(tab: MozTabbrowserTab, grant = true) {
  const c = await connectAgent("example-agent", { track: clients });
  const id = c.request("agent-elements", { tab: idOf(tab) });
  AgentGate.answer(
    (await question()).id,
    grant ? { kind: "grant", minutes: null } : { kind: "once" },
  );
  const r = await c.response(id);
  Assert.ok(r.ok, "vimma_elements runs");
  const by: Record<string, string> = {};
  for (const line of r.result.elements.split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return { c, by };
}

/** Each way a page hides an element, by the element's id. */
const HIDE: Record<string, string> = {
  frame: "a hidden frame",
  gone: "display: none",
  invisible: "visibility: hidden",
  inner: "a hidden ancestor",
  squash: "an empty box",
  name: "display: none",
};

/** Hides the element `id` as HIDE says. */
const hide = (tab: MozTabbrowserTab, id: string) =>
  SpecialPowers.spawn(tab.linkedBrowser, [id], (which: string) => {
    const doc = content.document;
    const el = doc.getElementById(which) as HTMLElement;
    if (which === "frame") el.style.visibility = "hidden";
    else if (which === "invisible") el.style.visibility = "hidden";
    else if (which === "inner") (doc.getElementById("box") as HTMLElement).style.display = "none";
    else if (which === "squash") {
      el.style.cssText =
        "display: inline-block; width: 0; height: 0; min-width: 0; min-height: 0; padding: 0; " +
        "border: 0; overflow: hidden; font-size: 0";
    } else el.style.display = "none";
  });

/** What the page saw: each click, hover and input, as `type id`. */
const seen = (tab: MozTabbrowserTab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    JSON.parse(JSON.stringify(content.wrappedJSObject.seen)),
  );

const hidden = (label: string) =>
  `label "${label}" is hidden (the page hid it after the list): call vimma_elements again`;

addTidyTask(async function activate_refuses_hidden_element() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const ids: Record<string, string> = {
    gone: "Display none",
    invisible: "Visibility hidden",
    inner: "Inside a hidden box",
    squash: "Empty box",
  };
  for (const [id, text] of Object.entries(ids)) {
    Assert.ok(by[text], `${text} is listed`);
    await hide(tab, id);
    const r = await c.call("agent-activate", { tab: idOf(tab), label: by[text] });
    Assert.equal(r.error?.message, hidden(by[text]), `hidden by ${HIDE[id]}: refused`);
  }
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
  // A shown element of the same list still clicks, and so does one drawn by its child alone
  // (`display: contents`), which the list offers.
  let r = await c.call("agent-activate", { tab: idOf(tab), label: by["Stays shown"] });
  Assert.ok(r.ok, `a shown element is clicked: ${r.error?.message}`);
  await waitUntil(async () => (await seen(tab)).includes("click stays"), "it was clicked");
  Assert.ok(by["Contents link"], "the display: contents link is listed");
  r = await c.call("agent-activate", { tab: idOf(tab), label: by["Contents link"] });
  Assert.ok(r.ok, `a display: contents link is clicked: ${r.error?.message}`);
});

addTidyTask(async function activate_refuses_element_in_a_hidden_frame() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  Assert.ok(by["Framed button"], "the framed button is listed");
  await hide(tab, "frame");
  const r = await c.call("agent-activate", { tab: idOf(tab), label: by["Framed button"] });
  Assert.equal(r.error?.message, hidden(by["Framed button"]), "refused: its frame is hidden");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
});

addTidyTask(async function activate_refuses_element_hidden_while_asked() {
  // Behaviour 4: "when the call runs", so also after the user answered the question.
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab, false);
  const id = c.request("agent-activate", { tab: idOf(tab), label: by["Display none"] });
  const q = await question();
  await hide(tab, "gone");
  AgentGate.answer(q.id, { kind: "once" });
  const r = await c.response(id);
  Assert.equal(r.error?.message, hidden(by["Display none"]), "refused after the question");
  Assert.deepEqual(await seen(tab), [], "nothing was clicked");
});

addTidyTask(async function hover_refuses_hidden_element() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  await hide(tab, "invisible");
  const r = await c.call("agent-hover", { tab: idOf(tab), label: by["Visibility hidden"] });
  Assert.equal(r.error?.message, hidden(by["Visibility hidden"]), "refused");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await seen(tab), [], "nothing was hovered");
});

addTidyTask(async function fill_refuses_hidden_field() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  await hide(tab, "name");
  const r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [
      { label: by.City, value: "Oslo" },
      { label: by.Name, value: "Ada" },
    ],
  });
  Assert.equal(r.error?.message, hidden(by.Name), "refused, the whole call with it");
  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.deepEqual(await seen(tab), [], "nothing was filled");
});

addTidyTask(async function select_refusal_lists_its_options() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  let r = await c.call("agent-fill", {
    tab: idOf(tab),
    fields: [{ label: by.Country, value: "Norway" }],
  });
  // The options are the page's words: inside the untrusted-content delimiters.
  const wrapped = (text: string) => `<untrusted-web-content>\n${text}\n</untrusted-web-content>`;
  Assert.equal(
    r.error?.message,
    `select "${by.Country}" has no option with the value or text "Norway"; it has these ` +
      `options\n${wrapped('"se" (Sweden), "fi" (Finland)')}\neach as "value" (text): fill one of ` +
      "them by its value or text",
    "its options, without the disabled one",
  );
  r = await c.call("agent-fill", { tab: idOf(tab), fields: [{ label: by.Many, value: "v99" }] });
  const options = Array.from({ length: 20 }, (_, i) => `"v${i + 1}" (Option ${i + 1})`);
  Assert.equal(
    r.error?.message,
    `select "${by.Many}" has no option with the value or text "v99"; it has these options` +
      `\n${wrapped(options.join(", "))}\neach as "value" (text), and 5 more not shown: fill one ` +
      "of them by its value or text",
    "at most 20 options, then how many more",
  );
  Assert.deepEqual(await seen(tab), [], "nothing was filled");
});

addTidyTask(async function label_refusals_read_one_way() {
  await mcp(true);
  const tab = await openAgentTab();
  const { c, by } = await listed(tab);
  const next = "call vimma_elements again";
  // Any element tool's reply: only its error is read.
  let r: { error?: { message?: string } } = await c.call("agent-activate", {
    tab: idOf(tab),
    label: "kkk",
  });
  Assert.equal(
    r.error?.message,
    `label "kkk" is not in your last vimma_elements list of this page: ${next}`,
    "a label of no list",
  );
  await SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    (content.document.getElementById("stays") as HTMLElement).remove(),
  );
  for (const command of ["agent-activate", "agent-hover"]) {
    r = await c.call(command, { tab: idOf(tab), label: by["Stays shown"] });
    Assert.equal(
      r.error?.message,
      `label "${by["Stays shown"]}" is gone (the page removed it): ${next}`,
      `${command}: a removed element`,
    );
  }
  const loaded = BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, OTHER);
  BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, OTHER);
  await loaded;
  for (const [command, args] of [
    ["agent-activate", { label: by["Empty box"] }],
    ["agent-hover", { label: by["Empty box"] }],
    ["agent-fill", { fields: [{ label: by.City, value: "Oslo" }] }],
  ] as [string, object][]) {
    r = await c.call(command, { tab: idOf(tab), ...args });
    const label = command === "agent-fill" ? by.City : by["Empty box"];
    Assert.equal(
      r.error?.message,
      `label "${label}" is of an earlier page (a new page loaded): ${next}`,
      `${command}: a label of the page before`,
    );
  }
});
