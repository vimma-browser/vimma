// Edges of the checks on a content process's grep replies (grep.ts parseGrepReply and
// parsePreviewReply) that the weekly mutation run (#1693) found unpinned: a reply, a match or a
// preview that is a function with the right properties is refused like any other non-object.
// Replies come by structured clone, which carries no function, so this pins the check itself.
// docs/specs/live-grep.md decision 14; the main suite is grep.test.ts.
import { describe, expect, test } from "vitest";
import { parseGrepReply, parsePreviewReply } from "../src/ui/grep.ts";

const fn = (props: object) => Object.assign(() => {}, props);
const match = { start: 0, end: 1, line: 1, ordinal: 0, context: "a", at: [0, 1] };

describe("a reply that is a function is refused", () => {
  test("parseGrepReply: the reply, or one of its matches", () => {
    expect(parseGrepReply(fn({ count: 0, matches: [] }))).toBeNull();
    expect(parseGrepReply({ count: 1, matches: [fn(match)] })).toBeNull();
    expect(parseGrepReply({ count: 1, matches: [match] })?.matches).toHaveLength(1);
  });

  test("parsePreviewReply", () => {
    const preview = { first: 1, line: 0, at: [0, 1], lines: ["a"] };
    expect(parsePreviewReply(fn(preview))).toBeNull();
    expect(parsePreviewReply(preview)).toEqual(preview);
  });
});
