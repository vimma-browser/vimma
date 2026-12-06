/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A shop whose data mostly does not arrive as its own JSON, for browser_vimma_api_record_uncovered.js
// (docs/specs/recorded-apis.md behaviour 69): served from every host of the test server, so that
// its page at example.com reads one product as JSON from its own host, its listing as HTML and
// as React Server Components from its own host, and its search as JSON from other companies'
// hosts, as a site whose search runs on Algolia or Klevu does. Every reply may be read by
// example.com's pages, so that a cross-site search needs no preflight. Cases (`?case=`):
// `item` (JSON), `listing` (HTML), `rsc` (`text/x-component`), `search` (JSON, `q` echoed so
// that a test can look for it), `plain` (`text/plain`, not JSON).

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  response.setHeader("Cache-Control", "no-store", false);
  response.setHeader("Access-Control-Allow-Origin", "https://example.com", false);
  /** @param {string} type @param {string} body */
  const send = (type, body) => {
    response.setHeader("Content-Type", type, false);
    response.write(body);
  };
  switch (params.get("case")) {
    case "item":
      send("application/json", JSON.stringify({ id: 1, name: "Oat drink", price: 199 }));
      return;
    case "listing":
      send("text/html;charset=utf-8", "<!doctype html><ul><li>Oat drink</li></ul>");
      return;
    case "rsc":
      send("text/x-component", '0:["$","ul",null,{"children":"Oat drink"}]\n');
      return;
    case "search":
      send(
        "application/json",
        JSON.stringify({
          query: params.get("q") ?? "",
          hits: [{ objectID: "1", name: "Oat drink" }],
        }),
      );
      return;
    case "plain":
      send("text/plain", "ok");
      return;
  }
  response.setStatusLine(request.httpVersion, 404, "Not Found");
}
