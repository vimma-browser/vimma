/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The services agents may call, from apis.toml beside config.toml (docs/specs/agent-apis.md,
// behaviours 1 and 26, decisions 9 and 18), behind vimma.feature.agent_apis. ConfigHost reads
// the file on its poll, as it reads routes.toml, and hands the text here: a file with an error
// keeps the last good services in force, and its errors go to the status bar with their line.
//
// A service's description is downloaded (or read, for a file path) here and converted in a
// worker (api-index-worker.mjs) only when it is first used or on `:api refresh <name>`, never when the
// file is read, so that no host learns of a service the user only listed. The compiled index,
// never the description, is cached in `<profile>/vimma/apis/`, named by a hash of the spec
// address and the converter's version, revalidated with the description's ETag at most once a
// day; in memory an index is dropped ten minutes after its last use.

import { APIS_FILE, parseApisFile } from "../core/apis-file.mjs";
import { appendProposal, namesBase } from "../core/api-propose.mjs";
import { ApiAgentError, CALL_TIMEOUT_MS, callResult } from "../core/api-agent.mjs";
import { MAX_REPLY_BYTES } from "../core/api-reply.mjs";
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
/**
 * apis.toml's one writer, which ConfigHost hands in (ADR-026: services/ reaches config/ through
 * an interface object): `append` runs `compute` on the file's text in ConfigHost's one edit queue
 * and writes its result atomically, never over a file changed meanwhile; `reload` reads the
 * files again.
 * @typedef {{ append: (compute: (text: string | null) => { text: string } | { error: string })
 *   => Promise<{ text: string } | { error: string }>, reload: () => Promise<void> }} ApisWriter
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
 * fetched from another origin than apis.toml names), refused at connect time when its peer is a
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
  `${service.name}'s entry in apis.toml or its token changed after the user was asked; ` +
  "nothing was sent";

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
const noService = (name) => `no service ${name} in ${APIS_FILE}`;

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
  /** Whether the feature is on (decision 18): off, apis.toml is not read and `:api` is hidden. */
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
      // Without the file no service is in force, so no index of one stays (P12).
      prune().catch((e) => console.error("vimma: cannot prune the API index cache", e));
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

  /**
   * ConfigHost hands in apis.toml's writer once, when it loads; a second writer is refused, so
   * no other module can put its own in the proposal's path.
   * @param {ApisWriter} files
   */
  connectFile(files) {
    if (writer) throw new Error("apis.toml already has its writer");
    writer = files;
  },

  /**
   * Adds the service an agent proposed, after the user's yes (behaviour 24): the description is
   * downloaded and indexed, then the five lines are appended to apis.toml only when the
   * description names `base`'s origin and has an operation, the file reads with no error, the name
   * is still free and the entry reads back as proposed (appendProposal), all checked again on the
   * file's text inside ConfigHost's edit queue, which writes nothing over a file changed
   * meanwhile. The files are then read again, so the service is in force for every connection.
   * @param {Proposal} p  as checkProposal accepted it
   * @returns {Promise<{ operations: number } | { error: string }>}
   */
  async addProposed(p) {
    if (!ApiHost.enabled) return { error: "agent APIs are off (vimma.feature.agent_apis)" };
    if (!writer) return { error: `${APIS_FILE} cannot be written yet; nothing was written` };
    if (serviceNamed(p.name)) {
      return { error: `${APIS_FILE} has a service named ${p.name} now; nothing was written` };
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
    const hook = Cu.isInAutomation ? ApiHost._duringProposalWriteForTests : null;
    const written = await writer.append((text) => {
      hook?.();
      return appendProposal(text, p);
    });
    if ("error" in written) {
      // The refusal reaches the agent: the file's path, which names the user's home folder,
      // becomes the file's name.
      const path = filePath || "\0";
      return { error: written.error.split(path).join(APIS_FILE) };
    }
    // The entry's first use reads the index from here rather than downloading it again.
    await save(indexed.entry);
    await writer.reload();
    return { operations };
  },

  /**
   * Tests only: runs inside the proposal's write, between reading apis.toml and renaming over it.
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
      // The store may have waited (a keyring): apis.toml may have changed meanwhile.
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
        error: `${name} takes no token: set auth = "token" in its entry in ${APIS_FILE} first`,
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
        text: `api ${name}: its base changed in ${APIS_FILE} while the field was open; nothing was stored`,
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
   * @returns {Promise<{ name: string, base: string, auth: string, token: boolean, line: number,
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
          token: s.auth === "token" && (await ApiKeys.peek(s.name, s.origin)) !== false,
          line: s.line,
          proposed: s.proposed,
          operations,
          error,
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
