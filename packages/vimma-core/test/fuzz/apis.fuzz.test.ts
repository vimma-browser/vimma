// Fuzzing apis.toml and the requests of agent APIs (docs/specs/agent-apis.md, behaviours 4 and 13):
// no file text may make the parser throw or accept a base that is not https or is local, and no
// arguments, however hostile, may build an address outside the service's base or a request the
// module did not refuse with its own error.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { buildIndex } from "../../src/api/openapi-index.mjs";
import { ApiRequestError, buildRequest } from "../../src/api/api-request.mjs";
import { checkBase, isLocalHost, parseApisFile } from "../../src/config/apis-file.mjs";
import { ApiProposeError, appendProposal, checkProposal } from "../../src/api/api-propose.mjs";
import { FUZZ_TIMEOUT, PROTO_NAMES, fuzz, nastyString, throwsOnly, within } from "./harness.ts";
import { configText } from "./toml-arb.ts";

/** Pieces an address is made of, hostile ones included. */
const piece = fc.oneof(
  { weight: 3, arbitrary: nastyString },
  {
    weight: 3,
    arbitrary: fc.constantFrom(
      "..",
      ".",
      "/",
      "//",
      "\\",
      "@",
      ":",
      "?",
      "#",
      "%",
      "%2e",
      "%2f",
      "%5c",
      "%00",
      ";",
      "..;",
      "\r\n",
      "\t",
      " ",
      "‥",
      "．",
      "／",
      "。",
      "а",
      "​",
      "evil.example",
      "localhost",
      "127.0.0.1",
      "[::1]",
      "0x7f.1",
      "https:",
      "https://",
      "api.example.com",
    ),
  },
);
const joined = fc.array(piece, { maxLength: 8 }).map((parts) => parts.join(""));

const p = (name: string, where: "path" | "query") => ({
  name,
  in: where,
  required: where === "path",
  schema: { type: "string" },
});
const INDEX = buildIndex({
  openapi: "3.1.0",
  info: { title: "Fuzz" },
  paths: {
    "/a/{x}/b/{y}": {
      get: { operationId: "get", parameters: [p("x", "path"), p("y", "path"), p("q", "query")] },
      post: {
        operationId: "post",
        parameters: [p("x", "path"), p("y", "path")],
        requestBody: {
          content: { "application/x-www-form-urlencoded": { schema: { type: "object" } } },
        },
      },
    },
  },
});
const SERVICE = {
  name: "fuzz",
  base: "https://api.example.com/v1",
  only: [],
  readOps: [],
  write: true,
};

const argValue = fc.oneof(
  { weight: 4, arbitrary: joined },
  { weight: 1, arbitrary: fc.oneof(fc.integer(), fc.double(), fc.boolean(), fc.constant(null)) },
  { weight: 1, arbitrary: fc.array(joined, { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.string({ minLength: 3000, maxLength: 9000 }) },
);
const argName = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom("x", "y", "q") },
  { weight: 1, arbitrary: nastyString },
  { weight: 1, arbitrary: fc.constantFrom(...PROTO_NAMES) },
);
const args = fc.dictionary(argName, argValue, { maxKeys: 5 });
const body = fc.oneof(
  fc.constant(undefined),
  fc.jsonValue({ maxDepth: 7 }),
  fc.dictionary(nastyString, fc.jsonValue({ maxDepth: 3 }), { maxKeys: 5 }),
);

describe("apis.toml", () => {
  test(
    "no apis.toml text makes the parser throw",
    () =>
      fuzz(
        "no apis.toml text makes the parser throw",
        fc.property(configText, (text) => {
          const r = within(2000, () => parseApisFile(text));
          expect((r.services === null) !== (r.errors.length === 0)).toBe(true);
        }),
        { weight: 5 },
      ),
    FUZZ_TIMEOUT,
  );

  test(
    "a base it accepts is https, not local, and holds nothing but origin and path",
    () =>
      fuzz(
        "a base it accepts is https, not local, and holds nothing but origin and path",
        fc.property(
          fc.oneof(
            joined.map((s) => `https://${s}`),
            fc.tuple(joined, joined).map(([h, s]) => `https://${h}.example${s}`),
            fc.tuple(fc.webUrl(), joined).map(([u, s]) => u + s),
            joined,
          ),
          (raw) => {
            const r = within(500, () => checkBase(raw));
            if (!r.ok) return;
            const url = new URL(r.base);
            expect(url.protocol).toBe("https:");
            expect(url.username + url.password + url.search + url.hash).toBe("");
            expect(isLocalHost(url.hostname)).toBe(false);
            expect(url.origin).toBe(r.origin);
            expect(`${url.origin}${url.pathname.replace(/\/$/, "")}`).toBe(r.base);
            expect(checkBase(r.base)).toEqual(r);
          },
        ),
        { weight: 5 },
      ),
    FUZZ_TIMEOUT,
  );
});

describe("api-request", () => {
  test(
    "no arguments produce an address outside base",
    () =>
      fuzz(
        "no arguments produce an address outside base",
        fc.property(fc.constantFrom("get", "post"), args, body, (op, a, b) => {
          let r;
          const err = throwsOnly(() => {
            r = within(1000, () => buildRequest(SERVICE, INDEX, op, { args: a, body: b }));
          }, ApiRequestError);
          if (err || !r) return;
          const req = r as ReturnType<typeof buildRequest>;
          const url = new URL(req.url);
          expect(url.href).toBe(req.url);
          expect(url.origin).toBe("https://api.example.com");
          const parts = url.pathname.split("/");
          expect(parts.slice(0, 3)).toEqual(["", "v1", "a"]);
          expect(parts[4]).toBe("b");
          expect(parts).toHaveLength(6);
          for (const segment of [parts[3] ?? "", parts[5] ?? ""]) {
            expect(segment).not.toBe("");
            // Decoded once, as a server that decodes %2F before routing does, no piece between
            // slashes or backslashes is a step out of base.
            const pieces = decodeURIComponent(segment).normalize("NFKC").split(/[/\\]/);
            expect(pieces.some((x) => /^\.[.\s]*$/.test(x.split(";")[0] ?? ""))).toBe(false);
          }
          expect(url.search === "" || url.search.startsWith("?q=")).toBe(true);
          expect(req.url).not.toMatch(/[\s\\]/);
          expect(req.method).toBe(op === "get" ? "GET" : "POST");
          expect(req.contentType).toBe(
            req.body === null ? null : "application/x-www-form-urlencoded",
          );
          expect(req.body ?? "").not.toMatch(/[\r\n]/);
        }),
        { weight: 10 },
      ),
    FUZZ_TIMEOUT,
  );
});

describe("a proposal (agent-apis behaviour 24)", () => {
  const address = fc.oneof(
    joined.map((s) => `https://${s}`),
    fc.tuple(joined, joined).map(([h, s]) => `https://${h}.example${s}`),
    fc.tuple(fc.webUrl(), joined).map(([u, s]) => u + s),
    fc.webPath().map((path) => `https://api.example.com${path}`),
    joined,
  );
  const name = fc.oneof(
    fc.stringMatching(/^[a-z][a-z0-9-]{0,31}$/),
    nastyString,
    fc.constantFrom(...PROTO_NAMES),
  );
  const before = fc.oneof(fc.constant(null), configText);

  test(
    "a proposal's entry holds the name, spec and base as given, or nothing is written",
    () =>
      fuzz(
        "a proposal's entry holds the name, spec and base as given, or nothing is written",
        fc.property(name, address, address, before, (n, spec, base, text) => {
          let p;
          const err = throwsOnly(() => {
            p = within(500, () => checkProposal({ name: n, spec, base }, { taken: [] }));
          }, ApiProposeError);
          if (err || !p) return;
          const checked = p as ReturnType<typeof checkProposal>;
          expect([checked.name, checked.spec, checked.base]).toEqual([n, spec, base]);
          const r = within(2000, () => appendProposal(text, checked));
          if ("error" in r) return;
          // The text before is kept and the entry appended; the file reads back with the entry
          // as given, read-only and proposed, and every other entry as it was.
          expect(r.text.startsWith(text ?? "")).toBe(true);
          const read = parseApisFile(r.text);
          const added = read.services?.filter((s) => s.name === n) ?? [];
          expect(added).toHaveLength(1);
          const [s] = added;
          expect(s).toMatchObject({
            spec,
            base,
            auth: "none",
            tokenHeader: null,
            only: [],
            readOps: [],
            write: false,
            sites: [],
            proposed: true,
          });
          const lines = r.text
            .slice((text ?? "").length)
            .trim()
            .split("\n");
          expect(lines).toHaveLength(5);
        }),
        { weight: 5 },
      ),
    FUZZ_TIMEOUT,
  );
});
