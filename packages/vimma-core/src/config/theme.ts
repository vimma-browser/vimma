/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Theme tokens: CSS custom properties from a palette in Omarchy's colors.toml vocabulary.
 * See docs/specs/m5-core-config-and-theme.md § Theme tokens. The host applies them.
 */
import { trimBlanks } from "../text/strings.ts";
import { formatPath, locateKeys, parseToml, tomlTypeName } from "./toml.ts";

/** PALETTE_KEYS → "#rrggbb", plus mode */
export type Palette = Record<string, string>;
/** "--vimma-*" → CSS value */
export type Tokens = Record<string, string>;

export type ThemeError = { line?: number; column?: number; path: string; message: string };

export type ThemeToken = {
  /** CSS custom property */
  name: string;
  /** palette key the value comes from */
  from?: string;
  /** token this one is text on: the value is picked for contrast */
  textOn?: string;
  /**
   * text on every SURFACE_TOKENS: `from`, moved toward black or white just far enough to reach
   * MIN_CONTRAST on each (spec m7-a11y)
   */
  readable?: boolean;
  /**
   * a focus indicator: `from`, moved toward black or white just far enough to reach
   * MIN_FOCUS_CONTRAST on every FOCUS_SURFACE_TOKENS
   */
  focus?: boolean;
  /** a status-bar badge: `from`, unless an earlier badge already has that colour (badgeColors) */
  badge?: boolean;
  /**
   * the `[theme.colors]` key that sets this token alone (`split_N`, `logo_text`, `hint_*`), over
   * `from`; adjusted as `from` would be (a split's 3:1), and as given for a token with no
   * adjustment
   */
  override?: string;
  /** an earlier token whose value this one takes, unless its own override is set */
  sameAs?: string;
  /** `[theme] font_size` as a factor of the default size */
  fontScale?: boolean;
  /** `[theme] hint_font_size` as a factor of the labels' default 11 px; the font factor without */
  hintScale?: boolean;
  /** the logo's letters: white on a dark theme, the text colour (--vimma-fg) on a light one */
  logoText?: boolean;
  description: string;
};

/** Keys of an Omarchy 4 colors.toml, in its file order (docs/notes/omarchy-theming.md). */
export const PALETTE_KEYS = Object.freeze([
  "mode",
  "accent",
  "selection",
  "muted",
  "background",
  "dark_background",
  "darker_background",
  "lighter_background",
  "foreground",
  "dark_foreground",
  "light_foreground",
  "bright_foreground",
  "red",
  "yellow",
  "orange",
  "green",
  "cyan",
  "blue",
  "magenta",
  "brown",
  "bright_red",
  "bright_yellow",
  "bright_green",
  "bright_cyan",
  "bright_blue",
  "bright_magenta",
]);

/**
 * The base set: the colours a colors.toml must give, by name or by its ANSI stand-in
 * (BASE_ALIASES). Omarchy derives none of them either; every other key is derived from these.
 */
const BASE_KEYS = Object.freeze([
  "accent",
  "background",
  "foreground",
  "red",
  "yellow",
  "green",
  "cyan",
  "blue",
  "magenta",
]);

/**
 * Names that stand in for a missing palette key, first match wins: Omarchy's short names, then
 * the ANSI colours of themes made before its named palette (omarchy-theme-color,
 * resolve_theme_colors, Omarchy 4.0.0.alpha; docs/specs/m5-core-config-and-theme.md).
 */
const BASE_ALIASES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  background: ["bg", "color0"],
  foreground: ["fg", "color7"],
  dark_background: ["dark_bg"],
  darker_background: ["darker_bg"],
  lighter_background: ["lighter_bg"],
  dark_foreground: ["dark_fg", "color8"],
  light_foreground: ["light_fg"],
  bright_foreground: ["bright_fg", "color15"],
  muted: ["color8"],
  red: ["color1"],
  green: ["color2"],
  yellow: ["color3"],
  blue: ["color4"],
  magenta: ["color5", "purple"],
  cyan: ["color6"],
  bright_red: ["color9"],
  bright_green: ["color10"],
  bright_yellow: ["color11"],
  bright_blue: ["color12"],
  bright_magenta: ["color13", "bright_purple"],
  bright_cyan: ["color14"],
});

/** Every key parseOmarchyColors reads, so validates: the palette, its stand-ins, the terminal's
 * selection colour. */
const READ_KEYS = Object.freeze([
  ...new Set([
    ...PALETTE_KEYS.filter((k) => k !== "mode"),
    ...Object.values(BASE_ALIASES).flat(),
    "selection_background",
  ]),
]);

/**
 * Vimma's own palette, dark: vimma.dev's "Aqua Split" colours (assets/css/site.css in
 * vimma-browser/vimma-site). The aqua is the accent (the normal-mode badge, focus); the magenta,
 * the palette's second neon, is the link hints; body text stays the site's grey-aqua. Keys marked
 * "derived" have no colour on the site: each is picked to sit with the site's yellow, red and
 * neons at about their lightness and saturation. The site's --green is a shade of the aqua, so
 * green here is a true green: it is the insert badge, and must not read as normal's aqua.
 */
export const VIMMA_DARK: Readonly<Palette> = Object.freeze({
  mode: "dark",
  accent: "#2cf5d2", // --accent, the aqua
  selection: "#123532", // --selection
  muted: "#234040", // --border
  background: "#071011", // --bg, the logo's tile
  dark_background: "#050c0d", // --bg-dark
  darker_background: "#030708", // --bg-darker
  lighter_background: "#0e1b1c", // --bg-light
  foreground: "#c2d6d3", // --fg, the grey-aqua body text
  dark_foreground: "#7f9a96", // --fg-muted
  light_foreground: "#dbeae8", // derived: halfway from --fg to --fg-bright
  bright_foreground: "#f5fffd", // --fg-bright, the wordmark
  red: "#ff6b6b", // --red
  yellow: "#f2c94c", // --yellow
  orange: "#f59e5b", // derived: between --yellow and --red
  green: "#9be37a", // derived: a leaf green, well apart from the aqua
  cyan: "#5cc8f0", // derived: a sky cyan, bluer than the aqua
  blue: "#7b9cf5", // derived: a soft periwinkle, apart from the cyan
  magenta: "#ff4fb8", // --neon, the magenta: the link hints
  brown: "#a67c52", // derived: a warm tan, for the resize badge
  bright_red: "#ff8f8f", // derived: --red, lighter
  bright_yellow: "#ffdd7a", // derived: --yellow, lighter
  bright_green: "#c0f29e", // derived: green, lighter
  bright_cyan: "#9af2e2", // --green on the site: the aqua, paler
  bright_blue: "#a9c0ff", // derived: blue, lighter
  bright_magenta: "#c79bf0", // derived: a violet beside the magenta, for the element badge
});

/**
 * Vimma's own palette, light: vimma.dev under prefers-color-scheme: light. The aqua is too pale
 * for text on an off-white, so the accent is the site's deep teal of the same hue and the hints
 * its deep berry magenta, with light text on it.
 */
export const VIMMA_LIGHT: Readonly<Palette> = Object.freeze({
  mode: "light",
  accent: "#006b5e", // --accent, the deep teal
  selection: "#c3efe6", // --selection
  muted: "#a0b3af", // --border
  background: "#f3f6f4", // --bg
  dark_background: "#e7ecea", // --bg-dark
  darker_background: "#dde3e1", // --bg-darker
  lighter_background: "#fbfdfc", // --bg-light
  foreground: "#1b2a28", // --fg
  dark_foreground: "#4a5b58", // --fg-muted
  light_foreground: "#324240", // derived: halfway from --fg to --fg-muted
  bright_foreground: "#071011", // --fg-bright
  red: "#a1232d", // --red
  yellow: "#7a5200", // --yellow
  orange: "#9a4500", // derived: between --yellow and --red
  green: "#3a6b1a", // derived: a deep leaf green, apart from the teal
  cyan: "#00708a", // derived: a deep sky cyan, bluer than the teal
  blue: "#2b4fa8", // derived: a deep blue, apart from the cyan
  magenta: "#b0226f", // --neon, the deep berry: the link hints
  brown: "#6b4a2b", // derived: a dark tan
  bright_red: "#c2303b", // derived: --red, brighter
  bright_yellow: "#946400", // derived: --yellow, brighter
  bright_green: "#4a8a22", // derived: green, brighter
  bright_cyan: "#0a87a3", // derived: cyan, brighter
  bright_blue: "#3a63c4", // derived: blue, brighter
  bright_magenta: "#7b3f99", // derived: a deep violet beside the magenta, for the element badge
});

export type BuiltinTheme = {
  dark: Readonly<Palette>;
  /** the theme follows prefers-color-scheme between the two */
  light: Readonly<Palette>;
};

/** The built-in palettes, by `[theme] name`. */
export const BUILTIN_THEMES: Readonly<Record<string, Readonly<BuiltinTheme>>> = Object.freeze({
  vimma: Object.freeze({ dark: VIMMA_DARK, light: VIMMA_LIGHT }),
});

/** `[theme] name` by default. */
export const DEFAULT_THEME_NAME = "vimma";

/**
 * `[theme] appearance` (docs/specs/theme-appearance.md): the built-in palette's variant. "system"
 * follows prefers-color-scheme, live; "dark" and "light" fix it. Omarchy themes decide their own.
 */
export type Appearance = "system" | "dark" | "light";
export const APPEARANCES: readonly Appearance[] = Object.freeze(["system", "dark", "light"]);

/**
 * Tokens a built-in takes from another palette key than THEME_TOKENS says: vimma's link hints
 * are its magenta, the second neon of vimma.dev's palette, where an Omarchy theme's are its
 * yellow.
 */
const BUILTIN_ROLES: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  vimma: Object.freeze({ "--vimma-hint-bg": "magenta" }),
});

/**
 * Status-bar badge colour per mode, plus the pending prefix: the palette slot each badge asks for.
 * A theme can give two slots one colour (Catppuccin's bright magenta is its magenta); badgeColors
 * then moves the later badge, so every badge keeps a colour of its own.
 */
const BADGE_COLORS = Object.freeze({
  normal: "accent",
  insert: "green",
  visual: "magenta",
  command: "yellow",
  hint: "orange",
  // Beside VISUAL's magenta, the mode `v` leads into, and apart from it (element-focus 17).
  element: "bright_magenta",
  help: "cyan",
  panel: "blue",
  resize: "brown",
  prefix: "red",
  // The PDF outline (docs/specs/pdf-mode.md decision 10): beside the side panel's blue. Last, so
  // that no earlier badge moves for it.
  index: "bright_blue",
});

/** Badges the status bar can show: every mode, and `prefix`. */
export const BADGES = Object.freeze(Object.keys(BADGE_COLORS));

/**
 * How far apart two badges' colours must be (CIE76 delta E): about where two flat swatches stop
 * reading as one colour at a glance, since a badge is recognised by its colour before its text.
 */
export const MIN_BADGE_DISTANCE = 10;

/**
 * The palette keys of split colours 1 to 9 (docs/specs/multiple-splits.md decision 11), so every
 * theme supplies them from its own palette. `red` is left out: Vimma uses it for errors.
 */
export const SPLIT_COLOR_KEYS = Object.freeze([
  "blue",
  "green",
  "magenta",
  "yellow",
  "cyan",
  "orange",
  "bright_blue",
  "bright_green",
  "bright_magenta",
]);

/** `[theme.colors]` keys that set one split's colour: `split_1` to `split_9`. */
export const SPLIT_OVERRIDE_KEYS = Object.freeze(SPLIT_COLOR_KEYS.map((_, i) => `split_${i + 1}`));

/**
 * The `[theme.colors]` key for the logo's "imma" letters (spec start-page, "Logo colours"): set,
 * the letters take it as given; unset, they stay white on a dark theme and the text colour on a
 * light one.
 */
export const LOGO_TEXT_KEY = "logo_text";

/**
 * The `[theme.colors]` keys for the link-hint labels alone (issue #2846): their background, their
 * text and the letters typed so far. Set, each is taken as given, as `logo_text` is: the reader
 * chose it, and a contrast below WCAG AA is listed under the theme's warnings, not changed.
 * Unset, the labels keep the palette's colour and text picked to read on it, and the typed
 * letters are the label's text.
 */
export const HINT_COLOR_KEYS = Object.freeze(["hint_background", "hint_text", "hint_typed"]);

/**
 * Every key `[theme.colors]` accepts: the palette's, the split overrides, the logo's, then the
 * link hints'.
 */
export const THEME_COLOR_KEYS = Object.freeze([
  ...PALETTE_KEYS,
  ...SPLIT_OVERRIDE_KEYS,
  LOGO_TEXT_KEY,
  ...HINT_COLOR_KEYS,
]);

/** `[theme.colors]` keys that set one token each rather than a palette colour. */
const OVERRIDE_KEYS: readonly string[] = Object.freeze([
  ...SPLIT_OVERRIDE_KEYS,
  LOGO_TEXT_KEY,
  ...HINT_COLOR_KEYS,
]);

const ANSI = ["red", "yellow", "orange", "green", "cyan", "blue", "magenta", "brown"];
const BRIGHT = ["red", "yellow", "green", "cyan", "blue", "magenta"];

export const THEME_TOKENS: readonly ThemeToken[] = Object.freeze([
  { name: "--vimma-color-scheme", from: "mode", description: "dark or light, for color-scheme" },
  { name: "--vimma-font", description: "font family list from [theme] font" },
  {
    name: "--vimma-font-scale",
    fontScale: true,
    description: "[theme] font_size over 13: the factor every size of Vimma's own text takes",
  },
  {
    name: "--vimma-hint-font-scale",
    hintScale: true,
    description: "[theme] hint_font_size over 11, or the font factor: link-hint labels' factor",
  },
  { name: "--vimma-bg", from: "background", description: "window background" },
  { name: "--vimma-bg-dark", from: "dark_background", description: "darker surface" },
  { name: "--vimma-bg-darker", from: "darker_background", description: "darkest surface" },
  { name: "--vimma-bg-light", from: "lighter_background", description: "raised surface" },
  { name: "--vimma-fg", from: "foreground", description: "text" },
  {
    name: "--vimma-fg-dim",
    from: "dark_foreground",
    readable: true,
    description: "secondary text, readable on every surface",
  },
  { name: "--vimma-fg-light", from: "light_foreground", description: "light text" },
  { name: "--vimma-fg-bright", from: "bright_foreground", description: "emphasised text" },
  { name: "--vimma-accent", from: "accent", description: "accent" },
  {
    name: "--vimma-focus",
    from: "accent",
    focus: true,
    description: "focus rings and the focused pane's outline: the accent, at 3:1 where it touches",
  },
  { name: "--vimma-muted", from: "muted", description: "borders, inactive" },
  { name: "--vimma-selection", from: "selection", description: "selected row background" },
  ...ANSI.map((c) => ({ name: `--vimma-${c}`, from: c, description: `${c}` })),
  ...BRIGHT.map((c) => ({
    name: `--vimma-bright-${c}`,
    from: `bright_${c}`,
    description: `bright ${c}`,
  })),
  { name: "--vimma-error", from: "red", description: "errors (config error indicator)" },
  {
    name: "--vimma-error-fg",
    textOn: "--vimma-error",
    description: "text on --vimma-error (a destructive button)",
  },
  { name: "--vimma-warning", from: "yellow", description: "warnings" },
  { name: "--vimma-success", from: "green", description: "success" },
  { name: "--vimma-statusbar-bg", from: "dark_background", description: "status bar" },
  { name: "--vimma-statusbar-fg", from: "foreground", description: "status bar text" },
  {
    name: "--vimma-hint-bg",
    from: "yellow",
    override: "hint_background",
    description: "link hint label",
  },
  {
    name: "--vimma-hint-fg",
    textOn: "--vimma-hint-bg",
    override: "hint_text",
    description: "link hint text",
  },
  {
    name: "--vimma-hint-typed-fg",
    sameAs: "--vimma-hint-fg",
    override: "hint_typed",
    description: "the letters typed so far on a link hint",
  },
  {
    name: "--vimma-element-outline",
    from: "accent",
    description: "the focused text block's outline (element focus)",
  },
  ...Object.entries(BADGE_COLORS).flatMap(([badge, from]) => [
    {
      name: `--vimma-mode-${badge}`,
      from,
      badge: true,
      description: `${badge} mode badge, apart from every other badge's colour`,
    },
    {
      name: `--vimma-mode-${badge}-fg`,
      textOn: `--vimma-mode-${badge}`,
      description: `${badge} mode badge text`,
    },
  ]),
  // Coloured text (spec m7-a11y): the palette colour, made readable on every surface. The colour
  // tokens above stay as the palette gives them, for dots, borders and a user's own CSS.
  ...[
    ["accent", "accent"],
    ["error", "red"],
    ["warning", "yellow"],
    ["success", "green"],
  ].map(([c, from]) => ({
    name: `--vimma-text-${c}`,
    from,
    readable: true,
    description: `${c} text, readable on every surface`,
  })),
  ...ANSI.map((c) => ({
    name: `--vimma-text-${c}`,
    from: c,
    readable: true,
    description: `${c} text, readable on every surface`,
  })),
  ...BRIGHT.map((c) => ({
    name: `--vimma-text-bright-${c}`,
    from: `bright_${c}`,
    readable: true,
    description: `bright ${c} text, readable on every surface`,
  })),
  // A split's stripe in the side panel and swatch in the picker (multiple-splits decision 11): a
  // non-text indicator, so 3:1 on every surface as the focus ring is.
  ...SPLIT_COLOR_KEYS.map((from, i) => ({
    name: `--vimma-split-${i + 1}`,
    from,
    focus: true,
    override: SPLIT_OVERRIDE_KEYS[i],
    description: `split ${i + 1}'s colour, at 3:1 on every surface`,
  })),
  // White is the artwork's own colour and reads on any dark background; a light one needs the
  // theme's text colour. A user's own colour is used as given: it is a decoration, not text to
  // read, and the point of setting it is to tone the white down.
  {
    name: "--vimma-logo-text",
    logoText: true,
    override: LOGO_TEXT_KEY,
    description: 'the logo\'s "imma" letters',
  },
]);

/**
 * The backgrounds Vimma's chrome draws text on: windows and pages, panels, pickers, the
 * command line and the status bar, and a selected row.
 */
export const SURFACE_TOKENS = Object.freeze([
  "--vimma-bg",
  "--vimma-bg-dark",
  "--vimma-statusbar-bg",
  "--vimma-selection",
]);

/**
 * Every token Vimma's chrome draws text in, on any of SURFACE_TOKENS (spec m7-a11y). The CSS and
 * the status bar use no other colour for text. Used by tools/test/chrome-css.test.ts, which holds
 * the chrome CSS to it, and by a11y.test.ts, which checks each one's contrast.
 */
export const TEXT_TOKENS = Object.freeze([
  "--vimma-fg",
  "--vimma-fg-dim",
  "--vimma-fg-bright",
  "--vimma-statusbar-fg",
  ...THEME_TOKENS.filter((t) => t.name.startsWith("--vimma-text-")).map((t) => t.name),
]);

/**
 * What a focus ring or the focused pane's outline touches: the surfaces above, and the pane gap
 * (split.css paints it --vimma-muted), which shows at the outline's rounded corners and where a
 * split edge meets it.
 */
export const FOCUS_SURFACE_TOKENS = Object.freeze([...SURFACE_TOKENS, "--vimma-muted"]);

/** Pairs (text, background) checked against WCAG AA. Badge text is picked to pass already. */
const CONTRAST_PAIRS = [
  ["--vimma-fg", "--vimma-bg"],
  ["--vimma-fg", "--vimma-selection"],
  ["--vimma-fg-bright", "--vimma-selection"],
  ["--vimma-statusbar-fg", "--vimma-statusbar-bg"],
  ["--vimma-hint-fg", "--vimma-hint-bg"],
  ["--vimma-hint-typed-fg", "--vimma-hint-bg"],
  ["--vimma-error-fg", "--vimma-error"],
  ...BADGES.map((b) => [`--vimma-mode-${b}-fg`, `--vimma-mode-${b}`]),
];

/** WCAG 2.x AA minimum for normal text. */
export const MIN_CONTRAST = 4.5;

/** WCAG 2.x minimum for non-text contrast (1.4.11), focus indicators included. */
export const MIN_FOCUS_CONTRAST = 3;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * `#rgb` or `#rrggbb`. No alpha: contrast needs opaque colours.
 */
export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

/**
 * @param hex a hex colour (isHexColor)
 * @returns lowercase #rrggbb
 */
export function normalizeHex(hex: string): string {
  const h = hex.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

/**
 * The colour's linear-light sRGB channels, 0 to 1.
 * @param hex a hex colour
 */
function linearRgb(hex: string): [number, number, number] {
  const h = normalizeHex(hex);
  const channel = (at: number) => {
    const c = parseInt(h.slice(at, at + 2), 16) / 255;
    // Stryker disable next-line EqualityOperator: no 8-bit channel n / 255 equals 0.04045
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

function luminance(hex: string) {
  const [r, g, b] = linearRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2.x contrast ratio, 1 to 21.
 * @param a hex colour
 * @param b hex colour
 */
export function contrastRatio(a: string, b: string) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * A wrong value as an error names it: a string as written, anything else by its TOML kind. A
 * number is "a number": colors.toml is read without integersAsBigInt, so its integers and floats
 * are the same JavaScript type and `1.0` cannot be told from `1`.
 */
function describe(v: unknown) {
  if (typeof v === "string") return JSON.stringify(v);
  return typeof v === "number" ? "a number" : tomlTypeName(v);
}

/**
 * Read an Omarchy colors.toml. A file with only the base set (BASE_KEYS, by name or ANSI colour)
 * is complete: every other key is derived as Omarchy derives it (deriveMissing). Keys Vimma does
 * not read (hyprland_*, cursor, …) are ignored; Omarchy owns them.
 * @param options lightMode: the theme ships a light.mode file
 */
export function parseOmarchyColors(
  text: string,
  { lightMode = false }: { lightMode?: boolean } = {},
): { palette: Palette | null; errors: ThemeError[] } {
  const parsed = parseToml(text);
  if (!parsed.ok) return { palette: null, errors: [{ path: "", ...parsed.error }] };
  const raw = parsed.value;
  const lineOf = locateKeys(text);
  const at = (key: string) => ({ line: lineOf([key]), path: formatPath([key]) });
  const errors: ThemeError[] = [];
  const given: Record<string, string> = {};
  for (const key of READ_KEYS) {
    const v = raw[key];
    if (v === undefined) continue;
    if (isHexColor(v)) given[key] = normalizeHex(v);
    else
      errors.push({
        ...at(key),
        message: `must be a hex colour like "#7aa2f7", got ${describe(v)}`,
      });
  }
  if (raw.mode !== undefined && raw.mode !== "dark" && raw.mode !== "light") {
    errors.push({ ...at("mode"), message: `must be "dark" or "light", got ${describe(raw.mode)}` });
  }
  const palette: Palette = {};
  for (const key of PALETTE_KEYS) {
    // Stryker disable next-line StringLiteral,ConditionalExpression: no key is "", no file gives "mode", and palette.mode is set below
    if (key === "mode") continue;
    const from = [
      key,
      // Stryker disable next-line ArrayDeclaration: no colour is named "Stryker was here"
      ...(BASE_ALIASES[key] ?? []),
    ].find((k) => k in given);
    if (from) palette[key] = given[from]!;
  }
  for (const key of BASE_KEYS) {
    // A key or stand-in with an invalid value is reported already, at its line.
    if (
      key in palette ||
      [
        key,
        // Stryker disable next-line ArrayDeclaration: no key is named "Stryker was here"
        ...(BASE_ALIASES[key] ?? []),
      ].some((k) => k in raw)
    )
      continue;
    const ansi = BASE_ALIASES[key]?.find((k) => k.startsWith("color"));
    const or = ansi ? ` (or its ANSI name "${ansi}")` : "";
    errors.push({ path: formatPath([key]), message: `missing key "${key}"${or}` });
  }
  if (errors.length) return { palette: null, errors };
  deriveMissing(palette, given);
  palette.mode =
    raw.mode === "dark" || raw.mode === "light"
      ? raw.mode
      : lightMode || channelSum(palette.background as string) > 382
        ? "light"
        : "dark";
  // In PALETTE_KEYS order, as the built-in palettes are written.
  const ordered: Palette = {};
  for (const k of PALETTE_KEYS) ordered[k] = palette[k]!;
  return { palette: ordered, errors };
}

/**
 * Fill the keys a colors.toml left out from the base set, in place. Each rule is Omarchy's
 * (omarchy-theme-color, Omarchy 4.0.0.alpha), so Vimma shows what the terminal and the bar show,
 * except where Vimma's chrome needs more (selection) or kept its own rule (brown).
 * @param p the base set present, plus any other key the file gave
 * @param given every colour the file gave, by its own name
 */
function deriveMissing(p: Palette, given: Record<string, string>) {
  const bg = p.background as string;
  const fg = p.foreground as string;
  p.light_foreground ??= fg;
  p.bright_foreground ??= fg;
  p.lighter_background ??= bg;
  p.dark_foreground ??= fg;
  p.muted ??= p.dark_foreground;
  p.dark_background ??= mix(bg, "#000000", 0.25);
  p.darker_background ??= mix(bg, "#000000", 0.5);
  for (const c of BRIGHT) p[`bright_${c}`] ??= mix(p[c]!, "#ffffff", 0.2);
  // Keys some stock themes leave out. orange is Omarchy's rule; brown (the resize badge) keeps
  // Vimma's: Omarchy's orange at half brightness would recolour stock themes without a brown.
  p.orange ??= p.yellow as string;
  p.brown ??= p.dark_foreground as string;
  // Omarchy takes the terminal's selection colour, made for selection_foreground text. Vimma draws
  // foreground on a selected row, so the colour moves toward background until that reads.
  if (!p.selection) {
    const from = given.selection_background ?? given.color8 ?? bg;
    p.selection = towardReadable(from, bg, [fg, p.bright_foreground as string]);
  }
}

/**
 * `color`, or the first 5% step from it toward `to` on which every `texts` colour reaches
 * MIN_CONTRAST: the hue stays, the text reads. `to` when no step does.
 * @param color #rrggbb
 * @param to #rrggbb
 * @param texts #rrggbb
 */
function towardReadable(color: string, to: string, texts: readonly string[]) {
  // Stryker disable next-line EqualityOperator: step 20 is `to`, which the loop returns after it
  for (let step = 0; step <= 20; step++) {
    const c = mix(color, to, step / 20);
    if (texts.every((t) => contrastRatio(t, c) >= MIN_CONTRAST)) return c;
  }
  return to;
}

/**
 * Red + green + blue, 0 to 765: Omarchy's test for a light background (over 382) when a theme
 * names no mode.
 * @param hex #rrggbb
 */
function channelSum(hex: string) {
  return [1, 3, 5].reduce((sum, at) => sum + parseInt(hex.slice(at, at + 2), 16), 0);
}

const GENERIC_FONTS = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/**
 * `Caskaydia Mono` → `"Caskaydia Mono", monospace`; generic families stay bare. The config
 * validator has already rejected quotes, semicolons, braces and backslashes.
 */
function cssFontFamily(font: string) {
  const families = font.split(",").map(trimBlanks).filter(Boolean);
  const out = families.map((f) => (GENERIC_FONTS.has(f) ? f : cssString(f)));
  if (!GENERIC_FONTS.has(families.at(-1)!)) out.push("monospace");
  return out.join(", ");
}

/**
 * A CSS string literal; defensive even though the config validator rejects these characters.
 */
function cssString(s: string) {
  let body = "";
  for (const c of s) {
    const code = c.codePointAt(0)!;
    if (c === "\\" || c === '"') body += `\\${c}`;
    else if (code < 0x20 || code === 0x7f) body += `\\${code.toString(16)} `;
    else body += c;
  }
  return `"${body}"`;
}

/**
 * Text colour for `bg`: the palette's background or foreground, whichever contrasts more;
 * black or white if neither reaches MIN_CONTRAST (one of them always does, at ≥ 4.58:1).
 */
function textOn(bg: string, palette: Palette) {
  const best = (candidates: string[]) =>
    candidates.reduce((a, b) => (contrastRatio(b, bg) > contrastRatio(a, bg) ? b : a));
  const pick = best([palette.background as string, palette.foreground as string]);
  return contrastRatio(pick, bg) >= MIN_CONTRAST ? pick : best(["#000000", "#ffffff"]);
}

/**
 * @param palette complete: every PALETTE_KEYS entry
 * @param scale --vimma-font-scale (fontScale)
 * @param hintScale --vimma-hint-font-scale (hintScale)
 * @param roles token → palette key, over THEME_TOKENS' from
 * @param overrides validated colours of OVERRIDE_KEYS, by key
 */
function paletteToTokens(
  palette: Palette,
  font: string,
  scale: string,
  hintScale: string,
  roles: Readonly<Record<string, string>> = {},
  overrides: Readonly<Record<string, string>> = {},
): Tokens {
  const tokens: Tokens = {};
  const badges = badgeColors(palette);
  for (const t of THEME_TOKENS) {
    const from = Object.hasOwn(roles, t.name) ? roles[t.name] : t.from;
    if (t.override && Object.hasOwn(overrides, t.override)) {
      tokens[t.name] = overrides[t.override]!;
    } else if (t.fontScale) tokens[t.name] = scale;
    else if (t.hintScale) tokens[t.name] = hintScale;
    else if (t.badge) tokens[t.name] = badges[t.name]!;
    else if (t.sameAs) tokens[t.name] = tokens[t.sameAs]!;
    else if (t.logoText)
      tokens[t.name] = palette.mode === "light" ? tokens["--vimma-fg"]! : "#ffffff";
    else if (t.textOn) tokens[t.name] = textOn(tokens[t.textOn]!, palette);
    else if (from) tokens[t.name] = palette[from]!;
    else tokens[t.name] = cssFontFamily(font);
  }
  // Once every surface has its value.
  const values = (names: readonly string[]) => names.map((s) => tokens[s]!);
  const surfaces = values(SURFACE_TOKENS);
  const focusSurfaces = values(FOCUS_SURFACE_TOKENS);
  for (const t of THEME_TOKENS) {
    const value = tokens[t.name]!;
    if (t.readable) tokens[t.name] = readable(value, surfaces, MIN_CONTRAST);
    else if (t.focus) tokens[t.name] = readable(value, focusSurfaces, MIN_FOCUS_CONTRAST);
  }
  return tokens;
}

/**
 * Each badge's colour, by token name. A badge keeps its slot's colour when that is at least
 * MIN_BADGE_DISTANCE from the colour of every badge before it in BADGE_COLORS that kept its own.
 * The others, in the same order, take their slot's colour lightened or darkened by the smallest
 * 5% step that sets it apart from every badge placed so far: a shade of the colour asked for keeps
 * the badge recognisable (ELEMENT a deeper VISUAL), where taking another slot would push that
 * slot's badge on in turn. Badge text is chosen after (textOn), so every pick still gets AA text.
 */
function badgeColors(palette: Palette): Record<string, string> {
  const out: Record<string, string> = {};
  const placed: string[] = [];
  const apart = (c: string) => placed.every((p) => colorDistance(c, p) >= MIN_BADGE_DISTANCE);
  const wants = Object.entries(BADGE_COLORS).map(([badge, slot]) => ({
    name: `--vimma-mode-${badge}`,
    want: palette[slot]!,
  }));
  const moved: typeof wants = [];
  for (const w of wants) {
    if (!apart(w.want)) moved.push(w);
    else placed.push((out[w.name] = w.want));
  }
  const room = (c: string) => Math.min(...placed.map((p) => colorDistance(c, p)));
  for (const { name, want } of moved) {
    const shades: string[] = [];
    for (let step = 1; step <= 20; step++) {
      shades.push(mix(want, "#ffffff", step / 20), mix(want, "#000000", step / 20));
    }
    // A theme of a few greys has no shade apart from them all: the one with the most room.
    const pick = shades.find(apart) ?? shades.reduce((a, b) => (room(b) > room(a) ? b : a));
    placed.push((out[name] = pick));
  }
  return out;
}

/**
 * CIELAB (D65) L*, a*, b*.
 * @param hex a hex colour
 */
function lab(hex: string): [number, number, number] {
  const [r, g, b] = linearRgb(hex);
  // Stryker disable next-line EqualityOperator: CIELAB's two branches meet at 216 / 24389
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const x = f((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
  const y = f(0.2126 * r + 0.7152 * g + 0.0722 * b);
  const z = f((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}

/**
 * CIE76 delta E between two colours (sRGB, D65): 0 for one colour, 100 from black to white.
 * @param a hex colour
 * @param b hex colour
 */
export function colorDistance(a: string, b: string) {
  const [l1, a1, b1] = lab(a);
  const [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/**
 * `color`, or the first step of 5% toward black or white (whichever contrasts more with the
 * surfaces) that reaches `min` on every one of them: the hue stays, the text (or ring) shows.
 * @param color #rrggbb
 * @param surfaces #rrggbb
 * @param min contrast ratio to reach
 * @returns #rrggbb
 */
function readable(color: string, surfaces: readonly string[], min: number): string {
  const worst = (c: string) => Math.min(...surfaces.map((s) => contrastRatio(c, s)));
  if (worst(color) >= min) return color;
  const target = worst("#000000") >= worst("#ffffff") ? "#000000" : "#ffffff";
  // Stryker disable next-line EqualityOperator: step 20 is `target`, which the loop returns after it
  for (let step = 1; step < 20; step++) {
    const c = mix(color, target, step / 20);
    if (worst(c) >= min) return c;
  }
  return target;
}

/**
 * @param a #rrggbb
 * @param b #rrggbb
 * @param t 0 is `a`, 1 is `b`
 */
function mix(a: string, b: string, t: number) {
  let out = "#";
  for (const at of [1, 3, 5]) {
    const x = parseInt(a.slice(at, at + 2), 16);
    const y = parseInt(b.slice(at, at + 2), 16);
    out += Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, "0");
  }
  return out;
}

export type ThemeConfig = {
  source: "omarchy" | "file";
  /** the built-in palette (BUILTIN_THEMES); DEFAULT_THEME_NAME without */
  name?: string;
  /**
   * the built-in palette's variant (APPEARANCES); "system" without one. `colors.mode` wins over
   * it.
   */
  appearance?: string;
  font: string;
  /** [theme] font_size, CSS pixels (FONT_SIZE_MIN to FONT_SIZE_MAX); FONT_SIZE_DEFAULT without */
  fontSize?: number;
  /**
   * [theme] hint_font_size, CSS pixels (FONT_SIZE_MIN to FONT_SIZE_MAX); without, the labels keep
   * HINT_FONT_SIZE_DEFAULT / FONT_SIZE_DEFAULT of fontSize
   */
  hintFontSize?: number;
  /** [theme.colors], validated */
  colors: Record<string, string>;
};

/** `[theme] font_size` bounds and default, in CSS pixels (docs/specs/ui-font-size.md). */
export const FONT_SIZE_MIN = 9;
export const FONT_SIZE_MAX = 32;
/** The command line's size, which the other surfaces' sizes are in proportion to. */
export const FONT_SIZE_DEFAULT = 13;
export const FONT_SIZE_MESSAGE = `must be an integer between ${FONT_SIZE_MIN} and ${FONT_SIZE_MAX} (CSS pixels)`;

/**
 * --vimma-font-scale for a size: size / 13 with at most four decimals and no trailing zeros, so
 * the default is exactly "1" and every surface keeps today's computed size (ui-font-size
 * decision 3).
 * @param size an integer from FONT_SIZE_MIN to FONT_SIZE_MAX
 */
function fontScale(size: number) {
  return String(Math.round((size / FONT_SIZE_DEFAULT) * 10000) / 10000);
}

/** A link-hint label's size in CSS pixels at the default font_size (hints.css). */
export const HINT_FONT_SIZE_DEFAULT = 11;

/**
 * --vimma-hint-font-scale for `[theme] hint_font_size`: size / 11, rounded as fontScale, so that
 * 11 is exactly "1" and the label is the size asked for after Firefox's 1/60 px quantising.
 * @param size an integer from FONT_SIZE_MIN to FONT_SIZE_MAX
 */
function hintFontScale(size: number) {
  return String(Math.round((size / HINT_FONT_SIZE_DEFAULT) * 10000) / 10000);
}

/** The size is one config.toml could have given: an integer from FONT_SIZE_MIN to FONT_SIZE_MAX. */
function isFontSize(size: unknown): size is number {
  return (
    typeof size === "number" &&
    Number.isInteger(size) &&
    size >= FONT_SIZE_MIN &&
    size <= FONT_SIZE_MAX
  );
}

export type ResolvedTheme = {
  tokens: Tokens;
  mode: "dark" | "light";
  errors: ThemeError[];
  warnings: string[];
  /**
   * the tokens are a built-in's (each has a light variant), and no `[theme.colors] mode` pins
   * one: they change with `scheme`
   */
  adaptive: boolean;
};

/**
 * Tokens for the configured theme. Without an Omarchy theme (source "file", or none found) they
 * are the built-in palette `theme.name`, in the variant for `scheme` when it has a light one. On
 * errors the tokens are that built-in's (overlaid by [theme.colors]); a host that already shows
 * a theme keeps it, as for config.
 * @param input omarchy: the text of the current Omarchy colors.toml, or null when there is none;
 *   scheme: the colour scheme the browser prefers (prefers-color-scheme), "dark" by default
 */
export function resolveTheme({
  theme,
  omarchy = null,
  omarchyLightMode = false,
  // Stryker disable next-line StringLiteral: only "light" picks the light variant
  scheme = "dark",
}: {
  theme: ThemeConfig;
  omarchy?: string | null;
  omarchyLightMode?: boolean;
  scheme?: "dark" | "light";
}): ResolvedTheme {
  let errors: ThemeError[] = [];
  const warnings: string[] = [];
  let name = theme.name ?? DEFAULT_THEME_NAME;
  if (!Object.hasOwn(BUILTIN_THEMES, name)) {
    errors.push({ path: "theme.name", message: `unknown theme ${describe(name)}` });
    name = DEFAULT_THEME_NAME;
  }
  const builtin = BUILTIN_THEMES[name]!;
  let appearance = theme.appearance ?? "system";
  if (!APPEARANCES.includes(appearance as Appearance)) {
    const message = `must be "system", "dark" or "light", got ${describe(appearance)}`;
    errors.push({ path: "theme.appearance", message });
    appearance = "system";
  }
  const modePinned = theme.colors.mode === "dark" || theme.colors.mode === "light";
  // [theme.colors] mode is an override on top of any palette: it wins over appearance.
  const pinned = modePinned || appearance !== "system";
  const variant = modePinned ? theme.colors.mode : appearance === "system" ? scheme : appearance;
  let base: Palette = { ...(variant === "light" ? builtin.light : builtin.dark) };
  let fromBuiltin = true;
  if (theme.source === "omarchy") {
    // No Omarchy file: the built-in palette, and nothing to report (theme-appearance A).
    if (omarchy !== null) {
      const r = parseOmarchyColors(omarchy, { lightMode: omarchyLightMode });
      if (r.palette) {
        base = r.palette;
        fromBuiltin = false;
      }
      errors = [...errors, ...r.errors];
    }
  }
  const palette: Palette = { ...base };
  /** OVERRIDE_KEYS: they set one token each, not a palette colour */
  const overrides: Record<string, string> = {};
  // Validated again here: these values become CSS, and callers other than parseConfig exist.
  for (const [key, v] of Object.entries(theme.colors)) {
    const path = formatPath(["theme", "colors", key]);
    if (!THEME_COLOR_KEYS.includes(key)) {
      errors.push({ path, message: `unknown colour key "${key}"` });
    } else if (OVERRIDE_KEYS.includes(key)) {
      if (isHexColor(v)) overrides[key] = normalizeHex(v);
      else
        errors.push({ path, message: `must be a hex colour like "#7aa2f7", got ${describe(v)}` });
    } else if (key === "mode") {
      if (v === "dark" || v === "light") palette.mode = v;
      else errors.push({ path, message: `must be "dark" or "light", got ${describe(v)}` });
    } else if (isHexColor(v)) {
      palette[key] = normalizeHex(v);
    } else {
      errors.push({ path, message: `must be a hex colour like "#7aa2f7", got ${describe(v)}` });
    }
  }
  // Checked again here, as the colours are: the factor becomes CSS (ui-font-size decision 7).
  let size = theme.fontSize ?? FONT_SIZE_DEFAULT;
  if (!isFontSize(size)) {
    errors.push({
      path: "theme.font_size",
      message: `${FONT_SIZE_MESSAGE}, got ${typeof size === "number" ? size : describe(size)}`,
    });
    size = FONT_SIZE_DEFAULT;
  }
  const scale = fontScale(size);
  // Left out, or refused, the labels keep their proportion to font_size (issue #2846).
  let hintScale = scale;
  const hint = theme.hintFontSize;
  if (hint !== undefined) {
    if (isFontSize(hint)) hintScale = hintFontScale(hint);
    else {
      errors.push({
        path: "theme.hint_font_size",
        message: `${FONT_SIZE_MESSAGE}, got ${typeof hint === "number" ? hint : describe(hint)}`,
      });
    }
  }
  const roles = fromBuiltin ? BUILTIN_ROLES[name] : undefined;
  const tokens = paletteToTokens(palette, theme.font, scale, hintScale, roles, overrides);
  for (const [fg, bg] of CONTRAST_PAIRS) {
    const ratio = contrastRatio(tokens[fg as string]!, tokens[bg as string]!);
    if (ratio < MIN_CONTRAST) {
      const shown = Math.floor(ratio * 100) / 100;
      warnings.push(`${fg} on ${bg}: ${shown}:1 is below ${MIN_CONTRAST}:1 (WCAG AA)`);
    }
  }
  const mode = palette.mode === "light" ? "light" : "dark";
  const adaptive = fromBuiltin && !pinned;
  return { tokens, mode, errors, warnings, adaptive };
}

/**
 * The colour scheme web pages are given (spec content-color-scheme): set only while the theme
 * fixes dark or light, so that a theme following the system leaves pages on Firefox's own choice.
 */
export const CONTENT_SCHEME_TOKEN = "--vimma-content-color-scheme";

/**
 * The stylesheet for the configured theme. A built-in with a light variant (vimma) gives its
 * dark tokens, then its light ones under `@media (prefers-color-scheme: light)`, so the page
 * switches with the browser's colour scheme, live, with no script. Anything else is one block,
 * with CONTENT_SCHEME_TOKEN for web pages.
 * Warnings only the light variant has start with "light: ".
 * @param input as resolveTheme; selector as tokensToCss
 */
export function themeStylesheet({
  selector = ":root",
  ...input
}: {
  theme: ThemeConfig;
  omarchy?: string | null;
  omarchyLightMode?: boolean;
  selector?: string;
}): { css: string; errors: ThemeError[]; warnings: string[] } {
  // Stryker disable next-line StringLiteral: only "light" picks the light variant
  const dark = resolveTheme({ ...input, scheme: "dark" });
  const tokens = dark.adaptive
    ? dark.tokens
    : { ...dark.tokens, [CONTENT_SCHEME_TOKEN]: dark.mode };
  let css = tokensToCss(tokens, selector);
  const warnings = [...dark.warnings];
  if (dark.adaptive) {
    const light = resolveTheme({ ...input, scheme: "light" });
    css += `@media (prefers-color-scheme: light) {\n${tokensToCss(light.tokens, selector)}}\n`;
    for (const w of light.warnings) if (!dark.warnings.includes(w)) warnings.push(`light: ${w}`);
  }
  return { css, errors: dark.errors, warnings };
}

const CSS_STRING = String.raw`"(?:[^"\\\n]|\\.)*"`;
const FONT_ITEM = `(?:${CSS_STRING}|[a-z-]+)`;
const FONT_LIST = new RegExp(`^${FONT_ITEM}(?:, ${FONT_ITEM})*$`);
/** A plain decimal: "1", "0.6923", "2.4615"; no sign, exponent, unit or blank. */
const SCALE = /^[0-9](?:\.[0-9]{1,4})?$/;

/**
 * Only values resolveTheme can produce: #rrggbb, a color-scheme keyword, a quoted font list, a
 * font scale between FONT_SIZE_MIN / 13 and FONT_SIZE_MAX / 13 as a short decimal, and a hint
 * scale that is either that or between FONT_SIZE_MIN / 11 and FONT_SIZE_MAX / 11.
 */
function safeToken(name: string, value: unknown) {
  if (!/^--vimma-[a-z0-9-]+$/.test(name) || typeof value !== "string") return false;
  if (name === "--vimma-color-scheme" || name === CONTENT_SCHEME_TOKEN) {
    return value === "dark" || value === "light";
  }
  if (name === "--vimma-font") return FONT_LIST.test(value);
  if (name === "--vimma-font-scale" || name === "--vimma-hint-font-scale") {
    const base = name === "--vimma-font-scale" ? FONT_SIZE_DEFAULT : HINT_FONT_SIZE_DEFAULT;
    const n = Number(value);
    // The hint factor's low end is the font factor's (hint_font_size left out, font_size 9).
    return (
      SCALE.test(value) &&
      n >= Math.floor((FONT_SIZE_MIN / FONT_SIZE_DEFAULT) * 10000) / 10000 &&
      n <= Math.ceil((FONT_SIZE_MAX / base) * 10000) / 10000
    );
  }
  return /^#[0-9a-f]{6}$/.test(value);
}

/**
 * The stylesheet the host injects. Throws TypeError on a value resolveTheme could not have made,
 * so a caller passing untrusted tokens cannot inject CSS.
 */
export function tokensToCss(tokens: Tokens, selector: string = ":root") {
  if (!/^[^{};]+$/.test(selector))
    throw new TypeError(`unsafe selector ${JSON.stringify(selector)}`);
  const body = Object.entries(tokens)
    .map(([k, v]) => {
      if (!safeToken(k, v)) throw new TypeError(`unsafe token ${k}: ${JSON.stringify(v)}`);
      return `  ${k}: ${v};\n`;
    })
    .join("");
  return `${selector} {\n${body}}\n`;
}
