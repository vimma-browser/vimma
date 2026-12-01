/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_apis_batch.js: a service with one write, `addLabel`, a POST to
// this file's own path with the issue's number in the query (`n`), since the test server maps a
// path to one file. Its base is this folder. Each write is logged with its number, its body and
// when it came (`?log`, a JSON list; `?reset` empties it), and answered by its body's `labels`:
// - `["fail"]`: 422 with a JSON error, which stops a batch;
// - `["refused"]`: 401, as a service that no longer takes the token answers;
// - `["slow"]`: answered after 5 s, so a test's short time limit makes it a timeout;
// - anything else: 201 with the number and the labels back.

const PATH = "/file_vimma_agent_apis_batch.sjs";
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Batch fixture", version: "1" },
  paths: {
    [PATH]: {
      post: {
        operationId: "addLabel",
        summary: "Add labels to an issue",
        parameters: [{ name: "n", in: "query", required: true, schema: { type: "integer" } }],
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { labels: { type: "array" } } },
            },
          },
        },
      },
    },
  },
};

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

/** @param {nsIHttpResponse} response @param {number} status @param {unknown} value */
function json(response, status, value) {
  response.setStatusLine("1.1", status, status === 201 ? "Created" : "Unprocessable");
  response.setHeader("Content-Type", "application/json", false);
  response.write(JSON.stringify(value));
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  if (request.queryString === "description") {
    response.setHeader("Content-Type", "application/json", false);
    response.write(JSON.stringify(DESCRIPTION));
    return;
  }
  if (request.queryString === "reset") {
    setState("log", "[]");
    response.write("{}");
    return;
  }
  if (request.queryString === "log") {
    response.setHeader("Content-Type", "application/json", false);
    response.write(getState("log") || "[]");
    return;
  }
  const n = Number((/(?:^|&)n=(\d+)/.exec(request.queryString) ?? [])[1] ?? 0);
  const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  stream.setInputStream(request.bodyInputStream);
  const body = stream.readBytes(stream.available());
  const log = JSON.parse(getState("log") || "[]");
  log.push({ n, body, at: Date.now() });
  setState("log", JSON.stringify(log));
  /** @type {unknown} */
  let labels = null;
  try {
    labels = JSON.parse(body).labels;
  } catch {}
  const first = Array.isArray(labels) ? labels[0] : null;
  if (first === "fail") {
    json(response, 422, { message: "no such label" });
    return;
  }
  if (first === "refused") {
    json(response, 401, { message: "Bad credentials" });
    return;
  }
  if (first === "slow") {
    response.processAsync();
    const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timers.add(timer);
    timer.init(
      () => {
        timers.delete(timer);
        try {
          json(response, 201, { n, labels });
          response.finish();
        } catch {
          // The client gave up and closed the connection.
        }
      },
      5000,
      Ci.nsITimer.TYPE_ONE_SHOT,
    );
    return;
  }
  json(response, 201, { n, labels });
}
