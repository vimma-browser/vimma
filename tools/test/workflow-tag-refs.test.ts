import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { conjuncts, evaluate, reads } from "./workflow-if.ts";
import { jobs, parseWorkflow } from "./workflow-runners.ts";
import type { Job } from "./workflow-types.ts";

// Spec nix-package, decision 13, and B26 in docs/security/14: every run on a release's tag shares
// that tag's Actions cache scope, so only the release path's jobs run on a tag's ref, and they
// use only actions that touch no cache. A job is kept off a tag's ref when one operand of its
// condition's outermost `&&`, reading only the event's name and the ref, is false there; or when
// every job it needs is kept off and its condition lets a skipped need skip it too. Everything
// this cannot read counts as able to run: the check fails closed.

const DIR = new URL("../../.github/workflows/", import.meta.url);

/** The jobs a published release runs on its tag, and their `failure` reports. */
const RELEASE_PATH: Record<string, string[]> = {
  "aur.yml": ["aur", "failure"],
  "flatpak.yml": ["release"],
  "homebrew.yml": ["start", "failure"],
  "nix.yml": ["check", "start", "failure"],
  "site-dispatch.yml": ["start"],
  "update-publish.yml": ["start", "failure"],
};

/** Actions that never save or restore an Actions cache, given the inputs NO_CACHE checks. */
const NO_CACHE_ACTIONS = new Set([
  "actions/checkout",
  "sigstore/cosign-installer",
  "actions/setup-node",
]);

/** Events whose runs never have a tag as their ref: a pull request's, or the default branch's. */
const NEVER_ON_A_TAG = new Set([
  "pull_request",
  "pull_request_target",
  "pull_request_review",
  "pull_request_review_comment",
  "merge_group",
  "issue_comment",
  "issues",
  "discussion",
  "discussion_comment",
  "schedule",
  "workflow_run",
  "repository_dispatch",
]);

/** What an operand may read to be judged here: the event and the ref, nothing a run chooses. */
const REF_READS = new Set([
  "github.event_name",
  "github.ref",
  "github.ref_type",
  "github.ref_name",
  "startswith()",
]);

/** Tags whose names a guard must not depend on: an operand keeps a job off only on all of them. */
const TAGS = ["v1.2.3", "main", "x", "refs/heads/main"].map((name) => ({
  ref: `refs/tags/${name}`,
  ref_type: "tag",
  ref_name: name,
}));

type Workflows = Map<string, { on: unknown; jobs: Map<string, Job> }>;

function load(files: Record<string, string>): Workflows {
  const out: Workflows = new Map();
  for (const [name, text] of Object.entries(files)) {
    out.set(name, { on: parseWorkflow(text).on, jobs: jobs(text) as Map<string, Job> });
  }
  return out;
}

/** The events of a workflow's own `on:` whose runs can have a tag as their ref. */
function ownTagEvents(on: unknown): string[] {
  const map: Record<string, unknown> =
    typeof on === "string"
      ? { [on]: null }
      : Array.isArray(on)
        ? Object.fromEntries(on.map((e: string) => [e, null]))
        : (on as Record<string, unknown>);
  return Object.entries(map)
    .filter(([event, filters]) => {
      if (event === "workflow_call" || NEVER_ON_A_TAG.has(event)) return false;
      if (event !== "push") return true;
      // A push filtered by branches alone never runs for a tag; any other push can.
      const f = (filters ?? {}) as Record<string, unknown>;
      const branchesOnly =
        ("branches" in f || "branches-ignore" in f) && !("tags" in f || "tags-ignore" in f);
      return !branchesOnly;
    })
    .map(([event]) => event);
}

/** Whether an operand alone keeps a run of `event` on a tag's ref from starting the job. */
function operandKeepsOff(operand: string, event: string) {
  if (![...reads(operand)].every((r) => REF_READS.has(r))) return false;
  return TAGS.every((tag) => !evaluate(operand, { github: { event_name: event, ...tag } }));
}

/**
 * Whether a job whose needs were all skipped is skipped too: under GitHub's implicit
 * `success()`, or an outermost `success()` operand; under an outermost `failure()` operand only
 * when no job it depends on, directly or through other jobs, could run and fail.
 */
function skippedNeedSkips(condition: string, ancestorsOff: boolean) {
  const r = reads(condition);
  const status = ["success()", "failure()", "cancelled()", "always()"].filter((f) => r.has(f));
  if (status.length === 0) return true;
  const parts = conjuncts(condition);
  const lower = parts.map((p) => p.toLowerCase());
  return lower.includes("success ( )") || (ancestorsOff && lower.includes("failure ( )"));
}

/** For each job, whether a run of `event` on a tag's ref can start it. */
function startsOnATag(all: Map<string, Job>, event: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const needsOf = (id: string) => {
    const job = all.get(id);
    if (!job) throw new Error(`no job ${id}`);
    return [job.needs ?? []].flat().map(String);
  };
  const ancestors = (id: string, seen = new Set<string>()): Set<string> => {
    for (const n of needsOf(id)) if (!seen.has(n)) ancestors(n, seen.add(n));
    return seen;
  };
  const visit = (id: string): boolean => {
    const known = out.get(id);
    if (known !== undefined) return known;
    const job = all.get(id)!;
    const condition = job.if === undefined ? "" : String(job.if);
    const needs = needsOf(id);
    const keptOff =
      (condition !== "" && conjuncts(condition).some((c) => operandKeepsOff(c, event))) ||
      (needs.length > 0 &&
        needs.every((n) => !visit(n)) &&
        skippedNeedSkips(
          condition,
          [...ancestors(id)].every((a) => !visit(a)),
        ));
    out.set(id, !keptOff);
    return !keptOff;
  };
  for (const id of all.keys()) visit(id);
  return out;
}

const localCall = (uses: unknown) =>
  typeof uses === "string" && uses.startsWith("./.github/workflows/")
    ? uses.slice("./.github/workflows/".length)
    : null;

/** Each workflow's events that run it on a tag's ref, a called workflow's callers' included. */
function tagEvents(workflows: Workflows): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const [name, w] of workflows) out.set(name, new Set(ownTagEvents(w.on)));
  // A called workflow runs with its caller's event; repeat until nothing more is reached.
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, w] of workflows) {
      for (const event of out.get(name)!) {
        const starts = startsOnATag(w.jobs, event);
        for (const [id, job] of w.jobs) {
          const called = localCall(job.uses);
          if (!called || !starts.get(id)) continue;
          const set = out.get(called);
          if (!set) throw new Error(`${name} ${id} calls ${called}, which is not a workflow here`);
          if (!set.has(event)) {
            set.add(event);
            changed = true;
          }
        }
      }
    }
  }
  return out;
}

/** "file job (event)" for every job a run on a tag's ref can start. */
function jobsOnATag(workflows: Workflows): string[] {
  const events = tagEvents(workflows);
  const found: string[] = [];
  for (const [name, w] of workflows) {
    for (const event of events.get(name)!) {
      for (const [id, on] of startsOnATag(w.jobs, event))
        if (on) found.push(`${name} ${id} (${event})`);
    }
  }
  return found;
}

const offThePath = (found: string[]) =>
  found.filter((f) => {
    const [file, id] = f.split(" ");
    return !RELEASE_PATH[file!]?.includes(id!);
  });

/** Why a job's actions could touch the Actions cache; empty when they cannot. */
function cacheUse(job: Job): string[] {
  if (job.uses !== undefined) return [`calls ${String(job.uses)}`];
  const problems: string[] = [];
  for (const step of job.steps ?? []) {
    if (step.uses === undefined) continue;
    const action = String(step.uses).split("@")[0]!;
    if (!NO_CACHE_ACTIONS.has(action)) problems.push(`uses ${action}`);
    if (action === "actions/setup-node") {
      if (step.with?.["package-manager-cache"] !== false)
        problems.push("setup-node without package-manager-cache: false");
      if (step.with && "cache" in step.with) problems.push("setup-node with cache:");
    }
  }
  return problems;
}

/**
 * The release-path jobs that may install or run Nix, and why: Nix's installer starts a root daemon
 * and a nixpkgs closure from cache.nixos.org runs on the runner, code that no review here covers.
 * Only nix.yml's check job, which holds a read-only token, no environment and no secret, builds
 * the release's package before its push (spec nix-package, decision 13).
 */
const RUNS_NIX = new Set(["nix.yml check"]);

/** A step that installs Nix, runs one of its commands, or runs a script that does. */
const NIX_STEP =
  /install-nix|nix-smoke\.sh|\bnix-(?:build|store|instantiate|shell|env|channel|collect-garbage)\b|\bnix (?:build|develop|eval|flake|profile|run|shell|store)\b|nixos\.org|cachix/;

/** Why a job's steps run Nix; empty when they do not. */
function nixUse(job: Job): string[] {
  const out: string[] = [];
  for (const step of job.steps ?? []) {
    const text = [step.run, step.uses]
      .filter((v) => v !== undefined)
      .map(String)
      .join("\n");
    const m = NIX_STEP.exec(text);
    if (m) out.push(`${step.name ?? String(step.uses ?? "a step")}: ${m[0]}`);
  }
  return out;
}

const REPO = load(
  Object.fromEntries(
    readdirSync(DIR)
      .filter((f) => /\.ya?ml$/.test(f))
      .map((f) => [f, readFileSync(new URL(f, DIR), "utf8")]),
  ),
);

describe("the tag-ref guard over this repository's workflows", () => {
  it("a job that a release event or a dispatch on a tag can start is on the release path", () => {
    expect(offThePath(jobsOnATag(REPO))).toEqual([]);
  });

  it("a release-path job uses only actions that touch no cache, with their cache inputs off", () => {
    const problems: string[] = [];
    for (const [file, ids] of Object.entries(RELEASE_PATH)) {
      for (const id of ids) {
        const job = REPO.get(file)?.jobs.get(id);
        if (!job) problems.push(`${file} has no job ${id}`);
        else for (const p of cacheUse(job)) problems.push(`${file} ${id}: ${p}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("only nix.yml's check job runs Nix on a tag's ref, with a read-only token and no secret", () => {
    const problems: string[] = [];
    for (const found of jobsOnATag(REPO)) {
      const [file, id] = found.split(" ") as [string, string];
      const job = REPO.get(file)!.jobs.get(id)!;
      const uses = nixUse(job);
      if (uses.length === 0) continue;
      if (!RUNS_NIX.has(`${file} ${id}`)) problems.push(`${found}: ${uses.join(", ")}`);
    }
    for (const key of RUNS_NIX) {
      const [file, id] = key.split(" ") as [string, string];
      const job = REPO.get(file)?.jobs.get(id);
      if (!job) {
        problems.push(`${file} has no job ${id}`);
        continue;
      }
      if (nixUse(job).length === 0) problems.push(`${key} runs no Nix: drop it from RUNS_NIX`);
      if (JSON.stringify(job.permissions) !== JSON.stringify({ contents: "read" }))
        problems.push(`${key}: permissions ${JSON.stringify(job.permissions)}`);
      if (job.environment !== undefined) problems.push(`${key}: an environment`);
      if (/\bsecrets\./.test(JSON.stringify(job))) problems.push(`${key}: reads a secret`);
    }
    expect(problems).toEqual([]);
  });

  it("every release-path job runs on a published release's tag", () => {
    const found = jobsOnATag(REPO);
    for (const [file, ids] of Object.entries(RELEASE_PATH)) {
      for (const id of ids) expect(found, `${file} ${id}`).toContain(`${file} ${id} (release)`);
    }
  });
});

describe("the tag-ref check itself", () => {
  const GUARD = "!startsWith(github.ref, 'refs/tags/')";
  const check = (yaml: string, extra: Record<string, string> = {}) =>
    offThePath(jobsOnATag(load({ "t.yml": yaml, ...extra })));

  it("finds an unguarded job that a dispatch can start, and passes it once guarded", () => {
    const open = "on: workflow_dispatch\njobs:\n  a:\n    runs-on: x\n";
    expect(check(open)).toEqual(["t.yml a (workflow_dispatch)"]);
    expect(check(`on: workflow_dispatch\njobs:\n  a:\n    if: \${{ ${GUARD} }}\n`)).toEqual([]);
    expect(
      check(`on: workflow_dispatch\njobs:\n  a:\n    if: "github.ref == 'refs/heads/main'"\n`),
    ).toEqual([]);
  });

  it("a guard that a tag passes, or that sits under ||, keeps nothing off", () => {
    for (const condition of [
      "!startsWith(github.ref, 'refs/heads/refs/tags/')",
      "github.ref_name != 'main'",
      "github.ref_name == 'main'",
      "!startsWith(github.ref, 'refs/tags/v')",
      "github.ref != 'refs/tags/v1.2.3'",
      `${GUARD} || vars.X == 'true'`,
      `vars.X == 'true'`,
      `!(${GUARD} && vars.X == 'true')`,
      "!github.ref_type != 'x'",
    ]) {
      expect(
        check(`on: workflow_dispatch\njobs:\n  a:\n    if: "${condition}"\n`),
        condition,
      ).toEqual(["t.yml a (workflow_dispatch)"]);
    }
  });

  it("a dependent job is kept off only when a skipped need skips it", () => {
    const yaml = (condition: string) =>
      `on: workflow_dispatch\njobs:\n  a:\n    if: "${GUARD}"\n  b:\n    needs: a\n${condition ? `    if: "${condition}"\n` : ""}`;
    expect(check(yaml(""))).toEqual([]);
    expect(check(yaml("failure() && vars.X != ''"))).toEqual([]);
    expect(check(yaml("!cancelled()"))).toEqual(["t.yml b (workflow_dispatch)"]);
    expect(check(yaml("Always()"))).toEqual(["t.yml b (workflow_dispatch)"]);
    expect(check(yaml("!Cancelled()"))).toEqual(["t.yml b (workflow_dispatch)"]);
    expect(check(yaml("always() && vars.X == 'true'"))).toEqual(["t.yml b (workflow_dispatch)"]);
    expect(check(yaml("failure() || vars.X == 'true'"))).toEqual(["t.yml b (workflow_dispatch)"]);
    // failure() reads every job it depends on, through other jobs too, not only its needs.
    const chain = `on: workflow_dispatch\njobs:\n  a:\n    runs-on: x\n  b:\n    needs: a\n    if: "${GUARD}"\n  c:\n    needs: b\n    if: "failure()"\n`;
    expect(check(chain)).toEqual(["t.yml a (workflow_dispatch)", "t.yml c (workflow_dispatch)"]);
  });

  it("counts a release, a tag push and a called workflow's caller, not a branch push or a PR", () => {
    const job = "jobs:\n  a:\n    runs-on: x\n";
    expect(check(`on: release\n${job}`)).toEqual(["t.yml a (release)"]);
    expect(check(`on:\n  push:\n    tags: ['v*']\n${job}`)).toEqual(["t.yml a (push)"]);
    expect(check(`on:\n  push:\n    paths: ['x']\n${job}`)).toEqual(["t.yml a (push)"]);
    expect(check(`on:\n  push:\n    branches: [main]\n${job}`)).toEqual([]);
    expect(check(`on: [pull_request, schedule]\n${job}`)).toEqual([]);
    const caller = "on: workflow_dispatch\njobs:\n  c:\n    uses: ./.github/workflows/t.yml\n";
    const called = `on: workflow_call\n${job}`;
    expect(check(called, { "caller.yml": caller }).sort()).toEqual([
      "caller.yml c (workflow_dispatch)",
      "t.yml a (workflow_dispatch)",
    ]);
    const guarded = `on: workflow_dispatch\njobs:\n  c:\n    if: "${GUARD}"\n    uses: ./.github/workflows/t.yml\n`;
    expect(check(called, { "caller.yml": guarded })).toEqual([]);
  });

  it("finds a step that installs or runs Nix", () => {
    const job = (steps: string) =>
      load({ "t.yml": `on: release\njobs:\n  a:\n    steps:\n${steps}` })
        .get("t.yml")!
        .jobs.get("a")!;
    // One step's text a line, each of which installs or runs Nix.
    const nixRuns = `tools/package/install-nix.sh
tools/package/nix-smoke.sh vimma.nix
nix-build -A vimma
nix-store --add-fixed sha256 x
nix build .#vimma
nix flake update
curl -fLO https://releases.nixos.org/nix/nix-2.35.6/install`.split("\n");
    for (const run of nixRuns) {
      expect(nixUse(job(`      - run: ${run}\n`)), run).not.toEqual([]);
    }
    expect(nixUse(job("      - uses: cachix/install-nix-action@x\n"))).not.toEqual([]);
    for (const run of ["echo vimma.nix", "sha256sum -c SHA256SUMS", "git clone x nix"]) {
      expect(nixUse(job(`      - run: ${run}\n`)), run).toEqual([]);
    }
  });

  it("refuses an action that can use the cache on the release path", () => {
    const job = (steps: string) =>
      load({ "t.yml": `on: release\njobs:\n  a:\n    steps:\n${steps}` })
        .get("t.yml")!
        .jobs.get("a")!;
    expect(
      cacheUse(
        job("      - uses: actions/checkout@x\n      - uses: sigstore/cosign-installer@y\n"),
      ),
    ).toEqual([]);
    expect(
      cacheUse(
        job(
          "      - uses: actions/setup-node@x\n        with:\n          package-manager-cache: false\n",
        ),
      ),
    ).toEqual([]);
    expect(cacheUse(job("      - uses: actions/setup-node@x\n"))).toEqual([
      "setup-node without package-manager-cache: false",
    ]);
    expect(
      cacheUse(
        job(
          "      - uses: actions/setup-node@x\n        with:\n          package-manager-cache: false\n          cache: npm\n",
        ),
      ),
    ).toEqual(["setup-node with cache:"]);
    expect(cacheUse(job("      - uses: actions/cache@x\n"))).toEqual(["uses actions/cache"]);
  });
});
