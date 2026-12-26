// The host's pure part of agent APIs (docs/specs/agent-apis.md, behaviours 1 and 26, decisions
// 4, 9 and 18): `:api`'s words, where a service's description comes from, and the cached
// compiled index, keyed by the spec address and the converter's version.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  CACHE_FORMAT,
  REVALIDATE_MS,
  cacheEntryText,
  cacheKeySource,
  operationsText,
  checkToken,
  checkBasic,
  basicSecrets,
  checkExpiry,
  expiryNotice,
  tokenRefusedNotice,
  expiryStage,
  expiryStored,
  localDay,
  laterStage,
  dayBefore,
  parseApiCommand,
  exportPlan,
  exportedNotice,
  recordQuestion,
  recordName,
  recordStartNotice,
  recordStopText,
  readCacheEntry,
  operationChanges,
  operationsSeen,
  newOperationsNotice,
  readOperationsSeen,
  operationsSeenText,
  refreshNotice,
  tabAddSpec,
  specLocation,
  isStale,
} from "../src/api/api-services.ts";
import { INDEX_VERSION, indexDescription } from "../src/api/openapi-index.ts";
import { MAX_MAX_CHARS, MIN_MAX_CHARS } from "../src/api/api-reply.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";

const PETSTORE = readFileSync(new URL("./fixtures/openapi/petstore.json", import.meta.url), "utf8");

/** The service of a file `pets.toml` holding `spec`. */
const serviceWith = (spec: string) => {
  const r = parseServiceFile(
    "pets.toml",
    `spec = ${JSON.stringify(spec)}\nbase = "https://petstore3.swagger.io/api/v3"\n`,
  );
  expect(r.errors).toEqual([]);
  return r.service!;
};

const WHERE = { folder: "/home/u/.config/vimma", home: "/home/u" };

describe("parseApiCommand", () => {
  // recorded-apis behaviours 1 and 4: `:api record <name>` starts a recording of the current tab's
  // site, `:api record stop` ends it; the name follows agent-apis behaviour 2.
  test("record <name> and record stop", () => {
    expect(parseApiCommand("record shop")).toEqual({ kind: "record", name: "shop" });
    expect(parseApiCommand("  record   my-shop2 ")).toEqual({ kind: "record", name: "my-shop2" });
    expect(parseApiCommand("record stop")).toEqual({ kind: "record-stop" });
    // Decision 73: no name takes one from the tab's site.
    expect(parseApiCommand("record")).toEqual({ kind: "record", name: null });
    expect(parseApiCommand("  record ")).toEqual({ kind: "record", name: null });
    for (const text of ["record Shop", "record shop now", "record stop now", "record 1x"]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api record takes a name/);
    }
  });

  // recorded-api-export behaviour 1: `:api export <name>` takes one service name and nothing more.
  test("export <name>", () => {
    expect(parseApiCommand("export shop")).toEqual({ kind: "export", name: "shop" });
    expect(parseApiCommand("  export   my-shop2 ")).toEqual({ kind: "export", name: "my-shop2" });
    for (const text of [
      "export",
      "export shop now",
      "export Shop",
      "export ../shop",
      "export 1x",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toBe(
        ":api export takes one service name (:api lists them)",
      );
    }
    const near = parseApiCommand("exprot shop");
    expect(near.kind === "refuse" && near.text).toMatch(/did you mean "export"\?$/);
  });

  // Decisions 59 and 60: `:api` and `:api list` are the list; remove and restore take one name.
  test("list, remove <name> and restore <name>", () => {
    expect(parseApiCommand("list")).toEqual({ kind: "list" });
    expect(parseApiCommand("remove github")).toEqual({ kind: "remove", name: "github" });
    expect(parseApiCommand(" restore  my-api ")).toEqual({ kind: "restore", name: "my-api" });
    for (const text of [
      "list x",
      "remove",
      "remove a b",
      "remove Bad_Name",
      "restore",
      "restore ../x",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api /);
    }
    const near = parseApiCommand("remvoe github");
    expect(near.kind === "refuse" && near.text).toContain('did you mean "remove"');
  });

  // Behaviour 65, decision 56: with no name, every kept service that is on.
  test("without a word, the list; refresh takes one service name, or none for all", () => {
    expect(parseApiCommand("")).toEqual({ kind: "list" });
    expect(parseApiCommand("  ")).toEqual({ kind: "list" });
    expect(parseApiCommand("refresh")).toEqual({ kind: "refresh", name: null });
    expect(parseApiCommand(" refresh ")).toEqual({ kind: "refresh", name: null });
    expect(parseApiCommand("refresh petstore")).toEqual({ kind: "refresh", name: "petstore" });
    expect(parseApiCommand(" refresh   my-api ")).toEqual({ kind: "refresh", name: "my-api" });
  });

  // Behaviours 32 to 34 (Delivery 10): keep and drop take one name; add takes the description's
  // address and, optionally, a name. The address is checked by the host, as a proposal's is.
  test("keep <name>, drop <name> and add <address> [<name>]", () => {
    expect(parseApiCommand("keep pets")).toEqual({ kind: "keep", name: "pets" });
    expect(parseApiCommand(" drop  pets ")).toEqual({ kind: "drop", name: "pets" });
    expect(parseApiCommand("add https://a.example/openapi.json")).toEqual({
      kind: "add",
      spec: "https://a.example/openapi.json",
      name: null,
      base: null,
    });
    expect(parseApiCommand("add https://a.example/openapi.json my-api")).toEqual({
      kind: "add",
      spec: "https://a.example/openapi.json",
      name: "my-api",
      base: null,
    });
    for (const text of [
      "keep",
      "keep a b",
      "keep Pets",
      "drop",
      "drop 1x",
      "add https://a.example/x.json Bad",
      "add https://a.example/x.json a b",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api /);
    }
    // Behaviour 54: a base after the name, or in its place, since a name holds no `:` or `/`.
    expect(
      parseApiCommand("add https://a.example/openapi.json my-api https://eu.a.example/v1"),
    ).toEqual({
      kind: "add",
      spec: "https://a.example/openapi.json",
      name: "my-api",
      base: "https://eu.a.example/v1",
    });
    expect(parseApiCommand("add https://a.example/openapi.json https://eu.a.example/v1")).toEqual({
      kind: "add",
      spec: "https://a.example/openapi.json",
      name: null,
      base: "https://eu.a.example/v1",
    });
    for (const text of [
      "add https://a.example/x.json my-api https://b.example https://c.example",
      "add https://a.example/x.json https://b.example my-api",
      "add https://a.example/x.json my-api other",
      "add pets https://b.example https://c.example",
      "add pets other",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api add .*base/);
    }
    // The tab's address (behaviour 77) takes a base after the name, since a first word that is
    // an address is the description's.
    expect(parseApiCommand("add pets https://b.example/v1")).toEqual({
      kind: "add",
      spec: null,
      name: "pets",
      base: "https://b.example/v1",
    });
    const near = parseApiCommand("kepe pets");
    expect(near.kind === "refuse" && near.text).toContain('did you mean "keep"');
  });

  // Behaviour 77: without an address, add takes the selected tab's, with a name if one is given;
  // a word of a service name's form is a name, since an address starts with https://.
  test("add without an address, or with a name alone, takes the tab's address", () => {
    expect(parseApiCommand("add")).toEqual({ kind: "add", spec: null, name: null, base: null });
    expect(parseApiCommand(" add  pets ")).toEqual({
      kind: "add",
      spec: null,
      name: "pets",
      base: null,
    });
    expect(parseApiCommand("add openapi.json")).toEqual({
      kind: "add",
      spec: "openapi.json",
      name: null,
      base: null,
    });
    for (const text of ["add pets cats"]) {
      const r = parseApiCommand(text);
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api add /);
    }
  });

  // Behaviour 75: rename takes the old name and the new one, each held to the rule for a
  // service's name, and nothing more.
  test("rename takes the old name and a new one, each a service name", () => {
    expect(parseApiCommand("rename github gh")).toEqual({
      kind: "rename",
      name: "github",
      to: "gh",
    });
    expect(parseApiCommand(" rename  my-api  my-api-2 ")).toEqual({
      kind: "rename",
      name: "my-api",
      to: "my-api-2",
    });
    for (const text of [
      "rename",
      "rename github",
      "rename github gh x",
      "rename github Gh",
      "rename github 1gh",
      `rename github ${"a".repeat(33)}`,
      "rename Bad_Name gh",
      "rename github ../gh",
      "rename github gh.toml",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api rename takes /);
    }
    const near = parseApiCommand("renmae github gh");
    expect(near.kind === "refuse" && near.text).toContain('did you mean "rename"');
  });

  // Behaviours 43 and 44, decision 38: confirm takes one name; set takes a name and write on or
  // write off, and every other key stays an edit of the service's file.
  test("confirm <name> and set <name> write on|off", () => {
    expect(parseApiCommand("confirm pets")).toEqual({ kind: "confirm", name: "pets" });
    expect(parseApiCommand(" set  pets  write  on ")).toEqual({
      kind: "set",
      name: "pets",
      key: "write",
      value: true,
    });
    expect(parseApiCommand("set pets write off")).toEqual({
      kind: "set",
      name: "pets",
      key: "write",
      value: false,
    });
    for (const text of [
      "confirm",
      "confirm a b",
      "confirm Pets",
      "set",
      "set pets",
      "set Pets write on",
    ]) {
      const r = parseApiCommand(text);
      expect(r.kind, text).toBe("refuse");
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api (confirm|set) /);
    }
    for (const text of ["set pets write", "set pets write yes", "set pets write on now"]) {
      const r = parseApiCommand(text);
      expect(r.kind === "refuse" && r.text, text).toMatch(/^:api set pets write takes on or off/);
    }
    // Another key is an edit of the file; the word typed is not repeated, since a token pasted
    // there by mistake would show again.
    const other = parseApiCommand("set pets spec https://pets.example/b.json");
    expect(other.kind === "refuse" && other.text).toBe(
      ":api set pets takes on, off, write on|off, write_allowance on|off, " +
        "shared_sign_in on|off, purpose <text>, sites <host> …, max_chars <n>, only +<entry>, " +
        "only -<entry> or base <address>; change other keys in apis/pets.toml",
    );
    const pasted = parseApiCommand("set pets ghp_0123456789abcdef");
    expect(JSON.stringify(pasted)).not.toContain("ghp_");
    const near = parseApiCommand("confrim pets");
    expect(near.kind === "refuse" && near.text).toContain('did you mean "confirm"');
  });

  // Behaviour 62, decision 54: `:api log <name>` is `:mcp log` for one service.
  test("log <name>", () => {
    expect(parseApiCommand("log pets")).toEqual({ kind: "log", name: "pets" });
    for (const text of ["log", "log Pets", "log pets more"]) {
      expect(parseApiCommand(text), text).toEqual({
        kind: "refuse",
        text: ":api log takes one service name (:api lists them)",
      });
    }
  });

  // Behaviour 58, decision 51: on and off write `enabled`.
  test("set <name> off and on", () => {
    expect(parseApiCommand("set pets off")).toEqual({
      kind: "set",
      name: "pets",
      key: "enabled",
      value: false,
    });
    expect(parseApiCommand(" set pets  on ")).toEqual({
      kind: "set",
      name: "pets",
      key: "enabled",
      value: true,
    });
    const more = parseApiCommand("set pets off now");
    expect(more.kind === "refuse" && more.text).toBe(":api set pets off takes nothing more");
  });

  // docs/specs/recorded-apis.md behaviour 42: `shared_sign_in on|off`, whether every
  // conversation's calls of a recorded service use the agent workspace's sign-in.
  test("set <name> shared_sign_in on and off", () => {
    expect(parseApiCommand("set shop shared_sign_in on")).toEqual({
      kind: "set",
      name: "shop",
      key: "shared_sign_in",
      value: true,
    });
    expect(parseApiCommand("set shop shared_sign_in off")).toEqual({
      kind: "set",
      name: "shop",
      key: "shared_sign_in",
      value: false,
    });
    for (const bad of ["set shop shared_sign_in", "set shop shared_sign_in true"]) {
      const r = parseApiCommand(bad);
      expect(r.kind === "refuse" && r.text, bad).toBe(
        ":api set shop shared_sign_in takes on or off",
      );
    }
  });

  // Behaviour 57 with Delivery 13: `write_allowance on|off`, whether a write's question may offer
  // the standing allowance (behaviours 40 and 50).
  test("set <name> write_allowance on and off", () => {
    expect(parseApiCommand("set pets write_allowance off")).toEqual({
      kind: "set",
      name: "pets",
      key: "write_allowance",
      value: false,
    });
    expect(parseApiCommand("set pets write_allowance on")).toEqual({
      kind: "set",
      name: "pets",
      key: "write_allowance",
      value: true,
    });
    for (const bad of [
      "set pets write_allowance",
      "set pets write_allowance yes",
      "set pets write_allowance on now",
    ]) {
      const r = parseApiCommand(bad);
      expect(r.kind === "refuse" && r.text, bad).toBe(
        ":api set pets write_allowance takes on or off",
      );
    }
    const other = parseApiCommand("set pets nonsense 1");
    expect(other.kind === "refuse" && other.text).toContain("write_allowance on|off");
  });

  // Behaviour 57, decision 50: each key a user changes once a service is set up, its value held
  // to the file's rules before anything is written.
  test("set <name> purpose, sites, max_chars, only and base", () => {
    expect(parseApiCommand("set pets purpose   list  the pets ")).toEqual({
      kind: "set",
      name: "pets",
      key: "purpose",
      value: "list  the pets",
    });
    // Quotes around the whole text are the user's habit, not part of the purpose.
    expect(parseApiCommand('set pets purpose "list the pets"')).toMatchObject({
      value: "list the pets",
    });
    // Quotes inside the text are the purpose's own.
    expect(parseApiCommand('set pets purpose "a" and "b"')).toMatchObject({
      value: '"a" and "b"',
    });
    expect(parseApiCommand("set pets sites Pets.example shop.pets.example")).toEqual({
      kind: "set",
      name: "pets",
      key: "sites",
      value: ["pets.example", "shop.pets.example"],
    });
    // No host: the line goes.
    expect(parseApiCommand("set pets sites")).toEqual({
      kind: "set",
      name: "pets",
      key: "sites",
      value: [],
    });
    expect(parseApiCommand("set pets max_chars 20000")).toEqual({
      kind: "set",
      name: "pets",
      key: "max_chars",
      value: 20000,
    });
    expect(parseApiCommand("set pets only +Pet Store")).toEqual({
      kind: "only",
      name: "pets",
      add: true,
      entry: "Pet Store",
    });
    expect(parseApiCommand("set pets only - /pets/{id}")).toEqual({
      kind: "only",
      name: "pets",
      add: false,
      entry: "/pets/{id}",
    });
    expect(parseApiCommand("set pets base https://pets.example/v2/")).toEqual({
      kind: "set",
      name: "pets",
      key: "base",
      value: "https://pets.example/v2",
    });
    const refused = (text: string, said: string) => {
      const r = parseApiCommand(text);
      expect(r.kind === "refuse" && r.text, text).toBe(said);
    };
    refused(
      "set pets purpose",
      ":api set pets purpose takes 1 to 120 printable characters on one line: what the service is for",
    );
    refused(
      `set pets purpose ${"x".repeat(121)}`,
      ":api set pets purpose takes 1 to 120 printable characters on one line: what the service is for",
    );
    refused(
      "set pets sites pets..example",
      ":api set pets sites takes host names, such as github.com, or none to remove the line",
    );
    for (const n of ["999", "500001", "20k", "1e4", "-1"]) {
      refused(
        `set pets max_chars ${n}`,
        ":api set pets max_chars takes a whole number from 1000 to 500000",
      );
    }
    refused("set pets only issues", ":api set pets only takes +<entry> or -<entry>");
    refused("set pets only +", ":api set pets only takes +<entry> or -<entry>");
    refused(
      "set pets only +/",
      ":api set pets only: only's path / keeps every operation, so the rest of only does nothing; leave only out to keep them all",
    );
    // base is held to behaviour 4's rules, and the refusal says which.
    refused(
      "set pets base http://pets.example",
      ":api set pets base: base must start with https:// (in lower case)",
    );
    refused(
      "set pets base https://localhost:8080",
      ":api set pets base: base must be an https:// address whose host is not a local address or name (localhost): Vimma does not send API requests to the local network",
    );
    refused("set pets base", ":api set pets base takes one https:// address");
    refused(
      "set pets base https://a.example https://b.example",
      ":api set pets base takes one https:// address",
    );
  });

  test("anything else is refused with what :api takes", () => {
    for (const text of ["refresh a b", "refresh Bad_Name", "lst"]) {
      const r = parseApiCommand(text);
      expect(r.kind).toBe("refuse");
      expect(r.kind === "refuse" && r.text).toMatch(/^:api /);
    }
    const near = parseApiCommand("refrsh pets");
    expect(near.kind === "refuse" && near.text).toContain('did you mean "refresh"');
  });
});

// docs/specs/agent-apis.md behaviour 5: `:api token <name>` opens the masked field, and
// `--forget` removes the token. The token itself never goes on the command line.
describe("parseApiCommand: token", () => {
  test("token takes one service name, and --forget after it removes the token", () => {
    expect(parseApiCommand("token github")).toEqual({ kind: "token", name: "github" });
    expect(parseApiCommand(" token  my-api ")).toEqual({ kind: "token", name: "my-api" });
    expect(parseApiCommand("token github --forget")).toEqual({ kind: "forget", name: "github" });
  });

  test("a word after the name still opens the field, and the result never holds the word", () => {
    // A user who types the token after the name (`:api token github ghp_…`) gets the masked
    // field anyway, told that what followed the name was not used: a refusal alone stored
    // nothing and said so only in a notice that went before it could be read.
    const secret = "ghp_0123456789abcdef";
    const r = parseApiCommand(`token github ${secret}`);
    expect(r).toEqual({ kind: "token", name: "github", extra: true });
    expect(JSON.stringify(r)).not.toContain(secret);
    expect(parseApiCommand(`token github ${secret} more`)).toEqual({
      kind: "token",
      name: "github",
      extra: true,
    });
    for (const text of ["token", "token Bad_Name", "token --forget", "token a --forget b"]) {
      const bad = parseApiCommand(text);
      expect(bad.kind, text).toBe("refuse");
    }
  });
});

// Behaviour 53: basic authentication's user name and password, typed in the masked field as
// `user name:password`, and the forms of it a reply could echo.
describe("checkBasic", () => {
  test("a user name and a password with a colon between are kept as one pair", () => {
    expect(checkBasic("  ann:s3cret:with:colons  ")).toEqual({ token: "ann:s3cret:with:colons" });
    expect(checkBasic("sk_live_key:")).toEqual({ token: "sk_live_key:" });
    for (const text of ["", "ann", ":pw", "ann s:pw", "ann:pwä"]) {
      const r = checkBasic(text);
      expect("error" in r, JSON.stringify(text)).toBe(true);
      if ("error" in r && text.trim()) expect(r.error).not.toContain(text.trim());
    }
    expect(checkBasic("ann")).toEqual({
      error: "type the user name and the password as user name:password",
    });
  });

  // The security review of behaviour 53: a short password, matched in either case, would mark
  // common words of a reply and let an agent find where it stood.
  test("a password, or a user name without one, shorter than 8 characters is refused", () => {
    for (const text of ["ann:admin", "ann:Passw0r", "sk_live:", "a:"]) {
      const r = checkBasic(text);
      expect(r, text).toEqual({
        error:
          "the password is shorter than 8 characters (or, without one, the user name): Vimma " +
          "takes no shorter one, since replies are scrubbed of it",
      });
    }
    expect(checkBasic("ann:Passw0rd")).toEqual({ token: "ann:Passw0rd" });
  });

  test("the pair, its encoded form and the password are each a secret, in their own case", () => {
    const cased = (...texts: string[]) => texts.map((text) => ({ text, cased: true }));
    expect(basicSecrets("ann:s3cret-pw")).toEqual(
      cased(
        "ann:s3cret-pw",
        btoa("ann:s3cret-pw"),
        btoa("ann:s3cret-pw").replace(/=+$/, ""),
        "s3cret-pw",
      ),
    );
    // Without a password the user name is the key (as some services take one), so it is the secret.
    expect(basicSecrets("sk_live_key:")).toEqual(
      cased("sk_live_key:", btoa("sk_live_key:"), btoa("sk_live_key:"), "sk_live_key"),
    );
  });
});

describe("checkToken", () => {
  test("a token of printable ASCII is kept, without the spaces around it", () => {
    expect(checkToken("  ghp_abc-DEF.123/+=~  ")).toEqual({ token: "ghp_abc-DEF.123/+=~" });
    expect(checkToken("x".repeat(4096))).toEqual({ token: "x".repeat(4096) });
  });

  test("an empty, long or non-ASCII token is refused, and the refusal never repeats it", () => {
    for (const text of [
      "",
      "   ",
      "x".repeat(4097),
      "tök",
      "a b",
      "a\tb",
      "a\nb",
      "ａbc",
      "a\u200bb",
    ]) {
      const r = checkToken(text);
      expect("error" in r, JSON.stringify(text)).toBe(true);
      if ("error" in r && text.trim()) expect(r.error).not.toContain(text.trim());
    }
    expect(checkToken("")).toEqual({ error: "no token was entered" });
  });
});

// Behaviour 77: the tab's address is taken only when the tab shows a JSON document, by its content
// type as Firefox's JSON viewer reads it, and never from the agent workspace; its fragment is
// dropped, since it never reaches the server. The address is then held to spec's rules by the
// host, as a typed one is.
describe("tabAddSpec", () => {
  const NO_JSON = ":api add needs an address: this tab shows no JSON description";
  test("takes the address of a JSON document, without its fragment", () => {
    expect(
      tabAddSpec({ contentType: "application/json", address: "https://a.example/openapi.json" }),
    ).toEqual({ spec: "https://a.example/openapi.json" });
    expect(
      tabAddSpec({
        contentType: "application/vnd.oai.openapi+json",
        address: "https://a.example/v3/api-docs#/paths",
      }),
    ).toEqual({ spec: "https://a.example/v3/api-docs" });
    expect(
      tabAddSpec({ contentType: "Application/JSON", address: "http://a.example/x.json" }),
    ).toEqual({ spec: "http://a.example/x.json" });
  });

  test("refuses a tab that shows anything else, whatever its address says", () => {
    for (const contentType of [
      "text/html",
      "text/plain",
      "application/jsonl",
      "application/x-ndjson",
      "text/json",
      "application/javascript",
      "",
      null,
      undefined,
    ]) {
      expect(
        tabAddSpec({ contentType, address: "https://a.example/openapi.json" }),
        String(contentType),
      ).toEqual({ refuse: NO_JSON });
    }
    expect(tabAddSpec({ contentType: "application/json", address: null })).toEqual({
      refuse: NO_JSON,
    });
  });

  test("refuses a tab of the agent workspace, where an agent may have chosen the address", () => {
    const r = tabAddSpec({
      contentType: "application/json",
      address: "https://a.example/openapi.json",
      agent: true,
    });
    expect("refuse" in r && r.refuse).toMatch(/agent workspace/);
    expect("refuse" in r && r.refuse).toContain("let the agent propose the service");
    expect("refuse" in r && r.refuse).toContain(":api add <address>");
  });
});

// Behaviour 76: the date typed after a token is the user's note of when it expires, a local
// calendar date that is not in the past; from seven days before, the row and one notice a stage
// say so, and the token is still sent after it.
describe("checkExpiry", () => {
  const TODAY = "2026-12-01";

  test("an ISO calendar date from today on is taken, and an empty line means none", () => {
    expect(checkExpiry("2026-12-01", TODAY)).toEqual({ expires: "2026-12-01" });
    expect(checkExpiry("  2027-02-27 ", TODAY)).toEqual({ expires: "2027-02-27" });
    expect(checkExpiry("2028-02-29", TODAY)).toEqual({ expires: "2028-02-29" });
    expect(checkExpiry("", TODAY)).toEqual({ expires: null });
    expect(checkExpiry("   ", TODAY)).toEqual({ expires: null });
  });

  test("a text that is not a calendar date is refused, naming the form", () => {
    for (const text of [
      "2027-02-30",
      "2027-13-01",
      "2027-00-10",
      "2027-04-31",
      "2027-02-29",
      "27.2.2027",
      "2027-2-27",
      "2027/02/27",
      "20270227",
      "2027-02-27T00:00",
      "tomorrow",
      "２０２７-02-27",
    ]) {
      expect(checkExpiry(text, TODAY), text).toEqual({
        error: "the expiry date is not a calendar date: type it as YYYY-MM-DD, or leave it empty",
      });
    }
  });

  test("a past date is refused, naming today", () => {
    expect(checkExpiry("2026-11-30", TODAY)).toEqual({
      error: "the expiry date 2026-11-30 has passed (today is 2026-12-01)",
    });
    expect(checkExpiry("1999-01-01", TODAY)).toHaveProperty("error");
  });
});

describe("dayBefore", () => {
  test("the calendar's day before, across a month, a year and a leap day", () => {
    expect(dayBefore("2026-12-01")).toBe("2026-11-30");
    expect(dayBefore("2027-01-01")).toBe("2026-12-31");
    expect(dayBefore("2028-03-01")).toBe("2028-02-29");
    expect(dayBefore("not a day")).toBe("not a day");
  });
});

describe("localDay", () => {
  test("the local calendar's date, not UTC's", () => {
    expect(localDay(new Date(2026, 11, 1, 0, 0, 1))).toBe("2026-12-01");
    expect(localDay(new Date(2026, 11, 1, 23, 59, 59))).toBe("2026-12-01");
    expect(localDay(new Date(2027, 0, 9, 12))).toBe("2027-01-09");
  });
});

describe("expiryStage", () => {
  test("none until seven days before, soon from then, today on the day, expired after", () => {
    const E = "2027-03-01";
    expect(expiryStage(E, "2027-02-21")).toEqual({ stage: "none", days: 8 });
    expect(expiryStage(E, "2027-02-22")).toEqual({ stage: "soon", days: 7 });
    expect(expiryStage(E, "2027-02-28")).toEqual({ stage: "soon", days: 1 });
    expect(expiryStage(E, "2027-03-01")).toEqual({ stage: "today", days: 0 });
    expect(expiryStage(E, "2027-03-02")).toEqual({ stage: "expired", days: -1 });
    // Whole days across a change of daylight saving time and a year's end.
    expect(expiryStage("2027-04-01", "2027-03-25")).toEqual({ stage: "soon", days: 7 });
    expect(expiryStage("2027-01-03", "2026-12-31")).toEqual({ stage: "soon", days: 3 });
  });

  test("a later stage is said once: never one already said or an earlier one", () => {
    expect(laterStage("soon", null)).toBe(true);
    expect(laterStage("today", "soon")).toBe(true);
    expect(laterStage("expired", "soon")).toBe(true);
    expect(laterStage("soon", "soon")).toBe(false);
    expect(laterStage("soon", "today")).toBe(false);
    expect(laterStage("none", null)).toBe(false);
  });
});

// Behaviour 63 (Delivery 10): the notice of a 401 names the service and the command, and holds
// no token and no address.
describe("tokenRefusedNotice", () => {
  test("names the status, the service and the command that enters a new token", () => {
    expect(tokenRefusedNotice("github")).toBe("github: token refused (401), run :api token github");
  });
});

describe("expiryNotice", () => {
  test("each stage names the service and the command that enters a new token", () => {
    expect(expiryNotice("github", "2026-12-08", "2026-12-01")).toBe(
      "github: token expires in 7 days, run :api token github",
    );
    expect(expiryNotice("github", "2026-12-02", "2026-12-01")).toBe(
      "github: token expires in 1 day, run :api token github",
    );
    expect(expiryNotice("github", "2026-12-01", "2026-12-01")).toBe(
      "github: token expires today, run :api token github",
    );
    expect(expiryNotice("github", "2026-11-20", "2026-12-01")).toBe(
      "github: token expired 2026-11-20, run :api token github",
    );
  });

  test("the store's notice names the date, and the days when they are seven or fewer", () => {
    expect(expiryStored(null, "2026-12-01")).toBe("");
    expect(expiryStored("2027-02-27", "2026-12-01")).toBe("; it expires 2027-02-27");
    expect(expiryStored("2026-12-04", "2026-12-01")).toBe("; it expires in 3 days (2026-12-04)");
    expect(expiryStored("2026-12-01", "2026-12-01")).toBe("; it expires today");
  });
});

describe("specLocation", () => {
  test("an https spec is downloaded from its address", () => {
    expect(specLocation(serviceWith("https://example.com/openapi.json"), WHERE)).toEqual({
      kind: "url",
      url: "https://example.com/openapi.json",
    });
  });

  test("a file path is absolute, ~/ from home, or relative to the folder apis/", () => {
    expect(specLocation(serviceWith("/srv/api.json"), WHERE)).toEqual({
      kind: "file",
      path: "/srv/api.json",
    });
    expect(specLocation(serviceWith("~/apis/pets.json"), WHERE)).toEqual({
      kind: "file",
      path: "/home/u/apis/pets.json",
    });
    expect(specLocation(serviceWith("petstore.json"), WHERE)).toEqual({
      kind: "file",
      path: "/home/u/.config/vimma/petstore.json",
    });
    expect(specLocation(serviceWith("specs/pets.json"), WHERE)).toEqual({
      kind: "file",
      path: "/home/u/.config/vimma/specs/pets.json",
    });
  });

  test("a spec on a local address or name is refused before any download", () => {
    for (const spec of [
      "https://127.0.0.1/openapi.json",
      "https://0x7f.1/openapi.json",
      "https://2130706433/openapi.json",
      "https://[::1]/openapi.json",
      "https://192.168.1.10/openapi.json",
      "https://localhost/openapi.json",
      "https://printer.local/openapi.json",
      "https://intranet/openapi.json",
    ]) {
      const r = specLocation(serviceWith(spec), WHERE);
      expect(r.kind, spec).toBe("error");
      expect(r.kind === "error" && r.message, spec).toMatch(/local address or name/);
    }
  });
});

describe("the cached index", () => {
  const index = indexDescription(PETSTORE);
  const url = { kind: "url" as const, url: "https://example.com/openapi.json" };

  test("is keyed by the spec address and the converter's version", () => {
    expect(cacheKeySource(url)).toBe(
      `${CACHE_FORMAT}.${INDEX_VERSION} url https://example.com/openapi.json`,
    );
    expect(cacheKeySource({ kind: "file", path: "/srv/a.json" })).toBe(
      `${CACHE_FORMAT}.${INDEX_VERSION} file /srv/a.json`,
    );
    expect(cacheKeySource(url)).not.toBe(cacheKeySource({ kind: "url", url: `${url.url}?v=2` }));
  });

  test("reads back what was written, for the same key only", () => {
    const key = cacheKeySource(url);
    const text = cacheEntryText({ key, etag: '"abc"', checked: 1000, index });
    const back = readCacheEntry(text, key);
    expect(back).toEqual({ key, etag: '"abc"', checked: 1000, index });
    expect(
      readCacheEntry(text, cacheKeySource({ kind: "url", url: "https://example.org/x" })),
    ).toBe(null);
  });

  test("an entry whose time of checking is not a finite number is not used", () => {
    const key = cacheKeySource(url);
    const text = cacheEntryText({ key, etag: null, checked: 1, index });
    expect(readCacheEntry(text, key)).not.toBe(null);
    for (const checked of ['"1"', "1e999"]) {
      expect(readCacheEntry(text.replace('"checked":1', `"checked":${checked}`), key)).toBe(null);
    }
  });

  test("an entry of another converter version, or not an index, is not used", () => {
    const key = cacheKeySource(url);
    const old = JSON.parse(cacheEntryText({ key, etag: null, checked: 1, index }));
    old.index.version = INDEX_VERSION + 1;
    expect(readCacheEntry(JSON.stringify(old), key)).toBe(null);
    // A scheme's name is held to the converter's rule, and their count to its cap, so that no
    // cached index puts a name the converter would not keep in a question (behaviour 46).
    for (const schemes of [
      [{ kind: "query", name: "a b" }],
      [{ kind: "header", name: "x".repeat(65) }],
      [{ kind: "cookie", name: "" }],
      Array.from({ length: 17 }, () => ({ kind: "bearer", name: "" })),
    ]) {
      const bad = JSON.parse(cacheEntryText({ key, etag: null, checked: 1, index }));
      bad.index.schemes = schemes;
      expect(readCacheEntry(JSON.stringify(bad), key), JSON.stringify(schemes[0])).toBe(null);
    }
    // An operation's servers and the templates are held to the converter's bounds (behaviour 54),
    // so that no cached index lists more than the converter would keep.
    const values = (n: number) => Array.from({ length: n }, (_, i) => `v${i}`);
    const many = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`x${i}`, null]));
    for (const server of [
      { url: `https://${"x".repeat(300)}.example`, variables: {} },
      { url: "https://{a}.example", variables: { a: values(21) } },
      { url: "https://{a}.example", variables: many },
    ]) {
      const bad = JSON.parse(cacheEntryText({ key, etag: null, checked: 1, index }));
      bad.index.templates = [server];
      expect(readCacheEntry(JSON.stringify(bad), key), server.url.slice(0, 20)).toBe(null);
      const op = JSON.parse(cacheEntryText({ key, etag: null, checked: 1, index }));
      op.index.operations[0].servers = [server];
      expect(readCacheEntry(JSON.stringify(op), key), server.url.slice(0, 20)).toBe(null);
    }
    for (const text of [
      "",
      "not json",
      "[]",
      JSON.stringify({ key }),
      JSON.stringify({ key, etag: null, checked: 1, index: { version: INDEX_VERSION } }),
      JSON.stringify({ key, etag: 5, checked: 1, index }),
      JSON.stringify({ key, etag: null, checked: "x", index }),
      JSON.stringify({
        key,
        etag: null,
        checked: 1,
        index: { ...index, operations: [{ id: 1 }] },
      }),
    ]) {
      expect(readCacheEntry(text, key), text.slice(0, 60)).toBe(null);
    }
  });

  // Delivery 3's review: a find reads an operation's body (its fields, for the line), so a body
  // of another shape in a damaged or planted cache file is not used.
  test("an operation whose body is not the converter's shape is not used", () => {
    const key = cacheKeySource(url);
    const withBody = index.operations.find((o) => o.body !== null);
    expect(withBody).toBeDefined();
    const entry = (body: unknown) =>
      JSON.stringify({
        key,
        etag: null,
        checked: 1,
        index: { ...index, operations: [{ ...withBody, body }] },
      });
    expect(readCacheEntry(entry(withBody?.body), key)).not.toBe(null);
    for (const body of [
      {},
      { media: "xml", contentType: "application/xml", required: false, fields: [], moreFields: 0 },
      { media: "json", contentType: 5, required: false, fields: [], moreFields: 0 },
      { media: "json", contentType: "application/json", required: "no", fields: [], moreFields: 0 },
      {
        media: "json",
        contentType: "application/json",
        required: false,
        fields: "a",
        moreFields: 0,
      },
      {
        media: "json",
        contentType: "application/json",
        required: false,
        fields: [{ name: 1, required: true }],
        moreFields: 0,
      },
      {
        media: "json",
        contentType: "application/json",
        required: false,
        fields: [],
        moreFields: -1,
      },
      // Delivery 14: a body of alternatives lists each one's fields.
      ...[
        "a",
        [{ label: 1, type: "object", fields: [], moreFields: 0 }],
        [{ label: "a", type: null, fields: [], moreFields: 0 }],
        [{ label: "a", type: "object", fields: [{ name: "x" }], moreFields: 0 }],
        [{ label: "a", type: "object", fields: [], moreFields: 1.5 }],
      ].map((variants) => ({
        media: "json",
        contentType: "application/json",
        required: false,
        fields: [],
        moreFields: 0,
        variants,
        moreVariants: 0,
      })),
      {
        media: "json",
        contentType: "application/json",
        required: false,
        fields: [],
        moreFields: 0,
        variants: [],
        moreVariants: -1,
      },
    ]) {
      expect(readCacheEntry(entry(body), key), JSON.stringify(body)).toBe(null);
    }
  });

  // Delivery 14: a find shows an operation's fixed query beside its path, so a cached pair of
  // another shape is not used either.
  test("an operation whose fixed query is not the converter's shape is not used", () => {
    const key = cacheKeySource(url);
    const first = index.operations[0];
    const entry = (fixedQuery: unknown) =>
      JSON.stringify({
        key,
        etag: null,
        checked: 1,
        index: { ...index, operations: [{ ...first, fixedQuery }] },
      });
    expect(readCacheEntry(entry([{ name: "beta", value: "true" }]), key)).not.toBe(null);
    for (const fixedQuery of [
      "beta=true",
      [{ name: "beta" }],
      [{ name: "beta", value: "a b" }],
      [{ name: "a&b", value: "1" }],
      [],
    ]) {
      expect(readCacheEntry(entry(fixedQuery), key), JSON.stringify(fixedQuery)).toBe(null);
    }
  });

  test("is checked again with the description's ETag at most once a day", () => {
    expect(isStale(0, REVALIDATE_MS - 1)).toBe(false);
    expect(isStale(0, REVALIDATE_MS)).toBe(true);
    // A clock set back is no reason to keep an entry for ever.
    expect(isStale(10 * REVALIDATE_MS, 0)).toBe(true);
  });
});

describe("operationsText", () => {
  test("says how many operations a service has, after only, and when the index was cut", () => {
    expect(operationsText({ kept: 19, total: 19, truncated: false })).toBe("19 operations");
    expect(operationsText({ kept: 1, total: 1, truncated: false })).toBe("1 operation");
    expect(operationsText({ kept: 4, total: 19, truncated: false })).toBe(
      "4 operations (of 19; only)",
    );
    expect(operationsText({ kept: 5000, total: 5000, truncated: true })).toBe(
      "5000 operations (the description had more)",
    );
    // Behaviour 54: the operations left out for their servers are counted after the rest.
    expect(operationsText({ kept: 4, total: 19, truncated: false, outside: 3 })).toBe(
      "4 operations (of 19; only), 3 left out: on another server than base",
    );
    expect(operationsText({ kept: 2, total: 2, truncated: false, outside: 1 })).toBe(
      "2 operations, 1 left out: on another server than base",
    );
    expect(operationsText({ kept: 2, total: 2, truncated: false, outside: 0 })).toBe(
      "2 operations",
    );
  });
});

// Behaviour 65, decision 56: each service refreshed ends in a notice that says what it found,
// among the operations in force for it (after `only`), or why the refresh failed.
describe("what a refresh found", () => {
  const ops = (...ids: string[]) => ids.map((id) => ({ id }));

  test("the operations added and those no longer found, by id", () => {
    expect(operationChanges(ops("a", "b", "c"), ops("a", "c", "d", "e"))).toEqual({
      added: ["d", "e"],
      gone: ["b"],
    });
    expect(operationChanges(ops("a", "b"), ops("b", "a"))).toEqual({ added: [], gone: [] });
  });

  test("unchanged, what is new and gone, a first index, or the failure with its reason", () => {
    expect(refreshNotice("github", { kind: "changes", added: 0, gone: 0 })).toBe(
      "github: unchanged",
    );
    expect(refreshNotice("github", { kind: "changes", added: 9, gone: 3 })).toBe(
      "github: 9 new, 3 gone",
    );
    expect(refreshNotice("github", { kind: "changes", added: 1, gone: 0 })).toBe("github: 1 new");
    expect(refreshNotice("github", { kind: "changes", added: 0, gone: 2 })).toBe("github: 2 gone");
    // No index before this one: nothing to compare with, so the count in force.
    expect(refreshNotice("pets", { kind: "first", operations: "2 operations (of 3; only)" })).toBe(
      "pets: 2 operations (of 3; only)",
    );
    expect(refreshNotice("github", { kind: "failed", reason: "timeout" })).toBe(
      "github: description unreachable (timeout)",
    );
  });

  test("a refresh that adds operations not seen under only says their count too", () => {
    expect(refreshNotice("github", { kind: "changes", added: 9, gone: 3, unseen: 12 })).toBe(
      "github: 9 new, 3 gone; 12 new operations since you approved",
    );
    expect(refreshNotice("pets", { kind: "changes", added: 1, gone: 0, unseen: 1 })).toBe(
      "pets: 1 new; 1 new operation since you approved",
    );
    expect(refreshNotice("pets", { kind: "changes", added: 1, gone: 0, unseen: 0 })).toBe(
      "pets: 1 new",
    );
    // No index cached before it, but a record of what was approved: the count still comes.
    expect(
      refreshNotice("pets", { kind: "first", operations: "3 operations (of 4; only)", unseen: 1 }),
    ).toBe("pets: 3 operations (of 4; only); 1 new operation since you approved");
  });
});

// Behaviour 56, decision 49: the operations a service with `only` had in force when the user
// last approved its scope, kept in the profile, and what a later index added and lost against
// them; a notice only when an index brings an operation not seen that the last index lacked.
describe("the operations seen under only", () => {
  test("a first index, or one under another scope, is the record: nothing new, nothing said", () => {
    const first = operationsSeen(null, "s1", ["a", "b"]);
    expect(first).toEqual({
      record: { scope: "s1", seen: ["a", "b"], known: ["a", "b"] },
      changed: true,
      added: [],
      gone: [],
      announce: 0,
    });
    // `only` or `spec` changed: the user wrote the new scope, so what it holds is approved.
    const moved = operationsSeen(first.record, "s2", ["a", "c"]);
    expect(moved.record).toEqual({ scope: "s2", seen: ["a", "c"], known: ["a", "c"] });
    expect(moved.added).toEqual([]);
    expect(moved.announce).toBe(0);
  });

  test("an index that adds operations counts them against the record until it is renewed", () => {
    const record = { scope: "s", seen: ["a", "b"], known: ["a", "b"] };
    const later = operationsSeen(record, "s", ["a", "c", "d"]);
    expect(later).toEqual({
      record: { scope: "s", seen: ["a", "b"], known: ["a", "c", "d"] },
      changed: true,
      added: ["c", "d"],
      gone: ["b"],
      announce: 2,
    });
    // The same index again: still counted, said once.
    const again = operationsSeen(later.record, "s", ["a", "c", "d"]);
    expect(again.added).toEqual(["c", "d"]);
    expect(again.changed).toBe(false);
    expect(again.announce).toBe(0);
    // One more operation: the notice says every one not seen, not only the newest.
    expect(operationsSeen(again.record, "s", ["a", "c", "d", "e"]).announce).toBe(3);
    // An operation that comes back after it went is not new: the user saw it.
    expect(operationsSeen(later.record, "s", ["a", "b", "c", "d"]).announce).toBe(0);
    // One that went and came back unseen is said again, since the record never had it.
    const without = operationsSeen(later.record, "s", ["a"]);
    expect(without.announce).toBe(0);
    expect(operationsSeen(without.record, "s", ["a", "c"]).announce).toBe(1);
  });

  test("the record reads back as written, and anything else reads as no record", () => {
    const all = new Map([
      ["pets", { scope: "s", seen: ["getPetById"], known: ["getPetById", "addPet"] }],
    ]);
    expect(readOperationsSeen(operationsSeenText(all))).toEqual(all);
    for (const text of [
      "",
      "{",
      "[]",
      '{"services": []}',
      '{"services": {"pets": {"scope": 1, "seen": [], "known": []}}}',
      '{"services": {"pets": {"scope": "s", "seen": [1], "known": []}}}',
      '{"services": {"Not a name": {"scope": "s", "seen": [], "known": []}}}',
    ]) {
      expect(readOperationsSeen(text).size, text).toBe(0);
    }
  });

  test("the notice names the service and every operation not seen", () => {
    expect(newOperationsNotice("github", 12)).toBe("github: 12 new operations since you approved");
    expect(newOperationsNotice("pets", 1)).toBe("pets: 1 new operation since you approved");
  });
});

// recorded-apis behaviour 2: the notice before a recording starts, and behaviour 4: what a stop
// says, with its reason for every stop but the command's.
describe("the recording's question and stop notices", () => {
  test("the question names the site and the name, the risk first, then what is kept", () => {
    // Decision 73: the risk first, and what is kept in a person's words.
    expect(recordQuestion("shop.example", "shop")).toBe(
      'Record shop.example as "shop"? The site may not allow automated use and may restrict ' +
        "your account. Vimma keeps how its requests are built, and of their values only fixed " +
        "ones such as a store's id, which you see first.   y record · n no",
    );
  });

  test("a site kept under another name says so in the question", () => {
    expect(recordQuestion("shop.example", "shop2", "shop")).toBe(
      'Record shop.example as "shop2"? shop.example is already kept as shop (:api record shop ' +
        "records it again). The site may not allow automated use and may restrict your " +
        "account. Vimma keeps how its requests are built, and of their values only fixed ones " +
        "such as a store's id, which you see first.   y record · n no",
    );
  });

  test("the start's notice says what to do on the site and how to end", () => {
    expect(recordStartNotice("shop", "shop.example")).toBe(
      "recording shop on shop.example: reload the page, then do what agents will do there " +
        "(search, open a product, add one to the basket) · :api record stop when done",
    );
  });

  // Decision 73: a name from the registrable domain, so that `:api record` alone is enough.
  test("a recording's name from its site", () => {
    expect(recordName("k-ruoka.fi")).toBe("k-ruoka");
    expect(recordName("shop.example")).toBe("shop");
    expect(recordName("example.co.uk")).toBe("example");
    expect(recordName("Verkkokauppa.COM")).toBe("verkkokauppa");
    expect(recordName("xn--bcher-kva.de")).toBe("xn--bcher-kva");
    // A name starts with a letter, and `stop` is the command.
    expect(recordName("1password.com")).toBe("site-1password");
    expect(recordName("stop.com")).toBe("stop-site");
    expect(recordName("stop-.com")).toBe("stop-site");
    // At most 32 characters, and none ends with a hyphen.
    const long = recordName(`${"a".repeat(31)}-bcdef.com`);
    expect(long).toBe("a".repeat(31));
    for (const site of [
      "k-ruoka.fi",
      "1password.com",
      `${"a".repeat(40)}.com`,
      "stop.com",
      "stop-.com",
    ]) {
      expect(recordName(site)).toMatch(/^[a-z][a-z0-9-]{0,31}$/);
    }
  });

  test("each stop names its reason, the operations seen and those left out", () => {
    const base = { name: "shop", operations: 9, excluded: 0, minutes: 30, requests: 1000 };
    // Walk-through item 2: a recording waits in memory only, so its stop says so and names
    // the way to keep it.
    const keep =
      " · not kept yet: ask an agent to use shop, or pick them in :api (Enter, p) · it waits " +
      "7 days";
    expect(recordStopText({ ...base, reason: "command" })).toBe(
      `recording shop stopped: 9 operations seen${keep}`,
    );
    expect(recordStopText({ ...base, operations: 1, excluded: 3, reason: "command" })).toBe(
      `recording shop stopped: 1 operation seen, 3 requests not recorded (order or payment)${keep}`,
    );
    expect(recordStopText({ ...base, excluded: 1, reason: "command" })).toContain(
      "1 request not recorded (order or payment)",
    );
    expect(recordStopText({ ...base, excluded: 2, telemetry: 4, reason: "command" })).toBe(
      "recording shop stopped: 9 operations seen, 2 requests not recorded (order or payment), " +
        `4 requests not recorded (telemetry)${keep}`,
    );
    // Nothing to keep (decision 72): no seen list waits, so the stop says so and sends the
    // user nowhere.
    expect(recordStopText({ ...base, operations: 0, telemetry: 1, reason: "command" })).toBe(
      "recording shop stopped: no operation seen, 1 request not recorded (telemetry) · " +
        "nothing to keep",
    );
    // Behaviour 69: what the recording did not cover, after the counts; the way to keep it last.
    expect(
      recordStopText({
        ...base,
        operations: 1,
        reason: "command",
        notCovered: { pageData: 7, hosts: { "a81f-dsn.search.example": 9 }, elsewhere: 0 },
      }),
    ).toBe(
      "recording shop stopped: 1 operation seen · 7 replies were page data, not JSON · " +
        `9 requests went to a81f-dsn.search.example, which a recording does not cover${keep}`,
    );
    expect(
      recordStopText({
        ...base,
        operations: 0,
        reason: "time",
        notCovered: {
          pageData: 0,
          hosts: { "a.example": 4, "b.example": 3, "c.example": 2 },
          elsewhere: 1,
        },
      }),
    ).toBe(
      "recording shop stopped, it ran 30 minutes ([mcp] record_max_minutes): no operation seen " +
        "· 4 requests went to a.example, 3 to b.example, 2 to c.example and " +
        "1 elsewhere, which a recording does not cover · nothing to keep",
    );
    const why = {
      "tab-closed": "the tab it started on closed",
      "workspace-closed": "the agent workspace was closed",
      "mcp-off": "MCP was turned off",
      time: "it ran 30 minutes ([mcp] record_max_minutes)",
      requests: "it observed 1000 requests ([mcp] record_max_requests)",
    } as const;
    for (const [reason, text] of Object.entries(why)) {
      expect(recordStopText({ ...base, reason: reason as keyof typeof why })).toBe(
        `recording shop stopped, ${text}: 9 operations seen${keep}`,
      );
    }
    // At quit the operations are already gone, so nothing offers to keep them.
    expect(recordStopText({ ...base, reason: "quit" })).toBe(
      "recording shop stopped, Vimma quit: 9 operations seen",
    );
    expect(recordStopText({ ...base, minutes: 1, reason: "time" })).toContain("it ran 1 minute ");
    expect(recordStopText({ ...base, operations: 0, reason: "command" })).toBe(
      "recording shop stopped: no operation seen · nothing to keep",
    );
    expect(recordStopText({ ...base, operations: 0, reason: "quit" })).toBe(
      "recording shop stopped, Vimma quit: no operation seen",
    );
  });
});

describe("the export's plan and notice (recorded-api-export behaviours 2 to 4)", () => {
  const SHOP = JSON.parse(
    readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
  const shop = () => structuredClone(SHOP);

  test("a description becomes the file's name and text, with what was left out", () => {
    const plan = exportPlan("shop", shop());
    if ("refused" in plan) throw new Error(plan.refused);
    expect(plan.fileName).toBe("shop.openapi.json");
    expect(plan.operations).toBe(2);
    expect(plan.leftOut).toEqual([{ id: "api:query-SearchProducts", reason: "graphql" }]);
    expect(JSON.parse(plan.text).openapi).toBe("3.1.0");
    expect(plan.text.endsWith("}\n")).toBe(true);
  });

  test("the notice counts the operations, names the file and the folder, and what was left out", () => {
    const plan = exportPlan("shop", shop());
    if ("refused" in plan) throw new Error(plan.refused);
    expect(exportedNotice("shop", plan, "shop.openapi.json", "~/Downloads")).toBe(
      'exported shop: 2 operations to "shop.openapi.json" in ~/Downloads · 1 left out (GraphQL)',
    );
    const d = shop();
    d.operations = d.operations.filter((o: any) => o.kind === "rest").slice(0, 1);
    const one = exportPlan("shop", d);
    if ("refused" in one) throw new Error(one.refused);
    expect(exportedNotice("shop", one, "shop.openapi (1).json", "/data/dl")).toBe(
      'exported shop: 1 operation to "shop.openapi (1).json" in /data/dl',
    );
  });

  test("several reasons are counted each", () => {
    const d = shop();
    const get = d.operations.find((o: any) => o.id === "get-api-products-p1");
    d.operations.push(
      { ...structuredClone(get), id: "propfind-x", method: "PROPFIND", read: false },
      { ...structuredClone(get), id: "z-other-host", host: "api.shop.example" },
      { ...structuredClone(get), id: "z-same", path: get.path },
    );
    const plan = exportPlan("shop", d);
    if ("refused" in plan) throw new Error(plan.refused);
    expect(exportedNotice("shop", plan, "shop.openapi.json", "~/Downloads")).toBe(
      'exported shop: 2 operations to "shop.openapi.json" in ~/Downloads · 4 left out ' +
        "(1 GraphQL, 1 a method OpenAPI does not have, 1 same path on another host, 1 same path)",
    );
  });

  test("nothing to export is refused with the reason", () => {
    const gql = shop();
    gql.operations = gql.operations.filter((o: any) => o.kind === "graphql");
    gql.operations.push({ ...structuredClone(gql.operations[0]), id: "b" });
    expect(exportPlan("shop", gql)).toEqual({
      refused: "nothing to export from shop: all 2 operations are GraphQL",
    });
    const one = shop();
    one.operations = one.operations.filter((o: any) => o.kind === "graphql");
    expect(exportPlan("shop", one)).toEqual({
      refused: "nothing to export from shop: its 1 operation is GraphQL",
    });
    const mixed = shop();
    mixed.operations = [
      mixed.operations[0],
      { ...structuredClone(mixed.operations[1]), method: "PROPFIND", read: false },
    ];
    expect(exportPlan("shop", mixed)).toEqual({
      refused:
        "nothing to export from shop: all 2 operations are left out " +
        "(1 GraphQL, 1 a method OpenAPI does not have)",
    });
    const none = shop();
    none.operations = [];
    expect(exportPlan("shop", none)).toEqual({
      refused: "nothing to export from shop: it holds no operation",
    });
  });
});

// The edges of `:api`'s words and of what the profile keeps (docs/specs/agent-apis.md behaviours
// 1, 5, 53, 56 and 76; docs/specs/recorded-apis.md decision 73): each refusal's whole text, the
// bounds each value takes, and a cached index or record that is damaged.
describe("the edges of :api's words", () => {
  const refused = (text: string | undefined) => {
    const r = parseApiCommand(text);
    if (r.kind !== "refuse") throw new Error(`not refused: ${JSON.stringify(r)}`);
    return r.text;
  };

  test("no words at all is the list", () => {
    expect(parseApiCommand(undefined)).toEqual({ kind: "list" });
  });

  test("a base after a name is an address of http or https, from its first character", () => {
    expect(parseApiCommand("add pets http://pets.example/api")).toEqual({
      kind: "add",
      spec: null,
      name: "pets",
      base: "http://pets.example/api",
    });
    expect(refused("add pets xhttps://pets.example/api")).toMatch(/^:api add takes the address/);
  });

  test("each refusal says the whole of what the command takes", () => {
    expect(refused("add pets one two")).toBe(
      ":api add takes the address of an OpenAPI description (or none, in a tab that shows " +
        "one), then a name of a-z, 0-9 and - if you like, then a base, the address requests " +
        "go to, when the description names several",
    );
    expect(refused("record Bad")).toBe(
      ":api record takes a name of a-z, 0-9 and -, starting with a letter, for the site of " +
        "the current tab (none takes one from the site), or stop",
    );
    expect(refused("token")).toBe(":api token takes one service name (:api lists them)");
    expect(refused("token pets abc --forget")).toBe(
      ":api token <name> --forget takes nothing more",
    );
  });

  test("a near miss of each verb is named", () => {
    for (const [typed, verb] of [
      ["lst", "list"],
      ["ad", "add"],
      ["drp", "drop"],
      ["sett", "set"],
      ["tokn", "token"],
      ["restor", "restore"],
      ["lgo", "log"],
    ]) {
      expect(refused(typed), typed).toMatch(new RegExp(`did you mean "${verb}"\\?$`));
    }
  });

  test("set takes its words with any spaces before or between them", () => {
    expect(parseApiCommand("  set  pets  purpose  Find pets")).toEqual({
      kind: "set",
      name: "pets",
      key: "purpose",
      value: "Find pets",
    });
  });

  test("max_chars takes each end of its range", () => {
    for (const n of [MIN_MAX_CHARS, MAX_MAX_CHARS]) {
      expect(parseApiCommand(`set pets max_chars ${n}`)).toEqual({
        kind: "set",
        name: "pets",
        key: "max_chars",
        value: n,
      });
    }
  });

  test("only's sign comes first", () => {
    expect(refused("set pets only x+pet")).toBe(":api set pets only takes +<entry> or -<entry>");
  });
});

describe("the edges of a tab's description, a token and its expiry", () => {
  test("a tab's content type is read without the spaces around it", () => {
    expect(
      tabAddSpec({
        contentType: "application/json ; charset=utf-8",
        address: "https://a.example/o",
      }),
    ).toEqual({ spec: "https://a.example/o" });
  });

  test("a token's refusal says why, never what was typed", () => {
    expect(checkToken("x".repeat(4097))).toEqual({
      error: "the token is longer than 4096 characters",
    });
    expect(checkToken("a b")).toEqual({
      error: "a token is printable ASCII without spaces; this one has other characters",
    });
  });

  test("a pair's refusal says why, then how to type it", () => {
    const how = "type the user name and the password as user name:password";
    expect(checkBasic("   ")).toEqual({ error: how });
    expect(checkBasic("user name:secret12")).toEqual({
      error: `it is printable ASCII without spaces; this one has other characters: ${how}`,
    });
  });

  test("a year below 100 is no calendar date", () => {
    expect(dayBefore("0050-01-01")).toBe("0050-01-01");
    expect(dayBefore("2027-02-30")).toBe("2027-02-30");
    expect(dayBefore("2027-03-01")).toBe("2027-02-28");
  });

  test("without a today to compare with, any calendar date is taken", () => {
    expect(checkExpiry("1969-12-31", "not a day")).toEqual({ expires: "1969-12-31" });
  });

  test("a date that is not one has no stage", () => {
    expect(expiryStage("2027-02-30", "2027-01-01")).toEqual({ stage: "none", days: 0 });
    expect(expiryStage("2027-01-01", "someday")).toEqual({ stage: "none", days: 0 });
  });

  test("a tab's address that is only a fragment keeps nothing of it", () => {
    expect(tabAddSpec({ contentType: "application/json", address: "#top" })).toEqual({ spec: "" });
  });

  test("a far expiry's notice names its date", () => {
    expect(expiryNotice("pets", "2027-06-01", "2027-01-01")).toBe(
      "pets: token expires 2027-06-01, run :api token pets",
    );
  });
});

describe("the edges of where a description is read from", () => {
  test("a folder given with a slash at its end gets no second one", () => {
    expect(
      specLocation(
        { spec: "pets.json", specIsUrl: false },
        { folder: "/home/u/apis/", home: "/h" },
      ),
    ).toEqual({ kind: "file", path: "/home/u/apis/pets.json" });
  });

  test("an address that does not parse, or is not https, is refused", () => {
    for (const spec of ["https://", "http://pets.example/openapi.json"]) {
      expect(specLocation({ spec, specIsUrl: true }, WHERE), spec).toEqual({
        kind: "error",
        message: "spec is not an https:// address",
      });
    }
  });

  test("a local host's refusal names it", () => {
    expect(specLocation({ spec: "https://localhost/o.json", specIsUrl: true }, WHERE)).toEqual({
      kind: "error",
      message:
        "spec's host is a local address or name (localhost): Vimma does not download from the " +
        "local network",
    });
  });
});

describe("the edges of a cached index", () => {
  const index = indexDescription(PETSTORE);
  const key = cacheKeySource({ kind: "url", url: "https://example.com/openapi.json" });
  type Json = Record<string, unknown>;
  const base = () => JSON.parse(cacheEntryText({ key, etag: null, checked: 1, index }));
  /** The entry with its index changed by `change`, read back. */
  const read = (change: (index: Json) => void) => {
    const entry = base();
    change(entry.index);
    return readCacheEntry(JSON.stringify(entry), key);
  };
  const withParams = index.operations.find((o) => o.params.length > 0);
  if (!withParams) throw new Error("no operation with parameters in the fixture");
  const param = withParams.params[0];
  /** The entry with one operation, `withParams` changed by `over`, read back. */
  const op = (over: Json) =>
    read((i) => {
      i.operations = [{ ...withParams, ...over }];
    });
  const template = { url: "https://{region}.pets.example", variables: { region: ["eu", "us"] } };
  const body = { media: "json", contentType: "application/json", required: false, fields: [] };
  const variant = { label: "cat", type: "object", fields: [], moreFields: 0 };

  test("the fixture has the shapes these checks need", () => {
    expect(param).toBeDefined();
    expect(op({})).not.toBe(null);
  });

  test("each field of an operation is checked for its type", () => {
    for (const over of [
      { id: 1 },
      { declared: "yes" },
      { method: 1 },
      { path: 1 },
      { summary: null },
      { signature: 1 },
      { tags: [1] },
      { tags: ["pet", 1] },
      { fixedQuery: [{ name: 5, value: "true" }] },
      { params: [null] },
      { params: [{ ...param, name: 1 }] },
      { params: [{ ...param, in: "header" }] },
      { params: [{ ...param, required: "yes" }] },
      { params: [{ ...param, type: 1 }] },
      { servers: [template, { url: 5, variables: {} }] },
      { fixedQuery: [{ name: "beta", value: "true" }, null] },
    ]) {
      expect(op(over), JSON.stringify(over)).toBe(null);
    }
    expect(read((i) => (i.operations = [null]))).toBe(null);
    expect(read((i) => (i.operations = [[withParams]]))).toBe(null);
  });

  test("each value an operation may take is taken", () => {
    for (const over of [
      { params: [{ ...param, in: "path" }] },
      { params: [{ ...param, in: "query" }] },
      { servers: [template] },
      { servers: [{ url: "https://pets.example", variables: { a: null } }] },
      { body: { ...body, media: "form", moreFields: 0 } },
      { body: { ...body, moreFields: 0, variants: [variant], moreVariants: 0 } },
    ]) {
      expect(op(over), JSON.stringify(over)).not.toBe(null);
    }
  });

  test("a body's alternatives come with their count, and each is checked", () => {
    for (const b of [
      { ...body, moreFields: 0, moreVariants: 0 },
      { ...body, moreFields: 0, variants: [variant] },
      { ...body, moreFields: 0, variants: [variant, { ...variant, label: 1 }], moreVariants: 0 },
    ]) {
      expect(op({ body: b }), JSON.stringify(b)).toBe(null);
    }
  });

  test("a server template is held to the converter's bounds, each end included", () => {
    const url = (n: number) => `https://${"x".repeat(n - 16)}.example`;
    expect(url(300)).toHaveLength(300);
    const eight = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`v${i}`, null]));
    const twenty = Array.from({ length: 20 }, (_, i) => `v${i}`);
    for (const t of [
      { url: url(300), variables: {} },
      { url: "https://{a}.example", variables: eight },
      { url: "https://{a}.example", variables: { a: twenty } },
    ]) {
      expect(
        read((i) => (i.templates = [t])),
        t.url.slice(0, 20),
      ).not.toBe(null);
    }
    for (const t of [
      null,
      { url: ["https://pets.example"], variables: {} },
      { url: "https://{a}.example", variables: { a: null, b: 5 } },
    ]) {
      expect(
        read((i) => (i.templates = [t])),
        JSON.stringify(t),
      ).toBe(null);
    }
  });

  test("a template's variables that are no object, even an empty text or 0, are refused", () => {
    const t = (variables: unknown) => ({ url: "https://pets.example", variables });
    expect(read((i) => (i.templates = [t({})]))).not.toBe(null);
    for (const variables of ["", 0, false]) {
      expect(
        read((i) => (i.templates = [t(variables)])),
        JSON.stringify(variables),
      ).toBe(null);
    }
  });

  test("a cache file that is not a text is none, even one that reads as the entry's text", () => {
    const text = JSON.stringify(base());
    expect(readCacheEntry(text, key)).not.toBe(null);
    expect(readCacheEntry([text] as unknown as string, key)).toBe(null);
  });

  test("the index's own fields are checked for their types", () => {
    for (const [k, v] of [
      ["openapi", 3],
      ["title", null],
      ["dropped", "0"],
      ["truncated", 0],
    ] as const) {
      expect(
        read((i) => (i[k] = v)),
        k,
      ).toBe(null);
    }
    expect(
      read(
        (i) =>
          (i.schemes = [
            { kind: "bearer", name: "" },
            { kind: "x", name: "" },
          ]),
      ),
    ).toBe(null);
    expect(read((i) => (i.schemes = [{ kind: "bearer", name: 5 }]))).toBe(null);
    const sixteen = Array.from({ length: 16 }, () => ({ kind: "bearer", name: "" }));
    expect(read((i) => (i.schemes = sixteen))).not.toBe(null);
  });

  test("a cache file is read up to its bound, the bound included", () => {
    const text = cacheEntryText({ key, etag: null, checked: 1, index });
    const bound = 8 * 1024 * 1024 + 64 * 1024;
    expect(readCacheEntry(text.padEnd(bound, " "), key)).not.toBe(null);
    expect(readCacheEntry(text.padEnd(bound + 1, " "), key)).toBe(null);
  });

  test("an entry checked at this moment, or a moment ago, is fresh", () => {
    expect(isStale(5, 5)).toBe(false);
    expect(isStale(REVALIDATE_MS, REVALIDATE_MS + 1)).toBe(false);
  });
});

describe("the edges of the operations seen", () => {
  test("as many operations as known, but another one among them, is a change", () => {
    const record = { scope: "s", seen: ["a", "b"], known: ["a", "b"] };
    expect(operationsSeen(record, "s", ["a", "c"]).changed).toBe(true);
  });

  test("a file that is not a record of services, or a damaged record, is none", () => {
    expect(readOperationsSeen("null").size).toBe(0);
    const all = readOperationsSeen(
      JSON.stringify({
        services: {
          pets: null,
          shop: { scope: "s", seen: ["a", 1], known: ["a"] },
          ok: { scope: "s", seen: ["a"], known: ["a"] },
        },
      }),
    );
    expect([...all.keys()]).toEqual(["ok"]);
  });

  test("a file whose services are null is none", () => {
    expect(readOperationsSeen(JSON.stringify({ services: null })).size).toBe(0);
  });

  test("the file lists the services in name order", () => {
    const r = { scope: "s", seen: [], known: [] };
    const text = operationsSeenText(
      new Map([
        ["shop", r],
        ["pets", r],
      ]),
    );
    expect(Object.keys(JSON.parse(text).services)).toEqual(["pets", "shop"]);
  });

  test("a recording's name keeps only a-z, 0-9 and -, without the dashes at its end", () => {
    expect(recordName("k_ruoka.fi")).toBe("kruoka");
    expect(recordName("ab--.fi")).toBe("ab");
  });
});
