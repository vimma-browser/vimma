/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2600 (docs/specs/vimma-mcp.md decision 4): every agent call ends within its time limit,
// also on a page whose process never answers Vimma's actor (a hung content process, or one that
// could not load the actor). Here the page's actor leaves its scroll position and selection
// unanswered, and answers the rest, so that each read reaches those questions: vimma_elements
// and vimma_read_page end with what they have, and vimma_screenshot, whose scroll checks then
// fail, is refused, with and without labels.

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
const PAGE = `${DIR}file_vimma_agent_links.html`;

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
    // A list made while the page still answers, for the labelled screenshots below.
    const listed = await runAgentCommand(conn, state, "agent-elements", { tab: opened.tab });
    const label = /"label":"([a-z]+)"/.exec(String(listed.elements))?.[1];
    Assert.ok(label, "the page lists an element");
    // From here the page's Vimma actor never answers these questions.
    await SpecialPowers.spawn(browser, [], () => {
      const actor = content.windowGlobalChild?.getActor("Vimma") as unknown as {
        receiveMessage: (msg: { name: string }) => unknown;
      };
      const own = actor.receiveMessage.bind(actor);
      actor.receiveMessage = (msg) =>
        msg.name === "Vimma:ScrollPosition" || msg.name === "Vimma:Selection"
          ? new Promise(() => {})
          : own(msg);
    });

    /** The outcome of `command`, which must end although the page never answers. */
    const run = async (command: string, args: object) => {
      const start = Date.now();
      const outcome = await settled(
        runAgentCommand(
          conn,
          state,
          command as Parameters<typeof runAgentCommand>[2],
          args as Parameters<typeof runAgentCommand>[3],
        ),
      );
      Assert.ok(
        !("unanswered" in outcome),
        `${command} ${JSON.stringify(args)} ends although the page never answers ` +
          `(${Date.now() - start} ms): ${JSON.stringify(outcome).slice(0, 200)}`,
      );
      return outcome as { result?: Record<string, unknown>; error?: { code?: string } };
    };

    // The labelled ones first, while the list made above is the connection's last.
    for (const args of [
      { tab: opened.tab, label },
      { tab: opened.tab, labels: true },
      { tab: opened.tab },
    ]) {
      const shot = await run("agent-screenshot", args);
      Assert.equal(shot.error?.code, "failed", `the screenshot ${JSON.stringify(args)} is refused`);
    }
    const elements = await run("agent-elements", { tab: opened.tab, full: true });
    Assert.ok(String(elements.result?.elements).includes('"label"'), "the list is made");
    const read = await run("agent-read", { tab: opened.tab });
    Assert.ok(String(read.result?.text).includes("Same site page"), "the page's text is read");
    Assert.equal(read.result?.selection, null, "with no selection, which the page did not give");
    BrowserTestUtils.removeTab(tab);
  } finally {
    AgentGate.disconnect(conn);
    forgetAgentConnection(conn);
    await WorkspaceStore.deleteConversationContainer(uid);
  }
});
