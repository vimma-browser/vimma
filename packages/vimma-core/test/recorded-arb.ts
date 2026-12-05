// Generated recorded descriptions (docs/specs/recorded-apis.md behaviour 13) for property and
// fuzz tests: objects that readDescription accepts, with every kind of operation, body, shape
// and derived value the format holds, so that a property over them covers what a kept file or
// a seen list can hand to its readers.
import fc from "fast-check";
import { readDescription } from "../src/api/recorded-description.mjs";

const TYPES = ["string", "number", "boolean", "null", "object", "array"];

/** One JSON type, or several joined by `|` in the order of TYPES. */
export const typeText = fc
  .subarray(TYPES, { minLength: 1, maxLength: 3 })
  .map((parts) => parts.join("|"));

const fieldName = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[a-z][A-Za-z0-9_]{0,8}$/) },
  { weight: 1, arbitrary: fc.stringMatching(/^[A-Za-z_$][\w$.-]{0,6}$/) },
);

/** A shape inside a container of `level` (the fields of a body or a reply are level 1). */
function shapeAt(level: number): fc.Arbitrary<unknown> {
  if (level >= 3) return typeText;
  return fc.oneof(
    { weight: 4, arbitrary: typeText },
    { weight: 1, arbitrary: fieldsAt(level + 1) },
    { weight: 1, arbitrary: shapeAt(level + 1).map((s) => [s]) },
  );
}

function fieldsAt(level: number): fc.Arbitrary<Record<string, unknown>> {
  return fc
    .uniqueArray(fc.tuple(fieldName, shapeAt(level)), {
      selector: ([n]) => n,
      maxLength: level === 1 ? 6 : 3,
    })
    .map((entries) => Object.fromEntries(entries));
}

const segment = fc.stringMatching(/^[a-z][a-z0-9_.:-]{0,8}$/);

/**
 * A path template: plain segments and parameters named p1, p2, … in order; some are shared, so
 * that operations meet on one method and path.
 */
const path = fc.oneof(
  { weight: 1, arbitrary: fc.constantFrom("/api/items", "/api/items/{p1}") },
  { weight: 3, arbitrary: templated() },
);

function templated() {
  return fc
    .array(
      fc.oneof({ weight: 3, arbitrary: segment }, { weight: 1, arbitrary: fc.constant("{}") }),
      {
        minLength: 1,
        maxLength: 4,
      },
    )
    .map((parts) => {
      let n = 0;
      return `/${parts.map((p) => (p === "{}" ? `{p${++n}}` : p)).join("/")}`;
    });
}

const headerName = fc.oneof(
  { weight: 3, arbitrary: fc.stringMatching(/^X-[A-Za-z][A-Za-z0-9-]{0,10}$/) },
  { weight: 1, arbitrary: fc.constantFrom("Authorization", "authorization", "X-CSRF-Token") },
);

const body = fc.oneof(
  fieldsAt(1).map((fields) => ({ type: "json", fields })),
  fieldsAt(1).map((fields) => ({ type: "json", fields, contentType: "text/plain" })),
  fc.uniqueArray(fc.stringMatching(/^[a-z][A-Za-z0-9_-]{0,8}$/), { maxLength: 4 }).map((names) => ({
    type: "form",
    fields: Object.fromEntries(names.map((n) => [n, "string"])),
  })),
  fc
    .constantFrom(
      "application/octet-stream",
      "text/plain",
      "multipart/form-data",
      "application/x-protobuf",
      "multipart/form-data; boundary=a1b2c3",
    )
    .map((contentType) => ({ type: "other", contentType })),
);

const graphql = fc.record({
  name: fc.stringMatching(/^[A-Za-z_]\w{0,10}$/),
  type: fc.constantFrom("query", "mutation"),
  variables: fc
    .uniqueArray(fc.tuple(fc.stringMatching(/^[a-z]\w{0,6}$/), typeText), {
      selector: ([n]) => n,
      maxLength: 3,
    })
    .map((e) => Object.fromEntries(e)),
  hash: fc.option(fc.stringMatching(/^[0-9a-f]{64}$/), { nil: null }),
  document: fc.constant(null),
  transport: fc.constant("post"),
});

/** An operation of `site`, without its derived values and with `id` set by the caller. */
function operation(site: string) {
  return fc
    .record({
      kind: fc.constantFrom("rest", "rest", "rest", "graphql"),
      method: fc.constantFrom("GET", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "PROPFIND"),
      host: fc.constantFrom(site, `api.${site}`, `www.${site}`),
      path,
      query: fc.uniqueArray(fc.stringMatching(/^[A-Za-z0-9._~[\]-]{1,8}$/), { maxLength: 3 }),
      headers: fc.uniqueArray(headerName, {
        selector: (h) => h.toLowerCase(),
        maxLength: 3,
      }),
      body,
      graphql,
      status: fc.constantFrom(200, 201, 204, 302, 404),
      replyTop: fc.constantFrom("object", "object", "array", "other"),
      reply: fieldsAt(1),
      always: fc.integer({ min: 0, max: 6 }),
      seen: fc.nat(50),
      cookie: fc.option(fc.stringMatching(/^[A-Za-z][\w-]{0,8}$/), { nil: null }),
    })
    .map((r) => {
      const noBody = r.method === "GET" || r.method === "HEAD";
      const gql = r.kind === "graphql";
      const reply = r.replyTop === "object" ? r.reply : {};
      const replyAlways = Object.keys(reply).slice(0, r.always);
      return {
        kind: r.kind,
        read: gql ? r.graphql.type === "query" : r.method === "GET",
        callable: gql ? r.graphql.hash !== null : true,
        method: gql ? "POST" : r.method,
        host: r.host,
        from: site,
        path: gql ? "/graphql" : r.path,
        query: gql ? [] : r.query,
        headers: r.headers,
        body: gql ? null : noBody ? null : r.body,
        ...(gql ? { graphql: r.graphql } : {}),
        status: r.status,
        replyTop: r.replyTop,
        reply,
        replyAlways,
        seen: r.seen,
        cookie: r.cookie,
      };
    });
}

/**
 * A recorded description that readDescription accepts, as the plain object its text parses to:
 * up to `max` operations with unique ids, some of whose headers are derived from a cookie or
 * from a read of the same description.
 */
export function recordedDescription(max = 8): fc.Arbitrary<any> {
  const site = fc.constantFrom("shop.example", "example.org", "a-b.example.net");
  return site
    .chain((s) =>
      fc.record({
        site: fc.constant(s),
        recorded: fc.constantFrom("2026-12-03", "2025-01-31"),
        excluded: fc.nat(5),
        dropped: fc.nat(5),
        ids: fc.uniqueArray(fc.stringMatching(/^[\w./:-]{1,16}$/), {
          minLength: 1,
          maxLength: max,
        }),
        ops: fc.array(operation(s), { minLength: max, maxLength: max }),
        fromOp: fc.array(fc.tuple(fc.nat(), fc.constantFrom("csrf", "data.token", "a.b.c")), {
          minLength: max,
          maxLength: max,
        }),
      }),
    )
    .map((r) => {
      // ops is as long as the most ids, so each id has an operation.
      const operations = r.ids.map((id, i) => ({ id, ...r.ops[i]! }));
      const reads = operations.filter((o) => o.read);
      for (const [i, o] of operations.entries()) {
        const { cookie } = o;
        delete (o as any).cookie;
        const header = o.headers.find((h) => !/^authorization$/i.test(h));
        const derived: unknown[] = [];
        if (header && cookie !== null) {
          const [n, field] = r.fromOp[i] ?? [0, "csrf"];
          derived.push(
            reads.length > 0 && n % 2 === 0
              ? { header, from: { operation: reads[n % reads.length]?.id, field } }
              : { header, from: { cookie } },
          );
        }
        Object.assign(o, { derived });
      }
      return {
        format: 1,
        site: r.site,
        recorded: r.recorded,
        excluded: r.excluded,
        dropped: r.dropped,
        operations,
      };
    })
    .filter((d) => "description" in readDescription(JSON.stringify(d)));
}
