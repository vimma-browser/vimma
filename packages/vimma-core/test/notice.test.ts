// Issue #1686, docs/specs/m2-tab-keys.md (Since changed): how long a notice stays, the window's
// last notices that `:messages` lists, and `[ui] notice_ms`.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  NOTICE_BASE_MS,
  NOTICE_HISTORY,
  messageItems,
  noticeDuration,
  rememberNotice,
} from "../src/ui/notice.ts";
import { parseConfig } from "../src/config/config.ts";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";
import { ACTIONS } from "../src/keys/actions.ts";
import { parseCommandLine } from "../src/keys/cmdline.ts";

const text = (n: number) => "x".repeat(n);

describe("noticeDuration", () => {
  test("1.5 s plus 50 ms a character", () => {
    expect(noticeDuration(text(40))).toBe(3500);
    expect(noticeDuration(text(100))).toBe(6500);
  });

  test("at least 3 s and at most 10 s", () => {
    expect(noticeDuration("")).toBe(3000);
    expect(noticeDuration("tab 3")).toBe(3000);
    expect(noticeDuration(text(30))).toBe(3000);
    expect(noticeDuration(text(170))).toBe(10000);
    expect(noticeDuration(text(2000))).toBe(10000);
  });

  test("counts characters, not UTF-16 units", () => {
    expect(noticeDuration("🙂".repeat(40))).toBe(noticeDuration(text(40)));
  });

  test("an error stays at least 6 s", () => {
    expect(noticeDuration("blocked", { error: true })).toBe(6000);
    expect(noticeDuration(text(100), { error: true })).toBe(6500);
    expect(noticeDuration(text(500), { error: true })).toBe(10000);
  });

  test("an explicit ms is kept when it is longer, never when shorter", () => {
    expect(noticeDuration("update ready", { ms: 6000 })).toBe(6000);
    expect(noticeDuration(text(100), { ms: 1000 })).toBe(6500);
    expect(noticeDuration("x", { ms: 20000 })).toBe(20000);
  });

  test("[ui] notice_ms scales every time from the 1.5 s default", () => {
    expect(noticeDuration(text(40), { base: 3000 })).toBe(7000);
    expect(noticeDuration("x", { base: 3000 })).toBe(6000);
    expect(noticeDuration(text(500), { base: 3000 })).toBe(20000);
    expect(noticeDuration("x", { base: 750 })).toBe(1500);
    expect(noticeDuration("x", { base: 750, error: true })).toBe(3000);
  });

  test("longer text never stays shorter, and an error never shorter than a notice", async () => {
    await fc.assert(
      fc.property(
        fc.nat(400),
        fc.nat(400),
        fc.integer({ min: NOTICE_BASE_MS.min, max: NOTICE_BASE_MS.max }),
        (a, b, base) => {
          const [short, long] = a <= b ? [a, b] : [b, a];
          expect(noticeDuration(text(short), { base })).toBeLessThanOrEqual(
            noticeDuration(text(long), { base }),
          );
          expect(noticeDuration(text(a), { base, error: true })).toBeGreaterThanOrEqual(
            noticeDuration(text(a), { base }),
          );
        },
      ),
    );
  });
});

describe("rememberNotice", () => {
  test("keeps the last 50, oldest first", () => {
    let list: ReturnType<typeof rememberNotice> = [];
    for (let i = 0; i < 60; i++)
      list = rememberNotice(list, { text: `n${i}`, error: false, at: i });
    expect(NOTICE_HISTORY).toBe(50);
    expect(list).toHaveLength(50);
    expect(list[0]?.text).toBe("n10");
    expect(list[49]?.text).toBe("n59");
  });

  test("the same notice again moves the last entry's time instead of adding one", () => {
    let list = rememberNotice([], { text: "no next tab", error: true, at: 1 });
    list = rememberNotice(list, { text: "no next tab", error: true, at: 2 });
    expect(list).toEqual([{ text: "no next tab", error: true, at: 2 }]);
    list = rememberNotice(list, { text: "tab 2", error: false, at: 3 });
    list = rememberNotice(list, { text: "no next tab", error: true, at: 4 });
    expect(list.map((e) => e.text)).toEqual(["no next tab", "tab 2", "no next tab"]);
  });

  test("the same words as an error and as a plain notice are two entries", () => {
    let list = rememberNotice([], { text: "tab 2", error: false, at: 1 });
    list = rememberNotice(list, { text: "tab 2", error: true, at: 2 });
    expect(list).toEqual([
      { text: "tab 2", error: false, at: 1 },
      { text: "tab 2", error: true, at: 2 },
    ]);
  });

  test("does not change the list it is given", () => {
    const list = Object.freeze([{ text: "a", error: false, at: 1 }]);
    expect(rememberNotice(list, { text: "b", error: false, at: 2 })).toHaveLength(2);
    expect(list).toHaveLength(1);
  });
});

describe("messageItems", () => {
  test("newest first, with the local time and error marked", () => {
    const at = (h: number, m: number, s: number) => new Date(2026, 10, 29, h, m, s).getTime();
    const items = messageItems([
      { text: "yanked https://example.com/", error: false, at: at(9, 5, 7) },
      { text: "blocked: javascript:void(0)", error: true, at: at(17, 30, 0) },
    ]);
    expect(items).toEqual([
      {
        kind: "log",
        logId: "1",
        display: "blocked: javascript:void(0)",
        time: "17:30:00",
        outcome: "error",
        active: false,
      },
      {
        kind: "log",
        logId: "0",
        display: "yanked https://example.com/",
        time: "09:05:07",
        outcome: "",
        active: false,
      },
    ]);
  });
});

describe("[ui] notice_ms", () => {
  const cfg = (...lines: string[]) => parseConfig(["# config.toml", ...lines].join("\n") + "\n");

  test("defaults to 1500, in defaults.toml", () => {
    expect(NOTICE_BASE_MS.default).toBe(1500);
    expect(cfg().config?.ui.noticeMs).toBe(1500);
    expect(DEFAULT_CONFIG.ui).toMatchObject({ notice_ms: 1500 });
    expect(formatDefaultsToml()).toMatch(
      /^\[ui\]\n(#.*\n|\w+ = .*\n)*notice_ms = 1500(?: +#.*)?$/m,
    );
  });

  test(`takes ${NOTICE_BASE_MS.min} to ${NOTICE_BASE_MS.max} ms`, () => {
    expect(cfg("[ui]", "notice_ms = 3000").config?.ui.noticeMs).toBe(3000);
    expect(cfg("[ui]", `notice_ms = ${NOTICE_BASE_MS.min}`).errors).toEqual([]);
    expect(cfg("[ui]", `notice_ms = ${NOTICE_BASE_MS.max}`).errors).toEqual([]);
    for (const v of [NOTICE_BASE_MS.min - 1, NOTICE_BASE_MS.max + 1]) {
      expect(cfg("[ui]", `notice_ms = ${v}`).errors).toEqual([
        {
          line: 3,
          path: "ui.notice_ms",
          message: `must be an integer between ${NOTICE_BASE_MS.min} and ${NOTICE_BASE_MS.max} (milliseconds)`,
        },
      ]);
    }
    expect(cfg("[ui]", 'notice_ms = "1500"').errors).toEqual([
      { line: 3, path: "ui.notice_ms", message: "expected an integer, got a string" },
    ]);
  });
});

describe(":messages", () => {
  test("runs notice.messages, an action with no default key", () => {
    expect(ACTIONS.some((a) => a.id === "notice.messages")).toBe(true);
    const result = parseCommandLine("messages");
    expect(result).toMatchObject({ kind: "run", action: { id: "notice.messages" } });
    expect(parseCommandLine("mes")).toMatchObject({
      kind: "run",
      action: { id: "notice.messages" },
    });
  });
});
