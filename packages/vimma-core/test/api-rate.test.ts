// The rates of the API tools, the back-off a service asks for and the loop breaker
// (docs/specs/agent-apis.md behaviours 47 to 49, decisions 39 to 41): each kind of call has its
// own count, each counted for a connection and for a service; a service's 429, Retry-After and
// spent rate headers pause it for every connection, at most 5 minutes; a connection that repeats
// a read or keeps failing is paused on that service for a minute.
import { describe, expect, test } from "vitest";
import {
  API_PAUSE_MAX_MS,
  ApiRates,
  backOffOf,
  pauseNotice,
  pausedText,
} from "../src/api/api-rate.mjs";
import { API_RATE } from "../src/agent/agent.mjs";

const GH = { name: "github", origin: "https://api.github.com" };
const PET = { name: "petstore", origin: "https://petstore.example" };
/** `[mcp] api_per_minute`'s default (behaviour 47). */
const PER_MINUTE = API_RATE.max;

/** Takes `n` calls of `kind` at `at`, `at + step`, …, and returns how many were allowed. */
function takeMany(
  r: ApiRates,
  kind: "find" | "read" | "proposed-read" | "write",
  n: number,
  {
    conn = 1,
    service = GH as typeof GH | null,
    at = 0,
    step = 0,
    perMinute = PER_MINUTE as number,
  } = {},
) {
  let ok = 0;
  for (let i = 0; i < n; i++) {
    if ("slot" in r.take(kind, conn, service, at + i * step, perMinute)) ok++;
  }
  return ok;
}

describe("the rates (behaviour 47, decision 39)", () => {
  test("finds, reads and writes each have their own count", () => {
    const r = new ApiRates();
    expect(takeMany(r, "find", 121, { step: 100 })).toBe(120);
    // Finds used up, reads and writes are not.
    expect(takeMany(r, "write", 31, { at: 20_000, step: 10 })).toBe(30);
    expect("slot" in r.take("read", 1, GH, 20_500, PER_MINUTE)).toBe(true);
    expect("slot" in r.take("proposed-read", 1, PET, 20_500, PER_MINUTE)).toBe(true);
    const over = r.take("write", 1, GH, 21_000, PER_MINUTE);
    expect(over).toEqual({
      message: "too many vimma_api_call writes from this agent in the last minute (at most 30)",
      retryAfter: 59_000,
    });
    // A find names no service, and is counted for the connection alone.
    const finds = new ApiRates();
    expect(takeMany(finds, "find", 120, { service: null })).toBe(120);
    expect("slot" in finds.take("find", 2, GH, 0, PER_MINUTE)).toBe(true);
  });

  test("a read is limited to api_per_minute a minute and 30 in any 10 seconds", () => {
    expect(PER_MINUTE).toBe(120);
    const r = new ApiRates();
    expect(takeMany(r, "read", 31, { step: 100 })).toBe(30);
    const burst = r.take("read", 1, GH, 3_100, PER_MINUTE);
    expect(burst).toEqual({
      message: "too many vimma_api_call reads from this agent in the last 10 seconds (at most 30)",
      retryAfter: 6_900,
    });
    // One read every 400 ms stays under the burst and meets the minute's 120.
    const paced = new ApiRates();
    expect(takeMany(paced, "read", 121, { step: 400 })).toBe(120);
    expect(paced.take("read", 1, GH, 48_400, PER_MINUTE)).toMatchObject({
      message:
        "too many vimma_api_call reads from this agent in the last minute " +
        "(at most 120, [mcp] api_per_minute)",
      retryAfter: 11_600,
    });
    // api_per_minute sets the minute's count, read at every call.
    const set = new ApiRates();
    expect(takeMany(set, "read", 3, { perMinute: 2 })).toBe(2);
  });

  test("a read of a service an agent proposed is limited to 60, or less with api_per_minute", () => {
    const r = new ApiRates();
    expect(takeMany(r, "proposed-read", 61, { service: PET, step: 500 })).toBe(60);
    expect(r.take("proposed-read", 1, PET, 30_500, PER_MINUTE)).toMatchObject({
      message:
        "too many vimma_api_call reads of a service an agent proposed from this agent in the " +
        "last minute (at most 60)",
    });
    const low = new ApiRates();
    expect(takeMany(low, "proposed-read", 11, { service: PET, step: 500, perMinute: 10 })).toBe(10);
    expect(low.take("proposed-read", 1, PET, 6_000, 10)).toMatchObject({
      message: expect.stringContaining("(at most 10, [mcp] api_per_minute)"),
    });
    // A write no longer counts towards api_per_minute.
    const w = new ApiRates();
    expect(takeMany(w, "write", 2, { perMinute: 1 })).toBe(2);
  });

  test("each limit holds for one connection and for one service across connections", () => {
    const r = new ApiRates();
    // Connection 1 spends its writes on github; its writes to petstore are refused too.
    expect(takeMany(r, "write", 30, { conn: 1, service: GH })).toBe(30);
    expect(takeMany(r, "write", 1, { conn: 1, service: PET })).toBe(0);
    // Github's writes are spent for every connection, petstore's are not.
    expect(r.take("write", 2, GH, 1, PER_MINUTE)).toEqual({
      message:
        "too many vimma_api_call writes of github from every agent in the last minute (at most 30)",
      retryAfter: 59_999,
    });
    expect(takeMany(r, "write", 1, { conn: 2, service: PET })).toBe(1);
    // A service of the same name at another origin is another service.
    expect(
      takeMany(r, "write", 1, {
        conn: 3,
        service: { name: "github", origin: "https://x.example" },
      }),
    ).toBe(1);
    // A refused call is not counted, and a released slot leaves the count.
    const s = new ApiRates();
    const slot = s.take("read", 1, GH, 0, 1);
    expect("slot" in slot).toBe(true);
    expect("slot" in s.take("read", 2, GH, 1, 1)).toBe(false);
    if ("slot" in slot) s.release(slot.slot);
    expect("slot" in s.take("read", 2, GH, 2, 1)).toBe(true);
    // A closed connection's counts go with it; the service's stay.
    s.forget(2);
    expect("slot" in s.take("read", 3, GH, 3, 1)).toBe(false);
  });
});

describe("the service's back-off (behaviour 48, decision 40)", () => {
  const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);

  test("a 429, a 403 or 503 with Retry-After, and a spent rate header pause the service", () => {
    expect(backOffOf({ status: 429, headers: {} }, NOW)).toEqual({ ms: 60_000, cause: "429" });
    expect(backOffOf({ status: 429, headers: { "retry-after": "17" } }, NOW)).toEqual({
      ms: 17_000,
      cause: "429",
    });
    expect(
      backOffOf({ status: 503, headers: { "retry-after": "Tue, 01 Dec 2026 12:02:00 GMT" } }, NOW),
    ).toEqual({ ms: 120_000, cause: "503" });
    expect(backOffOf({ status: 403, headers: { "retry-after": "30" } }, NOW)).toEqual({
      ms: 30_000,
      cause: "403",
    });
    // A 403 or 503 without Retry-After, and a success, pause nothing.
    expect(backOffOf({ status: 403, headers: {} }, NOW)).toBeNull();
    expect(backOffOf({ status: 503, headers: {} }, NOW)).toBeNull();
    expect(backOffOf({ status: 200, headers: { "retry-after": "30" } }, NOW)).toBeNull();
    // Rate headers with nothing left, in each form: GitHub's reset is a time, others' a count.
    expect(
      backOffOf(
        {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(NOW / 1000 + 90),
          },
        },
        NOW,
      ),
    ).toEqual({ ms: 90_000, cause: "rate headers" });
    expect(
      backOffOf(
        { status: 200, headers: { "ratelimit-remaining": "0", "ratelimit-reset": "40" } },
        NOW,
      ),
    ).toEqual({ ms: 40_000, cause: "rate headers" });
    expect(
      backOffOf({ status: 200, headers: { ratelimit: "limit=100, remaining=0, reset=25" } }, NOW),
    ).toEqual({ ms: 25_000, cause: "rate headers" });
    expect(backOffOf({ status: 200, headers: { ratelimit: '"default";r=0;t=12' } }, NOW)).toEqual({
      ms: 12_000,
      cause: "rate headers",
    });
    // Requests left, or no time named, pause nothing; a 429 takes the rate headers' reset.
    expect(
      backOffOf(
        { status: 200, headers: { "x-ratelimit-remaining": "4", "x-ratelimit-reset": "40" } },
        NOW,
      ),
    ).toBeNull();
    expect(backOffOf({ status: 200, headers: { "x-ratelimit-remaining": "0" } }, NOW)).toBeNull();
    expect(
      backOffOf(
        { status: 429, headers: { "ratelimit-remaining": "0", "ratelimit-reset": "9" } },
        NOW,
      ),
    ).toEqual({ ms: 9_000, cause: "429" });

    const r = new ApiRates();
    expect(r.pause(GH, { ms: 60_000, cause: "429" }, NOW)).toBe(true);
    // Every connection is refused, with the wait, and petstore is not paused.
    for (const conn of [1, 2]) {
      expect(r.paused(conn, GH, NOW + 15_000)).toEqual({
        message:
          "github asked Vimma to wait (429): calls to it are refused for 45 s more. " +
          "Do other work meanwhile, or use the service's pages",
        retryAfter: 45_000,
      });
    }
    expect(r.paused(1, PET, NOW + 15_000)).toBeNull();
    expect(r.paused(1, GH, NOW + 60_000)).toBeNull();
    // A pause in force is lengthened by a later one, which is not a new pause.
    const p = new ApiRates();
    p.pause(GH, { ms: 10_000, cause: "429" }, NOW);
    expect(p.pause(GH, { ms: 30_000, cause: "rate headers" }, NOW)).toBe(false);
    expect(p.pause(GH, { ms: 5_000, cause: "429" }, NOW)).toBe(false);
    expect(p.servicePause(GH, NOW)).toEqual({ until: NOW + 30_000, cause: "rate headers" });
    expect(p.servicePause(GH, NOW + 30_000)).toBeNull();
    // What the notice and the list say.
    const until = new Date(2026, 11, 1, 14, 5).getTime();
    expect(pauseNotice("github", { until, cause: "429" })).toBe("github paused until 14:05 (429)");
    expect(pausedText({ until, cause: "rate headers" })).toBe("paused until 14:05 (rate headers)");
  });

  test("a pause is never longer than 5 minutes, and a malformed wait is read as absent", () => {
    expect(API_PAUSE_MAX_MS).toBe(300_000);
    expect(backOffOf({ status: 429, headers: { "retry-after": "86400" } }, NOW)).toEqual({
      ms: 300_000,
      cause: "429",
    });
    expect(
      backOffOf(
        {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "9999999999" },
        },
        NOW,
      ),
    ).toEqual({ ms: 300_000, cause: "rate headers" });
    for (const wait of ["soon", "-5", "1.5", "17 ", "Tuesday", "Tue, 01 Dec 2026 12:02:00", ""]) {
      // A 429 falls back to a minute; a 403 or 503 has no wait and is not paused.
      expect(backOffOf({ status: 429, headers: { "retry-after": wait } }, NOW)).toEqual({
        ms: 60_000,
        cause: "429",
      });
      expect(backOffOf({ status: 503, headers: { "retry-after": wait } }, NOW)).toBeNull();
    }
    for (const reset of ["soon", "-5", "", "1e3"]) {
      expect(
        backOffOf(
          { status: 200, headers: { "ratelimit-remaining": "0", "ratelimit-reset": reset } },
          NOW,
        ),
      ).toBeNull();
    }
    // A time already past, or a wait of 0, pauses nothing.
    expect(
      backOffOf({ status: 503, headers: { "retry-after": "Tue, 01 Dec 2026 11:00:00 GMT" } }, NOW),
    ).toBeNull();
    expect(backOffOf({ status: 429, headers: { "retry-after": "0" } }, NOW)).toBeNull();
    // A pause recorded longer than the cap is held to it.
    const r = new ApiRates();
    r.pause(GH, { ms: 3_600_000, cause: "429" }, NOW);
    expect(r.servicePause(GH, NOW)).toEqual({ until: NOW + 300_000, cause: "429" });
  });
});

describe("the loop breaker (behaviour 49, decision 41)", () => {
  test("the fourth identical read in a minute and a call after five failures are refused", () => {
    const r = new ApiRates();
    const read = "GET https://api.github.com/repos/o/r/issues";
    for (const at of [0, 20_000, 40_000])
      expect("release" in r.sameRead(1, GH, read, at)).toBe(true);
    // Another read, and the same read from another connection, are not refused.
    expect("release" in r.sameRead(1, GH, `${read}?page=2`, 41_000)).toBe(true);
    expect("release" in r.sameRead(2, GH, read, 41_000)).toBe(true);
    expect(r.sameRead(1, GH, read, 50_000)).toEqual({
      message:
        "the same read of github was sent three times in the last minute: this agent's calls " +
        "to github are refused for 60 s. Change the request, wait, or use the service's pages",
      retryAfter: 60_000,
      loop: true,
    });
    // The connection's calls to github are paused for a minute; petstore and connection 2 are not.
    expect(r.paused(1, GH, 80_000)).toEqual({
      message:
        "this agent's calls to github are refused for 30 s more (the same read four times). " +
        "Change the request, wait, or use the service's pages",
      retryAfter: 30_000,
      loop: true,
    });
    expect(r.paused(1, PET, 80_000)).toBeNull();
    expect(r.paused(2, GH, 80_000)).toBeNull();
    expect(r.connectionPause(1, GH, 80_000)).toEqual({
      until: 110_000,
      rule: "the same read four times",
    });
    expect(r.paused(1, GH, 110_000)).toBeNull();
    // Three identical reads a minute stay allowed: polling every 20 seconds works.
    const poll = new ApiRates();
    for (let at = 0; at <= 300_000; at += 20_000) {
      expect("release" in poll.sameRead(1, GH, read, at)).toBe(true);
    }
    // A read that was not sent is released and does not count.
    const rel = new ApiRates();
    for (const at of [0, 1, 2]) {
      const s = rel.sameRead(1, GH, read, at);
      if ("release" in s && at === 2) s.release();
    }
    expect("release" in rel.sameRead(1, GH, read, 3)).toBe(true);

    // Five failed replies in a row: the next call is refused and starts the pause.
    const f = new ApiRates();
    for (let i = 0; i < 5; i++) f.replied(1, GH, i % 2 ? 404 : 500);
    expect(f.replied(2, GH, 500)).toBeUndefined();
    expect(f.paused(2, GH, 1_000)).toBeNull();
    expect(f.paused(1, GH, 1_000)).toEqual({
      message:
        "the last five calls of this agent to github failed (400 or above): its calls to github " +
        "are refused for 60 s. Change the request, wait, or use the service's pages",
      retryAfter: 60_000,
      loop: true,
    });
    expect(f.connectionPause(1, GH, 2_000)).toEqual({
      until: 61_000,
      rule: "five failures in a row",
    });
    // After the pause the run starts again from none.
    expect(f.paused(1, GH, 61_000)).toBeNull();
    f.replied(1, GH, 500);
    expect(f.paused(1, GH, 62_000)).toBeNull();
    // A closed connection's records go with it.
    f.forget(1);
    expect(f.connectionPause(1, GH, 62_000)).toBeNull();
  });

  test("a read is recorded by a digest, not its text, and old records go on any call", () => {
    const r = new ApiRates();
    const big = `POST https://api.github.com/search\n${"x".repeat(1_000_000)}`;
    for (const at of [0, 1, 2]) expect("release" in r.sameRead(1, GH, big, at)).toBe(true);
    // A body that differs only at its end is another read.
    expect("release" in r.sameRead(1, GH, `${big}y`, 3)).toBe(true);
    expect("release" in r.sameRead(1, GH, big, 4)).toBe(false);
    const kept = [...r.reads.values()].flat();
    expect(kept.every((e) => e.read.length < 64)).toBe(true);
    // A call to another service drops this connection's records that left the minute.
    r.sameRead(1, PET, "GET https://petstore.example/pets\n", 120_000);
    expect(r.reads.get(`1\n${GH.name} ${GH.origin}`)).toBeUndefined();
  });

  // Behaviours 60 and 66: the service's view lists each connection the loop breaker paused, by
  // the agent's name, with the time it ends and the rule; a closed connection's goes with it.
  test("the service's loop pauses name each agent, the time they end and the rule", () => {
    const r = new ApiRates();
    r.name(1, "claude-code");
    r.name(2, "codex");
    const read = "GET https://api.github.com/repos/o/r/issues";
    for (const at of [0, 1, 2]) r.sameRead(1, GH, read, at);
    r.sameRead(1, GH, read, 3);
    for (let i = 0; i < 5; i++) r.replied(2, GH, 500);
    r.paused(2, GH, 10);
    // Connection 3 never said its name; petstore has no pause.
    for (const at of [0, 1, 2, 3]) r.sameRead(3, GH, read, at);
    expect(r.connectionPauses(GH, 20)).toEqual([
      { agent: "claude-code", until: 60_003, rule: "the same read four times" },
      { agent: "codex", until: 60_010, rule: "five failures in a row" },
      { agent: "", until: 60_003, rule: "the same read four times" },
    ]);
    expect(r.connectionPauses(PET, 20)).toEqual([]);
    // A pause that ended is not listed, and a closed connection's name and pause go.
    expect(r.connectionPauses(GH, 60_005).map((p) => p.agent)).toEqual(["codex"]);
    r.forget(2);
    expect(r.connectionPauses(GH, 20).map((p) => p.agent)).toEqual(["claude-code", ""]);
    expect(r.names.has(2)).toBe(false);
  });

  test("a reply below 400 ends a run of failures", () => {
    const r = new ApiRates();
    for (let i = 0; i < 4; i++) r.replied(1, GH, 422);
    r.replied(1, GH, 304);
    for (let i = 0; i < 4; i++) r.replied(1, GH, 429);
    expect(r.paused(1, GH, 0)).toBeNull();
    // Failures are counted for each service.
    r.replied(1, PET, 500);
    expect(r.paused(1, GH, 0)).toBeNull();
    r.replied(1, GH, 401);
    expect(r.paused(1, GH, 0)).not.toBeNull();
  });
});

// Behaviour 60: the service's view shows its last call, by any agent: its time, the agent, the
// method and the status, for the service at its base's origin.
describe("the last call of a service", () => {
  test("is the latest call sent, by any connection, kept by name and origin", () => {
    const r = new ApiRates();
    expect(r.lastCall(GH)).toBeNull();
    r.name(1, "claude-code");
    r.name(2, "codex");
    r.called(1, GH, { at: 1_000, method: "GET", status: "200" });
    r.called(2, GH, { at: 2_000, method: "POST", status: "timeout" });
    expect(r.lastCall(GH)).toEqual({
      at: 2_000,
      agent: "codex",
      method: "POST",
      status: "timeout",
    });
    expect(r.lastCall(PET)).toBeNull();
    expect(r.lastCall({ ...GH, origin: "https://api.github.example" })).toBeNull();
    // The service's record outlives the connection that made it, as its pause does.
    r.forget(2);
    expect(r.lastCall(GH)?.agent).toBe("codex");
    r.clear();
    expect(r.lastCall(GH)).toBeNull();
  });
});
