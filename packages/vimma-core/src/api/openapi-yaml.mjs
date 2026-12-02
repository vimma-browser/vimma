/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A description published only as YAML, read into the value JSON.parse would give its JSON twin
 * (docs/specs/agent-apis.md, decision 45). The text is untrusted, so it is read through the
 * vendored js-yaml with:
 * - text with at most MAX_YAML_MARKS characters that can start an item, counted before it is
 *   parsed, which bounds the parser's memory;
 * - YAML 1.2's core schema only: strings, numbers, booleans, null, sequences and mappings. Any
 *   other tag, `!!python/object`, `!!binary`, `!!timestamp` or one of the publisher's own, is
 *   refused, so the text cannot make anything but plain data; a merge key `<<` is a plain key;
 * - at most MAX_YAML_ALIASES aliases, and nesting at most MAX_YAML_DEPTH levels;
 * - then a walk over the value, which follows every alias as a copy would: an alias costs
 *   nothing in the text but is read again wherever it stands, so a few lines of nested aliases
 *   stand for gigabytes (the billion laughs). The walk refuses a value whose JSON would be
 *   longer than the description's size limit, or nested deeper than MAX_YAML_DEPTH (which also
 *   ends an alias inside its own anchor, a cycle no JSON can hold). Everything after it, the
 *   converter's own limits included, then reads no more than a JSON description of that size.
 * A refusal never repeats the text's own words, such as a tag's or an alias's name: it reaches
 * the user's notice and the agent's result.
 */

import { CORE_SCHEMA, YAMLException, load } from "../vendor/js-yaml/js-yaml.mjs";

/**
 * Aliases one description may use. None of the six YAML descriptions measured in Delivery 14
 * uses one; a hand-written description may share a schema or a parameter by alias, which a
 * thousand covers, and the walk bounds what they expand to.
 */
export const MAX_YAML_ALIASES = 1000;
/**
 * How deeply a YAML description may nest, its aliases followed. The deepest of the 25
 * descriptions measured in Delivery 14 nests 36 levels; this is js-yaml's own default.
 */
export const MAX_YAML_DEPTH = 100;
/**
 * The most characters that can start an item a description may hold: `-`, `,`, `:`, `[`, `{`
 * and `?`. Every node of a YAML text but its root is a sequence's item or a mapping's key or
 * value, introduced by one of them, and none brings more than two, so the parser builds at most
 * twice this many nodes. js-yaml takes 100 to 400 bytes a node, so text dense with items costs
 * it far more than its size (8 MiB of `-` lines took 1 GB on Node 22, where 32 MiB of JSON takes
 * 0.3 GB); at this bound the densest shapes tried took under 200 MB and half a second. The six
 * YAML descriptions measured in Delivery 14 hold 30,000 to 44,000 of these characters a MiB,
 * GitLab's 175,198 in all.
 */
export const MAX_YAML_MARKS = 500_000;

/**
 * Why js-yaml refused the text, in words that hold none of the text's own.
 * @param {unknown} e  what load threw
 */
function refusalOf(e) {
  if (!(e instanceof YAMLException)) return "The description could not be read as YAML.";
  const reason = String(e.reason ?? "");
  const line = typeof e.mark?.line === "number" ? ` (line ${e.mark.line + 1})` : "";
  if (/^aliases exceeded/.test(reason)) {
    return `The description uses more than ${MAX_YAML_ALIASES.toLocaleString("en")} aliases.`;
  }
  if (/^nesting exceeded/.test(reason)) {
    return `The description is nested deeper than ${MAX_YAML_DEPTH} levels.`;
  }
  if (/^(?:unknown (?:scalar|sequence|mapping) tag|cannot resolve a node with)/.test(reason)) {
    return `The description uses a YAML tag Vimma does not read${line}; it reads plain YAML only.`;
  }
  if (/single document/.test(reason)) return "The description holds more than one document.";
  if (/input is empty/.test(reason)) return "The description is empty.";
  return `The description is not valid YAML${line}.`;
}

/**
 * Throws when `value` would be longer than `maxChars` characters of JSON, or nested deeper than
 * MAX_YAML_DEPTH, every alias counted where it stands. Its cost is bounded by `maxChars`, since
 * each value it visits adds at least one character.
 * @param {unknown} value @param {number} maxChars
 */
function checkExpanded(value, maxChars) {
  let chars = 0;
  /** @type {Array<[unknown, number]>} */
  const stack = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = /** @type {[unknown, number]} */ (stack.pop());
    if (depth > MAX_YAML_DEPTH) {
      throw new Error(`The description is nested deeper than ${MAX_YAML_DEPTH} levels.`);
    }
    if (Array.isArray(v)) {
      chars += 2 + v.length;
      for (const item of v) stack.push([item, depth + 1]);
    } else if (v !== null && typeof v === "object") {
      const keys = Object.keys(v);
      chars += 2;
      for (const key of keys) {
        chars += key.length + 4;
        stack.push([/** @type {Record<string, unknown>} */ (v)[key], depth + 1]);
      }
    } else {
      chars += typeof v === "string" ? v.length + 2 : String(v).length;
    }
    if (chars > maxChars) {
      throw new Error(`The description's YAML expands to more than ${maxChars / 1024 / 1024} MiB.`);
    }
  }
}

/**
 * The value of a YAML description, or why it is refused.
 * @param {string} text @param {number} maxChars  the description's size limit
 * @returns {{ value: unknown } | { error: string }}
 */
export function readYaml(text, maxChars) {
  let marks = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // - , : [ { ?
    if (c === 45 || c === 44 || c === 58 || c === 91 || c === 123 || c === 63) marks++;
  }
  if (marks > MAX_YAML_MARKS) {
    return { error: "The description's YAML holds too many items for Vimma to read." };
  }
  /** @type {unknown} */
  let value;
  try {
    value = load(text, {
      schema: CORE_SCHEMA,
      maxAliases: MAX_YAML_ALIASES,
      maxDepth: MAX_YAML_DEPTH,
    });
  } catch (e) {
    // js-yaml asks that every exception be caught, not only its own.
    return { error: refusalOf(e) };
  }
  try {
    checkExpanded(value, maxChars);
  } catch (e) {
    return { error: /** @type {Error} */ (e).message };
  }
  return { value };
}
