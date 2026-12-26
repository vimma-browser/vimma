// The last check of a recorded call's address (docs/specs/recorded-apis.md behaviour 23; security
// RA9): whatever buildRequest gives back, the request goes only to an https address with no user
// name, password or port, on the operation's recorded host. buildRequest is wrapped here so that
// its address can be changed after it was built, which no input can do.
import { readFileSync } from "node:fs";
import { describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../src/api/api-request.ts";
import type { RecordedDescription } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { buildRecordedRequest } from "../src/api/recorded-request.ts";

const address = vi.hoisted(() => ({ rewrite: (url: string) => url }));

vi.mock("../src/api/api-request.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/api/api-request.ts")>();
  return {
    ...real,
    buildRequest: (...a: Parameters<typeof real.buildRequest>) => {
      const request = real.buildRequest(...a);
      return { ...request, url: address.rewrite(request.url) };
    },
  };
});

const SHOP: RecordedDescription = JSON.parse(
  readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
);
const INDEX = recordedIndex(SHOP);
const ID = "get-api-products-p1";

const build = () =>
  buildRecordedRequest({ name: "shop", site: "shop.example", only: [ID], write: true }, INDEX, ID, {
    args: { p1: 1 },
  });

describe("the address buildRequest gives back", () => {
  test("as built, it is sent", () => {
    address.rewrite = (url) => url;
    expect(build().url).toBe("https://shop.example/api/products/1");
  });

  test.each([
    "not an address",
    "http://shop.example/api/products/1",
    "https://user@shop.example/api/products/1",
    "https://:secret@shop.example/api/products/1",
    "https://shop.example:8443/api/products/1",
    "https://api.shop.example/api/products/1",
    "https://evil.example/api/products/1",
  ])("%s is refused", (url) => {
    address.rewrite = () => url;
    try {
      build();
      expect.unreachable("the request was built");
    } catch (e) {
      expect(e).toBeInstanceOf(ApiRequestError);
      expect((e as Error).message).toBe(
        `the address of ${ID} would leave shop.example's own hosts; nothing was sent`,
      );
    }
  });
});
