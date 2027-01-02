// The edges of what a recording did not cover (docs/specs/recorded-apis.md behaviour 69): a host
// name is text, and one that fits the line is shown whole.
import { describe, expect, test } from "vitest";
import { HOST_COLUMNS, isHostName, notCoveredText } from "../src/api/recorded-uncovered.ts";

describe("host names", () => {
  test("a list that holds a host name is not one, though it reads as the name", () => {
    expect(isHostName(["shop.example"])).toBe(false);
  });

  test("a host name of exactly HOST_COLUMNS characters is shown whole", () => {
    const host = `${"a".repeat(HOST_COLUMNS - ".example".length)}.example`;
    expect(host.length).toBe(HOST_COLUMNS);
    expect(notCoveredText({ pageData: 0, hosts: { [host]: 2 }, elsewhere: 0 })).toBe(
      `2 requests went to ${host}, which a recording does not cover`,
    );
  });
});
