// docs/specs/m6a-updater.md, delivery 1 ("check and tell"): the signed manifest, its rules, the
// status-bar notice and the update steps per install type. Keys are generated here; no network.
import { describe, test, expect, beforeAll } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MANIFEST_PREFIX,
  MAX_MANIFEST_CHARS,
  appBundleOf,
  base64Decode,
  base64Encode,
  installTypeFrom,
  judgeManifest,
  offNotice,
  OFF_NOTICE_MS,
  offerAssets,
  OMARCHY_UPDATE_FILE,
  PACKAGE_KEY_SHA256,
  parseManifest,
  REPOSITORY_FILES,
  savedKey,
  savedOffer,
  savedSerial,
  shellQuote,
  signatureComment,
  signedBytes,
  spkiKeyId,
  splitManifest,
  staleDays,
  updateNotice,
  updateSteps,
  updateVersionLine,
  updaterBlock,
  updatesCheckAfterRead,
  updatesEnabled,
  verifyManifest,
} from "../src/updates/updates.ts";
import type { Offer, PinnedKey } from "../src/updates/updates.ts";
import { UPDATE_KEYS } from "../src/updates/update-keys.ts";
import { parseConfig, rawUpdatesCheck } from "../src/config/config.ts";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.ts";
import { parseCommandLine } from "../src/keys/cmdline.ts";
import { getAction } from "../src/keys/actions.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { statusSegments } from "../src/ui/statusbar.ts";
import { THEME_TOKENS } from "../src/config/theme.ts";
import { budget } from "./budget.ts";

const subtle = globalThis.crypto.subtle;
const ALG = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" };

async function makeKey(): Promise<{ pair: CryptoKeyPair; spki: string; id: string }> {
  const pair = (await subtle.generateKey(
    { ...ALG, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const der = new Uint8Array(await subtle.exportKey("spki", pair.publicKey));
  return { pair, spki: base64Encode(der), id: await spkiKeyId(subtle, der) };
}

let primary: Awaited<ReturnType<typeof makeKey>>;
let secondary: Awaited<ReturnType<typeof makeKey>>;
let stranger: Awaited<ReturnType<typeof makeKey>>;

beforeAll(async () => {
  [primary, secondary, stranger] = await Promise.all([makeKey(), makeKey(), makeKey()]);
});

const pinned = (): PinnedKey[] => [
  { id: primary.id, slot: "primary", spki: primary.spki },
  { id: secondary.id, slot: "secondary", spki: secondary.spki },
];

/** `bytes`: what is signed, when not signedBytes(body). */
async function sig(
  body: string,
  key: Awaited<ReturnType<typeof makeKey>>,
  bytes: Uint8Array<ArrayBuffer> = signedBytes(body),
) {
  return {
    key: key.id,
    sig: base64Encode(new Uint8Array(await subtle.sign(ALG, key.pair.privateKey, bytes))),
  };
}

async function signed(body: string, ...keys: Awaited<ReturnType<typeof makeKey>>[]) {
  const sigs = await Promise.all(keys.map((k) => sig(body, k)));
  return body + signatureComment(sigs);
}

/**
 * The manifest of spec §2 (channel, target and serial on <updates>, decision 25).
 */
function manifest({
  serial = "20261028041207",
  channel = "vimma",
  target = "Linux_x86_64-gcc3",
  update = {},
}: {
  serial?: string;
  channel?: string;
  target?: string;
  update?: Record<string, string> | null;
} = {}) {
  const head =
    '<?xml version="1.0"?>\n' +
    `<updates vimmaChannel="${channel}" vimmaTarget="${target}" vimmaSerial="${serial}">\n`;
  if (update === null) return `${head}</updates>\n`;
  const attrs = {
    type: "minor",
    appVersion: "158.0.1",
    platformVersion: "158.0.1",
    buildID: "20261028031500",
    displayVersion: "0.3.1",
    detailsURL: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
    vimmaUrgency: "normal",
    ...update,
  };
  const list = Object.entries(attrs)
    .map(([k, v]) => `${k}="${v}"`)
    .join(" ");
  return (
    `${head}  <update ${list}>\n` +
    '    <patch type="complete" size="98113536" hashFunction="sha512" hashValue="ab"' +
    ' URL="https://github.com/vimma-browser/vimma/releases/download/v0.3.1/x.mar"/>\n' +
    "  </update>\n</updates>\n"
  );
}

describe("the manifest signature (spec §2, §4 rule 1)", () => {
  test("a manifest signed by the primary or the secondary verifies, and names the slot", async () => {
    const body = manifest();
    const a = await verifyManifest(await signed(body, primary), pinned(), subtle);
    expect(a).toEqual({ ok: true, body, key: { id: primary.id, slot: "primary" } });
    const b = await verifyManifest(await signed(body, secondary), pinned(), subtle);
    expect(b).toMatchObject({ ok: true, key: { id: secondary.id, slot: "secondary" } });
  });

  test("a trailing newline after the comment is allowed; nothing else is", async () => {
    const text = await signed(manifest(), primary);
    expect(text.endsWith("-->\n")).toBe(true);
    expect((await verifyManifest(text.slice(0, -1), pinned(), subtle)).ok).toBe(true);
    expect(await verifyManifest(`${text}<!-- x -->\n`, pinned(), subtle)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^unsigned/),
    });
  });

  test("a key that is not pinned is refused, even with a valid signature", async () => {
    const r = await verifyManifest(await signed(manifest(), stranger), pinned(), subtle);
    expect(r).toEqual({ ok: false, reason: "signature: not signed by a pinned key" });
  });

  test("no pinned key at all refuses every manifest (before the key ceremony)", async () => {
    const r = await verifyManifest(await signed(manifest(), primary), [], subtle);
    expect(r).toEqual({ ok: false, reason: "signature: no pinned key in this build" });
  });

  test("one flipped byte in the body fails", async () => {
    const text = await signed(manifest(), primary);
    const flipped = text.replace('appVersion="158.0.1"', 'appVersion="158.0.2"');
    expect(await verifyManifest(flipped, pinned(), subtle)).toEqual({
      ok: false,
      reason: "signature: does not verify",
    });
  });

  test("one flipped character in the signature fails", async () => {
    const text = await signed(manifest(), primary);
    const at = text.indexOf("sig=") + 10;
    const c = text[at] === "A" ? "B" : "A";
    const flipped = text.slice(0, at) + c + text.slice(at + 1);
    expect(await verifyManifest(flipped, pinned(), subtle)).toEqual({
      ok: false,
      reason: "signature: does not verify",
    });
  });

  test("a key id that is changed in the comment no longer names a pinned key", async () => {
    const text = await signed(manifest(), primary);
    const other = text.replace(`key=${primary.id}`, "key=00000000");
    expect(await verifyManifest(other, pinned(), subtle)).toEqual({
      ok: false,
      reason: "signature: not signed by a pinned key",
    });
  });

  test("missing or second comment, unsigned XML, malformed pairs: unsigned", async () => {
    const body = manifest();
    const text = await signed(body, primary);
    const cases = [
      body,
      `${text}${signatureComment([await sig(body, primary)])}`,
      body + "<!-- vimma-signature v1 -->\n",
      body + `<!-- vimma-signature v2 key=${primary.id} sig=AAAA -->\n`,
      body + `<!-- vimma-signature v1 key=XYZ sig=AAAA -->\n`,
      body.slice(0, -1) + text.slice(body.length), // no newline before the comment
    ];
    for (const c of cases) {
      const r = await verifyManifest(c, pinned(), subtle);
      expect(r.ok, c.slice(-80)).toBe(false);
      expect((r as any).reason).toMatch(/^unsigned/);
    }
  });

  test("a signature over the body without the domain prefix fails", async () => {
    const body = manifest();
    const bare = await sig(body, primary, new TextEncoder().encode(body));
    const r = await verifyManifest(body + signatureComment([bare]), pinned(), subtle);
    expect(r).toEqual({ ok: false, reason: "signature: does not verify" });
    expect(MANIFEST_PREFIX).toBe("vimma-update-xml-v1\n");
  });

  test("several signatures (rotation): one valid under a pinned key is enough", async () => {
    const body = manifest();
    const text = await signed(body, stranger, secondary);
    expect(await verifyManifest(text, pinned(), subtle)).toMatchObject({
      ok: true,
      key: { slot: "secondary" },
    });
    const five = await Promise.all([1, 2, 3, 4, 5].map(() => sig(body, primary)));
    expect(await verifyManifest(body + signatureComment(five), pinned(), subtle)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/^unsigned/),
    });
  });

  test("an oversized manifest is refused before any crypto", async () => {
    const big = manifest().replace(
      "<updates ",
      `<!--${"x".repeat(MAX_MANIFEST_CHARS)}-->\n<updates `,
    );
    const r = await verifyManifest(await signed(big, primary), pinned(), subtle);
    expect(r).toEqual({ ok: false, reason: "manifest: larger than 64 KiB" });
  });

  test("a pinned key that is not a valid SPKI refuses, never throws", async () => {
    const broken: PinnedKey[] = [{ id: primary.id, slot: "primary", spki: "AAAA" }];
    const r = await verifyManifest(await signed(manifest(), primary), broken, subtle);
    expect(r).toEqual({ ok: false, reason: "signature: does not verify" });
  });

  test("splitManifest returns the body and the pairs", async () => {
    const body = manifest();
    const text = await signed(body, primary, secondary);
    const r = splitManifest(text);
    expect(r).toMatchObject({ ok: true, body });
    expect((r as any).signatures.map((s: any) => s.key)).toEqual([primary.id, secondary.id]);
  });

  test("base64 round trip and the key id (first 8 hex of the SPKI's SHA-256)", async () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 253, 254, 255]);
    expect(base64Decode(base64Encode(bytes))).toEqual(bytes);
    expect(base64Encode(new TextEncoder().encode("Man"))).toBe("TWFu");
    expect(base64Encode(new TextEncoder().encode("Ma"))).toBe("TWE=");
    expect(() => base64Decode("@@@@")).toThrow();
    const der = base64Decode(primary.spki);
    const hash = new Uint8Array(await subtle.digest("SHA-256", der));
    const hex = [...hash.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(primary.id).toBe(hex);
  });
});

describe("pinned keys (update-keys.ts)", () => {
  test("every pinned key is an RSA-4096 SPKI whose id matches, one per slot", async () => {
    const slots = UPDATE_KEYS.map((k) => k.slot);
    expect(new Set(slots).size).toBe(slots.length);
    for (const k of UPDATE_KEYS) {
      expect(["primary", "secondary"]).toContain(k.slot);
      const der = base64Decode(k.spki);
      expect(await spkiKeyId(subtle, der)).toBe(k.id);
      const key = await subtle.importKey("spki", der, ALG, true, ["verify"]);
      expect((key.algorithm as any).modulusLength).toBe(4096);
    }
  });

  // The primary's SPKI SHA-256, as recorded in docs/runbook/ci-update-keys-and-update-host.md ("Pin
  // the public keys"). A changed key has to change both, so a swapped key cannot pass review as a
  // formatting edit.
  const PRIMARY_SHA256 = "fb4d33b6ea54ddb81a6a40ce50a61a6f9383b5850f27e2218045f5d3a07dab9a";

  test("the shipped primary: exactly one, RSA-4096, the recorded key, verifies RSASSA-PKCS1-v1_5 SHA-384", async () => {
    const primaries = UPDATE_KEYS.filter((k) => k.slot === "primary");
    expect(primaries).toHaveLength(1);
    const [k] = primaries;
    if (!k) throw new Error("no primary key");
    const der = base64Decode(k.spki);
    const hash = new Uint8Array(await subtle.digest("SHA-256", der));
    expect([...hash].map((b) => b.toString(16).padStart(2, "0")).join("")).toBe(PRIMARY_SHA256);
    expect(k.id).toBe(PRIMARY_SHA256.slice(0, 8));
    expect(await spkiKeyId(subtle, der)).toBe(k.id);
    const key = await subtle.importKey("spki", der, ALG, false, ["verify"]);
    expect(key.algorithm).toMatchObject({
      name: "RSASSA-PKCS1-v1_5",
      hash: { name: "SHA-384" },
      modulusLength: 4096,
    });
  });

  test("the runbook records the pinned primary's id and SHA-256, and no secondary yet", () => {
    const runbook = readFileSync(
      new URL("../../../docs/runbook/ci-update-keys-and-update-host.md", import.meta.url),
      "utf8",
    );
    const row = runbook.split("\n").find((l) => /^\| primary\s*\|/.test(l));
    expect(row).toContain(`\`${PRIMARY_SHA256.slice(0, 8)}\``);
    expect(row).toContain(`\`${PRIMARY_SHA256}\``);
    // The secondary is pinned in a later release; until then the shipped set is the primary.
    expect(UPDATE_KEYS.map((k) => k.slot)).toEqual(["primary"]);
  });

  test("a signature made as Cloud KMS makes it (raw PKCS#1 over a SHA-384 DigestInfo) verifies", async () => {
    // RSA_SIGN_RAW_PKCS1_4096 signs exactly the bytes it is sent, with PKCS#1 v1.5 type-1
    // padding; the signer sends the DER DigestInfo (SHA-384 prefix, then the 48-byte hash), as
    // the runbook's step 6 builds it. That is RSASSA-PKCS1-v1_5 SHA-384, so a pinned primary
    // alone must accept it. The padding is the same for every modulus length, so the file's
    // RSA-2048 primary signs here: a fresh RSA-4096 key took seconds to make, and longer on a
    // busy machine. The pinned keys' 4096 bits are checked in the tests above.
    const { createHash, createPrivateKey, privateEncrypt, constants } = await import("node:crypto");
    const pkcs8 = Buffer.from(await subtle.exportKey("pkcs8", primary.pair.privateKey));
    const privateKey = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
    const pin: PinnedKey = { id: primary.id, slot: "primary", spki: primary.spki };
    const body = manifest();
    const SHA384_DIGESTINFO = Buffer.from("3041300d060960864801650304020205000430", "hex");
    const digestInfo = Buffer.concat([
      SHA384_DIGESTINFO,
      createHash("sha384").update(signedBytes(body)).digest(),
    ]);
    const raw = privateEncrypt(
      { key: privateKey, padding: constants.RSA_PKCS1_PADDING },
      digestInfo,
    );
    const text = body + signatureComment([{ key: pin.id, sig: base64Encode(new Uint8Array(raw)) }]);
    const r = await verifyManifest(text, [pin], subtle);
    expect(r).toEqual({ ok: true, body, key: { id: pin.id, slot: "primary" } });
    const flipped = text.replace('vimmaSerial="2', 'vimmaSerial="3');
    expect((await verifyManifest(flipped, [pin], subtle)).ok).toBe(false);
  });
});

describe("parseManifest", () => {
  test("reads the channel, target, serial and the offer", () => {
    const r = parseManifest(
      manifest({ update: { vimmaUrgency: "security", vimmaAdvisories: "MFSA 2026-110" } }),
    );
    expect(r).toEqual({
      ok: true,
      manifest: {
        channel: "vimma",
        target: "Linux_x86_64-gcc3",
        serial: "20261028041207",
        update: {
          appVersion: "158.0.1",
          buildId: "20261028031500",
          displayVersion: "0.3.1",
          detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
          urgent: true,
          advisories: ["MFSA 2026-110"],
          assets: {},
          marUrl: "https://github.com/vimma-browser/vimma/releases/download/v0.3.1/x.mar",
        },
      },
    });
  });

  // The complete MAR Firefox's updater downloads for a tarball (spec §2, decision 5); its URL is
  // what decision 1 downloads without cookies.
  const PATCH = / {4}<patch [^\n]*\n/;
  const mar = (attrs: string) => manifest().replace(PATCH, `    <patch ${attrs}/>\n`);
  const MAR = "https://github.com/vimma-browser/vimma/releases/download/v0.3.1/x.mar";
  const good = `type="complete" size="98113536" hashFunction="sha512" hashValue="ab" URL="${MAR}"`;

  test("an <update> without a <patch> has no MAR", () => {
    const r = parseManifest(manifest().replace(PATCH, "")) as any;
    expect(r.ok).toBe(true);
    expect(r.manifest.update.marUrl).toBeNull();
  });

  test.each([
    ["a partial MAR (decision 5: complete MARs only)", good.replace("complete", "partial")],
    ["no type", good.replace('type="complete" ', "")],
    ["a download on plain http", good.replace("https://", "http://")],
    ["no URL", good.replace(/ URL="[^"]*"/, "")],
  ])("refuses a <patch> with %s", (_name, attrs) => {
    const r = parseManifest(mar(attrs));
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/^manifest: .*<patch>/);
  });

  // Firefox's parser reads elements by local name: a prefixed <x:update> or <x:patch> would be an
  // update to Firefox that this parser never sees.
  test.each([
    [
      "a prefixed <update>",
      (m: string) =>
        m.replace(/<(\/?)update /g, "<$1x:update ").replace("</update>", "</x:update>"),
    ],
    ["a prefixed <patch>", (m: string) => m.replace("<patch ", '<x:patch xmlns:x="urn:x" ')],
  ])("refuses %s", (_name, change) => {
    const r = parseManifest(change(manifest()));
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/prefixed/);
  });

  test("refuses two <patch> elements, so Firefox can pick no MAR the download rule misses", () => {
    const two = manifest().replace(PATCH, (line) => line + line);
    const r = parseManifest(two);
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/more than one <patch>/);
  });

  test("an empty <updates> offers nothing but still carries its serial", () => {
    expect(parseManifest(manifest({ update: null }))).toMatchObject({
      ok: true,
      manifest: { serial: "20261028041207", update: null },
    });
    const selfClosing =
      '<?xml version="1.0"?>\n<updates vimmaChannel="vimma" vimmaTarget="t" vimmaSerial="20261028041207"/>\n';
    expect(parseManifest(selfClosing)).toMatchObject({ ok: true, manifest: { update: null } });
  });

  const H = (c: string) => c.repeat(128);
  const DL = "https://github.com/vimma-browser/vimma/releases/download/v0.3.1";
  const withAssets = (children: string) => manifest().replace(/ {4}<patch [^\n]*\n/, children);
  const tarball = `    <vimmaTarball size="86804240" hashFunction="sha512" hashValue="${H("a")}" URL="${DL}/vimma-0.3.1-linux-x86_64.tar.xz"/>\n`;
  const appimage = `    <vimmaAppImage size="111966712" hashFunction="sha512" hashValue="${H("b")}" URL="${DL}/vimma-0.3.1-x86_64.AppImage"/>\n`;
  const deb = `    <vimmaDeb size="87718612" hashFunction="sha512" hashValue="${H("c")}" URL="${DL}/vimma_0.3.1_amd64.deb"/>\n`;
  const rpm = `    <vimmaRpm size="87921340" hashFunction="sha512" hashValue="${H("f")}" URL="${DL}/vimma-0.3.1-1.x86_64.rpm"/>\n`;

  test("reads each package's size and SHA-512 (the release pipeline's asset elements)", () => {
    const r = parseManifest(withAssets(tarball + appimage + deb + rpm)) as any;
    expect(r.manifest.update.assets).toEqual({
      tarball: { size: 86804240, sha512: H("a"), url: `${DL}/vimma-0.3.1-linux-x86_64.tar.xz` },
      appimage: { size: 111966712, sha512: H("b"), url: `${DL}/vimma-0.3.1-x86_64.AppImage` },
      deb: { size: 87718612, sha512: H("c"), url: `${DL}/vimma_0.3.1_amd64.deb` },
      rpm: { size: 87921340, sha512: H("f"), url: `${DL}/vimma-0.3.1-1.x86_64.rpm` },
    });
    const one = parseManifest(withAssets(deb)) as any;
    expect(one.manifest.update.assets).toEqual({
      deb: { size: 87718612, sha512: H("c"), url: `${DL}/vimma_0.3.1_amd64.deb` },
    });
  });

  test.each([
    ["a hash that is not SHA-512", rpm.replace(H("f"), "f".repeat(64))],
    ["a download on plain http", rpm.replace("https://", "http://")],
    ["two of them", rpm + rpm],
  ])("refuses a <vimmaRpm> with %s", (_name, children) => {
    const r = parseManifest(withAssets(children));
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/^manifest: .*<vimmaRpm>/);
  });

  test.each([
    ["another hash function", deb.replace('"sha512"', '"sha256"')],
    ["a hash that is not 128 hex digits", deb.replace(H("c"), "c".repeat(64))],
    ["an upper-case hash", deb.replace(H("c"), "C".repeat(128))],
    ["a size that is not digits", deb.replace('"87718612"', '"-1"')],
    ["a download on plain http", deb.replace("https://", "http://")],
    ["the same package twice", deb + deb],
    ["no hash", deb.replace(/ hashValue="[^"]*"/, "")],
  ])("refuses an asset with %s", (_name, children) => {
    const r = parseManifest(withAssets(children));
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/^manifest: /);
  });

  const dmg = `    <vimmaDmg size="110809760" hashFunction="sha512" hashValue="${H("e")}" URL="${DL}/vimma-0.3.1-macos-aarch64.dmg"/>\n`;

  test("reads the macOS manifest's <vimmaDmg> (macos-homebrew decision 18)", () => {
    const r = parseManifest(withAssets(dmg)) as any;
    expect(r.manifest.update.assets).toEqual({
      dmg: { size: 110809760, sha512: H("e"), url: `${DL}/vimma-0.3.1-macos-aarch64.dmg` },
    });
  });

  test.each([
    ["a hash that is not SHA-512", dmg.replace(H("e"), "e".repeat(64))],
    ["a download on plain http", dmg.replace("https://", "http://")],
    ["two of them", dmg + dmg],
  ])("refuses a <vimmaDmg> with %s", (_name, children) => {
    const r = parseManifest(withAssets(children));
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/^manifest: .*<vimmaDmg>/);
  });

  test("offerAssets keeps only well-formed entries (a saved result read back)", () => {
    const good = { size: 1, sha512: H("d") };
    expect(offerAssets({ deb: good, tarball: { size: "1", sha512: H("d") }, x: good })).toEqual({
      deb: good,
    });
    expect(offerAssets({ appimage: { size: 1, sha512: "d".repeat(64) } })).toEqual({});
    expect(offerAssets(null)).toEqual({});
    expect(offerAssets([good])).toEqual({});
    expect(offerAssets({ dmg: good, x: good })).toEqual({ dmg: good });
    expect(offerAssets({ rpm: good })).toEqual({ rpm: good });
  });

  test("offerAssets keeps a saved download URL only when it is https (decision 19)", () => {
    const url = `${DL}/vimma-0.3.1-x86_64.AppImage`;
    expect(offerAssets({ appimage: { size: 1, sha512: H("d"), url } })).toEqual({
      appimage: { size: 1, sha512: H("d"), url },
    });
    for (const bad of ["http://example.com/x", 7, "", "javascript:x"]) {
      expect(offerAssets({ appimage: { size: 1, sha512: H("d"), url: bad } })).toEqual({
        appimage: { size: 1, sha512: H("d") },
      });
    }
  });

  // #1237: RegExp.test reads an array as its text, so ["12345678901234"] passed as a serial.
  const SAVED = {
    appVersion: "999.0",
    buildId: "20991231000000",
    displayVersion: "0.9.0-nightly.20991231",
    detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.9.0",
    urgent: true,
    advisories: ["MFSA 2099-01"],
    assets: { deb: { size: 1, sha512: H("d") } },
    marUrl: `${DL}/vimma.mar`,
  };

  test("savedOffer keeps a well-formed saved offer, field by field", () => {
    expect(savedOffer(SAVED)).toEqual(SAVED);
    expect(savedOffer({ ...SAVED, extra: "x" })).toEqual(SAVED);
    const { marUrl, ...noMar } = SAVED;
    expect(marUrl).toMatch(/^https:/);
    expect(savedOffer(noMar)).toEqual({ ...noMar, marUrl: null });
    expect(savedOffer({ ...SAVED, marUrl: "http://example.com/x.mar" })).toEqual({
      ...SAVED,
      marUrl: null,
    });
    expect(savedOffer({ ...SAVED, assets: [1] })).toEqual({ ...SAVED, assets: {} });
  });

  test.each([
    ["appVersion", ["999.0"]],
    ["appVersion", "999"],
    ["buildId", ["20991231000000"]],
    ["buildId", 20991231000000],
    ["buildId", "not digits"],
    ["displayVersion", ["0.9.0"]],
    ["displayVersion", "1.0.0; rm -rf ~"],
    ["detailsUrl", ["https://x/"]],
    ["detailsUrl", "http://x/"],
    ["urgent", "true"],
    ["advisories", "MFSA 2099-01"],
    ["advisories", [["MFSA 2099-01"]]],
    ["advisories", ["<b>x</b>"]],
  ])("savedOffer refuses a saved %s of %j", (field, value) => {
    expect(savedOffer({ ...SAVED, [field]: value })).toBeNull();
  });

  test("savedOffer refuses what is not an offer object", () => {
    for (const v of [null, undefined, "x", 1, [SAVED]]) expect(savedOffer(v)).toBeNull();
  });

  test("savedSerial keeps only a 14-digit string", () => {
    expect(savedSerial("20991231000000")).toBe("20991231000000");
    for (const v of [["20991231000000"], 20991231000000, "2099123100000", null, undefined]) {
      expect(savedSerial(v)).toBeNull();
    }
  });

  test("savedKey keeps a string id and a known slot, and nothing else", () => {
    expect(savedKey({ id: "k", slot: "primary", x: 1 })).toEqual({ id: "k", slot: "primary" });
    expect(savedKey({ id: "k", slot: "secondary" })).toEqual({ id: "k", slot: "secondary" });
    for (const v of [
      { id: ["k"], slot: "primary" },
      { id: "k", slot: ["primary"] },
      { id: "k", slot: "other" },
      { id: "k" },
      ["k"],
      "k",
      null,
    ]) {
      expect(savedKey(v)).toBeNull();
    }
  });

  test("entities in attributes are decoded", () => {
    const r = parseManifest(
      manifest({
        update: { detailsURL: "https://github.com/vimma-browser/vimma/releases?a=1&amp;b=2" },
      }),
    );
    expect((r as any).manifest.update.detailsUrl).toBe(
      "https://github.com/vimma-browser/vimma/releases?a=1&b=2",
    );
  });

  test("comments are skipped in linear time; one that never closes is refused", () => {
    const many = manifest().replace("<updates ", `${"<!-- a -->".repeat(5000)}\n<updates `);
    expect(parseManifest(many).ok).toBe(true);
    const tags = manifest({ update: null }).replace(
      "</updates>",
      `${"<update\t".repeat(5000)}</updates>`,
    );
    expect(parseManifest(tags)).toEqual({ ok: false, reason: "manifest: <update> is not closed" });
    const open = manifest().replace("</updates>", `${"<!--".repeat(5000)}</updates>`);
    expect(parseManifest(open)).toEqual({ ok: false, reason: "manifest: a comment is not closed" });
  });

  test("attributes are read in one scan, whatever whitespace separates them", () => {
    const spaced = manifest().replace(
      ' vimmaTarget="',
      `\n\t${"\t".repeat(200_000)} vimmaTarget="`,
    );
    expect(parseManifest(spaced)).toMatchObject({ ok: true, manifest: { channel: "vimma" } });
    const started = performance.now();
    for (const body of [
      manifest().replace("<updates ", `<updates ${"\t".repeat(200_000)}!`),
      manifest().replace("<updates ", `<updates ${"\t a".repeat(100_000)} `),
      manifest().replace("<updates ", `<updates a${"a".repeat(200_000)} `),
      manifest().replace("<updates ", `<updates a="${"b".repeat(200_000)}`),
    ]) {
      expect(parseManifest(body)).toEqual({
        ok: false,
        reason: "manifest: <updates> has malformed attributes",
      });
    }
    expect(performance.now() - started).toBeLessThan(budget(2000));
    for (const bad of [
      manifest().replace('" vimmaTarget', '"vimmaTarget'),
      manifest().replace('vimmaTarget="', 'vimmaTarget = "'),
      manifest().replace('vimmaChannel="vimma"', 'vimmaChannel="vi<mma"'),
      manifest().replace('vimmaChannel="vimma"', "vimmaChannel='vimma'"),
      manifest().replace('vimmaChannel="vimma"', 'vimmaChannel="vimma'),
      manifest().replace("vimmaChannel=", "1vimmaChannel="),
    ]) {
      expect(parseManifest(bad).ok).toBe(false);
    }
    const selfClosing = manifest({ update: null }).replace(">\n</updates>", " \t/>");
    expect(parseManifest(selfClosing)).toMatchObject({ ok: true, manifest: { update: null } });
  });

  test.each([
    ["not XML", "hello\n"],
    ["two updates", manifest().replace("</updates>", '<update appVersion="1"></update></updates>')],
    ["a DOCTYPE", manifest().replace("<updates", "<!DOCTYPE x>\n<updates")],
    ["no serial", manifest().replace(/ vimmaSerial="\d+"/, "")],
    ["a serial that is not a time", manifest({ serial: "2026" })],
    ["a version that is not SemVer", manifest({ update: { displayVersion: "0.3.1; rm -rf ~" } })],
    ["a Firefox version with spaces", manifest({ update: { appVersion: "158 .0" } })],
    ["a build ID that is not digits", manifest({ update: { buildID: "2026-10-28" } })],
    ["details on plain http", manifest({ update: { detailsURL: "http://example.com/" } })],
    ["an unknown urgency", manifest({ update: { vimmaUrgency: "panic" } })],
    ["duplicate attributes", manifest({ update: { type: 'minor" type="major' } })],
  ])("refuses %s", (_name, body) => {
    const r = parseManifest(body);
    expect(r.ok).toBe(false);
    expect((r as any).reason).toMatch(/^manifest: /);
  });
});

/** A Firefox-like version comparison for the tests (the host passes Services.vc.compare). */
const compare = (a: string, b: string) => {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
};

describe("judgeManifest (§4 rules 2 to 4)", () => {
  const running = {
    channel: "vimma",
    target: "Linux_x86_64-gcc3",
    appVersion: "158.0",
    buildId: "20261020000000",
    displayVersion: "0.3.0",
    serial: null as string | null,
    now: Date.parse("2026-10-29T00:00:00Z"),
  };
  const parsed = (o?: Parameters<typeof manifest>[0]) =>
    (parseManifest(manifest(o)) as any).manifest;

  test("a serial more than a day ahead of the clock is refused; up to a day is accepted", () => {
    const at = (iso: string) => ({ ...running, now: Date.parse(iso) });
    // serial 2026-10-28 04:12:07 UTC
    expect(judgeManifest(parsed(), at("2026-10-27T04:12:08Z"), compare).ok).toBe(true);
    expect(judgeManifest(parsed(), at("2026-10-27T04:12:06Z"), compare)).toEqual({
      ok: false,
      reason: "future: serial 20261028041207 is more than a day ahead of this clock",
    });
  });

  test("a newer Firefox version is offered", () => {
    expect(judgeManifest(parsed(), running, compare)).toMatchObject({
      ok: true,
      serial: "20261028041207",
      offer: { displayVersion: "0.3.1", appVersion: "158.0.1" },
    });
  });

  test("channel and target mismatches are refused", () => {
    expect(judgeManifest(parsed({ channel: "vimma-nightly" }), running, compare)).toEqual({
      ok: false,
      reason: 'channel: the manifest is for "vimma-nightly", this install is on "vimma"',
    });
    expect(judgeManifest(parsed({ target: "Darwin_aarch64-gcc3" }), running, compare)).toEqual({
      ok: false,
      reason:
        'target: the manifest is for "Darwin_aarch64-gcc3", this install is "Linux_x86_64-gcc3"',
    });
  });

  test("replay: a serial below the one accepted, or below this build, is refused; equal is accepted", () => {
    const seen = { ...running, serial: "20261028041208" };
    expect(judgeManifest(parsed(), seen, compare)).toEqual({
      ok: false,
      reason: "replay: serial 20261028041207 is older than 20261028041208, already accepted",
    });
    expect(judgeManifest(parsed(), { ...running, serial: "20261028041207" }, compare).ok).toBe(
      true,
    );
    const newer = { ...running, buildId: "20261101000000" };
    expect(judgeManifest(parsed({ update: null }), newer, compare)).toEqual({
      ok: false,
      reason: "replay: serial 20261028041207 is older than this build (20261101000000)",
    });
  });

  test("downgrade: an older or equal build is no offer, not an error", () => {
    const older = parsed({ update: { appVersion: "157.0.1" } });
    expect(judgeManifest(older, running, compare)).toMatchObject({ ok: true, offer: null });
    const sameFx = { ...running, appVersion: "158.0.1" };
    const at = (buildID: string) => judgeManifest(parsed({ update: { buildID } }), sameFx, compare);
    expect(at("20261019000000")).toMatchObject({ ok: true, offer: null });
    expect(at("20261020000000")).toMatchObject({ ok: true, offer: null });
    expect(at("20261021000000")).toMatchObject({ ok: true, offer: { buildId: "20261021000000" } });
  });

  // #563: a release whose packaged application.ini has a later build ID than its binary offered
  // itself to itself. The Vimma version this build already is is never an update.
  test("the Vimma version already running is no offer, whatever its build ID", () => {
    const self = { ...running, appVersion: "158.0.1", displayVersion: "0.3.1" };
    const later = parsed({ update: { buildID: "20261027213312" } });
    expect(judgeManifest(later, self, compare)).toMatchObject({ ok: true, offer: null });
    expect(judgeManifest(later, { ...self, displayVersion: "0.3.0" }, compare)).toMatchObject({
      ok: true,
      offer: { displayVersion: "0.3.1" },
    });
  });

  test("build IDs compare as numbers, not strings", () => {
    const sameFx = { ...running, appVersion: "158.0.1", buildId: "9" };
    const r = judgeManifest(parsed({ update: { buildID: "10" } }), sameFx, compare);
    expect(r).toMatchObject({ ok: true, offer: { buildId: "10" } });
  });

  test("an empty manifest is accepted and offers nothing", () => {
    expect(judgeManifest(parsed({ update: null }), running, compare)).toEqual({
      ok: true,
      serial: "20261028041207",
      offer: null,
    });
  });
});

describe("staleDays (§4 rule 5)", () => {
  const at = (iso: string) => Date.parse(iso);
  test("a release feed older than 45 days and a nightly one older than 7 are stale", () => {
    const serial = "20261001000000";
    expect(staleDays(serial, "vimma", at("2026-11-15T00:00:00Z"))).toBeNull();
    expect(staleDays(serial, "vimma", at("2026-11-16T00:00:01Z"))).toBe(46);
    expect(staleDays(serial, "vimma-nightly", at("2026-10-08T00:00:00Z"))).toBeNull();
    expect(staleDays(serial, "vimma-nightly", at("2026-10-09T12:00:00Z"))).toBe(8);
  });
});

describe("updateNotice (§5, the rows delivery 1 has)", () => {
  const offer = { displayVersion: "0.3.1", urgent: false };
  const state = {
    enabled: true,
    installType: "tarball" as const,
    offer: null as { displayVersion: string; urgent: boolean } | null,
    refusals: 0,
    staleDays: null as number | null,
  };

  test("nothing when up to date, before any check, or when the host did not answer", () => {
    expect(updateNotice(state)).toBeNull();
  });

  test("an offer: ⇡ 0.3.1 available, dim; urgent: red, and says what to type", () => {
    expect(updateNotice({ ...state, offer })).toEqual({
      text: "⇡ 0.3.1 available",
      tone: "info",
    });
    expect(updateNotice({ ...state, offer: { ...offer, urgent: true } })).toEqual({
      text: "⇡ 0.3.1 security: :update",
      tone: "urgent",
    });
  });

  test("three refused manifests in a row: updates: check failed; fewer: nothing", () => {
    expect(updateNotice({ ...state, refusals: 2 })).toBeNull();
    expect(updateNotice({ ...state, refusals: 3 })).toEqual({
      text: "updates: check failed",
      tone: "warn",
    });
  });

  test("a stale feed says so; an offer wins over it", () => {
    expect(updateNotice({ ...state, staleDays: 46 })).toEqual({
      text: "updates: no news for 46 days",
      tone: "warn",
    });
    expect(updateNotice({ ...state, staleDays: 46, offer })?.text).toBe("⇡ 0.3.1 available");
  });

  test("an AppImage already replaced: ⇡ 0.3.1 on restart, dim; urgent: red (§5)", () => {
    expect(updateNotice({ ...state, installType: "appimage", offer, staged: true })).toEqual({
      text: "⇡ 0.3.1 on restart",
      tone: "info",
    });
    expect(
      updateNotice({
        ...state,
        installType: "appimage",
        offer: { ...offer, urgent: true },
        staged: true,
      }),
    ).toEqual({ text: "⇡ 0.3.1 security: :restart", tone: "urgent" });
  });

  test("checks off or a source build: nothing, offer or not (decision 14)", () => {
    expect(updateNotice({ ...state, enabled: false, offer, staleDays: 50 })).toBeNull();
    expect(updateNotice({ ...state, installType: "source", offer })).toBeNull();
  });

  test("checks off while the startup notice lasts: updates: off, dim (decision 38)", () => {
    const off = { ...state, enabled: false, offShown: true };
    expect(updateNotice(off)).toEqual({ text: "updates: off", tone: "info" });
    expect(updateNotice({ ...off, offer, staleDays: 50, refusals: 3 })?.text).toBe("updates: off");
    expect(updateNotice({ ...off, offShown: false })).toBeNull();
    expect(updateNotice({ ...off, installType: "source" })).toBeNull();
    // On is on: the flag means nothing while checks run.
    expect(updateNotice({ ...state, offShown: true })).toBeNull();
  });
});

describe("offNotice (decision 38: updates: off for a few seconds, once per session)", () => {
  const off = { enabled: false, installType: "tarball" as const };

  test("the first time checks are seen off, the clock starts and the notice shows", () => {
    expect(offNotice({ ...off, since: null, now: 1000 })).toEqual({ since: 1000, shown: true });
  });

  test("it shows for OFF_NOTICE_MS, then hides for the rest of the session", () => {
    expect(OFF_NOTICE_MS).toBeGreaterThanOrEqual(3000);
    expect(OFF_NOTICE_MS).toBeLessThanOrEqual(10000);
    const at = (now: number) => offNotice({ ...off, since: 1000, now });
    expect(at(1000 + OFF_NOTICE_MS - 1)).toEqual({ since: 1000, shown: true });
    expect(at(1000 + OFF_NOTICE_MS)).toEqual({ since: 1000, shown: false });
    expect(at(1000 + 86400000)).toEqual({ since: 1000, shown: false });
  });

  test("checks on: no clock; turned off later in the session, it starts then, once", () => {
    expect(offNotice({ ...off, enabled: true, since: null, now: 5 })).toEqual({
      since: null,
      shown: false,
    });
    // On again and off again after it was shown: the clock is not restarted.
    expect(offNotice({ ...off, enabled: true, since: 1000, now: 2000 })).toEqual({
      since: 1000,
      shown: false,
    });
    expect(offNotice({ ...off, since: 1000, now: 1000 + OFF_NOTICE_MS + 5 }).shown).toBe(false);
  });

  test("a source build or an install type not known yet: no clock", () => {
    for (const installType of ["source", null] as const) {
      expect(offNotice({ ...off, installType, since: null, now: 5 })).toEqual({
        since: null,
        shown: false,
      });
    }
  });
});

describe("the status-bar segment", () => {
  const base = { mode: "normal" as const };
  test("the notice is a right-side segment in its tone's colour, a theme token", () => {
    const tones = [
      ["info", "--vimma-fg-dim"],
      ["urgent", "--vimma-text-error"],
      ["warn", "--vimma-text-yellow"],
    ] as const;
    for (const [tone, fg] of tones) {
      const s = statusSegments({ ...base, update: { text: "⇡ 0.3.1 available", tone } }).find(
        (x) => x.id === "update",
      );
      expect(s).toMatchObject({ side: "right", fg, text: "⇡ 0.3.1 available" });
      expect(THEME_TOKENS.map((t) => t.name)).toContain(fg);
    }
    expect(statusSegments(base).some((s) => s.id === "update")).toBe(false);
  });

  test("an urgent notice outlasts the title; a plain one gives way before it", () => {
    const seg = (tone: "info" | "urgent") =>
      statusSegments({ ...base, update: { text: "x", tone } }).find(
        (s) => s.id === "update",
      ) as any;
    expect(seg("urgent").priority).toBeLessThan(5);
    expect(seg("info").priority).toBeGreaterThan(5);
  });
});

describe("install type (§3)", () => {
  test.each([
    [{ packaged: false, marker: null }, "source"],
    [{ packaged: false, marker: "vimma-package=deb\n" }, "source"],
    [{ packaged: true, marker: null }, "tarball"],
    [{ packaged: true, marker: "vimma-package=deb\n" }, "deb"],
    [{ packaged: true, marker: "vimma-package=rpm\n" }, "rpm"],
    [{ packaged: true, marker: "vimma-package=aur\n" }, "aur"],
    [{ packaged: true, marker: "vimma-package=pkgbuild-release\n" }, "pkgbuild-release"],
    [{ packaged: true, marker: "vimma-package=appimage\n" }, "appimage"],
    [{ packaged: true, marker: "vimma-package=flatpak\n" }, "flatpak"],
    [{ packaged: true, marker: "vimma-package=pacman\n" }, "pacman"],
    [{ packaged: true, marker: "vimma-package=nix\n" }, "nix"],
    [{ packaged: true, marker: "" }, "packaged"],
    [{ packaged: true, marker: "vimma-package=snap\n" }, "packaged"],
  ])("%j → %s", (input, type) => {
    expect(installTypeFrom(input)).toBe(type);
  });

  // The lines tools/package/package.ts writes; only an unmarked install is a tarball, and only a
  // tarball is told to unpack over its install directory (a .deb's belongs to dpkg).
  test.each([
    ["vimma-package=deb\n", null, "deb", /sudo apt install \.\/vimma_0\.3\.1_amd64\.deb$/],
    ["vimma-package=appimage\n", "/home/u/V.AppImage", "appimage", /x86_64\.AppImage &&/],
    ["vimma-package=pkgbuild-release\n", null, "pkgbuild-release", /makepkg -si$/],
    ["vimma-package=aur\n", null, "aur", /^yay -Syu vimma-bin$/],
    [null, null, "tarball", / && tar -xJf vimma-0\.3\.1-linux-x86_64\.tar\.xz -C \/usr\/lib$/],
  ])("marker %j → %s's own hint", (marker, appImage, type, command) => {
    const got = installTypeFrom({ packaged: true, marker });
    expect(got).toBe(type);
    const offer = {
      appVersion: "158.0.1",
      buildId: "20261028031500",
      displayVersion: "0.3.1",
      detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
      urgent: false,
      advisories: [],
      assets: {},
    };
    const steps = updateSteps(got, offer, { installDir: "/usr/lib/vimma", appImage });
    expect(steps.commands).toHaveLength(1);
    expect(steps.commands[0]).toMatch(command);
    expect(/\btar\b/.test(steps.commands[0] ?? "")).toBe(type === "tarball");
  });
});

describe("install type on macOS (macos-homebrew decisions 8 and 19)", () => {
  const mac = { marker: null, platform: "macosx" };
  test.each([
    [{ ...mac, packaged: false, appPath: "/Applications/Vimma.app", caskroom: true }, "source"],
    [{ ...mac, packaged: true, appPath: "/Applications/Vimma.app", caskroom: true }, "homebrew"],
    [{ ...mac, packaged: true, appPath: "/Applications/Vimma.app", caskroom: false }, "dmg"],
    [{ ...mac, packaged: true, appPath: "/Users/u/Applications/Vimma.app", caskroom: true }, "dmg"],
    [{ ...mac, packaged: true, appPath: null, caskroom: true }, "dmg"],
    [
      { ...mac, packaged: true, marker: "vimma-package=deb\n", appPath: null, caskroom: false },
      "dmg",
    ],
  ])("%j → %s", (input, type) => {
    expect(installTypeFrom(input)).toBe(type);
  });

  test("a Caskroom and an /Applications path change nothing on Linux", () => {
    const facts = { appPath: "/Applications/Vimma.app", caskroom: true };
    expect(
      installTypeFrom({
        packaged: true,
        marker: null,
        platform: "linux",
        ...facts,
      }),
    ).toBe("tarball");
    expect(
      installTypeFrom({
        packaged: true,
        marker: "vimma-package=deb\n",
        platform: "linux",
        ...facts,
      }),
    ).toBe("deb");
  });

  test.each([
    ["/Applications/Vimma.app/Contents/Resources", "/Applications/Vimma.app"],
    ["/Applications/Vimma.app/Contents/Resources/", "/Applications/Vimma.app"],
    ["/Users/u/My Apps/Vimma.app/Contents/Resources", "/Users/u/My Apps/Vimma.app"],
    ["/usr/lib/vimma", null],
    ["/Applications/Vimma.app/Contents/MacOS", null],
  ])("appBundleOf(%j) → %j", (gre, app) => {
    expect(appBundleOf(gre)).toBe(app);
  });
});

describe("updateSteps (:update and about:vimma)", () => {
  const offer: Offer = {
    appVersion: "158.0.1",
    buildId: "20261028031500",
    displayVersion: "0.3.1",
    detailsUrl: "https://github.com/vimma-browser/vimma/releases/tag/v0.3.1",
    urgent: false,
    advisories: [],
    assets: {},
  };
  const H = (c: string) => c.repeat(128);
  const hashed: Offer = {
    ...offer,
    assets: {
      tarball: { size: 3, sha512: H("a") },
      appimage: { size: 4, sha512: H("b") },
      deb: { size: 5, sha512: H("c") },
      rpm: { size: 6, sha512: H("d") },
    },
  };
  const where = { installDir: "/home/u/apps/vimma", appImage: null };
  const dl = "https://github.com/vimma-browser/vimma/releases/download/v0.3.1";
  const curl = "curl -fL --proto =https";

  test("pkgbuild-release: the exact mkdir … && makepkg -si command (decision 24)", () => {
    expect(updateSteps("pkgbuild-release", offer, where).commands).toEqual([
      "mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO https://github.com/vimma-browser/vimma/releases/latest/download/PKGBUILD && makepkg -si",
    ]);
  });

  test("aur: the AUR helper", () => {
    const s = updateSteps("aur", offer, where);
    expect(s.text).toMatch(/AUR helper/);
    expect(s.commands).toEqual(["yay -Syu vimma-bin"]);
  });

  test("deb: download, check the signed manifest's SHA-512, then install it with apt", () => {
    expect(updateSteps("deb", hashed, where).commands).toEqual([
      `${curl} -o vimma_0.3.1_amd64.deb ${dl}/vimma_0.3.1_amd64.deb` +
        ` && echo '${H("c")}  vimma_0.3.1_amd64.deb' | sha512sum -c -` +
        " && sudo apt install ./vimma_0.3.1_amd64.deb",
    ]);
    const pre = { ...offer, displayVersion: "0.4.0-rc.1" };
    expect(updateSteps("deb", pre, where).commands[0]).toContain("vimma_0.4.0~rc.1_amd64.deb");
  });

  // One .rpm serves Fedora and openSUSE (spec rpm-package): a command for each one's package
  // manager. The .rpm carries Vimma's package signature (spec package-repositories, decision
  // 9), which zypper refuses without the key, even with --allow-unsigned-rpm: the command
  // imports the key first.
  test("rpm: download and check it, then install it with dnf or zypper", () => {
    const s = updateSteps("rpm", hashed, where);
    expect(s.text).toMatch(/dnf.*Fedora.*zypper.*openSUSE/);
    const fetch =
      `${curl} -o vimma-0.3.1-1.x86_64.rpm ${dl}/vimma-0.3.1-1.x86_64.rpm` +
      ` && echo '${H("d")}  vimma-0.3.1-1.x86_64.rpm' | sha512sum -c -`;
    // The key is pinned by its SHA-256, because rpm trusts an imported key for every repository:
    // the update host alone must not choose it.
    const key =
      "curl -fsSL --proto =https -o vimma-packages.asc https://updates.vimma.dev/vimma-packages.asc" +
      ` && echo '${PACKAGE_KEY_SHA256}  vimma-packages.asc' | sha256sum -c -` +
      " && sudo rpm --import vimma-packages.asc";
    expect(s.commands).toEqual([
      `${fetch} && sudo dnf install ./vimma-0.3.1-1.x86_64.rpm`,
      `${fetch} && ${key} && sudo zypper install ./vimma-0.3.1-1.x86_64.rpm`,
    ]);
    const pre = { ...offer, displayVersion: "0.4.0-rc.1" };
    for (const c of updateSteps("rpm", pre, where).commands) {
      expect(c).toContain("./vimma-0.4.0~rc.1-1.x86_64.rpm");
      expect(c).not.toContain("sha512sum");
    }
  });

  test("the pinned package key is the committed configs/package-signing/vimma-packages.asc", () => {
    const committed = readFileSync(
      new URL("../../../configs/package-signing/vimma-packages.asc", import.meta.url),
    );
    expect(PACKAGE_KEY_SHA256).toBe(createHash("sha256").update(committed).digest("hex"));
  });

  // Behaviour 2: Firefox's updater cannot apply in a directory Vimma cannot write.
  test("a tarball Vimma cannot write: its owner updates it, with the same commands", () => {
    const own = updateSteps("tarball", hashed, where);
    const ro = updateSteps("tarball", hashed, { ...where, writable: false });
    expect(ro.text).toBe(
      "Vimma cannot write /home/u/apps/vimma, so it cannot update itself: update it as the " +
        "directory's owner, or reinstall. As its owner, quit Vimma, then unpack the new " +
        "tarball over this install:",
    );
    expect(ro.commands).toEqual(own.commands);
    expect(updateSteps("tarball", hashed, { ...where, writable: true })).toEqual(own);
  });

  test("tarball: quit, download and check it, then unpack over the install's parent, quoted", () => {
    const s = updateSteps("tarball", hashed, {
      installDir: "/home/u/my apps/vimma",
      appImage: null,
    });
    expect(s.text).toMatch(/^Quit Vimma/);
    expect(s.commands).toEqual([
      `${curl} -o vimma-0.3.1-linux-x86_64.tar.xz ${dl}/vimma-0.3.1-linux-x86_64.tar.xz` +
        ` && echo '${H("a")}  vimma-0.3.1-linux-x86_64.tar.xz' | sha512sum -c -` +
        ` && tar -xJf vimma-0.3.1-linux-x86_64.tar.xz -C '/home/u/my apps'`,
    ]);
  });

  test("appimage: download next to the file, check it, and rename it over, quoted", () => {
    const s = updateSteps("appimage", hashed, {
      installDir: "/tmp/.mount_v/usr/lib/vimma",
      appImage: "/home/u/it's.AppImage",
      appDir: "/tmp/.mount_v",
      marker: "vimma-package=appimage\n",
    });
    const next = "'/home/u/it'\\''s.AppImage.new'";
    expect(s.commands).toEqual([
      `${curl} -o ${next} ${dl}/vimma-0.3.1-x86_64.AppImage` +
        ` && echo '${H("b")}  /home/u/it'\\''s.AppImage.new' | sha512sum -c -` +
        ` && chmod +x ${next} && mv ${next} '/home/u/it'\\''s.AppImage'`,
    ]);
  });

  test("every download fails on an HTTP error and refuses anything but https (V-07)", () => {
    for (const type of ["deb", "rpm", "tarball", "appimage"] as const) {
      for (const o of [offer, hashed]) {
        for (const command of updateSteps(type, o, where).commands) {
          expect(command.startsWith(`${curl} -o `), `${type}: ${command}`).toBe(true);
          expect(command).not.toMatch(/\| *(?:tar|sh|bash)\b/);
        }
      }
    }
  });

  test("without a hash in the manifest the download is still checked for errors, not hashed", () => {
    expect(updateSteps("deb", offer, where).commands).toEqual([
      `${curl} -o vimma_0.3.1_amd64.deb ${dl}/vimma_0.3.1_amd64.deb` +
        " && sudo apt install ./vimma_0.3.1_amd64.deb",
    ]);
    const onlyDeb = { ...offer, assets: { deb: hashed.assets.deb } };
    expect(updateSteps("tarball", onlyDeb, where).commands[0]).not.toContain("sha512sum");
  });

  test("the checked commands run: a matching file installs, a different one stops before", () => {
    const dir = mkdtempSync(join(tmpdir(), "vimma-steps-"));
    try {
      const file = join(dir, "x.AppImage");
      writeFileSync(file, "old");
      const body = "new appimage";
      const sha512 = createHash("sha512").update(body).digest("hex");
      const fake = join(dir, "curl");
      // A curl that writes the "download" to its -o argument.
      writeFileSync(
        fake,
        `#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\nprintf '%s' "$BODY" > "$2"\n`,
        { mode: 0o755 },
      );
      const run = (hash: string) => {
        const o = { ...offer, assets: { appimage: { size: body.length, sha512: hash } } };
        const [cmd = ""] = updateSteps("appimage", o, {
          installDir: join(dir, "usr"),
          appImage: file,
          appDir: dir,
          marker: "vimma-package=appimage\n",
        }).commands;
        // In the temp dir: a command with a relative path never writes into the checkout.
        return spawnSync("sh", ["-c", cmd], {
          cwd: dir,
          env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, BODY: body },
        }).status;
      };
      expect(run(H("0"))).not.toBe(0);
      expect(readFileSync(file, "utf8")).toBe("old");
      expect(run(sha512)).toBe(0);
      expect(readFileSync(file, "utf8")).toBe(body);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("homebrew: brew upgrade --cask vimma (macos-homebrew decision 8)", () => {
    const s = updateSteps("homebrew", hashed, where);
    expect(s.commands).toEqual(["brew upgrade --cask vimma"]);
    expect(s.text).toMatch(/Homebrew/);
    expect(s.link).toBe(offer.detailsUrl);
  });

  // Spec nix-package, decision 7: the marker alone types a Nix install. Nothing else Vimma could
  // read about the store (a GRE directory under /nix/store, NIX_* variables, which every program
  // a Nix user starts inherits) takes part, and a near miss is a package this version does not
  // know, whose steps are words only.
  test("the marker vimma-package=nix gives the install type nix", () => {
    expect(installTypeFrom({ packaged: true, marker: "vimma-package=nix\n" })).toBe("nix");
    expect(installTypeFrom({ packaged: true, marker: "vimma-package=nix" })).toBe("nix");
    expect(installTypeFrom({ packaged: false, marker: "vimma-package=nix\n" })).toBe("source");
    for (const marker of [
      "vimma-package=nixos\n",
      "vimma-package=Nix\n",
      "vimma-package=nix x\n",
    ]) {
      expect(installTypeFrom({ packaged: true, marker })).toBe("packaged");
    }
    // A store path and Nix's variables, as a caller that still read them would pass them;
    // installTypeFrom's signature takes neither, so they must change nothing.
    const store = {
      packaged: true,
      marker: null,
      installDir: "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-vimma-0.3.1/lib/vimma",
      env: { NIX_PROFILES: "/run/current-system/sw", NIX_PATH: "nixpkgs=flake:nixpkgs" },
    };
    expect(installTypeFrom(store)).toBe("tarball");
    expect(installTypeFrom({ ...store, marker: "vimma-package=deb\n" })).toBe("deb");
  });

  test("nix: the steps of decision 7, with no download", () => {
    const s = updateSteps("nix", hashed, where);
    expect(s.commands).toEqual(["nix profile upgrade vimma"]);
    expect(s.text).toMatch(/flake input or channel/);
    expect(s.text).toMatch(/rebuild/);
    expect(s.text).toMatch(/nix profile list/);
    expect(s.note).toMatch(/quit Vimma and start it again/);
    expect(s.note).toMatch(/:restart/);
    expect(`${s.text} ${s.commands} ${s.note}`).not.toMatch(/curl|tar |https?:|sudo/);
    expect(s.link).toBe(offer.detailsUrl);
    // Fixed text: nothing from the manifest's assets or version, the install folder or $APPIMAGE.
    const other = updateSteps(
      "nix",
      { ...hashed, displayVersion: "9.9.9", assets: {} },
      { installDir: "/nix/store/x-vimma/lib/vimma", appImage: "/tmp/$(x).AppImage" },
    );
    expect({ ...other, link: "" }).toEqual({ ...s, link: "" });
  });

  // Spec package-repositories, decision 18: the package from Vimma's pacman repository upgrades
  // with the system; a fixed command with nothing taken from the manifest.
  test("install type pacman from vimma-package=pacman", () => {
    const type = installTypeFrom({ packaged: true, marker: "vimma-package=pacman\n" });
    expect(type).toBe("pacman");
    const s = updateSteps(type, hashed, where);
    expect(s.commands).toEqual(["sudo pacman -Syu"]);
    expect(s.text).toMatch(/pacman repository/);
    expect(s.text).not.toMatch(/curl|makepkg/);
    expect(s.note).toBeUndefined();
    expect(s.link).toBe(offer.detailsUrl);
  });

  // Omarchy's pacman hook aborts a direct `pacman -Syu` (#1550): there the package upgrades with
  // `omarchy update`, which runs pacman past its own guard. Fixed strings either way.
  test("pacman on Omarchy: omarchy update, never pacman -Syu or the guard's bypass", () => {
    const s = updateSteps("pacman", hashed, { ...where, omarchy: true });
    expect(s.commands).toEqual(["omarchy update"]);
    expect(s.text).toMatch(/pacman repository/);
    expect(s.text).toMatch(/Omarchy/);
    expect(JSON.stringify(s)).not.toMatch(/pacman -Syu|OMARCHY_ALLOW_DIRECT_PACMAN|curl/);
    expect(s.note).toBeUndefined();
    expect(s.link).toBe(offer.detailsUrl);
    // Elsewhere, and when the check did not run, pacman's own upgrade stays.
    for (const omarchy of [false, undefined]) {
      expect(updateSteps("pacman", hashed, { ...where, omarchy }).commands).toEqual([
        "sudo pacman -Syu",
      ]);
    }
    // Only the pacman package: Omarchy says nothing about another install's command.
    expect(updateSteps("aur", hashed, { ...where, omarchy: true }).commands).toEqual([
      "yay -Syu vimma-bin",
    ]);
  });

  test("Omarchy is told by the fixed path of its update command", () => {
    expect(OMARCHY_UPDATE_FILE).toBe("/usr/bin/omarchy-update");
  });

  // The .deb and .rpm are the same file from a release and from a repository, so the repository's
  // own file, which only its setup writes, says which command works (decision 18).
  test("the repository files are the fixed paths each setup writes", () => {
    expect(REPOSITORY_FILES).toEqual({
      apt: "/etc/apt/sources.list.d/vimma.sources",
      dnf: "/etc/yum.repos.d/vimma.repo",
      zypper: "/etc/zypp/repos.d/vimma.repo",
    });
    expect(Object.isFrozen(REPOSITORY_FILES)).toBe(true);
  });

  test("a .deb with the repository set up gets apt's upgrade command", () => {
    const s = updateSteps("deb", hashed, { ...where, repos: { apt: true } });
    expect(s.commands).toEqual(["sudo apt update && sudo apt upgrade"]);
    expect(s.text).toMatch(/apt repository/);
    expect(s.note).toBeUndefined();
    // Only apt's own file counts for a .deb.
    const other = updateSteps("deb", hashed, { ...where, repos: { dnf: true, zypper: true } });
    expect(other.commands[0]).toMatch(/^curl .* && sudo apt install \.\/vimma_0\.3\.1_amd64\.deb$/);
  });

  test("a .rpm with the repository set up gets dnf's and zypper's", () => {
    const both = updateSteps("rpm", hashed, { ...where, repos: { dnf: true, zypper: true } });
    expect(both.commands).toEqual(["sudo dnf upgrade vimma", "sudo zypper up vimma"]);
    expect(both.text).toMatch(/dnf.*Fedora.*zypper.*openSUSE/);
    expect(both.note).toBeUndefined();
    const dnf = updateSteps("rpm", hashed, { ...where, repos: { dnf: true } });
    expect(dnf.commands).toEqual(["sudo dnf upgrade vimma"]);
    expect(dnf.text).not.toMatch(/zypper/);
    const zypper = updateSteps("rpm", hashed, { ...where, repos: { zypper: true } });
    expect(zypper.commands).toEqual(["sudo zypper up vimma"]);
    expect(zypper.text).not.toMatch(/dnf/);
    // apt's file says nothing about an .rpm.
    const apt = updateSteps("rpm", hashed, { ...where, repos: { apt: true } });
    expect(apt.commands).toEqual(updateSteps("rpm", hashed, where).commands);
  });

  // Decision 22: a .deb or .rpm without its repository keeps the download command and gets one
  // line pointing at the guide's repository section.
  test("without the repository, the download command and one line to the guide", () => {
    const none = updateSteps("deb", hashed, { ...where, repos: {} });
    expect(none).toEqual(updateSteps("deb", hashed, where));
    expect(none.commands[0]).toMatch(
      /sha512sum -c - && sudo apt install \.\/vimma_0\.3\.1_amd64\.deb$/,
    );
    for (const type of ["deb", "rpm"] as const) {
      const plain = updateSteps(type, hashed, where);
      expect(plain.note).toMatch(/the guide's “Package repositories”/);
      expect(plain.note).not.toMatch(/\n/);
      // With the repository set up there is nothing to point at.
      const set = { apt: true, dnf: true, zypper: true };
      expect(updateSteps(type, hashed, { ...where, repos: set }).note).toBeUndefined();
    }
    expect(updateSteps("deb", hashed, where).note).toMatch(/\bapt\b/);
    expect(updateSteps("rpm", hashed, where).note).toMatch(/dnf.*zypper/);
    for (const type of ["tarball", "appimage", "pacman", "aur", "flatpak"] as const) {
      expect(updateSteps(type, hashed, where).note).toBeUndefined();
    }
  });

  test("flatpak: flatpak update, with no download (spec flatpak, decision 10)", () => {
    const s = updateSteps("flatpak", hashed, where);
    expect(s.commands).toEqual(["flatpak update dev.vimma.browser"]);
    expect(s.text).toMatch(/Flathub/);
    expect(s.text).not.toMatch(/curl|tar /);
    expect(s.link).toBe(offer.detailsUrl);
  });

  test("dmg: the release page and the drag, with no command (macos-homebrew decision 19)", () => {
    const s = updateSteps(
      "dmg",
      { ...hashed, assets: { dmg: { size: 6, sha512: H("e") } } },
      where,
    );
    expect(s.commands).toEqual([]);
    expect(s.text).toMatch(/^Quit Vimma/);
    expect(s.text).toMatch(/\.dmg/);
    expect(s.text).toMatch(/Applications/);
    expect(s.text).toMatch(/first open/);
    expect(s.text).not.toMatch(/xattr|quarantine|curl/);
    expect(s.link).toBe(offer.detailsUrl);
  });

  test("an unknown package and a source build: words and the release page only", () => {
    expect(updateSteps("packaged", offer, where)).toMatchObject({ commands: [] });
    expect(updateSteps("source", offer, where).text).toMatch(/rebuild/);
    for (const t of ["packaged", "source", "deb", "tarball"] as const) {
      expect(updateSteps(t, offer, where).link).toBe(offer.detailsUrl);
    }
  });

  test("shellQuote leaves plain paths alone and quotes the rest", () => {
    expect(shellQuote("/opt/vimma")).toBe("/opt/vimma");
    expect(shellQuote("/a b")).toBe("'/a b'");
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
    expect(shellQuote("$(x)")).toBe("'$(x)'");
  });
});

describe("the version line", () => {
  test("Vimma 0.3.1 · Firefox 158.0.1, and a nightly's", () => {
    expect(updateVersionLine({ displayVersion: "0.3.1", appVersion: "158.0.1" })).toBe(
      "Vimma 0.3.1 · Firefox 158.0.1",
    );
    expect(
      updateVersionLine({ displayVersion: "0.3.1-nightly.20261028031500", appVersion: "158.0.1" }),
    ).toBe("Vimma 0.3.1-nightly.20261028031500 · Firefox 158.0.1");
  });
});

describe("[updates] check (config.toml) and the pref", () => {
  // A config.toml whose first line is a comment, so errors are on the lines they always were.
  const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

  test("defaults to on; false turns it off", () => {
    expect(parseConfig(cfg()).config?.updates).toEqual({ check: true, releaseNotes: true });
    expect(parseConfig(cfg("[updates]", "check = false")).config?.updates).toEqual({
      check: false,
      releaseNotes: true,
    });
    expect(DEFAULT_CONFIG.updates).toEqual({ check: true, release_notes: true });
    expect(formatDefaultsToml()).toMatch(/^\[updates\]\n(#.*\n)*check = true(?: +#.*)?$/m);
  });

  test("a wrong type and an unknown key are errors; a schema-1 file may have [updates]", () => {
    const errs = (t: string) =>
      parseConfig(t).errors.map((e) => ({ line: e.line, path: e.path, message: e.message }));
    expect(errs(cfg("[updates]", 'check = "no"'))).toEqual([
      { line: 3, path: "updates.check", message: "expected a boolean, got a string" },
    ]);
    expect(errs(cfg("[updates]", "chekc = false"))).toEqual([
      { line: 3, path: "updates.chekc", message: 'unknown key "chekc"' },
    ]);
    expect(errs("schema = 1\n[updates]\ncheck = false\n")).toEqual([]);
  });

  test("a file with errors: a readable check = false holds; else the config in force, or held", () => {
    const broken = "schema = 2\n[updates]\ncheck = false\n[keys]\nnope = 1\n";
    expect(rawUpdatesCheck(broken)).toBe(false);
    expect(rawUpdatesCheck("schema = 2\n[updates\n")).toBeNull();
    expect(rawUpdatesCheck("schema = 2\n[updates]\ncheck = 'no'\n")).toBeNull();
    expect(rawUpdatesCheck("schema = 2\nupdates = 1\n")).toBeNull();
    // A misspelt opt-out may mean check = false.
    expect(rawUpdatesCheck("schema = 2\n[updates]\nchekc = false\n")).toBeNull();
    expect(
      updatesCheckAfterRead({ errors: 0, inForce: true, raw: null, hadConfig: false }),
    ).toEqual({
      check: true,
      held: false,
    });
    expect(
      updatesCheckAfterRead({ errors: 1, inForce: true, raw: false, hadConfig: true }),
    ).toEqual({
      check: false,
      held: false,
    });
    // Defaults stand in for a file that does not parse at startup: no check until it is fixed.
    expect(
      updatesCheckAfterRead({ errors: 1, inForce: true, raw: null, hadConfig: false }),
    ).toEqual({
      check: false,
      held: true,
    });
    // A config was in force before: it stays, its check with it.
    expect(updatesCheckAfterRead({ errors: 1, inForce: true, raw: null, hadConfig: true })).toEqual(
      {
        check: true,
        held: false,
      },
    );
  });

  test("an unreadable check keeps the setting in effect, never a stated opt-out undone (#967)", () => {
    // 1. A valid file without [updates]: checks on.
    let now = updatesCheckAfterRead({
      errors: 0,
      inForce: true,
      raw: null,
      hadConfig: false,
      previous: null,
    });
    expect(now).toEqual({ check: true, held: false });
    // 2. check = false beside an error elsewhere: it parses, so off; the valid config stays.
    now = updatesCheckAfterRead({
      errors: 1,
      inForce: true,
      raw: false,
      hadConfig: true,
      previous: now,
    });
    expect(now).toEqual({ check: false, held: false });
    // 3. A syntax error, or the check line mangled: the last readable statement was check = false.
    now = updatesCheckAfterRead({
      errors: 1,
      inForce: true,
      raw: null,
      hadConfig: true,
      previous: now,
    });
    expect(now).toEqual({ check: false, held: false });
    // An unreadable file (held), then a TOML error: still held, not the config in force.
    expect(
      updatesCheckAfterRead({
        errors: 1,
        inForce: true,
        raw: null,
        hadConfig: true,
        previous: { check: false, held: true },
      }),
    ).toEqual({ check: false, held: true });
    // A file with errors and no check line turned checks on past a valid check = false: an
    // unreadable file after it may say check = false again, so it does not keep them on.
    expect(
      updatesCheckAfterRead({
        errors: 1,
        inForce: false,
        raw: null,
        hadConfig: true,
        previous: { check: true, held: false },
      }),
    ).toEqual({ check: false, held: false });
    // On in effect and in force: an unreadable file keeps them on, as before.
    expect(
      updatesCheckAfterRead({
        errors: 1,
        inForce: true,
        raw: null,
        hadConfig: true,
        previous: { check: true, held: false },
      }),
    ).toEqual({ check: true, held: false });
  });

  test("an opt-out under a misspelt or misplaced table may mean check = false", () => {
    for (const text of [
      "schema = 2\n[update]\ncheck = false\n",
      "schema = 2\n[Updates]\ncheck = false\n",
      "schema = 2\ncheck = false\n",
      "schema = 2\n[ui.updates]\ncheck = false\n",
      "schema = 2\n[ui]\ncheck = false\n",
      "schema = 2\n[updatez]\nfoo = 1\n",
    ]) {
      expect(parseConfig(text).errors.length, text).toBeGreaterThan(0);
      expect(rawUpdatesCheck(text), text).toBeNull();
    }
  });

  test("a file that parses but has errors checks as a valid file would (#741)", () => {
    // A key from a newer build must not lock the user out of the release that accepts it. (An
    // unknown provider cli, the case #741 met, is now only a warning: #742.)
    // A newer build's key with no near miss is only a warning now (#1474); a value only a
    // newer build accepts is still an error.
    const newer = "schema = 2\n[agent]\nmax_steps = 1000000\n";
    expect(parseConfig(newer).errors).toHaveLength(1);
    expect(rawUpdatesCheck(newer)).toBe("missing");
    expect(rawUpdatesCheck("schema = 2\n[updates]\n")).toBe("missing");
    expect(rawUpdatesCheck("schema = 2\n[updates]\ncheck = true\n[keys]\nnope = 1\n")).toBe(true);
    for (const hadConfig of [false, true]) {
      for (const inForce of [false, true]) {
        expect(updatesCheckAfterRead({ errors: 1, inForce, raw: "missing", hadConfig })).toEqual({
          check: true,
          held: false,
        });
        expect(updatesCheckAfterRead({ errors: 1, inForce, raw: true, hadConfig })).toEqual({
          check: true,
          held: false,
        });
        expect(updatesCheckAfterRead({ errors: 1, inForce, raw: false, hadConfig })).toEqual({
          check: false,
          held: false,
        });
        // A readable statement wins over the setting in effect, held or off (#967).
        for (const previous of [
          { check: false, held: true },
          { check: false, held: false },
        ]) {
          for (const raw of ["missing" as const, true]) {
            expect(updatesCheckAfterRead({ errors: 1, inForce, raw, hadConfig, previous })).toEqual(
              { check: true, held: false },
            );
          }
        }
      }
    }
  });

  test(":update runs while checks are held, never past a stated opt-out", () => {
    expect(updatesEnabled({ pref: true, config: { check: false }, held: true })).toBe(false);
    expect(updatesEnabled({ pref: true, config: { check: false }, held: true, asked: true })).toBe(
      true,
    );
    expect(updatesEnabled({ pref: false, config: { check: false }, held: true, asked: true })).toBe(
      false,
    );
    expect(updatesEnabled({ pref: true, config: { check: false }, asked: true })).toBe(false);
    expect(updatesEnabled({ pref: false, config: null, asked: true })).toBe(false);
    expect(updatesEnabled({ pref: true, config: { check: true }, asked: true })).toBe(true);
  });

  test("either the file or the pref turns checks off", () => {
    expect(updatesEnabled({ pref: true, config: { check: true } })).toBe(true);
    expect(updatesEnabled({ pref: false, config: { check: true } })).toBe(false);
    expect(updatesEnabled({ pref: true, config: { check: false } })).toBe(false);
    expect(updatesEnabled({ pref: true, config: null })).toBe(true);
  });
});

describe(":update and check_updates", () => {
  test(":update runs app.update_check", () => {
    expect(parseCommandLine(":update")).toEqual({
      kind: "run",
      command: "update",
      action: { id: "app.update_check" },
    });
  });

  test("check_updates exists and has no default key", () => {
    expect(getAction("check_updates")?.id).toBe("app.update_check");
    expect(compileKeymap().bindingsFor("check_updates")).toEqual([]);
  });
});

// #2232: on Linux, Firefox's update lock is a file in the install folder, so a folder the user
// cannot write fails the lock as another instance holding it would.
describe("updaterBlock", () => {
  test("a lock that fails in a folder the user cannot write is the folder, not another instance", () => {
    expect(updaterBlock({ otherInstance: true, writable: false })).toBe("unwritable");
  });

  test("a lock held while the folder is writable is another instance updating", () => {
    expect(updaterBlock({ otherInstance: true, writable: true })).toBe("other-instance");
  });

  test("a free lock blocks nothing, writable or not: Firefox's own check decides", () => {
    expect(updaterBlock({ otherInstance: false, writable: true })).toBeNull();
    expect(updaterBlock({ otherInstance: false, writable: false })).toBeNull();
  });
});
