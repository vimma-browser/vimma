/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Agents acting on a page of the agent workspace (docs/specs/mcp-forms.md). Pure: the element
 * list `vimma_elements` returns (F2-F7; security.md M25, M31), with its labels and caps, and what
 * `vimma_activate` will click (F8-F10, F15; M26, M28, M29). The browser collects the elements
 * (ctl/AgentAct.sys.mjs) and wraps the list in the untrusted-content delimiters; every string in
 * it is the page's.
 */

import { AGENT_LINKS, agentUrl, cutTo, labelAgentLinks, shown } from "./agent-keys.mjs";
import { DEFAULT_HINT_CHARS } from "../page/hints.mjs";
import { ELEMENT_KINDS, ELEMENT_REPLY_CAPS, isSensitiveAutocomplete } from "./agent-element.mjs";

// The console read's URLs go through the same stripper as every other URL the agent sees.
export { agentUrl };

export {
  ELEMENT_KINDS,
  isSensitiveAutocomplete,
  isSubmitControl,
  parseAgentElement,
  parseAgentForms,
} from "./agent-element.mjs";

/** @import { AgentElementInfo } from "./agent-element.mjs" */

/**
 * F5: at most `max` targets a list, each text and caption cut at `text`, each value at `value`,
 * each href at `href` characters, at most `options` options a select and `forms` forms a list,
 * at most `bytes` of the reply line. Labels last while their page and element do
 * (`labelsCurrent`); a screenshot draws them (F20) only for `drawMs`, because their rects are
 * those of the list and a page that updates in place moves its elements without a navigation.
 */
export const AGENT_ELEMENTS = Object.freeze({
  max: AGENT_LINKS.max,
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
 * two forms apart across frames).
 * @typedef {{ rect: { x: number, y: number, width: number, height: number }, href?: string,
 *   site?: string, info: AgentElementInfo, frame?: string,
 *   form?: { key: string, method: string, action: string } }} AgentElementTarget
 */

/**
 * The elements with their labels (F5): in reading order, at most AGENT_ELEMENTS.max, labelled
 * over the default hint characters as `f`'s links are; the rest dropped and counted.
 * @template {{ rect: { x: number, y: number, width: number, height: number } }} T
 * @param {readonly T[]} targets
 * @returns {{ elements: { label: string, target: T }[], dropped: number }}
 */
export function labelAgentElements(targets) {
  const { links, dropped } = labelAgentLinks(targets);
  return { elements: links, dropped };
}

/** @param {unknown} s @param {number} max  one line, shown as the list shows page text */
const line = (s, max) =>
  cutTo(
    shown(String(s ?? ""))
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

/** @param {unknown} s @param {number} max  a value: its line breaks kept as \n in JSON */
const valueText = (s, max) => cutTo(shown(String(s ?? "")), max);

/**
 * One line of the list: no page `<` appears literally, so no page string can spell a delimiter
 * in any escaping, and line and paragraph separators, which JSON.stringify leaves raw, are
 * escaped too, so a value cannot look like a line of its own (security.md M31). JSON.parse reads
 * them back as they were.
 * @param {unknown} o
 */
const jsonLine = (o) =>
  JSON.stringify(o)
    .replaceAll("<", "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");

/**
 * One element's JSON object, keys in a fixed order: the label, kind and text; for a link its
 * href, or without `hrefs` the site it leaves for (lean-page-reading Design 12); the frame of
 * another site; a field's details; its state; its form's number.
 * @param {string} label @param {AgentElementTarget} t @param {number | undefined} form
 * @param {boolean} hrefs
 */
function elementObject(label, t, form, hrefs) {
  const i = t.info;
  const max = AGENT_ELEMENTS;
  /** @type {Record<string, unknown>} */
  const o = { label, kind: i.kind, text: line(i.text, max.text) };
  if (t.href && hrefs) o.href = agentUrl(t.href, max.href);
  else if (t.href && t.site) o.site = line(t.site, 253);
  if (t.frame) o.frame = line(t.frame, 253);
  if (i.type !== undefined) o.type = line(i.type, 32);
  if (i.name !== undefined) o.name = line(i.name, max.text);
  if (i.autocomplete !== undefined) o.autocomplete = line(i.autocomplete, 64);
  if (i.caption) o.caption = line(i.caption, max.text);
  for (const key of /** @type {const} */ (["required", "disabled", "readonly"])) {
    if (i[key]) o[key] = true;
  }
  // JSON.stringify leaves out a key whose value is undefined: no `checked` or `form` is written
  // when there is none.
  o.checked = i.checked;
  if (i.sensitive) {
    // F6: never a value or which option is chosen.
    o.sensitive = true;
  } else if (i.value !== undefined) {
    o.value = valueText(i.value, max.value);
  }
  if (i.options) {
    o.options = i.options
      .slice(0, max.options)
      .map((op) => ({ value: line(op.value, max.text), text: line(op.text, max.text) }));
  }
  if (!i.sensitive && i.selected !== undefined) o.selected = line(i.selected, max.text);
  o.form = form;
  return o;
}

/**
 * The words of a `query`: NFKC, case-folded, split on white space (builtin-agent B2).
 * @param {string} s
 */
const words = (s) => s.normalize("NFKC").toLowerCase().match(/\S+/g) ?? [];

/**
 * The elements a list's filters keep (builtin-agent B2, agent-speed Behaviour 4): with `kinds`,
 * those of these kinds; with `query`, those whose label, text, caption or name holds every word
 * of it, NFKC and case-folded, as the list writes them (cut at AGENT_ELEMENTS.text). A value is
 * never matched, so a query cannot probe a field's contents, sensitive or not. Labels are those of the whole page: a filter only leaves lines out.
 * @template {{ label: string, target: { info: AgentElementInfo } }} E
 * @param {readonly E[]} elements @param {{ query?: string, kinds?: readonly string[] }} filters
 * @returns {E[]}
 */
export function filterAgentElements(elements, { query, kinds }) {
  const wanted = query === undefined ? [] : words(query);
  const of = kinds === undefined ? null : new Set(kinds);
  return elements.filter(({ label, target: { info } }) => {
    if (of && !of.has(info.kind)) return false;
    // Stryker disable next-line ConditionalExpression: a shortcut only: every() of no words is true too
    if (!wanted.length) return true;
    // What the list writes of them, cut and cleaned as `line` does: a query probes nothing the
    // list does not show.
    const max = AGENT_ELEMENTS.text;
    const hay = [label, line(info.text, max), line(info.caption, max), line(info.name, max)]
      .join("\n")
      .toLowerCase();
    return wanted.every((w) => hay.includes(w));
  });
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
 * @template {{ label: string, target: AgentElementTarget }} E
 * @param {readonly E[]} elements
 * @param {number} maxBytes
 * @param {ReadonlySet<string>} [seen]
 * @param {{ hrefs?: boolean }} [options]
 * @returns {{ text: string, omitted: number, repeated: string[], given: E[], lines: string[] }}
 */
export function agentElementList(elements, maxBytes, seen, { hrefs = true } = {}) {
  const encoder = new TextEncoder();
  /** The cost of one more line in the JSON string, with its \n. @param {string} s */
  const cost = (s) => encoder.encode(JSON.stringify(s)).length - 2 + 2;
  /** @type {Map<string, { key: string, n: number, line: string }>} */
  const forms = new Map();
  /** @type {string[]} the lines written */
  const shownLines = [];
  /** @type {string[]} */
  const repeated = [];
  /** @type {E[]} */
  const given = [];
  /** @type {string[]} */
  const lines = [];
  // Each line counts with a \n (2 bytes in JSON); the string's quotes take the first one's place.
  let bytes = 0;
  for (const element of elements) {
    const { label, target } = element;
    const f = target.form;
    let form = f ? forms.get(f.key) : undefined;
    /** @type {{ key: string, n: number, line: string } | null} a form this element names first */
    let fresh = null;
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

  constructor() {
    /** @type {Map<string | number, Map<string, Set<string>>>} */
    this.byConn = new Map();
  }

  /** @param {string | number} conn @param {string} site */
  get(conn, site) {
    return this.byConn.get(conn)?.get(site);
  }

  /** @param {string | number} conn @param {string} site @param {Iterable<string>} lines */
  set(conn, site, lines) {
    let sites = this.byConn.get(conn);
    if (!sites) this.byConn.set(conn, (sites = new Map()));
    // Most recent last, so the first is the one to let go.
    sites.delete(site);
    sites.set(site, new Set(lines));
    while (sites.size > ListedSites.max)
      sites.delete(/** @type {string} */ (sites.keys().next().value));
  }

  /** @param {string | number} conn */
  forget(conn) {
    this.byConn.delete(conn);
  }
}

// ---------------------------------------------------------------------------------------------
// `vimma_activate` (F8-F11, F15).

/**
 * Whether `label` can name an element of a list (F3): 1 to AGENT_LINKS.label of the default hint
 * characters, as the lists are labelled.
 * @param {unknown} label
 */
export function isAgentLabel(label) {
  if (typeof label !== "string" || !label || label.length > AGENT_LINKS.label) return false;
  return [...label].every((c) => DEFAULT_HINT_CHARS.includes(c));
}

/** What a click would reach that it refuses (F9): a text-like field, a select, an editable root
 * or a file field, the element itself or the control of the `<label>` it is in. */
const ACT_FIELDS = Object.freeze(["text", "select", "editable", "file"]);
/** Form methods a submission can have. */
const SUBMIT_METHODS = Object.freeze(["get", "post"]);

/**
 * @typedef {{ method: string, action: string, fields: number }} ActSubmit
 * @typedef {object} ActTarget  the element now, as its frame's child sees it just before a click
 * @property {boolean} alive  still in its document (F4)
 * @property {string} [kind]  one of ELEMENT_KINDS
 * @property {string} [text]
 * @property {string} [type]
 * @property {boolean} [disabled]
 * @property {string} [field]  one of ACT_FIELDS: what the click would reach that it refuses
 * @property {string} [href]  the link the click would follow, resolved
 * @property {ActSubmit} [submit]  the form a click would submit (F15)
 */

/** @param {unknown} v @param {number} max */
const isText = (v, max) => typeof v === "string" && v.length <= max;

/**
 * Whether `v` is one of `words`: `includes` compares without coercion, so anything that is no
 * string is refused without a `typeof` check of its own.
 * @param {readonly string[]} words @param {unknown} v
 * @returns {v is string}
 */
const isOneOf = (words, v) => /** @type {readonly unknown[]} */ (words).includes(v);

/**
 * A child's account of an element before a click, checked like any reply from a content
 * process: a fresh copy with only the known fields, or null when anything is wrong.
 * @param {unknown} value
 * @returns {ActTarget | null}
 */
export function parseActTarget(value) {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by the catch below: reading a property of null throws
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const v = /** @type {Record<string, unknown>} */ (value);
    if (typeof v.alive !== "boolean") return null;
    if (!v.alive) return { alive: false };
    if (!isOneOf(ELEMENT_KINDS, v.kind)) return null;
    if (!isText(v.text, ELEMENT_REPLY_CAPS.text)) return null;
    /** @type {ActTarget} */
    const out = { alive: true, kind: v.kind, text: /** @type {string} */ (v.text) };
    if (v.type !== undefined) {
      if (!isText(v.type, ELEMENT_REPLY_CAPS.type)) return null;
      out.type = /** @type {string} */ (v.type);
    }
    if (v.disabled !== undefined) {
      if (typeof v.disabled !== "boolean") return null;
      if (v.disabled) out.disabled = true;
    }
    if (v.field !== undefined) {
      if (!isOneOf(ACT_FIELDS, v.field)) return null;
      out.field = v.field;
    }
    if (v.href !== undefined) {
      if (!isText(v.href, ELEMENT_REPLY_CAPS.action)) return null;
      out.href = /** @type {string} */ (v.href);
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
      const { method, action, fields } = /** @type {Record<string, unknown>} */ (f);
      if (!isOneOf(SUBMIT_METHODS, method)) return null;
      if (!isText(action, ELEMENT_REPLY_CAPS.action)) return null;
      if (!Number.isSafeInteger(fields) || /** @type {number} */ (fields) < 0) return null;
      out.submit = {
        method,
        action: /** @type {string} */ (action),
        fields: /** @type {number} */ (fields),
      };
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Why a click on `t` is refused, before anything is asked (F4, F9, F10; security.md M29), or
 * null when it may be asked. `crossSite`: its link goes to another site than the tab's, which
 * the parent decides by registrable domain (mcp-drive D18); `otherScheme`: its link is neither
 * http, https nor `javascript:` (a mail or app link would leave the agent workspace).
 * @param {string} label @param {ActTarget} t
 * @param {{ crossSite: boolean, otherScheme?: boolean }} where
 * @returns {string | null}
 */
export function actRefusal(label, t, { crossSite, otherScheme = false }) {
  if (!t.alive) return "that element is gone: call vimma_elements again";
  if (t.field === "file") {
    return `label "${label}" is a file field; Vimma never clicks it: ask the user to choose the file`;
  }
  if (t.field === "select") return `label "${label}" is a select: use vimma_fill`;
  if (t.field) return `label "${label}" is a field: use vimma_fill`;
  if (t.disabled) return `label "${label}" is disabled`;
  if (otherScheme) return "that link does not go to a web page; Vimma does not click it";
  if (crossSite) return "that link goes to another site: follow it with vimma_keys";
  return null;
}

/**
 * What a click is, for `:mcp log` and its question (F28): the label, the kind and the text, and
 * for a submit its method, destination and number of fields.
 * @param {string} label @param {ActTarget} t
 */
export function actDetail(label, t) {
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
export const FILL_INVISIBLE = Object.freeze(
  /** @type {[number, number][]} */ ([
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
  ]),
);

/** Whether `s` holds a character of FILL_INVISIBLE. @param {string} s */
export function hasInvisible(s) {
  for (const c of s) {
    const n = /** @type {number} */ (c.codePointAt(0));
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
const SECRETS = /** @type {Record<string, string>} */ ({
  password: "password",
  card: "payment card",
  code: "one-time-code",
});

/**
 * @typedef {object} FillTarget  a field now, as its frame's child sees it just before a fill
 * @property {boolean} alive  still in its document (F4)
 * @property {string} [kind]  one of ELEMENT_KINDS
 * @property {string} [field]  one of FILL_FIELDS
 * @property {string} [type]
 * @property {string} [name]
 * @property {string} [caption]
 * @property {string} [autocomplete]
 * @property {string} [secret]  `password`, `card` or `code`: never filled (F6)
 * @property {boolean} [disabled]
 * @property {boolean} [readonly]
 * @property {boolean} [checked]
 * @property {boolean} [accepts]  the value asked for parses for the field, or names an option
 * @property {ActSubmit} [submit]  where the field's form goes when submitted with its default
 *   button (F15)
 */

/**
 * A child's account of a field before a fill, checked like any reply from a content process: a
 * fresh copy with only the known fields, or null when anything is wrong.
 * @param {unknown} value
 * @returns {FillTarget | null}
 */
export function parseFillTarget(value) {
  try {
    if (
      typeof value !== "object" ||
      // Stryker disable next-line ConditionalExpression: defence in depth, also enforced by the catch below: reading a property of null throws
      value === null ||
      Array.isArray(value)
    ) {
      return null;
    }
    const v = /** @type {Record<string, unknown>} */ (value);
    if (typeof v.alive !== "boolean") return null;
    if (!v.alive) return { alive: false };
    if (!isOneOf(ELEMENT_KINDS, v.kind)) return null;
    if (!isOneOf(FILL_FIELDS, v.field)) return null;
    /** @type {Record<string, unknown>} */
    const out = { alive: true, kind: v.kind, field: v.field };
    for (const [key, max] of /** @type {const} */ ([
      ["type", ELEMENT_REPLY_CAPS.type],
      ["name", ELEMENT_REPLY_CAPS.name],
      ["caption", ELEMENT_REPLY_CAPS.caption],
      ["autocomplete", ELEMENT_REPLY_CAPS.autocomplete],
    ])) {
      if (v[key] === undefined) continue;
      if (!isText(v[key], max)) return null;
      out[key] = v[key];
    }
    if (v.secret !== undefined) {
      if (typeof v.secret !== "string" || !Object.hasOwn(SECRETS, v.secret)) return null;
      out.secret = v.secret;
    }
    for (const key of ["disabled", "readonly", "checked", "accepts"]) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "boolean") return null;
      if (v[key] || key === "checked" || key === "accepts") out[key] = v[key];
    }
    if (v.submit !== undefined) {
      // Stryker disable next-line StringLiteral: only the submit of this check is read, never its text
      const asClick = { alive: true, kind: v.kind, text: "", submit: v.submit };
      // Stryker disable next-line OptionalChaining: a null reading throws here, and the catch below returns null too
      const submit = parseActTarget(asClick)?.submit;
      if (!submit) return null;
      out.submit = submit;
    }
    return /** @type {FillTarget} */ (out);
  } catch {
    return null;
  }
}

/** Why an autocomplete field name makes a field sensitive (F6), or undefined. @param {unknown} name */
function secretOf(name) {
  if (!isSensitiveAutocomplete(name)) return undefined;
  if (name === "one-time-code") return "code";
  return String(name).startsWith("cc-") ? "card" : "password";
}

/** @param {unknown} s  an agent's value, shown in a refusal on one line */
const shownValue = (s) => cutTo(String(s).replace(/\s+/g, " "), AGENT_ELEMENTS.text);

/**
 * Why a fill of `t` with `value` is refused, before anything is asked (F6, F13; security.md
 * M27), or null when it may be asked. A field whose autocomplete name is sensitive is
 * sensitive, whatever the child says.
 * @param {string} label @param {FillTarget} t @param {string | boolean} value
 * @returns {string | null}
 */
export function fillRefusal(label, t, value) {
  if (!t.alive) return "that element is gone: call vimma_elements again";
  const secret =
    t.secret ?? secretOf(t.autocomplete) ?? (t.type === "password" ? "password" : undefined);
  if (secret) {
    const why = Object.hasOwn(SECRETS, secret) ? SECRETS[secret] : "sensitive";
    return `field "${label}" is a ${why} field; Vimma never fills it: ask the user to type it`;
  }
  switch (t.field) {
    case "file":
      return `field "${label}" is a file field; Vimma never fills it: ask the user to choose the file`;
    case "editable":
      return `label "${label}" is a rich text editor; Vimma does not fill those`;
    case "none":
      return `label "${label}" is a ${t.kind}, not a field: use vimma_activate`;
    case "hidden":
      return `field "${label}" is hidden`;
  }
  if (t.disabled) return `field "${label}" is disabled`;
  if (t.readonly) return `field "${label}" is read-only`;
  if (t.field === "checkbox") {
    return typeof value === "boolean"
      ? null
      : `field "${label}" is a checkbox: its value is true or false`;
  }
  if (t.field === "radio") {
    if (value === true) return null;
    return value === false
      ? `field "${label}" is a radio button: to unselect it, fill another of its group with true`
      : `field "${label}" is a radio button: its value is true`;
  }
  if (typeof value !== "string") return `field "${label}" takes text, not true or false`;
  if (t.field !== "textarea" && value.includes("\n")) {
    return `field "${label}" is one line: its value must not contain a line break`;
  }
  if (t.accepts === false) {
    return t.field === "select"
      ? `select "${label}" has no option with the value or text "${shownValue(value)}"`
      : `field "${label}" does not take "${shownValue(value)}" as a ${t.type ?? "value"}`;
  }
  return null;
}

/**
 * What a fill is, for `:mcp log` (F14, F28): each field's label, name and value in full (the
 * log is in memory only), and for a submit its method, destination and number of fields.
 * @param {readonly { label: string, name: string, value: string | boolean }[]} fields
 * @param {ActSubmit} [submit]
 */
export function fillDetail(fields, submit) {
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
 * @param {boolean} full
 * @returns {{ smallest: { type: string, quality?: number }[],
 *   then: { type: string, quality?: number }[] }}
 */
export function screenshotEncodings(full) {
  const jpeg = (/** @type {number} */ quality) => ({ type: "image/jpeg", quality });
  const png = { type: "image/png" };
  if (full) return { smallest: [png], then: AGENT_SCREENSHOT.jpeg.map(jpeg) };
  const [first, ...rest] = AGENT_SCREENSHOT_SMALL.jpeg;
  return { smallest: [png, jpeg(/** @type {number} */ (first))], then: rest.map(jpeg) };
}

/**
 * The scale a viewport `width` by `height` CSS pixels is drawn at (F18): the device pixel ratio,
 * or less so the image is at most `maxWidth` (never more than AGENT_SCREENSHOT.width) pixels
 * wide and AGENT_SCREENSHOT.height high; null when there is nothing to draw. Without a height
 * only the width limits it.
 * @param {number} width @param {number} dpr @param {number} [height]
 * @param {number} [maxWidth]
 * @returns {number | null}
 */
export function screenshotScale(width, dpr, height = 1, maxWidth = AGENT_SCREENSHOT.width) {
  if (!(width > 0) || !(height > 0)) return null;
  const ratio = dpr > 0 ? dpr : 1;
  const wide = Math.min(maxWidth, AGENT_SCREENSHOT.width);
  return Math.min(ratio, wide / width, AGENT_SCREENSHOT.height / height);
}

/**
 * Where each label of an element list is drawn on a screenshot (F20): at its element's top left
 * corner (top-frame CSS pixels, scaled), kept inside the image; a label whose element is not on
 * the image is left out.
 * @param {Map<string, { rect: { x: number, y: number, width: number, height: number } }>} labels
 * @param {number} scale  positive: AgentShot passes screenshotScale times the zoom
 * @param {{ width: number, height: number }} size  the image's, in pixels
 * @returns {{ label: string, x: number, y: number }[]}
 */
export function screenshotLabels(labels, scale, size) {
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

// ---------------------------------------------------------------------------------------------
// `vimma_console` (F22-F24; security.md M30, M31).

/**
 * F24: at most `errors` errors and `requests` failed requests a reply, each message cut at
 * `message` and each URL or file at `url` characters, the two lists at most `bytes` of the
 * reply line; at most `log` failed requests kept per agent tab.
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
 * @param {unknown} flags
 * @returns {"error" | "warn" | null}
 */
export function scriptErrorLevel(flags) {
  // Number.isInteger refuses anything that is no number.
  if (!Number.isInteger(flags) || /** @type {number} */ (flags) < 0) return null;
  const word = /** @type {number} */ (flags);
  if (word & WARNING_FLAG) return "warn";
  if (word & INFO_FLAG) return null;
  return "error";
}

/**
 * Where an nsIScriptError comes from, by Firefox's category for it (F22): a fixed word, so the
 * reply carries no category name of Firefox's that a later version might add.
 * @param {unknown} category
 * @returns {typeof CONSOLE_SOURCES[number]}
 */
export function scriptErrorSource(category) {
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
 * @param {unknown} file
 */
export function isExtensionScript(file) {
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
 * @param {{ file: unknown, category: unknown, hasException: unknown, fromChrome?: unknown }} m
 */
export function isExtensionError({ file, category, hasException, fromChrome }) {
  if (fromChrome === true || isExtensionScript(file)) return true;
  return file === "" && hasException !== true && scriptErrorSource(category) === "script";
}

/**
 * A console call's arguments as one message (F23; security.md M30): strings as they are,
 * numbers, booleans, bigints, null and undefined as their text, and any other value only as its
 * type in brackets (`[object]`, `[function]`), read with `typeof`, so no getter, `toString` or
 * proxy trap of the page runs.
 * @param {unknown} args
 */
export function consoleArgsText(args) {
  if (!Array.isArray(args)) return "";
  // A page may log a string of any size, or any number of arguments: each is cut, and the
  // joining stops, once there is more than a message's worth (the caller cuts it to size).
  const room = 2 * AGENT_CONSOLE.message;
  let out = "";
  for (let i = 0; i < args.length && out.length < room; i++) {
    const v = args[i];
    const type = typeof v;
    /** @type {string} */
    let text;
    // Stryker disable next-line MethodExpression: bounds the work only; the joined text is cut to room below
    if (type === "string") text = /** @type {string} */ (v).slice(0, room);
    else if (v === null) text = "null";
    else if (type === "number" || type === "boolean" || type === "bigint" || type === "undefined") {
      text = String(v);
    } else text = `[${type}]`;
    out = out ? `${out} ${text}` : text;
  }
  return out.slice(0, room);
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
 * @param {number} status  the response's HTTP status, 0 without a response
 * @param {string | null} error  the channel's status name, null when it succeeded
 * @returns {{ status?: number, error?: string } | null}
 */
export function requestFailure(status, error) {
  if (error && NOT_FAILED.includes(error)) return null;
  const bad = Number.isInteger(status) && status >= 400 && status <= 999;
  if (!bad && !error) return null;
  return { ...(bad ? { status } : {}), ...(error ? { error } : {}) };
}

/**
 * One error entry: its level and source, the message, the file, line and column it names, and
 * when it was logged (ms since the epoch).
 * @typedef {{ level: "error" | "warn", source: typeof CONSOLE_SOURCES[number], message: string,
 *   file: string, line: number, column: number, time: number }} ConsoleEntry
 */

/**
 * One failed request: method, URL, status or error, Firefox's content type of the request, whether
 * Firefox made it as a preload (#1798), time. A preload is `<link rel=preload>` or the HTML
 * parser's speculative load of a resource the markup names; when it fails before its element
 * asks for it, the element requests the URL again, which is another entry without the mark.
 * @typedef {{ method: string, url: string, status?: number, error?: string, type: string,
 *   preload?: boolean, time: number }} RequestEntry
 */

/**
 * A tab's failed requests, oldest first, one entry per request, and each entry by the id of the
 * channel that made it.
 * @typedef {{ entries: RequestEntry[], channels: Map<number, RequestEntry> }} RequestLog
 */

/** @returns {RequestLog} */
export function newRequestLog() {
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
 * @param {RequestLog} log @param {RequestEntry} entry @param {number} channel  the channel's id
 * @param {number} [max]
 */
export function logFailedRequest(log, entry, channel, max = AGENT_CONSOLE.log) {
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

/** @param {unknown} n */
const isCountOf = (n) => Number.isSafeInteger(n) && /** @type {number} */ (n) >= 0;

/**
 * An error entry from a frame's child (F22), checked like any reply from a content process: the
 * level, the source and the numbers must be what the child may send, and the strings are cut.
 * @param {unknown} raw
 * @returns {ConsoleEntry | null}
 */
export function parseConsoleEntry(raw) {
  if (!raw || typeof raw !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (raw);
  if (r.level !== "error" && r.level !== "warn") return null;
  if (!(/** @type {readonly unknown[]} */ (CONSOLE_SOURCES).includes(r.source))) return null;
  if (typeof r.message !== "string" || typeof r.file !== "string") return null;
  if (!isCountOf(r.line) || !isCountOf(r.column) || !isCountOf(r.time)) return null;
  return {
    level: r.level,
    source: /** @type {ConsoleEntry["source"]} */ (r.source),
    // Sliced first: a content process's string of any size is never spread whole.
    // Stryker disable next-line MethodExpression: bounds the work only; 4,000 code units hold over 1,000 code points, so cutTo cuts the same
    message: cutTo(r.message.slice(0, 4 * AGENT_CONSOLE.message), AGENT_CONSOLE.message),
    file: agentUrl(r.file, AGENT_CONSOLE.url),
    line: /** @type {number} */ (r.line),
    column: /** @type {number} */ (r.column),
    time: /** @type {number} */ (r.time),
  };
}

/**
 * A frame's entries as it answers them (F24): only those after `since`, newest first, at most
 * `max`, so that no frame sends more than one reply's worth to the parent.
 * @template {{ time: number }} T
 * @param {readonly T[]} entries @param {number} since @param {number} max
 * @returns {T[]}
 */
export function newestEntries(entries, since, max) {
  return entries
    .filter((e) => e.time > since)
    .sort((a, b) => b.time - a.time)
    .slice(0, max);
}

/** @param {ConsoleEntry} e */
const errorLine = (e) =>
  jsonLine({
    level: e.level,
    source: e.source,
    message: valueText(e.message, AGENT_CONSOLE.message),
    file: agentUrl(e.file, AGENT_CONSOLE.url),
    line: e.line,
    column: e.column,
    time: e.time,
  });

/** @param {RequestEntry} r */
const requestLine = (r) =>
  jsonLine({
    method: line(r.method, 16),
    url: agentUrl(r.url, AGENT_CONSOLE.url),
    // JSON.stringify leaves out an undefined status.
    status: r.status,
    ...(r.error !== undefined ? { error: line(r.error, 64) } : {}),
    type: line(r.type, 32),
    ...(r.preload === true ? { preload: true } : {}),
    time: r.time,
  });

/**
 * The two lists of a reply (F22, F24; security.md M31): the entries newer than `since`, newest
 * first, at most AGENT_CONSOLE.errors and AGENT_CONSOLE.requests, one JSON object a line; past
 * `maxBytes` of the two JSON-encoded texts together the oldest entries of either are left out.
 * Every entry left out is counted in `dropped`. The browser wraps each text in the
 * untrusted-content delimiters.
 * @param {readonly ConsoleEntry[]} errors @param {readonly RequestEntry[]} requests
 * @param {number} since @param {number} maxBytes
 * @returns {{ errors: string, requests: string, dropped: number }}
 */
export function consoleLists(errors, requests, since, maxBytes) {
  const newest = (/** @type {{ time: number }} */ a, /** @type {{ time: number }} */ b) =>
    b.time - a.time;
  const e = errors.filter((x) => x.time > since).sort(newest);
  const r = requests.filter((x) => x.time > since).sort(newest);
  const total = e.length + r.length;
  const shownE = e
    .slice(0, AGENT_CONSOLE.errors)
    .map((x) => ({ time: x.time, text: errorLine(x), e: true }));
  const shownR = r
    .slice(0, AGENT_CONSOLE.requests)
    .map((x) => ({ time: x.time, text: requestLine(x), e: false }));
  const encoder = new TextEncoder();
  // Each line counts with its \n (2 bytes in JSON); newest first across both lists.
  let bytes = 4;
  /** @type {string[]} */
  const outE = [];
  /** @type {string[]} */
  const outR = [];
  for (const x of [...shownE, ...shownR].sort(newest)) {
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
