/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Vimma's update check (spec: docs/specs/m6a-updater.md, delivery 1). Every 12 hours it fetches
// the signed manifest from updates.vimma.dev, verifies it against the keys pinned in this build
// (core/update-keys.mjs) and tells the status bar and about:vimma whether a newer Vimma exists;
// `:update` checks at once, and a start checks a few seconds after the first window is ready
// when the last good check is older than the interval (docs/specs/update-notices.md). Only the
// AppImage installs anything: it downloads the offered AppImage next to itself, checks it against
// the signed manifest and renames it over its own file (spec §3, decision 19); every other
// install is told how to update. The request is anonymous (no cookies, no cache) and its URL may
// carry only the platform and the update channel. A host that does not answer is logged and
// otherwise quiet; a manifest that fails verification is refused and, three times in a row,
// shown. Pure rules live in core/updates.mjs.
//
// A tarball with Firefox's updater (a VIMMA_UPDATES=1 build, sub-PR 3) is checked by Firefox's
// own timer and downloads and stages its MAR as Firefox does. UpdateService-sys-mjs.patch calls
// beforeCheck before that check's request goes out and verify before Firefox parses the answer,
// so the same rules decide, and a manifest that fails them never reaches Firefox's update
// parser (#parseUpdates) or its choice of an update. The
// MAR's download goes without cookies (decision 1). Vimma's own fetch then stays off for it.

import {
  HOMEBREW_CASKROOM,
  MAX_RESPONSE_BYTES,
  appBundleOf,
  installTypeFrom,
  judgeManifest,
  OFF_NOTICE_MS,
  offNotice,
  OMARCHY_UPDATE_FILE,
  parseManifest,
  REPOSITORY_FILES,
  savedKey,
  savedOffer,
  savedSerial,
  staleDays,
  updateNotice,
  updateSteps,
  updaterBlock,
  updateVersionLine,
  updatesEnabled,
  verifyManifest,
} from "../core/updates.mjs";
import { UPDATE_KEYS } from "../core/update-keys.mjs";
import {
  appImagePlan,
  downloadProblem,
  ownAppImage,
  stagedSteps,
} from "../core/appimage-update.mjs";
import { appImageRetryAt, checkDue, savedTries, triesAfter } from "../core/update-notices.mjs";
// The control socket's `state.update` names the same outcomes (m6a-updater, decision 41).
import { UPDATE_OUTCOMES as OUTCOMES } from "../core/control.mjs";

import type {
  InstallType,
  Offer,
  PinnedKey,
  Repositories,
  UpdateNotice,
} from "../core/updates.mjs";
import type { Replacement, Stage } from "../core/update-notices.mjs";

type LazyName =
  | "AppConstants"
  | "clearInterval"
  | "clearTimeout"
  | "NetUtil"
  | "setInterval"
  | "setTimeout"
  | "UpdateUtils";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  AppConstants: "resource://gre/modules/AppConstants.sys.mjs",
  UpdateUtils: "resource://gre/modules/UpdateUtils.sys.mjs",
  clearInterval: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setInterval: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

export const ENABLED_PREF = "vimma.update.enabled";
const URL_PREF = "vimma.update.url";
/** The highest manifest serial this profile accepted (spec §4 rule 3). */
const SERIAL_PREF = "vimma.update.serial";
/** The last check and its result, as JSON, so an offer shows again after a restart. */
const LAST_PREF = "vimma.update.last";
/** The AppImage's failed downloads of one offer, across restarts (core AppImageTries). */
const TRIES_PREF = "vimma.update.appImageTries";
/** Firefox's update interval, in seconds (decision 13: 43200 in Vimma's branding). */
const INTERVAL_PREF = "app.update.interval";
/** Test-only, honoured only in automation: extra pinned keys, and the install type. */
const TEST_KEYS_PREF = "vimma.update.testKeys";
const TEST_TYPE_PREF = "vimma.update.installType";
/**
 * Test-only, honoured only in automation: a directory standing in for `/` (REPOSITORY_FILES,
 * OMARCHY_UPDATE_FILE).
 */
const TEST_REPO_ROOT_PREF = "vimma.update.testRepoRoot";
/**
 * After the first window's delayed startup (`browser-delayed-startup-finished`): late enough not
 * to compete with session restore, early enough that a due check is not hours away.
 */
const STARTUP_CHECK_MS = 5_000;
/** How often the timer asks whether a check is due. */
const POLL_MS = 3_600_000;
const FETCH_TIMEOUT_MS = 30_000;
/** An AppImage download that receives nothing for this long is given up (and tried again at
 * the next check); a slow link that keeps receiving is never cut off. */
const STALL_MS = 60_000;
/** The download is written, and the file hashed, in pieces of about this size. */
const WRITE_CHUNK = 1024 * 1024;
/** No download takes longer, however slow the link (an AppImage is about 110 MB). */
const DOWNLOAD_MAX_MS = 6 * 3_600_000;
/**
 * A download under way writes its part file at least this often, however slow the link, so that
 * an older file is known to be a killed run's.
 */
const PART_WRITE_MS = 30_000;
/**
 * A part file untouched this long is a leftover of a run that was killed mid-download: a download
 * in progress receives data at least every STALL_MS and writes it within PART_WRITE_MS of the
 * last write, and hashing the finished file (seconds) does not take this long either.
 */
const STALE_PART_MS = 5 * 60_000;
/** The only placeholders the URL may use: nothing that identifies an install or a person. */
const ALLOWED_PLACEHOLDERS = new Set(["BUILD_TARGET", "CHANNEL"]);
const MARKER = "is-packaged-app";
/** Firefox's updater says what it did with an update through these (UpdateService.sys.mjs). */
const UPDATER_TOPICS = [
  "update-downloading",
  "update-downloaded",
  "update-staged",
  "update-swap",
  "update-error",
];
/** The redirects a MAR download may take before its URLs stop being learnt (decision 1). */
const MAX_MAR_URLS = 8;

/**
 * `never`: no check yet; `current`: up to date; `offer`: a newer build exists; `unreachable`:
 * the host did not answer usably; `refused`: a manifest failed verification; `off`: checks are
 * off; `source`: a source build, which never checks.
 */
export type Outcome = "never" | "current" | "offer" | "unreachable" | "refused" | "off" | "source";
export type UpdateState = {
  /** ms since the epoch, of the last attempt */
  checkedAt: number | null;
  /** of the last check that got a verified answer */
  okAt: number | null;
  outcome: Outcome;
  /** why it was unreachable or refused */
  reason: string | null;
  offer: Offer | null;
  /** of the last manifest accepted */
  serial: string | null;
  /** that signed it */
  key: { id: string; slot: string } | null;
  /** refused manifests in a row */
  refusals: number;
};

const fresh = (): UpdateState => ({
  checkedAt: null,
  okAt: null,
  outcome: "never",
  reason: null,
  offer: null,
  serial: null,
  key: null,
  refusals: 0,
});

let state: UpdateState = fresh();
/**
 * config.toml's `[updates] check` cannot be read (decision 31) and only the defaults stand in for
 * the file: no check but `:update` until it can be.
 */
let held = false;
/** `[updates] check` of the config in force; null before config.toml is read. */
let configCheck = null as boolean | null;
/**
 * Resolves at the first configure: ConfigHost tells this module once a window is up
 * (docs/specs/startup-lazy-modules.md, decision 6.7), and `:update` may come before.
 */
let configKnown: Promise<void>;
let releaseConfig: () => void;
function awaitConfig() {
  configKnown = new Promise((resolve) => {
    releaseConfig = resolve;
  });
}
awaitConfig();
let running: Promise<UpdateState> | null = null;
/** The install type once installInfo has run; until then no notice can be due anyway. */
let knownType = null as InstallType | null;
/** The install, once known. */
let knownWhere: Install | null = null;
export type Install = {
  type: InstallType;
  /** the GRE directory */
  installDir: string;
  /** `$APPIMAGE` */
  appImage: string | null;
  /** `$APPDIR` */
  appDir: string | null;
  /** the `is-packaged-app` file's text */
  marker: string | null;
  /** a test set the install type */
  forced: boolean;
};
let install: Promise<Install> | null = null;
/**
 * The AppImage's own replacement (decision 19), for this process only: after a restart the new
 * build runs and the offer is gone. `reason` says why the last attempt failed, `retry` whether
 * the hourly timer tries again (core appImageRetryAt).
 */
let replacement: Replacement & { reason: string | null } = {
  stage: "none",
  buildId: null,
  reason: null,
  retry: false,
};
/**
 * The build ID of the offer the last check in this process verified. Only such an offer is
 * installed: one restored from the pref `vimma.update.last`, which anyone can edit, waits for a
 * check (docs/security/16-update-check.md UP10).
 */
let verifiedBuildId = null as string | null;
/** The build ID the replacement under way is for. */
let replacingFor = null as string | null;
/** The replacement under way, and the promise that resolves once its stage is known. */
let replacing = null as Promise<void> | null;
let replacingDecided = Promise.resolve() as Promise<void>;
const listeners: Set<() => void> = new Set();
let started = false;
let firstTimer: number | null = null;
let firstWindow: ((subject: unknown, topic: string) => void) | null = null;
let pollTimer: number | null = null;
/** The one check timed for when the last attempt's CHECK_RETRY_MS ends (core appImageRetryAt). */
let retryTimer: number | null = null;
let retryAt = null as number | null;
/** quit-application came: no timer is set after it. */
let quitting = false;
/** Firefox's updater as this module uses it; a test replaces it (automation only). */
let firefoxForTest = null as FirefoxUpdater | null;
/** The check `:update` started through Firefox's updater: it runs while checks are held. */
let askedCheck = false;
/**
 * The verified offer's MAR URL and the URLs its download was redirected to: requests to them from
 * chrome with no browsing context go without cookies (decision 1).
 */
let marUrls: Set<string> = new Set();
/** When this session's `updates: off` notice started (decision 38), and its end's redraw. */
let offSince = null as number | null;
let offTimer: number | null = null;

function inAutomation() {
  return Cu.isInAutomation === true;
}

/** The directory standing in for `/` in a test, read only in automation; "" otherwise. */
function testRepoRoot() {
  return inAutomation() ? Services.prefs.getStringPref(TEST_REPO_ROOT_PREF, "") : "";
}

function notify() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error("vimma: update listener failed", e);
    }
  }
}

/**
 * Why checks are off, for about:vimma: the pref first, because it stops `:update` too, so a
 * hold must not claim that `:update` still checks.
 */
function offFrom() {
  if (!Services.prefs.getBoolPref(ENABLED_PREF, true)) return "pref";
  return held ? "config-errors" : configCheck === false ? "config" : "pref";
}

/** @param options  asked: the user typed `:update` */
function enabled({ asked = false }: { asked?: boolean } = {}) {
  return updatesEnabled({
    pref: Services.prefs.getBoolPref(ENABLED_PREF, true),
    config: configCheck === null ? null : { check: configCheck },
    held,
    asked,
  });
}

/** Where the install lives, and how it was installed (spec §3). */
function installInfo() {
  install ??= detectInstall().then((where) => {
    const first = knownType === null;
    knownType = where.type;
    knownWhere = where;
    // The status bar and the notices wait for the install type: tell them it is known.
    if (first) notify();
    return where;
  });
  return install;
}

async function detectInstall(): Promise<Install> {
  const gre = Services.dirsvc.get("GreD", Ci.nsIFile).path;
  const appImage = Services.env.get("APPIMAGE") || null;
  const appDir = Services.env.get("APPDIR") || null;
  const forced = inAutomation() ? Services.prefs.getStringPref(TEST_TYPE_PREF, "") : "";
  if (forced) {
    const type = forced as InstallType;
    return { type, installDir: gre, appImage, appDir, marker: null, forced: true };
  }
  // A build run from its objdir has no omni.ja: the chrome files are loose links into the
  // source tree. Every packaged build (tarball, AppImage, .deb, AUR, the .dmg) has one.
  const packaged = await IOUtils.exists(PathUtils.join(gre, "omni.ja"));
  const marker = await IOUtils.readUTF8(PathUtils.join(gre, MARKER)).catch(() => null);
  const platform = lazy.AppConstants.platform;
  // On macOS GreD is Vimma.app/Contents/Resources; the cask is the app it installs beside its
  // Caskroom folder (spec macos-homebrew, decision 8). Nothing is written into the bundle.
  const mac = platform === "macosx";
  const appPath = mac ? appBundleOf(gre) : null;
  const caskroom = mac ? await IOUtils.exists(HOMEBREW_CASKROOM).catch(() => false) : false;
  const type = installTypeFrom({ packaged, marker, platform, appPath, caskroom });
  return { type, installDir: gre, appImage, appDir, marker, forced: false };
}

/**
 * Which package repositories are set up (spec package-repositories, decision 18), for a `.deb`
 * or `.rpm` only: whether each fixed file exists, never what it holds. Read at each look, so a
 * repository set up while Vimma runs counts at the next `:update`.
 */
async function repositories(type: InstallType): Promise<Repositories> {
  if (type !== "deb" && type !== "rpm") return {};
  const root = testRepoRoot();
  const exists = (path: string) => IOUtils.exists(`${root}${path}`).catch(() => false);
  const [apt, dnf, zypper] = await Promise.all([
    exists(REPOSITORY_FILES.apt),
    exists(REPOSITORY_FILES.dnf),
    exists(REPOSITORY_FILES.zypper),
  ]);
  return { apt, dnf, zypper };
}

/**
 * Whether the pacman package runs on Omarchy (#1550): whether OMARCHY_UPDATE_FILE exists, never
 * what it holds. Read at each look, like the repository files, and under the same test root.
 */
async function onOmarchy(type: InstallType): Promise<boolean> {
  if (type !== "pacman") return false;
  const root = testRepoRoot();
  return IOUtils.exists(`${root}${OMARCHY_UPDATE_FILE}`).catch(() => false);
}

function pinnedKeys(): PinnedKey[] {
  const keys: PinnedKey[] = [...UPDATE_KEYS];
  if (inAutomation()) {
    try {
      keys.push(...JSON.parse(Services.prefs.getStringPref(TEST_KEYS_PREF, "[]")));
    } catch (e) {
      console.error("vimma: vimma.update.testKeys is not JSON", e);
    }
  }
  return keys;
}

function target() {
  return `${Services.appinfo.OS}_${lazy.UpdateUtils.ABI}`;
}

function channel() {
  return lazy.UpdateUtils.UpdateChannel;
}

/**
 * The manifest URL from the pref, with only %BUILD_TARGET% and %CHANNEL% filled in; any other
 * placeholder, or a scheme other than https (http on a test host in automation), is refused.
 */
function manifestUrl(): string {
  const template = Services.prefs.getStringPref(URL_PREF, "");
  const url = template.replace(/%(\w+)%/g, (_whole, name) => {
    if (!ALLOWED_PLACEHOLDERS.has(name)) {
      throw new Error(`${URL_PREF} may not use %${name}%`);
    }
    return encodeURIComponent(name === "CHANNEL" ? channel() : target());
  });
  const scheme = url.split(":", 1)[0];
  if (scheme !== "https" && !(scheme === "http" && inAutomation())) {
    throw new Error(`${URL_PREF} is not an https URL`);
  }
  return url;
}

/** Firefox's updater, as far as this module uses it. */
export type FirefoxUpdater = {
  /** built in (MOZ_UPDATER) and not turned off (a policy, tests) */
  usable: boolean;
  /** Vimma can write the install directory (Behaviour 2) */
  canApply: boolean;
  /** how far it got with that build */
  stage: (buildId: string) => Stage;
  /**
   * a download is under way or an update is in place: Firefox checks no further until it is
   * applied
   */
  busy: boolean;
  /**
   * checks now, and downloads what it offers as Firefox's own background check does; `asked`:
   * `:update`, which runs while checks are held
   */
  check: (asked: boolean) => Promise<unknown>;
};

/**
 * One of Firefox's updater's classes, which only a build with MOZ_UPDATER has: callers check
 * `has` in firefox() first.
 */
function updaterClass(name: "service" | "manager" | "checker") {
  const contract = `@mozilla.org/updates/update-${name};1` as const;
  const found = Cc[contract];
  if (!found) throw new Error(`${contract} is missing: a build without MOZ_UPDATER`);
  return found;
}

function firefox(): FirefoxUpdater {
  if (firefoxForTest && inAutomation()) return firefoxForTest;
  const has = !!lazy.AppConstants.MOZ_UPDATER && "@mozilla.org/updates/update-service;1" in Cc;
  const aus = () => updaterClass("service").getService(Ci.nsIApplicationUpdateService);
  // The update manager's own getters are async; its internal ones are what Firefox's update
  // service reads synchronously (UpdateService.sys.mjs, lazy.UM.internal).
  const um = () => updaterClass("manager").getService(Ci.nsIUpdateManager).internal;
  const AUS = Ci.nsIApplicationUpdateService;
  return {
    get usable() {
      return has && !aus().disabled;
    },
    get canApply() {
      return has && aus().canUsuallyApplyUpdates;
    },
    stage(buildId) {
      if (!has) return "none";
      const state = aus().currentState;
      const ready = um().readyUpdate;
      if (ready?.buildID === buildId && state === AUS.STATE_PENDING) return "staged";
      const busy = [AUS.STATE_DOWNLOADING, AUS.STATE_STAGING, AUS.STATE_SWAP].includes(state);
      return busy && (ready ?? um().downloadingUpdate)?.buildID === buildId ? "pending" : "none";
    },
    get busy() {
      if (!has) return false;
      // The update manager's downloading update, not the service's isDownloading: that getter
      // is not in nsIApplicationUpdateService.idl, so XPConnect's wrapper reads it as undefined.
      // Nor the state: it stays STATE_PENDING while a second update downloads.
      return (
        !!um().downloadingUpdate || aus().currentState === AUS.STATE_STAGING || !!um().readyUpdate
      );
    },
    async check(asked) {
      const checker = updaterClass("checker").getService(Ci.nsIUpdateChecker);
      // allowCheck runs inside checkForUpdates, synchronously: only this check is the one asked
      // for, not a timer's check that starts while its answer is awaited.
      askedCheck = asked;
      let check;
      try {
        check = checker.checkForUpdates(Ci.nsIUpdateChecker.FOREGROUND_CHECK);
      } finally {
        askedCheck = false;
      }
      const result = await check.result;
      await aus().onCheckComplete(result);
      return result;
    },
  };
}

/** This install is a tarball that Firefox's updater checks and updates (spec §3). */
function firefoxMode() {
  return knownType === "tarball" && firefox().usable;
}

function save() {
  try {
    Services.prefs.setStringPref(LAST_PREF, JSON.stringify(state));
  } catch (e) {
    console.error("vimma: update state not saved", e);
  }
}

/** Vimma's version of the running build (version_display.txt). */
function runningVersion() {
  return lazy.AppConstants.MOZ_APP_VERSION_DISPLAY;
}

/**
 * The running build is newer than or equal to `offer` (it was installed since), or is the Vimma
 * version it offers: as judgeManifest, a build never offers its own version (#563).
 */
function alreadyHave(offer: Offer) {
  if (offer.displayVersion === runningVersion()) return true;
  const order = Services.vc.compare(offer.appVersion, Services.appinfo.version);
  return order < 0 || (order === 0 && BigInt(offer.buildId) <= BigInt(Services.appinfo.appBuildID));
}

/**
 * The saved result, if it still holds: a pref anyone can edit, so anything malformed is dropped
 * rather than trusted, and an offer the running build already has is dropped too.
 */
function load() {
  state = fresh();
  try {
    const saved = JSON.parse(Services.prefs.getStringPref(LAST_PREF, "null"));
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    // Each field must be a string of the manifest's own form, never an array whose text matches
    // (#1237); a malformed offer is dropped whole.
    const offer = savedOffer(saved.offer);
    const checkedAt = Number.isFinite(saved.checkedAt) ? saved.checkedAt : null;
    const outcome = OUTCOMES.includes(saved.outcome) ? saved.outcome : "never";
    state = {
      ...fresh(),
      checkedAt,
      // A result saved before okAt existed: its check counts if it got an answer.
      okAt: Number.isFinite(saved.okAt)
        ? saved.okAt
        : outcome === "current" || outcome === "offer"
          ? checkedAt
          : null,
      outcome,
      reason: typeof saved.reason === "string" ? saved.reason : null,
      offer: offer && !alreadyHave(offer) ? offer : null,
      serial: savedSerial(saved.serial),
      key: savedKey(saved.key),
      refusals: Number.isInteger(saved.refusals) ? saved.refusals : 0,
    };
    if (state.outcome === "offer" && !state.offer) state.outcome = "current";
  } catch {
    state = fresh();
  }
}

/**
 * Ends a check: logs what went wrong, keeps the result, tells the status bars.
 */
function finish(next: Partial<UpdateState>) {
  const now = Date.now();
  const answered = next.outcome === "current" || next.outcome === "offer";
  state = { ...state, ...next, checkedAt: now, okAt: answered ? now : state.okAt };
  if (state.outcome === "unreachable" || state.outcome === "refused") {
    console.warn(`vimma: update check ${state.outcome}: ${state.reason}`);
  }
  save();
  notify();
  return state;
}

const TOO_LARGE = "manifest: the response is larger than 256 KiB";

/**
 * The response body as text, or null past MAX_RESPONSE_BYTES (decision 32). The cap counts the
 * bytes fetch hands over, which are already decompressed, so a gzip or brotli bomb stops there
 * too; the rest is never read.
 */
async function readCapped(response: Response, abort: AbortController): Promise<string | null> {
  const length = Number(response.headers.get("Content-Length") ?? "0");
  if (length > MAX_RESPONSE_BYTES) {
    abort.abort();
    return null;
  }
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      abort.abort();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/** @param asked  a check typed in person (`:update`) */
async function runCheck(asked: boolean) {
  const where = await installInfo();
  if (!enabled({ asked })) return finish({ outcome: "off", reason: null, offer: null });
  if (where.type === "source") return finish({ outcome: "source", reason: null, offer: null });
  let text: string;
  // AbortSignal.timeout needs a window; a system module has none.
  const abort = new AbortController();
  const timer = lazy.setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(manifestUrl(), {
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      // A static manifest never moves: a redirect to http or another host is refused (decision 30).
      redirect: "error",
      // Necko adds the profile's languages; an empty value says nothing about the user.
      headers: { "Accept-Language": "" },
      signal: abort.signal,
    });
    if (!response.ok) {
      // A 404 is what updates.vimma.dev answers until a release publishes a manifest for the
      // channel; say that rather than a bare status code.
      return finish({
        outcome: "unreachable",
        reason:
          response.status === 404
            ? "no update manifest is published for this channel (404)"
            : `the update host answered ${response.status}`,
      });
    }
    const body = await readCapped(response, abort);
    if (body === null) return refuse(TOO_LARGE);
    text = body;
  } catch (e) {
    const why = (e as Thrown)?.message ?? String(e);
    return finish({ outcome: "unreachable", reason: `the update host did not answer: ${why}` });
  } finally {
    lazy.clearTimeout(timer);
  }
  return judge(text);
}

function refuse(reason: string) {
  return finish({ outcome: "refused", reason, offer: null, refusals: state.refusals + 1 });
}

/**
 * Rules 1 to 4 (spec §4) on a manifest's text, for Vimma's own fetch and for Firefox's checker
 * alike; the result is kept and shown.
 */
async function judge(text: string) {
  const verified = await verifyManifest(text, pinnedKeys(), crypto.subtle);
  if (!verified.ok) return refuse(verified.reason);
  const parsed = parseManifest(verified.body);
  if (!parsed.ok) return refuse(parsed.reason);
  const stored = Services.prefs.getStringPref(SERIAL_PREF, "") || null;
  const judged = judgeManifest(
    parsed.manifest,
    {
      channel: channel(),
      target: target(),
      appVersion: Services.appinfo.version,
      buildId: Services.appinfo.appBuildID,
      displayVersion: runningVersion(),
      serial: stored,
      now: Date.now(),
    },
    (a, b) => Services.vc.compare(a, b),
  );
  if (!judged.ok) return refuse(judged.reason);
  Services.prefs.setStringPref(SERIAL_PREF, judged.serial);
  verifiedBuildId = judged.offer?.buildId ?? null;
  marUrls = new Set();
  // Kept as Necko writes it (host in lower case, no default port), so the exact comparison with
  // a request's URL holds for a URL the manifest spells otherwise.
  try {
    if (judged.offer?.marUrl) marUrls.add(lazy.NetUtil.newURI(judged.offer.marUrl).spec);
  } catch {
    // parseManifest accepted it as https text; one Necko cannot read is never requested either.
  }
  return finish({
    outcome: judged.offer ? "offer" : "current",
    reason: null,
    offer: judged.offer,
    serial: judged.serial,
    key: verified.key,
    refusals: 0,
  });
}

/**
 * `:update` on a tarball that Firefox's updater updates: Firefox's own check, through the hook,
 * which keeps the result as Vimma's own check does. While a download is under way or an update
 * is in place, Firefox checks no further until it is applied, and neither does this.
 * @param asked  a check typed in person (`:update`)
 */
async function firefoxCheck(asked: boolean) {
  if (!enabled({ asked })) return finish({ outcome: "off", reason: null, offer: null });
  const updater = firefox();
  if (updater.busy) {
    notify();
    return state;
  }
  const before = state.checkedAt;
  await updater.check(asked);
  // The hook did not run: Firefox had no URL, or the check was cancelled.
  if (state.checkedAt === before) {
    return finish({ outcome: "unreachable", reason: "Firefox's update check did not run" });
  }
  return state;
}

/** @param asked  a check typed in person (`:update`) */
async function checkNow(asked: boolean) {
  // A check asked for before config.toml is known waits for it: its `[updates] check = false`
  // must hold for `:update` too.
  if (configCheck === null && !held) await configKnown;
  const where = await installInfo();
  return where.type === "tarball" && firefox().usable ? firefoxCheck(asked) : runCheck(asked);
}

/**
 * Decision 1: the MAR's download, and each request its redirects lead to, goes without cookies.
 * Only requests from chrome with no browsing context (Firefox's downloader) and only to a URL
 * the verified offer named, or a redirect from one, are touched; a page's own request to the
 * same URL is left as it is.
 * @param subject  an http-on-* topic's, which is always an nsIHttpChannel
 */
function onMarRequest(subject: unknown, topic: string) {
  if (!marUrls.size) return;
  const channel = (subject as nsISupports).QueryInterface(Ci.nsIHttpChannel);
  if (!marUrls.has(channel.URI.spec)) return;
  const info = channel.loadInfo;
  if (!info.loadingPrincipal?.isSystemPrincipal || info.browsingContextID) return;
  if (topic === "http-on-modify-request-before-cookies") {
    channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
    return;
  }
  // http-on-examine-response: a redirect's target is where the next pieces of the download go
  // (nsIncrementalDownload keeps the final URL), so it is learnt too, only from a request this
  // rule made anonymous, and only until the download ends (onUpdaterTopic).
  if (!(channel.loadFlags & Ci.nsIRequest.LOAD_ANONYMOUS)) return;
  const status = channel.responseStatus;
  if (status < 300 || status > 399 || marUrls.size >= MAX_MAR_URLS) return;
  try {
    const to = lazy.NetUtil.newURI(channel.getResponseHeader("Location"), null, channel.URI);
    if (to.schemeIs("https")) marUrls.add(to.spec);
  } catch {
    // No Location header, or one that is not a URL: nothing to learn.
  }
}

/**
 * Firefox's updater did something with an update: the status bars show it, and a finished
 * download needs no more anonymous URLs (decision 1).
 */
function onUpdaterTopic(_subject: unknown, topic: string) {
  if (topic === "update-downloaded" || topic === "update-staged") marUrls = new Set();
  notify();
}

/**
 * The file's SHA-512 as lower-case hex. It is read in pieces (IOUtils reads off the main thread;
 * each piece is hashed on it), so an AppImage (about 110 MB) is never held in memory whole and
 * no single step blocks a window for long.
 */
async function sha512File(path: string) {
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA512);
  for (let offset = 0; ;) {
    const bytes = await IOUtils.read(path, { offset, maxBytes: WRITE_CHUNK });
    if (!bytes.byteLength) break;
    hash.update(bytes, bytes.byteLength);
    offset += bytes.byteLength;
  }
  const binary = hash.finish(false);
  let hex = "";
  for (let i = 0; i < binary.length; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, "0");
  }
  return hex;
}

/** A download that arrived but is not the signed file: trying again would fetch the same bytes. */
class Refusal extends Error {}

/**
 * Downloads `url` into `part`, which the caller created empty, anonymously, stopping past `size`
 * bytes or after STALL_MS without data. Every write is synced, so the file is on disk before
 * the rename makes it the AppImage.
 */
async function download(url: string, part: string, size: number) {
  const abort = new AbortController();
  const started = Date.now();
  let complete = false;
  let stall = lazy.setTimeout(() => abort.abort(), STALL_MS);
  const alive = () => {
    lazy.clearTimeout(stall);
    stall = lazy.setTimeout(() => abort.abort(), STALL_MS);
  };
  const write = (bytes: Uint8Array) => IOUtils.write(part, bytes, { mode: "append", flush: true });
  try {
    const response = await fetch(url, {
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { "Accept-Language": "" },
      signal: abort.signal,
    });
    // GitHub answers a release download with a redirect to its asset host: the redirect is
    // followed, but the file must arrive over https.
    if (!response.url.startsWith("https://")) throw new Refusal("the download left https");
    if (!response.ok) throw new Error(`the download host answered ${response.status}`);
    const length = response.headers.get("Content-Length");
    // A compressed response's length is not the file's; the bytes read are counted below anyway.
    if (length !== null && !response.headers.get("Content-Encoding") && Number(length) !== size) {
      throw new Refusal(`the download is ${length} bytes, the signed manifest says ${size}`);
    }
    const reader = (response.body as ReadableStream<Uint8Array>).getReader();
    let pending: Uint8Array[] = [];
    let buffered = 0;
    let total = 0;
    let written = Date.now();
    const flush = async () => {
      written = Date.now();
      const bytes = new Uint8Array(buffered);
      let at = 0;
      for (const c of pending) {
        bytes.set(c, at);
        at += c.byteLength;
      }
      pending = [];
      buffered = 0;
      await write(bytes);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      if (!enabled()) throw new Error("update checks were turned off");
      if (Date.now() - started > DOWNLOAD_MAX_MS) throw new Error("the download took too long");
      total += value.byteLength;
      if (total > size) {
        await reader.cancel().catch(() => {});
        throw new Refusal(`the download is larger than the signed ${size} bytes`);
      }
      pending.push(value);
      buffered += value.byteLength;
      if (buffered >= WRITE_CHUNK || Date.now() - written >= PART_WRITE_MS) await flush();
    }
    if (buffered) await flush();
    complete = true;
  } catch (e) {
    if (abort.signal.aborted) throw new Error("the download stalled", { cause: e });
    throw e;
  } finally {
    lazy.clearTimeout(stall);
    // A failed write (a full disk) or a refusal: the response is not read on.
    if (!complete) abort.abort();
  }
}

function setReplacement(next: Partial<typeof replacement>) {
  replacement = { ...replacement, retry: false, ...next };
  if (replacement.reason) console.warn(`vimma: AppImage update: ${replacement.reason}`);
  notify();
}

/**
 * Replaces `$APPIMAGE` with the offered build (decision 19): a hidden part file next to it,
 * checked against the signed size and SHA-512, mode 0755, then renamed over the file. Anything
 * that fails leaves the AppImage as it was, removes the part file, and falls back to the steps
 * `:update` shows; the next check tries again, and after a failed download the hourly timer's
 * check does (core appImageRetryAt).
 * @param decided  called once the stage is known (pending, or done without a download)
 */
async function replaceAppImage(decided: () => void) {
  const where = await installInfo();
  const offer = state.offer;
  if (where.type !== "appimage" || !offer || !enabled()) return;
  if (offer.buildId !== verifiedBuildId) return;
  if (replacement.stage === "staged" && replacement.buildId === offer.buildId) return;
  const plan = appImagePlan({
    installType: where.type,
    marker: where.marker,
    appImage: where.appImage,
    appDir: where.appDir,
    greDir: where.installDir,
    offer,
    automation: inAutomation(),
    forced: where.forced,
  });
  if (!plan.ok) {
    countFailure(offer.buildId, true);
    setReplacement({ stage: "none", buildId: offer.buildId, reason: plan.why });
    return;
  }
  const expected = { size: plan.size, sha512: plan.sha512 };
  try {
    const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
    file.initWithPath(plan.target);
    // A rename would replace the link itself and leave the file it names as it was.
    if (file.isSymlink()) throw new Error("$APPIMAGE is a symbolic link");
    const info = await IOUtils.stat(plan.target);
    if (info.type !== "regular") throw new Error("$APPIMAGE is not a regular file");
    // Already replaced, by this Vimma before a session restore or by another one running the
    // same file: nothing to download.
    if (
      info.size === plan.size &&
      !downloadProblem(expected, { size: info.size, sha512: await sha512File(plan.target) })
    ) {
      setReplacement({ stage: "staged", buildId: offer.buildId, reason: null });
      return;
    }
  } catch (e) {
    const why = (e as Thrown)?.message ?? String(e);
    countFailure(offer.buildId, true);
    setReplacement({
      stage: "none",
      buildId: offer.buildId,
      reason: `cannot read $APPIMAGE: ${why}`,
    });
    return;
  }
  await removeLeftovers(plan.target);
  let part: string;
  try {
    // A name no other file has (createUniqueFile adds a number), created by this process alone:
    // a second Vimma running the same AppImage downloads into a file of its own. The random
    // number keeps a name from being used again after removeLeftovers took a file whose writer
    // was only asleep (a suspend), which would then write into another process's file.
    const token = crypto.getRandomValues(new Uint32Array(1))[0];
    part = await IOUtils.createUniqueFile(
      PathUtils.parent(plan.target) as string,
      PathUtils.filename(plan.part).replace(".AppImage.part", `-${token}.AppImage.part`),
      0o600,
    );
  } catch (e) {
    const why = (e as Thrown)?.message ?? String(e);
    countFailure(offer.buildId, true);
    setReplacement({
      stage: "none",
      buildId: offer.buildId,
      reason: `cannot write next to the AppImage: ${why}`,
    });
    return;
  }
  setReplacement({ stage: "pending", buildId: offer.buildId, reason: null });
  decided();
  let ours = true;
  try {
    await download(plan.url, part, plan.size);
    const size = (await IOUtils.stat(part)).size;
    const problem = downloadProblem(expected, { size, sha512: await sha512File(part) });
    if (problem) throw new Refusal(problem);
    await IOUtils.setPermissions(part, 0o755);
    // The offer may have changed while the file downloaded (a newer check, checks turned off).
    if (state.offer?.buildId !== offer.buildId || !enabled()) {
      throw new Refusal("the offer changed during the download");
    }
    await IOUtils.move(part, plan.target);
    ours = false;
    Services.prefs.clearUserPref(TRIES_PREF);
    setReplacement({ stage: "staged", buildId: offer.buildId, reason: null });
  } catch (e) {
    const why = (e as Thrown)?.message ?? String(e);
    countFailure(offer.buildId, e instanceof Refusal);
    setReplacement({
      stage: "none",
      buildId: offer.buildId,
      reason: why,
      retry: !(e instanceof Refusal),
    });
  } finally {
    if (ours) await IOUtils.remove(part).catch(() => {});
  }
}

/**
 * Saves one more failed attempt at `buildId` (TRIES_PREF). `refused`: one a retry would not mend
 * (a refused download, a folder it cannot write, a `$APPIMAGE` it cannot replace), which waits
 * for the 12-hour check instead of a manifest request at every start.
 */
function countFailure(buildId: string, refused: boolean) {
  // A download that a quit cut short is the next start's to finish, not a failure to count.
  if (Services.startup.shuttingDown) return;
  Services.prefs.setStringPref(
    TRIES_PREF,
    JSON.stringify(triesAfter(loadTries(), buildId, refused)),
  );
}

/** The saved failed downloads (TRIES_PREF), or null for none or a malformed pref. */
function loadTries() {
  try {
    return savedTries(JSON.parse(Services.prefs.getStringPref(TRIES_PREF, "null")));
  } catch {
    return null;
  }
}

/**
 * Removes part files next to `target` that a killed run left (untouched for STALE_PART_MS), so
 * they do not pile up at about 110 MB each when the next start downloads again; a second Vimma's
 * download under way is newer and stays.
 */
async function removeLeftovers(target: string) {
  const dir = PathUtils.parent(target) as string;
  const children = await IOUtils.getChildren(dir).catch(() => []);
  for (const path of children) {
    if (!/^\.vimma-update-\d+(?:-\d+)?\.AppImage(?:-\d+)?\.part$/.test(PathUtils.filename(path)))
      continue;
    const info = await IOUtils.stat(path).catch(() => null);
    if (info?.type === "regular" && Date.now() - info.lastModified > STALE_PART_MS) {
      await IOUtils.remove(path).catch(() => {});
    }
  }
}

/**
 * How far the AppImage got with the offer shown now. An AppImage offer it has not tried yet
 * counts as pending, so the one-time message waits for the outcome instead of showing a
 * command the replacement is about to make unnecessary.
 */
function stage(): Stage {
  const offer = state.offer;
  if (!offer) return "none";
  // Firefox's update service can throw (late in shutdown, a broken install). The status bar,
  // about:vimma and the control socket's `state` all read this, so a failure counts as nothing
  // staged instead of breaking them.
  try {
    if (firefoxMode()) return firefox().stage(offer.buildId);
  } catch (e) {
    console.error("vimma: Firefox's updater state unknown", e);
    return "none";
  }
  if (replacement.buildId === offer.buildId) return replacement.stage;
  return knownType === "appimage" && enabled() && offer.buildId === verifiedBuildId
    ? "pending"
    : "none";
}

/**
 * Starts the AppImage's replacement when one is due, one at a time.
 * @returns resolves once the stage is known, before any download ends
 */
function maybeReplace(): Promise<void> {
  if (knownType !== "appimage" || !state.offer) return Promise.resolve();
  // A newer offer arrived during an older one's download: its turn comes when that one ends.
  if (replacing && replacingFor !== state.offer.buildId) {
    replacing.then(() => maybeReplace());
    return Promise.resolve();
  }
  if (!replacing) {
    replacingFor = state.offer.buildId;
    let decided: () => void = () => {};
    replacingDecided = new Promise((resolve) => {
      decided = resolve;
    });
    replacing = replaceAppImage(decided)
      .catch((e) => console.error("vimma: AppImage update failed", e))
      .finally(() => {
        decided();
        replacing = null;
      });
  }
  return replacingDecided;
}

/** A due check found config.toml not read yet: configure() runs it. */
let waitingForConfig = false;

/** Checks when one is due (core checkDue, appImageRetryAt): at startup and on the hourly timer. */
async function maybeCheck() {
  const where = await installInfo();
  // Firefox's own timer checks a tarball its updater updates (app.update.interval).
  if (where.type === "tarball" && firefox().usable) return;
  // Before config.toml is read, its `[updates] check = false` is unknown: no request until it is.
  if (configCheck === null && !held) {
    waitingForConfig = true;
    return;
  }
  const now = Date.now();
  const retry = appImageRetryAt({
    enabled: enabled(),
    installType: where.type,
    offerBuildId: state.offer?.buildId ?? null,
    verifiedBuildId,
    replacement,
    tries: loadTries(),
    triedAt: state.checkedAt,
    now,
  });
  const due =
    (retry !== null && retry <= now) ||
    checkDue({
      enabled: enabled(),
      installType: where.type,
      okAt: state.okAt,
      triedAt: state.checkedAt,
      now,
      intervalSeconds: Services.prefs.getIntPref(INTERVAL_PREF, 43200),
    });
  lazy.clearTimeout(retryTimer);
  retryTimer = null;
  retryAt = null;
  if (due) await VimmaUpdates.check();
  // A verified offer the AppImage has not tried yet (a newer check came during a download). A
  // failed attempt is tried again only after a new check (appImageRetryAt above).
  else if (verifiedBuildId === state.offer?.buildId && replacement.buildId !== verifiedBuildId) {
    maybeReplace();
  } else if (retry !== null && !quitting) {
    // A start soon after the last check (a restart that cut a download short): the check waits
    // for CHECK_RETRY_MS, not for the next hourly tick.
    retryAt = retry;
    lazy.clearTimeout(retryTimer);
    retryTimer = lazy.setTimeout(() => {
      retryTimer = null;
      maybeCheck().catch((e) => console.error("vimma: update check failed", e));
    }, retry - now);
  }
}

export const VimmaUpdates = {
  /**
   * Once per process (vimma.js): the saved result now; a check STARTUP_CHECK_MS after the first
   * window's delayed startup if one is due, then the hourly question whether one is due.
   */
  init() {
    if (started) return;
    started = true;
    load();
    const tick = () => maybeCheck().catch((e) => console.error("vimma: update check failed", e));
    firstWindow = () => {
      if (firstWindow) Services.obs.removeObserver(firstWindow, "browser-delayed-startup-finished");
      firstWindow = null;
      firstTimer = lazy.setTimeout(tick, STARTUP_CHECK_MS);
    };
    // The after-startup step starts this client once a window has finished its delayed startup
    // (docs/specs/startup-lazy-modules.md, decision 6.7), after the notification it would wait for.
    const windowUp = [...Services.wm.getEnumerator("navigator:browser")].some(
      (w) => (w as BrowserWindow).gBrowserInit?.delayedStartupFinished,
    );
    if (windowUp) {
      firstWindow = null;
      firstTimer = lazy.setTimeout(tick, STARTUP_CHECK_MS);
    } else {
      Services.obs.addObserver(firstWindow, "browser-delayed-startup-finished");
    }
    pollTimer = lazy.setInterval(tick, POLL_MS);
    // A download Firefox's updater finished or staged changes what the status bar shows.
    for (const topic of UPDATER_TOPICS) Services.obs.addObserver(onUpdaterTopic, topic);
    Services.obs.addObserver(onMarRequest, "http-on-modify-request-before-cookies");
    Services.obs.addObserver(onMarRequest, "http-on-examine-response");
    Services.obs.addObserver(() => {
      quitting = true;
      if (firstWindow) Services.obs.removeObserver(firstWindow, "browser-delayed-startup-finished");
      firstWindow = null;
      lazy.clearTimeout(firstTimer);
      lazy.clearTimeout(retryTimer);
      lazy.clearTimeout(offTimer);
      lazy.clearInterval(pollTimer);
      for (const topic of UPDATER_TOPICS) Services.obs.removeObserver(onUpdaterTopic, topic);
      Services.obs.removeObserver(onMarRequest, "http-on-modify-request-before-cookies");
      Services.obs.removeObserver(onMarRequest, "http-on-examine-response");
    }, "quit-application");
  },

  /**
   * `[updates]` of the config in force (ConfigHost, through core updatesCheckAfterRead).
   */
  configure(updates: { check: boolean; held?: boolean }) {
    const heldNow = updates.held === true;
    if (configCheck === updates.check && held === heldNow) return;
    configCheck = updates.check;
    held = heldNow;
    releaseConfig();
    notify();
    if (waitingForConfig) {
      waitingForConfig = false;
      maybeCheck().catch((e) => console.error("vimma: update check failed", e));
    }
  },

  /**
   * Checks now (`:update`, the timer), one check at a time.
   * @param options  asked: `:update`, which runs while checks are held for an unreadable
   *   config.toml (decision 31); the AppImage's own replacement still waits
   */
  check({ asked = false }: { asked?: boolean } = {}): Promise<UpdateState> {
    running ??= checkNow(asked)
      .then(async (result) => {
        await maybeReplace();
        return result;
      })
      .finally(() => {
        running = null;
      });
    return running;
  },

  /**
   * UpdateService-sys-mjs.patch, as Firefox's checker starts a check: false ends it as not
   * allowed, before any request, while checks are off (or held, unless `:update` asked) and on a
   * build run from its objdir (decision 28), as it ends one an enterprise policy forbids.
   */
  allowCheck(): boolean {
    // Until the install type and config.toml are known, an objdir build or a `check = false`
    // could not be told apart: no request yet (Firefox's timer asks again). `:update` waits for
    // both before it checks.
    if (knownType === null || (configCheck === null && !held)) {
      installInfo().catch((e) => console.error("vimma: install type unknown", e));
      return false;
    }
    if (knownType === "source") {
      finish({ outcome: "source", reason: null, offer: null });
      return false;
    }
    if (!enabled({ asked: askedCheck })) {
      finish({ outcome: "off", reason: null, offer: null });
      return false;
    }
    return true;
  },

  /**
   * UpdateService-sys-mjs.patch, before Firefox's checker sends its request: it goes without
   * cookies, redirects or languages, as Vimma's own fetch (decision 30), asks for the file
   * uncompressed and stops past MAX_RESPONSE_BYTES (decision 32). XMLHttpRequest counts its
   * progress in the bytes it received, so the body is not decoded: a compressed answer then
   * fails the signature instead of growing in memory.
   * @param request  opened, not sent
   */
  beforeCheck(request: XMLHttpRequest) {
    // open() made the channel; a request without one fails the check.
    if (!request.channel) throw new Error("the update check's request is not open");
    const channel = request.channel.QueryInterface(Ci.nsIHttpChannel);
    channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
    channel.redirectionLimit = 0;
    channel.QueryInterface(Ci.nsIEncodedChannel).applyConversion = false;
    request.setRequestHeader("Accept-Encoding", "identity");
    request.setRequestHeader("Accept-Language", "");
    let tooLarge = false;
    const stop = () => {
      tooLarge = true;
      channel.cancel(Cr.NS_ERROR_FILE_TOO_BIG);
    };
    request.addEventListener("readystatechange", () => {
      if (request.readyState !== request.HEADERS_RECEIVED) return;
      const length = Number(request.getResponseHeader("Content-Length") ?? "0");
      if (length > MAX_RESPONSE_BYTES) stop();
    });
    request.addEventListener("progress", (e) => {
      if (!tooLarge && e.loaded > MAX_RESPONSE_BYTES) stop();
    });
    request.addEventListener("error", () => {
      if (tooLarge) refuse(TOO_LARGE);
      else finish({ outcome: "unreachable", reason: "the update host did not answer" });
    });
  },

  /**
   * UpdateService-sys-mjs.patch, before Firefox parses the answer: the rules of Vimma's own
   * check (rules 1 to 4). Throws on any failure, so Firefox's check fails as for a malformed
   * file; true when a newer build is offered, false when none is (Firefox then offers nothing).
   * @param request  loaded
   */
  async verify(request: XMLHttpRequest): Promise<boolean> {
    if (request.status !== 200) {
      const reason =
        request.status === 404
          ? "no update manifest is published for this channel (404)"
          : `the update host answered ${request.status}`;
      finish({ outcome: "unreachable", reason });
      throw new Error(reason);
    }
    const text = request.responseText;
    const result = text.length > MAX_RESPONSE_BYTES ? refuse(TOO_LARGE) : await judge(text);
    if (result.outcome === "refused") throw new Error(result.reason as string);
    return result.outcome === "offer";
  },

  /**
   * AppUpdater-sys-mjs.patch, where Firefox's About dialog and Settings ask whether another
   * instance is updating: a lock that fails because the install folder is not writable is told
   * apart from one another instance holds (core updaterBlock, #2232). Write access is tested
   * only when Firefox reports another instance (the lock failed, or another instance of this
   * install runs): with the lock free, Firefox's own check goes on as before.
   */
  updaterBlock(aus: nsIApplicationUpdateService): "unwritable" | "other-instance" | null {
    const otherInstance = aus.isOtherInstanceHandlingUpdates;
    return updaterBlock({ otherInstance, writable: !otherInstance || aus.canUsuallyApplyUpdates });
  },

  /** The status bar's update segment (core updateNotice), or null. */
  notice(): UpdateNotice | null {
    if (!knownType) return null;
    const on = enabled();
    const off = offNotice({
      enabled: on,
      installType: knownType,
      since: offSince,
      now: Date.now(),
    });
    if (offSince === null && off.since !== null) {
      offSince = off.since;
      // Redraw every status bar when the notice ends.
      offTimer = lazy.setTimeout(notify, OFF_NOTICE_MS);
    }
    return updateNotice({
      enabled: on,
      installType: knownType,
      offer: state.offer,
      refusals: state.refusals,
      staleDays: state.serial ? staleDays(state.serial, channel(), Date.now()) : null,
      staged: stage() === "staged",
      offShown: off.shown,
    });
  },

  /** What about:vimma shows. */
  async describe() {
    const where = await installInfo();
    const { offer } = state;
    const repos = offer ? await repositories(where.type) : {};
    const omarchy = offer ? await onOmarchy(where.type) : false;
    return {
      enabled: enabled(),
      from: offFrom(),
      installType: where.type,
      channel: channel(),
      intervalHours: Services.prefs.getIntPref(INTERVAL_PREF, 43200) / 3600,
      checkedAt: state.checkedAt,
      outcome: state.outcome,
      reason: state.reason,
      offer: offer
        ? {
            line: updateVersionLine(offer),
            urgent: offer.urgent,
            advisories: offer.advisories,
            steps:
              stage() === "staged"
                ? stagedSteps(offer, where.type)
                : updateSteps(where.type, offer, {
                    ...where,
                    writable: firefoxMode() ? firefox().canApply : undefined,
                    repos,
                    omarchy,
                  }),
          }
        : null,
      // The AppImage's own replacement (decision 19): under way, done, or why it failed.
      appImage:
        where.type === "appimage" && offer
          ? {
              stage: stage(),
              reason: replacement.buildId === offer.buildId ? replacement.reason : null,
            }
          : null,
      // Firefox's updater, for a tarball it updates: how far it got, or why it cannot apply.
      firefox: firefoxMode()
        ? { stage: offer ? stage() : "none", canApply: firefox().canApply }
        : null,
      serial: state.serial,
      key: state.key,
      pinnedKeys: pinnedKeys().length,
    };
  },

  /**
   * `$APPIMAGE` when this Vimma is the AppImage it names, else null: what `:restart` starts
   * again (core ownAppImage, the replacement's own rule).
   */
  async ownAppImage(): Promise<string | null> {
    await installInfo();
    return this.ownAppImageNow;
  },

  /** ownAppImage, synchronously: null until the install is known. */
  get ownAppImageNow() {
    const where = knownWhere;
    if (!where) return null;
    return ownAppImage({
      installType: where.type,
      marker: where.marker,
      appImage: where.appImage,
      appDir: where.appDir,
      greDir: where.installDir,
      forced: where.forced,
    });
  },

  /** How this copy was installed, once known (null before the first look). */
  get installType() {
    return knownType;
  },

  /** Vimma's own version (version_display.txt), as about:vimma shows it. */
  get runningVersion() {
    return runningVersion();
  },

  /** The current result, synchronously (tests, the status bar). */
  status() {
    return {
      ...state,
      stage: stage(),
      enabled: enabled(),
      from: offFrom(),
    };
  },

  /** @param fn  called after every check and configure */
  addListener(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** Test-only: read the saved result again, as at startup. */
  _load() {
    load();
    notify();
  },

  /** Test-only: config.toml not read yet, as at a start before ConfigHost tells this module. */
  _forgetConfigForTests() {
    if (!Cu.isInAutomation) throw new Error("tests only");
    configCheck = null;
    held = false;
    awaitConfig();
  },

  /** Test-only: the startup check is timed (init ran and a window has finished starting up). */
  get _startupCheckArmed(): boolean {
    return firstTimer !== null;
  },

  /** Test-only: what the startup check does, without its delay. */
  _startupCheck() {
    return maybeCheck();
  },

  /**
   * Test-only (automation): Firefox's updater as this module sees it, or null for the real one.
   */
  _setFirefox(fake: FirefoxUpdater | null) {
    firefoxForTest = fake;
    notify();
  },

  /** Test-only: the URLs whose requests go without cookies (decision 1). */
  _marUrls() {
    return [...marUrls];
  },

  /** Test-only: when the timed retry of an AppImage's offer checks, or null for none. */
  get _retryAt(): number | null {
    return retryAt;
  },

  /** Test-only: the AppImage replacement under way, if any. */
  _replacing() {
    return replacing ?? Promise.resolve();
  },

  /** Test-only: forget every result and the cached install type. */
  _reset() {
    state = fresh();
    replacement = { stage: "none", buildId: null, reason: null, retry: false };
    verifiedBuildId = null;
    lazy.clearTimeout(retryTimer);
    retryTimer = null;
    retryAt = null;
    marUrls = new Set();
    install = null;
    knownType = null;
    knownWhere = null;
    lazy.clearTimeout(offTimer);
    offSince = null;
    Services.prefs.clearUserPref(SERIAL_PREF);
    Services.prefs.clearUserPref(LAST_PREF);
    Services.prefs.clearUserPref(TRIES_PREF);
    notify();
  },
};
