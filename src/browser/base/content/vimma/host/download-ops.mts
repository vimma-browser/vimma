/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The window's downloads (docs/specs/downloads.md): the status bar's `↓` segment (Behaviour 12,
// decision 9) and the `ctrl+b d` picker (decisions 3, 5 and 12), each a view on the window's
// Firefox download list, read into core DownloadRecords. A picker key runs through Firefox's own
// download code only: `DownloadsCommon.openDownload` and `Download.showContainingDirectory` are
// the only calls here that hand a file to the OS (docs/security/06-chrome-ui-rendering.md C2).
// `t` shows a finished file in a tab of its own, never handing it to the OS: only as the page it
// is when it cannot run scripts, else as source (docs/specs/download-tab.md,
// docs/security/21-downloads-picker.md D9).
// Cancel and delete ask `y/N` first, with the picker closed (decision 6,
// docs/security/21-downloads-picker.md D5).

import {
  DONE_MS,
  DOWNLOAD_ROW_CAP,
  downloadAlert,
  downloadAsks,
  downloadChanged,
  downloadEndNotice,
  downloadEnds,
  downloadKey,
  downloadLast,
  downloadNoticeBatch,
  downloadQuestion,
  downloadSections,
  downloadSegment,
  downloadState,
  downloadSummary,
  downloadTabView,
  downloadsRunning,
  nameFromUrl,
} from "../core/downloads.mjs";
import { WindowWorkspaces } from "../workspaces/WindowWorkspaces.sys.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { runCommand } from "./browser-ops.mjs";
import { refusedScheme } from "../core/pageurl.mjs";
import { openUrl } from "./tab-ops.mjs";
import { HostServices } from "./host-services.mjs";
import { isSavedFile } from "../services/SavedFile.sys.mjs";
import { inAgentWorkspace } from "./whats-new-ops.mjs";

import type {
  DownloadEnd,
  DownloadEndState,
  DownloadNoticeKeys,
  DownloadItem,
  DownloadNotify,
  DownloadFile,
  DownloadOp,
  DownloadRecord,
  DownloadSegment,
} from "../core/downloads.mjs";

type LazyName =
  | "AppConstants"
  | "BrowserWindowTracker"
  | "DownloadHistory"
  | "DownloadIntegration"
  | "Downloads"
  | "DownloadsCommon"
  | "Integration"
  | "PrivateBrowsingUtils";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  BrowserWindowTracker: "resource:///modules/BrowserWindowTracker.sys.mjs",
  DownloadHistory: "resource://gre/modules/DownloadHistory.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  DownloadsCommon: "moz-src:///browser/components/downloads/DownloadsCommon.sys.mjs",
  DownloadIntegration: "resource://gre/modules/DownloadIntegration.sys.mjs",
  Integration: "resource://gre/modules/Integration.sys.mjs",
  PrivateBrowsingUtils: "resource://gre/modules/PrivateBrowsingUtils.sys.mjs",
});

/**
 * The combined download integration, as DownloadsViewUI reads it: Firefox's
 * DownloadsViewableInternally registers the types it shows itself there, not on the module.
 */
const integration = () => lazy.Integration.downloads.getCombined(lazy.DownloadIntegration);

/** `[downloads]` from config.toml, for every window; ConfigHost sets it. */
export const DownloadConfig: { notice: boolean; notify: DownloadNotify } = {
  notice: true,
  notify: "plain",
};

/**
 * Whether a Vimma window is in use (docs/specs/download-notifications.md decision 10): one has
 * the focus and is not minimised. Another application in front, or Vimma minimised or on another
 * workspace, leaves no active window. A test replaces it, since under the test harness one of
 * its windows is always active.
 */
export const DownloadAlertWatch = {
  inUse(): boolean {
    const win = Services.focus.activeWindow as BrowserWindow | null;
    return !!win && !win.closed && win.windowState !== STATE_MINIMIZED;
  },
};

/** ChromeWindow.STATE_MINIMIZED (dom/webidl/Window.webidl). */
const STATE_MINIMIZED = 2;

/** Each window's watch, so that a click on the desktop notification finds its picker. */
const watches = new Map<BrowserWindow, DownloadWatch>();

/**
 * The ends the next desktop notification reports again, per download list (decision 13): a
 * notification replaces the earlier one, so it repeats what it replaces.
 */
const alertPending: Record<"normal" | "private", DownloadEnd[]> = { normal: [], private: [] };

// A private session's ends go with it, as Firefox drops its private downloads then: the next
// session's notification must not count them.
Services.obs.addObserver(() => {
  alertPending.private = [];
}, "last-pb-context-exited");

/** One name per list: a later notification of the same name replaces the earlier (Linux, macOS). */
const ALERT_NAME = { normal: "vimma-downloads", private: "vimma-downloads-private" };

/**
 * The desktop notification (decisions 5, 11, 12 and 15): titled Vimma, silent, plain text,
 * flagged private for a private download so that macOS removes it with the session. A click
 * focuses the most recent window of its kind and opens the downloads picker there; never a file.
 */
function showDownloadAlert(text: string, priv: boolean) {
  const kind = priv ? "private" : "normal";
  const make = (clickable: boolean) => {
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(
      ALERT_NAME[kind],
      "",
      "Vimma",
      text,
      clickable,
      "",
      "",
      "",
      "",
      null,
      priv,
      false,
      true,
    );
    return alert;
  };
  // nsIObserver is a function interface: the alerts service calls it with its topic.
  const listener = (_subject: unknown, topic: string) => {
    if (topic === "alertclickcallback") openPickerFromAlert(priv);
  };
  const service = Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService);
  try {
    service.showAlert(make(true), listener);
  } catch {
    // On Linux, libnotify refuses a clickable alert when the notification server lacks the
    // `actions` capability (toolkit/system/gnome/nsAlertsIconListener.cpp, InitAlertAsync), and
    // Firefox does not fall back: show it again without the click.
    try {
      service.showAlert(make(false));
    } catch (e) {
      console.error("vimma downloads: notification", e);
    }
  }
}

function openPickerFromAlert(priv: boolean) {
  const win = lazy.BrowserWindowTracker.getTopWindow({ private: priv }) as BrowserWindow | null;
  if (!win) return;
  win.focus();
  watches.get(win)?.notices?.openPicker();
}

/**
 * When Vimma started, near enough: the module loads with the first window. `:downloadopen` acts
 * only on a download that finished since, not on one restored from the last session
 * (docs/specs/download-notifications.md behaviour 2).
 */
const STARTED = Date.now();

/** A picker re-renders a download's progress at most this often (decision 12). */
const PROGRESS_MS = 1000;

/** A per-session id for each Firefox `Download` object, so a row keeps its download. */
const ids = new WeakMap();
let nextId = 1;

function idOf(download: DownloadListEntry) {
  let id = ids.get(download);
  if (id === undefined) {
    id = nextId++;
    ids.set(download, id);
  }
  return id;
}

/** @param error  a Downloads.Error, or null */
function errorOf(error: DownloadError | null | undefined) {
  if (!error) return null;
  const kind: "parental" | "reputation" | "contentAnalysis" | "failed" =
    error.becauseBlockedByParentalControls
      ? "parental"
      : error.becauseBlockedByReputationCheck
        ? "reputation"
        : error.becauseBlockedByContentAnalysis
          ? "contentAnalysis"
          : "failed";
  return {
    kind,
    verdict: String(error.reputationCheckVerdict ?? ""),
    reason: String(error.message ?? ""),
  };
}

/**
 * What a picker row needs beyond the status bar: whether it is an agent download, another
 * workspace's name, and whether Firefox shows the file itself. Read once per state, not on every
 * progress chunk: the agent test and the MIME lookup cost more than the byte counts.
 */
type About = { key: string; agent: boolean; workspace: string | null; viewsInternally: boolean };
const abouts: WeakMap<DownloadListEntry, About> = new WeakMap();

/**
 * The workspace whose container a session download came from, when it is not this window's
 * current one (decision 4). A history entry keeps no container, so it names none.
 */
function workspaceOf(win: BrowserWindow, d: DownloadListEntry) {
  const ucid = d.source?.userContextId;
  if (!ucid) return null;
  // A conversation's container is the agent workspace's (docs/specs/agent-chat-v2.md V22).
  const def = WorkspaceStore.workspaceOfContainer(ucid);
  if (!def) return null;
  return def.name === WindowWorkspaces.get(win)?.status()?.name ? null : def.name;
}

/**
 * Whether Firefox would show the finished file in a tab of its own (a PDF), as its panel decides
 * `openInSystemViewer` (DownloadsViewUI.sys.mjs, isCommandEnabled).
 */
function viewsInternally(d: DownloadListEntry) {
  if (!d.succeeded) return false;
  try {
    const type = lazy.DownloadsCommon.getMimeInfo(d)?.type;
    return !!type && !!integration().shouldViewDownloadInternally(type);
  } catch {
    return false;
  }
}

function aboutOf(win: BrowserWindow, d: DownloadListEntry): About {
  const key = `${d.stopped}/${d.succeeded}/${d.target?.path ?? ""}`;
  const known = abouts.get(d);
  if (known && known.key === key) return known;
  const about = {
    key,
    // The test AgentDownloads applies to every download: its container, its tab's, or the
    // quarantine folder (docs/security/12-agents-mcp.md M11). Asked before vimma.js provides it, it
    // calls every download an agent's, which the picker refuses to open.
    agent: !!HostServices.isAgentDownload(d),
    workspace: workspaceOf(win, d),
    viewsInternally: viewsInternally(d),
  };
  abouts.set(d, about);
  return about;
}

/**
 * A Firefox `Download` (toolkit/components/downloads/DownloadCore.sys.mjs), or a history entry
 * (DownloadHistory.sys.mjs, HistoryDownload: no byte counts, no referrer, no start time but its
 * Places visit's), as a core record. With `win`, the picker's fields are filled too.
 */
export function recordOf(d: DownloadListEntry, win: BrowserWindow | null = null): DownloadRecord {
  const path = d.target?.path ?? "";
  const about = win ? aboutOf(win, d) : { agent: false, workspace: null, viewsInternally: false };
  const start = d.startTime
    ? new Date(d.startTime).getTime()
    : d.placesNode
      ? d.placesNode.time / 1000
      : 0;
  return {
    id: idOf(d),
    name: path ? PathUtils.filename(path) : nameFromUrl(String(d.source?.url ?? "")),
    url: String(d.source?.url ?? ""),
    path,
    referrer: d.source?.referrerInfo?.originalReferrer?.spec ?? null,
    stopped: !!d.stopped,
    succeeded: !!d.succeeded,
    canceled: !!d.canceled,
    deleted: !!d.deleted,
    hasProgress: !!d.hasProgress,
    hasPartialData: !!d.hasPartialData,
    hasBlockedData: !!d.hasBlockedData,
    currentBytes: d.currentBytes ?? 0,
    totalBytes: d.totalBytes ?? 0,
    size: d.target?.size ?? 0,
    speed: d.speed ?? 0,
    targetExists: !!d.target?.exists,
    partFileExists: !!d.target?.partFileExists,
    error: errorOf(d.error),
    startTime: start,
    endTime: d.endTime ? new Date(d.endTime).getTime() : null,
    viewsInternally: about.viewsInternally,
    workspace: about.workspace,
    agent: about.agent,
  };
}

/**
 * The list a window shows (decision 3): a private window, its private session's downloads only;
 * a normal one, the profile's session downloads then the newest from history, as the Library.
 */
function listFor(win: BrowserWindow): Promise<DownloadList> {
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    return lazy.Downloads.getList(lazy.Downloads.PRIVATE);
  }
  return lazy.DownloadHistory.getList({
    type: lazy.Downloads.PUBLIC,
    maxHistoryResults: DOWNLOAD_ROW_CAP,
  });
}

/** How a window shows the notice when a download ends (docs/specs/download-notifications.md). */
export type DownloadNotices = {
  show: (text: string, error: boolean) => void;
  /** whether the window's notice still shows this text */
  showing: (text: string) => boolean;
  /** the commands the notice names, as the window's keymap runs them */
  keys: () => DownloadNoticeKeys;
  /** open the downloads picker, as a click on the desktop notification does */
  openPicker: () => void;
};

/**
 * One window's view on its download list: the private session's in a private window, the
 * profile's otherwise (decision 3), so a private download is never counted in a normal window.
 * It keeps the last end (`done`, `failed`, `blocked`) for the segment and reports each end once
 * (Behaviour 12 and 13): in a notice (docs/specs/download-notifications.md decision 8), or with
 * `[downloads] notice = false` in the status bar's live region.
 */
export class DownloadWatch {
  declare win: BrowserWindow;
  declare emit: () => void;
  declare say: (text: string) => void;
  declare notices: DownloadNotices | null;
  /**
   * When each download was seen to end, by id: `endTime` is not Firefox's Download's own, but
   * DownloadsCommon's data view's, set only once that view starts at idle (DownloadsData).
   */
  declare endedAt: Map<number, number>;
  /** the ends the window's last download notice shows, and its text */
  declare batch: { ends: DownloadEnd[]; at: number; text: string } | null;
  declare downloads: Set<DownloadListEntry>;
  declare list: DownloadList | null;
  declare view: DownloadListView<DownloadListEntry> | null;
  declare current: DownloadSegment | null;
  declare text: string;
  declare destroyed: boolean;
  /** each download's last state, for downloadEnds */
  declare seen: Map<number, number>;
  /** When the list was first read: a download already ended before it is not announced. */
  declare since: number;
  declare end: { state: DownloadEndState; at: number } | null;
  /** the timer that takes `↓ done` away */
  declare doneTimer: number | null;
  /** when the segment last changed, and the timer that shows a later progress change */
  declare emitted: number;
  declare progressTimer: number | null;

  /**
   * @param emit  the segment changed
   * @param say  an announcement for the status bar's live region
   * @param notices  the window's notice, for the end of a download
   */
  constructor(
    win: BrowserWindow,
    emit: () => void,
    say: (text: string) => void = () => {},
    notices: DownloadNotices | null = null,
  ) {
    this.win = win;
    this.emit = emit;
    this.say = say;
    this.notices = notices;
    this.endedAt = new Map();
    this.batch = null;
    this.downloads = new Set();
    this.list = null;
    this.view = null;
    this.current = null;
    this.text = "null";
    this.destroyed = false;
    this.seen = new Map();
    this.since = Infinity;
    this.end = null;
    this.doneTimer = null;
    this.emitted = 0;
    this.progressTimer = null;
    watches.set(win, this);
    this.attach().catch(console.error);
  }

  /** A view on the window's list, for the life of the window. */
  private async attach() {
    const view = {
      onDownloadAdded: (d: DownloadListEntry) => (this.downloads.add(d), this.changed()),
      onDownloadChanged: () => this.changed(),
      onDownloadRemoved: (d: DownloadListEntry) => (this.downloads.delete(d), this.changed()),
    };
    this.view = view;
    const priv = lazy.PrivateBrowsingUtils.isWindowPrivate(this.win);
    const list = await lazy.Downloads.getList(
      priv ? lazy.Downloads.PRIVATE : lazy.Downloads.PUBLIC,
    );
    if (this.view !== view || this.destroyed) return;
    this.list = list;
    await list.addView(view);
    // addView lists what is there already: those ends happened before this window looked.
    this.seen = downloadEnds(new Map(), this.records(), { seed: true }).seen;
    this.since = Date.now();
  }

  private detach() {
    if (this.list && this.view) this.list.removeView(this.view);
    this.list = null;
    this.view = null;
    this.downloads.clear();
    this.seen = new Map();
    this.end = null;
  }

  /** @param full  with the picker's fields, the agent test among them */
  private records(full = false) {
    return [...this.downloads].map((d) => recordOf(d, full ? this.win : null));
  }

  /**
   * Progress fires on every chunk; the bar hears only of a change it shows, and of progress at
   * most once a second, so that the time left does not flicker
   * (docs/specs/download-notifications.md design 6).
   */
  private changed() {
    if (this.view && this.since !== Infinity) this.ended();
    const next = this.compute();
    const text = JSON.stringify(next);
    if (text === this.text) return;
    const wait = this.emitted + PROGRESS_MS - Date.now();
    if (next?.kind === "progress" && this.current?.kind === "progress" && wait > 0) {
      this.progressTimer ??= this.win.setTimeout(() => {
        this.progressTimer = null;
        this.changed();
      }, wait);
      return;
    }
    if (this.progressTimer !== null) this.win.clearTimeout(this.progressTimer);
    this.progressTimer = null;
    this.current = next;
    this.text = text;
    this.emitted = Date.now();
    this.emit();
  }

  /**
   * Report the downloads that ended, and keep the worst end for the segment. A file Vimma wrote
   * at the user's command (`:api export`, `:agent export`) is left out: listed already finished,
   * it would raise `downloaded` beside, or over, the command's own notice.
   */
  private ended() {
    const records = [...this.downloads]
      .filter((d) => !isSavedFile(d))
      .map((d) => recordOf(d, this.win));
    const { texts, ends, end, seen } = downloadEnds(this.seen, records, {
      since: this.since,
    });
    this.seen = seen;
    const now = Date.now();
    for (const e of ends) this.endedAt.set(e.id, now);
    // The notice has live regions of its own: the bar's would say the same again (design 2).
    const noticed = DownloadConfig.notice && this.notices && this.notice(this.notices, ends);
    if (!noticed && texts.length) {
      // One announcement for every end at once: a second write to the region would cut the first.
      this.say(texts.join(". "));
    }
    this.alert(ends, records);
    if (!end) return;
    // `failed` and `blocked` wait for the picker; a later `done` does not hide them.
    if (end === "done" && this.end && this.end.state !== "done") return;
    this.end = { state: end, at: Date.now() };
    if (end === "done") {
      if (this.doneTimer !== null) this.win.clearTimeout(this.doneTimer);
      this.doneTimer = this.win.setTimeout(() => {
        this.doneTimer = null;
        this.changed();
      }, DONE_MS);
    }
  }

  /**
   * The notice for downloads that ended, in the most recent window of this window's kind only
   * (design 4): each window keeps its own `:messages`, and a private download's name stays in
   * the private session's windows, whose list is the only one that holds it.
   * @returns false when no window of this kind can show it (none is tracked), so that this one
   *   announces the end in its status bar instead
   */
  private notice(notices: DownloadNotices, ends: DownloadEnd[]) {
    if (!ends.length) return true;
    const priv = lazy.PrivateBrowsingUtils.isWindowPrivate(this.win);
    const top = lazy.BrowserWindowTracker.getTopWindow({ private: priv, allowPopups: true });
    if (!top) return false;
    if (top !== this.win) return true;
    const prev = this.batch;
    const batch = downloadNoticeBatch(prev, ends, Date.now(), !!prev && notices.showing(prev.text));
    if (!batch) return true;
    const shown = downloadEndNotice(batch.ends, notices.keys());
    if (!shown) return true;
    this.batch = { ...batch, text: shown.text };
    notices.show(shown.text, shown.error);
    return true;
  }

  /**
   * The desktop notification for downloads that ended while no Vimma window is in use
   * (decisions 10 and 13), raised by the most recent window of this window's kind only, since
   * every window of the kind sees the same ends.
   */
  private alert(ends: DownloadEnd[], records: DownloadRecord[]) {
    const priv = lazy.PrivateBrowsingUtils.isWindowPrivate(this.win);
    const top = lazy.BrowserWindowTracker.getTopWindow({ private: priv, allowPopups: true });
    if (top && top !== this.win) return;
    const kind = priv ? "private" : "normal";
    // A download removed from the list since is no longer reported.
    const present = new Set(records.map((r) => r.id));
    const waiting = alertPending[kind].filter((e) => present.has(e.id));
    const { pending, text } = downloadAlert(waiting, ends, {
      notify: DownloadConfig.notify,
      inUse: DownloadAlertWatch.inUse(),
      private: priv,
      running: downloadsRunning(records),
    });
    alertPending[kind] = pending;
    if (text) showDownloadAlert(text, priv);
  }

  /** The picker opened in this window: `failed`, `blocked` and `done` have been seen. */
  clearEnd() {
    if (!this.end) return;
    this.end = null;
    this.changed();
  }

  /** The segment as last computed: the bar asks on every host change, downloads change it rarely. */
  segment(): DownloadSegment | null {
    return this.current;
  }

  private compute() {
    if (!this.view) return null;
    // With the agent test, cached per state: an agent download is counted, never named.
    return downloadSegment(downloadSummary(this.records(true)), this.end, Date.now());
  }

  destroy() {
    this.destroyed = true;
    if (watches.get(this.win) === this) watches.delete(this.win);
    if (this.doneTimer !== null) this.win.clearTimeout(this.doneTimer);
    if (this.progressTimer !== null) this.win.clearTimeout(this.progressTimer);
    this.detach();
  }
}

/**
 * The picker's rows while it is open (decision 12): a view on the window's list, attached on
 * open and removed on close. A state change or a new download re-renders at once; progress at
 * most once a second, so a fast download does not rebuild the list on every chunk.
 */
export class DownloadRows {
  declare win: BrowserWindow;
  declare changed: (rows: DownloadItem[]) => void;
  declare downloads: Set<DownloadListEntry>;
  declare list: DownloadList | null;
  declare view: DownloadListView<DownloadListEntry> | null;
  declare shape: string;
  declare at: number;
  declare timer: number | null;

  /** @param changed  new rows while open */
  constructor(win: BrowserWindow, changed: (rows: DownloadItem[]) => void) {
    this.win = win;
    this.changed = changed;
    this.downloads = new Set();
    this.list = null;
    this.view = null;
    this.shape = "";
    this.at = 0;
    this.timer = null;
  }

  /** Attach to the window's list and read it. */
  async open(): Promise<DownloadItem[]> {
    if (!this.view) {
      const view = {
        onDownloadAdded: (d: DownloadListEntry) => (this.downloads.add(d), this.update()),
        onDownloadChanged: () => this.update(),
        onDownloadRemoved: (d: DownloadListEntry) => (this.downloads.delete(d), this.update()),
      };
      this.view = view;
      const list = await listFor(this.win);
      if (this.view !== view) return [];
      this.list = list;
      await list.addView(view);
      // A history entry assumes its file is there, and a finished file can be deleted outside
      // Firefox: `refresh` checks the disk, as Firefox's views do, and reports a change.
      for (const d of this.downloads) {
        if (d.stopped) d.refresh().catch(() => {});
      }
    }
    const { rows } = this.read();
    return rows;
  }

  /** Detach (the picker closed). */
  close() {
    if (this.list && this.view) this.list.removeView(this.view);
    this.list = null;
    this.view = null;
    this.downloads.clear();
    this.shape = "";
    if (this.timer !== null) this.win.clearTimeout(this.timer);
    this.timer = null;
  }

  /** The download a row stands for, or null when it has gone. */
  byId(id: string) {
    for (const d of this.downloads) if (String(idOf(d)) === id) return d;
    return null;
  }

  private read() {
    const records = [...this.downloads].map((d) => recordOf(d, this.win));
    const shape = JSON.stringify(
      records.map((r) => [r.id, downloadState(r), r.targetExists, r.partFileExists, r.deleted]),
    );
    return { rows: downloadSections(records, Date.now()), shape };
  }

  private update() {
    if (!this.list) return;
    const { rows, shape } = this.read();
    const now = Date.now();
    if (shape !== this.shape || now - this.at >= PROGRESS_MS) {
      this.shape = shape;
      this.at = now;
      if (this.timer !== null) this.win.clearTimeout(this.timer);
      this.timer = null;
      this.changed(rows);
    } else if (this.timer === null) {
      this.timer = this.win.setTimeout(
        () => {
          this.timer = null;
          this.update();
        },
        PROGRESS_MS - (now - this.at),
      );
    }
  }
}

/**
 * Show a download's file in its folder through `Download.showContainingDirectory`, which goes
 * through DownloadIntegration (decision 5). A history entry is not a `Download`: one is made for
 * its path, as `DownloadsCommon.openDownload` makes one to open it.
 */
async function showInFolder(d: DownloadListEntry) {
  const download = isSession(d) ? d : await downloadFromHistory(d);
  await download.showContainingDirectory();
}

/**
 * A `Download` for a history entry's file. Core offers the keys that need one only for a file
 * that exists, whose path the entry has; without one, createDownload would throw all the same.
 */
function downloadFromHistory(d: DownloadListEntry) {
  const path = d.target.path;
  if (!path) throw new Error("the download has no file");
  return lazy.Downloads.createDownload({ source: d.source.url, target: path });
}

/**
 * The download as it is now, or null when it has left the window's list (removed in the
 * Library, by another window, or by clearing history).
 */
async function current(win: BrowserWindow, d: DownloadListEntry) {
  const list = await listFor(win);
  if (!(await list.getAll()).includes(d)) return null;
  // The file may have gone outside Firefox while the question was open: `refresh` reads the
  // disk, as Firefox's views do, before the answer is weighed.
  if (d.stopped) await d.refresh().catch(() => {});
  return recordOf(d, win);
}

/**
 * Cancel and delete, after `y/N`, through Firefox's own commands (decision 6): the picker has
 * closed, so the answer goes to the question. The yes stands only for the download asked about:
 * if it changed before the answer, nothing is done and the notice says so
 * (docs/security/21-downloads-picker.md D5).
 * @param asked  the download as it was when the question showed
 */
async function answered(
  win: BrowserWindow,
  d: DownloadListEntry,
  asked: DownloadRecord,
  op: "cancel" | "delete",
  say: (text: string, error?: boolean) => void,
) {
  if (downloadChanged(asked, await current(win, d), op)) {
    say(`${op}: "${asked.name}" changed since you were asked; nothing was done`, true);
    return;
  }
  if (op === "cancel") {
    // DownloadsViewUI's downloadsCmd_cancel: cancel, then remove the partial data, the order
    // Firefox uses to avoid a race with the cancellation.
    const s = session(d);
    s.cancel().catch(() => {});
    await s.removePartialData().finally(() => s.target.refresh());
    say(`canceled "${asked.name}"`);
    return;
  }
  if (d.hasBlockedData) {
    // Blocked data is removed as Firefox's blocked view removes it (downloadsCmd_confirmBlock):
    // `deleteDownloadFiles` would leave it marked as blocked (decision 7,
    // docs/security/21-downloads-picker.md D3).
    await session(d).confirmBlock();
    say(`deleted "${asked.name}"`);
    return;
  }
  // DownloadsViewUI's downloadsCmd_deleteFile, with the user's browser.download.clearHistoryOnDelete.
  await lazy.DownloadsCommon.deleteDownloadFiles(
    d,
    Services.prefs.getIntPref("browser.download.clearHistoryOnDelete", 0),
  );
  say(`deleted "${asked.name}"`);
}

/**
 * Pause, resume, retry and remove, as Firefox's panel runs them (DownloadsViewUI.sys.mjs,
 * downloadsCmd_pauseResume, downloadsCmd_retry and cmd_delete).
 */
function runState(
  win: BrowserWindow,
  d: DownloadListEntry,
  r: DownloadRecord,
  op: DownloadOp,
  say: (text: string, error?: boolean) => void,
) {
  if (op === "pauseResume") {
    if (d.stopped) {
      // A failure while it runs is reported as the download's own failed state.
      session(d)
        .start()
        .catch(() => {});
      say(`resumed "${r.name}"`);
    } else {
      session(d).cancel().catch(console.error);
      say(`paused "${r.name}"`);
    }
  } else if (op === "retry") {
    if (isSession(d)) {
      d.start().catch(() => {});
    } else {
      // A history entry is not a Download: Firefox's Library downloads its URL again.
      win.DownloadURL(r.url, r.path ? r.name : null, win.document);
    }
    say(`retrying "${r.name}"`);
  } else if (op === "remove") {
    lazy.DownloadsCommon.deleteDownload(d).catch(console.error);
    // Firefox's remove confirms the block of blocked data, which deletes it (decision 7, D3).
    say(
      r.hasBlockedData
        ? `removed "${r.name}" and its blocked data`
        : `removed "${r.name}" from the list; the file stays`,
    );
  }
}

/**
 * `u`: the page a download came from, in a new tab of the download's own container, or of the
 * window's non-agent one for a history entry, which keeps none. Never the agent workspace's, even
 * with it on screen: the full referrer may carry a token, and an agent can read that workspace's
 * pages (docs/security/21-downloads-picker.md D4). A private window opens it as any private tab.
 * @param referrer  core allows an http: or https: page only
 */
function openReferrer(win: BrowserWindow, d: DownloadListEntry, referrer: string) {
  if (refusedScheme(referrer)) return;
  if (lazy.PrivateBrowsingUtils.isWindowPrivate(win)) {
    openUrl(win, referrer, "tab");
    return;
  }
  const own = d.source?.userContextId;
  // A conversation's container counts as the agent workspace's (agent-chat-v2 V22).
  const userContextId =
    own && !WorkspaceStore.isAgentContainer(own)
      ? own
      : (WorkspaceStore.nonAgentUserContextId(win) ?? 0);
  win.openTrustedLinkIn(referrer, "tab", {
    userContextId,
    inBackground: false,
  });
}

/** `browser.safebrowsing.allowOverride`: off, no blocked download is allowed (decision 7). */
const allowOverride = () => Services.prefs.getBoolPref("browser.safebrowsing.allowOverride", true);

/**
 * `!`: Firefox's own dialog decides, in Firefox's wording, and its answer runs as Firefox's
 * Library runs it (DownloadsViewUI.sys.mjs, confirmUnblock). Always `chooseUnblock`, whose default
 * button removes the file, never `chooseOpen`, whose default opens it: a habitual Enter cannot run
 * a blocked file, and opening is a separate `o` (decision 7, docs/security/21-downloads-picker.md
 * D3). The answer stands only for the download asked about, as in D5: the dialog is modal, but the
 * list, the file and the pref can change under it.
 */
async function unblock(
  win: BrowserWindow,
  d: DownloadListEntry,
  asked: DownloadRecord,
  say: (text: string, error?: boolean) => void,
) {
  const action = await lazy.DownloadsCommon.confirmUnblockDownload({
    verdict: d.error?.reputationCheckVerdict,
    // A content-analysis warning is worded by its verdict without the reputation flag.
    becauseBlockedByReputationCheck: !!d.error?.becauseBlockedByReputationCheck,
    window: win,
    dialogType: "chooseUnblock",
  });
  if (action !== "unblock" && action !== "confirmBlock") return;
  const op = action === "unblock" ? "unblock" : "delete";
  if (downloadChanged(asked, await current(win, d), op, { allowOverride: allowOverride() })) {
    say(`"${asked.name}" changed while Firefox asked; nothing was done`, true);
    return;
  }
  if (action === "unblock") {
    // A download whose question was answered "open with" would open as it is released
    // (Download._succeed). An allowed file is opened with `o`, through Firefox's executable
    // prompt, never by the allow itself (Behaviour 10).
    const s = session(d);
    s.launchWhenSucceeded = false;
    await s.unblock();
    say(`allowed "${asked.name}"; o opens it`);
  } else {
    await session(d).confirmBlock();
    say(`removed the blocked file "${asked.name}"`);
  }
}

/** What a failure says: its message, else the value itself. */
const failureText = (e: unknown) =>
  String((e !== null && typeof e === "object" && "message" in e ? e.message : undefined) ?? e);

/**
 * `d` as a session download, for a key core offers only for one (a history entry is stopped,
 * with no partial or blocked data): a history entry here is a bug, thrown as one.
 */
function session(d: DownloadListEntry): SessionDownload {
  if (!isSession(d)) throw new Error("not a session download");
  return d;
}

/** A session download: a history entry has none of a Download's methods but `refresh`. */
const isSession = (d: DownloadListEntry): d is SessionDownload =>
  typeof (d as Partial<SessionDownload>).start === "function";

function copy(text: string) {
  Cc["@mozilla.org/widget/clipboardhelper;1"].getService(Ci.nsIClipboardHelper).copyString(text);
}

/** `o` and `shift+o`: through Firefox's own open, with its executable prompt (D2). */
function openFile(d: DownloadListEntry, op: "open" | "openSystem") {
  const options = op === "openSystem" ? { useSystemDefault: true } : {};
  lazy.DownloadsCommon.openDownload(d, options).catch(console.error);
}

/** How many bytes `t` reads to tell text from a binary file, as a sniffer reads a file's start. */
const SNIFF_BYTES = 4096;

/**
 * What `t` needs of the file at `path` (core DownloadFile), or why it cannot be shown: a regular
 * file only, since a device or a pipe would be read without end. The type is the one the MIME
 * service gives the file's name, which is the type its `file:` load gets
 * (nsFileChannel), never the one the server sent with the download.
 */
async function fileFacts(path: string): Promise<DownloadFile | string> {
  try {
    if ((await IOUtils.stat(path)).type !== "regular") return "not a regular file";
    const head = await IOUtils.read(path, { maxBytes: SNIFF_BYTES });
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(path);
    let mime = "";
    try {
      mime = Cc["@mozilla.org/mime;1"].getService(Ci.nsIMIMEService).getTypeFromFile(file);
    } catch {
      // No type for the name: core goes by the name alone.
    }
    const shows =
      !!mime &&
      Cc["@mozilla.org/webnavigation-info;1"]
        .getService(Ci.nsIWebNavigationInfo)
        .isTypeSupported(mime) !== Ci.nsIWebNavigationInfo.UNSUPPORTED;
    return { name: PathUtils.filename(path), mime, shows, binary: head.includes(0) };
  } catch (e) {
    if ((e as DOMException)?.name === "NotFoundError") return "the file is missing";
    return "cannot read the file";
  }
}

/**
 * Whether a file opened from `from` would land where agents read: the agent workspace on screen,
 * or a tab of the agent's container (a conversation's included) in any workspace.
 */
function agentHere(win: BrowserWindow, from: MozBrowser) {
  const ucid = from.browsingContext?.originAttributes.userContextId ?? 0;
  return inAgentWorkspace(win) || (!!ucid && WorkspaceStore.isAgentContainer(ucid));
}

/**
 * `t` (docs/specs/download-tab.md): the finished file in a new tab next to the current one, in
 * this window and workspace, so a private download stays in its private window. The file and the
 * tab are checked again after each wait: the file may have gone, and a workspace switch meanwhile
 * (into the agent workspace, whose tabs agents read) must not receive it
 * (docs/security/21-downloads-picker.md D9).
 */
async function openInTab(
  win: BrowserWindow,
  d: DownloadListEntry,
  say: (text: string, error?: boolean) => void,
  close: () => void,
) {
  const refuse = (text: string) => say(text, true);
  // A popup window's new tab goes to another window (URILoadingHelper's getTargetWindow skips
  // popups), whose workspace these checks do not see: only a full window opens the file.
  if (!win.toolbar.visible) return refuse("t opens files only in a full browser window");
  const from = win.gBrowser.selectedBrowser;
  if (agentHere(win, from)) return refuse("t opens no local file in the agent workspace");
  await d.refresh().catch(() => {});
  const r = recordOf(d, win);
  const again = downloadKey(r, "t", { allowOverride: allowOverride() });
  if (again.type === "refuse") return refuse(again.text);
  if (again.type !== "run") return;
  const facts = await fileFacts(r.path);
  if (typeof facts === "string") return refuse(facts);
  const view = downloadTabView(facts);
  if (view.kind === "refuse") return refuse(view.text);
  if (win.gBrowser.selectedBrowser !== from || agentHere(win, from)) {
    return refuse("t opened nothing: the tab changed while the file was checked");
  }
  const url = PathUtils.toFileURI(r.path);
  close();
  // Firefox's own loadFileIn opens a download's file the same way (DownloadUIHelper.sys.mjs),
  // with the system principal; next to its page, as a tab opened from a link goes.
  win.openTrustedLinkIn(view.kind === "source" ? `view-source:${url}` : url, "tab", {
    userContextId: from.browsingContext?.originAttributes.userContextId ?? 0,
    relatedToCurrent: true,
    inBackground: false,
  });
}

/** `s`: the file in its folder, and what the notice says of it. */
function showFile(d: DownloadListEntry, say: (text: string, error?: boolean) => void) {
  showInFolder(d)
    .then(() =>
      // Only macOS confirms that something showed (decision 15).
      say(
        lazy.AppConstants.platform === "macosx"
          ? "shown in Finder"
          : "asked the file manager to show it",
      ),
    )
    .catch((e: unknown) => {
      console.error(e);
      say("could not show the folder", true);
    });
}

/**
 * `:downloadopen` and `:downloadshow` (docs/specs/download-notifications.md behaviour 2,
 * decision 9): the picker's `o` and `s` on the last download of this window's kind that finished
 * since Vimma started, through the same core downloadKey, so its refusals hold (an agent's
 * download is never opened, D2 and M12).
 */
export async function downloadLastKey(
  win: BrowserWindow,
  watch: DownloadWatch,
  key: "o" | "s",
  say: (text: string, error?: boolean) => void,
) {
  const entries = [...watch.downloads];
  const records = entries.map((d) => {
    const r = recordOf(d, win);
    return { ...r, endTime: watch.endedAt.get(r.id) ?? r.endTime };
  });
  const last = downloadLast(records, STARTED);
  const d = last && entries.find((e) => idOf(e) === last.id);
  if (!d) {
    say("no finished download", true);
    return;
  }
  // The file may have gone outside Firefox: `refresh` reads the disk, as Firefox's views do.
  await d.refresh().catch(() => {});
  const result = downloadKey(recordOf(d, win), key, { allowOverride: allowOverride() });
  if (result.type === "refuse") say(result.text, true);
  if (result.type !== "run") return;
  if (result.op === "open") openFile(d, "open");
  else if (result.op === "show") showFile(d, say);
}

/**
 * A key on a download row (the table under Behaviour), through core downloadKey and Firefox's
 * own download code.
 */
export function downloadPickerKey(
  win: BrowserWindow,
  rows: DownloadRows,
  key: string,
  id: string,
  {
    say,
    close,
    ask,
  }: {
    say: (text: string, error?: boolean) => void;
    close: () => void;
    ask: (question: string, yes: () => void) => boolean;
  },
) {
  const d = rows.byId(id);
  if (!d) {
    say("that download is gone", true);
    return;
  }
  const r = recordOf(d, win);
  const result = downloadKey(r, key, { allowOverride: allowOverride() });
  if (result.type === "refuse") say(result.text, true);
  // Enter on a blocked download: Firefox's reason and the keys that apply, never an unblock.
  if (result.type === "notice") say(result.text);
  if (result.type !== "run") return;
  if (downloadAsks(result.op)) {
    const op = result.op as "cancel" | "delete";
    // An open picker takes every key first: it closes, so the `y` reaches the question
    // (decision 6, docs/security/21-downloads-picker.md D5). Closing detaches the rows; `d` and `r`
    // are kept.
    close();
    const asked = ask(downloadQuestion(r, op), () =>
      answered(win, d, r, op, say).catch((e: unknown) => {
        console.error(e);
        say(`${op}: ${failureText(e)}`, true);
      }),
    );
    // The question line does not show over a page in DOM fullscreen.
    if (!asked) say(`${op}: cannot ask over a fullscreen page; nothing was done`, true);
    return;
  }
  switch (result.op) {
    case "pauseResume":
    case "retry":
    case "remove":
      runState(win, d, r, result.op, say);
      return;
    case "open":
    case "openSystem":
      // The file shows over the picker's page, in a tab or the system's app.
      close();
      openFile(d, result.op);
      return;
    case "openTab":
      // The picker closes once the file is checked and opens; a refusal shows over it.
      openInTab(win, d, say, close).catch((e: unknown) => {
        console.error(e);
        say(`t: ${failureText(e)}`, true);
      });
      return;
    case "show":
      showFile(d, say);
      return;
    case "copyLink":
      lazy.DownloadsCommon.copyDownloadLink(d);
      say("copied the link");
      return;
    case "copyPath":
      copy(r.path);
      say("copied the path");
      return;
    case "referrer":
      close();
      openReferrer(win, d, r.referrer as string);
      return;
    case "library":
      close();
      runCommand(win, "Tools:Downloads");
      return;
    case "unblock":
      // An open picker takes every key first: it closes, so the dialog's keys reach the dialog
      // (decision 6). The dialog is a modal `confirmEx`, which spins a nested event loop: it runs
      // on its own turn, not inside the key's dispatch.
      close();
      win.setTimeout(() =>
        unblock(win, d, r, say).catch((e: unknown) => {
          console.error(e);
          say(`allow: ${failureText(e)}`, true);
        }),
      );
      return;
  }
}
