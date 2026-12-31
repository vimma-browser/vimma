import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/test/**/*.test.mjs",
      "tools/**/test/**/*.test.mjs",
      // TypeScript tools and vimma-core's tests (ADR-025)
      "packages/vimma-core/test/**/*.test.ts",
      "tools/**/test/**/*.test.ts",
    ],
    // Vitest's 5 s default bounded every test by the clock: CPU-bound tests that take under a
    // second alone (the refusal walk over the agent modules, the status bar's properties) and
    // launches whose own deadlines are longer (30 s for a control socket, 5 s for a process
    // group's exit) passed alone and timed out when other suites and builds shared the machine.
    // A timeout cannot stop synchronous code, so for most tests it was only a speed bound, one
    // that no test chose; that bound is given up on purpose. What code costs is checked where a
    // test means to, by counting its work (packages/vimma-core/test/visits.ts), and a launch's own
    // deadline reports a hang with its output. 60 s, as the core's config gives Stryker; a test
    // that hangs on a promise still ends.
    testTimeout: 60_000,
    // A temp dir per run, removed after it; the run fails if a test left anything in it (#207).
    globalSetup: ["tools/test/tmp-guard.ts"],
    // Same tags as packages/vimma-core/vitest.config.mjs, which says what each is for.
    tags: [
      { name: "timing", description: "Asserts a speed budget of the real, uninstrumented code" },
    ],
    coverage: {
      provider: "v8",
      // Core's modules in JavaScript and in TypeScript (#1246), so a converted one stays gated.
      include: ["packages/vimma-core/src/**/*.mjs", "packages/vimma-core/src/**/*.ts"],
      // Third-party code we do not write: its coverage would move our gate on every upstream
      // update. toml-conformance.test.ts still exercises it. Declaration files hold no code.
      exclude: ["packages/vimma-core/src/vendor/**", "packages/vimma-core/src/**/*.d.ts"],
      thresholds: { lines: 90, functions: 90, branches: 90, statements: 90 },
    },
  },
});
