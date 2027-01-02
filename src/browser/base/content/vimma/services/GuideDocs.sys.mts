/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The documents the build carries (docs/specs/agent-help.md, behaviour 1 and Design): the guide,
// docs/limits.md and the index of their headings, which tools/sync-docs.ts writes and jar.mn
// packages under chrome://browser/content/vimma/docs/. Nothing of them is read at startup: the
// files load on the first `:help <words>`, `:guide` or about:vimma-guide of a session, once for
// the process, and the search's words are split then (core's prepareGuide), so that each later
// search only counts. The command line, the page and, in a later delivery, the agent command ask
// this module, so all three answer from the same text.

import { prepareGuide, searchGuide, searchSections } from "../core/guide-search.mjs";
import { findSection, sectionName } from "../core/guide-page.mjs";

import type { GuideIndex, GuideSection } from "../core/guide-index.mjs";
import type { PreparedGuide } from "../core/guide-search.mjs";

/** Where jar.mn packages the documents and their index. */
const DOCS = "chrome://browser/content/vimma/docs/";
const INDEX = "guide-index.json";

/** The documents as the page and the search read them. */
export interface Guide {
  index: GuideIndex;
  /** Each document's lines, by file name. */
  lines: ReadonlyMap<string, readonly string[]>;
  prepared: PreparedGuide;
  /** Each section's name (core's sectionName), in the index's order. */
  names: readonly string[];
}

let loading: Promise<Guide> | null = null;
let loaded: Guide | null = null;

async function text(name: string): Promise<string> {
  const response = await fetch(DOCS + name);
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response.text();
}

async function load(): Promise<Guide> {
  const index = JSON.parse(await text(INDEX)) as GuideIndex;
  const docs = await Promise.all(index.files.map(async (f) => [f, await text(f)] as const));
  const byFile = new Map(docs);
  const lines = new Map(docs.map(([f, t]) => [f, t.split("\n")] as const));
  const prepared = prepareGuide(searchSections(index, (f) => byFile.get(f) ?? ""));
  const names = index.sections.map((s) => sectionName(index, s));
  return { index, lines, prepared, names };
}

export const GuideDocs = {
  /** The documents, loaded on the first call; a failed load is tried again on the next. */
  load(): Promise<Guide> {
    if (!loading) {
      loading = load().then(
        (g) => (loaded = g),
        (e) => {
          loading = null;
          throw e;
        },
      );
    }
    return loading;
  },

  /** The documents when a call to load() has finished, else null. */
  get loaded(): Guide | null {
    return loaded;
  },

  /**
   * The sections that match `words` best, best first (core's searchGuide; behaviour 4).
   * @param limit  at most this many
   */
  search(guide: Guide, words: string, limit = 10): GuideSection[] {
    return searchGuide(guide.prepared, words, limit).map((h) => guide.index.sections[h.index]!);
  },

  /**
   * The section `words` open (behaviours 4 and 6): the one whose name they are, as a completion
   * of the command line writes it, or else the best match; null when nothing matches.
   */
  find(guide: Guide, words: string): GuideSection | null {
    return findSection(guide.index, words) ?? GuideDocs.search(guide, words, 1)[0] ?? null;
  },
};
