/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The hand-off (docs/specs/agent-one-question.md behaviours 5 to 7, decisions 3, 6 and 10;
 * security.md M111, M112, M116), pure: an agent never pays and never sends a secret, so a payment
 * step, and a send whose form holds a password, card number, one-time code or file the user
 * entered, is refused and its tab is handed to the user, who finishes it. Here are the texts the agent, the line, the notice, the
 * desktop notification and the status bar give, and the state of each handed-over tab: its mark,
 * its line, and the lock against the agents' acting calls until the user has been there. The
 * host keys a hand-off by its tab and gives the times; nothing here reads a clock.
 */
import { CHECKPOINT_GLYPH } from "./agent-prompt.ts";
import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";
import { truncate } from "../ui/statusbar.ts";
import type { Part } from "./agent-prompt.ts";
import type { ConnId } from "./agent.ts";

const UNSAFE = new RegExp(`${UNSAFE_TO_SHOW}+`, "g");
/** Characters that draw nothing, which could hide text between what the line shows. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF]/g;
/** One line of text: no control, bidirectional or other unsafe character, no run of spaces. */
const clean = (s: unknown) =>
  String(s ?? "")
    .replace(INVISIBLE, "")
    .replace(UNSAFE, " ")
    .replace(/ {2,}/g, " ")
    .trim();
/** A title or a button's words as the line and the notice quote them. */
const TEXT_COLUMNS = 40;
const cut = (s: unknown) => truncate(clean(s), TEXT_COLUMNS, "end");

/**
 * The refusal of a call that acts in a handed-over tab (behaviour 7), with its next step after
 * the last colon (agent-results nextStep).
 */
export const HANDED_TAB =
  "this tab is handed to the user: try another tab, or wait until the user has been there";

/** The hand-off line's keys (behaviour 7): only y and n, so no habit of `a` answers it. */
export const HANDOFF_HINT = "y go to the tab · n later";

/**
 * The refusal of a payment step (behaviour 5). The step is named by the agent's own label or keys
 * and the host, never by the page's words, which reach the model only inside the untrusted-content
 * delimiters (security.md M7); the user's notice quotes the button.
 */
export function payRefusal({
  label,
  keys,
  site,
  top,
}: {
  label?: string;
  keys?: string;
  site: string;
  top?: string;
}): string {
  const step = label !== undefined ? `label "${clean(label)}"` : `the keys "${clean(keys)}"`;
  const where = `${clean(site)}${top ? ` (in ${clean(top)})` : ""}`;
  return (
    `${step} on ${where} is a payment step, and Vimma never lets an agent pay; the tab is left ` +
    "open for the user, who has been told: tell the user the items and the total, do not look " +
    "for another way to pay, and go on with other work or end the task"
  );
}

/**
 * What a hand-off leaves to the user: a payment (behaviour 5), or a form that holds a password,
 * card number or one-time code (`secret`) or a file (`file`) the user entered (behaviour 6).
 */
export type HandoffKind = "payment" | "secret" | "file";

/** What a refused secret send holds, as the agent and the notice name it. */
const HOLDS: Record<Exclude<HandoffKind, "payment">, string> = {
  secret: "a password, card number or one-time code",
  file: "a file",
};

/**
 * The refusal of a send whose form holds a value only the user can have entered (behaviour 6,
 * decision 6; security.md M116), named as a payment's is: by the agent's own label or keys and
 * the host, never the page's words.
 */
export function secretRefusal({
  label,
  keys,
  site,
  top,
  kind,
}: {
  label?: string;
  keys?: string;
  site: string;
  top?: string;
  kind: "secret" | "file";
}): string {
  const step = label !== undefined ? `label "${clean(label)}"` : `the keys "${clean(keys)}"`;
  const where = `${clean(site)}${top ? ` (in ${clean(top)})` : ""}`;
  const who = kind === "file" ? "chosen" : "entered";
  return (
    `${step} on ${where} sends a form that holds ${HOLDS[kind]}, which only the user can have ` +
    `${who}, and Vimma never lets an agent send one; the tab is left open for the user, who has ` +
    "been told: tell the user what is left to send there, and go on with other work or end the task"
  );
}

/**
 * A handed-over step as the user is shown it: the agent as the tab mark names it, the tab's place
 * in the agent workspace, title and host, and the step's site, button or keys and stated total;
 * `kind`: what it leaves to the user, a payment when not given.
 */
export type HandoffWhat = {
  kind?: HandoffKind;
  who: string;
  index?: number;
  title: string;
  host: string;
  site: string;
  top?: string;
  text?: string;
  keys?: string;
  total?: string;
};

const isPayment = (kind: HandoffKind | undefined) => !kind || kind === "payment";

const stepPlace = (w: HandoffWhat) => `${clean(w.site)}${w.top ? ` (in ${clean(w.top)})` : ""}`;

/** The notice of a hand-off (behaviour 7). */
export function handoffNotice(w: HandoffWhat): string {
  const text = cut(w.text);
  const keys = cut(w.keys);
  const step = text ? `: "${text}"` : keys ? `: keys ${keys}` : "";
  const total = cut(w.total);
  const doing = w.kind && w.kind !== "payment" ? `sending ${HOLDS[w.kind]}` : "paying";
  return (
    `${cut(w.who)} stopped before ${doing} on ${stepPlace(w)}${step}` +
    `${total ? ` · the page says "${total}"` : ""} · the tab is yours to finish`
  );
}

/** The line a hand-off opens where questions open (behaviour 7); its glyph and verb in the warning colour. */
export function handoffLine(w: HandoffWhat): { parts: Part[]; hint: string; label: string } {
  const place = Number.isInteger(w.index) ? `${w.index} ` : "";
  const parts: Part[] = [
    { text: `${CHECKPOINT_GLYPH} `, warn: true },
    { text: cut(w.who) || "an agent", isolate: "auto" },
    { text: isPayment(w.kind) ? " left you a payment" : " left you a form to send", warn: true },
    { text: `: ${place}"` },
    { text: cut(w.title), isolate: "auto" },
    { text: '" ' },
    { text: clean(w.host), strong: true, isolate: "ltr" },
  ];
  return { parts, hint: HANDOFF_HINT, label: parts.map((p) => p.text).join("") };
}

/** The desktop notification of a hand-off: no site, amount or URL (behaviour 7). */
export const handoffAlert = (who: string, kind?: HandoffKind) =>
  `${cut(who) || "an agent"} stopped at ${isPayment(kind) ? "a payment" : "a form to send"}; ` +
  "the tab waits for you";

/**
 * A key on the hand-off line: `y` goes to the tab, `n`, Esc and Enter leave it for later, and any
 * other key does nothing, so that typing on never changes the view.
 */
export function handoffKey(key: string): "go" | "later" | null {
  if (key === "y") return "go";
  if (key === "n" || key === "N" || key === "esc" || key === "enter") return "later";
  return null;
}

/** The status bar while tabs wait for the user (behaviour 7), or null. */
export const handoffStatus = (n: number) =>
  n > 0 ? `${CHECKPOINT_GLYPH} agent ${n} for you` : null;

type Entry = {
  conn: ConnId;
  what: HandoffWhat;
  at: number;
  /** It came under a grant: the lock ends once no agent holds one. */
  granted: boolean;
  /** The user selected the tab since. */
  visited: boolean;
  /** A page loaded in the tab after the user's visit. */
  loadedAfter: boolean;
  /** Its line is still offered: not yet answered, timed out or visited. */
  line: boolean;
  /** No agent holds a grant now: the agents may act there again. */
  freed: boolean;
};

/**
 * The tabs handed to the user, by a key of the host's (its tab), in the order handed. A tab
 * carries its mark and counts in the status bar until the user selects it; the agents' acting
 * calls there are refused until the user has selected it, a page has loaded after that and the
 * user has left the tab (so that the payment's own redirects, such as a bank's check, load while
 * the lock holds), the tab is closed, or, for a hand-off made under a grant, no agent holds a
 * grant any more (every step then asks the user). A session's reconnect or a new grant keeps it.
 */
export class Handoffs<K> {
  #by: Map<K, Entry> = new Map();

  /**
   * A payment step was refused in `key`'s tab at `now`.
   * @param granted  the step came under a grant
   * @returns whether this is a new hand-off to announce; a second refused step in a tab already
   *   handed over, still marked and locked, announces nothing; one whose lock ended, or that the
   *   user has visited, is handed over anew
   */
  hand(key: K, { conn, what }: { conn: ConnId; what: HandoffWhat }, now: number, granted: boolean) {
    const e = this.#by.get(key);
    if (e && !e.freed && !e.visited) return false;
    this.#by.delete(key);
    this.#by.set(key, {
      conn,
      what,
      at: now,
      granted,
      visited: false,
      loadedAfter: false,
      line: true,
      freed: false,
    });
    return true;
  }

  /** What was handed over in `key`'s tab, and by which connection, or null. */
  get(key: K): { conn: ConnId; what: HandoffWhat; at: number } | null {
    const e = this.#by.get(key);
    return e ? { conn: e.conn, what: e.what, at: e.at } : null;
  }

  /** The line of `key` was answered `n`, or no answer came in time: it closes, the rest stays. */
  later(key: K) {
    const e = this.#by.get(key);
    if (e) e.line = false;
  }

  /**
   * The user selected `key`'s tab: its mark, count and line end; the lock waits for a load and
   * for the user to leave.
   */
  selected(key: K) {
    const e = this.#by.get(key);
    if (!e) return;
    e.visited = true;
    e.line = false;
  }

  /** A top-level page loaded in `key`'s tab. */
  loaded(key: K) {
    const e = this.#by.get(key);
    if (e?.visited) e.loadedAfter = true;
  }

  /** The user left `key`'s tab: after a visit and a load there, the hand-off is over. */
  left(key: K) {
    const e = this.#by.get(key);
    if (e?.visited && e.loadedAfter) this.#by.delete(key);
  }

  /** `key`'s tab closed. */
  closed(key: K) {
    this.#by.delete(key);
  }

  /** Whether `key`'s tab carries the hand-off mark. */
  marked(key: K): boolean {
    const e = this.#by.get(key);
    return !!e && !e.visited;
  }

  /**
   * Whether the agents' acting calls in `key`'s tab are refused.
   * @param anyGrant  whether any agent holds a grant now
   */
  locked(key: K, anyGrant: () => boolean): boolean {
    const e = this.#by.get(key);
    if (!e || e.freed) return false;
    if (e.granted && !anyGrant()) {
      e.freed = true;
      return false;
    }
    return true;
  }

  /** The tabs that wait for the user, oldest first. */
  waiting(): K[] {
    return [...this.#by].filter(([, e]) => !e.visited).map(([k]) => k);
  }

  /** The tabs whose line is still offered, oldest first. */
  lines(): K[] {
    return [...this.#by].filter(([, e]) => e.line && !e.visited).map(([k]) => k);
  }

  /** The tab that has waited longest, for `ctrl+b shift+a`, or null. */
  oldest(): K | null {
    return this.waiting()[0] ?? null;
  }
}
