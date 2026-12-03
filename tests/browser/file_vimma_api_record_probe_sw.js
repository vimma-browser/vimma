/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_api_record_probe_capture.js: a service worker over the probe shop
// that answers `case=sw` itself and passes `sw=pass` on to the network with fetch, so the probe
// sees what a recorder observes of a reply a service worker made or handed on.

/** The worker's global: this file runs as a service worker. */
const worker = /** @type {typeof self & ServiceWorkerGlobalScope} */ (self);
worker.addEventListener("install", () => worker.skipWaiting());
worker.addEventListener("activate", (e) =>
  // An activate event is an ExtendableEvent.
  /** @type {ExtendableEvent} */ (e).waitUntil(worker.clients.claim()),
);
worker.addEventListener("fetch", (event) => {
  // A fetch event is a FetchEvent.
  const e = /** @type {FetchEvent} */ (event);
  const params = new URL(e.request.url).searchParams;
  if (params.get("case") === "sw") {
    e.respondWith(
      new Response('{"from":"worker","marker":"sw-5c1d"}', {
        headers: { "Content-Type": "application/json" },
      }),
    );
  } else if (params.get("sw") === "pass") {
    e.respondWith(fetch(e.request));
  }
});
