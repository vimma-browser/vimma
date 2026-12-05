/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-typed-sends.md (security.md M97). A click that sends no form and follows
// no link, after the agent typed text or personal details into the page, asks as such a form
// does, also under a grant: the question shows what was typed, `a` allows that button on that
// site for the rest of the grant, and a yes starts the page's typed fields anew. A search field
// and a small quantity stay unasked, as they are in a form; so does a click with nothing typed.

"use strict";

/* global Client, tidyTask -- from head_vimma_control.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentTabOwners, builtinHello, forgetAgentConnection, runAgentCommand } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { noteUserText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-sites.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_script_send.html`;

/** @template T @param {T | null | undefined} value @returns {T} */
function found(value) {
  if (value === null || value === undefined) throw new Error("not found");
  return value;
}

const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);

/** How many sends the page's scripts made. @param {MozTabbrowserTab} tab */
const sends = (tab) =>
  SpecialPowers.spawn(tab.linkedBrowser, [], () =>
    Number(content.document.getElementById("sent")?.textContent),
  );

async function tidy() {
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

/** A tab in the agent workspace's own container, loaded with the fixture. */
async function agentTab() {
  const tab = gBrowser.addTab(PAGE, {
    userContextId: /** @type {ContainedWorkspace} */ (WorkspaceStore.agent).userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, PAGE);
  return tab;
}

/** The element list's labels by what each element says. @param {unknown} result */
function labelsOf(result) {
  /** @type {Record<string, string>} */
  const by = {};
  const list = /** @type {{ elements?: unknown } | undefined} */ (result)?.elements;
  for (const line of String(list).split("\n").slice(1, -1)) {
    const e = JSON.parse(line);
    if ("label" in e) by[e.text || e.name || e.caption] = e.label;
  }
  return by;
}

/**
 * What a question's `what` holds for these tests.
 * @typedef {{ typed?: { fields?: Record<string, unknown>[], site?: string },
 *   here?: { site?: string } }}
 *   Typed
 */
/** @param {{ what: unknown }} q */
const typedOf = (q) => /** @type {Typed} */ (q.what);

/** The question of `tool`, once one waits. @param {string} tool */
const asked = (tool) =>
  TestUtils.waitForCondition(
    () => AgentGate.waiting.find((w) => w.tool === tool),
    `${tool} asks`,
    20,
    250,
  ).then(found);

addTidyTask(async function test_a_click_after_typing_asks_as_a_form_and_a_allows_it_here() {
  const tab = await agentTab();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "typed-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  try {
    const listId = c.request("agent-elements", { tab: idOf(tab), full: true });
    AgentGate.answer((await asked("vimma_elements")).id, { kind: "grant", minutes: null });
    const by = labelsOf((await c.response(listId)).result);
    const click = (/** @type {string} */ text) =>
      c.request("agent-activate", { tab: idOf(tab), label: found(by[text]) });
    const fill = (/** @type {string} */ name, /** @type {string} */ value) =>
      c.call("agent-fill", { tab: idOf(tab), fields: [{ label: found(by[name]), value }] });

    // Nothing typed: an ordinary click, under the grant.
    Assert.ok((await c.response(click("Save"))).result, "a click with nothing typed runs");
    Assert.equal(await sends(tab), 1);

    Assert.ok((await fill("street", "Example St 1")).result, "the fill runs under the grant");
    let id = click("Save");
    let q = await asked("vimma_activate");
    Assert.deepEqual(
      typedOf(q).typed?.fields,
      [{ name: "street", value: "Example St 1", text: true, identity: true }],
      "the question shows what was typed",
    );
    Assert.equal(typedOf(q).typed?.site, "example.com", "and the site");
    Assert.equal(typedOf(q).here?.site, "example.com", "it offers a for that button here");
    AgentGate.answer(q.id, { kind: "deny" });
    const no = await c.response(id);
    Assert.deepEqual([no.error?.code, no.error?.reason], ["denied", "user"], "n: no click");
    Assert.equal(await sends(tab), 1, "the page's script sent nothing");

    id = click("Save");
    q = await asked("vimma_activate");
    Assert.ok(typedOf(q).typed, "a no leaves what was typed to ask again");
    AgentGate.answer(q.id, { kind: "here" });
    Assert.ok((await c.response(id)).result, "a: the click runs");
    Assert.equal(await sends(tab), 2);
    await fill("street", "Other St 2");
    Assert.ok((await c.response(click("Save"))).result, "that button here now runs unasked");
    Assert.equal(await sends(tab), 3);

    // A search field and a small quantity are not text a form asks for (M28).
    await fill("q", "oat drink");
    Assert.ok((await c.response(click("Go"))).result, "a search field's click runs unasked");
    await fill("qty", "2");
    Assert.ok((await c.response(click("Add"))).result, "a quantity's click runs unasked");
    Assert.equal(await sends(tab), 5);

    // Free text and another button: asked once, and a yes starts anew.
    await fill("note", "leave it at the door");
    id = click("Post");
    q = await asked("vimma_activate");
    Assert.equal(
      typedOf(q).typed?.fields?.some((f) => f.name === "note"),
      true,
      "the note is shown",
    );
    AgentGate.answer(q.id, { kind: "once" });
    Assert.ok((await c.response(id)).result, "y: the click runs");
    Assert.ok((await c.response(click("Post"))).result, "after the yes, the same note runs");
    Assert.equal(await sends(tab), 7);
    Assert.equal(AgentGate.waiting.length, 0, "and nothing waits");

    // A link that leads nowhere but runs the page's script asks too.
    await fill("note", "a second note");
    id = click("Send");
    q = await asked("vimma_activate");
    Assert.ok(typedOf(q).typed, "a script link after typing asks");

    // A fill while the question waits: the yes clicks nothing, and the new text asks.
    const during = await fill("note", "the user's address");
    Assert.ok(during.result, "the fill runs under the grant while the question waits");
    AgentGate.answer(q.id, { kind: "once" });
    const stale = await c.response(id);
    Assert.equal(stale.error?.code, "failed", `the click is refused: ${JSON.stringify(stale)}`);
    Assert.equal(await sends(tab), 7, "nothing was sent");
    id = click("Send");
    q = await asked("vimma_activate");
    Assert.equal(
      typedOf(q).typed?.fields?.find((f) => f.name === "note")?.value,
      "the user's address",
      "the next click shows the new text",
    );
    AgentGate.answer(q.id, { kind: "deny" });
    await c.response(id);
  } finally {
    c.close();
  }
});

addTidyTask(async function test_vimma_s_own_agent_asks_the_same() {
  const conn = "builtin:typed-sends-test";
  /** @type {Parameters<typeof builtinHello>[1]} */
  const state = {};
  builtinHello(conn, state, { client: "typed sends test" });
  // A conversation's stored id names its container (agent-chat-v2 V22), as AgentChat sets it.
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  AgentTabOwners.storedId(conn, uid);
  AgentGate.grantConnection(conn);
  // The task's message names the page's site (agent-task-sites T2).
  noteUserText(conn, PAGE);
  try {
    const opened = await runAgentCommand(conn, state, "agent-open", { url: PAGE, elements: true });
    const tab = found(gBrowser.tabs.find((t) => idOf(t) === String(opened.tab)));
    const by = labelsOf(opened);
    await runAgentCommand(conn, state, "agent-fill", {
      tab: idOf(tab),
      fields: [{ label: found(by.street), value: "Example St 1" }],
    });
    const clicked = runAgentCommand(conn, state, "agent-activate", {
      tab: idOf(tab),
      label: found(by.Save),
    });
    const q = await asked("vimma_activate");
    Assert.equal(q.conn, conn, "the conversation's click asks");
    Assert.ok(typedOf(q).typed, "as a script-sent click after typing");
    AgentGate.answer(q.id, { kind: "deny" });
    await Assert.rejects(clicked, (/** @type {{ code?: string }} */ e) => e.code === "denied");
    Assert.equal(await sends(tab), 0, "nothing was sent");
    BrowserTestUtils.removeTab(tab);
  } finally {
    AgentGate.disconnect(conn);
    forgetAgentConnection(conn);
    await WorkspaceStore.deleteConversationContainer(uid);
  }
});
