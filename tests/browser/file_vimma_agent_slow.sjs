/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_mcp_waits.ts and browser_vimma_agent_parity2_wait.ts: `?page` is a page whose DOMContentLoaded comes at once
// and whose load event waits for an image that answers after 5 s; `?wait=<ms>` answers after
// that many milliseconds (at most 5 s), for a fetch the page starts. For
// browser_vimma_agent_parity_wait.ts: `?late=<ms>` answers with LATE_PAGE after that many
// milliseconds (any other parameter after it keeps two such
// addresses apart), so a load into a tab commits late; `?none=<ms>` answers 204 No Content after
// them, a load that ends with no new document. For browser_vimma_agent_parity_wait.ts:
// `?split=<ms>` sends SPLIT_HEAD at once, so the page's document is shown and still loading, and
// SPLIT_BODY after that many milliseconds (at most 15 s).
const PAGE = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Slow page</title>
  </head>
  <body>
    <h1>A page whose image takes 5 s</h1>
    <img src="file_vimma_agent_slow.sjs?wait=5000" alt="" />
    <button type="button" onclick="document.title = 'clicked'">Ready</button>
  </body>
</html>`;

const LATE_PAGE = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Late page</title>
  </head>
  <body>
    <h1>A page that answered late</h1>
    <button type="button">Late action</button>
  </body>
</html>`;

const SPLIT_HEAD = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Split page</title>
  </head>
  <body>
`;

const SPLIT_BODY = `    <h1>A page whose body came later</h1>
    <button type="button">Split action</button>
  </body>
</html>`;

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  const query = request.queryString;
  if (query === "page") {
    response.setHeader("Content-Type", "text/html;charset=utf-8", false);
    response.write(PAGE);
    return;
  }
  const [, kind = "wait", n = "0"] = /^(wait|late|none|split)=(\d+)(?:&|$)/.exec(query) ?? [];
  const ms = Math.min(Number(n) || 0, kind === "split" ? 15000 : 5000);
  response.processAsync();
  if (kind === "split") {
    response.setHeader("Content-Type", "text/html;charset=utf-8", false);
    response.write(SPLIT_HEAD);
  }
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timers.add(timer);
  timer.init(
    () => {
      timers.delete(timer);
      if (kind === "none") {
        response.setStatusLine(request.httpVersion, 204, "No Content");
      } else if (kind === "split") {
        response.write(SPLIT_BODY);
      } else if (kind === "late") {
        response.setHeader("Content-Type", "text/html;charset=utf-8", false);
        response.write(LATE_PAGE);
      } else {
        response.setHeader("Content-Type", "text/plain", false);
        response.write("done");
      }
      response.finish();
    },
    ms,
    Ci.nsITimer.TYPE_ONE_SHOT,
  );
}
