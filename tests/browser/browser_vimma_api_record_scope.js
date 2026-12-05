/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 7, 32 and 50, decisions 2 and 36, and
// docs/security/23-recorded-apis.md RA4 and RA14. A recording observes only the script-made JSON
// requests of the agent containers (the agent workspace's own and each conversation's own) whose
// top-level page and address are on the site: requests of
// another workspace, of another site, of a private window, a document load, a reply that is not
// JSON, a page of another site calling the site, and Vimma's own requests from the parent are
// not observed. A request a service worker passes on is kept once.

"use strict";

/* global installShop, signInShop, openShop, shopCall, addShopTask, shopAgentContainer,
   shopOtherContainer, shopApi, shopLog, withShopRecording, startShopRecording, untilShopStopped,
   SHOP_PAGE -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { NetUtil: RecordNetUtil } = ChromeUtils.importESModule(
  "resource://gre/modules/NetUtil.sys.mjs",
);
const { ApiNet } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

const PROBE_PAGE = SHOP_PAGE.replace(
  "file_vimma_api_record_shop.html",
  "file_vimma_api_record_probe.html",
);

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** Stops the recording and gives the ids of its seen operations. */
const stoppedIds = () => {
  ApiRecorder.stop();
  return ApiRecorder.seen("shop")?.description.operations.map((op) => op.id) ?? [];
};

/**
 * A tab in the container `userContextId` (0: none) of `win` on `url`, loaded.
 * @param {number} userContextId @param {string} url @param {BrowserWindow} [win]
 */
async function tabIn(userContextId, url, win = /** @type {BrowserWindow} */ (window)) {
  const tab = win.gBrowser.addTab(url, {
    userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, { wantLoad: url });
  return tab;
}

/**
 * Vimma's own recorded call of `url` in the container `userContextId`, with the site's session
 * (services/api-net.mjs, docs/specs/recorded-apis.md behaviour 24); its session-only denies of
 * the local network are taken off afterwards.
 * @param {string} url @param {number} userContextId
 */
async function recordedCall(url, userContextId) {
  const r = await ApiNet.send({
    url,
    method: "GET",
    body: null,
    contentType: null,
    maxBytes: 1024 * 1024,
    timeoutMs: 10_000,
    userContextId,
    session: { origin: "https://example.com", referrer: "https://example.com/" },
  });
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === "https://example.com"
    ) {
      Services.perms.removePermission(p);
    }
  }
  return r.kind;
}

/**
 * Sends a GET for `url` from the parent process in the container `userContextId` as a fetch
 * with a system loading principal and the site's origin as the triggering principal, as a
 * channel of Vimma's own could, and waits for its end.
 * @param {string} url @param {number} userContextId
 */
function parentRequest(url, userContextId) {
  const uri = Services.io.newURI(url);
  const channel = RecordNetUtil.newChannel({
    uri,
    loadingPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    triggeringPrincipal: Services.scriptSecurityManager.createContentPrincipal(uri, {
      userContextId,
    }),
    securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
    contentPolicyType: Ci.nsIContentPolicy.TYPE_FETCH,
  });
  channel.loadInfo.originAttributes = { userContextId };
  return new Promise((resolve) =>
    RecordNetUtil.asyncFetch(channel, (_stream, status) => resolve(status)),
  );
}

// Behaviour 7: only the agent workspace's script-made JSON requests to the site, from a page on
// the site, are observed.
addShopTask(async function what_a_recording_does_not_observe() {
  await installShop();
  const agent = shopAgentContainer();
  const other = shopOtherContainer("record-scope-other");
  await signInShop(agent, "agent");
  await signInShop(other, "other");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);

    // Another workspace's tab on the site.
    const elsewhere = await openShop({ userContextId: other });
    Assert.equal((await shopCall(elsewhere, "basket")).status, 200, "its basket answered");
    // Another site, from the shop's page.
    Assert.equal((await shopCall(shop, "ads")).status, 200, "the other site answered");
    // A reply that is not JSON.
    Assert.equal((await shopCall(shop, "notice")).type, "text/plain", "a text reply");
    // A document load of the API in the agent workspace.
    const doc = await tabIn(agent, shopApi("/api/orders"));
    // A page of another site, in the agent workspace, that calls the shop.
    const foreign = await tabIn(
      agent,
      `${SHOP_PAGE.replace("https://example.com", "https://example.org")}?api=example.com`,
    );
    await shopCall(foreign, "session").catch(() => null);
    // Vimma's own request from the parent, in the agent workspace's container.
    await parentRequest(shopApi("/api/session"), agent);
    Assert.equal(await recordedCall(shopApi("/api/basket"), agent), "reply", "a recorded call");
    // A private window's tab on the site.
    const priv = /** @type {BrowserWindow} */ (
      await BrowserTestUtils.openNewBrowserWindow({ private: true })
    );
    const privTab = await tabIn(0, SHOP_PAGE, priv);
    Assert.equal((await shopCall(privTab, "search", ["oat"])).status, 200, "the search answered");
    await BrowserTestUtils.closeWindow(priv);
    BrowserTestUtils.removeTab(doc);
    BrowserTestUtils.removeTab(foreign);

    // The control: the agent workspace's own request to the site is observed.
    await shopCall(shop, "product", [1]);
    await until(() => ApiRecorder.status()?.count === 1, "the shop's own request is seen");
    Assert.deepEqual(stoppedIds(), ["get-api-products-p1"], "and nothing else was");
    Assert.equal(ApiRecorder.seen("shop")?.description.excluded, 0, "nothing was left out");
  });
});

// Behaviour 7 and decision 2: the site's own requests are those its own documents make. A frame
// of another site inside the site's page calling the site's API is not the site, and a request
// whose upload is over the body limit is not observed at all, so that the parent never reads it.
addShopTask(async function a_frame_of_another_site_and_a_large_upload_are_not_observed() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);

    const frameUrl = `${SHOP_PAGE.replace("https://example.com", "https://example.org")}?api=example.com`;
    await SpecialPowers.spawn(shop.linkedBrowser, [frameUrl], (url) => {
      const frame = content.document.createElement("iframe");
      frame.src = url;
      const loaded = new Promise((resolve) => frame.addEventListener("load", () => resolve(true)));
      content.document.body.append(frame);
      return loaded;
    });
    const frame = /** @type {BrowsingContext} */ (shop.linkedBrowser.browsingContext?.children[0]);
    await SpecialPowers.spawn(frame, [], async () => {
      try {
        await content.wrappedJSObject.session();
      } catch {
        // The shop sends no CORS header for another site: the frame gets no reply.
      }
    });
    await until(
      async () => (await shopLog()).some((e) => e.path === "/api/session"),
      "the frame's request reached the shop",
    );

    const big = await SpecialPowers.spawn(shop.linkedBrowser, [], async () => {
      const r = await content.wrappedJSObject.send(
        "POST",
        "/api/favourites",
        Cu.cloneInto({ product: 1, note: "x".repeat(600 * 1024) }, content),
      );
      return r.status;
    });
    Assert.greater(big, 0, "the large upload was answered");

    await shopCall(shop, "product", [1]);
    await until(
      () => ApiRecorder.seenNames.length === 0 && (ApiRecorder.status()?.count ?? 0) >= 1,
      "the shop's own read is seen",
    );
    Assert.deepEqual(
      stoppedIds(),
      ["get-api-products-p1"],
      "and neither the frame's nor the upload",
    );
  });
});

// Phase 0 found that a request a service worker passes on is seen twice, as the page's and as the
// worker's own: the recorder keeps the page's alone.
addShopTask(async function a_request_a_service_worker_passes_on_is_kept_once() {
  const agent = shopAgentContainer();
  await withShopRecording("", async () => {
    const probe = await tabIn(agent, PROBE_PAGE);
    registerCleanupFunction(() => probe.isConnected && BrowserTestUtils.removeTab(probe));
    await shopCall(probe, "installWorker");
    await until(
      async () => (await shopCall(probe, "controlled")).text === "true",
      "the worker controls the page",
    );
    await startShopRecording(probe);
    const passed = await shopCall(probe, "viaFetch", ["case=api&sw=pass&n=1", "{}"]);
    Assert.equal(passed.status, 200, "the worker passed the request on");
    await until(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    const ops = (await untilShopStopped()).description.operations;
    Assert.equal(ops.length, 1, "one operation");
    Assert.equal(ops[0].seen, 1, "seen once, not twice");
    await shopCall(probe, "removeWorkers");
    BrowserTestUtils.removeTab(probe);
  });
});

/**
 * A conversation's own container (M80), deleted after the task.
 * @returns {number}
 */
function conversationContainer() {
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  const id = WorkspaceStore.createConversationContainer(uid);
  registerCleanupFunction(() => WorkspaceStore.deleteConversationContainer(uid));
  Assert.ok(WorkspaceStore.isConversationContainer(id), "a conversation's container");
  return id;
}

// Decision 36, behaviour 50, RA14: agents open tabs in the agent workspace's own container and in
// each conversation's, so every recording observes all of them, whoever started it; another
// workspace of the user's stays out. `:api record` starts on a conversation's tab too.
addShopTask(async function every_agent_container_is_observed_and_no_other() {
  await installShop();
  const one = conversationContainer();
  const two = conversationContainer();
  const other = shopOtherContainer("record-scope-mine");
  await withShopRecording("", async () => {
    const own = await openShop();
    const first = await openShop({ userContextId: one });
    const second = await openShop({ userContextId: two });
    const mine = await openShop({ userContextId: other });
    // The user records from a conversation's tab, which is an agent's.
    await startShopRecording(first);
    Assert.equal(ApiRecorder.running?.site, "example.com", "recording from a conversation's tab");

    await shopCall(first, "product", [1]);
    await shopCall(own, "search", ["oat"]);
    await shopCall(second, "basket");
    Assert.greater((await shopCall(mine, "session")).status, 0, "the user's own tab was answered");
    await until(() => ApiRecorder.status()?.count === 3, "three agent containers' requests seen");
    Assert.deepEqual(
      stoppedIds(),
      ["get-api-basket", "get-api-products-p1", "get-api-search"],
      "the agent workspace's and both conversations' requests, and not the user's workspace's",
    );
  });
});
