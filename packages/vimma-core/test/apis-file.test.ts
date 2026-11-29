// apis.toml, the file of services an agent may call (docs/specs/agent-apis.md, behaviours 1 to 4,
// decisions 2 to 4): `[api.<name>]` tables and nothing else, each checked strictly, with every
// error at its line, and a `base` that can only be an https origin that is not local.
import { describe, expect, test } from "vitest";
import {
  APIS_FILE,
  MAX_APIS_FILE_BYTES,
  MAX_SERVICES,
  checkBase,
  isLocalHost,
  parseApisFile,
} from "../src/config/apis-file.mjs";
import { DEFAULT_MAX_CHARS } from "../src/api/api-reply.mjs";

const SAMPLE = [
  "[api.github]",
  'spec = "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json"',
  'base = "https://api.github.com"',
  'auth = "token"',
  'only = ["issues", "pulls", "/repos/"]',
  'sites = ["github.com"]',
  "",
  "[api.petstore]",
  'spec = "petstore.json"          # a file beside apis.toml',
  'base = "https://petstore3.swagger.io/api/v3"',
  "",
].join("\n");

/** The errors of a file as `line path: message`, for compact expectations. */
const errorsOf = (text: string) =>
  parseApisFile(text).errors.map((e) => `${e.line ?? "-"} ${e.path}: ${e.message}`);

/** The one error of a single service with `key = value` added to a valid entry. */
const oneEntry = (lines: string[]) =>
  ["[api.s]", 'spec = "https://example.com/openapi.json"', ...lines].join("\n");

describe("parseApisFile", () => {
  test("reads [api.<name>] tables and nothing else", () => {
    const r = parseApisFile(SAMPLE);
    expect(r.errors).toEqual([]);
    expect(r.services).toEqual([
      {
        name: "github",
        line: 1,
        spec: "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json",
        specIsUrl: true,
        base: "https://api.github.com",
        origin: "https://api.github.com",
        auth: "token",
        tokenHeader: null,
        only: ["issues", "pulls", "/repos/"],
        readOps: [],
        write: true,
        maxChars: DEFAULT_MAX_CHARS,
        sites: ["github.com"],
        proposed: false,
      },
      {
        name: "petstore",
        line: 8,
        spec: "petstore.json",
        specIsUrl: false,
        base: "https://petstore3.swagger.io/api/v3",
        origin: "https://petstore3.swagger.io",
        auth: "none",
        tokenHeader: null,
        only: [],
        readOps: [],
        write: true,
        maxChars: DEFAULT_MAX_CHARS,
        sites: [],
        proposed: false,
      },
    ]);
  });

  test("every key of a service is read", () => {
    const r = parseApisFile(
      oneEntry([
        'base = "https://api.example.com/v1/"',
        'auth = "token"',
        'token_header = "X-Api-Key"',
        'only = ["/v1/items"]',
        'read_ops = ["searchItems", "render.markdown"]',
        "write = false",
        "max_chars = 1000",
        'sites = ["example.com", "www.example.com"]',
        "proposed = true",
      ]),
    );
    expect(r.errors).toEqual([]);
    expect(r.services?.[0]).toMatchObject({
      base: "https://api.example.com/v1",
      tokenHeader: "X-Api-Key",
      only: ["/v1/items"],
      readOps: ["searchItems", "render.markdown"],
      write: false,
      maxChars: 1000,
      sites: ["example.com", "www.example.com"],
      proposed: true,
    });
  });

  test("an empty file holds no service; a file without [api] tables too", () => {
    expect(parseApisFile("")).toEqual({ services: [], errors: [] });
    expect(parseApisFile("# nothing yet\n")).toEqual({ services: [], errors: [] });
  });

  test("spec is an https address or a file path", () => {
    for (const spec of ["/etc/apis/x.json", "~/apis/x.json", "sub/x.json", "./x.json"]) {
      const r = parseApisFile(
        oneEntry(['base = "https://a.example"']).replace(/spec = .*/, `spec = "${spec}"`),
      );
      expect(r.errors).toEqual([]);
      expect(r.services?.[0]).toMatchObject({ spec, specIsUrl: false });
    }
    for (const spec of [
      "http://example.com/openapi.json",
      "file:///etc/passwd",
      "ftp://example.com/x.json",
      "javascript:alert(1)",
      "data:application/json,{}",
      "https://",
      "",
      "a\u0000b.json",
      "x.json\nbase = 1",
    ]) {
      const text = oneEntry(['base = "https://a.example"']).replace(
        /spec = .*/,
        `spec = ${JSON.stringify(spec)}`,
      );
      expect(errorsOf(text), spec).toEqual([expect.stringMatching(/^2 api\.s\.spec: /)]);
    }
  });

  test("spec and base are required", () => {
    expect(errorsOf("[api.s]\n")).toEqual([
      "1 api.s: spec is required: the address or file of the service's OpenAPI description",
      "1 api.s: base is required: the https address requests go to",
    ]);
  });

  test("more than 32 services, a bad name and an unknown key are errors with their line", () => {
    const many = Array.from(
      { length: MAX_SERVICES + 1 },
      (_, i) => `[api.s${i}]\nspec = "x.json"\nbase = "https://a.example"\n`,
    ).join("");
    expect(errorsOf(many)).toEqual([
      `${MAX_SERVICES * 3 + 1} api.s${MAX_SERVICES}: more than ${MAX_SERVICES} services; this one is not read`,
    ]);

    for (const name of ["GitHub", "1api", "-x", "a_b", "a.b", "a".repeat(33), "ä", ""]) {
      const text = `[api.${JSON.stringify(name)}]\nspec = "x.json"\nbase = "https://a.example"\n`;
      expect(errorsOf(text), name).toEqual([
        expect.stringMatching(/^1 api\..*: a service's name is 1 to 32 characters/),
      ]);
    }
    expect(
      errorsOf(`[api.${"a".repeat(32)}]\nspec = "x.json"\nbase = "https://a.example"\n`),
    ).toEqual([]);

    expect(errorsOf('schema = 1\n[api.s]\nspec = "x.json"\nbase = "https://a.example"\n')).toEqual([
      "1 schema: apis.toml holds only [api.<name>] tables",
    ]);
    expect(errorsOf("[mcp]\nx = 1\n")).toEqual(["1 mcp: apis.toml holds only [api.<name>] tables"]);
    expect(errorsOf('api = "x"\n')).toEqual(["1 api: apis.toml holds only [api.<name>] tables"]);
    expect(errorsOf("[api]\ns = 1\n")).toEqual([
      "2 api.s: a service is a table: [api.s] with spec and base",
    ]);
    expect(errorsOf(oneEntry(['base = "https://a.example"', "bsae = 1"]))).toEqual([
      "4 api.s.bsae: unknown key; a service has spec, base, auth, token_header, only, read_ops, write, max_chars, sites and proposed",
    ]);
    expect(errorsOf(oneEntry(['base = "https://a.example"', "__proto__ = 1"]))).toEqual([
      expect.stringMatching(/^4 api\.s\.__proto__: unknown key/),
    ]);
  });

  test("every value is checked, at its line", () => {
    const bad: [string, RegExp][] = [
      ['auth = "cookies"', /auth is "none" or "token"/],
      ['auth = "Token"', /auth is "none" or "token"/],
      ["write = 1", /write is true or false/],
      ['proposed = "yes"', /proposed is true or false/],
      ["max_chars = 999", /max_chars is an integer from 1000 to 500000/],
      ["max_chars = 500001", /max_chars is an integer from 1000 to 500000/],
      ["max_chars = 2000.5", /max_chars is an integer from 1000 to 500000/],
      ["max_chars = 99999999999999999999", /max_chars is an integer from 1000 to 500000/],
      ['only = "issues"', /only is a list of strings/],
      ["only = [1]", /only is a list of strings/],
      ['only = [""]', /only is a list of strings/],
      ['only = ["a\\nb"]', /only is a list of strings/],
      ['read_ops = ["delete repo"]', /read_ops is a list of operation ids/],
      ['read_ops = ["a\\u0000"]', /read_ops is a list of operation ids/],
      ['sites = ["https://github.com"]', /sites is a list of host names/],
      ['sites = ["github.com/x"]', /sites is a list of host names/],
      ['sites = ["gіthub.com"]', /sites is a list of host names/],
      ['token_header = "X-Key: v"', /token_header is a header name/],
      ['token_header = "X-Key\\r\\nX-Admin"', /token_header is a header name/],
      ['token_header = ""', /token_header is a header name/],
      ['token_header = "Host"', /token_header cannot be Host/],
      ['token_header = "cookie"', /token_header cannot be cookie/],
      ['token_header = "Content-Length"', /token_header cannot be Content-Length/],
      ['token_header = "Transfer-Encoding"', /token_header cannot be Transfer-Encoding/],
      ['token_header = "Proxy-Authorization"', /token_header cannot be Proxy-Authorization/],
      ['token_header = "Sec-Fetch-Site"', /token_header cannot be Sec-Fetch-Site/],
      ['token_header = "X-Forwarded-For"', /token_header cannot be X-Forwarded-For/],
      ['token_header = "Forwarded"', /token_header cannot be Forwarded/],
      ['token_header = "X-HTTP-Method-Override"', /token_header cannot be X-HTTP-Method-Override/],
      ['token_header = "Range"', /token_header cannot be Range/],
    ];
    for (const [line, message] of bad) {
      const errors = parseApisFile(oneEntry(['base = "https://a.example"', line])).errors;
      expect(errors, line).toHaveLength(1);
      expect(errors[0]?.line, line).toBe(4);
      expect(errors[0]?.message, line).toMatch(message);
    }
    const tooMany = `only = [${Array.from({ length: 101 }, (_, i) => `"t${i}"`).join(", ")}]`;
    expect(errorsOf(oneEntry(['base = "https://a.example"', tooMany]))).toEqual([
      expect.stringMatching(/^4 api\.s\.only: only is a list of strings .*at most 100/),
    ]);
  });

  test("a path in only that keeps every operation or none is an error (decision 26)", () => {
    const every = /only's path .* keeps every operation, so the rest of only does nothing/;
    const none = /only's path .* can match no operation: a path has no empty, \. or \.\. segment/;
    const bad: [string, RegExp][] = [
      ['only = ["/"]', every],
      ['only = ["issues", "//"]', every],
      ['only = ["///"]', every],
      ['only = ["//repos"]', none],
      ['only = ["/repos//issues"]', none],
      ['only = ["/repos/../admin"]', none],
      ['only = ["/repos/./x"]', none],
      ['only = ["/repos?page=2"]', none],
      ['only = ["/repos#x"]', none],
      ['only = ["/repos issues"]', none],
      ['only = ["/repos\\\\x"]', none],
    ];
    for (const [line, message] of bad) {
      const errors = parseApisFile(oneEntry(['base = "https://a.example"', line])).errors;
      expect(errors, line).toHaveLength(1);
      expect(errors[0]?.line, line).toBe(4);
      expect(errors[0]?.path, line).toBe("api.s.only");
      expect(errors[0]?.message, line).toMatch(message);
    }
    for (const line of [
      "only = []",
      'only = ["/repos", "/repos/", "/repos//", "/repos/{owner}", "issues", "a b"]',
    ]) {
      expect(errorsOf(oneEntry(['base = "https://a.example"', line])), line).toEqual([]);
    }
  });

  test("base must be https, with no user name, query or fragment", () => {
    const refused = [
      "http://api.example.com",
      "HTTPS://api.example.com",
      "https:api.example.com",
      "https:/api.example.com",
      "https:///api.example.com",
      "//api.example.com",
      "api.example.com",
      "wss://api.example.com",
      "https://user@api.example.com",
      "https://user:pw@api.example.com",
      "https://@api.example.com",
      "https://api.example.com@evil.example",
      "https://api.example.com\\@evil.example",
      "https://api.example.com\\evil",
      "https://api.example.com?x=1",
      "https://api.example.com/v1?",
      "https://api.example.com#frag",
      "https://api.example.com/v1#",
      "https://api.example.com/a/../b",
      "https://api.example.com/a/./b",
      "https://api.example.com/a;b/..;",
      "https://api.example.com/v1/..;x/admin",
      "https://api.example.com/a/%2e%2e/b",
      "https://api.example.com/a%2fb",
      "https://api.example.com/a%5cb",
      "https://api.example.com//v1",
      "https://api.example.com/v1 x",
      "https://api.example.com/v1\t",
      " https://api.example.com",
      "https://api.example.com\r\nHost: evil",
      "https://api.example.com:0",
      "https://api.example.com:65536",
      "https://api.example.com:",
      "https://api.example.com:44a",
      "https://аpi.example.com",
      "https://xn--pi-7lc.example.com​",
      "https://ａpi.example.com",
      "https://api.example。com",
      "https://api%2eexample.com",
      "https://api..example.com",
      "https://-api.example.com",
      "https://api_x.example.com",
      "https://" + "a".repeat(64) + ".example.com",
      "https://a.example/" + "b".repeat(2100),
      "",
    ];
    for (const base of refused) {
      expect(checkBase(base), JSON.stringify(base)).toEqual({
        ok: false,
        message: expect.any(String),
      });
    }
  });

  test("a base is kept in one form: lower-case host, no default port or trailing slash", () => {
    expect(checkBase("https://API.Example.com/")).toEqual({
      ok: true,
      base: "https://api.example.com",
      origin: "https://api.example.com",
    });
    expect(checkBase("https://api.example.com:443/v3/")).toEqual({
      ok: true,
      base: "https://api.example.com/v3",
      origin: "https://api.example.com",
    });
    expect(checkBase("https://api.example.com:8443/a/b")).toEqual({
      ok: true,
      base: "https://api.example.com:8443/a/b",
      origin: "https://api.example.com:8443",
    });
    expect(checkBase("https://xn--bcher-kva.example/api")).toEqual({
      ok: true,
      base: "https://xn--bcher-kva.example/api",
      origin: "https://xn--bcher-kva.example",
    });
    expect(checkBase("https://api.example.com./v1")).toEqual({
      ok: true,
      base: "https://api.example.com./v1",
      origin: "https://api.example.com.",
    });
    expect(checkBase("https://8.8.8.8/x")).toMatchObject({ ok: true, base: "https://8.8.8.8/x" });
    expect(checkBase("https://[2606:4700::1111]/")).toMatchObject({
      ok: true,
      base: "https://[2606:4700::1111]",
    });
  });

  test("a local, private, link-local, shared or unspecified address and a local name are refused", () => {
    const local = [
      "localhost",
      "LOCALHOST",
      "localhost.",
      "api.localhost",
      "printer.local",
      "printer.local.",
      "db.internal",
      "router.home.arpa",
      "intranet",
      "127.0.0.1",
      "127.1.2.3",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.255",
      "0.0.0.0",
      "0.1.2.3",
      "224.0.0.1",
      "255.255.255.255",
      "240.0.0.1",
      "[::1]",
      "[::]",
      "[0:0:0:0:0:0:0:1]",
      "[fe80::1]",
      "[febf::1]",
      "[fc00::1]",
      "[fd12:3456::1]",
      "[fec0::1]",
      "[ff02::1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:7f00:1]",
      "[::ffff:10.0.0.1]",
      "[::ffff:a9fe:a9fe]",
      "[::127.0.0.1]",
      "[64:ff9b::7f00:1]",
      "[64:ff9b::c0a8:101]",
      "[2002:7f00:1::]",
      "[2002:c0a8:101::1]",
      "[::ffff:0:7f00:1]",
      "[::ffff:0:a00:1]",
      "[64:ff9b:1::a00:1]",
      "[2001::1]",
      "[2001:0:4136:e378:8000:63bf:3fff:fdd2]",
      "[100::1]",
      "192.0.0.1",
      "192.0.2.1",
      "198.18.0.1",
      "198.19.255.255",
      "198.51.100.1",
      "203.0.113.1",
      "nas.lan",
      "router.home",
      "git.corp",
      "wiki.intranet",
      "db.private",
      "box.localdomain",
    ];
    for (const host of local) {
      expect(isLocalHost(host.toLowerCase()), host).toBe(true);
      expect(checkBase(`https://${host}/api`), host).toEqual({
        ok: false,
        message: expect.stringMatching(/local/),
      });
    }
    for (const host of [
      "api.github.com",
      "8.8.8.8",
      "172.32.0.1",
      "172.15.255.255",
      "100.128.0.1",
      "100.63.255.255",
      "192.169.0.1",
      "[2606:4700::1111]",
      "[64:ff9b::808:808]",
      "[2002:808:808::1]",
      "localhost.example.com",
      "local.example.com",
      "lan.example.com",
      "198.20.0.1",
      "192.0.3.1",
      "[2001:4860:4860::8888]",
    ]) {
      expect(isLocalHost(host), host).toBe(false);
    }
  });

  test("an address the URL parser would read as another one is refused, not rewritten", () => {
    // WHATWG URL reads these as 127.0.0.1; the file must say what requests go to.
    for (const host of [
      "2130706433",
      "0x7f000001",
      "0x7f.1",
      "127.1",
      "0177.0.0.1",
      "017700000001",
    ]) {
      expect(checkBase(`https://${host}/`), host).toEqual({
        ok: false,
        message: expect.any(String),
      });
    }
    expect(checkBase("https://0x08080808/")).toEqual({ ok: false, message: expect.any(String) });
  });

  test("errors name the file and their line; a file with an error keeps no service", () => {
    const text = [
      "[api.ok]",
      'spec = "x.json"',
      'base = "https://a.example"',
      "",
      "[api.bad]",
      'spec = "x.json"',
      'base = "http://a.example"',
      "max_chars = 5",
    ].join("\n");
    const r = parseApisFile(text);
    expect(r.services).toBeNull();
    expect(r.errors).toEqual([
      {
        file: APIS_FILE,
        line: 7,
        path: "api.bad.base",
        message: "base must start with https:// (in lower case)",
      },
      {
        file: APIS_FILE,
        line: 8,
        path: "api.bad.max_chars",
        message: "max_chars is an integer from 1000 to 500000",
      },
    ]);
  });

  test("a file that is not TOML gives the parser's error with its line", () => {
    const r = parseApisFile('[api.s]\nspec = "x.json\n');
    expect(r.services).toBeNull();
    expect(r.errors).toEqual([expect.objectContaining({ file: APIS_FILE, line: 2 })]);
  });

  test("a file larger than its limit is not read", () => {
    const r = parseApisFile(`# ${"x".repeat(MAX_APIS_FILE_BYTES)}\n`);
    expect(r.services).toBeNull();
    expect(r.errors).toEqual([
      { file: APIS_FILE, path: "", message: "larger than 256 KiB; not read" },
    ]);
  });

  test("a value is never read from the prototype", () => {
    const r = parseApisFile(
      '[api.s]\nspec = "x.json"\nbase = "https://a.example"\n[api.__proto__]\nspec = "x.json"\nbase = "https://a.example"\n',
    );
    expect(r.services).toBeNull();
    expect(r.errors).toEqual([expect.objectContaining({ line: 4, path: "api.__proto__" })]);
    expect(({} as Record<string, unknown>).spec).toBeUndefined();
  });
});
