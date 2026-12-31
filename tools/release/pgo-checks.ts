#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Checks on an unpacked optimised package (docs/specs/release-pgo-lto.md, behaviours 1 and 2).
 *
 *   node tools/release/pgo-checks.ts jar-order --log <en-US.log> --dir <unpacked>/vimma
 *       omni.ja and browser/omni.ja each start with the members the jar log names for them, in
 *       the order the start read them (what `./mach package` does with a jar log, R3)
 *   node tools/release/pgo-checks.ts buildconfig --dir <unpacked>/vimma --expect use|off
 *       about:buildconfig's configure options list --enable-profile-use=cross and
 *       --enable-lto=cross (use), or neither (off)
 *
 * Prints what it checked, or an ::error:: line per problem and exits 1. Reads the archives with
 * its own small zip reader, which understands both the plain layout and the one mozpack writes for
 * Gecko (central directory first). Node built-ins only.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { inflateRawSync } from "node:zlib";

const ARCHIVES = ["omni.ja", "browser/omni.ja"];
const OPTIONS = ["--enable-profile-use=cross", "--enable-lto=cross"];
const BUILDCONFIG = "chrome/toolkit/content/global/buildconfig.html";

/** The jar log as mozpack's JarLog reads it: per archive, each member's first read, in order. */
export function readJarLog(text: string): Map<string, string[]> {
  const log = new Map<string, string[]>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(\S+)\s+(.+)$/.exec(line);
    if (!m?.[1] || !m[2]) throw new Error(`not a jar log line: '${line}'`);
    const members = log.get(m[1]) ?? [];
    if (!members.includes(m[2])) members.push(m[2]);
    log.set(m[1], members);
  }
  return log;
}

type Entry = { name: string; method: number; size: number; local: number };

function entries(buf: Buffer): Entry[] {
  // The end of the central directory: the last 22 bytes, or before a comment of up to 64 KiB.
  let end = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip archive: no end of central directory");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const list: Entry[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) {
      throw new Error(`not a zip archive: central directory entry ${n} is damaged`);
    }
    const nameLength = buf.readUInt16LE(at + 28);
    list.push({
      name: buf.toString("utf8", at + 46, at + 46 + nameLength),
      method: buf.readUInt16LE(at + 10),
      size: buf.readUInt32LE(at + 20),
      local: buf.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return list;
}

/** The archive's member names in the order their data is stored. */
export function zipMembers(buf: Buffer): string[] {
  return entries(buf)
    .sort((a, b) => a.local - b.local)
    .map((e) => e.name);
}

/** One member's content (stored or deflated). */
export function readMember(buf: Buffer, name: string): Buffer {
  const e = entries(buf).find((x) => x.name === name);
  if (!e) throw new Error(`the archive has no ${name}`);
  if (buf.readUInt32LE(e.local) !== 0x04034b50) throw new Error(`${name}: no local header`);
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const data = buf.subarray(start, start + e.size);
  if (e.method === 0) return data;
  if (e.method === 8) return inflateRawSync(data);
  throw new Error(`${name}: compression method ${e.method}`);
}

/**
 * Null when `members` starts with the logged members that the archive holds, in log order (the
 * packager skips names it does not hold); otherwise what differs.
 */
export function orderProblem(members: string[], logged: string[]): string | null {
  const held = new Set(members);
  const want = logged.filter((m) => held.has(m));
  if (want.length === 0) return "the jar log names none of the archive's members";
  for (let i = 0; i < want.length; i++) {
    if (members[i] !== want[i]) {
      return `member ${i + 1} is '${members[i]}', but read ${i + 1} in the jar log is '${want[i]}'`;
    }
  }
  return null;
}

/** Null when about:buildconfig's configure options match `expect`; otherwise the problem. */
export function buildconfigProblem(html: string, expect: "use" | "off"): string | null {
  const m = /<h2>Configure options<\/h2>\s*<p>([^<]*)<\/p>/.exec(html);
  if (!m) return "about:buildconfig has no Configure options";
  const listed = (m[1] ?? "").split(/\s+/);
  for (const option of OPTIONS) {
    const has = listed.includes(option);
    if (expect === "use" && !has) return `about:buildconfig does not list ${option}`;
    if (expect === "off" && has) return `about:buildconfig lists ${option} in a build without it`;
  }
  return null;
}

function main(): number {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      log: { type: "string" },
      dir: { type: "string" },
      expect: { type: "string" },
    },
  });
  const [command] = positionals;
  const dir = values.dir;
  if (!dir) throw new Error("--dir <unpacked>/vimma is required");
  const problems: string[] = [];
  if (command === "jar-order" && values.log) {
    const log = readJarLog(readFileSync(values.log, "utf8"));
    for (const archive of ARCHIVES) {
      const members = zipMembers(readFileSync(join(dir, archive)));
      const logged = log.get(archive);
      const problem = logged
        ? orderProblem(members, logged)
        : `the jar log has no entry for ${archive}`;
      if (problem) {
        problems.push(`${archive}: ${problem}`);
      } else {
        const n = (logged ?? []).filter((m) => members.includes(m)).length;
        console.log(
          `${archive}: the first ${n} of ${members.length} members are the jar log's reads, in order`,
        );
      }
    }
  } else if (command === "buildconfig" && (values.expect === "use" || values.expect === "off")) {
    const html = readMember(readFileSync(join(dir, "omni.ja")), BUILDCONFIG).toString("utf8");
    const problem = buildconfigProblem(html, values.expect);
    if (problem) problems.push(problem);
    else console.log(`about:buildconfig: as expected for VIMMA_PGO ${values.expect}`);
  } else {
    throw new Error(
      "usage: pgo-checks.ts jar-order --log <en-US.log> --dir <dir> | buildconfig --dir <dir> --expect use|off",
    );
  }
  for (const p of problems) console.log(`::error::${p}`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exit(main());
  } catch (e) {
    console.log(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
}
