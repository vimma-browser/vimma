// An agent's proposal of a service (docs/specs/agent-apis.md, behaviours 22 to 25, decision 21):
// three values checked to a fixed shape before anything is asked, the question's values, the
// check that the description names base's origin, and the new file `apis/<name>.toml` of four
// lines, which reads back as the same read-only, proposed service and never replaces a file.
import { describe, expect, test } from "vitest";
import {
  ApiProposeError,
  MAX_PROPOSED_ONLY,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  PROPOSED_MAX_OPERATIONS,
  addBase,
  checkAddSpec,
  checkProposal,
  derivedName,
  namesBase,
  proposalFile,
  proposalFileText,
  proposalScope,
  proposeWhat,
  scopeProblem,
  signInOf,
  widening,
} from "../src/api/api-propose.ts";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "../src/agent/agent.ts";
import { MAX_PURPOSE_CHARS, parseServiceFile } from "../src/config/apis-file.ts";
import { DEFAULT_MAX_CHARS } from "../src/api/api-reply.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import { comparatorOf, expectOrderSigns } from "./comparator.ts";
import { budget } from "./budget.ts";

/** The fixed next step after the description's tags (agent-browser-parity behaviour 2). */
const PROPOSE_AGAIN =
  "\nas the description names them: call vimma_api_propose again with only, the tags or paths " +
  "your purpose needs";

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
      purpose: null,
      only: [],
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

  // Behaviour 54, decision 47: picking the first of several servers (production and sandbox,
  // regions) would send a token where the user did not choose, so the user picks one.
  test("several servers or a template are listed for the user, and a base given is held to behaviour 4", () => {
    const server = (url: string, variables?: unknown) => ({
      url,
      ...(variables ? { variables } : {}),
    });
    const two = addBase(
      index([server("https://api.example.com/v1"), server("https://sandbox.example.com/v1/")]),
      SPEC,
    );
    expect("error" in two && two.error).toBe(
      "the description names several servers: https://api.example.com/v1, " +
        "https://sandbox.example.com/v1; give the one you mean after the address (or after " +
        "the name)",
    );
    // The same address twice, or beside one that fails behaviour 4, is one choice.
    expect(
      addBase(
        index([
          server("https://api.example.com/v1/"),
          server("https://api.example.com/v1"),
          server("http://plain.example"),
        ]),
        SPEC,
      ),
    ).toEqual({ base: "https://api.example.com/v1" });
    // A template's enum values are listed as addresses; a variable without one stays named.
    const regions = addBase(
      index([
        server("https://{region}.api.example.com", { region: { enum: ["eu", "us"] } }),
        server("https://{tenant}.example-saas.com", { tenant: { default: "demo" } }),
        server("http://{x}.plain.example", { x: { enum: ["a"] } }),
      ]),
      SPEC,
    );
    expect("error" in regions && regions.error).toContain(
      "https://eu.api.example.com, https://us.api.example.com, https://{tenant}.example-saas.com;",
    );
    // One template is refused too: its variables are the user's choice.
    const one = addBase(
      index([server("https://{region}.api.example.com", { region: { enum: ["eu"] } })]),
      SPEC,
    );
    expect("error" in one && one.error).toContain("https://eu.api.example.com;");
    // Relative servers are addresses on the description's origin.
    const paths = addBase(index([server("/v1"), server("/v2")]), SPEC);
    expect("error" in paths && paths.error).toContain(
      "https://petstore3.swagger.io/v1, https://petstore3.swagger.io/v2;",
    );
    // Long lists are cut with a count.
    const many = addBase(
      index(Array.from({ length: 10 }, (_, i) => server(`https://s${i}.example.com`))),
      SPEC,
    );
    expect("error" in many && many.error).toContain("https://s5.example.com, +4 more;");
    // A template the index keeps no variables of (a path, or more variables than it reads) still
    // makes the choice the user's.
    const relative = addBase(index([server("/v1"), server("/{version}")]), SPEC);
    expect("error" in relative && relative.error).toContain(
      "https://petstore3.swagger.io/v1, https://petstore3.swagger.io/{version};",
    );
    const wide = `https://${Array.from({ length: 9 }, (_, i) => `{v${i}}`).join(".")}.example`;
    const tooWide = addBase(index([server("https://api.example.com"), server(wide)]), SPEC);
    expect("error" in tooWide && tooWide.error).toContain(`https://api.example.com, ${wide};`);
    // A template no address of which passes behaviour 4 is no choice: one usable address is.
    expect(
      addBase(
        index([
          server("https://api.example.com"),
          server("http://{e}.example.com", { e: { enum: ["a"] } }),
        ]),
        SPEC,
      ),
    ).toEqual({ base: "https://api.example.com" });
    // The count of the rest is every address the template names, not those expanded.
    const product = addBase(
      index([
        server("https://{region}.example.com/{version}", {
          region: { enum: ["a", "b", "c", "d", "e", "f", "g", "h"] },
          version: { enum: ["v1", "v2"] },
        }),
      ]),
      SPEC,
    );
    expect("error" in product && product.error).toContain(", +10 more;");
    // From a tab (behaviour 77) the base goes after a name, since there is no address typed.
    const tab = addBase(
      index([server("https://a.example.com"), server("https://b.example.com")]),
      SPEC,
      null,
      {
        fromTab: true,
      },
    );
    expect("error" in tab && tab.error).toContain(
      "give the one you mean after a name (:api add <name> <base>)",
    );
    // A base given is the user's choice among them, or any other address that passes behaviour 4.
    for (const servers of [
      [server("https://api.example.com/v1"), server("https://b.example")],
      [],
    ]) {
      expect(addBase(index(servers), SPEC, "https://sandbox.example.com/v1/")).toEqual({
        base: "https://sandbox.example.com/v1",
      });
    }
    for (const bad of [
      "http://sandbox.example.com",
      "https://127.0.0.1/api",
      "https://a.example/?q",
    ]) {
      const r = addBase(index([server("https://api.example.com")]), SPEC, bad);
      expect("error" in r && r.error, bad).toMatch(/^base must /);
    }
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
      source: "published",
      site: null,
      spec: PET.spec,
      specIsUrl: true,
      base: PET.base,
      origin: "https://petstore3.swagger.io",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: [],
      readOps: [],
      write: false,
      maxChars: DEFAULT_MAX_CHARS,
      sites: [],
      proposed: true,
      purpose: null,
      enabled: true,
      writeAllowance: true,
      // Only the user writes `[headers]` (behaviour 52).
      headers: [],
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
  const NONE = { auth: "none", tokenHeader: null, tokenQuery: null, text: "no token" };

  test("auth and the token's place are read from securitySchemes, or none is taken", () => {
    expect(signInOf(index(undefined))).toEqual(NONE);
    expect(signInOf(index({}))).toEqual(NONE);
    expect(signInOf(index({ b: { type: "http", scheme: "bearer", bearerFormat: "JWT" } }))).toEqual(
      {
        auth: "token",
        tokenHeader: null,
        tokenQuery: null,
        text: "token in Authorization: Bearer",
      },
    );
    // The scheme's name is case-insensitive (RFC 9110).
    expect(signInOf(index({ b: { type: "http", scheme: "Bearer" } })).auth).toBe("token");
    expect(signInOf(index({ k: { type: "apiKey", in: "header", name: "X-Api-Key" } }))).toEqual({
      auth: "token",
      tokenHeader: "X-Api-Key",
      tokenQuery: null,
      text: "token in header X-Api-Key",
    });
    // OAuth and OpenID Connect send an access token as a bearer token, which the user pastes.
    for (const type of ["oauth2", "openIdConnect"]) {
      expect(signInOf(index({ o: { type, flows: {} } })).text, type).toBe(
        "token in Authorization: Bearer",
      );
    }
    // A query parameter and basic authentication (behaviour 53).
    expect(signInOf(index({ q: { type: "apiKey", in: "query", name: "api_key" } }))).toEqual({
      auth: "token",
      tokenHeader: null,
      tokenQuery: "api_key",
      text: "token in query parameter api_key",
    });
    expect(signInOf(index({ u: { type: "http", scheme: "basic" } }))).toEqual({
      auth: "basic",
      tokenHeader: null,
      tokenQuery: null,
      text: "user name and password",
    });
    // A query parameter's name the file's rules refuse is passed over for basic, or none.
    expect(
      signInOf(
        index({
          q: { type: "apiKey", in: "query", name: "a&b" },
          u: { type: "http", scheme: "basic" },
        }),
      ).auth,
    ).toBe("basic");
    // Alone, it is said and not taken.
    expect(signInOf(index({ q: { type: "apiKey", in: "query", name: "a&b" } }))).toEqual({
      ...NONE,
      text: "token in query parameter a&b, which Vimma cannot send: no token",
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
    ).toBe("token in query parameter key");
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
    // A query parameter and basic authentication are kept as the question showed them.
    const query = proposalFile(null, p, {
      proposed: false,
      signIn: { auth: "token", tokenHeader: null, tokenQuery: "api_key" },
    });
    if ("error" in query) throw new Error(query.error);
    expect(query.text).toContain('auth = "token"\ntoken_query = "api_key"\nwrite = false\n');
    expect(parseServiceFile("petstore.toml", query.text).service).toMatchObject({
      auth: "token",
      tokenHeader: null,
      tokenQuery: "api_key",
    });
    const basic = proposalFile(null, p, {
      proposed: false,
      signIn: { auth: "basic", tokenHeader: null, tokenQuery: null },
    });
    if ("error" in basic) throw new Error(basic.error);
    expect(basic.text).toContain('auth = "basic"\nwrite = false\n');
    expect(parseServiceFile("petstore.toml", basic.text).service?.auth).toBe("basic");
    expect(
      proposalFile(null, p, {
        proposed: true,
        signIn: { auth: "basic", tokenHeader: null, tokenQuery: null },
      }),
    ).toEqual({ error: "a proposal never sets auth; nothing was written" });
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

// Behaviours 35 and 36, decisions 30 and 31 (Delivery 11): an agent says what it means to do with
// the service and may cut it to tags and paths; above 100 operations it must, and the refusal
// lists the description's tags so that it can choose. The question counts what the list keeps,
// and a kept file records both.
describe("a purpose and only (behaviours 35 and 36)", () => {
  const PURPOSE = "list the pets that are sold";
  const proposal = (extra: Record<string, unknown>) =>
    checkProposal({ ...PET, purpose: PURPOSE, ...extra } as Parameters<typeof checkProposal>[0], {
      taken: [],
    });
  /** A description of `tags` (name to its count of operations), each operation on its own path. */
  const described = (tags: Record<string, number>, untagged = 0) => {
    const paths: Record<string, unknown> = {};
    for (const [tag, n] of Object.entries(tags)) {
      for (let i = 0; i < n; i++) {
        paths[`/${tag}/item${i}`] = { get: { operationId: `${tag}${i}`, tags: [tag] } };
      }
    }
    for (let i = 0; i < untagged; i++) {
      paths[`/plain/thing${i}`] = { get: { operationId: `plain${i}` } };
    }
    return buildIndex({ openapi: "3.0.3", info: { title: "x" }, paths });
  };

  test("purpose is 1 to 120 printable characters on one line", () => {
    for (const purpose of ["x", PURPOSE, "ä".repeat(MAX_PURPOSE_CHARS), 'say "hi" \\ there']) {
      expect(proposal({ purpose }).purpose, purpose).toBe(purpose);
    }
    for (const purpose of [
      "",
      "   ",
      "a\nb",
      "a\rb",
      "a\u0000",
      "a\u202eb",
      "a\u2028b",
      // A filler draws nothing, so a purpose of them would look blank (review of Delivery 11).
      "\u3164".repeat(5),
      "a\u3164b",
      "x".repeat(MAX_PURPOSE_CHARS + 1),
      1,
      null,
    ]) {
      expect(refusal({ ...PET, purpose }), JSON.stringify(purpose)).toBe(
        `purpose must be 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what you ` +
          "mean to do with the service",
      );
    }
  });

  test("only holds at most 16 tags or paths, each as a service file takes it", () => {
    const only = ["issues", "/repos/{owner}/{repo}/labels", "/repos/"];
    expect(proposal({ only }).only).toEqual(only);
    expect(proposal({}).only).toEqual([]);
    expect(MAX_PROPOSED_ONLY).toBe(16);
    const sixteen = Array.from({ length: 16 }, (_, i) => `tag${i}`);
    expect(proposal({ only: sixteen }).only).toEqual(sixteen);
    expect(refusal({ ...PET, purpose: PURPOSE, only: [...sixteen, "one-more"] })).toBe(
      "only must be a list of at most 16 tags or paths",
    );
    for (const only of ["issues", [1], [""], ["a\u0000"], ["a\u3164"], ["x".repeat(201)]]) {
      expect(refusal({ ...PET, purpose: PURPOSE, only }), JSON.stringify(only)).toBe(
        "only must be a list of at most 16 tags or paths",
      );
    }
    // Decision 26: a path that keeps every operation, or none, is refused as a file's is.
    expect(refusal({ ...PET, purpose: PURPOSE, only: ["/"] })).toMatch(/keeps every operation/);
    expect(refusal({ ...PET, purpose: PURPOSE, only: ["/a/../b"] })).toMatch(/can match no/);
  });

  // test/comparator.ts: V8 cannot tell the tie-break's mutants apart through the order.
  test("the tags' comparator orders by count, then by name, and gives 0 on a tie", () => {
    const tagCount = (x: unknown) => Array.isArray(x) && typeof x[1] === "number";
    const cmp = comparatorOf<[string, number]>(
      () => scopeProblem(described({ a: 101 }), proposal({})),
      tagCount,
    );
    const counts: [string, number][] = [
      ["z", 5],
      ["a", 2],
      ["b", 2],
      ["c", 1],
    ];
    expectOrderSigns(cmp, counts, ["a", 2]);
  });

  test("a description of more than 100 operations without only is refused with its tags", () => {
    expect(PROPOSED_MAX_OPERATIONS).toBe(100);
    const index = described({ issues: 60, pulls: 24, repos: 70, gists: 3 });
    expect(proposalScope(index, [])).toEqual({ kept: 157, total: 157 });
    const message = scopeProblem(index, proposal({}));
    expect(message).toBe(
      "the description has 157 operations, more than the 100 a proposal may hold. The " +
        `description's tags, with their operations:\n${UNTRUSTED_OPEN}\nrepos 70\nissues 60\n` +
        `pulls 24\ngists 3\n${UNTRUSTED_CLOSE}${PROPOSE_AGAIN}`,
    );
    // Cut to 100 or fewer by only: no problem.
    expect(proposalScope(index, ["issues", "pulls"])).toEqual({ kept: 84, total: 157 });
    expect(scopeProblem(index, proposal({ only: ["issues", "pulls"] }))).toBeNull();
    // Still above 100 with only: refused the same way.
    expect(scopeProblem(index, proposal({ only: ["issues", "repos"] }))).toMatch(
      /^only keeps 130 of the description's 157 operations, more than the 100 a proposal may hold/,
    );
    // An only that keeps nothing is refused with the tags too.
    expect(scopeProblem(index, proposal({ only: ["nothing"] }))).toMatch(
      /^only's entry "nothing" keeps none of the description's 157 operations\. .*\nrepos 70\n/s,
    );
  });

  // Review of Delivery 11: an entry the description does not have would put the agent's own text in
  // the question, where it could read as Vimma's; every entry must keep an operation.
  test("every entry of only keeps an operation, or the proposal is refused with the tags", () => {
    const index = described({ issues: 60, pulls: 24, repos: 70, gists: 3 });
    for (const dead of ["nothing", "/nowhere", "x) · reads only, no token"]) {
      expect(scopeProblem(index, proposal({ only: ["issues", dead] })), dead).toBe(
        `only's entry ${JSON.stringify(dead)} keeps none of the description's 157 operations. ` +
          `The description's tags, with their operations:\n${UNTRUSTED_OPEN}\nrepos 70\n` +
          `issues 60\npulls 24\ngists 3\n${UNTRUSTED_CLOSE}${PROPOSE_AGAIN}`,
      );
    }
    expect(scopeProblem(index, proposal({ only: ["issues", "/pulls/"] }))).toBeNull();
  });

  test("the refusal lists at most 40 tags, the largest first, or the first path segments", () => {
    const many: Record<string, number> = {};
    for (let i = 0; i < 50; i++) many[`t${String(i).padStart(2, "0")}`] = i < 5 ? 10 : 2;
    const lines = (message: string | null) =>
      (message ?? "")
        .split(`${UNTRUSTED_OPEN}\n`)[1]
        ?.split(`\n${UNTRUSTED_CLOSE}`)[0]
        ?.split("\n");
    const listed = lines(scopeProblem(described(many), proposal({})));
    expect(listed).toHaveLength(40);
    expect(listed?.slice(0, 6)).toEqual([
      "t00 10",
      "t01 10",
      "t02 10",
      "t03 10",
      "t04 10",
      "t05 2",
    ]);
    // No tags: the first segment of each path, as an only path entry.
    const untagged = lines(scopeProblem(described({}, 120), proposal({})));
    expect(untagged).toEqual(["/plain 120"]);
  });

  test("the question shows N of M operations and the entries of only", () => {
    const big = described({ issues: 60, pulls: 24, repos: 70, gists: 3 });
    const only = ["issues", "pulls"];
    const w = proposeWhat(proposal({ only }), { operations: proposalScope(big, only) });
    expect(w).toMatchObject({
      proposal: true,
      name: "petstore",
      purpose: PURPOSE,
      operations: '84 of 157 operations ("issues", "pulls")',
    });
    // Without only: the count alone; the thousands are grouped.
    const all = proposeWhat(proposal({}), { operations: { kept: 19, total: 19 } });
    expect(all.operations).toBe("19 operations");
    expect(
      proposeWhat(proposal({ only: ["issues"] }), { operations: { kept: 87, total: 1281 } })
        .operations,
    ).toBe('87 of 1,281 operations ("issues")');
    expect(proposeWhat(proposal({}), { operations: { kept: 1, total: 1 } }).operations).toBe(
      "1 operation",
    );
    // The entries are cut at 80 columns.
    const long = Array.from({ length: 16 }, (_, i) => `/repos/{owner}/{repo}/part${i}`);
    const cut = proposeWhat(proposal({ only: long }), { operations: { kept: 16, total: 900 } });
    const entries = /\((.*)\)$/.exec(cut.operations ?? "")?.[1] ?? "";
    expect([...entries]).toHaveLength(80);
    expect(entries.endsWith("…")).toBe(true);
    // The purpose is in the question's detail, which only the user sees (behaviour 36), after
    // Vimma's own facts, so that the agent's text cannot pass for them (review of Delivery 11).
    expect(w.detail).toBe(
      `petstore → ${PET.base} · 84 of 157 operations ("issues", "pulls") · description ` +
        `${PET.spec} · the agent says "${PURPOSE}"`,
    );
  });

  test("the file a proposal writes records purpose and only, and reads back as proposed", () => {
    const p = proposal({ only: ["issues", "/repos/"], purpose: 'track "bugs"' });
    expect(proposalFileText(p)).toBe(
      [
        `spec = "${PET.spec}"`,
        `base = "${PET.base}"`,
        'purpose = "track \\"bugs\\""',
        'only = ["issues", "/repos/"]',
        "write = false",
        "proposed = true",
        "",
      ].join("\n"),
    );
    const r = proposalFile(null, p);
    if ("error" in r) throw new Error(r.error);
    const read = parseServiceFile("petstore.toml", r.text);
    expect(read.errors).toEqual([]);
    expect(read.service).toMatchObject({
      only: ["issues", "/repos/"],
      purpose: 'track "bugs"',
      write: false,
      proposed: true,
      auth: "none",
    });
  });
});

// Behaviours 37 and 55, decision 48 (Delivery 11, second pull request): a proposal that names a
// service in force, with its spec and base and an only that adds operations, widens it; the
// question counts what it adds, and the widened list stays within 100 operations.
describe("a widening (behaviours 37 and 55)", () => {
  const PURPOSE = "label the stale pull requests too";
  const described = (tags: Record<string, number>) => {
    const paths: Record<string, unknown> = {};
    for (const [tag, n] of Object.entries(tags)) {
      for (let i = 0; i < n; i++) {
        paths[`/${tag}/item${i}`] = { get: { operationId: `${tag}${i}`, tags: [tag] } };
      }
    }
    return buildIndex({ openapi: "3.0.3", info: { title: "x" }, paths });
  };
  const big = described({ issues: 60, pulls: 24, repos: 70, labels: 3 });
  const inForce = { spec: PET.spec, base: PET.base, only: ["issues", "labels"] };
  const proposal = (only: string[], extra: Record<string, unknown> = {}) =>
    checkProposal(
      { ...PET, purpose: PURPOSE, only, ...extra } as Parameters<typeof checkProposal>[0],
      { taken: [] },
    );

  test("a widening counts only the operations it adds", () => {
    const w = widening(big, inForce, proposal(["pulls", "issues"]));
    expect(w).toEqual({
      only: ["issues", "labels", "pulls"],
      added: ["pulls"],
      scope: { added: 24, inForce: 63 },
    });
    if (!("only" in w)) throw new Error("refused");
    const what = proposeWhat(proposal(["pulls", "issues"]), { widen: w });
    expect(what).toMatchObject({
      proposal: true,
      widen: true,
      operations: 'adds 24 operations ("pulls") to the 63 in force',
      only: ["issues", "labels", "pulls"],
      added: ["pulls"],
    });
    expect(what.detail).toBe(
      `petstore → ${PET.base} · adds 24 operations ("pulls") to the 63 in force · description ` +
        `${PET.spec} · the agent says "${PURPOSE}"`,
    );
    // One operation, and thousands grouped, as the proposal's count is.
    expect(
      proposeWhat(proposal(["pulls"]), {
        widen: { only: ["a", "pulls"], added: ["pulls"], scope: { added: 1, inForce: 1281 } },
      }).operations,
    ).toBe('adds 1 operation ("pulls") to the 1,281 in force');
  });

  test("another spec or base, or an only that adds nothing, is refused as taken", () => {
    const taken = (r: ReturnType<typeof widening>) => ("taken" in r ? r.taken : null);
    expect(
      taken(
        widening(
          big,
          { ...inForce, base: "https://petstore3.swagger.io/api/v4" },
          proposal(["pulls"]),
        ),
      ),
    ).toBe(
      "Vimma already has a service named petstore, with another spec or base: propose another " +
        "name, or use that one (vimma_api_find)",
    );
    expect(taken(widening(big, { ...inForce, spec: `${PET.spec}x` }, proposal(["pulls"])))).toMatch(
      /^Vimma already has a service named petstore, with another spec or base/,
    );
    // Entries in force already, or a path inside a tag in force: nothing is added.
    for (const only of [["issues"], ["/issues/item1"], ["labels", "issues"]]) {
      expect(taken(widening(big, inForce, proposal(only))), only.join()).toBe(
        "Vimma already has a service named petstore, and your only adds no operation to the 63 " +
          "in force: use it (vimma_api_find)",
      );
    }
    // A service without only holds every operation: nothing can be added.
    expect(taken(widening(big, { ...inForce, only: [] }, proposal(["pulls"])))).toBe(
      "Vimma already has a service named petstore, and your only adds no operation to the 157 " +
        "in force: use it (vimma_api_find)",
    );
  });

  test("the widened list is held to 100 operations, and each new entry keeps one", () => {
    const over = widening(big, inForce, proposal(["repos"]));
    expect("error" in over && over.error).toBe(
      "the widened only keeps 133 of the description's 157 operations, more than the 100 a " +
        "proposal may hold. The description's tags, with their operations:\n" +
        `${UNTRUSTED_OPEN}\nrepos 70\nissues 60\npulls 24\nlabels 3\n${UNTRUSTED_CLOSE}` +
        PROPOSE_AGAIN,
    );
    // Review: an entry given twice is added once.
    const twice = widening(big, inForce, proposal(["pulls", "pulls", "issues"]));
    expect("only" in twice && twice.only).toEqual(["issues", "labels", "pulls"]);
    const dead = widening(big, inForce, proposal(["pulls", "nothing"]));
    expect("error" in dead && dead.error).toMatch(
      /^only's entry "nothing" keeps none of the description's 157 operations\. /,
    );
  });
});

// Behaviour 54, the proposal's half, decision 47: a base passes behaviour 24's check also when
// it fits a servers template whose registrable domain is fixed.
describe("a base that fits a servers template (behaviour 54)", () => {
  const index = (servers: unknown) =>
    buildIndex({
      openapi: "3.0.3",
      info: { title: "x" },
      servers,
      paths: { "/pet": { get: { operationId: "listPets" } } },
    });
  const at = (base: string) => checkProposal({ ...PET, base }, { taken: [] });
  // As Services.eTLD gives it: the last two labels, three under co.uk and github.io.
  const registrable = (host: string) => {
    const labels = host.split(".");
    const three = /\.(co\.uk|github\.io)$/.test(host);
    return labels.length < (three ? 3 : 2) ? null : labels.slice(three ? -3 : -2).join(".");
  };
  const fits = (servers: unknown, base: string) =>
    namesBase(index(servers), at(base), { registrable });

  test("a base fits a servers template only within its registrable domain", () => {
    const region = {
      url: "https://{region}.api.shop.example/v1",
      variables: { region: { default: "eu", enum: ["eu", "us"] } },
    };
    expect(fits([region], "https://eu.api.shop.example/v1")).toBe(true);
    expect(fits([region], "https://us.api.shop.example/v2")).toBe(true);
    // Only the enum's values.
    expect(fits([region], "https://ap.api.shop.example/v1")).toBe(false);
    expect(fits([region], "https://eu.us.api.shop.example/v1")).toBe(false);
    // Without an enum: one DNS label, never two.
    const tenant = {
      url: "https://{tenant}.shop.example",
      variables: { tenant: { default: "a" } },
    };
    expect(fits([tenant], "https://acme.shop.example")).toBe(true);
    expect(fits([tenant], "https://a.b.shop.example")).toBe(false);
    expect(fits([tenant], "https://shop.example")).toBe(false);
    // A label with a variable inside it, and a port.
    const mixed = {
      url: "https://api-{zone}.shop.example:{port}/v1",
      variables: {
        zone: { default: "1", enum: ["1", "2"] },
        port: { default: "8443", enum: ["8443"] },
      },
    };
    expect(fits([mixed], "https://api-2.shop.example:8443/v1")).toBe(true);
    expect(fits([mixed], "https://api-2.shop.example/v1")).toBe(false);
    // A variable in the place of the whole host, or of the registrable domain, matches nothing,
    // even with an enum.
    const host = { url: "https://{host}/v1", variables: { host: { default: "shop.example" } } };
    expect(fits([host], "https://shop.example/v1")).toBe(false);
    const domain = {
      url: "https://api.{domain}.example",
      variables: { domain: { default: "shop", enum: ["shop", "evil"] } },
    };
    expect(fits([domain], "https://api.shop.example")).toBe(false);
    const tld = {
      url: "https://api.shop.{tld}",
      variables: { tld: { default: "example", enum: ["example"] } },
    };
    expect(fits([tld], "https://api.shop.example")).toBe(false);
    // The literal part must hold the whole registrable domain: under a public suffix such as
    // github.io, a label for each tenant is a domain of its own.
    const pages = { url: "https://{user}.github.io", variables: { user: { default: "a" } } };
    expect(fits([pages], "https://evil.github.io")).toBe(false);
    const uk = { url: "https://{shop}.co.uk", variables: { shop: { default: "a" } } };
    expect(fits([uk], "https://evil.co.uk")).toBe(false);
    // An enum value that is not a host's part is never used.
    const odd = {
      url: "https://{x}.shop.example",
      variables: { x: { default: "a", enum: ["evil.example/", "a@b", "ok"] } },
    };
    expect(fits([odd], "https://ok.shop.example")).toBe(true);
    // The template counts beside the plain servers; http is another origin.
    expect(fits([{ url: "https://other.example" }, region], "https://eu.api.shop.example")).toBe(
      true,
    );
    expect(
      fits(
        [{ ...region, url: "http://{region}.api.shop.example/v1" }],
        "https://eu.api.shop.example",
      ),
    ).toBe(false);
    // Review: a variable's enum counts whatever the case of its name.
    const named = {
      url: "https://{Region}.shop.example",
      variables: { Region: { default: "eu", enum: ["eu", "us"] } },
    };
    expect(fits([named], "https://eu.shop.example")).toBe(true);
    expect(fits([named], "https://anything.shop.example")).toBe(false);
    // Review: two variables in one label match nothing, and take no time to say so, whatever the
    // base (a regular expression of them backtracked for minutes).
    const adjacent = {
      url: "https://{a}{b}{c}{d}{e}{f}{g}{h}.example.com",
      variables: {},
    };
    const start = Date.now();
    expect(fits([adjacent], `https://${"a".repeat(63)}.example.org`)).toBe(false);
    expect(fits([adjacent], "https://ab.example.com")).toBe(false);
    expect(Date.now() - start).toBeLessThan(budget(200));
    // Without the registrable domain check (no eTLD service): no template fits.
    expect(namesBase(index([region]), at("https://eu.api.shop.example/v1"))).toBe(false);
  });
});

// The edges of a proposal and of `:api add` (behaviours 22 to 24, 33, 35 to 37, 46, 53 and 54):
// the bounds each value takes, the refusals' whole words, and the servers and templates a base
// is held to.
describe("the edges of a proposal's values", () => {
  const described = (tags: Record<string, number>, untagged: string[] = []) => {
    const paths: Record<string, unknown> = {};
    for (const [tag, n] of Object.entries(tags)) {
      for (let i = 0; i < n; i++) {
        paths[`/${tag}/item${i}`] = { get: { operationId: `${tag}${i}`, tags: [tag] } };
      }
    }
    for (const path of untagged) paths[path] = { get: {} };
    return buildIndex({ openapi: "3.0.3", info: { title: "x" }, paths });
  };
  const proposal = (only: string[] = []) =>
    checkProposal({ ...PET, only } as Parameters<typeof checkProposal>[0], { taken: [] });

  test("the error is named, for the agent command's catch", () => {
    expect(new ApiProposeError("x").name).toBe("ApiProposeError");
  });

  test("a name or an address that is not a string is refused for its form", () => {
    expect(refusal({ ...PET, name: ["petstore"] })).toMatch(/^name must be 1 to 32 characters/);
    expect(refusal({ ...PET, spec: Array.from({ length: 300 }, () => "a") })).not.toMatch(
      /at most/,
    );
  });

  test("an address of exactly 256 characters is taken", () => {
    const spec = `https://petstore3.swagger.io/${"a".repeat(256 - 29)}`;
    expect(spec).toHaveLength(256);
    expect(refusal({ ...PET, spec })).toBeNull();
    expect(refusal({ ...PET, spec: `${spec}b` })).toBe("spec must be at most 256 characters");
  });

  test(":api add's address must have a path, and comes back with its origin", () => {
    expect(checkAddSpec("https://petstore3.swagger.io/api/v3/openapi.json")).toEqual({
      spec: "https://petstore3.swagger.io/api/v3/openapi.json",
      specOrigin: "https://petstore3.swagger.io",
    });
    expect(() => checkAddSpec("http://petstore3.swagger.io/openapi.json")).toThrow(
      /^spec must start with https:\/\//,
    );
    expect(() => checkAddSpec("https://petstore3.swagger.io")).toThrow(
      new ApiProposeError("the address must be the description's own, with a path"),
    );
  });

  test("large counts are grouped by thousands", () => {
    expect(
      proposeWhat(proposal(), { operations: { kept: 1234567, total: 1234567 } }).operations,
    ).toBe("1,234,567 operations");
    expect(proposeWhat(proposal(), { operations: { kept: 12345, total: 12345 } }).operations).toBe(
      "12,345 operations",
    );
  });

  test("what the service in force may do is shown only when given", () => {
    expect(proposeWhat(proposal(), { access: "reads and writes" })).toMatchObject({
      access: "reads and writes",
    });
    expect(proposeWhat(proposal())).not.toHaveProperty("access");
  });

  test("an only too long for the question is marked cut", () => {
    const only = Array.from({ length: 8 }, (_, i) => `/a-rather-long-path-segment-${i}`);
    expect(proposeWhat(proposal(only))).toMatchObject({ cut: true });
    expect(proposeWhat(proposal(["/pet"]))).not.toHaveProperty("cut");
  });

  test("a description without operations, or at exactly 100, is said or taken", () => {
    const none = { ...described({ pet: 1 }), operations: [] };
    expect(scopeProblem(none, proposal())).toBe(
      "the description has no operation: use the service's pages",
    );
    expect(scopeProblem(described({ pet: 100 }), proposal())).toBeNull();
  });

  test("the refusal lists tags when any operation has one, ties in name order", () => {
    // Each path's tag is out of its path's order, so that the list's order is the sort's.
    const tagged = (tags: string[]) =>
      Object.fromEntries(
        tags.map((tag, i) => [`/p${i}`, { get: { operationId: `op${i}`, tags: [tag] } }]),
      );
    const index = buildIndex({
      openapi: "3.0.3",
      info: { title: "x" },
      paths: { ...tagged(["c", "big", "a", "big", "b"]), "/plain": { get: {} } },
    });
    const problem = scopeProblem(index, proposal(["nothing"])) ?? "";
    expect(problem.split("\n").slice(2, -2)).toEqual(["big 2", "a 1", "b 1", "c 1"]);
  });

  test("an untagged description's refusal names its paths' first segments", () => {
    const problem = scopeProblem(described({}, ["/pet/a", "/store/b"]), proposal(["nothing"]));
    expect(problem).toContain(
      "The first segments of the description's paths, with their operations:\n",
    );
  });

  test("a widening of a service without only adds nothing", () => {
    const index = described({ pet: 3, store: 2 });
    expect(
      widening(index, { spec: PET.spec, base: PET.base, only: [] }, proposal(["store"])),
    ).toEqual({
      taken:
        "Vimma already has a service named petstore, and your only adds no operation to the 5 " +
        "in force: use it (vimma_api_find)",
    });
    // Even when its only would keep none on its own.
    const none = widening(index, { spec: PET.spec, base: PET.base, only: [] }, proposal(["x"]));
    expect(none).toHaveProperty("taken");
  });

  test("a proposal without its checked purpose or only is not written", () => {
    const p = proposal();
    const refused = { error: "the proposal is not one Vimma checked; nothing was written" };
    expect(proposalFile(null, { ...p, purpose: undefined } as never)).toEqual(refused);
    expect(proposalFile(null, { ...p, only: undefined } as never)).toEqual(refused);
  });

  test("a name is never taken from a host of api and www alone", () => {
    expect(derivedName("https://www.api/")).toBeNull();
  });
});

describe("the edges of :api add's servers", () => {
  const SPEC = "https://petstore3.swagger.io/api/v3/openapi.json";
  const error = (r: { base: string } | { error: string }) => ("error" in r ? r.error : null);

  test("an http server is refused with the first three listed", () => {
    const servers = [
      "http://a.example",
      "http://b.example",
      "http://c.example",
      "http://d.example",
    ];
    expect(error(addBase({ servers }, SPEC))).toBe(
      "no server of the description passes the rules for base (https, not a local address): " +
        "http://a.example, http://b.example, http://c.example",
    );
  });

  test("an http template the index kept no variables of is refused", () => {
    expect(error(addBase({ servers: ["http://{region}.pets.example"] }, SPEC))).toBe(
      "no server of the description passes the rules for base (https, not a local address): " +
        "http://{region}.pets.example",
    );
    // Nor is one whose variable has no values listed as it is.
    const url = "http://{region}.pets.example";
    const templates = [{ url, variables: { region: null } }];
    expect(error(addBase({ servers: [url], templates }, SPEC))).toBe(
      `no server of the description passes the rules for base (https, not a local address): ${url}`,
    );
  });

  test("a template with a variable without values is listed as it is", () => {
    const url = "https://{region}.pets.example/{version}";
    const templates = [{ url, variables: { region: ["eu", "us"], version: null } }];
    expect(error(addBase({ servers: [url], templates }, SPEC))).toBe(
      `the description names several servers: ${url}; give the one you mean after the address ` +
        "(or after the name)",
    );
  });

  test("a template's addresses past the seven checked are counted unchecked", () => {
    // Only the addresses listed and one more are made and checked, so that a template of many
    // values costs nothing; the rest count as more, local ones too.
    const url = "https://{host}/api";
    const hosts = [..."abcdefg"].map((c) => `${c}.pets.example`);
    const templates = [{ url, variables: { host: [...hosts, "localhost", "127.0.0.1"] } }];
    const shown = hosts.slice(0, 6).map((h) => `https://${h}/api`);
    expect(error(addBase({ servers: [url], templates }, SPEC))).toBe(
      `the description names several servers: ${shown.join(", ")}, +3 more; give the one you ` +
        "mean after the address (or after the name)",
    );
  });

  test("a template's address that fails the rules is neither listed nor counted", () => {
    const url = "https://{host}/api";
    const templates = [{ url, variables: { host: ["localhost", "pets.example"] } }];
    expect(error(addBase({ servers: [url], templates }, SPEC))).toBe(
      "the description names several servers: https://pets.example/api; give the one you mean " +
        "after the address (or after the name)",
    );
  });

  test("an http server that names https:// later in its address is still http", () => {
    // An http template is not listed, even when a variable has no values.
    const kept = "http://{region}.pets.example/to/https://x";
    expect(
      error(
        addBase({ servers: [kept], templates: [{ url: kept, variables: { region: null } }] }, SPEC),
      ),
    ).toBe(
      `no server of the description passes the rules for base (https, not a local address): ${kept}`,
    );
    // One the index kept no variables of is not listed either.
    const unkept = "http://{a}.pets.example/to/https://x";
    expect(error(addBase({ servers: [unkept] }, SPEC))).toBe(
      `no server of the description passes the rules for base (https, not a local address): ${unkept}`,
    );
  });

  test("a relative server that names https:// in its path stays on the description's origin", () => {
    expect(error(addBase({ servers: ["/to/https://pets.example"] }, SPEC))).toBe(
      "base must be an https:// address whose path has no empty, . or .. segment",
    );
  });

  test("a relative template whose every address fails the rules names no server", () => {
    // Each value makes a path with a .. segment, so no address is listed and none failed alone.
    const templates = [{ url: "https://pets.example/{v}", variables: { v: ["a/../b"] } }];
    expect(error(addBase({ servers: ["/{v}"], templates }, "https://pets.example/api.json"))).toBe(
      "the description names no server",
    );
  });

  test("a relative server that fails the rules says why", () => {
    const r = error(addBase({ servers: [`/${"a".repeat(3000)}`] }, SPEC));
    expect(r).toMatch(/^base /);
    expect(r).not.toContain("several servers");
  });
});

describe("the edges of a base that fits a template", () => {
  const registrable = (host: string) => host.split(".").slice(-2).join(".");
  const at = (base: string) => checkProposal({ ...PET, base }, { taken: [] });
  const fits = (
    url: string,
    variables: Record<string, string[] | null>,
    base: string,
    reg: (host: string) => string | null = registrable,
  ) =>
    namesBase({ servers: [url], templates: [{ url, variables }] }, at(base), { registrable: reg });

  test("a variable whose name holds a colon and digits is no port", () => {
    expect(fits("https://{a:1}.pets.example", { "a:1": ["eu"] }, "https://eu.pets.example")).toBe(
      true,
    );
  });

  test("the template's address starts with https://", () => {
    expect(fits("xhttps://{r}.pets.example", { r: null }, "https://eu.pets.example")).toBe(false);
    expect(fits("xhttps://{r}.pets.example/v1", { r: null }, "https://eu.pets.example")).toBe(
      false,
    );
  });

  test("a port is matched whole, a port variable by its values", () => {
    expect(fits("https://{r}.pets.example:8443", { r: null }, "https://eu.pets.example:8443")).toBe(
      true,
    );
    expect(fits("https://{r}.pets.example", { r: null }, "https://eu.pets.example:8443")).toBe(
      false,
    );
    expect(fits("https://{r}.pets.example:{port}", { r: null }, "https://eu.pets.example")).toBe(
      false,
    );
  });

  test("a fixed label must be the base's", () => {
    expect(fits("https://{r}.pets.example", { r: null }, "https://eu.cats.example")).toBe(false);
  });

  test("a variable inside a label takes the label's middle", () => {
    expect(fits("https://{r}-EU.pets.example", { r: ["a"] }, "https://a-eu.pets.example")).toBe(
      true,
    );
    expect(fits("https://ab{r}cd.pets.example", { r: null }, "https://abxyz.pets.example")).toBe(
      false,
    );
  });

  test("a variable stands for at least one character", () => {
    expect(fits("https://ab{r}c.pets.example", { r: [""] }, "https://abc.pets.example")).toBe(
      false,
    );
  });

  test("a template whose labels are all fixed fits by its port", () => {
    expect(fits("https://pets.example:{port}", { port: ["443"] }, "https://pets.example")).toBe(
      true,
    );
  });

  test("a host without a registrable domain fits no template", () => {
    expect(
      fits("https://{r}.pets.example", { r: null }, "https://eu.pets.example", () => null),
    ).toBe(false);
  });

  test("a server with a variable in its path is a template, not an origin", () => {
    const url = "https://pets.example/{version}";
    const p = at("https://pets.example/v1");
    expect(
      namesBase({ servers: [url], templates: [{ url, variables: { version: ["v1"] } }] }, p),
    ).toBe(false);
  });

  test("an index without templates or servers names spec's origin", () => {
    expect(namesBase({ servers: [] }, at(PET.base))).toBe(true);
  });

  test("any template that fits is enough", () => {
    const other = { url: "https://{r}.cats.example", variables: { r: null } };
    const own = { url: "https://{r}.pets.example", variables: { r: null } };
    expect(
      namesBase({ servers: [], templates: [other, own] }, at("https://eu.pets.example"), {
        registrable,
      }),
    ).toBe(true);
  });
});

describe("the edges of the file a keep writes", () => {
  const values = { ...PET, purpose: null, only: [] };

  test("only a token's sign-in writes token_header or token_query, the header first", () => {
    const text = (
      signIn: Parameters<typeof proposalFileText>[1] extends infer O
        ? O extends { signIn?: infer S }
          ? S
          : never
        : never,
    ) => proposalFileText(values, { proposed: false, signIn });
    expect(text({ auth: "basic", tokenHeader: "X-Key", tokenQuery: "key" })).not.toMatch(
      /token_(header|query)/,
    );
    const both = text({ auth: "token", tokenHeader: "X-Key", tokenQuery: "key" });
    expect(both).toContain('token_header = "X-Key"');
    expect(both).not.toContain("token_query");
  });

  test("a keep's sign-in reads back as it was written", () => {
    for (const signIn of [
      { auth: "basic" as const, tokenHeader: "X-Key", tokenQuery: "key" },
      { auth: "token" as const, tokenHeader: "X-Key", tokenQuery: "key" },
      { auth: "basic" as const, tokenHeader: null, tokenQuery: "key" },
    ]) {
      expect(proposalFile(null, values, { proposed: false, signIn }), signIn.auth).toHaveProperty(
        "text",
      );
    }
  });

  test("a file that would not read back is refused in fixed words", () => {
    expect(
      proposalFile(null, values, {
        proposed: false,
        signIn: { auth: "token", tokenHeader: "a b", tokenQuery: null },
      }),
    ).toEqual({ error: "the service file would not read back as proposed; nothing was written" });
  });
});

// Edges of a proposal's refusal list and of a servers template (behaviours 35 and 54), for an
// index or a proposal that did not come through the checks that usually shape them.
describe("a path without a slash, and a brace outside a template's variable", () => {
  test("an operation whose path holds no slash is counted under /", () => {
    const paths: Record<string, unknown> = {};
    for (let i = 0; i < PROPOSED_MAX_OPERATIONS + 1; i++) {
      paths[`/p${i}`] = { get: { operationId: `p${i}` } };
    }
    const index = buildIndex({ openapi: "3.0.3", info: { title: "x" }, paths });
    (index.operations[0] as { path: string }).path = "plain";
    expect(scopeProblem(index, { only: [] })).toContain(`${UNTRUSTED_OPEN}\n/ 1\n`);
  });

  test("a template whose label keeps a brace fits no host, even a host that holds one", () => {
    const p = checkProposal(PET, { taken: [] });
    const registrable = () => "shop.example";
    const servers = (url: string) => ({
      servers: [url],
      templates: [{ url, variables: { v: null } }],
    });
    expect(
      namesBase(
        servers("https://x{v}.shop.example"),
        { ...p, origin: "https://xab.shop.example" },
        { registrable },
      ),
    ).toBe(true);
    expect(
      namesBase(
        servers("https://x{v}}.shop.example"),
        { ...p, origin: "https://xab}.shop.example" },
        { registrable },
      ),
    ).toBe(false);
  });
});
