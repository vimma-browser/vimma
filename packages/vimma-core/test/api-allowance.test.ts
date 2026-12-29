// A standing allowance for writes of one operation (docs/specs/agent-apis.md behaviours 39 to 42
// and 50, decisions 37, 42 and 43, Delivery 13): when `m` is offered on a single write's
// question, the shape a later write must have to be covered, the count of 10, its ends in the
// gate's queue, and the words its question, its log rows, its notices and the status bar use.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { AgentQueue, mcpActivity } from "../src/agent/agent.ts";
import type { Admission } from "../src/agent/agent.ts";
import { Transcript } from "../src/agent/agent-chat.ts";
import { logCells, promptKey, questionLine } from "../src/agent/agent-prompt.ts";
import { recordLine, stoppedAtCheckpoint } from "../src/agent/agent-store.ts";
import {
  ALLOWANCE_WRITES,
  ALLOWANCE_MIN_BODY,
  RECORDED_ALLOWANCE_WRITES,
  writeKey,
  coveredBy,
  allowanceNotice,
  allowanceOffer,
  allowanceOutcome,
  allowancePath,
  allowanceStatus,
  fitsAllowance,
  readsAsLasting,
  batchAsk,
  writeAsk,
  writeCover,
  writeReading,
  writeShape,
} from "../src/api/api-allowance.ts";
import { callWhat } from "../src/api/api-agent.ts";
import { buildRequest } from "../src/api/api-request.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import type { ApiIndex } from "../src/api/openapi-index.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { buildRecordedRequest } from "../src/api/recorded-request.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";
import { statusSegments } from "../src/ui/statusbar.ts";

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
      op("placeOr\u200Bder"),
      op("x", "/orders/{id}/can\u200Dcel"),
      op("x", "/a", "Re\u00ADmoves a member"),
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

  // recorded-apis decision 49 (security.md M86): a published service's covered write keeps the
  // booleans and the small numbers of the one asked; its text stays free.
  test("a covered write keeps the booleans and small numbers of the one asked", () => {
    const create = (body: Record<string, unknown>) =>
      buildRequest(gh, index, "issues/create", { args: { owner: "o", repo: "r" }, body });
    const asked = { title: "t", locked: false, milestone: null, weight: 3, id: 123456 };
    const made = offerFor(create(asked));
    if (!made) throw new Error("no offer");
    const fits = (over: Record<string, unknown>) => {
      const r = create({ ...asked, ...over });
      return fitsAllowance(made, writeShape(opOf(r.operation), r, gh));
    };
    expect(fits({ title: "a title of several words", weight: 6, id: 99 })).toBe(true);
    expect(fits({ locked: true })).toBe(false);
    expect(fits({ milestone: 4 })).toBe(false);
    expect(fits({ milestone: true })).toBe(false);
    // A longer number stays a value, and never becomes a yes/no or null the user did not see.
    expect(fits({ id: true })).toBe(false);
    expect(fits({ id: null })).toBe(false);
    expect(fits({ weight: 11 })).toBe(false);
    // A held value never becomes a list or an object, empty or not.
    for (const v of [[], {}, [true], { v: false }])
      expect(fits({ locked: v }), String(v)).toBe(false);
    for (const v of [[999999], { v: 999999 }]) expect(fits({ weight: v })).toBe(false);
    // A body past the leaves Vimma reads offers no m and is never covered.
    const many = Array.from({ length: 2001 }, () => 0);
    expect(fits({ title: many })).toBe(false);
    expect(offerFor(create({ ...asked, title: many }))).toBeNull();
  });

  // recorded-apis decision 49: a list stays a list and an object an object, a list holds at
  // most 10 elements or twice the most asked, and the small numbers of one field path add up to
  // at most 10 or twice their sum asked.
  test("a covered write keeps its lists and objects, their lengths and its numbers' sums", () => {
    const create = (body: Record<string, unknown>, draft = "1") =>
      buildRequest(gh, index, "issues/create", { args: { owner: "o", repo: "r", draft }, body });
    const asked = {
      flags: [false],
      items: [{ sku: "a", qty: 1 }],
      order: { qty: 1 },
      lines: [],
      qty: "1",
      gift: "false",
    };
    const made = offerFor(create(asked));
    if (!made) throw new Error("no offer");
    const fits = (over: Record<string, unknown>, draft = "1") => {
      const r = create({ ...asked, ...over }, draft);
      return fitsAllowance(made, writeShape(opOf(r.operation), r, gh));
    };
    expect(fits({})).toBe(true);
    for (const v of [true, "do something else", 5000, {}]) expect(fits({ flags: v })).toBe(false);
    expect(fits({ items: 5000 })).toBe(false);
    expect(fits({ items: ["text here"] })).toBe(false);
    expect(fits({ order: [{ qty: 1 }] })).toBe(false);
    // No number of any size where the write asked had none; text there stays free.
    expect(fits({ order: { qty: 1, tip: 5000 } })).toBe(false);
    expect(fits({ order: { qty: 1, discount: -1 } })).toBe(false);
    expect(fits({ order: { qty: 1, extra: 1000.5 } })).toBe(false);
    expect(fits({ order: { qty: 1, extra: "5000" } })).toBe(false);
    expect(fits({ order: { qty: 1, note: "leave it at the door" } })).toBe(true);
    const line = (qty: number) => ({ sku: "a", qty });
    expect(fits({ items: Array.from({ length: 10 }, () => line(1)) })).toBe(true);
    expect(fits({ items: Array.from({ length: 11 }, () => line(0)) })).toBe(false);
    expect(fits({ items: [line(4), line(4), line(2)] })).toBe(true);
    expect(fits({ items: [line(4), line(4), line(4)] })).toBe(false);
    // No boolean, null or small number where the write asked had none.
    expect(fits({ order: { qty: 1, express: true } })).toBe(false);
    expect(fits({ lines: [{ qty: 900 }] })).toBe(false);
    expect(fits({ lines: [{ note: "text of the line" }] })).toBe(true);
    for (const n of ["1e3", "1,5", "0x10"]) expect(fits({ lines: [{ note: n }] }), n).toBe(false);
    // A number or a yes/no sent as text binds as the value would.
    expect(fits({ qty: "2" })).toBe(true);
    expect(fits({ qty: "900" })).toBe(false);
    expect(fits({ qty: 2 })).toBe(false);
    expect(fits({ gift: "true" })).toBe(false);
    // A query value of up to three digits binds as a number.
    expect(fits({}, "2")).toBe(true);
    expect(fits({}, "900")).toBe(false);
  });

  test("a body whose field path mixes numbers or yes/no values with other kinds offers no m", () => {
    const create = (body: Record<string, unknown>) =>
      buildRequest(gh, index, "issues/create", { args: { owner: "o", repo: "r" }, body });
    expect(offerFor(create({ lines: [{ qty: 1 }, { qty: "x1" }] }))).toBeNull();
    expect(offerFor(create({ lines: [{ v: true }, { v: "text" }] }))).toBeNull();
    expect(offerFor(create({ lines: [{ v: [] }, { v: {} }] }))).toBeNull();
    // Text and ids together, and null beside text, stay free.
    expect(offerFor(create({ labels: ["bug", "help wanted"] }))).not.toBeNull();
    expect(offerFor(create({ lines: [{ note: null }, { note: "at the door" }] }))).not.toBeNull();
  });

  // agent-chat-v2 V32: the record line of an allowance's writes names the operation's path from
  // the host, as the line of each write asked names it, its base's path included.
  test("an allowance's path in its record line starts at the host, under the service's base", () => {
    const under = (base: string) => {
      const s = parseServiceFile(
        "ghe.toml",
        `spec = "https://example.com/gh.json"\nbase = "${base}"\n`,
      ).service;
      if (!s) throw new Error("the fixture service file did not parse");
      return allowancePath(s, opOf("issues/add-labels"));
    };
    expect(allowancePath(gh, opOf("issues/add-labels"))).toBe(
      "/repos/{owner}/{repo}/issues/{issue_number}/labels",
    );
    expect(under("https://ghe.example/api/v3")).toBe(
      "/api/v3/repos/{owner}/{repo}/issues/{issue_number}/labels",
    );
    expect(under("https://ghe.example/api/v3/")).toBe(
      "/api/v3/repos/{owner}/{repo}/issues/{issue_number}/labels",
    );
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
    ).toBe("▲ github 7 more writes");
    // One left is one write; the operation is not named, since its id is not the user's word
    // and the question that made the allowance named its address.
    expect(
      allowanceStatus([{ left: 1, data: { service: "shop", op: "post-api-basket-items" } }]),
    ).toBe("▲ shop 1 more write");
    expect(
      allowanceStatus([
        { left: 7, data: { service: "github", op: "issues/add-labels" } },
        { left: 2, data: { service: "github", op: "issues/create" } },
      ]),
    ).toBe("▲ github 2 more writes +1 allowance");
    // The others are counted as allowances, so that `+2` is not read as two more writes.
    expect(
      allowanceStatus([
        { left: 7, data: { service: "github", op: "issues/add-labels" } },
        { left: 2, data: { service: "github", op: "issues/create" } },
        { left: 9, data: { service: "shop", op: "post-api-basket-items" } },
      ]),
    ).toBe("▲ github 2 more writes +2 allowances");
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
      agent: { waiting: 0, minutes: 9, ran: false, allowance: "▲ github 7 more writes" },
    });
    expect(bar.find((s) => s.id === "agent")?.text).toBe("▲ github 7 more writes");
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
    // host/agent-ui.mts passes noGrant for every checkpoint, and an API write is one.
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

// docs/specs/recorded-apis.md behaviours 36 to 40, decisions 23 and 24, security M89: a recorded
// write offers `m` with a count of 50; the allowance is bound to the operation as recorded (the
// diff's callShape), to the caller's container and to the recorded host; password, email and
// phone withhold it, in field and variable names too; the last path argument is free only with a
// digit in it.
describe("a recorded service", () => {
  const FIXTURE: RecordedDescription = JSON.parse(
    readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
  const fixtureOp = (id: string) =>
    FIXTURE.operations.find((o) => o.id === id) as RecordedOperation;
  const PRODUCT = fixtureOp("get-api-products-p1");
  const SEARCH = fixtureOp("api:query-SearchProducts");
  const BASKET = fixtureOp("post-api-basket-items");
  /** A REST write of the site, like the fixture's basket write. */
  const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({
    ...BASKET,
    ...over,
  });
  const LINES = rest({
    id: "post-api-basket-lines",
    path: "/api/basket/lines",
    body: { type: "json", fields: { productId: "string", quantity: "number" } },
  });
  const LINE = rest({
    id: "put-api-basket-lines-p1",
    method: "PUT",
    path: "/api/basket/lines/{p1}",
    body: { type: "json", fields: { quantity: "number" } },
  });
  const LINE_DELETE = rest({
    id: "delete-api-basket-lines-p1",
    method: "DELETE",
    path: "/api/basket/lines/{p1}",
    body: null,
  });
  const CART = rest({ id: "post-cart-p1", path: "/cart/{p1}", body: null, derived: [] });
  const BASKET_LINE = rest({
    id: "post-api-baskets-p1-lines-p2",
    path: "/api/baskets/{p1}/lines/{p2}",
    body: { type: "json", fields: { quantity: "number" } },
  });
  const ME = rest({
    id: "patch-api-me",
    method: "PATCH",
    path: "/api/me",
    body: { type: "json", fields: { name: "string", email: "string" } },
  });
  const CUSTOMER = rest({
    id: "post-api-customer",
    path: "/api/customer",
    body: { type: "json", fields: { customer: { name: "string", phoneNumber: "string" } } },
  });
  const ACCOUNT = rest({
    id: "post-api-account",
    path: "/api/account",
    body: { type: "json", fields: { settings: { newPassword: "string" } } },
  });
  const ADDRESS = rest({
    id: "post-api-address",
    path: "/api/address",
    body: {
      type: "json",
      fields: { address: { street: "string", city: "string" }, note: "string" },
    },
  });
  const SUBSCRIPTION = rest({ id: "post-api-subscription-x", path: "/api/subscription/x" });
  const ARCHIVE_ID = rest({ id: "post-api-x-archive", path: "/api/x" });
  const ARCHIVE_PATH = rest({ id: "post-api-x", path: "/api/x/archive" });
  /** A GraphQL mutation of the site, by POST or by GET. */
  const gql = (
    name: string,
    transport: "post" | "get" = "post",
    type: "mutation" | "unknown" = "mutation",
    variables: Record<string, string> = { productId: "string", quantity: "number" },
  ): RecordedOperation => ({
    ...SEARCH,
    id: `api:${type === "unknown" ? "graphql" : type}-${name}${transport === "get" ? "-get" : ""}`,
    read: false,
    method: transport === "post" ? "POST" : "GET",
    graphql: { name, type, variables, hash: "1".repeat(64), document: null, transport },
  });
  const ADD = gql("AddToCart");
  const ADD_GET = gql("AddToCart", "get");
  const UNKNOWN = gql("AddToCart", "post", "unknown");
  // The word in the GraphQL name only, not in the id.
  const INVITE = { ...gql("SendInvite"), id: "api:mutation-x" };
  const INPUT = gql("UpdateLine", "post", "mutation", { input: "object" });
  const INPUT_GET = gql("UpdateLine", "get", "mutation", { input: "object" });
  const CONTACT = gql("UpdateContact", "post", "mutation", { input: "object" });
  const FROM_READ = rest({
    id: "post-api-wishlist",
    path: "/api/wishlist",
    derived: [{ header: "X-CSRF-Token", from: { operation: PRODUCT.id, field: "id" } }],
  });
  const OTHER_HOST = rest({ id: "api:post-api-basket-lines", host: "api.shop.example" });
  const OPS = [
    PRODUCT,
    LINES,
    LINE,
    LINE_DELETE,
    CART,
    BASKET_LINE,
    ME,
    CUSTOMER,
    ACCOUNT,
    ADDRESS,
    SUBSCRIPTION,
    ARCHIVE_ID,
    ARCHIVE_PATH,
    ADD,
    ADD_GET,
    UNKNOWN,
    INVITE,
    INPUT,
    INPUT_GET,
    CONTACT,
    FROM_READ,
    OTHER_HOST,
  ];
  const describing = (ops: RecordedOperation[]): RecordedDescription => ({
    ...FIXTURE,
    operations: ops,
  });
  const INDEX = recordedIndex(describing(OPS));
  const shopOf = (extra = "") => {
    const s = parseServiceFile(
      "shop.toml",
      `source = "recorded"\nsite = "shop.example"\nonly = ["post-api-basket-lines"]\n` +
        `write = true\n${extra}`,
    ).service;
    if (!s) throw new Error("the recorded service file did not parse");
    return { ...s, only: INDEX.operations.map((o) => o.id) };
  };
  const SHOP = shopOf();
  const CONTAINER = 7;
  const send = (
    id: string,
    input: { args?: Record<string, unknown>; body?: unknown } = {},
    index: ApiIndex = INDEX,
  ) =>
    buildRecordedRequest(
      { ...SHOP, site: "shop.example", only: index.operations.map((o) => o.id) },
      index,
      id,
      input,
    );
  const entry = (id: string, index: ApiIndex = INDEX) => {
    const op = index.operations.find((o) => o.id === id);
    if (!op) throw new Error(`no operation ${id}`);
    return op;
  };
  const offer = (
    request: ReturnType<typeof send>,
    where: Partial<{ granted: boolean; tried: boolean; batch: boolean; container: unknown }> = {},
    service = SHOP,
    index: ApiIndex = INDEX,
  ) =>
    allowanceOffer(service, entry(request.operation, index), request, {
      granted: true,
      tried: false,
      batch: false,
      container: CONTAINER,
      ...where,
    } as never);
  const line = (p1: unknown, quantity = 2) => send(LINE.id, { args: { p1 }, body: { quantity } });
  const lines = (productId: string, quantity = 1) =>
    send(LINES.id, { body: { productId, quantity } });
  const covers = (
    held: unknown,
    request: ReturnType<typeof send>,
    { container = CONTAINER, index = INDEX, rev = 1, service = SHOP } = {},
  ) => coveredBy(held, service, entry(request.operation, index), request, rev, container as never);

  test("m is offered with a count of 50", () => {
    expect(RECORDED_ALLOWANCE_WRITES).toBe(50);
    expect(ALLOWANCE_WRITES).toBe(10);
    expect(SHOP.writeAllowance).toBe(true);
    const o = offer(lines("771"));
    expect(o).toMatchObject({
      key: writeKey(SHOP, LINES.id),
      service: "shop",
      origin: "https://shop.example",
      op: LINES.id,
      method: "POST",
      count: 50,
      container: CONTAINER,
      session: "shop.example",
      shape: entry(LINES.id).recorded?.shape,
      fixed: [],
      free: null,
    });
    expect(typeof o?.shape).toBe("string");
    // As for a published service: a grant, a single write, not a tried service.
    expect(offer(lines("771"), { granted: false })).toBeNull();
    expect(offer(lines("771"), { batch: true })).toBeNull();
    expect(offer(lines("771"), { tried: true })).toBeNull();
    expect(offer(lines("771"), {}, shopOf("write_allowance = false\n"))).toBeNull();
    expect(offer(lines("771"), {}, shopOf("proposed = true\n"))).toBeNull();
    // The caller's container is what the allowance is bound to: without one, no `m`.
    for (const container of [undefined, null, -1, 1.5, "7"]) {
      expect(offer(lines("771"), { container }), String(container)).toBeNull();
    }
    expect(offer(lines("771"), { container: 0 })?.container).toBe(0);
  });

  test("an operation and its service agree on being recorded, and an entry without its shape offers nothing", () => {
    const req = lines("771");
    const op = entry(LINES.id);
    const where = { granted: true, tried: false, batch: false, container: CONTAINER };
    expect(allowanceOffer({ ...SHOP, source: "published" }, op, req, where)).toBeNull();
    expect(allowanceOffer(gh, op, req, where)).toBeNull();
    const plainOp = { ...op, recorded: undefined };
    expect(allowanceOffer(SHOP, plainOp, req, where)).toBeNull();
    const noShape = { ...op, recorded: { ...op.recorded!, shape: undefined as never } };
    expect(allowanceOffer(SHOP, noShape, req, where)).toBeNull();
    expect(allowanceOffer(SHOP, op, req, where)?.shape).toBe(op.recorded?.shape);
  });

  test("a form body offers no m: each such write asks; JSON sent as text/plain does", () => {
    const kinds: RecordedOperation["body"][] = [
      { type: "form", fields: { productId: "string", quantity: "string" } },
      {
        type: "json",
        contentType: "text/plain",
        fields: { productId: "string", quantity: "number" },
      },
    ];
    const offered = kinds.map((body) => {
      const index = recordedIndex(describing([{ ...LINES, body }]));
      const req = send(LINES.id, { body: { productId: "771", quantity: 1 } }, index);
      return offer(req, {}, SHOP, index) !== null;
    });
    expect(offered).toEqual([false, true]);
  });

  test("a list body offers no m and fits no allowance: each such write asks (decision 48)", () => {
    const list = {
      ...LINES,
      body: {
        type: "json",
        list: true,
        fields: LINES.body?.type === "json" ? LINES.body.fields : {},
      },
    } as RecordedOperation;
    const index = recordedIndex(describing([list]));
    const req = send(list.id, { body: [{ productId: "771", quantity: 1 }] }, index);
    expect(req.body).toBe('[{"productId":"771","quantity":1}]');
    expect(offer(req, {}, SHOP, index)).toBeNull();
    expect(writeShape(entry(list.id, index), req, SHOP).matched).toBe(false);
    // Whatever the request's body reads as, an entry with a list body offers no m.
    const object = send(LINES.id, { body: { productId: "771", quantity: 1 } });
    expect(offer(object)).not.toBeNull();
    expect(
      allowanceOffer(SHOP, entry(list.id, index), object, {
        granted: true,
        tried: false,
        batch: false,
        container: CONTAINER,
      } as never),
    ).toBeNull();
  });

  test("an address that is not https on the recorded host, with no user name, fits nothing", () => {
    const req = lines("771");
    const op = entry(LINES.id);
    for (const url of [
      "http://shop.example/api/basket/lines",
      "https://user@shop.example/api/basket/lines",
      "https://user:pw@shop.example/api/basket/lines",
      "https://shop.example:8443/api/basket/lines",
      "https://www.shop.example/api/basket/lines",
      "https://shop.example/api/basket/lines/x",
    ]) {
      expect(writeShape(op, { ...req, url }, SHOP).matched, url).toBe(false);
      expect(offer({ ...req, url }), url).toBeNull();
    }
    expect(writeShape(op, req, SHOP).matched).toBe(true);
  });

  test("readsAsLasting reads a recorded operation's names without a request too", () => {
    expect(readsAsLasting(entry(ARCHIVE_ID.id))).toBe(true);
    expect(readsAsLasting(entry(INVITE.id))).toBe(true);
    expect(readsAsLasting(entry(LINES.id))).toBe(false);
    const emailOp = rest({ id: "post-api-x-y", path: "/api/email" });
    expect(readsAsLasting(entry(emailOp.id, recordedIndex(describing([emailOp]))))).toBe(true);
    // A published operation is read as before, with or without a request.
    expect(readsAsLasting({ id: "users/update", path: "/user", summary: "email" })).toBe(false);
  });

  test("m is offered with a derived value and for a GraphQL operation of unknown type", () => {
    expect(entry(FROM_READ.id).recorded?.derived).toHaveLength(1);
    expect(offer(send(FROM_READ.id, { body: { productId: "1" } }))?.count).toBe(50);
    expect(offer(send(UNKNOWN.id, { body: { productId: "1" } }))?.count).toBe(50);
    expect(offer(send(ADD.id, { body: { productId: "1" } }))?.count).toBe(50);
  });

  test("m is never offered for DELETE or a word of the list in an id, a path, a GraphQL name or a path argument", () => {
    expect(offer(send(LINE_DELETE.id, { args: { p1: "771" } }))).toBeNull();
    // DELETE by its method alone, whatever its id says.
    const plainDelete = { ...LINE_DELETE, id: "x-lines-p1" };
    const own = recordedIndex(describing([plainDelete]));
    expect(readsAsLasting(entry(plainDelete.id, own))).toBe(false);
    expect(offer(send(plainDelete.id, { args: { p1: "771" } }, own), {}, SHOP, own)).toBeNull();
    expect(offer(send(SUBSCRIPTION.id, { body: {} }))).not.toBeNull();
    expect(offer(send(ARCHIVE_ID.id, { body: {} }))).toBeNull();
    expect(offer(send(ARCHIVE_PATH.id, { body: {} }))).toBeNull();
    expect(offer(send(INVITE.id, { body: { productId: "1" } }))).toBeNull();
    // A path argument's value holds the action.
    for (const p1 of ["remove-771", "cancel", "771-send", "Publish"]) {
      expect(offer(line(p1)), p1).toBeNull();
    }
    expect(offer(line("771"))).not.toBeNull();
    // A payment word in a path argument is refused before it is asked (behaviour 23), and
    // withholds `m` all the same if such a request reached the offer.
    expect(() => line("checkout")).toThrow(/order or payment word/);
    const built = line("771");
    const tampered = { ...built, url: built.url.replace("/771", "/pay-771") };
    expect(offer(tampered)).toBeNull();
    expect(readsAsLasting(entry(LINE.id), tampered)).toBe(true);
    expect(readsAsLasting(entry(LINE.id), built)).toBe(false);
  });

  test("password, email and phone withhold m, in a field or variable name too, at any depth", () => {
    // A top-level body field.
    expect(offer(send(ME.id, { body: { name: "Ann" } }))).not.toBeNull();
    expect(offer(send(ME.id, { body: { email: "a@example.com" } }))).toBeNull();
    expect(offer(send(ME.id, { body: { name: "Ann", email: "a@example.com" } }))).toBeNull();
    // One level down in a field whose value is an object.
    expect(offer(send(CUSTOMER.id, { body: { customer: { name: "Ann" } } }))).not.toBeNull();
    expect(
      offer(send(CUSTOMER.id, { body: { customer: { name: "Ann", phoneNumber: "1" } } })),
    ).toBeNull();
    expect(offer(send(ACCOUNT.id, { body: { settings: { newPassword: "x" } } }))).toBeNull();
    // A variable, and a variable's field one level down, by POST and by GET.
    expect(offer(send(CONTACT.id, { body: { input: { name: "Ann" } } }))).not.toBeNull();
    expect(offer(send(CONTACT.id, { body: { input: { email: "a@example.com" } } }))).toBeNull();
    const phoneVar = gql("SetX", "get", "mutation", { phone: "string" });
    const phoneIndex = recordedIndex(describing([phoneVar]));
    expect(
      offer(send(phoneVar.id, { body: { phone: "1" } }, phoneIndex), {}, SHOP, phoneIndex),
    ).toBeNull();
    // Deeper than one level is read too (review): a name there is as unseen.
    expect(offer(send(ADDRESS.id, { body: { address: { street: { email: "x" } } } }))).toBeNull();
    // In an id, a path, a GraphQL name or a path argument.
    expect(offer(line("email-771"))).toBeNull();
    const emailOp = rest({ id: "post-api-email", path: "/api/email" });
    const pw = { ...gql("ChangePassword"), id: "api:mutation-y" };
    const own = recordedIndex(describing([emailOp, pw]));
    expect(offer(send(emailOp.id, { body: {} }, own), {}, SHOP, own)).toBeNull();
    expect(offer(send(pw.id, { body: {} }, own), {}, SHOP, own)).toBeNull();
    // A published service's offer reads no field names (agent-apis behaviour 50 is unchanged).
    const users = buildRequest(gh, index, "users/update", { body: { email: "x" } });
    expect(offerFor(users)).not.toBeNull();
  });

  test("a covered write has the field names of the one asked, at every depth", () => {
    const asked = send(ADDRESS.id, { body: { address: { street: "a", city: "b" }, note: "n" } });
    const held = { ...offer(asked), rev: 1 };
    expect(
      covers(held, send(ADDRESS.id, { body: { address: { street: "c", city: "d" }, note: "" } })),
    ).toBe(true);
    expect(covers(held, send(ADDRESS.id, { body: { address: { street: "c" }, note: "" } }))).toBe(
      false,
    );
    expect(
      covers(
        held,
        send(ADDRESS.id, { body: { address: { street: "c", city: "d", zip: "1" }, note: "" } }),
      ),
    ).toBe(false);
    expect(covers(held, send(ADDRESS.id, { body: { address: "c", note: "" } }))).toBe(false);
    // The order of the fields is no change.
    expect(
      covers(held, send(ADDRESS.id, { body: { note: "", address: { city: "d", street: "c" } } })),
    ).toBe(true);
    // A top-level name with a dot is not a field one level down.
    const dotted = rest({
      id: "post-api-dotted",
      path: "/api/dotted",
      body: { type: "json", fields: { a: { b: "string" }, "a.b": "string" } },
    });
    const own = recordedIndex(describing([dotted]));
    const first = send(dotted.id, { body: { a: { b: "x" } } }, own);
    const dotHeld = { ...offer(first, {}, SHOP, own), rev: 1 };
    expect(covers(dotHeld, send(dotted.id, { body: { a: { b: "y" } } }, own), { index: own })).toBe(
      true,
    );
    expect(
      covers(dotHeld, send(dotted.id, { body: { a: 1, "a.b": "y" } }, own), { index: own }),
    ).toBe(false);
  });

  test("a covered GraphQL write has the variables and their fields of the one asked, by POST and by GET", () => {
    for (const op of [INPUT, INPUT_GET]) {
      const asked = send(op.id, { body: { input: { lineId: "771", quantity: 2 } } });
      const o = offer(asked);
      expect(o, op.id).not.toBeNull();
      const held = { ...o, rev: 1 };
      expect(
        covers(held, send(op.id, { body: { input: { lineId: "772", quantity: 5 } } })),
        op.id,
      ).toBe(true);
      // Another field one level down, one more, one fewer.
      expect(covers(held, send(op.id, { body: { input: { lineId: "772", note: "x" } } }))).toBe(
        false,
      );
      expect(covers(held, send(op.id, { body: { input: { lineId: "772" } } }))).toBe(false);
      expect(covers(held, send(op.id, { body: {} }))).toBe(false);
      // The variables' length as JSON is the body's: twice, or 2,000 characters.
      const long = "x".repeat(2100);
      expect(covers(held, send(op.id, { body: { input: { lineId: long, quantity: 1 } } }))).toBe(
        false,
      );
    }
    // Top-level variables too.
    const held = { ...offer(send(ADD_GET.id, { body: { productId: "1", quantity: 1 } })), rev: 1 };
    expect(covers(held, send(ADD_GET.id, { body: { productId: "2", quantity: 3 } }))).toBe(true);
    expect(covers(held, send(ADD_GET.id, { body: { productId: "2" } }))).toBe(false);
  });

  test("a last path argument with a digit is free, and one without is fixed", () => {
    const o = offer(line("771"));
    expect(o).toMatchObject({ fixed: [], free: "p1" });
    const held = { ...o, rev: 1 };
    expect(covers(held, line("772", 5))).toBe(true);
    expect(covers(held, line("sku-9"))).toBe(true);
    // A covered write's free argument must hold a digit too.
    expect(covers(held, line("all"))).toBe(false);
    expect(covers(held, line("add"))).toBe(false);
    // Without a digit the last argument is fixed, and the hint shows its value.
    const add = offer(send(CART.id, { args: { p1: "add" } }));
    expect(add).toMatchObject({ fixed: [{ name: "p1", value: "add" }], free: null });
    const addHeld = { ...add, rev: 1 };
    expect(covers(addHeld, send(CART.id, { args: { p1: "add" } }))).toBe(true);
    expect(covers(addHeld, send(CART.id, { args: { p1: "ADD" } }))).toBe(false);
    expect(covers(addHeld, send(CART.id, { args: { p1: "clear" } }))).toBe(false);
    expect(covers(addHeld, send(CART.id, { args: { p1: "share" } }))).toBe(false);
    expect(covers(addHeld, send(CART.id, { args: { p1: "7" } }))).toBe(false);
    // A container's argument before the last is fixed; the last is free with a digit.
    const bl = offer(
      send(BASKET_LINE.id, { args: { p1: "b1", p2: "771" }, body: { quantity: 1 } }),
    );
    expect(bl).toMatchObject({ fixed: [{ name: "p1", value: "b1" }], free: "p2" });
    const blHeld = { ...bl, rev: 1 };
    const bline = (p1: string, p2: string) =>
      send(BASKET_LINE.id, { args: { p1, p2 }, body: { quantity: 2 } });
    expect(covers(blHeld, bline("b1", "772"))).toBe(true);
    expect(covers(blHeld, bline("b2", "772"))).toBe(false);
    // The hint names the free one by its place.
    const what = { ...callWhat(line("771"), { session: "shop.example" }), more: o };
    expect(
      questionLine(
        { tool: "vimma_api_call", label: { client: "claude-code" }, what },
        {
          grantMinutes: 0,
        },
      ).hint,
    ).toBe(
      "y send it · m this and 50 more to this address with any last id, any values · n stop · " +
        ":mcp request shows it whole",
    );
  });

  test("an operation the diff calls changed, or whose derived value's read changed, is not covered", () => {
    const held = { ...offer(lines("771")), rev: 1 };
    const again = (ops: RecordedOperation[]) => recordedIndex(describing(ops));
    const replaced = (id: string, change: Partial<RecordedOperation>) =>
      again(OPS.map((o) => (o.id === id ? { ...o, ...change } : o)));
    // Recorded again unchanged, or with only what the diff ignores changed: still covered.
    expect(covers(held, lines("772"), { index: again(structuredClone(OPS)) })).toBe(true);
    expect(
      covers(held, lines("772"), { index: replaced(LINES.id, { seen: 99, status: 201 }) }),
    ).toBe(true);
    for (const change of [
      { headers: ["X-CSRF-Token", "X-Other"] },
      { replyAlways: ["items"] },
      { status: 302 },
      { derived: [] },
      { reply: { items: "array" } },
      { query: ["lang"] },
    ] as Partial<RecordedOperation>[]) {
      const index = replaced(LINES.id, change);
      expect(covers(held, lines("772"), { index }), JSON.stringify(change)).toBe(false);
    }
    // The read a derived value comes from.
    const wish = { ...offer(send(FROM_READ.id, { body: { productId: "1" } })), rev: 1 };
    const next = send(FROM_READ.id, { body: { productId: "2" } });
    expect(covers(wish, next)).toBe(true);
    const index = replaced(PRODUCT.id, { reply: { ...PRODUCT.reply, sku: "string" } });
    expect(covers(wish, next, { index })).toBe(false);
    // A held allowance of a published service never covers a recorded write.
    const plain: Record<string, unknown> = { ...held };
    delete plain.shape;
    delete plain.container;
    expect(covers(plain, lines("772"))).toBe(false);
  });

  test("a write on another host of the site is not covered", () => {
    const held = { ...offer(lines("771")), rev: 1 };
    // The same id on another host is another operation in the index; its address is not the
    // recorded host's, so it neither matches nor fits.
    const elsewhere = send(OTHER_HOST.id, { body: { productId: "1", quantity: 1 } });
    expect(covers(held, elsewhere)).toBe(false);
    const moved = { ...lines("772"), url: "https://api.shop.example/api/basket/lines" };
    expect(covers(held, moved)).toBe(false);
    expect(writeShape(entry(LINES.id), moved, SHOP).matched).toBe(false);
    expect(offer(moved)).toBeNull();
    expect(writeShape(entry(LINES.id), lines("772"), SHOP).matched).toBe(true);
  });

  test("a write of another container is not covered", () => {
    const held = { ...offer(lines("771")), rev: 1 };
    expect(covers(held, lines("772"))).toBe(true);
    expect(covers(held, lines("772"), { container: CONTAINER + 1 })).toBe(false);
    expect(covers(held, lines("772"), { container: 0 })).toBe(false);
    expect(covers(held, lines("772"), { container: null as never })).toBe(false);
  });

  test("a name two levels down, or in a list's elements, is read and compared too (review)", () => {
    const deep = rest({
      id: "post-api-orders-x",
      path: "/api/lines",
      body: { type: "json", fields: { lines: "array", user: "object" } },
    });
    const own = recordedIndex(describing([deep]));
    const sendDeep = (body: unknown) => send(deep.id, { body }, own);
    const offerDeep = (body: unknown) => offer(sendDeep(body), {}, SHOP, own);
    expect(offerDeep({ lines: [{ productId: "771", quantity: 1 }] })).not.toBeNull();
    expect(offerDeep({ lines: [{ productId: "771", email: "x" }] })).toBeNull();
    expect(offerDeep({ user: { profile: { phone: "1" } } })).toBeNull();
    const held = { ...offerDeep({ lines: [{ productId: "771", quantity: 1 }] }), rev: 1 };
    const coversDeep = (body: unknown) => covers(held, sendDeep(body), { index: own });
    expect(
      coversDeep({
        lines: [
          { productId: "772", quantity: 3 },
          { productId: "7", quantity: 1 },
        ],
      }),
    ).toBe(true);
    expect(coversDeep({ lines: [{ productId: "772", note: "x" }] })).toBe(false);
    expect(coversDeep({ lines: [{ productId: "772", quantity: 1, gift: { to: "x" } }] })).toBe(
      false,
    );
    // Deeper than it reads: no `m`, since what is below would go unseen.
    let nested: unknown = { leaf: 1 };
    for (let i = 0; i < 10; i++) nested = { a: nested };
    expect(offerDeep({ user: nested })).toBeNull();
  });

  test("a method override in a query or field name never offers m, and a query value without a digit is fixed (review)", () => {
    const change = rest({
      id: "post-cart-change",
      path: "/cart/change",
      query: ["_method", "action", "line"],
      body: { type: "json", fields: { quantity: "number", _method: "string" } },
    });
    const own = recordedIndex(describing([change]));
    const sendChange = (args: Record<string, unknown>, body: unknown = { quantity: 1 }) =>
      send(change.id, { args, body }, own);
    const offerChange = (args: Record<string, unknown>, body?: unknown) =>
      offer(sendChange(args, body), {}, SHOP, own);
    expect(offerChange({ _method: "DELETE" })).toBeNull();
    expect(offerChange({}, { quantity: 1, _method: "DELETE" })).toBeNull();
    const asked = offerChange({ action: "add", line: "771" });
    expect(asked).not.toBeNull();
    const held = { ...asked, rev: 1 };
    const coversChange = (args: Record<string, unknown>) =>
      covers(held, sendChange(args), { index: own });
    expect(coversChange({ action: "add", line: "772" })).toBe(true);
    expect(coversChange({ action: "remove", line: "772" })).toBe(false);
    expect(coversChange({ action: "add", line: "all" })).toBe(false);
  });

  test("a value that names the action, in a query or a body, is read for the words (second review)", () => {
    const cart = rest({
      id: "post-api-cart",
      path: "/api/cart",
      query: ["action"],
      body: { type: "json", fields: { action: "string", id: "string", note: "string" } },
    });
    const own = recordedIndex(
      describing([cart, gql("SetLine", "post", "mutation", { action: "string" })]),
    );
    const sendCart = (args: Record<string, unknown>, body: unknown) =>
      send(cart.id, { args, body }, own);
    const offerCart = (args: Record<string, unknown>, body: unknown) =>
      offer(sendCart(args, body), {}, SHOP, own);
    expect(offerCart({}, { action: "add", id: "5" })).not.toBeNull();
    expect(offerCart({}, { action: "delete", id: "5" })).toBeNull();
    expect(offerCart({ action: "delete" }, { id: "5" })).toBeNull();
    expect(offerCart({ action: "remove" }, { id: "5" })).toBeNull();
    // A covered write re-reads its own values: an add's allowance never covers a remove.
    const held = { ...offerCart({}, { action: "add", id: "5" }), rev: 1 };
    expect(covers(held, sendCart({}, { action: "add", id: "6" }), { index: own })).toBe(true);
    expect(covers(held, sendCart({}, { action: "remove", id: "6" }), { index: own })).toBe(false);
    // Free text is not read: a note may say anything.
    expect(
      offerCart({}, { action: "add", id: "5", note: "please send it before noon" }),
    ).not.toBeNull();
    // A GraphQL enum variable too.
    const set = "api:mutation-SetLine";
    expect(offer(send(set, { body: { action: "REMOVE" } }, own), {}, SHOP, own)).toBeNull();
    expect(offer(send(set, { body: { action: "ADD" } }, own), {}, SHOP, own)).not.toBeNull();
  });

  test("a one-token value of any length up to 64, digits and letters of any script, and every query value are read (third review)", () => {
    const set = gql("SetLine", "post", "mutation", { action: "string" });
    const cart = rest({ id: "post-api-cart", path: "/api/cart", query: ["action"], body: null });
    const own = recordedIndex(describing([set, cart]));
    const offerSet = (action: string) =>
      offer(send(set.id, { body: { action } }, own), {}, SHOP, own);
    for (const action of ["REMOVE_V2", "REMOVE_ALL_LINES_FROM_THE_CURRENT_CART", "köp"]) {
      expect(offerSet(action), action).toBeNull();
    }
    expect(offerSet("ADD_V2")).not.toBeNull();
    const offerCart = (action: string) =>
      offer(send(cart.id, { args: { action } }, own), {}, SHOP, own);
    expect(offerCart("remove_1")).toBeNull();
    expect(offerCart("remove line")).toBeNull();
    expect(offerCart("add_1")).not.toBeNull();
  });

  test("a word value of the account or the list withholds m, as decided; an ordinary line does not (third review)", () => {
    const line = rest({
      id: "post-api-line",
      path: "/api/line",
      body: {
        type: "json",
        fields: {
          productId: "string",
          quantity: "number",
          unit: "string",
          source: "string",
          notify: "string",
          substitution: "string",
        },
      },
    });
    const own = recordedIndex(describing([line]));
    const offerLine = (body: unknown) => offer(send(line.id, { body }, own), {}, SHOP, own);
    expect(
      offerLine({ productId: "123", quantity: 2, unit: "pcs", source: "search" }),
    ).not.toBeNull();
    // A value of a few words that names an account field withholds m, as a field name does;
    // an id that holds 2fa inside it does not.
    expect(offerLine({ productId: "123", notify: "EMAIL" })).toBeNull();
    expect(offerLine({ productId: "123", source: "user.email" })).toBeNull();
    for (const source of [
      "enable2faForUser",
      "account_primary_email_address",
      "user.primary.email.address",
    ]) {
      expect(offerLine({ productId: "123", source }), source).toBeNull();
    }
    expect(
      offerLine({ productId: "8c2fa1d0-1111-4a2b-9c3d-123456789abc", source: "search" }),
    ).not.toBeNull();
    expect(offerLine({ productId: "8C2FA1D0", source: "search" })).not.toBeNull();
    expect(offerLine({ productId: "123", source: "FREQUENTLY_BOUGHT" })).not.toBeNull();
    for (const source of [
      "cart/remove",
      "cart:remove",
      "remove,",
      "remove ",
      `${"x".repeat(60)}-remove`,
    ]) {
      expect(offerLine({ productId: "123", source }), source).toBeNull();
    }
    // More query values than are read: nothing matches.
    const req = lines("771");
    const many = { ...req, url: `${req.url}?${"a=1&".repeat(2000)}a=cancel1` };
    expect(writeShape(entry(LINES.id), many, SHOP).matched).toBe(false);
    expect(
      writeShape(entry(LINES.id), { ...req, url: `${req.url}?${"a=1&".repeat(10)}` }, SHOP).matched,
    ).toBe(true);
    // A long list of ids offers no m rather than stall, and never throws.
    const ids = Array.from({ length: 60_000 }, (_, i) => `id${i}`);
    expect(offerLine({ productId: ids })).toBeNull();
    expect(offerLine({ productId: "123", substitution: "CANCEL_LINE" })).toBeNull();
    // An invisible character inside such a value neither hides it nor parts its words.
    expect(offerLine({ productId: "123", substitution: "CAN\uFEFFCEL_LINE" })).toBeNull();
    expect(offerLine({ productId: "123", substitution: " CAN\uFEFFCEL_LINE " })).toBeNull();
    expect(offerLine({ productId: "123", source: "us\u200Ber.email" })).toBeNull();
  });

  test("account names in camelCase, snake_case and with digits withhold m (third review)", () => {
    for (const name of [
      "userName",
      "user_name",
      "twoFactor",
      "two_factor_code",
      "code2fa",
      "totpSecret",
      "userTotpSecret",
      "enable2faForUser",
      "ENABLE_2FA",
    ]) {
      const op = rest({
        id: "post-api-x",
        path: "/api/x",
        body: { type: "json", fields: { [name]: "string" } },
      });
      const own = recordedIndex(describing([op]));
      expect(offer(send(op.id, { body: { [name]: "1" } }, own), {}, SHOP, own), name).toBeNull();
    }
  });

  test("account names are read through invisible characters", () => {
    for (const name of [
      "userNa\u200Bme",
      "enable2\u200BfaForUser",
      "two\u00ADFactor",
      "e\u2060mail",
    ]) {
      const op = rest({
        id: "post-api-x",
        path: "/api/x",
        body: { type: "json", fields: { [name]: "string" } },
      });
      const own = recordedIndex(describing([op]));
      expect(offer(send(op.id, { body: { [name]: "1" } }, own), {}, SHOP, own), name).toBeNull();
    }
  });

  test("a free last argument is one token, also once decoded (second review)", () => {
    const o = offer(line("771"));
    expect(o?.free).toBe("p1");
    const held = { ...o, rev: 1 };
    expect(covers(held, line("1/add"))).toBe(false);
    expect(covers(held, line("1%2Fadd"))).toBe(false);
    expect(covers(held, line("1\\add"))).toBe(false);
    expect(covers(held, line("sku-9.1"))).toBe(true);
    // Held data without its free argument's name fixes every argument.
    expect(covers({ ...held, free: undefined }, line("772"))).toBe(false);
    expect(covers({ ...held, free: "p2" }, line("772"))).toBe(false);
    // Asked with such a value, the argument is fixed.
    expect(offer(line("1/add"))).toMatchObject({
      free: null,
      fixed: [{ name: "p1", value: "1/add" }],
    });
  });

  test("more account words withhold m, and a body that is not a JSON object fits nothing (second review)", () => {
    for (const name of ["telephone", "mail", "login", "username", "otp", "mfa", "passcode"]) {
      const op = rest({
        id: `post-api-${name}-x`,
        path: "/api/x",
        body: { type: "json", fields: { [name]: "string" } },
      });
      const own = recordedIndex(describing([{ ...op, id: "post-api-x" }]));
      expect(
        offer(send("post-api-x", { body: { [name]: "1" } }, own), {}, SHOP, own),
        name,
      ).toBeNull();
    }
    const req = lines("771");
    for (const body of ["[1]", "x=1", "null"]) {
      expect(writeShape(entry(LINES.id), { ...req, body }, SHOP).matched, body).toBe(false);
    }
  });

  test("held data of another shape covers nothing", () => {
    const o = offer(lines("771"));
    for (const broken of [
      { ...o, rev: 1, args: null },
      { ...o, rev: 1, query: "x" },
      { ...o, rev: 1, body: "x" },
      { ...o, rev: 1, inner: null },
      { ...o, rev: 1, queryFixed: undefined },
      { ...o, rev: 1, container: "7" },
    ]) {
      expect(covers(broken, lines("772")), JSON.stringify(broken).slice(0, 60)).toBe(false);
    }
    expect(covers({ ...o, rev: 1 }, lines("772"))).toBe(true);
  });

  test("a published service's count stays 10", () => {
    expect(offerFor(labels(31))?.count).toBe(10);
    expect(offerFor(labels(31))).not.toHaveProperty("shape");
    expect(offerFor(labels(31))).not.toHaveProperty("container");
    expect(allowanceOutcome("issues/add-labels", 3)).toBe("writes of issues/add-labels, 3 of 10");
    expect(allowanceOutcome(LINES.id, 3, 50)).toBe("writes of post-api-basket-lines, 3 of 50");
    expect(allowanceNotice(lines("771"), 3, 50)).toBe(
      "shop POST https://shop.example/api/basket/lines (allowed, 3 of 50)",
    );
  });

  // recorded-apis decision 49 (security.md M86): a covered write keeps the kind of each value
  // of the one asked. A boolean or null keeps its value, a value of one token stays one token, a
  // number from 0 to 999 stays within 10 or twice the one asked; longer numbers and free text
  // stay free.
  test("a covered write keeps the kind of each value of the one asked", () => {
    const KINDS = rest({
      id: "post-api-basket-kinds",
      path: "/api/basket/kinds",
      body: {
        type: "json",
        fields: {
          productId: "string",
          quantity: "number",
          express: "boolean",
          coupon: "string",
          note: "string",
          storeId: "number",
          weight: "string",
          lines: [{ sku: "string", count: "number" }],
        },
      },
    });
    const own = recordedIndex(describing([KINDS]));
    const body = {
      productId: "p-1001",
      quantity: 2,
      express: false,
      coupon: null,
      note: "leave it at the door",
      storeId: 40213,
      weight: "0.5",
      lines: [{ sku: "a1", count: 1 }],
    };
    const asked = send(KINDS.id, { body }, own);
    const o = offer(asked, {}, SHOP, own);
    expect(o).not.toBeNull();
    const held = { ...o, rev: 1 };
    const with_ = (over: Record<string, unknown>) =>
      covers(held, send(KINDS.id, { body: { ...body, ...over } }, own), { index: own });
    // Other ids, quantities within the bound, other free text and other long numbers: covered.
    expect(
      with_({ productId: "p-2002", quantity: 10, note: "ring twice, then wait", storeId: 7 }),
    ).toBe(true);
    expect(
      with_({
        lines: [
          { sku: "b2", count: 3 },
          { sku: "c3", count: 7 },
        ],
      }),
    ).toBe(true);
    // The counts of the lines add up to at most 10 here, twice the one asked when that is more.
    expect(
      with_({
        lines: [
          { sku: "b2", count: 3 },
          { sku: "c3", count: 8 },
        ],
      }),
    ).toBe(false);
    // A boolean or null keeps its value.
    expect(with_({ express: true })).toBe(false);
    expect(with_({ coupon: "SAVE10" })).toBe(false);
    // A value of one token stays one token: no sentence in a field that showed an id.
    expect(with_({ productId: "see the note below" })).toBe(false);
    expect(with_({ productId: "x".repeat(129) })).toBe(false);
    // An id of letters, digits and punctuation stays one, no longer than 32 or twice its own.
    expect(with_({ productId: "これは贈り物です。カードに必ず書いてください。" })).toBe(false);
    expect(with_({ productId: "please\u200bsend\u200bthe\u200bgift" })).toBe(false);
    expect(with_({ productId: "Ship_to_42_Other_Street,_Springfield" })).toBe(false);
    // Only the punctuation the ids asked had: no words joined by another mark.
    expect(with_({ productId: "PLEASE_ADD_10_MORE_OF_EACH_ITEM" })).toBe(false);
    expect(with_({ productId: "p.2002" })).toBe(false);
    // A base64 id's padding is no word joined by another mark.
    expect(with_({ productId: "p-2002==" })).toBe(true);
    // Free text never becomes a yes/no sent as text.
    expect(with_({ note: "true" })).toBe(false);
    // An id of digits alone is still an id, short or long.
    expect(with_({ productId: "77" })).toBe(true);
    // A decimal sent as text is a small number.
    expect(with_({ weight: "0.8" })).toBe(true);
    expect(with_({ weight: "999.0" })).toBe(false);
    expect(with_({ weight: "99999" })).toBe(false);
    expect(with_({ productId: `p-${"1".repeat(31)}` })).toBe(false);
    expect(with_({ productId: `p-${"1".repeat(30)}` })).toBe(true);
    // A list stays a list: no sentence or large number in its place.
    expect(with_({ lines: "a sentence with spaces" })).toBe(false);
    expect(with_({ lines: 5000 })).toBe(false);
    expect(with_({ lines: [{ sku: "two words", count: 1 }] })).toBe(false);
    // A number from 0 to 999 stays a number from 0 to 10, or to twice the one asked.
    expect(with_({ quantity: 11 })).toBe(false);
    expect(with_({ quantity: -1 })).toBe(false);
    expect(with_({ quantity: "3" })).toBe(false);
    expect(with_({ lines: [{ sku: "a1", count: 11 }] })).toBe(false);
    // A held value never becomes a list or an object.
    expect(with_({ express: [] })).toBe(false);
    expect(with_({ express: {} })).toBe(false);
    expect(with_({ quantity: [999999] })).toBe(false);
    // An empty value asked is a token: a sentence does not take its place.
    const blank = {
      ...offer(send(KINDS.id, { body: { ...body, coupon: "" } }, own), {}, SHOP, own),
      rev: 1,
    };
    expect(
      covers(blank, send(KINDS.id, { body: { ...body, coupon: "free gift please" } }, own), {
        index: own,
      }),
    ).toBe(false);
    expect(
      covers(blank, send(KINDS.id, { body: { ...body, coupon: "SAVE10" } }, own), { index: own }),
    ).toBe(true);
    // Twice a larger quantity asked is within the bound.
    const six = {
      ...offer(send(KINDS.id, { body: { ...body, quantity: 6 } }, own), {}, SHOP, own),
      rev: 1,
    };
    expect(
      covers(six, send(KINDS.id, { body: { ...body, quantity: 12 } }, own), { index: own }),
    ).toBe(true);
    expect(
      covers(six, send(KINDS.id, { body: { ...body, quantity: 13 } }, own), { index: own }),
    ).toBe(false);
    // Held data without the kinds covers nothing.
    const without: Record<string, unknown> = { ...held };
    delete without.kinds;
    expect(covers(without, send(KINDS.id, { body }, own), { index: own })).toBe(false);
  });

  test("the weekly shop: 40 adds ask once, 50 are covered after it, and the next asks again", () => {
    const q = granted();
    let questions = 0;
    let held: unknown = null;
    let sent = 0;
    /** One add as the host makes it: covered, or asked with `m` offered. */
    const add = (n: number, now: number) => {
      const request = lines(`${1000 + n}`, 1 + (n % 3));
      const op = entry(request.operation);
      const key = writeKey(SHOP, op.id);
      if (held && covers(held, request) && q.takeWrite(1, key, now)) {
        sent++;
        return "covered";
      }
      questions++;
      const o = offer(request);
      if (!o) throw new Error("no m offered");
      held = { ...o, rev: 1 };
      q.answer(
        wait(q.ask(1, CALL, now, { always: true })).id,
        { kind: "more", key, data: held },
        now,
      );
      sent++;
      return "asked";
    };
    const outcomes = Array.from({ length: 40 }, (_, i) => add(i, 1000 + i));
    expect(outcomes[0]).toBe("asked");
    expect(outcomes.slice(1).every((o) => o === "covered")).toBe(true);
    expect(questions).toBe(1);
    expect(sent).toBe(40);
    // Eleven more are covered, the fiftieth after the one asked the last.
    for (let i = 40; i < 51; i++) expect(add(i, 1000 + i)).toBe("covered");
    expect(q.writeAllowances(2000)).toEqual([]);
    // The next one asks again, and `m` starts a new count of 50.
    expect(add(51, 2000)).toBe("asked");
    expect(questions).toBe(2);
    expect(q.writeAllowances(2001)[0]?.left).toBe(50);
    // A change of a line's quantity is another operation: its first write asks.
    expect(covers(held, line("771", 3))).toBe(false);
    // A write of the account's email, password or phone never offers `m`.
    expect(offer(send(ME.id, { body: { email: "a@example.com" } }))).toBeNull();
    expect(offer(send(ACCOUNT.id, { body: { settings: { newPassword: "x" } } }))).toBeNull();
    expect(offer(send(CUSTOMER.id, { body: { customer: { phoneNumber: "1" } } }))).toBeNull();
    // A checkout in a path argument is refused before anything is asked.
    expect(() => send(CART.id, { args: { p1: "checkout" } })).toThrow(/order or payment word/);
  });

  test("a recorded write that reads as irreversible asks under a grant; another runs (agent-one-question decision 7)", () => {
    const ask = (request: ReturnType<typeof send>, mode: "start" | "sends" = "start") =>
      writeAsk(SHOP, entry(request.operation), request, { mode });
    expect(ask(lines("1001"))).toEqual({ always: true, covered: true });
    expect(ask(send(ADD.id, { body: { productId: "1", quantity: 2 } }))).toEqual({
      always: true,
      covered: true,
    });
    expect(ask(lines("1001"), "sends")).toEqual({ always: true });
    expect(ask(send(LINE_DELETE.id, { args: { p1: "771" } }))).toEqual({ always: true });
    expect(ask(send(ARCHIVE_PATH.id, { body: {} }))).toEqual({ always: true });
    expect(ask(send(INVITE.id, { body: { productId: "1" } }))).toEqual({ always: true });
    expect(ask(line("remove-771"))).toEqual({ always: true });
    // The account's own sign-in keeps the question, as it withholds m.
    expect(ask(send(ME.id, { body: { email: "a@example.com" } }))).toEqual({ always: true });
  });

  test("a recorded write that reads as paying is refused, by a value or its address", () => {
    const ask = (request: ReturnType<typeof send>) =>
      writeAsk(SHOP, entry(request.operation), request, { mode: "start" });
    expect(ask(lines("buy"))).toEqual({ pays: true });
    expect(ask(send(ADD.id, { body: { productId: "osta", quantity: 1 } }))).toEqual({ pays: true });
    const built = line("771");
    expect(ask({ ...built, url: built.url.replace("/771", "/pay-771") })).toEqual({ pays: true });
  });
});

describe("a published write's body (recorded-apis decision 56)", () => {
  // buildRequest sends a published operation's body as a JSON object or a form; a request held
  // by the gate is checked as it is, whatever made it.
  const sent = (body: string) => ({ ...labels(31), body });

  test("a published write whose JSON body is not an object offers no m and fits nothing", () => {
    for (const body of ['[{"amount":5}]', "[]", '"triage"', "5", "true", "null"]) {
      expect(offerFor(sent(body)), body).toBeNull();
      expect(writeShape(opOf("issues/add-labels"), sent(body), gh).matched, body).toBe(false);
    }
  });

  test("an allowance held for a list body covers no later list of other values", () => {
    const op = opOf("issues/add-labels");
    // As an allowance kept before the rule would hold it.
    const held = {
      ...writeShape(op, sent('[{"amount":5}]'), gh),
      fixed: [
        { name: "owner", value: "o" },
        { name: "repo", value: "r" },
      ],
      free: "issue_number",
      maxChars: ALLOWANCE_MIN_BODY,
      kinds: [],
      rev: 1,
    };
    const later = sent('[{"amount":99999}]');
    expect(fitsAllowance(held, writeShape(op, later, gh))).toBe(false);
    expect(coveredBy(held, gh, op, later, 1)).toBe(false);
  });

  const form = (body: string) => ({
    ...labels(31),
    contentType: "application/x-www-form-urlencoded",
    body,
  });
  const fitsAfter = (asked: ReturnType<typeof sent>, later: ReturnType<typeof sent>) => {
    const offer = offerFor(asked);
    if (!offer) throw new Error("no offer for the write asked");
    return fitsAllowance(offer, writeShape(opOf("issues/add-labels"), later, gh));
  };

  test("a form's numbered fields are held to a list's bound, as a JSON body's lines are", () => {
    const lines = (n: number) =>
      form(Array.from({ length: n }, (_, i) => `items[${i}][price]=p_${i}`).join("&"));
    expect(fitsAfter(lines(1), lines(10))).toBe(true);
    expect(fitsAfter(lines(1), lines(11))).toBe(false);
    expect(fitsAfter(lines(1), lines(67))).toBe(false);
    // A quantity in each line adds up as a JSON body's does.
    expect(fitsAfter(form("items[0][qty]=2"), form("items[0][qty]=2&items[1][qty]=2"))).toBe(true);
    expect(fitsAfter(form("items[0][qty]=2"), form("items[0][qty]=9&items[1][qty]=9"))).toBe(false);
    // An object's fields in brackets are compared as a JSON object's are.
    expect(fitsAfter(form("metadata[key]=a"), form("metadata[key]=b"))).toBe(true);
    expect(fitsAfter(form("metadata[key]=a"), form("metadata[key]=true"))).toBe(false);
    // Names that are a value in one field and hold fields in another make no object: no m.
    expect(offerFor(form("a=1&a[b]=2"))).toBeNull();
    expect(offerFor(form("a[0]=1&a[b]=2"))).toBeNull();
  });

  test("a form's lines under other keys, and names a server reads otherwise, are not covered", () => {
    const keyed = (keys: string[]) => form(keys.map((k) => `items[${k}][p]=a`).join("&"));
    // Keys that some servers read as list elements: a covered form has the names asked.
    expect(offerFor(keyed(["00"]))).toBeNull();
    expect(fitsAfter(keyed(["0"]), keyed(["0", "00", "01"]))).toBe(false);
    expect(fitsAfter(keyed(["a"]), keyed(["a", "b", "c"]))).toBe(false);
    expect(fitsAfter(keyed(["a"]), keyed(["a"]))).toBe(true);
    expect(offerFor(keyed(["10000"]))).toBeNull();
    // A name with a bracket that does not read as fields offers no m.
    expect(offerFor(form("a[b]=5&a[b]x=abc"))).toBeNull();
    expect(offerFor(form("a[b=5"))).toBeNull();
    expect(offerFor(form("[a]=1"))).toBeNull();
    expect(fitsAfter(form("a[b]=5"), form("a[b]=5&a[b]x=abc"))).toBe(false);
  });

  test("a form field named __proto__ is compared as any field is", () => {
    const asked = form("__proto__=5&note=abc");
    expect(fitsAfter(asked, form("__proto__=6&note=abc"))).toBe(true);
    expect(fitsAfter(asked, form("__proto__=true&note=abc"))).toBe(false);
    expect(fitsAfter(asked, form("__proto__=99999&note=abc"))).toBe(false);
  });

  test("a body is read by the type it is sent with, as JSON exactly as Vimma writes it", () => {
    // A byte order mark, a name sent twice or spacing reads otherwise on some servers.
    expect(offerFor(sent('\uFEFF[{"amount":5}]'))).toBeNull();
    expect(offerFor(sent('{"labels":["a"],"labels":["b"]}'))).toBeNull();
    expect(offerFor(sent('{ "labels": ["a"] }'))).toBeNull();
    // A body of another type offers no m.
    expect(offerFor({ ...sent('{"labels":["a"]}'), contentType: "text/plain" })).toBeNull();
    expect(offerFor({ ...sent('{"labels":["a"]}'), contentType: null })).toBeNull();
  });

  test("an object body still offers m, as a form body does (above)", () => {
    expect(offerFor(labels(31))).not.toBeNull();
    expect(offerFor(sent('{"labels":["triage"]}'))).not.toBeNull();
  });
});

// docs/specs/agent-apis.md behaviour 42: a covered write's notice says what it sends, so that
// the user sees each write an allowance lets through without opening the site.
describe("a covered write's notice names its fields", () => {
  const request = {
    service: "shop",
    method: "POST",
    url: "https://shop.example/api/basket/items",
  };
  test("each field shown, the rest counted", () => {
    expect(
      allowanceNotice(request, 2, 50, {
        fields: [
          { name: "product", value: "3" },
          { name: "quantity", value: "1" },
        ],
        more: 0,
      }),
    ).toBe(
      "shop POST https://shop.example/api/basket/items product 3, quantity 1 (allowed, 2 of 50)",
    );
    expect(
      allowanceNotice(request, 2, 50, { fields: [{ name: "product", value: "3" }], more: 2 }),
    ).toBe(
      "shop POST https://shop.example/api/basket/items product 3, + 2 more (allowed, 2 of 50)",
    );
    expect(allowanceNotice(request, 1, 50, { fields: [], more: 0 })).toBe(
      "shop POST https://shop.example/api/basket/items no body (allowed, 1 of 50)",
    );
    // A GraphQL write names its operation, then its variables, as its question does.
    expect(allowanceNotice(request, 1, 50, { graphql: "AddToList", fields: [], more: 0 })).toBe(
      "shop POST https://shop.example/api/basket/items AddToList no variables (allowed, 1 of 50)",
    );
    expect(
      allowanceNotice(request, 1, 50, {
        graphql: "AddToList",
        fields: [{ name: "id", value: "7" }],
        more: 0,
      }),
    ).toBe("shop POST https://shop.example/api/basket/items AddToList id 7 (allowed, 1 of 50)");
  });

  test("a write that is not an object names nothing; a field without a name and value is left out", () => {
    const bare = "shop POST https://shop.example/api/basket/items (allowed, 1 of 50)";
    expect(allowanceNotice(request, 1, 50, null)).toBe(bare);
    expect(allowanceNotice(request, 1, 50, "product 3")).toBe(bare);
    expect(allowanceNotice(request, 1, 50, { fields: "product 3", more: 0 })).toBe(
      "shop POST https://shop.example/api/basket/items no body (allowed, 1 of 50)",
    );
    const fields = [
      null,
      "product 3",
      { name: "a" },
      { value: "b" },
      { name: 1, value: "c" },
      Object.assign(function named() {}, { value: "d" }),
      { name: "quantity", value: "1" },
    ];
    expect(allowanceNotice(request, 1, 50, { fields, more: 0 })).toBe(
      "shop POST https://shop.example/api/basket/items quantity 1 (allowed, 1 of 50)",
    );
  });
});

describe("a write under a grant in the mode start (agent-one-question decision 7, M128)", () => {
  const ask = (
    request: ReturnType<typeof buildRequest>,
    service = gh,
    mode: "start" | "sends" = "start",
  ) => writeAsk(service, opOf(request.operation), request, { mode });
  const RUNS = { always: true, covered: true };
  const ASKS = { always: true };
  const create = (body: unknown, draft?: string) =>
    buildRequest(gh, index, "issues/create", {
      args: { owner: "o", repo: "r", ...(draft === undefined ? {} : { draft }) },
      body,
    });

  test("a write that reads as irreversible asks under a grant; another runs", () => {
    // Runs under the grant: a checkpoint the grant covers, which without one asks with y and n.
    expect(ask(labels(31))).toEqual(RUNS);
    expect(ask(create({ title: "Delete the old docs and send a note" }))).toEqual(RUNS);
    // DELETE by its method, and a word of the list in the id, path or summary.
    const del = buildRequest(gh, index, "issues/remove-all-labels", {
      args: { owner: "o", repo: "r", issue_number: 1 },
    });
    expect(ask(del)).toEqual(ASKS);
    const merge = buildRequest(gh, index, "pulls/merge", {
      args: { owner: "o", repo: "r", pull_number: "1" },
    });
    expect(ask(merge)).toEqual(ASKS);
    // A word of the list in the address's arguments, a short value of the body or a query value.
    expect(ask(labels(31, { labels: ["triage"] }, "archived"))).toEqual(ASKS);
    expect(ask(labels(31, { labels: ["triage"], action: "remove" }))).toEqual(ASKS);
    expect(ask(labels(31, { labels: ["triage"], nested: [{ op: "cancelled" }] }))).toEqual(ASKS);
    expect(ask(create({ title: "t" }, "send"))).toEqual(ASKS);
    // A method override asks, as a doubt keeps the question.
    expect(ask(labels(31, { labels: ["triage"], _method: "PATCH" }))).toEqual(ASKS);
    // The mode sends keeps every write's question.
    expect(ask(labels(31), gh, "sends")).toEqual(ASKS);
    // A proposed service's description is the agent's until :api confirm.
    expect(ask(labels(31), { ...gh, proposed: true })).toEqual(ASKS);
    // A token service runs only when its file says write = true, under the token's cover.
    const token = serviceOf('auth = "token"\n');
    expect(token.writeOn).toBeUndefined();
    expect(gh.writeOn).toBeUndefined();
    expect(ask(labels(31), token)).toEqual(ASKS);
    const on = serviceOf('auth = "token"\nwrite = true\n');
    expect(on.writeOn).toBe(true);
    // Its own cover, which only the start question gives, for a service it names as writing:
    // `a` on a first read covers reads alone (the review of delivery 8).
    expect(ask(labels(31), on)).toEqual({
      always: true,
      covered: "api-write:github:https://api.github.com:token",
    });
    expect(writeCover(on)).toBe("api-write:github:https://api.github.com:token");
    expect(writeCover(token)).toBeNull();
    expect(writeCover(gh)).toBeNull();
    expect(writeCover({ ...on, proposed: true })).toBeNull();
    expect(ask(merge, on)).toEqual(ASKS);
    expect(ask(labels(31), on, "sends")).toEqual(ASKS);
    // The base's own path is the user's, and is not read.
    const based = serviceOf().base;
    expect(writeReading(opOf("issues/add-labels"), labels(31), based)).toBe("runs");
  });

  test("a write that reads as paying is refused", () => {
    const settle = buildRequest(gh, index, "settleInvoice", { args: { id: "7" } });
    for (const mode of ["start", "sends"] as const) {
      expect(ask(settle, gh, mode)).toEqual({ pays: true });
      expect(ask(settle, serviceOf('auth = "token"\nwrite = true\n'), mode)).toEqual({
        pays: true,
      });
      expect(ask(settle, { ...gh, proposed: true }, mode)).toEqual({ pays: true });
    }
    // A payment phrase in an argument of the address, a short value or a query value.
    expect(ask(labels(31, { labels: ["triage"] }, "pay"))).toEqual({ pays: true });
    expect(ask(labels(31, { labels: ["triage"], intent: "buy" }))).toEqual({ pays: true });
    expect(ask(labels(31, { labels: ["triage"], how: "place_order" }))).toEqual({ pays: true });
    // A value is read by phrase only, as readsAsLasting reads one: `paid` is a common state.
    expect(ask(create({ title: "t" }, "paid"))).toEqual(RUNS);
    expect(ask(create({ title: "t" }, "pay"))).toEqual({ pays: true });
    // Free text with spaces is not a payment: an issue titled so is an issue.
    expect(ask(create({ title: "Pay the invoice before Friday" }))).toEqual(RUNS);
  });

  // The review of delivery 8: the words of an order or a charge, a value in another case or run
  // together, a field's or a query's name, and the base's own path.
  const reading = (
    id: string,
    method: string,
    url: string,
    body?: unknown,
    base = "https://api.example.com/v1",
  ) =>
    writeReading(
      { id, path: new URL(url).pathname.slice(new URL(base).pathname.length), method, summary: "" },
      {
        service: "s",
        operation: id,
        method,
        url,
        read: false,
        contentType: body === undefined ? null : "application/json",
        body: body === undefined ? null : JSON.stringify(body),
      },
      base,
    );
  const API = "https://api.example.com/v1";

  test("a write named for an order, a charge or a subscription asks", () => {
    expect(reading("PostCharges", "POST", `${API}/charges`, { amount: 2000 })).toBe("asks");
    expect(reading("PostPayouts", "POST", `${API}/payouts`, { amount: 2000 })).toBe("asks");
    expect(reading("createOrder", "POST", `${API}/orders`, { item: 3 })).toBe("asks");
    expect(reading("cartCheckout", "POST", `${API}/cart/checkout`, {})).toBe("asks");
    expect(reading("subscribe", "POST", `${API}/plans/7`, {})).toBe("asks");
    expect(reading("addTip", "POST", `${API}/rides/7`, { amount: 2 })).toBe("asks");
    // A value that names one asks too, as does a base whose own path names one.
    expect(reading("update", "POST", `${API}/things/1`, { kind: "purchase" })).toBe("asks");
    const payments = "https://api.example.com/payments/v1";
    expect(reading("addItem", "POST", `${payments}/items`, {}, payments)).toBe("asks");
    // Others still run.
    expect(reading("addItem", "POST", `${API}/items`, { name: "pears" })).toBe("runs");
  });

  test("a value in another case or run together reads as its words", () => {
    expect(reading("update", "POST", `${API}/items/1`, { action: "dElEtE" })).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1/cAnCeL`, {})).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1`, { action: "pAy" })).toBe("pays");
    expect(reading("update", "POST", `${API}/items/1`, { action: "deleteall" })).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1`, { action: "paynow" })).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1`, { action: "pay\u200Border" })).toBe("pays");
    // An invisible character beside a space is read as nothing too, so the value is read.
    for (const pad of ["\u200B pay", "pay \u200B", "\u00AD pay"]) {
      expect(reading("update", "POST", `${API}/items/1`, { action: pad })).toBe("pays");
    }
    expect(reading("update", "POST", `${API}/items/1`, { action: "\u2060 delete" })).toBe("asks");
    // Each run of letters of a value or a segment is read, with the trade's words too.
    expect(reading("update", "POST", `${API}/items/1`, { action: "cart:removeall" })).toBe("asks");
    expect(reading("update", "POST", `${API}/items/bulk_deleteall`, {})).toBe("asks");
    for (const v of ["chargenow", "subscribenow", "refundall", "capturenow", "1deleteall"]) {
      expect(reading("update", "POST", `${API}/items/1`, { action: v }), v).toBe("asks");
    }
    expect(reading("update", "POST", `${API}/items/1`, { label: "multiple" })).toBe("runs");
    // A value of several words apart is free text's, read as before.
    expect(reading("update", "POST", `${API}/items/1`, { color: "dark-blue" })).toBe("runs");
  });

  test("a field's or a query's name is read too", () => {
    expect(reading("repos/update", "PATCH", `${API}/repos/o/r`, { archived: true })).toBe("asks");
    expect(
      reading("repos/update", "PATCH", `${API}/repos/o/r`, { visibility: "public", x: 1 }),
    ).toBe("asks");
    expect(reading("repos/update", "PATCH", `${API}/repos/o/r`, { private: false })).toBe("asks");
    expect(
      reading("updateSubscription", "POST", `${API}/things/1`, { cancel_at_period_end: true }),
    ).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1?delete=true`, {})).toBe("asks");
    expect(reading("update", "POST", `${API}/items/1`, { meta: { send_email: true } })).toBe(
      "asks",
    );
    expect(reading("update", "POST", `${API}/items/1`, { name: "x", count: 2 })).toBe("runs");
  });

  test("a batch runs under the grant only when every item would, and one payment refuses it", () => {
    const item = (request: ReturnType<typeof buildRequest>) => ({
      op: opOf(request.operation),
      request,
    });
    const merge = buildRequest(gh, index, "pulls/merge", {
      args: { owner: "o", repo: "r", pull_number: "1" },
    });
    const settle = buildRequest(gh, index, "settleInvoice", { args: { id: "7" } });
    expect(batchAsk(gh, [item(labels(1)), item(labels(2))], { mode: "start" })).toEqual(RUNS);
    expect(batchAsk(gh, [item(labels(1)), item(merge)], { mode: "start" })).toEqual(ASKS);
    expect(batchAsk(gh, [item(labels(1)), item(labels(2))], { mode: "sends" })).toEqual(ASKS);
    expect(batchAsk(gh, [item(labels(1)), item(settle)], { mode: "start" })).toEqual({ pays: 1 });
    expect(batchAsk(gh, [item(merge), item(settle)], { mode: "sends" })).toEqual({ pays: 1 });
  });
});
