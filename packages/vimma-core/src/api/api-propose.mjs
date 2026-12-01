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
import { DEFAULT_MAX_CHARS } from "./api-reply.mjs";
import {
  APIS_DIR,
  checkBase,
  parseServiceFile,
  serviceFileName,
  tokenHeaderProblem,
} from "../config/apis-file.mjs";
import { tomlLiteral } from "../config/toml.mjs";

/** @import { ApiIndex, Scheme } from "./openapi-index.mjs" */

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
 * @param {{ taken: readonly string[] }} options  the services' names in `apis/` now, files with
 *   an error included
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
  return { name, spec: s.base, base: b.base, origin: b.origin, specOrigin: s.origin };
}

/**
 * `:api add`'s description address (behaviour 33): held to a proposal's `spec` rules
 * (Delivery 7), so that what the user typed is downloaded only from a public https address, and
 * the file a keep writes holds it as typed.
 * @param {unknown} spec
 * @returns {{ spec: string, specOrigin: string }}
 * @throws {ApiProposeError}
 */
export function checkAddSpec(spec) {
  const s = address("spec", spec);
  if (s.base === s.origin) {
    throw new ApiProposeError("the address must be the description's own, with a path");
  }
  return { spec: s.base, specOrigin: s.origin };
}

/**
 * What the proposal's question, its notices and its `:mcp log` row show (behaviours 23, 30 and
 * 55): the name, `base` whole and `spec` whole, never cut, `base`'s host, shown in bold, and how
 * long a try lasts, which the hint names: the conversation of Vimma's own agent, or an MCP
 * client's connection.
 * @param {Proposal} p
 * @param {{ lifetime?: "conversation" | "connection" }} [options]
 */
export function proposeWhat(p, { lifetime = "connection" } = {}) {
  return {
    proposal: true,
    name: p.name,
    spec: p.spec,
    base: p.base,
    host: new URL(p.base).host,
    lifetime,
    detail: `${p.name} → ${p.base} · description ${p.spec}`,
  };
}

/**
 * `:api add`'s `base` (behaviour 33, decision 29): the first absolute `https` address of the
 * description's `servers` that passes behaviour 4, in checkBase's form; or, when the description
 * names only a relative one or none, that path, or none, on the origin of the description's
 * address. Servers that are all absolute and all fail are refused, never replaced by the
 * description's origin, since the description then says its API is elsewhere.
 * @param {Pick<ApiIndex, "servers">} index  its servers as openapi-index.mjs kept them: absolute
 *   http(s) addresses and paths that start with `/`
 * @param {string} spec  the description's address, as checkProposal accepted it
 * @returns {{ base: string } | { error: string }}
 */
export function addBase(index, spec) {
  const absolute = index.servers.filter((s) => /^https?:\/\//i.test(s));
  for (const s of absolute) {
    const r = checkBase(s);
    if (r.ok) return { base: r.base };
  }
  if (absolute.length) {
    return {
      error:
        "no server of the description passes the rules for base (https, not a local address): " +
        absolute.slice(0, 3).join(", "),
    };
  }
  const relative = index.servers.find((s) => s.startsWith("/")) ?? "";
  const r = checkBase(`${new URL(spec).origin}${relative}`);
  return r.ok ? { base: r.base } : { error: r.message };
}

/** The labels of a host a name is never taken from (behaviour 33). */
const NOT_A_NAME = new Set(["api", "www"]);

/**
 * `:api add`'s name when the user gives none (behaviour 33): the first label of `base`'s host
 * that is not `api` or `www`, or null when that label is no service name (the user then names
 * it).
 * @param {string} base
 * @returns {string | null}
 */
export function derivedName(base) {
  let host;
  try {
    host = new URL(base).hostname;
  } catch {
    return null;
  }
  const label = host.split(".").find((l) => !NOT_A_NAME.has(l));
  return label !== undefined && NAME.test(label) ? label : null;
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
 * How a service signs in, as `:api add` read it from the description (behaviour 46): the `auth`
 * and `token_header` a kept file holds, and the words its question shows.
 * @typedef {{ auth: "none" | "token", tokenHeader: string | null, text: string }} SignIn
 */

/** No way of signing in: an agent's proposal always, and a description that names none. */
export const NO_SIGN_IN = Object.freeze({
  auth: /** @type {const} */ ("none"),
  tokenHeader: null,
  text: "no token",
});

/**
 * How the description says to sign in (behaviour 46, decision 38): the first usable scheme of
 * its securitySchemes, headers first (a bearer token, OAuth's and OpenID Connect's access token,
 * which the user pastes, or a key in a header the file's own rule for `token_header` takes), then
 * a key in a query parameter, then basic authentication. A query parameter and basic
 * authentication are said, but a kept file cannot hold them until behaviour 53 is built, so they
 * give no token. The user named the description and reads the result in the question; what it
 * decides is where in a request the token goes, never where the request goes.
 * @param {Pick<ApiIndex, "schemes">} index
 * @returns {SignIn}
 */
export function signInOf(index) {
  const schemes = /** @type {readonly Scheme[]} */ (index.schemes ?? []);
  for (const s of schemes) {
    if (s.kind === "bearer" || s.kind === "oauth") {
      return { auth: "token", tokenHeader: null, text: "token in Authorization: Bearer" };
    }
    if (s.kind === "header" && s.name && !tokenHeaderProblem(s.name)) {
      return { auth: "token", tokenHeader: s.name, text: `token in header ${s.name}` };
    }
  }
  const later = "which Vimma does not send yet: no token";
  const query = schemes.find((s) => s.kind === "query" && s.name);
  if (query) return { ...NO_SIGN_IN, text: `token in query parameter ${query.name}, ${later}` };
  if (schemes.some((s) => s.kind === "basic")) {
    return { ...NO_SIGN_IN, text: `user name and password, ${later}` };
  }
  return { ...NO_SIGN_IN };
}

/**
 * The service file a proposal writes (behaviour 24, decision 27): `spec`, `base`, `write = false`
 * and `proposed = true`, and nothing else. `:api keep` of a service the user added with
 * `:api add` writes it without `proposed` (behaviour 33), since its address came from the user,
 * and with the `auth` and `token_header` its question showed (behaviour 46).
 * @param {Pick<Proposal, "name" | "spec" | "base">} p
 * @param {{ proposed?: boolean, signIn?: Pick<SignIn, "auth" | "tokenHeader"> }} [options]
 */
export function proposalFileText(p, { proposed = true, signIn = NO_SIGN_IN } = {}) {
  return [
    `spec = ${tomlLiteral(p.spec)}`,
    `base = ${tomlLiteral(p.base)}`,
    ...(signIn.auth === "token" ? ['auth = "token"'] : []),
    ...(signIn.auth === "token" && signIn.tokenHeader !== null
      ? [`token_header = ${tomlLiteral(signIn.tokenHeader)}`]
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
 * @param {string | null} existing  the file's text when one is there, else null
 * @param {Pick<Proposal, "name" | "spec" | "base">} p
 * @param {{ proposed?: boolean, signIn?: Pick<SignIn, "auth" | "tokenHeader"> }} [options]
 * @returns {{ text: string } | { error: string }}
 */
export function proposalFile(existing, p, { proposed = true, signIn = NO_SIGN_IN } = {}) {
  const nothing = "; nothing was written";
  if (proposed && signIn.auth !== "none") return { error: `a proposal never sets auth${nothing}` };
  try {
    const again = checkProposal(p, { taken: [] });
    if (again.spec !== p.spec || again.base !== p.base) throw new ApiProposeError("changed");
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
    spec: p.spec,
    specIsUrl: true,
    base: p.base,
    origin: new URL(p.base).origin,
    auth: signIn.auth,
    tokenHeader: signIn.auth === "token" ? signIn.tokenHeader : null,
    only: [],
    readOps: [],
    write: false,
    maxChars: DEFAULT_MAX_CHARS,
    sites: [],
    proposed,
    purpose: null,
    enabled: true,
  };
  if (JSON.stringify(read.service) !== JSON.stringify(expected)) {
    return { error: `the service file would not read back as proposed${nothing}` };
  }
  return { text };
}
