/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Downloads from the agent workspace, pure (docs/specs/vimma-mcp.md, decision 31, sub-PR 2c):
 * what is dangerous (d) by name, type, first bytes and the names inside a zip; ClamAV's answer
 * (g); the quarantine folder (b); the notices (a, g). The browser's ctl/AgentDownloads.sys.mts
 * reads the bytes and runs the checks; every byte here is the page's choice, so nothing here
 * throws on any input, and the zip lister only reads the central directory, never extracts.
 */

import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";

/** The gate's tool for a download: a grant covers it like any other (decision 21). */
export const DOWNLOAD_TOOL = "vimma_download";

export type DangerKind = "executable" | "script" | "installer" | "archive";
export type Danger = { kind: DangerKind; text: string };

/** Executables and libraries by extension (decision 31 d), beside Firefox's own list. */
export const EXECUTABLE_EXTENSIONS = Object.freeze([
  "exe",
  "com",
  "scr",
  "dll",
  "so",
  "dylib",
  "bin",
  "run",
  "elf",
  "out",
  "jar",
  "app",
  "ko",
]);
/** Scripts (decision 31 d); `.desktop` launches a command, so it is one. */
export const SCRIPT_EXTENSIONS = Object.freeze([
  "sh",
  "bash",
  "zsh",
  "fish",
  "csh",
  "ksh",
  "py",
  "pyw",
  "pyz",
  "pl",
  "rb",
  "js",
  "mjs",
  "cjs",
  "ps1",
  "psm1",
  "bat",
  "cmd",
  "vbs",
  "wsf",
  "desktop",
  "command",
  "applescript",
  "lua",
  "php",
]);
/** Installers and packages (decision 31 d). */
export const INSTALLER_EXTENSIONS = Object.freeze([
  "deb",
  "rpm",
  "appimage",
  "flatpak",
  "flatpakref",
  "snap",
  "msi",
  "msix",
  "dmg",
  "pkg",
  "apk",
  "xpi",
  "crx",
]);
/**
 * Archives Vimma cannot look inside without a parser it does not ship (decision 31 d): dangerous
 * by default. A zip is listed instead (its central directory).
 */
export const ARCHIVE_EXTENSIONS = Object.freeze([
  "tar",
  "tgz",
  "tbz",
  "tbz2",
  "txz",
  "tzst",
  "gz",
  "bz2",
  "xz",
  "zst",
  "lz",
  "lzma",
  "z",
  "7z",
  "rar",
  "cab",
  "cpio",
  "iso",
  "img",
]);

const KIND_TEXT: Record<DangerKind, string> = {
  executable: "an executable",
  script: "a script",
  installer: "an installer or package",
  archive: "an archive Vimma cannot look inside",
};

const danger = (kind: DangerKind, detail?: string): Danger => ({
  kind,
  text: detail ? `${KIND_TEXT[kind]} (${detail})` : KIND_TEXT[kind],
});

/** Control characters, line breaks and bidi overrides become spaces: one line, read as is. */
const UNSAFE = new RegExp(`${UNSAFE_TO_SHOW}+`, "g");

/** @param s  one line, without control or bidi characters, cut at `max` */
function oneLine(s: unknown, max = 80): string {
  const text = String(s ?? "")
    .replace(UNSAFE, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
}

/**
 * A file name's extensions, lower case, last first: `a.tar.gz` → `["gz", "tar"]`. Trailing dots
 * and spaces (which some systems drop) do not hide one.
 */
function extensions(name: string): string[] {
  // Stryker disable next-line StringLiteral: no name has no extension, as a name without a dot has none
  const path = String(name ?? "");
  // Stryker disable next-line StringLiteral: split() always gives pop() a part
  const base = path.split(/[/\\]/).pop() ?? "";
  return base
    .replace(/[. ]+$/, "")
    .toLowerCase()
    .split(".")
    .slice(1)
    .reverse();
}

/**
 * Whether a file is dangerous by its name (decision 31 d): core's lists, and Firefox's own
 * executable list when the browser passes it (nsIApplicationReputationService.isExecutable).
 */
export function dangerousName(
  name: string,
  { isExecutable }: { isExecutable?: (name: string) => boolean } = {},
): Danger | null {
  const [last] = extensions(name);
  if (!last) return null;
  if (SCRIPT_EXTENSIONS.includes(last)) return danger("script");
  if (INSTALLER_EXTENSIONS.includes(last)) return danger("installer");
  if (EXECUTABLE_EXTENSIONS.includes(last)) return danger("executable");
  if (ARCHIVE_EXTENSIONS.includes(last)) return danger("archive");
  try {
    // Stryker disable next-line OptionalChaining: with no isExecutable the call throws, and the catch gives the same null
    if (isExecutable?.(String(name).replace(/[. ]+$/, ""))) return danger("executable");
  } catch {
    // Firefox's check failed: the name alone decides.
  }
  return null;
}

/** MIME types (decision 31 d), without parameters, lower case. */
const DANGEROUS_TYPES: Record<string, DangerKind> = {
  "application/x-executable": "executable",
  "application/x-elf": "executable",
  "application/x-sharedlib": "executable",
  "application/x-pie-executable": "executable",
  "application/x-mach-binary": "executable",
  "application/x-msdownload": "executable",
  "application/x-msdos-program": "executable",
  "application/vnd.microsoft.portable-executable": "executable",
  "application/java-archive": "executable",
  "application/x-sh": "script",
  "application/x-shellscript": "script",
  "text/x-shellscript": "script",
  "text/x-sh": "script",
  "application/x-python": "script",
  "text/x-python": "script",
  "application/x-perl": "script",
  "text/x-perl": "script",
  "application/x-ruby": "script",
  "application/x-bat": "script",
  "application/x-msbatch": "script",
  "application/x-desktop": "script",
  "application/vnd.debian.binary-package": "installer",
  "application/x-debian-package": "installer",
  "application/x-rpm": "installer",
  "application/x-redhat-package-manager": "installer",
  "application/vnd.appimage": "installer",
  "application/x-iso9660-appimage": "installer",
  "application/vnd.flatpak": "installer",
  "application/vnd.snap": "installer",
  "application/x-msi": "installer",
  "application/x-ms-installer": "installer",
  "application/x-apple-diskimage": "installer",
  "application/vnd.android.package-archive": "installer",
  "application/x-xpinstall": "installer",
  "application/x-tar": "archive",
  "application/gzip": "archive",
  "application/x-gzip": "archive",
  "application/x-bzip2": "archive",
  "application/x-xz": "archive",
  "application/zstd": "archive",
  "application/x-7z-compressed": "archive",
  "application/vnd.rar": "archive",
  "application/x-rar-compressed": "archive",
  "application/x-iso9660-image": "archive",
};

/**
 * Whether a file is dangerous by the type its server gave.
 * @param type  a Content-Type
 */
export function dangerousType(type: string | undefined | null): Danger | null {
  // Stryker disable next-line OptionalChaining,StringLiteral: split() always gives a first part, and no type is no dangerous type
  const bare = String(type ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  const kind = bare ? DANGEROUS_TYPES[bare] : undefined;
  return kind && Object.hasOwn(DANGEROUS_TYPES, bare!) ? danger(kind) : null;
}

const starts = (b: Uint8Array, sig: number[], at = 0) => {
  // Stryker disable next-line ConditionalExpression,ArithmeticOperator: defence in depth, also enforced by every() below: past the end b[i] is undefined, which is no byte of a signature
  if (b.length < at + sig.length) return false;
  return sig.every((v, i) => b[at + i] === v);
};

/** How many bytes from the start dangerousContent reads. */
export const HEAD_BYTES = 512;

/**
 * Whether a file is dangerous by its first bytes (decision 31 d): ELF, PE, Mach-O, a `#!` line,
 * and archives Vimma cannot list (gzip, xz, bzip2, 7z, rar, zstd, tar).
 * @param head  the first HEAD_BYTES bytes (or fewer: the whole file)
 */
export function dangerousContent(head: Uint8Array): Danger | null {
  if (starts(head, [0x7f, 0x45, 0x4c, 0x46])) return danger("executable", "ELF");
  if (starts(head, [0x4d, 0x5a])) return danger("executable", "PE");
  for (const sig of [
    [0xfe, 0xed, 0xfa, 0xce],
    [0xfe, 0xed, 0xfa, 0xcf],
    [0xce, 0xfa, 0xed, 0xfe],
    [0xcf, 0xfa, 0xed, 0xfe],
    [0xca, 0xfe, 0xba, 0xbe],
  ]) {
    if (starts(head, sig)) return danger("executable", "Mach-O");
  }
  if (starts(head, [0x23, 0x21])) return danger("script", "#!");
  if (starts(head, [0x1f, 0x8b])) return danger("archive", "gzip");
  if (starts(head, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00])) return danger("archive", "xz");
  if (starts(head, [0x42, 0x5a, 0x68])) return danger("archive", "bzip2");
  if (starts(head, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])) return danger("archive", "7z");
  if (starts(head, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07])) return danger("archive", "rar");
  if (starts(head, [0x28, 0xb5, 0x2f, 0xfd])) return danger("archive", "zstd");
  if (starts(head, [0x75, 0x73, 0x74, 0x61, 0x72], 257)) return danger("archive", "tar");
  return null;
}

// ---------------------------------------------------------------------------------------------
// The zip lister: the end-of-central-directory record, then the central directory's names.

/** The end record is 22 bytes and its comment at most 65535: the tail to read. */
export const ZIP_TAIL_BYTES = 22 + 0xffff;
/** The largest central directory listed; a bigger one makes the zip dangerous (unlistable). */
export const ZIP_MAX_DIRECTORY = 16 * 1024 * 1024;
/** The most names listed. */
export const ZIP_MAX_ENTRIES = 65534;

/** A byte, 0 past the end. */
const byte = (b: Uint8Array, at: number) => b[at] ?? 0;
const u16 = (b: Uint8Array, at: number) => byte(b, at) | (byte(b, at + 1) << 8);
const u32 = (b: Uint8Array, at: number) => (u16(b, at) | (u16(b, at + 2) << 16)) >>> 0;

/**
 * Where a zip's central directory is, from the file's tail.
 * @param tail  the last ZIP_TAIL_BYTES of the file (or all of it)
 * @param size  the file's size
 * @returns `none`: not a zip; `unlistable`: a zip Vimma will not list (zip64, out of bounds, too
 *   big)
 */
export function zipLocate(
  tail: Uint8Array,
  size: number,
):
  | { kind: "none" }
  | { kind: "unlistable" }
  | { kind: "zip"; offset: number; length: number; entries: number } {
  const base = size - tail.length;
  // Stryker disable next-line ArithmeticOperator: a record starting in the last 21 bytes cannot end with its comment where the tail ends
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) !== 0x06054b50) continue;
    const commentLength = u16(tail, i + 20);
    if (i + 22 + commentLength !== tail.length) continue;
    const entries = u16(tail, i + 10);
    const length = u32(tail, i + 12);
    const offset = u32(tail, i + 16);
    if (
      entries === 0xffff ||
      // Stryker disable next-line ConditionalExpression: defence in depth, also enforced below: a length of 0xffffffff is over ZIP_MAX_DIRECTORY
      length === 0xffffffff ||
      offset === 0xffffffff
    ) {
      return { kind: "unlistable" };
    }
    const end = base + i;
    if (offset + length > end || length > ZIP_MAX_DIRECTORY || u16(tail, i + 8) !== entries) {
      return { kind: "unlistable" };
    }
    return { kind: "zip", offset, length, entries };
  }
  return { kind: "none" };
}

/**
 * `mode`: the Unix mode `zip` keeps in the external attributes when the entry was made on Unix
 * (version made by, high byte 3), else null.
 */
export type ZipEntry = { name: string; mode: number | null };

/**
 * The entries of a central directory, or null when it does not hold `entries` well-formed
 * records.
 */
export function zipEntryList(cd: Uint8Array, entries: number): ZipEntry[] | null {
  if (entries > ZIP_MAX_ENTRIES) return null;
  // Stryker disable next-line ObjectLiteral: fatal is false by default; written out, as a name that is not UTF-8 must never throw
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const out: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < entries; n++) {
    // Stryker disable next-line ArithmeticOperator,ConditionalExpression: defence in depth, also enforced by the signature check (0 past the end) and `next > cd.length` below
    if (at + 46 > cd.length) return null;
    if (u32(cd, at) !== 0x02014b50) return null;
    const madeOnUnix = byte(cd, at + 5) === 3;
    const attributes = u32(cd, at + 38);
    const nameLength = u16(cd, at + 28);
    const extra = u16(cd, at + 30);
    const comment = u16(cd, at + 32);
    const next = at + 46 + nameLength + extra + comment;
    if (next > cd.length) return null;
    out.push({
      name: decoder.decode(cd.subarray(at + 46, at + 46 + nameLength)),
      mode: madeOnUnix ? attributes >>> 16 : null,
    });
    at = next;
  }
  return out;
}

/** S_IFMT and S_IFLNK (sys/stat.h). */
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** Whether an entry's path leaves the folder it is unpacked in: `..`, `/…`, `C:`. */
const leaves = (name: string) =>
  /^[/\\]/.test(name) || /^[A-Za-z]:/.test(name) || name.split(/[/\\]/).some((seg) => seg === "..");

/**
 * Whether a zip is dangerous by what it holds (decision 31 d; security.md
 * M13): any dangerous name inside, a nested zip (it cannot be listed without extracting), an entry
 * that unpacks with an exec bit or as a symbolic link, or a path that leaves its folder.
 */
export function zipVerdict(
  entries: (string | ZipEntry)[],
  options?: { isExecutable?: (name: string) => boolean },
): Danger | null {
  for (const entry of entries) {
    const { name, mode } = typeof entry === "string" ? { name: entry, mode: null } : entry;
    // No mode (not made on Unix) has no type and no exec bit.
    const bits = mode ?? 0;
    const shown = oneLine(name, 60);
    if (leaves(name))
      return { kind: "archive", text: `a zip with a path outside its folder (${shown})` };
    if ((bits & S_IFMT) === S_IFLNK) {
      return { kind: "archive", text: `a zip holding a symbolic link (${shown})` };
    }
    if (name.endsWith("/")) continue;
    const [last] = extensions(name);
    const inner = dangerousName(name, options) ?? (last === "zip" ? danger("archive") : null);
    if (inner) return { kind: "archive", text: `a zip holding ${inner.text} (${shown})` };
    if ((bits & 0o111) !== 0) {
      return { kind: "executable", text: `a zip holding an executable (${shown}, exec bit)` };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// ClamAV (decision 31 g).

/**
 * `clamscan`'s arguments: fixed, alerting on files it cannot open (encrypted, over its limits),
 * and the path after `--`, so a name starting with `-` is never an option.
 */
export function clamArguments(path: string): string[] {
  return [
    "--no-summary",
    "--stdout",
    "--alert-encrypted=yes",
    "--alert-exceeds-max=yes",
    "--",
    path,
  ];
}

/** Heuristics that say ClamAV could not look inside, not that it found something. */
const PARTIAL: readonly (readonly [RegExp, string])[] = [
  [/^Heuristics\.Encrypted\./, "encrypted"],
  [/^Heuristics\.Limits\.Exceeded/, "over ClamAV's limits"],
];

/**
 * `clamscan`'s answer: exit 0 clean, 1 infected, anything else an error. Found only by the
 * encrypted or over-the-limits heuristics, it is `partial`: not fully scanned.
 */
export function clamVerdict({
  exitCode,
  stdout,
}: {
  exitCode: number;
  stdout: string;
}):
  | { kind: "clean" }
  | { kind: "infected"; signature: string }
  | { kind: "partial"; reason: string }
  | { kind: "error" } {
  if (exitCode === 0) return { kind: "clean" };
  if (exitCode !== 1) return { kind: "error" };
  // Stryker disable next-line StringLiteral: no output has no FOUND line, as "" has none
  const found = [...String(stdout ?? "").matchAll(/:\s*([^\n]*?)\s+FOUND\s*$/gm)].map((m) =>
    // Stryker disable next-line StringLiteral: the group always takes part in a match
    String(m[1] ?? ""),
  );
  let partial: string | null = null;
  for (const signature of found) {
    const heuristic = PARTIAL.find(([re]) => re.test(signature));
    if (!heuristic) return { kind: "infected", signature: oneLine(signature, 60) || "a virus" };
    partial ??= heuristic[1];
  }
  if (partial) return { kind: "partial", reason: partial };
  return { kind: "infected", signature: "a virus" };
}

// ---------------------------------------------------------------------------------------------
// ClamAV's definitions and clamd (decisions 43-45).

/**
 * The arguments that make a scanner print its version and its definitions' version and date.
 * `clamdscan` asks clamd for them, so it gets the same config file as the scan.
 */
export function clamVersionArguments(configFile?: string): string[] {
  return configFile ? [`--config-file=${configFile}`, "--version"] : ["--version"];
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The definitions' date from `--version` output (`ClamAV 1.5.4/28156/Sat Oct 17 09:25:46 2026`),
 * in milliseconds. ClamAV prints it with ctime(3), in local time. Null when the output has no
 * date: `clamdscan` with no clamd to ask prints only its own version.
 */
export function clamDefinitionsDate(text: string): number | null {
  const m =
    /^ClamAV [^/\n]+\/\d+\/\w{3} (\w{3}) +(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})\s*$/m.exec(
      // Stryker disable next-line StringLiteral: no output has no date, as "" has none
      String(text ?? ""),
    );
  if (!m) return null;
  const month = MONTHS.indexOf(String(m[1]));
  const [day = 0, h = 0, min = 0, sec = 0, year = 0] = m.slice(2).map(Number);
  if (month < 0 || min > 59 || sec > 60) return null;
  // Stryker disable next-line ConditionalExpression,LogicalOperator: defence in depth, also enforced by the getDate() check below: a day or hour out of range rolls the date over to another day
  if (day < 1 || day > 31 || h > 23) return null;
  const date = new Date(year, month, day, h, min, sec);
  return date.getDate() === day ? date.getTime() : null;
}

/**
 * Why the definitions are too old to call a scan clean, or null when they are not. A date in
 * the future (a clock behind the mirror's) is not stale.
 * @param maxDays  `[mcp] clamav_max_age_days`
 */
export function staleDefinitions(
  definitionsMs: number | null,
  nowMs: number,
  maxDays: number,
): string | null {
  if (definitionsMs === null) return "ClamAV's definitions have no date";
  const age = nowMs - definitionsMs;
  if (age <= maxDays * 86_400_000) return null;
  const days = Math.floor(age / 86_400_000);
  return `ClamAV's definitions are ${days} days old (over [mcp] clamav_max_age_days, ${maxDays})`;
}

/**
 * `clamdscan`'s arguments: the config file whose socket and alerts were checked, the file
 * passed as an open descriptor (clamd runs as another user and may not read the quarantine),
 * and the path after `--`. clamdscan has no `--alert-*` options; `clamdConfig` checks that
 * clamd.conf turns them on.
 */
export function clamdArguments(configFile: string, path: string): string[] {
  return [`--config-file=${configFile}`, "--fdpass", "--no-summary", "--stdout", "--", path];
}

/**
 * clamd's true, after it has dropped an inline comment: its optparser checks a boolean against
 * `^(yes|true|1|no|false|0)(( +)?#(.*))?$` (any case) and takes yes, true and 1 as true.
 */
const CLAMD_TRUE = /^(yes|true|1) *(#.*)?$/i;
/** clamd's false, read the same way. */
const CLAMD_FALSE = /^(no|false|0) *(#.*)?$/i;

const scanOn = (value: string) => CLAMD_TRUE.test(value);
const scanOff = (value: string) => CLAMD_FALSE.test(value);
/**
 * A size limit of 0, which clamd reads as no limit (optparser.c turns a size of 0 into the
 * largest it can hold). Any other size is refused: clamscan's own limits are libclamav's
 * CLI_DEFAULT_* values, defined outside optparser.c, so no size can be compared with them.
 * clamd matches a size with `^[0-9]+[KMG]?(( +)?#(.*))?$`, any case.
 */
const sizeUnlimited = (value: string) => /^0+[kmg]? *(#.*)?$/i.test(value);
/**
 * A number limit of 0, for the limits optparser.c says 0 disables. clamd matches a number with
 * `^[0-9]+((( +)?#(.*))?)$` and reads it with atoi.
 */
const numberUnlimited = (value: string) => /^0+ *(#.*)?$/.test(value);
/**
 * An option that must not be set: a limit whose default is not in optparser.c and that 0 is
 * not said to disable, an option with no default to compare with, or a developer option.
 */
const neverSet = () => false;
/**
 * BytecodeTimeout: at least optparser.c's default, 10000 ms, and small enough for clamd's atoi
 * to read as written.
 */
const bytecodeTimeout = (value: string) => {
  const n = Number(/^(\d+) *(#.*)?$/.exec(value)?.[1] ?? Number.NaN);
  return n >= 10_000 && n <= 2_147_483_647;
};
/**
 * ExcludePath: clamdscan skips a path that matches it and calls it clean, while clamscan as
 * Vimma runs it excludes nothing. Only optparser.c's own examples are taken, written exactly so:
 * no download can be under /proc or /sys.
 */
const systemExclude = (value: string) => value === "^/proc/" || value === "^/sys/";
/**
 * DatabaseDirectory: clamscan loads its signatures from CONST_DATADIR, its `--database` default
 * (optparser.c), a build setting that is /var/lib/clamav in the packages Vimma uses. clamd must
 * load the same ones, written exactly so.
 */
const packagedDatadir = (value: string) => value === "/var/lib/clamav";

export type ClamdOption = {
  /** The command-line name clamd also reads in the file. */
  alias?: string;
  /** clamd allows it more than once (FLAG_MULTIPLE). */
  multiple?: boolean;
  /**
   * The values with which clamd scans at least as much as clamscan with its defaults; left unset,
   * the option has the same default in both.
   */
  scans?: (value: string) => boolean;
};

/**
 * The clamd.conf options Vimma reads, with their names, command-line names and defaults from
 * ClamAV's common/optparser.c. An option not FLAG_MULTIPLE is refused when set twice.
 */
const CLAMD_OPTIONS: Map<string, ClamdOption> = new Map([
  ["LocalSocket", {}],
  ["TCPSocket", {}],
  ["TCPAddr", { multiple: true }],
  ["AlertEncrypted", { alias: "alert-encrypted" }],
  ["AlertExceedsMax", { alias: "alert-exceeds-max" }],
  // On by default; off, clamd skips what clamscan looks into.
  ["ScanPE", { alias: "scan-pe", scans: scanOn }],
  ["ScanELF", { alias: "scan-elf", scans: scanOn }],
  ["ScanMail", { alias: "scan-mail", scans: scanOn }],
  ["PhishingSignatures", { alias: "phishing-sigs", scans: scanOn }],
  ["PhishingScanURLs", { alias: "phishing-scan-urls", scans: scanOn }],
  ["HeuristicAlerts", { alias: "heuristic-alerts", scans: scanOn }],
  ["ScanHTML", { alias: "scan-html", scans: scanOn }],
  ["ScanOLE2", { alias: "scan-ole2", scans: scanOn }],
  ["ScanPDF", { alias: "scan-pdf", scans: scanOn }],
  ["ScanSWF", { alias: "scan-swf", scans: scanOn }],
  ["ScanXMLDOCS", { alias: "scan-xmldocs", scans: scanOn }],
  ["ScanHWP3", { alias: "scan-hwp3", scans: scanOn }],
  ["ScanOneNote", { alias: "scan-onenote", scans: scanOn }],
  ["ScanArchive", { alias: "scan-archive", scans: scanOn }],
  ["ScanImage", { alias: "scan-image", scans: scanOn }],
  ["ScanImageFuzzyHash", { alias: "scan-image-fuzzy-hash", scans: scanOn }],
  ["Bytecode", { alias: "bytecode", scans: scanOn }],
  ["AlgorithmicDetection", { alias: "algorithmic-detection", scans: scanOn }],
  // Off by default; on, clamd loads fewer signatures or skips a check.
  ["OfficialDatabaseOnly", { alias: "official-db-only", scans: scanOff }],
  ["DisableCertCheck", { alias: "nocerts", scans: scanOff }],
  // Limits: lower than clamscan's, clamd stops looking sooner.
  ["MaxScanSize", { alias: "max-scansize", scans: sizeUnlimited }],
  ["MaxFileSize", { alias: "max-filesize", scans: sizeUnlimited }],
  ["MaxEmbeddedPE", { alias: "max-embeddedpe", scans: sizeUnlimited }],
  ["MaxHTMLNormalize", { alias: "max-htmlnormalize", scans: sizeUnlimited }],
  ["MaxHTMLNoTags", { alias: "max-htmlnotags", scans: sizeUnlimited }],
  ["MaxScriptNormalize", { alias: "max-scriptnormalize", scans: sizeUnlimited }],
  ["MaxZipTypeRcg", { alias: "max-ziptypercg", scans: sizeUnlimited }],
  ["PCREMaxFileSize", { alias: "pcre-max-filesize", scans: sizeUnlimited }],
  ["MaxScanTime", { alias: "max-scantime", scans: numberUnlimited }],
  ["MaxRecursion", { alias: "max-recursion", scans: numberUnlimited }],
  ["MaxFiles", { alias: "max-files", scans: numberUnlimited }],
  ["MaxPartitions", { alias: "max-partitions", scans: neverSet }],
  ["MaxIconsPE", { alias: "max-iconspe", scans: neverSet }],
  ["MaxRecHWP3", { alias: "max-rechwp3", scans: neverSet }],
  ["PCREMatchLimit", { alias: "pcre-match-limit", scans: neverSet }],
  ["PCRERecMatchLimit", { alias: "pcre-recmatch-limit", scans: neverSet }],
  ["BytecodeTimeout", { alias: "bytecode-timeout", scans: bytecodeTimeout }],
  ["ExcludePath", { multiple: true, scans: systemExclude }],
  // The signatures clamscan loads, verified as clamscan verifies them. CVDCertsDirectory has no
  // default in optparser.c to compare with: never set.
  ["DatabaseDirectory", { alias: "datadir", scans: packagedDatadir }],
  ["CVDCertsDirectory", { alias: "cvdcertsdir", scans: neverSet }],
  // Hidden developer options (FLAG_HIDDEN): never set.
  ["DevACOnly", { alias: "dev-ac-only", scans: neverSet }],
  ["DevACDepth", { alias: "dev-ac-depth", scans: neverSet }],
  ["DevPerformance", { alias: "dev-performance", scans: neverSet }],
  ["DevLiblog", { alias: "dev-liblog", scans: neverSet }],
]);

/** Every name clamd reads for those options in the file, case as clamd matches it. */
const CLAMD_NAMES = new Map(
  [...CLAMD_OPTIONS].flatMap(([option, { alias }]) =>
    alias
      ? [
          [option, option],
          [alias, option],
        ]
      : [[option, option]],
  ),
);
const CLAMD_NAMES_LOWER = new Set([...CLAMD_NAMES.keys()].map((k) => k.toLowerCase()));

/**
 * clamd reads a line with fgets into 1024 bytes (512 in older releases) and parses what is left
 * as a line of its own; a line this long, with its LF, could be split, so it is refused.
 */
const CLAMD_LINE_BYTES = 512;

/**
 * A control character clamd would keep inside a line (it strips only spaces, tabs and the LF):
 * a CR, so CRLF too; a NUL, which ends what clamd reads of the line; anything else C0 or C1.
 */
function hasControl(line: string): boolean {
  for (const ch of line) {
    const c = ch.charCodeAt(0);
    if ((c < 0x20 && c !== 0x09) || (c >= 0x7f && c <= 0x9f)) return true;
  }
  return false;
}

/**
 * What clamd.conf says that matters here: the local socket, or why clamd is not used. clamd
 * must not listen on TCP (anyone on the network could answer), and must alert on encrypted
 * files and files over its limits, as `clamscan` is asked to, or such a file would scan clean.
 * Nor may it scan less than clamscan with its defaults: a scan turned off, fewer signatures, a
 * lower limit, an excluded path, another signature folder or a developer option
 * (CLAMD_OPTIONS). It reads the file as clamd's optparser does (ClamAV common/optparser.c), and
 * wherever the two readings could differ for these options it refuses the file instead: clamd
 * is then not used and clamscan scans.
 */
export function clamdConfig(text: string): { socket: string } | { problem: string } {
  const keys = new Map<string, string[]>();
  // Stryker disable next-line StringLiteral: no file sets no LocalSocket, as "" sets none
  const conf = String(text ?? "");
  const lines = conf.split("\n");
  const encoder = new TextEncoder();
  for (const [i, raw] of lines.entries()) {
    const n = i + 1;
    if (hasControl(raw)) return { problem: `line ${n} has a control character` };
    if (encoder.encode(raw).length + 1 >= CLAMD_LINE_BYTES) {
      return { problem: `line ${n} is too long for clamd to read whole` };
    }
    // clamd strips leading spaces and tabs only, then skips a comment.
    const line = raw.replace(/^[ \t]+/, "");
    // Stryker disable next-line LogicalOperator,ConditionalExpression: defence in depth, also enforced by the name lookup below ("" and "#…" name no option)
    if (!line || line.startsWith("#")) continue;
    const m = /^([^ \t]*)[ \t]*(.*?)[ \t]*$/.exec(line);
    const name = m?.[1] ?? "";
    const option = CLAMD_NAMES.get(name);
    if (!option) {
      // A name that only looks like one of these (other case, or run into a space clamd does
      // not split on) makes clamd refuse the whole file; it is not guessed at here.
      // Stryker disable next-line StringLiteral: a line with no word names no option, as "" does not
      const looks = (/\S+/.exec(line)?.[0] ?? "").toLowerCase();
      // Stryker disable next-line MethodExpression: defence in depth, also enforced by `looks`, which is `name` in lower case whenever `name` is such a name
      if (CLAMD_NAMES_LOWER.has(looks) || CLAMD_NAMES_LOWER.has(name.toLowerCase())) {
        return { problem: `clamd does not read ${name} (line ${n})` };
      }
      continue;
    }
    // clamd keeps the first setting and ignores later ones: a second one is refused.
    const values = keys.get(option) ?? [];
    // Stryker disable next-line OptionalChaining: every name in CLAMD_NAMES is an option of CLAMD_OPTIONS
    if (values.length && !CLAMD_OPTIONS.get(option)?.multiple) {
      return { problem: `clamd.conf sets ${option} twice` };
    }
    // Stryker disable next-line OptionalChaining,StringLiteral: a line with a name matched, and its value group always takes part
    keys.set(option, [...values, m?.[2] ?? ""]);
  }
  // An option's first value, or "" when it is not set.
  // Stryker disable next-line StringLiteral: an unset LocalSocket, AlertEncrypted or AlertExceedsMax is refused below whatever stands in for it, as long as it has no / first and is no yes
  const first = (option: string) => keys.get(option)?.[0] ?? "";
  if (keys.has("TCPSocket")) return { problem: "clamd listens on TCP" };
  const socket = first("LocalSocket");
  // clamd unquotes a value and drops an inline comment; a socket path written so is not used.
  if (/["#]/.test(socket)) return { problem: "LocalSocket has a quote or a #" };
  if (!socket.startsWith("/")) return { problem: "no LocalSocket" };
  if (!CLAMD_TRUE.test(first("AlertEncrypted"))) {
    return { problem: "clamd does not alert on encrypted files" };
  }
  if (!CLAMD_TRUE.test(first("AlertExceedsMax"))) {
    return { problem: "clamd does not alert on files over its limits" };
  }
  // Decision 45: clamd may make a scan faster, never weaker than clamscan's with its defaults.
  for (const [option, values] of keys) {
    // Stryker disable next-line OptionalChaining: every key is an option of CLAMD_OPTIONS
    const scans = CLAMD_OPTIONS.get(option)?.scans;
    if (scans && !values.every(scans)) {
      return { problem: `clamd would scan less than clamscan (${option})` };
    }
  }
  return { socket };
}

/**
 * A user's uid from /etc/passwd, or null.
 */
export function passwdUid(text: string, name: string): number | null {
  // Stryker disable next-line StringLiteral: no file names no user, as "" names none
  const passwd = String(text ?? "");
  for (const line of passwd.split("\n")) {
    const fields = line.split(":");
    if (fields[0] !== name) continue;
    // Stryker disable next-line StringLiteral: no uid field is not digits, as "" is not
    return /^\d+$/.test(fields[2] ?? "") ? Number(fields[2]) : null;
  }
  return null;
}

/**
 * Whether clamd's socket can be trusted: a socket owned by root or by clamav. One owned by the
 * user (or anyone else) could be a fake clamd that answers clean.
 */
export function clamdSocketTrusted(
  { isSocket, uid }: { isSocket: boolean; uid: number },
  clamavUid: number | null,
): boolean {
  return isSocket && (uid === 0 || (clamavUid !== null && uid === clamavUid));
}

// ---------------------------------------------------------------------------------------------
// The quarantine folder (decision 31 b).

/**
 * How `[mcp] download_dir` names the system's downloads folder (Firefox's, which follows
 * XDG_DOWNLOAD_DIR on Linux), as the whole first segment: the default is `<downloads>/vimma-agent`,
 * so that a system whose downloads folder is not `~/Downloads` gets no `~/Downloads` (#1984). No
 * real path can start with it: an absolute path starts with `/`.
 */
export const DOWNLOADS_TOKEN = "<downloads>";

/**
 * `[mcp] download_dir` as a path: `~` and `<downloads>` expanded, `.` and `..` resolved, no
 * trailing slash.
 * @param raw  valid (config.ts): `~/…`, `<downloads>/…` or absolute
 * @param downloads  the system's downloads folder, absolute
 */
export function resolveDownloadDir(raw: string, home: string, downloads: string): string {
  let p = raw.trim();
  if (p === "~" || p.startsWith("~/")) p = home + p.slice(1);
  else if (p === DOWNLOADS_TOKEN || p.startsWith(`${DOWNLOADS_TOKEN}/`)) {
    p = downloads + p.slice(DOWNLOADS_TOKEN.length);
  }
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return `/${out.join("/")}`;
}

/** Folders anyone can write to: never a quarantine. */
const SHARED_DIRS = ["/tmp", "/var/tmp", "/dev/shm"];

/**
 * Why a resolved folder is not a quarantine (decision 31 b; security.md
 * M12), or null: never `/`, home, the Downloads folder itself, a hidden folder of home (where
 * autostart, shell and app configs live) or a folder anyone can write to.
 * @param dir  absolute, resolved
 */
export function quarantineProblem(dir: string, home: string): string | null {
  const why = (what: string) => `must not be ${what}`;
  if (dir === "/") return why("/");
  if (dir === home) return why("your home folder");
  if (dir.toLowerCase() === `${home}/downloads`.toLowerCase()) {
    return why("the Downloads folder itself");
  }
  if (SHARED_DIRS.some((d) => dir === d || dir.startsWith(`${d}/`))) {
    return why("in /tmp, /var/tmp or /dev/shm");
  }
  if (dir.startsWith(`${home}/`)) {
    const hidden = dir
      .slice(home.length + 1)
      .split("/")
      .find((seg) => seg.startsWith("."));
    if (hidden) return why(`in a hidden folder (${oneLine(hidden, 30)})`);
  }
  return null;
}

/** A folder as notices show it: `~` for the home folder. */
export function displayDir(dir: string, home: string): string {
  if (home && (dir === home || dir.startsWith(`${home}/`))) return `~${dir.slice(home.length)}`;
  return dir;
}

// ---------------------------------------------------------------------------------------------
// The question's size and the notices (decision 31 a, g).

/**
 * A size for the question: SI units, one decimal under 10.
 * @param n  bytes, or -1 when unknown
 */
export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "unknown size";
  if (n < 1000) return `${n} B`;
  const units = ["kB", "MB", "GB", "TB"];
  let v = n;
  // Stryker disable next-line StringLiteral: n is 1000 or more here, so the loop always sets a unit
  let unit = "B";
  for (const u of units) {
    if (v < 1000) break;
    v /= 1000;
    unit = u;
  }
  // Stryker disable next-line Regex,EqualityOperator: under 10, toFixed(1) gives one digit, a dot and one digit, so .0 is only ever at the end; at exactly 10 both ways show "10"
  const shown = v < 10 ? v.toFixed(1).replace(/\.0$/, "") : String(Math.round(v));
  return `${shown} ${unit}`;
}

/**
 * The notice once a download is out of quarantine.
 * @param a  `dir` as shown
 */
export function downloadSavedNotice({
  name,
  dir,
  scan,
}: {
  name: string;
  dir: string;
  scan: "clean" | "stale" | "partial" | "none" | "error";
}): string {
  const how =
    scan === "clean"
      ? "scanned (ClamAV)"
      : scan === "stale"
        ? "scanned with outdated definitions (ClamAV)"
        : scan === "partial"
          ? "not fully scanned (ClamAV)"
          : scan === "error"
            ? "not scanned (ClamAV failed)"
            : "not scanned";
  return `saved "${oneLine(name, 60)}" to ${oneLine(dir, 60)}, ${how}`;
}

export type Refusal =
  | { kind: "http" }
  | { kind: "cap"; mb: number }
  | { kind: "place" }
  | { kind: "folder"; text: string }
  | { kind: "infected"; signature: string }
  | { kind: "danger"; text: string };

/** The notice when a download is refused before it is saved, or deleted after. */
export function downloadRefusedNotice(name: string, why: Refusal): string {
  const file = `"${oneLine(name, 60)}"`;
  switch (why.kind) {
    case "http":
      return `refused download ${file}: not https`;
    case "cap":
      return `refused download ${file}: over [mcp] download_max_mb (${why.mb} MB)`;
    case "place":
      return `refused download ${file}: not in the quarantine folder`;
    case "folder":
      return `refused download ${file}: the quarantine folder is not usable: ${oneLine(why.text, 80)}`;
    case "infected":
      return `deleted download ${file}: ClamAV found ${oneLine(why.signature, 60)}`;
    default:
      return `deleted download ${file}: ${oneLine(why.text, 80)}, not allowed`;
  }
}

/**
 * How long after an agent's granted step a download that starts in the step's tab is that
 * agent's (docs/specs/agent-one-question.md behaviour 10, decision 11; security.md M120): long
 * enough for a server that prepares a file, short enough that a page's own timer is the page's.
 */
export const STEP_DOWNLOAD_MS = 10_000;

/**
 * Whether a download that starts at `now` is the step's (security.md M120): within `windowMs`
 * after it, and only the first, so that one step cannot stand for a page's many files.
 * @param step  the last granted step in the download's tab, or undefined
 */
export function stepDownload(
  step: { at: number; used: boolean } | undefined,
  now: number,
  windowMs: number = STEP_DOWNLOAD_MS,
): boolean {
  if (!step || step.used) return false;
  const since = now - step.at;
  return since >= 0 && since <= windowMs;
}

/** A download's name as a step's result gives it: one line, cut at 60 (security.md M120). */
export const downloadName = (name: string): string => oneLine(name, 60);

/** What became of an agent's download, for its step's result (security.md M120). */
export type DownloadFate =
  | { state: "asked" }
  | { state: "downloading" }
  | { state: "failed" }
  | { state: "saved"; dir: string; scan: "clean" | "stale" | "partial" | "none" | "error" }
  | { state: "refused"; why: Refusal }
  | { state: "denied"; reason: string };

/** Why the gate refused a download, in the words of a step's result. */
const DENIED: Record<string, string> = {
  user: "the user said no",
  timeout: "the user did not answer",
  muted: "the user muted this agent",
  ignored: "the user muted this agent",
  busy: "too many agent requests were waiting",
  cancelled: "the agent's connection ended",
};

/**
 * The outcome a step's result gives for a file it downloaded (docs/specs/agent-one-question.md
 * behaviour 10): where it was saved and how it was scanned, why it was refused or deleted, or
 * that it is not done yet. One line of Vimma's words; the file's name, which the site chose, is
 * not in it.
 */
export function downloadOutcome(fate: DownloadFate): string {
  switch (fate.state) {
    case "asked":
      return "waiting for the user's answer in Vimma; a later result says what became of it";
    case "downloading":
      return "still downloading or being scanned; a later result says what became of it";
    case "saved":
      return downloadSavedNotice({ name: "", dir: fate.dir, scan: fate.scan }).replace(
        /^saved "" /,
        "saved ",
      );
    case "denied":
      return `refused: ${DENIED[fate.reason] ?? "not allowed"}`;
    case "failed":
      return "failed: the download stopped before it was complete";
  }
  const why = fate.why;
  switch (why.kind) {
    case "http":
      return "refused: not https";
    case "cap":
      return `refused: over Vimma's size limit for agent downloads (${why.mb} MB)`;
    case "place":
      return "refused: not in the agent download folder";
    case "folder":
      return `refused: the agent download folder is not usable: ${oneLine(why.text, 80)}`;
    case "infected":
      return `deleted: ClamAV found ${oneLine(why.signature, 60)}`;
    default:
      // Vimma's words only: a danger's text may name an entry of the file, which the site chose.
      return "deleted: Vimma found it dangerous, and it was not allowed";
  }
}
