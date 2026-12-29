import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { jobs, parseWorkflow, triggers } from "./workflow-runners.ts";
import type { Job, Step } from "./workflow-types.ts";

// docs/specs/release-pgo-lto.md, decisions 4, 5, 7, 11, 12 and 14 (delivery 1): the trial
// workflow builds main as a release would with VIMMA_PGO=use, by hand or weekly, and touches no
// release: no secret, no environment, a read-only token, nothing signed or published. Only its
// failure report, a job of its own that runs nothing from the repository, may write an issue.
// Parsed as YAML (js-yaml), like nightly-workflow.test.ts.
const TEXT = readFileSync(
  new URL("../../.github/workflows/release-pgo-trial.yml", import.meta.url),
  "utf8",
);
const DOC = parseWorkflow(TEXT);
const JOBS = jobs(TEXT) as Map<string, Job>;

function job(id: string): Job {
  const found = JOBS.get(id);
  if (!found) throw new Error(`no job ${id}`);
  return found;
}
const steps = (id: string): Step[] => job(id).steps ?? [];
function step(id: string, name: string): Step {
  const found = steps(id).find((s) => s.name === name);
  if (!found) throw new Error(`${id}: no step ${name}`);
  return found;
}
const index = (id: string, needle: string) => {
  const i = steps(id).findIndex((s) => String(s.run ?? "").includes(needle));
  expect(i, needle).toBeGreaterThan(-1);
  return i;
};
const oneLine = (v: unknown) =>
  String(v ?? "")
    .replace(/\s+/g, " ")
    .trim();

/** Whether `if:` of a VIMMA_PGO-only step holds for the job's VIMMA_PGO. */
const PGO_ONLY = "env.VIMMA_PGO == 'use'";

describe("release-pgo-trial.yml: the optimised build, tried by hand and weekly", () => {
  it("starts only by hand or on its weekly schedule, and builds only main", () => {
    expect(triggers(TEXT).sort()).toEqual(["schedule", "workflow_dispatch"]);
    const on = DOC.on as { schedule: { cron: string }[]; workflow_dispatch: unknown };
    expect(on.schedule).toHaveLength(1);
    // Once a week: a fixed minute, hour and day of the week.
    expect(on.schedule[0]?.cron).toMatch(/^\d+ \d+ \* \* [0-6]$/);
    expect(oneLine(job("build").if)).toBe("github.ref == 'refs/heads/main'");
  });

  it("the build job holds no secret, no environment and only a read-only token", () => {
    expect(DOC.permissions).toEqual({ contents: "read" });
    const build = job("build");
    expect(build.permissions).toEqual({ contents: "read" });
    expect(build.environment).toBeUndefined();
    const text = JSON.stringify(build);
    expect(text).not.toMatch(/secrets\.|github\.token|GH_TOKEN|id-token/);
    // Nothing signed, published or released (decision 7 keeps those in release.yml).
    expect(text).not.toMatch(/cosign|signmar|gh release|update-publish|mar-sign/);
    for (const s of steps("build")) {
      if (s.uses?.startsWith("actions/checkout@")) {
        expect(s.with?.["persist-credentials"]).toBe(false);
      }
    }
  });

  it("pins every action it uses by commit", () => {
    for (const [id, j] of JOBS) {
      for (const s of j.steps ?? []) {
        if (s.uses) expect(s.uses, `${id}: ${s.uses}`).toMatch(/^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("sets VIMMA_PGO=use for a scheduled run and for `pgo: use`, and unset for `pgo: off`", () => {
    const env = job("build").env ?? {};
    const both = "(github.event_name == 'schedule' || inputs.pgo == 'use')";
    expect(env.VIMMA_PGO).toBe(`\${{ ${both} && 'use' || '' }}`);
    expect(env.PGO).toBe(`\${{ ${both} && 'use' || 'off' }}`);
    expect(env.VIMMA_UPDATES).toBe("1");
    const input = (DOC.on as { workflow_dispatch: { inputs: { pgo: unknown } } }).workflow_dispatch
      .inputs.pgo;
    expect(input).toMatchObject({ type: "choice", options: ["use", "off"], default: "use" });
  });

  it("every step VIMMA_PGO adds is conditional on it", () => {
    for (const name of [
      "Mozilla's PGO profile for this Firefox revision",
      "Rust as Mozilla builds this Firefox",
      "Jar log from a start of the package",
      "Package again with the jar log",
    ]) {
      expect(step("build", name).if, name).toBe(PGO_ONLY);
    }
    // Only these three, and the checks of the package, know about the profile and the jar log.
    for (const s of steps("build")) {
      const run = String(s.run ?? "");
      if (/pgo-profile\.ts|rust-toolchain\.ts|rustup|jarlog-run\.ts|jarlog\/en-US\.log/.test(run)) {
        expect(s.if, s.name).toBe(PGO_ONLY);
      }
    }
  });

  it("fetches the profile from the verified source's revision before any mach call", () => {
    const fetch = step("build", "Mozilla's PGO profile for this Firefox revision");
    const run = String(fetch.run);
    expect(run).toContain("node tools/release/pgo-profile.ts --sourcestamp engine/sourcestamp.txt");
    expect(run).toContain('echo "VIMMA_PGO_PROFILE=$profile" >> "$GITHUB_ENV"');
    const at = steps("build").indexOf(fetch);
    expect(at).toBeGreaterThan(index("build", "tools/upstream/firefox-source.sh"));
    expect(at).toBeLessThan(index("build", "npm run import"));
    expect(at).toBeLessThan(index("build", "surfer build"));
  });

  it("pins Rust to the verified source's toolchain list for VIMMA_PGO=use, before any mach call", () => {
    // Decision 18: rustc's LLVM must read the bootstrapped clang's bitcode at the LTO link.
    const pin = step("build", "Rust as Mozilla builds this Firefox");
    const run = String(pin.run);
    expect(run).toContain(
      "node tools/release/rust-toolchain.ts --toolchains engine/taskcluster/kinds/toolchain/rust.yml",
    );
    // rustup checks each component against the SHA-256 its channel manifest lists.
    expect(run).toContain('rustup toolchain install "$version" --profile minimal --no-self-update');
    expect(run).toContain('echo "RUSTUP_TOOLCHAIN=$version" >> "$GITHUB_ENV"');
    // The build must not fall back to the runner's stable if the pin did not take.
    expect(run).toMatch(/rustc --version[^\n]*\n[^\n]*"rustc \$version "/);
    expect(run).not.toMatch(/curl|wget|\| *(ba)?sh/);
    const at = steps("build").indexOf(pin);
    expect(at).toBeGreaterThan(index("build", "tools/upstream/firefox-source.sh"));
    expect(at).toBeLessThan(index("build", "npm run import"));
    expect(at).toBeLessThan(index("build", "surfer build"));
    // Other builds keep the runner's Rust: the job sets no toolchain of its own.
    expect(JSON.stringify(job("build").env)).not.toMatch(/RUSTUP_TOOLCHAIN|RUSTC|CARGO/);
    expect(steps("build").filter((s) => String(s.run ?? "").includes("RUSTUP_TOOLCHAIN="))).toEqual(
      [pin],
    );
    expect(run).toMatch(/\*\) echo "::error::[^\n]*exit 1/);
  });

  it("fails unless configure itself took the pinned Rust", () => {
    // The proxy on PATH and the rustc configure resolves could differ; the log says which ran.
    const check = step("build", "Configure used the pinned Rust");
    expect(check.if).toBe(PGO_ONLY);
    const run = String(check.run);
    expect(run).toContain("checking rustc version\\.\\.\\. ${RUSTUP_TOOLCHAIN}$");
    expect(run).toContain('"$LOG"');
    expect(run).toContain("exit 1");
    const at = steps("build").indexOf(check);
    expect(at).toBeGreaterThan(index("build", "surfer build"));
    expect(at).toBeLessThan(index("build", "npm run mochitest"));
  });

  it("every workflow that sets VIMMA_PGO pins Rust with rust-toolchain.ts", () => {
    const dir = new URL("../../.github/workflows/", import.meta.url);
    for (const name of readdirSync(dir)) {
      const text = readFileSync(new URL(name, dir), "utf8");
      if (/^\s*VIMMA_PGO:/m.test(text)) {
        expect(text, name).toContain("node tools/release/rust-toolchain.ts --toolchains");
      }
    }
  });

  it("MOZ_BUILD_DATE is set before the first mach call and never again", () => {
    const sets = steps("build").filter((s) => String(s.run ?? "").includes("MOZ_BUILD_DATE="));
    expect(sets).toHaveLength(1);
    const at = steps("build").indexOf(sets[0] as Step);
    expect(at).toBeLessThan(index("build", "surfer build"));
    expect(JSON.stringify(job("build").env)).not.toContain("MOZ_BUILD_DATE");
  });

  it("records the jar log from the package between the two packages, then checks the result", () => {
    const first = index("build", "./mach package");
    const jarlog = steps("build").indexOf(step("build", "Jar log from a start of the package"));
    const again = steps("build").indexOf(step("build", "Package again with the jar log"));
    const check = steps("build").indexOf(step("build", "Check the package"));
    expect([first, jarlog, again, check]).toEqual(
      [first, jarlog, again, check].sort((a, b) => a - b),
    );
    const run = String(step("build", "Jar log from a start of the package").run);
    // Under Xvfb, from the unpacked package, into the path `./mach package` reads (R3).
    expect(run).toMatch(/xvfb-run -a [^\n]*node tools\/release\/jarlog-run\.ts/);
    expect(run).toContain('--binary "$unpacked/vimma/vimma"');
    expect(run).toContain("--log engine/obj-x86_64-pc-linux-gnu/jarlog/en-US.log");
    const checks = String(step("build", "Check the package").run);
    expect(checks).toContain('pgo-checks.ts buildconfig --dir "$unpacked/vimma" --expect "$PGO"');
    expect(checks).toContain("pgo-checks.ts jar-order");
    expect(checks).toContain("tools/release/build-id.ts");
  });

  it("runs the whole mochitest suite on the build and expects it keyless", () => {
    const tests = step("build", "Mochitests on the full build");
    expect(String(tests.run)).toContain("npm run mochitest -- tests/browser/");
    expect(tests.env).toEqual({ VIMMA_EXPECT_SAFEBROWSING_KEY: "0" });
    expect(steps("build").indexOf(tests)).toBeGreaterThan(index("build", "surfer build"));
  });

  it("keeps the package and the figures as workflow artifacts, the figures even on failure", () => {
    const uploads = steps("build").filter((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(uploads.map((s) => s.with?.name)).toEqual([
      "pgo-trial-${{ env.PGO }}",
      "pgo-trial-${{ env.PGO }}-figures",
    ]);
    expect(uploads[1]?.if).toBe("always()");
    expect(step("build", "Figures").if).toBe("always()");
    expect(String(step("build", "Figures").run)).toContain(
      "tools/release/build-figures.ts summary",
    );
    expect(String(step("build", "Start the figures").run)).toContain(
      "tools/release/build-figures.ts sample",
    );
  });

  it("only a scheduled run that did not succeed reports, from a job that runs nothing from the repository", () => {
    const report = job("report");
    expect(report.needs).toBe("build");
    // A run stopped by timeout-minutes (a hung link) ends cancelled, which failure() misses.
    expect(oneLine(report.if)).toBe(
      "always() && github.event_name == 'schedule' && needs.build.result != 'success'",
    );
    expect(report.permissions).toEqual({ actions: "read", issues: "write" });
    expect((report.steps ?? []).map((s) => s.uses ?? "run")).toEqual(["run"]);
    expect(String(report.steps?.[0]?.run)).not.toMatch(/node |npm |npx |tools\//);
    expect([...JOBS.keys()]).toEqual(["build", "report"]);
  });
});
