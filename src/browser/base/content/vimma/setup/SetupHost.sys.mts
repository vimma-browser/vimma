/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The first-run setup (docs/specs/first-run-setup.md): about:vimma-setup, registered at runtime
// like about:vimma (no upstream patch), and the privileged half of the page: the AMO requests,
// the add-on installs through Firefox's AMO path, the search engines, the config.toml writes,
// and for the Moving in chapter (docs/specs/setup-v2.md) Make Default and the import wizard. The
// page only draws and takes keys; nothing here is reachable from the control socket. Each
// setting step saves on its own `enter`: the page names a step and a choice index, never a key
// or a value (setup-v2 decision 7).

import { CONFIG_READ_TOPIC, ConfigHost } from "../config/ConfigHost.sys.mjs";
import { AppLauncher } from "../services/AppLauncher.sys.mjs";
import { SearchHost } from "../search/SearchHost.sys.mjs";
import { MCP_CHANGED_TOPIC, McpHost } from "../host/mcp-ops.mjs";
import { ThemeHost } from "../ui/theme-host.mjs";
import { setConfigKeysText } from "../core/config.mjs";
import {
  ADDON_STEPS,
  AMO_API,
  AMO_TIMEOUT_MS,
  BUILT_STEPS,
  CURATED,
  amoCuratedUrl,
  amoEntries,
  amoSearchUrl,
  curatedOffline,
} from "../core/setup.mjs";
import {
  CHAPTERS,
  STEPS,
  actionChoices,
  agentsTurnOn,
  choiceLines,
  choiceNote,
  editLines,
  fillStepText,
  inForceOf,
  planAtEnter,
  planPrefix,
  prefixHints,
  prefixRefusal,
  prefixRules,
  readPrefix,
  stepChoices,
  textParts,
  windowSketch,
} from "../core/setup-steps.mjs";

import type { ActionResult, SetupChoice, SetupRuntime } from "../core/setup-steps.mjs";
import type { McpConsentTicket } from "../host/mcp-ops.mjs";
import type { AddonEntry } from "../core/setup.mjs";
import type { TomlEdit } from "../core/toml.mjs";

type LazyName =
  | "AddonManager"
  | "clearTimeout"
  | "LoginHelper"
  | "OSKeyStore"
  | "PrivateBrowsingUtils"
  | "SearchService"
  | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AddonManager: "resource://gre/modules/AddonManager.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  LoginHelper: "resource://gre/modules/LoginHelper.sys.mjs",
  OSKeyStore: "resource://gre/modules/OSKeyStore.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  // Firefox 158 has no Services.search; SearchHost.sys.mjs imports the module the same way.
  SearchService: "moz-src:///toolkit/components/search/SearchService.sys.mjs",
});

export const SETUP_URL = "about:vimma-setup";
const PAGE_URL = "chrome://browser/content/vimma/setup/setup.html";
const CONTRACT = "@mozilla.org/network/protocol/about;1?what=vimma-setup";
const OFFERED_PREF = "vimma.setup.offered";
// Tests point AMO at a local server; a user never needs to.
const AMO_PREF = "vimma.setup.amoApi";
const CONFIG_PATH_PREF = "vimma.config.path";
/** The chapters whose stop screen was reached, comma-separated (decision 19). */
const CHAPTERS_PREF = "vimma.setup.chapters";
/** What `:theme` remembered, in force without `[theme] appearance` (theme-appearance B4). */
const APPEARANCE_PREF = "vimma.theme.appearance";
// Settings hides Make Default while this pref is locked (main.js, isNotDefaultPane).
const DEFAULT_BUTTON_PREF = "pref.general.disable_button.default_browser";
const WIZARD_URL = "chrome://browser/content/migration/migration-dialog-window.html";
/** Firefox's own primary password dialog, as Settings opens it (passwords-autofill.mjs). */
const PRIMARY_PASSWORD_URL = "chrome://mozapps/content/preferences/changemp.xhtml";

/** An nsIAboutModule that is its own nsIFactory, as about:vimma's (AboutVimma.sys.mts). */
const aboutModule = {
  QueryInterface: ChromeUtils.generateQI(["nsIAboutModule", "nsIFactory"]),
  getURIFlags() {
    return Ci.nsIAboutModule.ALLOW_SCRIPT | Ci.nsIAboutModule.IS_SECURE_CHROME_UI;
  },
  getChromeURI() {
    return Services.io.newURI(PAGE_URL);
  },
  newChannel(uri: nsIURI, loadInfo: nsILoadInfo) {
    const channel = Services.io.newChannelFromURIWithLoadInfo(
      Services.io.newURI(PAGE_URL),
      loadInfo,
    );
    channel.originalURI = uri;
    return channel;
  },
  createInstance(iid: nsIJSIID<unknown>): unknown {
    return aboutModule.QueryInterface(iid);
  },
};

/**
 * Every add-on the page has been shown, by GUID: an install is only ever for one of these, so a
 * page that was tampered with cannot name a file of its own (decision 4).
 */
const offered: Map<string, AddonEntry> = new Map();

/** @returns null offline or after 10 s */
async function amoResults(url: string): Promise<unknown[] | null> {
  let timer: number | undefined;
  const timeout = new Promise((resolve) => {
    timer = lazy.setTimeout(() => resolve(null), AMO_TIMEOUT_MS);
  });
  const request = fetch(url, { credentials: "omit", cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => (Array.isArray(j?.results) ? j.results : null))
    .catch(() => null);
  try {
    return (await Promise.race([request, timeout])) as unknown[] | null;
  } finally {
    lazy.clearTimeout(timer);
  }
}

async function installedIds() {
  const addons = await lazy.AddonManager.getAddonsByTypes(["extension"]);
  return new Set(addons.map((a) => a.id));
}

function remember(list: AddonEntry[]) {
  for (const a of list) if (a.url) offered.set(a.guid, a);
  return list;
}

const amoBase = () => Services.prefs.getStringPref(AMO_PREF, AMO_API);

/** The file the setup edits: config.toml, or the one `vimma.config.path` names (decision 11). */
const configFile = () => ConfigHost.configFile;

/**
 * Firefox's shell service: the proxy whose own object carries AppLauncher's wrappers, so a call
 * here takes the same path as Settings' Make Default.
 */
const shell = () =>
  ChromeUtils.importESModule("moz-src:///browser/components/shell/ShellService.sys.mjs")
    .ShellService;

/**
 * The import wizard open over a setup page's browser, until it closes.
 */
const wizards: WeakMap<MozBrowser, Promise<"closed">> = new WeakMap();

/**
 * The primary password dialog open over a setup page's browser, until it closes.
 */
const primaryDialogs: WeakMap<MozBrowser, Promise<PrimaryPasswordResult>> = new WeakMap();

/**
 * What the saved passwords step's offer came to: a primary password is set now, the dialog
 * closed without one, or it cannot open here.
 */
type PrimaryPasswordResult = "set" | "not-set" | "unavailable";

/**
 * Whether the saved passwords step may offer a primary password: none is set and policy allows
 * creating one, as Settings checks (passwords-autofill.mjs, _initMasterPasswordUI).
 */
function offersPrimaryPassword() {
  return (
    !lazy.LoginHelper.isPrimaryPasswordSet() && Services.policies.isAllowed("createMasterPassword")
  );
}

/**
 * The choices each setup page was sent, by step, with the serial of that list (decision 7):
 * `enter` names an index into the list that page was shown and that list's serial, so a list
 * drawn again meanwhile (a config read, a visit with `h`) never shifts what an index means: an
 * older serial is refused as stale.
 * The agents step's list also keeps what `:mcp on`'s question would have remembered when it was
 * drawn (`ticket`), which its `enter` is checked against as that question's yes is (M65).
 */
const sent: WeakMap<MozBrowser, Map<string, SentList>> = new WeakMap();
interface SentList {
  serial: number;
  choices: SetupChoice[];
  /** the agents step's only */
  ticket?: McpConsentTicket;
}

/**
 * The agents step's consent ticket per page (M65): taken when the user arrives at the step,
 * kept when the step is drawn again (a config read, `:mcp on|off`), so that a redraw never
 * stands for a consent given after an `:mcp off`; dropped after each `enter` on it.
 */
const tickets: WeakMap<MozBrowser, McpConsentTicket> = new WeakMap();

/** The serial of the next list sent. */
let nextSerial = 1;

function sentTo(browser: MozBrowser) {
  let m = sent.get(browser);
  if (!m) sent.set(browser, (m = new Map()));
  return m;
}

/**
 * A private window's page saves nothing (behaviour 15), and neither does a page whose window
 * is not found. Through the window list, as close(): ownerGlobal reads undefined from here.
 */
function isPrivate(browser: MozBrowser | null) {
  if (!browser) return true;
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.gBrowser?.browsers.includes(browser as MozTabBrowser)) {
      return lazy.PrivateBrowsingUtils.isWindowPrivate(win);
    }
  }
  return true;
}

/**
 * Why Make Default cannot be asked here, as Settings hides its button (main.js,
 * isNotDefaultPane; DefaultBrowserHelper.canCheck), or null when it can.
 */
function whyNoDefault(): "flatpak" | "policy" | "locked" | null {
  if (AppLauncher.underFlatpak()) return "flatpak";
  if (!Services.policies.isAllowed("setDefaultBrowser")) return "policy";
  if (Services.prefs.prefIsLocked(DEFAULT_BUTTON_PREF)) return "locked";
  return null;
}

/** The window of a prompt that has no dialog box to open in (Prompter.sys.mjs, COMMON_DIALOG). */
const PROMPT_WINDOW_URL = "chrome://global/content/commonDialog.xhtml";

/** The prompt windows open now. */
const promptWindows = (): Set<Window> =>
  new Set(
    [...Services.wm.getEnumerator(null)].filter(
      (w) => w.document?.documentURI === PROMPT_WINDOW_URL,
    ),
  );

/**
 * Resolves once the dialogs over `browser`'s tab, and the prompt windows opened since `before`,
 * are answered: one that opens within `appear` ms, then every one open, or the tab closed.
 * changemp.xhtml tells of a new password in an alert that opens as the dialog closes, and in a
 * window of its own: the dialog's frame has no dialog box to hold it (Prompter.sys.mjs,
 * ModalPrompter's modalType falls back to MODAL_TYPE_WINDOW). A prompt that was already open
 * (another window's, an add-on's) is not waited for. Polled, since that window gives the setup
 * no event to wait on.
 */
async function dialogsAnswered(
  win: BrowserWindow,
  browser: MozBrowser,
  before: Set<Window>,
  appear: number = 2000,
) {
  const box = win.gBrowser.getTabDialogBox(browser);
  const open = () =>
    [...promptWindows()].some((w) => !before.has(w)) ||
    box.getTabDialogManager().dialogs.length > 0 ||
    box.getContentDialogManager().dialogs.length > 0;
  const step = 100;
  const wait = () => new Promise((resolve) => lazy.setTimeout(resolve, step));
  for (let t = 0; t < appear && !open(); t += step) await wait();
  while (open() && win.gBrowser?.getTabForBrowser(browser)) await wait();
}

/**
 * Gives the setup page the focus back when its tab is the one shown.
 */
function refocus(browser: MozBrowser) {
  for (const win of Services.wm.getEnumerator("navigator:browser")) {
    if (win.gBrowser?.selectedBrowser === browser) {
      browser.focus();
      return;
    }
  }
}

/** A step of setup v2 the page draws so far (BUILT_STEPS), or undefined. */
const builtStep = (id: string) =>
  BUILT_STEPS.includes(id) ? STEPS.find((s) => s.id === id) : undefined;

/** @returns what the file leaves to Firefox and `:theme` */
async function runtime(): Promise<SetupRuntime> {
  const s = lazy.SearchService;
  await s.init();
  const pref = Services.prefs.prefHasUserValue(APPEARANCE_PREF)
    ? Services.prefs.getStringPref(APPEARANCE_PREF, "")
    : "";
  return {
    engine: (await s.getDefault()).name,
    engines: (await s.getVisibleEngines()).map((e) => e.name),
    ...(["dark", "light", "system"].includes(pref) ? { appearance: pref } : {}),
    // `:mcp on|off`'s pref and `:mcp off`'s hold: the agents step's value in force (behaviour 9).
    mcp: McpHost.switchState,
  };
}

/**
 * The values in force for `text`, the file now (null: missing, the defaults): its own when it
 * loads, else the config in force, which the broken file did not replace, else the defaults.
 */
function inForceFor(text: string | null, rt: SetupRuntime) {
  // With the files config.toml imports (docs/specs/config-imports.md decision 7).
  const parsed = ConfigHost.parseConfigText(text);
  const config = parsed.errors.length ? ConfigHost.config : parsed.config;
  return inForceOf(config ?? null, rt);
}

/** config.toml's text, read as a poll reads it; null when it is missing or cannot be read. */
async function readConfigText() {
  const text = await ConfigHost.readConfigText();
  return typeof text === "string" ? text : null;
}

export const SetupHost = {
  /** Once per process (vimma.js): about:vimma-setup resolves from then on. */
  register() {
    const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
    if (registrar.isContractIDRegistered(CONTRACT)) return;
    registrar.registerFactory(
      Components.ID(Services.uuid.generateUUID().toString()),
      SETUP_URL,
      CONTRACT,
      aboutModule,
    );
  },

  /**
   * Why startup does not offer the setup, or null when it may (decision 1): another config file
   * is in force, a test harness runs the browser, or the profile was offered it already.
   */
  get offerBlocked(): "path" | "automation" | "done" | null {
    if (Services.prefs.getStringPref(CONFIG_PATH_PREF, "")) return "path";
    if (Cu.isInAutomation) return "automation";
    if (Services.prefs.getBoolPref(OFFERED_PREF, false)) return "done";
    return null;
  },

  /**
   * Opens the welcome screen in front, once per profile. The pref is set before the page
   * loads, so a crash or a closed window never shows it twice.
   * @returns whether it opened
   */
  offer(win: BrowserWindow): boolean {
    if (Services.prefs.getBoolPref(OFFERED_PREF, false)) return false;
    Services.prefs.setBoolPref(OFFERED_PREF, true);
    // Firefox writes a changed pref about 500 ms later (Preferences::HandleDirty in
    // modules/libpref/Preferences.cpp); a crash in that window would offer the setup again.
    Services.prefs.savePrefFile(null);
    const tab = win.gBrowser.addTrustedTab(SETUP_URL);
    win.gBrowser.selectedTab = tab;
    return true;
  },

  /**
   * An add-on step's curated list (decision 13): AMO's current files, or the offline list.
   * @param step  the content blocker or the password manager (password-storage
   *   decision 10)
   */
  async curated(step: string = "content_blocker") {
    const list = Object.hasOwn(ADDON_STEPS, step) ? (ADDON_STEPS[step] ?? CURATED) : CURATED;
    const installed = await installedIds();
    const results = await amoResults(amoCuratedUrl(amoBase(), list));
    if (!results) return { addons: curatedOffline(installed, list), offline: true };
    const addons = amoEntries(results, { curated: true, installed, list });
    return {
      addons: remember(addons.length ? addons : curatedOffline(installed, list)),
      offline: false,
    };
  },

  async search(terms: string): Promise<{ addons: AddonEntry[]; offline: boolean }> {
    const results = await amoResults(amoSearchUrl(terms, amoBase()));
    if (!results) return { addons: [], offline: true };
    return {
      addons: remember(amoEntries(results, { installed: await installedIds() })),
      offline: false,
    };
  },

  /** The visible engines, app-provided first (decision 5), and the current default. */
  async engines() {
    const s = lazy.SearchService;
    await s.init();
    const visible = (await s.getVisibleEngines()).map((e) => e.name);
    const app = new Set((await s.getAppProvidedEngines()).map((e) => e.name));
    const names = [...visible.filter((n) => app.has(n)), ...visible.filter((n) => !app.has(n))];
    // config.toml's [search] default, found as SearchHost applies it, else Firefox's default.
    const current = SearchHost.configuredDefault(names) ?? (await s.getDefault()).name;
    return { names, current };
  },

  /**
   * The notice the welcome screen and the setting steps show when config.toml cannot take an
   * edit, or null.
   */
  async configProblem() {
    return (await this.configProblemAt())?.text ?? null;
  },

  /**
   * As configProblem, with the name of the file that must load first: config.toml, or the file
   * it imports that holds the error (docs/specs/config-imports.md).
   */
  async configProblemAt(): Promise<{ text: string; file: string } | null> {
    const path = configFile();
    const at = (text: string | null, file = "config.toml") => (text ? { text, file } : null);
    // Read as a poll reads it, so that a FIFO in its place never blocks IOUtils' queue.
    const text = await ConfigHost.readConfigText();
    if (text === null) return null;
    if (typeof text !== "string") return at(`${path}: ${text.problem}`);
    const mac = Services.appinfo.OS === "Darwin";
    // A file that does not load: its first error, with its file (config.toml, or a file it
    // imports) and line.
    const first = ConfigHost.parseConfigText(text).errors[0];
    if (first) {
      const where = first.filePath ?? path;
      return at(
        `${where}:${first.line ?? 1}: ${first.path ? `${first.path}: ` : ""}${first.message}`,
        first.file,
      );
    }
    // Else the writer's own check (ConfigHost.setConfigKeys), so that whatever it would refuse
    // after `enter` shows before it.
    const r = setConfigKeysText(text, [{ table: "search", key: "default", value: "x" }], {
      mac,
      files: ConfigHost.writerFiles,
    });
    return at("error" in r ? `${path}${r.error.slice("config.toml".length)}` : null);
  },

  /** Notified after every read of config.toml (behaviour 12: a step draws its line again). */
  CONFIG_READ_TOPIC,

  /** Notified when `:mcp on|off` or the file turn agents on or off: the agents step redraws. */
  MCP_CHANGED_TOPIC,

  /**
   * What setup v2's welcome screen needs (behaviours 2 and 13, decision 19): the chapters
   * finished before, whether this is a private window, and the parse error, if any.
   * @param browser  the page's
   */
  async flowStart(browser: MozBrowser | null) {
    const finished = Services.prefs
      .getStringPref(CHAPTERS_PREF, "")
      .split(",")
      .filter((id) => CHAPTERS.some((c) => c.id === id));
    return { finished, private: isPrivate(browser), problem: await this.configProblem() };
  },

  /**
   * Records a chapter whose stop screen was reached, outside a private window (decision 19).
   */
  finishChapter(browser: MozBrowser | null, id: string) {
    if (isPrivate(browser) || !CHAPTERS.some((c) => c.id === id)) return;
    const list = Services.prefs.getStringPref(CHAPTERS_PREF, "").split(",").filter(Boolean);
    if (list.includes(id)) return;
    Services.prefs.setStringPref(CHAPTERS_PREF, [...list, id].join(","));
  },

  /**
   * One step as the page draws it, with the value in force selected (behaviour 9), each
   * choice's line (behaviour 12), and why it cannot save here (behaviours 13 and 15). The
   * choices are remembered for that page's `enter` (decision 7).
   * @param options  `fresh`: the user arrives at the step (or comes
   *   back to it after a refusal), with the cursor on the value in force: the agents step takes
   *   a new consent ticket only then
   */
  async stepView(
    browser: MozBrowser | null,
    id: string,
    { fresh = false }: { fresh?: boolean } = {},
  ) {
    const step = builtStep(id);
    if (!step || !browser) return null;
    // The list this page had for the step is gone until the new one is sent.
    sentTo(browser).delete(id);
    if (step.id === "default_browser" || step.id === "bring_your_data") {
      const { choices, selected, status } = actionChoices(step.id, this.movingInState());
      const serial = nextSerial++;
      sentTo(browser).set(id, { serial, choices });
      return {
        id,
        kind: step.kind,
        title: step.title,
        question: step.question,
        text: textParts(step.text),
        choices: choices.map((c) => ({
          label: c.label,
          keep: false,
          lines: [],
          note: null,
          window: null,
          run: !!c.run,
          record: false,
        })),
        selected,
        blocked: null,
        status,
        serial,
      };
    }
    const rt = await runtime();
    const text = await readConfigText().catch(() => null);
    const inForce = inForceFor(text, rt);
    const engines = step.id === "search_engine" ? (await this.engines()).names : [];
    const omarchy = step.id === "colours" ? await ThemeHost.omarchyFound() : false;
    const mac = !!ConfigHost.keymap?.mac;
    const { choices, selected } = stepChoices(step, inForce, { engines, omarchy, mac });
    const serial = nextSerial++;
    const agent = step.id === "agents" ? McpHost.setupAgent() : {};
    // Only an arrival takes one: a redraw after an `enter` spent it takes none, and "on" is
    // then refused until the user arrives at the step again.
    if (step.id === "agents" && fresh) tickets.set(browser, McpHost.consentTicket());
    const ticket = step.id === "agents" ? tickets.get(browser) : undefined;
    sentTo(browser).set(id, { serial, choices, ...(ticket ? { ticket } : {}) });
    // The saved passwords step (password-storage behaviour 5): keep offers a primary password
    // when none is set; with one set, the step says so and offers nothing more.
    const passwords = step.id === "saved_passwords";
    const offer = passwords && offersPrimaryPassword();
    let blocked: string | null = null;
    if (step.kind === "setting") {
      const problem = await this.configProblemAt();
      if (isPrivate(browser)) blocked = "A private window saves nothing to config.toml.";
      else if (problem) {
        const until = problem.file === "config.toml" ? "it loads" : `${problem.file} loads`;
        blocked = `${problem.text}. config.toml is not written until ${until}.`;
      }
    }
    const keymap = ConfigHost.keymap;
    return {
      id,
      kind: step.kind,
      title: step.title,
      question: step.question,
      text: textParts(keymap ? fillStepText(step, keymap) : step.text),
      // Per choice, the prefix step's key that lists every key, drawn with that prefix
      // (behaviour 25), and the hint step's letters, which the page's layout guess matches
      // (behaviour 26): the keys pressed stay in the page (decision 10).
      prefixKeys: keymap && step.id === "prefix_key" ? prefixHints(step, keymap, choices) : null,
      // What the page judges a key pressed on the prefix step by, so that the keys pressed
      // there stay in the page (decision 21); saveStep judges the chord saved again.
      prefixRules: keymap && step.id === "prefix_key" ? prefixRules(keymap) : null,
      layouts:
        step.id === "hint_letters"
          ? choices.map((c) => (c.keep ? null : String(c.edits[0]?.value)))
          : null,
      choices: choices.map((c) => ({
        label: c.label,
        keep: !!c.keep,
        lines: choiceLines(step, c, inForce, { omarchy, missing: !!agent.missing }),
        note: choiceNote(step, c, inForce, agent),
        // The window this choice leaves, for the step's drawing; null outside chapter 3.
        window: windowSketch(step, c, inForce),
        run: false,
        record: !!c.record,
        offer: offer && c.edits.some((e) => e.key === "save" && e.value === true),
      })),
      selected,
      blocked,
      status:
        passwords && lazy.LoginHelper.isPrimaryPasswordSet()
          ? "A primary password protects the passwords saved in Vimma: Vimma asks for it before it uses one."
          : "",
      serial,
    };
  },

  /**
   * What the Moving in steps offer now (behaviours 22 and 23): whether Vimma is the default
   * browser, whether and why not Make Default may be asked, and whether policy allows import.
   */
  movingInState() {
    return {
      ...this.defaultBrowserState(),
      why: whyNoDefault(),
      canImport: Services.policies.isAllowed("profileImport"),
    };
  },

  /**
   * `enter` on a Moving in step (decision 17): the choice at `index` of the list this page was
   * sent, as saveStep resolves it. Make Default goes through setDefaultBrowser and the import
   * through openImportWizard, after which the setup page gets the focus back, since the dialog
   * leaves it nowhere on the page (#1380). Works in a private window and with a broken
   * config.toml (behaviours 13 and 15): neither writes the file.
   */
  async runAction(
    browser: MozBrowser | null,
    id: string,
    index: number,
    serial?: number,
  ): Promise<{ result: ActionResult } | { error: string } | { stale: true }> {
    const step = builtStep(id);
    if (!step || (id !== "default_browser" && id !== "bring_your_data") || !browser) {
      return { error: "not a step that acts" };
    }
    const list = sent.get(browser)?.get(id);
    const choice = Number.isInteger(index) && index >= 0 ? list?.choices[index] : undefined;
    if (!list || !choice) return { error: "no such choice" };
    if (serial !== list.serial) return { stale: true };
    if (!choice.run) return { result: choice.result ?? "not-now" };
    if (id === "default_browser") return { result: await this.setDefaultBrowser() };
    const result = await this.openImportWizard(browser);
    refocus(browser);
    return { result };
  },

  /**
   * `enter` on a setting step (behaviours 4, 8, 14, 16; decisions 4 and 7): the choice at
   * `index` of the list this page was sent, planned again against config.toml as it is now,
   * inside the one edit queue, and written only where it changes the value in force. The search
   * engine must still be installed (behaviour 20). Stale, with nothing written, when `serial`
   * is not the list the host sent last, or the choice is no longer offered at `enter`.
   * @param serial  the serial of the list the page drew (stepView)
   * @param chord  the key combination pressed on the prefix step's own row
   *   (decision 21): read as one chord, judged against the keymap of config.toml as it is at
   *   `enter`, and written only as its canonical text, or refused with nothing written
   * The agents step's "on" while agents are off is the user's consent, checked and applied as a
   * yes to `:mcp on` is (behaviour 28, docs/security/12-agents-mcp.md M65): `turnedOn` then.
   */
  async saveStep(
    browser: MozBrowser | null,
    id: string,
    index: number,
    serial?: number,
    chord?: string,
  ): Promise<{ written: string[]; turnedOn?: true } | { error: string } | { stale: true }> {
    const step = builtStep(id);
    if (!step || step.kind !== "setting" || !browser) return { error: "not a step that saves" };
    if (isPrivate(browser)) return { error: "a private window saves nothing" };
    const list = sent.get(browser)?.get(id);
    const choice = Number.isInteger(index) && index >= 0 ? list?.choices[index] : undefined;
    if (!list || !choice) return { error: "no such choice" };
    if (serial !== list.serial) return { stale: true };
    // A chord only for the row that records one, and only one chord in Vimma's notation.
    const pressed = chord === undefined ? null : readPrefix(chord);
    if (chord !== undefined && (!choice.record || pressed === null)) {
      return { error: "not a key the prefix step takes" };
    }
    if (step.id === "search_engine" && !choice.keep) {
      const name = choice.edits[0]?.value;
      if (!(await this.engines()).names.includes(String(name))) return { stale: true };
    }
    const rt = await runtime();
    const omarchy = await ThemeHost.omarchyFound();
    let written: TomlEdit[] | null = [];
    let turnsOn = false;
    const why = await ConfigHost.setConfigKeys((text) => {
      // Judged with the files config.toml imports: the values in force are the merge's
      // (docs/specs/config-imports.md behaviour 24).
      const parsed = ConfigHost.parseConfigText(text);
      if (!parsed.config || parsed.errors.length) {
        const file = parsed.errors[0]?.file;
        return {
          error: file
            ? `${file} does not load; fix it first`
            : "config.toml does not load; fix it first (:config shows it)",
        };
      }
      // The hold read now, inside the queue with the file: `:mcp off` may have run meanwhile.
      const now = inForceOf(parsed.config, { ...rt, mcp: McpHost.switchState });
      if (pressed !== null) {
        // The page only proposes: the chord is judged again by the keymap of the file as it is
        // now, and the edited file must load (setConfigKeys) before anything is written.
        const refused = parsed.keymap ? prefixRefusal(pressed, prefixRules(parsed.keymap)) : null;
        if (refused) return { error: refused };
        written = planPrefix(pressed, now);
        return written;
      }
      turnsOn = agentsTurnOn(step, choice, now);
      // `enter` on "on" is the consent `:mcp on`'s yes is (behaviour 28): refused where that
      // yes would be, before anything is written.
      if (turnsOn) {
        const refused = list.ticket ? McpHost.consentRefusal(list.ticket) : "no consent asked";
        if (refused) return { error: `${refused}; nothing written` };
      }
      written = planAtEnter(step, choice, now, { omarchy });
      return written ?? [];
    });
    // Spent by this enter, whatever came of it: the next consent needs the step drawn anew.
    if (step.id === "agents") tickets.delete(browser);
    if (why !== null) return { error: why };
    if (written === null) return { stale: true };
    const lines = written.length ? editLines(written) : [];
    if (turnsOn && list.ticket) {
      // After the write and its read, as `:mcp on`'s yes: ends `:mcp off`'s hold, unless an
      // `:mcp off` ran while the file was written.
      const after = McpHost.consentFromSetup(list.ticket);
      if (after) return { error: `${after}; config.toml was written, agents stay off` };
      return { written: lines, turnedOn: true };
    }
    return { written: lines };
  },

  /**
   * The AddonInstall for an offered entry: AMO's file, checked against AMO's hash. Separate so
   * that tests can supply a local XPI, because AddonManager's own methods are read-only.
   */
  installFor(entry: AddonEntry) {
    return lazy.AddonManager.getInstallForURL(entry.url, { hash: entry.hash, name: entry.name });
  },

  /**
   * One add-on through Firefox's AMO path (decision 3): signature checks, enterprise policy and
   * the standard permission prompt are Firefox's own; Vimma never answers the prompt.
   * @param browser  the setup page's browser, which the prompt anchors to.
   *   Without one, "failed": Firefox's permission prompt throws on a null anchor
   *   (ExtensionsUI.sys.mjs getTabBrowser), and the page would stay at "applying".
   * @param guid  one the page was shown
   */
  async install(
    browser: MozBrowser | null,
    guid: string,
  ): Promise<"installed" | "declined" | "failed"> {
    const entry = offered.get(guid);
    if (!entry || !browser) return "failed";
    const AM = lazy.AddonManager;
    const install = await this.installFor(entry);
    return new Promise((resolve) => {
      const done = (r: "installed" | "declined" | "failed") => {
        install.removeListener(listener);
        resolve(r);
      };
      const listener = {
        onInstallEnded: () => done("installed"),
        onInstallCancelled: () => done("declined"),
        onDownloadCancelled: () => done("declined"),
        onInstallFailed: () => done("failed"),
        onDownloadFailed: () => done("failed"),
      };
      install.addListener(listener);
      AM.installAddonFromAOM(browser, Services.io.newURI(SETUP_URL), install);
    });
  },

  /**
   * Whether Vimma is the default browser now, and whether the default browser step may ask to
   * make it so: not where Settings hides its Make Default button (main.js, isNotDefaultPane;
   * DefaultBrowserHelper.canCheck): a policy against it, its locked pref, or Flatpak, which can
   * neither set nor detect the default.
   */
  defaultBrowserState(): { isDefault: boolean; canSet: boolean } {
    if (AppLauncher.underFlatpak()) return { isDefault: false, canSet: false };
    let isDefault = false;
    try {
      // forAllTypes, as Settings asks; AppLauncher's wrapper also counts Omarchy's router.
      isDefault = Boolean(shell().isDefaultBrowser(false, true));
    } catch (e) {
      console.error("vimma: setup cannot tell whether Vimma is the default browser", e);
    }
    return { isDefault, canSet: whyNoDefault() === null };
  },

  /**
   * Make Default, as Settings' button asks it (decision 17): Firefox's shell service, which
   * checks the policy again, through AppLauncher's wrapper where a package installed one
   * (security O10, O11). Nothing is asked, and "already" is the answer, when Vimma already is
   * the default.
   * @returns "asked" when the system
   *   took the request but the check still says another browser is the default
   */
  async setDefaultBrowser(): Promise<"default" | "already" | "asked" | "unavailable" | "failed"> {
    const before = this.defaultBrowserState();
    if (before.isDefault) return "already";
    if (!before.canSet) return "unavailable";
    try {
      await shell().setDefaultBrowser(false);
    } catch (e) {
      console.error("vimma: setup cannot make Vimma the default browser", e);
      return "failed";
    }
    return this.defaultBrowserState().isDefault ? "default" : "asked";
  },

  /**
   * Firefox's import wizard as a dialog over the setup page's tab, as Firefox's tabModal path
   * opens it (MigrationUtils.showMigrationWizard), which gives no close signal of its own; the
   * dialog box's closedPromise does (decision 17). Only over a browser showing the setup page,
   * and never where the profileImport policy forbids it (security P9). A second request while
   * the wizard is open waits for the same dialog. Closing the tab closes the wizard, which
   * resolves it.
   * @param browser  the setup page's browser
   */
  openImportWizard(browser: MozBrowser | null): Promise<"closed" | "unavailable"> {
    const open = browser && wizards.get(browser);
    if (open) return open;
    if (!browser || browser.currentURI?.spec !== SETUP_URL) return Promise.resolve("unavailable");
    if (!Services.policies.isAllowed("profileImport")) return Promise.resolve("unavailable");
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const gBrowser = win.gBrowser;
      if (!gBrowser?.getTabForBrowser(browser)) continue;
      let closedPromise: Promise<void>;
      try {
        const { MigrationUtils } = ChromeUtils.importESModule(
          "moz-src:///browser/components/migration/MigrationUtils.sys.mjs",
        );
        ({ closedPromise } = gBrowser.getTabDialogBox(browser).open(
          WIZARD_URL,
          { features: "resizable=no", modalType: Ci.nsIPrompt.MODAL_TYPE_CONTENT },
          {
            options: { entrypoint: MigrationUtils.MIGRATION_ENTRYPOINTS.FILE_MENU, tabModal: true },
          },
        ));
      } catch (e) {
        // A step waiting on the wizard would otherwise never move on.
        console.error("vimma: setup cannot open the import wizard", e);
        return Promise.resolve("unavailable");
      }
      const closed: Promise<"closed"> = closedPromise.then(() => {
        wizards.delete(browser);
        return "closed";
      });
      wizards.set(browser, closed);
      return closed;
    }
    return Promise.resolve("unavailable");
  },

  /**
   * The saved passwords step's offer (password-storage behaviour 5, decision 6): Firefox's own
   * primary password dialog as a dialog over the setup page's tab, as the import wizard opens,
   * so that the password is typed into Firefox's dialog and the page never sees it. Where
   * Firefox asks for the system's login before a primary password is set (Windows, macOS:
   * LoginHelper.getOSAuthEnabled), so does this. Only over a browser showing the setup page,
   * outside a private window, with no primary password set and policy allowing one. A second
   * request while the dialog is open waits for the same dialog.
   * @param browser  the setup page's browser
   */
  openPrimaryPassword(browser: MozBrowser | null): Promise<PrimaryPasswordResult> {
    const open = browser && primaryDialogs.get(browser);
    if (open) return open;
    if (!browser || browser.currentURI?.spec !== SETUP_URL || isPrivate(browser)) {
      return Promise.resolve("unavailable");
    }
    if (!offersPrimaryPassword()) return Promise.resolve("unavailable");
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const gBrowser = win.gBrowser;
      if (!gBrowser?.getTabForBrowser(browser)) continue;
      const shown = (async () => {
        if (lazy.LoginHelper.getOSAuthEnabled()) {
          const login = await lazy.OSKeyStore.ensureLoggedIn(
            "set a primary password for Vimma's saved passwords",
            "Vimma",
            win,
            false,
          );
          if (!login.authenticated) return "not-set";
        }
        const before = promptWindows();
        const { closedPromise } = gBrowser.getTabDialogBox(browser).open(PRIMARY_PASSWORD_URL, {
          features: "resizable=no",
          modalType: Ci.nsIPrompt.MODAL_TYPE_CONTENT,
        });
        await closedPromise;
        // As Settings' closingCallback: about:logins and the login prompts follow the change.
        Services.obs.notifyObservers(null, "passwordmgr-primary-pw-changed");
        const set = lazy.LoginHelper.isPrimaryPasswordSet();
        // A new password is announced in an alert of the dialog's own (changemp.js,
        // setPassword), which opens as the dialog closes: the page takes the focus back once
        // that is answered, not from under it.
        if (set) await dialogsAnswered(win, browser, before);
        return set ? "set" : "not-set";
      })()
        .catch((e) => {
          console.error("vimma: setup cannot open the primary password dialog", e);
          return "unavailable";
        })
        .then((r) => {
          primaryDialogs.delete(browser);
          refocus(browser);
          return r as PrimaryPasswordResult;
        });
      primaryDialogs.set(browser, shown);
      return shown;
    }
    return Promise.resolve("unavailable");
  },

  /**
   * The <browser> showing `page`. Searched from the windows, because the page's
   * browsingContext.embedderElement is null once a process switch has replaced the context.
   * @param page  the setup page's window
   */
  browserFor(page: Window): MozTabBrowser | null {
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const found = win.gBrowser?.browsers.find((b) => b.contentWindow === page);
      if (found) return found;
    }
    return null;
  },

  /** @param browser  closes the page's tab */
  close(browser: MozBrowser | null) {
    // Through the window list, as browserFor: the browser's ownerGlobal seen from here has no
    // gBrowser.
    for (const win of Services.wm.getEnumerator("navigator:browser")) {
      const gBrowser = win.gBrowser;
      const tab = browser && gBrowser?.getTabForBrowser(browser);
      if (tab) {
        gBrowser.removeTab(tab);
        return;
      }
    }
  },
};
