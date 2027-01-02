// docs/specs/agent-task-sites.md: the edges of a host written in `[agent] sites` (a character the
// address parser refuses, a full-width dot inside an international name).
import { describe, expect, test } from "vitest";
import { configSiteHost } from "../src/agent/task-sites.ts";

describe("configSiteHost", () => {
  test("a character the address parser refuses is not a host name", () => {
    for (const entry of ["a<b", "a^b", "a|b"]) {
      expect(configSiteHost(entry)).toEqual({ problem: "it is not a host name" });
    }
  });

  test("a full-width dot inside an international name gives a site other than the one written", () => {
    // The parser reads 。 as a dot, so the one label written comes out as two.
    expect(configSiteHost("bücher。example")).toEqual({
      problem: "it is not a host name as written; write it as the browser shows it",
    });
    expect(configSiteHost("bücher.example")).toEqual({ host: "xn--bcher-kva.example" });
  });
});
