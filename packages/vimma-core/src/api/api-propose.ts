/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure part of `agent-api-propose` (docs/specs/agent-apis.md, behaviours 22 to 24, decision
 * 21, "A service entry made by an agent"): an agent's name, `spec` and `base` checked to a fixed
 * shape before anything is asked, what the question shows, whether the description names
 * `base`'s origin, and the four lines of the service file it creates in `apis/` (decision 27).
 *
 * The three values come from an agent a page may have steered, so they are the one text of an
 * agent's that reaches a configuration file (docs/security/08-config-toml.md F1). Each is held to
 * a form with nothing to escape or reinterpret (a name of `a`-`z`, `0`-`9` and `-`; two https
 * addresses that pass behaviour 4 and are written as checkBase writes them), and the entry is
 * written only when it reads back as exactly that read-only, proposed service, and only as a new
 * file: no file is ever replaced or edited. Pure: ApiHost downloads, ConfigHost writes.
 */
import { DEFAULT_MAX_CHARS } from "./api-reply.ts";
import { selectOperations } from "./openapi-index.ts";
import { wrapUntrusted } from "../agent/agent.ts";
import { hasInvisible } from "../agent/agent-act.ts";
import {
  APIS_DIR,
  MAX_PURPOSE_CHARS,
  checkBase,
  isOnlyItem,
  isPurpose,
  onlyPathProblem,
  parseServiceFile,
  serviceFileName,
  tokenHeaderProblem,
  tokenQueryProblem,
} from "../config/apis-file.ts";
import { tomlLiteral } from "../config/toml.ts";
import { truncate } from "../ui/statusbar.ts";

import type { ApiIndex, Scheme, ServerTemplate } from "./openapi-index.ts";
import type { ApiAuth } from "../config/apis-file.ts";

/** Proposals of one connection in any minute (behaviour 22). */
export const PROPOSE_RATE = Object.freeze({ max: 3, ms: 60_000 });
/** Proposals one connection may make in all (behaviour 22). */
export const PROPOSALS_PER_CONNECTION = 10;

/**
 * The longest `spec` or `base` a proposal takes: the question shows both whole, and two
 * addresses of a service file's 2,048 would push the name out of a small window's view. Real
 * descriptions' addresses are far shorter (GitHub's is 129 characters).
 */
export const MAX_PROPOSED_ADDRESS = 256;

/**
 * The most operations a proposal may hold once cut to `only` (behaviour 35, decision 30): a
 * question about more cannot be judged in a glance.
 */
export const PROPOSED_MAX_OPERATIONS = 100;
/** The most entries of a proposal's `only` (behaviour 35). */
export const MAX_PROPOSED_ONLY = 16;
/** The most tags a refusal lists (behaviour 35). */
const MAX_TAGS_LISTED = 40;
/** The columns the question gives the entries of `only` (behaviour 36). */
const ONLY_COLUMNS = 80;

/** A service's name (apis-file.ts, NAME; behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A proposal refused before anything is asked, with a message for the agent. */
export class ApiProposeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiProposeError";
  }
}

/**
 * A proposal as checkProposal accepted it: the values as the agent gave them, which are also
 * their one written form, and the origins the description check compares. `purpose` is null and
 * `only` empty for `:api add`, which takes neither (decision 29).
 */
export type Proposal = {
  name: string;
  spec: string;
  base: string;
  origin: string;
  specOrigin: string;
  purpose: string | null;
  only: string[];
};

/** The values a service file is written from. */
export type ProposalValues = Pick<Proposal, "name" | "spec" | "base" | "purpose" | "only">;

/**
 * An address of a proposal (behaviours 4 and 22): `spec` is held to `base`'s rules, so that a
 * steered agent can neither make Vimma download from the local network nor write an address the
 * URL parser would read as another; and it must be written as checkBase writes it, so that what
 * the question shows is what the file holds.
 */
function address(key: "spec" | "base", raw: unknown) {
  if (typeof raw === "string" && raw.length > MAX_PROPOSED_ADDRESS) {
    throw new ApiProposeError(`${key} must be at most ${MAX_PROPOSED_ADDRESS} characters`);
  }
  const r = checkBase(raw);
  // Stryker disable next-line Regex: each checkBase message starts with "base "
  if (!r.ok) throw new ApiProposeError(r.message.replace(/^base /, `${key} `));
  if (r.base !== raw) throw new ApiProposeError(`${key} must be written as ${r.base}`);
  return r;
}

/**
 * `only` as a proposal gives it (behaviour 35): at most MAX_PROPOSED_ONLY entries, each one a
 * service file takes (decision 26), so the file a keep writes reads back with the same list.
 * @throws {ApiProposeError}
 */
function checkOnly(only: unknown): string[] {
  if (only === undefined) return [];
  const list = `only must be a list of at most ${MAX_PROPOSED_ONLY} tags or paths`;
  if (!Array.isArray(only) || only.length > MAX_PROPOSED_ONLY) throw new ApiProposeError(list);
  for (const entry of only) {
    // A filler draws nothing, so an entry of them would hide in the question.
    if (!isOnlyItem(entry) || hasInvisible(entry)) throw new ApiProposeError(list);
    const problem = onlyPathProblem(entry);
    if (problem) throw new ApiProposeError(problem);
  }
  return [...(only as string[])];
}

/** What an agent or `:api add` hands checkProposal, unchecked. */
type ProposalGiven = {
  name: unknown;
  spec: unknown;
  base: unknown;
  purpose?: unknown;
  only?: unknown;
};

/**
 * The values of a proposal, checked (behaviours 22 and 35): a name of a-z, 0-9 and - not in
 * `taken`, `spec` and `base` that pass behaviour 4, each in its one written form, a `purpose` of
 * one printable line, which the agent's command requires and `:api add` leaves out, and an
 * optional `only`. `taken`: the services' names in `apis/` now, files with an error included.
 * @throws {ApiProposeError}
 */
export function checkProposal(
  { name, spec, base, purpose, only }: ProposalGiven,
  { taken }: { taken: readonly string[] },
): Proposal {
  if (typeof name !== "string" || !NAME.test(name)) {
    throw new ApiProposeError(
      "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    );
  }
  if (taken.includes(name)) {
    throw new ApiProposeError(
      `Vimma already has a service named ${name}: propose another name, or use that one ` +
        "(vimma_api_find)",
    );
  }
  const s = address("spec", spec);
  // A description is a file: an origin alone is no description's address, and a service file would
  // read it back with a slash added.
  if (s.base === s.origin) {
    throw new ApiProposeError("spec must be the description's own address, with a path");
  }
  const b = address("base", base);
  // A filler draws nothing (agent-act FILL_INVISIBLE), so a purpose of them would look blank;
  // vimma-ctl refuses them too.
  if (purpose !== undefined && (!isPurpose(purpose) || hasInvisible(purpose))) {
    throw new ApiProposeError(
      `purpose must be 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what you ` +
        "mean to do with the service",
    );
  }
  return {
    name,
    spec: s.base,
    base: b.base,
    origin: b.origin,
    specOrigin: s.origin,
    purpose: purpose ?? null,
    only: checkOnly(only),
  };
}

/** `n` with its thousands grouped, as `1,281`. */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const operationCount = (n: number) => `${grouped(n)} operation${n === 1 ? "" : "s"}`;

/**
 * How many of the description's operations a proposal's `only` keeps (behaviours 35 and 36).
 */
export function proposalScope(
  index: ApiIndex,
  only: readonly string[],
): { kept: number; total: number } {
  return {
    kept: selectOperations(index, only).operations.length,
    total: index.operations.length,
  };
}

/**
 * The description's tags with their operation counts, the largest first and at most
 * MAX_TAGS_LISTED, or, when no operation has a tag, the first segments of its paths, which an
 * `only` path keeps (behaviour 35). Ties are in name order, so the same description gives the
 * same list.
 */
function tagCounts(index: ApiIndex): { tagged: boolean; lines: string[] } {
  const counts = new Map<string, number>();
  const tagged = index.operations.some((o) => o.tags.length > 0);
  for (const o of index.operations) {
    const keys = tagged ? new Set(o.tags) : [`/${o.path.split("/")[1] ?? ""}`];
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const lines = [...counts]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_TAGS_LISTED)
    .map(([k, n]) => `${k} ${n}`);
  return { tagged, lines };
}

/**
 * Why a proposal's description, cut to its `only`, cannot be asked about (behaviour 35), or
 * null: it has no operation, or `only` keeps none or more than PROPOSED_MAX_OPERATIONS. The
 * refusal reaches the agent before any question, with the description's tags and their counts
 * inside the untrusted-content delimiters, since the tags are the description's text, so that
 * it can choose a narrower `only`.
 * A widening (behaviour 55) is held to the same 100 operations for its whole widened list.
 * `widened`: the list in force with the proposal's entries added, which the bound applies to in
 * place of `p.only`.
 */
export function scopeProblem(
  index: ApiIndex,
  p: Pick<Proposal, "only">,
  { widened = null }: { widened?: readonly string[] | null } = {},
): string | null {
  const { kept, total } = proposalScope(index, widened ?? p.only);
  if (total === 0) return "the description has no operation: use the service's pages";
  // Every entry must keep an operation: an entry the description does not have would put the
  // agent's own text in the question, where it could read as Vimma's (review of Delivery 11).
  const dead = p.only.find((e) => selectOperations(index, [e]).operations.length === 0);
  if (dead === undefined && kept <= PROPOSED_MAX_OPERATIONS) return null;
  const most = `more than the ${PROPOSED_MAX_OPERATIONS} a proposal may hold`;
  const head =
    dead !== undefined
      ? `only's entry ${JSON.stringify(dead)} keeps none of the description's ` +
        operationCount(total)
      : widened !== null
        ? `the widened only keeps ${grouped(kept)} of the description's ` +
          `${operationCount(total)}, ${most}`
        : p.only.length === 0
          ? `the description has ${operationCount(total)}, ${most}`
          : `only keeps ${grouped(kept)} of the description's ${operationCount(total)}, ${most}`;
  const { tagged, lines } = tagCounts(index);
  const listed = tagged
    ? "The description's tags, with their operations"
    : "The first segments of the description's paths, with their operations";
  // The list before the next step, which is Vimma's own and last (agent-browser-parity
  // behaviour 2), so that the description's words are never read as the step.
  return (
    `${head}. ${listed}:\n${wrapUntrusted(lines.join("\n"))}\nas the description names them: ` +
    "call vimma_api_propose again with only, the tags or paths your purpose needs"
  );
}

/**
 * A widening as its question shows it and a try holds it (behaviours 37 and 55, decision 48): the
 * list in force with the proposal's new entries after it, those entries, and how many operations
 * they add to how many in force.
 */
export type Widening = {
  only: string[];
  added: string[];
  scope: { added: number; inForce: number };
};

/**
 * Why a proposal that names a service in force cannot widen it before its index is read
 * (behaviour 37): another `spec` or `base` is another service, refused as taken (behaviour 22).
 * Null when both are the service's.
 */
export function takenAs(inForce: { spec: string; base: string }, p: Proposal): string | null {
  if (inForce.spec === p.spec && inForce.base === p.base) return null;
  return (
    `Vimma already has a service named ${p.name}, with another spec or base: propose another ` +
    "name, or use that one (vimma_api_find)"
  );
}

/**
 * A proposal that names a service in force for the agent (behaviours 37 and 55, decision 48):
 * with the same `spec` and `base` and an `only` that adds operations, it widens the service;
 * with another `spec` or `base`, or an `only` that adds nothing, it is refused as taken
 * (behaviour 22), and a service without `only` holds every operation already. Each new entry
 * must keep an operation, and the widened list at most 100 (behaviour 35), or it is refused
 * with the description's tags, as a proposal is.
 * @param index  the description's whole index, as the service in force has it
 * @param inForce  the service as the agent sees it now, a widening it tries included
 */
export function widening(
  index: ApiIndex,
  inForce: { spec: string; base: string; only: readonly string[] },
  p: Proposal,
): Widening | { taken: string } | { error: string } {
  const has = `Vimma already has a service named ${p.name}`;
  const taken = takenAs(inForce, p);
  if (taken) return { taken };
  const before = selectOperations(index, inForce.only).operations;
  const nothing = {
    taken:
      `${has}, and your only adds no operation to the ${grouped(before.length)} in force: ` +
      "use it (vimma_api_find)",
  };
  // Without only, every operation of the description is in force already.
  if (inForce.only.length === 0) return nothing;
  // An entry given twice is added once.
  const added = [...new Set(p.only)].filter((e) => !inForce.only.includes(e));
  const only = [...inForce.only, ...added];
  const problem = scopeProblem(index, p, { widened: only });
  if (problem) return { error: problem };
  const after = selectOperations(index, only).operations.length;
  if (after <= before.length) return nothing;
  return { only, added, scope: { added: after - before.length, inForce: before.length } };
}

/**
 * `:api add`'s description address (behaviour 33): held to a proposal's `spec` rules
 * (Delivery 7), so that what the user typed is downloaded only from a public https address, and
 * the file a keep writes holds it as typed.
 * @throws {ApiProposeError}
 */
export function checkAddSpec(spec: unknown): { spec: string; specOrigin: string } {
  const s = address("spec", spec);
  if (s.base === s.origin) {
    throw new ApiProposeError("the address must be the description's own, with a path");
  }
  return { spec: s.base, specOrigin: s.origin };
}

/** proposeWhat's options: `operations` is proposalScope's, once the description is read; `widen` is widening's. */
type ProposeWhatOptions = {
  lifetime?: "conversation" | "connection";
  operations?: { kept: number; total: number };
  widen?: Widening;
  access?: string;
};

/**
 * What the proposal's question, its notices and its `:mcp log` row show (behaviours 23, 30, 36
 * and 55): the name, the purpose, `base` whole and `spec` whole, never cut, `base`'s host, shown
 * in bold, the operations `only` keeps of the description's with its entries cut at 80 columns
 * (the count alone without `only`), and how long a try lasts, which the hint names: the
 * conversation of Vimma's own agent, or an MCP client's connection. Only the user sees it: the
 * purpose never goes back to an agent (behaviour 36).
 * A widening (behaviours 37 and 55) shows the operations it adds to those in force and its new
 * entries in place of the count, and what the service in force may do (`access`), since a
 * widened service keeps its file's token and writes.
 */
export function proposeWhat(
  p: Proposal,
  { lifetime = "connection", operations, widen, access }: ProposeWhatOptions = {},
) {
  // Each entry in quotes, so that one cannot pass for the line's own words.
  const quoted = (list: readonly string[]) => list.map((e) => JSON.stringify(e)).join(", ");
  const entries = quoted(widen ? widen.added : p.only);
  const shown = truncate(entries, ONLY_COLUMNS, "end");
  const count = widen
    ? `adds ${operationCount(widen.scope.added)} (${shown}) to the ` +
      `${grouped(widen.scope.inForce)} in force`
    : operations === undefined
      ? null
      : p.only.length
        ? `${grouped(operations.kept)} of ${operationCount(operations.total)} (${shown})`
        : operationCount(operations.kept);
  const list = widen ? widen.only : p.only;
  // The agent's purpose comes after Vimma's own facts, so that it cannot pass for the base or the
  // description (review of Delivery 11).
  const purpose = p.purpose === null ? "" : ` · the agent says ${JSON.stringify(p.purpose)}`;
  return {
    proposal: true,
    name: p.name,
    ...(p.purpose === null ? {} : { purpose: p.purpose }),
    spec: p.spec,
    base: p.base,
    host: new URL(p.base).host,
    ...(count === null ? {} : { operations: count }),
    // `:mcp request` shows the whole list, which the question cuts (review of Delivery 11).
    ...(list.length ? { only: [...list] } : {}),
    ...(shown !== entries ? { cut: true } : {}),
    ...(widen ? { widen: true, added: [...widen.added] } : {}),
    ...(access === undefined ? {} : { access }),
    lifetime,
    detail:
      `${p.name} → ${p.base}${count === null ? "" : ` · ${count}`} · ` +
      `description ${p.spec}${purpose}`,
  };
}

/** The servers `:api add`'s refusal lists before a count of the rest (behaviour 54). */
const CHOICES_LISTED = 6;

/**
 * The addresses a server template names (behaviour 54): each variable replaced by each of its
 * `enum` values, those that pass behaviour 4 in checkBase's form; the template itself, for the
 * user to fill in, when a variable has none. At most `max` are made, so that a template of many
 * variables costs nothing; `total` counts them all.
 */
function templateChoices(t: ServerTemplate, max: number): { list: string[]; total: number } {
  if (!/^https:\/\//i.test(t.url)) return { list: [], total: 0 };
  const names = Object.keys(t.variables);
  if (names.some((n) => !t.variables[n]?.length)) return { list: [t.url], total: 1 };
  let urls: string[] = [t.url];
  let total = 1;
  for (const n of names) {
    const values = t.variables[n]!;
    total *= values.length;
    urls = urls.flatMap((u) => values.map((v) => u.split(`{${n}}`).join(v))).slice(0, max);
  }
  const list = urls.flatMap((u) => {
    const r = checkBase(u);
    return r.ok ? [r.base] : [];
  });
  return { list, total: list.length ? total - (urls.length - list.length) : 0 };
}

/** The part of an index that names its servers. */
type ServersOf = Pick<ApiIndex, "servers"> & Partial<Pick<ApiIndex, "templates">>;

/**
 * `:api add`'s `base` (behaviours 33 and 54, decisions 29 and 47). A base the user gave is held
 * to behaviour 4 and nothing else: it is the user's pick. Otherwise the description's one
 * usable server: its absolute `https` addresses that pass behaviour 4, in checkBase's form, and
 * the addresses its templates name; or, when it names only relative ones or none, that path, or
 * none, on the origin of the description's address. Several, or a template that names an
 * address, are refused with the choices listed, because picking the first (production or
 * sandbox, a region) would send a token where the user did not choose; a template the index
 * keeps no variables of (a path, or one with too many) is listed as it is. Servers that are all
 * absolute and all fail are refused, never replaced by the description's origin, since the
 * description then says its API is elsewhere.
 * @param index  its servers as openapi-index.ts kept them: absolute http(s) addresses, templates
 *   among them, and paths that start with `/`
 * @param spec  the description's address, as checkProposal accepted it
 * @param given  the base the user typed
 * @param options  `fromTab`: the address is the tab's (behaviour 77), so the refusal says to give
 *   the base after a name
 */
export function addBase(
  index: ServersOf,
  spec: string,
  given: string | null = null,
  { fromTab = false }: { fromTab?: boolean } = {},
): { base: string } | { error: string } {
  if (given !== null) {
    const r = checkBase(given);
    return r.ok ? { base: r.base } : { error: r.message };
  }
  const absolute = index.servers.filter((s) => /^https?:\/\//i.test(s));
  const templates = new Map((index.templates ?? []).map((t) => [t.url, t]));
  const origin = new URL(spec).origin;
  const choices = new Set<string>();
  let templated = false;
  let unlisted = 0;
  let failed: string | null = null;
  /** `url`: an absolute server */
  const add = (url: string) => {
    if (!url.includes("{")) {
      const r = checkBase(url);
      if (r.ok) choices.add(r.base);
      else failed ??= r.message;
      return;
    }
    const t = templates.get(url);
    const c = t
      ? templateChoices(t, CHOICES_LISTED + 1)
      : /^https:\/\//i.test(url)
        ? { list: [url], total: 1 }
        : { list: [], total: 0 };
    for (const u of c.list) choices.add(u);
    if (c.list.length) templated = true;
    unlisted += c.total - c.list.length;
  };
  if (absolute.length) {
    for (const s of absolute) add(s);
    if (!choices.size) {
      return {
        error:
          "no server of the description passes the rules for base (https, not a local " +
          `address): ${absolute.slice(0, 3).join(", ")}`,
      };
    }
  } else {
    for (const path of index.servers.length ? index.servers : [""]) add(`${origin}${path}`);
    if (!choices.size) return { error: failed ?? "the description names no server" };
  }
  const list = [...choices];
  if (list.length === 1 && !templated) return { base: list[0]! };
  const rest = list.length + unlisted - Math.min(list.length, CHOICES_LISTED);
  const more = rest > 0 ? `, +${rest} more` : "";
  const where = fromTab
    ? "after a name (:api add <name> <base>)"
    : "after the address (or after the name)";
  return {
    error:
      `the description names several servers: ${list.slice(0, CHOICES_LISTED).join(", ")}` +
      `${more}; give the one you mean ${where}`,
  };
}

/** The labels of a host a name is never taken from (behaviour 33). */
const NOT_A_NAME = new Set(["api", "www"]);

/**
 * `:api add`'s name when the user gives none (behaviour 33): the first label of `base`'s host
 * that is not `api` or `www`, or null when that label is no service name (the user then names
 * it).
 */
export function derivedName(base: string): string | null {
  let host;
  try {
    host = new URL(base).hostname;
  } catch {
    return null;
  }
  const label = host.split(".").find((l) => !NOT_A_NAME.has(l));
  return label !== undefined && NAME.test(label) ? label : null;
}

/** One DNS label, which a template's variable without an `enum` stands for (behaviour 54). */
const DNS_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Whether the origin `origin` fits the server template `t` (behaviour 54, decision 47): its host
 * label by label and its port as the template spells them, each variable replaced by one of its
 * `enum` values or, where it has none, by one DNS label, so that a variable stands for one label
 * at most; and only when the template's own labels hold the whole registrable domain of the
 * host, so that no variable can stand for a domain the service does not own. A variable in the
 * place of the whole host, or of any label of the registrable domain, therefore matches nothing,
 * even with an `enum`, and so does a label with two variables. Label by label and without a
 * regular expression built from the template, so that no template can make the check slow (the
 * review of Delivery 11 measured minutes for eight adjacent variables).
 * @param origin  as `new URL(base).origin` gives it
 * @param registrable  the host's registrable domain (eTLD+1), or null when it has none
 */
function fitsTemplate(
  t: ServerTemplate,
  origin: string,
  registrable: (host: string) => string | null,
) {
  // A proposal's base is https (behaviour 4), so an http template is another origin.
  const m = /^https:\/\/([^/?#]*)$|^https:\/\/([^/?#]*)[/?#]/i.exec(t.url);
  const authority = m?.[1] ?? m?.[2];
  if (authority === undefined || /[@[\]\\%]/.test(authority)) return false;
  const values = (name: string) => (Object.hasOwn(t.variables, name) ? t.variables[name] : null);
  const at = new URL(origin);
  const portMatch = /:(\d+|\{[^{}]*\})$/.exec(authority);
  const portT = portMatch?.[1] ?? "";
  const port = at.port || "443";
  if (portT.startsWith("{")) {
    // A port variable fits only a value its enum names.
    if (!values(portT.slice(1, -1))?.includes(port)) return false;
  } else if ((portT || "443") !== port) return false;
  const templateLabels = authority.slice(0, portMatch ? portMatch.index : undefined).split(".");
  const labels = at.hostname.split(".");
  if (templateLabels.length !== labels.length) return false;
  let fixed = 0;
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i]!;
    const parts = templateLabels[i]!.split(/\{([^{}]*)\}/);
    if (parts.length === 1) {
      // Stryker disable next-line StringLiteral: split always gives a first part
      if ((parts[0] ?? "").toLowerCase() !== label) return false;
      continue;
    }
    if (parts.length !== 3) return false;
    // Stryker disable next-line StringLiteral: three parts: the first is always there
    const head = (parts[0] ?? "").toLowerCase();
    // Stryker disable next-line StringLiteral: three parts: the third is always there
    const tail = (parts[2] ?? "").toLowerCase();
    if (/[{}]/.test(head + tail) || label.length <= head.length + tail.length) return false;
    if (!label.startsWith(head) || !label.endsWith(tail)) return false;
    const value = label.slice(head.length, label.length - tail.length);
    // Stryker disable next-line StringLiteral: three parts: the variable's name is always there
    const allowed = values(parts[1] ?? "");
    if (
      allowed === null || allowed === undefined ? !DNS_LABEL.test(value) : !allowed.includes(value)
    )
      return false;
  }
  // Stryker disable next-line StringLiteral: i stays within templateLabels
  for (let i = templateLabels.length - 1; i >= 0 && !/[{}]/.test(templateLabels[i] ?? ""); i--) {
    fixed++;
  }
  const domain = registrable(at.hostname);
  return domain !== null && domain.split(".").length <= fixed;
}

/**
 * Whether the description names `base`'s origin (behaviour 24): an absolute `servers` address of
 * the description has that origin, or, when it names none (the index keeps only absolute ones,
 * so a relative one counts as none), `spec` itself has. A steered agent that pairs a real
 * description with its own `base` is refused, since the description says where its API is.
 * A `base` may also fit a server template (behaviour 54) when the caller can tell a host's
 * registrable domain (`registrable`, Services.eTLD in the browser); without it no template fits.
 */
export function namesBase(
  index: ServersOf,
  p: Proposal,
  { registrable }: { registrable?: (host: string) => string | null } = {},
) {
  const plain = index.servers.filter((s) => !s.includes("{"));
  const origins = plain.flatMap((s) => {
    try {
      return [new URL(s).origin];
    } catch {
      return [];
    }
  });
  const templates = index.templates ?? [];
  if (!origins.length && !templates.length) return p.specOrigin === p.origin;
  if (origins.includes(p.origin)) return true;
  return !!registrable && templates.some((t) => fitsTemplate(t, p.origin, registrable));
}

/**
 * How a service signs in, as `:api add` read it from the description (behaviour 46): the `auth`,
 * `token_header` and `token_query` a kept file holds, and the words its question shows.
 */
export type SignIn = {
  auth: ApiAuth;
  tokenHeader: string | null;
  tokenQuery: string | null;
  text: string;
};

/**
 * How a kept or tried file signs in, without the question's words; `tokenQuery` left out is none.
 */
export type SignInKeys = Pick<SignIn, "auth" | "tokenHeader"> & { tokenQuery?: string | null };

/** No way of signing in: an agent's proposal always, and a description that names none. */
export const NO_SIGN_IN = Object.freeze({
  auth: "none",
  tokenHeader: null,
  tokenQuery: null,
  text: "no token",
});

/**
 * How the description says to sign in (behaviour 46, decision 38): the first usable scheme of
 * its securitySchemes, headers first (a bearer token, OAuth's and OpenID Connect's access token,
 * which the user pastes, or a key in a header the file's own rule for `token_header` takes), then
 * a key in a query parameter the rule for `token_query` takes, then basic authentication
 * (behaviour 53). The user named the description and reads the result in the question; what it
 * decides is where in a request the token goes, never where the request goes.
 */
export function signInOf(index: Pick<ApiIndex, "schemes">): SignIn {
  // Stryker disable next-line ArrayDeclaration: an entry without a kind is no scheme
  const schemes: readonly Scheme[] = index.schemes ?? [];
  for (const s of schemes) {
    if (s.kind === "bearer" || s.kind === "oauth") {
      return {
        auth: "token",
        tokenHeader: null,
        tokenQuery: null,
        text: "token in Authorization: Bearer",
      };
    }
    if (s.kind === "header" && s.name && !tokenHeaderProblem(s.name)) {
      return {
        auth: "token",
        tokenHeader: s.name,
        tokenQuery: null,
        text: `token in header ${s.name}`,
      };
    }
  }
  const query = schemes.find((s) => s.kind === "query" && !tokenQueryProblem(s.name));
  if (query) {
    return {
      auth: "token",
      tokenHeader: null,
      tokenQuery: query.name,
      text: `token in query parameter ${query.name}`,
    };
  }
  if (schemes.some((s) => s.kind === "basic")) {
    return { auth: "basic", tokenHeader: null, tokenQuery: null, text: "user name and password" };
  }
  // A key in a parameter whose name the file's rule refuses is said, so the user knows why.
  const unusable = schemes.find((s) => s.kind === "query" && s.name);
  if (unusable) {
    return {
      ...NO_SIGN_IN,
      text: `token in query parameter ${unusable.name}, which Vimma cannot send: no token`,
    };
  }
  return { ...NO_SIGN_IN };
}

/** How a proposal's file is written: marked as proposed, and how it signs in. */
type ProposalFileOptions = { proposed?: boolean; signIn?: SignInKeys };

/**
 * The service file a proposal writes (behaviours 24 and 36, decision 27): `spec`, `base`, the
 * `purpose` and `only` the question showed, `write = false` and `proposed = true`, and nothing
 * else. `:api keep` of a service the user added with `:api add` writes it without `proposed`
 * (behaviour 33), since its address came from the user, and with the `auth`, `token_header` and
 * `token_query` its question showed (behaviours 46 and 53).
 */
export function proposalFileText(
  p: ProposalValues,
  { proposed = true, signIn = NO_SIGN_IN }: ProposalFileOptions = {},
) {
  const token = signIn.auth === "token";
  return [
    `spec = ${tomlLiteral(p.spec)}`,
    `base = ${tomlLiteral(p.base)}`,
    ...(p.purpose === null ? [] : [`purpose = ${tomlLiteral(p.purpose)}`]),
    ...(p.only.length ? [`only = [${p.only.map((e) => tomlLiteral(e)).join(", ")}]`] : []),
    ...(signIn.auth === "none" ? [] : [`auth = ${tomlLiteral(signIn.auth)}`]),
    ...(token && signIn.tokenHeader !== null
      ? [`token_header = ${tomlLiteral(signIn.tokenHeader)}`]
      : []),
    ...(token && signIn.tokenHeader === null && (signIn.tokenQuery ?? null) !== null
      ? [`token_query = ${tomlLiteral(signIn.tokenQuery!)}`]
      : []),
    "write = false",
    ...(proposed ? ["proposed = true"] : []),
    "",
  ].join("\n");
}

/**
 * The text of the new file `apis/<name>.toml` for a proposal (behaviours 24 and 27) or a kept
 * try (behaviour 32), or why nothing is written: a file of that name exists (`existing` is not
 * null; Vimma never replaces a file), or the text would not read back as exactly the service
 * proposed, read-only and marked (unmarked for a service the user added, `proposed: false`).
 * The values are checked again here, so that no caller can hand in values checkProposal did not
 * accept. The refusal reaches the agent, so it is in fixed words.
 * A proposal never sets `auth` (behaviour 46): only a service the user added carries one.
 * @param existing  the file's text when one is there, else null
 */
export function proposalFile(
  existing: string | null,
  p: ProposalValues,
  { proposed = true, signIn = NO_SIGN_IN }: ProposalFileOptions = {},
): { text: string } | { error: string } {
  const nothing = "; nothing was written";
  if (proposed && signIn.auth !== "none") return { error: `a proposal never sets auth${nothing}` };
  try {
    const again = checkProposal(
      { ...p, purpose: p.purpose ?? undefined, only: p.only },
      // Stryker disable next-line ArrayDeclaration: the mutant's entry is no name
      { taken: [] },
    );
    if (
      again.spec !== p.spec ||
      // Stryker disable next-line ConditionalExpression: checkProposal keeps base as given
      again.base !== p.base ||
      again.purpose !== p.purpose ||
      JSON.stringify(again.only) !== JSON.stringify(p.only)
    ) {
      // Stryker disable next-line StringLiteral: the catch below replaces the message
      throw new ApiProposeError("changed");
    }
  } catch {
    return { error: `the proposal is not one Vimma checked${nothing}` };
  }
  const fileName = serviceFileName(p.name);
  if (existing !== null) {
    return { error: `${APIS_DIR}/${fileName} exists now${nothing}` };
  }
  const text = proposalFileText(p, { proposed, signIn });
  const read = parseServiceFile(fileName, text);
  const expected = {
    name: p.name,
    file: `${APIS_DIR}/${fileName}`,
    line: 1,
    source: "published",
    site: null,
    spec: p.spec,
    specIsUrl: true,
    base: p.base,
    origin: new URL(p.base).origin,
    auth: signIn.auth,
    tokenHeader: signIn.auth === "token" ? signIn.tokenHeader : null,
    tokenQuery:
      signIn.auth === "token" && signIn.tokenHeader === null ? (signIn.tokenQuery ?? null) : null,
    only: p.only,
    readOps: [],
    write: false,
    maxChars: DEFAULT_MAX_CHARS,
    sites: [],
    proposed,
    purpose: p.purpose,
    enabled: true,
    // A proposal never writes write_allowance (decision 37): the user's file decides.
    writeAllowance: true,
    // A proposal or `:api add` never writes `[headers]`: only the user does (behaviour 52).
    headers: [],
  };
  if (JSON.stringify(read.service) !== JSON.stringify(expected)) {
    return { error: `the service file would not read back as proposed${nothing}` };
  }
  return { text };
}
