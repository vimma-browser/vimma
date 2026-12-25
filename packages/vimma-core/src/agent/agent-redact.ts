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
 * `cookie`, `cred`, `jwt` and `otp` are the other names a login or a signed address carries.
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

// A `name=value` pair of a query, a fragment, a form body or a cookie string. `=` and the
// separators may come percent-encoded (once or more), as JavaScript or JSON escapes, or as HTML
// character references, so that an address inside another one's parameter is read too. A value
// ends at any separator, raw or encoded, so a nested pair is matched on its own.
const EQUALS = String.raw`=|%(?:25)*3d|\\(?:u00|x)3d|&#0*61;|&#x0*3d;|&equals;`;
const ENCODED_STOP = String.raw`%(?:25)*(?:26|23|3f|3b|20|22|27|3c|3e|09|0a|0d)|\\(?:u00|x)(?:26|23|3f|3b|20|22|27|3c|3e)|\\["']`;
const PARAM = new RegExp(
  String.raw`([^\s=&?#;"'<>\x60\\/,(){}:|!]{1,128}?)(${EQUALS})((?:(?!${ENCODED_STOP})[^\s&#?;"'<>\x60])+)`,
  "gi",
);

/** An authorization scheme and its credential (RFC 9110 token68), as headers and logs write it. */
const SCHEME = /\b(Bearer|Basic|Digest|Token|Negotiate)(\s+)([A-Za-z0-9\-._~+/%]+=*)/gi;

/**
 * A JSON Web Token, signed or encrypted, whole or cut short: its header is base64url JSON, which
 * always begins `eyJ`, and the parts after it are base64url separated by dots.
 */
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)*/g;

/** A key, quoted or not, and its colon: logged JSON, an object literal, a header line. */
const KEY = /(\\*["'])?([A-Za-z0-9_\-.$[\]%+]{1,128})\1[ \t]*:/g;

/** 13 to 19 digits, single spaces or dashes between them, of a payment card's first digit. */
const CARD = /(?<![0-9])[2-6](?:[ -]?[0-9]){12,18}(?![0-9])/g;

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
    if (!isSecretName(m[2] ?? "")) continue;
    const rest = s.slice(end);
    const quoted = /^[ \t]*(\\*)(["'])/.exec(rest);
    let from: number;
    let to: number;
    if (quoted) {
      from = end + quoted[0].length;
      to = quotedEnd(s, from, quoted[2] ?? "", (quoted[1] ?? "").length);
    } else if (HEADER_NAMES.has(plainName(m[2] ?? ""))) {
      const value = /^[ \t]*([^\r\n"']*?)\\*(?=["'\r\n]|$)/.exec(rest);
      if (!value?.[1]) continue;
      from = end + value[0].indexOf(value[1]);
      to = from + value[1].length;
    } else {
      const value = /^[ \t]+([^\s,;}\]"'<>]{6,})/.exec(rest);
      if (!value?.[1]) continue;
      from = end + value[0].length - value[1].length;
      to = from + value[1].length;
    }
    if (to <= from) continue;
    out += s.slice(at, from) + REDACTED;
    at = to;
    KEY.lastIndex = Math.max(to, end);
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
  s = s.replace(SCHEME, (all, scheme: string, space: string, cred: string) =>
    cred.length >= 8 && /[0-9A-Z._~+/=%-]/.test(cred) ? `${scheme}${space}${REDACTED}` : all,
  );
  s = s.replace(JWT, REDACTED);
  s = redactKeyed(s);
  s = s.replace(PARAM, (all, name: string, eq: string) =>
    isSecretName(name) ? `${name}${eq}${REDACTED}` : all,
  );
  s = s.replace(CARD, (all) => (luhn(all.replace(/[ -]/g, "")) ? REDACTED : all));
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

/**
 * `raw` redacted, then cut to `max` code points. Redacted before the cut, so a secret the cut
 * would split is hidden whole and no part of it stays; at most 4 × `max` code units are read,
 * which holds more than the cut keeps.
 */
export function redactCut(raw: unknown, max: number): string {
  const s = String(raw ?? "");
  const once = cutTo(redactSecrets(s.slice(0, 4 * max)), max);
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
