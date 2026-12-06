/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 71 and decision 60; security RA23. A parameter
// whose value the site's page took from its own page storage: a recording of the fixture shop's
// visitor search (head_vimma_api_record.js) describes the storage entry's key, its field and the
// page's host, never the value; a call reads the entry from that page in the call's container,
// sends it only to the operation's own host, and tells the agent nothing of it. Without that
// page open in the container, nothing is sent and the error says to open it.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global installShop, shopLog, shopAgentContainer, shopOtherContainer, signInShop,
   shopDescription, withShopRecording, addShopTask, openShop, shopCall, startShopRecording,
   untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

/** The visitor search, which wants the page storage's session id. */
const VISITOR = "get-api-visitor-search";
/** Where the shop's page keeps it: the `id` of its `sessions.grs` entry. */
const FROM = { storage: "sessions.grs", host: "example.com", field: "id" };

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** The session-only denies a recorded call leaves on the shop's origin, in any container. */
function clearDenies() {
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === "https://example.com"
    ) {
      Services.perms.removePermission(p);
    }
  }
}
registerCleanupFunction(clearDenies);

/** The fixture's description with the visitor search, as a recording of three searches made it. */
function visitorDescription() {
  const d = shopDescription();
  const base = /** @type {ShopRecordedOperation} */ (d.operations.find((o) => o.read));
  d.operations.push({
    ...base,
    id: VISITOR,
    read: true,
    method: "GET",
    path: "/api/visitor/search",
    query: ["q", "sessionId"],
    headers: [],
    body: null,
    reply: { items: "array", total: "number" },
    replyAlways: ["items", "total"],
    derived: [],
    derivedParams: [{ in: "query", name: "sessionId", from: FROM }],
  });
  d.operations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return d;
}

/**
 * The shop kept with the visitor search alone in `only`, for `task`; afterwards every grant,
 * count and mark is gone.
 * @param {() => Promise<void>} task
 */
async function withKeptShop(task) {
  await withShopRecording("", async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(visitorDescription()),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "search products"\n` +
        `only = ["${VISITOR}"]\n`,
    );
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept shop is in force");
    try {
      await task();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/** An MCP agent's connection under a grant; `call` resolves to the reply. */
async function grantedAgent() {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "shop-agent" } });
  const id = c.request("agent-api-find", {});
  await until(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
  return {
    c,
    /** @param {Record<string, unknown>} args */
    call: (args) => c.response(c.request("agent-api-call", { service: "shop", ...args })),
  };
}

/** The page storage session id of the shop's page in `tab`, made as the page makes it. */
function pageSession(/** @type {MozTabbrowserTab} */ tab) {
  return SpecialPowers.spawn(tab.linkedBrowser, [], () => content.wrappedJSObject.visitorSession());
}

/** The visitor searches the shop saw so far, as `path?query status`. */
async function visitorSeen() {
  return (await shopLog())
    .filter((e) => e.path === "/api/visitor/search")
    .map((e) => `${e.path}?${e.query} ${e.status}`);
}

// Behaviour 71: three searches that sent the page storage's session id describe its key, its
// field and the page's host, never the value, which is not kept either.
addShopTask(async function a_recording_derives_the_session_id_from_page_storage() {
  await withShopRecording("", async () => {
    await installShop();
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["milk", "bread", "oat"]) {
      const r = await shopCall(shop, "visitorSearch", [q]);
      Assert.equal(r.status, 200, `the page's search for ${q} is answered`);
    }
    const value = await pageSession(shop);
    ApiRecorder.stop();
    const { description, constants } = await untilShopStopped();
    const op = description.operations.find((/** @type {{ id: string }} */ o) => o.id === VISITOR);
    Assert.deepEqual(op?.derivedParams, [{ in: "query", name: "sessionId", from: FROM }]);
    Assert.ok(!JSON.stringify(description).includes(value), "the description holds no value");
    Assert.ok(!JSON.stringify(constants).includes(value), "nor the kept values");
  });
});

// Behaviour 71, RA23: under a grant the value is read from the shop's page in the agent
// workspace's container, sent to the operation's own host, and never told to the agent; the
// same page in another container, with another id, is not read.
addShopTask(async function a_call_reads_the_value_from_the_sites_page_in_its_container() {
  await withKeptShop(async () => {
    await signInShop(shopAgentContainer(), "ann");
    const other = await openShop({ userContextId: shopOtherContainer("personal") });
    const theirs = await pageSession(other);
    const shop = await openShop();
    const value = await pageSession(shop);
    Assert.notEqual(value, theirs, "each container keeps its own session id");
    const agent = await grantedAgent();
    try {
      const r = await agent.call({ operation: VISITOR, args: { q: "milk" } });
      Assert.equal(r.error, undefined, "the search went through without a question");
      Assert.equal(r.result?.status, 200);
      Assert.ok(!JSON.stringify(r).includes(value), "the value reaches no agent");
      Assert.deepEqual(await visitorSeen(), [`/api/visitor/search?q=milk&sessionId=${value} 200`]);
    } finally {
      agent.c.close();
    }
  });
});

// Behaviour 71: with no page of the site open in the call's container, there is nothing to read
// the entry from, so nothing is sent and the error says to open the site's page first.
addShopTask(async function without_the_sites_page_open_nothing_is_sent() {
  await withKeptShop(async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const r = await agent.call({ operation: VISITOR, args: { q: "milk" } });
      Assert.equal(r.error?.code, "failed");
      Assert.stringContains(
        r.error?.message ?? "",
        "sessionId (field id of page storage sessions.grs on example.com) could not be fetched: " +
          "open https://example.com in the agent workspace first, or pass it",
      );
      Assert.deepEqual(await visitorSeen(), [], "nothing was sent");
    } finally {
      agent.c.close();
    }
  });
});
