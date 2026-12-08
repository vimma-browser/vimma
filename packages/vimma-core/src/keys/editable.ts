/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * Insert-mode detection over a plain descriptor of the focused element, built by the content
 * actor. See docs/specs/m1-core-logic.md § Insert detection for the rules and their sources.
 */

import type { Mode } from "./modes.ts";

export interface EditableDescriptor {
  /** upper or lower case (XHTML is lowercase) */
  tagName: string;
  /** `<input type>`, in upper or lower case; missing or "" = "text" */
  type?: string;
  /** the IDL property (input, textarea) */
  readOnly?: boolean;
  /** `element.matches(":disabled")` */
  disabled?: boolean;
  /** the computed IDL property (inherits) */
  isContentEditable?: boolean;
  /** the attribute, used only when isContentEditable is absent */
  contentEditable?: string;
  /** the role attribute (its first token is used) */
  role?: string | null;
  /** aria-readonly="true" on the element */
  ariaReadOnly?: boolean;
  /**
   * aria-disabled="true" on the element or an ancestor (blocks ARIA-role widgets only, not native
   * editables)
   */
  ariaDisabled?: boolean;
  /** `ownerDocument.designMode === "on"` */
  designMode?: boolean;
  /** the element's own class tokens */
  classes?: readonly string[];
}
export interface EditableResult {
  editable: boolean;
  reason: string;
}
export type InsertSiteMode = "auto" | "never" | "always";
export interface InsertSiteRule {
  match: string;
  insert: InsertSiteMode;
}
/**
 * `focusin`: an element received focus. `recheck`: anything else (focusout, a blur, a page
 * change), which may leave insert mode but never enters it.
 */
export type InsertTrigger = "focusin" | "recheck";

/** `<input>` types that take no typed characters. Every other type, known or not, is text. */
export const TEXT_INPUT_EXCLUDED_TYPES = Object.freeze([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);
const EXCLUDED = new Set(TEXT_INPUT_EXCLUDED_TYPES);

/** ARIA roles of widgets that take typed characters. */
export const EDITABLE_ROLES = Object.freeze([
  "textbox",
  "searchbox",
  "combobox",
  "spinbutton",
  "application",
]);
const ROLES = new Set(EDITABLE_ROLES);

/**
 * Code and rich-text editors, recognised by a class on the focused element itself: the element
 * the editor focuses to receive keys. Most are also a textarea or contenteditable; the class
 * catches the ones that are neither (Monaco's EditContext `native-edit-context` div).
 */
export const KNOWN_EDITORS = Object.freeze(
  [
    { name: "monaco", classes: ["native-edit-context", "inputarea"] },
    { name: "codemirror6", classes: ["cm-content"] },
    { name: "ace", classes: ["ace_text-input"] },
    { name: "prosemirror", classes: ["ProseMirror"] },
    { name: "quill", classes: ["ql-editor"] },
  ].map((e) => Object.freeze({ name: e.name, classes: Object.freeze(e.classes) })),
);
const EDITOR_BY_CLASS: Map<string, string> = new Map(
  KNOWN_EDITORS.flatMap((e) => e.classes.map((c) => [c, e.name])),
);

/** Native controls: an editor focus class on one of these (a search-panel button) means nothing. */
const NATIVE_CONTROLS = new Set([
  "a",
  "button",
  "details",
  "input",
  "label",
  "optgroup",
  "option",
  "select",
  "summary",
  "textarea",
]);

export const INSERT_TRIGGERS: readonly InsertTrigger[] = Object.freeze(["focusin", "recheck"]);

export const INSERT_SITE_MODES: readonly InsertSiteMode[] = Object.freeze([
  "auto",
  "never",
  "always",
]);

const EDITABLE_CE = new Set(["true", "", "plaintext-only"]);

/**
 * Enter, sent as a trusted key press rather than run as an editor command: Enter is a different
 * action in each field (a new line, a form's submit, the page's own handler, the address bar's
 * load), and only a real Enter gets every one of them.
 */
export const INSERT_ENTER = "vimma_enter";

/**
 * Vim's insert-mode keys in text fields (docs/specs/key-handling-batch.md § 2): chord → the
 * editor's own command, so the edit is one undo step, or INSERT_ENTER.
 */
const INSERT_EDIT_KEYS: Readonly<Record<string, string>> = Object.freeze({
  "ctrl+w": "cmd_deleteWordBackward",
  "ctrl+u": "cmd_deleteToBeginningOfLine",
  "ctrl+h": "cmd_deleteCharBackward",
  "ctrl+j": INSERT_ENTER,
  "ctrl+m": INSERT_ENTER,
});

/**
 * What each text-field key does in a field, by editor command, for the reason a prefix on one is
 * refused (the config's and the setup's prefix step: docs/specs/setup-v2.md decision 21).
 */
export const INSERT_EDIT_DOES: Readonly<Record<string, string>> = Object.freeze({
  cmd_deleteWordBackward: "deletes a word",
  cmd_deleteToBeginningOfLine: "deletes to the start of the line",
  cmd_deleteCharBackward: "deletes a character",
  [INSERT_ENTER]: "is enter",
});

/**
 * The editor commands a text-field key may run; the content actor takes no other. INSERT_ENTER
 * is not one: the parent presses Enter itself (actors/enter-key.mjs).
 */
export const INSERT_EDIT_COMMANDS = Object.freeze(
  Object.values(INSERT_EDIT_KEYS).filter((c) => c !== INSERT_ENTER),
);

/**
 * The editor command a chord runs in a text field, or null. On macOS Cocoa's own key bindings
 * already make ctrl+h a backspace, so Vimma adds none there.
 * @param chord  canonical (formatKey)
 */
export function insertEditCommand(
  chord: string,
  { mac = false }: { mac?: boolean } = {},
): string | null {
  if (mac && chord === "ctrl+h") return null;
  return INSERT_EDIT_KEYS[chord] ?? null;
}

/**
 * Every chord of Vim's text-field keys on this platform, with what it runs (insertEditCommand),
 * for the prefix, which cannot be one of them (config: key-handling-batch.md; setup: setup-v2.md
 * decision 21).
 */
export function insertEditChords({ mac = false }: { mac?: boolean } = {}): [
  chord: string,
  command: string,
][] {
  return Object.keys(INSERT_EDIT_KEYS).flatMap((chord) => {
    const command = insertEditCommand(chord, { mac });
    return command ? [[chord, command]] : [];
  });
}

/**
 * The keys the system itself edits text fields with, by what each does, which Vimma takes first
 * when one is the prefix (setup-v2.md decision 21, #1410). Linux: GTK's word keys and Firefox's
 * ctrl+insert (dom/events/ShortcutKeyDefinitions.cpp); macOS: Cocoa's Emacs keys
 * (StandardKeyBinding.dict).
 */
export function nativeFieldKeys({ mac = false }: { mac?: boolean } = {}): Record<string, string> {
  if (!mac) {
    return {
      "ctrl+backspace": "deletes a word",
      "ctrl+delete": "deletes the next word",
      "ctrl+insert": "is copy",
    };
  }
  return {
    "ctrl+a": "moves to the start of the line",
    "ctrl+e": "moves to the end of the line",
    "ctrl+b": "moves back a character",
    "ctrl+f": "moves forward a character",
    "ctrl+n": "moves down a line",
    "ctrl+p": "moves up a line",
    "ctrl+h": "deletes a character",
    "ctrl+d": "deletes the next character",
    "ctrl+k": "deletes to the end of the line",
    "ctrl+t": "swaps two characters",
  };
}

const result = (editable: boolean, reason: string): EditableResult =>
  Object.freeze({ editable, reason });

/** Longest string field `parseDescriptor` accepts (tag names, types, roles, classes). */
export const DESCRIPTOR_MAX_STRING = 256;
/** Most class tokens `parseDescriptor` accepts. */
export const DESCRIPTOR_MAX_CLASSES = 64;

const isShortString = (v: unknown) => typeof v === "string" && v.length <= DESCRIPTOR_MAX_STRING;
const BOOLEAN_FIELDS: readonly [
  "readOnly",
  "disabled",
  "isContentEditable",
  "ariaReadOnly",
  "ariaDisabled",
  "designMode",
] = Object.freeze([
  "readOnly",
  "disabled",
  "isContentEditable",
  "ariaReadOnly",
  "ariaDisabled",
  "designMode",
]);

/**
 * A descriptor received from a content process, which may be compromised: a fresh copy with
 * only the known fields, each of its exact type and within the length caps, or null if any
 * field is wrong. Never throws.
 */
export function parseDescriptor(value: unknown): EditableDescriptor | null {
  try {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
    const v = value as Record<string, unknown>;
    const { tagName, type, contentEditable, role, classes } = v;
    if (!isShortString(tagName) || tagName === "") return null;
    const d: EditableDescriptor = { tagName: tagName as string };
    if (type !== undefined) {
      if (!isShortString(type)) return null;
      d.type = type as string;
    }
    if (contentEditable !== undefined) {
      if (!isShortString(contentEditable)) return null;
      d.contentEditable = contentEditable as string;
    }
    if (role !== undefined) {
      if (role !== null && !isShortString(role)) return null;
      d.role = role as string | null;
    }
    for (const key of BOOLEAN_FIELDS) {
      const b = v[key];
      if (b === undefined) continue;
      if (typeof b !== "boolean") return null;
      d[key] = b;
    }
    if (classes !== undefined) {
      if (!Array.isArray(classes) || classes.length > DESCRIPTOR_MAX_CLASSES) return null;
      const copy = [...classes];
      if (!copy.every(isShortString)) return null;
      d.classes = copy as string[];
    }
    return d;
  } catch {
    return null;
  }
}

/**
 * Whether keys typed into the described element belong to the page (insert mode).
 * @param options `site`: the matched `[sites."<host>"]` table's `insert`; `trigger`: what made
 *   the host ask
 */
export function isEditable(
  d: EditableDescriptor,
  { site = "auto", trigger = "focusin" }: { site?: InsertSiteMode; trigger?: InsertTrigger } = {},
): EditableResult {
  if (!INSERT_SITE_MODES.includes(site)) throw new TypeError(`unknown insert site mode "${site}"`);
  if (!INSERT_TRIGGERS.includes(trigger))
    throw new TypeError(`unknown insert trigger "${trigger}"`);
  if (site === "never") return result(false, "site:never");
  const tag = d.tagName.toLowerCase();
  // Esc blurs the element and focus falls to <body>: that must not read as "always editable".
  const root = tag === "body" || tag === "html";
  if (trigger === "recheck" && root && (site === "always" || d.designMode)) {
    return result(false, "document-root");
  }
  if (site === "always") return result(true, "site:always");
  if (d.designMode) return result(true, "design-mode");
  if (d.disabled) return result(false, "disabled");
  if (d.readOnly) return result(false, "readonly");

  if (tag === "input") {
    const type = (d.type ?? "").toLowerCase() || "text";
    return result(!EXCLUDED.has(type), `input:${type}`);
  }
  if (tag === "textarea" || tag === "select") return result(true, tag);
  if (tag === "embed" || tag === "object") return result(true, "embed");

  const ce =
    d.isContentEditable ??
    (d.contentEditable !== undefined && EDITABLE_CE.has(d.contentEditable.toLowerCase()));
  if (ce) return result(true, "contenteditable");

  const editor =
    NATIVE_CONTROLS.has(tag) || d.contentEditable?.toLowerCase() === "false"
      ? undefined
      : // Stryker disable next-line ArrayDeclaration: no editor class is named by the placeholder, so an empty list and a one-word list find no editor alike
        (d.classes ?? []).map((c) => EDITOR_BY_CLASS.get(c)).find(Boolean);
  // Stryker disable next-line OptionalChaining,StringLiteral: split always returns at least one string, and no role named by the placeholder is in ROLES
  const role = (d.role ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (editor || ROLES.has(role)) {
    if (d.ariaDisabled) return result(false, "aria-disabled");
    if (d.ariaReadOnly) return result(false, "aria-readonly");
    return result(true, editor ? `editor:${editor}` : `role:${role}`);
  }
  return result(false, "none");
}

/**
 * The mode after a focus change, for the host's focus tracking. Only a `focusin` of an editable
 * element enters insert (or the explicit `i` action, which the host handles); a `recheck` can
 * only leave it. Modes other than normal and insert are left alone.
 */
export function insertModeAfterFocus({
  mode,
  trigger,
  descriptor,
  site = "auto",
}: {
  mode: Mode;
  trigger: InsertTrigger;
  descriptor: EditableDescriptor;
  site?: InsertSiteMode;
}): Mode {
  if (mode !== "normal" && mode !== "insert") return mode;
  const { editable } = isEditable(descriptor, { site, trigger });
  if (mode === "insert") return editable ? "insert" : "normal";
  return editable && trigger === "focusin" ? "insert" : "normal";
}

const normaliseHost = (host: string) =>
  host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[(.*)\]$/, "$1");

/** IPv4 and IPv6 literals (and anything with a colon, such as a stray port) match exactly. */
const isLiteral = (host: string) => host.includes(":") || /^\d+(\.\d+){3}$/.test(host);

/**
 * The `[sites."<host>"]` rule for a hostname (`URL.hostname`: no port; IPv6 in brackets).
 * A domain rule matches the host or any subdomain, on label boundaries (`example.com` matches
 * `www.example.com`, not `badexample.com`); IP literals match only exactly. The longest match
 * wins, the earlier rule on a tie. Case and a trailing dot are ignored. A host with a port
 * (`example.com:8080`) is not a hostname and matches only a rule written exactly so.
 */
export function matchSiteRule<R extends { match: string }>(
  host: string,
  rules: readonly R[],
): R | undefined {
  const h = normaliseHost(host);
  const literal = isLiteral(h);
  let best: R | undefined;
  let bestLength = -1;
  for (const rule of rules) {
    const m = normaliseHost(rule.match);
    if (!m) continue;
    const hit = h === m || (!literal && !isLiteral(m) && h.endsWith(`.${m}`));
    if (hit && m.length > bestLength) {
      best = rule;
      bestLength = m.length;
    }
  }
  return best;
}
