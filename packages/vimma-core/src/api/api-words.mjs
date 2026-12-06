/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * How Vimma reads the words of a name, an id or a path (agent-apis behaviour 50), and the account
 * and method-override names of recorded-apis behaviour 37. A leaf: api-allowance.mjs, which offers
 * a write's standing allowance, and recorded-constants.mjs, the filter of the values a recording
 * keeps, both read names by them. Pure.
 */
/**
 * Words a recorded write's names must not hold for `m` (recorded-apis behaviour 37, decision 24):
 * its calls carry a session, which reaches the account's own sign-in, so one covered write with a
 * value the user did not see could set where a password reset goes. `e mail` is how wordsOf
 * splits `e-mail`.
 */
export const ACCOUNT_WORDS = Object.freeze([
  "password",
  "passwd",
  "pwd",
  "passcode",
  "email",
  "e mail",
  "phone",
  "mobile",
  "msisdn",
  "telephone",
  "tel",
  "mail",
  "login",
  "username",
  "pass",
  "pw",
  "otp",
  "mfa",
  "twofactor",
  "two factor",
  "user name",
  "totp",
]);
/**
 * The account name wordsOf cannot read, since it drops digits (`2fa` would be `fa`): at the start
 * of a word, or before its end or a capital (`enable2faForUser`), so that a hex id such as
 * `8c2fa1d0` is seldom one (one ending a group, `3f1c92fa-…`, still is: a question, not a gap).
 */
// Without the i flag, under which \p{Ll} would match a capital too.
export const ACCOUNT_RAW = /(?<![\p{L}\p{N}])2[fF][aA]|2[fF][aA](?![\p{Ll}\p{N}])/u;

/**
 * Names that make a server read a request as another method (`_method=DELETE` in Laravel and
 * Rails, the override headers as a field): such a write is never covered, so that `m` cannot
 * reach a DELETE (recorded-apis behaviour 37).
 */
export const METHOD_OVERRIDE = /^(?:_?method|x-http-method(?:-override)?|x-method-override)$/i;

/** The endings a word of a list is matched with (holds). */
const ENDINGS = Object.freeze([
  "",
  "s",
  "es",
  "d",
  "ed",
  "ing",
  "ings",
  "er",
  "ers",
  "ion",
  "ions",
  "ation",
  "ations",
  "al",
  "als",
  "ment",
  "ments",
  "able",
]);

/**
 * The words of an operation's id, path or summary: split at every character that is not a
 * letter and at every change of case (`addLabels`, `HTTPRequest`), folded to lower case.
 * @param {string} s
 */
export function wordsOf(s) {
  return s
    .normalize("NFKC")
    .replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu, " ")
    .split(/[^\p{L}\p{M}]+/u)
    .filter(Boolean)
    .map((w) => w.toLowerCase().replace(/ß/g, "ss"));
}

/**
 * Whether `word` is `stem` with one of the endings: a final `e` may go before it (`removal`,
 * `merging`), and a final consonant may double (`cancelled`, `transferred`).
 * @param {string} word @param {string} stem
 */
function hasStem(word, stem) {
  const roots = new Set([stem]);
  if (stem.endsWith("e")) roots.add(stem.slice(0, -1));
  const last = stem.at(-1) ?? "";
  if (/[bcdfgklmnprstvz]/.test(last)) roots.add(stem + last);
  for (const root of roots) {
    if (word.startsWith(root) && ENDINGS.includes(word.slice(root.length))) return true;
  }
  return false;
}

/**
 * Whether the words hold `phrase` (one or more words), its last word with an ending.
 * @param {readonly string[]} words @param {string} phrase
 */
export function holds(words, phrase) {
  const parts = wordsOf(phrase);
  const last = parts.length - 1;
  for (let i = 0; i + last < words.length; i++) {
    if (
      parts.every((p, k) =>
        k === last ? hasStem(/** @type {string} */ (words[i + k]), p) : words[i + k] === p,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A name a recorded service's `[defaults]` may hold (recorded-apis behaviour 59), and so the only
 * parameter names the filter of behaviour 57 keeps: one a shape could hold as a query parameter,
 * a field or a variable, with up to three bracketed parts (`filter[q]`); not `__proto__`, which
 * a plain object of parameters would take as its prototype rather than send.
 */
export const DEFAULT_NAME = /^(?!__proto__$)[A-Za-z_$][\w$-]{0,63}(?:\[[\w$-]{0,32}\]){0,3}$/;
