/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The rates of the API tools, the back-off a service asks for, and the loop breaker
 * (docs/specs/agent-apis.md behaviours 47 to 49 and 66, decisions 39 to 41 and 57). Pure: the
 * caller passes the time, and ctl/agent-commands.mjs and services/ApiHost.sys.mjs hold the one
 * instance, since a service's counts and pause hold across connections.
 */

/** @import { ConnId } from "../agent/agent.mjs" */

/**
 * What a call is, for its rate (behaviour 47): a find, a read of a service the user looked at or
 * named, a read of one an agent proposed (tried, or kept and still `proposed`), or a write.
 * @typedef {"find" | "read" | "proposed-read" | "write"} ApiCallKind
 */

/**
 * A service as the rates key it: its name and its base's origin, so that a service of that name
 * at another origin is another service, as a cover is (behaviour 16).
 * @typedef {{ name: string, origin: string }} RatedService
 */

/**
 * One limit of a kind: at most `max` in any `ms`; `key` is the config key that sets it.
 * @typedef {{ max: number, ms: number, key?: string }} ApiLimit
 */

/**
 * Calls allowed, as `release` takes them back when the call turns out to be of another kind: `n`
 * calls at `at`, more than one for a batch's items (behaviour 38).
 * @typedef {{ kind: ApiCallKind, keys: string[], at: number, n: number }} ApiSlot
 */

/**
 * A busy refusal: what to tell the agent, and the milliseconds until a call may succeed; `loop`
 * marks the loop breaker's, which Vimma's own agent does not wait out and run again (decision 41:
 * the model is to get the text).
 * @typedef {{ message: string, retryAfter: number, loop?: true }} ApiRefusal
 */

/** A service's pause (behaviour 48): when it ends, and what the service sent. */
/** @typedef {{ until: number, cause: string }} ServicePause */

/** A connection's pause on one service (behaviour 49): when it ends, and the rule that made it. */
/** @typedef {{ until: number, rule: string }} LoopPause */

/**
 * A service's last call sent (behaviour 60): when, the agent's name as it said it, the method,
 * and the reply's status or why none came (`timeout`).
 * @typedef {{ at: number, agent: string, method: string, status: string }} LastCall
 */

const MINUTE = 60_000;
/** `vimma_api_find` calls a minute (behaviour 47). */
export const API_FIND_PER_MINUTE = 120;
/** A read of a service an agent proposed, at most a minute, or `api_per_minute` when lower. */
export const API_PROPOSED_READ_PER_MINUTE = 60;
/** Writes a minute: a single one, each item of a batch, each write an allowance covers. */
export const API_WRITE_PER_MINUTE = 30;
/** Reads of a service the user looked at or named, at most in any 10 seconds: no burst. */
export const API_READ_BURST = Object.freeze({ max: 30, ms: 10_000 });
/** The longest pause a service's reply makes (decision 40). */
export const API_PAUSE_MAX_MS = 5 * MINUTE;
/** A 429's pause when it names no wait. */
const PAUSE_DEFAULT_MS = MINUTE;
/** The loop breaker's pause of one connection's calls to one service (decision 41). */
export const LOOP_PAUSE_MS = MINUTE;
/** Identical reads a connection may send to a service in a minute. */
const SAME_READS = 3;
/** Replies of 400 or above in a row after which a connection's next call is refused. */
const FAILURES = 5;
/** A reset at or above this is a time in seconds since 1970 (GitHub's), below it a count. */
const EPOCH_SECONDS = 1e9;

const WORDS = /** @type {const} */ ({
  find: "vimma_api_find calls",
  read: "vimma_api_call reads",
  "proposed-read": "vimma_api_call reads of a service an agent proposed",
  write: "vimma_api_call writes",
});

/**
 * The limits of a kind (behaviour 47, decision 39), with `[mcp] api_per_minute` in force.
 * @param {ApiCallKind} kind @param {number} perMinute
 * @returns {ApiLimit[]}
 */
function limitsOf(kind, perMinute) {
  if (kind === "find") return [{ max: API_FIND_PER_MINUTE, ms: MINUTE }];
  if (kind === "write") return [{ max: API_WRITE_PER_MINUTE, ms: MINUTE }];
  if (kind === "proposed-read") {
    return perMinute < API_PROPOSED_READ_PER_MINUTE
      ? [{ max: perMinute, ms: MINUTE, key: "api_per_minute" }]
      : [{ max: API_PROPOSED_READ_PER_MINUTE, ms: MINUTE }];
  }
  return [{ max: perMinute, ms: MINUTE, key: "api_per_minute" }, API_READ_BURST];
}

/** @param {RatedService} s */
const serviceKey = (s) => `${s.name} ${s.origin}`;
/** @param {ConnId} conn @param {RatedService} s */
const pairKey = (conn, s) => `${conn}\n${serviceKey(s)}`;
/** @param {number} ms */
const secs = (ms) => `${Math.max(1, Math.ceil(ms / 1000))} s`;
/** @param {number} ms */
const window = (ms) => (ms === MINUTE ? "minute" : `${ms / 1000} seconds`);
const AFTER_LOOP = "Change the request, wait, or use the service's pages";

/**
 * A record of a read: its length and two 32-bit FNV-1a hashes of its UTF-16 code units, so that
 * the loop breaker keeps 30 characters a read whatever its body; two reads that differ anywhere
 * differ here but for a collision, which could only refuse a read early.
 * @param {string} text
 */
function digest(text) {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x811c9dc5) >>> 0;
  }
  return `${text.length}:${a.toString(36)}:${b.toString(36)}`;
}

/**
 * `HH:MM` of the local clock, as the notice, the list and the service's view say when a pause
 * ends (behaviours 60 and 66).
 * @param {number} ms
 */
export function clockTime(ms) {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The notice when a service is paused (behaviour 66): no token, no address, only the name the
 * user gave it, the time it resumes and what the service sent.
 * @param {string} name @param {ServicePause} pause
 */
export const pauseNotice = (name, pause) =>
  `${name} paused until ${clockTime(pause.until)} (${pause.cause})`;

/**
 * A paused service's words on its row of `:api` (behaviours 48 and 66).
 * @param {ServicePause} pause
 */
export const pausedText = (pause) => `paused until ${clockTime(pause.until)} (${pause.cause})`;

/**
 * Seconds from a count of seconds or an IMF-fixdate (RFC 9110 5.6.7), as Retry-After gives them;
 * null for anything else (behaviour 48: a malformed wait is read as absent).
 * @param {string | undefined} value @param {number} now
 */
export function retryAfterMs(value, now) {
  if (value === undefined) return null;
  if (/^\d{1,10}$/.test(value)) return Number(value) * 1000;
  if (
    !/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(
      value,
    )
  ) {
    return null;
  }
  const at = Date.parse(value);
  return Number.isNaN(at) ? null : at - now;
}

/** @param {string | undefined} value */
const count = (value) =>
  value !== undefined && /^\d{1,10}$/.test(value.trim()) ? Number(value) : null;

/**
 * Seconds from a count with up to nine decimals, rounded up to the second (Discord's reset is a
 * time with decimals), or null.
 * @param {string | undefined} value
 */
function seconds(value) {
  const v = value?.trim();
  return v !== undefined && /^\d{1,10}(?:\.\d{1,9})?$/.test(v) ? Math.ceil(Number(v)) : null;
}

/**
 * The time an ISO 8601 date and time with a zone names, rounded up to the second (Jira Cloud's
 * `X-RateLimit-Reset`), or null: a time without a zone is the reader's local time, which Vimma
 * cannot know, and a date that does not exist is read as absent rather than rolled over.
 * @param {string} value
 */
function isoTime(value) {
  const m =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(
      value.trim(),
    );
  if (!m) return null;
  const [, y, mo, d, h, mi, s, fraction = "", , sign, oh = "0", om = "0"] = m;
  const parts = [y, mo, d, h, mi, s].map(Number);
  const utc = Date.UTC(parts[0] ?? NaN, (parts[1] ?? NaN) - 1, ...parts.slice(2));
  const back = new Date(utc);
  const again = [
    back.getUTCFullYear(),
    back.getUTCMonth() + 1,
    back.getUTCDate(),
    back.getUTCHours(),
    back.getUTCMinutes(),
    back.getUTCSeconds(),
  ];
  if (again.some((n, i) => n !== parts[i]) || Number(oh) > 23 || Number(om) > 59) return null;
  const offset = (sign === "-" ? -1 : 1) * (Number(oh) * 60 + Number(om));
  const up = /[1-9]/.test(fraction) ? 1000 : 0;
  return utc - offset * 60_000 + up;
}

/**
 * Milliseconds until a reset: a count of seconds, a time in seconds since 1970 (at or above
 * 10^9: GitHub's, Discord's with decimals), either rounded up to the second, or an ISO 8601 time
 * with a zone; null for anything else.
 * @param {string | undefined} value @param {number} now
 */
function resetMs(value, now) {
  const s = seconds(value);
  if (s !== null) return s >= EPOCH_SECONDS ? s * 1000 - now : s * 1000;
  const at = value === undefined ? null : isoTime(value);
  return at === null ? null : at - now;
}

/**
 * Milliseconds in a duration as OpenAI's `x-ratelimit-reset-*` give it (`1s`, `6m0s`, `17ms`,
 * `2m59.56s`), rounded up to the second, or null.
 * @param {string | undefined} value
 */
function durationMs(value) {
  const v = value?.trim() ?? "";
  const ms = /^(\d{1,9}(?:\.\d{1,9})?)ms$/.exec(v);
  if (ms) return Math.ceil(Number(ms[1]) / 1000) * 1000;
  const m = /^(?:(\d{1,5})h)?(?:(\d{1,5})m)?(?:(\d{1,5}(?:\.\d{1,9})?)s)?$/.exec(v);
  if (!m || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return null;
  const total = Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
  return Math.ceil(total) * 1000;
}

/** The counts OpenAI names in `x-ratelimit-remaining-<count>` and `x-ratelimit-reset-<count>`. */
const OPENAI_COUNTS = Object.freeze(["requests", "tokens", "project-tokens"]);

/**
 * What a reply's rate headers say (behaviour 48): each count a service names, with the requests
 * it has left and the milliseconds until it resets, each null when absent or malformed. Read:
 * `RateLimit` in both of the IETF draft's forms (`remaining=0, reset=25`; `"default";r=0;t=25`),
 * `RateLimit-Remaining` and `RateLimit-Reset`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`,
 * Sentry's `X-Sentry-Rate-Limit-Remaining` and `-Reset`, and OpenAI's
 * `x-ratelimit-remaining-<count>` and `x-ratelimit-reset-<count>` for requests, tokens and the
 * project's tokens, whose reset is a duration. Which of them services send is Delivery 14's
 * measurement.
 * @param {Record<string, string>} headers  lower-case names
 * @param {number} now
 * @returns {{ remaining: number | null, resetMs: number | null }[]}
 */
function rateHeaders(headers, now) {
  const field = headers.ratelimit ?? "";
  const part = (/** @type {RegExp} */ re) => re.exec(field)?.[1];
  const structuredReset = count(part(/(?:^|[\s,;])(?:reset|t)=(\d+)(?=$|[\s,;])/));
  return [
    ...["ratelimit", "x-ratelimit", "x-sentry-rate-limit"].map((prefix) => ({
      remaining: count(headers[`${prefix}-remaining`]),
      resetMs: resetMs(headers[`${prefix}-reset`], now),
    })),
    {
      remaining: count(part(/(?:^|[\s,;])(?:remaining|r)=(\d+)(?=$|[\s,;])/)),
      resetMs: structuredReset === null ? null : resetMs(String(structuredReset), now),
    },
    ...OPENAI_COUNTS.map((name) => ({
      remaining: count(headers[`x-ratelimit-remaining-${name}`]),
      resetMs: durationMs(headers[`x-ratelimit-reset-${name}`]),
    })),
  ];
}

/**
 * The longest of the waits still to come, or null for none: a reply that names several counts is
 * refused by whichever is spent, which Vimma cannot tell, and the longest is the one that cannot
 * be short. A wait of 0 or a time already past is read as absent here, so that a 429 whose
 * reset has passed, a clock behind, still pauses for the minute.
 * @param {(number | null)[]} waits
 */
function longest(waits) {
  const named = /** @type {number[]} */ (waits.filter((w) => w !== null && w > 0));
  return named.length ? Math.max(...named) : null;
}

/**
 * What a reply's rate headers name: the longest reset of any count, the longest of a spent
 * count, and whether a spent count names no reset of its own, so that another count's shorter
 * reset does not stand in for it.
 * @param {Record<string, string>} headers @param {number} now
 */
function resets(headers, now) {
  const counts = rateHeaders(headers, now);
  const spent = counts.filter((c) => c.remaining === 0);
  return {
    any: longest(counts.map((c) => c.resetMs)),
    spent: longest(spent.map((c) => c.resetMs)),
    unnamed: spent.some((c) => c.resetMs === null || c.resetMs <= 0),
  };
}

/**
 * The wait a 429 or 529 names without Retry-After: the longest reset its rate headers name, but
 * not less than the minute when a spent count names none of its own; null when nothing is named.
 * @param {Record<string, string>} headers @param {number} now
 */
function refusedWait(headers, now) {
  const rate = resets(headers, now);
  if (!rate.unnamed) return rate.any;
  return rate.any === null ? null : Math.max(rate.any, PAUSE_DEFAULT_MS);
}

/** The longest wait a batch waits out before it sends a refused request once more (decision 44). */
export const BATCH_WAIT_MAX_MS = 60_000;

/**
 * How long a batch waits before it sends a refused request once more (behaviour 51, decision 44),
 * or null when the batch stops: a 429 for its Retry-After or the longest reset its rate headers
 * name, a 403 for its Retry-After, when that wait is at most a minute. A wait the reply does not
 * name stops the batch, since the service did not say when it would take the request; so does a
 * 529, which behaviour 48 reads as a 429 for the pause, since whether a write answered with 500
 * or above was done is behaviour 51's question.
 * @param {{ status: number, headers: Record<string, string> }} reply  lower-case header names
 * @param {number} now
 * @returns {number | null}
 */
export function batchWaitOf({ status, headers }, now) {
  if (status !== 429 && status !== 403) return null;
  const retry = retryAfterMs(headers["retry-after"], now);
  const named = status === 429 ? (retry ?? refusedWait(headers, now)) : retry;
  // A spent count that names no reset of its own: the service did not say when it takes the
  // request, so the batch stops rather than wait out another count's reset.
  if (named === null || named > BATCH_WAIT_MAX_MS) return null;
  if (status === 429 && retry === null && resets(headers, now).unnamed) return null;
  return Math.max(0, named);
}

/**
 * The pause a reply asks for (behaviour 48, decision 40), or null: a 429, or a 529 (Notion's
 * overload, which it asks to be retried as a 429), for its Retry-After, the longest reset its
 * rate headers name, or a minute; a 403 or 503 for its Retry-After; any reply whose rate headers
 * say a count has no request left, for the longest reset of a spent count. Retry-After comes
 * first, since it is the wait for this reply. Never longer than 5 minutes; a wait that has passed
 * pauses nothing. A 403 without either stays a failure: most are permissions, which a pause would
 * hide.
 * @param {{ status: number, headers: Record<string, string> }} reply  lower-case header names
 * @param {number} now
 * @returns {{ ms: number, cause: string } | null}
 */
export function backOffOf({ status, headers }, now) {
  const retry = retryAfterMs(headers["retry-after"], now);
  const rate = resets(headers, now);
  /** @type {{ ms: number | null, cause: string }} */
  let pause = { ms: null, cause: "" };
  if (status === 429 || status === 529) {
    pause = { ms: retry ?? refusedWait(headers, now) ?? PAUSE_DEFAULT_MS, cause: String(status) };
  } else if ((status === 403 || status === 503) && retry !== null) {
    pause = { ms: retry, cause: String(status) };
  } else if (rate.spent !== null) {
    pause = { ms: rate.spent, cause: "rate headers" };
  }
  if (pause.ms === null || pause.ms <= 0) return null;
  return { ms: Math.min(pause.ms, API_PAUSE_MAX_MS), cause: pause.cause };
}

/**
 * The counts, pauses and loop records of every agent connection's API calls. A refusal counts
 * nothing; an allowed call is counted for its connection and, when it names one, its service.
 */
export class ApiRates {
  constructor() {
    /** @type {Map<string, number[]>} the times of the calls of a kind, by `kind\nwho` */
    this.times = new Map();
    /** @type {Map<string, ServicePause>} by service */
    this.pauses = new Map();
    /** @type {Map<string, LoopPause>} by connection and service */
    this.loops = new Map();
    /** @type {Map<string, { read: string, at: number }[]>} reads, by connection and service */
    this.reads = new Map();
    /** @type {Map<string, number>} replies of 400 or above in a row, by connection and service */
    this.failures = new Map();
    /** @type {Map<ConnId, string>} each connection's agent, as it named itself, for the view */
    this.names = new Map();
    /** @type {Map<string, LastCall>} by service */
    this.last = new Map();
  }

  /**
   * The agent's name on connection `conn`, as its hello said it: what the service's view shows
   * beside a loop pause and a last call (behaviour 60). Goes with the connection.
   * @param {ConnId} conn @param {string} agent
   */
  name(conn, agent) {
    this.names.set(conn, agent);
  }

  /**
   * Records a call that was sent to the service, the latest of any connection (behaviour 60).
   * @param {ConnId} conn @param {RatedService} service
   * @param {Omit<LastCall, "agent">} call
   */
  called(conn, service, call) {
    this.last.set(serviceKey(service), { ...call, agent: this.names.get(conn) ?? "" });
  }

  /**
   * The service's last call sent since Vimma started, or null.
   * @param {RatedService} service
   * @returns {LastCall | null}
   */
  lastCall(service) {
    return this.last.get(serviceKey(service)) ?? null;
  }

  /**
   * Every connection the loop breaker holds off the service now (behaviours 49 and 66), with its
   * agent's name ("" for one that gave none), in the order the pauses began.
   * @param {RatedService} service @param {number} now
   * @returns {{ agent: string, until: number, rule: string }[]}
   */
  connectionPauses(service, now) {
    const suffix = `\n${serviceKey(service)}`;
    return [...this.loops].flatMap(([key, p]) => {
      if (!key.endsWith(suffix) || p.until <= now) return [];
      // The key holds the connection as text; a ConnId is a number or a string.
      const conn = key.slice(0, -suffix.length);
      const agent = [...this.names].find(([c]) => String(c) === conn)?.[1] ?? "";
      return [{ agent, until: p.until, rule: p.rule }];
    });
  }

  /**
   * Counts `n` calls of `kind` when every limit of it has room for all of them, for the
   * connection and for the service (behaviour 47), or says which limit is spent and when the
   * calls may succeed; a batch's items are counted together, so that a batch that would pass a
   * limit is refused whole, before its question (behaviour 38).
   * @param {ApiCallKind} kind @param {ConnId} conn
   * @param {RatedService | null} service  null for a find that names none
   * @param {number} now @param {number} perMinute  `[mcp] api_per_minute` in force
   * @param {number} [n]  the calls: a batch's items, or one
   * @returns {{ slot: ApiSlot } | ApiRefusal}
   */
  take(kind, conn, service, now, perMinute, n = 1) {
    const whos = [
      { key: `${kind}\nconn ${conn}`, scope: "from this agent" },
      ...(service
        ? [
            {
              key: `${kind}\nservice ${serviceKey(service)}`,
              scope: `of ${service.name} from every agent`,
            },
          ]
        : []),
    ];
    for (const { key, scope } of whos) {
      for (const limit of limitsOf(kind, perMinute)) {
        const recent = this.#recent(key, now, limit.ms);
        if (recent.length + n <= limit.max) continue;
        // The call whose leaving leaves room for the `n`; at most the window, since a clock set
        // back leaves calls stamped in the future. More than `max` never fit: a whole window.
        const leaving =
          n > limit.max
            ? now
            : ([...recent].sort((a, b) => a - b)[recent.length - limit.max + n - 1] ?? now);
        return {
          message:
            `too many ${WORDS[kind]} ${scope} in the last ${window(limit.ms)} (at most ` +
            `${limit.max}${limit.key ? `, [mcp] ${limit.key}` : ""})`,
          retryAfter: Math.max(1, Math.min(limit.ms, leaving + limit.ms - now)),
        };
      }
    }
    for (const { key } of whos) {
      this.times.set(key, [...this.#recent(key, now, MINUTE), ...Array(n).fill(now)]);
    }
    return { slot: { kind, keys: whos.map((w) => w.key), at: now, n } };
  }

  /**
   * Takes back a call counted by `take`, when it turns out to be of another kind.
   * @param {ApiSlot} slot
   */
  release(slot) {
    for (const key of slot.keys) {
      const times = this.times.get(key);
      for (let left = slot.n; times && left > 0; left--) {
        const i = times.indexOf(slot.at);
        if (i < 0) break;
        times.splice(i, 1);
      }
    }
  }

  /**
   * Pauses the service for every connection (behaviour 48). A pause in force is only lengthened.
   * @param {RatedService} service @param {{ ms: number, cause: string }} backOff
   * @param {number} now
   * @returns {boolean} whether this starts a pause, which is said (behaviour 66)
   */
  pause(service, { ms, cause }, now) {
    const before = this.servicePause(service, now);
    const until = now + Math.min(ms, API_PAUSE_MAX_MS);
    if (!before || until > before.until) this.pauses.set(serviceKey(service), { until, cause });
    return !before;
  }

  /**
   * The service's pause in force, or null.
   * @param {RatedService} service @param {number} now
   * @returns {ServicePause | null}
   */
  servicePause(service, now) {
    const p = this.pauses.get(serviceKey(service));
    if (p && p.until > now) return p;
    this.pauses.delete(serviceKey(service));
    return null;
  }

  /**
   * The connection's pause on the service (behaviour 49), or null.
   * @param {ConnId} conn @param {RatedService} service @param {number} now
   * @returns {LoopPause | null}
   */
  connectionPause(conn, service, now) {
    const p = this.loops.get(pairKey(conn, service));
    if (p && p.until > now) return p;
    this.loops.delete(pairKey(conn, service));
    return null;
  }

  /**
   * Why a call of `conn` to `service` is refused now, before anything is asked or sent: the
   * service's pause, the connection's, or a run of five failures, which starts the connection's.
   * @param {ConnId} conn @param {RatedService} service @param {number} now
   * @returns {ApiRefusal | null}
   */
  paused(conn, service, now) {
    const p = this.servicePause(service, now);
    if (p) {
      return {
        message:
          `${service.name} asked Vimma to wait (${p.cause}): calls to it are refused for ` +
          `${secs(p.until - now)} more. Do other work meanwhile, or use the service's pages`,
        retryAfter: p.until - now,
      };
    }
    const loop = this.connectionPause(conn, service, now);
    if (loop) {
      return {
        message:
          `this agent's calls to ${service.name} are refused for ${secs(loop.until - now)} more ` +
          `(${loop.rule}). ${AFTER_LOOP}`,
        retryAfter: loop.until - now,
        loop: true,
      };
    }
    const key = pairKey(conn, service);
    if ((this.failures.get(key) ?? 0) < FAILURES) return null;
    this.failures.delete(key);
    this.loops.set(key, { until: now + LOOP_PAUSE_MS, rule: "five failures in a row" });
    return {
      message:
        `the last five calls of this agent to ${service.name} failed (400 or above): its calls ` +
        `to ${service.name} are refused for ${secs(LOOP_PAUSE_MS)}. ${AFTER_LOOP}`,
      retryAfter: LOOP_PAUSE_MS,
      loop: true,
    };
  }

  /**
   * Records a read about to be sent (behaviour 49), or refuses it as the fourth of the same bytes
   * in a minute and pauses the connection's calls to the service. `release` takes it back when
   * nothing was sent after all.
   * @param {ConnId} conn @param {RatedService} service
   * @param {string} text  the request as sent: method, address and body
   * @param {number} now
   * @returns {{ release: () => void } | ApiRefusal}
   */
  sameRead(conn, service, text, now) {
    const key = pairKey(conn, service);
    // Every record that left the minute goes on any call, so that a connection that moved on to
    // other services holds none of the old ones; a record is a digest, never a body of a MiB.
    for (const [k, list] of this.reads) {
      const kept = list.filter((r) => r.at > now - MINUTE);
      if (kept.length) this.reads.set(k, kept);
      else this.reads.delete(k);
    }
    const read = digest(text);
    const recent = this.reads.get(key) ?? [];
    if (recent.filter((r) => r.read === read).length >= SAME_READS) {
      this.reads.set(key, recent);
      this.loops.set(key, { until: now + LOOP_PAUSE_MS, rule: "the same read four times" });
      return {
        message:
          `the same read of ${service.name} was sent three times in the last minute: this ` +
          `agent's calls to ${service.name} are refused for ${secs(LOOP_PAUSE_MS)}. ${AFTER_LOOP}`,
        retryAfter: LOOP_PAUSE_MS,
        loop: true,
      };
    }
    const entry = { read, at: now };
    recent.push(entry);
    this.reads.set(key, recent);
    return {
      release: () => {
        const list = this.reads.get(key);
        const i = list?.indexOf(entry) ?? -1;
        if (list && i >= 0) list.splice(i, 1);
      },
    };
  }

  /**
   * Counts a reply's status towards the connection's run of failures on the service: 400 or
   * above lengthens it, anything below ends it (behaviour 49).
   * @param {ConnId} conn @param {RatedService} service @param {number} status
   */
  replied(conn, service, status) {
    const key = pairKey(conn, service);
    if (status >= 400) this.failures.set(key, (this.failures.get(key) ?? 0) + 1);
    else this.failures.delete(key);
  }

  /**
   * A closed connection's counts and records; the services' counts and pauses stay.
   * @param {ConnId} conn
   */
  forget(conn) {
    const mine = `conn ${conn}`;
    for (const key of [...this.times.keys()]) {
      if (key.slice(key.indexOf("\n") + 1) === mine) this.times.delete(key);
    }
    for (const map of [this.loops, this.reads, this.failures]) {
      for (const key of [...map.keys()]) if (key.startsWith(`${conn}\n`)) map.delete(key);
    }
    this.names.delete(conn);
  }

  /** Every count, pause and record, as at a start (tests). */
  clear() {
    for (const map of [this.times, this.pauses, this.loops, this.reads, this.failures, this.last]) {
      map.clear();
    }
    this.names.clear();
  }

  /**
   * The calls of `key` in the window that ends at `now`.
   * @param {string} key @param {number} now @param {number} ms
   */
  #recent(key, now, ms) {
    return this.times.get(key)?.filter((t) => t > now - ms) ?? [];
  }
}
