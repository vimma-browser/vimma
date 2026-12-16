/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 1 to 4, 14, 32, 33 and 35, decisions 1 and 2.
// `:api record <name>` refuses, with the reason, outside the agent workspace, on a page that is
// not https or is on a local host, in a private window, while a recording runs, for a name a
// service of another kind has, and with MCP off; otherwise it asks behaviour 2's question, and
// `y` starts a recording whose mark, `● rec shop 9`, every window's status bar shows while it
// runs. It stops on `:api record stop`, with its tab, with the agent workspace, with MCP turned
// off, and at its caps of time and requests from `[mcp]`; a stop the user did not ask for names
// its reason, and a running recording keeps the caps it started with. The fixture shop is
// head_vimma_api_record.js's.

"use strict";

/* global waitUntil, runCommandLine, shownNoticeText, shownPromptText -- from head.js */
/* global installShop, signInShop, openShop, shopCall, addShopTask, shopAgentContainer,
   withShopRecording, showShopTab, startShopRecording, shopStatusText, untilShopStopped,
   SHOP_PAGE -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);

// Decision 73: the risk first, then what is kept in a person's words.
const SENTENCES =
  "The site may not allow automated use and may restrict your account. Vimma keeps how its " +
  "requests are built, and of their values only fixed ones such as a store's id, which you see " +
  "first.";
const QUESTION = `Record example.com as "shop"? ${SENTENCES}   y record · n no`;
const STARTED =
  "recording shop on example.com: reload the page, then do what agents will do there " +
  "(search, open a product, add one to the basket) · :api record stop when done";

/**
 * A tab of the agent workspace on `url`, loaded or failed to load, closed after the task.
 * @param {string} url
 */
async function agentTabOn(url) {
  const tab = gBrowser.addTab(url, {
    userContextId: shopAgentContainer(),
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  registerCleanupFunction(() => tab.isConnected && BrowserTestUtils.removeTab(tab));
  await waitUntil(
    () =>
      tab.linkedBrowser.currentURI?.spec === url &&
      !tab.linkedBrowser.webProgress?.isLoadingDocument,
    `the tab is on ${url}`,
  );
  return tab;
}

/**
 * Why `:api record <name>` is refused in `win`, or "".
 * @param {BrowserWindow} win @param {string | null} [name]
 */
const refusalIn = (win, name = /** @type {string | null} */ ("shop")) => {
  const r = ApiRecorder.check(win, name);
  return "error" in r ? r.error : "";
};
const refusal = (name = /** @type {string | null} */ ("shop")) =>
  refusalIn(/** @type {BrowserWindow} */ (window), name);

// Behaviours 1 and 32: each refusal says why, before any question, and nothing is recorded.
addShopTask(async function each_refusal_says_why_before_any_question() {
  await installShop();
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();

    // Decision 73: the refusal names the way to the agent workspace.
    const elsewhere =
      "this tab is not in the agent workspace. :ws agent, open the site there, then record";
    Assert.equal(refusal(), elsewhere, "a tab of the user's own workspace");
    await runCommandLine("api record shop");
    await waitUntil(() => shownNoticeText() === `api record: ${elsewhere}`, "the command says why");
    Assert.equal(shownPromptText(), "", "and asks nothing");
    await runCommandLine("api record");
    await waitUntil(() => shownNoticeText() === `api record: ${elsewhere}`, "also without a name");
    Assert.equal(shownPromptText(), "", "and asks nothing without a name either");

    await showShopTab(shop);
    Assert.deepEqual(
      ApiRecorder.check(window, "shop"),
      { site: "example.com", name: "shop" },
      "the shop",
    );
    Assert.deepEqual(
      ApiRecorder.check(window, null),
      { site: "example.com", name: "example" },
      "no name takes one from the site",
    );

    const plain = await agentTabOn(
      SHOP_PAGE.replace("https://example.com", "http://mochi.test:8888"),
    );
    await showShopTab(plain);
    Assert.stringContains(refusal(), "the page is not https", "an http page");
    Assert.stringContains(refusal(null), "the page is not https", "an http page, no name");
    const local = await agentTabOn("https://localhost/");
    await showShopTab(local);
    Assert.stringContains(refusal(), "localhost is a local address", "a local host");
    const ip = await agentTabOn("https://127.0.0.1/");
    await showShopTab(ip);
    Assert.stringContains(refusal(), "127.0.0.1 is a local address", "an IP address");
    Assert.stringContains(refusal(null), "127.0.0.1 is a local address", "an IP, no name");
    await showShopTab(shop);

    // The name of a published service in apis/ is taken; a recording would replace its file.
    const apis = PathUtils.join(dir, "apis");
    await IOUtils.makeDirectory(apis);
    await IOUtils.writeUTF8(
      PathUtils.join(apis, "shop.toml"),
      'spec = "https://example.com/openapi.json"\nbase = "https://example.com"\n',
    );
    await ConfigHost.reload();
    Assert.ok(
      ApiHost.rows.some((/** @type {{ fileName: string }} */ r) => r.fileName === "shop.toml"),
      "apis/shop.toml is read",
    );
    Assert.equal(
      refusal(),
      "the name shop is taken by apis/shop.toml: choose another name",
      "a published service's name",
    );
    // Decision 73: a name from the site that another service holds is refused, never changed.
    await IOUtils.writeUTF8(
      PathUtils.join(apis, "example.toml"),
      'spec = "https://example.com/openapi.json"\nbase = "https://example.com"\n',
    );
    await ConfigHost.reload();
    Assert.equal(
      refusal(null),
      "the name example is taken by apis/example.toml: choose another name",
      "the site's name, taken",
    );
    await IOUtils.remove(PathUtils.join(apis, "example.toml"));
    await ConfigHost.reload();
    Assert.deepEqual(
      ApiRecorder.check(window, "market"),
      { site: "example.com", name: "market" },
      "another",
    );
    await IOUtils.remove(PathUtils.join(apis, "shop.toml"));
    await ConfigHost.reload();

    await startShopRecording(shop, "market");
    Assert.equal(
      refusal(),
      "market is recording example.com: :api record stop first",
      "one recording at a time",
    );
    ApiRecorder.stop();

    const priv = await BrowserTestUtils.openNewBrowserWindow({ private: true });
    Assert.equal(
      refusalIn(/** @type {BrowserWindow} */ (priv)),
      "a private window has no agent workspace to record",
      "a private window",
    );
    await BrowserTestUtils.closeWindow(priv);

    await SpecialPowers.pushPrefEnv({ set: [[MCP_ENABLED_PREF, false]] });
    await VimmaControl.settled();
    Assert.equal(refusal(), "MCP is off: :mcp on, then record", "MCP off");
    await runCommandLine("api record shop");
    await waitUntil(
      () => shownNoticeText().includes("MCP is off: :mcp on, then record"),
      "the command says that MCP is off",
    );
    await SpecialPowers.popPrefEnv();
    await VimmaControl.settled();
    Assert.strictEqual(ApiRecorder.running, null, "nothing was recorded");
  });
});

// Behaviours 2, 3, 4 and 14: the question; `n` records nothing; `y` starts, every window's status
// bar shows the mark with the count of seen operations, and `:api record stop` ends it and
// keeps the seen list.
addShopTask(async function the_question_the_mark_and_the_stop() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async () => {
    const shop = await openShop();
    await showShopTab(shop);

    await runCommandLine("api record shop");
    await waitUntil(() => shownPromptText().includes("Record example.com"), "the question shows");
    Assert.equal(shownPromptText(), QUESTION, "behaviour 2's words");
    EventUtils.synthesizeKey("n");
    await waitUntil(() => shownNoticeText() === "shop: not recorded", "n records nothing");
    Assert.strictEqual(ApiRecorder.running, null, "no recording runs");

    await runCommandLine("api record shop");
    await waitUntil(() => shownPromptText().includes("Record example.com"), "asked again");
    EventUtils.synthesizeKey("y");
    await waitUntil(() => shownNoticeText() === STARTED, "y starts the recording");
    Assert.equal(ApiRecorder.running?.name, "shop", "it runs");
    Assert.equal(ApiRecorder.running?.site, "example.com", "on the tab's site");
    await waitUntil(() => shopStatusText().includes("● rec shop 0"), "the mark shows");

    await shopCall(shop, "product", [1]);
    await shopCall(shop, "search", ["oat"]);
    await shopCall(shop, "basket");
    await waitUntil(
      () => shopStatusText().includes("● rec shop 3 seen"),
      "the mark counts the operations seen",
    );
    const other = await BrowserTestUtils.openNewBrowserWindow();
    await waitUntil(() => shopStatusText(other).includes("● rec shop 3"), "in every window");
    await BrowserTestUtils.closeWindow(other);
    Assert.deepEqual(ApiRecorder.status(), { name: "shop", count: 3 }, "status()");

    await runCommandLine("api record stop");
    await waitUntil(
      () =>
        shownNoticeText() ===
        "recording shop stopped: 3 operations seen · not kept yet: ask an agent to use shop, " +
          "or pick them in :api (Enter, p) · it waits 7 days",
      "the stop says what it saw",
    );
    await waitUntil(() => !shopStatusText().includes("● rec"), "the mark goes");
    await waitUntil(
      () => shopStatusText().includes("○ shop not kept"),
      "a quiet mark says the recording waits to be kept",
    );
    const seen = await untilShopStopped();
    Assert.equal(seen.reason, "command", "stopped by the command");
    Assert.deepEqual(
      seen.description.operations.map((op) => op.id),
      ["get-api-basket", "get-api-products-p1", "get-api-search"],
      "the seen operations",
    );

    await runCommandLine("api record stop");
    await waitUntil(
      () => shownNoticeText() === "api record: no recording runs",
      "a stop without a recording says so",
    );

    // A new recording of the name replaces its seen list (behaviour 14); while it runs, its
    // running mark stands for it.
    await startShopRecording(shop);
    await waitUntil(() => !shopStatusText().includes("○ shop not kept"), "one mark for the name");
    await shopCall(shop, "session");
    await waitUntil(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    await waitUntil(() => shopStatusText().includes("○ shop not kept"), "it waits to be kept");
    Assert.deepEqual(
      ApiRecorder.seen("shop")?.description.operations.map((op) => op.id),
      ["get-api-session"],
      "the new list replaced the old",
    );
    // Forgotten, as `:api remove` forgets it, it has no mark.
    ApiRecorder.forget("shop");
    await waitUntil(
      () => !shopStatusText().includes("not kept"),
      "a forgotten recording has no mark",
    );

    // Decision 72: a recording that saw nothing leaves nothing: no seen list, no mark, no
    // waiting file, and its stop says so.
    await startShopRecording(shop);
    await runCommandLine("api record stop");
    await waitUntil(
      () => shownNoticeText() === "recording shop stopped: no operation seen · nothing to keep",
      "the stop says there is nothing to keep",
    );
    await waitUntil(() => !shopStatusText().includes("● rec"), "the running mark goes");
    Assert.equal(ApiRecorder.seen("shop"), null, "no seen list");
    Assert.ok(!shopStatusText().includes("not kept"), "no mark of a recording that waits");
    await ApiRecorder.saved();
    Assert.ok(
      !(await IOUtils.exists(
        PathUtils.join(PathUtils.profileDir, "vimma", "api-recordings", "shop.json"),
      )),
      "no waiting file",
    );

    // Decision 72: an earlier list of the name, which it did not replace, still waits, and the
    // stop that saw nothing neither counts its operations nor offers to keep them.
    await startShopRecording(shop);
    await shopCall(shop, "session");
    await waitUntil(() => ApiRecorder.status()?.count === 1, "one operation seen");
    ApiRecorder.stop();
    await waitUntil(() => shopStatusText().includes("○ shop not kept"), "the earlier list waits");
    await startShopRecording(shop);
    await runCommandLine("api record stop");
    await waitUntil(
      () => shownNoticeText() === "recording shop stopped: no operation seen · nothing to keep",
      "the empty stop says so, not the earlier list's count",
    );
    Assert.deepEqual(
      ApiRecorder.seen("shop")?.description.operations.map((op) => op.id),
      ["get-api-session"],
      "the earlier list stays",
    );
    await waitUntil(() => shopStatusText().includes("○ shop not kept"), "with its mark");
    ApiRecorder.forget("shop");
  });
});

// Decision 73: `:api record` with no name asks with one from the tab's site, and `y` records
// under it.
addShopTask(async function no_name_records_under_the_sites_name() {
  await installShop();
  await withShopRecording("", async () => {
    const shop = await openShop();
    await showShopTab(shop);
    await runCommandLine("api record");
    await waitUntil(() => shownPromptText().includes("Record example.com"), "the question shows");
    Assert.equal(
      shownPromptText(),
      `Record example.com as "example"? ${SENTENCES}   y record · n no`,
      "the name from the site",
    );
    EventUtils.synthesizeKey("y");
    await waitUntil(() => ApiRecorder.running?.name === "example", "it records as example");
    await waitUntil(
      () => shownNoticeText() === STARTED.replace("recording shop", "recording example"),
      "the start's notice names it",
    );
    ApiRecorder.stop();
  });
});

/**
 * Starts a recording on a fresh shop tab, runs `stopIt`, and checks the stop's reason and notice.
 * @param {ShopStopReason} reason @param {string} words
 * @param {(tab: MozTabbrowserTab) => Promise<void>} stopIt
 * @param {() => void} back  shows the user's workspace, behind which openShop hides its tab
 */
async function stopsWith(reason, words, stopIt, back) {
  back();
  const shop = await openShop();
  await startShopRecording(shop);
  await shopCall(shop, "product", [1]);
  await waitUntil(() => ApiRecorder.status()?.count === 1, "one operation seen");
  await stopIt(shop);
  await waitUntil(() => !ApiRecorder.running, `${reason}: the recording stopped`);
  await waitUntil(
    () =>
      shownNoticeText() ===
      `recording shop stopped, ${words}: 1 operation seen · not kept yet: ask an agent to use ` +
        "shop, or pick them in :api (Enter, p) · it waits 7 days",
    `${reason}: the notice names the reason`,
  );
  Assert.equal(ApiRecorder.seen("shop")?.reason, reason, `${reason}: kept with its reason`);
  await waitUntil(() => !shopStatusText().includes("● rec"), `${reason}: the mark goes`);
}

// Behaviour 4: every stop but the command's names its reason.
addShopTask(async function each_stop_names_its_reason() {
  await installShop();
  await withShopRecording("", async ({ back }) => {
    await stopsWith(
      "tab-closed",
      "the tab it started on closed",
      async (tab) => BrowserTestUtils.removeTab(tab),
      back,
    );
    await stopsWith(
      "workspace-closed",
      "the agent workspace was closed",
      async () => {
        // A second tab of the agent workspace, closed with it.
        gBrowser.addTab(SHOP_PAGE, {
          userContextId: shopAgentContainer(),
          triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
        });
        const agent = /** @type {{ id: string }} */ (WorkspaceStore.agent);
        await WorkspaceStore.closeWorkspace(agent.id, { confirmed: true });
      },
      back,
    );
    await stopsWith(
      "mcp-off",
      "MCP was turned off",
      async () => {
        await SpecialPowers.pushPrefEnv({ set: [[MCP_ENABLED_PREF, false]] });
        await VimmaControl.settled();
      },
      back,
    );
    await SpecialPowers.popPrefEnv();
    await VimmaControl.settled();
  });
});

// Behaviours 33 and 35: a recording stops at its caps of requests and of time, which `[mcp]`
// sets within bounds, and keeps the caps it started with when config.toml changes.
addShopTask(async function the_caps_stop_a_recording() {
  await installShop();
  await withShopRecording("", async () => {
    const shop = await openShop();
    await startShopRecording(shop);
    Assert.deepEqual(ApiRecorder.caps, { minutes: 30, requests: 1000 }, "the defaults");
    const r = /** @type {NonNullable<typeof ApiRecorder.running>} */ (ApiRecorder.running);
    Assert.equal(r.endsAt - r.startedAt, 30 * 60_000, "it ends after 30 minutes");
    ApiRecorder.stop();
  });

  await withShopRecording(
    "[mcp]\nrecord_max_requests = 10\nrecord_max_minutes = 2\n",
    async ({ file }) => {
      const shop = await openShop();
      await startShopRecording(shop);
      Assert.deepEqual(ApiRecorder.caps, { minutes: 2, requests: 10 }, "the config's caps");
      // A change to the file applies to the next recording, not to this one.
      await IOUtils.writeUTF8(file, "schema = 2\n[mcp]\nrecord_max_requests = 5000\n");
      await ConfigHost.reload();
      Assert.deepEqual(ApiRecorder.caps, { minutes: 2, requests: 10 }, "kept while it runs");
      // A reply that is not JSON is not observed, so it counts towards no cap.
      await shopCall(shop, "notice");
      for (let i = 1; i <= 9; i++) await shopCall(shop, "product", [i]);
      await waitUntil(() => ApiRecorder.status()?.count === 1, "nine reads of one operation");
      Assert.ok(ApiRecorder.running, "nine observed requests: still running");
      await shopCall(shop, "search", ["rye"]);
      const seen = await untilShopStopped();
      Assert.equal(seen.reason, "requests", "the tenth observed request stopped it");
      await waitUntil(
        () =>
          shownNoticeText() ===
          "recording shop stopped, it observed 10 requests ([mcp] record_max_requests): " +
            "2 operations seen · not kept yet: ask an agent to use shop, or pick them in :api " +
            "(Enter, p) · it waits 7 days",
        "the notice names the cap",
      );
      Assert.deepEqual(
        seen.description.operations.map((op) => op.id),
        ["get-api-products-p1", "get-api-search"],
        "and what it saw is kept",
      );
    },
  );

  await withShopRecording("[mcp]\nrecord_max_minutes = 2\n", async () => {
    ApiRecorder.limits.minuteMs = 300;
    const shop = await openShop();
    await startShopRecording(shop);
    await waitUntil(() => !ApiRecorder.running, "the time cap stops it");
    await waitUntil(
      () =>
        shownNoticeText() ===
        "recording shop stopped, it ran 2 minutes ([mcp] record_max_minutes): no operation " +
          "seen · nothing to keep",
      "the notice names the cap",
    );
    // Decision 72: it saw nothing, so nothing waits.
    Assert.equal(ApiRecorder.seen("shop"), null, "no seen list");
  });
});
