// The indexes held in memory and the failure records of the agent APIs (docs/specs/agent-apis.md
// behaviour 65, P12 in docs/security/09-privacy-defaults.md): an index is held while it is used
// and dropped ten minutes after its last use, a failed download of a stale description is not
// tried again for five minutes, and a service's failed fetch is kept, since the first in a row,
// until one succeeds.
import { describe, expect, test } from "vitest";
import { IDLE_MS } from "../src/api/api-services.ts";
import { IndexMemory, RETRY_MS } from "../src/api/index-memory.ts";

const T0 = Date.UTC(2026, 11, 15, 9);
type Entry = { index: string };
const A: Entry = { index: "a" };
const B: Entry = { index: "b" };

describe("the indexes held", () => {
  test("an index never remembered is not held", () => {
    const m = new IndexMemory<Entry>();
    expect(m.held("k", T0, true)).toBeNull();
    expect(m.held("k", T0, false)).toBeNull();
  });

  test("a remembered index is held under its key alone, any key", () => {
    const m = new IndexMemory<Entry>();
    m.remember("k", A, T0);
    m.remember("__proto__", B, T0);
    expect(m.held("k", T0, true)).toBe(A);
    expect(m.held("k", T0, false)).toBe(A);
    expect(m.held("__proto__", T0, false)).toBe(B);
    expect(m.held("other", T0, false)).toBeNull();
  });

  test("remembering a key again replaces its index and its last use", () => {
    const m = new IndexMemory<Entry>();
    m.remember("k", A, T0);
    m.remember("k", B, T0 + 5);
    expect(m.held("k", T0 + 5, false)).toBe(B);
    expect(m.sweep(T0 + IDLE_MS)).toEqual({ forgotten: [], again: true });
    expect(m.sweep(T0 + 5 + IDLE_MS)).toEqual({ forgotten: ["k"], again: false });
  });

  test("the sweep drops an index at exactly IDLE_MS after its last use, not a moment before", () => {
    expect(IDLE_MS).toBe(10 * 60 * 1000);
    const m = new IndexMemory<Entry>();
    m.remember("k", A, T0);
    expect(m.sweep(T0 + IDLE_MS - 1)).toEqual({ forgotten: [], again: true });
    expect(m.held("k", T0, false)).toBe(A);
    expect(m.sweep(T0 + IDLE_MS)).toEqual({ forgotten: ["k"], again: false });
    expect(m.held("k", T0, false)).toBeNull();
  });

  test("the sweep drops only the idle indexes and runs again while one is held", () => {
    const m = new IndexMemory<Entry>();
    m.remember("old", A, T0);
    m.remember("new", B, T0 + 1000);
    m.remember("older", A, T0 - 1);
    expect(m.sweep(T0 + IDLE_MS)).toEqual({ forgotten: ["old", "older"], again: true });
    expect(m.held("old", T0, false)).toBeNull();
    expect(m.held("older", T0, false)).toBeNull();
    expect(m.held("new", T0, false)).toBe(B);
  });

  test("a sweep with nothing held forgets nothing and does not run again", () => {
    expect(new IndexMemory<Entry>().sweep(T0)).toEqual({ forgotten: [], again: false });
  });

  test("a use that keeps it holds the index for another IDLE_MS; a look without keep does not", () => {
    const m = new IndexMemory<Entry>();
    m.remember("kept", A, T0);
    m.remember("looked", B, T0);
    expect(m.held("kept", T0 + 1000, true)).toBe(A);
    expect(m.held("looked", T0 + 1000, false)).toBe(B);
    expect(m.sweep(T0 + IDLE_MS)).toEqual({ forgotten: ["looked"], again: true });
    expect(m.sweep(T0 + 1000 + IDLE_MS - 1)).toEqual({ forgotten: [], again: true });
    expect(m.sweep(T0 + 1000 + IDLE_MS)).toEqual({ forgotten: ["kept"], again: false });
  });

  test("keepOnly drops the indexes of keys no longer kept, and says which", () => {
    const m = new IndexMemory<Entry>();
    m.remember("a", A, T0);
    m.remember("b", B, T0);
    m.remember("c", A, T0);
    expect(m.keepOnly((key) => key === "b")).toEqual(["a", "c"]);
    expect(m.held("a", T0, false)).toBeNull();
    expect(m.held("b", T0, false)).toBe(B);
    expect(m.held("c", T0, false)).toBeNull();
    expect(m.keepOnly(() => true)).toEqual([]);
    expect(m.held("b", T0, false)).toBe(B);
  });

  test("forget drops every index, as a new session starts, and keeps the failure records", () => {
    const m = new IndexMemory<Entry>();
    m.remember("a", A, T0);
    m.remember("b", B, T0);
    m.failed("a", "503", T0);
    m.fail("svc", "https://x/spec.json", "503", T0);
    m.forget();
    expect(m.held("a", T0, false)).toBeNull();
    expect(m.held("b", T0, false)).toBeNull();
    expect(m.sweep(T0)).toEqual({ forgotten: [], again: false });
    expect(m.recentFailure("a", T0)).toBe("503");
    expect(m.problem("svc", "https://x/spec.json")).toEqual({
      spec: "https://x/spec.json",
      message: "503",
      since: T0,
    });
  });
});

describe("a failed download is not tried again for RETRY_MS (P12)", () => {
  test("five minutes", () => {
    expect(RETRY_MS).toBe(5 * 60 * 1000);
  });

  test("no failure: nothing holds a download back", () => {
    expect(new IndexMemory<Entry>().recentFailure("k", T0)).toBeNull();
  });

  test("a failure holds the download back with its reason until exactly RETRY_MS after it", () => {
    const m = new IndexMemory<Entry>();
    m.failed("k", "the server answered 503", T0);
    expect(m.recentFailure("k", T0)).toBe("the server answered 503");
    expect(m.recentFailure("k", T0 + RETRY_MS - 1)).toBe("the server answered 503");
    expect(m.recentFailure("k", T0 + RETRY_MS)).toBeNull();
    expect(m.recentFailure("other", T0)).toBeNull();
  });

  test("a failure with an empty reason still holds the download back", () => {
    const m = new IndexMemory<Entry>();
    m.failed("k", "", T0);
    expect(m.recentFailure("k", T0)).toBe("");
    expect(m.recentFailure("k", T0 + RETRY_MS)).toBeNull();
  });

  test("a later failure replaces the time and the reason", () => {
    const m = new IndexMemory<Entry>();
    m.failed("k", "first", T0);
    m.failed("k", "second", T0 + RETRY_MS);
    expect(m.recentFailure("k", T0 + RETRY_MS + 1)).toBe("second");
    expect(m.recentFailure("k", T0 + 2 * RETRY_MS - 1)).toBe("second");
    expect(m.recentFailure("k", T0 + 2 * RETRY_MS)).toBeNull();
  });

  test("a success ends the failure of its key alone", () => {
    const m = new IndexMemory<Entry>();
    m.failed("k", "503", T0);
    m.failed("j", "timeout", T0);
    m.succeeded("k");
    expect(m.recentFailure("k", T0)).toBeNull();
    expect(m.recentFailure("j", T0)).toBe("timeout");
  });

  test("a failure and its success leave the indexes held alone", () => {
    const m = new IndexMemory<Entry>();
    m.remember("k", A, T0);
    m.failed("k", "503", T0);
    m.succeeded("k");
    expect(m.held("k", T0, false)).toBe(A);
  });
});

describe("a service's failed fetch (behaviour 65)", () => {
  const SPEC = "https://api.example.com/openapi.json";
  const OTHER = "https://api.example.com/v2/openapi.json";

  test("no failure: no problem", () => {
    expect(new IndexMemory<Entry>().problem("svc", SPEC)).toBeNull();
  });

  test("a failure is kept with its spec, its message and its time", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "the server answered 503", T0);
    expect(m.problem("svc", SPEC)).toEqual({
      spec: SPEC,
      message: "the server answered 503",
      since: T0,
    });
    expect(m.problem("other", SPEC)).toBeNull();
  });

  test("a failure of another spec than the service's now is none", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "503", T0);
    expect(m.problem("svc", OTHER)).toBeNull();
  });

  test("failures in a row keep the time of the first and the message of the last", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "503", T0);
    m.fail("svc", SPEC, "timeout", T0 + 1000);
    expect(m.problem("svc", SPEC)).toEqual({ spec: SPEC, message: "timeout", since: T0 });
  });

  test("a failure after the spec changed starts again from its own time", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "503", T0);
    m.fail("svc", OTHER, "404", T0 + 1000);
    expect(m.problem("svc", OTHER)).toEqual({ spec: OTHER, message: "404", since: T0 + 1000 });
    expect(m.problem("svc", SPEC)).toBeNull();
  });

  test("a success ends the service's failure, and the next starts a new run", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "503", T0);
    m.fail("svc2", SPEC, "503", T0);
    m.solved("svc");
    expect(m.problem("svc", SPEC)).toBeNull();
    expect(m.problem("svc2", SPEC)).not.toBeNull();
    m.fail("svc", SPEC, "timeout", T0 + 5);
    expect(m.problem("svc", SPEC)).toEqual({ spec: SPEC, message: "timeout", since: T0 + 5 });
  });

  test("a rename moves the failure to the new name", () => {
    const m = new IndexMemory<Entry>();
    m.fail("old", SPEC, "503", T0);
    m.renamed("old", "new");
    expect(m.problem("old", SPEC)).toBeNull();
    expect(m.problem("new", SPEC)).toEqual({ spec: SPEC, message: "503", since: T0 });
  });

  test("a rename replaces a failure the new name had", () => {
    const m = new IndexMemory<Entry>();
    m.fail("old", SPEC, "503", T0);
    m.fail("new", OTHER, "404", T0 + 1);
    m.renamed("old", "new");
    expect(m.problem("new", SPEC)).toEqual({ spec: SPEC, message: "503", since: T0 });
    expect(m.problem("new", OTHER)).toBeNull();
  });

  test("a rename of a service without a failure leaves the new name's as it was", () => {
    const m = new IndexMemory<Entry>();
    m.fail("new", OTHER, "404", T0);
    m.renamed("old", "new");
    expect(m.problem("old", OTHER)).toBeNull();
    expect(m.problem("new", OTHER)).toEqual({ spec: OTHER, message: "404", since: T0 });
  });

  test("a rename to the same name keeps the failure", () => {
    const m = new IndexMemory<Entry>();
    m.fail("svc", SPEC, "503", T0);
    m.renamed("svc", "svc");
    expect(m.problem("svc", SPEC)).toEqual({ spec: SPEC, message: "503", since: T0 });
  });
});

describe("clear", () => {
  test("drops the indexes, the failed downloads and the failed fetches", () => {
    const m = new IndexMemory<Entry>();
    const SPEC = "https://api.example.com/openapi.json";
    m.remember("k", A, T0);
    m.failed("k", "503", T0);
    m.fail("svc", SPEC, "503", T0);
    m.clear();
    expect(m.held("k", T0, false)).toBeNull();
    expect(m.sweep(T0)).toEqual({ forgotten: [], again: false });
    expect(m.recentFailure("k", T0)).toBeNull();
    expect(m.problem("svc", SPEC)).toBeNull();
    m.fail("svc", SPEC, "timeout", T0 + 9);
    expect(m.problem("svc", SPEC)).toEqual({ spec: SPEC, message: "timeout", since: T0 + 9 });
  });
});
