/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Delivery 1 (record and propose), behaviours 2 to 4, 8, 14
// to 18 and decision 27. The whole of phase 1 on the fixture shop, with nothing seeded: the user
// records the shop with `:api record shop` and `y` while its page in the agent workspace calls
// its JSON API, stops it, and an agent over the control socket proposes three of the seen
// operations; `k` pressed in the window keeps them, and the two files it writes hold the shapes
// of what the page sent and received, none of its values, and the order requests left out. The
// kept service is in force with no command after the `k`.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global installShop, signInShop, openShop, shopCall, shopLog, addShopTask, shopAgentContainer,
   withShopRecording, showShopTab, shopStatusText, shopNoticeText, shopPromptText,
   typeShopCommand, untilShopStopped, startShopRecording -- from head_vimma_api_record.js */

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
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

// A task that fails before its end leaves no grant to the next file.
registerCleanupFunction(() => AgentGate.revoke());

const PURPOSE = "weekly groceries";
/** What the page's calls leave as operations, by id (recorded-shape.mjs's names). */
const SEEN = [
  "get-api-basket",
  "get-api-products-p1",
  "get-api-search",
  "patch-api-basket-items-p1",
  "post-api-basket-items",
];
/** The three the agent proposes: two reads and the basket's write. */
const ONLY = ["get-api-basket", "get-api-search", "post-api-basket-items"];
/**
 * Values the page sent or received, which no file may hold (behaviour 8): the session's user and
 * its anti-forgery token, product names, a price, a search term and a tag.
 */
const VALUES = ["agent-csrf", "Oat drink", "Rye bread", "1.89", "oatq", "dairy-free"];

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** The agent question line's text while it is shown, else "". */
const agentLineText = () => {
  const el = document.getElementById("vimma-agent-prompt");
  return el && !el.hidden ? (el.textContent ?? "") : "";
};

/** A file's mode, as octal text. @param {string} path */
const modeOf = async (path) => ((await IOUtils.stat(path)).permissions & 0o777).toString(8);

addShopTask(async function a_recording_of_the_shop_is_proposed_and_kept_with_k() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    // The user shows the shop's page of the agent workspace and records it.
    const shop = await openShop();
    await showShopTab(shop);
    await typeShopCommand("api record shop");
    await until(() => shopPromptText().includes("Record example.com"), "the question shows");
    EventUtils.synthesizeKey("y", {});
    await until(() => ApiRecorder.running?.name === "shop", "y starts the recording");
    await until(() => shopStatusText().includes("● rec shop 0"), "the mark shows");

    // The page's own scripts call the API, as a person's browsing makes them.
    for (const [fn, args] of /** @type {[string, unknown[]][]} */ ([
      ["product", [1]],
      ["product", [2, "en"]],
      ["search", ["oatq"]],
      ["basket", []],
      ["addToBasket", [1, 2]],
      ["addToBasket", [2, 1]],
      ["changeLine", [1, 3]],
      ["orders", []],
      ["checkout", ["invoice"]],
    ])) {
      const r = await shopCall(shop, fn, args);
      Assert.equal(r.status, 200, `the page's ${fn} is answered`);
    }
    const writes = (await shopLog()).filter((e) => e.method !== "GET");
    Assert.equal(writes.length, 4, "two adds, a change and the checkout");
    Assert.ok(
      writes.every((e) => e.user === "agent" && e.status === 200),
      "every write carried the agent workspace's session and passed the shop's checks",
    );
    await until(() => shopStatusText().includes("● rec shop 5"), "the mark counts five");

    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    Assert.equal(seen.site, "example.com");
    Assert.deepEqual(
      seen.description.operations.map((/** @type {{ id: string }} */ o) => o.id).sort(),
      SEEN,
      "the seen list: the shop's operations by their path templates",
    );
    Assert.equal(seen.description.excluded, 2, "the orders and the checkout were left out");
    await until(
      () =>
        shopNoticeText() ===
        "recording shop stopped: 5 operations seen, 2 requests not recorded (order or payment)" +
          " · not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · it " +
          "waits 7 days",
      "the stop says what it saw",
    );
    await until(() => shopStatusText().includes("○ shop not kept"), "it waits to be kept");

    // An agent finds the seen list and proposes three of its operations.
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    const listId = c.request("agent-api-find", {});
    await until(() => AgentGate.waiting.length > 0, "the first call asks");
    AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
      kind: "grant",
      minutes: null,
    });
    const list = await c.response(listId);
    const row = /** @type {{ services: Record<string, unknown>[] }} */ (list.result).services.find(
      (s) => s.name === "shop",
    );
    Assert.deepEqual(
      row,
      {
        name: "shop",
        host: "example.com",
        auth: "none",
        token: false,
        operations: 5,
        proposed: false,
        recorded: true,
        approved: false,
        sign_in: "workspace",
      },
      "the seen list is found, not approved",
    );

    const proposed = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only: ONLY });
    await until(() => AgentGate.waiting.length > 0, "the proposal waits");
    AgentUi.answer(window);
    await until(() => agentLineText() !== "", "the question line opens");
    Assert.stringContains(
      agentLineText(),
      "shop-agent proposes shop (recorded) on example.com · 3 of 5 operations: " +
        "get-api-basket, get-api-search (reads); post-api-basket-items (writes, asked) · " +
        // Decision 61: a language the page sent with one request is the site's edition.
        "keeps 1 value the site sent every time: lang en · " +
        'the agent says "' +
        `${PURPOSE}"`,
      "the question names the site, each operation, the kept value and the purpose",
    );
    Assert.stringContains(
      agentLineText(),
      "t try until this agent quits, reads only · k keep, writes on · n no",
    );
    await until(() => {
      const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
      return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
    }, "the line is armed");
    EventUtils.synthesizeKey("k", {});
    const kept = await c.response(proposed);
    Assert.deepEqual(
      kept.result,
      { added: "shop", operations: 3, recorded: true, sign_in: "workspace" },
      "k keeps the service",
    );
    await until(() => !shopStatusText().includes("not kept"), "a kept recording has no mark");

    // The two files, mode 0600: the service's lines and every seen operation's shape.
    const toml = PathUtils.join(apisFolder(dir), "shop.toml");
    const json = PathUtils.join(apisFolder(dir), "shop.recorded.json");
    Assert.equal(
      await IOUtils.readUTF8(toml),
      `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n` +
        `only = ["get-api-basket", "get-api-search", "post-api-basket-items"]\nwrite = true\n` +
        `\n[defaults]\n"lang" = "en"\n`,
      "no proposed line, writes on: the keep listed one, and the value it showed",
    );
    Assert.equal(await modeOf(toml), "600");
    const text = await IOUtils.readUTF8(json);
    Assert.equal(text, descriptionText(seen.description), "the description of the recording");
    Assert.equal(await modeOf(json), "600");
    const description = JSON.parse(text);
    const add = description.operations.find(
      (/** @type {{ id: string }} */ o) => o.id === "post-api-basket-items",
    );
    Assert.equal(add.path, "/api/basket/items");
    Assert.deepEqual(add.body, {
      type: "json",
      fields: { product: "number", quantity: "number" },
    });
    Assert.deepEqual(add.headers, ["X-CSRF-Token"], "the anti-forgery header by name alone");
    const product = description.operations.find(
      (/** @type {{ id: string }} */ o) => o.id === "get-api-products-p1",
    );
    Assert.equal(product.path, "/api/products/{p1}", "two ids make one path template");
    Assert.deepEqual(product.query, ["lang"]);
    for (const value of VALUES) {
      Assert.ok(!text.includes(value), `the description holds no value: ${value}`);
    }
    Assert.ok(!text.includes("order") && !text.includes("checkout"), "nor the order requests");

    // In force, confirmed, with nothing typed after the k.
    const service = ApiHost.service("shop");
    Assert.equal(service?.source, "recorded");
    Assert.equal(service?.write, true);
    Assert.equal(service?.proposed, false);
    const ops = await c.call("agent-api-find", { service: "shop", query: "basket search" });
    const lines = String(
      /** @type {{ operations?: string }} */ (ops.result ?? {}).operations,
    ).split("\n");
    for (const id of ONLY) {
      Assert.ok(
        lines.some((l) => l.startsWith(`${id}  `) && !l.endsWith("not approved")),
        `${id} is approved`,
      );
    }
    Assert.ok(
      lines.some((l) => l.startsWith("patch-api-basket-items-p1  ") && l.endsWith("not approved")),
      "an operation outside only is listed, not approved",
    );
    c.close();
    AgentGate.revoke();
  });
});

// Behaviour 9 as a JSON:API shop needs it: an API version in the path stays literal and
// bracketed query names are kept, so that a kept search can be called with the words the site's
// program chose; the If-None-Match the browser's cache adds is not listed as the script's.
addShopTask(async function a_versioned_search_with_bracketed_names_is_kept_and_called() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye"]) {
      Assert.equal((await shopCall(shop, "searchV2", [q, 5])).status, 200, `the page's ${q}`);
    }
    // The same address again: the browser revalidates its cached reply.
    Assert.equal((await shopCall(shop, "searchV2", ["oat", 5])).status, 200);
    const log = (await shopLog()).filter((e) => e.path === "/api/v2/search");
    Assert.equal(log.at(-1)?.ifNoneMatch, '"search-v2"', "the browser sent If-None-Match");
    await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    const [op] = seen.description.operations;
    Assert.deepEqual(
      { id: op?.id, path: op?.path, query: op?.query, headers: op?.headers, seen: op?.seen },
      {
        id: "get-api-v2-search",
        path: "/api/v2/search",
        query: ["filter[q]", "page[size]"],
        headers: [],
        seen: 3,
      },
      "the version is literal, the bracketed names are kept, the cache's header is not",
    );

    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(seen.description),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n` +
        `only = ["get-api-v2-search"]\nwrite = false\n`,
    );
    await ConfigHost.reload();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const id = c.request("agent-api-call", {
        service: "shop",
        operation: "get-api-v2-search",
        args: { "filter[q]": "bread", "page[size]": "5" },
      });
      await until(() => AgentGate.waiting.length > 0, "the read asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.error, undefined, "the call went through");
      Assert.equal(r.result?.status, 200);
      const sent = (await shopLog()).at(-1);
      Assert.equal(sent?.path, "/api/v2/search", "to the version the page used");
      Assert.equal(
        new URLSearchParams(sent?.query).get("filter[q]"),
        "bread",
        "with the agent's term under the site's own name",
      );
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      // The call's session-only deny of the local network (behaviour 23).
      for (const p of Services.perms.all) {
        if (
          ["loopback-network", "local-network"].includes(p.type) &&
          p.principal.originNoSuffix === "https://example.com"
        ) {
          Services.perms.removePermission(p);
        }
      }
    }
  });
});

// Behaviour 64, decision 64: on a JSON:API shop the search's siblings right after the version
// answer with the same top-level names, and each still stays its own operation, so that the
// search keeps the id a recording of it alone gives and an agent finds it by its word.
addShopTask(async function a_versioned_searchs_siblings_stay_apart_with_their_words() {
  await installShop();
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const [fn, args] of /** @type {[string, unknown[]][]} */ ([
      ["searchV2", ["oat", 5]],
      ["autocompleteV2", ["oa"]],
      ["popularV2", []],
    ])) {
      Assert.equal((await shopCall(shop, fn, args)).status, 200, `the page's ${fn}`);
    }
    await until(() => ApiRecorder.status()?.count === 3, "three operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.description.operations.map((o) => [o.id, o.path]),
      [
        ["get-api-v2-autocomplete", "/api/v2/autocomplete"],
        ["get-api-v2-popular-search-terms", "/api/v2/popular-search-terms"],
        ["get-api-v2-search", "/api/v2/search"],
      ],
      "each sibling is its own operation, with its word in its path and id",
    );
  });
});

// Behaviour 7: JSON a shop sends under a text or script type (`text/plain`,
// `application/javascript`) is recorded as JSON, and a call of it reaches the agent as JSON and
// marks nothing stale; a text reply that is not JSON is still ignored.
addShopTask(async function json_under_a_text_or_script_type_is_recorded_and_called() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const [fn, args] of /** @type {[string, unknown[]][]} */ ([
      ["suggest", ["oat"]],
      ["stores", []],
      ["notice", []],
    ])) {
      Assert.equal((await shopCall(shop, fn, args)).status, 200, `the page's ${fn}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.description.operations.map(
        (/** @type {{ id: string, replyTop: string, query: string[] }} */ o) => [
          o.id,
          o.replyTop,
          o.query,
        ],
      ),
      [
        ["get-api-stores", "object", []],
        ["get-api-suggest", "array", ["q"]],
      ],
      "both JSON replies are kept by their shapes; the text notice is not",
    );

    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(seen.description),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "${PURPOSE}"\n` +
        `only = ["get-api-stores", "get-api-suggest"]\nwrite = false\n`,
    );
    await ConfigHost.reload();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const id = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the first call asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(id);
      for (const [operation, args, text] of /** @type {[string, object, string][]} */ ([
        ["get-api-suggest", { q: "bread" }, '["Rye bread"]'],
        ["get-api-stores", {}, '"city":"Helsinki"'],
      ])) {
        // A second call is sent only when the first marked nothing stale (behaviour 29).
        for (let n = 0; n < 2; n++) {
          const r = await c.call("agent-api-call", { service: "shop", operation, args });
          Assert.equal(r.error, undefined, `${operation} went through, call ${n + 1}`);
          Assert.equal(r.result?.status, 200);
          Assert.stringContains(String(r.result?.body), text, "with the reply as JSON");
        }
      }
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      // The call's session-only deny of the local network (behaviour 23).
      for (const p of Services.perms.all) {
        if (
          ["loopback-network", "local-network"].includes(p.type) &&
          p.principal.originNoSuffix === "https://example.com"
        ) {
          Services.perms.removePermission(p);
        }
      }
    }
  });
});

// Behaviours 56 and 60, decision 38: a shop whose search answers only its own media type, as a
// real one answered 401 naming the type it wanted. The page's script asks for it by Accept; the
// recording keeps it with the operation, the proposal's question names it, and the agent's call
// sends it in place of Vimma's own, so that the site answers.
addShopTask(async function a_search_in_the_sites_own_media_type_is_kept_and_called() {
  const TYPE = "application/x.shop.search+json;version=2";
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await showShopTab(shop);
    await startShopRecording(shop);
    for (const q of ["oat", "rye"]) {
      Assert.equal((await shopCall(shop, "searchMedia", [q])).status, 200, `the page's ${q}`);
    }
    Assert.equal(
      (await shopLog()).at(-1)?.accept,
      "application/x.shop.search+json; version=2",
      "the page's script asked for the shop's type",
    );
    await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    const [op] = seen.description.operations;
    Assert.deepEqual(
      { id: op?.id, headers: op?.headers, accept: op?.accept },
      { id: "get-api-catalog-search", headers: [], accept: TYPE },
      "the media type is kept with its operation, its space dropped",
    );

    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const listId = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the first call asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      const found = JSON.stringify((await c.response(listId)).result);
      Assert.ok(!found.includes("x.shop.search"), "the agent is not told the media type");

      const proposed = c.request("agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: ["get-api-catalog-search"],
      });
      await until(() => AgentGate.waiting.length > 0, "the proposal waits");
      AgentUi.answer(window);
      await until(() => agentLineText() !== "", "the question line opens");
      Assert.stringContains(
        agentLineText(),
        "1 of 1 operation: get-api-catalog-search (reads) · sends Accept " +
          `${TYPE} with get-api-catalog-search · the agent says "${PURPOSE}"`,
        "the question names the media type before the agent's purpose",
      );
      await until(() => {
        const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
        return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
      }, "the line is armed");
      EventUtils.synthesizeKey("k", {});
      Assert.equal((await c.response(proposed)).result?.added, "shop", "k keeps it");

      const r = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-catalog-search",
        args: { q: "bread" },
      });
      Assert.equal(r.error, undefined, "the call went through");
      Assert.equal(r.result?.status, 200, "the shop answers its own type");
      Assert.stringContains(JSON.stringify(r.result), "Rye bread", "with the search's hits");
      const sent = (await shopLog()).at(-1);
      Assert.equal(sent?.path, "/api/catalog/search");
      Assert.equal(sent?.accept, TYPE, "the call sent the kept type in place of Vimma's own");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      for (const p of Services.perms.all) {
        if (
          ["loopback-network", "local-network"].includes(p.type) &&
          p.principal.originNoSuffix === "https://example.com"
        ) {
          Services.perms.removePermission(p);
        }
      }
    }
  });
});

// Behaviours 57 and 58, Delivery 7.2: a value the site's page sends every time is kept beside the
// shapes, in memory with the seen list and never in the description, while a value the site set
// as a cookie is refused: when only the reply's Set-Cookie carried it to the browser, and when
// the page's script set it in the container's jar and no request sent it.
addShopTask(async function a_constant_is_kept_with_the_seen_list_and_a_set_cookie_value_is_not() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "refSearch", [q])).status, 200, `the page's ${q}`);
    }
    const sent = (await shopLog()).filter((e) => e.path === "/api/search");
    Assert.equal(sent.length, 3, "three searches");
    Assert.ok(
      sent.every((e) => new URLSearchParams(e.query).get("ref") === "kqwnxzpltrab"),
      "each carried the reference",
    );
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    Assert.equal(
      Services.cookies
        .getCookiesWithOriginAttributes(
          JSON.stringify({ userContextId: shopAgentContainer() }),
          "example.com",
        )
        .filter((c) => c.name === "shop_ref").length,
      0,
      "the reference's cookie is gone before the stop: only the observed Set-Cookie tells it",
    );
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [], defaults: [["source", "webshop"]], more: 0 },
      "the shop's source is kept; the reference a reply set as a cookie and the pick its " +
        "script set as one are not",
    );
    const text = descriptionText(seen.description);
    Assert.ok(
      !text.includes("webshop") && !text.includes("kqwnxzpltrab"),
      "no value in the description",
    );
  });
});

// Behaviours 59, 60 and 62, Delivery 7.3: the question of a proposal shows the values the site
// sent every time before the agent's purpose, `k` writes them as the service file's [defaults],
// and the keep's notice counts them; the description holds none.
addShopTask(async function k_writes_the_values_the_question_showed_and_the_description_none() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "refSearch", [q])).status, 200, `the page's ${q}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    Assert.deepEqual(seen.constants.defaults, [["source", "webshop"]], "one value kept");
    // Decision 64: until the keep, the recording waits in the profile with its value.
    const waiting = PathUtils.join(PathUtils.profileDir, "vimma", "api-recordings", "shop.json");
    await ApiRecorder.saved();
    Assert.stringContains(await IOUtils.readUTF8(waiting), "webshop", "it waits with its value");

    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const listId = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the first call asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(listId);
      const proposed = c.request("agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: ["get-api-search"],
      });
      await until(() => AgentGate.waiting.length > 0, "the proposal waits");
      AgentUi.answer(window);
      await until(() => agentLineText() !== "", "the question line opens");
      Assert.stringContains(
        agentLineText(),
        "get-api-search (reads) · keeps 1 value the site sent every time: source webshop · " +
          `the agent says "${PURPOSE}"`,
        "the question shows the value before the agent's purpose",
      );
      await until(() => {
        const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
        return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
      }, "the line is armed");
      EventUtils.synthesizeKey("k", {});
      Assert.equal((await c.response(proposed)).result?.added, "shop", "k keeps it");
      const toml = PathUtils.join(apisFolder(dir), "shop.toml");
      const text = await IOUtils.readUTF8(toml);
      Assert.stringContains(
        text,
        '\n[defaults]\n"source" = "webshop"\n',
        "the value is in the file",
      );
      Assert.equal(await modeOf(toml), "600");
      const json = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.recorded.json"));
      Assert.ok(!json.includes("webshop"), "and not in the description");
      await ApiRecorder.saved();
      Assert.ok(!(await IOUtils.exists(waiting)), "the keep took its waiting file away");
      Assert.deepEqual(
        ApiHost.service("shop")?.defaults,
        [["source", "webshop"]],
        "the service in force reads it",
      );
      await until(
        () => shopNoticeText().includes("kept shop: 1 read · 1 value (:api shows them)"),
        "the keep's notice counts it",
      );
      // A key the file lacks goes above its [defaults], so that the user's switches still work.
      await typeShopCommand("api set shop off");
      await until(() => ApiHost.service("shop")?.enabled === false, "the service is off");
      Assert.deepEqual(
        ApiHost.service("shop")?.defaults,
        [["source", "webshop"]],
        "its value stays",
      );
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
    }
  });
});

// Behaviour 60: a try holds the values its question showed, a widening of it keeps them, and
// `:api keep` after it writes them.
addShopTask(async function api_keep_after_a_try_writes_the_values_its_question_showed() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const q of ["oat", "rye", "tea"]) {
      Assert.equal((await shopCall(shop, "refSearch", [q])).status, 200, `the page's ${q}`);
    }
    await until(() => ApiRecorder.status()?.count === 2, "two operations seen");
    ApiRecorder.stop();
    await untilShopStopped();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const listId = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the first call asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(listId);
      /** @param {string[]} only */
      const tryIt = async (only) => {
        const id = c.request("agent-api-propose", { name: "shop", purpose: PURPOSE, only });
        await until(() => AgentGate.waiting.length > 0, "the proposal waits");
        AgentUi.answer(window);
        await until(() => agentLineText() !== "", "the question line opens");
        const shown = agentLineText();
        await until(() => {
          const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
          return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
        }, "the line is armed");
        EventUtils.synthesizeKey("t", {});
        await c.response(id);
        await until(() => agentLineText() === "", "the line closes");
        return shown;
      };
      Assert.stringContains(await tryIt(["get-api-search"]), "keeps 1 value", "the try's question");
      const widened = await tryIt(["get-api-search", "post-api-ref"]);
      Assert.ok(!widened.includes("value"), `a widening's question shows none: ${widened}`);
      await typeShopCommand("api keep shop");
      await until(() => !!ApiHost.service("shop"), "kept");
      const text = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.toml"));
      Assert.stringContains(
        text,
        '\n[defaults]\n"source" = "webshop"\n',
        "the try's value is written",
      );
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
    }
  });
});

// Behaviour 68, decision 46: a search the shop sends by POST, its words in the path, is offered
// by Vimma's own reading as a read on the proposal's question. `r` keeps the service with that
// search in `read_ops`; the agent's search then runs under its grant without a question, and the
// basket's POST, also kept, still asks. The gate takes `r` only where the question offers it.
addShopTask(async function r_keeps_a_search_sent_by_post_as_a_read_and_a_basket_write_still_asks() {
  const SEARCH = "post-api-product-search-p1";
  const BASKET = "post-api-basket-items";
  const PRODUCT = "get-api-products-p1";
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await startShopRecording(shop);
    for (const words of ["oat", "rye", "bread"]) {
      Assert.equal(
        (await shopCall(shop, "searchPost", [words])).status,
        200,
        `the page's ${words}`,
      );
    }
    Assert.equal((await shopCall(shop, "product", [1])).status, 200);
    Assert.equal((await shopCall(shop, "addToBasket", [1, 1])).status, 200);
    await until(() => ApiRecorder.status()?.count === 3, "three operations seen");
    ApiRecorder.stop();
    const seen = await untilShopStopped();
    const op = seen.description.operations.find(
      (/** @type {{ id: string }} */ o) => o.id === SEARCH,
    );
    Assert.deepEqual(
      { method: op?.method, path: op?.path, read: op?.read },
      { method: "POST", path: "/api/product-search/{p1}", read: false },
      "the search is recorded as a write, its words a path parameter",
    );
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    try {
      const listId = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the first call asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(listId);

      // A proposal without a search: no r, and the gate takes none.
      const plain = c.request("agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: [PRODUCT, BASKET],
      });
      await until(() => AgentGate.waiting.length > 0, "the plain proposal waits");
      const plainQ = /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
      Assert.equal(
        AgentGate.answer(plainQ.id, { kind: "once", choice: "reads" }),
        null,
        "r answers nothing there",
      );
      Assert.ok(
        AgentGate.waiting.some((q) => q.id === plainQ.id),
        "the question still waits",
      );
      AgentGate.answer(plainQ.id, { kind: "deny" });
      Assert.ok((await c.response(plain)).error, "the no stops it");

      const proposed = c.request("agent-api-propose", {
        name: "shop",
        purpose: PURPOSE,
        only: [PRODUCT, BASKET, SEARCH],
      });
      await until(() => AgentGate.waiting.length > 0, "the proposal waits");
      AgentUi.answer(window);
      await until(() => agentLineText() !== "", "the question line opens");
      Assert.stringContains(
        agentLineText(),
        `3 of 3 operations: ${PRODUCT} (reads); ${BASKET} (writes, asked); ${SEARCH} POST ` +
          "/api/product-search/{p1} (a search sent by POST: a write, asked, unless kept as a read)",
        "the question names the search with its method and path, apart from the other write",
      );
      Assert.stringContains(
        agentLineText(),
        "t try until this agent quits, reads only · r keep, the search as a read, writes on · " +
          "k keep, writes on · n no",
      );
      await until(() => {
        const hint = document.querySelector("#vimma-agent-prompt .vimma-agent-prompt-hint");
        return !!hint && !(/** @type {HTMLElement} */ (hint).hidden) && hint.textContent !== "";
      }, "the line is armed");
      EventUtils.synthesizeKey("r", {});
      const kept = await c.response(proposed);
      Assert.deepEqual(
        kept.result,
        { added: "shop", operations: 3, recorded: true, sign_in: "workspace" },
        "r keeps the service",
      );
      const text = await IOUtils.readUTF8(PathUtils.join(apisFolder(dir), "shop.toml"));
      Assert.stringContains(
        text,
        `only = ["${PRODUCT}", "${BASKET}", "${SEARCH}"]\nread_ops = ["${SEARCH}"]\nwrite = true\n`,
        "the search is labelled a read, and the basket's write left on",
      );
      Assert.deepEqual(ApiHost.service("shop")?.readOps, [SEARCH]);
      await until(
        () =>
          shopNoticeText().includes(
            "kept shop: 2 reads, 1 of them a search sent by POST (:api shows them), 1 write",
          ),
        "the keep's notice names the search",
      );

      // The agent's search, with a word the recording never saw, runs under the grant unasked.
      const before = (await shopLog()).length;
      const searched = await c.call("agent-api-call", {
        service: "shop",
        operation: SEARCH,
        args: { p1: "drink" },
      });
      Assert.equal(searched.error, undefined, "the search went through");
      Assert.equal(searched.result?.status, 200);
      Assert.deepEqual(AgentGate.waiting, [], "and asked nothing");
      const sent = (await shopLog()).slice(before);
      Assert.deepEqual(
        sent.map((e) => `${e.method} ${e.path}`),
        ["POST /api/product-search/drink"],
        "as a POST with the agent's words",
      );
      // Behaviour 23 holds for it as for any POST: a payment phrase is never sent.
      const pay = await c.call("agent-api-call", {
        service: "shop",
        operation: SEARCH,
        args: { p1: "maksa" },
      });
      Assert.stringContains(String(pay.error?.message), "Search on the site's pages");
      Assert.equal((await shopLog()).length, before + 1, "nothing was sent");

      // The basket's POST, kept as a write, still asks.
      const add = c.request("agent-api-call", {
        service: "shop",
        operation: BASKET,
        body: { product: 2, quantity: 1 },
      });
      /** @type {unknown} */
      let early = null;
      const answered = c.response(add).then((r) => (early = r));
      await until(() => AgentGate.waiting.length > 0 || early !== null, "the basket's write asks");
      Assert.equal(early, null, "it asks before it answers");
      const q = /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
      Assert.equal(q.tool, "vimma_api_call");
      Assert.ok(q.what.write, "as a write, showing its body");
      Assert.equal(q.what.method, "POST");
      AgentGate.answer(q.id, { kind: "deny" });
      await answered;
      Assert.ok(/** @type {{ error?: unknown }} */ (early)?.error, "the no stops it");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      // The calls' session-only deny of the local network (behaviour 23).
      for (const p of Services.perms.all) {
        if (
          ["loopback-network", "local-network"].includes(p.type) &&
          p.principal.originNoSuffix === "https://example.com"
        ) {
          Services.perms.removePermission(p);
        }
      }
    }
  });
});
