/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/config.md, the config.toml reference: every setting the parser takes, one table per TOML
// table, written by npm run gen-docs from the :config template's own annotated lines (issue
// #1443), so the reference, the template and vimma.dev agree. The guide links to it and carries
// no settings tables of its own, so it stays readable.
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { format } from "prettier";
import {
  AGENT_DEFAULTS,
  CONFIG_SETTINGS,
  TOP_KEYS,
} from "../../../packages/vimma-core/src/config/config.mjs";
import { configReferencePage, templateSections, templateTable } from "../config-reference.ts";

const configMd = () => readFileSync(new URL("../../../docs/config.md", import.meta.url), "utf8");
const guideMd = () => readFileSync(new URL("../../../docs/guide.md", import.meta.url), "utf8");

/**
 * Keys the parser accepts that the reference leaves out on purpose, each with its reason.
 * Anything else the parser takes must have a row.
 */
const OMITTED: Record<string, string> = {
  "workspaces.<name>.autofill": "accepted so older files load, and does nothing yet (#1474)",
  // Recording a service's API is unfinished and off behind vimma.feature.api_record, so its caps
  // change nothing for a user yet (CONTRIBUTING.md, "Unfinished features").
  "mcp.record_max_minutes": "unfinished feature",
  "mcp.record_max_requests": "unfinished feature",
  "mcp.recorded_reads_per_day": "unfinished feature",
  "mcp.recorded_writes_per_day": "unfinished feature",
};

/** The table a heading such as `### [workspaces.work]` documents, in CONFIG_SETTINGS' names. */
function tableOf(heading: string): string {
  const name = heading.replace(/^\[\[?|\]\]?$/g, "");
  if (name.startsWith("workspaces.")) return "workspaces.<name>";
  if (name.startsWith("sites.")) return "sites.<host>";
  if (name.startsWith("modal.")) return "modal.<mode>";
  return name;
}

/** `table.key` for each row of each `### [table]` section of `md`. */
function rows(md: string): Set<string> {
  const out = new Set<string>();
  let table = "";
  for (const line of md.split("\n")) {
    const h = /^### `(\[.+\])`/.exec(line);
    if (h?.[1]) table = tableOf(h[1]);
    const row = /^\| `([^`]+)` \|/.exec(line);
    if (row?.[1] && table) out.add(`${table}.${row[1]}`);
  }
  return out;
}

/** The tables `md` has a section for. */
function tables(md: string): Set<string> {
  return new Set([...md.matchAll(/^### `(\[.+\])`/gm)].map((m) => tableOf(m[1] ?? "")));
}

describe("docs/config.md, the config.toml reference", () => {
  test("is the one npm run gen-docs writes", async () => {
    // gen-docs runs prettier over the page, which aligns the tables' columns.
    const page = await format(configReferencePage(), { parser: "markdown", printWidth: 100 });
    expect(configMd(), "run npm run gen-docs").toBe(page);
  });

  test("has a row for every setting the parser takes, apart from the ones left out", () => {
    const want = Object.entries(CONFIG_SETTINGS)
      .flatMap(([table, keys]) => keys.map((k) => `${table}.${k}`))
      .filter((k) => !(k in OMITTED));
    const have = rows(configReferencePage());
    expect(want.filter((k) => !have.has(k))).toEqual([]);
    for (const k of Object.keys(OMITTED)) expect(have.has(k)).toBe(false);
  });

  test("has a section for every top-level table, and for the tables whose keys you choose", () => {
    const have = tables(configReferencePage());
    const top = new Set([...have].map((t) => t.split(".")[0]));
    expect(TOP_KEYS.filter((t) => !top.has(t))).toEqual([]);
    for (const t of ["keys", "modal.<mode>", "addons.keys", "search.aliases", "theme.colors"]) {
      expect(have.has(t), t).toBe(true);
    }
  });

  test("shows each table as key, default and meaning, with no TOML blocks", () => {
    const md = configReferencePage();
    expect(md).toContain("| Key | Default | What it does |");
    expect(md).toMatch(/^\| `max_splits` \| `9` \| .+ \|$/m);
    expect(md).toMatch(/^\| `sleep_after` \| `120` \| .+ \|$/m);
    expect(md).toMatch(/^\| `manager` \| `"auto"` \| .+ \|$/m);
    expect(md).not.toContain("```");
  });

  test("marks a setting with no default as unset, and gives its example", () => {
    expect(configReferencePage()).toMatch(/^\| `enabled` \| unset \| .+ \(example: `false`\) \|$/m);
  });

  test("heads a table that exists only once you add it with Example, not Default", () => {
    expect(configReferencePage()).toMatch(
      /^### `\[routing\]`\n\n\| Key \| Example \| What it does \|\n.*\n\| `default_workspace` \| `"work"` \|/m,
    );
  });

  test("gives each table one heading of its own, so each has its own anchor", () => {
    const headings = [...configReferencePage().matchAll(/^### (.+)$/gm)].map((m) => m[1]);
    expect(headings.filter((h, i) => headings.indexOf(h) !== i)).toEqual([]);
    expect(headings).toContain("`[[agent.providers]]` for an agent CLI");
    expect(configReferencePage()).toMatch(/^\| `url` +\| `"file:\/\/\/home\/me\/notes\/"` \|/m);
  });

  test("shows [agent]'s real defaults as defaults, and its examples as unset", () => {
    const md = configReferencePage();
    const agent = md.slice(md.indexOf("### `[agent]`"), md.indexOf("### `[[agent.providers]]`"));
    expect(agent).toContain("| Key | Default | What it does |");
    expect(agent).toMatch(
      new RegExp(`^\\| \`max_running\` \\| \`${AGENT_DEFAULTS.maxRunning}\` \\|`, "m"),
    );
    expect(agent).toMatch(/^\| `local_only` \| `false` \|/m);
    expect(agent).toMatch(/^\| `keep_days` \| unset \|/m);
  });

  test("refuses a template line it cannot read instead of turning it into text", () => {
    expect(() => templateSections(["[ui]", '# split_1 = "#fff" # one space'])).toThrow(
      /cannot read/,
    );
    expect(() => templateSections(['# [sites."a#b"]  # x'])).toThrow(/cannot read/);
    expect(
      templateSections(["[theme.colors]", '# split_1 = "#fff"  # a split\'s colour'])[0]?.rows,
    ).toHaveLength(1);
  });

  test("escapes | and <name> once in a row with an example", () => {
    const [s] = templateSections(["[ui]", '# a_b = "x|<leader>y"  # takes a | b or <leader>']);
    expect(templateTable(s!)).toContain(
      '| `a_b` | unset | takes a \\| b or `<leader>` (example: `"x\\|<leader>y"`) |',
    );
  });

  test("links every guide section about a setting", () => {
    const md = configReferencePage();
    for (const id of [
      "picking-a-tab-during-a-split",
      "firefoxs-bookmarks-toolbar",
      "bookmarks-in-a-file",
      "downloads-from-the-agent-workspace",
      "choosing-a-model-for-the-agent-chat",
    ]) {
      expect(md, id).toContain(`(guide.md#${id})`);
    }
  });

  test("says every key, the prefix and the leader can be remapped", () => {
    expect(configReferencePage()).toMatch(/every key, the prefix and the leader can be remapped/i);
  });

  test("names no specs, decisions, issues or feature prefs", () => {
    expect(configReferencePage()).not.toMatch(/specs\/|decision \d|#\d{3,}|vimma\.feature\./);
  });
});

describe("docs/guide.md's config.toml section", () => {
  const section = () => {
    const guide = guideMd();
    const start = guide.indexOf("\n## config.toml\n");
    return guide.slice(start, guide.indexOf("\n## ", start + 1));
  };

  test("links to the reference", () => {
    expect(section()).toContain("](config.md)");
  });

  test("carries no settings reference of its own", () => {
    expect(section()).not.toMatch(/^### (Keys and modes|Panes, look and browsing|AI agents)$/m);
    expect(section()).not.toMatch(/^max_splits = /m);
  });
});
