// docs/specs/agent-one-question.md, delivery 7: the start question's second line (behaviours 1
// and 2, decisions 1 and 2), what the notice after `a` says, and which notices the mode
// `start` leaves out (decision 20).
import { describe, test, expect } from "vitest";
import {
  grantNotice,
  planNotice,
  questionLine,
  quietInMode,
  startNote,
} from "../src/agent/agent-prompt.ts";
import { PLAN_TOOL } from "../src/agent/agent-plan.ts";

const label = { client: "claude-code" };
const open = {
  tool: "vimma_open",
  label,
  what: { url: "https://shop.example/", host: "shop.example" },
};
const text = (parts: { text: string }[]) => parts.map((p) => p.text).join("");

describe("the start question's second line", () => {
  test("the first question states what a grant allows and what an agent never does", () => {
    const line = questionLine(
      { ...open, start: { mode: "start", tokens: [] } },
      { grantMinutes: 0 },
    );
    expect(line.note).toBe(
      "It may then browse, click, fill and send forms, open new sites, download and save files " +
        "without asking, until it quits. It never pays and never types a password or card number: it stops and leaves " +
        "those to you.",
    );
    // The first line is the call, as before.
    expect(text(line.parts)).toBe("◇ claude-code wants vimma_open: https://shop.example/");
    // A later question has no second line.
    expect(questionLine(open, { grantMinutes: 0 }).note).toBeUndefined();
  });

  test("a grant of minutes says how long", () => {
    expect(startNote({ mode: "start", tokens: [] }, 15)).toContain("without asking, for 15 min.");
  });

  test("in the mode sends it says what still asks", () => {
    expect(startNote({ mode: "sends", tokens: [] }, 0)).toBe(
      "It may then browse, click, fill, download and save files without asking, until it quits; a form " +
        "with text or personal details and each new site still ask. It never pays and never types a password " +
        "or card number: it stops and leaves those to you.",
    );
  });

  test("the start question names the token services, three at most", () => {
    expect(startNote({ mode: "start", tokens: ["github"] }, 0)).toMatch(
      / It may read with your tokens: github$/,
    );
    expect(startNote({ mode: "start", tokens: ["github", "linear", "sentry"] }, 0)).toMatch(
      / It may read with your tokens: github, linear, sentry$/,
    );
    expect(
      startNote({ mode: "start", tokens: ["github", "linear", "sentry", "jira", "notion"] }, 0),
    ).toMatch(/ It may read with your tokens: github, linear, sentry \+ 2 more$/);
  });

  // agent-one-question decision 7 (M128): a token service whose writes the start question's `a`
  // lets run under the grant is named as writing too, so that `a` is never given to a "read".
  test("it names the token services whose writes run under the grant", () => {
    expect(
      startNote({ mode: "start", tokens: ["github", "linear"], writes: ["github"] }, 0),
    ).toMatch(/ It may read with your tokens: github, linear, and change things through github$/);
    expect(
      startNote({ mode: "start", tokens: ["a", "b", "c", "d"], writes: ["a", "c"] }, 0),
    ).toMatch(/ It may read with your tokens: a, b, c \+ 1 more, and change things through a, c$/);
  });

  test("a service's name is shown as plain text on one line", () => {
    expect(startNote({ mode: "start", tokens: ["git\u202ehub\nx"] }, 0)).toMatch(
      /tokens: git hub x$/,
    );
  });

  test("the start question quotes a plan's task as the agent's claim, with the second line", () => {
    const line = questionLine(
      {
        tool: PLAN_TOOL,
        label,
        what: { plan: true, task: "Buy oat drink", sites: ["k-ruoka.fi"], granted: false },
        start: { mode: "start", tokens: [] },
      },
      { grantMinutes: 0 },
    );
    expect(text(line.parts)).toContain('its task, in its own words: "Buy oat drink"');
    expect(line.note).toMatch(/^It may then browse/);
  });

  test("the notice after a on the start question carries the second line", () => {
    const q = { ...open, start: { mode: "start" as const, tokens: ["github"] } };
    expect(grantNotice(q, { minutes: Infinity, capped: false }, 0, "ctrl+b shift+a")).toBe(
      "claude-code may use the agent workspace until it quits (ctrl+b shift+a ends it). " +
        startNote(q.start, 0),
    );
    const plan = {
      tool: PLAN_TOOL,
      label,
      what: { plan: true, task: "t", sites: ["shop.example"] },
      start: q.start,
    };
    expect(planNotice(plan, { minutes: Infinity, capped: false }, 0, "ctrl+b shift+a")).toContain(
      startNote(q.start, 0),
    );
  });
});

describe("routine steps are quiet in the mode start (decision 20)", () => {
  test("a granted call's notice and a routine notice are left out in the mode start only", () => {
    expect(quietInMode({ kind: "ran" }, "start")).toBe(true);
    expect(quietInMode({ kind: "notice", routine: true }, "start")).toBe(true);
    expect(quietInMode({ kind: "ran" }, "sends")).toBe(false);
    expect(quietInMode({ kind: "notice", routine: true }, "sends")).toBe(false);
    // An API call Vimma refused shows its notice: it says what stopped the call.
    const refused = {
      kind: "ran",
      tool: "vimma_api_call",
      what: { service: "gh", refused: "a write the user has not allowed" },
    };
    expect(quietInMode(refused, "start")).toBe(false);
    // Questions, hand-offs, refusals and the task's end are never routine.
    for (const kind of ["answered", "timeout", "allowed", "notice"]) {
      expect(quietInMode({ kind }, "start")).toBe(false);
    }
  });
});
