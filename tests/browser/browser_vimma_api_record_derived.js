/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 24, 27, 39 and 40, decision 12; security RA12
// and M89. A value the site derives is fetched fresh for each call and never kept: a recording
// of the fixture shop (head_vimma_api_record.js) describes where each comes from, a cookie or a
// field of a read's reply; a call of a kept write reads that cookie from the jar of the call's
// container, or makes that read itself in that container, read outside `only`, counted and
// logged as Vimma's own, and its value reaches no agent; the write's question names the read. A
// value that cannot be fetched sends nothing and is a tool error that says to use the pages, and
// it ends a standing allowance, which fetches the value again for each write it covers.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, shopAgentContainer, signInShop, signOutShop,
   shopDescription, withShopRecording, addShopTask, setShopDrift, openShop, shopCall,
   startShopRecording, untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

// A batch's and an allowance's writes are sent a second apart (behaviour 28).
requestLongerTimeout(2);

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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

/** The basket's write: its `X-CSRF-Token` is the `shop_csrf` cookie. */
const BASKET = "post-api-basket-items";
/** The favourites' write: its `X-Session-Token` is the one-use `csrfToken` of get-api-session. */
const FAVOURITE = "post-api-favourites";
/** The two writes kept, writes on; get-api-session, the token's read, is not in `only`. */
const ONLY = ["get-api-basket", BASKET, FAVOURITE];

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
 * The shop kept with ONLY (or `only`), writes on, and `lines` more of its file, with `config`
 * more of config.toml, for `task`; afterwards every grant, allowance, count and mark is gone, and
 * the shop answers as recorded. `description`: the kept description, the fixture's by default.
 * @param {{ config?: string, lines?: string, only?: string[],
 *   description?: ReturnType<typeof shopDescription> }} options
 * @param {() => Promise<void>} task
 */
async function withKeptShop(
  { config = "", lines = "", only = ONLY, description = shopDescription() },
  task,
) {
  await withShopRecording(config, async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    // The rates hold for every agent across tasks (agent-apis behaviour 47).
    ApiHost.rates.clear();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(description),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = [${only.map((id) => `"${id}"`).join(", ")}]\nwrite = true\n${lines}`,
    );
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept shop is in force");
    try {
      await task();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await setShopDrift("off");
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/**
 * An MCP agent's connection after its hello, under a grant made on a find answered `a`.
 * `call` resolves to the reply, with its result or its error.
 */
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
  const g = AgentGate.grants().find((x) => x.label?.client === "shop-agent");
  Assert.ok(g, "the agent holds a grant");
  return {
    c,
    conn: /** @type {{ conn: number | string }} */ (g).conn,
    /** @param {Record<string, unknown>} args */
    call: (args) => c.response(c.request("agent-api-call", { service: "shop", ...args })),
  };
}

/**
 * A conversation of the built-in agent with its own container, signed in to the shop as `user`
 * and under a grant; `call` resolves to its result or rejects with its error.
 * @param {string} name @param {string} user
 */
async function conversation(name, user) {
  const conn = `builtin:api-record-derived-${name}`;
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  /** @type {Parameters<typeof builtinHello>[1]} */
  const state = {};
  builtinHello(conn, state, { client: `built-in · ${name}` });
  AgentTabOwners.storedId(conn, uid);
  AgentGate.grantConnection(conn);
  const userContextId = WorkspaceStore.createConversationContainer(uid);
  Assert.notEqual(userContextId, shopAgentContainer(), "a container of its own");
  await signInShop(userContextId, user);
  return {
    conn,
    userContextId,
    /** @param {Record<string, unknown>} args */
    call: (args) =>
      /** @type {Promise<{ status: number, body: string }>} */ (
        runAgentCommand(conn, state, "agent-api-call", { service: "shop", ...args })
      ),
    async close() {
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(userContextId);
      await WorkspaceStore.deleteConversationContainer(uid);
    },
  };
}

/** The waiting question of `conn`, once there is one. @param {number | string} conn */
async function questionOf(conn) {
  await until(() => AgentGate.waiting.some((q) => q.conn === conn), "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting.find((q) => q.conn === conn));
}

/** @param {AskedQuestion} q */
const textOf = (q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

/** A write to the basket. @param {number} product */
const basket = (product) => ({ operation: BASKET, body: { product, quantity: 1 } });
/** A write to the favourites. @param {number} product */
const favourite = (product) => ({ operation: FAVOURITE, body: { product } });

/** The shop's API requests so far as `METHOD path user header status`, oldest first. */
async function seen() {
  return (await shopLog()).map(
    (e) => `${e.method} ${e.path} ${e.user} ${e.csrf || e.token || "-"} ${e.status}`,
  );
}

/** The shop's anti-forgery cookie in the container `userContextId`, removed alone. */
function removeCsrfCookie(/** @type {number} */ userContextId) {
  for (const c of Services.cookies.getCookiesFromHost("example.com", { userContextId })) {
    if (c.name === "shop_csrf") {
      Services.cookies.remove(c.host, c.name, c.path, c.originAttributes);
    }
  }
}

// RA12 (the recording's half): a recording of the shop's pages describes the basket's header as
// the cookie it echoes and the favourites' as the field of the session's reply, by name alone.
addShopTask(async function a_recording_describes_where_each_derived_value_comes_from() {
  await withShopRecording("", async () => {
    await installShop();
    await signInShop(shopAgentContainer(), "ann");
    const shop = await openShop();
    await startShopRecording(shop);
    for (const [fn, args] of /** @type {[string, unknown[]][]} */ ([
      ["addToBasket", [1, 2]],
      ["addToBasket", [2, 1]],
      ["favourite", [3]],
      ["favourite", [4]],
    ])) {
      Assert.equal((await shopCall(shop, fn, args)).status, 200, `the page's ${fn} is answered`);
    }
    ApiRecorder.stop();
    const { description } = await untilShopStopped();
    const derivedOf = (/** @type {string} */ id) =>
      description.operations.find((/** @type {{ id: string }} */ o) => o.id === id)?.derived;
    Assert.deepEqual(derivedOf(BASKET), [
      { header: "X-CSRF-Token", from: { cookie: "shop_csrf" } },
    ]);
    Assert.deepEqual(derivedOf(FAVOURITE), [
      { header: "X-Session-Token", from: { operation: "get-api-session", field: "csrfToken" } },
    ]);
    const text = JSON.stringify(description);
    for (const value of ["ann-csrf", "tok-0000"]) {
      Assert.ok(!text.includes(value), `the description holds no value: ${value}`);
    }
  });
});

// Behaviours 24 and 27: the basket's anti-forgery header is the cookie of the call's container,
// read from its jar for this one write: the agent workspace's for an MCP agent, the
// conversation's own for a conversation, and no other's.
addShopTask(async function a_cookie_value_comes_from_the_jar_of_each_callers_container() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const one = await conversation("one", "bob");
    try {
      const pending = agent.call(basket(1));
      const q = await questionOf(agent.conn);
      Assert.ok(!textOf(q).includes("token from"), "a cookie needs no read to be named");
      Assert.deepEqual(await seen(), [], "nothing is sent before the yes");
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.result?.status, 200, "the shop's checks passed");
      Assert.ok(!String(r.result?.body).includes("ann-csrf"), "the value reaches no agent");
      const mine = one.call(basket(2));
      AgentGate.answer((await questionOf(one.conn)).id, { kind: "once" });
      Assert.equal((await mine).status, 200);
      Assert.deepEqual(await seen(), [
        "POST /api/basket/items ann ann-csrf 200",
        "POST /api/basket/items bob bob-csrf 200",
      ]);
    } finally {
      agent.c.close();
      await one.close();
    }
  });
});

// Behaviour 27, decision 12, RA12: the favourites' token comes from a read outside `only`, which
// Vimma makes after the yes in the call's container, fresh for each write; it counts as a read
// towards the day's cap, is a `:mcp log` row of Vimma's own, and neither its reply nor the token
// reaches the agent; the write's question names the read.
addShopTask(async function a_token_from_a_read_is_fetched_fresh_in_each_callers_container() {
  await withKeptShop({ config: "[mcp]\nrecorded_reads_per_day = 3\n" }, async () => {
    const start = Date.now();
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const one = await conversation("one", "bob");
    try {
      const pending = agent.call(favourite(3));
      const q = await questionOf(agent.conn);
      Assert.stringContains(
        textOf(q),
        "wants to send a request with the agent workspace's sign-in on example.com: shop → " +
          "POST https://example.com/api/favourites  product 3 · with a token from get-api-session",
      );
      Assert.deepEqual(await seen(), [], "nothing is read or sent before the yes");
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error, undefined, "the write went through");
      Assert.equal(r.result?.status, 200);
      Assert.ok(!String(r.result?.body).includes("tok-"), "the token reaches no agent");
      const mine = one.call(favourite(4));
      const theirs = await questionOf(one.conn);
      Assert.stringContains(textOf(theirs), "with this conversation's sign-in on example.com");
      Assert.stringContains(textOf(theirs), "· with a token from get-api-session");
      AgentGate.answer(theirs.id, { kind: "once" });
      Assert.equal((await mine).status, 200);
      // A second write of the agent reads a token again: the first was spent.
      const again = agent.call(favourite(5));
      AgentGate.answer((await questionOf(agent.conn)).id, { kind: "once" });
      Assert.equal((await again).result?.status, 200);
      Assert.deepEqual(await seen(), [
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000001 200",
        "GET /api/session bob - 200",
        "POST /api/favourites bob tok-00000002 200",
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000003 200",
      ]);
      // Each read counted towards the day's cap of reads, which three filled.
      Assert.ok(ApiHost.recordedOver("shop", "read", 3), "three reads counted");
      Assert.equal(ApiHost.recordedOver("shop", "read", 4), null, "and no more");
      const rows = AgentGate.log.filter(
        (/** @type {GateLogRow} */ e) =>
          e.at >= start && e.tool === "vimma_api_call" && e.detail.includes("Vimma's own"),
      );
      Assert.deepEqual(
        rows.map((/** @type {GateLogRow} */ e) => [e.client, e.detail, e.outcome, e.why]),
        [
          [
            "shop-agent",
            "shop GET https://example.com/api/session · Vimma's own read, for a value " +
              `${FAVOURITE} sends`,
            "replied",
            "200",
          ],
          [
            "built-in · one",
            "shop GET https://example.com/api/session · Vimma's own read, for a value " +
              `${FAVOURITE} sends`,
            "replied",
            "200",
          ],
          [
            "shop-agent",
            "shop GET https://example.com/api/session · Vimma's own read, for a value " +
              `${FAVOURITE} sends`,
            "replied",
            "200",
          ],
        ].reverse(),
        "a row of Vimma's own for each read, newest first",
      );
      // Over the day's cap of reads, a write that needs a read is busy before anything is asked
      // (behaviour 24, step 1), and nothing is sent.
      const waiting = AgentGate.waiting.length;
      const busy = await agent.call(favourite(6));
      Assert.equal(busy.error?.reason, "busy", "the read it needs is over the cap");
      Assert.equal(AgentGate.waiting.length, waiting, "nothing asked");
      Assert.stringContains(busy.error?.message ?? "", "recorded_reads_per_day");
      Assert.equal((await seen()).length, 6, "nothing more was sent");
    } finally {
      agent.c.close();
      await one.close();
    }
  });
});

// Behaviours 24 and 43, M87: while the file says `shared_sign_in = true`, a conversation's write
// is made in the agent workspace's own container, and so are its cookie and its read; the
// conversation's own sign-in is not used.
addShopTask(async function under_a_shared_sign_in_the_values_come_from_the_agent_workspace() {
  await withKeptShop({ lines: "shared_sign_in = true\n" }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const one = await conversation("one", "bob");
    try {
      const pending = one.call(favourite(1));
      const q = await questionOf(one.conn);
      Assert.stringContains(textOf(q), "with the agent workspace's sign-in on example.com");
      AgentGate.answer(q.id, { kind: "once" });
      Assert.equal((await pending).status, 200);
      const basketed = one.call(basket(2));
      AgentGate.answer((await questionOf(one.conn)).id, { kind: "once" });
      Assert.equal((await basketed).status, 200);
      Assert.deepEqual(await seen(), [
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000001 200",
        "POST /api/basket/items ann ann-csrf 200",
      ]);
    } finally {
      await one.close();
    }
  });
});

// Behaviour 27, RA12: a value that cannot be fetched sends nothing, and the tool error says to
// use the pages: a source read that fails, and a cookie the container no longer holds.
addShopTask(async function a_value_that_cannot_be_fetched_sends_nothing() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      await setShopDrift("status", { code: 500, path: "/api/session" });
      const pending = agent.call(favourite(3));
      AgentGate.answer((await questionOf(agent.conn)).id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error?.code, "failed");
      Assert.equal(
        r.error?.message,
        "shop: X-Session-Token (field csrfToken of get-api-session) could not be fetched; " +
          "nothing was sent: use the site's pages",
      );
      Assert.deepEqual(await seen(), ["GET /api/session ann - 500"], "the write was not sent");
      await setShopDrift("off");
      removeCsrfCookie(shopAgentContainer());
      const cookie = agent.call(basket(1));
      AgentGate.answer((await questionOf(agent.conn)).id, { kind: "once" });
      const c = await cookie;
      Assert.equal(
        c.error?.message,
        "shop: X-CSRF-Token (cookie shop_csrf) could not be fetched; nothing was sent: use " +
          "the site's pages",
      );
      Assert.equal((await seen()).length, 1, "nothing more was sent");
    } finally {
      agent.c.close();
    }
  });
});

// Behaviours 39 and 40, M89: a write a standing allowance covers fetches its token again, and a
// covered write whose token cannot be fetched ends the allowance, so the next write asks.
addShopTask(async function an_allowance_fetches_each_token_and_ends_when_it_cannot() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const first = agent.call(favourite(1));
      AgentGate.answer((await questionOf(agent.conn)).id, { kind: "more" });
      Assert.equal((await first).result?.status, 200);
      const asked = AgentGate.waiting.length;
      Assert.equal((await agent.call(favourite(2))).result?.status, 200, "covered");
      Assert.equal(AgentGate.waiting.length, asked, "it ran without a question");
      await setShopDrift("status", { code: 500, path: "/api/session" });
      const failed = await agent.call(favourite(3));
      Assert.stringContains(failed.error?.message ?? "", "could not be fetched");
      Assert.equal(AgentGate.waiting.length, asked, "the failed one was covered, unasked");
      Assert.deepEqual(AgentGate.writeAllowances(), [], "and it ended the allowance");
      await setShopDrift("off");
      const next = agent.call(favourite(4));
      const q = await questionOf(agent.conn);
      AgentGate.answer(q.id, { kind: "once" });
      Assert.equal((await next).result?.status, 200, "the next write asked");
      Assert.deepEqual(await seen(), [
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000001 200",
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000002 200",
        "GET /api/session ann - 500",
        "GET /api/session ann - 200",
        // The shop's drift answered the third read with a 500 after it made its token.
        "POST /api/favourites ann tok-00000004 200",
      ]);
    } finally {
      agent.c.close();
    }
  });
});

// Behaviour 39, agent-apis behaviour 48: the site's back-off on the read for a token is `busy`,
// sends nothing and leaves the standing allowance as it was.
addShopTask(async function a_back_off_on_the_tokens_read_is_busy_and_keeps_the_allowance() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const first = agent.call(favourite(1));
      AgentGate.answer((await questionOf(agent.conn)).id, { kind: "more" });
      Assert.equal((await first).result?.status, 200);
      await setShopDrift("status", { code: 429, retry: 30, path: "/api/session" });
      const asked = AgentGate.waiting.length;
      const busy = await agent.call(favourite(2));
      Assert.equal(busy.error?.reason, "busy", "the site asked Vimma to wait");
      Assert.equal(AgentGate.waiting.length, asked, "covered, so nothing was asked");
      Assert.equal(AgentGate.writeAllowances().length, 1, "and the allowance stays");
      Assert.deepEqual(await seen(), [
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000001 200",
        "GET /api/session ann - 429",
      ]);
    } finally {
      agent.c.close();
    }
  });
});

// Behaviours 26 and 27: a batch asks once, naming the read for each write that needs it, and
// each of its writes is sent with a token read for it alone.
addShopTask(async function a_batch_reads_a_token_for_each_of_its_writes() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const pending = agent.call({ calls: [favourite(1), basket(2), favourite(3)] });
      const q = await questionOf(agent.conn);
      Assert.stringContains(
        textOf(q),
        "1. POST https://example.com/api/favourites  product 1 · with a token from " +
          "get-api-session · 2. POST https://example.com/api/basket/items  product 2, " +
          "quantity 1 · 3. POST",
      );
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error, undefined, "the batch went through");
      Assert.ok(!JSON.stringify(r.result).includes("tok-"), "no token reaches the agent");
      Assert.deepEqual(await seen(), [
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000001 200",
        "POST /api/basket/items ann ann-csrf 200",
        "GET /api/session ann - 200",
        "POST /api/favourites ann tok-00000002 200",
      ]);
    } finally {
      agent.c.close();
    }
  });
});

// Behaviour 63, decision 41, RA17: a parameter derived as a header is. The basket of the shop's
// second form lives at its own address, a UUID a read gives; its store and form key are cookies.

/** The basket's id read. */
const CART = "get-api-cart";
/** A line added to the basket at its own address. */
const LINES = "post-api-carts-p1-lines";
/** ann's and bob's basket ids (file_vimma_api_record_shop.sjs CARTS). */
const ANN_CART = "c0ffee00-a11e-4a11-8a11-0000000a11a1";
const BOB_CART = "c0ffee00-b0b0-4b0b-8b0b-0000000b0b0b";

/** The fixture's description with the basket's read and its line write, as a recording made it. */
function cartDescription() {
  const d = shopDescription();
  const base = /** @type {ShopRecordedOperation} */ (d.operations.find((o) => o.id === BASKET));
  d.operations.push(
    {
      ...base,
      id: CART,
      read: true,
      method: "GET",
      path: "/api/cart",
      headers: [],
      body: null,
      reply: { cartId: "string", count: "number" },
      replyAlways: ["cartId", "count"],
      derived: [],
    },
    {
      ...base,
      id: LINES,
      path: "/api/carts/{p1}/lines",
      query: ["store"],
      headers: [],
      body: {
        type: "json",
        fields: { form_key: "string", product: "number", quantity: "number" },
      },
      reply: { cart: "string", count: "number" },
      replyAlways: ["cart", "count"],
      derived: [],
      derivedParams: [
        { in: "path", name: "p1", from: { operation: CART, field: "cartId" } },
        { in: "query", name: "store", from: { cookie: "shop_store" } },
        { in: "body", name: "form_key", from: { cookie: "shop_form" } },
      ],
    },
  );
  d.operations.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return d;
}

/** A line for the basket, its id, store and form key left to Vimma. @param {number} product */
const cartLine = (product) => ({ operation: LINES, body: { product, quantity: 1 } });

/** The shop's API requests so far as `METHOD host path?query user status`, oldest first. */
async function cartSeen() {
  return (await shopLog()).map(
    (e) => `${e.method} ${e.host} ${e.path}${e.query ? `?${e.query}` : ""} ${e.user} ${e.status}`,
  );
}

// Recording: three lines added to the basket describe its id in the path as the field of the
// basket's read, and the store and the form key as the cookies they echo, by name alone.
addShopTask(async function a_recording_derives_the_baskets_id_and_its_cookies() {
  await withShopRecording("", async () => {
    await installShop();
    await signInShop(shopAgentContainer(), "ann");
    const shop = await openShop();
    await startShopRecording(shop);
    for (const product of [1, 2, 3]) {
      const r = await shopCall(shop, "addCartLine", [product, 1]);
      Assert.equal(r.status, 200, `the page's line ${product} is answered`);
    }
    ApiRecorder.stop();
    const { description } = await untilShopStopped();
    const lines = description.operations.find((/** @type {{ id: string }} */ o) => o.id === LINES);
    Assert.equal(lines?.path, "/api/carts/{p1}/lines");
    Assert.deepEqual(lines?.derivedParams, [
      { in: "path", name: "p1", from: { operation: CART, field: "cartId" } },
      { in: "query", name: "store", from: { cookie: "shop_store" } },
      { in: "body", name: "form_key", from: { cookie: "shop_form" } },
    ]);
    const text = JSON.stringify(description);
    for (const value of [ANN_CART, "ann-store-k204", "ann-form-key-7Q"]) {
      Assert.ok(!text.includes(value), `the description holds no value: ${value}`);
    }
  });
});

// Behaviours 24 and 63, RA17: under a grant, the basket's id is read, and the store and form key
// taken from the jar, in each caller's own container, before the write's question, which shows
// the request whole and names the read; nothing is written before the yes, no value reaches the
// agent, also where the reply echoes it, and every request stays on the shop's host.
addShopTask(async function under_a_grant_the_parameters_are_fetched_before_the_question() {
  await withKeptShop({ only: [LINES], description: cartDescription() }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const one = await conversation("cart", "bob");
    try {
      const pending = agent.call(cartLine(1));
      const q = await questionOf(agent.conn);
      Assert.stringContains(
        textOf(q),
        "wants to send a request with the agent workspace's sign-in on example.com: shop → " +
          `POST https://example.com/api/carts/${ANN_CART}/lines?store=ann-store-k204  ` +
          'product 1, quantity 1, form_key "ann-form-key-7Q" · with p1 from get-api-cart',
      );
      Assert.deepEqual(
        await cartSeen(),
        ["GET example.com /api/cart ann 200"],
        "the read was made before the question, and nothing was written",
      );
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error, undefined, "the write went through");
      Assert.equal(r.result?.status, 200);
      const told = JSON.stringify(r.result);
      for (const value of [ANN_CART, "ann-store-k204", "ann-form-key-7Q"]) {
        Assert.ok(!told.includes(value), `no fetched value reaches the agent: ${value}`);
      }
      const mine = one.call(cartLine(2));
      const theirs = await questionOf(one.conn);
      Assert.stringContains(textOf(theirs), `/api/carts/${BOB_CART}/lines?store=bob-store-k204`);
      Assert.stringContains(
        textOf(theirs),
        'form_key "bob-form-key-7Q" · with p1 from get-api-cart',
      );
      AgentGate.answer(theirs.id, { kind: "once" });
      const bob = await mine;
      Assert.equal(bob.status, 200);
      Assert.ok(!bob.body.includes(BOB_CART), "nor the conversation's model");
      Assert.deepEqual(await cartSeen(), [
        "GET example.com /api/cart ann 200",
        `POST example.com /api/carts/${ANN_CART}/lines?store=ann-store-k204 ann 200`,
        "GET example.com /api/cart bob 200",
        `POST example.com /api/carts/${BOB_CART}/lines?store=bob-store-k204 bob 200`,
      ]);
    } finally {
      agent.c.close();
      await one.close();
    }
  });
});

// Behaviour 63, M1, RA8: without a grant nothing is fetched: the call is refused after the
// question every command asks, as a wrong argument is, and says to pass the parameters.
addShopTask(async function without_a_grant_a_left_out_parameter_is_refused() {
  await withKeptShop({ only: [LINES], description: cartDescription() }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    try {
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const pending = c.response(c.request("agent-api-call", { service: "shop", ...cartLine(1) }));
      await until(() => AgentGate.waiting.length > 0, "the command's question");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error?.code, "invalid-args");
      Assert.equal(
        r.error?.message,
        `${LINES} needs p1, store and form_key, which Vimma fetches from the site only for an ` +
          "agent the user allowed with a grant: pass them, or use the site's pages; nothing " +
          "was sent",
      );
      Assert.deepEqual(await cartSeen(), [], "nothing was read or sent");
    } finally {
      c.close();
    }
  });
});

// Behaviours 24 and 63: the request the question showed is the one sent, so a check that fails
// after the yes (here the sign-in, gone while the question waited) sends nothing.
addShopTask(async function a_check_that_fails_after_the_yes_sends_nothing() {
  await withKeptShop({ only: [LINES], description: cartDescription() }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const pending = agent.call(cartLine(1));
      const q = await questionOf(agent.conn);
      signOutShop(shopAgentContainer());
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error?.code, "failed");
      Assert.stringContains(r.error?.message ?? "", "sign in");
      Assert.deepEqual(await cartSeen(), ["GET example.com /api/cart ann 200"], "no write");
    } finally {
      agent.c.close();
    }
  });
});

// Behaviours 26 and 63: a batch fetches each request's parameters before its one question,
// which shows each request whole.
addShopTask(async function a_batch_fetches_for_each_request_before_its_question() {
  await withKeptShop({ only: [LINES], description: cartDescription() }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    try {
      const pending = agent.call({ calls: [cartLine(1), cartLine(2)] });
      const q = await questionOf(agent.conn);
      Assert.stringContains(
        textOf(q),
        `1. POST https://example.com/api/carts/${ANN_CART}/lines?store=ann-store-k204  ` +
          'product 1, quantity 1, form_key "ann-form-key-7Q" · with p1 from get-api-cart · ' +
          `2. POST https://example.com/api/carts/${ANN_CART}/lines?store=ann-store-k204  ` +
          'product 2, quantity 1, form_key "ann-form-key-7Q" · with p1 from get-api-cart',
      );
      Assert.deepEqual(await cartSeen(), [
        "GET example.com /api/cart ann 200",
        "GET example.com /api/cart ann 200",
      ]);
      AgentGate.answer(q.id, { kind: "once" });
      const r = await pending;
      Assert.equal(r.error, undefined, "the batch went through");
      Assert.ok(!JSON.stringify(r.result).includes(ANN_CART), "no value reaches the agent");
      Assert.equal((await cartSeen()).filter((l) => l.startsWith("POST")).length, 2);
    } finally {
      agent.c.close();
    }
  });
});
