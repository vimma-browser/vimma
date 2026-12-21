// Fuzzing the parent's check of an extension frame's hint reply (frame-hints.ts;
// docs/specs/keyboard-logins.md, decision 9). The frame may be a password manager's menu in a
// compromised content process, so the property that matters is what can pass: no string of the
// input but a kind ever reaches the output, a key more anywhere refuses the whole reply, and
// nothing throws.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  FRAME_HINT_KINDS,
  FRAME_HINTS_MAX_TARGETS,
  parseFrameHintsReply,
} from "../../src/page/frame-hints.ts";
import { FUZZ_TIMEOUT, fuzz, nastyString, throwsOnly } from "./harness.ts";

const coord = fc.oneof(
  fc.double({ min: -1e5, max: 1e5, noNaN: true }),
  fc.integer({ min: -1000, max: 1000 }),
);
const side = fc.oneof(
  fc.double({ min: 0.01, max: 1e5, noNaN: true }),
  fc.integer({ min: 1, max: 2000 }),
);
const goodRect = fc.record({ x: coord, y: coord, width: side, height: side });
const goodTarget = (id: number) =>
  fc.record({ id: fc.constant(id), rect: goodRect, kind: fc.constantFrom(...FRAME_HINT_KINDS) });
const goodReply = fc.integer({ min: 0, max: 30 }).chain((n) =>
  fc.record({
    targets: fc.tuple(...Array.from({ length: n }, (_, i) => goodTarget(i * 3 + 1))),
    ms: fc.oneof(fc.nat(), fc.double({ min: 0, max: 1e4, noNaN: true })),
  }),
);

/** A value anywhere in a reply: the shapes a content process could send, strings above all. */
const anyValue = fc.oneof(
  { weight: 4, arbitrary: nastyString },
  { weight: 1, arbitrary: fc.anything() },
  { weight: 1, arbitrary: fc.array(nastyString, { maxLength: 3 }) },
  { weight: 1, arbitrary: fc.dictionary(nastyString, nastyString, { maxKeys: 3 }) },
);
/** Keys an extension's frame might add to leak what it shows. */
const leakKey = fc.oneof(
  fc.constantFrom("text", "href", "value", "label", "title", "name", "frames", "accounts"),
  nastyString,
);

/** Every string value and every key in `v`, recursively, with array indices left out. */
function stringsIn(v: unknown, keys: Set<string>, values: Set<string>): void {
  if (typeof v === "string") values.add(v);
  if (typeof v !== "object" || v === null) return;
  for (const k of Reflect.ownKeys(v)) {
    if (Array.isArray(v) && (k === "length" || /^\d+$/.test(String(k)))) {
      if (k !== "length") stringsIn((v as unknown[])[Number(k)], keys, values);
      continue;
    }
    keys.add(String(k));
    stringsIn((v as Record<string | symbol, unknown>)[k], keys, values);
  }
}
const OUTPUT_KEYS = new Set(["targets", "ms", "id", "rect", "kind", "x", "y", "width", "height"]);

/** `reply` with one key more: on the reply itself, on a target, or on a target's rect. */
const withExtraKey = fc
  .tuple(goodReply, leakKey, anyValue, fc.nat(), fc.constantFrom("reply", "target", "rect"))
  .filter(([r, key, , , where]) => {
    const known = where === "rect" ? ["x", "y", "width", "height"] : ["targets", "ms"];
    if (where === "target") known.push("id", "rect", "kind");
    return !known.includes(key) && (where === "reply" || r.targets.length > 0);
  })
  .map(([r, key, value, pick, where]) => {
    const copy = structuredClone(r) as {
      targets: { rect: Record<string, unknown> }[];
      [k: string]: unknown;
    };
    // The filter above leaves a target to pick whenever `where` is not the reply.
    const t = copy.targets[pick % Math.max(1, copy.targets.length)] as {
      rect: Record<string, unknown>;
    };
    const into: Record<string, unknown> =
      where === "reply" ? copy : where === "target" ? t : t.rect;
    Object.defineProperty(into, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return copy;
  });

/** Any of the above, or a good reply with one leaf swapped for an arbitrary value. */
const swapped = fc
  .tuple(goodReply, fc.nat(), fc.constantFrom("id", "kind", "x", "width", "ms"), anyValue)
  .map(([r, pick, leaf, value]) => {
    const copy = structuredClone(r) as {
      targets: { id: unknown; kind: unknown; rect: Record<string, unknown> }[];
      ms: unknown;
    };
    const t = copy.targets[pick % Math.max(1, copy.targets.length)];
    if (leaf === "ms" || !t) copy.ms = value;
    else if (leaf === "id" || leaf === "kind") t[leaf] = value;
    else t.rect[leaf] = value;
    return copy;
  });
const anyReply = fc.oneof(goodReply, withExtraKey, swapped, fc.anything(), anyValue);

describe("fuzz: parseFrameHintsReply", () => {
  test(
    "never throws, and no string of the input but a kind reaches the output",
    async () => {
      await fuzz(
        "frame-hints-no-leak",
        fc.property(anyReply, (raw) => {
          throwsOnly(() => parseFrameHintsReply(raw), null);
          const out = parseFrameHintsReply(raw);
          if (out === null) return;
          const keys = new Set<string>();
          const values = new Set<string>();
          stringsIn(out, keys, values);
          for (const k of keys) expect(OUTPUT_KEYS.has(k), `key ${k}`).toBe(true);
          for (const s of values) expect(FRAME_HINT_KINDS, `value ${s}`).toContain(s);
          expect(out.targets.length).toBeLessThanOrEqual(FRAME_HINTS_MAX_TARGETS);
        }),
        { weight: 3 },
      );
    },
    FUZZ_TIMEOUT,
  );

  test(
    "a well-formed reply comes back as it was sent",
    async () => {
      await fuzz(
        "frame-hints-round-trip",
        fc.property(goodReply, (raw) => {
          expect(parseFrameHintsReply(raw)).toEqual(raw);
        }),
      );
    },
    FUZZ_TIMEOUT,
  );

  test(
    "one key more on the reply, a target or a rect refuses the whole reply",
    async () => {
      await fuzz(
        "frame-hints-extra-key",
        fc.property(withExtraKey, (raw) => {
          expect(parseFrameHintsReply(raw)).toBeNull();
        }),
        { weight: 2 },
      );
    },
    FUZZ_TIMEOUT,
  );
});
