#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Names the Rust version Mozilla builds the verified Firefox source with
 * (docs/specs/release-pgo-lto.md, decision 18).
 *
 *   node tools/release/rust-toolchain.ts --toolchains engine/taskcluster/kinds/toolchain/rust.yml
 *       prints the version (such as 1.95.0) on stdout; or an ::error:: line and exits 1
 *
 * Cross-language LTO links Rust and C++ bitcode, which only works when rustc's LLVM can read
 * what the bootstrapped clang wrote. Mozilla pairs the two in each release: its Linux build takes
 * the Rust task that the toolchain list aliases `linux64-rust`, repacked from that task's
 * `--channel`. Reading the version from the source, not from this repository, moves it with
 * every Firefox bump. The version goes into `$GITHUB_ENV` and a rustup command line, so only a
 * plain MAJOR.MINOR.PATCH is accepted.
 *
 * Node built-ins only, and no YAML parser: the list is read line by line, by its two-level shape
 * (a task at column 0, its lines indented under it).
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ALIAS = "linux64-rust";
const VERSION = /^\d+\.\d+\.\d+$/;

/** The `--channel` of the one task in `list` aliased exactly `linux64-rust`. */
export function linuxRustVersion(list: string): string {
  const tasks = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of list.split("\n")) {
    const top = /^([A-Za-z0-9._-]+):\s*$/.exec(line);
    if (top?.[1]) {
      current = [];
      tasks.set(top[1], current);
    } else if (/^\S/.test(line)) {
      current = undefined;
    } else {
      current?.push(line);
    }
  }
  const matching = [...tasks].filter(([, lines]) => lines.some((l) => l.trim() === `- ${ALIAS}`));
  if (matching.length === 0) throw new Error(`no task is aliased ${ALIAS}`);
  if (matching.length > 1) {
    throw new Error(`${matching.length} tasks are aliased ${ALIAS}: ${matching.map(([n]) => n)}`);
  }
  const [name, lines] = matching[0] as [string, string[]];
  const channels = lines.flatMap((l) => {
    const m = /^\s*'--channel',\s*'([^']*)',?\s*$/.exec(l);
    return m ? [m[1] as string] : [];
  });
  if (channels.length !== 1) throw new Error(`${name} names ${channels.length} channels`);
  const channel = channels[0] as string;
  if (!VERSION.test(channel)) {
    throw new Error(`${name}'s channel '${channel}' is not a fixed Rust version`);
  }
  return channel;
}

function main() {
  const { values } = parseArgs({ options: { toolchains: { type: "string" } } });
  if (!values.toolchains) throw new Error("usage: rust-toolchain.ts --toolchains <rust.yml>");
  console.log(linuxRustVersion(readFileSync(values.toolchains, "utf8")));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (e) {
    console.error(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
