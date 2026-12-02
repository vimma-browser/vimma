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
  batchWaitOf,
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

  // The header samples below are those of each service's documentation (Delivery 14's
  // measurement, in the spec's Research section).
  test("a reset with a fraction is read rounded up, and an ISO 8601 reset as its time", () => {
    // Discord's "Rate Limits" 429 sample: Retry-After: 65, X-RateLimit-Reset: 1470173023.123
    // (seconds since 1970), X-RateLimit-Reset-After: 64.57. Now is 64.57 s before that reset.
    const discordNow = 1_470_172_958_553;
    const discord = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1470173023.123" };
    expect(
      backOffOf({ status: 429, headers: { ...discord, "retry-after": "65" } }, discordNow),
    ).toEqual({ ms: 65_000, cause: "429" });
    // Without Retry-After, the reset is read, rounded up to the second: 1470173024.
    expect(backOffOf({ status: 429, headers: discord }, discordNow)).toEqual({
      ms: 65_447,
      cause: "429",
    });
    expect(backOffOf({ status: 200, headers: discord }, discordNow)).toEqual({
      ms: 65_447,
      cause: "rate headers",
    });
    // A count of seconds with a fraction, rounded up.
    expect(
      backOffOf(
        { status: 200, headers: { "ratelimit-remaining": "0", "ratelimit-reset": "64.57" } },
        NOW,
      ),
    ).toEqual({ ms: 65_000, cause: "rate headers" });

    // Jira Cloud's "Rate limiting" burst sample: Retry-After: 1, X-RateLimit-Reset:
    // 2026-01-01T01:01:01Z (only on a 429), RateLimit-Reason: jira-burst-based.
    const jiraNow = Date.UTC(2026, 0, 1, 1, 1, 0);
    const jira = {
      "x-ratelimit-reset": "2026-01-01T01:01:01Z",
      "ratelimit-reason": "jira-burst-based",
    };
    expect(backOffOf({ status: 429, headers: { ...jira, "retry-after": "1" } }, jiraNow)).toEqual({
      ms: 1_000,
      cause: "429",
    });
    expect(backOffOf({ status: 429, headers: jira }, jiraNow)).toEqual({ ms: 1_000, cause: "429" });
    // Its quota sample, read whole: the wait it names is held to 5 minutes.
    const quota = {
      "x-ratelimit-limit": "100000",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "2025-10-08T15:00:00Z",
      "ratelimit-reason": "jira-quota-global-based",
    };
    const quotaNow = Date.UTC(2025, 9, 8, 14, 59, 0);
    expect(backOffOf({ status: 429, headers: quota }, quotaNow)).toEqual({
      ms: 60_000,
      cause: "429",
    });
    expect(backOffOf({ status: 200, headers: quota }, quotaNow)).toEqual({
      ms: 60_000,
      cause: "rate headers",
    });
    expect(backOffOf({ status: 200, headers: quota }, Date.UTC(2025, 9, 8, 14, 0, 0))).toEqual({
      ms: 300_000,
      cause: "rate headers",
    });
    // An offset, and a fraction rounded up to the second.
    const at = (reset: string) =>
      backOffOf(
        { status: 200, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": reset } },
        NOW,
      );
    expect(at("2026-12-01T14:00:30+02:00")).toEqual({ ms: 30_000, cause: "rate headers" });
    expect(at("2026-12-01T09:30:30-02:30")).toEqual({ ms: 30_000, cause: "rate headers" });
    expect(at("2026-12-01T12:00:29.250Z")).toEqual({ ms: 30_000, cause: "rate headers" });
    // A time without a zone, an impossible date and an HTTP date are read as absent.
    for (const reset of [
      "2026-12-01T12:00:30",
      "2026-02-30T12:00:30Z",
      "2026-12-01T25:00:30Z",
      "2026-12-01 12:00:30Z",
      "2026-12-01T12:00:30z",
      "2026-12-01T12:00:30-24:00",
      "2026-12-01T11:00:30-00:60",
      "2026-12-01T12:00:30-99:99",
      "Tue, 01 Dec 2026 12:00:30 GMT",
      "1.5.2",
      ".5",
      "64.",
    ]) {
      expect(at(reset)).toBeNull();
    }
  });

  test("OpenAI's and Sentry's rate headers are read, and the longest reset named holds", () => {
    // OpenAI's "Rate limits" samples: remaining 59 requests that reset in 1s, 149984 tokens
    // that reset in 6m0s, and the project's 57000 tokens in 3s; none is spent.
    const openai = {
      "x-ratelimit-limit-requests": "60",
      "x-ratelimit-limit-tokens": "150000",
      "x-ratelimit-remaining-requests": "59",
      "x-ratelimit-remaining-tokens": "149984",
      "x-ratelimit-reset-requests": "1s",
      "x-ratelimit-reset-tokens": "6m0s",
      "x-ratelimit-limit-project-tokens": "60000",
      "x-ratelimit-remaining-project-tokens": "57000",
      "x-ratelimit-reset-project-tokens": "3s",
    };
    expect(backOffOf({ status: 200, headers: openai }, NOW)).toBeNull();
    // A spent count pauses for its own reset.
    expect(
      backOffOf(
        { status: 200, headers: { ...openai, "x-ratelimit-remaining-requests": "0" } },
        NOW,
      ),
    ).toEqual({ ms: 1_000, cause: "rate headers" });
    expect(
      backOffOf(
        { status: 200, headers: { ...openai, "x-ratelimit-remaining-project-tokens": "0" } },
        NOW,
      ),
    ).toEqual({ ms: 3_000, cause: "rate headers" });
    expect(
      backOffOf({ status: 200, headers: { ...openai, "x-ratelimit-remaining-tokens": "0" } }, NOW),
    ).toEqual({ ms: 300_000, cause: "rate headers" });
    // A 429 with Retry-After (OpenAI's sample: 56) waits that; without one, the longest reset
    // named, since Vimma cannot tell which count refused the request.
    expect(backOffOf({ status: 429, headers: { ...openai, "retry-after": "56" } }, NOW)).toEqual({
      ms: 56_000,
      cause: "429",
    });
    expect(
      backOffOf(
        {
          status: 429,
          headers: { ...openai, "x-ratelimit-reset-tokens": "2m59.56s" },
        },
        NOW,
      ),
    ).toEqual({ ms: 180_000, cause: "429" });
    // The forms of a duration, and what is not one.
    const spent = (reset: string) =>
      backOffOf(
        {
          status: 200,
          headers: { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": reset },
        },
        NOW,
      );
    expect(spent("17ms")).toEqual({ ms: 1_000, cause: "rate headers" });
    expect(spent("1h0m0s")).toEqual({ ms: 300_000, cause: "rate headers" });
    expect(spent("6m")).toEqual({ ms: 300_000, cause: "rate headers" });
    expect(spent("1.5s")).toEqual({ ms: 2_000, cause: "rate headers" });
    for (const reset of ["", "1", "1 s", "-1s", "1s2m", "s", "6m0", "1.s", "soon"]) {
      expect(spent(reset)).toBeNull();
    }
    // A duration is OpenAI's form only: X-RateLimit-Reset does not take one.
    expect(
      backOffOf(
        { status: 200, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "30s" } },
        NOW,
      ),
    ).toBeNull();

    // Sentry's "Rate Limits": X-Sentry-Rate-Limit-Remaining, and -Reset in seconds since 1970.
    expect(
      backOffOf(
        {
          status: 200,
          headers: {
            "x-sentry-rate-limit-limit": "40",
            "x-sentry-rate-limit-remaining": "0",
            "x-sentry-rate-limit-reset": String(NOW / 1000 + 20),
          },
        },
        NOW,
      ),
    ).toEqual({ ms: 20_000, cause: "rate headers" });
    expect(
      backOffOf(
        {
          status: 429,
          headers: { "x-sentry-rate-limit-remaining": "0", "x-sentry-rate-limit-reset": "15" },
        },
        NOW,
      ),
    ).toEqual({ ms: 15_000, cause: "429" });

    // Two families in one reply: a 429 and a spent count each take the longest reset.
    const both = {
      "ratelimit-remaining": "0",
      "ratelimit-reset": "9",
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "30",
    };
    expect(backOffOf({ status: 429, headers: both }, NOW)).toEqual({ ms: 30_000, cause: "429" });
    expect(backOffOf({ status: 200, headers: both }, NOW)).toEqual({
      ms: 30_000,
      cause: "rate headers",
    });
    // A count left in one family does not hide a spent one in another.
    expect(
      backOffOf({ status: 200, headers: { ...both, "ratelimit-remaining": "4" } }, NOW),
    ).toEqual({ ms: 30_000, cause: "rate headers" });
    // A batch waits out the longest reset of a 429 too, within its minute.
    expect(batchWaitOf({ status: 429, headers: both }, NOW)).toBe(30_000);
    // OpenAI's 429 whose tokens reset in 6m0s: longer than a batch waits, so the batch stops.
    expect(batchWaitOf({ status: 429, headers: openai }, NOW)).toBeNull();

    // A count's reset is read from its own family: a spent count beside another family's
    // reset names no wait.
    expect(
      backOffOf(
        { status: 200, headers: { "x-ratelimit-remaining": "0", "ratelimit-reset": "30" } },
        NOW,
      ),
    ).toBeNull();
    // On a 429, a spent count that names no reset of its own is not cut short by another
    // count's reset: the wait is at least the minute.
    const unnamed = {
      "x-ratelimit-remaining-requests": "0",
      "x-ratelimit-remaining-tokens": "100",
      "x-ratelimit-reset-tokens": "1s",
    };
    expect(backOffOf({ status: 429, headers: unnamed }, NOW)).toEqual({
      ms: 60_000,
      cause: "429",
    });
    expect(batchWaitOf({ status: 429, headers: unnamed }, NOW)).toBeNull();
    // A reset already past, or of 0, on a 429 is read as absent: the service refused all the
    // same, so the pause is the minute, and a batch stops rather than sending again at once.
    const pasts: Record<string, string>[] = [
      { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(NOW / 1000 - 10) },
      { "x-ratelimit-reset": "2026-12-01T11:59:00Z" },
      { "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "0s" },
    ];
    for (const past of pasts) {
      expect(backOffOf({ status: 429, headers: past }, NOW)).toEqual({ ms: 60_000, cause: "429" });
      expect(batchWaitOf({ status: 429, headers: past }, NOW)).toBeNull();
    }
  });

  test("a 529 is read as a 429, and a 403 without a wait or a spent count stays a failure", () => {
    // Notion's "Request limits": a 529 service_overload is retried "the same way as a 429",
    // respecting Retry-After.
    expect(backOffOf({ status: 529, headers: { "retry-after": "30" } }, NOW)).toEqual({
      ms: 30_000,
      cause: "529",
    });
    expect(backOffOf({ status: 529, headers: {} }, NOW)).toEqual({ ms: 60_000, cause: "529" });
    // A batch stops on it, as on any reply of 500 or above: whether the write was done is
    // behaviour 51's question, not the pause's.
    expect(batchWaitOf({ status: 529, headers: { "retry-after": "30" } }, NOW)).toBeNull();
    // Mailchimp's 403 without a body at high volume names no wait: it stays a failure, since
    // most 403s are permissions, which a pause would hide.
    expect(backOffOf({ status: 403, headers: {} }, NOW)).toBeNull();
    expect(
      backOffOf(
        { status: 403, headers: { "x-ratelimit-remaining": "3", "x-ratelimit-reset": "30" } },
        NOW,
      ),
    ).toBeNull();
    // Other 5xx statuses do not pause, even with Retry-After; only a 503 does.
    expect(backOffOf({ status: 500, headers: {} }, NOW)).toBeNull();
    expect(backOffOf({ status: 502, headers: { "retry-after": "30" } }, NOW)).toBeNull();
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
