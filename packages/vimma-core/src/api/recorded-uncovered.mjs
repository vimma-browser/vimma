/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What a recording did not cover (docs/specs/recorded-apis.md behaviour 69, decision 47): the
// recorder (services/ApiRecorder.sys.mjs) counts two kinds of script request it does not record,
// those to the site's own hosts whose replies were pages (HTML or React Server Components) and
// those to another company's host with a JSON reply, by host. Counts and host names only: no
// header or body of such a request reaches this module, and its address only to be read as a
// search's or not (isSearchAddress), which decides which hosts are named. The line it makes is said at
// the stop, in `:api`'s view, at the head of an agent's find and in its stop's result, so that a
// recording that found little says why, and the agent uses the pages for that part.

import { wordsOf } from "./api-words.mjs";

/** The media types of page data (behaviour 69). */
const PAGE_DATA_TYPES = Object.freeze(["text/html", "text/x-component"]);
/** The hosts the line names: those a search went to, then those with the most requests. */
export const NAMED_HOSTS = 3;
/**
 * The most hosts counted by name in one recording; a request to a host past them is counted
 * without its name, so that a page cannot make the parent hold names without bound. A host past
 * the cap is then never named, even with more requests than one named: an accepted inexactness
 * for a page that requests from 64 other hosts.
 */
export const MAX_COUNTED_HOSTS = 64;
/** The columns a host's name takes in the line, cut in the middle past them (M90). */
export const HOST_COLUMNS = 60;

/** One label of a host name as Firefox's asciiHost gives it: lower case, digits and `-`. */
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_NAME = new RegExp(`^${LABEL}(?:\\.${LABEL})*$`);

/**
 * Behaviour 69: the words, whole, of a path segment or a query parameter's name that make a
 * request to another host a search's. Narrower than behaviour 57's names of a search's words:
 * `k` and `s` name a feature-flag service's key or a page number as often as a search.
 */
const SEARCH_ADDRESS_WORDS = Object.freeze([
  "search",
  "query",
  "queries",
  "suggest",
  "suggestions",
  "autocomplete",
]);

/** The path segments, and as many query names, that isSearchAddress reads at most. */
const MAX_ADDRESS_NAMES = 64;

/**
 * Whether a request to another company's host reads as a search by its address: a path segment
 * or a query parameter's name holds one of SEARCH_ADDRESS_WORDS whole, or a query parameter is
 * named `q` (Algolia's `/1/indexes/{index}/queries`, Klevu's `/cs/v2/search`, `?q=`). The recorder
 * passes only the answer here; no part of the address is held.
 * @param {string} url
 */
export function isSearchAddress(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  const names = u.pathname.split("/", MAX_ADDRESS_NAMES);
  for (const name of u.searchParams.keys()) {
    if (name === "q") return true;
    if (names.length >= 2 * MAX_ADDRESS_NAMES) break;
    names.push(name);
  }
  return names.some((name) =>
    wordsOf(name.slice(0, 256)).some((w) => SEARCH_ADDRESS_WORDS.includes(w)),
  );
}

/**
 * @typedef {object} NotCovered
 * @property {number} pageData  own-host script replies that were HTML or RSC
 * @property {Record<string, number>} hosts  at most NAMED_HOSTS other hosts and their requests
 *   with a JSON reply
 * @property {number} elsewhere  requests with a JSON reply to other hosts not named
 */

/**
 * Whether a reply's media type is page data: HTML or React Server Components, parameters and
 * case aside.
 * @param {string} contentType
 */
export function isPageData(contentType) {
  const type = String(contentType).split(";")[0]?.trim().toLowerCase() ?? "";
  return PAGE_DATA_TYPES.includes(type);
}

/**
 * Whether `host` is held to the characters of a host name (lower-case ASCII letters, digits, `-`
 * inside a label, `.` between labels, at most 253 characters), so that a name a page chose
 * cannot carry spaces, markup or invisible characters into the line.
 * @param {unknown} host
 */
export function isHostName(host) {
  return typeof host === "string" && host.length <= 253 && HOST_NAME.test(host);
}

/** The counts of one recording, kept beside its shapes until the stop. */
export class Uncovered {
  #pageData = 0;
  /** @type {Map<string, number>} */
  #hosts = new Map();
  #elsewhere = 0;
  /** The counted hosts that a search's request went to (isSearchAddress). @type {Set<string>} */
  #search = new Set();

  /**
   * Whether a request to `host` could still change the hosts named by being a search's: so that
   * the recorder reads an address only when its answer counts.
   * @param {string} host
   */
  wantsSearch(host) {
    if (this.#search.has(host)) return false;
    return this.#hosts.has(host) || (isHostName(host) && this.#hosts.size < MAX_COUNTED_HOSTS);
  }

  /** An own-host script reply that was page data. */
  pageData() {
    this.#pageData++;
  }

  /**
   * A script request to another company's host with a JSON reply. A name outside a host name's
   * characters, or past MAX_COUNTED_HOSTS, is counted without it. `search`: the request's
   * address read as a search's (isSearchAddress).
   * @param {string} host @param {boolean} [search]
   */
  otherHost(host, search = false) {
    const n = this.#hosts.get(host);
    if (n !== undefined) this.#hosts.set(host, n + 1);
    else if (isHostName(host) && this.#hosts.size < MAX_COUNTED_HOSTS) this.#hosts.set(host, 1);
    else {
      this.#elsewhere++;
      return;
    }
    if (search) this.#search.add(host);
  }

  /**
   * The counts as the description keeps them, NAMED_HOSTS hosts named and the rest summed, or
   * null when nothing was counted. The hosts a search went to are named first, because they are
   * the part of the site a recording misses that a task needs, where a chat, a video or a
   * feature-flag service may be busier; then those with the most requests, ties by name.
   * @returns {NotCovered | null}
   */
  summary() {
    const ranked = [...this.#hosts].sort(
      ([a, m], [b, n]) =>
        Number(this.#search.has(b)) - Number(this.#search.has(a)) || n - m || (a < b ? -1 : 1),
    );
    // Kept by their requests, so that the description's order does not tell which was a search.
    const named = ranked.slice(0, NAMED_HOSTS).sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1));
    const elsewhere =
      this.#elsewhere + ranked.slice(NAMED_HOSTS).reduce((sum, [, n]) => sum + n, 0);
    if (this.#pageData === 0 && named.length === 0 && elsewhere === 0) return null;
    return { pageData: this.#pageData, hosts: Object.fromEntries(named), elsewhere };
  }

  clear() {
    this.#pageData = 0;
    this.#hosts.clear();
    this.#elsewhere = 0;
    this.#search.clear();
  }
}

/** A host's name cut in the middle at HOST_COLUMNS; held to ASCII, so one column a character. */
const cut = (/** @type {string} */ host) =>
  host.length <= HOST_COLUMNS
    ? host
    : `${host.slice(0, Math.ceil((HOST_COLUMNS - 1) / 2))}…${host.slice(-Math.floor((HOST_COLUMNS - 1) / 2))}`;

/**
 * The line of behaviour 69, or "" when there is nothing to say: `7 replies were page data, not
 * JSON · 9 requests went to a81f-dsn.search.example, which a recording does not cover`. Hosts
 * with the most requests first. It names no purpose, because a page chooses its addresses
 * (decision 55).
 * @param {NotCovered | null | undefined} nc
 */
export function notCoveredText(nc) {
  if (!nc) return "";
  const parts = [];
  if (nc.pageData > 0) {
    parts.push(
      `${nc.pageData} ${nc.pageData === 1 ? "reply was" : "replies were"} page data, not JSON`,
    );
  }
  const hosts = Object.entries(nc.hosts).sort(([a, m], [b, n]) => n - m || (a < b ? -1 : 1));
  const went = (/** @type {number} */ n) => `${n} request${n === 1 ? "" : "s"} went to`;
  const items = hosts.map(([host, n], i) => `${i === 0 ? went(n) : `${n} to`} ${cut(host)}`);
  if (nc.elsewhere > 0) {
    items.push(items.length ? `${nc.elsewhere} elsewhere` : `${went(nc.elsewhere)} other hosts`);
  }
  if (items.length) {
    const last = /** @type {string} */ (items.pop());
    const listed = items.length ? `${items.join(", ")} and ${last}` : last;
    parts.push(`${listed}, which a recording does not cover`);
  }
  return parts.join(" · ");
}
