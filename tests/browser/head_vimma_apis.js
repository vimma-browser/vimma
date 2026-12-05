/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent APIs' service files for their mochitests (docs/specs/agent-apis.md behaviours 27 to
// 29, decision 27): each service is `apis/<name>.toml` beside config.toml. The tests write their
// services as `[api.<name>]` tables, the way they read best side by side, and these helpers write
// each table as its own file, its keys at the top level. Loaded with
// Services.scriptloader.loadSubScript into the test's scope.

"use strict";

/* exported apisFolder, apiFileTexts, proposalQuestion, readApisFolder, writeApis */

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

/**
 * The folder apis/ in `folder` as a poll of ConfigHost reads it now, to hand to
 * ApiHost.folderRead later: a poll whose read lands in the middle of one of Vimma's writes.
 * @param {string} folder
 * @returns {Promise<{ dir: string, names: string[], over: string[],
 *   files: { fileName: string, path: string, text: string }[] }>}
 */
async function readApisFolder(folder) {
  const names = (await IOUtils.getChildren(folder)).map((p) => PathUtils.filename(p)).sort();
  const files = [];
  for (const fileName of names.filter((n) => n.endsWith(".toml") && !n.startsWith("."))) {
    const path = PathUtils.join(folder, fileName);
    files.push({ fileName, path, text: await IOUtils.readUTF8(path) });
  }
  return { dir: folder, names, files, over: [] };
}

/**
 * The question of the proposal `client` sent as request `id`, or null when the proposal was
 * answered without one (docs/specs/agent-apis.md decision 31). Vimma reads the description before
 * a proposal's own question, and an agent without a grant is first asked as for any command; that
 * question is answered yes here.
 * @param {{ messages: { type?: unknown, id?: unknown }[] }} client  a head_vimma_control.js Client
 * @param {number} id
 * @param {readonly number[]} [besides]  the ids of other connections' questions that wait
 * @returns {Promise<AskedQuestion | null>}
 */
async function proposalQuestion(client, id, besides = []) {
  const { AgentGate } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  );
  const answered = () => client.messages.some((m) => m.type === "response" && m.id === id);
  /** @param {number} [not] */
  const asked = (not) =>
    AgentGate.waiting.find(
      (q) => q.tool === "vimma_api_propose" && q.id !== not && !besides.includes(q.id),
    );
  await TestUtils.waitForCondition(
    () => asked() || answered(),
    "the proposal is asked or answered",
    50,
    200,
  );
  const first = asked();
  if (!first || first.what?.proposal === true) return first ?? null;
  AgentGate.answer(first.id, { kind: "once" });
  await TestUtils.waitForCondition(
    () => asked(first.id) || answered(),
    "the proposal is asked or refused once its description is read",
    50,
    200,
  );
  return asked(first.id) ?? null;
}
