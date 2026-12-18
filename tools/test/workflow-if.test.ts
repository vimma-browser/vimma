import { describe, expect, it } from "vitest";
import { conjuncts, evaluate, reads, runJobs } from "./workflow-if.ts";

// workflow-if.ts evaluates job conditions as GitHub documents them, so that a workflow test can
// say which jobs an event starts.
const CONTEXT = {
  github: { event_name: "schedule", ref: "refs/heads/main" },
  vars: { ON: "true" },
  needs: { a: { result: "success", outputs: { x: "1", empty: "" } } },
  status: { success: true, failure: false, cancelled: false },
};

describe("evaluate", () => {
  it.each([
    ["github.event_name == 'schedule'", true],
    ["github.event_name == 'SCHEDULE'", true],
    ["github.event_name != 'schedule'", false],
    ["vars.ON == 'true' && vars.MISSING == 'true'", false],
    ["vars.MISSING == ''", true],
    ["needs.a.outputs.empty != ''", false],
    ["needs.a.outputs.x == '1' && needs.a.outputs.x", "1"],
    ["needs.b.outputs.x || 'fallback'", "fallback"],
    ["!(vars.ON == 'true') || github.ref == 'refs/heads/main'", true],
    ["!cancelled() && success() && !failure() && always()", true],
    ["${{ needs.a.outputs.x }}", "1"],
    ["'it''s'", "it's"],
    ["startsWith(github.ref, 'refs/heads/')", true],
    ["startsWith(github.ref, 'REFS/HEADS/')", true],
    ["!startsWith(github.ref, 'refs/tags/')", true],
    ["startsWith(vars.MISSING, '')", true],
    ["startsWith(vars.MISSING, 'x')", false],
    // `!` binds tighter than `==` and `!=`: (!'true') != 'x' compares 0 with NaN.
    ["!vars.ON != 'x'", true],
    ["!vars.ON == false", true],
    // Function names and context paths match without case, as on GitHub.
    ["Always()", true],
    ["StartsWith(GITHUB.REF, 'refs/heads/')", true],
    ["!Cancelled() && Success()", true],
  ])("%s is %j", (expression, value) => {
    expect(evaluate(expression, CONTEXT)).toEqual(value);
  });

  it("refuses what it cannot read rather than guess", () => {
    expect(() => evaluate("contains(github.ref, 'main')", CONTEXT)).toThrow();
    expect(() => evaluate("vars.ON ==", CONTEXT)).toThrow();
    expect(() => evaluate("vars.ON 'x'", CONTEXT)).toThrow();
    expect(() => evaluate("startsWith(github.ref)", CONTEXT)).toThrow();
    expect(() => evaluate("always('x')", CONTEXT)).toThrow();
  });
});

describe("conjuncts", () => {
  it.each([
    ["a && b", ["a", "b"]],
    ["${{ !x() && (a || b) && c == 'd && e' }}", ["! x ( )", "( a || b )", "c == 'd && e'"]],
    ["a && b || c", ["a && b || c"]],
    ["!(a && b)", ["! ( a && b )"]],
    ["", []],
  ])("%s gives %j", (expression, parts) => {
    expect(conjuncts(expression)).toEqual(parts);
  });

  it("gives operands that evaluate reads", () => {
    const github = { github: { ref: "refs/tags/v1" } };
    const [guard] = conjuncts("!startsWith(github.ref, 'refs/tags/') && vars.X == 'y'");
    expect(evaluate(guard!, github)).toBe(false);
  });
});

describe("reads", () => {
  it("names the context paths and the functions an expression reads, not its literals", () => {
    expect([
      ...reads("${{ !cancelled() && startsWith(github.ref, 'x') && vars.A != true }}"),
    ]).toEqual(["cancelled()", "startswith()", "github.ref", "vars.a"]);
  });

  it("gives names in lower case, since GitHub matches them without case", () => {
    expect([...reads("Always() && StartsWith(GITHUB.Ref, 'x')")]).toEqual([
      "always()",
      "startswith()",
      "github.ref",
    ]);
  });
});

describe("runJobs", () => {
  const JOBS = new Map(
    Object.entries({
      first: { if: "vars.ON == 'true'" },
      second: { needs: "first", with: { id: "${{ needs.first.outputs.id }}" } },
      third: { needs: ["first", "second"], if: "!cancelled() && needs.second.result == 'skipped'" },
    }),
  );

  it("skips a job whose need was skipped, unless its condition names a status function", () => {
    const off = runJobs(JOBS, { github: {}, vars: {} });
    expect([...off].map(([id, j]) => [id, j.result])).toEqual([
      ["first", "skipped"],
      ["second", "skipped"],
      ["third", "success"],
    ]);
    const on = runJobs(JOBS, { github: {}, vars: { ON: "true" }, outputs: { first: { id: "7" } } });
    expect(on.get("second")).toEqual({ result: "success", with: { id: "7" } });
    expect(on.get("third")?.result).toBe("skipped");
  });

  it("knows a status function written in another case", () => {
    const jobs = new Map(
      Object.entries({
        first: { if: "vars.ON == 'true'" },
        second: { needs: "first", if: "Always()" },
      }),
    );
    expect(runJobs(jobs, { github: {}, vars: {} }).get("second")?.result).toBe("success");
  });

  it("ends a job as results says, and a cancelled job cancels the run", () => {
    const vars = { ON: "true" };
    const failed = runJobs(JOBS, { github: {}, vars, results: { first: "failure" } });
    expect([...failed].map(([, j]) => j.result)).toEqual(["failure", "skipped", "success"]);
    const stopped = runJobs(JOBS, { github: {}, vars, results: { first: "cancelled" } });
    expect([...stopped].map(([, j]) => j.result)).toEqual(["cancelled", "skipped", "skipped"]);
  });
});
