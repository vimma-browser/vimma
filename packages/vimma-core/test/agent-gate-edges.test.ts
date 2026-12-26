// Edges of the gate's queue (agent.ts) that the weekly mutation run (#1693) found unpinned: the
// status line's list of write allowances, an offer without data, the cap on questions that wait
// without a time limit, a task's end on one conversation only, `m` and `a` at the instant a mute
// or a grant ends, and the ends of write allowances: a removed service, an unknown connection,
// a grant or a mute at its last millisecond. docs/specs/agent-apis.md behaviours 39 to 42 and
// decision 59, docs/specs/agent-chat-v2.md V1 and V2, docs/specs/mcp-consequence.md K5; the
// main suites are agent-gate.test.ts and api-allowance.test.ts.
import { describe, expect, test } from "vitest";
import { AgentQueue, MUTE_AFTER, MUTE_MS, QUEUE_LIMITS, mcpActivity } from "../src/agent/agent.ts";
import type { Admission } from "../src/agent/agent.ts";

const MIN = 60_000;
const READ = "vimma_read_page";
const ACT = "vimma_activate";
const CALL = "vimma_api_call";
const KEY = "api:gh:https://api.example:issues/create";

function waiting(admission: Admission | undefined) {
  if (admission?.kind !== "wait") throw new Error(`not queued: ${JSON.stringify(admission)}`);
  return admission;
}

/** A queue with connection `conn` under a 10-minute grant made at 0. */
function granted(conn: number | string = 1) {
  const q = new AgentQueue();
  q.connect(conn);
  q.answer(waiting(q.ask(conn, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
  return q;
}

/** `m` on a write's question of `conn` at `now`, with `data` as the offer. */
function more(q: AgentQueue, now: number, data: unknown = { key: KEY }, conn = 1) {
  const asked = waiting(q.ask(conn, CALL, now, { always: true }));
  return q.answer(asked.id, { kind: "more", key: KEY, data }, now);
}

/** Mutes `conn` at `now` with MUTE_AFTER noes on questions of its own. */
function mute(q: AgentQueue, conn: number, now: number) {
  for (let i = 0; i < MUTE_AFTER; i++) {
    q.answer(waiting(q.ask(conn, CALL, now, { always: true })).id, { kind: "deny" }, now);
  }
}

test("the status line lists each write allowance, separated by a comma", () => {
  expect(
    mcpActivity({
      connections: 1,
      waiting: 0,
      grants: [],
      now: 0,
      allowances: [
        { left: 3, data: { service: "gh", op: "issues/create" } },
        { left: 1, data: { service: "gh", op: "issues/close" } },
      ],
    }),
  ).toBe(" · 1 agent connected · writes allowed: gh issues/create 3 left, gh issues/close 1 left");
});

// docs/specs/agent-one-question.md behaviour 19: `:mcp` lists each agent's open tabs.
test("the status line lists the tabs each agent has open", () => {
  expect(
    mcpActivity({
      connections: 2,
      waiting: 0,
      grants: [],
      now: 0,
      tabs: [
        { who: "claude-code", ids: ["1", "4", "7"] },
        { who: "codex", ids: ["9"] },
        { who: "gemini", ids: [] },
      ],
    }),
  ).toBe(" · 2 agents connected · tabs open: claude-code 1, 4, 7; codex 9");
});

test("an offer without data allows the usual count", () => {
  const q = granted();
  more(q, 1000, null);
  expect(q.writeAllowances(1000)).toEqual([{ conn: 1, key: KEY, left: 10, data: null }]);
});

describe("questions that wait without a time limit (agent-chat-v2 V1, V2)", () => {
  test("the cap counts only those: timed questions of other agents do not use it up", () => {
    const q = new AgentQueue();
    const conv = "builtin:1";
    q.connect(conv);
    q.task(conv, true);
    // QUEUE_LIMITS.untimed timed questions from MCP clients, perConnection at a time.
    let left = QUEUE_LIMITS.untimed;
    for (let conn = 10; left > 0; conn++) {
      q.connect(conn);
      for (let i = 0; i < QUEUE_LIMITS.perConnection && left > 0; i++, left--) {
        expect(waiting(q.ask(conn, CALL, 0, { always: true })).untimed).toBeUndefined();
      }
    }
    expect(q.ask(conv, CALL, 0, { always: true })).toMatchObject({ kind: "wait", untimed: true });
  });

  test("a task's start times nothing; its end times only its own conversation's questions", () => {
    const q = new AgentQueue();
    const [a, b] = ["builtin:a", "builtin:b"];
    q.connect(a);
    q.connect(b);
    expect(q.task(a, true)).toEqual([]);
    expect(q.task(b, true)).toEqual([]);
    const ofA = waiting(q.ask(a, CALL, 0, { always: true }));
    const ofB = waiting(q.ask(b, CALL, 0, { always: true }));
    expect([ofA.untimed, ofB.untimed]).toEqual([true, true]);
    expect(q.task(a, false)).toEqual([ofA.id]);
    expect(q.queue.find((r) => r.id === ofB.id)?.untimed).toBe(true);
    expect(q.task(b, false)).toEqual([ofB.id]);
  });
});

describe("`m` and `a` at the edges of a mute and a grant", () => {
  test("`m` while the connection is muted allows the write only, no allowance", () => {
    const q = granted();
    const asked = waiting(q.ask(1, CALL, 1000, { always: true }));
    mute(q, 1, 1000);
    expect(q.answer(asked.id, { kind: "more", key: KEY, data: {} }, 1000).resolved).toEqual([
      { id: asked.id, allow: true },
    ]);
    expect(q.writeAllowances(1000 + MUTE_MS)).toEqual([]);
    expect(q.takeWrite(1, KEY, 1000 + MUTE_MS)).toBeNull();
  });

  test("`m` at the instant a mute ends makes the allowance", () => {
    const q = granted();
    const asked = waiting(q.ask(1, CALL, 1000, { always: true }));
    mute(q, 1, 1000);
    q.answer(asked.id, { kind: "more", key: KEY, data: {} }, 1000 + MUTE_MS);
    expect(q.writeAllowances(1000 + MUTE_MS)).toEqual([{ conn: 1, key: KEY, left: 10, data: {} }]);
  });

  test("`a` at the instant the grant ends allows that step only, not the others waiting", () => {
    const q = granted();
    const first = waiting(q.ask(1, ACT, 1000, { always: true, covered: "k" }));
    const second = waiting(q.ask(1, ACT, 1000, { always: true, covered: "k" }));
    expect(q.answer(first.id, { kind: "here", key: "k" }, 10 * MIN).resolved).toEqual([
      { id: first.id, allow: true },
    ]);
    expect(q.queue.some((r) => r.id === second.id)).toBe(true);
    expect(q.grants(10 * MIN)).toEqual([]);
  });

  test("`a` on a service's read at the instant the grant ends makes a new grant", () => {
    const q = granted();
    const key = "api:gh:https://api.example";
    const old = waiting(q.ask(1, ACT, 1000, { always: true, covered: "k" }));
    q.answer(old.id, { kind: "here", key: "k" }, 1000);
    const read = waiting(q.ask(1, CALL, 1000, { always: true, covered: key, grants: true }));
    expect(q.answer(read.id, { kind: "grant", minutes: 5 }, 10 * MIN).resolved).toEqual([
      { id: read.id, allow: true },
    ]);
    expect(q.grants(10 * MIN)).toEqual([{ conn: 1, until: 15 * MIN }]);
    // The new grant covers the service, and nothing the old one's allowances covered.
    expect(q.ask(1, CALL, 10 * MIN, { always: true, covered: key, grants: true }).kind).toBe("run");
    expect(q.ask(1, ACT, 10 * MIN, { always: true, covered: "k" }).kind).toBe("wait");
  });
});

describe("the ends of allowances", () => {
  test("removing a service ends its cover and its write allowance, and counts each", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.connect(2);
    const origin = "api:gh:https://api.example";
    const asked = waiting(q.ask(1, CALL, 0, { always: true, covered: origin, grants: true }));
    q.answer(asked.id, { kind: "grant", minutes: 10 }, 0);
    more(q, 1000);
    // Connection 1 has a cover and a write allowance; connection 2 has neither.
    expect(q.endApiAllowances("gh")).toBe(2);
    expect(q.ask(1, CALL, 2000, { always: true, covered: origin, grants: true }).kind).toBe("wait");
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    expect(q.endApiAllowances("gh")).toBe(0);
  });

  test("an unknown connection, or one without allowances, has no write to take, give or end", () => {
    const q = new AgentQueue();
    q.connect(1);
    expect(q.takeWrite(99, KEY, 0)).toBeNull();
    expect(q.returnWrite(99, KEY, 1)).toBe(false);
    expect(q.endWrite(99, KEY)).toBe(false);
    expect(q.returnWrite(1, KEY, 1)).toBe(false);
    expect(q.endWrite(1, KEY)).toBe(false);
  });

  test("a write is covered at the instant a mute ends, and listed from then on", () => {
    const q = granted();
    more(q, 1000);
    mute(q, 1, 2000);
    expect(q.takeWrite(1, KEY, 2000 + MUTE_MS - 1)).toBeNull();
    expect(q.writeAllowances(2000 + MUTE_MS - 1)).toEqual([]);
    expect(q.writeAllowances(2000 + MUTE_MS)).toEqual([
      { conn: 1, key: KEY, left: 10, data: { key: KEY } },
    ]);
    expect(q.takeWrite(1, KEY, 2000 + MUTE_MS)?.used).toBe(1);
  });

  test("the list leaves out an allowance whose grant ends at that instant", () => {
    const q = granted();
    more(q, 1000);
    expect(q.writeAllowances(10 * MIN - 1)).toHaveLength(1);
    expect(q.writeAllowances(10 * MIN)).toEqual([]);
  });
});
