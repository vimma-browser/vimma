/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Workspace routing rules (spec: docs/specs/workspace-routing.md, docs/specs/app-routes.md):
 * `[[routes]]` tables in config.toml say which workspace a URL opens in, by domain, URL prefix
 * or the programs that opened the link. Rules without `app` win in file order; the rules with
 * `app` above the first of them that matches compete by the nearest program named. Pure: the
 * host passes URLs as strings and the program names as parseAppList returns them.
 */
import { closest } from "../keys/actions.ts";
import { tomlTypeName } from "./toml.ts";

export type RouteDomain = {
  /** ASCII (punycode), lower case, no trailing dot; IPv6 without brackets */
  host: string;
  /** `*.host`: subdomains only */
  sub: boolean;
  /** an IP literal: matches only itself */
  ip: boolean;
};

export type Route = {
  /** 1-based place in the file */
  index: number;
  workspace: string;
  domain?: RouteDomain;
  /** a prefix of `URL.href` */
  url?: string;
  /** the application token */
  app?: string;
};

export type RouteProblem = { path: (string | number)[]; message: string; suggestion?: string };

/** A `[[routes]]` rule's keys. */
export const ROUTE_KEYS = Object.freeze(["domain", "url", "app", "workspace"]);
const LABEL = "[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?";
const DOMAIN = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})*$`);
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;
// 64, so that macOS bundle identifiers fit (app-routes, decision 2).
const APP = /^[a-z0-9][a-z0-9._+-]{0,63}$/;
/** At most this many names per link (app-routes, decision 2). */
export const MAX_APPS = 8;
const MAX_NAME = 32;
/** What a `domain` that is not a hostname is told; `[[tab_rules]]` shares it (tab-rules.ts). */
export const BAD_DOMAIN =
  'must be a hostname like "github.com" or "*.corp.example", without scheme, port or path';
/** What a `url` that is not a URL is told; `[[tab_rules]]` shares it (tab-rules.ts). */
export const BAD_URL_PREFIX = 'must be a URL like "file:///home/me/work/" or "about:preferences"';

/**
 * Whether `s` may be an application name: a lower-case token, never a path or anything a shell
 * would read. Both the launcher and the host check it.
 */
export function isAppToken(s: unknown) {
  return typeof s === "string" && APP.test(s);
}

/**
 * The program names a link carries (`-vimma-from`, `VIMMA_FROM`: comma-separated, nearest
 * first), as matching uses them: lower-cased tokens only, consecutive duplicates collapsed, at
 * most MAX_APPS. The value is an untrusted hint, so whatever is not a token is dropped.
 */
export function parseAppList(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  const names: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.toLowerCase();
    if (!isAppToken(name) || names[names.length - 1] === name) continue;
    names.push(name);
    if (names.length === MAX_APPS) break;
  }
  return names;
}

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

const hasControl = (s: string) => [...s].some((ch) => ch.codePointAt(0)! < 0x20 || ch === "\x7f");

/**
 * The URL parser's ASCII hostname for `host`, or null.
 */
function asciiHost(host: string) {
  try {
    return new URL(`http://${host}/`).hostname;
  } /* Stryker disable next-line BlockStatement: callers read undefined as null */ catch {
    return null;
  }
}

/**
 * A `domain` value as matching compares it, or null when it is not one.
 */
export function parseDomain(text: string): RouteDomain | null {
  let s = text.trim().toLowerCase().replace(/\.$/, "");
  const sub = s.startsWith("*.");
  if (sub) s = s.slice(2);
  if (!s || /[/?#@*\s\\%]/.test(s)) return null;
  if (IPV4.test(s)) return sub || asciiHost(s) !== s ? null : { host: s, sub: false, ip: true };
  const v6 = s.replace(/^\[(.*)\]$/, "$1");
  if (v6.includes(":")) {
    if (sub) return null;
    const h = asciiHost(`[${v6}]`);
    return h ? { host: h.slice(1, -1), sub: false, ip: true } : null;
  }
  const ascii = asciiHost(s);
  // The parser reads some names as IPv4 (`0x7f.1`); a domain rule must stay a name.
  if (!ascii || IPV4.test(ascii) || !DOMAIN.test(ascii)) return null;
  return { host: ascii, sub, ip: false };
}

/**
 * What the user probably meant by a `domain` that is not a hostname.
 */
export function domainSuggestion(text: string) {
  const rest = text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  // The first "/", "?" or "#" by its index: /[/?#].*$/ would retry from each of them, which
  // is quadratic in a value of many "#" (CodeQL js/polynomial-redos). Like that pattern, only a
  // mark after the last line break counts ("." stops at a break), so a value with a break keeps
  // it and gets no suggestion that would hide it.
  const lastLine =
    Math.max(...["\n", "\r", "\u2028", "\u2029"].map((b) => rest.lastIndexOf(b))) + 1;
  const mark = rest.slice(lastLine).search(/[/?#]/);
  const host = (mark < 0 ? rest : rest.slice(0, lastLine + mark)).replace(/:\d*$/, "");
  // Stryker disable next-line ConditionalExpression: validateRoutes asks only for a text parseDomain refused, so an unchanged host fails parseDomain too
  return host !== text && parseDomain(host) ? host : undefined;
}

/**
 * A `url` value as matching compares it (`URL.href`), or null.
 */
export function parseUrlPrefix(text: string) {
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text.trim())) return null;
  try {
    const href = new URL(text.trim()).href;
    return /^javascript:/i.test(href) ? null : href;
  } /* Stryker disable next-line BlockStatement: callers read undefined as null */ catch {
    return null;
  }
}

/**
 * Every problem of a `routes` value (the parsed `[[routes]]` array), paths relative to it.
 */
export function validateRoutes(value: unknown): RouteProblem[] {
  const problems: RouteProblem[] = [];
  if (!Array.isArray(value)) {
    return [{ path: [], message: `expected [[routes]] tables, got ${tomlTypeName(value)}` }];
  }
  value.forEach((rule, i) => {
    if (!isTable(rule)) {
      problems.push({ path: [i], message: `expected a table, got ${tomlTypeName(rule)}` });
      return;
    }
    const before = problems.length;
    for (const [key, v] of Object.entries(rule)) {
      const path = [i, key];
      if (!ROUTE_KEYS.includes(key)) {
        const suggestion = closest(key, ROUTE_KEYS);
        problems.push({
          path,
          message: `unknown key "${key}"`,
          ...(suggestion ? { suggestion } : {}),
        });
      } else if (typeof v !== "string") {
        problems.push({ path, message: `expected a string, got ${tomlTypeName(v)}` });
      } else if (key === "domain" && !parseDomain(v)) {
        const suggestion = domainSuggestion(v);
        problems.push({ path, message: BAD_DOMAIN, ...(suggestion ? { suggestion } : {}) });
      } else if (key === "url" && !parseUrlPrefix(v)) {
        problems.push({ path, message: BAD_URL_PREFIX });
      } else if (key === "app" && !isAppToken(v.toLowerCase())) {
        problems.push({
          path,
          message:
            "must be an application name: letters, digits and . _ + - (as `vimma-open` reports it)",
        });
      } else if (key === "workspace") {
        const length = [...v].length;
        if (length < 1 || length > MAX_NAME) {
          problems.push({ path, message: `workspace name must be 1 to ${MAX_NAME} characters` });
        } else if (hasControl(v)) {
          problems.push({ path, message: "workspace name must not contain control characters" });
        }
      }
    }
    if (problems.length > before) return;
    if (!("domain" in rule || "url" in rule || "app" in rule)) {
      problems.push({ path: [i], message: 'a rule needs domain, url or app (and "workspace")' });
    } else if ("domain" in rule && "url" in rule) {
      problems.push({ path: [i, "url"], message: "use domain or url, not both" });
    } else if (!("workspace" in rule)) {
      problems.push({ path: [i], message: 'missing "workspace"' });
    }
  });
  return problems;
}

/**
 * Every problem of a `[routing]` table, paths relative to it, as config.toml's are checked
 * (config.ts `validate`), for routes.toml (docs/specs/routes-file.md decision 4).
 */
export function validateRouting(value: unknown): RouteProblem[] {
  if (!isTable(value))
    return [{ path: [], message: `expected a table, got ${tomlTypeName(value)}` }];
  const problems: RouteProblem[] = [];
  for (const [key, v] of Object.entries(value)) {
    if (key !== "default_workspace") {
      const suggestion = closest(key, ["default_workspace"]);
      problems.push({
        path: [key],
        message: `unknown key "${key}"`,
        ...(suggestion ? { suggestion } : {}),
      });
    } else if (typeof v !== "string") {
      problems.push({ path: [key], message: `expected a string, got ${tomlTypeName(v)}` });
    } else if ([...v].length < 1 || [...v].length > MAX_NAME) {
      problems.push({ path: [key], message: `workspace name must be 1 to ${MAX_NAME} characters` });
    } else if (hasControl(v)) {
      problems.push({ path: [key], message: "workspace name must not contain control characters" });
    }
  }
  return problems;
}

/**
 * The rules of a valid `routes` value, as matching uses them.
 * @param value validated by validateRoutes
 */
export function resolveRoutes(value: readonly Record<string, string>[]): Route[] {
  return value.map((rule, i) => {
    // Stryker disable next-line StringLiteral: validateRoutes lets no rule through without a workspace
    const route: Route = { index: i + 1, workspace: rule.workspace ?? "" };
    if (rule.domain !== undefined) route.domain = parseDomain(rule.domain)!;
    if (rule.url !== undefined) route.url = parseUrlPrefix(rule.url)!;
    if (rule.app !== undefined) route.app = rule.app.toLowerCase();
    return route;
  });
}

/**
 * Whether the page `u` is on the domain `d`: http(s) only, its host on label boundaries, an IP
 * literal only itself.
 */
export function domainHit(u: URL, d: RouteDomain) {
  if (u.protocol !== "http:" && u.protocol !== "https:") return false;
  // Stryker disable next-line Regex: a URL's hostname holds brackets only around a whole IPv6 address, so either anchor alone strips the same pair
  const host = u.hostname.replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  if (d.ip) return host === d.host;
  // Stryker disable next-line ConditionalExpression,LogicalOperator: a domain rule's host never ends in a number or holds a colon, so it cannot equal or end an IP host either way
  if (IPV4.test(host) || host.includes(":")) return false;
  return d.sub ? host.endsWith(`.${d.host}`) : host === d.host || host.endsWith(`.${d.host}`);
}

/**
 * `href` starts with `prefix` on a boundary: the prefix ends in "/", or what follows it is the
 * end, "/", "?" or "#" (`/app` is not `/apples`).
 */
export function urlHit(href: string, prefix: string) {
  if (!href.startsWith(prefix)) return false;
  if (prefix.endsWith("/") || href.length === prefix.length) return true;
  return "/?#".includes(href[prefix.length]!);
}

function keysHit(r: Route, u: URL | null) {
  if (r.domain && !(u && domainHit(u, r.domain))) return false;
  if (r.url !== undefined && !(u && urlHit(u.href, r.url))) return false;
  return true;
}

/** Which workspaces a rule's workspace must be among (`workspaces`), and which to pass over (`skip`). */
type PassOver = { workspaces?: readonly string[]; skip?: readonly string[] };

/**
 * Whether a rule's workspace can take a link: it exists (when `workspaces` is given) and is not
 * one to pass over (`skip`: the agent workspace for a link from another program).
 */
// Stryker disable next-line ArrayDeclaration: the default stands for no workspace to skip; a name no workspace has skips nothing either
function usable(r: Route, { workspaces, skip = [] }: PassOver) {
  return (!workspaces || workspaces.includes(r.workspace)) && !skip.includes(r.workspace);
}

type Routes = readonly Route[];
type Link = { url: string; apps?: readonly string[] };

/**
 * The rule for `url` opened by the programs `apps` (nearest first, from parseAppList; empty:
 * none known), or null (app-routes, decision 3). The first matching rule without `app`, N, wins
 * unless a matching rule with `app` sits above it: among those, the one naming the nearest
 * program wins, the earlier on a tie. Rules below N never apply. A rule whose workspace is not
 * in `workspaces`, or is in `skip`, is passed over. When a rule with `app` names a skipped
 * workspace (an agent CLI's rule) and that program is among `apps`, every name is dropped, so
 * no rule with `app` applies, wherever that rule sits (decision 5).
 */
// Stryker disable next-line ArrayDeclaration: the default stands for no program known; a name that is not a token is filtered out
export function matchRoute(routes: Routes, { url, apps = [] }: Link, options: PassOver = {}) {
  // Stryker disable next-line ConditionalExpression: a shortcut; with no rules the loop below finds none and returns null too
  if (!routes.length) return null;
  let u: URL | null;
  try {
    u = new URL(url);
  } /* Stryker disable next-line BlockStatement: keysHit reads undefined as null */ catch {
    u = null;
  }
  // Stryker disable next-line ArrayDeclaration: the default stands for no workspace to skip; a name no workspace has skips nothing either
  const skip = options.skip ?? [];
  // Stryker disable next-line MethodExpression: a rule's app is always a token, so a name that is not one matches no rule, and dropping it keeps the order of the rest
  let names = apps.filter((a) => isAppToken(a));
  if (
    routes.some((r) => r.app !== undefined && skip.includes(r.workspace) && names.includes(r.app))
  ) {
    // Stryker disable next-line ArrayDeclaration: a name that is not a token matches no rule's app
    names = [];
  }
  let best: Route | null = null;
  let bestAt = Infinity;
  for (const r of routes) {
    if (!usable(r, options) || !keysHit(r, u)) continue;
    if (r.app === undefined) return best ?? r;
    const at = names.indexOf(r.app);
    if (at >= 0 && at < bestAt) {
      best = r;
      bestAt = at;
    }
  }
  return best;
}

/**
 * Whether every URL `inner` matches, `outer` matches too (both domains).
 */
function domainCovers(outer: RouteDomain, inner: RouteDomain) {
  if (outer.ip || inner.ip) return outer.ip && inner.ip && outer.host === inner.host;
  const below = inner.host.endsWith(`.${outer.host}`);
  if (outer.sub) return below || (inner.sub && inner.host === outer.host);
  return below || inner.host === outer.host;
}

/**
 * Whether every URL rule `i` matches, rule `j` matches too, by `domain` and `url` alone.
 */
function covers(j: Route, i: Route) {
  if (!j.domain && j.url === undefined) return true;
  if (j.domain) {
    if (i.domain) return domainCovers(j.domain, i.domain);
    // Stryker disable next-line ConditionalExpression: without it new URL(undefined) throws, and the catch below returns false too
    if (i.url === undefined) return false;
    try {
      return domainHit(new URL(i.url), j.domain);
    } /* Stryker disable next-line BlockStatement: i.url is a parsed href, so it parses */ catch {
      // Stryker disable next-line BooleanLiteral: i.url is an href the URL parser produced, so it always parses again
      return false;
    }
  }
  return i.url !== undefined && urlHit(i.url, j.url!);
}

/**
 * An earlier rule that wins over `routes[i]` wherever `routes[i]` applies, or null, for
 * about:vimma's `shadowed by rule N` (app-routes, decision 15). It has no `app` or the same
 * `app`, covers the rule's domain or URL, and is not passed over (`workspaces`, `skip`). A rule
 * with `app` never shadows one without, which also applies to what the user types.
 * @param i 0-based
 */
export function shadowedBy(
  routes: readonly Route[],
  i: number,
  options: PassOver = {},
): Route | null {
  const rule = routes[i];
  if (!rule) return null;
  for (const j of routes.slice(0, i)) {
    if (!usable(j, options)) continue;
    if (j.app !== undefined && j.app !== rule.app) continue;
    if (covers(j, rule)) return j;
  }
  return null;
}

type DefaultFor = { workspaces: readonly string[]; skip?: readonly string[] };

/**
 * `[routing] default_workspace` for a link from another program that no rule matched, when its
 * workspace exists and is not passed over (app-routes, decision 16); else null.
 */
// Stryker disable next-line ArrayDeclaration: the default stands for no workspace to skip; a name no workspace has skips nothing either
export function defaultWorkspaceFor(name: string | null, { workspaces, skip = [] }: DefaultFor) {
  return name !== null && workspaces.includes(name) && !skip.includes(name) ? name : null;
}

/**
 * The `[[routes]]` table `:route add` appends for a `domain` rule, and what goes before it, in
 * the line endings of `text` (a file with CRLF keeps CRLF): JSON's quoting is TOML's for these
 * values, so each stays one string.
 * @param text the file as it is ("" for a new one)
 */
export function routeBlockFor(
  text: string,
  { domain, workspace }: { domain: string; workspace: string },
): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const glue = text === "" ? "" : text.endsWith("\n") ? eol : eol + eol;
  const lines = ["[[routes]]", `domain = ${JSON.stringify(domain)}`];
  lines.push(`workspace = ${JSON.stringify(workspace)}`);
  return `${glue}${lines.join(eol)}${eol}`;
}

/**
 * What a rule matches, for `:route` and about:vimma: `app discord, domain youtube.com`.
 */
export function describeRoute(route: Route) {
  const parts = [];
  if (route.app !== undefined) parts.push(`app ${route.app}`);
  if (route.domain) {
    const d = route.domain;
    const host = d.ip && d.host.includes(":") ? `[${d.host}]` : d.host;
    parts.push(`domain ${d.sub ? "*." : ""}${host}`);
  }
  if (route.url !== undefined) parts.push(`url ${route.url}`);
  return parts.join(", ");
}

/**
 * The `domain` `:route add` writes for a page: its host without a leading `www.`; null for a
 * page that is not http(s).
 */
export function routeDomainFor(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  // Stryker disable next-line Regex: a URL's hostname holds brackets only around a whole IPv6 address, so either anchor alone strips the same pair
  const host = u.hostname.replace(/\.$/, "").replace(/^\[(.*)\]$/, "$1");
  return host.startsWith("www.") ? host.slice(4) : host;
}
