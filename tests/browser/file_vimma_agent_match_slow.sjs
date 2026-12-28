/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/agent-act-by-match.md decision 18: a page whose second "Add to basket" button
// arrives 1.5 s after its first, while the document still loads, so that a match made before the
// load ends would see one button where there are two. With `?moves`, the page changes its own
// address 800 ms after its first part, while it still loads, so a match waiting for the load
// sees the page it was asked on move.

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.processAsync();
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.setHeader("Cache-Control", "no-store", false);
  response.write(
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Slow</title></head>' +
      '<body><button id="add1" type="button">Add to basket</button>' +
      (request.queryString === "moves"
        ? '<script>setTimeout(() => history.pushState(null, "", "?moved"), 800);</script>'
        : "") +
      // Enough bytes for the parser to show the first part before the rest arrives.
      `<!-- ${" ".repeat(4096)} -->`,
  );
  later(1500, () => {
    response.write(
      '<button id="add2" type="button">Add to basket</button>' +
        "<script>window.clicked = [];" +
        'for (const b of document.querySelectorAll("button"))' +
        ' b.addEventListener("click", () => window.clicked.push(b.id));</script>' +
        "</body></html>",
    );
    response.finish();
  });
}

/** Runs `then` after `ms`, unless the client has closed the connection by then. */
function later(/** @type {number} */ ms, /** @type {() => void} */ then) {
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timers.add(timer);
  timer.init(
    () => {
      timers.delete(timer);
      try {
        then();
      } catch {
        // The client gave up and closed the connection.
      }
    },
    ms,
    Ci.nsITimer.TYPE_ONE_SHOT,
  );
}
