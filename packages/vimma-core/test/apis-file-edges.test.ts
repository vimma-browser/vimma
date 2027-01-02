// The edges of a service file's checks (docs/specs/agent-apis.md, behaviours 2 to 4, 27, 52, 53
// and 57, decision 4; docs/specs/recorded-apis.md, behaviours 21, 59 and 60): the local address
// ranges a `base` is refused in and the public ones beside them, each check's limit taken at its
// value and one past it, the words of each refusal, what a file with an error still reads, and
// the line edits of `:api set` on lists over several lines and files with a table.
import { describe, expect, test } from "vitest";
import {
  MAX_ADDRESS_CHARS,
  MAX_DEFAULTS,
  MAX_HEADER_VALUE,
  browserSetsHeader,
  checkBase,
  editServiceFile,
  isCredentialHeader,
  isHeaderName,
  isHeaderValue,
  isLocalHost,
  isOnlyItem,
  keptLineRefused,
  needsWords,
  newestRemoved,
  parseServiceFile,
  removedName,
  removedStems,
  signsIn,
  siteProblem,
} from "../src/config/apis-file.ts";
import { DEFAULT_MAX_CHARS, MAX_MAX_CHARS } from "../src/api/api-reply.ts";

/** checkBase's refusal with `why` after its fixed start. */
const no = (why: string) => ({ ok: false, message: `base must be an https:// address ${why}` });
const local = (host: string) =>
  no(
    `whose host is not a local address or name (${host}): Vimma does not send API requests ` +
      "to the local network",
  );

const published = (lines: string[]) =>
  ['spec = "https://a.example/openapi.json"', 'base = "https://a.example"', ...lines, ""].join(
    "\n",
  );
const recorded = (lines: string[]) =>
  ['source = "recorded"', 'site = "shop.example"', 'only = ["get-a"]', ...lines, ""].join("\n");
const errorsOf = (text: string, fileName = "s.toml") =>
  parseServiceFile(fileName, text).errors.map((e) => `${e.line ?? "-"} ${e.path}: ${e.message}`);
const textOf = (r: ReturnType<typeof editServiceFile>) => {
  if ("error" in r) throw new Error(r.error);
  return r.text;
};

describe("isLocalHost: IPv4", () => {
  test("public addresses beside each local range are not local", () => {
    for (const host of [
      "8.8.8.8",
      "93.184.216.34",
      "1.254.0.1",
      "100.63.0.1",
      "100.128.0.1",
      "169.253.0.1",
      "172.15.0.1",
      "172.32.0.1",
      "192.167.0.1",
      "198.17.0.1",
      "198.20.0.1",
      "223.255.255.255",
      // A second part in a local range, under another first part.
      "8.64.0.1",
      "8.168.0.1",
      "8.18.0.1",
    ]) {
      expect(isLocalHost(host), host).toBe(false);
    }
    for (const host of [
      "100.64.0.1",
      "169.254.1.1",
      "172.16.0.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.19.0.1",
    ]) {
      expect(isLocalHost(host), host).toBe(true);
    }
  });

  test("a dotted address is four numbers of at most 255, and only the whole name is one", () => {
    // A name that starts with a local address is a name.
    expect(isLocalHost("10.0.0.1.example")).toBe(false);
    // A part over 255 makes it no address: a name, which checkBase then refuses on its own terms.
    expect(isLocalHost("10.0.0.300")).toBe(false);
    expect(checkBase("https://10.0.0.300")).toEqual(
      no("whose host is a name or a dotted IPv4 address"),
    );
    // A local address at the end of a longer name is no address either: the URL parser refuses
    // a host whose last label is a number it cannot read as IPv4.
    expect(checkBase("https://x.10.0.0.1")).toEqual(no("that parses as a URL"));
  });
});

describe("isLocalHost: IPv6", () => {
  test("public addresses are not local, in each written form", () => {
    for (const host of [
      "[2606:4700::1]",
      "[2606::1]",
      "[2606:4700:1::1]",
      "[2606:4700:0:0:0:0:0:1]",
      "[2606:4700:0:0:0:0::1]",
      "[2606:1:2:3:4:5::6]",
      // An IPv4 address carried in a public one, or a public IPv4 address carried.
      "[2606:ff9b::7f00:1]",
      "[2606:ff9b::5db8:d822]",
      "[2606::ffff:0:7f00:1]",
      "[::ffff:93.184.216.34]",
      "[64:ff9b::5db8:d822]",
      "[64:1::7f00:1]",
      "[64:1:1::1]",
      "[64:ff9b:2::1]",
      "[64:ff9b:5::7f00:1]",
      "[64:ff9b:0:5::7f00:1]",
      "[64:ff9b::5:0:7f00:1]",
      "[64:ff9b::5:7f00:1]",
      "[0:5:0:0:ffff:0:7f00:1]",
      "[0:0:5:0:ffff:0:7f00:1]",
      "[0:0:0:5:ffff:0:7f00:1]",
      "[::5:0:7f00:1]",
      "[::ffff:5:7f00:1]",
      "[100:1::1]",
      "[100:0:1::1]",
      "[100:0:0:1::1]",
      "[2606:ff9b:1::1]",
      // Outside ::/96: not the IPv4-compatible range.
      "[::1:0:1]",
      "[0:5::1]",
      "[0:0:5::1]",
      "[0:0:0:5::1]",
    ]) {
      expect(isLocalHost(host), host).toBe(false);
    }
  });

  test("an address that is not one is refused as local", () => {
    for (const host of [
      "[2606::1::2]",
      "[2606:47000::1]",
      "[2606:zz::1]",
      "[2606:4700:0:0:0:0:1]",
      "[2606:1:2:3:4:5:6::7]",
      "[2606:4700::1.2.3.999]",
      "[::ffff:1.2.3.4:5]",
      "[zz]",
    ]) {
      expect(isLocalHost(host), host).toBe(true);
    }
  });

  test("a host with one bracket is a name, not an IPv6 address", () => {
    expect(isLocalHost("example.com]")).toBe(false);
    expect(isLocalHost("[2606:4700::1")).toBe(true);
  });
});

describe("isLocalHost: names", () => {
  test("a name without a dot, and home.arpa itself, are local", () => {
    expect(isLocalHost("printer")).toBe(true);
    expect(isLocalHost("home.arpa")).toBe(true);
    expect(isLocalHost("example.com")).toBe(false);
  });
});

describe("siteProblem", () => {
  const message =
    "site is a host name in lower case with a dot and not a local name or address, " +
    "such as shop.example";
  const label = (n: number) => "a".repeat(n);

  test("a site is at most 253 characters", () => {
    const longest = [label(63), label(63), label(63), label(61)].join(".");
    expect(longest).toHaveLength(253);
    expect(siteProblem(longest)).toBeNull();
    expect(siteProblem([label(63), label(63), label(63), label(62)].join("."))).toBe(message);
  });

  test("each label is lower case letters, digits and inner hyphens", () => {
    expect(siteProblem("Shop.example")).toBe(message);
    expect(siteProblem("-shop.example")).toBe(message);
  });

  test("a last label that the URL parser reads as a number is refused, and only that", () => {
    expect(siteProblem("shop.0x7f")).toBe(message);
    expect(siteProblem("shop.example.1")).toBe(message);
    expect(siteProblem("shop.a1")).toBeNull();
    expect(siteProblem("shop.1a")).toBeNull();
  });
});

describe("headers and their names", () => {
  test("only names that start with a reserved prefix are the browser's", () => {
    expect(browserSetsHeader("Sec-Fetch-Mode")).toBe(true);
    expect(browserSetsHeader("My-Sec-Header")).toBe(false);
    expect(browserSetsHeader("X-Proxy-Thing")).toBe(false);
  });

  test("Cookie is a credential's name, a name with cookie in it is not", () => {
    expect(isCredentialHeader("Cookie")).toBe(true);
    expect(isCredentialHeader("X-Cookie")).toBe(false);
    expect(isCredentialHeader("Cookie-Jar")).toBe(false);
  });

  test("a header name is a string, and a value is at most MAX_HEADER_VALUE characters", () => {
    expect(isHeaderName(12)).toBe(false);
    expect(isHeaderName("X-12")).toBe(true);
    expect(isHeaderValue("a".repeat(MAX_HEADER_VALUE))).toBe(true);
    expect(isHeaderValue("a".repeat(MAX_HEADER_VALUE + 1))).toBe(false);
  });

  test("keptLineRefused reads a line by its own table's rules", () => {
    // A number is a default's value and never a header's.
    expect(keptLineRefused("headers", "X-Page", 5)).toBe(true);
    expect(keptLineRefused("defaults", "page", 5)).toBe(false);
  });

  test("keptLineRefused refuses a number that is not a whole number, and never throws", () => {
    expect(keptLineRefused("defaults", "page", 1.5)).toBe(true);
    expect(keptLineRefused("defaults", "page", Number.NaN)).toBe(true);
    expect(keptLineRefused("defaults", "page", 2 ** 60)).toBe(true);
    expect(keptLineRefused("headers", "X-Page", 1.5)).toBe(true);
  });
});

describe("signsIn and needsWords", () => {
  test("a service signs in unless its auth is none, and says what it needs", () => {
    expect(signsIn({ auth: "none" })).toBe(false);
    expect(signsIn({ auth: "token" })).toBe(true);
    expect(signsIn({ auth: "basic" })).toBe(true);
    expect(needsWords("basic")).toBe('a user name and password (auth = "basic")');
    expect(needsWords("token")).toBe('a token (auth = "token")');
  });
});

describe("checkBase's refusals", () => {
  test("a base that is not a string, or empty, asks for the service's API", () => {
    expect(checkBase("")).toEqual(no("of the service's API"));
    expect(checkBase(5)).toEqual(no("of the service's API"));
  });

  test("a base is at most MAX_ADDRESS_CHARS characters", () => {
    const head = "https://a.example/";
    const longest = head + "a".repeat(MAX_ADDRESS_CHARS - head.length);
    expect(checkBase(longest)).toMatchObject({ ok: true, base: longest });
    expect(checkBase(`${longest}a`)).toEqual(no(`of at most ${MAX_ADDRESS_CHARS} characters`));
  });

  test("each refusal says what is wrong", () => {
    expect(checkBase("https://a b.example")).toEqual(
      no(
        "with a host of ASCII letters, digits, dots and hyphens (an international name in its " +
          "xn-- form), an optional port and a path, and nothing else: no user name, query, " +
          "fragment, %, backslash or space",
      ),
    );
    expect(checkBase("https://-a.example")).toEqual(
      no("whose host is made of labels of letters, digits and inner hyphens"),
    );
    expect(checkBase("https://a.example/a/./b")).toEqual(
      no("whose path has no empty, . or .. segment"),
    );
  });

  test("a port is from 1 to 65535", () => {
    expect(checkBase("https://a.example:1")).toMatchObject({ ok: true });
    expect(checkBase("https://a.example:65535")).toMatchObject({
      ok: true,
      origin: "https://a.example:65535",
    });
    expect(checkBase("https://a.example:65536")).toEqual(no("with a port from 1 to 65535"));
  });

  test("a path segment that only starts or ends with a dot is a plain one", () => {
    for (const base of [
      "https://a.example/v1.",
      "https://a.example/.well-known",
      "https://a.example/.x",
    ]) {
      expect(checkBase(base), base).toEqual({ ok: true, base, origin: "https://a.example" });
    }
  });

  test("a host of labels that end in digits is a name", () => {
    expect(checkBase("https://a1.b2")).toEqual({
      ok: true,
      base: "https://a1.b2",
      origin: "https://a1.b2",
    });
  });

  test("a host the URL parser rewrites is refused, named as the parser reads it", () => {
    expect(checkBase("https://93.184.216.34.")).toEqual(
      no("whose host is written as the URL parser reads it (93.184.216.34)"),
    );
    expect(checkBase("https://0x5d.184.216.34")).toEqual(
      no("whose host is written as the URL parser reads it (93.184.216.34)"),
    );
  });

  test("a local host is named as written, or as the parser reads it when only that is local", () => {
    expect(checkBase("https://[::ffff:127.0.0.1]")).toEqual(local("[::ffff:127.0.0.1]"));
    expect(checkBase("https://0x7f.0.0.1")).toEqual(local("127.0.0.1"));
  });
});

describe("spec", () => {
  const what = "spec is an https:// address or a file path of an OpenAPI description";
  const specErrors = (spec: unknown) =>
    errorsOf(
      `spec = ${typeof spec === "string" ? JSON.stringify(spec) : String(spec)}\n` +
        'base = "https://a.example"\n',
    );

  test("each refusal says what a spec is", () => {
    expect(specErrors("")).toEqual([`1 spec: ${what}`]);
    expect(specErrors(5)).toEqual([`1 spec: ${what}`]);
    expect(specErrors("xhttps://a.example/x.json")).toEqual([`1 spec: ${what}`]);
    expect(specErrors("https://a b/o.json")).toEqual([`1 spec: ${what}`]);
    expect(specErrors("a\u0007b")).toEqual([`1 spec: ${what}, without control characters`]);
    expect(specErrors("https://user@a.example/o.json")).toEqual([
      `1 spec: ${what}, without a user name`,
    ]);
    expect(specErrors("https://:pw@a.example/o.json")).toEqual([
      `1 spec: ${what}, without a user name`,
    ]);
  });

  test("a spec is at most MAX_ADDRESS_CHARS characters, and a colon inside a path is a path", () => {
    expect(specErrors("a".repeat(MAX_ADDRESS_CHARS))).toEqual([]);
    expect(specErrors("a".repeat(MAX_ADDRESS_CHARS + 1))).toEqual([`1 spec: ${what}`]);
    const r = parseServiceFile(
      "s.toml",
      published([]).replace("https://a.example/openapi.json", "dir/a:b.json"),
    );
    expect(r.service).toMatchObject({ spec: "dir/a:b.json", specIsUrl: false });
  });
});

describe("lists and values at their limits", () => {
  test("a list item is at most 200 characters", () => {
    const host = (n: number) => `${"a.".repeat((n - 1) / 2)}a`;
    const longest = `${"a.".repeat(99)}aa`;
    expect(longest).toHaveLength(200);
    expect(errorsOf(published([`sites = ["${longest}"]`]))).toEqual([]);
    expect(errorsOf(published([`sites = ["${host(201)}"]`]))).toEqual([
      "3 sites: sites is a list of host names in lower case, such as github.com (at most 100)",
    ]);
    expect(isOnlyItem("x".repeat(200))).toBe(true);
    expect(isOnlyItem("x".repeat(201))).toBe(false);
  });

  test("a site in sites may end with a dot", () => {
    expect(
      parseServiceFile("s.toml", published(['sites = ["github.com."]'])).service?.sites,
    ).toEqual(["github.com."]);
  });

  test("write_allowance is true or false, and max_chars may be its highest value", () => {
    expect(errorsOf(published(['write_allowance = "yes"']))).toEqual([
      "3 write_allowance: write_allowance is true or false",
    ]);
    expect(
      parseServiceFile("s.toml", published([`max_chars = ${MAX_MAX_CHARS}`])).service?.maxChars,
    ).toBe(MAX_MAX_CHARS);
  });

  test("[defaults] holds MAX_DEFAULTS names, and safe integers as numbers to their ends", () => {
    const names = Array.from({ length: MAX_DEFAULTS }, (_, i) => `n${i} = ${i}`);
    expect(
      parseServiceFile("shop.toml", recorded(["", "[defaults]", ...names])).service?.defaults,
    ).toHaveLength(MAX_DEFAULTS);
    const ends = parseServiceFile(
      "shop.toml",
      recorded([
        "",
        "[defaults]",
        `low = ${Number.MIN_SAFE_INTEGER}`,
        `high = ${Number.MAX_SAFE_INTEGER}`,
      ]),
    );
    expect(ends.errors).toEqual([]);
    expect(ends.service?.defaults).toEqual([
      ["low", Number.MIN_SAFE_INTEGER],
      ["high", Number.MAX_SAFE_INTEGER],
    ]);
  });
});

describe("what a file with an error still reads", () => {
  // The service's view shows each value that passed its own check (behaviour 60).
  const partialOf = (text: string, fileName = "s.toml") => {
    const r = parseServiceFile(fileName, text);
    expect(r.service).toBeNull();
    return r.partial;
  };

  test("a published file's defaults, and a bad value read as not read", () => {
    const p = partialOf(['base = "https://a.example"', "max_chars = 5", ""].join("\n"));
    expect(p).toEqual({
      spec: undefined,
      base: "https://a.example",
      origin: "https://a.example",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: [],
      write: true,
      writeAllowance: true,
      proposed: false,
      purpose: null,
    });
    expect(
      partialOf(
        published([
          'auth = "magic"',
          'token_query = "a b"',
          'write_allowance = "yes"',
          'write = "yes"',
          "only = 5",
        ]),
      ),
    ).toMatchObject({
      only: undefined,
      auth: undefined,
      tokenQuery: undefined,
      writeAllowance: undefined,
      write: undefined,
    });
    expect(
      partialOf(
        published([
          "max_chars = 5",
          "write_allowance = false",
          "proposed = true",
          'purpose = "list the pets"',
        ]),
      ),
    ).toMatchObject({ writeAllowance: false, proposed: true, purpose: "list the pets" });
  });

  test("a recorded file's defaults, and a bad value read as not read", () => {
    expect(partialOf(recorded(["max_chars = 5"]), "shop.toml")).toEqual({
      spec: "shop.recorded.json",
      base: "https://shop.example",
      origin: "https://shop.example",
      auth: "none",
      tokenHeader: null,
      tokenQuery: null,
      only: ["get-a"],
      write: false,
      writeAllowance: true,
      proposed: false,
      purpose: null,
    });
    expect(
      partialOf(
        recorded(["max_chars = 5", "write = true", "proposed = true", 'purpose = "groceries"']),
        "shop.toml",
      ),
    ).toMatchObject({ write: true, proposed: true, purpose: "groceries" });
    expect(partialOf(recorded(['write = "yes"', "purpose = 5"]), "shop.toml")).toMatchObject({
      write: undefined,
      purpose: undefined,
    });
    const badSite = partialOf(recorded([]).replace("shop.example", "Shop.example"), "shop.toml");
    expect(badSite).toMatchObject({ base: undefined, origin: undefined });
    const noSite = partialOf(recorded([]).replace('site = "shop.example"\n', ""), "shop.toml");
    expect(noSite).toMatchObject({ base: undefined, origin: undefined });
  });
});

describe("a recorded service's values", () => {
  test("max_chars, sites, proposed, purpose and enabled read as written, or their defaults", () => {
    const set = parseServiceFile(
      "shop.toml",
      recorded([
        "max_chars = 5000",
        'sites = ["shop.example"]',
        'purpose = "groceries"',
        "enabled = false",
      ]),
    ).service;
    expect(set).toMatchObject({
      maxChars: 5000,
      sites: ["shop.example"],
      proposed: false,
      purpose: "groceries",
      enabled: false,
    });
    const plain = parseServiceFile("shop.toml", recorded([])).service;
    expect(plain).toMatchObject({
      maxChars: DEFAULT_MAX_CHARS,
      sites: [],
      proposed: false,
      purpose: null,
      enabled: true,
    });
  });
});

describe("parseServiceFile's errors", () => {
  test("a TOML error has an empty path, and an error with no line has no line key", () => {
    const syntax = parseServiceFile("s.toml", "spec = [\nbase").errors;
    expect(syntax).toHaveLength(1);
    expect(syntax[0]?.path).toBe("");
    const missing = parseServiceFile("s.toml", 'base = "https://a.example"\n').errors;
    expect(missing).toEqual([
      {
        file: "apis/s.toml",
        path: "",
        message: "spec is required: the address or file of the service's OpenAPI description",
      },
    ]);
    expect(Object.hasOwn(missing[0] ?? {}, "line")).toBe(false);
  });
});

describe("removed copies", () => {
  test("the twentieth copy is the last one taken", () => {
    const present = [
      "a.toml.removed",
      ...Array.from({ length: 18 }, (_, i) => `a.toml.removed.${i + 2}`),
    ];
    expect(removedName("a.toml", present)).toEqual({ name: "a.toml.removed.20", n: 20 });
    expect(removedName("a.toml", [...present, "a.toml.removed.20"])).toBeNull();
  });

  test("newestRemoved reads .removed as 1, .2 to .20 by number, and nothing else", () => {
    expect(newestRemoved("a.toml", ["a.toml.removed"])).toEqual({ name: "a.toml.removed", n: 1 });
    expect(newestRemoved("a.toml", ["a.toml.removed.15", "a.toml.removed"])).toEqual({
      name: "a.toml.removed.15",
      n: 15,
    });
    expect(newestRemoved("a.toml", ["a.toml.removed.3", "a.toml.removed.2"])).toEqual({
      name: "a.toml.removed.3",
      n: 3,
    });
    expect(newestRemoved("a.toml", ["a.toml.removedx.5"])).toBeNull();
    expect(newestRemoved("a.toml", ["a.toml.removed.x"])).toBeNull();
  });

  test("removedStems takes a copy number of any digits, and nothing after it", () => {
    expect(removedStems(["a.toml.removed.12", "b.toml.removed.bak", "c.toml.removed.2"])).toEqual([
      "a",
      "c",
    ]);
  });
});

describe("editServiceFile: read_ops and the picker's labels", () => {
  const SHOP = recorded(['read_ops = ["get-a"]']).replace(
    'only = ["get-a"]',
    'only = ["get-a", "post-b"]',
  );
  const edit = (
    edits: Parameters<typeof editServiceFile>[2],
    options?: Parameters<typeof editServiceFile>[3],
  ) => editServiceFile("shop.toml", SHOP, edits, options);
  const notSet = {
    error: "apis/shop.toml: read_ops is not set by a command; change it in the file",
  };

  test("read_ops is a list or null, never another value", () => {
    expect(edit([{ key: "read_ops", value: "x" }])).toEqual(notSet);
  });

  test("a narrowing may keep every label it had", () => {
    expect(textOf(edit([{ key: "read_ops", value: ["get-a"] }]))).toBe(SHOP);
  });

  test("the picker labels ids only, read from the edited only wherever it is in the edits", () => {
    const r = edit(
      [
        { key: "write", value: true },
        { key: "read_ops", value: ["get-a", "post-b"] },
      ],
      { relabel: true },
    );
    expect(parseServiceFile("shop.toml", textOf(r)).service).toMatchObject({
      write: true,
      readOps: ["get-a", "post-b"],
    });
    expect(edit([{ key: "read_ops", value: ["get-a", "put-c"] }], { relabel: true })).toEqual(
      notSet,
    );
  });
});

describe("editServiceFile: lists over several lines", () => {
  const head = 'spec = "https://a.example/openapi.json"\nbase = "https://a.example"\n';
  const keep = (only: string) =>
    editServiceFile("s.toml", `${head}${only}\n`, [{ key: "only", value: ["x"] }], {
      joinLists: true,
    });

  test("a comment with a bracket in it is skipped", () => {
    expect(textOf(keep('only = [\n  "a", # see ] below\n  "b",\n]'))).toBe(`${head}only = ["x"]\n`);
  });

  test("a basic string's escaped quote and a literal string's backslash end where TOML ends them", () => {
    expect(textOf(keep('only = [\n  "a\\"b",\n  "c",\n]'))).toBe(`${head}only = ["x"]\n`);
    expect(textOf(keep("only = [\n  'x\\',\n  'y',\n]"))).toBe(`${head}only = ["x"]\n`);
  });
});

describe("editServiceFile: where a key the file lacks goes", () => {
  const head = 'spec = "https://a.example/openapi.json"\nbase = "https://a.example"\n';
  const add = (text: string) =>
    textOf(editServiceFile("s.toml", text, [{ key: "write", value: false }]));

  test("at the end of a file without a table, with no blank line", () => {
    expect(add(head)).toBe(`${head}write = false\n`);
  });

  test("above an indented table header, and above the comment and blank lines that belong to it", () => {
    expect(add(`${head}  [headers]\nX-A = "1"\n`)).toBe(
      `${head}write = false\n  [headers]\nX-A = "1"\n`,
    );
    expect(add(`${head}  # versions\n[headers]\nX-A = "1"\n`)).toBe(
      `${head}write = false\n  # versions\n[headers]\nX-A = "1"\n`,
    );
    expect(add(`${head}  \n[headers]\nX-A = "1"\n`)).toBe(
      `${head}write = false\n  \n[headers]\nX-A = "1"\n`,
    );
  });

  test("below a key line with a comment after it", () => {
    const text = `${head}proposed = true # from the agent\n[headers]\nX-A = "1"\n`;
    expect(add(text)).toBe(
      `${head}proposed = true # from the agent\nwrite = false\n[headers]\nX-A = "1"\n`,
    );
  });

  test("at the end when the only bracket is inside an inline table", () => {
    const text = recorded(['defaults = { "filter[q]" = "x" }']);
    expect(textOf(editServiceFile("shop.toml", text, [{ key: "write", value: true }]))).toBe(
      `${text}write = true\n`,
    );
  });

  test("with the file's CRLF line ends above a table", () => {
    const text = `${head}[headers]\nX-A = "1"\n`.replaceAll("\n", "\r\n");
    expect(add(text)).toBe(`${head}write = false\n[headers]\nX-A = "1"\n`.replaceAll("\n", "\r\n"));
  });

  test("a value the file's reader refuses writes nothing", () => {
    expect(editServiceFile("s.toml", head, [{ key: "max_chars", value: 5n }])).toEqual({
      error: "apis/s.toml would not read as a service with that change; nothing was written",
    });
  });
});

describe("editServiceFile: the kept values of a recorded file", () => {
  const base = recorded(["write = false"]);

  test("no values change nothing, and headers alone add only [headers]", () => {
    expect(textOf(editServiceFile("shop.toml", base, [], { values: {} }))).toBe(base);
    expect(
      textOf(editServiceFile("shop.toml", base, [], { values: { headers: [["X-B", "1"]] } })),
    ).toBe(`${base}\n[headers]\nX-B = "1"\n`);
  });

  test("a refusal names the table that is not plain, whichever comes first", () => {
    const text = recorded(['headers = { X-A = "1" }', "", "[defaults]", 'storeId = "K204"']);
    expect(
      editServiceFile("shop.toml", text, [], {
        values: { defaults: [["page", 2]], headers: [["X-B", "1"]] },
      }),
    ).toEqual({
      error: "apis/shop.toml: [headers] is not a plain table; change it in the file",
    });
  });

  test("a default that is not a whole number writes nothing, and never throws", () => {
    const keep = (value: number) =>
      editServiceFile("shop.toml", base, [], { values: { defaults: [["page", value]] } });
    expect(keep(1.5)).toEqual({
      error: "apis/shop.toml would not read as a service with that change; nothing was written",
    });
    // NaN has no TOML literal and 2 ** 60 is past what the line edit reads back, so it fails.
    expect(keep(Number.NaN)).toHaveProperty("error");
    expect(keep(2 ** 60)).toHaveProperty("error");
  });
});
