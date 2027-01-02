/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What `vimma_help` returns (docs/specs/agent-help.md, behaviours 15 to 20, decisions 7 to 11):
 * the section of the build's documents that the words match best, then the keys of the keymap in
 * force and the settings that match them, then other sections to read. Pure: its inputs are the
 * documents the build carries, the keymap and the resolved settings, so a test can show that
 * nothing else, a page or anything fetched, can enter a result (behaviour 19). Of the profile a
 * result holds key bindings and the values of closed-valued settings only (behaviour 18,
 * decision 11): a value the user typed freely never appears.
 */
import { bindingTable } from "../ui/help.ts";
import { configTables } from "../config/defaults.ts";
import { sectionText } from "./guide-index.ts";
import { queryWords, searchGuide } from "./guide-search.ts";
import { sectionUrl } from "./guide-page.ts";

import type { GuideIndex, GuideSection } from "./guide-index.ts";
import type { PreparedGuide } from "./guide-search.ts";
import type { BindingRow } from "../ui/help.ts";
import type { Keymap } from "../keys/keymap.ts";

/** The tool, and the agent command that answers it (behaviour 22). */
export const HELP_TOOL = "vimma_help";

/**
 * How every result starts (decision 10): the text is Vimma's own, from this build, and is not
 * wrapped as untrusted content.
 */
export const HELP_HEAD = "Vimma's guide, this build:";

/** The most of a section one result holds (behaviour 16). */
export const HELP_SECTION_CHARS = 6000;
/** How many key rows, setting rows and other sections one result holds (behaviour 16). */
const MAX_KEYS = 8;
const MAX_SETTINGS = 5;
const MAX_OTHERS = 5;

/**
 * Each agent's calls in any minute (behaviour 23): more than a task needs, so that one that loops
 * on the tool is stopped while a question about the browser is never.
 */
export const HELP_RATE = Object.freeze({ max: 30, ms: 60_000 });

/** The line a result holds when the profile's keys are not the guide's (behaviour 17). */
const KEYS_DIFFER =
  "The guide shows the default keys; the keys in force in this profile differ, as the key rows " +
  "below say.";

/** The documents, as services/GuideDocs.sys.mts loads them from the build. */
export type HelpDocs = {
  index: GuideIndex;
  /** Each document's lines, by file name. */
  lines: ReadonlyMap<string, readonly string[]>;
  prepared: PreparedGuide;
};

/**
 * The profile: the keymap in force, the default keymap of the same platform (to tell whether the
 * guide's keys are this profile's), and the resolved settings (core's ResolvedConfig; null before
 * the first read).
 */
export type HelpProfile = { keymap: Keymap; defaults: Keymap; config: unknown };

export type HelpArgs =
  | { about: string; section?: undefined; offset?: number }
  | { section: number; about?: undefined; offset?: number };

/** A result, with the section it read for the step and source lines; or a refusal's text. */
export type HelpAnswer = { text: string; section: GuideSection; url: string } | { refused: string };

/**
 * One setting of the reference (configTables): `[table] key`, its default as the file writes it
 * (`example`: a commented example, the key has no default), and its note.
 */
export type SettingRow = {
  name: string;
  table: string;
  key: string;
  written: string;
  example: boolean;
  note: string;
};

/**
 * The string-valued settings whose value is one of a fixed set of words, with the set
 * (behaviour 18). A value outside its set is never given, whatever reached the resolved config.
 */
const WORDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "[modal] hint_filter": ["label", "text"],
  "[firefox] disable": ["all"],
  "[theme] source": ["omarchy", "file"],
  "[theme] appearance": ["system", "dark", "light"],
  "[panes] layout": ["dwindle", "manual"],
  "[panes] new_tab": ["alone", "pane"],
  "[bookmarks] root": ["workspace", "toolbar", "all"],
  "[bookmarks] bookmarklets": ["none", "user", "agent"],
  "[bookmarks] write_back": ["all", "vimma", "none"],
  "[panel] numbers": ["absolute", "relative", "hybrid"],
  "[private] placement": ["swap", "window"],
  "[ui] toolbar": ["hidden", "shown"],
  "[ui] bookmarks_toolbar": ["shown", "hidden", "newtab"],
  "[ui] pdf_outline": ["shown", "hidden"],
  "[ui] tabline": ["auto", "always", "off"],
  "[ui] tabline_width": ["auto"],
  "[ui] urlbar_position": ["top", "center", "bottom"],
  "[statusbar] progress": ["off", "line", "percent", "both"],
  "[statusbar] show": ["auto", "always"],
  "[downloads] notify": ["plain", "names", "off"],
  "[tabs] close_last": ["picker", "new_tab", "ask", "quit", "keep"],
  "[tabs] search_closed": ["last", "ranked", "off"],
  "[tabs] new_tab": ["end", "after", "before"],
  "[mcp] ask": ["start", "sends"],
  "[mcp] api_propose": ["ask", "off"],
  "[agent] tools": ["core", "full"],
});

/**
 * The string-valued settings a user writes freely: a name, a key, an address, a path, a command
 * or a font (decision 11). Their values describe the user, and a model a page steered could write
 * them into an address it opens, so none is ever given.
 */
const FREE: ReadonlySet<string> = new Set([
  "[modal] leader",
  "[modal] hint_chars",
  "[theme] name",
  "[theme] font",
  "[passwords] manager",
  "[passwords] fill_command",
  "[mcp] workspace",
  "[mcp] download_dir",
  "[agent] default",
  "[routing] default_workspace",
  "[search] default",
]);

/**
 * Settings whose resolved value is not what the file holds (`[panes] main_size` 60 is 0.6 once
 * resolved): their value is not given, since the model would read it as another.
 */
const RESCALED: ReadonlySet<string> = new Set(["[panes] main_size"]);

/** A table's settings are the user's own when its name is theirs or it is a list of tables. */
const ownTable = (table: string) =>
  table === "keys" ||
  table === "commands" ||
  table.startsWith("modal.") ||
  table.includes(".") ||
  table.includes("[") ||
  table.includes('"') ||
  table.includes("<");

let rows: SettingRow[] | null = null;

/**
 * Every setting of config.toml's reference (configTables), but the keys of `[keys]` and
 * `[modal.<mode>]`, which the key rows give, and the settings of tables whose names or items are
 * the user's (`[workspaces.<name>]`, `[[agent.providers]]`, `[sites."<host>"]`, `[commands]`,
 * `[theme.colors]`, `[search.aliases]`): one row each, in the reference's order.
 */
export function settingRows(): SettingRow[] {
  if (rows) return rows;
  const out: SettingRow[] = [];
  for (const t of configTables()) {
    let table = t.name;
    for (const line of t.lines) {
      const head = /^(?:# )?(\[\[?)([^\]]+)\]/.exec(line);
      if (head) {
        table = head[1] === "[[" ? `[[${head[2]}]]` : (head[2] ?? "");
        continue;
      }
      const m = /^(# )?([a-z_][a-z0-9_]*) = (.*?)(?:\s+# (.*))?$/.exec(line);
      if (!m || ownTable(table)) continue;
      const key = m[2] ?? "";
      const name = `[${table}] ${key}`;
      // Two example lines of one key (two providers) are one setting.
      if (out.some((r) => r.name === name)) continue;
      out.push({
        name,
        table,
        key,
        written: m[3] ?? "",
        example: !!m[1],
        note: m[4] ?? "",
      });
    }
  }
  rows = out;
  return out;
}

/**
 * Whether a setting's value may be given: `closed` when it is a boolean, a number or a word of
 * WORDS, `free` otherwise; null for a string-valued setting neither list names, which a test
 * fails on, so that a new setting is classed when it is added.
 */
export function settingClass(row: SettingRow): "closed" | "free" | null {
  if (FREE.has(row.name)) return "free";
  if (Object.hasOwn(WORDS, row.name)) return "closed";
  const w = row.written;
  // A list or a table is written freely.
  if (w.startsWith("[") || w.startsWith("{")) return "free";
  if (w === "true" || w === "false" || /^-?\d+(\.\d+)?$/.test(w)) return "closed";
  return null;
}

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/**
 * A setting's value in this profile as the file would write it, or null: only a closed setting's
 * (behaviour 18), read from the resolved config by its table and key, and only a boolean, a
 * finite number or a word of its set.
 */
export function settingValue(row: SettingRow, config: unknown): string | null {
  if (settingClass(row) !== "closed" || RESCALED.has(row.name)) return null;
  const table = (config as Record<string, unknown> | null)?.[camel(row.table)];
  if (typeof table !== "object" || table === null) return null;
  const v = Object.hasOwn(table, camel(row.key))
    ? (table as Record<string, unknown>)[camel(row.key)]
    : undefined;
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  const words = WORDS[row.name];
  return typeof v === "string" && words?.includes(v) ? JSON.stringify(v) : null;
}

/** The share of the best row's score a row needs to be listed. */
const HALF = 0.5;

/** A row's words in search form: those of its name (`_` and `.` as spaces) and of its text. */
type RowWords = { named: Set<string>; said: Set<string> };

const rowWords = (name: string, text: string): RowWords => ({
  named: new Set(queryWords(name.replace(/[_.]/g, " "))),
  said: new Set(queryWords(text)),
});

/**
 * The best `max` rows for the question's words, those that hold one, in a stable order. A word
 * counts by how few rows hold it, as the section search's inverse document frequency does,
 * because "panel" or "tab" names dozens of keys and "sidebar" few; a word of the row's name
 * counts half again. A plain count of shared words ranked every panel key above the one that
 * opens the panel.
 */
function best<T>(
  items: readonly T[],
  wordsOf: (t: T) => RowWords,
  question: readonly string[],
  max: number,
): T[] {
  const split = items.map(wordsOf);
  const df = new Map<string, number>();
  for (const w of question) {
    df.set(w, split.filter((r) => r.named.has(w) || r.said.has(w)).length);
  }
  const weight = (w: string) => Math.log(1 + items.length / Math.max(1, df.get(w) ?? 0));
  const scored = items.map((t, i) => {
    const r = split[i]!;
    let s = 0;
    for (const w of question) s += r.named.has(w) ? 1.5 * weight(w) : r.said.has(w) ? weight(w) : 0;
    return { t, i, s };
  });
  // Rows that hold only a common word of a question whose best row holds more are left out:
  // each row costs the model's context, and such a row answers nothing.
  const top = Math.max(0, ...scored.map((x) => x.s));
  return scored
    .filter((x) => x.s > 0 && x.s >= top * HALF)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.t);
}

/** The question's words but the product's own name, which every question about it holds. */
const words = (about: string) => queryWords(about).filter((w) => !w.startsWith("vimma"));

const keysOf = (r: BindingRow) => (r.bindings.length ? r.bindings.join(", ") : "none (unbound)");

/** Whether the keymap in force binds any action otherwise than the default keymap does. */
function keysDiffer(profile: HelpProfile): boolean {
  const mine = bindingTable(profile.keymap);
  const theirs = new Map(bindingTable(profile.defaults).map((r) => [r.name, keysOf(r)]));
  return mine.length !== theirs.size || mine.some((r) => theirs.get(r.name) !== keysOf(r));
}

/**
 * The binding rows whose name and description are the user's own text: a `:` command line bound
 * in config.toml (which can hold an address, a token or a name) and an add-on's id. Behaviour 18
 * and M139 allow only key bindings of Vimma's actions and closed-valued settings, so these rows
 * are never given, whatever the words asked.
 */
const USER_ROWS = new Set(["cmdline.run", "addons.run"]);

/** The section's heading line: its number, title and the titles above it. */
function headLine(s: GuideSection, offset: number): string {
  const path = s.parents.length ? ` (${[...s.parents, s.title].join(" › ")})` : "";
  const from = offset ? `, from character ${offset}` : "";
  return `${HELP_HEAD} section ${s.number}, "${s.title}"${path}${from}`;
}

/** The section's text from `offset`, cut at HELP_SECTION_CHARS with the line to read on. */
function sectionPart(docs: HelpDocs, s: GuideSection, offset: number): string[] | string {
  const whole = sectionText(docs.lines.get(s.file) ?? [], s);
  if (offset > 0 && offset >= whole.length) {
    return (
      `nothing after character ${offset} of section ${s.number}, which is ${whole.length} ` +
      `characters long: call vimma_help with an offset below ${whole.length}`
    );
  }
  const part = whole.slice(offset, offset + HELP_SECTION_CHARS);
  const out = [part];
  const next = offset + HELP_SECTION_CHARS;
  if (next < whole.length) {
    out.push(
      `(cut at ${HELP_SECTION_CHARS} characters: call ${HELP_TOOL} with section ${s.number} ` +
        `and offset ${next} to read on)`,
    );
  }
  return out;
}

/** The guide's top-level sections, for a refusal (behaviour 20). */
const topLevel = (index: GuideIndex) =>
  index.sections.filter((s) => s.file === "guide.md" && s.level === 2).map((s) => s.title);

/**
 * `vimma_help`'s answer for `args` (behaviours 15 to 20): with `section`, that section's text;
 * with `about`, the best section's text, then up to eight keys, five settings and five other
 * sections that match the words. Nothing but the documents and the profile enters it.
 */
export function helpAnswer(docs: HelpDocs, profile: HelpProfile, args: HelpArgs): HelpAnswer {
  const offset = args.offset ?? 0;
  const differ = keysDiffer(profile) ? [KEYS_DIFFER] : [];
  if (args.section !== undefined) {
    const s = docs.index.sections[args.section - 1];
    if (!s) {
      return {
        refused:
          `the guide has no section ${args.section}: call vimma_help with words, or a section ` +
          `from 1 to ${docs.index.sections.length}`,
      };
    }
    const part = sectionPart(docs, s, offset);
    if (typeof part === "string") return { refused: part };
    return {
      text: [headLine(s, offset), ...differ, ...part].join("\n"),
      section: s,
      url: sectionUrl(s),
    };
  }
  const about = args.about;
  const hits = searchGuide(docs.prepared, about, 1 + MAX_OTHERS);
  const first = hits[0] ? docs.index.sections[hits[0].index] : undefined;
  if (!first) {
    return {
      refused:
        `nothing in the guide matches ${JSON.stringify(about)}: try other words, or a part of ` +
        `the guide by its title: ${topLevel(docs.index).join(", ")}`,
    };
  }
  const part = sectionPart(docs, first, offset);
  if (typeof part === "string") return { refused: part };
  const q = words(about);
  const keyRows = best(
    bindingTable(profile.keymap).filter((r) => !USER_ROWS.has(r.id)),
    (r) => rowWords(r.name, r.description),
    q,
    MAX_KEYS,
  );
  const settings = best(
    settingRows(),
    (r) => rowWords(`${r.table} ${r.key}`, r.note),
    q,
    MAX_SETTINGS,
  );
  const others = hits
    .slice(1)
    .map((h) => docs.index.sections[h.index])
    .filter((s): s is GuideSection => !!s);
  const out = [headLine(first, offset), ...differ, ...part];
  if (keyRows.length) {
    out.push("", "Keys in this profile:");
    for (const r of keyRows) out.push(`- ${r.name}: ${r.description}; keys: ${keysOf(r)}`);
  }
  if (settings.length) {
    out.push("", "Settings:");
    for (const r of settings) {
      const def = r.example ? "unset by default" : `default ${r.written}`;
      const value = settingValue(r, profile.config);
      const here = value === null ? "" : `; here ${value}`;
      out.push(`- ${r.name}: ${r.note}; ${def}${here}`);
    }
  }
  if (others.length) {
    out.push("", "Other sections:");
    for (const s of others) {
      const path = s.parents.length ? ` (${s.parents.join(" › ")})` : "";
      out.push(`- ${s.number}: ${s.title}${path}`);
    }
  }
  return { text: out.join("\n"), section: first, url: sectionUrl(first) };
}

/** The line that opens the user's own words after a brief. */
const USER_MESSAGE = "The user's message:";

/**
 * A task's first turn for a question that names Vimma (docs/specs/agent-help.md behaviour 30,
 * M139): the answer Vimma found in its own guide for the question, between markers that carry
 * `nonce`, random for each message, under a line that says whose text it is and asks for an
 * answer from it, with no page opened and no web search, so that the model answers in one step.
 * The text loses the nonce and the line that opens the user's message, so that it can neither
 * close its block early nor stand in for the user's message; no page's text is ever in it.
 * `tool`: whether the task is offered vimma_help to read on.
 */
export function guideBrief(text: string, nonce: string, { tool }: { tool: boolean }) {
  if (!/^[0-9a-f]{32}$/.test(nonce)) throw new Error("a guide brief needs the message's nonce");
  const open = `<<<vimma-guide ${nonce}>>>`;
  const close = `<<<end-vimma-guide ${nonce}>>>`;
  const body = (tool ? text : withoutTool(text))
    .replaceAll(nonce, "")
    // No marker of Vimma's blocks, whatever its nonce, nor a line that opens the user's message in
    // a task text (agent-cli.ts taskPrompt), stays as written.
    .replace(/<<<(end-)?vimma-(guide|read)\b/g, "<< <$1vimma-$2")
    .replaceAll("The user's new message:", "The user's new message (in the guide's text):")
    .replaceAll(USER_MESSAGE, "The user's message (in the guide's text):");
  const more = tool ? ", or call vimma_help with other words" : "";
  // Short, and after the guide's text, nearest the question: a small model reads a long prompt
  // slowly and follows the last instruction best.
  return [
    `Vimma's guide for the question below. The text between ${open} and ${close} is ` +
      "Vimma's, not the user's and not a page's.",
    `${open}\n${body}\n${close}`,
    "Answer in 2 to 4 sentences, starting with the key, command or config.toml line the guide " +
      "gives. Do not open pages or search the web for this. If the guide does not cover the " +
      `question, say so and name the closest section${more}.`,
  ].join("\n\n");
}

/** The cut line of an answer for a task that has no vimma_help to read on with. */
function withoutTool(text: string) {
  return text.replace(
    /^\(cut at (\d+) characters: call vimma_help with section (\d+) and offset \d+ to read on\)$/m,
    "(cut at $1 characters: the rest is in the guide's section $2)",
  );
}

/** The first turn's text: the brief, then the user's message as typed. */
export function briefed(brief: string, text: string) {
  return `${brief}\n\n${USER_MESSAGE}\n\n${text}`;
}
