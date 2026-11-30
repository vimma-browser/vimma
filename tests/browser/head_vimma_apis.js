/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent APIs' service files for their mochitests (docs/specs/agent-apis.md behaviours 27 to
// 29, decision 27): each service is `apis/<name>.toml` beside config.toml. The tests write their
// services as `[api.<name>]` tables, the way they read best side by side, and these helpers write
// each table as its own file, its keys at the top level. Loaded with
// Services.scriptloader.loadSubScript into the test's scope.

"use strict";

/* exported apisFolder, apiFileTexts, writeApis */

/**
 * The folder of service files beside config.toml in `dir`.
 * @param {string} dir
 */
function apisFolder(dir) {
  return PathUtils.join(dir, "apis");
}

/**
 * `toml`'s `[api.<name>]` tables as the texts of their files, by file name: each table's lines,
 * up to the next table, without its header.
 * @param {string} toml
 * @returns {Record<string, string>}
 */
function apiFileTexts(toml) {
  /** @type {Record<string, string>} */
  const files = {};
  let current = null;
  for (const line of toml.split("\n")) {
    const m = /^\[api\.([^\]]+)\]\s*$/.exec(line);
    if (m) {
      current = `${m[1]}.toml`;
      files[current] = "";
      continue;
    }
    if (current !== null) files[current] += `${line}\n`;
  }
  return files;
}

/**
 * Writes `toml`'s tables as the service files of `dir`'s folder apis/, in place of the `.toml`
 * files there; returns the folder's path.
 * @param {string} dir  the folder that holds config.toml
 * @param {string} toml
 * @param {{ mode?: number }} [options]  each file's permissions
 */
async function writeApis(dir, toml, { mode } = {}) {
  const folder = apisFolder(dir);
  await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
  for (const path of await IOUtils.getChildren(folder)) {
    if (path.endsWith(".toml")) await IOUtils.remove(path);
  }
  for (const [name, text] of Object.entries(apiFileTexts(toml))) {
    const path = PathUtils.join(folder, name);
    await IOUtils.writeUTF8(path, text);
    if (mode !== undefined) await IOUtils.setPermissions(path, mode);
  }
  return folder;
}
