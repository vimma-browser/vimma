// docs/specs/agent-browser-parity.md, delivery 5 (behaviour 11, P9): `vimma_console` takes
// `pattern`, `limit` and `levels`, and every value it returns is redacted: a query parameter
// whose name says it is a secret, a bearer or basic credential, a JSON Web Token, a cookie or
// authorization header, a keyed secret in logged JSON, and a payment card number, also when
// encoded, nested, split by a cut or looked for with a pattern.
import { describe, expect, test } from "vitest";
import {
  AGENT_CONSOLE,
  CONSOLE_LEVELS,
  consoleArgsText,
  consoleLists,
  newestConsoleEntries,
  parseConsoleEntry,
} from "../src/agent/agent-act.ts";
import { REDACTED, redactCut, redactSecrets, redactUrl } from "../src/agent/agent-redact.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { LINEAR_GROWTH, budget, flat, growth } from "./budget.ts";
import type { ConsoleEntry, RequestEntry } from "../src/agent/agent-act.ts";

const R = REDACTED;

describe("redaction by a parameter's name (P9)", () => {
  // P9's names, and names that contain them.
  const names = [
    "token",
    "access_token",
    "refresh_token",
    "key",
    "api_key",
    "apiKey",
    "secret",
    "client_secret",
    "password",
    "passwd",
    "pwd",
    "auth",
    "authorization",
    "session",
    "sessionid",
    "PHPSESSID",
    "JSESSIONID",
    "signature",
    "X-Amz-Signature",
    "sig",
    "code",
    "otp",
    "jwt",
    "credential",
    "TOKEN",
  ];

  test.each(names)("?%s=… loses its value, other parameters stay", (name) => {
    expect(redactSecrets(`https://api.example/v1?${name}=s3cr3tValue&page=2`)).toBe(
      `https://api.example/v1?${name}=${R}&page=2`,
    );
    expect(redactSecrets(`https://api.example/v1?page=2&${name}=s3cr3tValue`)).toBe(
      `https://api.example/v1?page=2&${name}=${R}`,
    );
  });

  test("in a fragment, a cookie string, a form body and a message", () => {
    expect(redactSecrets("https://app.example/cb#access_token=abc123&state=xyz")).toBe(
      `https://app.example/cb#access_token=${R}&state=xyz`,
    );
    expect(redactSecrets("sessionid=abc123; theme=dark")).toBe(`sessionid=${R}; theme=dark`);
    expect(redactSecrets("user=ann&password=hunter2")).toBe(`user=ann&password=${R}`);
    expect(redactSecrets("login failed with token=abc123 for ann")).toBe(
      `login failed with token=${R} for ann`,
    );
    expect(redactSecrets("user[password]=hunter2&user[name]=ann")).toBe(
      `user[password]=${R}&user[name]=ann`,
    );
    expect(redactSecrets("https://a.example/;jsessionid=AB12CD")).toBe(
      `https://a.example/;jsessionid=${R}`,
    );
  });

  test("a name or separator written in another encoding is still read", () => {
    const cases: [string, string][] = [
      ["?%74oken=abc123", `?%74oken=${R}`],
      ["?acc%65ss_token=abc123", `?acc%65ss_token=${R}`],
      ["?%2574oken=abc123", `?%2574oken=${R}`],
      ["?password%3Dhunter2", `?password%3D${R}`],
      ["?password%253Dhunter2", `?password%253D${R}`],
      ["token\\u003dabc123", `token\\u003d${R}`],
      ["token\\x3dabc123", `token\\x3d${R}`],
      ["token&#61;abc123", `token&#61;${R}`],
      ["token&#x3D;abc123", `token&#x3D;${R}`],
      ["a=1&amp;token=abc123", `a=1&amp;token=${R}`],
      ["api+key=abc123", `api+key=${R}`],
      ["auth.token=abc123", `auth.token=${R}`],
    ];
    for (const [raw, want] of cases) expect(redactSecrets(raw), raw).toBe(want);
    // Compatibility and invisible characters are normalised first (NFKC, as every agent text).
    expect(redactSecrets("ｔｏｋｅｎ=abc123")).toBe(`token=${R}`);
    expect(redactSecrets("to\u200bken=abc123")).toBe(`token=${R}`);
    expect(redactSecrets("token\u200b=abc123")).toBe(`token=${R}`);
  });

  test("an address inside a parameter, encoded once or twice, loses its secrets", () => {
    const once = "?next=https%3A%2F%2Fa.example%2Fcb%3Fcode%3Dxyz789%26state%3D1";
    expect(redactSecrets(once)).toBe(
      `?next=https%3A%2F%2Fa.example%2Fcb%3Fcode%3D${R}%26state%3D1`,
    );
    const twice = "?r=https%253A%252F%252Fa.example%252Fcb%253Fcode%253Dxyz789%2526s%253D1";
    expect(redactSecrets(twice)).not.toContain("xyz789");
    const plain = "?next=/cb?code=xyz789&state=1";
    expect(redactSecrets(plain)).toBe(`?next=/cb?code=${R}&state=1`);
  });
});

describe("redaction by shape (P9)", () => {
  test("a bearer or basic credential", () => {
    expect(redactSecrets("sending Bearer abcDEF123456.x-y_z to the API")).toBe(
      `sending Bearer ${R} to the API`,
    );
    expect(redactSecrets("Basic dXNlcjpwYXNzd29yZA==")).toBe(`Basic ${R}`);
    expect(redactSecrets("bearer AbC123456789")).toBe(`bearer ${R}`);
  });

  test("an authorization or cookie header, to the end of its line", () => {
    expect(redactSecrets("Authorization: Bearer abc.DEF-123_xyz\nnext line")).toBe(
      `Authorization: ${R}\nnext line`,
    );
    expect(redactSecrets("Cookie: a=1; b=2")).toBe(`Cookie: ${R}`);
    expect(redactSecrets("set-cookie: id=a3fWa; Path=/; Secure")).toBe(`set-cookie: ${R}`);
    expect(redactSecrets('headers {"Authorization": "Token 9f8e7d6c5b"} sent')).toBe(
      `headers {"Authorization": "${R}"} sent`,
    );
  });

  test("a JSON Web Token, whole, in an address or cut short", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.SflKxwRJSMeKKF2QT4fwpM";
    expect(redactSecrets(`token is ${jwt}!`)).toBe(`token is ${R}!`);
    expect(redactSecrets(`https://x.example/verify/${jwt}/done`)).toBe(
      `https://x.example/verify/${R}/done`,
    );
    expect(redactSecrets("eyJhbGciOiJIUzI1NiJ9.eyJzdW")).toBe(R);
    expect(redactSecrets("eyJhbGciOiJIUzI1NiJ9")).toBe(R);
  });

  test("a secret under a secret key in logged JSON or an object literal", () => {
    expect(redactSecrets('{"password":"hunter2","user":"ann"}')).toBe(
      `{"password":"${R}","user":"ann"}`,
    );
    expect(redactSecrets('{\\"apiKey\\":\\"k-123\\",\\"n\\":1}')).toBe(
      `{\\"apiKey\\":\\"${R}\\",\\"n\\":1}`,
    );
    expect(redactSecrets("{'token': 'abc123'}")).toBe(`{'token': '${R}'}`);
    expect(redactSecrets('password: "two words"')).toBe(`password: "${R}"`);
    expect(redactSecrets("secret: abcdef123")).toBe(`secret: ${R}`);
    // An escaped quote inside the value does not end it early.
    expect(redactSecrets('{"password":"a\\"b c","n":1}')).not.toContain("b c");
  });

  test("a payment card number that passes the Luhn check", () => {
    expect(redactSecrets("card 4111 1111 1111 1111 declined")).toBe(`card ${R} declined`);
    expect(redactSecrets("4111-1111-1111-1111")).toBe(R);
    expect(redactSecrets("pan=4111111111111111")).toBe(`pan=${R}`);
    expect(redactSecrets("amex 378282246310005")).toBe(`amex ${R}`);
    expect(redactSecrets("５５５５５５５５５５５５４４４４")).toBe(R);
  });

  test("what is no secret passes unchanged", () => {
    for (const s of [
      "https://shop.example/search?q=oat+drink&page=2",
      "https://cdn.example/app.js?v=3",
      "TypeError: x is undefined",
      "Failed to load resource: the server responded with a status of 404",
      "GET /api/items 500",
      "Basic authentication required",
      "Bearer token missing",
      "order 4111111111111112 is not a card",
      "id 1234567890123456789",
      "Error code: 500",
      "token=",
    ]) {
      expect(redactSecrets(s), s).toBe(s);
    }
  });

  test("redacting twice changes nothing more", () => {
    for (const s of [
      "?access_token=abc&x=1",
      "Authorization: Bearer abcDEF123456",
      '{"password":"hunter2"}',
      "card 4111 1111 1111 1111",
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc",
    ]) {
      expect(redactSecrets(redactSecrets(s)), s).toBe(redactSecrets(s));
    }
  });
});

describe("redaction of forms a fresh review found passing", () => {
  test("a card number beside other digits or with other separators", () => {
    expect(redactSecrets("card 4111 1111 1111 1111 123")).not.toContain("4111");
    expect(redactSecrets("pay 4111111111111111 12/27")).not.toContain("4111");
    expect(redactSecrets("4111.1111.1111.1111")).toBe(R);
    expect(redactSecrets("4111  1111  1111  1111")).toBe(R);
    expect(redactSecrets("card=4111111111111111&cvv=123&cvc=456&csc=789")).toBe(
      `card=${R}&cvv=${R}&cvc=${R}&csc=${R}`,
    );
  });

  test("a quoted value, spaces around =, and a value with encoded separators", () => {
    expect(redactSecrets('token="abcdef123"')).toBe(`token="${R}"`);
    expect(redactSecrets("password='hunter22' AND 1")).toBe(`password='${R}' AND 1`);
    expect(redactSecrets("token = abc123")).toBe(`token = ${R}`);
    expect(redactSecrets("token= abc123")).toBe(`token= ${R}`);
    expect(redactSecrets("password=hunter%20two%20secret&x=1")).toBe(`password=${R}&x=1`);
  });

  test("a header with a quoted value or without a space, and a quoted key with a space", () => {
    expect(redactSecrets('Cookie: SID="abc123xyz"; b=2')).toBe(`Cookie: ${R}`);
    expect(redactSecrets("X-Auth-Token:abcdef12345")).toBe(`X-Auth-Token:${R}`);
    const header = "X-Auth-Token:abcdef12345 then https://ann:p4ss@db.example/x";
    expect(redactSecrets(redactSecrets(header))).toBe(redactSecrets(header));
    expect(redactCut(header, 1000)).toBe(`X-Auth-Token:${R} then https://${R}@db.example/x`);
    expect(redactSecrets("token\uff1aabcdef12")).toBe(`token:${R}`);
    expect(redactSecrets('{"api token": "s3cr3t"}')).toBe(`{"api token": "${R}"}`);
    // A host and its port stay.
    expect(redactSecrets("https://monkey.example:8443/path")).toBe(
      "https://monkey.example:8443/path",
    );
  });

  test("a user name and password in an address inside a message", () => {
    expect(redactSecrets("fetching https://ann:p4ss@example.com/x")).toBe(
      `fetching https://${R}@example.com/x`,
    );
  });

  // Fabricated keys, joined at run time because secret scanners flag literal key shapes.
  const AWS_KEY = "AKIA" + "IOSFODNN7EXAMPLE";
  const SLACK_TOKEN = "xoxb" + "-1234567890-abcdefghij";
  const KEYS = [
    AWS_KEY,
    "ghp" + "_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789",
    "sk" + "-proj-aBcDeFgHiJkLmNoPqRsT12345",
    SLACK_TOKEN,
    "AIza" + "SyA" + "1234567890" + "abcdefghijklmnopqrstuv",
  ];

  test("a lower-case bearer credential, and well-known key formats", () => {
    expect(redactSecrets("Bearer abcdefghijklmnopqrstuvwx")).toBe(`Bearer ${R}`);
    for (const key of KEYS) {
      expect(redactSecrets(`found ${key} here`), key).toBe(`found ${R} here`);
    }
  });

  test("each of these is redacted once and for all", () => {
    for (const text of [
      "card 4111 1111 1111 1111 123",
      "pay 4111111111111111 12/27 cvv=731",
      `token="abcdef123" password='hunter22' token = abc123`,
      'Cookie: SID="abc123xyz"; b=2',
      "X-Auth-Token:abcdef12345 token\uff1aabcdef12",
      '{"api token": "s3cr3t"}',
      "https://ann:p4ss@example.com/x Bearer abcdefghijklmnopqrstuvwx",
      `${AWS_KEY} ${SLACK_TOKEN}`,
      "password=hunter%20two%20secret&x=1",
    ]) {
      const once = redactSecrets(text);
      expect(redactSecrets(once), text).toBe(once);
    }
  });

  test("an address-like run of colons is redacted in bounded time", () => {
    const text = `${"a.".repeat(1000)}a://${":".repeat(1996)}`;
    const started = Date.now();
    for (let i = 0; i < 20; i++) redactCut(text, 1000);
    expect(Date.now() - started).toBeLessThan(budget(1000));
    expect(redactSecrets("redis://:s3cret@cache.example/0")).toBe(`redis://${R}@cache.example/0`);
    expect(redactSecrets("postgres://admin:hu:nter2@db")).toBe(`postgres://${R}@db`);
  });

  test("a number under a secret key, and a short security code", () => {
    expect(redactSecrets('{"cvv":123}')).toBe(`{"cvv":${R}}`);
    expect(redactSecrets('{"otp": 123456}')).toBe(`{"otp": ${R}}`);
    expect(redactSecrets('{"sessionId":1234567890}')).toBe(`{"sessionId":${R}}`);
    expect(redactSecrets("cvv: 123")).toBe(`cvv: ${R}`);
    expect(redactSecrets("cvv:123")).toBe(`cvv:${R}`);
    expect(redactSecrets("{api_key: 12345}")).toBe(`{api_key: ${R}}`);
    // A status code under a name that is not a secret's stays.
    expect(redactSecrets("Error code: 500")).toBe("Error code: 500");
  });

  test("a card number with other separators, other digits, or digits after it", () => {
    for (const card of [
      "4111/1111/1111/1111",
      "4111_1111_1111_1111",
      "4111,1111,1111,1111",
      "4111\t1111\t1111\t1111",
      "4111 - 1111 - 1111 - 1111",
      `\u0664\u0661\u0661\u0661${"\u0661".repeat(12)}`,
      "411111111111111112345",
    ]) {
      expect(redactSecrets(`card ${card} ok`), card).not.toMatch(/4111|\u0664\u0661/);
    }
  });

  test("invisible padding before a cut cannot leave part of a secret", () => {
    const card = redactCut(`${"\u200b".repeat(3990)}4111111111111111`, 1000);
    expect(card).not.toMatch(/4111/);
    const bearer = redactCut(`${"\u200b".repeat(3985)}Bearer abcDEF123456789`, 1000);
    expect(bearer).not.toMatch(/abcD/);
    const glued = redactCut(`${"y".repeat(3990)}4111111111111111`, 1000);
    expect(glued).not.toMatch(/4111/);
    const spaced = redactCut(`${"y ".repeat(1993)}4111 1111 1111 1111`, 1000);
    expect(spaced).not.toMatch(/4111/);
    const args = redactCut(consoleArgsText([`${"\u200b".repeat(1990)}4111111111111111`]), 1000);
    expect(args).not.toMatch(/4111/);
  });

  test("a page that logs a great deal is redacted in bounded time", () => {
    const started = Date.now();
    for (let i = 0; i < 200; i++) redactCut("\\".repeat(4000), 1000);
    expect(Date.now() - started).toBeLessThan(budget(3000));
  });
});

describe("card numbers joined to other digits, and keys with a dot in their name", () => {
  test("a card number with up to four other digits joined before or after it", () => {
    for (const run of [
      "4111111111111111123",
      "41111111111111111234",
      "94111111111111111",
      "04111111111111111",
      "37828224631000512",
      "3782822463100051234",
      "9378282246310005",
      "4111 1111 1111 1111123",
      "94111 1111 1111 1111",
      "3782 822463 100051234",
    ]) {
      expect(redactSecrets(`card ${run} ok`), run).toBe(`card ${R} ok`);
    }
  });

  test("a long number with no card number in it stays", () => {
    for (const s of [
      "id 1234567890123456789",
      "at 1767312000000",
      "order 1000000000000000",
      "tracking 9400100000000000000",
      "ean 4006381333931",
    ]) {
      expect(redactSecrets(s), s).toBe(s);
    }
  });

  test("a secret key with a dot in its name, without a space after the colon", () => {
    expect(redactSecrets("db.password:hunter2xyz")).toBe(`db.password:${R}`);
    expect(redactSecrets("config.apiKey:abcdef123456")).toBe(`config.apiKey:${R}`);
    expect(redactSecrets("{a.password:hunter2}")).toBe(`{a.password:${R}}`);
    expect(redactSecrets("a.secret:abcdefgh next")).toBe(`a.secret:${R} next`);
    expect(redactSecrets("db.password:654321")).toBe(`db.password:${R}`);
  });

  test("a card number or a parameter in a dotted key's value is hidden with it", () => {
    expect(redactSecrets("config.key:x4111 1111 1111 1111 exp")).toBe(`config.key:${R} exp`);
    expect(redactSecrets("app.secret:id4111,1111,1111,1111")).toBe(`app.secret:${R}`);
    expect(redactSecrets("config.key:4111-1111 1111 1111 end")).toBe(`config.key:${R} end`);
    expect(redactSecrets("cfg.auth:token= hunter2secret next")).not.toContain("hunter2");
    expect(redactSecrets("a.key:4111111111111111abcdef next")).toBe(`a.key:${R} next`);
    // Digits after a value that do not finish a card stay.
    expect(redactSecrets("config.key:abcdef 2027 01 02")).toBe(`config.key:${R} 2027 01 02`);
  });

  test("a secret key or parameter after a dotted key's value keeps its own value hidden", () => {
    for (const s of [
      "cfg.key:abc?token: hunter2secret",
      "x.secret:v&pass: hunter2secret",
      "api.key:abc|password: hunter2secret end",
      "a.key:x#password = hunter2secret",
      "a.key:x#password=hunter2secret",
      "pwd: 601569auth= 8443/x?token: hunter2secret",
    ]) {
      expect(redactSecrets(s), s).not.toContain("hunter2");
    }
  });

  test("a secret after a key's value stays hidden, quoted, escaped or on the next line", () => {
    for (const [s, secret] of [
      ['{token:abc?pwd=1,password:"hunter2"}', "hunter2"],
      ["next_token: /cb?sig=abc,password=hunter2x", "hunter2"],
      ['redirect_token: https://a.example/cb?sig=abc,password="hunter 2"', "hunter 2"],
      ["[auth:x?code=1,secret:'s3cr3t!']", "s3cr3t"],
      ['token: a?cookie:x "password": "secret\nmore SECRETTAIL"', "SECRETTAIL"],
      ['/api/token:abc\\"password\\":\\"hunter2 xx\\"', "hunter2"],
      ['ws://keyserver:5555-5555-5555-4444!ws://x.key:\\"hunter2 SECRETB\\"', "SECRETB"],
    ] as const) {
      expect(redactSecrets(s), s).not.toContain(secret);
    }
  });

  test("a value with separators and secret names inside it is hidden whole", () => {
    for (const value of [
      "FUA3/xlhzcbcVVtEEQIKSIlJrVnZ35IrYP8wzCopISU=",
      "CgtVHKkV4WAL/KAQOyU12jNgxAzn1F+VLb/uxLpCvVo=",
      "dGhpcyBpcyBh/Zm9vYmFyotpQ==",
      "/code:1234",
      "(code:abc)",
      "abcdefgh?code:12345",
      "abcdef?a.key:8443",
      "hunter2?key~x:SECRETVAL",
      "abcdefgh?token@v2:SECRETVAL",
    ]) {
      expect(redactSecrets(`password: ${value}`), value).toBe(`password: ${R}`);
    }
  });

  test("a parameter inside a key's value hides its own value, after = and spaces too", () => {
    expect(redactSecrets("key: xpwd= token= SECRETVAL")).not.toContain("SECRETVAL");
    expect(redactSecrets("token: abcpwd= sig= s3cr3tval")).not.toContain("s3cr3tval");
    expect(redactSecrets("api.key:xsig = SECRETVAL")).not.toContain("SECRETVAL");
  });

  test(
    "a long value after a secret key is redacted in linear time",
    () => {
      for (const make of [
        (n: number) => `a.key:${"?token:".repeat(n / 7)}`,
        (n: number) => `a.key:${"|sig:abcdefg".repeat(n / 12)}`,
        (n: number) => `pwd:${"1".repeat(n)}x`,
        (n: number) => `pwd:${"a".repeat(n)}?b=`,
        (n: number) => `a.key:${"x?".repeat(n / 2)}`,
        (n: number) => `a.key:${"a.key:1.".repeat(n / 8)}`,
        (n: number) => `a.key:${"a.key:8443/".repeat(n / 11)}`,
      ]) {
        const g = growth((size) => {
          const text = flat(make(size));
          return () => redactSecrets(text);
        }, 64_000);
        expect(g.smallest, `${make(8)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(120_000),
  );

  test("redacting again changes nothing more, whatever the shapes around a card", () => {
    for (const s of ["{abc378282246310005123= token", "0378282246310005Bearer a.key01111-"]) {
      const once = redactSecrets(s);
      expect(redactSecrets(once), s).toBe(once);
    }
  });

  test("only a port from 1 to 65535 keeps the value after a dotted key", () => {
    expect(redactSecrets("db.password:0")).toBe(`db.password:${R}`);
    expect(redactSecrets("db.password:00000")).toBe(`db.password:${R}`);
    expect(redactSecrets("db.password:65536")).toBe(`db.password:${R}`);
    expect(redactSecrets("see keys.example:8443.")).toBe("see keys.example:8443.");
    expect(redactSecrets("(keys.example:8443)")).toBe("(keys.example:8443)");
    for (const s of [
      "db.password:2024.Summer!",
      "db.password:9)abcdef",
      "db.password:1.Hunter2x",
    ]) {
      expect(redactSecrets(s), s).toBe(`db.password:${R}`);
    }
  });

  test("a host and its port stay, a path and a query after them too", () => {
    for (const s of [
      "keys.example:8443/path",
      "ws://keyserver:9000",
      "connect to token.example:443 failed",
      "https://key.example:8443?x=1",
      "https://secret.example:8443#top",
    ]) {
      expect(redactSecrets(s), s).toBe(s);
    }
  });
});

describe("every rule marks what it hides in the text as it came", () => {
  test("a card number that begins inside a key's value is hidden whole", () => {
    expect(redactSecrets("pwd:x4111 1111 1111 1111")).toBe(`pwd:${R}`);
    expect(redactSecrets("token: a-4111 1111 1111 1111 exp")).toBe(`token: ${R} exp`);
  });

  test("a secret key whose name lies inside another key's value keeps its value hidden", () => {
    expect(redactSecrets("pwd:abc?token: hunter2secret")).toBe(`pwd:${R} ${R}`);
    expect(redactSecrets("password:x|key: hunter2secret next")).toBe(`password:${R} ${R} next`);
  });

  test("a parameter whose name lies inside another parameter's value keeps its value hidden", () => {
    for (const [s, secret] of [
      ['url:https://a.example/?sig=1,token="abcdef123"', "abcdef123"],
      ["?code=a,password='hunter 2' x", "hunter 2"],
    ] as const) {
      expect(redactSecrets(s), s).not.toContain(secret);
    }
  });

  test("a closing bracket inside a key's value is part of the value", () => {
    expect(redactSecrets("password: abc]def")).toBe(`password: ${R}`);
    expect(redactSecrets("a.key:abc]]def next")).toBe(`a.key:${R} next`);
    // A bracket that closes a list or the text after the value still ends it.
    expect(redactSecrets("[password: abcdefgh] next")).toBe(`[password: ${R}] next`);
    expect(redactSecrets("{list:[token: abcdefgh],n:1}")).toBe(`{list:[token: ${R}],n:1}`);
    expect(redactSecrets("[password: abcdefgh]")).toBe(`[password: ${R}]`);
  });

  test("a value that runs into what another rule hid reads on over it", () => {
    // A parameter's value over a key's value, a host-like key's value over a card number.
    expect(redactSecrets("token=abc,password:x&y=1}tail next")).toBe(`token=${R} next`);
    expect(redactSecrets("a.key:4111 1111 1111 1111=more' x")).toBe(`a.key:${R}' x`);
    // Digits that a card number hides are no port.
    expect(redactSecrets("a.key:4111 1111 1111 1111xyz")).toBe(`a.key:${R}`);
    // A user name and password after a hidden card number, or around one.
    expect(redactSecrets("id 4111111111111111https://u:s3cr3t}more@host.example/")).toBe(
      `id ${R}https://${R}@host.example/`,
    );
    expect(redactSecrets("https://admin:4111 1111 1111 1111@host.example/")).toBe(
      `https://${R}@host.example/`,
    );
  });

  test("an authorization scheme right after digits still hides its credential", () => {
    for (const s of [
      "password: abc]4111111111111111Bearer QWERTYab12",
      "Bearer abcdefgh1pwd:4111111111111111Basic QWERTYab12",
      "id 12Token QWERTYab12",
    ]) {
      expect(redactSecrets(s), s).not.toContain("QWERTYab12");
    }
  });

  test("a host-like key under a weak name keeps a value of fewer than six characters", () => {
    for (const s of ["status.code:ok", "app.session:idle", "x.auth:no", "foo.sig:abc next"]) {
      expect(redactSecrets(s), s).toBe(s);
    }
    expect(redactSecrets("status.code:abcdef")).toBe(`status.code:${R}`);
  });

  test("a header with nothing but white space after its colon", () => {
    expect(redactSecrets("Authorization: ")).toBe(`Authorization:${R}`);
    expect(redactSecrets("Cookie:  ")).toBe(`Cookie: ${R}`);
  });

  test(
    "keys and parameters inside each other's values are redacted in linear time",
    () => {
      for (const make of [
        (n: number) => "pwd:".repeat(n / 4),
        (n: number) => "token=".repeat(n / 6),
        (n: number) => "token%3D".repeat(n / 8),
        (n: number) => "cookie:".repeat(n / 7),
        (n: number) => "a.key:x".repeat(n / 7),
        (n: number) => `pwd: ${"]".repeat(n)}x`,
        (n: number) => `"x":"${"token:'a ".repeat(n / 9)}`,
        (n: number) => "token=Cookie:a b\n".repeat(n / 17),
        (n: number) => `x://u:${"eyJabcdefg!".repeat(n / 11)}`,
        (n: number) => `${"4111111111111111a://u:".repeat(n / 22)}`,
        (n: number) => `a.key:${"4111 1111 1111 1111|".repeat(n / 20)}`,
        (n: number) => "4111111111111111x".repeat(n / 17),
        (n: number) => "4111111111111111eyJabcdef".repeat(n / 25),
        (n: number) => {
          // Quoted values whose quotes need more and more backslashes to close them.
          let s = "";
          for (let e = 0; s.length < n / 2; e++) s += `pwd:${"\\".repeat(e)}"a `;
          return s + '\\\\\\"'.repeat(n / 8);
        },
      ]) {
        const g = growth((size) => {
          const text = flat(make(size));
          return () => redactSecrets(text);
        }, 64_000);
        expect(g.smallest, `${make(16).slice(0, 40)}: ${g.ratios}`).toBeLessThan(LINEAR_GROWTH);
      }
    },
    budget(120_000),
  );
});

describe("the parent's choice of a frame's entries", () => {
  test("only the newest are checked and redacted, so a noisy page costs little", () => {
    const raw = (i: number) => ({
      level: "error",
      source: "console",
      message: `${"\\".repeat(4000)} ${i}`,
      file: `https://a.example/${"f".repeat(2000)}?token=t${i}`,
      line: 1,
      column: 1,
      time: 1000 + i,
    });
    const raws = Array.from({ length: 10_000 }, (_, i) => raw(i));
    const started = Date.now();
    const { entries, left } = newestConsoleEntries([...raws, null, { time: "x" }], 0, 100);
    expect(Date.now() - started).toBeLessThan(budget(1500));
    expect(entries).toHaveLength(100);
    expect(entries[0]?.time).toBe(1000 + 9999);
    expect(left).toBe(9900);
    expect(entries.every((e) => !/token=t/.test(e.file))).toBe(true);
    // A message both a child and the parent hold is listed once.
    const twice = newestConsoleEntries([raw(1), raw(1), raw(2)], 0, 100);
    expect(twice.entries).toHaveLength(2);
    expect(twice.left).toBe(0);
    // The parent's copies choose with the frames' entries but are not counted as left out:
    // the frame counted what it left out itself.
    const parent = Array.from({ length: 250 }, (_, i) => raw(i));
    const child = Array.from({ length: 100 }, (_, i) => raw(i + 150));
    expect(newestConsoleEntries(child, 0, 100, undefined, parent).left).toBe(0);
    // Only the levels asked, whatever a child sent.
    const logged = { ...raw(3), level: "log" };
    expect(newestConsoleEntries([logged, raw(4)], 0, 100, ["error"]).entries).toHaveLength(1);
    expect(newestConsoleEntries([raw(5), raw(6)], 1005, 100).entries).toHaveLength(1);
  });
});

describe("redaction around a cut", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpM";

  test("a secret that the cut splits is not shown in part", () => {
    for (const secret of [jwt, "token=supersecretvalue1", "4111 1111 1111 1111"]) {
      for (let at = 980; at < 1000; at++) {
        const raw = `${"x".repeat(at)} ${secret} tail`;
        const out = redactCut(raw, 1000);
        expect([...out].length, `${secret} at ${at}`).toBeLessThanOrEqual(1000);
        expect(out, `${secret} at ${at}`).not.toMatch(/eyJ|supers|4111 1111|1111 1111/);
      }
    }
  });

  test("a card number that the read of a long address splits is not shown in part", () => {
    // An address is read 4 times its cut in code units, then stripped of invisible characters:
    // a card split where the read stops would otherwise come up inside the cut.
    const head = "https://a.example/?q=";
    const raw = `${head}${"\u200b".repeat(2048 - head.length - 3 - 12)}&n=4111111111111111`;
    expect(redactUrl(raw, 512)).not.toMatch(/4111/);
  });

  test("an address is redacted, stripped of its user name and password, and cut", () => {
    expect(redactUrl("https://ann:pw@a.example/x?token=abc123&q=1", 512)).toBe(
      `https://a.example/x?token=${R}&q=1`,
    );
    const long = redactUrl(`https://a.example/?q=${"a".repeat(600)}&token=abc123`, 512);
    expect([...long]).toHaveLength(512);
    expect(long).not.toContain("abc123");
  });
});

const err = (message: string, time: number, extra: Partial<ConsoleEntry> = {}): ConsoleEntry => ({
  level: "error",
  source: "console",
  message,
  file: "https://app.example/app.js",
  line: 1,
  column: 1,
  time,
  ...extra,
});
const req = (url: string, time: number, extra: Partial<RequestEntry> = {}): RequestEntry => ({
  method: "GET",
  url,
  status: 500,
  type: "fetch",
  time,
  ...extra,
});
const lines = (s: string) => (s ? s.split("\n").map((l) => JSON.parse(l)) : []);

describe("console filters (behaviour 11)", () => {
  test("the levels a read may ask for, error and warn by default", () => {
    expect(CONSOLE_LEVELS).toEqual(["error", "warn", "info", "log"]);
    expect(parseConsoleEntry(err("x", 1, { level: "log" }))?.level).toBe("log");
    expect(parseConsoleEntry(err("x", 1, { level: "info" }))?.level).toBe("info");
    expect(parseConsoleEntry(err("x", 1, { level: "debug" as any }))).toBe(null);
  });

  test("levels: only the asked levels are listed; requests are not levels", () => {
    const errors = [
      err("an error", 4),
      err("a warning", 3, { level: "warn" }),
      err("a log", 2, { level: "log" }),
      err("an info", 1, { level: "info" }),
    ];
    const requests = [req("https://app.example/api", 5)];
    const plain = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes);
    expect(lines(plain.errors).map((e) => e.message)).toEqual(["an error", "a warning"]);
    const logs = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { levels: ["log"] });
    expect(lines(logs.errors).map((e) => e.message)).toEqual(["a log"]);
    expect(lines(logs.requests)).toHaveLength(1);
    const all = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, {
      levels: ["error", "warn", "info", "log"],
    });
    expect(lines(all.errors)).toHaveLength(4);
    expect(all.dropped).toBe(0);
  });

  test("pattern: every word, ignoring case, in what the line shows", () => {
    const errors = [err("Failed to SAVE the draft", 3), err("saved", 2), err("load failed", 1)];
    const requests = [req("https://app.example/api/save", 4), req("https://app.example/x", 5)];
    const r = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { pattern: "save FAILED" });
    expect(lines(r.errors).map((e) => e.message)).toEqual(["Failed to SAVE the draft"]);
    expect(lines(r.requests)).toEqual([]);
    const url = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { pattern: "api/save" });
    expect(lines(url.requests).map((q) => q.url)).toEqual(["https://app.example/api/save"]);
    expect(url.dropped).toBe(0);
  });

  test("pattern never matches a redacted value, so it cannot probe a secret", () => {
    const errors = [err("login with token=abc123XYZ", 2)];
    const requests = [req("https://app.example/cb?code=q9w8e7", 1)];
    for (const pattern of ["abc123XYZ", "abc123", "q9w8e7", "token=abc"]) {
      const r = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { pattern });
      expect(`${r.errors}${r.requests}`, pattern).toBe("");
      expect(r.dropped, pattern).toBe(0);
    }
    const named = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { pattern: "token" });
    expect(lines(named.errors)[0].message).toBe(`login with token=${R}`);
  });

  test("limit: the newest entries of both lists together; the rest counted", () => {
    const errors = [err("e1", 1), err("e3", 3), err("e5", 5)];
    const requests = [req("https://a.example/2", 2), req("https://a.example/4", 4)];
    const r = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, { limit: 3 });
    expect(lines(r.errors).map((e) => e.message)).toEqual(["e5", "e3"]);
    expect(lines(r.requests).map((q) => q.url)).toEqual(["https://a.example/4"]);
    expect(r.dropped).toBe(2);
    const matched = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes, {
      limit: 1,
      pattern: "e1",
    });
    expect(lines(matched.errors).map((e) => e.message)).toEqual(["e1"]);
    expect(matched.dropped).toBe(0);
  });

  test("every message, file and address in a list is redacted", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdef";
    const r = consoleLists(
      [
        err(`Authorization: Bearer ${jwt}`, 2, {
          file: "https://app.example/app.js?key=k123",
        }),
        err("card 4111 1111 1111 1111", 1, { level: "log" }),
      ],
      [req("https://app.example/api?access_token=t0k3n&page=2", 3)],
      0,
      AGENT_CONSOLE.bytes,
      { levels: ["error", "log"] },
    );
    const text = `${r.errors}\n${r.requests}`;
    for (const secret of ["eyJ", "k123", "t0k3n", "4111"]) expect(text).not.toContain(secret);
    expect(lines(r.requests)[0].url).toBe(`https://app.example/api?access_token=${R}&page=2`);
  });

  test("an entry from a content process is redacted before it is cut", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpM";
    const e = parseConsoleEntry(err(`${"m".repeat(990)} ${jwt}`, 1));
    expect(e?.message).not.toContain("eyJ");
    expect([...(e?.message ?? "")].length).toBeLessThanOrEqual(1000);
  });
});

describe("the agent-console request (behaviour 11)", () => {
  const request = (args: Record<string, unknown>) => ({
    type: "request",
    id: 1,
    command: "agent-console",
    args,
  });
  const errorsOf = (args: Record<string, unknown>) => validateMessage(request(args)).errors;

  test("pattern, limit and levels, checked", () => {
    expect(
      errorsOf({ tab: "12", pattern: "save failed", limit: 5, levels: ["error", "log"] }),
    ).toEqual([]);
    expect(errorsOf({ tab: "12", limit: 1 })).toEqual([]);
    expect(errorsOf({ tab: "12", limit: 100 })).toEqual([]);
    const limit = "limit must be a whole number from 1 to 100";
    for (const bad of [0, 101, 1.5, "5", -1]) {
      expect(errorsOf({ tab: "12", limit: bad }), String(bad)).toEqual([limit]);
    }
    const levels = 'levels must be a list of "error", "warn", "info" and "log", each once';
    for (const bad of [[], ["debug"], ["error", "error"], "error", [1]]) {
      expect(errorsOf({ tab: "12", levels: bad }), JSON.stringify(bad)).toEqual([levels]);
    }
    const pattern = "pattern must be 1 to 200 characters of one line";
    for (const bad of ["", " ", "a\tb", "a\nb", "x".repeat(201), 5]) {
      expect(errorsOf({ tab: "12", pattern: bad }), JSON.stringify(bad)).toEqual([pattern]);
    }
  });

  test("the parsed request keeps them", () => {
    expect(
      parseAgentRequest("agent-console", {
        tab: "12",
        since: 5,
        pattern: "save",
        limit: 3,
        levels: ["log"],
      }),
    ).toEqual({
      command: "agent-console",
      args: { tab: "12", since: 5, pattern: "save", limit: 3, levels: ["log"] },
    });
  });
});

describe("the built-in agent's console result (behaviours 1 and 6)", () => {
  const page = { url: "https://app.example/", title: "App" };
  const empty = "<untrusted-web-content>\n\n</untrusted-web-content>";
  const one = '<untrusted-web-content>\n{"level":"error"}\n</untrusted-web-content>';
  const texts = (r: any) => r.content.map((c: any) => c.text);

  test("the tool passes its filters to the command", () => {
    expect(
      toolCommand("vimma_console", { tab: "9", pattern: "save", limit: 2, levels: ["log"] }),
    ).toEqual({
      command: "agent-console",
      args: { tab: "9", pattern: "save", limit: 2, levels: ["log"] },
    });
  });

  test("a pattern that matches nothing is a result that says what widens it", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", pattern: "nothing here" },
      { ...page, time: 5, errors: empty, requests: empty, dropped: 0 },
    );
    expect(r.isError).toBeUndefined();
    expect(texts(r)[1]).toContain(
      "Nothing in tab 9 of Vimma's agent workspace matches your pattern:",
    );
    expect(texts(r)[1]).toContain("without pattern");
  });

  test("nothing new after since names since as well as the filters", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", since: 4, levels: ["error", "log"] },
      { ...page, time: 5, errors: empty, requests: empty, dropped: 0 },
    );
    expect(texts(r)[1]).toContain(
      "Nothing in tab 9 of Vimma's agent workspace after your since matches your levels: call " +
        "vimma_console again later, or with more levels.",
    );
  });

  test("entries left out by a limit say how many and which argument returns them", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", limit: 1 },
      { ...page, time: 5, errors: one, requests: empty, dropped: 4 },
    );
    expect(texts(r)[1]).toContain(
      "(4 older entries were left out by limit 1: pass a larger limit, at most 100.)",
    );
  });

  test("a pattern that matched is named after the tab", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", pattern: "save" },
      { ...page, time: 5, errors: one, requests: empty, dropped: 0 },
    );
    expect(texts(r)[1]).toContain(
      "of tab 9 of Vimma's agent workspace that hold every word of your pattern, newest first",
    );
  });

  test("the levels asked are named", () => {
    const r: any = toolResult(
      "vimma_console",
      { tab: "9", levels: ["error", "log"] },
      { ...page, time: 5, errors: one, requests: empty, dropped: 0 },
    );
    expect(texts(r)[1]).toContain(
      "The recent script errors and console messages of the levels error and log, and failed requests of tab 9",
    );
  });
});
