/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, Tests "Phase 0", decision 11 and Research "Cookies on a
// parent request". A request the parent makes on the agent APIs' channel with the agent
// container's origin attributes and without LOAD_ANONYMOUS carries the container's
// `SameSite=Strict`, `Lax` and `None` cookies to the site, and none of another container. Each
// case names the loading and triggering principal it was made with, so the probe records which
// of them a recorded call needs. No product code: the channel is made here as api-net.mjs makes
// its own.

"use strict";

/* global agentContainer, otherContainer, setProbeCookies, clearProbeCookies, parentRequest,
   probeUrl -- from head_vimma_api_record_probe.js */

/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_api_record_probe.js",
  this,
);

/** The site's three SameSite cookies, by name. */
const SAME_SITE = ["rs_strict", "rs_lax", "rs_none"];

/** @type {number} */
let agent;
/** @type {number} */
let other;

/**
 * The cookies a request carried, by name, as the fixture echoes them.
 * @param {string} text
 * @returns {Record<string, string>}
 */
function cookiesSent(text) {
  const { cookie } = JSON.parse(text);
  /** @type {Record<string, string>} */
  const out = {};
  for (const pair of String(cookie).split(/;\s*/)) {
    const at = pair.indexOf("=");
    if (at > 0) out[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return out;
}

add_setup(async function () {
  agent = agentContainer();
  other = otherContainer("probe-other");
  await setProbeCookies(agent, "agent");
  await setProbeCookies(other, "other");
  registerCleanupFunction(() => {
    clearProbeCookies(agent);
    clearProbeCookies(other);
  });
});

/**
 * Each pair of principals a recorded call could be made with: the agent APIs' channel as it is
 * (`system` loading, `api` triggering), the system principal for both, the site's own origin
 * as the triggering principal, another site's, and the site's origin for both, as a page's
 * request has. Every one sends the agent container's three SameSite cookies once the channel
 * has cookie jar settings: with the system principal loading, no triggering principal makes
 * the request count as cross-site for cookies. What differs is `Sec-Fetch-Site`, which a site
 * can read: `cross-site` for the agent APIs' own principal, `none` for the system principal and
 * `same-origin` for the site's own origin.
 * @type {{ loading: "system" | "site",
 *   triggering: "system" | "api" | "site" | "elsewhere", fetchSite: string }[]}
 */
const CASES = [
  { loading: "system", triggering: "api", fetchSite: "cross-site" },
  { loading: "system", triggering: "system", fetchSite: "none" },
  { loading: "system", triggering: "site", fetchSite: "same-origin" },
  { loading: "system", triggering: "elsewhere", fetchSite: "cross-site" },
  { loading: "site", triggering: "site", fetchSite: "same-origin" },
];

add_task(async function no_cookie_without_jar_settings() {
  for (const triggering of /** @type {const} */ (["api", "site"])) {
    const reply = await parentRequest({
      url: probeUrl("echo"),
      userContextId: agent,
      triggering,
      jar: false,
    });
    Assert.deepEqual(
      cookiesSent(reply.text),
      {},
      `triggering ${triggering}, no cookie jar settings: no cookie, LOAD_ANONYMOUS or not`,
    );
  }
});

add_task(async function agent_cookies_by_principal() {
  for (const { loading, triggering, fetchSite } of CASES) {
    const name = `loading ${loading}, triggering ${triggering}`;
    const reply = await parentRequest({
      url: probeUrl("echo"),
      userContextId: agent,
      loading,
      triggering,
    });
    Assert.equal(reply.status, 200, `${name}: the echo answered`);
    const sent = cookiesSent(reply.text);
    info(`${name}: sent ${JSON.stringify(sent)}; ${reply.text}`);
    Assert.deepEqual(
      SAME_SITE.filter((c) => sent[c] === "agent"),
      SAME_SITE,
      `${name}: the agent container's SameSite cookies went with the request`,
    );
    Assert.equal(JSON.parse(reply.text).fetchSite, fetchSite, `${name}: Sec-Fetch-Site`);
    Assert.ok(
      !Object.values(sent).includes("other"),
      `${name}: no cookie of the other container went with the request`,
    );
  }
});

add_task(async function each_container_sends_only_its_own() {
  const fromOther = cookiesSent(
    (await parentRequest({ url: probeUrl("echo"), userContextId: other })).text,
  );
  Assert.deepEqual(
    SAME_SITE.map((c) => fromOther[c]),
    ["other", "other", "other"],
    "the other container's origin attributes send its own three cookies",
  );
  Assert.ok(!Object.values(fromOther).includes("agent"), "and none of the agent container's");

  const fromDefault = cookiesSent(
    (await parentRequest({ url: probeUrl("echo"), userContextId: 0 })).text,
  );
  Assert.deepEqual(fromDefault, {}, "no container (0): no cookie at all");
});

add_task(async function anonymous_sends_none() {
  const sent = cookiesSent(
    (await parentRequest({ url: probeUrl("echo"), userContextId: agent, anonymous: true })).text,
  );
  Assert.deepEqual(sent, {}, "with LOAD_ANONYMOUS, as the agent APIs send today: no cookie");
});
