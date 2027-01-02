/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// tools/sync-core.ts copies packages/vimma-core/src, grouped in folders by area (#937), into the
// chrome tree as one flat folder, so the browser's `../core/<name>.mjs` imports and the
// mochitests' chrome:// URLs do not depend on where a module sits inside the package.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, posix, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as espree from "espree";
import { describe, expect, it } from "vitest";
import {
  coreLayout,
  flatCore,
  importPositions,
  isCoreModule,
  rewriteSpecifiers,
  stripTypes,
  syncCore,
} from "../sync-core.ts";
import { tempDir } from "./temp-dir.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SRC = join(ROOT, "packages/vimma-core/src");

/** Every file under `dir`, relative to it, with forward slashes. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/** The relative module specifiers in a module's text: imports, re-exports and JSDoc types. */
const SPECIFIER = /(["'])(\.\.?\/[^"'\s]*?\.m?js)\1/g;

/** A relative module path at an offset of a module's text: the offset of its opening quote. */
type Position = { offset: number; spec: string };

interface AstNode {
  type: string;
  range?: [number, number];
  [key: string]: unknown;
}

const isNode = (v: unknown): v is AstNode =>
  typeof v === "object" && v !== null && typeof (v as { type?: unknown }).type === "string";

const isRelative = (spec: unknown): spec is string =>
  typeof spec === "string" && (spec.startsWith("./") || spec.startsWith("../"));

/**
 * A type import or an `@import` tag in a JSDoc comment's text. Comments are the one place the
 * parser leaves as text, so this reads only JSDoc blocks the parser found, and only these two
 * forms: `import("<path>")` and `@import <names> from "<path>"`.
 */
const JSDOC_IMPORT =
  /(?:\bimport\(\s*|@import\s+(?:\{[^}]*\}|\*\s+as\s+[\w$]+|[\w$]+)\s+from\s+)(["'])([^"'\n]*)\1/dg;

/**
 * Where a module imports another by relative path, as espree's parser sees it, without
 * sync-core's patterns: the source of each import and export-from declaration, the argument of
 * each `import()` that is a string literal, and the type imports and `@import` tags in JSDoc.
 */
function parsedImportPositions(text: string): Position[] {
  const ast = espree.parse(text, {
    ecmaVersion: "latest",
    sourceType: "module",
    range: true,
    comment: true,
  }) as unknown as AstNode & {
    comments: { type: string; value: string; range: [number, number] }[];
  };
  const found: Position[] = [];
  const source = (node: unknown) => {
    if (isNode(node) && node.type === "Literal" && isRelative(node.value) && node.range) {
      found.push({ offset: node.range[0], spec: node.value });
    }
  };
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!isNode(node)) return;
    if (
      node.type === "ImportDeclaration" ||
      node.type === "ExportNamedDeclaration" ||
      node.type === "ExportAllDeclaration" ||
      node.type === "ImportExpression"
    ) {
      source(node.source);
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(ast.body);
  for (const comment of ast.comments) {
    if (comment.type !== "Block" || !comment.value.startsWith("*")) continue;
    const start = comment.range[0] + "/*".length;
    for (const m of comment.value.matchAll(JSDOC_IMPORT)) {
      const quote = m.indices?.[1]?.[0];
      if (quote !== undefined && isRelative(m[2])) {
        found.push({ offset: start + quote, spec: m[2] });
      }
    }
  }
  return found.sort((a, b) => a.offset - b.offset);
}

/**
 * Where sync-core and the parser disagree on a module's imports, with the line: a path sync-core
 * rewrites that the parser does not see imported (program text the copy would silently change),
 * or an import the parser sees that sync-core leaves alone (a folder path left in the flat copy).
 */
function importDisagreements(
  text: string,
  file = "module.mjs",
  parsed = parsedImportPositions(text),
): string[] {
  const key = (p: Position) => `${p.offset}:${p.spec}`;
  const line = (p: Position) => text.slice(0, p.offset).split("\n").length;
  const parsedKeys = new Set(parsed.map(key));
  const rewritten = importPositions(text);
  const rewrittenKeys = new Set(rewritten.map(key));
  return [
    ...rewritten
      .filter((p) => !parsedKeys.has(key(p)))
      .map((p) => `${file}:${line(p)}: sync-core rewrites ${p.spec}, which is not an import`),
    ...parsed
      .filter((p) => !rewrittenKeys.has(key(p)))
      .map((p) => `${file}:${line(p)}: sync-core leaves the import of ${p.spec} alone`),
  ];
}

describe("coreLayout", () => {
  it("puts each module at the top of core/ and keeps vendor/ as it is", () => {
    const layout = coreLayout([
      "index.mjs",
      "keys/keys.mjs",
      "agent/agent-keys.mjs",
      "vendor/smol-toml/smol-toml.mjs",
      "vendor/smol-toml/smol-toml.d.mts",
    ]);
    expect(Object.fromEntries(layout)).toEqual({
      "index.mjs": "index.mjs",
      "keys/keys.mjs": "keys.mjs",
      "agent/agent-keys.mjs": "agent-keys.mjs",
      "vendor/smol-toml/smol-toml.mjs": "vendor/smol-toml/smol-toml.mjs",
      "vendor/smol-toml/smol-toml.d.mts": "vendor/smol-toml/smol-toml.d.mts",
    });
  });

  it("refuses two modules of the same name in different folders", () => {
    expect(() => coreLayout(["keys/find.mjs", "page/find.mjs"])).toThrow(
      /keys\/find\.mjs and page\/find\.mjs both become core\/find\.mjs/,
    );
  });
});

describe("rewriteSpecifiers", () => {
  const layout = coreLayout([
    "index.mjs",
    "keys/keys.mjs",
    "agent/agent-keys.mjs",
    "config/toml.mjs",
    "vendor/smol-toml/smol-toml.mjs",
  ]);

  it("points imports, re-exports and JSDoc types at the flat copy", () => {
    const source = [
      'import { parseKey } from "../keys/keys.mjs";',
      '/** @import { Chord } from "../keys/keys.mjs" */',
      '/** @type {import("../keys/keys.mjs").Chord} */',
      'export * from "./agent-keys.mjs";',
    ].join("\n");
    expect(rewriteSpecifiers(source, "agent/agent-keys.mjs", layout)).toBe(
      [
        'import { parseKey } from "./keys.mjs";',
        '/** @import { Chord } from "./keys.mjs" */',
        '/** @type {import("./keys.mjs").Chord} */',
        'export * from "./agent-keys.mjs";',
      ].join("\n"),
    );
    expect(rewriteSpecifiers('export * from "./keys/keys.mjs";', "index.mjs", layout)).toBe(
      'export * from "./keys.mjs";',
    );
  });

  it("keeps the vendored parser under vendor/", () => {
    expect(
      rewriteSpecifiers(
        'import { parse } from "../vendor/smol-toml/smol-toml.mjs";',
        "config/toml.mjs",
        layout,
      ),
    ).toBe('import { parse } from "./vendor/smol-toml/smol-toml.mjs";');
  });

  it("leaves text that is not a relative module path alone", () => {
    const source = 'const a = "src/main.c"; const b = "packages/vimma-core/src/keys/keys.mjs";';
    expect(rewriteSpecifiers(source, "agent/agent-keys.mjs", layout)).toBe(source);
  });

  const rewrite = (source: string) => rewriteSpecifiers(source, "agent/agent-keys.mjs", layout);

  it("rewrites single- and double-quoted specifiers, bare imports and JSDoc types", () => {
    expect(rewrite("import { parseKey } from '../keys/keys.mjs';")).toBe(
      "import { parseKey } from './keys.mjs';",
    );
    expect(rewrite('import "../keys/keys.mjs";')).toBe('import "./keys.mjs";');
    expect(rewrite("/** @param {import('../keys/keys.mjs').Chord} c */")).toBe(
      "/** @param {import('./keys.mjs').Chord} c */",
    );
    expect(rewrite('const m = await import("../keys/keys.mjs");')).toBe(
      'const m = await import("./keys.mjs");',
    );
  });

  it("rewrites a multi-line import, a re-export and an import of index.mjs", () => {
    expect(rewrite('import {\n  parseKey,\n  formatKey,\n} from "../keys/keys.mjs";')).toBe(
      'import {\n  parseKey,\n  formatKey,\n} from "./keys.mjs";',
    );
    expect(rewrite('export { parseKey } from "../keys/keys.mjs";')).toBe(
      'export { parseKey } from "./keys.mjs";',
    );
    expect(rewrite('import { x } from "../index.mjs";')).toBe('import { x } from "./index.mjs";');
    expect(rewrite('export * as k from "../keys/keys.mjs";')).toBe(
      'export * as k from "./keys.mjs";',
    );
    expect(rewrite('import { parseKey }\n  from\n  "../keys/keys.mjs";')).toBe(
      'import { parseKey }\n  from\n  "./keys.mjs";',
    );
  });

  it("leaves a regular expression literal alone", () => {
    const source = "const r = /\\.\\.\\/keys\\/keys\\.mjs/;";
    expect(rewrite(source)).toBe(source);
  });

  it("refuses a quoted relative path that is not an import, naming the file and line", () => {
    for (const [source, line] of [
      ['// mentions "../keys/keys.mjs"', 1],
      ["const a = 1;\nconst s = \"see '../keys/keys.mjs' for details\";", 2],
      ["const t = `../keys/keys.mjs`;", 1],
      ['const u = new URL("../keys/keys.mjs", import.meta.url);', 1],
      ['const v = "./nope.js";', 1],
      // An import's words inside a string are text, not an import.
      [`export const msg = "copied from '../keys/keys.mjs'";`, 1],
      [`export const m2 = () => "import('../keys/keys.mjs')";`, 1],
      [`const s = "import from '../keys/keys.mjs'";`, 1],
      [`const r = "run import '../keys/keys.mjs' now";`, 1],
      ["const x = `x from '../keys/keys.mjs'`;", 1],
      // A relative path to anything but a module, which the flat copy would leave pointing nowhere.
      ['const q = "../keys/keys.mjs?v=1";', 1],
      ['const j = "../keys/data.json";', 1],
      ['const k = "../keys/keys";', 1],
    ] as const) {
      expect(() => rewrite(source), source).toThrow(
        new RegExp(`agent/agent-keys\\.mjs:${line}: .* not an import`),
      );
    }
  });

  it("refuses a dynamic import whose specifier is not a plain string", () => {
    for (const source of ["await import(`../keys/${name}.mjs`);", "await import(name);"]) {
      expect(() => rewrite(source), source).toThrow(
        /agent\/agent-keys\.mjs:1: a dynamic import\(\) of something other than a plain string/,
      );
    }
  });

  it("refuses a relative module path that names no file of the package", () => {
    expect(() => rewriteSpecifiers('import "./keys.mjs";', "agent/agent-keys.mjs", layout)).toThrow(
      /agent\/agent-keys\.mjs:1: "\.\/keys\.mjs" names agent\/keys\.mjs/,
    );
  });
});

/** The header `surfer license-check` wants on every file under src/ (surfer.json `license`). */
const MPL_HEADER =
  "/* This Source Code Form is subject to the terms of the Mozilla Public\n" +
  " * License, v. 2.0. If a copy of the MPL was not distributed with this\n" +
  " * file, You can obtain one at http://mozilla.org/MPL/2.0/. */\n";

describe("syncCore and a link at core/", () => {
  it("replaces the link with a folder and leaves what it pointed at alone", () => {
    const base = tempDir("vimma-sync-core-canary-");
    const canary = join(base, "canary");
    mkdirSync(canary);
    writeFileSync(join(canary, "keep.txt"), "keep");
    const src = join(base, "src");
    mkdirSync(join(src, "keys"), { recursive: true });
    writeFileSync(join(src, "keys/k.mjs"), "export const k = 1;\n");
    const to = join(base, "core");
    symlinkSync(canary, to);
    syncCore(src, to);
    expect(readdirSync(canary)).toEqual(["keep.txt"]);
    expect(lstatSync(to).isDirectory()).toBe(true);
    expect(readdirSync(to)).toEqual(["k.mjs"]);
  });
});

describe("syncCore on the real package", () => {
  const sync = () => {
    const out = tempDir("vimma-sync-core-");
    syncCore(SRC, out);
    return out;
  };

  it("emits one flat folder of modules, with the vendored parser under vendor/", () => {
    const emitted = filesUnder(sync());
    expect(emitted).toContain("index.mjs");
    expect(emitted).toContain("tablabels.mjs");
    expect(emitted).toContain("vendor/smol-toml/smol-toml.mjs");
    expect(emitted).toContain("vendor/smol-toml/smol-toml.d.mts");
    expect(emitted.filter((p) => p.includes("/") && !p.startsWith("vendor/"))).toEqual([]);
    // Licence and readme stay in packages/: jar.mn packs core/**/*.mjs only.
    expect(emitted.filter((p) => !/\.(mjs|d\.mts)$/.test(p))).toEqual([]);
    // A TypeScript module (#1246) emits two files: x.mjs and the x.d.mts that types it.
    const sources = filesUnder(SRC);
    const typescript = sources.filter(
      (p) => p.endsWith(".ts") && !p.endsWith(".d.ts") && !p.endsWith(".test.ts"),
    );
    expect(emitted).toHaveLength(
      sources.filter((p) => /\.(mjs|d\.mts)$/.test(p) && !p.endsWith(".test.mjs")).length +
        2 * typescript.length,
    );
  });

  it("emits every core module that browser code and mochitests import by path", () => {
    const out = sync();
    const grep = execFileSync(
      "git",
      ["grep", "-ohE", "core/[a-z0-9-]+\\.mjs", "--", "src", "tests"],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    const named = [...new Set(grep.trim().split("\n"))].sort();
    expect(named.length).toBeGreaterThan(50);
    expect(named.filter((p) => !existsSync(join(out, p.slice("core/".length))))).toEqual([]);
  });

  it("emits modules whose relative imports resolve inside the copy", () => {
    const out = sync();
    const broken = filesUnder(out)
      .filter((p) => p.endsWith(".mjs"))
      .flatMap((p) =>
        [...readFileSync(join(out, p), "utf8").matchAll(SPECIFIER)]
          .map(([, , spec = ""]) => posix.join(posix.dirname(p), spec))
          .filter((target) => !existsSync(join(out, target)))
          .map((target) => `${p} -> ${target}`),
      );
    expect(broken).toEqual([]);
  });

  it("changes no line of a module but the path inside an import, and keeps their number", () => {
    // Independent of the rewriter: each changed line is split at its quotes, and the two lines
    // may differ only in a whole string that follows `from`, `import` or `import(` outside any
    // other string, and that names the same module in the package and in the copy.
    const out = sync();
    const layout = coreLayout(filesUnder(SRC));
    const sourceOf = new Map([...layout].map(([from, to]) => [to, from]));
    /** Why `after` (in the copy `to`) is not `before` (in the package file `from`) with only an import path changed, or null. */
    const onlyImportPath = (before: string, after: string, from: string, to: string) => {
      const a = before.split(/(["'`])/);
      const b = after.split(/(["'`])/);
      if (a.length !== b.length) return "a different number of quotes";
      let open: string | null = null;
      for (let i = 0; i < a.length; i++) {
        const token = a[i] ?? "";
        if (token === b[i]) {
          if (i % 2 === 1) open = open === null ? token : open === token ? null : open;
          continue;
        }
        if (i % 2 === 1) return `quote ${token} became ${b[i]}`;
        const opened = a[i - 1] ?? "";
        const imported =
          open === opened &&
          opened !== "`" &&
          a[i + 1] === opened &&
          /(^|[^\w$.])(from|import)\s*\(?\s*$/.test(a[i - 2] ?? "");
        if (!imported) return `${token} changed outside an import`;
        const inPackage = posix.join(posix.dirname(from), token);
        const inCopy = sourceOf.get(posix.join(posix.dirname(to), b[i] ?? ""));
        if (inPackage !== inCopy) return `${token} became ${b[i]}, another module`;
      }
      return null;
    };
    const problems = [...layout]
      .filter(([from]) => from.endsWith(".mjs") && !from.startsWith("vendor/"))
      .flatMap(([from, to]) => {
        const before = readFileSync(join(SRC, from), "utf8").split("\n");
        const after = readFileSync(join(out, to), "utf8").split("\n");
        if (before.length !== after.length)
          return [`${from}: ${before.length} -> ${after.length} lines`];
        return before.flatMap((line, i) => {
          const why = line === after[i] ? null : onlyImportPath(line, after[i] ?? "", from, to);
          return why ? [`${from}:${i + 1}: ${why}`] : [];
        });
      });
    expect(problems).toEqual([]);
  });
});

/** The disagreements over every module sync-core rewrites in the package at `src` (not vendor/). */
function packageDisagreements(src: string): {
  modules: number;
  imports: number;
  problems: string[];
} {
  const modules = filesUnder(src).filter((p) => isCoreModule(p) && !p.startsWith("vendor/"));
  let imports = 0;
  const problems = modules.flatMap((file) => {
    // A TypeScript module is checked as sync-core rewrites it: erased, at the source's offsets.
    const source = readFileSync(join(src, file), "utf8");
    const text = file.endsWith(".ts") ? stripTypes(source, file) : source;
    let parsed: Position[];
    try {
      parsed = parsedImportPositions(text);
    } catch (e) {
      return [`${file}: espree cannot parse it: ${(e as Error).message}`];
    }
    imports += parsed.length;
    return importDisagreements(text, file, parsed);
  });
  return { modules: modules.length, imports, problems };
}

describe("importPositions against a parser", () => {
  // The rewriter reads one line at a time, so a string or template literal that spans lines is
  // invisible from its later lines; espree parses the whole module. Comparing the two over the
  // real package (below) fails the pull request that adds such a line, before a release build
  // could rewrite it.
  it("agrees with the parser on imports in every form the package uses", () => {
    for (const [source, count] of [
      ['import {\n  parseKey,\n  formatKey,\n} from "../keys/keys.mjs";', 1],
      ['import { parseKey }\n  from\n  "../keys/keys.mjs";', 1],
      ['import "../keys/keys.mjs";', 1],
      ['export { parseKey } from "../keys/keys.mjs";\nexport * from "./agent-keys.mjs";', 2],
      ['export * as k from "../keys/keys.mjs";', 1],
      ['/** @import { Chord } from "../keys/keys.mjs" */', 1],
      ["/** @type {import('../keys/modes.mjs').Mode} */\nlet m;", 1],
      ['/**\n * @typedef {import("../keys/keys.mjs").Chord} C\n */', 1],
      ['const m = await import("../page/find.mjs");', 1],
      ["// import order matters: keys before modes\nconst a = 1;", 0],
      ['const s = "import from nowhere";', 0],
    ] as const) {
      expect(importDisagreements(source), source).toEqual([]);
      expect(parsedImportPositions(source), source).toHaveLength(count);
    }
  });

  it("reports an import's words inside a multi-line literal, which sync-core rewrites", () => {
    for (const [source, report] of [
      [
        'const t = `import {\n  a,\n} from "../keys/keys.mjs";\n`;',
        "module.mjs:3: sync-core rewrites ../keys/keys.mjs, which is not an import",
      ],
      [
        "const t = `\nimport { a } from '../text/strings.mjs';\n`;",
        "module.mjs:2: sync-core rewrites ../text/strings.mjs, which is not an import",
      ],
      [
        'const t = `\nawait import("../page/find.mjs")\n`;',
        "module.mjs:2: sync-core rewrites ../page/find.mjs, which is not an import",
      ],
      [
        "const s = \"first line \\\nimport { a } from '../text/strings.mjs'\";",
        "module.mjs:2: sync-core rewrites ../text/strings.mjs, which is not an import",
      ],
      [
        '// was: import { a } from "../keys/keys.mjs";\nconst a = 1;',
        "module.mjs:1: sync-core rewrites ../keys/keys.mjs, which is not an import",
      ],
    ] as const) {
      expect(importDisagreements(source), source).toEqual([report]);
    }
  });

  it("reports an import that sync-core would leave pointing into a folder", () => {
    // Not reachable with today's rewriter; it pins the other half of the comparison.
    expect(importDisagreements('import { a } from "../keys/keys.json";')).toEqual([
      "module.mjs:1: sync-core leaves the import of ../keys/keys.json alone",
    ]);
  });

  // Parsing all 83 modules takes about half a second on an idle machine, and can take longer
  // than vitest's default five seconds under heavy load.
  it("finds no disagreement in the real package", { timeout: 60_000 }, () => {
    const { modules, imports, problems } = packageDisagreements(SRC);
    expect(
      problems,
      "sync-core would change text that is not an import, or leave an import's folder path, in " +
        "the browser's flat copy: keep a path after `from` or `import` only in a real import of " +
        "a .mjs module (reword a comment, or a line of a multi-line string or template)",
    ).toEqual([]);
    expect(modules).toBeGreaterThan(80);
    expect(imports).toBeGreaterThan(250);
  });

  it("names the module and line when a package module has an import inside a template", () => {
    const src = tempDir("vimma-sync-core-oracle-");
    mkdirSync(join(src, "keys"));
    mkdirSync(join(src, "agent"));
    writeFileSync(join(src, "keys/keys.mjs"), "export const a = 1;\n");
    writeFileSync(
      join(src, "agent/zz-scratch.mjs"),
      'import { a } from "../keys/keys.mjs";\nexport const t = `\n} from "../keys/keys.mjs";\n`;\n',
    );
    expect(packageDisagreements(src).problems).toEqual([
      "agent/zz-scratch.mjs:3: sync-core rewrites ../keys/keys.mjs, which is not an import",
    ]);
  });

  // #1246: a TypeScript module's imports are checked on its erased text, the program Firefox gets.
  it("reads a TypeScript module through its erased text, at the source's lines", () => {
    const src = tempDir("vimma-sync-core-oracle-ts-");
    mkdirSync(join(src, "keys"));
    mkdirSync(join(src, "panes"));
    writeFileSync(join(src, "keys/keys.mjs"), "export const a = 1;\n");
    writeFileSync(
      join(src, "panes/zz-typed.ts"),
      [
        'import type { a as A } from "../keys/keys.mjs";',
        'import { a } from "../keys/keys.mjs";',
        "export const n: typeof A = a;",
        'export const t: string = `\n} from "../keys/keys.mjs";\n`;',
        "",
      ].join("\n"),
    );
    writeFileSync(join(src, "panes/zz-typed.d.ts"), "export declare const n: number;\n");
    const { modules, imports, problems } = packageDisagreements(src);
    expect(problems).toEqual([
      "panes/zz-typed.ts:5: sync-core rewrites ../keys/keys.mjs, which is not an import",
    ]);
    expect([modules, imports]).toEqual([2, 1]);
  });
});

// #1246: a core module may be TypeScript. sync-core erases its types (amaro, strip-only) into
// core/<name>.mjs, checks that the erasure only blanked text, and writes core/<name>.d.mts so that
// the browser code's tsc reads the .ts source's types.
describe("TypeScript core modules", () => {
  /** A package tree in a temp dir: path relative to src -> text. */
  const tree = (files: Record<string, string>) => {
    const src = tempDir("vimma-sync-core-ts-");
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(src, posix.dirname(path)), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    return src;
  };

  const TYPED = [
    "/** Keys, typed. */",
    "export type Chord = { key: string; mods: readonly string[] };",
    "export interface Parsed {",
    "  chord: Chord;",
    '  arrow: "→";',
    "}",
    "export function parseKey<T extends string>(text: T, at: number = 0): Chord {",
    "  const key = text.slice(at) as string;",
    "  return { key, mods: [] satisfies string[] };",
    "}",
    "export class Keys {",
    "  declare count: number;",
    "  first(list: Chord[]): Chord | undefined {",
    "    return list[0]!;",
    "  }",
    "}",
    "",
  ].join("\n");

  /**
   * Why `out` is not `source` with some characters blanked, or null. A `;` may stand over the
   * first letter of a line's first word when that word opens a declaration and the rest of the
   * line is blank: the one amaro 2 writes (stripTypes checks where).
   */
  const notBlanked = (source: string, out: string) => {
    if (out.length !== source.length) return `length ${source.length} -> ${out.length}`;
    const declaration = (i: number) =>
      /(^|\n)[ \t]*$/.test(source.slice(0, i)) &&
      /^(export|import|type|interface|function|namespace)\b/.test(source.slice(i)) &&
      /^;[ ]*(\n|$)/.test(out.slice(i));
    for (let i = 0; i < source.length; i++) {
      if (out[i] === ";" && declaration(i)) continue;
      if (out[i] !== source[i] && !(out[i] === " " && source[i] !== "\n")) {
        return `offset ${i}: ${JSON.stringify(source[i])} -> ${JSON.stringify(out[i])}`;
      }
    }
    return null;
  };

  it("flatCore writes keys/keys.ts as keys.mjs, the source with its types blanked", () => {
    const core = flatCore(tree({ "keys/keys.ts": TYPED }));
    expect([...core.keys()]).toEqual(["keys.mjs"]);
    const out = core.get("keys.mjs") ?? "";
    expect(notBlanked(TYPED, out)).toBeNull();
    expect(out.split("\n")).toHaveLength(TYPED.split("\n").length);
    // The types are gone: what is left is JavaScript a parser reads.
    expect(out).not.toMatch(/\btype Chord\b|\binterface\b|: Chord|<T extends|\bsatisfies\b|!;/);
    expect(out).toMatch(/^export function parseKey {3}/m);
    expect(() => espree.parse(out, { ecmaVersion: "latest", sourceType: "module" })).not.toThrow();
  });

  it("stripTypes refuses syntax that is not erasable, naming the file and line", () => {
    for (const [source, line, what] of [
      ["const a = 1;\nexport enum E {\n  A,\n}\n", 2, /enum/],
      ["export class C {\n  constructor(private x: number) {}\n}\n", 2, /parameter properties/],
      ["export const z = 1;\nnamespace N {\n  export const a = 1;\n}\n", 2, /namespace/],
    ] as const) {
      expect(() => stripTypes(source, "keys/keys.ts"), source).toThrow(
        new RegExp(`sync-core: keys/keys\\.ts:${line}:\\d+: .*${what.source}`),
      );
    }
    // A namespace that holds only types erases to nothing but amaro 2's `;`.
    expect(stripTypes("namespace N {\n  export type T = 1;\n}\n", "keys/keys.ts").trim()).toBe(";");
  });

  it("refuses an erasure that does more than blank characters", () => {
    const source = "export const a: number = 1;\nexport const b: string = 'b';\n";
    const amaroLike = (text: string) => text.replace(/: \w+/g, (t) => " ".repeat(t.length));
    // The stub as it should be passes; each fault is refused, with the file and line.
    expect(stripTypes(source, "keys/k.ts", amaroLike)).toBe(amaroLike(source));
    for (const [name, faulty, line] of [
      ["inserts", (t: string) => amaroLike(t).replace("= 1;", "= 1;x"), 1],
      ["appends", (t: string) => `${amaroLike(t)}globalThis.x = 1;\n`, 3],
      ["changes", (t: string) => amaroLike(t).replace("'b'", "'c'"), 2],
      ["reorders", (t: string) => amaroLike(t).replace("const b", "b const"), 2],
      ["joins lines", (t: string) => amaroLike(t).replace(";\n", "; "), 1],
      ["adds a semicolon", (t: string) => amaroLike(t).replace(/a {9}=/, `a;${" ".repeat(8)}=`), 1],
    ] as const) {
      expect(() => stripTypes(source, "keys/k.ts", faulty), name).toThrow(
        new RegExp(`sync-core: keys/k\\.ts:${line}:\\d+: .*not only blank`),
      );
    }
    // Blanking half of a character outside the Basic Multilingual Plane leaves a lone surrogate,
    // which would be written to disk as U+FFFD: a changed character, not a blank.
    const emoji = 'export const e = "\u{1F600}";\n';
    expect(
      () => stripTypes(emoji, "keys/k.ts", (t) => t.replace("\uD83D", " ")),
      "surrogate",
    ).toThrow(/sync-core: keys\/k\.ts:1:\d+: .*not only blank/);
    // amaro itself moves text in some layouts (a return type on its own line before `=>`, a
    // type alias after a line with no semicolon); those are refused too, with a way out.
    for (const [text, line] of [
      ["export const f = (a: number):\n  number => a;\n", 2],
      ["const a = 1\ntype T = number\n[a].join();\n", 2],
    ] as const) {
      expect(() => stripTypes(text, "keys/k.ts"), text).toThrow(
        new RegExp(`sync-core: keys/k\\.ts:${line}:\\d+: .*not only blank`),
      );
    }
    // And through the whole sync, not only the function.
    const src = tree({ "keys/k.ts": source });
    expect(() =>
      syncCore(src, join(tempDir("vimma-sync-core-out-"), "core"), (t) => `${t};`),
    ).toThrow(/not only blank/);
  });

  // amaro 2 writes a `;` over the first character of an erased declaration that opens the module
  // or follows a `}`, so the code around it keeps its statements apart (ADR-027, decision 4).
  const DECLARATIONS = [
    "/* Licence. */",
    "",
    "// What the module is for.",
    'import type { A } from "./a.ts";',
    "",
    "export function run(a: A): void {",
    "  if (a) {",
    "  }",
    "}",
    "",
    "/**",
    " * A run's state.",
    " */",
    "export type State = { a: A };",
    "type Local = number;",
    "interface Shape {",
    "  type: string;",
    "}",
    "export function pick(a: number): number;",
    "export function pick(a: unknown): unknown {",
    "  return a;",
    "}",
    "",
    "// A trailing type.",
    "export interface Tail {",
    "  n: Local;",
    "}",
    "class Broken extends Error {}",
    "type Fault = Broken;",
    "export const shape: Shape | undefined = undefined;",
    "",
  ].join("\n");

  it("accepts the semicolon amaro writes over a declaration that opens the module or follows a brace", () => {
    const out = stripTypes(DECLARATIONS, "keys/k.ts");
    // The declarations that open the module or follow a `}` (through comments, and through the
    // `;` of the declaration before) start with `;`, and the rest is the source with blanks.
    const semicolons = out
      .split("\n")
      .map((line, i) => (line.startsWith(";") ? i + 1 : 0))
      .filter((n) => n > 0);
    expect(semicolons).toEqual([4, 14, 15, 16, 19, 25, 29]);
    expect(notBlanked(DECLARATIONS, out.replace(/^;/gm, " "))).toBeNull();
    expect(out).toMatch(/^export function run\(a {3}\) {6} \{$/m);
    expect(() => espree.parse(out, { ecmaVersion: "latest", sourceType: "module" })).not.toThrow();
    // A mochitest is a script: after its `"use strict";` the `;` ends no directive.
    const script = '/* Licence. */\n\n"use strict";\n\ntype Step = string;\nlet step;\n';
    expect(stripTypes(script, "head.ts")).toBe(
      '/* Licence. */\n\n"use strict";\n\n;                  \nlet step;\n',
    );
  });

  it("refuses a semicolon where amaro writes none, and any other character in its place", () => {
    // The layout amaro writes it in, which passes; each case below differs from it in one way.
    const good = (t: string) => t.replace("type T = 1;", ";          ");
    expect(stripTypes("{\n}\ntype T = 1;\n", "keys/k.ts", good)).toBe("{\n}\n;          \n");
    for (const [name, source, faulty] of [
      ["after a line ending in `)`", "f()\ntype T = 1;\n", "f()\n;          \n"],
      ["after a statement's `;`", "f();\ntype T = 1;\n", "f();\n;          \n"],
      ["after a `{`", "if (a) {\n  type T = 1;\n}\n", "if (a) {\n  ;          \n}\n"],
      [
        "after a comment that ends a line of code",
        "f() // }\ntype T = 1;\n",
        "f() // }\n;          \n",
      ],
      [
        "after a block comment beside code",
        "f() /* } */\ntype T = 1;\n",
        "f() /* } */\n;          \n",
      ],
      [
        "after a `}` in a template's substitution",
        "`\n${a}\ntype T = 1;\n`;\n",
        "`\n${a}\n;          \n`;\n",
      ],
      ["after a `}` in a template's text", "`a}\ntype T = 1;\n`;\n", "`a}\n;          \n`;\n"],
      [
        "after a line with a string that ends in `}`",
        "x = '{' + {}\ntype T = 1;\n",
        "x = '{' + {}\n;          \n",
      ],
      [
        "after a block comment with code after its end",
        "{\n}\n/* a */ if (b) // */\ntype T = 1;\n",
        "{\n}\n/* a */ if (b) // */\n;          \n",
      ],
      [
        "after a `/*` in a template taken for a comment",
        "`\n}\n/* `;\nif (b) /*\n} */\ntype\n(g)();\n",
        "`\n}\n/* `;\nif (b) /*\n} */\n;   \n(g)();\n",
      ],
      [
        "after a comment hidden by a U+2028",
        "f();\u2028if (b) // }\ntype\n(g)();\n",
        "f();\u2028if (b) // }\n;   \n(g)();\n",
      ],
      [
        "after a comment hidden by a CR",
        "f();\rif (b) // }\ntype\n(g)();\n",
        "f();\rif (b) // }\n;   \n(g)();\n",
      ],
      [
        "after a `}` the stripper uncovered",
        "const k = a || {} ||\n  type\n  (g);\n",
        "const k = a || {}   \n  ;   \n  (g);\n",
      ],
      [
        "after a `}` above a line the stripper blanked",
        "x = {}\n||\ntype\n(g);\n",
        "x = {}\n  \n;   \n(g);\n",
      ],
      ["after a `}` at the end of code", "{\n}\n} type T = 1;\n", "{\n}\n} ;          \n"],
      [
        "after a directive that is not first",
        'f();\n"use strict";\ntype T = 1;\n',
        'f();\n"use strict";\n;          \n',
      ],
      ["over a declaration's second letter", "{\n}\ntype T = 1;\n", "{\n}\n ;         \n"],
      ["over the indentation", "{\n}\n  type T = 1;\n", "{\n}\n;            \n"],
      ["over a word that opens no declaration", "{\n}\nfoo();\n", "{\n}\n;     \n"],
      ["over `export` inside a word", "{\n}\nexported();\n", "{\n}\n;          \n"],
      ["over a `}`", "{\n}\n", "{\n;\n"],
      ["with code after it on its line", "{\n}\ntype T = 1; f();\n", "{\n}\n;           f();\n"],
      [
        "with a comment after it on its line",
        "{\n}\ntype T = 1; // T\n",
        "{\n}\n;           // T\n",
      ],
      ["after code on its line", "{\n} type T = 1;\n", "{\n} ;          \n"],
      ["twice over one declaration", "{\n}\ntype T = 1;\n", "{\n}\n;;         \n"],
      [
        "over a member of an erased interface",
        "{\n}\ninterface I {\n  type: 1;\n}\n",
        "{\n}\n;            \n  ;       \n \n",
      ],
      [
        "after a `;` that is not the declaration before",
        "{\n}\n;\ntype T = 1;\n",
        "{\n}\n;\n;          \n",
      ],
      ["a `,` in its place", "{\n}\ntype T = 1;\n", "{\n}\n,          \n"],
      ["a `(` in its place", "{\n}\ntype T = 1;\n", "{\n}\n(          \n"],
    ] as const) {
      expect(faulty, name).toHaveLength(source.length);
      // Refused at the added character: the first that is neither the source's nor a blank,
      // but past the interface's own `;`, which the check takes.
      let at = name === "over a member of an erased interface" ? faulty.indexOf("  ;") + 2 : 0;
      while (faulty[at] === source[at] || (faulty[at] === " " && source[at] !== "\n")) at++;
      const before = source.slice(0, at);
      const where = `${before.split("\n").length}:${at - before.lastIndexOf("\n")}`;
      expect(() => stripTypes(source, "keys/k.ts", () => faulty), name).toThrow(
        new RegExp(`sync-core: keys/k\\.ts:${where}: .*not only blank`),
      );
    }
    // amaro 2 also writes a `;` after a line that does not end in `;` or `}` and at the top of a
    // function body; those layouts are refused, with a way out.
    for (const [source, line] of [
      ["const a = 1\ntype T = number\n[a].join();\n", 2],
      ["export function f(): number {\n  type T = number;\n  return 1;\n}\n", 2],
      ['type T = number;\n"use strict";\nx = 1;\n', 1],
      ["export function f() {\n}\ntype T = number; // T\n", 3],
    ] as const) {
      expect(() => stripTypes(source, "keys/k.ts"), source).toThrow(
        new RegExp(`sync-core: keys/k\\.ts:${line}:\\d+: .*not only blank.*own line`),
      );
    }
  });

  it("points .ts imports at the flat .mjs, in .ts and .mjs modules alike", () => {
    const src = tree({
      "keys/x.ts": "export const x: number = 1;\nexport type X = number;\n",
      "page/y.ts": "export const y = 2;\n",
      "agent/z.ts": [
        'import type { X } from "../keys/x.ts";',
        'import { x } from "../keys/x.ts";',
        'import { y } from "../page/y.ts";',
        "export const z: X = x + y;",
        'export const later = () => import("../keys/x.ts");',
        "",
      ].join("\n"),
      "agent/w.mjs": [
        '/** @import { X } from "../keys/x.ts" */',
        'import { z } from "./z.ts";',
        '/** @type {import("../page/y.ts").y} */',
        "export const w = z;",
        "",
      ].join("\n"),
    });
    const core = flatCore(src);
    expect(core.get("z.mjs")?.split("\n")).toEqual([
      // The type-only import is erased whole: no import of x.mjs is left for it, only the `;`
      // amaro 2 writes over the first letter of a declaration that opens the module.
      ";".padEnd('import type { X } from "../keys/x.ts";'.length),
      'import { x } from "./x.mjs";',
      'import { y } from "./y.mjs";',
      "export const z    = x + y;",
      'export const later = () => import("./x.mjs");',
      "",
    ]);
    expect(core.get("w.mjs")?.split("\n")).toEqual([
      '/** @import { X } from "./x.mjs" */',
      'import { z } from "./z.mjs";',
      '/** @type {import("./y.mjs").y} */',
      "export const w = z;",
      "",
    ]);
  });

  it("still refuses a relative path that is not an import, and a computed import(), in a .ts module", () => {
    for (const [source, line, why] of [
      [
        'export const a: number = 1;\nexport const p: string = "../keys/x.ts";\n',
        2,
        /not an import/,
      ],
      ["type T = string;\nexport const m = (n: T) => import(n);\n", 2, /dynamic import\(\)/],
    ] as const) {
      const src = tree({ "keys/x.ts": "export const x = 1;\n", "agent/a.ts": source });
      expect(() => flatCore(src), source).toThrow(
        new RegExp(`sync-core: agent/a\\.ts:${line}: .*${why.source}`),
      );
    }
  });

  it("coreLayout puts a .ts module at core/<name>.mjs and refuses a .mjs of the same name", () => {
    expect(Object.fromEntries(coreLayout(["keys/keys.ts", "page/find.mjs"]))).toEqual({
      "keys/keys.ts": "keys.mjs",
      "page/find.mjs": "find.mjs",
    });
    expect(() => coreLayout(["keys/x.mjs", "page/x.ts"])).toThrow(
      /keys\/x\.mjs and page\/x\.ts both become core\/x\.mjs/,
    );
    // A hand-written declaration where a .ts module's shim goes is refused too.
    expect(() => coreLayout(["keys/x.ts", "page/x.d.mts"])).toThrow(/core\/x\.d\.mts/);
  });

  it("refuses a TypeScript file under vendor/, which would be copied without erasure", () => {
    expect(() => flatCore(tree({ "vendor/lib/lib.ts": "export const v: number = 1;\n" }))).toThrow(
      /sync-core: vendor\/lib\/lib\.ts: .*vendor/,
    );
  });

  it("flatCore skips declaration files and tests written in TypeScript", () => {
    const core = flatCore(
      tree({
        "keys/keys.ts": "export const k = 1;\n",
        "keys/keys.test.ts": "export {};\n",
        "keys/types.d.ts": "export type T = 1;\n",
      }),
    );
    expect([...core.keys()]).toEqual(["keys.mjs"]);
  });

  it("syncCore writes a .d.mts beside each .ts module that re-exports its source, none for .mjs", () => {
    const src = tree({
      "keys/keys.ts": "export const k: number = 1;\n",
      "page/find.mjs": "export const f = 1;\n",
    });
    const to = join(tempDir("vimma-sync-core-out-"), "src/browser/vimma/core");
    expect(syncCore(src, to).sort()).toEqual(["find.mjs", "keys.d.mts", "keys.mjs"]);
    expect(filesUnder(to)).toEqual(["find.mjs", "keys.d.mts", "keys.mjs"]);
    const shim = readFileSync(join(to, "keys.d.mts"), "utf8");
    // The MPL header, since `surfer license-check` reads every file under src/; then one line, as
    // ADR-027 (decision 7) describes it.
    expect(shim.startsWith(MPL_HEADER)).toBe(true);
    const target = /^export \* from "([^"]+)";\n$/.exec(shim.slice(MPL_HEADER.length))?.[1] ?? "";
    expect(target).toMatch(/^\.\.\/.*\/keys\/keys\.ts$/);
    expect(posix.join(to.split(sep).join("/"), target)).toBe(
      join(src, "keys/keys.ts").split(sep).join("/"),
    );
  });

  it("refuses a default export in a .ts module, which the shim cannot pass on", () => {
    for (const source of [
      "export default function f(): void {}\n",
      "const a: number = 1;\nexport { a as default };\n",
      'export { default } from "../page/b.mjs";\n',
      'export { x, default as y } from "../page/b.mjs";\n',
    ]) {
      const src = tree({
        "keys/keys.ts": source,
        "page/b.mjs": "export default 1;\nexport const x = 2;\n",
      });
      expect(() => syncCore(src, tempDir("vimma-sync-core-out-")), source).toThrow(
        /sync-core: keys\/keys\.ts:\d+: .*default export.*export \*/,
      );
    }
    // A name that only starts with "default" is not one.
    const src = tree({ "keys/keys.ts": "const defaults = 1;\nexport { defaults };\n" });
    expect(() => syncCore(src, tempDir("vimma-sync-core-out-"))).not.toThrow();
  });

  it("gives the program Node runs: amaro and node:module erase a module alike", async () => {
    // Firefox loads sync-core's erasure (amaro); tools and Vitest load core through Node's and
    // Vite's. Erasable syntax has one meaning, so the programs must be equal, but for the empty
    // statements amaro 2 writes where a declaration was (Node 22's amaro, 1.x, writes none).
    const { stripTypeScriptTypes } = await import("node:module");
    const ast = (code: string) =>
      JSON.parse(
        JSON.stringify(
          espree.parse(code, { ecmaVersion: "latest", sourceType: "module" }),
          (k, v: unknown) =>
            k === "start" || k === "end" || k === "loc" || k === "range"
              ? undefined
              : Array.isArray(v)
                ? v.filter((n: { type?: unknown }) => n?.type !== "EmptyStatement")
                : v,
        ),
      );
    expect(ast(stripTypes(TYPED, "keys/keys.ts"))).toEqual(
      ast(stripTypeScriptTypes(TYPED, { mode: "strip" })),
    );
  });

  it("emits a flat copy that Node imports, module by module", { timeout: 120_000 }, async () => {
    // The real package with one TypeScript module added: every module of the copy is plain
    // JavaScript that loads (core is pure, so Node runs what Firefox runs).
    const src = tempDir("vimma-sync-core-real-");
    cpSync(SRC, src, { recursive: true });
    writeFileSync(
      join(src, "keys/zz-typed-pilot.ts"),
      'import { parseKey } from "./keys.ts";\nexport const pilot = (s: string): unknown => parseKey(s);\n',
    );
    const out = tempDir("vimma-sync-core-real-out-");
    syncCore(src, out);
    const modules = filesUnder(out).filter((p) => p.endsWith(".mjs"));
    expect(modules).toContain("zz-typed-pilot.mjs");
    const failed: string[] = [];
    for (const p of modules) {
      try {
        await import(pathToFileURL(join(out, p)).href);
      } catch (e) {
        failed.push(`${p}: ${(e as Error).message}`);
      }
    }
    expect(failed).toEqual([]);
    const pilot = await import(pathToFileURL(join(out, "zz-typed-pilot.mjs")).href);
    expect(pilot.pilot("a")).toBeTruthy();
  });
});
