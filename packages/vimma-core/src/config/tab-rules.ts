/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tab colours and names by address (docs/specs/tab-colors.md): the colour names a tab takes, the
 * `[[tab_rules]]` list and its checks, and the lookup from a tab's committed address to its
 * colour and its name. Pure: the host builds the rules from the config once per read and looks a
 * tab up when its address changes (decisions 8 and 25).
 */

import { closest } from "../keys/actions.ts";
import { matchSiteRule } from "../keys/editable.ts";
import {
  BAD_DOMAIN,
  BAD_URL_PREFIX,
  domainHit,
  domainSuggestion,
  parseDomain,
  parseUrlPrefix,
  urlHit,
} from "./routes.ts";
import { tomlTypeName } from "./toml.ts";
import { graphemes } from "../text/textwidth.ts";
import { cleanTabRuleText, MAX_TAB_LABEL } from "../workspaces/tablabels.ts";

import type { RouteDomain, RouteProblem } from "./routes.ts";
import type { TabName } from "../workspaces/tablabels.ts";

export type { TabName } from "../workspaces/tablabels.ts";

/**
 * The names a tab's colour takes: the workspace colours (`CONTAINER_COLORS`) without `gray`,
 * which is the colour every tab's number has already (decision 3). Each draws in the text token
 * `WORKSPACE_COLOR_TOKENS` gives it, so it follows the theme and stays readable (decision 2).
 */
export const TAB_COLORS = Object.freeze([
  "yellow",
  "orange",
  "red",
  "pink",
  "purple",
  "violet",
  "blue",
  "cyan",
  "green",
]);

/** Other names for a tab colour, as a workspace's `color` takes them (behaviour 4). */
export const TAB_COLOR_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  turquoise: "cyan",
});

/** The colour `name` stands for, or null when it is none of the names. */
export function tabColorName(name: string): string | null {
  if (TAB_COLORS.includes(name)) return name;
  return Object.hasOwn(TAB_COLOR_ALIASES, name) ? (TAB_COLOR_ALIASES[name] as string) : null;
}

/**
 * `gray` and its alias `toolbar`: the colour of every tab's number already, so no tab colour
 * (decision 3).
 */
const GRAY_NAMES: readonly string[] = ["gray", "toolbar"];

/** The names a colour takes, for its problems' text. */
const TAB_COLOR_LIST = `${TAB_COLORS.slice(0, -1).join(", ")} or ${TAB_COLORS.at(-1)}`;

/**
 * What is wrong with a `tab_color` or a rule's `color`, or null for one of the names
 * (behaviours 4 and 13).
 */
export function tabColorProblem(v: unknown): { message: string; suggestion?: string } | null {
  if (typeof v !== "string") {
    return { message: `expected a colour name, got ${tomlTypeName(v)}; use ${TAB_COLOR_LIST}` };
  }
  if (tabColorName(v)) return null;
  if (GRAY_NAMES.includes(v)) {
    return {
      message: `"${v}" is not a tab colour: a tab's number is drawn in it already; use ${TAB_COLOR_LIST}`,
    };
  }
  const near = closest(v, [...TAB_COLORS, ...Object.keys(TAB_COLOR_ALIASES)]);
  return near
    ? { message: `unknown colour "${v}"`, suggestion: near }
    : { message: `unknown colour "${v}"; use ${TAB_COLOR_LIST}` };
}

/** A `[[tab_rules]]` rule's keys. */
export const TAB_RULE_KEYS = Object.freeze(["domain", "url", "color", "prefix", "suffix", "label"]);

/** The keys that name a tab, one property between them (decision 19). */
const NAME_KEYS = Object.freeze(["prefix", "suffix", "label"] as const);
type NameKey = (typeof NAME_KEYS)[number];
const isNameKey = (key: string): key is NameKey => (NAME_KEYS as readonly string[]).includes(key);

/** What is wrong with a `prefix`, `suffix` or `label` value, or its cleaned text (behaviour 23). */
function nameText(key: NameKey, v: unknown): { text: string } | { message: string } {
  if (typeof v !== "string") return { message: `expected a string, got ${tomlTypeName(v)}` };
  const text = cleanTabRuleText(v, key);
  if (!text) return { message: "empty once cleaned of invisible and control characters" };
  // The kept separating space does not count: the limit is the rename's, on visible text.
  if (graphemes(text.trim()).length > MAX_TAB_LABEL) {
    return { message: `longer than ${MAX_TAB_LABEL} characters` };
  }
  return { text };
}

/**
 * A `[[tab_rules]]` rule as matching uses it: exactly one of `domain` and `url`, written and
 * matched as a `[[routes]]` rule's (decision 6), the colour's own name, and the name's cleaned
 * text (behaviours 16 and 21): `label`, or `prefix` and `suffix`.
 */
export type TabRule = TabName & {
  /** 1-based place in the list */
  readonly index: number;
  readonly domain?: RouteDomain;
  /** a prefix of `URL.href` that ends on a boundary */
  readonly url?: string;
  readonly color?: string;
};

const isTable = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Date);

/**
 * One `[[tab_rules]]` rule's problems, paths relative to the list, and the rule as matching uses
 * it, or null when it is left out. An unknown key, a bad colour or a bad name text leaves that
 * value out, and `label` beside `prefix` or `suffix` leaves the name out; a rule without exactly
 * one good matcher, or with nothing left to set, is left out whole (behaviours 13 and 23). A
 * missing matcher or key to set is told unless a problem already names it (a refused value, or a
 * mistyped key that suggests the missing one), so one typo is told once.
 */
function checkRule(value: unknown, i: number): { problems: RouteProblem[]; rule: TabRule | null } {
  if (!isTable(value)) {
    return {
      problems: [{ path: [i], message: `expected a table, got ${tomlTypeName(value)}` }],
      rule: null,
    };
  }
  const problems: RouteProblem[] = [];
  const has = (key: string) => Object.hasOwn(value, key);
  let domain: RouteDomain | null = null;
  let url: string | null = null;
  let color: string | null = null;
  const name: { -readonly [K in NameKey]?: string } = {};
  let matcherBad = false;
  for (const [key, v] of Object.entries(value)) {
    const path = [i, key];
    if (!TAB_RULE_KEYS.includes(key)) {
      const suggestion = closest(key, TAB_RULE_KEYS);
      problems.push({
        path,
        message: `unknown key "${key}"; skipped`,
        ...(suggestion ? { suggestion } : {}),
      });
    } else if (key === "color") {
      const problem = tabColorProblem(v);
      if (problem) problems.push({ path, ...problem });
      else color = tabColorName(v as string);
    } else if (isNameKey(key)) {
      const text = nameText(key, v);
      if ("message" in text) problems.push({ path, message: text.message });
      else name[key] = text.text;
    } else if (typeof v !== "string") {
      matcherBad = true;
      problems.push({ path, message: `expected a string, got ${tomlTypeName(v)}` });
    } else if (key === "domain") {
      domain = parseDomain(v);
      if (!domain) {
        matcherBad = true;
        const suggestion = domainSuggestion(v);
        problems.push({ path, message: BAD_DOMAIN, ...(suggestion ? { suggestion } : {}) });
      }
    } else {
      url = parseUrlPrefix(v);
      if (url === null) {
        matcherBad = true;
        problems.push({ path, message: BAD_URL_PREFIX });
      }
    }
  }
  if (matcherBad) return { problems, rule: null };
  if (has("domain") && has("url")) {
    return {
      problems: [...problems, { path: [i, "url"], message: "use domain or url, not both" }],
      rule: null,
    };
  }
  const told = (key: string) => problems.some((p) => p.path[1] === key || p.suggestion === key);
  if (has("label") && NAME_KEYS.some((k) => k !== "label" && has(k))) {
    problems.push({ path: [i, "label"], message: "use label, or prefix and suffix, not both" });
    for (const k of NAME_KEYS) delete name[k];
  }
  const named = NAME_KEYS.some((k) => name[k] !== undefined);
  const noMatcher = !domain && url === null;
  if (noMatcher && !told("domain") && !told("url")) {
    problems.push({ path: [i], message: "a rule needs domain or url" });
  }
  if (!color && !named && !["color", ...NAME_KEYS].some(told)) {
    problems.push({ path: [i], message: "a rule needs color, prefix, suffix or label" });
  }
  if (noMatcher || (!color && !named)) return { problems, rule: null };
  const rule: TabRule = Object.freeze({
    index: i + 1,
    ...(domain ? { domain: Object.freeze(domain) } : {}),
    ...(url !== null ? { url } : {}),
    ...(color ? { color } : {}),
    ...name,
  });
  return { problems, rule };
}

/**
 * Every problem of a `tab_rules` value (the parsed `[[tab_rules]]` array), paths relative to it.
 * Each is a warning: the value or the rule is left out and the rest of the file applies
 * (behaviour 13).
 */
export function validateTabRules(value: unknown): RouteProblem[] {
  if (!Array.isArray(value)) {
    return [{ path: [], message: `expected [[tab_rules]] tables, got ${tomlTypeName(value)}` }];
  }
  return value.flatMap((rule, i) => checkRule(rule, i).problems);
}

/**
 * The rules of a `tab_rules` value as matching uses them, in file order, without those
 * validateTabRules left out.
 */
export function resolveTabRuleList(value: unknown): TabRule[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((rule, i) => {
    const r = checkRule(rule, i).rule;
    return r ? [r] : [];
  });
}

/** A resolved `[sites."<host>"]` table, as far as colours read it. */
type SiteColorRule = { readonly match: string; readonly tabColor?: string };

/** The rules a tab's colour and name are looked up in, built by resolveTabRules. */
export type TabRules = {
  readonly list: readonly TabRule[];
  readonly names: readonly TabRule[];
  readonly sites: readonly SiteColorRule[];
};

/**
 * The form `tabColorFor` and `tabNameFor` match: the `[[tab_rules]]` rules that set a colour,
 * and those that set a name, each in file order, since the two are looked up separately
 * (decision 19), and every `[sites]` table, with or without `tab_color`, since the most specific
 * table is the site's whole rule (behaviours 1 and 3, decisions 5 and 6).
 */
export function resolveTabRules(
  sites: readonly SiteColorRule[],
  // Stryker disable next-line ArrayDeclaration: an entry with no colour or name passes no filter
  list: readonly TabRule[] = [],
): TabRules {
  return Object.freeze({
    list: Object.freeze(list.filter((r) => r.color !== undefined)),
    names: Object.freeze(list.filter((r) => NAME_KEYS.some((k) => r[k] !== undefined))),
    sites: Object.freeze(sites.map(({ match, tabColor }) => ({ match, tabColor }))),
  });
}

/** Whether the rule `r` matches the page `u`, on its parsed parts only (decision 7). */
function ruleHit(r: TabRule, u: URL) {
  if (r.domain) return domainHit(u, r.domain);
  return r.url !== undefined && urlHit(u.href, r.url);
}

/**
 * The colour of a tab that shows `url`, or null: the colour of the first `[[tab_rules]]` rule
 * that matches, else the `tab_color` of the most specific `[sites]` table whose host is the
 * page's host or one of its parents, on label boundaries (behaviour 3). Only the parsed URL is
 * compared, never the address's text, so a host in a path or a query matches nothing (decision
 * 7). An address without a host (`about:`, `file:`, `data:`) takes a colour from a `url` rule
 * only.
 */
export function tabColorFor(url: string, rules: TabRules): string | null {
  if (!url || (!rules.sites.length && !rules.list.length)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  for (const r of rules.list) if (ruleHit(r, u)) return r.color ?? null;
  if (!u.hostname) return null;
  return matchSiteRule(u.hostname, rules.sites)?.tabColor ?? null;
}

/**
 * The name of a tab that shows `url`, or null: the `prefix` and `suffix`, or the `label`, of the
 * first `[[tab_rules]]` rule that matches and has one (behaviour 18), matched as tabColorFor
 * matches. The rule itself is returned, so the same rule gives the same object at each lookup.
 * `displayLabel` joins it with the page's title at each draw (decision 25).
 */
export function tabNameFor(url: string, rules: TabRules): TabName | null {
  if (!url || !rules.names.length) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  return rules.names.find((r) => ruleHit(r, u)) ?? null;
}
