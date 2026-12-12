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

import type { ApiIndex } from "../core/openapi-index.mjs";

/** The worker's global, a DedicatedWorkerGlobalScope (which the DOM library does not declare). */
export type WorkerScope = {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
};
const scope = globalThis as WorkerScope;

export type Job = { bytes: ArrayBuffer };
export type JobResult = { index: ApiIndex } | { error: string };

const NOT_CONVERTED = { error: "the description could not be converted" };

function convert(bytes: ArrayBuffer): JobResult {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: "the description is not UTF-8 text" };
  }
  try {
    return { index: indexDescription(text) };
  } catch (e) {
    const message = e as { name?: string; message?: string };
    if (message?.name === "OpenApiError" && message.message) return { error: message.message };
    return NOT_CONVERTED;
  }
}

scope.onmessage = (event: MessageEvent) => {
  // A dedicated worker hears only the script that created it, and Firefox gives that message an
  // empty origin and no source (dom/workers/MessageEventRunnable.cpp, InitMessageEvent); a
  // message with either set did not come through that path and is refused.
  if (event.origin !== "" || event.source !== null) {
    scope.postMessage(NOT_CONVERTED);
    return;
  }
  const job = event.data as Partial<Job> | null;
  if (typeof job !== "object" || job === null || !(job.bytes instanceof ArrayBuffer)) {
    scope.postMessage(NOT_CONVERTED);
    return;
  }
  scope.postMessage(convert(job.bytes));
};
