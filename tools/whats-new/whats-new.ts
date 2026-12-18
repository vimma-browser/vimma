#!/usr/bin/env node
/**
 * Bundles the release notes into the build (spec whats-new, decisions 3, 4 and 12): reads
 * CHANGELOG.md and writes its newest BUNDLED_RELEASES releases, and the hand-written lines under
 * `[Unreleased]`, as `whats-new.json` into src/browser/config/vimma/ (git-ignored), where jar.mn
 * packages it as chrome://browser/content/vimma/updates/whats-new.json. `npm run import` runs it
 * after tools/version-files, so the notes match the checkout the binary is built from and
 * `:whatsnew` needs no request.
 *
 * Each release keeps its hand-written `- ` lines as `highlights`, then release-please's `* `
 * lines under Added, Changed and Fixed; the other sections release-please writes are left out.
 * Lines are plain text: a Markdown link becomes its text, and release-please's commit links are
 * dropped, because the page builds its own links from issue numbers (decision 7).
 *
 * Usage: node tools/whats-new/whats-new.ts   (from anywhere; reads the repository's CHANGELOG.md)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUNDLED_RELEASES,
  type BundledNotes,
  type BundledRelease,
} from "../../packages/vimma-core/src/updates/whats-new.ts";
import {
  UNRELEASED,
  VERSION_HEADING,
  handItems,
  isHeading2,
  newestEntry,
  sectionItems,
} from "./changelog-entries.ts";

/** release-please's heading ends with the date; tools/release/firefox-notes.ts adds the Firefox
 * version before it: `## [0.1.31](…) · Firefox 162.0 (2026-12-09)`. */
const DATE = /\((\d{4}-\d{2}-\d{2})\)\s*$/;
const FIREFOX = / · Firefox (\S+) \(/;
/** A release fixes security issues when its entry has a `### Security` section or a Firefox bump
 * names its advisory (tools/upstream/autopilot-body.ts); a Vimma fix is not marked, because
 * release-please files it under Fixed with nothing that tells it apart. */
const ADVISORY = /\bMFSA \d{4}-\d+/;
/** release-please's link to a commit, ` ([bb68ca7](…/commit/bb68ca7…))`. */
const COMMIT_LINK = / ?\(\[[0-9a-f]{7,40}\]\([^)\s]*\/commit\/[0-9a-f]+\)\)/g;
/** A Markdown link, whose text may hold balanced brackets (`[`[keys] prefix`](…)`) but not start
 * at a lone `[` in the line, as in release-please's "]s and [s step between splits ([#806](…))". */
const LINK = /\[((?:[^[\]]|\[[^[\]]*\])*)\]\([^)\s]*\)/g;

/** One item as plain text: no list marker, its continuation lines joined, links as text. */
function plain(item: string): string {
  return item
    .slice(2)
    .split("\n")
    .map((l) => l.trim())
    .join(" ")
    .replace(COMMIT_LINK, "")
    .replace(LINK, "$1")
    .trim();
}

/** The items of `names` sections among `sections`, as plain text, in the entry's order. */
const lines = (sections: { name: string; items: string[] }[], ...names: string[]) =>
  sections.filter((s) => names.includes(s.name)).flatMap((s) => s.items.map(plain));

/** One release entry: `entry` from its heading up to the next. */
function release(entry: string[], version: string): BundledRelease {
  const heading = entry[0] as string;
  const date = DATE.exec(heading)?.[1];
  if (!date) throw new Error(`CHANGELOG.md: the heading of ${version} has no date: ${heading}`);
  const body = entry.slice(1);
  const hand = handItems(body);
  const generated = sectionItems(body, "* ");
  const all = [...hand, ...generated];
  return {
    version,
    date,
    firefox: FIREFOX.exec(heading)?.[1] ?? null,
    security:
      all.some((s) => s.name === "Security") ||
      all.some((s) => s.items.some((i) => ADVISORY.test(i))),
    highlights: hand.flatMap((s) => s.items.map(plain)),
    added: lines(generated, "Added"),
    changed: lines(generated, "Changed"),
    fixed: lines(generated, "Fixed"),
  };
}

/**
 * @param markdown CHANGELOG.md
 * @returns its newest BUNDLED_RELEASES releases, newest first as the file lists them, and the
 *   hand-written lines under `[Unreleased]`
 * @throws when the file has no `[Unreleased]` heading, no release, or a release without a date
 */
export function bundledNotes(markdown: string): BundledNotes {
  const all = markdown.split("\n");
  const at = all.indexOf(UNRELEASED);
  if (at === -1) throw new Error(`CHANGELOG.md has no ${UNRELEASED} heading`);
  let end = at + 1;
  while (end < all.length && !isHeading2(all[end] as string)) end++;
  const unreleased = handItems(all.slice(at + 1, end)).flatMap((s) => s.items.map(plain));

  const releases: BundledRelease[] = [];
  for (let i = 0; i < all.length && releases.length < BUNDLED_RELEASES; i++) {
    if (!VERSION_HEADING.test(all[i] as string)) continue;
    const entry = newestEntry(all.slice(i)) as { end: number; version: string };
    releases.push(release(all.slice(i, i + entry.end), entry.version));
  }
  if (releases.length === 0) throw new Error("CHANGELOG.md has no release entry");
  return { releases, unreleased };
}

/**
 * Writes `whats-new.json` (bundledNotes) into `dir`.
 * @param dir created if missing
 * @returns the file written
 */
export function writeNotes(markdown: string, dir: string): string {
  const notes = bundledNotes(markdown);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "whats-new.json");
  writeFileSync(file, `${JSON.stringify(notes, null, 2)}\n`);
  return file;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = new URL("../../", import.meta.url);
  const markdown = readFileSync(new URL("CHANGELOG.md", root), "utf8");
  const file = writeNotes(markdown, fileURLToPath(new URL("src/browser/config/vimma/", root)));
  const { releases } = bundledNotes(markdown);
  console.log(
    `whats-new: ${releases.length} releases (${releases[0]?.version} to ${releases.at(-1)?.version}) -> ${file}`,
  );
}
