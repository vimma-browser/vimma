/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Tab colours by address (docs/specs/tab-colors.md): the colour names a tab takes, and the
 * lookup from a tab's committed address to its colour. Pure: the host builds the rules from the
 * config once per read and looks a tab up when its address changes (decision 8).
 */

import { matchSiteRule } from "../keys/editable.ts";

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

/** A resolved `[sites."<host>"]` table, as far as colours read it. */
type SiteColorRule = { readonly match: string; readonly tabColor?: string };

/** The rules a tab's colour is looked up in, built by resolveTabRules. */
export type TabRules = { readonly sites: readonly SiteColorRule[] };

/**
 * The form `tabColorFor` matches: every `[sites]` table, with or without `tab_color`, since the
 * most specific table is the site's whole rule (behaviour 1, decision 5).
 */
export function resolveTabRules(sites: readonly SiteColorRule[]): TabRules {
  return Object.freeze({
    sites: Object.freeze(sites.map(({ match, tabColor }) => ({ match, tabColor }))),
  });
}

/**
 * The colour of a tab that shows `url`, or null: the `tab_color` of the most specific
 * `[sites]` table whose host is the page's host or one of its parents, on label boundaries.
 * Only the parsed host is compared, never the address's text, so a host in a path or a query
 * matches nothing (decision 7). An address without a host (`about:`, `file:`, `data:`) has no
 * colour from `[sites]`.
 */
export function tabColorFor(url: string, rules: TabRules): string | null {
  if (!url || !rules.sites.length) return null;
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return null;
  }
  if (!host) return null;
  return matchSiteRule(host, rules.sites)?.tabColor ?? null;
}
