// The filter's tests that judge a value by its name and its form, and the media types a recording
// keeps (docs/specs/recorded-apis.md behaviours 56 and 57, decisions 38 and 39).
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import {
  OriginValues,
  keptMediaType,
  nameRefused,
  formRefused,
} from "../src/api/recorded-constants.mjs";

describe("test 3: a credential or a person by name", () => {
  test.each([
    "authToken",
    "Authorization",
    "bearer",
    "api_token",
    "jwt",
    "apiKey",
    "client_secret",
    "credentials",
    "sessionId",
    "sid",
    "cookieConsent",
    "csrf",
    "x-xsrf-header",
    "nonce",
    "sig",
    "signature",
    "hmac",
    "otp",
    "ticket",
    "password",
    "email",
    "e-mail",
    "phone",
    "login",
    "username",
    "user",
    "customerNo",
    "member",
    "accountId",
    "profile",
    "visitor",
    "deviceId",
    "fingerprint",
    "ip",
    "address",
    "street",
    "zip",
    "postal",
    "lat",
    "lon",
    "birth",
    "ssn",
    "iban",
    "human",
    "bot",
    "captcha",
    "challenge",
    "sensor",
    "_method",
    "X-HTTP-Method-Override",
    "x-method-override",
    // The words of the basket, the guest and the client.
    "cartId",
    "cart_id",
    "basket",
    "guestToken",
    "x-client-app",
    "anonymousId",
    // Matched anywhere: five letters or more, and `user`.
    "customerid",
    "deviceid",
    "basketid",
    "guestref",
    "clientid",
    "userid",
    "enduser",
    // The file reader's rule finds a credential's word anywhere.
    "apikey",
    "sessionid",
    "keyword",
    "author",
    // A code that is a sign-in's, worth money or an address's.
    "code",
    "authCode",
    "otpCode",
    "otp_code",
    "verificationCode",
    "verificationcode",
    "verify_code",
    "confirmCode",
    "2faCode",
    "mfa_code",
    "twoFactorCode",
    "accessCode",
    "securityCode",
    "resetCode",
    "recoveryCode",
    "activationCode",
    "inviteCode",
    "smsCode",
    "voucherCode",
    "giftCode",
    "couponCode",
    "promoCode",
    "redeemCode",
    "postCode",
    "postcode",
    "postalCode",
    "Code",
    "pinCode",
    "discountCode",
    "referralCode",
    "backupCode",
    "oneTimeCode",
    "redemptionCode",
    "zipcode",
    "code_verifier",
    "code_challenge",
    "device_code",
    "user_code",
  ])("%s is refused", (name) => {
    expect(nameRefused(name)).toBe(true);
  });

  test.each([
    "storeId",
    "storeCode",
    "countryCode",
    "langCode",
    "companyId",
    "source",
    "referer",
    "locale",
    "version",
    "X-Shop-Build",
    "X-Requested-With",
    "assortment",
    // Shorter words as words only.
    "latest",
    "cartid",
    "shippingCode",
    "cartridge",
    "shipping",
    "q",
    "charset",
  ])("%s passes", (name) => {
    expect(nameRefused(name)).toBe(false);
  });
});

describe("test 4: a credential by form", () => {
  test.each([
    ["1", "companyId"],
    ["webshop", "source"],
    ["K204", "storeId"],
    ["418220731", "storeId"],
    ["25104", "X-Shop-Build"],
    ["3.12.0", "version"],
    ["XMLHttpRequest", "X-Requested-With"],
    ["fi-FI", "locale"],
    ["*", ""],
    ["mindshift.search+json", ""],
    ["x".repeat(32), "x"],
    ["0123456789ab", "storeId"],
    ["abc123", "x"],
  ])("%s under %s passes", (value, name) => {
    expect(formRefused(value, name)).toBe(false);
  });

  test.each([
    ["", "x"],
    ["x".repeat(33), "x"],
    ["two words", "x"],
    ["tab\tbed", "x"],
    ["näkki", "x"],
    ["a@b.fi", "x"],
    ["8c2fa1d0-3b4a-4c5d-9e6f-001122334455", "x"],
    // A UUID inside a short value cannot be; one without its dashes is a hex run.
    ["8c2fa1d03b4a4c5d", "x"],
    ["0123456789abcdef", "x"],
    ["abcdefgh.ijklmnop.qrstuvwx", "x"],
    ["aB3dE6gH9jK2mN5pQ8sT", "x"],
    ["1234", "x"],
    ["1234", "cid"],
    ["00100", "zipcode"],
    ["0123456789012x", "storeId"],
  ])("%s under %s is refused", (value, name) => {
    expect(formRefused(value, name)).toBe(true);
  });

  test("the edges: 15 hex and 19 base64 pass, 16 and 20 do not", () => {
    expect(formRefused("abcdefabcdefabc", "x")).toBe(false);
    expect(formRefused("abcdefabcdefabcd", "x")).toBe(true);
    expect(formRefused("aB3xxxxxxxxxxxxxxxx", "x")).toBe(false);
    expect(formRefused("aB3xxxxxxxxxxxxxxxxx", "x")).toBe(true);
    // Three parts of 7 are no JWT.
    expect(formRefused("abcdefg.hijklmn.opqrstu", "x")).toBe(false);
    expect(formRefused("abcdefgh.ijklmnop.qrstuvw", "x")).toBe(false);
    expect(formRefused("abcdefgh.ijklmnop.qrstuvwx", "x")).toBe(true);
  });
});

describe("test 2: a credential by origin", () => {
  test("a value of 8 or more that equals, holds or sits inside one is refused", () => {
    const origin = new OriginValues();
    origin.add("s3cr3t-session-value");
    origin.add("short");
    expect(origin.taints("s3cr3t-session-value")).toBe(true);
    expect(origin.taints("s3cr3t-session")).toBe(true);
    expect(origin.taints("x;s3cr3t-session-value;y")).toBe(true);
    // A part under 8 characters is not compared.
    expect(origin.taints("short")).toBe(false);
    expect(origin.taints("s3cr3t")).toBe(false);
    expect(origin.taints("application/json")).toBe(false);
  });

  test("past its bound every value of 8 or more is refused, a shorter one is not", () => {
    const origin = new OriginValues({ max: 2 });
    origin.add("aaaaaaaa1");
    origin.add("aaaaaaaa2");
    expect(origin.taints("application/json")).toBe(false);
    origin.add("aaaaaaaa3");
    expect(origin.taints("application/json")).toBe(true);
    expect(origin.taints("1")).toBe(false);
  });
});

describe("behaviour 56: a kept media type", () => {
  test.each([
    ["application/x.shop.search+json;version=2", "application/x.shop.search+json;version=2"],
    ["application/x.shop.search+json; version=2", "application/x.shop.search+json;version=2"],
    ["application/json, text/plain, */*", "application/json,text/plain,*/*"],
    ["application/json;q=0.9 ;charset=utf-8", "application/json;q=0.9;charset=utf-8"],
    ["text/*;q=0.5", "text/*;q=0.5"],
  ])("Accept %s is kept as %s", (value, kept) => {
    expect(keptMediaType(value, { list: true })).toBe(kept);
  });

  test.each([
    "*/*",
    "",
    "application",
    "application/",
    "/json",
    "application/json,",
    ",application/json",
    " application/json",
    "application/json ",
    "application/json\t;q=1",
    'application/json;profile="x"',
    "application/json;version",
    "application/json;=2",
    "application/json;a=1;;b=2",
    "app lication/json",
    "application/json;token=abcdefabcdefabcdef",
    "application/json;session=1",
    "application/json;v=aB3dE6gH9jK2mN5pQ8sT",
    "application/vnd.github.squirrel-girl-preview-plus+json",
    "a/b,a/b,a/b,a/b,a/b,a/b,a/b,a/b,a/b",
    "application/json;x=" + "a".repeat(120),
    "application/json;v=1234",
    // The review's findings: a long random value of letters is no format's name.
    "application/json;v=QxZbTrKpLmNwYhGfDsAeRtYuIoPlKjHg",
    "application/json;v=qxzbtrkplmnwyhgfdsaertyuioplkjhg",
    "application/x.qxzbtrkplmnwyhgfdsaer+json",
    "application/json;v=qxzbtrkplmnwyhgfd",
    "application/json;v=aBcDeF",
    // A parameter's value is no part of the site, whatever its name: three digits at most.
    "application/json;build=123456789012",
  ])("Accept %j is not kept", (value) => {
    expect(keptMediaType(value, { list: true })).toBe(null);
  });

  test("a Content-Type is one media range", () => {
    expect(keptMediaType("application/json;charset=UTF-8", { list: false })).toBe(
      "application/json;charset=UTF-8",
    );
    expect(keptMediaType("application/json,text/plain", { list: false })).toBe(null);
  });

  test("eight ranges are kept, at most 128 characters", () => {
    const eight = Array(8).fill("a/b").join(",");
    expect(keptMediaType(eight, { list: true })).toBe(eight);
    const long = `application/json;${"x".repeat(20)}=${"y".repeat(16)};${"z".repeat(20)}=1;w=2;v=3`;
    expect(long.length).toBeLessThanOrEqual(128);
    expect(keptMediaType(long, { list: true })).toBe(long);
    expect(keptMediaType(`${long};${"w".repeat(30)}=${"v".repeat(12)}`, { list: true })).toBe(null);
  });

  test("whatever a script sets, what is kept is tokens joined by , ; = and /", () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 160 }), (value) => {
        const kept = keptMediaType(value, { list: true });
        if (kept === null) return;
        expect(kept.length).toBeLessThanOrEqual(128);
        expect(kept).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z/;=,]+$/);
        expect(kept).not.toMatch(/[@\s"]/);
      }),
    );
  });
});
