// Edges of the payment and form checks that the weekly mutation run (#1693) found unpinned: a pay
// phrase with `ß` written in capitals or joined to a word, one pay phrase among other texts, a
// submission that says it holds a secret or a file, and the frames a click's fields are gathered
// from (their counts past the cap, an unread own document, a file held in any frame).
// docs/specs/mcp-checkpoints.md C6 and Behaviour 4, docs/specs/agent-one-question.md behaviour 6;
// the main suite is agent-checkpoint.test.ts.
import { describe, expect, test } from "vitest";
import {
  hasPayPhrase,
  isStatedTotal,
  mayPay,
  parseSentFields,
  withOtherFrames,
} from "../src/agent/agent-checkpoint.ts";
import type { SentFields } from "../src/agent/agent-checkpoint.ts";

test("a pay phrase with ß matches when the page writes it in capitals, as SS", () => {
  expect(hasPayPhrase("KAUF ABSCHLIESSEN")).toBe(true);
  expect(hasPayPhrase("Kauf abschließen")).toBe(true);
});

test("a pay or total word followed by ß is part of another word, as before ss", () => {
  expect(hasPayPhrase("Payß")).toBe(false);
  expect(isStatedTotal("Totalß 5 €")).toBe(false);
  expect(isStatedTotal("Total 5 €")).toBe(true);
});

test("a step may pay when any one of its texts holds a pay phrase", () => {
  expect(mayPay({ cards: false, texts: ["Pay now", "Back to cart"] })).toBe(true);
  expect(mayPay({ cards: false, texts: ["Back to cart", "Help"] })).toBe(false);
});

describe("what a submission says it holds", () => {
  const base = { fields: [], hidden: 0, more: 0 };

  test("a secret or a file is kept, anything else refuses the reply", () => {
    expect(parseSentFields({ ...base, holds: "secret" })).toEqual({ ...base, holds: "secret" });
    expect(parseSentFields({ ...base, holds: "file" })).toEqual({ ...base, holds: "file" });
    expect(parseSentFields({ ...base, holds: "other" })).toBeNull();
  });
});

describe("a click's fields gathered from the tab's frames", () => {
  const own = (extra: Partial<SentFields> = {}): SentFields => ({
    fields: [{ name: "q", value: "x" }],
    hidden: 1,
    more: 3,
    ...extra,
  });

  test("the fields past the cap in another frame add to the count", () => {
    const other: SentFields = { fields: [], hidden: 0, more: 2 };
    expect(withOtherFrames(own(), [other])?.more).toBe(5);
  });

  test("an own document read only in part stays unread with every frame answering", () => {
    expect(withOtherFrames(own({ unread: true }), [])).toEqual({ ...own(), unread: true });
    expect(withOtherFrames(own(), [])).toEqual(own());
  });

  test("a file held in the own document or in a frame is held by the whole click", () => {
    expect(withOtherFrames(own({ holds: "file" }), [])?.holds).toBe("file");
    const other: SentFields = { fields: [], hidden: 0, more: 0, holds: "file" };
    expect(withOtherFrames(own(), [other])?.holds).toBe("file");
    const secret: SentFields = { ...other, holds: "secret" };
    expect(withOtherFrames(own({ holds: "file" }), [secret])?.holds).toBe("secret");
  });
});
