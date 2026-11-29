/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `:api` and `:api list` (docs/specs/agent-apis.md behaviours 68 and 69, decision 60): the
 * service files of the folder `apis/` as picker rows, one line each, and the question `d` and
 * `:api remove` ask. Pure: services/ApiHost.sys.mjs reads the folder.
 */
import { isServiceName } from "../config/apis-file.mjs";

/**
 * One service file as ApiHost lists it.
 * @typedef {object} ApiListRow
 * @property {string} fileName
 * @property {string} name          the file's name without `.toml`
 * @property {string} file          its path, `~/…` under the home folder
 * @property {string | null} description  its own `<name>.json` beside it, when its spec names it
 * @property {"kept" | "proposed" | "error"} state
 * @property {string | null} error  a file's error with its line, or a download's failure
 * @property {string | null} base
 * @property {string | null} auth
 * @property {boolean} token        a token is stored for it
 * @property {boolean} write
 * @property {string | null} operations  the count when its index is cached
 */

/**
 * A row of the list.
 * @typedef {object} ApiItem
 * @property {"api"} kind
 * @property {string} apiId     the file's name: `d` acts on the file, so a file whose name is
 *   not a valid service name can still be removed
 * @property {string} display   the service's name
 * @property {"kept" | "proposed" | "error"} state
 * @property {string} detail
 * @property {boolean} active   never
 */

/** The list's keys on a row in browse mode; the others of decision 53 come later. */
export const API_LIST_KEYS = Object.freeze(["d"]);

/**
 * A file name from the folder as Vimma's interface shows it: controls, format and bidi characters
 * and line breaks escaped as `\uXXXX`, because a name a sync brought could otherwise reorder or
 * hide the words of the notice that warns about it.
 * @param {string} name
 */
export function shownName(name) {
  return name.replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** @param {string} path */
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The list's rows, sorted by name.
 * @param {readonly ApiListRow[]} rows
 * @returns {ApiItem[]}
 */
export function apiItems(rows) {
  return [...rows]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((r) => {
      const file = shownName(r.description ? `${r.file}, ${baseName(r.description)}` : r.file);
      /** @type {string[]} */
      let parts;
      if (r.state === "error") parts = [shownName(r.error ?? "error"), file];
      else {
        const token =
          r.auth === "token"
            ? r.token
              ? "token set"
              : `token not set (:api token ${r.name})`
            : "no token";
        parts = [
          r.base ?? "",
          token,
          r.write ? "write on" : "write off",
          r.operations ?? "not indexed yet",
          ...(r.error ? [r.error] : []),
          file,
        ];
      }
      return {
        kind: /** @type {const} */ ("api"),
        apiId: r.fileName,
        display: shownName(r.name),
        state: r.state,
        detail: parts.join(" · "),
        active: false,
      };
    });
}

/**
 * The y/N question of `:api remove` and of `d` (decision 59): the files moved aside, how to bring
 * them back, and, for a service with a stored token, that it is forgotten.
 * @param {string} name  the file's name without `.toml`
 * @param {readonly string[]} files  the file, then its own description when there is one
 * @param {boolean} token  a token is stored for it
 */
export function removeQuestion(name, files, token) {
  if (!isServiceName(name))
    return `remove apis/${shownName(files[0] ?? "")}? it is moved aside y/N`;
  const listed = files.map((f) => `apis/${f}`).join(" and ");
  const back =
    files.length > 1
      ? `are moved aside (:api restore ${name} brings them back)`
      : `is moved aside (:api restore ${name} brings it back)`;
  const forgotten = token
    ? "; its token is forgotten and must be entered again after a restore"
    : "";
  return `remove API ${name}? ${listed} ${back}${forgotten} y/N`;
}
