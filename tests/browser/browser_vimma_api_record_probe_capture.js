/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Tests "Phase 0" and Research "Capturing a body from chrome
// code". Firefox's DevTools NetworkObserver, run from chrome code with an ignoreChannelFunction
// that keeps the agent container's requests, captures the request body and the decoded reply
// body of a page's fetch and XMLHttpRequest; the page receives its reply unchanged (plain and
// gzip-encoded, from the network, from the HTTP cache and through a service worker); requests
// of another container are turned away by the filter; and the module loads in Vimma's build.
// No product code: the observer is the one the recorder would use.

"use strict";

/* global agentContainer, otherContainer, loadInContainer, recordContainer, callPage,
   PROBE_PAGE -- from head_vimma_api_record_probe.js */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_api_record_probe.js",
  this,
);

/** The fixture endpoint's `api` reply (file_vimma_api_record_probe.sjs, REPLY). */
const REPLY =
  '{"items":[{"id":1,"name":"Oat drink"},{"id":2,"name":"Rye bread"}],"marker":"reply-7f3a"}';
/** The fixture service worker's own reply (file_vimma_api_record_probe_sw.js). */
const SW_REPLY = '{"from":"worker","marker":"sw-5c1d"}';

/** @type {number} */
let agent;
/** @type {number} */
let other;
/** @type {MozTabbrowserTab} */
let shop;
/** @type {ReturnType<typeof recordContainer>} */
let recorder;

/**
 * The record of the request whose address ends with `query`, once its reply is complete.
 * @param {string} query
 */
async function recordOf(query) {
  /** @type {ProbeRecord | undefined} */
  let found;
  await TestUtils.waitForCondition(() => {
    found = recorder.records.find((r) => r.url.endsWith(query) && r.complete);
    return !!found;
  }, `the request ${query} was recorded`);
  return /** @type {ProbeRecord} */ (found);
}

/** How many `api` requests reached the server. */
async function serverCount() {
  const { text } = await callPage(shop, "viaGet", ["case=api&count=1"]);
  return JSON.parse(text).count;
}

add_task(async function module_loads() {
  const { NetworkObserver } = ChromeUtils.importESModule(
    "resource://devtools/shared/network-observer/NetworkObserver.sys.mjs",
  );
  Assert.equal(typeof NetworkObserver, "function", "NetworkObserver loads in Vimma's build");
});

add_task(async function setup_page_and_recorder() {
  agent = agentContainer();
  other = otherContainer("probe-capture-other");
  shop = await loadInContainer(agent, PROBE_PAGE);
  registerCleanupFunction(() => BrowserTestUtils.removeTab(shop));

  // What the page receives with no observer running, to compare with what it receives under one.
  const baseline = [
    await callPage(shop, "viaFetch", ["case=api&gz=1&n=base1", "{}"]),
    await callPage(shop, "viaXhr", ["case=api&n=base2", "{}"]),
  ];
  Assert.deepEqual(
    baseline,
    [
      { status: 200, text: REPLY },
      { status: 200, text: REPLY },
    ],
    "without an observer the page receives the reply, gzip-encoded or plain",
  );

  recorder = recordContainer(agent);
});

add_task(async function captures_fetch_and_xhr() {
  const cases = [
    { fn: "viaFetch", query: "case=api&gz=1&n=fetch-gz" },
    { fn: "viaFetch", query: "case=api&n=fetch-plain" },
    { fn: "viaXhr", query: "case=api&gz=1&n=xhr-gz" },
    { fn: "viaXhr", query: "case=api&n=xhr-plain" },
  ];
  for (const { fn, query } of cases) {
    const body = JSON.stringify({ basket: 41, marker: `req-${query.split("n=")[1]}` });
    const got = await callPage(shop, fn, [query, body]);
    Assert.deepEqual(got, { status: 200, text: REPLY }, `${query}: the page received it unchanged`);
    const record = await recordOf(query);
    Assert.equal(record.requestBody, body, `${query}: the request body was captured`);
    Assert.equal(record.response?.text, REPLY, `${query}: the decoded reply body was captured`);
    Assert.ok(!record.complete?.truncated, `${query}: not truncated`);
  }
});

add_task(async function other_containers_are_not_captured() {
  for (const [userContextId, name] of [
    [other, "another workspace's container"],
    [0, "no container"],
  ]) {
    const tab = await loadInContainer(/** @type {number} */ (userContextId), PROBE_PAGE);
    const query = `case=api&n=elsewhere-${userContextId}`;
    const got = await callPage(tab, "viaFetch", [query, '{"marker":"not-recorded"}']);
    Assert.deepEqual(got, { status: 200, text: REPLY }, `${name}: the page got its reply`);
    await TestUtils.waitForCondition(
      () => recorder.ignored.some((u) => u.endsWith(query)),
      `${name}: the filter saw the request`,
    );
    Assert.ok(
      !recorder.records.some((r) => r.url.endsWith(query)),
      `${name}: the request was turned away, not captured`,
    );
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function reply_from_the_http_cache() {
  const before = await serverCount();
  // An address of its own each run, so no earlier run left it in the cache.
  const query = `case=api&cache=1&n=cached-${Date.now()}`;
  const first = await callPage(shop, "viaGet", [query]);
  const second = await callPage(shop, "viaGet", [query]);
  Assert.equal(await serverCount(), before + 1, "the second GET was served from the cache");
  Assert.deepEqual(
    [first, second],
    [
      { status: 200, text: REPLY },
      { status: 200, text: REPLY },
    ],
    "the page received the reply unchanged both times",
  );
  await TestUtils.waitForCondition(
    () => recorder.records.filter((r) => r.url.endsWith(query) && r.complete).length === 2,
    "both GETs were recorded",
  );
  const [network, cached] = recorder.records.filter((r) => r.url.endsWith(query));
  Assert.equal(network.response?.text, REPLY, "the network reply's body was captured");
  Assert.ok(cached.fromCache, "the second record says it came from the cache");
  Assert.equal(cached.response?.text, REPLY, "the cached reply's body was captured");
});

add_task(async function reply_through_a_service_worker() {
  const installed = await callPage(shop, "installWorker", []);
  registerCleanupFunction(async () => {
    const tab = await loadInContainer(agent, PROBE_PAGE);
    await callPage(tab, "removeWorkers", []);
    BrowserTestUtils.removeTab(tab);
  });
  info(`service worker over ${installed.text}`);
  await TestUtils.waitForCondition(
    async () => (await callPage(shop, "controlled", [])).text === "true",
    "the service worker controls the page",
  );

  const made = await callPage(shop, "viaGet", ["case=sw&n=made"]);
  Assert.deepEqual(
    made,
    { status: 200, text: SW_REPLY },
    "the worker's own reply reached the page",
  );
  const passQuery = "case=api&sw=pass&n=passed";
  const body = '{"marker":"through-worker"}';
  const passed = await callPage(shop, "viaFetch", [passQuery, body]);
  Assert.deepEqual(
    passed,
    { status: 200, text: REPLY },
    "a reply the worker passed on reached the page unchanged",
  );

  const madeRecord = await recordOf("case=sw&n=made");
  Assert.ok(madeRecord.fromServiceWorker, "the worker's own reply is marked as from the worker");
  Assert.equal(madeRecord.response?.text, SW_REPLY, "and its body was captured");
  // A reply the worker passes on is seen twice: as the page's request, which the worker
  // answered, and as the worker's own fetch to the network. Both carry both bodies, so a
  // recorder keeps one of the two.
  await TestUtils.waitForCondition(
    () => recorder.records.filter((r) => r.url.endsWith(passQuery) && r.complete).length === 2,
    "the passed-on request was recorded twice",
  );
  const passedRecords = recorder.records.filter((r) => r.url.endsWith(passQuery));
  Assert.deepEqual(
    passedRecords.map((r) => r.fromServiceWorker).sort(),
    [false, true],
    "once as answered by the worker, once as the worker's own request",
  );
  for (const r of passedRecords) {
    Assert.equal(r.requestBody, body, "each record has the request body");
    Assert.equal(r.response?.text, REPLY, "and the reply body");
  }
});
