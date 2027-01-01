/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Agents acting on a page of the agent workspace (docs/specs/mcp-forms.md). Pure: the element
 * list `vimma_elements` returns (F2-F7; security.md M25, M31), with its labels and caps, and what
 * `vimma_activate` will click (F8-F10, F15; M26, M28, M29). The browser collects the elements
 * (ctl/AgentAct.sys.mts) and wraps the list in the untrusted-content delimiters; every string in
 * it is the page's.
 */

import { AGENT_LINKS, agentUrl, cutTo, labelAgentLinks, shown } from "./agent-keys.ts";
import { dropCutTail, redactCut, redactUrl } from "./agent-redact.ts";
import {
  DEFAULT_HINT_CHARS,
  OFFSCREEN_QUERY_MAX,
  hintLabels,
  orderTargets,
} from "../page/hints.ts";
import { wrapUntrusted } from "./agent.ts";
import {
  ELEMENT_KINDS,
  ELEMENT_REPLY_CAPS,
  editorSecretOf,
  isSensitiveAutocomplete,
} from "./agent-element.ts";

// The console read's URLs go through the same stripper as every other URL the agent sees.
export { agentUrl };

export {
  ELEMENT_KINDS,
  editorSecretOf,
  isSensitiveAutocomplete,
  isSubmitControl,
  parseAgentElement,
  parseAgentForms,
} from "./agent-element.ts";

import { IMAGE_NAME_MAX } from "./agent-element.ts";
import type { AgentElementInfo, ElementOption } from "./agent-element.ts";

/**
 * F5: at most `max` targets a list, each text and caption cut at `text`, each value at `value`,
 * each href at `href` characters, at most `options` options a select and `forms` forms a list,
 * at most `bytes` of the reply line, and with a `query` at most `offscreen` matches off screen
 * besides (agent-browser-parity P14). Labels last while their page and element do
 * (`labelsCurrent`); a screenshot draws them (F20) only for `drawMs`, because their rects are
 * those of the list and a page that updates in place moves its elements without a navigation.
 */
export const AGENT_ELEMENTS = Object.freeze({
  max: AGENT_LINKS.max,
  offscreen: OFFSCREEN_QUERY_MAX,
  text: AGENT_LINKS.text,
  value: 256,
  href: AGENT_LINKS.href,
  options: 50,
  forms: 64,
  bytes: 768 * 1024,
  drawMs: 120_000,
});

/**
 * One element as the parent collected it: where it is, the child's description, its href for a
 * link, and for a link that leaves the page's site its `site` (the host it goes to, or the scheme
 * of a link that is no web page, as the parent decides it for F10); the host of the frame of
 * another site it is in, and its form (`key`: the frame and the form's index there, which tells
 * two forms apart across frames). `offscreen`: a match of a `query` wholly above or below the
 * screen (agent-browser-parity P14).
 */
export type AgentElementTarget = {
  rect: { x: number; y: number; width: number; height: number };
  offscreen?: true;
  href?: string;
  site?: string;
  info: AgentElementInfo;
  frame?: string;
  form?: { key: string; method: string; action: string };
};

/**
 * The elements with their labels (F5): those on screen in reading order, at most
 * AGENT_ELEMENTS.max, then those a `query` found off screen (agent-browser-parity P14), in
 * reading order too, at most AGENT_ELEMENTS.offscreen, labelled over the default hint characters
 * as `f`'s links are; the rest dropped and counted. A list with nothing off screen is labelled
 * exactly as `f`'s links.
 */
export function labelAgentElements<
  T extends { rect: { x: number; y: number; width: number; height: number }; offscreen?: true },
>(targets: readonly T[]): { elements: { label: string; target: T }[]; dropped: number } {
  const off = targets.filter((t) => t.offscreen);
  // Stryker disable next-line BlockStatement: a shortcut only: with nothing off screen the general path below keeps, orders and labels the same targets
  if (!off.length) {
    const { links, dropped } = labelAgentLinks(targets);
    return { elements: links, dropped };
  }
  const kept = [
    ...orderTargets(targets.filter((t) => !t.offscreen)).slice(0, AGENT_ELEMENTS.max),
    ...orderTargets(off).slice(0, AGENT_ELEMENTS.offscreen),
  ];
  const labels = hintLabels(kept.length, DEFAULT_HINT_CHARS);
  return {
    elements: kept.map((target, i) => ({ label: labels[i]!, target })),
    dropped: targets.length - kept.length,
  };
}

/** @param max  one line, shown as the list shows page text */
const line = (s: unknown, max: number) =>
  cutTo(
    shown(String(s ?? ""))
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

/**
 * An image's file name as the list shows it (agent-browser-parity-2 behaviour 7, M134): shown as
 * page text and cut at IMAGE_NAME_MAX, or undefined when that leaves nothing or a slash, which a
 * compatibility character (a fullwidth solidus) can become. vimma-ctl refuses a list with such a
 * name, so it is left off its line rather than failing the list.
 */
const imageShown = (s: string | undefined) => {
  const name = line(s, IMAGE_NAME_MAX);
  return name && !/[/\\]/.test(name) ? name : undefined;
};

/** @param max  a value: its line breaks kept as \n in JSON */
// Stryker disable next-line StringLiteral: no caller passes null or undefined: a list's value is checked defined first, a console message is a string
const valueText = (s: unknown, max: number) => cutTo(shown(String(s ?? "")), max);

/**
 * One line of the list: no page `<` appears literally, so no page string can spell a delimiter
 * in any escaping, and line and paragraph separators, which JSON.stringify leaves raw, are
 * escaped too, so a value cannot look like a line of its own (security.md M31). JSON.parse reads
 * them back as they were.
 */
export const jsonLine = (o: unknown) =>
  JSON.stringify(o)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/**
 * The most characters of a region's text, its caption or first heading
 * (agent-browser-parity-2 behaviour 12, decision 14): more than a control's, since a figure's
 * caption is often a sentence, and never its body.
 */
export const REGION_TEXT_MAX = 200;

/** How many characters of an element's text its line shows. */
const textMax = (i: AgentElementInfo) =>
  i.kind === "region" ? REGION_TEXT_MAX : AGENT_ELEMENTS.text;

/**
 * A nameless element's box on screen as its line gives it (agent-browser-parity-2 behaviour 19):
 * x, y, width and height in whole CSS pixels of the top frame's viewport. Read only: no tool
 * takes a coordinate (agent-browser-parity decision 3).
 */
const boxAt = ({ x, y, width, height }: AgentElementTarget["rect"]) =>
  [x, y, width, height].map((n) => Math.round(n) || 0);

/**
 * One element's JSON object, keys in a fixed order: the label, kind and text; for a link its
 * href, or without `hrefs` the site it leaves for (lean-page-reading Design 12); the frame of
 * another site; a field's details; its state; its form's number.
 */
function elementObject(
  label: string,
  t: AgentElementTarget,
  form: number | undefined,
  hrefs: boolean,
): Record<string, unknown> {
  const i = t.info;
  const max = AGENT_ELEMENTS;
  const o: Record<string, unknown> = { label, kind: i.kind };
  // agent-browser-parity-2 decision 17: an entry's or a widget's role, from the fixed list.
  if (i.role !== undefined) o.role = i.role;
  o.text = line(i.text, textMax(i));
  if (t.href && hrefs) o.href = agentUrl(t.href, max.href);
  else if (t.href && t.site) o.site = line(t.site, 253);
  if (t.frame) o.frame = line(t.frame, 253);
  if (i.type !== undefined) o.type = line(i.type, 32);
  if (i.name !== undefined) o.name = line(i.name, max.text);
  if (i.autocomplete !== undefined) o.autocomplete = line(i.autocomplete, 64);
  if (i.caption) o.caption = line(i.caption, max.text);
  // agent-browser-parity-2 behaviour 19: what tells nameless elements apart besides their place.
  if (i.nameless) o.at = boxAt(t.rect);
  // agent-browser-parity-2 behaviour 7: page text, prepared as every other (M31).
  o.image = imageShown(i.image);
  for (const key of ["required", "disabled", "readonly"] satisfies (keyof AgentElementInfo)[]) {
    if (i[key]) o[key] = true;
  }
  // JSON.stringify leaves out a key whose value is undefined: no `checked`, `form` or
  // `offscreen` is written when there is none.
  o.checked = i.checked;
  if (i.sensitive) {
    // F6: never a value or which option is chosen; agent-browser-parity-2 behaviour 5: no state.
    o.sensitive = true;
  } else {
    // agent-browser-parity-2 behaviour 3: the state the page states, as the parent checked it.
    if (typeof i.selected === "boolean") o.selected = i.selected;
    o.expanded = i.expanded;
    o.pressed = i.pressed;
    o.active = i.active;
    // A slider's value is its number (decision 5); its minimum and maximum are a slider's alone.
    if (typeof i.value === "number") o.value = i.value;
    else if (i.value !== undefined) o.value = valueText(i.value, max.value);
    o.min = i.min;
    o.max = i.max;
  }
  if (i.options) {
    o.options = i.options
      .slice(0, max.options)
      .map((op) => ({ value: line(op.value, max.text), text: line(op.text, max.text) }));
  }
  if (!i.sensitive && typeof i.selected === "string") o.selected = line(i.selected, max.text);
  o.form = form;
  o.offscreen = t.offscreen ? true : undefined;
  return o;
}

/** The words of a `query`: NFKC, case-folded, split on white space (builtin-agent B2). */
const words = (s: string) => s.normalize("NFKC").toLowerCase().match(/\S+/g) ?? [];

/**
 * Whether an element passes a list's filters (builtin-agent B2, agent-speed Behaviour 4): with
 * `kinds`, it is of one of them; with `query`, its label, text, caption, name or image holds every word
 * of it, NFKC and case-folded, as the list writes them (cut at AGENT_ELEMENTS.text). A value is
 * never matched, so a query cannot probe a field's contents, sensitive or not. A frame that
 * looks for matches off screen (agent-browser-parity P14) has no labels yet and gives none.
 */
export function agentElementMatches(
  info: AgentElementInfo,
  { query, kinds }: { query?: string; kinds?: readonly string[] },
  label = "",
): boolean {
  if (kinds !== undefined && !kinds.includes(info.kind)) return false;
  const wanted = query === undefined ? [] : words(query);
  // Stryker disable next-line ConditionalExpression: a shortcut only: every() of no words is true too
  if (!wanted.length) return true;
  // What the list writes of them, cut and cleaned as `line` does: a query probes nothing the
  // list does not show.
  const max = AGENT_ELEMENTS.text;
  const hay = [
    label,
    line(info.text, textMax(info)),
    ...[info.caption, info.name].map((s) => line(s, max)),
    imageShown(info.image) ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return wanted.every((w) => hay.includes(w));
}

/**
 * The elements a list's filters keep (agentElementMatches, with each element's label). Labels
 * are those of the whole page: a filter only leaves lines out.
 */
export function filterAgentElements<
  E extends { label: string; target: { info: AgentElementInfo } },
>(elements: readonly E[], filters: { query?: string; kinds?: readonly string[] }): E[] {
  return elements.filter(({ label, target: { info } }) =>
    agentElementMatches(info, filters, label),
  );
}

/**
 * Acting by match (docs/specs/agent-act-by-match.md): the longest query, in code points, as a
 * list's (behaviour 2), and the most candidate lines a refused match gives (behaviour 6, decision
 * 8).
 */
export const AGENT_MATCH = Object.freeze({ query: 200, candidates: 10 });

/**
 * The kinds a match may name (behaviour 2, decision 26): every element kind but `region`, since
 * a region is listed for its image and nothing acts on one (agent-browser-parity-2 behaviour 14),
 * so a match of that kind could never act.
 */
export const MATCH_KINDS: readonly string[] = Object.freeze(
  ELEMENT_KINDS.filter((k) => k !== "region"),
);

/**
 * The refusal of a match of kind `region` (decision 26), in the one refusal form: why, then the
 * kinds to give instead.
 */
export const MATCH_REGION =
  "match kind region names a figure, a table or an image, which nothing acts on: give a kind " +
  `of what can be acted on, one of ${MATCH_KINDS.join(", ")}`;

/** An element named by words and a kind, in place of a label (behaviour 2). */
export type AgentMatch = Readonly<{ query: string; kind: string }>;

/**
 * Whether an element fits a match (behaviour 3): of its kind, and its text, caption or name, as
 * the list writes them, holds every word of the query, as agentElementMatches compares a list's
 * query. Never its value, and never a label: a label is the list's, and a match is made before
 * any list reaches the agent.
 */
export function agentMatchFits(info: AgentElementInfo, match: AgentMatch): boolean {
  return agentElementMatches(info, { query: match.query, kinds: [match.kind] });
}

/**
 * The count of a match (behaviours 4 to 7, decision 3), made from the checked copies: `all` is
 * every element the collection described, labelled or not, and `labelled` the list's elements
 * with their labels. `complete` is false when the search could not cover the whole page (the
 * off-screen walk's limits, matches past its room, a page that did not answer); a match the list
 * could not label is a match all the same, so it makes the count incomplete too. Exactly one
 * match of a complete search is `one`; none of a complete search `none`; anything else `many`,
 * with how many were found and at most AGENT_MATCH.candidates of them, in the list's order.
 */
export function resolveAgentMatch<E extends { label: string; target: { info: AgentElementInfo } }>(
  all: readonly AgentElementInfo[],
  labelled: readonly E[],
  match: AgentMatch,
  complete: boolean,
):
  | { verdict: "one"; element: E }
  | { verdict: "none" }
  | { verdict: "many"; count: number; complete: boolean; candidates: E[] } {
  const found = labelled.filter((e) => agentMatchFits(e.target.info, match));
  const count = all.filter((i) => agentMatchFits(i, match)).length;
  const whole = complete && count === found.length;
  if (whole && count === 1) return { verdict: "one", element: found[0]! };
  if (whole && count === 0) return { verdict: "none" };
  return {
    verdict: "many",
    count: Math.max(count, found.length),
    complete: whole,
    candidates: found.slice(0, AGENT_MATCH.candidates),
  };
}

/**
 * The refusal of a match that nothing on the page fits (behaviour 5), in the one refusal form:
 * the words are the agent's own, and the page is named by its host only, since a path and a
 * query are the page's text and an error carries no page text outside the delimiters.
 */
export function agentMatchNone(match: AgentMatch, host: string): string {
  return (
    `no ${match.kind} matches ${JSON.stringify(match.query)} on the page at ${host || "this tab"}: ` +
    "call vimma_wait with query if the page is still drawing, or vimma_elements to see what is there"
  );
}

/**
 * The list's text (F5, security.md M31): the forms its elements name, numbered from 1 in the
 * order first named, then one element a line, each a JSON object. Without `hrefs`, a link is
 * written without its href, and with its site when it leaves the page's (lean-page-reading
 * Design 12): an agent acts on a link by its label, and an href is the largest part of a line.
 * A form keeps its action, which says where it sends what is typed into it. Elements past `maxBytes` of
 * the JSON-encoded reply are left out and counted, and so are forms only they named; at most
 * AGENT_ELEMENTS.forms forms, and an element of a form past them names none. The browser wraps
 * the text in the untrusted-content delimiters.
 *
 * An element whose line is in `seen`, the lines of the conversation's last list of this site,
 * is not written again (agent-speed S4): its label is in `repeated`, in reading order, and it
 * takes no room of `maxBytes`. The line is compared whole, label, form number and state
 * included, so a left-out line says of its element exactly what the earlier one did; form lines
 * are always written, since they say what the numbers mean on this page. `given` are the
 * elements the list gave, written or repeated, whose labels the caller remembers; `lines` their
 * lines, the `seen` of the next list of this site.
 */
export function agentElementList<E extends { label: string; target: AgentElementTarget }>(
  elements: readonly E[],
  maxBytes: number,
  seen?: ReadonlySet<string>,
  { hrefs = true }: { hrefs?: boolean } = {},
): { text: string; omitted: number; repeated: string[]; given: E[]; lines: string[] } {
  const encoder = new TextEncoder();
  /** The cost of one more line in the JSON string, with its \n. */
  const cost = (s: string) => encoder.encode(JSON.stringify(s)).length - 2 + 2;
  const forms = new Map<string, { key: string; n: number; line: string }>();
  /** The lines written. */
  const shownLines: string[] = [];
  const repeated: string[] = [];
  const given: E[] = [];
  const lines: string[] = [];
  // Each line counts with a \n (2 bytes in JSON); the string's quotes take the first one's place.
  let bytes = 0;
  for (const element of elements) {
    const { label, target } = element;
    const f = target.form;
    let form = f ? forms.get(f.key) : undefined;
    /** A form this element names first. */
    let fresh: { key: string; n: number; line: string } | null = null;
    if (f && !form && forms.size < AGENT_ELEMENTS.forms) {
      const n = forms.size + 1;
      const formLine = jsonLine({
        form: n,
        method: line(f.method, 8),
        action: agentUrl(f.action, AGENT_ELEMENTS.href),
      });
      fresh = { key: f.key, n, line: formLine };
      form = fresh;
    }
    const own = jsonLine(elementObject(label, target, form?.n, hrefs));
    const again = seen?.has(own) ?? false;
    const more = (again ? 0 : cost(own)) + (fresh ? cost(fresh.line) : 0);
    if (bytes + more > maxBytes) break;
    bytes += more;
    if (fresh) forms.set(fresh.key, fresh);
    if (again) repeated.push(label);
    else shownLines.push(own);
    given.push(element);
    lines.push(own);
  }
  const text = [...[...forms.values()].map((f) => f.line), ...shownLines].join("\n");
  return { text, omitted: elements.length - given.length, repeated, given, lines };
}

/**
 * The lines of each conversation's last element list of a site (agent-speed S4), keyed by its
 * connection and the page's origin, for the most recent `ListedSites.max` sites of each: what
 * the next list of the site leaves out. A connection's are forgotten when it closes, so a new
 * conversation, or one resumed after Vimma restarts, gets every list in full.
 */
export class ListedSites {
  static max = 16;

  // `declare`, because a plain field declaration survives type erasure (ADR-027, decision 5).
  declare byConn: Map<string | number, Map<string, Set<string>>>;

  constructor() {
    this.byConn = new Map();
  }

  get(conn: string | number, site: string): Set<string> | undefined {
    return this.byConn.get(conn)?.get(site);
  }

  set(conn: string | number, site: string, lines: Iterable<string>): void {
    let sites = this.byConn.get(conn);
    if (!sites) this.byConn.set(conn, (sites = new Map()));
    // Most recent last, so the first is the one to let go.
    sites.delete(site);
    sites.set(site, new Set(lines));
    while (sites.size > ListedSites.max) sites.delete(sites.keys().next().value!);
  }

  forget(conn: string | number): void {
    this.byConn.delete(conn);
  }
}

// ---------------------------------------------------------------------------------------------
// `vimma_activate` (F8-F11, F15).

/**
 * Whether `label` can name an element of a list (F3): 1 to AGENT_LINKS.label of the default hint
 * characters, as the lists are labelled.
 */
export function isAgentLabel(label: unknown): boolean {
  if (typeof label !== "string" || !label || label.length > AGENT_LINKS.label) return false;
  return [...label].every((c) => DEFAULT_HINT_CHARS.includes(c));
}

/** What a click would reach that it refuses (F9): a text-like field, a select, an editable root
 * or a file field, the element itself or the control of the `<label>` it is in. */
const ACT_FIELDS = Object.freeze(["text", "select", "editable", "file"]);
/** Form methods a submission can have. */
const SUBMIT_METHODS = Object.freeze(["get", "post"]);

export type ActSubmit = { method: string; action: string; fields: number };
/** The element now, as its frame's child sees it just before a click. */
export type ActTarget = {
  /** Still in its document (F4). */
  alive: boolean;
  /** In its document but not rendered (agent-browser-parity behaviour 4). */
  hidden?: boolean;
  /** One of ELEMENT_KINDS. */
  kind?: string;
  text?: string;
  type?: string;
  disabled?: boolean;
  /** One of ACT_FIELDS: what the click would reach that it refuses. */
  field?: string;
  /** The link the click would follow, resolved. */
  href?: string;
  /** The form a click would submit (F15). */
  submit?: ActSubmit;
};

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

/**
 * Whether `v` is one of `words`: `includes` compares without coercion, so anything that is no
 * string is refused without a `typeof` check of its own.
 */
const isOneOf = (words: readonly string[], v: unknown): v is string =>
  (words as readonly unknown[]).includes(v);

/**
 * A child's account of an element before a click, checked like any reply from a content
 * process: a fresh copy with only the known fields, or null when anything is wrong.
 */
export function parseActTarget(value: unknown): ActTarget | null {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by the catch below: reading a property of null throws
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const v = value as Record<string, unknown>;
    if (typeof v.alive !== "boolean") return null;
    if (!v.alive) return { alive: false };
    if (!isOneOf(ELEMENT_KINDS, v.kind)) return null;
    if (!isText(v.text, ELEMENT_REPLY_CAPS.text)) return null;
    const out: ActTarget = { alive: true, kind: v.kind, text: v.text };
    if (v.type !== undefined) {
      if (!isText(v.type, ELEMENT_REPLY_CAPS.type)) return null;
      out.type = v.type;
    }
    for (const key of ["disabled", "hidden"] as const) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "boolean") return null;
      if (v[key]) out[key] = true;
    }
    if (v.field !== undefined) {
      if (!isOneOf(ACT_FIELDS, v.field)) return null;
      out.field = v.field;
    }
    if (v.href !== undefined) {
      if (!isText(v.href, ELEMENT_REPLY_CAPS.action)) return null;
      out.href = v.href;
    }
    if (v.submit !== undefined) {
      const f = v.submit;
      if (
        typeof f !== "object" ||
        // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by the catch below: destructuring null throws
        f === null ||
        Array.isArray(f)
      ) {
        return null;
      }
      const { method, action, fields } = f as Record<string, unknown>;
      if (!isOneOf(SUBMIT_METHODS, method)) return null;
      if (!isText(action, ELEMENT_REPLY_CAPS.action)) return null;
      if (!Number.isSafeInteger(fields) || (fields as number) < 0) return null;
      out.submit = {
        method,
        action: action,
        fields: fields as number,
      };
    }
    return out;
  } catch {
    return null;
  }
}

/** At most this many of a select's options are named when a fill's value is none of them. */
export const AGENT_SELECT_OPTIONS = 20;

/** The next step for a control the page has disabled for now. */
const ONCE_ENABLED = "call vimma_elements again once the page enables it";

/**
 * Why a label of the agent's element list no longer names an element it may act on: the page
 * removed the element, hid it, or loaded a new page, or the label is in no list of this page.
 */
export type LabelCause =
  "gone" | "hidden" | "new-page" | "unlisted" | "moved" | "off-screen" | "elsewhere";

const LABEL_CAUSES: Readonly<Record<LabelCause, string>> = Object.freeze({
  gone: "is gone (the page removed it)",
  hidden: "is hidden (the page hid it after the list)",
  "new-page": "is of an earlier page (a new page loaded)",
  unlisted: "is not in your last vimma_elements list of this page",
  // agent-browser-parity behaviour 9: an image of one element is cut at the box its list gave.
  moved:
    "may have moved (the page scrolled, zoomed or resized after the list, or the list is over 2 " +
    "minutes old)",
  "off-screen": "is not on screen (the page moved it out of view)",
  // P14: a query's match off screen, for what needs it on screen (an image of it).
  elsewhere: "is off screen (the list found it elsewhere on the page)",
});

/** The next step of a cause, where it is not to list again. */
const LABEL_NEXT: Readonly<Partial<Record<LabelCause, string>>> = Object.freeze({
  elsewhere: "scroll it into view with vimma_keys and its label, then call vimma_elements again",
});

/**
 * The one refusal of a label that no longer works, the same from every tool
 * (agent-browser-parity behaviours 2 and 3): the label, what the page did, and the next step.
 */
export function labelRefusal(label: string, cause: LabelCause): string {
  return `label "${label}" ${LABEL_CAUSES[cause]}: ${LABEL_NEXT[cause] ?? "call vimma_elements again"}`;
}

/**
 * The refusal of a region's label by a tool that acts (agent-browser-parity-2 behaviour 14,
 * decision 12), in the one refusal form: a region is listed for its image, and a click in the
 * middle of a table is a click on whatever lies there.
 */
export function regionRefusal(label: string): string {
  return (
    `label "${label}" names a region (a figure, a table or an image), which nothing acts on: ` +
    "call vimma_elements without region in kinds to list what can be acted on"
  );
}

/**
 * Why a click on `t` is refused, before anything is asked (F4, F9, F10; security.md M29), or
 * null when it may be asked. `crossSite`: its link goes to another site than the tab's, which
 * the parent decides by registrable domain (mcp-drive D18); `otherScheme`: its link is neither
 * http, https nor `javascript:` (a mail or app link would leave the agent workspace).
 */
export function actRefusal(
  label: string,
  t: ActTarget,
  { crossSite, otherScheme = false }: { crossSite: boolean; otherScheme?: boolean },
): string | null {
  if (!t.alive) return labelRefusal(label, "gone");
  if (t.hidden) return labelRefusal(label, "hidden");
  if (t.field === "file") {
    return `label "${label}" is a file field; Vimma never clicks it: ask the user to choose the file`;
  }
  if (t.field === "select") return `label "${label}" is a select: use vimma_fill`;
  if (t.field) return `label "${label}" is a field: use vimma_fill`;
  if (t.disabled) return `label "${label}" is disabled: ${ONCE_ENABLED}`;
  if (otherScheme) {
    return `label "${label}" is a link that does not go to a web page: ask the user to open it`;
  }
  if (crossSite) return "that link goes to another site: follow it with vimma_keys";
  return null;
}

/**
 * Why a double-click on an element is refused, before anything is asked
 * (agent-browser-parity P17; security.md M110), or null when it is asked as a click is. Its
 * second click would repeat what the first did: pay again (`pay`), send the form again
 * (`submit`), send what the agent typed again from a page's script (`typed`, agent-typed-sends
 * Y2), or load the page again (`leaves`: a link to another document), and one yes must not
 * stand for two of those.
 */
export function doubleRefusal(
  label: string,
  {
    submit,
    pay,
    leaves,
    typed,
  }: { submit: boolean; pay: boolean; leaves: boolean; typed: boolean },
): string | null {
  const next = "call vimma_activate without count";
  if (pay) return `label "${label}" may pay, which a double-click would do twice: ${next}`;
  if (submit) {
    return `label "${label}" submits a form, which a double-click would send twice: ${next}`;
  }
  if (typed) {
    return `label "${label}" may send what was typed into the page, which a double-click would send twice: ${next}`;
  }
  if (leaves) {
    return `label "${label}" is a link to another page, which a double-click would load twice: ${next}`;
  }
  return null;
}

/**
 * What a click is, for `:mcp log` and its question (F28): the label, the kind and the text, and
 * for a submit its method, destination and number of fields; `count` 2 names a double-click
 * (agent-browser-parity P17).
 */
export function actDetail(label: string, t: ActTarget, count: 1 | 2 = 1): string {
  const detail = clickDetail(label, t);
  return count === 2 ? `${detail} · double-click` : detail;
}

function clickDetail(label: string, t: ActTarget): string {
  const text = cutTo(
    shown(String(t.text ?? ""))
      .replace(/\s+/g, " ")
      .trim(),
    AGENT_ELEMENTS.text,
  );
  const what = `${label} ${t.kind ?? "click"} "${text}"`;
  if (!t.submit) return what;
  const { method, action, fields } = t.submit;
  return `${what} → ${method.toUpperCase()} ${action} (${fields} field${fields === 1 ? "" : "s"})`;
}

// ---------------------------------------------------------------------------------------------
// `vimma_fill` (F12-F14).

/**
 * F14: at most `fields` fields a call, each value at most `value` characters (code points), no
 * control character but a line break, and that only in a text area.
 */
export const AGENT_FILL = Object.freeze({ fields: 32, value: 1024 });

/**
 * Characters a fill's value must not hold because they draw nothing (F14; security.md M27):
 * format characters (zero-width, bidirectional, tags), line and paragraph separators, variation
 * selectors and fillers. Text hidden in them would pass the question unseen. The same list is in
 * vimma-ctl's mcp/args.rs.
 */
export const FILL_INVISIBLE = Object.freeze<[number, number][]>([
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x600, 0x605],
  [0x61c, 0x61c],
  [0x6dd, 0x6dd],
  [0x70f, 0x70f],
  [0x890, 0x891],
  [0x8e2, 0x8e2],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
]);

/** Whether `s` holds a character of FILL_INVISIBLE. */
export function hasInvisible(s: string): boolean {
  for (const c of s) {
    const n = c.codePointAt(0)!;
    if (FILL_INVISIBLE.some(([a, b]) => n >= a && n <= b)) return true;
  }
  return false;
}

/** What a field is to a fill (F12, F13): how it is set, or why it is not. */
const FILL_FIELDS = Object.freeze([
  "text",
  "textarea",
  "select",
  "checkbox",
  "radio",
  "file",
  "editable",
  "hidden",
  "none",
]);
/** Why a field is sensitive, as the refusal names it (F6). */
const SECRETS: Record<string, string> = {
  password: "password",
  card: "payment card",
  code: "one-time-code",
};

/** A field now, as its frame's child sees it just before a fill. */
export type FillTarget = {
  /** Still in its document (F4). */
  alive: boolean;
  /** In its document but not rendered (agent-browser-parity behaviour 4). */
  hidden?: boolean;
  /** One of ELEMENT_KINDS. */
  kind?: string;
  /** One of FILL_FIELDS. */
  field?: string;
  type?: string;
  name?: string;
  caption?: string;
  autocomplete?: string;
  /** `password`, `card` or `code`: never filled (F6). */
  secret?: string;
  disabled?: boolean;
  readonly?: boolean;
  checked?: boolean;
  /** The value asked for parses for the field, or names an option. */
  accepts?: boolean;
  /**
   * A select that has no option for the value: the first AGENT_SELECT_OPTIONS options that can
   * be chosen, and how many more there are (agent-browser-parity behaviour 5).
   */
  options?: ElementOption[];
  more?: number;
  /** Where the field's form goes when submitted with its default button (F15). */
  submit?: ActSubmit;
};

/**
 * A child's account of a field before a fill, checked like any reply from a content process: a
 * fresh copy with only the known fields, or null when anything is wrong.
 */
export function parseFillTarget(value: unknown): FillTarget | null {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by the catch below: reading a property of null throws
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const v = value as Record<string, unknown>;
    if (typeof v.alive !== "boolean") return null;
    if (!v.alive) return { alive: false };
    if (!isOneOf(ELEMENT_KINDS, v.kind)) return null;
    if (!isOneOf(FILL_FIELDS, v.field)) return null;
    const out: Record<string, unknown> = { alive: true, kind: v.kind, field: v.field };
    for (const [key, max] of [
      ["type", ELEMENT_REPLY_CAPS.type],
      ["name", ELEMENT_REPLY_CAPS.name],
      ["caption", ELEMENT_REPLY_CAPS.caption],
      ["autocomplete", ELEMENT_REPLY_CAPS.autocomplete],
    ] satisfies [string, number][]) {
      if (v[key] === undefined) continue;
      if (!isText(v[key], max)) return null;
      out[key] = v[key];
    }
    if (v.secret !== undefined) {
      if (typeof v.secret !== "string" || !Object.hasOwn(SECRETS, v.secret)) return null;
      out.secret = v.secret;
    }
    for (const key of ["disabled", "hidden", "readonly", "checked", "accepts"]) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "boolean") return null;
      if (v[key] || key === "checked" || key === "accepts") out[key] = v[key];
    }
    if (v.options !== undefined) {
      if (!Array.isArray(v.options) || v.options.length > AGENT_SELECT_OPTIONS) return null;
      const options: ElementOption[] = [];
      for (const o of [...v.options]) {
        if (typeof o !== "object" || o === null) return null;
        const { value: ov, text: ot } = o as Record<string, unknown>;
        if (!isText(ov, ELEMENT_REPLY_CAPS.text) || !isText(ot, ELEMENT_REPLY_CAPS.text)) {
          return null;
        }
        options.push({ value: ov, text: ot });
      }
      out.options = options;
    }
    if (v.more !== undefined) {
      if (!Number.isSafeInteger(v.more) || (v.more as number) < 0) return null;
      out.more = v.more;
    }
    if (v.submit !== undefined) {
      // Stryker disable next-line StringLiteral: only the submit of this check is read, never its text
      const asClick = { alive: true, kind: v.kind, text: "", submit: v.submit };
      // Stryker disable next-line OptionalChaining: a null reading throws here, and the catch below returns null too
      const submit = parseActTarget(asClick)?.submit;
      if (!submit) return null;
      out.submit = submit;
    }
    return out as FillTarget;
  } catch {
    return null;
  }
}

/** Why an autocomplete field name makes a field sensitive (F6), or undefined. */
function secretOf(name: unknown): string | undefined {
  if (!isSensitiveAutocomplete(name)) return undefined;
  if (name === "one-time-code") return "code";
  return String(name).startsWith("cc-") ? "card" : "password";
}

/**
 * The secret a field holds, which a fill never sets (F6; security.md M27): its child's word,
 * else its autocomplete name, its type, or a rich text editor's name; undefined for none.
 */
export function fillSecret(t: FillTarget): string | undefined {
  return (
    t.secret ??
    secretOf(t.autocomplete) ??
    (t.type === "password" ? "password" : undefined) ??
    (t.field === "editable" ? editorSecretOf(t.caption) : undefined)
  );
}

/** @param s  an agent's value, shown in a refusal on one line */
const shownValue = (s: unknown) => cutTo(String(s).replace(/\s+/g, " "), AGENT_ELEMENTS.text);

/**
 * Why a fill of `t` with `value` is refused, before anything is asked (F6, F13; security.md
 * M27), or null when it may be asked. A field whose autocomplete name is sensitive is
 * sensitive, whatever the child says.
 */
export function fillRefusal(label: string, t: FillTarget, value: string | boolean): string | null {
  if (!t.alive) return labelRefusal(label, "gone");
  if (t.hidden) return labelRefusal(label, "hidden");
  const secret = fillSecret(t);
  if (secret) {
    const why = Object.hasOwn(SECRETS, secret) ? SECRETS[secret] : "sensitive";
    return `field "${label}" is a ${why} field; Vimma never fills it: ask the user to type it`;
  }
  switch (t.field) {
    case "file":
      return `field "${label}" is a file field; Vimma never fills it: ask the user to choose the file`;
    case "none":
      return `label "${label}" is a ${t.kind}, not a field: use vimma_activate`;
    case "hidden":
      return `field "${label}" is a hidden input; Vimma does not fill it: fill the fields the page shows`;
  }
  if (t.disabled) return `field "${label}" is disabled: ${ONCE_ENABLED}`;
  if (t.readonly) {
    return `field "${label}" is read-only: set it through the page's own control with vimma_activate`;
  }
  if (t.field === "checkbox") {
    return typeof value === "boolean"
      ? null
      : `field "${label}" is a checkbox: pass true or false as its value`;
  }
  if (t.field === "radio") {
    if (value === true) return null;
    return value === false
      ? `field "${label}" is a radio button, which a fill cannot unselect: fill another of its group with true`
      : `field "${label}" is a radio button: pass true as its value`;
  }
  if (typeof value !== "string") {
    return `field "${label}" takes text, not true or false: pass its value as a string`;
  }
  // A text area and a rich text editor take lines (P15).
  if (t.field !== "textarea" && t.field !== "editable" && value.includes("\n")) {
    return `field "${label}" is one line: pass a value without a line break`;
  }
  if (t.accepts === false) {
    return t.field === "select"
      ? selectRefusal(label, value, t)
      : `field "${label}" does not take "${shownValue(value)}" as a ${t.type ?? "value"}: pass a value in the field's own format`;
  }
  return null;
}

/**
 * A select's refusal of a value it has no option for (agent-browser-parity behaviour 5): its
 * options with their values and texts, so that the next call can name one without listing the
 * page again; at most AGENT_SELECT_OPTIONS of them, then how many more. The options are the
 * page's words, so they go inside the untrusted-content delimiters (security.md M7), each on one
 * line and cut as the element list cuts its texts, and the fixed next step follows them.
 */
function selectRefusal(label: string, value: string, t: FillTarget): string {
  const refused = `select "${label}" has no option with the value or text "${shownValue(value)}"`;
  if (!t.options) return `${refused}: call vimma_elements to see its options`;
  if (!t.options.length && !t.more) return `${refused}: ask the user, it has no option to choose`;
  const listed = t.options.map((o) => `"${pageWords(o.value)}" (${pageWords(o.text)})`);
  const more = t.more ? `, and ${t.more} more not shown` : "";
  // The options before the next step, which is Vimma's own and last (behaviour 2), so that an
  // option's words, a colon among them, can never be read as the step.
  return (
    `${refused}; it has these options\n${wrapUntrusted(listed.join(", "))}\neach as ` +
    `"value" (text)${more}: fill one of them by its value or text`
  );
}

/** @param s  a page's string, shown in a refusal on one line, as the element list shows it */
const pageWords = (s: string) => cutTo(shown(s).replace(/\s+/g, " ").trim(), AGENT_ELEMENTS.text);

/**
 * What a fill is, for `:mcp log` (F14, F28): each field's label, name and value in full (the
 * log is in memory only), and for a submit its method, destination and number of fields.
 */
export function fillDetail(
  fields: readonly { label: string; name: string; value: string | boolean }[],
  submit?: ActSubmit,
): string {
  const what = fields
    .map(({ label, name, value }) => {
      const shown =
        typeof value === "boolean" ? (value ? "checked" : "unchecked") : JSON.stringify(value);
      const who = line(name, AGENT_ELEMENTS.text);
      return `${label}${who ? ` ${who}` : ""} = ${shown}`;
    })
    .join(", ");
  if (!submit) return what;
  const { method, action, fields: n } = submit;
  return `${what} → ${method.toUpperCase()} ${action} (${n} field${n === 1 ? "" : "s"})`;
}

// ---------------------------------------------------------------------------------------------
// `vimma_press` (docs/specs/agent-browser-parity.md P16; security.md M108).

/**
 * The keys an agent may send to one labelled element, and no other: none types text and none
 * takes a modifier, because the widgets that react only to keys (Enter in a search or chat box,
 * Escape to close a layer, arrows in a list box, Space on a toggle, Tab to accept a suggestion)
 * need no more, and any key or chord would reach a page's shortcuts. `vimma-ctl`'s mcp/args.rs
 * holds the same list.
 */
export const PRESS_KEYS = Object.freeze([
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
] as const);
export type PressKey = (typeof PRESS_KEYS)[number];

/** Whether `v` is one of PRESS_KEYS, as written there: no other spelling and no chord. */
export const isPressKey = (v: unknown): v is PressKey => isOneOf(PRESS_KEYS, v);

type KeyFields = { key: string; code: string; keyCode: number };

/**
 * The fields of each key's `keydown` and `keyup`, as a US keyboard's press with no modifier
 * gives them, and of its `keypress` for the two keys Firefox sends one to a page for (Enter and
 * a printable key: Space). The events are the page's own, untrusted, so Firefox runs none of
 * their default actions: a Space types nothing and an arrow moves no caret (security.md M108).
 */
export const PRESS_KEY_EVENTS: Readonly<
  Record<PressKey, KeyFields & { keypress?: { keyCode: number; charCode: number } }>
> = Object.freeze({
  Enter: { key: "Enter", code: "Enter", keyCode: 13, keypress: { keyCode: 13, charCode: 0 } },
  Escape: { key: "Escape", code: "Escape", keyCode: 27 },
  Tab: { key: "Tab", code: "Tab", keyCode: 9 },
  Space: { key: " ", code: "Space", keyCode: 32, keypress: { keyCode: 0, charCode: 32 } },
  ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
});

/**
 * The element now, as its frame's child sees it just before a key: a click's account of it
 * (its kind, text, state and the field it is), with the secret it reaches (the element, the
 * control of the `<label>` it is in, or the rich text editor it is part of) and, for Enter in
 * a field that submits its form so, that submission in place of a click's.
 */
export type PressTarget = ActTarget & { secret?: "password" | "code" | "card" };

/**
 * A child's account of an element before a key, checked like any reply from a content process:
 * a fresh copy with only the known fields, or null when anything is wrong.
 */
export function parsePressTarget(value: unknown): PressTarget | null {
  const base = parseActTarget(value);
  if (!base?.alive) return base;
  const secret = (value as Record<string, unknown>).secret;
  if (secret === undefined) return base;
  if (typeof secret !== "string" || !Object.hasOwn(SECRETS, secret)) return null;
  return { ...base, secret: secret as PressTarget["secret"] };
}

/**
 * Why `key` to `t` is refused, before anything is asked (P16; security.md M108), or null when it
 * may be asked: never to a password, one-time-code, payment card or file field, nor to an element
 * the page removed, hid or disabled, and never `Enter` to an element in a link, which Firefox
 * follows on an Enter keypress even when the page dispatched it (Element::PostHandleEventForLinks)
 * and which `vimma_activate` checks as a link. Any other field, editor, button or link takes a
 * key, which types nothing.
 */
export function pressRefusal(label: string, t: PressTarget, key: PressKey): string | null {
  if (!t.alive) return labelRefusal(label, "gone");
  if (t.hidden) return labelRefusal(label, "hidden");
  const secret = t.secret ?? (t.type === "password" ? "password" : undefined);
  if (secret) {
    const why = Object.hasOwn(SECRETS, secret) ? SECRETS[secret] : "sensitive";
    return `field "${label}" is a ${why} field; Vimma never sends it keys: ask the user to type it`;
  }
  if (t.field === "file") {
    return `field "${label}" is a file field; Vimma never sends it keys: ask the user to choose the file`;
  }
  if (t.disabled) return `label "${label}" is disabled: ${ONCE_ENABLED}`;
  if (key === "Enter" && t.href !== undefined) {
    return `label "${label}" is in a link, which Enter would follow: click it with vimma_activate`;
  }
  return null;
}

/** What a key is, for `:mcp log` and its question: the key, then the element as a click's. */
export function pressDetail(label: string, key: PressKey, t: ActTarget): string {
  return `${key} on ${actDetail(label, t)}`;
}

/**
 * `vimma_screenshot` (F18, F19): the image is at most `width` pixels wide and `height` high, its
 * base64 at most `base64` characters, so the reply fits the protocol's 1 MiB line; a PNG that
 * does not fit is encoded as JPEG at each of `jpeg`'s qualities in turn.
 */
export const AGENT_SCREENSHOT = Object.freeze({
  width: 1280,
  height: 16384,
  base64: 700 * 1024,
  jpeg: Object.freeze([0.8, 0.6]),
});

/**
 * `vimma_screenshot`'s default image (issue #584): a model pays for a screenshot by its pixels,
 * and some clients by its base64 too, so unless `full` is asked the image is at most `width`
 * pixels wide, and the smaller of a PNG and a JPEG at `jpeg[0]` (a page of flat colours is
 * smaller as a PNG, a photo as a JPEG), else a JPEG at the next quality.
 */
export const AGENT_SCREENSHOT_SMALL = Object.freeze({
  width: 1024,
  jpeg: Object.freeze([0.75, 0.5]),
});

/**
 * How a screenshot is encoded (F19, issue #584): the smallest of `smallest` whose base64 fits,
 * else the first of `then` that fits.
 */
export function screenshotEncodings(full: boolean): {
  smallest: { type: string; quality?: number }[];
  then: { type: string; quality?: number }[];
} {
  const jpeg = (quality: number) => ({ type: "image/jpeg", quality });
  const png = { type: "image/png" };
  if (full) return { smallest: [png], then: AGENT_SCREENSHOT.jpeg.map(jpeg) };
  const [first, ...rest] = AGENT_SCREENSHOT_SMALL.jpeg;
  return { smallest: [png, jpeg(first!)], then: rest.map(jpeg) };
}

/**
 * The scale a viewport `width` by `height` CSS pixels is drawn at (F18): the device pixel ratio,
 * or less so the image is at most `maxWidth` (never more than AGENT_SCREENSHOT.width) pixels
 * wide and AGENT_SCREENSHOT.height high; null when there is nothing to draw. Without a height
 * only the width limits it.
 */
export function screenshotScale(
  width: number,
  dpr: number,
  height = 1,
  maxWidth: number = AGENT_SCREENSHOT.width,
): number | null {
  if (!(width > 0) || !(height > 0)) return null;
  const ratio = dpr > 0 ? dpr : 1;
  const wide = Math.min(maxWidth, AGENT_SCREENSHOT.width);
  return Math.min(ratio, wide / width, AGENT_SCREENSHOT.height / height);
}

/**
 * Where each label of an element list is drawn on a screenshot (F20): at its element's top left
 * corner (top-frame CSS pixels, scaled), kept inside the image; a label whose element is not on
 * the image is left out.
 * @param scale  positive: AgentShot passes screenshotScale times the zoom
 * @param size  the image's, in pixels
 */
export function screenshotLabels(
  labels: Map<string, { rect: { x: number; y: number; width: number; height: number } }>,
  scale: number,
  size: { width: number; height: number },
): { label: string; x: number; y: number }[] {
  const out = [];
  for (const [label, { rect }] of labels) {
    const x = rect.x * scale;
    const y = rect.y * scale;
    // The scale is positive, so an element ends left of or above the image exactly when it does
    // unscaled.
    const right = rect.x + rect.width;
    const bottom = rect.y + rect.height;
    if (right <= 0 || bottom <= 0 || x >= size.width || y >= size.height) continue;
    out.push({ label, x: Math.max(0, x), y: Math.max(0, y) });
  }
  return out;
}

/**
 * Where each label of the elements inside `container` is drawn on an image of it
 * (agent-browser-parity-2 behaviour 20, decision 24): the labels whose element's centre is
 * inside the container's box, the container's own left out, moved into the crop `area` and
 * placed as screenshotLabels places them.
 * @param container  the label asked for and its box, both from the list
 * @param area  the part of the viewport the image shows, in the same CSS pixels
 * @param scale  the image's pixels per CSS pixel
 * @param size  the image's, in pixels
 */
export function screenshotLabelsIn(
  labels: Map<string, { rect: { x: number; y: number; width: number; height: number } }>,
  container: { label: string; rect: { x: number; y: number; width: number; height: number } },
  area: { x: number; y: number },
  scale: number,
  size: { width: number; height: number },
): { label: string; x: number; y: number }[] {
  const c = container.rect;
  const inside = new Map<
    string,
    { rect: { x: number; y: number; width: number; height: number } }
  >();
  for (const [label, { rect }] of labels) {
    if (label === container.label) continue;
    const cx = rect.x + rect.width / 2;
    const cy = rect.y + rect.height / 2;
    if (!(cx >= c.x && cx < c.x + c.width && cy >= c.y && cy < c.y + c.height)) continue;
    inside.set(label, { rect: { ...rect, x: rect.x - area.x, y: rect.y - area.y } });
  }
  return screenshotLabels(inside, scale, size);
}

/**
 * `vimma_screenshot` with `label` (agent-browser-parity behaviour 9): the margin, in the top
 * frame's CSS pixels, around the element's box, so that the image shows what is next to it.
 */
export const AGENT_SCREENSHOT_CROP = Object.freeze({ margin: 16 });

/**
 * The part of the viewport an image of one element shows (behaviour 9): its box as its list gave
 * it, with `margin` on every side, its edges rounded outwards to whole pixels and cut to the
 * viewport, so that nothing off screen is drawn (F21 checks only what is on screen); null when
 * none of the box is on screen.
 * @param rect  the element's, in the top frame's CSS pixels
 * @param viewport  its size in the same pixels
 */
export function screenshotCrop(
  rect: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
  margin: number = AGENT_SCREENSHOT_CROP.margin,
): { x: number; y: number; width: number; height: number } | null {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  // Written so that NaN anywhere is "not on screen".
  const shown = right > 0 && bottom > 0 && rect.x < viewport.width && rect.y < viewport.height;
  if (!shown) return null;
  const x = Math.max(0, Math.floor(rect.x - margin));
  const y = Math.max(0, Math.floor(rect.y - margin));
  const width = Math.min(viewport.width, Math.ceil(right + margin)) - x;
  const height = Math.min(viewport.height, Math.ceil(bottom + margin)) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/**
 * The scale an image of one element is drawn at (behaviour 9): the part's own, as screenshotScale
 * gives it for the part's size in the chrome's pixels, so that a small element is drawn at the
 * device's pixels; but the whole viewport is drawn at that scale before it is cut, so never
 * more than keeps that drawing within AGENT_SCREENSHOT's largest image, width times height
 * pixels. Null when there is nothing to draw.
 * @param part  the part's size in the chrome's CSS pixels (the page's times its zoom)
 * @param viewport  the viewport's, in the same pixels
 */
export function screenshotCropScale(
  part: { width: number; height: number },
  viewport: { width: number; height: number },
  dpr: number,
  maxWidth: number,
): number | null {
  const fit = screenshotScale(part.width, dpr, part.height, maxWidth);
  const area = viewport.width * viewport.height;
  if (fit === null || !(area > 0)) return null;
  return Math.min(fit, Math.sqrt((AGENT_SCREENSHOT.width * AGENT_SCREENSHOT.height) / area));
}

// ---------------------------------------------------------------------------------------------
// `vimma_console` (F22-F24; security.md M30, M31).

/**
 * F24: at most `errors` errors and `requests` requests a reply, each message cut at `message`
 * and each URL or file at `url` characters, the two lists at most `bytes` of the reply line; at
 * most `log` failed requests and `log` requests that did not fail kept per agent tab (P18).
 */
export const AGENT_CONSOLE = Object.freeze({
  errors: 100,
  requests: 100,
  message: 1000,
  url: 512,
  log: 100,
  bytes: 512 * 1024,
  frames: 100,
});

/** Where an error entry comes from: a script error's category, or the page's own console call. */
/**
 * The levels of entry a read may ask for (agent-browser-parity behaviour 11): errors and warnings
 * by default, and the page's console.info and console.log calls when asked, which a page writes
 * far more of.
 */
export const CONSOLE_LEVELS = Object.freeze(["error", "warn", "info", "log"]);

/** What a read lists unless it asks for other levels. */
export const DEFAULT_CONSOLE_LEVELS = Object.freeze(["error", "warn"]);

export type ConsoleLevel = "error" | "warn" | "info" | "log";

/** CONSOLE_LEVELS, whose `includes` takes any value and tells one of its words. */
type LevelList = { includes(v: unknown): v is ConsoleLevel } & typeof CONSOLE_LEVELS;

/** Whether `v` is one of CONSOLE_LEVELS. */
export const isConsoleLevel = (v: unknown): v is ConsoleLevel =>
  (CONSOLE_LEVELS as LevelList).includes(v);

/** The most entries a read's `limit` may ask for. */
export const CONSOLE_LIMIT_MAX = 100;

export const CONSOLE_SOURCES = Object.freeze([
  "script",
  "console",
  "csp",
  "mixed-content",
  "cors",
  "network",
  "other",
]);

/** nsIScriptError's flags (dom/bindings/nsIScriptError.idl): error is 0, warning 1, info 8. */
const WARNING_FLAG = 0x1;
const INFO_FLAG = 0x8;

/**
 * An nsIScriptError's level (F22): `error` or `warn`, as WebDriver BiDi's ConsoleListener maps
 * its flags; null for info and anything that is no flag word, which the reply leaves out.
 */
export function scriptErrorLevel(flags: unknown): "error" | "warn" | null {
  // Number.isInteger refuses anything that is no number.
  if (!Number.isInteger(flags) || (flags as number) < 0) return null;
  const word = flags as number;
  if (word & WARNING_FLAG) return "warn";
  if (word & INFO_FLAG) return null;
  return "error";
}

/**
 * Where an nsIScriptError comes from, by Firefox's category for it (F22): a fixed word, so the
 * reply carries no category name of Firefox's that a later version might add.
 */
export function scriptErrorSource(category: unknown): (typeof CONSOLE_SOURCES)[number] {
  // Never coerced: an object's toString is the page's code.
  if (typeof category !== "string") return "other";
  if (/\bCSP\b/.test(category)) return "csp";
  if (/mixed content/i.test(category)) return "mixed-content";
  if (/\bCORS\b/.test(category)) return "cors";
  if (/javascript/i.test(category)) return "script";
  if (/\b(SSL|Security|HTTPS|SRI|Network|Cookie)/i.test(category)) return "network";
  return "other";
}

/**
 * Whether a console entry's script file is an add-on's, not the page's (F22; security.md M30):
 * an add-on's own file (`moz-extension:`, or a blob it made), or a name that is no URL at all,
 * which Firefox gives code an add-on injects as a string or runs in the page's world
 * ("sandbox eval code", "<anonymous code>"; toolkit/components/extensions/ExtensionContent.sys.mjs).
 * A page's script has a URL, evaluated code too ("https://… line 3 > eval"), and a blob's is
 * decided by the URL it was made under, so an opaque-origin page's `blob:null/…` stays the page's.
 * An empty name is kept: Firefox's own message about the page (a blocked request, a CSP report)
 * names no script.
 */
export function isExtensionScript(file: unknown): boolean {
  if (typeof file !== "string" || file === "") return false;
  const blob = /^blob:/i.test(file);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(blob ? file.slice(5) : file)?.[1]?.toLowerCase();
  if (blob) return scheme === "moz-extension";
  return !scheme || scheme === "moz-extension";
}

/**
 * Whether a script error (nsIScriptError) is an add-on's, not the page's (F22; security.md M30):
 * its file is an add-on's (isExtensionScript), Firefox's own code raised it, or it is a script
 * error that names no file and holds no thrown value. Firefox reports a content script's uncaught
 * errors and rejections under the page's window id but never hands them, or their value, to the
 * page's window (dom/script/ScriptSettings.cpp ReportException, dom/promise/Promise.cpp), while
 * the page's own carry their value; one with no script frame on the stack names no file.
 * Firefox's own report about the page (CSP, CORS) names no file either, and is kept.
 */
export function isExtensionError({
  file,
  category,
  hasException,
  fromChrome,
}: {
  file: unknown;
  category: unknown;
  hasException: unknown;
  fromChrome?: unknown;
}): boolean {
  if (fromChrome === true || isExtensionScript(file)) return true;
  return file === "" && hasException !== true && scriptErrorSource(category) === "script";
}

/**
 * A console call's arguments as one message (F23; security.md M30): strings as they are,
 * numbers, booleans, bigints, null and undefined as their text, and any other value only as its
 * type in brackets (`[object]`, `[function]`), read with `typeof`, so no getter, `toString` or
 * proxy trap of the page runs.
 */
export function consoleArgsText(args: unknown): string {
  if (!Array.isArray(args)) return "";
  // A page may log a string of any size, or any number of arguments: each is cut, and the
  // joining stops, once there is more than a message's worth (the caller cuts it to size).
  const room = 2 * AGENT_CONSOLE.message;
  let out = "";
  let cut = false;
  for (let i = 0; i < args.length && out.length < room; i++) {
    const v = args[i];
    const type = typeof v;
    let text: string;
    if (type === "string") {
      cut ||= (v as string).length > room;
      // Stryker disable next-line MethodExpression: the slice bounds only the memory held: the text is cut at room at the end all the same
      text = (v as string).slice(0, room);
    } else if (v === null) text = "null";
    else if (type === "number" || type === "boolean" || type === "bigint" || type === "undefined") {
      text = String(v);
    } else text = `[${type}]`;
    out = out ? `${out} ${text}` : text;
  }
  // A text cut here loses its last run of word characters (P9): it may be part of a secret.
  return out.length > room || cut ? dropCutTail(out.slice(0, room)) : out;
}

/**
 * Channel statuses that end a request without its failing (F22): a navigation's cancel, the first
 * leg of a redirect, and a load handed to a download.
 */
const NOT_FAILED = Object.freeze([
  "NS_BINDING_ABORTED",
  "NS_BINDING_REDIRECTED",
  "NS_BINDING_RETARGETED",
]);

/**
 * Whether a stopped request failed (F22): an HTTP status of 400 or above, or a channel error by
 * its name; null when it did not.
 * @param status  the response's HTTP status, 0 without a response
 * @param error  the channel's status name, null when it succeeded
 */
export function requestFailure(
  status: number,
  error: string | null,
): { status?: number; error?: string } | null {
  if (error && NOT_FAILED.includes(error)) return null;
  const bad = Number.isInteger(status) && status >= 400 && status <= 999;
  if (!bad && !error) return null;
  return { ...(bad ? { status } : {}), ...(error ? { error } : {}) };
}

/**
 * One error entry: its level and source, the message, the file, line and column it names, and
 * when it was logged (ms since the epoch).
 */
export type ConsoleEntry = {
  level: ConsoleLevel;
  source: (typeof CONSOLE_SOURCES)[number];
  message: string;
  file: string;
  line: number;
  column: number;
  time: number;
};

/**
 * One request: method, URL, status or error, Firefox's content type of the request, whether
 * Firefox made it as a preload (#1798), time. A preload is `<link rel=preload>` or the HTML
 * parser's speculative load of a resource the markup names; when it fails before its element
 * asks for it, the element requests the URL again, which is another entry without the mark.
 */
export type RequestEntry = {
  method: string;
  url: string;
  status?: number;
  error?: string;
  type: string;
  preload?: boolean;
  time: number;
};

/**
 * A tab's failed requests, oldest first, one entry per request, and each entry by the id of the
 * channel that made it.
 */
export type RequestLog = { entries: RequestEntry[]; channels: Map<number, RequestEntry> };

export function newRequestLog(): RequestLog {
  return { entries: [], channels: new Map() };
}

/**
 * Logs one stop of a failed request in its tab's log, one entry per channel: a channel Firefox
 * stops twice adds no second entry, and its entry takes the status or error it lacked; it keeps its
 * first time, so a read with `since` does not list it again.
 * A cancel that reaches a channel after it stopped runs the channel's abort path, which notifies
 * http-on-stop-request again (nsHttpChannel::CancelInternal, HttpBaseChannel::DoNotifyListener);
 * imagelib cancels an image that way when its 404 page does not decode. A request the page makes
 * again is another channel, and another entry. At most `max` entries are kept, the newest.
 * @param channel  the channel's id
 */
export function logFailedRequest(
  log: RequestLog,
  entry: RequestEntry,
  channel: number,
  max: number = AGENT_CONSOLE.log,
): void {
  const old = log.channels.get(channel);
  if (old) {
    const status = old.status ?? entry.status;
    const error = old.error ?? entry.error;
    // The key order of an entry logged by one stop, so the log reads alike whichever stop filled it.
    const merged = {
      method: old.method,
      url: old.url,
      ...(status === undefined ? {} : { status }),
      ...(error === undefined ? {} : { error }),
      type: old.type,
      ...(old.preload === true ? { preload: true } : {}),
      time: old.time,
    };
    log.entries[log.entries.indexOf(old)] = merged;
    log.channels.set(channel, merged);
    return;
  }
  log.entries.push(entry);
  log.channels.set(channel, entry);
  if (log.entries.length <= max) return;
  for (const gone of log.entries.splice(0, log.entries.length - max)) {
    for (const [id, e] of log.channels) if (e === gone) log.channels.delete(id);
  }
}

/**
 * A tab's requests as two logs (agent-browser-parity P18): `failed` (F22) and `ok`, the requests
 * that did not fail, each kept to its own last AGENT_CONSOLE.log entries, so that a page of many
 * successful requests never pushes its failures out of a plain read.
 */
export type RequestLogs = { failed: RequestLog; ok: RequestLog };

export function newRequestLogs(): RequestLogs {
  return { failed: newRequestLog(), ok: newRequestLog() };
}

/** Drops a channel's entry from a log. */
function forgetChannel(log: RequestLog, channel: number) {
  const entry = log.channels.get(channel);
  if (!entry) return;
  log.channels.delete(channel);
  const at = log.entries.indexOf(entry);
  if (at >= 0) log.entries.splice(at, 1);
}

/**
 * Logs one stop of a request in its tab's logs, one entry per channel across both (P18): a
 * failed stop as logFailedRequest does, taking the channel out of `ok` should it have stopped
 * well before (a cancel after the stop); a stop that did not fail in `ok`, unless the channel
 * already failed, keeping its first time.
 */
export function logRequestStop(
  logs: RequestLogs,
  entry: RequestEntry,
  channel: number,
  failed: boolean,
  max: number = AGENT_CONSOLE.log,
): void {
  if (failed) {
    forgetChannel(logs.ok, channel);
    logFailedRequest(logs.failed, entry, channel, max);
    return;
  }
  if (logs.failed.channels.has(channel)) return;
  // A second stop of the same channel fills what the first lacked, as a service worker's
  // interception does: Firefox redirects to its channel under the same id.
  logFailedRequest(logs.ok, entry, channel, max);
}

/** The status of a request that did not fail, when it has one (P18). */
export function succeededStatus(status: unknown): { status?: number } {
  return Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 999
    ? { status: status as number }
    : {};
}

/**
 * What a stop that did not fail lists beside its address (P18): its status, and the channel's
 * status name when it ended another way (cancelled, handed to a download), so the agent does not
 * take it for a success; null for a redirect's leg, which is not listed, since a cross-site hop
 * is hidden from the page's script and the target's own channel is listed anyway.
 */
export function unfailedFields(
  status: unknown,
  error: string | null,
): { status?: number; error?: string } | null {
  if (error === "NS_BINDING_REDIRECTED") return null;
  return { ...succeededStatus(status), ...(error ? { error } : {}) };
}

/**
 * The requests a read lists, newest first: the failed ones, and with `all` those that did not
 * fail too (P18). Each log is in the order its requests stopped, so a request of the same
 * millisecond as another comes before it when it stopped later; consoleLists' sort by time keeps
 * that order. Between the two logs, a tie lists the request that did not fail first.
 */
export function tabRequests(logs: RequestLogs, all: boolean): RequestEntry[] {
  const failed = [...logs.failed.entries].reverse();
  if (!all) return failed;
  return [...[...logs.ok.entries].reverse(), ...failed].sort((a, b) => b.time - a.time);
}

const isCountOf = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** CONSOLE_SOURCES, whose `includes` takes any value and tells one of its words. */
type SourceList = { includes(v: unknown): v is ConsoleEntry["source"] } & typeof CONSOLE_SOURCES;

/**
 * An error entry from a frame's child (F22), checked like any reply from a content process: the
 * level, the source and the numbers must be what the child may send, and the strings are cut.
 */
export function parseConsoleEntry(raw: unknown): ConsoleEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isConsoleLevel(r.level)) return null;
  if (!(CONSOLE_SOURCES as SourceList).includes(r.source)) return null;
  if (typeof r.message !== "string" || typeof r.file !== "string") return null;
  if (!isCountOf(r.line) || !isCountOf(r.column) || !isCountOf(r.time)) return null;
  return {
    level: r.level,
    source: r.source,
    // Redacted before it is cut (P9), so a secret the cut splits is hidden whole; redactCut
    // reads at most 4,000 code units of a content process's string of any size.
    message: redactCut(r.message, AGENT_CONSOLE.message),
    file: redactUrl(r.file, AGENT_CONSOLE.url),
    line: r.line,
    column: r.column,
    time: r.time,
  };
}

/**
 * The newest `max` error entries after `since` of the raw entries the frames and the parent's
 * console service gave (F24; agent-browser-parity P9): only entries with a valid time are
 * considered, and of those only the newest 2 × `max` are checked and redacted (parseConsoleEntry),
 * so a page of many frames that log without end costs the parent at most that many redactions.
 * Only the `levels` asked are kept: a child's answer is checked, never trusted. A message both a
 * child and the parent hold is listed once, the newest. `left` counts the frames' entries
 * (`raws`) after `since` that are not listed: those not checked, and those checked, valid and not
 * a repeat. The parent's own (`parents`) choose with them but are not counted as left out, since
 * a frame counts what it left out itself and the parent holds copies of a frame's script errors.
 */
export function newestConsoleEntries(
  raws: readonly unknown[],
  since: number,
  max: number,
  levels: readonly string[] = CONSOLE_LEVELS,
  // Stryker disable next-line ArrayDeclaration: any entry that is no object is dropped before it is read or counted
  parents: readonly unknown[] = [],
): { entries: ConsoleEntry[]; left: number } {
  const own = new Set(parents);
  const after = [...raws, ...parents]
    .filter((r): r is { time: number; level: unknown } => {
      if (!r || typeof r !== "object") return false;
      const { time, level } = r as { time?: unknown; level?: unknown };
      return isCountOf(time) && time > since && levels.includes(level as string);
    })
    .sort((a, b) => b.time - a.time);
  const checked = after.slice(0, 2 * max);
  const seen = new Set<string>();
  const unique: ConsoleEntry[] = [];
  const uniqueRaws: unknown[] = [];
  for (const raw of checked) {
    const entry = parseConsoleEntry(raw);
    if (!entry) continue;
    const key = JSON.stringify(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(entry);
    uniqueRaws.push(raw);
  }
  const entries = unique.slice(0, max);
  const listed = new Set(entries);
  const counted = (list: readonly { time: number }[]) => list.filter((r) => !own.has(r));
  const left =
    counted(after).length -
    counted(checked).length +
    unique.filter((e, i) => !listed.has(e) && !own.has(uniqueRaws[i])).length;
  return { entries, left };
}

/**
 * A frame's entries as it answers them (F24): only those after `since`, newest first, at most
 * `max`, so that no frame sends more than one reply's worth to the parent.
 */
export function newestEntries<T extends { time: number }>(
  entries: readonly T[],
  since: number,
  max: number,
): T[] {
  return entries
    .filter((e) => e.time > since)
    .sort((a, b) => b.time - a.time)
    .slice(0, max);
}

/** What an error entry's line shows, every string redacted (P9). */
const errorFields = (e: ConsoleEntry) => ({
  level: e.level,
  source: e.source,
  message: valueText(redactCut(e.message, AGENT_CONSOLE.message), AGENT_CONSOLE.message),
  file: redactUrl(e.file, AGENT_CONSOLE.url),
  line: e.line,
  column: e.column,
  time: e.time,
});

/** What a request entry's line shows, its address redacted (P9). */
const requestFields = (r: RequestEntry) => ({
  method: line(r.method, 16),
  url: redactUrl(r.url, AGENT_CONSOLE.url),
  // JSON.stringify leaves out an undefined status.
  status: r.status,
  ...(r.error !== undefined ? { error: line(r.error, 64) } : {}),
  type: line(r.type, 32),
  ...(r.preload === true ? { preload: true } : {}),
  time: r.time,
});

/**
 * Whether a line's fields hold every word of `wanted` (behaviour 11), NFKC and case-folded, in
 * what the line shows, its time left out: the redacted text, so a pattern cannot tell whether a
 * hidden value holds its words.
 */
const holds = (fields: Record<string, unknown>, wanted: readonly string[]) => {
  if (!wanted.length) return true;
  const hay = Object.entries(fields)
    .filter(([k, v]) => k !== "time" && v !== undefined)
    .map(([, v]) => String(v))
    .join("\n")
    .normalize("NFKC")
    .toLowerCase();
  return wanted.every((w) => hay.includes(w));
};

/** A read's filters (behaviour 11): the words its entries must hold, how many, which levels. */
export type ConsoleFilters = {
  pattern?: string;
  limit?: number;
  levels?: readonly string[];
  /** `"all"` adds the requests that did not fail (P18). */
  requests?: "all";
};

/**
 * The two lists of a reply (F22, F24; behaviour 11; security.md M31, M99): the entries newer than
 * `since` of the asked levels (DEFAULT_CONSOLE_LEVELS unless `levels`) that hold every word of
 * `pattern`, newest first, at most AGENT_CONSOLE.errors and AGENT_CONSOLE.requests, and at most
 * `limit` of the two together, one JSON object a line with every string redacted (P9); past
 * `maxBytes` of the two JSON-encoded texts together the oldest entries of either are left out.
 * Every entry left out that matched is counted in `dropped`. The browser wraps each text in the
 * untrusted-content delimiters.
 */
export function consoleLists(
  errors: readonly ConsoleEntry[],
  requests: readonly RequestEntry[],
  since: number,
  maxBytes: number,
  { pattern, limit, levels = DEFAULT_CONSOLE_LEVELS }: ConsoleFilters = {},
): { errors: string; requests: string; dropped: number } {
  const newest = (a: { time: number }, b: { time: number }) => b.time - a.time;
  const wanted = pattern === undefined ? [] : words(pattern);
  const asked = new Set(levels);
  const e = errors
    .filter((x) => x.time > since && asked.has(x.level))
    .map((x) => ({ time: x.time, fields: errorFields(x) }))
    .filter((x) => holds(x.fields, wanted))
    .sort(newest);
  const r = requests
    .filter((x) => x.time > since)
    .map((x) => ({ time: x.time, fields: requestFields(x) }))
    .filter((x) => holds(x.fields, wanted))
    .sort(newest);
  const total = e.length + r.length;
  const shownE = e
    .slice(0, AGENT_CONSOLE.errors)
    .map((x) => ({ time: x.time, text: jsonLine(x.fields), e: true }));
  const shownR = r
    .slice(0, AGENT_CONSOLE.requests)
    .map((x) => ({ time: x.time, text: jsonLine(x.fields), e: false }));
  const most = limit === undefined ? Infinity : limit;
  const encoder = new TextEncoder();
  // Each line counts with its \n (2 bytes in JSON); newest first across both lists.
  let bytes = 4;
  const outE: string[] = [];
  const outR: string[] = [];
  for (const x of [...shownE, ...shownR].sort(newest)) {
    if (outE.length + outR.length >= most) break;
    const cost = encoder.encode(JSON.stringify(x.text)).length - 2 + 2;
    if (bytes + cost > maxBytes) break;
    bytes += cost;
    (x.e ? outE : outR).push(x.text);
  }
  return {
    errors: outE.join("\n"),
    requests: outR.join("\n"),
    dropped: total - outE.length - outR.length,
  };
}
