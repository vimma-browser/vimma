/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * A service's pages in one `save_as` file (docs/specs/agent-export.md, Delivery 4, behaviours 19
 * to 24, decision 18): which `Link: <…>; rel="next"` target (RFC 8288) is followed, the request
 * for it, and when following stops. The target is the service's, never the model's: it comes
 * from the reply's header, and is followed only to an https address under the service's `base`.
 *
 * The header is text from the network, so it is read by a small parser of its own, bounded in
 * length, rather than split on commas: a comma may sit inside a target or a quoted value, and a
 * quoted value may hold text that reads as another link.
 */

/** @import { ApiRequest } from "./api-request.mjs" */

/** The most pages one call saves, the first included (behaviour 21). */
export const MAX_PAGES = 20;
/** The most bytes the pages' replies may hold together (behaviour 21). */
export const MAX_PAGES_BYTES = 50 * 1024 * 1024;
/** How long following may run, from the first request (behaviour 21). */
export const MAX_FOLLOW_MS = 5 * 60_000;
/** The most of a Link header read, and the longest target followed. */
const MAX_LINK_CHARS = 16_384;
const MAX_TARGET_CHARS = 2048;

/**
 * Why following stopped before a page without a next target: `pages`, `bytes` and `time` for
 * the caps, `outside` for a target Vimma does not follow, `again` for a page already read.
 * @typedef {"pages" | "bytes" | "time" | "outside" | "again"} PageStop
 */

/**
 * The links of a Link header (RFC 8288 section 3): each target with its first `rel` in lower
 * case, and whether it names an `anchor`. A malformed link ends the reading there.
 * @param {string} header
 * @returns {{ target: string, rel: string, anchor: boolean }[]}
 */
function linksOf(header) {
  const s = header.slice(0, MAX_LINK_CHARS);
  /** @type {{ target: string, rel: string, anchor: boolean }[]} */
  const links = [];
  let i = 0;
  const space = () => {
    while (i < s.length && /[ \t]/.test(s[i] ?? "")) i++;
  };
  while (i < s.length) {
    while (i < s.length && /[ \t,]/.test(s[i] ?? "")) i++;
    if (i >= s.length) break;
    if (s[i] !== "<") return links;
    const end = s.indexOf(">", i + 1);
    if (end < 0) return links;
    const link = { target: s.slice(i + 1, end), rel: "", anchor: false };
    let relSeen = false;
    i = end + 1;
    for (;;) {
      space();
      if (s[i] !== ";") break;
      i++;
      space();
      const name = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/.exec(s.slice(i))?.[0] ?? "";
      if (!name) return links;
      i += name.length;
      space();
      let value = "";
      if (s[i] === "=") {
        i++;
        space();
        if (s[i] === '"') {
          i++;
          while (i < s.length && s[i] !== '"') {
            if (s[i] === "\\") i++;
            value += s[i] ?? "";
            i++;
          }
          if (i >= s.length) return links;
          i++;
        } else {
          const token = /^[^\s;,]*/.exec(s.slice(i))?.[0] ?? "";
          value = token;
          i += token.length;
        }
      }
      const key = name.toLowerCase();
      // RFC 8288 section 3.3: a `rel` after the first is ignored.
      if (key === "rel" && !relSeen) {
        relSeen = true;
        link.rel = value.toLowerCase();
      }
      if (key === "anchor") link.anchor = true;
    }
    space();
    if (i < s.length && s[i] !== ",") return [...links, link];
    links.push(link);
  }
  return links;
}

/**
 * The first `rel="next"` target of a Link header, as written, or "". A link with an `anchor`
 * is about another resource than the page, so it is not this page's next.
 * @param {string} header
 */
export function nextTarget(header) {
  const link = linksOf(header).find((l) => !l.anchor && l.rel.split(/[ \t]+/).includes("next"));
  return link?.target ?? "";
}

/**
 * `url` without its fragment and without the query parameter `tokenQuery` names, so that a
 * page's address compares to another's and a token the service put in a link is never sent on
 * by Vimma (the host puts the token's place back, pageRequest).
 * @param {URL} u @param {string | null} tokenQuery
 */
function bare(u, tokenQuery) {
  u.hash = "";
  if (tokenQuery !== null && u.search) {
    // Each other parameter is kept byte for byte: re-encoding it could change a cursor.
    const kept = u.search
      .slice(1)
      .split("&")
      .filter((p) => {
        const name = p.split("=", 1)[0] ?? "";
        let decoded = name;
        try {
          decoded = decodeURIComponent(name.replace(/\+/g, " "));
        } catch {
          // A malformed escape is kept as written.
        }
        return decoded.toLowerCase() !== tokenQuery.toLowerCase();
      });
    u.search = kept.length ? `?${kept.join("&")}` : "";
  }
  return u.href;
}

/**
 * Whether `u` is under `base` (agent-apis behaviour 4): https, its origin, and a path that is
 * `base`'s or starts with it and a `/`, without a user name or password.
 * @param {URL} u @param {string} base
 */
function underBase(u, base) {
  let b;
  try {
    b = new URL(base);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.origin !== b.origin || u.username || u.password) return false;
  const path = b.pathname.replace(/\/$/, "");
  return path === "" || u.pathname === path || u.pathname.startsWith(`${path}/`);
}

/**
 * Where following goes after a page (behaviour 19): the `rel="next"` target of its Link header,
 * resolved against the page's address, when it is https and under `base`; the end when the page
 * names none; a stop when it names one Vimma does not follow.
 * @param {string} link  the page's Link header, scrubbed of the token
 * @param {string} pageUrl  the address of the page that named it
 * @param {string} base  the service's
 * @param {string | null} tokenQuery  the query parameter the service's token goes in, if any
 * @returns {{ url: string } | { end: true } | { stop: "outside" }}
 */
export function nextPage(link, pageUrl, base, tokenQuery) {
  const target = nextTarget(link);
  if (!target) return { end: true };
  if (target.length > MAX_TARGET_CHARS) return { stop: "outside" };
  let u;
  try {
    u = new URL(target, pageUrl);
  } catch {
    return { stop: "outside" };
  }
  if (!underBase(u, base)) return { stop: "outside" };
  const url = bare(u, tokenQuery);
  if (url.length > MAX_TARGET_CHARS) return { stop: "outside" };
  return { url };
}

/**
 * The request for a next page (behaviour 20): the first one's, with the next address, so that
 * it carries the same headers and goes through the same checks; the host attaches the token. A
 * service whose token goes in the query gets its place back at the end, where the host fills it.
 * @param {Readonly<ApiRequest>} request  the first page's, as sent
 * @param {string} url  from nextPage
 * @param {string | null} tokenQuery  the query parameter the host puts the token in, if any
 * @returns {Readonly<ApiRequest>}
 */
export function pageRequest(request, url, tokenQuery) {
  const placed =
    tokenQuery === null ? url : `${url}${new URL(url).search ? "&" : "?"}${tokenQuery}=[token]`;
  return Object.freeze({ ...request, url: placed });
}

/**
 * What the result and the question add when following stopped before the last page
 * (behaviour 23).
 * @param {PageStop} stop
 */
export function remainText(stop) {
  switch (stop) {
    case "pages":
      return `more remain (${MAX_PAGES} pages)`;
    case "bytes":
      return `more remain (${MAX_PAGES_BYTES / 1024 / 1024} MiB)`;
    case "time":
      return `more remain (${MAX_FOLLOW_MS / 60_000} minutes)`;
    case "outside":
      return "more remain (the next page is outside the service's base)";
    case "again":
      return "more may remain (the next page is one already read)";
  }
}

/**
 * @template T
 * @typedef {{ page: T, bytes: number, link: string }} FetchedPage
 *   a page as read: what the save keeps of it, its reply's size, and its Link header
 */

/**
 * Follows a service's next pages from the first (behaviours 19 to 22). A page is requested only
 * while fewer than MAX_PAGES are kept and MAX_FOLLOW_MS has not passed since `startedAt`; one
 * that arrives after that time, or would take the pages past MAX_PAGES_BYTES, is not kept. A
 * page whose address was read already ends the following, so that a loop of links reads no
 * page twice. `fetch` throws for a page that fails, which rejects the whole: nothing is saved.
 * @template T
 * @param {FetchedPage<T> & { url: string }} first  the first page and the address it was read at
 * @param {{ base: string, tokenQuery: string | null, startedAt: number, now: () => number,
 *   fetch: (url: string, n: number) => Promise<FetchedPage<T>> }} how
 *   `fetch`: reads the `n`th page (2 and on) at `url`
 * @returns {Promise<{ pages: T[], stop: PageStop | null }>}
 */
export async function followPages(first, { base, tokenQuery, startedAt, now, fetch }) {
  /** @type {T[]} */
  const pages = [first.page];
  let bytes = first.bytes;
  const seen = new Set();
  try {
    seen.add(bare(new URL(first.url), tokenQuery));
  } catch {
    // The first address was checked by the request's builder; one URL cannot read is not seen.
  }
  let at = first.url;
  let link = first.link;
  for (;;) {
    const next = nextPage(link, at, base, tokenQuery);
    if ("end" in next) return { pages, stop: null };
    if ("stop" in next) return { pages, stop: next.stop };
    if (seen.has(next.url)) return { pages, stop: "again" };
    if (pages.length >= MAX_PAGES) return { pages, stop: "pages" };
    if (now() - startedAt >= MAX_FOLLOW_MS) return { pages, stop: "time" };
    const got = await fetch(next.url, pages.length + 1);
    if (now() - startedAt > MAX_FOLLOW_MS) return { pages, stop: "time" };
    if (bytes + got.bytes > MAX_PAGES_BYTES) return { pages, stop: "bytes" };
    pages.push(got.page);
    bytes += got.bytes;
    seen.add(next.url);
    at = next.url;
    link = got.link;
  }
}
