/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-act-by-match.md, deliveries 3 and 4. Vimma's own agent names the element
// a click or a key acts on by a match, as an MCP agent does: its tool list offers `match`, Vimma
// acts only when exactly one element matches, and the model reads vimma-ctl's words for what was
// matched or for the matches it must choose among. Its loop's stop rule (behaviour 14) is tested
// in vimma-core (agent-match-builtin.test.ts). The model is the scripted server of
// head_vimma_agent_model.js.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global waitUntil -- from head.js */
/* global requests, held, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_match.html`;

const agent = () => WorkspaceStore.agent as ContainedWorkspace;
const agentTabs = () =>
  gBrowser.tabs.filter((t) => t.userContextId === agent().userContextId && !t.closing);

async function tidy() {
  AgentChat.stopAll();
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  requests.length = 0;
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  const main = ww.model.workspaces.find((w: WorkspaceState) => w.name === "main");
  if (main) ww.switchTo({ id: main.id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  // Conversations are stored, encrypted with OSKeyStore: under a test label, never the user's.
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
});

/**
 * Runs a task of `steps` under the conversation's grant. Its last turn is held while `check`
 * looks at the page, since the task's end closes the tabs it opened.
 */
async function run(steps: ScriptStep[], check: () => Promise<void>) {
  const c = AgentChat.create({ provider: PROVIDER });
  await AgentChat.send(c.id, script([...steps, { hold: true, reply: "done" }]));
  await waitUntil(() => held.size === 1, "the model's last turn");
  await check();
  for (const release of held.values()) release();
  held.clear();
  const result = await AgentChat.done(c.id);
  Assert.equal(result.outcome, "done", `the task ended: ${result.error}`);
}

/** The text of the tool results the model read in its last request. */
function lastResults(): string[] {
  const last = requests.findLast((r) => r.body)?.body;
  const messages = last?.messages ?? [];
  const at = messages.findLastIndex((m) => m.role === "assistant");
  return messages.slice(at + 1).map((m) => String(m.content));
}

/**
 * The page's record of what was clicked or got a key, in the tab the task opened: the tab its
 * open's result names, by its id, wherever the conversation keeps its tabs.
 */
function seen(which: "clicked" | "keys") {
  const id = /\bin tab (\d+) of Vimma's agent workspace/.exec(
    requests
      .flatMap((r) => r.body?.messages ?? [])
      .map((m) => String(m.content))
      .join("\n"),
  )?.[1];
  const tab = gBrowser.tabs.find((t) => String(t.linkedBrowser.browserId) === id);
  Assert.ok(tab, `the task's tab ${id} is open`);
  return SpecialPowers.spawn((tab as MozTabbrowserTab).linkedBrowser, [which], (w: string) => [
    ...(content.wrappedJSObject[w] ?? []),
  ]);
}

addTidyTask(async function the_builtin_agent_clicks_by_match() {
  await run(
    [
      openStep(PAGE),
      {
        call: "vimma_activate",
        args: { tab: "$tab", match: { query: "subscribe", kind: "button" } },
      },
    ],
    async () => {
      const [result] = lastResults();
      Assert.ok(
        result?.startsWith('Vimma matched the button "subscribe" to one element, '),
        `the model reads what was matched: ${result}`,
      );
      Assert.ok(result?.includes('"text":"Subscribe"'), "with its line, inside the delimiters");
      Assert.deepEqual(await seen("clicked"), ["sub"], "the one visible Subscribe was clicked");
    },
  );
});

addTidyTask(async function the_builtin_agent_reads_an_ambiguous_match_as_a_refusal() {
  await run(
    [
      openStep(PAGE),
      {
        call: "vimma_activate",
        args: { tab: "$tab", match: { query: "add to basket", kind: "button" } },
      },
    ],
    async () => {
      const [result] = lastResults();
      Assert.ok(
        result?.startsWith(
          'Error: Vimma could not do it: 2 elements of kind button match "add to basket" on the ' +
            "page in tab ",
        ),
        `the count, in vimma-ctl's words, as a refusal: ${result}`,
      );
      Assert.equal(
        (result?.match(/"text":"Add to basket"/g) ?? []).length,
        2,
        "both candidates, under the grant",
      );
      Assert.deepEqual(await seen("clicked"), [], "nothing was clicked");
    },
  );
});

addTidyTask(async function the_builtin_agent_presses_a_key_by_match() {
  await run(
    [
      openStep(PAGE),
      {
        call: "vimma_press",
        args: { tab: "$tab", match: { query: "search the shop", kind: "field" }, key: "ArrowDown" },
      },
    ],
    async () => {
      const [result] = lastResults();
      Assert.ok(
        result?.startsWith('Vimma matched the field "search the shop" to one element, '),
        `the model reads what was matched: ${result}`,
      );
      Assert.deepEqual(await seen("keys"), ["q:ArrowDown"], "the key reached the one field");
    },
  );
});
