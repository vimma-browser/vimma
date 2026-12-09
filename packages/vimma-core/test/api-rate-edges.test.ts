// The edges of the API tools' rates, a service's back-off and the loop breaker
// (docs/specs/agent-apis.md behaviours 47 to 49 and 60, decisions 39 to 41 and 44): how each
// form of a wait a reply names is read, when a malformed one is read as absent, where a window
// ends, and what taking back a call or forgetting a connection leaves. api-rate.test.ts holds the
// behaviours themselves.
import { describe, expect, test } from "vitest";
import { ApiRates, backOffOf, batchWaitOf } from "../src/api/api-rate.ts";

const GH = { name: "github", origin: "https://api.github.com" };
const PET = { name: "petstore", origin: "https://petstore.example" };
const PER_MINUTE = 120;
const NOW = Date.UTC(2027, 0, 1);

/** The pause a reply asks for, in milliseconds, or null. */
const pauseOf = (status: number, headers: Record<string, string>, now = NOW) =>
  backOffOf({ status, headers }, now)?.ms ?? null;
/** The pause a reply with a spent count and `reset` asks for. */
const spentReset = (reset: string, now = NOW) =>
  pauseOf(200, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset }, now);

describe("the waits a reply names (behaviour 48, decision 40)", () => {
  test("Retry-After as a date is read only when it is the whole value", () => {
    expect(pauseOf(429, { "retry-after": "Fri, 01 Jan 2027 00:02:00 GMT" })).toBe(120_000);
    // Anything around the date makes it malformed: the 429's minute, not the date's time.
    expect(pauseOf(429, { "retry-after": "XFri, 01 Jan 2027 00:02:00 GMT" })).toBe(60_000);
    expect(pauseOf(429, { "retry-after": "Fri, 01 Jan 2027 00:02:00 GMT+0200" })).toBe(60_000);
  });

  test("a count of requests left is read when it is digits alone, spaces around them aside", () => {
    expect(pauseOf(200, { "x-ratelimit-remaining": " 0 ", "x-ratelimit-reset": "30" })).toBe(
      30_000,
    );
    for (const remaining of ["", "-0", "0.0", "00000000000"]) {
      expect(
        pauseOf(200, { "x-ratelimit-remaining": remaining, "x-ratelimit-reset": "30" }),
        JSON.stringify(remaining),
      ).toBeNull();
    }
  });

  test("the RateLimit field's count of requests left is read with all its digits", () => {
    expect(pauseOf(200, { ratelimit: "r=00, t=30" })).toBe(30_000);
    expect(pauseOf(200, { ratelimit: "r=10, t=30" })).toBeNull();
  });

  test("a reset in seconds is read with spaces around it, and 10^9 seconds is a time", () => {
    expect(spentReset(" 25 ")).toBe(25_000);
    const now = 1e12 - 30_000;
    expect(spentReset("1000000000", now)).toBe(30_000);
  });

  test("an ISO 8601 reset is read as a whole, with any zone offset, and rounded up", () => {
    expect(spentReset("2027-01-01T00:00:40Z")).toBe(40_000);
    expect(spentReset(" 2027-01-01T00:00:40Z ")).toBe(40_000);
    expect(spentReset("x2027-01-01T00:00:40Z")).toBeNull();
    expect(spentReset("2027-01-01T00:00:40Zx")).toBeNull();
    expect(spentReset("2027-01-01T23:59:40+23:59")).toBe(40_000);
    expect(spentReset("2027-01-01T00:00:39.5Z")).toBe(40_000);
    expect(spentReset("2027-01-01T00:00:40.000Z")).toBe(40_000);
  });

  test("OpenAI's durations are read with spaces around them, in hours, and in fractions of a ms", () => {
    const reset = (value: string) => pauseOf(429, { "x-ratelimit-reset-requests": value });
    expect(reset(" 20s ")).toBe(20_000);
    expect(reset("1.25ms")).toBe(1_000);
    // Ten hours and ten minutes are both past the 5-minute cap.
    expect(reset("10h")).toBe(300_000);
    expect(reset("10m")).toBe(300_000);
    // A malformed duration is absent: the 429's minute.
    expect(reset("x17ms")).toBe(60_000);
    expect(reset("17msx")).toBe(60_000);
  });

  test("RateLimit's parts are read in any order, each separated by a comma or a space", () => {
    for (const field of [
      "remaining=0, reset=25",
      "reset=25, remaining=0",
      "reset=25 remaining=0",
      "remaining=0 reset=25",
    ]) {
      expect(pauseOf(200, { ratelimit: field }), field).toBe(25_000);
    }
  });

  test("a 429 whose reset is 0 pauses for the minute", () => {
    expect(pauseOf(429, { "x-ratelimit-reset": "0" })).toBe(60_000);
  });

  test("a spent count whose reset is 0 or absent is not stood for by another count's reset", () => {
    const zero = {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "0",
      "ratelimit-reset": "30",
    };
    expect(pauseOf(429, zero)).toBe(60_000);
    expect(batchWaitOf({ status: 429, headers: zero }, NOW)).toBeNull();
    // Another count's longer reset still holds.
    const absent = { "x-ratelimit-remaining": "0", "ratelimit-reset": "120" };
    expect(pauseOf(429, absent)).toBe(120_000);
  });

  test("a batch waits out a 429's Retry-After even beside a spent count; a 403 needs one", () => {
    const spent = { "x-ratelimit-remaining": "0" };
    expect(batchWaitOf({ status: 429, headers: { ...spent, "retry-after": "30" } }, NOW)).toBe(
      30_000,
    );
    expect(batchWaitOf({ status: 403, headers: { "ratelimit-reset": "30" } }, NOW)).toBeNull();
  });
});

describe("the rates (behaviour 47, decision 39)", () => {
  test("a proposed service's reads name api_per_minute only when it sets the lower limit", () => {
    const r = new ApiRates();
    for (let i = 0; i < 60; i++) r.take("proposed-read", 1, PET, 0, 60);
    expect(r.take("proposed-read", 1, PET, 0, 60)).toMatchObject({
      message:
        "too many vimma_api_call reads of a service an agent proposed from this agent in the " +
        "last minute (at most 60)",
    });
  });

  test("finds that name no service are counted for each connection alone", () => {
    const r = new ApiRates();
    for (let i = 0; i < 120; i++) r.take("find", 1, null, 0, PER_MINUTE);
    expect("slot" in r.take("find", 1, null, 0, PER_MINUTE)).toBe(false);
    expect("slot" in r.take("find", 2, null, 0, PER_MINUTE)).toBe(true);
  });

  test("a call a minute old has left the window", () => {
    const r = new ApiRates();
    for (let i = 0; i < 30; i++) r.take("write", 1, GH, 0, PER_MINUTE);
    expect("slot" in r.take("write", 1, GH, 59_999, PER_MINUTE)).toBe(false);
    expect("slot" in r.take("write", 1, GH, 60_000, PER_MINUTE)).toBe(true);
  });

  test("a refused batch waits for the call whose leaving makes room, the earliest first", () => {
    const r = new ApiRates();
    r.take("write", 1, GH, 0, PER_MINUTE);
    expect(r.take("write", 1, GH, 10_000, PER_MINUTE, 30)).toMatchObject({ retryAfter: 50_000 });
    // A clock set back: the earliest stamp leaves first, whatever order the calls came in.
    const back = new ApiRates();
    for (let i = 0; i < 15; i++) back.take("write", 1, GH, 30_000, PER_MINUTE);
    for (let i = 0; i < 15; i++) back.take("write", 1, GH, 5_000, PER_MINUTE);
    expect(back.take("write", 1, GH, 20_000, PER_MINUTE)).toMatchObject({ retryAfter: 45_000 });
  });

  test("taking back a call frees its own place only", () => {
    const r = new ApiRates();
    const slots = Array.from({ length: 30 }, () => r.take("write", 1, GH, 0, PER_MINUTE));
    const first = slots[0];
    if (!first || !("slot" in first)) throw new Error("no slot");
    r.release(first.slot);
    expect("slot" in r.take("write", 1, GH, 1, PER_MINUTE)).toBe(true);
    expect("slot" in r.take("write", 1, GH, 1, PER_MINUTE)).toBe(false);
  });

  test("a call taken back after it left the window frees no other", () => {
    const r = new ApiRates();
    const old = r.take("write", 1, GH, 0, PER_MINUTE);
    if (!("slot" in old)) throw new Error("no slot");
    r.take("write", 1, GH, 70_000, PER_MINUTE);
    r.release(old.slot);
    let ok = 0;
    for (let i = 0; i < 30; i++) if ("slot" in r.take("write", 1, GH, 70_001, PER_MINUTE)) ok++;
    expect(ok).toBe(29);
  });

  test("a call taken back after its connection closed frees the service's place", () => {
    const r = new ApiRates();
    const taken = r.take("write", 1, GH, 0, PER_MINUTE);
    if (!("slot" in taken)) throw new Error("no slot");
    for (let i = 0; i < 29; i++) r.take("write", 1, GH, 0, PER_MINUTE);
    r.forget(1);
    expect(() => r.release(taken.slot)).not.toThrow();
    expect("slot" in r.take("write", 2, GH, 1, PER_MINUTE)).toBe(true);
    expect("slot" in r.take("write", 2, GH, 1, PER_MINUTE)).toBe(false);
  });

  test("a closed connection's counts go, and another connection's stay", () => {
    const r = new ApiRates();
    const OTHER = { name: "other", origin: "https://other.example" };
    for (let i = 0; i < 30; i++) r.take("write", 1, GH, 0, PER_MINUTE);
    for (let i = 0; i < 30; i++) r.take("write", 2, OTHER, 0, PER_MINUTE);
    r.forget(1);
    expect("slot" in r.take("write", 1, PET, 1, PER_MINUTE)).toBe(true);
    expect("slot" in r.take("write", 2, PET, 1, PER_MINUTE)).toBe(false);
  });
});

describe("pauses, the loop breaker and the last call (behaviours 48, 49 and 60)", () => {
  test("a second pause that ends at the same time keeps the first one's cause", () => {
    const r = new ApiRates();
    expect(r.pause(GH, { ms: 30_000, cause: "429" }, 0)).toBe(true);
    expect(r.pause(GH, { ms: 30_000, cause: "503" }, 0)).toBe(false);
    expect(r.servicePause(GH, 1)).toEqual({ until: 30_000, cause: "429" });
  });

  test("a pause that has ended is dropped, the service's and a connection's", () => {
    const r = new ApiRates();
    r.pause(GH, { ms: 30_000, cause: "429" }, 0);
    for (let i = 0; i < 5; i++) r.replied(1, GH, 500);
    expect(r.paused(1, GH, 30_000)).toMatchObject({ loop: true });
    expect([r.pauses.size, r.loops.size]).toEqual([0, 1]);
    expect(r.connectionPause(1, GH, 90_000)).toBeNull();
    expect(r.loops.size).toBe(0);
  });

  test("a connection's first read on a service is its only record there", () => {
    const r = new ApiRates();
    r.sameRead(1, GH, "GET /a", 0);
    expect([...r.reads.values()]).toEqual([[{ read: expect.any(String), at: 0 }]]);
  });

  test("a connection's loop pause is listed until the moment it ends", () => {
    const r = new ApiRates();
    for (let i = 0; i < 5; i++) r.replied(1, GH, 500);
    expect(r.paused(1, GH, 0)).toMatchObject({ loop: true });
    expect(r.connectionPauses(GH, 59_999)).toHaveLength(1);
    expect(r.connectionPauses(GH, 60_000)).toEqual([]);
  });

  test("a reply of 400 counts as a failure", () => {
    const r = new ApiRates();
    for (let i = 0; i < 5; i++) r.replied(1, GH, 400);
    expect(r.paused(1, GH, 0)).toMatchObject({ loop: true });
  });

  test("reads of the same length are different reads", () => {
    const r = new ApiRates();
    for (const path of ["/a", "/b", "/c", "/d"]) {
      expect("release" in r.sameRead(1, GH, `GET ${path}`, 0), path).toBe(true);
    }
  });

  test("a read taken back is not counted, also the first, and one taken back late frees no other", () => {
    const r = new ApiRates();
    const first = r.sameRead(1, GH, "GET /x", 0);
    if (!("release" in first)) throw new Error("refused");
    first.release();
    for (const at of [1, 2, 3]) expect("release" in r.sameRead(1, GH, "GET /x", at)).toBe(true);
    expect("release" in r.sameRead(1, GH, "GET /x", 4)).toBe(false);
    // A read that left the minute before it was taken back.
    const late = new ApiRates();
    const old = late.sameRead(1, GH, "GET /y", 0);
    if (!("release" in old)) throw new Error("refused");
    for (const at of [50_000, 55_000, 70_000]) late.sameRead(1, GH, "GET /y", at);
    old.release();
    expect("release" in late.sameRead(1, GH, "GET /y", 71_000)).toBe(false);
  });

  test("a read taken back after its connection closed does nothing", () => {
    const r = new ApiRates();
    const read = r.sameRead(1, GH, "GET /x", 0);
    if (!("release" in read)) throw new Error("refused");
    r.forget(1);
    expect(() => read.release()).not.toThrow();
  });

  test("the last call of a connection that named no agent names none, also after a clear", () => {
    const r = new ApiRates();
    r.called(1, GH, { at: 1_000, method: "GET", status: "200" });
    expect(r.lastCall(GH)).toMatchObject({ agent: "" });
    r.name(2, "claude-code");
    r.clear();
    r.called(2, GH, { at: 2_000, method: "GET", status: "200" });
    expect(r.lastCall(GH)).toMatchObject({ agent: "" });
  });
});
