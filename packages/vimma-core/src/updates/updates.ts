/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Vimma's update manifest (docs/specs/m6a-updater.md §2, §4, §5): its signature, its rules, the
 * status-bar notice and the steps that update each install type. Pure: the host passes
 * WebCrypto's `subtle` and Firefox's version comparison, and does every fetch and file read.
 */

/** The bytes a manifest signature covers start with this, so it can never pass as a MAR's. */
export const MANIFEST_PREFIX = "vimma-update-xml-v1\n";
/** A manifest is one small static file; anything larger is refused before any parsing. */
export const MAX_MANIFEST_CHARS = 64 * 1024;
/** At most this many `key=… sig=…` pairs (spec §2: rotation needs two). */
export const MAX_SIGNATURES = 4;
/** WebCrypto's name for the update key's scheme: RSASSA-PKCS1-v1_5 with SHA-384 (spec §2). */
export const SIGNATURE_ALGORITHM = Object.freeze({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-384" });
/** How many refused manifests in a row the status bar waits for (spec §5). */
export const REFUSALS_SHOWN = 3;
/** Days after which a feed counts as stale (spec §4 rule 5). */
export const STALE_DAYS = Object.freeze({ release: 45, nightly: 7 });
/**
 * How far ahead of the clock a serial may be (decision 33): a pipeline clock error must not lock
 * every profile out of later manifests through the replay rule.
 */
export const FUTURE_SERIAL_MS = 86_400_000;
/**
 * The most a manifest response may hold, counted after decompression (decision 32); the manifest
 * itself is at most MAX_MANIFEST_CHARS characters.
 */
export const MAX_RESPONSE_BYTES = 256 * 1024;
/** Where release assets are downloaded from (m6-packaging's file names). */
export const RELEASES_URL = "https://github.com/vimma-browser/vimma/releases";
/**
 * The one command that installs or updates Vimma on Arch Linux from the latest release (spec
 * m6a-updater decision 24): the pkgbuild-release hint, and the PKGBUILD's own header through
 * tools/package/package.ts, which re-exports it. It builds in a fixed folder so it works from
 * any directory and leaves nothing in the current one: ~/.cache is on disk (a build needs about
 * 450 MB, too much for a tmpfs), keeps the last package for a quick reinstall, and holds files
 * the user may delete.
 */
export const PKGBUILD_INSTALL_COMMAND = `mkdir -p ~/.cache/vimma-build && cd ~/.cache/vimma-build && curl -fLO ${RELEASES_URL}/latest/download/PKGBUILD && makepkg -si`;
/** What updates the Flatpak from Flathub (spec flatpak, decision 10): a fixed command. */
export const FLATPAK_UPDATE_COMMAND = "flatpak update dev.vimma.browser";
/**
 * What upgrades a Nix profile that holds Vimma under the element name the published command
 * gives it (spec nix-package, decision 7). A configuration's input name and rebuild command are
 * the user's own, so the steps name those in words only.
 */
export const NIX_PROFILE_UPGRADE_COMMAND = "nix profile upgrade vimma";

/**
 * The file each package manager's repository setup writes (spec package-repositories,
 * decision 18). A `.deb` or `.rpm` is the same file from a release and from the repository, so
 * only these say whether the package manager's upgrade command would find a newer Vimma. The
 * host reads whether they exist, never what they hold.
 */
export const REPOSITORY_FILES = Object.freeze({
  apt: "/etc/apt/sources.list.d/vimma.sources",
  dnf: "/etc/yum.repos.d/vimma.repo",
  zypper: "/etc/zypp/repos.d/vimma.repo",
});
export type Repositories = { apt?: boolean; dnf?: boolean; zypper?: boolean };
/**
 * Omarchy's update command, which the omarchy package installs with the pacman hook that aborts
 * a direct `pacman -Syu` (#1550). Its existence, never its content, says the pacman package
 * upgrades with `omarchy update`, the command Omarchy's own docs give: the hint names a command
 * that is there to run, whichever Omarchy release added the guard.
 */
export const OMARCHY_UPDATE_FILE = "/usr/bin/omarchy-update";

/**
 * Where the Homebrew cask installs Vimma, and the Caskroom folder it keeps beside it (spec
 * macos-homebrew, decision 8; Apple Silicon's Homebrew prefix).
 */
export const HOMEBREW_APP = "/Applications/Vimma.app";
export const HOMEBREW_CASKROOM = "/opt/homebrew/Caskroom/vimma";

/**
 * How Vimma was installed (spec §3): `source` is a build run from its objdir, `packaged` an
 * `is-packaged-app` marker this version does not know, `flatpak` the Flatpak (spec flatpak,
 * decision 10), `pacman` the package from Vimma's pacman repository (spec package-repositories,
 * decision 18), `nix` the Nix package (spec nix-package, decision 7); on macOS, `homebrew` is the
 * cask and `dmg` any other copy of the app (spec macos-homebrew, decision 19).
 */
export type InstallType =
  | "source"
  | "tarball"
  | "appimage"
  | "deb"
  | "rpm"
  | "aur"
  | "pkgbuild-release"
  | "pacman"
  | "flatpak"
  | "nix"
  | "packaged"
  | "homebrew"
  | "dmg";
export type PinnedKey = { id: string; slot: "primary" | "secondary"; spki: string };
export type Offer = {
  /** Firefox's version */
  appVersion: string;
  buildId: string;
  /** Vimma's version */
  displayVersion: string;
  /** the release page */
  detailsUrl: string;
  /** `vimmaUrgency="security"` */
  urgent: boolean;
  /** MFSA IDs */
  advisories: string[];
  /** each package's size and SHA-512, as the manifest signs them */
  assets: Assets;
  /**
   * the complete MAR Firefox's updater downloads (`<patch>`), whose download goes without
   * cookies (decision 1); absent in a result saved before it existed
   */
  marUrl?: string | null;
};
/**
 * A package's download as the signed manifest gives it; `url` is absent in a result saved by a
 * version that did not keep it.
 */
export type Asset = { size: number; sha512: string; url?: string };
export type Assets = { tarball?: Asset; appimage?: Asset; deb?: Asset; rpm?: Asset; dmg?: Asset };
export type Manifest = { channel: string; target: string; serial: string; update: Offer | null };
export type UpdateNotice = { text: string; tone: "info" | "urgent" | "warn" };

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/**
 * Standard base64 with padding. Used by tools/e2e/update-host.ts, tools/update's tests and the
 * update mochitests, which sign their own test manifests; the browser only decodes.
 */
export function base64Encode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | (b << 8) | c;
    out += B64.charAt((n >> 18) & 63) + B64.charAt((n >> 12) & 63);
    out += i + 1 < bytes.length ? B64.charAt((n >> 6) & 63) : "=";
    out += i + 2 < bytes.length ? B64.charAt(n & 63) : "=";
  }
  return out;
}

/** Standard base64 with padding; throws on anything else. */
export function base64Decode(text: string): Uint8Array<ArrayBuffer> {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) {
    throw new Error("not base64");
  }
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  // Stryker disable next-line EqualityOperator: one more pass reads only "" (charAt past the end)
  // and writes nothing, since o has reached out.length.
  for (let i = 0; i < text.length; i += 4) {
    // The pattern above leaves only B64's characters and a final "=" or "==", which index -1.
    const n =
      (B64.indexOf(text.charAt(i)) << 18) |
      (B64.indexOf(text.charAt(i + 1)) << 12) |
      (Math.max(0, B64.indexOf(text.charAt(i + 2))) << 6) |
      Math.max(0, B64.indexOf(text.charAt(i + 3)));
    for (const byte of [(n >> 16) & 255, (n >> 8) & 255, n & 255]) {
      // Stryker disable next-line ConditionalExpression,EqualityOperator: a Uint8Array ignores a
      // write past its end, so the padding's bytes are dropped either way; the check states the bound.
      if (o < out.length) out[o++] = byte;
    }
  }
  return out;
}

/**
 * A key's id: the first 8 hex digits of the SHA-256 of its SPKI (spec §2). Used by
 * tools/e2e/update-host.ts and the update mochitests to name their test keys.
 */
export async function spkiKeyId(subtle: SubtleCrypto, spki: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await subtle.digest("SHA-256", spki));
  return [...hash.slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The bytes a signature covers: the prefix, then the body. */
export function signedBytes(body: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(MANIFEST_PREFIX + body);
}

/**
 * The comment that ends a signed manifest. Used by tools/e2e/update-host.ts and the update
 * mochitests, which sign their own test manifests.
 */
export function signatureComment(signatures: readonly { key: string; sig: string }[]): string {
  const pairs = signatures.map((s) => `key=${s.key} sig=${s.sig}`).join(" ");
  return `<!-- vimma-signature v1 ${pairs} -->\n`;
}

const COMMENT_START = "<!-- vimma-signature";
const COMMENT = /^<!-- vimma-signature v1((?: key=[0-9a-f]{8} sig=[A-Za-z0-9+/]+={0,2})+) -->\n?$/;

/**
 * Splits a manifest into its signed body and its signatures. The comment is the file's last
 * line, alone and once; the body is everything before it and ends with a newline.
 */
export function splitManifest(
  text: string,
):
  | { ok: true; body: string; signatures: { key: string; sig: string }[] }
  | { ok: false; reason: string } {
  const at = text.indexOf(COMMENT_START);
  if (at < 0) return { ok: false, reason: "unsigned: no vimma-signature comment" };
  // Stryker disable next-line EqualityOperator: a second comment starts past at, never at 0.
  if (text.indexOf(COMMENT_START, at + 1) >= 0) {
    return { ok: false, reason: "unsigned: more than one signature comment" };
  }
  const body = text.slice(0, at);
  if (at > 0 && !body.endsWith("\n")) {
    return { ok: false, reason: "unsigned: the signature comment is not on its own line" };
  }
  const m = COMMENT.exec(text.slice(at));
  if (!m) return { ok: false, reason: "unsigned: the signature comment is malformed or not last" };
  const signatures = [...m[1]!.matchAll(/key=([0-9a-f]{8}) sig=([A-Za-z0-9+/]+={0,2})/g)].map(
    (p) => ({ key: p[1]!, sig: p[2]! }),
  );
  if (signatures.length > MAX_SIGNATURES) {
    return { ok: false, reason: `unsigned: more than ${MAX_SIGNATURES} signatures` };
  }
  return { ok: true, body, signatures };
}

/**
 * Rule 1 (spec §4): the manifest is signed by a pinned key. One valid signature under a pinned
 * key is enough; signatures by other keys are ignored.
 */
export async function verifyManifest(
  text: string,
  keys: readonly PinnedKey[],
  subtle: SubtleCrypto,
): Promise<
  { ok: true; body: string; key: { id: string; slot: string } } | { ok: false; reason: string }
> {
  if (text.length > MAX_MANIFEST_CHARS)
    return { ok: false, reason: "manifest: larger than 64 KiB" };
  const split = splitManifest(text);
  if (!split.ok) return split;
  if (!keys.length) return { ok: false, reason: "signature: no pinned key in this build" };
  const bytes = signedBytes(split.body);
  let named = false;
  for (const { key, sig } of split.signatures) {
    const pin = keys.find((k) => k.id === key);
    if (!pin) continue;
    named = true;
    // A malformed signature or pinned key is a failed verification, never an exception.
    try {
      const publicKey = await subtle.importKey(
        "spki",
        base64Decode(pin.spki),
        SIGNATURE_ALGORITHM,
        false,
        ["verify"],
      );
      if (await subtle.verify(SIGNATURE_ALGORITHM, publicKey, base64Decode(sig), bytes)) {
        return { ok: true, body: split.body, key: { id: pin.id, slot: pin.slot } };
      }
    } catch {
      // Try the next signature.
    }
  }
  return {
    ok: false,
    reason: named ? "signature: does not verify" : "signature: not signed by a pinned key",
  };
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const SPACE = /\s/;
const NAME_START = /[A-Za-z]/;
const NAME_CHAR = /[A-Za-z0-9]/;

/**
 * Attributes of one start tag, `name="value"` only, each name once. Read by one scan of the
 * text (no backtracking regular expression), like startTags and withoutComments.
 * @param text  what follows the tag name
 */
function attributes(text: string): Map<string, string> | null {
  const map = new Map<string, string>();
  let rest = text.trimEnd();
  if (rest.endsWith("/")) rest = rest.slice(0, -1).trimEnd();
  let at = 0;
  while (at < rest.length) {
    const spaceAt = at;
    while (SPACE.test(rest.charAt(at))) at++;
    if (at === spaceAt || !NAME_START.test(rest.charAt(at))) return null;
    const nameAt = at;
    do at++;
    while (NAME_CHAR.test(rest.charAt(at)));
    const name = rest.slice(nameAt, at);
    if (!rest.startsWith('="', at)) return null;
    const close = rest.indexOf('"', at + 2);
    // Stryker disable next-line ConditionalExpression,EqualityOperator: close is past `="`, never
    // 0; without the check the scan starts over at 0 and refuses the name it has already read.
    if (close < 0) return null;
    const raw = rest.slice(at + 2, close);
    if (raw.includes("<")) return null;
    at = close + 1;
    if (map.has(name)) return null;
    // Only the five predefined entities; no character references, no stray ampersand.
    if (/&(?!(?:amp|lt|gt|quot|apos);)/.test(raw)) return null;
    map.set(
      name,
      raw.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!),
    );
  }
  return map;
}

/**
 * The attribute text of each `<name …>` start tag in `text`, found by one scan (no backtracking
 * regular expression), or null when a tag is not closed before the next `<`.
 */
function startTags(text: string, name: string): string[] | null {
  const out: string[] = [];
  const open = `<${name}`;
  for (let at = text.indexOf(open); at >= 0; at = text.indexOf(open, at + 1)) {
    const next = text[at + open.length] ?? "";
    if (!/[\s/>]/.test(next)) continue; // <updates>, <updateX>
    const end = text.indexOf(">", at);
    // Stryker disable next-line EqualityOperator: text[at] is "<", so end is never at, nor 0.
    if (end < 0 || text.slice(at + 1, end).includes("<")) return null;
    out.push(text.slice(at + open.length, end));
  }
  return out;
}

/**
 * `text` without its XML comments, scanned once (no backtracking regular expression), or null
 * when one is not closed.
 */
function withoutComments(text: string) {
  let out = "";
  let at = 0;
  for (let open = text.indexOf("<!--"); open >= 0; open = text.indexOf("<!--", at)) {
    const close = text.indexOf("-->", open + 4);
    // Stryker disable next-line EqualityOperator: close is past "<!--", never 0.
    if (close < 0) return null;
    out += text.slice(at, open);
    at = close + 3;
  }
  return out + text.slice(at);
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;
const FIREFOX_VERSION = /^\d+\.\d+(?:\.\d+)?(?:[ab]\d+)?$/;
const BUILD_ID = /^\d{1,16}$/;
const SERIAL = /^\d{14}$/;
const ADVISORY = /^MFSA \d{4}-\d{1,4}$/;
const SHA512_HEX = /^[0-9a-f]{128}$/;
const SIZE = /^\d{1,15}$/;
/**
 * The element that carries each package's download in `<update>` (spec §2), by the key it has in
 * Offer.assets. Firefox's own parser reads only `<patch>` and ignores these.
 */
export const ASSET_ELEMENTS = Object.freeze({
  tarball: "vimmaTarball",
  appimage: "vimmaAppImage",
  deb: "vimmaDeb",
  rpm: "vimmaRpm",
  dmg: "vimmaDmg",
});

/**
 * The asset elements in an `<update>`'s content: at most one of each, each with a whole-number
 * size, `hashFunction="sha512"`, a lower-case hex SHA-512 and an https URL.
 */
function readAssets(content: string): { ok: true; assets: Assets } | { ok: false; why: string } {
  const assets: Assets = {};
  for (const [key, element] of Object.entries(ASSET_ELEMENTS)) {
    const tags = startTags(content, element);
    if (!tags) return { ok: false, why: `<${element}> is not closed` };
    if (tags.length === 0) continue;
    if (tags.length > 1) return { ok: false, why: `more than one <${element}>` };
    const attrs = attributes(tags[0]!);
    if (!attrs) return { ok: false, why: `<${element}> has malformed attributes` };
    const size = attrs.get("size");
    const hash = attrs.get("hashValue");
    if (!textOf(size, SIZE)) return { ok: false, why: `<${element}> size is not a whole number` };
    if (attrs.get("hashFunction") !== "sha512") {
      return { ok: false, why: `<${element}> hashFunction is not sha512` };
    }
    if (!textOf(hash, SHA512_HEX))
      return { ok: false, why: `<${element}> hashValue is not SHA-512` };
    const url = attrs.get("URL");
    if (!url?.startsWith("https://")) {
      return { ok: false, why: `<${element}> URL is not https` };
    }
    assets[key as keyof Assets] = { size: Number(size), sha512: hash, url };
  }
  return { ok: true, assets };
}

/**
 * The complete MAR's URL in an `<update>`'s content (`<patch>`, read by Firefox's own parser), or
 * null when there is none. One complete MAR at most (decision 5): Firefox would pick a partial
 * one first, and a second URL would be a download that decision 1's rule does not cover.
 * Firefox checks the MAR's size and hash itself, and its updater the MAR's signature.
 */
function readPatch(content: string): { ok: true; url: string | null } | { ok: false; why: string } {
  const tags = startTags(content, "patch");
  if (!tags) return { ok: false, why: "<patch> is not closed" };
  if (tags.length === 0) return { ok: true, url: null };
  if (tags.length > 1) return { ok: false, why: "more than one <patch>" };
  const attrs = attributes(tags[0]!);
  if (!attrs) return { ok: false, why: "<patch> has malformed attributes" };
  if (attrs.get("type") !== "complete") return { ok: false, why: "<patch> is not complete" };
  const url = attrs.get("URL");
  if (!url?.startsWith("https://")) return { ok: false, why: "<patch> URL is not https" };
  return { ok: true, url };
}

/**
 * The well-formed entries of a saved offer's assets (the pref `vimma.update.last`, which anyone
 * can edit): anything else is dropped, so a command never carries a hash that is not SHA-512 hex.
 */
export function offerAssets(value: unknown): Assets {
  // Keyed by ASSET_ELEMENTS' keys, which are the keys of Assets.
  const out: Record<string, Asset> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  // Any entry, unchecked: a number's or a string's fields read as undefined, which is dropped.
  const record = value as Record<
    string,
    { size?: unknown; sha512?: unknown; url?: unknown } | undefined
  >;
  for (const key of Object.keys(ASSET_ELEMENTS)) {
    const a = record[key];
    // test() reads its argument as text: an array of the hex would pass without typeof.
    if (
      a &&
      Number.isSafeInteger(a.size) &&
      (a.size as number) >= 0 && // a safe integer, just checked
      typeof a.sha512 === "string" &&
      SHA512_HEX.test(a.sha512)
    ) {
      out[key] = { size: a.size as number, sha512: a.sha512 };
      if (typeof a.url === "string" && a.url.startsWith("https://")) out[key].url = a.url;
    }
  }
  return out;
}

/**
 * `value` is a string of the form `re` describes: RegExp.test reads anything else as its text,
 * so an array such as `["12345678901234"]` would pass on its own (#1237).
 */
function textOf(value: unknown, re: RegExp): value is string {
  return typeof value === "string" && re.test(value);
}

/**
 * A saved offer read back (the pref `vimma.update.last`, which anyone can edit), held to the
 * forms parseManifest accepts: anything malformed gives null, and the fields are copied one by
 * one, so nothing else the pref holds rides along.
 */
export function savedOffer(value: unknown): Offer | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  const { appVersion, buildId, displayVersion, detailsUrl, urgent, advisories, marUrl } = o;
  if (
    !textOf(appVersion, FIREFOX_VERSION) ||
    !textOf(buildId, BUILD_ID) ||
    !textOf(displayVersion, SEMVER) ||
    typeof detailsUrl !== "string" ||
    !detailsUrl.startsWith("https://") ||
    typeof urgent !== "boolean" ||
    !Array.isArray(advisories) ||
    !advisories.every((a) => textOf(a, ADVISORY))
  ) {
    return null;
  }
  return {
    appVersion,
    buildId,
    displayVersion,
    detailsUrl,
    urgent,
    advisories: [...advisories],
    assets: offerAssets(o.assets),
    marUrl: typeof marUrl === "string" && marUrl.startsWith("https://") ? marUrl : null,
  };
}

/** A saved manifest serial read back: 14 digits as a string, or null. */
export function savedSerial(value: unknown): string | null {
  return textOf(value, SERIAL) ? value : null;
}

/** A saved signing key read back: its id and slot as strings, or null. */
export function savedKey(value: unknown): { id: string; slot: "primary" | "secondary" } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { id, slot } = value as Record<string, unknown>;
  if (typeof id !== "string" || (slot !== "primary" && slot !== "secondary")) return null;
  return { id, slot };
}

/**
 * Reads the manifest's body (after rule 1, so only signed text reaches it). Accepts exactly the
 * format the release pipeline writes: an XML declaration, `<updates>` with the channel, target
 * and serial, and at most one `<update>`. Anything else is refused rather than guessed at.
 */
export function parseManifest(
  body: string,
): { ok: true; manifest: Manifest } | { ok: false; reason: string } {
  const bad = (why: string): { ok: false; reason: string } => ({
    ok: false,
    reason: `manifest: ${why}`,
  });
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(body)) return bad("declarations are not allowed");
  // Firefox's parser finds <update> and <patch> by local name, so a prefixed name would be an
  // element to it that this parser does not read.
  if (/<\/?[A-Za-z][\w.-]*:/.test(body)) return bad("prefixed element names are not allowed");
  const text = withoutComments(body.replace(/^<\?xml[^>]*\?>/, ""));
  if (text === null) return bad("a comment is not closed");
  const root = /^\s*<updates(\s[^>]*?)?(\/?)>([\s\S]*)/.exec(text);
  if (!root) return bad("no <updates> element");
  const rootAttrs = attributes(root[1] ?? "");
  if (!rootAttrs) return bad("<updates> has malformed attributes");
  const channel = rootAttrs.get("vimmaChannel");
  const target = rootAttrs.get("vimmaTarget");
  const serial = rootAttrs.get("vimmaSerial");
  if (!channel || !target) return bad("no vimmaChannel or vimmaTarget");
  if (!serial || !SERIAL.test(serial)) return bad("vimmaSerial is not a UTC time (YYYYMMDDhhmmss)");
  const rest = root[3]!;
  if (root[2] === "/") {
    // The pipeline writes nothing after a self-closing root, not even a second <update> (#1185).
    if (rest.trim()) return bad("content after a self-closing <updates/>");
    return { ok: true, manifest: { channel, target, serial, update: null } };
  }
  const closed = rest.trimEnd();
  if (!closed.endsWith("</updates>")) return bad("<updates> is not closed");
  const content = closed.slice(0, -"</updates>".length);
  const updates = startTags(content, "update");
  if (!updates) return bad("<update> is not closed");
  if (updates.length === 0) {
    if (content.trim()) return bad("unexpected content in <updates>");
    return { ok: true, manifest: { channel, target, serial, update: null } };
  }
  if (updates.length > 1) return bad("more than one <update>");
  const read = readAssets(content);
  if (!read.ok) return bad(read.why);
  const patch = readPatch(content);
  if (!patch.ok) return bad(patch.why);
  const attrs = attributes(updates[0]!);
  if (!attrs) return bad("<update> has malformed attributes");
  const appVersion = attrs.get("appVersion");
  const buildId = attrs.get("buildID");
  const displayVersion = attrs.get("displayVersion");
  const detailsUrl = attrs.get("detailsURL");
  const urgency = attrs.get("vimmaUrgency") ?? "normal";
  const advisories = (attrs.get("vimmaAdvisories") ?? "")
    .split(",")
    .map((a) => a.trim())
    .filter(Boolean);
  if (!textOf(appVersion, FIREFOX_VERSION)) return bad("appVersion is not a Firefox version");
  if (!textOf(buildId, BUILD_ID)) return bad("buildID is not a build ID");
  if (!textOf(displayVersion, SEMVER)) return bad("displayVersion is not a Vimma version");
  if (!detailsUrl?.startsWith("https://")) return bad("detailsURL is not https");
  if (urgency !== "normal" && urgency !== "security") return bad("unknown vimmaUrgency");
  if (!advisories.every((a) => ADVISORY.test(a))) return bad("vimmaAdvisories is not MFSA IDs");
  return {
    ok: true,
    manifest: {
      channel,
      target,
      serial,
      update: {
        appVersion,
        buildId,
        displayVersion,
        detailsUrl,
        urgent: urgency === "security",
        advisories,
        assets: read.assets,
        marUrl: patch.url,
      },
    },
  };
}

/**
 * Rules 2 to 4 (spec §4): the right channel and target, no replay, no downgrade. The Vimma
 * version this build already is is never offered, whatever the build IDs say: a release whose
 * packaged build ID differs from its binary's must not offer itself to itself (#563).
 * @param running  `displayVersion`: this build's Vimma version; `serial`: the highest this
 *   profile accepted; `now`: the clock, ms since the epoch
 * @param compare  Firefox's version comparison
 */
export function judgeManifest(
  manifest: Manifest,
  running: {
    channel: string;
    target: string;
    appVersion: string;
    buildId: string;
    displayVersion: string;
    serial: string | null;
    now: number;
  },
  compare: (a: string, b: string) => number,
): { ok: true; serial: string; offer: Offer | null } | { ok: false; reason: string } {
  if (manifest.channel !== running.channel) {
    return {
      ok: false,
      reason: `channel: the manifest is for "${manifest.channel}", this install is on "${running.channel}"`,
    };
  }
  if (manifest.target !== running.target) {
    return {
      ok: false,
      reason: `target: the manifest is for "${manifest.target}", this install is "${running.target}"`,
    };
  }
  const serial = BigInt(manifest.serial);
  const issued = serialTime(manifest.serial);
  if (issued === null || issued > running.now + FUTURE_SERIAL_MS) {
    return {
      ok: false,
      reason: `future: serial ${manifest.serial} is more than a day ahead of this clock`,
    };
  }
  if (running.serial !== null && serial < BigInt(running.serial)) {
    return {
      ok: false,
      reason: `replay: serial ${manifest.serial} is older than ${running.serial}, already accepted`,
    };
  }
  if (BUILD_ID.test(running.buildId) && serial < BigInt(running.buildId)) {
    return {
      ok: false,
      reason: `replay: serial ${manifest.serial} is older than this build (${running.buildId})`,
    };
  }
  const u = manifest.update;
  // Stryker disable next-line UnaryOperator: order is read only when there is an update.
  const order = u ? compare(u.appVersion, running.appVersion) : -1;
  const newer =
    !!u &&
    u.displayVersion !== running.displayVersion &&
    (order > 0 ||
      (order === 0 &&
        BUILD_ID.test(running.buildId) &&
        BigInt(u.buildId) > BigInt(running.buildId)));
  return { ok: true, serial: manifest.serial, offer: newer ? u : null };
}

/** A serial (`YYYYMMDDhhmmss`, UTC) as ms since the epoch, or null. */
function serialTime(serial: string) {
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(serial);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return Date.UTC(y!, mo! - 1, d, h, mi, s);
}

/**
 * Rule 5 (spec §4): how many whole days old the feed is, when that is past its channel's limit;
 * else null.
 * @param now  ms since the epoch
 */
export function staleDays(serial: string, channel: string, now: number) {
  const at = serialTime(serial);
  if (at === null) return null;
  const days = Math.floor((now - at) / 86400000);
  const limit = channel.endsWith("-nightly") ? STALE_DAYS.nightly : STALE_DAYS.release;
  return days > limit ? days : null;
}

/** How long `updates: off` shows once checks are seen off (decision 38). */
export const OFF_NOTICE_MS = 5000;

/**
 * The once-per-session `updates: off` notice (decision 38): its clock starts the first time
 * checks are seen off on an install that checks, and the notice shows until OFF_NOTICE_MS later.
 * Turning checks off again later in the session does not restart it.
 * @param input  `since`: when the clock started, null before
 */
export function offNotice({
  enabled,
  installType,
  since,
  now,
}: {
  enabled: boolean;
  installType: InstallType | null;
  since: number | null;
  now: number;
}): { since: number | null; shown: boolean } {
  const checks = installType !== null && installType !== "source";
  const start = since ?? (!enabled && checks ? now : null);
  return {
    since: start,
    // Stryker disable next-line ConditionalExpression: start is set whenever checks are off on an
    // install that checks; the test keeps it a number for the subtraction.
    shown: !enabled && checks && start !== null && now - start < OFF_NOTICE_MS,
  };
}

/**
 * What the status bar shows (spec §5: the rows a check produces, and an AppImage replaced), or
 * null.
 * @param state  `staged`: the AppImage was replaced with the offer; `offShown`: the startup
 *   `updates: off` notice lasts (offNotice)
 */
export function updateNotice(state: {
  enabled: boolean;
  installType: InstallType;
  offer: { displayVersion: string; urgent: boolean } | null;
  refusals: number;
  staleDays: number | null;
  staged?: boolean;
  offShown?: boolean;
}): UpdateNotice | null {
  if (state.installType === "source") return null;
  if (!state.enabled) return state.offShown ? { text: "updates: off", tone: "info" } : null;
  const { offer } = state;
  if (offer && state.staged) {
    return offer.urgent
      ? { text: `⇡ ${offer.displayVersion} security: :restart`, tone: "urgent" }
      : { text: `⇡ ${offer.displayVersion} on restart`, tone: "info" };
  }
  if (offer) {
    return offer.urgent
      ? { text: `⇡ ${offer.displayVersion} security: :update`, tone: "urgent" }
      : { text: `⇡ ${offer.displayVersion} available`, tone: "info" };
  }
  if (state.refusals >= REFUSALS_SHOWN) return { text: "updates: check failed", tone: "warn" };
  if (state.staleDays !== null) {
    return { text: `updates: no news for ${state.staleDays} days`, tone: "warn" };
  }
  return null;
}

/**
 * `vimma-package=<type>` in the `is-packaged-app` marker (spec §3); `packaged` is false for a build that runs from its objdir (no omni.ja). On macOS no build has a marker:
 * the cask's app beside its Caskroom is `homebrew`, any other `dmg` (spec macos-homebrew,
 * decisions 8 and 19).
 * `$APPIMAGE` never decides the type: every program an AppImage starts inherits it, so only the
 * AppDir's own `vimma-package=appimage` makes an AppImage, and no marker is a tarball (decision
 * 34, #1188). Likewise only `vimma-package=nix` makes a Nix install, never a store path or a
 * `NIX_*` variable, which every program a Nix user starts inherits (spec nix-package, decision 7).
 * @param input  `marker`: the file's text, null when there is none; `platform`:
 *   AppConstants.platform; `appPath`: the running app bundle (appBundleOf); `caskroom`:
 *   HOMEBREW_CASKROOM exists
 */
export function installTypeFrom({
  packaged,
  marker,
  platform,
  appPath,
  caskroom,
}: {
  packaged: boolean;
  marker: string | null;
  platform?: string;
  appPath?: string | null;
  caskroom?: boolean;
}): InstallType {
  if (!packaged) return "source";
  if (platform === "macosx") {
    return appPath === HOMEBREW_APP && caskroom === true ? "homebrew" : "dmg";
  }
  if (marker === null) return "tarball";
  const m = /^vimma-package=([a-z-]+)\s*$/m.exec(marker);
  const name = m?.[1];
  if (
    name === "deb" ||
    name === "rpm" ||
    name === "aur" ||
    name === "pkgbuild-release" ||
    name === "pacman" ||
    name === "appimage" ||
    name === "flatpak" ||
    name === "nix"
  ) {
    return name;
  }
  return "packaged";
}

/** The `.app` bundle whose `Contents/Resources` is `greDir` (GreD on macOS), or null. */
export function appBundleOf(greDir: string) {
  const m = /^(\/.*\.app)\/Contents\/Resources\/?$/.exec(greDir);
  return m?.[1] ?? null;
}

/** A word for a POSIX shell: as it is when it has only safe characters, else single-quoted. */
export function shellQuote(word: string): string {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(word)) return word;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

const APPIMAGE_MARKER = /^vimma-package=appimage\s*$/m;

/** An absolute path with no empty, `.` or `..` segment and no control character, naming a file. */
function plainFilePath(path: string | null) {
  if (!path || !path.startsWith("/") || path.endsWith("/")) return false;
  if ([...path].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) return false;
  return path
    .slice(1)
    .split("/")
    .every((seg) => seg !== "" && seg !== "." && seg !== "..");
}

/**
 * `path` without its trailing slashes, in linear time: `$APPDIR` comes from the environment, and
 * a regex like `/\/+$/` backtracks quadratically on many slashes that are not at the end.
 */
function trimTrailingSlashes(path: string) {
  let end = path.length;
  // charCodeAt(-1) is NaN, which ends the loop at 0.
  while (path.charCodeAt(end - 1) === 47) end--;
  return path.slice(0, end);
}

/**
 * What a restart and the replacement both ask: whether this Vimma is the AppImage `$APPIMAGE`
 * names. `$APPIMAGE` is inherited by every program an AppImage starts: only the AppDir's own
 * marker and a GRE directory inside `$APPDIR` show that it is (decision 34).
 */
export type AppImageWhere = {
  installType: InstallType;
  marker: string | null;
  appImage: string | null;
  appDir: string | null;
  greDir: string;
  forced: boolean;
};
export function appImageOwnership({
  installType,
  marker,
  appImage,
  appDir,
  greDir,
  forced,
}: AppImageWhere): { ok: true; path: string } | { ok: false; why: string } {
  if (installType !== "appimage") return { ok: false, why: "not an AppImage install" };
  if (!forced) {
    // Stryker disable next-line ConditionalExpression: test(null) reads "null", which fails too.
    if (marker === null || !APPIMAGE_MARKER.test(marker)) {
      return {
        ok: false,
        why: "this Vimma is not an AppImage build (no vimma-package=appimage marker)",
      };
    }
    if (!appDir || !greDir.startsWith(`${trimTrailingSlashes(appDir)}/`)) {
      return { ok: false, why: "this Vimma does not run from the AppImage's mount ($APPDIR)" };
    }
  }
  if (!plainFilePath(appImage)) return { ok: false, why: "$APPIMAGE is not an absolute file path" };
  return { ok: true, path: appImage! };
}

/** Vimma's package signing key (spec package-repositories), a fixed URL. */
const PACKAGE_KEY_URL = "https://updates.vimma.dev/vimma-packages.asc";
/**
 * SHA-256 of `configs/package-signing/vimma-packages.asc` (a test compares them). rpm trusts an
 * imported key for every repository, so the update host alone must not choose which key the
 * `.rpm` hint imports; replacing the key (package-repositories decision 23) needs a release.
 */
export const PACKAGE_KEY_SHA256 =
  "d07a9bf4df39da55e2110fa50f903ed6cb65bd808fc6a7fc3e341454a220e700";

/**
 * How to update this install to `offer` (`:update`, about:vimma): a sentence, the exact
 * commands, and the release page. Versions come from a verified manifest and are SemVer
 * (parseManifest); paths are quoted.
 * @param where
 *   `writable`: false when Vimma cannot write a tarball's directory, so Firefox's updater cannot
 *   apply there (Behaviour 2); `appImage`, `appDir`: `$APPIMAGE` and `$APPDIR`; `marker`: the
 *   `is-packaged-app` file's text; `forced`: a test set the install type. An AppImage's command
 *   names `$APPIMAGE` only when this Vimma is that AppImage (appImageOwnership, #1196).
 *   `repos`: which of REPOSITORY_FILES exist; a `.deb` or `.rpm` without its repository gets
 *   the `note` that points at the guide's repository section (spec package-repositories,
 *   decision 22);
 *   `omarchy`: OMARCHY_UPDATE_FILE exists, so the pacman package's command is `omarchy update`.
 *   A Nix install's `note` says to quit and start Vimma, since `:restart` keeps the running
 *   generation (spec nix-package, decision 7).
 */
export function updateSteps(
  type: InstallType,
  offer: Offer,
  where: {
    installDir: string;
    appImage: string | null;
    writable?: boolean;
    marker?: string | null;
    appDir?: string | null;
    forced?: boolean;
    repos?: Repositories;
    omarchy?: boolean;
  },
): { text: string; commands: string[]; link: string; note?: string } {
  const v = offer.displayVersion;
  const dl = `${RELEASES_URL}/download/v${v}`;
  const link = offer.detailsUrl;
  /**
   * Downloads `url` to `file`, failing on an HTTP error and on anything but https (redirects
   * included), then checks the SHA-512 the signed manifest gives for it, when it gives one.
   */
  const fetchChecked = (url: string, file: string, asset: Asset | undefined) =>
    `curl -fL --proto =https -o ${shellQuote(file)} ${url}` +
    (asset ? ` && echo ${shellQuote(`${asset.sha512}  ${file}`)} | sha512sum -c -` : "");
  const assets = offer.assets ?? {};
  const repos = where.repos ?? {};
  const repoNote = (managers: string) => ({
    note:
      `To have ${managers} upgrade Vimma with the rest of the system, set up its ` +
      "repository once: the guide's “Package repositories” shows how.",
  });
  switch (type) {
    // Spec package-repositories, decision 18: the package manager's own upgrade, a fixed command.
    // On Omarchy, its pacman hook aborts a direct `pacman -Syu`, and `omarchy update` runs that
    // upgrade past the guard (#1550); never the guard's bypass variable.
    case "pacman":
      if (where.omarchy === true) {
        return {
          text: "On Omarchy, upgrade Vimma with the rest of the system from its pacman repository:",
          commands: ["omarchy update"],
          link,
        };
      }
      return {
        text: "Upgrade Vimma with the rest of the system from its pacman repository:",
        commands: ["sudo pacman -Syu"],
        link,
      };
    case "pkgbuild-release":
      return {
        text: "Build the package again from the latest release's PKGBUILD:",
        commands: [PKGBUILD_INSTALL_COMMAND],
        link,
      };
    case "aur":
      return {
        text: "Update vimma-bin with your AUR helper, for example:",
        commands: ["yay -Syu vimma-bin"],
        link,
      };
    case "deb": {
      if (repos.apt) {
        return {
          text: "Upgrade Vimma with the rest of the system from its apt repository:",
          commands: ["sudo apt update && sudo apt upgrade"],
          link,
        };
      }
      const file = `vimma_${v.replace("-", "~")}_amd64.deb`;
      return {
        text: "Download the new .deb and install it over this one:",
        commands: [
          `${fetchChecked(`${dl}/${file}`, file, assets.deb)} && sudo apt install ./${file}`,
        ],
        link,
        ...repoNote("apt"),
      };
    }
    case "rpm": {
      // One .rpm for Fedora and openSUSE: the command of each package manager whose repository
      // file exists, since a machine may have either or both.
      if (repos.dnf || repos.zypper) {
        const commands = [
          ...(repos.dnf ? ["sudo dnf upgrade vimma"] : []),
          ...(repos.zypper ? ["sudo zypper up vimma"] : []),
        ];
        const which =
          repos.dnf && repos.zypper
            ? "with dnf on Fedora or zypper on openSUSE"
            : repos.dnf
              ? "with dnf"
              : "with zypper";
        return {
          text: `Upgrade Vimma with the rest of the system from its rpm repository, ${which}:`,
          commands,
          link,
        };
      }
      // A release's .rpm installed by hand (spec rpm-package). From 0.1.24 it carries Vimma's
      // package signature (spec package-repositories, decision 9), and zypper refuses a signature
      // whose key it lacks even with --allow-unsigned-rpm, so the pinned key is imported first; the
      // SHA-512 from the signed manifest checks the file itself.
      const file = `vimma-${v.replace("-", "~")}-1.x86_64.rpm`;
      const fetch = fetchChecked(`${dl}/${file}`, file, assets.rpm);
      return {
        text: "Download the new .rpm and install it over this one, with dnf on Fedora or zypper on openSUSE:",
        commands: [
          `${fetch} && sudo dnf install ./${file}`,
          `${fetch} && curl -fsSL --proto =https -o vimma-packages.asc ${PACKAGE_KEY_URL}` +
            ` && echo '${PACKAGE_KEY_SHA256}  vimma-packages.asc' | sha256sum -c -` +
            ` && sudo rpm --import vimma-packages.asc && sudo zypper install ./${file}`,
        ],
        link,
        ...repoNote("dnf or zypper"),
      };
    }
    case "tarball": {
      const parent = where.installDir.replace(/\/[^/]*\/?$/, "") || "/";
      const file = `vimma-${v}-linux-x86_64.tar.xz`;
      return {
        text:
          where.writable === false
            ? `Vimma cannot write ${where.installDir}, so it cannot update itself: update it as ` +
              "the directory's owner, or reinstall. As its owner, quit Vimma, then unpack the " +
              "new tarball over this install:"
            : "Quit Vimma, then unpack the new tarball over this install:",
        commands: [
          `${fetchChecked(`${dl}/${file}`, file, assets.tarball)}` +
            ` && tar -xJf ${file} -C ${shellQuote(parent)}`,
        ],
        link,
      };
    }
    case "appimage": {
      // `$APPIMAGE` is inherited by every program an AppImage starts: name it only when this
      // Vimma is that AppImage, by the replacement's own rule, else the placeholder (#1196).
      const own = appImageOwnership({
        installType: type,
        marker: where.marker ?? null,
        appImage: where.appImage,
        appDir: where.appDir ?? null,
        greDir: where.installDir,
        forced: where.forced === true,
      });
      const file = own.ok ? own.path : "Vimma.AppImage";
      const next = `${file}.new`;
      return {
        text: "Download the new AppImage and rename it over this one; the next start runs it:",
        commands: [
          `${fetchChecked(`${dl}/vimma-${v}-x86_64.AppImage`, next, assets.appimage)}` +
            ` && chmod +x ${shellQuote(next)} && mv ${shellQuote(next)} ${shellQuote(file)}`,
        ],
        link,
      };
    }
    case "flatpak":
      // Flathub builds the app from the release once its pull request merges, so the release
      // can reach Flathub some hours after this notice (spec flatpak, decision 10).
      return {
        text:
          "Update the Flatpak from Flathub, or with your software centre. Flathub builds each " +
          "release after it is published, so if nothing is found yet, try again later:",
        commands: [FLATPAK_UPDATE_COMMAND],
        link,
      };
    case "nix":
      // Every route runs the same store path, so Vimma cannot tell a profile from a NixOS or
      // Home Manager configuration: words for a configuration, the one command for the profile
      // element the published command names. `:restart` restarts the binary already running,
      // the old generation after an update (spec nix-package, decision 7).
      return {
        text:
          "Update the flake input or channel that provides Vimma and rebuild your " +
          "configuration, or upgrade its Nix profile element (vimma, or the name nix profile " +
          "list shows):",
        commands: [NIX_PROFILE_UPGRADE_COMMAND],
        link,
        note: "Then quit Vimma and start it again: :restart keeps the version already running.",
      };
    case "homebrew":
      return {
        text: "Upgrade the Homebrew cask:",
        commands: ["brew upgrade --cask vimma"],
        link,
      };
    case "dmg":
      // No command: a .dmg that curl fetches has no quarantine flag, so Gatekeeper would never
      // check it (spec macos-homebrew, decision 19).
      return {
        text:
          "Quit Vimma, download the new .dmg from the release page and drag Vimma over the copy " +
          "in Applications. macOS asks again on the first open; the guide's “The first open” " +
          "shows how.",
        commands: [],
        link,
      };
    case "source":
      return { text: "A source build: pull and rebuild to update.", commands: [], link };
    default:
      return {
        text: "Update Vimma with the tool you installed it with, or from the release page.",
        commands: [],
        link,
      };
  }
}

/**
 * Why Firefox's updater cannot start for a tarball install, as its About dialog and Settings
 * report it (m6a-updater Behaviour 2, #2232). On Linux the update lock is a file in the install
 * folder (nsUpdateMutex in the update root), so a folder the user cannot write fails the lock
 * just as another instance holding it does, and Firefox reports both as another instance.
 * `otherInstance`: nsIApplicationUpdateService.isOtherInstanceHandlingUpdates (the lock is held
 * elsewhere or cannot be taken, or another instance of this install runs); `writable`: its
 * canUsuallyApplyUpdates, which tests write access to the update and install folders. A free
 * lock blocks nothing here: Firefox's own check then offers a manual update when it cannot apply.
 */
export function updaterBlock({
  otherInstance,
  writable,
}: {
  otherInstance: boolean;
  writable: boolean;
}): "unwritable" | "other-instance" | null {
  if (!otherInstance) return null;
  return writable ? "other-instance" : "unwritable";
}

/** The version line (spec firefox-versions): `Vimma 0.3.1 · Firefox 158.0.1`. */
export function updateVersionLine(offer: { displayVersion: string; appVersion: string }) {
  return `Vimma ${offer.displayVersion} · Firefox ${offer.appVersion}`;
}

/**
 * `[updates] check` after a read of config.toml (decision 31 as since changed, #741, #967). A
 * file with errors whose `check` can be read applies it as a valid file would, true when missing,
 * so a value from a newer build never keeps the user from the release that accepts it; that can
 * turn checks on that the config in force had off. When `check` cannot be read, the file may say
 * `check = false`, so the read fails closed: it never turns checks on. When only the defaults
 * stand in for the file (at startup) it holds checks (`:update` aside) until the file is fixed;
 * otherwise it keeps the setting in effect (`previous`: held stays held), and checks stay on
 * only when both that setting and the config in force have them on, since an earlier file with
 * errors may have turned them on past the config in force, or off past it.
 * @param read
 *   `inForce`: `updates.check` of the config in force after the read; `raw`: rawUpdatesCheck;
 *   `hadConfig`: a config (not the fallback) was in force before the read; `previous`: this
 *   function's last result (or the hold for an unreadable file), the setting in effect. Every
 *   caller that keeps a config in force must pass it: left out, an unreadable `check` follows
 *   the config in force alone and can undo an opt-out stated in a file with errors (#967)
 */
export function updatesCheckAfterRead({
  errors,
  inForce,
  raw,
  hadConfig,
  previous = null,
}: {
  errors: number;
  inForce: boolean;
  raw: boolean | "missing" | null;
  hadConfig: boolean;
  previous?: { check: boolean; held: boolean } | null;
}): { check: boolean; held: boolean } {
  if (!errors) return { check: inForce, held: false };
  if (raw === "missing") return { check: true, held: false };
  if (raw !== null) return { check: raw, held: false };
  if (!hadConfig || previous?.held) return { check: false, held: true };
  return { check: inForce && (previous?.check ?? true), held: false };
}

/**
 * Checks run unless the pref `vimma.update.enabled` or `[updates] check` turns them off. Checks
 * held for an unreadable config.toml run only when the user asks (`:update`), because a request
 * typed in person outweighs an opt-out the file might hold; the pref still applies.
 * @param input  `config`: null before config.toml is read; while held it is not the user's
 */
export function updatesEnabled({
  pref,
  config,
  held = false,
  asked = false,
}: {
  pref: boolean;
  config: { check: boolean } | null;
  held?: boolean;
  asked?: boolean;
}): boolean {
  if (held) return asked && pref;
  return pref && config?.check !== false;
}
