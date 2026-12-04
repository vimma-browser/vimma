/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 29, decision 14 (security RA11). A read of the
// kept fixture shop (head_vimma_api_record.js) whose reply is not JSON, lacks a field the shape
// holds or reports an unknown persisted query marks its operation stale at once; three replies
// of another status class in a row mark it; one JSON 404 goes back to the agent and marks
// nothing; a 401 says where to sign in, by the call's container, and marks nothing. A stale
// operation is refused before anything is sent, and `:api` says `stale` with the count.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, setShopDrift, shopAgentContainer, signInShop, signOutShop,
   shopDescription, withShopRecording, addShopTask -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { apiItems } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/api-list.mjs");
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

const PRODUCT = "get-api-products-p1";
const SEARCH = "query-SearchProducts";
const STALE_FILE = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-stale.json");

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** The session-only denies a recorded call leaves on the shop's origin, in any container. */
function clearDenies() {
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === SHOP_ORIGIN
    ) {
      Services.perms.removePermission(p);
    }
  }
}
registerCleanupFunction(clearDenies);

/**
 * The shop kept with its reads, the agent workspace signed in, for `task` with an MCP agent
 * under a grant; afterwards every grant, count and mark is gone.
 * @param {(c: Client) => Promise<void>} task
 */
async function withStaleShop(task) {
  await withShopRecording("", async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(shopDescription()),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = ["${PRODUCT}", "get-api-search", "get-api-basket", "${SEARCH}"]\nwrite = false\n`,
    );
    await ConfigHost.reload();
    await signInShop(shopAgentContainer(), "ann");
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    try {
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const id = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the find asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(id);
      await task(c);
    } finally {
      c.close();
      await setShopDrift("off");
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/**
 * A read of the shop by `c`.
 * @param {Client} c @param {string} operation @param {Record<string, unknown>} [args]
 */
const read = (c, operation, args = {}) =>
  c.call("agent-api-call", { service: "shop", operation, args });
const productRead = (/** @type {Client} */ c) => read(c, PRODUCT, { p1: "1" });

/** The kept shop's row in `:api`. */
async function shopRow() {
  const items = apiItems(await ApiHost.list());
  return items.find((i) => i.display === "shop")?.detail ?? "";
}

// Behaviour 29: a reply that is not JSON, a missing field and an unknown persisted query each
// mark the operation stale at once; the call that found it is the stale tool error, the next is
// refused before anything is sent, and `:api` says so with the count.
addShopTask(async function each_drift_signal_marks_the_operation_stale() {
  await withStaleShop(async (c) => {
    await setShopDrift("html", { path: "/api/products" });
    let r = await productRead(c);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", `${PRODUCT} of shop no longer matches the site`);
    const sent = (await shopLog()).length;
    r = await productRead(c);
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site");
    Assert.equal((await shopLog()).length, sent, "a stale operation sends nothing");
    // Another operation still goes.
    Assert.equal((await read(c, "get-api-search", { q: "oat" })).result?.status, 200);

    await setShopDrift("field", { path: "/api/basket" });
    r = await read(c, "get-api-basket");
    Assert.stringContains(r.error?.message ?? "", "get-api-basket of shop no longer matches");

    await setShopDrift("pq");
    r = await c.call("agent-api-call", {
      service: "shop",
      operation: SEARCH,
      body: { term: "oat", first: 2 },
    });
    Assert.stringContains(r.error?.message ?? "", `${SEARCH} of shop no longer matches`);

    Assert.stringContains(await shopRow(), "stale (3 operations)");
    // Kept in the profile across restarts: ids only, with the description they were made under.
    const ids = ["get-api-basket", PRODUCT, SEARCH].sort();
    /** @type {{ shop?: { ids: string[], description: unknown } }} */
    let kept = {};
    await until(async () => {
      kept = await IOUtils.readJSON(STALE_FILE()).catch(() => ({}));
      return kept.shop?.ids.length === ids.length;
    }, "the marks are written");
    Assert.deepEqual(kept.shop?.ids, ids);
    Assert.equal(typeof kept.shop?.description, "string");
  });
});

// Behaviour 29, decision 14: one JSON 404 goes back to the agent and marks nothing; two replies
// of another class then one of the recorded class mark nothing; three in a row mark it.
addShopTask(async function three_replies_of_another_class_in_a_row_mark_it() {
  await withStaleShop(async (c) => {
    // Product 15 has a path but no product: a JSON 404, as for a wrong id.
    let r = await read(c, PRODUCT, { p1: "15" });
    Assert.equal(r.result?.status, 404, "returned to the agent");
    r = await read(c, PRODUCT, { p1: "16" });
    Assert.equal(r.result?.status, 404);
    r = await productRead(c);
    Assert.equal(r.result?.status, 200, "the recorded class starts the count again");
    for (const id of ["15", "16"]) {
      Assert.equal((await read(c, PRODUCT, { p1: id })).result?.status, 404);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "two in a row mark nothing");
    r = await read(c, PRODUCT, { p1: "17" });
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site", "the third does");
    Assert.stringContains(await shopRow(), "stale (1 operation)");
  });
});

// Behaviour 29: a 401 or 403 is a sign-in matter, never drift: it says where to sign in, by the
// call's container, and three of them mark nothing.
addShopTask(async function a_401_says_where_to_sign_in_and_marks_nothing() {
  await withStaleShop(async (c) => {
    await setShopDrift("status", { code: 401, path: "/api/basket" });
    for (let i = 0; i < 3; i++) {
      const r = await read(c, "get-api-basket");
      Assert.equal(
        r.error?.message,
        "shop: the site answered 401: sign in on the site's pages in the agent workspace, " +
          "then call again",
      );
    }
    Assert.ok(!(await shopRow()).includes("stale"), "nothing is stale");
    // A conversation's call made in its own container says so.
    const conn = "builtin:api-record-stale";
    const uid = Services.uuid.generateUUID().toString().slice(1, -1);
    /** @type {Parameters<typeof builtinHello>[1]} */
    const state = {};
    builtinHello(conn, state, { client: "built-in · stale" });
    AgentTabOwners.storedId(conn, uid);
    AgentGate.grantConnection(conn);
    const own = WorkspaceStore.createConversationContainer(uid);
    try {
      await signInShop(own, "bob");
      await Assert.rejects(
        runAgentCommand(conn, state, "agent-api-call", {
          service: "shop",
          operation: "get-api-basket",
        }),
        /sign in on the site's pages in this conversation, then call again/,
      );
    } finally {
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(own);
      await WorkspaceStore.deleteConversationContainer(uid);
    }
  });
});
