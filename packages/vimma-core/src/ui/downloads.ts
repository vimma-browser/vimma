/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The downloads picker and the status bar's `↓` segment (docs/specs/downloads.md): a download's
 * state, its row, the keys that apply to it, and the segment. The host reads each Firefox
 * `Download` into a DownloadRecord and runs an op through Firefox's own download code; nothing
 * here knows Firefox.
 */
import { AGENT_GLYPH } from "../agent/agent.ts";
import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";
import { truncate } from "./statusbar.ts";

/**
 * Firefox's legacy states, as `DownloadsCommon.stateOfDownload` returns them
 * (browser/components/downloads/DownloadsCommon.sys.mjs).
 */
export const DOWNLOAD_STATE = Object.freeze({
  NOT_STARTED: -1,
  DOWNLOADING: 0,
  FINISHED: 1,
  FAILED: 2,
  CANCELED: 3,
  PAUSED: 4,
  BLOCKED_PARENTAL: 6,
  DIRTY: 8,
  BLOCKED_POLICY: 9,
  BLOCKED_CONTENT_ANALYSIS: 10,
});

/** The picker's row cap (decision 3); `shift+l` opens the Library for the rest. */
export const DOWNLOAD_ROW_CAP = 100;

/** How long `↓ done` stays on the status bar (decision 9). */
export const DONE_MS = 10_000;

/** What the host reads from one Firefox `Download`. */
export type DownloadRecord = {
  /** the host's per-session id for the Download object */
  id: number;
  /** the target file's leaf name */
  name: string;
  /** the source URL (never shown, decision 13; `y` copies it) */
  url: string;
  /** the target file's path */
  path: string;
  /** the referring page, when there is one */
  referrer: string | null;
  stopped: boolean;
  succeeded: boolean;
  canceled: boolean;
  /** the file was deleted from Firefox's UI */
  deleted: boolean;
  /** the total size is known */
  hasProgress: boolean;
  hasPartialData: boolean;
  hasBlockedData: boolean;
  currentBytes: number;
  totalBytes: number;
  /** the finished file's size (`target.size`; a history entry has no byte counts) */
  size: number;
  /** bytes a second */
  speed: number;
  targetExists: boolean;
  partFileExists: boolean;
  error: DownloadError | null;
  /** ms since the epoch */
  startTime: number;
  endTime: number | null;
  /** a type Firefox shows itself (a PDF): `shift+o` applies */
  viewsInternally: boolean;
  /** another workspace's name, for a session download */
  workspace: string | null;
  /** a download of the agent workspace (ctl/AgentDownloads.sys.mts) */
  agent: boolean;
};
/**
 * `kind`: what stopped it. `parental`, `reputation` and `contentAnalysis` are Firefox's
 * `becauseBlockedBy…` flags; `failed` is any other error.
 */
export type DownloadError = {
  kind: "failed" | "parental" | "reputation" | "contentAnalysis";
  /** `Malware`, `PotentiallyUnwanted`, `Insecure`, `Uncommon`, `DownloadSpam`, or "" */
  verdict: string;
  /** Firefox's own wording of the verdict */
  reason: string;
};
/** A picker row. `section`: `active` (downloading, paused, blocked with data kept) or `recent`. */
export type DownloadItem = {
  kind: "download";
  downloadId: string;
  /** the file's name */
  display: string;
  /** the state as a word: `42%`, `paused`, `done`, `failed`, … */
  state: string;
  /** size or progress */
  detail: string;
  /** the host it came from, never the URL */
  host: string;
  /** when it finished: `14:07` today, `3 Nov` before */
  ended: string;
  /** another workspace's name, or `◇ agent` */
  workspace: string | null;
  agent: boolean;
  section: "active" | "recent";
  /** never: no download is the picker's current one */
  active: boolean;
};
/**
 * What a picker key does to a download: `run` an op, say a `notice` (Enter on a blocked one),
 * `refuse` with the reason, or `none` (not a downloads key, or nothing to do).
 */
export type DownloadKeyResult =
  | { type: "run"; op: DownloadOp }
  | { type: "notice"; text: string }
  | { type: "refuse"; text: string }
  | { type: "none" };
export type DownloadOp =
  | "open"
  | "openSystem"
  | "openTab"
  | "show"
  | "copyLink"
  | "copyPath"
  | "pauseResume"
  | "cancel"
  | "retry"
  | "referrer"
  | "remove"
  | "delete"
  | "unblock"
  | "library";

const S = DOWNLOAD_STATE;

/** `DownloadsCommon.stateOfDownload`, on a record. */
export function downloadState(r: DownloadRecord) {
  if (!r.stopped) return S.DOWNLOADING;
  if (r.succeeded) return S.FINISHED;
  if (r.error) {
    if (r.error.kind === "parental") return S.BLOCKED_PARENTAL;
    if (r.error.kind === "reputation") return S.DIRTY;
    if (r.error.kind === "contentAnalysis") {
      return r.error.verdict === "Malware" ? S.BLOCKED_CONTENT_ANALYSIS : S.DIRTY;
    }
    return S.FAILED;
  }
  if (r.canceled) return r.hasPartialData ? S.PAUSED : S.CANCELED;
  return S.NOT_STARTED;
}

const isBlocked = (state: number) =>
  state === S.DIRTY ||
  state === S.BLOCKED_CONTENT_ANALYSIS ||
  state === S.BLOCKED_PARENTAL ||
  // Stryker disable next-line ConditionalExpression: downloadState never gives BLOCKED_POLICY
  state === S.BLOCKED_POLICY;

const percent = (r: DownloadRecord) =>
  r.hasProgress && r.totalBytes > 0 ? Math.floor((r.currentBytes / r.totalBytes) * 100) : null;

/**
 * The state as the row's word. Every word fits the picker's 9ch state column (picker.css), because
 * a longer one runs into the name (#1311): with no known size, a download in progress reads
 * `running`, not a byte count, which the size column already shows.
 */
function stateWord(r: DownloadRecord) {
  const state = downloadState(r);
  if (state === S.DOWNLOADING) {
    const p = percent(r);
    return p === null ? "running" : `${p}%`;
  }
  if (state === S.FINISHED) return r.targetExists ? "done" : "missing";
  if (state === S.PAUSED) return "paused";
  if (state === S.FAILED) return "failed";
  if (state === S.CANCELED) return "canceled";
  if (isBlocked(state)) return "blocked";
  return "starting";
}

const UNITS = ["B", "KB", "MB", "GB", "TB"];

/**
 * The unit a size is shown in, chosen after rounding to one decimal, so that a size just under
 * a unit boundary reads `1.0 MB`, never `1024.0 KB`.
 */
function unitOf(bytes: number) {
  let i = 0;
  while (i < UNITS.length - 1 && Number((bytes / 1024 ** i).toFixed(1)) >= 1024) i++;
  return i;
}

/** Bytes in a given unit, one decimal past bytes (Firefox's DownloadUtils counts in 1024s). */
function inUnit(bytes: number, unit: number) {
  return unit === 0 ? String(Math.round(bytes)) : (bytes / 1024 ** unit).toFixed(1);
}

const size = (bytes: number) => `${inUnit(bytes, unitOf(bytes))} ${UNITS[unitOf(bytes)]}`;

function clock(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/**
 * Size or progress: `3.1 / 7.4 MB · 1.2 MB/s · 0:35 left` while it runs, `3.1 MB · 1.2 MB/s`
 * with no known size, `3.1 / 7.4 MB` paused, the size when done.
 */
export function downloadProgress(r: DownloadRecord) {
  const state = downloadState(r);
  if (state === S.FINISHED) return r.size > 0 ? size(r.size) : "";
  if (state !== S.DOWNLOADING && state !== S.PAUSED) return "";
  const running = state === S.DOWNLOADING && r.speed > 0;
  const parts = [];
  if (r.hasProgress && r.totalBytes > 0) {
    const unit = unitOf(r.totalBytes);
    parts.push(`${inUnit(r.currentBytes, unit)} / ${inUnit(r.totalBytes, unit)} ${UNITS[unit]}`);
  } else {
    parts.push(size(r.currentBytes));
  }
  if (running) {
    parts.push(`${size(r.speed)}/s`);
    if (r.hasProgress && r.totalBytes > 0) {
      parts.push(`${clock((r.totalBytes - r.currentBytes) / r.speed)} left`);
    }
  }
  return parts.join(" · ");
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When it finished, in local time: the time today, the day before. */
function endedText(at: number | null, now: number) {
  if (at === null) return "";
  const d = new Date(at);
  const today = new Date(now);
  if (d.toDateString() === today.toDateString()) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/**
 * The host of a URL, or "" for one with none (`data:`, `blob:` of an opaque origin). A row
 * shows the host only, so that a token in the link is never on screen (decision 13).
 */
function hostOf(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * A name for a download with no file path (an old history entry): its URL's last path segment,
 * else its host, never the whole URL, so a token in the link stays off screen (decision 13).
 */
export function nameFromUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "ftp:") {
      return "download";
    }
    const last = u.pathname.split("/").filter(Boolean).pop();
    if (last) {
      try {
        return decodeURIComponent(last);
      } catch {
        return last;
      }
    }
    // Stryker disable next-line StringLiteral: an http, https or ftp URL always has a host
    return u.hostname || "download";
  } catch {
    return "download";
  }
}

/**
 * Whether a download is listed under `active`: downloading, paused, or blocked with its data
 * kept (decision 3).
 */
function isActive(r: DownloadRecord) {
  const state = downloadState(r);
  return (
    state === S.DOWNLOADING ||
    state === S.NOT_STARTED ||
    state === S.PAUSED ||
    (isBlocked(state) && r.hasBlockedData)
  );
}

/**
 * The picker's row for a download.
 * @param now  ms since the epoch, for the end time's day
 */
export function downloadRow(r: DownloadRecord, now: number): DownloadItem {
  return {
    kind: "download",
    downloadId: String(r.id),
    display: r.name,
    state: stateWord(r),
    detail: downloadProgress(r),
    host: hostOf(r.url),
    ended: endedText(r.endTime, now),
    workspace: r.agent ? `${AGENT_GLYPH} agent` : r.workspace,
    agent: r.agent,
    section: isActive(r) ? "active" : "recent",
    active: false,
  };
}

/** The picker's rows: `active` then `recent`, each newest first, at most DOWNLOAD_ROW_CAP. */
export function downloadSections(records: readonly DownloadRecord[], now: number): DownloadItem[] {
  const rows = [...records]
    .sort((a, b) => b.startTime - a.startTime)
    .map((r) => downloadRow(r, now));
  // The cap cuts old finished rows first: a paused or blocked one still waits for the user.
  return [
    ...rows.filter((row) => row.section === "active"),
    ...rows.filter((row) => row.section === "recent"),
  ].slice(0, DOWNLOAD_ROW_CAP);
}

/** What `/` matches a row by: name, host, state word and workspace (Behaviour 6). */
export function downloadSearchText(row: DownloadItem) {
  return [row.display, row.host, row.state, row.workspace ?? ""].filter(Boolean).join(" ");
}

const KEY_OPS: Readonly<Record<string, DownloadOp>> = Object.freeze({
  o: "open",
  "shift+o": "openSystem",
  t: "openTab",
  s: "show",
  y: "copyLink",
  "shift+y": "copyPath",
  p: "pauseResume",
  c: "cancel",
  r: "retry",
  u: "referrer",
  d: "remove",
  "shift+d": "delete",
  "!": "unblock",
  "shift+l": "library",
});

/** The keys the picker hands to the host on a download row, besides Enter. */
export const DOWNLOAD_PICKER_KEYS = Object.freeze([
  "o",
  "shift+o",
  "t",
  "s",
  "y",
  "shift+y",
  "u",
  "shift+l",
  "p",
  "c",
  "r",
  "d",
  "shift+d",
  "!",
]);

/** The ops that ask `y/N` first, with the picker closed (decision 6). */
const ASKS = new Set(["cancel", "delete"]);

/** Whether an op asks `y/N` before it runs. */
export function downloadAsks(op: DownloadOp) {
  return ASKS.has(op);
}

/**
 * The `y/N` question for an op that asks (decision 6). The name is text the page chose; the
 * prompt sets it as text (docs/security/21-downloads-picker.md D1).
 */
export function downloadQuestion(r: DownloadRecord, op: "cancel" | "delete") {
  // Format characters (bidi overrides, zero-width) could reorder the line, and a long name could
  // push `(y/N)` out of view: both are the page's choice.
  const clean = r.name.replace(/\p{Cf}/gu, "");
  const name = [...clean].length > 80 ? [...clean].slice(0, 79).join("") + "…" : clean;
  return op === "cancel"
    ? `cancel "${name}" and remove its partial file? (y/N)`
    : `delete "${name}" from disk? (y/N)`;
}

/**
 * Whether the download is no longer the one the user answered for (decisions 6 and 7,
 * docs/security/21-downloads-picker.md D3 and D5): gone from the list, in another state, its file
 * at another path or gone, or the op no longer applies. Bytes moving on while the question is open
 * do not count.
 * @param asked  the download as it was when the question showed
 * @param now  as it is at the answer, or null when it has gone
 * @param ctx  `browser.safebrowsing.allowOverride` at the answer; only unblock reads it
 */
export function downloadChanged(
  asked: DownloadRecord,
  now: DownloadRecord | null,
  op: DownloadOp,
  // Stryker disable next-line ObjectLiteral: a missing allowOverride reads as false too
  ctx: { allowOverride: boolean } = { allowOverride: false },
) {
  if (!now || now.id !== asked.id) return true;
  if (downloadState(now) !== downloadState(asked)) return true;
  if (now.path !== asked.path || now.targetExists !== asked.targetExists) return true;
  if (now.deleted !== asked.deleted || now.hasBlockedData !== asked.hasBlockedData) return true;
  return refusal(now, op, ctx) !== null;
}

const AGENT_NEVER_OPENED = "agent downloads are never opened by Vimma";

/**
 * Why an op does not apply to a download, or null when it does. The table follows Firefox's
 * `DownloadsViewUI.isCommandEnabled`, narrowed where the spec is stricter: `!` never for a
 * `Malware` verdict (decision 7), and the agent refusals (decision 8).
 * @param ctx  `browser.safebrowsing.allowOverride`
 */
function refusal(
  r: DownloadRecord,
  op: DownloadOp,
  { allowOverride }: { allowOverride: boolean },
): string | null {
  const state = downloadState(r);
  const contentAnalysisMalware = state === S.BLOCKED_CONTENT_ANALYSIS;
  switch (op) {
    case "open":
    case "openSystem":
    case "openTab":
      if (r.agent) return AGENT_NEVER_OPENED;
      if (state !== S.FINISHED) return "not finished yet";
      if (!r.targetExists) return "the file is missing";
      if (op === "openSystem" && !r.viewsInternally) {
        return "only for a file Firefox shows itself; o opens it";
      }
      return null;
    case "show":
      return !r.deleted && (r.targetExists || r.partFileExists) ? null : "the file is missing";
    case "copyLink":
      return r.url ? null : "no link";
    case "copyPath":
      return r.targetExists ? null : "the file is missing";
    case "pauseResume":
      return r.hasPartialData && !r.error ? null : "cannot pause this download";
    case "cancel":
      return r.hasPartialData || !r.stopped ? null : "not in progress";
    case "retry":
      if (r.agent) return "agent downloads are never retried by Vimma";
      // A history entry with no path cannot be told apart from an agent download by its folder
      // (docs/security/21-downloads-picker.md D4), so it is not fetched again from here.
      if (!r.path) return "no file to retry; the Library (shift+l) can";
      return state === S.FAILED || state === S.CANCELED ? null : "only a failed or canceled one";
    case "referrer":
      if (r.agent) return "an agent download's page is never opened by Vimma";
      // The referrer is the page's choice: only a web page opens, never a script, data or file.
      return r.referrer && /^https?:/i.test(r.referrer) ? null : "no page it came from";
    case "remove":
      if (contentAnalysisMalware) return "your organization's scanner keeps this download";
      return r.stopped ? null : "still downloading; c cancels it";
    case "delete":
      if (contentAnalysisMalware) return "your organization's scanner keeps this download";
      return !r.deleted && (r.targetExists || r.partFileExists || r.hasBlockedData)
        ? null
        : "the file is missing";
    case "unblock":
      if (r.agent) return "agent downloads are never allowed by Vimma";
      if (!r.hasBlockedData) return "nothing blocked to allow";
      if (r.error?.verdict === "Malware") return "a file named as malware can only be removed";
      if (!allowOverride) {
        return "allowing blocked downloads is off (browser.safebrowsing.allowOverride)";
      }
      return null;
    case "library":
      return null;
  }
}

/**
 * What `t` knows of a finished file, read from the disk at the key press
 * (docs/specs/download-tab.md): its leaf name, the type the browser's MIME service gives its
 * name (the type a `file:` load gets, never the type the server sent), whether the browser can
 * show that type in a tab (`nsIWebNavigationInfo.isTypeSupported`), and whether its first bytes
 * hold a NUL byte.
 */
export type DownloadFile = { name: string; mime: string; shows: boolean; binary: boolean };

/** How `t` shows a file: as the page it is, under `view-source:`, or not at all and why. */
export type DownloadTabView =
  { kind: "page" } | { kind: "source" } | { kind: "refuse"; text: string };

/** Names of documents that can run scripts, shown as source whatever type the system gives them. */
const SCRIPTED_EXTENSIONS = new Set(["html", "htm", "shtml", "xhtml", "xht", "xml", "xsl", "xslt"]);

/** Text files by name, for a system whose MIME database does not know them. */
const TEXT_EXTENSIONS = new Set([
  ..."md markdown txt text csv tsv log json yaml yml toml ini conf cfg rst org adoc tex".split(" "),
  ..."sh bash zsh fish py rb pl lua js mjs cjs ts css diff patch srt vtt sql".split(" "),
  ..."c h cc cpp hpp rs go java kt swift".split(" "),
]);

/** Text types outside `text/` that are still text to read. */
const TEXT_TYPES = new Set([
  "application/json",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/x-sh",
  "application/x-shellscript",
  "application/toml",
  "application/yaml",
  "application/x-yaml",
  "application/sql",
  "application/x-perl",
  "application/x-ruby",
  "application/x-python",
]);

/** The types `t` shows as they are, when the browser can: images, media, PDF, plain text, JSON. */
const showsAsPage = (mime: string) =>
  /^(image|audio|video)\//.test(mime) ||
  mime === "application/pdf" ||
  mime === "text/plain" ||
  mime === "application/json";

const CANNOT = "the browser cannot show this file in a tab; o opens it";

/**
 * How `t` shows a finished download in a tab (docs/specs/download-tab.md decisions 2-4).
 * A document that can run scripts (HTML, XHTML, XML other than SVG) shows as source, judged by
 * its name and its type alike, so a downloaded page's scripts never run from `file:`. An SVG is
 * drawn, as Firefox's own open shows one in a tab. Images, media, PDF, plain text and JSON the
 * browser shows open as they are; other text shows as source; anything else is refused, and so
 * is text with a NUL byte, which is not text.
 */
export function downloadTabView(f: DownloadFile): DownloadTabView {
  const mime = (f.mime.split(";")[0] ?? "").trim().toLowerCase();
  const dot = f.name.lastIndexOf(".");
  const ext = dot > 0 ? f.name.slice(dot + 1).toLowerCase() : "";
  const svg = mime === "image/svg+xml";
  const scripted =
    SCRIPTED_EXTENSIONS.has(ext) ||
    mime === "text/html" ||
    (!svg && /^[a-z]+\/(?:[\w.-]+\+)?xml$/.test(mime));
  const text =
    scripted || mime.startsWith("text/") || TEXT_TYPES.has(mime) || TEXT_EXTENSIONS.has(ext);
  if (text && f.binary) return { kind: "refuse", text: "not a text file; o opens it" };
  if (scripted) return { kind: "source" };
  if (f.shows && (svg || showsAsPage(mime))) return { kind: "page" };
  if (text) return { kind: "source" };
  return { kind: "refuse", text: CANNOT };
}

/** Enter on a blocked download: Firefox's reason and the keys that apply (decision 7). */
function blockedNotice(r: DownloadRecord, ctx: { allowOverride: boolean }) {
  const keys = (
    [
      ["unblock", "! allow or remove"],
      ["remove", "d remove"],
      ["delete", "shift+d delete"],
    ] satisfies [DownloadOp, string][]
  )
    .filter(([op]) => refusal(r, op, ctx) === null)
    .map(([, words]) => words);
  // Stryker disable next-line OptionalChaining: downloadState calls a download blocked only from its error
  return ["blocked: " + (r.error?.reason || "blocked by Firefox"), ...keys].join(" · ");
}

/**
 * What a picker key does to a download (the table under Behaviour). Enter is the state's
 * default, as Firefox's `currentDefaultCommandName`: open when done, resume when paused, retry
 * when failed or canceled, the reason when blocked, nothing while it runs.
 * @param key  key notation (`o`, `shift+o`, `enter`)
 */
export function downloadKey(
  r: DownloadRecord,
  key: string,
  ctx: { allowOverride: boolean },
): DownloadKeyResult {
  let op: DownloadOp | undefined = KEY_OPS[key];
  if (key === "enter") {
    const state = downloadState(r);
    if (isBlocked(state)) return { type: "notice", text: blockedNotice(r, ctx) };
    if (state === S.FINISHED) op = "open";
    else if (state === S.PAUSED) op = "pauseResume";
    else if (state === S.FAILED || state === S.CANCELED) op = "retry";
    else return { type: "none" };
  }
  if (!op) return { type: "none" };
  const why = refusal(r, op, ctx);
  if (why !== null) {
    // Enter's retry on an agent download is refused as its open is: Vimma never acts for it.
    return { type: "refuse", text: key === "enter" && r.agent ? AGENT_NEVER_OPENED : why };
  }
  return { type: "run", op };
}

/**
 * The window's downloads in progress or paused, as Firefox's `summarizeDownloads` counts them.
 * `left`: seconds until the last running one ends, null when one has no estimate (no known size,
 * or no speed yet). `name`: the file's name when the only download runs, null for an agent
 * download (download-notifications decision 14: it keeps its place in the count only).
 */
export type DownloadSummary = {
  count: number;
  paused: number;
  percent: number | null;
  left: number | null;
  name: string | null;
};

export function downloadSummary(records: readonly DownloadRecord[]): DownloadSummary {
  let count = 0;
  let paused = 0;
  let total = 0;
  let done = 0;
  let left: number | null = null;
  let unknown = false;
  let only: DownloadRecord | null = null;
  for (const r of records) {
    const state = downloadState(r);
    if (state !== S.DOWNLOADING && state !== S.PAUSED) continue;
    count++;
    only = r;
    if (r.hasProgress && r.totalBytes > 0) {
      total += r.totalBytes;
      done += r.currentBytes;
    }
    // A paused download never ends by itself: the time is the running ones'.
    if (state === S.PAUSED) {
      paused++;
      continue;
    }
    if (r.hasProgress && r.totalBytes > 0 && r.speed > 0) {
      left = Math.max(left ?? 0, Math.max(0, r.totalBytes - r.currentBytes) / r.speed);
    } else {
      unknown = true;
    }
  }
  const running = count === 1 && paused === 0 && only && !only.agent;
  return {
    count,
    paused,
    percent: total > 0 ? Math.floor((done / total) * 100) : null,
    left: unknown ? null : left,
    name: running ? only!.name : null,
  };
}

export type DownloadEndState = "done" | "failed" | "blocked";
/**
 * The segment: its text, its accessible text (never only the arrow, m7-a11y) and whether it is a
 * problem (error colour, outlasts the title).
 * `kind`: which of the segments it is, one of the control protocol's DOWNLOAD_SEGMENTS, which
 * the control socket's `state.downloads` reports as drawn (#1006) in place of the text.
 */
export type DownloadSegment = {
  text: string;
  label: string;
  problem: boolean;
  kind: "progress" | "paused" | "done" | "failed" | "blocked";
  /** where the file's name is in `text`, cut before the rest gives way (statusbar Segment.part) */
  part?: { start: number; end: number; min: number };
  /** the shorter texts the segment falls back to before it gives way (statusbar Segment.shorter) */
  shorter?: string[];
};

/** The most columns the file's name takes on the bar, so that it never crowds out the title. */
const NAME_COLUMNS = 32;
/** Cut further than this, the name says too little: the segment leaves it out instead. */
const NAME_MIN = 8;

/** A file name as the bar shows it: one plain line (the page chose it), at most NAME_COLUMNS. */
function barName(name: string) {
  const text = name.replace(UNSAFE, " ").replace(/ {2,}/g, " ").trim();
  // Stryker disable next-line StringLiteral: truncate cuts in the middle for any `how` but "end"
  return truncate(text, NAME_COLUMNS, "middle");
}

/**
 * The segment while downloads run (download-notifications behaviour 10, decision 16): the
 * percentage, the time left when every running download has an estimate, and the name of a
 * single one; each falls away, the name first, before the segment gives way.
 */
function progressSegment(summary: DownloadSummary): DownloadSegment {
  const { count, percent: p, left } = summary;
  const time = left === null || p === null ? null : `${clock(left)} left`;
  const tail = [p === null ? null : `${p}%`, time].filter(Boolean).join(" · ");
  const name = summary.name === null ? "" : barName(summary.name);
  if (count > 1) {
    const counted = p === null ? `↓ ${count}` : `↓ ${count} · ${p}%`;
    const words = [`${count} downloads`, p === null ? null : `${p}%`, time].filter(Boolean);
    const text = time ? `${counted} · ${time}` : counted;
    return {
      text,
      label: words.join(", "),
      problem: false,
      kind: "progress",
      ...(time ? { shorter: [counted] } : {}),
    };
  }
  const plain = p === null ? "↓ 1" : `↓ ${p}%`;
  const label =
    !name && p === null
      ? "1 download"
      : ["downloading", name, p === null ? null : `${p}%`].filter(Boolean).join(" ") +
        (time ? `, ${time}` : "");
  const unnamed = tail ? `↓ ${tail}` : plain;
  const shorter = [unnamed, plain].filter((t, i, all) => all.indexOf(t) === i);
  if (!name) {
    const rest = shorter.slice(1);
    return {
      text: unnamed,
      label,
      problem: false,
      kind: "progress",
      ...(rest.length ? { shorter: rest } : {}),
    };
  }
  const text = tail ? `↓ ${name} ${tail}` : `↓ ${name}`;
  return {
    text,
    label,
    problem: false,
    kind: "progress",
    part: { start: 2, end: 2 + name.length, min: NAME_MIN },
    shorter,
  };
}

/**
 * The status bar's `↓` segment (Behaviour 12, decision 9): downloads in progress, else the last
 * end: `done` for DONE_MS, `failed` or `blocked` until the host clears it (the picker opened).
 */
export function downloadSegment(
  summary: DownloadSummary,
  end: { state: DownloadEndState; at: number } | null,
  now: number,
): DownloadSegment | null {
  const { count, paused } = summary;
  if (count > 0) {
    if (paused === count) {
      return {
        text: "↓ paused",
        label: count === 1 ? "download paused" : `${count} downloads paused`,
        problem: false,
        kind: "paused",
      };
    }
    return progressSegment(summary);
  }
  if (!end) return null;
  if (end.state === "done") {
    return now - end.at < DONE_MS
      ? { text: "↓ done", label: "download finished", problem: false, kind: "done" }
      : null;
  }
  return { text: `↓ ${end.state}`, label: `download ${end.state}`, problem: true, kind: end.state };
}

function endOf(state: number): DownloadEndState | null {
  if (state === S.FINISHED) return "done";
  if (state === S.FAILED) return "failed";
  if (isBlocked(state)) return "blocked";
  return null;
}

const END_RANK = { done: 0, failed: 1, blocked: 2 };
const END_WORDS = { done: "finished", failed: "failed", blocked: "blocked" };

/**
 * The downloads that ended since the last call, each announced once (Behaviour 13), and the
 * worst of those ends for the segment. `seen` maps a download's id to its last state; `seed`
 * reads the list as the window first finds it, which announces nothing. A download first seen
 * already ended is announced only when it started at or after `since` (the seed's time),
 * because history entries and restored downloads reach the list late, after the seed. One with
 * no start time is new: Firefox adds an insecure download already blocked, before it starts
 * (DownloadLegacy.sys.mjs).
 */
export function downloadEnds(
  seen: ReadonlyMap<number, number>,
  records: readonly DownloadRecord[],
  { seed = false, since = -Infinity }: { seed?: boolean; since?: number } = {},
): {
  texts: string[];
  ends: DownloadEnd[];
  end: DownloadEndState | null;
  seen: Map<number, number>;
} {
  const next = new Map<number, number>();
  const texts: string[] = [];
  const ends: DownloadEnd[] = [];
  let worst: DownloadEndState | null = null;
  for (const r of records) {
    const state = downloadState(r);
    next.set(r.id, state);
    if (seed) continue;
    const before = seen.get(r.id);
    const end = endOf(state);
    if (!end || (before !== undefined && endOf(before) !== null)) continue;
    if (before === S.CANCELED) continue;
    if (before === undefined && r.startTime > 0 && r.startTime < since) continue;
    texts.push(`download ${END_WORDS[end]}: ${r.name}`);
    ends.push({ id: r.id, name: r.name, size: r.size, end, agent: r.agent, named: !!r.path });
    if (worst === null || END_RANK[end] > END_RANK[worst]) worst = end;
  }
  return { texts, ends, end: worst, seen: next };
}

/** One download that ended, as the notice reads it (docs/specs/download-notifications.md). */
export type DownloadEnd = {
  id: number;
  /** the file's leaf name, the page's choice */
  name: string;
  /** bytes, 0 when Firefox gave none */
  size: number;
  end: DownloadEndState;
  /** an agent workspace download: its own notice reports it (decision 14) */
  agent: boolean;
  /**
   * whether `name` is the file's own: without a path it comes from the URL, at worst its host,
   * which the desktop notification never shows (docs/security/21-downloads-picker.md D8)
   */
  named?: boolean;
};

/**
 * How the notice names the commands, each as `keymap.howToRun` gives it (the user's first key,
 * else the `:` command), or null when nothing runs it.
 */
export type DownloadNoticeKeys = {
  open: string | null;
  show: string | null;
  picker: string | null;
};

/** Ends this close together share one notice (decision 13). */
export const NOTICE_JOIN_MS = 1000;

const UNSAFE = new RegExp(`${UNSAFE_TO_SHOW}+`, "g");

/**
 * A file name as the notice shows it: one line, without control or bidi characters, at most 60
 * characters, because the page chose it and it must not read as a second line of Vimma's own.
 */
function noticeName(name: string) {
  const text = name.replace(UNSAFE, " ").replace(/ {2,}/g, " ").trim();
  const chars = [...text];
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : text;
}

const withKeys = (text: string, ...keys: (string | null)[]) =>
  [text, ...keys.filter((k): k is string => !!k)].join(" · ");

/**
 * The notice for downloads that ended (Behaviour 1 and 4, decisions 8 and 13): one finished file
 * by name and size with the commands that act on it, a failed or blocked one as an error naming
 * the picker, several joined. Agent downloads are left out (decision 14); null when none is left.
 */
export function downloadEndNotice(
  ends: readonly DownloadEnd[],
  keys: DownloadNoticeKeys,
): { text: string; error: boolean } | null {
  const own = ends.filter((e) => !e.agent);
  if (own.length === 0) return null;
  const failed = own.filter((e) => e.end === "failed").length;
  const blocked = own.filter((e) => e.end === "blocked").length;
  const error = failed + blocked > 0;
  if (own.length === 1) {
    const [e] = own as [DownloadEnd];
    const name = noticeName(e.name);
    if (e.end !== "done")
      return { text: withKeys(`download ${e.end}: ${name}`, keys.picker), error };
    const sized = e.size > 0 ? `${name} (${size(e.size)})` : name;
    return { text: withKeys(`downloaded ${sized}`, keys.open, keys.show), error };
  }
  if (!error) return { text: withKeys(`downloaded ${own.length} files`, keys.picker), error };
  const problems = [failed && `${failed} failed`, blocked && `${blocked} blocked`].filter(Boolean);
  return {
    text: withKeys(`${own.length} downloads ended: ${problems.join(", ")}`, keys.picker),
    error,
  };
}

/**
 * The ends the window's next notice shows, or null when nothing new is to be shown (no end, or
 * only agent downloads). New ends join the notice still on screen when they come within
 * NOTICE_JOIN_MS of its last one, and always while it reports a failed or blocked download, so
 * that a later `downloaded` never hides one (Behaviour 4, decision 13).
 * @param prev  the ends of the last notice, and when it last changed
 * @param shown  whether that notice is still on screen
 */
export function downloadNoticeBatch(
  prev: { ends: DownloadEnd[]; at: number } | null,
  ends: readonly DownloadEnd[],
  now: number,
  shown: boolean,
): { ends: DownloadEnd[]; at: number } | null {
  const own = ends.filter((e) => !e.agent);
  if (own.length === 0) return null;
  const joins =
    prev !== null &&
    shown &&
    (now - prev.at < NOTICE_JOIN_MS || prev.ends.some((e) => e.end !== "done"));
  if (!joins) return { ends: own, at: now };
  // A download that ends again (retried after a failure) counts once, as it ended last.
  const again = new Set(own.map((e) => e.id));
  return { ends: [...prev.ends.filter((e) => !again.has(e.id)), ...own], at: now };
}

/**
 * The download `:downloadopen` and `:downloadshow` act on (Behaviour 2, decision 9): the newest
 * to finish since `since` (when Vimma started), never an agent's (decision 14), or null.
 */
export function downloadLast(
  records: readonly DownloadRecord[],
  since: number,
): DownloadRecord | null {
  let last: DownloadRecord | null = null;
  for (const r of records) {
    if (r.agent || downloadState(r) !== S.FINISHED) continue;
    if (r.endTime === null || r.endTime < since) continue;
    if (!last || r.endTime > (last.endTime as number)) last = r;
  }
  return last;
}

/** `[downloads] notify` (decisions 10 and 11): the desktop notification, and whether it names. */
export type DownloadNotify = "plain" | "names" | "off";
export const DOWNLOAD_NOTIFY_VALUES: readonly DownloadNotify[] = Object.freeze([
  "plain",
  "names",
  "off",
]);

/**
 * The downloads the desktop notification waits for (decision 13): those still running, not an
 * agent's (decision 14), and not a paused one, which never ends by itself.
 */
export function downloadsRunning(records: readonly DownloadRecord[]) {
  return records.filter((r) => !r.agent && downloadState(r) === S.DOWNLOADING).length;
}

const ALERT_WORDS = { done: "finished", failed: "failed", blocked: "blocked" };

function alertText(ends: readonly DownloadEnd[], named: boolean) {
  if (ends.length === 1) {
    const [e] = ends as [DownloadEnd];
    if (named && e.named !== false) return `Download ${ALERT_WORDS[e.end]}: ${noticeName(e.name)}`;
    if (e.end === "done") return "Download finished";
  }
  const failed = ends.filter((e) => e.end === "failed").length;
  const blocked = ends.filter((e) => e.end === "blocked").length;
  const plural = ends.length === 1 ? "download" : "downloads";
  if (failed + blocked === 0) return `${ends.length} ${plural} finished`;
  if (failed === ends.length || blocked === ends.length) {
    return `${ends.length} ${plural} ${failed ? "failed" : "blocked"}`;
  }
  const problems = [failed && `${failed} failed`, blocked && `${blocked} blocked`].filter(Boolean);
  return `${ends.length} downloads ended: ${problems.join(", ")}`;
}

/**
 * The desktop notification's text for downloads that ended, or null (behaviours 5 to 8). It is
 * raised only while no Vimma window is in use (decision 10), once the last running download has
 * ended, and at once for a failed or blocked one (decision 13); `pending` holds the ends that
 * wait for it, which a later notification, replacing the earlier, reports again. It names the
 * file only for `notify = "names"`, a single end, and never in a private window (decisions 11
 * and 15); an agent download is left out (decision 14).
 * @param pending  the ends not yet reported by a notification that cleared them
 * @param ends  the ends just seen
 */
export function downloadAlert(
  pending: readonly DownloadEnd[],
  ends: readonly DownloadEnd[],
  ctx: { notify: DownloadNotify; inUse: boolean; private: boolean; running: number },
): { pending: DownloadEnd[]; text: string | null } {
  if (ctx.notify === "off" || ctx.inUse) return { pending: [], text: null };
  const own = ends.filter((e) => !e.agent);
  const again = new Set(own.map((e) => e.id));
  const all = [...pending.filter((e) => !again.has(e.id)), ...own];
  const problem = own.some((e) => e.end !== "done");
  if (all.length === 0 || (ctx.running > 0 && !problem)) return { pending: all, text: null };
  const text = alertText(all, ctx.notify === "names" && !ctx.private);
  return { pending: ctx.running > 0 ? all : [], text };
}
