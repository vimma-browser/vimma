// docs/specs/agent-apis.md decision 11: the API tools are offered only when the caller says so.
import { describe, expect, test } from "vitest";
import { agentTools } from "../src/agent/agent-tools.ts";

describe("agentTools' defaults", () => {
  test("without apis, no API tool is offered", () => {
    const names = agentTools({ vision: true }).map((t) => t.name);
    for (const name of ["vimma_api_find", "vimma_api_call", "vimma_api_propose"])
      expect(names).not.toContain(name);
    expect(names).toContain("vimma_save");
  });
});
