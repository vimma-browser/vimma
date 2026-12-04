// The parent's check of a `VimmaFrameHints:Collect` reply from an extension's frame embedded in a
// page (docs/specs/keyboard-logins.md, behaviour 10 and decisions 9 and 17). A password manager's
// menu lists the user's account names, so the reply may carry rectangles and kinds only: anything
// more refuses the whole reply, and nothing of the input but numbers and a kind reaches the output.
import { describe, expect, test } from "vitest";
import {
  FRAME_HINT_KINDS,
  FRAME_HINTS_MAX_TARGETS,
  parseFrameHintsReply,
} from "../src/page/frame-hints.mjs";

const rect = (x = 10, y = 20, width = 120, height = 24) => ({ x, y, width, height });
const target = (id: number, kind = "click", r = rect()) => ({ id, rect: r, kind });
const reply = (targets: unknown[], ms = 3) => ({ targets, ms });

describe("parseFrameHintsReply", () => {
  test("a reply of rectangles and kinds is kept", () => {
    const raw = reply([target(0), target(1, "input", rect(10, 50, 200, 30))], 4.5);
    expect(parseFrameHintsReply(raw)).toEqual({
      targets: [
        { id: 0, rect: { x: 10, y: 20, width: 120, height: 24 }, kind: "click" },
        { id: 1, rect: { x: 10, y: 50, width: 200, height: 30 }, kind: "input" },
      ],
      ms: 4.5,
    });
  });

  test("a frame with nothing to label is an empty list, not a refusal", () => {
    expect(parseFrameHintsReply(reply([], 0))).toEqual({ targets: [], ms: 0 });
  });

  test("the kinds are click and input, and the list is frozen", () => {
    expect(FRAME_HINT_KINDS).toEqual(["click", "input"]);
    expect(Object.isFrozen(FRAME_HINT_KINDS)).toBe(true);
    expect(FRAME_HINTS_MAX_TARGETS).toBe(500);
  });

  test("a reply with a text, an address or a value is refused whole", () => {
    for (const key of ["text", "href", "value", "label", "title", "name"]) {
      const leaky = { ...target(1), [key]: "alice@example.com" };
      expect(parseFrameHintsReply(reply([target(0), leaky])), key).toBeNull();
    }
    // Not only strings: a key more is a refusal whatever it holds.
    for (const extra of [undefined, null, 0, true, {}, ["alice"]]) {
      expect(parseFrameHintsReply(reply([{ ...target(0), text: extra }]))).toBeNull();
    }
  });

  test("a key more beside targets and ms is refused whole", () => {
    for (const key of ["frames", "text", "accounts", "forms"]) {
      expect(parseFrameHintsReply({ ...reply([target(0)]), [key]: ["alice"] }), key).toBeNull();
    }
  });

  test("a key more inside a rect is refused whole", () => {
    const r = Object.assign(rect(), { text: "alice" });
    expect(parseFrameHintsReply(reply([target(0, "click", r)]))).toBeNull();
  });

  test("a symbol key or a getter at any level is refused, and the getter never runs", () => {
    let ran = false;
    const getter = {
      get id() {
        ran = true;
        return 0;
      },
      rect: rect(),
      kind: "click",
    };
    expect(parseFrameHintsReply(reply([getter]))).toBeNull();
    const topGetter = {
      get targets() {
        ran = true;
        return [];
      },
      ms: 1,
    };
    expect(parseFrameHintsReply(topGetter)).toBeNull();
    expect(ran).toBe(false);
    const sym = { ...target(0), [Symbol("text")]: "alice" };
    expect(parseFrameHintsReply(reply([sym]))).toBeNull();
    expect(parseFrameHintsReply({ ...reply([]), [Symbol("text")]: "alice" })).toBeNull();
  });

  test("a list with a hole or a key of its own is refused", () => {
    const holey: unknown[] = [target(0), target(1), target(2)];
    delete holey[1];
    expect(parseFrameHintsReply(reply(holey))).toBeNull();
    const extra = Object.assign([target(0)], { text: "alice" });
    expect(parseFrameHintsReply(reply(extra))).toBeNull();
  });

  test("an accessor index on a plain array is refused, and its getter never runs", () => {
    let ran = false;
    const list: unknown[] = [target(0)];
    Object.defineProperty(list, 0, {
      get() {
        ran = true;
        return target(0);
      },
    });
    expect(parseFrameHintsReply(reply(list))).toBeNull();
    expect(ran).toBe(false);
  });

  test("an own __proto__ key is refused, and an inherited key is neither refused nor copied", () => {
    const parsed: unknown = JSON.parse(
      '{"targets":[{"id":0,"rect":{"x":1,"y":2,"width":3,"height":4},"kind":"click",' +
        '"__proto__":{"text":"alice"}}],"ms":1}',
    );
    expect(parseFrameHintsReply(parsed)).toBeNull();
    const inherited = Object.assign(Object.create({ text: "alice" }), target(0));
    expect(parseFrameHintsReply(reply([inherited]))).toEqual({ targets: [target(0)], ms: 3 });
  });

  test("too many targets are refused whole", () => {
    const max = Array.from({ length: FRAME_HINTS_MAX_TARGETS }, (_, i) => target(i));
    expect(parseFrameHintsReply(reply(max))?.targets).toHaveLength(FRAME_HINTS_MAX_TARGETS);
    const over = [...max, target(FRAME_HINTS_MAX_TARGETS)];
    expect(parseFrameHintsReply(reply(over))).toBeNull();
  });

  test("a duplicate id is refused whole", () => {
    expect(parseFrameHintsReply(reply([target(3), target(3, "input")]))).toBeNull();
  });

  test("an id that is not an index is refused", () => {
    for (const id of [-1, 1.5, NaN, Infinity, 2 ** 53, "0", null, undefined]) {
      expect(parseFrameHintsReply(reply([{ id, rect: rect(), kind: "click" }])), String(id)).toBe(
        null,
      );
    }
  });

  test("a rect that is not finite is refused", () => {
    for (const bad of [NaN, Infinity, -Infinity, "10", null, undefined, 1e6, -1e6, 1e7]) {
      for (const key of ["x", "y", "width", "height"]) {
        const r = { ...rect(), [key]: bad };
        expect(parseFrameHintsReply(reply([target(0, "click", r)])), `${key}=${bad}`).toBe(null);
      }
    }
  });

  test("a rect with no area or a missing side is refused", () => {
    expect(parseFrameHintsReply(reply([target(0, "click", rect(0, 0, 0, 10))]))).toBeNull();
    expect(parseFrameHintsReply(reply([target(0, "click", rect(0, 0, 10, -1))]))).toBeNull();
    expect(parseFrameHintsReply(reply([target(0, "click", rect(0, 0, 10, 0))]))).toBeNull();
    expect(parseFrameHintsReply(reply([target(0, "click", rect(0, 0, -1, 10))]))).toBeNull();
    const missing = { id: 0, rect: { x: 0, y: 0, width: 5 }, kind: "click" };
    expect(parseFrameHintsReply(reply([missing]))).toBeNull();
    expect(parseFrameHintsReply(reply([{ id: 0, rect: [0, 0, 5, 5], kind: "click" }]))).toBe(null);
  });

  test("a negative position is kept: a menu can start above the frame's viewport", () => {
    expect(parseFrameHintsReply(reply([target(0, "click", rect(-5, -12, 50, 20))]))).toEqual({
      targets: [{ id: 0, rect: { x: -5, y: -12, width: 50, height: 20 }, kind: "click" }],
      ms: 3,
    });
  });

  test("a kind other than click or input is refused", () => {
    for (const kind of ["link", "block", "hover", "CLICK", "", "alice@example.com", 1, null]) {
      expect(parseFrameHintsReply(reply([target(0, kind as string)])), String(kind)).toBeNull();
    }
  });

  test("a missing or bad ms is refused", () => {
    for (const ms of [undefined, null, -1, NaN, Infinity, "3"]) {
      expect(parseFrameHintsReply({ targets: [], ms }), String(ms)).toBeNull();
    }
    expect(parseFrameHintsReply({ targets: [] })).toBeNull();
    expect(parseFrameHintsReply({ ms: 1 })).toBeNull();
  });

  test("anything but an object of that shape is null, and nothing throws", () => {
    const throwing = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("boom");
        },
      },
    );
    for (const raw of [
      null,
      undefined,
      0,
      "",
      "targets",
      true,
      [],
      [target(0)],
      { targets: {}, ms: 1 },
      { targets: { length: 0 }, ms: 1 },
      { targets: { 0: target(0), length: 1 }, ms: 1 },
      { targets: "click", ms: 1 },
      { targets: [null], ms: 1 },
      { targets: ["click"], ms: 1 },
      throwing,
      reply([throwing]),
    ]) {
      expect(() => parseFrameHintsReply(raw)).not.toThrow();
      expect(parseFrameHintsReply(raw)).toBeNull();
    }
  });

  test("the result is a fresh copy: changing the input later changes nothing", () => {
    const sent = target(0);
    const out = parseFrameHintsReply(reply([sent]));
    expect(out?.targets[0]).not.toBe(sent);
    expect(out?.targets[0]?.rect).not.toBe(sent.rect);
    sent.rect.x = 999;
    Object.assign(sent, { text: "alice" });
    expect(out).toEqual({ targets: [target(0)], ms: 3 });
  });
});
