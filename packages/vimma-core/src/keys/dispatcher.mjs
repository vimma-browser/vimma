/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The dispatcher: one keydown in, one answer out. Stateful only in its pending buffer.
 * See docs/specs/m0-core-dispatcher.md § Dispatcher contract.
 */
import { formatKey } from "./keys.mjs";
import { COUNT_MODES, isContext, isMode } from "./modes.mjs";

/** @import { Chord } from "./keys.mjs" */
/** @import { Context, Mode } from "./modes.mjs" */
/** @import { Keymap } from "./keymap.mjs" */
/** @import { TrieNode } from "./keymap.mjs" */
/** @import { ActionDef } from "./actions.mjs" */

/**
 * `line`: the command line a `:` binding runs (docs/specs/firefox-keys.md decision 5). `addon`: the
 * add-on and command an `[addons.keys]` binding runs (docs/specs/keyboard-logins.md behaviour 12).
 * @typedef {{ id: string, count?: number, arg?: number, char?: string, line?: string,
 *   addon?: { id: string, command: string | null } }} Action
 */
/**
 * @typedef {{ kind: "action", action: Action, replay?: true }
 *   | { kind: "pending" }
 *   | { kind: "cancel" }
 *   | { kind: "pass" }} DispatchResult
 */

const PENDING = Object.freeze({ kind: /** @type {const} */ ("pending") });
const CANCEL = Object.freeze({ kind: /** @type {const} */ ("cancel") });
const PASS = Object.freeze({ kind: /** @type {const} */ ("pass") });

/** @param {Chord} c */
const isBareDigit = (c) => /^[0-9]$/.test(c.key) && !c.ctrl && !c.alt && !c.meta;

/**
 * The character a chord types, for an action that takes one (`f x`), or null for a named key
 * or a chord with ctrl, alt or meta.
 * @param {Chord} c
 * @returns {string | null}
 */
function typedChar(c) {
  if (c.ctrl || c.alt || c.meta) return null;
  if (c.key === "space") return " ";
  if ([...c.key].length !== 1) return null;
  return c.shift ? c.key.toUpperCase() : c.key;
}

/**
 * @param {Keymap} keymap
 */
export function createDispatcher(keymap) {
  /** @type {Mode | null} */
  let mode = null;
  /** @type {Context} */
  let context = "page";
  /** @type {string | null} the `[sites]` table whose unbinds apply (keymap `site`) */
  let site = null;
  /** @type {TrieNode | null} the trie of `mode` in `context`, null until the first key */
  let root = null;
  /** @type {TrieNode | null} */
  let node = null; // non-null while a sequence is pending
  /** @type {string[]} */
  let labels = [];
  let count = "";
  /** @type {ActionDef | null} an action waiting for its character (`f`, then `x`) */
  let wantsChar = null;

  function reset() {
    node = null;
    labels = [];
    count = "";
    wantsChar = null;
  }

  /**
   * @param {ActionDef} def
   * @param {string} [char]
   * @returns {{ kind: "action", action: Action }}
   */
  function emit(def, char) {
    /** @type {Action} */
    const action = { id: def.id };
    if (def.arg !== undefined) action.arg = def.arg;
    if (def.line !== undefined) action.line = def.line;
    if (def.addon !== undefined) action.addon = def.addon;
    if (count) action.count = Number(count);
    if (char !== undefined) action.char = char;
    reset();
    return { kind: "action", action };
  }

  /**
   * @param {Mode} m
   * @param {Chord} chord
   * @param {Context} [c]  the document's keymap context (docs/adr/024-keymap-contexts.md)
   * @param {string | null} [s]  the page's site, `keymap.site(host)` (docs/specs/site-unbind.md)
   * @returns {DispatchResult}
   */
  function dispatch(m, chord, c = "page", s = null) {
    // Checked and looked up only when the mode, context or site changes: `mode` and `context` only ever
    // hold checked values, and this runs on every key, which the bench gates (docs/runbook/).
    if (root === null || m !== mode || c !== context || s !== site) {
      if (!isMode(m)) throw new Error(`unknown mode "${m}"`);
      if (!isContext(c)) throw new Error(`unknown context "${c}"`);
      // A sequence started under one set of bindings never finishes under another.
      reset();
      mode = m;
      context = c;
      site = s;
      root = keymap.trie(m, c, s);
    }
    const busy = node !== null || count !== "" || wantsChar !== null;
    const isEsc = chord.key === "esc" && !chord.ctrl && !chord.alt && !chord.meta && !chord.shift;
    if (busy && isEsc) {
      reset();
      return CANCEL;
    }
    if (wantsChar) {
      // `f` was the last key: this one is its character, whatever it is bound to.
      const char = typedChar(chord);
      if (char === null) {
        reset();
        return CANCEL;
      }
      return emit(wantsChar, char);
    }
    const key = formatKey(chord);

    if (
      node === null &&
      COUNT_MODES.has(m) &&
      isBareDigit(chord) &&
      (chord.key !== "0" || count !== "") &&
      !root.children.has(key) &&
      // trie() drops a site's unbound keys, but no binding starts with a digit, so a digit the
      // site unbinds must be checked here or it stays a count (docs/specs/site-unbind.md).
      !(m === "normal" && c === "page" && keymap.unbinds(site, key))
    ) {
      count += chord.key;
      return PENDING;
    }

    const from = node ?? root;
    const next = from.children.get(key);
    if (!next) {
      if (node === null) {
        if (count === "") return PASS;
        reset();
        return CANCEL;
      }
      if (node.action?.takesChar) {
        // A prefix that also takes a character: this key is the character.
        const char = typedChar(chord);
        if (char !== null) return emit(node.action, char);
      } else if (node.action) return { ...emit(node.action), replay: true };
      reset();
      return CANCEL;
    }
    if (next.children.size > 0) {
      node = next;
      labels.push(next.label);
      return PENDING;
    }
    // A leaf always carries an action: compileKeymap only creates nodes along bound sequences.
    const def = /** @type {ActionDef} */ (next.action);
    if (def.takesChar) {
      node = null;
      labels.push(next.label);
      wantsChar = def;
      return PENDING;
    }
    return emit(def);
  }

  /**
   * Resolve a pending sequence after timeout_ms.
   * @returns {DispatchResult | null}
   */
  function flush() {
    if (node === null && count === "" && wantsChar === null) return null;
    if (node?.action && !node.action.takesChar) return emit(node.action);
    reset();
    return CANCEL;
  }

  return {
    dispatch,
    flush,
    reset,
    /**
     * True when the pending buffer is itself a complete binding, i.e. flush() would resolve it to
     * an action. Only then should the host arm the timeout_ms timer; a bare prefix waits for
     * the next key or Esc.
     */
    ambiguous: () => !!node?.action && !node.action.takesChar,
    /** Pending keys for the status bar, e.g. ["prefix"] or ["2", "g"]. */
    pending: () => [...count, ...labels],
    timeoutMs: keymap.timeoutMs,
  };
}
