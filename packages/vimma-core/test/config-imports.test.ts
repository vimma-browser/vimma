// config.toml's `import` line (docs/specs/config-imports.md): the files it names, their order,
// the merge, each problem's file and line, and the update opt-out across files.
import { describe, expect, test } from "vitest";
import {
  formatConfigError,
  keyPlaces,
  parseConfig,
  rawUpdatesCheck,
  rawUpdatesCheckFiles,
  TOP_KEYS,
} from "../src/config/config.ts";
import {
  MAX_CONFIG_FILE_BYTES,
  mergeConfigFiles,
  nearImport,
  readImports,
} from "../src/config/imports.ts";

import { formatConfigTemplate, formatDefaultsToml } from "../src/config/defaults.ts";

import type { ConfigError } from "../src/config/config.ts";
import type { ConfigFiles, FileRead } from "../src/config/imports.ts";
import type { Keymap } from "../src/keys/keymap.ts";

const ENV = { home: "/home/u", xdgConfigHome: "/home/u/.config" };
const DIR = "/home/u/.config/vimma";
const ROOT = `${DIR}/config.toml`;

/**
 * Reads as the host does: readImports names the paths it needs, round by round.
 * @param files  readable files by path (relative paths are in DIR); the root is ROOT
 * @param unreadable  paths that exist but cannot be read, with the host's reason
 */
function load(
  files: Record<string, string>,
  { unreadable = {} as Record<string, string>, root = ROOT } = {},
): ConfigFiles {
  const abs = (p: string) => (p.startsWith("/") ? p : `${DIR}/${p}`);
  const byPath = new Map(Object.entries(files).map(([p, t]) => [abs(p), t]));
  const bad = new Map(Object.entries(unreadable).map(([p, why]) => [abs(p), why]));
  const reads = new Map<string, FileRead>();
  for (let round = 0; round < 20; round++) {
    const r = readImports({ path: root, text: byPath.get(root) ?? "" }, ENV, reads);
    if (!("need" in r)) return r;
    for (const p of r.need) {
      expect(reads.has(p), `asked twice for ${p}`).toBe(false);
      const text = byPath.get(p);
      const why = bad.get(p);
      reads.set(p, why ? { error: why } : text === undefined ? { missing: true } : { text });
    }
  }
  throw new Error("readImports kept asking");
}

const parse = (files: Record<string, string>) => parseConfig(load(files));
const shown = (e: ConfigError) => formatConfigError(e, e.file ?? "config.toml");
const names = (cf: ConfigFiles) => cf.files.map((f) => f.name);
const keyAt = (keymap: Keymap | null, mode: string, ...keys: string[]) => {
  let node = keymap!.trie(mode as "normal");
  for (const k of keys) node = node.children.get(k)!;
  return node?.action?.name;
};

describe("config imports: the line", () => {
  test("an import line merges the named files, config.toml last", () => {
    const cf = load({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n\n[scroll]\nstep = 5\n',
      "a.toml": "[scroll]\nstep = 1\n\n[tabs]\nsleep_after = 10\n",
      "b.toml": "[tabs]\nsleep_after = 20\n\n[panes]\nmax = 3\n",
    });
    expect(names(cf)).toEqual(["a.toml", "b.toml", "config.toml"]);
    expect(cf.files.map((f) => f.state)).toEqual(["read", "read", "read"]);
    expect(cf.files.at(-1)?.root).toBe(true);
    const r = parseConfig(cf);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.config?.scroll.step).toBe(5);
    expect(r.config?.tabs.sleepAfter).toBe(20);
    expect(r.config?.panes.max).toBe(3);
  });

  test("without imports the files are config.toml alone, and parse as its text does", () => {
    const text = "[scroll]\nstep = 7\n\n[workspaces.2]\n[workspaces.1]\n";
    const cf = load({ [ROOT]: text });
    expect(names(cf)).toEqual(["config.toml"]);
    const r = parseConfig(cf);
    const one = parseConfig(text);
    expect([r.config, r.errors, r.warnings]).toEqual([one.config, one.errors, one.warnings]);
    expect(r.config?.workspaces.map((w) => w.name)).toEqual(["2", "1"]);
  });

  test("import inside a table is an error at its line, never skipped", () => {
    const r = parse({ [ROOT]: '[tabs]\nsleep_after = 10\nimport = ["a.toml"]\n', "a.toml": "" });
    expect(r.config).toBeNull();
    expect(r.errors.map(shown)).toEqual([
      "config.toml:3: tabs.import: import belongs at the top of the file, before the first [table]",
    ]);
    const nested = parse({
      [ROOT]: 'import = ["a.toml"]\n',
      "a.toml": '[modal.normal]\n"x" = "new_tab"\nimport = []\n',
    });
    expect(nested.errors.map(shown)).toEqual([
      "a.toml:3: modal.normal.import: import belongs at the top of the file, before the first [table]",
    ]);
    // The path in a misplaced line is never followed, so the update opt-out cannot be read.
    const hidden = load({
      [ROOT]: '[tabs]\nimport = ["off.toml"]\n',
      "off.toml": "[updates]\ncheck = false\n",
    });
    expect(hidden.complete).toBe(false);
    expect(rawUpdatesCheckFiles(hidden)).toBeNull();
    // A table named import is a name, not the line.
    expect(parse({ [ROOT]: "[workspaces.import]\n" }).errors).toEqual([]);
    // In an array of tables too.
    const inArray = parse({ [ROOT]: '[[agent.providers]]\nimport = ["a.toml"]\n' });
    expect(inArray.errors.map((e) => [e.line, e.path])).toEqual([[2, "agent.providers[0].import"]]);
  });

  test("a value that is not a list of paths, a URL and a 17th entry are errors", () => {
    const one = (line: string) => parse({ [ROOT]: `${line}\n` }).errors.map(shown);
    expect(one('import = "a.toml"')).toEqual([
      "config.toml:1: import: expected an array of file paths, got a string",
    ]);
    expect(one("import = [1]")).toEqual([
      "config.toml:1: import[0]: expected a string, got an integer",
    ]);
    expect(one('import = [""]')).toEqual(["config.toml:1: import[0]: must not be empty"]);
    expect(one('import = ["?"]')).toEqual(["config.toml:1: import[0]: must not be empty"]);
    expect(one('import = ["https://example.com/a.toml"]')).toEqual([
      "config.toml:1: import[0]: must be a file path, not a URL",
    ]);
    const list = (n: number) =>
      `import = [${Array.from({ length: n }, (_, i) => `"?f${i}.toml"`).join(", ")}]`;
    expect(one(list(16))).toEqual([]);
    expect(one(list(17))).toEqual(["config.toml:1: import: names 17 files; at most 16"]);
    expect(load({ [ROOT]: `${list(17)}\n` }).complete).toBe(false);
    expect(load({ [ROOT]: 'import = "a.toml"\n', "a.toml": "" }).complete).toBe(false);
    expect(load({ [ROOT]: `${list(16)}\n` }).complete).toBe(true);
    // A ? after spaces still marks the file optional.
    expect(one('import = [" ?local.toml"]')).toEqual([]);
    const spaced = parse({
      [ROOT]: 'import = [" ?local.toml"]\n',
      "local.toml": "[scroll]\nstep = 4\n",
    });
    expect(spaced.config?.scroll.step).toBe(4);
  });

  test("a near miss of import is an error, never a skipped key, and checks stay off", () => {
    const off = "[updates]\ncheck = false\n";
    for (const key of ["imports", "Import", "IMPORT", "Imports", "imprt", "inport", "improt"]) {
      const cf = load({ [ROOT]: `${key} = ["a.toml"]\n[scroll]\nstep = 5\n`, "a.toml": off });
      // The files it names are never read, so a setting in them cannot count.
      expect(names(cf), key).toEqual(["config.toml"]);
      expect(cf.complete, key).toBe(false);
      expect(rawUpdatesCheckFiles(cf), key).toBeNull();
      const r = parseConfig(cf);
      expect(r.config, key).toBeNull();
      expect(r.errors.map(shown), key).toEqual([
        `config.toml:1: ${key}: unknown key "${key}" (did you mean "import"?)`,
      ]);
    }
    // Whatever its value, a table included.
    expect(parse({ [ROOT]: "[imports]\nfiles = []\n" }).errors.map(shown)).toEqual([
      'config.toml:1: imports: unknown key "imports" (did you mean "import"?)',
    ]);
    // In an imported file too, located there.
    const nested = parse({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": '\nImport = ["b.toml"]\n' });
    expect(nested.errors).toMatchObject([
      { file: "a.toml", filePath: `${DIR}/a.toml`, line: 2, path: "Import", suggestion: "import" },
    ]);
    // Three edits away, or a longer name, is an ordinary unknown key: skipped with a warning.
    for (const key of ["importing", "include", "ports", "imported_files"]) {
      const r = parse({ [ROOT]: `${key} = ["a.toml"]\n` });
      expect(r.errors, key).toEqual([]);
      expect(
        r.warnings.map((w) => w.message),
        key,
      ).toEqual([`unknown key "${key}"; skipped`]);
    }
    // Below the top level the rule does not reach: a [commands] name may be anything.
    expect(parse({ [ROOT]: '[commands]\nimports = "tabline"\n' }).errors).toEqual([]);
    // No table of config.toml is a near miss, so the rule never refuses a known table.
    expect(TOP_KEYS.filter((k) => nearImport(k))).toEqual([]);
    // Two letters longer or shorter is still two edits: a near miss. Three is not.
    expect(["importss", "port", "imp", "importsss"].map(nearImport)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    // A single text, as the host parses config.toml while the feature is off, is unchanged.
    expect(parseConfig('imports = ["a.toml"]\n').warnings.map((w) => w.message)).toEqual([
      'unknown key "imports"; skipped',
    ]);
  });
});

describe("config imports: paths", () => {
  test("paths: absolute, ~, $HOME, $XDG_CONFIG_HOME and relative to the importing file", () => {
    const cf = load({
      [ROOT]: [
        "import = [",
        '  "/etc/vimma/abs.toml",',
        '  "~/home.toml",',
        '  "$HOME/dollar.toml",',
        '  "${HOME}/braced.toml",',
        '  "$XDG_CONFIG_HOME/xdg.toml",',
        '  "./sub/../sub/rel.toml",',
        '  "$FOO/literal.toml",',
        "]",
        "",
      ].join("\n"),
      "/etc/vimma/abs.toml": 'import = ["near.toml"]\n',
      "/etc/vimma/near.toml": "",
      "/home/u/home.toml": "",
      "/home/u/dollar.toml": "",
      "/home/u/braced.toml": "",
      "/home/u/.config/xdg.toml": "",
      "sub/rel.toml": 'import = ["../sibling.toml"]\n',
      "sibling.toml": "",
      "$FOO/literal.toml": "",
    });
    expect(cf.errors).toEqual([]);
    expect(cf.files.map((f) => f.path)).toEqual([
      "/etc/vimma/near.toml",
      "/etc/vimma/abs.toml",
      "/home/u/home.toml",
      "/home/u/dollar.toml",
      "/home/u/braced.toml",
      "/home/u/.config/xdg.toml",
      `${DIR}/sibling.toml`,
      `${DIR}/sub/rel.toml`,
      `${DIR}/$FOO/literal.toml`,
      ROOT,
    ]);
  });

  test("a root named by another path resolves its relative imports from there", () => {
    const cf = load(
      { "/tmp/t/root.toml": 'import = ["a.toml"]\n', "/tmp/t/a.toml": "" },
      {
        root: "/tmp/t/root.toml",
      },
    );
    expect(cf.files.map((f) => f.path)).toEqual(["/tmp/t/a.toml", "/tmp/t/root.toml"]);
    expect(cf.files.map((f) => f.name)).toEqual(["a.toml", "root.toml"]);
    expect(cf.files.map((f) => [f.root, f.optional])).toEqual([
      [false, false],
      [true, false],
    ]);
    // A root named with .. or // is folded, so a line naming it is the cycle it is.
    const loop = load(
      { "/tmp/x/..//t/root.toml": 'import = ["root.toml"]\n' },
      { root: "/tmp/x/..//t/root.toml" },
    );
    expect(loop.errors.map(shown)).toEqual(["config.toml:1: import cycle: root.toml → root.toml"]);
    expect(loop.files.map((f) => f.path)).toEqual(["/tmp/t/root.toml"]);
    // At the top of the file system.
    const top = load(
      { "/root.toml": 'import = ["a.toml"]\n', "/a.toml": "" },
      { root: "/root.toml" },
    );
    expect(top.files.map((f) => f.path)).toEqual(["/a.toml", "/root.toml"]);
  });

  test("a missing file is an error, and a ? file is left out silently", () => {
    const missing = load({ [ROOT]: 'import = ["work.toml"]\n' });
    expect(missing.errors.map(shown)).toEqual(["config.toml:1: import: work.toml: no such file"]);
    expect(missing.files.map((f) => [f.name, f.state])).toEqual([
      ["work.toml", "error"],
      ["config.toml", "read"],
    ]);
    expect(parseConfig(missing).config).toBeNull();

    const optional = load({ [ROOT]: 'import = ["?local.toml"]\n' });
    expect(optional.errors).toEqual([]);
    expect(optional.warnings).toEqual([]);
    expect(optional.files[0]).toMatchObject({
      name: "local.toml",
      optional: true,
      state: "absent",
    });
    // Absent is no failure, so it has no reason; a required one's is in its row.
    expect(optional.files[0]?.reason).toBeUndefined();
    expect(missing.files[0]?.reason).toBe("no such file");
    const r = parseConfig(optional);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);

    // Present, an optional file applies; a file whose name starts with ? is named with a folder.
    const present = parse({
      [ROOT]: 'import = ["?local.toml", "./?odd.toml"]\n',
      "local.toml": "[scroll]\nstep = 9\n",
      "?odd.toml": "[panes]\nmax = 2\n",
    });
    expect(present.errors).toEqual([]);
    expect(present.config?.scroll.step).toBe(9);
    expect(present.config?.panes.max).toBe(2);

    // Named optional first and required later, a missing file is still an error.
    const twice = load({ [ROOT]: 'import = ["?work.toml", "work.toml"]\n' });
    expect(twice.errors.map(shown)).toEqual(["config.toml:1: import: work.toml: no such file"]);
  });

  test("a file that cannot be read is an error at the line that names it", () => {
    const cf = load(
      { [ROOT]: '\nimport = ["fifo.toml"]\n' },
      { unreadable: { "fifo.toml": "not a regular file" } },
    );
    expect(cf.errors.map(shown)).toEqual(["config.toml:2: import: fifo.toml: not a regular file"]);
    expect(cf.files[0]?.state).toBe("error");
  });

  test("a syntax error in an imported file names that file, line and column", () => {
    const r = parse({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[scroll]\nstep = = 1\n" });
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({
      file: "a.toml",
      filePath: `${DIR}/a.toml`,
      line: 2,
      path: "",
    });
    const cf = load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[scroll]\nstep = = 1\n" });
    expect(cf.files.map((f) => [f.name, f.state])).toEqual([
      ["a.toml", "error"],
      ["config.toml", "read"],
    ]);
    expect(cf.complete).toBe(false);
  });
});

describe("config imports: order, cycles and limits", () => {
  test("nested imports are read depth first", () => {
    const cf = load({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n',
      "a.toml": 'import = ["c.toml", "d.toml"]\n[scroll]\nstep = 2\n',
      "b.toml": "",
      "c.toml": "[scroll]\nstep = 1\n[panes]\nmax = 2\n",
      "d.toml": "[panes]\nmax = 4\n",
    });
    expect(names(cf)).toEqual(["c.toml", "d.toml", "a.toml", "b.toml", "config.toml"]);
    const r = parseConfig(cf);
    // The importing file wins over its imports: a over c, d over c.
    expect(r.config?.scroll.step).toBe(2);
    expect(r.config?.panes.max).toBe(4);
  });

  test("a cycle is an error that names the chain", () => {
    const back = load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": 'import = ["config.toml"]\n' });
    expect(back.errors.map(shown)).toEqual([
      "a.toml:1: import cycle: config.toml → a.toml → config.toml",
    ]);
    expect(parseConfig(back).config).toBeNull();
    const self = load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": '\nimport = ["./a.toml"]\n' });
    expect(self.errors.map(shown)).toEqual([
      "a.toml:2: import cycle: config.toml → a.toml → a.toml",
    ]);
  });

  test("a file imported twice takes part once, with a warning", () => {
    const cf = load({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n',
      "a.toml": 'import = ["common.toml"]\n',
      "b.toml": '# b\nimport = ["common.toml"]\n',
      "common.toml": "[scroll]\nstep = 3\n",
    });
    expect(names(cf)).toEqual(["common.toml", "a.toml", "b.toml", "config.toml"]);
    const r = parseConfig(cf);
    expect(r.errors).toEqual([]);
    expect(r.config?.scroll.step).toBe(3);
    expect(r.warnings.map(shown)).toEqual(["b.toml:2: common.toml is already imported; skipped"]);
    expect(r.warnings[0]?.warning).toBe(true);
  });

  test("more than 16 files in all is refused at the line that names the 17th", () => {
    const files: Record<string, string> = {};
    // A chain: each of 17 files imports the next.
    files[ROOT] = 'import = ["f1.toml"]\n';
    for (let i = 1; i <= 17; i++)
      files[`f${i}.toml`] = i < 17 ? `import = ["f${i + 1}.toml"]\n` : "";
    const cf = load(files);
    expect(cf.errors.map(shown)).toEqual([
      "f16.toml:1: import: f17.toml: more than 16 files are imported",
    ]);
    expect(cf.complete).toBe(false);
    delete files["f17.toml"];
    files["f16.toml"] = "";
    expect(load(files).errors).toEqual([]);
  });

  test("more than 1 MiB in total is refused", () => {
    const half = `# ${"x".repeat(MAX_CONFIG_FILE_BYTES / 2)}\n`;
    const cf = load({ [ROOT]: 'import = ["a.toml", "b.toml"]\n', "a.toml": half, "b.toml": half });
    expect(cf.errors.map(shown)).toEqual([
      "config.toml:1: import: b.toml: the config files are over 1 MiB together",
    ]);
    expect(parseConfig(cf).config).toBeNull();
    // Counted in UTF-8 bytes, as the host reads the file: 2-byte characters count twice.
    const wide = `# ${"ä".repeat(MAX_CONFIG_FILE_BYTES / 2)}\n`;
    expect(load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": wide }).errors).toHaveLength(1);
    expect(cf.files.map((f) => [f.name, f.state])).toEqual([
      ["a.toml", "read"],
      ["b.toml", "error"],
      ["config.toml", "read"],
    ]);
    // Exactly 1 MiB together is allowed.
    const rootText = 'import = ["a.toml"]\n';
    const fits = `#${"x".repeat(MAX_CONFIG_FILE_BYTES - rootText.length - 2)}\n`;
    expect(load({ [ROOT]: rootText, "a.toml": fits }).errors).toEqual([]);
    expect(load({ [ROOT]: rootText, "a.toml": `#${fits}` }).errors).toHaveLength(1);
  });

  test("routes, routing and inline bookmarks in an imported file are errors", () => {
    const r = parse({
      [ROOT]: 'import = ["a.toml"]\n',
      "a.toml": [
        "[[routes]]",
        'domain = "example.com"',
        'workspace = "work"',
        "[routing]",
        'default_workspace = "work"',
        "[bookmarks]",
        'root = "workspace"',
        "[bookmarks.work]",
        'x = { url = "https://example.com" }',
        "",
      ].join("\n"),
    });
    expect(r.errors.map(shown)).toEqual([
      "a.toml:1: routes: [[routes]] belongs in config.toml or routes.toml, not in an imported file",
      "a.toml:4: routing: [routing] belongs in config.toml or routes.toml, not in an imported file",
      "a.toml:8: bookmarks.work: [bookmarks.work] belongs in config.toml or bookmarks.toml, not in an imported file",
    ]);
    // Only a table under [bookmarks] is a workspace's bookmarks; a setting's name is not one.
    const settings = parse({
      [ROOT]: 'import = ["a.toml"]\n',
      "a.toml": "[bookmarks]\nnewer = 1\n[bookmarks.root]\nx = 1\n",
    });
    expect(settings.errors.map((e) => e.message).join("\n")).not.toMatch(/belongs in/);
    // [bookmarks] settings are allowed; config.toml may hold all three.
    const ok = parse({
      [ROOT]: 'import = ["a.toml"]\n[[routes]]\ndomain = "example.com"\nworkspace = "work"\n',
      "a.toml": '[bookmarks]\nroot = "workspace"\n',
    });
    expect(ok.errors).toEqual([]);
    expect(ok.config?.routes).toHaveLength(1);
  });
});

describe("config imports: merging", () => {
  test("tables merge key by key; scalars and arrays replace", () => {
    const r = parse({
      [ROOT]: [
        'import = ["a.toml"]',
        "[keys]",
        'new_tab = ["alt+n"]',
        "[firefox]",
        'disable = ["ctrl+p"]',
        "[ui]",
        'tabline = "always"',
        "",
      ].join("\n"),
      "a.toml": [
        "[keys]",
        'new_tab = ["ctrl+alt+c", "ctrl+alt+d"]',
        'close_tab = ["ctrl+alt+e"]',
        "[firefox]",
        'disable = ["ctrl+w", "ctrl+q"]',
        "[ui]",
        'tabline = "never"',
        "notice_ms = 3000",
        "[[agent.providers]]",
        'name = "one"',
        'kind = "openai"',
        'endpoint = "http://localhost:1/v1"',
        'model = "m"',
        "[[agent.providers]]",
        'name = "two"',
        'kind = "openai"',
        'endpoint = "http://localhost:2/v1"',
        'model = "m"',
        "",
      ].join("\n"),
    });
    expect(r.errors).toEqual([]);
    expect(r.config?.keys).toEqual({ new_tab: ["alt+n"], close_tab: ["ctrl+alt+e"] });
    expect(r.config?.firefox.disable).toEqual(["ctrl+p"]);
    expect(r.config?.ui.tabline).toBe("always");
    expect(r.config?.ui.noticeMs).toBe(3000);
    expect(r.config?.agent.providers.map((p) => p.name)).toEqual(["one", "two"]);

    // A later [[agent.providers]] list replaces the earlier one whole.
    const later = parse({
      [ROOT]:
        'import = ["a.toml"]\n[[agent.providers]]\nname = "three"\nkind = "openai"\nendpoint = "http://localhost:3/v1"\nmodel = "m"\n',
      "a.toml":
        '[[agent.providers]]\nname = "one"\nkind = "openai"\nendpoint = "http://localhost:1/v1"\nmodel = "m"\n',
    });
    expect(later.config?.agent.providers.map((p) => p.name)).toEqual(["three"]);
  });

  test("the merge copies: validating it leaves the files' values as read", () => {
    const cf = load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[tabs]\nnewer_key = 1\n" });
    const r = parseConfig(cf);
    expect(r.warnings.map(shown)).toEqual([
      'a.toml:2: tabs.newer_key: unknown key "newer_key"; skipped',
    ]);
    // Read twice, the same files give the same result: the skipped key is still in the file.
    const again = parseConfig(cf);
    expect([again.config, again.warnings]).toEqual([r.config, r.warnings]);
    expect(Object.keys(cf.files[0]!.value!.tabs as object)).toEqual(["newer_key"]);
    const merged = mergeConfigFiles(cf);
    expect(Object.getPrototypeOf(merged.raw)).toBeNull();
    expect(Object.getPrototypeOf(merged.raw.tabs)).toBeNull();

    // Inside an array of tables too.
    const providers = load({
      [ROOT]: 'import = ["a.toml"]\n',
      "a.toml":
        '[[agent.providers]]\nname = "one"\nkind = "openai"\nendpoint = "http://localhost:1/v1"\nmodel = "m"\nnewer = 1\n',
    });
    const once = parseConfig(providers);
    expect(once.config?.agent.providers.map((p) => p.name)).toEqual(["one"]);
    const kept = (providers.files[0]!.value!.agent as { providers: object[] }).providers[0]!;
    expect(Object.keys(kept)).toContain("newer");
    expect(parseConfig(providers).warnings).toEqual(once.warnings);
  });

  test("each key records the first and the last file that set it", () => {
    const cf = load({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n[scroll]\nstep = 5\n',
      "a.toml": '[scroll]\nstep = 1\n[[agent.providers]]\nname = "one"\n',
      "b.toml": "[tabs]\nsleep_after = 3\n",
    });
    const { origins } = mergeConfigFiles(cf);
    expect([origins.first(["scroll"]), origins.last(["scroll"])]).toEqual([0, 2]);
    expect([origins.first(["scroll", "step"]), origins.last(["scroll", "step"])]).toEqual([0, 2]);
    expect(origins.last(["tabs", "sleep_after"])).toBe(1);
    // A path below a recorded one is the recorded one's file.
    expect(origins.last(["agent", "providers", 0, "name"])).toBe(0);
    expect(origins.last(["panes"])).toBeUndefined();
  });

  test("a table over a scalar is an error at the later line", () => {
    const over = parse({
      [ROOT]: 'import = ["a.toml"]\n\n[ui.tabline]\nx = 1\n',
      "a.toml": '[ui]\ntabline = "always"\n',
    });
    expect(over.errors.map(shown)).toEqual([
      "config.toml:3: ui.tabline: a table here, but a string in a.toml: a key keeps its type across files",
    ]);
    const under = parse({
      [ROOT]: 'import = ["a.toml"]\nscroll = 5\n',
      "a.toml": "[scroll]\nstep = 2\n",
    });
    expect(under.errors.map(shown)).toEqual([
      "config.toml:2: scroll: an integer here, but a table in a.toml: a key keeps its type across files",
    ]);
    // Within imported files, the later one is named.
    const between = parse({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n',
      "a.toml": "[scroll]\nstep = 2\n",
      "b.toml": '\nscroll = "x"\n',
    });
    expect(between.errors.map(shown)).toEqual([
      "b.toml:2: scroll: a string here, but a table in a.toml: a key keeps its type across files",
    ]);
  });

  test("workspaces keep the order the files list them in", () => {
    const r = parse({
      [ROOT]:
        'import = ["a.toml"]\n[workspaces.home]\n[workspaces.2]\n[workspaces.work]\ncolor = "red"\n',
      "a.toml": "[workspaces.work]\n[workspaces.10]\n",
    });
    expect(r.errors).toEqual([]);
    expect(r.config?.workspaces.map((w) => [w.name, w.color])).toEqual([
      ["work", "red"],
      ["10", "gray"],
      ["home", "gray"],
      ["2", "gray"],
    ]);
  });
});

describe("config imports: keys", () => {
  // close_pane is break_pane's old name (#2460): an imported file may still use it.
  test("an action's two names in two files are one list, the later file's", () => {
    const of = (files: Record<string, string>) => {
      const r = parse({ [ROOT]: "", ...files });
      expect(r.errors).toEqual([]);
      return r.keymap!.keysFor("break_pane");
    };
    const old = '[keys]\nclose_pane = ["prefix+q"]\n';
    const now = '[keys]\nbreak_pane = ["prefix+y"]\n';
    expect(of({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": old })).toEqual(["ctrl+b q"]);
    expect(of({ [ROOT]: `import = ["a.toml"]\n${now}`, "a.toml": old })).toEqual(["ctrl+b y"]);
    expect(of({ [ROOT]: `import = ["a.toml"]\n${old}`, "a.toml": now })).toEqual(["ctrl+b q"]);
    // The merged table keeps a name at its first file's place, so the file decides, not the order.
    const root = 'import = ["a.toml", "b.toml"]\n[keys]\nbreak_pane = ["prefix+g"]\n';
    expect(of({ [ROOT]: root, "a.toml": now, "b.toml": old })).toEqual(["ctrl+b g"]);
  });

  test("a key bound in two files goes to the later file's action", () => {
    const r = parse({
      [ROOT]: 'import = ["a.toml"]\n[keys]\nclose_tab = ["ctrl+alt+c"]\n',
      "a.toml": '[keys]\nnew_tab = ["prefix+c", "ctrl+alt+c"]\n',
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(keyAt(r.keymap, "normal", "ctrl+alt+c")).toBe("close_tab");
    // new_tab keeps its other keys.
    expect(r.keymap?.bindingsFor("new_tab")).toContain("prefix+c");
    expect(r.keymap?.bindingsFor("new_tab")).not.toContain("ctrl+alt+c");
    expect(r.keymap?.bindingsFor("close_tab")).toContain("ctrl+alt+c");

    // Three files: the last of them wins.
    const three = parse({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n[keys]\nreload = ["ctrl+alt+c"]\n',
      "a.toml": '[keys]\nnew_tab = ["ctrl+alt+c"]\n',
      "b.toml": '[keys]\nclose_tab = ["ctrl+alt+c"]\n',
    });
    expect(three.errors).toEqual([]);
    expect(keyAt(three.keymap, "normal", "ctrl+alt+c")).toBe("reload");
    expect(three.keymap?.bindingsFor("close_tab")).not.toContain("ctrl+alt+c");
    expect(three.keymap?.bindingsFor("new_tab")).not.toContain("ctrl+alt+c");

    // [modal.<mode>]: compared by sequence, not by the text written.
    const modal = parse({
      [ROOT]: 'import = ["a.toml"]\n[modal.normal]\n"ctrl+x" = "new_tab"\n',
      "a.toml": '[modal.normal]\n"<C-x>" = "close_tab"\n',
    });
    expect(modal.errors).toEqual([]);
    expect(keyAt(modal.keymap, "normal", "ctrl+x")).toBe("new_tab");
    const reversed = parse({
      [ROOT]: 'import = ["a.toml"]\n[modal.normal]\n"<C-x>" = "close_tab"\n',
      "a.toml": '[modal.normal]\n"ctrl+x" = "new_tab"\n',
    });
    expect(keyAt(reversed.keymap, "normal", "ctrl+x")).toBe("close_tab");
  });

  test("one key on two actions in one file is still an error", () => {
    const inRoot = parse({
      [ROOT]: 'import = ["a.toml"]\n[keys]\nnew_tab = ["ctrl+alt+c"]\nclose_tab = ["ctrl+alt+c"]\n',
      "a.toml": "",
    });
    expect(inRoot.config).toBeNull();
    expect(inRoot.errors[0]?.message).toMatch(/is already bound to/);
    expect(inRoot.errors[0]?.file).toBeUndefined();
    const inImport = parse({
      [ROOT]: 'import = ["a.toml"]\n',
      "a.toml": '[keys]\nnew_tab = ["ctrl+alt+c"]\nclose_tab = ["ctrl+alt+c"]\n',
    });
    expect(inImport.config).toBeNull();
    expect(inImport.errors[0]).toMatchObject({ file: "a.toml", line: 3 });
    expect(inImport.errors[0]?.message).toMatch(/is already bound to new_tab/);
  });

  test("a later [commands] name replaces an earlier one, and the merged result is checked", () => {
    const r = parse({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n[modal.normal]\n"<C-p>" = ":go"\n',
      "a.toml": '[commands]\ngo = "tabline"\n',
      "b.toml": '[commands]\ngo = "wsnext"\n',
    });
    expect(r.errors).toEqual([]);
    expect(r.config?.commands).toEqual({ go: "wsnext" });
    expect(keyAt(r.keymap, "normal", "ctrl+p")).toBe(":go");
    const unknown = parse({
      [ROOT]: 'import = ["a.toml"]\n[modal.normal]\n"<C-p>" = ":gone"\n',
      "a.toml": '[commands]\ngo = "tabline"\n',
    });
    expect(unknown.config).toBeNull();
    expect(unknown.errors[0]).toMatchObject({ path: 'modal.normal."<C-p>"', line: 3 });
    expect(unknown.errors[0]?.file).toBeUndefined();
  });
});

describe("config imports: errors", () => {
  test("an error names its file and line", () => {
    const r = parse({
      [ROOT]: 'import = ["keys.toml"]\n[scroll]\nstep = 5\n',
      "keys.toml": '# keys\n\n[keys]\nnew_tabb = ["ctrl+alt+c"]\n',
    });
    expect(r.config).toBeNull();
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatchObject({ file: "keys.toml", filePath: `${DIR}/keys.toml`, line: 4 });
    expect(shown(r.errors[0]!)).toMatch(/^keys\.toml:4: keys\.new_tabb: unknown action "new_tabb"/);
    // Errors in several files come in merge order, config.toml last.
    const two = parse({
      [ROOT]: 'import = ["a.toml"]\n[scroll]\nstep = "x"\n',
      "a.toml": '[panes]\nmax = "y"\n',
    });
    expect(two.errors.map((e) => [e.file, e.line, e.path])).toEqual([
      ["a.toml", 2, "panes.max"],
      [undefined, 3, "scroll.step"],
    ]);
  });

  test("a bad value set in two files is the later file's, so its error names that file", () => {
    const later = parse({
      [ROOT]: 'import = ["a.toml"]\n\n[scroll]\nstep = "x"\n',
      "a.toml": "[scroll]\nstep = 5\n",
    });
    expect(later.errors.map((e) => [e.file, e.line, e.path])).toEqual([
      [undefined, 4, "scroll.step"],
    ]);
    const imported = parse({
      [ROOT]: 'import = ["a.toml"]\n\n[scroll]\nstep = 5\n',
      "a.toml": '# scroll\n[scroll]\nstep = "x"\n',
    });
    expect(imported.config, "config.toml's 5 is in force").not.toBeNull();
    const both = parse({
      [ROOT]: 'import = ["a.toml", "b.toml"]\n',
      "a.toml": '[scroll]\nstep = "x"\n',
      "b.toml": '# b\n\n[scroll]\nstep = "y"\n',
    });
    expect(both.errors.map((e) => [e.file, e.line, e.path])).toEqual([
      ["b.toml", 4, "scroll.step"],
    ]);
  });

  test("an unknown key in an imported [updates] refuses the config", () => {
    const r = parse({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[updates]\nchekc = false\n" });
    expect(r.config).toBeNull();
    expect(r.errors).toMatchObject([{ file: "a.toml", line: 2, path: "updates.chekc" }]);
    // A boolean check in another table, and a credential-looking name in [agent], too.
    const stray = parse({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[ui]\ncheck = false\n" });
    expect(stray.errors).toMatchObject([{ file: "a.toml", path: "ui.check" }]);
    const secret = parse({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": '[agent]\napi_key = "x"\n' });
    expect(secret.errors).toMatchObject([{ file: "a.toml", path: "agent.api_key" }]);
  });

  test("the update opt-out across files never turns checks on when a file is unreadable", () => {
    const check = (files: Record<string, string>, unreadable: Record<string, string> = {}) =>
      rawUpdatesCheckFiles(load(files, { unreadable }));
    const off = "[updates]\ncheck = false\n";
    const on = "[updates]\ncheck = true\n";
    // The last file in merge order that states check decides.
    expect(check({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": off })).toBe(false);
    expect(check({ [ROOT]: `import = ["a.toml"]\n${on}`, "a.toml": off })).toBe(true);
    expect(check({ [ROOT]: 'import = ["a.toml", "b.toml"]\n', "a.toml": off, "b.toml": "" })).toBe(
      false,
    );
    expect(check({ [ROOT]: 'import = ["a.toml", "b.toml"]\n', "a.toml": on, "b.toml": off })).toBe(
      false,
    );
    expect(check({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "" })).toBe("missing");
    // An optional file that is absent says nothing.
    expect(check({ [ROOT]: `import = ["?local.toml"]\n${on}` })).toBe(true);
    expect(check({ [ROOT]: 'import = ["?local.toml"]\n' })).toBe("missing");
    // Never on when any file is missing, unreadable, not TOML or unclear about check.
    expect(check({ [ROOT]: `import = ["work.toml"]\n${on}` })).toBeNull();
    expect(check({ [ROOT]: `import = ["a.toml"]\n${on}` }, { "a.toml": "not UTF-8" })).toBeNull();
    expect(check({ [ROOT]: `import = ["a.toml"]\n${on}`, "a.toml": "[updates\n" })).toBeNull();
    expect(
      check({ [ROOT]: `import = ["a.toml"]\n${on}`, "a.toml": "[updates]\nchekc = false\n" }),
    ).toBeNull();
    expect(
      check({ [ROOT]: `import = ["a.toml"]\n${on}`, "a.toml": "[ui]\ncheck = false\n" }),
    ).toBeNull();
    // Or when a path was never followed: a bad entry, or past the limit.
    expect(check({ [ROOT]: `import = [1]\n${on}` })).toBeNull();
    expect(check({ [ROOT]: "import = [\n" })).toBeNull();
    // Even while the merged config is refused, a file whose check can be read decides.
    const refused = load({ [ROOT]: 'import = ["a.toml"]\n[scroll]\nstep = "x"\n', "a.toml": off });
    expect(parseConfig(refused).config).toBeNull();
    expect(rawUpdatesCheckFiles(refused)).toBe(false);
    // The import line itself is no unknown table to rawUpdatesCheck.
    expect(rawUpdatesCheck(`import = ["a.toml"]\n${off}`)).toBe(false);
  });

  test("the update opt-out is unknown when a file the read lists has no text", () => {
    const files = load({ [ROOT]: 'import = ["a.toml"]\n', "a.toml": "[updates]\ncheck = true\n" });
    expect(rawUpdatesCheckFiles(files)).toBe(true);
    // A file in state "error" keeps no text; even a read that says it is complete gives null.
    const unread = { ...files.files[0]!, state: "error" as const, text: undefined };
    expect(rawUpdatesCheckFiles({ ...files, files: [unread, files.files[1]!] })).toBeNull();
  });
});

describe("config imports: where a key is, after the merge", () => {
  test("keyPlaces names the file and line a key's value in force comes from", () => {
    const files = load({
      [ROOT]: 'import = ["search.toml"]\n\n[scroll]\nstep = 5\n',
      "search.toml": '# engines\n[search]\ndefault = "Nope"\n',
    });
    const at = keyPlaces(files);
    expect(at(["search", "default"])).toEqual({
      line: 3,
      file: "search.toml",
      filePath: `${DIR}/search.toml`,
    });
    expect(at(["scroll", "step"]), "config.toml's own key has no file").toEqual({ line: 4 });
    expect(at(["tabs", "close_last"]), "a key no file sets").toStrictEqual({});
  });

  test("keyPlaces locates nothing in files that do not read", () => {
    const files = load({ [ROOT]: 'import = ["gone.toml"]\n\n[scroll]\nstep = 5\n' });
    expect(files.errors).not.toEqual([]);
    expect(keyPlaces(files)(["scroll", "step"])).toStrictEqual({});
  });

  test("keyPlaces over one text locates by its lines", () => {
    expect(keyPlaces('[search]\ndefault = "x"\n')(["search", "default"])).toEqual({ line: 2 });
    // No `line` key at all, as Place's optional line says.
    expect(keyPlaces("[search]\n")(["tabs", "close_last"]), "a key the text lacks").toStrictEqual(
      {},
    );
    expect(keyPlaces("")(["search"])).toStrictEqual({});
  });
});

describe("config imports: the template", () => {
  test("the template and defaults.toml show the import line, commented, before the first table", () => {
    for (const text of [formatConfigTemplate(), formatDefaultsToml()]) {
      const lines = text.split("\n");
      const at = lines.indexOf('# import = ["keys.toml", "?local.toml"]');
      expect(at, "the line is there").toBeGreaterThan(0);
      expect(at).toBeLessThan(lines.findIndex((l) => /^#? ?\[/.test(l)));
      // Uncommented, it is the top-level key the files take.
      const one = text.replace('# import = ["keys.toml"', 'import = ["keys.toml"');
      const r = parseConfig(load({ [ROOT]: one, "keys.toml": "", "local.toml": "" }));
      expect(r.errors).toEqual([]);
    }
  });
});

describe("config imports: why a file was not read", () => {
  test("each file not read carries its reason, for about:vimma's list", () => {
    const big = `#${"x".repeat(MAX_CONFIG_FILE_BYTES - 10)}\n`;
    const cf = load(
      {
        [ROOT]: 'import = ["fifo.toml", "gone.toml", "bad.toml", "big.toml"]\n',
        "bad.toml": "\n[keys\n",
        "big.toml": big,
      },
      { unreadable: { "fifo.toml": "not a regular file; not read" } },
    );
    const why = Object.fromEntries(cf.files.map((f) => [f.name, f.reason]));
    expect(why["fifo.toml"]).toBe("not a regular file; not read");
    expect(why["gone.toml"]).toBe("no such file");
    expect(why["bad.toml"]).toMatch(/^line 2: /);
    expect(why["big.toml"]).toBe("the config files are over 1 MiB together");
    expect(why["config.toml"], "a file read has none").toBeUndefined();
  });
});

// command-chains behaviour 15 (since changed): a name clash in an imported file skips that name
// alone, with a warning at its file and line, and both files apply.
describe("a clashing [commands] name in an imported file", () => {
  test("is skipped with a warning at its own file and line", () => {
    const r = parse({
      [ROOT]: 'import = ["cmds.toml"]\n[commands]\nmine = "tabline"\n',
      "cmds.toml": '[commands]\nok = "wsnext"\nfeature = "tabline"\n',
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.map(shown)).toEqual([
      'cmds.toml:3: commands.feature: "feature" is Vimma\'s command :feature; rename it: skipped',
    ]);
    expect(r.config?.commands).toEqual({ mine: "tabline", ok: "wsnext" });
  });

  test("a binding in another file that runs it is unbound with a warning at its own line", () => {
    const r = parse({
      [ROOT]: 'import = ["cmds.toml", "keys.toml"]\n',
      "cmds.toml": '[commands]\nfeature = "tabline"\n',
      "keys.toml": '[modal.normal]\n"<C-p>" = ":feature"\n"<C-o>" = ":tabline"\n',
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.map(shown)).toEqual([
      'cmds.toml:2: commands.feature: "feature" is Vimma\'s command :feature; rename it: skipped',
      'keys.toml:2: modal.normal."<C-p>": runs :feature, which is now Vimma\'s command ' +
        ":feature; it is unbound",
    ]);
    expect(r.config?.modal["normal"]).toEqual({ "<C-o>": ":tabline" });
  });
});
