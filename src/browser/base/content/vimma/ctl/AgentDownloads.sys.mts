/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Downloads from the agent workspace, asked and quarantined (docs/specs/vimma-mcp.md decision
// 31; docs/security/12-agents-mcp.md M11-M13): an agent may download, and only what it downloads
// safely. All through Firefox's own hooks, no upstream patch:
// - Where the bytes go: every agent tab's top browsing context has `downloadFolderOverride` set
//   to the quarantine folder (AgentPages), which nsExternalAppHandler reads for its `.part` file
//   (uriloader/exthandler/nsExternalHelperAppService.cpp, GetInitialDownloadDirectory), and the
//   helper-app dialog (`@mozilla.org/helperapplauncherdialog;1`) is wrapped so an agent tab's
//   download is never shown Firefox's "open with" dialog and its final name is in the
//   quarantine too, as WebDriver BiDi's own handler does (remote/webdriver-bidi/
//   HelperAppDialogHandler.sys.mjs).
// - Integration.downloads (toolkit/components/downloads/DownloadCore.sys.mjs, Download.start
//   and _checkReputationAndMove): `shouldBlockForParentalControls` is the question (before the
//   saver runs: https only, in the quarantine, the size cap, the name and type checks);
//   `shouldBlockForReputationCheck` runs on the finished `.part` before it gets its name (the
//   first bytes, a zip's names, ClamAV); `downloadDone` sets mode 0600; `launchDownload` refuses
//   to open an agent download, ever.
// A download is the agent's when it is the load an agent connection's open started, or when it
// starts in the tab of that connection's granted step soon after the step (security.md M11,
// M120); otherwise it asks as "a page in the agent workspace", with no grant. What became of an
// agent's download is said in its step's result, or in the connection's next one.

import {
  DOWNLOAD_TOOL,
  HEAD_BYTES,
  STEP_DOWNLOAD_MS,
  ZIP_TAIL_BYTES,
  clamArguments,
  clamDefinitionsDate,
  clamVerdict,
  clamVersionArguments,
  clamdArguments,
  clamdConfig,
  clamdSocketTrusted,
  dangerousContent,
  dangerousName,
  dangerousType,
  displayDir,
  DOWNLOADS_TOKEN,
  passwdUid,
  downloadName,
  downloadOutcome,
  downloadRefusedNotice,
  downloadSavedNotice,
  quarantineProblem,
  resolveDownloadDir,
  staleDefinitions,
  stepDownload,
  zipEntryList,
  zipLocate,
  zipVerdict,
} from "../core/agent-downloads.mjs";
import { SAVES_PER_CONNECTION, SAVE_RATE, SAVE_TOOL, saveCandidate } from "../core/agent-save.mjs";
import { CallRate } from "../core/agent.mjs";
import { AgentError } from "./agent-errors.mjs";
import { DEFAULT_CONFIG } from "../core/defaults.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { endProcess } from "../services/end-process.mjs";
import { keepInHistory } from "../services/SavedFile.sys.mjs";
import type { Refusal, Danger, DownloadFate } from "../core/agent-downloads.mjs";
import type { GateWhat } from "../host/AgentGate.sys.mjs";
import type { ConnId } from "../core/agent.mjs";

// Typed in types/firefox.d.ts, which names the modules: tools/security/test/chrome-source.test.ts
// pins every mention of the process module in this file.
const lazy = {} as AgentDownloadsLazy;
ChromeUtils.defineESModuleGetters(lazy, {
  DownloadPaths: "resource://gre/modules/DownloadPaths.sys.mjs",
  Downloads: "resource://gre/modules/Downloads.sys.mjs",
  FileUtils: "resource://gre/modules/FileUtils.sys.mjs",
  Integration: "resource://gre/modules/Integration.sys.mjs",
  Subprocess: "resource://gre/modules/Subprocess.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  nsUnknownContentTypeDialog: "resource://gre/modules/HelperAppDlg.sys.mjs",
});

const DEFAULT_DIR = DEFAULT_CONFIG.mcp?.download_dir as string;
const DEFAULT_MAX_MB = DEFAULT_CONFIG.mcp?.download_max_mb as number;
const DEFAULT_MAX_AGE_DAYS = DEFAULT_CONFIG.mcp?.clamav_max_age_days as number;
/** How often a part file is measured while its question waits (the cap, decision 31 f). */
const WATCH_MS = 250;
/** The longest ClamAV may take on one file before it counts as an error. */
const CLAM_TIMEOUT_MS = 5 * 60 * 1000;
/** Test-only: ClamAV's time limit in ms. */
const CLAM_TIMEOUT_PREF = "vimma.mcp.clamTimeoutMs";
/**
 * The only clamscan Vimma runs (security.md C2's one exception, M13): the
 * system's, never one found on PATH, and only when the user cannot write it or its folder.
 */
const CLAM_PATHS = Object.freeze(["/usr/bin/clamscan", "/usr/local/bin/clamscan"]);
/** The only clamdscan Vimma runs, checked as clamscan is (decision 45). */
const CLAMD_PATHS = Object.freeze(["/usr/bin/clamdscan", "/usr/local/bin/clamdscan"]);
/** The clamd config clamdscan is pointed at, checked as the scanners are (decision 45). */
const CLAMD_CONF = "/etc/clamav/clamd.conf";
/** How long after agent-open a download counts as that open's (security.md M11). */
const OPENER_MS = 60_000;
/** Test-only: how long after a granted step a download in its tab is the step's, in ms. */
const STEP_PREF = "vimma.mcp.stepDownloadMs";
/** The longest a step's result waits for its download's outcome (security.md M120). */
const REPORT_WAIT_MS = 5_000;
/** The outcomes kept for a connection that has not called since. */
const REPORTS_MAX = 20;

/** A download of an agent's, and what became of it, until its connection's result says so. */
type Report = { name: string; fate: DownloadFate; told: string | null; at: number };

type Tracked = {
  conn: string | number | null;
  name: string;
  what: Record<string, unknown>;
  allowedKind: string | null;
  scan: "none" | "clean" | "stale" | "partial" | "error";
  refused: boolean;
  report: Report | null;
};

/** The agent downloads let through the question, until they are done. */
const tracked: WeakMap<FirefoxDownload, Tracked> = new WeakMap();
/**
 * The load an agent connection started in a tab (agent-open): a download is that connection's
 * only when it is that load (its URL, before redirects), soon after; once, and never after the
 * tab showed a page (security.md M11).
 */
const openers: WeakMap<Element, { conn: string | number; url: string; at: number }> = new WeakMap();
/**
 * The last granted step of an agent connection in a tab (security.md M120): the first download
 * that starts there within STEP_DOWNLOAD_MS is that connection's.
 */
const steps: WeakMap<Element, { conn: ConnId; at: number; used: boolean }> = new WeakMap();
/** The agent downloads whose outcome a result of their connection has yet to say, in order. */
const reports: Map<ConnId, Report[]> = new Map();
/** Each agent download's report, for the hooks that end it. */
const reportOf: WeakMap<FirefoxDownload, Report> = new WeakMap();
/** Content-Length by quarantine path, from the helper-app launcher (it knows it first). */
const lengths: Map<string, number> = new Map();
let initialised = false;
/**
 * The quarantine folder's check (decision 31 b; security.md M12): made,
 * mode 0700 after a chmod (which fails on a folder that is not the user's), or why not.
 */
let folder: { dir: string; problem: string | null } | null = null;
/** checkForTab's check while it runs: one for many tabs. */
let tabCheck: Promise<boolean> | null = null;

const services = Services;

function isAgentContainer(userContextId: number | null | undefined) {
  const agent = WorkspaceStore.agent?.userContextId;
  if (typeof agent === "number" && agent > 0 && userContextId === agent) return true;
  // A conversation's container is the agent workspace's too (docs/specs/agent-chat-v2.md V22).
  return WorkspaceStore.isConversationContainer(userContextId);
}

const home = () => services.dirsvc.get("Home", Ci.nsIFile).path;

/** The system's downloads folder as last looked up (systemDownloads), or null. */
let downloadsFolder = null as string | null;

/**
 * The system's downloads folder, as Firefox's own downloads find it
 * (DownloadIntegration.getSystemDownloadsDirectory): `DfltDwnld`, which follows XDG_DOWNLOAD_DIR
 * on Linux, else the localized `Downloads` in home. Looked up again only at a check of the
 * folder (`fresh`): every lookup of `DfltDwnld` reads user-dirs.dirs and makes a missing XDG
 * folder (xpcom/io/SpecialSystemDirectory.cpp), and every download's classification needs it.
 */
function systemDownloads(fresh: boolean = false) {
  if (downloadsFolder && !fresh) return downloadsFolder;
  let path;
  try {
    path = services.dirsvc.get("DfltDwnld", Ci.nsIFile).path;
  } catch {
    let name = "Downloads";
    try {
      name = Services.strings
        .createBundle("chrome://mozapps/locale/downloads/downloads.properties")
        .GetStringFromName("downloadsFolder");
    } catch {
      // Firefox's own name for it is missing: the English one.
    }
    path = PathUtils.join(home(), name);
  }
  downloadsFolder = resolveDownloadDir(path, home(), "");
  return downloadsFolder;
}

/**
 * The quarantine folder (decision 31 b): `[mcp] download_dir`, expanded; `<downloads>` (the
 * default's) is the system's downloads folder, so that a system whose downloads folder is not
 * `~/Downloads` gets no `~/Downloads` (#1984).
 */
function quarantineDir() {
  const raw = McpHost.config?.downloadDir ?? DEFAULT_DIR;
  // Only a `<downloads>` path asks for it: Firefox makes an XDG folder that is missing.
  const downloads = raw.trim().startsWith(DOWNLOADS_TOKEN) ? systemDownloads() : "";
  return resolveDownloadDir(raw, home(), downloads);
}

/** Where an agent tab's bytes go while the quarantine folder is not usable: the profile's. */
const refusedDir = () => PathUtils.join(PathUtils.profileDir, "vimma-agent-refused");

/** Why `dir` is not a quarantine, from its place alone (no disk), or null. */
function placeProblem(dir: string) {
  const fixed = quarantineProblem(dir, home());
  if (fixed) return fixed;
  const downloads = [systemDownloads()];
  const pref = Services.prefs.getStringPref("browser.download.dir", "");
  // Spelt as the folder is, so that `~/./dl` or `~//dl` is the same folder as `~/dl`.
  if (pref.startsWith("/")) downloads.push(resolveDownloadDir(pref, home(), ""));
  return downloads.includes(dir) ? "must not be the Downloads folder itself" : null;
}

/**
 * The folder an agent tab downloads into (its `downloadFolderOverride`): the quarantine once it
 * has been checked and is usable, else the profile's refusal folder. Fail closed: before
 * config.toml is read, before the first check (#1984), or once it is not usable, the bytes go to
 * the profile; the helper-app dialog checks the folder for the download's final name
 * (saveToQuarantine), and the question refuses what is not in it. A download Firefox opens
 * without the dialog (SetDownloadToLaunch) is written to this folder directly, so an agent tab
 * has the folder checked as soon as it is attached (checkForTab).
 */
function overrideDir() {
  // `[mcp]` unknown: the folder it names is not known either, whatever an earlier check found.
  if (!McpHost.config || !folder || folder.problem) return refusedDir();
  return folder.dir === quarantineDir() ? folder.dir : refusedDir();
}

/** Why the quarantine folder cannot be checked yet: `[mcp]` is not known. */
const NOT_READ = "config.toml has not been read yet, or has errors";

/**
 * Check the quarantine folder now: why it is not usable, or null. It is made if missing, then
 * chmod 0700: a folder of another user fails the chmod, and the mode is read back. It fails
 * closed: any error is a problem. Before config.toml has been read nothing is made: the default
 * would be made for a user whose file names another folder (#1984).
 */
async function checkFolder(): Promise<string | null> {
  systemDownloads(true);
  const dir = quarantineDir();
  let problem = McpHost.config ? placeProblem(dir) : NOT_READ;
  if (!problem) {
    try {
      await IOUtils.makeDirectory(dir, { createAncestors: true, ignoreExisting: true });
      try {
        await IOUtils.setPermissions(dir, 0o700, false);
      } catch {
        problem = "it is not yours";
      }
      if (!problem && ((await IOUtils.stat(dir)).permissions & 0o777) !== 0o700) {
        problem = "it is not private (mode 0700)";
      }
    } catch (e) {
      problem = `it cannot be made (${(e as Error).message})`;
    }
  }
  folder = { dir, problem };
  if (problem) {
    console.error(`vimma: the agent downloads' quarantine ${dir} is not usable: ${problem}`);
    await IOUtils.makeDirectory(refusedDir(), {
      createAncestors: true,
      ignoreExisting: true,
      permissions: 0o700,
    }).catch(() => {});
  }
  return problem;
}

/** The cap in bytes (decision 31 f). */
const capMb = () => McpHost.config?.downloadMaxMb ?? DEFAULT_MAX_MB;
const capBytes = () => capMb() * 1_000_000;

/** Firefox's own executable list (nsIApplicationReputationService.isExecutable). */
function isExecutable(name: string) {
  try {
    return Cc["@mozilla.org/reputationservice/application-reputation-service;1"]
      .getService(Ci.nsIApplicationReputationService)
      .isExecutable(name);
  } catch {
    return false;
  }
}

/**
 * Whether a path is in the quarantine folder or the refusal folder.
 */
const inOurFolders = (path?: string | null): path is string =>
  !!path && [quarantineDir(), refusedDir()].includes(PathUtils.parent(path) ?? "");

/** The source of a `vimma_save` file (listSaved): one no page can start a download from. */
const SAVE_SOURCE = "urn:uuid:";

/**
 * Whether a download is an agent download (security.md M11): its container,
 * its tab's container, a `vimma_save` file by its source, or being written to the quarantine
 * (or refusal) folder. A history entry keeps no container, and the folder can change, so a
 * save is also known by its source, which a history entry keeps.
 * @param download the members of a FirefoxDownload it reads; a history entry's path may be unset
 */
function isAgentDownload(download: {
  source: { url?: string; userContextId?: number; browsingContextId?: number };
  target: { path?: string; partFilePath?: string | null };
}) {
  if (download?.source?.url?.startsWith(SAVE_SOURCE)) return true;
  if (isAgentContainer(download?.source?.userContextId)) return true;
  try {
    // No id is 0, as the webidl's unsigned long long reads undefined: no context.
    const bc = BrowsingContext.get(download?.source?.browsingContextId ?? 0);
    if (isAgentContainer(bc?.top?.originAttributes?.userContextId)) return true;
  } catch {
    // No such browsing context any more.
  }
  return inOurFolders(download?.target?.path) || inOurFolders(download?.target?.partFilePath);
}

/** The download's name, as saved. */
const nameOf = (download: FirefoxDownload) => PathUtils.filename(download.target.path);

/**
 * The agent connection a download belongs to: the one whose agent-open started this very load
 * (its URL before redirects, within OPENER_MS), if still connected. Used once.
 */
function connOf(download: FirefoxDownload) {
  try {
    const bc = BrowsingContext.get(download.source.browsingContextId ?? 0);
    const browser = bc?.top?.embedderElement;
    const opened = browser ? openers.get(browser) : undefined;
    if (!browser || !opened) return null;
    openers.delete(browser);
    const urls = [download.source.url, download.source.originalUrl];
    if (Date.now() - opened.at > OPENER_MS || !urls.includes(opened.url)) return null;
    // The open is also the tab's step: its one download is this one (M120).
    const step = steps.get(browser);
    if (step?.conn === opened.conn) step.used = true;
    return AgentGate.isConnected(opened.conn) ? opened.conn : null;
  } catch {
    return null;
  }
}

/**
 * The agent connection whose granted step in the download's tab came at most STEP_DOWNLOAD_MS
 * before it (security.md M120), if still connected: one download a step.
 */
function stepOf(download: FirefoxDownload) {
  try {
    const bc = BrowsingContext.get(download.source.browsingContextId ?? 0);
    const browser = bc?.top?.embedderElement;
    const step = browser ? steps.get(browser) : undefined;
    // A test may shorten the window, never widen it.
    const window = Math.min(
      services.prefs.getIntPref(STEP_PREF, STEP_DOWNLOAD_MS),
      STEP_DOWNLOAD_MS,
    );
    if (!step || !stepDownload(step, Date.now(), window)) return null;
    step.used = true;
    // A grant that ended since the step covers nothing: the download is the page's again.
    const conn = step.conn;
    if (!AgentGate.grants().some((g) => g.conn === conn)) return null;
    return AgentGate.isConnected(conn) ? conn : null;
  } catch {
    return null;
  }
}

/** A new agent download of `conn`'s, whose outcome its next result says. */
function newReport(conn: ConnId, download: FirefoxDownload, name: string): Report {
  const report: Report = {
    name: downloadName(name),
    fate: { state: "asked" },
    told: null,
    at: Date.now(),
  };
  let list = reports.get(conn);
  if (!list) reports.set(conn, (list = []));
  list.push(report);
  // A connection that never calls again keeps only its last outcomes.
  if (list.length > REPORTS_MAX) list.splice(0, list.length - REPORTS_MAX);
  reportOf.set(download, report);
  return report;
}

/** What became of an agent download: the first end it reaches is the one its result says. */
function ended(download: FirefoxDownload, fate: DownloadFate) {
  const report = reportOf.get(download);
  if (!report || !pending(report)) return;
  report.fate = fate;
}

const pending = (r: Report) => r.fate.state === "asked" || r.fate.state === "downloading";

/**
 * What is known of a download's size before its body: -1 when unknown.
 * @param take forget the launcher's length once read
 */
function knownSize(download: FirefoxDownload, take: boolean = true) {
  const saver = download.saver;
  const fromLauncher = lengths.get(download.target.path);
  if (take) lengths.delete(download.target.path);
  for (const n of [
    fromLauncher,
    download.totalBytes,
    saver?.totalBytes,
    saver?.request?.contentLength,
  ]) {
    if (typeof n === "number" && n > 0) return n;
  }
  return -1;
}

/** The part file's size now, or 0. */
async function partSize(download: FirefoxDownload) {
  const path = download.target.partFilePath ?? download.target.path;
  try {
    return (await IOUtils.stat(path)).size ?? 0;
  } catch {
    return 0;
  }
}

/** Never launch, never "open with", never shown in Firefox's viewer (decision 31 c). */
function neutralise(download: FirefoxDownload) {
  download.launchWhenSucceeded = false;
  download.launcherPath = null;
  download.launcherId = null;
  download.handleInternally = false;
}

const notice = (text: string, options?: { routine?: boolean }) => AgentGate.notify(text, options);

/** Whether `path` is an empty file, as Firefox's own placeholder test. */
const isEmpty = (path: string) =>
  IOUtils.stat(path).then(
    (st) => st.size === 0,
    () => false,
  );

/**
 * A refused download: its channel stopped, its part and placeholder deleted, and taken off the
 * downloads list (the notice says why, not Firefox's "blocked by parental controls").
 */
async function discard(download: FirefoxDownload) {
  for (let i = 0; i < 400 && !download.stopped; i++) {
    await new Promise((r) => lazy.setTimeout(r, 25));
  }
  // A helper-app download refused before its saver ran still has its channel open: cancel it,
  // and wait for the channel to stop before the part file is removed (it writes until then).
  const executed = download.saver?.deferExecuted?.promise;
  executed?.catch(() => {});
  try {
    download.saver?.cancel?.();
  } catch {
    // Already stopped.
  }
  if (executed) {
    await Promise.race([executed.catch(() => {}), new Promise((r) => lazy.setTimeout(r, 5000))]);
  }
  await download.finalize(true).catch(() => {});
  for (const path of [download.target.partFilePath, download.target.path]) {
    if (inOurFolders(path)) {
      await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
    }
  }
  const list = await lazy.Downloads.getList(lazy.Downloads.ALL);
  await list.remove(download).catch(() => {});
}

/**
 * The question, before the saver runs (DownloadCore's Download.start awaits this hook):
 * true refuses the download.
 */
async function admit(download: FirefoxDownload): Promise<boolean> {
  neutralise(download);
  const name = nameOf(download);
  // Whose it is, first: a refusal below is said in that agent's result too (M120).
  const conn = connOf(download) ?? stepOf(download);
  if (conn !== null) newReport(conn, download, name);
  const refuse = (why: Refusal) => {
    ended(download, { state: "refused", why });
    notice(downloadRefusedNotice(name, why));
    discard(download);
    return true;
  };
  let url: URL | null = null;
  try {
    url = new URL(download.source.url);
  } catch {
    // Not a URL: refused below.
  }
  if (url?.protocol !== "https:") return refuse({ kind: "http" });
  const problem = await checkFolder();
  if (problem) return refuse({ kind: "folder", text: problem });
  const dir = quarantineDir();
  const part = download.target.partFilePath;
  if (PathUtils.parent(download.target.path) !== dir || (part && PathUtils.parent(part) !== dir)) {
    return refuse({ kind: "place" });
  }
  // A legacy (helper-app) download learns its channel just after it starts: wait for it, so the
  // question has the size the server gave.
  for (
    let i = 0;
    i < 40 && download.saver?.request === null && knownSize(download, false) < 0;
    i++
  ) {
    await new Promise((r) => lazy.setTimeout(r, 25));
  }
  const size = knownSize(download);
  if (size > capBytes()) return refuse({ kind: "cap", mb: capMb() });
  const ext = (/\.([^./]{1,16})$/.exec(name)?.[1] ?? "").toLowerCase();
  const danger = dangerousName(name, { isExecutable }) ?? dangerousType(download.contentType);
  const what = {
    name,
    size,
    type: download.contentType ?? "",
    ext,
    host: url.host,
    ...(danger ? { danger: danger.text } : {}),
  };
  // The cap while the question waits (decision 31 f): the bytes keep coming meanwhile.
  let withdraw: (() => void) | null = null;
  let capped = false;
  const watch = lazy.setInterval(async () => {
    if ((await partSize(download)) > capBytes() && withdraw) {
      capped = true;
      withdraw();
    }
  }, WATCH_MS);
  const options = { always: !!danger, onCancel: (c: () => void) => (withdraw = c) };
  let outcome;
  try {
    outcome =
      conn === null
        ? await AgentGate.askPage(DOWNLOAD_TOOL, what, options)
        : await AgentGate.request(conn, DOWNLOAD_TOOL, what, options);
  } finally {
    lazy.clearInterval(watch);
  }
  if (capped || (await partSize(download)) > capBytes())
    return refuse({ kind: "cap", mb: capMb() });
  if (!outcome.allow) {
    ended(download, { state: "denied", reason: outcome.reason ?? "denied" });
    // The gate's own notice says no, timeout or mute; busy and the mutes are said here.
    if (outcome.reason === "busy" || outcome.reason === "muted" || outcome.reason === "ignored") {
      notice(`refused download "${name}": agent requests ${outcome.reason}`);
    }
    discard(download);
    return true;
  }
  const report = reportOf.get(download) ?? null;
  if (report && pending(report)) report.fate = { state: "downloading" };
  tracked.set(download, {
    conn,
    name,
    what,
    allowedKind: danger?.kind ?? null,
    scan: "none",
    refused: false,
    report,
  });
  return false;
}

/**
 * Block a finished agent download, for _checkReputationAndMove: its `.part` and the empty
 * placeholder Firefox made at its name are deleted before the verdict returns, so nothing of it
 * is left once the download has stopped. Firefox itself keeps the placeholder (its
 * shouldKeepBlockedData is true for Firefox's app ID and takes no download to answer per file).
 */
async function block(download: FirefoxDownload, why: Refusal) {
  const t = tracked.get(download);
  if (t) t.refused = true;
  ended(download, { state: "refused", why });
  const { partFilePath, path } = download.target;
  await IOUtils.remove(partFilePath ?? path, { ignoreAbsent: true }).catch(() => {});
  if (partFilePath && inOurFolders(path) && (await isEmpty(path))) {
    await IOUtils.remove(path, { ignoreAbsent: true }).catch(() => {});
  }
  notice(downloadRefusedNotice(nameOf(download), why));
  // Off the list once it has failed.
  download.whenSucceeded().catch(() => {});
  lazy.setTimeout(() => discard(download), 0);
  return {
    shouldBlock: true,
    verdict: Ci.nsIApplicationReputationService.VERDICT_DANGEROUS,
  };
}

/**
 * What the finished file is (decision 31 d): its first bytes, and a zip's names.
 */
async function contentDanger(path: string): Promise<Danger | null> {
  const size = (await IOUtils.stat(path)).size ?? 0;
  const head = await IOUtils.read(path, { maxBytes: Math.min(size, HEAD_BYTES) });
  const byBytes = dangerousContent(head);
  if (byBytes) return byBytes;
  const start = Math.max(0, size - ZIP_TAIL_BYTES);
  const tail = size ? await IOUtils.read(path, { offset: start, maxBytes: size - start }) : head;
  const at = zipLocate(tail, size);
  if (at.kind === "none") return null;
  if (at.kind === "unlistable") return { kind: "archive", text: "a zip Vimma cannot list" };
  const cd = at.length
    ? await IOUtils.read(path, { offset: at.offset, maxBytes: at.length })
    : new Uint8Array(0);
  const entries = zipEntryList(cd, at.entries);
  if (!entries) return { kind: "archive", text: "a zip Vimma cannot list" };
  return zipVerdict(entries, { isExecutable });
}

/**
 * Whether a file is owned by someone else: a no-op chmod fails on another's.
 */
async function ownedByAnother(path: string) {
  try {
    const { permissions } = await IOUtils.stat(path);
    await IOUtils.setPermissions(path, permissions, false);
    return false;
  } catch {
    return true;
  }
}

/**
 * The first of `paths` that is a regular file (and executable, when asked) another user (root)
 * owns, that the user cannot write, in a folder the user cannot write: a scanner or config
 * the user's own processes cannot replace. Never one found on PATH. Null when there is none.
 * @param trusted test-only: skip the ownership and write checks
 */
async function findSystemFile(
  paths: readonly string[],
  trusted: boolean,
  executable: boolean = true,
): Promise<string | null> {
  for (const path of paths) {
    try {
      const file = new lazy.FileUtils.File(path);
      if (!file.exists() || !file.isFile() || file.isSymlink()) continue;
      if (executable && !file.isExecutable()) continue;
      if (trusted) return path;
      if (file.isWritable() || file.parent?.isWritable()) continue;
      if (!(await ownedByAnother(path))) continue;
      return path;
    } catch {
      // Not usable: the next.
    }
  }
  return null;
}

/** The system's clamscan (decision 31 g; C2's one exception), or null. */
function findClam() {
  const hook = AgentDownloads._clamForTests;
  return findSystemFile(hook?.paths ?? CLAM_PATHS, !!hook?.trusted);
}

/** A file's type, owner and permission bits (socketOwner). */
type FileOwner = { isSocket: boolean; isLink: boolean; uid: number; mode: number };

/** lstat's symbol in libSystem by architecture (XPCOMABI's first part): on x86_64 the plain
 * `lstat` takes the old 32-bit-inode struct; on arm64 there is only the 64-bit-inode one. */
const LSTAT = { aarch64: "lstat", x86_64: "lstat$INODE64" };

/**
 * A file's type (a socket or not), owner and permission bits, or null. Neither IOUtils nor
 * nsIFile gives a file's owner, and the
 * no-op chmod of `ownedByAnother` proves only "not the user's", not "root or clamav". Linux
 * uses statx(2), macOS lstat(2); any other system gives null, so clamd is not used there. A
 * symlink is not followed, so it never counts as a socket.
 */
function socketOwner(path: string): FileOwner | null {
  const os = Services.appinfo.OS;
  if (os === "Linux") return statxOwner(path);
  if (os === "Darwin") return lstatOwner(path);
  return null;
}

/**
 * js-ctypes. Firefox 163 ships its module at moz-src:///toolkit/components/ctypes/ctypes.sys.mjs
 * (MOZ_SRC_FILES) and no longer at resource://gre/modules/; importing a URL the build lacks
 * throws, and crashes a test build ("Missing chrome or resource URLs"). The resource URL goes
 * with the bump to 163.
 */
function jsctypes(): CtypesModule {
  return Services.vc.compare(Services.appinfo.version, "163.0a1") < 0
    ? ChromeUtils.importESModule("resource://gre/modules/ctypes.sys.mjs").ctypes
    : ChromeUtils.importESModule("moz-src:///toolkit/components/ctypes/ctypes.sys.mjs").ctypes;
}

/**
 * statx(2) from glibc. statx is used, not stat, because struct statx has one layout on every
 * architecture (linux/include/uapi/linux/stat.h), where struct stat differs between x86_64 and
 * aarch64.
 */
function statxOwner(path: string): FileOwner | null {
  const ctypes = jsctypes();
  let libc: CLibrary | undefined;
  try {
    libc = ctypes.open("libc.so.6");
    const Statx = new ctypes.StructType("statx", [
      { stx_mask: ctypes.uint32_t },
      { stx_blksize: ctypes.uint32_t },
      { stx_attributes: ctypes.uint64_t },
      { stx_nlink: ctypes.uint32_t },
      { stx_uid: ctypes.uint32_t },
      { stx_gid: ctypes.uint32_t },
      { stx_mode: ctypes.uint16_t },
      { spare: ctypes.uint8_t.array(226) },
    ]);
    const statx = libc.declare(
      "statx",
      ctypes.default_abi,
      ctypes.int,
      ctypes.int,
      ctypes.char.ptr,
      ctypes.int,
      ctypes.unsigned_int,
      Statx.ptr,
    );
    const AT_FDCWD = -100;
    const AT_SYMLINK_NOFOLLOW = 0x100;
    // STATX_TYPE | STATX_MODE | STATX_UID: the type, the permission bits and the owner.
    const STATX_TYPE_UID = 0x1 | 0x2 | 0x8;
    const st = new Statx();
    if (statx(AT_FDCWD, path, AT_SYMLINK_NOFOLLOW, STATX_TYPE_UID, st.address()) !== 0) {
      return null;
    }
    if ((st.stx_mask & STATX_TYPE_UID) !== STATX_TYPE_UID) return null;
    const mode = st.stx_mode;
    return {
      isSocket: (mode & 0o170000) === 0o140000,
      isLink: (mode & 0o170000) === 0o120000,
      uid: st.stx_uid,
      mode: mode & 0o7777,
    };
  } catch (e) {
    console.error("vimma: statx failed", e);
    return null;
  } finally {
    libc?.close();
  }
}

/**
 * lstat(2) from /usr/lib/libSystem.B.dylib. Darwin's struct stat with 64-bit inodes
 * (`__DARWIN_STRUCT_STAT64` in the SDK's sys/stat.h) is 144 bytes on arm64 and x86_64 alike:
 * st_dev (int32), st_mode (uint16), st_nlink (uint16), st_ino (uint64), st_uid (uint32),
 * st_gid (uint32), then fields this does not read. An architecture not in LSTAT, or a struct
 * of another size, gives null.
 */
function lstatOwner(path: string): FileOwner | null {
  const ctypes = jsctypes();
  let libc: CLibrary | undefined;
  try {
    // XPCOMABI throws when it is not known.
    const arch = Services.appinfo.XPCOMABI.split("-")[0] ?? "";
    if (!Object.hasOwn(LSTAT, arch)) return null;
    const symbol = LSTAT[arch as keyof typeof LSTAT];
    // An absolute path: for a bare name dyld also searches the working directory, so a
    // libSystem.B.dylib planted where Vimma starts would run. This one is in the shared cache.
    libc = ctypes.open("/usr/lib/libSystem.B.dylib");
    const Stat = new ctypes.StructType("stat", [
      { st_dev: ctypes.int32_t },
      { st_mode: ctypes.uint16_t },
      { st_nlink: ctypes.uint16_t },
      { st_ino: ctypes.uint64_t },
      { st_uid: ctypes.uint32_t },
      { st_gid: ctypes.uint32_t },
      { rest: ctypes.uint8_t.array(120) },
    ]);
    if (Stat.size !== 144) return null;
    const lstat = libc.declare(symbol, ctypes.default_abi, ctypes.int, ctypes.char.ptr, Stat.ptr);
    const st = new Stat();
    if (lstat(path, st.address()) !== 0) return null;
    const mode = st.st_mode;
    return {
      isSocket: (mode & 0o170000) === 0o140000,
      isLink: (mode & 0o170000) === 0o120000,
      uid: st.st_uid,
      mode: mode & 0o7777,
    };
  } catch (e) {
    console.error("vimma: lstat failed", e);
    return null;
  } finally {
    libc?.close();
  }
}

/**
 * What one symbolic link holds, as readlink(2) gives it (relative or absolute), or null when
 * `path` is not a link or cannot be read. nsIFile's `target` follows every link of a chain to its
 * end, which hides the links between, and an agent CLI's checks judge each link on the way
 * (docs/specs/builtin-agent-cli.md C4). Linux and macOS only, as `socketOwner` is.
 */
function readLink(path: string): string | null {
  const os = Services.appinfo.OS;
  if (os !== "Linux" && os !== "Darwin") return null;
  const ctypes = jsctypes();
  let libc: CLibrary | undefined;
  try {
    // An absolute path on macOS, as in lstatOwner: dyld searches the working directory too.
    libc = ctypes.open(os === "Linux" ? "libc.so.6" : "/usr/lib/libSystem.B.dylib");
    const readlink = libc.declare(
      "readlink",
      ctypes.default_abi,
      ctypes.ssize_t,
      ctypes.char.ptr,
      ctypes.char.ptr,
      ctypes.size_t,
    );
    // PATH_MAX on Linux; a longer target is refused as unreadable.
    const size = 4096;
    const buf = ctypes.char.array(size)();
    // ssize_t comes back as a ctypes Int64, which converts through its string.
    const n = parseInt(String(readlink(path, buf, size)), 10);
    if (n < 0 || n >= size) return null;
    const bytes = new Uint8Array(n);
    const view = ctypes.cast(buf, ctypes.uint8_t.array(size));
    // Within its length: js-ctypes throws past it.
    for (let i = 0; i < n; i++) bytes[i] = view[i] as number;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (e) {
    console.error("vimma: readlink failed", e);
    return null;
  } finally {
    libc?.close();
  }
}

/**
 * clamdscan, when clamd can be used (decision 45): a system clamdscan, a system clamd.conf
 * that `clamdConfig` accepts, and its socket owned by root or clamav. Null otherwise.
 */
async function findClamd(): Promise<{ path: string; conf: string } | null> {
  const hook = AgentDownloads._clamForTests;
  if (hook && !hook.clamd) return null;
  const trusted = !!hook?.trusted;
  const path = await findSystemFile(hook?.clamd?.paths ?? CLAMD_PATHS, trusted);
  if (!path) return null;
  const conf = await findSystemFile([hook?.clamd?.conf ?? CLAMD_CONF], trusted, false);
  if (!conf) return null;
  const read = clamdConfig(await IOUtils.readUTF8(conf).catch(() => ""));
  if ("problem" in read) return null;
  if (trusted) return { path, conf };
  const passwd = await IOUtils.readUTF8("/etc/passwd").catch(() => "");
  const owner = socketOwner(read.socket);
  if (!owner || !clamdSocketTrusted(owner, passwdUid(passwd, "clamav"))) return null;
  return { path, conf };
}

type ClamAnswer =
  | { kind: "clean" }
  | { kind: "infected"; signature: string }
  | { kind: "partial"; reason: string }
  | { kind: "error"; why: string };

/**
 * Run one of the scanners with arguments from `clamArguments`, `clamdArguments` or
 * `clamVersionArguments` (the only process Vimma starts, C2), its output read to the end
 * (stdout kept, stderr drained), within the time limit.
 * @param program from findClam or findClamd
 * @returns null when it could not run
 */
async function runProgram(
  program: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string } | "late" | null> {
  let started: ChildProcess | null = null;
  let timer: number | undefined;
  try {
    const proc = await lazy.Subprocess.call({ command: program, arguments: args, stderr: "pipe" });
    started = proc;
    const ms = Services.prefs.getIntPref(CLAM_TIMEOUT_PREF, 0) || CLAM_TIMEOUT_MS;
    proc.stdin.close().catch(() => {});
    const run = (async () => {
      const drain = (async () => {
        while (await proc.stderr.readString()) {
          // Read and dropped, so a full pipe never stops the scanner.
        }
      })().catch(() => {});
      let stdout = "";
      for (let s; (s = await proc.stdout.readString());) {
        if (stdout.length < 65536) stdout += s;
      }
      await drain;
      const { exitCode } = await proc.wait();
      return { exitCode, stdout };
    })();
    // Past the limit it is ended and not waited for: a child it left may hold the pipes open.
    const late: Promise<null> = new Promise((resolve) => {
      timer = lazy.setTimeout(() => resolve(null), ms);
    });
    run.catch(() => {});
    return (await Promise.race([run, late])) ?? "late";
  } catch (e) {
    console.error("vimma: ClamAV failed", e);
    return null;
  } finally {
    lazy.clearTimeout(timer);
    // Late or failed, a scanner is ended as its answer is given; one that has exited is left
    // alone.
    if (started) endProcess(started);
  }
}

/**
 * Why a scanner's definitions are too old to call a scan clean (decisions 43-44), or null.
 * @param args from clamVersionArguments
 */
async function definitionsProblem(program: string, args: string[]) {
  const run = await runProgram(program, args);
  const date = run && run !== "late" && run.exitCode === 0 ? clamDefinitionsDate(run.stdout) : null;
  const maxDays = McpHost.config?.clamavMaxAgeDays ?? DEFAULT_MAX_AGE_DAYS;
  return staleDefinitions(date, Date.now(), maxDays);
}

/**
 * A scan's answer, from a run of `runProgram`.
 */
function answer(run: { exitCode: number; stdout: string } | "late" | null): ClamAnswer {
  if (run === "late") return { kind: "error", why: "ClamAV took too long" };
  const verdict = run ? clamVerdict(run) : { kind: "error" as const };
  return verdict.kind === "error" ? { kind: "error", why: "ClamAV failed" } : verdict;
}

/**
 * Scan `path`: with clamd when it can be used and its definitions are current, else with
 * clamscan (decision 45: any clamd failure, stale or undated definitions included, ends in a
 * full clamscan). Null when there is no scanner.
 */
async function scan(path: string): Promise<{ verdict: ClamAnswer; stale: string | null } | null> {
  const clamd = await findClamd();
  if (clamd && !(await definitionsProblem(clamd.path, clamVersionArguments(clamd.conf)))) {
    const verdict = answer(await runProgram(clamd.path, clamdArguments(clamd.conf, path)));
    if (verdict.kind !== "error") return { verdict, stale: null };
  }
  const clam = await findClam();
  if (!clam) return null;
  const stale = await definitionsProblem(clam, clamVersionArguments());
  return { verdict: answer(await runProgram(clam, clamArguments(path))), stale };
}

/**
 * The finished `.part`, before it gets its name (_checkReputationAndMove): the bytes, a second
 * question if they are dangerous and the first was not a `!`, then ClamAV.
 */
async function check(download: FirefoxDownload, base: DownloadIntegrationBase) {
  const t = tracked.get(download) as Tracked;
  const before = await base.shouldBlockForReputationCheck(download);
  if (before?.shouldBlock) return before;
  const path = download.target.partFilePath ?? download.target.path;
  const size = await IOUtils.stat(path).then(
    (st) => st.size ?? 0,
    () => null,
  );
  if (size === null) return block(download, { kind: "place" });
  if (size > capBytes()) return block(download, { kind: "cap", mb: capMb() });
  const danger = await contentDanger(path).catch((e) => {
    console.error("vimma: agent download check failed", e);
    return { kind: "archive" as const, text: "a file Vimma could not read" };
  });
  /**
   * Ask again, as the same agent (or the page), always: no grant covers it.
   * @param more what this question adds to the download's
   */
  const askAgain = (more: GateWhat) => {
    const what = { ...t.what, size, ...more };
    const options = { always: true };
    return AgentGate.isConnected(t.conn)
      ? AgentGate.request(t.conn as string | number, DOWNLOAD_TOOL, what, options)
      : AgentGate.askPage(DOWNLOAD_TOOL, what, options);
  };
  // A `!` for one kind of danger is not one for another (security.md M13).
  if (danger && danger.kind !== t.allowedKind) {
    const outcome = await askAgain({ danger: danger.text });
    if (!outcome.allow) return block(download, { kind: "danger", text: danger.text });
  }
  const scanned = await scan(path);
  if (scanned) {
    const { verdict, stale } = scanned;
    if (verdict.kind === "infected") {
      return block(download, { kind: "infected", signature: verdict.signature });
    }
    // What ClamAV could not do is kept without a question, and the notice says so
    // (docs/specs/agent-one-question.md rows 16 and 17, decision 12; security.md M13): without
    // ClamAV nothing is scanned and nothing asks, and the file is in the quarantine either way.
    // Clean by old definitions is never reported clean (decision 43).
    t.scan =
      verdict.kind === "partial" || verdict.kind === "error"
        ? verdict.kind
        : stale
          ? "stale"
          : verdict.kind;
  }
  return before ?? { shouldBlock: false, verdict: "" };
}

/** Over the cap while it streams (decision 31 f): cancelled, its part removed. */
const capView = {
  onDownloadChanged(download: FirefoxDownload) {
    const t = tracked.get(download);
    // Stopped before its end (the network, or the user's cancel): no other hook ends it.
    if (download.stopped && !download.succeeded) ended(download, { state: "failed" });
    if (!t || t.refused || download.stopped) return;
    if (download.currentBytes > capBytes() || download.totalBytes > capBytes()) {
      t.refused = true;
      ended(download, { state: "refused", why: { kind: "cap", mb: capMb() } });
      notice(downloadRefusedNotice(t.name, { kind: "cap", mb: capMb() }));
      discard(download);
    }
  },
};

const downloadOverride = (base: DownloadIntegrationBase) => ({
  __proto__: base,
  shouldBlockForParentalControls(download: FirefoxDownload) {
    if (!isAgentDownload(download)) return base.shouldBlockForParentalControls(download);
    return admit(download).catch((e) => {
      console.error("vimma: agent download refused", e);
      ended(download, { state: "failed" });
      discard(download);
      return true;
    });
  },
  shouldBlockForReputationCheck(download: FirefoxDownload) {
    if (!tracked.has(download)) return base.shouldBlockForReputationCheck(download);
    return check(download, base).catch((e) => {
      console.error("vimma: agent download check failed", e);
      return block(download, { kind: "danger", text: "a file Vimma could not check" });
    });
  },
  async downloadDone(download: FirefoxDownload) {
    if (!isAgentDownload(download)) return base.downloadDone(download);
    // No exec bit, no one else (decision 31 c); and no desktop "recent files" entry.
    await IOUtils.setPermissions(download.target.path, 0o600);
    const t = tracked.get(download);
    tracked.delete(download);
    const scan = t?.scan ?? "none";
    ended(download, {
      state: "saved",
      dir: displayDir(PathUtils.parent(download.target.path) ?? "", home()),
      scan,
    });
    notice(
      downloadSavedNotice({
        name: nameOf(download),
        dir: displayDir(PathUtils.parent(download.target.path) ?? "", home()),
        scan,
      }),
      // agent-one-question decision 20: a file saved and scanned is routine; a scan that failed
      // or was partial is said.
      { routine: scan === "clean" || scan === "none" },
    );
    return undefined;
  },
  launchDownload(download: FirefoxDownload, options: unknown) {
    const dir = quarantineDir();
    if (isAgentDownload(download)) {
      notice(`agent downloads are never opened by Vimma: they are in ${displayDir(dir, home())}`);
      return Promise.reject(new Error("vimma: agent downloads are never opened"));
    }
    // `super`, not `base.`: Firefox's launchDownload calls `this.launchFile` and
    // `this.confirmLaunchExecutable`, which must reach every override of the combined
    // integration, those registered after this one included.
    return super.launchDownload(download, options);
  },
});

/** Firefox's helper-app dialog (toolkit/mozapps/downloads/HelperAppDlg.sys.mjs). */
const DIALOG_CONTRACT = "@mozilla.org/helperapplauncherdialog;1";
const DIALOG_CID = Components.ID("{6b1a3f3c-6c1e-4d73-9a4f-5f5a1e2b9c41}");

/**
 * Whether a helper-app launcher's download comes from an agent tab.
 */
function fromAgentTab(launcher: nsIHelperAppLauncher) {
  try {
    const bc = BrowsingContext.get(launcher.browsingContextId);
    return isAgentContainer(bc?.top?.originAttributes?.userContextId);
  } catch {
    return false;
  }
}

/**
 * An agent tab's download is saved into the quarantine under its suggested name, without a
 * dialog (no "open with").
 */
async function saveToQuarantine(launcher: nsIHelperAppLauncher, name: string, ext: string) {
  try {
    // Not usable: into the refusal folder, where the question refuses it.
    const dir = (await checkFolder()) ? refusedDir() : quarantineDir();
    const leaf =
      lazy.DownloadPaths.sanitize(name || `download${ext || ""}`, { compressWhitespaces: true }) ||
      "download";
    const file = new lazy.FileUtils.File(PathUtils.join(dir, leaf));
    const target = lazy.DownloadPaths.createNiceUniqueFile(file);
    if (lengths.size > 64) lengths.clear();
    lengths.set(target.path, Number(launcher.contentLength));
    launcher.saveDestinationAvailable(target);
  } catch (e) {
    console.error("vimma: agent download has no place", e);
    launcher.saveDestinationAvailable(null);
  }
}

/**
 * Wraps Firefox's download dialog, constructing upstream's class
 * (toolkit/mozapps/downloads/components.conf) directly: Firefox 158 removed
 * nsIComponentManager.getClassObject, and script cannot create an instance by CID once the
 * contract points at our factory.
 */
function wrapDialog() {
  const registrar = Components.manager.QueryInterface(Ci.nsIComponentRegistrar);
  const factory = {
    QueryInterface: ChromeUtils.generateQI(["nsIFactory"]),
    createInstance(iid: nsIJSIID<unknown>): unknown {
      const inner = new lazy.nsUnknownContentTypeDialog();
      const dialog = {
        QueryInterface: ChromeUtils.generateQI(["nsIHelperAppLauncherDialog"]),
        show(launcher: nsIHelperAppLauncher, context: unknown, reason: number) {
          if (!fromAgentTab(launcher)) return inner.show(launcher, context, reason);
          return launcher.promptForSaveDestination();
        },
        promptForSaveToFileAsync(
          launcher: nsIHelperAppLauncher,
          context: unknown,
          name: string,
          ext: string,
          force: boolean,
        ) {
          if (!fromAgentTab(launcher)) {
            return inner.promptForSaveToFileAsync(launcher, context, name, ext, force);
          }
          saveToQuarantine(launcher, name, ext);
          return undefined;
        },
      };
      return dialog.QueryInterface(iid);
    },
  };
  registrar.registerFactory(DIALOG_CID, "Vimma: agent downloads", DIALOG_CONTRACT, factory);
}

/**
 * The finished downloads list's entry for a file Vimma wrote itself: a download that already
 * succeeded, as a restored session's are (DownloadCore.sys.mjs, kPlainSerializableDownloadProperties),
 * so no saver runs and none of the integration hooks above see it. Its path is in the
 * quarantine and its source a urn:uuid, so isAgentDownload marks it and launchDownload refuses to
 * open it, in history after a restart too, whose entry keeps both.
 */
async function listSaved(path: string, bytes: number, type: string) {
  const download = await lazy.Downloads.createDownload({
    // An inert source: "go to the download's page" or "copy its link" in any list must not
    // open or hand on the file's own address (the review of agent-export Delivery 2). A urn:uuid
    // names the save and locates nothing (RFC 9562), and is its own key in history.
    source: { url: `${SAVE_SOURCE}${Services.uuid.generateUUID().toString().slice(1, -1)}` },
    target: { path },
    succeeded: true,
    totalBytes: bytes,
    contentType: type,
    startTime: new Date(),
  });
  neutralise(download);
  await download.refresh();
  const list = await lazy.Downloads.getList(lazy.Downloads.PUBLIC);
  await list.add(download);
  await keepInHistory(download);
}

/**
 * A file to save: a `vimma_save` or `save_as` text, or a saved screenshot's PNG bytes
 * (agent-browser-parity P19), with its name as checked, its size in bytes and its type.
 */
type SaveFile = { name: string; bytes: number; type: string } & (
  { text: string } | { data: Uint8Array }
);

/** The temporary name a save is written under until its checks pass: hidden, never a save's. */
const savePart = () => `.vimma-save-${Services.uuid.generateUUID().toString().slice(1, 9)}.part`;

/**
 * Write a `vimma_save` file, or a saved screenshot (agent-browser-parity P19), after its yes or
 * under the grant (docs/specs/agent-export.md behaviours 8, 9 and 11; agent-one-question row 25;
 * security.md M75): into the quarantine folder asked about, as a hidden `.part` made with an
 * exclusive create and chmod 0600, through M13's checks of its bytes and ClamAV as a download's
 * `.part` (a dangerous file is refused and deleted, never allowed by a key), then moved to the
 * first free name of `prices.csv`, `prices (1).csv`, … without replacing a file, and listed as
 * a finished agent download. Throws, with the file deleted, on any refusal.
 * @param file as checked
 * @param where `dir`: the folder the question, or the grant's call, named
 */
async function writeSave(
  file: SaveFile,
  { dir }: { dir: string },
): Promise<{ saved: string; scan: Tracked["scan"] }> {
  try {
    return await writeChecked(file, dir);
  } catch (e) {
    if (e instanceof SaveRefused) throw e;
    // A failure of the disk (full, a name too long for it, permissions): fixed words, since an
    // IOUtils message carries the folder's path, which the model must not be sent.
    console.error("vimma: a vimma_save file could not be written", e);
    throw new SaveRefused("the file could not be written");
  }
}

/**
 * writeSave's steps; any error but a SaveRefused is the disk's.
 */
async function writeChecked(
  file: SaveFile,
  dir: string,
): Promise<{ saved: string; scan: Tracked["scan"] }> {
  const refuse = (why: string) => {
    throw new SaveRefused(why);
  };
  const problem = await checkFolder();
  if (problem) refuse(`the agent download folder is not usable: ${problem}`);
  if (quarantineDir() !== dir) refuse("[mcp] download_dir changed before the file was written");
  const bytes = "data" in file ? file.data : new TextEncoder().encode(file.text);
  const part = PathUtils.join(dir, savePart());
  // An exclusive create (O_EXCL): a file already at that name, or a link put there, is never
  // written to.
  await IOUtils.write(part, bytes, { mode: "create" });
  try {
    await IOUtils.setPermissions(part, 0o600, false);
    if (((await IOUtils.stat(part)).permissions & 0o777) !== 0o600) refuse("its mode is not 0600");
    const danger = await contentDanger(part);
    if (danger) refuse(`${danger.text}, not allowed`);
    let scanState: Tracked["scan"] = "none";
    const scanned = await scan(part);
    if (scanned) {
      const { verdict, stale } = scanned;
      if (verdict.kind === "infected") refuse(`ClamAV found ${verdict.signature}`);
      // Kept without a question, as a download is (agent-one-question row 16): the notice says
      // what ClamAV could not do.
      scanState =
        verdict.kind === "partial" || verdict.kind === "error"
          ? verdict.kind
          : stale
            ? "stale"
            : "clean";
    }
    // The checked bytes under the first free name, again with an exclusive create: a rename
    // would replace a file, a dangling link or a folder that took the name after a check.
    for (let n = 0; n < 10_000; n++) {
      const name = saveCandidate(file.name, n);
      const target = PathUtils.join(dir, name);
      if (await IOUtils.exists(target)) continue;
      try {
        await IOUtils.write(target, bytes, { mode: "create" });
      } catch (e) {
        if ((e as { name?: unknown } | null)?.name === "NoModificationAllowedError") continue;
        // Any other error came after the exclusive open made the file, so it is ours: a part
        // written under the real name is not left behind.
        await IOUtils.remove(target, { ignoreAbsent: true }).catch(() => {});
        throw e;
      }
      try {
        await IOUtils.setPermissions(target, 0o600, false);
      } catch (e) {
        await IOUtils.remove(target, { ignoreAbsent: true }).catch(() => {});
        throw e;
      }
      await listSaved(target, file.bytes, file.type).catch((e) =>
        console.error("vimma: a saved file is not in the downloads list", e),
      );
      return { saved: name, scan: scanState };
    }
    return refuse("every name for it is in use");
  } finally {
    await IOUtils.remove(part, { ignoreAbsent: true }).catch(() => {});
  }
}

/**
 * Each connection's saves (`agent-save`, `save_as` on `agent-api-call` and on `agent-screenshot`),
 * at most SAVE_RATE a minute and SAVES_PER_CONNECTION in all, counted before anything is checked
 * or asked, whether then answered yes or no (docs/specs/agent-export.md behaviour 12): one count
 * for every kind of agent file, so that none raises save questions at another tool's rate.
 */
const saveRate = new CallRate(SAVE_RATE);
/** each connection's saves so far */
const saveCounts: Map<ConnId, number> = new Map();

/**
 * Counts one save of `conn` against SAVE_RATE and SAVES_PER_CONNECTION (agent-export behaviour
 * 12), before anything is checked, asked or sent, whether then answered yes or no; a `save_as`
 * counts as a vimma_save does, so that a granted agent cannot raise save questions, each holding
 * a file's text, at the read rate (the review of Delivery 3), or a screenshot's image at the
 * screenshot rate (agent-browser-parity P19). Throws `busy` over either.
 * @param name  the name asked for
 * @param rateDenied  agent-commands.mts's `busy` refusal of a rate
 */
function takeSave(
  conn: ConnId,
  name: unknown,
  rateDenied: (rate: CallRate, conn: ConnId, calls: string) => Error,
) {
  const named = { name, detail: `"${name}"` };
  if (!saveRate.take(conn, Date.now())) {
    AgentGate.note(conn, SAVE_TOOL, named, "busy");
    throw rateDenied(saveRate, conn, "saves (vimma_save, save_as)");
  }
  const made = saveCounts.get(conn) ?? 0;
  if (made >= SAVES_PER_CONNECTION) {
    AgentGate.note(conn, SAVE_TOOL, named, "busy");
    throw new AgentError(
      "denied",
      `this agent has saved ${SAVES_PER_CONNECTION} files, the most one connection may`,
      "busy",
    );
  }
  saveCounts.set(conn, made + 1);
}

/**
 * The agent download folder a save writes to, checked now (M12), or the refusal M12 gives,
 * said and logged as a vimma_save's is (docs/specs/agent-export.md behaviour 8).
 * @param name  the name asked for
 */
async function saveFolderOrRefuse(conn: ConnId, name: string) {
  const folder = await AgentDownloads.saveFolder();
  if (!folder.problem) return folder;
  const why = `the agent download folder ${folder.shown} is not usable (${folder.problem}): tell the user`;
  AgentGate.note(conn, SAVE_TOOL, { name, detail: `"${name}"` }, "failed");
  AgentGate.notify(`refused saving "${name}": ${why}`);
  throw new AgentError("failed", why);
}

/** A save refused after its yes; the message says why, and the file is gone. */
class SaveRefused extends Error {}

export const AgentDownloads = {
  /**
   * Test-only: the clamscan candidates in place of CLAM_PATHS; `clamd`, clamdscan's in place
   * of CLAMD_PATHS and the config in place of CLAMD_CONF (no clamd without it); `trusted` skips
   * the ownership and write checks and the socket's (a test's fakes are the user's own).
   */
  _clamForTests: null as {
    paths: string[];
    trusted?: boolean;
    clamd?: { paths: string[]; conf: string };
  } | null,

  /**
   * Test-only: forgets the folder's last check and the system downloads folder, so that a test
   * that moved the directory service's folders leaves none of them to the tests after it.
   */
  _forgetFolderForTests() {
    folder = null;
    downloadsFolder = null;
  },

  /** Test-only: `socketOwner`. */
  _socketOwnerForTests(path: string) {
    const s = socketOwner(path);
    return s && { isSocket: s.isSocket, uid: s.uid };
  },

  /**
   * A file's owner's uid and its permission bits (with the sticky bit, which IOUtils.stat drops),
   * symlinks not followed, or null when they cannot be read: an agent CLI's program and every
   * folder above it must be the user's or root's (docs/specs/builtin-agent-cli.md C4), and this
   * is the one place Vimma reads an owner (security.md C2).
   */
  ownerAndMode(path: string): { uid: number; mode: number; isLink: boolean } | null {
    const s = socketOwner(path);
    return s ? { uid: s.uid, mode: s.mode, isLink: s.isLink } : null;
  },

  readLink,

  /**
   * Whether a download is an agent download (M11): the downloads picker refuses to open, retry,
   * unblock or follow one with the same test `launchDownload` uses (docs/specs/downloads.md,
   * decision 8).
   */
  isAgentDownload,

  /** Once per app (AgentPages.init): the hooks stay for the session. */
  init() {
    if (initialised) return;
    initialised = true;
    // In the profile, private: where an agent tab's bytes go until the quarantine is checked
    // (overrideDir), made before any tab can download.
    IOUtils.makeDirectory(refusedDir(), {
      createAncestors: true,
      ignoreExisting: true,
      permissions: 0o700,
    }).catch(console.error);
    lazy.Integration.downloads.register(downloadOverride);
    try {
      wrapDialog();
    } catch (e) {
      console.error("vimma agent downloads: the download dialog is not wrapped", e);
    }
    lazy.Downloads.getList(lazy.Downloads.ALL)
      .then((list) => list.addView(capView))
      .catch(console.error);
  },

  /** The folder agent tabs download into (AgentPages sets it on each tab). */
  overrideDir,

  /**
   * The folder a `vimma_save` writes to, checked now (M12): its path, how a question shows it,
   * and why it cannot be used, or null.
   */
  async saveFolder(): Promise<{ dir: string; shown: string; problem: string | null }> {
    const problem = await checkFolder();
    const dir = quarantineDir();
    return { dir, shown: displayDir(dir, home()), problem };
  },

  /**
   * The name a save of `name` would get now in `dir`: the first of `prices.csv`,
   * `prices (1).csv`, … not in use. The question shows it; the write takes the first free one
   * again, so a file made meanwhile is still never replaced.
   */
  async freeSaveName(dir: string, name: string) {
    for (let n = 0; n < 10_000; n++) {
      const candidate = saveCandidate(name, n);
      if (!(await IOUtils.exists(PathUtils.join(dir, candidate)))) return candidate;
    }
    return name;
  },

  writeSave,

  SaveRefused,

  takeSave,

  saveFolderOrRefuse,

  /** A connection closed: its save counts and its downloads' outcomes go (agent-commands.mts). */
  forgetSaves(conn: ConnId) {
    saveRate.forget(conn);
    saveCounts.delete(conn);
    reports.delete(conn);
  },

  /**
   * Check (and make) the quarantine folder now, when `[mcp]` changes (startup's call comes
   * before config.toml is read): only once config.toml has been read, and only while agents are
   * on (#1984). A user who never turns agents on gets no folder; a tab of the agent workspace
   * (checkForTab) and an agent download or save check it first all the same (admit,
   * saveToQuarantine, saveFolder).
   */
  async ensureQuarantine(): Promise<void> {
    if (!McpHost.config || !McpHost.state.enabled) return;
    await checkFolder().catch((e) => console.error("vimma: quarantine", e));
  },

  /**
   * A tab of the agent workspace is attached (AgentPages): once config.toml has been read, the
   * folder is checked now unless it was for the folder in force, so that the tab's first
   * download goes into it, even one opened without the dialog. True when a check ran and the
   * tabs' folders should be set again. With agents off, this is what makes the folder: an agent
   * tab is the first agent use.
   */
  checkForTab(): Promise<boolean> {
    if (!McpHost.config || folder?.dir === quarantineDir()) return Promise.resolve(false);
    tabCheck ??= checkFolder()
      .then(() => folder?.dir === quarantineDir())
      .catch((e) => {
        console.error("vimma: quarantine", e);
        return false;
      })
      .finally(() => {
        tabCheck = null;
      });
    return tabCheck;
  },

  /**
   * An agent connection started loading `url` in this tab (agent-open): a download of that load,
   * soon after, is that connection's, and its grant covers it.
   */
  openedBy(browser: Element, conn: string | number, url: string) {
    openers.set(browser, { conn, url, at: Date.now() });
  },

  /** The tab showed a page: what it downloads from now on is the page's (security.md M11). */
  committed(browser: Element) {
    openers.delete(browser);
  },

  /**
   * An agent connection's step acts in this tab now (security.md M120): under its grant, the
   * first download that starts there within STEP_DOWNLOAD_MS is that connection's. Returns the
   * step for `stepDone`, or null without a grant.
   */
  stepped(browser: Element, conn: ConnId): object | null {
    if (!AgentGate.grants().some((g) => g.conn === conn)) return null;
    const step = { conn, at: Date.now(), used: false };
    steps.set(browser, step);
    return step;
  },

  /**
   * The step has ended: its time counts from now, so that a server that answers after a slow
   * step still has its window, unless it already had its download or a later step replaced it.
   */
  stepDone(browser: Element, step: object | null) {
    const now = steps.get(browser);
    if (step && now === step && !now.used) now.at = Date.now();
  },

  /**
   * What became of `conn`'s downloads since its last result (security.md M120), once none that
   * started since `since` (the step's own) is still asked or downloading, or after `waitMs`:
   * each name, and its outcome in Vimma's words. A download not done by then is said as such
   * now, and again once it is; an earlier download still running does not hold the step.
   */
  async told(
    conn: ConnId,
    waitMs: number = 0,
    since: number = Infinity,
  ): Promise<{ name: string; outcome: string }[]> {
    const until = Date.now() + Math.min(waitMs, REPORT_WAIT_MS);
    const waiting = () => (reports.get(conn) ?? []).some((r) => r.at >= since && pending(r));
    while (waiting() && Date.now() < until) {
      await new Promise((r) => lazy.setTimeout(r, 50));
    }
    const list = reports.get(conn);
    if (!list?.length) return [];
    const out = [];
    for (const report of list) {
      const outcome = downloadOutcome(report.fate);
      if (outcome !== report.told) out.push({ name: report.name, outcome });
      report.told = outcome;
    }
    const left = list.filter(pending);
    if (left.length) reports.set(conn, left);
    else reports.delete(conn);
    return out;
  },
};
