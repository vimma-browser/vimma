/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What `vimma_console` hides of a page's messages and addresses (docs/specs/agent-browser-parity.md
// P9, behaviour 11; security.md M99). Its results go to the agent's model provider, and a token,
// a session id, a password or a card number in them would give access to the user's account. The
// match is by name and by shape, so a secret under another name, or of no known shape, passes:
// the result's untrusted-content note says what the text is. Everything here errs on the side of
// hiding: a value that only looks like a secret is hidden too.

import { agentUrl, cutTo, shown } from "./agent-keys.ts";

/** What a secret is replaced by. */
export const REDACTED = "[redacted]";

/**
 * A parameter or key whose name, as letters and digits only and in lower case, holds one of these
 * names a secret (P9: token, key, secret, password, auth, session, signature, code, and names that
 * contain them). `pass`, `sess` and `sig` stand for password, session and signature and the short
 * forms sites use for them (`passwd`, `PHPSESSID`, `sig` of a signed storage address); `pwd`,
 * `cookie`, `cred`, `jwt` and `otp` are the other names a login or a signed address carries, and
 * `cvv`, `cvc` and `csc` the security code beside a card number.
 */
export const SECRET_NAMES = Object.freeze([
  "token",
  "key",
  "secret",
  "pass",
  "pwd",
  "auth",
  "sess",
  "sig",
  "code",
  "cookie",
  "cred",
  "jwt",
  "otp",
  "cvv",
  "cvc",
  "csc",
]);

/** Headers whose whole value is a credential: hidden to the end of their line. */
const HEADER_NAMES = new Set(["authorization", "proxyauthorization", "cookie", "setcookie"]);

/** A code point by its number, or nothing for one that is none. */
const codePoint = (n: number) => (n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "");

/**
 * One layer of the encodings a name may be written in: percent-escapes (byte by byte: the secret
 * names are ASCII), `\uXXXX` and `\xXX` escapes of JavaScript and JSON, HTML character
 * references, and `+` for a space.
 */
const decodeOnce = (s: string) =>
  s
    .replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/&#([0-9]{1,7});/g, (_, d: string) => codePoint(parseInt(d, 10)))
    .replace(/%([0-9a-f]{2})/gi, (_, h: string) => codePoint(parseInt(h, 16)))
    .replace(/\+/g, " ");

/** A name as compared: decoded (at most four layers), NFKC, visible, letters and digits only. */
function plainName(name: string): string {
  let s = name;
  for (let i = 0; i < 4; i++) {
    const next = decodeOnce(s);
    if (next === s) break;
    s = next;
  }
  return shown(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** Whether a parameter or key named `name` holds a secret (P9). */
export function isSecretName(name: string): boolean {
  const plain = plainName(name);
  return SECRET_NAMES.some((w) => plain.includes(w));
}

// A `name=value` pair of a query, a fragment, a form body, a cookie string or a log line. `=` and
// the separators may come percent-encoded (once or more), as JavaScript or JSON escapes, or as
// HTML character references, so that an address inside another one's parameter is read too.
const EQUALS = String.raw`=|%(?:25)*3d|\\(?:u00|x)3d|&#0*61;|&#x0*3d;|&equals;`;
const ENCODED_STOP = String.raw`%(?:25)*(?:26|23|3f|3b|20|22|27|3c|3e|09|0a|0d)|\\(?:u00|x)(?:26|23|3f|3b|20|22|27|3c|3e)|\\["']`;
const PARAM = new RegExp(
  // A name starts after a separator, so each run of name characters is tried once.
  String.raw`(?<![^\s=&?#;"'<>\x60\\/,(){}:|!])([^\s=&?#;"'<>\x60\\/,(){}:|!]{1,256}?)([ \t]*(?:${EQUALS})[ \t]*)`,
  "gi",
);

/** An authorization scheme and its credential (RFC 9110 token68), as headers and logs write it. */
const SCHEME = /\b(Bearer|Basic|Digest|Token|Negotiate)(\s+)([A-Za-z0-9\-._~+/%]+=*)/gi;
/**
 * SCHEME with digits right before the scheme's name (a card number or an id written against it),
 * which a word boundary does not allow. A pattern of its own, as a match of one pattern passes over
 * the text it takes: `1Basic Basic abc` is the second `Basic` and its credential for SCHEME.
 */
const SCHEME_AFTER_DIGIT =
  /(?<=[0-9])(Bearer|Basic|Digest|Token|Negotiate)(\s+)([A-Za-z0-9\-._~+/%]+=*)/gi;

/**
 * A JSON Web Token, signed or encrypted, whole or cut short: its header is base64url JSON, which
 * always begins `eyJ`, and the parts after it are base64url separated by dots.
 */
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)*/g;

/**
 * A key and its colon: quoted (logged JSON, any characters up to its quote) or not (an object
 * literal, a header line).
 */
const KEY =
  /(?:(?<!\\)(\\*["'])([^"'\\\r\n]{1,128}?)\1|(?<![A-Za-z0-9_\-.$[\]%+])([A-Za-z0-9_\-.$[\]%+]{1,128}))[ \t]*:/g;

/**
 * 13 digits or more, of any script, with up to three spaces, dots, dashes, slashes, underscores
 * or commas between them; luhnCard decides whether a card number is among them.
 */
const CARD = /(?<!\p{Nd})\p{Nd}(?:[\s.\-/_,]{0,3}\p{Nd}){12,}(?!\p{Nd})/gu;
/** Name parts that also name what is not a secret (a status code, an author, a signature line). */
const WEAK_PARTS = new Set(["code", "auth", "sess", "sig"]);
const CARD_SEPARATORS = /[^\p{Nd}]+/u;

/** A user name and password in an address inside a message (M30 strips them from addresses). */
// A scheme starts only where no scheme character comes before it, and the user name holds no
// colon, so each colon is tried once: the match is linear in the text's length.
const USERINFO = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)([^\s/@"'<>?#:]*:[^\s/@"'<>?#]*)@/gi;

/**
 * Keys of well-known services by their own shape: AWS access keys, GitHub tokens, API secret
 * keys written `sk-`, Slack tokens and Google API keys.
 */
const KNOWN_KEYS =
  /\b(?:AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35})\b/g;

/** Whether `digits` pass the Luhn check every payment card number passes. */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * The ASCII digit of `c`, a decimal digit of any script (\p{Nd}): Unicode lays each script's
 * digits out as a run of ten from its zero, and NFKC already made the runs it folds ASCII.
 */
function asciiDigit(c: string): string {
  let cp = c.codePointAt(0) ?? 48;
  let k = 0;
  while (/\p{Nd}/u.test(String.fromCodePoint(cp - 1))) {
    cp--;
    k++;
  }
  return String(k % 10);
}

/**
 * The most digits joined to the start or the end of a group of more than four (a card's usual
 * block) that a card number is also looked for without: a security code is three or four digits.
 */
const CARD_JOINED = 4;

/**
 * Whether a CARD match holds a card number: 13 to 19 of its digits, beginning with a payment
 * card's first digit (2 to 6), pass the Luhn check, read from the start of a group (as written
 * between separators) to the end of a group, or anywhere in a group of more than 19 digits; so a
 * card written beside other digits (an expiry date, a security code, an id) is still found. In a
 * group of more than four digits, one end of the card may also lie up to four digits inside it,
 * for a card with other digits joined before or after it; not both ends, so that a long number is
 * not searched for a card in its middle.
 */
function luhnCard(match: string): boolean {
  const groups = match
    .split(CARD_SEPARATORS)
    .map((g) => Array.from(g, (c) => (c >= "0" && c <= "9" ? c : asciiDigit(c))).join(""));
  const digits = groups.join("");
  const starts = new Set<number>();
  const ends = new Set<number>();
  const joinedStarts = new Set<number>();
  const joinedEnds = new Set<number>();
  let at = 0;
  for (const g of groups) {
    const joined = g.length > 4 ? CARD_JOINED : 0;
    for (let k = 0; k <= g.length; k++) {
      if (k === 0 || g.length > 19) starts.add(at + k);
      if (k === g.length || g.length > 19) ends.add(at + k);
      if (k <= joined) joinedStarts.add(at + k);
      if (g.length - k <= joined) joinedEnds.add(at + k);
    }
    at += g.length;
  }
  for (let from = 0; from < digits.length; from++) {
    if (!/[2-6]/.test(digits[from] ?? "")) continue;
    for (let n = 13; n <= 19 && from + n <= digits.length; n++) {
      const to = from + n;
      const bounded =
        (starts.has(from) && (ends.has(to) || joinedEnds.has(to))) ||
        (joinedStarts.has(from) && ends.has(to));
      if (bounded && luhn(digits.slice(from, to))) return true;
    }
  }
  return false;
}

/**
 * Where a quoted value ends: at the same quote as opened it with no more backslashes before it
 * than the opening had, or at the end of the text. An escaped quote inside the value is passed
 * over, so the value is never cut short; a value whose end is unclear runs on, which hides more,
 * never less.
 *
 * The text's quotes are listed once, each with the backslashes before it, so a value steps over
 * quotes, not characters. The character before a value is its opening quote, so no run of
 * backslashes reaches back past the value's start. Two values with the same quote and the same
 * backslashes never overlap (the second's opening quote closes the first), and a quote that more
 * than `e` backslashes escape takes more than `e + 1` characters, so the values of a text step
 * over n log n quotes at most, however they nest.
 */
function quotedEnds(s: string): (from: number, quote: string, escapes: number) => number {
  const at: Record<string, number[]> = { '"': [], "'": [] };
  const runs: Record<string, number[]> = { '"': [], "'": [] };
  let run = 0;
  for (let j = 0; j < s.length; j++) {
    const c = s[j] ?? "";
    if (c === '"' || c === "'") {
      at[c]?.push(j);
      runs[c]?.push(run);
    }
    run = c === "\\" ? run + 1 : 0;
  }
  return (from, quote, escapes) => {
    const quotes = at[quote] ?? [];
    const before = runs[quote] ?? [];
    let lo = 0;
    let hi = quotes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((quotes[mid] ?? 0) < from) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo; k < quotes.length; k++) {
      const r = before[k] ?? 0;
      if (r <= escapes) return (quotes[k] ?? 0) - r;
    }
    return s.length;
  };
}

/**
 * Where a value that begins at a position ends: at the first stop after it, or at the end of the
 * text. `take` tells, at a position, how many characters the value takes there (0 at a stop) by
 * that position alone, never by where the value began; so a value that begins inside the last one
 * read ends where it did, and a chain of keys or parameters inside each other's values, read in
 * order, reads each character once.
 */
function valueEnds(s: string, take: (i: number) => number): (from: number) => number {
  let start = -1;
  let end = -1;
  return (from) => {
    if (start >= 0 && from >= start && from <= end) return end;
    let j = from;
    for (let n = j < s.length ? take(j) : 0; n > 0; n = j < s.length ? take(j) : 0) j += n;
    start = from;
    end = j;
    return j;
  };
}

/** What ends an unquoted value after a key's colon. */
const KEYED_STOP = /[\s,;}\]"'<>]/;

/**
 * An unquoted key's value at a position: no white space, comma, semicolon, closing brace, quote
 * or angle bracket. A closing bracket ends the value only when what follows its run of brackets
 * would (`[password: abc]` ends a list, `abc]def` is one value), and never when it closes an
 * earlier placeholder, so that no part of a value is left beside one.
 */
function keyedTake(s: string): (i: number) => number {
  return (i) => {
    const c = s[i] ?? "";
    if (c !== "]") return KEYED_STOP.test(c) ? 0 : 1;
    if (i >= REDACTED.length - 1 && s.startsWith(REDACTED, i - REDACTED.length + 1)) return 1;
    let k = i;
    while (s[k] === "]") k++;
    return k < s.length && !KEYED_STOP.test(s[k] ?? "") ? k - i : 0;
  };
}

/** White space or a quote, escaped or not, at a position: no host's port begins with either. */
const SPACE_OR_QUOTE = /[ \t]|\\*["']/y;
/**
 * A port at a position: 1 to 65535, then a path, a query or a fragment, or the end of the value,
 * with a full stop or a closing bracket before it (a sentence's or a bracket's end).
 */
const PORT = /([1-9][0-9]{0,4})(?:[/?#]|[.)]?(?=[\s,;}\]"'<>]|$))/y;
/** A quote, escaped or not, after white space, where a value begins. */
const OPENING_QUOTE = /[ \t]*(\\*)(["'])/y;
/** White space after a colon. */
const SPACES = /[ \t]*/y;

/** Where `re`, a sticky pattern, matches at `at` in `s`. */
function stickyAt(re: RegExp, s: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(s);
}

/** A part of a text to hide: from its start to its end. */
type Mark = (from: number, to: number) => void;

/**
 * A secret key found by KEY: where its colon ends; whether its name is quoted, a header's, has a
 * part that is a secret without a weak one beside it (WEAK_PARTS), and whether it may be a host.
 */
type SecretKey = {
  end: number;
  quotedKey: boolean;
  header: boolean;
  strong: boolean;
  host: boolean;
};

/**
 * Every secret key of `s`, those inside another key's value too: a key whose name lies inside
 * another's value has its own value marked.
 *
 * An unquoted key with a dot in its name or a `/` before it, and no space or quote after its
 * colon, may be a host (`keys.example:8443/path`) or a scheme's authority (`ws://keyserver:9000`).
 */
function secretKeys(s: string): SecretKey[] {
  const keys: SecretKey[] = [];
  KEY.lastIndex = 0;
  for (let m = KEY.exec(s); m; m = KEY.exec(s)) {
    const name = m[2] ?? m[3] ?? "";
    const plain = plainName(name);
    if (!SECRET_NAMES.some((w) => plain.includes(w))) continue;
    const end = m.index + m[0].length;
    const quotedKey = m[3] === undefined;
    const header = HEADER_NAMES.has(plain);
    const strong = SECRET_NAMES.some((w) => !WEAK_PARTS.has(w) && plain.includes(w));
    const host =
      !quotedKey &&
      !header &&
      !stickyAt(SPACE_OR_QUOTE, s, end) &&
      (name.includes(".") || s[m.index - 1] === "/");
    keys.push({ end, quotedKey, header, strong, host });
  }
  return keys;
}

/**
 * The values of secret keys that are no host marked: a quoted value whole; an unquoted one, after
 * a colon and white space, when it has at least six characters (so `code: 500` stays); an
 * authorization or cookie header to the end of its line or its quote.
 */
function markKeyed(
  s: string,
  keys: SecretKey[],
  mark: Mark,
  quotedEnd: ReturnType<typeof quotedEnds>,
): void {
  const unquotedEnd = valueEnds(s, keyedTake(s));
  const lineEnd = valueEnds(s, (i) => (s[i] === "\r" || s[i] === "\n" ? 0 : 1));
  for (const { end, quotedKey, header, strong, host } of keys) {
    if (host) continue;
    const quoted = stickyAt(OPENING_QUOTE, s, end);
    if (quoted) {
      const from = end + quoted[0].length;
      mark(from, quotedEnd(from, quoted[2] ?? "", (quoted[1] ?? "").length));
      continue;
    }
    const spaces = stickyAt(SPACES, s, end)?.[0].length ?? 0;
    const from = end + spaces;
    if (header) {
      // Quotes included: a cookie's value may be quoted (RFC 6265). White space alone after the
      // colon is the value, as the header's value is whatever follows the colon.
      const to = lineEnd(from);
      mark(to > from ? from : from - Math.min(spaces, 1), to);
      continue;
    }
    const to = unquotedEnd(from);
    // A value already redacted stays as it is, so redacting twice gives what once gave.
    if (s.slice(from, to) === REDACTED) continue;
    // A quoted key's value is a secret whatever its length (a number in logged JSON); so is that
    // of a name with a strong part (`key`, `cvv`, `otp`…); under a name only a weak part makes
    // secret, an unquoted value needs at least six characters, so `code: 500` stays.
    if (!quotedKey && !strong && to - from < 6) continue;
    mark(from, to);
  }
}

/**
 * The values of secret keys that may be hosts marked, unless they are a port (PORT), whatever
 * their length. Run after every other rule has marked the text: `hiddenEnd` gives, at a hidden
 * character, where its run of hidden characters ends. A value reads on over what is hidden, so
 * that no part of it is left beside a placeholder; and what is hidden where a port would be is no
 * port.
 */
function markHosts(s: string, keys: SecretKey[], mark: Mark, hiddenEnd: Int32Array): void {
  const take = keyedTake(s);
  const valueEnd = valueEnds(s, (i) => {
    const hidden = hiddenEnd[i] ?? 0;
    return hidden > i ? hidden - i : take(i);
  });
  for (const { end, host, strong } of keys) {
    if (!host) continue;
    const port = stickyAt(PORT, s, end);
    if (port && Number(port[1]) <= 65535) {
      // The port and the character after it, which PORT looked at, as the text shows them.
      const last = Math.min(PORT.lastIndex + 1, s.length);
      let shownPort = true;
      for (let i = end; i < last; i++) if ((hiddenEnd[i] ?? 0) > i) shownPort = false;
      if (shownPort) continue;
    }
    const to = valueEnd(end);
    if (s.slice(end, to) === REDACTED) continue;
    // Under a name only a weak part makes secret, a value needs six characters, as the text
    // shows it (a hidden run as its placeholder); counted only that far, so a chain of keys in
    // one value stays linear.
    let shown = 0;
    for (let i = end; i < to && shown < 6 && !strong; i = Math.max(i + 1, hiddenEnd[i] ?? 0)) {
      shown += (hiddenEnd[i] ?? 0) > i ? REDACTED.length : 1;
    }
    if (strong || shown >= 6) mark(end, to);
  }
}

/** What ends a value after a raw `=`: a raw separator. */
const RAW_STOP = /[\s&#;"'<>\x60]/;
/** What ends a value after an encoded `=`, inside another value: a separator, raw or encoded. */
const NESTED_STOP = /[\s&#?;"'<>\x60]/;
const ENCODED_STOP_AT = new RegExp(ENCODED_STOP, "iy");

/**
 * The values of secret parameters marked: a quoted value whole; after a raw `=`, to the next raw
 * separator, so a value with encoded spaces or quotes is hidden whole; after an encoded `=`,
 * inside another value, to the next separator raw or encoded, so the outer value's other
 * parameters stay. Every parameter is read, those inside another's value too. An unquoted value
 * reads on over what the rules before it hid (`hiddenEnd`, as markHosts has it).
 */
function markParams(
  s: string,
  mark: Mark,
  quotedEnd: ReturnType<typeof quotedEnds>,
  hiddenEnd: Int32Array,
): void {
  const over = (stop: (i: number) => boolean) => (i: number) => {
    const hidden = hiddenEnd[i] ?? 0;
    return hidden > i ? hidden - i : stop(i) ? 0 : 1;
  };
  const rawEnd = valueEnds(
    s,
    over((i) => RAW_STOP.test(s[i] ?? "")),
  );
  const nestedEnd = valueEnds(
    s,
    over((i) => NESTED_STOP.test(s[i] ?? "") || stickyAt(ENCODED_STOP_AT, s, i) !== null),
  );
  PARAM.lastIndex = 0;
  for (let m = PARAM.exec(s); m; m = PARAM.exec(s)) {
    const end = m.index + m[0].length;
    if (!isSecretName(m[1] ?? "")) continue;
    const quoted = /(\\*)(["'])/y;
    quoted.lastIndex = end;
    const q = quoted.exec(s);
    if (q) {
      const from = end + q[0].length;
      mark(from, quotedEnd(from, q[2] ?? "", (q[1] ?? "").length));
    } else {
      mark(end, ((m[2] ?? "").trim() === "=" ? rawEnd : nestedEnd)(end));
    }
  }
}

/**
 * `text` with every secret P9 names replaced by REDACTED: the value of a parameter or a key whose
 * name says it is a secret, an authorization or cookie header, a bearer or other authorization
 * credential, a JSON Web Token, and a payment card number. The text is first made as an agent
 * sees it (NFKC, without invisible characters), so a fullwidth or zero-width spelling cannot slip
 * past. Redacting twice gives what redacting once gave.
 */
export function redactSecrets(text: string): string {
  let s = shown(String(text ?? ""));
  // A placeholder can join what is around it into a new shape (a name before it, a word boundary
  // after it), so the rules run again until nothing changes; twice is enough in practice, and the
  // bound keeps the work linear.
  for (let i = 0; i < 3; i++) {
    const next = redactOnce(s);
    if (next === s) break;
    s = next;
  }
  return s;
}

/** A character a scheme may hold, which a scheme cannot follow (USERINFO). */
const SCHEME_CHAR = /[a-z0-9+.-]/i;
/** What ends a user name (USERINFO); a password ends at the same but a colon. */
const USER_STOP = /[\s/@"'<>?#:]/;

/**
 * USERINFO again, over what the other rules hid: a hidden character before a scheme ends the
 * word before it, and the user name and the password read on over hidden characters (a card
 * number in a password, a placeholder between a scheme and its `@`). Each scheme's user name and
 * password stop at its own `/` or the next scheme's, so each character is read once or twice.
 */
function markUserinfo(s: string, mark: Mark, hiddenEnd: Int32Array): void {
  const hidden = (i: number) => (hiddenEnd[i] ?? 0) > i;
  /** Where a run of characters that `stop` does not end, hidden ones included, ends. */
  const runEnd = (from: number, stop: RegExp) => {
    let j = from;
    while (j < s.length && (hidden(j) || !stop.test(s[j] ?? "")))
      j = hidden(j) ? (hiddenEnd[j] ?? 0) : j + 1;
    return j;
  };
  for (let p = 0; p < s.length; p++) {
    if (hidden(p) || (p > 0 && !hidden(p - 1) && SCHEME_CHAR.test(s[p - 1] ?? ""))) continue;
    if (!/[a-z]/i.test(s[p] ?? "")) continue;
    // The scheme as the text shows it: its run of scheme characters stops at a hidden one, and
    // the next start is looked for after it, so each character is read once.
    let j = p + 1;
    while (j < s.length && !hidden(j) && SCHEME_CHAR.test(s[j] ?? "")) j++;
    p = j - 1;
    if (!s.startsWith("://", j) || hidden(j) || hidden(j + 1) || hidden(j + 2)) continue;
    const from = j + 3;
    const user = runEnd(from, USER_STOP);
    if (s[user] !== ":" || hidden(user)) continue;
    const to = runEnd(user + 1, /[\s/@"'<>?#]/);
    if (s[to] === "@") mark(from, to);
  }
}

/**
 * One run of redactSecrets' rules over text already made as an agent sees it. Each rule marks
 * what it hides in the text as it came, not in what an earlier rule left, so no rule's
 * placeholder hides from another what it would have found; each run of marked characters is then
 * replaced by one REDACTED.
 */
function redactOnce(s: string): string {
  // How many marks begin at each position, less those that end there: a running sum above zero
  // is a hidden character.
  const depth = new Int32Array(s.length + 1);
  const mark: Mark = (from, to) => {
    if (to <= from) return;
    depth[from] = (depth[from] ?? 0) + 1;
    depth[to] = (depth[to] ?? 0) - 1;
  };
  for (const m of s.matchAll(USERINFO)) {
    const from = m.index + (m[1] ?? "").length;
    mark(from, from + (m[2] ?? "").length);
  }
  // A credential of a letter or more of each case, a digit or a sign; or a long one of any.
  for (const m of [...s.matchAll(SCHEME), ...s.matchAll(SCHEME_AFTER_DIGIT)]) {
    const cred = m[3] ?? "";
    if (cred.length >= 8 && (/[0-9A-Z._~+/=%-]/.test(cred) || cred.length >= 20)) {
      mark(m.index + m[0].length - cred.length, m.index + m[0].length);
    }
  }
  for (const re of [JWT, KNOWN_KEYS]) {
    for (const m of s.matchAll(re)) mark(m.index, m.index + m[0].length);
  }
  const quotedEnd = quotedEnds(s);
  const keys = secretKeys(s);
  markKeyed(s, keys, mark, quotedEnd);
  markParams(s, mark, quotedEnd, hiddenEnds(depth));
  for (const m of s.matchAll(CARD)) if (luhnCard(m[0])) mark(m.index, m.index + m[0].length);
  markUserinfo(s, mark, hiddenEnds(depth));
  markHosts(s, keys, mark, hiddenEnds(depth));
  let out = "";
  let at = 0;
  let hidden = 0;
  for (let i = 0; i <= s.length; i++) {
    const was = hidden;
    hidden += depth[i] ?? 0;
    if (was === 0 && hidden > 0) out += s.slice(at, i) + REDACTED;
    if (was > 0 && hidden === 0) at = i;
  }
  return out + s.slice(at);
}

/** At each hidden character (a running sum of `depth` above zero), where its hidden run ends. */
function hiddenEnds(depth: Int32Array): Int32Array {
  const ends = new Int32Array(depth.length);
  let hidden = 0;
  let start = -1;
  for (let i = 0; i < depth.length; i++) {
    const was = hidden;
    hidden += depth[i] ?? 0;
    if (was === 0 && hidden > 0) start = i;
    if (was > 0 && hidden === 0) ends.fill(i, start, i);
  }
  return ends;
}

/**
 * `cut` (a text cutTo may have cut, ending in its `…`) redacted again, its mark kept: NFKC would
 * spell the mark as three dots.
 */
function redactAgain(cut: string): string {
  const mark = cut.endsWith("…");
  return redactSecrets(mark ? cut.slice(0, -1) : cut) + (mark ? "…" : "");
}

/** A character a secret's value is written with, or an invisible one a page may pad it with. */
const SECRET_CHAR = /^(?:[\p{L}\p{N}\p{M}_.~+/=%-]|\p{Default_Ignorable_Code_Point})$/u;
/** A character between a card number's groups, or an invisible one. */
const CARD_CHAR = /^(?:[0-9 .-]|\p{Default_Ignorable_Code_Point})$/u;

/** The most visible characters dropCutTail drops from a word, and from card-like groups. */
const CUT_TAIL_WORD = 256;
const CUT_TAIL_CARD = 64;
const INVISIBLE = /^\p{Default_Ignorable_Code_Point}$/u;

/**
 * `cut`, a text cut short before it was made NFKC and stripped of invisible characters, without
 * the end of its last word (up to 256 visible characters) and the card-like digit groups before
 * it: a page can pad a secret with invisible characters so that the cut leaves only a part of
 * it, too short for its shape (a card's first digits, a bearer credential's first letters), at
 * what becomes the end. Invisible characters are dropped without counting, so padding cannot use
 * up the bound; a longer secret's part keeps its shape (a JWT's `eyJ`, a credential after its
 * scheme, a parameter's name) and is redacted by it. Scanned from the end, so the work is the
 * length of what is dropped.
 */
export function dropCutTail(cut: string): string {
  let i = cut.length;
  for (const [chars, most] of [
    [SECRET_CHAR, CUT_TAIL_WORD],
    [CARD_CHAR, CUT_TAIL_CARD],
  ] as const) {
    let seen = 0;
    while (i > 0 && chars.test(cut[i - 1] ?? "")) {
      if (!INVISIBLE.test(cut[i - 1] ?? "") && ++seen > most) break;
      i--;
    }
  }
  return cut.slice(0, i);
}

/**
 * `raw` redacted, then cut to `max` code points. Redacted before the cut, so a secret the cut
 * would split is hidden whole and no part of it stays; at most 4 × `max` code units are read,
 * which holds more than the cut keeps.
 */
export function redactCut(raw: unknown, max: number): string {
  const s = String(raw ?? "");
  const read = s.length > 4 * max ? dropCutTail(s.slice(0, 4 * max)) : s;
  const once = cutTo(redactSecrets(read), max);
  const twice = redactAgain(once);
  return twice === once ? once : cutTo(twice, max);
}

/**
 * An address as an agent may see it (agentUrl: no user name or password, cut to `max`), its
 * secrets redacted. A value cut short still has its name or its shape, so it is redacted as a
 * whole one is; a card number has neither, so a run of digits where agentUrl's read or its cut
 * ended is dropped. agentUrl drops invisible characters and white space after its read, so that
 * end may come up anywhere in the address it gives.
 */
export function redactUrl(raw: unknown, max: number): string {
  const s = String(raw ?? "");
  let url = agentUrl(s, max);
  const mark = url.endsWith("…");
  if (mark || s.length > 4 * max) {
    // Not the digits of a percent-escape (agentUrl ends a cut URL with an encoded `…`).
    const body = (mark ? url.slice(0, -1) : url).replace(
      /(?<!%[0-9a-f]?)[0-9](?:[ -]?[0-9])*$/i,
      "",
    );
    url = mark ? `${body}…` : body;
  }
  const again = redactAgain(url);
  return again === url ? url : cutTo(again, max);
}
