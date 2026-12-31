/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * `[search]` in config.toml (docs/specs/search-engines.md): the default engine and `@alias`
 * keywords. Validation and resolving are called by config.ts; `planSearch` is the pure
 * reconcile the host runs against the profile's engines; `searchCompletions` feeds `:open @`.
 * Core imports nothing from Firefox: the host passes the engines in.
 */
import { closest } from "../keys/actions.ts";
import { tomlTypeName } from "./toml.ts";
import { C0_C1_CONTROLS } from "../text/unsafe-chars.ts";

import type { Path } from "./toml.ts";

/** `alias` without its `@`; a template's `url` in Firefox's form (`{searchTerms}`). */
export type SearchAlias =
  | { alias: string; kind: "engine"; name: string }
  | { alias: string; kind: "template"; url: string; host: string };
export type ResolvedSearch = {
  default: { kind: "engine"; name: string } | { kind: "template"; alias: string } | null;
  /** sorted by alias */
  aliases: SearchAlias[];
};
/** One of the profile's engines, as the host reads it from SearchService. */
export type InstalledEngine = {
  id: string;
  name: string;
  /** the user alias (`engine.alias`, "Keyword" in Settings), "" for none */
  alias: string;
  /** every alias the engine answers to, the user's included */
  aliases: string[];
  /** removed in Settings */
  hidden: boolean;
  /** a user engine's search URL, `{searchTerms}` in it */
  url?: string;
};
/** What Vimma applied last, kept per profile (decision 6). */
export type SearchState = {
  /** engines Vimma made from templates; `id` is null until the host has made it */
  created: { alias: string; id: string | null; name: string; url: string }[];
  /** installed engines Vimma gave a user alias, with the one it replaced */
  aliased: { alias: string; id: string; replaced: string }[];
  /** the engine Vimma made the default (null: one it is creating) and the one before */
  default: { set: string | null; previous: string } | null;
};
export type SearchStep =
  | { op: "create"; alias: string; name: string; url: string }
  | { op: "update"; id: string; url: string }
  | { op: "rename"; id: string; name: string }
  | { op: "remove"; id: string }
  | { op: "set-alias"; id: string; alias: string }
  | { op: "set-default"; id: string }
  | { op: "set-default"; created: string };
export type SearchProblem = { path: Path; message: string; suggestion?: string };

/** `[search]`'s keys; `aliases` is a table of its own. */
export const SEARCH_KEYS = Object.freeze(["default", "aliases"]);
const ALIAS = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const ALIAS_MESSAGE = "an alias is a letter or digit, then up to 31 of a-z 0-9 . _ -";
const TEMPLATE_MESSAGE =
  "must be an https:// or http:// URL with one %s, or an installed engine's name";
const TEMPLATE_CONTROL_MESSAGE =
  "a template is one line without control characters (a line break, a tab)";
const NAME_MESSAGE = "an engine name is 1 to 100 characters without control characters";
const MAX_NAME = 100;
const CONTROL = new RegExp(C0_C1_CONTROLS);
/** A value that means to be a URL (a scheme, `://` or `%s`) is checked as a template. */
const URL_LIKE = /:\/\/|%s|^[a-z][a-z0-9+.-]*:\S/i;

/** `key` as written in [search.aliases]. */
export const normalizeAlias = (key: string) =>
  (key.startsWith("@") ? key.slice(1) : key).toLowerCase();

/** `url`: a template with one `%s`. */
export const toFirefoxTemplate = (url: string) => url.replace("%s", "{searchTerms}");

const isTable = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A template's host, or null when it is not an http(s) URL with exactly one `%s`.
 */
function templateHost(value: string) {
  if (!/^https?:\/\//i.test(value) || value.split("%s").length !== 2) return null;
  try {
    return new URL(value.replace("%s", "x")).hostname || null;
  } catch {
    return null;
  }
}

const isEngineName = (name: string) =>
  name.length >= 1 && name.length <= MAX_NAME && !CONTROL.test(name);

/**
 * Every problem in `[search]`, with config paths.
 * @param unknownKey what to do
 *   with a key `[search]` does not have (config.ts's: a warning, or an error for a near miss)
 */
export function validateSearch(
  search: Record<string, unknown>,
  unknownKey: (path: Path, key: string, known: readonly string[]) => void,
): SearchProblem[] {
  const problems: SearchProblem[] = [];
  const fail = (path: Path, message: string, suggestion?: string) =>
    problems.push(suggestion ? { path, message, suggestion } : { path, message });

  for (const key of Object.keys(search)) {
    if (!SEARCH_KEYS.includes(key)) unknownKey(["search", key], key, SEARCH_KEYS);
  }
  const aliases: Map<string, { key: string; kind: "engine" | "template"; name?: string }> =
    new Map();
  /** engine name, lowercased → the alias key naming it */
  const engines: Map<string, string> = new Map();
  const table = search.aliases;
  if (table !== undefined && !isTable(table)) {
    fail(["search", "aliases"], `expected a table, got ${tomlTypeName(table)}`);
  } else if (table !== undefined) {
    for (const [key, v] of Object.entries(table as Record<string, unknown>)) {
      const path = ["search", "aliases", key];
      const alias = normalizeAlias(key);
      if (!ALIAS.test(alias)) {
        fail(path, ALIAS_MESSAGE);
        continue;
      }
      const same = aliases.get(alias);
      if (same) {
        fail(path, `same alias as "${same.key}"`);
        continue;
      }
      if (typeof v !== "string") {
        fail(path, `expected a string, got ${tomlTypeName(v)}`);
        continue;
      }
      if (URL_LIKE.test(v)) {
        // The URL parser drops line breaks and tabs, so templateHost alone would take them (#1283).
        if (CONTROL.test(v)) fail(path, TEMPLATE_CONTROL_MESSAGE);
        else if (templateHost(v) === null) fail(path, TEMPLATE_MESSAGE);
        else
          aliases.set(alias, {
            key,
            // Stryker disable next-line StringLiteral: the kind is read only as `=== "engine"`
            kind: "template",
          });
        continue;
      }
      if (!isEngineName(v)) {
        fail(path, NAME_MESSAGE);
        continue;
      }
      const first = engines.get(v.toLowerCase());
      if (first !== undefined) {
        fail(path, `names the same engine as "${first}": an engine has one alias`);
        continue;
      }
      engines.set(v.toLowerCase(), key);
      aliases.set(alias, { key, kind: "engine", name: v });
    }
  }

  const d = search.default;
  const path = ["search", "default"];
  if (d === undefined) return problems;
  if (typeof d !== "string") fail(path, `expected a string, got ${tomlTypeName(d)}`);
  else if (d.startsWith("@")) {
    const alias = normalizeAlias(d);
    const target = aliases.get(alias);
    if (!target) {
      const near = closest(alias, [...aliases.keys()]);
      fail(path, `no alias "${alias}" in [search.aliases]`, near ? `@${near}` : undefined);
    } else if (target.kind === "engine") {
      fail(path, `"${d}" names an installed engine: write its name, "${target.name}"`);
    }
  } else if (!isEngineName(d)) fail(path, NAME_MESSAGE);
  return problems;
}

/**
 * `[search]` as config.ts hands it on; null when the file has no `[search]`.
 * @param search valid
 */
export function resolveSearch(
  search: { default?: string; aliases?: Record<string, string> } | undefined,
): ResolvedSearch | null {
  if (!search) return null;
  const aliases = Object.entries(search.aliases ?? {})
    .map(([key, value]): SearchAlias => {
      const alias = normalizeAlias(key);
      const host = URL_LIKE.test(value) ? templateHost(value) : null;
      return host === null
        ? { alias, kind: "engine", name: value }
        : { alias, kind: "template", url: toFirefoxTemplate(value), host };
    })
    .sort((a, b) => (a.alias < b.alias ? -1 : a.alias > b.alias ? 1 : 0));
  const d = search.default;
  return {
    default:
      d === undefined
        ? null
        : d.startsWith("@")
          ? { kind: "template", alias: normalizeAlias(d) }
          : { kind: "engine", name: d },
    aliases,
  };
}

/**
 * The steps that make the profile's engines match `next`, given what Vimma applied last
 * (`previous`), and the problems only the installed engines reveal (decision 9). Steps run in
 * order: the default goes back before the engine it was is removed, and an alias is freed
 * before another engine takes it.
 */
export function planSearch(
  previous: SearchState | null,
  next: ResolvedSearch | null,
  { engines, defaultId }: { engines: readonly InstalledEngine[]; defaultId: string },
): { steps: SearchStep[]; problems: SearchProblem[]; state: SearchState | null } {
  const restoreDefault: SearchStep[] = [];
  const removals: SearchStep[] = [];
  const restores: SearchStep[] = [];
  const changes: SearchStep[] = [];
  const setDefault: SearchStep[] = [];
  const problems: SearchProblem[] = [];
  const byId = new Map(engines.map((e) => [e.id, e]));
  const visible = engines.filter((e) => !e.hidden);
  // Stryker disable next-line ArrayDeclaration: an entry with no alias, id or kind matches nothing below
  const created = previous?.created ?? [];
  // Stryker disable next-line ArrayDeclaration: see above
  const aliased = previous?.aliased ?? [];
  const managedIds = new Set(created.map((c) => c.id));
  // Stryker disable next-line ArrayDeclaration: see above
  const aliases = next?.aliases ?? [];
  // Stryker disable next-line MethodExpression,ConditionalExpression: its one reader also asks templateIds, which holds template aliases only
  const wantedTemplates = new Set(aliases.filter((a) => a.kind === "template").map((a) => a.alias));

  const state: SearchState = { created: [], aliased: [], default: null };

  /** The engine `@alias` already belongs to, other than `self` and other than through Vimma. */
  const holder = (alias: string, self: string | null) => {
    const at = `@${alias}`;
    return engines.find((e) => {
      if (e.id === self || managedIds.has(e.id)) return false;
      if (!e.aliases.some((a) => a.toLowerCase() === at)) return false;
      const ours = aliased.some((x) => x.id === e.id && `@${x.alias}` === e.alias.toLowerCase());
      return !(ours && e.alias.toLowerCase() === at);
    });
  };

  /** An engine by name (exact, else case-insensitive), or the problem with it. */
  const findEngine = (name: string, path: Path): InstalledEngine | null => {
    const lower = name.toLowerCase();
    const found =
      engines.find((e) => e.name === name) ?? engines.find((e) => e.name.toLowerCase() === lower);
    if (found && !found.hidden) return found;
    if (found) {
      problems.push({
        path,
        message: `"${found.name}" is removed in Settings: Restore Default Search Engines there`,
      });
    } else {
      const near = closest(
        name,
        visible.map((e) => e.name),
      );
      problems.push({
        path,
        message: `no search engine named "${name}"`,
        ...(near ? { suggestion: near } : {}),
      });
    }
    return null;
  };

  // Templates: Vimma's own engines.
  const taken = new Set(
    engines.filter((e) => !managedIds.has(e.id)).map((e) => e.name.toLowerCase()),
  );
  /** alias → the engine's id (null: being created) */
  const templateIds: Map<string, string | null> = new Map();
  for (const a of aliases) {
    if (a.kind !== "template") continue;
    const path = ["search", "aliases", a.alias];
    const name = taken.has(a.host.toLowerCase()) ? `${a.host} (@${a.alias})` : a.host;
    taken.add(name.toLowerCase());
    const prev = created.find((c) => c.alias === a.alias);
    const eng = prev?.id ? byId.get(prev.id) : undefined;
    if (eng) {
      if (eng.url !== a.url) changes.push({ op: "update", id: eng.id, url: a.url });
      if (eng.name !== name) changes.push({ op: "rename", id: eng.id, name });
      if (eng.alias !== `@${a.alias}`)
        changes.push({ op: "set-alias", id: eng.id, alias: `@${a.alias}` });
      state.created.push({ alias: a.alias, id: eng.id, name, url: a.url });
      templateIds.set(a.alias, eng.id);
      continue;
    }
    const other = holder(a.alias, null);
    if (other) {
      problems.push({ path, message: `@${a.alias} is already ${other.name}'s alias` });
      continue;
    }
    changes.push({ op: "create", alias: a.alias, name, url: a.url });
    state.created.push({ alias: a.alias, id: null, name, url: a.url });
    templateIds.set(a.alias, null);
  }
  for (const c of created) {
    // Stryker disable next-line LogicalOperator: a wanted template missing from templateIds had no engine of its own left (byId lacks it), so the line below removes nothing either way
    if (wantedTemplates.has(c.alias) && templateIds.has(c.alias)) continue;
    if (c.id && byId.has(c.id)) removals.push({ op: "remove", id: c.id });
  }

  // Aliases on installed engines.
  /** "alias id" pairs kept */
  const kept: Set<string> = new Set();
  for (const a of aliases) {
    if (a.kind !== "engine") continue;
    const path = ["search", "aliases", a.alias];
    const eng = findEngine(a.name, path);
    if (!eng) continue;
    const other = holder(a.alias, eng.id);
    if (other) {
      problems.push({ path, message: `@${a.alias} is already ${other.name}'s alias` });
      continue;
    }
    // The engine's own alias is the one Vimma recorded only while it still carries Vimma's
    // (under this name or the one a renamed line had); any other alias is the user's own, set in
    // Settings since, and is what goes back when the line goes (decision 4). Exact, as the restore
    // below compares: Vimma writes its aliases in lower case. A state that older versions wrote
    // with Vimma's own alias as `replaced` cannot be told apart and stays as it is.
    const prev = aliased.find((x) => x.id === eng.id && eng.alias === `@${x.alias}`);
    if (eng.alias !== `@${a.alias}`)
      changes.push({ op: "set-alias", id: eng.id, alias: `@${a.alias}` });
    state.aliased.push({ alias: a.alias, id: eng.id, replaced: prev ? prev.replaced : eng.alias });
    kept.add(`${a.alias} ${eng.id}`);
  }
  for (const x of aliased) {
    if (kept.has(`${x.alias} ${x.id}`)) continue;
    const eng = byId.get(x.id);
    if (eng && eng.alias === `@${x.alias}`)
      restores.push({ op: "set-alias", id: x.id, alias: x.replaced });
  }

  // The default.
  const wanted = next?.default ?? null;
  const before = previous?.default ?? null;
  if (wanted) {
    const path = ["search", "default"];
    /** undefined: not settable now */
    let target: string | null | undefined;
    if (wanted.kind === "engine") target = findEngine(wanted.name, path)?.id;
    else if (templateIds.has(wanted.alias)) target = templateIds.get(wanted.alias);
    if (target === undefined) state.default = before;
    else {
      if (target === null && wanted.kind === "template") {
        setDefault.push({ op: "set-default", created: wanted.alias });
      } else if (target !== null && target !== defaultId)
        setDefault.push({ op: "set-default", id: target });
      state.default = { set: target, previous: before ? before.previous : defaultId };
    }
  } else if (before) {
    const prev = byId.get(before.previous);
    if (defaultId === before.set && prev && !prev.hidden && before.previous !== defaultId) {
      restoreDefault.push({ op: "set-default", id: before.previous });
    }
  }

  return {
    steps: [...restoreDefault, ...removals, ...restores, ...changes, ...setDefault],
    problems: problems.sort((a, b) =>
      String(a.path[2] ?? "").localeCompare(String(b.path[2] ?? "")),
    ),
    // Without `next` nothing is wanted, so the state is empty: nothing left to record.
    state: next ? state : null,
  };
}

/**
 * The engine config.toml's `[search] default` names among `names`, found as planSearch finds
 * it: an engine by its name (exact, else ignoring case), a template by the engine Vimma made for
 * its alias. The setup page shows it as the current engine (docs/specs/first-run-setup.md).
 * @param names the profile's visible engines
 * @param state what the last apply recorded
 * @returns null when it names none of them
 */
export function configuredEngine(
  wanted: ResolvedSearch["default"],
  names: readonly string[],
  state: SearchState | null,
): string | null {
  if (!wanted) return null;
  if (wanted.kind === "template") {
    const made = state?.created.find((c) => c.alias === wanted.alias)?.name;
    // Stryker disable next-line ConditionalExpression: names holds strings only, so it never includes undefined
    return made !== undefined && names.includes(made) ? made : null;
  }
  const lower = wanted.name.toLowerCase();
  return (
    names.find((n) => n === wanted.name) ?? names.find((n) => n.toLowerCase() === lower) ?? null
  );
}

/**
 * The aliases about:vimma lists (decision 14): those the last apply recorded, so an alias it
 * skipped (an engine not installed, an alias already taken) shows only as its error.
 * @param aliases `[search.aliases]`, resolved
 * @param state what the last apply recorded
 */
export function appliedAliases(
  aliases: readonly SearchAlias[],
  state: SearchState | null,
): SearchAlias[] {
  if (!state) return [];
  const made = new Set(state.created.map((c) => c.alias));
  const given = new Set(state.aliased.map((x) => x.alias));
  return aliases.filter((a) => (a.kind === "template" ? made : given).has(a.alias));
}

/**
 * The aliases `:open @` completes, from the host's list (Vimma's and Firefox's own).
 * @param list `alias` with its `@`
 */
export function searchCompletions(
  list: readonly { alias: string; engine: string }[],
): { name: string; description: string }[] {
  return list
    .filter((e) => e.alias.startsWith("@"))
    .map((e) => ({ name: e.alias.toLowerCase(), description: e.engine }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const STATE_PREF_NAME = "vimma.search.applied";

/**
 * The state the host recorded (decision 6), read back from its pref. Anything not in the shape
 * Vimma writes is discarded whole, with the reason: a hand-edited or corrupt value must neither
 * stop `[search]` from applying nor name engines for Vimma to remove.
 * @param text the pref's value; "" when unset
 */
export function parseSearchState(text: string): { state: SearchState | null; problem?: string } {
  if (text === "" || text === "null") return { state: null };
  const bad = (why: string) => ({ state: null, problem: `${STATE_PREF_NAME} ${why}; discarded` });
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return bad("is not JSON");
  }
  const isString = (x: unknown) => typeof x === "string";
  const record = (x: unknown, keys: string[]) =>
    isTable(x) && keys.every((k) => isString((x as Record<string, unknown>)[k]));
  if (!isTable(v)) return bad("is not an object");
  const { created, aliased, default: d } = v as Record<string, unknown>;
  if (!Array.isArray(created) || !created.every((c) => record(c, ["alias", "id", "name", "url"]))) {
    return bad('has a malformed "created" list');
  }
  if (!Array.isArray(aliased) || !aliased.every((a) => record(a, ["alias", "id", "replaced"]))) {
    return bad('has a malformed "aliased" list');
  }
  if (d !== null && !record(d, ["set", "previous"])) return bad('has a malformed "default"');
  return { state: v as SearchState };
}
