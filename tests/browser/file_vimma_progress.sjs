/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A page with a Content-Length that sends its body in parts on request
// (browser_vimma_statusbar_progress.ts, docs/specs/statusbar-load-progress.md), so that the test
// decides when the load estimate moves and when the load ends:
//   ?id=X            the page: its head and the first 30% of the body, then waits
//   ?id=X&hold=1     the same page with nothing of its body sent until the first step
//   ?id=X&step=N     sends the page X's body up to N% (a later part)
//   ?id=X&finish=1   sends the rest and ends the page X
// A control request answers "ok", or "none" when the page X is not waiting.

const LENGTH = 20000;

/**
 * A waiting page, kept between requests with setObjectState, which takes an nsISupports: a JS
 * object that answers QueryInterface, unwrapped through wrappedJSObject (httpd.sys.mjs).
 * @typedef {{
 *   response: nsIHttpResponse,
 *   sent: number,
 *   done: boolean,
 *   QueryInterface: () => Page,
 *   wrappedJSObject?: Page,
 * }} Page
 */

/** @param {string} id */
function head(id) {
  return `<!doctype html><title>progress ${id}</title><p id="top">loading in parts</p><!--`;
}

/** @param {number} n */
function bytes(n) {
  return "x".repeat(n);
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const id = params.get("id") ?? "page";
  const key = `vimma-progress-${id}`;
  if (params.has("step") || params.has("finish")) {
    response.setHeader("Content-Type", "text/plain", false);
    response.setHeader("Cache-Control", "no-store", false);
    getObjectState(key, (state) => {
      const held = /** @type {{ wrappedJSObject?: Page } | null} */ (
        /** @type {unknown} */ (state)
      );
      const page = held?.wrappedJSObject;
      if (!page || page.done) {
        response.write("none");
        return;
      }
      const target = params.has("finish")
        ? LENGTH
        : Math.min(LENGTH, Math.floor((LENGTH * Number(params.get("step"))) / 100));
      if (target > page.sent) {
        // A held page sends its head with its first part.
        const start = page.sent === 0 ? head(id) : "";
        page.response.write(start + bytes(target - page.sent - start.length));
        page.sent = target;
      }
      if (page.sent >= LENGTH) {
        page.done = true;
        page.response.finish();
        setObjectState(key, null);
      }
      response.write("ok");
    });
    return;
  }
  response.processAsync();
  response.setHeader("Content-Type", "text/html; charset=utf-8", false);
  response.setHeader("Cache-Control", "no-store", false);
  response.setHeader("Content-Length", String(LENGTH), false);
  const top = head(id);
  const hold = params.has("hold");
  const first = hold ? 0 : Math.floor(LENGTH * 0.3);
  if (!hold) response.write(top + bytes(first - top.length));
  /** @type {Page} */
  const page = {
    response,
    sent: first,
    done: false,
    QueryInterface() {
      return this;
    },
  };
  page.wrappedJSObject = page;
  setObjectState(key, /** @type {nsISupports} */ (/** @type {unknown} */ (page)));
}
