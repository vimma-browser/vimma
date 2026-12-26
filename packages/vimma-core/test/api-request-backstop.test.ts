// The last check of buildRequest's address (docs/specs/agent-apis.md behaviour 11): the address is
// parsed again and must serialise to the same string, under the service's origin and base path.
// pathTemplate refuses every path that could fail it, so here it is loosened to let such a path
// through, and each part of the check is shown to refuse on its own.
import { describe, expect, test, vi } from "vitest";
import { buildIndex } from "../src/api/openapi-index.ts";
import { ApiRequestError, buildRequest } from "../src/api/api-request.ts";

vi.mock("../src/api/openapi-index.ts", async (load) => {
  const real = await load<typeof import("../src/api/openapi-index.ts")>();
  return { ...real, pathTemplate: (path: string) => real.pathTemplate(path) ?? [] };
});

const INDEX = buildIndex({
  openapi: "3.0.3",
  info: { title: "Test" },
  paths: { "/x": { get: { operationId: "x" } } },
});

/** The request for `path`, as if the index held it, under `base`. */
const at = (path: string, base: string) => {
  const op = INDEX.operations[0]!;
  const index = { ...INDEX, operations: [{ ...op, path }] };
  return buildRequest({ name: "test", base, only: [], readOps: [], write: true }, index, "x");
};

describe("an address that would leave the base is refused", () => {
  test.each([
    ["one that does not parse", ":99999/x", "https://api.example.com"],
    ["one that serialises otherwise", "/a/../x", "https://api.example.com"],
    ["one at another origin", ".evil.example/x", "https://api.example.com"],
    ["one outside the base path", "x", "https://api.example.com/v3"],
  ])("%s", (_, path, base) => {
    expect(() => at(path, base)).toThrow(
      new ApiRequestError("the address of x would leave the service's base; nothing was sent"),
    );
  });

  test("the same paths under the base are built", () => {
    expect(at("/a/b", "https://api.example.com").url).toBe("https://api.example.com/a/b");
    expect(at("/x", "https://api.example.com/v3").url).toBe("https://api.example.com/v3/x");
  });
});
