// The daily caps of a recorded service and the age warning of its description
// (docs/specs/recorded-apis.md behaviours 31, 33 and 35): reads and writes are counted for each
// service over the 24 hours before a call, across connections and across restarts (only times are
// kept); a call over a cap is busy until the time it frees; 0 writes a day refuses every write.
import { describe, expect, test } from "vitest";
import { DAY_MS, RecordedCounts, ageWarning } from "../src/api/recorded-caps.ts";
import { clockTime } from "../src/api/api-rate.ts";

const HOUR = 3_600_000;
/** 2026-12-03 12:00 UTC: a day far from 1970, so that `now - DAY_MS` is never negative. */
const NOON = Date.UTC(2026, 11, 3, 12);

/** Adds `n` calls of `kind` to `service`, one every `step` ms from `at`. */
function addMany(
  c: RecordedCounts,
  service: string,
  kind: "read" | "write",
  n: number,
  at: number,
  step = 0,
) {
  for (let i = 0; i < n; i++) c.add(service, kind, at + i * step);
}

describe("the daily caps (behaviour 33)", () => {
  test("DAY_MS is 24 hours", () => {
    expect(DAY_MS).toBe(24 * HOUR);
  });

  test("calls under the cap fit; the call that would pass it is busy until the oldest frees", () => {
    const c = new RecordedCounts();
    addMany(c, "shop", "read", 999, NOON, 1_000);
    const last = NOON + 999_000;
    expect(c.over("shop", "read", last, 1000)).toBeNull();
    c.add("shop", "read", last);
    const over = c.over("shop", "read", last + 1, 1000);
    // The first call, at NOON, leaves the 24 hours at NOON + DAY_MS.
    const retryAfter = NOON + DAY_MS - (last + 1);
    expect(over).toEqual({
      message:
        "shop made 1000 recorded reads in the last 24 hours (at most 1000, " +
        `[mcp] recorded_reads_per_day): the next frees at ${clockTime(NOON + DAY_MS)}. ` +
        "Use the site's pages meanwhile",
      retryAfter,
    });
    // Once it has left, one more fits.
    expect(c.over("shop", "read", NOON + DAY_MS - 1, 1000)).not.toBeNull();
    expect(c.over("shop", "read", NOON + DAY_MS, 1000)).toBeNull();
  });

  test("a call exactly 24 hours old no longer counts", () => {
    const c = new RecordedCounts();
    c.add("shop", "write", NOON);
    expect(c.over("shop", "write", NOON + DAY_MS - 1, 1)).not.toBeNull();
    expect(c.over("shop", "write", NOON + DAY_MS, 1)).toBeNull();
  });

  test("reads and writes have their own counts, and each service its own", () => {
    const c = new RecordedCounts();
    addMany(c, "shop", "write", 200, NOON);
    expect(c.over("shop", "write", NOON, 200)).toMatchObject({
      message: expect.stringContaining(
        "shop made 200 recorded writes in the last 24 hours (at most 200, " +
          "[mcp] recorded_writes_per_day)",
      ),
      retryAfter: DAY_MS,
    });
    expect(c.over("shop", "read", NOON, 1000)).toBeNull();
    expect(c.over("bank", "write", NOON, 200)).toBeNull();
  });

  // Behaviour 33, RA10: the host counts a call when it passes the cap, before it is sent, so
  // that calls made at the same time cannot all fit; a call that then sends nothing is taken
  // back.
  test("a call counted before it is sent and taken back when nothing went", () => {
    const c = new RecordedCounts();
    c.add("shop", "read", NOON);
    expect(c.over("shop", "read", NOON, 1)).not.toBeNull();
    c.remove("shop", "read", NOON);
    expect(c.over("shop", "read", NOON, 1)).toBeNull();
    // Only one call of that time is taken back, and nothing of another kind or service.
    addMany(c, "shop", "read", 2, NOON);
    c.add("shop", "write", NOON);
    c.remove("shop", "read", NOON);
    c.remove("bank", "read", NOON);
    c.remove("shop", "read", NOON + 1);
    expect(JSON.parse(c.text(NOON))).toEqual({ shop: { reads: [NOON], writes: [NOON] } });
  });

  test("one count for a service, whichever connection made the calls", () => {
    // The host keeps one RecordedCounts for every connection (behaviour 33: "across
    // connections"), so calls of two agents add to the same count.
    const c = new RecordedCounts();
    addMany(c, "shop", "read", 3, NOON); // one agent
    addMany(c, "shop", "read", 2, NOON + HOUR); // another
    expect(c.over("shop", "read", NOON + 2 * HOUR, 5)).not.toBeNull();
    expect(c.over("shop", "read", NOON + 2 * HOUR, 6)).toBeNull();
  });

  test("a batch of n is refused whole when n more would pass the cap", () => {
    const c = new RecordedCounts();
    addMany(c, "shop", "write", 8, NOON, HOUR);
    const now = NOON + 8 * HOUR;
    expect(c.over("shop", "write", now, 10, 2)).toBeNull();
    // 3 more need the first call gone: room for 3 comes when the first leaves (8 + 3 - 10 = 1).
    expect(c.over("shop", "write", now, 10, 3)?.retryAfter).toBe(NOON + DAY_MS - now);
    // 5 more need the first three gone, the third left at NOON + 2 h.
    expect(c.over("shop", "write", now, 10, 5)?.retryAfter).toBe(NOON + 2 * HOUR + DAY_MS - now);
    c.add("shop", "write", now, 2);
    expect(c.over("shop", "write", now, 10, 1)?.retryAfter).toBe(NOON + DAY_MS - now);
  });

  test("a batch larger than the cap never fits: busy for a whole day, and says to send fewer", () => {
    const c = new RecordedCounts();
    const over = c.over("shop", "write", NOON, 5, 6);
    expect(over?.retryAfter).toBe(DAY_MS);
    expect(over?.message).toBe(
      "6 recorded writes of shop are more than its cap allows in 24 hours (at most 5, " +
        "[mcp] recorded_writes_per_day): send fewer, or use the site's pages",
    );
  });

  test("recorded_writes_per_day = 0 refuses every write, with no time it frees", () => {
    const c = new RecordedCounts();
    const over = c.over("shop", "write", NOON, 0);
    expect(over).toEqual({
      message:
        "shop may make no recorded writes ([mcp] recorded_writes_per_day = 0): use the site's pages",
      retryAfter: DAY_MS,
    });
    // Reads are not touched by the writes' 0.
    expect(c.over("shop", "read", NOON, 1)).toBeNull();
  });

  test("a count already above a lowered cap refuses the next call (behaviour 35)", () => {
    const c = new RecordedCounts();
    addMany(c, "shop", "read", 50, NOON, 60_000);
    const now = NOON + HOUR;
    expect(c.over("shop", "read", now, 1000)).toBeNull();
    // The cap lowered to 10: room for one more comes once 41 of the 50 have left.
    expect(c.over("shop", "read", now, 10)?.retryAfter).toBe(NOON + 40 * 60_000 + DAY_MS - now);
  });

  test("a clock set back leaves calls stamped in the future; they count, for at most a day", () => {
    const c = new RecordedCounts();
    c.add("shop", "write", NOON + 2 * DAY_MS);
    const over = c.over("shop", "write", NOON, 1);
    expect(over?.retryAfter).toBe(DAY_MS);
    // It frees at the time the refusal named, not a day after the stamp.
    expect(c.over("shop", "write", NOON + DAY_MS - 1, 1)?.retryAfter).toBe(1);
    expect(c.over("shop", "write", NOON + DAY_MS, 1)).toBeNull();
  });

  test("a call added after a clock set back stamps the future calls at the time added", () => {
    const c = new RecordedCounts();
    c.add("shop", "write", NOON + 2 * DAY_MS);
    c.add("shop", "write", NOON);
    expect(JSON.parse(c.text(NOON)).shop.writes).toEqual([NOON, NOON]);
    expect(c.over("shop", "write", NOON + DAY_MS, 1)).toBeNull();
  });

  test("one call counted is named in the singular", () => {
    const c = new RecordedCounts();
    c.add("shop", "write", NOON);
    expect(c.over("shop", "write", NOON, 1)?.message).toBe(
      "shop made 1 recorded write in the last 24 hours (at most 1, " +
        `[mcp] recorded_writes_per_day): the next frees at ${clockTime(NOON + DAY_MS)}. ` +
        "Use the site's pages meanwhile",
    );
  });

  test("n below one is read as one", () => {
    const c = new RecordedCounts();
    addMany(c, "shop", "read", 5, NOON, HOUR);
    const now = NOON + 5 * HOUR;
    // A count above a lowered cap of 3: room for one comes when the third leaves.
    expect(c.over("shop", "read", now, 3, 0)).toEqual(c.over("shop", "read", now, 3, 1));
    expect(c.over("shop", "read", now, 3, 0)?.retryAfter).toBe(NOON + 2 * HOUR + DAY_MS - now);
    c.add("shop", "read", now, 0);
    expect(JSON.parse(c.text(now)).shop.reads).toHaveLength(5);
  });

  test("retryAfter is at least 1 ms", () => {
    const c = new RecordedCounts();
    c.add("shop", "read", NOON);
    expect(c.over("shop", "read", NOON + DAY_MS - 1, 1)?.retryAfter).toBe(1);
  });

  test("forget drops a service's counts and no other's", () => {
    const c = new RecordedCounts();
    c.add("shop", "read", NOON);
    c.add("bank", "read", NOON);
    c.forget("shop");
    c.forget("never-seen");
    expect(c.over("shop", "read", NOON, 1)).toBeNull();
    expect(c.over("bank", "read", NOON, 1)).not.toBeNull();
  });

  test("names that are Object.prototype's own keys are services like any other", () => {
    const c = new RecordedCounts();
    expect(c.over("__proto__", "read", NOON, 1)).toBeNull();
    expect(c.over("constructor", "read", NOON, 1)).toBeNull();
    c.add("__proto__", "read", NOON);
    expect(c.over("__proto__", "read", NOON, 1)).not.toBeNull();
    expect(
      RecordedCounts.read(c.text(NOON), NOON).over("__proto__", "read", NOON, 1),
    ).not.toBeNull();
  });
});

describe("the counts across restarts (behaviour 33: only times are kept)", () => {
  test("text keeps times only, pruned to 24 hours, services in name order, and reads back", () => {
    const c = new RecordedCounts();
    c.add("shop", "read", NOON - DAY_MS); // gone by NOON
    c.add("shop", "read", NOON - HOUR);
    c.add("shop", "write", NOON, 2);
    c.add("bank", "read", NOON - 2 * DAY_MS); // bank keeps nothing
    c.add("alpha", "write", NOON - 1);
    const text = c.text(NOON);
    expect(text).toBe(
      JSON.stringify({
        alpha: { reads: [], writes: [NOON - 1] },
        shop: { reads: [NOON - HOUR], writes: [NOON, NOON] },
      }),
    );
    const back = RecordedCounts.read(text, NOON);
    expect(back.text(NOON)).toBe(text);
    expect(back.over("shop", "write", NOON, 2)).not.toBeNull();
    expect(back.over("shop", "write", NOON, 3)).toBeNull();
  });

  test("an empty count writes an empty object", () => {
    expect(new RecordedCounts().text(NOON)).toBe("{}");
  });

  test("the constructor reads a kind it is not given as none", () => {
    const c = new RecordedCounts({ shop: { reads: [NOON] } as never });
    expect(c.text(NOON)).toBe(JSON.stringify({ shop: { reads: [NOON], writes: [] } }));
  });

  test("the constructor takes the file's object, sorts its times and keeps its own copy", () => {
    const reads = [NOON, NOON - HOUR];
    const c = new RecordedCounts({ shop: { reads, writes: [] } });
    reads.push(NOON - 1);
    expect(JSON.parse(c.text(NOON)).shop.reads).toEqual([NOON - HOUR, NOON]);
  });

  test("read is tolerant: anything unreadable is an empty count", () => {
    for (const text of [
      "",
      "not json",
      "null",
      "[]",
      "42",
      '"shop"',
      JSON.stringify({ shop: null }),
      JSON.stringify({ shop: [] }),
      JSON.stringify({ shop: { reads: "many", writes: {} } }),
    ]) {
      expect(RecordedCounts.read(text, NOON).text(NOON)).toBe("{}");
    }
  });

  test("read drops times that are not finite numbers or are older than 24 hours", () => {
    const text = JSON.stringify({
      shop: {
        reads: [NOON - HOUR, "x", null, "BIG", NOON - DAY_MS, -1, NOON - 5],
        writes: [NOON - 2],
      },
      bank: { reads: [NOON - 3] },
    }).replace('"BIG"', "1e400"); // JSON.parse reads 1e400 as Infinity
    const c = RecordedCounts.read(text, NOON);
    expect(JSON.parse(c.text(NOON))).toEqual({
      bank: { reads: [NOON - 3], writes: [] },
      shop: { reads: [NOON - HOUR, NOON - 5], writes: [NOON - 2] },
    });
  });

  test("read stamps a time in the future at the time read, so that it frees within a day", () => {
    const c = RecordedCounts.read(JSON.stringify({ shop: { writes: [NOON + 5 * DAY_MS] } }), NOON);
    expect(JSON.parse(c.text(NOON)).shop.writes).toEqual([NOON]);
    expect(c.over("shop", "write", NOON + DAY_MS, 1)).toBeNull();
  });

  test("read keeps at most 5,000 times of a kind, the latest, which deny any cap", () => {
    // 5,000 is the highest bound of the two daily keys (behaviour 34); a profile file holding
    // more was written by something else, and is not let grow without end.
    const reads = Array.from({ length: 6000 }, (_, i) => NOON - 6000 + i);
    const c = RecordedCounts.read(JSON.stringify({ shop: { reads } }), NOON);
    const kept = JSON.parse(c.text(NOON)).shop.reads;
    expect(kept).toHaveLength(5000);
    expect(kept[0]).toBe(NOON - 5000);
  });

  test("read keeps the latest 5,000 times of a file that holds them out of order", () => {
    const reads = Array.from({ length: 6000 }, (_, i) => NOON - 1 - i);
    const c = RecordedCounts.read(JSON.stringify({ shop: { reads } }), NOON);
    const kept = JSON.parse(c.text(NOON)).shop.reads;
    expect(kept).toHaveLength(5000);
    expect([kept[0], kept.at(-1)]).toEqual([NOON - 5000, NOON - 1]);
  });
});

describe("the age warning (behaviour 31)", () => {
  test("under 30 days, and at 30, no warning", () => {
    expect(ageWarning("shop", "2026-12-03", "2026-12-03")).toBeNull();
    expect(ageWarning("shop", "2026-11-04", "2026-12-03")).toBeNull(); // 29 days
    expect(ageWarning("shop", "2026-11-03", "2026-12-03")).toBeNull(); // 30 days
  });

  test("older than 30 days: the age and the remedy", () => {
    expect(ageWarning("shop", "2026-11-02", "2026-12-03")).toBe(
      "recorded 31 days ago; record it again with :api record shop",
    );
    expect(ageWarning("shop", "2026-10-30", "2026-12-03")).toBe(
      "recorded 34 days ago; record it again with :api record shop",
    );
    // Across a year's end and a leap day.
    expect(ageWarning("groceries", "2027-12-31", "2028-03-01")).toBe(
      "recorded 61 days ago; record it again with :api record groceries",
    );
  });

  test("a day in the future, or one that is not a day, gives no warning", () => {
    expect(ageWarning("shop", "2027-12-03", "2026-12-03")).toBeNull();
    for (const bad of ["", "2026-13-01", "2026-02-30", "26-12-03", "2026-12-03T00:00", "x"]) {
      expect(ageWarning("shop", bad, "2026-12-03")).toBeNull();
      expect(ageWarning("shop", "2026-01-01", bad)).toBeNull();
    }
  });
});
