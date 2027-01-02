// docs/specs/whats-new.md, behaviour 9: the count of releases the build does not carry when the
// seen version is the oldest bundled one.
import { describe, expect, test } from "vitest";
import { whatsNewPage } from "../../src/updates/whats-new.ts";

const rel = (version: string) => ({ version, highlights: [] });

describe("whatsNewPage: releases not shown", () => {
  test("a seen version that is the oldest bundled one leaves nothing out", () => {
    const releases = [rel("0.2.9"), rel("0.2.8"), rel("0.2.7")];
    const page = whatsNewPage({ running: "0.2.9", seen: "0.2.7", releases });
    expect(page.notShown).toBe(0);
    expect(page.unseen.map((r) => r.version)).toEqual(["0.2.9", "0.2.8"]);
    expect(page.earlier.map((r) => r.version)).toEqual(["0.2.7"]);
  });
});
