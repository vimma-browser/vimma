import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { tempDir } from "./temp-dir.ts";
import { TEXT_TOKENS } from "../../packages/vimma-core/src/config/theme.ts";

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

/** Text tokens picked for contrast against their own background (hint labels, mode badges, a
 * destructive button). */
const TEXT_ON = /^--vimma-(hint|error|mode-[a-z]+)-fg$/;

/** @param css  the declarations, comments dropped */
const declarations = (css: string) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(?:^|[;{\s])([a-z-]+)\s*:\s*([^;{}]+);/g)].map(
    (m) => ({ property: m[1] ?? "", value: (m[2] ?? "").trim() }),
  );

/** One declaration with the selector it applies to and the media queries around it. */
type CssRule = { selector: string; media: string[]; property: string; value: string };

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
 * is `.a .b`, and a `@media` inside a rule applies to that rule's selectors.
 */
function rules(css: string): CssRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  type Frame = { selectors: string[] | null; media: string[] };
  const stack: Frame[] = [{ selectors: null, media: [] }];
  const out: CssRule[] = [];
  let start = 0;
  const declare = (chunk: string) => {
    const top = stack[stack.length - 1] as Frame;
    const m = /^\s*([a-z-]+)\s*:\s*([\s\S]+?)\s*$/.exec(chunk);
    if (!m || !top.selectors) return;
    const value = (m[2] ?? "").replace(/\s+/g, " ");
    for (const selector of top.selectors) {
      out.push({ selector, media: top.media, property: m[1] ?? "", value });
    }
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") {
      const prelude = text.slice(start, i).trim().replace(/\s+/g, " ");
      const top = stack[stack.length - 1] as Frame;
      if (prelude.startsWith("@media")) {
        stack.push({ selectors: top.selectors, media: [...top.media, prelude] });
      } else if (prelude.startsWith("@")) {
        stack.push({ selectors: top.selectors, media: top.media });
      } else {
        const own = splitSelectors(prelude);
        const selectors = top.selectors
          ? top.selectors.flatMap((parent) =>
              own.map((part) =>
                part.includes("&") ? part.replaceAll("&", parent) : `${parent} ${part}`,
              ),
            )
          : own;
        stack.push({ selectors, media: top.media });
      }
      start = i + 1;
    } else if (c === ";") {
      declare(text.slice(start, i));
      start = i + 1;
    } else if (c === "}") {
      declare(text.slice(start, i));
      if (stack.length > 1) stack.pop();
      start = i + 1;
    }
  }
  return out;
}

/** The status bar's load line (docs/specs/statusbar-load-progress.md): an element without text. */
const isLoadLine = (selector: string) =>
  /^\.vimma-sb-progress(\[[^\]]*\]|:[a-z-]+)*$/.test(selector);

const reducedMotion = (media: string[]) =>
  media.some((q) => /prefers-reduced-motion\s*:\s*reduce/.test(q));

/**
 * docs/specs/m7-a11y.md behaviour 5 (since changed): a transition or an animation only when a
 * `@media (prefers-reduced-motion: reduce)` rule in the same sheet sets that property to `none`
 * for the same selector; opacity below 1 only as the load line's fade, so turned off the same way.
 * Returns each declaration that breaks it.
 */
function motionProblems(css: string): string[] {
  const all = rules(css);
  const cancels = (selector: string, family: string) =>
    all.some(
      (r) =>
        reducedMotion(r.media) &&
        r.selector === selector &&
        r.property === family &&
        /^none\b/.test(r.value),
    );
  const problems: string[] = [];
  for (const { selector, property, value } of all) {
    const motion = /^(transition|animation)(-|$)/.exec(property);
    if (motion) {
      const family = motion[1] as string;
      const still = /^none\b/.test(value) || (/-duration$/.test(property) && /^0m?s$/.test(value));
      if (!still && !cancels(selector, family)) problems.push(`${selector}: ${property}: ${value}`);
    } else if (property === "opacity" && value !== "1") {
      const fade = all.some(
        (r) =>
          r.selector === selector &&
          !reducedMotion(r.media) &&
          /^transition(-property)?$/.test(r.property) &&
          /\b(opacity|all)\b/.test(r.value),
      );
      if (!isLoadLine(selector) || !fade || !cancels(selector, "transition")) {
        problems.push(`${selector}: opacity: ${value}`);
      }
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

  it("animates only what a prefers-reduced-motion rule in the same sheet turns off", () => {
    for (const { name, text } of sheets) {
      expect(motionProblems(text), name).toEqual([]);
      for (const { property, value } of declarations(text)) {
        if (property === "scroll-behavior") expect(value, name).not.toBe("smooth");
      }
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
  it("reads a folder's .mjs and .mts modules, not a .d.mts", () => {
    const dir = tempDir("vimma-chrome-css-");
    for (const f of ["a.mjs", "b.mts", "c.d.mts", "d.html"]) writeFileSync(join(dir, f), "");
    expect(modulesIn(pathToFileURL(`${dir}/`)).sort()).toEqual(["a.mjs", "b.mts"]);
  });
});
