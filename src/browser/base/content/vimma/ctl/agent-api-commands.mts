/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent role's API commands (docs/specs/agent-apis.md, docs/specs/recorded-apis.md,
// docs/specs/agent-export.md): find a service's operations (`agent-api-find`), call one or a
// batch (`agent-api-call`), propose a service (`agent-api-propose`), record one
// (`agent-api-record`) and save a reply (`agent-save`), with the rates, allowances and sign-in
// questions around them. agent-commands.mts runs them (runAgentCommand) and lends them its
// question (`ask`, lendApiCommands).

import { API_RATE, CallRate, isBuiltinConn, wrapUntrusted } from "../core/agent.mjs";
import { nextStep, PAY_WAITING } from "../core/agent-results.mjs";
import { needsWords, serviceFileName } from "../core/apis-file.mjs";
import {
  ApiAgentError,
  callAsk,
  callWhat,
  derivedReadWhat,
  findResult,
  findWhat,
  noSiteCookie,
  recordedFindResult,
  recordedRow,
  requestText,
  savedLine,
  serviceRow,
  signInAskDue,
  signInContainer,
  signInWhat,
  signInWord,
  writeRecord,
} from "../core/api-agent.mjs";
import { buildRecordedRequest, pendingRefusal } from "../core/recorded-request.mjs";
import { needsCookie } from "../core/recorded-description.mjs";
import { notCoveredText } from "../core/recorded-uncovered.mjs";
import { derivedReads } from "../core/recorded-derive.mjs";
import { staleError } from "../core/recorded-drift.mjs";
import { recordedProposeWhat } from "../core/recorded-propose.mjs";
import {
  ApiProposeError,
  PROPOSALS_PER_CONNECTION,
  PROPOSE_RATE,
  checkProposal,
  proposeWhat,
  takenAs,
} from "../core/api-propose.mjs";
import { addressForAgent, ApiRequestError, buildRequest, readKey } from "../core/api-request.mjs";
import {
  BATCH_PACE_MS,
  IdempotencyKeys,
  batchCap,
  batchItemWhat,
  batchResult,
  batchSummary,
  batchWhat,
  buildBatch,
  buildRecordedBatch,
} from "../core/api-batch.mjs";
import {
  allowanceNotice,
  allowanceOffer,
  allowanceOutcome,
  coveredBy,
  allowancePath,
  batchAsk,
  writeAsk,
  writeKey,
} from "../core/api-allowance.mjs";
import { paidWriteNotice, paidWriteRefusal } from "../core/agent-handoff.mjs";
import { isRead, shownPath } from "../core/openapi-index.mjs";
import { ApiReplyError, parseFields, replyCap } from "../core/api-reply.mjs";
import { ApiHost } from "../services/ApiHost.sys.mjs";
import { ApiRecorder } from "../services/ApiRecorder.sys.mjs";
import { BATCH_WAIT_MAX_MS, pauseNotice } from "../core/api-rate.mjs";
import { recordStartedNotice, tokenRefusedNotice } from "../core/api-services.mjs";
import { RECORD_RATE, RECORD_STARTS, RecordAsks } from "../core/record-ask.mjs";
import {
  clientName,
  notSignedInNotice,
  notSignedInWhy,
  refusedNotice,
  offersKeep,
  sharedSignInNotice,
  staleNotice,
  staleWhy,
} from "../core/agent-prompt.mjs";
import {
  SAVE_MAX_CHARS,
  SAVE_TOOL,
  SaveError,
  prepareSave,
  saveWhat,
} from "../core/agent-save.mjs";
import { downloadSavedNotice, formatBytes } from "../core/agent-downloads.mjs";
import { MAX_RETRY_AFTER } from "../core/control.mjs";
import { McpHost } from "../host/mcp-ops.mjs";
import { WorkspaceStore } from "../workspaces/WorkspaceStore.sys.mjs";
import { AgentDownloads } from "./AgentDownloads.sys.mjs";
import { AgentGate } from "../host/AgentGate.sys.mjs";
import { AgentError, denied } from "./agent-errors.mjs";
import { agentWorkspace, findAgentTab, sameAgentWorkspace, siteOfTab } from "./agent-tabs.mjs";
import { siteOfUrl } from "./agent-sites.mjs";
import type { ConnId } from "../core/agent.mjs";
import type { ApiCallKind } from "../core/api-rate.mjs";
import type { ApiService } from "../core/apis-file.mjs";
import type { FindOutcome, FindRow } from "../core/api-agent.mjs";
import type { AgentArgs } from "../core/control.mjs";
import type { AgentConn, ApiLent } from "./agent-commands.mjs";
import type { GateWhat } from "../host/AgentGate.sys.mjs";

type LazyName = "clearTimeout" | "setTimeout";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

// What agent-commands.mts lends these commands: its question, `ask`, and the helpers around
// it. lendApiCommands sets them when that module loads, before any command can run, so that this
// module imports nothing from agent-commands.mts at run time and the two load in one order.
let ask: ApiLent["ask"];
let askAddress: ApiLent["askAddress"];
let currentCtl: ApiLent["currentCtl"];
let granted: ApiLent["granted"];
let rateDenied: ApiLent["rateDenied"];

let borrowed = false;
/** Called once, by agent-commands.mts; a second call would replace the question, so it throws. */
export function lendApiCommands(lent: ApiLent) {
  if (borrowed) throw new Error("lendApiCommands was called again");
  borrowed = true;
  ({ ask, askAddress, currentCtl, granted, rateDenied } = lent);
}

/**
 * A call's `what.write` (its body's fields as its question shows them), for a covered write's
 * notice (agent-apis behaviour 42); undefined for a `what` without one.
 */
const writeOf = (what: object) => (what as { write?: unknown }).write;
/**
 * The API tools' rates, each service's pause and the loop breaker (agent-apis behaviours 47 to 49):
 * ApiHost's one instance, since a service's counts and pause hold across connections.
 */
export const apiRates = ApiHost.rates;
/** `[mcp] api_per_minute` in force, read at every call. */
const apiPerMinute = () => McpHost.config?.apiPerMinute ?? API_RATE.max;

/**
 * The `busy` denial of an API rate, a service's pause or the loop breaker (agent-apis behaviours
 * 47 to 49). The message says the whole wait; `retryAfter` is held to the protocol's minute, so
 * an agent told to wait longer is told again when it calls back.
 */
function apiBusy(
  conn: ConnId,
  { message, retryAfter, loop }: import("../core/api-rate.mjs").ApiRefusal,
) {
  const wait = Math.min(MAX_RETRY_AFTER, Math.max(1, Math.ceil(retryAfter)));
  const e = new AgentError(
    "denied",
    message,
    "busy",
    currentCtl.has(conn) || isBuiltinConn(conn) ? wait : undefined,
  );
  e.noRetry = !!loop;
  return e;
}
/**
 * Each connection's `agent-api-propose`, at most PROPOSE_RATE a minute and
 * PROPOSALS_PER_CONNECTION in all, counted before anything is checked or asked (agent-apis
 * behaviour 22): a steered agent cannot wear the user down with questions.
 */
export const proposals = new CallRate(PROPOSE_RATE);
/** each connection's proposals so far */
export const proposalCounts: Map<ConnId, number> = new Map();
/**
 * Each caller's `agent-api-record` starts, at most RECORD_RATE a minute and RECORD_STARTS in a
 * conversation's task or on an MCP connection, counted before anything is checked or asked, and
 * the sites whose start the user answered no in that task or connection
 * (docs/specs/recorded-apis.md behaviour 49, decision 33).
 */
export const recordStarts = new CallRate(RECORD_RATE);
export const recordAsks = new RecordAsks();
/**
 * The entries each connection's own proposal wrote, as `name origin` (agent-apis behaviour 25):
 * that connection is not asked again at their first call. Forgotten with the connection.
 */
export const proposedHere: Map<ConnId, Set<string>> = new Map();

/**
 * The rest of a proposal that names a service in force for this agent (docs/specs/agent-apis.md
 * behaviours 37 and 55, decision 48), after the question of any command for an agent without a
 * grant: refused as taken when it adds nothing, refused with the description's tags above 100
 * operations or for an entry that keeps none, and otherwise asked every time, under any grant,
 * with `t` and `n` alone (a checkpoint), showing the operations it adds, what the service may do
 * and the purpose. After `t` the widened service is in force for this connection alone, as a try
 * is; `:api keep` writes it.
 * @param before  the question asked before, for the log
 */
async function widenService(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  proposal: import("../core/api-propose.mjs").Proposal,
  before: Record<string, unknown>,
): Promise<{ widened: string; operations: number; tried?: undefined; added?: undefined }> {
  const tool = "vimma_api_propose";
  const prepared = await ApiHost.prepareWidening(proposal, conn);
  refuseProposal(conn, before);
  if ("taken" in prepared) {
    AgentGate.note(conn, tool, before, "stopped", "not asked");
    throw new AgentError("invalid-args", prepared.taken);
  }
  if ("error" in prepared) {
    AgentGate.note(conn, tool, before, "stopped", "not asked");
    throw new AgentError("failed", nextStep(prepared.error, TELL));
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed, so nothing was asked: call it again");
  }
  const what = proposeWhat(proposal, {
    lifetime: isBuiltinConn(conn) ? "conversation" : "connection",
    widen: prepared.widen,
    access: prepared.access,
  });
  const outcome = await ask(conn, "agent-api-propose", what, state, rid, { always: true });
  refuseProposal(conn, what);
  // Decision 48: only `t` answers a widening (the gate refuses `k` there too).
  if (outcome.choice !== "try") {
    AgentGate.note(conn, tool, what, "stopped", "no answer");
    throw new AgentError(
      "failed",
      "the user did not answer whether to try it: ask the user before you propose it again",
    );
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed, so nothing was tried: call it again");
  }
  const done = ApiHost.tryWidening(proposal, prepared, conn, state.agent?.client ?? "an agent");
  if ("error" in done) {
    AgentGate.note(conn, tool, what, "stopped", "not tried");
    throw new AgentError("failed", nextStep(done.error, TELL));
  }
  AgentGate.note(conn, tool, what, "tried");
  // Behaviour 25: the question showed base whole, so this connection is not asked again at the
  // service's first call.
  let mine = proposedHere.get(conn);
  if (!mine) proposedHere.set(conn, (mine = new Set()));
  mine.add(`${proposal.name} ${proposal.origin}`);
  return { widened: proposal.name, operations: done.operations };
}

/**
 * What `agent-api-propose` returns (agent-apis behaviours 24, 31 and 55): the name added, tried or
 * widened, its operations, and for a recording (recorded-apis behaviours 18 and 44) the marker
 * and whose sign-in its calls use.
 */
type ProposeOutcome = {
  tried?: string;
  added?: string;
  widened?: string;
  operations: number;
  recorded?: true;
  sign_in?: "workspace" | "conversation" | "shared";
};

/** The day's cap of a recorded service's reads in force (recorded-apis behaviours 33 to 35). */
const recordedReadsPerDay = () => McpHost.config?.recordedReadsPerDay ?? 1000;
/** The day's cap of a recorded service's writes in force (behaviours 33 to 35). */
const recordedWritesPerDay = () => McpHost.config?.recordedWritesPerDay ?? 200;

/**
 * What the read Vimma makes for a derived value of the write `forId` needs of its caller
 * (docs/specs/recorded-apis.md behaviour 27, decision 12): it counts as a read of `conn` towards
 * the rates (agent-apis behaviour 47) and the day's cap of reads, and it is a `:mcp log` row of
 * Vimma's own; its reply goes to no agent (ApiHost.call).
 */
function ownRead(
  conn: ConnId,
  service: ApiService,
  forId: string,
): import("../services/ApiHost.sys.mjs").DerivedRead {
  return {
    cap: recordedReadsPerDay,
    take: () => {
      const kind = service.proposed ? "proposed-read" : "read";
      const taken = apiRates.take(kind, conn, service, Date.now(), apiPerMinute());
      return "slot" in taken ? { release: () => apiRates.release(taken.slot) } : { refusal: taken };
    },
    note: (request, outcome, why) =>
      AgentGate.note(conn, "vimma_api_call", derivedReadWhat(request, forId), outcome, why),
  };
}

/**
 * Whether the reads a call's derived values need would pass the day's cap of reads (behaviours
 * 27 and 33), checked before anything is asked as the call's own cap is, with `own` reads of the
 * call itself counted beside them; null when they fit.
 */
function derivedReadsOver(
  name: string,
  requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[],
  own: number = 0,
) {
  // A parameter's read and a header's are made apart, also when they are the same (behaviour 63).
  const n = requests.reduce(
    (sum, r) =>
      sum +
      derivedReads(r.recorded?.derived ?? []).length +
      derivedReads(r.recorded?.pending ?? []).length,
    0,
  );
  return n ? ApiHost.recordedOver(name, "read", recordedReadsPerDay(), n + own) : null;
}

/**
 * How a recorded call is counted towards agent-apis behaviour 47's rates so far: as a read until
 * its operation says it writes, then as a write (or a batch's writes), once.
 */
type Rated = { kind: "read" | "write"; slot: import("../core/api-rate.mjs").ApiSlot };

/**
 * Counts a recorded write (or a batch's `n`) towards the write rate in place of the read it was
 * counted as (agent-apis behaviour 47); already a write, it is left as it is.
 */
function rateAsWrite(
  conn: ConnId,
  service: ApiService,
  rated: Rated,
  n: number,
  busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError,
): Rated {
  if (rated.kind === "write") return rated;
  apiRates.release(rated.slot);
  const taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute(), n);
  if (!("slot" in taken)) throw busy(taken);
  return { kind: "write", slot: taken.slot };
}

/**
 * The container a recorded service's call is made in, by its words (recorded-apis behaviours 24
 * and 43, decision 25): the agent workspace's own for an MCP agent, and for a conversation while
 * the service's file says `shared_sign_in = true`; else the conversation's own, NO_CONTAINER
 * (none) when it has none yet, which holds no cookie. It is never made here: a call sends
 * nothing from a container that holds no cookie for the site.
 */
function recordedContainer(
  conn: ConnId,
  service: ApiService,
): { signIn: "conversation" | "workspace"; userContextId: number } {
  const signIn = signInContainer(service, { conversation: isBuiltinConn(conn) });
  const shared = WorkspaceStore.agent?.userContextId;
  if (signIn === "workspace") {
    if (typeof shared !== "number" || shared <= 0) {
      throw new AgentError(
        "failed",
        "there is no agent workspace in Vimma (containers off?): ask the user to turn " +
          "containers on, then try again",
      );
    }
    return { signIn, userContextId: shared };
  }
  return { signIn, userContextId: agentWorkspace(conn).userContextId };
}

/**
 * The one sign-in question of each recorded service that waits (docs/specs/recorded-apis.md
 * behaviour 41), by the service's name: its answer as the line it wrote, `unanswered` for a
 * question that ended without one (a stop, a timeout), `changed` when the file changed while it
 * waited, `failed` when the line could not be written.
 */
const signInAsks: Map<
  string,
  Promise<"yes" | "no" | "unanswered" | "changed" | "failed">
> = new Map();

/**
 * Each conversation's task's marks (recorded-apis behaviours 41 and 44): the services whose
 * sign-in question ended unanswered in that task, which it does not ask again, and those whose
 * notice it showed, once a task.
 */
export const signInTasks: Map<
  ConnId,
  { task: number; unanswered: Set<string>; told: Set<string> }
> = new Map();

/** `conn`'s marks for the task it runs now. */
function taskMarks(conn: ConnId) {
  const task = AgentGate.taskNumber(conn);
  let marks = signInTasks.get(conn);
  if (!marks || marks.task !== task) {
    marks = { task, unanswered: new Set(), told: new Set() };
    signInTasks.set(conn, marks);
  }
  return marks;
}

/**
 * Behaviour 44's notice, in Vimma's own interface only and once for each task: the
 * conversation is not signed in on the site, and the two remedies. It names `shared_sign_in`,
 * so it never reaches a tool result or a model.
 */
function tellNotSignedIn(conn: ConnId, service: ApiService) {
  const marks = taskMarks(conn);
  if (marks.told.has(service.name)) return;
  marks.told.add(service.name);
  AgentGate.notify(notSignedInNotice(service.name, service.site));
}

/**
 * Behaviour 41's question for `service`, raised by `request` (one read or write, or every
 * request of a batch, so that the question says how many a `y` lets through): asked under any
 * grant with `y` and `n` only, a checkpoint that waits while the
 * conversation's task runs. `y` writes `shared_sign_in = true` and `n` writes `false`, each
 * only while the file is as it was when asked; the gate shows the notice of each. At most one
 * waits for a service: another call that would raise it waits for that answer, and is
 * withdrawn by its own stop.
 * The answer's notice is shown here, once the line is written, so that it says what the file
 * holds.
 * @param rev  the service's revision when `service` was read
 */
async function askSignIn(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  service: ApiService,
  request: Parameters<typeof signInWhat>[1],
  rev: number,
): Promise<"yes" | "no" | "unanswered" | "changed" | "failed" | "withdrawn"> {
  const name = service.name;
  const waiting = signInAsks.get(name);
  if (!waiting) {
    const write = async (on: boolean) => {
      const r = await ApiHost.setSharedSignIn(name, on, { rev });
      if ("error" in r) {
        AgentGate.notify(
          r.changed
            ? `${name}: the file changed while the question waited; nothing was written`
            : `${name}: the answer could not be kept; nothing was written`,
        );
        return r.changed ? "changed" : "failed";
      }
      AgentGate.notify(sharedSignInNotice(name, r.site, on));
      return on ? "yes" : "no";
    };
    const asked = (async () => {
      try {
        await ask(conn, "agent-api-call", signInWhat(service, request), state, rid, {
          always: true,
        });
      } catch (e) {
        if (!(e instanceof AgentError)) throw e;
        return e.reason === "user" ? write(false) : "unanswered";
      }
      return write(true);
    })();
    signInAsks.set(name, asked);
    try {
      return await asked;
    } finally {
      if (signInAsks.get(name) === asked) signInAsks.delete(name);
    }
  }
  // A call that waits for another's question: its own stop withdraws it.
  const withdrawn: Promise<"withdrawn"> = new Promise((resolve) => {
    if (rid !== undefined) (state.cancels ??= new Map()).set(rid, () => resolve("withdrawn"));
  });
  try {
    return await Promise.race([waiting, withdrawn]);
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
  }
}

/**
 * How many of a recorded service's operations in force are marked stale (recorded-apis behaviour
 * 29); 0 when its description cannot be read, which its calls say themselves. Read through
 * ApiHost.recordedCall, which loads the marks kept in the profile, so that the first find after
 * a restart counts them too.
 */
async function staleInForce(service: ApiService, conn: ConnId) {
  const rc = await ApiHost.recordedCall(service.name, conn);
  if ("error" in rc) return 0;
  return (service.only ?? []).filter((id) => ApiHost.isStale(service.name, rc.description, id))
    .length;
}

/*
 * The next steps the service layer's texts gain when they come without one (nextStep): one whose
 * words the user's `:api` commands share, or one a later change adds (agent-browser-parity
 * behaviour 2).
 */
const TELL = "tell the user";
const TELL_OR_SITE = "tell the user, or use the site's pages";
const LATER = "try again later, or use the service's pages";
const FIND = "call vimma_api_find with other words";

/** Why a recorded call was refused, in a few words of its notice (behaviour 24). */
const OFF_WHY = "you turned it off (:api)";
const UNREAD_WHY = "its recording could not be read";
const ARGS_WHY = "the agent's arguments do not fit the operation";
const PENDING_WHY = "it needs a value Vimma reads from the site only under a grant";
const readsOnlyWhy = (name: string) => `it reads only until you keep it (:api keep ${name})`;

/**
 * The operations whose stale mark the user was told of, by the description they were marked
 * under (behaviour 29): two calls sent before either reply marked the operation each come back
 * stale, and the mark is said once. A new recording is a new description, so its marks are said
 * again.
 */
const staleTold: WeakMap<object, Set<string>> = new WeakMap();

/** The notice of an operation's stale mark, once for its description. */
function tellStale(
  service: ApiService,
  description: object,
  op: { id: string; method: string; path: string },
) {
  const told = staleTold.get(description) ?? new Set();
  staleTold.set(description, told);
  if (told.has(op.id)) return;
  told.add(op.id);
  AgentGate.notify(staleNotice(service.name, service.site ?? "", op.method, op.path));
}

/**
 * The refusal of a recorded call or batch before anything is sent (recorded-apis behaviour 24):
 * M1's question first for an agent without a grant (RA8), so that it learns nothing of the
 * recording before the user answers; then the tool error. The user is told the call was not
 * made, where, and `why`: under a grant by the gate's notice of the call, which reads the
 * reason in its `what`; after an answer by a notice of its own, since no notice of the gate
 * follows a yes, and in a conversation by its transcript's line.
 */
function recordedRefusal(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  service: ApiService,
): (code: string, message: string, why: string) => Promise<never> {
  return async (code, message, why) => {
    const what = {
      service: service.name,
      detail: service.name,
      host: service.site ?? "",
      refused: why,
    };
    const outcome = await ask(conn, "agent-api-call", what, state, rid);
    // A conversation's transcript has the line already (docs/specs/builtin-agent.md Behaviour 12).
    if (outcome.answered && !isBuiltinConn(conn)) AgentGate.notify(refusedNotice(what));
    throw new AgentError(code, message);
  };
}

/** Why a refused write that pays was not called, as a recorded call's refusal says (M128). */
const PAID_WHY = "it reads as a payment, and Vimma never lets an agent pay";

/**
 * A write through a service that reads as paying (docs/specs/agent-one-question.md decision 7;
 * security.md M128): refused for every agent, in both modes, with or without a grant, before
 * anything is asked or sent; the grant stays as it was. It has no tab to hand over, so the user
 * is told by a notice that names the agent and the service, and `:mcp log` has its row. Named
 * by the service's name and the operation id the agent passed, never the description's words.
 * @param item  the place of the paying item of a batch, which is refused whole
 * @returns the error to throw
 */
function refusePaidWrite(
  conn: ConnId,
  state: AgentConn,
  what: GateWhat,
  service: ApiService,
  operation: string,
  item?: number,
) {
  const text = paidRefusalText(service, operation, item);
  // An agent the user has not allowed, or has muted, makes no notice and no log row (M1), so
  // that it cannot fill the user's screen with them.
  if (!AgentGate.grantInForce(conn)) return new AgentError("failed", nextStep(text, TELL_OR_SITE));
  AgentGate.note(conn, "vimma_api_call", what, "paid-write");
  AgentGate.notify(
    paidWriteNotice({
      who: clientName(state.agent ?? { client: "" }),
      service: service.name,
      site: service.site ?? "",
    }),
  );
  return new AgentError("failed", nextStep(text, TELL_OR_SITE));
}

/**
 * The text of a refused write that pays (refusePaidWrite, and a recorded call's refusal after
 * M1's question), which ends in its own next step; nextStep keeps it.
 */
function paidRefusalText(service: ApiService, operation: string, item?: number) {
  const text = paidWriteRefusal({
    service: service.name,
    operation,
    ...(item === undefined ? {} : { item }),
  });
  return text;
}

/** What `:mcp log` names of a refused write before its question was made: service and host. */
const paidWhat = (
  service: ApiService,
  request: Readonly<import("../core/api-request.mjs").ApiRequest> | undefined,
): GateWhat => ({
  service: service.name,
  detail: service.name,
  host: service.site ?? (request ? new URL(request.url).host : ""),
});

/** Each request of a published batch with its operation, as batchAsk reads them. */
const itemsOf = (
  index: import("../core/openapi-index.mjs").ApiIndex,
  requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[],
) =>
  requests.map((request) => ({
    op: index.operations.find(
      (o) => o.id === request.operation,
    ) as import("../core/openapi-index.mjs").Operation,
    request,
  }));

/**
 * A call of a recorded service, a read or a single write (docs/specs/recorded-apis.md behaviours
 * 22 to 29, 31, 33 and 36 to 40, decisions 9, 11, 14, 21 to 24 and 26; security RA9 to RA11, M87
 * to M89). Every check that does not depend on a container comes first (behaviour 24, step 1):
 * the operation in `only` or in this agent's try, which reads only, its arguments and the
 * path-argument checks and `write` (buildRecordedRequest), the stale mark, the day's cap (of the
 * reads its derived values need too) and the rates; then the call's container and its
 * cookie for the site (steps 2 and 3). For an agent without a grant, a check that fails is said
 * after the question every command asks it (M1, RA8), so that it learns nothing of the recording
 * first; the day's cap is `busy` before anything is asked. A read then asks as any command does:
 * under a grant nothing (decision 26), without one the question that names the call's sign-in
 * and an old description's age. A write asks every time, unless a standing allowance covers it
 * (behaviours 36 to 40). ApiHost.call checks the mark, the cap and the cookie again after every
 * wait, sends the call with the container's session (a write at the pace of one a second), and
 * reads the reply for drift.
 * @param call  `rev`: the service's revision when `service` was read, before any wait; `rated`: how
 *   the call is counted towards the rates so far
 */
async function recordedCall(
  conn: ConnId,
  state: AgentConn,
  args: {
    service: string;
    operation: string;
    args?: Record<string, unknown>;
    body?: Record<string, unknown> | Record<string, unknown>[];
    fields?: string[];
    max_chars?: number;
    save_as?: string;
  },
  rid: number | undefined,
  {
    service,
    rev,
    busy,
    rated,
  }: {
    service: ApiService;
    rev: number;
    rated: Rated;
    busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError;
  },
): Promise<import("../services/ApiHost.sys.mjs").CallResult> {
  const name = service.name;
  const refuse = recordedRefusal(conn, state, rid, service);
  const tried = ApiHost.isTried(name, conn);
  const rc = await ApiHost.recordedCall(name, conn);
  if (ApiHost.isOff(name)) return refuse("failed", offApi(name), OFF_WHY);
  if ("error" in rc)
    return refuse("failed", nextStep(`${name}: ${rc.error}`, TELL_OR_SITE), UNREAD_WHY);
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  if (args.save_as !== undefined) {
    return refuse(
      "invalid-args",
      `save_as saves a published API's reply; ${name} was recorded from its site: call it ` +
        "without save_as, with fields to keep the reply small",
      ARGS_WHY,
    );
  }
  const op = (service.only ?? []).includes(args.operation)
    ? rc.index.operations.find((o) => o.id === args.operation)
    : undefined;
  // agent-apis behaviour 31: a try reads only; behaviour 19: so does an operation that only a
  // widening this agent tries adds, until the user keeps it.
  if (op && !isRead(op) && tried) {
    return refuse("invalid-args", triedReadsOnly(name, op.id), readsOnlyWhy(name));
  }
  if (op && !isRead(op) && ApiHost.outsideKept(name, op.id)) {
    return refuse("invalid-args", widenedReadsOnly(name, op.id), readsOnlyWhy(name));
  }
  let request: Readonly<import("../core/api-request.mjs").ApiRequest>;
  try {
    request = recordedRequest(service, rc.index, args);
    // M89: a write whose question could not show every field of its body is refused here,
    // before the sign-in question of behaviour 41 could be asked for a call never sent.
    if (!request.read) callWhat(request);
  } catch (e) {
    if (e instanceof ApiRequestError || e instanceof ApiAgentError) {
      return refuse("invalid-args", e.message, ARGS_WHY);
    }
    throw e;
  }
  // Behaviour 63: a derived parameter the agent left out is fetched only under a grant, since
  // the read would come before any question; without one the call is refused as a wrong
  // argument is, after M1's question (RA8).
  if (request.recorded?.pending?.length && !granted(conn)) {
    return refuse("invalid-args", pendingRefusal(request), PENDING_WHY);
  }
  const entry = op as import("../core/openapi-index.mjs").Operation;
  // agent-apis behaviour 47: a write has its own count.
  const rate = request.read ? rated : rateAsWrite(conn, service, rated, 1, busy);
  // agent-one-question decision 7 (M128): a write that reads as paying is refused before the
  // sign-in question or any other; for an agent without a grant after M1's question, as every
  // check of a recorded call is (RA8), so that it learns nothing of the recording first.
  if (!request.read && "pays" in writeAsk(service, entry, request, { mode: McpHost.askMode })) {
    if (!granted(conn)) {
      return refuse("failed", nextStep(paidRefusalText(service, entry.id), TELL_OR_SITE), PAID_WHY);
    }
    throw refusePaidWrite(conn, state, paidWhat(service, request), service, entry.id);
  }
  // Behaviour 29, RA11: a stale operation is refused before anything is asked or sent, and a
  // standing allowance for it ends (behaviour 39), whoever's call marked it.
  if (ApiHost.isStale(name, rc.description, entry.id)) {
    if (!request.read) AgentGate.endWrite(conn, writeKey(service, entry.id));
    return refuse("failed", staleError(name, entry.id), staleWhy(name, entry.method, entry.path));
  }
  // Behaviour 33, RA10: over the day's cap of the call's kind, `busy` with the time it frees.
  // The cap in force is read again at each check, so that a lowered one denies a call that
  // waited (behaviour 35).
  const cap = request.read ? recordedReadsPerDay : recordedWritesPerDay;
  const over =
    ApiHost.recordedOver(name, request.read ? "read" : "write", cap()) ??
    derivedReadsOver(name, [request], request.read ? 1 : 0);
  if (over) throw busy(over);
  // agent-apis behaviour 49, step 1 of behaviour 24: the fourth read of the same bytes in a
  // minute is refused before anything is asked; a read that is then not sent is taken back.
  const same = request.read ? apiRates.sameRead(conn, service, readKey(request), Date.now()) : null;
  if (same && !("release" in same)) throw busy(same);
  try {
    return await recordedSend(conn, state, args, rid, {
      service,
      rev,
      busy,
      request,
      entry,
      rc,
      cap,
      maxChars,
      tried,
      refuse,
      same,
      rated: rate,
    });
  } catch (e) {
    same?.release();
    throw e;
  }
}

/**
 * A recorded call's request (behaviour 23), built with the values its file keeps or its try
 * holds (behaviour 61), and with the values Vimma fetched for the derived parameters the agent
 * left out (behaviour 63), when there are any.
 * @throws {ApiRequestError}
 */
function recordedRequest(
  service: ApiService,
  index: import("../core/openapi-index.mjs").ApiIndex,
  call: { operation: unknown; args?: unknown; body?: unknown },
  fetched?: ReadonlyMap<string, string>,
) {
  return buildRecordedRequest(
    {
      name: service.name,
      only: service.only,
      write: service.write,
      site: service.site ?? "",
      headers: service.headers,
      defaults: service.defaults ?? [],
    },
    index,
    call.operation,
    { args: call.args, body: call.body, ...(fetched ? { fetched } : {}) },
  );
}

/**
 * The request of a recorded call or of a batch's item with the values of its derived parameters
 * fetched (behaviour 63, decision 41), under the caller's grant, in the call's container, after
 * its sign-in check and before its question, so that the question shows the request whole; the
 * fetched values are held to every check of an agent's argument as the request is built again.
 * A request with no pending parameter is returned as it is. A value that cannot be fetched, the
 * day's cap or the rates of the read it needs, and a change of the service end the call with
 * nothing sent.
 */
async function withFetched(
  conn: ConnId,
  service: ApiService,
  rc: {
    index: import("../core/openapi-index.mjs").ApiIndex;
    description: import("../core/recorded-description.mjs").RecordedDescription;
  },
  call: { operation: unknown; args?: unknown; body?: unknown },
  request: Readonly<import("../core/api-request.mjs").ApiRequest>,
  how: {
    entry: import("../core/openapi-index.mjs").Operation;
    userContextId: number;
    signIn: "conversation" | "workspace";
    cap: () => number;
    busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError;
  },
): Promise<Readonly<import("../core/api-request.mjs").ApiRequest>> {
  if (!request.recorded?.pending?.length) return request;
  // The grant is read again before each fetch: a batch fetches item by item, and a revoke
  // between them stops the next read (behaviour 63).
  if (!granted(conn)) throw new AgentError("denied", `${service.name}: the grant ended`, "changed");
  const got = await ApiHost.fetchParams(request, {
    asked: service,
    owner: conn,
    allowed: () => granted(conn),
    userContextId: how.userContextId,
    recorded: {
      operation: how.entry,
      description: rc.description,
      signIn: how.signIn,
      cap: how.cap,
      ownRead: ownRead(conn, service, how.entry.id),
    },
  });
  if (!("fetched" in got)) {
    if ("refusal" in got && got.refusal) throw how.busy(got.refusal);
    if (got.net === "paused") {
      throw how.busy(
        apiRates.paused(conn, service, Date.now()) ?? {
          message: "error" in got ? got.error : "",
          retryAfter: PAUSE_ENDED_MS,
        },
      );
    }
    if (got.net === "changed") {
      const why = "error" in got ? got.error : `${service.name} changed; nothing was sent`;
      throw new AgentError("denied", why, "changed");
    }
    throw new AgentError(
      "failed",
      "error" in got
        ? nextStep(got.error, "use the site's pages")
        : `${service.name}: nothing was sent: try again in a moment`,
    );
  }
  try {
    return recordedRequest(service, rc.index, call, got.fetched);
  } catch (e) {
    // A fetched value that fails a check of an agent's argument (behaviour 23).
    if (e instanceof ApiRequestError) {
      throw new AgentError(
        "failed",
        `a value Vimma fetched from the site does not fit the operation (${e.message}): use the ` +
          "site's pages",
      );
    }
    throw e;
  }
}

/**
 * Steps 2 and 3 of recorded-apis behaviour 24, for a call or a batch that passed every check of
 * step 1: the call's container, and its cookie for the site, with the sign-in question of
 * behaviour 41 in the refusal's place when it is due. A write's standing allowance ends with that
 * refusal (behaviour 39), under `key`. A service whose recording sent no cookie needs none
 * (decision 57), so its call is never refused for none and never asks.
 * @param call  `request`: what the question would show (a call's request, or every request of a
 *   batch)
 * @returns "again": the user's yes wrote the line, and the call starts again at step 1
 */
async function recordedSignIn(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  {
    service,
    rev,
    tried,
    request,
    key,
    description,
    refuse,
  }: {
    service: ApiService;
    rev: number;
    tried: boolean;
    request: Parameters<typeof signInWhat>[1];
    key: string | null;
    description: import("../core/recorded-description.mjs").RecordedDescription;
    refuse: (code: string, message: string, why: string) => Promise<never>;
  },
): Promise<ReturnType<typeof recordedContainer> | "again"> {
  const name = service.name;
  let container: ReturnType<typeof recordedContainer>;
  try {
    container = recordedContainer(conn, service);
  } catch (e) {
    if (e instanceof AgentError) return refuse(e.code, e.message, e.message);
    throw e;
  }
  const { signIn } = container;
  const site = service.site as string;
  if (!needsCookie(description) || ApiHost.hasSiteCookie(site, container.userContextId)) {
    return container;
  }
  if (key) AgentGate.endWrite(conn, key);
  const conversation = isBuiltinConn(conn);
  // Behaviours 41 and 44: a conversation's call of a kept service whose file has no
  // `shared_sign_in` line may ask whether the service may use the agent workspace's sign-in,
  // when that container holds a cookie for the site, once a service.
  if (!conversation || tried || service.sharedSignIn !== null) {
    return refuse("failed", noSiteCookie(signIn), notSignedInWhy(signIn, site));
  }
  const shared = WorkspaceStore.agent?.userContextId ?? 0;
  // This task's marks, taken before the question waits, so that an unanswered end marks the
  // task that asked and not one that started meanwhile.
  const marks = taskMarks(conn);
  const due =
    !marks.unanswered.has(name) &&
    signInAskDue(service, {
      conversation,
      tried,
      ownCookie: false,
      workspaceCookie: ApiHost.hasSiteCookie(site, shared),
    });
  if (!due) {
    tellNotSignedIn(conn, service);
    return refuse("failed", noSiteCookie(signIn), notSignedInWhy(signIn, site));
  }
  const answer = await askSignIn(conn, state, rid, service, request, rev);
  if (answer === "yes") return "again";
  if (answer === "changed") {
    throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
  }
  if (answer === "withdrawn") throw denied("cancelled");
  if (answer === "failed") {
    throw new AgentError(
      "failed",
      `the user's answer for ${name} could not be kept: call it again to ask once more`,
    );
  }
  if (answer === "unanswered") {
    marks.unanswered.add(name);
    tellNotSignedIn(conn, service);
  }
  throw new AgentError("failed", noSiteCookie(signIn));
}

/**
 * Steps 2 to 5 of recorded-apis behaviour 24 for a call that passed every check of step 1
 * (recordedCall): the call's container and its cookie, the sign-in question of behaviour 41 in
 * its place when it is due, the call's own question or the standing allowance that covers a
 * write (behaviours 36 to 40), and the send.
 */
async function recordedSend(
  conn: ConnId,
  state: AgentConn,
  args: Parameters<typeof recordedCall>[2],
  rid: number | undefined,
  call: {
    service: ApiService;
    rev: number;
    busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError;
    request: Readonly<import("../core/api-request.mjs").ApiRequest>;
    entry: import("../core/openapi-index.mjs").Operation;
    rc: {
      description: import("../core/recorded-description.mjs").RecordedDescription;
      index: import("../core/openapi-index.mjs").ApiIndex;
      age: string | null;
    };
    cap: () => number;
    maxChars: number;
    tried: boolean;
    refuse: (code: string, message: string, why: string) => Promise<never>;
    same: { release: () => void } | null;
    rated: Rated;
  },
): Promise<import("../services/ApiHost.sys.mjs").CallResult> {
  const { service, rev, busy, entry, rc, cap, maxChars, tried, refuse, same, rated } = call;
  let { request } = call;
  const tool = "vimma_api_call";
  const name = service.name;
  const key = request.read ? null : writeKey(service, entry.id);
  // Behaviours 24 and 43: the call's container, and its cookie for the site (decision 21).
  const container = await recordedSignIn(conn, state, rid, {
    service,
    rev,
    tried,
    request,
    key,
    description: rc.description,
    refuse,
  });
  if (container === "again") {
    // Behaviour 41: the call starts again at step 1, held to the file as the answer wrote it;
    // its read of the same bytes is counted there, and the rates not again.
    same?.release();
    const now = ApiHost.serviceFor(name, conn);
    if (!now) throw new AgentError("failed", noApi(name));
    return recordedCall(conn, state, args, rid, {
      service: now,
      rev: ApiHost.revision(name),
      busy,
      rated,
    });
  }
  const { signIn, userContextId } = container;
  const site = service.site as string;
  // Behaviour 63: the derived parameters the agent left out, fetched under its grant before the
  // question, which then shows them; a standing allowance compares them as any argument.
  request = await withFetched(conn, service, rc, args, request, {
    entry,
    userContextId,
    signIn,
    cap,
    busy,
  });
  // Behaviours 25, 26 and 31: the question, when one is asked, names the call's sign-in and an
  // old description's age; what is asked is what is sent (agent-apis decision 16), and
  // `:mcp request` shows a write's whole body.
  let what: ReturnType<typeof callWhat> & { whole?: string; more?: unknown };
  try {
    what = callWhat(request, { session: site, signIn, age: rc.age });
    if (!request.read) what = { ...what, whole: requestText(request) };
  } catch (e) {
    // A write whose question could not show every field of its body (agent-apis behaviour 17).
    if (e instanceof ApiAgentError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  const here = !!proposedHere.get(conn)?.has(`${name} ${service.origin}`);
  // agent-one-question decision 7: a write asks by how it reads, and in the mode `start` one that
  // reads as neither paying nor irreversible runs under the grant; read again here, since a
  // derived value Vimma fetched is part of what is sent.
  let how: { always?: true; covered?: true | string; grants?: true } = callAsk(service, request, {
    proposedHere: here,
  });
  if (!request.read) {
    const write = writeAsk(service, entry, request, { mode: McpHost.askMode });
    if ("pays" in write) throw refusePaidWrite(conn, state, what, service, entry.id);
    how = write;
  }
  // Behaviours 36 to 40: a single write of an operation the user allowed with `m` runs without a
  // question while the service's file is as it was, the operation is as it was recorded, it is
  // shaped like the write that was asked and goes from the same container, and the allowance has
  // writes left under the grant; any other asks, and the allowance stays for those that fit. A
  // write that asks under a grant may offer `m`, bound to this container.
  let covered: { used: number; of: number; gen: number } | null = null;
  if (key) {
    const held = AgentGate.writeAllowances().find((a) => a.conn === conn && a.key === key);
    const now = ApiHost.revision(name);
    const heldRev = (held?.data as { rev?: unknown } | undefined)?.rev;
    // The entry in force, not the one this call read before its waits.
    const current = ApiHost.serviceFor(name, conn);
    if (held && (heldRev !== now || rev !== now || !current)) {
      AgentGate.endWrite(conn, key);
    } else if (
      held &&
      current &&
      coveredBy(held.data, current, entry, request, now, userContextId) &&
      // A pause sends nothing and leaves the allowance as it was, so it is checked first.
      !apiRates.paused(conn, service, Date.now())
    ) {
      covered = AgentGate.takeWrite(conn, key);
    }
    if (!covered && rev === now) {
      const offer = allowanceOffer(service, entry, request, {
        granted: AgentGate.grants().some((g) => g.conn === conn),
        tried,
        batch: false,
        container: userContextId,
      });
      if (offer) what = { ...what, more: { ...offer, rev } };
    }
  }
  // agent-chat-v2 Behaviour 21: a built-in conversation hears how each write it was allowed
  // ended, sent with its status or not sent.
  let allowed = false;
  /** Whether this covered write was counted for the pay question as it was let go. */
  let counted = false;
  const told = (outcome: typeof sent | undefined) => {
    const wrote =
      allowed && !request.read && isBuiltinConn(conn) ? writeRecord(request, outcome) : null;
    // agent-chat-v2 V32: a covered write names its allowance, whose writes are one record line.
    const under = covered && key ? { under: { key, path: shownPath(entry) } } : {};
    if (wrote) AgentGate.wrote(conn, { ...wrote, ...under });
    // recorded-apis decision 50: counted as it was let go; one that was not sent is taken back.
    if (counted && !outcome?.sent) AgentGate.coveredUnsent(conn, new URL(request.url).host);
  };
  /** A pause that held a write at its turn of the pace (behaviour 28), said as `busy`. */
  const paceHeld = {
    by: null as import("../core/api-rate.mjs").ApiRefusal | null,
  };
  // A withdrawal while the write waits for its turn (MCP's notifications/cancelled, the stop of
  // Vimma's own agent) stops it before it is sent, as a batch's next request is stopped.
  let withdrawn = false;
  /** The grant a write ran under (ranUnder), whose end stops it while it waits its turn. */
  let underGrant = 0;
  let sent: Awaited<ReturnType<typeof ApiHost.call>>;
  try {
    if (covered) {
      const pause = apiRates.paused(conn, service, Date.now());
      if (pause) throw busy(pause);
      // Behaviour 40: shown as it happens, a log row, a notice, a transcript line.
      AgentGate.allowed(
        conn,
        tool,
        what,
        allowanceOutcome(entry.id, covered.used, covered.of),
        allowanceNotice(request, covered.used, covered.of, writeOf(what)),
      );
    } else {
      const outcome = await ask(conn, "agent-api-call", what, state, rid, {
        always: how.always ?? false,
        covered: how.covered,
        grants: how.grants ?? false,
      });
      if (!request.read) underGrant = ranUnder(conn, how, outcome);
    }
    allowed = true;
    if (rid !== undefined && !request.read) {
      (state.cancels ??= new Map()).set(rid, () => {
        withdrawn = true;
      });
    }
    const late = apiRates.paused(conn, service, Date.now());
    if (late) throw busy(late);
    // Behaviour 24, step 5: the call's container read again after the wait, since the agent
    // workspace can change while the question waits (`[mcp] workspace`); ApiHost.call reads the
    // service's file, the stale mark, the cap and the cookie again.
    const now = recordedContainer(conn, service);
    if (now.userContextId !== userContextId || now.signIn !== signIn) {
      AgentGate.note(conn, tool, what, "changed");
      throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
    }
    sent = await ApiHost.call(request, {
      asked: service,
      owner: conn,
      userContextId,
      fields: args.fields,
      maxChars,
      serviceMax: service.maxChars,
      recorded: {
        operation: entry,
        description: rc.description,
        signIn,
        cap,
        // Behaviour 27: the read a derived value comes from, made after the yes, for each write.
        ownRead: ownRead(conn, service, entry.id),
      },
      // Behaviour 28: a write, a covered one too, at the pace of one request a second to the
      // service, its turn taken right before its channel opens. A write that waited there is
      // sent only while its agent is still there and has not withdrawn it, and a covered one
      // only while its allowance holds (behaviour 39: the grant, a failed write, a change of the
      // service end it for the writes it counted and has not sent).
      ...(request.read
        ? {}
        : {
            pace: async (last) => {
              if (!(await batchTurn(service, last))) return false;
              if (
                withdrawn ||
                !AgentGate.isConnected(conn) ||
                (rid !== undefined && !!state.withdrawn?.has(rid))
              ) {
                return WITHDRAWN_ONE;
              }
              if (covered && key && !AgentGate.holdsWrite(conn, key, covered.gen)) {
                return ENDED_ALLOWANCE;
              }
              if (underGrant && AgentGate.grantInForce(conn) !== underGrant) {
                return GRANT_ENDED_ONE;
              }
              // recorded-apis decision 50: a pay question that came while this covered write
              // waited holds it, as busy, its count given back, so that the question's count is
              // the count when the user answers.
              if (covered && AgentGate.payWaiting(conn)) {
                paceHeld.by = { message: PAY_WAITING, retryAfter: PAY_WAITING_MS };
                return paceHeld.by.message;
              }
              paceHeld.by = apiRates.paused(conn, service, Date.now());
              // recorded-apis decision 50: counted as it is let go, once, for the pay question.
              if (!paceHeld.by && covered && !counted) {
                counted = true;
                AgentGate.coveredSent(conn, new URL(request.url).host);
              }
              return paceHeld.by?.message ?? null;
            },
            opened: () => batchOpened(service),
          }),
    });
  } catch (e) {
    if (rid !== undefined && !request.read) state.cancels?.delete(rid);
    told(undefined);
    // Behaviour 39: a `busy` refusal sends nothing and leaves the allowance as it was.
    if (covered && key && e instanceof AgentError && e.reason === "busy") {
      AgentGate.returnWrite(conn, key, covered.gen);
    } else if (covered && key) {
      AgentGate.endWrite(conn, key);
    }
    throw e;
  }
  if (rid !== undefined && !request.read) state.cancels?.delete(rid);
  told(sent);
  const refusal = paceHeld.by ?? ("refusal" in sent ? sent.refusal : undefined);
  if (covered && key) {
    // Behaviour 39: a pause, the site's back-off or the day's cap sent nothing and leave the
    // allowance; any other outcome than a reply that fits the description ends it (a status of
    // 400 or above, a redirect, drift, a GraphQL `errors`, a timeout, a cookie that went).
    if (refusal || sent.net === "paused") AgentGate.returnWrite(conn, key, covered.gen);
    else if (!("result" in sent) || sent.fits !== true) AgentGate.endWrite(conn, key);
  }
  if (NOT_SENT.has(sent.net) && !("sent" in sent && sent.sent)) same?.release();
  if (paceHeld.by) throw busy(paceHeld.by);
  // A pause started by the reply, or by the read Vimma made for a derived value, is said.
  if (sent.pause) AgentGate.notify(pauseNotice(name, sent.pause));
  if (sent.net === "paused" && "error" in sent) {
    throw busy(
      apiRates.paused(conn, service, Date.now()) ?? {
        message: sent.error,
        retryAfter: PAUSE_ENDED_MS,
      },
    );
  }
  if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
  if (refusal) throw busy(refusal);
  if ("error" in sent && sent.net === "changed") {
    AgentGate.note(conn, tool, what, "changed");
    throw new AgentError("denied", sent.error, "changed");
  }
  if ("result" in sent) {
    AgentGate.note(conn, tool, what, "replied", String(sent.result.status));
    return sent.result;
  }
  AgentGate.note(
    conn,
    tool,
    what,
    "stopped",
    sent.net === "stale" ? "stale" : sent.status ? String(sent.status) : stopWhy(sent.net),
  );
  // Behaviour 29: this reply marked the operation stale. Said once, here: the calls after it
  // are refused before anything is sent, each with its own notice.
  if (sent.net === "stale") tellStale(service, rc.description, entry);
  // Behaviour 44: a 401 or 403 in a conversation's own container, for a file with no line.
  if (
    sent.net === "sign-in" &&
    signIn === "conversation" &&
    !tried &&
    service.sharedSignIn === null
  ) {
    tellNotSignedIn(conn, service);
  }
  throw new AgentError("failed", nextStep(sent.error, LATER));
}

/**
 * A recording's proposal (docs/specs/recorded-apis.md behaviours 5 and 16 to 19, RA8): checked
 * against the description of that name before anything is asked, then asked every time, under
 * any grant, with `t`, `k` and `n` (a widening with `t` and `n`), naming every operation, reads
 * first, and the purpose last. A proposal that lists a search sent by `POST` that Vimma picked
 * also offers `r`, which keeps as `k` does and labels those searches reads (behaviour 68, RA19). A check that fails is said only after the question any command
 * asks an agent without a grant (M1), so that an agent the user has not allowed learns nothing
 * of the recordings, their names, ids or whether one runs; a proposal that passes them asks only
 * its own question, which is a checkpoint that the user answers for the operations it names.
 * After `t` the operations are tried for this connection alone, reads only; after `k` the
 * service's two files are written and its writes are on (decision 27).
 * @param named  the proposal as the log names it before its checks
 */
async function proposeRecorded(
  conn: ConnId,
  state: AgentConn,
  args: AgentArgs["agent-api-propose"],
  rid: number | undefined,
  named: Record<string, unknown>,
): Promise<ProposeOutcome> {
  const tool = "vimma_api_propose";
  const prepared = await ApiHost.prepareRecorded(args, conn);
  if ("error" in prepared) {
    await ask(conn, "agent-api-propose", named, state, rid);
    refuseProposal(conn, named);
    AgentGate.note(conn, tool, named, "stopped", "not asked");
    if (prepared.args) throw new AgentError("invalid-args", prepared.error);
    throw new AgentError("failed", nextStep(prepared.error, TELL));
  }
  if (ApiHost.isOff(args.name)) {
    await ask(conn, "agent-api-propose", named, state, rid);
    throw new AgentError("failed", offApi(args.name));
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed, so nothing was asked: call it again");
  }
  const conversation = isBuiltinConn(conn);
  const widen = prepared.current !== null;
  const service = prepared.current ?? { sharedSignIn: null };
  const what = recordedProposeWhat(prepared.proposal, {
    lifetime: conversation ? "conversation" : "connection",
    // agent-one-question decision 7: the question says which kept changes still ask.
    mode: McpHost.askMode,
    ...(widen
      ? {
          adds: prepared.adds,
          keepWrites: prepared.keepWrites,
          // Decision 70: `k` on a kept service's widening, with what it turns on and sends.
          keeps: prepared.keeps,
          writesOff: prepared.writesOff,
          carried: prepared.carried,
        }
      : {}),
    // Behaviour 19: said on a widening only when a conversation's calls of the operations it
    // adds use the agent workspace's sign-in, which its own pages do not have.
    signIn: signInWord(service, { conversation }) === "shared" ? "workspace" : "conversation",
  });
  // Behaviour 17: every time, under any grant, the conversation's included; a checkpoint, so its
  // answer makes no grant, and only `t` or `k` allows it (on a widening, `k` only where its
  // question offers it, decision 70).
  const outcome = await ask(conn, "agent-api-propose", what, state, rid, { always: true });
  refuseProposal(conn, what);
  const trying = outcome.choice === "try";
  // Behaviour 68: `r` is the user's key on this question, which the gate takes only where the
  // question it froze offers it; the labels are Vimma's own pick, held in `prepared`.
  const asReads = outcome.choice === "reads";
  const keeping = outcome.choice === "keep" && offersKeep({ tool, what });
  if (!trying && !keeping && (widen || !asReads)) {
    AgentGate.note(conn, tool, what, "stopped", "no answer");
    throw new AgentError(
      "failed",
      "the user did not answer whether to try or keep it: ask the user before you propose it " +
        "again",
    );
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed, so nothing was tried: call it again");
  }
  const done = trying
    ? ApiHost.tryRecorded(prepared, conn, state.agent?.client ?? "an agent")
    : await ApiHost.keepRecorded(prepared, {
        owner: conn,
        searchesAsReads: asReads,
        // What the question named, so that the labels are exactly the ones the user saw.
        shown: (Array.isArray(what.searches) ? what.searches : []).map((s) => String(s[0])),
      });
  if ("error" in done) {
    AgentGate.note(conn, tool, what, "stopped", trying ? "not tried" : "not written");
    throw new AgentError("failed", nextStep(done.error, TELL));
  }
  AgentGate.note(conn, tool, what, trying ? "tried" : "added");
  // Behaviour 18: the keep's notice says what it turned on and how to turn it off.
  const notice = (done as { notice?: string }).notice ?? "";
  if (notice) AgentGate.notify(notice);
  const kept = ApiHost.serviceFor(args.name, conn);
  const signIn = signInWord(kept ?? service, { conversation });
  const marks = {
    operations: done.operations,
    recorded: true as const,
    sign_in: signIn,
  };
  // A kept widening is a keep: the agent is told the service is kept, writes as its file says.
  if (widen && trying) return { widened: args.name, ...marks };
  return trying ? { tried: args.name, ...marks } : { added: args.name, ...marks };
}

const RECORD_TOOL = "vimma_api_record";

/** The refusal of a start while Vimma records nothing (recorded-apis behaviours 32 and 47). */
const RECORD_UNAVAILABLE =
  "Vimma records no site's API now (MCP is off): do the task on the site's pages";

/** The refusal of a start while `[mcp] api_propose` is "off" (recorded-apis behaviour 47). */
const RECORD_OFF =
  'proposals are off ([mcp] api_propose = "off" in config.toml), so Vimma records no site\'s ' +
  "API for an agent: do the task on the site's pages";

/**
 * The refusal of a conversation's start for a kept service whose calls from a conversation use
 * the agent workspace's sign-in (`shared_sign_in = true`, recorded-apis behaviours 42 and 47):
 * its recording would come from the conversation's own signed-out pages (decision 31). Null
 * otherwise.
 */
function sharedRefusal(conn: ConnId, name: string) {
  if (!isBuiltinConn(conn)) return null;
  const row = ApiHost.rows.find((r) => r.fileName === serviceFileName(name));
  if (row?.service?.sharedSignIn !== true) return null;
  return new AgentError(
    "invalid-args",
    `${name} is kept with the agent workspace's sign-in for every conversation, which this ` +
      "conversation's pages do not have; only the user can record it again in the agent " +
      `workspace, with :api record ${name}`,
  );
}

/** A start (recorded-apis behaviours 47 to 49): counted, checked, asked, checked again, started. */
async function startRecording(
  conn: ConnId,
  state: AgentConn,
  name: string,
  id: string,
  rid: number | undefined,
) {
  const task = AgentGate.taskNumber(conn);
  const named: Record<string, unknown> = { name, detail: name };
  // Behaviour 49: counted before anything is checked or asked, whatever becomes of the start.
  if (!recordStarts.take(conn, Date.now())) {
    AgentGate.note(conn, RECORD_TOOL, named, "busy");
    throw rateDenied(recordStarts, conn, "vimma_api_record starts");
  }
  if (!recordAsks.take(conn, task)) {
    AgentGate.note(conn, RECORD_TOOL, named, "busy");
    throw new AgentError(
      "denied",
      `this agent has asked for ${RECORD_STARTS} recordings` +
        `${isBuiltinConn(conn) ? " in this task" : ""}, the most it may`,
      "busy",
    );
  }
  if (!ApiRecorder.enabled) throw new AgentError("failed", RECORD_UNAVAILABLE);
  // Behaviour 47: `[mcp] api_propose = "off"` refuses a start, as it refuses a proposal, since an
  // agent's recording leads to one (decision 35).
  const refusal = proposeRefusal();
  if (refusal) {
    throw new AgentError("failed", refusal === PROPOSE_OFF ? RECORD_OFF : nextStep(refusal, TELL));
  }
  const agent = agentWorkspace(conn);
  const { tab } = findAgentTab(agent, id, conn);
  const checked = ApiRecorder.checkTab(tab, name);
  const site = "site" in checked ? checked.site : siteOfTab(tab);
  // `tab`: the login wait (M93) holds the yes back while the user fills a login there.
  const what = { name, site, host: site, tab: id, detail: `${name} on ${site}` };
  // Behaviour 49: after a no, nothing more is asked about the site, the question every command
  // asks included, so that a second start tells an agent without a grant nothing either.
  if (recordAsks.refused(conn, site, task)) throw saidNo(conn, site);
  if ("error" in checked && !("busy" in checked)) {
    throw new AgentError("invalid-args", checked.error);
  }
  const shared = sharedRefusal(conn, name);
  if (shared) throw shared;
  if ("busy" in checked) {
    // RA8, RA14: an agent without a grant learns that a recording runs only after the question
    // every command asks it (M1), whose no holds for the site as a start's own does; under a
    // grant this asks nothing. Every other refusal comes first, so which one an agent gets
    // never depends on whether something records. The text names neither its name nor its site.
    await askNoting(conn, state, rid, what, task, false);
    throw new AgentError(
      "failed",
      nextStep(checked.error, "wait for it to end, then call vimma_api_record again"),
    );
  }
  if (!AgentGate.isConnected(conn)) {
    throw new AgentError("failed", "the connection closed, so nothing was asked: call it again");
  }
  // Behaviour 48, decision 30: a checkpoint, so its yes makes no grant, and only `y` or a no
  // answers it; the connection's grant covers it (agent-one-question row 23, core's
  // COVERED_UNDER_GRANT), since a recording gives an agent nothing until a proposal, which asks.
  await askNoting(conn, state, rid, { ...what, record: true }, task, true);
  // M8: the yes is for this tab on this site, as the question named them; behaviour 48: every
  // check is made again.
  const fail = (why: string) => {
    AgentGate.note(conn, RECORD_TOOL, what, "stopped", "changed");
    // The yes showed no notice of its own (agent-ui.mjs), so the user learns nothing runs.
    AgentGate.notify(`recording ${name} did not start: ${why}`);
    return new AgentError(
      "failed",
      `${why}, so nothing was recorded: call vimma_api_record again, or do the task on the site's pages`,
    );
  };
  if (!AgentGate.isConnected(conn)) throw fail("the connection closed");
  const refusedNow = proposeRefusal();
  if (refusedNow) throw fail(refusedNow === PROPOSE_OFF ? "proposals were turned off" : refusedNow);
  if (sharedRefusal(conn, name))
    throw fail(`${name} is now kept with the agent workspace's sign-in`);
  if (!sameAgentWorkspace(agent, conn)) throw fail("the agent workspace changed");
  let now;
  try {
    now = findAgentTab(agentWorkspace(conn), id, conn).tab;
  } catch {
    throw fail(`tab ${id} is no longer one of yours`);
  }
  if (now !== tab) throw fail(`tab ${id} is no longer the tab asked about`);
  const who = clientName(state.agent ?? { client: "" });
  const started = ApiRecorder.startFor({ tab, name, site, by: { conn, who } });
  if ("error" in started) throw fail(started.error);
  AgentGate.notify(recordStartedNotice(name, site, who));
  const caps = ApiRecorder.caps;
  return {
    recording: name,
    site,
    state: "recording" as const,
    minutes: caps?.minutes ?? 0,
    requests: caps?.requests ?? 0,
  };
}

/**
 * Asks, and holds the user's no for the site (behaviour 49): a start's own question
 * (`always`), or the question every command asks an agent without a grant (M1).
 */
async function askNoting(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  what: Record<string, unknown>,
  task: number,
  always: boolean,
) {
  try {
    await ask(conn, "agent-api-record", what, state, rid, { always });
  } catch (e) {
    const reason = (e as { reason?: unknown })?.reason;
    if (reason !== "user") throw e;
    recordAsks.sayNo(conn, String(what.site), task);
    throw saidNo(conn, String(what.site));
  }
}

/**
 * The error after the user's no to a start of `site` (behaviour 49): an MCP agent is told that
 * the user can record with `:api record`.
 */
const saidNo = (conn: ConnId, site: string) =>
  new AgentError(
    "denied",
    `the user said no to recording ${site}: do the task without a recording` +
      (isBuiltinConn(conn) ? "" : "; the user can start one with :api record <name>"),
    "user",
  );

/**
 * A stop (recorded-apis behaviour 52): no question; only the caller's own recording, and the
 * counts of its last one when that had ended already. An agent that asked for none learns
 * nothing of another recording. The stop waits for the requests already observed to end, since
 * an agent stops right after its last step, while a page it opened may still wait for its replies.
 */
async function stopRecordingOf(conn: ConnId) {
  // Whether this call ended it: not when another stop (the user's, a cap, a second stop of the
  // agent's own) came first while it waited.
  const now = ApiRecorder.running?.by === conn && (await ApiRecorder.stopSettled("agent"));
  const last = ApiRecorder.lastOf(conn);
  if (!last)
    throw new AgentError(
      "failed",
      "no recording that you started runs: start one with vimma_api_record",
    );
  // Logged when it ended a recording: a stop asks nothing, so a row for each call would let an
  // agent push other rows out of the bounded log.
  if (now) {
    AgentGate.note(conn, RECORD_TOOL, { stop: true, name: last.name, detail: last.name }, "yes");
  }
  // Behaviour 53: a kept recorded service of that name gets the diff's question after the stop.
  const kept =
    ApiHost.rows.find((r) => r.fileName === serviceFileName(last.name))?.service?.source ===
    "recorded";
  return {
    recording: last.name,
    site: last.site,
    state: "stopped" as const,
    operations: last.operations,
    excluded: last.excluded,
    // Behaviour 66: present only when some were, so a result without any reads as before.
    ...(last.telemetry > 0 ? { telemetry: last.telemetry } : {}),
    // Behaviour 69: one line inside the delimiters, since it names hosts a page chose.
    ...(last.notCovered ? { not_covered: wrapUntrusted(notCoveredText(last.notCovered)) } : {}),
    ...(now ? {} : { reason: last.reason }),
    ...(kept && last.operations > 0 ? { replace_asked: true } : {}),
  };
}

/**
 * The recording that `conn` asked for ends (recorded-apis behaviour 51): its conversation's
 * task ended (`task-ended`), by its reply, its budget or the user's stop.
 */
export function endRecordingOf(conn: ConnId, reason: "task-ended" | "agent-gone") {
  ApiRecorder.endFor(conn, reason);
}

/**
 * What a conversation's next request to its model offers of the recording's tools
 * (recorded-apis behaviour 54, decision 35), read for each request. `record`: a start could
 * pass, with MCP on and `[mcp] api_propose` read and not "off"; whether a
 * recording runs, the user's or another agent's, changes nothing, so the list tells the model
 * nothing of the user's recordings (RA8). `apis`: a recording that `conn` itself asked for runs,
 * or the seen list it left still waits with no service file of its name, so that the task that
 * recorded, or a later one, can propose from it. A later list of the name, whoever recorded it,
 * is not the conversation's, and the user's own seen lists never count (M94).
 */
export function recordToolsOf(conn: ConnId) {
  const record = ApiRecorder.enabled && proposeRefusal() === null;
  if (ApiRecorder.running?.by === conn) return { record, apis: true };
  const last = ApiRecorder.lastOf(conn);
  const list = last?.list?.deref();
  const waits =
    !!last &&
    !!list &&
    ApiRecorder.seen(last.name) === list &&
    !ApiHost.rows.some((r) => r.fileName === serviceFileName(last.name));
  return { record, apis: waits };
}

/** The refusal of a proposal without spec and base while MCP is off, when nothing records. */
const RECORDED_UNAVAILABLE =
  "a proposal without spec and base names operations of a recording, which Vimma takes only " +
  "while MCP is on: for a published API, give spec and base";

/** The refusal while `[mcp] api_propose` is "off" (agent-apis behaviour 22). */
const PROPOSE_OFF =
  'proposals are off ([mcp] api_propose = "off" in config.toml): tell the user the service\'s ' +
  "name, its description's address and its base, for them to add in Vimma";

/**
 * The refusal before a good read of config.toml (at startup, or while the file has errors), when
 * `[mcp] api_propose` is not known.
 */
const PROPOSE_UNREAD =
  "Vimma has not read a valid config.toml yet, so it cannot tell whether proposals are on: " +
  "try again in a moment, and if this stays, tell the user that config.toml has errors";

/**
 * Why a proposal is refused now, or null: `[mcp] api_propose` is "off" (agent-apis behaviour
 * 22), or config.toml has not been read yet, when the user's "off" would not be known.
 */
function proposeRefusal() {
  const mcp = McpHost.config;
  if (!mcp) return PROPOSE_UNREAD;
  return mcp.apiPropose === "off" ? PROPOSE_OFF : null;
}

/** Throws the refusal of `proposeRefusal`, if any, after logging it for `what` when given. */
function refuseProposal(conn: ConnId, what?: Record<string, unknown>) {
  const refusal = proposeRefusal();
  if (refusal === null) return;
  if (what) {
    const why = refusal === PROPOSE_OFF ? "proposals off" : "config.toml not read";
    AgentGate.note(conn, "vimma_api_propose", what, "stopped", why);
  }
  throw new AgentError("failed", nextStep(refusal, TELL));
}

/** @param service  one that signs in, with no token for its base */
const noToken = ({ name, auth }: Pick<ApiService, "name" | "auth">) =>
  `${name} needs ${needsWords(auth)} and has none: tell the user to run :api token ${name} on its ` +
  `own and type ${auth === "basic" ? "them" : "the token"} in the masked field it opens (no agent can)`;

/** @param name  a service name the validator accepted */
const noApi = (name: string) =>
  `no service ${name} in Vimma: call vimma_api_find with no arguments to list the services`;
/**
 * agent-apis behaviour 58, decision 51: a service the user turned off, said so that an agent that
 * used it earlier stops instead of proposing it again.
 */
const offApi = (name: string) =>
  `${name} is turned off by the user: do not call or propose it; use the service's pages instead`;

/** What ApiHost.call answers when no request went out: such a read is not counted as sent. */
const NOT_SENT = new Set(["changed", "off", "no-token", "unchecked", "paused", "unresolved"]);

/** Why a call that ran stopped, as its `:mcp log` row says. */
const stopWhy = (kind: string) =>
  ({
    local: "local address",
    unchecked: "local network check off",
    "too-large": "over 5 MiB",
    timeout: "timeout",
    unresolved: "did not resolve",
    "no-token": "no token",
  })[kind] ?? "failed";

/** Batches asked this session, which numbers each in `:mcp log` (agent-apis behaviour 38). */
let batches = 0;

const sleep = (ms: number) => new Promise((resolve) => lazy.setTimeout(resolve, ms));

/**
 * When each service last got a request of a batch, by name and origin, on the monotonic clock
 * (a wall clock set back would stall a batch for as long): the pace of a second between requests
 * (decision 44) holds for the service, so two batches to it share it.
 */
const batchLast: Map<string, number> = new Map();

const batchKey = (service: { name: string; origin: string }) => `${service.name} ${service.origin}`;

/** How long until a second has passed since the service's last request of a batch. */
const batchLeft = (service: { name: string; origin: string }) =>
  (batchLast.get(batchKey(service)) ?? -Infinity) + BATCH_PACE_MS - ChromeUtils.now();

/**
 * Waits until a second has passed since the service's last request of a batch. A timer may fire
 * a little early, so the wait is checked again on waking.
 */
async function batchWait(service: { name: string; origin: string }) {
  for (;;) {
    const wait = batchLeft(service);
    if (wait <= 0) return;
    await sleep(wait);
  }
}

/**
 * Takes the service's turn, after batchWait, as ApiHost.call's last step before the request goes
 * out. The second counts from there, not from a slot each second: a timer that fires late (a busy
 * main thread; macOS coalesces timers) or a first request slowed by the token store or the name
 * lookup would otherwise leave the next request less than a second after it. `last`, a recorded
 * call's second name lookup (api-net.mts, `ready`), runs after the wait and before the turn, so
 * that no lookup sits between the turn and the channel's open; another request may take the
 * turn while it runs, and then the wait and `last` run again.
 * @returns false when `last` did
 */
async function batchTurn(
  service: { name: string; origin: string },
  last?: () => Promise<boolean>,
): Promise<boolean> {
  for (;;) {
    await batchWait(service);
    if (!last) break;
    if (!(await last())) return false;
    if (batchLeft(service) <= 0) break;
  }
  // Taken before any await, so a second batch woken at the same moment waits again.
  const now = ChromeUtils.now();
  batchLast.set(batchKey(service), now);
  // Entries of services idle for longer than the pace go, so the map holds only busy ones.
  for (const [k, t] of batchLast) if (t + BATCH_PACE_MS < now) batchLast.delete(k);
  return true;
}

/**
 * The request whose turn batchTurn took has opened its channel: the service's second counts from
 * now. The steps between the turn and the open wait for nothing, but a garbage collection or a
 * busy runner can hold the main thread there (987 ms between two writes on the macOS job), and
 * the second would otherwise start before the request went out.
 */
function batchOpened(service: { name: string; origin: string }) {
  const key = batchKey(service);
  batchLast.set(key, Math.max(batchLast.get(key) ?? -Infinity, ChromeUtils.now()));
}

/** A batch's item after the agent withdrew the call or went away. */
const WITHDRAWN = "the agent withdrew the call; nothing more was sent";
/** A single write withdrawn, or whose agent went away, while it waited for its turn. */
const WITHDRAWN_ONE = "the agent withdrew the call; nothing was sent";
/** When the agent may send a write PAY_WAITING held again, in ms, as every `retryAfter` is. */
const PAY_WAITING_MS = 5_000;
/**
 * The `retryAfter` of a call ApiHost found paused whose pause had ended when the refusal was
 * made: nothing is left to wait for, and the protocol's least wait is 1 ms.
 */
const PAUSE_ENDED_MS = 1;
/**
 * A write that ran under the grant, not on the user's answer, held by the end of the grant while
 * it waited for its turn (agent-one-question decision 7): the user's stop reaches it.
 */
const GRANT_ENDED =
  "the grant ended, or the user muted the agent, before this request was sent; it and the " +
  "rest were not sent: tell the user, who allows the agent again if they mean to";
/**
 * The grant a write or a batch ran under without a question (AgentGate.grantInForce), or 0 when
 * it ran on the user's answer or is not covered: a call a grant released while it waited counts
 * as run under it, since no one looked at it.
 */
function ranUnder(
  conn: ConnId,
  how: { covered?: true | string },
  outcome: { answered?: true } | undefined,
): number {
  return how.covered !== undefined && outcome?.answered !== true ? AgentGate.grantInForce(conn) : 0;
}

/** A single write held by the end of the grant (GRANT_ENDED). */
const GRANT_ENDED_ONE =
  "the grant ended, or the user muted the agent, before this write was sent; nothing was sent: " +
  "tell the user, who allows the agent again if they mean to";
/** A covered write whose allowance ended while it waited for its turn (recorded-apis behaviour 39). */
const ENDED_ALLOWANCE =
  "the standing allowance for this operation ended before it was sent; nothing was sent, and " +
  "the next write asks";

/** A wait in whole seconds, as a log row says it. */
const seconds = (ms: number) => `${Math.ceil(ms / 1000)} s`;

/** What ApiHost.call answers when a write may have reached the service (decision 44). */
const MAYBE_SENT = new Set(["timeout", "error", "too-large"]);

/**
 * The idempotency keys of each connection's writes (agent-apis behaviour 51): a random UUID,
 * the same one again for a byte-identical write sent after an unknown outcome or a status of 500
 * or above.
 */
export const idempotency = new IdempotencyKeys(() =>
  Services.uuid.generateUUID().toString().slice(1, -1),
);

/** Sends one write with its idempotency key, and keeps or forgets the key by how it ended. */
async function callWithKey(
  request: Readonly<import("../core/api-request.mjs").ApiRequest>,
  options: Parameters<typeof ApiHost.call>[1] & { owner: ConnId },
) {
  const idempotencyKey = request.read ? undefined : idempotency.key(options.owner, request);
  const sent = await ApiHost.call(request, { ...options, idempotencyKey });
  idempotency.settle(options.owner, request, idempotencyKey, {
    unknown: MAYBE_SENT.has(sent.net) && sent.sent === true,
    status: sent.status,
  });
  return sent;
}

/** A tried service reads only (agent-apis behaviour 31, decision 35). */
const triedReadsOnly = (name: string, what: string) =>
  `${name} is tried and reads only, and ${what} changes something; only the user can turn on its ` +
  `writes, by keeping it with :api keep ${name}`;

/**
 * A write that only a widening the agent tries adds (recorded-apis behaviour 19), with what the
 * user does to give it writes: the keep turns them on or names `:api set` (behaviour 18).
 */
const widenedReadsOnly = (name: string, id: string) =>
  `${id} is in ${name} only through a widening that is tried, which reads only, and it changes ` +
  `something; only the user can turn on its writes, by keeping the widening with :api keep ` +
  `${name}`;

/**
 * A read's reply saved whole with `save_as` (docs/specs/agent-export.md behaviours 14 to 17,
 * decisions 10 and 11; security.md M75), once the reply has arrived: run under the connection's
 * grant, and without one asked each time with y and n only, as a vimma_save is
 * (agent-one-question row 24; core's COVERED_UNDER_GRANT), showing the service, the name Vimma
 * will use, the type, the size and the rows; `:mcp request` shows the file's text whole. The
 * grant or a yes writes the file as a vimma_save's (AgentDownloads.writeSave); a no writes
 * nothing and discards the reply.
 * Either way the agent gets nothing of the reply's values: after a yes the header and one line,
 * after a no a refusal. The call's `:mcp log` row gains the file's name and size.
 */
async function saveReply(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  {
    service,
    what,
    result,
  }: {
    service: string;
    what: ReturnType<typeof callWhat>;
    result: {
      header: string;
      status: number;
      save: {
        file: import("../core/agent-save.mjs").PreparedSave;
        columns: string[] | null;
        pages: number;
        remain: string;
      };
    };
  },
) {
  const tool = "vimma_api_call";
  const { file, columns, pages, remain } = result.save;
  const status = String(result.status);
  const unsaved = (why: string) => AgentGate.note(conn, tool, what, "replied", `${status}, ${why}`);
  let folder;
  try {
    folder = await AgentDownloads.saveFolderOrRefuse(conn, file.name);
  } catch (e) {
    unsaved("not saved");
    throw e;
  }
  const shownName = await AgentDownloads.freeSaveName(folder.dir, file.name);
  const plain = saveWhat(file, { name: shownName, dir: folder.shown });
  // Behaviour 23: the pages read and why following stopped, in the question and the log row.
  const paged = `${pages > 1 ? ` from ${pages} pages` : ""}${remain ? `, ${remain}` : ""}`;
  const asked = {
    ...plain,
    service,
    detail: `${service} → ${plain.detail}${paged}`,
    ...(pages > 1 ? { pages } : {}),
    ...(remain ? { remain } : {}),
  };
  try {
    await ask(conn, "agent-save", asked, state, rid, { always: true });
  } catch (e) {
    unsaved("not saved");
    // Behaviour 14: a no refuses the file, not the call, which was allowed and sent; any other
    // end of the question (a timeout, a mute) says so too (the review of Delivery 3).
    if (e instanceof AgentError && e.reason === "user") {
      throw new AgentError(
        "failed",
        "the user declined to save the reply: call it with save_as again only if they ask you to",
      );
    }
    if (e instanceof AgentError && e.code === "denied") {
      throw new AgentError(
        "failed",
        `the read was sent and nothing was saved (${e.message}): ask the user before you save it again`,
      );
    }
    throw e;
  }
  let written;
  try {
    written = await AgentDownloads.writeSave(file, {
      dir: folder.dir,
    });
  } catch (e) {
    if (!(e instanceof AgentDownloads.SaveRefused)) throw e;
    AgentGate.note(conn, SAVE_TOOL, asked, "stopped", "not saved");
    unsaved("not saved");
    AgentGate.notify(`deleted "${shownName}": ${e.message}`);
    throw new AgentError(
      "failed",
      `the file was not saved (${e.message}): ask the user before you save it again`,
    );
  }
  AgentGate.notify(
    downloadSavedNotice({ name: written.saved, dir: folder.shown, scan: written.scan }),
    // agent-one-question decision 20: a file saved and scanned is routine; a scan that
    // failed or was partial is said.
    { routine: written.scan === "clean" || written.scan === "none" },
  );
  AgentGate.note(
    conn,
    tool,
    { ...what, detail: `${what.detail} → "${written.saved}" ${formatBytes(file.bytes)}` },
    "replied",
    status,
  );
  return {
    header: result.header,
    status: result.status,
    saved: savedLine({
      name: written.saved,
      rows: file.rows,
      lines: file.lines,
      bytes: file.bytes,
      dir: folder.shown,
      columns,
      pages,
      remain,
    }),
  };
}

/**
 * The opening of an API call, single or a batch (docs/specs/agent-apis.md behaviours 41 and 47 to
 * 49, 58 and 60), in this order: the service's view names the agent beside a loop pause and a
 * last call; the service is looked up with the revision of its entry, read with it, so that a
 * change during the waits after is never taken for the entry as it was (review of Delivery 13);
 * a call to no service is counted for the connection, so that even a loop of such calls is
 * bounded, and a service the user turned off says so (M84); a service that asked Vimma to wait,
 * and a connection the loop breaker paused, are refused before anything is counted, asked or
 * sent; and a read slot is taken. A call counts as a read until the index says it is a write, so
 * that one that fails before then (a description that does not download) still counts; a read
 * of a service an agent proposed (tried, or kept and still marked) has the lower rate, `readKind`,
 * which each next page of a save counts as too. `busy` logs and builds each busy refusal of the
 * call.
 */
function apiOpening(conn: ConnId, state: AgentConn, name: string) {
  const tool = "vimma_api_call";
  const busy = (refusal: import("../core/api-rate.mjs").ApiRefusal) => {
    AgentGate.note(conn, tool, { service: name, detail: name }, "busy");
    return apiBusy(conn, refusal);
  };
  apiRates.name(conn, state.agent?.client ?? "");
  const service = ApiHost.serviceFor(name, conn);
  const rev = service ? ApiHost.revision(service.name) : 0;
  if (!service) {
    const taken = apiRates.take("read", conn, null, Date.now(), apiPerMinute());
    if (!("slot" in taken)) throw busy(taken);
    throw new AgentError("failed", ApiHost.isOff(name) ? offApi(name) : noApi(name));
  }
  const paused = apiRates.paused(conn, service, Date.now());
  if (paused) throw busy(paused);
  const readKind: ApiCallKind = service.proposed ? "proposed-read" : "read";
  const taken = apiRates.take(readKind, conn, service, Date.now(), apiPerMinute());
  if (!("slot" in taken)) throw busy(taken);
  return { service, rev, busy, readKind, slot: taken.slot };
}

/**
 * A batch of writes of one service under one question (docs/specs/agent-apis.md behaviour 38,
 * decisions 34 and 44; Delivery 12). Every item is built and checked before anything is asked,
 * and one that fails refuses the batch; the items count towards the write rate together, and a
 * batch over it is refused before its question. The question is asked every time, under any
 * grant, with y and n only, and its list of every body opens with it (host/agent-ui.mjs). After
 * the yes the items are sent in order, one a second, each through ApiHost.call, which checks the
 * service's entry and its token again before each; the batch stops at the first request that
 * fails (400 or above, a timeout, a refusal), and the rest are not sent. Each item is a
 * `:mcp log` row with its batch's number.
 */
async function apiBatch(
  conn: ConnId,
  state: AgentConn,
  args: {
    service: string;
    calls: {
      operation: string;
      args?: Record<string, unknown>;
      body?: Record<string, unknown> | Record<string, unknown>[];
    }[];
    fields?: string[];
    max_chars?: number;
  },
  rid: number | undefined,
) {
  // Counted as a read until the index has built the items, as a single call is (behaviour 47).
  const { service, rev, busy, slot } = apiOpening(conn, state, args.service);
  let taken: ReturnType<typeof apiRates.take> = { slot };
  if (service.source === "recorded") {
    return recordedBatch(conn, state, args, rid, {
      service,
      rev,
      busy,
      rated: { kind: "read", slot: taken.slot },
    });
  }
  // A batch holds writes only, and a tried service reads only (behaviour 31).
  if (ApiHost.isTried(service.name, conn)) {
    throw new AgentError("invalid-args", triedReadsOnly(service.name, "a batch of writes"));
  }
  const withToken = service.auth !== "none";
  if (withToken && !(await ApiHost.mayHaveToken(service.name, conn))) {
    throw new AgentError("failed", noToken(service));
  }
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) throw new AgentError("invalid-args", e.message);
    throw e;
  }
  const indexed = await ApiHost.index(service.name, { owner: conn });
  // Turned off while its description downloaded: refused before the question (M84).
  if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
  if ("error" in indexed)
    throw new AgentError(
      "failed",
      `${service.name} cannot be used now (${indexed.error}): tell the user, or use its pages`,
    );
  let requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[];
  try {
    requests = buildBatch(service, indexed.index, args.calls);
  } catch (e) {
    if (e instanceof ApiAgentError) throw new AgentError("invalid-args", e.message);
    throw e;
  }
  // Behaviours 38 and 47: each item is a write, counted before anything is asked, so a batch
  // that would pass the write rate is refused whole.
  apiRates.release(taken.slot);
  taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute(), requests.length);
  if (!("slot" in taken)) throw busy(taken);
  const marks = { token: withToken, ...(service.proposed ? { proposed: service.base } : {}) };
  // The question, `:mcp request`'s list and the log are made from the frozen requests that will
  // be sent, and the gate keeps its own frozen copy (M62): what is asked is what is sent.
  const number = ++batches;
  // Behaviour 51: a batch of one operation is summed up when the summary leaves nothing out.
  const summary = batchSummary(service, indexed.index, args.calls, requests) ?? undefined;
  const what = batchWhat(requests, { ...marks, batch: number, summary });
  // agent-one-question decision 7 (M128): one item that reads as paying refuses the whole batch
  // before anything is asked; in the mode `start` a batch whose every item would run under the
  // grant runs, and any other asks once.
  const how = batchAsk(service, itemsOf(indexed.index, requests), { mode: McpHost.askMode });
  if ("pays" in how) {
    const op = (requests[how.pays] as (typeof requests)[number]).operation;
    throw refusePaidWrite(conn, state, what, service, op, how.pays);
  }
  // Decision 34: every time, under any grant (a checkpoint), with y and n only; its yes makes
  // no grant, and one no counts once towards the mute; the mode `start` as above. A batch the
  // grant covers stops when the grant ends.
  const outcome = await ask(conn, "agent-api-call", what, state, rid, how);
  const underGrant = ranUnder(conn, how, outcome);
  return sendAsked(conn, state, rid, {
    service,
    requests,
    what,
    marks,
    number,
    maxChars,
    fields: args.fields,
    underGrant,
  });
}

/**
 * Sends a batch after its yes (sendBatch), stopped before its next request by a withdrawal
 * (MCP's notifications/cancelled, the stop of Vimma's own agent, which call the connection's
 * cancels).
 */
async function sendAsked(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  { fields, ...batch }: Parameters<typeof sendBatch>[3] & { fields: string[] | undefined },
) {
  let withdrawn = false;
  // Its review: a withdrawal ends a wait after a 429 at once, rather than after up to a minute.
  let wake = () => {};
  if (rid !== undefined) {
    (state.cancels ??= new Map()).set(rid, () => {
      withdrawn = true;
      wake();
    });
  }
  /** Waits `ms`, or less when the call is withdrawn meanwhile. */
  const wait = (ms: number) =>
    new Promise((resolve) => {
      const timer = lazy.setTimeout(resolve, ms);
      wake = () => {
        lazy.clearTimeout(timer);
        resolve(undefined);
      };
    });
  try {
    return await sendBatch(conn, state, rid, batch, fields, () => withdrawn, wait);
  } finally {
    if (rid !== undefined) state.cancels?.delete(rid);
  }
}

/**
 * A batch of writes of a recorded service under one question (docs/specs/recorded-apis.md
 * behaviours 24, 26, 28 and 33; agent-apis behaviours 38 and 51). Step 1 of behaviour 24 for
 * every item before anything is asked: a try reads only, each item built as a single recorded
 * call is (buildRecordedBatch), a stale operation, the write rate and the day's cap for all the
 * items together, and of the reads their derived values need; for an agent without a grant a
 * refusal is said after the question every command asks it (M1, RA8). Then the call's container
 * and its cookie, with the sign-in question of behaviour 41 raised once for the batch, and the
 * batch's one question, every time and with `y` and `n` only, naming the sign-in and an old
 * description's age. After the yes the items are sent in order, one a second, each in that
 * container and checked again as any recorded call is (ApiHost.call).
 */
async function recordedBatch(
  conn: ConnId,
  state: AgentConn,
  args: Parameters<typeof apiBatch>[2],
  rid: number | undefined,
  {
    service,
    rev,
    busy,
    rated,
  }: {
    service: ApiService;
    rev: number;
    rated: Rated;
    busy: (refusal: import("../core/api-rate.mjs").ApiRefusal) => AgentError;
  },
) {
  const name = service.name;
  const refuse = recordedRefusal(conn, state, rid, service);
  const tried = ApiHost.isTried(name, conn);
  const rc = await ApiHost.recordedCall(name, conn);
  if (ApiHost.isOff(name)) return refuse("failed", offApi(name), OFF_WHY);
  if ("error" in rc)
    return refuse("failed", nextStep(`${name}: ${rc.error}`, TELL_OR_SITE), UNREAD_WHY);
  // agent-apis behaviour 31: a batch holds writes only, and a try reads only.
  if (tried) {
    return refuse("invalid-args", triedReadsOnly(name, "a batch of writes"), readsOnlyWhy(name));
  }
  let maxChars;
  try {
    parseFields(args.fields);
    maxChars = replyCap(service.maxChars, args.max_chars);
  } catch (e) {
    if (e instanceof ApiReplyError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  let requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[];
  try {
    requests = buildRecordedBatch(
      {
        name,
        only: service.only,
        write: service.write,
        site: service.site ?? "",
        headers: service.headers,
        defaults: service.defaults ?? [],
      },
      rc.index,
      args.calls,
    );
  } catch (e) {
    if (e instanceof ApiAgentError) return refuse("invalid-args", e.message, ARGS_WHY);
    throw e;
  }
  // Behaviour 19: a batch holds writes only, and a widening's own operations read only until kept.
  const widened = requests.findIndex((r) => ApiHost.outsideKept(name, r.operation));
  if (widened >= 0) {
    const id = (requests[widened] as (typeof requests)[number]).operation;
    return refuse(
      "invalid-args",
      `calls[${widened}]: ${widenedReadsOnly(name, id)}`,
      readsOnlyWhy(name),
    );
  }
  const entries = requests.map(
    (r) =>
      rc.index.operations.find(
        (o) => o.id === r.operation,
      ) as import("../core/openapi-index.mjs").Operation,
  );
  // Behaviour 63: as a single call's, a batch's left-out derived parameter is fetched only under
  // a grant.
  const pendingOne = requests.find((r) => r.recorded?.pending?.length);
  if (pendingOne && !granted(conn)) {
    return refuse("invalid-args", pendingRefusal(pendingOne), PENDING_WHY);
  }
  const rate = rateAsWrite(conn, service, rated, requests.length, busy);
  // agent-one-question decision 7 (M128): one item that reads as paying refuses the batch before
  // the sign-in question or any other; without a grant after M1's question (RA8).
  const early = batchAsk(
    service,
    requests.map((request, i) => ({ op: entries[i] as (typeof entries)[number], request })),
    { mode: McpHost.askMode },
  );
  if ("pays" in early) {
    const id = (entries[early.pays] as (typeof entries)[number]).id;
    if (!granted(conn)) {
      const text = paidRefusalText(service, id, early.pays);
      return refuse("failed", nextStep(text, TELL_OR_SITE), PAID_WHY);
    }
    throw refusePaidWrite(conn, state, paidWhat(service, requests[0]), service, id, early.pays);
  }
  const stale = entries.find((e) => ApiHost.isStale(name, rc.description, e.id));
  if (stale) {
    return refuse("failed", staleError(name, stale.id), staleWhy(name, stale.method, stale.path));
  }
  // Behaviour 33, RA10: the batch's writes together, before anything is asked.
  const cap = recordedWritesPerDay;
  const over =
    ApiHost.recordedOver(name, "write", cap(), requests.length) ?? derivedReadsOver(name, requests);
  if (over) throw busy(over);
  // Behaviour 41: the question says how many requests the batch holds, and shows the first.
  const container = await recordedSignIn(conn, state, rid, {
    service,
    rev,
    tried,
    request: requests,
    key: null,
    description: rc.description,
    refuse,
  });
  if (container === "again") {
    const now = ApiHost.serviceFor(name, conn);
    if (!now) throw new AgentError("failed", noApi(name));
    return recordedBatch(conn, state, args, rid, {
      service: now,
      rev: ApiHost.revision(name),
      busy,
      rated: rate,
    });
  }
  const { signIn, userContextId } = container;
  const site = service.site as string;
  // Behaviour 63: each request's derived parameters, fetched before the batch's one question.
  const fetchedRequests: Readonly<import("../core/api-request.mjs").ApiRequest>[] = [];
  for (const [i, request] of requests.entries()) {
    const got = await withFetched(conn, service, rc, args.calls[i] ?? { operation: "" }, request, {
      entry: entries[i] as import("../core/openapi-index.mjs").Operation,
      userContextId,
      signIn,
      cap,
      busy,
    });
    // The question must show every field of the request it fetched for, as buildRecordedBatch
    // checked before the fetch (agent-apis behaviour 17).
    if (got !== request) {
      try {
        callWhat(got, { session: site, signIn });
      } catch (e) {
        if (e instanceof ApiAgentError) {
          throw new AgentError("invalid-args", `calls[${i}]: ${e.message}`);
        }
        throw e;
      }
    }
    fetchedRequests.push(got);
  }
  requests = fetchedRequests;
  const number = ++batches;
  const marks = { token: false, session: site, signIn };
  const what = batchWhat(requests, { ...marks, age: rc.age, batch: number });
  // agent-one-question decision 7: read again with the values Vimma fetched; in the mode `start`
  // a batch whose every item would run under the grant runs.
  const how = batchAsk(
    service,
    requests.map((request, i) => ({ op: entries[i] as (typeof entries)[number], request })),
    { mode: McpHost.askMode },
  );
  if ("pays" in how) {
    const id = (entries[how.pays] as (typeof entries)[number]).id;
    throw refusePaidWrite(conn, state, what, service, id, how.pays);
  }
  // Decision 34 of agent-apis: every time, under any grant (a checkpoint), with y and n only;
  // the mode `start` as above. A batch the grant covers stops when the grant ends.
  const outcome = await ask(conn, "agent-api-call", what, state, rid, how);
  const underGrant = ranUnder(conn, how, outcome);
  const late = apiRates.paused(conn, service, Date.now());
  if (late) throw busy(late);
  // Behaviour 24, step 5: the container read again after the wait; ApiHost.call reads the file,
  // the stale mark, the cap and the cookie again before each item.
  const now = recordedContainer(conn, service);
  if (now.userContextId !== userContextId || now.signIn !== signIn) {
    AgentGate.note(conn, "vimma_api_call", what, "changed");
    throw new AgentError("denied", `${name} changed while the user was asked`, "changed");
  }
  return sendAsked(conn, state, rid, {
    service,
    requests,
    what,
    marks,
    number,
    maxChars,
    fields: args.fields,
    recorded: { userContextId, signIn, description: rc.description, entries, cap },
    underGrant,
  });
}

/**
 * What sendBatch needs of a recorded service's batch: the call's container, by its words, and
 * what ApiHost.call checks each item against (each item's index entry, the description, the
 * day's cap of writes).
 */
type RecordedBatch = {
  userContextId: number;
  signIn: "conversation" | "workspace";
  description: import("../core/recorded-description.mjs").RecordedDescription;
  entries: readonly import("../core/openapi-index.mjs").Operation[];
  cap: () => number;
};

/**
 * The sending half of apiBatch, after the yes.
 * @param batch  `recorded`: a recorded service's batch, each item sent in the call's container as a
 *   recorded call (recordedBatch)
 * @param wait  sleeps, ended early by a withdrawal
 */
async function sendBatch(
  conn: ConnId,
  state: AgentConn,
  rid: number | undefined,
  batch: {
    service: import("../core/apis-file.mjs").ApiService;
    requests: readonly Readonly<import("../core/api-request.mjs").ApiRequest>[];
    what: ReturnType<typeof batchWhat>;
    marks: Parameters<typeof callWhat>[1];
    number: number;
    maxChars: number;
    recorded?: RecordedBatch;
    /**
     * the number of the grant it ran under without a question (AgentGate.grantInForce), whose
     * end, or a mute, stops what is left; 0 when the user answered its question
     */
    underGrant?: number;
  },
  fields: string[] | undefined,
  withdrawn: () => boolean,
  wait: (ms: number) => Promise<unknown>,
) {
  const tool = "vimma_api_call";
  const { service, requests, what, marks, number, maxChars, recorded, underGrant } = batch;
  const busy = (refusal: import("../core/api-rate.mjs").ApiRefusal) => {
    AgentGate.note(conn, tool, { service: service.name, detail: service.name }, "busy");
    return apiBusy(conn, refusal);
  };
  const rows = requests.map((request, i) =>
    batchItemWhat(callWhat(request, marks), {
      batch: number,
      index: i + 1,
      count: requests.length,
    }),
  );
  /** Every item's row as not sent, before a refusal of the whole batch. */
  const noneSent = () => {
    for (const row of rows) AgentGate.note(conn, tool, row, "stopped", "not sent");
  };
  const userContextId =
    recorded?.userContextId ?? agentWorkspace(conn, { create: true }).userContextId;
  const cap = batchCap(maxChars, requests.length);
  /** The agent went away or withdrew the call. */
  const gone = () =>
    withdrawn() ||
    !AgentGate.isConnected(conn) ||
    (rid !== undefined && !!state.withdrawn?.has(rid));
  /** A batch that ran under the grant, whose grant the user ended meanwhile. */
  const ended = () => !!underGrant && AgentGate.grantInForce(conn) !== underGrant;
  const items: import("../core/api-batch.mjs").BatchItem[] = [];
  for (const [i, request] of requests.entries()) {
    const row = rows[i] as (typeof rows)[number];
    const stopped = items.some((it) => it.kind !== "sent");
    if (stopped) {
      items.push({ kind: "not-sent" });
      AgentGate.note(conn, tool, row, "stopped", "not sent");
      continue;
    }
    // Decision 44: a second to the service from the start of the one before; the turn itself
    // is taken in ApiHost.call, after its own waits.
    await batchWait(service);
    // An agent that went away or withdrew the call gets nothing more sent for it.
    if (gone()) {
      items.push({ kind: "failed", error: WITHDRAWN });
      AgentGate.note(conn, tool, row, "stopped", "withdrawn");
      continue;
    }
    if (ended()) {
      items.push({ kind: "failed", error: GRANT_ENDED });
      AgentGate.note(conn, tool, row, "stopped", "grant ended");
      continue;
    }
    // Behaviours 48 and 49: a pause that began meanwhile holds for the rest of the batch.
    const late = apiRates.paused(conn, service, Date.now());
    if (late && i === 0) {
      noneSent();
      throw busy(late);
    }
    if (late) {
      items.push({ kind: "failed", error: late.message });
      AgentGate.note(conn, tool, row, "busy");
      continue;
    }
    let waited: import("../core/api-batch.mjs").Waited | undefined;
    let stop: import("../core/api-batch.mjs").BatchItem | null = null;
    let sent: Awaited<ReturnType<typeof ApiHost.call>>;
    for (;;) {
      sent = await callWithKey(request, {
        asked: service,
        owner: conn,
        userContextId,
        fields,
        cap,
        serviceMax: service.maxChars,
        // recorded-apis behaviours 24 and 26: a recorded item carries the container's session,
        // checked again before it is sent.
        ...(recorded
          ? {
              recorded: {
                operation: recorded.entries[i] as import("../core/openapi-index.mjs").Operation,
                description: recorded.description,
                signIn: recorded.signIn,
                cap: recorded.cap,
                // recorded-apis behaviour 27: each item's derived value read for it alone.
                ownRead: ownRead(
                  conn,
                  service,
                  (recorded.entries[i] as import("../core/openapi-index.mjs").Operation).id,
                ),
              },
            }
          : {}),
        // The turn may wait again for another batch to the service: a withdrawal or a loop
        // pause (behaviour 49) that began meanwhile still stops this request.
        pace: async (last) => {
          if (!(await batchTurn(service, last))) return false;
          if (gone()) return WITHDRAWN;
          if (ended()) return GRANT_ENDED;
          return apiRates.paused(conn, service, Date.now())?.message ?? null;
        },
        opened: () => batchOpened(service),
      });
      // agent-chat-v2 Behaviour 21: a conversation's record has a line for each write of the
      // batch that reached the network, as for a single write.
      const wrote = isBuiltinConn(conn) ? writeRecord(request, sent) : null;
      if (wrote) AgentGate.wrote(conn, wrote);
      if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
      if (sent.pause) AgentGate.notify(pauseNotice(service.name, sent.pause));
      // Behaviour 29, as for a single call: the write whose reply marked its operation stale.
      const marked = recorded?.entries[i];
      if (sent.net === "stale" && recorded && marked) {
        tellStale(service, recorded.description, marked);
      }
      // Behaviour 63, as for a single call: a write of the batch whose 401 marked the token.
      if (sent.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
      // Behaviour 51, decision 44: a 429, or a 403 with Retry-After, that names a wait of a
      // minute or less was not carried out, so the batch waits it out and sends that request
      // once more under the same yes, after the same checks; a second refusal, a longer wait
      // or one not named stops it, and behaviour 48 has paused the service.
      if (waited || !("result" in sent) || sent.retryIn === undefined) break;
      const pause = apiRates.servicePause(service, Date.now());
      const ms = Math.max(sent.retryIn, pause ? pause.until - Date.now() : 0);
      if (ms > BATCH_WAIT_MAX_MS) break;
      waited = { status: sent.result.status, ms };
      AgentGate.note(conn, tool, row, "replied", `${sent.result.status}, waiting ${seconds(ms)}`);
      await wait(ms);
      await batchWait(service);
      if (gone()) {
        stop = { kind: "failed", error: WITHDRAWN, waited };
        AgentGate.note(conn, tool, row, "stopped", "withdrawn");
        break;
      }
      // A loop pause of behaviour 49 that began meanwhile holds for the second try too.
      const again = apiRates.paused(conn, service, Date.now());
      if (again) {
        stop = { kind: "failed", error: again.message, waited };
        AgentGate.note(conn, tool, row, "busy");
        break;
      }
    }
    if (stop) {
      items.push(stop);
      continue;
    }
    const after = waited ? { waited } : {};
    if ("result" in sent) {
      const result = sent.result;
      // A batch takes no save_as (docs/specs/agent-export.md decision 12): no reply is a file.
      if (result.save || result.page)
        throw new AgentError(
          "failed",
          "a batch saves no reply: call the operation on its own with save_as",
        );
      AgentGate.note(conn, tool, row, "replied", String(result.status));
      items.push(
        result.status >= 400
          ? { kind: "failed", result, ...after }
          : { kind: "sent", result, ...after },
      );
      continue;
    }
    // Behaviour 18: the entry or its token changed while the question waited, so nothing at
    // all was sent; the agent is told so as for a single write. A second try after a wait is
    // past the first request.
    if (i === 0 && !waited && sent.net === "changed") {
      AgentGate.note(conn, tool, what, "changed");
      noneSent();
      throw new AgentError("denied", sent.error, "changed");
    }
    if (i === 0 && !waited && sent.net === "paused") {
      noneSent();
      throw busy(
        apiRates.paused(conn, service, Date.now()) ?? {
          message: sent.error,
          retryAfter: PAUSE_ENDED_MS,
        },
      );
    }
    // Its review: a reply below 400 whose body Vimma refused was carried out.
    if (sent.status !== undefined && sent.status < 400) {
      AgentGate.note(conn, tool, row, "replied", String(sent.status));
      items.push({
        kind: "sent",
        result: {
          // recorded-apis behaviour 61: without a value Vimma filled in.
          header: `${request.method} ${addressForAgent(request)} → ${sent.status}`,
          body: wrapUntrusted(""),
          status: sent.status,
          problem: sent.error,
        },
        ...after,
      });
      continue;
    }
    AgentGate.note(
      conn,
      tool,
      row,
      sent.net === "changed" ? "changed" : "stopped",
      stopWhy(sent.net),
    );
    // Decision 44: a write that timed out, or whose connection failed or whose reply was too
    // large after it went out, may have been made.
    items.push(
      MAYBE_SENT.has(sent.net) && sent.sent === true
        ? { kind: "unknown", error: sent.error, ...after }
        : { kind: "failed", error: sent.error, ...after },
    );
  }
  return batchResult(items);
}

const COMMANDS = {
  /**
   * The services of apis/, a service's operations, or one operation's signature
   * (docs/specs/agent-apis.md behaviours 9, 10, 15 and 20). Asked as every agent command is, and
   * run under the connection's grant; the description is downloaded and indexed after the yes,
   * so a find the user refused fetches nothing. A call fetches it before its question, since it
   * needs the index to build the request it asks about (docs/security/12-agents-mcp.md M70).
   */
  async "agent-api-find"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-api-find"],
    rid: number | undefined,
  ): Promise<{ services: FindRow[]; proposals?: boolean } | FindOutcome> {
    const tool = "vimma_api_find";
    const what = findWhat(args);
    // agent-apis behaviour 47: counted for the connection and for the service it names, before
    // anything is asked, so a find counts whether it was asked, ran under a grant or was refused.
    const named = args.service === undefined ? null : ApiHost.serviceFor(args.service, conn);
    const taken = apiRates.take("find", conn, named, Date.now(), apiPerMinute());
    if (!("slot" in taken)) {
      AgentGate.note(conn, tool, what, "busy");
      throw apiBusy(conn, taken);
    }
    if (args.service === undefined) {
      await ask(conn, "agent-api-find", what, state, rid);
      // agent-apis behaviours 31 and 55: this connection's tries, and `:api add`'s, are listed
      // after the kept services, marked tried.
      const conversation = isBuiltinConn(conn);
      const services = await Promise.all(
        ApiHost.servicesFor(conn).map(async ({ service: s, tried }) => {
          // Behaviour 54: the operations its servers place elsewhere than base are counted.
          const counts = await ApiHost.cachedCounts(s.name, conn);
          // recorded-apis behaviours 15 and 44: a recorded service's row names no token and
          // says whose sign-in this caller's calls use.
          if (s.source === "recorded") {
            const row = recordedRow({ name: s.name, site: s.site ?? "" }, counts?.kept ?? null, {
              signIn: signInWord(s, { conversation }),
              tried,
              proposed: s.proposed,
            });
            // Behaviour 29: the row counts the operations in force that are stale, so that an
            // agent knows before it calls one that it must use the site's pages for them.
            const stale = await staleInForce(s, conn);
            return stale ? { ...row, stale } : row;
          }
          return serviceRow(
            s,
            counts?.kept ?? null,
            // A try of `:api add` may hold the user's token in memory (behaviour 45).
            await ApiHost.mayHaveToken(s.name, conn),
            { tried, leftOut: counts?.outside ?? 0 },
          );
        }),
      );
      // recorded-apis gap G4: the stopped recordings' seen lists, so that an agent learns the
      // name it proposes their operations by; none while MCP is off, when no proposal of one is
      // taken.
      for (const seen of ApiHost.proposableSeen(conn)) {
        services.push(
          recordedRow({ name: seen.name, site: seen.site }, seen.operations, {
            signIn: signInWord({ sharedSignIn: null }, { conversation }),
            approved: false,
          }),
        );
      }
      // agent-apis behaviour 22: while proposals are off, the agent is not pointed to them.
      return McpHost.config?.apiPropose === "off" ? { services, proposals: false } : { services };
    }
    const service = ApiHost.serviceFor(args.service, conn);
    // MCP on or not: the built-in agent's conversations reach a seen list with MCP off.
    const seen = !service && ApiHost.seenNamed(args.service, conn);
    // recorded-apis RA8: a name with nothing is said only after the question any command asks
    // an agent without a grant, as a seen list's operations are, so that such an agent cannot
    // tell which names the user recorded.
    await ask(conn, "agent-api-find", what, state, rid);
    if (!service && !seen) {
      throw new AgentError(
        "failed",
        ApiHost.isOff(args.service) ? offApi(args.service) : noApi(args.service),
      );
    }
    if (seen || service?.source === "recorded") {
      // recorded-apis behaviours 15 and 22, I13: every seen operation, those not approved
      // marked, from the description Vimma recorded.
      const found = await ApiHost.recordedFind(args.service, conn);
      if (!found) throw new AgentError("failed", noApi(args.service));
      if ("error" in found)
        throw new AgentError(
          "failed",
          `${args.service} cannot be used now (${found.error}): tell the user, or use its pages`,
        );
      try {
        return recordedFindResult(args.service, found.index, args, {
          only: found.only,
          readOps: found.readOps,
          notCovered: found.notCovered,
          stale: found.stale,
        });
      } catch (e) {
        if (e instanceof ApiAgentError) throw new AgentError("failed", nextStep(e.message, FIND));
        throw e;
      }
    }
    if (!service) throw new AgentError("failed", noApi(args.service));
    const indexed = await ApiHost.index(service.name, { owner: conn });
    // Behaviour 58: turned off while the question waited or the description downloaded; the
    // agent is told so in its own words, never the command that turns the service on.
    if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
    if ("error" in indexed) {
      throw new AgentError(
        "failed",
        `${service.name} cannot be used now (${indexed.error}): tell the user, or use its pages`,
      );
    }
    try {
      return findResult(service, indexed.index, args);
    } catch (e) {
      if (e instanceof ApiAgentError) throw new AgentError("failed", nextStep(e.message, FIND));
      throw e;
    }
  },

  /**
   * One call of a service (docs/specs/agent-apis.md behaviours 7, 8, 11 to 20; Deliveries 4 to
   * 6): the request is built and checked against the operation before anything
   * is asked, asked with the service, the method and the whole address, and after the yes sent
   * exactly as asked, only if the service's entry is still the one it was built from. A service
   * with `auth = "token"` and no token for the origin of its base is refused before anything is
   * asked; with one, its read asks even under a grant until `a` on that question covers the
   * service for the rest of the grant (behaviour 16), and ApiHost attaches the token, which this
   * module never sees. A write asks every time, under any grant, with y and n only (behaviour
   * 17), and is sent only to a name that does not resolve to a local address (decision 25).
   */
  async "agent-api-call"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-api-call"],
    rid: number | undefined,
  ) {
    if (args.calls) return apiBatch(conn, state, { ...args, calls: args.calls }, rid);
    const tool = "vimma_api_call";
    const { service, rev, busy, readKind, slot } = apiOpening(conn, state, args.service);
    let taken: ReturnType<typeof apiRates.take> = { slot };
    if (service.source === "recorded") {
      return recordedCall(conn, state, { ...args, operation: args.operation ?? "" }, rid, {
        service,
        rev,
        busy,
        rated: { kind: "read", slot: taken.slot },
      });
    }
    const tried = ApiHost.isTried(service.name, conn);
    const withToken = service.auth !== "none";
    const here = !!proposedHere.get(conn)?.has(`${service.name} ${service.origin}`);
    // Without decrypting (ApiHost.mayHaveToken): before the question, no agent may make Vimma ask
    // for the primary password or a keyring. The token itself is read after the yes.
    if (withToken && !(await ApiHost.mayHaveToken(service.name, conn))) {
      throw new AgentError("failed", noToken(service));
    }
    // Checked before the index is fetched, so a bad cap or field list costs no request.
    let maxChars;
    try {
      parseFields(args.fields);
      maxChars = replyCap(service.maxChars, args.max_chars);
    } catch (e) {
      if (e instanceof ApiReplyError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    const indexed = await ApiHost.index(service.name, { owner: conn });
    if (ApiHost.isOff(service.name)) throw new AgentError("failed", offApi(service.name));
    if ("error" in indexed)
      throw new AgentError(
        "failed",
        `${service.name} cannot be used now (${indexed.error}): tell the user, or use its pages`,
      );
    const op = indexed.index.operations.find((o) => o.id === args.operation);
    if (op && !isRead(op, service.readOps)) {
      // A write has its own count (behaviour 47), and no longer counts towards api_per_minute.
      apiRates.release(taken.slot);
      taken = apiRates.take("write", conn, service, Date.now(), apiPerMinute());
      if (!("slot" in taken)) throw busy(taken);
    }
    // agent-apis behaviour 31, decision 35: a tried service reads only; a write to it is refused
    // before anything is asked, with what the user does to give it writes.
    if (tried && op && !isRead(op, service.readOps)) {
      throw new AgentError("invalid-args", triedReadsOnly(service.name, op.id));
    }
    let request: Readonly<import("../core/api-request.mjs").ApiRequest>;
    try {
      request = buildRequest(service, indexed.index, args.operation, {
        args: args.args,
        body: args.body,
      });
    } catch (e) {
      if (e instanceof ApiRequestError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // docs/specs/agent-export.md behaviour 13, decision 12: `save_as` keeps a read's reply; on a
    // write it is refused before anything is asked, as is a folder M12 refuses.
    if (args.save_as !== undefined && !request.read) {
      throw new AgentError(
        "invalid-args",
        `save_as saves a read's reply, and ${args.operation} changes something: call it without save_as`,
      );
    }
    if (args.save_as !== undefined) AgentDownloads.takeSave(conn, args.save_as, rateDenied);
    // The question is made from the request that will be sent, and the gate keeps its own
    // frozen copy of it (M62): what is asked is what is sent (decision 16).
    let what: ReturnType<typeof callWhat> & { whole?: string; more?: unknown };
    try {
      what = callWhat(request, {
        token: withToken,
        ...(service.proposed ? { proposed: service.base } : {}),
      });
      // Delivery 8: `:mcp request` shows a waiting write's whole body, made from the same frozen
      // request, since its question cuts each value at 40 columns (behaviour 17).
      if (!request.read) what = { ...what, whole: requestText(request) };
    } catch (e) {
      // A write whose question could not show every field of its body (behaviour 17).
      if (e instanceof ApiAgentError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // agent-apis behaviour 17, decision 15: a write asks every time, under any grant (the
    // built-in agent's conversation grant included, and a token service's cover), with y and n
    // only; the gate treats it as a checkpoint, so its yes makes no grant. A service with
    // `write = false` refused it in buildRequest, before anything was asked. Behaviours 16 and
    // 25: a token service's read, and a proposed entry's on a connection whose proposal did not
    // write it, ask under a grant too, until `a` there covers the service for this connection;
    // the key is the service's name and its base's origin, so a cover is never another
    // service's, nor this one's after its base moved to another origin.
    let how: { always?: true; covered?: true | string; grants?: true } = callAsk(service, request, {
      proposedHere: here,
    });
    // agent-one-question decision 7 (M128): a write that reads as paying is refused before
    // anything is asked, in both modes; in the mode `start` one that reads as neither paying nor
    // irreversible runs under the grant, and without one asks with `y` and `n`.
    if (op && !request.read) {
      const write = writeAsk(service, op, request, { mode: McpHost.askMode });
      if ("pays" in write) throw refusePaidWrite(conn, state, what, service, op.id);
      how = write;
    }
    // agent-apis behaviours 39 to 42 and 50 (Delivery 13): a single write of an operation the
    // user allowed with `m` runs without a question while its service's file and token are as
    // they were, it is shaped like the write that was asked (decision 42), and the allowance
    // has writes left under the grant; any other asks, and the allowance stays for those that
    // fit. A write that asks under a grant may offer `m`.
    const key = op && !request.read ? writeKey(service, op.id) : null;
    let covered: { used: number; of: number; gen: number } | null = null;
    if (op && key) {
      const held = AgentGate.writeAllowances().find((a) => a.conn === conn && a.key === key);
      const now = ApiHost.revision(service.name);
      const heldRev = (held?.data as { rev?: unknown } | undefined)?.rev;
      // The entry in force, not the one this call read before its waits.
      const current = ApiHost.serviceFor(service.name, conn);
      if (held && (heldRev !== now || rev !== now || !current)) {
        AgentGate.endWrite(conn, key);
      } else if (
        held &&
        current &&
        coveredBy(held.data, current, op, request, now) &&
        // Behaviour 50: a pause sends nothing and leaves the allowance as it was, so it is
        // checked before a write is counted.
        !apiRates.paused(conn, service, Date.now())
      ) {
        covered = AgentGate.takeWrite(conn, key);
      }
      if (!covered && rev === now) {
        const offer = allowanceOffer(service, op, request, {
          granted: AgentGate.grants().some((g) => g.conn === conn),
          tried,
          batch: false,
        });
        if (offer) what = { ...what, more: { ...offer, rev } };
      }
    }
    // Behaviour 49: the fourth read of the same bytes in a minute is refused before it is asked,
    // and pauses this connection's calls to the service. A read that is then not sent (a no, a
    // changed entry) is taken back, since only reads sent count.
    const same = request.read
      ? apiRates.sameRead(conn, service, readKey(request), Date.now())
      : null;
    if (same && !("release" in same)) throw busy(same);
    let sent: Awaited<ReturnType<typeof ApiHost.call>>;
    // agent-chat-v2 Behaviour 21: a built-in conversation hears how each write it was allowed
    // ended, sent with its status or not sent, so its record holds the line in the task that
    // asked it; a write not sent makes no line.
    let allowed = false;
    /** Whether this covered write was counted for the pay question as it was let go. */
    let counted = false;
    const told = (outcome: typeof sent | undefined) => {
      const wrote = allowed && isBuiltinConn(conn) ? writeRecord(request, outcome) : null;
      // agent-chat-v2 V32: a covered write names its allowance, whose writes are one line.
      const under =
        covered && key && op ? { under: { key, path: allowancePath(service, op) } } : {};
      if (wrote) AgentGate.wrote(conn, { ...wrote, ...under });
      // recorded-apis decision 50: counted as it was let go; one not sent is taken back.
      if (counted && !outcome?.sent) AgentGate.coveredUnsent(conn, new URL(request.url).host);
    };
    try {
      if (covered && op) {
        // A pause is checked before the write is said to run, so that no row says `allowed`
        // for a write that was not sent (second review of Delivery 13).
        const pause = apiRates.paused(conn, service, Date.now());
        if (pause) throw busy(pause);
        // Behaviour 42: shown as it happens, a log row, a notice, a transcript line.
        AgentGate.allowed(
          conn,
          tool,
          what,
          allowanceOutcome(op.id, covered.used),
          allowanceNotice(request, covered.used, undefined, writeOf(what)),
        );
      } else {
        await ask(conn, "agent-api-call", what, state, rid, {
          always: how.always ?? false,
          covered: how.covered,
          grants: how.grants ?? false,
        });
      }
      allowed = true;
      // Behaviours 48 and 49: a pause that began while the question waited holds for this call
      // too; ApiHost checks the service's once more right before it sends.
      const late = apiRates.paused(conn, service, Date.now());
      if (late) throw busy(late);
      // agent-export behaviour 8: a folder M12 refuses costs no request. Checked after the
      // call's question, so that an agent the user has not allowed learns nothing of the folder
      // and makes no notice (M1; the review of Delivery 3).
      if (args.save_as !== undefined) await AgentDownloads.saveFolderOrRefuse(conn, args.save_as);
      // recorded-apis decision 50: counted for the pay question as it is let go.
      if (covered) {
        counted = true;
        AgentGate.coveredSent(conn, new URL(request.url).host);
      }
      // What is asked is what is sent (decision 16): ApiHost sends only while the entry is still
      // the one the request was built from, checked again after the token is read (M8).
      // Behaviour 51: a write of an operation that declares `Idempotency-Key` carries Vimma's
      // key, the same one when the agent sends it again after an unknown outcome.
      sent = await callWithKey(request, {
        asked: service,
        owner: conn,
        // A conversation's call carries its own container (agent-chat-v2 V27), made if it has
        // none yet, so that its connections are partitioned with its pages.
        userContextId: agentWorkspace(conn, { create: true }).userContextId,
        fields: args.fields,
        maxChars,
        serviceMax: service.maxChars,
        ...(args.save_as === undefined
          ? {}
          : {
              saveAs: args.save_as,
              // docs/specs/agent-export.md behaviour 20: each next page of a save counts as a
              // read against the service's rates and its back-off, and its reply is told as the
              // first page's is; the read's question or grant covers it.
              follow: {
                live: () => AgentGate.isConnected(conn),
                before: () => {
                  const now = Date.now();
                  const held = apiRates.paused(conn, service, now);
                  if (held) return held;
                  const page = apiRates.take(readKind, conn, service, now, apiPerMinute());
                  return "slot" in page ? null : page;
                },
                after: (got) => {
                  if (got.status !== undefined) apiRates.replied(conn, service, got.status);
                  if (got.pause) AgentGate.notify(pauseNotice(service.name, got.pause));
                  if (got.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
                },
              },
            }),
      });
    } catch (e) {
      same?.release();
      told(undefined);
      // Behaviour 50: a `busy` refusal sends nothing and leaves the allowance as it was.
      if (covered && key && e instanceof AgentError && e.reason === "busy") {
        AgentGate.returnWrite(conn, key, covered.gen);
      } else if (covered && key) {
        AgentGate.endWrite(conn, key);
      }
      throw e;
    }
    told(sent);
    // Behaviour 41: a covered write that fails (a status of 400 or above, a timeout, a refusal)
    // ends the allowance, so that the next write asks with the failure in view; a pause the
    // service asked for sent nothing, and leaves it.
    if (covered && key && sent.net === "paused") AgentGate.returnWrite(conn, key, covered.gen);
    else if (covered && key) {
      const fine = "result" in sent && sent.status !== undefined && sent.status < 400;
      if (!fine) AgentGate.endWrite(conn, key);
    }
    // A read that went out counts towards behaviour 49's same-bytes limit; one never sent does not.
    if (NOT_SENT.has(sent.net) && !("sent" in sent && sent.sent)) same?.release();
    if (sent.net === "paused" && "error" in sent) {
      throw busy(
        apiRates.paused(conn, service, Date.now()) ?? {
          message: sent.error,
          retryAfter: PAUSE_ENDED_MS,
        },
      );
    }
    // Behaviour 49: a reply of 400 or above lengthens this connection's run of failures on the
    // service, and any other reply ends it, also one whose body the result refused. Behaviour 66:
    // a pause the reply started is said, with the service's name, the time it resumes and the
    // cause, never an address or a token.
    if (sent.status !== undefined) apiRates.replied(conn, service, sent.status);
    if (sent.pause) AgentGate.notify(pauseNotice(service.name, sent.pause));
    // Behaviour 63: a 401 that marked the token refused is said once, with the command that
    // enters it again; the agent's error stays as behaviour 14 has it.
    if (sent.tokenRefused) AgentGate.notify(tokenRefusedNotice(service.name));
    // docs/specs/agent-export.md behaviour 22: a save's next page over the rates fails the call
    // as busy, after its first page was sent.
    if ("refusal" in sent && sent.refusal) throw busy(sent.refusal);
    if ("error" in sent && sent.net === "changed") {
      AgentGate.note(conn, tool, what, "changed");
      throw new AgentError("denied", sent.error, "changed");
    }
    if ("result" in sent && sent.result.save) {
      return saveReply(conn, state, rid, { service: service.name, what, result: sent.result });
    }
    if ("result" in sent) {
      AgentGate.note(conn, tool, what, "replied", String(sent.result.status));
      return sent.result;
    }
    AgentGate.note(conn, tool, what, "stopped", stopWhy(sent.net));
    throw new AgentError("failed", nextStep(sent.error, LATER));
  },
  /**
   * A service the agent found, proposed for apis/ (docs/specs/agent-apis.md behaviours 22
   * to 25 and 35 to 36, decisions 21, 30 and 31). Refused before anything is asked while
   * `[mcp] api_propose` is "off", over the rates, and for a name that is malformed or taken, an
   * address that fails behaviour 4, or a purpose or `only` of another shape. Then the
   * description is downloaded, after the question of any command for an agent without a grant
   * (M1), and refused with nothing more asked when it does not name `base`'s origin or holds no
   * operation or more than 100 under `only`. Asked every time, under any grant, with t, k and n
   * only (a checkpoint), showing the name, the purpose, `base` whole, the operations counted and
   * `spec` whole. After `t` the service is tried in memory, after `k` its file is written; this
   * connection is then not asked again at the entry's first call. A proposal without spec and
   * base names operations of a recording (recorded-apis behaviour 16): proposeRecorded, or a
   * refusal before anything is asked while MCP is off.
   */
  async "agent-api-propose"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-api-propose"],
    rid: number | undefined,
  ): Promise<ProposeOutcome> {
    const tool = "vimma_api_propose";
    const named = { name: args.name, detail: args.name };
    if (!proposals.take(conn, Date.now())) {
      AgentGate.note(conn, tool, named, "busy");
      throw rateDenied(proposals, conn, "vimma_api_propose calls");
    }
    // Counted first (M73), so that retries of a refused proposal are held to the rate.
    refuseProposal(conn, named);
    const made = proposalCounts.get(conn) ?? 0;
    if (made >= PROPOSALS_PER_CONNECTION) {
      AgentGate.note(conn, tool, named, "busy");
      throw new AgentError(
        "denied",
        `this agent has made ${PROPOSALS_PER_CONNECTION} proposals, the most one connection may`,
        "busy",
      );
    }
    proposalCounts.set(conn, made + 1);
    // docs/specs/recorded-apis.md behaviour 16, I13: without spec and base (the validator lets
    // through both or neither) the proposal names operations of a recording. While MCP is off,
    // when `:api record` is refused and only a conversation of the built-in agent gets here, it
    // is refused before anything is asked, with words that send an agent that forgot the two
    // addresses back to them rather than the user to a command that would be refused; with MCP
    // on, a name nobody recorded is told who starts one (behaviour 5). Counted above, as any
    // refused proposal is (M73).
    if (args.spec === undefined || args.base === undefined) {
      if (!ApiRecorder.enabled) throw new AgentError("invalid-args", RECORDED_UNAVAILABLE);
      return proposeRecorded(conn, state, args, rid, named);
    }
    // agent-apis behaviours 37 and 55: a name in force for this agent (a kept service, or its
    // own try) is not taken here; the proposal may widen it, checked once its values are.
    const widens = typeof args.name === "string" && ApiHost.widenable(args.name, conn);
    let proposal;
    try {
      // A name a running try holds is taken too (agent-apis behaviour 31).
      proposal = checkProposal(args, {
        taken: ApiHost.takenNames.filter((n) => !widens || n !== args.name),
      });
    } catch (e) {
      if (e instanceof ApiProposeError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    // The validator requires it; `:api add` alone, which the user types, has none.
    if (proposal.purpose === null) {
      throw new AgentError("invalid-args", "purpose is required: what you mean to do with it");
    }
    // agent-apis decision 31: the description is read before the question, so that the
    // question can count its operations and a base it does not name costs no question. An agent
    // without a grant is asked first, as for any command (M1), since the download is a request
    // to an address it chose; under a grant this runs, as an open would.
    const before = {
      name: proposal.name,
      spec: proposal.spec,
      specHost: new URL(proposal.spec).host,
      detail: `${proposal.name} · description ${proposal.spec}`,
    };
    // Another spec or base is another service: refused as taken before anything is asked
    // (behaviour 37).
    const inForce = widens ? ApiHost.serviceFor(proposal.name, conn) : null;
    const taken = inForce ? takenAs(inForce, proposal) : null;
    if (taken) throw new AgentError("invalid-args", taken);
    // agent-task-sites T5: under a grant, a description on a site outside the task's asks once.
    await askAddress(conn, "agent-api-propose", before, state, rid, siteOfUrl(proposal.spec));
    refuseProposal(conn, before);
    if (widens) return widenService(conn, state, rid, proposal, before);
    const prepared = await ApiHost.prepareProposal(proposal);
    // The setting may have changed while the description downloaded.
    refuseProposal(conn, before);
    if ("error" in prepared) {
      AgentGate.note(conn, tool, before, "stopped", "not asked");
      throw new AgentError("failed", nextStep(prepared.error, TELL));
    }
    if (!AgentGate.isConnected(conn)) {
      throw new AgentError("failed", "the connection closed, so nothing was asked: call it again");
    }
    // agent-apis behaviour 55: the hint names how long a try lasts, the conversation of Vimma's
    // own agent or the connection of an MCP client. Behaviour 36: the purpose and the operations
    // `only` keeps of the description's.
    const what = proposeWhat(proposal, {
      lifetime: isBuiltinConn(conn) ? "conversation" : "connection",
      operations: prepared.scope,
    });
    // agent-apis behaviours 23 and 30: every time, under any grant, the built-in agent's
    // conversation grant included; the gate treats it as a checkpoint, so its answer makes no
    // grant, and only `t` or `k` allows it, saying which.
    const outcome = await ask(conn, "agent-api-propose", what, state, rid, { always: true });
    // The setting may have changed while the question waited.
    refuseProposal(conn, what);
    // Only `t` or `k` allows a proposal (the gate refuses any other yes); a yes without either
    // is refused here too, rather than taken for the lasting answer.
    if (outcome.choice !== "try" && outcome.choice !== "keep") {
      AgentGate.note(conn, tool, what, "stopped", "no answer");
      throw new AgentError(
        "failed",
        "the user did not answer whether to try or keep it: ask the user before you propose it " +
          "again",
      );
    }
    const trying = outcome.choice === "try";
    const done = trying
      ? ApiHost.tryProposed(proposal, prepared, conn, state.agent?.client ?? "an agent")
      : await ApiHost.addProposed(proposal, prepared);
    // The connection may have closed while the question waited: its try would have no owner.
    if (trying && !("error" in done) && !AgentGate.isConnected(conn)) {
      ApiHost.endTriesOf(conn);
      throw new AgentError("failed", "the connection closed, so nothing was tried: call it again");
    }
    if ("error" in done) {
      AgentGate.note(conn, tool, what, "stopped", trying ? "not tried" : "not written");
      throw new AgentError("failed", nextStep(done.error, TELL));
    }
    AgentGate.note(conn, tool, what, trying ? "tried" : "added");
    // Behaviours 25 and 31: the connection that proposed it is not asked at its first call,
    // while it is tried and once it is kept.
    let mine = proposedHere.get(conn);
    if (!mine) proposedHere.set(conn, (mine = new Set()));
    mine.add(`${proposal.name} ${proposal.origin}`);
    return trying
      ? { tried: proposal.name, operations: done.operations }
      : { added: proposal.name, operations: done.operations };
  },

  /**
   * A recording an agent asks for (docs/specs/recorded-apis.md behaviours 46 to 53, security
   * M94 and RA14). A start is counted first (behaviour 49), then refused before anything is asked
   * when a check fails (behaviour 47), and then run under the connection's grant, or without
   * one asked each time with `y` and `n` only (behaviour 48, agent-one-question row 23); after
   * the `y` or the grant its checks are made again, with the tab's site (M8),
   * and only then does the recording start. A stop asks nothing and ends only the recording this
   * caller asked for (behaviour 52).
   */
  async "agent-api-record"(
    conn: ConnId,
    state: AgentConn,
    args: AgentArgs["agent-api-record"],
    rid: number | undefined,
  ) {
    if (args.action === "stop") return stopRecordingOf(conn);
    return startRecording(conn, state, args.name, args.tab, rid);
  },

  /**
   * A file of the agent's content (docs/specs/agent-export.md behaviours 6 to 12; security.md
   * M75): Vimma's own agent's only, refused before anything else for any other connection
   * (runAgentCommand). Over the rates, a name or content the checks refuse, or a folder M12
   * refuses, is refused before anything is asked. Run under the conversation's grant, and without
   * it asked each time with y and n only (a checkpoint, decision 6; agent-one-question row 25),
   * showing the name Vimma will use, the type, the size, the rows or lines and the folder;
   * `:mcp request` shows the text whole from the gate's frozen copy, which is what the yes
   * writes. Then the file is written and checked as M13 checks a download
   * (AgentDownloads.writeSave).
   */
  async "agent-save"(
    conn: ConnId,
    state: AgentConn,
    { name, content }: AgentArgs["agent-save"],
    rid: number | undefined,
  ) {
    AgentDownloads.takeSave(conn, name, rateDenied);
    let file;
    try {
      file = prepareSave(name, content, {
        maxChars: McpHost.config?.saveMaxChars ?? SAVE_MAX_CHARS.default,
      });
    } catch (e) {
      if (e instanceof SaveError) throw new AgentError("invalid-args", e.message);
      throw e;
    }
    const folder = await AgentDownloads.saveFolderOrRefuse(conn, name);
    const shownName = await AgentDownloads.freeSaveName(folder.dir, file.name);
    const what = saveWhat(file, { name: shownName, dir: folder.shown });
    await ask(conn, "agent-save", what, state, rid, { always: true });
    let written;
    try {
      written = await AgentDownloads.writeSave(file, {
        dir: folder.dir,
      });
    } catch (e) {
      if (!(e instanceof AgentDownloads.SaveRefused)) throw e;
      AgentGate.note(conn, SAVE_TOOL, what, "stopped", "not saved");
      AgentGate.notify(`deleted "${shownName}": ${e.message}`);
      throw new AgentError(
        "failed",
        `the file was not saved (${e.message}): ask the user before you save it again`,
      );
    }
    AgentGate.notify(
      downloadSavedNotice({ name: written.saved, dir: folder.shown, scan: written.scan }),
      // agent-one-question decision 20: a file saved and scanned is routine; a scan that
      // failed or was partial is said.
      { routine: written.scan === "clean" || written.scan === "none" },
    );
    return {
      saved: written.saved,
      rows: file.rows,
      lines: file.lines,
      bytes: file.bytes,
      dir: folder.shown,
    };
  },
};

/** The API commands' handlers, for agent-commands.mts alone (tools/layering/layers.ts). */
export const apiCommands = () => COMMANDS;
