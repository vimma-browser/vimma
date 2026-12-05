/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one way the agent APIs reach the network (docs/specs/agent-apis.md, decisions 4 and 5):
// an operation's request and a description's download, each made here by the parent on its own
// channel, so that every limit is enforced on the channel itself rather than on a copy of what
// it read.
//
// A local peer is refused at connect time, before the request is written. Firefox's local
// network check (netwerk/protocol/http/DnsAndConnectSocket.cpp, OnTransportStatus, and
// nsHttpConnection::Activate) closes a connection whose peer is in a more private address space
// than the one the request came from, then asks the permission manager about the request's
// triggering principal (nsHttpChannel::ProcessLNAActions). A request from chrome has the
// address space `Local`, so it is never checked, and the system principal is allowed every
// permission, so setting the request's address space to `Public` on a system-principal request
// only delays it (browser_vimma_agent_apis_local.js shows both). The request is therefore made
// with a principal of its own, `https://agent-api.vimma.invalid` in the request's container,
// which holds a session-only deny for the loopback and local network permissions, and with the
// address space `Public`: a loopback or private peer is refused by Firefox before a byte is
// written (a private one after the TLS handshake, `network.lna.defer_https_check`), and the
// request fails without a prompt. The request asks for no keep-alive, since a channel that may
// keep its connection opens a speculative one first, which the check does not cover. The check depends on Firefox's prefs, so nothing is sent while
// one of them turns it off or makes an exception, and a peer that Firefox counts as public but
// Vimma does not (a documentation, benchmarking or multicast range) is caught once connected,
// when the reply is dropped unread. Through a proxy the peer is the proxy, which resolves the
// name itself, so neither check applies (docs/security/12-agents-mcp.md).
//
// The request carries no cookie or HTTP authentication (LOAD_ANONYMOUS), stays out of the HTTP
// cache, follows no redirect (`redirectionLimit` 0: a 3xx comes back with its status and target)
// and is read no further than its byte limit, counted on the unpacked body as each piece
// arrives, so neither a large reply nor a compression bomb is buffered past the limit: the
// listener throws once over it, which stops the decoder's loop (nsHTTPCompressConv) and cancels
// the channel.
//
// One exception, a recorded call (`session`, docs/specs/recorded-apis.md behaviours 23 and 24,
// decision 11; docs/security/12-agents-mcp.md M87), and only while vimma.feature.api_record is
// on: the request carries the cookies of the container it is given, and no HTTP authentication,
// and is made as the site's own page would make it, with the site's origin in that container as
// its triggering principal and a referrer of the site, because the site's anti-forgery checks
// read `Origin` and `Sec-Fetch-Site`. That origin then holds the denies the request principal
// holds, in that container alone. Firefox does not ask about them when the triggering principal
// is same-origin with the request, so such a request is also looked up first, as a write is,
// and refused when the name is at a local address. ApiNet never chooses the container: the
// caller passes the call's.

import { isLocalHost } from "../core/apis-file.mjs";

const lazy = /** @type {Lazy<"NetUtil" | "clearTimeout" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** The origin of the principal API requests are made with; `.invalid` never resolves. */
export const REQUEST_ORIGIN = "https://agent-api.vimma.invalid";
/** The pref of recorded site APIs (services/ApiRecorder.sys.mjs); a `session` needs it on. */
const API_RECORD_PREF = "vimma.feature.api_record";
/** The permissions Firefox's local network check asks about (netwerk/base/LNAPermissionRequest.h). */
const LNA_PERMISSIONS = ["loopback-network", "local-network"];

/**
 * The prefs that turn Firefox's local network check off or make an exception to it: while one
 * of them is changed from its default, nothing is sent.
 * @type {[string, boolean | string][]}
 */
const LNA_PREFS = [
  ["network.lna.enabled", true],
  ["network.lna.blocking", true],
  ["network.lna.skip-domains", ""],
  ["network.lna.address_space.public.override", ""],
];

/**
 * @typedef {object} NetRequest
 * @property {string} url
 * @property {string} method
 * @property {Record<string, string>} [headers]
 * @property {string | null} [body]
 * @property {string | null} [contentType]  the body's
 * @property {number} maxBytes  the most bytes of the unpacked body read
 * @property {number} timeoutMs
 * @property {number} [userContextId]  the container the request is made in; 0 is none
 * @property {Session} [session]  a recorded call's: the request carries the container's
 *   session on the site (docs/specs/recorded-apis.md behaviour 24), while API_RECORD_PREF is on
 * @property {(lookAgain: () => Promise<boolean>) => Promise<boolean>} [ready]  the caller's last
 *   step before the channel opens, awaited after the name lookup: a recorded call takes its turn
 *   of the pace of one request a second there (recorded-apis behaviour 28) and checks and counts
 *   its cap (behaviour 33), so that neither is spent before a lookup that waits; false sends
 *   nothing (`{ kind: "error", unsent: true }`, which the caller reads as its own refusal, or the
 *   lookup's refusal when `lookAgain` refused). The pace may wait longer than the address is
 *   cached, so the name is looked up again after the wait: `ready` calls `lookAgain` after its
 *   last wait and takes its turn after it with no await between, so that the second the pace
 *   counts starts at the channel's open; `lookAgain` false means the name is refused and `ready`
 *   returns false. A `ready` that never calls it has the name looked up again after it returns
 */

/**
 * @typedef {object} Session
 * @property {string} origin  the `https` origin of the site's page the operation was recorded
 *   from, which the request is made as
 * @property {string} referrer  a page of that origin, sent as the Referer
 */

/**
 * The headers a service says its rate limit in (docs/specs/agent-apis.md behaviour 48), which
 * pause it when they say no request is left; read by core's backOffOf, never passed to the agent.
 */
const RATE_HEADERS = Object.freeze([
  "RateLimit",
  "RateLimit-Remaining",
  "RateLimit-Reset",
  "X-RateLimit-Remaining",
  "X-RateLimit-Reset",
  "X-Sentry-Rate-Limit-Remaining",
  "X-Sentry-Rate-Limit-Reset",
  "X-RateLimit-Remaining-Requests",
  "X-RateLimit-Reset-Requests",
  "X-RateLimit-Remaining-Tokens",
  "X-RateLimit-Reset-Tokens",
  "X-RateLimit-Remaining-Project-Tokens",
  "X-RateLimit-Reset-Project-Tokens",
]);

/**
 * @typedef {{ kind: "reply", status: number, contentType: string, bytes: Uint8Array,
 *     retryAfter: string, link: string, etag: string, rate: Record<string, string> }
 *   | { kind: "redirect", status: number, location: string }
 *   | { kind: "local", unsent?: true }
 *   | { kind: "unchecked", pref: string }
 *   | { kind: "too-large", maxBytes: number }
 *   | { kind: "timeout", ms: number, unsent?: true }
 *   | { kind: "error", unsent?: true }} NetResult
 *   `local`: the peer was a local address, refused before the request was written (`unsent`) or,
 *   for a range only Vimma counts as local, its reply dropped; `unchecked`: Firefox's check is off
 *   or has an exception (`pref`), so nothing was sent; `unsent` on `error`: refused before the
 *   channel opened
 */

/**
 * The rate headers of a reply that has them, by lower-case name.
 * @param {nsIHttpChannel} channel
 */
function rateOf(channel) {
  /** @type {Record<string, string>} */
  const rate = {};
  for (const name of RATE_HEADERS) {
    const value = header(channel, name);
    if (value) rate[name.toLowerCase()] = value;
  }
  return rate;
}

/** The first LNA pref changed from its default, or "". */
function uncheckedBy() {
  for (const [name, wanted] of LNA_PREFS) {
    const now =
      typeof wanted === "boolean"
        ? Services.prefs.getBoolPref(name, wanted)
        : Services.prefs.getStringPref(name, wanted);
    if (now !== wanted) return name;
  }
  return "";
}

/**
 * The request principal for a container, with its session-only denies in place.
 * @param {number} userContextId
 */
function requestPrincipal(userContextId) {
  return deniedPrincipal(REQUEST_ORIGIN, userContextId);
}

/**
 * The principal of `origin` in the container `userContextId`, holding session-only denies of the
 * loopback and local network permissions. Vimma keeps permissions per container
 * (`permissions.isolateBy.userContext`), so the deny covers that container alone.
 * @param {string} origin @param {number} userContextId
 */
function deniedPrincipal(origin, userContextId) {
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(origin),
    userContextId ? { userContextId } : {},
  );
  for (const type of LNA_PERMISSIONS) {
    if (
      Services.perms.testExactPermissionFromPrincipal(principal, type) !==
      Services.perms.DENY_ACTION
    ) {
      Services.perms.addFromPrincipal(
        principal,
        type,
        Services.perms.DENY_ACTION,
        Services.perms.EXPIRE_SESSION,
      );
    }
  }
  return principal;
}

/** Headers a request that carries a session never sets itself: its credentials are the jar's. */
const SESSION_HEADERS = ["authorization", "cookie", "proxy-authorization"];

/**
 * The session a request is to carry: null for the anonymous request (no `session`, or
 * API_RECORD_PREF off), or "refused" for one ApiNet never sends: made in no container, whose
 * jar holds the user's own sign-ins (M87), or in an id no container has, with a credential header
 * of its own, to another site than the session's, or not `https` throughout, with the origin
 * given as a bare origin and the referrer a page of it.
 * @param {NetRequest} request @param {number} userContextId
 * @returns {Session | null | "refused"}
 */
function sessionOf({ url, headers = {}, session }, userContextId) {
  if (!session || !Services.prefs.getBoolPref(API_RECORD_PREF, false)) return null;
  // XPCOM would cut a fraction or wrap a negative or larger id into another container.
  if (!Number.isInteger(userContextId) || userContextId <= 0 || userContextId >= 2 ** 32 - 1) {
    return "refused";
  }
  if (Object.keys(headers).some((h) => SESSION_HEADERS.includes(h.toLowerCase()))) {
    return "refused";
  }
  try {
    const origin = Services.io.newURI(session.origin);
    if (origin.scheme !== "https" || Services.io.newURI(url).scheme !== "https") return "refused";
    const principal = Services.scriptSecurityManager.createContentPrincipal(origin, {});
    if (principal.originNoSuffix !== session.origin) return "refused";
    if (Services.io.newURI(session.referrer).prePath !== session.origin) return "refused";
    // The cookies sent are those of the request's own site (its cookie jar settings), so it
    // must be the session's site; getBaseDomain throws for an address or a bare name.
    const site = Services.eTLD.getBaseDomain(origin);
    if (Services.eTLD.getBaseDomain(Services.io.newURI(url)) !== site) return "refused";
  } catch {
    return "refused";
  }
  return session;
}

/**
 * The cookie jar settings of a request that carries a session: a channel made without a document
 * gets settings that block every cookie (netwerk/base/LoadInfo.cpp, CreateCookieJarSettings);
 * settings made for the request's own address send the container's cookies for it, as for a
 * download an extension starts (toolkit/components/downloads/DownloadCore.sys.mjs).
 * @param {string} url
 */
function sessionJar(url) {
  const jar = Cc["@mozilla.org/cookieJarSettings;1"].createInstance(Ci.nsICookieJarSettings);
  jar.initWithURI(Services.io.newURI(url), false);
  return jar;
}

/**
 * How a lookup is made as for a request: the origin its triggering principal has, and the
 * partition key its cookie jar settings give its connection, which Firefox adds to the
 * connection's origin attributes and so to the key of its DNS cache entry
 * (StoragePrincipalHelper.cpp, nsHostRecord.cpp).
 * @typedef {{ origin?: string, partitionKey?: string }} LookupAs
 */

/**
 * The origin attributes of a lookup in the container `userContextId`, as for `as`.
 * @param {number} userContextId @param {LookupAs} as
 */
function lookupAttributes(userContextId, as) {
  return {
    ...(userContextId ? { userContextId } : {}),
    ...(as.partitionKey ? { partitionKey: as.partitionKey } : {}),
  };
}

/** @param {nsIHttpChannel} channel @param {string} name */
function header(channel, name) {
  try {
    return channel.getResponseHeader(name);
  } catch {
    return "";
  }
}

/**
 * Whether the connected peer is a local address by Vimma's ranges (apis-file.mjs, isLocalHost),
 * when the request went directly to it.
 * @param {nsIHttpChannel} channel
 */
function localPeer(channel) {
  try {
    if (/** @type {nsIProxiedChannel} */ (channel.QueryInterface(Ci.nsIProxiedChannel)).proxyInfo) {
      return false;
    }
  } catch {
    // not a proxied channel: direct
  }
  /** @type {string} */
  let address;
  try {
    address = /** @type {nsIHttpChannelInternal} */ (
      channel.QueryInterface(Ci.nsIHttpChannelInternal)
    ).remoteAddress;
  } catch {
    return false;
  }
  if (!address) return false;
  return isLocalHost(address.includes(":") ? `[${address}]` : address);
}

/**
 * Whether a proxy carries requests to `url` made in the container `userContextId`: the proxy
 * then resolves the name and is the peer, so a lookup here would say nothing of where the
 * request goes. The channel is made as `send` makes its own, with its triggering principal, the
 * container and the partition key, so that a proxy chosen per container or per origin (an
 * extension's) is judged as for the request.
 * @param {string} url @param {number} userContextId
 * @param {(c: nsICancelable) => void} keep  given the proxy service's request, to cancel it
 * @param {LookupAs} as
 * @returns {Promise<boolean>}
 */
function proxied(url, userContextId, keep, as) {
  const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(
    Ci.nsIProtocolProxyService,
  );
  const channel = lazy.NetUtil.newChannel({
    uri: url,
    loadingPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    triggeringPrincipal: deniedPrincipal(as.origin ?? REQUEST_ORIGIN, userContextId),
    securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
    contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
  });
  channel.loadInfo.originAttributes = lookupAttributes(userContextId, as);
  return new Promise((resolve) => {
    try {
      const asked = pps.asyncResolve(channel, 0, {
        QueryInterface: ChromeUtils.generateQI(["nsIProtocolProxyCallback"]),
        onProxyAvailable(_request, _channel, info) {
          resolve(!!info && info.type !== "direct");
        },
      });
      keep(asked);
    } catch {
      // No answer from the proxy service: treated as direct, so the name is checked.
      resolve(false);
    }
  });
}

/**
 * Opens the request's channel and reads its reply, as the comment at the top says, carrying the
 * session `carried` when it is not null and stopping after `timeoutMs`.
 * @param {NetRequest} request @param {Session | null} carried @param {number} timeoutMs
 * @returns {Promise<NetResult>}
 */
function open(
  { url, method, headers = {}, body = null, contentType = null, maxBytes, userContextId = 0 },
  carried,
  timeoutMs,
) {
  // A recorded call is made as the site's own page would make it (Firefox then writes the
  // site's Origin and `Sec-Fetch-Site: same-origin`), so that the site's anti-forgery checks
  // pass; that origin holds the denies the request principal holds, in this container only.
  const principal = carried
    ? deniedPrincipal(carried.origin, userContextId)
    : requestPrincipal(userContextId);
  const channel = /** @type {nsIHttpChannel} */ (
    lazy.NetUtil.newChannel({
      uri: url,
      // A request of the browser's own, so that no page's rules (CORS, opaque response
      // blocking) apply; the triggering principal is what the local network check asks about.
      loadingPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
      triggeringPrincipal: principal,
      securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
    }).QueryInterface(Ci.nsIHttpChannel)
  );
  channel.loadInfo.originAttributes = userContextId ? { userContextId } : {};
  channel.loadFlags |=
    Ci.nsIRequest.INHIBIT_CACHING |
    Ci.nsIRequest.LOAD_BYPASS_CACHE |
    Ci.nsIChannel.LOAD_BYPASS_SERVICE_WORKER;
  if (carried) {
    channel.loadInfo.cookieJarSettings = sessionJar(url);
    const referrer = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
    // No policy of its own: the default, as a page's request without one has.
    referrer.init(Ci.nsIReferrerInfo.EMPTY, true, Services.io.newURI(carried.referrer));
    channel.referrerInfo = referrer;
  } else {
    channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
  }
  channel.redirectionLimit = 0;
  channel.loadInfo.parentIpAddressSpace = Ci.nsILoadInfo.Public;
  if (body !== null) {
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
      Ci.nsIStringInputStream,
    );
    stream.setUTF8Data(body);
    /** @type {nsIUploadChannel2} */ (
      channel.QueryInterface(Ci.nsIUploadChannel2)
    ).explicitSetUploadStream(stream, contentType ?? "", -1, method, false);
  } else {
    channel.requestMethod = method;
  }
  for (const [name, value] of Object.entries(headers)) {
    channel.setRequestHeader(name, value, false);
  }
  // Without keep-alive the channel opens no speculative connection before its request
  // (nsHttpChannel::SpeculativeConnect): that connection belongs to a transaction without an
  // address space, which the local network check lets through, and it would send the TLS
  // hello to a local peer. It also gives each request a connection of its own, checked anew.
  channel.setRequestHeader("Connection", "close", false);
  /** @type {() => void} */
  let unwatch = () => {};
  if (carried) {
    // No HTTP authentication goes with a recorded call, only the container's cookies (behaviour
    // 24). Without LOAD_ANONYMOUS, Firefox would send an identity the container's cache holds
    // for the host ahead of the request, and answer a 401 with one (nsHttpChannelAuthProvider).
    // An Authorization header present at asyncOpen makes it do neither: nsHttpChannel stores it
    // as a custom one, so AddAuthorizationHeaders leaves the cache alone and a 401 is passed on
    // as it is (nsHttpChannel::ProcessResponse). This one is empty, so it carries nothing even
    // if it stayed, and it is removed when the request's observers run, before it is written.
    channel.setEmptyRequestHeader("Authorization");
    const id = channel.channelId;
    /** @param {unknown} subject */
    const observe = (subject) => {
      const c = /** @type {nsIHttpChannel} */ (
        /** @type {nsISupports} */ (subject).QueryInterface(Ci.nsIHttpChannel)
      );
      if (c.channelId !== id) return;
      c.setRequestHeader("Authorization", "", false);
      unwatch();
    };
    Services.obs.addObserver(observe, "http-on-modify-request");
    unwatch = () => {
      Services.obs.removeObserver(observe, "http-on-modify-request");
      unwatch = () => {};
    };
  }

  return new Promise((resolve) => {
    /** @type {NetResult | null} what ended the request early */
    let ended = null;
    /** @type {Uint8Array[]} */
    const chunks = [];
    let total = 0;
    const timer = lazy.setTimeout(() => {
      ended ??= { kind: "timeout", ms: timeoutMs };
      channel.cancel(Cr.NS_ERROR_NET_TIMEOUT);
    }, timeoutMs);
    /** @param {NetResult} r */
    const stop = (r) => {
      ended ??= r;
      channel.cancel(Cr.NS_BINDING_ABORTED);
    };
    /** @type {nsIStreamListener & { QueryInterface: unknown }} */
    const listener = {
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest() {
        if (!Components.isSuccessCode(channel.status)) return;
        if (localPeer(channel)) {
          stop({ kind: "local" });
          return;
        }
        /** @type {number} */
        let status;
        try {
          status = channel.responseStatus;
        } catch {
          stop({ kind: "error" });
          return;
        }
        if (status >= 300 && status < 400 && status !== 304) {
          stop({ kind: "redirect", status, location: header(channel, "Location") });
        }
      },
      onDataAvailable(_request, stream, _offset, count) {
        if (ended) throw Components.Exception("", Cr.NS_BINDING_ABORTED);
        total += count;
        if (total > maxBytes) {
          stop({ kind: "too-large", maxBytes });
          // Throwing stops a decoder that is unpacking this piece (nsHTTPCompressConv).
          throw Components.Exception("", Cr.NS_BINDING_ABORTED);
        }
        chunks.push(new Uint8Array(lazy.NetUtil.readInputStream(stream, count)));
      },
      onStopRequest(_request, status) {
        lazy.clearTimeout(timer);
        unwatch();
        if (ended) {
          resolve(ended);
          return;
        }
        if (status === Cr.NS_ERROR_LOCAL_NETWORK_ACCESS_DENIED) {
          resolve({ kind: "local", unsent: true });
          return;
        }
        // A redirect ends the request before onStartRequest's check: the peer is checked here
        // too, so no header of a local peer's reaches the agent.
        if (localPeer(channel)) {
          resolve({ kind: "local" });
          return;
        }
        if (status === Cr.NS_ERROR_REDIRECT_LOOP) {
          // redirectionLimit 0: the 3xx itself ends the request, with its head kept.
          /** @type {number} */
          let code = 0;
          try {
            code = channel.responseStatus;
          } catch {
            // no response head
          }
          if (code >= 300 && code < 400) {
            resolve({ kind: "redirect", status: code, location: header(channel, "Location") });
            return;
          }
        }
        if (!Components.isSuccessCode(status)) {
          resolve({ kind: "error" });
          return;
        }
        const bytes = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) {
          bytes.set(c, at);
          at += c.byteLength;
        }
        resolve({
          kind: "reply",
          status: channel.responseStatus,
          contentType: header(channel, "Content-Type"),
          bytes,
          retryAfter: header(channel, "Retry-After"),
          link: header(channel, "Link"),
          etag: header(channel, "ETag"),
          rate: rateOf(channel),
        });
      },
    };
    try {
      channel.asyncOpen(listener);
    } catch {
      // Refused before it opened (a port Firefox never connects to, NS_CheckPortSafety):
      // nothing was sent.
      lazy.clearTimeout(timer);
      unwatch();
      resolve({ kind: "error", unsent: true });
    }
  });
}

export const ApiNet = {
  /**
   * Resolves the host of `url` as the request's connection would, in the container
   * `userContextId`, and returns `{ kind: "local" }` when any of its addresses is local by
   * Vimma's ranges (apis-file.mjs, isLocalHost), `{ kind: "error" }` when it does not resolve,
   * the `unchecked` result while Firefox's check is off, or null to go ahead. A write calls it
   * just before send (docs/specs/agent-apis.md decision 25): Firefox's check at connect time
   * counts a few ranges as public that Vimma counts as local (documentation, benchmarking,
   * IPv4-mapped loopback other than `::ffff:127.0.0.1`, NAT64, site-local IPv6;
   * netwerk/dns/DNS.cpp), and for those only the check once connected stops the request, after
   * it was written. The lookup usually fills the DNS cache entry that the request's connection
   * then reads; it may not when the connection resolves with other flags (a TRR mode, a retry
   * without IPv6) or another cache key, or follows an HTTPS record to another name, and then only
   * Firefox's check covers the connection. Through a proxy nothing is looked up, since the proxy
   * resolves the name itself. `as` makes the lookup as for a request that carries a session, with
   * its triggering principal's origin and its partition key: the connection of such a request
   * has the partition key in its origin attributes, which key its DNS cache entry, so a lookup
   * without it would leave an entry of its own and the connection would look the name up anew.
   * @param {string} url
   * @param {number} [userContextId]
   * @param {number} [timeoutMs]
   * @param {LookupAs} [as]
   * @returns {Promise<NetResult | null>}
   */
  async resolve(url, userContextId = 0, timeoutMs = 30_000, as = {}) {
    const pref = uncheckedBy();
    if (pref) return { kind: "unchecked", pref };
    const host = Services.io.newURI(url).asciiHost;
    /** @type {nsICancelable | null} */
    let lookup = null;
    /** @type {ReturnType<typeof lazy.setTimeout> | null} */
    let timer = null;
    let timedOut = false;
    /** @type {nsICancelable | null} */
    let proxyLookup = null;
    // One time limit for the proxy's answer (a PAC script may hang) and the lookup together.
    /** @type {Promise<NetResult>} */
    const late = new Promise((resolve) => {
      timer = lazy.setTimeout(() => {
        timedOut = true;
        proxyLookup?.cancel(Cr.NS_ERROR_NET_TIMEOUT);
        lookup?.cancel(Cr.NS_ERROR_NET_TIMEOUT);
        resolve({ kind: "timeout", ms: timeoutMs });
      }, timeoutMs);
    });
    /** @returns {Promise<NetResult | null>} */
    const check = async () => {
      if (await proxied(url, userContextId, (c) => (proxyLookup = c), as)) return null;
      // Past the time limit no lookup starts: the write has already been refused.
      if (timedOut) return null;
      return new Promise((resolve) => {
        try {
          lookup = Services.dns.asyncResolve(
            host,
            Ci.nsIDNSService.RESOLVE_TYPE_DEFAULT,
            Ci.nsIDNSService.RESOLVE_DEFAULT_FLAGS,
            null,
            {
              QueryInterface: ChromeUtils.generateQI(["nsIDNSListener"]),
              onLookupComplete(_request, record, status) {
                if (!Components.isSuccessCode(status) || !record) {
                  resolve({ kind: "error" });
                  return;
                }
                const addresses = /** @type {nsIDNSAddrRecord} */ (
                  record.QueryInterface(Ci.nsIDNSAddrRecord)
                );
                let any = false;
                while (addresses.hasMore()) {
                  const address = addresses.getNextAddrAsString();
                  any = true;
                  if (isLocalHost(address.includes(":") ? `[${address}]` : address)) {
                    resolve({ kind: "local" });
                    return;
                  }
                }
                resolve(any ? null : { kind: "error" });
              },
            },
            Services.tm.mainThread,
            lookupAttributes(userContextId, as),
          );
        } catch {
          resolve({ kind: "error" });
        }
      });
    };
    try {
      return await Promise.race([check(), late]);
    } finally {
      if (timer !== null) lazy.clearTimeout(timer);
    }
  },

  /**
   * Sends one request and reads its reply, as the comment at the top says. A request that
   * carries a session is first looked up as `resolve` does and refused before its channel opens
   * when the name is at a local address: Firefox grants local network access without asking the
   * permission manager when the triggering principal is same-origin with the request
   * (nsHttpChannel::UpdateLocalNetworkAccessPermissions), which a recorded call to the host its
   * page was on is, so the deny its origin holds does not stop it and Firefox would connect and
   * write the request, cookies included, to a loopback or private peer.
   * @param {NetRequest} request
   * @returns {Promise<NetResult>}
   */
  async send(request) {
    const pref = uncheckedBy();
    if (pref) return { kind: "unchecked", pref };
    const userContextId = request.userContextId ?? 0;
    const carried = sessionOf(request, userContextId);
    if (carried === "refused") return { kind: "error", unsent: true };
    if (!carried) {
      // With the feature off a session is not carried (I9); a recorded call's `ready` refuses it.
      // The anonymous request is looked up by Firefox's check alone, so there is nothing to
      // look up again.
      if (request.ready && !(await request.ready(async () => true))) {
        return { kind: "error", unsent: true };
      }
      return open(request, null, request.timeoutMs);
    }
    /** The time the lookups took, which counts towards the time limit; the caller's waits do not. */
    let spent = 0;
    /** The lookup as for the session, its result as one of a request never sent. */
    const lookUp = async () => {
      const at = Date.now();
      const found = await ApiNet.resolve(
        request.url,
        userContextId,
        Math.max(1, request.timeoutMs - spent),
        { origin: carried.origin, partitionKey: sessionJar(request.url).partitionKey },
      );
      spent += Date.now() - at;
      if (!found) return null;
      // A lookup that found a local address, found nothing or ran out of time sent nothing.
      if (found.kind === "local" || found.kind === "error" || found.kind === "timeout") {
        return { ...found, unsent: /** @type {const} */ (true) };
      }
      return found;
    };
    const first = await lookUp();
    if (first) return first;
    if (request.ready) {
      // After a wait the address may have left the cache, and the connection would look the
      // name up anew and could meet another answer (a rebinding to a local address): it is looked
      // up again after the caller's last wait, from the cache when it is still there, and refused
      // as before. The caller takes the pace's turn after that lookup, so that nothing waits
      // between the turn and the open.
      /** @type {NetResult | null} */
      let again = null;
      let lookedAgain = false;
      const lookAgain = async () => {
        lookedAgain = true;
        again = await lookUp();
        return !again;
      };
      const ready = await request.ready(lookAgain);
      if (again) return again;
      if (!ready) return { kind: "error", unsent: true };
      if (!lookedAgain) {
        again = await lookUp();
        if (again) return again;
      }
    }
    return open(request, carried, Math.max(1, request.timeoutMs - spent));
  },
};
