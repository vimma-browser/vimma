/**
 * How CHANGELOG.md's entries are read, shared by tools/release/changelog.ts (which moves the
 * hand-written lines into a release) and tools/whats-new/whats-new.ts (which bundles the notes
 * into the build), so that the release notes and the bundled notes cannot disagree on what an
 * entry holds (spec whats-new, decision 3). It lives here rather than in tools/release/ because
 * `npm run import` runs the bundling step, and the browser jobs skip a change under
 * tools/release/ (tools/ci/docs-only.mjs, BROWSER_SKIP). Node built-ins only.
 */

export const UNRELEASED = "## [Unreleased]";
/** Keep a Changelog's section names: the headings a hand-written item may sit under. */
export const HAND_SECTIONS = new Set([
  "Added",
  "Changed",
  "Deprecated",
  "Removed",
  "Fixed",
  "Security",
]);
/**
 * Headings inside a release entry: Keep a Changelog's, release-please's (release-please-config
 * .json changelog-sections) and its breaking-changes heading. Any other `### ` heading, such as
 * the `### Third-party notice` release.yml appends to a release's notes, ends the entry.
 */
export const ENTRY_SECTIONS = new Set([
  ...HAND_SECTIONS,
  "Documentation",
  "Tests",
  "Build",
  "CI",
  "Miscellaneous",
  "⚠ BREAKING CHANGES",
]);
/** A release heading as release-please writes it, with or without a compare link. */
export const VERSION_HEADING = /^## \[?(\d+\.\d+\.\d+[^\]\s(]*)\]?[\s(]/;

export type Section = {
  name: string;
  /** each a `- ` line plus its indented continuation lines, joined by "\n" */
  items: string[];
};

export const isHeading2 = (line: string) => line.startsWith("## ");

/**
 * The items of each section of `lines` (an entry without its heading) that start with `marker`:
 * `- ` for the hand-written ones, `* ` for release-please's.
 */
export function sectionItems(lines: string[], marker: "- " | "* "): Section[] {
  const sections: Section[] = [];
  let current: Section | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const heading = /^### (.+)$/.exec(line);
    if (heading) {
      current = { name: heading[1] as string, items: [] };
      sections.push(current);
    } else if (current && line.startsWith(marker)) {
      let item = line;
      while (/^ {2}\S/.test(lines[i + 1] ?? "")) item += `\n${lines[++i]}`;
      current.items.push(item);
    }
  }
  return sections.filter((s) => s.items.length > 0);
}

/** The hand-written items at the top of each section of `lines` (an entry without its heading). */
export const handItems = (lines: string[]) => sectionItems(lines, "- ");

/**
 * Where the newest release entry starts and ends in `lines`: from the first version heading up
 * to the next `## ` heading, a `---` rule or a heading that is not a changelog section.
 */
export function newestEntry(
  lines: string[],
): { start: number; end: number; version: string } | null {
  const start = lines.findIndex((l) => VERSION_HEADING.test(l));
  if (start === -1) return null;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const line = lines[end] as string;
    if (isHeading2(line) || line === "---") break;
    const h3 = /^### (.+)$/.exec(line);
    if (h3 && !ENTRY_SECTIONS.has(h3[1] as string)) break;
  }
  const version = VERSION_HEADING.exec(lines[start] ?? "")?.[1] as string;
  return { start, end, version };
}
