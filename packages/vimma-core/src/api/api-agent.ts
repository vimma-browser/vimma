/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure part of the agent commands `agent-api-find` and `agent-api-call`
 * (docs/specs/agent-apis.md, behaviours 9 to 15 and 19, decisions 8 and 14): the services list,
 * a find's result, what the question and `:mcp log` show, and a call's result or tool error by
 * what the network answered (services/api-net.mts). ctl/agent-api-commands.mts asks the gate and
 * sends; nothing here reaches the network.
 *
 * Everything that came from the network, the description's summaries and signatures, a reply's
 * body, its next page's address and a redirect's target, goes back inside the untrusted-content
 * delimiters (M7); what stays outside them is Vimma's own words, the service files' values and numbers.
 */
import { wrapUntrusted } from "../agent/agent.ts";
import { nfkc } from "../text/strings.ts";
import {
  ApiReplyError,
  MAX_REPLY_BYTES,
  readsAsJson,
  replyCap,
  scrubToken,
  savePage,
  shapeReply,
  shownKeys,
} from "./api-reply.ts";
import { nextTarget } from "./api-pages.ts";
import { addressForAgent } from "./api-request.ts";
import { formatBytes } from "../agent/agent-downloads.ts";
import { findOperations, operationSignature, selectOperations } from "./openapi-index.ts";
import { truncate } from "../ui/statusbar.ts";
import { derivedReads, derivedText, withoutDerivedFields } from "./recorded-derive.ts";
import { notCoveredText } from "./recorded-uncovered.ts";

import type { ApiRequest } from "./api-request.ts";
import type { ApiIndex } from "./openapi-index.ts";
import type { ApiService } from "../config/apis-file.ts";
import type { NotCovered } from "./recorded-uncovered.ts";
import type { SavedPage, Secrets } from "./api-reply.ts";
import type { FetchedPage } from "./api-pages.ts";

/** How a write whose reply did not come is reported (decision 44). */
export const OUTCOME_UNKNOWN = "outcome unknown";
const MAY_BE_MADE =
  "and the service may have made the change: check with a read whether it did before you send " +
  "this write again";

/** The longest a call waits for its reply (behaviour 14). */
export const CALL_TIMEOUT_MS = 30_000;
/** The longest next-page address a result carries. */
const MAX_NEXT_CHARS = 2048;
/** A Retry-After value as the result passes it on: seconds, or an HTTP date. */
const RETRY_AFTER = /^(?:\d{1,7}|[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT)$/;

/** recordedFindResult's scope. */
export type RecordedFindScope = {
  only: readonly string[] | null;
  readOps?: readonly string[];
  notCovered?: NotCovered | null;
  stale?: readonly string[];
};

/** callWhat's options. */
export type CallWhatOptions = {
  token?: boolean;
  proposed?: string;
  session?: string;
  age?: string | null;
  signIn?: "conversation" | "workspace";
};

/** signInAskDue's state. */
export type SignInState = {
  conversation: boolean;
  tried: boolean;
  ownCookie: boolean;
  workspaceCookie: boolean;
};

/** A write's body as its question shows it (writeFields). */
export type WriteFields = { fields: { name: string; value: string }[]; more: number };

/** What the network answered a call (services/api-net.mts), as callResult reads it. */
export type CallNet = {
  kind: string;
  status?: number;
  location?: string;
  contentType?: string;
  bytes?: Uint8Array;
  retryAfter?: string;
  link?: string;
  maxBytes?: number;
  ms?: number;
  pref?: string;
  unsent?: boolean;
};

/** How callResult shapes a reply. */
export type CallShape = {
  fields?: unknown;
  maxChars?: number;
  serviceMax?: number;
  cap?: number;
  token?: Secrets;
  omit?: readonly string[];
  recorded?: boolean;
};

/** callResult's result. */
export type CallReply = {
  header: string;
  body: string;
  status: number;
  next?: string;
  retryAfter?: string;
  problem?: string;
  save?: undefined;
  page?: undefined;
};

/** callSave's result for a reply to save. */
export type SavedReply = {
  status: number;
  page: FetchedPage<SavedPage>;
  header?: undefined;
  body?: undefined;
  next?: undefined;
  retryAfter?: undefined;
  problem?: undefined;
};

/** What savedLine says of a saved reply. */
export type Saved = {
  name: string;
  rows: number | null;
  lines: number;
  bytes: number;
  dir: string;
  columns: readonly string[] | null;
  pages?: number;
  remain?: string;
};

/** A find or a call that cannot be answered, with a message for the agent. */
export class ApiAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiAgentError";
  }
}

const hostOf = (base: string) => new URL(base).host;

/**
 * One row of `vimma_api_find`'s list (behaviour 9): a published service's, or a recorded service's
 * or a seen list's with the markers of recorded-apis behaviours 15 and 44 (I13).
 */
export type FindRow = {
  name: string;
  host: string;
  auth: string;
  token: boolean;
  operations: number | null;
  proposed: boolean;
  tried?: boolean;
  left_out?: number;
  recorded?: boolean;
  approved?: boolean;
  stale?: number;
  sign_in?: "workspace" | "conversation" | "shared";
};
/**
 * What `vimma_api_find` with a service returns: its operation lines or one signature, a seen list's
 * marked `approved: false` (recorded-apis behaviour 15).
 */
export type FindOutcome =
  | {
      service: string;
      operations: string;
      count: number;
      approved?: boolean;
      signature?: undefined;
    }
  | {
      service: string;
      signature: string;
      approved?: boolean;
      operations?: undefined;
      count?: undefined;
    };

/**
 * One service as `vimma_api_find` with no arguments lists it (behaviour 9): its name, the host
 * of its base, whether it has a token (never the token) and its operations once indexed.
 * @param operations  after `only`; null before the description was indexed
 * @param token  whether a token is stored for the origin of its base
 * @param options  a service tried in memory
 *   (behaviours 31 and 55): marked tried, and not proposed, since no file of it carries the marker
 *   yet; `leftOut`: operations left out for their servers (behaviour 54), said only when some were
 */
export function serviceRow(
  service: Pick<ApiService, "name" | "base" | "auth" | "proposed">,
  operations: number | null,
  token = false,
  { tried = false, leftOut = 0 }: { tried?: boolean; leftOut?: number } = {},
): FindRow {
  return {
    name: service.name,
    host: hostOf(service.base),
    // The agent needs only whether the service signs in with the user's credential: basic
    // authentication reads as a token, so that the protocol's two values hold (behaviour 53).
    auth: service.auth === "none" ? "none" : "token",
    token,
    operations,
    proposed: tried ? false : service.proposed,
    ...(tried ? { tried: true } : {}),
    ...(leftOut > 0 ? { left_out: leftOut } : {}),
  };
}

/**
 * The services whose `sites` hold the host of a page an agent's page tool returned, not yet
 * named on this connection (behaviour 21, decision 23): the result says once per service and
 * connection that its API is set up. The host must equal a `sites` entry (which apis-file.ts
 * keeps as lower-case host names); a subdomain is another site.
 * @param url  the page's address
 * @param told  the services this connection was told of; updated
 */
export function siteServices(
  services: readonly Pick<ApiService, "name" | "sites">[],
  url: string,
  told: Set<string>,
): string[] {
  let host;
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return [];
    host = u.hostname.toLowerCase().replace(/\.$/, "");
  } /* Stryker disable next-line BlockStatement: no service's site is undefined */ catch {
    return [];
  }
  const names = services
    .filter((s) => !told.has(s.name) && s.sites.includes(host))
    .map((s) => s.name);
  for (const n of names) told.add(n);
  return names;
}

/**
 * A find's result (behaviour 10): at most 8 operation lines, or one operation's signature, inside
 * the delimiters.
 * @param index  the service's whole index; `only` is applied here
 * @throws {ApiAgentError}
 */
export function findResult(
  service: Pick<ApiService, "name" | "only" | "readOps">,
  index: ApiIndex,
  { query, operation }: { query?: string; operation?: string },
): FindOutcome {
  const kept = selectOperations(index, service.only);
  const readOps = service.readOps;
  if (operation !== undefined) {
    const signature = operationSignature(kept, operation, { readOps });
    if (signature === null) {
      throw new ApiAgentError(
        `${service.name} has no operation "${operation}": call vimma_api_find with a query, or ` +
          "use the service's pages",
      );
    }
    return { service: service.name, signature: wrapUntrusted(signature) };
  }
  const lines = findOperations(kept, query ?? "", { readOps });
  if (!lines.length) {
    throw new ApiAgentError(
      `no operation of ${service.name} matches those words: try other words, or use the ` +
        "service's pages",
    );
  }
  return {
    service: service.name,
    operations: wrapUntrusted(lines.join("\n")),
    count: lines.length,
  };
}

/** The words that end the line of a seen operation outside `only` (recorded-apis I13). */
const NOT_APPROVED_MARK = "  not approved";

/**
 * The words that end the line of a stale operation (recorded-apis behaviour 29): what the agent
 * does now, and what ends the mark, which only the user can do.
 */
const staleMark = (name: string) =>
  `  stale: use the site's pages until the user records ${name} again`;

/**
 * Whose sign-in a recorded service's calls use for this caller, as `vimma_api_find`'s row and a
 * proposal's result say it (docs/specs/recorded-apis.md behaviour 44): `workspace`, the agent
 * workspace's, which is an MCP agent's own; `conversation`, a conversation's own; `shared`, the
 * agent workspace's for a conversation whose file says `shared_sign_in = true`, which that
 * conversation's own pages do not have. The words, not the line's name: no result names
 * `shared_sign_in` (behaviour 44).
 */
export function signInWord(
  service: Pick<ApiService, "sharedSignIn">,
  { conversation }: { conversation: boolean },
): "workspace" | "conversation" | "shared" {
  if (!conversation) return "workspace";
  return signInContainer(service, { conversation }) === "workspace" ? "shared" : "conversation";
}

/**
 * A recorded service, or a seen list, as `vimma_api_find` with no arguments lists it (recorded-apis
 * behaviours 15 and 44, gap G4, I13): its site as the host, no token (its calls carry a
 * container's cookies), marked recorded, `approved: false` for a seen list nobody approved yet,
 * and whose sign-in this caller's calls use.
 * @param operations  after `only`; a seen list's every operation
 */
export function recordedRow(
  { name, site }: { name: string; site: string },
  operations: number | null,
  options: {
    signIn: "workspace" | "conversation" | "shared";
    approved?: boolean;
    tried?: boolean;
    proposed?: boolean;
  },
): FindRow {
  const { signIn, approved = true, tried = false, proposed = false } = options;
  return {
    name,
    host: site,
    auth: "none",
    token: false,
    operations,
    proposed: tried ? false : proposed,
    ...(tried ? { tried: true } : {}),
    recorded: true,
    ...(approved ? {} : { approved: false }),
    sign_in: signIn,
  };
}

/**
 * A find of a recorded service or a seen list (recorded-apis behaviours 15 and 22, I13): every
 * seen operation of the description, so that an agent can propose the ones its task needs, best
 * first as agent-apis behaviour 10 ranks them, inside the untrusted-content delimiters (M7). A
 * seen list nobody approved (`only` null) is marked `approved: false`; in a service in force,
 * the line of an operation outside `only` ends in two spaces and `not approved` (ids and paths
 * hold no space, so a site cannot forge the mark).
 * The operation lines' head is what the recording did not cover (behaviour 69), inside the
 * delimiters too, since it names hosts a page chose; a host name holds no space, so it cannot
 * forge an operation's line.
 * A stale operation's line ends in `stale:` and the next step (behaviour 29), after any `not
 * approved`, so that an agent uses the site's pages at once instead of a call Vimma refuses.
 * @param index  the description's whole index (recordedIndex)
 * @param scope  `notCovered`: the description's; `stale`: the ids marked stale under it
 * @throws {ApiAgentError}
 */
export function recordedFindResult(
  name: string,
  index: ApiIndex,
  { query, operation }: { query?: string; operation?: string },
  { only, readOps = [], notCovered = null, stale = [] }: RecordedFindScope,
): FindOutcome {
  const approved = only === null ? null : new Set(only);
  const staleIds = new Set(stale);
  const marked = (line: string) => {
    const id = line.slice(0, line.indexOf("  "));
    const notApproved = approved && !approved.has(id) ? NOT_APPROVED_MARK : "";
    return `${line}${notApproved}${staleIds.has(id) ? staleMark(name) : ""}`;
  };
  const seen: { approved?: false } = only === null ? { approved: false } : {};
  if (operation !== undefined) {
    const signature = operationSignature(index, operation, { readOps });
    if (signature === null) {
      throw new ApiAgentError(
        `${name} has no operation "${operation}": call vimma_api_find with a query, or use the ` +
          "site's pages",
      );
    }
    const parts = signature.split("\n");
    // Stryker disable next-line StringLiteral: a split gives at least one part
    const [head = "", ...rest] = parts;
    return {
      service: name,
      signature: wrapUntrusted([marked(head), ...rest].join("\n")),
      ...seen,
    };
  }
  const lines = findOperations(index, query ?? "", { readOps }).map(marked);
  if (!lines.length) {
    throw new ApiAgentError(
      `no operation of ${name} matches those words: try other words, or use the site's pages`,
    );
  }
  const uncovered = notCoveredText(notCovered);
  return {
    service: name,
    operations: wrapUntrusted([...(uncovered ? [uncovered] : []), ...lines].join("\n")),
    count: lines.length,
    ...seen,
  };
}

/** What a find's question, notice and `:mcp log` row show (behaviour 15). */
export function findWhat({
  service,
  query,
  operation,
}: {
  service?: string;
  query?: string;
  operation?: string;
}) {
  if (service === undefined) return { detail: "the list of APIs" };
  if (operation !== undefined) return { service, operation, detail: `${service} ${operation}` };
  return { service, query, detail: `${service} "${query ?? ""}"` };
}

/**
 * How a write's question names the reads Vimma makes for its derived values (recorded-apis
 * behaviour 27): `with a token from get-session`, or `with tokens from a, b`.
 */
export function tokenFromText(ids: readonly string[]) {
  return ids.length === 1 ? `with a token from ${ids[0]}` : `with tokens from ${ids.join(", ")}`;
}

/**
 * How a write's question names the reads its fetched parameters came from (recorded-apis
 * behaviour 63): `with p1 from get-cart`, or `with p1 from get-cart, storeId from get-store`.
 * @param pairs  each parameter's name and read's id
 */
export function fetchedFromText(pairs: readonly (readonly [string, string])[]) {
  return `with ${pairs.map(([name, id]) => `${name} from ${id}`).join(", ")}`;
}

/**
 * What `:mcp log` shows of the read Vimma makes for a derived value (recorded-apis behaviour 27,
 * decision 12): Vimma's own, for the write `forId`, which the agent neither chose nor sees.
 * @param request  the source read's
 */
export function derivedReadWhat(request: Readonly<ApiRequest>, forId: string) {
  return {
    service: request.service,
    method: request.method,
    url: request.url,
    host: new URL(request.url).host,
    own: true,
    detail:
      `${request.service} ${request.method} ${request.url} · Vimma's own read, for a value ` +
      `${forId} sends`,
  };
}

/**
 * What a call's question, notice and `:mcp log` row show (behaviours 15, 16 and 19): the
 * service, the method and the whole address, as sent, and whether the user's token goes with it.
 * An entry an agent proposed (behaviour 25) is named as proposed, with its base whole.
 * A call of a recorded service goes with the sign-in of the call's container on its site, which
 * every question of the call names (docs/specs/recorded-apis.md behaviours 25 and 43), with the
 * age warning of a description 30 days old or more (behaviour 31).
 * @param options  token: the service's token is
 *   attached; proposed: the base of an entry marked `proposed = true`; session: the site of a
 *   recorded service, whose cookies go with the call; age: recorded-caps.ts ageWarning's text,
 *   said only with `session`; signIn: whose sign-in that is, by the call's container
 *   (signInContainer): a conversation's own, or the agent workspace's (the default)
 */
export function callWhat(
  request: Readonly<ApiRequest>,
  { token = false, proposed, session, age, signIn }: CallWhatOptions = {},
) {
  const head = {
    service: request.service,
    method: request.method,
    url: request.url,
    host: new URL(request.url).host,
    ...(token ? { token: true } : {}),
    ...(proposed === undefined ? {} : { proposed: true, base: proposed }),
    ...(session === undefined
      ? {}
      : { session, signIn: signIn ?? "workspace", ...(age ? { age } : {}) }),
    // recorded-apis behaviours 61 and 63: the address as an agent is told it, which a line of a
    // conversation's record is written from, since a model reads those lines later.
    ...(request.recorded?.agentUrl ? { agentUrl: request.recorded.agentUrl } : {}),
  };
  // The log row says so too: the marker is what the user checks the entry by.
  const named = proposed === undefined ? request.service : `${request.service} (proposed)`;
  if (!request.read) {
    // Behaviours 17 and 19: a write's question and its log row show each top-level field of the
    // body that its yes sends, so that the user answers for the values, not only the address.
    // A recorded GraphQL write shows its name and its variables instead, wherever they are sent,
    // since the body's operationName, variables and extensions are Vimma's own wrapping
    // (recorded-apis behaviour 26).
    const graphql = request.recorded?.graphql;
    const variables = graphql ? graphqlVariables(request) : null;
    const write = variables ? entryFields(Object.entries(variables)) : writeFields(request);
    // Every field is shown, so that none goes out unseen behind a count (Delivery 6's review).
    if (write.more) {
      const n = write.fields.length + write.more;
      throw new ApiAgentError(
        (!variables && listOf(parsedBody(request.body))
          ? "a write's question shows every field of each element of a list body, and this " +
            `body has ${n}, more than ${WRITE_FIELDS}: `
          : `a write's question shows every top-level field of its body, and this body has ` +
            `${n} top-level fields, more than ${WRITE_FIELDS}: `) +
          "send fewer, or use the service's pages",
      );
    }
    const shown = write.fields.map((f) => `${f.name} ${f.value}`);
    // Behaviour 56, decision 49: a long body is said on the question, which cuts its values;
    // for GraphQL, the variables as JSON, which is what the agent wrote.
    const chars = variables ? JSON.stringify(variables).length : (request.body?.length ?? 0);
    const long = chars > LONG_BODY_CHARS ? { long: chars } : {};
    // Behaviour 52: the question says that headers go with it; `:mcp request` shows them.
    const headers = request.headers?.length ? { headers: request.headers.length } : {};
    // recorded-apis behaviour 27: the reads Vimma makes after the yes for the values it derives,
    // so that the question says everything the yes sends.
    const reads = derivedReads(request.recorded?.derived ?? []);
    // Behaviour 63: the reads its fetched parameters came from, which the yes made already; a
    // value from a cookie is shown in its place and needs no read.
    const pairs = (request.recorded?.fetched ?? []).flatMap<[string, string]>((f) =>
      "operation" in f.from ? [[f.name, f.from.operation]] : [],
    );
    const derived = {
      ...(reads.length ? { derived: reads } : {}),
      ...(pairs.length ? { fetched: pairs } : {}),
    };
    const fromReads =
      (pairs.length ? ` · ${fetchedFromText(pairs)}` : "") +
      (reads.length ? ` · ${tokenFromText(reads)}` : "");
    if (graphql) {
      const unknown = graphql.type === "unknown";
      return {
        ...head,
        write: {
          ...write,
          graphql: graphql.name,
          ...(unknown ? { unknown: true } : {}),
          ...long,
          ...headers,
          ...derived,
        },
        detail:
          `${named} ${request.method} ${request.url}  ${graphql.name}  ` +
          `${shown.join(", ") || "no variables"}${fromReads}` +
          `${unknown ? ` · ${UNKNOWN_TYPE}` : ""}`,
      };
    }
    return {
      ...head,
      write: { ...write, ...long, ...headers, ...derived },
      detail:
        `${named} ${request.method} ${request.url}  ${shown.join(", ") || "no body"}` + fromReads,
    };
  }
  if (request.body === null)
    return { ...head, detail: `${named} ${request.method} ${request.url}` };
  // A read that read_ops names may carry a body the agent wrote (a search's text): the question
  // and the log say what it holds, since the yes sends it.
  const body = `${bodyFields(request)} (${fmt(request.body.length)} characters)`;
  return {
    ...head,
    body,
    detail: `${named} ${request.method} ${request.url}  body ${body}`,
  };
}

/**
 * How the gate asks a call (behaviours 15 to 17 and 25), as ctl/agent-api-commands.mts passes it to
 * AgentGate.request: a write every time, under any grant (`always`, a checkpoint); the first read
 * of a token service, or of an entry an agent proposed on a connection other than the one whose
 * proposal wrote it, under a grant too until `a` covers that service at the origin of its base
 * for the rest of the grant (`covered`, `grants`); any other read as every agent command is.
 * One key covers both, so a proposed token service asks once. The key holds whether the service
 * signs in, so that a cover given before `:api token` set `auth = "token"` in place never covers
 * the first read with the user's token (behaviours 16 and 45).
 * A recorded service's read is asked as every agent command is, its first on a connection too
 * (docs/specs/recorded-apis.md behaviour 25, decision 26): it carries only the cookies of the
 * call's container, which the same grant lets the caller's pages use, and the sign-in is named in
 * the questions that remain. Only a file with a hand-written `proposed = true` keeps agent-apis
 * behaviour 25's first-call question; its key names the sign-in, so no cover of a published
 * service of the same name and origin covers it.
 * @param service  `source` and `site`: apis-file's; either marks a recorded service
 * @param options  this connection's proposal wrote the entry
 */
export function callAsk(
  service: Pick<ApiService, "name" | "origin" | "auth" | "proposed"> & {
    source?: string;
    site?: string | null;
  },
  request: Pick<ApiRequest, "read">,
  { proposedHere }: { proposedHere: boolean },
): { always?: true; covered?: string; grants?: true } {
  if (!request.read) return { always: true };
  // A tried service may be built in memory without a file's `source`; its `site` says it too.
  if (service.source === "recorded" || service.site) {
    return service.proposed && !proposedHere
      ? { always: true, covered: `api:${service.name}:${service.origin}:session`, grants: true }
      : {};
  }
  if (service.auth !== "none" || (service.proposed && !proposedHere)) {
    return {
      always: true,
      covered: `api:${service.name}:${service.origin}:${service.auth}`,
      grants: true,
    };
  }
  return {};
}

/**
 * The cover of `service`'s reads with the user's token that the start question names, or null
 * for a service whose first read asks no such question by its token (docs/specs/agent-one-question.md
 * behaviour 2, decision 2): one without a token, a recorded one and a proposed entry.
 */
export function startCover(
  service: Pick<ApiService, "name" | "origin" | "auth" | "proposed"> & {
    source?: string;
    site?: string | null;
  },
): string | null {
  if (service.auth === "none" || service.proposed) return null;
  if (service.source === "recorded" || service.site) return null;
  return callAsk(service, { read: true }, { proposedHere: false }).covered ?? null;
}

/**
 * The container a recorded service's call is made in (docs/specs/recorded-apis.md behaviours 24
 * and 43, decision 25): an MCP agent's is the agent workspace's own; a conversation's is its own
 * unless the service's file says `shared_sign_in = true`, also when the conversation's own holds
 * a cookie for the site, so that which sign-in a call uses never turns on a visit to the site.
 * @param caller  a conversation of the built-in agent, an agent CLI
 *   it runs included
 * @returns in the words callWhat and recordedProposeWhat take
 */
export function signInContainer(
  service: Pick<ApiService, "sharedSignIn">,
  { conversation }: { conversation: boolean },
): "conversation" | "workspace" {
  if (!conversation) return "workspace";
  return service.sharedSignIn === true ? "workspace" : "conversation";
}

/** Where a call's container is, as its refusals say it. */
const signInPlace = (signIn: "conversation" | "workspace") =>
  signIn === "conversation" ? "in this conversation" : "in the agent workspace";

/**
 * The refusal of a recorded call whose container holds no cookie for the site
 * (docs/specs/recorded-apis.md behaviour 24, decision 21): where to sign in, by the call's
 * container. It names no setting (behaviour 44).
 * @param signIn  signInContainer's
 */
export const noSiteCookie = (signIn: "conversation" | "workspace") =>
  `Vimma has no sign-in for the site ${signInPlace(signIn)}: sign in on the site's page ` +
  `${signInPlace(signIn)} first`;

/**
 * The tool error of a recorded call answered 401 or 403 (behaviour 29): a sign-in matter, not a
 * change of the site, so it marks nothing and says where to sign in, by the call's container.
 * @param said  siteMessage's of the reply
 */
export const signInAgain = (
  name: string,
  status: number,
  signIn: "conversation" | "workspace",
  said: string | null = null,
) =>
  said === null
    ? `${name}: the site answered ${status}: sign in on the site's pages ${signInPlace(signIn)}, ` +
      "then call again"
    : // What the site said may name another cause (a client too old, a type it wants): it is
      // told, as untrusted content, and sign in stays the advice only when it is about that.
      // Vimma's next step comes after it, so that the site's words are never read as the step.
      `${name}: the site answered ${status} and said:\n${wrapUntrusted(said)}\n` +
      `If it asks you to sign in: sign in on the site's pages ${signInPlace(signIn)}, then call ` +
      "again; otherwise use the site's pages";

/** The most characters of a site's message that a tool error holds (siteMessage). */
const SAID_CHARS = 200;

/**
 * The message a JSON error reply holds, as APIs commonly put it (`error.message`, `message`,
 * `error`, `errors[0].message`, `detail`, `title`): folded (NFKC), one line of at most SAID_CHARS,
 * or null for a reply that is not JSON, holds none, or holds what must not reach the agent: a
 * value the call sent (`secrets`, a derived value, recorded-apis RA12), a field a derived value
 * comes from (`omit`), or what reads as a token, since a refusal's reply skips the scrubbing a
 * result gets. Site text, so the caller wraps it as untrusted.
 */
export function siteMessage(
  contentType: string,
  text: string,
  // Stryker disable next-line ArrayDeclaration: its entry names no field a message is in
  { secrets, omit = [] }: { secrets?: Secrets; omit?: readonly string[] } = {},
): string | null {
  // As a recorded call's reply is read (readsAsJson): JSON under a text or script type too.
  if (!readsAsJson(contentType, text, MAX_REPLY_BYTES)) return null;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } /* Stryker disable next-line BlockStatement: an undefined v holds no message */ catch {
    return null;
  }
  const at = (x: unknown, key: string): unknown =>
    x && typeof x === "object" && !Array.isArray(x)
      ? (x as Record<string, unknown>)[key]
      : undefined;
  const errors = at(v, "errors");
  // Each candidate with its top-level field.
  const candidates: [string, unknown][] = [
    ["error", at(at(v, "error"), "message")],
    ["message", at(v, "message")],
    ["error", at(v, "error")],
    ["errors", Array.isArray(errors) ? at(errors[0], "message") : undefined],
    ["detail", at(v, "detail")],
    ["title", at(v, "title")],
  ];
  const left = new Set(omit.map((path) => path.split(".")[0]));
  const found = candidates.find(
    ([top, m]) => !left.has(top) && typeof m === "string" && m.trim() !== "",
  )?.[1];
  if (found === undefined) return null;
  // Folded before the checks and the cut, as the wrapper folds it: a full-width token is one.
  // A lone surrogate is U+FFFD first, as wrapUntrusted makes it, so that the checks see the text
  // as the agent is told it.
  const whole = nfkc((found as string).replace(/\p{Cs}/gu, "\ufffd"))
    .replace(/\s+/g, " ")
    .trim();
  // Checked whole, then cut, as shapeReply does a reply: a value that runs past the cut would
  // otherwise be judged by its first part alone, which neither check finds.
  if (TOKEN_LIKE.test(whole)) return null;
  if (scrubToken(whole, secrets) !== whole) return null;
  // A shorter message has no unit there (NaN), so it is kept whole.
  const last = whole.charCodeAt(SAID_CHARS - 1);
  return whole.slice(0, last >= 0xd800 && last <= 0xdbff ? SAID_CHARS - 1 : SAID_CHARS);
}

/** A run of 16 or more letters, digits, `_` and `-` with a digit in it: a token, not a word. */
const TOKEN_LIKE = /(?=[\w-]{16})[\w-]*\d[\w-]*/;

/**
 * Whether behaviour 41's question is due, in the place of the no-cookie refusal (step 3 of
 * behaviour 24), for a call that passed every check that does not depend on a container: the
 * caller is a conversation, the service is kept (a try has no file to keep the answer in) and
 * its file has no `shared_sign_in` line, the conversation's own container holds no cookie for the
 * site, and the agent workspace's own holds one, so that a yes has a sign-in to use.
 */
export function signInAskDue(
  service: Pick<ApiService, "sharedSignIn"> & { source?: string; site?: string | null },
  { conversation, tried, ownCookie, workspaceCookie }: SignInState,
) {
  const recorded = service.source === "recorded" || !!service.site;
  return (
    recorded &&
    conversation &&
    !tried &&
    // null only: a parsed file gives null or a boolean, and a service built in memory without
    // the key (a try) has no file whose line could be absent.
    service.sharedSignIn === null &&
    !ownCookie &&
    workspaceCookie
  );
}

/**
 * What behaviour 41's question, its `:mcp request` view and its `:mcp log` row show: the service,
 * its site, and the call that raised it, since under a grant a `y` sends a read at once. A write
 * shows its method and address only, its fields being in its own question after the `y`; a
 * batch, how many requests and the first one's. `shareSignIn` marks the question, and it has no
 * `write`, so no write's answer (`m`) applies to it.
 */
export function signInWhat(
  service: Pick<ApiService, "name"> & { site?: string | null },
  call: Readonly<ApiRequest> | readonly Readonly<ApiRequest>[],
) {
  const requests = Array.isArray(call) ? call : [call as Readonly<ApiRequest>];
  const first = requests[0]!;
  const site = service.site ?? new URL(first.url).hostname;
  const batch = Array.isArray(call) && requests.length > 1 ? requests.length : 0;
  const shown = `${first.method} ${first.url}`;
  return {
    service: service.name,
    site,
    method: first.method,
    url: first.url,
    host: new URL(first.url).host,
    shareSignIn: true,
    ...(batch ? { batch } : {}),
    whole: requests
      .map((r) => `${r.method} ${r.url}${r.body === null ? "" : `\n${requestText(r)}`}`)
      .join("\n\n"),
    detail:
      `${service.name}: the agent workspace's sign-in on ${site}, for every conversation · ` +
      (batch ? `${batch} requests, the first ${shown}` : shown),
  };
}

/** A write's body field value is cut at this many columns in its question (behaviour 17). */
export const WRITE_VALUE_COLUMNS = 40;
/** A body longer than this many characters is said on its write's question (behaviour 56). */
export const LONG_BODY_CHARS = 500;
/** A field's name is cut at this many columns. */
const WRITE_NAME_COLUMNS = 40;
/** The most top-level fields a write's body may have: its question shows every one. */
export const WRITE_FIELDS = 32;
/** A name shown as it is; any other is shown as an escaped JSON string. */
const PLAIN_NAME = /^[A-Za-z0-9_.[\]-]+$/;

/**
 * `s` as a JSON string with every character outside printable ASCII escaped, so that no
 * invisible, look-alike, bidi or line-breaking character reaches the question, and a quote in a
 * value cannot pass for the end of it and the start of another field (Delivery 6's review).
 */
export const escaped = (s: string) => ascii(JSON.stringify(s));

/** JSON text with every character outside printable ASCII as a \\u escape. */
const ascii = (json: string) =>
  json.replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * One body value as a write's question shows it: a string as an escaped JSON string whose
 * content is cut at WRITE_VALUE_COLUMNS, with its length after it when cut; anything else as its
 * escaped JSON, cut alike.
 */
export function shownValue(value: unknown) {
  if (typeof value === "string") {
    const inner = escaped(value).slice(1, -1);
    const cut = truncate(inner, WRITE_VALUE_COLUMNS, "end");
    return cut === inner ? `"${cut}"` : `"${cut}" (${fmt(value.length)} characters)`;
  }
  const json = JSON.stringify(value) ?? String(value);
  const safe = ascii(json);
  const cut = truncate(safe, WRITE_VALUE_COLUMNS, "end");
  return cut === safe ? cut : `${cut} (${fmt(json.length)} characters)`;
}

/** Whether a body value is shown whole by shownValue, uncut. */
export function valueFits(value: unknown) {
  // A string's JSON is what escaped writes.
  const whole = ascii(JSON.stringify(value) ?? String(value));
  return shownValue(value) === whole;
}

/**
 * A field's name as a write's question shows it: as it is when it is plain, else as an escaped
 * JSON string, so that `amount ` or `to` with a zero-width space never reads as `amount` or `to`.
 */
export function shownName(name: string) {
  const shown = PLAIN_NAME.test(name) ? name : escaped(name);
  return truncate(shown, WRITE_NAME_COLUMNS, "end");
}

/**
 * A write's body as its question shows it (behaviour 17): each top-level field's name as
 * shownName makes it, and its value as shownValue makes it, at most WRITE_FIELDS with the rest
 * counted (callWhat refuses a body with more). A JSON list of objects shows each field of
 * every element, named by its place (`[0].productId`), and an element with none as `[1]`
 * (recorded-apis decision 53); any other JSON body that is not an object is one field named
 * `body`.
 */
export function writeFields(request: Readonly<ApiRequest>): WriteFields {
  if (request.body === null) return { fields: [], more: 0 };
  return entryFields(bodyEntries(request.contentType, request.body));
}

/**
 * What a recorded GraphQL operation of unknown type (sent by its persisted-query hash alone)
 * says on its write's question (recorded-apis behaviour 26).
 */
export const UNKNOWN_TYPE = "Vimma cannot tell whether it reads or writes";

/**
 * The variables of a recorded GraphQL request, as sent: the body's `variables` by POST, the
 * `variables` query parameter's JSON by GET (recorded-request.ts builds both); {} when there
 * are none or they cannot be read.
 */
export function graphqlVariables(request: Readonly<ApiRequest>): Record<string, unknown> {
  let text: unknown;
  try {
    text =
      request.body !== null
        ? // Stryker disable next-line OptionalChaining: for JSON null, the catch also gives {}
          JSON.parse(request.body)?.variables
        : new URL(request.url).searchParams.get("variables");
    const v = typeof text === "string" ? JSON.parse(text) : text;
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/**
 * A body's top-level fields, as name and value: a form's pairs decoded, a JSON object's entries,
 * or any other body as one field named `body`.
 */
function bodyEntries(contentType: string | null, body: string): [string, unknown][] {
  let entries: [string, unknown][];
  if (contentType === "application/x-www-form-urlencoded") {
    entries = body
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        const decode = (s: string) => {
          try {
            return decodeURIComponent(s.replace(/\+/g, " "));
          } catch {
            return s;
          }
        };
        return at === -1
          ? [decode(pair), ""]
          : [decode(pair.slice(0, at)), decode(pair.slice(at + 1))];
      });
  } else {
    let v: unknown;
    try {
      v = JSON.parse(body);
    } catch {
      v = body;
    }
    const list = listOf(v);
    entries = list
      ? list.flatMap<[string, unknown]>((element, i) => {
          const own = Object.entries(element);
          // An element with no field is shown too, so that the count of lines is what is sent.
          if (!own.length) return [[`[${i}]`, element]];
          return own.map(([name, value]): [string, unknown] => [`[${i}].${name}`, value]);
        })
      : v && typeof v === "object" && !Array.isArray(v)
        ? Object.entries(v)
        : [["body", v]];
  }
  return entries;
}

/**
 * A parsed JSON body that is a list of objects, as a recorded operation sends one
 * (recorded-apis decision 53); null for any other value.
 */
function listOf(v: unknown): Record<string, unknown>[] | null {
  return Array.isArray(v) &&
    v.length > 0 &&
    v.every((e) => e !== null && typeof e === "object" && !Array.isArray(e))
    ? v
    : null;
}

/** A request body's JSON, or undefined when it is none or not JSON. */
function parsedBody(body: string | null) {
  if (body === null) return undefined;
  try {
    return JSON.parse(body);
  } /* Stryker disable next-line BlockStatement: the catch returns undefined too */ catch {
    return undefined;
  }
}

/**
 * Fields as a write's question shows them (writeFields): each name and value escaped and cut,
 * at most WRITE_FIELDS with the rest counted.
 */
function entryFields(entries: [string, unknown][]): WriteFields {
  const fields = entries.slice(0, WRITE_FIELDS).map(([name, value]) => ({
    name: shownName(name),
    value: shownValue(value),
  }));
  // Two names that are the same once cut are shown whole, so that neither passes for the other;
  // the cut names are counted before any is rewritten, so a third one is found too.
  const cut = fields.map((f) => f.name);
  for (const [i, f] of fields.entries()) {
    if (cut.some((name, j) => j !== i && name === cut[i])) {
      const name = entries[i]![0];
      f.name = PLAIN_NAME.test(name) ? name : escaped(name);
    }
  }
  return { fields, more: entries.length - fields.length };
}

/**
 * A write's whole body as `:mcp request` shows it (behaviour 17, Delivery 8), since its question
 * cuts each value at WRITE_VALUE_COLUMNS: JSON indented by two spaces with every character
 * outside printable ASCII escaped, so the line breaks are the indentation's alone and nothing
 * invisible or look-alike hides in a value; a form one escaped `"name" = "value"` a line; a body
 * that does not parse as one escaped JSON string. The headers Vimma sends for the user come
 * first, one `name: value` a line (behaviour 52); the index and the file hold both to printable
 * ASCII. A recorded call's kept `Accept` and `Content-Type` come before them, and its derived
 * headers follow, each by its source, never a value.
 */
export function requestText(request: Readonly<ApiRequest>) {
  const headers = (request.headers ?? []).map(([name, value]) => `${name}: ${value}`);
  // recorded-apis behaviour 56: a kept media type goes with the call in place of Vimma's own,
  // so the user's view of the request shows it; keptMediaType held it to tokens.
  const accept = request.recorded?.accept;
  const contentType = request.recorded?.contentType;
  if (typeof contentType === "string") headers.unshift(`Content-Type: ${contentType}`);
  if (typeof accept === "string") headers.unshift(`Accept: ${accept}`);
  // recorded-apis behaviour 27: a derived header by its name and source, since its value is
  // fetched after the yes and shown to nobody.
  // readDescription holds their names to printable ASCII; any other is escaped all the same.
  const plain = (t: string) => (/^[\x20-\x7e]+$/.test(t) ? t : escaped(t));
  for (const d of request.recorded?.derived ?? []) {
    const source = derivedText(d).slice(d.header.length + 2);
    headers.push(`${plain(d.header)}: (${plain(source)}, fetched after the yes)`);
  }
  const body = bodyText(request);
  return headers.length ? `${headers.join("\n")}\n\n${body}` : body;
}

/** requestText's body. */
function bodyText(request: Readonly<ApiRequest>) {
  if (request.body === null) return "no body";
  if (request.contentType === "application/x-www-form-urlencoded") {
    const decode = (s: string) => {
      try {
        return decodeURIComponent(s.replace(/\+/g, " "));
      } catch {
        return s;
      }
    };
    return request.body
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const at = pair.indexOf("=");
        const [name, value] = at === -1 ? [pair, ""] : [pair.slice(0, at), pair.slice(at + 1)];
        return `${escaped(decode(name))} = ${escaped(decode(value))}`;
      })
      .join("\n");
  }
  try {
    // JSON.stringify escapes the control characters inside strings, so every raw line break
    // left is the indentation's.
    return JSON.stringify(JSON.parse(request.body), null, 2).replace(
      /[^\x20-\x7e\n]/g,
      (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
  } catch {
    return escaped(request.body);
  }
}

/** `n` with thousands separated by commas. */
const fmt = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * A body's top-level field names as the question lists them: printable and short, at most 5,
 * the rest counted.
 */
function bodyFields(request: Readonly<ApiRequest>) {
  let names: string[] = [];
  try {
    if (request.contentType === "application/x-www-form-urlencoded") {
      // Stryker disable next-line StringLiteral: only a request with a body comes here
      const form = request.body ?? "";
      names = [
        ...new Set(
          form.split("&").map((p) => {
            const parts = p.split("=");
            // Stryker disable next-line StringLiteral: a split gives at least one part
            const name = parts[0] ?? "";
            return decodeURIComponent(name).replace(/\[.*$/, "");
          }),
        ),
      ];
    } else {
      // Stryker disable next-line StringLiteral: only a request with a body comes here
      const v = JSON.parse(request.body ?? "null");
      if (v && typeof v === "object" && !Array.isArray(v)) names = Object.keys(v);
    }
  } /* Stryker disable next-line BlockStatement: names is still [] */ catch {
    names = [];
  }
  const shown = names.filter((n) => /^[\w.-]{1,24}$/.test(n)).slice(0, 5);
  const more = names.length - shown.length;
  if (!shown.length) return more ? `${more} fields` : "a body";
  return `${shown.join(", ")}${more ? `, +${more} more` : ""}`;
}

/** The `rel="next"` target of a Link header, or "". */
function nextOf(link: string) {
  return nextTarget(link).slice(0, MAX_NEXT_CHARS);
}

/**
 * What to do next after a status that is not a success (behaviour 14), or "".
 * @param token  the request carried the service's token
 */
function problemOf(status: number, retryAfter: string, service: string, token: boolean) {
  if (status === 401 && token) {
    return `the token was refused (401): tell the user to run :api token ${service} to set it again`;
  }
  if (status === 401) {
    return (
      `the service wants a token (401), and its file gives ${service} none (auth = "none"): ` +
      "tell the user, or use the service's pages"
    );
  }
  if (status === 429) {
    const seconds = /^\d+$/.test(retryAfter);
    const wait = !retryAfter ? "" : seconds ? ` ${retryAfter} s` : ` until ${retryAfter}`;
    return (
      `the service asks to wait${wait} before the next call (429): ` +
      (!wait
        ? "wait a minute, then call it again"
        : seconds
          ? "wait that long, then call it again"
          : "wait until then, then call it again")
    );
  }
  if (status >= 500)
    return `the service failed (${status}): try again later, or use the service's pages`;
  // A 400, 404 or 422 is most often a wrong argument or id; another 4xx (a 403, a 409 conflict,
  // a 415) refuses the call for a reason its reply gives.
  if ([400, 404, 422].includes(status)) {
    return (
      `the service refused the arguments (${status}), and its reply says why: correct them, ` +
      "then call it again"
    );
  }
  if (status >= 400) {
    return (
      `the service refused the call (${status}), and its reply says why: tell the user, or use ` +
      "the service's pages"
    );
  }
  return "";
}

/**
 * The problem line of a reply of `status` without a token or a Retry-After (problemOf). Read by
 * api-agent.test.ts and api-agent-edges.test.ts, which check problemOf's lines through it.
 */
export const problemText = (status: number) => problemOf(status, "", "", false);

const mib = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MiB`;

/**
 * The failure of a write the service carried out whose reply Vimma cannot show: why in
 * brackets, so that its own next step, written for a read, gives way to the write's.
 */
const madeUnshown = (status: number, why: string) =>
  `the service answered ${status}, so the change was made, but Vimma cannot show its reply ` +
  `(${why.replace(/\.$/, "")}): check the change on the service's pages, and do not send it again`;

/**
 * A call's result (behaviour 12) from what the network answered, or the tool error that says
 * what happened (behaviour 14).
 * @param request  as sent
 * @param shape  `maxChars`: the agent's `max_chars`; `serviceMax`: the service's; `cap`: the reply's cap
 *   in their place, a batch item's share of them (behaviour 38); `token`: the token the request
 *   carried, replaced by `[token]` wherever the result could echo it (behaviour 8); `omit`: the
 *   fields a recorded description's derived values come from (recorded-derive.ts
 *   derivedSourceFields), left out before `fields` applies (recorded-apis behaviour 27);
 *   `recorded`: a recorded service's call, whose reply that is not JSON is never shown: a failed
 *   one keeps its status and problem without its body, a 2xx one is a tool error (recorded-apis
 *   behaviour 29)
 * @throws {ApiAgentError}
 */
export function callResult(
  request: Readonly<ApiRequest>,
  net: CallNet,
  { fields, maxChars, serviceMax, cap, token, omit, recorded = false }: CallShape,
): CallReply {
  const host = new URL(request.url).host;
  // recorded-apis behaviour 61: a value Vimma filled in from `[defaults]` is never told to an
  // agent, so its address names such a parameter without it.
  const address = addressForAgent(request);
  if (net.kind === "timeout") {
    const late = `${host} did not answer within ${Math.round((net.ms ?? 0) / 1000)} s`;
    if (request.read) {
      throw new ApiAgentError(`${late}: try again later, or use the service's pages`);
    }
    // Decision 44: the write went out and its reply did not come, so the service may have made
    // the change; sent again blindly, it could be made twice.
    throw new ApiAgentError(`${OUTCOME_UNKNOWN}: ${late}, ${MAY_BE_MADE}`);
  }
  if (net.kind === "too-large" && !request.read) {
    throw new ApiAgentError(
      `${OUTCOME_UNKNOWN}: the reply is over ${mib(net.maxBytes ?? MAX_REPLY_BYTES)} and was not read, ${MAY_BE_MADE}`,
    );
  }
  if (net.kind === "too-large") {
    throw new ApiAgentError(
      `the reply is over ${mib(net.maxBytes ?? MAX_REPLY_BYTES)}: ask for less (a filter or a smaller page)`,
    );
  }
  if (net.kind === "local") {
    throw new ApiAgentError(
      `${host} is at a local address, which Vimma never sends API requests to; nothing was ` +
        "sent: tell the user, or use the service's pages",
    );
  }
  if (net.kind === "unchecked") {
    throw new ApiAgentError(
      `Firefox's local network check is off or has an exception (${net.pref ?? ""}), so Vimma ` +
        "sends no API request: tell the user, or use the service's pages",
    );
  }
  if (net.kind === "redirect") {
    return {
      header: scrubToken(
        `${request.method} ${address} → ${net.status ?? 0}, a redirect, not followed`,
        token,
      ),
      body: wrapUntrusted(
        // Scrubbed whole, then cut, so that no cut leaves part of the token behind. The reply of
        // a read a derived value comes from may carry that value in its target, which Vimma
        // cannot tell from a page's address, so its target is not shown (recorded-apis 27).
        omit?.length
          ? "Location: (withheld: the reply holds a value Vimma sends for you)"
          : `Location: ${scrubToken(net.location ?? "", token).slice(0, MAX_NEXT_CHARS)}`,
      ),
      status: net.status ?? 0,
      problem:
        "the service answered with a redirect, which Vimma does not follow, and its target is in " +
        "the body: tell the user, or use the service's pages",
    };
  }
  if (net.kind !== "reply" || !net.bytes || net.status === undefined) {
    const failed = `the request to ${host} failed (network error)`;
    const again = "try again later, or use the service's pages";
    // Refused before the request was written: nothing was sent.
    if (net.unsent) throw new ApiAgentError(`${failed}; nothing was sent: ${again}`);
    // A connection can fail after the request was written: a write may have been made.
    throw new ApiAgentError(
      request.read ? `${failed}: ${again}` : `${OUTCOME_UNKNOWN}: ${failed}, ${MAY_BE_MADE}`,
    );
  }
  // A recorded site's page (an error page, or a 200 page where an operation recorded as a
  // redirect or an error used to answer) is no reply of its API, and holds what its pages show a
  // signed-in user (a name, a token in a form), so it is not shown, whatever its status
  // (recorded-apis behaviour 29). A 2xx one becomes the tool error below.
  // JSON under a text or script type counts, as the recording read it (behaviour 7).
  const replyText = new TextDecoder("utf-8").decode(net.bytes);
  // Stryker disable next-line StringLiteral: no type/subtype; mediaType reads both as ""
  const errorPage = recorded && !readsAsJson(net.contentType ?? "", replyText, MAX_REPLY_BYTES);
  const trimmed = errorPage
    ? {
        withheld:
          "the reply is not JSON (a page of the site, such as an error page), so it is not " +
          "shown: use the service's pages if the status does not say what was wrong",
      }
    : leftOut(replyText, omit, token);
  // Stryker disable next-line StringLiteral: RETRY_AFTER matches neither "" nor the mutant's text
  const retryAfter = RETRY_AFTER.test(net.retryAfter ?? "") ? net.retryAfter : undefined;
  const problem = problemOf(net.status, retryAfter ?? "", request.service, !!token);
  if (!("text" in trimmed)) {
    // A 2xx reply is what the agent asked for, and it cannot be shown. A failed one (a sign-in
    // page at 401 or 403) keeps its status and what to do about it, without its body.
    if (net.status >= 200 && net.status < 300) {
      // A write the service answered with a 2xx was carried out, whatever its reply holds: said,
      // so that the agent does not send it again.
      throw new ApiAgentError(
        request.read ? trimmed.withheld : madeUnshown(net.status, trimmed.withheld),
      );
    }
    return {
      header: `${request.method} ${address} → ${net.status}, its body not shown`,
      body: wrapUntrusted(`(withheld: ${trimmed.withheld})`),
      status: net.status,
      ...(retryAfter ? { retryAfter } : {}),
      ...(problem ? { problem } : {}),
    };
  }
  const { text, secrets } = trimmed;
  let shaped: { header: string; body: string };
  try {
    shaped = shapeReply({
      method: request.method,
      url: address,
      status: net.status,
      contentType: net.contentType,
      text,
      fields,
      maxChars: cap ?? replyCap(serviceMax, maxChars),
      token: secrets,
      sniff: recorded,
    });
  } catch (e) {
    if (!(e instanceof ApiReplyError)) throw e;
    // A write the service answered below 400 was carried out, whatever its reply holds.
    if (!request.read && net.status < 400)
      throw new ApiAgentError(madeUnshown(net.status, e.message));
    throw new ApiAgentError(e.message);
  }
  // The derived values too: a next page's address may carry one as well.
  // Stryker disable next-line StringLiteral: a text that is no Link header gives no next page
  const next = nextOf(scrubToken(net.link ?? "", secrets));
  return {
    ...shaped,
    status: net.status,
    ...(next ? { next: wrapUntrusted(next) } : {}),
    ...(retryAfter ? { retryAfter } : {}),
    ...(problem ? { problem } : {}),
  };
}

/**
 * A reply's text without the fields a derived value comes from (recorded-apis behaviour 27), and
 * the secrets to withhold from it: the token's, and each value taken out, wherever else the reply
 * holds it. A reply that holds such fields and is not a JSON object is `withheld`, since the
 * fields cannot be found in it to be left out.
 */
function leftOut(
  text: string,
  omit: readonly string[] | undefined,
  token: Secrets | undefined,
): { text: string; secrets: Secrets | undefined } | { withheld: string } {
  if (!omit?.length) return { text, secrets: token };
  const out = withoutDerivedFields(text, omit);
  if (!out) {
    return {
      withheld:
        "the reply of this operation holds a value Vimma sends for you, and Vimma could not " +
        "read it to leave that value out, so it is not shown: use the service's pages",
    };
  }
  if (!out.values.length) return { text: out.text, secrets: token };
  const held = typeof token === "string" ? [token] : (token ?? []);
  return { text: out.text, secrets: [...held, ...out.values] };
}

/**
 * A call with `save_as` (docs/specs/agent-export.md behaviours 13 to 22): a read's reply of 2xx
 * comes back as the page to save (savePage: checked, after `fields`, scrubbed of the token), its
 * size and its Link header scrubbed of the token, from which agent-api-commands follows the next
 * pages (api-pages.ts) and joins them (joinSave); it has no body, `next` or wait. Any other
 * reply is callResult's, as without `save_as`, since a failed read's reply says what was wrong
 * (decision 22).
 * @param request  as sent
 * @throws {ApiAgentError}
 */
export function callSave(
  request: Readonly<ApiRequest>,
  net: CallNet,
  shape: CallShape & { saveAs: string },
): CallReply | SavedReply {
  const { status, bytes } = net;
  if (net.kind !== "reply" || !bytes || status === undefined || !request.read) {
    return callResult(request, net, shape);
  }
  if (status < 200 || status >= 300) return callResult(request, net, shape);
  const trimmed = leftOut(new TextDecoder("utf-8").decode(bytes), shape.omit, shape.token);
  if (!("text" in trimmed)) throw new ApiAgentError(trimmed.withheld);
  const { text, secrets } = trimmed;
  try {
    const page = savePage({
      status,
      contentType: net.contentType,
      text,
      fields: shape.fields,
      token: secrets,
      name: shape.saveAs,
    });
    return {
      status,
      page: {
        page,
        bytes: bytes.length,
        values: page.values,
        link: scrubToken(net.link ?? "", secrets),
      },
    };
  } catch (e) {
    if (e instanceof ApiReplyError) throw new ApiAgentError(e.message);
    throw e;
  }
}

/**
 * What the agent gets in place of a saved reply (docs/specs/agent-export.md behaviours 17 and 23,
 * decision 11): one line with the name Vimma used, the rows or lines, the pages when there were
 * several, the size and the folder, why following stopped when more remain, and without `fields`
 * the keys written, as the header shows keys; nothing of the reply's values.
 * @param saved  `remain`: remainText's, or "" when the last page named no next
 */
export function savedLine({
  name,
  rows,
  lines,
  bytes,
  dir,
  columns,
  pages = 1,
  remain = "",
}: Saved) {
  const [n, unit] = rows === null ? [lines, "line"] : [rows, "row"];
  const count = `${fmt(n)} ${unit}${n === 1 ? "" : "s"}`;
  const from = pages > 1 ? ` from ${fmt(pages)} pages` : "";
  const more = remain ? `; ${remain}` : "";
  const keys = columns
    ? `; ${name.endsWith(".csv") ? "columns" : "keys"}: ${shownKeys(columns)}`
    : "";
  return `saved ${count}${from} to ${name} (${formatBytes(bytes)}) in ${dir}${more}${keys}`;
}

/**
 * A write's entry for the stored record (docs/specs/agent-chat-v2.md Behaviour 21, V13), as
 * agent-store's `recordLine` takes it: its method, its address and its reply's status, null when
 * none came. `sent` only when ApiHost.call says the request reached the network, so that a write
 * stopped before it (the entry changed, no token, a pause, an address check that refused the
 * name) never reads as one that may have gone out; it then makes no line. Null for a read.
 * @param request  as asked and sent
 * @param outcome  ApiHost.call's answer, undefined when it threw
 */
export function writeRecord(
  request: Pick<ApiRequest, "read" | "method" | "url">,
  outcome: { net: string; status?: number; sent?: boolean } | undefined,
): { method: string; url: string; status: number | null; sent: boolean } | null {
  if (request.read) return null;
  const sent = outcome?.sent === true;
  return {
    method: request.method,
    // recorded-apis behaviours 61 and 63: a model reads the record later, so it holds no value
    // Vimma filled in or fetched.
    url: addressForAgent(request),
    // Stryker disable next-line OptionalChaining: `sent` is true only when outcome is set
    status: sent ? (outcome?.status ?? null) : null,
    sent,
  };
}
