// The filter's tests that judge a value by its name and its form, and the media types a recording
// keeps (docs/specs/recorded-apis.md behaviours 56 and 57, decisions 38 and 39).
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  ConstantsTracker,
  OriginValues,
  keptMediaType,
  nameRefused,
  formRefused,
  keptFor,
} from "../src/api/recorded-constants.ts";
import { searchName } from "../src/api/api-words.ts";

describe("test 3: a credential or a person by name", () => {
  test.each([
    "authToken",
    "Authorization",
    "bearer",
    "api_token",
    "jwt",
    "apiKey",
    "client_secret",
    "credentials",
    "sessionId",
    "sid",
    "cookieConsent",
    "csrf",
    "x-xsrf-header",
    "nonce",
    "sig",
    "signature",
    "hmac",
    "otp",
    "ticket",
    "password",
    "email",
    "e-mail",
    "phone",
    "login",
    "username",
    "user",
    "customerNo",
    "member",
    "accountId",
    "profile",
    "visitor",
    "deviceId",
    "fingerprint",
    "ip",
    "address",
    "street",
    "zip",
    "postal",
    "lat",
    "lon",
    "birth",
    "ssn",
    "iban",
    "human",
    "bot",
    "captcha",
    "challenge",
    "sensor",
    "_method",
    "X-HTTP-Method-Override",
    "x-method-override",
    // The words of the basket, the guest and the client.
    "cartId",
    "cart_id",
    "basket",
    "guestToken",
    "x-client-app",
    "anonymousId",
    // Matched anywhere: five letters or more, and `user`.
    "customerid",
    "deviceid",
    "basketid",
    "guestref",
    "clientid",
    "userid",
    "enduser",
    // The file reader's rule finds a credential's word anywhere.
    "apikey",
    "sessionid",
    "keyword",
    "author",
    // A code that is a sign-in's, worth money or an address's.
    "code",
    "authCode",
    "otpCode",
    "otp_code",
    "verificationCode",
    "verificationcode",
    "verify_code",
    "confirmCode",
    "2faCode",
    "mfa_code",
    "twoFactorCode",
    "accessCode",
    "securityCode",
    "resetCode",
    "recoveryCode",
    "activationCode",
    "inviteCode",
    "smsCode",
    "voucherCode",
    "giftCode",
    "couponCode",
    "promoCode",
    "redeemCode",
    "postCode",
    "postcode",
    "postalCode",
    "Code",
    "pinCode",
    "discountCode",
    "referralCode",
    "backupCode",
    "oneTimeCode",
    "redemptionCode",
    "zipcode",
    "code_verifier",
    "code_challenge",
    "device_code",
    "user_code",
  ])("%s is refused", (name) => {
    expect(nameRefused(name)).toBe(true);
  });

  test.each([
    "storeId",
    "storeCode",
    "countryCode",
    "langCode",
    "companyId",
    "source",
    "referer",
    "locale",
    "version",
    "X-Shop-Build",
    "X-Requested-With",
    "assortment",
    // Shorter words as words only.
    "latest",
    "cartid",
    "shippingCode",
    "cartridge",
    "shipping",
    "q",
    "charset",
  ])("%s passes", (name) => {
    expect(nameRefused(name)).toBe(false);
  });
});

describe("test 4: a credential by form", () => {
  test.each([
    ["1", "companyId"],
    ["webshop", "source"],
    ["K204", "storeId"],
    ["418220731", "storeId"],
    ["25104", "X-Shop-Build"],
    ["3.12.0", "version"],
    ["XMLHttpRequest", "X-Requested-With"],
    ["fi-FI", "locale"],
    ["*", ""],
    ["mindshift.search+json", ""],
    ["x".repeat(32), "x"],
    ["0123456789ab", "storeId"],
    ["abc123", "x"],
  ])("%s under %s passes", (value, name) => {
    expect(formRefused(value, name)).toBe(false);
  });

  test.each([
    ["", "x"],
    ["x".repeat(33), "x"],
    ["two words", "x"],
    ["tab\tbed", "x"],
    ["näkki", "x"],
    ["a@b.fi", "x"],
    ["8c2fa1d0-3b4a-4c5d-9e6f-001122334455", "x"],
    // A UUID inside a short value cannot be; one without its dashes is a hex run.
    ["8c2fa1d03b4a4c5d", "x"],
    ["0123456789abcdef", "x"],
    ["abcdefgh.ijklmnop.qrstuvwx", "x"],
    ["aB3dE6gH9jK2mN5pQ8sT", "x"],
    ["1234", "x"],
    ["1234", "cid"],
    ["00100", "zipcode"],
    ["0123456789012x", "storeId"],
  ])("%s under %s is refused", (value, name) => {
    expect(formRefused(value, name)).toBe(true);
  });

  test("the edges: 15 hex and 19 base64 pass, 16 and 20 do not", () => {
    expect(formRefused("abcdefabcdefabc", "x")).toBe(false);
    expect(formRefused("abcdefabcdefabcd", "x")).toBe(true);
    expect(formRefused("aB3xxxxxxxxxxxxxxxx", "x")).toBe(false);
    expect(formRefused("aB3xxxxxxxxxxxxxxxxx", "x")).toBe(true);
    // Three parts of 7 are no JWT.
    expect(formRefused("abcdefg.hijklmn.opqrstu", "x")).toBe(false);
    expect(formRefused("abcdefgh.ijklmnop.qrstuvw", "x")).toBe(false);
    expect(formRefused("abcdefgh.ijklmnop.qrstuvwx", "x")).toBe(true);
  });
});

describe("test 2: a credential by origin", () => {
  test("a value of 8 or more that equals, holds or sits inside one is refused", () => {
    const origin = new OriginValues();
    origin.add("s3cr3t-session-value");
    origin.add("short");
    expect(origin.taints("s3cr3t-session-value")).toBe(true);
    expect(origin.taints("s3cr3t-session")).toBe(true);
    expect(origin.taints("x;s3cr3t-session-value;y")).toBe(true);
    // A part under 8 characters is not compared.
    expect(origin.taints("short")).toBe(false);
    expect(origin.taints("s3cr3t")).toBe(false);
    expect(origin.taints("application/json")).toBe(false);
  });

  test("past its bound every value of 8 or more is refused, a shorter one is not", () => {
    const origin = new OriginValues({ max: 2 });
    origin.add("aaaaaaaa1");
    origin.add("aaaaaaaa2");
    expect(origin.taints("application/json")).toBe(false);
    origin.add("aaaaaaaa3");
    expect(origin.taints("application/json")).toBe(true);
    expect(origin.taints("1")).toBe(false);
  });
});

describe("behaviour 56: a kept media type", () => {
  test.each([
    ["application/x.shop.search+json;version=2", "application/x.shop.search+json;version=2"],
    ["application/x.shop.search+json; version=2", "application/x.shop.search+json;version=2"],
    ["application/json, text/plain, */*", "application/json,text/plain,*/*"],
    ["application/json;q=0.9 ;charset=utf-8", "application/json;q=0.9;charset=utf-8"],
    ["text/*;q=0.5", "text/*;q=0.5"],
  ])("Accept %s is kept as %s", (value, kept) => {
    expect(keptMediaType(value, { list: true })).toBe(kept);
  });

  test.each([
    "*/*",
    "",
    "application",
    "application/",
    "/json",
    "application/json,",
    ",application/json",
    " application/json",
    "application/json ",
    "application/json\t;q=1",
    'application/json;profile="x"',
    "application/json;version",
    "application/json;=2",
    "application/json;a=1;;b=2",
    "app lication/json",
    "application/json;token=abcdefabcdefabcdef",
    "application/json;session=1",
    "application/json;v=aB3dE6gH9jK2mN5pQ8sT",
    "application/vnd.github.squirrel-girl-preview-plus+json",
    "a/b,a/b,a/b,a/b,a/b,a/b,a/b,a/b,a/b",
    "application/json;x=" + "a".repeat(120),
    "application/json;v=1234",
    // The review's findings: a long random value of letters is no format's name.
    "application/json;v=QxZbTrKpLmNwYhGfDsAeRtYuIoPlKjHg",
    "application/json;v=qxzbtrkplmnwyhgfdsaertyuioplkjhg",
    "application/x.qxzbtrkplmnwyhgfdsaer+json",
    "application/json;v=qxzbtrkplmnwyhgfd",
    "application/json;v=aBcDeF",
    // A parameter's value is no part of the site, whatever its name: three digits at most.
    "application/json;build=123456789012",
  ])("Accept %j is not kept", (value) => {
    expect(keptMediaType(value, { list: true })).toBe(null);
  });

  test("a Content-Type is one media range", () => {
    expect(keptMediaType("application/json;charset=UTF-8", { list: false })).toBe(
      "application/json;charset=UTF-8",
    );
    expect(keptMediaType("application/json,text/plain", { list: false })).toBe(null);
  });

  test("eight ranges are kept, at most 128 characters", () => {
    const eight = Array(8).fill("a/b").join(",");
    expect(keptMediaType(eight, { list: true })).toBe(eight);
    const long = `application/json;${"x".repeat(20)}=${"y".repeat(16)};${"z".repeat(20)}=1;w=2;v=3`;
    expect(long.length).toBeLessThanOrEqual(128);
    expect(keptMediaType(long, { list: true })).toBe(long);
    expect(keptMediaType(`${long};${"w".repeat(30)}=${"v".repeat(12)}`, { list: true })).toBe(null);
  });

  test("whatever a script sets, what is kept is tokens joined by , ; = and /", async () => {
    await fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (value) => {
        const kept = keptMediaType(value, { list: true });
        if (kept === null) return;
        expect(kept.length).toBeLessThanOrEqual(128);
        expect(kept).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z/;=,]+$/);
        expect(kept).not.toMatch(/[@\s"]/);
      }),
    );
  });
});

// Behaviours 57 and 58, decision 39: the values a recording keeps beside shapes, through all
// four tests, counted per host across operations, and capped.
describe("ConstantsTracker (behaviours 57 and 58)", () => {
  type Req = {
    host?: string;
    headers?: [string, string][];
    params?: [string, unknown, "query" | "json"][];
  };
  const track = (reqs: Req[], origin = new OriginValues()) => {
    const t = new ConstantsTracker({ origin });
    for (const r of reqs) {
      t.request({
        host: r.host ?? "shop.example",
        headers: r.headers ?? [],
        params: r.params ?? [],
      });
    }
    return t.kept();
  };
  const times = (n: number, r: Req) => Array.from({ length: n }, () => r);

  test("test 1: a value constant in three requests is kept, in two it is not", () => {
    const r: Req = { headers: [["X-Shop-Build", "25104"]], params: [["storeId", "K204", "query"]] };
    expect(track(times(2, r))).toEqual({ headers: [], defaults: [], more: 0 });
    expect(track(times(3, r))).toEqual({
      headers: [["X-Shop-Build", "25104"]],
      defaults: [["storeId", "K204"]],
      more: 0,
    });
  });

  test("a fourth request with another value drops it, and two values in one request too", () => {
    const r: Req = { params: [["storeId", "K204", "query"]] };
    expect(track([...times(3, r), { params: [["storeId", "K205", "query"]] }]).defaults).toEqual(
      [],
    );
    expect(
      track([
        ...times(3, r),
        {
          params: [
            ["storeId", "K204", "query"],
            ["storeId", "K205", "query"],
          ],
        },
      ]).defaults,
    ).toEqual([]);
  });

  test("requests are counted across the operations of a host; another host must agree", () => {
    const one = (host: string, v: string): Req => ({ host, params: [["companyId", v, "query"]] });
    expect(
      track([one("shop.example", "1"), one("shop.example", "1"), one("shop.example", "1")])
        .defaults,
    ).toEqual([["companyId", "1"]]);
    expect(
      track([...times(3, one("shop.example", "1")), one("api.shop.example", "2")]).defaults,
    ).toEqual([]);
    expect(
      track([...times(3, one("shop.example", "1")), one("api.shop.example", "1")]).defaults,
    ).toEqual([["companyId", "1"]]);
    // Two requests on each of two hosts is no constant: test 1 asks for three on one host.
    expect(
      track([...times(2, one("shop.example", "1")), ...times(2, one("api.shop.example", "1"))])
        .defaults,
    ).toEqual([]);
  });

  test("a header's name is compared without regard to case, a parameter's as written", () => {
    expect(
      track([
        { headers: [["X-Build", "7"]] },
        { headers: [["x-build", "7"]] },
        { headers: [["X-BUILD", "7"]] },
      ]).headers,
    ).toEqual([["X-Build", "7"]]);
    expect(
      track([
        { params: [["storeId", "K204", "query"]] },
        { params: [["storeid", "K204", "query"]] },
        { params: [["storeId", "K204", "query"]] },
      ]).defaults,
    ).toEqual([]);
  });

  test("JSON types: a number and a boolean are kept as such, two types or a float are not", () => {
    const json = (v: unknown): Req => ({ params: [["companyId", v, "json"]] });
    expect(track(times(3, json(1))).defaults).toEqual([["companyId", 1]]);
    expect(track(times(3, json(true))).defaults).toEqual([["companyId", true]]);
    expect(track([...times(3, json(1)), json("1")]).defaults).toEqual([]);
    expect(track(times(3, json(1.5))).defaults).toEqual([]);
    for (const v of [null, [1], { a: 1 }]) expect(track(times(3, json(v))).defaults).toEqual([]);
    // A query's text is compared with a body's number as its decimal text; the body gives the type.
    expect(
      track([...times(2, json(1)), { params: [["companyId", "1", "query"]] }]).defaults,
    ).toEqual([["companyId", 1]]);
    expect(track(times(3, { params: [["source", "webshop", "query"]] })).defaults).toEqual([
      ["source", "webshop"],
    ]);
  });

  test("tests 2 to 4 refuse by origin, name and form", () => {
    const origin = new OriginValues();
    origin.add("kq8wnxzpltr");
    expect(track(times(3, { params: [["ref", "kq8wnxzpltr", "query"]] }), origin).defaults).toEqual(
      [],
    );
    for (const [name, value] of [
      ["cartId", "abcdefghij"],
      ["userid", "abcdefghij"],
      ["sessionId", "abc"],
      ["authCode", "abc"],
      ["cid", "12345678"],
      ["zipcode", "00100"],
      ["guid", "8c2fa1d0-3b4a-4c5d-9e6f-001122334455"],
      ["email", "a@b.fi"],
    ] as [string, string][]) {
      expect(track(times(3, { params: [[name, value, "query"]] })).defaults, name).toEqual([]);
    }
    for (const [name, value] of [
      ["storeId", "418220731"],
      ["storeCode", "K204"],
      ["referer", "whisperer"],
      ["countryCode", "FI"],
    ] as [string, string][]) {
      expect(track(times(3, { params: [[name, value, "query"]] })).defaults, name).toEqual([
        [name, value],
      ]);
    }
    // A header the browser sets or that routes the request is never a kept header.
    expect(track(times(3, { headers: [["X-HTTP-Method-Override", "GET"]] })).headers).toEqual([]);
    expect(track(times(3, { headers: [["X-Forwarded-Host", "shop"]] })).headers).toEqual([]);
  });

  test("the caps keep the values most requests carried, the first by name among equals", () => {
    const reqs: Req[] = [];
    for (let i = 0; i < 20; i++) {
      const n = i < 4 ? 5 : 3;
      for (let k = 0; k < n; k++)
        reqs.push({ params: [[`p${String.fromCharCode(97 + i)}`, "x", "query"]] });
    }
    for (let i = 0; i < 10; i++) {
      for (let k = 0; k < 3; k++)
        reqs.push({ headers: [[`X-H${String.fromCharCode(97 + i)}`, "y"]] });
    }
    const kept = track(reqs);
    expect(kept.defaults.map(([n]) => n)).toEqual([
      "pa",
      "pb",
      "pc",
      "pd",
      ...Array.from({ length: 12 }, (_, i) => `p${String.fromCharCode(101 + i)}`),
    ]);
    expect(kept.headers.map(([n]) => n)).toEqual(
      Array.from({ length: 8 }, (_, i) => `X-H${String.fromCharCode(97 + i)}`),
    );
    expect(kept.more).toBe(4 + 2);
  });

  test("past 64 header and 256 parameter names a host, a name is not followed", () => {
    const reqs: Req[] = [];
    for (let k = 0; k < 3; k++) {
      reqs.push({
        params: Array.from(
          { length: 257 },
          (_, i) => [`n${i}`, "x", "query"] as [string, unknown, "query"],
        ),
        headers: Array.from({ length: 65 }, (_, i) => [`X-N${i}`, "y"] as [string, string]),
      });
    }
    const kept = track(reqs);
    expect(kept.defaults.some(([n]) => n === "n256")).toBe(false);
    expect(kept.headers.some(([n]) => n === "X-N64")).toBe(false);
  });

  test("no credential form planted in any position is ever returned (property)", async () => {
    const forms = fc.oneof(
      fc.uuid(),
      fc.stringMatching(/^[0-9a-f]{16,24}$/),
      fc.stringMatching(/^[A-Za-z0-9_-]{8,10}\.[A-Za-z0-9_-]{8,10}\.[A-Za-z0-9_-]{8,10}$/),
      fc.stringMatching(/^[A-Z][a-z][0-9][A-Za-z0-9]{17,25}$/),
      fc.emailAddress(),
      fc.stringMatching(/^[1-9][0-9]{3,11}$/),
    );
    await fc.assert(
      fc.property(
        forms,
        fc.constantFrom("ref", "x", "data", "q"),
        fc.boolean(),
        (value, name, inHeader) => {
          const origin = new OriginValues();
          const r: Req = inHeader
            ? { headers: [[`X-${name}`, value]] }
            : { params: [[name, value, "json"]] };
          const kept = track(times(3, r), origin);
          expect(JSON.stringify(kept)).not.toContain(value);
        },
      ),
    );
    // A cookie's value, planted anywhere.
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z]{8,16}$/), (cookie) => {
        const origin = new OriginValues();
        origin.add(cookie);
        const kept = track(
          times(3, { headers: [["X-Ref", cookie]], params: [["ref", cookie, "query"]] }),
          origin,
        );
        expect(JSON.stringify(kept)).not.toContain(cookie);
      }),
    );
  });
});

describe("ConstantsTracker: the review's findings", () => {
  const track = (
    reqs: {
      host?: string;
      headers?: [string, string][];
      params?: [string, unknown, "query" | "json"][];
      counts?: boolean;
    }[],
  ) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (const r of reqs) {
      t.request({
        host: r.host ?? "shop.example",
        headers: r.headers ?? [],
        params: r.params ?? [],
        counts: r.counts,
      });
    }
    return t.kept();
  };

  test("a header's name fails test 3 in any casing it was sent in", () => {
    expect(
      track([
        { headers: [["x-cartid", "abc"]] },
        { headers: [["X-CartId", "abc"]] },
        { headers: [["X-CartId", "abc"]] },
      ]).headers,
    ).toEqual([]);
  });

  test("one request's query text and body value of one name are one value", () => {
    const both = {
      params: [
        ["storeId", "K204", "query"],
        ["storeId", "K204", "json"],
      ] as [string, unknown, "query" | "json"][],
    };
    expect(track([both, both, both]).defaults).toEqual([["storeId", "K204"]]);
  });

  test("two values of a header in one request are no constant", () => {
    const two = {
      headers: [
        ["X-Build", "7"],
        ["X-Build", "8"],
      ] as [string, string][],
    };
    expect(track([two, two, two]).headers).toEqual([]);
  });

  test("a request that does not count still refuses another value, and adds no count", () => {
    const k = { params: [["storeId", "K204", "query"]] as [string, unknown, "query" | "json"][] };
    expect(track([k, k, { ...k, counts: false }]).defaults).toEqual([]);
    expect(
      track([k, k, k, { params: [["storeId", "K205", "query"]], counts: false }]).defaults,
    ).toEqual([]);
  });

  test("names under the bounds are kept; one unfollowed on one host is refused on all", () => {
    const reqs = [];
    const fill = Array.from(
      { length: 256 },
      (_, i) => [`n${i}`, "x", "query"] as [string, unknown, "query"],
    );
    for (let k = 0; k < 3; k++) reqs.push({ host: "a.shop.example", params: [...fill] });
    for (let k = 0; k < 3; k++)
      reqs.push({
        host: "a.shop.example",
        params: [["late", "x", "query"]] as [string, unknown, "query"][],
      });
    for (let k = 0; k < 3; k++)
      reqs.push({
        host: "b.shop.example",
        params: [["late", "x", "query"]] as [string, unknown, "query"][],
      });
    const kept = track(reqs);
    expect(kept.defaults.some(([n]) => n === "late")).toBe(false);
    expect(kept.defaults).toHaveLength(16);
  });

  test("a name the service file's reader would refuse is never kept", () => {
    for (const name of [
      "page.size",
      "9lives",
      "~x",
      "a[b]c",
      "filter[a][b][c][d]",
      "-x",
      "@type",
      "näkki",
    ]) {
      expect(
        track(
          [1, 2, 3].map(() => ({ params: [[name, "x", "json"]] as [string, unknown, "json"][] })),
        ).defaults,
        name,
      ).toEqual([]);
    }
    expect(
      track(
        [1, 2, 3].map(() => ({
          params: [["filter[brand]", "x", "query"]] as [string, unknown, "query"][],
        })),
      ).defaults,
    ).toEqual([["filter[brand]", "x"]]);
    // A header's name that a reader orders first (an integer) would not read back in order.
    expect(
      track([1, 2, 3].map(() => ({ headers: [["123", "v"]] as [string, string][] }))).headers,
    ).toEqual([]);
  });

  test("past the bound on names across hosts, nothing is kept", () => {
    const reqs = [];
    for (let h = 0; h < 10; h++) {
      for (let k = 0; k < 3; k++) {
        reqs.push({
          host: `h${h}.shop.example`,
          params: Array.from(
            { length: 200 },
            (_, i) => [`p${i}`, "x", "query"] as [string, unknown, "query"],
          ),
        });
      }
    }
    expect(track(reqs)).toEqual({ headers: [], defaults: [], more: 0 });
  });
});

// Behaviour 57's rule for a search's words (decision 51): the same word searched three times is
// not a value the site sends every time, so it is never kept as a default that a call would send
// when the agent leaves the parameter out.
describe("a search's words are never kept (behaviour 57, decision 51)", () => {
  const track = (params: [string, unknown, "query" | "json"][], n = 3) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (let i = 0; i < n; i++) t.request({ host: "shop.example", headers: [], params });
    return t.kept();
  };

  test("q oat searched three times is not kept; storeId K204 sent with it still is", () => {
    expect(
      track([
        ["q", "oat", "query"],
        ["storeId", "K204", "query"],
      ]),
    ).toEqual({ headers: [], defaults: [["storeId", "K204"]], more: 0 });
  });

  test.each([
    "q",
    "Q",
    "s",
    "k",
    "kw",
    "query",
    "Query",
    "QUERY",
    "queries",
    "search",
    "searchTerm",
    "search_term",
    "searchterm",
    "SearchText",
    "searchQuery",
    "freeTextSearch",
    "queryString",
    "querystring",
    "term",
    "terms",
    "keyword",
    "keywords",
    "Keywords",
    "text",
    "phrase",
    "find",
    "lookup",
    "suggest",
    "autocomplete",
    "filter[q]",
    "filter[search]",
    "q[name_cont]",
    "__q",
    "$search",
    // The review's names of real sites' searches (eBay, Endeca, Baidu and short forms).
    "_nkw",
    "Ntt",
    "wd",
    "kwd",
    "kws",
    "qs",
    "qry",
    "plain_text",
  ])("%s is a search's words, in a query and in a JSON body", (name) => {
    expect(searchName(name)).toBe(true);
    expect(track([[name, "oat", "query"]]).defaults).toEqual([]);
    expect(track([[name, "oat", "json"]]).defaults).toEqual([]);
  });

  test.each([
    "storeId",
    "companyId",
    "source",
    "sort",
    "lang",
    "context",
    "contextId",
    "filter[brand]",
    "status",
    "sku",
    "qty",
    "kind",
    // A name that ends in a word that qualifies a search names a setting of it, not its words.
    "searchType",
    "search_type",
    "searchtype",
    "searchMode",
    "searchable",
    "searchField",
    "textFormat",
    "text_format",
    "termId",
    "queryId",
    "queryHash",
    "searchVersion",
    // A digit inside a token makes it another word, not a short name of a search.
    "k8s",
    "s3Bucket",
    "s3",
    "v2s",
  ])("%s is no search's words, and is kept", (name) => {
    expect(searchName(name)).toBe(false);
    expect(track([[name, "web", "query"]]).defaults).toEqual([[name, "web"]]);
  });

  test.each(["pageSize", "page[size]", "searchLimit"])(
    "%s is no search's words; a paging name, it is not kept either (decision 68)",
    (name) => {
      expect(searchName(name)).toBe(false);
      expect(track([[name, "web", "query"]]).defaults).toEqual([]);
    },
  );

  test("the words are not counted among the values past the caps", () => {
    const params: [string, unknown, "query"][] = Array.from({ length: 16 }, (_, i) => [
      `p${String.fromCharCode(97 + i)}`,
      "x",
      "query",
    ]);
    expect(track([...params, ["q", "oat", "query"]]).more).toBe(0);
  });
});

// Behaviour 57's test 1 for a name of the site's edition, and values kept per operation
// (decision 61): a search the page sends once, on a filter's click, with `assortment=FI`,
// `locale=fi_FI` and `version=2.1.0`, while another operation sends `locale=fi-FI`.
describe("an edition's values and values kept per operation (behaviour 57, decision 61)", () => {
  type Req = { op: string; params: [string, unknown, "query" | "json"][]; counts?: boolean };
  const track = (reqs: Req[], idOf?: Map<string, string>) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (const r of reqs) {
      t.request({
        host: "shop.example",
        op: r.op,
        headers: [],
        params: r.params,
        ...(r.counts === false ? { counts: false } : {}),
      });
    }
    return t.kept(idOf);
  };
  const search: Req = {
    op: "search",
    params: [
      ["q", "kahvi", "query"],
      ["assortment", "FI", "query"],
      ["locale", "fi_FI", "query"],
      ["version", "2.1.0", "query"],
      ["fetchsize", "48", "query"],
      ["offset", "0", "query"],
      ["storeId", "K204", "query"],
    ],
  };
  const disclaimer: Req = { op: "disclaimer", params: [["locale", "fi-FI", "query"]] };

  test("a name of the site's edition needs one request; a filter, a page or a store three", () => {
    expect(track([search])).toEqual({
      headers: [],
      // One request each, so by name.
      defaults: [
        ["assortment", "FI"],
        ["locale", "fi_FI"],
        ["version", "2.1.0"],
      ],
      more: 0,
    });
  });

  test("a name two operations send with two values is kept with each operation", () => {
    const kept = track([disclaimer, disclaimer, disclaimer, disclaimer, search]);
    expect(kept.defaults).toEqual([
      ["assortment", "FI"],
      ["version", "2.1.0"],
    ]);
    expect(kept.scoped).toEqual([
      ["locale", "fi-FI", ["disclaimer"]],
      ["locale", "fi_FI", ["search"]],
    ]);
    // An operation's id is the description's, which names the observations merged into it.
    const ids = new Map([
      ["search", "get-q-api-search"],
      ["disclaimer", "get-n-disclaimer-text-basic"],
    ]);
    expect(track([disclaimer, disclaimer, disclaimer, search], ids).scoped).toEqual([
      ["locale", "fi-FI", ["get-n-disclaimer-text-basic"]],
      ["locale", "fi_FI", ["get-q-api-search"]],
    ]);
  });

  test("an operation that sent two values of a name keeps none for it", () => {
    const other: Req = { op: "search", params: [["locale", "sv_FI", "query"]] };
    const kept = track([disclaimer, disclaimer, disclaimer, search, other]);
    expect(kept.scoped).toEqual([["locale", "fi-FI", ["disclaimer"]]]);
  });

  test("a value of another name than an edition's, sent by one operation fewer than 3 times, is not kept", () => {
    // Not a paging name, which is never kept (decision 68).
    const a: Req = { op: "a", params: [["region", "0", "query"]] };
    const b: Req = { op: "b", params: [["region", "24", "query"]] };
    expect(track([a, a, b, b, b])).toEqual({
      headers: [],
      defaults: [],
      scoped: [["region", "24", ["b"]]],
      carried: [["region", ["a", "b"]]],
      more: 0,
    });
  });

  test("a request that left no shape and sent another value refuses the name for every operation", () => {
    const none: Req = { op: "page", params: [["locale", "en_GB", "query"]], counts: false };
    const kept = track([disclaimer, disclaimer, disclaimer, search, none]);
    expect(kept.scoped ?? []).toEqual([]);
    expect(kept.defaults.map(([n]) => n)).not.toContain("locale");
  });

  test("an operation that sent the name but kept no value for it disagrees with the others", () => {
    const a: Req = { op: "a", params: [["storeId", "111", "query"]] };
    const c: Req = { op: "c", params: [["storeId", "222", "query"]] };
    const kept = track([a, a, a, c]);
    expect(kept.scoped).toEqual([["storeId", "111", ["a"]]]);
    expect(kept.carried).toEqual([["storeId", ["a", "c"]]]);
    expect(keptFor(kept, ["a", "c"]).defaults).toEqual([]);
    expect(keptFor(kept, ["a"]).defaults).toEqual([["storeId", "111"]]);
    const en: Req = { op: "c", params: [["lang", "en", "query"]] };
    const sv: Req = { op: "c", params: [["lang", "sv", "query"]] };
    const fi: Req = { op: "a", params: [["lang", "fi", "query"]] };
    expect(keptFor(track([fi, en, sv]), ["a", "c"]).defaults).toEqual([]);
  });

  test("the cap keeps or drops every value of one name together", () => {
    const many: Req[] = Array.from({ length: 16 }, (_, i) => ({
      op: "x",
      params: [[`n${i}`, "v", "query"]] as [string, unknown, "query"][],
    }));
    const reqs = [...many.flatMap((r) => [r, r, r, r, r, r]), ...Array(10).fill(fiA()), fiB()];
    function fiA(): Req {
      return { op: "a", params: [["lang", "fi", "query"]] };
    }
    function fiB(): Req {
      return { op: "b", params: [["lang", "en", "query"]] };
    }
    const kept = track(reqs);
    expect(kept.scoped ?? []).toEqual([]);
    expect(keptFor(kept, ["a", "b"]).defaults.some(([n]) => n === "lang")).toBe(false);
  });

  test("a search's words and the four tests hold for a value kept with an operation", () => {
    const a: Req = {
      op: "a",
      params: [
        ["q", "oat", "query"],
        ["customerRef", "x1", "query"],
        ["locale", "abcdef0123456789", "query"],
      ],
    };
    const b: Req = {
      op: "b",
      params: [
        ["q", "rye", "query"],
        ["customerRef", "x2", "query"],
        ["locale", "fi", "query"],
      ],
    };
    const kept = track([a, a, a, b, b, b]);
    expect(kept.scoped).toEqual([["locale", "fi", ["b"]]]);
  });
});

// Decision 68: a value no read sent, and a paging name, are not values the site sends every
// time. A write's body is what the agent fills (`quantity 1` of three basket adds), and a page
// number or offset, once kept, would page every later call the agent leaves it out of.
describe("a write's body and paging names are never kept (behaviour 57, decision 68)", () => {
  type Req = { op: string; params: [string, unknown, "query" | "json"][]; counts?: boolean };
  const track = (reqs: Req[], writes: string[] = [], idOf?: Map<string, string>) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (const r of reqs) {
      t.request({
        host: "shop.example",
        op: r.op,
        headers: [],
        params: r.params,
        ...(r.counts === false ? { counts: false } : {}),
      });
    }
    return t.kept(idOf, new Set(writes));
  };
  const add = (product: number): Req => ({
    op: "basket",
    params: [
      ["product", product, "json"],
      ["quantity", 1, "json"],
      ["storeId", "N106", "json"],
    ],
  });
  const search = (words: string): Req => ({
    op: "search",
    params: [
      ["query", words, "json"],
      ["storeId", "N106", "json"],
    ],
  });

  test("quantity 1 of three basket adds is not kept; the store's id the searches sent is", () => {
    const kept = track(
      [add(1), add(2), add(3), search("oat"), search("rye"), search("tea")],
      ["basket"],
    );
    expect(kept).toEqual({ headers: [], defaults: [["storeId", "N106"]], more: 0 });
  });

  test("a value only writes' bodies sent is not kept, however many there were", () => {
    expect(track([add(1), add(2), add(3), add(4)], ["basket"])).toEqual({
      headers: [],
      defaults: [],
      more: 0,
    });
  });

  test("a write's body still counts towards a read's value, and still refuses another one", () => {
    const read: Req = { op: "search", params: [["storeId", "N106", "query"]] };
    // Two reads and one write: three requests carried N106, and a read was among them.
    expect(track([read, read, add(1)], ["basket"]).defaults).toEqual([["storeId", "N106"]]);
    const other: Req = {
      op: "basket",
      params: [["storeId", "N200", "json"]],
    };
    expect(track([read, read, read, other], ["basket"]).defaults).toEqual([]);
  });

  test("a write's query is not its body: a value it sent there is kept as before", () => {
    const post: Req = { op: "basket", params: [["storeId", "N106", "query"]] };
    expect(track([post, post, post], ["basket"]).defaults).toEqual([["storeId", "N106"]]);
  });

  test("a name a write's request sent in its query and its body is the query's", () => {
    const both: Req = {
      op: "basket",
      params: [
        ["storeId", "N106", "query"],
        ["storeId", "N106", "json"],
      ],
    };
    expect(track([both, both, both], ["basket"]).defaults).toEqual([["storeId", "N106"]]);
    expect(track([both], ["basket"]).scoped ?? []).toEqual([]);
  });

  test("an operation that is no write keeps its body's values", () => {
    expect(track([add(1), add(2), add(3)]).defaults).toEqual([
      ["quantity", 1],
      ["storeId", "N106"],
    ]);
  });

  test("a value kept with an operation is never a write's alone; a write that agrees keeps it", () => {
    const lang = (op: string, value: string): Req => ({
      op,
      params: [["lang", value, "json"]],
    });
    const reqs = [lang("basket", "fi"), lang("search", "fi"), lang("other", "sv")];
    const kept = track(reqs, ["basket"]);
    expect(kept.scoped).toEqual([
      ["lang", "fi", ["basket", "search"]],
      ["lang", "sv", ["other"]],
    ]);
    expect(keptFor(kept, ["basket", "search"]).defaults).toEqual([["lang", "fi"]]);
    const alone = track([lang("basket", "fi"), lang("other", "sv")], ["basket"]);
    expect(alone.scoped).toEqual([["lang", "sv", ["other"]]]);
    // The write sent the name with no kept value, so a keep with it writes none.
    expect(keptFor(alone, ["basket", "other"]).defaults).toEqual([]);
  });

  test.each([
    "offset",
    "page",
    "limit",
    "first",
    "skip",
    "pageSize",
    "page_size",
    "pageNumber",
    "perPage",
    "per_page",
    "page[size]",
    "page[number]",
    "resultOffset",
    "itemsLimit",
  ])("the paging name %s is never kept", (name) => {
    const r: Req = {
      op: "search",
      params: [
        [name, "24", "query"],
        ["storeId", "K204", "query"],
      ],
    };
    expect(track([r, r, r]).defaults).toEqual([["storeId", "K204"]]);
    // Nor kept with one operation, where another sends it otherwise.
    const o: Req = { op: "other", params: [[name, "48", "query"]] };
    expect(track([r, r, r, o, o, o]).scoped ?? []).toEqual([]);
  });

  test.each(["storeId", "locale", "version", "assortment", "pages", "skipper"])(
    "%s is no paging name",
    (name) => {
      const r: Req = { op: "search", params: [[name, "FI", "query"]] };
      expect(track([r, r, r]).defaults).toEqual([[name, "FI"]]);
    },
  );
});

describe("ConstantsTracker, each rule on its own", () => {
  type Req = Parameters<ConstantsTracker["request"]>[0];
  /** kept() after each of `reqs` was sent `times` times, on shop.example unless it says. */
  const track = (reqs: Partial<Req>[], times = 3, writes: string[] = []) => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    for (let i = 0; i < times; i++) {
      for (const r of reqs) t.request({ host: "shop.example", headers: [], params: [], ...r });
    }
    return t.kept(new Map(), new Set(writes));
  };
  const region = (op: string, ...values: [unknown, "query" | "json"][]): Partial<Req> => ({
    op,
    params: values.map(([v, from]) => ["region", v, from]),
  });

  test("an operation that sent two values of a name in one request keeps none", () => {
    const one = region("a", ["1", "query"]);
    expect(track([region("b", ["1", "query"], ["2", "json"]), one]).scoped).toEqual([
      ["region", "1", ["a"]],
    ]);
    expect(track([region("b", ["2", "query"], ["2", "json"]), one]).scoped).toEqual([
      ["region", "2", ["b"]],
      ["region", "1", ["a"]],
    ]);
    // A query's text and a body's number of one request are the number.
    expect(
      track([region("b", [2, "json"]), region("b", ["2", "query"], [2, "json"]), one]).scoped,
    ).toContainEqual(["region", 2, ["b"]]);
    expect(track([region("b", ["2", "json"]), region("b", [2, "json"]), one]).scoped).toEqual([
      ["region", "1", ["a"]],
    ]);
  });

  test("a value only a write sent in its body is kept with no operation; in its query it is", () => {
    const sent = (from: "query" | "json") => [
      region("w", ["1", from]),
      region("r", ["2", "query"]),
    ];
    expect(track(sent("query"), 3, ["w"]).scoped).toContainEqual(["region", "1", ["w"]]);
    expect(track(sent("json"), 3, ["w"]).scoped).toEqual([["region", "2", ["r"]]]);
    // A write's header is the same on every request, so it is kept.
    const header = { op: "w", headers: [["X-Shop", "fi"]] } as Partial<Req>;
    expect(track([header], 3, ["w"]).headers).toEqual([["X-Shop", "fi"]]);
  });

  test("a header refused in one spelling is refused in each, and one past a host's bound in all", () => {
    expect(
      track([
        {
          headers: [
            ["AppIp", "x1"],
            ["Appip", "x1"],
          ],
        },
      ]).headers,
    ).toEqual([]);
    const many = Array.from({ length: 64 }, (_, i): [string, string] => [`X-N${i}`, "v"]);
    const late = { host: "b.shop.example", headers: [["X-Late", "v"]] } as Partial<Req>;
    expect(track([{ headers: [...many, ["X-Late", "v"]] }, late]).headers).not.toContainEqual([
      "X-Late",
      "v",
    ]);
    expect(track([{ headers: [["1-Shop", "fi"]] }]).headers).toEqual([]);
    // A media type of three parts is none, whatever its parts.
    expect(keptMediaType("text/plain/x", { list: false })).toBeNull();
  });

  test("clear() forgets every name followed", () => {
    const t = new ConstantsTracker({ origin: new OriginValues() });
    const req = {
      host: "shop.example",
      op: "a",
      headers: [["X-Shop", "fi"]],
      params: [["region", "1", "query"]],
    } as Req;
    for (let i = 0; i < 3; i++) t.request(req);
    t.clear();
    t.request(req);
    expect(t.kept()).toEqual({ headers: [], defaults: [], more: 0 });
  });
});
