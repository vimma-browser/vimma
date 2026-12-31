// Importing the setup steps parses no config. The host's module graph imports this file before
// the first window paints (hint-ops.mts imports stepKeys), and a parse of the built-in defaults
// at import time, a full keymap compile, cost about a fifth of Vimma's own window start-up in a
// startup profile. The defaults are parsed when a step first needs them, and once.
import { describe, expect, test, vi } from "vitest";

import type * as Config from "../src/config/config.ts";
// Loaded here, not inside the test: a module first loaded inside a test turns every constant in
// its import graph into a mutant Stryker runs instead of ignoring as static (#2819). The mock
// below is hoisted above this import, so the count still starts before setup-steps loads.
import * as steps from "../src/system/setup-steps.ts";

const parsed = vi.hoisted(() => ({ count: 0 }));

vi.mock("../src/config/config.ts", async (importOriginal) => {
  const real = await importOriginal<typeof Config>();
  return {
    ...real,
    parseConfig: (...args: Parameters<typeof real.parseConfig>) => {
      parsed.count++;
      return real.parseConfig(...args);
    },
  };
});

describe("setup steps at import", () => {
  test("parse no config until a step needs the defaults, then once", () => {
    expect(parsed.count).toBe(0);

    const window = steps.CHAPTERS.find((c) => c.id === "window")!.steps[0]!;
    // A choice that leaves the window's keys to the values in force, which are the defaults.
    const sketch = steps.windowSketch(window, { label: "Keep", edits: [], keep: true }, {});
    expect(sketch).toStrictEqual({ toolbar: expect.any(String), tabline: expect.any(String) });
    steps.inForceOf(null);
    steps.inForceOf(null);
    expect(parsed.count).toBe(1);
  });
});
