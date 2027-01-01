import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tempDir } from "./temp-dir.ts";
import { TEXT_TOKENS } from "../../packages/vimma-core/src/config/theme.ts";
import { TAB_COLORS } from "../../packages/vimma-core/src/config/tab-rules.ts";
import { WORKSPACE_COLOR_TOKENS } from "../../packages/vimma-core/src/ui/statusbar.ts";

// Spec docs/specs/m7-a11y.md: Vimma's chrome CSS draws text only in tokens whose contrast
// packages/vimma-core/test/a11y.test.ts checks, dims nothing with opacity (which would undo
// that check), and moves nothing (prefers-reduced-motion then has nothing to turn off).

const cssDir = new URL("../../src/browser/themes/shared/vimma/", import.meta.url);
const uiDir = new URL("../../src/browser/base/content/vimma/", import.meta.url);
const sheets = readdirSync(cssDir)
  .filter((f) => f.endsWith(".css"))
  .map((f) => ({ name: f, text: readFileSync(new URL(f, cssDir), "utf8") }));

/** The modules of one folder, by file name: .mjs, or .mts (docs/specs/browser-typescript.md). */
const modulesIn = (dir: URL) =>
  readdirSync(dir).filter((x) => /\.m[jt]s$/.test(x) && !x.endsWith(".d.mts"));

/** Text tokens picked for contrast against their own background (hint labels and their typed
 * letters, mode badges, a destructive button); theme.ts warns when a user's colour falls short. */
const TEXT_ON = /^--vimma-(hint|hint-typed|error|mode-[a-z]+)-fg$/;

/** @param css  the declarations, comments dropped */
const declarations = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+);/g)].map(
    (m) => ({ property: m[1] ?? "", value: (m[2] ?? "").trim() }),
  );

/**
 * One declaration with the selector it applies to, the `@media` queries around it and any other
 * block at-rules around it (`@supports`, `@layer`, …). The property is lower case without a
 * vendor prefix, as Firefox reads `-webkit-transition` too.
 */
type CssRule = { selector: string; media: string[]; at: string[]; property: string; value: string };

/** Splits a selector list at its top-level commas (not those inside `:is(a, b)`). */
function splitSelectors(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth--;
    else if (c === "," && depth === 0) {
      parts.push(list.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(list.slice(start));
  return parts.map((p) => p.trim().replace(/\s+/g, " ")).filter(Boolean);
}

/**
 * Every declaration of a sheet, nesting resolved: `.a { &[x] { … } }` is `.a[x]`, `.a { .b { … } }`
 * is `.a .b`, and an at-rule inside a rule applies to that rule's selectors. Strings and `url()`
 * contents are blanked first, so a brace or a semicolon in them changes nothing. Throws on
 * unbalanced braces and on a declaration outside any rule, which a misread would produce.
 */
function rules(css: string): CssRule[] {
  const text = css
    // One pass in source order, so a "/*" inside a string opens no comment.
    .replace(/\/\*[\s\S]*?\*\/|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (m) =>
      m.startsWith("/*") ? "" : '""',
    )
    .replace(/url\([^)]*\)/gi, "url()");
  type Frame = { selectors: string[] | null; media: string[]; at: string[] };
  const stack: Frame[] = [{ selectors: null, media: [], at: [] }];
  const out: CssRule[] = [];
  let start = 0;
  const declare = (chunk: string) => {
    if (!chunk.trim()) return;
    const top = stack[stack.length - 1] as Frame;
    const m = /^\s*([a-zA-Z-]+)\s*:\s*([\s\S]+?)\s*$/.exec(chunk);
    if (!m) throw new Error(`not a declaration: ${chunk.trim()}`);
    if (!top.selectors) throw new Error(`a declaration outside a rule: ${chunk.trim()}`);
    const property = (m[1] ?? "").toLowerCase().replace(/^-(webkit|moz)-/, "");
    const value = (m[2] ?? "").replace(/\s+/g, " ");
    for (const selector of top.selectors) {
      out.push({ selector, media: top.media, at: top.at, property, value });
    }
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      const prelude = text.slice(start, i).trim().replace(/\s+/g, " ");
      const top = stack[stack.length - 1] as Frame;
      if (/^@media\b/i.test(prelude)) {
        stack.push({ ...top, media: [...top.media, prelude] });
      } else if (prelude.startsWith("@")) {
        stack.push({ ...top, at: [...top.at, prelude] });
      } else {
        const own = splitSelectors(prelude);
        const selectors = top.selectors
          ? top.selectors.flatMap((parent) =>
              own.map((part) =>
                part.includes("&") ? part.replaceAll("&", parent) : `${parent} ${part}`,
              ),
            )
          : own;
        stack.push({ ...top, selectors });
      }
      start = i + 1;
    } else if (c === ";") {
      // `@import …;` and the like are statements, not declarations.
      if (!text.slice(start, i).trim().startsWith("@")) declare(text.slice(start, i));
      start = i + 1;
    } else if (c === "}") {
      declare(text.slice(start, i));
      if (stack.length === 1) throw new Error("a closing brace without its opening one");
      stack.pop();
      start = i + 1;
    }
  }
  if (stack.length !== 1) throw new Error("an opening brace without its closing one");
  return out;
}

/** The status bar's load line (docs/specs/statusbar-load-progress.md): an element without text. */
const isLoadLine = (selector: string) =>
  /^\.vimma-sb-progress(\[[^\]]*\]|:[a-z-]+)*$/.test(selector);

/** Exactly `@media (prefers-reduced-motion: reduce)`, and no other query around it. */
const onlyReducedMotion = (media: string[]) =>
  media.length === 1 &&
  /^@media \(\s*prefers-reduced-motion\s*:\s*reduce\s*\)$/i.test(media[0] ?? "");

/**
 * docs/specs/m7-a11y.md behaviour 5 (since changed): a transition or an animation only when a
 * rule under exactly `@media (prefers-reduced-motion: reduce)` in the same sheet, in no other
 * at-rule, sets that property to `none !important` for the same selector, and only without
 * `!important` of its own (which the cancel could not beat); opacity below 1 only as the load
 * line's fade (a `transition` naming opacity, with no `transition-property` to narrow it),
 * turned off the same way; never smooth scrolling. Returns each declaration that breaks it.
 */
function motionProblems(css: string): string[] {
  const all = rules(css);
  const reduced = (r: CssRule) => onlyReducedMotion(r.media) && r.at.length === 0;
  const cancels = (selector: string, family: string) =>
    all.some(
      (r) =>
        reduced(r) &&
        r.selector === selector &&
        r.property === family &&
        /^none\s*!\s*important$/i.test(r.value),
    );
  const problems: string[] = [];
  for (const r of all) {
    const { selector, property, value } = r;
    const motion = /^(transition|animation)(-|$)/.exec(property);
    if (motion) {
      const family = motion[1] as string;
      const still =
        /^none(\s*!important)?$/i.test(value) ||
        (/-duration$/.test(property) && /^0m?s$/i.test(value));
      if (still) continue;
      if (reduced(r) || /!\s*important/i.test(value) || !cancels(selector, family)) {
        problems.push(`${selector}: ${property}: ${value}`);
      }
    } else if (property === "opacity" && !/^1(\.0*)?$/.test(value)) {
      const rest = all.filter((o) => o.selector === selector && !reduced(o));
      // The last `transition` of the selector is the one that applies.
      const last = rest.filter((o) => o.property === "transition").at(-1);
      const fade =
        !!last &&
        /\bopacity\b/i.test(last.value) &&
        !rest.some((o) => o.property === "transition-property");
      if (!isLoadLine(selector) || !fade || !cancels(selector, "transition")) {
        problems.push(`${selector}: opacity: ${value}`);
      }
    } else if (property === "scroll-behavior" && /\bsmooth\b/i.test(value)) {
      problems.push(`${selector}: scroll-behavior: ${value}`);
    }
  }
  return problems;
}

describe("chrome CSS", () => {
  it("has sheets to check", () => {
    expect(sheets.length).toBeGreaterThan(5);
  });

  it("draws text only in tokens whose contrast is checked", () => {
    const allowed = new Set(TEXT_TOKENS);
    for (const { name, text } of sheets) {
      for (const { property, value } of declarations(text)) {
        if (property !== "color") continue;
        const token = /var\((--vimma-[a-z0-9-]+)/.exec(value)?.[1];
        if (!token) continue;
        expect(allowed.has(token) || TEXT_ON.test(token), `${name}: color: ${value}`).toBe(true);
      }
    }
  });

  it("points Firefox's text colour tokens only at tokens whose contrast is checked", () => {
    // firefox-*.css theme Firefox's surfaces through its own tokens (--text-color,
    // --panel-text-color, --link-color, ...): what they draw in is text too.
    const allowed = new Set(TEXT_TOKENS);
    const textToken = /^--[a-z-]*(text-color|link-color|icon-color|icon-fill)[a-z-]*$/;
    let checked = 0;
    for (const { name, text } of sheets) {
      for (const { property, value } of declarations(text)) {
        if (!textToken.test(property)) continue;
        const token = /^var\((--vimma-[a-z0-9-]+)\)/.exec(value)?.[1];
        if (!token) continue;
        checked++;
        expect(allowed.has(token) || TEXT_ON.test(token), `${name}: ${property}: ${value}`).toBe(
          true,
        );
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("never dims text with opacity", () => {
    // The opacity the load line fades with is checked by motionProblems, below.
    for (const { name, text } of sheets) {
      for (const { selector, property, value } of rules(text)) {
        if (property !== "opacity" || isLoadLine(selector)) continue;
        expect(value, `${name}: ${selector}: opacity: ${value}`).toBe("1");
      }
    }
  });

  it("animates only what a prefers-reduced-motion rule in the same sheet turns off, never scrolls smoothly", () => {
    for (const { name, text } of sheets) {
      expect(motionProblems(text), name).toEqual([]);
    }
  });

  // docs/specs/m7-a11y.md behaviour 5 (since changed): the narrowed rule, on sheets made up here.
  describe("motionProblems", () => {
    const cancelled = (selector: string, property = "transition") =>
      `@media (prefers-reduced-motion: reduce) { ${selector} { ${property}: none !important; } }`;

    it("reports a transition or an animation that nothing turns off", () => {
      expect(motionProblems(".a { transition: width 1s; }")).toEqual([".a: transition: width 1s"]);
      expect(motionProblems(".a { animation: spin 1s; }")).toEqual([".a: animation: spin 1s"]);
      expect(motionProblems(".a { transition-duration: 1s; }")).toEqual([
        ".a: transition-duration: 1s",
      ]);
    });

    it("accepts one a reduced-motion rule turns off for the same selector", () => {
      expect(motionProblems(`.a { transition: width 1s; } ${cancelled(".a")}`)).toEqual([]);
      expect(motionProblems(`.a { animation: spin 1s; } ${cancelled(".a", "animation")}`)).toEqual(
        [],
      );
      expect(motionProblems(`.a { transition: width 1s; } ${cancelled(".b, .a")}`)).toEqual([]);
      expect(motionProblems(".a { transition: none; }")).toEqual([]);
    });

    // Firefox reads -webkit-transition as transition: the unprefixed cancel turns it off.
    it("reads a vendor prefix as the property itself", () => {
      expect(motionProblems(`.a { -webkit-transition: width 1s; } ${cancelled(".a")}`)).toEqual([]);
    });

    it("reads nested rules as the selectors they resolve to", () => {
      const nested = `.a { transition: width 1s; &[x] { transition: opacity 1s; }
        @media (prefers-reduced-motion: reduce) { transition: none !important; } }`;
      expect(motionProblems(nested)).toEqual([".a[x]: transition: opacity 1s"]);
      expect(motionProblems(`${nested} ${cancelled(".a[x]")}`)).toEqual([]);
    });

    it("does not count another selector, property, sheet section or media query", () => {
      expect(motionProblems(`.a { transition: width 1s; } ${cancelled(".b")}`)).toHaveLength(1);
      expect(
        motionProblems(`.a { transition: width 1s; } ${cancelled(".a", "animation")}`),
      ).toHaveLength(1);
      expect(
        motionProblems(
          ".a { transition: width 1s; } @media (min-width: 1px) { .a { transition: none; } }",
        ),
      ).toHaveLength(1);
      // Motion inside the reduced-motion query is motion still.
      expect(
        motionProblems(`.a { transition: width 1s; } @media (prefers-reduced-motion: reduce) {
          .a { transition: width 2s; } }`),
      ).toEqual([".a: transition: width 1s", ".a: transition: width 2s"]);
      // A cancelling rule outside the media query is no cancel.
      expect(motionProblems(".a { transition: width 1s; } .a { transition: none; }")).toHaveLength(
        1,
      );
    });

    // Each a way round the rule that a looser reading would let through.
    it.each([
      ["a vendor prefix", ".a { -webkit-transition: width 1s; }"],
      ["a -moz- animation", ".a { -moz-animation: spin 1s; }"],
      ["upper case", ".a { TRANSITION: width 1s; }"],
      ["a list that starts with none", ".a { animation: none, spin 1s; }"],
      [
        "a cancel that is a list",
        `.a { animation: spin 1s; } @media (prefers-reduced-motion: reduce) {
          .a { animation: none, spin 2s !important; } }`,
      ],
      [
        "a negated query",
        `.a { transition: width 1s; } @media not (prefers-reduced-motion: reduce) {
          .a { transition: none !important; } }`,
      ],
      [
        "a query with more conditions",
        `.a { transition: width 1s; } @media print and (prefers-reduced-motion: reduce) {
          .a { transition: none !important; } }`,
      ],
      [
        "a cancel without !important",
        `.a { transition: width 1s; } @media (prefers-reduced-motion: reduce) {
          .a { transition: none; } }`,
      ],
      ["motion with !important", `.a { transition: width 1s !important; } ${cancelled(".a")}`],
      [
        "a cancel inside @supports",
        `.a { transition: width 1s; } @supports (display: nope) { ${cancelled(".a")} }`,
      ],
      ["a cancel inside @layer", `.a { transition: width 1s; } @layer x { ${cancelled(".a")} }`],
      ["a brace in a string", '.a { content: "}"; transition: width 1s; }'],
      ["a semicolon in a url", ".a { background: url(data:a;b); transition: width 1s; }"],
      [
        "a fade whose transition leaves opacity out",
        `.vimma-sb-progress { opacity: 0.2; transition: all 1s; transition-property: width; }
          ${cancelled(".vimma-sb-progress")}`,
      ],
      [
        "a comment opened inside a string",
        '.a { content: "/*"; transition: width 1s; } .b { content: "*/"; }',
      ],
      ["motion with ! important", `.a { transition: width 1s ! important; } ${cancelled(".a")}`],
      [
        "a fade whose last transition leaves opacity out",
        `.vimma-sb-progress { opacity: 0; transition: opacity 1s; transition: width 1s; }
          ${cancelled(".vimma-sb-progress")}`,
      ],
      ["smooth scrolling with !important", ".a { scroll-behavior: smooth !important; }"],
      ["smooth scrolling in upper case", ".a { SCROLL-BEHAVIOR: Smooth; }"],
    ])("still reports %s", (_name, css) => {
      expect(motionProblems(css)).not.toEqual([]);
    });

    it("allows opacity only as the load line's fade, turned off under reduced motion", () => {
      const line = ".vimma-sb-progress[state=done]";
      expect(
        motionProblems(`${line} { opacity: 0; transition: opacity 1s; } ${cancelled(line)}`),
      ).toEqual([]);
      // Not a fade: no transition that reduced motion turns off.
      expect(motionProblems(`${line} { opacity: 0; }`)).toEqual([`${line}: opacity: 0`]);
      // Any other element may carry text: opacity there is never allowed.
      expect(
        motionProblems(`.label { opacity: 0.5; transition: opacity 1s; } ${cancelled(".label")}`),
      ).toEqual([".label: opacity: 0.5"]);
      expect(motionProblems(".a { opacity: 1; }")).toEqual([]);
    });
  });

  it("scrolls the UI's lists without smooth scrolling", () => {
    for (const sub of ["ui", "about", "start"]) {
      const dir = new URL(`${sub}/`, uiDir);
      for (const f of modulesIn(dir)) {
        expect(readFileSync(new URL(f, dir), "utf8"), f).not.toMatch(/behavior:\s*["']smooth/);
      }
    }
  });

  // docs/specs/browser-typescript.md: a module written as .mts is read as its source.
  // docs/specs/tab-colors.md, behaviours 4 to 7: each name draws a tab's number and name in the
  // text token a workspace of that colour takes, and a sleeping tab's name stays muted.
  it("colours a tab's number and name in the tab line and the side panel by its data-color", () => {
    const tokens = WORKSPACE_COLOR_TOKENS as Record<string, string>;
    const surfaces = [
      { sheet: "tabline.css", parts: [".vimma-tabline-number", ".vimma-tabline-name"] },
      { sheet: "side-panel.css", parts: [".vimma-panel-number", ".vimma-panel-title"] },
    ];
    for (const { sheet, parts } of surfaces) {
      // rules() blanks strings, the attribute's quoted value among them: unquoted first.
      const text = sheets.find((s) => s.name === sheet)?.text ?? "";
      const all = rules(text.replace(/\[data-color="([a-z]*)"\]/g, "[data-color=$1]"));
      for (const c of TAB_COLORS) {
        for (const part of parts) {
          const hit = all.filter(
            (r) =>
              r.property === "color" &&
              r.media.length === 0 &&
              r.selector.includes(`[data-color=${c}]`) &&
              r.selector.includes(part),
          );
          expect(
            hit.map((r) => r.value),
            `${sheet}: ${c} ${part}`,
          ).toEqual([`var(${tokens[c]})`]);
        }
      }
      // The attribute takes no value outside the nine names.
      const named = new Set(TAB_COLORS.map((c) => `[data-color=${c}]`));
      for (const r of all) {
        for (const m of r.selector.matchAll(/\[data-color[^\]]*\]/g)) {
          expect(named.has(m[0]), `${sheet}: ${r.selector}`).toBe(true);
        }
      }
    }
  });

  it("reads a folder's .mjs and .mts modules, not a .d.mts", () => {
    const dir = tempDir("vimma-chrome-css-");
    for (const f of ["a.mjs", "b.mts", "c.d.mts", "d.html"]) writeFileSync(join(dir, f), "");
    expect(modulesIn(pathToFileURL(`${dir}/`)).sort()).toEqual(["a.mjs", "b.mts"]);
  });
});
