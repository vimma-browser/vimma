// More edges of the API tools' pure part (docs/specs/agent-apis.md behaviours 10, 12 and 14, and
// docs/specs/recorded-apis.md behaviours 15, 27 and 29): what a find without words matches, how
// a seen description's find carries read_ops and marks stale ids, how a read's form body names a
// bracketed field, and which errors a call's reply turns into tool errors.
// api-agent-edges.test.ts holds the other edges, api-agent.test.ts the behaviours themselves.
import { describe, expect, test } from "vitest";
import {
  ApiAgentError,
  callResult,
  callSave,
  callWhat,
  findResult,
  recordedFindResult,
} from "../src/api/api-agent.ts";
import { TOKEN_MARK } from "../src/api/api-reply.ts";
import { buildIndex } from "../src/api/openapi-index.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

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

/**
 * A description whose summaries hold "was" and "here", words of Stryker's text for a string it
 * fills, so that a find without words that searched for some default text would match them.
 */
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Pets", version: "1" },
  paths: {
    "/pet/search": {
      post: {
        operationId: "searchPets",
        summary: "Search the pets that are here",
        requestBody: { content: { "application/json": { schema: { type: "object" } } } },
      },
    },
    "/pet/{petId}": {
      get: {
        operationId: "getPetById",
        summary: "Find a pet that was here",
        parameters: [{ name: "petId", in: "path", required: true, schema: { type: "integer" } }],
      },
    },
  },
};
/**
 * The search's id is one a scope's default list would hold if it held any (Stryker's text for a
 * list it fills), so that a default that is not empty shows on it. An OpenAPI description cannot
 * give it (buildIndex makes such an id from the method and path), so it is set on the index.
 */
const SEARCH = "Stryker was here";
const built = buildIndex(DESCRIPTION);
const index = {
  ...built,
  operations: built.operations.map((op) => (op.id === "searchPets" ? { ...op, id: SEARCH } : op)),
};

describe("a find without words matches nothing (behaviour 10)", () => {
  test("a service's find, whatever words its operations hold", () => {
    const pets = { name: "pets", only: [], readOps: [] };
    expect(agentError(() => findResult(pets, index, {}))).toBe(
      "no operation of pets matches those words: try other words, or use the service's pages",
    );
  });

  test("a seen description's find, whatever words its operations hold", () => {
    expect(agentError(() => recordedFindResult("pets", index, {}, { only: null }))).toBe(
      "no operation of pets matches those words: try other words, or use the site's pages",
    );
  });
});

describe("a seen description's find (recorded-apis behaviours 15 and 29)", () => {
  const find = (
    what: { query?: string; operation?: string },
    scope: Parameters<typeof recordedFindResult>[3],
  ) =>
    recordedFindResult("pets", index, what, scope) as { operations?: string; signature?: string };

  test("read_ops makes a POST a read, in its signature and in a list", () => {
    const scope = { only: null, readOps: [SEARCH] };
    expect(find({ operation: SEARCH }, scope).signature).toContain(
      `${SEARCH}  POST /pet/search  read`,
    );
    expect(find({ query: "search" }, scope).operations).toContain(
      `${SEARCH}  POST /pet/search  Search the pets that are here  read`,
    );
  });

  test("without read_ops, a POST is a write, whatever its id", () => {
    const scope = { only: null };
    expect(find({ operation: SEARCH }, scope).signature).toContain(
      `${SEARCH}  POST /pet/search  write`,
    );
    expect(find({ query: "search" }, scope).operations).toContain(
      `${SEARCH}  POST /pet/search  Search the pets that are here  write`,
    );
  });

  test("without stale ids, no operation is marked stale, whatever its id", () => {
    const scope = { only: null };
    expect(find({ operation: SEARCH }, scope).signature).not.toContain("stale");
    expect(find({ query: "search" }, scope).operations).not.toContain("stale");
    const marked = find({ query: "search" }, { only: null, stale: [SEARCH] }).operations;
    expect(marked).toContain(
      `${SEARCH}  POST /pet/search  Search the pets that are here  write  body: application/json` +
        "  stale: use the site's pages until the user records pets again",
    );
  });
});

describe("a read's form body on its question (bodyFields)", () => {
  const FORM = "application/x-www-form-urlencoded";
  const body = (b: string) => {
    const req = {
      service: "pets",
      method: "POST",
      url: "https://pets.example/api/pet/search",
      read: true,
      body: b,
      contentType: FORM,
    } as never;
    return (callWhat(req) as { body: string }).body;
  };

  test("a bracket cuts a name only when the rest of the name is on its line", () => {
    // `a[b` followed by a line break and `c` is a name of its own, not a second `a` with a line
    // break: the two names are counted as two.
    expect(body("a%5Bb%0Ac=1&a%0Ac=2")).toBe("2 fields (19 characters)");
  });
});

describe("which errors of a reply become tool errors (behaviours 12 and 14)", () => {
  const read = {
    service: "pets",
    method: "GET",
    url: "https://pets.example/api/pet/1",
    read: true,
    body: null,
    contentType: null,
  } as never;
  const reply = (text: string) => ({
    kind: "reply",
    status: 200,
    contentType: "application/json",
    bytes: bytes(text),
    retryAfter: "",
    link: "",
  });

  // A secret that is neither a string nor a cased pair is a fault of the caller, not of the
  // reply: it stays the error it is, so that it is not told to the agent as the service's.
  const BAD_TOKEN = [null] as never;

  test("a call's shaping fault is thrown as it is", () => {
    expect(() => callResult(read, reply('{"id":1}'), { token: BAD_TOKEN })).toThrow(TypeError);
  });

  test("a save's shaping fault is thrown as it is", () => {
    const shape = { saveAs: "pets.json", token: BAD_TOKEN };
    expect(() => callSave(read, reply('[{"id":1}]'), shape)).toThrow(TypeError);
  });

  test("leaving out a derived value without a token scrubs that value alone", () => {
    // The note is Stryker's text for a list it fills: a default secret list that held it would
    // scrub it.
    const text = JSON.stringify({ csrf: "c5rf-0d1e2f3a4b5c", note: "Stryker was here" });
    const r = callResult(read, reply(text), { omit: ["csrf"] });
    expect(r.body).toContain('"note":"Stryker was here"');
    expect(r.body).not.toContain("c5rf-0d1e2f3a4b5c");
    expect(r.body).not.toContain(TOKEN_MARK.repeat(2));
  });
});
