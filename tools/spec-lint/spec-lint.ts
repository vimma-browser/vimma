#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The shape docs/specs/README.md asks of specs and ADRs, checked in `npm run lint` and CI:
//
// - Every spec's `Status:` line starts with draft, accepted or implemented; every ADR's
//   `- Status:` line with Proposed, Accepted, Superseded, Deprecated or Rejected. A note may
//   follow the word.
// - A draft or accepted spec names its GitHub issue on an `Issue:` (or `Issues:`) line in its
//   header, so tools/spec-lint/spec-status.ts can compare the two.
// - In a draft or accepted spec, every decision states its reason. A decision is a numbered item
//   with a bold title, at the start of a line, in the Design section or a section whose heading
//   says "Decisions". Its text must contain a reason word (REASON below). Implemented specs are
//   frozen history and are not checked. Decisions written before this check are listed in
//   decisions-baseline.json; an entry that is no longer needed fails, so the list only shrinks.
// - In every spec, implemented ones included, no number is used twice in one list of decisions
//   or of behaviours, because specs, security pages and code comments cite them by number
//   ("decision 65") and parallel pull requests can each take the next free one. A behaviour is a
//   numbered item at the start of a line in the Behaviour section (or a sub-section headed
//   Behaviour), its sub-sections included. A new `## ` section, a heading that names
//   decisions, or a Behaviour heading starts a new list when its first item is numbered 1.
// - A security rule identifier (`- M62.` at the start of a line in docs/security/) is defined
//   once across every page, because README.md's index and every citation find a rule by it alone.
//
//   node tools/spec-lint/spec-lint.ts

import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASELINE = join(dirname(fileURLToPath(import.meta.url)), "decisions-baseline.json");

export const SPEC_STATUSES = Object.freeze(["draft", "accepted", "implemented"]);
export const ADR_STATUSES = Object.freeze([
  "Proposed",
  "Accepted",
  "Superseded",
  "Deprecated",
  "Rejected",
]);
/** Statuses whose decisions are checked and which need an issue: the spec is still live. */
const LIVE = new Set(["draft", "accepted"]);

/**
 * Words that introduce a reason. Plain words, not a grammar: a decision written to the README's
 * rule ("Vimma does X, because Y") always has one, and a bare statement never does.
 */
const REASON = /\b(?:because|so that|so|since|reasons?|in order to)\b(?=[\s:,.])/i;

/**
 * The header: everything before the first `## ` heading.
 */
function header(md: string) {
  const m = /^## /m.exec(md);
  return m ? md.slice(0, m.index) : md;
}

/**
 * The first word after a `Status:` label, and whether what follows it is a note (end of line,
 * a space, a parenthesis, a comma or a semicolon) rather than more of the word.
 * @param label  matches the label at the start of a line
 */
function statusOf(md: string, label: RegExp): { word: string; rest: string } | null {
  const line = header(md)
    .split("\n")
    .find((l) => label.test(l));
  if (line === undefined) return null;
  const value = line.replace(label, "").trim();
  const m = /^([^\s(,;·|]*)(.*)$/.exec(value);
  return { word: m?.[1] ?? "", rest: m?.[2] ?? "" };
}

const SPEC_LABEL = /^Status:\s*/;
const ADR_LABEL = /^- Status:\s*/;
const ISSUE_LABEL = /^Issues?:\s*/;

/**
 * @param md  a spec
 */
export function parseSpec(md: string): { status: string | null; issues: number[] } {
  const s = statusOf(md, SPEC_LABEL);
  // The `Issue:` paragraph: its line and the lines that continue it, up to a blank line.
  const lines = header(md).split("\n");
  const at = lines.findIndex((l) => ISSUE_LABEL.test(l));
  let end = at;
  while (at >= 0 && end < lines.length && (lines[end] ?? "").trim() !== "") end++;
  const line = at >= 0 ? lines.slice(at, end).join(" ") : undefined;
  const issues = line ? [...new Set([...line.matchAll(/#(\d+)/g)].map((m) => Number(m[1])))] : [];
  return { status: s ? s.word : null, issues };
}

/**
 * @param label  how the line is written, for the message
 */
function statusErrors(
  s: { word: string; rest: string } | null,
  allowed: readonly string[],
  label: string,
): string[] {
  if (!s) return [`status: no \`${label}\` line in the header`];
  const list = `${allowed.slice(0, -1).join(", ")} or ${allowed.at(-1)}`;
  if (!allowed.includes(s.word) || /^\s*\|/.test(s.rest))
    return [`status: "${s.word}${s.rest.slice(0, 20)}" must start with ${list}`];
  return [];
}

/**
 * The status and issue rules for one spec.
 */
export function specErrors(md: string): string[] {
  const s = statusOf(md, SPEC_LABEL);
  const errors = statusErrors(s, SPEC_STATUSES, "Status:");
  if (errors.length === 0 && s && LIVE.has(s.word) && parseSpec(md).issues.length === 0)
    errors.push(
      `issue: a ${s.word} spec names its GitHub issue on an \`Issue: #N\` line in its header`,
    );
  return errors;
}

/**
 * The status rule for one ADR.
 */
export function adrStatusErrors(md: string): string[] {
  return statusErrors(statusOf(md, ADR_LABEL), ADR_STATUSES, "- Status:");
}

export function hasReason(text: string) {
  return REASON.test(text.replace(/\s+/g, " ") + " ");
}

type Decision = { number: number; title: string; line: number; text: string; list: number };

/** Opens or closes a fenced code block, whose lines are examples, not the spec's own items. */
const FENCE = /^\s*(?:```|~~~)/;

/**
 * The decisions of a spec: numbered items with a bold title at the start of a line, in the
 * Design section (and its sub-sections) or a section whose heading names decisions.
 * @returns each decision with `list`: a new `## ` section or a heading that names decisions
 *   may start a new list of decisions (see `repeats`)
 */
export function findDecisions(md: string): Decision[] {
  const found: Decision[] = [];
  let inSection = false;
  let list = 0;
  let current: Decision | null = null;
  let blank = false;
  let fenced = false;
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (FENCE.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(#{2,6})\s+(.*)$/.exec(line);
    if (heading) {
      current = null;
      const [, hashes, text] = heading;
      if (hashes === "##" || /\bdecisions\b/i.test(text ?? "")) list++;
      if (hashes === "##") inSection = /^(?:[A-Z]\.\s*)?design\b|\bdecisions\b/i.test(text ?? "");
      else if (/\bdecisions\b/i.test(text ?? "")) inSection = true;
      continue;
    }
    if (!inSection) continue;
    const item = fenced ? null : /^(\d+)\.\s+\*\*(.*)$/.exec(line);
    // Prettier wraps a long bold title onto the next lines, so the title may close there: on the
    // first indented line that holds `**`, within a few lines.
    let title: string | undefined = item?.[2];
    for (let j = i + 1; title !== undefined && !title.includes("**"); j++) {
      const next = lines[j] ?? "";
      title = j - i <= 6 && /^\s+\S/.test(next) ? `${title} ${next.trim()}` : undefined;
    }
    if (item && title !== undefined) {
      title = title.slice(0, title.indexOf("**")).replace(/\s+/g, " ").trim();
      current = { number: Number(item[1]), title, line: i + 1, text: line, list };
      found.push(current);
      blank = false;
      continue;
    }
    if (!current) continue;
    if (line.trim() === "") {
      blank = true;
      continue;
    }
    // After a blank line, an unindented line that is not a list item ends the decision.
    if (blank && /^\S/.test(line)) {
      current = null;
      continue;
    }
    current.text += "\n" + line;
    blank = false;
  }
  return found;
}

/**
 * The behaviours of a spec: numbered items at the start of a line in a section headed Behaviour,
 * sub-sections included. Each such heading starts a new list.
 */
export function findBehaviours(md: string): { number: number; line: number; list: number }[] {
  const found: { number: number; line: number; list: number }[] = [];
  let level = 0; // the level of the heading that opened the current Behaviour section, or 0
  let list = 0;
  let fenced = false;
  const lines = md.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (FENCE.test(line)) fenced = !fenced;
    if (fenced) continue;
    const heading = /^(#{2,6})\s+(.*)$/.exec(line);
    if (heading) {
      const depth = heading[1]?.length ?? 2;
      if (/^behaviou?rs?\b/i.test(heading[2] ?? "")) {
        level = depth;
        list++;
      } else if (depth <= level) level = 0;
      continue;
    }
    const item = level ? /^(\d+)\.\s/.exec(line) : null;
    if (item) found.push({ number: Number(item[1]), line: i + 1, list });
  }
  return found;
}

/**
 * Items of one list that share a number. A section that may start a new list starts one only
 * when its first item is numbered 1, because some specs go on numbering across sections.
 * @param kind  what an item is called, for the message
 */
function repeats(
  file: string,
  kind: string,
  items: readonly { number: number; line: number; list: number }[],
): string[] {
  const first = new Map<string, number>();
  const errors: string[] = [];
  let section = -1;
  let list = 0;
  for (const { number, line, list: at } of items) {
    if (at !== section && number === 1) list = at;
    section = at;
    const key = `${list}:${number}`;
    const seen = first.get(key);
    if (seen === undefined) first.set(key, line);
    else
      errors.push(
        `${file}:${line}: ${kind} ${number} is numbered twice: lines ${seen} and ${line}. ` +
          `Renumber the later one and every reference to it`,
      );
  }
  return errors;
}

/**
 * The unique-number rule for one spec, whatever its status.
 * @param file  for the messages
 */
export function duplicateNumbers(file: string, md: string): string[] {
  return [
    ...repeats(file, "decision", findDecisions(md)),
    ...repeats(file, "behaviour", findBehaviours(md)),
  ];
}

/**
 * The unique-identifier rule for the security pages: a rule (`- M62. ...` at the start of a line)
 * is defined once across all of them.
 */
export function duplicateRuleIds(pages: readonly { file: string; md: string }[]): string[] {
  const first = new Map<string, string>();
  const errors: string[] = [];
  for (const { file, md } of pages)
    md.split("\n").forEach((line, i) => {
      const id = /^- ([A-Z]{1,3}\d+)\.\s/.exec(line)?.[1];
      if (!id) return;
      const here = `${file}:${i + 1}`;
      const at = first.get(id);
      if (at === undefined) first.set(id, here);
      else
        errors.push(
          `${here}: rule ${id} is defined twice: ${at} and ${here}. Give the later one the next ` +
            `free number and update every reference to it`,
        );
    });
  return errors;
}

/**
 * The reason rule for one spec.
 * @param file  for the messages
 * @param baseline  titles of this spec's decisions written before the rule
 * @returns `used`: the baseline titles still needed
 */
export function decisionErrors(
  file: string,
  md: string,
  baseline: readonly string[],
): { errors: string[]; used: string[] } {
  const { status } = parseSpec(md);
  const errors: string[] = [];
  const used: string[] = [];
  if (!status || !LIVE.has(status)) return { errors, used };
  for (const d of findDecisions(md)) {
    if (hasReason(d.text)) continue;
    if (baseline.includes(d.title)) {
      if (!used.includes(d.title)) used.push(d.title);
      continue;
    }
    errors.push(
      `${file}:${d.line}: decision ${d.number} "${d.title}" has no reason: say why ("because", ` +
        `"so that", "Reason:"), as docs/specs/README.md asks`,
    );
  }
  return { errors, used };
}

/**
 * Baseline entries no longer needed: the decision now has a reason, was renamed or removed, or
 * its spec is implemented.
 */
export function staleBaseline(
  baseline: Record<string, string[]>,
  used: Record<string, string[]>,
): string[] {
  const errors: string[] = [];
  for (const [file, titles] of Object.entries(baseline))
    for (const title of titles)
      if (!(used[file] ?? []).includes(title))
        errors.push(
          `${file}: baseline entry "${title}" is no longer needed: remove it from ` +
            `tools/spec-lint/decisions-baseline.json`,
        );
  return errors;
}

/** @returns the Markdown files in it, sorted */
const markdown = (dir: string): string[] =>
  readdirSync(join(ROOT, dir))
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort();

function main() {
  const baseline: Record<string, string[]> = JSON.parse(readFileSync(BASELINE, "utf8"));
  const used: Record<string, string[]> = {};
  const errors: string[] = [];
  for (const file of markdown("docs/specs")) {
    const md = readFileSync(join(ROOT, "docs/specs", file), "utf8");
    for (const e of specErrors(md)) errors.push(`docs/specs/${file}: ${e}`);
    errors.push(...duplicateNumbers(`docs/specs/${file}`, md));
    const r = decisionErrors(`docs/specs/${file}`, md, baseline[file] ?? []);
    errors.push(...r.errors);
    if (r.used.length) used[file] = r.used;
  }
  for (const e of staleBaseline(baseline, used)) errors.push(`docs/specs/${e}`);
  const security = markdown("docs/security").map((file) => ({
    file: `docs/security/${file}`,
    md: readFileSync(join(ROOT, "docs/security", file), "utf8"),
  }));
  errors.push(...duplicateRuleIds(security));
  for (const file of markdown("docs/adr")) {
    const md = readFileSync(join(ROOT, "docs/adr", file), "utf8");
    for (const e of adrStatusErrors(md)) errors.push(`docs/adr/${file}: ${e}`);
  }
  if (errors.length) {
    for (const e of errors) console.error(e);
    console.error(`\nSpec lint: ${errors.length} problem(s). The rules: docs/specs/README.md.`);
    process.exit(1);
  }
  console.log(
    "Spec lint: statuses, issues, decision reasons, and decision, behaviour and rule numbers are " +
      "in order.",
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
