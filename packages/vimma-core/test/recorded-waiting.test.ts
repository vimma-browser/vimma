// docs/specs/recorded-apis.md behaviour 14 and decision 67, docs/security/23-recorded-apis.md
// RA24: a stopped recording that was not kept waits in the profile for 7 days. Its file holds
// the seen list's shapes and the values the filter of behaviour 57 kept, read back only when it
// holds to the description's rules and to the caps of the values, and not once it is expired.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  MAX_WAITING_CHARS,
  WAIT_DAYS,
  WAIT_MS,
  forgetRecordingQuestion,
  readWaiting,
  waitingText,
} from "../src/api/recorded-waiting.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import type { RecordedDescription } from "../src/api/recorded-description.ts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 6, 12);

const FIXTURE = readFileSync(
  new URL("./fixtures/recorded/shop.recorded.json", import.meta.url),
  "utf8",
);

function description(): RecordedDescription {
  const read = readDescription(FIXTURE);
  if ("error" in read) throw new Error(read.error);
  return read.description;
}

const constants = {
  headers: [["X-Edition", "web"]] as [string, string][],
  defaults: [
    ["store", 42],
    ["lang", "fi"],
  ] as [string, string | number | boolean][],
  more: 2,
};

const waiting = (over: Record<string, unknown> = {}) => ({
  name: "shop",
  site: "shop.example",
  description: description(),
  constants,
  stoppedAt: NOW - DAY,
  reason: "command",
  ...over,
});

describe("a recording that waits (behaviour 14, decision 67)", () => {
  test("waits 7 days", () => {
    expect(WAIT_DAYS).toBe(7);
    expect(WAIT_MS).toBe(7 * DAY);
  });

  test("its text reads back as it was written", () => {
    const text = waitingText(waiting());
    const read = readWaiting(text, NOW);
    expect(read).toEqual({ waiting: waiting() });
    expect(readWaiting(text, NOW + 6 * DAY - 1)).toEqual({ waiting: waiting() });
  });

  test("the values beside the shapes, with their operations, read back too", () => {
    const scoped = {
      ...constants,
      scoped: [["branch", "north", ["get-api-products-p1"]]] as [string, string, string[]][],
      carried: [["branch", ["get-api-products-p1"]]] as [string, string[]][],
    };
    const text = waitingText(waiting({ constants: scoped }));
    expect(readWaiting(text, NOW)).toEqual({ waiting: waiting({ constants: scoped }) });
  });

  test("an expired one is not read", () => {
    const text = waitingText(waiting());
    expect(readWaiting(text, NOW - DAY + WAIT_MS + 1)).toEqual({ error: "expired" });
  });

  test("one stopped in the future is not read", () => {
    const text = waitingText(waiting({ stoppedAt: NOW + 2 * DAY }));
    expect(readWaiting(text, NOW)).toHaveProperty("error");
  });

  test("anything else that does not hold to the format is refused", () => {
    const bad = (text: string) => expect(readWaiting(text, NOW)).toHaveProperty("error");
    bad("");
    bad("not json");
    bad("[]");
    bad(JSON.stringify({ ...JSON.parse(waitingText(waiting())), format: 2 }));
    bad(waitingText(waiting({ name: "Shop!" })));
    bad(waitingText(waiting({ name: "../x" })));
    // The site is the description's: a file that says another is refused.
    bad(waitingText(waiting({ site: "other.example" })));
    bad(waitingText(waiting({ reason: "nonsense" })));
    bad(waitingText(waiting({ stoppedAt: "yesterday" })));
    bad(waitingText(waiting({ description: { ...description(), site: "localhost" } })));
    bad(waitingText(waiting({ constants: { headers: [], defaults: [] } })));
    bad(waitingText(waiting({ constants: { ...constants, headers: [["a", 1]] } })));
    bad(waitingText(waiting({ constants: { ...constants, defaults: [["a", {}]] } })));
    bad(waitingText(waiting({ constants: { ...constants, more: -1 } })));
    bad(waitingText(waiting({ constants: { ...constants, extra: 1 } })));
    bad(
      waitingText(
        waiting({
          constants: {
            ...constants,
            headers: Array.from({ length: 9 }, (_, i) => [`X-H${i}`, "v"]),
          },
        }),
      ),
    );
    bad(
      waitingText(
        waiting({
          constants: {
            ...constants,
            defaults: Array.from({ length: 17 }, (_, i) => [`d${i}`, 1]),
          },
        }),
      ),
    );
    bad(
      waitingText(
        waiting({ constants: { ...constants, headers: [["X-Long", "v".repeat(5000)]] } }),
      ),
    );
    bad(" ".repeat(MAX_WAITING_CHARS + 1));
  });

  test("a value the filter would never keep is refused, whatever the file says", () => {
    const bad = (c: Record<string, unknown>) =>
      expect(
        readWaiting(waitingText(waiting({ constants: { ...constants, ...c } })), NOW),
      ).toHaveProperty("error");
    bad({ headers: [["Cookie", "a=b"]] });
    bad({ headers: [["Authorization", "Bearer x"]] });
    bad({ headers: [["X-Auth-Token", "abc"]] });
    bad({ headers: [["Sec-Fetch-Mode", "cors"]] });
    bad({ headers: [["X-Bad\r\nName", "v"]] });
    bad({ headers: [["X-Edition", "web\r\nX-Other: 1"]] });
    bad({ headers: [["X-Edition", "v".repeat(257)]] });
    bad({ defaults: [["sessionId", "abc"]] });
    bad({ defaults: [["store", "a\u202eb"]] });
    bad({ defaults: [["sto\u0000re", 1]] });
  });

  test("a stray field is refused, so that nothing else is carried in the file", () => {
    const text = JSON.stringify({ ...JSON.parse(waitingText(waiting())), traffic: "x" });
    expect(readWaiting(text, NOW)).toHaveProperty("error");
  });
});

describe("forgetting one (behaviour 14, decision 67)", () => {
  test("the question names it, counts its operations and says it cannot come back", () => {
    expect(forgetRecordingQuestion("shop", 3)).toBe(
      "forget the recording shop (3 operations, not kept)? it cannot be brought back y/N",
    );
    expect(forgetRecordingQuestion("shop", 1)).toBe(
      "forget the recording shop (1 operation, not kept)? it cannot be brought back y/N",
    );
  });
});

describe("each refusal says which rule the file broke", () => {
  const why = (raw: unknown, now = NOW) => {
    const read = readWaiting(raw, now);
    return "error" in read ? read.error : "read";
  };
  const file = (over: Record<string, unknown>) => waitingText(waiting(over));
  const values = (c: Record<string, unknown>) => file({ constants: { ...constants, ...c } });
  const whole = (over: Record<string, unknown>) =>
    JSON.stringify({ ...JSON.parse(file({})), ...over });

  test("the file as a whole", () => {
    expect(why(5)).toBe("not text within its cap");
    expect(why(" ".repeat(MAX_WAITING_CHARS))).toBe("not JSON");
    expect(why(" ".repeat(MAX_WAITING_CHARS + 1))).toBe("not text within its cap");
    for (const raw of ["null", "5", "[]"]) expect(why(raw)).toBe("not an object");
    expect(why(whole({ traffic: "x" }))).toBe("traffic is not expected");
    const missing = JSON.parse(file({}));
    delete missing.reason;
    expect(why(JSON.stringify(missing))).toBe("reason is missing");
    expect(why(whole({ format: 2 }))).toBe("format is not 1");
    expect(why(file({ name: "Shop!" }))).toBe("not a service's name");
    // A name that is not text, though its text would be a service's.
    expect(why(file({ name: true }))).toBe("not a service's name");
    expect(why(file({ reason: "nonsense" }))).toBe("not a stop's reason");
    expect(why(file({ site: "other.example" }))).toBe("the site is not the description's");
    expect(why(file({ description: { ...description(), site: "localhost" } }))).toBe(
      'site "localhost" is not a host name with a dot',
    );
  });

  test("its stop: a whole time, not ahead of the clock's slack, at most 7 days back", () => {
    for (const stoppedAt of ["yesterday", NOW - DAY + 0.5, -1]) {
      expect(why(file({ stoppedAt }), 0)).toBe("stoppedAt is not a time");
    }
    expect(why(file({ stoppedAt: 0 }), 0)).toBe("read");
    expect(why(file({ stoppedAt: NOW + DAY + 1 }))).toBe("stoppedAt is in the future");
    expect(why(file({ stoppedAt: NOW + DAY }))).toBe("read");
    expect(why(file({ stoppedAt: NOW - WAIT_MS }))).toBe("read");
  });

  test("its values: each within its cap, of its type and its length", () => {
    const tooLong = "a list is too long or not a list";
    expect(why(values({ headers: Array.from({ length: 8 }, (_, i) => [`X-H${i}`, "v"]) }))).toBe(
      "read",
    );
    expect(why(values({ headers: [["X-Edition", "web", "x"]] }))).toBe(
      "an entry is not of its length",
    );
    expect(why(values({ headers: ["ab"] }))).toBe("an entry is not of its length");
    expect(why(values({ headers: "ab" }))).toBe(tooLong);
    expect(why(values({ headers: [["Cookie", "a=b"]] }))).toBe("not a header a recording keeps");
    expect(why(values({ defaults: [["sessionId", "abc"]] }))).toBe("a name the filter refuses");
    expect(why(values({ headers: [["X-Edition", "v".repeat(256)]] }))).toBe("read");
    expect(why(values({ headers: [["X-Edition", "v".repeat(257)]] }))).toBe(
      "a header's value is too long",
    );
    for (const value of [1, ["web"], ""]) {
      expect(why(values({ headers: [["X-Edition", value]] }))).toBe(
        "a value is not text within its cap",
      );
    }
    expect(why(values({ defaults: [["store", {}]] }))).toBe(
      "a value is not a string, a number or a boolean",
    );
    expect(why(values({ defaults: [["store", true]] }))).toBe("read");
    expect(why(values({ defaults: [["store", "v".repeat(4096)]] }))).toBe("read");
    expect(why(values({ defaults: [["store", "v".repeat(4097)]] }))).toBe(
      "a value is not text within its cap",
    );
    expect(why(values({ more: 0 }))).toBe("read");
    expect(why(values({ more: 1.5 }))).toBe("more is not a count");
  });

  test("a control character is one below a space, DEL or a C1 control; the rest is text", () => {
    for (const c of ["\u001f", "\u007f", "\u0080", "\u009f"]) {
      expect(why(values({ defaults: [["store", `a${c}b`]] })), JSON.stringify(c)).toBe(
        "a value is not text within its cap",
      );
    }
    for (const c of [" ", "~", " "]) {
      expect(why(values({ defaults: [["store", `a${c}b`]] })), JSON.stringify(c)).toBe("read");
    }
  });
});
