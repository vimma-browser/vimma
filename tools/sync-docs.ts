#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Bundles the documents a build carries (docs/specs/agent-help.md, behaviours 1 and 2, decisions
 * 1, 2 and 26): copies docs/guide.md and docs/limits.md into the git-ignored
 * src/browser/base/content/vimma/docs/, and writes the index of their headings beside them as
 * guide-index.json. jar.mn packages the three as chrome://browser/content/vimma/docs/, so what
 * Vimma answers about itself describes the version that runs and needs no request.
 *
 * `npm run import` runs it after sync-core and sync-browser, and so do `npm start`,
 * `npm run mochitest` and `npm run e2e` before they launch a build (syncSources in
 * tools/sync-browser.ts), so an edit to the guide reaches the next launch. The index is built
 * before anything is written: two headings of one file with one anchor fail the build and leave
 * the last copy as it was.
 *
 * Usage: node tools/sync-docs.ts   (from anywhere; reads the repository's docs/)
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { GUIDE_FILES, guideIndex } from "../packages/vimma-core/src/system/guide-index.ts";

/** Where the copies go, relative to the checkout: git-ignored, packaged by jar.mn. */
export const DOCS_DIR = "src/browser/base/content/vimma/docs";
/** The index's name beside the copies. */
export const INDEX_FILE = "guide-index.json";

/** A file's text, or null when it is not there: one read, with no check before it that the file
 * could change after. */
function readIfThere(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Copies the documents of the checkout at `root` and writes their index, each file only when
 * its content changed, so that a launch after no edit touches nothing the build links to.
 * @returns the files written
 * @throws when the index cannot be built (guideIndex); nothing is written then
 */
export function syncDocs(root: string): string[] {
  const docs = GUIDE_FILES.map((file) => ({
    file,
    text: readFileSync(join(root, "docs", file), "utf8"),
  }));
  const index = guideIndex(docs);
  const out = join(root, DOCS_DIR);
  const files = [
    ...docs.map((d) => ({ name: d.file, text: d.text })),
    { name: INDEX_FILE, text: `${JSON.stringify(index)}\n` },
  ];
  mkdirSync(out, { recursive: true });
  const written: string[] = [];
  for (const { name, text } of files) {
    const file = join(out, name);
    if (readIfThere(file) === text) continue;
    writeFileSync(file, text);
    written.push(file);
  }
  return written;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../", import.meta.url));
  try {
    const written = syncDocs(root);
    console.log(`sync-docs: ${written.length} written -> ${DOCS_DIR}/`);
  } catch (e) {
    console.error(`sync-docs: ${(e as Error).message}`);
    process.exit(1);
  }
}
