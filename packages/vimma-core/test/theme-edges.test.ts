// Theme resolving at its edges (specs m5-core-config-and-theme, theme-appearance, ui-font-size):
// the checks resolveTheme repeats for callers other than parseConfig, the stylesheet's own
// tokens, a missing colour's ANSI name, and the colour distance of the darkest greys.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  CONTENT_SCHEME_TOKEN,
  FONT_SIZE_MAX,
  FONT_SIZE_MESSAGE,
  colorDistance,
  isHexColor,
  parseOmarchyColors,
  resolveTheme,
  themeStylesheet,
  tokensToCss,
} from "../src/config/theme.mjs";
import { mergeWithDefaults } from "../src/config/config.mjs";

const defaults = mergeWithDefaults({}).theme;
const themeCfg = (over: Partial<typeof defaults> = {}) => ({ ...defaults, ...over });
const sample = readFileSync(
  new URL("../../../tests/contract/theme/sample.colors.toml", import.meta.url),
  "utf8",
);

describe("colours", () => {
  test('an array or a table is named as TOML names it, not "a object"', () => {
    const text = sample
      .replace(/^accent = .*$/m, 'accent = ["#7aa2f7"]')
      .replace(/^red = .*$/m, 'red = { hex = "#f7768e" }');
    expect(parseOmarchyColors(text).errors).toEqual([
      { line: 5, path: "accent", message: 'must be a hex colour like "#7aa2f7", got an array' },
      { line: 19, path: "red", message: 'must be a hex colour like "#7aa2f7", got a table' },
    ]);
  });

  test("a TOML date is named a date", () => {
    const text = sample.replace(/^accent = .*$/m, "accent = 1979-05-27");
    expect(parseOmarchyColors(text).errors).toEqual([
      { line: 5, path: "accent", message: 'must be a hex colour like "#7aa2f7", got a date' },
    ]);
  });

  test("selection moves toward the background until foreground and bright foreground both read", () => {
    const text = sample
      .replace(/^selection = .*\n/m, "")
      .replace(/^background = .*$/m, 'background = "#000000"')
      .replace(/^foreground = .*$/m, 'foreground = "#ffffff"')
      .replace(/^bright_foreground = .*$/m, 'bright_foreground = "#333333"')
      .concat('selection_background = "#555555"\n');
    // #555555 reads with white but not with #333333; no step toward black reads with both.
    expect(parseOmarchyColors(text).palette?.selection).toBe("#000000");
  });

  test("an array holding a colour is not a colour", () => {
    expect(isHexColor(["#ffffff"])).toBe(false);
    const r = resolveTheme({ theme: themeCfg({ colors: { accent: ["#ffffff"] } as never }) });
    expect(r.errors).toEqual([
      { path: "theme.colors.accent", message: 'must be a hex colour like "#7aa2f7", got an array' },
    ]);
  });

  test("[theme.colors] mode is dark or light, nothing else", () => {
    for (const mode of ["dark", "light"]) {
      const r = resolveTheme({ theme: themeCfg({ colors: { mode } }) });
      expect(r.errors).toEqual([]);
      expect(r.mode).toBe(mode);
    }
    expect(resolveTheme({ theme: themeCfg({ colors: { mode: "light" } }) }).mode).toBe("light");
    expect(
      resolveTheme({ theme: themeCfg({ colors: { mode: "dark" } }), scheme: "light" }).mode,
    ).toBe("dark");
    expect(resolveTheme({ theme: themeCfg({ colors: { mode: "dim" } }) }).errors).toEqual([
      { path: "theme.colors.mode", message: 'must be "dark" or "light", got "dim"' },
    ]);
  });

  test("a colors.toml without its background names the ANSI stand-in", () => {
    const text = sample.replace(/^background = .*\n/m, "");
    expect(parseOmarchyColors(text).errors).toEqual([
      { path: "background", message: 'missing key "background" (or its ANSI name "color0")' },
    ]);
  });

  test("the darkest greys are close, not as far apart as black and white", () => {
    expect(colorDistance("#000000", "#010101")).toBeLessThan(1);
    expect(colorDistance("#000000", "#020202")).toBeLessThan(1);
  });
});

describe("fonts", () => {
  test("a font list's empty items are dropped", () => {
    const r = resolveTheme({ theme: themeCfg({ font: "Fira Code, ,monospace," }) });
    expect(r.tokens["--vimma-font"]).toBe('"Fira Code", monospace');
  });

  test("a DEL in a font name is escaped, as other control characters are", () => {
    const r = resolveTheme({ theme: themeCfg({ font: "a\u007fb" }) });
    expect(r.tokens["--vimma-font"]).toBe('"a\\7f b", monospace');
  });

  test("a font size that is not a number is named by its type, a number by its value", () => {
    expect(resolveTheme({ theme: themeCfg({ fontSize: 40 }) }).errors).toEqual([
      { path: "theme.font_size", message: `${FONT_SIZE_MESSAGE}, got 40` },
    ]);
    expect(resolveTheme({ theme: themeCfg({ fontSize: "big" as never }) }).errors).toEqual([
      { path: "theme.font_size", message: `${FONT_SIZE_MESSAGE}, got "big"` },
    ]);
  });

  test("the largest font size makes a stylesheet", () => {
    const { css } = themeStylesheet({ theme: themeCfg({ fontSize: FONT_SIZE_MAX }) });
    expect(css).toContain("--vimma-font-scale: 2.4615;");
  });
});

describe("tokensToCss", () => {
  test("a token that is not a string is refused, whatever its text", () => {
    expect(() => tokensToCss({ "--vimma-accent": ["#7aa2f7"] } as never)).toThrow(
      'unsafe token --vimma-accent: ["#7aa2f7"]',
    );
  });
});

describe("themeStylesheet", () => {
  test("its selector is :root unless given", () => {
    expect(themeStylesheet({ theme: themeCfg() }).css.startsWith(":root {\n")).toBe(true);
  });

  test("a theme pinned to one appearance gives web pages that scheme", () => {
    const { css } = themeStylesheet({ theme: themeCfg({ appearance: "light" }) });
    expect(css).toContain(`  ${CONTENT_SCHEME_TOKEN}: light;\n`);
    expect(css).not.toContain("@media");
  });
});
