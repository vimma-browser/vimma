/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Tests. The fixture shop the recorded-apis mochitests record
// and call answers as a shop does, so that a failure in those tests is Vimma's and not the
// fixture's: a session per container, an anti-forgery cookie echoed in a header, a token read
// for a write, persisted GraphQL queries, the order and payment requests a recording leaves out,
// a card field, a request to another site, a reply that is not JSON, and the drift switch.
// No product code is used here.

"use strict";

/* global SHOP_HASHES, shopApi, installShop, shopLog, setShopDrift, shopAgentContainer,
   shopOtherContainer, signInShop, signOutShop, openShop, shopCall, shopTask -- from
   head_vimma_api_record.js */

/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

/** @type {number} */
let agent;
/** @type {number} */
let other;

add_setup(async function () {
  agent = shopAgentContainer();
  other = shopOtherContainer("record-shop-other");
});

/** @param {{ text: string }} r */
const body = (r) => JSON.parse(r.text);

add_task(
  shopTask(async function a_signed_out_page_reads_products_and_is_refused_the_basket() {
    await installShop();
    signOutShop(agent);
    const tab = await openShop();
    const product = await shopCall(tab, "product", [1, "en"]);
    Assert.equal(product.status, 200, "a product is public");
    Assert.equal(product.type, "application/json", "as JSON");
    Assert.deepEqual(
      body(product),
      { id: 1, name: "Oat drink", price: { amount: 1.89, currency: "EUR" }, tags: ["dairy-free"] },
      "the product",
    );
    Assert.equal((await shopCall(tab, "product", [12])).status, 404, "an unknown product is a 404");
    Assert.deepEqual(body(await shopCall(tab, "product", [12])), { error: "no such product" });
    const search = body(await shopCall(tab, "search", ["bread", 5]));
    Assert.deepEqual(
      {
        total: search.total,
        names: search.items.map((/** @type {{ name: string }} */ i) => i.name),
      },
      { total: 1, names: ["Rye bread"] },
      "a search",
    );
    Assert.equal((await shopCall(tab, "basket")).status, 401, "the basket needs a session");
    Assert.equal((await shopCall(tab, "session")).status, 401, "so does the session's token");
    const log = await shopLog();
    Assert.deepEqual(
      log.map((r) => `${r.method} ${r.path} ${r.status} ${r.user}`),
      [
        "GET /api/products/1 200 null",
        "GET /api/products/12 404 null",
        "GET /api/products/12 404 null",
        "GET /api/search 200 null",
        "GET /api/basket 401 null",
        "GET /api/session 401 null",
      ],
      "the log names each request",
    );
    Assert.equal(log[0].query, "lang=en", "with its query");
    Assert.equal(log[0].fetchSite, "same-origin", "and what the browser said of it");

    const xhr = await shopCall(tab, "searchXhr", ["oat"]);
    Assert.deepEqual([xhr.status, xhr.type], [200, "application/json"], "XMLHttpRequest");
    Assert.equal(JSON.parse(xhr.text).items[0].name, "Oat drink", "finds the same");
    Assert.equal((await shopLog()).at(-1)?.path, "/api/search", "and is logged");
  }),
);

add_task(
  shopTask(async function each_container_has_its_own_session_and_basket() {
    await installShop();
    await signInShop(agent, "agent");
    await signInShop(other, "other");
    const mine = await openShop();
    const theirs = await openShop({ userContextId: other });

    const added = await shopCall(mine, "addToBasket", [2, 3]);
    Assert.equal(added.status, 200, "the page's own write passes the anti-forgery check");
    Assert.deepEqual(body(added), {
      count: 3,
      line: { name: "Rye bread", product: 2, quantity: 3 },
    });
    Assert.equal(body(await shopCall(theirs, "addToBasket", [1, 1])).count, 1, "another basket");
    Assert.deepEqual(
      body(await shopCall(mine, "basket")),
      { count: 3, lines: [{ name: "Rye bread", product: 2, quantity: 3 }] },
      "the agent container's basket holds its line alone",
    );

    const changed = body(await shopCall(mine, "changeLine", [2, 1]));
    Assert.deepEqual(changed.line, { name: "Rye bread", product: 2, quantity: 1 }, "a change");
    Assert.equal((await shopCall(mine, "changeLine", [5, 1])).status, 404, "no such line");
    Assert.equal((await shopCall(mine, "addToBasket", [2, 0])).status, 422, "a quantity of 0");
    Assert.deepEqual(body(await shopCall(mine, "removeLine", [2])), { count: 0, removed: 2 });

    const forged = await shopCall(mine, "send", ["POST", "/api/basket/items", { product: 3 }]);
    Assert.equal(forged.status, 403, "a write without the header is refused");
    Assert.deepEqual(body(forged).failed, ["token"], "for its token");

    const log = await shopLog();
    const posts = log.filter((r) => r.method === "POST" && r.path === "/api/basket/items");
    Assert.deepEqual(
      posts.map((r) => `${r.user} ${r.csrf} ${r.status}`),
      ["agent agent-csrf 200", "other other-csrf 200", "agent agent-csrf 422", "agent  403"],
      "each write came with its container's session and token",
    );
    Assert.equal(posts[0].origin, "https://example.com", "with the shop's Origin");
    Assert.ok(posts[0].referer.startsWith("https://example.com/"), "and a Referer of its page");
    Assert.equal(posts[0].body, '{"product":2,"quantity":3}', "and its body");

    const noReferrer = await shopCall(mine, "send", [
      "POST",
      "/api/basket/items",
      { product: 3, quantity: 1 },
      { "X-CSRF-Token": "agent-csrf" },
      { referrerPolicy: "no-referrer" },
    ]);
    Assert.equal(noReferrer.status, 403, "a write without a Referer of the shop is refused");
    Assert.deepEqual(body(noReferrer).failed, ["referer"], "for its Referer alone");
    // From chrome: neither the shop's Origin nor a page of the shop as the Referer.
    const fromChrome = await fetch(shopApi("/api/basket/items"), {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-CSRF-Token": "agent-csrf" },
      body: JSON.stringify({ product: 3, quantity: 1 }),
    });
    Assert.equal(fromChrome.status, 403, "a write from outside the shop's pages is refused");
    Assert.ok((await fromChrome.json()).failed.includes("origin"), "for its Origin, among others");
  }),
);

add_task(
  shopTask(async function a_favourite_needs_a_fresh_token_from_the_session() {
    await installShop();
    await signInShop(agent, "agent");
    const tab = await openShop();
    const first = await shopCall(tab, "favourite", [4]);
    Assert.equal(first.status, 200, "the page reads its token, then writes with it");
    Assert.deepEqual(body(first), { favourites: [4] });
    const session = body(await shopCall(tab, "session"));
    Assert.equal(session.user.name, "agent", "the session names its user");
    const token = session.csrfToken;
    Assert.equal((await shopCall(tab, "favouriteWith", [token, 5])).status, 200, "a fresh token");
    const spent = await shopCall(tab, "favouriteWith", [token, 6]);
    Assert.equal(spent.status, 403, "a spent one is refused");
    Assert.deepEqual(body(await shopCall(tab, "favourite", [6])), { favourites: [4, 5, 6] });
  }),
);

add_task(
  shopTask(async function graphql_runs_persisted_queries_and_names_an_unknown_one() {
    await installShop();
    await signInShop(agent, "agent");
    const tab = await openShop();
    const found = body(await shopCall(tab, "searchGraphql", ["oat", 3]));
    Assert.deepEqual(found, {
      data: { search: { items: [{ id: "1", name: "Oat drink" }], total: 1 } },
    });
    const viaGet = body(await shopCall(tab, "searchGraphqlGet", ["rye"]));
    Assert.equal(viaGet.data.search.items[0].name, "Rye bread", "the query string's transport");
    Assert.deepEqual(body(await shopCall(tab, "basketGraphql")), {
      data: { basket: { count: 0, lines: [] } },
    });

    const unknown = await shopCall(tab, "persisted", ["Missing", "0".repeat(64), {}]);
    Assert.equal(unknown.status, 200, "an unknown persisted query is answered with 200");
    Assert.equal(body(unknown).errors[0].extensions.code, "PERSISTED_QUERY_NOT_FOUND");

    const sent = (await shopLog()).filter((r) => r.path === "/graphql");
    Assert.ok(
      sent[0].body.includes(SHOP_HASHES.SearchProducts) && !sent[0].body.includes("query "),
      "the page sends the hash without the document",
    );
    Assert.equal(sent[1].method, "GET", "the GET transport");
  }),
);

add_task(
  shopTask(async function the_drift_switch_changes_every_reply() {
    await installShop();
    await signInShop(agent, "agent");
    const tab = await openShop();

    await setShopDrift("status");
    const gone = await shopCall(tab, "product", [1]);
    Assert.deepEqual([gone.status, gone.type], [404, "application/json"], "status: a JSON 404");
    await setShopDrift("status", { code: 429, retry: 30 });
    Assert.equal((await shopCall(tab, "product", [1])).status, 429, "status with a code");
    Assert.equal((await shopLog()).at(-1)?.status, 429, "logged with it");

    await setShopDrift("field");
    Assert.deepEqual(Object.keys(body(await shopCall(tab, "product", [1]))), ["result"], "field");
    await setShopDrift("fewer");
    Assert.deepEqual(
      Object.keys(body(await shopCall(tab, "product", [1]))),
      ["id", "name", "price"],
      "fewer: the last field is gone",
    );

    await setShopDrift("html");
    const page = await shopCall(tab, "product", [1]);
    Assert.deepEqual([page.status, page.type], [200, "text/html"], "html: a challenge page");

    await setShopDrift("pq");
    Assert.equal(
      body(await shopCall(tab, "searchGraphql", ["oat", 3])).errors[0].extensions.code,
      "PERSISTED_QUERY_NOT_FOUND",
      "pq: a known hash is unknown now",
    );
    Assert.equal((await shopCall(tab, "product", [1])).status, 200, "pq leaves REST alone");

    await setShopDrift("status", { path: "/api/search" });
    Assert.equal((await shopCall(tab, "product", [1])).status, 200, "a path limits it");
    Assert.equal((await shopCall(tab, "search", ["oat"])).status, 404, "to that path");

    await setShopDrift("off");
    Assert.equal(body(await shopCall(tab, "product", [1])).name, "Oat drink", "off: as recorded");
  }),
);

add_task(
  shopTask(async function orders_checkout_a_card_field_another_site_and_a_text_reply() {
    await installShop();
    await signInShop(agent, "agent");
    const tab = await openShop();
    Assert.deepEqual(body(await shopCall(tab, "orders")), { orders: [] }, "the orders");
    await shopCall(tab, "addToBasket", [1, 2]);
    const placed = body(await shopCall(tab, "checkout", ["invoice"]));
    Assert.equal(placed.order.lines, 1, "a checkout places the basket");
    Assert.deepEqual(
      body(await shopCall(tab, "placeOrder", ["invoice"])).data.placeOrder.id,
      "order-2",
      "and so does the GraphQL mutation",
    );
    Assert.equal(body(await shopCall(tab, "orders")).orders.length, 2, "both are orders");

    const notice = await shopCall(tab, "notice");
    Assert.deepEqual([notice.status, notice.type], [200, "text/plain"], "a reply that is not JSON");

    const ads = await shopCall(tab, "ads");
    Assert.equal(ads.status, 200, "a request to another site");
    const adLog = (await shopLog()).at(-1);
    Assert.equal(adLog?.host, "example.org", "went to example.org");
    Assert.equal(adLog?.user, null, "without the shop's session");

    const hasCard = () =>
      SpecialPowers.spawn(
        tab.linkedBrowser,
        [],
        () => !!content.document.querySelector('input[autocomplete="cc-number"]'),
      );
    Assert.ok(!(await hasCard()), "no card field at first");
    await shopCall(tab, "showCardField");
    Assert.ok(await hasCard(), "the card field, shown by the page");
    const pay = await openShop({ query: "pay=1" });
    Assert.ok(
      await SpecialPowers.spawn(
        pay.linkedBrowser,
        [],
        () => !!content.document.querySelector('input[autocomplete="cc-number"]'),
      ),
      "a page opened with pay=1 shows it from the start",
    );
  }),
);

add_task(
  shopTask(async function the_page_calls_another_host_of_the_shop_with_its_session() {
    await installShop();
    await signInShop(agent, "agent");
    const tab = await openShop({ query: "api=test1.example.com" });
    Assert.equal((await shopCall(tab, "product", [3])).status, 200, "a read on test1.example.com");
    Assert.equal((await shopCall(tab, "addToBasket", [3, 1])).status, 200, "and a write");
    const [read, write] = await shopLog();
    Assert.deepEqual(
      [read.host, read.user, write.host, write.user, write.csrf, write.fetchSite],
      ["test1.example.com", "agent", "test1.example.com", "agent", "agent-csrf", "same-site"],
      "both with the session, which every host of example.com gets",
    );
    Assert.equal(
      shopApi("/api/basket", "test1.example.com"),
      "https://test1.example.com/api/basket",
    );

    const outside = await fetch(shopApi("/api/products/1", "example.org"));
    Assert.equal(outside.status, 404, "the shop's API is not on another site");
  }),
);
