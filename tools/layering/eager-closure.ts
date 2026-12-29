/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The modules vimma.js loads before the window's first paint, from the import graph
// (docs/specs/startup-lazy-modules.md, decision 13): every module reachable from it through
// eager imports, each with the chain of imports that brought it in. A real start loads more
// (category entries, observers): browser_vimma_startup_modules.ts counts those.

import { join } from "node:path";
import type { Edge } from "./model.ts";
import { scanModule } from "./scan.ts";
import { treeScan } from "./tree.ts";
import { flatCore } from "../sync-core.ts";

/** The window script browser.xhtml runs before its first paint. */
export const WINDOW_SCRIPT = "vimma.js";

/**
 * Modules vimma.js imports only under a test pref, which a user's start never loads: the
 * snapshot module, which only browser.startup.record loads.
 */
// The same path as StartupSnapshot.MODULE, which the mochitest leaves out: rename both together.
export const TEST_ONLY: ReadonlySet<string> = new Set(["services/StartupSnapshot.sys.mjs"]);

/**
 * Every module reachable from `start` through eager edges, with the shortest chain of imports
 * from `start` to it (`start` first, the module last). Lazy edges, folder references and the
 * modules of `skip` are not followed.
 */
export function eagerClosure(
  edges: readonly Edge[],
  start: string,
  skip: ReadonlySet<string> = new Set(),
): Map<string, string[]> {
  const out = new Map<string, Edge[]>();
  for (const e of edges) {
    if (e.kind !== "eager" || e.to.endsWith("/") || skip.has(e.to)) continue;
    const list = out.get(e.from) ?? [];
    list.push(e);
    out.set(e.from, list);
  }
  const reached = new Map<string, string[]>();
  let frontier: string[][] = [[start]];
  while (frontier.length) {
    const next: string[][] = [];
    for (const chain of frontier) {
      for (const e of out.get(chain.at(-1) ?? start) ?? []) {
        if (e.to === start || reached.has(e.to)) continue;
        const longer = [...chain, e.to];
        reached.set(e.to, longer);
        next.push(longer);
      }
    }
    frontier = next;
  }
  return reached;
}

/**
 * The modules of the checkout at `root` that vimma.js loads before the first paint, by their
 * path under vimma/ (`core/keymap.mjs`), with their import chains. vimma-core's modules are read
 * as sync-core copies them into core/, since that copy is what the browser loads.
 */
export function startupModules(root: string): Map<string, string[]> {
  const edges = [...treeScan(root).edges];
  for (const [path, text] of flatCore(join(root, "packages/vimma-core/src"))) {
    if (path.endsWith(".mjs")) edges.push(...scanModule(text, `core/${path}`).edges);
  }
  return eagerClosure(edges, WINDOW_SCRIPT, TEST_ONLY);
}
