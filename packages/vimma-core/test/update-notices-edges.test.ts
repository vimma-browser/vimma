// docs/specs/update-notices.md and m6a-updater decision 19: the edges of the saved AppImage tries
// (the pref's form) and of when an AppImage checks again for its offer.
import { describe, expect, test } from "vitest";
import { CHECK_RETRY_MS, appImageRetryAt, savedTries } from "../src/updates/update-notices.ts";

const NOW = Date.UTC(2026, 9, 17, 12);
const BUILD = "20261017000000";

describe("savedTries: the pref's form", () => {
  const ok = { buildId: BUILD, failures: 2, refused: false };

  test("no failures yet is a form it keeps", () => {
    expect(savedTries({ ...ok, failures: 0 })).toEqual({ ...ok, failures: 0 });
  });

  test("a build id is fourteen digits and nothing around them", () => {
    expect(savedTries({ ...ok, buildId: `x${BUILD}` })).toBe(null);
    expect(savedTries({ ...ok, buildId: `${BUILD}x` })).toBe(null);
    expect(savedTries({ ...ok, buildId: `${BUILD}0` })).toBe(null);
  });

  test("only a plain object counts, not a function that carries the same fields", () => {
    expect(savedTries(Object.assign(() => {}, ok))).toBe(null);
  });
});

describe("appImageRetryAt: which replacement counts", () => {
  const base = {
    enabled: true,
    installType: "appimage" as const,
    offerBuildId: BUILD as string | null,
    verifiedBuildId: null as string | null,
    replacement: { stage: "none" as const, buildId: null as string | null, retry: false },
    triedAt: NOW - 3_600_000,
    now: NOW,
  };

  test("a download of the offer under way waits for it, verified in this process or not", () => {
    const replacement = { stage: "pending" as const, buildId: BUILD, retry: false };
    expect(appImageRetryAt({ ...base, replacement })).toBe(null);
    expect(appImageRetryAt({ ...base, verifiedBuildId: BUILD, replacement })).toBe(null);
  });

  test("a replacement of another build does not stop a check for this offer", () => {
    const replacement = { stage: "staged" as const, buildId: "20261001000000", retry: false };
    expect(appImageRetryAt({ ...base, replacement })).toBe(NOW - 3_600_000 + CHECK_RETRY_MS);
  });

  test("no offer: nothing, whatever offer was verified or replaced", () => {
    expect(
      appImageRetryAt({
        ...base,
        offerBuildId: null,
        verifiedBuildId: BUILD,
        replacement: { stage: "none", buildId: "20261001000000", retry: true },
      }),
    ).toBe(null);
  });

  test("an attempt at this very moment waits the retry interval", () => {
    expect(appImageRetryAt({ ...base, triedAt: NOW })).toBe(NOW + CHECK_RETRY_MS);
  });
});
