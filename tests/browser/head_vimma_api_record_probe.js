/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Shared helpers of the recorded-apis phase 0 probes (docs/specs/recorded-apis.md, Tests,
// "Phase 0"): the fixture's addresses, the agent container and a second one, the site's cookies
// set in a container by the site itself, and a request made by the parent the way the agent
// APIs' channel makes it (services/api-net.mts, `send`), with its principals and its
// LOAD_ANONYMOUS as parameters. Loaded with Services.scriptloader.loadSubScript into the test's
// scope.

"use strict";

/* exported PROBE_ORIGIN, PROBE_PAGE, probeUrl, agentContainer, otherContainer, loadInContainer,
   clearProbeCookies, setProbeCookies, probeCookies, parentRequest, recordContainer,
   callPage */

const { REQUEST_ORIGIN: API_REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { WorkspaceStore: ProbeWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { NetUtil: ProbeNetUtil } = ChromeUtils.importESModule(
  "resource://gre/modules/NetUtil.sys.mjs",
);

/** The site of the probes: served over https by the mochitest server. */
const PROBE_ORIGIN = "https://example.com";
const PROBE_DIR = getRootDirectory(gTestPath).replace("chrome://mochitests/content", PROBE_ORIGIN);
/** The fixture shop page, whose scripts call its JSON endpoints with fetch and XMLHttpRequest. */
const PROBE_PAGE = `${PROBE_DIR}file_vimma_api_record_probe.html`;

/**
 * The fixture endpoint's address for one case, with `params` in its query.
 * @param {string} kind @param {Record<string, string>} [params]
 */
function probeUrl(kind, params = {}) {
  const query = new URLSearchParams({ case: kind, ...params });
  return `${PROBE_DIR}file_vimma_api_record_probe.sjs?${query}`;
}

/** The agent workspace's container, which every test of this folder has. */
function agentContainer() {
  const id = ProbeWorkspaces.agent?.userContextId ?? 0;
  Assert.greater(id, 0, "the agent workspace has its container");
  return id;
}

/**
 * The container of a workspace of the user's own, made for the test and deleted after it.
 * @param {string} name
 */
function otherContainer(name) {
  const w = /** @type {ContainedWorkspace} */ (
    ProbeWorkspaces.addWorkspace({ name, color: "green", icon: "tree" })
  );
  registerCleanupFunction(() => ProbeWorkspaces.deleteWorkspace(w.id, { confirmed: true }));
  return w.userContextId;
}

/**
 * Opens `url` in a background tab of the container `userContextId` and waits for its load.
 * @param {number} userContextId @param {string} url
 */
async function loadInContainer(userContextId, url) {
  const tab = gBrowser.addTab(url, {
    userContextId,
    triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal(),
  });
  await BrowserTestUtils.browserLoaded(tab.linkedBrowser, { wantLoad: url });
  return tab;
}

/** @param {number} userContextId */
function clearProbeCookies(userContextId) {
  Services.cookies.removeCookiesWithOriginAttributes(
    JSON.stringify({ userContextId }),
    "example.com",
  );
}

/**
 * The site's cookies in the container `userContextId`, by name and value.
 * @param {number} userContextId
 * @returns {Record<string, string>}
 */
function probeCookies(userContextId) {
  /** @type {Record<string, string>} */
  const out = {};
  for (const c of Services.cookies.getCookiesFromHost("example.com", { userContextId })) {
    out[c.name] = c.value;
  }
  return out;
}

/**
 * Has the site set its `SameSite=Strict`, `Lax` and `None` cookies and its anti-forgery cookie
 * in the container, by loading its page there, as signing in does; each value is `tag`.
 * @param {number} userContextId @param {string} tag
 */
async function setProbeCookies(userContextId, tag) {
  clearProbeCookies(userContextId);
  const tab = await loadInContainer(userContextId, probeUrl("set", { tag }));
  BrowserTestUtils.removeTab(tab);
  const set = probeCookies(userContextId);
  Assert.deepEqual(
    Object.keys(set).sort(),
    ["rs_csrf", "rs_lax", "rs_none", "rs_strict"],
    `the site set its four cookies in container ${userContextId}`,
  );
}

/**
 * A principal by the name a probe gives it, in the container `userContextId`:
 * `system`; `api`, the agent APIs' own request principal (api-net.mts, REQUEST_ORIGIN);
 * `site`, the probed site's origin; `elsewhere`, another site's origin.
 * @param {"system" | "api" | "site" | "elsewhere"} kind @param {number} userContextId
 */
function probePrincipal(kind, userContextId) {
  const ssm = Services.scriptSecurityManager;
  if (kind === "system") return ssm.getSystemPrincipal();
  const origin = { api: API_REQUEST_ORIGIN, site: PROBE_ORIGIN, elsewhere: "https://example.org" }[
    kind
  ];
  return ssm.createContentPrincipal(Services.io.newURI(origin), { userContextId });
}

/**
 * @typedef {object} ParentRequest
 * @property {string} url
 * @property {number} userContextId  the container whose origin attributes the channel gets
 * @property {string} [method]
 * @property {string | null} [body]
 * @property {string} [contentType]
 * @property {Record<string, string>} [headers]  set with setRequestHeader
 * @property {"system" | "site"} [loading]  the loading principal
 * @property {"system" | "api" | "site" | "elsewhere"} [triggering]  the triggering principal
 * @property {boolean} [anonymous]  LOAD_ANONYMOUS, as the agent APIs send today
 * @property {string | null} [referrer]  a referrer set with referrerInfo
 * @property {boolean} [jar]  give the channel cookie jar settings made for the request's own
 *   site (nsICookieJarSettings.initWithURI), as Firefox's downloads do for a download an
 *   extension starts (DownloadCore.sys.mjs): a channel made without a document gets settings
 *   that block every cookie (netwerk/base/LoadInfo.cpp, CreateCookieJarSettings)
 */

/**
 * Sends one request from the parent on a channel made as api-net.mts's `send` makes its own
 * (TYPE_OTHER, no caching, no service worker, no redirect, `Connection: close`, the address
 * space `Public`), with the principals, LOAD_ANONYMOUS, the referrer and the cookie jar
 * settings as given.
 * @param {ParentRequest} request
 * @returns {Promise<{ status: number, text: string }>}
 */
function parentRequest({
  url,
  userContextId,
  method = "GET",
  body = null,
  contentType = "application/json",
  headers = {},
  loading = "system",
  triggering = "api",
  anonymous = false,
  referrer = null,
  jar = true,
}) {
  const channel = /** @type {nsIHttpChannel} */ (
    ProbeNetUtil.newChannel({
      uri: url,
      loadingPrincipal: probePrincipal(loading, userContextId),
      triggeringPrincipal: probePrincipal(triggering, userContextId),
      securityFlags: Ci.nsILoadInfo.SEC_ALLOW_CROSS_ORIGIN_SEC_CONTEXT_IS_NULL,
      contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
    }).QueryInterface(Ci.nsIHttpChannel)
  );
  channel.loadInfo.originAttributes = { userContextId };
  if (jar) {
    const settings = Cc["@mozilla.org/cookieJarSettings;1"].createInstance(Ci.nsICookieJarSettings);
    settings.initWithURI(Services.io.newURI(url), false);
    channel.loadInfo.cookieJarSettings = settings;
  }
  channel.loadFlags |=
    Ci.nsIRequest.INHIBIT_CACHING |
    Ci.nsIRequest.LOAD_BYPASS_CACHE |
    Ci.nsIChannel.LOAD_BYPASS_SERVICE_WORKER;
  if (anonymous) channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
  channel.redirectionLimit = 0;
  channel.loadInfo.parentIpAddressSpace = Ci.nsILoadInfo.Public;
  if (referrer !== null) {
    const info = Cc["@mozilla.org/referrer-info;1"].createInstance(Ci.nsIReferrerInfo);
    // No policy of its own: the default, strict-origin-when-cross-origin
    // (network.http.referer.defaultPolicy), as a page's request without one has.
    info.init(Ci.nsIReferrerInfo.EMPTY, true, Services.io.newURI(referrer));
    channel.referrerInfo = info;
  }
  if (body !== null) {
    const stream = Cc["@mozilla.org/io/string-input-stream;1"].createInstance(
      Ci.nsIStringInputStream,
    );
    stream.setUTF8Data(body);
    /** @type {nsIUploadChannel2} */ (
      channel.QueryInterface(Ci.nsIUploadChannel2)
    ).explicitSetUploadStream(stream, contentType, -1, method, false);
  } else {
    channel.requestMethod = method;
  }
  for (const [name, value] of Object.entries(headers)) {
    channel.setRequestHeader(name, value, false);
  }
  channel.setRequestHeader("Connection", "close", false);
  return new Promise((resolve, reject) => {
    ProbeNetUtil.asyncFetch(channel, (stream, status) => {
      if (status !== Cr.NS_OK) {
        reject(new Error(`the request failed: 0x${status.toString(16)}`));
        return;
      }
      const text = ProbeNetUtil.readInputStreamToString(stream, stream.available(), {
        charset: "UTF-8",
      });
      resolve({ status: channel.responseStatus, text });
    });
  });
}

/**
 * @typedef {object} ProbeRecord  one request a NetworkObserver reported
 * @property {string} url
 * @property {string | null} requestBody  addRequestPostData's text
 * @property {{ text?: string } | null} response  addResponseContent's response (its `text`
 *   is the decoded body)
 * @property {{ truncated: boolean } | null} complete  addResponseContentComplete's details
 * @property {boolean} fromCache  addCacheDetails said the reply came from the HTTP cache
 * @property {boolean} fromServiceWorker  addCacheDetails said a service worker made the reply
 */

/** The owner a NetworkObserver hands each request's details to, kept in a ProbeRecord. */
class ProbeOwner {
  /** @param {ProbeRecord} record */
  constructor(record) {
    this.record = record;
  }
  /** @param {{ text: string }} data */
  addRequestPostData(data) {
    this.record.requestBody = data.text;
  }
  /** @param {{ text?: string }} response */
  addResponseContent(response) {
    this.record.response = response;
  }
  /** @param {{ truncated: boolean }} details */
  addResponseContentComplete(details) {
    this.record.complete = details;
  }
  /** @param {{ fromCache: boolean, fromServiceWorker: boolean }} details */
  addCacheDetails({ fromCache, fromServiceWorker }) {
    this.record.fromCache = fromCache;
    this.record.fromServiceWorker = fromServiceWorker;
  }
  addResponseCache() {}
  addEventTimings() {}
  addRawHeaders() {}
  addResponseStart() {}
  addSecurityInfo() {}
  addServerTimings() {}
  addServiceWorkerTimings() {}
}

/**
 * Starts a NetworkObserver that keeps the requests of the container `userContextId` outside
 * private browsing, as the recorder's filter would (docs/specs/recorded-apis.md, Research):
 * `records` gets each kept request with its bodies, and `ignored` the address of each request
 * the filter turned away. The observer is destroyed when the test ends.
 * @param {number} userContextId
 */
function recordContainer(userContextId) {
  const { NetworkObserver } = ChromeUtils.importESModule(
    "resource://devtools/shared/network-observer/NetworkObserver.sys.mjs",
  );
  /** @type {ProbeRecord[]} */
  const records = [];
  /** @type {string[]} */
  const ignored = [];
  const observer = new NetworkObserver({
    /** @param {nsIChannel} channel */
    ignoreChannelFunction(channel) {
      const attrs = channel.loadInfo?.originAttributes;
      const keep = attrs?.userContextId === userContextId && !attrs?.privateBrowsingId;
      if (!keep) ignored.push(channel.URI.spec);
      return !keep;
    },
    /** @param {unknown} _event @param {nsIChannel} channel */
    onNetworkEvent(_event, channel) {
      /** @type {ProbeRecord} */
      const record = {
        url: channel.URI.spec,
        requestBody: null,
        response: null,
        complete: null,
        fromCache: false,
        fromServiceWorker: false,
      };
      records.push(record);
      return new ProbeOwner(record);
    },
  });
  registerCleanupFunction(() => observer.destroy());
  return { observer, records, ignored };
}

/**
 * Calls the fixture page's function `name` in `tab` with `args` and returns what the page's
 * script received: its status and its text.
 * @param {MozTabbrowserTab} tab @param {string} name @param {unknown[]} args
 * @returns {Promise<{ status: number, text: string }>}
 */
function callPage(tab, name, args) {
  return SpecialPowers.spawn(tab.linkedBrowser, [name, args], async (fn, list) => {
    // Objects go into the page's own compartment, where its script can read them.
    const r = await content.wrappedJSObject[fn](...Cu.cloneInto(list, content));
    return { status: r.status, text: r.text };
  });
}
