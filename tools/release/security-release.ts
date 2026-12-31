#!/usr/bin/env node
/**
 * A merged Firefox security bump releases itself (spec firefox-versions, decisions 11 to 15;
 * ADR-020; docs/security/10-firefox-updates.md G11 and G12). Run by the `security-release` job of
 * release-please.yml on every push to `main`: when the pushed commit is the squash merge of the
 * upstream autopilot's PR labelled `security`, the open release PR is set to auto-merge, pinned
 * to its current head commit. GitHub then merges it once the `main` ruleset is satisfied; the
 * merge is made as RELEASE_PLEASE_TOKEN's user, so its push starts release-please.yml, which
 * tags and creates the (draft) release.
 *
 * `decide()` is pure: every check of decision 12 on the API responses `gather()` reads. Any
 * failed check is a notice and a green exit, so an ordinary push to `main` never fails the run;
 * the one failure is a missing RELEASE_PLEASE_TOKEN while AUTO_SECURITY_RELEASE is on, because
 * the switch is then on and the chain silently cannot run.
 *
 * Environment: AUTO_SECURITY_RELEASE, RELEASE_TOKEN (RELEASE_PLEASE_TOKEN), and Actions'
 * GITHUB_REPOSITORY, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_SHA. Needs `gh`. Node built-ins only.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const REPOSITORY = "vimma-browser/vimma";
export const RELEASE_BRANCH = "release-please--branches--main";
/** The autopilot's squash subject (tools/upstream/autopilot-body.ts prTitle). */
const BUMP_SUBJECT = /^upstream: firefox (\d+(?:\.\d+)+)(?: |$)/;
/** release-please's PR title with `include-component-in-tag` off. */
const RELEASE_TITLE = /^chore\(main\): release \d+\.\d+\.\d+$/;
const SHA = /^[0-9a-f]{40}$/;

type Label = { name: string };
type Ref = { ref: string; sha?: string; repo?: { full_name: string } | null };
type Pull = {
  number: number;
  state?: string;
  merged_at?: string | null;
  title?: string;
  draft?: boolean | null;
  base: Ref;
  head: Ref;
  labels: Label[];
  user?: { login: string };
};
type Input = {
  enabled: string | undefined;
  hasToken: boolean;
  repository: string | undefined;
  event: string | undefined;
  ref: string | undefined;
  sha: string | undefined;
  subject?: string;
  bumpPulls?: Pull[];
  releasePulls?: Pull[];
  user?: { login: string };
  compare?: { status?: string };
  releases?: unknown[];
};
type Merge = { action: "merge"; release: number; head: string; bump: number; ready: boolean };
type Decision = Merge | { action: "skip"; reason: string } | { action: "fail"; reason: string };

const skip = (reason: string): Decision => ({ action: "skip", reason });

const hasLabel = (pull: Pull, name: string) => pull.labels.some((l) => l.name === name);

/**
 * Whether the run's own context allows the job at all; checked before any API call.
 * @returns a skip or fail, or null to go on
 */
function gate(input: Input): Decision | null {
  if (input.enabled !== "true") return skip("AUTO_SECURITY_RELEASE is not true");
  if (input.repository !== REPOSITORY)
    return skip(`repository ${input.repository} is not ${REPOSITORY}`);
  if (input.event !== "push") return skip(`event ${input.event} is not a push`);
  if (input.ref !== "refs/heads/main") return skip(`ref ${input.ref} is not refs/heads/main`);
  if (!input.hasToken) {
    return {
      action: "fail",
      reason:
        "AUTO_SECURITY_RELEASE is on but RELEASE_PLEASE_TOKEN is not set (docs/runbook/ci-releases.md, Releases)",
    };
  }
  return null;
}

/**
 * Every check of decision 12; all must hold for a merge.
 */
export function decide(input: Input): Decision {
  const stop = gate(input);
  if (stop) return stop;

  const version = BUMP_SUBJECT.exec(input.subject ?? "")?.[1];
  if (!version) return skip(`commit subject "${input.subject}" is not an upstream: firefox bump`);

  const bumps = input.bumpPulls ?? [];
  if (bumps.length !== 1) return skip(`the commit belongs to ${bumps.length} PRs, not exactly one`);
  const bump = bumps[0] as Pull;
  if (!bump.merged_at) return skip(`bump PR #${bump.number} is not merged`);
  if (bump.base.ref !== "main") return skip(`bump PR #${bump.number}'s base is not main`);
  if (bump.head.ref !== `upstream/firefox-${version}` || bump.head.repo?.full_name !== REPOSITORY) {
    return skip(`bump PR #${bump.number} is not from ${REPOSITORY}'s upstream/firefox-${version}`);
  }
  if (!hasLabel(bump, "upstream")) return skip(`bump PR #${bump.number} has no upstream label`);
  if (!hasLabel(bump, "security")) return skip(`bump PR #${bump.number} has no security label`);

  const releases = input.releasePulls ?? [];
  if (releases.length !== 1) return skip(`${releases.length} open release PRs, not exactly one`);
  const release = releases[0] as Pull;
  const author = input.user?.login;
  const problem =
    release.state !== "open"
      ? "is not open"
      : release.head.ref !== RELEASE_BRANCH || release.head.repo?.full_name !== REPOSITORY
        ? `is not from ${REPOSITORY}'s ${RELEASE_BRANCH}`
        : release.base.ref !== "main"
          ? "is not based on main"
          : !hasLabel(release, "autorelease: pending")
            ? "has no autorelease: pending label"
            : !RELEASE_TITLE.test(release.title ?? "")
              ? `title "${release.title}" is not a release title`
              : !author || release.user?.login !== author
                ? `author ${release.user?.login} is not RELEASE_PLEASE_TOKEN's user ${author}`
                : !SHA.test(release.head.sha ?? "")
                  ? "has no head commit"
                  : null;
  if (problem) return skip(`release PR #${release.number} ${problem}`);

  const status = input.compare?.status;
  if (status !== "ahead" && status !== "identical") {
    return skip(`release PR #${release.number} does not contain ${input.sha} (${status})`);
  }
  if ((input.releases ?? []).length === 0) {
    return skip("no first release exists yet; the runbook has a person merge it");
  }
  return {
    action: "merge",
    release: release.number,
    head: release.head.sha as string,
    bump: bump.number,
    // Issue #443: release-please opens the release PR as a draft, and GitHub never merges a
    // draft, auto-merge or not. Marking it ready starts its full required checks.
    ready: release.draft === true,
  };
}

/**
 * The slow required checks a draft's run skips (e2e.yml, semgrep.yml; issue #443). Semgrep's
 * reports a skipped success; since issue #2005 the mochitest check runs on a draft and fails,
 * which is not a skip, so only Semgrep's is waited for in practice, and the draft's mochitest
 * failure holds the merge until the ready run's Linux suites end. CodeQL's are left out: its
 * draft run uploads no analysis, which the ruleset's code scanning rule holds the merge on by
 * itself.
 */
export const SLOW_CHECKS = [
  "mochitest (artifact build)",
  "semgrep (javascript, typescript, rust, secrets, github-actions)",
];

/**
 * Whether the run that "ready for review" started has replaced the draft run's skipped
 * successes on the head: the newest check run of each slow check is not a skip. Until then,
 * auto-merge could take the skips for passes.
 * @param runs the head commit's check runs
 */
export function slowChecksStarted(
  runs: { id: number; name: string; status?: string; conclusion?: string | null }[],
) {
  return SLOW_CHECKS.every((name) => {
    const newest = runs
      .filter((r) => r.name === name)
      .reduce((a, r) => (a && a.id > r.id ? a : r), null as (typeof runs)[number] | null);
    return newest !== null && newest.conclusion !== "skipped";
  });
}

/**
 * The `gh` calls that carry out a merge decision, in order: mark a draft release PR ready for
 * review, set it to auto-merge pinned to the head `decide()` checked, and comment on the bump.
 * The ready_for_review event comes from RELEASE_PLEASE_TOKEN's user, so it starts the checks
 * that a draft skipped. The CLI below sets auto-merge only once `slowChecksStarted()` holds, and
 * the code scanning rule holds the merge until CodeQL has uploaded for that head
 * (docs/security/10-firefox-updates.md G11).
 */
export function commands({ release, head, bump, ready }: Merge): string[][] {
  const pr = ["--repo", REPOSITORY];
  const body =
    `Security bump merged: release PR #${release} is set to auto-merge at ${head} and merges ` +
    "when its required checks pass (spec firefox-versions; AUTO_SECURITY_RELEASE).";
  return [
    ...(ready ? [["pr", "ready", String(release), ...pr]] : []),
    // --match-head-commit: GitHub refuses if the branch moved since the checks above; later
    // pushes by release-please keep auto-merge on (decision 14).
    ["pr", "merge", String(release), ...pr, "--auto", "--squash", "--match-head-commit", head],
    ["pr", "comment", String(bump), ...pr, "--body", body],
  ];
}

/**
 * Reads what `decide()` needs. Asks nothing when the run's context already rules the job out.
 * @param api a GET of the REST API, with RELEASE_PLEASE_TOKEN
 */
export async function gather(
  env: Record<string, string | undefined>,
  api: (path: string, jq?: string) => Promise<any>,
): Promise<Input> {
  const input: Input = {
    enabled: env.AUTO_SECURITY_RELEASE,
    hasToken: Boolean(env.RELEASE_TOKEN),
    repository: env.GITHUB_REPOSITORY,
    event: env.GITHUB_EVENT_NAME,
    ref: env.GITHUB_REF,
    sha: env.GITHUB_SHA,
  };
  if (gate(input) || !SHA.test(input.sha ?? "")) return input;
  const repo = `repos/${REPOSITORY}`;
  // A commit's and a comparison's replies carry every changed file's patch, and a release its
  // notes: only the fields decide() reads are asked for, so a large change keeps them small.
  const commit = await api(`${repo}/commits/${input.sha}`, "{commit: {message: .commit.message}}");
  input.subject = String(commit?.commit?.message ?? "").split("\n")[0] ?? "";
  if (!BUMP_SUBJECT.test(input.subject)) return input;
  input.bumpPulls = await api(`${repo}/commits/${input.sha}/pulls`);
  const owner = REPOSITORY.split("/")[0];
  const head = encodeURIComponent(`${owner}:${RELEASE_BRANCH}`);
  input.releasePulls = await api(`${repo}/pulls?state=open&base=main&head=${head}`);
  input.user = await api("user");
  const releaseHead = input.releasePulls?.[0]?.head?.sha;
  if (input.releasePulls?.length === 1 && SHA.test(releaseHead ?? "")) {
    input.compare = await api(`${repo}/compare/${input.sha}...${releaseHead}`, "{status}");
  }
  input.releases = await api(`${repo}/releases?per_page=1`, "[.[] | {tag_name}]");
  return input;
}

/**
 * Runs gh with `env`. The explicit buffer is a backstop above any reply the filters leave:
 * execFileSync reads 1 MiB by default, and the commit of a large squash merge once overflowed
 * it (spawnSync gh ENOBUFS).
 */
export function ghRunner(env: Record<string, string | undefined>) {
  return (args: string[]) =>
    execFileSync("gh", args, { env, encoding: "utf8", maxBuffer: 64 << 20 });
}

/**
 * `gh api` on `path`, parsed. `jq` trims the reply to the fields the caller reads; it must
 * yield an object or an array, which gh prints as JSON.
 */
export function ghApi(gh: (args: string[]) => string) {
  return async (path: string, jq?: string) =>
    JSON.parse(gh(["api", path, ...(jq ? ["--jq", jq] : [])]));
}

/* c8 ignore start: the CLI around the tested functions, exercised by the dry run */
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = { ...process.env, GH_TOKEN: process.env.RELEASE_TOKEN ?? "" };
  const gh = ghRunner(env);
  const api = ghApi(gh);
  /**
   * Polls the head's check runs for up to 3 minutes (the job has 5). On a timeout the job fails
   * before auto-merge is set: the release PR is ready, and a person merges it once green.
   */
  const waitForSlowChecks = async (head: string) => {
    const path = `repos/${REPOSITORY}/commits/${head}/check-runs?per_page=100`;
    for (let i = 0; i < 18; i++) {
      const jq = "{check_runs: [.check_runs[]? | {id, name, status, conclusion}]}";
      if (slowChecksStarted((await api(path, jq)).check_runs ?? [])) return;
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
    console.log(`::error::The checks of the ready release PR did not start on ${head} in 3 min`);
    process.exit(1);
  };
  const decision = decide(await gather(process.env, api));
  if (decision.action === "fail") {
    console.log(`::error::${decision.reason}`);
    process.exit(1);
  }
  if (decision.action === "skip") {
    console.log(`::notice::No security release: ${decision.reason}`);
    process.exit(0);
  }
  const { release, head, bump } = decision;
  for (const args of commands(decision)) {
    if (decision.ready && args[1] === "merge") await waitForSlowChecks(head);
    gh(args);
  }
  const summary = `#${bump} merged: release PR #${release} set to auto-merge at ${head}`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import("node:fs");
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
}
/* c8 ignore stop */
