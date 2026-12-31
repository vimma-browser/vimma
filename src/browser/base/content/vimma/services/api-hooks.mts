/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What the higher folders hand recorded and agent APIs (ApiHost.sys.mts): the folder apis/'s one
// writer, from ConfigHost, and how to read `[mcp] ask`, from host/mcp-ops.mts. Each hands its part
// in as it loads, before the first paint; ApiHost itself loads when first used
// (docs/specs/startup-lazy-modules.md, decision 4), so they are held here rather than in it.

import type { AskMode } from "../core/agent.mjs";

/**
 * The folder apis/'s one writer, which ConfigHost hands in (ADR-026: services/ reaches config/
 * through an interface object), every step in ConfigHost's one edit queue: `create` writes a new
 * file from `compute` (handed "" when the name is taken, null when it is free) and never over one,
 * with `beside` first when given (a recorded service's description, recorded-apis behaviour 21),
 * which it takes back when the file cannot be written;
 * `trash` moves files aside to their removed names; `restore` brings the newest removed copies
 * back; `rename` moves one file to a free name when `check` accepts its text as read now; `edit`
 * rewrites one file in place with what `compute` makes of its text as read now (behaviours 43 to
 * 45), never a file that is gone nor one over `maxBytes` (a service file's cap by default);
 * `reload` reads the folder again.
 */
export type ApisWriter = {
  dir: () => string;
  create: (
    fileName: string,
    compute: (text: string | null) => { text: string } | { error: string },
    beside?: { fileName: string; text: string },
  ) => Promise<{ text: string } | { error: string }>;
  trash: (fileNames: string[]) => Promise<{ moved: [string, string][] } | { error: string }>;
  restore: (
    fileName: string,
    withIt: string[],
  ) => Promise<{ restored: string[]; kept: string[] } | { error: string }>;
  rename: (
    fromFile: string,
    toFile: string,
    check: ((text: string) => boolean) | null,
  ) => Promise<{ ok: true } | { error: string }>;
  edit: (
    fileName: string,
    compute: (text: string) => { text: string } | { error: string },
    maxBytes?: number,
  ) => Promise<{ ok: true } | { error: string }>;
  reload: () => Promise<void>;
};

let writer: ApisWriter | null = null;

/**
 * `[mcp] ask` in force, for the notices that say what becomes of a write
 * (docs/specs/agent-one-question.md decision 7): `sends`, whose notices say that each write asks,
 * until host/mcp-ops.mts hands in how to read it.
 */
let askModeNow: () => AskMode = () => "sends";

export const ApiHooks = {
  /**
   * ConfigHost hands in the folder's writer once, when it loads; a second writer is refused, so
   * no other module can put its own in the proposal's path.
   */
  connectFile(files: ApisWriter) {
    if (writer) throw new Error("apis/ already has its writer");
    writer = files;
  },

  /** The folder's writer, or null until ConfigHost has handed it in. */
  get writer(): ApisWriter | null {
    return writer;
  },

  /** Hands in how to read `[mcp] ask` (askModeNow); called once, by host/mcp-ops.mts. */
  useAskMode(read: () => AskMode) {
    askModeNow = read;
  },

  /** `[mcp] ask` as McpHost reads it. */
  askMode(): AskMode {
    return askModeNow();
  },
};
