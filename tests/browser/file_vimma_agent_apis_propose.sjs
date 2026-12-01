/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_apis_propose.js: the description an agent proposes, served
// from an address without a query, since a proposal's spec may not have one (agent-apis
// behaviours 4 and 22). Its one operation is file_vimma_agent_apis_service.sjs's listPets, on
// that file's path under this folder, so the entry a proposal writes can be called. What it says
// of its servers is set by a request with a query: `servers=<url>` names one, `servers=` none;
// `writes` adds that file's addPet, a POST, for the tests of a tried service, which reads only.
// `type=<content type>` serves the same text as that type, for the tests of `:api add` without an
// address, which takes a tab's address only when the tab shows a JSON document (behaviour 77).
// `security=<kind>` adds a securitySchemes entry to the description (`bearer`, `header` for an
// X-Api-Key header, `query`, `basic`, or `cookie`), for `:api add`'s question (behaviour 46).
// `count` answers with how many times the description was fetched, `reset` zeroes it, names no
// server, takes addPet and the scheme out again and serves JSON again.

const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Proposed fixture service", version: "1" },
  paths: {
    "/file_vimma_agent_apis_service.sjs": {
      get: {
        operationId: "listPets",
        summary: "List pets",
        tags: ["pet"],
        parameters: [{ name: "case", in: "query", schema: { type: "string" } }],
      },
    },
  },
};

/** @type {Record<string, object>} the schemes `security=<kind>` adds */
const SCHEMES = {
  bearer: { type: "http", scheme: "bearer" },
  header: { type: "apiKey", in: "header", name: "X-Api-Key" },
  query: { type: "apiKey", in: "query", name: "api_key" },
  basic: { type: "http", scheme: "basic" },
  cookie: { type: "apiKey", in: "cookie", name: "sid" },
};

/** @param {nsIHttpResponse} response @param {unknown} value @param {string} [type] */
function json(response, value, type = "application/json") {
  response.setHeader("Content-Type", type, false);
  response.write(JSON.stringify(value));
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  const query = request.queryString;
  if (query === "count") {
    json(response, { count: Number(getState("count") || 0) });
    return;
  }
  if (query === "reset") {
    setState("count", "0");
    setState("servers", "");
    setState("writes", "");
    setState("type", "");
    setState("security", "");
    json(response, {});
    return;
  }
  if (query.startsWith("security=")) {
    setState("security", decodeURIComponent(query.slice("security=".length)));
    json(response, {});
    return;
  }
  if (query.startsWith("type=")) {
    setState("type", decodeURIComponent(query.slice("type=".length)));
    json(response, {});
    return;
  }
  if (query === "writes") {
    setState("writes", "1");
    json(response, {});
    return;
  }
  if (query.startsWith("servers=")) {
    setState("servers", decodeURIComponent(query.slice("servers=".length)));
    json(response, {});
    return;
  }
  setState("count", String(Number(getState("count") || 0) + 1));
  const server = getState("servers");
  const path = DESCRIPTION.paths["/file_vimma_agent_apis_service.sjs"];
  const paths = getState("writes")
    ? {
        "/file_vimma_agent_apis_service.sjs": {
          ...path,
          post: { operationId: "addPet", summary: "Add a pet", tags: ["pet"] },
        },
      }
    : DESCRIPTION.paths;
  const scheme = SCHEMES[getState("security")];
  json(
    response,
    {
      ...DESCRIPTION,
      paths,
      ...(server ? { servers: [{ url: server }] } : {}),
      ...(scheme ? { components: { securitySchemes: { auth: scheme } } } : {}),
    },
    getState("type") || "application/json",
  );
}
