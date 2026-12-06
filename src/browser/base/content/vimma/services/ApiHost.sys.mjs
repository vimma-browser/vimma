/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The services agents may call, one file each in the folder apis/ beside config.toml
// (docs/specs/agent-apis.md, behaviours 26 to 29, decisions 9, 18 and 27). ConfigHost reads the
// folder on its poll, as it reads routes.toml, and hands the texts here: a file with an error
// puts only its own service out of force, and its errors go to the status bar with their line.
//
// A service's description is downloaded (or read, for a file path) here and converted in a
// worker (api-index-worker.mjs) only when it is first used or on `:api refresh <name>`, never when the
// file is read, so that no host learns of a service the user only listed. The compiled index,
// never the description, is cached in `<profile>/vimma/api-index/`, named by a hash of the spec
// address and the converter's version, revalidated with the description's ETag at most once a
// day; in memory an index is dropped ten minutes after its last use.
//
// A service can also be tried (behaviours 30 to 34, decisions 28, 29, 35 and 36): held in memory
// only, with its index, never written to apis/ or the cache, read-only, for the agent connection
// whose proposal it was, or for every connection after `:api add`. A try ends with its
// connection, `:mcp revoke`, `:api drop` and a restart; `:api keep` writes its file while it runs
// and after it ended, until Vimma quits. A try of `:api add` may hold a token the user typed, in
// memory only, until it ends (behaviour 45, decision 38); an agent's try never holds one.
//
// The user's `:api confirm`, `:api set <name> write` and the token step that sets `auth` rewrite
// one line of a kept service's file through ConfigHost's writer (behaviours 43 to 45).

import {
  APIS_DIR,
  MAX_SERVICES,
  editServiceFile,
  isServiceName,
  onlyAfter,
  overError,
  parseServiceFile,
  removedStems,
  serviceFileName,
  serviceStem,
  signsIn,
  needsWords,
  tokenHeaderProblem,
} from "../core/apis-file.mjs";
import {
  addBase,
  checkAddSpec,
  checkProposal,
  derivedName,
  NO_SIGN_IN,
  namesBase,
  proposalFile,
  proposalFileText,
  proposalScope,
  scopeProblem,
  signInOf,
  takenAs,
  widening,
} from "../core/api-propose.mjs";
import {
  SEEN_ID,
  TRIED_ID,
  checkRename,
  confirmSeenNotice,
  onlyNotice,
  shownName,
  unusedTokens,
} from "../core/api-list.mjs";
import {
  ApiAgentError,
  CALL_TIMEOUT_MS,
  callResult,
  callSave,
  noSiteCookie,
  signInAgain,
  siteMessage,
} from "../core/api-agent.mjs";
import {
  derivedHeaders,
  derivedParamText,
  derivedParamValues,
  derivedReads,
  derivedSourceFields,
  derivedStorage,
  derivedText,
  sentCookies,
  storageKey,
} from "../core/recorded-derive.mjs";
import { buildRecordedRequest } from "../core/recorded-request.mjs";
import { isJsonType } from "../core/recorded-shape.mjs";
import { ApiReplyError, MAX_REPLY_BYTES, joinSave, readsAsJson } from "../core/api-reply.mjs";
import { followPages, pageFailure, pageRequest, remainText } from "../core/api-pages.mjs";
import { ApiRequestError, sentUrl } from "../core/api-request.mjs";
import { ApiRates, backOffOf, batchWaitOf } from "../core/api-rate.mjs";
import { formatConfigError } from "../core/config.mjs";
import {
  MAX_DESCRIPTION_CHARS as MAX_RECORDED_CHARS,
  MAX_RECORDED_OPERATIONS,
  RECORDED_SUFFIX,
  descriptionText,
  isOwnHost,
  needsCookie,
  readDescription as readRecordedText,
  routeOf,
} from "../core/recorded-description.mjs";
import { ALLOWANCE_WRITES, RECORDED_ALLOWANCE_WRITES } from "../core/api-allowance.mjs";
import { RecordedCounts, ageWarning } from "../core/recorded-caps.mjs";
import { driftOf, driftStep, replyFits, staleError } from "../core/recorded-drift.mjs";
import { recordedIndex, takesValue } from "../core/recorded-index.mjs";
import { searchName } from "../core/api-words.mjs";
import {
  diffValues,
  droppedRelabels,
  idList,
  narrowedOnly,
  narrowedReadOps,
  recordedAgain,
} from "../core/recorded-diff.mjs";
import {
  checkPicked,
  checkRecordedProposal,
  keptWrite,
  recordedFileText,
  recordedKeepNotice,
  recordedWriteOnNotice,
} from "../core/recorded-propose.mjs";
import { keptFor } from "../core/recorded-constants.mjs";
import { ApiKeys } from "./ApiKeys.sys.mjs";
import { API_RECORD_PREF, ApiRecorder } from "./ApiRecorder.sys.mjs";
import { ApiNet } from "./api-net.mjs";
import {
  MAX_DESCRIPTION_CHARS,
  atBase,
  isRead,
  outsideWithin,
  selectOperations,
} from "../core/openapi-index.mjs";
import {
  DOWNLOAD_TIMEOUT_MS,
  IDLE_MS,
  basicSecrets,
  checkBasic,
  checkToken,
  checkExpiry,
  dayBefore,
  expiryNotice,
  expiryStage,
  expiryStored,
  laterStage,
  localDay,
  cacheEntryText,
  cacheKeySource,
  isStale,
  operationChanges,
  operationsSeen,
  operationsSeenText,
  newOperationsNotice,
  readOperationsSeen,
  operationsText,
  readCacheEntry,
  refreshNotice,
  specLocation,
} from "../core/api-services.mjs";

/** @import { ApiService } from "../core/apis-file.mjs" */
/** @import { ConfigError } from "../core/config.mjs" */
/** @import { RecordedDescription } from "../core/recorded-description.mjs" */
/** @import { NotCovered } from "../core/recorded-uncovered.mjs" */
/** @import { RecordedProposal } from "../core/recorded-propose.mjs" */
/** @import { RecordedDiff } from "../core/recorded-diff.mjs" */
/** @import { RecordedView } from "../core/api-list.mjs" */
/** @import { ApiIndex } from "../core/openapi-index.mjs" */
/** @import { CacheEntry, OperationsSeen, SpecLocation } from "../core/api-services.mjs" */
/** @import { ApiRequest } from "../core/api-request.mjs" */
/** @import { Secrets } from "../core/api-reply.mjs" */
/** @import { NetResult } from "./api-net.mjs" */
/** @import { Proposal, ProposalValues, SignIn, SignInKeys, Widening } from "../core/api-propose.mjs" */
/** @import { KeptValueLines, ServiceLineEdit } from "../core/apis-file.mjs" */
/**
 * @typedef {ReturnType<typeof callSave> & { save?: undefined } | { header: string, status: number,
 *   save: { file: import("../core/agent-save.mjs").PreparedSave, columns: string[] | null,
 *   pages: number, remain: string }, page?: undefined, body?: undefined, next?: undefined,
 *   retryAfter?: undefined, problem?: undefined }} CallResult
 *   a reply; with `save_as` first a page to save (callSave), then the file of every page
 *   (savePages): `pages` read, and `remain`, why following stopped before the last, or ""
 */
/**
 * What ApiHost.call returns.
 * @typedef {({ net: string, result: CallResult } | { net: string, error: string })
 *   & { pause?: ServicePause, status?: number, sent?: true, tokenRefused?: boolean,
 *   retryIn?: number, refusal?: import("../core/api-rate.mjs").ApiRefusal, fits?: boolean }}
 *   CallOutcome
 *   `refusal`: a save's next page the rates refused (SaveFollow.before), or a recorded call's
 *   day's cap filled while it waited, said as `busy`; `fits`: a recorded call's reply fits its
 *   description (recordedReply)
 */
/**
 * @typedef {object} SaveFollow  what agent-commands does for each page after the first
 *   (docs/specs/agent-export.md behaviour 20)
 * @property {() => import("../core/api-rate.mjs").ApiRefusal | null} before  counts the page
 *   as a read against the rates, or says why it may not be sent
 * @property {(got: { status?: number, pause?: ServicePause, tokenRefused?: boolean }) => void}
 *   after  counts its reply towards the run of failures and says a pause or a refused token
 * @property {() => boolean} live  the connection that asked is still open
 */
/** @import { ApiListRow, ApiViewData, UnusedToken, ViewToken } from "../core/api-list.mjs" */
/** @import { ServicePartial } from "../core/apis-file.mjs" */
/** @import { ConnId } from "../core/agent.mjs" */
/** @import { ServicePause } from "../core/api-rate.mjs" */

const lazy = /** @type {Lazy<"clearTimeout" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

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
 * (the first MAX_SERVICES `.toml` files by name) and those past them.
 * @typedef {{ dir: string, names: string[], files: ServiceFileRead[], over: string[] }}
 *   ApisRead
 */
/**
 * One file of the folder, as `:api list` shows it (decision 60): its service when it reads, or its
 * errors, with what could still be read for the service's view (behaviour 60).
 * @typedef {{ fileName: string, path: string, service: ApiService | null,
 *   errors: ConfigError[], partial?: ServicePartial }} ServiceRow
 */

/**
 * A service's index with `only` applied, or why there is none.
 * `total`: its operations before `only`, after those left out for their servers, which `outside`
 * counts (behaviour 54). `failed`: the download or conversion that failed while the last good
 * index stays in force (behaviour 65). `unseen`: on a forced fetch (`:api refresh`), the
 * operations under `only` not seen since the approval, when this fetch brought one (behaviour 56).
 * @typedef {{ index: ApiIndex, total: number, outside: number, failed?: string, unseen?: number }
 *   | { error: string }} IndexResult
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
/**
 * The service files Vimma is writing, moving or removing now, with how many writes hold each
 * (decision 61). A poll can list the folder before the write and hand its read in after the seen
 * record changed, as late as just before the write's own read of the folder; that read must
 * neither drop such a name from the record, which made the file new to the next read, nor say a
 * file of that name, which may be the one Vimma just moved away.
 * @type {Map<string, number>}
 */
const writing = new Map();
/** @type {Set<(name: string) => void>} told when the user removes a service (decision 59) */
const removedListeners = new Set();
/**
 * Told when a kept service's entry or token changes (agent-apis behaviour 41): its file read
 * differently, went, or its token was entered, forgotten or moved.
 * @type {Set<(name: string) => void>}
 */
const changedListeners = new Set();
/** @type {Set<() => void>} told after each read of the folder (ApiHost.onRead) */
const readListeners = new Set();
/**
 * Each kept service's revision, by name: bumped whenever its entry reads differently or goes,
 * and whenever its token changes, so that a standing write allowance holds only while both are
 * as they were when the user pressed `m` (behaviour 41).
 * @type {Map<string, number>}
 */
const revisions = new Map();

/**
 * A kept service's entry or token changed: its revision moves on and the listeners are told.
 * @param {string} name
 */
function serviceChanged(name) {
  revisions.set(name, (revisions.get(name) ?? 0) + 1);
  for (const listener of changedListeners) {
    try {
      listener(name);
    } catch (e) {
      console.error("vimma: changed-service listener", e);
    }
  }
}
/** @type {Map<string, { entry: CacheEntry, used: number }>} indexes in memory, by cache key */
const memory = new Map();
/** How long a failed download of a stale description is not tried again for an agent's call. */
const RETRY_MS = 5 * 60 * 1000;
/**
 * The last failed download of a description, by cache key: when, and why (P12, RETRY_MS).
 * @type {Map<string, { at: number, reason: string }>}
 */
const failedAt = new Map();
/**
 * The last failed fetch of each service's description, by name, until one succeeds: its `spec`,
 * why, and since when (behaviour 65). Held in memory, as a pause is.
 * @type {Map<string, { spec: string, message: string, since: number }>}
 */
const problems = new Map();
/**
 * The fetch running for a service, by cache key; `fetched`: it downloaded, read or renewed the
 * index (fetchIndex).
 * @type {Map<string, Promise<{ index: ApiIndex, failed?: string, fetched?: boolean }
 *   | { error: string }>>}
 */
const running = new Map();
/** @type {number | null} */
let sweepTimer = null;
/**
 * A service tried in memory (behaviours 31 to 34): the service as its kept file would read, its
 * index, whose try it is (an agent connection, or null for `:api add`'s, which is every
 * connection's), what `:api` calls who tried it, whether the try ended (it is then kept until
 * Vimma quits only so that `:api keep` can still write it), and whether its file would carry
 * `proposed = true`. `token` is the token the user typed for a try of `:api add`, held here alone
 * until the try ends or `:api keep` stores it (behaviour 45), with its dates; never an agent's.
 * A try of a recorded proposal (docs/specs/recorded-apis.md behaviour 18) holds the seen list's
 * `description` it was approved from, which `:api keep` writes beside its file.
 * @typedef {{ service: ApiService, entry: CacheEntry, owner: ConnId | null, by: string,
 *   ended: boolean, proposed: boolean, token: string | null,
 *   dates: { expires: string | null } | null, description?: RecordedDescription }} Try
 * @type {Map<string, Try>} every try, by name
 */
const tries = new Map();
/**
 * A kept service an agent widened (behaviours 37 and 55, decision 48): the service as its file
 * read when the user answered `t`, the widened one (that file's values with the union of `only`
 * and the new `purpose`), which is in force for `owner` alone while the file still reads as
 * `base`, what `:api` calls that agent, and whether the widening ended (it is then kept until
 * Vimma quits only so that `:api keep` can still write it). An agent's own try is widened in
 * place instead (its Try's service), since it has no file.
 * @typedef {{ base: ApiService, service: ApiService, owner: ConnId, by: string,
 *   ended: boolean }} Widened
 * @type {Map<string, Widened>} at most one widening a service, by name
 */
const widenings = new Map();
/**
 * The new names of the renames that run (behaviour 75): taken for a proposal, a try and `:api add`
 * until the folder is read again, so that none starts under a name a rename is moving a file to.
 * @type {Set<string>}
 */
const renaming = new Set();
/**
 * The tokens a reply with status 401 refused (behaviour 63), by tokenKey: the origin the refused
 * request went to and when the last 401 came. Held in memory only, so after a restart the next
 * 401 sets it again; it holds no part of the token.
 * @type {Map<string, { origin: string, at: number }>}
 */
const refusals = new Map();
/**
 * Each token's generation, by tokenKey: bumped whenever the token is entered, forgotten, moved
 * or ends, so that a reply to a request sent with the token before cannot mark or clear the one
 * after it (review of behaviour 63).
 * @type {Map<string, number>}
 */
const tokenGens = new Map();
/**
 * The generation whose refusal was said, by tokenKey: the notice is said once for a token
 * entered, so that an agent cannot make Vimma repeat it by clearing the mark with a reply below
 * 400 and setting it again (review of behaviour 63).
 * @type {Map<string, number>}
 */
const refusalSaid = new Map();

/**
 * The key of a service's token: its name for a stored token, `tried:<name>` for a try's held in
 * memory, so that a try's refusal never shows on a kept service of the same name.
 * @param {string} name @param {boolean} tried
 */
const tokenKey = (name, tried) => (tried ? `${TRIED_ID}${name}` : name);

/** @param {string} key */
const tokenGen = (key) => tokenGens.get(key) ?? 0;

/**
 * A token entered, forgotten, moved or ended: its refusal goes, and a reply to a request sent
 * with it before says nothing about the one after.
 * @param {string} key
 */
function tokenChanged(key) {
  tokenGens.set(key, tokenGen(key) + 1);
  refusals.delete(key);
  // A kept service's token is stored under its name; a try's, under TRIED_ID, has no allowance.
  if (!key.startsWith(TRIED_ID)) serviceChanged(key);
}

/**
 * When a 401 last refused the token under `key` (behaviour 63), or null: only for the origin
 * its service's `base` names now.
 * @param {string} key @param {string} origin
 */
function refusedAt(key, origin) {
  const r = refusals.get(key);
  return r && r.origin === origin ? r.at : null;
}

/**
 * Notes the status of a reply to a request that carried the token under `key` (behaviour 63),
 * sent while the token was of generation `gen`: a 401 marks it, and any status below 400 ends
 * the mark; other failures leave it, and a reply to an older token says nothing.
 * @param {string} key @param {string} origin @param {number} gen @param {number} status
 * @param {number} now
 * @returns {boolean} whether to say the refusal: the first time for this token
 */
function noteTokenStatus(key, origin, gen, status, now) {
  if (gen !== tokenGen(key)) return false;
  if (status === 401) {
    refusals.set(key, { origin, at: now });
    if (refusalSaid.get(key) === gen) return false;
    refusalSaid.set(key, gen);
    return true;
  }
  if (status < 400 && refusedAt(key, origin) !== null) refusals.delete(key);
  return false;
}
/**
 * Bumped by `:mcp revoke`: a try whose download began before a revoke is not started after it
 * (decision 36, review of Delivery 10).
 */
let revokes = 0;
/**
 * An agent's proposal once its description is read, before its question (decision 31): the
 * index, how many of its operations `only` keeps of how many, and the count of `:mcp revoke`s
 * when the download began, so a revoke while the question waits ends it.
 * @typedef {{ entry: CacheEntry, scope: { kept: number, total: number }, revokes: number }}
 *   PreparedProposal
 */
/**
 * A widening before its question (behaviours 37 and 55): what it adds, the service it widens (a
 * kept file's as read, or the agent's own try), what that service may do in the question's
 * words, and the count of `:mcp revoke`s when it was checked.
 * `current`: the service as the agent saw it then, so that a second widening answered after a
 * first one changed it is refused rather than replacing it.
 * @typedef {{ widen: Widening, base: ApiService, current: ApiService, tried: Try | null,
 *   access: string, revokes: number }} PreparedWidening
 */
/**
 * An agent's proposal of operations of a recording, checked before its question
 * (docs/specs/recorded-apis.md behaviours 16 and 19): the proposal, the ids it adds, the
 * description it names them in (the seen list, or a kept or tried service's), and for a widening
 * the service it widens as the agent saw it (`current`), the kept file it was read from
 * (`base`) or the agent's own try (`tried`); `keepWrites`: `:api keep` of the widening then
 * leaves writes on (behaviour 19); `keeps`: `k` may keep the widening, which widens a kept file
 * by exactly what it adds (decision 70); `writesOff`: it adds a write that its keep leaves off;
 * `carried`: the values of the service in force that the added operations take (behaviour 61),
 * which its question lists; the count of `:mcp revoke`s when it was checked.
 * @typedef {{ proposal: RecordedProposal, adds: string[], description: RecordedDescription,
 *   current: ApiService | null, base: ApiService | null, tried: Try | null,
 *   keepWrites: boolean, keeps: boolean, writesOff: boolean,
 *   carried: { headers: [string, string][], defaults: [string, string | number | boolean][] }
 *     | null, revokes: number }} PreparedRecorded
 */
/**
 * A new recording of a kept recorded service, compared with its kept description and waiting
 * for the user's `y` (recorded-apis behaviour 30 and decision 62, RA13): the service as its file
 * read when the question was asked, both descriptions, the one a `y` writes (`merged`: the kept
 * operations with those the new recording saw replaced), their diff, and `only` and `read_ops`
 * as a `y` leaves them, which hold no id the old ones did not; `dropped`, the ids of `read_ops`
 * whose label a `y` drops (an operation changed or new: decision 20), which the question names;
 * `stale`, the service's stale ids when it was asked, which `n` names. The diff's `values` are
 * the lines of `[defaults]` and `[headers]` a `y` writes (behaviour 60), each of which the
 * question shows.
 * @typedef {{ name: string, service: ApiService, kept: RecordedDescription,
 *   fresh: RecordedDescription, merged: RecordedDescription, diff: RecordedDiff,
 *   only: string[], readOps: string[], dropped: string[], stale: string[] }} PreparedReplace
 */
/**
 * A description `:api add` downloaded and checked, waiting for the user's answer, with how it
 * says to sign in (behaviour 46) and how many operations its servers place elsewhere than base
 * (behaviour 54).
 * @typedef {{ proposal: Proposal, entry: CacheEntry, operations: number, outside: number,
 *   signIn: SignIn }} PreparedAdd
 */
/**
 * The folder apis/'s one writer, which ConfigHost hands in (ADR-026: services/ reaches config/
 * through an interface object), every step in ConfigHost's one edit queue: `create` writes a new
 * file from `compute` (handed "" when the name is taken, null when it is free) and never over one,
 * with `beside` first when given (a recorded service's description, recorded-apis behaviour 21),
 * which it takes back when the file cannot be written;
 * `trash` moves files aside to their removed names; `restore` brings the newest removed copies
 * back; `rename` moves one file to a free name when `check` accepts its text as read now; `edit`
 * rewrites one file in place with what `compute` makes of its text as read now (behaviours 43 to
 * 45), never a file that is gone nor one over `maxBytes` (a service file's cap by default);
 * `reload` reads the folder again.
 * @typedef {{
 *   dir: () => string,
 *   create: (fileName: string, compute: (text: string | null) => { text: string } | { error: string },
 *     beside?: { fileName: string, text: string }) => Promise<{ text: string } | { error: string }>,
 *   trash: (fileNames: string[]) => Promise<{ moved: [string, string][] } | { error: string }>,
 *   restore: (fileName: string, withIt: string[])
 *     => Promise<{ restored: string[], kept: string[] } | { error: string }>,
 *   rename: (fromFile: string, toFile: string, check: ((text: string) => boolean) | null)
 *     => Promise<{ ok: true } | { error: string }>,
 *   edit: (fileName: string, compute: (text: string) => { text: string } | { error: string },
 *     maxBytes?: number) => Promise<{ ok: true } | { error: string }>,
 *   reload: () => Promise<void>,
 * }} ApisWriter
 * @type {ApisWriter | null}
 */
let writer = null;

const home = () => Services.dirsvc.get("Home", Ci.nsIFile).path;

/**
 * Whether recorded services may be in force (docs/specs/recorded-apis.md decision 16): a file
 * with `source = "recorded"` is that file's error while vimma.feature.api_record is off.
 */
const recordedOn = () => Services.prefs.getBoolPref(API_RECORD_PREF, false);
/** @param {Pick<ApiService, "source"> | null | undefined} s */
const isRecorded = (s) => s?.source === "recorded";
/**
 * A service file read as the folder's reader reads it, recorded services allowed while the
 * feature is on.
 * @param {string} fileName @param {string} text
 */
const parseFile = (fileName, text) => parseServiceFile(fileName, text, { recorded: recordedOn() });
/** A recorded service's description beside its file (recorded-apis behaviour 21). @param {string} name */
const recordedName = (name) => `${name}${RECORDED_SUFFIX}`;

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

/** Tests: the local date in place of the clock's (setTodayForTests). @type {string | null} */
let todayForTests = null;
/** The local calendar's date now, as a token's expiry date is typed (behaviour 76). */
const today = () => todayForTests ?? localDay(new Date());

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

/**
 * Runs `write`, which ends by reading the folder again (readAgain), with `fileNames` held as
 * Vimma's own (`writing`). Once the write is done, the seen record must match the folder for
 * each of them, which a held read does not check: a file a read meanwhile found and that is not
 * seen took the name while Vimma wrote, and is not Vimma's; a name seen but gone from the folder
 * would leave a later file of that name unsaid. Either way the folder is read again, so the first
 * is said once and the second leaves the record.
 * @template T
 * @param {string[]} fileNames @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
async function asVimmaWrite(fileNames, write) {
  for (const f of fileNames) writing.set(f, (writing.get(f) ?? 0) + 1);
  try {
    return await write();
  } finally {
    for (const f of fileNames) {
      const n = (writing.get(f) ?? 1) - 1;
      if (n > 0) writing.set(f, n);
      else writing.delete(f);
    }
    const known = await loadSeen();
    const differs = fileNames.some(
      (f) => !writing.has(f) && known.has(f) !== rows.some((r) => r.fileName === f),
    );
    // Caught here: a failed read must not replace the write's own result.
    if (differs && writer) {
      await writer.reload().catch((e) => console.error("vimma: apis/ not read again", e));
    }
  }
}

/**
 * Reads the folder again at the end of one of Vimma's writes.
 * @param {ApisWriter} w
 */
async function readAgain(w) {
  // Tests: a poll that listed the folder before the write lands here, as one in flight would.
  if (Cu.isInAutomation) await ApiHost._beforeReadAgainForTests?.();
  await w.reload();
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
 * Where the operations approved under each service's `only` are kept (behaviour 56): the
 * profile's, since they are state and not configuration (decision 49).
 */
const opsSeenPath = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-operations-seen.json");
/** @type {Map<string, OperationsSeen> | null} by service name, once read */
let opsSeen = null;
/** @type {Promise<void>} the last write, so that two never interleave */
let opsSeenWrite = Promise.resolve();
/** @type {string[]} the notices of new operations a revalidation found, not yet said */
let newOperations = [];

/** @returns {Promise<Map<string, OperationsSeen>>} */
async function loadOpsSeen() {
  if (opsSeen) return opsSeen;
  /** @type {Map<string, OperationsSeen>} */
  let read;
  try {
    read = readOperationsSeen(await IOUtils.readUTF8(opsSeenPath()));
  } catch {
    read = new Map();
  }
  // Another call may have read it meanwhile and changed it since.
  opsSeen ??= read;
  return opsSeen;
}

function saveOpsSeen() {
  const write = async () => {
    if (!opsSeen) return;
    try {
      const path = opsSeenPath();
      await IOUtils.makeDirectory(PathUtils.parent(path) ?? "/", {
        createAncestors: true,
        permissions: DIR_MODE,
      });
      await IOUtils.writeUTF8(path, operationsSeenText(opsSeen), { tmpPath: `${path}.tmp` });
      await IOUtils.setPermissions(path, FILE_MODE);
    } catch (e) {
      console.error("vimma: cannot write the API operations seen", e);
    }
  };
  opsSeenWrite = opsSeenWrite.then(write);
  return opsSeenWrite;
}

/**
 * What a record of operations seen is approved under: the `spec`, `only` and `base` the file
 * says, since `base` decides which operations its servers leave out (behaviour 54), so that a
 * scope the user changed, by hand or with `:api set` or `:api keep`, starts a new record.
 * @param {ApiService} service
 */
const opsScope = (service) => sha256(JSON.stringify([service.spec, service.only, service.base]));

/**
 * The ids of the operations a service puts in force: at its `base` (behaviour 54), then under
 * its `only`.
 * @param {ApiIndex} index  the description's whole index @param {ApiService} service
 */
const inForceIds = (index, service) =>
  selectOperations(serviceIndex(index, service), service.only).operations.map((o) => o.id);

/**
 * The operations a kept service with `only` puts in force, checked against its record and the
 * record written again when that changed (behaviour 56); null for a service without `only`,
 * which keeps every operation, so nothing it adds is outside what was approved.
 * @param {ApiService} service @param {ApiIndex} index  the whole index, before `only`
 */
async function noteOperations(service, index) {
  if (!service.only.length) return null;
  const all = await loadOpsSeen();
  // A call that started before the file was removed, renamed or edited writes no record for
  // what is no longer in force.
  if (!sameService(serviceNamed(service.name), service)) return null;
  const ids = inForceIds(index, service);
  const r = operationsSeen(all.get(service.name) ?? null, opsScope(service), ids);
  if (r.changed) {
    all.set(service.name, r.record);
    await saveOpsSeen();
  }
  return r;
}

/**
 * The ids a kept service with `only` holds in its cached index (behaviour 56), or null when no
 * index is cached or the service has no `only`. Read without a download.
 * @param {ApiService} service
 */
async function cachedIds(service) {
  if (!service.only.length) return null;
  const location = locate(service);
  if (location.kind === "error") return null;
  const entry = await cached(cacheKeySource(location), { keep: false });
  return entry ? inForceIds(entry.index, service) : null;
}

/**
 * `ids`, read when the command started, recorded as the operations approved (behaviour 56), so
 * that an operation a revalidation brought meanwhile stays counted rather than approved unseen.
 * @param {ApiService} service @param {readonly string[]} ids
 */
async function recordSeen(service, ids) {
  const all = await loadOpsSeen();
  const known = all.get(service.name);
  const scope = opsScope(service);
  all.set(service.name, {
    scope,
    seen: [...ids],
    known: known?.scope === scope ? known.known : [...ids],
  });
  await saveOpsSeen();
}

/**
 * The operations added and gone since they were approved, read from the record without writing
 * it, for the list and the view; null without a record of this scope.
 * @param {ApiService} service @param {ApiIndex} index
 */
async function opsSinceApproved(service, index) {
  if (!service.only.length) return null;
  const record = (await loadOpsSeen()).get(service.name);
  if (!record || record.scope !== opsScope(service)) return null;
  const ids = inForceIds(index, service);
  const { added, gone } = operationsSeen(record, record.scope, ids);
  return { added, gone };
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

/** Whether a service in force in apis/ has the index `key`, as prune() keeps them. @param {string} key */
function keptKey(key) {
  return services.some((s) => {
    const location = locate(s);
    return location.kind !== "error" && cacheKeySource(location) === key;
  });
}

/** @param {CacheEntry} entry */
async function saveEntry(entry) {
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
 * A description at an address that cannot be had, or no longer indexes, leaves the last good
 * index in force and in the cache, with why (`failed`), because a description's server being down
 * says nothing about the API (decision 56). A description file beside the service file is the
 * user's own, as the service file is (decision 27), so an error there has no index.
 * `fetched`: the index was downloaded, read or renewed now, so a failure before it is over.
 * @param {SpecLocation} location @param {string} key @param {boolean} force  `:api refresh`
 * @returns {Promise<{ entry: CacheEntry, failed?: string, fetched?: true } | { error: string }>}
 */
async function fetchIndex(location, key, force) {
  // A download can end after its service left apis/: the index then serves only the call that
  // waited for it, and is not written where prune(), which runs on the next change of the folder,
  // would be the only thing to delete it (P12).
  const save = async (/** @type {CacheEntry} */ e) => {
    if (keptKey(key)) await saveEntry(e);
    else remember(key, e);
  };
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
    return { entry: fresh, fetched: true };
  }
  if (!force && entry && !isStale(entry.checked, now)) return { entry };
  // P12: while its server fails, a stale index is not downloaded again for each agent's call.
  const last = failedAt.get(key);
  if (!force && entry && last && now - last.at < RETRY_MS) return { entry, failed: last.reason };
  const r = await runJob({ location, etag: entry?.etag ?? null });
  // A forced refresh that started later and succeeded first stays in force: an older job's
  // outcome neither replaces its index nor marks the description unreachable after it.
  const latest = await cached(key, { keep: false });
  if (latest && latest.checked > now) return { entry: latest, fetched: true };
  if ("error" in r) {
    failedAt.set(key, { at: now, reason: r.error });
    return entry ? { entry, failed: r.error } : r;
  }
  failedAt.delete(key);
  if ("notModified" in r) {
    if (!entry) return { error: "the description's server answered 304 to a first download" };
    const renewed = { ...entry, checked: now };
    await save(renewed);
    return { entry: renewed, fetched: true };
  }
  const fresh = { key, etag: r.etag, checked: now, index: r.index };
  await save(fresh);
  return { entry: fresh, fetched: true };
}

/** @param {string} name */
const serviceNamed = (name) => services.find((s) => s.name === name) ?? null;

/**
 * Writes a widening of the kept file `base` (agent-apis behaviour 55, decision 48; recorded-apis
 * decision 70) by rewriting that file's `only` and `purpose` lines to `service`'s, whoever wrote
 * it; for a recorded file, `write = true` only when the widening adds a write to an `only` that
 * held none (behaviour 19, decision 27), else `write` stays as the user left it. The notice is a
 * keep's (behaviour 18).
 * `recheck`, run after the last wait and before the edit, refuses it with its text.
 * @param {ApiService} base @param {Pick<ApiService, "only" | "purpose">} service
 * @param {() => string | null} [recheck]
 * @returns {Promise<{ text: string, error: boolean }>}
 */
async function writeWidening(base, service, recheck = () => null) {
  const name = base.name;
  /** @type {ServiceLineEdit[]} */
  const edits = [
    { key: "only", value: service.only },
    { key: "purpose", value: service.purpose },
  ];
  /** @type {ApiIndex | null} */
  let recordedIndexNow = null;
  if (isRecorded(base)) {
    const r = await keptRecorded(base);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    recordedIndexNow = r.index;
    const isWrite = (/** @type {string} */ id) => recordedWrite(r.index, id);
    const write = keptWrite({
      write: base.write,
      keptWrites: base.only.filter(isWrite).length,
      addedWrites: (service.only ?? []).filter((id) => !base.only.includes(id) && isWrite(id))
        .length,
    });
    if (write !== base.write) edits.push({ key: "write", value: write });
  }
  const refused = recheck();
  if (refused) return { text: `${name}: ${refused}`, error: true };
  // The list the widening's question showed is written whole, as one line.
  const r = await editKept(base, edits, { joinLists: true });
  if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
  const now = serviceNamed(name);
  if (recordedIndexNow && now) return { text: keptNotice(now, recordedIndexNow), error: false };
  return {
    text: `${name}: widening kept in ${APIS_DIR}/${name}.toml, its only and purpose lines rewritten`,
    error: false,
  };
}

/**
 * `k` on a kept recorded service's widening (decision 70): refused as its `t` is when the user
 * ended every grant, the file or the agent's widening changed, or another agent widens it, and
 * when what the keep would add to the file is no longer what the question listed; else written
 * by writeWidening. A widening `owner` tried before is ended, since the file now holds this one.
 * @param {PreparedRecorded} prepared @param {ConnId | null} owner
 * @returns {Promise<{ operations: number, notice: string } | { error: string }>}
 */
async function keepWidened(prepared, owner) {
  const p = prepared.proposal;
  if (!recordedOn()) return { error: "recorded APIs are off; nothing was written" };
  if (revokes !== prepared.revokes) {
    return { error: "the user ended every agent's grant and try meanwhile; nothing was written" };
  }
  const changedNow = { error: `${p.name} changed while the user was asked; nothing was written` };
  const kept = serviceNamed(p.name);
  const base = prepared.base;
  if (!kept || !base || !sameService(kept, base) || !prepared.current) return changedNow;
  if (!sameService(liveWidening(p.name, owner)?.service ?? kept, prepared.current)) {
    return changedNow;
  }
  if (
    !sameIds(
      p.only.filter((id) => !kept.only.includes(id)),
      prepared.adds,
    )
  )
    return changedNow;
  // The ids the question named are read in the description it was built from: a new recording
  // accepted meanwhile may give them other requests, or make a read a write.
  const now = await keptRecorded(kept);
  if ("error" in now || now.description !== prepared.description) return changedNow;
  const mine = widenings.get(p.name);
  // Checked after the last wait, so that another agent's `t` meanwhile is not dropped unsaid.
  const recheck = () => {
    const other = widenings.get(p.name);
    if (!sameService(serviceNamed(p.name), kept)) return changedNow.error;
    return other && !other.ended && other.owner !== owner && sameService(kept, other.base)
      ? `another agent widened ${p.name} meanwhile; nothing was written`
      : null;
  };
  const done = await writeWidening(kept, { only: [...p.only], purpose: p.purpose }, recheck);
  if (done.error) return { error: done.text.replace(/^[^:]+: /, "") };
  if (mine && mine === widenings.get(p.name) && mine.owner === owner) widenings.delete(p.name);
  return { operations: p.only.length, notice: done.text };
}

/**
 * The try named `name` that `owner` sees: one that has not ended and is its own or every
 * connection's. A kept service of that name comes first wherever both are looked up.
 * @param {string} name @param {ConnId | null} owner
 */
function liveTry(name, owner) {
  const t = tries.get(name);
  return t && !t.ended && (t.owner === null || t.owner === owner) ? t : null;
}

/**
 * The widening of the kept service `name` in force for `owner` (behaviour 55): one that has not
 * ended, is `owner`'s, and was made from the file as it still reads.
 * @param {string} name @param {ConnId | null} owner
 */
function liveWidening(name, owner) {
  const w = widenings.get(name);
  return w && !w.ended && w.owner === owner && sameService(serviceNamed(name), w.base) ? w : null;
}

/**
 * The widening of `name` that `:api` and `:api keep` see: running or ended, made from the file
 * as it still reads; one made from an older version of the file is no longer anyone's.
 * @param {string} name
 */
function widenedFile(name) {
  const w = widenings.get(name);
  return w && sameService(serviceNamed(name), w.base) ? w : null;
}

/**
 * Ends the widenings `which` picks (behaviour 55), as a try ends: each stays until Vimma quits
 * for `:api keep`.
 * @param {(w: Widened) => boolean} which
 * @returns {number} how many ended
 */
function endWidenings(which) {
  let n = 0;
  for (const w of widenings.values()) {
    if (w.ended || !which(w)) continue;
    w.ended = true;
    n++;
  }
  return n;
}

/**
 * A host's registrable domain (eTLD+1) by the public suffix list, or null for an address, a
 * public suffix itself or a name the list cannot split: what a server template's own labels must
 * hold for a proposal's `base` to fit it (agent-apis behaviour 54, decision 47).
 * @param {string} host
 */
function registrable(host) {
  try {
    return Services.eTLD.getBaseDomainFromHost(host);
  } catch {
    return null;
  }
}

/**
 * What a service may do, in the words of a widening's question (behaviour 55): a widened kept
 * service keeps its file's writes and token.
 * @param {ApiService} s
 */
const accessText = (s) =>
  `${s.write ? "writes asked each time" : "reads only"}, ` +
  `${signsIn(s) ? "with your token" : "no token"}`;

/**
 * Ends the tries `which` picks (behaviour 31): each stays until Vimma quits for `:api keep`, and
 * every agent's allowance and record of it end as a removed service's do (decision 59).
 * @param {(t: Try) => boolean} which
 * @returns {number} how many ended
 */
function endTries(which) {
  let n = 0;
  for (const [name, t] of tries) {
    if (t.ended || !which(t)) continue;
    t.ended = true;
    // Behaviour 45: a token typed for a try ends with it, and so does its refusal (behaviour
    // 63).
    t.token = null;
    t.dates = null;
    tokenChanged(tokenKey(name, true));
    n++;
    for (const listener of removedListeners) {
      try {
        listener(name);
      } catch (e) {
        console.error("vimma: removed-service listener", e);
      }
    }
  }
  return n;
}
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

/** Whether two lists of ids hold the same ids. @param {readonly string[]} a @param {readonly string[]} b */
const sameIds = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * What the masked field takes for a service (behaviour 53): a user name and password for
 * `auth = "basic"`, a token otherwise (`auth = "none"` gets `auth = "token"` when one is stored).
 * @param {Pick<ApiService, "auth"> | undefined | null} service
 */
const checkedAs = (service) => (service?.auth === "basic" ? "basic" : "token");
/** @param {Pick<ApiService, "auth"> | undefined | null} service */
const checkFor = (service) => (checkedAs(service) === "basic" ? checkBasic : checkToken);

/** @param {ApiService} service */
const noToken = (service) =>
  `${service.name} needs ${needsWords(service.auth)} and has none: tell the user to run ` +
  `:api token ${service.name} on its own and type ` +
  `${service.auth === "basic" ? "them" : "the token"} in the masked field it opens; nothing was sent`;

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
/** @type {WeakMap<ApiIndex, Map<string, ApiIndex & { outside: number }>>} */
const atBaseMemo = new WeakMap();

/**
 * A description's whole index as a service with this `base` reaches it (behaviour 54): without
 * the operations its servers place elsewhere, counted in `outside`. Remembered for each index
 * and base, since a find or a call asks again for the same one.
 * @param {ApiIndex} index @param {Pick<ApiService, "base" | "spec">} service
 */
function serviceIndex(index, service) {
  let byBase = atBaseMemo.get(index);
  if (!byBase) atBaseMemo.set(index, (byBase = new Map()));
  const key = `${service.base}\n${service.spec}`;
  let at = byBase.get(key);
  // recorded-apis I3: a recorded index is never run through atBase, which would drop the
  // operations of the site's other hosts (`api.<site>`); its requests are bound to the site's own
  // hosts when they are built (recorded-request.mjs).
  if (!at) {
    at =
      index.openapi === "recorded"
        ? { ...index, outside: 0 }
        : atBase(index, service.base, service.spec);
    byBase.set(key, at);
  }
  return at;
}

/**
 * A service's counts as `:api` shows them (operationsText): after `only`, before it, and those
 * left out for their servers among the ones `only` keeps.
 * @param {ApiIndex} index  the description's whole index
 * @param {Pick<ApiService, "base" | "spec">} service @param {readonly string[]} only
 */
function countsOf(index, service, only) {
  const at = serviceIndex(index, service);
  return {
    kept: selectOperations(at, only).operations.length,
    total: at.operations.length,
    truncated: at.truncated,
    outside: outsideWithin(index, at, only),
  };
}

/** @param {string} name */
const noService = (name) => `no service ${name} in ${APIS_DIR}/ (:api lists them)`;
/** @param {string} name */
const offText = (name) => `${name} is off: its description is not downloaded (:api set ${name} on)`;

/**
 * The index of a proposal's or `:api add`'s description, downloaded before its question as a
 * service's is (decisions 9 and 31, M69: api-net.mjs, no redirect, the byte cap, the
 * local-address checks), with the cache entry a service with that `spec` would have, which is
 * saved only once the entry is written, so that a refused proposal leaves nothing in the profile.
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

/**
 * The service a try holds (behaviour 31): exactly what its kept file would read as, so that a
 * keep changes nothing an agent relied on, and the same checks as a kept file's apply. Read-only,
 * and without `auth` unless the user added it (behaviour 46): an agent's try signs in nowhere.
 * @param {ProposalValues} p
 * @param {{ proposed: boolean, signIn?: SignInKeys }} options
 * @returns {ApiService | null}
 */
function triedService(p, { proposed, signIn = NO_SIGN_IN }) {
  if (proposed && signIn.auth !== "none") return null;
  const fileName = serviceFileName(p.name);
  const r = parseFile(fileName, proposalFileText(p, { proposed, signIn }));
  return r.service && !r.service.write && r.service.auth === signIn.auth ? r.service : null;
}

/**
 * How a service signs in, as its file reads.
 * @param {ApiService} s @returns {SignInKeys}
 */
const signInAs = (s) => ({ auth: s.auth, tokenHeader: s.tokenHeader, tokenQuery: s.tokenQuery });

/** `2 values written`, for the `y` to a new recording's diff (behaviour 60). @param {number} n */
const valuesWritten = (n) => `${n} value${n === 1 ? "" : "s"} written`;

/**
 * Rewrites lines of the kept service `asRead.name`'s file (behaviours 43 to 45, decision 38)
 * through ConfigHost's writer, in its one queue, only while the file still reads as `asRead`, the
 * service the user's command or question was about, and then reads the folder again.
 * @param {ApiService} asRead @param {readonly ServiceLineEdit[]} edits
 * @param {{ joinLists?: boolean, values?: KeptValueLines, relabel?: boolean }} [options]  as
 *   editServiceFile takes them
 * @returns {Promise<{ ok: true } | { error: string }>}
 */
async function editKept(asRead, edits, { joinLists = false, values, relabel = false } = {}) {
  if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was written` };
  const fileName = serviceFileName(asRead.name);
  const r = await writer.edit(fileName, (text) => {
    if (!sameService(parseFile(fileName, text).service, asRead)) {
      return { error: `${APIS_DIR}/${fileName} changed since it was read; nothing was written` };
    }
    return editServiceFile(fileName, text, edits, {
      joinLists,
      recorded: recordedOn(),
      values,
      relabel,
    });
  });
  if ("error" in r) return r;
  await writer.reload();
  return { ok: true };
}

/**
 * Why the user's command cannot edit `name`'s file (behaviours 43 and 44), or the service it
 * edits: a try has no file, a file with an error is not edited, and a name with no file is said.
 * @param {string} name @param {string} then  what to do after keeping a try
 * @returns {{ service: ApiService } | { error: string }}
 */
function keptToEdit(name, then) {
  const service = serviceNamed(name);
  if (service) return { service };
  if (rows.some((r) => r.fileName === serviceFileName(name))) {
    return { error: `${name}: ${APIS_DIR}/${name}.toml has an error (:api lists it)` };
  }
  if (tries.has(name)) {
    return {
      error: `${name}: a tried service has no file; keep it with :api keep ${name}, ${then}`,
    };
  }
  return { error: noService(name) };
}

/**
 * Writes a kept service's new file (behaviours 24, 32 and 33): `apis/<name>.toml` created only
 * when no file has the name and the folder holds fewer than MAX_SERVICES service files, and only
 * when it reads back as the service (proposalFile), checked again inside ConfigHost's edit queue,
 * which never writes over a file. Its index is then cached and the folder read again, so the
 * service is in force for every connection.
 * @param {ProposalValues} p
 * @param {CacheEntry} entry  its index, as downloaded for the proposal or the try
 * @param {{ proposed: boolean, keeping?: Try, signIn?: SignInKeys }}
 *   options  `keeping`: the try `:api keep` writes, which alone may hold the name while it runs;
 *   `signIn`: the `auth` and `token_header` of a service the user added (behaviour 46)
 * @returns {Promise<{ ok: true } | { error: string }>}
 */
async function writeKept(p, entry, { proposed, keeping, signIn = NO_SIGN_IN }) {
  if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was written` };
  const fileName = serviceFileName(p.name);
  if (serviceNamed(p.name) || rows.some((r) => r.fileName === fileName)) {
    return { error: `${APIS_DIR}/${fileName} exists now; nothing was written` };
  }
  // Another agent's try of that name may have started while the question waited: a file would
  // put a service with other values in its place unseen (review of Delivery 10).
  const running = tries.get(p.name);
  if (running && !running.ended && running !== keeping) {
    return { error: `a tried service is named ${p.name} now; nothing was written` };
  }
  if (rows.length >= MAX_SERVICES) {
    return {
      error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was written`,
    };
  }
  const w = writer;
  const hook = Cu.isInAutomation ? ApiHost._duringProposalWriteForTests : null;
  // Vimma writes it: no notice of a new file (decision 61), also for a poll during the write. It
  // is seen only once written: a file that took the name meanwhile is not Vimma's.
  const written = await asVimmaWrite([fileName], async () => {
    const r = await w.create(fileName, (text) => {
      hook?.();
      return proposalFile(text, p, { proposed, signIn });
    });
    if ("error" in r) return r;
    (await loadSeen()).add(fileName);
    await saveSeen();
    // The entry's first use reads the index from here rather than downloading it again.
    await saveEntry(entry);
    await readAgain(w);
    return r;
  });
  if ("error" in written) return { error: written.error };
  return { ok: true };
}

/**
 * Each kept recorded service's description as last read from `apis/<name>.recorded.json`, with
 * its index (recorded-apis behaviour 22), by name; read again when the file, the site or
 * `read_ops` changes. Never in the disk cache: the file is the description.
 * @type {Map<string, { stamp: string, description: RecordedDescription, index: ApiIndex }>}
 */
const recordedKept = new Map();
/** Each seen list's index, by its description (frozen, and replaced by a new recording). */
const seenIndexes = new WeakMap();

/**
 * A seen list's index (recorded-apis behaviour 15): every seen operation, nobody's relabel.
 * @param {RecordedDescription} description
 * @returns {ApiIndex}
 */
function seenIndex(description) {
  let index = seenIndexes.get(description);
  if (!index) seenIndexes.set(description, (index = recordedIndex(description)));
  return index;
}

/**
 * A try's index (recorded-apis behaviour 60): the seen list's, or, when the try holds values its
 * site sends every time, one whose signatures mark the names of its `[defaults]` (behaviour 61).
 * @param {RecordedDescription} description @param {ApiService} service  the try's
 * @returns {ApiIndex}
 */
function triedIndex(description, service) {
  const defaults = (service.defaults ?? []).map(([name]) => name);
  return defaults.length ? recordedIndex(description, { defaults }) : seenIndex(description);
}

/**
 * A kept recorded service's description and index (recorded-apis behaviours 21 and 22): read
 * from `apis/<name>.recorded.json` beside its file, through the same byte cap a description
 * file has, and refused when it does not read (recorded-description.mjs readDescription) or
 * was recorded on another site than the file names.
 * @param {ApiService} service  one with `source = "recorded"`
 * @returns {Promise<{ description: RecordedDescription, index: ApiIndex } | { error: string }>}
 */
async function keptRecorded(service) {
  const shown = `${APIS_DIR}/${service.spec}`;
  const path = PathUtils.join(filePath, service.spec);
  let info;
  try {
    info = await IOUtils.stat(path);
  } catch {
    return {
      error: `${shown} is missing: record ${service.site} again with :api record ${service.name}`,
    };
  }
  // A link is not followed (F11): the description is the file Vimma wrote beside the service's.
  const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  file.initWithPath(path);
  if (file.isSymlink()) return { error: `${shown} is a link; Vimma reads only the file it wrote` };
  // recorded-apis behaviour 61: the signatures mark the names of `[defaults]`.
  const defaults = (service.defaults ?? []).map(([name]) => name);
  const stamp = JSON.stringify([
    info.lastModified,
    info.size,
    service.site,
    service.readOps,
    defaults,
  ]);
  const memo = recordedKept.get(service.name);
  if (memo?.stamp === stamp) return memo;
  const got = await readDescription(path, MAX_RECORDED_CHARS);
  if ("error" in got) return { error: `${shown}: ${got.error}` };
  if (!("bytes" in got)) return { error: `${shown} cannot be read` };
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(got.bytes);
  } catch {
    return { error: `${shown} is not UTF-8 text` };
  }
  const r = readRecordedText(text);
  if ("error" in r) return { error: `${shown}: ${r.error}` };
  if (r.description.site !== service.site) {
    return { error: `${shown} was recorded on ${r.description.site}, not on ${service.site}` };
  }
  const entry = {
    stamp,
    description: r.description,
    index: recordedIndex(r.description, { readOps: service.readOps, defaults }),
  };
  recordedKept.set(service.name, entry);
  return entry;
}

/**
 * Whether the operation `id` of a recorded index is a write, the user's relabel applied
 * (recorded-index.mjs bakes `read_ops` into each entry).
 * @param {ApiIndex} index @param {string} id
 */
function recordedWrite(index, id) {
  const op = index.operations.find((o) => o.id === id);
  return !!op && !isRead(op);
}

/**
 * The service a recorded try holds (recorded-apis behaviour 18): what `:api keep` would write,
 * read back, with writes off, since a try reads only whatever its kept file would say.
 * @param {Pick<RecordedProposal, "name" | "site" | "purpose" | "only" | "writes">
 *   & Partial<Pick<RecordedProposal, "values">>} p
 * @returns {ApiService | null}
 */
function recordedTriedService(p) {
  const fileName = serviceFileName(p.name);
  const r = parseServiceFile(fileName, recordedFileText(p), { recorded: true });
  return r.service ? { ...r.service, write: false } : null;
}

/**
 * Writes a recorded service's two files (recorded-apis behaviour 21, F11): `apis/<name>.toml`
 * from the values the question showed (recordedFileText) and `apis/<name>.recorded.json`, the
 * seen list it was approved from, both mode 0600, the description first, through ConfigHost's
 * writer, which never writes over a file and takes the description back when the service file
 * cannot be written. Only when neither file is there and the folder holds fewer than
 * MAX_SERVICES service files; the folder is then read again, so the service is in force for
 * every connection.
 * @param {Pick<RecordedProposal, "name" | "site" | "purpose" | "only" | "writes">
 *   & Partial<Pick<RecordedProposal, "values">>} p
 * @param {RecordedDescription} description
 * @param {{ keeping?: Try, readOps?: readonly string[] }} [options]  `keeping`: the try
 *   `:api keep` writes, which alone may hold the name; `readOps`: the writes the user labelled
 *   reads in the picker (recorded-apis behaviour 20), never an agent's
 * @returns {Promise<{ ok: true } | { error: string }>}
 */
async function writeRecorded(p, description, { keeping, readOps = [] } = {}) {
  if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was written` };
  // A file written while the feature is off would read as an error (decision 16).
  if (!recordedOn()) return { error: "recorded APIs are off; nothing was written" };
  const fileName = serviceFileName(p.name);
  const json = recordedName(p.name);
  if (serviceNamed(p.name) || rows.some((r) => r.fileName === fileName)) {
    return { error: `${APIS_DIR}/${fileName} exists now; nothing was written` };
  }
  if (folderNames.includes(json)) {
    return {
      error: `${APIS_DIR}/${json} is there without its service file; nothing was written (move it away, then keep again)`,
    };
  }
  const running = tries.get(p.name);
  if (running && !running.ended && running !== keeping) {
    return { error: `a tried service is named ${p.name} now; nothing was written` };
  }
  if (rows.length >= MAX_SERVICES) {
    return {
      error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was written`,
    };
  }
  const text = recordedFileText(p, { readOps });
  // What the question showed, read back as the folder's reader will read it.
  const back = parseServiceFile(fileName, text, { recorded: true }).service;
  if (
    !back ||
    back.site !== p.site ||
    back.only.join() !== p.only.join() ||
    back.readOps.join() !== readOps.join() ||
    // Behaviour 60: the values the question showed, and no other.
    JSON.stringify(back.headers) !== JSON.stringify(p.values?.headers ?? []) ||
    JSON.stringify(back.defaults ?? []) !== JSON.stringify(p.values?.defaults ?? [])
  ) {
    return { error: "the service would not read back as proposed; nothing was written" };
  }
  const w = writer;
  const hook = Cu.isInAutomation ? ApiHost._duringProposalWriteForTests : null;
  const written = await asVimmaWrite([fileName], async () => {
    const r = await w.create(
      fileName,
      (now) => {
        hook?.();
        return now === null
          ? { text }
          : { error: `${APIS_DIR}/${fileName} exists now; nothing was written` };
      },
      { fileName: json, text: descriptionText(description) },
    );
    if ("error" in r) return r;
    (await loadSeen()).add(fileName);
    await saveSeen();
    await readAgain(w);
    return r;
  });
  if ("error" in written) return { error: written.error };
  // recorded-apis decision 67: what is kept is in apis/ now, so the recording no longer waits
  // in the profile.
  ApiRecorder.resave(p.name);
  return { ok: true };
}

/**
 * The notice of a keep of the recorded service `service` as its file now reads (recorded-apis
 * behaviours 18 and 19): its reads and writes counted in `index`, and how many of the reads are
 * searches sent by `POST` that `r` labelled (behaviour 68).
 * @param {ApiService} service @param {ApiIndex} index @param {{ searches?: number }} [options]
 */
function keptNotice(service, index, { searches = 0 } = {}) {
  const writes = service.only.filter((id) => recordedWrite(index, id)).length;
  return recordedKeepNotice({
    name: service.name,
    reads: service.only.length - writes,
    searches,
    writes,
    write: service.write,
    writeAllowance: service.writeAllowance,
    values: service.headers.length + (service.defaults?.length ?? 0),
  });
}

/**
 * The steps of `:api rename` once its names are checked (ApiHost.rename): the file, then the
 * token, the file back when the token cannot move, then the seen record and a failed refresh's
 * reason under the new name, and the folder read again.
 * @param {string} from @param {string} to
 * @param {{ fromFile: string, toFile: string }} plan
 * @param {ApiService} asRead  the service in force when the command ran
 * @returns {Promise<{ text: string, error: boolean }>}
 */
async function renameNow(from, to, { fromFile, toFile }, asRead) {
  const w = /** @type {ApisWriter} */ (writer);
  // Never over a token: it would send the other service's token to this one's base. Listing
  // decrypts nothing of OSKeyStore, but a locked login store asks for its primary password.
  let taken;
  try {
    taken = await ApiKeys.stored(to);
  } catch (e) {
    console.error("vimma: the API tokens could not be listed", /** @type {Thrown} */ (e)?.name);
    return {
      text: `${from}: the stored tokens could not be read; nothing was renamed`,
      error: true,
    };
  }
  if (taken) {
    return {
      text: `${to}: a token is stored under that name (:api token ${to} --forget removes it); nothing was renamed`,
      error: true,
    };
  }
  /** The file at `name` still reads as the service the command named. @param {string} text */
  const asNamed = (text) => sameService(parseFile(fromFile, text).service, asRead);
  const known = await loadSeen();
  // Vimma writes the new name: no notice of a new file, also for a poll during the move.
  const toWasSeen = known.has(toFile);
  known.add(toFile);
  if (Cu.isInAutomation) ApiHost._duringRenameForTests?.();
  const records = await loadOpsSeen();
  const moved = await w.rename(fromFile, toFile, asNamed);
  if ("error" in moved) {
    if (!toWasSeen) known.delete(toFile);
    return { text: `${from}: ${moved.error}`, error: true };
  }
  // Behaviour 56: the record of operations seen moves with the file, before a poll can drop it.
  const record = records.get(from);
  if (record) {
    records.delete(from);
    records.set(to, record);
  }
  try {
    await ApiKeys.rename(from, to);
  } catch (e) {
    // A locked store whose primary password was refused, or a login of the new name made
    // meanwhile: the file goes back, so the token and its service keep one name.
    console.error("vimma: an API token could not be moved", /** @type {Thrown} */ (e)?.name);
    const back = await w.rename(toFile, fromFile, asNamed);
    if ("ok" in back) {
      if (!toWasSeen) known.delete(toFile);
      if (record) {
        records.delete(to);
        records.set(from, record);
      }
      // Back in place, it is the file Vimma read, even if a poll dropped it meanwhile.
      known.add(fromFile);
    } else {
      // The file stays at the new name, which Vimma wrote; a file that took the old name
      // meanwhile is not Vimma's and is said once (decision 61).
      known.delete(fromFile);
    }
    await saveSeen();
    if (record) await saveOpsSeen();
    await readAgain(w);
    if ("error" in back) {
      return {
        text: `${from}: its token could not be moved, and ${APIS_DIR}/${toFile} could not be moved back (rename it to ${fromFile} by hand)`,
        error: true,
      };
    }
    return { text: `${from}: its token could not be moved; nothing was renamed`, error: true };
  }
  known.delete(fromFile);
  await saveSeen();
  if (record) await saveOpsSeen();
  const problem = problems.get(from);
  problems.delete(from);
  if (problem) problems.set(to, problem);
  // The token moved, and its refusal with it (behaviour 63), said already; a reply to a request
  // sent under the old name says nothing.
  const refusal = refusals.get(from);
  tokenChanged(from);
  tokenChanged(to);
  if (refusal) {
    refusals.set(to, refusal);
    refusalSaid.set(to, tokenGen(to));
  }
  await readAgain(w);
  return { text: `${from} → ${to}: renamed`, error: false };
}

/**
 * A kept service's whole index, before `only` (decision 9): from memory, the cache, or a download
 * or read and a conversion in a worker, one job a description at a time, with the error said
 * when there is none. The job is the description's, shared by every service of that `spec`; what
 * this service's `base` reaches is taken after it (behaviour 54). `force`: fetched again
 * (`:api refresh`), with the ETag.
 * @param {ApiService} service @param {boolean} force
 * @returns {Promise<{ index: ApiIndex & { outside: number }, whole: ApiIndex, total: number,
 *   outside: number, failed?: string, fetched?: boolean, unseen?: number } | { error: string }>}
 */
async function keptIndex(service, force) {
  if (isRecorded(service)) {
    // recorded-apis behaviour 22: its index comes from the description beside its file, never
    // from a download or the disk cache, and `:api refresh` does not apply (gap G11).
    const r = await keptRecorded(service);
    if ("error" in r) return r;
    const at = serviceIndex(r.index, service);
    return { index: at, whole: r.index, total: at.operations.length, outside: 0 };
  }
  const name = service.name;
  const location = locate(service);
  if (location.kind === "error") return { error: location.message };
  const key = cacheKeySource(location);
  let job = running.get(key);
  if (!job || force) {
    const fetching = fetchIndex(location, key, force).then(
      (r) =>
        "error" in r
          ? r
          : {
              index: r.entry.index,
              ...(r.failed ? { failed: r.failed } : {}),
              ...(r.fetched ? { fetched: true } : {}),
            },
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
  // Behaviour 65: a failure is kept, with the time of the first in a row, until a fetch
  // succeeds; an index served from the cache without a fetch leaves it as it is.
  /** @param {string} message */
  const fail = (message) => {
    const was = problems.get(name);
    const since = was && was.spec === service.spec ? was.since : Date.now();
    problems.set(name, { spec: service.spec, message, since });
  };
  if ("error" in r) {
    fail(r.error);
    return r;
  }
  if (r.failed !== undefined) fail(r.failed);
  else if (r.fetched) problems.delete(name);
  const at = serviceIndex(r.index, service);
  const result = {
    ...r,
    index: at,
    whole: r.index,
    total: at.operations.length,
    outside: at.outside,
  };
  // Behaviour 56: the user's refresh says the count in its own notice; any other fetch, the
  // daily revalidation of an agent's call, leaves it for the next poll to say.
  const seen = await noteOperations(service, r.index);
  if (seen?.announce) {
    if (force) return { ...result, unseen: seen.announce };
    newOperations.push(newOperationsNotice(name, seen.announce));
  }
  return result;
}

/**
 * A recorded service's or a seen list's part of `:api`'s view (recorded-apis behaviours 14 and
 * 18): every seen operation, read or write as the index labels it, `approved` false for one
 * outside `only` (null: a seen list, where none is marked).
 * @param {RecordedDescription} description @param {ApiIndex} index
 * @param {readonly string[] | null} only @param {boolean | null} signIn  the file's
 *   `shared_sign_in`
 * @param {{ headers: readonly (readonly [string, string])[],
 *   defaults: readonly (readonly [string, string | number | boolean])[],
 *   scoped?: readonly (readonly [string, string | number | boolean, readonly string[]])[],
 *   more: number } | null} [values]  the kept values: the seen list's, or the service's file's;
 *   a seen list's `scoped` are shown with their operations (decision 61)
 * @returns {RecordedView}
 */
function recordedView(description, index, only, signIn, values = null) {
  // Behaviours 58 and 59: each kept value, and whether an operation's shape takes its name.
  const takes = (/** @type {string} */ name, /** @type {boolean} */ header) =>
    takesValue(description, name, header);
  const kept = values
    ? [
        ...values.defaults.map(([name, value]) => ({
          name,
          value: String(value),
          used: takes(name, false),
          // Decision 51: a line of a search's words is shown as the file holds it, never sent.
          ...(searchName(name) ? { search: true } : {}),
        })),
        ...(values.scoped ?? []).map(([name, value, ops]) => ({
          name,
          value: String(value),
          used: true,
          ops: [...ops],
        })),
        ...values.headers.map(([name, value]) => ({ name, value, used: takes(name, true) })),
      ]
    : [];
  return {
    ...(kept.length ? { values: kept } : {}),
    ...(values?.more ? { more: values.more } : {}),
    site: description.site,
    day: description.recorded,
    excluded: description.excluded,
    telemetry: description.telemetry ?? 0,
    notCovered: description.notCovered ?? null,
    signIn,
    operations: description.operations.map((op) => ({
      id: op.id,
      method: op.method,
      host: op.host,
      path: op.path,
      // recorded-apis decision 71: a GraphQL operation's name, which its route shows.
      ...(op.graphql ? { graphql: { name: op.graphql.name } } : {}),
      read: !recordedWrite(index, op.id),
      seen: op.seen,
      approved: only === null || only.includes(op.id),
      ...(typeof op.accept === "string" ? { accept: op.accept } : {}),
      ...(typeof op.contentType === "string" ? { contentType: op.contentType } : {}),
    })),
  };
}

/**
 * A recording's day and counts on a row (recorded-apis behaviour 14); a kept service's or a try's
 * stale operations and its description's age warning (behaviours 29 and 31).
 * @param {RecordedDescription} d @param {string} [name]  the service's, for its marks and age
 */
const recordedRowOf = (d, name) => ({
  site: d.site,
  day: d.recorded,
  excluded: d.excluded,
  telemetry: d.telemetry ?? 0,
  ...(name === undefined
    ? {}
    : { stale: staleCount(name, d), age: ageWarning(name, d.recorded, today()) }),
});

/**
 * Where each recorded service's calls of the last 24 hours are kept, times only (recorded-apis
 * behaviour 33, I7), so that the daily caps hold across restarts.
 */
const recordedCallsPath = () =>
  PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-calls.json");
/**
 * Where each recorded service's stale operations are kept (behaviour 29), with the description
 * they were marked under, so that a mark holds across restarts until a new recording replaces
 * the description: ids only, never a reply.
 */
const recordedStalePath = () =>
  PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-stale.json");
/** Each recorded service's calls sent, across connections (behaviour 33). */
let recordedCounts = new RecordedCounts();
/** The names whose picker keep or new recording's replace is being written (exclusive). */
const writingRecorded = new Set();

/**
 * Runs `fn` while no other picker keep or replace of the recorded service `name` runs; `busy`
 * when one does, since each checks the file and the description before it writes.
 * @template T @param {string} name @param {() => Promise<T>} fn @param {T} busy
 * @returns {Promise<T>}
 */
async function exclusive(name, fn, busy) {
  if (writingRecorded.has(name)) return busy;
  writingRecorded.add(name);
  try {
    return await fn();
  } finally {
    writingRecorded.delete(name);
  }
}

/** @type {Map<string, { description: string, ids: Set<string> }>} stale ids, by service */
const staleMarks = new Map();
/**
 * Replies of another status class in a row (recorded-drift.mjs driftStep), by service, its
 * description and the operation's id; in memory only: a restart starts each count again.
 * @type {Map<string, number>}
 */
const staleRuns = new Map();
/** @type {Promise<void> | null} the first read of both files */
let recordedRead = null;
/** @type {Promise<void>} the last write, so that two never interleave */
let recordedSaved = Promise.resolve();
/** A description's identity for its stale marks: a new recording is another description. */
const describedAs = new WeakMap();

/** @param {RecordedDescription} description */
function descriptionKey(description) {
  let key = describedAs.get(description);
  if (!key) describedAs.set(description, (key = sha256(descriptionText(description))));
  return key;
}

/** Reads the counts and the stale marks once; anything unreadable is none. */
function loadRecorded() {
  recordedRead ??= (async () => {
    try {
      recordedCounts = RecordedCounts.read(await IOUtils.readUTF8(recordedCallsPath()), Date.now());
    } catch {
      // No file yet: no calls.
    }
    try {
      const raw = JSON.parse(await IOUtils.readUTF8(recordedStalePath()));
      for (const [name, v] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
        if (!isServiceName(name) || typeof v?.description !== "string") continue;
        if (!Array.isArray(v.ids)) continue;
        const ids = v.ids.filter((/** @type {unknown} */ id) => typeof id === "string");
        staleMarks.set(name, { description: v.description, ids: new Set(ids) });
      }
    } catch {
      // No file yet: no marks.
    }
  })();
  return recordedRead;
}

/** Writes the counts and the stale marks, one write after another. */
function saveRecorded() {
  const calls = recordedCounts.text(Date.now());
  const stale = JSON.stringify(
    Object.fromEntries(
      [...staleMarks]
        .filter(([, m]) => m.ids.size)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, m]) => [name, { description: m.description, ids: [...m.ids].sort() }]),
    ),
  );
  const write = async () => {
    try {
      /** @type {[string, string][]} */
      const files = [
        [recordedCallsPath(), calls],
        [recordedStalePath(), stale],
      ];
      for (const [path, text] of files) {
        await IOUtils.makeDirectory(PathUtils.parent(path) ?? "/", {
          createAncestors: true,
          permissions: DIR_MODE,
        });
        await IOUtils.writeUTF8(path, text, { tmpPath: `${path}.tmp` });
        await IOUtils.setPermissions(path, FILE_MODE);
      }
    } catch (e) {
      console.error("vimma: cannot write the recorded APIs' counts", e);
    }
  };
  recordedSaved = recordedSaved.then(write);
  return recordedSaved;
}

/**
 * The stale ids of `name` under `description`; a mark made under another description (an older
 * recording) is none.
 * @param {string} name @param {RecordedDescription} description
 * @returns {ReadonlySet<string>}
 */
function staleOf(name, description) {
  const m = staleMarks.get(name);
  return m && m.description === descriptionKey(description) ? m.ids : new Set();
}

/** @param {string} name @param {RecordedDescription} description */
const staleCount = (name, description) => staleOf(name, description).size;

/**
 * The description in force for the recorded service `name`: a kept service's as last read, a
 * try's seen list; null for none.
 * @param {string} name
 * @returns {RecordedDescription | null}
 */
function describedNow(name) {
  if (serviceNamed(name)) return recordedKept.get(name)?.description ?? null;
  return tries.get(name)?.description ?? null;
}

/**
 * Whether the container `userContextId` holds a cookie for `site` (recorded-apis behaviour 24,
 * decision 21): an unexpired one set for one of the site's own hosts, not partitioned under
 * another site. getCookiesFromHost goes by the base domain, which a recorded service's site is,
 * and matches the origin attributes exactly, so a partitioned cookie (one with a partitionKey) and
 * another container's are not among them; each is checked again here all the same.
 * @param {string} site @param {number} userContextId
 */
function siteCookie(site, userContextId) {
  return siteJar(site, userContextId).length > 0;
}

/**
 * The cookies the container `userContextId` holds for `site` by siteCookie's rule: unexpired,
 * set for one of the site's own hosts, not partitioned under another site.
 * @param {string} site @param {number} userContextId
 * @returns {nsICookie[]}
 */
function siteJar(site, userContextId) {
  // A conversation that has no container yet (agent-tabs.mjs NO_CONTAINER) holds no cookie.
  if (!Number.isSafeInteger(userContextId) || userContextId <= 0) return [];
  /** @type {readonly nsICookie[]} */
  let cookies;
  try {
    cookies = Services.cookies.getCookiesFromHost(site, { userContextId });
  } catch {
    return [];
  }
  const now = Date.now();
  return cookies.filter((c) => {
    const oa = /** @type {{ userContextId?: number, partitionKey?: string }} */ (
      c.originAttributes
    );
    return (
      oa.userContextId === userContextId &&
      !oa.partitionKey &&
      !c.isPartitioned &&
      isOwnHost(site, c.rawHost) &&
      (c.isSession || c.expiry > now)
    );
  });
}

/**
 * The cookies the jar of the container `userContextId` sends to `url`, an address of `site`, by
 * name, that a page's script can read (recorded-derive.mjs sentCookies; RA12): what a derived
 * value of a cookie is read from, for one request.
 * @param {string} site @param {string} url @param {number} userContextId
 */
function jarCookies(site, url, userContextId) {
  return sentCookies(
    siteJar(site, userContextId).map((c) => ({
      name: c.name,
      value: c.value,
      host: c.rawHost,
      domain: c.isDomain,
      path: c.path,
      httpOnly: c.isHttpOnly,
      created: c.creationTime,
    })),
    url,
  );
}

/**
 * What ApiHost.call needs of a recorded call (docs/specs/recorded-apis.md behaviours 23 to 29):
 * the operation's index entry, which holds its recorded shape (status and reply fields) for
 * drift; the description the request was built from, for its stale marks and its derived
 * values' source fields; the container the call is made in, by its words (signInContainer); and
 * the day's cap of the call's kind (`[mcp] recorded_reads_per_day` for a read,
 * `recorded_writes_per_day` for a write), read in force at each check (behaviour 35); and, for a
 * call whose derived value comes from a read, what that read of Vimma's own needs of the caller
 * (DerivedRead).
 * @typedef {{ operation: import("../core/openapi-index.mjs").Operation,
 *   description: RecordedDescription, signIn: "conversation" | "workspace", cap: () => number,
 *   ownRead?: DerivedRead }} RecordedCallOptions
 */

/**
 * What the read Vimma makes for a derived value needs of the caller (recorded-apis behaviour 27,
 * decision 12): the day's cap of reads in force, its count towards the rates as a read of the
 * call's agent (`take`; `release` gives it back when nothing was sent), and its `:mcp log` row as
 * Vimma's own (`note`).
 * @typedef {{ cap: () => number,
 *   take: () => { release: () => void } | { refusal: import("../core/api-rate.mjs").ApiRefusal },
 *   note: (request: Readonly<ApiRequest>, outcome: "replied" | "stopped", why: string) => void }}
 *   DerivedRead
 */

/**
 * Why ApiHost.call sends nothing of a recorded service, before anything else (decision 11, RA9):
 * a session only with a recorded service's call that buildRecordedRequest made, on the service's
 * site, to `https` on one of its own hosts, from a page of one, and no save; a call that needs a
 * value the site derives only with what fetches it (DerivedRead). Null when it may go on.
 * @param {Readonly<ApiRequest>} request @param {ApiService} asked
 * @param {RecordedCallOptions | undefined} recorded @param {string | undefined} saveAs
 * @returns {CallOutcome | null}
 */
function recordedRefusal(request, asked, recorded, saveAs) {
  const off = (/** @type {string} */ why) => ({
    net: "off",
    error: `${asked.name}: ${why}; nothing was sent`,
  });
  const r = request.recorded;
  const site = asked.site;
  if (!recorded || !isRecorded(asked) || !r || !site || !recordedOn()) {
    return off("the request is not a recorded service's call as asked");
  }
  if (saveAs !== undefined) return off("a recorded service's reply is not saved");
  if (r.derived.length && !recorded.ownRead) return off("the call needs a value the site derives");
  // recorded-apis behaviour 63: a request built without the value of a derived parameter the
  // agent left out holds a stand-in, and is never sent.
  if (r.pending?.length) return off("the call needs a value Vimma has not fetched");
  const url = URL.canParse(request.url) ? new URL(request.url) : null;
  if (
    r.site !== site ||
    !url ||
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !isOwnHost(site, url.hostname) ||
    !isOwnHost(site, r.from)
  ) {
    return off(`the address is not on one of ${site}'s own hosts`);
  }
  return null;
}

/**
 * Step 5 of recorded-apis behaviour 24, after every wait: the operation's stale mark, the day's
 * cap of the call's kind and the container's cookie, read again, since each can change while a
 * question or the pace waits; a service whose recording sent no cookie needs none (decision 57).
 * Null when the call may be sent.
 * @param {ApiService} asked @param {RecordedCallOptions} recorded @param {number} userContextId
 * @param {"read" | "write"} kind
 * @returns {CallOutcome | null}
 */
function recordedLate(asked, recorded, userContextId, kind) {
  if (staleOf(asked.name, recorded.description).has(recorded.operation.id)) {
    return { net: "off", error: staleError(asked.name, recorded.operation.id) };
  }
  const over = recordedCounts.over(asked.name, kind, Date.now(), recorded.cap());
  if (over) return { net: "off", error: over.message, refusal: over };
  if (
    needsCookie(recorded.description) &&
    !siteCookie(/** @type {string} */ (asked.site), userContextId)
  ) {
    return { net: "off", error: noSiteCookie(recorded.signIn) };
  }
  return null;
}

/**
 * A recorded call's derived headers with their values fetched fresh for this one request
 * (docs/specs/recorded-apis.md behaviour 27, decision 12; RA12), after step 5's checks (behaviour
 * 24): each cookie from the jar of the call's container as it would send it to the request's
 * address, each field from the reply of the read it comes from, which Vimma makes here in that
 * container (ownRead). Nothing of it is kept: the values go into the request's headers and are
 * withheld from its reply. A value that cannot be had refuses the call with nothing sent; the
 * day's cap or the rates of the read it needs refuse it as `busy`.
 * @param {ApiService} asked @param {RecordedCallOptions} recorded
 * @param {Readonly<ApiRequest>} request @param {number} userContextId
 * @param {{ owner: ConnId | null, still: () => boolean }} how
 * @returns {Promise<{ headers: [string, string][] } | CallOutcome>}
 */
async function fetchDerived(asked, recorded, request, userContextId, { owner, still }) {
  const derived = request.recorded?.derived ?? [];
  const site = /** @type {string} */ (asked.site);
  const late = recordedLate(asked, recorded, userContextId, request.read ? "read" : "write");
  if (late) return late;
  /** @type {Map<string, unknown>} */
  const replies = new Map();
  for (const id of derivedReads(derived)) {
    const got = await ownRead(asked, recorded, id, userContextId, { owner, still });
    if (got && "net" in got) return got;
    if (got) replies.set(id, got.reply);
    if (!still()) return { net: "changed", error: changed(asked) };
  }
  const headers = derivedHeaders(derived, {
    cookies: jarCookies(site, request.url, userContextId),
    replies,
  });
  /** @param {string} what @returns {CallOutcome} */
  const cannot = (what) => ({
    net: "off",
    error: `${asked.name}: ${what} could not be fetched; nothing was sent: use the site's pages`,
  });
  if ("missing" in headers) {
    const missing = headers.missing;
    const d = derived.find((x) => derivedText(x) === `${x.header}: ${missing}`);
    return cannot(d ? `${d.header} (${missing})` : missing);
  }
  // readDescription holds a derived header to the names a page may set; checked again here, since
  // the value goes beside the container's cookies.
  for (const [name] of headers) {
    if (tokenHeaderProblem(name) !== null) return cannot(name);
  }
  return { headers };
}

/**
 * The values of a recorded call's derived parameters that the agent left out (docs/specs/
 * recorded-apis.md behaviour 63, decision 41; RA17), fetched fresh for this one call under a
 * grant, after step 3 of behaviour 24 and before the call's own question, so that the question
 * shows the request whole: each cookie from the jar of the call's container as it would send it
 * to the request's address, each field from the reply of the read it comes from, which Vimma
 * makes here in that container (ownRead), counted and logged as its own, each page storage entry
 * from a top-level page of the site's own host that recorded it, open in that container
 * (behaviour 71; ApiRecorder.pageStorage). The address the jar is read for holds each pending
 * path parameter's stand-in, so a cookie set only for a path under
 * the value's own segment is not sent, which is the stricter side. Nothing of it is kept: the
 * caller builds the request again with the values, which go to that request alone. A value that
 * cannot be had refuses the call with nothing sent; the day's cap or the rates of the read it
 * needs refuse it as `busy`.
 * @param {ApiService} asked @param {RecordedCallOptions} recorded
 * @param {Readonly<ApiRequest>} request  the pending one (recorded.pending)
 * @param {number} userContextId
 * @param {{ owner: ConnId | null, still: () => boolean }} how
 * @returns {Promise<{ fetched: Map<string, string> } | CallOutcome>}
 */
async function fetchParams(asked, recorded, request, userContextId, { owner, still }) {
  const pending = request.recorded?.pending ?? [];
  const site = /** @type {string} */ (asked.site);
  /** @type {Map<string, unknown>} */
  const replies = new Map();
  for (const id of derivedReads(pending)) {
    const got = await ownRead(asked, recorded, id, userContextId, { owner, still });
    if (got && "net" in got) return got;
    if (got) replies.set(id, got.reply);
    if (!still()) return { net: "changed", error: changed(asked) };
  }
  /** @type {Map<string, string>} */
  const storage = new Map();
  for (const { host, keys } of derivedStorage(pending)) {
    // readDescription and buildRecordedRequest hold the host to the site's own; checked again
    // here, since the value goes to the site beside the container's cookies.
    const named = pending.find((d) => "storage" in d.from && d.from.host === host);
    const what = named
      ? `${named.name} (${derivedParamText(named).slice(named.name.length + 2)})`
      : host;
    if (!isOwnHost(site, host)) {
      return {
        net: "off",
        error: `${asked.name}: ${what} is not the site's own; nothing was sent`,
      };
    }
    const got = await ApiRecorder.pageStorage(userContextId, host, keys);
    if (!still()) return { net: "changed", error: changed(asked) };
    if (got === null) {
      const where =
        recorded.signIn === "conversation" ? "this conversation" : "the agent workspace";
      return {
        net: "off",
        error:
          `${asked.name}: ${what} could not be fetched: open https://${host} in ${where} first, ` +
          "or pass it; nothing was sent",
      };
    }
    for (const [key, value] of got) storage.set(storageKey(host, key), value);
  }
  const values = derivedParamValues(pending, {
    cookies: jarCookies(site, request.url, userContextId),
    replies,
    storage,
  });
  if ("missing" in values) {
    return {
      net: "off",
      error:
        `${asked.name}: ${values.missing} could not be fetched; nothing was sent: pass it, or ` +
        "use the site's pages",
    };
  }
  return { fetched: values };
}

/**
 * The read `id` of a recorded call's description, made by Vimma for a derived value (behaviour
 * 27, decision 12): any read of the kept description, in `only` or not, that needs no argument
 * and whose own derived values are cookies (one read, never a chain), not marked stale. It is
 * built and sent as a recorded read is, in the call's container with the site's page as its
 * origin, and counted as a read towards the day's cap and the agent's rates; its reply goes to
 * no agent. Its parsed JSON reply when it is a 2xx JSON reply; an outcome that refuses the call
 * (`busy`); or null when the value cannot be had from it.
 * @param {ApiService} asked @param {RecordedCallOptions} recorded @param {string} id
 * @param {number} userContextId @param {{ owner: ConnId | null, still: () => boolean }} how
 * @returns {Promise<{ reply: unknown } | CallOutcome | null>}
 */
async function ownRead(asked, recorded, id, userContextId, { owner, still }) {
  const hook = recorded.ownRead;
  const { description } = recorded;
  const name = asked.name;
  const site = /** @type {string} */ (asked.site);
  const source = description.operations.find((o) => o.id === id);
  if (
    !hook ||
    !source ||
    !source.read ||
    !source.callable ||
    source.derived.some((d) => "operation" in d.from) ||
    staleOf(name, description).has(id)
  ) {
    return null;
  }
  /** @type {Readonly<ApiRequest>} */
  let request;
  try {
    request = buildRecordedRequest(
      // recorded-apis behaviour 61: the read carries the service's kept values as any call of
      // that operation does.
      {
        name,
        site,
        only: [id],
        write: false,
        headers: asked.headers,
        defaults: asked.defaults ?? [],
      },
      recordedIndex(description),
      id,
      {},
    );
  } catch (e) {
    if (e instanceof ApiRequestError) return null;
    throw e;
  }
  const from = request.recorded?.from;
  // A read that needs a value fetched for its own address is no source (one read, never a
  // chain): a hand-edited description may name one.
  if (!request.read || !from || request.recorded?.pending?.length) return null;
  const own = derivedHeaders(request.recorded?.derived ?? [], {
    cookies: jarCookies(site, request.url, userContextId),
    replies: new Map(),
  });
  if ("missing" in own || own.some(([header]) => tokenHeaderProblem(header) !== null)) return null;
  // agent-apis behaviour 48: a back-off the site asked for holds for Vimma's own read too.
  if (rates.servicePause(asked, Date.now())) {
    return { net: "paused", error: `${name} asked Vimma to wait; nothing was sent` };
  }
  const over = recordedCounts.over(name, "read", Date.now(), hook.cap());
  if (over) return { net: "off", error: over.message, refusal: over };
  const taken = hook.take();
  if ("refusal" in taken) {
    return { net: "off", error: taken.refusal.message, refusal: taken.refusal };
  }
  /** A map without a prototype, as a call's own headers are. @type {Record<string, string>} */
  const headers = Object.assign(Object.create(null), {
    // recorded-apis behaviour 56: the source read's own media type, when the recording kept one.
    Accept: request.recorded?.accept ?? "application/json, text/*;q=0.5",
  });
  for (const [header, value] of [...(request.headers ?? []), ...own]) headers[header] = value;
  let counted = 0;
  /** The day's cap of reads, filled while the read waited, as the call's outcome. */
  const hold = { why: /** @type {CallOutcome | null} */ (null) };
  /** @type {NetResult} */
  let net;
  try {
    net = await ApiNet.send({
      url: request.url,
      method: request.method,
      headers,
      body: request.body,
      contentType: request.contentType,
      maxBytes: ApiHost.limits.replyBytes ?? MAX_REPLY_BYTES,
      timeoutMs: ApiHost.limits.callTimeoutMs ?? CALL_TIMEOUT_MS,
      userContextId,
      session: { origin: `https://${from}`, referrer: `https://${from}/` },
      // Its last step, as a recorded call's (ApiHost.call): the feature, the service's file, the
      // read's stale mark, the day's cap of reads and the container's cookie again, the read
      // counted as it passes the cap.
      ready: async () => {
        if (!recordedOn() || !still() || staleOf(name, description).has(id)) return false;
        const full = recordedCounts.over(name, "read", Date.now(), hook.cap());
        if (full) {
          hold.why = { net: "off", error: full.message, refusal: full };
          return false;
        }
        if (needsCookie(description) && !siteCookie(site, userContextId)) return false;
        counted = Date.now();
        recordedCounts.add(name, "read", counted);
        return true;
      },
    });
  } catch (e) {
    if (counted) recordedCounts.remove(name, "read", counted);
    taken.release();
    throw e;
  }
  const sent = net.kind !== "unchecked" && !("unsent" in net && net.unsent);
  if (counted && !sent) recordedCounts.remove(name, "read", counted);
  else if (counted) saveRecorded();
  if (!sent) taken.release();
  const status = "status" in net ? String(net.status) : (SENT_WORDS[net.kind] ?? "failed");
  if (sent) rates.called(owner ?? "", asked, { at: Date.now(), method: request.method, status });
  hook.note(request, sent && "status" in net ? "replied" : "stopped", sent ? status : "not sent");
  if (hold.why) return hold.why;
  if (net.kind !== "reply") return null;
  // agent-apis behaviour 48: the back-off the site asks for holds for every call of the service.
  const now = Date.now();
  const backOff = backOffOf(
    {
      status: net.status,
      headers: { ...net.rate, ...(net.retryAfter ? { "retry-after": net.retryAfter } : {}) },
    },
    now,
  );
  // Behaviour 39: the site's back-off is `busy`, which leaves a standing allowance as it was.
  if (backOff) {
    const started = rates.pause(asked, backOff, now);
    const pause = started ? rates.servicePause(asked, now) : null;
    return {
      net: "paused",
      error: `${name} asked Vimma to wait; nothing was sent`,
      ...(pause ? { pause } : {}),
    };
  }
  if (net.status < 200 || net.status > 299) return null;
  try {
    const text = new TextDecoder("utf-8").decode(net.bytes);
    if (
      !isJsonType(net.contentType ?? "") &&
      !readsAsJson(net.contentType, text, MAX_REPLY_BYTES)
    ) {
      return null;
    }
    return { reply: JSON.parse(text) };
  } catch {
    return null;
  }
}

/**
 * A recorded call's outcome as the agent gets it (recorded-apis behaviour 29, decision 14): its
 * reply read for drift, which marks the operation stale at once or at the third reply of another
 * status class in a row (driftStep) and is then the stale tool error; a 401 or 403 is the tool
 * error that says where to sign in, with what the site said when its JSON says why and holds
 * nothing `keep` withholds (siteMessage), and marks nothing. A redirect counts as a reply of another
 * class, since none is followed (RA9). `fits` says whether the reply fits the description
 * (replyFits), which a covered write's allowance needs to stay (behaviour 39); a redirect never
 * does. The stale error of a write answered below 400 says first that the change was made (a
 * JSON 2xx) or may have been (a redirect, or a page where JSON was expected), so that the agent
 * does not make it again through the pages; a persisted-query error says nothing of it.
 * @param {CallOutcome} outcome  as `once` shaped it @param {NetResult | null} net
 * @param {ApiService} asked @param {RecordedCallOptions} recorded @param {boolean} read
 * @param {{ secrets: import("../core/api-reply.mjs").Secrets | undefined,
 *   omit: readonly string[] }} keep  the values the call sent and the derived values' source
 *   fields, which reach no agent (RA12)
 * @param {boolean} [agentArgs]  the request carried a value the agent chose: a 4xx to it then
 *   counts towards no stale run (decision 58)
 * @returns {CallOutcome}
 */
function recordedReply(outcome, net, asked, recorded, read, keep, agentArgs = false) {
  if (!net || (net.kind !== "reply" && net.kind !== "redirect")) return outcome;
  const { operation, description } = recorded;
  const shape =
    /** @type {{ status: number, replyTop: "object" | "array" | "other",
     *   replyAlways: string[], seen: number, graphql?: import("../core/recorded-description.mjs").GraphqlShape }} */ (
      operation.recorded
    );
  const drift =
    net.kind === "redirect"
      ? { signal: /** @type {const} */ ("status"), detail: `a redirect, status ${net.status}` }
      : driftOf(shape, {
          status: net.status,
          contentType: net.contentType,
          text: new TextDecoder("utf-8").decode(net.bytes),
          ...(net.retryAfter ? { retryAfter: net.retryAfter } : {}),
        });
  const key = `${asked.name}\n${descriptionKey(description)}\n${operation.id}`;
  const step = driftStep(staleRuns.get(key) ?? 0, drift, net.status, shape.status, { agentArgs });
  if (step.run) staleRuns.set(key, step.run);
  else staleRuns.delete(key);
  const fits =
    net.kind === "reply" &&
    replyFits(shape, {
      status: net.status,
      contentType: net.contentType,
      text: new TextDecoder("utf-8").decode(net.bytes),
    });
  const kept = { ...(outcome.pause ? { pause: outcome.pause } : {}), status: net.status };
  // A reply to a call built from a description that a new recording replaced meanwhile marks
  // nothing: its marks would be the old description's.
  const now = describedNow(asked.name);
  if (step.stale && now && descriptionKey(now) === descriptionKey(description)) {
    staleRuns.delete(key);
    const described = descriptionKey(description);
    const m = staleMarks.get(asked.name);
    if (m && m.description === described) m.ids.add(operation.id);
    else staleMarks.set(asked.name, { description: described, ids: new Set([operation.id]) });
    saveRecorded();
    const stale = staleError(asked.name, operation.id);
    // A JSON reply of 2xx answers a write that was carried out. A redirect, which is not
    // followed (RA9), and a page where JSON was expected (a challenge may stand in front of the
    // site) say less; a persisted-query error and a rejected document say the site ran nothing.
    const made =
      read ||
      net.status >= 400 ||
      drift?.signal === "persisted-query" ||
      drift?.signal === "graphql-document"
        ? ""
        : net.status < 300 && drift?.signal !== "not-json"
          ? "was"
          : "may have been";
    return {
      net: "stale",
      error: made
        ? `the service answered ${net.status}, so the change ${made} made` +
          (made === "was" ? "" : " (check on the site's pages before you make it again)") +
          `, but ${stale}`
        : stale,
      sent: true,
      ...kept,
    };
  }
  if (net.status === 401 || net.status === 403) {
    return {
      net: "sign-in",
      error: signInAgain(
        asked.name,
        net.status,
        recorded.signIn,
        net.kind === "reply"
          ? siteMessage(net.contentType, new TextDecoder("utf-8").decode(net.bytes), keep)
          : null,
      ),
      sent: true,
      ...kept,
    };
  }
  return { ...outcome, fits };
}

/**
 * Every connection's API rates, each service's pause and the loop breaker's records
 * (behaviours 47 to 49): one for the process, since a service's counts and pause hold across
 * connections. agent-commands counts and checks; `call` records a reply's back-off.
 */
const rates = new ApiRates();
/** What the last call's line says when no status came back (behaviour 60). */
const SENT_WORDS = /** @type {Record<string, string>} */ ({
  timeout: "timeout",
  "too-large": "reply too large",
  local: "local address",
  error: "network error",
});

export const ApiHost = {
  rates,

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
   * The folder apis/ as ConfigHost read it on a poll or `:source` (behaviours 27 to 29). Each
   * file that reads is a service in force; a file with an error puts only its own out of force.
   * @param {ApisRead} read
   */
  async folderRead(read) {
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
      let r = parseFile(f.fileName, f.text);
      // recorded-apis I1: a recorded service's site must be a registrable domain by the public
      // suffix list, which core cannot read: on a public suffix, every site under it would be
      // one of its own hosts.
      const rs = r.service;
      if (rs && isRecorded(rs) && registrable(rs.site ?? "") !== rs.site) {
        r = {
          ...r,
          service: null,
          errors: [
            {
              file: `${APIS_DIR}/${f.fileName}`,
              path: "site",
              message: `site ${rs.site} is not a site's registrable domain (it is a public suffix, or not a name the suffix list knows): record the site's own name`,
            },
          ],
        };
      }
      next.push({
        fileName: f.fileName,
        path: f.path,
        service: r.service,
        errors: r.errors,
        ...(r.partial ? { partial: r.partial } : {}),
      });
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
    const was = services;
    rows = next;
    services = next.flatMap((r) => (r.service ? [r.service] : []));
    // Behaviour 41: a service whose file reads differently, or that went, ends the standing
    // write allowances made for it as it was.
    for (const old of was) {
      if (!sameService(serviceNamed(old.name), old)) serviceChanged(old.name);
    }
    // recorded-apis decision 16: with the feature off, no recorded try stays in force (a recorded
    // file's widening goes with its file, which then reads as an error).
    if (!recordedOn()) endTries((t) => !!t.description);
    // Behaviour 55: a widening holds only while its file reads as when the user answered; once it
    // does not (an edit, a removal, a rename), it is gone for good, so that the file put back
    // later does not bring it back unasked (review of Delivery 11).
    for (const [name, w] of widenings) {
      if (!sameService(serviceNamed(name), w.base)) widenings.delete(name);
    }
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
    for (const listener of readListeners) {
      try {
        listener();
      } catch (e) {
        console.error("vimma: folder-read listener", e);
      }
    }
    prune().catch((e) => console.error("vimma: cannot prune the API index cache", e));
    // Behaviour 56: a service whose file left the folder leaves no record of operations seen, as
    // its cached index goes; a file with an error keeps it, since the user is editing it.
    // Every name listed, past the 32nd too; a file Vimma is writing (a rename moves the record
    // itself) is left to its write, and a folder that could not be listed drops nothing.
    const files = new Set(read.names);
    const records = await loadOpsSeen();
    const unread = next.some((r) => r.fileName === "");
    const left = unread
      ? []
      : [...records.keys()].filter(
          (n) => !files.has(serviceFileName(n)) && !writing.has(serviceFileName(n)),
        );
    for (const n of left) records.delete(n);
    if (left.length) await saveOpsSeen();
    // Decision 61: a service file Vimma did not write is said once, when it first appears. The
    // names seen are only those present, so a file that goes and comes back is said again; a
    // file Vimma is writing is left to its write (`writing`).
    const known = await loadSeen();
    const present = new Set(next.map((r) => r.fileName));
    const fresh = next.filter((r) => !known.has(r.fileName) && !writing.has(r.fileName));
    const gone = [...known].filter((f) => !present.has(f) && !writing.has(f));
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
   * The notices of operations a revalidation the user did not ask for added under a service's
   * `only` (behaviour 65's last sentence, behaviour 56), once each, joined, or "".
   */
  takeNewOperationsNotices() {
    const text = newOperations.join(" · ");
    newOperations = [];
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
   * An agent's proposal before its question (behaviour 35, decision 31): the description is
   * downloaded and indexed, and refused, with nothing asked, when it does not name `base`'s
   * origin, or when, cut to `only`, it holds no operation or more than 100, the refusal then
   * listing its tags so the agent can choose (scopeProblem). Nothing is written to apis/ or the
   * index cache: a keep saves the index, a try holds it in memory.
   * @param {Proposal} p  as checkProposal accepted it
   * @returns {Promise<PreparedProposal | { error: string }>}
   */
  async prepareProposal(p) {
    // A keep could not be written: refused before the download and the question, as writeKept
    // would refuse it after the user's `k`.
    if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was asked` };
    if (rows.length >= MAX_SERVICES) {
      return {
        error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was asked`,
      };
    }
    const revoked = revokes;
    const indexed = await proposalIndex(p.spec);
    if (Cu.isInAutomation) await ApiHost._afterProposalDownloadForTests?.();
    if ("error" in indexed) return { error: `${indexed.error}; nothing was asked` };
    if (!namesBase(indexed.entry.index, p, { registrable })) {
      return {
        error:
          `the description at ${p.spec} does not name ${p.origin} as its server, so base is not ` +
          "the service's own address; nothing was asked",
      };
    }
    // Behaviour 54: the operations its servers place elsewhere than base are not proposed.
    const index = serviceIndex(indexed.entry.index, p);
    const problem = scopeProblem(index, p);
    if (problem) return { error: problem };
    return { entry: indexed.entry, scope: proposalScope(index, p.only), revokes: revoked };
  },

  /**
   * Keeps the service an agent proposed, after the user's `k` (behaviours 24, 27 and 36): its
   * description was read before the question (prepareProposal), so `apis/<name>.toml` is created
   * from the values the question showed, `purpose` and `only` included, only when no file has
   * the name, the folder holds fewer than MAX_SERVICES service files and
   * the file reads back as proposed (proposalFile), checked again inside ConfigHost's edit
   * queue, which never writes over a file. The index is then cached and the folder read again,
   * so the service is in force for every connection.
   * @param {Proposal} p  as checkProposal accepted it
   * @param {PreparedProposal} prepared
   * @returns {Promise<{ operations: number } | { error: string }>}
   */
  async addProposed(p, prepared) {
    const written = await writeKept(p, prepared.entry, { proposed: true });
    return "error" in written ? written : { operations: prepared.scope.kept };
  },

  /**
   * Tries the service an agent proposed, after the user's `t` (behaviours 30 and 31): held in
   * memory for `owner` alone, read-only, without a token, cut to its `only` and marked proposed
   * as its kept file would be, with the index read before the question. Nothing is written to
   * apis/ or the index cache. Refused when the name was taken or every try
   * was ended by `:mcp revoke` since the download began.
   * @param {Proposal} p  as checkProposal accepted it
   * @param {PreparedProposal} prepared
   * @param {ConnId} owner  the proposing connection
   * @param {string} by  what `:api` calls that agent
   * @returns {{ operations: number } | { error: string }}
   */
  tryProposed(p, prepared, owner, by) {
    if (serviceNamed(p.name) || ApiHost.takenNames.includes(p.name)) {
      return { error: `Vimma has a service named ${p.name} now; nothing was tried` };
    }
    if (revokes !== prepared.revokes) {
      return { error: "the user ended every agent's grant and try meanwhile; nothing was tried" };
    }
    const service = triedService(p, { proposed: true });
    if (!service)
      return { error: "the service would not read back as proposed; nothing was tried" };
    tries.set(p.name, {
      service,
      entry: prepared.entry,
      owner,
      by,
      ended: false,
      proposed: true,
      token: null,
      dates: null,
    });
    return { operations: prepared.scope.kept };
  },

  /**
   * An agent's proposal of operations of a recording before its question
   * (docs/specs/recorded-apis.md behaviours 5, 16 and 19, RA8): the description of that name
   * (a kept recorded service's, the agent's own recorded try's, or else a stopped recording's
   * seen list) and behaviour 16's checks (checkRecordedProposal); a name a published service, a
   * file with an error, another agent's try or a rename holds is taken. A proposal that names a
   * recorded service in force for the agent widens it. Nothing is written or asked here.
   * @param {{ name: string, purpose: unknown, only?: unknown, spec?: unknown, base?: unknown }}
   *   args
   * @param {ConnId} owner  the proposing connection
   * @returns {Promise<PreparedRecorded | { error: string, args?: true }>}  `args`: the agent's
   *   own error (an id, a name, a purpose), as opposed to Vimma's state
   */
  async prepareRecorded(args, owner) {
    const { name } = args;
    const revoked = revokes;
    if (!writer) return { error: `${APIS_DIR}/ cannot be written yet; nothing was asked` };
    const kept = serviceNamed(name);
    const t = kept ? null : liveTry(name, owner);
    const taken = {
      args: /** @type {const} */ (true),
      error: `Vimma already has a service named ${name} that is not a recording: propose another name`,
    };
    /** @type {RecordedDescription | null} */
    let description;
    /** @type {ApiService | null} */
    let current = null;
    /** The seen list's kept values: only a proposal of a seen list writes them (behaviour 60). */
    let constants = null;
    if (kept) {
      if (!isRecorded(kept)) return taken;
      const r = await keptRecorded(kept);
      if ("error" in r) return { error: `${name}: ${r.error}; nothing was asked` };
      description = r.description;
      current = liveWidening(name, owner)?.service ?? kept;
      const other = widenings.get(name);
      if (other && !other.ended && other.owner !== owner && sameService(kept, other.base)) {
        return {
          error: `another agent is trying a wider ${name} now; propose it again once that ends`,
        };
      }
    } else if (t && t.owner === owner && t.description) {
      description = t.description;
      current = t.service;
    } else if (ApiHost.takenNames.includes(name)) {
      return taken;
    } else {
      const seen = ApiRecorder.seen(name);
      description = seen?.description ?? null;
      constants = seen?.constants ?? null;
      if (description && rows.length >= MAX_SERVICES) {
        return {
          error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already; nothing was asked`,
        };
      }
    }
    const r = checkRecordedProposal(
      { only: undefined, ...args },
      {
        description,
        running: ApiRecorder.running?.name === name,
        inForce: current ? current.only : null,
        constants,
      },
    );
    if ("error" in r) return { args: true, error: r.error };
    const d = /** @type {RecordedDescription} */ (description);
    let keepWrites = false;
    let keeps = false;
    let writesOff = false;
    /** @type {PreparedRecorded["carried"]} */
    let carried = null;
    if (current) {
      // Behaviour 19, decision 27: whether `:api keep` of this widening leaves writes on, so
      // that its question's hint can say so; counted as the file's `read_ops` labels them.
      const index = kept
        ? /** @type {{ index: ApiIndex }} */ (recordedKept.get(name)).index
        : seenIndex(d);
      const isWrite = (/** @type {string} */ id) => recordedWrite(index, id);
      const addedWrites = r.adds.filter(isWrite).length;
      keepWrites =
        addedWrites > 0 &&
        (kept
          ? keptWrite({
              write: kept.write,
              keptWrites: kept.only.filter(isWrite).length,
              addedWrites,
            })
          : true);
      writesOff = addedWrites > 0 && !keepWrites;
      // Decision 70: `k` writes the proposal's whole `only`, so it is offered only when what that
      // adds to the file is what the question lists: not over a widening this agent tried.
      keeps =
        !!kept &&
        sameIds(
          r.proposal.only.filter((id) => !kept.only.includes(id)),
          r.adds,
        );
      // Behaviour 61: the values the added operations would send, as a keep's question lists
      // the ones it writes, so that a `t` or a `k` shows what goes with them.
      const adding = new Set(r.adds);
      const added = { ...d, operations: d.operations.filter((op) => adding.has(op.id)) };
      carried = {
        headers: (current.headers ?? []).filter(([k]) => takesValue(added, k, true)),
        defaults: (current.defaults ?? []).filter(([k]) => takesValue(added, k, false)),
      };
    }
    return {
      proposal: r.proposal,
      adds: r.adds,
      description: d,
      current,
      base: kept,
      tried: kept ? null : (t ?? null),
      keepWrites,
      keeps,
      writesOff,
      carried,
      revokes: revoked,
    };
  },

  /**
   * `t` on a recorded proposal's question (recorded-apis behaviours 18 and 19): the operations
   * in force in memory for `owner` alone, reads only, as a try is (agent-apis behaviour 31); a
   * widening of a kept file is held as a published one's is (`:api keep` writes it), and the
   * agent's own try is widened in place. Nothing is written. Refused when the name, the file or
   * the try changed meanwhile, or every try was ended since the question was asked.
   * @param {PreparedRecorded} prepared @param {ConnId} owner
   * @param {string} by  what `:api` calls that agent
   * @returns {{ operations: number } | { error: string }}
   */
  tryRecorded(prepared, owner, by) {
    const p = prepared.proposal;
    if (revokes !== prepared.revokes) {
      return { error: "the user ended every agent's grant and try meanwhile; nothing was tried" };
    }
    const changedNow = { error: `${p.name} changed while the user was asked; nothing was tried` };
    const operations = p.only.length;
    if (prepared.tried) {
      const t = prepared.tried;
      if (tries.get(p.name) !== t || t.ended || t.owner !== owner || t.service !== prepared.current)
        return changedNow;
      // A widening's question showed no value: the try keeps the ones its first question did.
      const service = recordedTriedService({
        ...p,
        values: { headers: t.service.headers, defaults: t.service.defaults ?? [], more: 0 },
      });
      if (!service) return { error: "the service would not read back widened; nothing was tried" };
      t.service = service;
      return { operations };
    }
    if (prepared.base) {
      const kept = serviceNamed(p.name);
      if (!kept || !sameService(kept, prepared.base)) return changedNow;
      const current = prepared.current;
      if (!current || !sameService(liveWidening(p.name, owner)?.service ?? kept, current)) {
        return changedNow;
      }
      const other = widenings.get(p.name);
      if (other && !other.ended && other.owner !== owner && sameService(kept, other.base)) {
        return { error: `another agent widened ${p.name} meanwhile; nothing was tried` };
      }
      widenings.set(p.name, {
        base: kept,
        service: { ...kept, only: [...p.only], purpose: p.purpose },
        owner,
        by,
        ended: false,
      });
      return { operations };
    }
    if (serviceNamed(p.name) || ApiHost.takenNames.includes(p.name)) {
      return { error: `Vimma has a service named ${p.name} now; nothing was tried` };
    }
    // A new recording of the name replaced the seen list while the question waited.
    if (ApiRecorder.seen(p.name)?.description !== prepared.description) return changedNow;
    const service = recordedTriedService(p);
    if (!service)
      return { error: "the service would not read back as proposed; nothing was tried" };
    tries.set(p.name, {
      service,
      entry: {
        key: `recorded:${p.name}`,
        etag: null,
        checked: Date.now(),
        index: triedIndex(prepared.description, service),
      },
      owner,
      by,
      ended: false,
      proposed: false,
      token: null,
      dates: null,
      description: prepared.description,
    });
    return { operations };
  },

  /**
   * `k` on a recorded proposal's question (recorded-apis behaviours 18 and 21, decision 27): the
   * two files written (writeRecorded), with no `proposed` line and `write = true` when a kept
   * operation is a write, and the keep's notice. A widening of a kept file that its question
   * offered `k` for (`keeps`, decision 70) is written as `:api keep` writes one (writeWidening),
   * after the same checks as its `t`; any other widening is never kept by `k`.
   * `r` (`searchesAsReads`, behaviour 68) keeps the same way and also writes to `read_ops` the
   * searches sent by `POST` that Vimma picked for the question (checkRecordedProposal), never
   * an id of the agent's choosing; `write` then follows the writes left unlabelled.
   * @param {PreparedRecorded} prepared
   * @param {{ searchesAsReads?: boolean, shown?: readonly string[], owner?: ConnId | null }}
   *   [options]  `shown`: the ids the question named as searches, which must be the ones `r`
   *   labels; `owner`: the proposing connection, whose widening a kept one replaces
   * @returns {Promise<{ operations: number, notice: string } | { error: string }>}
   */
  async keepRecorded(prepared, { searchesAsReads = false, shown = [], owner = null } = {}) {
    const p = prepared.proposal;
    if (prepared.current) {
      if (!prepared.keeps || !prepared.base || searchesAsReads) {
        return { error: "this widening is kept with :api keep; nothing was written" };
      }
      return keepWidened(prepared, owner);
    }
    const readOps = searchesAsReads ? (p.searches ?? []).map(([id]) => id) : [];
    if (searchesAsReads && (!readOps.length || readOps.join() !== shown.join())) {
      return {
        error:
          "the searches to keep as reads are not the ones the question named; nothing was written",
      };
    }
    if (revokes !== prepared.revokes) {
      return { error: "the user ended every agent's grant and try meanwhile; nothing was written" };
    }
    if (ApiRecorder.seen(p.name)?.description !== prepared.description) {
      return { error: `${p.name} changed while the user was asked; nothing was written` };
    }
    // The labels are checked as the picker's are (relabelRefusal), so that `r` labels nothing
    // the user could not label there.
    const picked = readOps.length
      ? checkPicked(
          { name: p.name, purpose: p.purpose, only: p.only, readOps },
          prepared.description,
          p.values,
        )
      : null;
    if (picked && "error" in picked) return { error: `${picked.error}; nothing was written` };
    const written = await writeRecorded(p, prepared.description, { readOps });
    if ("error" in written) return written;
    const kept = serviceNamed(p.name);
    const notice = kept
      ? keptNotice(kept, recordedIndex(prepared.description, { readOps: kept.readOps }), {
          searches: readOps.filter((id) => kept.readOps.includes(id)).length,
        })
      : "";
    return { operations: p.only.length, notice };
  },

  /**
   * Enter in the picker of a seen list (recorded-apis behaviour 20, decisions 8 and 20): the user
   * marked the operations and typed the purpose, so no question follows. The two files are
   * written as `k` on a proposal writes them (writeRecorded), with `read_ops` for the writes the
   * user labelled reads and `write = true` when a kept write is left unlabelled. Refused when a
   * new recording replaced the seen list the picker showed, while a recording of the name runs,
   * and when the name is taken meanwhile; checkPicked refuses an id the list does not hold, one
   * Vimma cannot send, and a label `read_ops` would not apply.
   * @param {{ name: string, purpose: string, only: readonly string[],
   *   readOps: readonly string[] }} picked
   * @param {RecordedDescription} description  the seen list the picker was opened on
   * @returns {Promise<{ operations: number, notice: string } | { error: string,
   *   purpose?: true }>}  `purpose`: the purpose was refused, so it is asked for again
   */
  async keepPicked(picked, description) {
    const { name } = picked;
    if (!recordedOn()) return { error: "recorded APIs are off; nothing was written" };
    if (ApiRecorder.seen(name)?.description !== description) {
      return {
        error: `${name}: a new recording replaced the seen list while you picked; nothing was written`,
      };
    }
    if (ApiRecorder.running?.name === name) {
      return { error: `the recording of ${name} still runs; nothing was written` };
    }
    if (serviceNamed(name) || ApiHost.takenNames.includes(name)) {
      return { error: `Vimma has a service named ${name} now; nothing was written` };
    }
    const r = checkPicked(picked, description, ApiRecorder.seen(name)?.constants);
    if ("error" in r) return r;
    const written = await writeRecorded(r.proposal, description, { readOps: r.readOps });
    if ("error" in written) return written;
    const kept = serviceNamed(name);
    const notice = kept
      ? keptNotice(kept, recordedIndex(description, { readOps: kept.readOps }))
      : "";
    return { operations: r.proposal.only.length, notice };
  },

  /**
   * The picker of the kept recorded service `name` (recorded-apis decision 63): the service as
   * its file reads and its kept description, or why it does not open. Not while a recording of
   * the name runs, whose stop may replace the description, nor for a file with a hand-written
   * `proposed = true`, which `:api confirm` approves first (behaviour 26).
   * @param {string} name
   * @returns {Promise<{ service: ApiService, description: RecordedDescription }
   *   | { error: string }>}
   */
  async keptPick(name) {
    if (!recordedOn()) return { error: `recorded APIs are off (${API_RECORD_PREF})` };
    const service = serviceNamed(name);
    if (!service || !isRecorded(service)) {
      return { error: "only a seen list's or a recorded service's operations are picked" };
    }
    if (ApiRecorder.running?.name === name) {
      return { error: `the recording of ${name} still runs: :api record stop ends it` };
    }
    if (service.proposed) return { error: `${name} is proposed: :api confirm ${name} first` };
    const got = await keptRecorded(service);
    if ("error" in got) return { error: `${name}: ${got.error}` };
    return { service, description: got.description };
  },

  /**
   * Enter in the picker of a kept recorded service (recorded-apis decision 63): `only` and
   * `read_ops` become the marks and labels, with no question and no purpose prompt, since marking
   * them is the choice and the purpose is the file's. The checks are the first keep's
   * (checkPicked: ids of the description, on the site's own hosts, that Vimma can send, at most
   * MAX_ONLY_IDS, labels only where `read_ops` applies), and so is `write`: a write marked that
   * `only` did not hold turns writes on, as marking it at the first keep would have, no write
   * left turns them off, and otherwise `write` stays as the user set it. Refused when the file,
   * its `only` or `read_ops`, or the description changed after the picker opened.
   * @param {{ name: string, only: readonly string[], readOps: readonly string[] }} picked
   * @param {RecordedDescription} description  the description the picker was opened on
   * @param {{ only: readonly string[], readOps: readonly string[] }} opened  the marks and labels
   *   it opened with
   * @returns {Promise<{ notice: string } | { error: string }>}
   */
  async keepRepicked(picked, description, opened) {
    // One at a time with a `y` to a new recording of the name, so that neither writes over what
    // the other checked: labels never land on an operation's new shape (decision 20).
    return exclusive(picked.name, () => ApiHost.keepRepickedNow(picked, description, opened), {
      error: `${picked.name} is being changed; nothing was written, try again`,
    });
  },

  /**
   * `y` to the diff of a new recording (replaceRecordedNow), one at a time with the picker's
   * keep of the name.
   * @param {PreparedReplace} prepared
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async replaceRecorded(prepared) {
    return exclusive(prepared.name, () => ApiHost.replaceRecordedNow(prepared), {
      text: `${prepared.name} is being changed; nothing was replaced, try again`,
      error: true,
    });
  },

  /**
   * keepRepicked's steps, run while no other keep or replace of the name runs.
   * @param {{ name: string, only: readonly string[], readOps: readonly string[] }} picked
   * @param {RecordedDescription} description
   * @param {{ only: readonly string[], readOps: readonly string[] }} opened
   * @returns {Promise<{ notice: string } | { error: string }>}
   */
  async keepRepickedNow(picked, description, opened) {
    const { name } = picked;
    const changed = { error: `${name} changed while you picked; nothing was written` };
    if (!recordedOn()) return { error: "recorded APIs are off; nothing was written" };
    if (ApiRecorder.running?.name === name) {
      return { error: `the recording of ${name} still runs; nothing was written` };
    }
    const service = serviceNamed(name);
    if (!service || !isRecorded(service) || service.proposed) return changed;
    const now = await keptRecorded(service);
    if ("error" in now || descriptionText(now.description) !== descriptionText(description)) {
      return changed;
    }
    if (serviceNamed(name) !== service) return changed;
    // The marks it opened with are the file's `only` and `read_ops` as the description holds them.
    const held = new Set(description.operations.map((op) => op.id));
    const inOrder = (/** @type {readonly string[]} */ ids) =>
      description.operations.filter((op) => ids.includes(op.id)).map((op) => op.id);
    const only = inOrder(service.only.filter((id) => held.has(id)));
    const labels = inOrder(service.readOps.filter((id) => only.includes(id)));
    if (
      only.join("\n") !== opened.only.join("\n") ||
      labels.join("\n") !== opened.readOps.join("\n")
    ) {
      return changed;
    }
    // The purpose is not written: the file's stays, whatever it says.
    const r = checkPicked(
      { name, purpose: "the file's", only: picked.only, readOps: picked.readOps },
      description,
    );
    if ("error" in r) return { error: `${r.error}; nothing was written` };
    const nextOnly = r.proposal.only;
    const after = recordedIndex(description, { readOps: r.readOps });
    // Marked anew: an id `only` did not hold. A label taken off an id it held makes no new
    // choice of writes, so it leaves `write` as it is.
    const writes = nextOnly.filter((id) => recordedWrite(after, id));
    const write = !writes.length
      ? false
      : writes.some((id) => !service.only.includes(id))
        ? true
        : service.write;
    /** @type {ServiceLineEdit[]} */
    const edits = [{ key: "only", value: nextOnly }];
    if (r.readOps.join("\n") !== service.readOps.join("\n")) {
      edits.push({
        key: "read_ops",
        value: r.readOps.length || service.readOps.length ? r.readOps : null,
      });
    }
    if (write !== service.write) edits.push({ key: "write", value: write });
    const edited = await editKept(service, edits, { relabel: true });
    if ("error" in edited) return { error: `${name}: ${edited.error}` };
    const kept = serviceNamed(name);
    return {
      notice: kept ? keptNotice(kept, recordedIndex(description, { readOps: kept.readOps })) : "",
    };
  },

  /**
   * Whether a seen list of that name is one `owner` can find and propose from (recorded-apis
   * behaviour 15): a stopped recording's, while the feature is on, and no service of that name
   * is in force for it.
   * @param {string} name @param {ConnId | null} owner
   */
  seenNamed(name, owner) {
    return !!ApiRecorder.seen(name) && !ApiHost.serviceFor(name, owner) && !ApiHost.isOff(name);
  },

  /**
   * The seen lists `vimma_api_find` lists after the services in force (recorded-apis gap G4):
   * each stopped recording's, by name, with its site and its count of seen operations, unless
   * a service of that name is in force for `owner`.
   * @param {ConnId | null} owner
   * @returns {{ name: string, site: string, operations: number }[]}
   */
  seenFor(owner) {
    return ApiRecorder.seenNames.flatMap((name) => {
      const seen = ApiRecorder.seen(name);
      if (!seen || !ApiHost.seenNamed(name, owner)) return [];
      return [{ name, site: seen.site, operations: seen.description.operations.length }];
    });
  },

  /**
   * The description `:api export <name>` converts (docs/specs/recorded-api-export.md behaviours
   * 1 and 2): a kept recorded service's `apis/<name>.recorded.json`, read and checked as a call
   * reads it, else the seen list of a stopped recording that `:api` shows as `recorded, not
   * kept`, else the one a try holds. Never a published service's, whose description its spec
   * names, and none while a recording of that name runs, whose list is still growing.
   * @param {string} name
   * @returns {Promise<{ description: RecordedDescription } | { error: string }>}
   */
  async exportSource(name) {
    if (!recordedOn()) return { error: `recorded APIs are off (${API_RECORD_PREF})` };
    if (ApiRecorder.running?.name === name) {
      return { error: `${name} is still recording: stop it first with :api record stop` };
    }
    const notRecorded = {
      error: `${name} is not a recorded service: its description is the one its spec names`,
    };
    const kept = serviceNamed(name);
    if (kept) {
      if (!isRecorded(kept)) return notRecorded;
      const got = await keptRecorded(kept);
      return "error" in got ? { error: got.error } : { description: got.description };
    }
    if (rows.some((r) => r.fileName === serviceFileName(name))) {
      return { error: `${name}: its file in ${APIS_DIR}/ has errors (:api lists them)` };
    }
    const seen = ApiRecorder.seen(name);
    if (seen) return { description: seen.description };
    const tried = tries.get(name);
    if (tried) return tried.description ? { description: tried.description } : notRecorded;
    return { error: noService(name) };
  },

  /**
   * Whether a stopped recording's seen list of that name is held and listed (recorded-apis
   * behaviour 14): no service file has the name.
   * @param {string} name
   */
  hasSeen(name) {
    return !!ApiRecorder.seen(name) && !rows.some((r) => r.fileName === serviceFileName(name));
  },

  /**
   * Forgets a seen list that no file has, with its waiting file (recorded-apis behaviour 14,
   * decision 67), after the question of `:api remove <name>`; whether there was one.
   * @param {string} name
   */
  forgetSeen(name) {
    return ApiHost.hasSeen(name) && ApiRecorder.forget(name);
  },

  /**
   * A stopped recording of a kept recorded service's name compared with its kept description
   * (recorded-apis behaviour 30 and decision 62, RA13), before the question: null when `name` is
   * no kept recorded service or has no seen list, so the stop asks nothing; an error when the
   * kept description cannot be read, when the two hold more operations together than a
   * description may, or when `only` would be left empty, since nothing may take the place of the
   * approved ids.
   * @param {string} name
   * @returns {Promise<PreparedReplace | { error: string } | null>}
   */
  async replacePlan(name) {
    const service = serviceNamed(name);
    const seen = ApiRecorder.seen(name);
    if (!service || !isRecorded(service) || !recordedOn() || !seen) return null;
    // ApiRecorder.check refuses a recording of the name on another site; checked again here,
    // because the service was approved for that site alone.
    if (seen.site !== service.site) {
      return { error: `${name}: the new recording is of ${seen.site}, not ${service.site}` };
    }
    const kept = await keptRecorded(service);
    if ("error" in kept) {
      return {
        error: `${name}: ${kept.error}; the new recording was not compared (:api remove ${name}, then propose from it)`,
      };
    }
    if (!sameService(serviceNamed(name), service) || ApiRecorder.seen(name) !== seen) {
      return { error: `${name} changed meanwhile; record it again` };
    }
    // Decision 60: the new recording replaces what it saw; the rest stays, stale marks included.
    await loadRecorded();
    const stale = [...staleOf(name, kept.description)];
    const again = recordedAgain(kept.description, seen.description, service.only, stale);
    if (!again) {
      return {
        error: `${name}: the new recording and the kept description hold more than ${MAX_RECORDED_OPERATIONS} operations together; the kept description stays`,
      };
    }
    // A merge the reader refuses (a kept operation's derived value read from one the new
    // recording changed) is said now, not after the user's `y`.
    const back = readRecordedText(descriptionText(again.merged));
    if ("error" in back) {
      return {
        error: `${name}: the new recording does not fit the operations it did not see; the kept description stays (:api record ${name} and use every part of the site again)`,
      };
    }
    // Behaviour 60: the values the new recording kept, against the file's lines.
    const diff = {
      ...again.diff,
      // Decision 61: of the values kept per operation, those the kept operations agree on.
      ...diffValues(service, keptFor(seen.constants, service.only ?? [])),
    };
    const only = narrowedOnly(service.only, diff);
    if (!only.length) {
      return {
        error: `${name}: the new recording holds none of the operations only names; the kept description stays (:api remove ${name}, then propose from the new recording)`,
      };
    }
    return {
      name,
      service,
      kept: kept.description,
      fresh: seen.description,
      merged: again.merged,
      diff,
      only,
      readOps: narrowedReadOps(service.readOps, diff),
      dropped: droppedRelabels(service.readOps, diff),
      stale,
    };
  },

  /**
   * `y` to the diff of a new recording (recorded-apis behaviour 30 and decision 62, RA13): `only`
   * loses the ids the merged description does not hold and `read_ops` the labels of operations
   * changed or new (decision 20), first, so that a failure after it leaves a narrower service and
   * never a new description under ids or labels given for the old one; then the description is
   * replaced by the merged one, only while it still reads as the one compared. Nothing is added
   * to `only` or `read_ops`, and `write`, the site and every other line stay. The stale marks of
   * the operations the new recording saw go, and those of the operations it did not see stay,
   * moved to the merged description (behaviour 29); every run goes, and the service's revision
   * moves on, which ends every standing allowance and widening made for it (behaviour 39,
   * decision 23). The day's counts stay, so a recording never resets a cap
   * (RA10). Refused when the file, the description or the seen list changed since the question.
   * @param {PreparedReplace} prepared
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async replaceRecordedNow(prepared) {
    const { name, service } = prepared;
    const changedNow = {
      text: `${name} changed while you were asked; nothing was replaced`,
      error: true,
    };
    if (!recordedOn()) return { text: "recorded APIs are off; nothing was replaced", error: true };
    if (!writer) {
      return { text: `${APIS_DIR}/ cannot be written yet; nothing was replaced`, error: true };
    }
    if (
      !sameService(serviceNamed(name), service) ||
      ApiRecorder.seen(name)?.description !== prepared.fresh
    ) {
      return changedNow;
    }
    // Defence in depth for RA13: `only` and `read_ops` as a `y` leaves them hold no id they did
    // not hold (editServiceFile checks read_ops again).
    if (
      prepared.only.length > service.only.length ||
      !prepared.only.every((id) => service.only.includes(id)) ||
      prepared.readOps.length > service.readOps.length ||
      !prepared.readOps.every((id) => service.readOps.includes(id))
    ) {
      return changedNow;
    }
    const json = recordedName(name);
    const path = PathUtils.join(filePath, json);
    /** Whether the description is the file Vimma wrote, never a link (F11). */
    const plainFile = () => {
      const file = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
      file.initWithPath(path);
      return file.exists() && !file.isSymlink();
    };
    const keptText = descriptionText(prepared.kept);
    const freshText = descriptionText(prepared.merged);
    // The new text must read back as the description it is, within the cap a kept one is read
    // with, before anything is written.
    const back = readRecordedText(freshText);
    if (
      freshText.length > MAX_RECORDED_CHARS ||
      "error" in back ||
      descriptionText(back.description) !== freshText
    ) {
      return {
        text: `${name}: the new recording cannot be kept; nothing was replaced`,
        error: true,
      };
    }
    // The kept description as it reads now, so that a `y` to a question about another one
    // narrows nothing.
    const now = plainFile() ? await keptRecorded(service) : { error: "not Vimma's file" };
    if ("error" in now || descriptionText(now.description) !== keptText) return changedNow;
    /** @type {ServiceLineEdit[]} */
    const narrowing = [];
    if (prepared.only.length !== service.only.length) {
      narrowing.push({ key: "only", value: prepared.only });
    }
    if (prepared.readOps.length !== service.readOps.length) {
      // The empty list rather than no line, so that a list written over several lines is
      // rewritten too (joinLists); a line can be removed only when it is one line.
      narrowing.push({ key: "read_ops", value: prepared.readOps });
    }
    // Behaviour 60: the values the question listed, in the same edit of the file, so that the
    // file is narrowed and gains them at once, while it still reads as the service compared.
    const changes = prepared.diff.values ?? [];
    /** @type {KeptValueLines} */
    const values = {
      defaults: changes.filter((c) => c.table === "defaults").map((c) => [c.name, c.value]),
      headers: changes
        .filter((c) => c.table === "headers")
        .map((c) => [c.name, /** @type {string} */ (c.value)]),
    };
    if (narrowing.length || changes.length) {
      const r = await editKept(service, narrowing, { joinLists: true, values });
      if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    }
    const written = await writer.edit(
      json,
      (text) => {
        // Checked again in the writer's queue, where the file is read and replaced.
        if (!plainFile()) return { error: `${APIS_DIR}/${json} is a link; nothing was written` };
        const read = readRecordedText(text);
        if ("error" in read || descriptionText(read.description) !== keptText) {
          return { error: `${APIS_DIR}/${json} changed since it was read; nothing was written` };
        }
        return { text: freshText };
      },
      MAX_RECORDED_CHARS,
    );
    if ("error" in written) {
      const narrowed = narrowing.length
        ? `; ${narrowing.map((e) => e.key).join(" and ")} ${narrowing.length > 1 ? "were" : "was"} narrowed`
        : "";
      const wrote = changes.length ? `; ${valuesWritten(changes.length)}` : "";
      return { text: `${name}: ${written.error}${narrowed}${wrote}`, error: true };
    }
    recordedKept.delete(name);
    widenings.delete(name);
    serviceChanged(name);
    await loadRecorded();
    // Decision 60: what the new recording did not see keeps its mark, under the description now
    // in force, whose key is that of its text.
    // Recomputed now, not taken from the question: a call may have marked an operation the new
    // recording did not see while the user was asked (security review).
    const unseenIds = prepared.diff.unseen ?? [];
    const still = [...staleOf(name, prepared.kept)].filter((id) => unseenIds.includes(id));
    if (still.length) {
      staleMarks.set(name, { description: sha256(freshText), ids: new Set(still) });
    } else staleMarks.delete(name);
    // The runs of an operation not seen go on under the new description, since its shape is the
    // same; every other run starts again.
    const keptKey = descriptionKey(prepared.kept);
    for (const [key, run] of [...staleRuns]) {
      if (!key.startsWith(`${name}\n`)) continue;
      staleRuns.delete(key);
      const [, from, id] = key.split("\n");
      if (from === keptKey && id !== undefined && unseenIds.includes(id)) {
        staleRuns.set(`${name}\n${sha256(freshText)}\n${id}`, run);
      }
    }
    await saveRecorded();
    const removed = prepared.diff.onlyGone.filter((id) => service.only.includes(id));
    const unseen = prepared.diff.unseen?.length ?? 0;
    return {
      text:
        `${name}: the new recording is in force` +
        (unseen
          ? `; ${unseen} operation${unseen === 1 ? "" : "s"} not seen stay${unseen === 1 ? "s" : ""} as ${unseen === 1 ? "it was" : "they were"}`
          : "") +
        (still.length ? `; ${idList("still stale", still)}` : "") +
        (removed.length ? `; ${idList("agents can no longer call", removed)}` : "") +
        (prepared.dropped.length
          ? `; ${idList("no longer labelled reads", prepared.dropped)}`
          : "") +
        (changes.length ? `; ${valuesWritten(changes.length)} (:api shows them)` : ""),
      error: false,
    };
  },

  /**
   * What a find of a recorded service or a seen list reads (recorded-apis behaviours 15 and 22,
   * I13): the description's whole index, `only` for a service in force for `owner` (null for a
   * seen list nobody approved), its `read_ops` and what its recording did not cover (behaviour
   * 69) and the ids marked stale under its description (behaviour 29); null when `name` is
   * neither.
   * @param {string} name @param {ConnId | null} owner
   * @returns {Promise<{ index: ApiIndex, only: readonly string[] | null,
   *   readOps: readonly string[], notCovered: NotCovered | null, stale: string[] }
   *   | { error: string } | null>}
   */
  async recordedFind(name, owner) {
    // The stale marks kept in the profile (behaviour 29): a find is often an agent's first
    // command after a restart, before any call or `:api` has read them.
    await loadRecorded();
    const kept = serviceNamed(name);
    if (kept) {
      if (!isRecorded(kept) || !kept.enabled) return null;
      const r = await keptRecorded(kept);
      if ("error" in r) return r;
      return {
        index: r.index,
        only: (liveWidening(name, owner)?.service ?? kept).only,
        readOps: kept.readOps,
        notCovered: r.description.notCovered ?? null,
        stale: [...staleOf(name, r.description)],
      };
    }
    const t = liveTry(name, owner);
    if (t) {
      return t.description
        ? {
            index: t.entry.index,
            only: t.service.only,
            readOps: [],
            notCovered: t.description.notCovered ?? null,
            stale: [...staleOf(name, t.description)],
          }
        : null;
    }
    const seen = ApiRecorder.seen(name);
    return seen
      ? {
          index: seenIndex(seen.description),
          only: null,
          readOps: [],
          notCovered: seen.description.notCovered ?? null,
          stale: [],
        }
      : null;
  },

  /**
   * `:api add <address> [<name>] [<base>]` before its question (behaviours 33 and 54, decisions
   * 29 and 47): the address checked as a proposal's `spec`, a name given checked and not taken,
   * the description downloaded at once and indexed, `base` the one given or taken from its
   * servers when they name one (addBase), and a name derived from `base` when none was given.
   * Every refusal comes before the question. An address taken from the selected tab (behaviour
   * 77) is checked and downloaded the same way; only the hint of where a name goes differs.
   * @param {string} spec  as typed, or the tab's
   * @param {string | null} name  as typed, or null
   * @param {{ fromTab?: boolean, base?: string | null }} [options]  base: as typed
   * @returns {Promise<PreparedAdd | { error: string }>}
   */
  async prepareAdd(spec, name, { fromTab = false, base = null } = {}) {
    const where = fromTab ? ":api add <name>" : "after the address";
    let address;
    try {
      address = checkAddSpec(spec);
    } catch (e) {
      // The user typed an address, not a key: the rule is said of it.
      return { error: /** @type {Error} */ (e).message.replace(/^spec /, "the address ") };
    }
    const taken = (/** @type {string} */ n) =>
      serviceNamed(n) || ApiHost.takenNames.includes(n)
        ? `Vimma already has a service named ${n}: give another name (${where})`
        : null;
    if (name !== null && taken(name)) return { error: /** @type {string} */ (taken(name)) };
    if (rows.length >= MAX_SERVICES) {
      return { error: `${APIS_DIR}/ holds ${MAX_SERVICES} service files already` };
    }
    const indexed = await proposalIndex(address.spec);
    if ("error" in indexed) return { error: indexed.error };
    const whole = indexed.entry.index;
    const based = addBase(whole, address.spec, base, { fromTab });
    if ("error" in based) return based;
    const chosen = name ?? derivedName(based.base);
    if (chosen === null) {
      return {
        error: `no name can be taken from ${based.base}: give one (${where}; a-z, 0-9 and -)`,
      };
    }
    const again = taken(chosen);
    if (again) return { error: again };
    const index = atBase(whole, based.base, address.spec);
    const operations = index.operations.length;
    if (!operations) {
      return {
        error: index.outside
          ? `every operation of the description is on another server than ${based.base}`
          : "the description has no operation",
      };
    }
    let proposal;
    try {
      proposal = checkProposal(
        { name: chosen, spec: address.spec, base: based.base },
        { taken: ApiHost.takenNames },
      );
    } catch (e) {
      return { error: /** @type {Error} */ (e).message };
    }
    return {
      proposal,
      entry: indexed.entry,
      operations,
      outside: index.outside,
      signIn: signInOf(whole),
    };
  },

  /**
   * `t` on `:api add`'s question (behaviour 33, decision 48): the service is tried in memory for
   * every connection until Vimma quits or `:api drop`, read-only and without a token, and without
   * the proposed marker, since its address came from the user.
   * @param {PreparedAdd} prepared
   * @returns {{ text: string, error: boolean }}
   */
  tryAdded({ proposal: p, entry, signIn }) {
    const name = p.name;
    if (serviceNamed(name) || ApiHost.takenNames.includes(name)) {
      return {
        text: `${name}: Vimma has a service of that name now; nothing was tried`,
        error: true,
      };
    }
    const service = triedService(p, { proposed: false, signIn });
    if (!service)
      return { text: `${name}: the service would not read back; nothing was tried`, error: true };
    tries.set(name, {
      service,
      entry,
      owner: null,
      by: ":api add",
      ended: false,
      proposed: false,
      token: null,
      dates: null,
    });
    // Behaviour 45: its token is typed now, held in memory until the try ends.
    const token = signsIn(service) ? `; run :api token ${name} for its token` : "";
    return {
      text: `${name}: tried for every agent until Vimma quits${token} (:api keep ${name} keeps it)`,
      error: false,
    };
  },

  /**
   * `k` on `:api add`'s question (behaviour 33): its file, without `proposed`.
   * @param {PreparedAdd} prepared
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async keepAdded({ proposal: p, entry, signIn }) {
    const written = await writeKept(p, entry, { proposed: false, signIn });
    if ("error" in written) return { text: `${p.name}: ${written.error}`, error: true };
    const token = signsIn(signIn) ? `; run :api token ${p.name}` : "";
    return {
      text: `${p.name}: kept in ${APIS_DIR}/${p.name}.toml; requests go to ${p.base}${token}`,
      error: false,
    };
  },

  /**
   * `:api keep <name>` (behaviour 32, decision 28): writes a tried service's file, with the values
   * its question showed and `proposed = true` when an agent proposed it, without a new question,
   * because the user typed it. It works while the try runs and after it ended, until Vimma quits,
   * and never replaces a file.
   * @param {string} name
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async keep(name) {
    // Behaviour 55, decision 48: a widening of a kept file is written by rewriting that file's
    // `only` and `purpose` lines, whoever wrote it, because the user typed this command.
    const w = widenedFile(name);
    if (w) {
      const done = await writeWidening(w.base, w.service);
      if (!done.error && widenings.get(name) === w) widenings.delete(name);
      return done;
    }
    const t = tries.get(name);
    if (!t) {
      return {
        text: serviceNamed(name)
          ? `${name}: kept already, in ${APIS_DIR}/${name}.toml`
          : `${name}: no tried service ${name} (:api lists the tries)`,
        error: true,
      };
    }
    if (t.description) {
      // recorded-apis behaviour 18: the same two files `k` on its proposal would have written.
      const written = await writeRecorded(
        {
          name,
          site: t.service.site ?? "",
          purpose: t.service.purpose ?? "",
          only: t.service.only,
          writes: t.service.only.filter((id) => recordedWrite(t.entry.index, id)),
          // Behaviour 60: the values the try's question showed, which its service holds.
          values: { headers: t.service.headers, defaults: t.service.defaults ?? [], more: 0 },
        },
        t.description,
        { keeping: t },
      );
      if ("error" in written) return { text: `${name}: ${written.error}`, error: true };
      if (tries.get(name) === t) tries.delete(name);
      const now = serviceNamed(name);
      return {
        text: now ? keptNotice(now, t.entry.index) : `${name}: kept in ${APIS_DIR}/${name}.toml`,
        error: false,
      };
    }
    // Taken now: the try may end while the file is written, which drops its token.
    const { token, dates } = t;
    // Behaviour 63: keeping stores the same token, so a refusal of the try's stays with it.
    const refusal = refusals.get(tokenKey(name, true));
    const written = await writeKept(t.service, t.entry, {
      proposed: t.proposed,
      keeping: t,
      signIn: signInAs(t.service),
    });
    if ("error" in written) return { text: `${name}: ${written.error}`, error: true };
    // The file is in force now (writeKept read the folder again), so the try goes.
    if (tries.get(name) === t) {
      tries.delete(name);
      tokenChanged(tokenKey(name, true));
    }
    // An ended try's name is free, so another try may have taken its place before this keep:
    // the notice names where requests go, so the user sees what was written.
    const kept = `${name}: kept in ${APIS_DIR}/${name}.toml; requests go to ${t.service.base}`;
    if (!signsIn(t.service)) return { text: kept, error: false };
    // Stored only while the try still holds it: a `:api drop` or `--forget` during the write
    // ended it, and the user's forget is not undone.
    if (!token || t.token !== token)
      return { text: `${kept}; run :api token ${name}`, error: false };
    // Behaviour 45: the token typed for the try is stored as any token is, bound to the origin
    // of the base the file now holds.
    // The date the user typed is their note (behaviour 76): one that passed while the try ran is
    // not kept, and the token is stored all the same, as the try sent it.
    const expires = dates?.expires ?? null;
    const passed = expires !== null && expiryStage(expires, dayBefore(today())).stage === "expired";
    const said = await ApiHost.storeToken(name, token, t.service.origin, passed ? null : expires);
    if (!said.error && refusal?.origin === t.service.origin) {
      refusals.set(name, refusal);
      refusalSaid.set(name, tokenGen(name));
    }
    if (said.error)
      return { text: `${kept}; ${said.text.replace(/^api [^:]+: /, "")}`, error: true };
    const note = passed ? ` without its expiry date ${expires}, which has passed` : "";
    return { text: `${kept}; its token is stored${note}`, error: false };
  },

  /**
   * `:api drop <name>` (behaviour 34): ends a try at once; `:api keep` can still keep it until
   * Vimma quits. Refused on a kept service, which `:api remove` removes.
   * @param {string} name
   * @returns {{ text: string, error: boolean }}
   */
  drop(name) {
    // Behaviour 55: a widening of a kept file ends as a try does.
    const w = widenedFile(name);
    if (w && !w.ended) {
      endWidenings((x) => x === w);
      return {
        text: `${name}: widening ended (:api keep ${name} writes it until Vimma quits)`,
        error: false,
      };
    }
    const t = tries.get(name);
    if (t && !t.ended) {
      endTries((x) => x === t);
      return {
        text: `${name}: try ended (:api keep ${name} keeps it until Vimma quits)`,
        error: false,
      };
    }
    if (serviceNamed(name) || rows.some((r) => r.fileName === serviceFileName(name))) {
      return {
        text: `${name}: kept, not tried; :api remove ${name} removes its file`,
        error: true,
      };
    }
    return {
      text: t ? `${name}: its try has ended already` : `${name}: no tried service ${name}`,
      error: true,
    };
  },

  /**
   * The connection `owner` closed (behaviour 31): its tries end.
   * @param {ConnId} owner
   */
  endTriesOf(owner) {
    endTries((t) => t.owner === owner);
    endWidenings((w) => w.owner === owner);
  },

  /**
   * `:mcp revoke` (decision 36): every agent's try ends; a try of `:api add`, the user's own, stays.
   * @returns {number} how many ended
   */
  endAgentTries() {
    revokes++;
    return endTries((t) => t.owner !== null) + endWidenings(() => true);
  },

  /**
   * The names a new proposal, try or `:api add` may not take: every service file's, those with
   * an error included (behaviour 22), and every try's that has not ended.
   * @returns {string[]}
   */
  get takenNames() {
    return [
      ...ApiHost.fileNames,
      ...[...tries].flatMap(([name, t]) => (t.ended ? [] : [name])),
      ...renaming,
    ];
  },

  /**
   * The service named `name` in force for `owner`: a kept one, else a try that is `owner`'s or
   * every connection's (behaviour 31). `owner` null: as a connection that tried nothing sees it.
   * @param {string} name @param {ConnId | null} owner
   * @returns {ApiService | null}
   */
  serviceFor(name, owner) {
    const kept = serviceNamed(name);
    // Behaviour 58: a service the user turned off is in force for no agent; a try never has a
    // kept service's name, so nothing takes its place. A widening `owner` tries comes first
    // (behaviour 55): the kept file with its wider `only`.
    if (kept) return kept.enabled ? (liveWidening(name, owner)?.service ?? kept) : null;
    return liveTry(name, owner)?.service ?? null;
  },

  /**
   * Whether `name` is a kept service the user turned off (behaviour 58, decision 51): an agent's
   * find or call that names it is told so, before anything is asked or sent.
   * @param {string} name
   */
  isOff(name) {
    return serviceNamed(name)?.enabled === false;
  },

  /**
   * The services in force for `owner`: the kept ones, then the tries it sees, each marked.
   * @param {ConnId | null} owner
   * @returns {{ service: ApiService, tried: boolean }[]}
   */
  servicesFor(owner) {
    const kept = services.flatMap((service) =>
      service.enabled
        ? [{ service: liveWidening(service.name, owner)?.service ?? service, tried: false }]
        : [],
    );
    const tried = [...tries.keys()].flatMap((name) => {
      const t = liveTry(name, owner);
      return t && !serviceNamed(name) ? [{ service: t.service, tried: true }] : [];
    });
    return [...kept, ...tried];
  },

  /**
   * Whether a proposal of `name` by `owner` would widen a service in force for it (behaviour 37):
   * a kept service, or `owner`'s own try; never a try of `:api add`, which is every connection's.
   * @param {string} name @param {ConnId} owner
   */
  widenable(name, owner) {
    // A service the user turned off is in force for no agent (behaviour 58), so none widens it.
    const kept = serviceNamed(name);
    return kept ? kept.enabled : liveTry(name, owner)?.owner === owner;
  },

  /**
   * Whether the service `owner` sees as `name` is a try (behaviour 31): it reads only and takes
   * no token.
   * @param {string} name @param {ConnId | null} owner
   */
  isTried(name, owner) {
    return !serviceNamed(name) && !!liveTry(name, owner);
  },

  /**
   * Whether the recorded operation `id`, in force for a caller, is outside the kept file of
   * `name`: only a widening that caller tries adds such an operation, and it reads only until
   * `:api keep` writes it (recorded-apis behaviour 19), as a try's do. Read from the file rather
   * than from the widening, so that a widening that ends while a call waits still counts.
   * `isTried` is false for a widening of a kept file, so a call checks this as well.
   * @param {string} name @param {string} id
   */
  outsideKept(name, id) {
    const kept = serviceNamed(name);
    return !!kept && isRecorded(kept) && !(kept.only ?? []).includes(id);
  },

  /**
   * Whether a try of that name, running or ended, is held (`:api token`'s refusal, behaviour 31).
   * @param {string} name
   */
  hasTry(name) {
    return tries.has(name) && !serviceNamed(name);
  },

  /** The names of the tries, running or ended, for `:api keep`'s and `:api drop`'s completion. */
  get triedNames() {
    return [...tries.keys()];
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
    const stem = serviceStem(fileName);
    // recorded-apis behaviour 21: a recorded service's description goes with it, and so does
    // one beside a file with an error, which may be a recorded service's being edited.
    const recorded = stem && (!row.service || isRecorded(row.service)) ? recordedName(stem) : null;
    const json = row.service && !isRecorded(row.service) ? ownDescription(row.service) : recorded;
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
    const w = writer;
    const name = serviceStem(fileName);
    let tokenKept = false;
    const moved = await asVimmaWrite([fileName], async () => {
      const r = await w.trash(files);
      if ("error" in r) return r;
      if (name && isServiceName(name)) {
        try {
          await ApiKeys.delete(name);
          tokenChanged(name);
        } catch (e) {
          // A locked store whose primary password was refused, or a keyring that failed: the
          // token stays, and a restore would bring it back, so the user is told (review of
          // Delivery 9).
          console.error("vimma: a removed service's token could not be forgotten", e);
          tokenKept = true;
        }
        problems.delete(name);
        recordedKept.delete(name);
        // recorded-apis behaviour 14: `:api remove` forgets the seen list of the name too.
        ApiRecorder.forget(name);
      }
      // Moved aside, a file is no longer seen: one copied back by hand is said again.
      (await loadSeen()).delete(fileName);
      await saveSeen();
      await readAgain(w);
      return r;
    });
    if ("error" in moved) return { text: `${shown}: ${moved.error}`, error: true };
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
    const w = writer;
    const r = await asVimmaWrite([fileName], async () => {
      const back = await w.restore(fileName, [`${stem}.json`, recordedName(stem)]);
      if ("error" in back) return back;
      (await loadSeen()).add(fileName);
      await saveSeen();
      await readAgain(w);
      return back;
    });
    if ("error" in r) return { text: `${stem}: ${r.error}`, error: true };
    const kept = r.kept.length ? `; ${r.kept.join(", ")} stays aside (a file has its name)` : "";
    const restored = ApiHost.service(stem);
    const token = restored && signsIn(restored) ? `; run :api token ${stem}` : "";
    return { text: `${stem}: restored${kept}${token}`, error: false };
  },

  /**
   * `:api rename <from> <to>` (behaviour 75): a kept service's file moved to its new name, never
   * over a file, then its stored token moved without being decrypted, and the file moved back
   * when the token cannot be, so that a failure leaves the service as it was. The record of the
   * files seen and a failed refresh's reason follow the name; the cached index, keyed by the
   * description's address, needs nothing. Reading the folder again ends every allowance and
   * record of the old name (folderRead's listeners, decision 59).
   * @param {string} from @param {string} to  as parseApiCommand took them
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async rename(from, to) {
    if (!writer) return { text: `${from}: ${APIS_DIR}/ cannot be written yet`, error: true };
    // recorded-apis gap G11: a recorded service keeps the name its operations were approved and
    // recorded under; a new name is a new recording.
    if (isRecorded(serviceNamed(from))) {
      return {
        text: `${from}: a recorded service keeps its name; record the site again under the new one with :api record ${to}`,
        error: true,
      };
    }
    const plan = checkRename(from, to, { rows, folderNames, tries: [...tries.keys()] });
    if ("error" in plan) return { text: plan.error, error: true };
    if (renaming.has(to)) {
      return {
        text: `${to}: another rename is moving a file to that name; nothing was renamed`,
        error: true,
      };
    }
    // Held until the folder is read again: no try or proposal may start under the new name
    // while the file and the token move (review of behaviour 75).
    renaming.add(to);
    try {
      return await asVimmaWrite([plan.fromFile, plan.toFile], () =>
        renameNow(from, to, plan, /** @type {ApiService} */ (serviceNamed(from))),
      );
    } finally {
      renaming.delete(to);
    }
  },

  /**
   * Tells `listener` the name of each service the user removes, so that the gate's allowances
   * and each connection's records of it end (decision 59).
   * @param {(name: string) => void} listener
   */
  onRemoved(listener) {
    removedListeners.add(listener);
  },

  /**
   * @param {(name: string) => void} listener  told when a kept service's entry reads differently
   *   or goes, or its token is entered, forgotten or moved (agent-apis behaviour 41)
   */
  onChanged(listener) {
    changedListeners.add(listener);
  },

  /**
   * @param {() => void} listener  told after each read of the folder, once its services are in
   *   force: a keep's new file ends a recording's `○ not kept` mark (recorded-apis behaviour 3)
   */
  onRead(listener) {
    readListeners.add(listener);
  },

  /**
   * A kept service's revision (behaviour 41): it changes whenever the service's entry or its
   * token does, so that a standing write allowance made at one revision covers nothing at
   * another.
   * @param {string} name
   */
  revision(name) {
    return revisions.get(name) ?? 0;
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
   * Tests only: runs as `:api rename` starts to move the file, before it has moved.
   * @type {(() => void) | null}
   */
  _duringRenameForTests: null,

  /**
   * Tests only: awaited at the end of a write, move or removal of a service file, after the
   * seen record changed and before the folder is read again (readAgain).
   * @type {(() => Promise<void>) | null}
   */
  _beforeReadAgainForTests: null,

  /**
   * Tests only: run once a proposal's description is downloaded, before its checks, so a test can
   * change a setting while the download runs.
   * @type {(() => Promise<void>) | null}
   */
  _afterProposalDownloadForTests: null,

  /**
   * The service in force named `name`, or null.
   * @param {string} name
   * @returns {ApiService | null}
   */
  service(name) {
    return serviceNamed(name);
  },

  /**
   * What a call of the recorded service `name` is built from, for `owner` (docs/specs/
   * recorded-apis.md behaviours 22, 23 and 31): its description and that description's whole
   * index, since buildRecordedRequest applies `only` itself and checks a path argument against
   * every other operation; and the age warning of a description older than 30 days. A kept
   * service's description is the file beside it, a try's its seen list.
   * @param {string} name @param {ConnId} owner
   * @returns {Promise<{ index: ApiIndex, description: RecordedDescription, age: string | null }
   *   | { error: string }>}
   */
  async recordedCall(name, owner) {
    await loadRecorded();
    const kept = serviceNamed(name);
    /** @type {{ index: ApiIndex, description: RecordedDescription } | { error: string }} */
    let got;
    if (kept) got = isRecorded(kept) ? await keptRecorded(kept) : { error: noService(name) };
    else {
      const t = liveTry(name, owner);
      got = t?.description
        ? { index: t.entry.index, description: t.description }
        : { error: noService(name) };
    }
    if ("error" in got) return got;
    return {
      index: got.index,
      description: got.description,
      age: ageWarning(name, got.description.recorded, today()),
    };
  },

  /**
   * Whether the operation `id` of the recorded service `name` is marked stale under
   * `description` (recorded-apis behaviour 29): refused before anything is asked or sent until a
   * new recording replaces the description.
   * @param {string} name @param {RecordedDescription} description @param {string} id
   */
  isStale(name, description, id) {
    return staleOf(name, description).has(id);
  },

  /**
   * The values of the derived parameters a recorded call left out (recorded-apis behaviour 63),
   * fetched under the caller's grant before the call's question, in the call's container:
   * `fetched`, keyed as buildRecordedRequest takes them, or the outcome that ends the call with
   * nothing sent. The caller builds the request again with them.
   * @param {Readonly<ApiRequest>} request  built with `recorded.pending`
   * @param {{ asked: ApiService, owner: ConnId, userContextId: number,
   *   recorded: RecordedCallOptions, allowed: () => boolean }} how  `allowed`: whether the
   *   caller still holds the grant the fetch is made under, read again before each read
   * @returns {Promise<{ fetched: Map<string, string> } | CallOutcome>}
   */
  async fetchParams(request, { asked, owner, userContextId, recorded, allowed }) {
    const still = () => allowed() && sameService(ApiHost.serviceFor(asked.name, owner), asked);
    if (!recordedOn() || !isRecorded(asked) || !request.recorded?.pending?.length || !still()) {
      return { net: "changed", error: changed(asked) };
    }
    return fetchParams(asked, recorded, request, userContextId, { owner, still });
  },

  /**
   * Whether `n` more recorded calls of `kind` (one, or a batch's) would pass the day's `cap` of
   * the service `name` (recorded-apis behaviour 33), across connections and restarts; null when
   * they fit.
   * @param {string} name @param {"read" | "write"} kind @param {number} cap @param {number} [n]
   */
  recordedOver(name, kind, cap, n = 1) {
    return recordedCounts.over(name, kind, Date.now(), cap, n);
  },

  /**
   * Whether the container `userContextId` holds a cookie for one of `site`'s own hosts
   * (recorded-apis behaviour 24, decision 21).
   * @param {string} site @param {number} userContextId
   */
  hasSiteCookie(site, userContextId) {
    return siteCookie(site, userContextId);
  },

  /**
   * Tests only: what a restart does to the recorded services' counts and stale marks. Memory is
   * emptied and the files are read again at their next use, as in a new session.
   */
  async reloadRecordedForTests() {
    await loadRecorded();
    await recordedSaved;
    recordedCounts = new RecordedCounts();
    staleMarks.clear();
    staleRuns.clear();
    recordedRead = null;
  },

  /** Tests only: forgets every recorded service's counts, stale marks and runs, files included. */
  async forgetRecordedForTests() {
    await loadRecorded();
    await recordedSaved;
    recordedCounts = new RecordedCounts();
    staleMarks.clear();
    staleRuns.clear();
    await saveRecorded();
  },

  /**
   * Sends one operation's request, as buildRequest made it, byte for byte (decision 16), in the
   * container `userContextId` (decision 5), through api-net.mjs, and shapes what came back
   * (behaviours 12 and 14). A service with `auth = "token"` gets its token attached here, as
   * `Authorization: Bearer`, in `token_header` (decision 7) or in the query parameter
   * `token_query` names (behaviour 53), and one with `auth = "basic"` its user name and password
   * as `Authorization: Basic`, only when the request's address is under the service's `base` and
   * the token was stored for the origin of that `base` (behaviours 6 and 8); the result is
   * scrubbed of it, in each of its forms, before it leaves this module. Nothing is sent for such
   * a service without a token (behaviour 7). The address sent with a query token is made here
   * and goes only to the network: everything else keeps the request's, which reads `[token]`.
   * A recorded service's read (docs/specs/recorded-apis.md behaviours 23 to 29, decision 11)
   * comes with `recorded` and only then carries a session: the cookies of the container
   * `userContextId`, which the caller chose as the call's container (signInContainer), with the
   * site's page as its origin and referrer (api-net.mjs). Its address is checked again here, an
   * `https` address on one of the site's own hosts, and so are its stale mark, the day's cap and
   * the container's cookie, after every wait (behaviour 24's step 5); its reply is read for drift
   * before anything of it is shaped (behaviour 29), and the fields a derived value comes from are
   * left out of it (behaviour 27).
   * @param {Readonly<ApiRequest>} request
   * @param {{ asked: ApiService, owner?: ConnId | null, userContextId: number, fields?: unknown,
   *   maxChars?: number, serviceMax?: number, cap?: number, idempotencyKey?: string,
   *   saveAs?: string, follow?: SaveFollow,
   *   pace?: (last?: () => Promise<boolean>) => Promise<string | null | false>,
   *   recorded?: RecordedCallOptions }} options
   *   `asked`: the entry the request and its question were built from; `owner`: the connection
   *   that calls, which sees its own tries; `idempotencyKey`: the `Idempotency-Key` header's
   *   value for a request whose operation declares it (behaviour 51); the rest as callResult
   *   takes them (`cap`: a batch item's share of the batch's cap, behaviour 38; `saveAs`: a
   *   read's reply comes back whole as the file to save, scrubbed here as a result is,
   *   docs/specs/agent-export.md behaviour 16, with the service's next pages in it (savePages),
   *   each counted and told through `follow`; `pace`: a batch's turn of decision 44, taken after
   *   every other wait, so that the second it counts starts when the request goes out; it
   *   answers why nothing is to be sent after all, or null; given `last`, the recorded call's
   *   second name lookup, it runs it after its wait and before its turn, and answers false when
   *   that refused the name)
   * @returns {Promise<CallOutcome>}
   *   `retryIn`: a 429's or a 403's named wait of at most a minute, after which a batch sends
   *   the request once more (behaviour 51);
   *   `net`: what the network answered (NetResult's kind), or `no-token`, `off` and `paused` when
   *   nothing was sent; `pause`: the pause the reply started (behaviours 48 and 66), to be said;
   *   `status`: the reply's, also when its body was refused (behaviour 49's run of failures);
   *   `sent`: the request reached the network and may have gone out (agent-chat-v2 Behaviour 21's
   *   record), never for a refusal before it, the address check's included; `tokenRefused`: this
   *   reply's 401 marked the service's token refused (behaviour 63), to be said once
   */
  async call(
    request,
    {
      asked,
      owner = null,
      userContextId,
      fields,
      maxChars,
      serviceMax,
      cap,
      idempotencyKey,
      saveAs,
      follow,
      pace,
      recorded,
    },
  ) {
    // What is asked is what is sent (decision 16): the entry the question was built from, and
    // only while it is still the one in force, checked again after every wait below.
    const still = () => sameService(ApiHost.serviceFor(asked.name, owner), asked);
    // recorded-apis decision 11: a session goes only with a recorded service's read that
    // buildRecordedRequest made, and never with any other request.
    if (recorded || isRecorded(asked) || request.recorded) {
      const refused = recordedRefusal(request, asked, recorded, saveAs);
      if (refused) return refused;
    }
    // What is sent is what was asked because agent-commands passes the very object it made the
    // question from; buildRequest freezes it, and this shallow check only keeps a later caller
    // in Vimma from handing in a request it changed.
    if (!Object.isFrozen(request)) {
      return { net: "off", error: `${asked.name}: the request is not as asked; nothing was sent` };
    }
    if (asked.name !== request.service || !still())
      return { net: "changed", error: changed(asked) };
    const service = asked;
    // A map without a prototype, so that no header name can reach one (behaviour 52's review).
    /** @type {Record<string, string>} */
    const headers = Object.assign(Object.create(null), {
      // recorded-apis behaviour 56: a recorded operation's own media type, when one was kept.
      Accept: request.recorded?.accept ?? "application/json, text/*;q=0.5",
    });
    // Behaviour 52: a required header's fixed value and the user's `[headers]`, as buildRequest
    // made them from the entry asked; it left out the names the browser or the token sets.
    for (const [name, value] of request.headers ?? []) headers[name] = value;
    let token = null;
    /** @type {Secrets | undefined} what the result is scrubbed of */
    let secrets;
    let url = request.url;
    let key = "";
    let gen = 0;
    if (signsIn(service)) {
      // The address is checked again here, beside the token, rather than trusted from
      // buildRequest: the token goes to `base` and nowhere else (behaviour 8).
      if (!underBase(request.url, service)) {
        return {
          net: "off",
          error: `${service.name}: the address is not under its base; nothing was sent`,
        };
      }
      // A try of `:api add` holds its token in memory (behaviour 45); a kept service's is stored.
      const t = serviceNamed(service.name) ? null : liveTry(service.name, owner);
      // Taken before the token is read: a token entered meanwhile is a newer generation, and a
      // reply to this request says nothing about it (behaviour 63).
      key = tokenKey(service.name, !!t);
      gen = tokenGen(key);
      token = t ? t.token : await ApiKeys.get(service.name, service.origin, checkedAs(service));
      if (token === null) return { net: "no-token", error: noToken(service) };
      // The store may have waited (a keyring): apis/ may have changed meanwhile.
      if (!still()) return { net: "changed", error: changed(service) };
      if (service.auth === "basic") {
        // ApiKeys hands out only a value stored as a pair (checkBasic); checked again here, as a
        // try's held value is.
        if ("error" in checkBasic(token)) return { net: "no-token", error: noToken(service) };
        headers.Authorization = `Basic ${btoa(token)}`;
        secrets = basicSecrets(token);
      } else if (service.tokenQuery !== null) {
        try {
          url = sentUrl(request, service.tokenQuery, token);
        } catch (e) {
          if (!(e instanceof ApiRequestError)) throw e;
          return { net: "off", error: `${service.name}: ${e.message}` };
        }
        secrets = token;
      } else {
        headers[service.tokenHeader ?? "Authorization"] = service.tokenHeader
          ? token
          : `Bearer ${token}`;
        secrets = token;
      }
    }
    // A recorded call carries a session, which ApiNet.send itself looks up as for that session
    // and refuses before the channel opens.
    if (!request.read && !recorded) {
      // A write is refused before its channel opens when the name resolves to a local address
      // (ApiNet.resolve), since the check once connected would stop it only after the request
      // was written. The lookup may wait: the entry is checked again after it.
      const refused = await ApiNet.resolve(
        request.url,
        userContextId,
        ApiHost.limits.callTimeoutMs ?? CALL_TIMEOUT_MS,
      );
      if (!still()) return { net: "changed", error: changed(service) };
      // A lookup that ran out of time or found nothing sent nothing, so it is no outcome
      // unknown (decision 44).
      if (refused?.kind === "timeout" || refused?.kind === "error") {
        const host = new URL(request.url).host;
        return {
          net: "unresolved",
          error: `${host} did not resolve${refused.kind === "timeout" ? " in time" : ""}; nothing was sent`,
        };
      }
      if (refused) return ApiHost.shaped(request, refused, { fields, maxChars, serviceMax });
    }
    if (pace && !recorded) {
      // Last of the waits: from here to the channel's open there is no await (ApiNet.send).
      // Without a lookup to run, the pace never answers false.
      const stop = await pace();
      if (typeof stop === "string") return { net: "off", error: stop };
      if (!still()) return { net: "changed", error: changed(service) };
    }
    /** The derived values this recorded call sends, withheld from its reply (RA12). */
    /** @type {string[]} */
    let derivedValues = [];
    if (recorded && request.recorded?.derived.length) {
      // recorded-apis behaviour 24, step 5, then behaviour 27: the read for a derived value, and
      // the cookie, fetched for this request alone, before its name lookup and its turn of the
      // pace, so that the second the pace counts still starts at its channel's open.
      const got = await fetchDerived(asked, recorded, request, userContextId, { owner, still });
      if (!("headers" in got)) return got;
      if (!still()) return { net: "changed", error: changed(service) };
      for (const [name, value] of got.headers) headers[name] = value;
      derivedValues = got.headers.map(([, value]) => value);
    }
    // Behaviour 51: Vimma's own key, only where the operation declares the header; the agent
    // never sets a header (decision 8).
    if (request.idempotent && idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
    const shape = {
      fields,
      maxChars,
      serviceMax,
      cap,
      // recorded-apis behaviour 27, RA12: a derived value the call sent reaches no agent, also
      // when the reply echoes it; a recorded call carries no token.
      // Behaviour 63: and so does a parameter's value Vimma fetched for it.
      token:
        derivedValues.length || request.recorded?.fetched?.length
          ? [...derivedValues, ...(request.recorded?.fetched ?? []).map((f) => f.value)]
          : secrets,
      saveAs,
      // recorded-apis behaviour 27, RA12: a derived value's source field reaches no agent.
      ...(recorded
        ? {
            omit: derivedSourceFields(recorded.description.operations, recorded.operation.id),
            // recorded-apis behaviour 29: a site's error page is not shown to the agent.
            recorded: true,
          }
        : {}),
    };
    /** @type {NetResult | null} the last reply, read for drift (recorded-apis behaviour 29) */
    let lastNet = null;
    /**
     * Sends `req` to `to` (its address, with a query token filled in) with the headers above
     * and shapes the reply; for a page of a save too (docs/specs/agent-export.md behaviour 20).
     * @param {Readonly<ApiRequest>} req @param {string} to
     */
    const once = async (req, to) => {
      // Behaviour 48: a pause that began during the waits above holds for this request too.
      if (rates.servicePause(service, Date.now())) {
        return {
          net: "paused",
          error: `${service.name} asked Vimma to wait; nothing was sent`,
        };
      }
      let counted = 0;
      const kind = req.read ? "read" : "write";
      /** Why the recorded call was held at its last step, or null. */
      const hold = { why: /** @type {CallOutcome | null} */ (null) };
      /**
       * A recorded call's last step, which ApiNet.send runs after its name lookup and right
       * before the channel opens (recorded-apis behaviours 24, 28 and 33): a write's or a
       * batch item's turn of the pace of one request a second, then the stale mark, the day's
       * cap and the container's cookie again (step 5), the call counted as it passes the cap
       * with no wait between, so that calls made at the same time cannot all fit (RA10), and
       * the pace's second counts from the channel's open; it is taken back below when nothing
       * was sent. The name's second lookup (`lookAgain`) is made after the pace's wait and before
       * its turn, so that nothing waits between the turn and the open.
       * @param {() => Promise<boolean>} lookAgain
       */
      const ready = async (lookAgain) => {
        if (!recorded) return true;
        if (pace) {
          const stop = await pace(lookAgain);
          // The name was refused at its second lookup: ApiNet.send says why.
          if (stop === false) return false;
          if (stop !== null) {
            hold.why = { net: "off", error: stop };
            return false;
          }
        } else if (!(await lookAgain())) {
          return false;
        }
        // The feature turned off, or the service's file changed, during the lookup or the pace.
        if (!recordedOn()) {
          hold.why = {
            net: "off",
            error: `${service.name}: recorded APIs are off; nothing was sent`,
          };
          return false;
        }
        if (!still()) {
          hold.why = { net: "changed", error: changed(service) };
          return false;
        }
        hold.why = recordedLate(asked, recorded, userContextId, kind);
        if (hold.why) return false;
        counted = Date.now();
        recordedCounts.add(service.name, kind, counted);
        return true;
      };
      /** @type {NetResult} */
      let net;
      try {
        net = await ApiNet.send({
          url: to,
          method: req.method,
          headers,
          body: req.body,
          contentType: req.contentType,
          maxBytes: ApiHost.limits.replyBytes ?? MAX_REPLY_BYTES,
          timeoutMs: ApiHost.limits.callTimeoutMs ?? CALL_TIMEOUT_MS,
          userContextId,
          // recorded-apis behaviour 24, I9: the site's page as origin and referrer, which hold no
          // value of the user's.
          ...(recorded
            ? {
                session: {
                  origin: `https://${request.recorded?.from}`,
                  referrer: `https://${request.recorded?.from}/`,
                },
                ready,
              }
            : {}),
        });
      } catch (e) {
        if (counted) recordedCounts.remove(service.name, kind, counted);
        throw e;
      }
      if (hold.why) return hold.why;
      lastNet = net;
      // Behaviour 60: the service's view shows its last call, recorded here where the request
      // went out, so that a call refused before it was sent (a write to a local name above,
      // Firefox's check changed, its refusal before connecting, a port it never opens) is none.
      // The same test says `sent` for a conversation's record (agent-chat-v2 Behaviour 21).
      const sent = net.kind !== "unchecked" && !("unsent" in net && net.unsent);
      // recorded-apis behaviour 33: a call sent counts towards the day's cap, kept in the
      // profile; one refused before it went counts nothing.
      if (counted && !sent) recordedCounts.remove(service.name, kind, counted);
      else if (counted) saveRecorded();
      // A session request's own lookup that ran out of time sent nothing (ApiNet.send), as a
      // write's lookup above says it: no outcome unknown (decision 44).
      if (net.kind === "timeout" && !sent) {
        return {
          net: "unresolved",
          error: `${new URL(to).host} did not resolve in time; nothing was sent`,
        };
      }
      if (sent) {
        rates.called(owner ?? "", service, {
          at: Date.now(),
          method: req.method,
          status: "status" in net ? String(net.status) : (SENT_WORDS[net.kind] ?? "failed"),
        });
      }
      // Behaviour 63: only a reply to a request that carried the token says anything about it.
      const refused =
        token !== null &&
        (net.kind === "reply" || net.kind === "redirect") &&
        noteTokenStatus(key, service.origin, gen, net.status, Date.now());
      const shaped = {
        ...ApiHost.shaped(req, net, shape),
        ...(sent ? { sent: /** @type {const} */ (true) } : {}),
        ...(refused ? { tokenRefused: true } : {}),
      };
      if (net.kind === "redirect") return { ...shaped, status: net.status };
      // Behaviour 48: the back-off the service asks for holds for every connection. Its headers
      // can only pause calls to the service that sent them, at most 5 minutes.
      if (net.kind !== "reply") return shaped;
      const now = Date.now();
      const said = {
        status: net.status,
        headers: { ...net.rate, ...(net.retryAfter ? { "retry-after": net.retryAfter } : {}) },
      };
      const backOff = backOffOf(said, now);
      const retryIn = batchWaitOf(said, now);
      const replied = {
        ...shaped,
        status: net.status,
        ...(retryIn === null ? {} : { retryIn }),
      };
      if (!backOff || !rates.pause(service, backOff, now)) return replied;
      const pause = rates.servicePause(service, now);
      return pause ? { ...replied, pause } : replied;
    };
    const startedAt = Date.now();
    const first = await once(request, url);
    if (recorded) {
      return recordedReply(
        first,
        lastNet,
        asked,
        recorded,
        request.read,
        { secrets: shape.token, omit: shape.omit ?? [] },
        request.recorded?.agentArgs === true,
      );
    }
    if (saveAs === undefined || !("result" in first) || !first.result.page) return first;
    return ApiHost.savePages(first, {
      request,
      service,
      startedAt,
      still,
      // A token entered, forgotten or moved meanwhile is a newer generation: the old one is not
      // sent on to the next pages (the review of Delivery 4).
      tokenSame: () => token === null || tokenGen(key) === gen,
      follow,
      token: secrets,
      saveAs,
      // Where the host puts a query token (sentUrl, above), or null.
      tokenQuery: signsIn(service) && service.auth !== "basic" ? service.tokenQuery : null,
      send: (/** @type {Readonly<ApiRequest>} */ req) =>
        once(
          req,
          signsIn(service) && service.auth !== "basic" && service.tokenQuery !== null
            ? sentUrl(req, service.tokenQuery, /** @type {string} */ (token))
            : req.url,
        ),
    });
  },

  /**
   * A save's pages (docs/specs/agent-export.md behaviours 19 to 24, decision 18): from the first
   * page's reply, the `rel="next"` targets under the service's `base` are requested one after
   * another as the first was, with the token `call` read for it, each counted by `follow.before`
   * against the service's rates (behaviour 20) and its outcome told to `follow.after`, within
   * MAX_PAGES, MAX_PAGES_BYTES and MAX_FOLLOW_MS (api-pages.mjs); then the pages are joined into
   * one file (joinSave), checked against the token in each of its forms. A page that fails (not
   * a 2xx JSON reply of the save's shape, a network error, a pause the service asked for, the
   * rates, an entry or a token that changed, a connection that closed) ends the call with its
   * error: nothing is saved or asked. The first page's status, pause and refused token are told
   * to `follow.after` before any later page's and left out of the outcome, so that the first
   * page's 2xx does not end the run of failures a later page lengthened (agent-apis behaviour
   * 49) and nothing is said twice (the review of Delivery 4).
   * @param {CallOutcome & { result: CallResult }} first  the first page's, as `call` shaped it
   * @param {{ request: Readonly<ApiRequest>, service: ApiService, startedAt: number,
   *   still: () => boolean, tokenSame: () => boolean, follow?: SaveFollow, token?: Secrets,
   *   saveAs: string,
   *   tokenQuery: string | null, send: (req: Readonly<ApiRequest>) => Promise<CallOutcome> }} how
   * @returns {Promise<CallOutcome>}
   */
  async savePages(
    first,
    { request, service, startedAt, still, tokenSame, follow, token, saveAs, tokenQuery, send },
  ) {
    const page = /** @type {NonNullable<CallResult["page"]>} */ (first.result.page);
    const status = first.result.status;
    follow?.after(first);
    /** What the outcome says besides the result or the error. */
    const said = {
      net: first.net,
      ...(first.sent ? { sent: first.sent } : {}),
      ...(follow
        ? {}
        : {
            ...(first.status !== undefined ? { status: first.status } : {}),
            ...(first.pause ? { pause: first.pause } : {}),
            ...(first.tokenRefused ? { tokenRefused: true } : {}),
          }),
    };
    /** @type {{ net: string, error: string,
     *   refusal?: import("../core/api-rate.mjs").ApiRefusal } | null} */
    let failed = null;
    let followed;
    try {
      followed = await followPages(
        { url: request.url, ...page },
        {
          base: service.base,
          tokenQuery,
          startedAt,
          now: Date.now,
          fetch: async (target, n) => {
            const fail = (/** @type {string} */ net, /** @type {string} */ why) => {
              failed ??= {
                net,
                error: `page ${n} of ${service.name}'s reply failed: ${why}; nothing was saved`,
              };
              return new Error(failed.error);
            };
            // Behaviour 20: each page counts as a read against the service's rates.
            const refusal = follow?.before() ?? null;
            if (refusal) {
              failed = { net: "refused", error: refusal.message, refusal };
              throw new Error(refusal.message);
            }
            if (follow && !follow.live()) {
              failed = { net: "closed", error: "the connection closed; nothing was saved" };
              throw new Error(failed.error);
            }
            if (!still()) {
              failed = { net: "changed", error: changed(service) };
              throw new Error(failed.error);
            }
            if (!tokenSame()) {
              failed = {
                net: "changed",
                error: `${service.name}'s token changed while its pages were read; nothing was saved`,
              };
              throw new Error(failed.error);
            }
            const next = pageRequest(request, target, tokenQuery);
            // The token goes to `base` and nowhere else (behaviour 8): checked again here, beside
            // the token, as for the first page.
            if (signsIn(service) && !underBase(next.url, service)) {
              throw fail("off", "the next page is not under the service's base");
            }
            /** @type {CallOutcome} */
            let got;
            try {
              got = await send(next);
            } catch (e) {
              if (!(e instanceof ApiRequestError)) throw e;
              throw fail("off", e.message);
            }
            follow?.after(got);
            if ("error" in got) {
              if (got.net === "changed" || got.net === "paused") {
                failed = { net: got.net, error: got.error };
                throw new Error(got.error);
              }
              throw fail(got.net, got.error);
            }
            const saved = got.result.page;
            if (!saved)
              throw fail("reply", pageFailure(got.result.status, got.result.problem ?? ""));
            return saved;
          },
        },
      );
    } catch (e) {
      // Set by `fetch` above, which TypeScript does not follow into the closure.
      const why =
        /** @type {{ net: string, error: string,
         *   refusal?: import("../core/api-rate.mjs").ApiRefusal } | null} */ (failed);
      if (!why) throw e;
      return { ...said, ...why, sent: /** @type {const} */ (true) };
    }
    try {
      const joined = joinSave(followed.pages, {
        method: request.method,
        url: request.url,
        status,
        token,
        name: saveAs,
      });
      return {
        ...said,
        result: {
          header: joined.header,
          status,
          save: {
            file: joined.file,
            columns: joined.columns,
            pages: followed.pages.length,
            remain: followed.stop ? remainText(followed.stop) : "",
          },
        },
      };
    } catch (e) {
      if (!(e instanceof ApiReplyError)) throw e;
      return { ...said, error: e.message };
    }
  },

  /**
   * What `call` returns for what the network answered: the result, or the tool error.
   * @param {Readonly<ApiRequest>} request @param {NetResult} net
   * @param {{ fields?: unknown, maxChars?: number, serviceMax?: number, cap?: number,
   *   token?: Secrets, saveAs?: string }} shape
   * @returns {{ net: string, result: CallResult } | { net: string, error: string }}
   */
  shaped(request, net, shape) {
    try {
      const { saveAs } = shape;
      return {
        net: net.kind,
        result:
          saveAs === undefined
            ? callResult(request, net, shape)
            : callSave(request, net, { ...shape, saveAs }),
      };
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
    return ApiKeys.has(service.name, service.origin, checkedAs(service));
  },

  /**
   * Whether the service named `name` may have a token for the origin of its `base`, without
   * decrypting one (behaviours 7 and 9): false when none is stored for it, or it was stored for
   * another origin as far as this session knows. Called before an agent's question, so it never
   * asks for the primary password or a keyring (ApiKeys.peek); the token itself is read only
   * after the yes, by `call`. A try the connection `owner` sees has one when the user typed it
   * (behaviour 45).
   * @param {string} name @param {ConnId | null} [owner]
   */
  async mayHaveToken(name, owner = null) {
    const service = ApiHost.service(name);
    if (!service) return !!liveTry(name, owner)?.token;
    return (await ApiKeys.peek(service.name, service.origin)) !== false;
  },

  /**
   * The origin a token for `name` is bound to (behaviour 6): what `:api token` checks before it
   * opens the masked field. A kept service with `auth = "none"` takes one too, and storing it
   * sets `auth = "token"` in its file (behaviour 45, decision 38): `setsAuth`.
   * @param {string} name
   * @returns {{ service: ApiService, setsAuth: boolean } | { error: string }}
   */
  tokenTarget(name) {
    const service = ApiHost.service(name);
    if (!service) return { error: noService(name) };
    // recorded-apis behaviour 24: its calls carry the container's cookies, and no token.
    if (isRecorded(service)) {
      return {
        error:
          "a recorded service takes no token: its calls carry the sign-in of the container they are made in",
      };
    }
    return { service, setsAuth: service.auth === "none" };
  },

  /**
   * What `:api token` opens on a tried service (behaviour 45, decision 38): the field, for a try
   * of `:api add` that has not ended, whose token is then held in memory; a try of an agent's
   * proposal is refused, since an agent chose its origin (decision 35), and an ended try too.
   * @param {string} name
   * @returns {{ service: ApiService } | { error: string }}
   */
  tryTokenTarget(name) {
    const t = tries.get(name);
    if (!t || serviceNamed(name)) return { error: noService(name) };
    const then = `keep it with :api keep ${name}, then run :api token ${name}`;
    if (t.owner !== null) {
      return {
        error: `${name}: an agent proposed it, and its try takes no token: ${then}`,
      };
    }
    if (t.ended) return { error: `${name}: its try has ended: ${then}` };
    return { service: t.service };
  },

  /**
   * Holds the token the masked field took for a try of `:api add` (behaviour 45) in memory, never
   * stored, until the try ends or `:api keep` stores it; a try without `auth` gets
   * `auth = "token"`, as its kept file then would. Nothing is held when the try ended or its
   * origin changed while the field was open. What it says never holds the token.
   * @param {string} name @param {string} text @param {string} origin  the origin the field showed
   * @param {string | null} [expiresText]
   * @returns {{ text: string, error: boolean }}
   */
  holdTriedToken(name, text, origin, expiresText = null) {
    const checked = checkFor(tries.get(name)?.service)(text);
    if ("error" in checked) return { text: `api ${name}: ${checked.error}`, error: true };
    const day = today();
    // As storeToken: a date that passed at midnight since the field checked it is still taken.
    let dated = checkExpiry(expiresText ?? "", day);
    if ("error" in dated) {
      const late = checkExpiry(expiresText ?? "", dayBefore(day));
      if (!("error" in late)) dated = late;
    }
    if ("error" in dated) return { text: `api ${name}: ${dated.error}`, error: true };
    const target = ApiHost.tryTokenTarget(name);
    if ("error" in target) return { text: `api ${target.error}`, error: true };
    const t = /** @type {Try} */ (tries.get(name));
    if (t.service.origin !== origin) {
      return {
        text: `api ${name}: its try changed while the field was open; nothing was held`,
        error: true,
      };
    }
    if (t.service.auth === "none") {
      // Bearer, as a file with `auth = "token"` and no `token_header` sends it.
      const service = triedService(t.service, {
        proposed: false,
        signIn: { auth: "token", tokenHeader: null },
      });
      if (!service) return { text: `api ${name}: nothing was held`, error: true };
      t.service = service;
    }
    t.token = checked.token;
    t.dates = { expires: dated.expires };
    // Behaviour 63: a token entered again ends its refusal.
    tokenChanged(tokenKey(name, true));
    return {
      text: `api ${name}: token held until the try ends; it is sent only to ${origin} (:api keep ${name} stores it)`,
      error: false,
    };
  },

  /**
   * `:api confirm <name>` before its question (behaviour 43, decision 38): the kept service that
   * carries `proposed = true`, with its operation count when its index is cached (no download);
   * a kept service without it whose `only` holds operations added since they were approved
   * (behaviour 56), whose record `confirmSeen` renews without a question; or why there is
   * nothing to confirm.
   * @param {string} name
   * `ids`: the operations in force under `only` now, which a yes records as seen.
   * `recorded`: a recorded service's site and operations, which its question names
   * (recorded-apis gap G11), each with its method and path (recorded-apis decision 71).
   * @returns {Promise<{ service: ApiService, operations: string | null, ids: string[] | null,
   *   recorded?: { site: string, reads: string[], writes: string[], routes: string[][] } }
   *   | { seen: ApiService, ids: string[], added: string[], gone: string[] }
   *   | { error: string }>}
   */
  async confirmPlan(name) {
    const kept = keptToEdit(name, `then :api confirm ${name}`);
    if ("error" in kept) return kept;
    const { service } = kept;
    if (isRecorded(service)) {
      // recorded-apis gap G11: a hand-written `proposed = true` is confirmed as on any service,
      // the question naming the site and the operations as the proposal's did.
      if (!service.proposed) {
        return { error: `${name}: not proposed by an agent; there is nothing to confirm` };
      }
      const r = await keptRecorded(service);
      if ("error" in r) return { error: `${name}: ${r.error}` };
      const writes = service.only.filter((id) => recordedWrite(r.index, id));
      const site = r.description.site;
      return {
        service,
        operations: operationsText(countsOf(r.index, service, service.only)),
        ids: null,
        recorded: {
          site: service.site ?? "",
          reads: service.only.filter((id) => !writes.includes(id)),
          writes,
          routes: r.description.operations
            .filter((op) => service.only.includes(op.id))
            .map((op) => [op.id, ...routeOf(op, site)]),
        },
      };
    }
    const location = locate(service);
    const entry =
      location.kind === "error" ? null : await cached(cacheKeySource(location), { keep: false });
    const ids = await cachedIds(service);
    if (!service.proposed) {
      const since = entry ? await opsSinceApproved(service, entry.index) : null;
      if (ids && since && (since.added.length || since.gone.length)) {
        return { seen: service, ids, added: since.added, gone: since.gone };
      }
      return { error: `${name}: not proposed by an agent; there is nothing to confirm` };
    }
    const operations = entry ? operationsText(countsOf(entry.index, service, service.only)) : null;
    return { service, operations, ids };
  },

  /**
   * `y` on `:api confirm`'s question (behaviour 43): the `proposed` line removed from the file,
   * every other line as it is, only while the file reads as the service the question showed.
   * @param {ApiService} asked
   * @param {readonly string[] | null} [ids]  the operations in force when the question was asked
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async confirm(asked, ids = null) {
    const r = await editKept(asked, [{ key: "proposed", value: null }]);
    if ("error" in r) return { text: `${asked.name}: ${r.error}`, error: true };
    // Behaviour 56: the look at a proposed service approves the operations the question counted.
    if (ids) await recordSeen(asked, ids);
    return {
      text: `${asked.name}: confirmed; requests go to ${asked.base} (:api set ${asked.name} write on allows writes)`,
      error: false,
    };
  },

  /**
   * `:api confirm <name>` on a kept service without the proposed marker (behaviour 56): the
   * operations in force under its `only` when the command started recorded as seen, while the
   * service reads as the command found it. Nothing an agent can call changes, so nothing is asked.
   * @param {ApiService} asked @param {readonly string[]} ids  as confirmPlan read them
   * @param {{ added: readonly string[], gone: readonly string[] }} changes  what they approve
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async confirmSeen(asked, ids, changes) {
    if (!sameService(serviceNamed(asked.name), asked)) {
      return {
        text: `${asked.name}: its file changed meanwhile; nothing was confirmed`,
        error: true,
      };
    }
    await recordSeen(asked, ids);
    // A revalidation that brought one meanwhile: it stays counted, and the notice says so.
    const later = ((await cachedIds(asked)) ?? []).filter((id) => !ids.includes(id)).length;
    return {
      text: confirmSeenNotice(asked.name, { ...changes, inForce: ids.length, later }),
      error: false,
    };
  },

  /**
   * `:api set <name> write on|off` (behaviour 44, decision 38): the `write` line rewritten, or
   * added, and nothing else. `on` waits for `:api confirm` on a service an agent proposed, so that
   * a service whose origin an agent chose reads only until the user has looked at it; a try reads
   * only (behaviour 31).
   * @param {string} name @param {boolean} on
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setWrite(name, on) {
    const kept = keptToEdit(name, `then :api set ${name} write ${on ? "on" : "off"}`);
    if ("error" in kept) return { text: kept.error, error: true };
    const { service } = kept;
    if (on && service.proposed) {
      return {
        text: `${name} came from an agent's proposal: look at it with :api confirm ${name} before you turn writes on`,
        error: true,
      };
    }
    if (service.write === on)
      return { text: `${name}: write is ${on ? "on" : "off"} already`, error: false };
    const r = await editKept(service, [{ key: "write", value: on }]);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    // recorded-apis behaviour 26: a recorded service's notice says what `m` allows, as a keep's.
    const onText = isRecorded(service)
      ? recordedWriteOnNotice(name, service.writeAllowance)
      : `${name}: write on; each write still asks`;
    return { text: on ? onText : `${name}: write off; every write is refused`, error: false };
  },

  /**
   * The `shared_sign_in` line of a kept recorded service written (docs/specs/recorded-apis.md
   * behaviours 41 and 42, decision 25), and nothing else: by the user's `:api set <name>
   * shared_sign_in on|off`, or by the user's answer to the sign-in question, which passes the
   * revision the question was asked at (`rev`), so that an answer to a file that changed while
   * it waited writes nothing. Refused for a published service, which has no such key, and for a
   * try, which has no file to keep it in. The change of the file ends every allowance of the
   * service and denies every question of it that waits (agent-apis behaviour 18).
   * @param {string} name @param {boolean} on @param {{ rev?: number }} [options]
   * @returns {Promise<{ ok: true, site: string } | { error: string, changed?: true }>}
   */
  async setSharedSignIn(name, on, { rev } = {}) {
    const kept = keptToEdit(name, `then :api set ${name} shared_sign_in ${on ? "on" : "off"}`);
    if ("error" in kept) return { error: kept.error };
    const { service } = kept;
    if (!isRecorded(service) || !service.site) {
      return {
        error:
          `${name}: shared_sign_in is for a service recorded from a site's own requests; ` +
          `${name} is a published API`,
      };
    }
    // An answer writes only the line it was asked about: the file as it was, with no line.
    if (rev !== undefined && (ApiHost.revision(name) !== rev || service.sharedSignIn !== null)) {
      return { error: `${name} changed while the user was asked`, changed: true };
    }
    const r = await editKept(service, [{ key: "shared_sign_in", value: on }]);
    if ("error" in r) return { error: `${name}: ${r.error}` };
    return { ok: true, site: service.site };
  },

  /**
   * `:api set <name> write_allowance on|off` (behaviour 57 with Delivery 13): the
   * `write_allowance` line rewritten, or added, and nothing else; the notice says what `on` lets
   * an agent do. The file's change ends every allowance made for it (behaviour 41).
   * @param {string} name @param {boolean} on
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setWriteAllowance(name, on) {
    const kept = keptToEdit(name, `then :api set ${name} write_allowance ${on ? "on" : "off"}`);
    if ("error" in kept) return { text: kept.error, error: true };
    const { service } = kept;
    if (service.writeAllowance === on) {
      return { text: `${name}: write_allowance is ${on ? "on" : "off"} already`, error: false };
    }
    const r = await editKept(service, [{ key: "write_allowance", value: on }]);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    return {
      text: on
        ? `${name}: write_allowance on; under a grant, m on a write's question sends it and ` +
          `${isRecorded(service) ? RECORDED_ALLOWANCE_WRITES : ALLOWANCE_WRITES} more of its ` +
          `operation without asking${service.write ? "" : " (write is off)"}`
        : `${name}: write_allowance off; every write asks`,
      error: false,
    };
  },

  /**
   * `:api set <name> off|on` (behaviour 58, decision 51): `enabled = false` or `enabled = true`
   * written, and nothing else. The token, the cached index and the record of operations seen
   * stay; agents' allowances stay too, since a stop the user means to undo should not make every
   * agent ask again for what the user had allowed. A question that waits is denied as `changed`
   * when it is answered (ApiHost.call), since the service is then no longer in force for it.
   * @param {string} name @param {boolean} on
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setEnabled(name, on) {
    const kept = keptToEdit(name, `then :api set ${name} ${on ? "on" : "off"}`);
    if ("error" in kept) return { text: kept.error, error: true };
    const { service } = kept;
    if (service.enabled === on)
      return { text: `${name}: ${on ? "on" : "off"} already`, error: false };
    const r = await editKept(service, [{ key: "enabled", value: on }]);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    return {
      text: on
        ? `${name}: on; agents can find and call it`
        : `${name}: off; agents cannot find or call it (:api set ${name} on)`,
      error: false,
    };
  },

  /**
   * `:api set <name> purpose|sites|max_chars <value>` (behaviour 57, decision 50): one line
   * rewritten, added or, for `sites` without a host, removed, and a notice with the new value.
   * The value was held to the file's rules by parseApiCommand, and is again by editServiceFile.
   * @param {string} name
   * @param {{ key: "purpose", value: string } | { key: "sites", value: string[] }
   *   | { key: "max_chars", value: number }} set
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setValue(name, set) {
    const kept = keptToEdit(name, `then :api set ${name} ${set.key}`);
    if ("error" in kept) return { text: kept.error, error: true };
    /** @type {ServiceLineEdit} */
    let edit;
    let shown;
    if (set.key === "purpose") {
      edit = { key: "purpose", value: set.value };
      shown = `purpose ${shownName(JSON.stringify(set.value))}`;
    } else if (set.key === "sites") {
      edit = { key: "sites", value: set.value.length ? set.value : null };
      shown = set.value.length
        ? `sites ${set.value.join(", ")}`
        : "sites removed; no page names it";
    } else {
      edit = { key: "max_chars", value: BigInt(set.value) };
      shown = `max_chars ${set.value}`;
    }
    const r = await editKept(kept.service, [edit]);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    return { text: `${name}: ${shown}`, error: false };
  },

  /**
   * `:api set <name> only +<entry>` or `-<entry>` (behaviour 57): one entry of `only` added or
   * removed, and the operations in force before and after, counted from the cached index alone,
   * since a command that edits a line makes no request. The last entry is never removed
   * (onlyAfter).
   * @param {string} name @param {boolean} add @param {string} entry
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setOnly(name, add, entry) {
    const sign = add ? "+" : "-";
    const kept = keptToEdit(name, `then :api set ${name} only ${sign}<entry>`);
    if ("error" in kept) return { text: kept.error, error: true };
    const { service } = kept;
    const next = onlyAfter(service.only, add, entry, serviceFileName(name));
    if ("same" in next) return { text: `${name}: ${shownName(next.same)}`, error: false };
    if ("error" in next) return { text: `${name}: ${shownName(next.error)}`, error: true };
    const location = locate(service);
    const cachedEntry =
      location.kind === "error" ? null : await cached(cacheKeySource(location), { keep: false });
    const r = await editKept(service, [{ key: "only", value: next.only }]);
    if ("error" in r) return { text: `${name}: ${r.error}`, error: true };
    const count = (/** @type {string[]} */ only, /** @type {CacheEntry} */ e) =>
      countsOf(e.index, service, only).kept;
    return {
      text: onlyNotice(
        name,
        add,
        entry,
        cachedEntry
          ? { before: count(service.only, cachedEntry), after: count(next.only, cachedEntry) }
          : null,
      ),
      error: false,
    };
  },

  /**
   * What `:api set <name> base <address>` asks (behaviour 57, decision 50): the service as it is
   * read now, and whether the new address moves the origin, which leaves the stored token bound
   * to the old one (decision 6).
   * @param {string} name @param {string} base  as checkBase wrote it
   * @returns {{ service: ApiService, base: string, origin: string, newOrigin: boolean }
   *   | { error: string }}
   */
  basePlan(name, base) {
    const kept = keptToEdit(name, `then :api set ${name} base`);
    if ("error" in kept) return kept;
    const { service } = kept;
    if (service.base === base) return { error: `${name}: base is ${base} already` };
    const origin = new URL(base).origin;
    return { service, base, origin, newOrigin: origin !== service.origin };
  },

  /**
   * `y` on `:api set <name> base`'s question: the `base` line rewritten, only while the file
   * still reads as the service the question showed. The token is not moved: it stays bound to
   * the origin it was entered for, so a new origin gets nothing of the user's until a token is
   * entered for it (behaviour 6).
   * @param {ApiService} asked @param {string} base
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async setBase(asked, base) {
    const r = await editKept(asked, [{ key: "base", value: base }]);
    if ("error" in r) return { text: `${asked.name}: ${r.error}`, error: true };
    const token =
      signsIn(asked) && new URL(base).origin !== asked.origin
        ? `; run :api token ${asked.name}`
        : "";
    return { text: `${asked.name}: base ${base}${token}`, error: false };
  },

  /**
   * Stores the token the masked field took for `name` (behaviour 5), bound to the origin of the
   * service's `base` as it was when the field opened: a `base` that changed meanwhile stores
   * nothing. What it says never holds the token.
   * An expiry date typed after it (behaviour 76) is kept beside it, with the day it was entered;
   * when the date is seven days away or less, this notice says its stage, which is then not said
   * again.
   * With `setsAuth` (behaviour 45), a kept service's `auth = "none"` is rewritten to
   * `auth = "token"` first, and the token is stored only once that line is written.
   * @param {string} name @param {string} text  the field's value
   * @param {string} origin  the origin the field showed
   * @param {string | null} [expiresText]  the date line's value
   * @param {{ setsAuth?: ApiService, basic?: boolean }} [options]  `setsAuth`: the service as the
   *   field showed it, when storing sets its `auth`; `basic`: the field took a user name and
   *   password (behaviour 53), as the service signed in when it opened
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async storeToken(name, text, origin, expiresText = null, { setsAuth, basic } = {}) {
    // The field checked the value as the service signed in when it opened.
    /** @type {Pick<ApiService, "auth"> | null} */
    const opened =
      basic === undefined
        ? (setsAuth ?? ApiHost.service(name))
        : { auth: basic ? "basic" : "token" };
    const checked = checkFor(opened)(text);
    if ("error" in checked) return { text: `api ${name}: ${checked.error}`, error: true };
    const day = today();
    // The field checked the date against its own day: one that passed at midnight since is
    // still taken, so the token typed is not lost to the clock.
    let dated = checkExpiry(expiresText ?? "", day);
    if ("error" in dated) {
      const late = checkExpiry(expiresText ?? "", dayBefore(day));
      if (!("error" in late)) dated = late;
    }
    if ("error" in dated) return { text: `api ${name}: ${dated.error}`, error: true };
    const { expires } = dated;
    const stage = expires ? expiryStage(expires, day).stage : "none";
    let authSet = "";
    if (setsAuth && ApiHost.service(name)?.auth === "none") {
      if (setsAuth.origin !== origin) {
        return { text: `api ${name}: nothing was stored`, error: true };
      }
      const r = await editKept(setsAuth, [{ key: "auth", value: "token" }]);
      if ("error" in r)
        return { text: `api ${name}: ${r.error}; no token was stored`, error: true };
      authSet = `; auth = "token" is set in ${APIS_DIR}/${name}.toml`;
    }
    const target = ApiHost.tokenTarget(name);
    if ("error" in target) return { text: `api ${name}: ${target.error}`, error: true };
    if (!signsIn(target.service)) {
      return { text: `api ${name}: it has no auth = "token" now; nothing was stored`, error: true };
    }
    // A pair typed for basic authentication is no token, nor the other way round.
    if (opened && checkedAs(opened) !== checkedAs(target.service)) {
      return {
        text: `api ${name}: its auth changed in ${APIS_DIR}/${name}.toml while the field was open; nothing was stored`,
        error: true,
      };
    }
    if (target.service.origin !== origin) {
      return {
        text: `api ${name}: its base changed in ${APIS_DIR}/${name}.toml while the field was open; nothing was stored`,
        error: true,
      };
    }
    let dates;
    try {
      dates = await ApiKeys.set(
        name,
        checked.token,
        origin,
        { entered: day, expires, said: stage === "none" ? null : stage },
        checkedAs(target.service),
      );
    } catch (e) {
      // The error's text is not shown: it could carry what was typed.
      console.error("vimma: an API token could not be stored", /** @type {Thrown} */ (e)?.name);
      return { text: `api ${name}: the token could not be stored${authSet}`, error: true };
    }
    // Behaviour 63: a token entered again ends its refusal.
    tokenChanged(name);
    const stored = `api ${name}: token stored${authSet}; it is sent only to ${origin}`;
    if (!dates && expires) {
      return {
        text: `${stored}; its expiry date could not be saved in the profile and lasts until Vimma quits`,
        error: true,
      };
    }
    return { text: `${stored}${expiryStored(expires, day)}`, error: false };
  },

  /**
   * `:api token <name> --forget` (behaviour 5).
   * @param {string} name
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async forgetToken(name) {
    // A try's token in memory goes too (behaviour 45).
    const t = tries.get(name);
    const held = !!t?.token && !serviceNamed(name);
    if (t && held) {
      t.token = null;
      t.dates = null;
    }
    const had = (await ApiKeys.delete(name)) || held;
    tokenChanged(name);
    if (held) tokenChanged(tokenKey(name, true));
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

  /** The folder apis/'s path at the last read, "" before the first. */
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
   * A try's index is the one held in memory with it (behaviour 31), never fetched again.
   * @param {string} name
   * @param {{ force?: boolean, owner?: ConnId | null }} [options]  force: fetch again
   *   (`:api refresh`), with the ETag; owner: the connection asking, which sees its own tries
   * @returns {Promise<IndexResult>}
   */
  async index(name, { force = false, owner = null } = {}) {
    const service = serviceNamed(name);
    const t = service ? null : liveTry(name, owner);
    if (t) {
      const at = serviceIndex(t.entry.index, t.service);
      return {
        index: selectOperations(at, t.service.only),
        total: at.operations.length,
        outside: outsideWithin(t.entry.index, at, t.service.only),
      };
    }
    if (!service) return { error: noService(name) };
    // Behaviour 58: nothing is downloaded or revalidated for a service that is off.
    if (!service.enabled) return { error: offText(name) };
    const r = await keptIndex(service, force);
    if ("error" in r) return r;
    // A widening this connection tries applies its own `only` (behaviour 55).
    const only = (liveWidening(name, owner)?.service ?? service).only;
    return {
      index: selectOperations(r.index, only),
      total: r.total,
      outside: outsideWithin(r.whole, r.index, only),
      ...(r.failed !== undefined ? { failed: r.failed } : {}),
      ...(r.unseen ? { unseen: r.unseen } : {}),
    };
  },

  /**
   * An agent's proposal that names a service in force for it, before its question (behaviours
   * 37 and 55, decision 48): a kept service, or the agent's own try. Refused as taken with
   * another `spec` or `base`, or when it adds no operation; refused while another agent tries a
   * widening of the same file, since `:api keep` writes one; and held to 100 operations with its
   * new entries each keeping one (widening). The index is the service's own, never downloaded
   * from the proposal: its `spec` is the service's.
   * @param {Proposal} p  as checkProposal accepted it
   * @param {ConnId} owner  the proposing connection
   * @returns {Promise<PreparedWidening | { taken: string } | { error: string }>}
   */
  async prepareWidening(p, owner) {
    const revoked = revokes;
    const kept = serviceNamed(p.name);
    const t = kept ? null : liveTry(p.name, owner);
    // A try of `:api add` is every connection's, not this agent's to widen.
    const current = kept
      ? (liveWidening(p.name, owner)?.service ?? kept)
      : t?.owner === owner
        ? t?.service
        : null;
    if (!current) {
      return {
        taken: `Vimma already has a service named ${p.name}: propose another name, or use that one (vimma_api_find)`,
      };
    }
    const taken = takenAs(current, p);
    if (taken) return { taken };
    const indexed = kept
      ? await keptIndex(kept, false)
      : { index: t ? serviceIndex(t.entry.index, t.service) : undefined };
    if ("error" in indexed) return { error: `${indexed.error}; nothing was asked` };
    const widen = widening(/** @type {ApiIndex} */ (indexed.index), current, p);
    if ("taken" in widen || "error" in widen) return widen;
    const other = kept ? widenings.get(p.name) : undefined;
    if (kept && other && !other.ended && other.owner !== owner && sameService(kept, other.base)) {
      return {
        error: `another agent is trying a wider ${p.name} now; propose it again once that ends`,
      };
    }
    return {
      widen,
      base: kept ?? current,
      current,
      tried: t ?? null,
      access: accessText(current),
      revokes: revoked,
    };
  },

  /**
   * `t` on a widening's question (behaviour 55, decision 48): the widened service is in force for
   * `owner` alone, as a try is, until its connection ends, `:mcp revoke` or a restart, and
   * `:api keep` writes it. A kept file's widening holds the file's other values, its token and
   * writes included; an agent's own try is widened in place. Nothing is written. Refused when
   * the file or the try changed meanwhile, another agent widened it
   * meanwhile, or every try was ended since the question was asked.
   * @param {Proposal} p @param {PreparedWidening} prepared @param {ConnId} owner
   * @param {string} by  what `:api` calls that agent
   * @returns {{ operations: number } | { error: string }}
   */
  tryWidening(p, prepared, owner, by) {
    if (revokes !== prepared.revokes) {
      return { error: "the user ended every agent's grant and try meanwhile; nothing was tried" };
    }
    const changedNow = { error: `${p.name} changed while the user was asked; nothing was tried` };
    const operations = prepared.widen.scope.inForce + prepared.widen.scope.added;
    const values = {
      name: p.name,
      spec: prepared.base.spec,
      base: prepared.base.base,
      purpose: p.purpose,
      only: prepared.widen.only,
    };
    const t = prepared.tried;
    if (t) {
      if (tries.get(p.name) !== t || t.ended || t.owner !== owner || t.service !== prepared.current)
        return changedNow;
      const service = triedService(values, { proposed: t.proposed, signIn: signInAs(t.service) });
      if (!service) return { error: "the service would not read back widened; nothing was tried" };
      t.service = service;
      return { operations };
    }
    const kept = serviceNamed(p.name);
    if (!kept || !sameService(kept, prepared.base)) return changedNow;
    // Another widening of this agent's answered meanwhile: what this question counted is stale.
    if (!sameService(liveWidening(p.name, owner)?.service ?? kept, prepared.current)) {
      return changedNow;
    }
    const other = widenings.get(p.name);
    if (other && !other.ended && other.owner !== owner && sameService(kept, other.base)) {
      return { error: `another agent widened ${p.name} meanwhile; nothing was tried` };
    }
    widenings.set(p.name, {
      base: kept,
      service: { ...kept, only: [...prepared.widen.only], purpose: p.purpose },
      owner,
      by,
      ended: false,
    });
    return { operations };
  },

  /**
   * `:api refresh <name>` (behaviours 26 and 65, decision 56): the description fetched again, and
   * what it found among the operations in force: unchanged, new and gone, or why it failed, the
   * last good index then staying in force.
   * @param {string} name
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async refresh(name) {
    const service = serviceNamed(name);
    if (!service) return { text: noService(name), error: true };
    // recorded-apis gap G11: its description is a recording, which only a new one changes.
    if (isRecorded(service)) {
      return {
        text: `${name}: a recorded service is refreshed by recording ${service.site} again, with :api record ${name}`,
        error: true,
      };
    }
    if (ApiHost.isOff(name)) return { text: offText(name), error: true };
    const location = locate(service);
    const before =
      location.kind === "error" ? null : await cached(cacheKeySource(location), { keep: false });
    const r = await ApiHost.index(name, { force: true });
    if ("error" in r || r.failed !== undefined) {
      const reason = "error" in r ? r.error : /** @type {string} */ (r.failed);
      return { text: refreshNotice(name, { kind: "failed", reason }), error: true };
    }
    if (!before) {
      const operations = operationsText({
        kept: r.index.operations.length,
        total: r.total,
        truncated: r.index.truncated,
        outside: r.outside,
      });
      return {
        text: refreshNotice(name, { kind: "first", operations, unseen: r.unseen ?? 0 }),
        error: false,
      };
    }
    const { added, gone } = operationChanges(
      selectOperations(serviceIndex(before.index, service), service.only).operations,
      r.index.operations,
    );
    return {
      text: refreshNotice(name, {
        kind: "changes",
        added: added.length,
        gone: gone.length,
        unseen: r.unseen ?? 0,
      }),
      error: false,
    };
  },

  /**
   * `:api list` (behaviour 26, decision 60) and about:vimma: each service file of the folder, by
   * name, with its state, and for a file that reads its base, auth, token state, write and
   * operation count when its index is cached, never downloading one; a file with an error is
   * listed with its first error and line, so no file is missing from the list.
   * @returns {Promise<ApiListRow[]>}
   */
  async list() {
    // recorded-apis behaviour 29: the stale marks kept across restarts.
    await loadRecorded();
    /** @type {ApiListRow[]} behaviour 34: the tries, running or ended, after the files */
    const tried = [...tries].flatMap(([name, t]) =>
      serviceNamed(name)
        ? []
        : [
            {
              fileName: "",
              name,
              file: "",
              description: null,
              state: t.ended
                ? /** @type {const} */ ("tried, ended")
                : /** @type {const} */ ("tried"),
              // Who tried it comes from Vimma, not from the agent's self-reported name alone, so
              // an agent that calls itself ":api add" cannot pass for the user.
              by: t.owner === null ? "you (:api add)" : `agent ${t.by}`,
              error: null,
              base: t.service.base,
              purpose: t.service.purpose,
              auth: t.service.auth,
              token: !!t.token,
              refused: t.token ? refusedAt(tokenKey(name, true), t.service.origin) : null,
              write: false,
              operations: operationsText(countsOf(t.entry.index, t.service, t.service.only)),
              paused: rates.servicePause(t.service, Date.now()),
              ...(t.description ? { recorded: recordedRowOf(t.description, name) } : {}),
            },
          ],
    );
    // Read once, without decrypting (behaviour 76): the list never asks for a keyring.
    const records = services.some(signsIn) ? await ApiKeys.records() : new Map();
    const files = await Promise.all(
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
        const w = widenedFile(s.name);
        if (isRecorded(s)) {
          // recorded-apis behaviour 21: the description beside the file is the index.
          const r = await keptRecorded(s);
          const ok = !("error" in r);
          /** @param {readonly string[]} only */
          const count = (only) => (ok ? operationsText(countsOf(r.index, s, only)) : "");
          return {
            fileName: row.fileName,
            name: s.name,
            file: shown,
            description: shownPath(PathUtils.join(filePath, s.spec)),
            state: s.proposed ? /** @type {const} */ ("proposed") : /** @type {const} */ ("kept"),
            error: ok ? null : r.error,
            base: s.base,
            purpose: s.purpose,
            auth: s.auth,
            token: false,
            write: s.write,
            off: !s.enabled,
            operations: ok ? count(s.only) : null,
            paused: rates.servicePause(s, Date.now()),
            widened: w
              ? { by: `agent ${w.by}`, ended: w.ended, operations: count(w.service.only) }
              : null,
            recorded: ok ? recordedRowOf(r.description, s.name) : null,
          };
        }
        const location = locate(s);
        const p = problems.get(s.name);
        const problem = p?.spec === s.spec ? p : null;
        let operations = null;
        let wider = "";
        let unseen = 0;
        let confirmable = false;
        /** @type {string | null} */
        let error = null;
        /** @type {number | null} */
        let unreachable = null;
        if (location.kind === "error") error = location.message;
        else if (location.kind === "file" && problem) {
          // Decision 27: a description file that no longer converts leaves no index in force,
          // so neither its old count nor a last good index is claimed.
          error = problem.message;
        } else {
          const entry = await cached(cacheKeySource(location), { keep: false });
          if (entry) {
            /** @param {readonly string[]} only */
            const count = (only) => operationsText(countsOf(entry.index, s, only));
            operations = count(s.only);
            if (w) wider = count(w.service.only);
            const since = await opsSinceApproved(s, entry.index);
            unseen = since?.added.length ?? 0;
            // recorded-apis decision 71: `c` marks operations gone since too (confirmPlan).
            confirmable = !!since && (since.added.length > 0 || since.gone.length > 0);
          }
          // Behaviour 65: since when; why, too, when no index says what the service has.
          unreachable = problem?.since ?? null;
          if (problem && !entry) error = problem.message;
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
          purpose: s.purpose,
          auth: s.auth,
          token: signsIn(s) && (await ApiKeys.peek(s.name, s.origin)) !== false,
          expires: records.get(s.name)?.origin === s.origin ? records.get(s.name)?.expires : null,
          refused: signsIn(s) ? refusedAt(s.name, s.origin) : null,
          write: s.write,
          off: !s.enabled,
          operations,
          unseen,
          ...(confirmable ? { confirmable } : {}),
          unreachable,
          // Behaviours 48 and 66: a paused service, with the time it resumes.
          paused: rates.servicePause(s, Date.now()),
          // Behaviour 55: a widening an agent tries, or tried, until `:api keep` writes it.
          widened: w ? { by: `agent ${w.by}`, ended: w.ended, operations: wider } : null,
        };
      }),
    );
    // recorded-apis behaviour 14: a stopped recording's seen list, until it is kept, removed or
    // replaced, or Vimma quits.
    const seenRows = ApiRecorder.seenNames.flatMap((name) => {
      const seen = ApiRecorder.seen(name);
      if (!seen || rows.some((r) => r.fileName === serviceFileName(name))) return [];
      const d = seen.description;
      const n = d.operations.length;
      return [
        {
          fileName: "",
          name,
          file: "",
          description: null,
          state: /** @type {const} */ ("recorded, not kept"),
          error: null,
          base: `https://${d.site}`,
          auth: "none",
          token: false,
          write: false,
          operations: `${n} operation${n === 1 ? "" : "s"} seen`,
          recorded: recordedRowOf(d),
        },
      ];
    });
    return [...files, ...tried, ...seenRows];
  },

  /**
   * The stored tokens that no service uses (behaviour 64, decision 55), for the section after
   * `:api`'s services: read from the record beside each token and the logins' names, never
   * decrypting one, so that the list never asks for a keyring; while login storage is locked,
   * from the record alone. A record whose login is found gone is dropped.
   * @returns {Promise<(UnusedToken & { stamp: string | null })[]>}  `stamp`: its logins' stamp,
   *   which `d` checks again after the yes; null when login storage is locked
   */
  async unusedTokens() {
    const [records, logins] = await Promise.all([ApiKeys.records(), ApiKeys.names()]);
    const found = unusedTokens({
      records,
      logins,
      services: new Map(services.filter(signsIn).map((s) => [s.name, s.origin])),
      files: new Set(ApiHost.fileNames),
      tries: new Set(tries.keys()),
    });
    for (const name of found.gone) await ApiKeys.dropRecord(name, records.get(name));
    return found.unused.map((t) => ({ ...t, stamp: logins?.get(t.name) ?? null }));
  },

  /**
   * `y` on the question of `d` on a token without a service (behaviour 64): the token forgotten,
   * only while it is still unused and its record is the one the question showed, so that a token
   * entered meanwhile is never the one forgotten.
   * @param {UnusedToken & { stamp: string | null }} asked  as unusedTokens listed it
   * @returns {Promise<{ text: string, error: boolean }>}
   */
  async forgetUnused(asked) {
    const name = shownName(asked.name);
    const changed = {
      text: `api ${name}: the token changed after the question; nothing was forgotten`,
      error: true,
    };
    const now = (await ApiHost.unusedTokens()).find((t) => t.name === asked.name);
    if (
      !now ||
      now.origin !== asked.origin ||
      now.entered !== asked.entered ||
      now.now !== asked.now ||
      now.stamp !== asked.stamp
    ) {
      return changed;
    }
    // A record that says the token is bound elsewhere may be out of date (its write failed when
    // the token was entered again), and the token then works: checked after the yes, the one
    // step here that decrypts, before a working token is forgotten, and kept when it cannot be
    // read (review of behaviour 64).
    const base = asked.now;
    const bound = base === null ? false : await ApiKeys.boundTo(asked.name, base);
    if (bound === null) {
      return {
        text: `api ${name}: its token could not be read to check where it is bound; nothing was forgotten`,
        error: true,
      };
    }
    if (bound && base !== null) {
      const record = (await ApiKeys.records()).get(asked.name);
      if (record) await ApiKeys.dropRecord(asked.name, record);
      return {
        text: `api ${name}: its token is bound to ${shownName(base)}, the origin its base names; nothing was forgotten`,
        error: true,
      };
    }
    // No stamp: login storage was locked, and the record alone listed it.
    const forgotten =
      asked.stamp === null
        ? await ApiKeys.delete(asked.name)
        : await ApiKeys.deleteIf(asked.name, asked.stamp);
    if (!forgotten) return changed;
    tokenChanged(asked.name);
    return { text: `api ${name}: token forgotten`, error: false };
  },

  /**
   * What the view of the list's row `id` shows (behaviour 60, decision 53): a service file's, by
   * its file's name, or a try's, by `tried:<name>`; null when it is no longer there. Like the
   * list it never downloads a description and never decrypts a token, so that opening it never
   * makes a request or asks for the primary password or a keyring.
   * @param {string} id  the row's ApiItem.apiId
   * @returns {Promise<ApiViewData | null>}
   */
  async view(id) {
    const now = Date.now();
    /** @param {{ name: string, origin: string }} s */
    const activity = (s) => ({
      pause: rates.servicePause(s, now),
      loops: rates.connectionPauses(s, now),
      lastCall: rates.lastCall(s),
    });
    if (id.startsWith(SEEN_ID) && !id.endsWith(".toml")) {
      // recorded-apis behaviour 14: every seen operation of a stopped recording.
      const name = id.slice(SEEN_ID.length);
      const seen = ApiRecorder.seen(name);
      if (!seen || rows.some((r) => r.fileName === serviceFileName(name))) return null;
      return {
        name,
        state: "recorded, not kept",
        proposed: false,
        base: `https://${seen.site}`,
        spec: undefined,
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: undefined,
        only: undefined,
        operations: null,
        write: false,
        pause: null,
        loops: [],
        lastCall: null,
        file: "",
        description: null,
        error: null,
        recorded: recordedView(
          seen.description,
          seenIndex(seen.description),
          null,
          null,
          seen.constants,
        ),
      };
    }
    if (id.startsWith(TRIED_ID) && !id.endsWith(".toml")) {
      const name = id.slice(TRIED_ID.length);
      const t = tries.get(name);
      if (!t || serviceNamed(name)) return null;
      const s = t.service;
      return {
        ...(t.description
          ? {
              recorded: recordedView(t.description, t.entry.index, s.only, null, {
                headers: s.headers,
                defaults: s.defaults ?? [],
                more: 0,
              }),
            }
          : {}),
        name,
        state: t.ended ? "tried, ended" : "tried",
        proposed: t.proposed,
        by: t.owner === null ? "you (:api add)" : `agent ${t.by}`,
        base: s.base,
        spec: s.spec,
        auth: s.auth,
        tokenHeader: s.tokenHeader,
        tokenQuery: s.tokenQuery,
        token: signsIn(s) ? (t.token ? "held" : "missing") : "none",
        refused: t.token ? refusedAt(tokenKey(name, true), s.origin) : null,
        purpose: s.purpose,
        only: s.only,
        operations: countsOf(t.entry.index, s, s.only),
        write: false,
        ...activity(s),
        file: "",
        description: null,
        error: null,
      };
    }
    const row = rows.find((r) => r.fileName === id);
    if (!row) return null;
    const stem = serviceStem(row.fileName);
    const name = stem ?? (row.fileName || APIS_DIR);
    const s = row.service;
    /** @type {ServicePartial} */
    const p = s ?? row.partial ?? {};
    const origin = s?.origin ?? row.partial?.origin;
    /**
     * Read without decrypting (ApiKeys.peek and the readable records of behaviour 76).
     * @type {ViewToken}
     */
    let token = null;
    if (p.auth === "none") token = "none";
    else if (p.auth !== undefined && origin && stem && isServiceName(stem)) {
      if ((await ApiKeys.peek(stem, origin)) === false) token = "missing";
      else {
        const record = (await ApiKeys.records()).get(stem);
        token =
          record && record.origin === origin
            ? { entered: record.entered, expires: record.expires }
            : "unknown";
      }
    }
    /** @type {ApiViewData["operations"]} */
    let operations = null;
    let error = null;
    /** @type {ApiViewData["unreachable"]} */
    let unreachable = null;
    /** @type {ApiViewData["seen"]} */
    let seen = null;
    /** @type {RecordedView | undefined} */
    let recorded;
    if (!s) {
      error = formatConfigError(/** @type {ConfigError} */ (row.errors[0]), row.fileName);
    } else if (isRecorded(s)) {
      const r = await keptRecorded(s);
      if ("error" in r) error = r.error;
      else {
        operations = countsOf(r.index, s, s.only);
        await loadRecorded();
        recorded = {
          ...recordedView(r.description, r.index, s.only, s.sharedSignIn ?? null, {
            headers: s.headers,
            defaults: s.defaults ?? [],
            more: 0,
          }),
          // recorded-apis behaviours 29 and 31.
          stale: staleCount(s.name, r.description),
          age: ageWarning(s.name, r.description.recorded, today()),
        };
      }
    } else {
      const location = locate(s);
      const problem = problems.get(s.name);
      const failed = problem?.spec === s.spec ? problem : null;
      // Behaviour 65: since when, and why, after `spec`; a description file's error has no last
      // good index (decision 27), so it is the error, without a count.
      if (failed && location.kind === "url") {
        unreachable = { since: failed.since, reason: failed.message };
      }
      if (location.kind === "error") error = location.message;
      else if (location.kind === "file" && failed) error = failed.message;
      else {
        const entry = await cached(cacheKeySource(location), { keep: false });
        if (entry) {
          operations = countsOf(entry.index, s, s.only);
          seen = await opsSinceApproved(s, entry.index);
        }
      }
    }
    const json = s ? (isRecorded(s) ? s.spec : ownDescription(s)) : null;
    return {
      ...(recorded ? { recorded } : {}),
      name,
      state: s ? "kept" : "error",
      proposed: p.proposed ?? false,
      off: s ? !s.enabled : false,
      base: p.base,
      spec: p.spec,
      auth: p.auth,
      tokenHeader: p.tokenHeader,
      tokenQuery: p.tokenQuery,
      token,
      refused: s && token !== "missing" ? refusedAt(s.name, s.origin) : null,
      purpose: p.purpose,
      only: p.only,
      operations,
      write: p.write,
      writeAllowance: p.writeAllowance,
      ...(s && origin
        ? activity({ name: s.name, origin })
        : { pause: null, loops: [], lastCall: null }),
      file: shownPath(row.path),
      description: json ? shownPath(PathUtils.join(filePath, json)) : null,
      error,
      unreachable,
      seen,
    };
  },

  /**
   * A service's operation count after `only` when its index is cached, never downloading one:
   * `vimma_api_find`'s list (behaviour 9). Null when there is none yet.
   * A try's count is its index's in memory.
   * @param {string} name @param {ConnId | null} [owner]  the connection asking
   * @returns {Promise<number | null>}
   */
  async cachedCount(name, owner = null) {
    return (await ApiHost.cachedCounts(name, owner))?.kept ?? null;
  },

  /**
   * cachedCount's count with the operations left out for their servers (behaviour 54), which
   * `vimma_api_find`'s list says beside it; null when no index is cached yet.
   * @param {string} name @param {ConnId | null} [owner]  the connection asking
   * @returns {Promise<{ kept: number, outside: number } | null>}
   */
  async cachedCounts(name, owner = null) {
    const s = serviceNamed(name);
    const t = s ? null : liveTry(name, owner);
    if (t) return countsOf(t.entry.index, t.service, t.service.only);
    if (!s) return null;
    if (isRecorded(s)) {
      // A local file Vimma wrote, read without a request (recorded-apis behaviour 22).
      const r = await keptRecorded(s);
      return "error" in r
        ? null
        : countsOf(r.index, s, (liveWidening(name, owner)?.service ?? s).only);
    }
    const location = locate(s);
    if (location.kind === "error") return null;
    const entry = await cached(cacheKeySource(location), { keep: false });
    const only = (liveWidening(name, owner)?.service ?? s).only;
    return entry ? countsOf(entry.index, s, only) : null;
  },

  /** Tests: every try forgotten, as at a restart. */
  forgetTriesForTests() {
    tries.clear();
    widenings.clear();
  },

  /** The local date a token's expiry date is compared with (behaviour 76). */
  today() {
    return today();
  },

  /**
   * The notices of the tokens whose expiry date reached a stage not yet said (behaviour 76),
   * joined, or "": each stage once a token, also across a restart, and only the stage in force,
   * not one passed while Vimma did not look. Only a service in force with `auth = "token"` whose
   * token is bound to the origin of its `base` now; nothing is decrypted. Called on each read of
   * apis/, so a new local day is seen within one poll.
   */
  async takeExpiryNotices() {
    const named = services.filter(signsIn);
    if (!named.length) return "";
    const records = await ApiKeys.records();
    const day = today();
    const said = [];
    for (const s of named) {
      const r = records.get(s.name);
      if (!r?.expires || r.origin !== s.origin) continue;
      const { stage } = expiryStage(r.expires, day);
      if (stage === "none" || !laterStage(stage, r.said)) continue;
      // A record left behind by a login removed elsewhere names no token: it goes, so that it
      // is neither said nor looked up again.
      if ((await ApiKeys.exists(s.name)) === false) {
        await ApiKeys.dropRecord(s.name, r);
        continue;
      }
      // Marked only while the record is the one read: a token entered meanwhile has its own.
      if (await ApiKeys.markSaid(s.name, stage, r)) said.push(expiryNotice(s.name, r.expires, day));
    }
    return said.join(" · ");
  },

  /**
   * Tests: the local date as `YYYY-MM-DD` in place of the clock's, or null for the clock.
   * @param {string | null} day
   */
  setTodayForTests(day) {
    todayForTests = day;
  },

  /** Tests: forget the indexes in memory, as a new session starts without them. */
  forgetMemoryForTests() {
    memory.clear();
  },

  /** Tests: the cache, the memory, the failures and the rates and pauses emptied. */
  async clearCacheForTests() {
    memory.clear();
    problems.clear();
    failedAt.clear();
    // A pause or a loop record would otherwise carry from one test's service into the next's.
    rates.clear();
    refusals.clear();
    tokenGens.clear();
    refusalSaid.clear();
    await IOUtils.remove(cacheDir(), { recursive: true, ignoreAbsent: true });
    await opsSeenWrite;
    opsSeen = null;
    newOperations = [];
    await IOUtils.remove(opsSeenPath(), { ignoreAbsent: true });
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
