/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

/** The vendored third-party folders, the only ones the scans skip as vendored. */
const VENDORED = ["packages/vimma-core/src/vendor/", "tools/package/vendor/"];

interface Step {
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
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

/**
 * A docker stand-in that records the arguments of each call and writes the reports semgrep would,
 * through the `-v <host>:/out` mount: one finding per pass, `first` for the walk of the tree and
 * `mts` for the pass with --scan-unknown-extensions. With FAKE_SILENT set it writes nothing.
 */
const FAKE_DOCKER = `#!/bin/bash
printf '%s\\n' "$@" >> "$CALLS"
printf '%s\\n' "-----" >> "$CALLS"
[ -n "$FAKE_SILENT" ] && exit 0
out=""
pass=first
for a in "$@"; do
  case "$a" in
    *:/out) out="\${a%:/out}" ;;
    --scan-unknown-extensions) pass=mts ;;
  esac
done
# Semgrep's paths.scanned: the files named after --, less the one FAKE_UNSCANNED names.
scanned=""
named=""
for a in "$@"; do
  if [ -n "$named" ] && [ "$a" != "$FAKE_UNSCANNED" ]; then scanned="$scanned\${scanned:+,}\\"$a\\""; fi
  [ "$a" = "--" ] && named=1
done
for a in "$@"; do
  case "$a" in
    --sarif-output=/out/*) printf '{"version":"2.1.0","runs":[{"results":[{"ruleId":"%s.rule"}]}]}' "$pass" > "$out/\${a#--sarif-output=/out/}" ;;
    --json-output=/out/*) printf '{"results":[{"path":"%s","extra":{"severity":"ERROR"}}],"errors":[],"paths":{"scanned":[%s]}}' "$pass" "$scanned" > "$out/\${a#--json-output=/out/}" ;;
  esac
done
`;

/** Runs a step's script in `root` with the fake docker; returns the process result. */
function runStep(root: string, name: string, extra: Record<string, string> = {}) {
  return spawnSync("bash", ["-e", "-c", step(name)], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(root, ".bin")}:${process.env["PATH"] ?? ""}`,
      CALLS: join(root, ".calls"),
      RUNNER_TEMP: join(root, ".runner-temp"),
      GITHUB_STEP_SUMMARY: join(root, ".summary"),
      SEMGREP_IMAGE: "semgrep-image",
      ...extra,
    },
  });
}

/** A git repository holding `files`, with the fake docker beside it. */
function checkout(files: string[]): string {
  const root = tempDir("vimma-semgrep-");
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), "export {};\n");
  }
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["add", "."], { cwd: root });
  mkdirSync(join(root, ".bin"));
  writeFileSync(join(root, ".bin/docker"), FAKE_DOCKER);
  chmodSync(join(root, ".bin/docker"), 0o755);
  mkdirSync(join(root, ".runner-temp"));
  return root;
}

/** Runs both passes in a checkout holding `files`. */
function runPass(files: string[], prepare: (root: string) => void = () => {}) {
  const root = checkout(files);
  prepare(root);
  const first = runStep(root, "Semgrep scan");
  const run = runStep(root, "Semgrep scan of .mts files");
  const calls = existsSync(join(root, ".calls"))
    ? readFileSync(join(root, ".calls"), "utf8").split("-----\n").filter(Boolean)
    : [];
  const report = join(root, ".runner-temp/semgrep");
  const read = (f: string) => JSON.parse(readFileSync(join(report, f), "utf8")) as unknown;
  return {
    root,
    first,
    run,
    // The .mts pass's call, when it ran.
    args: calls[1]?.split("\n").filter(Boolean) ?? null,
    firstArgs: calls[0]?.split("\n").filter(Boolean) ?? [],
    sarif: read("semgrep.sarif") as { runs: { results: { ruleId: string }[] }[] },
    json: read("semgrep.json") as { results: { path: string }[] },
  };
}

describe("semgrep.yml scans the .mts files too", () => {
  it("names every tracked .mts file outside the vendored folders, with the first pass's flags", () => {
    const { run, args } = runPass([
      "src/browser/base/content/vimma/start/start.mts",
      "src/browser/base/content/vimma/start/StartPage.sys.mts",
      "packages/vimma-core/src/vendor/smol-toml/smol-toml.d.mts",
      "tools/package/vendor/spdx/list.mts",
      // A folder named vendor/ elsewhere is ours, so it is scanned.
      "src/browser/base/content/vimma/vendor/ours.mts",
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
      "src/browser/base/content/vimma/vendor/ours.mts",
    ]);
  });

  // The list is read NUL by NUL, so a name keeps its spaces, leading and doubled, as git wrote it.
  it("names a file whose name holds spaces as one target", () => {
    const odd = " odd dir/a  b .mts";
    const { run, args } = runPass([odd, "src/plain.mts"]);
    expect(run.status, run.stderr).toBe(0);
    expect(args?.slice(args.indexOf("--") + 1)).toEqual([odd, "src/plain.mts"]);
  });

  // The checkout's paths are the pull request's: the reports are written to and read from the
  // runner's temp folder, mounted at /out, whatever the checkout holds under their names.
  it("writes every report outside the checkout, whatever the checkout holds under their names", () => {
    const names = ["semgrep.json", "semgrep.sarif", "semgrep-mts.json", "semgrep-mts.sarif"];
    const { first, run, firstArgs, args, json } = runPass(
      ["src/browser/base/content/vimma/start/start.mts"],
      (root) => {
        for (const n of names) symlinkSync("/dev/null", join(root, n));
        execFileSync("git", ["add", "."], { cwd: root });
      },
    );
    expect(first.status, first.stderr).toBe(0);
    expect(run.status, run.stderr).toBe(0);
    for (const a of [...firstArgs, ...(args ?? [])].filter((x) => /^--\w+-output=/.test(x)))
      expect(a).toMatch(/^--(?:sarif|json)-output=\/out\/[\w.-]+$/);
    expect(json.results.map((r) => r.path)).toEqual(["first", "mts"]);
  });

  it("fails when a pass leaves no report, rather than merge what is there", () => {
    const root = checkout(["src/browser/base/content/vimma/start/start.mts"]);
    expect(runStep(root, "Semgrep scan").status).toBe(0);
    expect(runStep(root, "Semgrep scan of .mts files", { FAKE_SILENT: "1" }).status).not.toBe(0);
    const silent = checkout(["tools/a.ts"]);
    expect(runStep(silent, "Semgrep scan", { FAKE_SILENT: "1" }).status).not.toBe(0);
  });

  // The second pass exists because of how Semgrep picks its targets; a later image that skips a
  // named .mts file (a new rule for unknown extensions, a size limit) must fail, not pass empty.
  it("fails when Semgrep did not scan every .mts file it was given", () => {
    const files = [
      "src/browser/base/content/vimma/start/start.mts",
      "src/browser/base/content/vimma/start/StartPage.sys.mts",
    ];
    const root = checkout(files);
    expect(runStep(root, "Semgrep scan").status).toBe(0);
    const skipped = runStep(root, "Semgrep scan of .mts files", { FAKE_UNSCANNED: files[1] ?? "" });
    expect(skipped.status).not.toBe(0);
    expect(skipped.stdout).toContain("did not scan every .mts file");
    expect(runStep(root, "Semgrep scan of .mts files").status).toBe(0);
  });

  it("fails the job on an ERROR finding of either pass, and on a report it cannot read", () => {
    const { root } = runPass(["src/browser/base/content/vimma/start/start.mts"]);
    const fail = runStep(root, "Fail on ERROR findings");
    expect(fail.status).toBe(1);
    expect(fail.stdout).toContain("ERROR mts:");
    writeFileSync(join(root, ".runner-temp/semgrep/semgrep.json"), "not json");
    expect(runStep(root, "Fail on ERROR findings").status).not.toBe(0);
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
    const upload = scan.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with?.["path"]).toBe("${{ runner.temp }}/semgrep/semgrep.sarif");
    expect(step("Fail on ERROR findings")).toMatch(/\$RUNNER_TEMP\/semgrep\/semgrep\.json\b/);
  });

  // The first pass walks the tree, where a local run finds sync-browser's erased copies: they
  // are scanned at their .mts source.
  it("leaves sync-browser's erased copies out", () => {
    const ignored = readFileSync(IGNORE, "utf8").split("\n");
    expect(ignored).toContain("src/browser/base/content/vimma/erased/");
  });

  // ADR-029, decision 13: the mochitests move from .js to .ts (#2443). The first pass's walk reads
  // both extensions, and .semgrepignore replaces Semgrep's default list, which leaves tests/ out:
  // nothing here may leave the tests or a .ts file out, or a renamed test would go unscanned.
  it("walks tests/, so that a mochitest is scanned as .js and as .ts", () => {
    const patterns = readFileSync(IGNORE, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    const hides = (p: string) =>
      /^\/?(?:\*\*\/)?tests?(?:\/|$)/.test(p) || /(?:^|\/)\*+\.?[jt]s$/.test(p);
    expect(patterns.filter(hides)).toEqual([]);
    expect(hides("tests/")).toBe(true);
    expect(hides("*.ts")).toBe(true);
    expect(step("Semgrep scan")).not.toMatch(/--(?:include|exclude)\b/);
  });

  // Vendored code is fixed upstream, so both passes skip it, but only where it is: a pattern for
  // vendor/ at any depth would also hide a folder of our own that happens to take the name.
  it("skips the vendored folders by their paths, not every folder named vendor/", () => {
    const patterns = readFileSync(IGNORE, "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(patterns.filter((p) => /(^|\/)vendor(\/|$)/.test(p))).toEqual(VENDORED);
    for (const vendored of VENDORED)
      expect(existsSync(new URL(`../../${vendored}`, import.meta.url))).toBe(true);
  });
});
