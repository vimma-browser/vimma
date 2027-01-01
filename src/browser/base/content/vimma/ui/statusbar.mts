/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The always-visible status bar (spec: docs/specs/m2-statusbar-whichkey.md; the which-key strip
// was dropped: only prefix+? lists the bindings).
// vimma-core decides what it says (statusbar.ts); this module gathers the inputs from the
// window and the host, renders at most once per frame, and never reads layout on the render
// path: the bar's width comes from a ResizeObserver.

import {
  fitStatus,
  revealMs,
  securityFromState,
  sharingCues,
  startsReveal,
  statusAnnouncement,
  statusbarShows,
  statusSegments,
} from "../core/statusbar.mjs";
import { DEFAULT_CONFIG, STATUSBAR_SHOW_SETTINGS } from "../core/defaults.mjs";
import { NoticeConfig } from "./notice.mjs";
import { readerOriginalUrl } from "../core/pageurl.mjs";
import { HIDDEN_ATTR as TOOLBAR_HIDDEN_ATTR } from "./toolbar.mjs";
import { TABLINE_ATTR, TabLineConfig } from "./tabline.mjs";
import { LoadProgress } from "./load-progress.mjs";
import { TabColors } from "./tab-colors.mjs";

import type { Mode } from "../core/modes.mjs";
import type { FindStatus } from "../core/find.mjs";
import type {
  Announced,
  ElementStatus,
  HintStatus,
  HoverStatus,
  Segment,
  StatusbarMoment,
  StatusInput,
  UrlOrigin,
} from "../core/statusbar.mjs";
import type { StatusbarShowSetting } from "../core/defaults.mjs";
import type { ConfigError } from "../core/config.mjs";
import type { UpdateNotice } from "../core/updates.mjs";
import type { PdfState } from "../core/pdf.mjs";
import type { DownloadSegment } from "../core/downloads.mjs";

const lazy = {} as Lazy<"BrowserUIUtils">;
ChromeUtils.defineESModuleGetters(lazy, {
  BrowserUIUtils: "resource:///modules/BrowserUIUtils.sys.mjs",
});

export const STATUSBAR_ID = "vimma-statusbar";
/**
 * `[statusbar] show` for every window (docs/specs/statusbar-hide.md decision 11): ConfigHost
 * writes it from the config, as `vimma.ui.tabline` and `vimma.ui.toolbar.hidden` work.
 */
export const STATUSBAR_PREF = "vimma.ui.statusbar";
/** On the root while the setting is "auto": the bar leaves the layout (decision 9). */
export const AUTO_ATTR = "vimma-statusbar-auto";
/** On the root while "auto" has the bar out of sight (behaviour 4). */
export const HIDDEN_ATTR = "vimma-statusbar-hidden";
const STYLESHEET = "chrome://browser/skin/vimma/statusbar.css";
const HTML_NS = "http://www.w3.org/1999/xhtml";
/** Characters in the probe that measures one column of the bar's font. */
const PROBE_CHARS = 10;
// SSTabRestoring: a restored tab's rename (m2-picker-rename) arrives with its session data.
const TAB_EVENTS = [
  "TabSelect",
  "TabOpen",
  "TabClose",
  "TabMove",
  "TabAttrModified",
  "TabShow",
  "SSTabRestoring",
];
// docs/specs/popup-blocked.md: the pop-up blocked bar comes and goes. A shown notification fires
// AlertActive; a removed one fires nothing, so its close click and the end of its closing
// transition stand in, and the blocker's own updates cover Firefox removing it.
const NOTIFICATION_EVENTS = ["AlertActive", "click", "transitionend"];
const BLOCKER_EVENTS = ["DOMUpdateBlockedPopups", "DOMUpdateBlockedRedirect"];
/** windows our sheets are loaded into (loading one twice throws) */
const styled: WeakSet<Window> = new WeakSet();

/** what the bar needs from VimmaHost, as plain functions */
interface StatusBarHost {
  status: () => {
    mode: Mode;
    pending: readonly string[];
    find?: FindStatus | null;
    pane?: { index: number; count: number } | null;
    view?: { index: number; count: number } | null;
    workspace?: { name: string; index: number; color?: string } | null;
    temporary?: number | null;
    configErrors?: readonly ConfigError[];
    configFile?: string;
    alerts?: readonly string[];
    agent?: {
      waiting: number;
      minutes: number | null;
      ran: boolean;
      builtin?: string | null;
    } | null;
    agentHere?: string | null;
    update?: UpdateNotice | null;
    element?: ElementStatus | null;
    hint?: HintStatus | null;
    popups?: string | null;
    hover?: HoverStatus | null;
    scrollArea?: boolean;
    pdf?: PdfState | null;
    downloads?: DownloadSegment | null;
    recording?: { name: string; count: number } | null;
    unkept?: readonly string[];
    agentKey?: string | null;
  };
  /** host state changes; returns unsubscribe */
  subscribe: (fn: () => void) => () => void;
  /** a user's tab rename (tab rename spec) */
  labelFor?: (tab: Element) => string | null;
}

export class StatusBar {
  declare win: EarlyBrowserWindow;
  declare host: StatusBarHost;
  declare bar: HTMLElement | null;
  declare left: HTMLElement | null;
  declare right: HTMLElement | null;
  declare live: HTMLElement | null;
  declare probe: HTMLElement | null;
  /** bar content width in CSS px, from the ResizeObserver */
  declare width: number;
  /** one column of the bar's font in CSS px; 0 until measured */
  declare column: number;
  declare frame: number;
  declare lastBar: string;
  /**
   * The agent segment as last drawn, for the control socket's `state.agent`: what is on
   * screen, which lags the gate's own state until the next redraw (the ran dot goes at
   * RAN_MS + 50 ms, later under load). Null when none is drawn.
   */
  declare drawnAgent: { waiting: number; ran: boolean } | null;
  /**
   * Which `↓` segment was last drawn, for the control socket's `state.downloads` (#1006): its
   * kind, never its text; null when none is drawn, as when the bar is too narrow for it.
   */
  declare drawnDownloads: DownloadSegment["kind"] | null;
  /** what the live region last said */
  declare announced: Announced;
  /** said with the next render's announcement (say) */
  declare queued: string | null;
  declare resize: ResizeObserver | null;
  /** the address bar's "in use" icons (toolbar-toggle 12) */
  declare identity: MutationObserver | null;
  declare unsubscribe: (() => void) | null;
  declare update: () => void;
  declare onNotification: (e: Event) => void;
  declare start: () => void;
  declare progress: { onLocationChange: () => void; onSecurityChange: () => void };
  /** the load's line and percentage (docs/specs/statusbar-load-progress.md) */
  declare load: LoadProgress;
  /** the last render's moment, which startsReveal compares the next with */
  declare moment: StatusbarMoment | null;
  /** when the reveal time ends (docs/specs/statusbar-hide.md behaviour 6), or null */
  declare revealUntil: number | null;
  /** renders again when the reveal time ends */
  declare revealTimer: number;
  /** whether the last render left the bar shown under "auto" (always true under "always") */
  declare shown: boolean;
  declare onSetting: () => void;

  /**
   * The pref, else `[statusbar] show`'s default, so a window drawn before the config is read
   * agrees with it, as the tab line's pref does.
   */
  static get setting(): StatusbarShowSetting {
    const fallback = DEFAULT_CONFIG.statusbar?.show ?? "always";
    const v = Services.prefs.getStringPref(STATUSBAR_PREF, fallback);
    return (STATUSBAR_SHOW_SETTINGS as readonly string[]).includes(v)
      ? (v as StatusbarShowSetting)
      : fallback;
  }

  static set setting(setting: StatusbarShowSetting) {
    Services.prefs.setStringPref(STATUSBAR_PREF, setting);
  }

  /** @param win  a browser window, possibly before its body exists */
  constructor(win: BrowserWindow, host: StatusBarHost) {
    this.win = win as EarlyBrowserWindow;
    this.host = host;
    this.bar = null;
    this.left = null;
    this.right = null;
    this.live = null;
    this.probe = null;
    this.width = 0;
    this.column = 0;
    this.frame = 0;
    this.lastBar = "";
    this.drawnAgent = null;
    this.drawnDownloads = null;
    this.announced = { mode: null, notFound: null };
    this.queued = null;
    this.resize = null;
    this.identity = null;
    this.unsubscribe = null;
    this.update = () => this.schedule();
    this.onNotification = (e) => {
      if ((e.target as Element | null)?.localName === "notification-message") {
        this.schedule();
      }
    };
    this.start = () => this.build();
    // The identity box (not secure, toolbar-toggle 12) follows the security state.
    this.progress = {
      onLocationChange: () => this.schedule(),
      onSecurityChange: () => this.schedule(),
    };
    this.load = new LoadProgress(win, () => this.schedule());
    this.moment = null;
    this.revealUntil = null;
    this.revealTimer = 0;
    this.shown = true;
    this.onSetting = () => {
      this.applySetting();
      this.schedule();
    };
  }

  init() {
    if (this.win.document.readyState === "loading") {
      // After browser-main.js's own DOMContentLoaded listener, which creates gBrowser.
      this.win.addEventListener("DOMContentLoaded", this.start, { once: true });
    } else {
      this.build();
    }
  }

  uninit() {
    const win = this.win;
    win.removeEventListener("DOMContentLoaded", this.start);
    if (this.frame) win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.resize?.disconnect();
    this.resize = null;
    this.identity?.disconnect();
    this.identity = null;
    if (this.bar) {
      for (const type of TAB_EVENTS) win.removeEventListener(type, this.update, true);
      for (const type of BLOCKER_EVENTS) win.removeEventListener(type, this.update, true);
      for (const type of NOTIFICATION_EVENTS) {
        win.removeEventListener(type, this.onNotification, true);
      }
      win.removeEventListener("focus", this.update, true);
      win.gBrowser?.removeProgressListener(this.progress);
      Services.prefs.removeObserver(STATUSBAR_PREF, this.onSetting);
    }
    if (this.revealTimer) win.clearTimeout(this.revealTimer);
    this.revealTimer = 0;
    win.document.documentElement?.removeAttribute(AUTO_ATTR);
    win.document.documentElement?.removeAttribute(HIDDEN_ATTR);
    this.load.detach();
    this.bar?.remove();
    this.bar = this.left = this.right = this.live = this.probe = null;
  }

  /**
   * Say `text` once in the bar's polite live region: a download that finished, failed or was
   * blocked (docs/specs/downloads.md, Behaviour 13).
   */
  announce(text: string) {
    if (this.live) this.live.textContent = text;
  }

  /**
   * Say `text` with the next render's announcement, after the mode it may change: a gb jump's
   * new place (docs/specs/tab-line.md decision 18), which the mode's own words would replace.
   */
  say(text: string) {
    this.queued = text;
    this.schedule();
  }

  /** Mark dirty; one render per frame however many triggers fire. */
  schedule() {
    if (this.frame || !this.bar) return;
    this.frame = this.win.requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private build() {
    // At DOMContentLoaded or later (init), once browser-main.js has created gBrowser.
    const win = this.win as BrowserWindow;
    const doc = win.document;
    const anchor = doc.getElementById("browser");
    if (this.bar || !anchor) return;
    // The theme tokens are ui/theme-host.mts's sheet (spec m5-omarchy-theme), loaded by vimma.js.
    if (!styled.has(win)) {
      win.windowUtils.loadSheetUsingURIString(STYLESHEET, win.windowUtils.AUTHOR_SHEET);
      styled.add(win);
    }
    const el = (tag: string, className?: string) => {
      const node = doc.createElementNS(HTML_NS, tag) as HTMLElement;
      if (className) node.className = className;
      return node;
    };

    const bar = el("div");
    bar.id = STATUSBAR_ID;
    // role=status is a polite live region; switch it off so title and URL changes stay quiet,
    // and announce the mode through its own region.
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "off");
    bar.setAttribute("aria-label", "Vimma status bar");
    this.left = el("div", "vimma-sb-side vimma-sb-left");
    this.right = el("div", "vimma-sb-side vimma-sb-right");
    this.live = el("span", "vimma-sb-live");
    this.live.setAttribute("aria-live", "polite");
    this.live.setAttribute("aria-atomic", "true");
    this.probe = el("span", "vimma-sb-probe");
    this.probe.setAttribute("aria-hidden", "true");
    this.probe.textContent = "0".repeat(PROBE_CHARS);

    bar.append(this.left, this.right, this.live, this.probe);
    anchor.after(bar);
    this.bar = bar;
    this.load.attach(bar);

    // Layout is fresh inside a ResizeObserver callback: measuring here forces no extra reflow.
    // The probe is observed too, so a font change (`[theme] font`, a zoom) re-measures the
    // column even when the bar keeps its width.
    this.resize = new win.ResizeObserver((entries) => {
      let refit = false;
      for (const entry of entries) {
        if (entry.target === this.bar) {
          this.width = entry.contentBoxSize[0]?.inlineSize ?? entry.contentRect.width;
          refit = true;
        } else if (entry.target === this.probe) {
          const w = entry.contentRect.width / PROBE_CHARS;
          if (w > 0 && w !== this.column) {
            this.column = w;
            refit = true;
          }
        }
      }
      if (refit) this.schedule();
    });
    this.resize.observe(bar);
    this.resize.observe(this.probe);

    for (const type of TAB_EVENTS) win.addEventListener(type, this.update, true);
    for (const type of BLOCKER_EVENTS) win.addEventListener(type, this.update, true);
    for (const type of NOTIFICATION_EVENTS) win.addEventListener(type, this.onNotification, true);
    // Focus moving into or out of a field changes the mode once the host detects it.
    win.addEventListener("focus", this.update, true);
    win.gBrowser.addProgressListener(this.progress);
    // Location, XR and serial use change no tab attribute; Firefox marks them on the address
    // bar's sharing icons (gPermissionPanel.updateSharingIndicator), for the selected tab.
    const permissionBox = doc.getElementById("identity-permission-box");
    if (permissionBox) {
      this.identity = new win.MutationObserver(() => this.schedule());
      (this.identity as MutationObserver).observe(permissionBox, {
        attributes: true,
        subtree: true,
        attributeFilter: ["sharing", "paused"],
      });
    }
    this.unsubscribe = this.host.subscribe(this.update);
    Services.prefs.addObserver(STATUSBAR_PREF, this.onSetting);
    this.applySetting();
    this.schedule();
  }

  /** Marks the root with the setting; the next render decides the hidden state. */
  private applySetting() {
    const root = this.win.document.documentElement;
    const auto = StatusBar.setting === "auto";
    root.toggleAttribute(AUTO_ATTR, auto);
    if (!auto) root.removeAttribute(HIDDEN_ATTR);
  }

  /**
   * docs/specs/statusbar-hide.md behaviours 4 to 7: core's rule decides from the host's mode and
   * pending keys, the selected tab's load, the reveal time and the whole segment list (a warning
   * the width left out still holds the bar). The moment is kept under "always" too, so a switch
   * to "auto" starts from the window's real state.
   */
  private decideShown(input: StatusInput, all: readonly Segment[]) {
    const win = this.win as BrowserWindow;
    const tab = win.gBrowser.selectedTab;
    const moment: StatusbarMoment = {
      mode: input.mode,
      // Another tab, pane, view or workspace, also on the same address (behaviour 6).
      place: JSON.stringify([
        tab.linkedPanel,
        input.pane?.index ?? null,
        input.view?.index ?? null,
        input.workspace?.name ?? null,
        input.workspace?.index ?? null,
        // Leaving a page's fullscreen is an arrival too: the bar was out of sight there, and a
        // fragment or pushState made in it would otherwise have used up its reveal time.
        this.win.document.documentElement.hasAttribute("inDOMFullscreen"),
      ]),
      // The bar's own address (barUrl): an about:blank's writer is part of it.
      url: input.tab?.url ?? null,
      loading: input.loading ?? false,
      segments: all,
    };
    const now = Date.now();
    if (startsReveal(this.moment, moment)) {
      this.revealUntil = now + revealMs(NoticeConfig.base);
      if (this.revealTimer) win.clearTimeout(this.revealTimer);
      // The end of the time changes nothing the bar listens to, so it renders again itself.
      this.revealTimer = win.setTimeout(
        () => {
          this.revealTimer = 0;
          this.schedule();
        },
        (this.revealUntil as number) - now + 20,
      );
    }
    this.moment = moment;
    const auto = this.win.document.documentElement.hasAttribute(AUTO_ATTR);
    this.shown =
      !auto ||
      statusbarShows({
        mode: input.mode,
        pending: input.pending ?? [],
        loading: input.loading ?? false,
        now,
        revealUntil: this.revealUntil,
        segments: all,
      });
    this.win.document.documentElement.toggleAttribute(HIDDEN_ATTR, !this.shown);
  }

  private input() {
    const status = this.host.status();
    const { mode, pending, find = null, pane = null, workspace = null } = status;
    // Only once the bar is built (render), so gBrowser exists.
    const gBrowser = (this.win as BrowserWindow).gBrowser;
    const tab = gBrowser.selectedTab;
    const visible = gBrowser.visibleTabs;
    const browser = tab.linkedBrowser;
    const loading = tab.hasAttribute("busy");
    const input: StatusInput = {
      mode,
      pending,
      tab: {
        index: visible.indexOf(tab) + 1,
        count: visible.length,
        title: browser.contentTitle || tab.label || null,
        ...barUrl(this.win as BrowserWindow, browser),
        label: this.host.labelFor?.(tab) ?? null,
        // docs/specs/tab-colors.md behaviour 19: the title segment shows the rule's name.
        name: TabColors.nameOf(browser),
      },
      loading,
      // docs/specs/statusbar-load-progress.md: the line is drawn here, the percentage by core.
      progress: this.load.render(browser, loading).percent,
      find,
      pane,
      view: status.view ?? null,
      workspace,
      temporary: status.temporary ?? null,
      configErrors: status.configErrors ?? [],
      configFile: status.configFile ?? "config.toml",
      alerts: status.alerts ?? [],
      agent: status.agent ?? null,
      agentHere: status.agentHere ?? null,
      update: status.update ?? null,
      element: status.element ?? null,
      hint: status.hint ?? null,
      hover: status.hover ?? null,
      scrollArea: status.scrollArea ?? false,
      popups: status.popups ?? null,
      pdf: status.pdf ?? null,
      downloads: status.downloads ?? null,
      // docs/specs/recorded-apis.md behaviour 3: `● rec shop 9 seen` while a recording runs.
      recording: status.recording ?? null,
      // Behaviour 3: `○ shop not kept` while a stopped recording waits to be kept.
      unkept: status.unkept ?? [],
      agentKey: status.agentKey ?? null,
    };
    // docs/specs/toolbar-toggle.md decision 12: the hidden toolbar's cues; shown, none.
    const root = this.win.document.documentElement;
    // docs/specs/tab-line.md decision 16: the drawn tab line shows the tab's place and name.
    if (!TabLineConfig.statusTab && root.hasAttribute(TABLINE_ATTR)) input.tabLineHasTab = true;
    if (root.hasAttribute(TOOLBAR_HIDDEN_ATTR)) {
      input.toolbarHidden = true;
      input.security = securityOf(browser);
      input.privateWindow = root.hasAttribute("privatebrowsingmode");
      input.sharing = sharingCues(browser._sharingState);
    }
    return input;
  }

  private render() {
    if (!this.bar) return;
    try {
      this.renderBar(this.input());
    } catch (e) {
      // A render that fails must not leave "auto" hidden: hidden is the exception, decided only
      // by a render that reached the rule (docs/security/06-chrome-ui-rendering.md C3).
      this.shown = true;
      this.win.document.documentElement.removeAttribute(HIDDEN_ATTR);
      console.error(e);
    }
  }

  private renderBar(input: StatusInput) {
    const all = statusSegments(input);
    this.decideShown(input, all);
    const columns = this.column > 0 ? Math.floor(this.width / this.column + 0.01) : 0;
    // A badge (a segment with a background) has half a column of padding on each side.
    const badges = all.filter((s) => s.bg).length;
    const fitted = fitStatus(all, columns - badges);
    const agent = fitted.find((s) => s.id === "agent");
    // Core marks the ran dot on the segment (a waiting count wins over it): its colours may
    // change without changing what state.agent.ran reports.
    this.drawnAgent = agent
      ? { waiting: input.agent?.waiting ?? 0, ran: agent.dot === true }
      : null;
    this.drawnDownloads = fitted.some((s) => s.id === "downloads")
      ? (input.downloads?.kind ?? null)
      : null;
    const key = JSON.stringify(fitted.map((s) => [s.id, s.text, s.fg, s.bg]));
    if (key !== this.lastBar) {
      this.lastBar = key;
      const side: (side: "left" | "right") => HTMLElement[] = (which) =>
        fitted.filter((s) => s.side === which).map((s) => this.segment(s));
      (this.left as HTMLElement).replaceChildren(...side("left"));
      (this.right as HTMLElement).replaceChildren(...side("right"));
    }
    // Spoken once, and not where focused UI speaks already (core statusAnnouncement).
    const { text, last } = statusAnnouncement(this.announced, {
      mode: input.mode,
      find: input.find,
      url: input.tab?.url ?? null,
      agentWaiting: input.agent?.waiting ?? 0,
      agentKey: input.agentKey ?? null,
      element: input.element ?? null,
      hint: input.hint ?? null,
      hover: input.hover ?? null,
    });
    this.announced = last;
    const said = [text, this.queued].filter(Boolean).join(". ");
    this.queued = null;
    const live = this.live as HTMLElement;
    // The same words twice (two gb jumps to the same place) change no text, which a screen
    // reader does not say again: a no-break space at the end makes it a change.
    if (said) live.textContent = said === live.textContent ? `${said}\u00a0` : said;
  }

  private segment(s: Segment) {
    const span = this.win.document.createElementNS(HTML_NS, "span") as HTMLElement;
    span.className = "vimma-sb-segment";
    span.dataset.segment = s.id;
    if (s.label) {
      // A glyph is never the only carrier (m7-a11y): the shown text is hidden from assistive
      // technology and the words are read in its place.
      const seen = this.win.document.createElementNS(HTML_NS, "span");
      seen.setAttribute("aria-hidden", "true");
      seen.textContent = s.text;
      const spoken = this.win.document.createElementNS(HTML_NS, "span");
      spoken.className = "vimma-sb-sr";
      spoken.textContent = s.label;
      span.append(seen, spoken);
    } else {
      span.textContent = s.text;
    }
    span.style.color = `var(${s.fg})`;
    if (s.bg) {
      span.classList.add("vimma-sb-badge");
      span.style.backgroundColor = `var(${s.bg})`;
    }
    return span;
  }
}

/**
 * The host as the bar shows it and its registrable domain, for truncation that never cuts the
 * latter (docs/security/06-chrome-ui-rendering.md C3). The base domain is counted in labels from
 * the
 * ASCII form Services.eTLD answers in, then taken from the display form, so an IDN host keeps
 * its Unicode. An IP address, or a host without a public suffix, is its own base.
 */
function originOf(uri: nsIURI): UrlOrigin | null {
  let host: string;
  try {
    host = uri.displayHost;
  } catch {
    return null;
  }
  if (!host) return null;
  let base = host;
  try {
    const labels = Services.eTLD.getBaseDomain(uri).split(".").length;
    base = host.split(".").slice(-labels).join(".");
  } catch {
    // An IP address or a single-label host: the whole host stays.
  }
  return { host, base };
}

/**
 * The tab's address for the bar, and its origin. An initial page (about:blank, the start page)
 * shows no address only when Firefox's address bar would show none
 * (BrowserUIUtils.checkEmptyPageOrigin): an about:blank a page opened or wrote into reads
 * `about:blank from <the page that controls it>` (docs/security/06-chrome-ui-rendering.md C3).
 */
function barUrl(
  win: BrowserWindow,
  browser: MozTabBrowser,
): { url: string | null; origin: UrlOrigin | null } {
  const uri = browser.currentURI;
  if (!uri) return { url: null, origin: null };
  const initial = win.isInitialPage?.(uri) ?? uri.spec === "about:blank";
  if (initial || uri.spec === "about:blank") {
    let empty: boolean;
    try {
      empty = lazy.BrowserUIUtils.checkEmptyPageOrigin(browser, uri);
    } catch {
      empty = uri.spec !== "about:blank";
    }
    if (empty) return { url: null, origin: null };
    // The page's own principal, inherited from whoever wrote it: never the opener's current
    // one, which may have navigated elsewhere since (C3). Unknown: the address alone.
    const principal = [
      browser.browsingContext?.currentWindowGlobal?.documentPrincipal,
      browser.contentPrincipal,
    ].find((p) => p?.isContentPrincipal);
    if (principal) {
      try {
        const from = Services.io.newURI(principal.originNoSuffix);
        const origin = originOf(from);
        if (origin) return { url: `${uri.spec} from ${origin.host}`, origin };
      } catch {
        // No origin to name: the address alone.
      }
    }
    return { url: uri.spec, origin: null };
  }
  const article = readerArticle(uri);
  if (article) return { url: displaySpec(article), origin: originOf(article) };
  return { url: displaySpec(uri), origin: originOf(uri) ?? innerOrigin(browser, uri) };
}

/**
 * Reader View's article, which Firefox's address bar and identity block name in place of the
 * about:reader address (ReaderMode.getOriginalUrlObjectForDisplay): the reader renders that
 * page's content, fetched from it. Null for any other page, and for a malformed reader address,
 * which the bar then shows as it is.
 */
function readerArticle(uri: nsIURI): nsIURI | null {
  const article = readerOriginalUrl(uri.spec);
  if (!article) return null;
  try {
    return Services.io.newURI(article);
  } catch {
    return null;
  }
}

/**
 * The origin of a URL without a host of its own: a nested one's inner URL (view-source:), else
 * the page's principal (blob:, which carries its creator's origin), so the bar can still keep
 * that origin's domain whole (docs/security/06-chrome-ui-rendering.md C3).
 */
function innerOrigin(browser: MozTabBrowser, uri: nsIURI): UrlOrigin | null {
  try {
    const inner = uri.QueryInterface(Ci.nsINestedURI).innermostURI;
    const origin = originOf(inner);
    if (origin) return origin;
  } catch {
    // Not a nested URL.
  }
  const principal = browser.browsingContext?.currentWindowGlobal?.documentPrincipal;
  if (!principal?.isContentPrincipal) return null;
  try {
    return originOf(Services.io.newURI(principal.originNoSuffix));
  } catch {
    return null;
  }
}

/**
 * The selected page's connection, from the browser's security state as Firefox's identity
 * block reads it (browser-siteIdentity.js), never from the address bar, so an unsent edit in
 * the hidden address bar changes nothing (docs/security/06-chrome-ui-rendering.md C3).
 */
function securityOf(browser: MozTabBrowser) {
  const W = Ci.nsIWebProgressListener;
  const state = browser.securityUI?.state ?? 0;
  const doc = browser.documentURI;
  const errorPage =
    doc?.scheme === "about" &&
    (doc.filePath === "certerror" ||
      doc.filePath === "httpsonlyerror" ||
      (doc.filePath === "neterror" && new URLSearchParams(doc.query).get("e") === "nssFailure2"));
  return securityFromState({
    scheme: browser.currentURI?.scheme ?? "",
    secure: !!(state & W.STATE_IS_SECURE),
    broken: !!(state & W.STATE_IS_BROKEN),
    certOverride: !!(state & W.STATE_CERT_USER_OVERRIDDEN),
    errorPage,
    // As gIdentityHandler._getIsSecureContext: the security UI's own flag (http on the
    // loopback address is a secure context). The parent's WindowGlobal has no isSecureContext.
    secureContext: !!browser.securityUI?.isSecureContext,
  });
}

/**
 * The URL as the user may see it: no credentials (createExposableURI), IDN decoded; none for
 * an empty tab.
 */
function displaySpec(uri: nsIURI): string | null {
  if (uri.spec === "about:blank") return null;
  try {
    return Services.io.createExposableURI(uri).displaySpec;
  } catch {
    return uri.spec;
  }
}
