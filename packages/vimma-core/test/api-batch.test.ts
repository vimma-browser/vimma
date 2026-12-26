// A batch of writes under one question (docs/specs/agent-apis.md behaviour 38, decisions 34
// and 44, Delivery 12): the batch's arguments, its items built and checked before anything is
// asked, its count towards the write rate, its question and `:mcp request`'s text, each item's
// log row, and the result that says what became of each item, within max_chars.
import { describe, expect, test } from "vitest";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN, wrapUntrusted } from "../src/agent/agent.ts";
import {
  checkpointNotice,
  checkpointText,
  deniedNotice,
  opensRequestList,
  questionLine,
  requestView,
} from "../src/agent/agent-prompt.ts";
import { ApiAgentError, callResult, callWhat } from "../src/api/api-agent.ts";
import {
  IdempotencyKeys,
  batchCap,
  batchItemWhat,
  batchResult,
  batchSummary,
  batchWhat,
  buildBatch,
  buildRecordedBatch,
} from "../src/api/api-batch.ts";
import { ApiRates, API_WRITE_PER_MINUTE, batchWaitOf } from "../src/api/api-rate.ts";
import { MAX_URL_CHARS, buildRequest } from "../src/api/api-request.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import { recordedIndex } from "../src/api/recorded-index.ts";
import { readFileSync } from "node:fs";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";

const DESCRIPTION = {
  openapi: "3.0.3",
  info: { title: "Issues", version: "1" },
  paths: {
    "/repos/{owner}/{repo}/issues/{issue_number}/labels": {
      post: {
        operationId: "issues/add-labels",
        summary: "Add labels to an issue",
        parameters: [
          { name: "owner", in: "path", required: true, schema: { type: "string" } },
          { name: "repo", in: "path", required: true, schema: { type: "string" } },
          { name: "issue_number", in: "path", required: true, schema: { type: "integer" } },
        ],
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { labels: { type: "array" } } },
            },
          },
        },
      },
      delete: {
        operationId: "issues/remove-all-labels",
        summary: "Remove all labels from an issue",
        parameters: [
          { name: "owner", in: "path", required: true, schema: { type: "string" } },
          { name: "repo", in: "path", required: true, schema: { type: "string" } },
          { name: "issue_number", in: "path", required: true, schema: { type: "integer" } },
        ],
      },
      get: {
        operationId: "issues/list-labels",
        summary: "List the labels of an issue",
        parameters: [
          { name: "owner", in: "path", required: true, schema: { type: "string" } },
          { name: "repo", in: "path", required: true, schema: { type: "string" } },
          { name: "issue_number", in: "path", required: true, schema: { type: "integer" } },
        ],
      },
    },
  },
};
const index = buildIndex(DESCRIPTION);
const gh = parseServiceFile(
  "github.toml",
  'spec = "https://example.com/gh.json"\nbase = "https://api.github.com"\nauth = "token"\n',
).service;
if (!gh) throw new Error("the fixture service file did not parse");

/** An item of `calls` that labels issue `n`. */
const label = (n: number, labels: unknown = ["triage"]) => ({
  operation: "issues/add-labels",
  args: { owner: "o", repo: "r", issue_number: n },
  body: { labels },
});
const url = (n: number) => `https://api.github.com/repos/o/r/issues/${n}/labels`;
const text = (line: { parts: { text: string }[] }) => line.parts.map((p) => p.text).join("");
const req = (args: Record<string, unknown>) =>
  validateMessage({ type: "request", id: 1, command: "agent-api-call", args }, { kind: "request" });
const errorsOf = (args: Record<string, unknown>) => req(args).errors;
const valid = (result: unknown) =>
  validateMessage(
    { type: "response", id: 1, ok: true, result },
    { kind: "response", command: "agent-api-call" },
  ).errors;
const bytes = (s: string) => new TextEncoder().encode(s);
const reply = (status: number, body: unknown) => ({
  kind: "reply" as const,
  status,
  contentType: "application/json",
  bytes: bytes(JSON.stringify(body)),
});

describe("a batch's arguments (behaviour 38)", () => {
  test("a batch holds 2 to 20 writes of one service", () => {
    const calls = (n: number) => Array.from({ length: n }, (_, i) => label(31 + i));
    expect(errorsOf({ service: "github", calls: calls(2) })).toEqual([]);
    expect(errorsOf({ service: "github", calls: calls(20), fields: ["id"] })).toEqual([]);
    const size = "calls must be a list of 2 to 20 writes, each an object with an operation";
    for (const bad of [calls(1), calls(21), [], "x", { 0: label(1) }]) {
      expect(errorsOf({ service: "github", calls: bad }), JSON.stringify(bad)).toEqual([size]);
    }
    expect(errorsOf({ service: "github", calls: [label(1), 7] })).toEqual([
      "calls[1] must be an object with an operation, and its args and body",
    ]);
    expect(errorsOf({ service: "github", calls: [label(1), { args: {} }] })).toEqual([
      "calls[1].operation must be an operation id of 1 to 100 letters, digits and _ . / : -",
    ]);
    expect(
      errorsOf({ service: "github", calls: [label(1), { ...label(2), args: [1], body: "x" }] }),
    ).toEqual([
      "calls[1].args must be an object of parameters",
      "calls[1].body must be an object, or a list of objects",
    ]);
    expect(
      errorsOf({ service: "github", calls: [label(1), { ...label(2), body: [{ a: 1 }] }] }),
    ).toEqual([]);
    expect(
      errorsOf({ service: "github", calls: [label(1), { ...label(2), body: [{ a: 1 }, 2] }] }),
    ).toEqual(["calls[1].body must be an object, or a list of objects"]);
    expect(
      errorsOf({ service: "github", calls: [label(1), { ...label(2), method: "DELETE" }] }),
    ).toEqual(['unknown field "args.calls[1].method"']);
    // It replaces operation, args and body: a call with both is refused.
    const both = "calls replaces operation, args and body: send one or the other";
    expect(errorsOf({ service: "github", operation: "x", calls: calls(2) })).toEqual([both]);
    expect(errorsOf({ service: "github", body: {}, calls: calls(2) })).toEqual([both]);
    // What the browser is handed: the items as checked, nothing else.
    expect(
      parseAgentRequest("agent-api-call", {
        service: "github",
        calls: [...calls(2), "x"].slice(0, 2),
        max_chars: 4000,
      }),
    ).toEqual({
      command: "agent-api-call",
      args: { service: "github", calls: calls(2), max_chars: 4000 },
    });
    expect(parseAgentRequest("agent-api-call", { service: "github", calls: calls(21) })).toBeNull();
  });

  test("one bad item refuses the batch before asking", () => {
    const requests = buildBatch(gh, index, [label(31), label(32)]);
    expect(requests.map((r) => r.url)).toEqual([url(31), url(32)]);
    expect(requests.every((r) => Object.isFrozen(r) && !r.read)).toBe(true);
    expect(Object.isFrozen(requests)).toBe(true);
    const refused = (calls: { operation: unknown; args?: unknown; body?: unknown }[]) => {
      try {
        buildBatch(gh, index, calls);
      } catch (e) {
        expect(e).toBeInstanceOf(ApiAgentError);
        return (e as Error).message;
      }
      return "built";
    };
    expect(refused([label(31), { operation: "nope" }])).toMatch(/^calls\[1\]: .*nope/);
    expect(refused([label(31), { operation: "issues/add-labels", args: { owner: "o" } }])).toMatch(
      /^calls\[1\]: /,
    );
    // A batch holds writes only: a read runs under the grant on its own (decision 34).
    expect(refused([label(31), { operation: "issues/list-labels", args: label(1).args }])).toBe(
      "calls[1]: issues/list-labels reads, and a batch holds writes only: call it on its own",
    );
    // A body whose fields the question could not show refuses the batch too.
    const wide = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`f${i}`, i]));
    expect(refused([label(31), { ...label(32), body: wide }])).toMatch(
      /^calls\[1\]: .*33 top-level fields/,
    );
    const readOnly = { ...gh, write: false };
    expect(() => buildBatch(readOnly, index, [label(31), label(32)])).toThrow(/write = false/);
  });

  test("a batch that would pass the rate is refused before asking", () => {
    const rates = new ApiRates();
    const service = { name: "github", origin: "https://api.github.com" };
    const at = 1_000_000;
    expect(API_WRITE_PER_MINUTE).toBe(30);
    // Each item counts: 20, then 10 more fit, and an eleventh does not.
    expect("slot" in rates.take("write", 1, service, at, 120, 20)).toBe(true);
    const over = rates.take("write", 1, service, at + 1, 120, 11);
    expect("slot" in over).toBe(false);
    expect("message" in over && over.message).toContain("too many vimma_api_call writes");
    // Nothing was counted for the refused batch: 10 still fit.
    const fits = rates.take("write", 1, service, at + 2, 120, 10);
    expect("slot" in fits).toBe(true);
    // Released, the 10 are taken back together.
    if ("slot" in fits) rates.release(fits.slot);
    expect("slot" in rates.take("write", 1, service, at + 3, 120, 10)).toBe(true);
    // Another agent's batch counts against the service's own limit too.
    expect("slot" in rates.take("write", 2, service, at + 4, 120, 1)).toBe(false);
  });
});

describe("a batch's question (behaviours 17 and 38)", () => {
  const made = () => {
    const requests = buildBatch(gh, index, [label(31), label(32, ["triage", "bug"]), label(33)]);
    const what = batchWhat(requests, { token: true });
    return {
      requests,
      what,
      asked: { id: 1, tool: "vimma_api_call", label: { client: "claude-code" }, what },
    };
  };

  test("the question shows every request numbered, cut as a single write's", () => {
    const { what, asked } = made();
    const line = questionLine(asked, { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ claude-code wants to send 3 requests with your token: github → " +
        `1. POST ${url(31)}  labels ["triage"] · ` +
        `2. POST ${url(32)}  labels ["triage","bug"] · ` +
        `3. POST ${url(33)}  labels ["triage"]`,
    );
    expect(line.hint).toBe("y send all 3 · n stop · :mcp request shows them whole");
    // A value is cut at 40 columns, as a single write's question cuts it.
    const long = "x".repeat(60);
    const single = callWhat(buildRequest(gh, index, "issues/add-labels", label(31, long)));
    const cut = batchWhat(buildBatch(gh, index, [label(31, long), label(32)]), {});
    const field = (w: { batch?: unknown; write?: unknown }, i: number) =>
      (w.batch as { write: { fields: unknown[] } }[])[i]?.write.fields[0];
    expect(field(cut, 0)).toEqual("write" in single ? single.write.fields[0] : null);
    // Only y and n: the gate asks it as a checkpoint, as a single write.
    expect(what.write).toBeTruthy();
    expect(what.count).toBe(3);
  });

  test(":mcp request shows every request's body whole, numbered", () => {
    const { asked } = made();
    // Behaviour 51: the list opens with a batch's question; a single write's does not open it.
    expect(opensRequestList(asked)).toBe(true);
    const single = callWhat(buildRequest(gh, index, "issues/add-labels", label(31)));
    expect(opensRequestList({ tool: "vimma_api_call", what: single })).toBe(false);
    const view = requestView(asked);
    expect(view?.title).toBe("▲ claude-code wants to send 3 requests with your token: github");
    expect(view?.body).toBe(
      [
        `1. POST ${url(31)}\n{\n  "labels": [\n    "triage"\n  ]\n}`,
        `2. POST ${url(32)}\n{\n  "labels": [\n    "triage",\n    "bug"\n  ]\n}`,
        `3. POST ${url(33)}\n{\n  "labels": [\n    "triage"\n  ]\n}`,
      ].join("\n\n"),
    );
  });

  test("each request is a log row with the batch it belongs to", () => {
    const { requests, what } = made();
    const item = batchItemWhat(callWhat(requests[1]!), { batch: 7, index: 2, count: 3 });
    expect(item.detail).toBe(`batch 7, 2 of 3: github POST ${url(32)}  labels ["triage","bug"]`);
    expect(batchWhat(requests, { batch: 7 }).detail).toMatch(
      /^batch 7: github 3 requests: 1\. POST /,
    );
    expect(what.detail).toBe(
      `github 3 requests: 1. POST ${url(31)}  labels ["triage"] · 2. POST ${url(32)}  ` +
        `labels ["triage","bug"] · 3. POST ${url(33)}  labels ["triage"]`,
    );
  });
});

describe("a batch's notices (behaviour 38)", () => {
  test("the notices and the transcript count the requests and name the host", () => {
    const what = batchWhat(buildBatch(gh, index, [label(31), label(32)]));
    const q = { id: 1, tool: "vimma_api_call", label: { client: "claude-code" }, what };
    expect(checkpointNotice(q)).toBe(
      "allowed sending the 2 requests to api.github.com, one a second",
    );
    expect(deniedNotice(q, "user")).toBe("stopped 2 requests to api.github.com by claude-code");
    expect(checkpointText(q)).toBe("▲ asked to send 2 requests to api.github.com");
  });
});

describe("a batch's result (behaviour 38, decision 44)", () => {
  const three = () => {
    const [one, two] = [label(31), label(32)].map((c) =>
      buildRequest(gh, index, c.operation, { args: c.args, body: c.body }),
    );
    if (!one || !two) throw new Error("no requests");
    return { one, two };
  };

  test("the results say sent, failed or not sent for each item, within max_chars", () => {
    const { one, two } = three();
    expect(batchCap(20_000, 3)).toBe(6666);
    expect(batchCap(5, 20)).toBe(1);
    const sent = callResult(one, reply(200, [{ name: "triage" }]), { cap: batchCap(20_000, 3) });
    const refused = callResult(two, reply(422, { message: "no such label" }), { cap: 100 });
    const r = batchResult([
      { kind: "sent", result: sent },
      { kind: "failed", result: refused },
      { kind: "not-sent" },
    ]);
    expect(r.complete).toBe(false);
    expect(r.summary).toBe(
      "the batch stopped at request 2 of 3 (failed): 1 sent before it, 1 not sent: check its " +
        "line below before you call again",
    );
    expect(r.items.map((i) => i.header)).toEqual([
      `1. sent: POST ${url(31)} → 200 application/json, 19 characters`,
      `2. failed: POST ${url(32)} → 422 application/json, 27 characters · the service ` +
        "refused the arguments (422), and its reply says why: correct them, then call it again",
      "3. not sent",
    ]);
    expect(r.items[0]?.body).toBe(wrapUntrusted('[{"name":"triage"}]'));
    expect(r.items[1]?.body?.startsWith(`${UNTRUSTED_OPEN}\n`)).toBe(true);
    expect(r.items[1]?.body?.endsWith(`\n${UNTRUSTED_CLOSE}`)).toBe(true);
    expect(r.items[2]).not.toHaveProperty("body");
    expect(valid(r)).toEqual([]);
    // A refusal before the request went out is a failure with its reason and no reply.
    const changed = batchResult([
      { kind: "sent", result: sent },
      { kind: "failed", error: "github changed after the user was asked; nothing was sent" },
      { kind: "not-sent" },
    ]);
    expect(changed.items[1]).toEqual({
      header: "2. failed: github changed after the user was asked; nothing was sent",
    });
    const done = batchResult([
      { kind: "sent", result: sent },
      { kind: "sent", result: sent },
    ]);
    expect(done).toMatchObject({ complete: true, summary: "all 2 requests sent" });
    expect(valid(done)).toEqual([]);
    // The replies share max_chars: each is cut at its share.
    const big = reply(
      200,
      Array.from({ length: 400 }, (_, i) => ({ id: i })),
    );
    const shared = callResult(one, big, { cap: batchCap(1000, 2) });
    expect(shared.body.length).toBeLessThan(500 + 60);
    // The result is checked: an item outside the delimiters, or a stray key, is refused.
    expect(valid({ ...done, items: [{ header: "1. sent", body: "raw" }] })).toEqual([
      "result.items[0].body must be inside the untrusted-content delimiters",
    ]);
    expect(valid({ ...done, header: "x" })).toEqual(['unknown field "result.header"']);
  });

  // Decision 44: a write that timed out may have been made, so it is never a plain failure.
  test("a timeout is reported as outcome unknown, for a single write and a batch's item", () => {
    const { one, two } = three();
    const timeout = { kind: "timeout" as const, ms: 30_000 };
    expect(() => callResult(one, timeout, {})).toThrow(
      "outcome unknown: api.github.com did not answer within 30 s, and the service may have " +
        "made the change: check with a read whether it did before you send this write again",
    );
    // A read that timed out changed nothing: it says so plainly.
    const read = buildRequest(gh, index, "issues/list-labels", { args: label(1).args });
    expect(() => callResult(read, timeout, {})).toThrow(
      "api.github.com did not answer within 30 s: try again later, or use the service's pages",
    );
    let unknown = "";
    try {
      callResult(two, timeout, {});
    } catch (e) {
      unknown = (e as Error).message;
    }
    // Its review: a write whose request may have reached the service is never a plain failure
    // either: a network error after it went out, or a reply over 5 MiB, is an outcome unknown,
    // and a reply below 400 whose body Vimma cannot show says the change was made.
    expect(() => callResult(one, { kind: "error" }, {})).toThrow(
      /^outcome unknown: the request to api\.github\.com failed \(network error\), and the service may have made the change/,
    );
    expect(() => callResult(one, { kind: "too-large", maxBytes: 5 * 1024 * 1024 }, {})).toThrow(
      /^outcome unknown: the reply is over 5 MiB and was not read, and the service may have made the change/,
    );
    expect(() =>
      callResult(one, { ...reply(201, []), contentType: "application/octet-stream" }, {}),
    ).toThrow(
      /^the service answered 201, so the change was made, but Vimma cannot show its reply \(/,
    );
    // A connection refused before the request was written sent nothing (#1854's `unsent`).
    expect(() => callResult(one, { kind: "error", unsent: true }, {})).toThrow(
      /^the request to api\.github\.com failed \(network error\); nothing was sent: try again later, or use the service's pages$/,
    );
    // A read keeps its plain errors.
    expect(() => callResult(read, { kind: "error" }, {})).toThrow(
      /^the request to api\.github\.com failed \(network error\): try again later, or use the service's pages$/,
    );
    const r = batchResult([
      { kind: "sent", result: callResult(one, reply(201, []), {}) },
      { kind: "unknown", error: unknown },
      { kind: "not-sent" },
    ]);
    expect(r.summary).toBe(
      "the batch stopped at request 2 of 3 (outcome unknown): 1 sent before it, 1 not sent: " +
        "check its line below before you call again",
    );
    expect(r.items[1]?.header).toBe(`2. ${unknown}`);
    expect(valid(r)).toEqual([]);
  });
});

// Delivery 12's second pull request: the summary of a batch of one operation (behaviour 51,
// decision 44), the wait and second try after a 429, the idempotency key, and the line for a
// long body (behaviour 56, decision 49).
describe("a batch of one operation is summed up (behaviour 51)", () => {
  const asked = (what: object) => ({
    id: 1,
    tool: "vimma_api_call",
    label: { client: "claude-code" },
    what,
  });
  const sum = (calls: ReturnType<typeof label>[]) =>
    batchSummary(gh, index, calls, buildBatch(gh, index, calls));
  const issue = (n: number, labels: unknown) => ({
    ...label(7, labels),
    args: { owner: "o", repo: "r", issue_number: n },
  });

  test("a batch of one operation is summed up only when nothing is left out", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => label(31 + i));
    const requests = buildBatch(gh, index, twenty);
    const summary = batchSummary(gh, index, twenty, requests);
    const template = "https://api.github.com/repos/o/r/issues/{issue_number}/labels";
    expect(summary).toEqual({
      count: 20,
      method: "POST",
      url: template,
      host: "api.github.com",
      fields: [
        { name: "labels", value: '["triage"]' },
        { name: "issue_number", value: "31–50" },
      ],
    });
    const what = batchWhat(requests, { summary: summary ?? undefined });
    const line = questionLine(asked(what), { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ claude-code wants to send 20 requests: github → 20× POST " +
        `${template}  labels ["triage"] · issue_number 31–50`,
    );
    expect(line.hint).toBe("y send all 20 · n stop · :mcp request shows them whole");
    // Summed up, it opens no list; `:mcp request` still shows every request whole.
    expect(opensRequestList(asked(what))).toBe(false);
    expect(requestView(asked(what))?.body.split("\n\n")).toHaveLength(20);
    expect(what.detail).toBe(
      `github 20 requests: 20× POST ${template}  labels ["triage"] · issue_number 31–50`,
    );
    // What differs in the body is listed in order when every value fits.
    expect(sum([label(31, ["a"]), label(32, ["b"]), label(33, ["a"])])?.fields).toEqual([
      { name: "labels", value: '["a"], ["b"], ["a"]' },
      { name: "issue_number", value: "31–33" },
    ]);
    // An equal value is shown once, cut as a single write's question cuts it.
    const long = "x".repeat(60);
    const single = callWhat(buildRequest(gh, index, "issues/add-labels", label(31, long)));
    expect(sum([label(31, long), label(32, long)])?.fields[0]).toEqual(
      "write" in single ? single.write.fields[0] : null,
    );
    // Nothing is left out: no summary for two operations, other body keys, a value that would
    // be cut, or a differing argument that a body key of the same name would hide.
    const remove = { operation: "issues/remove-all-labels", args: label(32).args };
    expect(sum([label(31), remove as ReturnType<typeof label>])).toBeNull();
    expect(
      sum([label(31), { ...label(32), body: { labels: ["a"], note: 1 } } as never]),
    ).toBeNull();
    expect(sum([label(31, "x".repeat(60)), label(32, "y".repeat(60))])).toBeNull();
    expect(
      sum([
        { ...label(31), body: { labels: [], issue_number: 31 } } as never,
        { ...label(32), body: { labels: [], issue_number: 31 } } as never,
      ]),
    ).toBeNull();
    // Its review: a body key with the name of any argument, changed or not, could read as it.
    expect(
      sum([
        { ...label(7), body: { labels: [], issue_number: 31 } } as never,
        { ...label(7), body: { labels: [], issue_number: 32 } } as never,
      ]),
    ).toBeNull();
    // Its review: a summary is at most twice one request's line, so that it never stands taller
    // than the window where the numbered lines would open the list.
    const wide = (n: number) => ({
      ...label(n),
      body: Object.fromEntries(
        Array.from({ length: 12 }, (_, k) => [`f${k}`, `${n}-${k}-`.padEnd(30, "x")]),
      ),
    });
    expect(sum(Array.from({ length: 20 }, (_, i) => wide(31 + i)) as never)).toBeNull();
    // Any other batch is shown one numbered line a request, and its list opens.
    const mixed = batchWhat(buildBatch(gh, index, [label(31), remove as never]));
    expect(opensRequestList(asked(mixed))).toBe(true);
    expect(text(questionLine(asked(mixed), { grantMinutes: 0 }))).toContain("1. POST ");
  });

  test("a range is shown only for whole numbers without a gap", () => {
    const shown = (calls: ReturnType<typeof label>[]) =>
      sum(calls)?.fields.map((f) => `${f.name} ${f.value}`);
    expect(shown([label(31), label(32), label(34)])).toEqual([
      'labels ["triage"]',
      "issue_number 31, 32, 34",
    ]);
    expect(shown([label(33), label(32), label(31)])).toEqual([
      'labels ["triage"]',
      "issue_number 33, 32, 31",
    ]);
    expect(shown([label(5), label(5)])).toEqual(['labels ["triage"]']);
    // Text that reads as a number is listed as it is sent, never made a range.
    const padded = [
      { ...label(1), args: { owner: "o", repo: "r", issue_number: "031" } },
      { ...label(1), args: { owner: "o", repo: "r", issue_number: "032" } },
    ];
    expect(shown(padded as never)).toEqual(['labels ["triage"]', "issue_number 031, 032"]);
    // A body's whole numbers make a range; its strings and fractions are listed.
    expect(shown([issue(7, 1), issue(7, 2), issue(7, 3)])).toEqual(["labels 1–3"]);
    expect(shown([issue(7, "1"), issue(7, "2")])).toEqual(['labels "1", "2"']);
    expect(shown([issue(7, 1.5), issue(7, 2.5)])).toEqual(["labels 1.5, 2.5"]);
    // An argument that is not plain text is shown escaped, as a JSON string.
    const owners = [
      { ...label(1), args: { owner: "o", repo: "r", issue_number: 1 } },
      { ...label(1), args: { owner: "a b", repo: "r", issue_number: 1 } },
    ];
    // A parameter name may hold `$` (OData's `$top`): it is shown as it is, never read as a
    // replacement pattern.
    const odata = buildIndex({
      openapi: "3.0.3",
      info: { title: "OData", version: "1" },
      paths: {
        "/items": {
          post: {
            operationId: "addItem",
            parameters: [
              { name: "$$top", in: "query", required: true, schema: { type: "integer" } },
            ],
          },
        },
      },
    });
    const svc = parseServiceFile(
      "od.toml",
      'spec = "https://example.com/o.json"\nbase = "https://od.example"\n',
    ).service;
    if (!svc) throw new Error("the fixture service file did not parse");
    const tops = [1, 2].map((n) => ({ operation: "addItem", args: { $$top: n } }));
    expect(batchSummary(svc, odata, tops, buildBatch(svc, odata, tops))).toMatchObject({
      url: "https://od.example/items?%24%24top={$$top}",
      fields: [{ name: "$$top", value: "1–2" }],
    });
    expect(sum(owners as never)).toMatchObject({
      url: "https://api.github.com/repos/{owner}/r/issues/1/labels",
      fields: [
        { name: "labels", value: '["triage"]' },
        { name: "owner", value: 'o, "a b"' },
      ],
    });
  });
});

describe("a batch as it is sent (behaviour 51, decision 44)", () => {
  test("a 429 or a 403 that names a wait of a minute or less is waited out once", () => {
    const now = 1_000_000;
    const wait = (status: number, headers: Record<string, string>) =>
      batchWaitOf({ status, headers }, now);
    expect(wait(429, { "retry-after": "2" })).toBe(2000);
    expect(wait(429, { "retry-after": "0" })).toBe(0);
    expect(wait(429, { "retry-after": "60" })).toBe(60_000);
    expect(wait(429, { "x-ratelimit-reset": "5" })).toBe(5000);
    expect(wait(403, { "retry-after": "3" })).toBe(3000);
    // A longer wait, or none named, stops the batch.
    expect(wait(429, { "retry-after": "61" })).toBeNull();
    expect(wait(429, {})).toBeNull();
    expect(wait(429, { "retry-after": "soon" })).toBeNull();
    expect(wait(403, {})).toBeNull();
    expect(wait(503, { "retry-after": "3" })).toBeNull();
    expect(wait(500, { "retry-after": "3" })).toBeNull();
    // The item says it waited, and how it ended.
    const one = buildRequest(gh, index, "issues/add-labels", label(31));
    const ok = callResult(one, reply(201, []), {});
    const again = callResult(one, reply(429, { message: "slow down" }), {});
    const r = batchResult([
      { kind: "sent", result: ok, waited: { status: 429, ms: 2000 } },
      { kind: "failed", result: again, waited: { status: 429, ms: 1000 } },
      { kind: "not-sent" },
    ]);
    expect(r.items.map((i) => i.header.replace(/ → .*$/, ""))).toEqual([
      `1. sent after a wait of 2 s (429): POST ${url(31)}`,
      `2. failed after a wait of 1 s (429): POST ${url(31)}`,
      "3. not sent",
    ]);
    expect(valid(r)).toEqual([]);
  });

  test("a retry after an unknown outcome carries the same idempotency key, a new write a new one", () => {
    const stripe = buildIndex({
      openapi: "3.0.3",
      info: { title: "Charges", version: "1" },
      paths: {
        "/v1/refunds": {
          post: {
            operationId: "PostRefunds",
            parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
            requestBody: {
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
        "/v1/notes": {
          post: {
            operationId: "PostNotes",
            parameters: [{ name: "idempotency-key", in: "header", schema: { type: "string" } }],
            requestBody: {
              content: { "application/json": { schema: { type: "object" } } },
            },
          },
        },
      },
    });
    const svc = parseServiceFile(
      "stripe.toml",
      'spec = "https://example.com/s.json"\nbase = "https://api.stripe.com"\n',
    ).service;
    if (!svc) throw new Error("the fixture service file did not parse");
    const refund = (charge: string) =>
      buildRequest(svc, stripe, "PostRefunds", { body: { charge } });
    // The operation declares the header (any case): the request is marked for a key.
    expect(refund("ch_1").idempotent).toBe(true);
    expect(buildRequest(svc, stripe, "PostNotes", { body: {} }).idempotent).toBe(true);
    // One that does not declare it gets none.
    const labels = buildRequest(gh, index, "issues/add-labels", label(31));
    expect(labels.idempotent).toBeUndefined();
    let made = 0;
    const keys = new IdempotencyKeys(() => `key-${++made}`);
    expect(keys.key(1, labels)).toBeUndefined();
    const first = keys.key(1, refund("ch_1"));
    expect(first).toBe("key-1");
    // Sent again byte for byte after an unknown outcome, or a status of 500 or above: the same.
    keys.settle(1, refund("ch_1"), first, { unknown: true });
    expect(keys.key(1, refund("ch_1"))).toBe("key-1");
    keys.settle(1, refund("ch_1"), "key-1", { status: 502 });
    expect(keys.key(1, refund("ch_1"))).toBe("key-1");
    // Another agent, or another body, gets its own.
    expect(keys.key(2, refund("ch_1"))).toBe("key-2");
    expect(keys.key(1, refund("ch_2"))).toBe("key-3");
    // A request that was answered gets a new key the next time.
    keys.settle(1, refund("ch_1"), "key-1", { status: 201 });
    expect(keys.key(1, refund("ch_1"))).toBe("key-4");
    keys.settle(1, refund("ch_1"), "key-4", { status: 429 });
    expect(keys.key(1, refund("ch_1"))).toBe("key-5");
    // Its review: a second try that never reached the service (a name that did not resolve, a
    // refusal before it was sent) keeps the key, since only an answer below 500 forgets it.
    keys.settle(1, refund("ch_1"), "key-5", { unknown: true });
    keys.settle(1, refund("ch_1"), "key-5", {});
    expect(keys.key(1, refund("ch_1"))).toBe("key-5");
    // Its review: two services with one base (two accounts) never share a key.
    const other = parseServiceFile(
      "stripe2.toml",
      'spec = "https://example.com/s.json"\nbase = "https://api.stripe.com"\n',
    ).service;
    if (!other) throw new Error("the fixture service file did not parse");
    const theirs = buildRequest(other, stripe, "PostRefunds", { body: { charge: "ch_1" } });
    expect(keys.key(1, theirs)).not.toBe("key-5");
    // The connection's keys go with it.
    keys.settle(1, refund("ch_1"), "key-5", { unknown: true });
    keys.forget(1);
    expect(keys.key(1, refund("ch_1"))).not.toBe("key-5");
  });
});

// Behaviour 52: a batch whose requests carry headers says so once, as a single write does.
describe("the headers a batch sends", () => {
  test("a batch's question says that headers go with its requests", () => {
    const asked = (what: object) => ({
      id: 1,
      tool: "vimma_api_call",
      label: { client: "claude-code" },
      what,
    });
    const withTable = { ...gh, headers: [["X-Team", "blue"]] as [string, string][] };
    const calls = [label(31), label(32)];
    const requests = buildBatch(withTable, index, calls);
    const summary = batchSummary(withTable, index, calls, requests) ?? undefined;
    for (const what of [batchWhat(requests), batchWhat(requests, { summary })]) {
      const t = text(questionLine(asked(what), { grantMinutes: 0 }));
      expect(t).toMatch(/ · with headers \(:mcp request shows them\)$/);
      expect(t.match(/with headers/g)).toHaveLength(1);
    }
    const plain = buildBatch(gh, index, calls);
    expect(text(questionLine(asked(batchWhat(plain)), { grantMinutes: 0 }))).not.toContain(
      "headers",
    );
  });
});

describe("a long body is said on a write's question (behaviour 56, decision 49)", () => {
  test("a write whose body is longer than 500 characters says it is not shown whole", () => {
    const asked = (what: object) => ({
      id: 1,
      tool: "vimma_api_call",
      label: { client: "claude-code" },
      what,
    });
    const long = Array.from({ length: 60 }, (_, i) => `label-${i}`);
    const one = buildRequest(gh, index, "issues/add-labels", label(31, long));
    expect(one.body?.length).toBe(662);
    const single = questionLine(asked(callWhat(one)), { grantMinutes: 0 });
    expect(text(single)).toMatch(/ · the body \(662 characters\) is not shown whole$/);
    expect(single.hint).toBe("y send it · n stop · :mcp request shows it whole");
    // 500 characters or fewer: no line.
    const short = buildRequest(gh, index, "issues/add-labels", label(31));
    expect(text(questionLine(asked(callWhat(short)), { grantMinutes: 0 }))).not.toContain(
      "not shown whole",
    );
    // A batch says it once, after its requests, summed up or not.
    const calls = [label(31, long), label(32, long), label(33)];
    const requests = buildBatch(gh, index, calls);
    const summary = batchSummary(gh, index, calls, requests) ?? undefined;
    for (const what of [batchWhat(requests), batchWhat(requests, { summary })]) {
      const t = text(questionLine(asked(what), { grantMinutes: 0 }));
      expect(t).toMatch(/ · 2 bodies over 500 characters are not shown whole$/);
      expect(t.match(/not shown whole/g)).toHaveLength(1);
    }
  });
});

// recorded-apis behaviours 26 and 31: a recorded service's batch of writes is built as its single
// calls are, from the recorded shapes, and its one question names whose sign-in the requests
// use and an old description's age.
describe("a recorded service's batch (recorded-apis behaviours 26 and 31)", () => {
  const read = readDescription(
    readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
  if (!("description" in read)) throw new Error(read.error);
  const shopIndex = recordedIndex(read.description);
  const shop = {
    name: "shop",
    site: "shop.example",
    only: shopIndex.operations.map((o) => o.id),
    write: true,
  };
  const add = (productId: number) => ({
    operation: "post-api-basket-items",
    body: { productId, quantity: 1 },
  });
  const asked = (what: object) => ({
    id: 1,
    tool: "vimma_api_call",
    label: { client: "claude-code" },
    what,
  });
  const AGE = "recorded 34 days ago; record it again with :api record shop";

  test("each item is built as a recorded call, and a read or a bad item refuses the batch", () => {
    const requests = buildRecordedBatch(shop, shopIndex, [add(1), add(2)]);
    expect(requests.map((r) => [r.method, r.url, r.body, r.recorded?.site])).toEqual([
      [
        "POST",
        "https://shop.example/api/basket/items",
        '{"productId":1,"quantity":1}',
        "shop.example",
      ],
      [
        "POST",
        "https://shop.example/api/basket/items",
        '{"productId":2,"quantity":1}',
        "shop.example",
      ],
    ]);
    expect(Object.isFrozen(requests)).toBe(true);
    const refused = (calls: unknown[]) => {
      try {
        buildRecordedBatch(shop, shopIndex, calls as never);
      } catch (e) {
        expect(e).toBeInstanceOf(ApiAgentError);
        return (e as Error).message;
      }
      throw new Error("expected an ApiAgentError");
    };
    expect(refused([add(1), { operation: "get-api-products-p1", args: { p1: 1 } }])).toBe(
      "calls[1]: get-api-products-p1 reads, and a batch holds writes only: call it on its own",
    );
    expect(
      refused([add(1), { operation: "post-api-basket-items", body: { coupon: "x" } }]),
    ).toMatch(/^calls\[1\]: .*coupon/);
    // Writes off: refused as a single write is, before anything is asked.
    expect(() => buildRecordedBatch({ ...shop, write: false }, shopIndex, [add(1)])).toThrow(
      ApiAgentError,
    );
  });

  test("its question names the call's sign-in and an old description's age", () => {
    const requests = buildRecordedBatch(shop, shopIndex, [add(1), add(2)]);
    const what = batchWhat(requests, { session: "shop.example", signIn: "conversation", age: AGE });
    const line = questionLine(asked(what), { grantMinutes: 0 });
    expect(text(line)).toBe(
      "▲ claude-code wants to send 2 requests with this conversation's sign-in on shop.example: " +
        "shop → 1. POST https://shop.example/api/basket/items  productId 1, quantity 1 · " +
        "2. POST https://shop.example/api/basket/items  productId 2, quantity 1 · " +
        AGE,
    );
    expect(line.hint).toBe("y send all 2 · n stop · :mcp request shows them whole");
    expect(requestView(asked(what))?.title).toBe(
      "▲ claude-code wants to send 2 requests with this conversation's sign-in on " +
        "shop.example: shop",
    );
    // The agent workspace's when not said; no age when the description is young.
    const shared = batchWhat(requests, { session: "shop.example" });
    expect(text(questionLine(asked(shared), { grantMinutes: 0 }))).toMatch(
      /^▲ claude-code wants to send 2 requests with the agent workspace's sign-in on shop\.example: shop → 1\. POST .*quantity 1$/,
    );
  });
});

// The edges of a batch's summary, its question, its idempotency keys and its result
// (behaviours 38, 51 and 52, decision 44): each case the summary leaves to the numbered lines,
// the bounds of the held keys, and each item's words.
describe("the edges of a batch's summary", () => {
  const SHOP = buildIndex({
    openapi: "3.0.3",
    info: { title: "Shop", version: "1" },
    paths: {
      "/items/{owner}": {
        post: {
          operationId: "addItem",
          parameters: [
            { name: "owner", in: "path", required: true, schema: { type: "string" } },
            { name: "tag", in: "query", schema: { type: "string" } },
            { name: "flag", in: "query", schema: { type: "boolean" } },
            { name: "ids", in: "query", schema: { type: "array", items: { type: "integer" } } },
          ],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
      },
      "/notes/{owner}": {
        post: {
          operationId: "addNote",
          parameters: [{ name: "owner", in: "path", required: true, schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
      },
      "/forms": {
        post: {
          operationId: "addForm",
          requestBody: {
            content: { "application/x-www-form-urlencoded": { schema: { type: "object" } } },
          },
        },
      },
      "/plain": {
        post: {
          operationId: "addPlain",
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  });
  const parsed = parseServiceFile(
    "shop.toml",
    'spec = "https://example.com/shop.json"\nbase = "https://shop.example"\n',
  ).service;
  if (!parsed) throw new Error("the fixture service file did not parse");
  const shop = parsed;
  type Call = { operation: string; args?: Record<string, unknown>; body?: unknown };
  const sum = (calls: Call[]) => batchSummary(shop, SHOP, calls, buildBatch(shop, SHOP, calls));
  const item = (args: Record<string, unknown>, body: unknown = { n: 1 }) => ({
    operation: "addItem",
    args: { owner: "o", ...args },
    body,
  });

  test("a batch of two operations with one method is not summed up", () => {
    expect(
      sum([item({}), { operation: "addNote", args: { owner: "o" }, body: { n: 1 } }]),
    ).toBeNull();
  });

  test("requests that do not match the calls, or none, are not summed up", () => {
    const calls = [item({}), item({ owner: "p" })];
    expect(
      batchSummary(shop, SHOP, [...calls, item({})], buildBatch(shop, SHOP, calls)),
    ).toBeNull();
    expect(batchSummary(shop, SHOP, [], [])).toBeNull();
  });

  test("a form body, or a body that is not a JSON object, is not summed up", () => {
    expect(
      sum([
        { operation: "addForm", body: { n: 1 } },
        { operation: "addForm", body: { n: 2 } },
      ]),
    ).toBeNull();
    const one = buildBatch(shop, SHOP, [item({}), item({ owner: "p" })]);
    for (const body of ["[1]", '"abc"']) {
      const requests = one.map((r) => ({ ...r, body }));
      expect(batchSummary(shop, SHOP, [item({}), item({ owner: "p" })], requests), body).toBeNull();
    }
  });

  test("a call without a body beside one with an empty body is not summed up", () => {
    expect(sum([item({}, {}), { operation: "addItem", args: { owner: "p" } }])).toBeNull();
  });

  test("keys and arguments in another order are the same keys", () => {
    expect(
      sum([
        { operation: "addItem", args: { owner: "o", tag: "a" }, body: { n: 1, m: 2 } },
        { operation: "addItem", args: { tag: "a", owner: "p" }, body: { m: 2, n: 1 } },
      ]),
    ).toMatchObject({
      fields: [
        { name: "n", value: "1" },
        { name: "m", value: "2" },
        { name: "owner", value: "o, p" },
      ],
    });
  });

  test("calls without arguments are summed up by their bodies", () => {
    expect(
      sum([
        { operation: "addPlain", body: { n: 1 } },
        { operation: "addPlain", body: { n: 2 } },
      ]),
    ).toMatchObject({ url: "https://shop.example/plain", fields: [{ name: "n", value: "1–2" }] });
    // buildRequest reads args of null as none.
    expect(
      sum([
        { operation: "addPlain", args: null, body: { n: 1 } },
        { operation: "addPlain", args: null, body: { n: 2 } },
      ] as unknown as Call[]),
    ).toMatchObject({ url: "https://shop.example/plain", fields: [{ name: "n", value: "1–2" }] });
  });

  test("a batch whose address leaves too little room for the summary's markers is not summed up", () => {
    // The summary builds the address once with a marker of 15 characters in place of each
    // argument that differs; past the address bound it is shown one numbered line a request.
    const at = (n: number) =>
      sum([item({ tag: "t".repeat(n) }), item({ owner: "p", tag: "t".repeat(n) })]);
    const head = "https://shop.example/items/o?tag=".length;
    const room = MAX_URL_CHARS - head - "Vimma0Differs2x".length + "o".length;
    expect(at(room)).toMatchObject({
      url: `https://shop.example/items/{owner}?tag=${"t".repeat(room)}`,
    });
    expect(buildBatch(shop, SHOP, [item({ tag: "t".repeat(room + 1) })])).toHaveLength(1);
    expect(at(room + 1)).toBeNull();
  });

  test("an argument given to some calls only is not summed up", () => {
    expect(sum([item({ tag: "a" }), item({})])).toBeNull();
  });

  test("objects that differ are listed, and a null beside a number is no range", () => {
    expect(sum([item({}, { n: { a: 1 } }), item({}, { n: { a: 2 } })])?.fields).toEqual([
      { name: "n", value: '{"a":1}, {"a":2}' },
    ]);
    expect(sum([item({}, { n: null }), item({}, { n: 1 })])?.fields).toEqual([
      { name: "n", value: "null, 1" },
    ]);
  });

  test("a list of values is shown only when each one is shown whole", () => {
    expect(sum([item({}, { n: "a" }), item({}, { n: "x".repeat(60) })])).toBeNull();
  });

  test("an argument of a list differs as a list, and is not summed up; one of one value is", () => {
    expect(sum([item({ ids: [1, 2] }), item({ ids: [3, 4] })])).toBeNull();
    expect(sum([item({ ids: [5] }), item({ ids: [6] })])).toMatchObject({
      fields: [
        { name: "n", value: "1" },
        { name: "ids", value: "5–6" },
      ],
    });
  });

  test("a boolean argument that differs is listed", () => {
    expect(sum([item({ flag: true }), item({ flag: false })])).toMatchObject({
      fields: [
        { name: "n", value: "1" },
        { name: "flag", value: "true, false" },
      ],
    });
  });

  test("arguments are listed up to 40 columns each", () => {
    const at = (n: number) => [item({ owner: "x".repeat(n) }), item({ owner: "y".repeat(n) })];
    expect(sum(at(40))?.fields[1]).toEqual({
      name: "owner",
      value: `${"x".repeat(40)}, ${"y".repeat(40)}`,
    });
    expect(sum(at(41))).toBeNull();
  });

  test("an argument the address escapes otherwise is not summed up, whichever request", () => {
    expect(sum([item({ owner: "a(" }), item({ owner: "b" })])).toBeNull();
    expect(sum([item({ owner: "b" }), item({ owner: "a(" })])).toBeNull();
  });

  test("the summary's bound is the longest request's line", () => {
    const body = (v: string) => ({ a: v, b: v, c: v });
    const long = "x".repeat(38);
    expect(sum([item({}, body("s")), item({}, body(long))])).toMatchObject({
      fields: [
        { name: "a", value: `"s", "${long}"` },
        { name: "b", value: `"s", "${long}"` },
        { name: "c", value: `"s", "${long}"` },
      ],
    });
  });

  test("a summary exactly twice the longest request's line is used, a longer one is not", () => {
    // Four requests of one body field, each value `L` letters: the summary
    // `4× POST https://shop.example/items/o  a "…", "…", "…", "…"` is 54 + 4L characters, the
    // longest line `POST https://shop.example/items/o  a "…"` 39 + L, so 12 letters make the
    // summary exactly twice it, and 13 two characters past it.
    const of = (n: number) => sum(["a", "b", "c", "d"].map((c) => item({}, { a: c.repeat(n) })));
    expect(of(12)).toMatchObject({ count: 4, fields: [{ name: "a" }] });
    expect(of(13)).toBeNull();
  });

  test("requests of another operation, method or type than their calls are not summed up", () => {
    const calls = [item({}), item({ owner: "p" })];
    const sent = buildBatch(shop, SHOP, calls);
    expect(batchSummary(shop, SHOP, calls, sent)).not.toBeNull();
    for (const change of [
      { operation: "addNote" },
      { method: "PUT" },
      { contentType: "application/x-www-form-urlencoded" },
    ]) {
      const changed = sent.map((r, i) => (i ? { ...r, ...change } : r));
      expect(batchSummary(shop, SHOP, calls, changed), JSON.stringify(change)).toBeNull();
    }
  });

  test("an argument named by one call only, or a list beside one value, is not summed up", () => {
    const sent = buildBatch(shop, SHOP, [item({}), item({})]);
    expect(batchSummary(shop, SHOP, [item({}), item({ tag: undefined })], sent)).toBeNull();
    expect(sum([item({ ids: [1, 2] }), item({ ids: [5] })])).toBeNull();
  });

  test("an argument whose value reads as another's marker is not summed up", () => {
    const tag = "Vimma0Differs2x";
    expect(sum([item({ owner: "a", tag }), item({ owner: "b", tag })])).toBeNull();
  });

  test("a batch of equal requests without a body says so", () => {
    const remove = { operation: "issues/remove-all-labels", args: label(31).args };
    const calls = [remove, remove];
    const requests = buildBatch(gh, index, calls);
    const summary = batchSummary(gh, index, calls, requests);
    expect(summary).toMatchObject({ fields: [] });
    expect(batchWhat(requests, { summary: summary ?? undefined }).detail).toBe(
      `github 2 requests: 2× DELETE ${url(31)}  no body`,
    );
  });
});

describe("the edges of a batch's question", () => {
  const requests = () => buildBatch(gh, index, [label(31), label(32)]);

  test("the numbered lines join fields with commas, and a request without a body says so", () => {
    const calls = [
      { ...label(31), body: { labels: ["a"], note: "b" } },
      { operation: "issues/remove-all-labels", args: label(32).args },
    ];
    expect(batchWhat(buildBatch(gh, index, calls as never)).detail).toBe(
      `github 2 requests: 1. POST ${url(31)}  labels ["a"], note "b" · ` +
        `2. DELETE ${url(32)}  no body`,
    );
  });

  test("a proposed service's batch is named as proposed, with its base", () => {
    const what = batchWhat(requests(), { proposed: "https://api.github.com" });
    expect(what).toMatchObject({ proposed: true, base: "https://api.github.com" });
    expect(what.detail).toMatch(/^github \(proposed\) 2 requests: /);
    const plain = batchWhat(requests());
    for (const key of ["proposed", "base", "session", "signIn"]) {
      expect(plain, key).not.toHaveProperty(key);
    }
  });

  test("headers on any one request are said", () => {
    const [one, two] = requests();
    if (!one || !two) throw new Error("no requests");
    const what = batchWhat([one, { ...two, headers: [["X-Trace", "1"]] } as never]);
    expect(what).toHaveProperty("headers", true);
  });

  test("a recorded batch's sign-in is the agent workspace's unless said", () => {
    expect(batchWhat(requests(), { session: "shop.example" })).toMatchObject({
      session: "shop.example",
      signIn: "workspace",
    });
  });
});

describe("the edges of the idempotency keys", () => {
  const svc = parseServiceFile(
    "stripe.toml",
    'spec = "https://example.com/s.json"\nbase = "https://api.stripe.com"\n',
  ).service;
  if (!svc) throw new Error("the fixture service file did not parse");
  const stripe = buildIndex({
    openapi: "3.0.3",
    info: { title: "Charges", version: "1" },
    paths: {
      "/v1/refunds": {
        post: {
          operationId: "PostRefunds",
          parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
          requestBody: { content: { "application/json": { schema: { type: "object" } } } },
        },
      },
    },
  });
  const refund = (charge: string) => buildRequest(svc, stripe, "PostRefunds", { body: { charge } });
  const keys = () => {
    let made = 0;
    return new IdempotencyKeys(() => `key-${++made}`);
  };

  test("a status of exactly 500 keeps the key", () => {
    const k = keys();
    const first = k.key(1, refund("a"));
    k.settle(1, refund("a"), first, { status: 500 });
    expect(k.key(1, refund("a"))).toBe(first);
  });

  test("each unanswered request keeps its own key, and an answer forgets only its own", () => {
    const k = keys();
    const a = k.key(1, refund("a"));
    const b = k.key(1, refund("b"));
    k.settle(1, refund("a"), a, { unknown: true });
    k.settle(1, refund("b"), b, { unknown: true });
    expect([k.key(1, refund("a")), k.key(1, refund("b"))]).toEqual([a, b]);
    k.settle(1, refund("a"), a, { status: 201 });
    expect(k.key(1, refund("b"))).toBe(b);
  });

  test("a request of another content type is another request", () => {
    const k = keys();
    const a = k.key(1, refund("a"));
    k.settle(1, refund("a"), a, { unknown: true });
    const form = { ...refund("a"), contentType: "application/x-www-form-urlencoded" };
    expect(k.key(1, form)).not.toBe(a);
  });

  test("at most 100 keys are held, the oldest going first, a key settled again the newest", () => {
    const k = keys();
    const held: string[] = [];
    for (let i = 0; i < 100; i++) {
      const key = k.key(1, refund(`c${i}`)) as string;
      k.settle(1, refund(`c${i}`), key, { unknown: true });
      held.push(key);
    }
    expect(k.key(1, refund("c0"))).toBe(held[0]);
    // c0 again: now the newest, so c1 is the oldest.
    k.settle(1, refund("c0"), held[0], { unknown: true });
    const extra = k.key(1, refund("c100")) as string;
    k.settle(1, refund("c100"), extra, { unknown: true });
    expect(k.key(1, refund("c0"))).toBe(held[0]);
    expect(k.key(1, refund("c1"))).not.toBe(held[1]);
    expect(k.key(1, refund("c2"))).toBe(held[2]);
    expect(k.key(1, refund("c100"))).toBe(extra);
  });

  test("the held requests' characters are bounded, the oldest going first", () => {
    const k = keys();
    const big = (c: string) => refund(c.repeat(900 * 1024));
    const settle = (c: string) => {
      const key = k.key(1, big(c)) as string;
      k.settle(1, big(c), key, { unknown: true });
      return key;
    };
    const [a, b, c] = ["a", "b", "c"].map(settle);
    expect(k.key(1, big("a"))).not.toBe(a);
    expect([k.key(1, big("b")), k.key(1, big("c"))]).toEqual([b, c]);
  });

  test("no key is held without one, for a request that takes none, or after an answer", () => {
    const k = keys();
    k.settle(1, refund("a"), undefined, { unknown: true });
    // A request of an operation that declares no key: as buildRequest makes it, without the flag.
    const { idempotent, ...plain } = refund("a");
    expect(idempotent).toBe(true);
    k.settle(1, plain, "key-x", { unknown: true });
    expect(k.held.size).toBe(0);
    const a = k.key(1, refund("a"));
    k.settle(1, refund("a"), a, { unknown: true });
    k.settle(1, refund("a"), a, { status: 201 });
    expect(k.held.has(1)).toBe(false);
  });

  test("a request longer than the bound alone keeps its key", () => {
    const k = keys();
    const long = { ...refund("a"), body: "x".repeat(2 * 1024 * 1024 + 1) };
    const key = k.key(1, long);
    k.settle(1, long, key, { unknown: true });
    expect(k.key(1, long)).toBe(key);
  });

  test("held requests of exactly 2 MiB stay, and one character more lets the oldest go", () => {
    const k = keys();
    // The characters a held request is kept by: its service, method and address, content type
    // and body.
    const chars = (r: ReturnType<typeof refund>) =>
      `${r.service}\n${r.method} ${r.url}\n${r.contentType ?? ""}\n${r.body ?? ""}`.length;
    const settle = (r: ReturnType<typeof refund>) => {
      const key = k.key(1, r) as string;
      k.settle(1, r, key, { unknown: true });
      return key;
    };
    // A body holds at most 1 MiB, so three requests make the 2 MiB.
    const first = refund("a".repeat(900 * 1024));
    const second = refund("b".repeat(900 * 1024));
    const third = refund(
      "c".repeat(2 * 1024 * 1024 - chars(first) - chars(second) - chars(refund(""))),
    );
    expect(chars(first) + chars(second) + chars(third)).toBe(2 * 1024 * 1024);
    const held = [first, second, third].map(settle);
    expect([first, second, third].map((r) => k.key(1, r))).toEqual(held);
    const fourth = settle(refund("d"));
    expect(k.key(1, first)).not.toBe(held[0]);
    expect([second, third, refund("d")].map((r) => k.key(1, r))).toEqual([
      held[1],
      held[2],
      fourth,
    ]);
  });
});

describe("the edges of a batch's result", () => {
  const one = buildRequest(gh, index, "issues/add-labels", label(31));

  test("a reply's wait is said on its line", () => {
    const busy = callResult(one, { ...reply(429, { message: "slow" }), retryAfter: "30" }, {});
    expect(batchResult([{ kind: "failed", result: busy }]).items[0]?.header).toContain(
      " · Retry-After 30",
    );
  });

  test("an item sent again whose outcome is unknown says it waited", () => {
    const r = batchResult([
      { kind: "unknown", error: "outcome unknown: no answer", waited: { status: 429, ms: 1500 } },
    ]);
    expect(r.items[0]?.header).toBe(
      "1. (sent again after a wait of 2 s (429)) outcome unknown: no answer",
    );
  });

  test("a batch stopped at its first item, or at one not sent, says so", () => {
    expect(batchResult([{ kind: "failed", error: "refused" }, { kind: "not-sent" }])).toMatchObject(
      {
        summary:
          "the batch stopped at request 1 of 2 (failed): 0 sent before it, 1 not sent: check its " +
          "line below before you call again",
        complete: false,
      },
    );
    const ok = callResult(one, reply(201, []), {});
    expect(batchResult([{ kind: "sent", result: ok }, { kind: "not-sent" }]).summary).toBe(
      "the batch stopped at request 2 of 2 (not sent): 1 sent before it, 0 not sent: check its " +
        "line below before you call again",
    );
  });
});
