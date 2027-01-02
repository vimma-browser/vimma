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
/** A value after a raw `=`: to the next raw separator, encoded ones included in it. */
const RAW_VALUE = /^[^\s&#;"'<>\x60]+/;
/** A value after an encoded `=`, inside another value: to the next separator, raw or encoded. */
const NESTED_VALUE = new RegExp(String.raw`^(?:(?!${ENCODED_STOP})[^\s&#?;"'<>\x60])+`, "i");

/** An authorization scheme and its credential (RFC 9110 token68), as headers and logs write it. */
const SCHEME = /\b(Bearer|Basic|Digest|Token|Negotiate)(\s+)([A-Za-z0-9\-._~+/%]+=*)/gi;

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
 * Where a quoted value that opened with `quote` after `escapes` backslashes ends in `s` from
 * `from`: at the same quote with no more backslashes before it than the opening had, or at the
 * end of the text. An escaped quote inside the value is passed over, so the value is never cut
 * short; a value whose end is unclear runs on, which hides more, never less.
 */
function quotedEnd(s: string, from: number, quote: string, escapes: number): number {
  for (let j = from; j < s.length; j++) {
    if (s[j] !== quote) continue;
    let r = 0;
    while (j - r - 1 >= from && s[j - r - 1] === "\\") r++;
    if (r <= escapes) return j - r;
  }
  return s.length;
}

/** The digits and separators a card number may go on with after a value ends. */
const CARD_GOES_ON = /^(?:[\s.\-/_,]{1,3}\p{Nd}+)+/u;

/**
 * How far past `to`, the end of a secret key's unquoted `value` in `s`, a card number whose first
 * digits end the value goes on. The card pass would find it whole, but no longer once the start
 * of it is redacted.
 */
function keyedTail(s: string, value: string, to: number): number {
  const rest = s.slice(to);
  // Only the end of the value is searched, so that the end-anchored pattern stays linear: a card
  // with its separators is fewer than 80 characters.
  const tail = /[\p{Nd}.\-/_]*$/u.exec(value.slice(-80))?.[0] ?? "";
  const more = /\p{Nd}/u.test(tail) ? CARD_GOES_ON.exec(rest) : null;
  if (!more) return 0;
  const joined = tail + more[0];
  let far = 0;
  for (const m of joined.matchAll(CARD)) {
    const past = m.index + m[0].length - tail.length;
    if (past > far && luhnCard(m[0])) far = past;
  }
  return far;
}

/** A separator after which a key or a parameter may begin inside an unquoted value. */
const NEXT_SEPARATOR = /[\s?&#|!(){}/:=]/;
/** A key's or a parameter's name, its `:` or `=` and the white space after it, at a position. */
const NEXT_NAME = /([^\s=&?#;"'<>\x60\\/,(){}:|!]{1,128}?)[ \t]*[:=][ \t]*/y;
/** A raw value, as RAW_VALUE reads it, at a position. */
const NEXT_RAW = /[^\s&#;"'<>\x60]*/y;
/** The rest of a line, at a position. */
const NEXT_LINE = /[^\r\n]*/y;

/**
 * How far an unquoted secret value in `s` from `from` to `to` runs on: past the value of each
 * secret key or parameter that begins inside it, at its start or after a separator
 * (`x?token: abc`, `pwd= token= abc`), as far as that value goes (a quoted one to its quote, a
 * header's to the end of its line). The value only grows, so everything the value itself held
 * stays hidden, and each character is looked at a bounded number of times.
 */
function nestedSecretEnd(s: string, from: number, to: number): number {
  let end = to;
  for (let i = from; i < end; i++) {
    if (i > from && !NEXT_SEPARATOR.test(s[i - 1] ?? "")) continue;
    NEXT_NAME.lastIndex = i;
    const m = NEXT_NAME.exec(s);
    if (!m || !isSecretName(m[1] ?? "")) continue;
    const at = Math.max(NEXT_NAME.lastIndex, end);
    const quote = s[NEXT_NAME.lastIndex];
    if (NEXT_NAME.lastIndex >= end && (quote === '"' || quote === "'")) {
      end = Math.min(s.length, quotedEnd(s, at + 1, quote, 0) + 1);
    } else if (HEADER_NAMES.has(plainName(m[1] ?? ""))) {
      NEXT_LINE.lastIndex = at;
      NEXT_LINE.exec(s);
      end = Math.max(end, NEXT_LINE.lastIndex);
    } else {
      NEXT_RAW.lastIndex = at;
      NEXT_RAW.exec(s);
      end = Math.max(end, NEXT_RAW.lastIndex);
    }
  }
  return end;
}

/**
 * The values of secret keys hidden: a quoted value whole; an unquoted one, after a colon and
 * white space, when it has at least six characters (so `code: 500` stays); an authorization or
 * cookie header to the end of its line or its quote.
 */
function redactKeyed(s: string): string {
  let out = "";
  let at = 0;
  KEY.lastIndex = 0;
  for (let m = KEY.exec(s); m; m = KEY.exec(s)) {
    const end = m.index + m[0].length;
    const name = m[2] ?? m[3] ?? "";
    if (!isSecretName(name)) continue;
    const rest = s.slice(end);
    const quoted = /^[ \t]*(\\*)(["'])/.exec(rest);
    let from: number;
    let to: number;
    if (quoted) {
      from = end + quoted[0].length;
      to = quotedEnd(s, from, quoted[2] ?? "", (quoted[1] ?? "").length);
    } else if (HEADER_NAMES.has(plainName(name))) {
      // Quotes included: a cookie's value may be quoted (RFC 6265).
      const value = /^[ \t]*([^\r\n]+)/.exec(rest);
      if (!value?.[1]) continue;
      from = end + value[0].length - value[1].length;
      to = from + value[1].length;
    } else {
      const value = /^([ \t]*)([^\s,;}\]"'<>]+)/.exec(rest);
      // A value already redacted stays as it is, so redacting twice gives what once gave.
      if (!value?.[2] || rest.startsWith(REDACTED, value[1]?.length)) continue;
      // A quoted key's value is a secret whatever its length (a number in logged JSON); so is
      // that of a name with a strong part (`key`, `cvv`, `otp`…); under a name only a weak part
      // makes secret, an unquoted value needs at least six characters, so `code: 500` stays.
      const quotedKey = m[3] === undefined;
      const plain = plainName(name);
      const strong = SECRET_NAMES.some((w) => !WEAK_PARTS.has(w) && plain.includes(w));
      if (!quotedKey && !strong && value[2].length < 6) continue;
      // Without a space after the colon, an unquoted key before a port (1 to 65535, then the
      // end, a path, a query, a fragment, a full stop or a closing bracket) is a host (`keys.example:8443/path`) or a scheme's
      // authority (`ws://keyserver:9000`); any other value after it is a secret's.
      const port = /^([1-9][0-9]{0,4})(?:[/?#.)]|$)/.exec(value[2]);
      if (
        !value[1] &&
        !quotedKey &&
        (name.includes(".") || s[m.index - 1] === "/") &&
        port &&
        Number(port[1]) <= 65535
      ) {
        continue;
      }
      from = end + value[0].length - value[2].length;
      to = from + value[2].length;
      to = nestedSecretEnd(s, from, to + keyedTail(s, value[2], to));
    }
    if (to <= from) continue;
    out += s.slice(at, from) + REDACTED;
    at = to;
    KEY.lastIndex = Math.max(to, end);
  }
  return out + s.slice(at);
}

/**
 * The values of secret parameters hidden: a quoted value whole; after a raw `=`, to the next raw
 * separator, so a value with encoded spaces or quotes is hidden whole; after an encoded `=`,
 * inside another value, to the next separator raw or encoded, so the outer value's other
 * parameters stay.
 */
function redactParams(s: string): string {
  let out = "";
  let at = 0;
  PARAM.lastIndex = 0;
  for (let m = PARAM.exec(s); m; m = PARAM.exec(s)) {
    const end = m.index + m[0].length;
    if (!isSecretName(m[1] ?? "")) continue;
    const rest = s.slice(end);
    const quoted = /^(\\*)(["'])/.exec(rest);
    let from = end;
    let to: number;
    if (quoted) {
      from = end + quoted[0].length;
      to = quotedEnd(s, from, quoted[2] ?? "", (quoted[1] ?? "").length);
    } else {
      const raw = (m[2] ?? "").trim() === "=";
      const value = (raw ? RAW_VALUE : NESTED_VALUE).exec(rest);
      to = end + (value?.[0].length ?? 0);
    }
    if (to <= from) continue;
    out += s.slice(at, from) + REDACTED;
    at = to;
    PARAM.lastIndex = to;
  }
  return out + s.slice(at);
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
  // after it), so the passes run again until nothing changes; twice is enough in practice, and
  // the bound keeps the work linear.
  for (let i = 0; i < 3; i++) {
    const next = redactOnce(s);
    if (next === s) break;
    s = next;
  }
  return s;
}

/** One run of redactSecrets' passes over text already made as an agent sees it. */
function redactOnce(text: string): string {
  let s = text;
  s = s.replace(USERINFO, (_, scheme: string) => `${scheme}${REDACTED}@`);
  // A credential of a letter or more of each case, a digit or a sign; or a long one of any.
  s = s.replace(SCHEME, (all, scheme: string, space: string, cred: string) =>
    cred.length >= 8 && (/[0-9A-Z._~+/=%-]/.test(cred) || cred.length >= 20)
      ? `${scheme}${space}${REDACTED}`
      : all,
  );
  s = s.replace(JWT, REDACTED).replace(KNOWN_KEYS, REDACTED);
  s = redactKeyed(s);
  s = redactParams(s);
  s = s.replace(CARD, (all) => (luhnCard(all) ? REDACTED : all));
  return s;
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
