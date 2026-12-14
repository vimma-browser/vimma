/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What's new after an update (docs/specs/whats-new.md): whether to say once that Vimma is a new
// version, what the seen version becomes, and how `:whatsnew` groups the bundled releases. Pure
// rules (decision 6); the host brings the prefs, the windows and the bundled notes, and shows no
// message after an update while FEATURE_PREF is off.

import { compareVersions } from "../control/ctl-version.ts";
import type { InstallType } from "./updates.ts";

/** The message after an update: off until releases come at most once a week (decision 13). */
export const FEATURE_PREF = "vimma.feature.whatsNew";
/** The newest Vimma version whose notes the profile was told about (behaviour 1). */
export const SEEN_PREF = "vimma.whatsnew.seen";
/** How many releases the build carries (decision 4). */
export const BUNDLED_RELEASES = 20;

/** A bundled release: its version and its hand-written lines (decision 10). */
export type Release = { readonly version: string; readonly highlights: readonly string[] };

/**
 * A release as the build bundles it (tools/whats-new): its heading's date and Firefox version
 * (null when the heading names none), whether it fixes security issues, and release-please's
 * lists after the hand-written lines (decision 12). Every line is plain text with Markdown
 * links reduced to their text; the page sets it as text (decision 7).
 */
export type BundledRelease = Release & {
  readonly date: string;
  readonly firefox: string | null;
  readonly security: boolean;
  readonly added: readonly string[];
  readonly changed: readonly string[];
  readonly fixed: readonly string[];
};

/** `whats-new.json`: the newest BUNDLED_RELEASES releases, newest first, and the
 * hand-written lines under `[Unreleased]`, which only a source build lists (behaviour 8). */
export type BundledNotes = {
  readonly releases: readonly BundledRelease[];
  readonly unreleased: readonly string[];
};

export type Start = {
  /** The version to write to SEEN_PREF now, or null to leave it as it is. */
  record: string | null;
  /** The message to show once a window may show it, then record the running version; `count`
   * is null for a profile from before the feature (behaviour 10). */
  announce: { count: number | null; text: string } | null;
};

/** Whether `v` is a version that compares with others. */
const isVersion = (v: string) => !Number.isNaN(compareVersions(v, v));

/**
 * The releases with a version that compares, newest first, each version once. The lines under
 * `[Unreleased]` that a source build lists (behaviour 8) have no version: the page adds them
 * above these.
 */
function sorted<R extends Release>(releases: readonly R[]): R[] {
  const versions = new Set<string>();
  return releases
    .filter((r) => isVersion(r.version) && !versions.has(r.version) && !!versions.add(r.version))
    .sort((a, b) => compareVersions(b.version, a.version));
}

/**
 * How many releases after `seen` are older than the oldest bundled release (behaviour 9): the
 * gap in patch numbers, because release-please bumps only the patch (`always-bump-patch`), and
 * from a pre-release its own release counts too; null across a minor or major version, or when
 * the oldest bundled entry is a pre-release, where it is unknown.
 */
function notCarried(seen: string, newestFirst: readonly Release[]): number | null {
  const oldest = newestFirst.at(-1);
  if (!oldest || compareVersions(seen, oldest.version) >= 0) return 0;
  // Both are versions here (compareVersions took them), so the split always has three numbers.
  const s = seen.split(/[.-]/);
  const o = oldest.version.split(/[.-]/);
  if (oldest.version.includes("-") || s[0] !== o[0] || s[1] !== o[1]) return null;
  return Number(o[2]) - Number(s[2]) - (seen.includes("-") ? 0 : 1);
}

/** The notice-area line (behaviour 3); the count shows from two releases on. */
export function whatsNewMessage(running: string, count: number | null): string {
  const releases = (count ?? 1) > 1 ? ` in ${count} releases` : "";
  return `Vimma ${running} · :whatsnew shows what changed${releases}`;
}

/**
 * What the first start of `running` does. A new profile records it silently (behaviour 2); one
 * with no seen version, or one that cannot be parsed, is told once without a count
 * (behaviour 10); an older seen version is told when the releases since it hold a hand-written
 * line, and kept otherwise so the next message counts those releases too (decision 10); a
 * downgrade records silently and an equal version does nothing (behaviour 6). With the setting
 * off or in a source build, a message that was due is recorded instead of shown (behaviours 7
 * and 8), so turning it back on does not replay old releases.
 * @param input
 *   `seen`: SEEN_PREF, "" when unset; `newProfile`: Firefox's first-run signal
 *   (nsIBrowserHandler.firstRunProfile, decision 15); `enabled`: `[updates] whats_new`
 */
export function whatsNewStart({
  running,
  seen,
  newProfile,
  installType,
  enabled = true,
  releases,
}: {
  running: string;
  seen: string;
  newProfile: boolean;
  installType: InstallType;
  enabled?: boolean;
  releases: readonly Release[];
}): Start {
  if (!isVersion(running)) return { record: null, announce: null };
  let count: number | null = null;
  if (isVersion(seen)) {
    if (compareVersions(running, seen) < 0) return { record: running, announce: null };
    // An equal version has no unseen release, so it ends below with nothing to do.
    const page = whatsNewPage({ running, seen, releases });
    if (!page.unseen.some((r) => r.highlights.length > 0)) return { record: null, announce: null };
    // An unknown number of releases the build does not carry leaves the message without a count
    // rather than with one that is too low.
    count = page.notShown === null ? null : page.unseen.length + page.notShown;
  } else if (newProfile) {
    return { record: running, announce: null };
  }
  if (!enabled || installType === "source") return { record: running, announce: null };
  return { record: null, announce: { count, text: whatsNewMessage(running, count) } };
}

/**
 * How `:whatsnew` lists the bundled releases, newest first (behaviours 4, 9 and 10). After an
 * update the releases since the seen version, up to the running one, come first under one
 * heading (`since`, decision 5); for a profile from before the feature, the running release
 * alone; otherwise none. `notShown` counts the releases after the seen version the build does
 * not carry (null: unknown). Releases whose version cannot be compared are left out.
 * @param input  `seen`: SEEN_PREF as it was before the page opened, "" when unset
 */
export function whatsNewPage<R extends Release>({
  running,
  seen,
  releases,
}: {
  running: string;
  seen: string;
  releases: readonly R[];
}): { since: string | null; unseen: R[]; earlier: R[]; notShown: number | null } {
  const all = sorted(releases);
  if (!isVersion(seen)) {
    const unseen = all.filter((r) => compareVersions(r.version, running) === 0);
    return { since: null, unseen, earlier: all.filter((r) => !unseen.includes(r)), notShown: 0 };
  }
  if (compareVersions(running, seen) <= 0) {
    return { since: null, unseen: [], earlier: all, notShown: 0 };
  }
  const isUnseen = (r: R) =>
    compareVersions(r.version, seen) > 0 && compareVersions(r.version, running) <= 0;
  return {
    since: seen,
    unseen: all.filter(isUnseen),
    earlier: all.filter((r) => !isUnseen(r)),
    notShown: notCarried(seen, all),
  };
}

/**
 * Whether a window may show the message now (decisions 8 and 14): never in a private window,
 * and not while the agent workspace is active, where an agent's screenshots would hold it.
 * The host also waits, as for the update message, for a focused window out of DOM full screen.
 */
export function messageMayShow({
  privateWindow,
  agentWorkspace,
}: {
  privateWindow: boolean;
  agentWorkspace: boolean;
}): boolean {
  return !privateWindow && !agentWorkspace;
}

/** The project on GitHub: the page's only links go there (behaviour 5, decision 7). */
const PROJECT = "https://github.com/vimma-browser/vimma";

/** A version a release tag can carry: `0.1.31`, `0.2.0-beta.1`. */
const TAG_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** A release's page on GitHub, or null for a string that is not a version. */
export function releaseUrl(version: string): string | null {
  return TAG_VERSION.test(version) ? `${PROJECT}/releases/tag/v${version}` : null;
}

/** An issue's page on GitHub (a pull request's number redirects there too). */
export const issueUrl = (n: number): string => `${PROJECT}/issues/${n}`;

/** The full changelog, for the releases the build does not carry (behaviour 9). */
export const CHANGELOG_URL = `${PROJECT}/blob/main/CHANGELOG.md`;

/** A piece of a note's line, as the page draws it, each as text (decision 7). */
export type LinePart =
  | { kind: "text" | "bold" | "code"; text: string }
  | { kind: "issue"; text: string; number: number };

// `**bold**`, `` `code` `` and `#123`, where `#` follows no letter, digit, `#`, `&` or `/`, so that
// `C#`, `a#1` and a URL's fragment stay text.
const LINE_MARKS = /\*\*([^*]+)\*\*|`([^`]+)`|(?<![\w#&/])#([1-9]\d{0,6})\b/g;

/**
 * A bundled line split into the parts the page draws: bold and backticks as their own elements,
 * `#N` as a link to issue N, the rest as text. Markup in a line is never read as markup: every
 * part is text the page sets with textContent (decision 7).
 */
export function lineParts(line: string): LinePart[] {
  const parts: LinePart[] = [];
  let at = 0;
  for (const m of line.matchAll(LINE_MARKS)) {
    if (m.index > at) parts.push({ kind: "text", text: line.slice(at, m.index) });
    if (m[1] !== undefined) parts.push({ kind: "bold", text: m[1] });
    else if (m[2] !== undefined) parts.push({ kind: "code", text: m[2] });
    else parts.push({ kind: "issue", text: m[0], number: Number(m[3]) });
    at = m.index + m[0].length;
  }
  if (at < line.length) parts.push({ kind: "text", text: line.slice(at) });
  return parts;
}
