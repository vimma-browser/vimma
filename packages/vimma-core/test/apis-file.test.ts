// The services an agent may call, one file each in `apis/` beside config.toml
// (docs/specs/agent-apis.md, behaviours 2 to 4 and 27 to 29, decisions 2 to 4 and 27): a file's
// keys sit at its top level, the service's name is the file's name, each value is checked strictly
// with every error at its line, and a `base` can only be an https origin that is not local.
import { describe, expect, test } from "vitest";
import {
  MAX_PURPOSE_CHARS,
  MAX_SERVICE_FILE_BYTES,
  MAX_SERVICES,
  checkBase,
  editServiceFile,
  isLocalHost,
  onlyAfter,
  newestRemoved,
  overError,
  parseServiceFile,
  removedName,
  removedStems,
  serviceFiles,
  serviceStem,
} from "../src/config/apis-file.mjs";
import { proposalFile, proposalFileText } from "../src/api/api-propose.mjs";
import { DEFAULT_MAX_CHARS } from "../src/api/api-reply.mjs";

const GITHUB = [
  "# ~/.config/vimma/apis/github.toml",
  'spec = "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json"',
  'base = "https://api.github.com"',
  'auth = "token"',
  'purpose = "triage the open issues of my repositories"',
  'only = ["issues", "/repos/{owner}/{repo}/labels"]',
  'sites = ["github.com"]',
  "",
].join("\n");

/** One service file's parse, as `s.toml`. */
const parseOne = (text: string, fileName = "s.toml") => parseServiceFile(fileName, text);

/** The errors of a file as `line path: message`, for compact expectations. */
const errorsOf = (text: string, fileName = "s.toml") =>
  parseOne(text, fileName).errors.map((e) => `${e.line ?? "-"} ${e.path}: ${e.message}`);

/** A valid service file's first line with `lines` after it. */
const oneEntry = (lines: string[]) =>
  ['spec = "https://example.com/openapi.json"', ...lines].join("\n");

describe("parseServiceFile", () => {
  test("a service file holds the keys at its top level and nothing else", () => {
    const r = parseOne(GITHUB, "github.toml");
    expect(r.errors).toEqual([]);
    expect(r.service).toEqual({
      name: "github",
      file: "apis/github.toml",
      line: 1,
      source: "published",
      site: null,
      spec: "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json",
      specIsUrl: true,
      base: "https://api.github.com",
      origin: "https://api.github.com",
      auth: "token",
      tokenHeader: null,
      tokenQuery: null,
      only: ["issues", "/repos/{owner}/{repo}/labels"],
      readOps: [],
      write: true,
      maxChars: DEFAULT_MAX_CHARS,
      sites: ["github.com"],
      proposed: false,
      purpose: "triage the open issues of my repositories",
      enabled: true,
      writeAllowance: true,
      headers: [],
    });
    // A table, the old `[api.<name>]` form included, is an error at its line.
    expect(errorsOf('[api.s]\nspec = "x.json"\nbase = "https://a.example"\n')).toEqual([
      "1 api: a service file holds keys at its top level, and no table but [headers]",
      "- : spec is required: the address or file of the service's OpenAPI description",
      "- : base is required: the https address requests go to",
    ]);
    // `[headers]` is the one table a service file holds (behaviour 52); any other is an error.
    expect(errorsOf(oneEntry(['base = "https://a.example"', "[extra]", 'X = "y"']))).toEqual([
      "3 extra: a service file holds keys at its top level, and no table but [headers]",
    ]);
  });

  test("a headers table refuses names that look like credentials", () => {
    const file = (lines: string[], top: string[] = []) =>
      oneEntry(['base = "https://a.example"', ...top, "[headers]", ...lines]);
    const r = parseOne(
      file(['X-GitHub-Api-Version = "2022-11-28"', '"Accept-Language" = "fi, en;q=0.5"']),
    );
    expect(r.errors).toEqual([]);
    expect(r.service?.headers).toEqual([
      ["X-GitHub-Api-Version", "2022-11-28"],
      ["Accept-Language", "fi, en;q=0.5"],
    ]);
    // Without a table, none.
    expect(parseOne(oneEntry(['base = "https://a.example"'])).service?.headers).toEqual([]);
    // A credential belongs in Vimma's store, sent in token_header: each refusal says so, at the
    // name's own line.
    const credential = /^headers cannot hold .*: a credential goes in Vimma's store/;
    const bad: [string, RegExp][] = [
      ['Authorization = "Bearer abc"', credential],
      ['authorization = "Basic abc"', credential],
      ['X-Api-Key = "abc"', credential],
      ['X-KEY = "abc"', credential],
      ['X-Auth-User = "me"', credential],
      ['X-Access-Token = "abc"', credential],
      ['Client-Secret = "abc"', credential],
      ['X-Session-Id = "abc"', credential],
      ['Idempotency-Key = "abc"', credential],
      ['X-Password = "hunter2"', credential],
      ['X-Passwd = "hunter2"', credential],
      ['X-Passphrase = "a b c"', credential],
      ['X-Credential = "abc"', credential],
      ['X-Signature = "abc"', credential],
      ['X-CSRF = "abc"', credential],
      ['X-JWT = "abc"', credential],
      ['X-Bearer = "abc"', credential],
      // Headers some servers route by, as they do by the method-override ones.
      ['X-Original-URL = "/admin"', /^headers cannot hold X-Original-URL: the browser sets it/],
      ['X-Rewrite-URL = "/admin"', /^headers cannot hold X-Rewrite-URL: the browser sets it/],
      ['X-Original-Host = "evil.example"', /^headers cannot hold X-Original-Host: the browser/],
      ['X-Host = "evil.example"', /^headers cannot hold X-Host: the browser sets it/],
      ['X-HTTP-Host-Override = "e.example"', /^headers cannot hold X-HTTP-Host-Override: the/],
      ['__proto__ = "x"', /^headers holds header names such as X-Api-Version/],
      // An empty value is one the network layer drops, so it would be shown and never sent.
      ['X-Empty = ""', /^a header's value is 1 to 256 printable ASCII/],
      ['Cookie = "sid=abc"', /^headers cannot hold Cookie: the browser sets it/],
      ['Host = "evil.example"', /^headers cannot hold Host: the browser sets it/],
      ['Content-Type = "text/plain"', /^headers cannot hold Content-Type: the browser sets it/],
      [
        'Proxy-Authorization = "x"',
        /^headers cannot hold Proxy-Authorization: the browser sets it/,
      ],
      ['Sec-Fetch-Site = "none"', /^headers cannot hold Sec-Fetch-Site: the browser sets it/],
      ['X-Forwarded-For = "1.2.3.4"', /^headers cannot hold X-Forwarded-For: the browser sets it/],
      ['"X Bad" = "v"', /^headers holds header names such as X-Api-Version/],
      ['"X-Bad:" = "v"', /^headers holds header names such as X-Api-Version/],
      ['X-Line = "a\\r\\nX-Admin: 1"', /^a header's value is 1 to 256 printable ASCII/],
      ['X-Wide = "caf\u00e9"', /^a header's value is 1 to 256 printable ASCII/],
      [`X-Long = "${"v".repeat(257)}"`, /^a header's value is 1 to 256 printable ASCII/],
      ["X-Number = 1", /^a header's value is 1 to 256 printable ASCII/],
    ];
    for (const [line, message] of bad) {
      const errors = parseOne(file([line])).errors;
      expect(errors, line).toHaveLength(1);
      expect(errors[0]?.line, line).toBe(4);
      expect(errors[0]?.message, line).toMatch(message);
      expect(errors[0]?.message, line).toMatch(/token_header|value/);
    }
    // The name token_header holds is the token's.
    expect(errorsOf(file(['X-Tenant = "acme"'], ['token_header = "X-Tenant"']))).toEqual([
      "5 headers.X-Tenant: headers cannot hold X-Tenant: token_header sends the token in it",
    ]);
    expect(
      errorsOf(file(['x-tenant = "acme"'], ['auth = "token"', 'token_header = "X-Tenant"'])),
    ).toEqual([
      "6 headers.x-tenant: headers cannot hold x-tenant: token_header sends the token in it",
    ]);
    // A name twice, in any case, and more than 8 names.
    expect(errorsOf(file(['X-A = "1"', 'x-a = "2"']))).toEqual([
      "5 headers.x-a: headers holds x-a twice (header names are the same in any case)",
    ]);
    expect(errorsOf(file(Array.from({ length: 9 }, (_, i) => `X-H${i} = "v"`)))).toEqual([
      "3 headers: headers holds at most 8 header names",
    ]);
    expect(errorsOf(oneEntry(['base = "https://a.example"', 'headers = "X-A: 1"']))).toEqual([
      "3 headers: headers is a table of header names and their values, written [headers]",
    ]);
  });

  test("every key of a service is read", () => {
    const r = parseOne(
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
    expect(r.service).toMatchObject({
      base: "https://api.example.com/v1",
      tokenHeader: "X-Api-Key",
      only: ["/v1/items"],
      readOps: ["searchItems", "render.markdown"],
      write: false,
      maxChars: 1000,
      sites: ["example.com", "www.example.com"],
      proposed: true,
      purpose: null,
    });
  });

  test("the service's name is the file's name, and a bad file name is an error", () => {
    const body = 'spec = "x.json"\nbase = "https://a.example"\n';
    expect(parseOne(body, "petstore.toml").service?.name).toBe("petstore");
    expect(parseOne(body, `${"a".repeat(32)}.toml`).errors).toEqual([]);
    for (const name of ["GitHub", "1api", "-x", "a_b", "a.b", "a".repeat(33), "ä", "My API"]) {
      expect(errorsOf(body, `${name}.toml`), name).toEqual([
        "- : a service file is named <name>.toml, where the name is 1 to 32 characters of a-z, " +
          "0-9 and -, starting with a letter",
      ]);
    }
    expect(errorsOf(oneEntry(['base = "https://a.example"', "bsae = 1"]))).toEqual([
      "3 bsae: unknown key; a service has source, site, spec, base, auth, token_header, token_query, only, read_ops, write, max_chars, sites, proposed, write_allowance, shared_sign_in, purpose, enabled, headers and defaults",
    ]);
    expect(errorsOf(oneEntry(['base = "https://a.example"', "__proto__ = 1"]))).toEqual([
      expect.stringMatching(/^3 __proto__: unknown key/),
    ]);
  });

  test("purpose is 1 to 120 printable characters on one line", () => {
    for (const purpose of ["x", "list the pets that are sold", "ä".repeat(MAX_PURPOSE_CHARS)]) {
      const r = parseOne(
        oneEntry(['base = "https://a.example"', `purpose = ${JSON.stringify(purpose)}`]),
      );
      expect(r.errors, purpose).toEqual([]);
      expect(r.service?.purpose).toBe(purpose);
    }
    for (const purpose of [
      "",
      "   ",
      "a\nb",
      "a\u0000",
      "a\u202eb",
      "x".repeat(MAX_PURPOSE_CHARS + 1),
    ]) {
      expect(
        errorsOf(oneEntry(['base = "https://a.example"', `purpose = ${JSON.stringify(purpose)}`])),
        JSON.stringify(purpose),
      ).toEqual([
        `3 purpose: purpose is 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what the service is for`,
      ]);
    }
    expect(errorsOf(oneEntry(['base = "https://a.example"', "purpose = 1"]))).toHaveLength(1);
  });

  test("the file a proposal or a keep writes reads back as the same service", () => {
    const p = {
      name: "petstore",
      spec: "https://petstore3.swagger.io/api/v3/openapi.json",
      base: "https://petstore3.swagger.io/api/v3",
      purpose: null,
      only: [],
    };
    expect(proposalFileText(p)).toBe(
      [
        'spec = "https://petstore3.swagger.io/api/v3/openapi.json"',
        'base = "https://petstore3.swagger.io/api/v3"',
        "write = false",
        "proposed = true",
        "",
      ].join("\n"),
    );
    const r = proposalFile(null, p);
    expect(r).toEqual({ text: proposalFileText(p) });
    expect(parseOne(proposalFileText(p), "petstore.toml").service).toMatchObject({
      name: "petstore",
      file: "apis/petstore.toml",
      write: false,
      proposed: true,
      auth: "none",
    });
    // Vimma never replaces a file: one of that name, whatever it holds, refuses the write.
    expect(proposalFile("", p)).toEqual({
      error: "apis/petstore.toml exists now; nothing was written",
    });
    expect(proposalFile(null, { ...p, base: 'https://a.example"\nwrite = true\n#' })).toEqual({
      error: "the proposal is not one Vimma checked; nothing was written",
    });
  });

  test("spec is an https address or a file path", () => {
    for (const spec of ["/etc/apis/x.json", "~/apis/x.json", "sub/x.json", "./x.json"]) {
      const r = parseOne(
        oneEntry(['base = "https://a.example"']).replace(/spec = .*/, `spec = "${spec}"`),
      );
      expect(r.errors).toEqual([]);
      expect(r.service).toMatchObject({ spec, specIsUrl: false });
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
      expect(errorsOf(text), spec).toEqual([expect.stringMatching(/^1 spec: /)]);
    }
  });

  test("spec and base are required", () => {
    expect(errorsOf("")).toEqual([
      "- : spec is required: the address or file of the service's OpenAPI description",
      "- : base is required: the https address requests go to",
    ]);
  });

  test("every value is checked, at its line", () => {
    const bad: [string, RegExp][] = [
      ['auth = "cookies"', /auth is "none", "token" or "basic"/],
      ['auth = "Token"', /auth is "none", "token" or "basic"/],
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
      const errors = parseOne(oneEntry(['base = "https://a.example"', line])).errors;
      expect(errors, line).toHaveLength(1);
      expect(errors[0]?.line, line).toBe(3);
      expect(errors[0]?.message, line).toMatch(message);
    }
    const tooMany = `only = [${Array.from({ length: 101 }, (_, i) => `"t${i}"`).join(", ")}]`;
    expect(errorsOf(oneEntry(['base = "https://a.example"', tooMany]))).toEqual([
      expect.stringMatching(/^3 only: only is a list of strings .*at most 100/),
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
      const errors = parseOne(oneEntry(['base = "https://a.example"', line])).errors;
      expect(errors, line).toHaveLength(1);
      expect(errors[0]?.line, line).toBe(3);
      expect(errors[0]?.path, line).toBe("only");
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

  test("errors name the file and their line; a file with an error holds no service", () => {
    const r = parseOne(
      ['spec = "x.json"', 'base = "http://a.example"', "max_chars = 5"].join("\n"),
      "bad.toml",
    );
    expect(r.service).toBeNull();
    expect(r.errors).toEqual([
      {
        file: "apis/bad.toml",
        line: 2,
        path: "base",
        message: "base must start with https:// (in lower case)",
      },
      {
        file: "apis/bad.toml",
        line: 3,
        path: "max_chars",
        message: "max_chars is an integer from 1000 to 500000",
      },
    ]);
  });

  // Behaviour 60: the service's view of a file with an error shows what could still be read.
  test("a file with an error keeps the values that passed their own checks", () => {
    const r = parseOne(
      [
        'spec = "https://example.com/openapi.json"',
        'base = "http://a.example"',
        'auth = "token"',
        'token_header = "X Key"',
        'only = ["issues"]',
        "write = false",
        'purpose = "read the issues"',
      ].join("\n"),
      "bad.toml",
    );
    expect(r.service).toBeNull();
    expect(r.partial).toEqual({
      spec: "https://example.com/openapi.json",
      base: undefined,
      origin: undefined,
      auth: "token",
      tokenHeader: undefined,
      tokenQuery: null,
      only: ["issues"],
      write: false,
      writeAllowance: true,
      proposed: false,
      purpose: "read the issues",
    });
    // A key left out takes its default; one with a bad value is not read.
    expect(parseOne('base = "https://a.example"\nwrite = 3\npurpose = ""\n').partial).toEqual({
      spec: undefined,
      base: "https://a.example",
      origin: "https://a.example",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: [],
      write: undefined,
      writeAllowance: true,
      proposed: false,
      purpose: undefined,
    });
    // A file that is not TOML, or is not read at all, keeps nothing; a file that reads has none.
    expect(parseOne('base = "https://a.example"\nspec = "x.json\n').partial).toEqual({});
    expect(parseOne("x = 1", "Bad Name.toml").partial).toEqual({});
    expect(parseOne(GITHUB, "github.toml").partial).toBeUndefined();
  });

  test("a file that is not TOML gives the parser's error with its line", () => {
    const r = parseOne('base = "https://a.example"\nspec = "x.json\n');
    expect(r.service).toBeNull();
    expect(r.errors).toEqual([expect.objectContaining({ file: "apis/s.toml", line: 2 })]);
  });

  test("a file larger than its limit is not read", () => {
    const r = parseOne(`# ${"x".repeat(MAX_SERVICE_FILE_BYTES)}\n`);
    expect(r.service).toBeNull();
    expect(r.errors).toEqual([
      { file: "apis/s.toml", path: "", message: "larger than 64 KiB; not read" },
    ]);
  });

  test("a value is never read from the prototype", () => {
    const r = parseOne('base = "https://a.example"\n[__proto__]\nspec = "x.json"\n');
    expect(r.service).toBeNull();
    expect(r.errors[0]).toEqual(expect.objectContaining({ line: 2, path: "__proto__" }));
    expect(({} as Record<string, unknown>).spec).toBeUndefined();
  });
});

describe("the folder", () => {
  test("each .toml file is a service file; descriptions and removed copies are not", () => {
    expect(serviceStem("github.toml")).toBe("github");
    expect(serviceStem("My API.toml")).toBe("My API");
    for (const f of [
      "github.json",
      "github.toml.removed",
      "github.toml.removed.2",
      ".toml",
      ".x.toml",
      "apis.toml~",
    ]) {
      expect(serviceStem(f), f).toBeNull();
    }
    expect(serviceFiles(["b.toml", "a.json", "a.toml", "c.toml.removed"])).toEqual({
      read: ["a.toml", "b.toml"],
      over: [],
    });
  });

  test("at most 32 service files are read, in name order; the rest are errors", () => {
    const names = Array.from(
      { length: MAX_SERVICES + 2 },
      (_, i) => `s${String(i).padStart(2, "0")}.toml`,
    );
    const r = serviceFiles([...names].reverse());
    expect(r.read).toEqual(names.slice(0, MAX_SERVICES));
    expect(r.over).toEqual(names.slice(MAX_SERVICES));
    expect(overError("s33.toml")).toEqual({
      file: "apis/s33.toml",
      path: "",
      message: "more than 32 service files; this one is not read (files are read in name order)",
    });
  });

  test("a removed copy never takes the name of an earlier one, and restore takes the newest", () => {
    expect(removedName("github.toml", ["github.toml"])).toEqual({
      name: "github.toml.removed",
      n: 1,
    });
    const present = ["github.toml", "github.toml.removed", "github.toml.removed.2"];
    expect(removedName("github.toml", present)).toEqual({ name: "github.toml.removed.3", n: 3 });
    expect(removedName("github.json", present, 3)).toEqual({ name: "github.json.removed.3", n: 3 });
    const full = [
      "x.toml.removed",
      ...Array.from({ length: 19 }, (_, i) => `x.toml.removed.${i + 2}`),
    ];
    expect(removedName("x.toml", full)).toBeNull();
    expect(newestRemoved("github.toml", present)).toEqual({ name: "github.toml.removed.2", n: 2 });
    expect(
      newestRemoved("github.toml", ["github.toml.removed.x", "github.toml.removed.21"]),
    ).toBeNull();
    expect(newestRemoved("git.toml", present)).toBeNull();
    expect(
      removedStems([...present, "My API.toml.removed", "a.json.removed", ".h.toml.removed"]),
    ).toEqual(["My API", "github"]);
  });
});

// Behaviours 43 to 45, decision 38: `:api confirm`, `:api set <name> write` and the token step
// each rewrite one line of a service's file, or add it, and leave every other line as it is.
describe("editServiceFile", () => {
  const FILE = [
    "# kept from an agent's proposal",
    'spec = "https://pets.example/openapi.json"',
    'base = "https://pets.example/v1"   # the API',
    "",
    "write = false # reads only for now",
    "proposed = true",
    'purpose = "list the pets"',
    "",
  ].join("\n");
  const edit = (text: string, edits: Parameters<typeof editServiceFile>[2]) =>
    editServiceFile("pets.toml", text, edits);
  const textOf = (r: ReturnType<typeof editServiceFile>) => {
    if ("error" in r) throw new Error(r.error);
    return r.text;
  };

  test("a key a recorded file lacks goes above its first table, [defaults] alone or first", () => {
    // recorded-apis behaviour 59: a keep may write [defaults] without [headers].
    const base = 'source = "recorded"\nsite = "shop.example"\nonly = ["get-a"]\nwrite = false\n';
    for (const tables of [
      '\n[defaults]\n"storeId" = "K204"\n',
      '\n[defaults]\n"storeId" = "K204"\n\n[headers]\n"X-B" = "1"\n',
      '\n[headers]\n"X-B" = "1"\n\n[defaults]\n"storeId" = "K204"\n',
    ]) {
      for (const [key, value] of [
        ["enabled", false],
        ["write_allowance", false],
        ["shared_sign_in", true],
        ["max_chars", 5000n],
      ] as [Parameters<typeof editServiceFile>[2][number]["key"], boolean | bigint][]) {
        const r = editServiceFile("shop.toml", base + tables, [{ key, value }], { recorded: true });
        if ("error" in r) throw new Error(`${key}: ${r.error}`);
        const read = parseServiceFile("shop.toml", r.text, { recorded: true });
        expect(read.errors, key).toEqual([]);
        expect(read.service?.defaults, key).toEqual([["storeId", "K204"]]);
      }
    }
  });

  // recorded-apis behaviour 60, decision 40 (RA16): the `y` to a new recording's diff writes
  // the values it listed, each by its line alone: a changed line in place with its comment, a
  // new one after its table's last line, a table the file lacks at its end; no line is removed,
  // and a published service's file, a line the edit cannot rewrite and a full table are refused.
  test("the y to a new recording's diff writes the kept values it listed, line by line", () => {
    const base =
      'source = "recorded"\nsite = "shop.example"\nonly = ["get-a"]\nread_ops = ["get-a"]\n' +
      "write = false\n";
    const values = (
      defaults: [string, string | number | boolean][],
      headers: [string, string][] = [],
    ) => ({ values: { defaults, headers }, recorded: true });
    // Neither table yet: each is added at the end, its names quoted as a keep writes them.
    const added = editServiceFile(
      "shop.toml",
      base,
      [],
      values(
        [
          ["storeId", "K204"],
          ["filter[q]", "all"],
          ["companyId", 1],
          ["fresh", true],
        ],
        [["X-Shop-Build", "25104"]],
      ),
    );
    expect(textOf(added)).toBe(
      `${base}\n[defaults]\nstoreId = "K204"\n"filter[q]" = "all"\ncompanyId = 1\nfresh = true\n` +
        '\n[headers]\nX-Shop-Build = "25104"\n',
    );
    expect(parseServiceFile("shop.toml", textOf(added), { recorded: true }).service).toMatchObject({
      defaults: [
        ["storeId", "K204"],
        ["filter[q]", "all"],
        ["companyId", 1],
        ["fresh", true],
      ],
      headers: [["X-Shop-Build", "25104"]],
    });
    // A line in place, its comment and quoting kept; a new one after the table's last line; the
    // user's own line stays; read_ops narrowed in the same edit.
    const tables =
      '\n[defaults]\n"source" = "webshop" # the shop\nmine = "by hand"\n\n# build\n' +
      '[headers]\n"x-shop-build" = "25103"\n';
    const r = editServiceFile(
      "shop.toml",
      base + tables,
      [{ key: "read_ops", value: [] }],
      values(
        [
          ["source", "app"],
          ["storeId", "K204"],
        ],
        [["x-shop-build", "25104"]],
      ),
    );
    expect(textOf(r)).toBe(
      base.replace('read_ops = ["get-a"]', "read_ops = []") +
        '\n[defaults]\n"source" = "app" # the shop\nmine = "by hand"\nstoreId = "K204"\n\n' +
        '# build\n[headers]\n"x-shop-build" = "25104"\n',
    );
    // Only a recorded service's file holds them.
    expect(
      editServiceFile(
        "pets.toml",
        FILE,
        [],
        values([["storeId", "K204"]]) as Parameters<typeof editServiceFile>[3],
      ),
    ).toEqual({
      error: "apis/pets.toml: [defaults] is not set by a command; change it in the file",
    });
    // A table written inline, and a line past the reader's cap, are refused, nothing written.
    expect(
      editServiceFile(
        "shop.toml",
        `${base}defaults = { source = "webshop" }\n`,
        [],
        values([["storeId", "K204"]]),
      ),
    ).toEqual({
      error: "apis/shop.toml: [defaults] is not a plain table; change it in the file",
    });
    const full = Array.from({ length: 8 }, (_, i) => `"X-H${i}" = "1"`).join("\n");
    expect(
      editServiceFile(
        "shop.toml",
        `${base}\n[headers]\n${full}\n`,
        [],
        values([], [["X-New", "1"]]),
      ),
    ).toEqual({
      error: "apis/shop.toml would not read as a service with that change; nothing was written",
    });
    // A name the reader refuses is never written either.
    expect(editServiceFile("shop.toml", base, [], values([], [["Cookie", "a"]]))).toEqual({
      error: "apis/shop.toml would not read as a service with that change; nothing was written",
    });
  });

  test("confirm, set write and set auth each rewrite one line and keep the rest", () => {
    // confirm: the proposed line goes, and nothing else changes.
    const confirmed = textOf(edit(FILE, [{ key: "proposed", value: null }]));
    expect(confirmed).toBe(FILE.replace("proposed = true\n", ""));
    expect(parseServiceFile("pets.toml", confirmed).service?.proposed).toBe(false);
    // set write: the value is rewritten in place, its comment kept.
    const writes = textOf(edit(confirmed, [{ key: "write", value: true }]));
    expect(writes).toBe(confirmed.replace("write = false # reads", "write = true # reads"));
    // A key the file does not have is added as a line at its end.
    const authed = textOf(edit(writes, [{ key: "auth", value: "token" }]));
    expect(authed).toBe(`${writes}auth = "token"\n`);
    expect(parseServiceFile("pets.toml", authed).service?.auth).toBe("token");
    // auth and token_header together, as `:api keep` of a service whose description names a header.
    const header = textOf(
      edit(FILE, [
        { key: "auth", value: "token" },
        { key: "token_header", value: "X-Api-Key" },
      ]),
    );
    expect(header).toBe(`${FILE}auth = "token"\ntoken_header = "X-Api-Key"\n`);
    // A file without a final line break gets one before the new line.
    expect(textOf(edit(FILE.trimEnd(), [{ key: "write", value: true }]))).toContain(
      "write = true # reads",
    );
    expect(
      textOf(
        edit('spec = "https://a.example/x.json"\nbase = "https://a.example"', [
          { key: "write", value: false },
        ]),
      ),
    ).toBe('spec = "https://a.example/x.json"\nbase = "https://a.example"\nwrite = false\n');
    // A CRLF file keeps its line ends.
    const crlf = FILE.replace(/\n/g, "\r\n");
    expect(textOf(edit(crlf, [{ key: "proposed", value: null }]))).toBe(
      crlf.replace("proposed = true\r\n", ""),
    );
    expect(textOf(edit(crlf, [{ key: "auth", value: "token" }]))).toBe(`${crlf}auth = "token"\r\n`);
    // A CRLF file whose last line, without a line end, is removed ends on the line before it.
    const last =
      'spec = "https://a.example/x.json"\r\nbase = "https://a.example"\r\nproposed = true';
    expect(textOf(edit(last, [{ key: "proposed", value: null }]))).toBe(
      'spec = "https://a.example/x.json"\r\nbase = "https://a.example"',
    );
    // Removing a key the file does not have changes nothing.
    expect(textOf(edit(confirmed, [{ key: "proposed", value: null }]))).toBe(confirmed);
  });

  // Behaviour 52: only the user writes `[headers]`. A command keeps the table byte for byte, and a
  // key it adds goes above the table, where the top level ends, never into it.
  test("a command keeps the headers table and adds a key above it", () => {
    const table =
      '# the service wants a version\n[headers]\nX-Api-Version = "2024-01-01" # pinned\n';
    const withTable = `${FILE}${table}`;
    expect(textOf(edit(withTable, [{ key: "proposed", value: null }]))).toBe(
      `${FILE.replace("proposed = true\n", "")}${table}`,
    );
    const authed = textOf(
      edit(withTable, [
        { key: "auth", value: "token" },
        { key: "token_header", value: "X-Token" },
      ]),
    );
    expect(authed).toBe(`${FILE}auth = "token"\ntoken_header = "X-Token"\n${table}`);
    expect(parseServiceFile("pets.toml", authed).service).toMatchObject({
      auth: "token",
      tokenHeader: "X-Token",
      headers: [["X-Api-Version", "2024-01-01"]],
    });
    const keep = editServiceFile(
      "pets.toml",
      withTable,
      [
        { key: "only", value: ["pets"] },
        { key: "purpose", value: "list and add pets" },
      ],
      { joinLists: true },
    );
    expect(textOf(keep)).toBe(
      `${FILE.replace('purpose = "list the pets"', 'purpose = "list and add pets"')}` +
        `only = ["pets"]\n${table}`,
    );
    // The blank lines and comments right above the table stay with it.
    const spaced = `${FILE}\n# versions\n${table}`;
    expect(textOf(edit(spaced, [{ key: "auth", value: "token" }]))).toBe(
      `${FILE}auth = "token"\n\n# versions\n${table}`,
    );
    // An inline table is a line of the top level: a key added after it stays at the top level.
    const inline = `${FILE}headers = { X-Api-Version = "2024-01-01" }\n`;
    expect(textOf(edit(inline, [{ key: "auth", value: "token" }]))).toBe(
      `${inline}auth = "token"\n`,
    );
    // headers is never a key a command sets.
    expect(edit(withTable, [{ key: "headers" as "auth", value: "X-A" }])).toEqual({
      error: "apis/pets.toml: headers is not set by a command; change it in the file",
    });
  });

  // Behaviour 55, decision 48: `:api keep` writes a widening by rewriting the `only` and
  // `purpose` lines of any service file, its own or the user's, and no other line.
  test("a widening's keep rewrites only and purpose and keeps every other line", () => {
    const widen = (text: string) =>
      editServiceFile(
        "pets.toml",
        text,
        [
          { key: "only", value: ["issues", "pulls"] },
          { key: "purpose", value: 'label "stale" pulls' },
        ],
        { joinLists: true },
      );
    const without = FILE.replace('purpose = "list the pets"\n', "");
    // Neither line yet: both are added at the end.
    expect(textOf(widen(without))).toBe(
      `${without}only = ["issues", "pulls"]\npurpose = "label \\"stale\\" pulls"\n`,
    );
    // In place, comments kept.
    const placed = FILE.replace("proposed = true", 'only = [ "issues" ]  # mine\nproposed = true');
    expect(textOf(widen(placed))).toBe(
      placed
        .replace('only = [ "issues" ]  # mine', 'only = ["issues", "pulls"]  # mine')
        .replace('purpose = "list the pets"', 'purpose = "label \\"stale\\" pulls"'),
    );
    // A list over several lines, with comments and a ] inside a string, becomes one line.
    const lines = FILE.replace(
      "proposed = true",
      'only = [\n  "issues", # the bugs\n  "/a]b",\n]\nproposed = true',
    );
    const out = textOf(widen(lines));
    expect(out).toContain('only = ["issues", "pulls"]\nproposed = true');
    expect(out).not.toContain("/a]b");
    expect(parseServiceFile("pets.toml", out).service).toMatchObject({
      only: ["issues", "pulls"],
      purpose: 'label "stale" pulls',
      proposed: true,
      write: false,
    });
    // A list the scan cannot read is refused, never half rewritten.
    expect(
      editServiceFile(
        "pets.toml",
        FILE.replace("proposed = true", "only = [\n'''x'''\n]"),
        [{ key: "only", value: ["pulls"] }],
        { joinLists: true },
      ),
    ).toEqual({
      error: "apis/pets.toml: only is not a plain only = … line; change it in the file",
    });
  });

  test("a line the edit cannot rewrite safely, a broken file and other keys are refused", () => {
    // Fixed words naming the file: the text of the user's file is never quoted.
    expect(
      edit('spec = "x"\nbase = "http://a.example"\n', [{ key: "write", value: true }]),
    ).toEqual({ error: "apis/pets.toml has an error (:api lists it); nothing was written" });
    expect(
      edit(FILE.replace("write = false", '"write" = false'), [{ key: "write", value: true }]),
    ).toEqual({
      error: "apis/pets.toml: write is not a plain write = … line; change it in the file",
    });
    expect(edit(FILE.replace("proposed = true", "proposed = true; x"), [])).toEqual({
      error: "apis/pets.toml has an error (:api lists it); nothing was written",
    });
    for (const key of ["spec", "read_ops"]) {
      expect(edit(FILE, [{ key: key as "write", value: "x" }]), key).toEqual({
        error: `apis/pets.toml: ${key} is not set by a command; change it in the file`,
      });
    }
    // A value the file's rules refuse is never written.
    expect(edit(FILE, [{ key: "auth", value: "cookie" }])).toEqual({
      error: "apis/pets.toml would not read as a service with that change; nothing was written",
    });
    expect(edit(FILE, [{ key: "token_header", value: "Cookie" }])).toEqual({
      error: "apis/pets.toml would not read as a service with that change; nothing was written",
    });
  });
});

// docs/specs/agent-apis.md behaviour 58, decision 51: `enabled` turns a service off and on.
describe("enabled", () => {
  const FILE = 'spec = "https://pets.example/openapi.json"\nbase = "https://pets.example"\n';
  test("enabled is a boolean that defaults to true", () => {
    expect(parseServiceFile("pets.toml", FILE).service?.enabled).toBe(true);
    expect(parseServiceFile("pets.toml", `${FILE}enabled = false\n`).service?.enabled).toBe(false);
    expect(parseServiceFile("pets.toml", `${FILE}enabled = true\n`).service?.enabled).toBe(true);
    expect(parseServiceFile("pets.toml", `${FILE}enabled = "no"\n`).errors).toEqual([
      { file: "apis/pets.toml", line: 3, path: "enabled", message: "enabled is true or false" },
    ]);
  });
});

// Behaviour 57, decision 50: `:api set`'s forms each rewrite or add one line.
describe("editServiceFile: the forms of :api set", () => {
  const FILE = [
    "# kept",
    'spec = "https://pets.example/openapi.json"',
    'base = "https://pets.example/v1" # the API',
    'only = ["pets", "/stores"]   # what the agent needs',
    'sites = ["pets.example"]',
    "max_chars = 20000",
    'purpose = "list the pets"',
    "",
  ].join("\n");
  const edit = (text: string, edits: Parameters<typeof editServiceFile>[2]) =>
    editServiceFile("pets.toml", text, edits);
  const textOf = (r: ReturnType<typeof editServiceFile>) => {
    if ("error" in r) throw new Error(r.error);
    return r.text;
  };

  test("each form of set rewrites one line and keeps the rest", () => {
    expect(textOf(edit(FILE, [{ key: "purpose", value: 'triage "my" pets' }]))).toBe(
      FILE.replace('purpose = "list the pets"', 'purpose = "triage \\"my\\" pets"'),
    );
    expect(textOf(edit(FILE, [{ key: "sites", value: ["pets.example", "shop.example"] }]))).toBe(
      FILE.replace('sites = ["pets.example"]', 'sites = ["pets.example", "shop.example"]'),
    );
    // No host: the line goes.
    expect(textOf(edit(FILE, [{ key: "sites", value: null }]))).toBe(
      FILE.replace('sites = ["pets.example"]\n', ""),
    );
    expect(textOf(edit(FILE, [{ key: "max_chars", value: 50000n }]))).toBe(
      FILE.replace("max_chars = 20000", "max_chars = 50000"),
    );
    // A one-line array is rewritten in place, its comment kept.
    expect(textOf(edit(FILE, [{ key: "only", value: ["pets", "/stores", "users"] }]))).toBe(
      FILE.replace('only = ["pets", "/stores"]', 'only = ["pets", "/stores", "users"]'),
    );
    expect(textOf(edit(FILE, [{ key: "base", value: "https://pets.example/v2" }]))).toBe(
      FILE.replace('"https://pets.example/v1"', '"https://pets.example/v2"'),
    );
    expect(textOf(edit(FILE, [{ key: "enabled", value: false }]))).toBe(`${FILE}enabled = false\n`);
    // Delivery 13: `write_allowance`, added at the end and read back as the service's.
    const allowance = textOf(edit(FILE, [{ key: "write_allowance", value: false }]));
    expect(allowance).toBe(`${FILE}write_allowance = false\n`);
    expect(parseOne(allowance, "pets.toml").service?.writeAllowance).toBe(false);
    // A key the file lacks is added at its end, an array as one line.
    const bare = 'spec = "https://pets.example/openapi.json"\nbase = "https://pets.example"\n';
    expect(textOf(edit(bare, [{ key: "only", value: ["a b", "/x"] }]))).toBe(
      `${bare}only = ["a b", "/x"]\n`,
    );
    expect(textOf(edit(bare, [{ key: "max_chars", value: 1000n }]))).toBe(
      `${bare}max_chars = 1000\n`,
    );
    // An array with a ] inside a string is read to its real end.
    const tricky = `${bare}only = ["a]b", '/c']\n`;
    expect(textOf(edit(tricky, [{ key: "only", value: ["a]b"] }]))).toBe(`${bare}only = ["a]b"]\n`);
  });

  test("an array over several lines, and a value the rules refuse, are never written", () => {
    const multi = FILE.replace(
      'only = ["pets", "/stores"]',
      'only = [\n  "pets",\n  "/stores",\n]',
    );
    expect(edit(multi, [{ key: "only", value: ["pets"] }])).toEqual({
      error: "apis/pets.toml: only is not a plain only = … line; change it in the file",
    });
    expect(edit(FILE, [{ key: "max_chars", value: 10n }])).toEqual({
      error: "apis/pets.toml would not read as a service with that change; nothing was written",
    });
    expect(edit(FILE, [{ key: "base", value: "https://localhost" }])).toEqual({
      error: "apis/pets.toml would not read as a service with that change; nothing was written",
    });
  });
});

describe("onlyAfter", () => {
  test("set only removes or adds one entry and refuses to remove the last", () => {
    expect(onlyAfter(["issues"], true, "pulls", "github.toml")).toEqual({
      only: ["issues", "pulls"],
    });
    // A file without only keeps every operation: adding narrows it to that entry.
    expect(onlyAfter([], true, "pulls", "github.toml")).toEqual({ only: ["pulls"] });
    expect(onlyAfter(["issues", "pulls"], false, "issues", "github.toml")).toEqual({
      only: ["pulls"],
    });
    expect(onlyAfter(["issues"], true, "issues", "github.toml")).toEqual({
      same: "only has issues already",
    });
    expect(onlyAfter(["issues", "pulls"], false, "labels", "github.toml")).toEqual({
      error: "only has no entry labels; it has issues, pulls",
    });
    expect(onlyAfter([], false, "labels", "github.toml")).toEqual({
      error: "only is not set: every operation is kept already",
    });
    // Removing the last entry would keep every operation: a command that reads as narrowing must
    // not widen.
    expect(onlyAfter(["issues"], false, "issues", "github.toml")).toEqual({
      error:
        "issues is only's one entry, and a file without only keeps every operation: add " +
        "another entry first, or remove only in apis/github.toml",
    });
  });
});

// Behaviour 53, decision 46: a token in a query parameter, or a user name and password sent as
// basic authentication.
describe("token_query and auth = basic", () => {
  test("token_query and token_header exclude each other", () => {
    expect(
      errorsOf(
        oneEntry([
          'base = "https://a.example"',
          'auth = "token"',
          'token_header = "X-Api-Key"',
          'token_query = "api_key"',
        ]),
      ),
    ).toEqual([
      "5 token_query: token_query cannot stand beside token_header: the token goes in one place",
    ]);
    // Basic authentication sends Authorization: Basic, so neither has a meaning beside it.
    for (const key of ["token_header", "token_query"]) {
      expect(
        errorsOf(oneEntry(['base = "https://a.example"', 'auth = "basic"', `${key} = "X-Key"`])),
      ).toEqual([
        `4 ${key}: auth = "basic" sends Authorization: Basic, and ${key} is for auth = "token"`,
      ]);
    }
  });

  test("token_query is a query parameter's name, and auth may be basic", () => {
    const r = parseOne(
      oneEntry(['base = "https://a.example"', 'auth = "token"', 'token_query = "api_key"']),
    );
    expect(r.errors).toEqual([]);
    expect(r.service).toMatchObject({ auth: "token", tokenHeader: null, tokenQuery: "api_key" });
    expect(parseOne(oneEntry(['base = "https://a.example"'])).service?.tokenQuery).toBeNull();
    expect(
      parseOne(oneEntry(['base = "https://a.example"', 'auth = "basic"'])).service,
    ).toMatchObject({ auth: "basic", tokenHeader: null, tokenQuery: null });
    for (const name of ["", "api key", "a&b", "a=b", "a#b", "ä", "a[b]", "x".repeat(65)]) {
      expect(
        errorsOf(oneEntry(['base = "https://a.example"', `token_query = ${JSON.stringify(name)}`])),
        name,
      ).toEqual([
        "3 token_query: token_query is a query parameter's name of letters, digits and - . _ ~, " +
          "such as api_key",
      ]);
    }
    expect(errorsOf(oneEntry(['base = "https://a.example"', "token_query = 1"]))).toHaveLength(1);
  });
});

// A service recorded from a site's own traffic (docs/specs/recorded-apis.md, behaviours 21, 24 and
// 26): `site` takes the place of `base`, the file holds no address, sign-in or header of its own,
// `only` names recorded operations, and writes stay off until the user turns them on.
describe("source = recorded", () => {
  const SHOP = [
    "# ~/.config/vimma/apis/shop.toml",
    'source = "recorded"',
    'site = "shop.example"',
    'purpose = "weekly groceries"',
    'only = ["get-api-products-p1", "post-api-basket-items", "query-SearchProducts"]',
    'read_ops = ["post-api-search"]',
    "proposed = true",
    "",
  ].join("\n");
  const on = { recorded: true };
  const recordedErrors = (text: string) =>
    parseServiceFile("shop.toml", text, on).errors.map(
      (e) => `${e.line ?? "-"} ${e.path}: ${e.message}`,
    );
  const shop = (lines: string[]) =>
    ['source = "recorded"', 'site = "shop.example"', 'only = ["get-api-products-p1"]', ...lines]
      .join("\n")
      .concat("\n");

  test("a recorded file with site reads as a service with its derived values", () => {
    const r = parseServiceFile("shop.toml", SHOP, on);
    expect(r.errors).toEqual([]);
    expect(r.service).toEqual({
      name: "shop",
      file: "apis/shop.toml",
      line: 1,
      source: "recorded",
      site: "shop.example",
      spec: "shop.recorded.json",
      specIsUrl: false,
      base: "https://shop.example",
      origin: "https://shop.example",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: ["get-api-products-p1", "post-api-basket-items", "query-SearchProducts"],
      readOps: ["post-api-search"],
      write: false,
      maxChars: DEFAULT_MAX_CHARS,
      sites: [],
      proposed: true,
      purpose: "weekly groceries",
      enabled: true,
      writeAllowance: true,
      sharedSignIn: null,
      headers: [],
      defaults: [],
    });
  });

  test("source defaults to published, and any other value is an error", () => {
    expect(parseOne(GITHUB, "github.toml").service).toMatchObject({
      source: "published",
      site: null,
    });
    const published = parseServiceFile(
      "github.toml",
      `source = "published"\n${GITHUB}`,
      on,
    ).service;
    expect(published).toMatchObject({ source: "published", site: null, write: true });
    expect(errorsOf(oneEntry(['base = "https://a.example"', 'source = "scraped"']))).toEqual([
      '3 source: source is "published" or "recorded"',
    ]);
    expect(errorsOf(oneEntry(['base = "https://a.example"', "source = true"]))).toEqual([
      '3 source: source is "published" or "recorded"',
    ]);
  });

  test("while recorded APIs are off, a recorded file is its own error", () => {
    expect(parseServiceFile("shop.toml", SHOP).service).toBeNull();
    expect(errorsOf(SHOP, "shop.toml")).toEqual(["2 source: recorded APIs are off"]);
    expect(parseServiceFile("shop.toml", SHOP, { recorded: false }).errors).toHaveLength(1);
  });

  // recorded-apis behaviour 59: a keep writes the values the site sent every time as [headers]
  // and [defaults]; the reader holds both tables to its rules, a line the user wrote included.
  test("a recorded file reads [headers] and [defaults], each value in its own type", () => {
    const r = parseServiceFile(
      "shop.toml",
      shop([
        "[headers]",
        'X-Shop-Build = "25104"',
        "[defaults]",
        'storeId = "K204"',
        "companyId = 1",
        "inStock = true",
        '"filter[q]" = "milk"',
      ]),
      on,
    );
    expect(r.errors).toEqual([]);
    expect(r.service?.headers).toEqual([["X-Shop-Build", "25104"]]);
    expect(r.service?.defaults).toEqual([
      ["storeId", "K204"],
      ["companyId", 1],
      ["inStock", true],
      ["filter[q]", "milk"],
    ]);
    expect(parseServiceFile("shop.toml", shop([]), on).service?.defaults).toEqual([]);
  });

  test("[defaults] refuses a credential's name, a method override, and a value of another kind", () => {
    const at = (lines: string[]) => recordedErrors(shop(["[defaults]", ...lines]));
    expect(at(['sessionId = "abc"'])).toEqual([
      "5 defaults.sessionId: defaults cannot hold sessionId: a credential is never a recorded default",
    ]);
    expect(at(['_method = "DELETE"'])).toEqual([
      "5 defaults._method: defaults cannot hold _method: it would make the request another method",
    ]);
    const kind =
      "a default is a string of 1 to 256 printable ASCII characters, a whole number or true or false";
    for (const line of [
      "a = 1.5",
      "a = [1]",
      'a = ""',
      `a = "${"x".repeat(257)}"`,
      'a = "tab\there"',
    ]) {
      expect(at([line]), line).toEqual([`5 defaults.a: ${kind}`]);
    }
    expect(at(['"a b" = "x"'])).toEqual([
      '5 defaults."a b": defaults holds names a request can carry, such as storeId or filter[q]',
    ]);
    const many = Array.from({ length: 17 }, (_, i) => `n${i} = "x"`);
    expect(at(many)).toEqual(["4 defaults: defaults holds at most 16 names"]);
    expect(recordedErrors(shop(["defaults = 1"]))).toEqual([
      "4 defaults: defaults is a table of names and their values, written [defaults]",
    ]);
  });

  test("[headers] of a recorded file is held to a published one's rules", () => {
    const at = (line: string) => recordedErrors(shop(["[headers]", line]));
    expect(at('Authorization = "x"')[0]).toContain("headers cannot hold Authorization");
    expect(at('X-Session-Id = "x"')[0]).toContain("headers cannot hold X-Session-Id");
  });

  test("[defaults] is a recorded service's table, and an error on a published one", () => {
    const text =
      'spec = "https://a.example/openapi.json"\nbase = "https://a.example"\n[defaults]\nstoreId = "K204"\n';
    expect(
      parseServiceFile("a.toml", text, on).errors.map(
        (e) => `${e.line ?? "-"} ${e.path}: ${e.message}`,
      ),
    ).toEqual([
      '3 defaults: [defaults] is for a recorded service (source = "recorded"): the values its page sent every time',
    ]);
  });

  test("a recorded file refuses spec, base, auth, token_header and token_query", () => {
    const why = "a recorded service has no";
    expect(recordedErrors(shop(['spec = "https://shop.example/openapi.json"']))).toEqual([
      `4 spec: ${why} spec: its description is shop.recorded.json, written by :api record`,
    ]);
    expect(recordedErrors(shop(['base = "https://shop.example"']))).toEqual([
      `4 base: ${why} base: its requests go to the hosts of site`,
    ]);
    for (const line of ['auth = "none"', 'auth = "token"']) {
      expect(recordedErrors(shop([line]))).toEqual([
        `4 auth: ${why} auth: its calls use the agent workspace's sign-in on the site`,
      ]);
    }
    expect(recordedErrors(shop(['token_header = "X-Api-Key"']))).toEqual([
      `4 token_header: ${why} token_header: its calls use the agent workspace's sign-in on the site`,
    ]);
    expect(recordedErrors(shop(['token_query = "api_key"']))).toEqual([
      `4 token_query: ${why} token_query: its calls use the agent workspace's sign-in on the site`,
    ]);
  });

  test("site is required on a recorded file, a plain host name, and an error on a published one", () => {
    expect(recordedErrors('source = "recorded"\nonly = ["get-api-products-p1"]\n')).toEqual([
      '1 source: site is required with source = "recorded": the site the service was recorded on',
    ]);
    const message =
      "site is a host name in lower case with a dot and not a local name or address, " +
      "such as shop.example";
    for (const site of [
      '""',
      '"Shop.example"',
      '"shop"',
      '"localhost"',
      '"printer.local"',
      '"10.0.0.1"',
      '"1.2.3.4"',
      // The URL parser reads a host whose last label is a number as an IPv4 address.
      '"0x7f.0.0.1"',
      '"1.2.3.0x4"',
      '"0.0x0"',
      '"foo.123"',
      '"a.0X10"',
      '"https://shop.example"',
      '"shop.example/"',
      '"shop.example."',
      '"-shop.example"',
      '"shop..example"',
      `"${"a".repeat(64)}.example"`,
      "3",
    ]) {
      expect(
        recordedErrors(`source = "recorded"\nsite = ${site}\nonly = ["get-api-products-p1"]\n`),
        site,
      ).toEqual([`2 site: ${message}`]);
    }
    expect(
      parseServiceFile(
        "shop.toml",
        'source = "recorded"\nsite = "www.shop.co.uk"\nonly = ["get-x"]\n',
        on,
      ).service,
    ).toMatchObject({ site: "www.shop.co.uk", base: "https://www.shop.co.uk" });
    expect(errorsOf(oneEntry(['base = "https://a.example"', 'site = "a.example"']))).toEqual([
      '3 site: site is for a recorded service (source = "recorded"); a published one has base',
    ]);
  });

  test("only is required with 1 to 100 operation ids, and no path", () => {
    const required =
      'only is required with source = "recorded": the ids of the recorded operations the agent may call';
    expect(recordedErrors('source = "recorded"\nsite = "shop.example"\n')).toEqual([
      `1 source: ${required}`,
    ]);
    expect(recordedErrors('source = "recorded"\nsite = "shop.example"\nonly = []\n')).toEqual([
      `3 only: ${required}`,
    ]);
    const ids = "only is a list of 1 to 100 recorded operation ids, such as get-api-products-p1";
    for (const only of [
      '["/api/products"]',
      '["get-api-products-p1", "/api"]',
      '["get products"]',
      '["get-api-products-p1", ""]',
      `["${"a".repeat(101)}"]`,
      `[${Array.from({ length: 101 }, (_, i) => `"op-${i}"`).join(", ")}]`,
      '"get-api-products-p1"',
      "[1]",
    ]) {
      expect(
        recordedErrors(`source = "recorded"\nsite = "shop.example"\nonly = ${only}\n`),
        only,
      ).toEqual([`3 only: ${ids}`]);
    }
    const hundred = Array.from({ length: 100 }, (_, i) => `"op-${i}"`).join(", ");
    expect(
      parseServiceFile(
        "shop.toml",
        `source = "recorded"\nsite = "shop.example"\nonly = [${hundred}]\n`,
        on,
      ).service?.only,
    ).toHaveLength(100);
  });

  test("write defaults to false and may be turned on; write_allowance defaults to true and false is kept", () => {
    expect(parseServiceFile("shop.toml", shop([]), on).service).toMatchObject({
      write: false,
      writeAllowance: true,
    });
    expect(parseServiceFile("shop.toml", shop(["write = true"]), on).service).toMatchObject({
      write: true,
      writeAllowance: true,
    });
    expect(recordedErrors(shop(["write_allowance = true"]))).toEqual([]);
    expect(
      parseServiceFile("shop.toml", shop(["write_allowance = true"]), on).service,
    ).toMatchObject({ writeAllowance: true });
    const off = parseServiceFile("shop.toml", shop(["write_allowance = false"]), on);
    expect(off.service).toMatchObject({ writeAllowance: false });
    // A file with an error keeps the key it read, as a published service's does.
    const broken = (lines: string[]) =>
      parseServiceFile("shop.toml", shop(['base = "https://shop.example"', ...lines]), on).partial;
    expect(broken(["write_allowance = false"])).toMatchObject({ writeAllowance: false });
    expect(broken([])).toMatchObject({ writeAllowance: true });
    expect(broken(['write_allowance = "yes"'])?.writeAllowance).toBeUndefined();
  });

  // Behaviour 42: the answer to behaviour 41's question, kept in the service's file.
  test("shared_sign_in is true, false or absent in a recorded file", () => {
    expect(parseServiceFile("shop.toml", shop([]), on).service).toMatchObject({
      sharedSignIn: null,
    });
    expect(
      parseServiceFile("shop.toml", shop(["shared_sign_in = true"]), on).service,
    ).toMatchObject({ sharedSignIn: true });
    expect(
      parseServiceFile("shop.toml", shop(["shared_sign_in = false"]), on).service,
    ).toMatchObject({ sharedSignIn: false });
  });

  test("it is an error in a published file and when it is not a boolean", () => {
    for (const value of ['"yes"', "1", '["true"]']) {
      expect(recordedErrors(shop([`shared_sign_in = ${value}`])), value).toEqual([
        "4 shared_sign_in: shared_sign_in is true or false",
      ]);
    }
    expect(errorsOf(oneEntry(['base = "https://a.example"', "shared_sign_in = true"]))).toEqual([
      '3 shared_sign_in: shared_sign_in is for a recorded service (source = "recorded"): ' +
        "it says whose sign-in a conversation's calls use",
    ]);
    // A published service has no such key at all.
    expect(parseOne(GITHUB, "github.toml").service).not.toHaveProperty("sharedSignIn");
  });

  test("a command writes shared_sign_in to a recorded file and nothing else", () => {
    const file = shop(["write = true"]);
    const edit = (text: string, value: boolean | null) =>
      editServiceFile("shop.toml", text, [{ key: "shared_sign_in", value }], { recorded: true });
    const on1 = edit(file, true);
    expect(on1).toEqual({
      text: `${file}shared_sign_in = true
`,
    });
    const off = edit((on1 as { text: string }).text, false);
    expect(off).toEqual({
      text: `${file}shared_sign_in = false
`,
    });
    // Without recorded APIs on, a recorded file reads as an error, and nothing is written.
    expect(editServiceFile("shop.toml", file, [{ key: "shared_sign_in", value: true }])).toEqual({
      error: "apis/shop.toml has an error (:api lists it); nothing was written",
    });
    // In a published file the line would be an error, so it is not written.
    expect(
      editServiceFile("pets.toml", oneEntry(['base = "https://pets.example"']), [
        { key: "shared_sign_in", value: true },
      ]),
    ).toEqual({
      error: "apis/pets.toml would not read as a service with that change; nothing was written",
    });
  });

  // recorded-apis decision 20, agent-apis decision 50: the one edit of read_ops Vimma makes is
  // the `y` to a new recording's diff, which drops labels; it never adds one, and never touches
  // a published file's read_ops.
  test("Vimma narrows a recorded file's read_ops and never widens it", () => {
    const file = shop(['read_ops = ["post-api-search", "post-api-list"]  # mine', "write = true"]);
    const edit = (text: string, value: string[] | null) =>
      editServiceFile("shop.toml", text, [{ key: "read_ops", value }], { recorded: true });
    expect(edit(file, ["post-api-list"])).toEqual({
      text: file.replace('["post-api-search", "post-api-list"]', '["post-api-list"]'),
    });
    expect(edit(file, null)).toEqual({
      text: file.replace('read_ops = ["post-api-search", "post-api-list"]  # mine\n', ""),
    });
    const refused = {
      error: "apis/shop.toml: read_ops is not set by a command; change it in the file",
    };
    // A list over several lines, and a file with CRLF line ends, as the `y` writes them (with
    // joinLists, the empty list for the last label dropped).
    const lines = shop(['read_ops = [\n  "post-api-search", # a search\n  "post-api-list",\n]']);
    const joined = editServiceFile("shop.toml", lines, [{ key: "read_ops", value: [] }], {
      recorded: true,
      joinLists: true,
    });
    expect(joined).toEqual({ text: shop(["read_ops = []"]) });
    expect(parseServiceFile("shop.toml", shop(["read_ops = []"]), on).service?.readOps).toEqual([]);
    const crlf = file.replaceAll("\n", "\r\n");
    expect(edit(crlf, ["post-api-list"])).toEqual({
      text: crlf.replace('["post-api-search", "post-api-list"]', '["post-api-list"]'),
    });
    expect(edit(file, ["post-api-list", "post-api-list", "post-api-list"])).toEqual(refused);
    expect(edit(file, ["post-api-list", "post-api-other"])).toEqual(refused);
    expect(edit(file, ["post-api-other"])).toEqual(refused);
    expect(edit(shop([]), ["post-api-search"])).toEqual(refused);
    // A published file's read_ops stays the user's alone.
    const pets = oneEntry(['base = "https://pets.example"', 'read_ops = ["search"]']);
    expect(editServiceFile("pets.toml", pets, [{ key: "read_ops", value: null }])).toEqual({
      error: "apis/pets.toml: read_ops is not set by a command; change it in the file",
    });
  });

  // recorded-apis decision 62: `k` in a kept recorded service's picker writes `only` and the
  // labels the user marked, which may add a label, but only to an id the edited `only` holds.
  test("the picker of a kept service may label an id of the edited only, and no other", () => {
    const file = shop(["write = false"]);
    const edit = (only: string[], readOps: string[]) =>
      editServiceFile(
        "shop.toml",
        file,
        [
          { key: "only", value: only },
          { key: "read_ops", value: readOps },
        ],
        { recorded: true, relabel: true },
      );
    expect(edit(["get-api-products-p1", "post-api-search"], ["post-api-search"])).toEqual({
      text: file
        .replace('["get-api-products-p1"]', '["get-api-products-p1", "post-api-search"]')
        .concat('read_ops = ["post-api-search"]\n'),
    });
    const refused = {
      error: "apis/shop.toml: read_ops is not set by a command; change it in the file",
    };
    expect(edit(["get-api-products-p1"], ["post-api-search"])).toEqual(refused);
    // Without the option, a label is never added.
    expect(
      editServiceFile("shop.toml", file, [{ key: "read_ops", value: ["get-api-products-p1"] }], {
        recorded: true,
      }),
    ).toEqual(refused);
  });

  test("a recorded file with an error keeps what passed its own checks", () => {
    const r = parseServiceFile("shop.toml", shop(['base = "https://shop.example"']), on);
    expect(r.service).toBeNull();
    expect(r.partial).toEqual({
      spec: "shop.recorded.json",
      base: "https://shop.example",
      origin: "https://shop.example",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: ["get-api-products-p1"],
      write: false,
      writeAllowance: true,
      proposed: false,
      purpose: null,
    });
    const noSite = parseServiceFile("shop.toml", 'source = "recorded"\nsite = "shop"\n', on);
    expect(noSite.partial).toMatchObject({ base: undefined, origin: undefined, only: undefined });
  });
});
