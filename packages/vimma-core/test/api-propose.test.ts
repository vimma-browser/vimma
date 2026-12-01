// An agent's proposal of a service (docs/specs/agent-apis.md, behaviours 22 to 25, decision 21):
// three values checked to a fixed shape before anything is asked, the question's values, the
// check that the description names base's origin, and the new file `apis/<name>.toml` of four
// lines, which reads back as the same read-only, proposed service and never replaces a file.
import { describe, expect, test } from "vitest";
import {
  ApiProposeError,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  addBase,
  checkProposal,
  derivedName,
  namesBase,
  proposalFile,
  proposalFileText,
  proposeWhat,
  signInOf,
} from "../src/api/api-propose.mjs";
import { parseServiceFile } from "../src/config/apis-file.mjs";
import { DEFAULT_MAX_CHARS } from "../src/api/api-reply.mjs";
import { buildIndex } from "../src/api/openapi-index.mjs";

const PET = {
  name: "petstore",
  spec: "https://petstore3.swagger.io/api/v3/openapi.json",
  base: "https://petstore3.swagger.io/api/v3",
};

/** The refusal's message of a proposal, or null when it is accepted. */
const refusal = (p: Record<string, unknown>, taken: string[] = []) => {
  try {
    checkProposal(p as { name: string; spec: string; base: string }, { taken });
    return null;
  } catch (e) {
    expect(e).toBeInstanceOf(ApiProposeError);
    return (e as Error).message;
  }
};

describe("checkProposal", () => {
  test("takes a name, an https spec and an https base, each in its one written form", () => {
    expect(checkProposal(PET, { taken: [] })).toEqual({
      ...PET,
      origin: "https://petstore3.swagger.io",
      specOrigin: "https://petstore3.swagger.io",
    });
  });

  test("a malformed or taken name is refused", () => {
    for (const name of ["", "Pet", "1pet", "pet_store", "p".repeat(33), "pet\nstore", 'a"b']) {
      expect(refusal({ ...PET, name })).toMatch(/^name must be 1 to 32 characters/);
    }
    expect(refusal(PET, ["github", "petstore"])).toBe(
      "Vimma already has a service named petstore: propose another name, or use that one " +
        "(vimma_api_find)",
    );
  });

  test("spec and base must pass behaviour 4: https, not local, no user, query or fragment", () => {
    const bad: [string, RegExp][] = [
      ["http://petstore3.swagger.io/api/v3", /must start with https:\/\//],
      ["https://localhost/api", /local address or name/],
      ["https://127.0.0.1/api", /local address or name/],
      ["https://10.0.0.8/api", /local address or name/],
      ["https://[::1]/api", /local address or name/],
      ["https://printer.local/api", /local address or name/],
      ["https://intranet/api", /local address or name/],
      ["https://0x7f.1/api", /as the URL parser reads it|local address/],
      ["https://user@petstore3.swagger.io/api", /without a user name/],
      ["https://petstore3.swagger.io/api?x=1", /without a query/],
      ["https://petstore3.swagger.io/api#x", /without a fragment/],
      ["https://petstore3.swagger.io/a%2e%2e/b", /nothing else/],
      ["https://petstore3.swagger.io/a b", /nothing else/],
      ['https://petstore3.swagger.io/a"b', /nothing else/],
      ["https://petstore3.swagger.io/a\nb", /nothing else/],
      ["https://petstore3.swagger.io/a\\b", /nothing else/],
    ];
    for (const [address, why] of bad) {
      expect(refusal({ ...PET, base: address }), `base ${address}`).toMatch(/^base /);
      expect(refusal({ ...PET, base: address }), `base ${address}`).toMatch(why);
      expect(refusal({ ...PET, spec: address }), `spec ${address}`).toMatch(/^spec /);
      expect(refusal({ ...PET, spec: address }), `spec ${address}`).toMatch(why);
    }
  });

  test("an address not in its one form is refused with that form, never rewritten", () => {
    expect(refusal({ ...PET, base: "https://PetStore3.swagger.io/api/v3/" })).toBe(
      "base must be written as https://petstore3.swagger.io/api/v3",
    );
    expect(refusal({ ...PET, spec: "https://petstore3.swagger.io:443/openapi.json" })).toBe(
      "spec must be written as https://petstore3.swagger.io/openapi.json",
    );
    // A description is a file: an origin alone is no description's address.
    expect(refusal({ ...PET, spec: "https://petstore3.swagger.io" })).toBe(
      "spec must be the description's own address, with a path",
    );
  });

  test("an address over 256 characters is refused, so the question stays readable", () => {
    const long = `https://petstore3.swagger.io/${"a".repeat(240)}`;
    expect(long.length).toBeGreaterThan(256);
    expect(refusal({ ...PET, base: long })).toBe("base must be at most 256 characters");
    expect(refusal({ ...PET, spec: `${long}.json` })).toBe("spec must be at most 256 characters");
  });

  test("rates: 3 proposals a minute and 10 on one connection", () => {
    expect(PROPOSE_RATE).toEqual({ max: 3, ms: 60_000 });
    expect(PROPOSALS_PER_CONNECTION).toBe(10);
  });
});

describe("the question", () => {
  test("shows the name, base whole and spec whole, and how long a try lasts", () => {
    const w = proposeWhat(checkProposal(PET, { taken: [] }));
    expect(w).toEqual({
      proposal: true,
      name: "petstore",
      spec: PET.spec,
      base: PET.base,
      host: "petstore3.swagger.io",
      lifetime: "connection",
      detail: `petstore → ${PET.base} · description ${PET.spec}`,
    });
    // Behaviour 55: a conversation of Vimma's own agent keeps its try for the conversation.
    expect(
      proposeWhat(checkProposal(PET, { taken: [] }), { lifetime: "conversation" }).lifetime,
    ).toBe("conversation");
  });
});

describe("namesBase (behaviour 24)", () => {
  const index = (servers: unknown) =>
    buildIndex({
      openapi: "3.0.3",
      info: { title: "x" },
      ...(servers === undefined ? {} : { servers }),
      paths: { "/pet": { get: { operationId: "listPets" } } },
    });
  const p = checkProposal(PET, { taken: [] });

  test("base's origin must be an absolute server's, or spec's when the description names none", () => {
    expect(namesBase(index([{ url: "https://petstore3.swagger.io/api/v3" }]), p)).toBe(true);
    expect(namesBase(index([{ url: "https://evil.example/api" }]), p)).toBe(false);
    expect(
      namesBase(
        index([{ url: "https://evil.example" }, { url: "https://petstore3.swagger.io/other" }]),
        p,
      ),
    ).toBe(true);
    // http is another origin.
    expect(namesBase(index([{ url: "http://petstore3.swagger.io/api/v3" }]), p)).toBe(false);
    // None, or a relative one: the description's own origin.
    expect(namesBase(index(undefined), p)).toBe(true);
    expect(namesBase(index([{ url: "/api/v3" }]), p)).toBe(true);
    const elsewhere = checkProposal(
      { ...PET, spec: "https://raw.githubusercontent.com/x/openapi.json" },
      { taken: [] },
    );
    expect(namesBase(index(undefined), elsewhere)).toBe(false);
    expect(namesBase(index([{ url: "/api/v3" }]), elsewhere)).toBe(false);
  });
});

// Behaviour 33, decision 29 (Delivery 10): `:api add` takes only the description's address, and
// derives base and a name from it.
describe(":api add's base and name (behaviour 33)", () => {
  const SPEC = "https://petstore3.swagger.io/api/v3/openapi.json";
  const index = (servers: unknown) =>
    buildIndex({
      openapi: "3.0.3",
      info: { title: "x" },
      ...(servers === undefined ? {} : { servers }),
      paths: { "/pet": { get: { operationId: "listPets" } } },
    });

  test("base comes from the first public https server, or from the description's own origin", () => {
    const server = (url: string) => ({ url });
    expect(addBase(index([server("https://api.github.com")]), SPEC)).toEqual({
      base: "https://api.github.com",
    });
    // A server that fails behaviour 4 is passed over for the next.
    expect(
      addBase(
        index([
          server("http://plain.example/api"),
          server("https://localhost/api"),
          server("https://127.0.0.1/api"),
          server("https://pets.example/v2/"),
        ]),
        SPEC,
      ),
    ).toEqual({ base: "https://pets.example/v2" });
    // Only servers that fail: refused, never the description's own origin in their place.
    const none = addBase(index([server("https://10.0.0.1/api")]), SPEC);
    expect("error" in none && none.error).toMatch(/no server of the description passes/);
    // A relative one, or none: that path, or none, on the description's own origin.
    expect(addBase(index([server("/api/v3")]), SPEC)).toEqual({
      base: "https://petstore3.swagger.io/api/v3",
    });
    expect(addBase(index(undefined), SPEC)).toEqual({ base: "https://petstore3.swagger.io" });
    expect(addBase(index([]), SPEC)).toEqual({ base: "https://petstore3.swagger.io" });
    // A relative path that would leave the base's rules is refused with them.
    const odd = addBase(index([server("/api/{version}")]), SPEC);
    expect("error" in odd).toBe(true);
  });

  test("a name is derived from base's host, skipping api and www", () => {
    expect(derivedName("https://api.github.com")).toBe("github");
    expect(derivedName("https://www.example.org/api")).toBe("example");
    expect(derivedName("https://petstore3.swagger.io/api/v3")).toBe("petstore3");
    expect(derivedName("https://api.weather.gov")).toBe("weather");
    expect(derivedName("https://api.www.api.data-hub.example")).toBe("data-hub");
    // A label that is no service name gives none: the user names it.
    expect(derivedName("https://3d.example")).toBeNull();
    expect(derivedName("https://xn--bcher-kva.example")).toBe("xn--bcher-kva");
    expect(derivedName(`https://${"a".repeat(40)}.example`)).toBeNull();
    expect(derivedName("https://api.www.example")).toBe("example");
    expect(derivedName("not an address")).toBeNull();
  });
});

describe("the service file (behaviours 24 and 27)", () => {
  const p = checkProposal(PET, { taken: [] });

  test("is four lines: spec, base, write = false and proposed = true", () => {
    expect(proposalFileText(p)).toBe(
      [`spec = "${PET.spec}"`, `base = "${PET.base}"`, "write = false", "proposed = true", ""].join(
        "\n",
      ),
    );
  });

  test("the file a proposal writes reads back as the same read-only, proposed service", () => {
    const r = proposalFile(null, p);
    if ("error" in r) throw new Error(r.error);
    const read = parseServiceFile("petstore.toml", r.text);
    expect(read.errors).toEqual([]);
    expect(read.service).toEqual({
      name: "petstore",
      file: "apis/petstore.toml",
      line: 1,
      spec: PET.spec,
      specIsUrl: true,
      base: PET.base,
      origin: "https://petstore3.swagger.io",
      auth: "none",
      tokenHeader: null,
      only: [],
      readOps: [],
      write: false,
      maxChars: DEFAULT_MAX_CHARS,
      sites: [],
      proposed: true,
      purpose: null,
      enabled: true,
    });
  });

  test("a file of that name is never replaced, whatever it holds", () => {
    // Fixed words: the refusal reaches the agent, and never quotes the user's file.
    for (const existing of ["", 'secret = "hunter2"\n', "[api.x\n", proposalFileText(p)]) {
      expect(proposalFile(existing, p)).toEqual({
        error: "apis/petstore.toml exists now; nothing was written",
      });
    }
  });

  test("a proposal that was not checked is not written", () => {
    expect(
      "error" in proposalFile(null, { ...p, base: 'https://a.example"\nwrite = true\n#' }),
    ).toBe(true);
    expect("error" in proposalFile(null, { ...p, name: "../x" })).toBe(true);
  });
});

// Behaviour 46, decision 38: `:api add` reads how the description signs in from its
// securitySchemes, shows it in its question, and a kept file holds the matching auth and
// token_header; the first usable scheme is taken, headers first, then a query parameter, then
// basic authentication. A name the file's own rules refuse is not taken.
describe("how a description signs in (behaviour 46)", () => {
  const index = (schemes: unknown) =>
    buildIndex({
      openapi: "3.0.3",
      info: { title: "x" },
      paths: { "/pet": { get: { operationId: "listPets" } } },
      ...(schemes === undefined ? {} : { components: { securitySchemes: schemes } }),
    });
  const NONE = { auth: "none", tokenHeader: null, text: "no token" };

  test("auth and the token's place are read from securitySchemes, or none is taken", () => {
    expect(signInOf(index(undefined))).toEqual(NONE);
    expect(signInOf(index({}))).toEqual(NONE);
    expect(signInOf(index({ b: { type: "http", scheme: "bearer", bearerFormat: "JWT" } }))).toEqual(
      { auth: "token", tokenHeader: null, text: "token in Authorization: Bearer" },
    );
    // The scheme's name is case-insensitive (RFC 9110).
    expect(signInOf(index({ b: { type: "http", scheme: "Bearer" } })).auth).toBe("token");
    expect(signInOf(index({ k: { type: "apiKey", in: "header", name: "X-Api-Key" } }))).toEqual({
      auth: "token",
      tokenHeader: "X-Api-Key",
      text: "token in header X-Api-Key",
    });
    // OAuth and OpenID Connect send an access token as a bearer token, which the user pastes.
    for (const type of ["oauth2", "openIdConnect"]) {
      expect(signInOf(index({ o: { type, flows: {} } })).text, type).toBe(
        "token in Authorization: Bearer",
      );
    }
    // A query parameter and basic authentication are shown, but a kept file cannot hold them yet
    // (behaviour 53 comes with Delivery 14): no token.
    expect(signInOf(index({ q: { type: "apiKey", in: "query", name: "api_key" } }))).toEqual({
      auth: "none",
      tokenHeader: null,
      text: "token in query parameter api_key, which Vimma does not send yet: no token",
    });
    expect(signInOf(index({ u: { type: "http", scheme: "basic" } }))).toEqual({
      auth: "none",
      tokenHeader: null,
      text: "user name and password, which Vimma does not send yet: no token",
    });
    // Headers first, whatever the order the description gives.
    expect(
      signInOf(
        index({
          u: { type: "http", scheme: "basic" },
          q: { type: "apiKey", in: "query", name: "key" },
          k: { type: "apiKey", in: "header", name: "X-Key" },
        }),
      ).tokenHeader,
    ).toBe("X-Key");
    expect(
      signInOf(
        index({
          u: { type: "http", scheme: "basic" },
          q: { type: "apiKey", in: "query", name: "key" },
        }),
      ).text,
    ).toMatch(/^token in query parameter key,/);
    // A header the file's rules refuse is passed over for the next usable scheme, or none.
    for (const name of ["Cookie", "Content-Type", "Proxy-Authorization", "Sec-X", "X Key", ""]) {
      expect(signInOf(index({ k: { type: "apiKey", in: "header", name } })), name).toEqual(NONE);
    }
    expect(
      signInOf(
        index({
          k: { type: "apiKey", in: "header", name: "Cookie" },
          b: { type: "http", scheme: "bearer" },
        }),
      ).text,
    ).toBe("token in Authorization: Bearer");
    // Schemes Vimma cannot use at all: a cookie, digest, mutual TLS.
    for (const scheme of [
      { type: "apiKey", in: "cookie", name: "sid" },
      { type: "http", scheme: "digest" },
      { type: "mutualTLS" },
      { type: "nonsense" },
      "bearer",
      null,
    ]) {
      expect(signInOf(index({ s: scheme })), JSON.stringify(scheme)).toEqual(NONE);
    }
  });

  test("a kept file holds the auth and token_header it shows, and a proposal never does", () => {
    const p = checkProposal(PET, { taken: [] });
    const signIn = { auth: "token" as const, tokenHeader: "X-Api-Key", text: "" };
    expect(proposalFileText(p, { proposed: false, signIn })).toBe(
      [
        `spec = "${PET.spec}"`,
        `base = "${PET.base}"`,
        'auth = "token"',
        'token_header = "X-Api-Key"',
        "write = false",
        "",
      ].join("\n"),
    );
    const r = proposalFile(null, p, { proposed: false, signIn });
    if ("error" in r) throw new Error(r.error);
    const read = parseServiceFile("petstore.toml", r.text).service;
    expect(read).toMatchObject({ auth: "token", tokenHeader: "X-Api-Key", write: false });
    const bearer = proposalFile(null, p, {
      proposed: false,
      signIn: { auth: "token", tokenHeader: null },
    });
    if ("error" in bearer) throw new Error(bearer.error);
    expect(bearer.text).not.toContain("token_header");
    expect(parseServiceFile("petstore.toml", bearer.text).service?.auth).toBe("token");
    // An agent's proposal carries no way of signing in, whatever its description says.
    expect(proposalFile(null, p, { proposed: true, signIn })).toEqual({
      error: "a proposal never sets auth; nothing was written",
    });
    // A header name the file's rules refuse is never written.
    expect(
      "error" in
        proposalFile(null, p, {
          proposed: false,
          signIn: { auth: "token", tokenHeader: 'X"\nwrite = true' },
        }),
    ).toBe(true);
  });
});
