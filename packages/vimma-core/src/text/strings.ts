/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Linear-time string edits that stand in for regular expressions a backtracking engine runs in
 * quadratic time on long runs of one character (CodeQL js/polynomial-redos). Each one's doc
 * names the expression it replaces; test/fuzz/strings.fuzz.test.ts checks them against it.
 */

/** @param c  one UTF-16 code unit */
const isSpace = (c: string) => /\s/.test(c);

const isBlank = (c: string) => c === " " || c === "\t";

/**
 * `s` without the leading and trailing spaces and tabs: `s.replace(/^[ \t]+|[ \t]+$/g, "")`.
 */
export function trimBlanks(s: string) {
  let start = 0;
  let end = s.length;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: s[s.length] is undefined, which is no blank
  while (start < end && isBlank(s[start]!)) start++;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: only an all-blank s gets below start, and slice() of a reversed range is empty too
  while (end > start && isBlank(s[end - 1]!)) end--;
  return s.slice(start, end);
}

/**
 * `s` without its trailing run of `ch`: `s.replace(/ch+$/, "")`.
 * @param ch  one UTF-16 code unit
 */
export function trimTrailing(s: string, ch: string) {
  let end = s.length;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: s[-1] is undefined, never ch
  while (end > 0 && s[end - 1] === ch) end--;
  return s.slice(0, end);
}

/**
 * Vim's insert-mode ctrl-w on the end of `s`: the trailing whitespace and the word before it go,
 * as `s.replace(/\S*\s*$/, "")`.
 */
export function deleteWordBackward(s: string) {
  let end = s.length;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: s[-1] is undefined, which is no space
  while (end > 0 && isSpace(s[end - 1]!)) end--;
  while (end > 0 && !isSpace(s[end - 1]!)) end--;
  return s.slice(0, end);
}

/**
 * Whether `s` holds a C0 control character (tab and line feed included) or DEL: the rule for
 * text that `config.toml` gives and for an agent CLI's model wherever it is taken.
 */
export const hasControl = (s: string) =>
  [...s].some((ch) => ch.codePointAt(0)! < 0x20 || ch === "\x7f");

/** Combining grapheme joiner: a starter that composes with nothing and NFKC keeps. */
const CGJ = "͏";
/** The longest run of non-starters the stream-safe format allows (UAX #15, section 13). */
const MAX_NON_STARTERS = 30;
const MARK = /\p{M}/u;

interface NonStarters {
  lead: number;
  trail: number;
  all: boolean;
}

/**
 * Whether one code point of an NFKD string has a canonical combining class other than 0. The
 * engine's own normaliser says so, so the answer follows the Unicode data it normalises with,
 * and no table goes stale: NFD moves a non-starter of class above 1 before U+0334 (class 1),
 * and one of class 1 to 239 before U+0345 (class 240, the highest). Every non-starter is a mark
 * (`\p{M}`), so other code points skip the probe.
 */
function isNonStarter(c: string) {
  // Stryker disable next-line ConditionalExpression: a shortcut only: the probe answers false for every code point that is no mark (checked over all of Unicode)
  if (!MARK.test(c)) return false;
  const low = `${c}̴`;
  const high = `ͅ${c}`;
  return low.normalize("NFD") !== low || high.normalize("NFD") !== high;
}

/**
 * The non-starters at the start and at the end of a code point's NFKD, and whether it is all
 * non-starters (then `lead` counts them all).
 */
function nonStarters(c: string): NonStarters {
  const parts = [...c.normalize("NFKD")];
  let lead = 0;
  // Stryker disable next-line ConditionalExpression,EqualityOperator: parts[parts.length] is undefined, which is no mark
  while (lead < parts.length && isNonStarter(parts[lead]!)) lead++;
  if (lead === parts.length) return { lead, trail: lead, all: true };
  let trail = 0;
  while (isNonStarter(parts[parts.length - 1 - trail]!)) trail++;
  return { lead, trail, all: false };
}

/**
 * `s.normalize("NFKC")` in time linear in `s`, whichever engine runs core. Canonical ordering
 * sorts each run of combining marks, and ICU4C's normaliser, which Node uses, sorts it in time
 * quadratic in the run's length: 200,000 characters of alternating marks took about 8 s in Node.
 * Firefox's own (ICU4X's `icu_normalizer`, through `js_normalize`) took 3 ms in Firefox 161, but
 * the bound should not rest on one engine's implementation. So `s` is first put in the
 * stream-safe text format of UAX #15 (section 13): a combining grapheme joiner goes before any
 * non-starter (a mark of combining class above 0) that would make a run longer than 30, counted
 * in the NFKD of each character as the format does. No real text has such a run, so other text normalises
 * exactly as before; in one that does, marks past the joiner no longer move before it or
 * compose with the starter before the run, which leaves them as visible marks.
 */
export function nfkc(s: string) {
  const seen = new Map<string, NonStarters>();
  const out: string[] = [];
  let from = 0;
  let run = 0;
  let at = 0;
  for (const c of s) {
    // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral: a shortcut only: nonStarters() of ASCII or U+0080 sets run to 0 too
    if (c < "\u0080") {
      run = 0;
    } else {
      let info = seen.get(c);
      // Stryker disable next-line ConditionalExpression: a cache only: nonStarters() gives the same answer each time
      if (info === undefined) {
        info = nonStarters(c);
        // Stryker disable next-line CallExpression: a cache only: nonStarters() gives the same answer each time
        seen.set(c, info);
      }
      if (run + info.lead > MAX_NON_STARTERS) {
        out.push(s.slice(from, at), CGJ);
        from = at;
        run = 0;
      }
      run = info.all ? run + info.lead : info.trail;
    }
    at += c.length;
  }
  out.push(s.slice(from));
  return out.join("").normalize("NFKC");
}

/**
 * Quote marks other than `"` (typographic, guillemets, full-width, CJK corner brackets) as
 * \u escapes: the purpose comes before Vimma's facts, and one of them could look like the end
 * of its quotes. Letters outside ASCII stay as they are.
 */
export const quoteLikes = (s: string) =>
  s.replace(
    /[\p{Pi}\p{Pf}\uFF02\uFF07\u2033\u2036\u3003\u300C-\u300F\u301D-\u301F]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
