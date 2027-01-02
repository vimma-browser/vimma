/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What about:vimma-guide and `:help <words>` compute from the index of the build's documents
 * (docs/specs/agent-help.md, behaviours 4 to 7, delivery 2): a section's address in the page, its
 * name on the command line, the sections around it, and where each of the documents' links leads.
 * Pure, so that the page and the host read the same answers and a test holds them.
 */
import type { GuideIndex, GuideSection } from "./guide-index.ts";

/** The page (behaviour 4); a section is its fragment, sectionHash(). */
export const GUIDE_PAGE_URL = "about:vimma-guide";

/**
 * The pref the page, `:guide` and `:help <words>` wait behind while the feature is built
 * (decision 19). The window's command line and the about pages' registrar, which load before the
 * first paint, name it themselves so that this module does not load then.
 */
export const AGENT_HELP_PREF = "vimma.feature.agent_help";

/** The document whose sections' fragments are their anchors alone. */
const MAIN_FILE = "guide.md";

/** The project on GitHub, where a document the build does not carry is read (behaviour 7). */
const REPO = "https://github.com/vimma-browser/vimma";

/**
 * A section's fragment in the page, without `#`: a section of the guide is its anchor, as the
 * guide's address on GitHub is, and one of another document is `<document>:<anchor>`
 * (`limits:copy-mode`), since the two documents share five anchors. No anchor holds `:`
 * (headingAnchor drops it), so the two forms never meet.
 */
export function sectionHash(s: Pick<GuideSection, "file" | "anchor">): string {
  return s.file === MAIN_FILE ? s.anchor : `${s.file.replace(/\.md$/, "")}:${s.anchor}`;
}

/** The page's address for a section. */
export const sectionUrl = (s: Pick<GuideSection, "file" | "anchor">): string =>
  `${GUIDE_PAGE_URL}#${sectionHash(s)}`;

/** The section a fragment names (decoded, without `#`), or null. */
export function sectionByHash(index: GuideIndex, hash: string): GuideSection | null {
  if (!hash) return null;
  const colon = hash.indexOf(":");
  const file = colon < 0 ? MAIN_FILE : `${hash.slice(0, colon)}.md`;
  // A fragment that names the guide itself is not one the page writes.
  if (colon >= 0 && file === MAIN_FILE) return null;
  const anchor = colon < 0 ? hash : hash.slice(colon + 1);
  return index.sections.find((s) => s.file === file && s.anchor === anchor) ?? null;
}

/** Lower case, runs of spaces as one: how a typed name is compared. */
const folded = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * A section's name on the command line, which `:help <name>` opens exactly: its title, or, when
 * another section of the documents has the same title ("Copy mode" is in both), the titles above
 * it too, joined by ` › `, which no two sections share.
 */
export function sectionName(index: GuideIndex, s: GuideSection): string {
  const title = folded(s.title);
  const shared = index.sections.some((o) => o !== s && folded(o.title) === title);
  return shared ? [...s.parents, s.title].join(" › ") : s.title;
}

/** The section whose name (sectionName) is `name` in any case and spacing, or null. */
export function findSection(index: GuideIndex, name: string): GuideSection | null {
  const want = folded(name);
  if (!want) return null;
  return index.sections.find((s) => folded(sectionName(index, s)) === want) ?? null;
}

/** What the command line says when no section matches (behaviour 6). */
export const noMatchText = (words: string): string =>
  `no section of the guide matches ${words.trim()}`;

/** The sections above `s`, outermost first: the headings its `parents` name. */
export function sectionPath(index: GuideIndex, s: GuideSection): GuideSection[] {
  const out: GuideSection[] = [];
  let level = s.level;
  for (let i = s.number - 2; i >= 0 && level > 1; i--) {
    const o = index.sections[i]!;
    if (o.file !== s.file) break;
    if (o.level < level) {
      out.unshift(o);
      level = o.level;
    }
  }
  return out;
}

/** The sections before and after `s` in the index's order, across the documents. */
export function neighbours(
  index: GuideIndex,
  s: GuideSection,
): { before: GuideSection | null; after: GuideSection | null } {
  return {
    before: index.sections[s.number - 2] ?? null,
    after: index.sections[s.number] ?? null,
  };
}

/** `s` and the sections under it, in order: what the page draws for `s` (decision 15). */
export function subsections(index: GuideIndex, s: GuideSection): GuideSection[] {
  return index.sections.filter((o) => o.file === s.file && o.line >= s.line && o.line < s.end);
}

/** A version a release tag can carry: `0.1.31`, `0.2.0-beta.1`. */
const TAG_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;

/** The tag of the release `version` was built as, or `main` for a version no tag can carry. */
export const docsRef = (version: string): string =>
  TAG_VERSION.test(version) ? `v${version}` : "main";

/** `text` with its percent escapes decoded, or as it is when one is malformed. */
function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Where a link of the documents leads: a section of the page, or an address on the web. */
export type LinkTarget =
  | { kind: "section"; section: GuideSection }
  | { kind: "web"; url: string };

/**
 * Where a link of document `from` leads (behaviour 7): a link to a section the build carries
 * opens it in the page; one to another file of the repository opens that file on GitHub at
 * `ref`; an `https` or `http` address stays itself. Anything else (another scheme, a path that
 * leaves the repository, an address without a scheme) is no link, and the page draws its text.
 * @param ref  the build's release tag, docsRef()
 */
export function linkTarget(
  index: GuideIndex,
  from: string,
  href: string,
  ref: string,
): LinkTarget | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    return /^https?:\/\/[^/]/i.test(href) ? { kind: "web", url: href } : null;
  }
  if (href.startsWith("//")) return null;
  const root = `${REPO}/blob/${ref}/`;
  let url: URL;
  try {
    url = new URL(href, `${root}docs/${from}`);
  } catch {
    return null;
  }
  if (!url.href.startsWith(root)) return null;
  const path = decoded(url.pathname.slice(new URL(root).pathname.length));
  const file = path.startsWith("docs/") ? path.slice("docs/".length) : null;
  if (file !== null && index.files.includes(file)) {
    const anchor = decoded(url.hash.slice(1));
    const section = anchor
      ? index.sections.find((s) => s.file === file && s.anchor === anchor)
      : index.sections.find((s) => s.file === file);
    if (section) return { kind: "section", section };
  }
  return { kind: "web", url: url.href };
}
