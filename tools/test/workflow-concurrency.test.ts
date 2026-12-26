import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { PR_TRIGGERS, concurrencyGroup, prConcurrencyProblem } from "./workflow-concurrency.ts";
import { triggers } from "./workflow-runners.ts";

// Every workflow a pull request triggers cancels the pull request's superseded run, and only
// that run (workflow-concurrency.ts; docs/runbook/ci-superseded-pull-request-runs.md, "Superseded
// pull request runs").
const dir = new URL("../../.github/workflows/", import.meta.url);
const workflows = readdirSync(dir)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((name) => ({ name, text: readFileSync(new URL(name, dir), "utf8") }));

/**
 * Workflows that let a superseded pull request run finish, each with its reason: "ordered" keeps
 * a group with cancel-in-progress: false, "no-group" has no group at all.
 */
const KEEPS_RUNS: Record<string, { keeps: "ordered" | "no-group"; reason: string }> = {
  // Its jobs take seconds and turn auto-merge on or leave a comment for the head they ran on, so
  // cancelling one saves nothing; its runs keep their order instead.
  "dependabot-automerge.yml": {
    keeps: "ordered",
    reason: "seconds-long runs that act on the pull request's merge state",
  },
  // A required check whose runs take seconds. Opening a pull request with labels fires opened and
  // labeled within a second; a group kept whichever run reached it last, which was not always the
  // newest-created, and cancelled the rest, and the ruleset then left the check unreported until
  // someone re-ran the cancelled run. A group with cancel-in-progress: false still cancels a
  // pending run that a newer one replaces, so it has no group at all.
  "key-guard.yml": {
    keeps: "no-group",
    reason:
      "a seconds-long required check that passes only on the labels of its own event and of the pull request when it runs",
  },
};

/**
 * @param on the `on:` block
 * @param concurrency the `concurrency:` block, or ""
 */
const synthetic = (on: string, concurrency: string) =>
  `name: t\non:\n${on}\npermissions: {}\n${concurrency}jobs:\n  a:\n    runs-on: ubuntu-24.04\n` +
  "    steps:\n      - run: true\n";

describe("pull request concurrency: the rule", () => {
  it("a workflow without a pull request trigger is not checked", () => {
    expect(prConcurrencyProblem(synthetic("  push:\n", ""))).toBeNull();
  });

  it("a pull request workflow needs a concurrency mapping", () => {
    expect(prConcurrencyProblem(synthetic("  pull_request:\n", ""))).toMatch(/no workflow-level/);
    expect(
      prConcurrencyProblem(synthetic("  pull_request:\n", "concurrency: t-${{ github.ref }}\n")),
    ).toMatch(/no workflow-level/);
  });

  it("the group must differ between pull requests", () => {
    const text = synthetic(
      "  pull_request:\n",
      "concurrency:\n  group: t\n  cancel-in-progress: true\n",
    );
    expect(prConcurrencyProblem(text)).toMatch(/no per-pull-request key/);
    const perWorkflow = synthetic(
      "  pull_request:\n",
      "concurrency:\n  group: t-${{ github.workflow }}\n  cancel-in-progress: true\n",
    );
    expect(prConcurrencyProblem(perWorkflow)).toMatch(/no per-pull-request key/);
  });

  it("a pull-request-only workflow may cancel with true", () => {
    for (const key of ["github.ref", "github.event.pull_request.number"]) {
      const text = synthetic(
        "  pull_request:\n",
        `concurrency:\n  group: t-\${{ ${key} }}\n  cancel-in-progress: true\n`,
      );
      expect(prConcurrencyProblem(text)).toBeNull();
    }
  });

  it("a key that is not unique per pull request, or not the bare value, fails", () => {
    for (const group of [
      "t-${{ github.head_ref }}", // a branch name: two forks can both use patch-1
      "t-${{ github.ref == 'x' && 'a' || 'b' }}", // constant per pull request
      "t-${{ github.ref_name }}",
    ]) {
      const text = synthetic(
        "  pull_request:\n",
        `concurrency:\n  group: ${JSON.stringify(group)}\n  cancel-in-progress: true\n`,
      );
      expect(prConcurrencyProblem(text)).toMatch(/no per-pull-request key/);
    }
  });

  it("pull_request_target needs the pull request number: its github.ref is the base branch", () => {
    const conc = (key: string) =>
      `concurrency:\n  group: t-\${{ ${key} }}\n  cancel-in-progress: true\n`;
    expect(prConcurrencyProblem(synthetic("  pull_request_target:\n", conc("github.ref")))).toMatch(
      /pull_request_target/,
    );
    expect(
      prConcurrencyProblem(
        synthetic("  pull_request_target:\n", conc("github.event.pull_request.number")),
      ),
    ).toBeNull();
  });

  it("a workflow with other triggers cancels pull request runs only", () => {
    const on =
      "  push:\n    branches: [main]\n  pull_request:\n  schedule:\n    - cron: '1 1 * * 1'\n";
    const conc = (cancel: string) =>
      `concurrency:\n  group: t-\${{ github.ref }}\n  cancel-in-progress: ${cancel}\n`;
    expect(prConcurrencyProblem(synthetic(on, conc("true")))).toMatch(
      /also cancels its push, schedule runs/,
    );
    expect(prConcurrencyProblem(synthetic(on, conc("false")))).toMatch(/not cancelled/);
    expect(
      prConcurrencyProblem(synthetic(on, conc("${{ github.event_name == 'pull_request' }}"))),
    ).toBeNull();
    expect(
      prConcurrencyProblem(synthetic(on, conc("${{ github.event_name != 'pull_request' }}"))),
    ).toMatch(/not cancelled/);
  });

  it("an allowlisted workflow keeps its runs, and only it", () => {
    const keep = synthetic(
      "  pull_request:\n",
      "concurrency:\n  group: t-${{ github.ref }}\n  cancel-in-progress: false\n",
    );
    expect(prConcurrencyProblem(keep, { keepsRuns: "ordered" })).toBeNull();
    expect(prConcurrencyProblem(keep)).toMatch(/not cancelled/);
    expect(prConcurrencyProblem(keep, { keepsRuns: "no-group" })).toMatch(/no concurrency group/);
  });

  it("only a no-group workflow may have no group, so that not even a pending run is replaced", () => {
    const none = synthetic("  pull_request:\n", "");
    expect(prConcurrencyProblem(none, { keepsRuns: "no-group" })).toBeNull();
    expect(prConcurrencyProblem(none, { keepsRuns: "ordered" })).toMatch(/no workflow-level/);
    expect(prConcurrencyProblem(none)).toMatch(/no workflow-level/);
    const cancels = synthetic(
      "  pull_request:\n",
      "concurrency:\n  group: t-${{ github.ref }}\n  cancel-in-progress: true\n",
    );
    expect(prConcurrencyProblem(cancels, { keepsRuns: "ordered" })).toMatch(/must keep its runs/);
    expect(prConcurrencyProblem(cancels, { keepsRuns: "no-group" })).toMatch(
      /no concurrency group/,
    );
  });
});

describe("pull request concurrency: this repository's workflows", () => {
  const prWorkflows = workflows.filter((w) => triggers(w.text).some((e) => PR_TRIGGERS.has(e)));

  it("finds the pull request workflows", () => {
    expect(prWorkflows.map((w) => w.name)).toEqual(
      expect.arrayContaining(["ci.yml", "codeql.yml", "e2e.yml", "semgrep.yml", "pkgbuild.yml"]),
    );
  });

  it.each(prWorkflows.map((w) => [w.name, w.text]))(
    "%s cancels superseded pull request runs, and only those",
    (name, text) => {
      expect(prConcurrencyProblem(text, { keepsRuns: KEEPS_RUNS[name]?.keeps })).toBeNull();
    },
  );

  it("every allowlisted workflow still exists and triggers on pull requests", () => {
    for (const name of Object.keys(KEEPS_RUNS))
      expect(prWorkflows.map((w) => w.name)).toContain(name);
  });

  // A heuristic over the literal text before the first expression: it fails closed on two
  // groups that only differ after it.
  it("no two workflows share a concurrency group", () => {
    const prefix = (group: string) => group.split("${{")[0];
    const prefixes = workflows
      .map((w) => concurrencyGroup(w.text))
      .filter((g) => g !== null)
      .map(prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});
