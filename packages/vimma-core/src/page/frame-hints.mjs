/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The parent's check of what an extension's frame embedded in a web page may send back for `f`
 * (docs/specs/keyboard-logins.md, behaviour 10, decisions 9 and 17). Such a frame is often a
 * password manager's menu, which lists the user's account names; nothing Vimma collects (live
 * grep, page reads, an agent's lists) may ever hold them. So the `VimmaFrameHints:Collect` reply
 * carries rectangles and kinds and nothing else, and this module is where the parent makes sure of
 * it: an exact shape, every key accounted for, or the whole reply is dropped. Pure; the actor that
 * asks and the hints that use the result are chrome's.
 */

/** What a frame's target may be: a thing to click, or a field to focus. */
export const FRAME_HINT_KINDS = Object.freeze(/** @type {const} */ (["click", "input"]));

/** Most targets one frame may report: far past any menu, small enough to label at once. */
export const FRAME_HINTS_MAX_TARGETS = 500;

/** Same bound as `parseHintReply`'s (hints.mjs): a coordinate past it is no place on a screen. */
const MAX_COORD = 1e6;

/** @typedef {{ x: number, y: number, width: number, height: number }} FrameHintRect */
/** @typedef {{ id: number, rect: FrameHintRect, kind: "click" | "input" }} FrameHintTarget */

const REPLY_KEYS = ["targets", "ms"];
const TARGET_KEYS = ["id", "rect", "kind"];
const RECT_KEYS = ["x", "y", "width", "height"];

/**
 * The own values of `value` when it is an object whose own keys are exactly `keys`, each a plain
 * data property; else null. Read through property descriptors, so that a getter or a proxy's `get`
 * trap never runs (only its `ownKeys` and descriptor traps do) and each value is read once: what
 * is checked is what is copied. A symbol key, a key more or a key missing is a
 * refusal, whatever it holds, because a key the parent ignored could still carry a text.
 * @param {unknown} value
 * @param {readonly string[]} keys
 * @returns {Record<string, unknown> | null}
 */
export function exactly(value, keys) {
  // No Array.isArray check: an array's own `length` is a key no list here holds.
  // Stryker disable next-line ConditionalExpression,LogicalOperator: Reflect.ownKeys throws on
  // anything but an object, and parseFrameHintsReply catches it: null either way
  if (typeof value !== "object" || value === null) return null;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length) return null;
  /** @type {Record<string, unknown>} */
  const out = Object.create(null);
  for (const key of keys) {
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    // Stryker disable next-line ConditionalExpression,LogicalOperator: `in` throws on a missing
    // descriptor, which the caller's catch turns into null
    if (!d || !("value" in d)) return null;
    out[key] = d.value;
  }
  return out;
}

/**
 * The elements of `value` when it is an array of at most `max` elements with no hole and no key of
 * its own beside its indices and `length`; else null.
 * @param {unknown} value
 * @param {number} max
 * @returns {unknown[] | null}
 */
export function denseArray(value, max) {
  if (!Array.isArray(value) || value.length > max) return null;
  const { length } = value;
  if (Reflect.ownKeys(value).length !== length + 1) return null;
  const out = [];
  for (let i = 0; i < length; i++) {
    const d = Reflect.getOwnPropertyDescriptor(value, String(i));
    // Stryker disable next-line ConditionalExpression,LogicalOperator: with no hole and no key
    // more, every index below length is an own property, and `in` throws on a missing one; an
    // accessor index gives an undefined value, which the target's own check refuses
    if (!d || !("value" in d)) return null;
    out.push(d.value);
  }
  return out;
}

/** @param {unknown} n */
export const isIndex = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;

/** @param {unknown} n */
const isCoord = (n) => Number.isFinite(n) && Math.abs(/** @type {number} */ (n)) < MAX_COORD;

/**
 * @param {unknown} value
 * @returns {FrameHintRect | null}
 */
export function parseRect(value) {
  const r = exactly(value, RECT_KEYS);
  // Stryker disable next-line ConditionalExpression: destructuring null throws into the caller's
  // catch: null either way
  if (!r) return null;
  const { x, y, width, height } = r;
  if (!isCoord(x) || !isCoord(y) || !isCoord(width) || !isCoord(height)) return null;
  const rect = /** @type {FrameHintRect} */ ({ x, y, width, height });
  return rect.width > 0 && rect.height > 0 ? rect : null;
}

/**
 * A `VimmaFrameHints:Collect` reply, from a process Vimma does not trust with more than this:
 * exactly `{ targets, ms }`, each target exactly `{ id, rect, kind }` with a unique index id, a
 * finite rect (exactly `{ x, y, width, height }`, of positive size) and a known kind. A key more
 * at any level (a text, an href, a value), a getter, a hole in the list, a wrong type or too many
 * targets makes the whole reply null, rather than dropping the one target, because a frame that
 * sends more than it may is not one whose other targets to trust. The result is a fresh copy built
 * of numbers and a kind from `FRAME_HINT_KINDS`, so no string of the input reaches it. Never
 * throws. The child sends each rect as a plain object: a `DOMRect` survives the structured clone
 * as a `DOMRect`, whose sides are on its prototype, so it has none of the four own keys.
 * @param {unknown} raw
 * @returns {{ targets: FrameHintTarget[], ms: number } | null}
 */
export function parseFrameHintsReply(raw) {
  try {
    const reply = exactly(raw, REPLY_KEYS);
    // Stryker disable next-line ConditionalExpression: destructuring null throws into the catch
    if (!reply) return null;
    const { ms } = reply;
    if (!Number.isFinite(ms) || /** @type {number} */ (ms) < 0) return null;
    const list = denseArray(reply.targets, FRAME_HINTS_MAX_TARGETS);
    // Stryker disable next-line ConditionalExpression: iterating null throws into the catch
    if (!list) return null;
    /** @type {FrameHintTarget[]} */
    const targets = [];
    const ids = new Set();
    for (const item of list) {
      const t = exactly(item, TARGET_KEYS);
      // Stryker disable next-line ConditionalExpression: destructuring null throws into the catch
      if (!t) return null;
      const { id, kind } = t;
      if (!isIndex(id) || ids.has(id)) return null;
      ids.add(id);
      const rect = parseRect(t.rect);
      if (!rect) return null;
      // A kind is one of the two known values; `===` also refuses a String object.
      const known = FRAME_HINT_KINDS.find((k) => k === kind);
      if (!known) return null;
      targets.push({ id: /** @type {number} */ (id), rect, kind: known });
    }
    return { targets, ms: /** @type {number} */ (ms) };
  } catch {
    return null;
  }
}
