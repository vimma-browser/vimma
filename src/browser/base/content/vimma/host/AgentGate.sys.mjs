/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent role's gate (docs/specs/vimma-mcp.md, decisions 12-22): every agent request but
// hello and ping waits here for the user's answer, or runs under its connection's grant, which
// covers every tool but those that always ask (docs/specs/mcp-grants.md G1, G2), among them the
// checkpoints, sending a form and paying, which are one yes or no that leaves the grant as it was
// (docs/specs/mcp-checkpoints.md C1). Core's AgentQueue holds the rules (the queue and its caps, the mute, the grants); this
// adds the clock: the ask timeout (50 s, `[mcp] ask_timeout`) and the grants' expiry. A
// checkpoint asked by a conversation of the chat has no timer: it waits until it is answered,
// withdrawn by a stop, or ended by a restart (docs/specs/agent-chat-v2.md V1). One per app, in
// memory only: nothing here is written to disk (decision 22), and a restart ends it all.
//
// The question itself (ui/agent-prompt.mjs, host/agent-ui.mjs: the line, the status bar's
// `◇ agent 1?`, `ctrl+b shift+a`) watches the gate through `addListener` and answers through
// `answer`. While an agent may be running (MCP on, or an agent CLI's ticket live), a new
// full-control connection asks here too (`askFull`, decision 29 C), as a question of its own
// that no grant can cover.
//
// Every agent request that is answered, runs under a grant or is denied goes into `:mcp log`
// (docs/specs/mcp-drive.md D14), the last 100, in memory only like the grants.
//
// What the gate keeps from a caller (a label, a request's `what`) is its own frozen copy, taken
// when it is handed in, and what it hands out (the getters, `grants()`, every listener's event)
// is frozen too (docs/security/12-agents-mcp.md M62): neither a caller that changes its object
// after asking nor a reader that writes to what it read can change what a question shows, what its
// answer is checked against, or `:mcp log`.

import { AgentLog, AgentQueue, frozenCopy, grantLength, isBuiltinConn } from "../core/agent.mjs";
import {
  BOOKMARKLET_TOOL,
  FULL_CONTROL,
  PAGE_CLIENT,
  SHOW_TOOL,
  isCheckpoint,
  isRecordAsk,
  isProposal,
  logPlace,
  offersMore,
  offersReads,
} from "../core/agent-prompt.mjs";
import { siteKey } from "../core/task-sites.mjs";
import { McpHost } from "./mcp-ops.mjs";
import { fieldsOf } from "./browser-ops.mjs";

/** @import { Answer, ConnId, Resolution } from "../core/agent.mjs" */

const lazy = /** @type {Lazy<"clearTimeout" | "setTimeout">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** Test-only: the ask timeout in ms, in place of `[mcp] ask_timeout`. */
const ASK_TIMEOUT_PREF = "vimma.mcp.askTimeoutMs";
const DEFAULT_ASK_TIMEOUT_S = 50;
const DEFAULT_GRANT = { grantMinutes: 0, grantMaxMinutes: 480 };

/**
 * What a call touches, for its question, its notices and the log: plain data, shown as text.
 * @typedef {Readonly<Record<string, unknown>>} GateWhat
 */

/**
 * @typedef {{ allow: true, grant?: { until: number }, choice?: "try" | "keep" | "reads",
 *   answered?: true }
 *   | { allow: false, reason: "user" | "timeout" | "busy" | "muted" | "ignored" | "cancelled" }}
 *   Outcome  `choice`: `t` or `k` on a proposal's question (docs/specs/agent-apis.md behaviour
 *   30), or `r` on a recorded one that offers it (docs/specs/recorded-apis.md behaviour 68); `answered`: the user answered this request's own question yes, so its site joins the
 *   task's sites (docs/specs/agent-task-sites.md T3)
 * @typedef {{ client: string, version?: string, via?: string, since: number }} AgentLabel
 * @typedef {{ id: number, conn: ConnId, tool: string, what: GateWhat, label: AgentLabel,
 *   asked: number, deadline: number | null }} Question  `deadline`: null for a conversation's
 *   checkpoint, which waits until it is answered (agent-chat-v2 V1)
 * @typedef {{ kind: "asked", question: Question }
 *   | { kind: "answered", question: Question, answer: string,
 *       length: { minutes: number, capped: boolean } | null, released?: number,
 *       choice?: "try" | "keep" | "reads" }
 *   | { kind: "timeout", question: Question }
 *   | { kind: "ran", conn: ConnId, tool: string, what: GateWhat, label: AgentLabel,
 *       until: number }
 *   | { kind: "notice", text: string, hold?: boolean }
 *   | { kind: "wrote", conn: ConnId, method: string, url: string, status: number | null,
 *       sent: boolean, under?: { key: string, path: string } }
 *   | { kind: "allowed", conn: ConnId, tool: string, what: GateWhat, label: AgentLabel,
 *       text: string }}
 *   GateEvent  what listeners hear, for the notices (decisions 16, 20, 23; `notice`: an agent
 *   download's, decision 31); `wrote`: how an API write a conversation allowed ended, for its
 *   stored record (agent-chat-v2 Behaviour 21): `sent` when it reached the network, its
 *   `status` null when no reply came, `under` the standing allowance that covered it (its key and
 *   the operation's path, agent-chat-v2 V32); `allowed`: an API write a standing allowance covered, run
 *   without a question, with its notice's text (docs/specs/agent-apis.md behaviour 42)
 */

const queue = new AgentQueue();
/** Agent connections after their hello: what the question and `:mcp` call them. */
/** @type {Map<ConnId, AgentLabel>} */
const labels = new Map();
/** Waiting requests: what is asked, and how to answer the agent. */
/** @type {Map<number, Question & { resolve: (o: Outcome) => void, timer: number | null }>} */
const pending = new Map();
/** @type {Set<(event?: GateEvent) => void>} */
const listeners = new Set();
/** When an allowed request last ran (the status bar's `◇ agent ·`). @type {number | null} */
let ranAt = null;
/** The queue's key for full-control questions (decision 29 C); never an agent connection. */
const FULL_CONN = "full";
/**
 * The queue's key for downloads no agent connection asked for (decision 31): a page's own in the
 * agent workspace, or one whose agent is gone. Never granted; `x` is a plain no.
 */
const PAGE_CONN = "page";
/** `:mcp log`: the agents' calls and what came of them. */
const log = new AgentLog();
/**
 * The writes standing allowances ran under each grant, by site (recorded-apis decision 50), for
 * the pay question, by countKey: `until`, the end of the grant they ran under, so that a count
 * from a grant that has since ended or been replaced is not carried into the next.
 * @type {Map<string, { until: number, sites: Map<string, number> }>}
 */
const coveredWrites = new Map();
/** Each connection's `vimma-ctl mcp` session, whose grant a reconnect gets back (S3). */
const sessions = new Map();

/**
 * Where a connection's covered writes are counted: by its session when it has one, since a
 * reconnect of that session gets the same grant back (mcp-session-grants S3), so the count goes
 * with the grant. @param {ConnId} conn
 */
const countKey = (conn) => (sessions.has(conn) ? `session:${sessions.get(conn)}` : `conn:${conn}`);

/** A host's site, as the count and the pay question compare them. @param {unknown} host */
function siteOfHost(host) {
  let h = String(host ?? "").toLowerCase();
  // An IPv6 literal, bracketed with its port or bare, is its own site.
  const bracketed = /^\[([^\]]*)\](?::\d+)?$/.exec(h);
  if (bracketed) return bracketed[1] ?? "";
  if ((h.match(/:/g) ?? []).length === 1) h = h.replace(/:\d+$/, "");
  // A fully qualified name's trailing dot names the same site, and Firefox's base domain keeps
  // it (nsEffectiveTLDService::GetBaseDomainInternal), so it goes first.
  h = h.replace(/\.+$/, "");
  if (!h) return "";
  try {
    return Services.eTLD.getBaseDomainFromHost(h);
  } catch {
    // An IP address or a single-label host is its own site.
    return h;
  }
}

/** The end of `conn`'s grant in force, 0 for none. @param {ConnId} conn */
const grantUntil = (conn) => queue.grants(Date.now()).find((g) => g.conn === conn)?.until ?? 0;

/**
 * The covered writes `conn` sent under its grant in force for a pay question on the sites of
 * `hosts` (a payment frame's and its tab's, which differ for a payment provider's frame):
 * those on them, or, when none ran there, all of them with the site they ran on (`on`, or how
 * many sites), so that a checkout on another site still shows them.
 * @param {ConnId} conn @param {unknown[]} hosts
 * @returns {{ n: number, on?: string }}
 */
function coveredOn(conn, hosts) {
  const c = coveredWrites.get(countKey(conn));
  // Kept after its grant ends, for the pay question that asks all the same, until another
  // grant starts a count of its own.
  const until = grantUntil(conn);
  if (!c || (until && c.until !== until)) return { n: 0 };
  const sites = new Set(hosts.map(siteOfHost).filter(Boolean));
  const here = [...sites].reduce((n, site) => n + (c.sites.get(site) ?? 0), 0);
  if (here) return { n: here };
  const elsewhere = [...c.sites].filter(([, n]) => n > 0);
  const n = elsewhere.reduce((sum, [, k]) => sum + k, 0);
  if (!n) return { n: 0 };
  const [[only = ""] = []] = elsewhere;
  return { n, on: elsewhere.length === 1 ? only : `${elsewhere.length} sites` };
}

/**
 * One call into the log: who, what it touched as its question showed it, and the outcome.
 * Full control's questions are not an agent's calls (it has `:control` and its own notices).
 * @param {ConnId} conn @param {string} tool @param {unknown} what  the question's `what`
 * @param {import("../core/agent.mjs").LogOutcome} outcome
 * @param {string} [why]  what stopped a call that ran (`stopped`)
 */
function record(conn, tool, what, outcome, why) {
  if (conn === FULL_CONN) return;
  const w = fieldsOf(what);
  const detail =
    typeof w.detail === "string"
      ? w.detail
      : typeof w.keys === "string"
        ? w.keys
        : typeof w.url === "string"
          ? w.url
          : typeof w.name === "string"
            ? w.name
            : Number.isInteger(w.count)
              ? `${w.count} tabs`
              : "";
  log.add({
    at: Date.now(),
    client: labels.get(conn)?.client ?? "",
    tool,
    title: typeof w.title === "string" ? w.title : "",
    // A step that also lists the page says so, as its question did (issue #584).
    detail: w.elements === true ? `${detail}, then vimma_elements` : detail,
    outcome,
    ...(why ? { why } : {}),
    // What `:mcp log <text>` filters by (agent-apis behaviour 62).
    ...logPlace(w),
  });
}

/** Connections that are not an agent's: no grant, and not listed. */
/** @type {Set<ConnId>} */
const NOT_AGENTS = new Set([FULL_CONN, PAGE_CONN]);

/**
 * Withdraw question `id` unanswered: its connection went away.
 * @param {number} id
 */
function cancel(id) {
  const p = pending.get(id);
  if (!p || !queue.cancel(id)) return;
  pending.delete(id);
  lazy.clearTimeout(p.timer);
  record(p.conn, p.tool, p.what, "cancelled");
  p.resolve({ allow: false, reason: "cancelled" });
  changed();
}

/**
 * Tell every listener. Never throws: it runs after the gate changed (a call logged as run, a
 * question queued with its timer), so a throw here would leave the gate half-updated (#1027).
 * @param {GateEvent} [event]
 */
function changed(event) {
  // One frozen copy for every listener: none can change what the next one hears (M62). The
  // gate's own copies inside it (a request's `what`, a label) are passed through as they are.
  /** @type {Readonly<GateEvent> | undefined} */
  let told;
  try {
    told = event === undefined ? undefined : frozenCopy(event);
  } catch (e) {
    // Cannot happen: every event is built from primitives and the gate's own copies (announce
    // and notify copy what they are handed first). Kept so a throw here never leaves the gate
    // half-updated; the listeners would hear a plain change, without the event.
    console.error("vimma agent gate:", e);
  }
  for (const listener of listeners) {
    try {
      listener(told);
    } catch (e) {
      console.error("vimma agent gate:", e);
    }
  }
}

/**
 * Question `id` as it was asked: its `what` and `label` are the gate's frozen copies (M62).
 * @param {number} id
 * @returns {Readonly<Question> | null}
 */
const questionOf = (id) => {
  const p = pending.get(id);
  if (!p) return null;
  const { conn, tool, what, label, asked, deadline } = p;
  return Object.freeze({ id, conn, tool, what, label, asked, deadline });
};

/**
 * Question `id` is denied as `timeout` after `ms`.
 * @param {number} id @param {number} ms
 */
function expireAfter(id, ms) {
  return lazy.setTimeout(() => {
    const question = questionOf(id);
    settle(queue.expire(id, Date.now()).resolved);
    changed(question ? { kind: "timeout", question } : undefined);
  }, ms);
}

function askTimeoutMs() {
  const override = Services.prefs.getIntPref(ASK_TIMEOUT_PREF, 0);
  if (override > 0) return override;
  return (McpHost.config?.askTimeout ?? DEFAULT_ASK_TIMEOUT_S) * 1000;
}

/**
 * Answer the agents of the requests `resolved` names.
 * @param {readonly Resolution[]} resolved
 * @param {{ until: number }} [grant]
 * @param {number} [answered]  the question the user answered: the others a grant released ran
 *   under it unseen, so each is logged as a call under a grant, and the grant's notice counts
 *   them (mcp-grants behaviour 1)
 * @param {boolean} [here]  the answer was `a` on a form checkpoint, whose allowance released the
 *   others, which ran under the grant unseen (docs/specs/mcp-consequence.md K5)
 * @param {"try" | "keep" | "reads"} [choice]  `t` or `k` on the answered proposal (agent-apis
 *   behaviour 30), or `r` (recorded-apis behaviour 68)
 * @param {boolean} [more]  the answer was `m` on an API write's question (agent-apis behaviour 50)
 * @returns {number} how many waiting calls the grant released
 */
function settle(resolved, grant, answered, here = false, choice = undefined, more = false) {
  let released = 0;
  for (const r of resolved) {
    const p = pending.get(r.id);
    if (!p) continue;
    pending.delete(r.id);
    lazy.clearTimeout(p.timer);
    // No notice of its own: it would replace the grant's at once, which counts these instead.
    const unseen = r.allow && (grant || here) && r.id !== answered;
    if (unseen) released++;
    // mcp-checkpoints Behaviour 6: the user's yes or no to a payment or a form is told apart.
    const checkpoint = isCheckpoint(p);
    record(
      p.conn,
      p.tool,
      p.what,
      unseen
        ? "grant"
        : r.allow && more && r.id === answered
          ? "more"
          : r.allow
            ? checkpoint
              ? here
                ? "checkpoint-here"
                : "checkpoint-yes"
              : "yes"
            : r.reason === "user" && checkpoint
              ? "checkpoint-no"
              : r.reason,
    );
    if (r.allow) ranAt = Date.now();
    p.resolve(
      r.allow
        ? {
            allow: true,
            ...(grant ? { grant: { until: grant.until } } : {}),
            ...(choice && r.id === answered ? { choice } : {}),
            ...(r.id === answered ? { answered: /** @type {true} */ (true) } : {}),
          }
        : /** @type {Outcome} */ ({ allow: false, reason: r.reason }),
    );
  }
  return released;
}

export const AgentGate = {
  /**
   * An agent connection said hello: it may ask from now on.
   * @param {ConnId} conn
   * @param {{ client: string, version?: string, via?: string }} label  self-reported: labels only
   * @param {string} [session]  its `vimma-ctl mcp` process's id, which gets back the grant of
   *   that process's dropped link (docs/specs/mcp-session-grants.md S3)
   */
  connect(conn, label, session) {
    // Copied first: a label that cannot be copied throws before the queue knows the connection.
    const kept = frozenCopy({ ...label, since: Date.now() });
    queue.connect(conn, { ...(session ? { session } : {}), now: Date.now() });
    labels.set(conn, kept);
    // Only a session the queue took: a second claim while the first is open gets none (S3).
    const taken = queue.conns.get(conn)?.session;
    if (taken !== undefined) sessions.set(conn, taken);
    changed();
  },

  /**
   * The connection closed: its waiting requests go unanswered and its grant ends (decision 22),
   * unless the same session reconnects in time (mcp-session-grants S3).
   * @param {ConnId} conn
   */
  disconnect(conn) {
    const had = labels.delete(conn);
    // A session's count waits for its reconnect, as its grant does; a later grant replaces it.
    if (!sessions.delete(conn)) coveredWrites.delete(countKey(conn));
    for (const id of queue.disconnect(conn, Date.now())) {
      const p = pending.get(id);
      if (!p) continue;
      pending.delete(id);
      lazy.clearTimeout(p.timer);
      record(p.conn, p.tool, p.what, "cancelled");
      p.resolve({ allow: false, reason: "cancelled" });
    }
    if (had) changed();
  },

  /**
   * An agent request: resolves once it may run (a yes, or its connection's grant)
   * or is denied (no, timeout, busy, muted). The caller checks again, when it runs, that what
   * was asked about is still so (decision 19).
   * @param {ConnId} conn
   * @param {string} tool  the MCP tool (core AGENT_TOOLS)
   * @param {GateWhat} asked  what it touches, for the question: plain data, shown as text. The gate
   *   keeps a frozen copy taken now (M62): the question, the answer's checks and the log use it,
   *   whatever the caller does to its object afterwards
   * @param {{ always?: boolean, covered?: true | string, grants?: boolean,
   *   onCancel?: (cancel: () => void) => void }} [options]
   *   `always`: ask even under a grant (a dangerous download, decision 31 d); `covered`: a form
   *   the connection's grant runs all the same, `true` for a harmless one or the allowance key
   *   that `a` makes (docs/specs/mcp-consequence.md K1, K5); `grants`: with `always` and an
   *   allowance key, `a` makes the grant when there is none and adds the allowance (a token
   *   service's read, docs/specs/agent-apis.md behaviour 16); `onCancel` is given a way to
   *   withdraw the question unanswered
   * @returns {Promise<Outcome>}
   */
  request(conn, tool, asked, { always = false, covered, grants = false, onCancel } = {}) {
    const label = labels.get(conn);
    if (!label) return Promise.resolve({ allow: false, reason: "busy" });
    // recorded-apis decision 50: a pay question says how many writes a standing allowance ran
    // under this grant, on its site or else on the site named: Vimma's count, never one the
    // caller's data held.
    const fields = /** @type {Record<string, unknown>} */ (asked);
    const pay = fields?.pay;
    let shown = asked;
    if (pay && typeof pay === "object") {
      const rest = { .../** @type {Record<string, unknown>} */ (pay) };
      delete rest.underM;
      delete rest.underMOn;
      const { n, on } = coveredOn(conn, [rest.site, rest.top]);
      const count = n ? { underM: n, ...(on ? { underMOn: on } : {}) } : {};
      shown = /** @type {GateWhat} */ ({ ...fields, pay: { ...rest, ...count } });
    }
    const what = frozenCopy(shown);
    const now = Date.now();
    const admission = queue.ask(conn, tool, now, {
      always,
      ...(covered === undefined ? {} : { covered }),
      ...(grants ? { grants } : {}),
    });
    if (admission.kind === "run") {
      record(conn, tool, what, "grant");
      ranAt = now;
      changed({ kind: "ran", conn, tool, what, label, until: admission.grant.until });
      return Promise.resolve({ allow: true, grant: { until: admission.grant.until } });
    }
    if (admission.kind === "deny") {
      record(conn, tool, what, admission.reason);
      return Promise.resolve({ allow: false, reason: admission.reason });
    }
    const { id } = admission;
    const timeout = admission.untimed ? null : askTimeoutMs();
    return new Promise((resolve) => {
      const timer = timeout === null ? null : expireAfter(id, timeout);
      pending.set(id, {
        id,
        conn,
        tool,
        what,
        label,
        asked: now,
        deadline: timeout === null ? null : now + timeout,
        resolve,
        timer,
      });
      try {
        onCancel?.(() => cancel(id));
      } catch (e) {
        // The caller could not keep its way to withdraw the question: withdraw it now, so no
        // question waits with its timer behind a promise that never settles (#1027).
        console.error("vimma agent gate:", e);
        cancel(id);
        return;
      }
      changed({ kind: "asked", question: /** @type {Question} */ (questionOf(id)) });
    });
  },

  /**
   * A download no agent connection asked for (decision 31): asks as "a page in the agent
   * workspace", with no grant.
   * @param {string} tool @param {GateWhat} what
   * @param {{ always?: boolean, onCancel?: (cancel: () => void) => void }} [options]
   * @returns {Promise<Outcome>}
   */
  askPage(tool, what, options) {
    if (!labels.has(PAGE_CONN)) this.connect(PAGE_CONN, { client: PAGE_CLIENT });
    return this.request(PAGE_CONN, tool, what, options);
  },

  /**
   * Whether `conn` is an agent connection after its hello, still open.
   * @param {ConnId | null | undefined} conn
   */
  isConnected(conn) {
    return conn !== null && conn !== undefined && !NOT_AGENTS.has(conn) && labels.has(conn);
  },

  /**
   * A notice for the window that asks (an agent download's, decision 31).
   * @param {string} text
   * @param {{ hold?: boolean }} [options]  hold: until no question waits (spec ship-vimma-ctl)
   */
  notify(text, options) {
    // Copied here: a value that cannot be copied throws to this caller, before anyone is told.
    changed(frozenCopy({ kind: "notice", text, ...options }));
  },

  /**
   * A new full-control connection while MCP is on or an agent CLI's ticket is live (decision
   * 29 C): resolves once the user answered
   * yes, or with the denial (no, `x`, timeout, a full queue). Nothing is remembered: the next
   * connection asks again.
   * @param {string | null} code  the code the client printed on its terminal, shown in the
   *   question so the user answers for the client they ran (security.md S13)
   * @param {(cancel: () => void) => void} [onCancel]  given a way to withdraw the question
   *   (the connection closed while it waited)
   * @returns {Promise<Outcome>}
   */
  askFull(code, onCancel) {
    // One connection key for every full-control question: one waits at a time, and three noes
    // in a row mute them all for a minute (decision 18), so a token holder cannot flood.
    if (!labels.has(FULL_CONN)) this.connect(FULL_CONN, { client: "vimma-ctl" });
    if (AgentGate.waiting.some((q) => q.conn === FULL_CONN)) {
      return Promise.resolve({ allow: false, reason: "busy" });
    }
    // onCancel goes through request(), which withdraws the question if it throws (#1027).
    return this.request(FULL_CONN, FULL_CONTROL, code ? { code } : {}, { onCancel });
  },

  /**
   * The user's answer to question `id` (the prompt line): `once`, `deny`, `mute`
   * (`x`), or `grant` for `minutes` (capped at `[mcp] grant_max_minutes`).
   * @param {number} id
   * @param {Answer | { kind: "grant", minutes: number | null } | { kind: "here" }
   *   | { kind: "more" }} answer  `choice` on `once`: `t` or `k`, which only a proposal's
   *   question takes (agent-apis behaviour 30); `more`: `m` on an API write's question that
   *   offers a standing allowance (agent-apis behaviour 50), which the gate fills in from what
   *   the question showed
   * @returns {{ minutes: number, capped: boolean } | null} the grant's length, for a grant
   */
  answer(id, answer) {
    const question = questionOf(id);
    let length = null;
    const choice = answer.kind === "once" ? answer.choice : undefined;
    // A proposal is tried or kept, each with its own key (agent-apis behaviour 30, decision 28):
    // a yes without `t` or `k` (`y`, `a`, a count) is no answer, so a key pressed by habit picks
    // no lifetime; and `t` or `k` answers nothing else.
    // Decision 31: the question before a proposal's description is read asks as any command.
    const proposal = !!question && isProposal(question);
    if (
      proposal &&
      answer.kind === "once" &&
      choice !== "try" &&
      choice !== "keep" &&
      choice !== "reads"
    ) {
      return null;
    }
    // Decision 48: a widening is only tried; `:api keep`, which the user types, writes it.
    if (proposal && choice === "keep" && question?.what?.widen === true) return null;
    // recorded-apis behaviour 68: `r` answers only a recorded proposal whose question, as the
    // gate froze it, offers it, never a widening's: what it labels is what the user was shown.
    if (choice === "reads" && !(question && offersReads(question))) return null;
    if (choice !== undefined && !proposal) return null;
    // docs/specs/recorded-apis.md behaviour 48: a recording's start takes `y` and a no only, so
    // a grant, a count, `m` or `x` answers nothing there, whatever the window sent.
    if (
      question &&
      isRecordAsk(question) &&
      !(answer.kind === "once" && choice === undefined) &&
      answer.kind !== "deny"
    ) {
      return null;
    }
    /** @type {Answer} */
    let final = choice ? { kind: "once" } : /** @type {Answer} */ (answer);
    // Full control, a page's download, a show (mcp-drive D4) and a bookmarklet (bookmarklets
    // B14) are one yes or no: no grant covers them, and `x` is a plain no.
    if (
      question?.tool === FULL_CONTROL ||
      question?.tool === SHOW_TOOL ||
      question?.tool === BOOKMARKLET_TOOL ||
      question?.conn === PAGE_CONN
    ) {
      if (answer.kind === "grant") return null;
      if (answer.kind === "mute") final = { kind: "deny" };
    }
    // A proposal's `k` writes an entry that outlasts the connection (agent-apis behaviour 24):
    // `a` or a count, pressed by habit to grant a busy agent, is no answer.
    if (proposal && (answer.kind === "grant" || answer.kind === "here")) return null;
    // docs/specs/agent-apis.md behaviour 50, decision 43: `m` answers only an API write's
    // question that offers a standing allowance; anywhere else it is no answer.
    if (answer.kind === "more" && !(question && offersMore(question))) return null;
    // A save leaves a file that outlasts the grant (docs/specs/agent-export.md behaviour 7):
    // only `y` writes it.
    if (question?.tool === "vimma_save" && answer.kind === "grant") return null;
    // A dangerous download is allowed for that one file only (decision 31 d): no grant.
    const asked = fieldsOf(question?.what);
    if (answer.kind === "grant" && (asked.danger || asked.unscanned)) return null;
    // docs/specs/agent-task-sites.md T5: under a grant, an address on a site the task has not
    // used is one yes or no, and its `y` allows that site for the rest of the grant, as `a`
    // allows a form's button (K5). The grant ended while it waited: a yes to this call alone.
    const newSite = fieldsOf(asked.newSite).key;
    if (question && typeof newSite === "string" && !isCheckpoint(question)) {
      if (answer.kind === "grant" || answer.kind === "here") return null;
      if (answer.kind === "mute") final = { kind: "deny" };
      if (answer.kind === "once") {
        const granted = queue.grants(Date.now()).some((g) => g.conn === question.conn);
        final = granted ? { kind: "here", key: newSite } : { kind: "once" };
      }
    }
    // A checkpoint is one yes or no (mcp-checkpoints Behaviour 1, 2): a grant answer allows that
    // step once and makes no grant, and its `x` is a plain no, so the agent goes on under the
    // grant it had.
    if (question && isCheckpoint(question)) {
      if (answer.kind === "mute") final = { kind: "deny" };
      if (answer.kind === "grant") final = { kind: "once" };
      // mcp-consequence K5: `a` on a form checkpoint that offers it allows that button on that
      // site for the rest of the grant; anywhere else it is no answer.
      if (answer.kind === "here") {
        const key = fieldsOf(fieldsOf(question.what).here).key;
        if (typeof key !== "string" || fieldsOf(question.what).pay) return null;
        // The grant ended while the question waited: nothing for the allowance to last with.
        const granted = queue.grants(Date.now()).some((g) => g.conn === question.conn);
        final = granted ? { kind: "here", key } : { kind: "once" };
      }
    } else if (answer.kind === "here") {
      return null;
    }
    if (answer.kind === "more") {
      // The allowance is what the question showed, the gate's frozen copy (M62): its key, and
      // the shape a later write must have (decision 42).
      const more = fieldsOf(fieldsOf(question?.what).more);
      final = { kind: "more", key: String(more.key), data: more };
    }
    if (final.kind === "grant") {
      length = grantLength(
        /** @type {{ minutes: number | null }} */ (answer).minutes,
        McpHost.config ?? DEFAULT_GRANT,
      );
      final = { kind: "grant", minutes: length.minutes };
    }
    const { resolved, grant } = queue.answer(id, final, Date.now());
    // recorded-apis decision 50: a grant the answer made starts a count of its own, even when
    // it ends when the one before did (a grant for the whole connection).
    if (grant) coveredWrites.delete(countKey(grant.conn));
    const released = settle(
      resolved,
      grant,
      id,
      final.kind === "here",
      choice,
      final.kind === "more",
    );
    // Only a grant the answer made has a length to tell: `a` on a token service's read under a
    // grant in force adds the service and keeps the grant's end (agent-apis behaviour 16).
    const granted = resolved.length && length && grant ? length : null;
    changed(
      question && resolved.length
        ? {
            kind: "answered",
            question,
            answer: final.kind,
            length: granted,
            released,
            ...(choice ? { choice } : {}),
          }
        : undefined,
    );
    return granted;
  },

  /**
   * A built-in conversation's task was sent with `Enter` (docs/specs/builtin-agent.md B18): the
   * user's own key press in Vimma's window grants that conversation's connection for its
   * lifetime, with no question. Only AgentChat calls it, for its own connections.
   * @param {ConnId} conn
   * @returns {boolean} false for a connection that is not open
   */
  grantConnection(conn) {
    if (!isBuiltinConn(conn) || !labels.has(conn)) return false;
    const made = queue.grantConnection(conn);
    if (made) coveredWrites.delete(countKey(conn));
    if (made) changed();
    return made;
  },

  /**
   * Whether `conn`'s grant in force holds `site` among its task's sites (agent-task-sites T4).
   * @param {ConnId} conn @param {string} site
   */
  hasTaskSite(conn, site) {
    return queue.allows(conn, siteKey(site), Date.now());
  },

  /**
   * A built-in conversation's task starts or ends (docs/specs/agent-chat-v2.md V1): while it
   * runs, its checkpoints wait without a time limit; at its end those still waiting (a
   * download's) get the ask timeout from now. Only AgentChat calls it, for its own connections.
   * @param {ConnId} conn @param {boolean} running
   */
  task(conn, running) {
    if (!isBuiltinConn(conn)) return;
    const timed = queue.task(conn, running);
    if (!timed.length) return;
    const now = Date.now();
    const timeout = askTimeoutMs();
    for (const id of timed) {
      const p = pending.get(id);
      if (!p) continue;
      p.timer = expireAfter(id, timeout);
      p.deadline = now + timeout;
    }
    changed();
  },

  /**
   * The number of the task a built-in conversation runs or ran last (0 before its first), so
   * that a question that ended unanswered is not asked again in that task
   * (docs/specs/recorded-apis.md behaviour 41).
   * @param {ConnId} conn
   */
  taskNumber(conn) {
    return queue.taskNumber(conn);
  },

  /**
   * Withdraw every question `conn` waits on, unanswered, its connection staying open: a stop of
   * a conversation (builtin-agent Behaviour 16), whose downloads ask after the step that
   * started them and so are not among its running calls (agent-chat-v2 Behaviour 2).
   * @param {ConnId} conn
   */
  withdraw(conn) {
    for (const p of [...pending.values()]) if (p.conn === conn) cancel(p.id);
  },

  /**
   * End one connection's grant (`ctrl+Enter`, a task's end: builtin-agent B18).
   * @param {ConnId} conn
   * @returns {boolean} whether it had one
   */
  endGrant(conn) {
    const ended = queue.endGrant(conn);
    if (ended) changed();
    return ended;
  },

  /**
   * Ends every connection's allowance for a service the user removed (docs/specs/agent-apis.md
   * decision 59).
   * @param {string} name
   */
  endApiAllowances(name) {
    if (queue.endApiAllowances(name)) changed();
  },

  /**
   * One write a standing allowance covers (docs/specs/agent-apis.md behaviours 41 and 42), or
   * null when none does: `conn`'s grant ended, it holds none under `key`, or its 10 are spent.
   * The caller has checked the write's shape and its service's file and token first.
   * @param {ConnId} conn @param {string} key
   * @returns {{ used: number, of: number, data: unknown, gen: number } | null}
   */
  takeWrite(conn, key) {
    // recorded-apis decision 50: while a pay question of this connection waits, its writes ask,
    // so that none is added to what the question counts before the user answers it.
    if (this.payWaiting(conn)) return null;
    const taken = queue.takeWrite(conn, key, Date.now());
    if (taken) changed();
    return taken;
  },

  /**
   * Whether a pay question of `conn` waits (recorded-apis decision 50): its covered writes are
   * held until it is answered. @param {ConnId} conn
   */
  payWaiting(conn) {
    for (const p of pending.values()) {
      const pay = /** @type {Record<string, unknown> | undefined} */ (p.what)?.pay;
      if (p.conn === conn && pay && typeof pay === "object") return true;
    }
    return false;
  },

  /**
   * Whether a write takeWrite covered is still covered when its turn comes, after the pace's wait
   * (docs/specs/recorded-apis.md behaviours 28 and 39): the same allowance, the grant in force,
   * the connection not muted.
   * @param {ConnId} conn @param {string} key @param {number} gen  takeWrite's `gen`
   */
  holdsWrite(conn, key, gen) {
    return queue.holdsWrite(conn, key, gen, Date.now());
  },

  /**
   * A covered write runs (behaviour 42): its `:mcp log` row says which of the allowance's writes
   * it is, and the notice, the chat's transcript line and the status bar's count are told.
   * @param {ConnId} conn @param {string} tool @param {GateWhat} asked  as its question would show
   * @param {string} why  `writes of <operation>, 3 of 10` @param {string} text  the notice
   */
  allowed(conn, tool, asked, why, text) {
    const what = frozenCopy(asked);
    record(conn, tool, what, "allowance", why);
    ranAt = Date.now();
    const label = labels.get(conn);
    changed(label ? { kind: "allowed", conn, tool, what, label, text } : undefined);
  },

  /**
   * A covered write is let go to the network (recorded-apis decision 50): counted by its host's
   * site for the pay question, under the grant in force, and kept after it ends until another
   * grant starts a count of its own.
   * @param {ConnId} conn @param {string} host
   */
  coveredSent(conn, host) {
    const until = grantUntil(conn);
    const had = coveredWrites.get(countKey(conn));
    if (!until && !had) return;
    // A write let go as its grant ended joins that grant's count.
    const c = had && (!until || had.until === until) ? had : { until, sites: new Map() };
    const site = siteOfHost(host);
    if (site) c.sites.set(site, (c.sites.get(site) ?? 0) + 1);
    coveredWrites.set(countKey(conn), c);
  },

  /**
   * Gives back the count of a covered write a pause stopped before it was sent (behaviour 50).
   * @param {ConnId} conn @param {string} key @param {number} gen  takeWrite's `gen`
   */
  returnWrite(conn, key, gen) {
    if (queue.returnWrite(conn, key, gen)) changed();
  },

  /**
   * Ends `conn`'s write allowance under `key`: a covered write failed (behaviour 41).
   * @param {ConnId} conn @param {string} key
   */
  endWrite(conn, key) {
    if (queue.endWrite(conn, key)) changed();
  },

  /**
   * Ends every connection's write allowances for the service `name`: its file changed or went,
   * or its token was entered again or forgotten (behaviour 41).
   * @param {string} name
   */
  endWriteAllowances(name) {
    if (queue.endWriteAllowances(name)) changed();
  },

  /**
   * The standing write allowances in force, for the status bar and `:mcp` (behaviour 42): frozen.
   * @returns {readonly { conn: ConnId, key: string, left: number, data: unknown }[]}
   */
  writeAllowances() {
    return Object.freeze(queue.writeAllowances(Date.now()).map((a) => Object.freeze(a)));
  },

  /**
   * A connection's new name (a conversation titled by its first message, Behaviour 19, 31).
   * @param {ConnId} conn @param {string} client
   */
  relabel(conn, client) {
    const label = labels.get(conn);
    if (!label) return;
    labels.set(conn, frozenCopy({ ...label, client }));
    changed();
  },

  /**
   * End every grant (`:mcp revoke`, decision 22).
   * @returns {number} how many ended
   */
  revoke() {
    coveredWrites.clear();
    const n = queue.revoke(Date.now());
    if (n) changed();
    return n;
  },

  /**
   * The waiting questions, those with a deadline first, each kind oldest first: the one to ask
   * now is the first (agent-chat-v2 V2).
   * @returns {readonly Readonly<Question>[]}
   */
  get waiting() {
    return Object.freeze(
      queue.waiting.flatMap((r) => {
        const q = questionOf(r.id);
        return q ? [q] : [];
      }),
    );
  },

  /**
   * A notice for a step of a call that runs under a grant (mcp-drive D14: a follow names the
   * host it loaded), shown like the call's own.
   * @param {ConnId} conn @param {string} tool @param {GateWhat} what @param {number} until
   */
  announce(conn, tool, what, until) {
    // Copied here: a value that cannot be copied throws to this caller, before anyone is told.
    const kept = frozenCopy(what);
    const label = labels.get(conn);
    // A grant revoked while the call ran shows no "(grant, …left)".
    const grant = queue.grants(Date.now()).find((g) => g.conn === conn);
    if (!label || !grant) return;
    changed({ kind: "ran", conn, tool, what: kept, label, until: Math.min(until, grant.until) });
  },

  /**
   * How an API write a built-in conversation allowed ended (agent-chat-v2 Behaviour 21, V13):
   * its method and address as asked, whether it reached the network and its reply's status,
   * which AgentChat turns into the record line of the task that asked it. It comes after the
   * call, since the question's answer does not say how the write went. Only a conversation
   * keeps a record, so no other connection's writes are told.
   * @param {ConnId} conn
   * @param {{ method: string, url: string, status: number | null, sent: boolean,
   *   under?: { key: string, path: string } }} write  `under`: the standing allowance that
   *   covered it, whose writes are one line of the record (agent-chat-v2 V32)
   */
  wrote(conn, { method, url, status, sent, under }) {
    if (!isBuiltinConn(conn)) return;
    const covered =
      under && typeof under.key === "string" && typeof under.path === "string"
        ? { under: { key: under.key, path: under.path } }
        : {};
    changed({ kind: "wrote", conn, method, url, status, sent, ...covered });
  },

  /** `:mcp log`'s rows, newest first (mcp-drive D14): frozen, the log's own (M62). */
  get log() {
    return Object.freeze(log.entries());
  },

  /**
   * A call's outcome decided outside the gate, for `:mcp log` (mcp-drive D14, M23): denied
   * before or after the question (`busy`, `in-use`, `changed`), or stopped while it ran.
   * @param {ConnId} conn @param {string} tool @param {GateWhat} what
   * @param {import("../core/agent.mjs").LogOutcome} outcome @param {string} [why]
   */
  note(conn, tool, what, outcome, why) {
    record(conn, tool, what, outcome, why);
  },

  /**
   * `:mcp off`: the log goes with the agents, and so does every grant, those waiting for a
   * reconnect included, before the server closes the connections (mcp-session-grants S5).
   */
  off() {
    log.clear();
    queue.forgetSessions();
    changed();
  },

  /** MCP is on: a reconnect of a session keeps its grant again (mcp-session-grants S3). */
  on() {
    queue.resumeSessions();
  },

  /** When an allowed request last ran, or null. */
  get ranAt() {
    return ranAt;
  },

  /** Grants in force, the one ending first first, with their connection's label: all frozen. */
  grants() {
    return Object.freeze(
      queue
        .grants(Date.now())
        .map((g) => Object.freeze({ ...g, label: labels.get(g.conn) ?? null })),
    );
  },

  /**
   * Agent connections' labels, frozen (`:mcp`, about:vimma); never a full-control question's.
   */
  get connections() {
    return Object.freeze(
      [...labels.entries()].filter(([conn]) => !NOT_AGENTS.has(conn)).map(([, l]) => l),
    );
  },

  /**
   * @param {(event?: GateEvent) => void} listener  told after any change: a question, an
   *   answer, a grant, a call under a grant
   */
  addListener(listener) {
    listeners.add(listener);
  },

  /** @param {(event?: GateEvent) => void} listener */
  removeListener(listener) {
    listeners.delete(listener);
  },
};
