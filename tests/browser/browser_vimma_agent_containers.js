/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-chat-v2.md Behaviours 36-41, V22-V28 (delivery 14). Each conversation's
// tabs are in a container of its own inside the agent workspace, so two conversations on one
// shop have two baskets and two logins; MCP agents keep the workspace's own container. `P`
// reopens a tab in the conversation's container, `:agent release` in the shared one; deleting a
// conversation deletes its container with its tabs and site data; `:mcp forget` clears every
// container; a container whose conversation is gone is deleted at startup. The model is the
// scripted server of head_vimma_agent_model.js; the shop is file_vimma_agent_cookie.sjs, which
// shows the cookie its request carried.

"use strict";

/* global tidyTask, Client -- from head_vimma_control.js */
/* global held, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global add_setup -- the harness */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentStore.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { HostServices } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/host-services.mjs",
);
const { openReplyLink } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/agent-chat-ops.mjs",
);
const { closeWorkspace } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/workspace-ops.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { CHANGED_TOPIC, WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);
const { workspaceOfTab } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/workspaces.mjs",
);
const { ContextualIdentityService } = ChromeUtils.importESModule(
  "moz-src:///toolkit/components/contextualidentity/ContextualIdentityService.sys.mjs",
);
const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { SessionStore } = ChromeUtils.importESModule(
  "moz-src:///browser/components/sessionstore/SessionStore.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SHOP = `${DIR}file_vimma_agent_cookie.sjs`;

/**
 * A value the test's own lookup found.
 * @template T
 * @param {T | null | undefined} value
 * @returns {T}
 */
function found(value) {
  return /** @type {T} */ (value);
}

/** @param {() => boolean | Promise<boolean>} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 20, 250);
const agent = () => /** @type {ContainedWorkspace} */ (found(WorkspaceStore.agent));
const ww = () => /** @type {LiveWorkspaces} */ (WindowWorkspaces.get(window));
const chat = () => found(VimmaHost._state(window)).agentChat;
const idOf = (/** @type {MozTabbrowserTab} */ tab) => String(tab.linkedBrowser.browserId);
const live = () => gBrowser.tabs.filter((t) => !t.closing);
const transcriptText = (/** @type {number} */ id) =>
  AgentChat.transcript(id)
    .entries.map((e) => e.text ?? "")
    .join("\n");
/** What the shop page in `tab` says its request carried. @param {MozTabbrowserTab} tab */
const sentCookie = (tab) =>
  SpecialPowers.spawn(
    tab.linkedBrowser,
    [],
    () => content.document.getElementById("sent")?.textContent ?? "",
  );
/** The cookies of example.com in container `userContextId`. @param {number} userContextId */
const cookiesIn = (userContextId) =>
  Services.cookies.getCookiesFromHost("example.com", { userContextId }).map((c) => c.value);

/**
 * A conversation whose task opened `urls`, each in a new tab, and ran to its reply; with `c`,
 * that conversation's next task.
 * @param {string[]} urls @param {{ id: number } | null} [c]
 */
async function ranTask(urls, c = null) {
  const id = c?.id ?? AgentChat.create({ provider: PROVIDER }).id;
  const sent = await AgentChat.send(id, script([...urls.map(openStep), { reply: "Opened." }]));
  Assert.deepEqual(sent, { started: true }, "the task starts");
  Assert.equal((await AgentChat.done(id)).outcome, "done", "and runs to its reply");
  await AgentChat.flush();
  return AgentChat.get(id);
}

/** The loaded tab at `url`, once its page is there. @param {string} url */
async function tabAt(url) {
  const at = () =>
    live().find(
      (t) =>
        t.linkedBrowser.currentURI.spec === url && !t.hasAttribute("busy") && /shop/i.test(t.label),
    );
  await until(() => !!at(), `a tab at ${url}`);
  return found(at());
}

/** A tab the user opened in the agent workspace's own container, loaded. @param {string} url */
async function sharedTab(url) {
  const tab = gBrowser.addTab(url, {
    userContextId: agent().userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, false, url);
  return tab;
}

/** An agent connection of an MCP client, after its agent-hello. */
async function mcpClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "example-agent" },
    via: "example",
    ctl: AppConstants.MOZ_APP_VERSION_DISPLAY,
  });
  return c;
}

/** The tab ids an MCP connection is listed, after a once to the question. @param {Client} c */
async function mcpTabs(c) {
  const id = c.request("agent-tabs");
  await until(() => AgentGate.waiting.length > 0, "the listing asks");
  AgentGate.answer(found(AgentGate.waiting[0]).id, { kind: "once" });
  const r = await c.response(id);
  return /** @type {{ id: string }[]} */ (r.result.tabs).map((t) => t.id);
}

async function tidy() {
  chat().close();
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const release of held.values()) release();
  held.clear();
  await AgentChat.forgetAll();
  AgentChat.choose(null);
  AgentGate.revoke();
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
  ww().switchTo({ id: found(ww().model.workspaces.find((w) => w.name === "main")).id });
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  Services.clearData.deleteDataFromOriginAttributesPattern({
    userContextId: agent().userContextId,
  });
  // A task signs the user in on main's container; a later file that counts main's cookies
  // (browser_vimma_mcp.js) runs in the same browser when the shards put them together.
  const main = found(WorkspaceStore.definitions.workspaces.find((d) => d.name === "main"));
  Services.clearData.deleteDataFromOriginAttributesPattern({
    userContextId: main.userContextId ?? 0,
  });
}

/** @param {() => Promise<void>} task */
const addTidyTask = (task) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.mcp.askTimeoutMs", 20000]] });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(
    /** @type {AgentConfig} */ ({
      ...AGENT_DEFAULTS,
      default: "scripted",
      localOnly: false,
      keepDays: null,
      keepResults: null,
      providers: [PROVIDER],
    }),
  );
  registerCleanupFunction(async () => {
    McpHost.configureAgent(saved);
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  });
});

addTidyTask(async function test_two_conversations_have_their_own_containers_and_cookies() {
  const one = await ranTask([`${SHOP}?set=one`]);
  const first = await tabAt(`${SHOP}?set=one`);
  const two = await ranTask([`${SHOP}?show`]);
  const second = await tabAt(`${SHOP}?show`);
  const shared = agent().userContextId;
  Assert.notEqual(first.userContextId, shared, "not the agent workspace's own container");
  Assert.notEqual(second.userContextId, shared, "nor for the second conversation");
  Assert.notEqual(first.userContextId, second.userContextId, "a container each (Behaviour 36)");
  Assert.equal(WorkspaceStore.conversationOf(first.userContextId), one.uid, "named by its id");
  Assert.equal(WorkspaceStore.conversationOf(second.userContextId), two.uid, "and the other's");
  for (const t of [first, second]) {
    Assert.equal(
      workspaceOfTab(ww().model, ww().idOf(t))?.id,
      agent().id,
      "the tab is in the agent workspace",
    );
    Assert.ok(!ww().isForeign(t), "as one of its own, not a foreign tab");
  }
  Assert.equal(await sentCookie(second), "sent: none", "the second shop has no basket");
  // The first conversation's next page on the shop carries its own basket only.
  await ranTask([`${SHOP}?again`], one);
  const again = await tabAt(`${SHOP}?again`);
  Assert.equal(again.userContextId, first.userContextId, "its next tab is in its container");
  Assert.equal(await sentCookie(again), "sent: basket=one", "and is sent its own cookie");
  Assert.deepEqual(cookiesIn(second.userContextId), [], "the other container has none");
  Assert.deepEqual(cookiesIn(shared), [], "nor has the shared one (Behaviour 37)");
  // The status of each tab says nothing of another: the agent sees only its own tabs.
  const listed = await AgentChat.send(
    two.id,
    script([{ call: "vimma_tabs", args: {} }, { reply: "listed" }]),
  );
  Assert.deepEqual(listed, { started: true }, "the second conversation lists its tabs");
  const result = await AgentChat.done(two.id);
  const text = JSON.stringify(result.messages.filter((m) => m.role === "tool"));
  Assert.ok(text.includes(idOf(second)), "its own tab");
  Assert.ok(!text.includes(idOf(first)), "not the first conversation's");
});

addTidyTask(async function test_mcp_agents_see_no_conversations_tab_even_after_a_restart() {
  const c = await ranTask([`${SHOP}?set=mine`]);
  const tab = await tabAt(`${SHOP}?set=mine`);
  const free = await sharedTab(`${SHOP}?free`);
  const client = await mcpClient();
  try {
    let ids = await mcpTabs(client);
    Assert.ok(ids.includes(idOf(free)), "an MCP agent sees the shared container's tab");
    Assert.ok(!ids.includes(idOf(tab)), "not the conversation's");
    // A restart: the conversation leaves memory, the tab and its container stay.
    chat().close();
    AgentChat.reset();
    await AgentChat.restore();
    const back = found(AgentChat.list().find((x) => x.uid === c.uid));
    Assert.equal(AgentChat.ownerOf(tab), null, "after a restart no conversation owns it");
    ids = await mcpTabs(client);
    Assert.ok(!ids.includes(idOf(tab)), "and still no MCP agent sees it (Behaviour 41)");
    // Behaviour 20's offer gives it back, in its container as it is.
    Assert.equal(AgentChat.tabsToOffer(back.id), 1, "the tab is offered");
    AgentChat.takeTabs(back.id, true);
    Assert.equal(AgentChat.ownerOf(tab), back.id, "y gives it back");
    Assert.ok(!(await mcpTabs(client)).includes(idOf(tab)), "an MCP agent still does not see it");
  } finally {
    client.close();
  }
});

addTidyTask(async function test_p_reopens_the_tab_signed_out_in_the_conversations_container() {
  const c = await ranTask([`${SHOP}?show`]);
  const own = (await tabAt(`${SHOP}?show`)).userContextId;
  // A page the user signed in to in the agent workspace's own container.
  await sharedTab(`${SHOP}?set=user`);
  const tab = await sharedTab(`${SHOP}?check`);
  Assert.equal(await sentCookie(tab), "sent: basket=user", "signed in there");
  ww().showTab(tab);
  await until(() => gBrowser.selectedTab === tab, "the tab is selected");
  chat().open({ conversation: c.id, focus: false });
  await until(() => chat().isOpen, "the window opened");
  chat().give();
  await until(
    () => transcriptText(c.id).includes('you gave tab "Cookie shop" (reopened signed out)'),
    `the transcript says it was reopened (Behaviour 38): ${transcriptText(c.id)}`,
  );
  Assert.ok(!tab.isConnected || tab.closing, "the old tab is gone");
  const fresh = gBrowser.selectedTab;
  Assert.equal(fresh.userContextId, own, "the copy is in the conversation's container");
  Assert.equal(AgentChat.ownerOf(fresh), c.id, "and the conversation's");
  await until(() => fresh.linkedBrowser.currentURI.spec === `${SHOP}?check`, "same address");
  await until(async () => (await sentCookie(fresh)).startsWith("sent:"), "the page loaded");
  Assert.equal(await sentCookie(fresh), "sent: none", "without the login it had");
});

addTidyTask(async function test_a_released_tab_is_reopened_in_the_shared_container() {
  const c = await ranTask([`${SHOP}?set=conv`]);
  const tab = await tabAt(`${SHOP}?set=conv`);
  const own = tab.userContextId;
  ww().showTab(tab);
  await until(() => gBrowser.selectedTab === tab, "the conversation's tab is selected");
  chat().open({ conversation: c.id, focus: false });
  await until(() => chat().isOpen, "the window opened");
  // The copy starts on its initial about:blank, which its page then replaces; a spawn sent to
  // the copy meanwhile reaches the outgoing document and is aborted with it ("Actor
  // 'SpecialPowers' destroyed"), as on the slower macOS runner. So its load is awaited, from
  // the moment it opens, before the page is read.
  const copyLoaded = BrowserTestUtils.waitForNewTab(gBrowser, `${SHOP}?set=conv`, true);
  chat().release();
  await until(
    () => transcriptText(c.id).includes('you released tab "Cookie shop"'),
    `released: ${transcriptText(c.id)}`,
  );
  const fresh = gBrowser.selectedTab;
  Assert.notEqual(fresh, tab, "the tab was reopened (Behaviour 39)");
  Assert.equal(fresh.userContextId, agent().userContextId, "in the shared container");
  Assert.equal(AgentChat.ownerOf(fresh), null, "owned by none");
  Assert.equal(WorkspaceStore.conversationContainer(c.uid), own, "the conversation keeps its own");
  Assert.deepEqual(cookiesIn(own), ["conv"], "with its basket");
  const client = await mcpClient();
  try {
    Assert.ok((await mcpTabs(client)).includes(idOf(fresh)), "an MCP agent sees the copy");
  } finally {
    client.close();
  }
  Assert.equal(await copyLoaded, fresh, "the copy loaded at the same address");
  Assert.equal(await sentCookie(fresh), "sent: none", "without the conversation's login");
});

addTidyTask(async function test_deleting_a_conversation_deletes_its_container() {
  const c = await ranTask([`${SHOP}?set=gone`]);
  const tab = await tabAt(`${SHOP}?set=gone`);
  const ucid = tab.userContextId;
  Assert.deepEqual(cookiesIn(ucid), ["gone"], "its basket is in its container");
  const browser = tab.linkedBrowser;
  const updated = TestUtils.topicObserved(
    "sessionstore-browser-shutdown-flush",
    (s) => s === browser,
  );
  await AgentChat.delete(c.id);
  Assert.ok(!tab.isConnected || tab.closing, "its tab closed (Behaviour 40)");
  Assert.ok(!ContextualIdentityService.getPublicIdentityFromId(ucid), "no container");
  Assert.deepEqual(cookiesIn(ucid), [], "and no cookie");
  Assert.equal(WorkspaceStore.conversationContainer(c.uid), null, "nothing named by its id");
  // The deletion waits for SessionStore's last update of the closed tab, which would list it
  // again after the container's closed tabs were forgotten (docs/security/03 W10).
  await updated;
  await TestUtils.waitForTick();
  Assert.deepEqual(
    SessionStore.getClosedTabDataForWindow(window).filter(
      (/** @type {{ state?: { userContextId?: number } }} */ t) => t.state?.userContextId === ucid,
    ),
    [],
    "undo-close-tab cannot bring its tab back",
  );
});

addTidyTask(async function test_clear_keeps_the_container() {
  const c = await ranTask([`${SHOP}?set=kept`]);
  const ucid = (await tabAt(`${SHOP}?set=kept`)).userContextId;
  Assert.equal(AgentChat.clear(c.id), null, "C clears the context");
  Assert.equal(WorkspaceStore.conversationContainer(c.uid), ucid, "the container stays");
  Assert.deepEqual(cookiesIn(ucid), ["kept"], "with its login (Behaviour 40)");
});

addTidyTask(async function test_mcp_forget_clears_every_container() {
  await ranTask([`${SHOP}?set=conv`]);
  const ucid = (await tabAt(`${SHOP}?set=conv`)).userContextId;
  await sharedTab(`${SHOP}?set=mcp`);
  Assert.deepEqual(cookiesIn(agent().userContextId), ["mcp"], "the shared container's cookie");
  WorkspaceStore.forgetAgent({ confirmed: true });
  Assert.deepEqual(cookiesIn(agent().userContextId), [], "the shared container's is gone");
  Assert.deepEqual(cookiesIn(ucid), [], "and the conversation's (Behaviour 40)");
  Assert.ok(ContextualIdentityService.getPublicIdentityFromId(ucid), "its container stays");
});

addTidyTask(async function test_a_conversations_pages_are_the_agent_workspaces() {
  await ranTask([`${SHOP}?show`]);
  const tab = await tabAt(`${SHOP}?show`);
  const shared = await sharedTab(`${SHOP}?shared`);
  Assert.ok(WorkspaceStore.isAgentContainer(tab.userContextId), "an agent container (V22)");
  Assert.ok(
    HostServices.isAgentDownload({ source: { userContextId: tab.userContextId }, target: {} }),
    "a download from it is an agent's",
  );
  // The pages of every agent container are sandboxed alike (M10): pop-ups and the rest.
  Assert.equal(
    found(tab.linkedBrowser.browsingContext).sandboxFlags,
    found(shared.linkedBrowser.browsingContext).sandboxFlags,
    "sandboxed as the shared container's pages",
  );
  Assert.notEqual(found(tab.linkedBrowser.browsingContext).sandboxFlags, 0, "which are sandboxed");
  Assert.equal(
    found(tab.linkedBrowser.browsingContext).downloadFolderOverride,
    found(shared.linkedBrowser.browsingContext).downloadFolderOverride,
    "and download into the agent's quarantine folder (M11)",
  );
  // An outside open never lands in a conversation's container either.
  Assert.ok(
    !WorkspaceStore.isAgentContainer(WorkspaceStore.nonAgentUserContextId(window)),
    "outside opens skip the agent's containers",
  );
});

addTidyTask(async function test_a_link_from_a_reply_opens_in_the_conversations_container() {
  const c = await ranTask([`${SHOP}?show`]);
  const own = (await tabAt(`${SHOP}?show`)).userContextId;
  openReplyLink(window, c.id, `${SHOP}?reply`, () => {});
  const tab = await tabAt(`${SHOP}?reply`);
  Assert.equal(tab.userContextId, own, "gx opens it in the conversation's container (V19)");
  Assert.equal(AgentChat.ownerOf(tab), c.id, "as the conversation's tab");
});

addTidyTask(async function test_a_container_without_its_conversation_is_deleted_at_startup() {
  const stored = await ranTask([`${SHOP}?show`]);
  const kept = (await tabAt(`${SHOP}?show`)).userContextId;
  // A conversation not saved yet (no task sent) keeps the container its window made for it.
  const fresh = AgentChat.create({ provider: PROVIDER });
  const unsaved = AgentChat.container(fresh.id);
  // What a crash between deleting a conversation's file and its container leaves.
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  const orphan = ContextualIdentityService.create(`vimma agent ${uid}`, "fingerprint", "purple");
  const orphanTab = gBrowser.addTab(`${SHOP}?orphan`, {
    userContextId: orphan.userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(orphanTab.linkedBrowser);
  // A container of the user's with a name of their own is never touched.
  const theirs = ContextualIdentityService.create("Shopping", "cart", "green");
  try {
    await AgentChat.cleanContainers();
    Assert.ok(
      !ContextualIdentityService.getPublicIdentityFromId(orphan.userContextId),
      "the orphan is deleted (V26)",
    );
    Assert.ok(!orphanTab.isConnected || orphanTab.closing, "with its tab");
    // A tab session restore brings back in it after the cleanup is closed by its window.
    const restored = gBrowser.addTab(`${SHOP}?restored`, {
      userContextId: orphan.userContextId,
      triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    });
    Services.obs.notifyObservers(null, CHANGED_TOPIC, "[]");
    await until(() => !restored.isConnected || restored.closing, "a restored tab in it closes");
    Assert.equal(WorkspaceStore.conversationContainer(stored.uid), kept, "a stored one stays");
    Assert.equal(WorkspaceStore.conversationContainer(fresh.uid), unsaved, "an unsaved one too");
    Assert.ok(
      ContextualIdentityService.getPublicIdentityFromId(theirs.userContextId),
      "the user's own stays",
    );
  } finally {
    ContextualIdentityService.remove(theirs.userContextId);
  }
});

addTidyTask(async function test_keep_days_deletes_the_container_with_the_conversation() {
  const c = await ranTask([`${SHOP}?set=old`]);
  const ucid = (await tabAt(`${SHOP}?set=old`)).userContextId;
  const path = PathUtils.join(AgentStore.dir, `${c.uid}.conv`);
  await IOUtils.setModificationTime(path, Date.now() - 40 * 24 * 60 * 60 * 1000);
  const saved = McpHost.agentConfig;
  try {
    McpHost.configureAgent(/** @type {AgentConfig} */ ({ ...saved, keepDays: 30 }));
    await AgentChat.prune();
    Assert.ok(!AgentChat.list().some((x) => x.uid === c.uid), "the conversation went");
    Assert.ok(!ContextualIdentityService.getPublicIdentityFromId(ucid), "its container too");
    Assert.deepEqual(cookiesIn(ucid), [], "with its cookies");
  } finally {
    McpHost.configureAgent(saved);
  }
});

// Two first opens of one conversation asked at once, as an agent CLI sends them: each yes opens
// its tab, both in the container the first made, and the second is not refused as changed.
addTidyTask(async function test_two_first_opens_asked_at_once_share_the_new_container() {
  const conn = "builtin:containers-two-opens";
  /** @type {Parameters<typeof builtinHello>[1]} */
  const state = {};
  builtinHello(conn, state, { client: "built-in · containers test" });
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  AgentTabOwners.storedId(conn, uid);
  try {
    const opens = [`${SHOP}?first`, `${SHOP}?second`].map((url) =>
      runAgentCommand(conn, state, "agent-open", { url }).then(
        (r) => ({ tab: /** @type {{ tab: string }} */ (r).tab, refused: null }),
        (/** @type {{ message?: string }} */ e) => ({ tab: null, refused: e.message ?? "" }),
      ),
    );
    await until(() => AgentGate.waiting.length > 0, "the first open asks");
    for (let answered = 0; answered < 2;) {
      await until(() => AgentGate.waiting.length > 0, "an open waits for its answer");
      for (const q of AgentGate.waiting) {
        AgentGate.answer(q.id, { kind: "once" });
        answered++;
      }
    }
    const got = await Promise.all(opens);
    Assert.deepEqual(
      got.map((r) => r.refused),
      [null, null],
      `both opens made their tab: ${JSON.stringify(got)}`,
    );
    const own = WorkspaceStore.conversationContainer(uid);
    Assert.ok(own !== null && own !== agent().userContextId, "the conversation has a container");
    const tabs = got.map((r) => found(live().find((t) => idOf(t) === r.tab)));
    Assert.deepEqual(
      tabs.map((t) => t.userContextId),
      [own, own],
      "and both tabs are in it (Behaviour 36)",
    );
    Assert.equal(
      ContextualIdentityService.getPublicIdentities().filter(
        (i) => WorkspaceStore.conversationOf(i.userContextId) === uid,
      ).length,
      1,
      "one container, not two",
    );
  } finally {
    AgentGate.disconnect(conn);
    forgetAgentConnection(conn);
    await WorkspaceStore.deleteConversationContainer(uid);
  }
});

// ctrl+b shift+d on the agent workspace empties it: its conversations' tabs close too, counted
// in the question, and their containers stay with their logins (V22).
addTidyTask(async function test_emptying_the_agent_workspace_closes_its_conversations_tabs() {
  const c = await ranTask([`${SHOP}?set=kept`]);
  const tab = await tabAt(`${SHOP}?set=kept`);
  const own = tab.userContextId;
  const shared = await sharedTab(`${SHOP}?shared`);
  /** @type {string[]} */
  const asked = [];
  /** @type {string[]} */
  const said = [];
  const answer = { yes: () => {} };
  const refused = closeWorkspace(
    window,
    WorkspaceStore.agentName ?? undefined,
    (question, onYes) => {
      asked.push(question);
      answer.yes = onYes;
    },
    (text) => said.push(text),
  );
  Assert.equal(refused, null, "it asks rather than refusing");
  Assert.ok(
    /^Close the 2 tabs of "/.test(asked[0] ?? ""),
    `the question counts the conversation's tab: ${asked}`,
  );
  answer.yes();
  await until(
    () => [tab, shared].every((t) => !t.isConnected || t.closing),
    "both tabs closed, the conversation's included",
  );
  Assert.deepEqual(said, [], "nothing refused");
  Assert.equal(WorkspaceStore.conversationContainer(c.uid), own, "its container stays");
  Assert.deepEqual(cookiesIn(own), ["kept"], "with its login");
});

// :agent forget all: every conversation goes, and every conversation's container with its tabs
// and cookies (Behaviour 40).
addTidyTask(async function test_forget_all_deletes_every_conversations_container() {
  const one = await ranTask([`${SHOP}?set=one`]);
  const first = await tabAt(`${SHOP}?set=one`);
  const two = await ranTask([`${SHOP}?set=two`]);
  const second = await tabAt(`${SHOP}?set=two`);
  const ucids = [first.userContextId, second.userContextId];
  Assert.notEqual(ucids[0], ucids[1], "a container each");
  chat().open({ focus: true });
  await until(() => chat().isOpen, "the window opened");
  const done = chat().forgetAll();
  const prompt = () => document.getElementById("vimma-rename")?.textContent ?? "";
  await until(
    () => /Delete all 2 agent conversations\? y\/N/.test(prompt()),
    `:agent forget all asks: ${prompt()}`,
  );
  await TestUtils.waitForTick();
  EventUtils.synthesizeKey("y");
  await done;
  await until(() => AgentChat.list().length === 0, "every conversation went");
  await until(
    () => ucids.every((u) => !ContextualIdentityService.getPublicIdentityFromId(u)),
    "and every conversation's container",
  );
  Assert.ok(
    [first, second].every((t) => !t.isConnected || t.closing),
    "with their tabs",
  );
  Assert.deepEqual(ucids.map(cookiesIn), [[], []], "and their cookies");
  Assert.equal(WorkspaceStore.conversationContainer(one.uid), null, "nothing named by one's id");
  Assert.equal(WorkspaceStore.conversationContainer(two.uid), null, "nor by two's");
});

// P on a tab of the user's own workspace: after the y/N it is reopened by its address in the
// conversation's container, so the user's login stays behind and the conversation's applies.
addTidyTask(async function test_p_from_a_user_workspace_reopens_signed_out_in_the_conversation() {
  const c = await ranTask([`${SHOP}?set=conv`]);
  const own = (await tabAt(`${SHOP}?set=conv`)).userContextId;
  const main = found(WorkspaceStore.definitions.workspaces.find((d) => d.name === "main"));
  const mine = /** @type {number} */ (main.userContextId ?? 0);
  const signIn = gBrowser.addTab(`${SHOP}?set=user`, {
    userContextId: mine,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(signIn.linkedBrowser);
  const tab = gBrowser.addTab(`${SHOP}?check`, {
    userContextId: mine,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser);
  Assert.equal(await sentCookie(tab), "sent: basket=user", "the user is signed in there");
  // The tab switch focuses the page when it ends, which closes a y/N question asked before then
  // (focus leaving the prompt answers no) and sends the y to the page. On the slower macOS
  // runner it could end after P asked (#1866), so P waits for it.
  await BrowserTestUtils.switchTab(gBrowser, tab);
  chat().open({ conversation: c.id, focus: false });
  await until(() => chat().isOpen, "the window opened");
  chat().give();
  const rename = () => document.getElementById("vimma-rename");
  const prompt = () => rename()?.textContent ?? "";
  await until(
    () => rename()?.hidden === false && /Move this tab to "/.test(prompt()),
    `P asks first: ${prompt()}`,
  );
  await TestUtils.waitForTick();
  Assert.ok(rename()?.hidden === false, "the question is still open for the y");
  EventUtils.synthesizeKey("y");
  await until(
    () => transcriptText(c.id).includes('you gave tab "Cookie shop" (reopened signed out)'),
    `the transcript says it was reopened signed out: ${transcriptText(c.id)}`,
  );
  Assert.ok(!tab.isConnected || tab.closing, "the user's tab is gone");
  const copy = () =>
    live().find(
      (t) => t.linkedBrowser.currentURI.spec === `${SHOP}?check` && AgentChat.ownerOf(t) === c.id,
    );
  await until(() => !!copy(), "the conversation's copy is at the same address");
  const fresh = found(copy());
  Assert.equal(fresh.userContextId, own, "the copy is in the conversation's container");
  await until(async () => (await sentCookie(fresh)).startsWith("sent:"), "the copy loaded");
  Assert.equal(
    await sentCookie(fresh),
    "sent: basket=conv",
    "with the conversation's login, not the user's (Behaviour 38)",
  );
  Assert.deepEqual(cookiesIn(mine), ["user"], "the user's login stays in their workspace");
});

// After a restart a conversation's tab is owned by none until its y: no other conversation
// reaches it, by listing or by its id (Behaviour 41).
addTidyTask(async function test_another_conversation_does_not_reach_a_restored_tab() {
  await ranTask([`${SHOP}?set=one`]);
  const tab = await tabAt(`${SHOP}?set=one`);
  const two = await ranTask([`${SHOP}?show`]);
  chat().close();
  AgentChat.reset();
  await AgentChat.restore();
  const back = found(AgentChat.list().find((x) => x.uid === two.uid));
  Assert.equal(AgentChat.ownerOf(tab), null, "after a restart no conversation owns it");
  const sent = await AgentChat.send(
    back.id,
    script([
      { call: "vimma_tabs", args: {} },
      { call: "vimma_open", args: { url: `${SHOP}?taken`, tab: idOf(tab) } },
      { call: "vimma_read_page", args: { tab: idOf(tab) } },
      { reply: "done" },
    ]),
  );
  Assert.deepEqual(sent, { started: true }, "the other conversation runs a task");
  const result = await AgentChat.done(back.id);
  const tools = result.messages.filter((m) => m.role === "tool").map((m) => JSON.stringify(m));
  Assert.equal(tools.length, 3, "each call has its result");
  Assert.ok(!tools[0].includes(idOf(tab)), `its listing leaves the tab out: ${tools[0]}`);
  Assert.ok(!tools[2].includes("basket=one"), `its read gets nothing of the page: ${tools[2]}`);
  Assert.equal(tab.linkedBrowser.currentURI.spec, `${SHOP}?set=one`, "nor loads into it");
  Assert.equal(AgentChat.ownerOf(tab), null, "and the tab stays no one's");
});

// Deleting a conversation whose tabs fill a window of their own: the window stays, with a new
// tab of the user's, rather than closing with them.
addTidyTask(async function test_a_window_of_only_the_conversations_tabs_keeps_a_new_tab() {
  const c = await ranTask([`${SHOP}?set=alone`]);
  const tab = await tabAt(`${SHOP}?set=alone`);
  const ucid = tab.userContextId;
  const win = await BrowserTestUtils.openNewBrowserWindow();
  try {
    const blank = found(win.gBrowser.tabs[0]);
    Assert.ok(win.gBrowser.adoptTab(tab, { selectTab: true }), "the tab moved to the window");
    BrowserTestUtils.removeTab(blank);
    await until(() => win.gBrowser.tabs.length === 1, "the window has the one tab");
    Assert.equal(win.gBrowser.tabs[0].userContextId, ucid, "the conversation's");
    await AgentChat.delete(c.id);
    Assert.ok(!win.closed, "the window stays open");
    const left = win.gBrowser.tabs.filter((t) => !t.closing);
    Assert.equal(left.length, 1, "with one tab");
    Assert.notEqual(found(left[0]).userContextId, ucid, "not in the deleted container");
    Assert.ok(
      !WorkspaceStore.isAgentContainer(found(left[0]).userContextId),
      "a tab of the user's",
    );
    Assert.ok(!ContextualIdentityService.getPublicIdentityFromId(ucid), "the container went");
  } finally {
    if (!win.closed) await BrowserTestUtils.closeWindow(win);
  }
});
