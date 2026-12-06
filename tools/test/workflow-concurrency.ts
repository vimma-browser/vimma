// Checks the concurrency of the workflows that pull requests trigger, for
// workflow-concurrency.test.ts. A new push to a pull request makes its running checks
// worthless, so each such workflow cancels the superseded run of the same pull request. Required
// checks belong to a commit, so the run of the newest head still reports every one of them. A
// push to main, a schedule, a manual run or a workflow_call never cancels a run in progress: those
// runs are the record of main and of the upstream autopilot, and none supersedes another.
import { parseWorkflow, triggers } from "./workflow-runners.ts";

/** Events whose runs belong to one pull request. */
export const PR_TRIGGERS = new Set(["pull_request", "pull_request_target"]);

/** The only cancel-in-progress a workflow with other triggers too may use. */
const PR_ONLY_CANCEL = /^\$\{\{\s*github\.event_name\s*==\s*'pull_request'\s*\}\}$/;

/**
 * A bare group key that differs between pull requests: refs/pull/<n>/merge, or the number. Not
 * github.head_ref, a branch name that two forks can share, and not an expression built on a key,
 * which can be constant.
 */
const PER_PR_KEY = /\$\{\{\s*github\.(?:ref|event\.pull_request\.number)\s*\}\}/;

/** On pull_request_target github.ref is the base branch, so only the number tells PRs apart. */
const PR_NUMBER_KEY = /\$\{\{\s*github\.event\.pull_request\.number\s*\}\}/;

const isMap = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * @param text a workflow file
 * @returns the workflow-level concurrency group, or null when there is none
 */
export function concurrencyGroup(text: string): string | null {
  const c = parseWorkflow(text).concurrency;
  if (typeof c === "string") return c;
  return isMap(c) && typeof c.group === "string" ? c.group : null;
}

/**
 * @param text a workflow file
 * @param options keepsRuns: the workflow lets a superseded pull request run finish, an
 *   allowlisted exception with its reason in the test: "ordered" with cancel-in-progress: false,
 *   so that its runs keep their order, or "no-group" with no group at all, so that not even a
 *   pending run is replaced by a newer one
 * @returns why the workflow's concurrency breaks the rule, or null
 */
export function prConcurrencyProblem(
  text: string,
  { keepsRuns }: { keepsRuns?: "ordered" | "no-group" } = {},
): string | null {
  const events = triggers(text);
  if (!events.some((e) => PR_TRIGGERS.has(e))) return null;
  const c = parseWorkflow(text).concurrency;
  // With no group no run is ever cancelled; a group with cancel-in-progress: false still
  // replaces a pending run with a newer one.
  if (keepsRuns === "no-group")
    return c === undefined ? null : "this workflow keeps every run: it has no concurrency group";
  if (!isMap(c)) return "no workflow-level concurrency mapping (group and cancel-in-progress)";
  if (typeof c.group !== "string") return "concurrency has no group";
  if (!PER_PR_KEY.test(c.group))
    return `group ${JSON.stringify(c.group)} has no per-pull-request key (github.ref)`;
  if (events.includes("pull_request_target") && !PR_NUMBER_KEY.test(c.group))
    return "a pull_request_target group needs github.event.pull_request.number";
  const cancel = c["cancel-in-progress"];
  if (keepsRuns === "ordered")
    return cancel === false ? null : "an allowlisted workflow must keep its runs";
  if (events.every((e) => PR_TRIGGERS.has(e)))
    return cancel === true || (typeof cancel === "string" && PR_ONLY_CANCEL.test(cancel))
      ? null
      : "superseded pull request runs are not cancelled";
  if (typeof cancel === "string" && PR_ONLY_CANCEL.test(cancel)) return null;
  return cancel === true
    ? `cancel-in-progress: true also cancels its ${events.filter((e) => !PR_TRIGGERS.has(e)).join(", ")} runs`
    : "superseded pull request runs are not cancelled";
}
