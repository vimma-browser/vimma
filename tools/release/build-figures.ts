#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Time, memory and disk of a full build on a hosted runner (docs/specs/release-pgo-lto.md,
 * decision 11 and "CI time and limits"), for the trial workflow.
 *
 *   node tools/release/build-figures.ts sample --out <samples.jsonl> [--disk <dir>] \
 *     [--interval 5] [--count 0]
 *       appends one JSON line every --interval seconds (until killed, or --count lines): the
 *       memory and swap in use (MB), the disk in use where --disk lies (GB), and the three
 *       processes with the most resident memory (MB)
 *   node tools/release/build-figures.ts summary --samples <samples.jsonl> --phases <phases> \
 *     [--json <figures.json>]
 *       prints a Markdown summary: per phase, its minutes and the peaks of memory, swap and disk;
 *       the processes that held the most memory; and the linker's span over 1 GB, its own peak
 *       and the runner's at the time. <phases> holds lines "<phase> start|end <epoch seconds>";
 *       a phase without an end (a failed step) ends at the last sample.
 *
 * Reads /proc and statfs only (--proc for tests); makes no network call. Node built-ins only.
 */

import { appendFileSync, readFileSync, readdirSync, statfsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export type Sample = {
  t: number;
  mem: number;
  swap: number;
  disk: number;
  procs: { name: string; rss: number }[];
};
export type Phase = { name: string; start: number; end: number; unfinished?: boolean };

const LINKERS = new Set(["ld", "ld.lld", "lld"]);
const MB = 1024;
const tenths = (n: number) => Math.round(n * 10) / 10;

function kB(text: string, key: string): number {
  const m = new RegExp(`^${key}:\\s+(\\d+) kB$`, "m").exec(text);
  return m?.[1] ? Number(m[1]) : 0;
}

export function sample({
  proc = "/proc",
  disk = ".",
  now = () => Date.now() / 1000,
}: { proc?: string; disk?: string; now?: () => number } = {}): Sample {
  const meminfo = readFileSync(join(proc, "meminfo"), "utf8");
  const procs: { name: string; rss: number }[] = [];
  for (const pid of readdirSync(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    let status: string;
    try {
      status = readFileSync(join(proc, pid, "status"), "utf8");
    } catch {
      continue; // gone since the listing
    }
    const name = /^Name:\s+(.*)$/m.exec(status)?.[1];
    const rss = kB(status, "VmRSS");
    if (name && rss) procs.push({ name, rss: Math.round(rss / MB) });
  }
  procs.sort((a, b) => b.rss - a.rss);
  const fs = statfsSync(disk);
  return {
    t: Math.round(now()),
    mem: Math.round((kB(meminfo, "MemTotal") - kB(meminfo, "MemAvailable")) / MB),
    swap: Math.round((kB(meminfo, "SwapTotal") - kB(meminfo, "SwapFree")) / MB),
    disk: tenths(((fs.blocks - fs.bfree) * fs.bsize) / 1024 ** 3),
    procs: procs.slice(0, 3),
  };
}

export function readPhases(text: string, last: number): Phase[] {
  const phases: Phase[] = [];
  for (const line of text.split("\n")) {
    const m = /^(\S+) (start|end) (\d+)$/.exec(line.trim());
    if (!m?.[1]) continue;
    const t = Number(m[3]);
    if (m[2] === "start") phases.push({ name: m[1], start: t, end: last, unfinished: true });
    else {
      const open = [...phases].reverse().find((p) => p.name === m[1] && p.unfinished);
      if (open) {
        open.end = t;
        delete open.unfinished;
      }
    }
  }
  return phases;
}

export function summarise(samples: Sample[], phases: Phase[]) {
  const peak = (list: Sample[], key: "mem" | "swap" | "disk") =>
    list.reduce((m, s) => Math.max(m, s[key]), 0);
  const gb = (mb: number) => tenths(mb / MB);
  const within = (start: number, end: number) => samples.filter((s) => s.t >= start && s.t <= end);
  const largest = new Map<string, number>();
  for (const s of samples) {
    for (const p of s.procs) largest.set(p.name, Math.max(largest.get(p.name) ?? 0, p.rss));
  }
  const linking = samples.filter((s) => s.procs.some((p) => LINKERS.has(p.name) && p.rss >= MB));
  let link = null;
  if (linking.length) {
    const first = linking[0]?.t ?? 0;
    const lastT = linking.at(-1)?.t ?? 0;
    const window = within(first, lastT);
    const rss = Math.max(
      ...linking.flatMap((s) => s.procs.filter((p) => LINKERS.has(p.name)).map((p) => p.rss)),
    );
    link = {
      minutes: tenths((lastT - first) / 60),
      rssGB: gb(rss),
      memGB: gb(peak(window, "mem")),
      swapGB: gb(peak(window, "swap")),
    };
  }
  return {
    phases: phases.map((p) => {
      const list = within(p.start, p.end);
      return {
        name: p.name,
        minutes: tenths((p.end - p.start) / 60),
        memGB: gb(peak(list, "mem")),
        swapGB: gb(peak(list, "swap")),
        diskGB: peak(list, "disk"),
        unfinished: Boolean(p.unfinished),
      };
    }),
    largest: [...largest]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, rss]) => ({ name, rssGB: gb(rss) })),
    link,
  };
}

function markdown(r: ReturnType<typeof summarise>): string {
  const lines = [
    "| Phase | Minutes | Peak memory (GB) | Peak swap (GB) | Peak disk used (GB) |",
    "| --- | --- | --- | --- | --- |",
    ...r.phases.map(
      (p) =>
        `| ${p.name}${p.unfinished ? " (did not finish)" : ""} | ${p.minutes} | ${p.memGB} | ${p.swapGB} | ${p.diskGB} |`,
    ),
    "",
    `Largest processes (peak resident memory): ${r.largest.map((p) => `${p.name} ${p.rssGB} GB`).join(", ")}`,
    "",
    r.link
      ? `Linker over 1 GB: ${r.link.minutes} min, itself at most ${r.link.rssGB} GB; the runner at most ${r.link.memGB} GB of memory and ${r.link.swapGB} GB of swap meanwhile`
      : "Linker over 1 GB: never",
  ];
  return lines.join("\n") + "\n";
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: "string" },
      disk: { type: "string", default: "." },
      proc: { type: "string", default: "/proc" },
      interval: { type: "string", default: "5" },
      count: { type: "string", default: "0" },
      samples: { type: "string" },
      phases: { type: "string" },
      json: { type: "string" },
    },
  });
  if (positionals[0] === "sample" && values.out) {
    const count = Number(values.count);
    const interval = Number(values.interval) * 1000;
    for (let n = 0; count === 0 || n < count; n++) {
      if (n) await new Promise((r) => setTimeout(r, interval));
      const s = sample({ proc: values.proc, disk: values.disk });
      appendFileSync(values.out, JSON.stringify(s) + "\n");
    }
    return;
  }
  if (positionals[0] === "summary" && values.samples && values.phases) {
    const samples = readFileSync(values.samples, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Sample);
    const last = samples.at(-1)?.t ?? 0;
    const r = summarise(samples, readPhases(readFileSync(values.phases, "utf8"), last));
    if (values.json) writeFileSync(values.json, JSON.stringify(r, null, 2) + "\n");
    process.stdout.write(markdown(r));
    return;
  }
  throw new Error(
    "usage: build-figures.ts sample --out <file> [--disk <dir>] | summary --samples <file> --phases <file> [--json <file>]",
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e: unknown) => {
    console.log(`::error::${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
