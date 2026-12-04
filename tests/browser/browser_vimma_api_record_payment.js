/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 8 and decision 6, and docs/security/
// 23-recorded-apis.md RA7. A request whose path, GraphQL operation name or body field names read
// as ordering or paying, and any request made while its tab's page shows a payment card field,
// leaves no shape: the seen list and the stop's notice give only their number.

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
    // Words of behaviour 8: a path, a GraphQL operation's name.
    Assert.equal((await shopCall(shop, "orders")).status, 200, "the orders answered");
    Assert.equal((await shopCall(shop, "checkout", ["invoice"])).status, 200, "a checkout");
    Assert.equal((await shopCall(shop, "placeOrder", ["invoice"])).status, 200, "an order");
    // A card field on the page: every request of the tab is left out while it shows.
    await shopCall(shop, "showCardField");
    Assert.equal((await shopCall(shop, "search", ["oat"])).status, 200, "a search");
    Assert.equal((await shopCall(pay, "session")).status, 200, "a read on a payment page");
    await until(() => ApiRecorder.running?.excluded === 5, "five requests left out");
    Assert.equal(ApiRecorder.status()?.count, 2, "and no operation added");

    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    await until(
      () =>
        shopNoticeText() ===
        "recording shop stopped: 2 operations seen, 5 requests not recorded (order or " +
          "payment) (:api lists them)",
      "the stop gives their number",
    );
    Assert.deepEqual(
      seen.description.operations.map((op) => op.id),
      ["get-api-products-p1", "post-api-basket-items"],
      "no shape of an order, a checkout, or a request beside a card field",
    );
    Assert.equal(seen.description.excluded, 5, "the seen list counts them");
    const text = JSON.stringify(seen);
    for (const word of ["orders", "checkout", "PlaceOrder", "search", "session", "payment"]) {
      Assert.ok(!text.includes(word), `the seen list does not hold "${word}"`);
    }
  });
});
