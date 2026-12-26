/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * about:vimma's pure parts (spec docs/specs/m5-about-vimma.md): what a key event did, and the
 * redaction `:bug` applies before the report reaches the clipboard. Also the version line of
 * `:version` and the addresses of the issue forms (issue #2533).
 */

import { trimTrailing } from "../text/strings.ts";

import type { DispatchResult } from "../keys/dispatcher.ts";
import type { InstallType } from "../updates/updates.ts";

/** Any `scheme://…` up to whitespace: web pages, file:///, extensions. */
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/\S*?(?=[\s,;)\]]|[.,;:!?]?(?:\s|$))/gi;

/**
 * A character that ends a file name in the report (#1173): whitespace, a path separator, the
 * punctuation that the report or an error message puts around a path (`path:4:`, `"path"`,
 * `'path'`, `` `path` ``, `<path>`, `path,`, `path;`), any opening, closing, initial or final
 * punctuation (`(path)`, `[path]`, `“path”`, `«path»`, `「path」`), and past ASCII any dash or
 * other punctuation (`—`, `…`, which also ends an error workspaceReport cut to length, `·`, `•`,
 * `。`, `，`, `‼`), a zero-width space, a soft hyphen, arrows (`→`, `↔`, `⤴`: the arrow blocks,
 * emoji among them, since `↮` is `↔` and a mark in NFD) and bullets (`∙`, `○`, `●`, `◦`). Anything else continues the name: letters, marks, digits, emoji,
 * joiners, variation selectors, connector punctuation, symbols, and ASCII `-` `_` `+` `~` `@`
 * `#` `=` `|` and the like, so `/home/alice` is not the home in `/home/alice+b`.
 */
const END_CHAR = String.raw`(?:[\s/\\:;,"'${"`"}<>\p{Ps}\p{Pe}\p{Pi}\p{Pf}\u00AD\u200B]|(?![\0-\x7f])[\p{Pd}\p{Po}]|[\u2190-\u21FF\u27F0-\u27FF\u2900-\u297F\u2219\u25CB\u25CF\u25E6])`;

/**
 * What ends a name: an {@link END_CHAR}, or a run of `.`, `!` and `?` that closes a sentence,
 * with the end or an END_CHAR after it (`/home/alice... done`, `(see /home/alice.)`). Otherwise
 * they continue a name (`/home/alice.bak`, `/home/alice!x`).
 */
const ENDS_NAME = new RegExp(String.raw`${END_CHAR}|[.!?]+(?=$|${END_CHAR})`, "uy");

/** {@link ENDS_NAME}'s answer for each non-ASCII BMP character seen: 0 not yet, 1 ends, 2 not. */
const ENDS_BMP = new Uint8Array(0x10000);

/**
 * Whether the text at `at` ends a name: the end, or a character of {@link ENDS_NAME}.
 */
function endsName(text: string, at: number) {
  if (at === text.length) return true;
  // Most of what follows a near miss is an ASCII letter or digit: no need for the expression.
  const code = text.charCodeAt(at);
  const c = code | 0x20;
  // Stryker disable next-line ConditionalExpression,LogicalOperator,EqualityOperator: a shortcut; ENDS_NAME says the same
  if ((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)) return false;
  // A character past ASCII decides alone (`.!?` need what follows): remember each answer.
  // Stryker disable next-line all: a cache; a character past ASCII decides alone, so its remembered answer is its answer
  const memo = code >= 0x80 && (code < 0xd800 || code > 0xdfff);
  // Stryker disable next-line ConditionalExpression: a cache; without it ENDS_NAME answers the same
  if (memo && ENDS_BMP[code]) return ENDS_BMP[code] === 1;
  ENDS_NAME.lastIndex = at;
  const ends = ENDS_NAME.test(text);
  // Stryker disable next-line ConditionalExpression: a cache; only `memo` codes are read back
  if (memo) ENDS_BMP[code] = ends ? 1 : 2;
  return ends;
}

/**
 * The last index in `sorted` (ascending) whose value is at most `n` (0 if none is).
 */
function lastAtMost(sorted: number[], n: number) {
  let lo = 0;
  let hi = sorted.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((sorted[mid] ?? 0) <= n) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Where a run's clusters (a non-mark and the marks after it) start in the run and in its NFD:
 * the only offsets inside a run that NFD changes that map back. If the clusters ever
 * decomposed apart differently from the run as a whole, only the run's edges map.
 */
function clusterOffsets(run: string): { text: number[]; nfd: number[] } {
  const text = [0];
  const nfd = [0];
  let t = 0;
  let d = 0;
  for (const [cluster] of run.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    t += cluster.length;
    d += cluster.normalize("NFD").length;
    text.push(t);
    nfd.push(d);
  }
  // Unreachable with the Unicode data Node ships (no non-mark reorders past a cluster's edge,
  // checked over every code point); kept so a future Unicode cannot map an offset wrongly.
  // Stryker disable next-line all: the fallback is unreachable (above)
  return d === run.normalize("NFD").length ? { text, nfd } : { text: [0], nfd: [0] };
}

/** A stretch of the text, from where it starts in the text and in NFD. */
type Piece = {
  text: number;
  nfd: number;
  /** a run NFD changes; the other stretches map one to one */
  run?: string;
  /** the run's, once a match needs them */
  clusters?: { text: number[]; nfd: number[] };
};

/**
 * The next stretch of the text: ASCII, which is its own NFD and never reorders with its
 * neighbours, or up to 64 other code points and the marks after them. A cut before a non-mark
 * leaves NFD unchanged (no non-mark reorders past a cluster's edge), so the NFD of the whole
 * text is the stretches' NFDs end to end, and clusterOffsets walks one short stretch at most.
 */
const STRETCH = /[\0-\x7f]+|[^\0-\x7f]{1,64}\p{M}*/uy;

/**
 * `text` in NFD with a way back to `text`'s offsets, so a home and a path written in different
 * normal forms still match (an NFD $HOME is common on macOS) while the output keeps the text's
 * own characters. The NFD is one native call; the way back is built only as far as the matches
 * that need it, which arrive in order, one {@link STRETCH} at a time.
 */
function decomposed(text: string): { nfd: string; toText: (at: number) => number | undefined } {
  const nfd = text.normalize("NFD");
  const pieces: Piece[] = [{ text: 0, nfd: 0 }];
  const starts: number[] = [0];
  // Where the walk has got to, in step in both strings.
  let t = 0;
  let d = 0;
  const toText = (n: number) => {
    // Stryker disable next-line ConditionalExpression,EqualityOperator: walking past `n` maps the same offsets, sooner
    while (d <= n && t < text.length) {
      STRETCH.lastIndex = t;
      // Stryker disable next-line OptionalChaining,MethodExpression: STRETCH matches at every offset of a non-empty rest
      const stretch = STRETCH.exec(text)?.[0] ?? text.slice(t);
      // Stryker disable next-line ConditionalExpression,EqualityOperator: NFD leaves ASCII and U+0080 as they are
      const decomposedStretch = stretch.charCodeAt(0) < 0x80 ? stretch : stretch.normalize("NFD");
      if (decomposedStretch !== stretch) {
        pieces.push({ text: t, nfd: d, run: stretch });
        pieces.push({ text: t + stretch.length, nfd: d + decomposedStretch.length });
        starts.push(d, d + decomposedStretch.length);
      }
      t += stretch.length;
      d += decomposedStretch.length;
    }
    // Stryker disable next-line ObjectLiteral: `pieces` always holds the piece at 0, which `starts` finds
    const piece = pieces[lastAtMost(starts, n)] ?? { text: 0, nfd: 0 };
    const offset = n - piece.nfd;
    if (offset === 0 || piece.run === undefined) return piece.text + offset;
    piece.clusters ??= clusterOffsets(piece.run);
    const k = lastAtMost(piece.clusters.nfd, offset);
    return piece.clusters.nfd[k] === offset
      ? piece.text + (piece.clusters.text[k] ?? 0)
      : undefined;
  };
  return { nfd, toText };
}

/**
 * The report as `:bug` copies it: every URL becomes `<url>` and every path under `home` starts
 * with `~`. The home matches whatever the normal form on either side, and only as a whole name:
 * {@link ENDS_NAME} must follow it. Titles never enter the report, so there is nothing else to
 * strip. Limits: docs/security/22-bug-report.md. `home` is $HOME; "" leaves paths alone.
 */
export function redactReport(text: string, home: string): string {
  const out = text.replace(URL_RE, "<url>");
  // Linear scans rather than a regular expression built from $HOME (CodeQL js/polynomial-redos).
  const h = trimTrailing(home, "/").normalize("NFD");
  if (!h) return out;
  const { nfd, toText } = decomposed(out);
  let redacted = "";
  let from = 0;
  for (let at = nfd.indexOf(h); at !== -1; at = nfd.indexOf(h, at + 1)) {
    // Cheap first: the NFD of a character that ends a name ends one too (checked over every
    // code point), so a match that NFD says goes on is never mapped back.
    if (!endsName(nfd, at + h.length)) continue;
    const start = toText(at);
    const end = toText(at + h.length);
    // What ends the name is judged on the text as written: U+037E is `;` only in NFD.
    if (start === undefined || end === undefined || start < from || !endsName(out, end)) continue;
    redacted += `${out.slice(from, start)}~`;
    from = end;
  }
  return redacted + out.slice(from);
}

/**
 * What the dispatcher made of a key, for about:vimma's key log: the action id, or pass, cancel,
 * or `…` while a sequence is pending.
 */
export function describeOutcome(
  result: Pick<DispatchResult, "kind"> & { action?: { id: string } },
): string {
  if (result.kind === "action" && result.action) return result.action.id;
  if (result.kind === "pending") return "…";
  return result.kind;
}

/**
 * A duration in its two largest units: `4s`, `1m 30s`, `3h 12m`, `1d 2h` (seconds rounded down).
 */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const units: [number, string][] = [
    [Math.floor(s / 86400), "d"],
    [Math.floor(s / 3600) % 24, "h"],
    [Math.floor(s / 60) % 60, "m"],
    [s % 60, "s"],
  ];
  const first = units.findIndex(([n]) => n > 0);
  if (first === -1) return "0s";
  return units
    .slice(first, first + 2)
    .filter(([n]) => n > 0)
    .map(([n, u]) => `${n}${u}`)
    .join(" ");
}

/** The longest error the report keeps, in characters. */
const ERROR_MAX = 200;

export type WorkspaceReportData = {
  /** workspace definitions */
  count: number;
  /** this window's workspaces */
  window: { name: string; tabs: number; panes: number }[];
  /** this window's open unpinned tabs; null without workspaces */
  live: number | null;
  /** how long a restore into the window has been under way */
  pendingMs: number | null;
  /**
   * the last restore that never finished and the rebuild that ended the wait: why, how long
   * after the restore began, and how long ago
   */
  recovered: { reason: string; afterMs: number; agoMs: number } | null;
  /** the last failed rebuild's error */
  lastError: string | null;
};

/**
 * The report's workspace lines: the definitions, this window's workspaces with their tab and
 * pane counts, the open tabs beside the tabs the model holds (tab search and the side panel list
 * the model's, the status bar and `gt` the open ones: issue #546), then a restore still pending,
 * the last one that never finished, and the last rebuild error.
 */
export function workspaceReport({
  count,
  window,
  live,
  pendingMs,
  recovered,
  lastError,
}: WorkspaceReportData): string[] {
  const names = window.map((w) => `${w.name} ${w.tabs}t/${w.panes}p`).join(", ") || "none";
  let first = `Workspaces: ${count}; this window: ${names}`;
  if (window.length && live !== null) {
    const held = window.reduce((n, w) => n + w.tabs, 0);
    first += `; open tabs ${live}, in workspaces ${held}${held === live ? "" : " (out of step)"}`;
  }
  const lines = [first];
  if (pendingMs !== null) {
    lines.push(
      `  restore pending: ${formatAge(pendingMs)} (SessionStore has not said it finished)`,
    );
  }
  if (recovered) {
    lines.push(
      `  recovered: a restore that never finished (${recovered.reason}), rebuilt after ` +
        `${formatAge(recovered.afterMs)}, ${formatAge(recovered.agoMs)} ago`,
    );
  }
  if (lastError) {
    const flat = lastError.replace(/\s+/g, " ").trim();
    lines.push(`  error: ${flat.length > ERROR_MAX ? `${flat.slice(0, ERROR_MAX - 1)}…` : flat}`);
  }
  return lines;
}

/** What about:vimma's Version section and the bug form ask for. */
export interface Versions {
  vimma: string;
  firefox: string;
  buildId: string;
}

/** The line `:version` shows and copies, and the bug form's "Vimma version". */
export const versionText = ({ vimma, firefox, buildId }: Versions): string =>
  `Vimma ${vimma}, Firefox ${firefox}, Build ID ${buildId}`;

const NEW_ISSUE_URL = "https://github.com/vimma-browser/vimma/issues/new";

/** What `:feature` opens (.github/ISSUE_TEMPLATE/feature_request.yml). */
export const FEATURE_FORM_URL = `${NEW_ISSUE_URL}?template=feature_request.yml`;

/**
 * The bug form's "Install type" option for each install type it lists. The others (Vimma's pacman
 * repository, Flatpak, Nix, an unknown package) are left for the user to answer.
 */
export const BUG_FORM_INSTALL: Readonly<Partial<Record<InstallType, string>>> = Object.freeze({
  aur: "Arch PKGBUILD",
  "pkgbuild-release": "Arch PKGBUILD",
  deb: ".deb",
  rpm: ".rpm",
  appimage: "AppImage",
  tarball: "Tarball",
  dmg: "macOS .dmg",
  homebrew: "Homebrew (macOS)",
  source: "Built from source",
});

/** A distribution's name as os-release gives it: one short line. */
const DISTRIBUTION = /^[^\p{C}\p{Zl}\p{Zp}]{1,80}$/u;

/**
 * What `:bug` opens: the bug form (.github/ISSUE_TEMPLATE/bug_report.yml) with the fields Vimma
 * knows filled in by their ids. GitHub gets the address when the page loads, before the user
 * submits anything, so it holds these values and never more (docs/security/22-bug-report.md BG9).
 * `distribution` is os-release's PRETTY_NAME; in a Flatpak that is the runtime's, not the system's.
 */
export function bugFormUrl({
  version,
  installType,
  distribution,
}: {
  /** {@link versionText}'s line */
  version: string;
  installType: InstallType | null;
  distribution: string | null;
}): string {
  const install = installType ? BUG_FORM_INSTALL[installType] : undefined;
  const system =
    installType !== "flatpak" && distribution && DISTRIBUTION.test(distribution)
      ? distribution
      : undefined;
  const fields = { version, install, system };
  return Object.entries(fields).reduce(
    (url, [id, value]) => (value ? `${url}&${id}=${encodeURIComponent(value)}` : url),
    `${NEW_ISSUE_URL}?template=bug_report.yml`,
  );
}
