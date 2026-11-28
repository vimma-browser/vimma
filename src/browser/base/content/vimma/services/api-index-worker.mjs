/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A service's description, downloaded or read and converted off the main thread
// (docs/specs/agent-apis.md decision 9): parsing a 14 MB description would freeze every window.
// One job per worker; ApiHost.sys.mjs terminates it when the job's time runs out, which also
// cancels its download. Only the compiled index goes back, never the description.
//
// The download is the description's only request, and it is made without cookies or the HTTP
// cache, follows no redirect (a 3xx is an error, so a description can never be fetched from
// another origin than the one apis.toml names), and stops reading at the byte limit, counted on
// the decoded body. Firefox unpacks into fetch's unbounded pipe ahead of the reader
// (dom/fetch/FetchDriver.cpp, "infinite pipe"), so a compression bomb can be buffered past the
// limit before the cancel lands; Delivery 4 moves the download to a channel without content
// decoding (docs/security/09-privacy-defaults.md P10). The worker receives no token. Local addresses are refused by name and literal address before the job starts
// (api-services.mjs, specLocation); a public name that resolves to a local address is stopped
// only by the check at connect time, which comes with the agent tools (Delivery 4).

import { indexDescription } from "../core/openapi-index.mjs";

/**
 * The worker's global, a DedicatedWorkerGlobalScope (which the DOM library does not declare).
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null, postMessage(message: unknown): void }} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (globalThis);

/**
 * @typedef {{ url: string, etag: string | null, maxBytes: number }
 *   | { path: string, maxBytes: number }} Job
 * @typedef {{ index: import("../core/openapi-index.mjs").ApiIndex, etag: string | null }
 *   | { notModified: true } | { error: string }} JobResult
 */

/** @param {number} bytes */
const mib = (bytes) =>
  bytes >= 1024 * 1024
    ? `${Math.round(bytes / 1024 / 1024)} MiB`
    : `${Math.round(bytes / 1024)} KiB`;

/** @param {number} maxBytes */
const tooLarge = (maxBytes) => ({ error: `the description is larger than ${mib(maxBytes)}` });

/**
 * The body as text, read no further than `maxBytes`.
 * @param {Response} response @param {number} maxBytes
 * @returns {Promise<string | { error: string }>}
 */
async function readCapped(response, maxBytes) {
  const declared = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) return tooLarge(maxBytes);
  if (!response.body) return "";
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return tooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return { error: "the description is not UTF-8 text" };
  }
}

/**
 * @param {Extract<Job, { url: string }>} job
 * @returns {Promise<JobResult>}
 */
async function download(job) {
  /** @type {Record<string, string>} */
  const headers = { Accept: "application/json" };
  if (job.etag) headers["If-None-Match"] = job.etag;
  /** @type {Response} */
  let response;
  try {
    response = await fetch(job.url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      headers,
    });
  } catch {
    return { error: "the description could not be downloaded (network error)" };
  }
  if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
    if (response.status === 304 && job.etag) return { notModified: true };
    return {
      error: "the description's address answers with a redirect, which Vimma does not follow",
    };
  }
  if (response.status !== 200) {
    return { error: `the description's server answered ${response.status}` };
  }
  const text = await readCapped(response, job.maxBytes);
  if (typeof text !== "string") return text;
  return convert(text, response.headers.get("ETag"));
}

/**
 * @param {Extract<Job, { path: string }>} job
 * @returns {Promise<JobResult>}
 */
async function readFile(job) {
  /** @type {Uint8Array} */
  let bytes;
  try {
    const info = await IOUtils.stat(job.path);
    if (info.type !== "regular") return { error: "the description is not a regular file" };
    if ((info.size ?? 0) > job.maxBytes) return tooLarge(job.maxBytes);
    bytes = await IOUtils.read(job.path, { maxBytes: job.maxBytes + 1 });
  } catch (e) {
    const name = /** @type {{ name?: string }} */ (e)?.name;
    return {
      error:
        name === "NotFoundError"
          ? "the description file does not exist"
          : "the description file cannot be read",
    };
  }
  if (bytes.length > job.maxBytes) return tooLarge(job.maxBytes);
  try {
    return convert(new TextDecoder("utf-8", { fatal: true }).decode(bytes), null);
  } catch {
    return { error: "the description is not UTF-8 text" };
  }
}

/**
 * @param {string} text @param {string | null} etag
 * @returns {JobResult}
 */
function convert(text, etag) {
  try {
    return { index: indexDescription(text), etag };
  } catch (e) {
    const message = /** @type {{ name?: string, message?: string }} */ (e);
    if (message?.name === "OpenApiError" && message.message) return { error: message.message };
    return { error: "the description could not be converted" };
  }
}

/** @param {MessageEvent} event */
scope.onmessage = (event) => {
  /** @type {Job} */
  const job = event.data;
  const run = "url" in job ? download(job) : readFile(job);
  run.then(
    (r) => scope.postMessage(r),
    () => scope.postMessage({ error: "the description could not be converted" }),
  );
};
