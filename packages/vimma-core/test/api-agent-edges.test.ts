// The edges of the API tools' pure part (docs/specs/agent-apis.md behaviours 9 to 21, and
// docs/specs/recorded-apis.md behaviours 24 to 29, 41 and 63): which pages name a service, what
// a find shows of a read_ops entry, how a write's question and its whole request show bodies that
// are not a plain JSON object, what a read's question says of its body's fields, what a site's
// error message must be before a tool error tells it, the problem line of each status, and what a
// call or a save returns for each kind of network answer. api-agent.test.ts holds the behaviours
// themselves.
import { describe, expect, test } from "vitest";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "../src/agent/agent.ts";
import {
  ApiAgentError,
  callResult,
  callSave,
  callWhat,
  fetchedFromText,
  findResult,
  findWhat,
  graphqlVariables,
  problemText,
  requestText,
  savedLine,
  shownValue,
  signInAskDue,
  signInWhat,
  siteMessage,
  siteServices,
  valueFits,
  writeFields,
} from "../src/api/api-agent.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";

const wrapped = (s: string) => `${UNTRUSTED_OPEN}\n${s}\n${UNTRUSTED_CLOSE}`;
const bytes = (s: string) => new TextEncoder().encode(s);
const FORM = "application/x-www-form-urlencoded";

/** A request as api-request.ts builds one, with only the fields these functions read. */
const req = (over: Record<string, unknown> = {}) =>
  ({
    service: "pets",
    method: "POST",
    url: "https://pets.example/api/pet",
    read: false,
    body: null,
    contentType: "application/json",
    ...over,
  }) as never;

/** What the network answered, as services/api-net.mts reports it. */
const reply = (over: Record<string, unknown> = {}) => ({
  kind: "reply",
  status: 200,
  contentType: "application/json",
  bytes: bytes('{"id":1}'),
  retryAfter: "",
  link: "",
  ...over,
});

/** The message of the ApiAgentError `run` throws. */
const agentError = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    expect(e).toBeInstanceOf(ApiAgentError);
    return (e as Error).message;
  }
  throw new Error("no error was thrown");
};

describe("the sites hint names http and https pages only (behaviour 21)", () => {
  const services = [{ name: "shop", sites: ["shop.example"] }];

  test("an http page names the service as an https page does", () => {
    expect(siteServices(services, "http://shop.example/basket", new Set())).toEqual(["shop"]);
    expect(siteServices(services, "https://shop.example/basket", new Set())).toEqual(["shop"]);
  });

  test("a page of another scheme on the same host names none", () => {
    for (const url of ["ftp://shop.example/", "ws://shop.example/feed", "file:///shop.example"]) {
      expect(siteServices(services, url, new Set()), url).toEqual([]);
    }
  });

  test("the error a find or a call throws is named, for the agent command's catch", () => {
    expect(new ApiAgentError("x").name).toBe("ApiAgentError");
  });
});

describe("a find of a service with read_ops (behaviour 10, decision 24)", () => {
  const DESCRIPTION = {
    openapi: "3.0.3",
    info: { title: "Pets", version: "1" },
    paths: {
      "/pet/search": {
        post: {
          operationId: "searchPets",
          summary: "Search pets",
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
      },
      "/pet/{petId}": {
        get: {
          operationId: "getPetById",
          summary: "Find a pet by id",
          parameters: [{ name: "petId", in: "path", required: true, schema: { type: "integer" } }],
        },
      },
    },
  };
  const index = buildIndex(DESCRIPTION);
  const parsed = parseServiceFile(
    "pets.toml",
    'spec = "pets.json"\nbase = "https://pets.example/api"\nread_ops = ["searchPets"]\n',
  ).service;
  if (!parsed) throw new Error("the fixture service file did not parse");
  const pets = parsed;

  test("a POST that read_ops names reads as a read, in a list and in its signature", () => {
    expect(pets.readOps).toEqual(["searchPets"]);
    const found = findResult(pets, index, { query: "search" });
    if (found.operations === undefined) throw new Error("no operations");
    expect(found.operations).toContain("searchPets  POST /pet/search  Search pets  read");
    const sig = findResult(pets, index, { operation: "searchPets" });
    expect(sig.signature).toContain("searchPets  POST /pet/search  read");
  });

  test("a find without words matches nothing", () => {
    expect(agentError(() => findResult(pets, index, {}))).toBe(
      "no operation of pets matches those words: try other words, or use the service's pages",
    );
  });

  test("each operation found is one line inside the delimiters", () => {
    const found = findResult(pets, index, { query: "pet" });
    expect(found.count).toBe(2);
    if (found.operations === undefined) throw new Error("no operations");
    const lines = found.operations.split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(UNTRUSTED_OPEN);
    expect(lines[3]).toBe(UNTRUSTED_CLOSE);
    expect(
      lines
        .slice(1, 3)
        .map((l) => l.split("  ")[0])
        .sort(),
    ).toEqual(["getPetById", "searchPets"]);
  });

  test("a find without words shows empty quotes in its question", () => {
    expect(findWhat({ service: "pets" })).toEqual({
      service: "pets",
      query: undefined,
      detail: 'pets ""',
    });
  });
});

describe("a write's question (behaviours 17, 56 and 63)", () => {
  test("parameters fetched from two reads are named one after the other", () => {
    expect(
      fetchedFromText([
        ["p1", "get-cart"],
        ["storeId", "get-store"],
      ]),
    ).toBe("with p1 from get-cart, storeId from get-store");
  });

  test("a form body with more top-level fields than the question shows is refused", () => {
    const body = Array.from({ length: 33 }, (_, i) => `f${i}=${i}`).join("&");
    expect(agentError(() => callWhat(req({ contentType: FORM, body })))).toBe(
      "a write's question shows every top-level field of its body, and this body has 33 " +
        "top-level fields, more than 32: send fewer, or use the service's pages",
    );
  });

  test("a body of exactly 500 characters is not said to be long; one of 501 is", () => {
    const of = (n: number) => JSON.stringify({ text: "x".repeat(n - 11) });
    expect(of(500)).toHaveLength(500);
    const at = callWhat(req({ body: of(500) })) as { write: Record<string, unknown> };
    expect(at.write.long).toBeUndefined();
    const over = callWhat(req({ body: of(501) })) as { write: Record<string, unknown> };
    expect(over.write.long).toBe(501);
  });
});

describe("how a write's question reads a body (writeFields)", () => {
  const fields = (body: string, contentType = "application/json") =>
    writeFields(req({ body, contentType })).fields;

  test("a form's empty pairs are skipped, `+` is a space, and a name without `=` is empty", () => {
    expect(fields("name=Rex+Jr&&flag&note=50%25", FORM)).toEqual([
      { name: "name", value: '"Rex Jr"' },
      { name: "flag", value: '""' },
      { name: "note", value: '"50%"' },
    ]);
  });

  test("a form value that does not decode is shown as it was sent", () => {
    expect(fields("q=%E0%A4%A", FORM)).toEqual([{ name: "q", value: '"%E0%A4%A"' }]);
  });

  test("a body that is not JSON is one field named body", () => {
    expect(fields("hello there", "text/plain")).toEqual([{ name: "body", value: '"hello there"' }]);
  });

  test("JSON that is not an object or a list of objects is one field named body", () => {
    for (const [body, value] of [
      ["5", "5"],
      ["null", "null"],
      ['"text"', '"text"'],
      ["[]", "[]"],
      ["[1,2]", "[1,2]"],
      ['[{"a":1},2]', '[{"a":1},2]'],
      ['[{"a":1},null]', '[{"a":1},null]'],
      ['[{"a":1},[1]]', '[{"a":1},[1]]'],
    ] as const) {
      expect(fields(body), body).toEqual([{ name: "body", value }]);
    }
  });
});

describe("how a value is shown on a write's question (shownValue, valueFits)", () => {
  test("a value that is not a string is cut at 40 columns, with its length", () => {
    const list = Array.from({ length: 20 }, (_, i) => i);
    const json = JSON.stringify(list);
    expect(json.length).toBeGreaterThan(40);
    expect(shownValue(list)).toBe(`${json.slice(0, 39)}… (${json.length} characters)`);
    expect(shownValue([1, 2])).toBe("[1,2]");
  });

  test("a value fits when it is shown whole, a string by its escaped JSON", () => {
    expect(valueFits("short")).toBe(true);
    expect(valueFits("é")).toBe(true);
    expect(valueFits("x".repeat(41))).toBe(false);
    expect(valueFits({ a: 1 })).toBe(true);
    expect(valueFits(Array.from({ length: 20 }, (_, i) => i))).toBe(false);
    // A value JSON cannot write (an absent variable) is shown as its name and fits.
    expect(shownValue(undefined)).toBe("undefined");
    expect(valueFits(undefined)).toBe(true);
  });

  // A length of four digits: a million characters took the cut over a second, and timed the test
  // out on a loaded machine. The grouping past the first comma is the read's body's, below,
  // which writes its length through the same function.
  test("a value's length is written with thousands separated by commas", () => {
    const long = "x".repeat(1_234);
    expect(shownValue(long)).toBe(`"${"x".repeat(39)}…" (1,234 characters)`);
  });
});

describe("a recorded GraphQL request's variables (recorded-apis behaviour 26)", () => {
  const get = (variables: string) =>
    graphqlVariables(
      req({
        method: "GET",
        url: `https://shop.example/graphql?variables=${encodeURIComponent(variables)}`,
      }),
    );

  test("variables that are not an object are none", () => {
    expect(get('{"id":7}')).toEqual({ id: 7 });
    for (const v of ["5", "[1,2]", "null", '"text"']) expect(get(v), v).toEqual({});
  });
});

describe("a write's whole request (requestText, Delivery 8)", () => {
  test("a form's empty pairs are skipped, and a name without `=` has an empty value", () => {
    expect(requestText(req({ contentType: FORM, body: "a=1&&flag&b=x+y" }))).toBe(
      '"a" = "1"\n"flag" = ""\n"b" = "x y"',
    );
  });

  test("a form value that does not decode is shown as it was sent", () => {
    expect(requestText(req({ contentType: FORM, body: "q=%E0%A4%A" }))).toBe('"q" = "%E0%A4%A"');
  });

  test("a JSON body's character outside printable ASCII is a four-digit escape", () => {
    expect(requestText(req({ body: '{"name":"é"}' }))).toBe('{\n  "name": "\\u00e9"\n}');
  });

  test("a body that is not JSON is one escaped string", () => {
    expect(requestText(req({ body: "hello\u200b", contentType: "text/plain" }))).toBe(
      '"hello\\u200b"',
    );
  });

  test("a derived header's name outside printable ASCII is escaped wherever that character is", () => {
    const from = { operation: "get-session", field: "csrf" };
    const text = requestText(
      req({
        recorded: {
          derived: [
            { header: "éX-Token", from },
            { header: "X-Tokené", from },
            { header: "X-Token", from },
          ],
        },
      }),
    );
    const heads = text.split("\n\n")[0]?.split("\n") ?? [];
    expect(heads.map((h) => h.slice(0, h.indexOf(": (")))).toEqual([
      '"\\u00e9X-Token"',
      '"X-Token\\u00e9"',
      "X-Token",
    ]);
  });
});

describe("a read's body on its question (bodyFields, read_ops)", () => {
  const body = (b: string, contentType = "application/json") => {
    const what = callWhat(req({ read: true, body: b, contentType })) as { body: string };
    return what.body;
  };

  test("a form's field names, each once, a bracketed name by its base", () => {
    expect(body("q=cat&filter[age]=2&filter[size]=s&page=1", FORM)).toBe(
      "q, filter, page (41 characters)",
    );
  });

  test("a body without fields to name says so", () => {
    for (const b of ["[1,2]", "5", "null", "[]", '"ab"'])
      expect(body(b), b).toBe(`a body (${b.length} characters)`);
  });

  test("a form whose field name does not decode has no names to show", () => {
    expect(body("%E0%A4=1", FORM)).toBe("a body (8 characters)");
  });

  test("names that are not short and plain are counted, not shown", () => {
    expect(body(JSON.stringify({ "a b": 1, ["x".repeat(25)]: 2 }))).toMatch(/^2 fields \(/);
    expect(body(JSON.stringify({ "a b": 1, ok: 2 }))).toMatch(/^ok, \+1 more \(/);
  });

  test("at most five names are shown, the rest counted", () => {
    const seven = Object.fromEntries(["a", "b", "c", "d", "e", "f", "g"].map((k) => [k, 1]));
    expect(body(JSON.stringify(seven))).toMatch(/^a, b, c, d, e, \+2 more \(/);
  });

  test("the length is written with thousands separated by commas", () => {
    const b = JSON.stringify({ q: "x".repeat(1_234_560) });
    expect(b.length).toBe(1_234_568);
    expect(body(b)).toBe("q (1,234,568 characters)");
  });
});

describe("a site's error message (siteMessage, recorded-apis behaviour 29)", () => {
  const json = (v: unknown) => JSON.stringify(v);
  const said = (v: unknown, keep?: Parameters<typeof siteMessage>[2]) =>
    siteMessage("application/json", json(v), keep);

  test("a message is read only from JSON, even when its text parses as JSON", () => {
    expect(siteMessage("image/png", '{"message":"Forbidden"}')).toBeNull();
    expect(siteMessage("text/plain", '{"message":"Forbidden"}')).toBe("Forbidden");
  });

  test("each place a message can be is skipped when a derived value comes from it", () => {
    const all = {
      error: { message: "nested" },
      message: "top",
      errors: [{ message: "listed" }],
      detail: "detail",
      title: "title",
    };
    expect(said(all)).toBe("nested");
    expect(said(all, { omit: ["error.message"] })).toBe("top");
    expect(said(all, { omit: ["error", "message"] })).toBe("listed");
    expect(said(all, { omit: ["error", "message", "errors"] })).toBe("detail");
    expect(said(all, { omit: ["error", "message", "errors", "detail"] })).toBe("title");
    expect(said(all, { omit: ["error", "message", "errors", "detail", "title"] })).toBeNull();
    expect(said({ error: "flat", detail: "d" }, { omit: ["error"] })).toBe("d");
  });

  test("a reply of JSON null or a bare string holds no message", () => {
    expect(siteMessage("application/json", "null")).toBeNull();
    expect(siteMessage("application/json", '"Forbidden"')).toBeNull();
  });

  test("a reply under a JSON type that does not parse holds no message", () => {
    expect(siteMessage("application/json", '{"message":"Forbidden"')).toBeNull();
  });

  test("a blank message is passed over for the next one", () => {
    expect(said({ message: "  \t ", detail: "the real one" })).toBe("the real one");
  });

  test("every run of white space becomes one space", () => {
    expect(said({ message: "a \t\n  b  c" })).toBe("a b c");
    expect(said({ message: "\n  padded \t" })).toBe("padded");
  });

  test("a cut never leaves half of a character outside the BMP", () => {
    const m = `${"x ".repeat(99)}y😀z`;
    const out = said({ message: m });
    expect(out).toBe(`${"x ".repeat(99)}y`);
    // A character that ends at the 200th unit is kept whole.
    expect(said({ message: `${"x ".repeat(99)}😀z` })).toBe(`${"x ".repeat(99)}😀`);
    // The first and the last high surrogate, U+10000 and U+10FFFF, are left out alike.
    for (const c of ["\u{10000}", "\u{10FFFF}"]) {
      expect(said({ message: `${"x ".repeat(99)}y${c}z` }), c).toBe(`${"x ".repeat(99)}y`);
    }
  });

  // Scrubbed whole before it is cut, as replies are since #2234: a value that starts before the
  // cut and ends after it is found whole, not judged by its first part.
  describe("a site's message is checked whole before it is cut", () => {
    /** 190 characters of words, so that a value placed after them runs past the 200th. */
    const lead = "x ".repeat(95);
    /** A sent value that does not read as a token, so that only the scrub can find it. */
    const plain = "abc1.def2.ghi3.jkl4";

    test("a site's message with a sent value across its cut is withheld", () => {
      const value = plain;
      expect(said({ message: `${lead}${value}` })).not.toBeNull();
      expect(said({ message: `${lead}${value}` }, { secrets: [value] })).toBeNull();
      expect(said({ message: `${lead}${value}` }, { secrets: value })).toBeNull();
    });

    test("a site's message with a sent base64 value across its cut is withheld", () => {
      const value = "Zm9v+YmFy/YmF6+cXV4/Y29yZ2U=";
      expect(said({ message: `${lead}${value}` }, { secrets: [value] })).toBeNull();
    });

    test("a site's message with a sent value percent-encoded across its cut is withheld", () => {
      const value = "Zm9v+YmFy/YmF6+cXV4/Y29yZ2U=";
      const encoded = encodeURIComponent(value);
      expect(encoded).not.toBe(value);
      expect(said({ message: `${lead}${encoded}` }, { secrets: [value] })).toBeNull();
      // Encoded twice, as a next page that carries the request's address holds it.
      const twice = encodeURIComponent(encoded);
      expect(said({ message: `${lead}${twice}` }, { secrets: [value] })).toBeNull();
    });

    test("a site's message with a sent value folded across its cut is withheld", () => {
      const value = plain;
      // Full-width: each character folds (NFKC) to the value's own.
      const wide = [...value].map((c) => String.fromCodePoint(c.codePointAt(0)! + 0xfee0)).join("");
      expect(said({ message: `${lead}${wide}` }, { secrets: [value] })).toBeNull();
    });

    // The wrapper turns a lone surrogate into U+FFFD (wrapUntrusted): the checks see the text
    // as it is told.
    test("a site's message is checked as the wrapper tells it, lone surrogates replaced", () => {
      // The value as sent holds U+FFFD; the site's message holds a lone surrogate in its place.
      const value = "abc1.def2\ufffdghi3.jkl4";
      const sent = "abc1.def2\ud800ghi3.jkl4";
      expect(said({ message: `bad ${sent}` }, { secrets: [value] })).toBeNull();
      expect(said({ message: "a\udc00b" })).toBe("a\ufffdb");
    });

    test("a site's message with a token-like run across its cut is withheld", () => {
      expect(said({ message: `${lead}session0123456789abcdef` })).toBeNull();
    });

    test("a site's message with a sent value wholly after its cut is withheld", () => {
      const value = "abc123def4";
      expect(
        said({ message: `${lead}${"y ".repeat(20)}${value}` }, { secrets: [value] }),
      ).toBeNull();
    });

    test("a long message without a sent value is still cut and told", () => {
      const out = said({ message: `${lead}${"word ".repeat(20)}` }, { secrets: ["abc123def4"] });
      expect(out).toBe(`${lead}word word `);
    });
  });

  test("a message that holds none of the call's values is told", () => {
    expect(said({ message: "Forbidden" }, { secrets: ["abc123def4"] })).toBe("Forbidden");
    expect(said({ message: "Forbidden" }, { secrets: "abc123def4" })).toBe("Forbidden");
  });
});

describe("the sign-in question (recorded-apis behaviour 41)", () => {
  const state = { conversation: true, tried: false, ownCookie: false, workspaceCookie: true };

  test("a recorded service is told by its source or by its site", () => {
    expect(signInAskDue({ sharedSignIn: null, source: "recorded" }, state)).toBe(true);
    expect(signInAskDue({ sharedSignIn: null, site: "shop.example" }, state)).toBe(true);
    expect(signInAskDue({ sharedSignIn: null, source: "published" }, state)).toBe(false);
  });

  test("it names the service's site, not the host of the call's address", () => {
    const call = req({ method: "GET", url: "https://api.shop.example/v1/cart", read: true });
    const what = signInWhat({ name: "shop", site: "shop.example" }, call);
    expect(what.site).toBe("shop.example");
    expect(what.host).toBe("api.shop.example");
    expect(signInWhat({ name: "shop", site: null }, call).site).toBe("api.shop.example");
  });

  test("a batch of one is no batch, and each request with a body shows it", () => {
    const get = req({ method: "GET", url: "https://shop.example/api/cart", read: true });
    const post = req({ url: "https://shop.example/api/basket", body: '{"id":7}' });
    const one = signInWhat({ name: "shop", site: "shop.example" }, [get]);
    expect(one.batch).toBeUndefined();
    expect(one.whole).toBe("GET https://shop.example/api/cart");
    expect(one.detail).toBe(
      "shop: the agent workspace's sign-in on shop.example, for every conversation · " +
        "GET https://shop.example/api/cart",
    );
    const two = signInWhat({ name: "shop", site: "shop.example" }, [post, get]);
    expect(two.batch).toBe(2);
    expect(two.whole).toBe(
      'POST https://shop.example/api/basket\n{\n  "id": 7\n}\n\nGET https://shop.example/api/cart',
    );
  });
});

describe("the problem line of each status (behaviour 14)", () => {
  test("a 401 without a token says the file gives the service none, naming no service", () => {
    // problemText knows no service: the line names none rather than another's.
    expect(problemText(401)).toMatch(
      /^the service wants a token \(401\), and its file gives\s+none \(auth = "none"\): tell the user, or use the service's pages$/,
    );
  });

  test("a 429 without a wait names none", () => {
    expect(problemText(429)).toBe(
      "the service asks to wait before the next call (429): wait a minute, then call it again",
    );
  });

  test("500 is a failure of the service; 499 is not", () => {
    expect(problemText(500)).toBe(
      "the service failed (500): try again later, or use the service's pages",
    );
    expect(problemText(499)).toBe(
      "the service refused the call (499), and its reply says why: tell the user, or use the " +
        "service's pages",
    );
    expect(problemText(399)).toBe("");
  });

  test("a call with a token is told the token was refused only at 401", () => {
    const at = (status: number) =>
      callResult(req({ read: true }), reply({ status }), { token: "tok-8f2a9c1e5d7b3a6f" }).problem;
    expect(at(401)).toBe(
      "the token was refused (401): tell the user to run :api token pets to set it again",
    );
    expect(at(500)).toBe("the service failed (500): try again later, or use the service's pages");
    expect(at(403)).toBe(
      "the service refused the call (403), and its reply says why: tell the user, or use the " +
        "service's pages",
    );
  });

  test("a wait in seconds is said in seconds, a date as it is", () => {
    const at = (retryAfter: string) =>
      callResult(req({ read: true }), reply({ status: 429, retryAfter }), {}).problem;
    const then = ": wait that long, then call it again";
    expect(at("30")).toBe(`the service asks to wait 30 s before the next call (429)${then}`);
    expect(at("Wed, 21 Oct 2026 07:28:00 GMT")).toBe(
      "the service asks to wait until Wed, 21 Oct 2026 07:28:00 GMT before the next call (429): " +
        "wait until then, then call it again",
    );
    expect(at("soon")).toBe(
      "the service asks to wait before the next call (429): wait a minute, then call it again",
    );
  });
});

describe("a call's result by what the network answered (behaviours 12 and 14)", () => {
  const read = req({ method: "GET", url: "https://pets.example/api/pet/1", read: true });
  const write = req({ body: '{"name":"Rex"}' });

  test("a reply over the size limit names the limit the request was sent with", () => {
    const net = { kind: "too-large", maxBytes: 2 * 1024 * 1024 };
    expect(agentError(() => callResult(read, net, {}))).toBe(
      "the reply is over 2 MiB: ask for less (a filter or a smaller page)",
    );
    expect(agentError(() => callResult(write, net, {}))).toMatch(
      /^outcome unknown: the reply is over 2 MiB and was not read, /,
    );
  });

  // Only a 2xx says that a write was made; a withheld reply of any other status keeps it.
  test("a withheld reply below 200 keeps its status and says no change was made", () => {
    const page = reply({ status: 199, contentType: "text/html", bytes: bytes("<p>Hi Ada</p>") });
    const r = callResult(write, page, { recorded: true });
    expect(r.status).toBe(199);
    expect(r.header).toBe("POST https://pets.example/api/pet → 199, its body not shown");
  });

  test("an answer without a status or a body, or of another kind, is a network error", () => {
    const failed =
      "the request to pets.example failed (network error): try again later, or use the " +
      "service's pages";
    for (const net of [
      reply({ bytes: undefined }),
      reply({ status: undefined }),
      reply({ kind: "error" }),
    ]) {
      expect(agentError(() => callResult(read, net, {}))).toBe(failed);
    }
  });

  test("a redirect's target is cut at 2048 characters, and withheld beside a derived value", () => {
    const location = `https://pets.example/${"a".repeat(3000)}`;
    const net = { kind: "redirect", status: 302, location };
    const shown = callResult(read, net, {});
    expect(shown.body).toBe(wrapped(`Location: ${location.slice(0, 2048)}`));
    const withheld = callResult(read, net, { omit: ["csrf"] });
    expect(withheld.body).toBe(
      wrapped("Location: (withheld: the reply holds a value Vimma sends for you)"),
    );
  });

  test("a redirect without a target, or a check without its pref, names none", () => {
    const r = callResult(read, { kind: "redirect", status: 302 }, {});
    expect(r.body).toBe(wrapped("Location: "));
    expect(agentError(() => callResult(read, { kind: "unchecked" }, {}))).toBe(
      "Firefox's local network check is off or has an exception (), so Vimma sends no API " +
        "request: tell the user, or use the service's pages",
    );
  });

  test("a reply without the field a derived value comes from is shown as it came", () => {
    const text = JSON.stringify({ id: 1, name: "Rex" });
    const r = callResult(read, reply({ bytes: bytes(text) }), { omit: ["csrf"] });
    expect(r.status).toBe(200);
    expect(r.body).toContain('"name":"Rex"');
    expect(r.header).toMatch(/^GET https:\/\/pets\.example\/api\/pet\/1 → 200/);
  });

  test("a next page's address is cut at 2048 characters", () => {
    const target = `https://pets.example/api/pet?page=2&q=${"a".repeat(3000)}`;
    const r = callResult(read, reply({ link: `<${target}>; rel="next"` }), {});
    expect(r.next).toBe(wrapped(target.slice(0, 2048)));
  });

  test("a recorded call's page at 300 keeps its status, and its wait comes along", () => {
    const page = (status: number, retryAfter = "") =>
      callResult(
        read,
        reply({ status, contentType: "text/html", bytes: bytes("<html>x</html>"), retryAfter }),
        { recorded: true },
      );
    expect(page(300)).toMatchObject({
      header: "GET https://pets.example/api/pet/1 → 300, its body not shown",
      status: 300,
    });
    const busy = page(429, "30");
    expect(busy.retryAfter).toBe("30");
    expect(busy.problem).toBe(
      "the service asks to wait 30 s before the next call (429): wait that long, then call it again",
    );
  });

  test("a write answered 400 whose reply cannot be shaped is not said to be made", () => {
    const shape = { fields: "name" };
    expect(agentError(() => callResult(write, reply({ status: 400 }), shape))).toBe(
      "fields must be a list of dotted paths.",
    );
    expect(agentError(() => callResult(write, reply({ status: 399 }), shape))).toBe(
      "the service answered 399, so the change was made, but Vimma cannot show its reply " +
        "(fields must be a list of dotted paths): check the change on the service's pages, and " +
        "do not send it again",
    );
  });

  test("only the full stop that ends why a write's reply cannot be shown is dropped", () => {
    // The fields' message names an example path, whose dot stays.
    expect(agentError(() => callResult(write, reply({ status: 201 }), { fields: ["a..b"] }))).toBe(
      "the service answered 201, so the change was made, but Vimma cannot show its reply " +
        "(Each field must be names joined by dots, at most 10 deep, such as user.login): check " +
        "the change on the service's pages, and do not send it again",
    );
  });

  test("the token is withheld beside a derived value's, wherever the reply holds it", () => {
    const TOKEN = "tok-8f2a9c1e5d7b3a6f";
    const text = JSON.stringify({ csrf: "derived-77aa11bb", echo: `x ${TOKEN} y`, note: "hello" });
    const r = callResult(read, reply({ bytes: bytes(text) }), { token: TOKEN, omit: ["csrf"] });
    expect(r.body).not.toContain(TOKEN);
    expect(r.body).toContain('"note":"hello"');
    expect(r.body).not.toContain("csrf");
  });
});

describe("a call with save_as (docs/specs/agent-export.md behaviours 13 to 22)", () => {
  const read = req({ method: "GET", url: "https://pets.example/api/pets", read: true });
  const rows = bytes('[{"id":1},{"id":2}]');

  test("a reply of 2xx to a read is the page to save, with an empty link when none came", () => {
    const r = callSave(read, reply({ bytes: rows, link: undefined }), { saveAs: "pets.json" });
    if (!("page" in r) || r.page === undefined) throw new Error("not saved");
    expect(r.status).toBe(200);
    expect(r.page.bytes).toBe(rows.length);
    expect(r.page.link).toBe("");
  });

  test("anything but a 2xx reply to a read is callResult's", () => {
    const shape = { saveAs: "pets.json" };
    expect(agentError(() => callSave(read, { kind: "timeout", ms: 30_000 }, shape))).toBe(
      "pets.example did not answer within 30 s: try again later, or use the service's pages",
    );
    for (const status of [199, 300, 404]) {
      const r = callSave(read, reply({ status, bytes: rows }), shape);
      expect(r.page, String(status)).toBeUndefined();
      expect(r.header, String(status)).toMatch(new RegExp(`→ ${status}`));
    }
    const write = callSave(req({ body: "{}" }), reply({ bytes: rows }), shape);
    expect(write.page).toBeUndefined();
    expect(write.header).toMatch(/^POST /);
    // An answer without a body or a status, or of another kind, is a network error, never saved.
    for (const failed of [
      reply({ bytes: undefined }),
      reply({ bytes: rows, status: undefined }),
      reply({ bytes: rows, kind: "error" }),
    ]) {
      expect(agentError(() => callSave(read, failed, shape))).toBe(
        "the request to pets.example failed (network error): try again later, or use the " +
          "service's pages",
      );
    }
  });

  test("a reply whose derived value cannot be left out is not saved", () => {
    expect(
      agentError(() =>
        callSave(read, reply({ bytes: rows }), { saveAs: "pets.json", omit: ["csrf"] }),
      ),
    ).toMatch(/^the reply of this operation holds a value Vimma sends for you/);
  });

  test("a reply save_as cannot write is the agent's error", () => {
    expect(
      agentError(() =>
        callSave(read, reply({ bytes: rows, contentType: "text/html" }), { saveAs: "pets.json" }),
      ),
    ).toBe("save_as needs a JSON reply, and this one is text/html: call without save_as");
  });
});

describe("the saved line (agent-export behaviour 17)", () => {
  const line = (rows: number) =>
    savedLine({ name: "pets.csv", rows, lines: 0, bytes: 10, dir: "~/Downloads", columns: null });

  test("one row is a row; any other count is rows, with thousands separated", () => {
    expect(line(1)).toMatch(/^saved 1 row to /);
    expect(line(2)).toMatch(/^saved 2 rows to /);
    expect(line(1_234_567)).toMatch(/^saved 1,234,567 rows to /);
  });
});
