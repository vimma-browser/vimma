/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A service's description, converted off the main thread (docs/specs/agent-apis.md decision 9):
// parsing a 14 MB description would freeze every window. ApiHost.sys.mjs downloads or reads the
// description and hands over its bytes; this worker only decodes, parses and converts them, and
// posts back the compiled index, never the description. It makes no request and reads no file,
// so whatever a message holds, the most it can cause is an index or an error. One job per
// worker; ApiHost terminates it when the job's time runs out.

import { indexDescription } from "../core/openapi-index.mjs";

/**
 * The worker's global, a DedicatedWorkerGlobalScope (which the DOM library does not declare).
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null, postMessage(message: unknown): void }} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (globalThis);

/**
 * @typedef {{ bytes: ArrayBuffer }} Job
 * @typedef {{ index: import("../core/openapi-index.mjs").ApiIndex } | { error: string }} JobResult
 */

const NOT_CONVERTED = { error: "the description could not be converted" };

/**
 * @param {ArrayBuffer} bytes
 * @returns {JobResult}
 */
function convert(bytes) {
  /** @type {string} */
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: "the description is not UTF-8 text" };
  }
  try {
    return { index: indexDescription(text) };
  } catch (e) {
    const message = /** @type {{ name?: string, message?: string }} */ (e);
    if (message?.name === "OpenApiError" && message.message) return { error: message.message };
    return NOT_CONVERTED;
  }
}

/** @param {MessageEvent} event */
scope.onmessage = (event) => {
  // A dedicated worker hears only the script that created it, and Firefox gives that message an
  // empty origin and no source (dom/workers/MessageEventRunnable.cpp, InitMessageEvent); a
  // message with either set did not come through that path and is refused.
  if (event.origin !== "" || event.source !== null) {
    scope.postMessage(NOT_CONVERTED);
    return;
  }
  const job = /** @type {Partial<Job> | null} */ (event.data);
  if (typeof job !== "object" || job === null || !(job.bytes instanceof ArrayBuffer)) {
    scope.postMessage(NOT_CONVERTED);
    return;
  }
  scope.postMessage(convert(job.bytes));
};
