/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_agent_apis.js: a cut-down OpenAPI description (three operations of
// Petstore) and the ways a server can misbehave. The query names the case: `ok` (with an ETag,
// and 304 when asked with it), `redirect` (302 to another origin), `big` (a description larger
// than the test's byte limit), `slow` (answers after 3 s), `yaml` (the description written as
// YAML), `yaml-tag` (with a custom tag), `missing` (404). `count` answers with how many
// descriptions were asked for, the last If-None-Match and whether a cookie came, as JSON; `reset` zeroes them. `flip` serves the version `flip=1`, `flip=2` or
// `flip=down` set last (1 at first): the description, a second version with one operation gone
// and two added, each with its own ETag, or 503.
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Fixture pets", version: "1" },
  servers: [{ url: "/api/v3" }],
  paths: {
    "/pet/{petId}": {
      get: {
        operationId: "getPetById",
        summary: "Find a pet by id",
        tags: ["pet"],
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "integer" } }],
      },
      delete: {
        operationId: "deletePet",
        summary: "Delete a pet",
        tags: ["pet"],
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "integer" } }],
      },
    },
    "/store/inventory": {
      get: { operationId: "getInventory", summary: "Pet inventories by status", tags: ["store"] },
    },
  },
};
/** DESCRIPTION written as YAML, as a service that publishes only YAML serves it. */
const YAML = `# Fixture pets, in YAML
openapi: 3.0.3
info:
  title: Fixture pets
  version: "1"
servers:
  - url: /api/v3
paths:
  /pet/{petId}:
    get:
      operationId: getPetById
      summary: Find a pet by id
      tags: [pet]
      parameters:
        - &petId { name: petId, in: path, required: true, schema: { type: integer } }
    delete:
      operationId: deletePet
      summary: Delete a pet
      tags: [pet]
      parameters: [*petId]
  /store/inventory:
    get: { operationId: getInventory, summary: Pet inventories by status, tags: [store] }
`;
const ETAG = '"fixture-v1"';
/** `flip`'s second version: deletePet gone, addPet and findPetsByStatus new. */
const SECOND = {
  ...DESCRIPTION,
  paths: {
    "/pet": {
      post: { operationId: "addPet", summary: "Add a pet", tags: ["pet"] },
    },
    "/pet/findByStatus": {
      get: { operationId: "findPetsByStatus", summary: "Pets by status", tags: ["pet"] },
    },
    "/pet/{petId}": { get: DESCRIPTION.paths["/pet/{petId}"].get },
    "/store/inventory": DESCRIPTION.paths["/store/inventory"],
  },
};

/** Timers kept alive until they fire: a collected nsITimer never fires. */
const timers = new Set();

/** @param {nsIHttpRequest} request @param {string} name */
const header = (request, name) => (request.hasHeader(name) ? request.getHeader(name) : "");

/** @param {nsIHttpResponse} response @param {string} text */
function json(response, text) {
  response.setHeader("Content-Type", "application/json", false);
  response.write(text);
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  const query = request.queryString;
  if (query === "count") {
    json(
      response,
      JSON.stringify({
        count: Number(getState("count") || 0),
        ifNoneMatch: getState("ifNoneMatch"),
        cookie: getState("cookie") === "1",
      }),
    );
    return;
  }
  if (query.startsWith("flip=")) {
    setState("flip", query.slice("flip=".length));
    json(response, "{}");
    return;
  }
  if (query === "reset") {
    setState("flip", "");
    setState("count", "0");
    setState("ifNoneMatch", "");
    setState("cookie", "");
    json(response, "{}");
    return;
  }
  setState("count", String(Number(getState("count") || 0) + 1));
  setState("ifNoneMatch", header(request, "If-None-Match"));
  if (header(request, "Cookie")) setState("cookie", "1");
  if (query === "ok") {
    response.setHeader("ETag", ETAG, false);
    if (header(request, "If-None-Match") === ETAG) {
      response.setStatusLine(request.httpVersion, 304, "Not Modified");
      return;
    }
    json(response, JSON.stringify(DESCRIPTION));
    return;
  }
  if (query === "flip") {
    const version = getState("flip") || "1";
    if (version === "down") {
      response.setStatusLine(request.httpVersion, 503, "Service Unavailable");
      return;
    }
    const etag = `"flip-${version}"`;
    response.setHeader("ETag", etag, false);
    if (header(request, "If-None-Match") === etag) {
      response.setStatusLine(request.httpVersion, 304, "Not Modified");
      return;
    }
    json(response, JSON.stringify(version === "2" ? SECOND : DESCRIPTION));
    return;
  }
  if (query === "redirect") {
    response.setStatusLine(request.httpVersion, 302, "Found");
    response.setHeader("Location", `https://example.org${request.path}?ok`, false);
    return;
  }
  if (query === "big") {
    const padded = {
      ...DESCRIPTION,
      info: { ...DESCRIPTION.info, description: "x".repeat(65536) },
    };
    json(response, JSON.stringify(padded));
    return;
  }
  if (query === "yaml") {
    response.setHeader("Content-Type", "application/yaml", false);
    response.write(YAML);
    return;
  }
  if (query === "yaml-tag") {
    response.setHeader("Content-Type", "text/plain", false);
    response.write(YAML.replace('version: "1"', "version: !!python/object:os.system x"));
    return;
  }
  if (query === "slow") {
    response.processAsync();
    const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
    timers.add(timer);
    timer.init(
      () => {
        timers.delete(timer);
        json(response, JSON.stringify(DESCRIPTION));
        response.finish();
      },
      3000,
      Ci.nsITimer.TYPE_ONE_SHOT,
    );
    return;
  }
  response.setStatusLine(request.httpVersion, 404, "Not Found");
}
