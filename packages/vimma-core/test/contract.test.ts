// Contract fixtures (docs/architecture/testing.md): one valid and the invalid cases for each
// `schema` line that older config.toml files carry, and Omarchy colors.toml files. config.toml has
// no schema any more (#1379): the line is ignored, so every valid file here loads with every key.
import { describe, test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { parseConfig } from "../src/config/config.mjs";
import { parseOmarchyColors } from "../src/config/theme.mjs";
import { parseServiceFile } from "../src/config/apis-file.mjs";
import { buildIndex } from "../src/api/openapi-index.mjs";
import { ApiRequestError, buildRequest } from "../src/api/api-request.mjs";

const contract = new URL("../../../tests/contract/", import.meta.url);

describe.each(["v1", "v2"])("config fixtures %s", (folder) => {
  const dir = new URL(`config/${folder}/`, contract);
  const read = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const expected: Record<string, { line: number; path: string; suggestion: string | null }[]> =
    JSON.parse(read("expected-errors.json"));
  const files = readdirSync(dir);
  const valid = files.filter((f) => /^valid.*\.toml$/.test(f));
  const invalid = files.filter((f) => /^invalid-.*\.toml$/.test(f));

  test.each(valid)("%s parses without errors", (name) => {
    expect(parseConfig(read(name)).errors).toEqual([]);
  });

  test("there is at least one invalid fixture, and each has expected errors", () => {
    expect(valid).toContain("valid.toml");
    expect(invalid.length).toBeGreaterThan(0);
    expect(
      Object.keys(expected)
        .filter((k) => !k.startsWith("$"))
        .sort(),
    ).toEqual([...invalid].sort());
  });

  test.each(invalid)("%s gives exactly the expected errors", (name) => {
    const r = parseConfig(read(name));
    expect(r.config).toBeNull();
    expect(
      r.errors.map((e) => ({ line: e.line, path: e.path, suggestion: e.suggestion ?? null })),
    ).toEqual(expected[name]);
  });
});

describe("Omarchy colors.toml", () => {
  const read = (name: string) => readFileSync(new URL(`theme/${name}`, contract), "utf8");

  test.each(["sample.colors.toml", "light.colors.toml"])("%s is valid", (name) => {
    expect(parseOmarchyColors(read(name)).errors).toEqual([]);
  });

  test("invalid.colors.toml is rejected", () => {
    expect(parseOmarchyColors(read("invalid.colors.toml")).palette).toBeNull();
  });
});

// Service files (docs/specs/agent-apis.md, behaviours 2 to 4, 27 and 28) and the requests a
// service and an operation make (behaviour 13): what a file written today must keep meaning, and
// the exact address, content type and body the host will send. Recorded services
// (docs/specs/recorded-apis.md, behaviour 21) add two optional keys, `source` and `site`, that
// change nothing a published file means, so they sit in v1; the fixtures are read with recorded
// APIs on, and a recorded fixture is refused while they are off.
describe("service files v1", () => {
  const on = { recorded: true };
  const dir = new URL("apis/v1/", contract);
  const read = (name: string) => readFileSync(new URL(name, dir), "utf8");
  const expected: Record<string, { line: number | null; path: string }[]> = JSON.parse(
    read("expected-errors.json"),
  );
  const valid = readdirSync(new URL("services/", dir)).filter((f) => f.endsWith(".toml"));
  const invalid = readdirSync(new URL("invalid/", dir)).filter((f) => f.endsWith(".toml"));
  const services = valid.map((f) => parseServiceFile(f, read(`services/${f}`), on));

  test.each(valid)("services/%s parses without errors", (name) => {
    const r = parseServiceFile(name, read(`services/${name}`), on);
    expect(r.errors).toEqual([]);
    expect(r.service?.name).toBe(name.replace(/\.toml$/, ""));
  });

  test("a recorded fixture is refused while recorded APIs are off, a published one is not", () => {
    for (const name of valid) {
      const r = parseServiceFile(name, read(`services/${name}`));
      const recorded = services.find((s) => s.service?.name === name.replace(/\.toml$/, ""))
        ?.service?.source;
      expect(
        r.errors.map((e) => e.message),
        name,
      ).toEqual(recorded === "recorded" ? ["recorded APIs are off"] : []);
    }
    expect(valid).toContain("shop.toml");
  });

  test("each invalid fixture has its expected errors", () => {
    expect(valid).toContain("github.toml");
    expect(
      Object.keys(expected)
        .filter((k) => !k.startsWith("$"))
        .sort(),
    ).toEqual([...invalid].sort());
  });

  test.each(invalid)("invalid/%s gives exactly the expected errors", (name) => {
    const r = parseServiceFile(name, read(`invalid/${name}`), on);
    expect(r.service).toBeNull();
    expect(r.errors.map((e) => ({ line: e.line ?? null, path: e.path }))).toEqual(expected[name]);
  });

  test("requests.json: each call builds exactly its request, or is refused", () => {
    const fixture = JSON.parse(read("requests.json"));
    const index = buildIndex(fixture.description);
    expect(fixture.cases.length).toBeGreaterThan(0);
    for (const c of fixture.cases) {
      const service = services.find((s) => s.service?.name === c.service)?.service;
      if (!service) throw new Error(`no service ${c.service} in services/`);
      let got: unknown;
      try {
        got = { ...buildRequest(service, index, c.operation, { args: c.args, body: c.body }) };
      } catch (e) {
        if (!(e instanceof ApiRequestError)) throw e;
        got = { error: e.message };
      }
      expect(got, c.name).toEqual(c.expect);
    }
  });
});
