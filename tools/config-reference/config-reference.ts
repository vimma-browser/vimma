/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/config.md, the config.toml reference (issue #1443): the :config template's own annotated
// lines (vimma-core's configTables), one Markdown table per TOML table, grouped by topic. The
// guide links to it instead of carrying every setting, so it stays readable, and vimma.dev can
// render it as a page of its own. npm run gen-docs writes it; prettier then aligns the tables.
import { configTables } from "../../packages/vimma-core/src/index.ts";

/** A topic's heading, its tables in configTables' names, and the guide sections that say more. */
const GROUPS: { heading: string; tables: string[]; more: [string, string][] }[] = [
  {
    heading: "Keys and modes",
    tables: ["keys", "modal", "unbind", "commands", "firefox", "addons.keys", "sites"],
    more: [
      ["Every key is yours", "guide.md#every-key-is-yours"],
      ["Named commands", "guide.md#named-commands"],
      ["Default bindings", "bindings.md"],
      ["Normal and insert mode", "guide.md#normal-and-insert-mode"],
      ["Link hints", "guide.md#link-hints"],
      ["PDF viewer", "guide.md#pdf-viewer"],
      ["Firefox's own shortcuts", "guide.md#firefoxs-own-shortcuts"],
      ["Keys a site keeps", "guide.md#keys-a-site-keeps"],
    ],
  },
  {
    heading: "Panes, look and browsing",
    tables: [
      "panes",
      "theme",
      "theme.colors",
      "ui",
      "statusbar",
      "downloads",
      "files",
      "panel",
      "scroll",
      "private",
      "bookmarks",
      "search",
      "tabs",
      "tab_rules",
      "passwords",
      "updates",
    ],
    more: [
      ["Several splits", "guide.md#several-splits"],
      ["Picking a tab during a split", "guide.md#picking-a-tab-during-a-split"],
      ["Layouts", "guide.md#layouts"],
      ["Colours and themes", "guide.md#colours-and-themes"],
      ["Hiding the toolbar", "guide.md#hiding-the-toolbar"],
      ["Firefox's Bookmarks Toolbar", "guide.md#firefoxs-bookmarks-toolbar"],
      ["Tab line", "guide.md#tab-line"],
      ["Tab colours", "guide.md#tab-colours"],
      ["Downloads", "guide.md#downloads"],
      ["Local text files", "guide.md#local-text-files"],
      ["Side panel", "guide.md#side-panel"],
      ["Private workspace", "guide.md#private-workspace"],
      ["Bookmarks", "guide.md#bookmarks"],
      ["Bookmarks in a file", "guide.md#bookmarks-in-a-file"],
      ["Search engines", "guide.md#search-engines"],
      ["Sleeping tabs", "guide.md#sleeping-tabs"],
      ["Saved passwords", "guide.md#saved-passwords"],
      ["Updates", "guide.md#updates"],
    ],
  },
  {
    heading: "Workspaces and routing",
    tables: ["workspaces", "routes", "routing"],
    more: [
      ["Workspaces", "guide.md#workspaces"],
      ["Routing", "guide.md#routing-which-workspace-a-link-opens-in"],
    ],
  },
  {
    heading: "AI agents",
    tables: ["mcp", "agent"],
    more: [
      ["Agent workspace", "guide.md#agent-workspace"],
      ["Downloads from the agent workspace", "guide.md#downloads-from-the-agent-workspace"],
      ["Vimma's own agent", "guide.md#vimmas-own-agent"],
      ["Choosing a model for the agent chat", "guide.md#choosing-a-model-for-the-agent-chat"],
      ["Using an agent CLI in the chat window", "guide.md#using-an-agent-cli-in-the-chat-window"],
      ["Recording a site's API", "guide.md#recording-a-sites-api"],
    ],
  },
];

const INTRO = [
  "# config.toml reference",
  "",
  "Every setting `~/.config/vimma/config.toml` takes, with its default and what it does. A setting",
  "you leave out keeps its default, and a change applies within 2 seconds of saving. How the file",
  "works, and what happens when it has a mistake, is in the [guide](guide.md#configtoml).",
  "",
  "Every key, the prefix and the leader can be remapped: `[keys]` and `[modal.<mode>]` below show",
  "how, and [Default bindings](bindings.md) lists every action with its default keys.",
  "",
  "**unset** means a setting has no value until you give it one. A table whose second column is",
  "**Example** does not exist until you add it; its values show what each key takes.",
  "",
  "A top-level `import` line, before the first table, reads other files as parts of the same",
  'config: `import = ["keys.toml", "?local.toml"]`. Each takes the tables below, and',
  "`config.toml` has the last word ([Several files](guide.md#several-files)).",
];

/** One TOML table of the template: its header, the lines that introduce it, and its settings. */
export interface Section {
  header: string;
  note: string;
  intro: string[];
  example: boolean;
  rows: { key: string; value: string; note: string; unset: boolean }[];
}

const HEADER = /^(# )?(\[\[?[^\]#]+\]\]?)\s*(?:# (.*))?$/;
const SETTING = /^(# )?("[^"]*"|[a-z0-9_]+) = (.+?)\s{2,}# (.*)$/;
/** A line that looks like a header or a setting: one the patterns above miss is an error. */
const LOOKS_LIKE = /^(?:# )?(?:\[|(?:"[^"]*"|[\w.-]+) = )/;
/**
 * Tables the template comments out whole, although most of their values are the defaults: `[agent]`
 * is left out of the defaults while it is shown commented. A row whose note says "unset" has none.
 */
const COMMENTED_DEFAULTS = ["[agent]"];

/** The template's lines of one configTables entry as sections, exported for the tests. */
export function templateSections(lines: string[]): Section[] {
  const out: Section[] = [];
  let intro: string[] = [];
  let current: Section | undefined;
  for (const line of lines) {
    const header = HEADER.exec(line);
    const setting = SETTING.exec(line);
    if (header?.[2]) {
      const last = out.at(-1);
      // A header with no settings of its own, such as [workspaces] before [workspaces.work],
      // hands its introduction on to the table that follows.
      if (last && !last.rows.length) {
        intro = [...last.intro, ...intro];
        out.pop();
      }
      const same = out.find((x) => x.header === header[2]);
      if (same && !header[3]) {
        // A second [[routes]] example only shows other keys: one table holds them all, so a
        // page has one heading (and one anchor) for it.
        current = same;
      } else {
        current = {
          header: header[2],
          note: header[3] ?? "",
          intro,
          example: Boolean(header[1]) && !COMMENTED_DEFAULTS.includes(header[2]),
          rows: [],
        };
        out.push(current);
      }
      intro = [];
    } else if (setting?.[2] && setting[3] && setting[4] !== undefined) {
      if (!current) throw new Error(`config reference: "${line}" comes before any table`);
      if (current.rows.some((r) => r.key === setting[2])) continue;
      current.rows.push({
        key: setting[2],
        value: setting[3],
        note: setting[4],
        unset: COMMENTED_DEFAULTS.includes(current.header)
          ? /\bunset\b/.test(setting[4])
          : Boolean(setting[1]) && !current.example,
      });
    } else if (LOOKS_LIKE.test(line)) throw new Error(`config reference: cannot read "${line}"`);
    else if (line.startsWith("# ")) intro.push(line.slice(2));
    else if (line.trim()) throw new Error(`config reference: cannot read "${line}"`);
  }
  return out;
}

/** `s` with `|` escaped, and `<leader>`-style names as code: a page would read them as HTML. */
const cell = (s: string) =>
  s.replaceAll("|", "\\|").replace(/"?<[A-Za-z-]+>[^\s",)]*"?/g, (m) => `\`${m}\``);
const code = (s: string) => `\`${s.replaceAll("|", "\\|")}\``;
/** `text` in lines of at most 100 columns, as the docs' paragraphs are written. */
function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > 100) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  return [...lines, line];
}

/** Comment lines as a paragraph, ending in a full stop. */
const paragraph = (lines: string[]) => {
  const t = cell(lines.join(" "));
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/**
 * `s`'s heading. A table shown twice for two uses, such as [[agent.providers]] for a model behind
 * an API and for an agent CLI, adds the start of its note, so each heading and anchor is its own.
 */
function heading(s: Section, all: Section[]): string {
  const twice = all.filter((x) => x.header === s.header).length > 1;
  const use = s.note.split(/[,;(]/)[0]?.trim();
  return twice && use ? `### ${code(s.header)} for ${use}` : `### ${code(s.header)}`;
}

/** `s` as a heading, its introduction and its table, exported for the tests. */
export function templateTable(s: Section, all: Section[] = [s]): string[] {
  const out = [heading(s, all), ""];
  if (s.intro.length) out.push(...wrap(paragraph(s.intro)), "");
  if (s.note) out.push(...wrap(paragraph([s.note.charAt(0).toUpperCase() + s.note.slice(1)])), "");
  out.push(`| Key | ${s.example ? "Example" : "Default"} | What it does |`, "| --- | --- | --- |");
  for (const r of s.rows) {
    const value = r.unset ? "unset" : code(r.value);
    const note = r.unset ? `${cell(r.note)} (example: ${code(r.value)})` : cell(r.note);
    out.push(`| ${code(r.key)} | ${value} | ${note} |`);
  }
  return [...out, ""];
}

/** docs/config.md as gen-docs writes it, before prettier aligns its tables. */
export function configReferencePage(): string {
  const tables = new Map(configTables({ brief: true }).map((t) => [t.name, t.lines]));
  const grouped = new Set(GROUPS.flatMap((g) => g.tables));
  const loose = [...tables.keys()].filter((name) => !grouped.has(name));
  if (loose.length) throw new Error(`config reference: no group for ${loose.join(", ")}`);
  const out = [...INTRO, ""];
  for (const g of GROUPS) {
    out.push(`## ${g.heading}`, "");
    for (const name of g.tables) {
      const lines = tables.get(name);
      if (!lines) throw new Error(`config reference: no table "${name}" in configTables`);
      const parts = templateSections(lines);
      for (const s of parts) out.push(...templateTable(s, parts));
    }
    out.push(...wrap(`See also: ${g.more.map(([t, href]) => `[${t}](${href})`).join(", ")}.`), "");
  }
  return out.join("\n").replace(/\n+$/, "\n");
}
