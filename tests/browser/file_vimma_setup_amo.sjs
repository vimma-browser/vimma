/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// AMO's search API for browser_vimma_setup.js: one curated entry, so the page offers a real
// install without reaching addons.mozilla.org. The password manager step's request, which names
// Bitwarden's GUID, gets Bitwarden; every other request gets uBlock Origin.

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  response.setHeader("Content-Type", "application/json", false);
  if (decodeURIComponent(request.queryString).includes("{446900e4-71c2-419f-a6a7-df9c091e268b}")) {
    response.write(
      JSON.stringify({
        results: [
          {
            type: "extension",
            guid: "{446900e4-71c2-419f-a6a7-df9c091e268b}",
            slug: "bitwarden-password-manager",
            name: { "en-US": "Bitwarden" },
            authors: [{ name: "Bitwarden Inc." }],
            summary: { "en-US": "A password manager." },
            average_daily_users: 1000,
            current_version: {
              file: { url: "https://addons.mozilla.org/f/bitwarden.xpi", hash: "sha256:00" },
            },
          },
        ],
      }),
    );
    return;
  }
  response.write(
    JSON.stringify({
      results: [
        {
          type: "extension",
          guid: "uBlock0@raymondhill.net",
          slug: "ublock-origin",
          name: { "en-US": "uBlock Origin" },
          authors: [{ name: "Raymond Hill" }],
          summary: { "en-US": "A content blocker." },
          average_daily_users: 1000,
          current_version: {
            file: { url: "https://addons.mozilla.org/f/ublock.xpi", hash: "sha256:00" },
          },
        },
      ],
    }),
  );
}
