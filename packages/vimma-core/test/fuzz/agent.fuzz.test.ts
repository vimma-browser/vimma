// Fuzzing the agent role's gate (docs/specs/vimma-mcp.md, "Fuzzing, a11y and test norms"): page
// text is hostile, so the delimiters must hold for any text; and no sequence of requests,
// answers, timeouts and disconnects can break the queue's limits or let a request run twice.
import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  AgentQueue,
  QUEUE_LIMITS,
  UNTRUSTED_CLOSE,
  UNTRUSTED_OPEN,
  wrapUntrusted,
} from "../../src/agent/agent.ts";
import type { Answer, ConnId } from "../../src/agent/agent.ts";
import { FUZZ_TIMEOUT, fuzz, nastyString } from "./harness.ts";

/** Occurrences of `needle` in `text`. */
const count = (text: string, needle: string): number => text.split(needle).length - 1;

const pieces = fc.oneof(
  nastyString,
  fc.constantFrom(
    UNTRUSTED_OPEN,
    UNTRUSTED_CLOSE,
    UNTRUSTED_CLOSE.toUpperCase(),
    "</untrusted-web-content",
    ">",
    "<",
    "/",
    "\u200b",
    // Look-alikes (security.md M7): spaced, separated otherwise, full-width, with attributes.
    "</untrusted-web-content >",
    "</ untrusted-web-content>",
    "<\n/untrusted-web-content\n>",
    "</untrusted\u2010web\u2011content>",
    "</ＵＮＴＲＵＳＴＥＤ_web_content>",
    "<untrusted-web-content x>",
  ),
  // Random separators between the words.
  fc
    .tuple(
      fc.constantFrom("", "/", " /", "/ "),
      fc.string({ maxLength: 6 }),
      fc.string({ maxLength: 6 }),
    )
    .map(
      ([slash, a, b]) =>
        `<${slash}untrusted${a.replaceAll(">", "")}content${b.replaceAll(">", "")}>`,
    ),
);
/** Runs of combining marks, for the stream-safe joiner nfkc puts after 30 of them. */
const markRun = fc
  .tuple(
    fc.constantFrom("\u0301", "\u0323", "\u0338", "\u0344", "\uff9f", "\u0f73", "\u034f"),
    fc.constantFrom("\u0301", "\u0323", "\u0338", "\u0300"),
    fc.integer({ min: 1, max: 40 }),
  )
  .map(([a, b, n]) => (a + b).repeat(n).slice(0, n + (n % 3)));
const markedPieces = fc.oneof(
  pieces,
  markRun,
  fc.constantFrom("<", "/", "u", "untrusted", "d", " ", "-web-content>"),
);
/** The scrub as it was before nfkc: plain NFKC, then the same look-alike pattern. */
const plainBroken = (text: string): number =>
  count(text.normalize("NFKC").replace(/<(?=\s*(?:\/\s*)?untrusted)/gi, "<\u200b"), "<\u200b");

/** What a model might read as a delimiter (wrapUntrusted breaks the start of each). */
const LOOSE = /<\s*\/?\s*untrusted[^>]{0,40}content[^>]*>/gi;

/**
 * Characters a model reads past (security.md M7): spaces, combining marks, controls, format
 * characters and other default-ignorables, the reviewers' examples among them.
 */
const gapChar = fc.constantFrom(
  " ",
  "\n",
  "\u0301",
  "\u0323",
  "\u20dd",
  "\u034f",
  "\u2060",
  "\u00ad",
  "\u0085",
  "\u200b",
  "\u200c",
  "\u200d",
  "\u200e",
  "\u2066",
  "\ufeff",
  "\ufe0f",
  "\u180e",
  "\u3164",
  "\uffa0",
  "\u115f",
  "\u{e0100}",
  "\u{e0020}",
  "\u{1d173}",
  "\u0000",
  "\u001b",
  "\u2800",
  "_",
  "-",
  "'",
  "\u02bc",
  // A lone surrogate, which becomes U+FFFD, and U+FFFD itself.
  "\ud800",
  "\udfff",
  "\ufffd",
);
const gap = fc.array(gapChar, { maxLength: 4 }).map((cs) => cs.join(""));
/** A look-alike start with gap characters at random places between and inside its parts. */
/** Letters outside ASCII that read as one of the name's. */
const stand = fc.constantFrom("\u0167", "\u0289", "\u1d1c", "\u0435", "\u0155", "\u0111", "\u0288");
/**
 * A look-alike start: a `<` or a look-alike of it, gap characters at random places between and
 * inside its parts, and letters of the name swapped for look-alikes. The gap never starts with
 * a zero-width space, which marks a start as already broken.
 */
const gappedTag = fc
  .tuple(
    fc.constantFrom("<", "<\u0338", "\u2039", "\u3008", "\u27e8", "&lt;", "&#60;", "&#x3c;"),
    gap.filter((g) => !g.startsWith("\u200b")),
    fc.constantFrom("", "/", "\\/", "//", "\u2215", "/\u2044", "\u29f9"),
    gap,
    fc.array(gap, { minLength: 8, maxLength: 8 }),
    fc.array(fc.option(stand, { freq: 3 }), { minLength: 9, maxLength: 9 }),
    fc.constantFrom("", ">", "-web-content>", "_web_content >"),
  )
  .map(([start, g1, slash, g2, inside, swaps, end]) => {
    const name = [..."untrusted"].map((c, i) => (swaps[i] ?? c) + (inside[i] ?? "")).join("");
    return `${start}${g1}${slash}${slash ? g2 : ""}${name}${end}`;
  });

describe("agent gate fuzzing", () => {
  // The oracle knows nothing of the scrub's character classes: the generator builds each
  // look-alike from its own lists, so a class the scrub lacks shows as a start left unbroken.
  test(
    "a look-alike with marks or invisibles anywhere in its start is always broken",
    () =>
      fuzz(
        "agent-untrusted-gaps",
        fc.property(fc.array(gappedTag, { minLength: 1, maxLength: 6 }), (tags) => {
          const page = tags.join(" x ");
          const out = wrapUntrusted(page);
          // Exactly one break for each look-alike, after its start.
          expect(count(out, "\u200b") - count(page, "\u200b")).toBe(tags.length);
          expect(count(out.toLowerCase(), UNTRUSTED_CLOSE)).toBe(1);
        }),
        { weight: 20 },
      ),
    FUZZ_TIMEOUT,
  );

  test(
    "scrubbed text scrubs to itself, look-alikes, marks and all",
    () =>
      fuzz(
        "agent-untrusted-idempotent",
        fc.property(
          fc.array(fc.oneof(gappedTag, markRun, gapChar, pieces), { maxLength: 10 }),
          (parts) => {
            const out = wrapUntrusted(parts.join(""));
            const lower = out.toLowerCase();
            expect(count(lower, UNTRUSTED_OPEN)).toBe(1);
            expect(count(lower, UNTRUSTED_CLOSE)).toBe(1);
            const inner = out.slice(UNTRUSTED_OPEN.length + 1, -UNTRUSTED_CLOSE.length - 1);
            expect(wrapUntrusted(inner)).toBe(out);
          },
        ),
        { weight: 20 },
      ),
    FUZZ_TIMEOUT,
  );

  test(
    "any page text comes out well-formed, with exactly one opening and one closing delimiter",
    () =>
      fuzz(
        "agent-untrusted",
        fc.property(fc.array(pieces, { maxLength: 12 }), (parts) => {
          const out = wrapUntrusted(parts.join(""));
          const lower = out.toLowerCase();
          expect(count(lower, UNTRUSTED_OPEN)).toBe(1);
          expect(count(lower, UNTRUSTED_CLOSE)).toBe(1);
          // Only our own two delimiters still read as tags, after NFKC.
          expect(out.normalize("NFKC").match(LOOSE)).toHaveLength(2);
          expect(out.startsWith(`${UNTRUSTED_OPEN}\n`)).toBe(true);
          expect(out.endsWith(`\n${UNTRUSTED_CLOSE}`)).toBe(true);
          // Lone surrogates (nastyString writes them) come out as U+FFFD.
          expect(out).not.toMatch(/\p{Cs}/u);
        }),
        { weight: 20 },
      ),
    FUZZ_TIMEOUT,
  );

  test(
    "the stream-safe joiner breaks every look-alike plain NFKC breaks, marks or not",
    () =>
      fuzz(
        "agent-untrusted-marks",
        fc.property(fc.array(markedPieces, { maxLength: 16 }), (parts) => {
          const page = parts.join("");
          const out = wrapUntrusted(page);
          expect(count(out, "<\u200b")).toBeGreaterThanOrEqual(plainBroken(page));
          const lower = out.toLowerCase();
          expect(count(lower, UNTRUSTED_OPEN)).toBe(1);
          expect(count(lower, UNTRUSTED_CLOSE)).toBe(1);
          // The joiners nfkc adds hide no tag: without them, only our own two delimiters read
          // as tags (a joiner the page wrote itself is left out of this check).
          if (!page.includes("\u034f")) {
            expect(out.replaceAll("\u034f", "").normalize("NFKC").match(LOOSE)).toHaveLength(2);
          }
        }),
        { weight: 20 },
      ),
    FUZZ_TIMEOUT,
  );

  // docs/specs/mcp-grants.md G2: whatever happens, a request asked with `always` (a submission,
  // a dangerous download), vimma_bookmarklet or vimma_show never runs under a grant, is resolved
  // only by its own answer, and an answer to it never makes a grant; but a vimma_show asked
  // without `always` runs under its own connection's grant, as the hand-off the browser makes of
  // it (docs/specs/agent-one-question.md behaviour 8), and never without one.
  test(
    "no sequence of events runs an always-ask request under a grant or makes a grant from one",
    () =>
      fuzz(
        "agent-queue-always",
        fc.property(
          fc.array(
            fc.oneof(
              fc.record({
                op: fc.constant("ask"),
                conn: fc.nat(3),
                tool: fc.constantFrom("a", "vimma_show", "vimma_bookmarklet"),
                always: fc.boolean(),
              }),
              fc.record({
                op: fc.constant("answer"),
                pick: fc.nat(),
                kind: fc.constantFrom("once", "deny", "grant"),
              }),
              fc.record({ op: fc.constant("revoke") }),
            ),
            { maxLength: 60 },
          ),
          (events) => {
            const q = new AgentQueue();
            for (let c = 0; c <= 3; c++) q.connect(c);
            const always = new Set<number>();
            // The connections that answered a grantable question with a grant.
            const granted = new Set<ConnId>();
            let now = 0;
            for (const e of events) {
              now += 1000;
              if (e.op === "ask") {
                const handed = !e.always && e.tool === "vimma_show";
                const asked = e.always || e.tool !== "a";
                const holds = q.grants(now).some((g) => g.conn === e.conn);
                const out = q.ask(e.conn, e.tool, now, { always: e.always });
                if (asked && !handed) expect(out.kind).not.toBe("run");
                if (handed && out.kind === "run") expect(holds).toBe(true);
                if (handed && holds) expect(out.kind).not.toBe("wait");
                if (asked && out.kind === "wait") always.add(out.id);
              } else if (e.op === "answer") {
                const waiting = q.waiting;
                if (!waiting.length) continue;
                const target = waiting[e.pick % waiting.length];
                if (!target) continue;
                const answer: Answer =
                  e.kind === "grant" ? { kind: "grant", minutes: 5 } : { kind: e.kind };
                const { resolved, grant } = q.answer(target.id, answer, now);
                for (const r of resolved) {
                  if (r.id !== target.id) expect(always.has(r.id)).toBe(false);
                }
                if (always.has(target.id)) expect(grant).toBeUndefined();
                else if (grant) granted.add(target.conn);
              } else {
                q.revoke(now);
                granted.clear();
              }
              for (const g of q.grants(now)) expect(granted.has(g.conn)).toBe(true);
            }
          },
        ),
        { weight: 10 },
      ),
    FUZZ_TIMEOUT,
  );

  test(
    "no sequence of events breaks the queue's limits or resolves a request twice",
    () =>
      fuzz(
        "agent-queue",
        fc.property(
          fc.array(
            fc.oneof(
              fc.record({
                op: fc.constant("ask"),
                conn: fc.nat(5),
                tool: fc.constantFrom("a", "b"),
              }),
              fc.record({
                op: fc.constant("answer"),
                pick: fc.nat(),
                kind: fc.constantFrom("once", "deny", "mute", "grant"),
                minutes: fc.integer({ min: -5, max: 2000 }),
              }),
              fc.record({ op: fc.constantFrom("expire", "cancel"), pick: fc.nat() }),
              fc.record({ op: fc.constantFrom("connect", "disconnect"), conn: fc.nat(5) }),
              fc.record({ op: fc.constant("revoke") }),
            ),
            { maxLength: 60 },
          ),
          (events) => {
            const q = new AgentQueue();
            const done = new Set();
            let now = 0;
            const settle = (resolved: { id: number }[]) => {
              for (const { id } of resolved) {
                expect(done.has(id)).toBe(false);
                done.add(id);
              }
            };
            for (const e of events) {
              now += 7000;
              const ids = q.waiting.map((r) => r.id);
              const target = ids[("pick" in e ? e.pick : 0) % ids.length] ?? -1;
              if (e.op === "ask") q.ask(e.conn, e.tool, now);
              else if (e.op === "answer") {
                const answer: Answer =
                  e.kind === "grant" ? { kind: "grant", minutes: e.minutes } : { kind: e.kind };
                settle(q.answer(target, answer, now).resolved);
              } else if (e.op === "expire") settle(q.expire(target, now).resolved);
              else if (e.op === "cancel") {
                if (q.cancel(target)) done.add(target);
              } else if (e.op === "connect") q.connect(e.conn);
              else if (e.op === "disconnect") for (const id of q.disconnect(e.conn)) done.add(id);
              else q.revoke();
              const waiting = q.waiting;
              expect(waiting.length).toBeLessThanOrEqual(QUEUE_LIMITS.total);
              for (let c = 0; c <= 5; c++) {
                expect(waiting.filter((r) => r.conn === c).length).toBeLessThanOrEqual(
                  QUEUE_LIMITS.perConnection,
                );
              }
              for (const r of waiting) expect(done.has(r.id)).toBe(false);
              for (const g of q.grants(now)) expect(g.until).toBeGreaterThan(now);
            }
          },
        ),
        { weight: 10 },
      ),
    FUZZ_TIMEOUT,
  );
});
