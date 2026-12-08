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

import type { ApiRequest } from "./api-request.mjs";

/** The most pages one call saves, the first included (behaviour 21). */
export const MAX_PAGES = 20;
/** The most bytes the pages' replies may hold together (behaviour 21). */
export const MAX_PAGES_BYTES = 50 * 1024 * 1024;
/** How long following may run, from the first request (behaviour 21). */
export const MAX_FOLLOW_MS = 5 * 60_000;
/**
 * The most values (every array, object and scalar) the pages hold together (decision 23): a
 * `.json` page has no cell count, and 50 MiB of `{}` would be millions of objects held at once.
 */
export const MAX_PAGES_VALUES = 10_000_000;
/** The most of a Link header read, and the longest target followed. */
const MAX_LINK_CHARS = 16_384;
const MAX_TARGET_CHARS = 2048;

/**
 * Why following stopped before a page without a next target: `pages`, `bytes`, `values` and
 * `time` for the caps, `outside` for a target Vimma does not follow, `again` for a page already
 * read, `unread` for a Link header that could not be read whole.
 */
export type PageStop = "pages" | "bytes" | "values" | "time" | "outside" | "again" | "unread";

type Link = { target: string; rel: string; anchor: boolean };

/**
 * The links of a Link header (RFC 8288 section 3): each target with its first `rel` in lower
 * case, and whether it names an `anchor`. A malformed link ends the reading there, and so does
 * the end of MAX_LINK_CHARS; `cut` says that either happened.
 */
function linksOf(header: string): { links: Link[]; cut: boolean } {
  const read = linksIn(header.slice(0, MAX_LINK_CHARS));
  return { links: read.links, cut: read.cut || header.length > MAX_LINK_CHARS };
}

function linksIn(s: string): { links: Link[]; cut: boolean } {
  // Stryker disable next-line ArrayDeclaration: find skips a string, whose anchor is a method
  const links: Link[] = [];
  const done = (cut = true) => ({ links, cut });
  let i = 0;
  const space = () => {
    // Stryker disable next-line StringLiteral: read only while i < s.length, so s[i] is a char
    while (i < s.length && /[ \t]/.test(s[i] ?? "")) i++;
  };
  while (i < s.length) {
    // Stryker disable next-line StringLiteral: read only while i < s.length, so s[i] is a char
    while (i < s.length && /[ \t,]/.test(s[i] ?? "")) i++;
    if (i >= s.length) break;
    if (s[i] !== "<") return done();
    // Stryker disable next-line ArithmeticOperator: s[i] is "<"; s[i - 1] a comma, space or none
    const end = s.indexOf(">", i + 1);
    if (end < 0) return done();
    // Stryker disable next-line StringLiteral: the mutant's rel holds no next either
    const link = { target: s.slice(i + 1, end), rel: "", anchor: false };
    let relSeen = false;
    i = end + 1;
    for (;;) {
      space();
      if (s[i] !== ";") break;
      i++;
      space();
      const name = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+/.exec(s.slice(i))?.[0] ?? "";
      if (!name) return done();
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
            // Stryker disable next-line StringLiteral: only past a final \, where done() drops it
            value += s[i] ?? "";
            i++;
          }
          if (i >= s.length) return done();
          i++;
        } else {
          // Stryker disable next-line OptionalChaining,StringLiteral: a * pattern always matches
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
    // Stryker disable next-line CallExpression: the loop's own space() skipped these already
    space();
    if (i < s.length && s[i] !== ",") {
      links.push(link);
      return done();
    }
    links.push(link);
  }
  return done(false);
}

/**
 * The first `rel="next"` target of a Link header, as written, or "". A link with an `anchor`
 * is about another resource than the page, so it is not this page's next.
 */
export function nextTarget(header: string) {
  return readNext(header).target;
}

/**
 * The first `rel="next"` target of a Link header, or "", and whether the header was read whole.
 */
function readNext(header: string) {
  const { links, cut } = linksOf(header);
  const link = links.find((l) => !l.anchor && l.rel.split(/[ \t]+/).includes("next"));
  return { target: link?.target ?? "", cut };
}

/**
 * `url` without its fragment and without the query parameter `tokenQuery` names, so that a
 * page's address compares to another's and a token the service put in a link is never sent on
 * by Vimma (the host puts the token's place back, pageRequest).
 */
function bare(u: URL, tokenQuery: string | null) {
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
  // `x?` has an empty search, but its href keeps the `?`, which a query token would follow.
  if (!u.search) u.search = "";
  return u.href;
}

/**
 * Whether `u` is under `base` (agent-apis behaviour 4): https, its origin, and a path that is
 * `base`'s or starts with it and a `/`, without a user name or password.
 */
function underBase(u: URL, base: string) {
  let b;
  try {
    b = new URL(base);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.origin !== b.origin || u.username || u.password) return false;
  const path = b.pathname.replace(/\/$/, "");
  if (stepsOut(u.pathname)) return false;
  return path === "" || u.pathname === path || u.pathname.startsWith(`${path}/`);
}

/**
 * Whether a path, as the URL parser left it, holds what a server could read as leaving its
 * folder after the parser's check: an encoded slash, backslash, dot or percent sign (servers
 * that decode `%2F` or decode twice), a backslash, or a dot segment cut by `;` (`..;`, which
 * Tomcat and Spring read as `..`). The request builder refuses the same in a path argument
 * (api-request.mjs), for the same reason (the review of Delivery 4).
 */
function stepsOut(path: string) {
  if (/%(?:2f|5c|2e|25)/i.test(path) || path.includes("\\")) return true;
  return path.split("/").some((piece) => /^\.[.\s]*$/.test(piece.split(";")[0] ?? ""));
}

/**
 * Where following goes after a page (behaviour 19): the `rel="next"` target of its Link header,
 * resolved against the page's address, when it is https and under `base`; the end when the page
 * names none; a stop when it names one Vimma does not follow.
 * @param link  the page's Link header, scrubbed of the token
 * @param pageUrl  the address of the page that named it
 * @param base  the service's
 * @param tokenQuery  the query parameter the service's token goes in, if any
 */
export function nextPage(
  link: string,
  pageUrl: string,
  base: string,
  tokenQuery: string | null,
): { url: string } | { end: true } | { stop: "outside" | "unread" } {
  const { target, cut } = readNext(link);
  if (!target) return cut ? { stop: "unread" } : { end: true };
  if (target.length > MAX_TARGET_CHARS) return { stop: "outside" };
  // As written too: the parser resolves `..` after a segment such as `..;x`, which a server that
  // reads `..;` as `..` would not have stayed under.
  if (stepsOut(target.split(/[?#]/, 1)[0] ?? "")) return { stop: "outside" };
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
 * @param request  the first page's, as sent
 * @param url  from nextPage
 * @param tokenQuery  the query parameter the host puts the token in, if any
 */
export function pageRequest(
  request: Readonly<ApiRequest>,
  url: string,
  tokenQuery: string | null,
): Readonly<ApiRequest> {
  const placed =
    tokenQuery === null ? url : `${url}${new URL(url).search ? "&" : "?"}${tokenQuery}=[token]`;
  return Object.freeze({ ...request, url: placed });
}

/**
 * What the result and the question add when following stopped before the last page
 * (behaviour 23).
 */
export function remainText(stop: PageStop) {
  switch (stop) {
    case "pages":
      return `more remain (${MAX_PAGES} pages)`;
    case "bytes":
      return `more remain (${MAX_PAGES_BYTES / 1024 / 1024} MiB)`;
    case "values":
      return "more remain (10,000,000 values)";
    case "time":
      return `more remain (${MAX_FOLLOW_MS / 60_000} minutes)`;
    case "outside":
      return "more remain (the next page is outside the service's base)";
    case "again":
      return "more may remain (the next page is one already read)";
    case "unread":
      return "more may remain (the Link header could not be read whole)";
  }
}

/**
 * Why a page after the first failed, in Vimma's words (behaviour 22, decision 23): agent-apis
 * behaviour 14's advice where it holds without the reply, which the agent does not get for a
 * page; a redirect and a refusal of the arguments are said plainly, since their advice points
 * at a body.
 * @param problem  callResult's `problem`, or ""
 */
export function pageFailure(status: number, problem: string) {
  if (status >= 300 && status < 400) {
    return `it answered a redirect (${status}), which Vimma does not follow`;
  }
  if (status === 401 || status === 429 || status >= 500) {
    return problem || `the service replied ${status}`;
  }
  if (status >= 400) return `the service refused it (${status})`;
  return `the service replied ${status}`;
}

/**
 * A page as read: what the save keeps of it, its reply's size, its Link header, and the values
 * it holds.
 */
export type FetchedPage<T> = { page: T; bytes: number; link: string; values?: number };

type FollowHow<T> = {
  base: string;
  tokenQuery: string | null;
  startedAt: number;
  now: () => number;
  /** reads the `n`th page (2 and on) at `url` */
  fetch: (url: string, n: number) => Promise<FetchedPage<T>>;
};

/**
 * Follows a service's next pages from the first (behaviours 19 to 22). A page is requested only
 * while fewer than MAX_PAGES are kept and MAX_FOLLOW_MS has not passed since `startedAt`; one
 * that arrives after that time, or would take the pages past MAX_PAGES_BYTES or MAX_PAGES_VALUES, is not kept. A
 * page whose address was read already ends the following, so that a loop of links reads no
 * page twice. `fetch` throws for a page that fails, which rejects the whole: nothing is saved.
 * @param first  the first page and the address it was read at
 */
export async function followPages<T>(
  first: FetchedPage<T> & { url: string },
  { base, tokenQuery, startedAt, now, fetch }: FollowHow<T>,
): Promise<{ pages: T[]; stop: PageStop | null }> {
  const pages: T[] = [first.page];
  let bytes = first.bytes;
  let values = first.values ?? 0;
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
    if (values + (got.values ?? 0) > MAX_PAGES_VALUES) return { pages, stop: "values" };
    pages.push(got.page);
    bytes += got.bytes;
    values += got.values ?? 0;
    seen.add(next.url);
    at = next.url;
    link = got.link;
  }
}
