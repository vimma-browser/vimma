/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The services agents may call, from apis.toml beside config.toml (docs/specs/agent-apis.md,
// behaviours 1 and 26, decisions 9 and 18), behind vimma.feature.agent_apis. ConfigHost reads
// the file on its poll, as it reads routes.toml, and hands the text here: a file with an error
// keeps the last good services in force, and its errors go to the status bar with their line.
//
// A service's description is downloaded (or read, for a file path) and converted in a worker
// (api-index-worker.mjs) only when it is first used or on `:api refresh <name>`, never when the
// file is read, so that no host learns of a service the user only listed. The compiled index,
// never the description, is cached in `<profile>/vimma/apis/`, named by a hash of the spec
// address and the converter's version, revalidated with the description's ETag at most once a
// day; in memory an index is dropped ten minutes after its last use.

import { APIS_FILE, parseApisFile } from "../core/apis-file.mjs";
import { MAX_DESCRIPTION_CHARS, selectOperations } from "../core/openapi-index.mjs";
import {
  DOWNLOAD_TIMEOUT_MS,
  IDLE_MS,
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
 * apis.toml as ConfigHost read it: null while the feature is off.
 * @typedef {null | { path: string } & ({ missing: true } | { text: string } | { problem: string })} ApisRead
 */

/**
 * A service's index with `only` applied, or why there is none.
 * @typedef {{ index: ApiIndex, total: number } | { error: string }} IndexResult
 */

/** @type {ApiService[]} the services in force: the last good read */
let services = [];
/** @type {ConfigError[]} */
let errors = [];
/** apis.toml's path at the last read, "" before one. */
let filePath = "";
/** @type {Map<string, { entry: CacheEntry, used: number }>} indexes in memory, by cache key */
const memory = new Map();
/** @type {Map<string, { spec: string, message: string }>} the last failed fetch, by service */
const problems = new Map();
/** @type {Map<string, Promise<IndexResult>>} the fetch running for a service, by cache key */
const running = new Map();
/** @type {number | null} */
let sweepTimer = null;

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

const cacheDir = () => PathUtils.join(PathUtils.profileDir, "vimma", "apis");
/** @param {string} key */
const cachePath = (key) => PathUtils.join(cacheDir(), `${sha256(key)}.json`);

/** @param {ApiService} service */
function locate(service) {
  const folder = filePath ? (PathUtils.parent(filePath) ?? "/") : "/";
  return specLocation(service, { folder, home: home() });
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
 * Deletes the cached indexes of services no longer in apis.toml (or of an older converter), so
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
    if (!kept.has(file)) await IOUtils.remove(file, { ignoreAbsent: true });
  }
}

/** @param {number} ms */
const seconds = (ms) => `${Math.round(ms / 100) / 10} s`;

/**
 * One job in a worker of its own, terminated when it answers or its time runs out.
 * @param {object} job
 * @returns {Promise<{ index: ApiIndex, etag: string | null } | { notModified: true } |
 *   { error: string }>}
 */
function runJob(job) {
  const ms = ApiHost.limits.timeoutMs ?? DOWNLOAD_TIMEOUT_MS;
  return new Promise((resolve) => {
    const worker = new ChromeWorker(WORKER_URL, { type: "module" });
    /** @param {{ index: ApiIndex, etag: string | null } | { notModified: true } | { error: string }} r */
    const done = (r) => {
      lazy.clearTimeout(timer);
      worker.terminate();
      resolve(r);
    };
    const timer = lazy.setTimeout(
      () =>
        done({ error: `the description took longer than ${seconds(ms)} to download and convert` }),
      ms,
    );
    worker.onmessage = (/** @type {MessageEvent} */ e) => {
      const r = e.data;
      if (r && typeof r.error === "string") done({ error: r.error });
      else if (r?.notModified === true) done({ notModified: true });
      else if (r && typeof r.index === "object" && r.index !== null) {
        done({ index: r.index, etag: typeof r.etag === "string" ? r.etag : null });
      } else done({ error: "the description could not be converted" });
    };
    worker.onerror = (/** @type {Event} */ e) => {
      e.preventDefault();
      done({ error: "the description could not be converted" });
    };
    worker.postMessage(job);
  });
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
  const maxBytes = ApiHost.limits.maxBytes ?? MAX_DESCRIPTION_CHARS;
  if (location.kind === "file") {
    const stamp = await fileStamp(location.path);
    if (!force && entry && stamp !== null && entry.etag === stamp) return { entry };
    const r = await runJob({ path: location.path, maxBytes });
    if ("error" in r) return r;
    if ("notModified" in r) return { error: "the description could not be converted" };
    const fresh = { key, etag: stamp, checked: now, index: r.index };
    await save(fresh);
    return { entry: fresh };
  }
  if (!force && entry && !isStale(entry.checked, now)) return { entry };
  const r = await runJob({ url: location.url, etag: entry?.etag ?? null, maxBytes });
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
/** @param {string} name */
const noService = (name) => `no service ${name} in ${APIS_FILE}`;

export const ApiHost = {
  /** Whether the feature is on (decision 18): off, apis.toml is not read and `:api` is hidden. */
  get enabled() {
    return Services.prefs.getBoolPref(AGENT_APIS_PREF, false);
  },

  /**
   * Test-only limits in place of the description's byte cap and the job's time; read only in
   * automation (`Cu.isInAutomation`).
   * @type {{ maxBytes: number | null, timeoutMs: number | null }}
   */
  limits: {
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
   * apis.toml as ConfigHost read it on a poll or `:source` (behaviour 1), or null while the
   * feature is off, which forgets every service and index in memory.
   * @param {ApisRead} read
   */
  fileRead(read) {
    if (read === null) {
      services = [];
      errors = [];
      filePath = "";
      memory.clear();
      problems.clear();
      running.clear();
      // The cache lists the services the user set up: nothing of it stays once the feature is off.
      IOUtils.remove(cacheDir(), { recursive: true, ignoreAbsent: true }).catch((e) =>
        console.error("vimma: cannot remove the API index cache", e),
      );
      return;
    }
    filePath = read.path;
    if ("missing" in read) {
      services = [];
      errors = [];
      return;
    }
    if ("problem" in read) {
      errors = [{ file: APIS_FILE, path: "", message: read.problem }];
      return;
    }
    const r = parseApisFile(read.text);
    errors = r.errors;
    if (r.services) {
      services = r.services;
      prune().catch((e) => console.error("vimma: cannot prune the API index cache", e));
    } else {
      console.error(
        `vimma: ${read.path} has ${r.errors.length} error(s); keeping the previous services`,
      );
    }
  },

  /** The services in force: the last good read of apis.toml. @returns {readonly ApiService[]} */
  get services() {
    return services;
  },

  /** The last read's errors, each with `file: "apis.toml"` and its line. */
  get errors() {
    return errors;
  },

  /** apis.toml's path at the last read, "" while the feature is off. */
  get file() {
    return filePath;
  },

  /** `<profile>/vimma/apis/`, where the compiled indexes are kept. */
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
   * `:api`'s list (behaviour 26), for about:vimma: each service with its operation count when
   * its index is cached, never downloading one.
   * @returns {Promise<{ name: string, base: string, auth: string, line: number,
   *   proposed: boolean, operations: string | null, error: string | null }[]>}
   */
  async list() {
    return Promise.all(
      services.map(async (s) => {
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
        return {
          name: s.name,
          base: s.base,
          auth: s.auth,
          line: s.line,
          proposed: s.proposed,
          operations,
          error,
        };
      }),
    );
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
const testLimits = /** @type {{ maxBytes: number | null, timeoutMs: number | null }} */ ({
  maxBytes: null,
  timeoutMs: null,
});
