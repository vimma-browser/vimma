/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md behaviours 23 and 24, decision 11; docs/security/12-agents-mcp.md
// M87. The agent APIs' channel (services/api-net.mjs) given a `session` makes a recorded call: it
// carries the cookies of the container it is given and of no other, with the site's own origin as
// its triggering principal and a referrer of the site, and that origin holds the session-only
// deny of the loopback and local network permissions in that container and in no other. Without
// `session`, or with vimma.feature.api_record off, the request is the anonymous one of M69. A
// redirect is not followed, and a loopback peer is refused before a byte is written, also when
// the call goes to the very origin it is made for, where Firefox grants local network access
// without asking the permission manager (nsHttpChannel::UpdateLocalNetworkAccessPermissions).
// The second container stands for a conversation's own (M80): ApiNet uses the container it is
// given and never chooses one.

"use strict";

/* global agentContainer, otherContainer, setProbeCookies, clearProbeCookies, probeCookies,
   parentRequest, probeUrl,
   PROBE_ORIGIN -- from head_vimma_api_record_probe.js */

/* global add_setup -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_api_record_probe.js",
  this,
);

const { ApiNet, REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);

const API_RECORD_PREF = "vimma.feature.api_record";
/** The site's three SameSite cookies, by name. */
const SAME_SITE = ["rs_strict", "rs_lax", "rs_none"];
const LNA_PERMISSIONS = ["loopback-network", "local-network"];
/** What a recorded call of the fixture site passes (plan I9: the origin and its root page). */
const SESSION = { origin: PROBE_ORIGIN, referrer: `${PROBE_ORIGIN}/` };
const BODY = JSON.stringify({ item: 7, quantity: 1 });
/** The agent APIs' service fixture, whose `away` case answers 302 to example.org. */
const SERVICE = getRootDirectory(gTestPath).replace("chrome://mochitests/content", PROBE_ORIGIN);

/** @type {number} */
let agent;
/** @type {number} */
let conversation;

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/**
 * Every permission an origin of the test holds, in any container, is removed: the denies a
 * call leaves are session-only and would otherwise outlive the task that reads them.
 */
function clearDenies() {
  for (const p of Services.perms.all) {
    const origin = p.principal.originNoSuffix;
    if (
      LNA_PERMISSIONS.includes(p.type) &&
      (origin === PROBE_ORIGIN ||
        origin.includes("vimma-test.example") ||
        origin === REQUEST_ORIGIN)
    ) {
      Services.perms.removePermission(p);
    }
  }
}

/**
 * Whether `origin` in the container `userContextId` holds the deny of each LNA permission.
 * @param {string} origin @param {number} userContextId
 */
function denied(origin, userContextId) {
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(origin),
    userContextId ? { userContextId } : {},
  );
  return LNA_PERMISSIONS.map(
    (type) =>
      Services.perms.testExactPermissionFromPrincipal(principal, type) ===
      Services.perms.DENY_ACTION,
  );
}

/**
 * A request on the channel, with `session` when given, and what the fixture echoed of it.
 * @param {object} options
 * @param {number} options.userContextId
 * @param {{ origin: string, referrer: string }} [options.session]
 * @param {string} [options.method]
 * @param {string} [options.url]
 */
async function echo({ userContextId, session, method = "POST", url = probeUrl("echo") }) {
  const r = await ApiNet.send({
    url,
    method,
    body: method === "GET" ? null : BODY,
    contentType: method === "GET" ? null : "application/json",
    maxBytes: 1024 * 1024,
    timeoutMs: 10_000,
    userContextId,
    ...(session ? { session } : {}),
  });
  Assert.equal(r.kind, "reply", `the ${method} was answered`);
  if (r.kind !== "reply") throw new Error(JSON.stringify(r));
  const sent = JSON.parse(new TextDecoder().decode(r.bytes));
  /** @type {Record<string, string>} */
  const cookies = {};
  for (const pair of String(sent.cookie ?? "").split(/;\s*/)) {
    const at = pair.indexOf("=");
    if (at > 0) cookies[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return { ...sent, cookies };
}

add_setup(async function () {
  await SpecialPowers.pushPrefEnv({ set: [[API_RECORD_PREF, true]] });
  agent = agentContainer();
  conversation = otherContainer("net-conversation");
  await setProbeCookies(agent, "agent");
  await setProbeCookies(conversation, "conversation");
  clearDenies();
  registerCleanupFunction(() => {
    clearProbeCookies(agent);
    clearProbeCookies(conversation);
    clearDenies();
  });
});

add_task(async function a_session_request_carries_its_containers_cookies_as_the_sites_own() {
  for (const method of ["GET", "POST"]) {
    const sent = await echo({ userContextId: agent, session: SESSION, method });
    Assert.deepEqual(
      SAME_SITE.map((c) => sent.cookies[c]),
      ["agent", "agent", "agent"],
      `${method}: the container's SameSite=Strict, Lax and None cookies went`,
    );
    Assert.ok(
      !Object.values(sent.cookies).includes("conversation"),
      `${method}: no cookie of another container went`,
    );
    Assert.equal(sent.referer, `${PROBE_ORIGIN}/`, `${method}: the Referer is the site's page`);
    Assert.equal(sent.fetchSite, "same-origin", `${method}: Sec-Fetch-Site is same-origin`);
    if (method === "POST") {
      Assert.equal(sent.origin, PROBE_ORIGIN, "the POST's Origin is the site's, not Vimma's");
    }
  }
});

add_task(async function each_container_sends_only_its_own_cookies() {
  const fromConversation = await echo({ userContextId: conversation, session: SESSION });
  Assert.deepEqual(
    SAME_SITE.map((c) => fromConversation.cookies[c]),
    ["conversation", "conversation", "conversation"],
    "a conversation's container sends its own three cookies",
  );
  Assert.ok(
    !Object.values(fromConversation.cookies).includes("agent"),
    "and none of the agent workspace's",
  );
  const fromAgent = await echo({ userContextId: agent, session: SESSION });
  Assert.ok(
    !Object.values(fromAgent.cookies).includes("conversation"),
    "the agent workspace's container sends none of the conversation's",
  );
});

add_task(async function a_guarded_write_passes_from_either_container() {
  // The fixture's guard checks the site's Origin, a Referer of the site and an anti-forgery
  // header equal to the container's cookie (phase 0's csrf probe, made here on the channel).
  for (const [name, userContextId] of /** @type {[string, number][]} */ ([
    ["the agent workspace's container", agent],
    ["a conversation's container", conversation],
  ])) {
    const r = await ApiNet.send({
      url: probeUrl("csrf"),
      method: "POST",
      body: BODY,
      contentType: "application/json",
      headers: { "X-CSRF-Token": probeCookies(userContextId).rs_csrf },
      maxBytes: 1024,
      timeoutMs: 10_000,
      userContextId,
      session: SESSION,
    });
    Assert.equal(r.kind === "reply" && r.status, 200, `${name}: the guarded write passed`);
  }
});

add_task(async function the_deny_is_held_in_the_calls_container_and_in_no_other() {
  clearDenies();
  await echo({ userContextId: agent, session: SESSION });
  Assert.deepEqual(denied(PROBE_ORIGIN, agent), [true, true], "the agent container holds it");
  Assert.deepEqual(
    denied(PROBE_ORIGIN, conversation),
    [false, false],
    "a conversation's container holds none before a call is made from it",
  );
  Assert.deepEqual(denied(PROBE_ORIGIN, 0), [false, false], "nor does the default container");
  const kept = Services.perms.all.filter(
    (p) => p.principal.originNoSuffix === PROBE_ORIGIN && LNA_PERMISSIONS.includes(p.type),
  );
  for (const p of kept) {
    Assert.equal(p.capability, Services.perms.DENY_ACTION, `${p.type} is a deny, never an allow`);
    Assert.equal(p.expireType, Services.perms.EXPIRE_SESSION, `${p.type} is session-only`);
  }

  await echo({ userContextId: conversation, session: SESSION });
  Assert.deepEqual(
    denied(PROBE_ORIGIN, conversation),
    [true, true],
    "a call from the conversation's container sets it there",
  );
  Assert.deepEqual(denied(PROBE_ORIGIN, 0), [false, false], "and still not in the default one");
});

add_task(async function without_session_or_with_the_pref_off_the_request_is_anonymous() {
  clearDenies();
  const plain = await echo({ userContextId: agent });
  Assert.deepEqual(plain.cookies, {}, "without session: no cookie");
  Assert.equal(plain.origin, REQUEST_ORIGIN, "and Vimma's own Origin");
  Assert.equal(plain.fetchSite, "cross-site", "and Sec-Fetch-Site cross-site");
  Assert.deepEqual(denied(PROBE_ORIGIN, agent), [false, false], "the site's origin gets no deny");

  await SpecialPowers.pushPrefEnv({ set: [[API_RECORD_PREF, false]] });
  try {
    const off = await echo({ userContextId: agent, session: SESSION });
    Assert.deepEqual(off.cookies, {}, "with the pref off, session is ignored: no cookie");
    Assert.equal(off.origin, REQUEST_ORIGIN, "and Vimma's own Origin");
    Assert.deepEqual(denied(PROBE_ORIGIN, agent), [false, false], "and no deny");
  } finally {
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_session_request_without_a_container_or_off_https_sends_nothing() {
  let opened = 0;
  const observe = (/** @type {nsISupports} */ subject) => {
    const uri = /** @type {nsIChannel} */ (subject.QueryInterface(Ci.nsIChannel)).URI;
    if (uri.spec.includes("case=echo")) opened++;
  };
  Services.obs.addObserver(observe, "http-on-opening-request");
  try {
    for (const [name, request] of /** @type {[string, Record<string, unknown>][]} */ ([
      // Container 0 is no caller's (M87): it holds the user's own sign-ins.
      ["no container", { userContextId: 0, session: SESSION }],
      // An id that is not a container's whole number would be cut or wrapped by XPCOM into
      // another container than the one given.
      ["a fractional container", { userContextId: agent + 0.5, session: SESSION }],
      ["a negative container", { userContextId: -1, session: SESSION }],
      ["a container past 32 bits", { userContextId: 2 ** 32, session: SESSION }],
      // The cookies are those of the request's own site: it must be the session's.
      [
        "an address on another site",
        { url: probeUrl("echo").replace("example.com", "example.org"), session: SESSION },
      ],
      ["a Cookie header of its own", { headers: { cookie: "rs_strict=forged" }, session: SESSION }],
      [
        "an Authorization header of its own",
        { headers: { Authorization: "Bearer x" }, session: SESSION },
      ],
      ["an http address", { url: probeUrl("echo").replace("https:", "http:"), session: SESSION }],
      [
        "an http origin",
        { session: { origin: "http://example.com", referrer: "http://example.com/" } },
      ],
      [
        "an origin with a path",
        { session: { origin: `${PROBE_ORIGIN}/shop`, referrer: SESSION.referrer } },
      ],
      [
        "a referrer of another origin",
        { session: { origin: PROBE_ORIGIN, referrer: "https://example.org/" } },
      ],
    ])) {
      const r = await ApiNet.send({
        url: probeUrl("echo"),
        method: "GET",
        maxBytes: 1024,
        timeoutMs: 10_000,
        userContextId: agent,
        ...request,
      });
      Assert.deepEqual(r, { kind: "error", unsent: true }, `${name}: refused before it opened`);
    }
    Assert.equal(opened, 0, "no channel was opened");
  } finally {
    Services.obs.removeObserver(observe, "http-on-opening-request");
  }
});

add_task(async function no_http_authentication_goes_with_a_session_request() {
  registerCleanupFunction(() =>
    Cc["@mozilla.org/network/http-auth-manager;1"].getService(Ci.nsIHttpAuthManager).clearAll(),
  );
  /** @returns {Promise<{ status: number, authorization: string }>} */
  const call = async () => {
    const r = await ApiNet.send({
      url: probeUrl("basic"),
      method: "GET",
      maxBytes: 1024,
      timeoutMs: 10_000,
      userContextId: agent,
      session: SESSION,
    });
    if (r.kind !== "reply") throw new Error(JSON.stringify(r));
    return { status: r.status, ...JSON.parse(new TextDecoder().decode(r.bytes)) };
  };
  const basic = `Basic ${btoa("rs-user:rs-pass")}`;

  // The user signs in to the site's realm in the container: Firefox keeps the identity in the
  // container's HTTP authentication cache.
  const signIn = await parentRequest({
    url: probeUrl("basic").replace("https://", "https://rs-user:rs-pass@"),
    userContextId: agent,
    triggering: "site",
  });
  Assert.equal(JSON.parse(signIn.text).authorization, basic, "the sign-in answered the realm");
  const control = await parentRequest({
    url: probeUrl("basic"),
    userContextId: agent,
    triggering: "site",
  });
  Assert.deepEqual(
    [control.status, JSON.parse(control.text).authorization],
    [200, basic],
    "control: a channel without LOAD_ANONYMOUS sends the container's identity ahead",
  );

  Assert.deepEqual(
    await call(),
    { status: 401, authorization: "" },
    "a recorded call sends no identity, and the challenge comes back unanswered",
  );
  Assert.equal(probeCookies(agent).rs_strict, "agent", "the container's cookies stay in place");
  const after = await parentRequest({
    url: probeUrl("basic"),
    userContextId: agent,
    triggering: "site",
  });
  Assert.equal(
    JSON.parse(after.text).authorization,
    basic,
    "and the container's identity is kept: the unanswered challenge did not clear it",
  );
});

add_task(async function a_session_request_follows_no_redirect() {
  const r = await ApiNet.send({
    url: `${SERVICE}file_vimma_agent_apis_service.sjs?case=away`,
    method: "GET",
    maxBytes: 1024,
    timeoutMs: 10_000,
    userContextId: agent,
    session: SESSION,
  });
  Assert.equal(r.kind, "redirect", "the 3xx comes back as it is");
  Assert.ok(
    r.kind === "redirect" && r.location.startsWith("https://example.org/"),
    "with its target, which was not requested",
  );
});

add_task(async function the_channel_opens_with_no_wait_after_readys_last_step() {
  // A recorded write takes its turn of the pace (one request a second) in `ready`, after the
  // name's second lookup: the second it counts must start at the channel's open, so nothing may
  // wait between ready's last step and the open. A runnable queued at that step must not have
  // run when the channel opens.
  const url = probeUrl("echo");
  /** @type {{ ran: boolean, ranAtOpen: boolean | null }} */
  const seen = { ran: false, ranAtOpen: null };
  const observe = (/** @type {nsISupports} */ subject) => {
    if (/** @type {nsIChannel} */ (subject.QueryInterface(Ci.nsIChannel)).URI.spec === url) {
      seen.ranAtOpen = seen.ran;
    }
  };
  Services.obs.addObserver(observe, "http-on-opening-request");
  try {
    const r = await ApiNet.send({
      url,
      method: "GET",
      maxBytes: 1024 * 1024,
      timeoutMs: 10_000,
      userContextId: agent,
      session: SESSION,
      ready: async (/** @type {() => Promise<boolean>} */ lookAgain) => {
        if (!(await lookAgain())) return false;
        Services.tm.dispatchToMainThread(() => (seen.ran = true));
        return true;
      },
    });
    Assert.equal(r.kind, "reply", "the request was answered");
    Assert.equal(seen.ranAtOpen, false, "nothing ran between ready's last step and the open");
  } finally {
    Services.obs.removeObserver(observe, "http-on-opening-request");
  }
});

// The loopback cases connect directly (the test profile's proxy carries example.com, and
// Firefox's local network check does not see through a proxy) to a name that resolves to
// 127.0.0.1, and count the bytes a plain TCP listener there receives: the request is https, so
// the first bytes a connection that went ahead would write are its TLS hello.

const NAME = "shop.vimma-test.example";
const OTHER_HOST = `api.${NAME}`;

/** A TCP listener on 127.0.0.1 that counts what it accepts and receives, as in _agent_apis_local. */
function listen() {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, true, -1);
  const seen = { accepted: 0, bytes: 0, closed: 0 };
  /** @type {nsISocketTransport[]} */
  const transports = [];
  server.asyncListen({
    onSocketAccepted(_server, transport) {
      seen.accepted++;
      transports.push(transport);
      const input = /** @type {nsIAsyncInputStream} */ (
        transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream)
      );
      const reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      reader.setInputStream(input);
      input.asyncWait(
        {
          onInputStreamReady() {
            try {
              const n = input.available();
              if (n === 0) throw new Error("closed");
              seen.bytes += reader.readByteArray(n).length;
              throw new Error("seen");
            } catch {
              seen.closed++;
              transport.close(Cr.NS_OK);
            }
          },
        },
        0,
        0,
        Services.tm.mainThread,
      );
    },
    onStopListening() {},
  });
  return { port: server.port, seen, stop: () => server.close() };
}

/**
 * Has the native resolver answer `name` with `address` from now on.
 * @param {string} name @param {string} address
 */
function answer(name, address) {
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride,
  );
  override.clearHostOverride(name);
  override.addIPOverride(name, address);
  registerCleanupFunction(() => override.clearHostOverride(name));
}

/**
 * Looks `name` up with the origin attributes `attrs`, which fills the DNS cache entry of that key.
 * @param {string} name @param {object} attrs
 */
function lookUp(name, attrs) {
  return new Promise((resolve) => {
    Services.dns.asyncResolve(
      name,
      Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT,
      Ci.nsIDNSService.RESOLVE_DEFAULT_FLAGS,
      null,
      {
        QueryInterface: ChromeUtils.generateQI(["nsIDNSListener"]),
        onLookupComplete(_request, record) {
          const addresses = /** @type {nsIDNSAddrRecord} */ (
            /** @type {nsISupports} */ (record).QueryInterface(Ci.nsIDNSAddrRecord)
          );
          resolve(addresses.getNextAddrAsString());
        },
      },
      Services.tm.mainThread,
      attrs,
    );
  });
}

add_task(async function the_lookup_reads_the_dns_entry_the_connection_reads() {
  // A session request's connection is keyed in the DNS cache by its container and the partition
  // key of its cookie jar settings. Here that entry says loopback while a lookup by the container
  // alone would say a public address: the request must be judged by the connection's entry.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", 0],
      ["network.http.speculative-parallel-limit", 20],
    ],
  });
  Services.dns.clearCache(true);
  const server = listen();
  const origin = `https://${NAME}:${server.port}`;
  const url = `${origin}/api/basket`;
  const jar = Cc["@mozilla.org/cookieJarSettings;1"].createInstance(Ci.nsICookieJarSettings);
  jar.initWithURI(Services.io.newURI(url), false);
  try {
    answer(NAME, "127.0.0.1");
    Assert.equal(
      await lookUp(NAME, { userContextId: agent, partitionKey: jar.partitionKey }),
      "127.0.0.1",
      "the connection's entry holds the loopback address",
    );
    answer(NAME, "93.184.215.14");
    const r = await ApiNet.send({
      url,
      method: "GET",
      maxBytes: 1024,
      timeoutMs: 10_000,
      userContextId: agent,
      session: { origin, referrer: `${origin}/` },
    });
    Assert.deepEqual(r, { kind: "local", unsent: true }, "refused before its channel opened");
    await until(
      () => server.seen.closed === server.seen.accepted,
      "every connection the listener accepted has ended",
    );
    Assert.equal(server.seen.bytes, 0, "nothing was written to the loopback");
  } finally {
    server.stop();
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function the_deny_alone_refuses_a_call_to_another_host_of_the_site() {
  // The name answers a public address to the lookup and loopback to the connection (DNS
  // rebinding): for a call to another of the site's hosts, Firefox asks the permission manager,
  // and the deny the session's origin holds refuses it at connect time.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", 0],
      ["network.http.speculative-parallel-limit", 20],
    ],
  });
  Services.dns.clearCache(true);
  const server = listen();
  const origin = `https://${NAME}:${server.port}`;
  const observe = (/** @type {nsISupports} */ subject) => {
    const uri = /** @type {nsIChannel} */ (subject.QueryInterface(Ci.nsIChannel)).URI;
    if (uri.host !== OTHER_HOST) return;
    answer(OTHER_HOST, "127.0.0.1");
    Services.dns.clearCache(true);
  };
  Services.obs.addObserver(observe, "http-on-opening-request");
  try {
    answer(OTHER_HOST, "93.184.215.14");
    const r = await ApiNet.send({
      url: `https://${OTHER_HOST}:${server.port}/api/basket`,
      method: "GET",
      maxBytes: 1024,
      timeoutMs: 10_000,
      userContextId: agent,
      session: { origin, referrer: `${origin}/` },
    });
    Assert.deepEqual(r, { kind: "local", unsent: true }, "refused by Firefox's check");
    await until(
      () => server.seen.closed === server.seen.accepted,
      "every connection the listener accepted has ended",
    );
    Assert.equal(server.seen.bytes, 0, "nothing was written to the loopback");
  } finally {
    Services.obs.removeObserver(observe, "http-on-opening-request");
    server.stop();
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_loopback_peer_is_refused_before_a_byte_is_written() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", 0],
      ["network.dns.localDomains", `${NAME},${OTHER_HOST}`],
      ["network.http.speculative-parallel-limit", 20],
    ],
  });
  const server = listen();
  const origin = `https://${NAME}:${server.port}`;
  try {
    for (const [name, url] of [
      // Firefox grants local network access to a request whose triggering principal is
      // same-origin with it without asking the permission manager, so the deny cannot stop it.
      ["to the origin it is made for", `${origin}/api/basket`],
      // Firefox asks the permission manager about the triggering principal: the deny stops it.
      ["to another of the site's hosts", `https://${OTHER_HOST}:${server.port}/api/basket`],
    ]) {
      for (const userContextId of [agent, conversation]) {
        const before = server.seen.bytes;
        const r = await ApiNet.send({
          url,
          method: "GET",
          maxBytes: 1024,
          timeoutMs: 10_000,
          userContextId,
          session: { origin, referrer: `${origin}/` },
        });
        Assert.equal(r.kind, "local", `${name}, container ${userContextId}: refused as local`);
        await until(
          () => server.seen.closed === server.seen.accepted,
          "every connection the listener accepted has ended",
        );
        Assert.equal(
          server.seen.bytes - before,
          0,
          `${name}, container ${userContextId}: nothing was written, not even a TLS hello`,
        );
      }
    }
  } finally {
    server.stop();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function a_name_that_turns_local_during_ready_is_refused_before_the_open() {
  // The pace of a recorded write may wait in `ready` for longer than the address stays cached,
  // and the connection would then look the name up anew (DNS rebinding): the name is looked up
  // again after ready's wait, by ready itself or, when it does not, after it, and a local
  // answer is refused before the channel opens.
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", 0],
      ["network.http.speculative-parallel-limit", 20],
    ],
  });
  const server = listen();
  const origin = `https://${NAME}:${server.port}`;
  try {
    for (const [how, looksAgain] of [
      ["ready looks it up again", true],
      ["ready does not look it up again", false],
    ]) {
      Services.dns.clearCache(true);
      answer(NAME, "93.184.215.14");
      let readied = false;
      const r = await ApiNet.send({
        url: `${origin}/api/basket`,
        method: "GET",
        maxBytes: 1024,
        timeoutMs: 10_000,
        userContextId: agent,
        session: { origin, referrer: `${origin}/` },
        ready: async (/** @type {() => Promise<boolean>} */ lookAgain) => {
          readied = true;
          answer(NAME, "127.0.0.1");
          Services.dns.clearCache(true);
          return looksAgain ? lookAgain() : true;
        },
      });
      Assert.ok(readied, `${how}: the first lookup found a public address`);
      Assert.deepEqual(r, { kind: "local", unsent: true }, `${how}: refused before the open`);
    }
    await until(
      () => server.seen.closed === server.seen.accepted,
      "every connection the listener accepted has ended",
    );
    Assert.equal(server.seen.accepted, 0, "no connection was made");
  } finally {
    server.stop();
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
  }
});
