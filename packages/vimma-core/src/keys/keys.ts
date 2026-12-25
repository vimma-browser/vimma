/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Key notation: chords (`ctrl+b`), bindings (`prefix+shift+t`, `<leader>ff`, `gt`, `ctrl+w h`).
 * See docs/specs/m0-core-dispatcher.md § Key notation.
 */

export interface Chord {
  /** lowercase letter, printable character, or a name from NAMED_KEYS */
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export interface Special {
  special: "prefix" | "leader";
}
export type BindingElement = Chord | Special;

type Modifier = "ctrl" | "alt" | "shift" | "meta";
type Modifiers = Partial<Record<Modifier, boolean>>;

export class KeyNotationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyNotationError";
  }
}

/** Canonical names for non-printable keys. */
export const NAMED_KEYS = Object.freeze([
  "esc",
  "enter",
  "tab",
  "space",
  "backspace",
  "delete",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "insert",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);
const NAMED = new Set(NAMED_KEYS);

/**
 * `table[key]` among the table's own entries only. Key text is input (config.toml, the control
 * socket): a plain lookup of "constructor" or "__proto__" would find Object's members.
 */
const own = <T>(table: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(table, key) ? table[key] : undefined;

/** Aliases (lowercase) → canonical key. Includes DOM `KeyboardEvent.key` names. */
const KEY_ALIASES: Record<string, string> = {
  escape: "esc",
  return: "enter",
  cr: "enter",
  " ": "space",
  bs: "backspace",
  del: "delete",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  minus: "-",
  plus: "+",
  lt: "<",
  bar: "|",
  bslash: "\\",
};

/** Canonical key → name used when formatting, for keys that would be ambiguous as text. */
const FORMAT_NAMES: Record<string, string> = { "-": "minus", "+": "plus" };

const MODIFIERS: Record<string, Modifier> = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  super: "meta",
  win: "meta",
};

/** Vim `<X-...>` modifier letters. */
const VIM_MODIFIERS: Record<string, Modifier> = {
  c: "ctrl",
  a: "alt",
  m: "alt",
  s: "shift",
  d: "meta",
};

const MOD_ORDER: readonly Modifier[] = ["ctrl", "alt", "shift", "meta"];

/**
 * How keys are shown to the user. `mac`: macOS, whose keyboards and menus name meta Command and
 * alt Option, so Vimma writes them `cmd` and `opt` there; parseKey reads both spellings on every
 * platform, so what a Mac shows can be typed into config.toml anywhere (#2565).
 */
export type KeyDisplay = { mac?: boolean };

/** macOS's names for the modifiers whose canonical name a Mac user does not know. */
const MAC_NAMES: Partial<Record<Modifier, string>> = { alt: "opt", meta: "cmd" };

/**
 * Normalise a key name and fold shift into it where the character already carries it.
 */
function normaliseKey(raw: string, shift: boolean): { key: string; shift: boolean } | null {
  if (raw.length === 1) {
    if (raw === " ") return { key: "space", shift };
    const lower = raw.toLowerCase();
    // A key is one character, so a letter whose lower case is longer (U+0130 "İ" becomes "i̇",
    // i and a combining dot above, per Unicode SpecialCasing.txt) cannot be stored lowercase. It
    // is kept as typed, like the other printable characters.
    if (lower.length === 1 && lower !== raw.toUpperCase()) {
      // a letter: uppercase means shift
      return { key: lower, shift: shift || raw !== lower };
    }
    // other printable: shift is already part of the character
    return { key: raw, shift: false };
  }
  const lower = raw.toLowerCase();
  const aliased = own(KEY_ALIASES, lower) ?? lower;
  if (aliased.length === 1) return normaliseKey(aliased, shift);
  if (NAMED.has(aliased)) return { key: aliased, shift };
  return null;
}

function makeChord(key: string, mods: Modifiers): Chord {
  return {
    key,
    ctrl: !!mods.ctrl,
    alt: !!mods.alt,
    shift: !!mods.shift,
    meta: !!mods.meta,
  };
}

/**
 * Canonical text for a key and modifiers, as `formatKey` writes it (`+` with ctrl → `ctrl+plus`).
 * @param key  one character or a name from NAMED_KEYS
 */
export function makeChordText(key: string, mods: Modifiers): string {
  return formatKey(makeChord(key, mods));
}

/**
 * Parse one chord in Herdr notation: `ctrl+b`, `shift+t`, `T`, `?`, `minus`, `esc`, `ctrl+alt+]`.
 */
export function parseKey(text: string): Chord {
  if (text === "") throw new KeyNotationError("empty key");
  if (text === " " || text === "+") return makeChord(text === " " ? "space" : "+", {});
  // A trailing "++" means the key is "+" itself: "ctrl++".
  const plusKey = text.endsWith("++");
  const parts = (plusKey ? text.slice(0, -2) : text).split("+");
  const rawKey = plusKey ? "+" : parts.pop()!;
  if (rawKey === "") throw new KeyNotationError(`missing key in "${text}"`);
  const mods: Modifiers = {};
  for (const p of plusKey && parts.length === 1 && parts[0] === "" ? [] : parts) {
    const m = own(MODIFIERS, p.toLowerCase());
    if (!m) throw new KeyNotationError(`unknown modifier "${p}" in "${text}"`);
    if (mods[m]) throw new KeyNotationError(`modifier "${p}" repeated in "${text}"`);
    mods[m] = true;
  }
  const norm = normaliseKey(rawKey, !!mods.shift);
  if (!norm) throw new KeyNotationError(`unknown key "${rawKey}" in "${text}"`);
  return makeChord(norm.key, { ...mods, shift: norm.shift });
}

/**
 * Canonical text for a chord. Non-canonical input (e.g. shift on "?") is canonicalised.
 */
export function formatKey(chord: Chord): string {
  return chordText(chord, false);
}

/** formatKey's text, with macOS's modifier names when `mac`. */
function chordText(chord: Chord, mac: boolean): string {
  // Stryker disable next-line ObjectLiteral: the fallback repeats chord's own key and shift, which the spread below already copies
  const norm = normaliseKey(chord.key, chord.shift) ?? { key: chord.key, shift: chord.shift };
  const c = { ...chord, ...norm };
  const mods = MOD_ORDER.filter((m) => c[m]);
  const names = mac ? mods.map((m) => MAC_NAMES[m] ?? m) : mods;
  return [...names, own(FORMAT_NAMES, c.key) ?? c.key].join("+");
}

/**
 * Parse a Vim `<...>` token's inner text (without brackets).
 */
function parseAngle(inner: string): BindingElement | null {
  const lower = inner.toLowerCase();
  if (lower === "leader") return { special: "leader" };
  const parts = inner.split("-");
  // "<C-->" means ctrl+minus
  if (inner.endsWith("--")) parts.splice(-2, 2, "-");
  const rawKey = parts.pop()!;
  const mods: Modifiers = {};
  for (const p of parts) {
    const m = own(VIM_MODIFIERS, p.toLowerCase());
    if (!m || mods[m]) return null;
    mods[m] = true;
  }
  const norm = normaliseKey(rawKey, !!mods.shift);
  if (!norm) return null;
  return makeChord(norm.key, { ...mods, shift: norm.shift });
}

/**
 * Parse a whitespace-free segment.
 */
function parseSegment(seg: string): BindingElement[] {
  if (seg.toLowerCase().startsWith("prefix+")) {
    return [{ special: "prefix" }, parseKey(seg.slice("prefix+".length))];
  }
  if (seg.toLowerCase() === "prefix") throw new KeyNotationError(`"prefix" needs a key: prefix+c`);
  if (!seg.startsWith("<") && seg.length > 1 && (seg.includes("+") || normaliseKey(seg, false))) {
    return [parseKey(seg)];
  }
  const out: BindingElement[] = [];
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i]!;
    if (ch === "<") {
      const close = seg.indexOf(">", i + 1);
      if (close === -1) {
        if (i === seg.length - 1) {
          out.push(makeChord("<", {}));
          continue;
        }
        throw new KeyNotationError(`unclosed "<" in "${seg}"`);
      }
      const el = parseAngle(seg.slice(i + 1, close));
      if (!el) throw new KeyNotationError(`unknown key "${seg.slice(i, close + 1)}"`);
      out.push(el);
      i = close;
      continue;
    }
    out.push(parseKey(ch));
  }
  return out;
}

/**
 * Parse a binding into a sequence of chords and symbolic `prefix` / `leader` elements.
 */
export function parseBinding(text: string): BindingElement[] {
  const segs = text.trim().split(/\s+/).filter(Boolean);
  if (segs.length === 0) throw new KeyNotationError("empty binding");
  return segs.flatMap(parseSegment);
}

/**
 * A chord as a user reads it: canonical, except that a bare `-` or `+` shows as itself.
 */
export function displayKey(chord: Chord, { mac = false }: KeyDisplay = {}): string {
  const text = chordText(chord, mac);
  return text === "minus" ? "-" : text === "plus" ? "+" : text;
}

/**
 * A binding as the keys a user presses, for help and listings (never for config): `prefix+b`
 * shows as `ctrl+b b` and `<leader>n` as `space n` with the given prefix and leader, `<C-w>h`
 * as `ctrl+w h`. Keys are separated by spaces, as the guide writes them, except that a run of
 * plain characters stays as written (`gg`, `gT`, `G`). The binding must be valid notation.
 */
export function displayBinding(
  text: string,
  { prefix, leader, mac = false }: { prefix: Chord; leader: Chord } & KeyDisplay,
): string {
  const show = (chord: Chord) => displayKey(chord, { mac });
  const words: string[] = [];
  // Stryker disable next-line MethodExpression: an empty segment adds no word, so leaving the empty strings in changes nothing
  for (const seg of text.trim().split(/\s+/).filter(Boolean)) {
    if (seg.toLowerCase().startsWith("prefix+")) {
      words.push(show(prefix), show(parseKey(seg.slice("prefix+".length))));
      continue;
    }
    if (!seg.startsWith("<") && seg.length > 1 && (seg.includes("+") || normaliseKey(seg, false))) {
      words.push(show(parseKey(seg)));
      continue;
    }
    let run = "";
    for (let i = 0; i < seg.length; i++) {
      const close = seg[i] === "<" ? seg.indexOf(">", i + 1) : -1;
      if (close === -1) {
        run += seg[i];
        continue;
      }
      const el = parseAngle(seg.slice(i + 1, close));
      if (!el) throw new KeyNotationError(`unknown key "${seg.slice(i, close + 1)}"`);
      if (run) words.push(run);
      run = "";
      words.push(show("special" in el ? leader : el));
      i = close;
    }
    if (run) words.push(run);
  }
  return words.join(" ");
}

/**
 * A canonical chord's text (formatKey's) as a user reads it on the platform: the same text but
 * for the modifiers' names on macOS. Text that is no chord, such as a pending `prefix`, stays
 * as it is.
 */
export function displayChordText(text: string, { mac = false }: KeyDisplay = {}): string {
  if (!mac) return text;
  try {
    return chordText(parseKey(text), true);
  } catch {
    return text;
  }
}

/**
 * Canonical, space-separated text for a binding. `prefix` followed by a chord prints as
 * `prefix+<chord>`; `leader` prints as `<leader>`. Read by the keys tests: parseBinding's
 * round-trip property goes through it (docs/specs/m0-core-dispatcher.md).
 */
export function formatBinding(elements: BindingElement[]): string {
  const out: string[] = [];
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]!;
    if ("special" in el) {
      const next = elements[i + 1];
      if (el.special === "prefix" && next && !("special" in next)) {
        out.push(`prefix+${formatKey(next)}`);
        i++;
      } else {
        out.push(el.special === "prefix" ? "prefix" : "<leader>");
      }
    } else {
      out.push(formatKey(el));
    }
  }
  return out.join(" ");
}

/** What each physical key (`KeyboardEvent.code`) types on a US layout: [plain, with shift]. */
const US_CODES: Record<string, [string, string]> = {
  Backquote: ["`", "~"],
  Minus: ["-", "_"],
  Equal: ["=", "+"],
  BracketLeft: ["[", "{"],
  BracketRight: ["]", "}"],
  Backslash: ["\\", "|"],
  Semicolon: [";", ":"],
  Quote: ["'", '"'],
  Comma: [",", "<"],
  Period: [".", ">"],
  Slash: ["/", "?"],
  // Stryker disable next-line StringLiteral: the ten digits index the ten shifted characters, so the fallback is never read
  ...Object.fromEntries([..."0123456789"].map((d, i) => [`Digit${d}`, [d, ")!@#$%^&*("[i] ?? ""]])),
};

/**
 * Whether `key`, one character, is what its physical key types without Option/AltGr. Any ASCII
 * letter counts, on whatever key: layouts move letters between keys and onto punctuation keys
 * (AZERTY's `KeyQ` types `a` and its `Semicolon` `m`, Dvorak's `Slash` types `z`), while Option
 * and AltGr compose other characters (`å`, `€`, `@`). Any other character on a letter key is
 * composed; on another key it is judged by a US layout at the same shift state. An unknown
 * `code` (a synthesized event) counts digits as the key's own too.
 */
function ownCharacter(key: string, code: string | undefined, shift: boolean) {
  if (/^[a-z]$/i.test(key)) return true;
  if (code && /^Key[A-Z]$/.test(code)) return false;
  const us = code ? own(US_CODES, code) : undefined;
  if (us) return key === us[shift ? 1 : 0];
  return /^[0-9]$/.test(key);
}

/**
 * Translate a DOM-like keydown event into a chord, or null for modifier-only / unusable keys.
 * A character composed with Option (macOS) or AltGr (Linux, Windows) is that character with no
 * alt, as shift is folded for printable characters (docs/specs/key-handling-batch.md § 3): the
 * key is one printable character its physical key does not type by itself, and either
 * `getModifierState("AltGraph")` says so, or ctrl and alt are down together (Windows' ctrl+alt
 * emulation of AltGr), or alt is down and the event cannot say (no `getModifierState`). Ctrl
 * goes too when it came with alt. Alt alone with AltGraph up is a real alt chord.
 */
export function chordFromEvent(e: {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  code?: string;
  getModifierState?: (key: string) => boolean;
}): Chord | null {
  const norm = normaliseKey(e.key, e.shiftKey);
  if (!norm) return null;
  let { ctrlKey: ctrl, altKey: alt } = e;
  const altGraph = e.getModifierState ? e.getModifierState("AltGraph") : alt;
  const printable = [...e.key].length === 1 && e.key !== " ";
  if (
    printable &&
    !e.metaKey &&
    (altGraph || (ctrl && alt)) &&
    !ownCharacter(e.key, e.code, e.shiftKey)
  ) {
    if (alt) ctrl = false;
    alt = false;
  }
  return makeChord(norm.key, {
    ctrl,
    alt,
    meta: e.metaKey,
    shift: norm.shift,
  });
}
