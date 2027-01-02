/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// For browser_vimma_mcp_ask_start.ts: a redirect to the untitled fixture on the test server's
// own address of numbers, one of the user's own hosts (docs/specs/agent-one-question.md
// behaviour 12).
/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const dir = request.path.replace(/[^/]*$/, "");
  response.setStatusLine(request.httpVersion, 302, "Found");
  response.setHeader(
    "Location",
    `http://127.0.0.1:8888${dir}file_vimma_agent_untitled.html`,
    false,
  );
}
