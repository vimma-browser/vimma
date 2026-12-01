#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The update manifest of a published release (docs/specs/m6a-updater.md §2 and §7), for
 * .github/workflows/update-publish.yml. Its `prepare` job builds the unsigned body here, its
 * `sign` job signs it with Cloud KMS (no repository code runs there), and its `publish` job
 * checks the signed file here, with the verifier the browser runs
 * (packages/vimma-core/src/updates/updates.mjs) and the keys the browser pins, before it is pushed.
 *
 *   manifest.ts commits --tag vX.Y.Z --repo owner/name  > commits.json
 *       the subjects and pull-request labels since the previous published release (git, gh)
 *   manifest.ts build --tag vX.Y.Z --assets DIR --commits FILE [--published FILE]... --out FILE
 *       the body for the release's files in DIR (the four Linux packages and SHA256SUMS, or
 *       with --target macos the .dmg and SHA256SUMS-macos)
 *   manifest.ts build --offer nothing [--published FILE]... --out FILE
 *       a body that offers nothing (pulls an update; docs/runbook/)
 *   manifest.ts verify --signed FILE (--tag vX.Y.Z --assets DIR | --offer nothing)
 *       [--published FILE]...
 *       checks a signed manifest; prints serial=, version= and key= lines for $GITHUB_OUTPUT
 *   build and verify take --target linux|macos (linux when absent): the manifest's build
 *   target, its files and its path (spec macos-homebrew, decisions 16 to 18)
 *   manifest.ts build --channel nightly --build-id ID --version X.Y.Z --assets DIR
 *       [--published FILE]... --out FILE
 *   manifest.ts verify --channel nightly --signed FILE --build-id ID --version X.Y.Z
 *       --assets DIR [--published FILE]...
 *       the nightly channel's manifest (decisions 42 and 43): the build on the rolling `nightly`
 *       release, its MAR and tarball in DIR with SHA256SUMS; Linux only
 *   manifest.ts pem
 *       the pinned primary key as PEM, for openssl
 *
 * Node built-ins only, so no job that runs it installs dependencies.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  ASSET_ELEMENTS,
  FUTURE_SERIAL_MS,
  RELEASES_URL,
  parseManifest,
  signedBytes,
  splitManifest,
  verifyManifest,
} from "../../packages/vimma-core/src/updates/updates.mjs";
import { UPDATE_KEYS } from "../../packages/vimma-core/src/updates/update-keys.mjs";
import type { Assets, PinnedKey } from "../../packages/vimma-core/src/updates/updates.mjs";

/** The release channel (`app.update.channel` in channel-prefs.js). */
export const CHANNEL = "vimma";
/** The nightly's channel, which `tools/update/channel.ts` writes into its package. */
export const NIGHTLY_CHANNEL = "vimma-nightly";
/** The rolling GitHub Release every nightly is uploaded to. */
export const NIGHTLY_TAG = "nightly";
/**
 * Each build target with a manifest: Firefox's `%BUILD_TARGET%` (`OS_TARGET` + `_` + the XPCOM
 * ABI), the release files it lists and the sums file they are checked against. The .dmg has its
 * own sums file because release.yml publishes it in a later job than the Linux packages.
 */
export const TARGETS = Object.freeze({
  linux: {
    target: "Linux_x86_64-gcc3",
    kinds: ["tarball", "appimage", "deb", "rpm"] as AssetKind[],
    sums: "SHA256SUMS",
  },
  macos: {
    target: "Darwin_aarch64-gcc3",
    kinds: ["dmg"] as AssetKind[],
    sums: "SHA256SUMS-macos",
  },
});
type Os = keyof typeof TARGETS;
export const TARGET = TARGETS.linux.target;
/**
 * Where a target's manifest lives in vimma-browser/vimma-updates: the Worker serves `public/`,
 * at the path Firefox's update URL template gives (`/updates/browser/%BUILD_TARGET%/%CHANNEL%/…`).
 * The nightly is built for Linux alone.
 */
export function manifestPath(os: Os, channel: "release" | "nightly" = "release") {
  need(channel === "release" || os === "linux", `no ${channel} channel for ${os}`);
  const id = channel === "nightly" ? NIGHTLY_CHANNEL : CHANNEL;
  return `public/updates/browser/${targetOf(os).target}/${id}/update.xml`;
}
export const MANIFEST_PATH = manifestPath("linux");
/** DER prefix of a SHA-384 DigestInfo (RFC 8017 §9.2, note 1). */
const SHA384_DIGESTINFO = Buffer.from("3041300d060960864801650304020205000430", "hex");

const TAG = /^v(\d+\.\d+\.\d+)$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const FIREFOX_VERSION = /^\d+\.\d+(?:\.\d+)?(?:[ab]\d+)?$/;
const BUILD_ID = /^\d{14}$/;
const SERIAL = /^\d{14}$/;
const ADVISORY = /^MFSA \d{4}-\d{1,4}$/;
const SHA512_HEX = /^[0-9a-f]{128}$/;

type AssetKind = keyof typeof ASSET_ELEMENTS;
type Release = {
  /** Firefox's version (application.ini `Version`) */
  appVersion: string;
  /** application.ini `BuildID` */
  buildId: string;
  /** Vimma's version */
  displayVersion: string;
  urgency: "normal" | "security";
  /** MFSA IDs */
  advisories: string[];
  /** the target's kinds (TARGETS); buildManifest checks each is there */
  assets: Assets;
  /**
   * the complete MAR (Linux only), offered to Firefox's updater as `<patch>`; a release built
   * before the updater has none
   */
  mar?: { size: number; sha512: string };
};

function targetOf(os: string): (typeof TARGETS)[Os] {
  if (!Object.hasOwn(TARGETS, os)) throw new Error(`no target ${os} (linux or macos)`);
  return TARGETS[os as Os];
}

/**
 * A target's release file names, as tools/package/package.ts and release.yml write them.
 */
export function assetNames(version: string, os: Os = "linux"): Partial<Record<AssetKind, string>> {
  const all: Record<AssetKind, string> = {
    tarball: `vimma-${version}-linux-x86_64.tar.xz`,
    appimage: `vimma-${version}-x86_64.AppImage`,
    deb: `vimma_${version.replace("-", "~")}_amd64.deb`,
    rpm: `vimma-${version.replace("-", "~")}-1.x86_64.rpm`,
    dmg: `vimma-${version}-macos-aarch64.dmg`,
  };
  return Object.fromEntries(targetOf(os).kinds.map((k) => [k, all[k]]));
}

/**
 * The complete MAR's file name, as release.yml uploads it.
 */
export const marName = (version: string) => `vimma-${version}-linux-x86_64.complete.mar`;
const marUrl = (version: string) => `${RELEASES_URL}/download/v${version}/${marName(version)}`;

const nameOf = (names: Partial<Record<AssetKind, string>>, kind: AssetKind) => names[kind] ?? kind;

function need(ok: boolean, why: string): asserts ok {
  if (!ok) throw new Error(why);
}

/**
 * The manifest body: everything the signature covers (spec §2). Every value is checked against
 * the format the client accepts, so none needs escaping and none can add markup.
 */
export function buildManifest({
  serial,
  update,
  os = "linux",
}: {
  serial: string;
  update: Release | null;
  os?: Os;
}) {
  need(SERIAL.test(serial), `serial ${serial} is not a UTC time (YYYYMMDDhhmmss)`);
  const { target, kinds } = targetOf(os);
  let body =
    '<?xml version="1.0"?>\n' +
    `<updates vimmaChannel="${CHANNEL}" vimmaTarget="${target}" vimmaSerial="${serial}">\n`;
  if (update) {
    const v = update.displayVersion;
    need(VERSION.test(v), `${v} is not a Vimma version (X.Y.Z)`);
    need(FIREFOX_VERSION.test(update.appVersion), `${update.appVersion} is not a Firefox version`);
    need(BUILD_ID.test(update.buildId), `${update.buildId} is not a build ID`);
    need(update.urgency === "normal" || update.urgency === "security", "unknown urgency");
    need(
      update.advisories.every((a) => ADVISORY.test(a)),
      `advisories ${update.advisories.join(", ")} are not MFSA IDs`,
    );
    const names = assetNames(v, os);
    const advisories = update.advisories.length
      ? ` vimmaAdvisories="${update.advisories.join(", ")}"`
      : "";
    body +=
      `  <update type="minor" appVersion="${update.appVersion}"` +
      ` platformVersion="${update.appVersion}" buildID="${update.buildId}"` +
      ` displayVersion="${v}" detailsURL="${RELEASES_URL}/tag/v${v}"` +
      ` vimmaUrgency="${update.urgency}"${advisories}>\n`;
    if (update.mar) {
      const { size, sha512 } = update.mar;
      need(os === "linux", "a MAR in a manifest that is not Linux's");
      need(Number.isSafeInteger(size) && size > 0, `MAR: size ${size}`);
      need(SHA512_HEX.test(sha512), `MAR: ${sha512} is not a SHA-512`);
      // Firefox refuses a 0-byte patch (UpdatePatch), and checks the size and hash itself.
      body +=
        `    <patch type="complete" size="${size}" hashFunction="sha512"` +
        ` hashValue="${sha512}" URL="${marUrl(v)}"/>\n`;
    }
    for (const kind of kinds) {
      const name = nameOf(names, kind);
      const a = update.assets[kind];
      need(!!a, `no ${name}`);
      need(Number.isSafeInteger(a.size) && a.size >= 0, `${name}: size ${a.size}`);
      need(SHA512_HEX.test(a.sha512), `${name}: ${a.sha512} is not a SHA-512`);
      body +=
        `    <${ASSET_ELEMENTS[kind]} size="${a.size}" hashFunction="sha512"` +
        ` hashValue="${a.sha512}" URL="${RELEASES_URL}/download/v${v}/${name}"/>\n`;
    }
    body += "  </update>\n";
  }
  return body + "</updates>\n";
}

/**
 * The serial for a manifest made at `now`: its UTC time, YYYYMMDDhhmmss.
 */
export function serialAt(now: Date) {
  return now.toISOString().replace(/\D/g, "").slice(0, 14);
}

/**
 * The serial for a manifest made at `now`, which must be newer than the published one: the
 * replay rule (spec §4 rule 3) makes every client refuse anything older than it has accepted.
 */
export function nextSerial(now: Date, published: string | null) {
  const serial = serialAt(now);
  if (published !== null && BigInt(serial) <= BigInt(published)) {
    throw new Error(
      `serial ${serial} is not newer than the published ${published}; is the clock behind?`,
    );
  }
  return serial;
}

/**
 * SHA256SUMS (or SHA256SUMS-macos) as `sha256sum` writes it.
 * @param file the sums file's name, for messages
 * @returns file name -> SHA-256
 */
export function parseSums(text: string, file: string = "SHA256SUMS"): Map<string, string> {
  const sums: Map<string, string> = new Map();
  for (const line of text.split("\n")) {
    if (!line) continue;
    const m = /^([0-9a-f]{64}) [ *]([^/\s]+)$/.exec(line);
    if (!m) throw new Error(`${file}: malformed line ${JSON.stringify(line)}`);
    const [, hash = "", name = ""] = m;
    if (sums.has(name)) throw new Error(`${file}: ${name} is listed twice`);
    sums.set(name, hash);
  }
  return sums;
}

/**
 * Every asset must be in the sums file with the SHA-256 of the file that was downloaded.
 * @param file the sums file's name, for messages
 */
export function checkAssets(
  sums: Map<string, string>,
  files: Partial<Record<AssetKind | "mar", { name: string; sha256: string }>>,
  file: string = "SHA256SUMS",
) {
  for (const f of Object.values(files)) {
    const { name, sha256 } = f;
    const listed = sums.get(name);
    if (!listed) throw new Error(`${name} is not in ${file}`);
    if (listed !== sha256) {
      throw new Error(`${name}: SHA-256 ${sha256} does not match ${file} (${listed})`);
    }
  }
}

/**
 * The label that marks a change whose release users should be urged to install. It is not
 * `security`: that label routes a change to a fresh review (CONTRIBUTING.md) and sits on features
 * that touch a security area, which are no reason to ask users to restart.
 */
export const SECURITY_FIX_LABEL = "security-fix";

type Commit = { subject: string; labels: readonly string[] };

/**
 * How one commit counts towards the urgency. A bump is known by its subject, or by the `upstream`
 * label, which the autopilot puts on its bump pull requests alone, so a bump squashed under
 * another subject still counts. GitHub's label names ignore case, so the match does too: a
 * renamed label must not quietly stop counting.
 */
function classify({ subject, labels }: Commit) {
  const names = labels.map((l) => l.toLowerCase());
  const bySubject = /^upstream(?:\([^)]*\))?!?: firefox /i.test(subject);
  const ids = bySubject ? [...subject.matchAll(/MFSA \d{4}-\d{1,4}/g)].map((m) => m[0]) : [];
  const bump = bySubject || names.includes("upstream");
  const labelled = names.includes("security");
  const urgent =
    ids.length > 0 ||
    (bump && labelled) ||
    names.includes(SECURITY_FIX_LABEL) ||
    /^fix\(security\)!?:/.test(subject);
  return { ids, urgent, labelled };
}

/**
 * Whether a release is urgent (spec §7, "Urgency"), from the commits since the previous
 * published release: a Firefox bump (`upstream: firefox …`) whose subject names advisories or
 * whose pull request carries the `security` label (the autopilot labels a bump whose advisories
 * it could not read as security, G3), a `fix(security)` commit, or any change whose pull
 * request carries the `security-fix` label.
 */
export function urgencyOf(commits: readonly Commit[]): {
  urgency: "normal" | "security";
  advisories: string[];
} {
  const advisories: string[] = [];
  let security = false;
  for (const commit of commits) {
    const { ids, urgent } = classify(commit);
    for (const id of ids) if (!advisories.includes(id)) advisories.push(id);
    if (urgent) security = true;
  }
  return { urgency: security ? "security" : "normal", advisories };
}

/**
 * A workflow warning for each change labelled `security` that the urgency did not count, so the
 * run shows a fix whose `security-fix` label was forgotten. The subject is escaped as GitHub's
 * workflow commands expect, so it cannot end the line and start a command of its own.
 */
export function uncountedSecurity(commits: readonly Commit[]): string[] {
  const escape = (s: string) =>
    s.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  return commits
    .filter((c) => {
      const { urgent, labelled } = classify(c);
      return labelled && !urgent;
    })
    .map(
      (c) =>
        `::warning title=Counted as normal::${escape(c.subject)} has the security label` +
        ` but not ${SECURITY_FIX_LABEL}`,
    );
}

const semver = (tag: string) => TAG.exec(tag)?.[1]?.split(".").map(Number) ?? null;

/**
 * The newest release tag below `current`, from the published releases' tags; null for the first.
 */
export function previousRelease(tags: readonly string[], current: string) {
  const now = semver(current);
  if (!now) throw new Error(`${current} is not a vX.Y.Z tag`);
  const cmp = (a: number[], b: number[]) =>
    (a[0] ?? 0) - (b[0] ?? 0) || (a[1] ?? 0) - (b[1] ?? 0) || (a[2] ?? 0) - (b[2] ?? 0);
  let best = null as string | null;
  for (const tag of tags) {
    const v = semver(tag);
    if (!v || cmp(v, now) >= 0) continue;
    const b = best && semver(best);
    if (!b || cmp(v, b) > 0) best = tag;
  }
  return best;
}

/**
 * The SHA-384 DigestInfo of the prefixed body: what Cloud KMS's raw PKCS#1 key signs (the sign
 * job builds the same bytes with printf and openssl; its test compares them).
 */
export function digestInfo(body: string) {
  const hash = createHash("sha384").update(signedBytes(body)).digest();
  return Buffer.concat([SHA384_DIGESTINFO, hash]);
}

/** The pinned primary key as a PEM SubjectPublicKeyInfo, for `openssl dgst -verify`. */
export function pinnedPem() {
  const primary = UPDATE_KEYS.find((k) => k.slot === "primary");
  if (!primary) throw new Error("no primary key is pinned in update-keys.mjs");
  const lines = primary.spki.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
}

/**
 * Firefox's version and the build ID, from `vimma/application.ini` in the tarball: what
 * `Services.appinfo.version` and `appBuildID` say in the installed build, which the client
 * compares an offer against (spec §4 rule 4).
 */
export function releaseInfo(tarball: string) {
  return iniInfo(
    execFileSync("tar", ["-xJOf", tarball, "vimma/application.ini"], {
      encoding: "utf8",
      maxBuffer: 1 << 20,
    }),
  );
}

/**
 * hdiutil with its output captured: the calls are not `-quiet`, so a failure's error carries
 * hdiutil's reason, where `-quiet` leaves exit status 1 and nothing else (#715).
 */
const runHdiutil = (args: string[]) =>
  execFileSync("hdiutil", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * The same from the app inside the .dmg: the Mac build has its own build ID (it is built in
 * another job), so the Linux tarball's would not match it. hdiutil is macOS's, so this runs on
 * a macOS runner; the image is mounted read-only and not browsed. The mount point is removed
 * with rmdir, which never reaches into a volume a failed detach left mounted.
 * @param hdiutil runs hdiutil; the default is the real one
 */
export function dmgInfo(dmg: string, hdiutil: (args: string[]) => string = runHdiutil) {
  const mount = mkdtempSync(join(dirname(dmg), ".vimma-dmg-"));
  try {
    hdiutil(["attach", "-nobrowse", "-readonly", "-mountpoint", mount, dmg]);
  } catch (e) {
    try {
      rmdirSync(mount);
    } catch {
      // An attach that failed after mounting leaves the volume there, so the mount point stays;
      // hdiutil's reason is what the error must carry.
    }
    throw e;
  }
  try {
    return iniInfo(
      readFileSync(join(mount, "Vimma.app/Contents/Resources/application.ini"), "utf8"),
    );
  } finally {
    // A failed detach is logged, not thrown: the read is done, and update-publish.yml's runner is
    // thrown away after the job, so a volume left mounted there costs nothing (#715). Thrown, it
    // would also replace a failed read's own error.
    let detached = false;
    try {
      hdiutil(["detach", mount]);
      detached = true;
    } catch (e) {
      console.error(
        `manifest: ${mount} left mounted: ${e instanceof Error ? e.message.trim() : String(e)}`,
      );
    }
    if (detached) rmdirSync(mount);
  }
}

/**
 * Firefox's version and the build ID from application.ini's `[App]` section.
 */
function iniInfo(ini: string) {
  const app = /^\[App\]$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(ini)?.[1] ?? "";
  const appVersion = /^Version=(.*)$/m.exec(app)?.[1]?.trim() ?? "";
  const buildId = /^BuildID=(.*)$/m.exec(app)?.[1]?.trim() ?? "";
  need(FIREFOX_VERSION.test(appVersion), `application.ini: Version ${appVersion} is not Firefox's`);
  need(BUILD_ID.test(buildId), `application.ini: BuildID ${buildId} is not a build ID`);
  return { appVersion, buildId };
}

/**
 * A file's size and hashes. The packages are about 100 MB each, which one read handles.
 */
function hashFile(path: string) {
  const data = readFileSync(path);
  return {
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    sha512: createHash("sha512").update(data).digest("hex"),
  };
}

/**
 * The published manifest's serial, offered version and build ID (read, not verified: it only
 * sets the floor the new manifest must clear). A file that is there but unreadable stops the
 * run: the floor would be unknown.
 */
export function publishedState(
  text: string | null,
): { serial: string; version: string | null; buildId?: string | null } | null {
  if (text === null || text === "") return null;
  const split = splitManifest(text);
  if (!split.ok) throw new Error(`the published manifest: ${split.reason}`);
  const parsed = parseManifest(split.body);
  if (!parsed.ok) throw new Error(`the published manifest: ${parsed.reason}`);
  return {
    serial: parsed.manifest.serial,
    version: parsed.manifest.update?.displayVersion ?? null,
    buildId: parsed.manifest.update?.buildId ?? null,
  };
}

/**
 * The highest floor among the published copies (the update host and the repository can differ
 * for a moment while Cloudflare deploys).
 */
function floorOf(texts: readonly (string | null)[]) {
  let floor = null as { serial: string; version: string | null; buildId?: string | null } | null;
  for (const t of texts) {
    const s = publishedState(t);
    if (s && (!floor || BigInt(s.serial) > BigInt(floor.serial))) floor = s;
  }
  return floor;
}

/** @param b X.Y.Z */
function versionOrder(a: string, b: string) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

function noOlderThan(version: string, floor: { version: string | null } | null) {
  if (floor?.version && versionOrder(version, floor.version) < 0) {
    throw new Error(
      `${version} is older than ${floor.version}, which the published manifest offers`,
    );
  }
}

/**
 * The unsigned manifest for a published release: its files (checked against the target's sums
 * file), the Firefox version and build ID inside the tarball or the .dmg, the urgency from its
 * commits, and a serial newer than the published one.
 * @param input `appInfo` reads the version and build ID from the package (releaseInfo or dmgInfo)
 */
export function prepareRelease({
  tag,
  dir,
  commits,
  published,
  now,
  os = "linux",
  appInfo,
}: {
  tag: string;
  dir: string;
  commits: readonly { subject: string; labels: readonly string[] }[];
  published: string | readonly (string | null)[] | null;
  now: Date;
  os?: Os;
  appInfo?: (path: string) => { appVersion: string; buildId: string };
}) {
  const version = TAG.exec(tag)?.[1];
  if (!version) throw new Error(`${tag} is not a vX.Y.Z release tag`);
  const { kinds, sums } = targetOf(os);
  const floor = floorOf(Array.isArray(published) ? published : [published as any]);
  noOlderThan(version, floor);
  const names = assetNames(version, os);
  const files: Partial<
    Record<AssetKind, { name: string; size: number; sha256: string; sha512: string }>
  > = {};
  for (const kind of kinds) {
    const name = nameOf(names, kind);
    const path = join(dir, name);
    if (!existsSync(path)) throw new Error(`${name} was not downloaded`);
    files[kind] = { name, ...hashFile(path) };
  }
  const listed = parseSums(readFileSync(join(dir, sums), "utf8"), sums);
  // The MAR is offered when the release lists it: SHA256SUMS is what release.yml signed.
  let mar;
  if (os === "linux" && listed.has(marName(version))) {
    const path = join(dir, marName(version));
    if (!existsSync(path)) throw new Error(`${marName(version)} was not downloaded`);
    mar = { name: marName(version), ...hashFile(path) };
  }
  checkAssets(listed, mar ? { ...files, mar } : files, sums);
  const info = appInfo ?? (os === "macos" ? dmgInfo : releaseInfo);
  const { appVersion, buildId } = info(
    join(dir, nameOf(names, os === "macos" ? "dmg" : "tarball")),
  );
  const assets = Object.fromEntries(
    kinds.map((k) => [k, { size: files[k]?.size ?? 0, sha512: files[k]?.sha512 ?? "" }]),
  ) as Required<Assets>;
  const body = buildManifest({
    serial: nextSerial(now, floor?.serial ?? null),
    update: {
      appVersion,
      buildId,
      displayVersion: version,
      ...urgencyOf(commits),
      assets,
      ...(mar ? { mar: { size: mar.size, sha512: mar.sha512 } } : {}),
    },
    os,
  });
  return { body, version };
}

/**
 * The checks before a push: the signature under a pinned key (the browser's verifier), the
 * channel and target, a serial newer than the published one and not ahead of the clock, and for
 * a release, its version, its details page and every file's size and SHA-512; with no tag, an
 * offer of nothing.
 * @param text the signed manifest
 */
export async function checkSigned(
  text: string,
  {
    keys,
    tag,
    dir,
    published,
    now,
    os = "linux",
  }: {
    keys: readonly PinnedKey[];
    tag: string | null;
    dir: string | null;
    published: string | readonly (string | null)[] | null;
    now: Date;
    os?: Os;
  },
) {
  const { target, kinds } = targetOf(os);
  const verified = await verifyManifest(text, keys, globalThis.crypto.subtle);
  if (!verified.ok) throw new Error(verified.reason);
  const parsed = parseManifest(verified.body);
  if (!parsed.ok) throw new Error(parsed.reason);
  const m = parsed.manifest;
  need(m.channel === CHANNEL && m.target === target, `for ${m.channel} ${m.target}, not ${target}`);
  const floor = floorOf(Array.isArray(published) ? published : [published as any]);
  if (floor && BigInt(m.serial) <= BigInt(floor.serial)) {
    throw new Error(`serial ${m.serial} is not newer than the published ${floor.serial}`);
  }
  const issued = Date.parse(
    m.serial.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6Z"),
  );
  need(issued <= now.getTime() + FUTURE_SERIAL_MS, `serial ${m.serial} is ahead of the clock`);
  const out = { serial: m.serial, version: m.update?.displayVersion ?? "", key: verified.key.id };
  if (tag === null) {
    need(m.update === null, `the manifest offers ${m.update?.displayVersion}, not nothing`);
    return out;
  }
  const version = TAG.exec(tag)?.[1];
  need(!!version, `${tag} is not a vX.Y.Z release tag`);
  const u = m.update;
  need(!!u, "the manifest offers nothing");
  need(u.displayVersion === version, `the manifest offers ${u.displayVersion}, not ${version}`);
  need(u.detailsUrl === `${RELEASES_URL}/tag/${tag}`, `details page ${u.detailsUrl}`);
  noOlderThan(version, floor);
  need(dir !== null, "no directory with the release's files");
  const names = assetNames(version, os);
  for (const kind of kinds) {
    const name = nameOf(names, kind);
    const a = u.assets[kind];
    need(!!a, `the manifest has no ${name}`);
    const path = join(dir, name);
    need(existsSync(path), `${name} was not downloaded`);
    const f = hashFile(path);
    need(f.size === a.size && f.sha512 === a.sha512, `${name} does not match the manifest`);
  }
  if (u.marUrl) {
    const name = marName(version);
    need(u.marUrl === marUrl(version), `<patch> URL ${u.marUrl}, not ${marUrl(version)}`);
    const patch = patchOf(verified.body);
    const path = join(dir, name);
    need(existsSync(path), `${name} was not downloaded`);
    const f = hashFile(path);
    need(f.size === patch.size && f.sha512 === patch.sha512, `${name} does not match the manifest`);
  }
  return out;
}

/**
 * The size and SHA-512 of a verified manifest's `<patch>`, in the one form buildManifest writes.
 */
function patchOf(body: string) {
  const m =
    /<patch type="complete" size="(\d{1,15})" hashFunction="sha512" hashValue="([0-9a-f]{128})" URL="[^"]*"\/>/.exec(
      body,
    );
  need(!!m, "<patch> is not in the form buildManifest writes");
  return { size: Number(m[1]), sha512: m[2] ?? "" };
}

/**
 * The nightly's file names on the rolling `nightly` release: by build ID, because the release
 * replaces its assets with each build, and a client that read the previous manifest must still
 * find the previous MAR (spec §7).
 */
export function nightlyNames(buildId: string) {
  need(BUILD_ID.test(buildId), `${buildId} is not a build ID`);
  return {
    tarball: `vimma-nightly-${buildId}-linux-x86_64.tar.xz`,
    mar: `vimma-nightly-${buildId}-linux-x86_64.complete.mar`,
  };
}

/**
 * A nightly's displayVersion: the release version it was built from, then its build ID, so that
 * each build has its own (spec §2, decision 40).
 * @param version X.Y.Z, surfer.json's displayVersion
 */
export function nightlyVersion(version: string, buildId: string) {
  need(VERSION.test(version), `${version} is not a Vimma version (X.Y.Z)`);
  need(BUILD_ID.test(buildId), `${buildId} is not a build ID`);
  return `${version}-nightly.${buildId}`;
}

const NIGHTLY_URL = `${RELEASES_URL}/download/${NIGHTLY_TAG}`;
const NIGHTLY_DETAILS = `${RELEASES_URL}/tag/${NIGHTLY_TAG}`;

type Nightly = {
  /** Firefox's version (application.ini `Version`) */
  appVersion: string;
  /** application.ini `BuildID` */
  buildId: string;
  /** the Vimma release version it was built from (X.Y.Z) */
  version: string;
  tarball: { size: number; sha512: string };
  mar: { size: number; sha512: string };
};

/**
 * The nightly channel's manifest body (decision 42): one `<update>` with the complete MAR as
 * `<patch>`, which Firefox's updater applies to a tarball install, and the tarball, whose hash
 * the commands for an install Vimma cannot write use. Both on the `nightly` release. A nightly
 * is always `normal`: it has no previous release to count security commits from (decision 43).
 */
export function buildNightlyManifest({
  serial,
  update,
}: {
  serial: string;
  update: Nightly | null;
}) {
  need(SERIAL.test(serial), `serial ${serial} is not a UTC time (YYYYMMDDhhmmss)`);
  let body =
    '<?xml version="1.0"?>\n' +
    `<updates vimmaChannel="${NIGHTLY_CHANNEL}" vimmaTarget="${TARGET}" vimmaSerial="${serial}">\n`;
  if (update) {
    const display = nightlyVersion(update.version, update.buildId);
    need(FIREFOX_VERSION.test(update.appVersion), `${update.appVersion} is not a Firefox version`);
    const names = nightlyNames(update.buildId);
    const { mar, tarball } = update;
    need(Number.isSafeInteger(mar.size) && mar.size > 0, `MAR: size ${mar.size}`);
    need(SHA512_HEX.test(mar.sha512), `MAR: ${mar.sha512} is not a SHA-512`);
    need(Number.isSafeInteger(tarball.size) && tarball.size > 0, `tarball: size ${tarball.size}`);
    need(SHA512_HEX.test(tarball.sha512), `tarball: ${tarball.sha512} is not a SHA-512`);
    body +=
      `  <update type="minor" appVersion="${update.appVersion}"` +
      ` platformVersion="${update.appVersion}" buildID="${update.buildId}"` +
      ` displayVersion="${display}" detailsURL="${NIGHTLY_DETAILS}" vimmaUrgency="normal">\n` +
      `    <patch type="complete" size="${mar.size}" hashFunction="sha512"` +
      ` hashValue="${mar.sha512}" URL="${NIGHTLY_URL}/${names.mar}"/>\n` +
      `    <${ASSET_ELEMENTS.tarball} size="${tarball.size}" hashFunction="sha512"` +
      ` hashValue="${tarball.sha512}" URL="${NIGHTLY_URL}/${names.tarball}"/>\n` +
      "  </update>\n";
  }
  return body + "</updates>\n";
}

/**
 * A nightly is never older than the one the published nightly manifest offers. The same build
 * again is a re-run of its run, which publishes it under a newer serial.
 */
function noOlderBuild(buildId: string, floor: { buildId?: string | null } | null) {
  if (floor?.buildId && BigInt(buildId) < BigInt(floor.buildId)) {
    throw new Error(
      `build ${buildId} is older than ${floor.buildId}, which the published manifest offers`,
    );
  }
}

/**
 * The unsigned nightly manifest: the tarball and MAR in `dir`, checked against SHA256SUMS (which
 * nightly.yml's cosign signature covers; the job checks that before this runs), Firefox's version
 * and the build ID from the tarball, which must be the build asked for, and a serial newer than
 * the published one.
 */
export function prepareNightly({
  buildId,
  version,
  dir,
  published,
  now,
}: {
  buildId: string;
  version: string;
  dir: string;
  published: string | readonly (string | null)[] | null;
  now: Date;
}) {
  const display = nightlyVersion(version, buildId);
  const names = nightlyNames(buildId);
  const floor = floorOf(Array.isArray(published) ? published : [published as any]);
  noOlderBuild(buildId, floor);
  const files: Record<
    "tarball" | "mar",
    { name: string; size: number; sha256: string; sha512: string }
  > = {} as any;
  for (const kind of ["tarball", "mar"] as const) {
    const path = join(dir, names[kind]);
    if (!existsSync(path)) throw new Error(`${names[kind]} was not downloaded`);
    files[kind] = { name: names[kind], ...hashFile(path) };
  }
  checkAssets(parseSums(readFileSync(join(dir, "SHA256SUMS"), "utf8")), files);
  const info = releaseInfo(join(dir, names.tarball));
  need(
    info.buildId === buildId,
    `the tarball's application.ini names build ${info.buildId}, not ${buildId}`,
  );
  const body = buildNightlyManifest({
    serial: nextSerial(now, floor?.serial ?? null),
    update: {
      appVersion: info.appVersion,
      buildId,
      version,
      tarball: { size: files.tarball.size, sha512: files.tarball.sha512 },
      mar: { size: files.mar.size, sha512: files.mar.sha512 },
    },
  });
  return { body, version: display };
}

/**
 * The nightly's checks before a push, as checkSigned's for a release: the signature under a
 * pinned key, the nightly channel and the Linux target, a serial newer than the published one
 * and not ahead of the clock, the build and version asked for, and exactly the MAR and tarball
 * on the `nightly` release, each matching the file downloaded again.
 * @param text the signed manifest
 */
export async function checkSignedNightly(
  text: string,
  {
    keys,
    buildId,
    version,
    dir,
    published,
    now,
  }: {
    keys: readonly PinnedKey[];
    buildId: string;
    version: string;
    dir: string;
    published: string | readonly (string | null)[] | null;
    now: Date;
  },
) {
  const display = nightlyVersion(version, buildId);
  const names = nightlyNames(buildId);
  const verified = await verifyManifest(text, keys, globalThis.crypto.subtle);
  if (!verified.ok) throw new Error(verified.reason);
  const parsed = parseManifest(verified.body);
  if (!parsed.ok) throw new Error(parsed.reason);
  const m = parsed.manifest;
  need(
    m.channel === NIGHTLY_CHANNEL && m.target === TARGET,
    `for ${m.channel} ${m.target}, not ${NIGHTLY_CHANNEL} ${TARGET}`,
  );
  const floor = floorOf(Array.isArray(published) ? published : [published as any]);
  if (floor && BigInt(m.serial) <= BigInt(floor.serial)) {
    throw new Error(`serial ${m.serial} is not newer than the published ${floor.serial}`);
  }
  const issued = Date.parse(
    m.serial.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6Z"),
  );
  need(issued <= now.getTime() + FUTURE_SERIAL_MS, `serial ${m.serial} is ahead of the clock`);
  const u = m.update;
  need(!!u, "the manifest offers nothing");
  need(u.buildId === buildId, `the manifest offers build ${u.buildId}, not ${buildId}`);
  need(u.displayVersion === display, `the manifest offers ${u.displayVersion}, not ${display}`);
  need(u.detailsUrl === NIGHTLY_DETAILS, `details page ${u.detailsUrl}`);
  need(!u.urgent, "a nightly is never a security update");
  noOlderBuild(buildId, floor);
  const kinds = Object.keys(u.assets);
  need(
    kinds.length === 1 && kinds[0] === "tarball",
    `the manifest names ${kinds.join(", ") || "no file"}, not the tarball alone`,
  );
  const marUrl = `${NIGHTLY_URL}/${names.mar}`;
  need(u.marUrl === marUrl, `<patch> URL ${u.marUrl}, not ${marUrl}`);
  const tarball = u.assets.tarball;
  need(
    tarball?.url === `${NIGHTLY_URL}/${names.tarball}`,
    `the tarball's URL is ${tarball?.url}, not the nightly release's`,
  );
  for (const [name, want] of [
    [names.tarball, { size: tarball.size, sha512: tarball.sha512 }],
    [names.mar, patchOf(verified.body)],
  ]) {
    const path = join(dir, name as string);
    need(existsSync(path), `${name} was not downloaded`);
    const f = hashFile(path);
    const w = want as { size: number; sha512: string };
    need(f.size === w.size && f.sha512 === w.sha512, `${name} does not match the manifest`);
  }
  return { serial: m.serial, version: display, key: verified.key.id };
}

const readOrNull = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : null);

/** How often a gh read is tried, and the waits between the tries. */
const GH_WAITS_MS = [2000, 4000, 8000];
/**
 * A gh failure worth another try: an HTTP 5xx, a body that is not JSON (GitHub answers a 500
 * with an empty body, which gh reports as `unexpected end of JSON input`), or a network error.
 */
const TRANSIENT =
  /HTTP 5\d\d|unexpected end of JSON input|invalid character|unexpected EOF|connection reset|i\/o timeout|TLS handshake timeout|dial tcp|ECONNRESET|ETIMEDOUT/i;

/** How gh is run and how a retry waits; the defaults run the real gh and wait. */
export type Gh = { run?: (args: string[]) => string; sleep?: (ms: number) => Promise<void> };

const runGh = (args: string[]) =>
  execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 << 20 });
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * gh's raw JSON response, parsed, and the result of `check` on it. A failed call or a body that
 * is not JSON is tried again after 2, 4 and 8 s while it looks transient. Any other failure,
 * the last transient one, and a response `check` rejects throw: the caller never reads a
 * failure or an unexpected shape as an empty answer.
 * @param what what is read, for the error
 * @param check throws unless `data` has the shape the caller reads
 */
export async function ghRead<T>(
  args: string[],
  what: string,
  check: (data: unknown) => T,
  { run = runGh, sleep = wait }: Gh = {},
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let data: unknown;
    try {
      data = JSON.parse(run(args));
    } catch (e) {
      const err = e as { message?: string; stderr?: unknown };
      const detail = `${String(err.stderr ?? "").trim()} ${err.message ?? ""}`.trim();
      const transient = e instanceof SyntaxError || TRANSIENT.test(detail);
      const delay = GH_WAITS_MS[attempt - 1];
      if (!transient || delay === undefined) {
        throw new Error(
          `could not read ${what} after ${attempt} attempt${attempt > 1 ? "s" : ""}: ${detail}`,
          { cause: e },
        );
      }
      console.error(`gh: ${what}: ${detail}; trying again in ${delay / 1000} s`);
      await sleep(delay);
      continue;
    }
    try {
      return check(data);
    } catch (e) {
      throw new Error(`${what}: unexpected response: ${(e as Error).message}`, {
        cause: e,
      });
    }
  }
}

const isObject = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The label names in a commits/<sha>/pulls response. Anything but a list of pull requests, each
 * with a list of named labels, throws: jq would read `{}` as a list with no labels.
 */
function pullLabels(data: unknown) {
  need(Array.isArray(data), "not a list of pull requests");
  const names: Set<string> = new Set();
  for (const pr of data) {
    need(isObject(pr) && Array.isArray(pr.labels), "a pull request without a list of labels");
    for (const label of pr.labels) {
      need(isObject(label) && typeof label.name === "string", "a label without a name");
      names.add(label.name);
    }
  }
  return [...names].sort();
}

/**
 * The labels of the pull requests that merged a commit. Urgency (spec §7) depends on them, so
 * labels that cannot be read, or a response of another shape, throw instead of counting as none.
 * One page is enough: for a commit on the default branch GitHub lists only the pull request
 * that merged it, and `--paginate --slurp` would change the shape to a list of pages.
 */
export function commitLabels(sha: string, repo: string, gh?: Gh): Promise<string[]> {
  return ghRead(
    ["api", `repos/${repo}/commits/${sha}/pulls`],
    `the labels of ${sha}`,
    pullLabels,
    gh,
  );
}

/**
 * The tags of the published releases (not drafts or pre-releases), which must include `tag`:
 * a list without it is malformed or cut short, and counting from it could widen the range of
 * commits to the whole history. A wider range only adds labels, so it can raise the urgency but
 * never lower it; the check keeps a broken list from costing hundreds of label reads.
 */
export function publishedTags(tag: string, repo: string, gh?: Gh): Promise<string[]> {
  return ghRead(
    ["api", `repos/${repo}/releases`, "--paginate", "--slurp"],
    "the published releases",
    (pages) => {
      need(Array.isArray(pages) && pages.length > 0, "not a list of pages");
      const tags: string[] = [];
      for (const page of pages) {
        need(Array.isArray(page), "a page that is not a list of releases");
        for (const r of page) {
          need(
            isObject(r) &&
              typeof r.tag_name === "string" &&
              typeof r.draft === "boolean" &&
              typeof r.prerelease === "boolean",
            "a release without tag_name, draft and prerelease",
          );
          if (!r.draft && !r.prerelease) tags.push(r.tag_name);
        }
      }
      need(tags.includes(tag), `${tag} is not among them`);
      return tags;
    },
    gh,
  );
}

/**
 * The subjects since the previous published release, each with its pull request's labels.
 */
async function commitsSince(tag: string, repo: string) {
  const previous = previousRelease(await publishedTags(tag, repo), tag);
  const range = previous ? `${previous}..${tag}` : tag;
  const log = execFileSync("git", ["log", "--format=%H%x09%s", range], {
    encoding: "utf8",
    maxBuffer: 64 << 20,
  });
  const commits = [];
  for (const line of log.split("\n").filter(Boolean)) {
    const [sha = "", subject = ""] = line.split("\t");
    commits.push({ sha, subject, labels: await commitLabels(sha, repo) });
  }
  return commits;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    options: {
      tag: { type: "string" },
      repo: { type: "string" },
      assets: { type: "string" },
      commits: { type: "string" },
      published: { type: "string", multiple: true },
      offer: { type: "string" },
      out: { type: "string" },
      signed: { type: "string" },
      target: { type: "string", default: "linux" },
      channel: { type: "string", default: "release" },
      "build-id": { type: "string" },
      version: { type: "string" },
    },
  });
  const os = (values.target ?? "linux") as Os;
  targetOf(os);
  const published = (values.published ?? []).map(readOrNull);
  const nothing = values.offer === "nothing";
  if (values.offer !== undefined && !nothing) throw new Error("--offer takes only `nothing`");
  const channel = values.channel ?? "release";
  need(channel === "release" || channel === "nightly", "--channel takes release or nightly");
  if (channel === "nightly") {
    need(os === "linux" && !nothing && !values.tag, "a nightly is one Linux build, not a tag");
    const buildId = values["build-id"] ?? "";
    const version = values.version ?? "";
    need(!!values.assets, `${command} --channel nightly needs --assets`);
    const dir = values.assets;
    if (command === "build") {
      need(!!values.out, "build needs --out");
      const r = prepareNightly({ buildId, version, dir, published, now: new Date() });
      writeFileSync(values.out, r.body);
      console.error(`manifest: nightly ${r.version}`);
      return;
    }
    if (command === "verify") {
      need(!!values.signed, "verify needs --signed");
      const r = await checkSignedNightly(readFileSync(values.signed, "utf8"), {
        keys: UPDATE_KEYS,
        buildId,
        version,
        dir,
        published,
        now: new Date(),
      });
      process.stdout.write(`serial=${r.serial}\nversion=${r.version}\nkey=${r.key}\n`);
      return;
    }
    throw new Error("--channel nightly is for build and verify");
  }
  switch (command) {
    case "commits": {
      need(!!values.tag && !!values.repo, "commits needs --tag and --repo");
      const commits = await commitsSince(values.tag, values.repo);
      process.stdout.write(`${JSON.stringify(commits, null, 1)}\n`);
      return;
    }
    case "build": {
      need(!!values.out, "build needs --out");
      if (nothing) {
        const floor = floorOf(published);
        writeFileSync(
          values.out,
          buildManifest({
            serial: nextSerial(new Date(), floor?.serial ?? null),
            update: null,
            os,
          }),
        );
        return;
      }
      need(
        !!values.tag && !!values.assets && !!values.commits,
        "build needs --tag --assets --commits",
      );
      const commits = JSON.parse(readFileSync(values.commits, "utf8"));
      const { body } = prepareRelease({
        tag: values.tag,
        dir: values.assets,
        commits,
        published,
        now: new Date(),
        os,
      });
      writeFileSync(values.out, body);
      for (const line of uncountedSecurity(commits)) process.stdout.write(`${line}\n`);
      const offer = (parseManifest(body) as any).manifest.update;
      console.error(
        `manifest: Vimma ${offer.displayVersion} · Firefox ${offer.appVersion}, build ${offer.buildId}, ` +
          `${offer.urgent ? `security (${offer.advisories.join(", ") || "no advisory ID"})` : "normal"}`,
      );
      return;
    }
    case "verify": {
      need(!!values.signed, "verify needs --signed");
      need(
        nothing || (!!values.tag && !!values.assets),
        "verify needs --tag and --assets, or --offer nothing",
      );
      const r = await checkSigned(readFileSync(values.signed, "utf8"), {
        keys: UPDATE_KEYS,
        tag: nothing ? null : (values.tag ?? null),
        dir: values.assets ?? null,
        published,
        now: new Date(),
        os,
      });
      process.stdout.write(`serial=${r.serial}\nversion=${r.version}\nkey=${r.key}\n`);
      return;
    }
    case "pem":
      process.stdout.write(pinnedPem());
      return;
    default:
      throw new Error("usage: manifest.ts commits|build|verify|pem (see the file's header)");
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`manifest: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
