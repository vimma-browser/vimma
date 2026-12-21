// The fuzz harness's own failure report (harness.ts). Spec: docs/specs/m7-fuzzing.md.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { replayCommand, within } from "./harness.ts";

/** The harness reads its settings once, at load: a fresh copy with `env` set. */
async function harnessWith(env: Record<string, string>): Promise<typeof import("./harness.ts")> {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  vi.resetModules();
  return import("./harness.ts");
}

describe("fuzz harness", () => {
  // Regression (issue #134): the printed replay filtered with `-t "config-no-throw"`, the failure
  // file's name, which matches no test title, so replaying it ran nothing and passed.
  test("the replay command selects the failing test by its own title", () => {
    const cmd = replayCommand(-1807618252, "18687", "a (b) never throws, on any text");
    expect(cmd).toBe(
      "VIMMA_FUZZ_SEED=-1807618252 VIMMA_FUZZ_PATH=18687 npx vitest run " +
        "packages/vimma-core/test/fuzz -t 'a \\(b\\) never throws, on any text'",
    );
  });

  // The shell gets it in single quotes, so `$` and backslashes reach vitest as written.
  test("the title is passed to -t as a pattern matching only itself", () => {
    const title = "x (y) [z] a.b * c? $d ^e |f {g} \\h it's";
    const quoted = /-t '(.*)'$/.exec(replayCommand(1, "2", title))?.[1] ?? "";
    const pattern = quoted.replaceAll("'\\''", "'");
    expect(new RegExp(pattern).test(title)).toBe(true);
    expect(new RegExp(pattern).test(title.replace(".", "X"))).toBe(false);
  });

  // Issue #196: "took 5046 ms, budget 5000 ms" did not say which of sixteen inputs was slow.
  test("an over-budget case names its input", () => {
    const slow = () => {
      const end = performance.now() + 5;
      while (performance.now() < end);
      return 1;
    };
    expect(() => within(0, slow, "a long unknown key")).toThrow(
      /^a long unknown key: took \d+ ms, budget 0 ms$/,
    );
    expect(within(1000, () => 2, "fast")).toBe(2);
  });

  describe("fuzz()", () => {
    const dirs: string[] = [];
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.resetModules();
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
    });

    test("a passing property passes, after every run", async () => {
      const { fuzz } = await harnessWith({ VIMMA_FUZZ_RUNS: "50" });
      let runs = 0;
      await fuzz(
        "harness-pass",
        fc.property(fc.nat(), () => {
          runs++;
        }),
      );
      expect(runs).toBe(50);
    });

    // A failure has to reach the test as a rejection with fast-check's report, and leave the
    // seed, the replay path and the counterexample in VIMMA_FUZZ_OUT for the nightly's issue.
    test("a failing property rejects with the report and writes the failure file", async () => {
      const out = mkdtempSync(join(tmpdir(), "vimma-fuzz-out-"));
      dirs.push(out);
      const { fuzz } = await harnessWith({ VIMMA_FUZZ_SEED: "42", VIMMA_FUZZ_OUT: out });
      await expect(
        fuzz(
          "harness fail",
          fc.property(fc.nat(), (n) => n < 5),
        ),
      ).rejects.toThrow(/Property failed after \d+ tests[\s\S]*Counterexample: \[5\]/);
      expect(readdirSync(out)).toEqual(["harness_fail.json"]);
      const failure = JSON.parse(readFileSync(join(out, "harness_fail.json"), "utf8"));
      expect(failure).toMatchObject({ test: "harness fail", seed: 42, counterexample: "[5]" });
      expect(failure.path).toMatch(/^\d+(:\d+)*$/);
      expect(failure.replay).toContain(`VIMMA_FUZZ_SEED=42 VIMMA_FUZZ_PATH=${failure.path} `);
    });

    // The nightly runs a million cases per property and relies on VIMMA_FUZZ_TIME_MS to stop
    // each one: a limit the runner ignored would run on until the job's timeout.
    test("VIMMA_FUZZ_TIME_MS stops a property early, as a pass", async () => {
      const { fuzz } = await harnessWith({
        VIMMA_FUZZ_RUNS: "1000000000",
        VIMMA_FUZZ_TIME_MS: "200",
      });
      let runs = 0;
      const start = performance.now();
      await fuzz(
        "harness-time-limit",
        fc.property(fc.nat(), () => {
          runs++;
          const end = performance.now() + 1;
          while (performance.now() < end);
        }),
      );
      expect(performance.now() - start).toBeLessThan(5000);
      expect(runs).toBeGreaterThan(0);
      expect(runs).toBeLessThan(5000);
    });
  });
});
