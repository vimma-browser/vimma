/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Tests "Phase 0" and behaviour 29 (drift). A shop page runs
// a GraphQL persisted query (a hash, no document) with fetch in the agent container; the
// recorder's observer captures its body; the parent replays the captured hash with new
// variables on the cookie-carrying channel and gets the data; a hash the server does not know
// answers status 200 with the error `PersistedQueryNotFound` (code
// `PERSISTED_QUERY_NOT_FOUND`), the reply the drift rule reads. No product code.

"use strict";

/* global agentContainer, loadInContainer, recordContainer, callPage, parentRequest, probeUrl,
   PROBE_PAGE -- from head_vimma_api_record_probe.js */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_api_record_probe.js",
  this,
);

/** SHA-256 of the fixture's persisted document (file_vimma_api_record_probe.sjs, PERSISTED). */
const HASH = "2ba056dded8a838ce8c315b5a5f46e29555ed63fcec5a613950b72edde165b3c";
const NOT_FOUND = {
  errors: [
    { message: "PersistedQueryNotFound", extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } },
  ],
};

add_task(async function replay_a_captured_persisted_query() {
  const agent = agentContainer();
  const recorder = recordContainer(agent);
  const shop = await loadInContainer(agent, PROBE_PAGE);
  registerCleanupFunction(() => BrowserTestUtils.removeTab(shop));

  const page = await callPage(shop, "persisted", [HASH, { id: "b-1" }]);
  Assert.equal(page.status, 200, "the page's persisted query answered");
  Assert.equal(JSON.parse(page.text).data.basket.id, "b-1", "with the page's basket");

  /** @type {ProbeRecord | undefined} */
  let record;
  await TestUtils.waitForCondition(() => {
    record = recorder.records.find((r) => r.url.endsWith("case=graphql") && r.complete);
    return !!record;
  }, "the page's GraphQL request was recorded");
  const captured = JSON.parse(/** @type {ProbeRecord} */ (record).requestBody ?? "null");
  Assert.equal(captured.operationName, "Basket", "the captured body names the operation");
  Assert.equal(
    captured.extensions.persistedQuery.sha256Hash,
    HASH,
    "the captured body holds the persisted query's hash",
  );
  Assert.equal(captured.query, undefined, "and no document");

  // The replay: the captured body with the agent's variables, sent by the parent.
  const replay = await parentRequest({
    url: probeUrl("graphql"),
    userContextId: agent,
    method: "POST",
    triggering: "site",
    body: JSON.stringify({ ...captured, variables: { id: "b-2" } }),
  });
  Assert.equal(replay.status, 200, "the replayed hash answered");
  Assert.deepEqual(
    JSON.parse(replay.text).data.basket,
    {
      id: "b-2",
      items: [
        { id: "1", name: "Oat drink" },
        { id: "2", name: "Rye bread" },
      ],
    },
    "with the data for the replayed variables",
  );

  const drifted = await parentRequest({
    url: probeUrl("graphql"),
    userContextId: agent,
    method: "POST",
    triggering: "site",
    body: JSON.stringify({
      ...captured,
      extensions: { persistedQuery: { version: 1, sha256Hash: "0".repeat(64) } },
    }),
  });
  Assert.equal(drifted.status, 200, "a hash the server no longer knows still answers 200");
  Assert.deepEqual(
    JSON.parse(drifted.text),
    NOT_FOUND,
    "with the PersistedQueryNotFound error, which only the body says",
  );
});
