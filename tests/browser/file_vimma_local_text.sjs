/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Fixture for browser_vimma_local_text_files.ts: TOML text with no Content-Type, at an address
// that ends in .toml.
/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setStatusLine(request.httpVersion, 200, "OK");
  response.write("# vimma-local-text-sjs\nkey = 1\n");
}
