/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_containers.js: a shop page that shows the cookie its request
// carried, as a signed-in page shows its login. `?set=<word>` also sets the cookie `basket` to
// that word, as signing in or filling a basket does.

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const set = params.get("set");
  response.setHeader("Cache-Control", "no-store", false);
  response.setHeader("Content-Type", "text/html;charset=utf-8", false);
  if (set && /^\w+$/.test(set)) {
    response.setHeader("Set-Cookie", `basket=${set}; Path=/; Secure; SameSite=Lax`, false);
  }
  const sent = request.hasHeader("Cookie") ? request.getHeader("Cookie") : "";
  const shown = sent.replace(/[^\w=; ]/g, "");
  response.write(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Cookie shop</title>
  </head>
  <body>
    <p id="sent">sent: ${shown || "none"}</p>
  </body>
</html>`);
}
