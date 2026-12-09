/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md behaviour 61, decision 40, Delivery 7.3; security RA16. The
// fixture shop's store search answers 409 "Client version is too old" without its script's build
// header and 400 without a store, as real shops do. The user records it while the page searches,
// an agent proposes the search, and `k` (or `t`) keeps the two values the page sent every time.
// The agent then leaves both out of its call, and Vimma sends them: the call succeeds. An agent's
// own store id is sent as it is, a redirect to another site is not followed, and nothing Vimma
// tells the agent holds either value.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global installShop, signInShop, openShop, shopCall, shopLog, addShopTask, shopAgentContainer,
   withShopRecording, untilShopStopped, startShopRecording -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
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
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);

// A task that fails before its end leaves no grant to the next file.
registerCleanupFunction(() => AgentGate.revoke());

const PURPOSE = "weekly groceries";
const SEARCH = "get-api-store-search";
/** The two values the shop's page sends every time, which no text to an agent may hold. */
const KEPT = ["K204", "25104"];

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** The agent question line's text while it is shown, else "". */
const agentLineText = () => {
  const el = document.getElementById("vimma-agent-prompt");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/**
 * Records the shop while its page searches three times with its build header and store, and
 * stops: the seen list holds the search and the two values.
 */
async function recordStoreSearches() {
  const shop = await openShop();
  await startShopRecording(shop);
  for (const q of ["oat", "rye", "tea"]) {
    Assert.equal((await shopCall(shop, "storeSearch", [q])).status, 200, `the page's ${q}`);
  }
  await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
  ApiRecorder.stop();
  const seen = await untilShopStopped();
  Assert.deepEqual(
    seen.constants,
    { headers: [["X-Shop-Build", "25104"]], defaults: [["storeId", "K204"]], more: 0 },
    "the build header and the store are kept with the seen list",
  );
}

/**
 * An agent with a grant, connected over the control socket.
 * @returns {Promise<Client>}
 */
async function grantedAgent() {
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "shop-agent" } });
  const listId = c.request("agent-api-find", {});
  await until(() => AgentGate.waiting.length > 0, "the first call asks");
  AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(listId);
  return c;
}

/**
 * The agent proposes the store search (or the operations `only`), and `key` answers the
 * question; the question's text.
 * @param {Client} c @param {"k" | "t"} key @param {string[]} [only]
 */
async function proposeSearch(c, key, only = [SEARCH]) {
  const id = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only });
  await until(() => AgentGate.waiting.length > 0, "the proposal waits");
  AgentUi.answer(window);
  await until(() => agentLineText() !== "", "the question line opens");
  const shown = agentLineText();
  await until(() => {
    const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
    return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
  }, "the line is armed");
  EventUtils.synthesizeKey(key, {});
  const r = await c.response(id);
  Assert.equal(r.error, undefined, `${key} answers the proposal`);
  return shown;
}

/**
 * The agent's call of the store search (or of `operation`) with `args`: its result, with the
 * request the shop got.
 * @param {Client} c @param {Record<string, unknown>} args @param {string} [operation]
 */
async function callSearch(c, args, operation = SEARCH) {
  const before = (await shopLog()).length;
  const r = await c.call("agent-api-call", { service: "shop", operation, args });
  const sent = (await shopLog()).slice(before);
  return { r, sent };
}

/**
 * The local network permissions a recorded call's container got for the shop (decision 11), which
 * the harness wants gone at the end of a file.
 */
function forgetShopPermissions() {
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === "https://example.com"
    ) {
      Services.perms.removePermission(p);
    }
  }
}

/** @param {unknown} what @param {string} label */
function holdsNoKeptValue(what, label) {
  const text = JSON.stringify(what);
  for (const value of KEPT) Assert.ok(!text.includes(value), `${label} holds no ${value}`);
}

addShopTask(async function a_kept_header_and_default_are_sent_and_never_told_to_the_agent() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    await recordStoreSearches();
    const c = await grantedAgent();
    try {
      Assert.stringContains(
        await proposeSearch(c, "k"),
        "always sends storeId K204, X-Shop-Build 25104, as the site did",
        "the question showed both values",
      );
      const text = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.toml"));
      Assert.stringContains(text, '[headers]\n"X-Shop-Build" = "25104"\n', "the header is kept");
      Assert.stringContains(text, '[defaults]\n"storeId" = "K204"\n', "the store is kept");

      // vimma_api_find marks the parameter and says nothing of a value or of the header.
      const found = await c.call("agent-api-find", { service: "shop", operation: SEARCH });
      Assert.stringContains(
        JSON.stringify(found.result),
        "storeId string (Vimma sends the recorded value when left out)",
        "the signature says Vimma fills the store in",
      );
      Assert.ok(!JSON.stringify(found.result).includes("X-Shop-Build"), "no header is named");
      holdsNoKeptValue(found, "the find");

      // The agent leaves both out: Vimma sends them, and the shop answers.
      const left = await callSearch(c, { q: "oat" });
      Assert.equal(left.r.error, undefined, "the call went through");
      Assert.equal(left.r.result?.status, 200, "the shop takes the call");
      Assert.stringContains(JSON.stringify(left.r.result), "Oat drink", "with the search's hits");
      Assert.equal(left.sent.length, 1, "one request");
      const [one] = left.sent;
      Assert.equal(one?.build, "25104", "the kept header went with it");
      Assert.equal(new URLSearchParams(one?.query).get("storeId"), "K204", "and the kept store");
      Assert.equal(one?.host, "example.com", "to the site's own host");
      Assert.stringContains(
        left.r.result?.header ?? "",
        "storeId=[recorded]",
        "the agent's address names the store without its value",
      );
      holdsNoKeptValue(left.r, "the call's result");

      // An argument the agent passes is sent as it is.
      const own = await callSearch(c, { q: "rye", storeId: "N106" });
      Assert.equal(own.r.result?.status, 200, "the shop takes the agent's store");
      Assert.equal(new URLSearchParams(own.sent[0]?.query).get("storeId"), "N106");
      Assert.equal(own.sent[0]?.build, "25104", "the kept header still goes with it");
      Assert.stringContains(own.r.result?.header ?? "", "storeId=N106");

      // A redirect to another site is not followed, so the values never reach it.
      const moved = await callSearch(c, { q: "moved" });
      Assert.equal(moved.r.result?.status, 302, "the shop moved the search");
      Assert.stringContains(moved.r.result?.header ?? "", "a redirect, not followed");
      Assert.deepEqual(
        moved.sent.map((e) => e.host),
        ["example.com"],
        "nothing went to example.org",
      );
      holdsNoKeptValue(moved.r, "the redirect's result");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});

addShopTask(async function a_try_sends_the_values_its_question_showed() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    await recordStoreSearches();
    const c = await grantedAgent();
    try {
      Assert.stringContains(
        await proposeSearch(c, "t"),
        "always sends storeId",
        "the try's question",
      );
      const found = await c.call("agent-api-find", { service: "shop", operation: SEARCH });
      Assert.stringContains(
        JSON.stringify(found.result),
        "storeId string (Vimma sends the recorded value when left out)",
      );
      const { r, sent } = await callSearch(c, { q: "tea" });
      Assert.equal(r.error, undefined, "the tried call went through");
      Assert.equal(r.result?.status, 200, "the shop takes it");
      Assert.equal(sent[0]?.build, "25104", "with the header the try holds");
      Assert.equal(new URLSearchParams(sent[0]?.query).get("storeId"), "K204", "and its store");
      holdsNoKeptValue(r, "the tried call's result");
    } finally {
      c.close();
      AgentGate.revoke();
      ApiHost.forgetTriesForTests();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});

// Behaviour 61: the read Vimma makes for a derived value carries the kept values as any call of
// that read does. The store's favourites need a token that the store's token read hands out, and
// that read answers only with the build header and a store.
addShopTask(async function the_read_for_a_derived_value_carries_the_kept_values() {
  const FAVOURITE = "post-api-store-favourites";
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const id of [1, 2, 3]) {
      Assert.equal((await shopCall(shop, "storeFavourite", [id])).status, 200, `favourite ${id}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [["X-Shop-Build", "25104"]], defaults: [["storeId", "K204"]], more: 0 },
      "the build header and the store are kept; the token is not",
    );
    const fav = seen.description.operations.find((o) => o.id === FAVOURITE);
    Assert.deepEqual(
      fav?.derived,
      [
        {
          header: "X-Store-Token",
          from: { operation: "get-api-store-token", field: "storeToken" },
        },
      ],
      "the token is derived from the store's token read",
    );
    const c = await grantedAgent();
    try {
      const id = c.request("agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: [FAVOURITE],
      });
      await until(() => AgentGate.waiting.length > 0, "the proposal waits");
      AgentUi.answer(window);
      await until(() => agentLineText() !== "", "the question line opens");
      await until(() => {
        const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
        return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
      }, "the line is armed");
      EventUtils.synthesizeKey("k", {});
      Assert.equal((await c.response(id)).error, undefined, "k keeps the write");
      await until(() => agentLineText() === "", "the line closes");

      const before = (await shopLog()).length;
      const call = c.request("agent-api-call", {
        service: "shop",
        operation: FAVOURITE,
        body: { product: 4 },
      });
      await until(() => AgentGate.waiting.length > 0, "the write asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
      const r = await c.response(call);
      Assert.equal(r.error, undefined, "the write went through");
      Assert.equal(r.result?.status, 200, "the shop took the store's token");
      const sent = (await shopLog()).slice(before);
      Assert.deepEqual(
        sent.map((e) => [e.method, e.path, new URLSearchParams(e.query).get("storeId"), e.build]),
        [
          ["GET", "/api/store/token", "K204", "25104"],
          ["POST", "/api/store/favourites", null, "25104"],
        ],
        "Vimma's own read carried the kept store and header, and so did the write",
      );
      holdsNoKeptValue(r, "the write's result");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});

// Behaviour 57 and decision 51: a search's words are never a value the site sends every time.
// The page searches for the same word three times; the keep writes the store and the build
// header but not the word, and a call that leaves q out sends no q, rather than the old word.
// A line of q that is already in the file (a keep's before this rule, or the user's) is not sent
// either.
addShopTask(async function a_search_word_searched_three_times_is_never_kept_or_sent() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (let i = 0; i < 3; i++) {
      Assert.equal((await shopCall(shop, "storeSearch", ["oat"])).status, 200, `search ${i}`);
    }
    await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [["X-Shop-Build", "25104"]], defaults: [["storeId", "K204"]], more: 0 },
      "the store and the build header are kept, the search's word is not",
    );
    const c = await grantedAgent();
    try {
      const question = await proposeSearch(c, "k");
      Assert.stringContains(
        question,
        "always sends storeId K204, X-Shop-Build 25104, as the site did",
        "the question lists the two values",
      );
      Assert.ok(!question.includes("q oat"), "and not the search's word");
      const file = PathUtils.join(apisFolder(dir), "shop.toml");
      const text = await IOUtils.readUTF8(file);
      Assert.stringContains(text, '[defaults]\n"storeId" = "K204"\n', "the store is kept");
      Assert.ok(!/^"?q"? = /m.test(text), "no line of q is written");

      const left = await callSearch(c, {});
      Assert.equal(left.r.error, undefined, "the call went through");
      Assert.equal(left.sent.length, 1, "one request");
      const query = new URLSearchParams(left.sent[0]?.query);
      Assert.ok(!query.has("q"), "the call that left q out sent no q");
      Assert.equal(query.get("storeId"), "K204", "the store is still filled in");

      // A line of q already in the file is read, and never sent.
      await IOUtils.writeUTF8(
        file,
        text.replace(
          '[defaults]\n"storeId" = "K204"\n',
          '[defaults]\n"q" = "oat"\n"storeId" = "K204"\n',
        ),
      );
      await ConfigHost.reload();
      const found = await c.call("agent-api-find", { service: "shop", operation: SEARCH });
      Assert.stringContains(
        JSON.stringify(found.result),
        "q string\\n  storeId string (Vimma sends the recorded value when left out)",
        "the signature marks the store and not q",
      );
      const again = await callSearch(c, {});
      Assert.equal(again.r.error, undefined, "the file's q does not refuse the call");
      const sent = new URLSearchParams(again.sent[0]?.query);
      Assert.ok(!sent.has("q"), "the file's q is not sent");
      Assert.equal(sent.get("storeId"), "K204", "and its store is");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});

// Decision 61, as S-kaupat's reads need it: the page sends its store's long id with every read,
// and each reply names the store back. The id is the page's, sent before any reply held it, so
// it is kept, and the agent's search works with its words alone.
addShopTask(async function a_store_id_the_replies_name_back_is_kept_and_sent() {
  const PRODUCTS_OP = "get-api-store-products";
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "storeProducts", [q])).status, 200, `the page's ${q}`);
    }
    await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [], defaults: [["storeId", "513971200"]], more: 0 },
      "the store's id is kept, though every reply named it back",
    );
    const c = await grantedAgent();
    try {
      Assert.stringContains(
        await proposeSearch(c, "k", [PRODUCTS_OP]),
        "always sends storeId 513971200, as the site did",
        "the question showed the store",
      );
      const text = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.toml"));
      Assert.stringContains(text, '[defaults]\n"storeId" = "513971200"\n', "the store is kept");
      const { r, sent } = await callSearch(c, { q: "oat" }, PRODUCTS_OP);
      Assert.equal(r.error, undefined, "the call went through");
      Assert.equal(r.result?.status, 200, "the shop takes the call with the words alone");
      Assert.stringContains(JSON.stringify(r.result), "Oat drink", "with the search's hits");
      Assert.equal(new URLSearchParams(sent[0]?.query).get("storeId"), "513971200");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});

// Decision 61 and behaviour 57: a reply longer than the recorder reads (its body limit) may have
// held the store's id, so after it the id is no longer the page's own and is not kept.
addShopTask(async function after_a_reply_too_long_to_read_the_store_id_is_not_kept() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    const catalog = await shopCall(shop, "send", ["GET", "/api/store/catalog"]);
    Assert.equal(catalog.status, 200, "the page's catalog");
    Assert.greater(catalog.text.length, 512 * 1024, "a reply past the body limit");
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "storeProducts", [q])).status, 200, `the page's ${q}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [], defaults: [], more: 0 },
      "the store's id is not kept after a reply that was not read in full",
    );
  });
});

// Decision 61, as Lidl's search needs it: the page sends its search once, on a filter's click,
// with its assortment, locale and version, and loads a text with its locale spelt otherwise.
// The edition's values are kept from the one request, the locale with the search alone, and the
// agent's search works with its words alone; the text's locale is not written.
addShopTask(async function a_search_sent_once_keeps_its_editions_values() {
  const EDITION = "get-api-edition-search";
  const DISCLAIMER = "get-api-disclaimer";
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (let i = 0; i < 3; i++) {
      Assert.equal((await shopCall(shop, "disclaimer")).status, 200, `the page's text ${i}`);
    }
    Assert.equal((await shopCall(shop, "editionSearch", ["oat"])).status, 200, "the search");
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      {
        headers: [],
        defaults: [
          ["assortment", "FI"],
          ["version", "2.1.0"],
        ],
        scoped: [
          ["locale", "fi-FI", [DISCLAIMER]],
          ["locale", "fi_FI", [EDITION]],
        ],
        carried: [["locale", [DISCLAIMER, EDITION]]],
        more: 0,
      },
      "the edition's values are kept, and each locale with its own operation",
    );
    const c = await grantedAgent();
    try {
      Assert.stringContains(
        await proposeSearch(c, "k", [EDITION]),
        "always sends assortment FI, version 2.1.0, locale fi_FI, as the site did",
        "the question showed the search's values",
      );
      const text = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.toml"));
      Assert.stringContains(
        text,
        '[defaults]\n"assortment" = "FI"\n"version" = "2.1.0"\n"locale" = "fi_FI"\n',
        "the three are kept",
      );
      Assert.ok(!text.includes("fi-FI"), "the text's locale is not");
      const { r, sent } = await callSearch(c, { q: "oat" }, EDITION);
      Assert.equal(r.error, undefined, "the call went through");
      Assert.equal(r.result?.status, 200, "the shop takes the search with the words alone");
      Assert.stringContains(JSON.stringify(r.result), "Oat drink", "with the search's hits");
      const query = new URLSearchParams(sent[0]?.query);
      Assert.deepEqual(
        [query.get("assortment"), query.get("locale"), query.get("version"), query.has("offset")],
        ["FI", "fi_FI", "2.1.0", false],
        "the edition's values went with it; the page's offset, seen once, did not",
      );
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      forgetShopPermissions();
    }
  });
});
