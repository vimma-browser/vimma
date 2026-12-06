/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 8 and decision 6, and docs/security/
// 23-recorded-apis.md RA7. A request whose path, GraphQL operation name, body field names or a
// write's variable names read as ordering or paying, and any request made while its tab's page
// shows a payment card field, leaves no shape: the seen list and the stop's notice give only
// their number. A GraphQL read's variables (a listing sorted by `order`) are not read.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global installShop, signInShop, openShop, shopCall, addShopTask, shopAgentContainer,
   withShopRecording, startShopRecording, untilShopStopped, shopNoticeText, typeShopCommand
   -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

// A frame of the last task is kept busy for up to 11 s at a time.
requestLongerTimeout(2);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { AgentActors } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/actors/AgentActors.sys.mjs",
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
          "payment) · not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · " +
          "gone when Vimma quits",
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
        "recording shop stopped: 1 operation seen, 2 requests not recorded (telemetry) · " +
          "not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · gone when " +
          "Vimma quits",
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

// Behaviour 66, decision 54, RA18: an OpenTelemetry export whose reply only acknowledges, and a
// tracker's JSON sent as text/plain to another host of the site with no header of its script, are
// telemetry too; the shop's basket write and its own text/plain write are kept.
addShopTask(async function acknowledged_exports_and_tracker_beacons_are_telemetry() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    Assert.equal((await shopCall(shop, "addToBasket", [1, 2])).status, 200, "a basket write");
    Assert.equal((await shopCall(shop, "note", [3])).status, 200, "a text/plain write of its own");
    Assert.equal((await shopCall(shop, "otlpTrace")).status, 200, "the export answered");
    Assert.equal((await shopCall(shop, "trackerEvents")).status, 200, "the tracker answered");
    await until(() => ApiRecorder.status()?.count === 2, "the shop's two writes seen");
    await until(() => ApiRecorder.running?.telemetry === 2, "two requests left out as telemetry");

    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    await until(
      () =>
        shopNoticeText() ===
        "recording shop stopped: 2 operations seen, 2 requests not recorded (telemetry) · " +
          "not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · gone when " +
          "Vimma quits",
      "the stop gives their number",
    );
    Assert.deepEqual(
      seen.description.operations.map((op) => op.id).sort(),
      ["post-api-basket-items", "post-api-list-note"],
      "the shop's writes are kept, and no shape of the export or the tracker's events",
    );
    const text = JSON.stringify(seen);
    for (const word of ["otlp", "bulk", "test1", "commands"]) {
      Assert.ok(!text.includes(word), `the seen list does not hold "${word}"`);
    }
  });
});

/**
 * Keeps the process of `bc` busy for `ms`, from before the next message Vimma sends there, as a
 * heavy frame or a busy machine would (browser_vimma_login_fill.js has the same): once a spawn
 * sent after it has come back from `other`, the busy one is on its way to `bc`'s process.
 * @param {BrowsingContext} bc @param {number} ms @param {BrowsingContext} other
 */
async function busyFrame(bc, ms, other) {
  const idle = SpecialPowers.spawn(bc, [ms], (/** @type {number} */ t) => {
    const end = Date.now() + t;
    let turns = 0;
    while (Date.now() < end) turns++;
    return turns;
  });
  await SpecialPowers.spawn(other, [], () => {});
  return { idle };
}

/** The example.org frame of a shop page opened with `?frame=`, once it has loaded. @param {MozTabbrowserTab} tab */
async function frameOf(tab) {
  const top = /** @type {BrowsingContext} */ (tab.linkedBrowser.browsingContext);
  await TestUtils.waitForCondition(
    () =>
      /** @type {CanonicalBrowsingContext | undefined} */ (top.children[0])?.currentWindowGlobal
        ?.documentURI?.host === "example.org",
    "the frame of another site has loaded",
  );
  const frame = /** @type {BrowsingContext} */ (top.children[0]);
  await SpecialPowers.spawn(frame, [], () =>
    ContentTaskUtils.waitForCondition(() => content.document.readyState === "complete"),
  );
  return { top, frame };
}

// Behaviour 8's payment signal when a frame answers late (docs/security/23-recorded-apis.md
// RA7): a frame of another site that has not said within 3 s whether it shows a card field is
// waited for once more, so that a frame slow to answer on a busy machine does not leave out a
// basket page's requests; one that then says yes, or still has not answered, leaves the request
// out as before.
addShopTask(async function a_frame_that_answers_late_is_waited_for_once() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const plain = await openShop({ query: "frame=plain" });
    const card = await openShop({ query: "frame=pay" });
    const p = await frameOf(plain);
    const c = await frameOf(card);
    // Each frame's own process, so that its busy loop delays only its answer, not the request.
    for (const { top, frame } of [p, c]) {
      Assert.notEqual(
        /** @type {CanonicalBrowsingContext} */ (frame).currentWindowGlobal?.osPid,
        /** @type {CanonicalBrowsingContext} */ (top).currentWindowGlobal?.osPid,
        "the frame of another site answers in a process of its own",
      );
    }
    await startShopRecording(plain);

    // Busy past the first wait, within the second: no card field, so the request is kept.
    let { idle } = await busyFrame(p.frame, 4500, p.top);
    const asked = Date.now();
    Assert.equal((await shopCall(plain, "product", [1])).status, 200, "the page's read");
    await until(() => ApiRecorder.status()?.count === 1, "the read is seen");
    Assert.greaterOrEqual(Date.now() - asked, 3000, "after the first wait had ended");
    await idle;
    Assert.equal(ApiRecorder.running?.excluded, 0, "and nothing left out");

    // As late, with a card field: left out.
    ({ idle } = await busyFrame(c.frame, 4500, c.top));
    Assert.equal((await shopCall(card, "basket")).status, 200, "a read beside a late card field");
    await until(() => ApiRecorder.running?.excluded === 1, "left out");
    await idle;

    // Past both waits: counted as a card field, as a doubt always was.
    ({ idle } = await busyFrame(p.frame, 11000, p.top));
    Assert.equal((await shopCall(plain, "search", ["oat"])).status, 200, "a search");
    await until(() => ApiRecorder.running?.excluded === 2, "a frame that never answers");
    await idle;

    Assert.equal(ApiRecorder.status()?.count, 1, "the basket and the search left no shape");
  });
});

// A check is shared only by the requests of its first 3 s (RA7): a request made later, after
// the page has shown a card field, is judged by a check of its own, not by the older answers of
// a check that a late frame still holds open.
addShopTask(async function a_request_after_the_first_wait_starts_its_own_check() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const plain = await openShop({ query: "frame=plain" });
    const p = await frameOf(plain);
    await startShopRecording(plain);

    const { idle } = await busyFrame(p.frame, 4500, p.top);
    const asked = Date.now();
    Assert.equal((await shopCall(plain, "product", [1])).status, 200, "a read, its check open");
    await TestUtils.waitForCondition(
      () => Date.now() - asked >= 3300,
      "the first check is past its first wait",
      100,
      100,
    );
    Assert.ok(!ApiRecorder.status()?.count, "the read still waits for the late frame");
    await shopCall(plain, "showCardField");
    Assert.equal((await shopCall(plain, "search", ["oat"])).status, 200, "a search, later");
    await until(() => ApiRecorder.running?.excluded === 1, "the later search is left out");
    await until(() => ApiRecorder.status()?.count === 1, "the read is kept");
    await idle;
    Assert.equal(ApiRecorder.running?.excluded, 1, "and only the search left out");
  });
});

/**
 * A browser whose frames answer the card check as `answers` says, each after `at` ms: `true`,
 * `false`, "reject" (the frame went away) or "never".
 * @param {{ at: number, answer: boolean | "reject" | "never" }[]} answers
 */
function fakeBrowser(answers) {
  const frames = answers.map(({ at, answer }) => ({
    currentWindowGlobal: {
      getActor: () => ({
        sendQuery: () =>
          new Promise((resolve, reject) => {
            if (answer === "never") return;
            setTimeout(
              () => (answer === "reject" ? reject(new Error("gone")) : resolve(answer)),
              at,
            );
          }),
      }),
    },
  }));
  return /** @type {MozBrowser} */ (
    /** @type {unknown} */ ({
      browsingContext: { getAllBrowsingContextsInSubtree: () => frames },
    })
  );
}

// The second wait of agentCards (behaviour 8, RA7), frame by frame: an answer within either
// wait counts as it says, and a frame that goes away at any time, answers after both waits or
// never answers counts as a card field. Without lateMs (the agent checkpoint's call, C6) a late
// frame counts at once and a frame gone counts as none, as before.
add_task(async function agent_cards_waits_once_more_for_a_late_frame() {
  const ms = 500;
  const cases =
    /** @type {[string, { at: number, answer: boolean | "reject" | "never" }[], number, boolean][]} */ ([
      ["no card, in time", [{ at: 10, answer: false }], ms, false],
      ["gone in time", [{ at: 10, answer: "reject" }], ms, true],
      ["gone in time, without a second wait", [{ at: 10, answer: "reject" }], 0, false],
      ["no card, after both waits", [{ at: 1250, answer: false }], ms, true],
      ["no frame to ask", [], ms, true],
      ["no frame to ask, without a second wait", [], 0, false],
      ["no card, late", [{ at: 750, answer: false }], ms, false],
      ["a card, late", [{ at: 750, answer: true }], ms, true],
      ["gone after the first wait", [{ at: 750, answer: "reject" }], ms, true],
      ["never", [{ at: 0, answer: "never" }], ms, true],
      ["no card, late, without a second wait", [{ at: 750, answer: false }], 0, true],
      [
        "two frames, one late",
        [
          { at: 10, answer: false },
          { at: 750, answer: false },
        ],
        ms,
        false,
      ],
    ]);
  for (const [name, answers, lateMs, card] of cases) {
    Assert.equal(await AgentActors.agentCards(fakeBrowser(answers), ms, { lateMs }), card, name);
  }
});
