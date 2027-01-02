/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The theme tokens for every window and start page (spec: docs/specs/m5-omarchy-theme.md).
// One per app: imported with ChromeUtils.importESModule, so every window shares this module.
// It starts on the built-in palette (`[theme] name`, vimma by default) and swaps in the user's
// Omarchy theme (colors.toml, light.mode) once the async read completes, then polls the file
// (Firefox has no portable file watcher). vimma-core parses and validates
// (themeStylesheet); this module only does the I/O and the injection. config.toml's `[theme]`
// (source, name, font, font_size, hint_font_size, colors) arrives through `setConfig` (spec
// m5-config-load). The
// built-in vimma palette's sheet carries its light variant under @media (prefers-color-scheme:
// light):
// chrome documents match it by browser.theme.toolbar-theme and the system, the start pages by
// the content scheme (layout/style/PreferenceSheet.cpp), and both switch live with no script.
// Omarchy is looked for once (docs/specs/theme-appearance.md, A): without it nothing is polled.
// `[theme] appearance` or the pref `:theme` sets fixes the built-in palette dark or light (B).

import { DEFAULT_THEME_NAME, themeStylesheet } from "../core/theme.mjs";

import type { ResolvedConfig } from "../core/config.mjs";

const lazy = {} as Lazy<"clearTimeout" | "setTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** Points Firefox's focus colour at --vimma-focus (focus rings, the focused pane's outline). */
const FOCUS_SHEET = "chrome://browser/skin/vimma/focus.css";
/** Firefox's own sidebar in the tokens: the window's launcher and panel, and each panel document
 * (spec firefox-sidebar-theme). */
const SIDEBAR_SHEET = "chrome://browser/skin/vimma/firefox-sidebar.css";
const SIDEBAR_PAGE_SHEET = "chrome://browser/skin/vimma/firefox-sidebar-page.css";
/** Firefox's toolbar, URL field, suggestions and the panels hanging from the bar in the tokens
 * (spec toolbar-toggle decision 21). */
const TOOLBAR_SHEET = "chrome://browser/skin/vimma/firefox-toolbar.css";
/** The find bar, the menu bar and the menus; Firefox's own pages and dialogs (spec
 * firefox-surfaces-theme). */
const CHROME_SHEET = "chrome://browser/skin/vimma/firefox-chrome.css";
const PAGES_SHEET = "chrome://browser/skin/vimma/firefox-pages.css";
/** The History sidebar's import promo in the theme's colours, as an agent sheet (#912). */
const SIDEBAR_PROMO_SHEET = "chrome://browser/skin/vimma/firefox-sidebar-promo.css";
/** The theme's font on the controls Settings and its dialogs draw in shadow roots (#1617). */
const SETTINGS_CONTROLS_SHEET = "chrome://browser/skin/vimma/firefox-settings-controls.css";
/** Tab Overview's and the sidebar's empty states without their picture's column (#912). */
const EMPTY_STATES_SHEET = "chrome://browser/skin/vimma/firefox-empty-states.css";
/**
 * Firefox's pages that load in the parent process with the system principal, by about: name
 * (nsAboutRedirector.cpp, AboutRedirector.cpp: IS_SECURE_CHROME_UI without
 * URI_MUST_LOAD_IN_CHILD). A content-process page is out of this module's reach.
 */
const THEMED_PAGES = new Set([
  "preferences",
  "settings",
  "addons",
  "downloads",
  "support",
  "config",
  "profiles",
  "processes",
  "firefoxview",
]);
/** A prompt's document: alert, confirm, prompt, over a tab or in a window of its own. */
const COMMON_DIALOG = "chrome://global/content/commonDialog.xhtml";
const SOURCE_PREF = "vimma.theme.source";
const PATH_PREF = "vimma.theme.omarchyPath";
const POLL_PREF = "vimma.theme.pollMs";
/** What `:theme` sets when config.toml has no `[theme] appearance` (theme-appearance B4). */
const APPEARANCE_PREF = "vimma.theme.appearance";
const APPEARANCE_WORDS: readonly string[] = ["system", "dark", "light"];
const DEFAULT_PATH = "~/.local/state/omarchy/current/theme";
const DEFAULT_POLL_MS = 2000;
/** Notified after new tokens reach the windows, and when a theme file is rejected. */
const CHANGED_TOPIC = "vimma-theme-changed";
const ERROR_TOPIC = "vimma-theme-error";

/** config.toml's `[theme]` (core's resolved form); the defaults until ConfigHost has read it. */
let configTheme: ResolvedConfig["theme"] = {
  source: "omarchy",
  name: DEFAULT_THEME_NAME,
  font: "monospace",
  colors: {},
};

/** @param omarchy  colors.toml text; null: the built-in theme */
function cssFor(omarchy: string | null, lightMode = false) {
  const source = omarchy === null ? "file" : "omarchy";
  return themeStylesheet({
    theme: { ...configTheme, source, appearance: appearance().value },
    omarchy,
    omarchyLightMode: lightMode,
    selector: ":root",
  });
}

/**
 * The built-in palette `[theme] name` with config.toml's font and `[theme.colors]` (they overlay
 * either source).
 */
function builtinCss() {
  const r = cssFor(null);
  for (const e of r.errors) console.warn(`vimma: [theme.colors] ${e.path} ${e.message}`);
  // The palette shown is the built-in one: an Omarchy theme's warnings no longer apply.
  warnings = r.warnings;
  return r.css;
}

const sheetUri = (css: string) => `data:text/css;charset=utf-8,${encodeURIComponent(css)}`;

/** The user's home directory: where Omarchy is looked for and `~` resolves to. */
const systemHome = () => Services.dirsvc.get("Home", Ci.nsIFile).path;
/** The HOME the last detection looked in (tests pass a temporary one); null before one. */
let home: string | null = null;
/** Omarchy found under `home` (theme-appearance A1); null while not looked for yet. */
let omarchyInstalled: boolean | null = null;
/** the detection in force */
let detection: Promise<boolean> | null = null;

/** The theme directory from the pref, `~` resolved against the home directory. */
function themeDir() {
  const path = Services.prefs.getStringPref(PATH_PREF, DEFAULT_PATH);
  if (path !== "~" && !path.startsWith("~/")) return path;
  return PathUtils.join(home ?? systemHome(), ...path.slice(2).split("/").filter(Boolean));
}

/**
 * Omarchy is installed when its install (`~/.local/share/omarchy`, a symlink to
 * /usr/share/omarchy on a packaged Omarchy 4) or its state (`~/.local/state/omarchy`, where
 * omarchy-theme-set keeps the current theme) exists. IOUtils.exists follows symlinks.
 * @param dir  the HOME to look in
 */
async function lookForOmarchy(dir: string) {
  for (const sub of [".local/share/omarchy", ".local/state/omarchy"]) {
    if (await IOUtils.exists(PathUtils.join(dir, ...sub.split("/")))) return true;
  }
  return false;
}

/** The pref or config.toml's source = "file" force the built-in palette. */
const forcedBuiltin = () =>
  Services.prefs.getStringPref(SOURCE_PREF, "omarchy") === "builtin" ||
  configTheme.source === "file";

/**
 * Whether there is an Omarchy theme to follow: not forced off, and Omarchy found, or a theme
 * directory set by hand (vimma.theme.omarchyPath: an explicit opt-in, for tests and e2e too).
 */
const followsOmarchy = () =>
  !forcedBuiltin() && (omarchyInstalled === true || Services.prefs.prefHasUserValue(PATH_PREF));

/**
 * The built-in palette's appearance and where it comes from: config.toml wins, then the pref
 * `:theme` sets, then "system".
 */
function appearance(): { value: string; from: "config" | "pref" | "default" } {
  if (configTheme.appearance !== undefined)
    return { value: configTheme.appearance, from: "config" };
  const pref = Services.prefs.getStringPref(APPEARANCE_PREF, "");
  if (APPEARANCE_WORDS.includes(pref) && Services.prefs.prefHasUserValue(APPEARANCE_PREF)) {
    return { value: pref, from: "pref" };
  }
  return { value: "system", from: "default" };
}

/** IOUtils rejects with a DOMException named NotFoundError for a missing file. */
const notFound = (e: unknown) => (e as Thrown)?.name === "NotFoundError";

/** the applied theme's warnings (contrast), for about:vimma */
let warnings: string[] = [];
let css = builtinCss();
/** each window's token sheet (a data: URI of `css`) */
const windows: Map<BrowserWindow, string> = new Map();
/**
 * the token sheet of each document in Firefox's sidebar (spec firefox-sidebar-theme), by
 * document: the sidebar's window object outlives its documents
 */
const pages: Map<Document, string> = new Map();
/** The documents that have firefox-empty-states.css. */
const emptyStateDocs: WeakSet<Document> = new WeakSet();
/** Sidebar documents are found by this topic (onDocumentInserted) while a window is themed. */
const DOCUMENT_TOPIC = "document-element-inserted";
let observingDocuments = false;
/** start pages' token <style> elements */
const styles: Set<WeakRef<HTMLStyleElement>> = new Set();
/** What the theme file looked like at the last check; "" forces a read. */
let signature = "";
/** An Omarchy theme was applied since the source or path last changed. */
let loaded = false;
/** Bumped by recheck: a check started before it applies nothing. */
let generation = 0;
/** The last rejected colors.toml as one line (about:vimma), null once one applies. */
let lastError: string | null = null;
let running: Promise<void> | null = null;
let timer: number | null = null;
/** A window is themed: the prefs are observed, and the poll may run. */
let started = false;

/**
 * The print preview's static copy of the page lives in a web content process, out of reach of the
 * window's sheets: the grey around the paper is the page sequence's background, an anonymous box
 * only a user-agent sheet can style (ua.css, ::-moz-page-sequence), and the scrollbar takes the
 * copy's root. One agent sheet registered for every document gives both the tokens, applying
 * only under -moz-print-preview, so no web page sees it. The anonymous box inherits nothing from
 * the root, so the tokens are set on it too (tokensToCss writes `${selector} {`).
 */
const PREVIEW_RULES = `
*|*::-moz-page-sequence { background: var(--vimma-bg) !important; }
:root { scrollbar-color: var(--vimma-muted) var(--vimma-bg) !important; }`;
/** the registered print preview sheet */
let previewSheet: nsIURI | null = null;
/** file: folder listings in the colour scheme pages see, for every document (#2676). */
const DIR_LISTING_SHEET = "chrome://browser/skin/vimma/dir-listing.css";
let dirListingRegistered = false;

function registerDirListingSheet() {
  const service = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService,
  );
  service.loadAndRegisterSheet(Services.io.newURI(DIR_LISTING_SHEET), service.AGENT_SHEET);
  dirListingRegistered = true;
}

function registerPreviewSheet() {
  const service = Cc["@mozilla.org/content/style-sheet-service;1"].getService(
    Ci.nsIStyleSheetService,
  );
  const tokens = css.replaceAll(":root {", ":root, *|*::-moz-page-sequence {");
  const next = Services.io.newURI(
    sheetUri(
      `@media (-moz-print-preview) and (not (prefers-contrast)) and (not (forced-colors)) {\n${tokens}${PREVIEW_RULES}\n}`,
    ),
  );
  service.loadAndRegisterSheet(next, service.AGENT_SHEET);
  if (previewSheet) service.unregisterSheet(previewSheet, service.AGENT_SHEET);
  previewSheet = next;
}

function apply(next: string) {
  if (next === css) return;
  css = next;
  for (const [win, old] of windows) {
    const uri = sheetUri(css);
    // Load before remove: no frame without tokens.
    win.windowUtils.loadSheetUsingURIString(uri, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.removeSheetUsingURIString(old, win.windowUtils.AUTHOR_SHEET);
    windows.set(win, uri);
  }
  for (const [doc, old] of pages) {
    const win = doc.defaultView;
    if (!win || win.document !== doc) {
      pages.delete(doc);
      continue;
    }
    const uri = sheetUri(css);
    win.windowUtils.loadSheetUsingURIString(uri, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.removeSheetUsingURIString(old, win.windowUtils.AUTHOR_SHEET);
    pages.set(doc, uri);
  }
  for (const ref of styles) {
    const style = ref.deref();
    if (style?.isConnected) style.textContent = css;
    else styles.delete(ref);
  }
  if (previewSheet) registerPreviewSheet();
  Services.obs.notifyObservers(null, CHANGED_TOPIC);
}

/**
 * The file's stat and digest, cheap enough for every poll (a file of about 1 KB, hashed off the
 * main thread). It describes the file the path resolves to now, so omarchy-theme-set's swap (a
 * new current/theme directory or symlink) changes it too. The stat alone misses a swap between
 * two themes of the same size and mtime (#1432): Linux reports no creation time
 * (nsLocalFileUnix.cpp's GetCreationTimeImpl), and the path is the same symlink before and after.
 * @returns null: no colors.toml
 */
async function stat(dir: string): Promise<string | null> {
  try {
    const file = PathUtils.join(dir, "colors.toml");
    const info = await IOUtils.stat(file);
    const digest = await IOUtils.computeHexDigest(file, "sha256");
    const light = await IOUtils.exists(PathUtils.join(dir, "light.mode"));
    return `${dir}|${info.lastModified}|${info.creationTime ?? ""}|${info.size}|${digest}|${light}`;
  } catch (e) {
    if (notFound(e)) return null;
    throw e;
  }
}

async function check() {
  const started = generation;
  // No Omarchy, the pref (tests, about:config) or config.toml's source = "file": nothing to read.
  if (!followsOmarchy()) {
    signature = "builtin";
    lastError = null;
    apply(builtinCss());
    return;
  }
  const dir = themeDir();
  const now = await stat(dir);
  if (started !== generation) return;
  if (now === null) {
    // No colors.toml: the built-in palette. Once a theme is showing, a missing file is most likely
    // omarchy-theme-set between its rm and its mv: keep the theme until the next one appears.
    signature = "missing";
    if (!loaded) apply(builtinCss());
    return;
  }
  if (now === signature) return;
  signature = now;
  let text;
  try {
    text = await IOUtils.readUTF8(PathUtils.join(dir, "colors.toml"));
    if (started !== generation) return;
  } catch (e) {
    if (notFound(e)) signature = "";
    else throw e;
    return;
  }
  const lightMode = now.endsWith("|true");
  const r = cssFor(text, lightMode);
  if (r.errors.length) {
    // Logged once: the signature holds until the file changes again.
    const where = PathUtils.join(dir, "colors.toml");
    const list = r.errors.map((e) => `${e.line ? `line ${e.line}: ` : ""}${e.path} ${e.message}`);
    console.warn(`vimma: ${where} rejected, keeping the current theme:\n  ${list.join("\n  ")}`);
    lastError = `${where}: ${list.join("; ")}`;
    Services.obs.notifyObservers(null, ERROR_TOPIC);
    return;
  }
  for (const w of r.warnings) console.info(`vimma: theme: ${w}`);
  lastError = null;
  warnings = r.warnings;
  loaded = true;
  apply(r.css);
}

/** One check at a time; a tick that finds one running is skipped. */
function poll() {
  if (running) return running;
  running = check()
    .catch((e) => console.error("vimma: theme check failed", e))
    .finally(() => {
      running = null;
    });
  return running;
}

/**
 * A one-shot timer set again at each tick, not an interval, as ConfigHost's poll: a repeating
 * timer leaves the timer list while it fires, and the browser-test harness, which lists repeating
 * timers once as a run starts, then reports it as left behind by whichever test file runs first.
 * It is set again before the check starts, so the ticks keep the interval's period, and a check
 * still running at the next tick makes that tick a no-op (`poll`), as with the interval.
 */
function startTimer() {
  if (timer !== null) lazy.clearTimeout(timer);
  const ms = Math.max(50, Services.prefs.getIntPref(POLL_PREF, DEFAULT_POLL_MS));
  timer = lazy.setTimeout(() => {
    startTimer();
    poll();
  }, ms);
}

function stopTimer() {
  if (timer !== null) lazy.clearTimeout(timer);
  timer = null;
}

/** The poll runs only while a window is open and there is an Omarchy theme to follow. */
function syncTimer() {
  if (started && windows.size && followsOmarchy()) {
    if (timer === null) startTimer();
  } else {
    stopTimer();
  }
}

/** Reads the theme again from scratch once the running check (with the old settings) is done. */
function recheck() {
  // A check in flight read the old settings: it must not apply them over this reset.
  generation++;
  signature = "";
  loaded = false;
  syncTimer();
  (running ?? Promise.resolve()).then(poll);
}

/**
 * Looks for Omarchy under `dir` and checks the theme again with the answer.
 */
function detect(dir: string): Promise<boolean> {
  const looking = lookForOmarchy(dir).then((found) => {
    // A later detection (tests) wins over one still looking.
    if (detection !== looking) return found;
    home = dir;
    omarchyInstalled = found;
    recheck();
    return found;
  });
  detection = looking;
  return looking;
}

function onPref(_subject: unknown, _topic: string, pref: string) {
  if (pref === POLL_PREF) {
    if (timer !== null) startTimer();
    return;
  }
  recheck();
}

const OBSERVED = [SOURCE_PREF, PATH_PREF, POLL_PREF, APPEARANCE_PREF];

function start() {
  if (started) return;
  started = true;
  for (const pref of OBSERVED) Services.prefs.addObserver(pref, onPref);
  // Never blocks startup: the windows already show the built-in palette. Omarchy is looked for
  // once per process (theme-appearance A2); with it, the theme swaps in when read.
  if (detection === null) detect(systemHome());
  else recheck();
}

function stopIfIdle() {
  if (windows.size || !started) return;
  started = false;
  stopTimer();
  for (const pref of OBSERVED) Services.prefs.removeObserver(pref, onPref);
  if (observingDocuments) Services.obs.removeObserver(onDocumentInserted, DOCUMENT_TOPIC);
  observingDocuments = false;
}

/**
 * A XUL <tree> (the bookmarks sidebar's, the certificate manager's) keeps two parts in its shadow
 * root, where no document sheet reaches, so one sheet adopted into each tree's shadow root gives
 * them the tokens (custom properties inherit into it), following them on a theme change:
 * - its vertical <scrollbar>, which the UA sheet resets to initial values (scrollbars.css,
 *   `all: initial`, for its style cache): it inherits neither scrollbar-color nor color-scheme,
 *   so it shows the system's scrollbar on any theme. It gets the side panel's colours
 *   (side-panel.css), which are also a dialog's (firefox-pages.css).
 * - its rename-in-place field (`.tree-input`, tree.css), which the UA fills with Field and
 *   FieldText (a grey #2b2a33, or white) and whose selected text is Highlight. It takes the
 *   sidebar search box's colours (firefox-sidebar-page.css) and a selected row's (side-panel.css).
 *   Its ring is already --vimma-focus (focus.css in the document).
 */
const TREE_RULES = `
scrollbar { scrollbar-color: var(--vimma-muted) var(--vimma-bg-dark) !important; }
.tree-input {
  background-color: var(--vimma-bg) !important;
  color: var(--vimma-fg) !important;
}
.tree-input::selection {
  background-color: var(--vimma-selection) !important;
  color: var(--vimma-fg-bright) !important;
}`;

/**
 * A prompt in a window of its own draws its buttons natively in the <dialog>'s shadow root
 * (dialog.js, button.css), where no document sheet reaches and ::part() cannot tell the default
 * button from the others. One sheet adopted into that shadow root gives them the look of the
 * in-content buttons firefox-pages.css themes: the default one the accent, the others tinted.
 * Over a tab (a subdialog) the dialog already draws in-content buttons from the tokens.
 */
const DIALOG_BUTTON_RULES = `
@media not ((prefers-contrast) or (forced-colors)) {
  button[dlgtype] {
    appearance: none;
    padding: 4px 16px;
    border: 1px solid var(--vimma-muted);
    border-radius: var(--vimma-radius, 0);
    background-color: color-mix(in srgb, currentColor 12%, transparent);
    color: var(--vimma-fg);
  }
  button[dlgtype]:hover {
    background-color: color-mix(in srgb, currentColor 20%, transparent);
  }
  button[dlgtype][default] {
    border-color: transparent;
    background-color: var(--vimma-mode-normal);
    color: var(--vimma-mode-normal-fg);
  }
  button[dlgtype][default]:hover {
    background-color: color-mix(in srgb, var(--vimma-mode-normal) 85%, var(--vimma-mode-normal-fg));
  }
}`;

/**
 * Firefox's import wizard (<migration-wizard>, in Settings' #migrationWizardDialog) shows its
 * browser list as a XUL <panel> in its shadow root, where no document sheet reaches. The panel
 * takes the system's Menu and MenuText (popup.css, loaded by the wizard's own sheet), and the
 * chosen browser is a pressed button's colour (migration-wizard.css, panel-item.selected). One
 * sheet adopted into that shadow root gives the list a menu's colours (firefox-chrome.css): the
 * picker's surface, and the chosen browser a selected row. Custom properties inherit into the
 * shadow tree, so it follows theme changes.
 */
const WIZARD_RULES = `
@media not ((prefers-contrast) or (forced-colors)) {
  panel {
    --panel-background-color: var(--vimma-bg-dark) !important;
    --panel-text-color: var(--vimma-fg) !important;
    --panel-border-color: var(--vimma-muted) !important;
    --panel-border-radius: var(--vimma-radius, 0) !important;
    color-scheme: var(--vimma-color-scheme) !important;
  }
  panel-item.selected {
    background-color: var(--vimma-selection) !important;
    color: var(--vimma-fg-bright) !important;
  }
}`;

/**
 * The import wizard is built when Settings first opens its dialog, and asks for its state
 * (MigrationWizard:RequestState, bubbling from the wizard) before the dialog is shown, so its
 * shadow root gets WIZARD_RULES then, once.
 * @param doc  one of Firefox's pages, once parsed
 */
function colourWizards(doc: Document) {
  const win = doc.defaultView;
  if (!win) return;
  const done: WeakSet<ShadowRoot> = new WeakSet();
  win.addEventListener(
    "MigrationWizard:RequestState",
    (event: Event) => {
      const wizard = event.target as Element;
      const root = wizard?.localName === "migration-wizard" ? wizard.shadowRoot : null;
      if (!root || done.has(root)) return;
      done.add(root);
      const sheet = new win.CSSStyleSheet();
      sheet.replaceSync(WIZARD_RULES);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
    },
    true,
  );
}

/** @param doc  a prompt in a window of its own, once parsed */
function colourDialogButtons(doc: Document) {
  const win = doc.defaultView;
  const root = doc.querySelector("dialog")?.shadowRoot;
  // Over a tab the frame marks the document [subdialog] only after it loads (SubDialog.sys.mjs),
  // so a window of its own is told apart by having no embedder.
  if (!win || !root || win.browsingContext?.embedderElement) return;
  const sheet = new win.CSSStyleSheet();
  sheet.replaceSync(DIALOG_BUTTON_RULES);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

/** @param doc  a sidebar document or one of Firefox's pages, once parsed */
function colourTrees(doc: Document) {
  const win = doc.defaultView;
  if (!win) return;
  for (const tree of doc.querySelectorAll("tree")) {
    const root = tree.shadowRoot;
    if (!root) continue;
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(TREE_RULES);
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
  }
}

/**
 * A chrome document the window's sheets do not reach, and whose CSP refuses a data: <style>: it
 * gets the tokens, focus.css and `sheet` as author sheets, which its CSP does not apply to, is
 * kept in `pages` to follow theme changes, and is handed to `parsed` once it is parsed.
 */
function attachPage(
  doc: Document | null | undefined,
  sheet: string,
  parsed: (doc: Document) => void,
) {
  const win = doc?.defaultView;
  if (!doc || !win || pages.has(doc) || doc.documentURI === "about:blank") return;
  const uri = sheetUri(css);
  win.windowUtils.loadSheetUsingURIString(uri, win.windowUtils.AUTHOR_SHEET);
  win.windowUtils.loadSheetUsingURIString(FOCUS_SHEET, win.windowUtils.AUTHOR_SHEET);
  win.windowUtils.loadSheetUsingURIString(sheet, win.windowUtils.AUTHOR_SHEET);
  pages.set(doc, uri);
  win.addEventListener("unload", () => pages.delete(doc), { once: true });
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", () => parsed(doc), { once: true });
  } else {
    parsed(doc);
  }
}

/**
 * A document in Firefox's sidebar (history, bookmarks, ...), with firefox-sidebar-page.css; its
 * trees' scrollbars and rename fields get their colours once it is parsed. The History panel's
 * import promo draws its colours from tokens on :host in its shadow root, inside
 * sidebar-history's shadow root, which neither an author sheet nor an adopted sheet reaches
 * before Lit renders it: firefox-sidebar-promo.css is an agent sheet, which applies inside the
 * document's shadow trees, and sets only the promo's tokens.
 */
function attachSidebarPage(doc: Document | null | undefined) {
  attachPage(doc, SIDEBAR_PAGE_SHEET, (parsed) => {
    colourTrees(parsed);
    if (!parsed.nodePrincipal?.isSystemPrincipal) return;
    const win = parsed.defaultView;
    win?.windowUtils.loadSheetUsingURIString(SIDEBAR_PROMO_SHEET, win.windowUtils.AGENT_SHEET);
  });
}

/**
 * Whether `doc` is one of Firefox's own pages or dialogs shown by a themed window (spec
 * firefox-surfaces-theme): a privileged page in a tab (THEMED_PAGES), a dialog in a SubDialog
 * frame of a themed window or page (a prompt over a tab, the print settings, Settings' dialogs),
 * or a prompt in a window of its own while a window is themed. Only system-principal documents,
 * so no web page is ever touched.
 */
function isFirefoxPage(doc: Document) {
  if (!doc.nodePrincipal?.isSystemPrincipal) return false;
  // BrowsingContext.webidl: the element the document's frame is in, null for a top window.
  const frame: Element | null | undefined = doc.defaultView?.browsingContext?.embedderElement;
  if (!frame) return doc.documentURI === COMMON_DIALOG && windows.size > 0;
  const owner = frame.ownerDocument;
  // A document without a window (defaultView null) is in no themed window.
  if (!(windows as ReadonlyMap<Window | null, string>).has(owner.defaultView) && !pages.has(owner))
    return false;
  if (frame.classList?.contains("dialogFrame")) return true;
  const name = /^about:([a-z-]+)/i.exec(doc.documentURI ?? "")?.[1]?.toLowerCase();
  return frame.localName === "browser" && name !== undefined && THEMED_PAGES.has(name);
}

/**
 * One of Firefox's pages or dialogs, with firefox-pages.css. Once it is parsed, its trees (the
 * certificate manager's) get their scrollbars coloured, and so does a prompt in a window of its
 * own its buttons. The root carries vimma-startpage while Vimma's start page replaces Firefox
 * Home, so Settings hides Firefox Home's content group (spec firefox-surfaces-trim, decision 6):
 * CSS cannot read a pref. Settings and the dialogs, the
 * documents that take the theme's font (decision 8), also get firefox-settings-controls.css as an
 * agent sheet, for the controls in shadow roots that firefox-pages.css does not reach; not the
 * other pages, whose text keeps Firefox's font.
 */
function attachFirefoxPage(doc: Document) {
  attachPage(doc, PAGES_SHEET, (parsed) => {
    parsed.documentElement?.toggleAttribute(
      "vimma-startpage",
      Services.prefs.getBoolPref("vimma.startpage.newtab", false),
    );
    const win = parsed.defaultView;
    const frame = win?.browsingContext?.embedderElement;
    if (
      win &&
      (parsed.documentElement?.id === "preferences-root" ||
        !frame ||
        frame.classList?.contains("dialogFrame"))
    ) {
      win.windowUtils.loadSheetUsingURIString(SETTINGS_CONTROLS_SHEET, win.windowUtils.AGENT_SHEET);
    }
    colourDialogButtons(parsed);
    colourWizards(parsed);
    colourTrees(parsed);
  });
}

/**
 * Tab Overview and the sidebar's documents, which show Firefox's empty states (#912), get
 * firefox-empty-states.css as an agent sheet: the picture's column sits in shadow roots, inside
 * further shadow roots, that neither an author sheet nor ::part reaches, while a document's agent
 * sheets apply inside its shadow trees. Only these parent-process system-principal documents, so
 * no web page can tell Vimma by it. Whether or not a window is themed: the pictures are always
 * empty.
 * @param doc  none for a sidebar without a document yet
 */
function hideEmptyStatePictures(doc: Document | null | undefined, inSidebar: boolean) {
  const win = doc?.defaultView;
  if (!doc || !win || emptyStateDocs.has(doc)) return;
  if (!doc.nodePrincipal?.isSystemPrincipal) return;
  if (!inSidebar && !/^about:firefoxview(?:[#?]|$)/i.test(doc.documentURI ?? "")) return;
  win.windowUtils.loadSheetUsingURIString(EMPTY_STATES_SHEET, win.windowUtils.AGENT_SHEET);
  emptyStateDocs.add(doc);
}

/**
 * "document-element-inserted": a document got its root element, before it is styled or painted.
 * The sidebar documents' events do not reach the window, so this observer, not a listener on
 * <browser id="sidebar">, is how they are found: the panel's own document (not a frame inside it)
 * in a window this module themes.
 */
function onDocumentInserted(subject: unknown) {
  const doc = subject as Document;
  const frame = doc.defaultView?.browsingContext?.embedderElement;
  if (frame) hideEmptyStatePictures(doc, frame.id === "sidebar");
  if (frame?.id === "sidebar") {
    const owner = frame.ownerDocument.defaultView;
    // A lookup: a window this module does not theme is simply not in the map.
    if (owner && (windows as Map<Window, string>).has(owner)) attachSidebarPage(doc);
    return;
  }
  if (isFirefoxPage(doc)) attachFirefoxPage(doc);
}

export const ThemeHost = {
  /**
   * Once per browser window (vimma.js), before its UI is built: the current tokens as an author
   * sheet, swapped in place on every theme change; focus.css, which gives Firefox's focus colour
   * the tokens' --vimma-focus; firefox-sidebar.css, which gives Firefox's sidebar the tokens;
   * firefox-toolbar.css, which gives them to its toolbar and the panels hanging from it; and
   * firefox-chrome.css, to its find bar, menu bar and menus. Every document the sidebar's browser
   * loads gets the tokens too (spec firefox-sidebar-theme), and so do Firefox's own pages and
   * dialogs (spec firefox-surfaces-theme). Once for all windows: the print preview's sheet, and
   * dir-listing.css, which puts file: folder listings in the colour scheme pages see.
   */
  init(win: BrowserWindow) {
    if (windows.has(win)) return;
    const uri = sheetUri(css);
    win.windowUtils.loadSheetUsingURIString(uri, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.loadSheetUsingURIString(FOCUS_SHEET, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.loadSheetUsingURIString(SIDEBAR_SHEET, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.loadSheetUsingURIString(TOOLBAR_SHEET, win.windowUtils.AUTHOR_SHEET);
    win.windowUtils.loadSheetUsingURIString(CHROME_SHEET, win.windowUtils.AUTHOR_SHEET);
    windows.set(win, uri);
    if (!previewSheet) registerPreviewSheet();
    if (!dirListingRegistered) registerDirListingSheet();
    win.addEventListener(
      "unload",
      () => {
        windows.delete(win);
        stopIfIdle();
      },
      { once: true },
    );
    if (!observingDocuments) {
      Services.obs.addObserver(onDocumentInserted, DOCUMENT_TOPIC);
      observingDocuments = true;
    }
    // A panel already open (restored with the window) has missed its document's insertion.
    // browser-box.inc.xhtml: a XUL <browser>.
    const panel = (win.document.getElementById("sidebar") as XULFrameElement | null)
      ?.contentDocument;
    attachSidebarPage(panel);
    hideEmptyStatePictures(panel, true);
    start();
  },

  /**
   * A start page's tokens: a <style> in its head, rewritten on every theme change.
   */
  attachDocument(doc: Document) {
    const style = doc.createElement("style") as HTMLStyleElement;
    style.textContent = css;
    doc.head.append(style);
    styles.add(new WeakRef(style));
  },

  /**
   * config.toml's `[theme]` (m5-config-load): `source` "file" stops following Omarchy; `name` is
   * the built-in palette shown without one; `font` and `colors` overlay either source. Unchanged
   * settings cost nothing.
   */
  setConfig(theme: ResolvedConfig["theme"]) {
    const next = {
      source: theme.source,
      name: theme.name ?? DEFAULT_THEME_NAME,
      ...(theme.appearance === undefined ? {} : { appearance: theme.appearance }),
      font: theme.font,
      ...(theme.fontSize === undefined ? {} : { fontSize: theme.fontSize }),
      ...(theme.hintFontSize === undefined ? {} : { hintFontSize: theme.hintFontSize }),
      colors: { ...theme.colors },
    };
    if (JSON.stringify(next) === JSON.stringify(configTheme)) return;
    configTheme = next;
    recheck();
  },

  /**
   * What about:vimma shows: the source in force ("builtin": no Omarchy, the pref, or
   * config.toml's source = "file"), whether Omarchy is installed (null: not looked for yet),
   * whether the poll runs, the built-in palette's name (`[theme] name`) and appearance, the
   * Omarchy theme directory, what the last check found ("pending" before one, "builtin",
   * "missing", "loaded", or "rejected" when that file's errors kept the theme shown), the
   * colors.toml mtime (ms) it saw, the last rejected file's errors, and the applied theme's
   * warnings.
   */
  get status() {
    const parts = signature.split("|");
    const seen = parts.length > 1;
    return {
      source: followsOmarchy() ? "omarchy" : "builtin",
      omarchy: omarchyInstalled,
      polling: timer !== null,
      builtin: configTheme.name ?? DEFAULT_THEME_NAME,
      appearance: appearance(),
      path: themeDir(),
      state: signature === "" ? "pending" : seen ? (lastError ? "rejected" : "loaded") : signature,
      mtime: seen ? Number(parts[1]) : null,
      lastError,
      warnings: [...warnings],
    };
  },

  /**
   * The control socket's `reload-theme` (Omarchy's theme-set hook): check the theme now rather
   * than at the next poll, and read colors.toml even if its stat looks unchanged. Same rules as
   * a poll (the configured path only, strict validation); settles once the windows show it.
   */
  async reload(): Promise<{ changed: boolean }> {
    const before = css;
    // A check that stat'ed before the hook ran may skip the new file: let it finish first.
    while (running) await running;
    signature = "";
    await poll();
    return { changed: css !== before };
  },

  /**
   * Looks for Omarchy again, under `dir` (tests: a temporary HOME; startup does this once).
   * @returns found
   */
  detectOmarchy(dir: string): Promise<boolean> {
    return detect(dir);
  },

  /** Whether Omarchy is installed, once looked for (OmarchyHook waits for it). */
  get omarchyDetected() {
    return detection ?? detect(systemHome());
  },

  /**
   * Whether the theme follows Omarchy (the start page leaves out the `:theme` tip then), once
   * Omarchy has been looked for.
   */
  async followsOmarchy(): Promise<boolean> {
    await this.omarchyDetected;
    return followsOmarchy();
  },

  /**
   * Whether Omarchy is found, whatever config.toml's `source` says (the setup's colours step
   * offers the Omarchy theme only then, setup-v2 behaviour 21): Omarchy installed or a theme
   * directory set by hand, and not turned off by the pref, as followsOmarchy decides. It does
   * not look for colors.toml: without one the built-in palette shows, as with followsOmarchy.
   */
  async omarchyFound(): Promise<boolean> {
    await this.omarchyDetected;
    return (
      Services.prefs.getStringPref(SOURCE_PREF, "omarchy") !== "builtin" &&
      (omarchyInstalled === true || Services.prefs.prefHasUserValue(PATH_PREF))
    );
  },

  /**
   * `:theme [dark|light|system]` (theme-appearance B3-B5): the built-in palette's appearance,
   * kept in a pref unless config.toml sets it; without a word the other of what `win` shows.
   * @returns the notice
   */
  setAppearance(win: BrowserWindow, text?: string): { text: string; error?: boolean } {
    const word = (text ?? "").trim().toLowerCase();
    if (word && !APPEARANCE_WORDS.includes(word)) {
      return { text: `theme: ${JSON.stringify(word)} is not dark, light or system`, error: true };
    }
    if (configTheme.appearance !== undefined) {
      const set = JSON.stringify(configTheme.appearance);
      return { text: `theme: config.toml sets [theme] appearance = ${set}; change it there` };
    }
    const shown = win
      .getComputedStyle(win.document.documentElement)
      .getPropertyValue("--vimma-color-scheme")
      .trim();
    const next = word || (shown === "light" ? "dark" : "light");
    // Before the pref: its observer starts a fresh check, which forgets what is shown.
    const omarchyShown = followsOmarchy() && loaded;
    if (next === "system") Services.prefs.clearUserPref(APPEARANCE_PREF);
    else Services.prefs.setStringPref(APPEARANCE_PREF, next);
    let said = `theme: ${next}`;
    if (next === "system") {
      const light = win.matchMedia("(prefers-color-scheme: light)").matches;
      said += ` (${light ? "light" : "dark"} now)`;
    }
    const mode = configTheme.colors.mode;
    if (mode === "dark" || mode === "light") {
      said += `; config.toml's [theme.colors] mode = "${mode}" keeps it ${mode}`;
    } else if (omarchyShown) {
      said += "; your Omarchy theme is shown, this is for the built-in one";
    }
    return { text: said };
  },

  /** The token stylesheet in force (tests). */
  get css() {
    return css;
  },
};
