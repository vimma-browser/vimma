// The bounds of each rule of agent-redact.ts (docs/specs/agent-browser-parity.md P9, security.md
// M99): where a rule starts and stops hiding, pinned at the edge on each side. The rules
// themselves, with the forms they hide, are tested in agent-console-filters.test.ts.
import { describe, expect, test } from "vitest";
import {
  REDACTED,
  dropCutTail,
  isSecretName,
  redactCut,
  redactSecrets,
  redactUrl,
} from "../src/agent/agent-redact.ts";

const R = REDACTED;

describe("names", () => {
  test("a character reference past the last code point stands for nothing", () => {
    expect(isSecretName("to&#x110000;ken")).toBe(true);
    expect(redactSecrets('{"to&#1114112;ken": "abc"}')).toBe(`{"to&#1114112;ken": "${R}"}`);
  });

  test("the last code point is a character, so no escape runs across it", () => {
    expect(isSecretName("tok%&#x10ffff;45n")).toBe(false);
    expect(isSecretName("tok%45n")).toBe(true);
  });

  test("a name's JavaScript escapes are decoded, a `+` as a space", () => {
    expect(isSecretName("to\\u006ben")).toBe(true);
    expect(isSecretName("to\\x6ben")).toBe(true);
    expect(isSecretName("tok%+45n")).toBe(false);
  });

  test("a name is decoded four layers deep, which bounds the work on it", () => {
    expect(isSecretName("to%2525256ben")).toBe(true);
    expect(isSecretName("to%252525256ben")).toBe(false);
  });
});

describe("card numbers", () => {
  test("a card number in another script's digits is read digit by digit", () => {
    expect(redactSecrets("card ٤١١١ ١١١١ ١١١١ ١١١١ ok")).toBe(`card ${R} ok`);
  });

  test("a card number of nineteen digits is found at its full length", () => {
    // No shorter part of it passes the Luhn check.
    expect(redactSecrets("id 4444161622613203613 ok")).toBe(`id ${R} ok`);
  });
});

describe("keyed values", () => {
  test("an empty quoted value ends at its own closing quote", () => {
    const s = '{"password":"","user":"bob"}';
    expect(redactSecrets(s)).toBe(s);
  });

  test("a quoted value with no closing quote is hidden to the end of the text", () => {
    expect(redactSecrets('{"password": "hunter2')).toBe(`{"password": "${R}`);
  });

  test("a header's value ends at a carriage return", () => {
    expect(redactSecrets("Cookie: a=1\r\nnext")).toBe(`Cookie: ${R}\r\nnext`);
  });

  test("under a weak name, six characters make a value a secret", () => {
    expect(redactSecrets("auth: abcdef")).toBe(`auth: ${R}`);
    expect(redactSecrets("auth: abcde")).toBe("auth: abcde");
  });

  test("a host-like key counts a hidden part of its value at its placeholder's length", () => {
    // The user name and password hide `sig:pw`; `sig:` after a `/` is a host-like key, whose
    // value `pw@` is then a placeholder and `@`, past six characters, as a second pass reads it.
    expect(redactSecrets("see ws://sig:pw@ now")).toBe(`see ws://${R} now`);
  });
});

describe("parameters", () => {
  test("a value after an `=` with spaces around it ends only at a raw separator", () => {
    expect(redactSecrets("token = abc?def next")).toBe(`token = ${R} next`);
  });

  test("a parameter's value reads on over a key's value it begins in", () => {
    // `password:` hides `x?token=#a`; the parameter's value goes on to the space.
    expect(redactSecrets("password:x?token=#a}b c")).toBe(`password:${R} c`);
  });
});

describe("user names and passwords in addresses", () => {
  test("a user name that is a secret key's name is hidden with a card number after it", () => {
    expect(redactSecrets("https://apikey:4111 1111 1111 1111@host.example/")).toBe(`https://${R}`);
  });

  test("a scheme written against a credential is still read as a scheme", () => {
    expect(redactSecrets("Bearer abcdefgh1.https://user:hunter2@host.example/")).toBe(
      `Bearer ${R}://${R}@host.example/`,
    );
  });
});

describe("authorization schemes", () => {
  test("a credential of eight characters is hidden, a shorter word stays", () => {
    expect(redactSecrets("Bearer Abcd1234")).toBe(`Bearer ${R}`);
    expect(redactSecrets("see Basic Example")).toBe("see Basic Example");
  });

  test("a credential of twenty lower-case letters is hidden", () => {
    expect(redactSecrets("Bearer abcdefghijklmnopqrst")).toBe(`Bearer ${R}`);
  });
});

describe("no text", () => {
  test("a missing text or address gives an empty one", () => {
    expect(redactSecrets(null as unknown as string)).toBe("");
    expect(redactUrl(null, 512)).toBe("");
  });
});

describe("cuts", () => {
  test("invisible characters in a cut's last word do not count against its bound", () => {
    expect(dropCutTail(`hello a\u200b\u200b${"a".repeat(255)}`)).toBe("hello");
  });

  test("a text of exactly four times the cut is read whole", () => {
    const raw = `hi${"\u200b".repeat(35)} ab`;
    expect(raw).toHaveLength(40);
    expect(redactCut(raw, 10)).toBe("hi ab");
  });

  test("an address read to its end keeps the digits it ends with", () => {
    // 4 × max code units, all read: agentUrl drops the invisible ones and cuts nothing.
    const head = "https://a.example/";
    const raw = `${head}${"\u200b".repeat(160 - head.length - 3)}123`;
    expect(raw).toHaveLength(160);
    expect(redactUrl(raw, 40)).toBe("https://a.example/123");
  });

  test("a cut address drops the run of digits it ends with, separators and all", () => {
    const tail = "b".repeat(100);
    expect(redactUrl(`https://a.example/v1x2${tail}`, 23)).toBe("https://a.example/v1x…");
    expect(redactUrl(`https://a.example/n=12-34${tail}`, 26)).toBe("https://a.example/n=…");
  });

  test("a cut address keeps a percent-escape it ends with", () => {
    expect(redactUrl(`https://a.example/p?q=%41${"a".repeat(100)}`, 26)).toBe(
      "https://a.example/p?q=%41…",
    );
  });
});
