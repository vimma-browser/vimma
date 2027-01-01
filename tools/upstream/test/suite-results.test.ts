import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PART_STEPS, mochitestFailures, suiteResults } from "../suite-results.ts";
import type { Part } from "../suite-results.ts";
import { tempDir } from "../../test/temp-dir.ts";

// tools/upstream/suite-results.ts: e2e.yml's Beta mode writes suite-results.json from each
// step's outcome, the mochitest log and the e2e harness's --report-json (spec
// upstream-beta-canary, decision 4). Since issue #2005 the Linux suites run as parallel jobs (three
// mochitest shards and the e2e job), each handing over its part, and one suite-results.json
// combines them. The mochitest log is the TBPL file mozlog writes for
// --log-tbpl (testing/mozbase/mozlog/mozlog/formatters/tbplformatter.py): a failed check is
// "TEST-UNEXPECTED-FAIL | test | subtest - message", its stack on the lines after it.
const SCRIPT = fileURLToPath(new URL("../suite-results.ts", import.meta.url));

const LOG = [
  "SUITE-START | Running 76 tests",
  "TEST-START | browser/base/zen-components/tests/browser/browser_vimma_keys.js",
  "TEST-PASS | browser/base/zen-components/tests/browser/browser_vimma_keys.js | keys work",
  'TEST-UNEXPECTED-FAIL | browser/base/zen-components/tests/browser/browser_vimma_sidebar_theme.js | the_history_sidebar_follows_a_dark_theme - the search field is on --vimma-bg - "rgb(43, 42, 51)" == "rgb(26, 27, 38)"',
  "chrome://mochitests/content/browser/browser/base/zen-components/tests/browser/browser_vimma_sidebar_theme.js:assertSidebarFollowsTheTheme:302",
  "\u001b[31mTEST-UNEXPECTED-TIMEOUT\u001b[0m | browser/base/zen-components/tests/browser/browser_vimma_x.js | Test timed out - ",
  "TEST-UNEXPECTED-FAIL | Shutdown | leaked 1 window(s) until shutdown",
  'TEST-UNEXPECTED-FAIL | browser/base/zen-components/tests/browser/browser_vimma_sidebar_theme.js | the_history_sidebar_follows_a_dark_theme - the search field is on --vimma-bg - "rgb(43, 42, 51)" == "rgb(26, 27, 38)"',
  "TEST-KNOWN-FAIL | browser/x.js | expected to fail",
].join("\n");

const OK = { outcome: "success", conclusion: "success", outputs: {} };
const FAILED = { outcome: "failure", conclusion: "success", outputs: {} };

describe("mochitestFailures", () => {
  it("takes the TEST-UNEXPECTED-* | test | message lines, once each", () => {
    expect(mochitestFailures(LOG)).toEqual([
      {
        status: "TEST-UNEXPECTED-FAIL",
        test: "browser/base/zen-components/tests/browser/browser_vimma_sidebar_theme.js",
        message:
          'the_history_sidebar_follows_a_dark_theme - the search field is on --vimma-bg - "rgb(43, 42, 51)" == "rgb(26, 27, 38)"',
      },
      {
        status: "TEST-UNEXPECTED-TIMEOUT",
        test: "browser/base/zen-components/tests/browser/browser_vimma_x.js",
        message: "Test timed out -",
      },
      {
        status: "TEST-UNEXPECTED-FAIL",
        test: "Shutdown",
        message: "leaked 1 window(s) until shutdown",
      },
    ]);
  });

  it("finds nothing in a clean log", () => {
    expect(mochitestFailures("TEST-PASS | a.js | ok\n")).toEqual([]);
  });
});

const SHARED = ["brandings", "import", "branding", "upstream-prefs", "artifact-build"];
const E2E_STEPS = ["e2e", "sites-offline", "agent-bench", "startup-bench"];
/** @returns the steps context of a part where every step it runs succeeded */
const allOk = (kind: "mochitest" | "e2e") =>
  Object.fromEntries(PART_STEPS[kind].map((id) => [id, OK]));
/** The steps a mochitest shard skips by its `if:` (the e2e job's), as GitHub records them. */
const SKIPPED = { outcome: "skipped", conclusion: "skipped", outputs: {} };

describe("suiteResults", () => {
  const e2eReport = {
    passed: 9,
    failed: [{ name: "m3-crash-restore", status: "timeout", error: "did not finish within 60 s" }],
    pending: [],
  };

  it("each part owns the build steps and its own suites", () => {
    expect(PART_STEPS.mochitest).toEqual([...SHARED, "mochitest"]);
    expect(PART_STEPS.e2e).toEqual([...SHARED, ...E2E_STEPS]);
  });

  it("records every step's outcome and every failure, and is not ok when one failed", () => {
    const r = suiteResults({
      version: "159.0b1",
      parts: [
        {
          kind: "mochitest",
          name: "mochitest-1",
          steps: { ...allOk("mochitest"), "upstream-prefs": FAILED, mochitest: FAILED },
          mochitestLog: LOG,
          e2eReport: null,
        },
        {
          kind: "e2e",
          name: "e2e",
          steps: {
            ...allOk("e2e"),
            "upstream-prefs": FAILED,
            e2e: FAILED,
            "sites-offline": FAILED,
            "agent-bench": FAILED,
            "startup-bench": FAILED,
          },
          mochitestLog: null,
          e2eReport,
        },
      ],
    });
    expect(r.version).toBe("159.0b1");
    expect(r.ok).toBe(false);
    expect(r.steps).toEqual({
      brandings: "success",
      import: "success",
      branding: "success",
      "upstream-prefs": "failure",
      "artifact-build": "success",
      mochitest: "failure",
      e2e: "failure",
      "sites-offline": "failure",
      "agent-bench": "failure",
      "startup-bench": "failure",
    });
    expect(r.mochitest.failures).toHaveLength(3);
    expect(r.e2e).toEqual(e2eReport);
  });

  // Every step a part owns runs in its job unless an earlier step failed: one that did not run
  // there is "not run", which the canary reports, not "skipped", which it leaves out.
  it("a step its part never ran is not run, and the run is not ok", () => {
    const r = suiteResults({
      version: "159.0b1",
      parts: [
        {
          kind: "mochitest",
          name: "mochitest-1",
          steps: { import: FAILED },
          mochitestLog: null,
          e2eReport: null,
        },
        {
          kind: "e2e",
          name: "e2e",
          steps: { import: FAILED },
          mochitestLog: null,
          e2eReport: null,
        },
      ],
    });
    expect(r.ok).toBe(false);
    expect(r.steps.import).toBe("failure");
    expect(r.steps.mochitest).toBe("not run");
    expect(r.steps.e2e).toBe("not run");
    expect(r.steps.brandings).toBe("not run");
    expect(r.mochitest).toEqual({ log: false, failures: [] });
    expect(r.e2e).toBeNull();
  });

  /** Three shards and the e2e job, as e2e.yml runs them, every step a success. */
  const green = (): Part[] => [
    ...[1, 2, 3].map((n): Part => ({
      kind: "mochitest",
      name: `mochitest-${n}`,
      // the e2e job's steps, skipped here by their `if:`, are not this part's
      steps: { ...allOk("mochitest"), ...Object.fromEntries(E2E_STEPS.map((id) => [id, SKIPPED])) },
      mochitestLog: "TEST-PASS | a.js | ok\n",
      e2eReport: null,
    })),
    {
      kind: "e2e",
      name: "e2e",
      steps: { ...allOk("e2e"), mochitest: SKIPPED },
      mochitestLog: null,
      e2eReport: { passed: 10, failed: [], pending: [] },
    },
  ];

  it("is ok only when every step of every part succeeded; another part's skipped steps do not count", () => {
    const r = suiteResults({ version: "159.0b2", parts: green() });
    expect(r.ok).toBe(true);
    expect(Object.values(r.steps).every((o) => o === "success")).toBe(true);
    expect(r.mochitest).toEqual({ log: true, failures: [] });
    expect(r.e2e).toEqual({ passed: 10, failed: [], pending: [] });
  });

  it("one shard's failure fails its suite, with the failures of every shard's log", () => {
    const parts = green();
    parts[1] = {
      ...parts[1]!,
      steps: { ...parts[1]!.steps!, mochitest: FAILED },
      mochitestLog: LOG,
    };
    parts[2] = {
      ...parts[2]!,
      mochitestLog: "TEST-UNEXPECTED-FAIL | browser/y.js | only in shard 3\n",
      steps: { ...parts[2]!.steps!, mochitest: FAILED },
    };
    const r = suiteResults({ version: "159.0b2", parts });
    expect(r.ok).toBe(false);
    expect(r.steps.mochitest).toBe("failure");
    expect(r.steps.e2e).toBe("success");
    expect(r.mochitest.log).toBe(true);
    expect(r.mochitest.failures.map((f) => f.test)).toEqual([
      "browser/base/zen-components/tests/browser/browser_vimma_sidebar_theme.js",
      "browser/base/zen-components/tests/browser/browser_vimma_x.js",
      "Shutdown",
      "browser/y.js",
    ]);
  });

  it("a shard whose import failed fails the import and reports its suite as not run", () => {
    const parts = green();
    parts[1] = {
      ...parts[1]!,
      steps: { ...allOk("mochitest"), import: FAILED, mochitest: SKIPPED },
    };
    const r = suiteResults({ version: "159.0b2", parts });
    expect(r.ok).toBe(false);
    expect(r.steps.import).toBe("failure");
    expect(r.steps.mochitest).toBe("not run");
    // a step that failed before any named one (npm ci, the source download) leaves all not run
    parts[1] = { ...parts[1]!, steps: {} };
    const early = suiteResults({ version: "159.0b2", parts });
    expect(early.steps.import).toBe("not run");
    expect(early.steps.mochitest).toBe("not run");
    expect(early.steps.e2e).toBe("success");
  });

  it("a part that handed nothing over (its job cancelled or timed out) leaves its suites missing", () => {
    const parts = green();
    parts[2] = { ...parts[2]!, steps: null, mochitestLog: null };
    const r = suiteResults({ version: "159.0b2", parts });
    expect(r.ok).toBe(false);
    expect(r.steps.mochitest).toBe("missing");
    // the other parts ran the build steps
    for (const id of SHARED) expect(r.steps[id], id).toBe("success");
    expect(r.mochitest.log).toBe(false);

    const noE2e = green();
    noE2e[3] = { ...noE2e[3]!, steps: null, e2eReport: null };
    const e = suiteResults({ version: "159.0b2", parts: noE2e });
    for (const id of E2E_STEPS) expect(e.steps[id], id).toBe("missing");
    expect(e.steps.mochitest).toBe("success");
    expect(e.e2e).toBeNull();
  });

  it("a failure outranks a cancellation, which outranks a step not run, then a missing part", () => {
    const parts = green();
    parts[0] = { ...parts[0]!, steps: null };
    parts[2] = { ...parts[2]!, steps: { ...parts[2]!.steps!, mochitest: SKIPPED } };
    expect(suiteResults({ version: "159.0b2", parts }).steps.mochitest).toBe("not run");
    parts[1] = {
      ...parts[1]!,
      steps: { ...parts[1]!.steps!, mochitest: { outcome: "cancelled" } },
    };
    expect(suiteResults({ version: "159.0b2", parts }).steps.mochitest).toBe("cancelled");
    parts[2] = { ...parts[2]!, steps: { ...parts[2]!.steps!, mochitest: FAILED } };
    expect(suiteResults({ version: "159.0b2", parts }).steps.mochitest).toBe("failure");
  });

  it("no part at all is skipped everywhere, not ok", () => {
    const r = suiteResults({ version: "159.0b2", parts: [] });
    expect(r.ok).toBe(false);
    expect(Object.values(r.steps).every((o) => o === "skipped")).toBe(true);
    expect(r.mochitest).toEqual({ log: false, failures: [] });
  });
});

/**
 * @param dir  where the parts' artifacts were downloaded
 * @param name  the part's folder (suite-part-<part>)
 */
function writePart(
  dir: string,
  name: string,
  files: { steps?: unknown; log?: string; report?: unknown },
): string {
  const part = join(dir, name);
  mkdirSync(part, { recursive: true });
  if (files.steps !== undefined)
    writeFileSync(join(part, "steps.json"), JSON.stringify(files.steps));
  if (files.log !== undefined) writeFileSync(join(part, "mochitest.tbpl.log"), files.log);
  if (files.report !== undefined) {
    writeFileSync(join(part, "e2e-report.json"), JSON.stringify(files.report));
  }
  return part;
}

describe("node tools/upstream/suite-results.ts", () => {
  const run = (args: string[]) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", env: { ...process.env } });

  it("writes suite-results.json from the parts' folders and exits 1 when a suite failed", () => {
    const dir = tempDir("suite-results-");
    const shard = writePart(dir, "suite-part-mochitest-1", {
      steps: { ...allOk("mochitest"), mochitest: FAILED },
      log: LOG,
    });
    const e2e = writePart(dir, "suite-part-e2e", {
      steps: allOk("e2e"),
      report: { passed: 1, failed: [], pending: [] },
    });
    const out = join(dir, "suite-results.json");
    const r = run([
      ...["--version", "159.0b1", "--out", out],
      ...["--part", `mochitest=${shard}`, "--part", `e2e=${e2e}`],
    ]);
    expect(r.status, r.stderr).toBe(1);
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written.ok).toBe(false);
    expect(written.steps.mochitest).toBe("failure");
    expect(written.steps.e2e).toBe("success");
    expect(written.mochitest.failures[0].test).toMatch(/browser_vimma_sidebar_theme\.js$/);
    expect(written.e2e).toEqual({ passed: 1, failed: [], pending: [] });
    expect(r.stdout).toMatch(/mochitest: failure, 3 unexpected/);
  });

  it("exits 0 when every part's every step succeeded", () => {
    const dir = tempDir("suite-results-");
    const parts = [1, 2, 3].map((n) =>
      writePart(dir, `suite-part-mochitest-${n}`, { steps: allOk("mochitest"), log: "" }),
    );
    const e2e = writePart(dir, "suite-part-e2e", {
      steps: allOk("e2e"),
      report: { passed: 3, failed: [], pending: [] },
    });
    const out = join(dir, "suite-results.json");
    const r = run([
      ...["--version", "159.0b1", "--out", out],
      ...parts.flatMap((p) => ["--part", `mochitest=${p}`]),
      ...["--part", `e2e=${e2e}`],
    ]);
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(readFileSync(out, "utf8")).ok).toBe(true);
  });

  it("a missing folder, log or report is recorded, not an error", () => {
    const dir = tempDir("suite-results-");
    const shard = writePart(dir, "suite-part-mochitest-1", { steps: { import: FAILED } });
    const out = join(dir, "suite-results.json");
    const r = run([
      ...["--version", "159.0b1", "--out", out],
      ...["--part", `mochitest=${shard}`, "--part", `e2e=${join(dir, "suite-part-e2e")}`],
    ]);
    expect(r.status, r.stderr).toBe(1);
    const written = JSON.parse(readFileSync(out, "utf8"));
    expect(written.e2e).toBeNull();
    expect(written.mochitest.log).toBe(false);
    expect(written.steps.e2e).toBe("missing");
    expect(r.stdout).toContain("suite-part-e2e: nothing handed over");
  });

  it("is a usage error (2) without a part, with an unknown kind, or with unreadable steps", () => {
    const dir = tempDir("suite-results-");
    const out = join(dir, "suite-results.json");
    const base = ["--version", "159.0b1", "--out", out];
    expect(run(base).status).toBe(2);
    expect(run([...base, "--part", `bench=${dir}`]).status).toBe(2);
    expect(run([...base, "--part", dir]).status).toBe(2);
    const bad = join(dir, "suite-part-mochitest-1");
    mkdirSync(bad);
    writeFileSync(join(bad, "steps.json"), "{ not json");
    const r = run([...base, "--part", `mochitest=${bad}`]);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("steps.json");
  });
});
