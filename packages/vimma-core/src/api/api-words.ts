/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * How Vimma reads the words of a name, an id or a path (agent-apis behaviour 50), the account
 * and method-override names of recorded-apis behaviour 37, and the names of a search's words
 * (recorded-apis decision 51). A leaf: api-allowance.ts, which offers a write's standing
 * allowance, recorded-constants.ts, the filter of the values a recording keeps, and the code that
 * sends a recorded service's `[defaults]` all read names by them. Pure.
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
 * Format characters (zero-width space and joiners, soft hyphen, word joiner, byte order mark,
 * bidirectional controls, tags), the other characters Unicode marks as ignorable (variation
 * selectors, the combining grapheme joiner, Hangul fillers) and the control characters that are
 * not white space: they draw nothing, and a server may drop them, or read them as a break
 * between words.
 */
const INVISIBLE = /(?!\p{White_Space})[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

/** `s` without INVISIBLE's characters; white space stays, as it parts words. */
export const withoutInvisible = (s: string) => s.replace(INVISIBLE, "");

/** Whether `s` holds ACCOUNT_RAW's name, read both ways, as wordsOf reads invisible characters. */
export const accountRaw = (s: string) =>
  ACCOUNT_RAW.test(s) || ACCOUNT_RAW.test(withoutInvisible(s));

/** The words of `s`, already NFKC, as wordsOf splits and folds them. */
function split(s: string) {
  return (
    s
      .replace(/\u0130/g, "I")
      .replace(/(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})/gu, " ")
      .split(/[^\p{L}\p{M}]/u)
      .filter(Boolean)
      // A capital `ẞ` upper-cases to itself and lower-cases to `ß`.
      .map((w) => w.toUpperCase().toLowerCase().replace(/ß/g, "ss"))
  );
}

/**
 * The words of an operation's id, path or summary: split at every character that is not a
 * letter and at every change of case (`addLabels`, `HTTPRequest`), each in both case folds as
 * one: upper case then lower case, `ß` as `ss`, a letter whose full lower case is not its simple
 * one taken in its simple mapping first, so that a word reads as its lower-case and its
 * upper-case forms both do. A word is split at each capital letter, so words are matched as
 * whole camelCase parts: a capital inside a word (`myOrdErs`) parts it.
 * Text with an invisible character (INVISIBLE) is read both ways, as a list check that withholds
 * on a word must: without it (`myOr\u200Bders` holds `orders`), then, after an empty word that
 * keeps a phrase from forming across the two, with it as a break (`pay\u200Border` holds `pay`).
 * A check that a word makes less strict reads wordsApart instead.
 */
export function wordsOf(s: string) {
  const text = s.normalize("NFKC");
  const plain = withoutInvisible(text);
  return plain === text ? split(text) : [...split(plain), "", ...split(text)];
}

/**
 * The words of `s` with each invisible character a break between words, one reading only: for
 * a check that a word found makes less strict (a search, a value kept), which reading both ways
 * would loosen.
 */
export const wordsApart = (s: string) => split(s.normalize("NFKC"));

/**
 * Whether `word` is `stem` with one of the endings: a final `e` may go before it (`removal`,
 * `merging`), and a final consonant may double (`cancelled`, `transferred`).
 */
function hasStem(word: string, stem: string) {
  const roots = new Set([stem]);
  if (stem.endsWith("e")) roots.add(stem.slice(0, -1));
  // Stryker disable next-line StringLiteral: a stem comes from wordsOf, which keeps no empty word
  const last = stem.at(-1) ?? "";
  if (/[bcdfgklmnprstvz]/.test(last)) roots.add(stem + last);
  for (const root of roots) {
    if (word.startsWith(root) && ENDINGS.includes(word.slice(root.length))) return true;
  }
  return false;
}

/**
 * Whether the words hold `phrase` (one or more words), its last word with an ending.
 */
export function holds(words: readonly string[], phrase: string) {
  const parts = wordsOf(phrase);
  const last = parts.length - 1;
  for (let i = 0; i + last < words.length; i++) {
    if (parts.every((p, k) => (k === last ? hasStem(words[i + k]!, p) : words[i + k] === p))) {
      return true;
    }
  }
  return false;
}

/**
 * The words that make a search (recorded-apis behaviour 68), matched whole in the last literal
 * segment of a path: `product-search` and `autocomplete` hold one; `filters`, `searches` and
 * `suggestions`, the usual names of a collection a POST adds to, and `research` do not.
 */
const SEARCH_WORDS = Object.freeze([
  "search",
  "autocomplete",
  "suggest",
  "lookup",
  "query",
  "find",
  "filter",
]);

/**
 * Whether a path's last literal segment names a search (behaviour 68), as recorded-propose.ts
 * isPostSearch reads it.
 * @param literal  the last literal segment
 */
export function searchSegment(literal: string) {
  const words = wordsApart(literal);
  return SEARCH_WORDS.some((word) => words.includes(word));
}

/**
 * A name a recorded service's `[defaults]` may hold (recorded-apis behaviour 59), and so the only
 * parameter names the filter of behaviour 57 keeps: one a shape could hold as a query parameter,
 * a field or a variable, with up to three bracketed parts (`filter[q]`).
 */
export const DEFAULT_NAME = /^[A-Za-z_$][\w$-]{0,63}(?:\[[\w$-]{0,32}\]){0,3}$/;

/**
 * The short names sites give a search's words (`q`, WordPress's `s`, `k`, `kw`, Baidu's `wd`,
 * eBay's `_nkw`, Endeca's `Ntt`, and short forms of query and keyword), matched as a whole part
 * of the name (searchParts), since as part of a word they are part of many names by chance.
 */
const SEARCH_SHORT = Object.freeze([
  "q",
  "s",
  "k",
  "kw",
  "wd",
  "nkw",
  "ntt",
  "kwd",
  "kws",
  "qs",
  "qry",
]);
/** The words of a search's words' name, matched as holds matches them (recorded-apis decision 51). */
const SEARCH_NAME_WORDS = Object.freeze([
  "search",
  "query",
  "queries",
  "keyword",
  "term",
  "text",
  "phrase",
  "find",
  "lookup",
  "suggest",
  "autocomplete",
]);
/**
 * Those matched anywhere in a name's letters as well, since sites write `searchterm` and
 * `querystring` as often as `searchTerm`: the words of five letters or more, none of which is
 * part of a common name by chance. `term` and `text` are (`determined`, `context`), and so is
 * `find`, so the three are matched as words only.
 */
const SEARCH_INSIDE = Object.freeze([
  "search",
  "query",
  "queries",
  "keyword",
  "phrase",
  "lookup",
  "suggest",
  "autocomplete",
]);
/**
 * Last words that name a setting of a search, not its words (`searchType`, `queryId`,
 * `textFormat`): such a name is the site's, and its value may be a constant a call needs. Those
 * of four letters or more also end a name written without a break (`searchtype`).
 */
const SEARCH_QUALIFIERS = Object.freeze([
  "id",
  "ids",
  "type",
  "types",
  "mode",
  "format",
  "hash",
  "scope",
  "version",
  "enabled",
  "count",
  "field",
  "fields",
  "page",
  "size",
  "limit",
  "offset",
  "sort",
  "order",
  "index",
]);

/**
 * A name's parts as the short names are matched: split at every character that is neither a
 * letter nor a digit and at every change of case, folded to lower case, digits kept, so that
 * `filter[q]` holds `q` and `k8s` and `s3Bucket` hold no short name.
 */
function searchParts(name: string) {
  return (
    name
      .replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, " ")
      // An empty part is no short name.
      .split(/[^A-Za-z0-9]/)
      .map((p) => p.toLowerCase())
  );
}

/**
 * Whether a parameter's name, in any case, reads as the name of a search's words (recorded-apis
 * behaviour 57 and decision 51): a search's words are the person's, so the same word searched
 * three times is never a value the site sends every time, and a call never sends one the agent
 * left out. A query parameter, a top-level body field or a GraphQL variable alike, and a bracketed
 * part too (`filter[q]`); not a name whose last word names a setting of the search.
 */
export function searchName(name: string) {
  return searchNameOf(name, wordsOf(name));
}

/**
 * searchName with each invisible character a break (wordsApart), for a check that a search's
 * name makes less strict.
 */
export const searchNameApart = (name: string) => searchNameOf(name, wordsApart(name));

/** searchName of a name whose words are read already. */
function searchNameOf(name: string, words: readonly string[]) {
  const letters = name.toLowerCase().replace(/[^a-z]/g, "");
  // Stryker disable next-line StringLiteral: "" and the mutant's text: no qualifier, no "able" end
  const last = words.at(-1) ?? "";
  if (
    SEARCH_QUALIFIERS.includes(last) ||
    last.endsWith("able") ||
    SEARCH_QUALIFIERS.some((q) => q.length >= 4 && letters.endsWith(q))
  ) {
    return false;
  }
  if (searchParts(name).some((p) => SEARCH_SHORT.includes(p))) return true;
  if (SEARCH_NAME_WORDS.some((w) => holds(words, w))) return true;
  return SEARCH_INSIDE.some((w) => letters.includes(w));
}
