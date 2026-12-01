/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_apis_batch.js and browser_vimma_agent_apis_allowance.js: a
// service with two writes, `addLabel`, a POST to
// this file's own path with the issue's number in the query (`n`), since the test server maps a
// path to one file, and `setLabels`, a PUT to the same address. `addLabel` declares an
// `Idempotency-Key` header. Its base is this folder. Each write is logged with its number, its
// method, its body, its idempotency key and when it came (`?log`, a JSON list; `?reset` empties
// it), and answered by its body's `labels`:
// - `["fail"]`: 422 with a JSON error, which stops a batch;
// - `["refused"]`: 401, as a service that no longer takes the token answers;
// - `["slow"]`: answered after 5 s, so a test's short time limit makes it a timeout;
// - `["busy"]`: 429 with `Retry-After: 1`, every time;
// - `["busy-once"]`: 429 with `Retry-After: 1` the first time its number comes, then as below;
// - `["busy-long"]`: 429 with `Retry-After: 120`;
// - `["busy-30"]`: 429 with `Retry-After: 30`;
// - `["busy-unnamed"]`: 429 without a wait;
// - anything else: 201 with the number and the labels back.
//
// `?allowance` is a second description of the same file for the standing write allowance
// (docs/specs/agent-apis.md Delivery 13), whose base is the folder above this one: its writes
// take the folder and this file's name as two path arguments (`/{folder}/{script}`), so that the
// first is fixed under an allowance and the last free, as a repository and an issue's number
// are. `addLabels` (POST) and `setLabels` (PUT) are two operations of it; `removeLabels`
// (PATCH) reads as lasting and `clearLabels` is a DELETE, so neither offers `m`.

const PATH = "/file_vimma_agent_apis_batch.sjs";
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Batch fixture", version: "1" },
  paths: {
    [PATH]: {
      post: {
        operationId: "addLabel",
        summary: "Add labels to an issue",
        parameters: [
          { name: "n", in: "query", required: true, schema: { type: "integer" } },
          { name: "Idempotency-Key", in: "header", schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { labels: { type: "array" } } },
            },
          },
        },
      },
      put: {
        operationId: "setLabels",
        summary: "Set the labels of an issue",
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

const LABELS = {
  parameters: [
    { name: "folder", in: "path", required: true, schema: { type: "string" } },
    { name: "script", in: "path", required: true, schema: { type: "string" } },
    { name: "n", in: "query", required: true, schema: { type: "integer" } },
  ],
  requestBody: {
    content: {
      "application/json": {
        schema: { type: "object", properties: { labels: { type: "array" } } },
      },
    },
  },
};
const ALLOWANCE = {
  openapi: "3.0.3",
  info: { title: "Allowance fixture", version: "1" },
  paths: {
    "/{folder}/{script}": {
      post: { operationId: "addLabels", summary: "Add labels to an issue", ...LABELS },
      put: { operationId: "setLabels", summary: "Set the labels of an issue", ...LABELS },
      patch: { operationId: "removeLabels", summary: "Take labels off an issue", ...LABELS },
      delete: {
        operationId: "clearLabels",
        summary: "Clear the labels of an issue",
        parameters: LABELS.parameters,
      },
    },
  },
};

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

const REASONS = {
  201: "Created",
  401: "Unauthorized",
  422: "Unprocessable",
  429: "Too Many Requests",
};

/** @param {nsIHttpResponse} response @param {number} status @param {unknown} value */
function json(response, status, value) {
  response.setStatusLine("1.1", status, REASONS[/** @type {201 | 401 | 422 | 429} */ (status)]);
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
  if (request.queryString === "allowance") {
    response.setHeader("Content-Type", "application/json", false);
    response.write(JSON.stringify(ALLOWANCE));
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
  const before = log.filter((/** @type {{ n: number }} */ e) => e.n === n).length;
  const key = request.hasHeader("Idempotency-Key") ? request.getHeader("Idempotency-Key") : "";
  log.push({ n, method: request.method, body, key, at: Date.now() });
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
  const busy = {
    busy: "1",
    "busy-once": before === 0 ? "1" : null,
    "busy-long": "120",
    "busy-30": "30",
    "busy-unnamed": "",
  }[String(first)];
  if (typeof busy === "string") {
    if (busy) response.setHeader("Retry-After", busy, false);
    json(response, 429, { message: "slow down" });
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
