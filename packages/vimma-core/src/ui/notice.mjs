/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * How long a notice stays, and the window's last notices that `:messages` lists
 * (docs/specs/m2-tab-keys.md, "Since changed"; issue #1686).
 */

/** `[ui] notice_ms`: the base time, in milliseconds, that every other time scales with. */
export const NOTICE_BASE_MS = Object.freeze({ min: 500, max: 6000, default: 1500 });
/** How many notices `:messages` keeps, as the window's last ones. */
export const NOTICE_HISTORY = 50;

/** Reading time a character, at the default base. */
const PER_CHAR_MS = 50;
/** The shortest and longest a notice stays, at the default base. */
const MIN_MS = 3000;
const MAX_MS = 10000;
/** The shortest an error stays, at the default base: it is the notice most worth reading. */
const ERROR_MIN_MS = 6000;

/**
 * How long `text` stays: the base plus 50 ms a character, at least 3 s and at most 10 s, an error
 * at least 6 s, all at the default base of 1.5 s. A different `[ui] notice_ms` scales every one of
 * these times alike, because a reader who needs more time for a short notice needs it for a long
 * one too. An explicit `ms` longer than that is kept (an update announcement's 6 s).
 * @param {string} text
 * @param {{ base?: number, error?: boolean, ms?: number }} [options]
 * @returns {number} milliseconds
 */
export function noticeDuration(text, { base = NOTICE_BASE_MS.default, error = false, ms } = {}) {
  // Characters, not UTF-16 units: an emoji is read as one.
  const chars = [...text].length;
  const read = Math.min(MAX_MS, Math.max(MIN_MS, NOTICE_BASE_MS.default + PER_CHAR_MS * chars));
  const scaled = Math.round(((error ? Math.max(read, ERROR_MIN_MS) : read) * base) / 1500);
  return ms === undefined ? scaled : Math.max(ms, scaled);
}

/**
 * @typedef {object} NoticeEntry  one notice as `:messages` lists it
 * @property {string} text
 * @property {boolean} error
 * @property {number} at  when it was shown, epoch milliseconds
 */

/**
 * The list with `entry` added, oldest first, the last NOTICE_HISTORY kept. The same notice as the
 * newest one only moves its time: a key held down that is refused each time would otherwise fill
 * the list with one line.
 * @param {readonly NoticeEntry[]} list
 * @param {NoticeEntry} entry
 * @returns {NoticeEntry[]}
 */
export function rememberNotice(list, entry) {
  const last = list.at(-1);
  const kept =
    last && last.text === entry.text && last.error === entry.error ? list.slice(0, -1) : list;
  return [...kept, entry].slice(-NOTICE_HISTORY);
}

/**
 * `:messages`' rows: newest first, each with its local time and `error` for an error.
 * @param {readonly NoticeEntry[]} list  oldest first, as rememberNotice keeps it
 * @returns {import("./picker.mjs").LogItem[]}
 */
export function messageItems(list) {
  return list
    .map((e, i) => {
      const d = new Date(e.at);
      const time = [d.getHours(), d.getMinutes(), d.getSeconds()]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
      return {
        kind: /** @type {const} */ ("log"),
        logId: String(i),
        display: e.text,
        time,
        outcome: e.error ? "error" : "",
        active: false,
      };
    })
    .reverse();
}
