/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The always-visible status bar as plain data (spec m2-core-logic): segments with text and theme
 * token names, fitted to a character budget. The host renders them; no HTML here.
 */
import { pdfPageText } from "../page/pdf.ts";
import { splitLabel } from "../panes/splits.ts";
import { formatConfigError } from "../config/config.ts";
import { findStatusText } from "../page/find.ts";
import { displayLabel } from "../workspaces/tablabels.ts";
import { clusterWidth, graphemes, textWidth } from "../text/textwidth.ts";
import { PRIVATE_COLOR_TOKEN, PRIVATE_GLYPH, PRIVATE_NAME } from "../workspaces/privatews.ts";
import { AGENT_GLYPH } from "../agent/agent.ts";
import { agentHereText } from "../agent/agent-marks.ts";
import {
  TEMPORARY_COLOR_TOKEN,
  TEMPORARY_GLYPH,
  temporaryMarker,
} from "../workspaces/tempcontainers.ts";
import { upperLast } from "../page/hints.ts";
import { popupCueHolds } from "./popups.ts";
import { NOTICE_BASE_MS } from "./notice.ts";

export { textWidth };

import type { Mode } from "../keys/modes.ts";
import type { ConfigError } from "../config/config.ts";
import type { FindStatus } from "../page/find.ts";
import type { TabName } from "../workspaces/tablabels.ts";
import type { HintAction } from "../page/hints.ts";
import type { PdfState } from "../page/pdf.ts";
import type { UpdateNotice } from "../updates/updates.ts";
import type { DownloadSegment } from "./downloads.ts";

export type Segment = {
  id: string;
  text: string;
  /** theme token name (`--vimma-…`) */
  fg: string;
  /** theme token name, or null for the bar's background */
  bg: string | null;
  side: "left" | "right";
  /** 0 = most important; higher gives way first */
  priority: number;
  /**
   * Keeps the bar up in `[statusbar] show = "auto"` for as long as the segment is present: a
   * warning, which would read as resolved if it left (docs/specs/statusbar-hide.md decision 8).
   */
  hold: boolean;
  /**
   * Shows the bar for the reveal time when the segment appears or this value changes (decision
   * 8); null for a segment that does neither, and for a holding one. It names the segment's
   * state, not its progress, so that a download or an agent that runs for hours does not keep
   * the bar up by counting.
   */
  brief: string | null;
  /** shortest width it may be shrunk to */
  min: number;
  /** "url": truncateUrl with `origin` */
  cut: "end" | "middle" | "url" | "none";
  /** for `cut: "url"` */
  origin?: UrlOrigin | null;
  /**
   * A part of `text` (UTF-16 offsets) cut in the middle, down to `min` columns, before the rest
   * gives way: a file's name, whose end (its type) tells most.
   */
  part?: { start: number; end: number; min: number };
  /** Shorter texts tried in order once `part` is cut as far as it goes, before it gives way. */
  shorter?: readonly string[];
  /** the accessible text, when the shown text leans on a glyph (m7-a11y: no meaning by glyph alone) */
  label?: string;
  /** never dropped: cut to its `min` while others give way, and past it only as the last resort */
  keep?: boolean;
  /**
   * the agent segment's alone: it shows the dot of a step that just ran (`◇ agent ·`), which the
   * control socket's `state.agent.ran` reports as drawn
   */
  dot?: boolean;
};

/**
 * The host of a URL as the bar shows it, and its registrable domain (eTLD+1; the whole host for
 * an IP address), both in display form, from the host (`Services.eTLD`).
 */
export type UrlOrigin = { host: string; base: string };

/** The pane segment's input (StatusInput's `pane`). */
type PaneStatus = {
  index: number;
  count: number;
  hidden?: boolean;
  split?: number;
  splits?: number;
  /** A pane of the split is zoomed (docs/specs/zoom-next-pane.md behaviour 11). */
  zoomed?: boolean;
};

/**
 * The pane segment: `S2 pane 1/3` while a split shows in a workspace with several, `3 splits
 * hidden` on a lone tab with several (docs/specs/multiple-splits.md decision 14), else as with
 * one split; `zoomed` at the end while a pane is zoomed (docs/specs/zoom-next-pane.md).
 */
function paneText({ index, count, hidden, split, splits = 1, zoomed }: PaneStatus) {
  if (hidden) return splits > 1 ? `${splits} splits hidden` : `split ${count} hidden`;
  const place = `pane ${index}/${count}${zoomed ? " zoomed" : ""}`;
  return splits > 1 && split !== undefined ? `${splitLabel(split)} ${place}` : place;
}

export type StatusInput = {
  mode: Mode;
  /** dispatcher.pending() */
  pending?: readonly string[];
  /** `private`: the private workspace (docs/specs/private-workspace.md), `◆ private` */
  workspace?: { name: string; index: number; color?: string; private?: boolean } | null;
  /**
   * the selected tab's temporary container's number in the window, `◇ tmp1`
   * (docs/specs/temporary-containers.md decision 16); null for every other tab
   */
  temporary?: number | null;
  tab?: {
    index: number;
    count: number;
    title?: string | null;
    url?: string | null;
    label?: string | null;
    /** the name a `[[tab_rules]]` rule gives its address (docs/specs/tab-colors.md) */
    name?: TabName | null;
    origin?: UrlOrigin | null;
  } | null;
  /**
   * `hidden`: the split is kept as a view that is not shown (docs/specs/side-panel-unsplit.md
   * decision 27); `split`, the shown split's number, and `splits`, how many the workspace has
   * (docs/specs/multiple-splits.md decision 14)
   */
  pane?: PaneStatus | null;
  /**
   * the selected tab's view and how many the workspace has, `view 3/4`; null without a split or
   * a key bound to a view action (docs/specs/next-view.md behaviour 10, views.ts viewStatus)
   */
  view?: { index: number; count: number } | null;
  loading?: boolean;
  /** 0..1 */
  progress?: number | null;
  configErrors?: readonly ConfigError[];
  configFile?: string;
  /** persistent errors (containers off: no workspaces) */
  alerts?: readonly string[];
  /** the current `/` or `?` find (spec m1-find) */
  find?: FindStatus | null;
  /**
   * AI agents (docs/specs/vimma-mcp.md decision 24): questions waiting, the shortest grant's
   * minutes left (Infinity for a grant of the whole connection), a request that just ran, the
   * built-in agent's running tasks (docs/specs/builtin-agent.md Behaviour 35), and a standing
   * write allowance in force with the writes it has left (docs/specs/agent-apis.md behaviour 42)
   */
  agent?: {
    waiting: number;
    minutes: number | null;
    ran: boolean;
    builtin?: string | null;
    allowance?: string | null;
    /** tabs handed to the user and not yet visited (docs/specs/agent-one-question.md behaviour 7) */
    handoffs?: string | null;
  } | null;
  /**
   * the agent that acts in the selected tab, or did in the last 3 s (agent-marks.ts actingName,
   * docs/specs/agent-browser-parity.md behaviour 13)
   */
  agentHere?: string | null;
  /**
   * Firefox's toolbar is hidden (docs/specs/toolbar-toggle.md): the bar then carries its
   * security and private-browsing cues; shown, those are left out
   */
  toolbarHidden?: boolean;
  /** the selected page's connection (securityFromState) */
  security?: SecurityLevel;
  /** a private browsing window */
  privateWindow?: boolean;
  /** devices the page uses (sharingCues) */
  sharing?: readonly string[];
  /** a newer Vimma, or an update problem (docs/specs/m6a-updater.md §5, updateNotice) */
  update?: UpdateNotice | null;
  /** the focused text block in ELEMENT mode */
  element?: ElementStatus | null;
  /** the hint session (hints.ts hintStatus) */
  hint?: HintStatus | null;
  /** the selected tab's hover (docs/specs/hover.md) */
  hover?: HoverStatus | null;
  /**
   * the scroll keys move an area `gs` or a click chose in the selected tab, not the page's own
   * (docs/specs/scroll-area.md)
   */
  scrollArea?: boolean;
  /** the PDF viewer's state, when the selected tab shows it (docs/specs/pdf-mode.md decision 13) */
  pdf?: PdfState | null;
  /**
   * the selected page has Firefox's pop-up blocked bar: the cue (popups.ts popupCue,
   * docs/specs/popup-blocked.md)
   */
  popups?: string | null;
  /** the window's downloads (downloads.ts downloadSegment, docs/specs/downloads.md decision 9) */
  downloads?: DownloadSegment | null;
  /**
   * the tab line is drawn and `[statusbar] tab = false`: the line shows the tab's place and
   * name, so the bar leaves them out (docs/specs/tab-line.md decision 16); the URL stays
   */
  tabLineHasTab?: boolean;
  /**
   * a recording of a site's requests runs: its name and the operations seen so far
   * (docs/specs/recorded-apis.md behaviour 3)
   */
  recording?: { name: string; count: number } | null;
  /**
   * the names of stopped recordings that are not kept yet, sorted (docs/specs/recorded-apis.md
   * behaviour 3)
   */
  unkept?: readonly string[];
  /**
   * how the agent request is answered: keymap.howToRun("agent_prompt"), said with a waiting
   * request (docs/specs/unbind-all.md behaviour 11)
   */
  agentKey?: string | null;
};
/**
 * A hint session (docs/specs/follow-link-switch.md decision 8): its action, and the first label
 * still on screen, null until the targets are collected. With text filtering
 * (docs/specs/hint-text-filter.md decision 11) also `text`, the filter typed, how many targets
 * it leaves and how many there are.
 */
export type HintStatus = {
  action: HintAction;
  label: string | null;
  text?: true;
  filter?: string;
  shown?: number;
  all?: number;
};
/**
 * The selected tab's hover (docs/specs/hover.md decision 8): the element's text, cleaned and cut
 * by hints.ts hoverStatusText, whether an agent holds it, and `seq`, which changes on every
 * hover, so that each is spoken.
 */
export type HoverStatus = { text: string; agent: boolean; seq?: number };
/**
 * The focused text block (docs/specs/element-focus.md decision 5): its kind, its length in
 * characters, and `seq`, which changes on every focus and move, so that each is spoken.
 */
export type ElementStatus = { kind: string; length: number; seq: number };

export type SecurityLevel = "secure" | "insecure" | "neutral";

/**
 * The selected page's connection, decided as Firefox's identity block decides it
 * (browser-siteIdentity.js `_refreshIdentityIcons`), from the browser's own state rather than
 * from any element: "secure" for a verified connection (Firefox's quiet lock); "insecure" for a
 * certificate error page, a certificate exception, a broken connection (mixed content, a weak
 * cipher) or a page not served over a secure connection; "neutral" for the rest (about: pages,
 * files, add-on pages, the start page, http on localhost, which Firefox counts as secure).
 * In the state, `secure`, `broken` and `certOverride` are the STATE_IS_SECURE, STATE_IS_BROKEN
 * and STATE_CERT_USER_OVERRIDDEN bits of `browser.securityUI.state`; `errorPage` is a
 * certificate or HTTPS-Only error page; `secureContext`: the page's window is a secure context.
 */
export function securityFromState({
  scheme,
  secure,
  broken,
  certOverride,
  errorPage,
  secureContext,
}: {
  scheme: string;
  secure: boolean;
  broken: boolean;
  certOverride: boolean;
  errorPage: boolean;
  secureContext: boolean;
}): SecurityLevel {
  if (errorPage) return "insecure";
  if (scheme !== "http" && scheme !== "https") return "neutral";
  if (certOverride || broken) return "insecure";
  if (secure) return "secure";
  return secureContext ? "neutral" : "insecure";
}

/** Firefox's per-tab sharing state, as far as sharingCues reads it. */
type SharingState = {
  webRTC?: { camera?: unknown; microphone?: unknown; screen?: unknown } | null;
  geo?: unknown;
  xr?: unknown;
  serial?: unknown;
};

/**
 * What the page is using, from Firefox's per-tab sharing state (`browser._sharingState`, as
 * browser-sitePermissionPanel.js `updateSharingIndicator` reads it), in the address bar's order.
 */
export function sharingCues(state: SharingState | null | undefined): string[] {
  if (!state) return [];
  const out: string[] = [];
  /**
   * Camera and microphone are nsIMediaManagerService states (1 capturing, 2 disabled: paused);
   * screen a string ending in "Paused" when paused (webrtcUI getCombinedStateForBrowser).
   */
  const add = (name: string, value: unknown) => {
    if (!value) return;
    const paused = value === 2 || (typeof value === "string" && value.endsWith("Paused"));
    out.push(paused ? `${name} paused` : name);
  };
  add("camera", state.webRTC?.camera);
  add("mic", state.webRTC?.microphone);
  add("screen", state.webRTC?.screen);
  add("location", state.geo);
  add("XR", state.xr);
  add("serial", state.serial);
  return out;
}

/** `[workspaces.<name>] color` (Firefox container colours) → its readable text token. */
export const WORKSPACE_COLOR_TOKENS = Object.freeze({
  gray: "--vimma-fg-dim",
  yellow: "--vimma-text-yellow",
  orange: "--vimma-text-orange",
  red: "--vimma-text-red",
  pink: "--vimma-text-bright-magenta",
  purple: "--vimma-text-magenta",
  violet: "--vimma-text-bright-blue",
  blue: "--vimma-text-blue",
  cyan: "--vimma-text-cyan",
  green: "--vimma-text-green",
});

/** An update notice's tone → its text token (docs/specs/m6a-updater.md §5). */
const UPDATE_TONES = Object.freeze({
  info: "--vimma-fg-dim",
  urgent: "--vimma-text-error",
  warn: "--vimma-text-yellow",
});

const ELLIPSIS = "…";

/**
 * Total width with one separator column between neighbours.
 */
export function statusWidth(segments: readonly Segment[]) {
  if (!segments.length) return 0;
  return segments.reduce((n, s) => n + textWidth(s.text), 0) + segments.length - 1;
}

/** The clusters of `parts` (each with its width) that fit `max` columns. */
function take(parts: [string, number][], max: number) {
  const out: string[] = [];
  let used = 0;
  for (const [cluster, w] of parts) {
    if (used + w > max) break;
    out.push(cluster);
    used += w;
  }
  return { out, used };
}

/**
 * Cuts `text` to at most `width` columns with one ellipsis, never inside a grapheme cluster;
 * `middle` keeps head and tail. At one column it keeps the first character if that fits.
 */
export function truncate(text: string, width: number, how: "end" | "middle") {
  if (textWidth(text) <= width) return text;
  if (width <= 0) return "";
  const parts: [string, number][] = graphemes(text).map(({ segment }) => [
    segment,
    clusterWidth(segment),
  ]);
  if (width === 1) {
    const first = parts[0]!;
    return first[1] === 1 ? first[0] : ELLIPSIS;
  }
  const budget = width - 1;
  if (how === "end") return take(parts, budget).out.join("") + ELLIPSIS;
  const head = take(parts, Math.ceil(budget / 2));
  // Stryker disable next-line MethodExpression: reversing `parts` itself would do too, it is not read again
  const backwards = parts.slice();
  const tail = take(backwards.reverse(), budget - head.used);
  return head.out.join("") + ELLIPSIS + tail.out.reverse().join("");
}

/**
 * Where the host is in `text` (a URL as the bar shows it), with an IPv6 host's brackets.
 */
function findHost(text: string, host: string): { start: number; end: number } | null {
  const scheme = text.indexOf("://");
  const from = scheme >= 0 ? scheme + 3 : 0;
  let start = text.indexOf(host, from);
  if (start < 0) start = text.lastIndexOf(host);
  if (start < 0) return null;
  let end = start + host.length;
  if (text[start - 1] === "[" && text[end] === "]") {
    start -= 1;
    end += 1;
  }
  return { start, end };
}

/**
 * The URL cut to `width` columns without ever cutting its registrable domain, since with the
 * toolbar hidden it is the only origin indicator (docs/security/06-chrome-ui-rendering.md C3): the
 * path and query go first, then the scheme with the leftmost labels of the host, whole labels at a
 * time, as Firefox's address bar keeps the base domain in view. Only when even `…<base domain>…`
 * does not fit is the domain's end cut. Without an origin (about:, file:, a URL with no host) the
 * end is cut, never the middle.
 */
export function truncateUrl(
  text: string,
  width: number,
  origin: UrlOrigin | null | undefined,
): string | null {
  if (textWidth(text) <= width) return text;
  const at = origin ? findHost(text, origin.host) : null;
  if (!origin || !at) return width > 0 ? truncate(text, width, "end") : null;
  const pre = text.slice(0, at.start);
  const host = text.slice(at.start, at.end);
  const rest = text.slice(at.end);
  const head = pre + host;
  const room = width - textWidth(head);
  if (room >= 2) return head + truncate(rest, room, "end");
  if (room === 1) return head + ELLIPSIS;
  const tail = rest ? ELLIPSIS : "";
  // Stryker disable next-line StringLiteral: hostTails yields at least once, so this is always replaced
  let last = "";
  for (const candidate of hostTails(host, origin.base, pre !== "")) {
    if (textWidth(candidate + tail) <= width) return candidate + tail;
    last = candidate;
  }
  // Narrower than the registrable domain itself: its end is cut as the last resort, rather
  // than the address going missing (docs/security/06-chrome-ui-rendering.md C3).
  if (width <= 0) return null;
  const cut = truncate(last + tail, width, "end");
  if (cut.replaceAll(ELLIPSIS, "") !== "" || !last.startsWith(ELLIPSIS)) return cut;
  // Too narrow for the front mark and a letter: a letter of the domain says more than the mark.
  // With no front mark nothing can give way: the first character alone is too wide.
  return truncate(last.slice(ELLIPSIS.length) + tail, width, "end");
}

/**
 * The host with ever more of its leftmost labels cut, down to its registrable domain. `host` is
 * as in the text (an IPv6 host with its brackets); `cutBefore`: something before the host (the
 * scheme) was cut.
 */
function* hostTails(host: string, base: string, cutBefore: boolean) {
  // The host is its registrable domain (an IPv6 host with its brackets, an IP address), or
  // does not end with it: there are no labels to cut, so it is marked only after a cut before it.
  if (!host.endsWith(`.${base}`)) {
    yield (cutBefore ? ELLIPSIS : "") + host;
    return;
  }
  const labels = host.split(".");
  const keep = base.split(".").length;
  for (let k = 0; k <= labels.length - keep; k++) {
    // Stryker disable next-line StringLiteral: a first candidate without a cut before it is never shown; see urlMinWidth
    const lead = k > 0 || cutBefore ? ELLIPSIS : "";
    yield lead + labels.slice(k).join(".");
  }
}

/** The narrowest truncateUrl result for `text`, in columns. */
function urlMinWidth(text: string, origin: UrlOrigin) {
  const at = findHost(text, origin.host);
  if (!at) return Math.min(12, textWidth(text));
  const host = text.slice(at.start, at.end);
  const rest = text.slice(at.end) ? 1 : 0;
  const tails = [...hostTails(host, origin.base, at.start > 0)];
  return Math.min(textWidth(text), textWidth(tails.at(-1)!) + rest);
}

/**
 * The URL as the bar shows it: no `http(s)://`, no lone trailing `/`. `keepHttp` keeps
 * `http://`, which is part of the warning while the toolbar is hidden (toolbar-toggle 12).
 */
export function displayUrl(url: string, { keepHttp = false }: { keepHttp?: boolean } = {}) {
  const m = (keepHttp ? /^https:\/\/(.*)$/i : /^https?:\/\/(.*)$/i).exec(url);
  if (!m) return url;
  const rest = m[1]!;
  const slash = rest.indexOf("/");
  return slash === rest.length - 1 ? rest.slice(0, -1) : rest;
}

const chars = (n: number) => `${n} ${n === 1 ? "char" : "chars"}`;

/**
 * "2 errors", "2 warnings", or for a mix both ("1 error, 2 warnings"): a warning's file still
 * applied, so a count of errors alone would claim more went wrong than did.
 */
function problemCount(list: readonly ConfigError[]) {
  const w = list.filter((e) => e.warning).length;
  const n = list.length - w;
  const errs = `${n} ${n === 1 ? "error" : "errors"}`;
  const warns = `${w} ${w === 1 ? "warning" : "warnings"}`;
  return w === 0 ? errs : n === 0 ? warns : `${errs}, ${warns}`;
}

/** Each segment states hold and brief itself, so that a new one cannot leave them out. */
function seg(
  s: Partial<Segment> & Pick<Segment, "id" | "text" | "fg" | "priority" | "hold" | "brief">,
): Segment {
  return Object.freeze({ bg: null, side: "left", min: 0, cut: "none", ...s });
}

/** Neither holds the bar nor shows it briefly: the bar's description of where the user is. */
const QUIET = { hold: false, brief: null } as const;
/** Holds the bar (docs/specs/statusbar-hide.md behaviour 7). */
const HOLD = { hold: true, brief: null } as const;
/** Shows the bar for the reveal time when `state` appears or changes (behaviour 6). */
const brief = (state: string) => ({ hold: false, brief: state });

/** The recording mark's glyph: a record button's dot, with the word `rec` beside it (m7-a11y). */
const RECORDING_GLYPH = "●";
/** A stopped recording not kept yet: the record button's dot, hollow, as nothing runs. */
const UNKEPT_GLYPH = "○";

/**
 * Every segment the input calls for, untruncated, in on-screen order (left side, then right).
 */
export function statusSegments(input: StatusInput): Segment[] {
  const {
    mode,
    pending = [],
    workspace = null,
    temporary = null,
    tab = null,
    pane = null,
    view = null,
    loading = false,
    progress = null,
    configErrors = [],
    configFile = "config.toml",
    alerts = [],
    find = null,
    agent = null,
    agentHere = null,
    toolbarHidden = false,
    // Stryker disable next-line StringLiteral: only "insecure" is ever compared with
    security = "neutral",
    privateWindow = false,
    sharing = [],
    update = null,
    element = null,
    hint = null,
    hover = null,
    scrollArea = false,
    popups = null,
    pdf = null,
    downloads = null,
    tabLineHasTab = false,
    recording = null,
    unkept = [],
  } = input;
  const left: Segment[] = [];
  const right: Segment[] = [];
  left.push(
    seg({
      id: "mode",
      ...QUIET,
      text: mode.toUpperCase(),
      fg: `--vimma-mode-${mode}-fg`,
      bg: `--vimma-mode-${mode}`,
      priority: 0,
      min: 1,
      cut: "end",
    }),
  );
  if (element && mode === "element") {
    left.push(
      seg({
        id: "element",
        ...QUIET,
        text: `${element.kind} · ${chars(element.length)}`,
        fg: "--vimma-fg-bright",
        priority: 1,
        min: 4,
        cut: "end",
      }),
    );
  }
  const hintText = mode === "hint" ? hintSegmentText(hint) : null;
  if (hintText) {
    // Cut at its end: the background half, gF's behaviour before the switch, goes last.
    left.push(
      seg({
        id: "hint",
        ...QUIET,
        text: hintText,
        fg: "--vimma-fg-bright",
        priority: 1,
        min: 4,
        cut: "end",
      }),
    );
  }
  if (hover) {
    // Gives way before the title and the URL (decision 8): it repeats what the page shows.
    left.push(
      seg({
        id: "hover",
        ...QUIET,
        text: `${hover.agent ? "agent hover" : "hover"} · ${hover.text}`,
        fg: "--vimma-fg-bright",
        priority: 8.5,
        min: 8,
        cut: "end",
      }),
    );
  }
  if (scrollArea) {
    // Says why j moves a panel; gives way before the title and the URL, like the hover.
    left.push(
      seg({
        id: "scroll-area",
        ...QUIET,
        text: "scroll area",
        fg: "--vimma-accent",
        priority: 8.5,
        min: 11,
        cut: "end",
      }),
    );
  }
  if (pending.length) {
    const prefix = pending[0] === "prefix";
    left.push(
      seg({
        id: "pending",
        ...QUIET,
        text: pending.join(" "),
        fg: prefix ? "--vimma-mode-prefix-fg" : "--vimma-fg-bright",
        bg: prefix ? "--vimma-mode-prefix" : null,
        priority: 1,
      }),
    );
  }
  if (workspace?.private) {
    // The glyph and the word carry it without colour (private-workspace decision 6).
    left.push(
      seg({
        id: "workspace",
        ...QUIET,
        text: `${PRIVATE_GLYPH} ${PRIVATE_NAME}`,
        fg: PRIVATE_COLOR_TOKEN,
        priority: 3,
        min: 6,
        cut: "end",
      }),
    );
  } else if (workspace) {
    const tokens = WORKSPACE_COLOR_TOKENS as Record<string, string>;
    left.push(
      seg({
        id: "workspace",
        ...QUIET,
        text: `● ${workspace.index}:${workspace.name}`,
        fg: (workspace.color && tokens[workspace.color]) || "--vimma-text-accent",
        priority: 3,
        min: 6,
        cut: "end",
      }),
    );
  }
  if (temporary !== null) {
    // After the workspace's (temporary-containers decision 16); it gives way after the tab and
    // title, before the workspace, which says where the tab is.
    const marker = temporaryMarker(temporary);
    left.push(
      seg({
        id: "temporary",
        ...QUIET,
        text: `${TEMPORARY_GLYPH} ${marker}`,
        label: `temporary container ${marker}`,
        fg: TEMPORARY_COLOR_TOKEN,
        priority: 3.2,
      }),
    );
  }
  if (view) {
    // Before the tab's place (next-view behaviour 10), and kept with the tab line drawn, which
    // numbers tabs, not views; it gives way before the title, which says more about the page.
    left.push(
      seg({
        id: "view",
        ...QUIET,
        text: `view ${view.index}/${view.count}`,
        fg: "--vimma-statusbar-fg",
        priority: 6,
      }),
    );
  }
  let urlShownAsTitle = false;
  if (tab && !tabLineHasTab) {
    left.push(
      seg({
        id: "tab",
        ...QUIET,
        text: `tab ${tab.index}/${tab.count}`,
        fg: "--vimma-statusbar-fg",
        priority: 4,
      }),
    );
  }
  if (pdf) {
    // Beside the tab's place, in the same words (pdf-mode decision 13); drawn as text.
    left.push(
      seg({
        id: "page",
        text: pdfPageText(pdf),
        fg: "--vimma-statusbar-fg",
        priority: 4,
        ...QUIET,
      }),
    );
  }
  if (pane && pane.count > 1) {
    left.push(
      seg({
        id: "pane",
        ...QUIET,
        text: paneText(pane),
        fg: pane.hidden ? "--vimma-fg-dim" : "--vimma-statusbar-fg",
        priority: 7,
      }),
    );
  }
  if (tab && !tabLineHasTab) {
    const title = displayLabel(tab);
    // Toolbar hidden: the URL is the origin indicator, so a title cannot stand in for it. With
    // the toolbar shown, a title that holds the whole URL (a rule's prefix around it) stands in;
    // a rule's label that hides it does not (docs/specs/tab-colors.md, decision 23).
    urlShownAsTitle = !toolbarHidden && !!tab.url && title.includes(tab.url);
    left.push(
      seg({
        id: "title",
        // A page sets its title as often as it likes: it must not flash or keep the bar (decision 6).
        ...QUIET,
        text: title,
        fg: "--vimma-fg-bright",
        priority: 5,
        min: 8,
        cut: "end",
      }),
    );
  }
  if (loading) {
    const text = typeof progress === "number" ? `${Math.round(progress * 100)}%` : "loading";
    // The load itself shows the bar (statusbarShows), so its segment need not.
    right.push(
      seg({ id: "loading", text, fg: "--vimma-fg-dim", side: "right", priority: 6, ...QUIET }),
    );
  }
  if (configErrors.length) {
    // An error first when there is one: it is what kept something from applying.
    const e = (configErrors.find((x) => !x.warning) ?? configErrors[0])!;
    const first = formatConfigError(e, e.file ?? configFile);
    right.push(
      seg({
        id: "error",
        ...HOLD,
        text: configErrors.length > 1 ? `${problemCount(configErrors)}: ${first}` : first,
        fg: "--vimma-text-error",
        side: "right",
        priority: 2,
        min: 16,
        cut: "end",
      }),
    );
  }
  if (alerts.length) {
    right.push(
      seg({
        id: "alert",
        ...HOLD,
        text: alerts.join(" · "),
        fg: "--vimma-text-error",
        side: "right",
        priority: 2,
        min: 16,
        cut: "end",
      }),
    );
  }
  if (recording) {
    const { name, count } = recording;
    right.push(
      seg({
        id: "recording",
        ...HOLD,
        // `seen`, so that the count is not read as a step, a tab or a time.
        text: `${RECORDING_GLYPH} rec ${name} ${count} seen`,
        label: `recording ${name}, ${count} ${count === 1 ? "operation" : "operations"} seen`,
        fg: "--vimma-text-red",
        side: "right",
        // Visible for as long as any request is observed (recorded-apis behaviour 3), so that an
        // observer of request bodies never runs unnoticed: kept, and outranking the kept URL
        // (KEEP_YIELDS_BELOW), just after the error and security cues, which outrank it. Cut at
        // its end, never below `● rec…`, which says a recording runs even without the name;
        // narrower than that beside the cues, it is dropped whole (keptFloor).
        priority: 2.1,
        min: textWidth(`${RECORDING_GLYPH} rec${ELLIPSIS}`),
        cut: "end",
        keep: true,
      }),
    );
  }
  // A stopped recording waits in memory until it is kept, and Vimma's quit loses it: the mark
  // says so quietly, without the colour of a running one. The name recording again has the
  // running mark.
  const waiting = unkept.filter((n) => n !== recording?.name);
  if (waiting.length) {
    const [first] = waiting;
    const more = waiting.length > 1 ? ` +${waiting.length - 1}` : "";
    right.push(
      seg({
        id: "unkept",
        ...brief(waiting.join(" ")),
        text: `${UNKEPT_GLYPH} ${first} not kept${more}`,
        label:
          waiting.length > 1
            ? `recordings ${waiting.slice(0, -1).join(", ")} and ${waiting.at(-1)} not kept: ` +
              ":api lists them"
            : `recording ${first} not kept: :api lists it`,
        fg: "--vimma-fg-dim",
        side: "right",
        // Outlasts the title (5), as the pop-up cue does: what it warns of cannot be undone.
        priority: 4.6,
      }),
    );
  }
  if (find) {
    right.push(
      seg({
        id: "find",
        ...brief(findStatusText(find)),
        text: findStatusText(find),
        fg: find.notFound ? "--vimma-text-error" : "--vimma-fg-bright",
        side: "right",
        priority: 3,
        min: 8,
        cut: "end",
      }),
    );
  }
  if (agentHere) {
    // docs/specs/agent-browser-parity.md behaviour 13, P25: static, in the agent segment's colour,
    // and in words, so it reads the same without colour and under reduced motion. The name is
    // the agent's own, so it is what is cut.
    right.push(
      seg({
        id: "agent-here",
        ...brief(agentHere),
        text: agentHereText(agentHere),
        fg: "--vimma-text-cyan",
        side: "right",
        // After the agent segment, whose question waiting matters more; before the title.
        priority: 3.6,
        min: 12,
        cut: "end",
      }),
    );
  }
  if (agent) {
    // The glyph and the word carry it without colour (decision 24), as `◆ private` does.
    const word = `${AGENT_GLYPH} agent`;
    // The built-in agent's running tasks say their own progress (builtin-agent Behaviour 35).
    // agent-apis behaviour 42: writes that run without a question are said while they may, before
    // a task's progress, so that the user who stopped reading questions still sees them.
    // agent-one-question behaviour 7: a tab handed to the user waits for them, after a question.
    const handoffs = !agent.waiting && agent.handoffs ? agent.handoffs : null;
    const allowance = !agent.waiting && !handoffs && agent.allowance ? agent.allowance : null;
    const warn = handoffs ?? allowance;
    const ran = agent.ran && !agent.waiting && !agent.builtin && !warn;
    const text = agent.waiting
      ? `${word} ${agent.waiting}?`
      : warn
        ? warn
        : agent.builtin
          ? agent.builtin
          : ran
            ? `${word} ·`
            : agent.minutes !== null
              ? `${word} ${agent.minutes === Infinity ? "granted" : `${agent.minutes}m`}`
              : word;
    right.push(
      seg({
        id: "agent",
        ...(agent.waiting ? HOLD : brief(agentState(agent))),
        text,
        // The warning colour of a write's question, whose `▲` it repeats (mcp-checkpoints C3).
        fg: ran ? "--vimma-mode-normal-fg" : warn ? "--vimma-text-yellow" : "--vimma-text-cyan",
        ...(allowance ? { label: `agent writes allowed: ${allowance.replace(/^▲ /, "")}` } : {}),
        bg: ran ? "--vimma-mode-normal" : null,
        dot: ran,
        side: "right",
        // Just below the workspace's: it gives way before it, after the tab and title.
        priority: 3.5,
      }),
    );
  }
  if (update) {
    right.push(
      seg({
        id: "update",
        // A security update and the updater's warnings (a failed check, no news for days, which can
        // be a frozen update server) last: they hold. Only news brings the bar briefly.
        ...(update.tone === "info" ? brief(update.text) : HOLD),
        text: update.text,
        fg: UPDATE_TONES[update.tone],
        side: "right",
        // A security update outlasts the title (5); the rest give way before it.
        priority: update.tone === "urgent" ? 3 : 6.5,
        min: 8,
        cut: "end",
      }),
    );
  }
  if (popups) {
    right.push(
      seg({
        id: "popups",
        ...(popupCueHolds(popups) ? HOLD : brief(popups)),
        text: popups,
        fg: "--vimma-text-yellow",
        side: "right",
        // Outlasts the title (5): the cue is where its key is learned; the tab position (4) stays.
        priority: 4.5,
        min: 14,
        cut: "end",
      }),
    );
  }
  if (downloads) {
    right.push(
      seg({
        id: "downloads",
        ...(downloads.problem ? HOLD : brief(downloads.kind)),
        text: downloads.text,
        label: downloads.label,
        ...(downloads.part ? { part: downloads.part } : {}),
        ...(downloads.shorter?.length ? { shorter: downloads.shorter } : {}),
        // A failed or blocked download waits to be seen and outlasts the title (5); progress
        // and `done` give way before it (docs/specs/downloads.md decision 9).
        fg: downloads.problem ? "--vimma-text-error" : "--vimma-fg-dim",
        side: "right",
        priority: downloads.problem ? 3 : 6.5,
      }),
    );
  }
  if (toolbarHidden && security === "insecure") {
    // Text, not only colour (m7-a11y); as important as a config error (toolbar-toggle 12).
    right.push(
      seg({
        id: "security",
        ...HOLD,
        text: "not secure",
        fg: "--vimma-text-error",
        side: "right",
        priority: 2,
      }),
    );
  }
  if (toolbarHidden && sharing.length) {
    // The address bar's and the tab's "in use" icons, both hidden here
    // (docs/security/06-chrome-ui-rendering.md C3).
    right.push(
      seg({
        id: "sharing",
        ...HOLD,
        text: `using ${sharing.join(", ")}`,
        fg: "--vimma-text-error",
        side: "right",
        priority: 2,
      }),
    );
  }
  if (toolbarHidden && privateWindow && !workspace?.private) {
    // The toolbar's private-browsing indicator; the private workspace's segment says it already.
    right.push(
      seg({
        id: "private",
        ...QUIET,
        text: PRIVATE_NAME,
        fg: PRIVATE_COLOR_TOKEN,
        side: "right",
        // A security cue: outranks the URL, as `not secure` and the devices in use do.
        priority: 2,
      }),
    );
  }
  if (tab?.url && !urlShownAsTitle && toolbarHidden) {
    // The origin indicator while the toolbar is hidden: never cut inside the registrable domain.
    const text = displayUrl(tab.url, { keepHttp: true });
    right.push(
      seg({
        id: "url",
        ...QUIET,
        text,
        fg: "--vimma-fg-dim",
        side: "right",
        priority: 4.9,
        min: tab.origin ? urlMinWidth(text, tab.origin) : Math.min(12, textWidth(text)),
        cut: "url",
        origin: tab.origin ?? null,
        // Never dropped: what else gives way first, then the address is cut further.
        keep: true,
      }),
    );
  } else if (tab?.url && !urlShownAsTitle) {
    right.push(
      seg({
        id: "url",
        ...QUIET,
        // Stryker disable next-line ObjectLiteral: the branch above takes the hidden toolbar, so keepHttp is false here, its default
        text: displayUrl(tab.url, { keepHttp: toolbarHidden }),
        fg: "--vimma-fg-dim",
        side: "right",
        // Toolbar hidden: the bar is the only place the address shows, so it outlasts the
        // title (5; on a tie the later segment gives way first, so just below it).
        priority: toolbarHidden ? 4.9 : 8,
        min: 12,
        cut: "middle",
      }),
    );
  }
  return [...left, ...right];
}

/**
 * The agent segment's state for its reveal (docs/specs/statusbar-hide.md decision 8): what it
 * warns of or does, never its count. A connected agent, the dot of a step that ran, a grant's
 * minutes and a task's progress change for as long as it works, which would keep the bar up.
 */
function agentState(agent: NonNullable<StatusInput["agent"]>) {
  if (agent.handoffs) return "handoffs";
  // Each write the allowance runs is shown as it happens (docs/security/12-agents-mcp.md), and
  // its count changes only then.
  if (agent.allowance) return `allowance ${agent.allowance}`;
  if (agent.builtin) return "task";
  return agent.minutes !== null ? "granted" : "connected";
}

/**
 * The hint segment's text: `gF`'s two outcomes with a label the user can type now, `sd
 * background · sD go there` (only the first half when the label's last character has no upper
 * case); the switching action's one; none for `f` and `F`, whose outcome case does not change.
 */
function hintSegmentText(hint: HintStatus | null): string | null {
  const outcome = hintOutcomeText(hint);
  if (!hint?.text || !hint.filter) return outcome;
  // The filter as text, its quotes showing a trailing space; the count before gF's outcome, so
  // that a narrow bar cuts the outcome first (hint-text-filter decision 11).
  const counted = `"${filterTail(hint.filter)}" · ${hint.shown ?? 0} of ${hint.all ?? 0}`;
  return outcome ? `${counted} · ${outcome}` : counted;
}

function hintOutcomeText(hint: HintStatus | null): string | null {
  if (!hint?.label) return null;
  if (hint.action === "hint.follow_new_tab_fg") return `${hint.label} go there`;
  if (hint.action !== "hint.follow_new_tab") return null;
  const up = upperLast(hint.label);
  return up ? `${hint.label} background · ${up} go there` : `${hint.label} background`;
}

/** The most columns the hint segment gives the filter (hint-text-filter decision 11). */
const FILTER_COLUMNS = 24;

/**
 * The end of a filter, where the user is typing: the last FILTER_COLUMNS columns, or `…` and
 * as much of the end as fits beside it. A segment cuts only at its end or middle, so the cut at
 * the start is made here.
 */
function filterTail(filter: string) {
  if (textWidth(filter) <= FILTER_COLUMNS) return filter;
  const clusters = [...graphemes(filter)].map((g) => g.segment);
  let out = "";
  let used = 0;
  for (let i = clusters.length - 1; i >= 0; i--) {
    const seg = clusters[i]!;
    const w = clusterWidth(seg);
    if (used + w > FILTER_COLUMNS - 1) break;
    out = seg + out;
    used += w;
  }
  return `…${out}`;
}

/** What a screen reader hears once when a new-tab hint session starts (decision 9). */
const HINT_OUTCOMES: Record<string, string> = {
  "hint.follow_new_tab": "new tab: lower case opens in the background, upper case goes there",
  "hint.follow_new_tab_fg": "new tab: goes there",
};
/**
 * The same with text filtering, where gF always opens in the background
 * (hint-text-filter decision 9).
 */
const HINT_TEXT_OUTCOMES: Record<string, string> = {
  "hint.follow_new_tab": "new tab: opens in the background",
  "hint.follow_new_tab_fg": "new tab: goes there",
};
/** Said once when a hint session with text filtering starts (hint-text-filter decision 12). */
const HINT_TEXT_HOW = "type text to filter, a number to pick";

/**
 * Fits segments into `width` columns: least important first, each is shrunk as far as needed
 * (down to its `min`), else dropped; `mode` (priority 0) is cut, never dropped, and keeps at least
 * one column. Returns the input itself when it fits, and no segments at width 0 or less.
 */
export function fitStatus(segments: readonly Segment[], width: number): Segment[] {
  if (width <= 0) return [];
  if (statusWidth(segments) <= width) return segments as Segment[];
  const out: (Segment | null)[] = segments.slice();
  const visit = segments
    .map((_s, i) => i)
    .sort((a, b) => segments[b]!.priority - segments[a]!.priority || b - a);
  // Boolean drops the nulls, but tsc reads only a type predicate as narrowing; the cast stays on
  // the bare identifier, where it hides no mutant from Stryker.
  const current = () => out.filter(Boolean as unknown as (s: Segment | null) => s is Segment);
  // Segments with `keep`.
  const kept: number[] = [];
  let yielded = false;
  for (const i of visit) {
    let excess = statusWidth(current()) - width;
    if (excess <= 0) break;
    const s = segments[i]!;
    // A kept segment takes room only from less important ones: before anything that outranks
    // it gives way (the mode, the error, security and in-use cues), it is cut further. Another
    // kept segment (the recording mark) is not one of those: it is cut to its `min` first.
    if (kept.length && s.priority < KEEP_YIELDS_BELOW && !s.keep && !yielded) {
      yielded = true;
      // The mode's full word gives way first, to its one-column short form; then the kept
      // segment, down to nothing; only then the cues themselves.
      let left = excess - shortenModes(out, left0(excess));
      if (left > 0 && yieldKept(out, segments, kept, left)) break;
      left = statusWidth(current()) - width;
      if (left <= 0) break;
      // What is left to free, not what was: the yield gave room the next cut need not find.
      excess = left;
    }
    const w = textWidth(s.text);
    if (s.priority === 0) {
      // never dropped: cut as far as needed, but to one column at least
      const room = Math.max(1, w - excess);
      out[i] =
        room === w
          ? s
          : { ...s, text: truncate(s.text, room, s.cut === "middle" ? "middle" : "end") };
      continue;
    }
    if (s.keep) {
      // Down to its `min` now; whatever comes next gives way before it is cut further.
      const room = Math.max(Math.min(s.min, w), w - excess);
      kept.push(i);
      out[i] = room >= w ? s : { ...s, text: cutUrl(s, room) };
      continue;
    }
    if (s.part || s.shorter) {
      out[i] = shorten(s, w - excess);
    } else if (s.cut === "url" && w - Math.min(s.min, w) >= excess) {
      const text = truncateUrl(s.text, w - excess, s.origin);
      out[i] = text === null ? null : { ...s, text };
    } else if (s.cut !== "none" && w - Math.min(s.min, w) >= excess) {
      // Stryker disable next-line StringLiteral: a URL segment never gets here, its own branch above takes the same room test
      out[i] = { ...s, text: truncate(s.text, w - excess, s.cut === "url" ? "end" : s.cut) };
    } else {
      out[i] = null;
    }
  }
  // A kept segment takes back what the others freed (with its separator, if it had to go), the
  // most important first (`kept` is in giving-way order), then the mode its full word.
  // Stryker disable next-line MethodExpression: reversing `kept` itself would do too, it is not read again
  const giveBack = kept.slice();
  for (const i of giveBack.reverse()) {
    const s = segments[i]!;
    const now = out[i] ? textWidth(out[i]!.text) : -1;
    const room = now + width - statusWidth(current());
    out[i] =
      room < keptFloor(s) ? null : room >= textWidth(s.text) ? s : { ...s, text: cutUrl(s, room) };
  }
  if (yielded) {
    segments.forEach((s, i) => {
      const now = out[i];
      if (s.priority !== 0 || !now) return;
      const room = textWidth(now.text) + width - statusWidth(current());
      out[i] =
        room >= textWidth(s.text) ? s : { ...s, text: truncate(s.text, Math.max(1, room), "end") };
    });
  }
  return current();
}

const left0 = (n: number) => Math.max(0, n);

/**
 * A segment with a `part` or `shorter` texts in `room` columns: its part cut in the middle as far
 * as its `min`, else the first shorter text that fits, else null (it gives way).
 */
function shorten(s: Segment, room: number): Segment | null {
  if (s.part) {
    const { start, end, min } = s.part;
    const part = s.text.slice(start, end);
    const partRoom = room - (textWidth(s.text) - textWidth(part));
    if (partRoom >= Math.min(min, textWidth(part))) {
      // Stryker disable next-line StringLiteral: truncate cuts in the middle for any `how` but "end"
      const text = s.text.slice(0, start) + truncate(part, partRoom, "middle") + s.text.slice(end);
      return { ...s, text };
    }
  }
  const text = s.shorter?.find((t) => textWidth(t) <= room);
  return text === undefined ? null : { ...s, text };
}

/**
 * Cuts the modes (priority 0) toward one column to free `excess` columns; returns how many.
 */
function shortenModes(out: (Segment | null)[], excess: number) {
  let freed = 0;
  out.forEach((s, i) => {
    if (!s || s.priority !== 0 || freed >= excess) return;
    const w = textWidth(s.text);
    const room = Math.max(1, w - (excess - freed));
    if (room < w) {
      out[i] = { ...s, text: truncate(s.text, room, "end") };
      freed += w - textWidth(out[i]!.text);
    }
  });
  return freed;
}

/**
 * Segments whose priority is below this (more important) outrank a kept segment: the mode's
 * one-column short form (0), and the error, security, in-use and private cues (2). The mode's
 * full word does not: it gives way first. docs/security/06-chrome-ui-rendering.md C3 orders them
 * so. The recording mark (2.1) is kept itself: it outranks the kept URL and gives way to the
 * cues (docs/specs/recorded-apis.md behaviour 3).
 */
const KEEP_YIELDS_BELOW = 2.5;

/**
 * The narrowest a kept segment shows as the last resort: the URL down to one column (C3: an
 * address cut at its end still points at its origin); any other at its `min`, because the
 * recording mark cut below `● rec…` would be a glyph that means nothing alone (m7-a11y), so it
 * is dropped whole instead.
 */
function keptFloor(s: Segment) {
  return s.cut === "url" ? 1 : Math.max(1, s.min);
}

/**
 * Cuts the kept segments further, down to nothing as the last resort, to free `excess` columns.
 * Returns whether that was enough.
 */
function yieldKept(
  out: (Segment | null)[],
  segments: readonly Segment[],
  kept: number[],
  excess: number,
): boolean {
  let left = excess;
  for (const i of kept) {
    const now = out[i];
    if (!now || left <= 0) continue;
    const w = textWidth(now.text);
    const room = w - left;
    if (room >= keptFloor(segments[i]!)) {
      out[i] = { ...now, text: cutUrl(segments[i]!, room) };
      // Stryker disable next-line ArithmeticOperator: cut to w - left, it frees at least left, so left ends at or below 0 either way
      left -= w - textWidth(out[i]!.text);
    } else {
      out[i] = null;
      left -= w + 1;
    }
  }
  return left <= 0;
}

function cutUrl(s: Segment, width: number) {
  if (s.cut === "url") return truncateUrl(s.text, width, s.origin) ?? ELLIPSIS;
  // `● rec …` reads as a word left out: the ellipsis goes right after the last word kept.
  const cut = truncate(s.text, width, "end");
  // trimEnd, not a regular expression: `\s+…$` backtracks on a long run of spaces (CodeQL
  // js/polynomial-redos).
  return cut.endsWith(ELLIPSIS) ? `${cut.slice(0, -ELLIPSIS.length).trimEnd()}${ELLIPSIS}` : cut;
}

/**
 * Modes whose own focused UI tells a screen reader where it is (the help dialog, the command
 * line's combobox, a panel's list): the status bar does not say them again.
 */
const SELF_ANNOUNCING: ReadonlySet<Mode> = new Set(["help", "command", "panel", "index"]);

/**
 * What the status bar last said: the mode, the failed search (page and query), how many
 * agent questions were waiting, the focused text block's `seq`, and whether this hint session's
 * outcomes were said.
 */
export type Announced = {
  mode: Mode | null;
  notFound: string | null;
  agentWaiting?: number;
  element?: number | null;
  hintTold?: boolean;
  hover?: number | null;
};
/** What statusAnnouncement reads of the bar's input. */
type AnnouncementInput = {
  mode: Mode;
  find?: FindStatus | null;
  url?: string | null;
  agentWaiting?: number;
  /** how the user answers it (keymap.howToRun of agent_prompt): null leaves the key out */
  agentKey?: string | null;
  element?: ElementStatus | null;
  hint?: HintStatus | null;
  hover?: HoverStatus | null;
};

/**
 * What the status bar's polite live region says for `input` (spec m7-a11y), or null for
 * nothing new. A mode is said once when it changes, except the modes in SELF_ANNOUNCING, which
 * are skipped as if they never happened (so the way back from them is silent too). A search
 * that found nothing is said once, when the line has closed. Titles and URLs are never said: a
 * screen reader reads the bar on demand (role=status).
 * An agent question waiting (docs/specs/vimma-mcp.md decision 24) is said when the count rises.
 * A focused text block (docs/specs/element-focus.md decision 16) is said on each focus and
 * move: its kind and length, as "paragraph, 412 characters". A new-tab hint session
 * (docs/specs/follow-link-switch.md decision 9) says how to choose its outcome, once.
 * A hover (docs/specs/hover.md decision 8) is said once per hover, as "hovering <text>"; its
 * release is not said.
 */
export function statusAnnouncement(
  last: Announced,
  {
    mode,
    find = null,
    url = null,
    agentWaiting = 0,
    agentKey = null,
    element = null,
    hint = null,
    hover = null,
  }: AnnouncementInput,
): { text: string | null; last: Announced } {
  const parts = [];
  let { mode: lastMode, notFound } = last;
  // ELEMENT mode is said with the block it focused, once the frame has said what that is.
  const waiting = mode === "element" && !element;
  if (!SELF_ANNOUNCING.has(mode) && mode !== lastMode && !waiting) {
    parts.push(`${mode} mode`);
    lastMode = mode;
  }
  if (find?.notFound && mode !== "command") {
    const key = `${url ?? ""}\n${find.query}`;
    if (key !== notFound) parts.push(`Pattern not found: ${find.query}`);
    notFound = key;
  } else if (!find?.notFound) {
    notFound = null;
  }
  const focused = mode === "element" && element ? element.seq : null;
  if (element && focused !== null && focused !== (last.element ?? null)) {
    const n = element.length;
    parts.push(`${element.kind}, ${n} ${n === 1 ? "character" : "characters"}`);
  }
  let hintTold = mode === "hint" && (last.hintTold ?? false);
  if (mode === "hint" && hint && !hintTold) {
    if (hint.text) {
      // Joined to the mode when the mode is said now, as one sentence.
      if (parts.at(-1) === "hint mode") parts.splice(-1, 1, `hint mode: ${HINT_TEXT_HOW}`);
      else parts.push(HINT_TEXT_HOW);
      hintTold = true;
    }
    const outcomes = (hint.text ? HINT_TEXT_OUTCOMES : HINT_OUTCOMES)[hint.action];
    if (outcomes) {
      parts.push(outcomes);
      hintTold = true;
    }
  }
  const hovered = hover ? (hover.seq ?? 0) : null;
  if (hover && hovered !== (last.hover ?? null)) parts.push(`hovering ${hover.text}`);
  if (agentWaiting > (last.agentWaiting ?? 0)) {
    parts.push(
      agentWaiting === 1
        ? `Agent request waiting${agentKey ? `: ${agentKey} to answer` : ""}`
        : `${agentWaiting} agent requests waiting`,
    );
  }
  return {
    text: parts.length ? parts.join(". ") : null,
    last: { mode: lastMode, notFound, agentWaiting, element: focused, hintTold, hover: hovered },
  };
}

/**
 * How long the bar shows after an arrival with `[statusbar] show = "auto"`: twice `[ui]
 * notice_ms`, 3 s at the default, the time a short notice stays (docs/specs/statusbar-hide.md
 * decision 7).
 */
export function revealMs(noticeMs: number) {
  const { min, max } = NOTICE_BASE_MS;
  // A value the config would refuse still gives a reveal time, never none.
  const base = Number.isNaN(noticeMs)
    ? NOTICE_BASE_MS.default
    : Math.min(max, Math.max(min, noticeMs));
  return base * 2;
}

/** What the auto rule reads of the window's bar (docs/specs/statusbar-hide.md behaviour 4). */
export type StatusbarRuleInput = {
  /** the selected tab's mode */
  mode: Mode;
  /** dispatcher.pending(): a prefix, a count or a started sequence */
  pending: readonly string[];
  /** the selected tab is loading */
  loading: boolean;
  now: number;
  /** when the reveal time ends (startsReveal, revealMs), or null when none runs */
  revealUntil: number | null;
  /**
   * statusSegments' whole list, not fitStatus' copy: a warning the width left out still holds
   * the bar
   */
  segments: readonly Segment[];
};

/**
 * Whether the status bar shows with `[statusbar] show = "auto"` (docs/specs/statusbar-hide.md
 * behaviour 4). Hidden is the exception, named by its conditions, so that a new mode or a new
 * warning shows the bar until someone decides otherwise (decision 4): normal mode, nothing
 * pending, no load, no reveal time running and no holding segment. Every other state shows it.
 */
export function statusbarShows({
  mode,
  pending,
  loading,
  now,
  revealUntil,
  segments,
}: StatusbarRuleInput) {
  const hidden =
    mode === "normal" &&
    pending.length === 0 &&
    !loading &&
    // Written as "the time is over", so that a time that is not a number keeps the bar up.
    (revealUntil === null || now >= revealUntil) &&
    !segments.some((s) => s.hold);
  return !hidden;
}

/** One moment of a window's bar, compared by startsReveal. */
export type StatusbarMoment = {
  mode: Mode;
  /**
   * the selected tab, pane, view and workspace, as one key the host builds: a change is another
   * selection, also on the same address
   */
  place: string;
  /**
   * the address the bar shows, as statusSegments receives it (the host's barUrl): an
   * about:blank names the site that wrote it and Reader View its article, so a new writer or
   * article is a new address
   */
  url: string | null;
  loading: boolean;
  segments: readonly Segment[];
};

/**
 * Whether going from `before` to `after` starts the reveal time (docs/specs/statusbar-hide.md
 * behaviour 6): the window opens (`before` null), the load ends, the address changes (also a
 * fragment or `history.pushState`), another tab, pane, view or workspace is selected, the mode
 * returns to normal, or a brief segment appears or changes its state. A title alone never does
 * (decision 6): a page sets it as often as it likes. A load's start and a mode other than normal
 * show the bar by themselves (statusbarShows), so they start no time.
 */
export function startsReveal(before: StatusbarMoment | null, after: StatusbarMoment) {
  if (!before) return true;
  if (before.loading && !after.loading) return true;
  if (before.url !== after.url || before.place !== after.place) return true;
  if (before.mode !== "normal" && after.mode === "normal") return true;
  const was = new Set(before.segments.flatMap((s) => (s.brief === null ? [] : [briefKey(s)])));
  return after.segments.some((s) => s.brief !== null && !was.has(briefKey(s)));
}

const briefKey = (s: Segment) => `${s.id}\n${s.brief}`;
