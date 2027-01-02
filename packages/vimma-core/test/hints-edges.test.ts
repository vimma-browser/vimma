// Edges of the hint replies a content process sends (hints.ts) that the weekly mutation run
// (#1693) found unpinned: parseOffscreen's answer for null and undefined, the alike count's
// inclusive bounds, and a reply that carries no key it was not sent. Every hint action also
// names an action of the keymap, which newTabRefusal reads its key from.
// docs/security/13-page-modes.md (K1) and docs/security/12-agents-mcp.md; the main suite is
// hints.test.ts.
import { describe, expect, test } from "vitest";
import { ACTIONS } from "../src/keys/actions.ts";
import {
  HINT_ACTIONS,
  HINT_REPLY_MAX_TARGETS,
  parseHintReply,
  parseOffscreen,
} from "../src/page/hints.ts";

describe("parseOffscreen", () => {
  test("gives null, without throwing, for null, undefined and other non-objects", () => {
    for (const value of [null, undefined, 3, "x", true]) {
      expect(parseOffscreen(value), String(value)).toBeNull();
    }
    expect(parseOffscreen({ above: 1, below: 2 })).toStrictEqual({ above: 1, below: 2 });
  });
});

describe("parseHintReply: an agent's element collection", () => {
  const base = { targets: [], frames: [], ms: 0, forms: [] };
  const opts = { elements: true };

  test("the alike count's bounds, 1 and the reply's cap, are kept", () => {
    expect(parseHintReply({ ...base, alike: 1 }, opts)?.alike).toBe(1);
    expect(parseHintReply({ ...base, alike: HINT_REPLY_MAX_TARGETS }, opts)?.alike).toBe(
      HINT_REPLY_MAX_TARGETS,
    );
  });

  test("a reply without an off-screen or alike count has no such key", () => {
    const reply = parseHintReply(base, opts);
    expect(reply).toStrictEqual({ targets: [], frames: [], ms: 0, forms: [] });
    expect(Object.keys(reply ?? {})).toEqual(["targets", "frames", "ms", "forms"]);
  });

  test("a reply with both carries them", () => {
    const reply = parseHintReply({ ...base, alike: 2, offscreen: { above: 0, below: 3 } }, opts);
    expect(reply).toStrictEqual({
      targets: [],
      frames: [],
      ms: 0,
      forms: [],
      offscreen: { above: 0, below: 3 },
      alike: 2,
    });
  });
});

test("every hint action is a keymap action, so newTabRefusal can name its key", () => {
  for (const action of HINT_ACTIONS) {
    expect(
      ACTIONS.some((a) => a.id === action),
      action,
    ).toBe(true);
  }
});
