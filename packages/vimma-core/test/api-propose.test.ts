// An agent's proposal of a service (docs/specs/agent-apis.md, behaviours 22 to 25, decision 21):
// three values checked to a fixed shape before anything is asked, the question's values, the
// check that the description names base's origin, and the new file `apis/<name>.toml` of four
// lines, which reads back as the same read-only, proposed service and never replaces a file.
import { describe, expect, test } from "vitest";
import {
  ApiProposeError,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  checkProposal,
  namesBase,
  proposalFile,
  proposalFileText,
  proposeWhat,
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
