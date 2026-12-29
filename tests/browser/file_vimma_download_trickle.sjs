/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_download_time_left.ts. `?name=<file>&run=<id>` answers a 4 MB
// attachment and trickles it, 20 KB every 100 ms, so that Firefox measures a speed and the
// status bar has a time left to show; `?release&run=<id>&name=<file>` sends what is left of that
// download at once. The server's state outlives one run of the test file (`--repeat` runs it
// again in the same harness), hence the run id.
const SIZE = 4_000_000;
const CHUNK = 20_000;

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const query = new URLSearchParams(request.queryString);
  const name = query.get("name") || "file.bin";
  const key = `vimma-trickle-release-${query.get("run")}-${name}`;
  if (query.has("release")) {
    setState(key, "1");
    response.setHeader("Content-Type", "text/plain", false);
    response.write("released");
    return;
  }
  response.processAsync();
  response.setHeader("Cache-Control", "no-store", false);
  response.setHeader("Content-Type", "application/octet-stream", false);
  response.setHeader("Content-Disposition", `attachment; filename="${name}"`, false);
  response.setHeader("Content-Length", String(SIZE), false);
  let sent = 0;
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timers.add(timer);
  timer.init(
    () => {
      const rest = getState(key) === "1" ? SIZE - sent : Math.min(CHUNK, SIZE - sent);
      try {
        response.write("a".repeat(rest));
      } catch {
        // The download was canceled: the connection is gone.
        sent = SIZE;
      }
      sent += rest;
      if (sent < SIZE) return;
      timer.cancel();
      timers.delete(timer);
      try {
        response.finish();
      } catch {
        // Already closed by the other side.
      }
    },
    100,
    Ci.nsITimer.TYPE_REPEATING_SLACK,
  );
}
