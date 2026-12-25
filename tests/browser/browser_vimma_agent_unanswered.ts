/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2600 (docs/specs/vimma-mcp.md decision 4): every agent call ends within its time limit,
// also on a page whose process never answers Vimma's actor (a hung content process, or one that
// could not load the actor). Here the page's actor is made to leave every query unanswered, and
// each read of the page must still end: vimma_elements, vimma_read_page and vimma_screenshot.

"use strict";

/* global waitUntil -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
// Each read waits out the bound of the queries it makes to the page, several seconds each.
requestLongerTimeout(4);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentTabOwners, builtinHello, forgetAgentConnection, runAgentCommand } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { noteUserText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-sites.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;

/**
 * How long a read may take here: well past the bounds of the queries it makes (a few seconds
 * each), and short of forever, which is what a read waited before.
 */
const CALL_LIMIT_MS = 40000;

/** The tab an open just named. */
const tabById = (id: string) => {
  const tab = gBrowser.tabs.find((t) => String(t.linkedBrowser.browserId) === id);
  if (!tab) throw new Error(`no tab ${id}`);
  return tab;
};

/** `promise`'s outcome, or "unanswered" once CALL_LIMIT_MS have passed. */
async function settled(promise: Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ unanswered: true }>((resolve) => {
    timer = setTimeout(() => resolve({ unanswered: true }), CALL_LIMIT_MS);
  });
  try {
    return await Promise.race([
      promise.then(
        (result) => ({ result }),
        (error) => ({ error }),
      ),
      late,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

add_task(async function setup() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  registerCleanupFunction(async () => {
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

add_task(async function test_reads_end_when_the_page_never_answers() {
  const conn = "builtin:unanswered-test";
  const state: Parameters<typeof builtinHello>[1] = {};
  builtinHello(conn, state, { client: "unanswered test" });
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  AgentTabOwners.storedId(conn, uid);
  AgentGate.grantConnection(conn);
  noteUserText(conn, PAGE);
  try {
    const opened = await runAgentCommand(conn, state, "agent-open", { url: PAGE });
    const tab = tabById(opened.tab);
    const browser = tab.linkedBrowser;
    await waitUntil(
      () => !browser.webProgress?.isLoadingDocument && browser.currentURI.spec === PAGE,
      "the page loaded",
    );
    // From here the page's Vimma actor takes every query and never answers it.
    await SpecialPowers.spawn(browser, [], () => {
      const actor = content.windowGlobalChild?.getActor("Vimma") as unknown as {
        receiveMessage: () => Promise<never>;
      };
      actor.receiveMessage = () => new Promise(() => {});
    });

    for (const [command, args] of [
      ["agent-elements", { tab: opened.tab }],
      ["agent-read", { tab: opened.tab }],
      ["agent-screenshot", { tab: opened.tab }],
    ] as const) {
      const start = Date.now();
      const outcome = await settled(
        runAgentCommand(conn, state, command, args as Parameters<typeof runAgentCommand>[3]),
      );
      Assert.ok(
        !("unanswered" in outcome),
        `${command} ends although the page never answers (${Date.now() - start} ms): ` +
          JSON.stringify(outcome).slice(0, 200),
      );
    }
    BrowserTestUtils.removeTab(tab);
  } finally {
    AgentGate.disconnect(conn);
    forgetAgentConnection(conn);
    await WorkspaceStore.deleteConversationContainer(uid);
  }
});
