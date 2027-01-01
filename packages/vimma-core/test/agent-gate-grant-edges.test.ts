// Edges of the gate's grants that the weekly mutation run (#1693) found unpinned: `:mcp notes`
// with a word other than clear, a grant's number across a reconnect and a new grant, a plan
// asked in the mode `start` with no grant or at the instant one ends, the waiting calls an `a`
// releases, the allowances of a token service's cover, which has no count of sends, and a grant
// or a mute at its last millisecond. docs/specs/agent-one-question.md behaviours 2 and 3 and
// decision 7, docs/specs/agent-browser-parity.md P23 and behaviour 14,
// docs/specs/mcp-session-grants.md S3; the main suites are agent-gate.test.ts and
// agent-gate-edges.test.ts.
import { describe, expect, test } from "vitest";
import { AgentQueue, MUTE_AFTER, MUTE_MS, parseMcpCommand } from "../src/agent/agent.ts";
import type { Admission } from "../src/agent/agent.ts";
import { PLAN_TOOL } from "../src/agent/agent-plan.ts";

const MIN = 60_000;
const READ = "vimma_read_page";
const CALL = "vimma_api_call";
const X = "api:x:https://x.example:read";
const Y = "api:y:https://y.example:read";

function waiting(admission: Admission | undefined) {
  if (admission?.kind !== "wait") throw new Error(`not queued: ${JSON.stringify(admission)}`);
  return admission;
}

const ids = (r: { resolved: { id: number }[] }) => r.resolved.map((x) => x.id);

test("`:mcp notes` takes only `clear` after it, and other words take nothing", () => {
  expect(parseMcpCommand("notes clear")).toEqual({ kind: "notes", clear: true });
  expect(parseMcpCommand("notes all").kind).toBe("refuse");
  expect(parseMcpCommand("on now").kind).toBe("refuse");
  expect(parseMcpCommand("sites clear").kind).toBe("refuse");
});

test("each grant has its own number: one a reconnect keeps, and one made after it", () => {
  const q = new AgentQueue();
  q.connect(1, { session: "S", now: 0 });
  q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
  const first = q.grantInForce(1, 1);
  q.disconnect(1, 2);
  q.connect(2, { session: "S", now: 3 });
  const kept = q.grantInForce(2, 4);
  q.revoke();
  q.answer(waiting(q.ask(2, READ, 5)).id, { kind: "grant", minutes: 10 }, 5);
  const again = q.grantInForce(2, 6);
  expect([first, kept, again].every((n) => n !== 0)).toBe(true);
  expect(new Set([first, kept, again]).size).toBe(3);
});

describe("a plan in the mode `start` (agent-one-question behaviour 3)", () => {
  test("asks, as a plan always does, with no grant in force", () => {
    const q = new AgentQueue();
    q.connect(1);
    waiting(q.ask(1, PLAN_TOOL, 5, { mode: "start" }));
    expect(q.head()).toMatchObject({ tool: PLAN_TOOL, always: true });
  });

  test("asks at the instant the grant ends", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    expect(q.ask(1, PLAN_TOOL, 10 * MIN - 1, { mode: "start" }).kind).toBe("run");
    waiting(q.ask(1, PLAN_TOOL, 10 * MIN, { mode: "start" }));
    expect(q.head()).toMatchObject({ tool: PLAN_TOOL, always: true });
  });

  test("a plan's `a` adds no allowance", () => {
    const q = new AgentQueue();
    q.connect(1);
    const plan = waiting(q.ask(1, PLAN_TOOL, 0, { grants: true }));
    q.answer(plan.id, { kind: "grant", minutes: 10 }, 0);
    expect(q.grantInForce(1, 1)).not.toBe(0);
    expect(q.allowances(1, 1)).toStrictEqual([]);
  });
});

describe("what an `a` releases of the same connection's waiting calls", () => {
  test("a new grant releases the reads of the services its question named, and no write", () => {
    const q = new AgentQueue();
    q.connect(1);
    const named = waiting(q.ask(1, CALL, 0, { always: true, covered: Y }));
    const write = waiting(q.ask(1, CALL, 0, { always: true }));
    const asked = waiting(
      q.ask(1, CALL, 0, { always: true, covered: X, grants: true, startKeys: [Y] }),
    );
    const r = q.answer(asked.id, { kind: "grant", minutes: 10 }, 0);
    expect(ids(r)).toEqual([asked.id, named.id]);
    expect(q.queue.map((x) => x.id)).toEqual([write.id]);
  });

  test("under a grant in force it releases the same service's reads, and no write", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    const write = waiting(q.ask(1, CALL, 1, { always: true }));
    const other = waiting(q.ask(1, CALL, 1, { always: true, covered: Y }));
    const asked = waiting(q.ask(1, CALL, 1, { always: true, covered: X, grants: true }));
    const same = waiting(q.ask(1, CALL, 1, { always: true, covered: X }));
    const r = q.answer(asked.id, { kind: "grant", minutes: 10 }, 2);
    expect(ids(r)).toEqual([asked.id, same.id]);
    expect(q.queue.map((x) => x.id)).toEqual([write.id, other.id]);
  });

  test("a grant made on a read's question releases no call that always asks", () => {
    const q = new AgentQueue();
    q.connect(1);
    const write = waiting(q.ask(1, CALL, 0, { always: true }));
    const read = waiting(q.ask(1, READ, 0));
    const r = q.answer(read.id, { kind: "grant", minutes: 10 }, 0);
    expect(ids(r)).toEqual([read.id]);
    expect(q.queue.map((x) => x.id)).toEqual([write.id]);
  });
});

describe("a token service's cover, which counts no sends (behaviour 14)", () => {
  function covered() {
    const q = new AgentQueue();
    q.connect(1);
    const asked = waiting(q.ask(1, CALL, 0, { always: true, covered: X, grants: true }));
    q.answer(asked.id, { kind: "grant", minutes: 10 }, 0);
    return q;
  }

  test("is listed without a count", () => {
    expect(covered().allowances(1, 1)).toStrictEqual([{ key: X }]);
  });

  test("ends on its own, and a connection without allowances ends none", () => {
    const q = covered();
    expect(q.endAllowance(1, X)).toBe(true);
    expect(q.allowances(1, 1)).toStrictEqual([]);
    const bare = new AgentQueue();
    bare.connect(2);
    expect(bare.endAllowance(2, X)).toBe(false);
  });
});

test("ending the grant of a connection that is not open ends nothing", () => {
  const q = new AgentQueue();
  expect(q.endGrant(9)).toBe(false);
});

describe("the grant in force at the edges of its time (decision 7)", () => {
  test("is none at the grant's last instant", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    expect(q.grantInForce(1, 10 * MIN - 1)).not.toBe(0);
    expect(q.grantInForce(1, 10 * MIN)).toBe(0);
  });

  test("is back at the instant a mute ends", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    for (let i = 0; i < MUTE_AFTER; i++) {
      q.answer(waiting(q.ask(1, CALL, 1, { always: true })).id, { kind: "deny" }, 1);
    }
    expect(q.grantInForce(1, 1 + MUTE_MS - 1)).toBe(0);
    expect(q.grantInForce(1, 1 + MUTE_MS)).not.toBe(0);
  });
});
