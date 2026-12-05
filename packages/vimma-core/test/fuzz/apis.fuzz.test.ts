// Fuzzing service files and the requests of agent APIs (docs/specs/agent-apis.md, behaviours 4 and 13):
// no file text may make the parser throw or accept a base that is not https or is local, and no
// arguments, however hostile, may build an address outside the service's base or a request the
// module did not refuse with its own error.
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { buildIndex } from "../../src/api/openapi-index.mjs";
import { ApiRequestError, buildRequest } from "../../src/api/api-request.mjs";
import { checkBase, isLocalHost, parseServiceFile } from "../../src/config/apis-file.mjs";
import {
  ApiProposeError,
  checkProposal,
  proposalFile,
  proposeWhat,
  scopeProblem,
} from "../../src/api/api-propose.mjs";
import { findResult, serviceRow } from "../../src/api/api-agent.mjs";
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

describe("service files", () => {
  test(
    "no service file text makes the parser throw",
    () =>
      fuzz(
        "no service file text makes the parser throw",
        fc.property(configText, (text) => {
          const r = within(2000, () => parseServiceFile("s.toml", text));
          expect((r.service === null) !== (r.errors.length === 0)).toBe(true);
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

  // Behaviour 35: a purpose and an only list, hostile ones included.
  const purpose = fc.oneof(
    fc.constant(undefined),
    nastyString,
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 130 }),
  );
  const onlyList = fc.oneof(
    fc.constant(undefined),
    fc.array(fc.oneof(nastyString, fc.webPath(), joined), { maxLength: 18 }),
  );

  test(
    "a proposal's file holds the name, spec and base as given, or nothing is written",
    () =>
      fuzz(
        "a proposal's file holds the name, spec and base as given, or nothing is written",
        fc.property(name, address, address, purpose, onlyList, (n, spec, base, why, only) => {
          let p;
          const err = throwsOnly(() => {
            p = within(500, () =>
              checkProposal({ name: n, spec, base, purpose: why, only }, { taken: [] }),
            );
          }, ApiProposeError);
          if (err || !p) return;
          const checked = p as ReturnType<typeof checkProposal>;
          expect([checked.name, checked.spec, checked.base]).toEqual([n, spec, base]);
          expect([checked.purpose, checked.only]).toEqual([why ?? null, only ?? []]);
          const r = within(2000, () => proposalFile(null, checked));
          if ("error" in r) return;
          // The new file reads back as the service given, read-only and proposed, in four lines
          // and one for each of purpose and only.
          const read = parseServiceFile(`${n}.toml`, r.text);
          expect(read.errors).toEqual([]);
          expect(read.service).toMatchObject({
            name: n,
            spec,
            base,
            auth: "none",
            tokenHeader: null,
            only: only ?? [],
            readOps: [],
            write: false,
            sites: [],
            proposed: true,
            purpose: why ?? null,
          });
          const lines = 4 + (why === undefined ? 0 : 1) + (only?.length ? 1 : 0);
          expect(r.text.trim().split("\n")).toHaveLength(lines);
        }),
        { weight: 5 },
      ),
    FUZZ_TIMEOUT,
  );

  // Behaviour 36: the purpose is shown to the user alone, never in what goes back to an agent:
  // the services list, a find's lines or signature, or a refusal of its scope.
  test(
    "purpose never reaches a tool result",
    () =>
      fuzz(
        "purpose never reaches a tool result",
        fc.property(
          fc.string({ unit: "grapheme", minLength: 1, maxLength: 100 }),
          fc.array(fc.constantFrom("pet", "store", "/a", "/nothing"), { maxLength: 4 }),
          (said, only) => {
            const why = `PURPOSE-MARK ${said}`;
            let p;
            const err = throwsOnly(() => {
              p = checkProposal(
                {
                  name: "fuzz",
                  spec: "https://api.example.com/o.json",
                  base: SERVICE.base,
                  purpose: why,
                  only,
                },
                { taken: [] },
              );
            }, ApiProposeError);
            if (err || !p) return;
            const checked = p as ReturnType<typeof checkProposal>;
            // The question shows it: the test would prove nothing if it were never in reach.
            expect(proposeWhat(checked).detail).toContain(JSON.stringify(why));
            const r = proposalFile(null, checked);
            if ("error" in r) return;
            const service = parseServiceFile("fuzz.toml", r.text).service;
            if (!service) return;
            const results: unknown[] = [
              serviceRow(service, 1),
              serviceRow(service, 1, false, { tried: true }),
              scopeProblem(INDEX, checked),
            ];
            for (const find of [{ query: "get" }, { operation: "get" }, { query: why }]) {
              try {
                results.push(findResult(service, INDEX, find));
              } catch (e) {
                results.push((e as Error).message);
              }
            }
            expect(JSON.stringify(results)).not.toContain("PURPOSE-MARK");
          },
        ),
        { weight: 2 },
      ),
    FUZZ_TIMEOUT,
  );
});
