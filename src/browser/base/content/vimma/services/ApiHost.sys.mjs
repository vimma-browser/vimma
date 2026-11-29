/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The services agents may call, one file each in the folder apis/ beside config.toml
// (docs/specs/agent-apis.md, behaviours 26 to 29, decisions 9, 18 and 27), behind
// vimma.feature.agent_apis. ConfigHost reads the folder on its poll, as it reads routes.toml, and
// hands the texts here: a file with an error puts only its own service out of force, and its
// errors go to the status bar with their line.
//
// A service's description is downloaded (or read, for a file path) here and converted in a
// worker (api-index-worker.mjs) only when it is first used or on `:api refresh <name>`, never when the
// file is read, so that no host learns of a service the user only listed. The compiled index,
// never the description, is cached in `<profile>/vimma/api-index/`, named by a hash of the spec
// address and the converter's version, revalidated with the description's ETag at most once a
// day; in memory an index is dropped ten minutes after its last use.

import {
  APIS_DIR,
  MAX_SERVICES,
  isServiceName,
  overError,
  parseServiceFile,
  removedStems,
  serviceFileName,
  serviceStem,
} from "../core/apis-file.mjs";
import { namesBase, proposalFile } from "../core/api-propose.mjs";
import { shownName } from "../core/api-list.mjs";
import { ApiAgentError, CALL_TIMEOUT_MS, callResult } from "../core/api-agent.mjs";
import { MAX_REPLY_BYTES } from "../core/api-reply.mjs";
import { formatConfigError } from "../core/config.mjs";
import { ApiKeys } from "./ApiKeys.sys.mjs";
import { ApiNet } from "./api-net.mjs";
import { MAX_DESCRIPTION_CHARS, selectOperations } from "../core/openapi-index.mjs";
import {
  DOWNLOAD_TIMEOUT_MS,
  IDLE_MS,
  checkToken,
  cacheEntryText,
  cacheKeySource,
  isStale,
  operationsText,
  readCacheEntry,
  specLocation,
} from "../core/api-services.mjs";

/** @import { ApiService } from "../core/apis-file.mjs" */
/** @import { ConfigError } from "../core/config.mjs" */
/** @import { ApiIndex } from "../core/openapi-index.mjs" */
/** @import { CacheEntry, SpecLocation } from "../core/api-services.mjs" */
/** @import { ApiRequest } from "../core/api-request.mjs" */
/** @import { NetResult } from "./api-net.mjs" */
/** @import { Proposal } from "../core/api-propose.mjs" */
/** @typedef {ReturnType<typeof callResult>} CallResult */
/** @import { ApiListRow } from "../core/api-list.mjs" */

const lazy = /** @type {Lazy<"clearTimeout" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** Off until the feature's last pull request (agent-apis.md, Delivery; decision 18). */
export const AGENT_APIS_PREF = "vimma.feature.agent_apis";
const WORKER_URL = "chrome://browser/content/vimma/services/api-index-worker.mjs";
/** The cache holds no secret, but it lists the services a user set up. */
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;

/**
 * One service file as ConfigHost read it.
 * @typedef {{ fileName: string, path: string } & ({ text: string } | { problem: string })}
 *   ServiceFileRead
 */
/**
 * The folder apis/ as ConfigHost read it: its path, every name in it, the service files read
 * (the first MAX_SERVICES `.toml` files by name) and those past them. Null while the feature is off.
 * @typedef {null | { dir: string, names: string[], files: ServiceFileRead[], over: string[] }}
 *   ApisRead
 */
/**
 * One file of the folder, as `:api list` shows it (decision 60): its service when it reads, or its
 * errors.
 * @typedef {{ fileName: string, path: string, service: ApiService | null,
 *   errors: ConfigError[] }} ServiceRow
 */

/**
 * A service's index with `only` applied, or why there is none.
 * @typedef {{ index: ApiIndex, total: number } | { error: string }} IndexResult
 */

/** @type {ApiService[]} the services in force: each file that reads without an error */
let services = [];
/** @type {ConfigError[]} every service file's errors */
let errors = [];
/** @type {ServiceRow[]} every service file of the folder, by name */
let rows = [];
/** @type {string[]} every name in the folder at the last read */
let folderNames = [];
/** The folder apis/'s path at the last read, "" before one. */
let filePath = "";
/** @type {Set<string> | null} the service files seen before (decision 61), loaded at first use */
let seen = null;
/** @type {string[]} the notices of new files not yet said */
let newFiles = [];
/** @type {Set<(name: string) => void>} told when the user removes a service (decision 59) */
const removedListeners = new Set();
/** @type {Map<string, { entry: CacheEntry, used: number }>} indexes in memory, by cache key */
const memory = new Map();
/** @type {Map<string, { spec: string, message: string }>} the last failed fetch, by service */
const problems = new Map();
/** @type {Map<string, Promise<IndexResult>>} the fetch running for a service, by cache key */
const running = new Map();
/** @type {number | null} */
let sweepTimer = null;
/**
 * The folder apis/'s one writer, which ConfigHost hands in (ADR-026: services/ reaches config/
 * through an interface object), every step in ConfigHost's one edit queue: `create` writes a new
 * file from `compute` (handed "" when the name is taken, null when it is free) and never over one;
 * `trash` moves files aside to their removed names; `restore` brings the newest removed copies
 * back; `reload` reads the folder again.
 * @typedef {{
 *   dir: () => string,
 *   create: (fileName: string, compute: (text: string | null) => { text: string } | { error: string })
 *     => Promise<{ text: string } | { error: string }>,
 *   trash: (fileNames: string[]) => Promise<{ moved: [string, string][] } | { error: string }>,
 *   restore: (fileName: string, withIt: string[])
 *     => Promise<{ restored: string[], kept: string[] } | { error: string }>,
 *   reload: () => Promise<void>,
 * }} ApisWriter
 * @type {ApisWriter | null}
 */
let writer = null;

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/** @param {string} text */
function sha256(text) {
  const bytes = new TextEncoder().encode(text);
  const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
  hash.init(Ci.nsICryptoHash.SHA256);
  hash.update(bytes, bytes.length);
  return Array.from(hash.finish(false), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join(
    "",
  );
}

// Not `apis`: with config.toml in the profile's own vimma/ folder (`npm start`, the e2e profiles),
// that is the folder of the user's service files, which the cache must never prune or remove
// (decision 27).
const cacheDir = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-index");
/** A cache file's name: a SHA-256 in hex (cachePath); prune touches no other file. */
const CACHE_FILE = /^[0-9a-f]{64}\.json$/;
/** @param {string} key */
const cachePath = (key) => PathUtils.join(cacheDir(), `${sha256(key)}.json`);

/** @param {ApiService} service */
function locate(service) {
  // A relative spec is relative to the folder apis/ (behaviour 28).
  return specLocation(service, { folder: filePath || "/", home: home() });
}

/** The new files one notice names; the rest are counted. */
const NOTICE_FILES = 5;
/** Whether the Delivery 8 cache in `<profile>/vimma/apis/` was swept this session. */
let oldCacheSwept = false;

/**
 * Deletes the index files the builds before Delivery 9 kept in `<profile>/vimma/apis/` (P12),
 * only those named by a hash: with config.toml in the profile's vimma/ folder that is the folder
 * of the user's service files.
 */
async function sweepOldCache() {
  const old = PathUtils.join(PathUtils.profileDir, "vimma", "apis");
  /** @type {string[]} */
  let files;
  try {
    files = await IOUtils.getChildren(old);
  } catch {
    return;
  }
  for (const f of files) {
    if (CACHE_FILE.test(PathUtils.filename(f))) await IOUtils.remove(f, { ignoreAbsent: true });
  }
  if (!(await IOUtils.getChildren(old)).length) await IOUtils.remove(old, { ignoreAbsent: true });
}

/** Where the seen service files are kept: the profile's, not the user's folder (decision 61). */
const seenPath = () => PathUtils.join(PathUtils.profileDir, "vimma", "apis-seen.json");

/** @returns {Promise<Set<string>>} */
async function loadSeen() {
  if (seen) return seen;
  try {
    const list = JSON.parse(await IOUtils.readUTF8(seenPath()));
    const files = Array.isArray(list?.files) ? list.files : [];
    seen = new Set(files.filter((/** @type {unknown} */ f) => typeof f === "string"));
  } catch {
    seen = new Set();
  }
  return seen;
}

async function saveSeen() {
  if (!seen) return;
  try {
    await IOUtils.makeDirectory(PathUtils.parent(seenPath()) ?? "/", {
      createAncestors: true,
      permissions: DIR_MODE,
    });
    const path = seenPath();
    await IOUtils.writeUTF8(path, JSON.stringify({ files: [...seen].sort() }), {
      tmpPath: `${path}.tmp`,
    });
    await IOUtils.setPermissions(path, FILE_MODE);
  } catch (e) {
    console.error("vimma: cannot write the seen API files", e);
  }
}

/**
 * The path a user reads for a file of the folder: `~/…` under the home folder.
 * @param {string} path
 */
function shownPath(path) {
  const h = home();
  return path.startsWith(`${h}/`) ? `~${path.slice(h.length)}` : path;
}

/**
 * The description beside a service's file that is that service's (decision 59): `<name>.json`
 * when its `spec` names exactly that file in the folder, else null.
 * @param {ApiService} service
 */
function ownDescription(service) {
  const own = `${service.name}.json`;
  if (service.specIsUrl) return null;
  const location = locate(service);
  return location.kind === "file" && location.path === PathUtils.join(filePath, own) ? own : null;
}

/** Drops the indexes not used for IDLE_MS, and waits for the next to go idle. */
function sweep() {
  sweepTimer = null;
  const now = Date.now();
  for (const [key, m] of memory) if (now - m.used >= IDLE_MS) memory.delete(key);
  if (memory.size) sweepTimer = lazy.setTimeout(sweep, IDLE_MS);
}

/** @param {string} key @param {CacheEntry} entry */
function remember(key, entry) {
  memory.set(key, { entry, used: Date.now() });
  if (sweepTimer === null) sweepTimer = lazy.setTimeout(sweep, IDLE_MS);
}

/**
 * The cached entry for `key`: from memory, else from its file, null when there is none or it
 * is not one this build wrote.
 * @param {string} key @param {{ keep?: boolean }} [options]  keep: hold it in memory
 * @returns {Promise<CacheEntry | null>}
 */
async function cached(key, { keep = true } = {}) {
  const m = memory.get(key);
  if (m) {
    if (keep) m.used = Date.now();
    return m.entry;
  }
  try {
    const entry = readCacheEntry(await IOUtils.readUTF8(cachePath(key)), key);
    if (entry && keep) remember(key, entry);
    return entry;
  } catch {
    return null;
  }
}

/** @param {CacheEntry} entry */
async function save(entry) {
  // A job that ends after the feature turned off writes nothing.
  if (!ApiHost.enabled) return;
  remember(entry.key, entry);
  try {
    await IOUtils.makeDirectory(cacheDir(), { createAncestors: true, permissions: DIR_MODE });
    const path = cachePath(entry.key);
    await IOUtils.writeUTF8(path, cacheEntryText(entry), { tmpPath: `${path}.tmp` });
    await IOUtils.setPermissions(path, FILE_MODE);
  } catch (e) {
    // The index still serves this session from memory.
    console.error("vimma: cannot write the API index cache", e);
  }
}

/**
 * Deletes the cached indexes of services no longer in apis/ (or of an older converter), so
 * that neither their addresses nor stale indexes stay in the profile.
 */
async function prune() {
  const kept = new Set();
  for (const s of services) {
    const location = locate(s);
    if (location.kind !== "error") kept.add(cachePath(cacheKeySource(location)));
  }
  for (const key of memory.keys()) if (!kept.has(cachePath(key))) memory.delete(key);
  /** @type {string[]} */
  let files;
  try {
    files = await IOUtils.getChildren(cacheDir());
  } catch {
    return;
  }
  for (const file of files) {
    if (!kept.has(file) && CACHE_FILE.test(PathUtils.filename(file))) {
      await IOUtils.remove(file, { ignoreAbsent: true });
    }
  }
}

/** @param {number} ms */
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/** @param {number} bytes */
const mib = (bytes) =>
  bytes >= 1024 * 1024
    ? `${Math.round(bytes / 1024 / 1024)} MiB`
    : `${Math.round(bytes / 1024)} KiB`;

/** @param {number} maxBytes */
const tooLarge = (maxBytes) => ({ error: `the description is larger than ${mib(maxBytes)}` });
const NOT_CONVERTED = { error: "the description could not be converted" };

/**
 * @typedef {{ bytes: ArrayBuffer, etag: string | null } | { notModified: true } |
 *   { error: string }} Fetched
 * @typedef {{ index: ApiIndex, etag: string | null } | { notModified: true } |
 *   { error: string }} JobResult
 */

/**
 * The description's only request, made by api-net.mjs as an operation's request is: without
 * cookies or the HTTP cache, following no redirect (a 3xx is an error, so a description is never
 * fetched from another origin than apis/ names), refused at connect time when its peer is a
 * local address, and read no further than the byte limit, counted on the unpacked body as it
 * arrives. The address is one `specLocation` accepted: https, and a host that is not a local
 * address or name.
 * @param {Extract<SpecLocation, { kind: "url" }>} location @param {string | null} etag
 * @param {number} maxBytes @param {number} ms
 * @returns {Promise<Fetched>}
 */
async function download(location, etag, maxBytes, ms) {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  if (etag) headers["If-None-Match"] = etag;
  /** @type {NetResult} */
  const r = await ApiNet.send({
    url: location.url,
    method: "GET",
    headers,
    maxBytes,
    timeoutMs: ms,
  });
  if (r.kind === "reply") {
    if (r.status === 304 && etag) return { notModified: true };
    if (r.status !== 200) return { error: `the description's server answered ${r.status}` };
    // A copy of exactly the body's bytes, which the worker is handed.
    return { bytes: r.bytes.slice().buffer, etag: r.etag || null };
  }
  if (r.kind === "redirect") {
    return {
      error: "the description's address answers with a redirect, which Vimma does not follow",
    };
  }
  if (r.kind === "too-large") return tooLarge(maxBytes);
  if (r.kind === "local") {
    return {
      error: "the description's address is at a local address, which Vimma does not download from",
    };
  }
  if (r.kind === "unchecked") {
    return {
      error: `Firefox's local network check is off or has an exception (${r.pref}), so Vimma downloads nothing`,
    };
  }
  if (r.kind === "timeout") {
    return { error: `the description took longer than ${seconds(ms)} to download and convert` };
  }
  return { error: "the description could not be downloaded (network error)" };
}

/**
 * A file description's bytes, no more than `maxBytes`.
 * @param {string} path @param {number} maxBytes
 * @returns {Promise<Fetched>}
 */
async function readDescription(path, maxBytes) {
  try {
    const info = await IOUtils.stat(path);
    if (info.type !== "regular") return { error: "the description is not a regular file" };
    if ((info.size ?? 0) > maxBytes) return tooLarge(maxBytes);
    const bytes = await IOUtils.read(path, { maxBytes: maxBytes + 1 });
    if (bytes.length > maxBytes) return tooLarge(maxBytes);
    // A copy of exactly the file's bytes, whatever buffer IOUtils allocated.
    return { bytes: new Uint8Array(bytes).buffer, etag: null };
  } catch (e) {
    const name = /** @type {{ name?: string }} */ (e)?.name;
    return {
      error:
        name === "NotFoundError"
          ? "the description file does not exist"
          : "the description file cannot be read",
    };
  }
}

/**
 * The description's bytes converted in `worker`, which gets them transferred, not copied.
 * @param {ChromeWorker} worker @param {ArrayBuffer} bytes
 * @returns {Promise<{ index: ApiIndex } | { error: string }>}
 */
function convertIn(worker, bytes) {
  return new Promise((resolve) => {
    worker.onmessage = (/** @type {MessageEvent} */ e) => {
      const r = e.data;
      if (r && typeof r.error === "string") resolve({ error: r.error });
      else if (r && typeof r.index === "object" && r.index !== null) resolve({ index: r.index });
      else resolve(NOT_CONVERTED);
    };
    worker.onerror = (/** @type {Event} */ e) => {
      e.preventDefault();
      resolve(NOT_CONVERTED);
    };
    worker.postMessage({ bytes }, [bytes]);
  });
}

/**
 * One job: the description downloaded (or read) here, then converted in a worker of its own
 * (decision 9), all within the job's time; a job out of time cancels its download and
 * terminates its worker.
 * @param {{ location: Extract<SpecLocation, { kind: "url" }>, etag: string | null } |
 *   { path: string }} source
 * @returns {Promise<JobResult>}
 */
async function runJob(source) {
  const ms = ApiHost.limits.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  const maxBytes = ApiHost.limits.maxBytes ?? MAX_DESCRIPTION_CHARS;
  const abort = new AbortController();
  /** @type {ChromeWorker | null} */
  let worker = null;
  /** @type {number | undefined} */
  let timer;
  /** @type {Promise<JobResult>} */
  const outOfTime = new Promise((resolve) => {
    timer = lazy.setTimeout(
      () =>
        resolve({
          error: `the description took longer than ${seconds(ms)} to download and convert`,
        }),
      ms,
    );
  });
  /** @returns {Promise<JobResult>} */
  const work = async () => {
    const got =
      "path" in source
        ? await readDescription(source.path, maxBytes)
        : await download(source.location, source.etag, maxBytes, ms);
    if (!("bytes" in got)) return got;
    if (abort.signal.aborted) return NOT_CONVERTED;
    worker = new ChromeWorker(WORKER_URL, { type: "module" });
    const r = await convertIn(worker, got.bytes);
    return "error" in r ? r : { index: r.index, etag: got.etag };
  };
  try {
    return await Promise.race([work().catch(() => NOT_CONVERTED), outOfTime]);
  } finally {
    lazy.clearTimeout(timer);
    abort.abort();
    /** @type {ChromeWorker | null} */ (worker)?.terminate();
  }
}

/**
 * A file description's stat, which stands in for an ETag: converted again when it changes.
 * @param {string} path
 */
async function fileStamp(path) {
  try {
    const info = await IOUtils.stat(path);
    return `file ${info.lastModified} ${info.size}`;
  } catch {
    return null;
  }
}

/**
 * Fetches (or reads) and converts the description at `location` when the cache cannot serve it.
 * @param {SpecLocation} location @param {string} key @param {boolean} force  `:api refresh`
 * @returns {Promise<{ entry: CacheEntry } | { error: string }>}
 */
async function fetchIndex(location, key, force) {
  const entry = await cached(key);
  const now = Date.now();
  if (location.kind === "file") {
    const stamp = await fileStamp(location.path);
    if (!force && entry && stamp !== null && entry.etag === stamp) return { entry };
    const r = await runJob({ path: location.path });
    if ("error" in r) return r;
    if ("notModified" in r) return { error: "the description could not be converted" };
    const fresh = { key, etag: stamp, checked: now, index: r.index };
    await save(fresh);
    return { entry: fresh };
  }
  if (!force && entry && !isStale(entry.checked, now)) return { entry };
  const r = await runJob({ location, etag: entry?.etag ?? null });
  if ("notModified" in r) {
    if (!entry) return { error: "the description's server answered 304 to a first download" };
    const renewed = { ...entry, checked: now };
    await save(renewed);
    return { entry: renewed };
  }
  if ("error" in r) {
    // A day-old index still serves while its server cannot be reached; `:api refresh` says why.
    if (entry && !force) return { entry };
    return r;
  }
  const fresh = { key, etag: r.etag, checked: now, index: r.index };
  await save(fresh);
  return { entry: fresh };
}

/** @param {string} name */
const serviceNamed = (name) => services.find((s) => s.name === name) ?? null;
/** @param {ApiService} service */
const changed = (service) =>
  `${service.name}'s file or its token changed after the user was asked; nothing was sent`;

/**
 * Whether the service in force is still `asked`, the entry a request was built from: every key
 * but its line, which moves when lines above it change.
 * @param {ApiService | null} now @param {ApiService} asked
 */
function sameService(now, asked) {
  if (!now) return false;
  const withoutLine = (/** @type {string} */ key, /** @type {unknown} */ value) =>
    key === "line" ? undefined : value;
  return JSON.stringify(now, withoutLine) === JSON.stringify(asked, withoutLine);
}

/** @param {ApiService} service */
const noToken = (service) =>
  `${service.name} needs a token (auth = "token") and has none: tell the user to run ` +
  `:api token ${service.name} on its own and type the token in the masked field it opens; ` +
  "nothing was sent";

/**
 * Whether `url` is under the service's `base`: its origin, and a path that is `base`'s or starts
 * with it and a `/` (behaviour 13).
 * @param {string} url @param {ApiService} service
 */
function underBase(url, service) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.origin !== service.origin) return false;
  const basePath = new URL(service.base).pathname.replace(/\/$/, "");
  return u.pathname === basePath || u.pathname.startsWith(`${basePath}/`) || basePath === "";
}
/** @param {string} name */
const noService = (name) => `no service ${name} in ${APIS_DIR}/ (:api lists them)`;

/**
 * The index of a proposal's description, downloaded after the user's yes as a service's is
 * (decision 9, M69: api-net.mjs, no redirect, the byte cap, the local-address checks), with the
 * cache entry a service with that `spec` would have, which is saved only once the entry is
 * written, so that a refused proposal leaves nothing in the profile.
 * @param {string} spec  an address checkProposal accepted
 * @returns {Promise<{ entry: CacheEntry } | { error: string }>}
 */
async function proposalIndex(spec) {
  const location = specLocation({ spec, specIsUrl: true }, { folder: "/", home: home() });
  if (location.kind !== "url") {
    return { error: location.kind === "error" ? location.message : "spec is not an address" };
  }
  const key = cacheKeySource(location);
  const r = await runJob({ location, etag: null });
  if ("notModified" in r) return { error: "the description could not be downloaded" };
  if ("error" in r) return r;
  return { entry: { key, etag: r.etag, checked: Date.now(), index: r.index } };
}

export const ApiHost = {
  /** Whether the feature is on (decision 18): off, apis/ is not read and `:api` is hidden. */
  get enabled() {
    return Services.prefs.getBoolPref(AGENT_APIS_PREF, false);
  },

  /**
   * Test-only limits in place of the description's byte cap and the job's time, and of a reply's
   * byte cap and a call's time; read only in automation (`Cu.isInAutomation`).
   * @type {{ maxBytes: number | null, timeoutMs: number | null, replyBytes: number | null,
   *   callTimeoutMs: number | null }}
   */
  limits: {
    get replyBytes() {
      return Cu.isInAutomation ? testLimits.replyBytes : null;
    },
    set replyBytes(v) {
      testLimits.replyBytes = v;
    },
    get callTimeoutMs() {
      return Cu.isInAutomation ? testLimits.callTimeoutMs : null;
    },
    set callTimeoutMs(v) {
      testLimits.callTimeoutMs = v;
    },
    get maxBytes() {
      return Cu.isInAutomation ? testLimits.maxBytes : null;
    },
    set maxBytes(v) {
      testLimits.maxBytes = v;
    },
    get timeoutMs() {
      return Cu.isInAutomation ? testLimits.timeoutMs : null;
    },
    set timeoutMs(v) {
      testLimits.timeoutMs = v;
    },
  },

  /**
   * The folder apis/ as ConfigHost read it on a poll or `:source` (behaviours 27 to 29), or null
   * while the feature is off, which forgets every service and index in memory. Each file that
   * reads is a service in force; a file with an error puts only its own out of force.
   * @param {ApisRead} read
   */
  async folderRead(read) {
    if (read === null) {
      services = [];
      errors = [];
      rows = [];
      folderNames = [];
      filePath = "";
      newFiles = [];
      memory.clear();
      problems.clear();
      running.clear();
      // The cache lists the services the user set up: nothing of it stays once the feature is off.
      IOUtils.remove(cacheDir(), { recursive: true, ignoreAbsent: true }).catch((e) =>
        console.error("vimma: cannot remove the API index cache", e),
      );
      sweepOldCache().catch((e) => console.error("vimma: cannot remove the old API cache", e));
      return;
    }
    filePath = read.dir;
    folderNames = read.names;
    /** @type {ServiceRow[]} */
    const next = [];
    for (const f of read.files) {
      if ("problem" in f) {
        next.push({
          fileName: f.fileName,
          path: f.path,
          service: null,
          errors: [
            {
              file: f.fileName ? `${APIS_DIR}/${f.fileName}` : APIS_DIR,
              path: "",
              message: f.problem,
            },
          ],
        });
        continue;
      }
      const r = parseServiceFile(f.fileName, f.text);
      next.push({ fileName: f.fileName, path: f.path, service: r.service, errors: r.errors });
    }
    // Past the 32nd, a row each for the next 32 and one that counts the rest, so a folder of
    // thousands of files neither floods the list nor the notice.
    if (read.over.length > MAX_SERVICES) {
      next.push({
        fileName: `${read.over.length - MAX_SERVICES} more .toml files`,
        path: read.dir,
        service: null,
        errors: [
          {
            file: APIS_DIR,
            path: "",
            message: `${read.over.length - MAX_SERVICES} more service files past the 32nd; not read`,
          },
        ],
      });
    }
    for (const fileName of read.over.slice(0, MAX_SERVICES)) {
      next.push({
        fileName,
        path: PathUtils.join(read.dir, fileName),
        service: null,
        errors: [overError(fileName)],
      });
    }
    next.sort((x, y) => (x.fileName < y.fileName ? -1 : x.fileName > y.fileName ? 1 : 0));
    const before = new Set(services.map((x) => x.name));
    rows = next;
    services = next.flatMap((r) => (r.service ? [r.service] : []));
    // Decision 59: a service that left the folder, removed with `:api remove`, deleted by hand or
    // by a sync, or out of force with an error, leaves no allowance or record behind, so a file
    // of that name later is asked about as a new service.
    for (const s of services) before.delete(s.name);
    for (const name of before) {
      for (const listener of removedListeners) {
        try {
          listener(name);
        } catch (e) {
          console.error("vimma: removed-service listener", e);
        }
      }
    }
    errors = next.flatMap((r) => r.errors);
    prune().catch((e) => console.error("vimma: cannot prune the API index cache", e));
    // Decision 61: a service file Vimma did not write is said once, when it first appears. The
    // names seen are only those present, so a file that goes and comes back is said again.
    const known = await loadSeen();
    const present = new Set(next.map((r) => r.fileName));
    const fresh = next.filter((r) => !known.has(r.fileName));
    const gone = [...known].filter((f) => !present.has(f));
    for (const f of gone) known.delete(f);
    for (const r of fresh) known.add(r.fileName);
    if (fresh.length) {
      const said = fresh
        .slice(0, NOTICE_FILES)
        .map((r) =>
          r.service
            ? `new API file ${shownName(r.fileName)} → ${r.service.base}`
            : `new API file ${shownName(r.fileName)} (it has an error: :api lists it)`,
        );
      if (fresh.length > NOTICE_FILES) said.push(`and ${fresh.length - NOTICE_FILES} more (:api)`);
      newFiles.push(...said);
    }
    if (fresh.length || gone.length) await saveSeen();
    if (!oldCacheSwept) {
      oldCacheSwept = true;
      sweepOldCache().catch((e) => console.error("vimma: cannot remove the old API cache", e));
    }
  },

  /**
   * The notice of the service files that appeared since the last one, once (decision 61), or "".
   */
  takeNewFilesNotice() {
    const text = newFiles.join(" · ");
    newFiles = [];
    return text;
  },

  /**
   * ConfigHost hands in the folder's writer once, when it loads; a second writer is refused, so
   * no other module can put its own in the proposal's path.
   * @param {ApisWriter} files
   */
  connectFile(files) {
    if (writer) throw new Error("apis/ already has its writer");
    writer = files;
  },

  /**
   * Adds the service an agent proposed, after the user's yes (behaviours 24 and 27): the
   * description is downloaded and indexed, then `apis/<name>.toml` is created only when the
   * description names `base`'s origin and has an operation, no file has the name, the folder holds
   * fewer than MAX_SERVICES service files and the file reads back as proposed (proposalFile),
   * checked again inside ConfigHost's edit queue, which never writes over a file. The folder is
   * then read again, so the service is in force for every connection.
   * @param {Proposal} p  as checkProposal accepted it
   * @returns {Promise<{ operations: number } | { error: string }>}
   */
  async addProposed(p) {
    if (!ApiHost.enabled) return { error: "agent APIs are off (vimma.feature.agent_apis)" };
    if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was written` };
    const fileName = serviceFileName(p.name);
    if (serviceNamed(p.name) || rows.some((r) => r.fileName === fileName)) {
      return { error: `${APIS_DIR}/${fileName} exists now; nothing was written` };
    }
    if (rows.length >= MAX_SERVICES) {
      return {
        error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was written`,
      };
    }
    const indexed = await proposalIndex(p.spec);
    if ("error" in indexed) return { error: `${indexed.error}; nothing was written` };
    const { index } = indexed.entry;
    if (!namesBase(index, p)) {
      return {
        error:
          `the description at ${p.spec} does not name ${p.origin} as its server, so base is not ` +
          "the service's own address; nothing was written",
      };
    }
    const operations = index.operations.length;
    if (!operations) return { error: "the description has no operation; nothing was written" };
    // The download may have waited: the feature may be off now.
    if (!ApiHost.enabled) return { error: "agent APIs are off (vimma.feature.agent_apis)" };
    // Vimma writes it: no notice of a new file (decision 61), also for a poll during the write.
    (await loadSeen()).add(fileName);
    const hook = Cu.isInAutomation ? ApiHost._duringProposalWriteForTests : null;
    const written = await writer.create(fileName, (text) => {
      hook?.();
      return proposalFile(text, p);
    });
    if ("error" in written) return { error: written.error };
    await saveSeen();
    // The entry's first use reads the index from here rather than downloading it again.
    await save(indexed.entry);
    await writer.reload();
    return { operations };
  },

  /**
   * The files `:api remove` moves aside for a service file of the folder (decision 59): the file,
   * and `<name>.json` beside it when it is that service's description. Null when no service file
   * has that name.
   * @param {string} fileName
   * @returns {{ row: ServiceRow, files: string[] } | null}
   */
  removal(fileName) {
    // Only a `.toml` file the folder's listing holds: never the folder's own row, the row that
    // counts the files past the 32nd, or a path.
    if (!fileName.endsWith(".toml") || fileName.includes("/") || !folderNames.includes(fileName)) {
      return null;
    }
    const row = rows.find((r) => r.fileName === fileName);
    if (!row) return null;
    const json = row.service ? ownDescription(row.service) : null;
    return {
      row,
      files: [fileName, ...(json && folderNames.includes(json) ? [json] : [])],
    };
  },

  /**
   * `:api remove` and `d` in the list (decision 59), after the user's yes: the service file (and
   * its own description) moved aside to `.removed`, the service's stored token forgotten, its
   * index dropped from memory and the cache, and every agent's allowance for it ended. The one
   * place a service is removed, so that a later choice of how (moved aside, or deleted) changes
   * here alone.
   * @param {string} fileName
   * @param {string[] | null} [asked]  the files the question named
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async remove(fileName, asked = null) {
    const shown = shownName(serviceStem(fileName) ?? fileName);
    if (!writer) return { text: `${shown}: apis/ cannot be written yet`, error: true };
    const plan = ApiHost.removal(fileName);
    if (!plan) return { text: `${shown}: no such file in ${APIS_DIR}/`, error: true };
    // Only the files the question named: a spec changed while it waited moves nothing more.
    const files = asked ? plan.files.filter((f) => asked.includes(f)) : plan.files;
    const moved = await writer.trash(files);
    if ("error" in moved) return { text: `${shown}: ${moved.error}`, error: true };
    const name = serviceStem(fileName);
    let tokenKept = false;
    if (name && isServiceName(name)) {
      try {
        await ApiKeys.delete(name);
      } catch (e) {
        // A locked store whose primary password was refused, or a keyring that failed: the token
        // stays, and a restore would bring it back, so the user is told (review of Delivery 9).
        console.error("vimma: a removed service's token could not be forgotten", e);
        tokenKept = true;
      }
      problems.delete(name);
    }
    // Moved aside, a file is no longer seen: one copied back by hand is said again.
    (await loadSeen()).delete(fileName);
    await saveSeen();
    await writer.reload();
    if (tokenKept) {
      return {
        text: `${shown}: removed, but its token could not be forgotten (:api token ${name} --forget)`,
        error: true,
      };
    }
    const restore = name && isServiceName(name) ? ` (:api restore ${name} brings it back)` : "";
    return { text: `${shown}: removed${restore}`, error: false };
  },

  /**
   * `:api restore <name>` (decision 59): the newest removed copy of `<name>.toml` back in place,
   * with its `<name>.json` copy when there is one, never over a file that is there.
   * @param {string} stem
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async restore(stem) {
    if (!writer) return { text: `${stem}: apis/ cannot be written yet`, error: true };
    const fileName = serviceFileName(stem);
    if (rows.some((r) => r.fileName === fileName)) {
      return {
        text: `${stem}: ${APIS_DIR}/${fileName} is there; nothing was restored`,
        error: true,
      };
    }
    const r = await writer.restore(fileName, [`${stem}.json`]);
    if ("error" in r) return { text: `${stem}: ${r.error}`, error: true };
    (await loadSeen()).add(fileName);
    await saveSeen();
    await writer.reload();
    const kept = r.kept.length ? `; ${r.kept.join(", ")} stays aside (a file has its name)` : "";
    const token = ApiHost.service(stem)?.auth === "token" ? `; run :api token ${stem}` : "";
    return { text: `${stem}: restored${kept}${token}`, error: false };
  },

  /**
   * Tells `listener` the name of each service the user removes, so that the gate's allowances
   * and each connection's records of it end (decision 59).
   * @param {(name: string) => void} listener
   */
  onRemoved(listener) {
    removedListeners.add(listener);
  },

  /** The stems of the service files with a removed copy, for `:api restore`'s completion. */
  get removedNames() {
    return removedStems(folderNames);
  },

  /**
   * The names of every service file, those with an error included: a proposal never takes one
   * (behaviour 22), since its file would replace the user's.
   * @returns {string[]}
   */
  get fileNames() {
    return rows.map((r) => serviceStem(r.fileName) ?? r.fileName);
  },

  /** Every service file of the folder at the last read, by name. @returns {readonly ServiceRow[]} */
  get rows() {
    return rows;
  },

  /**
   * Tests only: runs inside the proposal's write, between reading apis/ and renaming over it.
   * @type {(() => void) | null}
   */
  _duringProposalWriteForTests: null,

  /**
   * The service in force named `name`, or null.
   * @param {string} name
   * @returns {ApiService | null}
   */
  service(name) {
    return ApiHost.enabled ? serviceNamed(name) : null;
  },

  /**
   * Sends one operation's request, as buildRequest made it, byte for byte (decision 16), in the
   * container `userContextId` (decision 5), through api-net.mjs, and shapes what came back
   * (behaviours 12 and 14). A service with `auth = "token"` gets its token attached here, as
   * `Authorization: Bearer` or in `token_header` (decision 7), only when the request's address is
   * under the service's `base` and the token was stored for the origin of that `base`
   * (behaviours 6 and 8); the result is scrubbed of it before it leaves this module. Nothing is
   * sent for a token service without a token (behaviour 7).
   * @param {Readonly<ApiRequest>} request
   * @param {{ asked: ApiService, userContextId: number, fields?: unknown, maxChars?: number,
   *   serviceMax?: number }} options  `asked`: the entry the request and its question were
   *   built from; the rest as callResult takes them
   * @returns {Promise<{ net: string, result: CallResult } | { net: string, error: string }>}
   *   `net`: what the network answered (NetResult's kind), or `no-token` and `off` when nothing
   *   was sent
   */
  async call(request, { asked, userContextId, fields, maxChars, serviceMax }) {
    if (!ApiHost.enabled)
      return { net: "off", error: "agent APIs are off (vimma.feature.agent_apis)" };
    // What is asked is what is sent (decision 16): the entry the question was built from, and
    // only while it is still the one in force, checked again after every wait below.
    const still = () => sameService(serviceNamed(asked.name), asked);
    // What is sent is what was asked because agent-commands passes the very object it made the
    // question from; buildRequest freezes it, and this shallow check only keeps a later caller
    // in Vimma from handing in a request it changed.
    if (!Object.isFrozen(request)) {
      return { net: "off", error: `${asked.name}: the request is not as asked; nothing was sent` };
    }
    if (asked.name !== request.service || !still())
      return { net: "changed", error: changed(asked) };
    const service = asked;
    /** @type {Record<string, string>} */
    const headers = { Accept: "application/json, text/*;q=0.5" };
    let token = null;
    if (service.auth === "token") {
      // The address is checked again here, beside the token, rather than trusted from
      // buildRequest: the token goes to `base` and nowhere else (behaviour 8).
      if (!underBase(request.url, service)) {
        return {
          net: "off",
          error: `${service.name}: the address is not under its base; nothing was sent`,
        };
      }
      token = await ApiKeys.get(service.name, service.origin);
      if (token === null) return { net: "no-token", error: noToken(service) };
      // The store may have waited (a keyring): apis/ may have changed meanwhile.
      if (!still()) return { net: "changed", error: changed(service) };
      headers[service.tokenHeader ?? "Authorization"] = service.tokenHeader
        ? token
        : `Bearer ${token}`;
    }
    if (!request.read) {
      // A write is refused before its channel opens when the name resolves to a local address
      // (ApiNet.resolve), since the check once connected would stop it only after the request
      // was written. The lookup may wait: the entry is checked again after it.
      const refused = await ApiNet.resolve(
        request.url,
        userContextId,
        ApiHost.limits.callTimeoutMs ?? CALL_TIMEOUT_MS,
      );
      if (!still()) return { net: "changed", error: changed(service) };
      if (refused) return ApiHost.shaped(request, refused, { fields, maxChars, serviceMax });
    }
    const net = await ApiNet.send({
      url: request.url,
      method: request.method,
      headers,
      body: request.body,
      contentType: request.contentType,
      maxBytes: ApiHost.limits.replyBytes ?? MAX_REPLY_BYTES,
      timeoutMs: ApiHost.limits.callTimeoutMs ?? CALL_TIMEOUT_MS,
      userContextId,
    });
    return ApiHost.shaped(request, net, {
      fields,
      maxChars,
      serviceMax,
      token: token ?? undefined,
    });
  },

  /**
   * What `call` returns for what the network answered: the result, or the tool error.
   * @param {Readonly<ApiRequest>} request @param {NetResult} net
   * @param {{ fields?: unknown, maxChars?: number, serviceMax?: number, token?: string }} shape
   * @returns {{ net: string, result: CallResult } | { net: string, error: string }}
   */
  shaped(request, net, shape) {
    try {
      return { net: net.kind, result: callResult(request, net, shape) };
    } catch (e) {
      if (e instanceof ApiAgentError) return { net: net.kind, error: e.message };
      throw e;
    }
  },

  /**
   * Whether the service named `name` has a token stored for the origin of its `base` now
   * (behaviour 6): never the token. It decrypts, so it may ask for the primary password or a
   * keyring: only after the user's own action, never before an agent's question.
   * @param {string} name
   */
  async hasToken(name) {
    const service = ApiHost.service(name);
    if (!service) return false;
    return ApiKeys.has(service.name, service.origin);
  },

  /**
   * Whether the service named `name` may have a token for the origin of its `base`, without
   * decrypting one (behaviours 7 and 9): false when none is stored for it, or it was stored for
   * another origin as far as this session knows. Called before an agent's question, so it never
   * asks for the primary password or a keyring (ApiKeys.peek); the token itself is read only
   * after the yes, by `call`.
   * @param {string} name
   */
  async mayHaveToken(name) {
    const service = ApiHost.service(name);
    if (!service) return false;
    return (await ApiKeys.peek(service.name, service.origin)) !== false;
  },

  /**
   * The origin a token for `name` is bound to (behaviour 6), and whether that service may take
   * one: what `:api token` checks before it opens the masked field.
   * @param {string} name
   * @returns {{ service: ApiService } | { error: string }}
   */
  tokenTarget(name) {
    const service = ApiHost.service(name);
    if (!service) return { error: noService(name) };
    if (service.auth !== "token") {
      return {
        error: `${name} takes no token: set auth = "token" in ${service.file} first`,
      };
    }
    return { service };
  },

  /**
   * Stores the token the masked field took for `name` (behaviour 5), bound to the origin of the
   * service's `base` as it was when the field opened: a `base` that changed meanwhile stores
   * nothing. What it says never holds the token.
   * @param {string} name @param {string} text  the field's value
   * @param {string} origin  the origin the field showed
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async storeToken(name, text, origin) {
    const checked = checkToken(text);
    if ("error" in checked) return { text: `api ${name}: ${checked.error}`, error: true };
    const target = ApiHost.tokenTarget(name);
    if ("error" in target) return { text: `api ${name}: ${target.error}`, error: true };
    if (target.service.origin !== origin) {
      return {
        text: `api ${name}: its base changed in ${APIS_DIR}/${name}.toml while the field was open; nothing was stored`,
        error: true,
      };
    }
    try {
      await ApiKeys.set(name, checked.token, origin);
    } catch (e) {
      // The error's text is not shown: it could carry what was typed.
      console.error("vimma: an API token could not be stored", /** @type {Thrown} */ (e)?.name);
      return { text: `api ${name}: the token could not be stored`, error: true };
    }
    return { text: `api ${name}: token stored; it is sent only to ${origin}`, error: false };
  },

  /**
   * `:api token <name> --forget` (behaviour 5).
   * @param {string} name
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async forgetToken(name) {
    const had = await ApiKeys.delete(name);
    // A service in force is named; any other name may be a token typed in its place.
    const who = serviceNamed(name) ? `api ${name}` : "api";
    return { text: had ? `${who}: token removed` : `${who}: no token was stored`, error: false };
  },

  /** The services in force: each file of apis/ that reads. @returns {readonly ApiService[]} */
  get services() {
    return services;
  },

  /** Every service file's errors, each with `file: "apis/<file name>"` and its line. */
  get errors() {
    return errors;
  },

  /**
   * What the status bar shows of them (behaviour 29): one file's first error with its line, or,
   * for several files, one line that counts them and names `:api`.
   * @returns {ConfigError[]}
   */
  get statusErrors() {
    const broken = rows.filter((r) => r.errors.length);
    if (broken.length === 0) return [];
    if (broken.length === 1) {
      const e = /** @type {ConfigError} */ (broken[0]?.errors[0]);
      return [{ ...e, ...(e.file ? { file: shownName(e.file) } : {}) }];
    }
    return [{ file: APIS_DIR, path: "", message: `${broken.length} files with errors · :api` }];
  },

  /** The folder apis/'s path at the last read, "" while the feature is off. */
  get file() {
    return filePath;
  },

  /** `<profile>/vimma/api-index/`, where the compiled indexes are kept. */
  get cacheDir() {
    return cacheDir();
  },

  /**
   * A service's index with `only` applied: from memory, the cache, or a download or read and a
   * conversion in a worker (decision 9), with the error said when there is none.
   * @param {string} name
   * @param {{ force?: boolean }} [options]  force: fetch again (`:api refresh`), with the ETag
   * @returns {Promise<IndexResult>}
   */
  async index(name, { force = false } = {}) {
    // The pref may have turned off since the last poll, which is when the services are dropped.
    if (!ApiHost.enabled) return { error: "agent APIs are off (vimma.feature.agent_apis)" };
    const service = serviceNamed(name);
    if (!service) return { error: noService(name) };
    const location = locate(service);
    if (location.kind === "error") return { error: location.message };
    const key = cacheKeySource(location);
    let job = running.get(key);
    if (!job || force) {
      const fetching = fetchIndex(location, key, force).then(
        (r) =>
          "error" in r ? r : { index: r.entry.index, total: r.entry.index.operations.length },
        (e) => {
          console.error("vimma: API index failed", e);
          return { error: "the description could not be converted" };
        },
      );
      job = fetching;
      running.set(key, fetching);
      fetching.finally(() => {
        if (running.get(key) === fetching) running.delete(key);
      });
    }
    const r = await job;
    if ("error" in r) {
      problems.set(name, { spec: service.spec, message: r.error });
      return r;
    }
    problems.delete(name);
    return { index: selectOperations(r.index, service.only), total: r.total };
  },

  /**
   * `:api refresh <name>` (behaviour 26): the description fetched again, and what to say.
   * @param {string} name
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async refresh(name) {
    if (!serviceNamed(name)) return { text: noService(name), error: true };
    const r = await ApiHost.index(name, { force: true });
    if ("error" in r) return { text: `api ${name}: ${r.error}`, error: true };
    const count = operationsText({
      kept: r.index.operations.length,
      total: r.total,
      truncated: r.index.truncated,
    });
    return { text: `api ${name}: ${count}`, error: false };
  },

  /**
   * `:api list` (behaviour 26, decision 60) and about:vimma: each service file of the folder, by
   * name, with its state, and for a file that reads its base, auth, token state, write and
   * operation count when its index is cached, never downloading one; a file with an error is
   * listed with its first error and line, so no file is missing from the list.
   * @returns {Promise<ApiListRow[]>}
   */
  async list() {
    return Promise.all(
      rows.map(async (row) => {
        const s = row.service;
        const shown = shownPath(row.path);
        if (!s) {
          const e = /** @type {ConfigError} */ (row.errors[0]);
          return {
            fileName: row.fileName,
            name: serviceStem(row.fileName) ?? (row.fileName || APIS_DIR),
            file: shown,
            description: null,
            state: /** @type {const} */ ("error"),
            error: formatConfigError(e, row.fileName),
            base: null,
            auth: null,
            token: false,
            write: false,
            operations: null,
          };
        }
        const location = locate(s);
        const problem = problems.get(s.name);
        let operations = null;
        let error = problem?.spec === s.spec ? problem.message : null;
        if (location.kind === "error") error = location.message;
        else {
          const entry = await cached(cacheKeySource(location), { keep: false });
          if (entry) {
            operations = operationsText({
              kept: selectOperations(entry.index, s.only).operations.length,
              total: entry.index.operations.length,
              truncated: entry.index.truncated,
            });
          }
        }
        const json = ownDescription(s);
        return {
          fileName: row.fileName,
          name: s.name,
          file: shown,
          description: json ? shownPath(PathUtils.join(filePath, json)) : null,
          state: s.proposed ? /** @type {const} */ ("proposed") : /** @type {const} */ ("kept"),
          error,
          base: s.base,
          auth: s.auth,
          token: s.auth === "token" && (await ApiKeys.peek(s.name, s.origin)) !== false,
          write: s.write,
          operations,
        };
      }),
    );
  },

  /**
   * A service's operation count after `only` when its index is cached, never downloading one:
   * `vimma_api_find`'s list (behaviour 9). Null when there is none yet.
   * @param {string} name
   * @returns {Promise<number | null>}
   */
  async cachedCount(name) {
    const s = serviceNamed(name);
    if (!s || !ApiHost.enabled) return null;
    const location = locate(s);
    if (location.kind === "error") return null;
    const entry = await cached(cacheKeySource(location), { keep: false });
    return entry ? selectOperations(entry.index, s.only).operations.length : null;
  },

  /** Tests: forget the indexes in memory, as a new session starts without them. */
  forgetMemoryForTests() {
    memory.clear();
  },

  /** Tests: the cache, the memory and the failures emptied. */
  async clearCacheForTests() {
    memory.clear();
    problems.clear();
    await IOUtils.remove(cacheDir(), { recursive: true, ignoreAbsent: true });
  },
};

/** ApiHost.limits' values, set by tests only. */
const testLimits =
  /** @type {{ maxBytes: number | null, timeoutMs: number | null, replyBytes: number | null, callTimeoutMs: number | null }} */ ({
    maxBytes: null,
    timeoutMs: null,
    replyBytes: null,
    callTimeoutMs: null,
  });
