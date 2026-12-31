// The weekly mutation run (mutation.yml) instruments every file of its shard before it tests any
// mutant, and one file its instrumenter cannot handle ends the whole shard red with no results.
// Stryker 10.1.1 throws on a non-null assertion inside an optional chain (`m?.[1]!.toLowerCase()`:
// its method mutator builds a Babel node that Babel's validator refuses), which is plain
// TypeScript to tsc and invisible to eslint, which reads the code with its types erased. Shard 10
// failed that way every week from 2026-12-20 until drop.ts was rewritten. This test runs the same
// instrumenter, with the options stryker.config.mjs leaves at their defaults, over every file the
// run mutates, so such a file fails here, in the pull request that adds it.
// @stryker-mutator/instrumenter is @stryker-mutator/core's own dependency, pinned to the same
// version by the lockfile; the test imports it so that it runs the code the weekly run runs.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Instrumenter } from "@stryker-mutator/instrumenter";
import type { Logger } from "@stryker-mutator/api/logging";
import { coreFiles } from "../shard.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));

const silent = (): void => {};
const logger: Logger = {
  isTraceEnabled: () => false,
  isDebugEnabled: () => false,
  isInfoEnabled: () => false,
  isWarnEnabled: () => false,
  isErrorEnabled: () => false,
  isFatalEnabled: () => false,
  trace: silent,
  debug: silent,
  info: silent,
  warn: silent,
  error: silent,
  fatal: silent,
};

describe("Stryker's instrumenter on the core's sources", () => {
  it("instruments every file the mutation run mutates", { timeout: 120_000 }, async () => {
    const instrumenter = new Instrumenter(logger);
    const files = coreFiles(root);
    expect(files.length).toBeGreaterThan(100);
    const failures: string[] = [];
    // One file at a time, so a failure names its file (Stryker's own error does not).
    for (const { path } of files) {
      const name = join(root, path);
      try {
        // The options the mutation run passes: Stryker's own defaults for `mutator`, which
        // stryker.config.mjs does not set (legacyDecorators defaults to true there).
        await instrumenter.instrument(
          [{ name, content: readFileSync(name, "utf8"), mutate: true }],
          { plugins: null, excludedMutations: [], legacyDecorators: true, ignorers: [] },
        );
      } catch (e) {
        failures.push(`${path}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
