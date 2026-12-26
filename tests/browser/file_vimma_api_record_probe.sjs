/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for the recorded-apis phase 0 probes (docs/specs/recorded-apis.md, Tests "Phase 0"):
// a shop's own JSON endpoints, by `case`:
// - `set`: a page that sets the shop's cookies `rs_strict`, `rs_lax` and `rs_none` (SameSite
//   Strict, Lax and None) and its anti-forgery cookie `rs_csrf`, each with the value `tag`, as
//   signing in does;
// - `echo`: what came with the request (method, Cookie, Origin, Referer, X-CSRF-Token,
//   Sec-Fetch-Site and the body) as JSON;
// - `csrf`: a write guarded as shops guard theirs: a POST of JSON whose Origin is the shop's,
//   whose Referer is a page of the shop, and whose X-CSRF-Token header equals the `rs_csrf`
//   cookie (a double-submit token); 200 with `ok`, or 403 with the checks that failed;
// - `basic`: a resource behind HTTP Basic authentication of the realm `shop`: 401 with its
//   challenge without an Authorization header, else 200; each answers the Authorization it got;
// - `api`: a JSON reply (REPLY), gzip-encoded with `gz=1`, cacheable for ten minutes with
//   `cache=1`; `api&count=1` answers how many `api` requests reached the server;
// - `graphql`: a GraphQL endpoint with automatic persisted queries in the form Apollo Server
//   answers them: a POST whose `extensions.persistedQuery.sha256Hash` is a known document's hash
//   runs it, and an unknown hash sent without a query answers 200 with the error
//   `PersistedQueryNotFound` (code `PERSISTED_QUERY_NOT_FOUND`).

/** The `api` case's reply; REPLY_GZIP is its gzip encoding. */
const REPLY =
  '{"items":[{"id":1,"name":"Oat drink"},{"id":2,"name":"Rye bread"}],"marker":"reply-7f3a"}';
const REPLY_GZIP =
  "1f8b0800000000000203ab56ca2c49cd2d56b28aae56ca4c51b232d451ca4bcc4d55b252f24f2c514829cacccb" +
  "56aad581c819c1e5822a5315928a521353946a63759472138bb2538b94ac948a520b722a75cdd38c13956a0105" +
  "6d58be59000000";

/**
 * The persisted documents the GraphQL endpoint knows, by their SHA-256 hash.
 * @type {Record<string, string>}
 */
const PERSISTED = {
  "2ba056dded8a838ce8c315b5a5f46e29555ed63fcec5a613950b72edde165b3c":
    "query Basket($id: ID!) { basket(id: $id) { items { id name } } }",
};

/** @type {Record<number, string>} */
const REASONS = { 200: "OK", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found" };

/** @param {nsIHttpRequest} request @param {string} name */
const header = (request, name) => (request.hasHeader(name) ? request.getHeader(name) : "");

/** @param {string} hex */
const bytesOf = (hex) => hex.replace(/../g, (h) => String.fromCharCode(parseInt(h, 16)));

/** @param {nsIHttpRequest} request */
function bodyOf(request) {
  if (request.method === "GET" || request.method === "HEAD") return "";
  const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  stream.setInputStream(request.bodyInputStream);
  return stream.readBytes(stream.available());
}

/** @param {nsIHttpRequest} request @param {string} name */
function cookie(request, name) {
  for (const pair of header(request, "Cookie").split(/;\s*/)) {
    if (pair.startsWith(`${name}=`)) return pair.slice(name.length + 1);
  }
  return "";
}

/** @param {nsIHttpResponse} response @param {number} status @param {unknown} value */
function json(response, status, value) {
  response.setStatusLine("1.1", status, REASONS[status] ?? "");
  response.setHeader("Content-Type", "application/json", false);
  response.write(JSON.stringify(value));
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const kind = params.get("case");
  response.setHeader("Cache-Control", "no-store", false);

  if (kind === "set") {
    const tag = (params.get("tag") ?? "").replace(/\W/g, "");
    for (const [name, sameSite] of [
      ["rs_strict", "Strict"],
      ["rs_lax", "Lax"],
      ["rs_none", "None"],
      ["rs_csrf", "Strict"],
    ]) {
      const value = name === "rs_csrf" ? `${tag}-token` : tag;
      response.setHeader(
        "Set-Cookie",
        `${name}=${value}; Path=/; Secure; SameSite=${sameSite}`,
        true,
      );
    }
    response.setHeader("Content-Type", "text/html;charset=utf-8", false);
    response.write('<!doctype html><meta charset="utf-8"><title>Signed in</title><p>Signed in');
    return;
  }

  if (kind === "echo") {
    json(response, 200, {
      method: request.method,
      cookie: header(request, "Cookie"),
      origin: header(request, "Origin"),
      referer: header(request, "Referer"),
      token: header(request, "X-CSRF-Token"),
      fetchSite: header(request, "Sec-Fetch-Site"),
      body: bodyOf(request),
    });
    return;
  }

  if (kind === "csrf") {
    const failed = [];
    if (request.method !== "POST") failed.push("method");
    if (!header(request, "Content-Type").startsWith("application/json")) failed.push("type");
    if (header(request, "Origin") !== "https://example.com") failed.push("origin");
    if (!header(request, "Referer").startsWith("https://example.com/")) failed.push("referer");
    const token = cookie(request, "rs_csrf");
    if (!token) failed.push("cookie");
    if (!token || header(request, "X-CSRF-Token") !== token) failed.push("token");
    if (failed.length) {
      json(response, 403, { error: "forbidden", failed });
      return;
    }
    json(response, 200, { ok: true, body: bodyOf(request) });
    return;
  }

  if (kind === "basic") {
    const authorization = header(request, "Authorization");
    if (!authorization) response.setHeader("WWW-Authenticate", 'Basic realm="shop"', false);
    json(response, authorization ? 200 : 401, { authorization });
    return;
  }

  if (kind === "api") {
    if (params.get("count")) {
      json(response, 200, { count: Number(getState("api") || 0) });
      return;
    }
    setState("api", String(Number(getState("api") || 0) + 1));
    if (params.get("cache")) response.setHeader("Cache-Control", "max-age=600", false);
    response.setHeader("Content-Type", "application/json", false);
    if (params.get("gz")) {
      response.setHeader("Content-Encoding", "gzip", false);
      // httpd.js writes each character of a string as one byte.
      response.write(bytesOf(REPLY_GZIP));
    } else {
      response.write(REPLY);
    }
    return;
  }

  if (kind === "graphql") {
    /** @type {{ query?: string, variables?: { id?: string },
     *   extensions?: { persistedQuery?: { sha256Hash?: string } } }} */
    let sent = {};
    try {
      sent = JSON.parse(bodyOf(request));
    } catch {
      json(response, 200, { errors: [{ message: "Invalid JSON" }] });
      return;
    }
    const hash = String(sent?.extensions?.persistedQuery?.sha256Hash ?? "");
    const document = sent.query ?? (hash ? PERSISTED[hash] : undefined);
    if (!document) {
      json(response, 200, {
        errors: [
          {
            message: "PersistedQueryNotFound",
            extensions: { code: "PERSISTED_QUERY_NOT_FOUND" },
          },
        ],
      });
      return;
    }
    json(response, 200, {
      data: {
        basket: {
          id: sent.variables?.id ?? null,
          items: [
            { id: "1", name: "Oat drink" },
            { id: "2", name: "Rye bread" },
          ],
        },
      },
    });
    return;
  }

  json(response, 404, { error: "unknown case" });
}
