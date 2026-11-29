// An agent's proposal of a service (docs/specs/agent-apis.md, behaviours 22 to 25, decision 21):
// three values checked to a fixed shape before anything is asked, the question's values, the
// check that the description names base's origin, and the five lines appended to apis.toml,
// which read back as the same read-only, proposed service and change no other entry.
import { describe, expect, test } from "vitest";
import {
  ApiProposeError,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  appendProposal,
  checkProposal,
  namesBase,
  proposalEntry,
  proposeWhat,
} from "../src/api/api-propose.mjs";
import { parseApisFile } from "../src/config/apis-file.mjs";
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

const EXISTING = [
  "# my services",
  "[api.github]",
  'spec = "https://raw.githubusercontent.com/github/rest-api-description/main/x.json"',
  'base = "https://api.github.com"',
  'auth = "token"',
  "",
].join("\n");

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
      "apis.toml already has a service named petstore: propose another name, or use that one " +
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
  test("shows the name, base whole and spec whole, and says the entry is kept", () => {
    const w = proposeWhat(checkProposal(PET, { taken: [] }));
    expect(w).toEqual({
      proposal: true,
      name: "petstore",
      spec: PET.spec,
      base: PET.base,
      host: "petstore3.swagger.io",
      detail: `petstore → ${PET.base} · description ${PET.spec}`,
    });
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

describe("the entry (behaviour 24)", () => {
  const p = checkProposal(PET, { taken: [] });

  test("is five lines: the table, spec, base, write = false and proposed = true", () => {
    expect(proposalEntry(p)).toBe(
      [
        "[api.petstore]",
        `spec = "${PET.spec}"`,
        `base = "${PET.base}"`,
        "write = false",
        "proposed = true",
        "",
      ].join("\n"),
    );
  });

  test("the entry a proposal writes reads back as the same read-only, proposed service", () => {
    for (const before of [null, "", EXISTING, EXISTING.trimEnd(), "# only a comment"]) {
      const r = appendProposal(before, p);
      if ("error" in r) throw new Error(r.error);
      // The file's text before is kept byte for byte: the entry is appended.
      expect(r.text.startsWith(before ?? "")).toBe(true);
      expect(r.text.endsWith(proposalEntry(p))).toBe(true);
      const read = parseApisFile(r.text);
      expect(read.errors).toEqual([]);
      const added = read.services?.find((s) => s.name === "petstore");
      expect(added).toEqual({
        name: "petstore",
        line: expect.any(Number),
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
      });
      const others = (text: string | null) =>
        (parseApisFile(text ?? "").services ?? [])
          .filter((s) => s.name !== "petstore")
          .map((s) => ({ ...s, line: 0 }));
      expect(others(r.text)).toEqual(others(before));
    }
  });

  test("a file with an error, a taken name or a full file is not written", () => {
    // Fixed words: the refusal reaches the agent, and never quotes the user's file.
    expect(appendProposal('[api.x\nsecret = "hunter2"\n', p)).toEqual({
      error: "apis.toml has an error at line 1; nothing was written",
    });
    expect(
      appendProposal('[api.petstore]\nspec = "a.json"\nbase = "https://a.example"\n', p),
    ).toEqual({ error: "apis.toml has a service named petstore now; nothing was written" });
    const full = Array.from(
      { length: 32 },
      (_, i) => `[api.s${i}]\nspec = "s.json"\nbase = "https://s${i}.example"\n`,
    ).join("\n");
    expect(appendProposal(full, p)).toEqual({
      error: "apis.toml would not read with the entry; nothing was written",
    });
  });

  test("an entry that would read as something else is not written", () => {
    // A file whose last line opens a table the entry would land in cannot pass for the new
    // entry: here the text before ends in an unterminated array, which fails the parse.
    expect("error" in appendProposal("[api.a]\nonly = [\n", p)).toBe(true);
    // A proposal that was not checked is refused too: appendProposal checks it again.
    expect(
      "error" in appendProposal(null, { ...p, base: 'https://a.example"\nwrite = true\n#' }),
    ).toBe(true);
  });
});
