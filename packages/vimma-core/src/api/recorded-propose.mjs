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
 * (agent/agent-prompt.mjs, docs/security/12-agents-mcp.md M90). Pure: ApiHost reads the seen
 * list and asks the gate, ConfigHost writes.
 */
import { hasInvisible } from "../agent/agent-act.mjs";
import { RECORDED_ALLOWANCE_WRITES } from "./api-allowance.mjs";
import { MAX_PURPOSE_CHARS, isPurpose } from "../config/apis-file.mjs";
import { tomlLiteral } from "../config/toml.mjs";
import {
  MAX_ONLY_IDS,
  MAX_PROPOSED_IDS,
  MIN_PROPOSED_IDS,
  RECORDED_ID,
  isOwnHost,
} from "./recorded-description.mjs";
import { relabelRefusal } from "./recorded-index.mjs";

/** @import { RecordedDescription, RecordedOperation } from "./recorded-description.mjs" */

export { MAX_ONLY_IDS };

/** A service's name (apis-file.mjs, NAME; agent-apis behaviour 2). */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

/**
 * A proposal as checkRecordedProposal accepted it.
 * @typedef {object} RecordedProposal
 * @property {string} name
 * @property {string} site  the description's registrable domain
 * @property {string} purpose
 * @property {string[]} only  the proposed ids, reads first, each list in the description's order;
 *   a widening's holds the ids in force too
 * @property {string[]} reads
 * @property {string[]} writes
 * @property {number} total  the seen operations of the description
 * @property {string} recorded  the description's day
 * @property {[string, string][]} media  each proposed operation's kept `Accept`, as
 *   [id, media type], in the order of `only` (behaviour 56): the question names them
 * @property {KeptValues} values  the values the site sent every time that a keep writes
 *   (behaviours 59 and 60): the seen list's, none for a widening, whose keep writes none
 */

/**
 * The values the filter of behaviours 57 and 58 kept beside a seen list.
 * @typedef {{ headers: [string, string][], defaults: [string, string | number | boolean][],
 *   more: number }} KeptValues
 */

/** No kept value. @returns {KeptValues} */
const noValues = () => ({ headers: [], defaults: [], more: 0 });

/**
 * Behaviour 16's checks, before anything is asked: no `spec` or `base`, a description of that
 * name whose recording has stopped, 1 to 20 of its ids, each of an operation on the site's own
 * hosts that Vimma can send, and a purpose of one printable line. A proposal that names a service
 * in force widens it (behaviour 19) and must add an id.
 * @param {{ name: unknown, purpose: unknown, only: unknown, spec?: unknown, base?: unknown }} args
 * @param {{ description: RecordedDescription | null, running: boolean,
 *   inForce: readonly string[] | null, constants?: KeptValues | null }} state  `description`:
 *   the seen list or the kept description of that name; `running`: a recording of that name
 *   still runs; `inForce`: the ids already approved for this agent, or null; `constants`: the
 *   seen list's kept values
 * @returns {{ proposal: RecordedProposal, adds: string[] } | { error: string }}
 *   `adds`: the ids the proposal adds to those in force, every id without a service in force. For
 *   a widening, `proposal.only` is the widened list, the ids in force and the added ones (as
 *   api-propose.mjs's Widening holds it), at most MAX_ONLY_IDS. The host passes `inForce` only for
 *   a service of this name made from this description: a new recording replaces the seen list
 *   (behaviour 14), and a try of the old one is not widened by a proposal of the new one.
 */
export function checkRecordedProposal({ name, purpose, only, spec, base }, state) {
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
  const named = new Set(/** @type {string[]} */ (only));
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
  if (inForce === null) return { proposal, adds: proposal.only };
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
 * @param {RecordedDescription} description
 * @param {ReadonlyMap<string, RecordedOperation>} byId  the description's operations
 * @param {string} id @param {"proposed" | "kept"} verb
 * @returns {string | null}
 */
function idProblem(description, byId, id, verb) {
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
 * The checks of the picker's keep (behaviour 20, decision 20), which the user made in Vimma's
 * own picker rather than an agent in a question: 1 to MAX_ONLY_IDS ids of the seen list, each
 * of an operation on the site's own hosts that Vimma can send, labels (`readOps`) only on kept
 * ids that `read_ops` turns into reads (recorded-index.mjs relabelRefusal), and a purpose of one
 * printable line. Ids are never renamed: the proposal holds the description's own.
 * @param {{ name: string, purpose: unknown, only: readonly string[],
 *   readOps: readonly string[] }} picked
 * @param {RecordedDescription} description  the seen list the picker showed
 * @param {KeptValues} [values]  its kept values, which the picker listed above its purpose prompt
 * @returns {{ proposal: RecordedProposal, readOps: string[] } | { error: string,
 *   purpose?: true }}  `purpose`: the purpose was refused, so the prompt asks for it again
 */
export function checkPicked({ name, purpose, only, readOps }, description, values = noValues()) {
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
    const why = relabelRefusal(/** @type {RecordedOperation} */ (byId.get(id)));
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
 * @param {string} name @param {string} purpose @param {RecordedDescription} description
 * @param {ReadonlySet<string>} named @param {KeptValues} [values]
 * @returns {RecordedProposal}
 */
function proposalOf(name, purpose, description, named, values = noValues()) {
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
    values: structuredClone(values),
    media: [...reads, ...writes].flatMap((id) => {
      const accept = chosen.find((op) => op.id === id)?.accept;
      return typeof accept === "string" ? [/** @type {[string, string]} */ ([id, accept])] : [];
    }),
  };
}

/**
 * The media types a question names (behaviour 60), each with the ids that send it, in the order
 * first listed: `sends Accept application/x.shop+json;version=2 with search-products`.
 * @param {readonly (readonly [string, string])[]} media  [id, media type]
 * @returns {[string, string[]][]}
 */
export function mediaGroups(media) {
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const [id, type] of media) groups.set(type, [...(groups.get(type) ?? []), id]);
  return [...groups];
}

/** `n` with its thousands grouped, as `1,281`. @param {number} n */
const grouped = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * The operations a question lists, as `:mcp log` shows them: reads, then writes, which ask each
 * time (behaviour 26).
 * @param {readonly string[]} reads @param {readonly string[]} writes
 */
const listed = (reads, writes) =>
  [
    ...(reads.length ? [`${reads.join(", ")} (reads)`] : []),
    ...(writes.length ? [`${writes.join(", ")} (writes, asked)`] : []),
  ].join("; ");

/**
 * The question's `what` (behaviours 17 and 19): the name, the site, the purpose, and every id it
 * asks about, reads first, with the count of the seen operations. A widening (`adds`, given only
 * when a service is in force) asks about the ids it adds, which `added` holds in that order.
 * `only`, `reads` and `writes` are the whole proposal's, which `:mcp request` shows.
 * @param {RecordedProposal} proposal
 * @param {{ lifetime?: "conversation" | "connection", adds?: readonly string[],
 *   keepWrites?: boolean, signIn: "conversation" | "workspace" }} options
 *   `lifetime`: how long a try lasts (agent-apis behaviour 55); `keepWrites`: a widening adds a
 *   write and `write` is true after `:api keep` (keptWrite), so that its hint says the keep gives
 *   writes; `signIn`: whose sign-in the calls of the operations it adds use, said on the question
 *   when it is the agent workspace's (behaviour 19)
 */
export function recordedProposeWhat(
  proposal,
  { lifetime = "connection", adds, keepWrites = false, signIn },
) {
  const asked = adds === undefined ? null : new Set(adds);
  // The question lists what a widening adds; `reads` and `writes` stay whole, so that `:mcp
  // request` can mark each id of `only` as a read or a write.
  const reads = asked ? proposal.reads.filter((id) => asked.has(id)) : proposal.reads;
  const writes = asked ? proposal.writes.filter((id) => asked.has(id)) : proposal.writes;
  // Behaviour 60: the values a keep writes, before the media types and the agent's words.
  const values = asked ? [] : valuesShown(proposal.values);
  const keeps = values.length
    ? ` · keeps ${grouped(values.length)} value${values.length === 1 ? "" : "s"} the site sent ` +
      `every time: ${values
        .slice(0, SHOWN_VALUES)
        .map(([k, v]) => `${k} ${v}`)
        .join(
          ", ",
        )}${values.length > SHOWN_VALUES ? ` and ${values.length - SHOWN_VALUES} more` : ""}`
    : "";
  // A widening names the media types of the operations it adds (behaviour 60).
  const media = (proposal.media ?? []).filter(([id]) => !asked || asked.has(id));
  const sends = mediaGroups(media)
    .map(([type, ids]) => ` · sends Accept ${type} with ${ids.join(", ")}`)
    .join("");
  const count =
    `${asked ? "adds " : ""}${grouped(reads.length + writes.length)} of ` +
    `${grouped(proposal.total)} operation${proposal.total === 1 ? "" : "s"}`;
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
    media: (proposal.media ?? []).map(([id, type]) => [id, type]),
    values,
    lifetime,
    // The purpose last and in quotes, after Vimma's own facts (agent-apis review of Delivery 11).
    detail:
      `${proposal.name} (recorded) on ${proposal.site} · ${count}: ${listed(reads, writes)}` +
      `${keeps}${sends} · for ${JSON.stringify(proposal.purpose)}`,
    ...(asked ? { widen: true, added: [...reads, ...writes] } : {}),
    ...(asked && keepWrites && writes.length ? { keepWrites: true } : {}),
    ...(signIn === "workspace" ? { signIn } : {}),
  };
}

/**
 * `write` after `:api keep` of a widening (behaviour 19, decision 27): `true` when the widening
 * adds a write to a file whose `only` kept none before it, so that the writes it turns on are the
 * ones its question listed; else as the file had it, so that a `write = false` the user set
 * beside writes already kept is never undone by a widening.
 * @param {{ write: boolean, keptWrites: number, addedWrites: number }} counts  `write`: the
 *   file's; `keptWrites`: the writes of its `only` before the keep (after `read_ops`);
 *   `addedWrites`: the writes the widening adds
 */
export const keptWrite = ({ write, keptWrites, addedWrites }) =>
  addedWrites > 0 && keptWrites === 0 ? true : write;

/**
 * The text of `apis/<name>.toml` for a keep (behaviours 18, 20 and 21, decision 27): `source`,
 * `site`, `purpose`, `only`, `read_ops` when the user relabelled writes in the picker (behaviour
 * 20), only those of `only`, and `write = true` when a kept operation is a write after those
 * labels, else `write = false`. No `proposed` line: a keep confirms the service, since the
 * proposal's question showed what `:api confirm` would. The values are the checked proposal's: no
 * other text of an agent's reaches the file (docs/security/08-config-toml.md F11).
 * @param {Pick<RecordedProposal, "site" | "purpose" | "only" | "writes"> & Partial<Pick<RecordedProposal, "values">>} proposal
 * @param {{ readOps?: readonly string[] }} [options]
 */
export function recordedFileText(proposal, { readOps = [] } = {}) {
  const relabelled = readOps.filter((id) => proposal.only.includes(id));
  const writes = proposal.writes.some(
    (id) => proposal.only.includes(id) && !relabelled.includes(id),
  );
  const list = (/** @type {readonly string[]} */ ids) =>
    `[${ids.map((id) => tomlLiteral(id)).join(", ")}]`;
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
 * @param {string} name @param {readonly (readonly [string, string | number | boolean])[]} entries
 */
function table(name, entries) {
  if (!entries.length) return [];
  const value = (/** @type {string | number | boolean} */ v) =>
    typeof v === "string" ? tomlLiteral(v) : String(v);
  return ["", `[${name}]`, ...entries.map(([k, v]) => `${tomlLiteral(k)} = ${value(v)}`)];
}

/**
 * A proposal's kept values as its question lists them (behaviour 60): the defaults, then the
 * headers, each as [name, value as text].
 * @param {KeptValues | undefined} values @returns {[string, string][]}
 */
const valuesShown = (values) => [
  ...(values?.defaults ?? []).map(([k, v]) => /** @type {[string, string]} */ ([k, String(v)])),
  ...(values?.headers ?? []).map(([k, v]) => /** @type {[string, string]} */ ([k, v])),
];

/** How many kept values a question's detail names before it counts the rest. */
const SHOWN_VALUES = 6;

/** `n` and its noun, `1 read`, `3 writes`. @param {number} n @param {string} noun */
const counted = (n, noun) => `${grouped(n)} ${noun}${n === 1 ? "" : "s"}`;

/**
 * The notice of a keep of a recorded service (behaviours 18 and 19, decision 27): what was kept
 * and, while `write` is on after it, that each write still asks, what `m` on its question does
 * and the commands that turn writes and the allowance off. Writes kept while `write` stays off
 * (a widening kept beside writes the user turned off) are said to be refused, with the command
 * that turns them on.
 * @param {{ name: string, reads: number, writes: number, write: boolean,
 *   writeAllowance: boolean, values?: number }} kept  the counts of the file's `only` after the keep, `read_ops`
 *   applied, and the file's `write` and `write_allowance` after it
 */
export function recordedKeepNotice({ name, reads, writes, write, writeAllowance, values = 0 }) {
  const what = [
    ...(reads ? [counted(reads, "read")] : []),
    ...(writes ? [counted(writes, "write")] : []),
  ].join(", ");
  // Behaviour 60: the values the keep wrote are counted; `:api` shows them.
  const head =
    `kept ${name}: ${what || "no operation"}` +
    `${values ? ` · ${counted(values, "value")} (:api shows them)` : ""}`;
  if (!writes) return head;
  if (!write) return `${head} · write is off, so each is refused (:api set ${name} write on)`;
  return writeAllowance
    ? `${head} · each write asks, and m on its question allows ${RECORDED_ALLOWANCE_WRITES} more of ` +
        `its operation (:api set ${name} write off · :api set ${name} write_allowance off)`
    : `${head} · each write asks (:api set ${name} write off)`;
}

/**
 * The notice of `:api set <name> write on` on a recorded service (behaviour 26): as a keep's that
 * turns writes on (recordedKeepNotice), that each write asks, what `m` on its question allows and
 * the command that turns `m` off; with `write_allowance = false`, only that each write asks.
 * @param {string} name @param {boolean} writeAllowance  the file's `write_allowance`
 */
export const recordedWriteOnNotice = (name, writeAllowance) =>
  writeAllowance
    ? `${name}: write on; each write asks, and m on its question allows ` +
      `${RECORDED_ALLOWANCE_WRITES} more of its operation (:api set ${name} write_allowance off)`
    : `${name}: write on; each write asks`;
