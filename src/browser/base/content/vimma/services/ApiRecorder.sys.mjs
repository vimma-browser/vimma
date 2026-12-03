/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The recorder of recorded site APIs (docs/specs/recorded-apis.md), behind
// vimma.feature.api_record. This is its seen-list half: a stopped recording's shapes, kept in
// the parent process's memory until Vimma quits, `:api remove <name>` or a new recording of the
// name (behaviour 14), and never written anywhere (behaviour 13). Recording itself, the observer
// and the status bar's mark come later; until then `running` and `status()` answer null and
// `check` and `start` refuse.
//
// Whether MCP is on is the host's to say (host/mcp-ops.mjs, a higher layer): vimma.js hands
// McpHost to `init` (ADR-026, decision 4).

import { readDescription } from "../core/recorded-description.mjs";
import { isServiceName } from "../core/apis-file.mjs";

/** @import { RecordedDescription } from "../core/recorded-description.mjs" */

/** Off until the feature is finished (CONTRIBUTING.md, "Unfinished features"). */
export const API_RECORD_PREF = "vimma.feature.api_record";

/**
 * Why a recording stopped (behaviour 4).
 * @typedef {"command" | "tab-closed" | "workspace-closed" | "quit" | "mcp-off" | "feature-off"
 *   | "time" | "requests"} StopReason
 */
/**
 * A stopped recording's seen list (behaviour 14): shapes only, frozen.
 * @typedef {{ name: string, site: string, description: RecordedDescription, stoppedAt: number,
 *   reason: StopReason }} SeenRecording
 */
/** What the recorder needs of higher folders, handed to `init` by vimma.js. */
/** @typedef {{ mcp: { state: { enabled: boolean } } }} RecorderDeps */

const NOT_BUILT = Object.freeze({ error: "not built yet" });

/** @type {RecorderDeps | null} */
let deps = null;
/** @type {Map<string, SeenRecording>} by name */
const seenLists = new Map();
/** @type {Set<(name: string) => void>} */
const listeners = new Set();

const featureOn = () => Services.prefs.getBoolPref(API_RECORD_PREF, false);

/** @param {string} name */
function changed(name) {
  for (const listener of listeners) {
    try {
      listener(name);
    } catch (e) {
      console.error("vimma: recorder listener", e);
    }
  }
}

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

export const ApiRecorder = {
  /**
   * Once per process (vimma.js); later calls change nothing.
   * @param {RecorderDeps} d
   */
  init(d) {
    deps ??= d;
  },

  /** The feature's pref is on and MCP is on: only then may a recording start. */
  get enabled() {
    return featureOn() && deps?.mcp.state.enabled === true;
  },

  /**
   * Behaviour 1's refusals, before the notice of behaviour 2.
   * @type {(win: BrowserWindow, name: string) => { site: string } | { error: string }}
   */
  check: () => NOT_BUILT,

  /**
   * After the user's `y`: starts observing.
   * @type {(win: BrowserWindow, name: string) => { ok: true, site: string } | { error: string }}
   */
  start: () => NOT_BUILT,

  /**
   * Stops the recording and keeps its shapes as a seen list; idempotent. Any reason but
   * "command" shows a notice that names it.
   * @type {(reason?: StopReason) => void}
   */
  stop: () => {},

  /**
   * The recording that runs, or null.
   * @returns {{ name: string, site: string, operations: number, excluded: number,
   *   startedAt: number, endsAt: number } | null}
   */
  get running() {
    return null;
  },

  /**
   * The status bar's mark, `● rec shop 9`, or null.
   * @returns {{ name: string, count: number } | null}
   */
  status() {
    return null;
  },

  /**
   * A stopped recording's seen list, or null; none while the feature is off. MCP off leaves
   * it in view, since turning MCP off is one of the stops that keep one (behaviour 4).
   * @param {string} name
   * @returns {SeenRecording | null}
   */
  seen(name) {
    return (featureOn() && seenLists.get(name)) || null;
  },

  /** The names of the seen lists, sorted; none while the feature is off. */
  get seenNames() {
    return featureOn() ? [...seenLists.keys()].sort() : [];
  },

  /**
   * Drops the seen list `name` (`:api remove`); whether there was one.
   * @param {string} name
   */
  forget(name) {
    if (!seenLists.delete(name)) return false;
    changed(name);
    return true;
  },

  /**
   * Told of a start, a stop, a new seen operation and a forget, with the recording's name.
   * @param {(name: string) => void} listener
   * @returns {() => void} removes the listener
   */
  onChanged(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },

  /**
   * Automation only: seeds the seen list `name` as a recording's stop by the command leaves
   * it, so that tests of the proposal need no recording. The description must pass
   * readDescription, as a written one must.
   * @param {string} name @param {RecordedDescription} description
   */
  setSeenForTests(name, description) {
    if (!Cu.isInAutomation) throw new Error("setSeenForTests runs only in automation");
    if (!isServiceName(name)) throw new Error(`a service cannot have the name ${name}`);
    const read = readDescription(JSON.stringify(description));
    if ("error" in read) throw new Error(read.error);
    seenLists.set(
      name,
      deepFreeze({
        name,
        site: read.description.site,
        description: read.description,
        stoppedAt: Date.now(),
        reason: /** @type {StopReason} */ ("command"),
      }),
    );
    changed(name);
  },
};
