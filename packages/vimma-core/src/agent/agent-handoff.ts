/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The hand-off (docs/specs/agent-one-question.md behaviours 5 to 8, decisions 3, 6 and 10;
 * security.md M19, M111, M112, M116), pure: an agent never pays and never sends a secret, so a
 * payment step, and a send whose form holds a password, card number, one-time code or file the
 * user entered, is refused and its tab is handed to the user, who finishes it; and a page an agent
 * shows under a grant is offered to the user the same way, with nothing locked. Here are the texts
 * the agent, the line, the notice, the desktop notification and the status bar give, and the
 * state of each handed-over tab: its mark, its line, and the lock against the agents' acting
 * calls until the user has been there. The host keys a hand-off by its tab and gives the times;
 * nothing here reads a clock.
 */
import { AGENT_GLYPH } from "./agent.ts";
import { CHECKPOINT_GLYPH } from "./agent-prompt.ts";
import { UNSAFE_TO_SHOW } from "../text/unsafe-chars.ts";
import { NEW_SITE, secretWords } from "./task-sites.ts";
import { textWidth } from "../text/textwidth.ts";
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
 * What `vimma_show` under a grant tells the agent (behaviour 8): it returns at once, and the
 * user's view changes only on their own `y`.
 */
export const SHOWN = "the user has been told; the tab is marked for them";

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

/** An operation id as a paid write's refusal quotes it. */
const OPERATION_COLUMNS = 60;

/**
 * The refusal of a write through a service that reads as paying (decision 7; security.md M128),
 * refused as a payment step is, with no tab to hand over. Named by the service's name, which is
 * the user's, and the operation id the agent passed, never by the description's words, which may
 * be a site's.
 * @param item  the place of the item that pays in a batch, which is refused whole
 */
export function paidWriteRefusal({
  service,
  operation,
  item,
}: {
  service: string;
  operation: string;
  item?: number;
}): string {
  const id = truncate(clean(operation), OPERATION_COLUMNS, "end");
  const place = item === undefined ? "" : `calls[${item}]: `;
  const sent = item === undefined ? "nothing was sent" : "the whole batch was not sent";
  return (
    `${place}${clean(service)}'s operation "${id}" reads as a payment, and Vimma never lets an ` +
    `agent pay; ${sent}, and the user has been told: tell the user the items and the total, ` +
    "who pays on the site themselves, do not look for another way to pay, and go on with other " +
    "work or end the task"
  );
}

/**
 * The user's notice of a refused write that pays (decision 7): the agent as the tab mark names
 * it, the service by its file's name, and its site when it was recorded from one. It asks
 * nothing of the user, since the payment was the agent's, which a page may have chosen.
 */
export function paidWriteNotice({
  who,
  service,
  site,
}: {
  who: string;
  service: string;
  site: string;
}): string {
  const where = clean(site) ? ` (${clean(site)})` : "";
  return (
    `${cut(who)}'s write through ${clean(service)}${where} reads as a payment, so nothing was ` +
    "sent: Vimma never lets an agent pay"
  );
}

/**
 * What a hand-off leaves to the user: a payment (behaviour 5), a form that holds a password,
 * card number or one-time code (`secret`) or a file (`file`) the user entered (behaviour 6), or a
 * page an agent showed under a grant (`show`, behaviour 8), the only one that locks nothing.
 */
export type HandoffKind = "payment" | "secret" | "file" | "show";

/** What a refused secret send holds, as the agent and the notice name it. */
const HOLDS: Record<"secret" | "file", string> = {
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
 * `kind`: what it leaves to the user, a payment when not given; `url`: a shown page's address,
 * `offTask` and `secrets` what the show question would have warned of (security.md M96).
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
  url?: string;
  offTask?: true;
  secrets?: { password: boolean; card: boolean };
};

const isPayment = (kind: HandoffKind | undefined) => !kind || kind === "payment";

/** Whether a hand-off of `kind` locks the tab: all but a shown page, where nothing was refused. */
export const locks = (kind: HandoffKind | undefined) => kind !== "show";

/** A shown page's address on its line: the path is cut so that the two fit this many columns. */
const ADDRESS_COLUMNS = 60;

/**
 * A shown page's host and path, as the line names it (behaviour 8): no scheme, query or
 * fragment, which may carry a token and say nothing about which page it is; the host when the
 * address is not http or https. The host is always whole and only the path is cut, so that a
 * long host never hides the domain it ends in (security.md C3).
 */
function pageAddress(w: HandoffWhat): string {
  let host = clean(w.host);
  let path = "";
  try {
    const u = new URL(String(w.url));
    if (u.protocol === "https:" || u.protocol === "http:") {
      host = clean(u.host);
      path = u.pathname === "/" ? "" : clean(u.pathname);
    }
  } catch {
    // no address, or not one: the host alone
  }
  const room = ADDRESS_COLUMNS - textWidth(host);
  return host + (room > 1 ? truncate(path, room, "end") : path ? "/…" : "");
}

const stepPlace = (w: HandoffWhat) => `${clean(w.site)}${w.top ? ` (in ${clean(w.top)})` : ""}`;

/** The notice of a hand-off (behaviours 7 and 8). */
export function handoffNotice(w: HandoffWhat): string {
  if (w.kind === "show") {
    return `${cut(w.who)} has a page for you on ${clean(w.host)}: "${cut(w.title)}" · the tab is marked`;
  }
  const text = cut(w.text);
  const keys = cut(w.keys);
  const step = text ? `: "${text}"` : keys ? `: keys ${keys}` : "";
  const total = cut(w.total);
  const doing = w.kind === "secret" || w.kind === "file" ? `sending ${HOLDS[w.kind]}` : "paying";
  return (
    `${cut(w.who)} stopped before ${doing} on ${stepPlace(w)}${step}` +
    `${total ? ` · the page says "${total}"` : ""} · the tab is yours to finish`
  );
}

/**
 * The line a hand-off opens where questions open (behaviour 7); its glyph and verb in the warning
 * colour. A shown page's line (behaviour 8) has the agent's glyph and no warning, since nothing
 * was refused, and names the page's address.
 */
export function handoffLine(w: HandoffWhat): { parts: Part[]; hint: string; label: string } {
  const place = Number.isInteger(w.index) ? `${w.index} ` : "";
  if (w.kind === "show") {
    const parts: Part[] = [
      { text: `${AGENT_GLYPH} ` },
      { text: cut(w.who) || "an agent", isolate: "auto" },
      { text: " has a page for you" },
      { text: `: ${place}"` },
      { text: cut(w.title), isolate: "auto" },
      { text: '" ' },
      { text: pageAddress(w), strong: true, isolate: "ltr" },
    ];
    // The show question's warnings (security.md M96), where a page that imitates another asks
    // for a secret: the user decides on this line whether to go there.
    const secrets = secretWords(w.secrets);
    if (w.offTask === true) parts.push({ text: ` · ${NEW_SITE}`, warn: true });
    if (secrets) parts.push({ text: ` · ${secrets}`, warn: true });
    return { parts, hint: HANDOFF_HINT, label: parts.map((p) => p.text).join("") };
  }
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

/** The desktop notification of a hand-off: no site, amount or URL (behaviours 7 and 8). */
export const handoffAlert = (who: string, kind?: HandoffKind) =>
  kind === "show"
    ? `${cut(who) || "an agent"} has a page for you; the tab waits for you`
    : `${cut(who) || "an agent"} stopped at ${isPayment(kind) ? "a payment" : "a form to send"}; ` +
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
  /** It locks the agents' acting calls: all but a shown page (behaviour 8). */
  lock: boolean;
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
   * A payment step was refused in `key`'s tab at `now`, or a page shown there (`what.kind` show).
   * @param granted  the step came under a grant
   * @returns whether this is a new hand-off to announce; a second refused step in a tab already
   *   handed over, still marked and locked, announces nothing; one whose lock ended, or that the
   *   user has visited, is handed over anew. A show never takes the place of a hand-off whose
   *   lock holds, visited or not, so that it never lifts a lock; a refused step takes the place
   *   of a show's, so that it locks the tab.
   */
  hand(key: K, { conn, what }: { conn: ConnId; what: HandoffWhat }, now: number, granted: boolean) {
    const e = this.#by.get(key);
    const lock = locks(what.kind);
    // A show never takes the place of a payment or a secret the user has yet to visit, even once
    // its lock ended, so that the line that names it stays.
    if (e && !lock && e.lock && (!e.freed || !e.visited)) return false;
    if (e && !e.freed && !e.visited && (e.lock || !lock)) return false;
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
      lock,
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
    // Stryker disable next-line BooleanLiteral: lines() leaves out a visited tab whatever its line
    e.line = false;
  }

  /**
   * A top-level page loaded in `key`'s tab. A shown page the user has not visited is no longer
   * the page its line names, so its hand-off ends: the agent shows the new page again, judged
   * afresh, if it wants the user there.
   */
  loaded(key: K) {
    const e = this.#by.get(key);
    if (e && !e.lock && !e.visited) this.#by.delete(key);
    else if (e?.visited) e.loadedAfter = true;
  }

  /**
   * The user left `key`'s tab: after a visit and a load there, the hand-off is over; after a
   * visit to a shown page, at once, since nothing there waits on a redirect.
   */
  left(key: K) {
    const e = this.#by.get(key);
    if (e?.visited && (e.loadedAfter || !e.lock)) this.#by.delete(key);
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
    if (!e || e.freed || !e.lock) return false;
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
