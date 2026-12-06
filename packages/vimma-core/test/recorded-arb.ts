// Generated recorded descriptions (docs/specs/recorded-apis.md behaviour 13) for property and
// fuzz tests: objects that readDescription accepts, with every kind of operation, body, shape
// and derived value the format holds, and the corners a file edited by hand can reach (names
// drawn from the reader's own rules, prototype names, a derived header missing from `headers`
// or in another case, a derived `Authorization`, odd media types and path characters), so that
// a property over them covers what a kept file or a seen list can hand to its readers.
//
// What the OpenAPI export must leave out carries a word of its own, so that a test can tell a
// leak from a name the document may hold: a page's host (`zzfrom.`), a kept `Accept`
// (`zzaccept`), a GraphQL name (`Zzgql`) and what a recording did not cover (`zzuncovered.`).
import fc from "fast-check";
import { readDescription } from "../src/api/recorded-description.mjs";

const TYPES = ["string", "number", "boolean", "null", "object", "array"];

/** Names every object has, which a reader that copies with plain assignment would mishandle. */
const PROTO = ["constructor", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf"];

/** One JSON type, or several joined by `|` in the order of TYPES. */
export const typeText = fc
  .subarray(TYPES, { minLength: 1, maxLength: 3 })
  .map((parts) => parts.join("|"));

/** recorded-description.mjs FIELD_NAME, short and long, and prototype names. */
const fieldName = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[a-z][A-Za-z0-9_]{0,8}$/) },
  { weight: 2, arbitrary: fc.stringMatching(/^[A-Za-z_$][\w$.-]{0,63}$/) },
  { weight: 1, arbitrary: fc.constantFrom(...PROTO) },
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

/** A plain segment of PATH_CHARS (no braces, no `%`), never `.` or `..`. */
const segment = fc.oneof(
  { weight: 3, arbitrary: fc.stringMatching(/^[a-z][a-z0-9_.:-]{0,8}$/) },
  { weight: 1, arbitrary: fc.stringMatching(/^[A-Za-z0-9\-_~!$&'()*+,;=:@]{1,10}$/) },
  { weight: 1, arbitrary: fc.constantFrom(...PROTO, "__proto__") },
);

/**
 * A path template: plain segments and parameters named p1, p2, … in order; some are shared, so
 * that operations meet on one method and path.
 */
const path = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom("/api/items", "/api/items/{p1}") },
  { weight: 3, arbitrary: templated() },
);

function templated() {
  return fc
    .array(
      fc.oneof({ weight: 3, arbitrary: segment }, { weight: 1, arbitrary: fc.constant("{}") }),
      { minLength: 1, maxLength: 4 },
    )
    .map((parts) => {
      let n = 0;
      return `/${parts.map((p) => (p === "{}" ? `{p${++n}}` : p)).join("/")}`;
    });
}

/** A header name a page may set: an RFC 9110 token, Authorization and prototype names. */
const headerName = fc.oneof(
  { weight: 3, arbitrary: fc.stringMatching(/^X-[A-Za-z][A-Za-z0-9-]{0,10}$/) },
  { weight: 1, arbitrary: fc.stringMatching(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,12}$/) },
  {
    weight: 1,
    arbitrary: fc.constantFrom("Authorization", "authorization", "X-CSRF-Token", ...PROTO),
  },
);

/** recorded-description.mjs QUERY_NAME, and prototype names. */
const queryName = fc.oneof(
  { weight: 4, arbitrary: fc.stringMatching(/^[A-Za-z0-9._~[\]-]{1,12}$/) },
  { weight: 1, arbitrary: fc.constantFrom(...PROTO, "__proto__") },
);

/** recorded-description.mjs CONTENT_TYPE: printable ASCII, a bare type or not. */
const contentType = fc.oneof(
  {
    weight: 2,
    arbitrary: fc.constantFrom(
      "application/octet-stream",
      "application/x-protobuf",
      "multipart/form-data; boundary=a1b2c3",
      "Text/Plain;charset=UTF-8",
    ),
  },
  { weight: 1, arbitrary: fc.stringMatching(/^[\x21-\x7e][\x20-\x7e]{0,30}$/) },
);

const body = fc.oneof(
  fieldsAt(1).map((fields) => ({ type: "json", fields })),
  fieldsAt(1).map((fields) => ({ type: "json", fields, contentType: "text/plain" })),
  fc.uniqueArray(fc.stringMatching(/^[A-Za-z_$][\w$-]{0,8}$/), { maxLength: 4 }).map((names) => ({
    type: "form",
    fields: Object.fromEntries(names.map((n) => [n, "string"])),
  })),
  contentType.map((ct) => ({ type: "other", contentType: ct })),
);

const graphql = fc.record({
  name: fc.stringMatching(/^[A-Za-z0-9_]{0,10}$/).map((n) => `Zzgql${n}`),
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

/** recorded-description.mjs COOKIE_NAME, an RFC 6265 token. */
const cookieName = fc.oneof(
  { weight: 3, arbitrary: fc.stringMatching(/^[A-Za-z][\w-]{0,8}$/) },
  { weight: 1, arbitrary: fc.stringMatching(/^[!#$%&'*+\-.^`|~\w]{1,12}$/) },
);

/** How an operation's derived header is named, beside its own `headers`. */
type DerivedName = "listed" | "other case" | "unlisted" | "authorization";

/** An operation of `site`, without its derived values and with `id` set by the caller. */
function operation(site: string) {
  return fc
    .record({
      kind: fc.constantFrom("rest", "rest", "rest", "graphql"),
      method: fc.constantFrom("GET", "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "PROPFIND"),
      host: fc.constantFrom(site, `api.${site}`, `www.${site}`),
      from: fc.constantFrom(site, `zzfrom.${site}`),
      accept: fc.option(fc.constantFrom("application/vnd.zzaccept+json", "text/zzaccept"), {
        nil: undefined,
      }),
      path,
      query: fc.uniqueArray(queryName, { maxLength: 3 }),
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
      cookie: fc.option(cookieName, { nil: null }),
      derivedName: fc.constantFrom<DerivedName>(
        "listed",
        "other case",
        "unlisted",
        "authorization",
      ),
      unlisted: fc.stringMatching(/^X-Zz[A-Za-z]{1,6}$/),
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
        from: r.from,
        path: gql ? "/graphql" : r.path,
        query: gql ? [] : r.query,
        headers: r.headers,
        ...(r.accept === undefined ? {} : { accept: r.accept }),
        body: gql ? null : noBody ? null : r.body,
        ...(gql ? { graphql: r.graphql } : {}),
        status: r.status,
        replyTop: r.replyTop,
        reply,
        replyAlways,
        seen: r.seen,
        cookie: r.cookie,
        derivedName: r.derivedName,
        unlisted: r.unlisted,
      };
    });
}

/**
 * The header a derived value names, as `how` asks: one of `headers`, as listed or in another
 * case, one not listed, or Authorization; undefined when `headers` lists none to take.
 * @param {string[]} headers @param {DerivedName} how @param {string} unlisted
 */
function derivedHeader(headers: string[], how: DerivedName, unlisted: string) {
  if (how === "authorization") return "Authorization";
  if (how === "unlisted")
    return headers.some((h) => h.toLowerCase() === unlisted.toLowerCase()) ? undefined : unlisted;
  const listed = headers[0];
  if (listed === undefined) return undefined;
  return how === "other case" ? listed.toLowerCase() : listed;
}

/**
 * A recorded description that readDescription accepts, as the plain object its text parses to:
 * up to `max` operations with unique ids, some of whose headers are derived from a cookie or
 * from a read of the same description, and sometimes what a recording did not cover.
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
        telemetry: fc.option(fc.integer({ min: 1, max: 9 }), { nil: undefined }),
        uncovered: fc.boolean(),
        ids: fc.uniqueArray(
          fc.oneof(
            { weight: 4, arbitrary: fc.stringMatching(/^[\w./:-]{1,16}$/) },
            { weight: 1, arbitrary: fc.constantFrom(...PROTO, "__proto__") },
          ),
          { minLength: 1, maxLength: max },
        ),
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
        const { cookie, derivedName, unlisted } = o;
        for (const k of ["cookie", "derivedName", "unlisted"]) delete (o as any)[k];
        const header = derivedHeader(o.headers, derivedName, unlisted);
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
        ...(r.telemetry === undefined ? {} : { telemetry: r.telemetry }),
        ...(r.uncovered
          ? {
              notCovered: {
                pageData: 3,
                hosts: { [`zzuncovered.${r.site}`]: 4 },
                elsewhere: 1,
              },
            }
          : {}),
        dropped: r.dropped,
        operations,
      };
    })
    .filter((d) => "description" in readDescription(JSON.stringify(d)));
}
