/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 69 and decision 47, and
// docs/security/23-recorded-apis.md RA20. A recording counts the script requests to the site's
// own hosts whose replies were pages (HTML, React Server Components) and the script requests to
// other companies' hosts with a JSON reply, for each host, naming the three with the most
// requests; it holds nothing else of them. The user's stop notice, the result of an agent's
// `vimma_api_record` stop and the head of its `vimma_api_find` say so in one line, the last two
// inside the untrusted-content delimiters. The fixture shop (file_vimma_api_record_uncovered.html
// and .sjs) gets one product as its own JSON, its listing as HTML and RSC, and its search from
// example.org, example.net, test1.example.org and test2.example.org.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global loadShopTab, shopCall, addShopTask, shopAgentContainer, withShopRecording,
   startShopRecording, shopNoticeText, typeShopCommand, untilShopStopped
   -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { isRecordAsk } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { UNTRUSTED_OPEN, UNTRUSTED_CLOSE } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent.mjs",
);

const PAGE = `${getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
)}file_vimma_api_record_uncovered.html`;

/** What the fixture's traffic below leaves uncovered, as every place says it. */
const LINE =
  "3 replies were page data, not JSON · 3 requests went to example.org, 2 to example.net, " +
  "1 to test1.example.org and 1 elsewhere, which a recording does not cover";
/** The search words, which no part of the seen list may hold. */
const WORDS = "zebra-oat-7731";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/** The fixture shop in a tab of the agent workspace, hidden behind the shown workspace. */
async function openPage() {
  const tab = await loadShopTab(shopAgentContainer(), PAGE);
  await until(() => tab.hidden, "the page's tab is in the agent workspace");
  registerCleanupFunction(() => {
    if (tab.isConnected) BrowserTestUtils.removeTab(tab);
  });
  return tab;
}

/**
 * The page's traffic: one product as JSON, the listing twice as HTML and once as RSC, the
 * search on four other hosts (fetch and XMLHttpRequest), a reply of another host that is not
 * JSON and a beacon, neither of which is counted. Waits until the recording has counted it.
 * @param {MozTabbrowserTab} tab
 */
async function browse(tab) {
  Assert.equal((await shopCall(tab, "item")).type, "application/json", "the product is JSON");
  Assert.equal((await shopCall(tab, "listing")).type, "text/html", "the listing is HTML");
  await shopCall(tab, "listing");
  Assert.equal((await shopCall(tab, "rsc")).type, "text/x-component", "and RSC");
  for (const [host, n] of /** @type {[string, number][]} */ ([
    ["example.org", 2],
    ["example.net", 2],
    ["test1.example.org", 1],
    ["test2.example.org", 1],
  ])) {
    for (let i = 0; i < n; i++) {
      const r = await shopCall(tab, "search", [host, WORDS]);
      Assert.equal(r.status, 200, `the search on ${host} answers`);
    }
  }
  const xhr = await shopCall(tab, "searchXhr", ["example.org", WORDS]);
  Assert.equal(xhr.status, 200, "the search by XMLHttpRequest answers");
  Assert.equal((await shopCall(tab, "plain", ["example.net"])).type, "text/plain");
  await shopCall(tab, "beacon", ["example.org"]);
  await until(
    () =>
      ApiRecorder.running?.operations === 1 &&
      ApiRecorder.running?.notCovered?.pageData === 3 &&
      ApiRecorder.running?.notCovered?.elsewhere === 1,
    "the recording counted the traffic",
  );
}

/** @param {ShopSeenRecording} seen */
function holdsNothingElse(seen) {
  const text = JSON.stringify(seen);
  Assert.ok(!text.includes(WORDS), "no search word is held");
  Assert.ok(!text.includes("case=search"), "no address of another host is held");
  Assert.deepEqual(
    seen.description.operations.map((op) => op.host),
    ["example.com"],
    "the one operation is the product on the shop's own host",
  );
}

// Behaviour 69: the user's stop says what the recording did not cover, and the seen list keeps
// the counts and three host names, nothing else of those requests.
addShopTask(async function a_stop_says_what_the_recording_did_not_cover() {
  await withShopRecording("", async ({ back }) => {
    const tab = await openPage();
    await startShopRecording(tab);
    await browse(tab);
    await typeShopCommand("api record stop");
    await until(() => shopNoticeText().startsWith("recording shop stopped"), "the stop's notice");
    Assert.equal(
      shopNoticeText(),
      `recording shop stopped: 1 operation seen · ${LINE} · not kept yet: ask an agent to use ` +
        "shop, or pick them in :api (Enter, p) · gone when Vimma quits",
      "the notice says what the recording did not cover",
    );
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.description.notCovered,
      {
        pageData: 3,
        hosts: { "example.org": 3, "example.net": 2, "test1.example.org": 1 },
        elsewhere: 1,
      },
      "the seen list holds the counts and the three hosts with the most requests",
    );
    holdsNothingElse(seen);
    back();
  });
});

// Behaviours 52 and 15: an agent's stop gives the same line inside the untrusted-content
// delimiters, and the head of its find of the name carries it there too.
addShopTask(async function an_agents_stop_and_find_say_what_was_not_covered() {
  await withShopRecording("", async () => {
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "shop-agent" } });
    const listed = c.request("agent-tabs", {});
    await until(() => AgentGate.waiting.length > 0, "the first command is asked");
    AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
      kind: "grant",
      minutes: null,
    });
    await c.response(listed);
    const tab = await openPage();
    const tabs = await c.call("agent-tabs", {});
    const id = /** @type {{ id: string, url: string }[]} */ (tabs.result?.tabs ?? []).find(
      (t) => t.url === PAGE,
    )?.id;
    Assert.ok(id, "the agent sees the page");

    const asked = c.request("agent-api-record", { action: "start", name: "shop", tab: id });
    await until(() => AgentGate.waiting.some((q) => isRecordAsk(q)), "the start is asked");
    AgentGate.answer(
      /** @type {AskedQuestion} */ (AgentGate.waiting.find((q) => isRecordAsk(q))).id,
      { kind: "once" },
    );
    await c.response(asked);
    await browse(tab);

    const stop = await c.call("agent-api-record", { action: "stop" });
    Assert.deepEqual(
      stop.result,
      {
        recording: "shop",
        site: "example.com",
        state: "stopped",
        operations: 1,
        excluded: 0,
        not_covered: `${UNTRUSTED_OPEN}\n${LINE}\n${UNTRUSTED_CLOSE}`,
      },
      "the stop gives the line, inside the delimiters",
    );
    const found = await c.call("agent-api-find", { service: "shop", query: "browser" });
    const head = /** @type {{ operations?: string, count?: number } | undefined} */ (found.result);
    Assert.ok(
      (head?.operations ?? "").startsWith(`${UNTRUSTED_OPEN}\n${LINE}\n`),
      `the find's head carries the line: ${JSON.stringify(found)}`,
    );
    Assert.equal(head?.count, 1, "and counts the one operation");
    holdsNothingElse(/** @type {ShopSeenRecording} */ (ApiRecorder.seen("shop")));
    c.close();
  });
});

// Behaviour 69, decision 55: a search on another company's host is named before busier hosts
// whose requests are no search (a chat, a video, a feature-flag service), so that the line names
// the part of the site a task needs.
addShopTask(async function a_search_host_is_named_before_busier_ones() {
  await withShopRecording("", async ({ back }) => {
    const tab = await openPage();
    await startShopRecording(tab);
    for (const [host, n] of /** @type {[string, number][]} */ ([
      ["example.net", 4],
      ["test1.example.org", 4],
      ["test2.example.org", 3],
    ])) {
      for (let i = 0; i < n; i++) {
        Assert.equal((await shopCall(tab, "widget", [host])).status, 200, `${host} answers`);
      }
    }
    Assert.equal((await shopCall(tab, "search", ["example.org", WORDS])).status, 200);
    await until(
      () =>
        Object.values(ApiRecorder.running?.notCovered?.hosts ?? {}).reduce((a, b) => a + b, 0) +
          (ApiRecorder.running?.notCovered?.elsewhere ?? 0) ===
        12,
      "the recording counted the twelve requests",
    );
    await typeShopCommand("api record stop");
    await until(() => shopNoticeText().startsWith("recording shop stopped"), "the stop's notice");
    Assert.equal(
      shopNoticeText(),
      "recording shop stopped: no operation seen (:api lists them) · 4 requests went to " +
        "example.net, 4 to test1.example.org, 1 to example.org and 3 elsewhere, which a " +
        "recording does not cover",
      "the search's host is named, a busier one counted among the rest",
    );
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.description.notCovered,
      {
        pageData: 0,
        hosts: { "example.org": 1, "example.net": 4, "test1.example.org": 4 },
        elsewhere: 3,
      },
      "the seen list names the search's host first",
    );
    Assert.ok(!JSON.stringify(seen).includes(WORDS), "no search word is held");
    back();
  });
});

// Behaviour 57's filter still reads a request whose reply was page data: a name it carried with
// another value is refused, as before behaviour 69, so that only the reply goes unread.
addShopTask(async function a_page_data_request_still_refuses_a_value_it_sent_otherwise() {
  await withShopRecording("", async ({ back }) => {
    const tab = await openPage();
    await startShopRecording(tab);
    for (let i = 0; i < 3; i++) {
      const r = await shopCall(tab, "item", ["&store=webshop&lang=fi"]);
      Assert.equal(r.status, 200, "the product answers");
    }
    Assert.equal(
      (await shopCall(tab, "rsc", ["&store=popup&lang=fi"])).type,
      "text/x-component",
      "the listing comes as RSC with another store",
    );
    await until(
      () =>
        ApiRecorder.running?.operations === 1 && ApiRecorder.running?.notCovered?.pageData === 1,
      "the recording counted the traffic",
    );
    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    Assert.deepEqual(
      seen.constants,
      { headers: [], defaults: [["lang", "fi"]], more: 0 },
      "the store the RSC request sent otherwise is refused, as is its case; lang is kept",
    );
    back();
  });
});
