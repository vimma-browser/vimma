// A standing allowance for writes of one operation (docs/specs/agent-apis.md behaviours 39 to 42
// and 50, decisions 37, 42 and 43, Delivery 13): when `m` is offered on a single write's
// question, the shape a later write must have to be covered, the count of 10, its ends in the
// gate's queue, and the words its question, its log rows, its notices and the status bar use.
import { describe, expect, test } from "vitest";
import { AgentQueue, mcpActivity } from "../src/agent/agent.mjs";
import type { Admission } from "../src/agent/agent.mjs";
import { Transcript } from "../src/agent/agent-chat.mjs";
import { logCells, promptKey, questionLine } from "../src/agent/agent-prompt.mjs";
import { recordLine, stoppedAtCheckpoint } from "../src/agent/agent-store.mjs";
import {
  ALLOWANCE_WRITES,
  ALLOWANCE_MIN_BODY,
  writeKey,
  coveredBy,
  allowanceNotice,
  allowanceOffer,
  allowanceOutcome,
  allowanceStatus,
  fitsAllowance,
  readsAsLasting,
  writeShape,
} from "../src/api/api-allowance.mjs";
import { callWhat } from "../src/api/api-agent.mjs";
import { buildRequest } from "../src/api/api-request.mjs";
import { buildIndex } from "../src/api/openapi-index.mjs";
import { parseServiceFile } from "../src/config/apis-file.mjs";
import { statusSegments } from "../src/ui/statusbar.mjs";

const pathParams = (...names: string[]) =>
  names.map((name) => ({ name, in: "path", required: true, schema: { type: "string" } }));
const jsonBody = {
  content: { "application/json": { schema: { type: "object" } } },
};
const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Issues", version: "1" },
  paths: {
    "/repos/{owner}/{repo}/issues/{issue_number}/labels": {
      post: {
        operationId: "issues/add-labels",
        summary: "Add labels to an issue",
        parameters: pathParams("owner", "repo", "issue_number"),
        requestBody: jsonBody,
      },
      put: {
        operationId: "issues/set-labels",
        summary: "Set the labels of an issue",
        parameters: pathParams("owner", "repo", "issue_number"),
        requestBody: jsonBody,
      },
      delete: {
        operationId: "issues/remove-all-labels",
        summary: "Clear the labels of an issue",
        parameters: pathParams("owner", "repo", "issue_number"),
      },
    },
    "/repos/{owner}/{repo}/issues": {
      post: {
        operationId: "issues/create",
        summary: "Create an issue",
        parameters: [
          ...pathParams("owner", "repo"),
          { name: "draft", in: "query", schema: { type: "string" } },
        ],
        requestBody: jsonBody,
      },
    },
    "/repos/{owner}/{repo}/pulls/{pull_number}/merge": {
      put: {
        operationId: "pulls/merge",
        summary: "Put a pull request in",
        parameters: pathParams("owner", "repo", "pull_number"),
      },
    },
    "/user/settings": {
      patch: { operationId: "users/update", summary: "Update the user", requestBody: jsonBody },
    },
    "/invoices/{id}/settle": {
      post: {
        operationId: "settleInvoice",
        summary: "Pay an invoice",
        parameters: pathParams("id"),
      },
    },
  },
};
const index = buildIndex(DESCRIPTION);

const serviceOf = (extra = "") => {
  const s = parseServiceFile(
    "github.toml",
    `spec = "https://example.com/gh.json"\nbase = "https://api.github.com"\n${extra}`,
  ).service;
  if (!s) throw new Error("the fixture service file did not parse");
  return s;
};
const gh = serviceOf();
const opOf = (id: string) => {
  const op = index.operations.find((o) => o.id === id);
  if (!op) throw new Error(`no operation ${id}`);
  return op;
};
const labels = (n: number | string, body: unknown = { labels: ["triage"] }, repo = "r") =>
  buildRequest(gh, index, "issues/add-labels", {
    args: { owner: "o", repo, issue_number: n },
    body,
  });
const offerFor = (
  request: ReturnType<typeof buildRequest>,
  options: Partial<{ granted: boolean; tried: boolean; batch: boolean }> = {},
  service = gh,
) =>
  allowanceOffer(service, opOf(request.operation), request, {
    granted: true,
    tried: false,
    batch: false,
    ...options,
  });
const text = (line: { parts: { text: string }[] }) => line.parts.map((p) => p.text).join("");

describe("when m is offered (behaviours 39, 40 and 50)", () => {
  test("m is offered only under a grant, on a single write of a kept service", () => {
    const first = labels(31);
    const offer = offerFor(first);
    expect(offer).toMatchObject({
      key: writeKey(gh, "issues/add-labels"),
      service: "github",
      op: "issues/add-labels",
      count: ALLOWANCE_WRITES,
    });
    expect(ALLOWANCE_WRITES).toBe(10);
    // Without a grant the question has y and n only (behaviour 39).
    expect(offerFor(first, { granted: false })).toBeNull();
    // A tried service has no writes (behaviour 31), and a batch asks every time (behaviour 40).
    expect(offerFor(first, { tried: true })).toBeNull();
    expect(offerFor(first, { batch: true })).toBeNull();
    // A read is never asked as a write.
    const read = buildRequest(gh, buildIndex(DESCRIPTION), "issues/add-labels", {
      args: { owner: "o", repo: "r", issue_number: 1 },
      body: { labels: [] },
    });
    expect(offerFor({ ...read, read: true })).toBeNull();
  });

  test("m is never offered for DELETE, a payment phrase, a batch or write_allowance false", () => {
    const del = buildRequest(gh, index, "issues/remove-all-labels", {
      args: { owner: "o", repo: "r", issue_number: 1 },
    });
    expect(offerFor(del)).toBeNull();
    const pay = buildRequest(gh, index, "settleInvoice", { args: { id: "7" } });
    expect(offerFor(pay)).toBeNull();
    expect(offerFor(labels(31), { batch: true })).toBeNull();
    const off = serviceOf("write_allowance = false\n");
    expect(off.writeAllowance).toBe(false);
    expect(gh.writeAllowance).toBe(true);
    expect(offerFor(labels(31), {}, off)).toBeNull();
  });

  test("m is never offered for an operation that reads as deleting, revoking or sending", () => {
    const op = (id: string, path = "/x", summary = "") => ({ id, path, summary });
    for (const lasting of [
      op("issues/remove-label"),
      op("deleteThing"),
      op("DestroySession"),
      op("orders.cancel"),
      op("cancelledOrders"),
      op("tokens_revoke"),
      op("revocation"),
      op("transferRepo"),
      op("transferred"),
      op("archiveProject"),
      op("pulls/merge"),
      op("mergingThings"),
      op("publishRelease"),
      op("inviteUser"),
      op("invitations"),
      op("sendMessage"),
      op("x", "/messages/{id}/send"),
      op("x", "/a", "Removes a member"),
      op("x", "/a", "The message is sent at once"),
      op("createPayment"),
      op("x", "/orders/{id}/pay"),
      op("x", "/a", "Place order"),
      op("x", "/a", "Complete purchase"),
    ]) {
      expect(readsAsLasting(lasting), JSON.stringify(lasting)).toBe(true);
    }
    for (const harmless of [
      op("issues/add-labels", "/repos/{owner}/{repo}/issues/{issue_number}/labels", "Add labels"),
      op("issues/create", "/repos/{owner}/{repo}/issues", "Create an issue"),
      op("users/update", "/user", "Update the user"),
      op("updatePayload"),
      op("x", "/a", "Set the ordering"),
      op("emergencyContacts"),
    ]) {
      expect(readsAsLasting(harmless), JSON.stringify(harmless)).toBe(false);
    }
    const merge = buildRequest(gh, index, "pulls/merge", {
      args: { owner: "o", repo: "r", pull_number: "1" },
    });
    expect(offerFor(merge)).toBeNull();
  });
});

describe("what a covered write must be (behaviour 50, decision 42)", () => {
  test("a covered write has the body keys, query names and path arguments but the last of the one asked", () => {
    const offer = offerFor(labels(31));
    if (!offer) throw new Error("no offer");
    const fits = (r: ReturnType<typeof buildRequest>) =>
      fitsAllowance(offer, writeShape(opOf(r.operation), r, gh));
    // The last path argument and the body's values are free.
    expect(fits(labels(32))).toBe(true);
    expect(fits(labels(99, { labels: ["bug", "help wanted"] }))).toBe(true);
    // Another repository is another path argument than the last.
    expect(fits(labels(32, { labels: ["triage"] }, "other"))).toBe(false);
    // Another body key, one more, one fewer.
    expect(fits(labels(32, { labels: ["x"], assignee: "me" }))).toBe(false);
    expect(fits(labels(32, { names: ["x"] }))).toBe(false);
    expect(fits(labels(32, {}))).toBe(false);
    // Another operation of the same path is another allowance.
    const set = buildRequest(gh, index, "issues/set-labels", {
      args: { owner: "o", repo: "r", issue_number: 32 },
      body: { labels: ["x"] },
    });
    expect(fits(set)).toBe(false);
    // Query names: the same names, any values.
    const create = (draft?: string, repo = "r") =>
      buildRequest(gh, index, "issues/create", {
        args: { owner: "o", repo, ...(draft === undefined ? {} : { draft }) },
        body: { title: "t" },
      });
    const made = offerFor(create("yes"));
    if (!made) throw new Error("no offer");
    const fitsMade = (r: ReturnType<typeof buildRequest>) =>
      fitsAllowance(made, writeShape(opOf(r.operation), r, gh));
    expect(fitsMade(create("no"))).toBe(true);
    expect(fitsMade(create())).toBe(false);
    // Its path ends in a collection: the last argument, the repository, is the free one.
    expect(made.free).toBe("repo");
    expect(fitsMade(create("no", "elsewhere"))).toBe(true);
    // Another service of the same operation id is not covered.
    const other = parseServiceFile(
      "gitlab.toml",
      'spec = "https://example.com/gh.json"\nbase = "https://api.gitlab.example"\n',
    ).service;
    if (!other) throw new Error("no service");
    const there = buildRequest(other, index, "issues/add-labels", {
      args: { owner: "o", repo: "r", issue_number: 32 },
      body: { labels: ["x"] },
    });
    expect(fitsAllowance(offer, writeShape(opOf("issues/add-labels"), there, other))).toBe(false);
  });

  test("a covered write's body is at most twice the one asked, or 2,000 characters", () => {
    expect(ALLOWANCE_MIN_BODY).toBe(2000);
    const small = offerFor(labels(31));
    if (!small) throw new Error("no offer");
    const sized = (chars: number) => {
      const r = labels(32, { labels: ["x".repeat(chars)] });
      return {
        length: (r.body ?? "").length,
        fits: fitsAllowance(small, writeShape(opOf(r.operation), r, gh)),
      };
    };
    // `{"labels":[""]}` is 15 characters around the value.
    expect(sized(2000 - 15)).toEqual({ length: 2000, fits: true });
    expect(sized(2001 - 15)).toEqual({ length: 2001, fits: false });
    const big = labels(31, { labels: ["y".repeat(3000 - 15)] });
    const bigOffer = offerFor(big);
    if (!bigOffer) throw new Error("no offer");
    const of = (chars: number) => {
      const r = labels(32, { labels: ["x".repeat(chars - 15)] });
      return fitsAllowance(bigOffer, writeShape(opOf(r.operation), r, gh));
    };
    expect(of(6000)).toBe(true);
    expect(of(6001)).toBe(false);
  });

  test("the hint names the fixed arguments and the free one", () => {
    const first = labels(31);
    const offer = offerFor(first);
    if (!offer) throw new Error("no offer");
    expect(offer.fixed).toEqual([
      { name: "owner", value: "o" },
      { name: "repo", value: "r" },
    ]);
    expect(offer.free).toBe("issue_number");
    const what = { ...callWhat(first), more: offer };
    const line = questionLine(
      { tool: "vimma_api_call", label: { client: "claude-code" }, what },
      { grantMinutes: 0 },
    );
    expect(text(line)).toContain("POST https://api.github.com/repos/o/r/issues/31/labels");
    expect(line.hint).toBe(
      "y send it · m this and 10 more issues/add-labels in o/r, any issue_number · n stop · " +
        ":mcp request shows it whole",
    );
    // An operation without path arguments names no place and nothing free.
    const update = buildRequest(gh, index, "users/update", { body: { name: "n" } });
    const plain = offerFor(update);
    expect(plain?.fixed).toEqual([]);
    expect(plain?.free).toBeNull();
    const line2 = questionLine(
      {
        tool: "vimma_api_call",
        label: { client: "c" },
        what: { ...callWhat(update), more: plain },
      },
      { grantMinutes: 0 },
    );
    expect(line2.hint).toContain("m this and 10 more users/update · n stop");
    // A value the agent chose is shown cleaned of controls, never as markup or a new line.
    const odd = labels(31, { labels: ["x"] }, "r‮\nevil");
    const oddOffer = offerFor(odd);
    const line3 = questionLine(
      {
        tool: "vimma_api_call",
        label: { client: "c" },
        what: { ...callWhat(odd), more: oddOffer },
      },
      { grantMinutes: 0 },
    );
    expect(line3.hint).not.toMatch(/[‮\n]/);
  });
});

describe("the keys (decision 43)", () => {
  test("m makes the allowance and a does not", () => {
    expect(promptKey({ count: "" }, "m", { more: true })).toEqual({
      kind: "answer",
      answer: { kind: "more" },
    });
    // A count typed before m is ignored: the allowance is always 10.
    expect(promptKey({ count: "50" }, "m", { more: true })).toEqual({
      kind: "answer",
      answer: { kind: "more" },
    });
    // `a` is the grant key, which a write's question takes as a yes to this step only.
    expect(promptKey({ count: "" }, "a", { more: true })).toEqual({
      kind: "answer",
      answer: { kind: "grant", minutes: null },
    });
    // m answers no other question.
    expect(promptKey({ count: "" }, "m")).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "m", { here: true })).toEqual({ kind: "ignore" });
    expect(promptKey({ count: "" }, "m", { full: true, more: true })).toEqual({ kind: "ignore" });

    // In the queue: `m` stores the allowance under the grant; a grant answer is a yes once.
    const q = granted();
    const key = "api:github:https://api.github.com:issues/add-labels";
    const asked = wait(q.ask(1, CALL, 1000, { always: true }));
    expect(q.answer(asked.id, { kind: "grant", minutes: 30 }, 1000).resolved).toEqual([
      { id: asked.id, allow: true },
    ]);
    expect(q.takeWrite(1, key, 1000)).toBeNull();
    const more = wait(q.ask(1, CALL, 2000, { always: true }));
    expect(q.answer(more.id, { kind: "more", key, data: { op: "x" } }, 2000).resolved).toEqual([
      { id: more.id, allow: true },
    ]);
    expect(q.takeWrite(1, key, 3000)).toEqual({ used: 1, of: 10, data: { op: "x" }, gen: 1 });
  });
});

const MIN = 60_000;
const CALL = "vimma_api_call";
const KEY = "api:github:https://api.github.com:issues/add-labels";
const wait = (a: Admission) => {
  if (a.kind !== "wait") throw new Error(`not asked: ${a.kind}`);
  return a;
};
/** A queue whose connection 1 has a 10-minute grant from 0. */
function granted() {
  const q = new AgentQueue();
  q.connect(1);
  q.answer(wait(q.ask(1, "vimma_read_page", 0)).id, { kind: "grant", minutes: 10 }, 0);
  return q;
}
/** `m` on a write's question of connection `conn` at `now`. */
const more = (q: AgentQueue, now: number, key = KEY, conn = 1) =>
  q.answer(
    wait(q.ask(conn, CALL, now, { always: true })).id,
    { kind: "more", key, data: { key } },
    now,
  );

describe("the count and its ends (behaviours 41 and 42)", () => {
  test("the allowance covers at most 10 writes, and a count before m is ignored", () => {
    const q = granted();
    more(q, 1000);
    const taken = Array.from({ length: 10 }, (_, i) => q.takeWrite(1, KEY, 2000 + i)?.used);
    expect(taken).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // The eleventh asks again.
    expect(q.takeWrite(1, KEY, 3000)).toBeNull();
    expect(q.writeAllowances(3000)).toEqual([]);
    // A write of another operation is never covered.
    more(q, 4000);
    expect(q.takeWrite(1, "api:github:https://api.github.com:issues/create", 4000)).toBeNull();
    expect(q.takeWrite(1, KEY, 4000)?.used).toBe(1);
    // Nor another connection's.
    q.connect(2);
    expect(q.takeWrite(2, KEY, 4000)).toBeNull();
  });

  test("a second m on the same operation starts a new count and never adds to one", () => {
    const q = granted();
    more(q, 1000);
    for (let i = 0; i < 7; i++) q.takeWrite(1, KEY, 1000);
    expect(q.writeAllowances(1000)).toEqual([{ conn: 1, key: KEY, left: 3, data: { key: KEY } }]);
    more(q, 2000);
    expect(q.writeAllowances(2000)).toEqual([{ conn: 1, key: KEY, left: 10, data: { key: KEY } }]);
    more(q, 3000);
    expect(q.writeAllowances(3000)).toEqual([{ conn: 1, key: KEY, left: 10, data: { key: KEY } }]);
  });

  test("the allowance ends with the grant, a file or token change and a failed write", () => {
    // The grant's end in time.
    let q = granted();
    more(q, 1000);
    expect(q.takeWrite(1, KEY, 10 * MIN)).toBeNull();
    // `:mcp revoke`, `ctrl+b shift+a`.
    q = granted();
    more(q, 1000);
    q.revoke(2000);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    // The end or stop of a conversation's task ends its grant.
    q = granted();
    more(q, 1000);
    q.endGrant(1);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    // The connection's close.
    q = granted();
    more(q, 1000);
    q.disconnect(1, 2000);
    q.connect(1);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    // `x` mutes the connection: nothing runs unasked.
    q = granted();
    more(q, 1000);
    q.answer(wait(q.ask(1, CALL, 1500, { always: true })).id, { kind: "mute" }, 1500);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    // A change to the service's file or token, or its removal, ends every connection's.
    q = granted();
    q.connect(2);
    q.grantConnection(2);
    more(q, 1000);
    more(q, 1000, KEY, 2);
    more(q, 1000, "api:gitlab:https://gitlab.example:issues/add-labels");
    expect(q.endWriteAllowances("github")).toBe(2);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    expect(q.takeWrite(2, KEY, 2000)).toBeNull();
    expect(q.takeWrite(1, "api:gitlab:https://gitlab.example:issues/add-labels", 2000)?.used).toBe(
      1,
    );
    // The service removed (decision 59) ends them with the read covers.
    more(q, 3000);
    q.endApiAllowances("github");
    expect(q.takeWrite(1, KEY, 3000)).toBeNull();
    // A failed covered write ends its own allowance only.
    q = granted();
    more(q, 1000);
    more(q, 1000, "api:github:https://api.github.com:issues/create");
    expect(q.endWrite(1, KEY)).toBe(true);
    expect(q.takeWrite(1, KEY, 2000)).toBeNull();
    expect(q.takeWrite(1, "api:github:https://api.github.com:issues/create", 2000)?.used).toBe(1);
  });

  test("m without a grant in force is a yes to this step only", () => {
    const q = new AgentQueue();
    q.connect(1);
    const asked = wait(q.ask(1, CALL, 0, { always: true }));
    expect(q.answer(asked.id, { kind: "more", key: KEY, data: {} }, 0).resolved).toEqual([
      { id: asked.id, allow: true },
    ]);
    expect(q.takeWrite(1, KEY, 0)).toBeNull();
    expect(q.grants(0)).toEqual([]);
  });
});

describe("what each covered write shows (behaviour 42)", () => {
  test("its log row, its notice and the status bar's count", () => {
    const request = labels(32);
    expect(allowanceOutcome("issues/add-labels", 3)).toBe("writes of issues/add-labels, 3 of 10");
    expect(allowanceNotice(request, 3)).toBe(
      "github POST https://api.github.com/repos/o/r/issues/32/labels (allowed, 3 of 10)",
    );
    expect(
      allowanceStatus([{ left: 7, data: { service: "github", op: "issues/add-labels" } }]),
    ).toBe("▲ github issues/add-labels 7 left");
    expect(
      allowanceStatus([
        { left: 7, data: { service: "github", op: "issues/add-labels" } },
        { left: 2, data: { service: "github", op: "issues/create" } },
      ]),
    ).toBe("▲ github issues/create 2 left +1");
    expect(allowanceStatus([])).toBeNull();
    const row = logCells({
      at: 0,
      client: "claude-code",
      tool: CALL,
      title: "",
      detail: callWhat(request).detail,
      outcome: "allowance",
      why: allowanceOutcome("issues/add-labels", 3),
    });
    expect(row.outcome).toBe("allowed (writes of issues/add-labels, 3 of 10)");
    expect(row.text).toContain(
      'POST https://api.github.com/repos/o/r/issues/32/labels labels ["triage"]',
    );
    // The answer that made it says so in its own row.
    expect(
      logCells({ at: 0, client: "c", tool: CALL, title: "", detail: "", outcome: "more" }).outcome,
    ).toBe("allowed, and 10 more of its operation");
    // `:mcp` lists each allowance in force with its count.
    expect(
      mcpActivity({
        connections: 1,
        waiting: 0,
        grants: [{ until: 10 * MIN }],
        now: 0,
        allowances: [{ left: 7, data: { service: "github", op: "issues/add-labels" } }],
      }),
    ).toBe(
      " · 1 agent connected · 1 grant, it ends in 10m · writes allowed: github issues/add-labels 7 left",
    );
    // The status bar's agent segment shows it while it is in force.
    const bar = statusSegments({
      mode: "normal",
      agent: { waiting: 0, minutes: 9, ran: false, allowance: "▲ github issues/add-labels 7 left" },
    });
    expect(bar.find((s) => s.id === "agent")?.text).toBe("▲ github issues/add-labels 7 left");
  });
});

describe("Vimma's chat (behaviour 42)", () => {
  test("m is a transcript line that names the allowance, and each covered write one with its notice's text", () => {
    const t = new Transcript();
    const request = labels(31);
    const what = { ...callWhat(request), more: offerFor(request) };
    t.task({ type: "call", call: { id: "c1", name: CALL, args: {} } });
    t.gate({ kind: "asked", tool: CALL, what });
    t.gate({ kind: "answered", tool: CALL, what, answer: "more" });
    t.task({
      type: "result",
      call: { id: "c1", name: CALL, args: {} },
      result: { id: "c1", name: CALL, isError: false, content: [] },
    });
    const next = labels(32);
    t.task({ type: "call", call: { id: "c2", name: CALL, args: {} } });
    t.gate({ kind: "allowed", tool: CALL, what: callWhat(next), text: allowanceNotice(next, 1) });
    t.task({
      type: "result",
      call: { id: "c2", name: CALL, args: {} },
      result: { id: "c2", name: CALL, isError: false, content: [] },
    });
    expect(t.entries.map((e) => [e.kind, e.outcome])).toEqual([
      ["checkpoint", "→ you allowed this and 10 more of issues/add-labels"],
      ["step", "github POST https://api.github.com/repos/o/r/issues/32/labels (allowed, 1 of 10)"],
    ]);
    // The answer is a yes: the task's summary does not say it stopped at a checkpoint.
    expect(stoppedAtCheckpoint(t.entries)).toBe(false);
    expect(t.entries[1]?.text).toBe("called the github API at api.github.com");
    // The stored record: `m` is a yes, whose line comes with the write's status.
    expect(recordLine({ kind: "answered", tool: CALL, what, answer: "more" })).toBeNull();
  });
});

// The review of Delivery 13: each finding with its test.
describe("the review's findings", () => {
  test("m answers a write's question as the window reads its keys, a checkpoint without a grant count", () => {
    // host/agent-ui.mjs passes noGrant for every checkpoint, and an API write is one.
    expect(promptKey({ count: "" }, "m", { noGrant: true, more: true })).toEqual({
      kind: "answer",
      answer: { kind: "more" },
    });
    expect(promptKey({ count: "" }, "m", { full: true, more: true })).toEqual({ kind: "ignore" });
  });

  test("a path whose literal parts the address encodes still fixes its arguments", () => {
    const odd = buildIndex({
      openapi: "3.0.3",
      info: { title: "x", version: "1" },
      paths: {
        "/repos/{owner}/{repo}/la|bels[x]/{n}": {
          post: {
            operationId: "label",
            summary: "Label it",
            parameters: pathParams("owner", "repo", "n"),
            requestBody: jsonBody,
          },
        },
      },
    });
    const op = odd.operations.find((o) => o.id === "label");
    if (!op) throw new Error("no operation");
    const r = (repo: string, n: number) =>
      buildRequest(gh, odd, "label", { args: { owner: "o", repo, n }, body: { labels: ["x"] } });
    const offer = allowanceOffer(gh, op, r("r", 1), { granted: true, tried: false, batch: false });
    expect(offer?.fixed).toEqual([
      { name: "owner", value: "o" },
      { name: "repo", value: "r" },
    ]);
    if (!offer) throw new Error("no offer");
    expect(fitsAllowance(offer, writeShape(op, r("r", 2), gh))).toBe(true);
    expect(fitsAllowance(offer, writeShape(op, r("secret", 2), gh))).toBe(false);
  });

  test("an address the operation's path does not match offers no m and fits nothing", () => {
    const request = labels(31);
    const other = { ...request, url: "https://api.github.com/elsewhere/entirely" };
    expect(offerFor(other)).toBeNull();
    const offer = offerFor(request);
    if (!offer) throw new Error("no offer");
    expect(fitsAllowance(offer, writeShape(opOf(request.operation), other, gh))).toBe(false);
  });

  test("a kept service an agent proposed offers no m until the user confirms it", () => {
    const proposed = serviceOf("proposed = true\n");
    expect(offerFor(labels(31), {}, proposed)).toBeNull();
  });

  test("a form body's field names are compared as a JSON body's keys are", () => {
    const arr = buildIndex({
      openapi: "3.0.3",
      info: { title: "x", version: "1" },
      paths: {
        "/items/{id}/tags": {
          post: {
            operationId: "tagItem",
            summary: "Tag an item",
            parameters: pathParams("id"),
            requestBody: {
              content: { "application/x-www-form-urlencoded": { schema: { type: "object" } } },
            },
          },
        },
      },
    });
    const op = arr.operations.find((o) => o.id === "tagItem");
    if (!op) throw new Error("no operation");
    const form = (body: Record<string, unknown>) =>
      buildRequest(gh, arr, "tagItem", { args: { id: "1" }, body });
    const offer = allowanceOffer(gh, op, form({ tag: "a" }), {
      granted: true,
      tried: false,
      batch: false,
    });
    if (!offer) throw new Error("no offer");
    expect(offer.body).toEqual(["tag"]);
    expect(fitsAllowance(offer, writeShape(op, form({ tag: "b" }), gh))).toBe(true);
    expect(fitsAllowance(offer, writeShape(op, form({ tag: "b", more: "c" }), gh))).toBe(false);
  });

  test("a held allowance covers a write only while the service is as it was and still offers it", () => {
    const first = labels(31);
    const offer = offerFor(first);
    if (!offer) throw new Error("no offer");
    const held = { ...offer, rev: 3 };
    const next = labels(32);
    const op = opOf(next.operation);
    expect(coveredBy(held, gh, op, next, 3)).toBe(true);
    // The file or token changed: another revision.
    expect(coveredBy(held, gh, op, next, 4)).toBe(false);
    // The entry in force no longer offers it, whatever the revision says.
    expect(coveredBy(held, serviceOf("write_allowance = false\n"), op, next, 3)).toBe(false);
    expect(coveredBy(held, serviceOf("proposed = true\n"), op, next, 3)).toBe(false);
    // Another shape.
    expect(coveredBy(held, gh, op, labels(32, { labels: ["x"] }, "other"), 3)).toBe(false);
    // A held allowance without a revision, or of another shape of data, covers nothing.
    expect(coveredBy({ ...offer }, gh, op, next, 3)).toBe(false);
    expect(coveredBy(null, gh, op, next, 3)).toBe(false);
  });

  test("a covered write a pause stopped gives its count back", () => {
    const q = granted();
    more(q, 1000);
    expect(q.takeWrite(1, KEY, 1000)?.used).toBe(1);
    expect(q.returnWrite(1, KEY, 1)).toBe(true);
    expect(q.writeAllowances(1000)).toEqual([{ conn: 1, key: KEY, left: 10, data: { key: KEY } }]);
    // Never past a fresh count, and not for an allowance that is gone.
    expect(q.returnWrite(1, KEY, 1)).toBe(false);
    q.endWrite(1, KEY);
    expect(q.returnWrite(1, KEY, 1)).toBe(false);
  });
});

describe("the review's second reading", () => {
  test("a count given back goes only to the allowance it was taken from", () => {
    const q = granted();
    more(q, 1000);
    const taken = q.takeWrite(1, KEY, 1000);
    if (!taken) throw new Error("not taken");
    // `m` again while that write is in flight: a new count of 10.
    more(q, 1100);
    const next = q.takeWrite(1, KEY, 1200);
    if (!next) throw new Error("not taken");
    expect(q.returnWrite(1, KEY, taken.gen)).toBe(false);
    expect(q.writeAllowances(1200)).toEqual([{ conn: 1, key: KEY, left: 9, data: { key: KEY } }]);
    expect(q.returnWrite(1, KEY, next.gen)).toBe(true);
    expect(q.writeAllowances(1300)).toEqual([{ conn: 1, key: KEY, left: 10, data: { key: KEY } }]);
  });

  test("a path segment with two arguments offers no m, since its split is a guess", () => {
    const two = buildIndex({
      openapi: "3.0.3",
      info: { title: "x", version: "1" },
      paths: {
        "/files/{a}.{b}/{c}": {
          post: {
            operationId: "putFile",
            summary: "Put a file",
            parameters: pathParams("a", "b", "c"),
            requestBody: jsonBody,
          },
        },
      },
    });
    const op = two.operations.find((o) => o.id === "putFile");
    if (!op) throw new Error("no operation");
    const r = buildRequest(gh, two, "putFile", {
      args: { a: "x", b: "y.z", c: "1" },
      body: { v: 1 },
    });
    expect(allowanceOffer(gh, op, r, { granted: true, tried: false, batch: false })).toBeNull();
  });
});

describe("an allowance names the operation's method and path", () => {
  // The same operation id at another method or path template, as a description downloaded
  // again or a local spec file edited can give it, with the same path parameters.
  const moved = (method: "post" | "put", path: string) =>
    buildIndex({
      ...DESCRIPTION,
      paths: {
        [path]: {
          [method]: {
            operationId: "issues/add-labels",
            summary: "Add labels to an issue",
            parameters: pathParams("owner", "repo", "issue_number"),
            requestBody: jsonBody,
          },
        },
      },
    });
  const write = (ix: ReturnType<typeof buildIndex>, n: number | string) =>
    buildRequest(gh, ix, "issues/add-labels", {
      args: { owner: "o", repo: "r", issue_number: n },
      body: { labels: ["triage"] },
    });

  test("the offer records the method and the path template of the write asked", () => {
    const offer = offerFor(labels(1));
    expect(offer?.method).toBe("POST");
    expect(offer?.path).toBe("/repos/{owner}/{repo}/issues/{issue_number}/labels");
  });

  test("an operation whose method or path template changed is not covered", () => {
    const offer = offerFor(labels(1));
    if (!offer) throw new Error("no offer");
    const held = { ...offer, rev: 0 };
    const same = moved("post", "/repos/{owner}/{repo}/issues/{issue_number}/labels");
    const sameOp = same.operations[0];
    if (!sameOp) throw new Error("no operation");
    expect(coveredBy(held, gh, sameOp, write(same, 2), 0)).toBe(true);
    for (const ix of [
      moved("put", "/repos/{owner}/{repo}/issues/{issue_number}/labels"),
      moved("post", "/repos/{owner}/{repo}/collaborators/{issue_number}"),
      moved("put", "/repos/{owner}/{repo}/collaborators/{issue_number}"),
    ]) {
      const op = ix.operations[0];
      if (!op) throw new Error("no operation");
      const later = write(ix, 2);
      expect(coveredBy(held, gh, op, later, 0)).toBe(false);
      expect(fitsAllowance(offer, writeShape(op, later, gh))).toBe(false);
    }
  });

  test("an operation whose path key's fixed query changed is not covered", () => {
    const first = moved("post", "/repos/{owner}/{repo}/issues/{issue_number}/labels?mode=a");
    const firstOp = first.operations[0];
    if (!firstOp) throw new Error("no operation");
    const offer = allowanceOffer(gh, firstOp, write(first, 1), {
      granted: true,
      tried: false,
      batch: false,
    });
    if (!offer) throw new Error("no offer");
    expect(offer.path).toBe("/repos/{owner}/{repo}/issues/{issue_number}/labels?mode=a");
    const held = { ...offer, rev: 0 };
    expect(coveredBy(held, gh, firstOp, write(first, 2), 0)).toBe(true);
    const later = moved("post", "/repos/{owner}/{repo}/issues/{issue_number}/labels?mode=b");
    const op = later.operations[0];
    if (!op) throw new Error("no operation");
    expect(coveredBy(held, gh, op, write(later, 2), 0)).toBe(false);
  });
});
