/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Tests "Phase 0", decisions 11 and 12, and Research
// "Cookies on a parent request". A write the parent makes in the agent container passes a
// fixture endpoint guarded as shops guard theirs: the shop's Origin, a Referer of one of its
// pages, and an anti-forgery header equal to its cookie (a double-submit token). Each case
// names how the parent supplies the Origin and the Referer, so the probe records which of them
// a recorded call can use. The controls show that the endpoint refuses each missing piece. No
// product code: the channel is made here as api-net.mjs makes its own.

"use strict";

/* global agentContainer, otherContainer, setProbeCookies, clearProbeCookies, probeCookies,
   parentRequest, probeUrl, PROBE_ORIGIN -- from head_vimma_api_record_probe.js */

/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_api_record_probe.js",
  this,
);

/** A page of the shop the recorded request came from. */
const SHOP_PAGE = `${PROBE_ORIGIN}/shop/basket`;
const BODY = JSON.stringify({ item: 7, quantity: 1 });

/** @type {number} */
let agent;
/** @type {number} */
let other;

add_setup(async function () {
  agent = agentContainer();
  other = otherContainer("probe-csrf-other");
  await setProbeCookies(agent, "agent");
  await setProbeCookies(other, "other");
  registerCleanupFunction(() => {
    clearProbeCookies(agent);
    clearProbeCookies(other);
  });
});

/**
 * The anti-forgery value of the agent container, read fresh from its cookie, as a recorded
 * description's derived value is (decision 12).
 */
const token = () => probeCookies(agent).rs_csrf;

/**
 * A POST to the guarded endpoint, and what the endpoint and the echo saw of it.
 * @param {Partial<ParentRequest>} options
 */
async function write(options) {
  const request = {
    method: "POST",
    body: BODY,
    userContextId: agent,
    ...options,
  };
  const guarded = await parentRequest({ ...request, url: probeUrl("csrf") });
  const echo = JSON.parse((await parentRequest({ ...request, url: probeUrl("echo") })).text);
  info(
    `${JSON.stringify(options)}: ${guarded.status} ${guarded.text}; sent ${JSON.stringify(echo)}`,
  );
  return { status: guarded.status, reply: JSON.parse(guarded.text), echo };
}

add_task(async function site_principal_passes() {
  // The site's origin as the triggering principal: Firefox writes the Origin itself
  // (nsHttpChannel::SetOriginHeader), and the referrer is set with referrerInfo.
  const { status, reply, echo } = await write({
    triggering: "site",
    referrer: SHOP_PAGE,
    headers: { "X-CSRF-Token": token() },
  });
  Assert.equal(echo.origin, PROBE_ORIGIN, "Firefox wrote the site's Origin");
  Assert.equal(echo.referer, SHOP_PAGE, "the Referer is the shop's page");
  Assert.equal(echo.fetchSite, "same-origin", "Sec-Fetch-Site is same-origin");
  Assert.equal(status, 200, "the guarded write passed");
  Assert.deepEqual(reply, { ok: true, body: BODY }, "with its body");
});

add_task(async function api_principal_with_explicit_origin_passes() {
  // The agent APIs' own triggering principal: an Origin set with setRequestHeader is kept
  // (SetOriginHeader keeps one already present unless the referrer policy nulls it).
  const { status, echo } = await write({
    triggering: "api",
    referrer: SHOP_PAGE,
    headers: { Origin: PROBE_ORIGIN, "X-CSRF-Token": token() },
  });
  Assert.equal(echo.origin, PROBE_ORIGIN, "the Origin set by the parent was kept");
  Assert.equal(echo.referer, SHOP_PAGE, "the Referer is the shop's page");
  Assert.equal(echo.fetchSite, "cross-site", "but Sec-Fetch-Site says cross-site");
  Assert.equal(status, 200, "the guarded write passed");
});

add_task(async function system_principal_with_explicit_origin_passes() {
  const { status, echo } = await write({
    triggering: "system",
    referrer: SHOP_PAGE,
    headers: { Origin: PROBE_ORIGIN, "X-CSRF-Token": token() },
  });
  Assert.equal(echo.origin, PROBE_ORIGIN, "the Origin set by the parent was kept");
  // With the system principal triggering, the referrer policy trims the Referer to the origin.
  Assert.equal(echo.referer, `${PROBE_ORIGIN}/`, "the Referer is trimmed to the shop's origin");
  Assert.equal(echo.fetchSite, "none", "Sec-Fetch-Site is none");
  Assert.equal(status, 200, "the guarded write passed");
});

add_task(async function referer_header_set_directly() {
  // A Referer set with setRequestHeader rather than referrerInfo.
  const { status, echo } = await write({
    triggering: "site",
    headers: { Referer: SHOP_PAGE, "X-CSRF-Token": token() },
  });
  Assert.equal(echo.referer, SHOP_PAGE, "a Referer header set directly is sent as it is");
  Assert.equal(status, 200, "the guarded write passed");
});

add_task(async function controls_are_refused() {
  const api = await write({
    triggering: "api",
    referrer: SHOP_PAGE,
    headers: { "X-CSRF-Token": token() },
  });
  Assert.equal(api.echo.origin, "https://agent-api.vimma.invalid", "the API principal's Origin");
  Assert.equal(api.status, 403, "the API principal's own Origin is refused");
  Assert.deepEqual(api.reply.failed, ["origin"], "for its Origin alone");

  const noReferrer = await write({ triggering: "site", headers: { "X-CSRF-Token": token() } });
  Assert.deepEqual(noReferrer.reply.failed, ["referer"], "no referrer: refused for it");

  const noToken = await write({ triggering: "site", referrer: SHOP_PAGE });
  Assert.deepEqual(noToken.reply.failed, ["token"], "no anti-forgery header: refused for it");

  const anonymous = await write({
    triggering: "site",
    referrer: SHOP_PAGE,
    anonymous: true,
    headers: { "X-CSRF-Token": token() },
  });
  Assert.deepEqual(
    anonymous.reply.failed,
    ["cookie", "token"],
    "LOAD_ANONYMOUS, as the agent APIs send today: refused for the missing cookie",
  );

  const otherJar = await write({
    triggering: "site",
    referrer: SHOP_PAGE,
    userContextId: other,
    headers: { "X-CSRF-Token": token() },
  });
  Assert.deepEqual(
    otherJar.reply.failed,
    ["token"],
    "the agent container's token with another container's cookies: refused",
  );
});
