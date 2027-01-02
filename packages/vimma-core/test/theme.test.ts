import { describe, test, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  BADGES,
  BUILTIN_THEMES,
  DEFAULT_THEME_NAME,
  PALETTE_KEYS,
  THEME_TOKENS,
  VIMMA_DARK,
  VIMMA_LIGHT,
  MIN_BADGE_DISTANCE,
  MIN_CONTRAST,
  colorDistance,
  contrastRatio,
  isHexColor,
  normalizeHex,
  parseOmarchyColors,
  resolveTheme,
  themeStylesheet,
  tokensToCss,
} from "../src/config/theme.ts";
import { mergeWithDefaults } from "../src/config/config.ts";
import { MODES } from "../src/keys/modes.ts";
import { budget } from "./budget.ts";

const fixture = (name: string) =>
  readFileSync(new URL(`../../../tests/contract/theme/${name}`, import.meta.url), "utf8");

const defaults = mergeWithDefaults({}).theme;
const themeCfg = (over: Partial<typeof defaults> = {}) => ({ ...defaults, ...over });
/** tests/contract/theme/sample.colors.toml, as parseOmarchyColors reads it. */
const SAMPLE = {
  mode: "dark",
  accent: "#7aa2f7",
  selection: "#292e42",
  muted: "#414868",
  background: "#1a1b26",
  dark_background: "#13141c",
  darker_background: "#0e0e14",
  lighter_background: "#24283b",
  foreground: "#a9b1d6",
  dark_foreground: "#565f89",
  light_foreground: "#b4bee6",
  bright_foreground: "#c0caf5",
  red: "#f7768e",
  yellow: "#e0af68",
  orange: "#eb927b",
  green: "#9ece6a",
  cyan: "#449dab",
  blue: "#7aa2f7",
  magenta: "#ad8ee6",
  brown: "#75493d",
  bright_red: "#ff7a93",
  bright_yellow: "#ff9e64",
  bright_green: "#b9f27c",
  bright_cyan: "#0db9d7",
  bright_blue: "#7da6ff",
  bright_magenta: "#bb9af7",
};

describe("hex colours", () => {
  test.each(["#fff", "#FFF", "#1a1b26", "#A9B1D6"])("%s is a hex colour", (c) => {
    expect(isHexColor(c)).toBe(true);
  });
  test.each(["#xyz", "#12345", "#1234567", "fff", "rgba(0,0,0,1)", "#1a1b26ff", "", 3])(
    "%j is not a hex colour",
    (c) => {
      expect(isHexColor(c)).toBe(false);
    },
  );
  test("normalises to lowercase #rrggbb", () => {
    expect(normalizeHex("#FFF")).toBe("#ffffff");
    expect(normalizeHex("#A9B1D6")).toBe("#a9b1d6");
  });
});

describe("contrastRatio (WCAG 2.x)", () => {
  test("black on white is 21:1 and symmetric", () => {
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#fff", "#000")).toBeCloseTo(21, 5);
  });
  test("equal colours are 1:1", () => {
    expect(contrastRatio("#7aa2f7", "#7aa2f7")).toBeCloseTo(1, 5);
  });
  test("#777 on white is just under 4.5:1", () => {
    const r = contrastRatio("#777777", "#ffffff");
    expect(r).toBeLessThan(4.5);
    expect(r).toBeGreaterThan(4.4);
  });
});

describe("parseOmarchyColors", () => {
  test("the sample fixture parses to its palette", () => {
    const r = parseOmarchyColors(fixture("sample.colors.toml"));
    expect(r.errors).toEqual([]);
    expect(r.palette).toEqual(SAMPLE);
  });

  test("a light theme without orange and brown fills them, ignoring extra keys", () => {
    const r = parseOmarchyColors(fixture("light.colors.toml"));
    expect(r.errors).toEqual([]);
    expect(r.palette?.mode).toBe("light");
    expect(r.palette?.orange).toBe(r.palette?.yellow);
    expect(r.palette?.brown).toBe(r.palette?.dark_foreground);
    expect(r.palette).not.toHaveProperty("hyprland_active_border");
  });

  test("an invalid colour and a missing key are errors; the invalid one has its line", () => {
    const r = parseOmarchyColors(fixture("invalid.colors.toml"));
    expect(r.palette).toBeNull();
    expect(r.errors).toEqual([
      expect.objectContaining({ path: "accent", line: 4, message: expect.stringMatching(/hex/) }),
      expect.objectContaining({ path: "foreground", message: expect.stringMatching(/missing/) }),
    ]);
  });

  test("a syntax error is reported with its line", () => {
    const r = parseOmarchyColors('mode = "dark"\naccent = #7aa2f7\n');
    expect(r.palette).toBeNull();
    expect(r.errors[0]?.line).toBe(2);
  });

  test("a bad mode is an error; no mode is dark, or light with lightMode", () => {
    const base = fixture("sample.colors.toml").replace('mode = "dark"\n', "");
    expect(parseOmarchyColors(base).palette?.mode).toBe("dark");
    expect(parseOmarchyColors(base, { lightMode: true }).palette?.mode).toBe("light");
    expect(parseOmarchyColors(`mode = "dim"\n${base}`).errors[0]?.path).toBe("mode");
  });
});

// Themes made before Omarchy's named palette carry only the base keys: accent, foreground,
// background, selection_* and ANSI color0-color15. Every other key is derived as Omarchy's own
// omarchy-theme-color derives it, so Vimma matches the terminal and the bar.
describe("parseOmarchyColors: a colors.toml with only the base keys", () => {
  const eventHorizon = fixture("event-horizon.colors.toml");
  const base = [
    'accent = "#26bbd9"',
    'foreground = "#fadad1"',
    'background = "#1c1e26"',
    ...["#1c1e26", "#e95678", "#29d398", "#fab795", "#26bbd9", "#ee64ac", "#59e3e3", "#fadad1"].map(
      (c, i) => `color${i} = "${c}"`,
    ),
  ].join("\n");

  test("Event Horizon is accepted, every key derived from the base set", () => {
    const r = parseOmarchyColors(eventHorizon);
    expect(r.errors).toEqual([]);
    expect(r.palette).toEqual({
      mode: "dark", // no mode, no light.mode: background's channel sum 96 is under 383
      accent: "#26bbd9",
      selection: "#216577", // selection_background, toward background until foreground reads
      muted: "#6c6f93", // color8
      background: "#1c1e26",
      dark_background: "#15171d", // background, 25% toward black
      darker_background: "#0e0f13", // background, 50% toward black
      lighter_background: "#1c1e26", // background (Omarchy has set color0 to it)
      foreground: "#fadad1",
      dark_foreground: "#6c6f93", // color8
      light_foreground: "#fadad1", // foreground (Omarchy has set color7 to it)
      bright_foreground: "#fadad1", // color15
      red: "#e95678", // color1
      yellow: "#fab795", // color3
      orange: "#fab795", // yellow
      green: "#29d398", // color2
      cyan: "#59e3e3", // color6
      blue: "#26bbd9", // color4
      magenta: "#ee64ac", // color5
      brown: "#6c6f93", // dark_foreground
      bright_red: "#ec6a88", // color9
      bright_yellow: "#fbc3a7", // color11
      bright_green: "#3fdaa4", // color10
      bright_cyan: "#6be4e6", // color14
      bright_blue: "#3fc4de", // color12
      bright_magenta: "#f075b5", // color13
    });
  });

  test("Event Horizon resolves with no errors and no contrast warnings", () => {
    const r = resolveTheme({ theme: themeCfg(), omarchy: eventHorizon });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.tokens["--vimma-bg"]).toBe("#1c1e26");
    expect(r.tokens["--vimma-statusbar-bg"]).toBe("#15171d");
    expect(r.tokens["--vimma-accent"]).toBe("#26bbd9");
  });

  test("without color8-15 or selection_background: bright colours 20% toward white", () => {
    const r = parseOmarchyColors(base);
    expect(r.errors).toEqual([]);
    const p = r.palette as Record<string, string>;
    expect(p.bright_red).toBe("#ed7893"); // #e95678, 20% toward white
    expect(p.bright_foreground).toBe("#fadad1"); // foreground
    expect(p.dark_foreground).toBe("#fadad1"); // foreground (Omarchy's rule; fg-dim reads)
    expect(p.muted).toBe("#fadad1"); // dark_foreground
    // selection falls back to color8, then color0: the background itself.
    expect(p.selection).toBe("#1c1e26");
  });

  test("color0 and color7 stand in for background and foreground", () => {
    const text = base.replace(/^(foreground|background) = .*\n/gm, "");
    const p = parseOmarchyColors(text).palette;
    expect(p?.background).toBe("#1c1e26");
    expect(p?.foreground).toBe("#fadad1");
  });

  test("a named key wins over its ANSI colour", () => {
    const p = parseOmarchyColors(`${base}\nred = "#ff0000"\nmuted = "#333333"`).palette;
    expect(p?.red).toBe("#ff0000");
    expect(p?.muted).toBe("#333333");
  });

  test("Omarchy's short names and purple are read too", () => {
    const text = `${base.replace(/^color5 = .*$/m, "")}\npurple = "#aa00aa"\nbg = "#000000"`;
    const p = parseOmarchyColors(text.replace(/^background = .*$/m, "")).palette;
    expect(p?.magenta).toBe("#aa00aa");
    expect(p?.background).toBe("#000000");
  });

  test("an explicit selection is kept as given, contrast or not", () => {
    const p = parseOmarchyColors(`${eventHorizon}\nselection = "#26bbd9"`).palette;
    expect(p?.selection).toBe("#26bbd9");
  });

  test("without mode or light.mode, a light background makes a light theme", () => {
    const light = base
      .replace('background = "#1c1e26"', 'background = "#f5f4ef"')
      .replace('foreground = "#fadad1"', 'foreground = "#1d2924"');
    expect(parseOmarchyColors(light).palette?.mode).toBe("light");
    expect(parseOmarchyColors(light, { lightMode: false }).palette?.mode).toBe("light");
  });

  test("a missing base colour is rejected, naming the key and its ANSI name", () => {
    const r = parseOmarchyColors(base.replace(/^color1 = .*$/m, ""));
    expect(r.palette).toBeNull();
    expect(r.errors).toEqual([
      { path: "red", message: 'missing key "red" (or its ANSI name "color1")' },
    ]);
  });

  test("an invalid ANSI colour is rejected at its line", () => {
    const r = parseOmarchyColors(base.replace('color2 = "#29d398"', 'color2 = "green"'));
    expect(r.palette).toBeNull();
    expect(r.errors).toEqual([
      expect.objectContaining({ path: "color2", line: 6, message: expect.stringMatching(/hex/) }),
    ]);
  });

  test("a missing accent is rejected: Omarchy derives no accent either", () => {
    const r = parseOmarchyColors(base.replace(/^accent = .*$/m, ""));
    expect(r.errors).toEqual([{ path: "accent", message: 'missing key "accent"' }]);
  });
});

describe("resolveTheme", () => {
  // theme-appearance A: no Omarchy is not a problem to report, so no warning names it.
  test("the default source without an Omarchy file is the built-in vimma, without a warning", () => {
    const r = resolveTheme({ theme: themeCfg() });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.mode).toBe("dark");
    expect(r.tokens["--vimma-bg"]).toBe("#071011");
    expect(r.tokens["--vimma-fg"]).toBe("#c2d6d3");
    expect(r.tokens["--vimma-accent"]).toBe("#2cf5d2");
    expect(r.tokens["--vimma-color-scheme"]).toBe("dark");
    expect(r.tokens["--vimma-font"]).toBe("monospace");
  });

  test("source = file is the built-in without a warning, even when Omarchy text is given", () => {
    const light = fixture("light.colors.toml");
    const v = resolveTheme({ theme: themeCfg({ source: "file" }), omarchy: light });
    expect(v.warnings).toEqual([]);
    expect(v.tokens["--vimma-bg"]).toBe("#071011");
  });

  test("an Omarchy theme wins over the built-in palette, whatever the scheme", () => {
    const text = fixture("sample.colors.toml");
    const dark = resolveTheme({ theme: themeCfg(), omarchy: text });
    expect(dark.tokens["--vimma-bg"]).toBe(SAMPLE.background);
    const light = resolveTheme({ theme: themeCfg(), omarchy: text, scheme: "light" });
    expect(light.tokens).toEqual(dark.tokens);
  });

  test('the built-in vimma is light with scheme "light", dark otherwise', () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "light" });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.mode).toBe("light");
    expect(r.tokens).toMatchObject({
      "--vimma-color-scheme": "light",
      "--vimma-bg": "#f3f6f4",
      "--vimma-fg": "#1b2a28",
      "--vimma-accent": "#006b5e",
      "--vimma-selection": "#c3efe6",
    });
    const dark = resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "dark" });
    expect(dark.tokens["--vimma-bg"]).toBe("#071011");
  });

  test("text on the error red is picked for contrast (a destructive button)", () => {
    for (const r of [
      resolveTheme({ theme: themeCfg({ source: "file" }) }),
      resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "light" }),
      resolveTheme({ theme: themeCfg(), omarchy: fixture("sample.colors.toml") }),
      resolveTheme({ theme: themeCfg(), omarchy: fixture("light.colors.toml") }),
    ]) {
      const fg = r.tokens["--vimma-error-fg"] ?? "";
      expect(fg).toMatch(/^#[0-9a-f]{6}$/);
      expect(contrastRatio(fg, r.tokens["--vimma-error"] ?? "")).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("vimma's link hints are the magenta, the aqua is the normal badge", () => {
    // The two neons of the Aqua Split palette: hints in the magenta, with the variant's own
    // background as text (dark on the neon, light on the deep berry), the mode in the aqua.
    const dark = resolveTheme({ theme: themeCfg({ source: "file" }) });
    expect(dark.tokens["--vimma-hint-bg"]).toBe("#ff4fb8");
    expect(dark.tokens["--vimma-hint-fg"]).toBe("#071011");
    expect(dark.tokens["--vimma-mode-normal"]).toBe("#2cf5d2");
    const light = resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "light" });
    expect(light.tokens["--vimma-hint-bg"]).toBe("#b0226f");
    expect(light.tokens["--vimma-hint-fg"]).toBe("#f3f6f4");
    expect(light.tokens["--vimma-mode-normal"]).toBe("#006b5e");
    // an Omarchy theme keeps its yellow hints
    const omarchy = resolveTheme({ theme: themeCfg(), omarchy: fixture("sample.colors.toml") });
    expect(omarchy.tokens["--vimma-hint-bg"]).toBe(SAMPLE.yellow);
  });

  test("[theme.colors] mode pins one vimma variant whatever the scheme", () => {
    const r = resolveTheme({
      theme: themeCfg({ source: "file", colors: { mode: "light" } }),
      scheme: "dark",
    });
    expect(r.mode).toBe("light");
    expect(r.tokens["--vimma-bg"]).toBe("#f3f6f4");
    const d = resolveTheme({
      theme: themeCfg({ source: "file", colors: { mode: "dark" } }),
      scheme: "light",
    });
    expect(d.tokens["--vimma-bg"]).toBe("#071011");
  });

  // docs/specs/theme-appearance.md, B.
  describe("[theme] appearance", () => {
    const VIMMA_DARK_BG = "#071011";
    const VIMMA_LIGHT_BG = "#f3f6f4";
    test.each([
      ["dark", "light", VIMMA_DARK_BG, "dark"],
      ["light", "dark", VIMMA_LIGHT_BG, "light"],
      ["system", "light", VIMMA_LIGHT_BG, "light"],
      ["system", "dark", VIMMA_DARK_BG, "dark"],
    ])("appearance %s under a %s scheme is the %s palette", (appearance, scheme, bg, mode) => {
      const r = resolveTheme({
        theme: themeCfg({ source: "file", appearance }),
        scheme: scheme as "dark" | "light",
      });
      expect(r.errors).toEqual([]);
      expect(r.tokens["--vimma-bg"]).toBe(bg);
      expect(r.mode).toBe(mode);
      expect(r.adaptive).toBe(appearance === "system");
    });

    test("left out, it is system: the scheme decides", () => {
      const r = resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "light" });
      expect(r.tokens["--vimma-bg"]).toBe(VIMMA_LIGHT_BG);
      expect(r.adaptive).toBe(true);
    });

    test("[theme.colors] mode wins over appearance", () => {
      const r = resolveTheme({
        theme: themeCfg({ source: "file", appearance: "light", colors: { mode: "dark" } }),
        scheme: "light",
      });
      expect(r.tokens["--vimma-bg"]).toBe(VIMMA_DARK_BG);
      expect(r.mode).toBe("dark");
    });

    test("an Omarchy theme decides its own: appearance changes nothing", () => {
      const text = fixture("sample.colors.toml");
      const plain = resolveTheme({ theme: themeCfg(), omarchy: text });
      const light = resolveTheme({ theme: themeCfg({ appearance: "light" }), omarchy: text });
      expect(light.tokens).toEqual(plain.tokens);
    });

    test("dark or light is one block in the stylesheet, without @media", () => {
      for (const appearance of ["dark", "light"]) {
        const r = themeStylesheet({ theme: themeCfg({ source: "file", appearance }) });
        expect(r.css, appearance).not.toContain("@media");
        const tokens = resolveTheme({
          theme: themeCfg({ source: "file", appearance }),
        }).tokens;
        // The fixed scheme is also the one web pages get (spec content-color-scheme).
        const page = { "--vimma-content-color-scheme": appearance };
        expect(r.css).toBe(tokensToCss({ ...tokens, ...page }, ":root"));
      }
    });

    test("an unknown value from a caller is an error, and system applies", () => {
      const r = resolveTheme({
        theme: themeCfg({ source: "file", appearance: "blue" }),
        scheme: "light",
      });
      expect(r.errors).toEqual([
        { path: "theme.appearance", message: 'must be "system", "dark" or "light", got "blue"' },
      ]);
      expect(r.tokens["--vimma-bg"]).toBe(VIMMA_LIGHT_BG);
    });
  });

  test("An Omarchy sample theme has the expected tokens and passes every contrast check", () => {
    const r = resolveTheme({ theme: themeCfg(), omarchy: fixture("sample.colors.toml") });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.tokens).toMatchObject({
      "--vimma-bg": "#1a1b26",
      "--vimma-bg-dark": "#13141c",
      "--vimma-muted": "#414868",
      "--vimma-selection": "#292e42",
      "--vimma-statusbar-bg": "#13141c",
      "--vimma-statusbar-fg": "#a9b1d6",
      "--vimma-mode-normal": "#7aa2f7",
      "--vimma-mode-insert": "#9ece6a",
      "--vimma-mode-prefix": "#f7768e",
      "--vimma-hint-bg": "#e0af68",
      "--vimma-hint-fg": "#1a1b26",
      "--vimma-error": "#f7768e",
      "--vimma-bright-magenta": "#bb9af7",
    });
  });

  test("a light Omarchy theme is light and every badge stays readable", () => {
    const r = resolveTheme({ theme: themeCfg(), omarchy: fixture("light.colors.toml") });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.mode).toBe("light");
    expect(r.tokens["--vimma-color-scheme"]).toBe("light");
    expect(r.tokens["--vimma-bg"]).toBe("#eff1f5");
    for (const badge of BADGES) {
      const bg = r.tokens[`--vimma-mode-${badge}`] as string;
      const fg = r.tokens[`--vimma-mode-${badge}-fg`] as string;
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    }
    // neither palette text colour reaches 4.5:1 on this yellow, so the text falls back to black
    expect(r.tokens["--vimma-hint-fg"]).toBe("#000000");
  });

  test("an invalid Omarchy file gives errors and the named built-in's tokens", () => {
    const r = resolveTheme({ theme: themeCfg(), omarchy: fixture("invalid.colors.toml") });
    expect(r.errors.map((e) => e.path)).toEqual(["accent", "foreground"]);
    expect(r.tokens["--vimma-bg"]).toBe("#071011");
  });

  test("[theme.colors] overlays the Omarchy palette", () => {
    const r = resolveTheme({
      theme: themeCfg({ colors: { accent: "#ff0000" } }),
      omarchy: fixture("light.colors.toml"),
    });
    expect(r.tokens["--vimma-accent"]).toBe("#ff0000");
    expect(r.tokens["--vimma-mode-normal"]).toBe("#ff0000");
    expect(r.tokens["--vimma-bg"]).toBe("#eff1f5");
  });

  test("[theme.colors] mode switches the colour scheme", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", colors: { mode: "light" } }) });
    expect(r.mode).toBe("light");
  });

  test("omarchyLightMode makes a palette without mode light", () => {
    const text = fixture("light.colors.toml").replace('mode = "light"\n', "");
    const r = resolveTheme({ theme: themeCfg(), omarchy: text, omarchyLightMode: true });
    expect(r.mode).toBe("light");
  });

  test("[theme.colors] accent is the focus colour when it reaches 3:1, nudged when not", () => {
    const keep = resolveTheme({
      theme: themeCfg({ source: "file", colors: { accent: "#ff79c6" } }),
    });
    expect(keep.tokens["--vimma-accent"]).toBe("#ff79c6");
    expect(keep.tokens["--vimma-focus"]).toBe("#ff79c6");
    // A dark accent on vimma dark's near-black surfaces: moved toward white until it shows.
    const dim = resolveTheme({
      theme: themeCfg({ source: "file", colors: { accent: "#203040" } }),
    });
    expect(dim.tokens["--vimma-accent"]).toBe("#203040");
    const focus = String(dim.tokens["--vimma-focus"]);
    expect(focus).not.toBe("#203040");
    for (const bg of ["--vimma-bg", "--vimma-bg-dark", "--vimma-muted", "--vimma-selection"]) {
      expect(contrastRatio(focus, String(dim.tokens[bg])), bg).toBeGreaterThanOrEqual(3);
    }
  });

  test("low fg/bg contrast warns, naming both tokens and the ratio", () => {
    const r = resolveTheme({
      theme: themeCfg({ source: "file", colors: { foreground: "#777777", background: "#ffffff" } }),
    });
    expect(r.warnings).toContainEqual(
      expect.stringMatching(/--vimma-fg on --vimma-bg: 4\.4\d?:1 is below 4\.5:1/),
    );
  });

  test("a named font is quoted with a generic fallback; a generic family is not quoted", () => {
    const named = resolveTheme({ theme: themeCfg({ source: "file", font: "Caskaydia Mono" }) });
    expect(named.tokens["--vimma-font"]).toBe('"Caskaydia Mono", monospace');
    const generic = resolveTheme({ theme: themeCfg({ source: "file", font: "sans-serif" }) });
    expect(generic.tokens["--vimma-font"]).toBe("sans-serif");
  });
});

describe("untrusted input cannot inject CSS", () => {
  const evil = "red; } * { background: url(http://evil/) } :root {";

  test("resolveTheme drops a non-hex overlay colour with an error", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", colors: { accent: evil } }) });
    expect(r.errors).toEqual([
      expect.objectContaining({
        path: "theme.colors.accent",
        message: expect.stringMatching(/hex/),
      }),
    ]);
    expect(r.tokens["--vimma-accent"]).toBe("#2cf5d2");
    expect(tokensToCss(r.tokens)).not.toContain("evil");
  });

  test("resolveTheme drops unknown overlay keys and a bad mode with errors", () => {
    const r = resolveTheme({
      theme: themeCfg({ source: "file", colors: { "--x": "#fff", mode: evil } }),
    });
    expect(r.errors.map((e) => e.path)).toEqual(["theme.colors.--x", "theme.colors.mode"]);
    expect(r.mode).toBe("dark");
    expect(r.tokens["--vimma-color-scheme"]).toBe("dark");
  });

  test("a font with a long run of blanks is trimmed in linear time (CodeQL js/polynomial-redos)", () => {
    const font = `x${" ".repeat(200_000)}y`;
    const start = performance.now();
    const r = resolveTheme({ theme: themeCfg({ source: "file", font }) });
    expect(performance.now() - start).toBeLessThan(budget(1000));
    expect(r.tokens["--vimma-font"]).toBe(`"${font}", monospace`);
  });

  test("a hostile font stays inside one quoted CSS string", () => {
    const font = 'x"; } * { background: url(http://evil/) } :root { --a: "\\\n';
    const r = resolveTheme({ theme: themeCfg({ source: "file", font }) });
    expect(r.tokens["--vimma-font"]).toBe(
      '"x\\"; } * { background: url(http://evil/) } :root { --a: \\"\\\\\\a ", monospace',
    );
    expect(() => tokensToCss(r.tokens)).not.toThrow();
  });

  test.each([
    [{ "--vimma-bg": evil }],
    [{ "--vimma-bg": "#fff" }],
    [{ "--vimma-bg; } * {": "#ffffff" }],
    [{ "--vimma-color-scheme": "dark; }" }],
    [{ "--vimma-font": "x; } * { color: red" }],
    [{ "--vimma-font": '"a" } b' }],
  ])("tokensToCss rejects %j", (tokens) => {
    expect(() => tokensToCss(tokens)).toThrow(TypeError);
  });

  test.each([["dark"], ["light"]])("tokensToCss accepts color-scheme %s", (v) => {
    expect(tokensToCss({ "--vimma-color-scheme": v })).toContain(`: ${v};`);
  });

  test("tokensToCss rejects a selector that could close the rule", () => {
    expect(() => tokensToCss({}, ":root } * {")).toThrow(TypeError);
  });
});

describe("tokens", () => {
  test("every mode, and the pending prefix, has a status-bar badge", () => {
    expect([...BADGES].sort()).toEqual([...MODES, "prefix"].sort());
  });

  // docs/specs/element-focus.md decision 17.
  test("element focus: an outline token from the accent, a badge apart from VISUAL's", () => {
    const outline = THEME_TOKENS.find((t) => t.name === "--vimma-element-outline");
    expect(outline).toMatchObject({ from: "accent" });
    const r = resolveTheme({ theme: themeCfg() });
    expect(r.tokens["--vimma-element-outline"]).toBe(r.tokens["--vimma-accent"]);
    for (const [name, theme] of Object.entries(BUILTIN_THEMES)) {
      for (const appearance of ["dark", "light"] as const) {
        if (!theme[appearance]) continue;
        const cfg = themeCfg({ name, appearance });
        const t = resolveTheme({ theme: cfg }).tokens;
        expect(t["--vimma-mode-element"], `${name} ${appearance}`).not.toBe(
          t["--vimma-mode-visual"],
        );
        const fg = t["--vimma-mode-element-fg"] as string;
        const bg = t["--vimma-mode-element"] as string;
        expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  // Every theme Vimma ships or is tested with: the built-ins in each variant, and each fixture.
  const badgeThemes = () => {
    const out: [string, ReturnType<typeof resolveTheme>][] = [];
    for (const [name, theme] of Object.entries(BUILTIN_THEMES)) {
      for (const appearance of ["dark", "light"] as const) {
        if (theme[appearance])
          out.push([
            `${name} ${appearance}`,
            resolveTheme({ theme: themeCfg({ name, appearance }) }),
          ]);
      }
    }
    const omarchy = themeCfg({ source: "omarchy" });
    for (const file of [
      "sample.colors.toml",
      "light.colors.toml",
      "event-horizon.colors.toml",
      "catppuccin.colors.toml",
    ]) {
      out.push([file, resolveTheme({ theme: omarchy, omarchy: fixture(file) })]);
    }
    return out;
  };

  test("every badge has a colour of its own, apart from every other badge's", () => {
    for (const [name, r] of badgeThemes()) {
      expect(r.errors, name).toEqual([]);
      const colours = BADGES.map((b) => r.tokens[`--vimma-mode-${b}`] as string);
      for (let i = 0; i < BADGES.length; i++) {
        for (let j = i + 1; j < BADGES.length; j++) {
          const d = colorDistance(colours[i] as string, colours[j] as string);
          expect(
            d,
            `${name}: ${BADGES[i]} ${colours[i]} vs ${BADGES[j]} ${colours[j]}`,
          ).toBeGreaterThanOrEqual(MIN_BADGE_DISTANCE);
        }
      }
    }
  });

  // docs/specs/multiple-splits.md decision 11.
  const SPLIT_FROM = [
    "blue",
    "green",
    "magenta",
    "yellow",
    "cyan",
    "orange",
    "bright_blue",
    "bright_green",
    "bright_magenta",
  ];
  const SPLIT_SURFACES = ["--vimma-bg", "--vimma-bg-dark", "--vimma-selection"];

  test("nine split tokens, from the palette keys in decision 11's order, none from red", () => {
    const splits = THEME_TOKENS.filter((t) => t.name.startsWith("--vimma-split-"));
    expect(splits.map((t) => t.name)).toEqual(
      Array.from({ length: 9 }, (_, i) => `--vimma-split-${i + 1}`),
    );
    expect(splits.map((t) => t.from)).toEqual(SPLIT_FROM);
  });

  test("every theme gives nine split colours at 3:1 or more on the panel and picker", () => {
    for (const [name, r] of [
      ...badgeThemes(),
      [
        "mono.colors.toml",
        resolveTheme({
          theme: themeCfg({ source: "omarchy" }),
          omarchy: fixture("mono.colors.toml"),
        }),
      ],
    ]) {
      const t = (r as ReturnType<typeof resolveTheme>).tokens;
      for (let n = 1; n <= 9; n++) {
        const c = t[`--vimma-split-${n}`] as string;
        expect(c, `${name} split ${n}`).toMatch(/^#[0-9a-f]{6}$/);
        for (const bg of SPLIT_SURFACES) {
          expect(
            contrastRatio(c, t[bg] as string),
            `${name} split ${n} on ${bg}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    }
  });

  test("a split colour that already reaches 3:1 is the palette's own", () => {
    const r = resolveTheme({ theme: themeCfg({ name: "vimma", appearance: "dark" }) });
    expect(r.tokens["--vimma-split-1"]).toBe(VIMMA_DARK.blue);
  });

  test("[theme.colors] split_3 overrides split 3 alone, adjusted to 3:1 like the others", () => {
    const keep = resolveTheme({
      theme: themeCfg({ name: "vimma", appearance: "dark", colors: { split_3: "#ff8800" } }),
    });
    expect(keep.errors).toEqual([]);
    expect(keep.tokens["--vimma-split-3"]).toBe("#ff8800");
    expect(keep.tokens["--vimma-magenta"]).toBe(VIMMA_DARK.magenta);
    expect(keep.tokens["--vimma-split-1"]).toBe(VIMMA_DARK.blue);
    const dim = resolveTheme({
      theme: themeCfg({ name: "vimma", appearance: "dark", colors: { split_3: "#101010" } }),
    });
    const c = dim.tokens["--vimma-split-3"] as string;
    expect(c).not.toBe("#101010");
    for (const bg of SPLIT_SURFACES) {
      expect(contrastRatio(c, dim.tokens[bg] as string)).toBeGreaterThanOrEqual(3);
    }
  });

  test("an invalid split_N, or one past 9, is an error and leaves the palette's colour", () => {
    const r = resolveTheme({
      theme: themeCfg({ colors: { split_2: "green", split_10: "#ffffff" } }),
    });
    expect(r.errors.map((e) => e.path)).toEqual(["theme.colors.split_2", "theme.colors.split_10"]);
    expect(r.tokens["--vimma-split-2"]).toBe(
      resolveTheme({ theme: themeCfg() }).tokens["--vimma-split-2"],
    );
  });

  // docs/specs/start-page.md, "Logo colours" (since changed: logo_text).
  test("the logo's letters are white on a dark theme and the text colour on a light one", () => {
    const dark = resolveTheme({ theme: themeCfg({ name: "vimma", appearance: "dark" }) });
    expect(dark.tokens["--vimma-logo-text"]).toBe("#ffffff");
    const light = resolveTheme({ theme: themeCfg({ name: "vimma", appearance: "light" }) });
    expect(light.tokens["--vimma-logo-text"]).toBe(light.tokens["--vimma-fg"]);
    // An Omarchy theme: dark as it comes, light with [theme.colors] mode.
    const omarchy = (colors: Record<string, string>) =>
      resolveTheme({
        theme: themeCfg({ source: "omarchy", colors }),
        omarchy: fixture("mono.colors.toml"),
      });
    expect(omarchy({}).mode).toBe("dark");
    expect(omarchy({}).tokens["--vimma-logo-text"]).toBe("#ffffff");
    const omarchyLight = omarchy({ mode: "light", foreground: "#1a1c2a" });
    expect(omarchyLight.mode).toBe("light");
    expect(omarchyLight.tokens["--vimma-logo-text"]).toBe("#1a1c2a");
  });

  test("[theme.colors] logo_text sets the logo's letters as given, in either mode", () => {
    for (const appearance of ["dark", "light"] as const) {
      const r = resolveTheme({
        theme: themeCfg({ name: "vimma", appearance, colors: { logo_text: "#8A8A8A" } }),
      });
      expect(r.errors).toEqual([]);
      expect(r.tokens["--vimma-logo-text"]).toBe("#8a8a8a");
      expect(r.tokens["--vimma-fg"]).toBe(
        (appearance === "dark" ? VIMMA_DARK : VIMMA_LIGHT).foreground,
      );
    }
  });

  test("an invalid logo_text is an error and keeps the default letters", () => {
    const r = resolveTheme({
      theme: themeCfg({ name: "vimma", appearance: "dark", colors: { logo_text: "grey" } }),
    });
    expect(r.errors).toEqual([
      {
        path: "theme.colors.logo_text",
        message: 'must be a hex colour like "#7aa2f7", got "grey"',
      },
    ]);
    expect(r.tokens["--vimma-logo-text"]).toBe("#ffffff");
  });

  // A theme of nine greys has no room for ten greys MIN_BADGE_DISTANCE apart.
  test("a monochrome theme still gives every badge a grey of its own", () => {
    const t = resolveTheme({
      theme: themeCfg({ source: "omarchy" }),
      omarchy: fixture("mono.colors.toml"),
    }).tokens;
    const colours = BADGES.map((b) => t[`--vimma-mode-${b}`] as string);
    for (let i = 0; i < colours.length; i++) {
      for (let j = i + 1; j < colours.length; j++) {
        // Twice the just-noticeable difference (delta E 2.3).
        const d = colorDistance(colours[i] as string, colours[j] as string);
        expect(d, `${BADGES[i]} vs ${BADGES[j]}`).toBeGreaterThanOrEqual(5);
      }
    }
  });

  test("every badge's text reaches WCAG AA on it", () => {
    const mono = resolveTheme({
      theme: themeCfg({ source: "omarchy" }),
      omarchy: fixture("mono.colors.toml"),
    });
    const themes: [string, ReturnType<typeof resolveTheme>][] = [
      ...badgeThemes(),
      ["mono.colors.toml", mono],
    ];
    for (const [name, r] of themes) {
      for (const b of BADGES) {
        const fg = r.tokens[`--vimma-mode-${b}-fg`] as string;
        const bg = r.tokens[`--vimma-mode-${b}`] as string;
        expect(contrastRatio(fg, bg), `${name} ${b}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
      }
      expect(
        r.warnings.filter((w) => w.includes("--vimma-mode-")),
        name,
      ).toEqual([]);
    }
  });

  test("a badge whose slot repeats an earlier badge's colour takes a shade of it", () => {
    // catppuccin.colors.toml: color13 is color5, and with no orange, orange is yellow.
    const t = resolveTheme({
      theme: themeCfg({ source: "omarchy" }),
      omarchy: fixture("catppuccin.colors.toml"),
    }).tokens;
    // The earlier badge keeps its slot.
    expect(t["--vimma-mode-visual"]).toBe("#cba6f7");
    expect(t["--vimma-mode-command"]).toBe("#f9e2af");
    // The later one is its slot's colour 15% toward black: the first step far enough from both.
    expect(t["--vimma-mode-element"]).toBe("#ad8dd2");
    expect(t["--vimma-mode-hint"]).toBe("#d4c095");
    // No other badge moves to make room.
    expect(t["--vimma-mode-help"]).toBe("#94e2d5");
    expect(t["--vimma-mode-panel"]).toBe("#89b4fa");
    expect(t["--vimma-mode-prefix"]).toBe("#f38ba8");
  });

  test("badges that keep their slots apart keep the slot's colour", () => {
    const t = resolveTheme({ theme: themeCfg({ name: "vimma", appearance: "dark" }) }).tokens;
    expect(t["--vimma-mode-visual"]).toBe(VIMMA_DARK.magenta);
    expect(t["--vimma-mode-element"]).toBe(VIMMA_DARK.bright_magenta);
    expect(t["--vimma-mode-hint"]).toBe(VIMMA_DARK.orange);
    expect(t["--vimma-mode-prefix"]).toBe(VIMMA_DARK.red);
  });

  // The normal badge is the aqua: insert's green and help's cyan must stay apart from it, and from
  // each other, without badgeColors having to move them.
  const vimmaVariants: Array<["dark" | "light", typeof VIMMA_DARK]> = [
    ["dark", VIMMA_DARK],
    ["light", VIMMA_LIGHT],
  ];
  test.each(vimmaVariants)(
    "vimma %s keeps insert and help apart from the aqua normal badge",
    (appearance, palette) => {
      const t = resolveTheme({ theme: themeCfg({ name: "vimma", appearance }) }).tokens;
      expect(t["--vimma-mode-normal"]).toBe(palette.accent);
      expect(t["--vimma-mode-insert"]).toBe(palette.green);
      expect(t["--vimma-mode-help"]).toBe(palette.cyan);
      const apart = 2 * MIN_BADGE_DISTANCE;
      const { accent, green, cyan } = palette;
      if (!accent || !green || !cyan) throw new Error(`vimma ${appearance} lacks a badge colour`);
      expect(colorDistance(accent, green)).toBeGreaterThanOrEqual(apart);
      expect(colorDistance(accent, cyan)).toBeGreaterThanOrEqual(apart);
      expect(colorDistance(green, cyan)).toBeGreaterThanOrEqual(apart);
    },
  );

  test("colorDistance is CIE76 delta E: 0 for one colour, 100 from black to white", () => {
    expect(colorDistance("#cba6f7", "#CBA6F7")).toBe(0);
    expect(colorDistance("#000000", "#ffffff")).toBeCloseTo(100, 1);
  });

  test("every palette key has a token, and every token has a value", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file" }) });
    const names = THEME_TOKENS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(Object.keys(r.tokens).sort()).toEqual([...names].sort());
    for (const key of PALETTE_KEYS) {
      if (key === "mode") continue;
      expect(THEME_TOKENS.some((t) => t.from === key)).toBe(true);
    }
  });

  test("tokensToCss emits one declaration per token inside the selector", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file" }) });
    const css = tokensToCss(r.tokens);
    expect(css.startsWith(":root {\n")).toBe(true);
    expect(css).toContain("  --vimma-bg: #071011;\n");
    expect(css.match(/--vimma-[a-z0-9-]+:/g)).toHaveLength(THEME_TOKENS.length);
    expect(tokensToCss({ "--vimma-bg": "#000000" }, "#vimma-root")).toBe(
      "#vimma-root {\n  --vimma-bg: #000000;\n}\n",
    );
  });
});

describe("built-in palettes", () => {
  test('"vimma" is the default and the only built-in palette (#1383)', () => {
    expect(DEFAULT_THEME_NAME).toBe("vimma");
    expect(defaults.name).toBe("vimma");
    expect(Object.keys(BUILTIN_THEMES)).toEqual(["vimma"]);
    expect(BUILTIN_THEMES.vimma).toEqual({ dark: VIMMA_DARK, light: VIMMA_LIGHT });
  });

  test.each([
    ["dark", VIMMA_DARK],
    ["light", VIMMA_LIGHT],
  ])("vimma %s has every palette key as #rrggbb", (mode, palette) => {
    expect(Object.keys(palette).sort()).toEqual([...PALETTE_KEYS].sort());
    expect(palette.mode).toBe(mode);
    for (const key of PALETTE_KEYS) {
      if (key !== "mode") expect(palette[key], key).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  // vimma.dev's assets/css/site.css (vimma-browser/vimma-site): the colours the site has. The
  // site's --green is a shade of the aqua there; Vimma's green is the insert badge, which must not
  // read as the normal badge's aqua, so it stays a green and is not matched.
  test.each([
    [
      "dark",
      VIMMA_DARK,
      {
        background: "#071011",
        dark_background: "#050c0d",
        darker_background: "#030708",
        lighter_background: "#0e1b1c",
        selection: "#123532",
        muted: "#234040",
        foreground: "#c2d6d3",
        dark_foreground: "#7f9a96",
        bright_foreground: "#f5fffd",
        accent: "#2cf5d2",
        magenta: "#ff4fb8",
        yellow: "#f2c94c",
        red: "#ff6b6b",
      },
    ],
    [
      "light",
      VIMMA_LIGHT,
      {
        background: "#f3f6f4",
        dark_background: "#e7ecea",
        darker_background: "#dde3e1",
        lighter_background: "#fbfdfc",
        selection: "#c3efe6",
        muted: "#a0b3af",
        foreground: "#1b2a28",
        dark_foreground: "#4a5b58",
        bright_foreground: "#071011",
        accent: "#006b5e",
        magenta: "#b0226f",
        yellow: "#7a5200",
        red: "#a1232d",
      },
    ],
  ])("vimma %s takes vimma.dev's colours", (_mode, palette, site) => {
    expect(palette).toMatchObject(site);
  });
});

describe("themeStylesheet", () => {
  test("the built-in vimma: dark tokens, then light ones under prefers-color-scheme: light", () => {
    const r = themeStylesheet({ theme: themeCfg({ source: "file" }) });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    const dark = tokensToCss(resolveTheme({ theme: themeCfg({ source: "file" }) }).tokens);
    const light = tokensToCss(
      resolveTheme({ theme: themeCfg({ source: "file" }), scheme: "light" }).tokens,
    );
    expect(r.css).toBe(`${dark}@media (prefers-color-scheme: light) {\n${light}}\n`);
  });

  test("the fallback vimma (source omarchy, no Omarchy file) follows the scheme too", () => {
    const r = themeStylesheet({ theme: themeCfg() });
    expect(r.css).toContain("@media (prefers-color-scheme: light)");
    expect(r.warnings).toEqual([]);
  });

  test("A fixed appearance, an Omarchy theme and a pinned mode are one block", () => {
    const one = [
      themeStylesheet({ theme: themeCfg({ source: "file", appearance: "dark" }) }),
      themeStylesheet({ theme: themeCfg(), omarchy: fixture("light.colors.toml") }),
      themeStylesheet({ theme: themeCfg({ source: "file", colors: { mode: "dark" } }) }),
    ];
    for (const r of one) {
      expect(r.css).not.toContain("@media");
      expect(r.css.match(/\{/g)).toHaveLength(1);
    }
  });

  test("a fixed scheme is passed to web pages; one that follows the system is not", () => {
    const fixed: [ReturnType<typeof themeStylesheet>, string][] = [
      [themeStylesheet({ theme: themeCfg({ source: "file", appearance: "light" }) }), "light"],
      [themeStylesheet({ theme: themeCfg({ source: "file", appearance: "dark" }) }), "dark"],
      [themeStylesheet({ theme: themeCfg(), omarchy: fixture("light.colors.toml") }), "light"],
      [
        themeStylesheet({ theme: themeCfg({ source: "file", colors: { mode: "light" } }) }),
        "light",
      ],
    ];
    for (const [r, mode] of fixed) {
      expect(r.css).toContain(`  --vimma-content-color-scheme: ${mode};\n`);
      expect(r.css).toContain(`  --vimma-color-scheme: ${mode};\n`);
    }
    for (const r of [
      themeStylesheet({ theme: themeCfg({ source: "file" }) }),
      themeStylesheet({ theme: themeCfg() }),
      themeStylesheet({ theme: themeCfg({ source: "file", appearance: "system" }) }),
    ]) {
      expect(r.css).not.toContain("--vimma-content-color-scheme");
    }
  });

  test("tokensToCss takes only dark or light for the content colour scheme", () => {
    expect(tokensToCss({ "--vimma-content-color-scheme": "light" })).toContain(": light;");
    expect(() => tokensToCss({ "--vimma-content-color-scheme": "normal" })).toThrow(TypeError);
  });

  test("a selector reaches both blocks; light-only contrast warnings say so", () => {
    const r = themeStylesheet({
      theme: themeCfg({ source: "file", colors: { foreground: "#ffffff" } }),
      selector: "#x",
    });
    expect(r.css.match(/#x \{/g)).toHaveLength(2);
    expect(r.warnings).toContainEqual(expect.stringMatching(/^light: --vimma-fg on --vimma-bg/));
    expect(r.warnings.filter((w) => !w.startsWith("light: "))).toEqual([]);
  });
});

describe("theme edges", () => {
  const base = (background = "#1c1e26", extra: string[] = []) =>
    [
      'accent = "#26bbd9"',
      'foreground = "#fadad1"',
      `background = "${background}"`,
      ...[
        "#1c1e26",
        "#e95678",
        "#29d398",
        "#fab795",
        "#26bbd9",
        "#ee64ac",
        "#59e3e3",
        "#fadad1",
      ].map((c, i) => `color${i} = "${c}"`),
      ...extra,
    ].join("\n");

  test("a background whose channels add up to 382 is dark, 383 light", () => {
    expect(parseOmarchyColors(base("#7f7f80")).palette?.mode).toBe("dark");
    expect(parseOmarchyColors(base("#7f8080")).palette?.mode).toBe("light");
  });

  test("a mode the file names wins over its background", () => {
    expect(parseOmarchyColors(base("#1c1e26", ['mode = "light"'])).palette?.mode).toBe("light");
    expect(parseOmarchyColors(base("#f5f4ef", ['mode = "dark"'])).palette?.mode).toBe("dark");
  });

  test("errors name what was given instead", () => {
    expect(parseOmarchyColors(base("#1c1e26", ["mode = 1", "accent2 = 2"])).errors).toEqual([
      { line: 12, path: "mode", message: 'must be "dark" or "light", got a number' },
    ]);
    expect(parseOmarchyColors('accent = 5\nforeground = "#ffffff"').errors[0]).toEqual({
      line: 1,
      path: "accent",
      message: 'must be a hex colour like "#7aa2f7", got a number',
    });
    expect(parseOmarchyColors("accent = ").errors).toEqual([
      expect.objectContaining({ path: "", line: 1 }),
    ]);
  });

  test("resolveTheme reads an Omarchy file as dark unless told it ships light.mode", () => {
    const theme = themeCfg({ source: "omarchy" });
    expect(resolveTheme({ theme, omarchy: base() }).mode).toBe("dark");
    expect(resolveTheme({ theme, omarchy: base(), omarchyLightMode: true }).mode).toBe("light");
  });

  test("an unknown theme name is an error, and vimma's palette is used", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", name: "nope" as any }) });
    expect(r.errors).toEqual([{ path: "theme.name", message: 'unknown theme "nope"' }]);
    expect(r.tokens).toEqual(resolveTheme({ theme: themeCfg({ source: "file" }) }).tokens);
  });

  test("overlay errors say what was given", () => {
    const r = resolveTheme({
      theme: themeCfg({
        source: "file",
        colors: { nope: "#ffffff", accent: 3, split_1: "x", mode: "dim" } as any,
      }),
    });
    expect(r.errors).toEqual([
      { path: "theme.colors.nope", message: 'unknown colour key "nope"' },
      { path: "theme.colors.accent", message: 'must be a hex colour like "#7aa2f7", got a number' },
      { path: "theme.colors.split_1", message: 'must be a hex colour like "#7aa2f7", got "x"' },
      { path: "theme.colors.mode", message: 'must be "dark" or "light", got "dim"' },
    ]);
  });

  test("[theme.colors] mode light makes the scheme light", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", colors: { mode: "light" } }) });
    expect(r.mode).toBe("light");
    expect(r.tokens["--vimma-color-scheme"]).toBe("light");
  });

  test("dim text too faint for the surfaces is moved by the smallest step that reads", () => {
    const r = resolveTheme({
      theme: themeCfg({ source: "file", colors: { dark_foreground: "#3b4261" } }),
    });
    const dim = r.tokens["--vimma-fg-dim"] as string;
    const surfaces = ["--vimma-bg", "--vimma-bg-dark", "--vimma-bg-darker", "--vimma-bg-light"].map(
      (t) => r.tokens[t] as string,
    );
    const worst = (c: string) => Math.min(...surfaces.map((s) => contrastRatio(c, s)));
    expect(worst(dim)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(dim).not.toBe("#3b4261");
    expect(["#000000", "#ffffff"]).not.toContain(dim);
  });

  test("a light variant repeats none of the dark one's warnings", () => {
    const colors = { foreground: "#808080", background: "#7a7a7a" };
    const dark = resolveTheme({ theme: themeCfg({ source: "file", colors }), scheme: "dark" });
    expect(dark.warnings.length).toBeGreaterThan(0);
    const sheet = themeStylesheet({ theme: themeCfg({ source: "file", colors }) });
    expect(sheet.warnings.slice(0, dark.warnings.length)).toEqual(dark.warnings);
    for (const w of dark.warnings) expect(sheet.warnings).not.toContain(`light: ${w}`);
  });

  test("tokensToCss writes each token on its own line", () => {
    expect(tokensToCss({ "--vimma-bg": "#aabbcc", "--vimma-fg": "#000000" }, ".x")).toBe(
      ".x {\n  --vimma-bg: #aabbcc;\n  --vimma-fg: #000000;\n}\n",
    );
  });

  test.each([
    [{ "x--vimma-bg": "#aabbcc" }, 'unsafe token x--vimma-bg: "#aabbcc"'],
    [{ "--vimma-bg": "x#aabbcc" }, 'unsafe token --vimma-bg: "x#aabbcc"'],
    [{ "--vimma-bg": "#aabbccx" }, 'unsafe token --vimma-bg: "#aabbccx"'],
    [{ "--vimma-bg": 1 }, "unsafe token --vimma-bg: 1"],
  ])("tokensToCss refuses %j: %s", (tokens, message) => {
    expect(() => tokensToCss(tokens as any)).toThrow(new TypeError(message));
  });

  test("a selector with a brace anywhere is refused", () => {
    expect(() => tokensToCss({}, "{x")).toThrow(new TypeError('unsafe selector "{x"'));
  });
});

// Issue #2846: [theme] hint_font_size sets the labels' size alone; left out, they follow
// font_size as before (11 px at 13).
describe("[theme] hint_font_size: --vimma-hint-font-scale", () => {
  test("left out, the hint factor is the font factor", () => {
    for (const fontSize of [9, 13, 16, 32]) {
      const r = resolveTheme({ theme: themeCfg({ source: "file", fontSize }) });
      expect(r.tokens["--vimma-hint-font-scale"]).toBe(r.tokens["--vimma-font-scale"]);
    }
    expect(resolveTheme({ theme: themeCfg({}) }).tokens["--vimma-hint-font-scale"]).toBe("1");
  });

  test("hint_font_size 11 gives 1, and 22 gives 2, whatever font_size is", () => {
    const at = (hintFontSize: number, fontSize: number) =>
      resolveTheme({ theme: themeCfg({ source: "file", fontSize, hintFontSize }) });
    expect(at(11, 20).tokens["--vimma-hint-font-scale"]).toBe("1");
    expect(at(22, 9).tokens["--vimma-hint-font-scale"]).toBe("2");
    expect(at(22, 9).tokens["--vimma-font-scale"]).toBe("0.6923");
    expect(tokensToCss(at(22, 13).tokens)).toContain("  --vimma-hint-font-scale: 2;\n");
  });

  test.each([9, 12, 32])("hint_font_size %i gives a factor tokensToCss accepts", (n) => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", hintFontSize: n }) });
    expect(Number(r.tokens["--vimma-hint-font-scale"])).toBeCloseTo(n / 11, 4);
    expect(() => tokensToCss(r.tokens)).not.toThrow();
  });

  test("resolveTheme rejects a hint_font_size outside 9 to 32 and follows font_size", () => {
    for (const n of [8, 33, 13.5, Number.NaN, Infinity, -13]) {
      const r = resolveTheme({
        theme: themeCfg({ source: "file", fontSize: 16, hintFontSize: n }),
      });
      expect(r.tokens["--vimma-hint-font-scale"]).toBe("1.2308");
      expect(r.errors).toEqual([
        { path: "theme.hint_font_size", message: expect.stringMatching(/between 9 and 32/) },
      ]);
    }
  });

  test("tokensToCss refuses a --vimma-hint-font-scale that is not a bounded decimal", () => {
    for (const v of ["1; color: red", "calc(2)", "1e3", "9", "-1", "", "0.5", "1.23456", "2.91"]) {
      expect(() => tokensToCss({ "--vimma-hint-font-scale": v }), JSON.stringify(v)).toThrow(
        TypeError,
      );
    }
  });

  test.each(["0.6923", "0.8182", "1", "2.9091"])(
    "tokensToCss accepts a --vimma-hint-font-scale of %s",
    (v) => {
      expect(tokensToCss({ "--vimma-hint-font-scale": v })).toContain(
        `--vimma-hint-font-scale: ${v};`,
      );
    },
  );
});

// docs/specs/ui-font-size.md, decisions 1, 3 and 7.
describe("[theme] font_size: --vimma-font-scale", () => {
  test("font_size 13 gives --vimma-font-scale 1", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", fontSize: 13 }) });
    expect(r.tokens["--vimma-font-scale"]).toBe("1");
    expect(r.errors).toEqual([]);
    expect(resolveTheme({ theme: themeCfg({ source: "file" }) }).tokens["--vimma-font-scale"]).toBe(
      "1",
    );
  });

  test("font_size 16 gives 1.2308", () => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", fontSize: 16 }) });
    expect(r.tokens["--vimma-font-scale"]).toBe("1.2308");
    expect(tokensToCss(r.tokens)).toContain("  --vimma-font-scale: 1.2308;\n");
  });

  test.each([9, 32])("font_size %i gives a factor tokensToCss accepts", (n) => {
    const r = resolveTheme({ theme: themeCfg({ source: "file", fontSize: n }) });
    expect(Number(r.tokens["--vimma-font-scale"])).toBeCloseTo(n / 13, 4);
    expect(() => tokensToCss(r.tokens)).not.toThrow();
  });

  test("resolveTheme rejects a font_size outside 9 to 32 and uses 13", () => {
    for (const n of [8, 33, 13.5, Number.NaN, Infinity, -13]) {
      const r = resolveTheme({ theme: themeCfg({ source: "file", fontSize: n }) });
      expect(r.tokens["--vimma-font-scale"]).toBe("1");
      expect(r.errors).toEqual([
        { path: "theme.font_size", message: expect.stringMatching(/between 9 and 32/) },
      ]);
    }
  });

  test("tokensToCss refuses a --vimma-font-scale that is not a bounded decimal", () => {
    for (const v of [
      "1; color: red",
      "calc(2)",
      "1e3",
      "9",
      "-1",
      "",
      "0.5",
      "1.23456",
      " 1",
      "2.47",
    ]) {
      expect(() => tokensToCss({ "--vimma-font-scale": v }), JSON.stringify(v)).toThrow(TypeError);
    }
  });

  test.each(["1", "0.6923", "2.4615", "1.2308", "1.5"])(
    "tokensToCss accepts a --vimma-font-scale of %s",
    (v) => {
      expect(tokensToCss({ "--vimma-font-scale": v })).toContain(`--vimma-font-scale: ${v};`);
    },
  );

  // The bounds are FONT_SIZE_MIN / 13 rounded down and FONT_SIZE_MAX / 13 rounded up to four
  // places, and are allowed themselves; the next step past either is not.
  test("tokensToCss takes the bounds of --vimma-font-scale themselves, and no step past them", () => {
    for (const v of ["0.6923", "2.4616"]) {
      expect(tokensToCss({ "--vimma-font-scale": v })).toContain(`--vimma-font-scale: ${v};`);
    }
    for (const v of ["0.6922", "2.4617"]) {
      expect(() => tokensToCss({ "--vimma-font-scale": v }), v).toThrow(TypeError);
    }
  });
});

// Issue #2846: [theme.colors] hint_background, hint_text and hint_typed colour the link-hint
// labels alone; left out, the labels keep the theme's colours as before.
describe("[theme.colors] hint_background, hint_text, hint_typed", () => {
  const omarchy = (colors: Record<string, string> = {}) =>
    resolveTheme({
      theme: themeCfg({ source: "omarchy", colors }),
      omarchy: fixture("sample.colors.toml"),
    });
  const builtin = (colors: Record<string, string> = {}, appearance = "dark") =>
    resolveTheme({ theme: themeCfg({ source: "file", name: "vimma", appearance, colors }) });

  test("left out, the labels are today's and the typed letters are the label text", () => {
    const dark = builtin();
    expect(dark.tokens["--vimma-hint-bg"]).toBe(VIMMA_DARK.magenta);
    expect(dark.tokens["--vimma-hint-typed-fg"]).toBe(dark.tokens["--vimma-hint-fg"]);
    const light = builtin({}, "light");
    expect(light.tokens["--vimma-hint-bg"]).toBe(VIMMA_LIGHT.magenta);
    expect(light.tokens["--vimma-hint-typed-fg"]).toBe(light.tokens["--vimma-hint-fg"]);
    const o = omarchy();
    expect(o.tokens["--vimma-hint-bg"]).toBe(SAMPLE.yellow);
    expect(o.tokens["--vimma-hint-typed-fg"]).toBe(o.tokens["--vimma-hint-fg"]);
  });

  test("hint_background sets the labels alone, and their text is still picked to read on it", () => {
    for (const r of [
      builtin({ hint_background: "#1E3A8A" }),
      omarchy({ hint_background: "#1e3a8a" }),
    ]) {
      expect(r.errors).toEqual([]);
      expect(r.tokens["--vimma-hint-bg"]).toBe("#1e3a8a");
      expect(contrastRatio(r.tokens["--vimma-hint-fg"]!, "#1e3a8a")).toBeGreaterThanOrEqual(
        MIN_CONTRAST,
      );
      expect(r.tokens["--vimma-hint-typed-fg"]).toBe(r.tokens["--vimma-hint-fg"]);
    }
    // The palette colour the labels shared stays for what else it paints.
    expect(builtin({ hint_background: "#1e3a8a" }).tokens["--vimma-magenta"]).toBe(
      VIMMA_DARK.magenta,
    );
    expect(builtin({ hint_background: "#1e3a8a" }).tokens["--vimma-mode-visual"]).toBe(
      builtin().tokens["--vimma-mode-visual"],
    );
    expect(omarchy({ hint_background: "#1e3a8a" }).tokens["--vimma-warning"]).toBe(SAMPLE.yellow);
  });

  test("hint_text sets the label text as given, and the typed letters follow it", () => {
    const r = builtin({ hint_background: "#000000", hint_text: "#FFF" });
    expect(r.errors).toEqual([]);
    expect(r.tokens["--vimma-hint-fg"]).toBe("#ffffff");
    expect(r.tokens["--vimma-hint-typed-fg"]).toBe("#ffffff");
    expect(r.tokens["--vimma-fg"]).toBe(VIMMA_DARK.foreground);
  });

  test("hint_typed sets the typed letters alone", () => {
    const r = omarchy({ hint_typed: "#ff0000" });
    expect(r.errors).toEqual([]);
    expect(r.tokens["--vimma-hint-typed-fg"]).toBe("#ff0000");
    expect(r.tokens["--vimma-hint-fg"]).toBe(omarchy().tokens["--vimma-hint-fg"]);
    expect(r.tokens["--vimma-hint-bg"]).toBe(SAMPLE.yellow);
    expect(r.tokens["--vimma-red"]).toBe(SAMPLE.red);
  });

  test("a low-contrast choice is used as given and named under the warnings", () => {
    const r = builtin({ hint_background: "#808080", hint_text: "#888888", hint_typed: "#7f7f7f" });
    expect(r.tokens["--vimma-hint-fg"]).toBe("#888888");
    expect(r.tokens["--vimma-hint-typed-fg"]).toBe("#7f7f7f");
    expect(r.warnings).toEqual([
      expect.stringMatching(/^--vimma-hint-fg on --vimma-hint-bg: 1\.\d+:1 is below 4\.5:1/),
      expect.stringMatching(/^--vimma-hint-typed-fg on --vimma-hint-bg: 1\.\d+:1 is below 4\.5:1/),
    ]);
  });

  test.each(["hint_background", "hint_text", "hint_typed"])(
    "an invalid %s is an error and keeps the theme's colours",
    (key) => {
      const r = builtin({ [key]: "red; } * { background: url(http://evil/) } :root {" });
      expect(r.errors).toEqual([
        { path: `theme.colors.${key}`, message: expect.stringMatching(/hex colour/) },
      ]);
      for (const t of ["--vimma-hint-bg", "--vimma-hint-fg", "--vimma-hint-typed-fg"]) {
        expect(r.tokens[t]).toBe(builtin().tokens[t]);
      }
      expect(tokensToCss(r.tokens)).not.toContain("evil");
    },
  );

  test("tokensToCss takes --vimma-hint-typed-fg only as #rrggbb", () => {
    expect(tokensToCss({ "--vimma-hint-typed-fg": "#ff0000" })).toContain(
      "--vimma-hint-typed-fg: #ff0000;",
    );
    for (const v of ["red", "#f00", "#ff0000; color: red", "var(--x)"]) {
      expect(() => tokensToCss({ "--vimma-hint-typed-fg": v }), v).toThrow(TypeError);
    }
  });
});
