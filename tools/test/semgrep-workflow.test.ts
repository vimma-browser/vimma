/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { load } from "js-yaml";
import { tempDir } from "./temp-dir.ts";

// docs/specs/browser-typescript.md, decision 10: Semgrep, a required scan, must read the browser
// modules written as .mts before any module converts. Semgrep 1.180.0 skips a .mts file found by
// walking the tree, and scans one only when it is named on the command line with
// --scan-unknown-extensions; a file named there also escapes .semgrepignore. So semgrep.yml runs a
// second pass over the tracked .mts files, with vendor/ left out as .semgrepignore leaves it out,
// and merges its results into the first pass's SARIF and JSON, which the job uploads and fails on.

const WORKFLOW = new URL("../../.github/workflows/semgrep.yml", import.meta.url);
const IGNORE = new URL("../../.semgrepignore", import.meta.url);

interface Step {
  name?: string;
  run?: string;
}
interface Workflow {
  jobs: { scan: { env: Record<string, string>; steps: Step[] } };
}

const scan = (load(readFileSync(WORKFLOW, "utf8")) as Workflow).jobs.scan;
const step = (name: string) => {
  const found = scan.steps.find((s) => s.name === name);
  if (!found?.run) throw new Error(`semgrep.yml has no step "${name}" with a run script`);
  return found.run;
};

/** A docker stand-in that records its arguments and writes the outputs semgrep would. */
const FAKE_DOCKER = `#!/bin/sh
printf '%s\\n' "$@" > "$CALLS"
for a in "$@"; do
  case "$a" in
    --sarif-output=*) printf '%s' '{"version":"2.1.0","runs":[{"results":[{"ruleId":"mts.rule"}]}]}' > "\${a#*=}" ;;
    --json-output=*) printf '%s' '{"results":[{"path":"mts","extra":{"severity":"ERROR"}}],"errors":[]}' > "\${a#*=}" ;;
  esac
done
`;

/** Runs the .mts pass in a git repository holding `files`, after a first pass's outputs. */
function runPass(files: string[]) {
  const root = tempDir("vimma-semgrep-");
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "export {};\n");
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  writeFileSync(
    join(root, "semgrep.sarif"),
    '{"version":"2.1.0","runs":[{"results":[{"ruleId":"first.rule"}]}]}',
  );
  writeFileSync(
    join(root, "semgrep.json"),
    '{"results":[{"path":"first","extra":{"severity":"WARNING"}}],"errors":[]}',
  );
  const bin = join(root, ".bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), FAKE_DOCKER);
  chmodSync(join(bin, "docker"), 0o755);
  const calls = join(root, ".calls");
  const runnerTemp = join(root, ".runner-temp");
  mkdirSync(runnerTemp);
  const run = spawnSync("bash", ["-e", "-c", step("Semgrep scan of .mts files")], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      CALLS: calls,
      RUNNER_TEMP: runnerTemp,
      SEMGREP_IMAGE: "semgrep-image",
    },
  });
  const read = (f: string) => JSON.parse(readFileSync(join(root, f), "utf8")) as unknown;
  return {
    run,
    args: existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : null,
    sarif: read("semgrep.sarif") as { runs: { results: { ruleId: string }[] }[] },
    json: read("semgrep.json") as { results: { path: string }[] },
  };
}

describe("semgrep.yml scans the .mts files too", () => {
  it("names every tracked .mts file outside vendor/, with the first pass's image and flags", () => {
    const { run, args } = runPass([
      "src/browser/base/content/vimma/start/start.mts",
      "src/browser/base/content/vimma/start/StartPage.sys.mts",
      "packages/vimma-core/src/vendor/smol-toml/smol-toml.d.mts",
      "tools/a.ts",
    ]);
    expect(run.status, run.stderr).toBe(0);
    expect(args).not.toBeNull();
    expect(args).toEqual(
      expect.arrayContaining([
        "semgrep-image",
        "--metrics=off",
        "--disable-version-check",
        "--config=p/javascript",
        "--config=p/typescript",
        "--scan-unknown-extensions",
      ]),
    );
    const targets = args?.slice(args.indexOf("--") + 1);
    expect(targets).toEqual([
      "src/browser/base/content/vimma/start/StartPage.sys.mts",
      "src/browser/base/content/vimma/start/start.mts",
    ]);
  });

  it("merges its results into the SARIF the job uploads and the JSON it fails on", () => {
    const { sarif, json } = runPass(["src/browser/base/content/vimma/start/start.mts"]);
    expect(sarif.runs.flatMap((r) => r.results.map((x) => x.ruleId))).toEqual([
      "first.rule",
      "mts.rule",
    ]);
    expect(json.results.map((r) => r.path)).toEqual(["first", "mts"]);
  });

  it("runs nothing when the tree has no .mts file: semgrep would then scan the whole tree", () => {
    const { run, args, json } = runPass(["tools/a.ts"]);
    expect(run.status, run.stderr).toBe(0);
    expect(args).toBeNull();
    expect(json.results.map((r) => r.path)).toEqual(["first"]);
  });

  it("uploads and fails on the merged files, after both passes", () => {
    const names = scan.steps.map((s) => s.name ?? "");
    const at = (name: string) => names.indexOf(name);
    expect(at("Semgrep scan")).toBeGreaterThanOrEqual(0);
    expect(at("Semgrep scan of .mts files")).toBe(at("Semgrep scan") + 1);
    expect(at("Fail on ERROR findings")).toBeGreaterThan(at("Semgrep scan of .mts files"));
    expect(step("Fail on ERROR findings")).toMatch(/\bsemgrep\.json\b/);
  });

  // The first pass walks the tree, where a local run finds sync-browser's erased copies: they
  // are scanned at their .mts source.
  it("leaves sync-browser's erased copies out", () => {
    const ignored = readFileSync(IGNORE, "utf8").split("\n");
    expect(ignored).toContain("src/browser/base/content/vimma/erased/");
  });
});
