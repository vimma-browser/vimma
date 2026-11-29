/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure part of `agent-api-propose` (docs/specs/agent-apis.md, behaviours 22 to 24, decision
 * 21, "A service entry made by an agent"): an agent's name, `spec` and `base` checked to a fixed
 * shape before anything is asked, what the question shows, whether the description names
 * `base`'s origin, and the five lines appended to apis.toml.
 *
 * The three values come from an agent a page may have steered, so they are the one text of an
 * agent's that reaches a configuration file (docs/security/08-config-toml.md F1). Each is held to
 * a form with nothing to escape or reinterpret (a name of `a`-`z`, `0`-`9` and `-`; two https
 * addresses that pass behaviour 4 and are written as checkBase writes them), and the entry is
 * written only when the file reads back with it as exactly that read-only, proposed service and
 * with every other entry as it was. Pure: ApiHost downloads, ConfigHost writes.
 */
import { DEFAULT_MAX_CHARS } from "./api-reply.mjs";
import { APIS_FILE, checkBase, parseApisFile } from "../config/apis-file.mjs";
import { tomlLiteral } from "../config/toml.mjs";

/** @import { ApiIndex } from "./openapi-index.mjs" */
/** @import { ApiService } from "../config/apis-file.mjs" */

/** Proposals of one connection in any minute (behaviour 22). */
export const PROPOSE_RATE = Object.freeze({ max: 3, ms: 60_000 });
/** Proposals one connection may make in all (behaviour 22). */
export const PROPOSALS_PER_CONNECTION = 10;

/**
 * The longest `spec` or `base` a proposal takes: the question shows both whole, and two
 * addresses of apis.toml's 2,048 would push the name out of a small window's view. Real
 * descriptions' addresses are far shorter (GitHub's is 129 characters).
 */
export const MAX_PROPOSED_ADDRESS = 256;

/** A service's name (apis-file.mjs, NAME; behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A proposal refused before anything is asked, with a message for the agent. */
export class ApiProposeError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = "ApiProposeError";
  }
}

/**
 * A proposal as checkProposal accepted it: the three values as the agent gave them, which are
 * also their one written form, and the origins the description check compares.
 * @typedef {{ name: string, spec: string, base: string, origin: string, specOrigin: string }} Proposal
 */

/**
 * An address of a proposal (behaviours 4 and 22): `spec` is held to `base`'s rules, so that a
 * steered agent can neither make Vimma download from the local network nor write an address the
 * URL parser would read as another; and it must be written as checkBase writes it, so that what
 * the question shows is what the file holds.
 * @param {"spec" | "base"} key @param {unknown} raw
 */
function address(key, raw) {
  if (typeof raw === "string" && raw.length > MAX_PROPOSED_ADDRESS) {
    throw new ApiProposeError(`${key} must be at most ${MAX_PROPOSED_ADDRESS} characters`);
  }
  const r = checkBase(raw);
  if (!r.ok) throw new ApiProposeError(r.message.replace(/^base /, `${key} `));
  if (r.base !== raw) throw new ApiProposeError(`${key} must be written as ${r.base}`);
  return r;
}

/**
 * The three values of a proposal, checked (behaviour 22): a name of a-z, 0-9 and - not in
 * `taken`, and `spec` and `base` that pass behaviour 4, each in its one written form.
 * @param {{ name: unknown, spec: unknown, base: unknown }} given
 * @param {{ taken: readonly string[] }} options  the names in apis.toml now
 * @returns {Proposal}
 * @throws {ApiProposeError}
 */
export function checkProposal({ name, spec, base }, { taken }) {
  if (typeof name !== "string" || !NAME.test(name)) {
    throw new ApiProposeError(
      "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    );
  }
  if (taken.includes(name)) {
    throw new ApiProposeError(
      `${APIS_FILE} already has a service named ${name}: propose another name, or use that one ` +
        "(vimma_api_find)",
    );
  }
  const s = address("spec", spec);
  // A description is a file: an origin alone is no description's address, and apis.toml would
  // read it back with a slash added.
  if (s.base === s.origin) {
    throw new ApiProposeError("spec must be the description's own address, with a path");
  }
  const b = address("base", base);
  return { name, spec: s.base, base: b.base, origin: b.origin, specOrigin: s.origin };
}

/**
 * What the proposal's question, its notices and its `:mcp log` row show (behaviour 23): the
 * name, `base` whole and `spec` whole, never cut, and `base`'s host, shown in bold.
 * @param {Proposal} p
 */
export function proposeWhat(p) {
  return {
    proposal: true,
    name: p.name,
    spec: p.spec,
    base: p.base,
    host: new URL(p.base).host,
    detail: `${p.name} → ${p.base} · description ${p.spec}`,
  };
}

/**
 * Whether the description names `base`'s origin (behaviour 24): an absolute `servers` address of
 * the description has that origin, or, when it names none (the index keeps only absolute ones,
 * so a relative one counts as none), `spec` itself has. A steered agent that pairs a real
 * description with its own `base` is refused, since the description says where its API is.
 * @param {Pick<ApiIndex, "servers">} index @param {Proposal} p
 */
export function namesBase(index, p) {
  const origins = index.servers.flatMap((s) => {
    try {
      return [new URL(s).origin];
    } catch {
      return [];
    }
  });
  return origins.length ? origins.includes(p.origin) : p.specOrigin === p.origin;
}

/**
 * The entry a proposal appends (behaviour 24): five lines and nothing else. The name is a bare
 * key, and both addresses TOML strings serialised here, though checkProposal left nothing in them
 * to escape.
 * @param {Pick<Proposal, "name" | "spec" | "base">} p
 */
export function proposalEntry(p) {
  return [
    `[api.${p.name}]`,
    `spec = ${tomlLiteral(p.spec)}`,
    `base = ${tomlLiteral(p.base)}`,
    "write = false",
    "proposed = true",
    "",
  ].join("\n");
}

/** A service as compared across a write: every key but its line. @param {ApiService} s */
const withoutLine = (s) => JSON.stringify({ ...s, line: 0 });

/**
 * apis.toml's text with the proposal's entry appended (behaviour 24), or why nothing is written:
 * the file has an error, already has the name, or would not read back with the entry as exactly
 * the service proposed, read-only and marked, and every other entry as it was. `text` is null
 * when the file does not exist; the text before is kept byte for byte. The proposal is checked
 * again here, so that no caller can hand in values checkProposal did not accept. The refusal
 * reaches the agent, so it is in fixed words: never the parser's message, which can quote the
 * user's file.
 * @param {string | null} text
 * @param {Pick<Proposal, "name" | "spec" | "base">} p
 * @returns {{ text: string } | { error: string }}
 */
export function appendProposal(text, p) {
  const nothing = "; nothing was written";
  try {
    const again = checkProposal(p, { taken: [] });
    if (again.spec !== p.spec || again.base !== p.base) throw new ApiProposeError("changed");
  } catch {
    return { error: `the proposal is not one Vimma checked${nothing}` };
  }
  const now = parseApisFile(text ?? "");
  if (!now.services) {
    const e = now.errors[0];
    const at = e?.line ? ` at line ${e.line}` : "";
    return { error: `${APIS_FILE} has an error${at}${nothing}` };
  }
  if (now.services.some((s) => s.name === p.name)) {
    return { error: `${APIS_FILE} has a service named ${p.name} now${nothing}` };
  }
  const before = text ?? "";
  const gap = before === "" ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const next = `${before}${gap}${proposalEntry(p)}`;
  const read = parseApisFile(next);
  if (!read.services) {
    return { error: `${APIS_FILE} would not read with the entry${nothing}` };
  }
  const added = read.services.filter((s) => s.name === p.name);
  const others = read.services.filter((s) => s.name !== p.name).map(withoutLine);
  const expected = {
    name: p.name,
    line: added[0]?.line ?? 0,
    spec: p.spec,
    specIsUrl: true,
    base: p.base,
    origin: new URL(p.base).origin,
    auth: "none",
    tokenHeader: null,
    only: [],
    readOps: [],
    write: false,
    maxChars: DEFAULT_MAX_CHARS,
    sites: [],
    proposed: true,
  };
  if (
    added.length !== 1 ||
    JSON.stringify(added[0]) !== JSON.stringify(expected) ||
    JSON.stringify(others) !== JSON.stringify(now.services.map(withoutLine))
  ) {
    return { error: `${APIS_FILE} would not read back with the entry as proposed${nothing}` };
  }
  return { text: next };
}
