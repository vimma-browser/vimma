/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 8 and decision 6, and docs/security/
// 23-recorded-apis.md RA7. A request whose path, GraphQL operation name, body field names or a
// write's variable names read as ordering or paying, and any request made while its tab's page
// shows a payment card field, leaves no shape: the seen list and the stop's notice give only
// their number. A GraphQL read's variables (a listing sorted by `order`) are not read.

"use strict";

/* global installShop, signInShop, openShop, shopCall, addShopTask, shopAgentContainer,
   withShopRecording, startShopRecording, untilShopStopped, shopNoticeText, typeShopCommand
   -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

addShopTask(async function order_and_payment_requests_leave_no_shape() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    const pay = await openShop({ query: "pay=1" });
    await startShopRecording(shop);

    await shopCall(shop, "product", [1]);
    await shopCall(shop, "addToBasket", [1, 2]);
    await until(() => ApiRecorder.status()?.count === 2, "a read and a write seen");
    // A GraphQL read sorted by its `order` variable, by GET with its hash, is recorded.
    const listing = await shopCall(shop, "categoryGraphqlGet", ["fruit", "desc"]);
    Assert.deepEqual(
      JSON.parse(listing.text).data.category.items.map((/** @type {{ id: string }} */ p) => p.id),
      ["3", "6"],
      "the listing answered, sorted",
    );
    await until(() => ApiRecorder.status()?.count === 3, "the sorted listing seen");
    // Words of behaviour 8: a path, a GraphQL operation's name, a write's variable name.
    Assert.equal((await shopCall(shop, "orders")).status, 200, "the orders answered");
    Assert.equal((await shopCall(shop, "checkout", ["invoice"])).status, 200, "a checkout");
    Assert.equal((await shopCall(shop, "placeOrder", ["invoice"])).status, 200, "an order");
    Assert.equal((await shopCall(shop, "sortList", ["desc"])).status, 200, "a list sorted");
    // A card field on the page: every request of the tab is left out while it shows.
    await shopCall(shop, "showCardField");
    Assert.equal((await shopCall(shop, "search", ["oat"])).status, 200, "a search");
    Assert.equal((await shopCall(pay, "session")).status, 200, "a read on a payment page");
    await until(() => ApiRecorder.running?.excluded === 6, "six requests left out");
    Assert.equal(ApiRecorder.status()?.count, 3, "and no operation added");

    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    await until(
      () =>
        shopNoticeText() ===
        "recording shop stopped: 3 operations seen, 6 requests not recorded (order or " +
          "payment) (:api lists them)",
      "the stop gives their number",
    );
    Assert.deepEqual(
      seen.description.operations.map((op) => op.id),
      ["get-api-products-p1", "graphql-Category", "post-api-basket-items"],
      "no shape of an order, a checkout, a sort of the list or a request beside a card field",
    );
    Assert.deepEqual(
      Object.keys(
        seen.description.operations.find((op) => op.id === "graphql-Category")?.graphql
          ?.variables ?? {},
      ).sort(),
      ["order", "orderBy", "slug"],
      "the listing keeps its variables",
    );
    Assert.equal(seen.description.excluded, 6, "the seen list counts them");
    const text = JSON.stringify(seen);
    for (const word of [
      "orders",
      "checkout",
      "PlaceOrder",
      "SortList",
      "search",
      "session",
      "payment",
    ]) {
      Assert.ok(!text.includes(word), `the seen list does not hold "${word}"`);
    }
  });
});

// Behaviour 66, decision 44, RA18: a metrics batch whose reply holds no named field and an
// anti-bot sensor's post leave no shape and are counted apart, as telemetry.
addShopTask(async function telemetry_posts_leave_no_shape_and_are_counted() {
  await installShop();
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    await shopCall(shop, "product", [1]);
    Assert.equal((await shopCall(shop, "metrics")).status, 200, "the metrics batch answered");
    Assert.equal((await shopCall(shop, "sensor")).status, 201, "the sensor's post answered");
    await until(() => ApiRecorder.status()?.count === 1, "the read seen");
    await until(() => ApiRecorder.running?.telemetry === 2, "two requests left out as telemetry");
    Assert.equal(ApiRecorder.running?.excluded, 0, "not as order or payment");

    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    await until(
      () =>
        shopNoticeText() ===
        "recording shop stopped: 1 operation seen, 2 requests not recorded (telemetry) " +
          "(:api lists them)",
      "the stop gives their number",
    );
    Assert.deepEqual(
      seen.description.operations.map((op) => op.id),
      ["get-api-products-p1"],
      "no shape of either",
    );
    Assert.equal(seen.description.telemetry, 2, "the seen list counts them");
    const text = JSON.stringify(seen);
    for (const word of ["metrics", "EGO9X1Mg0", "sensor"]) {
      Assert.ok(!text.includes(word), `the seen list does not hold "${word}"`);
    }
  });
});
