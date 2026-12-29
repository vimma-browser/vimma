/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What an agent's `vimma_elements` says of each element (docs/specs/mcp-forms.md F5, F6;
// security.md M31), and what a `vimma_activate` click on one would reach (F9, F10, F15). Runs in
// the content process, in VimmaChild, in the element's own frame. Reads only: nothing here
// focuses, clicks or changes an element. The parent checks every field again (core
// agent-element.ts, agent-act.ts) and builds the list. Before an agent's screenshot, the same
// rules say whether a sensitive field with a value is on screen (F21), and before a step that
// may pay or send a form, whether the page shows a payment card field, what the pressed control
// says, the total the page states before it and what the form sends (docs/specs/
// mcp-checkpoints.md).
//
// A field is sensitive, and its value is never read into the reply, when it is or was ever a
// password field, when the page draws it as dots (`-webkit-text-security`), when its autocomplete
// field name is a password, one-time-code or payment card one, or when Firefox's form autofill
// heuristics infer a payment card field name for it (in a card form, also a field they leave to
// their machine-learning model). A failure of the heuristics makes every field of that form
// sensitive: it refuses rather than fills.

import { IDENTITY_FIELDS, isStatedTotal } from "../core/agent-checkpoint.mjs";
import {
  ELEMENT_ROLES,
  editorSecretOf,
  imageFileName,
  isSensitiveAutocomplete,
  isSubmitControl,
} from "../core/agent-element.mjs";
import {
  AGENT_INSPECT,
  ARIA_ATTRIBUTE,
  INSPECT_LEFT_MAX,
  INSPECT_ATTRIBUTES,
  INSPECT_SECRET_ARIA,
  INSPECT_STYLES,
} from "../core/agent-inspect.mjs";
import { holdsEntryOrField, isHTML, isHTMLElement, isKeyWidget } from "./hint-collect.mjs";

import type { AgentElementInfo, AgentForm } from "../core/agent-element.mjs";
import { namelessCaption, placeInRuns } from "../core/agent-runs.mjs";
import type { RunPlace } from "../core/agent-runs.mjs";
import { changeLine } from "../core/agent-wait.mjs";

type LazyName = "AutofillFormFactory" | "FormAutofillHeuristics" | "FormAutofillUtils";
const lazy = {} as Lazy<LazyName>;
ChromeUtils.defineESModuleGetters(lazy, {
  AutofillFormFactory: "resource://gre/modules/shared/AutofillFormFactory.sys.mjs",
  FormAutofillHeuristics: "resource://gre/modules/shared/FormAutofillHeuristics.sys.mjs",
  FormAutofillUtils: "resource://gre/modules/shared/FormAutofillUtils.sys.mjs",
});

/** The child's caps, in UTF-16 code units: core's ELEMENT_REPLY_CAPS. */
const TEXT = 512;
const VALUE = 1024;
const OPTIONS = 50;
// core AGENT_SELECT_OPTIONS: the options a fill's refusal names.
const SELECT_OPTIONS = 20;
const FORMS = 64;
const ACTION = 8192;
/**
 * An `action` attribute that names an absolute path or address: a relative or missing one
 * resolves against the document's own address, which an agent may have chosen
 * (docs/specs/agent-site-notes.md decision 28).
 */
const FIXED_ACTION = /^\s*(?:\/|https?:)/i;

/** Inputs that are buttons. */
const BUTTON_TYPES = new Set(["button", "submit", "reset", "image"]);
/** Inputs whose value is no text an agent reads: a file's is a fake path, a button's its text. */
const NO_VALUE = new Set(["file", "checkbox", "radio", ...BUTTON_TYPES]);
/** ARIA roles and the kind they list as, for elements that are not form controls. */
const ROLE_KINDS = {
  button: "button",
  link: "link",
  checkbox: "checkbox",
  switch: "checkbox",
  menuitemcheckbox: "checkbox",
  radio: "radio",
  menuitemradio: "radio",
  // docs/specs/agent-browser-parity-2.md behaviour 4: entries and widgets, each with its role.
  option: "option",
  treeitem: "option",
  tab: "tab",
  menuitem: "menuitem",
  slider: "slider",
  listbox: "widget",
  menu: "widget",
  menubar: "widget",
  tablist: "widget",
  tree: "widget",
  radiogroup: "widget",
  combobox: "widget",
} as Record<string, string>;

/**
 * The roles whose widget holds what a person types, which may be a one-time code or a card
 * number no field type marks: listed with no value (agent-browser-parity-2 behaviour 5,
 * decision 5).
 */
const TYPED_ROLES = new Set(["spinbutton", "textbox", "searchbox"]);

/** How many elements naming an active descendant a list reads in one tree. */
const ACTIVE_MAX = 200;

const cap = (s: unknown, max: number) => String(s ?? "").slice(0, max);

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The kind an element is listed as (F5).
 */
function kindOf(el: Element) {
  switch (el.localName) {
    case "a":
      return el.hasAttribute("href") ? "link" : roleKind(el);
    case "button":
    case "summary":
      return "button";
    case "select":
      return "select";
    case "textarea":
      return "field";
    case "input":
      if (!isHTML(el, "input")) break;
      if (BUTTON_TYPES.has(el.type)) return "button";
      if (el.type === "checkbox" || el.type === "radio") return el.type;
      return "field";
  }
  if (isHTMLElement(el) && el.isContentEditable) return "field";
  return roleKind(el);
}

/** `el`'s role: the first word of its role attribute, lower case. */
const roleOf = (el: Element) =>
  el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

function roleKind(el: Element) {
  // Own keys only: a role such as "constructor" names no kind.
  const role = roleOf(el);
  return Object.hasOwn(ROLE_KINDS, role) ? ROLE_KINDS[role]! : "click";
}

/** An ARIA boolean state as the page states it: true, false, or undefined when it says neither. */
function ariaBool(el: Element, name: string): boolean | undefined {
  const v = el.getAttribute(name)?.trim().toLowerCase();
  return v === "true" ? true : v === "false" ? false : undefined;
}

/** An ARIA tri-state (`aria-checked`, `aria-pressed`): true, false, "mixed" or undefined. */
function ariaTri(el: Element, name: string): boolean | "mixed" | undefined {
  return el.getAttribute(name)?.trim().toLowerCase() === "mixed" ? "mixed" : ariaBool(el, name);
}

/** An ARIA number (`aria-valuenow` and the like) as a finite number, else undefined. */
function ariaNumber(el: Element, name: string): number | undefined {
  const v = el.getAttribute(name)?.trim();
  if (!v) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/**
 * The entries the elements naming an active descendant in `els`' trees name
 * (agent-browser-parity-2 behaviour 3's `active`), at most ACTIVE_MAX namers a tree; and
 * `quiet`, the popups and entries a sensitive field names (its suggestions), whose state is not
 * read: which suggestion is active or selected follows the keys the user types in that field
 * (behaviour 5).
 * @param cards  the listed fields form autofill counts as card fields
 */
function activeEntries(
  els: Element[],
  cards: Set<unknown>,
): { actives: Set<Element>; quiet: Element[] } {
  const actives: Set<Element> = new Set();
  const quiet: Element[] = [];
  const roots: Set<Node> = new Set(els.map((el) => el.getRootNode()));
  for (const root of roots) {
    if (typeof (root as ParentNode).querySelectorAll !== "function") continue;
    let read = 0;
    const namers = (root as ParentNode).querySelectorAll(
      "[aria-activedescendant],input[aria-controls],input[aria-owns]",
    );
    for (const namer of namers) {
      if (++read > ACTIVE_MAX) break;
      const entry = activeDescendant(namer);
      if (isHTML(namer, "input") && (cards.has(namer) || plainlySensitive(namer))) {
        quiet.push(...controlledBy(namer));
        if (entry) quiet.push(widgetOf(entry) ?? entry);
      } else if (entry) {
        actives.add(entry);
      }
    }
  }
  return { actives, quiet };
}

/**
 * `el`'s state as the page states it through ARIA (agent-browser-parity-2 behaviour 3,
 * decisions 3 to 5): each field a boolean, "mixed" or a finite number, and only when its
 * attribute says so. Never for a sensitive field, which the caller leaves out.
 */
function ariaStateOf(el: Element, kind: string, actives: Set<Element>): Partial<AgentElementInfo> {
  const out: Partial<AgentElementInfo> = {};
  // A select's `selected` is its chosen value.
  if (kind !== "select") {
    const selected = ariaBool(el, "aria-selected");
    if (selected !== undefined) out.selected = selected;
  }
  const expanded = ariaBool(el, "aria-expanded");
  if (expanded !== undefined) out.expanded = expanded;
  const pressed = ariaTri(el, "aria-pressed");
  if (pressed !== undefined) out.pressed = pressed;
  if (actives.has(el)) out.active = true;
  if (ariaBool(el, "aria-disabled") === true) out.disabled = true;
  if (kind === "slider") {
    // Decision 5: the number, never aria-valuetext, which is words the page chose.
    for (const [key, name] of [
      ["value", "aria-valuenow"],
      ["min", "aria-valuemin"],
      ["max", "aria-valuemax"],
    ] as const) {
      const n = ariaNumber(el, name);
      if (n !== undefined) out[key] = n;
    }
  }
  return out;
}

/**
 * Whether `el` is a form control whose text is its value (a field, a select): its own text
 * would be its content, so it is named only by its accessible label or title.
 */
const isControl = (el: Element, kind: string) =>
  (kind === "field" || kind === "select" || kind === "checkbox" || kind === "radio") &&
  ["input", "select", "textarea"].includes(el.localName);

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * What names an image inside a target (docs/specs/agent-browser-parity-2.md behaviour 6). An
 * `svg` counts only with a title child or an accessible label (isImage).
 */
const IMAGES = 'img, input[type="image" i], svg, [role~="img"]';

/** The most images read for one target's name: a gallery link's, bounded for a page's wrapper. */
const IMAGES_READ = 16;

/** What `el` renders as text: an HTML element's innerText, another's (svg) text content. */
function renderedTextOf(el: Element) {
  const html = el as HTMLElement;
  return oneLine((typeof html.innerText === "string" ? html.innerText : el.textContent) ?? "");
}

/** The text of an svg element's own `title` child, its name in SVG. */
function svgTitleOf(el: Element) {
  for (const child of el.children) {
    if (child.localName === "title" && child.namespaceURI === SVG_NS) {
      return oneLine(child.textContent ?? "");
    }
  }
  return "";
}

/** Whether `el` is an image of behaviour 6: an svg only when something names it. */
function isImage(el: Element) {
  if (!el.matches(IMAGES)) return false;
  if (el.localName !== "svg" || el.namespaceURI !== SVG_NS) return true;
  return !!svgTitleOf(el) || !!ariaLabelOf(el);
}

/**
 * `el` when it is an image itself, else the images inside it in document order, each once: an
 * image inside another (an svg in an element with the img role) is read as the outer one.
 */
function imagesOf(el: Element): Element[] {
  if (isImage(el)) return [el];
  const out: Element[] = [];
  for (const img of el.querySelectorAll(IMAGES)) {
    if (out.length >= IMAGES_READ) break;
    if (isImage(img) && !out.some((o) => o.contains(img))) out.push(img);
  }
  return out;
}

/** What one image says: its alt, else its accessible label, its title, an svg's title child. */
function imageNameOf(img: Element) {
  const alt = isHTML(img, "img") || isHTML(img, "input") ? img.getAttribute("alt") : null;
  return (
    oneLine(alt ?? "") ||
    ariaLabelOf(img) ||
    oneLine(img.getAttribute("title") ?? "") ||
    (img.namespaceURI === SVG_NS ? svgTitleOf(img) : "")
  );
}

/**
 * A listed svg shape's name (agent-browser-parity-2 behaviour 18, decision 22): its own title
 * child, else the accessible label, title or title child of the nearest group (`g`) it is in,
 * never a group further up, which names the whole drawing rather than this shape.
 */
function svgShapeNameOf(el: Element) {
  if (el.namespaceURI !== SVG_NS) return "";
  const own = svgTitleOf(el);
  if (own || el.localName === "svg") return own;
  const group = el.parentElement?.closest("g");
  const root = (el as SVGGraphicsElement).ownerSVGElement;
  if (!group || group.namespaceURI !== SVG_NS || !root?.contains(group)) return "";
  return ariaLabelOf(group) || oneLine(group.getAttribute("title") ?? "") || svgTitleOf(group);
}

/**
 * What a target that is no form control says (agent-browser-parity-2 behaviours 6 and 18): its
 * rendered text, else its `aria-label`, its title, an svg shape's own or group's name, else the
 * names of its images joined, each image once in document order. Every check that reads a
 * target's text reads this (decision 6).
 */
function targetNameOf(el: Element) {
  return (
    renderedTextOf(el) ||
    oneLine(el.getAttribute("aria-label") ?? "") ||
    oneLine(el.getAttribute("title") ?? "") ||
    svgShapeNameOf(el) ||
    oneLine([...new Set(imagesOf(el).map(imageNameOf).filter(Boolean))].join(", "))
  );
}

/**
 * The file name of the first image of a target that shows no text of its own
 * (agent-browser-parity-2 behaviour 7), as core's imageFileName gives it, or undefined: none for
 * a form control, a widget listed without text, or a target with text.
 */
function imageOf(el: Element, kind: string): string | undefined {
  if (isControl(el, kind) || textlessWidget(el) || renderedTextOf(el)) return undefined;
  for (const img of imagesOf(el)) {
    const src = isHTML(img, "img")
      ? img.currentSrc || img.src
      : isHTML(img, "input")
        ? img.src
        : "";
    const name = src ? imageFileName(src) : undefined;
    if (name) return name;
  }
  return undefined;
}

/**
 * What the element says: a button input's value, a control's accessible label or title, else
 * what a target says (targetNameOf).
 */
function textOf(el: Element, kind: string) {
  if (isHTML(el, "input") && BUTTON_TYPES.has(el.type)) {
    return oneLine(el.value || el.getAttribute("alt") || el.getAttribute("aria-label") || "");
  }
  if (isControl(el, kind) || (kind === "field" && isHTMLElement(el) && el.isContentEditable)) {
    // A rich text editor's text is what the user wrote: never read as its name.
    return oneLine(el.getAttribute("aria-label") || el.getAttribute("title") || "");
  }
  return targetNameOf(el);
}

/**
 * The text of a control's `<label>` elements, else its placeholder.
 */
function captionOf(el: Element) {
  const labels = labelableOf(el)?.labels ?? [];
  const text = oneLine([...labels].map((l) => l.innerText ?? l.textContent ?? "").join(" "));
  return text || oneLine(el.getAttribute("placeholder") ?? "");
}

/**
 * `el` as one of the elements a `<label>` can label (HTML's labelable elements), else null.
 */
function labelableOf(el: Element) {
  return isHTML(el, "input") ||
    isHTML(el, "select") ||
    isHTML(el, "textarea") ||
    isHTML(el, "button") ||
    isHTML(el, "meter") ||
    isHTML(el, "output") ||
    isHTML(el, "progress")
    ? el
    : null;
}

/**
 * `el` as a form field (an HTML input, select or text area), else null.
 */
function fieldElementOf(el: Element | null | undefined) {
  return isHTML(el, "input") || isHTML(el, "select") || isHTML(el, "textarea") ? el : null;
}

/**
 * The field name of `el`'s autocomplete attribute as Firefox parses it, undefined for an element
 * that is no form field. Throws as getAutocompleteInfo does.
 */
function autocompleteOf(el: Element) {
  return fieldElementOf(el)?.getAutocompleteInfo()?.fieldName;
}

/**
 * The form `el` belongs to, for any element that has one (a form control, a label, a legend);
 * null for any other. With dom.shadowdom.referenceTarget.enabled, a control's `form` attribute
 * can name a shadow host whose root forwards to a form inside it: Gecko makes that form the
 * owner (nsGenericHTMLFormElement::UpdateFormOwner) and submits it, while `form` is retargeted
 * to the host (RetargetReferenceTargetForBindings), with no method, action or fields of its own
 * (issue #1079; security.md M28). The owner is followed to the form Gecko submits; one that
 * leads to no form throws, so that a click or a fill on it is refused, never judged by the host.
 */
export function formOf(el: Element): HTMLFormElement | null {
  // A control's, a label's or a legend's `form` is an element or null.
  const owner = ("form" in el ? el.form : null) as Element | null | undefined;
  if (!owner) return null;
  const form = referenceTargetOf(owner);
  if (!isHTML(form, "form")) throw new Error("a control's form owner is no form");
  return form;
}

/** Selector of the headings a product card names its product in. */
const HEADINGS = "h1, h2, h3, h4, h5, h6, [role='heading']";
/** How many ancestors up a card's heading is looked for: product cards rarely nest deeper. */
const CARD_DEPTH = 8;

/** How many of an `aria-labelledby`'s ids are read: a name rarely joins more than a few. */
const LABELLEDBY_IDS = 8;
/** How many nodes one `aria-labelledby` text is gathered from, so a page's whole body costs little. */
const LABELLEDBY_NODES = 2048;
/**
 * Subtrees whose text is never part of a name: script and style source (a page's inline state
 * can hold account data), and what a user writes in a field or a rich text editor.
 */
const NOT_NAME = "script, style, noscript, template, textarea, select, [contenteditable]";

const isText = (n: Node | undefined): n is Text => n?.nodeType === 3; /* Node.TEXT_NODE */
const isElement = (n: Node | undefined): n is Element => n?.nodeType === 1; /* Node.ELEMENT_NODE */

/**
 * The text of `node` as part of an accessible name: its text nodes, hidden ones included, but
 * none inside NOT_NAME, gathered until `max` characters or LABELLEDBY_NODES nodes.
 */
function labelTextOf(node: Element, max: number) {
  if (node.matches(NOT_NAME)) return "";
  let out = "";
  let seen = 0;
  /** Iterative: a page may nest deeper than the stack allows. */
  const stack: Node[] = [...node.childNodes].reverse();
  while (stack.length && out.length < max && seen++ < LABELLEDBY_NODES) {
    const n = stack.pop();
    if (isText(n)) out += n.data;
    else if (isElement(n) && !n.matches(NOT_NAME)) {
      for (let c = n.lastChild; c; c = c.previousSibling) stack.push(c);
    }
  }
  return cap(out, max);
}

const hasIds = (root: Node): root is Document | DocumentFragment =>
  root.nodeType === 9 /* Node.DOCUMENT_NODE */ ||
  root.nodeType === 11; /* Node.DOCUMENT_FRAGMENT_NODE */

/**
 * A target's accessible label: the text of the elements its `aria-labelledby` names (hidden ones
 * too, as a screen reader reads them, but never script, style or a field's content), else its
 * `aria-label`. A shop's add button that shows only `+` names its product here (issue #693).
 * The pay check reads it too (mcp-checkpoints C6), so the model is never shown a name that the
 * checkpoint does not read.
 */
function ariaLabelOf(el: Element) {
  const ids = (el.getAttribute("aria-labelledby")?.trim().split(/\s+/) ?? [])
    .filter(Boolean)
    .slice(0, LABELLEDBY_IDS);
  const root = el.getRootNode();
  const named: string[] = [];
  let length = 0;
  for (const id of ids) {
    if (length >= TEXT) break;
    // A document or a shadow root; the root of a detached subtree has no ids to look up.
    const n = hasIds(root) ? root.getElementById(id) : null;
    if (!n || n === el) continue;
    const t = labelTextOf(n, TEXT - length);
    named.push(t);
    length += t.length + 1;
  }
  return oneLine(named.join(" ")) || oneLine(el.getAttribute("aria-label") ?? "");
}

/**
 * The heading of the card `el` is in: that of the nearest ancestor holding exactly one heading.
 * An ancestor with more is a list of cards, whose headings belong to other cards: none.
 * @param seen  each ancestor's lone heading (null: none, false: several), shared across one
 *   list: repeated buttons share their ancestors
 */
function cardHeadingOf(el: Element, seen: Map<Element, Element | null | false>) {
  let node = el.parentElement;
  for (let depth = 0; node && depth < CARD_DEPTH; depth++, node = node.parentElement) {
    let lone = seen.get(node);
    if (lone === undefined) {
      const headings = node.querySelectorAll(HEADINGS);
      lone = headings.length > 1 ? false : (headings[0] ?? null);
      seen.set(node, lone);
    }
    if (lone === false) return "";
    if (lone) {
      // innerText is HTML's: an SVG or MathML heading has only its text content.
      return oneLine(cap(isHTMLElement(lone) ? lone.innerText : lone.textContent, TEXT));
    }
  }
  return "";
}

/**
 * Give each element whose kind, text and caption repeat in `infos` its card's heading as (the
 * start of) its caption, so that a row of identical "Add" buttons says which product each adds.
 * @param infos  in the same order
 */
function nameRepeats(els: Element[], infos: AgentElementInfo[]) {
  const key = (i: AgentElementInfo) => `${i.kind}\n${i.text}\n${i.caption ?? ""}`;
  const counts: Map<string, number> = new Map();
  for (const i of infos) counts.set(key(i), (counts.get(key(i)) ?? 0) + 1);
  const seen: Map<Element, Element | null | false> = new Map();
  infos.forEach((info, n) => {
    if ((counts.get(key(info)) ?? 0) < 2) return;
    const el = els[n];
    const heading = el ? cardHeadingOf(el, seen) : "";
    if (!heading || heading === info.text || info.caption?.includes(heading)) return;
    info.caption = cap(info.caption ? `${heading} · ${info.caption}` : heading, TEXT);
  });
}

/**
 * The payment card fields among `fields`, as form autofill's heuristics infer them over each
 * field's form-like group (F6). Every field of a group whose heuristics throw counts too.
 * @param fields  inputs, selects and text areas
 */
function cardFields(fields: Element[]): Set<Element> {
  const out: Set<Element> = new Set();
  /** Roots of the groups already read. */
  const done: Set<Element> = new Set();
  for (const field of fields) {
    let formLike: FormLike | null = null;
    try {
      formLike = lazy.AutofillFormFactory.createFromField(field);
      if (done.has(formLike.rootElement)) continue;
      done.add(formLike.rootElement);
      const details = lazy.FormAutofillHeuristics.getFormInfo(formLike, false) ?? [];
      /** Fields whose name form autofill leaves to its machine-learning model, decided later. */
      const undecided = [];
      let card = false;
      for (const d of details) {
        const names = ([] as unknown[]).concat(d?.fieldName ?? []);
        const el = d.element;
        if (names.some((n) => lazy.FormAutofillUtils.isCreditCardField(n))) {
          if (el) out.add(el);
          card = true;
        } else if (!names.length && el) {
          undecided.push(el);
        }
      }
      // In a card form, a field the synchronous heuristics could not name may be a card field.
      if (card) for (const el of undecided) out.add(el);
    } catch (e) {
      console.error("vimma agent-elements: form autofill heuristics", e);
      const group = formLike?.elements ? [...formLike.elements] : [field];
      for (const el of group) out.add(el);
    }
  }
  return out;
}

/**
 * Whether a field is sensitive now (F6), without the heuristics: it is or was ever a password
 * field, the page draws it as dots, or its autocomplete field name says so.
 */
export function plainlySensitive(el: Element) {
  if (isHTML(el, "input") && (el.hasBeenTypePassword || el.type === "password")) return true;
  // Drawn as dots without type=password (PIN and card code widgets): the page treats it as secret.
  try {
    const masked = el.ownerDocument?.defaultView
      ?.getComputedStyle(el)
      ?.getPropertyValue("-webkit-text-security");
    if (masked && masked !== "none") return true;
  } catch {
    // no style: not masked
  }
  try {
    return isSensitiveAutocomplete(autocompleteOf(el));
  } catch {
    return false;
  }
}

/**
 * Whether a form control shows a value: text in a field or text area (a number field's text it
 * cannot parse, an autofill preview), a select's choice other than the page's own default. A file field's value is a fake path and a button's its text.
 */
function showsValue(el: Element) {
  if (isHTML(el, "textarea")) return el.value !== "";
  if (isHTML(el, "input")) {
    if (NO_VALUE.has(el.type) || el.type === "hidden") return false;
    // A number field shows text it cannot parse with an empty value, and form autofill's
    // preview shows text before it is a value.
    return el.value !== "" || el.validity.badInput || !!el.previewValue;
  }
  if (isHTML(el, "select")) {
    const chosen = el.selectedOptions[0];
    if (!chosen || chosen.value === "") return false;
    const options = [...el.options];
    return chosen !== (options.find((o) => o.defaultSelected) ?? options[0]);
  }
  return false;
}

/**
 * Whether a sensitive field (F6) with a value is in `win`'s viewport, before an agent's
 * screenshot (docs/specs/mcp-forms.md F21): a card number the user typed shows in clear, and the
 * element list keeps such values from the agent too. Every form control of the document and its
 * shadow trees (open and closed) is visited, not only those a click reaches, and one whose box
 * meets the viewport counts even if the page hides it otherwise, so that a doubt refuses.
 */
export function sensitiveValueShown(win: Window): boolean {
  const doc = win.document;
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const shown: Element[] = [];
  const visit = (root: Node) => {
    const walker = doc.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node as Element;
      if (["input", "select", "textarea"].includes(el.localName) && showsValue(el)) {
        const r = el.getBoundingClientRect();
        const onScreen =
          r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;
        if (onScreen) shown.push(el);
      }
      const shadow = el.openOrClosedShadowRoot;
      if (shadow) visit(shadow);
    }
  };
  visit(doc);
  if (!shown.length) return false;
  if (shown.some(plainlySensitive)) return true;
  const cards = cardFields(shown);
  return shown.some((el) => cards.has(el));
}

/**
 * A field's caption; for a button, link or other target, its accessible label when the text does
 * not say it.
 */
function captionFor(el: Element, kind: string, text: string): string | undefined {
  if (["input", "select", "textarea"].includes(el.localName)) {
    const caption = captionOf(el);
    return caption ? cap(caption, TEXT) : undefined;
  }
  const caption = ((kind === "checkbox" || kind === "radio") && captionOf(el)) || ariaLabelOf(el);
  return caption && caption !== text ? cap(caption, TEXT) : undefined;
}

/**
 * What a list's query and kinds match an element by (agentElementMatches): its kind, text,
 * caption and name as describeAgentElements gives them, and nothing else, so that a query's
 * search off screen (agent-browser-parity P14) reads no value, no option and no form, and costs
 * no card-field heuristics, for each element it looks at.
 */
export function matchInfoOf(el: Element): AgentElementInfo {
  const kind = kindOf(el);
  const text = textlessWidget(el) ? "" : textOf(el, kind);
  const info: AgentElementInfo = { kind, text: cap(text, TEXT) };
  const control = fieldElementOf(el) ?? (isHTML(el, "button") ? el : null);
  if (control?.name) info.name = cap(control.name, TEXT);
  const caption = captionFor(el, kind, info.text);
  if (caption) info.caption = caption;
  const image = imageOf(el, kind);
  if (image) info.image = image;
  return info;
}

/**
 * Whether `el` is a widget that takes keys listed with no text
 * (docs/specs/agent-browser-parity-2.md behaviour 1): one that holds entries, whose own lines
 * give their text, or a field, whose content the user wrote. One rule for the list and a query's
 * match, so that a query never matches a widget by text its line does not show.
 */
const textlessWidget = (el: Element) => isKeyWidget(el) && holdsEntryOrField(el);

/**
 * Each element as `vimma_elements` lists it, in the same order, and the forms they belong to,
 * each once, by index (F5). A sensitive field's value and selected option are never read.
 * @param hoverOnly  those listed as kind hover (docs/specs/hover.md decision 10)
 * @param boxes  each element's box on screen, null for one off screen: with them, a nameless
 *   element is described by its place and size (describeNameless), and `places` gives each
 *   one's place in its run
 * @param state  false: without the ARIA state of agent-browser-parity-2 behaviour 3, which a
 *   step's changes name by kind of their own (pageChanges), so that a state change is not also
 *   an element that changed
 */
export function describeAgentElements(
  els: Element[],
  hoverOnly: Set<Element> = new Set(),
  boxes?: readonly ({ x: number; y: number; width: number; height: number } | null)[],
  {
    state = true,
    regions = [],
  }: {
    state?: boolean;
    /**
     * Each entry's region, by its place in `els`: an element listed as a control may be a region
     * too, as a second entry, and only that entry is described as one.
     */
    regions?: readonly ({ clipped: boolean } | null)[];
  } = {},
): { elements: AgentElementInfo[]; forms: AgentForm[]; places: (RunPlace | null)[] } {
  const fields = els.filter((el) => ["input", "select", "textarea"].includes(el.localName));
  const cards = fields.length ? cardFields(fields) : new Set();
  const formIndex: Map<Element, number> = new Map();
  const forms: AgentForm[] = [];
  const { actives, quiet } = state ? activeEntries(els, cards) : { actives: new Set(), quiet: [] };
  const elements = els.map((el, i) => {
    // agent-browser-parity-2 behaviour 12: a region is named by its caption and nothing else.
    const region = regions[i];
    if (region) {
      const info: AgentElementInfo = { kind: "region", text: cap(regionTextOf(el), TEXT) };
      if (region.clipped) info.clipped = true;
      return info;
    }
    // docs/specs/hover.md decision 10: what only hovering does something with.
    const kind = hoverOnly.has(el) ? "hover" : kindOf(el);
    const text = textlessWidget(el) ? "" : textOf(el, kind);
    const info: AgentElementInfo = { kind, text: cap(text, TEXT) };
    // agent-browser-parity-2 decision 17: an entry's or a widget's role, of the fixed list.
    if (Object.hasOwn(ELEMENT_ROLES, kind)) info.role = roleOf(el);
    const field = fieldElementOf(el);
    const control = field ?? (isHTML(el, "button") ? el : null);
    if (isHTML(el, "input") || isHTML(el, "button")) info.type = cap(el.type, 32);
    else if (el.localName === "textarea") info.type = "textarea";
    else if (kind === "field" && isHTMLElement(el) && el.isContentEditable) {
      info.type = "contenteditable";
    }
    if (control?.name) info.name = cap(control.name, TEXT);
    if (["input", "select", "textarea"].includes(el.localName)) {
      let auto = "";
      try {
        auto = String(autocompleteOf(el) ?? "");
      } catch {
        // an element without autocomplete info: none
      }
      if (auto) info.autocomplete = cap(auto, 64);
      const caption = captionFor(el, kind, info.text);
      if (caption) info.caption = caption;
      if (field?.required) info.required = true;
      if (field && !isHTML(field, "select") && field.readOnly) info.readonly = true;
    } else {
      const caption = captionFor(el, kind, info.text);
      if (caption) info.caption = caption;
    }
    // agent-browser-parity-2 behaviour 7: a file name, for an element that shows no text.
    const image = imageOf(el, kind);
    if (image) info.image = image;
    if (el.matches(":disabled")) info.disabled = true;
    if (isHTML(el, "input") && (el.type === "checkbox" || el.type === "radio")) {
      info.checked = el.checked;
    } else if (kind === "checkbox" || kind === "radio") {
      // agent-browser-parity-2 behaviour 3: a tri-state checkbox's "mixed" as well.
      const checked = ariaTri(el, "aria-checked");
      info.checked = state && checked === "mixed" ? "mixed" : checked === true;
    }
    const sensitive =
      (["input", "select", "textarea"].includes(el.localName) &&
        (plainlySensitive(el) || cards.has(el))) ||
      // agent-browser-parity P15: an editor that presents itself as a secret is never filled.
      (info.type === "contenteditable" && isEditingHost(el) && !!editorSecretOfElement(el));
    if (sensitive) {
      info.sensitive = true;
      // agent-browser-parity-2 behaviour 5: a sensitive field carries no state.
      delete info.checked;
    } else {
      if (state && !quiet.some((q) => q.contains(el))) {
        Object.assign(info, ariaStateOf(el, kind, actives as Set<Element>));
      }
      if (
        !TYPED_ROLES.has(roleOf(el)) &&
        (isHTML(el, "textarea") || (isHTML(el, "input") && !NO_VALUE.has(el.type)))
      ) {
        info.value = cap(el.value, VALUE);
      }
    }
    if (isHTML(el, "select")) {
      info.options = [...el.options].slice(0, OPTIONS).map((o) => ({
        value: cap(o.value, TEXT),
        text: cap(oneLine(o.text), TEXT),
      }));
      if (!sensitive && el.selectedIndex >= 0) info.selected = cap(el.value, TEXT);
    }
    let form = null;
    try {
      form = control ? formOf(control) : null;
    } catch {
      // A form owner that leads to no form (formOf): listed without one, its click refused.
    }
    if (form) {
      let n = formIndex.get(form);
      if (n === undefined && forms.length < FORMS) {
        n = forms.length;
        formIndex.set(form, n);
        forms.push({
          method: String(form.method),
          action: cap(form.action, ACTION),
          ...(FIXED_ACTION.test(form.getAttribute("action") ?? "") ? { fixed: true as const } : {}),
        });
      }
      if (n !== undefined) info.form = n;
    }
    return info;
  });
  const places = boxes ? describeNameless(els, elements, boxes) : [];
  nameRepeats(els, elements);
  return { elements, forms, places };
}

/**
 * The line of a watched element as an agent's `vimma_wait` with `changes` compares it
 * (docs/specs/agent-browser-parity-2.md behaviour 10, decision 9): its description as the list
 * gives it, cut to the compared fields (core changeLine), and whether it is rendered; a
 * sensitive field gives no line, so no wait times the user's typing in it.
 */
export function changeLineOf(el: Element) {
  const line = changeLine(describeAgentElements([el]).elements[0] as Record<string, unknown>);
  if (!line) return { sensitive: true };
  return { line, shown: el.checkVisibility({ visibilityProperty: true }) };
}

/** What names a region when it has no caption: a heading, or a table's header cell. */
const REGION_HEADS = "h1, h2, h3, h4, h5, h6, [role~='heading'], th, [role~='columnheader']";

/**
 * A region's text (docs/specs/agent-browser-parity-2.md behaviour 12, decision 14): its
 * accessible label, else its caption (a figure's figcaption, a table's caption, an image's alt,
 * an svg's title child), else its first heading or header cell; never its body, which
 * `vimma_read_page` returns in bounded parts.
 */
function regionTextOf(el: Element) {
  const label = ariaLabelOf(el);
  if (label) return label;
  let caption = "";
  if (isHTML(el, "figure")) {
    const fc = el.querySelector(":scope > figcaption") ?? el.querySelector("figcaption");
    caption = fc ? labelTextOf(fc, TEXT) : "";
  } else if (isHTML(el, "table")) {
    caption = el.caption ? labelTextOf(el.caption, TEXT) : "";
  } else if (isHTML(el, "img")) {
    caption = el.getAttribute("alt") ?? "";
  } else if (el.localName === "svg" && el.namespaceURI === SVG_NS) {
    caption = svgTitleOf(el);
  }
  if (oneLine(caption)) return oneLine(caption);
  const head = el.querySelector(REGION_HEADS);
  return head ? oneLine(labelTextOf(head, TEXT)) : "";
}

/** How long a nameless element's role or element name may be in its caption. */
const WHAT = 32;

/**
 * Give each nameless element of `infos` (no text and no caption: a board's key drawn as a shape,
 * an empty grid cell) a caption from what the page gives: its role, else its element name, its
 * place among the alike nameless elements on screen (its run: the same kind, element name, role
 * and class) and its size (docs/specs/m1-hints.md, "Follow-up: parts of a listening container").
 * Read only: no list takes a place or a size as input.
 * @param boxes  each element's box on screen, in the same order; null for one off screen, which
 *   has no place
 * @returns each element's place in its run, null for one that is named or off screen
 */
function describeNameless(
  els: Element[],
  infos: AgentElementInfo[],
  boxes: readonly ({ x: number; y: number; width: number; height: number } | null)[],
): (RunPlace | null)[] {
  const nameless = infos.map(
    (info) => info.kind !== "field" && info.kind !== "select" && info.text === "" && !info.caption,
  );
  const whatOf = (el: Element) => {
    const role = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
    return cap(/^[a-z]+$/.test(role) ? role : el.localName, WHAT);
  };
  const places = placeInRuns(
    els.map((el, i) => {
      const box = boxes[i];
      if (!nameless[i] || !box) return null;
      const cls = oneLine(el.getAttribute("class") ?? "");
      return { key: `${infos[i]?.kind}\n${whatOf(el)}\n${cls}`, rect: box };
    }),
  );
  els.forEach((el, i) => {
    const info = infos[i];
    if (!nameless[i] || !info) return;
    const b = el.getBoundingClientRect();
    info.caption = cap(namelessCaption(whatOf(el), places[i] ?? null, b), TEXT);
    // agent-browser-parity-2 behaviour 19: its line carries its box on screen as well.
    info.nameless = true;
  });
  return places;
}

/**
 * HTML elements that are always interactive content to Gecko: a click in one is not passed on to
 * the label around it (Element::IsInteractiveHTMLContent and its overrides, engine/dom/html/).
 */
const INTERACTIVE = new Set([
  "button",
  "details",
  "embed",
  "iframe",
  "label",
  "select",
  "textarea",
]);

/**
 * HTML elements that are interactive content to Gecko only with an attribute; any other element,
 * and any element outside HTML, is not.
 */
const INTERACTIVE_WITH = new Map([
  ["a", "href"],
  ["audio", "controls"],
  ["img", "usemap"],
  ["object", "usemap"],
  ["video", "controls"],
]);

/**
 * Whether `el` is interactive content as Gecko decides it (Element::IsInteractiveHTMLContent):
 * HTML only; an `a` only with an href, an `input` unless hidden.
 */
function isInteractive(el: Element) {
  if (!isHTMLElement(el)) return false;
  const name = el.localName;
  if (INTERACTIVE.has(name)) return true;
  if (name === "input") return (el as HTMLInputElement).type !== "hidden";
  const attr = INTERACTIVE_WITH.get(name);
  return attr !== undefined && el.hasAttribute(attr);
}

/**
 * The element's parent on a click event's path: the slot it is assigned to, else its parent,
 * and for a shadow root's child the root's host; null at the top.
 */
function pathParent(el: Element): Element | null {
  // The chrome-only slot: the web's assignedSlot hides a closed shadow root's (Gecko's event path
  // uses GetAssignedSlot, whatever the root's mode).
  const p = el.openOrClosedAssignedSlot ?? el.parentNode;
  if (p && isShadowRoot(p)) return p.host;
  return p && p.nodeType === 1 ? (p as Element) : null;
}

/**
 * What a click on `el` would reach that an agent may not click (F9): a text-like field, a
 * select, an editable root or a file field, else null.
 */
function fieldOf(el: Element | null | undefined) {
  if (!el) return null;
  if (isHTML(el, "input")) {
    if (el.type === "file") return "file";
    if (NO_VALUE.has(el.type) || el.type === "hidden") return null;
    return "text";
  }
  if (el.localName === "textarea") return "text";
  if (el.localName === "select") return "select";
  if (isHTMLElement(el) && el.isContentEditable) return "editable";
  return null;
}

/**
 * The control a click on `el` also activates: a `<label>`'s, when `el` is the label or plain
 * content inside it (a click on a label clicks or focuses its control).
 */
function labelledControl(el: Element): Element | null {
  // As HTMLLabelElement::PostHandleEvent: the nearest HTML label on the click's path takes it,
  // unless an element from the target up to that label is interactive content
  // (nsContentUtils::IsInInteractiveHTMLContent). A label of another namespace is no label.
  // The interactive check follows the flattened tree and stops where it ends (an element no
  // slot takes, a slot's own content while nodes are assigned to it): nothing above counts.
  let interactive = false;
  let flat = true;
  let label: Element | null = el;
  while (label && !isHTML(label, "label")) {
    if (flat) {
      interactive ||= isInteractive(label);
      flat = label.flattenedTreeParentNode !== null;
    }
    label = pathParent(label);
  }
  if (!isHTML(label, "label") || interactive) return null;
  const control = label.control && referenceTargetOf(label.control);
  return control && control !== el ? control : null;
}

/**
 * The element a label's `control` stands for. With dom.shadowdom.referenceTarget.enabled, a
 * shadow root can forward its host to an element inside it, and Gecko clicks or focuses the
 * element at the end of that chain (Element::ResolveReferenceTarget, followed as
 * HTMLLabelElement::GetLabeledElementInternal does), while `control` is retargeted to the host
 * in the label's tree (GetControlForBindings): no submit button and no field, so a submit or a
 * field behind it would go unjudged (security.md M28, M29). With the pref off a shadow root has
 * no `referenceTarget`, and `el` is returned as it is.
 */
function referenceTargetOf(el: Element): Element {
  let target = el;
  for (;;) {
    // `referenceTarget` exists only with the pref on (ShadowRoot.webidl).
    const root = target.openOrClosedShadowRoot as
      (ShadowRoot & { referenceTarget?: string | null }) | null;
    const id = root?.referenceTarget;
    if (!root || id === null || id === undefined) return target;
    const next = root.getElementById(id);
    // Gecko returns no control for a chain that ends in nothing, so this cannot be what it
    // clicks: fail closed. The throw refuses the click as a gone element (agentInspect), and
    // the check before the press clicks nothing.
    if (!next) throw new Error("a label's control forwards to no element");
    target = next;
  }
}

/**
 * One of a form's listed elements (`form.elements`) as the HTML control it is; null for a
 * form-associated custom element, whose name and value its page script holds: an Xray shows
 * neither.
 */
function listedControl(el: Element) {
  return (
    fieldElementOf(el) ??
    (isHTML(el, "button") || isHTML(el, "fieldset") || isHTML(el, "output") || isHTML(el, "object")
      ? el
      : null)
  );
}

/**
 * How many fields a submission by `submitter` sends (F15): the form's enabled, named controls,
 * checkboxes and radios only when checked, and of the buttons only the submitter, and the entries
 * none of them accounts for (a form-associated custom element's: unlistedEntriesOf).
 */
function fieldCount(form: HTMLFormElement, submitter: Submitter | null) {
  let n = unlistedEntriesOf(form).entries.length;
  for (const listed of form.elements) {
    const el = listedControl(listed);
    if (!el?.name || el.matches(":disabled") || el.closest("datalist")) continue;
    if (el.localName === "fieldset" || el.localName === "output" || el.localName === "object") {
      continue;
    }
    if (el.localName === "button" || BUTTON_TYPES.has(el.type)) {
      if (el === submitter) n++;
    } else if (isHTML(el, "input") && (el.type === "checkbox" || el.type === "radio")) {
      if (el.checked) n++;
    } else {
      n++;
    }
  }
  return n;
}

/** Input types whose `dirname` attribute sends one more entry (Gecko's
 * HTMLInputElement::IsAutoDirectionalityAssociated). */
const DIRNAME_TYPES = new Set([
  "hidden",
  "text",
  "search",
  "tel",
  "url",
  "email",
  "password",
  "submit",
  "reset",
  "button",
]);

/**
 * The names of the entries the form's own HTML fields (inputs, selects, text areas) send when no
 * button submits it, each as often as it is sent, as Gecko builds them (SubmitNamesValues in
 * engine/dom/html/HTMLInputElement.cpp, HTMLSelectElement.cpp, HTMLTextAreaElement.cpp, and
 * SubmitDirnameDir). Never more than Gecko sends: a name counted here hides an entry of that
 * name from unlistedEntriesOf. A field in a `datalist`, which Gecko sends, is left out, so that
 * its entry is left over and asks.
 */
function fieldEntryNames(form: HTMLFormElement): Map<string, number> {
  const names: Map<string, number> = new Map();
  const add = (name: string) => names.set(name, (names.get(name) ?? 0) + 1);
  for (const listed of form.elements) {
    const c = fieldElementOf(listed);
    if (!c || c.matches(":disabled") || c.closest("datalist")) continue;
    // Gecko reads the attribute, as the walk's `name` reflects it.
    const name = c.getAttribute("name") ?? "";
    if (!name) continue;
    if (isHTML(c, "select")) {
      for (const o of c.selectedOptions) if (!o.matches(":disabled")) add(name);
      continue;
    }
    if (isHTML(c, "input")) {
      // Without a submitter Gecko sends no button, and an image input is no listed element.
      if (BUTTON_TYPES.has(c.type)) continue;
      if ((c.type === "checkbox" || c.type === "radio") && !c.checked) continue;
      if (c.type === "file") {
        // An empty file field sends one empty file.
        for (let i = Math.max(1, c.files?.length ?? 0); i > 0; i--) add(name);
        continue;
      }
    }
    add(name);
    const dirname = c.getAttribute("dirname") ?? "";
    if (dirname && (isHTML(c, "textarea") || DIRNAME_TYPES.has(c.type))) add(dirname);
  }
  return names;
}

/**
 * Whether a script may run while the entries of `form` are built: a `formdata` listener or
 * handler on a node the event passes, which may add to, change or delete what the form sends
 * (HTMLFormElement::ConstructEntryList fires the event after the controls added theirs). The
 * path is taken generously: the form, its ancestors with the slots it and they are assigned to,
 * each shadow root and its host, the document and its window. A check that fails counts as one.
 */
function scriptBuildsEntries(form: HTMLFormElement) {
  const path: EventTarget[] = [];
  let node: Node | null = form;
  while (node) {
    path.push(node);
    /** The slot replaces the parent on an event's path. */
    const slot: Node | null =
      isElement(node) || isText(node) ? node.openOrClosedAssignedSlot : null;
    node = slot ?? node.parentNode ?? (isShadowRoot(node) ? node.host : null);
  }
  const win = form.ownerDocument?.defaultView;
  if (win) path.push(win);
  try {
    return path.some((t) => Services.els.hasListenersFor(t, "formdata"));
  } catch {
    return true;
  }
}

const isShadowRoot = (n: Node): n is ShadowRoot =>
  n.nodeType === 11 /* Node.DOCUMENT_FRAGMENT_NODE */ && "host" in n && !!n.host;

/**
 * What a submission of `form` sends that none of its HTML fields accounts for (docs/specs/
 * mcp-consequence.md K2, K3; issue #1053): the entries of form-associated custom elements, whose
 * name and value their page script holds (`ElementInternals.setFormValue`); an Xray shows
 * neither, and a FormData value sends entries under names of its own, whatever the element's.
 * Read from the entry list the submission builds (HTMLFormElement::ConstructEntryList, which
 * runs each control's SubmitNamesValues in C++: a custom element's entry is its stored value
 * under its `name` attribute, ElementInternals::SubmitNamesValues), made with this module's own
 * FormData, so that a page that replaces FormData or its iterators changes nothing here. Only
 * the names of those entries are kept, and whether each is a file: their values are never read
 * into a reply. Building the list fires `formdata` at the form, so it is built only when no
 * listener could run (scriptBuildsEntries); otherwise, or when building it fails, `unread` says
 * that what the form sends is not known whole, which asks.
 */
function unlistedEntriesOf(form: HTMLFormElement): {
  entries: { name: string; file?: true }[];
  unread: boolean;
} {
  if (scriptBuildsEntries(form)) return { entries: [], unread: true };
  let built: [string, FormDataEntryValue][];
  try {
    built = [...new FormData(form)];
  } catch (e) {
    console.error("vimma agent-checkpoint: the form's entries", e);
    return { entries: [], unread: true };
  }
  const left = fieldEntryNames(form);
  const entries: { name: string; file?: true }[] = [];
  for (const [name, value] of built) {
    const n = left.get(name) ?? 0;
    if (n > 0) left.set(name, n - 1);
    else entries.push(typeof value === "string" ? { name } : { name, file: true });
  }
  return { entries, unread: false };
}

/**
 * Where a submission by `submitter` (or by the form's own script, without one) goes: the
 * button's `formmethod` and `formaction` when it has them, else the form's (F15). A button's
 * `formAction` is the document's URL when it has no attribute, so the attribute decides.
 */
export function destinationOf(
  form: HTMLFormElement,
  submitter?: Submitter | null,
): { method: string; action: string } {
  const method = submitter?.hasAttribute("formmethod") ? submitter.formMethod : form.method;
  const action = submitter?.hasAttribute("formaction") ? submitter.formAction : form.action;
  return { method: String(method ?? ""), action: cap(action, ACTION) };
}

/**
 * The submit control a click on `el` presses, and its form: `el` itself, the button it is
 * inside, or its label's control (F15).
 */
export function submitOf(
  el: Element,
): { submitter: Submitter; form: HTMLFormElement; method: string; action: string } | null {
  const candidates = [el, el.closest("button"), labelledControl(el)];
  for (const c of candidates) {
    // Only a button or an input submits (core isSubmitControl).
    const submitter = isHTML(c, "button") || isHTML(c, "input") ? c : null;
    const form = submitter ? formOf(submitter) : null;
    if (!submitter || !form) continue;
    const { method, action } = destinationOf(form, submitter);
    const control = { localName: submitter.localName, type: submitter.type, inForm: true, method };
    if (!isSubmitControl(control)) continue;
    return { submitter, form, method, action };
  }
  return null;
}

export type Submitter = HTMLButtonElement | HTMLInputElement;

const XLINK = "http://www.w3.org/1999/xlink";

/**
 * The address of the link a click on `el` follows, resolved: an HTML `a` or `area` with an
 * href, or an SVG `a` with `href` or `xlink:href`, the element or one around it; else null.
 */
function linkHrefOf(el: Element): string | null {
  for (
    let node = el.closest("a, area");
    node;
    node = node.parentElement?.closest("a, area") ?? null
  ) {
    if (isHTML(node, "a") || isHTML(node, "area")) {
      if (node.hasAttribute("href")) return node.href;
      continue;
    }
    const raw = node.getAttribute("href") ?? node.getAttributeNS(XLINK, "href");
    if (raw === null) continue;
    try {
      return new URL(raw, node.baseURI).href;
    } catch {
      return raw; // not a URL: the parent refuses what it cannot parse
    }
  }
  return null;
}

/** What actTargetOf answers; the parent checks it again (core parseActTarget). */
export type ActTargetRaw = {
  alive: boolean;
  hidden?: true;
  kind?: string;
  text?: string;
  type?: string;
  disabled?: true;
  field?: string;
  href?: string;
  submit?: { method: string; action: string; fields: number };
};

/**
 * Whether the page renders `el` now (agent-browser-parity behaviour 4): its frame's embedding
 * element is shown, and it, or its first child as for a link around a floated image or one drawn
 * with `display: contents` (hint-collect's visibleRect), is displayed and visible with a box of
 * at least one pixel. Off screen counts as rendered; transparency does not hide it, since pages
 * draw their own controls over a transparent native one.
 */
function renderedNow(el: Element): boolean {
  // Styles of the parent document's <iframe> do not reach this document's checks: each embedder
  // in this process is checked as the element is (checkVisibility flushes its styles), and one
  // in another process through the flag Firefox sets on the frame's browsing context, which
  // follows the embedder's style once that document has flushed it (nsSubDocumentFrame).
  for (
    let win: Window | null = el.ownerDocument.defaultView;
    win;
    win = win.parent === win ? null : win.parent
  ) {
    const embedder = win.frameElement;
    if (embedder) {
      if (!embedder.checkVisibility({ visibilityProperty: true })) return false;
    } else {
      const bc = win.browsingContext as BrowsingContext & {
        isUnderHiddenEmbedderElement?: boolean;
      };
      if (bc?.isUnderHiddenEmbedderElement) return false;
      break;
    }
  }
  for (const source of [el, el.firstElementChild]) {
    // A display: contents element has no box of its own, so checkVisibility is false for it.
    if (!source?.checkVisibility({ visibilityProperty: true })) continue;
    for (const r of source.getClientRects()) if (r.width >= 1 && r.height >= 1) return true;
  }
  return false;
}

/**
 * The element now, as a click on it would find it (F4, F9, F10, F15), for core's
 * `parseActTarget`: its kind and text, whether it is disabled, a field the click would reach,
 * the link it would follow, and the form it would submit.
 */
export function actTargetOf(el: Element | null | undefined): ActTargetRaw {
  if (!el?.isConnected) return { alive: false };
  const kind = kindOf(el);
  const out: ActTargetRaw = { alive: true, kind, text: cap(textOf(el, kind), TEXT) };
  if (!renderedNow(el)) out.hidden = true;
  if (isHTML(el, "input") || isHTML(el, "button")) out.type = cap(el.type, 32);
  if (el.matches(":disabled")) out.disabled = true;
  const field = fieldOf(el) ?? fieldOf(labelledControl(el));
  if (field) out.field = field;
  const href = linkHrefOf(el);
  if (href !== null) out.href = cap(href, ACTION);
  const submit = submitOf(el);
  if (submit) {
    out.submit = {
      method: submit.method,
      action: submit.action,
      fields: fieldCount(submit.form, submit.submitter),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// `vimma_inspect` (docs/specs/agent-browser-parity.md P22; security.md M105).

/** `s` in at most `max` code points, `…` the last when cut: core's AGENT_INSPECT counts them. */
function capPoints(s: string, max: number) {
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}

/**
 * The fixed facts about `el` an agent's `vimma_inspect` reads, for core's `parseInspectReply`:
 * its tag; INSPECT_ATTRIBUTES and its `aria-*` attributes (at most AGENT_INSPECT.aria, the rest
 * counted); its box in this frame's viewport; whether it is rendered now (renderedNow); and
 * INSPECT_STYLES as computed. Never a value, text or anything the agent names: the lists are
 * fixed here. A sensitive field (secretOf, or a rich text editor that says it is one) is named
 * as such and gives only INSPECT_SECRET_ARIA, never `aria-value*` or an aria- text of the page's.
 */
export function inspectFactsOf(el: Element | null | undefined) {
  const caps = AGENT_INSPECT;
  if (!el?.isConnected) return { alive: false as const };
  const secret =
    secretOf(el) ?? (isEditingHost(el) ? editorSecretOfElement(el) : null) ?? undefined;
  const attributes: Record<string, string> = {};
  for (const name of INSPECT_ATTRIBUTES) {
    const raw = el.getAttribute(name);
    if (raw === null) continue;
    if (name === "href") {
      let href = raw;
      try {
        href = new URL(raw, el.baseURI).href;
      } catch {
        // not a URL: given as written, which the parent shows as an address
      }
      // Not cut with a mark: core's agentUrl strips the user name and password before it cuts,
      // and reads one character past four times its shown length as a sign that it was cut.
      attributes.href = href.slice(0, caps.href);
    } else {
      attributes[name] = capPoints(raw, caps.value);
    }
  }
  let aria = 0;
  let left = 0;
  for (const attr of el.attributes) {
    const name = attr.name;
    if (!ARIA_ATTRIBUTE.test(name)) continue;
    if (secret && !INSPECT_SECRET_ARIA.includes(name)) continue;
    if (aria >= caps.aria) {
      left++;
      continue;
    }
    aria++;
    attributes[name] = capPoints(attr.value, caps.value);
  }
  const styles: Record<string, string> = {};
  const computed = el.ownerDocument.defaultView?.getComputedStyle(el);
  for (const name of INSPECT_STYLES) {
    styles[name] = capPoints(computed?.getPropertyValue(name) ?? "", caps.style);
  }
  const r = el.getBoundingClientRect();
  const whole = (n: number, min: number) =>
    Number.isFinite(n) ? Math.max(min, Math.min(1_000_000, Math.round(n))) : 0;
  return {
    alive: true as const,
    tag: capPoints(el.localName, caps.tag),
    attributes,
    styles,
    box: {
      x: whole(r.x, -1_000_000),
      y: whole(r.y, -1_000_000),
      width: whole(r.width, 0),
      height: whole(r.height, 0),
    },
    visible: renderedNow(el),
    ...(secret ? { secret } : {}),
    ...(left ? { left: Math.min(left, INSPECT_LEFT_MAX) } : {}),
  };
}

// ---------------------------------------------------------------------------------------------
// `vimma_fill` (docs/specs/mcp-forms.md F12-F14; security.md M27).

/**
 * Why a field is sensitive now (F6), or null: `password` when it is or was ever a password field
 * or the page draws it as dots, `code` or `card` by its autocomplete field name, `card` when form
 * autofill's heuristics infer a payment card field for it, or every field of its group when they
 * fail.
 */
export function secretOf(el: Element): "password" | "code" | "card" | null {
  if (!["input", "select", "textarea"].includes(el.localName)) return null;
  if (plainlySensitive(el)) {
    let name = "";
    try {
      name = String(autocompleteOf(el) ?? "");
    } catch {
      // no autocomplete info: a password field by its type or its dots
    }
    if (name === "one-time-code") return "code";
    return name.startsWith("cc-") ? "card" : "password";
  }
  return cardFields([el]).has(el) ? "card" : null;
}

/**
 * What a field is to a fill (F12, F13): how it would be set, or what it is instead.
 */
function fillFieldOf(el: Element | null | undefined) {
  if (!el) return "none";
  if (isHTML(el, "input")) {
    if (el.type === "file") return "file";
    if (el.type === "hidden") return "hidden";
    if (el.type === "checkbox" || el.type === "radio") return el.type;
    return BUTTON_TYPES.has(el.type) ? "none" : "text";
  }
  if (isHTML(el, "textarea")) return "textarea";
  if (isHTML(el, "select")) return "select";
  return isEditingHost(el) ? "editable" : "none";
}

/**
 * Whether `el` is the root of a rich text editor: editable, under no editable parent in the
 * flattened tree. An element inside an editor is part of that editor's text, and is never
 * filled on its own (agent-browser-parity P15): the editor's name and secrecy are its root's.
 */
function isEditingHost(el: Element): el is HTMLElement {
  if (!isHTMLElement(el) || !el.isContentEditable) return false;
  const parent = el.flattenedTreeParentNode;
  return !(parent && isHTMLElement(parent as Element) && (parent as HTMLElement).isContentEditable);
}

/** A select's options that the user can choose. */
function choosable(select: HTMLSelectElement) {
  // `:disabled` counts a disabled group too, which the user cannot choose from either.
  return [...select.options].filter((o) => !o.matches(":disabled"));
}

/**
 * The option of a select that a fill's value names: by its value, else by its exact text.
 * Disabled options are never chosen, as the user cannot choose them.
 */
function optionOf(select: HTMLSelectElement, value: string) {
  const options = choosable(select);
  return options.find((o) => o.value === value) ?? options.find((o) => o.text === value) ?? null;
}

/**
 * Whether a text input takes `value` as it is (F13): a date, number or color input empties a
 * value that does not parse, an email or URL input trims it. A detached input of the same type
 * in the same document tells, without touching the page's field or running page code.
 */
function inputTakes(input: HTMLInputElement, value: string) {
  const probe = input.ownerDocument.createElement("input");
  probe.type = input.type;
  // A range clamps to its bounds and step, an email field with `multiple` takes a list.
  for (const name of ["min", "max", "step", "multiple"]) {
    const v = input.getAttribute(name);
    if (v !== null) probe.setAttribute(name, v);
  }
  probe.value = value;
  return probe.value === value;
}

/**
 * The form's default submission (F15): where its first submit button, or the form itself when
 * it has none, sends it, and how many fields it sends; null when it only closes a dialog or its
 * default button is disabled, which no implicit submission passes.
 */
export function defaultSubmitOf(
  form: HTMLFormElement,
): { submitter: Submitter | null; method: string; action: string; fields: number } | null {
  let submitter: Submitter | null = null;
  for (const e of form.elements) {
    if (
      (isHTML(e, "button") && e.type === "submit") ||
      (isHTML(e, "input") && (e.type === "submit" || e.type === "image"))
    ) {
      submitter = e;
      break;
    }
  }
  if (submitter?.matches(":disabled")) return null;
  const { method, action } = destinationOf(form, submitter);
  if (method === "dialog") return null;
  return { submitter, method, action, fields: fieldCount(form, submitter) };
}

/** What fillTargetOf answers; the parent checks it again (core parseFillTarget). */
export type FillTargetRaw = {
  alive: boolean;
  hidden?: true;
  kind?: string;
  field?: string;
  type?: string;
  name?: string;
  caption?: string;
  autocomplete?: string;
  secret?: "password" | "code" | "card";
  readonly?: true;
  disabled?: true;
  checked?: boolean;
  accepts?: boolean;
  options?: { value: string; text: string }[];
  more?: number;
  submit?: { method: string; action: string; fields: number };
};

/**
 * A field now, as a fill with `value` would find it (F4, F6, F12, F13), for core's
 * `parseFillTarget`: its kind, how it is set, why it is sensitive, its state, whether it takes
 * the value, and its form's default submission.
 */
export function fillTargetOf(el: Element | null | undefined, value: unknown): FillTargetRaw {
  if (!el?.isConnected) return { alive: false };
  const kind = kindOf(el);
  const field = fillFieldOf(el);
  const control = fieldElementOf(el);
  const out: FillTargetRaw = { alive: true, kind, field };
  if (!renderedNow(el)) out.hidden = true;
  if (isHTML(el, "input")) out.type = cap(el.type, 32);
  else if (el.localName === "textarea") out.type = "textarea";
  if (["input", "select", "textarea"].includes(el.localName)) {
    if (control?.name) out.name = cap(control.name, TEXT);
    const caption = cap(textOf(el, kind) || captionOf(el), TEXT);
    if (caption) out.caption = caption;
    try {
      const auto = String(autocompleteOf(el) ?? "");
      if (auto) out.autocomplete = cap(auto, 64);
    } catch {
      // no autocomplete info
    }
    const secret = secretOf(el);
    if (secret) out.secret = secret;
    if (control && !isHTML(control, "select") && control.readOnly) out.readonly = true;
  }
  if (field === "editable" && isHTMLElement(el)) {
    // agent-browser-parity P15: an editor has no label element, type or autocomplete Firefox
    // reads; its name, placeholder and dots say what it is.
    const caption = cap(editorCaptionOf(el), TEXT);
    if (caption) out.caption = caption;
    const auto = sensitiveAutocompleteOf(el);
    if (auto) out.autocomplete = cap(auto, 64);
    const secret = editorSecretOfElement(el);
    if (secret) out.secret = secret;
    if (el.getAttribute("aria-readonly") === "true") out.readonly = true;
    if (el.getAttribute("aria-disabled") === "true") out.disabled = true;
  }
  if (el.matches(":disabled")) out.disabled = true;
  if (isHTML(el, "input") && (field === "checkbox" || field === "radio")) out.checked = el.checked;
  if (typeof value === "string") {
    if (field === "text" && isHTML(el, "input")) out.accepts = inputTakes(el, value);
    else if (field === "select" && isHTML(el, "select")) {
      out.accepts = !!optionOf(el, value);
      // agent-browser-parity behaviour 5: the options the refusal names, as a user could pick.
      if (!out.accepts) {
        const options = choosable(el);
        out.options = options.slice(0, SELECT_OPTIONS).map((o) => ({
          value: cap(o.value, TEXT),
          text: cap(o.text, TEXT),
        }));
        if (options.length > SELECT_OPTIONS) out.more = options.length - SELECT_OPTIONS;
      }
    } else if (field === "textarea" || field === "editable") out.accepts = true;
  }
  const form = control ? formOf(control) : null;
  const submit = form ? defaultSubmitOf(form) : null;
  if (submit) {
    out.submit = { method: submit.method, action: submit.action, fields: submit.fields };
  }
  return out;
}

/**
 * Sets a field as the user would (F12; security.md M27): text with `setUserInput`, which fires
 * `input` and `change` without focus; a select's option, then the select's own end of a user's
 * choice, which fires them as its popup does; a checkbox or radio with `click()` when its state
 * differs; a rich text editor's text through Firefox's editor (insertInto). Nothing is focused
 * and no key event is sent. A file field or a sensitive field is never set, whatever the caller
 * checked before.
 * @returns whether the field holds the value afterwards (the page may put it back)
 */
export function fillField(el: Element, value: string | boolean): boolean {
  if (secretOf(el)) return false;
  if (fillFieldOf(el) === "editable") {
    if (!isHTMLElement(el) || typeof value !== "string" || editorSecretOfElement(el)) return false;
    return insertInto(el, value);
  }
  // fillFieldOf's kinds: a text input or a text area, a select, a checkbox or radio input.
  const field = fillFieldOf(el);
  if (field === "text" || field === "textarea") {
    const text = isHTML(el, "input") || isHTML(el, "textarea") ? el : null;
    if (!text || typeof value !== "string") return false;
    text.setUserInput(value);
    return text.value === value;
  }
  if (field === "select" && isHTML(el, "select")) {
    if (typeof value !== "string") return false;
    const option = optionOf(el, value);
    if (!option) return false;
    // A multiple select gets that option alone, as the question showed it, not one more.
    const others = [...el.options].filter((o) => o !== option && o.selected);
    const changed = !option.selected || others.length > 0;
    for (const o of others) o.selected = false;
    option.selected = true;
    el.userFinishedInteracting(changed);
    return option.selected && el.selectedOptions.length === 1;
  }
  if ((field === "checkbox" || field === "radio") && isHTML(el, "input")) {
    if (typeof value !== "boolean") return false;
    if (el.checked !== value) el.click();
    return el.checked === value;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// `vimma_press` (docs/specs/agent-browser-parity.md P16; security.md M108).

/**
 * The input types Firefox submits the form of on Enter (HTMLInputElement::PostHandleEvent,
 * Firefox 162): the single-line text controls, the date and time inputs, a checkbox and a radio.
 */
const ENTER_SUBMITS = new Set([
  "text",
  "email",
  "search",
  "tel",
  "url",
  "number",
  "password",
  "date",
  "time",
  "month",
  "week",
  "datetime-local",
  "checkbox",
  "radio",
]);

/** nsIFormControl::IsSingleLineTextControl(false): a form with more than one and no button
 * submits nothing on Enter (HTMLFormElement::ImplicitSubmissionIsDisabled). */
const SINGLE_LINE = new Set([
  "text",
  "email",
  "search",
  "tel",
  "url",
  "number",
  "month",
  "week",
  "password",
]);

/**
 * The submission Enter in `el` makes when the page does not prevent it, as Firefox makes it
 * (HTMLInputElement::MaybeSubmitForm): its form's default button's, or, when the form has none
 * and `el`'s is its only single-line text control, the form's own; null for anything else.
 */
export function enterSubmitOf(el: Element) {
  if (!isHTML(el, "input") || !ENTER_SUBMITS.has(el.type)) return null;
  const form = formOf(el);
  const submit = form ? defaultSubmitOf(form) : null;
  if (!form || !submit) return null;
  if (!submit.submitter) {
    let lines = 0;
    for (const e of form.elements) if (isHTML(e, "input") && SINGLE_LINE.has(e.type)) lines++;
    if (lines !== 1) return null;
  }
  return { ...submit, form };
}

/** The root of the rich text editor `el` is in or is, else null. */
function editorRootOf(el: Element): HTMLElement | null {
  if (!isHTMLElement(el) || !el.isContentEditable) return null;
  let root: HTMLElement = el;
  for (;;) {
    const parent = root.flattenedTreeParentNode;
    if (!parent || !isHTMLElement(parent as Element) || !(parent as HTMLElement).isContentEditable)
      return root;
    root = parent as HTMLElement;
  }
}

/**
 * The secret a key to `el` would reach (F6; P15): the element's own as a fill reads it, that of
 * the control of the `<label>` it is in, or that of the rich text editor it is part of, whose
 * root's name says whether it is a secret; null when none is.
 */
function pressSecretOf(el: Element): "password" | "code" | "card" | null {
  for (const reached of [el, labelledControl(el), editorRootOf(el)]) {
    if (!reached) continue;
    const secret =
      secretOf(reached) ??
      (isHTML(reached, "input") && reached.type === "password" ? "password" : null) ??
      (isEditingHost(reached) ? editorSecretOfElement(reached) : null);
    if (secret) return secret;
  }
  return null;
}

/**
 * The address of the link `el` is in, as an Enter keypress at it reaches one: the nearest link
 * on its flattened tree path, through shadow roots, since the key's events are composed and
 * Firefox follows the first link they pass (Element::PostHandleEventForLinks); null for none.
 */
function pressLinkOf(el: Element): string | null {
  for (let node: Node | null = el; node; node = node.flattenedTreeParentNode) {
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const e = node as Element;
    if (e.localName !== "a" && e.localName !== "area") continue;
    if (!e.hasAttribute("href") && !e.hasAttributeNS(XLINK, "href")) continue;
    return linkHrefOf(e) ?? "";
  }
  return null;
}

/** What pressTargetOf answers; the parent checks it again (core parsePressTarget). */
export type PressTargetRaw = ActTargetRaw & { secret?: "password" | "code" | "card" };

/**
 * The element now, as an agent's key to it would find it (P16), for core's
 * `parsePressTarget`: a click's account of it (actTargetOf) without the form a click would
 * submit, with the link an Enter at it would follow; the secret it reaches; and for Enter, the
 * submission Enter in it makes (enterSubmitOf).
 */
export function pressTargetOf(el: Element | null | undefined, key: unknown): PressTargetRaw {
  const out: PressTargetRaw = actTargetOf(el);
  if (!el || !out.alive) return out;
  delete out.submit;
  // Kept for the parent's refusal of Enter in a link (core pressRefusal).
  const href = pressLinkOf(el);
  if (href === null) delete out.href;
  else out.href = cap(href, ACTION);
  const secret = pressSecretOf(el);
  if (secret) out.secret = secret;
  const submit = key === "Enter" ? enterSubmitOf(el) : null;
  if (submit) {
    out.submit = { method: submit.method, action: submit.action, fields: submit.fields };
  }
  return out;
}

/**
 * What names a rich text editor (agent-browser-parity P15): its accessible label, title or
 * placeholder, the first a page gives. Never its text, which is what the user wrote.
 */
function editorCaptionOf(el: HTMLElement) {
  for (const words of [
    ariaLabelOf(el),
    el.getAttribute("title"),
    el.getAttribute("aria-placeholder"),
    el.getAttribute("placeholder"),
    el.getAttribute("data-placeholder"),
  ]) {
    const line = oneLine(words ?? "");
    if (line) return line;
  }
  return "";
}

/**
 * The sensitive autocomplete field name an editor's own `autocomplete` attribute gives (F6),
 * or "": Firefox parses it only on form fields, so its tokens are read as written.
 */
function sensitiveAutocompleteOf(el: Element) {
  const tokens = (el.getAttribute("autocomplete") ?? "").trim().toLowerCase().split(/\s+/);
  return tokens.find((t) => isSensitiveAutocomplete(t)) ?? "";
}

/**
 * Why a rich text editor is a secret a fill never sets (F6; P15; security.md M27), or null:
 * drawn as dots, a sensitive `autocomplete`, or a name, placeholder, id or `name` that says
 * password, one-time code or card (core's editorSecretOf). A doubt in reading its style counts
 * as dots.
 */
function editorSecretOfElement(el: HTMLElement): "password" | "code" | "card" | null {
  try {
    const masked = el.ownerDocument.defaultView
      ?.getComputedStyle(el)
      ?.getPropertyValue("-webkit-text-security");
    if (masked && masked !== "none") return "password";
  } catch {
    return "password";
  }
  const auto = sensitiveAutocompleteOf(el);
  if (auto === "one-time-code") return "code";
  if (auto) return auto.startsWith("cc-") ? "card" : "password";
  const words = [
    editorCaptionOf(el),
    el.getAttribute("aria-label"),
    el.getAttribute("aria-placeholder"),
    el.getAttribute("placeholder"),
    el.getAttribute("data-placeholder"),
    el.getAttribute("title"),
    el.getAttribute("name"),
    el.id,
  ]
    .filter(Boolean)
    .join(" ");
  return editorSecretOf(cap(words, 4 * TEXT)) ?? null;
}

/** A rich text editor's text as a fill compares it with its value: as rendered, lines kept. */
function editorText(el: HTMLElement) {
  // A block editor ends its last line with a <br> that innerText reads as a line break.
  return el.innerText.replace(/\n$/, "");
}

/**
 * Sets the text of the rich text editor `host` to `value` as the user's typing would replace
 * it (agent-browser-parity P15; security.md M27): its contents are selected and Firefox's own
 * editor of the document inserts the value over them (nsIEditor.insertText, or deleteSelection
 * for an empty value). That is the path a typed key takes once the key is handled
 * (EditorBase::InsertTextAsAction): a trusted `beforeinput`, which the page's editor may take
 * over, then the change as one undoable transaction and a trusted `input`, all of type
 * insertText. The value goes in as text, never as markup. No key event is sent and nothing is
 * focused; the page's own selection is put back after it, so a caret it kept elsewhere stays.
 * @returns whether the editor's text is the value afterwards (the page may have done otherwise)
 */
function insertInto(host: HTMLElement, value: string): boolean {
  const win = host.ownerDocument.defaultView;
  const sel = host.ownerDocument.getSelection();
  // The HTMLEditor of a document with an editable region (Document::EditingStateChanged).
  const editor = win?.docShell?.editor;
  if (!sel || !editor || !isEditingHost(host)) return false;
  const saved: Range[] = [];
  for (let i = 0; i < sel.rangeCount; i++) saved.push(sel.getRangeAt(i).cloneRange());
  const fm = Services.focus;
  const focused = fm.getFocusedElementForWindow(win, false, {});
  try {
    // A selection the API puts in an editing host focuses it
    // (Selection::StyledRanges::MaybeFocusCommonEditingHost): the focus is given back below.
    sel.selectAllChildren(host);
    if (value) editor.insertText(value);
    else editor.deleteSelection(Ci.nsIEditor.eNone, Ci.nsIEditor.eStrip);
  } finally {
    // The ranges first: one put back in an editing host focuses it again, so the focus is last.
    sel.removeAllRanges();
    for (const r of saved) {
      if (r.startContainer.isConnected && r.endContainer.isConnected) sel.addRange(r);
    }
    if (fm.getFocusedElementForWindow(win, false, {}) !== focused) {
      if (focused?.isConnected) fm.setFocus(focused, fm.FLAG_NOSCROLL);
      else fm.clearFocus(win);
    }
  }
  return editorText(host) === value;
}

/** Elements a page shows as a dialog of its own, not the browser's tab-modal ones. */
const PAGE_DIALOGS = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

/** Elements whose text is code or markup, not text the page shows. */
const NOT_SHOWN = new Set(["script", "style", "noscript", "template"]);

/**
 * The page's text in `doc`, outside scripts and styles, as its length and a 32-bit FNV-1a hash:
 * enough to tell that it changed, without keeping a copy of a large page between polls.
 */
function textMark(doc: Document) {
  if (!doc.body) return "";
  const walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
  let hash = 0x811c9dc5;
  let length = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (NOT_SHOWN.has(node.parentElement?.localName ?? "")) continue;
    const text = (node as Text).data;
    length += text.length;
    for (let i = 0; i < text.length; i++) {
      hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    }
  }
  return `${length}:${hash >>> 0}`;
}

/**
 * What a click could change in place in `doc` (#510), to compare with `pageChanges` after it:
 * the clicked element and the other listed elements as `vimma_elements` describes them (no
 * sensitive value, M31) and whether each is shown, the page's text, its visible dialogs, and
 * the state of the clicked element's widget and of the focused element (#2618).
 * Kept in this process: the parent only ever gets the words of `pageChanges` and indexes into
 * `listed`.
 * @param listed  undefined: gone
 * @param clicked  its index in `listed`
 */
export function pageMarks(doc: Document, listed: (Element | undefined)[], clicked: number) {
  const live = listed.filter((el) => el?.isConnected) as Element[];
  const { elements } = describeAgentElements(live, undefined, undefined, { state: false });
  const described: Map<Element, string> = new Map();
  live.forEach((el, i) => {
    const shown = el.checkVisibility?.() ?? true;
    described.set(el, JSON.stringify([elements[i], shown]));
  });
  const markOf = (el: Element | undefined) => (el && described.get(el)) ?? "gone";
  const focus = focusedIn(doc);
  return {
    els: listed,
    clicked: markOf(listed[clicked]),
    listed: listed.filter((_, i) => i !== clicked).map(markOf),
    text: textMark(doc),
    dialogs: new Set(
      [...doc.querySelectorAll(PAGE_DIALOGS)].filter((el) => el.checkVisibility?.() ?? true),
    ),
    focus,
    states: watchedStates(listed[clicked]?.isConnected ? listed[clicked] : null, focus),
  };
}

/**
 * Which parts of the page changed since `before` (#510), in core's fixed words
 * (FRAME_CHANGES): a dialog counts when one is shown that was not before. A widget's state
 * (#2618) is compared on the elements watched before the step; `on` are the indexes in the
 * list of the elements it turned selected, checked or pressed, `focused` the one the focus or
 * the active item moved to.
 */
export function pageChanges(
  before: ReturnType<typeof pageMarks>,
  now: ReturnType<typeof pageMarks>,
): { changed: string[]; on: number[]; focused: number | null } {
  const changed = [];
  if (now.clicked !== before.clicked) changed.push("element");
  if (now.listed.some((mark, i) => mark !== before.listed[i])) changed.push("elements");
  if (now.text !== before.text) changed.push("text");
  if ([...now.dialogs].some((el) => !before.dialogs.has(el))) changed.push("dialog");
  const kinds = new Set<string>();
  const turnedOn: Element[] = [];
  let active: Element | null = null;
  for (const [el, was] of before.states) {
    if (!el.isConnected) continue;
    const is = stateOf(el);
    for (const kind of STATE_KINDS) {
      if (is[kind] === was[kind]) continue;
      kinds.add(kind);
      if (kind === "focus") active = activeDescendant(el) ?? active;
      else if (TURNED_ON.has(kind) && !isOn(kind, was[kind]) && isOn(kind, is[kind])) {
        turnedOn.push(el);
      }
    }
  }
  if (now.focus !== before.focus) {
    kinds.add("focus");
    active = (now.focus && activeDescendant(now.focus)) ?? now.focus;
  }
  changed.push(...STATE_KINDS.filter((k) => kinds.has(k)));
  const indexOf = (el: Element | null) => (el ? before.els.indexOf(el) : -1);
  const on = [...new Set(turnedOn.map(indexOf).filter((i) => i >= 0))].slice(0, MAX_TURNED_ON);
  const focused = kinds.has("focus") ? indexOf(active) : -1;
  return { changed, on, focused: focused >= 0 ? focused : null };
}

// ---------------------------------------------------------------------------------------------
// A widget's state (#2618): what a key or a click on a WAI-ARIA widget changes without a word of
// text, such as an option's aria-selected. Watched on the element of the step, the widget around
// it, the widget's items, an element it controls, and the focused element, within a fixed bound.

/** The kinds of state compared, in core's words (STATE_CHANGES). */
const STATE_KINDS = ["selected", "checked", "expanded", "pressed", "value", "focus"] as const;
type StateKind = (typeof STATE_KINDS)[number];
/** The kinds whose element the result names when one turned on (core TURNED_ON). */
const TURNED_ON: Set<StateKind> = new Set(["selected", "checked", "pressed"]);
/** At most this many indexes in `on` (core MAX_TURNED_ON). */
const MAX_TURNED_ON = 5;
/** Composite widgets whose items a key moves between (WAI-ARIA 1.2, composite roles). */
const WIDGET_ROLES = new Set([
  "listbox",
  "menu",
  "menubar",
  "tablist",
  "tree",
  "treegrid",
  "grid",
  "radiogroup",
  "toolbar",
  "combobox",
]);
/** The items of a widget whose state is watched. */
const WIDGET_ITEMS =
  '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], ' +
  '[role="tab"], [role="treeitem"], [role="row"], [role="gridcell"], [role="radio"], ' +
  '[role="checkbox"], [role="switch"], option, input[type="checkbox"], input[type="radio"]';
/** How far up from an element its widget is looked for. */
const WIDGET_UP = 8;
/** At most this many items of a widget are watched, of the first nodes walked. */
const WIDGET_ITEMS_MAX = 200;
const WIDGET_WALK_MAX = 2000;
/** At most this many ids of aria-controls or aria-owns are followed. */
const CONTROLS_MAX = 4;

/** The focused element of `doc`, inside the shadow trees it is in. */
function focusedIn(doc: Document): Element | null {
  let el = doc.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el && el !== doc.body && el !== doc.documentElement ? el : null;
}

/** The element `el`'s aria-activedescendant names, in its own tree. */
function activeDescendant(el: Element): Element | null {
  const id = el.getAttribute("aria-activedescendant");
  const root = el.getRootNode() as Document | ShadowRoot;
  return id && typeof root.getElementById === "function" ? root.getElementById(id) : null;
}

/** The composite widget around `el`, itself included, within WIDGET_UP steps. */
function widgetOf(el: Element): Element | null {
  let at: Element | null = el;
  for (let i = 0; at && i <= WIDGET_UP; i++) {
    if (at.localName === "select" || WIDGET_ROLES.has(at.getAttribute("role") ?? "")) return at;
    at = at.parentElement ?? ((at.getRootNode() as ShadowRoot).host || null);
  }
  return null;
}

/** The elements `el`'s aria-controls and aria-owns name, such as a combobox's list box. */
function controlledBy(el: Element): Element[] {
  const root = el.getRootNode() as Document | ShadowRoot;
  if (typeof root.getElementById !== "function") return [];
  const ids = `${el.getAttribute("aria-controls") ?? ""} ${el.getAttribute("aria-owns") ?? ""}`;
  return ids
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, CONTROLS_MAX)
    .map((id) => root.getElementById(id))
    .filter((c): c is HTMLElement => !!c);
}

/** The state of each element watched for a step on `target`, with `focus` the focused one. */
function watchedStates(target: Element | null, focus: Element | null) {
  const states: Map<Element, Record<StateKind, string>> = new Map();
  const watch = (el: Element | null) => {
    if (el && !states.has(el)) states.set(el, stateOf(el));
  };
  // A set: the step's element and the focused one are often in the same widget.
  const widgets: Set<Element> = new Set();
  for (const el of [target, focus]) {
    if (!el) continue;
    watch(el);
    for (const w of [widgetOf(el), ...controlledBy(el)]) if (w) widgets.add(w);
  }
  for (const widget of widgets) {
    watch(widget);
    let items = 0;
    let walked = 0;
    const walker = widget.ownerDocument.createTreeWalker(widget, 1 /* SHOW_ELEMENT */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (++walked > WIDGET_WALK_MAX || items >= WIDGET_ITEMS_MAX) break;
      if ((node as Element).matches(WIDGET_ITEMS)) {
        watch(node as Element);
        items++;
      }
    }
  }
  return states;
}

/**
 * `el`'s state of each kind, as a string only compared in this process: its ARIA states, and
 * those its HTML element keeps as properties (a checkbox's checked, an option's selected, a
 * field's value). A field's value is never sent, only that it changed, and a sensitive field's
 * is not read (M31).
 */
function stateOf(el: Element): Record<StateKind, string> {
  const a = (name: string) => el.getAttribute(name) ?? "";
  const input = isHTML(el, "input") ? el : null;
  return {
    selected: `${a("aria-selected")}|${a("aria-current")}|${isHTML(el, "option") ? el.selected : ""}`,
    checked: `${a("aria-checked")}|${input ? `${input.checked}${input.indeterminate}` : ""}`,
    expanded: `${a("aria-expanded")}|${el.localName === "details" ? el.hasAttribute("open") : ""}`,
    pressed: a("aria-pressed"),
    value:
      `${a("aria-valuenow")}|${a("aria-valuetext")}|` +
      // M31: a password, card or one-time-code field's value is not read, even to compare.
      ((input || isHTML(el, "select") || isHTML(el, "textarea")) && !plainlySensitive(el)
        ? (el as HTMLInputElement).value
        : ""),
    focus: a("aria-activedescendant"),
  };
}

/** Whether a state of `kind` as `stateOf` wrote it is on: selected, current, checked, pressed. */
function isOn(kind: StateKind, state: string) {
  const [aria, other, prop] = state.split("|");
  if (kind === "pressed") return aria === "true" || aria === "mixed";
  if (kind === "checked") return aria === "true" || other?.startsWith("true") === true;
  // selected: aria-selected, aria-current other than false, an option's selected
  return aria === "true" || (!!other && other !== "false") || prop === "true";
}

// ---------------------------------------------------------------------------------------------
// Checkpoints (docs/specs/mcp-checkpoints.md C6, C7, Behaviour 4; security.md M33): what the
// payment and form questions show, read from the page without touching it. A card field's value
// is never read (F6).

/** An element bigger than this is a container, not the line that states a total. */
const TOTAL_TEXT_MAX = 300;
const TOTAL_CHILDREN_MAX = 12;

/**
 * Every input and select of `root` and its shadow trees, open and closed.
 */
function controlsIn(doc: Document, root: Node): Element[] {
  const out: Element[] = [];
  const walker = doc.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node as Element;
    if (el.localName === "input" || el.localName === "select") out.push(el);
    const shadow = el.openOrClosedShadowRoot;
    if (shadow) out.push(...controlsIn(doc, shadow));
  }
  return out;
}

/**
 * Whether `doc` shows a payment card field (C6): one whose autocomplete field name is a card's
 * (`cc-*`), or that form autofill's heuristics infer as one. Only fields the page shows count, so
 * a card form a shop keeps hidden on every page does not make every click a payment; a failure
 * of the heuristics counts as one (cardFields), so that a doubt asks.
 */
export function cardFieldShown(doc: Document) {
  const shown = controlsIn(doc, doc).filter((el) => {
    if (isHTML(el, "input") && (NO_VALUE.has(el.type) || el.type === "hidden")) return false;
    if (!el.checkVisibility({ visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
  if (!shown.length) return false;
  const named = shown.some((el) => {
    try {
      return String(autocompleteOf(el) ?? "").startsWith("cc-");
    } catch {
      return false;
    }
  });
  return named || cardFields(shown).size > 0;
}

/**
 * Whether `doc` shows a password field (docs/specs/agent-task-sites.md T7): an input of type
 * password, or one whose autocomplete names a password, that the page shows.
 */
export function passwordFieldShown(doc: Document) {
  return controlsIn(doc, doc).some((el) => {
    if (!isHTML(el, "input")) return false;
    let auto = "";
    try {
      auto = String(autocompleteOf(el) ?? "");
    } catch {
      // no autocomplete to read: judged by its type
    }
    if (el.type !== "password" && !auto.endsWith("-password")) return false;
    if (!el.checkVisibility({ visibilityProperty: true })) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  });
}

/**
 * The text of the nearest element before `el` in reading order that states a total (C7), or of
 * the last one in the document when there is no `el` (a key step). Elements with many children
 * or much text are containers and are skipped, so the quote is the line that states it; an
 * element the page does not show has no rendered text and never matches.
 */
export function totalBefore(doc: Document, el: Element | null): string | undefined {
  if (!doc.body) return undefined;
  let found: string | undefined;
  const walker = doc.createTreeWalker(doc.body, 1 /* NodeFilter.SHOW_ELEMENT */, {
    acceptNode: (node) =>
      NOT_SHOWN.has((node as Element).localName)
        ? 2 /* NodeFilter.FILTER_REJECT */
        : 1 /* NodeFilter.FILTER_ACCEPT */,
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node === el) break;
    // SHOW_ELEMENT: every node is an element.
    const element = node as Element;
    if (element.childElementCount > TOTAL_CHILDREN_MAX) continue;
    const raw = node.textContent ?? "";
    if (raw.length > TOTAL_TEXT_MAX || !/\d/.test(raw)) continue;
    // innerText is HTML's: an SVG or MathML element has only its text content.
    const text = oneLine(isHTMLElement(element) ? element.innerText : raw);
    if (text && isStatedTotal(text)) found = text;
  }
  return found === undefined ? undefined : cap(found, TEXT);
}

/**
 * The control a step presses: for a click, the submit control it presses (`el`, the button it
 * is in, its label's control) or else `el`; for a form's default submission (`form`), the form's
 * default button, or null when it has none.
 */
function pressedBy(el: Element, by: "click" | "form"): Element | null {
  if (by === "form") {
    const form = formOf(el);
    return form ? (defaultSubmitOf(form)?.submitter ?? null) : null;
  }
  return submitOf(el)?.submitter ?? el;
}

/**
 * What a payment step needs of the control a step presses (C6, C7): its text, accessible name,
 * title and value, and the text of the total before it, or else the document's last one.
 * @returns null: the element is gone
 */
export function payInfoOf(
  el: Element | null | undefined,
  by: "click" | "form",
): { texts: string[]; total?: string } | null {
  if (!el?.isConnected) return null;
  const control = pressedBy(el, by);
  const texts: string[] = [];
  if (control) {
    const words = [
      textOf(control, kindOf(control)),
      // The accessible label, aria-labelledby first: the name the element list shows the model.
      ariaLabelOf(control),
      control.getAttribute("aria-label"),
      control.getAttribute("title"),
      isHTML(control, "input") || isHTML(control, "button") ? control.value : "",
    ];
    // agent-browser-parity-2 decision 6: the image file name the list shows the model too, read
    // second, since only four texts are sent; a target with text has none.
    words.splice(1, 0, imageOf(control, kindOf(control)) ?? "");
    for (const w of words) {
      const t = cap(oneLine(String(w ?? "")), TEXT);
      if (t && !texts.includes(t)) texts.push(t);
    }
  }
  // The total before the control is the one to quote; a page that states its total after the
  // button (an order summary below a one-click button) still states one (agent-one-question
  // decision 4), so the document's last total stands in.
  const doc = el.ownerDocument as Document;
  const total = totalBefore(doc, control ?? el) ?? totalBefore(doc, null);
  return { texts: texts.slice(0, 4), ...(total ? { total } : {}) };
}

type SentControl = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Fields a form's question gets at most; the rest are counted (core CHECKPOINT_CAPS). */
const SENT_MAX = 64;

/**
 * Input types someone types free text into (docs/specs/mcp-consequence.md K2); an input of a
 * type Firefox does not know is `text`. A search field is left out: what it sends is a search.
 */
const TEXT_TYPES = new Set(["text", "url", "email", "tel"]);

/**
 * The fields of `form` that hold a person's identity, contact or address (mcp-consequence K2): by
 * the autocomplete name the page gives, by `type=email` or `type=tel`, or by the name form
 * autofill's address heuristics infer. A failure of the heuristics marks every field, so that a
 * doubt asks.
 */
function identityFields(form: HTMLFormElement): Set<Element> {
  const out: Set<Element> = new Set();
  const fields: (HTMLInputElement | HTMLSelectElement)[] = [];
  for (const c of form.elements) if (isHTML(c, "input") || isHTML(c, "select")) fields.push(c);
  for (const c of fields) {
    if (c.type === "email" || c.type === "tel") out.add(c);
    try {
      if (IDENTITY_FIELDS.includes(String(c.getAutocompleteInfo()?.fieldName ?? ""))) out.add(c);
    } catch {
      out.add(c);
    }
  }
  const first = fields[0];
  if (!first) return out;
  try {
    const formLike = lazy.AutofillFormFactory.createFromField(first);
    for (const d of lazy.FormAutofillHeuristics.getFormInfo(formLike, false) ?? []) {
      const names = ([] as unknown[]).concat(d?.fieldName ?? []);
      if (d.element && names.some((n) => lazy.FormAutofillUtils.isAddressField(n))) {
        out.add(d.element);
      }
    }
  } catch (e) {
    console.error("vimma agent-checkpoint: form autofill heuristics", e);
    for (const c of fields) out.add(c);
  }
  return out;
}

/**
 * What a submission by the control a step presses sends (Behaviour 4): each named, enabled
 * field's name and value, as the form would send it, but for those in `skip` (the fields a fill
 * sets, which its question shows with their new values); a sensitive field (F6) by its name
 * only, never its value; a file field by its name; hidden fields counted, not listed. A field
 * someone types into is marked `text`, one of a person's identity `identity`, so that the parent
 * can tell a form that sends them from one that sends only the page's own values
 * (docs/specs/mcp-consequence.md K2). An entry none of the form's HTML fields accounts for (a
 * form-associated custom element's) is named and marked `opaque`, its value never read, and
 * `unread` says that the page's script may add to what is sent (unlistedEntriesOf).
 * @param editors  the rich text editors of this document the agent's fills wrote in: listed as
 *   text the submission sends (agent-browser-parity P15)
 * @returns null: it submits no form
 */
export function sentFieldsOf(
  el: Element | null | undefined,
  by: "click" | "form",
  skip: Set<Element>,
  editors: Element[] = [],
): {
  fields: SentEntry[];
  hidden: number;
  more: number;
  unread?: true;
  holds?: "secret" | "file";
} | null {
  if (!el?.isConnected) return null;
  const form = by === "form" ? formOf(el) : submitOf(el)?.form;
  const submit = form ? (by === "form" ? defaultSubmitOf(form) : submitOf(el)) : null;
  if (!form || !submit) return null;
  const fields: SentEntry[] = [];
  let hidden = 0;
  let more = 0;
  const identity = identityFields(form);
  let holds: "secret" | "file" | undefined;
  /**
   * One field sent; `f.value` is the whole value, cut here.
   * @param c  the field, for its marks
   */
  const add = (
    f: { name: string; value?: string; secret?: true; file?: true; opaque?: true; filled?: true },
    c?: SentControl | null,
    typed = false,
  ) => {
    if (fields.length >= SENT_MAX) return more++;
    const out: SentEntry = { ...f };
    if (typed || (c && (c.localName === "textarea" || TEXT_TYPES.has(c.type)))) out.text = true;
    if (c && identity.has(c)) out.identity = true;
    // What is past the cut is not known: a doubt asks (mcp-consequence K3). Judged on each value
    // sent, as the pressed button's and every chosen option's are not the field's own `value`.
    if ("value" in f) {
      const whole = String(f.value ?? "");
      out.value = cap(whole, VALUE);
      if (whole.length > VALUE) out.cut = true;
    }
    return fields.push(out);
  };
  for (const listed of form.elements) {
    const c = listedControl(listed);
    if (!c?.name || c.matches(":disabled") || c.closest("datalist") || skip.has(c)) continue;
    if (isHTML(c, "fieldset") || isHTML(c, "output") || isHTML(c, "object")) continue;
    const name = cap(c.name, TEXT);
    const input = isHTML(c, "input") ? c : null;
    const box = input?.type === "checkbox" || input?.type === "radio";
    if (c.localName === "button" || BUTTON_TYPES.has(c.type)) {
      // Of the buttons only the one pressed is sent; an image button's click point means nothing.
      if (c === submit.submitter && c.type !== "image") add({ name, value: c.value });
    } else if (c.type === "hidden") {
      hidden++;
    } else if (box && !input?.checked) {
      // an unchecked box sends nothing
    } else if (secretOf(c)) {
      // agent-one-question behaviour 6: whether it holds a value, never the value; judged for
      // every field, past the cap of the list too (`holds`).
      const filled = holdsValue(c);
      if (filled) holds = "secret";
      add({ name, secret: true, ...(filled ? { filled: true as const } : {}) });
    } else if (box) {
      add({ name, value: c.value }, c);
    } else if (c.type === "file") {
      const filled = !!input?.files?.length;
      if (filled) holds ??= "file";
      add({ name, file: true, ...(filled ? { filled: true as const } : {}) });
    } else if (isHTML(c, "select")) {
      for (const o of c.selectedOptions) add({ name, value: o.value }, c);
    } else {
      add({ name, value: c.value }, c);
    }
  }
  // agent-browser-parity P15: a rich text editor is no field of any form, but the page's script
  // sends what it holds (often through a hidden field it copies it to on submit), whether the
  // editor is inside the form, in a shadow root or elsewhere in the document: text the agent
  // inserted in one is sent text, as a text area's would be.
  for (const editor of editors) {
    if (skip.has(editor)) continue;
    const value = typedValueOf(editor);
    if (!value) continue;
    const named = editor.id || editor.getAttribute("aria-label") || editor.localName;
    add({ name: cap(named, TEXT), value }, null, true);
  }
  const unlisted = unlistedEntriesOf(form);
  for (const e of unlisted.entries) {
    add({
      name: cap(e.name, TEXT),
      opaque: true,
      ...(e.file ? { file: true as const } : {}),
    });
  }
  return {
    fields,
    hidden,
    more,
    ...(unlisted.unread ? { unread: true as const } : {}),
    ...(holds ? { holds } : {}),
  };
}

/**
 * Whether a sensitive field holds a value the form would send (agent-one-question behaviour 6):
 * a select by a chosen option's value, any other field by its own.
 */
function holdsValue(c: SentControl) {
  if (isHTML(c, "select")) return [...c.selectedOptions].some((o) => o.value !== "");
  return c.value !== "";
}

export type SentEntry = {
  name: string;
  value?: string;
  secret?: true;
  file?: true;
  opaque?: true;
  filled?: true;
  text?: true;
  identity?: true;
  cut?: true;
};

/**
 * The value a typed field holds now: an input's or textarea's value, an editable element's text.
 */
export function typedValueOf(el: Element) {
  const field = isHTML(el, "input") || isHTML(el, "textarea") ? el : null;
  if (field) return String(field.value);
  // A rich text editor's text as the user sees it, lines kept (P15).
  return isHTMLElement(el) ? editorText(el) : String(el.textContent ?? "");
}

/**
 * What an agent typed into the fields `els` of one document that a page's script, rather than a
 * form, may send (docs/specs/agent-typed-sends.md Y1): each field still in the document and not
 * empty, by its name, with its value as it is now, marked as M28 marks a form's fields: `text`
 * for a textarea, a text-like input other than `type=search` or an editable element, `identity`
 * for a person's identity, contact or address (by `type=email` or `tel`, the autocomplete name or
 * form autofill's address heuristics, whose failure marks every field), and `cut` for a value
 * longer than is read. Boxes and options a click sets are not typed text and are left out.
 * A field whose value is the one a click the user allowed sent (`sent`, Y4) is left out.
 */
export function typedEntriesOf(
  els: Element[],
  sent: WeakMap<Element, string> = new WeakMap(),
): { fields: SentEntry[]; hidden: 0; more: number } {
  const live = els.filter((el) => el.isConnected && sent.get(el) !== typedValueOf(el));
  const identity: Set<Element> = new Set();
  for (const c of live) {
    if (!isHTML(c, "input") && !isHTML(c, "textarea")) continue;
    if (c.type === "email" || c.type === "tel") identity.add(c);
    try {
      if (IDENTITY_FIELDS.includes(String(c.getAutocompleteInfo()?.fieldName ?? ""))) {
        identity.add(c);
      }
    } catch {
      identity.add(c);
    }
  }
  const first = live.find((c) => isHTML(c, "input"));
  if (first) {
    try {
      const formLike = lazy.AutofillFormFactory.createFromField(first);
      for (const d of lazy.FormAutofillHeuristics.getFormInfo(formLike, false) ?? []) {
        const names = ([] as unknown[]).concat(d?.fieldName ?? []);
        if (d.element && names.some((n) => lazy.FormAutofillUtils.isAddressField(n))) {
          identity.add(d.element);
        }
      }
    } catch (e) {
      console.error("vimma agent-checkpoint: form autofill heuristics", e);
      for (const c of live) identity.add(c);
    }
  }
  const fields: SentEntry[] = [];
  let more = 0;
  for (const c of live) {
    const input = isHTML(c, "input") ? c : null;
    if (input?.type === "checkbox" || input?.type === "radio" || isHTML(c, "select")) continue;
    const area = isHTML(c, "textarea") ? c : null;
    const whole = typedValueOf(c);
    if (!whole) continue;
    if (fields.length >= SENT_MAX) {
      more++;
      continue;
    }
    const named = input?.name || area?.name || c.id || c.getAttribute("aria-label") || c.localName;
    const out: SentEntry = { name: cap(named, TEXT), value: cap(whole, VALUE) };
    if (area || !input || TEXT_TYPES.has(input.type)) out.text = true;
    if (identity.has(c)) out.identity = true;
    if (whole.length > VALUE) out.cut = true;
    fields.push(out);
  }
  return { fields, hidden: 0, more };
}

/**
 * The password, card, one-time-code and file fields of `el`'s form (its form owner, else the form
 * it is in) that hold a value or a file, by name only, marked as a submission marks them
 * (docs/specs/agent-one-question.md behaviour 6; security.md M116): a button that sends no form
 * may still be a page's script sending them, as a sign-in widget does, so a click on it asks
 * every time, as a send of typed text does (agent-typed-sends Y1).
 */
export function heldSecretsOf(el: Element | null | undefined): SentEntry[] {
  if (!el?.isConnected) return [];
  let form: HTMLFormElement | null = null;
  try {
    form = formOf(el);
  } catch {
    // an owner the child cannot follow: the form it is in, below
  }
  form ??= el.closest("form");
  if (!form) return [];
  const out: SentEntry[] = [];
  for (const listed of form.elements) {
    const c = listedControl(listed);
    if (!c || c.matches(":disabled") || out.length >= SENT_MAX) continue;
    if (!isHTML(c, "input") && !isHTML(c, "select") && !isHTML(c, "textarea")) continue;
    const name = cap(c.name || c.id || c.localName, TEXT);
    if (secretOf(c) && holdsValue(c)) out.push({ name, secret: true, filled: true });
    else if (isHTML(c, "input") && c.type === "file" && c.files?.length) {
      out.push({ name, file: true, filled: true });
    }
  }
  return out;
}

/**
 * What a click on `el` that sends no form may send (agent-typed-sends Y1): the secrets its form
 * holds (heldSecretsOf), then what the agent typed, within the cap of the list.
 */
export function typedWithSecrets(
  el: Element | null | undefined,
  typed: { fields: SentEntry[]; hidden: 0; more: number },
): { fields: SentEntry[]; hidden: 0; more: number } {
  const held = heldSecretsOf(el);
  if (!held.length) return typed;
  const all = [...held, ...typed.fields];
  return {
    fields: all.slice(0, SENT_MAX),
    hidden: 0,
    more: typed.more + Math.max(0, all.length - SENT_MAX),
  };
}

/**
 * The text the agent's fills inserted in the rich text editors `els` of one document, for a
 * click in another frame of the tab (agent-browser-parity P15): each still in the document,
 * not empty and not what a click the user allowed sent, as typed text.
 */
export function typedEditorsOf(els: Element[], sent: WeakMap<Element, string>) {
  return typedEntriesOf(els, sent);
}

/** The child's caps on an outline reply: core page-parts.ts's OUTLINE_REPLY_CAPS. */
const OUTLINE = Object.freeze({ entries: 2000, forms: 256, fields: 2048, type: 32 });
/** The outline's headings and landmarks (docs/specs/lean-page-reading.md Design 3). */
const OUTLINE_SELECTOR =
  "h1, h2, h3, h4, [role='heading'], main, [role='main'], nav, [role='navigation'], search, " +
  "[role='search'], form, [role='form']";
/** Landmark roles by element, and the explicit roles the outline lists. */
const LANDMARK_OF = {
  main: "main",
  nav: "nav",
  search: "search",
  form: "form",
  navigation: "nav",
} as Record<string, string>;

/**
 * An element's landmark (main, nav, search or form), its explicit role first; null for none.
 */
function landmarkOf(el: Element) {
  const role = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase();
  if (role) return role === "heading" ? null : (LANDMARK_OF[role] ?? null);
  return LANDMARK_OF[el.localName] ?? null;
}

/**
 * An element's heading level, 1 to 6, or null: h1 to h4 by name (the outline goes no deeper,
 * Design 3), an ARIA heading by its `aria-level` (2 when it has none, as ARIA says).
 */
function headingLevelOf(el: Element) {
  const role = el.getAttribute("role")?.trim().split(/\s+/)[0]?.toLowerCase();
  if (role && role !== "heading") return null;
  if (role === "heading") {
    const level = parseInt(el.getAttribute("aria-level") ?? "2", 10);
    return level >= 1 && level <= 6 ? level : 2;
  }
  const m = /^h([1-4])$/.exec(el.localName);
  return m ? Number(m[1]) : null;
}

/**
 * Whether `el` is a field an agent may fill: an input that is no button and not hidden, a
 * select or a text area.
 */
function isOutlineField(el: Element) {
  if (isHTML(el, "input")) return el.type !== "hidden" && !BUTTON_TYPES.has(el.type);
  return isHTML(el, "select") || isHTML(el, "textarea");
}

/**
 * The page's outline, forms and counts for an agent's overview (docs/specs/lean-page-reading.md
 * Design 1 and 3): its rendered headings h1 to h4 and landmarks in document order, a form
 * landmark only with an accessible name (ARIA makes it a landmark only then); each form's
 * method, action and fields, each field's type and caption and never its value (fields outside
 * a form come last, with no method); and the links, buttons and fields of the whole document.
 * The top document only, as Firefox's text extractor reads only it. The parent checks every
 * value again (core page-parts.ts, parseOutlineReply).
 */
export function pageOutlineOf(doc: Document) {
  const outline: ({ level: number; text: string } | { landmark: string; name?: string })[] = [];
  for (const el of doc.querySelectorAll(OUTLINE_SELECTOR)) {
    if (outline.length >= OUTLINE.entries) break;
    // Every element, SVG and MathML ones too: hidden text the extractor leaves out stays out.
    if (!el.checkVisibility()) continue;
    const level = headingLevelOf(el);
    if (level !== null) {
      const text = oneLine(cap(isHTMLElement(el) ? el.innerText : el.textContent, TEXT));
      if (text) outline.push({ level, text });
      continue;
    }
    const landmark = landmarkOf(el);
    if (!landmark) continue;
    const name = cap(ariaLabelOf(el) || oneLine(el.getAttribute("title") ?? ""), TEXT);
    if (landmark === "form" && !name) continue;
    outline.push({ landmark, ...(name ? { name } : {}) });
  }
  let room = OUTLINE.fields;
  const fieldsOf = (els: Iterable<Element>) => {
    const fields = [];
    for (const el of els) {
      if (room <= 0) break;
      if (!isOutlineField(el) || !el.checkVisibility()) continue;
      room--;
      const type = isHTML(el, "input") ? el.type : el.localName;
      // A label's or placeholder's text, else the accessible label: never the value.
      const caption = captionOf(el) || ariaLabelOf(el) || oneLine(el.getAttribute("title") ?? "");
      fields.push({ type: cap(type, OUTLINE.type), caption: cap(caption, TEXT) });
    }
    return fields;
  };
  const forms = [];
  for (const form of [...doc.forms].slice(0, OUTLINE.forms)) {
    forms.push({
      method: String(form.method),
      action: cap(form.action, ACTION),
      fields: fieldsOf(form.elements),
    });
  }
  const loose = fieldsOf(
    [...doc.querySelectorAll("input, select, textarea")].filter(
      (el) => isOutlineField(el) && !("form" in el && el.form),
    ),
  );
  if (loose.length) forms.push({ method: null, action: null, fields: loose });
  const buttons = doc.querySelectorAll(
    "button, input[type='button' i], input[type='submit' i], input[type='reset' i], " +
      "input[type='image' i], [role='button']",
  ).length;
  const fields = [...doc.querySelectorAll("input, select, textarea")].filter(isOutlineField).length;
  return {
    outline,
    forms,
    counts: { links: doc.querySelectorAll("a[href], area[href]").length, buttons, fields },
  };
}
