// The drift signals of a recorded operation (docs/specs/recorded-apis.md behaviour 29): a reply
// of another status class, a reply that is not JSON, a top-level field of the shape missing, and
// a GraphQL reply that reports an unknown persisted query, at any status (phase 0 found status
// 200). A 429, a 529 and a reply with Retry-After are the site's back-off, never drift. Whether a
// signal marks the operation stale at once is the caller's policy, not this module's.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import {
  driftOf,
  driftStep,
  replyFits,
  staleError,
  staleText,
} from "../src/api/recorded-drift.mjs";
import { readDescription } from "../src/api/recorded-description.mjs";

const read = readDescription(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
if (!("description" in read)) throw new Error(read.error);
const byId = (id: string) => {
  const op = read.description.operations.find((o) => o.id === id);
  if (!op) throw new Error(id);
  return op;
};
/** The fixture's REST read. */
const PRODUCT = byId("get-api-products-p1");
/** The fixture's GraphQL read. */
const SEARCH = byId("api:query-SearchProducts");
const JSON_TYPE = "application/json; charset=utf-8";
const GOOD = JSON.stringify({ id: 1, name: "Oat drink", price: { amount: 2, currency: "EUR" } });

/** A reply as the host hands it over. */
const reply = (status: number, text: string, contentType = JSON_TYPE, retryAfter?: string) =>
  retryAfter === undefined
    ? { status, contentType, text }
    : { status, contentType, text, retryAfter };

describe("no drift", () => {
  test("a reply of the recorded class with every field, extra fields and other types", () => {
    expect(driftOf(PRODUCT, reply(200, GOOD))).toBeNull();
    expect(driftOf(PRODUCT, reply(203, GOOD, "application/json"))).toBeNull();
    // Types are not compared, and a field the shape does not hold is no drift.
    expect(
      driftOf(PRODUCT, reply(200, JSON.stringify({ id: "1", name: null, price: 2, more: [] }))),
    ).toBeNull();
    // A +json type is JSON.
    expect(driftOf(PRODUCT, reply(200, GOOD, "application/problem+json"))).toBeNull();
  });

  test("a recorded array or other reply is checked by its kind only", () => {
    const list = { status: 200, replyTop: "array" as const, replyAlways: [] };
    expect(driftOf(list, reply(200, "[]"))).toBeNull();
    const other = { status: 201, replyTop: "other" as const, replyAlways: [] };
    expect(driftOf(other, reply(201, '"ok"'))).toBeNull();
    expect(driftOf(other, reply(201, "true"))).toBeNull();
    expect(driftOf(other, reply(201, "null"))).toBeNull();
  });

  test("a 429, a 529 and a reply with Retry-After are back-off, whatever else they hold", () => {
    expect(driftOf(PRODUCT, reply(429, "<html>slow down</html>", "text/html"))).toBeNull();
    expect(driftOf(PRODUCT, reply(529, "{}"))).toBeNull();
    expect(driftOf(PRODUCT, reply(503, "<html>busy</html>", "text/html", "120"))).toBeNull();
    // Retry-After on a reply of the recorded class still says wait, not drift.
    expect(
      driftOf(PRODUCT, reply(200, "{}", JSON_TYPE, "Wed, 03 Dec 2026 12:00:00 GMT")),
    ).toBeNull();
    // A Retry-After that does not read is absent (agent-apis behaviour 48), so it hides no drift.
    for (const junk of ["", "soon", "-1", "3.5", "Wed, 3 Dec 2026"]) {
      expect(driftOf(PRODUCT, reply(200, "<html>", "text/html", junk))?.signal).toBe("not-json");
      expect(driftOf(PRODUCT, reply(404, "{}", JSON_TYPE, junk))?.signal).toBe("status");
    }
    // Even an unknown persisted query, sent with a back-off, is not drift: the site said wait.
    const pq = JSON.stringify({ errors: [{ extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } }] });
    expect(driftOf(SEARCH, reply(429, pq))).toBeNull();
  });

  test("a 401 or a 403, JSON or not, is a sign-in matter, never drift", () => {
    // Behaviour 29 as gap G2 settled it: the caller says to sign in on the site's pages, marks
    // nothing and leaves its count of replies of another class as it is.
    for (const status of [401, 403]) {
      expect(driftOf(PRODUCT, reply(status, JSON.stringify({ error: "sign in" })))).toBeNull();
      expect(driftOf(PRODUCT, reply(status, "<html>Sign in</html>", "text/html"))).toBeNull();
    }
  });

  test("a GraphQL reply with other errors, or data, is no persisted-query drift", () => {
    const other = JSON.stringify({ data: null, errors: [{ message: "term is too short" }] });
    expect(driftOf(SEARCH, reply(200, other))).toBeNull();
    const ok = JSON.stringify({ data: { search: { items: [], total: 0 } } });
    expect(driftOf(SEARCH, reply(200, ok))).toBeNull();
  });
});

describe("status (behaviour 29: another status class)", () => {
  test("a reply of another class", () => {
    for (const status of [101, 301, 404, 422, 500]) {
      expect(driftOf(PRODUCT, reply(status, "{}"))).toEqual({
        signal: "status",
        detail: `status ${status}, recorded ${PRODUCT.status}`,
      });
    }
  });

  test("the class of the recorded status, not 2xx, is the one expected", () => {
    const created = { status: 404, replyTop: "object" as const, replyAlways: ["error"] };
    expect(driftOf(created, reply(410, JSON.stringify({ error: "gone" })))).toBeNull();
    expect(driftOf(created, reply(200, JSON.stringify({ error: "x" })))?.signal).toBe("status");
  });

  test("a missing field on a reply of another class is the class's drift", () => {
    expect(driftOf(PRODUCT, reply(404, JSON.stringify({ message: "no such product" })))).toEqual({
      signal: "status",
      detail: "status 404, recorded 200",
    });
  });
});

describe("not-json (behaviour 29: an HTML page or a challenge)", () => {
  test("a reply whose type is not JSON", () => {
    for (const contentType of ["text/html; charset=utf-8", "", "application/xml", "image/png"]) {
      expect(driftOf(PRODUCT, reply(200, GOOD, contentType))).toEqual({
        signal: "not-json",
        detail: "the reply is not JSON",
      });
    }
    for (const text of ["Deliveries resume on Monday.", '"oat"', `callback(${GOOD})`]) {
      for (const contentType of ["text/plain", "application/javascript"]) {
        expect(driftOf(PRODUCT, reply(200, text, contentType))?.signal, contentType).toBe(
          "not-json",
        );
      }
    }
  });

  test("a JSON object under a text or script type is JSON, as the recording read it", () => {
    for (const contentType of ["text/plain; charset=utf-8", "application/javascript"]) {
      expect(driftOf(PRODUCT, reply(200, GOOD, contentType))).toBeNull();
      expect(driftOf(PRODUCT, reply(200, "{}", contentType))).toEqual({
        signal: "field",
        detail: "the reply has no id",
      });
    }
  });

  test("a reply typed JSON whose text does not parse", () => {
    expect(driftOf(PRODUCT, reply(200, "<!doctype html><p>Checking your browser"))).toEqual({
      signal: "not-json",
      detail: "the reply is not JSON",
    });
    expect(driftOf(PRODUCT, reply(200, ""))?.signal).toBe("not-json");
  });

  test("not-json wins over the status class, so that the caller sees what came back", () => {
    // A challenge or an error page at 503 without Retry-After: the caller has the status too.
    expect(driftOf(PRODUCT, reply(503, "<html>", "text/html"))?.signal).toBe("not-json");
  });
});

describe("field (behaviour 29: a top-level field of the shape is missing)", () => {
  test("a name of replyAlways missing from a reply of the recorded class", () => {
    expect(driftOf(PRODUCT, reply(200, JSON.stringify({ id: 1, name: "x" })))).toEqual({
      signal: "field",
      detail: "the reply has no price",
    });
    // The first missing name in the shape's order.
    expect(driftOf(PRODUCT, reply(200, JSON.stringify({ price: 1 })))).toEqual({
      signal: "field",
      detail: "the reply has no id",
    });
  });

  test("a name inherited from Object.prototype is not a field of the reply", () => {
    const op = { status: 200, replyTop: "object" as const, replyAlways: ["constructor"] };
    expect(driftOf(op, reply(200, "{}"))).toEqual({
      signal: "field",
      detail: "the reply has no constructor",
    });
    expect(driftOf(op, reply(200, JSON.stringify({ constructor: 1 })))).toBeNull();
  });

  test("a reply of another kind than recorded", () => {
    expect(driftOf(PRODUCT, reply(200, "[1, 2]"))).toEqual({
      signal: "field",
      detail: "the reply is an array, recorded an object",
    });
    expect(driftOf(PRODUCT, reply(200, "null"))).toEqual({
      signal: "field",
      detail: "the reply is a single value, recorded an object",
    });
    const list = { status: 200, replyTop: "array" as const, replyAlways: [] };
    expect(driftOf(list, reply(200, "{}"))).toEqual({
      signal: "field",
      detail: "the reply is an object, recorded an array",
    });
    const other = { status: 200, replyTop: "other" as const, replyAlways: [] };
    expect(driftOf(other, reply(200, "[]"))).toEqual({
      signal: "field",
      detail: "the reply is an array, recorded a single value",
    });
  });
});

describe("seen (behaviour 29: fields count only for an operation seen three times or more)", () => {
  const fewer = reply(200, JSON.stringify({ id: 1, name: "x" }));
  test("a missing field of an operation seen once or twice is no drift; three times, it is", () => {
    expect(driftOf({ ...PRODUCT, seen: 1 }, fewer)).toBeNull();
    expect(driftOf({ ...PRODUCT, seen: 2 }, fewer)).toBeNull();
    expect(driftOf({ ...PRODUCT, seen: 3 }, fewer)?.signal).toBe("field");
    // A reply of another kind is drift whatever the count.
    expect(driftOf({ ...PRODUCT, seen: 1 }, reply(200, "[]"))?.signal).toBe("field");
  });

  test("a covered write's reply without a field does not fit, whatever the count", () => {
    expect(replyFits({ ...PRODUCT, seen: 1 }, fewer)).toBe(false);
    expect(replyFits({ ...PRODUCT, seen: 1 }, reply(200, GOOD))).toBe(true);
  });
});

describe("persisted-query (behaviour 29, phase 0 finding 4)", () => {
  const notFound = JSON.stringify({
    errors: [
      {
        message: "PersistedQueryNotFound",
        extensions: { code: "PERSISTED_QUERY_NOT_FOUND" },
      },
    ],
  });
  const expected = {
    signal: "persisted-query",
    detail: "the site no longer knows the persisted query of SearchProducts",
  };

  test("at status 200, as phase 0 found it", () => {
    expect(driftOf(SEARCH, reply(200, notFound))).toEqual(expected);
  });

  test("at any other status, too", () => {
    expect(driftOf(SEARCH, reply(400, notFound))).toEqual(expected);
    expect(driftOf(SEARCH, reply(500, notFound))).toEqual(expected);
  });

  test("by the code alone, or by the message alone, in any error of the list", () => {
    const byCode = JSON.stringify({
      errors: [{ message: "other" }, { extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } }],
    });
    expect(driftOf(SEARCH, reply(200, byCode))).toEqual(expected);
    const byMessage = JSON.stringify({ errors: [{ message: "PersistedQueryNotFound" }] });
    expect(driftOf(SEARCH, reply(200, byMessage))).toEqual(expected);
  });

  test("errors that are not a list of objects are not read as one", () => {
    for (const errors of [
      "PERSISTED_QUERY_NOT_FOUND",
      { code: "PERSISTED_QUERY_NOT_FOUND" },
      [null, "PersistedQueryNotFound", { extensions: null }, { extensions: "x" }],
    ]) {
      const text = JSON.stringify({ data: {}, errors });
      expect(driftOf(SEARCH, reply(200, text))).toBeNull();
    }
  });

  test("a REST operation's reply naming the code is no persisted-query drift", () => {
    const op = { status: 200, replyTop: "object" as const, replyAlways: ["errors"] };
    expect(driftOf(op, reply(200, notFound))).toBeNull();
  });
});

describe("the texts", () => {
  test("staleError names the operation and the service, and sends the agent to the pages", () => {
    expect(staleError("shop", "get-api-products-p1")).toBe(
      "get-api-products-p1 of shop no longer matches the site: Vimma refuses it until the user " +
        "records shop again (:api record shop). Use the site's pages",
    );
  });

  test("staleText counts the stale operations for :api", () => {
    expect(staleText(1)).toBe("stale (1 operation)");
    expect(staleText(2)).toBe("stale (2 operations)");
  });
});

// Behaviour 29, decision 14 (gap G2 decided): what one reply does to the operation's mark. A
// reply of the recorded status class that is not JSON and an unknown persisted query mark it at
// once; three replies in a row of another status class, JSON or not, or that lack a field or are
// of another kind, mark it; a 401, a 403 and a back-off leave the count as it is; a reply of the
// recorded class that fits starts the count again.
describe("driftStep (behaviour 29: when a signal marks the operation stale)", () => {
  const json = (status: number) => reply(status, JSON.stringify({ error: "x" }));
  const step = (run: number, status: number, text?: string, type?: string, retry?: string) => {
    const r = text === undefined ? json(status) : reply(status, text, type, retry);
    return driftStep(run, driftOf(PRODUCT, r), r.status, PRODUCT.status);
  };

  test("not JSON of the recorded class and an unknown persisted query: at once", () => {
    expect(step(0, 200, "<!doctype html>", "text/html")).toEqual({ stale: true, run: 0 });
    const pq = reply(
      200,
      JSON.stringify({ errors: [{ extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } }] }),
    );
    expect(driftStep(1, driftOf(SEARCH, pq), 200, SEARCH.status)).toEqual({ stale: true, run: 1 });
  });

  test("one JSON 404 or 422 marks nothing; the third reply of another class in a row does", () => {
    expect(step(0, 404)).toEqual({ stale: false, run: 1 });
    expect(step(1, 422)).toEqual({ stale: false, run: 2 });
    expect(step(2, 500)).toEqual({ stale: true, run: 3 });
  });

  test("a reply that is not JSON of another class counts towards the three in a row", () => {
    // An HTML 404 or 502 (an error page for a wrong argument, or a proxy's) is no proof that the
    // site changed; a challenge or sign-in page of the recorded class is.
    const html = "<!doctype html><title>Not found</title>";
    expect(step(0, 404, html, "text/html")).toEqual({ stale: false, run: 1 });
    expect(step(1, 502, html, "text/html")).toEqual({ stale: false, run: 2 });
    expect(step(2, 404, html, "text/html")).toEqual({ stale: true, run: 3 });
    expect(step(1, 500, "", "text/plain")).toEqual({ stale: false, run: 2 });
    // Of the recorded class, at once, whatever the count.
    expect(step(1, 204, html, "text/html")).toEqual({ stale: true, run: 1 });
  });

  test("a missing field or a reply of another kind counts towards the three in a row", () => {
    // An argument that selects fewer fields (`include`, `sections`) leaves a field out of one
    // reply without any change of the site.
    const fewer = JSON.stringify({ id: 1, name: "Oat drink" });
    expect(step(0, 200, fewer)).toEqual({ stale: false, run: 1 });
    expect(step(1, 200, "[1]")).toEqual({ stale: false, run: 2 });
    expect(step(2, 200, fewer)).toEqual({ stale: true, run: 3 });
    // Counted together with replies of another status class.
    expect(step(1, 404)).toEqual({ stale: false, run: 2 });
    expect(step(2, 200, JSON.stringify({ result: {} }))).toEqual({ stale: true, run: 3 });
  });

  test("a reply of the recorded class starts the count again", () => {
    expect(step(2, 200, GOOD)).toEqual({ stale: false, run: 0 });
  });

  test("a 401, a 403 and a back-off mark nothing and leave the count as it is", () => {
    expect(step(2, 401)).toEqual({ stale: false, run: 2 });
    expect(step(2, 403, "<html>", "text/html")).toEqual({ stale: false, run: 2 });
    expect(step(2, 429)).toEqual({ stale: false, run: 2 });
    expect(step(2, 503, JSON.stringify({}), JSON_TYPE, "30")).toEqual({ stale: false, run: 2 });
  });
});

// Decision 58: a 4xx reply to a call that carried a value the agent chose (a path argument, a
// query parameter, a body field or a GraphQL variable) is the site refusing the agent's
// argument, not a change of the site, so it counts towards no run; a 5xx, a reply without a
// field or of another kind, a page of the recorded class and an unknown persisted query still
// count or mark as before, and a 4xx to a call the recording's own values make still counts.
describe("driftStep with an argument the agent chose (decision 58)", () => {
  const AGENT = { agentArgs: true };
  const json = (status: number) => reply(status, JSON.stringify({ error: "Invalid user" }));
  const step = (run: number, r: ReturnType<typeof reply>, options = AGENT) =>
    driftStep(run, driftOf(PRODUCT, r), r.status, PRODUCT.status, options);
  const html = "<!doctype html><title>Not found</title>";

  test("three 400s in a row, and 404s and 422s, leave the count as it is", () => {
    let run = 0;
    for (const status of [400, 400, 400, 404, 422, 410]) {
      const next = step(run, json(status));
      expect(next, `${status}`).toEqual({ stale: false, run });
      run = next.run;
    }
    expect(step(2, json(400))).toEqual({ stale: false, run: 2 });
    expect(step(2, reply(404, html, "text/html"))).toEqual({ stale: false, run: 2 });
  });

  test("a 5xx, a missing field and another kind still count towards the three", () => {
    expect(step(0, json(500))).toEqual({ stale: false, run: 1 });
    expect(step(1, reply(502, html, "text/html"))).toEqual({ stale: false, run: 2 });
    expect(step(2, reply(200, JSON.stringify({ id: 1, name: "x" })))).toEqual({
      stale: true,
      run: 3,
    });
    expect(step(2, reply(200, "[1]"))).toEqual({ stale: true, run: 3 });
  });

  test("a page of the recorded class and an unknown persisted query mark at once", () => {
    expect(step(0, reply(200, html, "text/html"))).toEqual({ stale: true, run: 0 });
    const pq = reply(
      400,
      JSON.stringify({ errors: [{ extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } }] }),
    );
    expect(driftStep(0, driftOf(SEARCH, pq), 400, SEARCH.status, AGENT)).toEqual({
      stale: true,
      run: 0,
    });
  });

  test("an operation recorded with a 4xx keeps the rules of its own class", () => {
    const failed = { ...PRODUCT, status: 404 };
    const page = reply(404, html, "text/html");
    expect(driftStep(0, driftOf(failed, page), 404, 404, AGENT)).toEqual({ stale: true, run: 0 });
  });

  test("a GraphQL document the server no longer validates counts, whatever the variables", () => {
    for (const code of ["GRAPHQL_VALIDATION_FAILED", "GRAPHQL_PARSE_FAILED"]) {
      const r = reply(400, JSON.stringify({ errors: [{ message: "x", extensions: { code } }] }));
      expect(driftOf(SEARCH, r)?.signal, code).toBe("graphql-document");
      expect(driftStep(2, driftOf(SEARCH, r), 400, SEARCH.status, AGENT)).toEqual({
        stale: true,
        run: 3,
      });
    }
    // A variable's own error is the agent's.
    const bad = reply(
      400,
      JSON.stringify({ errors: [{ extensions: { code: "BAD_USER_INPUT" } }] }),
    );
    expect(driftStep(2, driftOf(SEARCH, bad), 400, SEARCH.status, AGENT)).toEqual({
      stale: false,
      run: 2,
    });
  });

  test("a redirect, a 401, a 403 and a 429 are as before", () => {
    expect(driftStep(2, { signal: "status" }, 302, PRODUCT.status, AGENT)).toEqual({
      stale: true,
      run: 3,
    });
    for (const status of [401, 403, 429]) {
      expect(step(2, json(status)), `${status}`).toEqual({ stale: false, run: 2 });
    }
  });

  test("without an argument the agent chose, a 4xx counts as before", () => {
    const r = json(400);
    const drift = driftOf(PRODUCT, r);
    for (const options of [{ agentArgs: false }, {}]) {
      expect(driftStep(2, drift, 400, PRODUCT.status, options)).toEqual({ stale: true, run: 3 });
    }
    expect(driftStep(2, drift, 400, PRODUCT.status)).toEqual({ stale: true, run: 3 });
  });
});

// Behaviour 39: a covered write ends its allowance when its reply does not fit the description:
// a status of 400 or above, any drift signal (one reply of another status class included), and
// for a GraphQL operation a reply whose top level holds `errors`, whatever its status.
describe("replyFits (behaviour 39)", () => {
  test("a reply of the recorded class with every field fits", () => {
    expect(replyFits(PRODUCT, reply(200, GOOD))).toBe(true);
    expect(replyFits(SEARCH, reply(200, JSON.stringify({ data: { search: null } })))).toBe(true);
  });

  test("a status of 400 or above, another class, a reply that is not JSON or lacks a field", () => {
    expect(replyFits(PRODUCT, reply(422, JSON.stringify({ error: "invalid" })))).toBe(false);
    expect(replyFits(PRODUCT, reply(401, JSON.stringify({ error: "sign in" })))).toBe(false);
    expect(replyFits(PRODUCT, reply(429, "{}", JSON_TYPE, "5"))).toBe(false);
    expect(replyFits(PRODUCT, reply(204, ""))).toBe(false);
    expect(replyFits(PRODUCT, reply(200, "<html></html>", "text/html"))).toBe(false);
    expect(replyFits(PRODUCT, reply(200, JSON.stringify({ id: 1 })))).toBe(false);
  });

  test("a GraphQL reply whose top level holds errors, at status 200 too", () => {
    const errors = JSON.stringify({ data: null, errors: [{ message: "out of stock" }] });
    expect(replyFits(SEARCH, reply(200, errors))).toBe(false);
    // A REST reply may hold a field named errors as any other field.
    expect(
      replyFits(PRODUCT, reply(200, JSON.stringify({ ...JSON.parse(GOOD), errors: [] }))),
    ).toBe(true);
  });
});

// Decision 58's rejected document, read narrowly: only a GraphQL operation's reply of another
// status class whose `errors` hold one of the document codes, any one of several errors, and
// never a reply whose `errors` are missing, not a list, or hold entries without the code.
describe("a GraphQL document the server rejects, read narrowly", () => {
  const VALIDATION = { message: "x", extensions: { code: "GRAPHQL_VALIDATION_FAILED" } };

  test("the detail names the recorded operation", () => {
    const r = reply(400, JSON.stringify({ errors: [VALIDATION] }));
    expect(driftOf(SEARCH, r)).toEqual({
      signal: "graphql-document",
      detail: "the site no longer accepts the document of SearchProducts",
    });
  });

  test("one document error among others is enough", () => {
    const r = reply(400, JSON.stringify({ errors: [{ message: "other" }, VALIDATION] }));
    expect(driftOf(SEARCH, r)?.signal).toBe("graphql-document");
  });

  test("a reply of another class without document errors is a status change", () => {
    for (const text of [
      "[1]",
      "null",
      JSON.stringify({ data: null }),
      JSON.stringify({ errors: "bad" }),
      JSON.stringify({ errors: [null, "x", { message: "no code" }] }),
      JSON.stringify({ errors: [{ extensions: null }, { extensions: { code: "OTHER" } }] }),
    ]) {
      expect(driftOf(SEARCH, reply(400, text))?.signal, text).toBe("status");
    }
  });

  test("a REST operation's errors with a document code are only a status change", () => {
    const r = reply(400, JSON.stringify({ errors: [VALIDATION] }));
    expect(driftOf(PRODUCT, r)).toEqual({ signal: "status", detail: "status 400, recorded 200" });
  });

  test("a document code in a reply of the recorded class is no document drift", () => {
    const r = reply(200, JSON.stringify({ data: null, errors: [VALIDATION] }));
    expect(driftOf(SEARCH, r)).toBeNull();
  });
});

describe("replyFits of an operation recorded with a 4xx", () => {
  test("a reply of status 400 never fits, even one that matches the recording", () => {
    const failed = { ...PRODUCT, status: 400 };
    expect(driftOf(failed, reply(400, GOOD))).toBeNull();
    expect(replyFits(failed, reply(400, GOOD))).toBe(false);
  });
});
