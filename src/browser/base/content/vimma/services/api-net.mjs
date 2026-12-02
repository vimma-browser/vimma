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

import { isLocalHost } from "../core/apis-file.mjs";

const lazy = /** @type {Lazy<"NetUtil" | "clearTimeout" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** The origin of the principal API requests are made with; `.invalid` never resolves. */
export const REQUEST_ORIGIN = "https://agent-api.vimma.invalid";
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
 *   | { kind: "timeout", ms: number }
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
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(REQUEST_ORIGIN),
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
 * request goes. The channel is made as `send` makes its own, with the request principal and the
 * container, so that a proxy chosen per container (an extension's) is judged as for the request.
 * @param {string} url @param {number} userContextId
 * @param {(c: nsICancelable) => void} keep  given the proxy service's request, to cancel it
 * @returns {Promise<boolean>}
 */
function proxied(url, userContextId, keep) {
  const pps = Cc["@mozilla.org/network/protocol-proxy-service;1"].getService(
    Ci.nsIProtocolProxyService,
  );
  const channel = lazy.NetUtil.newChannel({
    uri: url,
    loadingPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
    triggeringPrincipal: requestPrincipal(userContextId),
    securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
    contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
  });
  channel.loadInfo.originAttributes = userContextId ? { userContextId } : {};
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
   * resolves the name itself.
   * @param {string} url
   * @param {number} [userContextId]
   * @param {number} [timeoutMs]
   * @returns {Promise<NetResult | null>}
   */
  async resolve(url, userContextId = 0, timeoutMs = 30_000) {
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
      if (await proxied(url, userContextId, (c) => (proxyLookup = c))) return null;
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
            userContextId ? { userContextId } : {},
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
   * Sends one request and reads its reply, as the comment at the top says.
   * @param {NetRequest} request
   * @returns {Promise<NetResult>}
   */
  send({
    url,
    method,
    headers = {},
    body = null,
    contentType = null,
    maxBytes,
    timeoutMs,
    userContextId = 0,
  }) {
    const pref = uncheckedBy();
    if (pref) return Promise.resolve({ kind: "unchecked", pref });
    const principal = requestPrincipal(userContextId);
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
      Ci.nsIRequest.LOAD_ANONYMOUS |
      Ci.nsIRequest.INHIBIT_CACHING |
      Ci.nsIRequest.LOAD_BYPASS_CACHE |
      Ci.nsIChannel.LOAD_BYPASS_SERVICE_WORKER;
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
        resolve({ kind: "error", unsent: true });
      }
    });
  },
};
