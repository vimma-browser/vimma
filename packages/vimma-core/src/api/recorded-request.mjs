/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The request of a recorded operation (docs/specs/recorded-apis.md, behaviour 23; security
 * RA9). The host sends it with the cookies of the agent workspace's container, that is with the
 * user's session on the site, so where it may go is decided here, from the recorded description
 * and never from the agent:
 * - only to `https://<host>` for the operation's recorded host, which must be one of the
 *   service's site's own hosts, and so must the host of the page it was recorded from, which the
 *   host makes the request's Origin and Referer from;
 * - built by `buildRequest` with that address as `base`, so a path argument is one encoded
 *   segment and the address is confined exactly as a published service's is; a GraphQL call is
 *   built through it too, as a fixed operation whose only parameters are Vimma's;
 * - with a JSON body (GraphQL: variables) whose top-level names are among the recorded ones;
 * - and the result is checked once more: `https:`, no user name or port, the recorded host.
 *
 * The index is recordedIndex's, which the host builds in memory, but each entry used is checked
 * again as if it were tampered with: a host outside the site, a path that steps out, a malformed
 * GraphQL shape, all refuse the call.
 */

import { wrapUntrusted } from "../agent/agent.mjs";
import { ApiRequestError, buildRequest } from "./api-request.mjs";
import { selectOperations } from "./openapi-index.mjs";
import { isOwnHost, siteProblem } from "./recorded-description.mjs";

/** @import { ApiRequest } from "./api-request.mjs" */
/** @import { ApiIndex, Operation, Param } from "./openapi-index.mjs" */
/** @import { ApiService } from "../config/apis-file.mjs" */
/** @import { DerivedValue } from "./recorded-description.mjs" */
/** @import { RecordedCall } from "./recorded-index.mjs" */

/**
 * A host as a recorded description holds one: lower-case ASCII labels, at least two, no port,
 * user name, trailing dot or anything a URL parser would read as the end of the host.
 */
const HOST =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
/** A GraphQL operation's name and persisted-query hash, as recorded-description.mjs keeps them. */
const GRAPHQL_NAME = /^[A-Za-z_]\w{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;
const GRAPHQL_TYPES = ["query", "mutation", "subscription", "unknown"];
/** A name shown back in an error: printable ASCII, short. */
const SHOWN = /^[\x21-\x7e]{1,64}$/;
/** Names listed in an error before "+N more". */
const LISTED = 20;

/** @param {unknown} v @returns {v is Record<string, unknown>} */
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/** @param {string} message @returns {never} */
const fail = (message) => {
  throw new ApiRequestError(message);
};

/**
 * Names the recording holds, after `lead`, inside the untrusted-content delimiters: they come
 * from the site's traffic (security M90).
 * @param {string} lead @param {readonly string[]} names
 */
const recordedNames = (lead, names) =>
  `${lead}:\n` +
  wrapUntrusted(
    names.slice(0, LISTED).join(", ") +
      (names.length > LISTED ? `, +${names.length - LISTED} more` : ""),
  );

/** @param {string} site @param {unknown} host */
const ownHost = (site, host) =>
  typeof host === "string" && HOST.test(host) && isOwnHost(site, host);

/**
 * The GraphQL shape of a recorded entry, checked, or a refusal.
 * @param {RecordedCall} rec @param {Operation} op @param {() => never} unusable
 */
function graphqlOf(rec, op, unusable) {
  const g = rec.graphql;
  if (!isObj(g)) return unusable();
  const { name, type, hash, document, transport } = g;
  if (typeof name !== "string" || !GRAPHQL_NAME.test(name)) unusable();
  if (typeof type !== "string" || !GRAPHQL_TYPES.includes(type)) unusable();
  if (hash !== null && (typeof hash !== "string" || !HASH.test(hash))) unusable();
  if (document !== null && typeof document !== "string") unusable();
  if (hash === null && document === null) unusable();
  if (transport !== "post" && transport !== "get") unusable();
  if (op.method !== (transport === "post" ? "POST" : "GET")) unusable();
  // Its query, by GET, is Vimma's to build.
  if (op.params.some((p) => p.in !== "path")) unusable();
  return g;
}

/**
 * A recorded operation's request (behaviour 23). Same errors and same frozen result as
 * buildRequest, which it calls with `base: "https://" + recorded.host`.
 * @param {Pick<ApiService, "name" | "only" | "write"> & { site: string }} service
 *   source "recorded"
 * @param {ApiIndex} index  recordedIndex's, whole; `only` is applied here
 * @param {unknown} operationId
 * @param {{ args?: unknown, body?: unknown }} [input]  for GraphQL, `body` is the variables
 * @returns {Readonly<ApiRequest>}
 * @throws {ApiRequestError}
 */
export function buildRecordedRequest(service, index, operationId, { args, body } = {}) {
  const shownId = typeof operationId === "string" && SHOWN.test(operationId) ? operationId : "";
  const op = selectOperations(index, service.only).operations.find((o) => o.id === operationId);
  if (!op) {
    return fail(
      `${service.name} has no operation "${shownId}": search with vimma_api_find, or use the ` +
        "service's pages",
    );
  }
  const unusable = () =>
    fail(
      `the index entry of ${op.id} is not usable; nothing was sent. Tell the user to record ` +
        `${service.name} again`,
    );
  const rec = op.recorded;
  if (!isObj(rec) || !Array.isArray(rec.bodyFields) || !Array.isArray(rec.derived)) {
    return unusable();
  }
  if (rec.callable !== true) {
    fail(
      `${op.id} cannot be called: Vimma recorded too little of it to send it again; use the ` +
        "site's pages",
    );
  }
  const site = service.site;
  if (typeof site !== "string" || !HOST.test(site) || siteProblem(site) !== null) {
    return fail(`the site of ${service.name} is not usable; nothing was sent`);
  }
  if (!ownHost(site, rec.host) || !ownHost(site, rec.from)) {
    return fail(`${op.id} names a host that is not one of ${site}'s own hosts; nothing was sent`);
  }
  const host = /** @type {string} */ (rec.host);

  if (body !== undefined && body !== null) {
    if (!isObj(body)) return fail("body is an object");
    const extra = Object.keys(body).find((k) => !rec.bodyFields.includes(k));
    if (extra !== undefined) {
      const who = SHOWN.test(extra) ? `body.${extra}` : "a body field";
      fail(
        rec.bodyFields.length
          ? recordedNames(
              `${who} is not a field Vimma recorded for ${op.id}; its fields, as recorded`,
              rec.bodyFields,
            )
          : `${who} is not a field Vimma recorded for ${op.id}; it has none`,
      );
    }
  }

  /** The entry as buildRequest takes it: only what a recorded entry holds. @type {Operation} */
  const entry = {
    id: op.id,
    declared: true,
    method: op.method,
    path: op.path,
    summary: "",
    tags: [op.id],
    params: op.params,
    body: op.body,
    signature: "",
    recorded: rec,
  };
  /** @type {Record<string, unknown> | undefined} */
  let sentArgs = isObj(args) ? args : undefined;
  /** @type {unknown} */
  let sentBody = body;
  if (rec.graphql !== undefined) {
    const g = graphqlOf(rec, op, unusable);
    if (args !== undefined && args !== null && !isObj(args))
      fail("args is an object of parameters");
    // The agent names only the path's parameters; the query is Vimma's below.
    for (const key of Object.keys(args ?? {})) {
      if (!op.params.some((p) => p.name === key)) {
        const who = SHOWN.test(key) ? `"${key}"` : "an argument with an unusable name";
        fail(
          op.params.length
            ? recordedNames(
                `${who} is not a parameter of ${op.id}; its parameters, as recorded`,
                op.params.map((p) => p.name),
              )
            : `${who} is not a parameter of ${op.id}; it has none`,
        );
      }
    }
    const variables = isObj(body) ? body : {};
    const sent = g.hash
      ? {
          operationName: g.name,
          variables,
          extensions: { persistedQuery: { version: 1, sha256Hash: g.hash } },
        }
      : { operationName: g.name, query: g.document, variables };
    if (g.transport === "post") {
      entry.body = {
        media: "json",
        contentType: "application/json",
        required: true,
        fields: [],
        moreFields: 0,
      };
      sentBody = sent;
    } else {
      entry.body = null;
      sentBody = undefined;
      /** @type {Record<string, string>} */
      const query = {};
      for (const [name, value] of Object.entries(sent)) {
        try {
          query[name] = typeof value === "string" ? value : JSON.stringify(value);
        } catch {
          return fail("body is not JSON");
        }
      }
      entry.params = [
        ...op.params,
        ...Object.keys(query).map(
          (name) => /** @type {Param} */ ({ name, in: "query", required: true, type: "string" }),
        ),
      ];
      sentArgs = { ...(isObj(args) ? args : {}), ...query };
    }
  }

  const request = buildRequest(
    { name: service.name, base: `https://${host}`, only: [], readOps: [], write: service.write },
    { ...index, operations: [entry] },
    op.id,
    { args: sentArgs ?? args, body: sentBody },
  );

  const parsed = URL.canParse(request.url) ? new URL(request.url) : null;
  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.port !== "" ||
    parsed.hostname !== host ||
    !isOwnHost(site, parsed.hostname)
  ) {
    return fail(`the address of ${op.id} would leave ${site}'s own hosts; nothing was sent`);
  }
  /** @type {readonly DerivedValue[]} */
  const derived = Object.freeze(
    rec.derived.map((d) => Object.freeze({ header: d.header, from: Object.freeze({ ...d.from }) })),
  );
  return Object.freeze({
    ...request,
    recorded: Object.freeze({ site, from: /** @type {string} */ (rec.from), derived }),
  });
}
