/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The pure part of an agent's proposal of a recorded service (docs/specs/recorded-apis.md,
 * behaviours 16 to 19 and 21): the checks made before anything is asked, what the question
 * shows, and the text of the service file a keep writes.
 *
 * The ids come from the site: a page in the agent workspace may have made the requests they were
 * shaped from (the spec's "A page can plant only shapes"). A proposal may therefore name only ids
 * the recording holds, of operations on the site's own hosts that Vimma can send, so that what the
 * user is asked about is what Vimma recorded; the question escapes and cuts each one
 * (agent/agent-prompt.ts, docs/security/12-agents-mcp.md M90). Pure: ApiHost reads the seen
 * list and asks the gate, ConfigHost writes.
 */
import { hasInvisible } from "../agent/agent-act.ts";
import { RECORDED_ALLOWANCE_WRITES, changeText } from "./api-allowance.ts";
import {
  ACCOUNT_WORDS,
  METHOD_OVERRIDE,
  accountRaw,
  holds,
  searchSegment,
  wordsOf,
} from "./api-words.ts";
import { MAX_PURPOSE_CHARS, isPurpose } from "../config/apis-file.ts";
import { tomlLiteral } from "../config/toml.ts";
import {
  MAX_ONLY_IDS,
  MAX_PROPOSED_IDS,
  MIN_PROPOSED_IDS,
  RECORDED_ID,
  isOwnHost,
  changesAsked,
  changesWord,
  routeOf,
  routeTexts,
} from "./recorded-description.ts";
import { keptFor } from "./recorded-constants.ts";
import { isCheckoutBasket, relabelRefusal } from "./recorded-index.ts";
import { readsAsPaying } from "./recorded-shape.ts";

import type { FieldShape, RecordedDescription, RecordedOperation } from "./recorded-description.ts";
import type { AskMode } from "../agent/agent.ts";

export { MAX_ONLY_IDS };

/** A service's name (apis-file.ts, NAME; agent-apis behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/** A proposal as checkRecordedProposal accepted it. */
export type RecordedProposal = {
  name: string;
  /** the description's registrable domain */
  site: string;
  purpose: string;
  /**
   * the proposed ids, reads first, each list in the description's order; a widening's holds the
   * ids in force too
   */
  only: string[];
  reads: string[];
  writes: string[];
  /** the seen operations of the description */
  total: number;
  /** the description's day */
  recorded: string;
  /**
   * each proposed operation's kept `Accept`, as [id, media type], and its body's kept
   * `Content-Type`, as [id, media type, "Content-Type"], in the order of `only` (behaviour 56):
   * the question names them
   */
  media: MediaEntry[];
  /**
   * the values the site sent every time that a keep writes (behaviours 59 and 60): the seen
   * list's, none for a widening, whose keep writes none
   */
  values: KeptValues;
  /**
   * each proposed operation as a person reads it, [id, method, where, GraphQL name or ""]
   * (routeOf), in the order of `only`: the question names each operation by it (behaviour 17)
   */
  routes: [string, string, string, string][];
  /**
   * the proposed writes that Vimma reads as searches sent by `POST` (behaviour 68,
   * isPostSearch), as [id, method, path template], in the order of `writes`; absent when there
   * is none, and always for a widening, whose question offers no `r`
   */
  searches?: [string, string, string][];
};

/**
 * The values the filter of behaviours 57 and 58 kept beside a seen list. `scoped`: the values of
 * decision 61, each [name, value, ids] with the operations whose requests sent it, written only
 * by keptFor (recorded-constants.ts); absent from a proposal's values, which keptFor made.
 */
export type KeptValues = {
  headers: [string, string][];
  defaults: [string, string | number | boolean][];
  scoped?: [string, string | number | boolean, string[]][];
  carried?: [string, string[]][];
  more: number;
};

/** No kept value. */
const noValues = (): KeptValues => ({ headers: [], defaults: [], more: 0 });

/** An agent's proposal as vimma_api_propose passed it, for checkRecordedProposal. */
type ProposalArgs = {
  name: unknown;
  purpose: unknown;
  only: unknown;
  spec?: unknown;
  base?: unknown;
};
/** What checkRecordedProposal checks a proposal against. */
type ProposalState = {
  description: RecordedDescription | null;
  running: boolean;
  inForce: readonly string[] | null;
  constants?: KeptValues | null;
};

/**
 * Behaviour 16's checks, before anything is asked: no `spec` or `base`, a description of that
 * name whose recording has stopped, 1 to 20 of its ids, each of an operation on the site's own
 * hosts that Vimma can send, and a purpose of one printable line. A proposal that names a service
 * in force widens it (behaviour 19) and must add an id.
 * @param state  `description`: the seen list or the kept description of that name; `running`: a
 *   recording of that name still runs; `inForce`: the ids already approved for this agent, or
 *   null; `constants`: the seen list's kept values
 * @returns `adds`: the ids the proposal adds to those in force, every id without a service in force. For
 *   a widening, `proposal.only` is the widened list, the ids in force and the added ones (as
 *   api-propose.ts's Widening holds it), at most MAX_ONLY_IDS. The host passes `inForce` only for
 *   a service of this name made from this description: a new recording replaces the seen list
 *   (behaviour 14), and a try of the old one is not widened by a proposal of the new one.
 */
export function checkRecordedProposal(
  { name, purpose, only, spec, base }: ProposalArgs,
  state: ProposalState,
): { proposal: RecordedProposal; adds: string[] } | { error: string } {
  if (spec !== undefined || base !== undefined) {
    return {
      error:
        "spec and base are for a published API: leave both out to propose operations of a " +
        "recording",
    };
  }
  if (typeof name !== "string" || !NAME.test(name)) {
    return {
      error: "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    };
  }
  const { description } = state;
  // Behaviours 5 and 54: a recording comes first, through vimma_api_record or `:api record`.
  if (description === null) {
    return {
      error:
        `Vimma has no recording named ${name}: a recording comes first, with vimma_api_record ` +
        `when the user asked for one, or by the user's :api record ${name}`,
    };
  }
  if (state.running) {
    return {
      error:
        `the recording of ${name} still runs: propose its operations once it has stopped ` +
        "(vimma_api_record with action stop ends one you asked for)",
    };
  }
  if (
    !Array.isArray(only) ||
    only.length < MIN_PROPOSED_IDS ||
    only.length > MAX_PROPOSED_IDS ||
    !only.every((id) => typeof id === "string" && RECORDED_ID.test(id))
  ) {
    return {
      error: `only must list ${MIN_PROPOSED_IDS} to ${MAX_PROPOSED_IDS} operation ids of the recording`,
    };
  }
  const named = new Set(only as string[]);
  const byId = new Map(description.operations.map((op) => [op.id, op]));
  for (const id of named) {
    const problem = idProblem(description, byId, id, "proposed");
    if (problem === MISSING) {
      return {
        error: `the recording of ${name} has no operation "${id}": vimma_api_find("${name}") lists them`,
      };
    }
    if (problem) return { error: problem };
  }
  // A filler draws nothing (agent-act FILL_INVISIBLE), so a purpose of them would look blank.
  if (!isPurpose(purpose) || hasInvisible(purpose)) {
    return {
      error:
        `purpose must be 1 to ${MAX_PURPOSE_CHARS} printable characters on one line: what you ` +
        "mean to do with the service",
    };
  }
  const inForce = state.inForce;
  // Behaviour 60: a widening writes no value, since the keep before it wrote them all.
  const values = inForce === null ? (state.constants ?? noValues()) : noValues();
  const proposal = proposalOf(name, purpose, description, named, values);
  if (inForce === null) {
    // Behaviour 68: Vimma's own reading picks the searches the question offers as reads; a
    // widening offers none, since the picker labels an operation kept that way.
    const searches = description.operations
      .filter((op) => proposal.writes.includes(op.id) && isPostSearch(op))
      .map((op): [string, string, string] => [op.id, op.method, op.path]);
    return {
      proposal: searches.length ? { ...proposal, searches } : proposal,
      adds: proposal.only,
    };
  }
  // An id in force that the description no longer holds says that a new recording replaced the
  // one the service was approved from: its ids may now name other requests.
  if (inForce.some((id) => !byId.has(id))) {
    return {
      error: `a new recording of ${name} replaced the one in force: propose the operations you need again`,
    };
  }
  const adds = proposal.only.filter((id) => !inForce.includes(id));
  if (!adds.length) {
    return { error: `${name} holds every operation you named already: use it (vimma_api_find)` };
  }
  const widened = new Set([...inForce, ...adds]);
  if (widened.size > MAX_ONLY_IDS) {
    return {
      error: `${name} would hold more than ${MAX_ONLY_IDS} operations: propose fewer`,
    };
  }
  return { proposal: proposalOf(name, purpose, description, widened, values), adds };
}

/** idProblem's answer for an id the description does not hold, which each caller words. */
const MISSING = "missing";

/**
 * Why the operation `id` cannot be proposed or kept, MISSING when the description does not hold
 * it, or null. The id passed RECORDED_ID, so it holds nothing to escape in a message.
 * @param byId  the description's operations
 */
function idProblem(
  description: RecordedDescription,
  byId: ReadonlyMap<string, RecordedOperation>,
  id: string,
  verb: "proposed" | "kept",
): string | null {
  const op = byId.get(id);
  if (!op) return MISSING;
  // The description's reader refuses another host already; checked again here, since a proposal
  // or a keep is what sends a sign-in to a host (docs/security/23-recorded-apis.md RA8). The
  // page's host counts too: a call's Origin and Referer are made from it.
  if (!isOwnHost(description.site, op.host) || !isOwnHost(description.site, op.from)) {
    return `operation "${id}" is not on one of ${description.site}'s own hosts, so it cannot be ${verb}`;
  }
  if (!op.callable) {
    return `operation "${id}" cannot be called: Vimma did not record enough of it to send it`;
  }
  return null;
}

/**
 * Field names that choose what a request does (`{ q, action: "delete" }`): a body with one is no
 * search, since the agent would choose the action by its value (behaviour 68).
 */
const ACTION_WORDS = Object.freeze(["action", "operation", "command", "verb", "intent"]);
const ACTION_NAMES = Object.freeze(["op", "ops", "cmd"]);

/** Whether a name holds an account word (behaviour 37). */
const accountName = (name: string) => {
  const words = wordsOf(name);
  return accountRaw(name) || ACCOUNT_WORDS.some((phrase) => holds(words, phrase));
};

/**
 * Every field name of a body's shape, at every level the shape holds, in objects and in a list's
 * elements.
 */
function fieldNames(shape: FieldShape | Record<string, FieldShape>): string[] {
  // Stryker disable next-line ArrayDeclaration: the stand-in is no action, account or override word
  if (typeof shape === "string") return [];
  if (Array.isArray(shape)) return shape.flatMap((element) => fieldNames(element));
  return Object.entries(shape).flatMap(([name, inner]) => [name, ...fieldNames(inner)]);
}

/**
 * Whether Vimma reads a recorded operation as a search sent by `POST`, which a proposal's
 * question offers to keep as a read with `r` (behaviour 68, decision 46). Vimma, never the agent,
 * picks it, because the label takes every question away (decision 9), so every condition must
 * hold: a REST `POST` that Vimma can send and the picker could label, whose every request got a
 * 2xx reply and none a 201 or 202, sent with no method-override header, that is not a basket
 * under `checkout` (behaviour 65) and whose body or query is not GraphQL by a bare id
 * (`variables` with no `query`, behaviour 70); a last literal path segment that holds a search's
 * word whole; an id and a path template with none of behaviour 8's words, none of agent-apis
 * behaviour 50's and none of a change's (changeText); no body field that chooses an action; and
 * a path template, query names and body field names, at every level the shape holds, with no
 * account word and no method-override name (behaviour 37).
 */
export function isPostSearch(op: RecordedOperation) {
  if (op.kind !== "rest" || op.method !== "POST" || op.read || !op.callable) return false;
  if (op.failed === true || op.created === true) return false;
  // Stryker disable next-line LogicalOperator: past the line above, relabelRefusal refuses only a basket under checkout
  if (isCheckoutBasket(op.path) || relabelRefusal(op) !== null) return false;
  // A page that sent a method-override header was not making a POST.
  if (op.headers.some((name) => METHOD_OVERRIDE.test(name))) return false;
  // Stryker disable next-line ArrayDeclaration: the stand-in is no action, account or override word
  const fields = op.body && op.body.type !== "other" ? fieldNames(op.body.fields) : [];
  // Stryker disable next-line ArrayDeclaration: the stand-in is neither `variables` nor `query`
  const top = op.body && op.body.type !== "other" ? Object.keys(op.body.fields) : [];
  // Behaviour 70: a persisted GraphQL operation sent by a bare id names no query to read.
  for (const names of [top, op.query]) {
    if (names.includes("variables") && !names.includes("query")) return false;
  }
  // The search word is the last literal segment's, whole: no literal after it names what else
  // the request does (`/search/history`, `/search/addtocart`), and a plural is a collection.
  const literals = op.path.split("/").filter((seg) => seg !== "" && !/[{}]/.test(seg));
  // Stryker disable next-line StringLiteral: no other text is a search segment either
  if (!searchSegment(literals.at(-1) ?? "")) return false;
  for (const text of [op.id, op.path]) {
    if (readsAsPaying(text) || changeText(text)) return false;
  }
  const action = (name: string) =>
    ACTION_NAMES.includes(name.toLowerCase()) ||
    ACTION_WORDS.some((word) => holds(wordsOf(name), word));
  if (fields.some(action)) return false;
  const names = [op.id, op.path, ...op.query, ...fields];
  return !names.some((name) => accountName(name) || METHOD_OVERRIDE.test(name));
}

/** What the user picked in the picker's keep, for checkPicked. */
type Picked = {
  name: string;
  purpose: unknown;
  only: readonly string[];
  readOps: readonly string[];
};

/**
 * The checks of the picker's keep (behaviour 20, decision 20), which the user made in Vimma's
 * own picker rather than an agent in a question: 1 to MAX_ONLY_IDS ids of the seen list, each
 * of an operation on the site's own hosts that Vimma can send, labels (`readOps`) only on kept
 * ids that `read_ops` turns into reads (recorded-index.ts relabelRefusal), and a purpose of one
 * printable line. Ids are never renamed: the proposal holds the description's own.
 * @param description  the seen list the picker showed
 * @param values  its kept values, which the picker listed above its purpose prompt
 * @returns `purpose`: the purpose was refused, so the prompt asks for it again
 */
export function checkPicked(
  { name, purpose, only, readOps }: Picked,
  description: RecordedDescription,
  values: KeptValues = noValues(),
): { proposal: RecordedProposal; readOps: string[] } | { error: string; purpose?: true } {
  if (typeof name !== "string" || !NAME.test(name)) {
    return { error: "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter" };
  }
  const named = new Set(only);
  if (
    named.size < MIN_PROPOSED_IDS ||
    named.size > MAX_ONLY_IDS ||
    ![...named].every((id) => typeof id === "string" && RECORDED_ID.test(id))
  ) {
    return {
      error: `a keep names ${MIN_PROPOSED_IDS} to ${MAX_ONLY_IDS} operations of the recording`,
    };
  }
  const byId = new Map(description.operations.map((op) => [op.id, op]));
  for (const id of named) {
    const problem = idProblem(description, byId, id, "kept");
    if (problem === MISSING) return { error: `the recording of ${name} has no operation "${id}"` };
    if (problem) return { error: problem };
  }
  const labels = new Set(readOps);
  for (const id of labels) {
    if (!named.has(id)) {
      return {
        error: `${typeof id === "string" && RECORDED_ID.test(id) ? id : "an id"} is labelled a read but not kept`,
      };
    }
    const why = relabelRefusal(byId.get(id)!);
    if (why) return { error: `${id}: ${why}` };
  }
  if (!isPurpose(purpose) || hasInvisible(purpose)) {
    return {
      purpose: true,
      error: `purpose must be 1 to ${MAX_PURPOSE_CHARS} printable characters on one line`,
    };
  }
  return {
    proposal: proposalOf(name, purpose, description, named, values),
    readOps: description.operations.filter((op) => labels.has(op.id)).map((op) => op.id),
  };
}

/**
 * A checked proposal of the ids `named`, reads first, each list in the description's order.
 */
function proposalOf(
  name: string,
  purpose: string,
  description: RecordedDescription,
  named: ReadonlySet<string>,
  values: KeptValues = noValues(),
): RecordedProposal {
  const chosen = description.operations.filter((op) => named.has(op.id));
  const reads = chosen.filter((op) => op.read).map((op) => op.id);
  const writes = chosen.filter((op) => !op.read).map((op) => op.id);
  return {
    name,
    site: description.site,
    purpose,
    only: [...reads, ...writes],
    reads,
    writes,
    total: description.operations.length,
    recorded: description.recorded,
    values: keptFor(values, named),
    routes: [...reads, ...writes].map((id): [string, string, string, string] => {
      const op = chosen.find((o) => o.id === id)!;
      return [id, ...routeOf(op, description.site)];
    }),
    media: [...reads, ...writes].flatMap((id) => {
      const op = chosen.find((o) => o.id === id);
      const out: MediaEntry[] = [];
      // Stryker disable next-line OptionalChaining: every id is one of `chosen`
      if (typeof op?.accept === "string") out.push([id, op.accept]);
      // Stryker disable next-line OptionalChaining: every id is one of `chosen`
      if (typeof op?.contentType === "string") out.push([id, op.contentType, "Content-Type"]);
      return out;
    }),
  };
}

/**
 * A kept media type a question names (behaviour 56): [id, type] for an `Accept`, and
 * [id, type, "Content-Type"] for a body's type.
 */
export type MediaEntry = [string, string] | [string, string, "Content-Type"];

/**
 * The media types a question names (behaviour 60), each with the ids that send it, in the order
 * first listed: `sends Accept application/x.shop+json;version=2 with search-products`, and
 * `sends Content-Type application/vnd.shop+json with add-item`. Each group is its header and
 * type, as `Accept application/json`.
 * @param media  MediaEntry
 */
export function mediaGroups(media: readonly (readonly string[])[]): [string, string[]][] {
  const groups: Map<string, string[]> = new Map();
  for (const [id, type, header = "Accept"] of media) {
    const key = `${header} ${type}`;
    groups.set(key, [...(groups.get(key) ?? []), id as string]);
  }
  return [...groups];
}

/** `n` with its thousands grouped, as `1,281`. */
const grouped = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * The operations a question lists, as `:mcp log` shows them: reads, then changes, which ask each
 * time (behaviour 26), then the searches sent by `POST` that `r` would keep as reads (behaviour
 * 68), each by its method and path.
 * @param shown  routeTexts
 * @param off  the service's name when its changes stay off once kept (decision 70)
 */
const listed = (
  reads: readonly string[],
  writes: readonly string[],
  searches: readonly (readonly [string, string, string])[],
  shown: Map<string, string>,
  off: string | null = null,
  mode: AskMode = "sends",
) => {
  const of = (ids: readonly string[]) => ids.map((id) => shown.get(id)).join(", ");
  const changes = off
    ? `${counted(writes.length, "change")}, off until :api set ${off} write on`
    : changesWord(writes.length, mode);
  return [
    ...(reads.length ? [`${counted(reads.length, "read")} (${of(reads)})`] : []),
    ...(writes.length ? [`${changes} (${of(writes)})`] : []),
    ...(searches.length
      ? [`${searchesWord(searches.length, mode)} (${of(searches.map(([id]) => id))})`]
      : []),
  ].join(" · ");
};

/**
 * What a question says of its searches sent by `POST` (behaviour 68): writes until `r` labels
 * them reads, so in the mode `start` they run as a write does (changesWord).
 */
export const searchesWord = (n: number, mode: AskMode = "sends") =>
  mode === "start"
    ? `${grouped(n)} search${n === 1 ? "" : "es"} sent by POST, ${changesAsked(n, mode)}`
    : n === 1
      ? "1 search sent by POST, asked each time unless r keeps it as a read"
      : `${grouped(n)} searches sent by POST, asked each time unless r keeps them as reads`;

/** Kept values as a question lists them: a proposal's, or those a widening carries. */
type ShownValues = {
  headers?: readonly (readonly [string, string])[];
  defaults?: readonly (readonly [string, string | number | boolean])[];
};
/** How recordedProposeWhat words its question. */
type ProposeWhatOptions = {
  lifetime?: "conversation" | "connection";
  adds?: readonly string[];
  keepWrites?: boolean;
  keeps?: boolean;
  writesOff?: boolean;
  carried?: ShownValues | null;
  signIn: "conversation" | "workspace";
  mode?: AskMode;
};

/**
 * The question's `what` (behaviours 17 and 19): the name, the site, the purpose, and every id it
 * asks about, reads first, with the count of the seen operations. A widening (`adds`, given only
 * when a service is in force) asks about the ids it adds, which `added` holds in that order.
 * `only`, `reads` and `writes` are the whole proposal's, which `:mcp request` shows.
 * @param options  `lifetime`: how long a try lasts (agent-apis behaviour 55); `keepWrites`: a widening adds a
 *   write and `write` is true after `:api keep` (keptWrite), so that its hint says the keep gives
 *   writes; `keeps`: a widening of a kept file whose `k` writes exactly what it adds (decision
 *   70); `writesOff`: a widening that adds a write and leaves `write = false` once kept, which its
 *   list says; `carried`: the values of the service in force that the added requests send
 *   (behaviour 61), which a widening's question lists as a keep's lists those it writes;
 *   `signIn`: whose sign-in the calls of the operations it adds use, said on the question when it
 *   is the agent workspace's (behaviour 19); `mode`: `[mcp] ask`, whose `start` the list of
 *   changes words (changesWord)
 */
export function recordedProposeWhat(
  proposal: RecordedProposal,
  {
    lifetime = "connection",
    adds,
    keepWrites = false,
    keeps = false,
    writesOff = false,
    carried = null,
    signIn,
    mode = "sends",
  }: ProposeWhatOptions,
) {
  const asked = adds === undefined ? null : new Set(adds);
  // The question lists what a widening adds; `reads` and `writes` stay whole, so that `:mcp
  // request` can mark each id of `only` as a read or a write.
  const reads = asked ? proposal.reads.filter((id) => asked.has(id)) : proposal.reads;
  // Behaviour 68: a widening offers no search as a read.
  const searches = asked ? [] : (proposal.searches ?? []);
  const searchIds = new Set(searches.map(([id]) => id));
  const writes = (asked ? proposal.writes.filter((id) => asked.has(id)) : proposal.writes).filter(
    (id) => !searchIds.has(id),
  );
  // Behaviour 60: the values a keep writes, before the media types and the agent's words; a
  // widening's, those of the service in force that its added requests send (decision 70).
  const values = valuesShown(asked ? carried : proposal.values);
  const sendsText = values.length
    ? ` · always sends ${values
        .slice(0, SHOWN_VALUES)
        .map(([k, v]) => `${k} ${v}`)
        .join(
          ", ",
        )}${values.length > SHOWN_VALUES ? ` and ${values.length - SHOWN_VALUES} more` : ""}, as the site did`
    : "";
  const routes = proposal.routes ?? [];
  const listedIds = [...reads, ...writes, ...searches.map(([id]) => id)];
  const shown = routeTexts(listedIds, routes);
  // A widening names the media types of the operations it adds (behaviour 60).
  const media = (proposal.media ?? []).filter(([id]) => !asked || asked.has(id));
  const sends = mediaGroups(media)
    .map(
      ([sent, ids]) =>
        ` · sends ${sent} with ${ids.length === listedIds.length ? "each" : ids.map((id) => shown.get(id) ?? id).join(", ")}`,
    )
    .join("");
  const n = reads.length + writes.length + searches.length;
  const count = `${asked ? "adds " : ""}${grouped(n)} of the ${counted(proposal.total, "request")} recorded`;
  return {
    proposal: true,
    recorded: true,
    name: proposal.name,
    site: proposal.site,
    host: proposal.site,
    purpose: proposal.purpose,
    reads: [...proposal.reads],
    writes: [...proposal.writes],
    total: proposal.total,
    only: [...proposal.only],
    // Every id of `only`, as `:mcp request` lists them all; the question names what it adds.
    media: (proposal.media ?? []).map((entry) => [...entry]),
    values,
    routes: routes.map((r) => [...r]),
    ...(searches.length ? { searches: searches.map((s) => [...s]) } : {}),
    lifetime,
    // The purpose first, in quotes and escaped, as the question has it (behaviour 17).
    detail:
      `${asked ? "adds to " : ""}${proposal.name} on ${proposal.site} for ` +
      `${JSON.stringify(proposal.purpose)}: ` +
      `${listed(reads, writes, searches, shown, asked && writesOff ? proposal.name : null, mode)}` +
      `${sendsText}${sends} · ${count}`,
    ...(asked ? { widen: true, added: [...reads, ...writes] } : {}),
    ...(asked && keepWrites && writes.length ? { keepWrites: true } : {}),
    ...(asked && keeps ? { keeps: true } : {}),
    ...(asked && writesOff && writes.length ? { writesOff: true } : {}),
    ...(signIn === "workspace" ? { signIn } : {}),
    // agent-one-question decision 7: the question says which kept changes still ask.
    ...(mode === "start" ? { mode } : {}),
  };
}

/** The counts keptWrite decides from. */
type KeptWriteCounts = { write: boolean; keptWrites: number; addedWrites: number };

/**
 * `write` after `:api keep` of a widening (behaviour 19, decision 27): `true` when the widening
 * adds a write to a file whose `only` kept none before it, so that the writes it turns on are the
 * ones its question listed; else as the file had it, so that a `write = false` the user set
 * beside writes already kept is never undone by a widening.
 * @param counts  `write`: the file's; `keptWrites`: the writes of its `only` before the keep
 *   (after `read_ops`); `addedWrites`: the writes the widening adds
 */
export const keptWrite = ({ write, keptWrites, addedWrites }: KeptWriteCounts) =>
  addedWrites > 0 && keptWrites === 0 ? true : write;

/** What recordedFileText writes of a proposal. */
type FileProposal = Pick<RecordedProposal, "site" | "purpose" | "only" | "writes"> &
  Partial<Pick<RecordedProposal, "values">>;

/**
 * The text of `apis/<name>.toml` for a keep (behaviours 18, 20 and 21, decision 27): `source`,
 * `site`, `purpose`, `only`, `read_ops` when the user relabelled writes in the picker (behaviour
 * 20), only those of `only`, and `write = true` when a kept operation is a write after those
 * labels, else `write = false`. No `proposed` line: a keep confirms the service, since the
 * proposal's question showed what `:api confirm` would. The values are the checked proposal's: no
 * other text of an agent's reaches the file (docs/security/08-config-toml.md F11).
 */
export function recordedFileText(
  proposal: FileProposal,
  // Stryker disable next-line ArrayDeclaration: no operation id holds a space (RECORDED_ID)
  { readOps = [] }: { readOps?: readonly string[] } = {},
) {
  const relabelled = readOps.filter((id) => proposal.only.includes(id));
  const writes = proposal.writes.some(
    (id) => proposal.only.includes(id) && !relabelled.includes(id),
  );
  const list = (ids: readonly string[]) => `[${ids.map((id) => tomlLiteral(id)).join(", ")}]`;
  return [
    'source = "recorded"',
    `site = ${tomlLiteral(proposal.site)}`,
    `purpose = ${tomlLiteral(proposal.purpose)}`,
    `only = ${list(proposal.only)}`,
    ...(relabelled.length ? [`read_ops = ${list(relabelled)}`] : []),
    `write = ${writes}`,
    ...table("headers", proposal.values?.headers ?? []),
    ...table("defaults", proposal.values?.defaults ?? []),
    "",
  ].join("\n");
}

/**
 * The lines of a kept value table (behaviour 59): a blank line, `[name]`, and each key and value
 * the filter kept, which passed its tests and the file reader's rules; none when it holds none.
 */
function table(name: string, entries: readonly (readonly [string, string | number | boolean])[]) {
  if (!entries.length) return [];
  const value = (v: string | number | boolean) =>
    typeof v === "string" ? tomlLiteral(v) : String(v);
  return ["", `[${name}]`, ...entries.map(([k, v]) => `${tomlLiteral(k)} = ${value(v)}`)];
}

/**
 * A proposal's kept values as its question lists them (behaviour 60): the defaults, then the
 * headers, each as [name, value as text].
 */
const valuesShown = (values: ShownValues | null | undefined): [string, string][] => [
  ...(values?.defaults ?? []).map(([k, v]): [string, string] => [k, String(v)]),
  ...(values?.headers ?? []).map(([k, v]): [string, string] => [k, v]),
];

/** How many kept values a question's detail names before it counts the rest. */
const SHOWN_VALUES = 6;

/** `n` and its noun, `1 read`, `3 writes`. */
const counted = (n: number, noun: string) => `${grouped(n)} ${noun}${n === 1 ? "" : "s"}`;

/** What recordedKeepNotice reports of a keep. */
type KeptCounts = {
  name: string;
  reads: number;
  writes: number;
  write: boolean;
  writeAllowance: boolean;
  values?: number;
  searches?: number;
  /** `[mcp] ask` in force; the mode `sends` when not given */
  mode?: AskMode;
};

/**
 * What becomes of a write in the mode `start` (docs/specs/agent-one-question.md decision 7): it
 * runs under an agent's grant unless it reads as irreversible, and `m` is offered in the mode
 * `sends` only.
 */
const UNDER_GRANT =
  "its writes run under an agent's grant, and one that deletes, sends or the like asks";

/**
 * The notice of a keep of a recorded service (behaviours 18 and 19, decision 27): what was kept
 * and, while `write` is on after it, that each write still asks, what `m` on its question does
 * and the commands that turn writes and the allowance off. Writes kept while `write` stays off
 * (a widening kept beside writes the user turned off) are said to be refused, with the command
 * that turns them on.
 * @param kept  the counts of the file's `only` after the keep, `read_ops` applied, and the file's
 *   `write` and `write_allowance` after it; `searches`: how many of the reads `r` labelled,
 *   searches sent by `POST` (behaviour 68)
 */
export function recordedKeepNotice({
  name,
  reads,
  writes,
  write,
  writeAllowance,
  values = 0,
  searches = 0,
  mode = "sends",
}: KeptCounts) {
  // Behaviour 68: the reads `r` labelled are named, and `:api` shows which they are.
  const of = searches
    ? `, ${grouped(searches)} of them ${searches === 1 ? "a search" : "searches"} sent by POST ` +
      "(:api shows them)"
    : "";
  const what = [
    ...(reads ? [`${counted(reads, "read")}${of}`] : []),
    ...(writes ? [counted(writes, "write")] : []),
  ].join(", ");
  // Behaviour 60: the values the keep wrote are counted; `:api` shows them.
  const head =
    `kept ${name}: ${what || "no operation"}` +
    `${values ? ` · ${counted(values, "value")} (:api shows them)` : ""}`;
  if (!writes) return head;
  if (!write) return `${head} · write is off, so each is refused (:api set ${name} write on)`;
  if (mode === "start") return `${head} · ${UNDER_GRANT} (:api set ${name} write off)`;
  return writeAllowance
    ? `${head} · each write asks, and m on its question allows ${RECORDED_ALLOWANCE_WRITES} more of ` +
        `its operation (:api set ${name} write off · :api set ${name} write_allowance off)`
    : `${head} · each write asks (:api set ${name} write off)`;
}

/**
 * The notice of `:api set <name> write on` on a recorded service (behaviour 26): as a keep's that
 * turns writes on (recordedKeepNotice), that each write asks, what `m` on its question allows and
 * the command that turns `m` off; with `write_allowance = false`, only that each write asks.
 * @param writeAllowance  the file's `write_allowance`
 */
export const recordedWriteOnNotice = (
  name: string,
  writeAllowance: boolean,
  mode: AskMode = "sends",
) =>
  mode === "start"
    ? `${name}: write on; ${UNDER_GRANT}`
    : writeAllowance
      ? `${name}: write on; each write asks, and m on its question allows ` +
        `${RECORDED_ALLOWANCE_WRITES} more of its operation (:api set ${name} write_allowance off)`
      : `${name}: write on; each write asks`;

/**
 * The notice of `:api set <name> write on` on a published service: each write asks in the mode
 * `sends`; in the mode `start` writes run under an agent's grant, a token service's because this
 * command wrote `write = true` (docs/specs/agent-one-question.md decision 7).
 */
export const writeOnNotice = (name: string, mode: AskMode) =>
  mode === "start"
    ? `${name}: write on; ${UNDER_GRANT}`
    : `${name}: write on; each write still asks`;
