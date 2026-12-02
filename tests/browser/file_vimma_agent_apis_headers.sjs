/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_apis_headers.js (agent-apis behaviour 52): a service whose
// description (`?description`) requires header parameters on its operations, all on this file's
// own path, since the test server maps a path to one file. `listThings` (GET) requires
// X-Api-Version, which has one allowed value, and X-Tenant, which has a default; `lookup` (POST,
// a read through read_ops) requires X-Account, which the description leaves open; `addThing`
// (PUT, a write) requires X-Api-Version. Every operation answers with the headers it got, and
// `count` with how many operation requests came (`reset` zeroes it).

const PATH = "/file_vimma_agent_apis_headers.sjs";
const VERSION = {
  name: "X-Api-Version",
  in: "header",
  required: true,
  schema: { type: "string", enum: ["2024-01-01"] },
};
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Header fixture", version: "1" },
  paths: {
    [PATH]: {
      get: {
        operationId: "listThings",
        summary: "List things",
        parameters: [
          VERSION,
          { name: "X-Tenant", in: "header", required: true, schema: { default: "main" } },
          { name: "X-Optional", in: "header", schema: { default: "never" } },
        ],
      },
      post: {
        operationId: "lookup",
        summary: "Look a thing up",
        parameters: [{ name: "X-Account", in: "header", required: true, schema: {} }],
      },
      put: {
        operationId: "addThing",
        summary: "Add a thing",
        parameters: [VERSION],
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { name: { type: "string" } } },
            },
          },
        },
      },
    },
  },
};
const SEEN = [
  "X-Api-Version",
  "X-Tenant",
  "X-Optional",
  "X-Account",
  "X-Team",
  "Authorization",
  "Cookie",
  "Accept",
  "Content-Type",
];

/** @param {nsIHttpRequest} request @param {string} name */
const header = (request, name) => (request.hasHeader(name) ? request.getHeader(name) : null);

/** @param {nsIHttpResponse} response @param {unknown} value */
function json(response, value) {
  response.setHeader("Content-Type", "application/json", false);
  response.write(JSON.stringify(value));
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  if (request.queryString === "description") {
    json(response, DESCRIPTION);
    return;
  }
  if (request.queryString === "count") {
    json(response, { count: Number(getState("count") || 0) });
    return;
  }
  if (request.queryString === "reset") {
    setState("count", "0");
    json(response, {});
    return;
  }
  setState("count", String(Number(getState("count") || 0) + 1));
  /** @type {Record<string, string | null>} */
  const got = { method: request.method };
  for (const name of SEEN) got[name] = header(request, name);
  json(response, got);
}
