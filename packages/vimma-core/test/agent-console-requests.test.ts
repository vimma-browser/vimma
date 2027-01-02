// docs/specs/agent-browser-parity.md, delivery 9 (behaviour 11, P18): `vimma_console` with
// `requests: "all"` lists the tab's last 100 requests, those that succeeded beside those that
// failed, each with its method, status, type and redacted address, never headers or bodies.
// Without the argument a read lists failed requests only.
import { describe, expect, test } from "vitest";
import {
  AGENT_CONSOLE,
  consoleLists,
  logRequestStop,
  newRequestLogs,
  succeededStatus,
  unfailedFields,
  tabRequests,
} from "../src/agent/agent-act.ts";
import { redactUrl } from "../src/agent/agent-redact.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { visits } from "./visits.ts";
import type { RequestEntry } from "../src/agent/agent-act.ts";

const req = (url: string, time: number, extra: Partial<RequestEntry> = {}): RequestEntry => ({
  method: "GET",
  url,
  status: 200,
  type: "fetch",
  time,
  ...extra,
});
const lines = (s: string) => (s ? s.split("\n").map((l) => JSON.parse(l)) : []);

describe("a tab's request logs (P18)", () => {
  test("a request that did not fail is logged apart from the failed ones", () => {
    const logs = newRequestLogs();
    logRequestStop(logs, req("/ok", 1), 1, false);
    logRequestStop(logs, req("/bad", 2, { status: 500 }), 2, true);
    expect(logs.ok.entries.map((e) => e.url)).toEqual(["/ok"]);
    expect(logs.failed.entries.map((e) => e.url)).toEqual(["/bad"]);
    expect(tabRequests(logs, false).map((e) => e.url)).toEqual(["/bad"]);
    expect(
      tabRequests(logs, true)
        .map((e) => e.url)
        .sort(),
    ).toEqual(["/bad", "/ok"]);
  });

  test("one entry per channel: a channel that fails after it stopped well counts as failed", () => {
    const logs = newRequestLogs();
    logRequestStop(logs, req("/img", 1), 7, false);
    logRequestStop(logs, req("/img", 2, { status: undefined, error: "NS_ERROR_X" }), 7, true);
    expect(logs.ok.entries).toEqual([]);
    expect(logs.failed.entries).toHaveLength(1);
    // A failed channel that stops again without an error stays failed, listed once.
    logRequestStop(logs, req("/img", 3), 7, false);
    expect(logs.ok.entries).toEqual([]);
    expect(tabRequests(logs, true)).toHaveLength(1);
    // A channel that stops twice well is listed once, with its first time.
    logRequestStop(logs, req("/a", 4), 8, false);
    logRequestStop(logs, req("/a", 5), 8, false);
    expect(logs.ok.entries).toEqual([req("/a", 4)]);
  });

  test("at most AGENT_CONSOLE.log of each kind are kept, the newest", () => {
    const logs = newRequestLogs();
    for (let i = 0; i < AGENT_CONSOLE.log + 30; i++)
      logRequestStop(logs, req(`/${i}`, i), i, false);
    expect(logs.ok.entries).toHaveLength(AGENT_CONSOLE.log);
    expect(logs.ok.entries[0]?.url).toBe("/30");
    expect(logs.ok.channels.size).toBe(AGENT_CONSOLE.log);
    // Many successes never push the failed requests out.
    logRequestStop(logs, req("/bad", 1, { status: 404 }), 1000, true);
    for (let i = 0; i < 300; i++) logRequestStop(logs, req(`/n${i}`, 2000 + i), 2000 + i, false);
    expect(tabRequests(logs, false).map((e) => e.url)).toEqual(["/bad"]);
  });

  test("requests of the same millisecond are listed newest first", () => {
    const logs = newRequestLogs();
    for (let i = 0; i < 4; i++) logRequestStop(logs, req(`/${i}`, 5), i, false);
    logRequestStop(logs, req("/bad", 5, { status: 500 }), 9, true);
    logRequestStop(logs, req("/bad2", 5, { status: 500 }), 10, true);
    const { requests } = consoleLists([], tabRequests(logs, true), 0, AGENT_CONSOLE.bytes, {
      limit: 2,
    });
    expect(lines(requests).map((r) => r.url)).toEqual(["/3", "/2"]);
    const failed = consoleLists([], tabRequests(logs, false), 0, AGENT_CONSOLE.bytes, {});
    expect(lines(failed.requests).map((r) => r.url)).toEqual(["/bad2", "/bad"]);
  });

  test("a redirect's leg is not listed; a cancelled or handed-off one says so", () => {
    // A cross-site redirect's hop is hidden from the page's script, and the target's own channel
    // is listed anyway.
    expect(unfailedFields(301, "NS_BINDING_REDIRECTED")).toBe(null);
    expect(unfailedFields(200, null)).toEqual({ status: 200 });
    expect(unfailedFields(0, "NS_BINDING_ABORTED")).toEqual({ error: "NS_BINDING_ABORTED" });
    expect(unfailedFields(200, "NS_BINDING_RETARGETED")).toEqual({
      status: 200,
      error: "NS_BINDING_RETARGETED",
    });
  });

  test("a channel that stops again fills the status it lacked", () => {
    const logs = newRequestLogs();
    logRequestStop(logs, req("/sw", 1, { status: undefined }), 4, false);
    logRequestStop(logs, req("/sw", 2), 4, false);
    expect(logs.ok.entries).toEqual([req("/sw", 1)]);
  });

  test("a status is kept only when it is one", () => {
    expect(succeededStatus(200)).toEqual({ status: 200 });
    expect(succeededStatus(304)).toEqual({ status: 304 });
    for (const none of [0, -1, 1.5, 1000, Number.NaN]) expect(succeededStatus(none)).toEqual({});
  });

  // Counted, not timed (visits.ts): by the clock, 10,000 stops of a long address took 0.6 s on an
  // idle machine and over 3 s when the suite shared the machine, nearly all of it redactUrl's
  // fixed work per address, which reads at most 4 × AGENT_CONSOLE.url characters of it (agentUrl,
  // whose bounded read agent-keys.test.ts checks through agentTitle). What a stop costs the logs is
  // counted here: once both logs are full, every stop costs the same steps however many came
  // before, so eight times the stops take eight times the steps. A log that kept every channel, or
  // scanned every entry it ever had, would take more for each stop than for the last.
  test("a page of many requests costs the parent little", () => {
    const url = redactUrl(
      `https://a.example/${"p/".repeat(1000)}?token=abc&${"q=1&".repeat(1000)}`,
      AGENT_CONSOLE.url,
    );
    const full = 14 * AGENT_CONSOLE.log;
    const stops = (count: number) => {
      const logs = newRequestLogs();
      const stop = (i: number) => logRequestStop(logs, req(`${url}${i}`, i), i, i % 7 === 0);
      for (let i = 0; i < full; i++) stop(i);
      const steps = visits(() => {
        for (let i = full; i < full + count; i++) stop(i);
      });
      return { logs, steps };
    };
    const small = stops(700).steps;
    const { logs, steps } = stops(8 * 700);
    expect(small).toBeGreaterThan(700);
    expect(steps).toBeLessThanOrEqual(8 * small);
    const all = tabRequests(logs, true);
    const { requests } = consoleLists([], all, 0, AGENT_CONSOLE.bytes, {});
    expect(all).toHaveLength(2 * AGENT_CONSOLE.log);
    expect(lines(requests)).toHaveLength(AGENT_CONSOLE.requests);
    expect(requests).not.toContain("abc");
  });
});

describe("the requests of a read (P18)", () => {
  const failed = [req("/bad?token=t1", 3, { status: 500 })];
  const ok = [req("/ok?page=2&api_key=k1", 2), req("/ok2", 4, { status: 304, type: "image" })];

  test("all lists both, newest first, with method, status, type, address and time", () => {
    const { requests } = consoleLists([], [...failed, ...ok], 0, AGENT_CONSOLE.bytes, {});
    expect(lines(requests)).toEqual([
      { method: "GET", url: "/ok2", status: 304, type: "image", time: 4 },
      { method: "GET", url: "/bad?token=[redacted]", status: 500, type: "fetch", time: 3 },
      { method: "GET", url: "/ok?page=2&api_key=[redacted]", status: 200, type: "fetch", time: 2 },
    ]);
  });

  test("at most AGENT_CONSOLE.requests, the newest, and the rest counted", () => {
    const many = Array.from({ length: 150 }, (_, i) => req(`/${i}`, i + 1));
    const { requests, dropped } = consoleLists([], many, 0, AGENT_CONSOLE.bytes, {});
    expect(lines(requests)).toHaveLength(AGENT_CONSOLE.requests);
    expect(lines(requests)[0].url).toBe("/149");
    expect(dropped).toBe(50);
  });
});

describe("the protocol's requests argument (P18)", () => {
  const errorsOf = (args: object) =>
    validateMessage({ type: "request", id: 1, command: "agent-console", args }).errors;

  test('only "all" is taken', () => {
    expect(errorsOf({ tab: "12", requests: "all" })).toEqual([]);
    const says = 'requests must be "all"';
    for (const bad of ["failed", "ALL", true, 1, ["all"], null]) {
      expect(errorsOf({ tab: "12", requests: bad }), JSON.stringify(bad)).toEqual([says]);
    }
  });

  test("the parsed request keeps it", () => {
    expect(parseAgentRequest("agent-console", { tab: "12", requests: "all", limit: 5 })).toEqual({
      command: "agent-console",
      args: { tab: "12", limit: 5, requests: "all" },
    });
    expect(parseAgentRequest("agent-console", { tab: "12" })).toEqual({
      command: "agent-console",
      args: { tab: "12" },
    });
  });
});

describe("the built-in agent's console result with all requests", () => {
  const page = { url: "https://app.example/", title: "App" };
  const empty = "<untrusted-web-content>\n\n</untrusted-web-content>";
  const one = '<untrusted-web-content>\n{"method":"GET"}\n</untrusted-web-content>';
  const texts = (r: any) => r.content.map((c: any) => c.text);

  test("the tool passes requests to the command", () => {
    expect(toolCommand("vimma_console", { tab: "9", requests: "all" })).toEqual({
      command: "agent-console",
      args: { tab: "9", requests: "all" },
    });
  });

  test("the result names every request, not only the failed ones", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", requests: "all" },
      { ...page, time: 5, errors: empty, requests: one, dropped: 0 },
    );
    expect(texts(r)[1]).toContain(
      "The recent script errors, console errors and warnings, and requests of tab 9",
    );
    expect(texts(r)[1]).toContain(
      "First the errors, then the requests, failed or not, each with its method, status, type " +
        "and address.",
    );
    const plain: any = toolResult(
      "vimma_console",
      { tab: "9" },
      { ...page, time: 5, errors: empty, requests: one, dropped: 0 },
    );
    expect(texts(plain)[1]).toContain("First the errors, then the failed requests.");
  });
});
