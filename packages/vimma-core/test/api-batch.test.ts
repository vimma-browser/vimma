// A batch of writes under one question (docs/specs/agent-apis.md behaviour 38, decisions 34
// and 44, Delivery 12): the batch's arguments, its items built and checked before anything is
// asked, its count towards the write rate, its question and `:mcp request`'s text, each item's
// log row, and the result that says what became of each item, within max_chars.
import { describe, expect, test } from "vitest";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN, wrapUntrusted } from "../src/agent/agent.mjs";
import {
  checkpointNotice,
  checkpointText,
  deniedNotice,
  opensRequestList,
  questionLine,
  requestView,
} from "../src/agent/agent-prompt.mjs";
import { ApiAgentError, callResult, callWhat } from "../src/api/api-agent.mjs";
import {
  MAX_BATCH,
  batchCap,
  batchItemWhat,
  batchResult,
  batchWhat,
  buildBatch,
} from "../src/api/api-batch.mjs";
import { ApiRates, API_WRITE_PER_MINUTE } from "../src/api/api-rate.mjs";
import { buildRequest } from "../src/api/api-request.mjs";
import { buildIndex } from "../src/api/openapi-index.mjs";
import { parseServiceFile } from "../src/config/apis-file.mjs";
import { parseAgentRequest, validateMessage } from "../src/control/control.mjs";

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
    expect(MAX_BATCH).toBe(20);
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
    ).toEqual(["calls[1].args must be an object of parameters", "calls[1].body must be an object"]);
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
    expect(deniedNotice(q, "user")).toBe("stopped claude-code's 2 requests to api.github.com");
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
      "the batch stopped at request 2 of 3 (failed): 1 sent before it, 1 not sent",
    );
    expect(r.items.map((i) => i.header)).toEqual([
      `1. sent: POST ${url(31)} → 200 application/json, 19 characters`,
      `2. failed: POST ${url(32)} → 422 application/json, 27 characters · the service ` +
        "refused the arguments (422): its reply says why",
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
        "made the change: read it before you send this write again",
    );
    // A read that timed out changed nothing: it says so plainly.
    const read = buildRequest(gh, index, "issues/list-labels", { args: label(1).args });
    expect(() => callResult(read, timeout, {})).toThrow(
      "api.github.com did not answer within 30 s",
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
      /^the service answered 201, so the change was made, but Vimma cannot show its reply: /,
    );
    // A connection refused before the request was written sent nothing (#1854's `unsent`).
    expect(() => callResult(one, { kind: "error", unsent: true }, {})).toThrow(
      /^the request to api\.github\.com failed \(network error\); nothing was sent$/,
    );
    // A read keeps its plain errors.
    expect(() => callResult(read, { kind: "error" }, {})).toThrow(
      /^the request to api\.github\.com failed \(network error\)$/,
    );
    const r = batchResult([
      { kind: "sent", result: callResult(one, reply(201, []), {}) },
      { kind: "unknown", error: unknown },
      { kind: "not-sent" },
    ]);
    expect(r.summary).toBe(
      "the batch stopped at request 2 of 3 (outcome unknown): 1 sent before it, 1 not sent",
    );
    expect(r.items[1]?.header).toBe(`2. ${unknown}`);
    expect(valid(r)).toEqual([]);
  });
});
