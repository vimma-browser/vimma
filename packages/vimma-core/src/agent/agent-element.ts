/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * What a page's child says of one element for `vimma_elements` (docs/specs/mcp-forms.md F5, F6;
 * security.md M31), checked like any reply from a content process: a fresh copy with only the
 * known fields, each of its type and within its cap, or null. A password input and a sensitive
 * autocomplete name make a field sensitive whatever the child says. Imports nothing, so hints.ts can
 * check a collection's reply with it; agent-act.ts builds the list from what passes.
 */

/**
 * The kinds an element is listed as (F5). `hover`: an element only hovering does something with
 * (a hover listener, a `title`, a text block), listed only when a list's `kinds` asks for it
 * (docs/specs/hover.md decision 10).
 */
export const ELEMENT_KINDS = Object.freeze([
  "link",
  "button",
  "field",
  "checkbox",
  "radio",
  "select",
  "click",
  "hover",
  // docs/specs/agent-browser-parity-2.md behaviour 4: entries and widgets, each with its role.
  "option",
  "tab",
  "menuitem",
  "slider",
  "widget",
  // agent-browser-parity-2 behaviour 12: a figure, a table or an image, listed only when a
  // list's kinds ask for it, which nothing acts on.
  "region",
]);

/**
 * The roles each kind of an entry or a widget is listed with (agent-browser-parity-2 behaviour
 * 4, decision 17): the line's `role`, from this fixed list only, so that a page names no role
 * of its own words. Every other kind carries no role.
 */
export const ELEMENT_ROLES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  option: Object.freeze(["option", "treeitem"]),
  tab: Object.freeze(["tab"]),
  menuitem: Object.freeze(["menuitem"]),
  slider: Object.freeze(["slider"]),
  widget: Object.freeze([
    "listbox",
    "menu",
    "menubar",
    "tablist",
    "tree",
    "radiogroup",
    "combobox",
  ]),
});

/** Caps on what a child may send, in UTF-16 code units: the list cuts them further (F5). */
export const ELEMENT_REPLY_CAPS = Object.freeze({
  text: 512,
  type: 32,
  name: 512,
  autocomplete: 64,
  caption: 512,
  value: 1024,
  options: 50,
  forms: 64,
  action: 8192,
});

/** The most characters (code points) of an image's file name (agent-browser-parity-2 behaviour 7). */
export const IMAGE_NAME_MAX = 64;

/**
 * An image's file name, as an element list gives it (agent-browser-parity-2 behaviour 7,
 * decision 7): the last segment of an http or https address's path, without its query and
 * fragment, which may carry a signed token, percent-decoded, at most IMAGE_NAME_MAX code points.
 * A segment whose decoding fails, or would hold a slash, is given as written, so that a name is
 * never a path. Undefined for any other scheme (`data:`, `blob:`, `file:`) and for a path that
 * ends in a slash.
 */
export function imageFileName(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  const segment = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  let name = segment;
  try {
    const decoded = decodeURIComponent(segment);
    if (!/[/\\]/.test(decoded)) name = decoded;
  } catch {
    // A bad escape: the segment as written.
  }
  return [...name].slice(0, IMAGE_NAME_MAX).join("") || undefined;
}

/** Whether `v` is a file name as imageFileName gives one: not empty, no slash, capped. */
const isImageName = (v: unknown): v is string =>
  typeof v === "string" && v !== "" && !/[/\\]/.test(v) && [...v].length <= IMAGE_NAME_MAX;

/**
 * Form methods, as `HTMLFormElement.method` reports them; a set of anything, so that `has` takes
 * a value of any type, which is in it only as one of these strings.
 */
const METHODS: ReadonlySet<unknown> = new Set(["get", "post", "dialog"]);

/** Autocomplete field names that are never listed with a value or filled (F6). */
const SECRET_NAMES = new Set(["current-password", "new-password", "one-time-code"]);

/**
 * Whether an autocomplete field name marks a sensitive field (F6): a password, a one-time code
 * or any payment card field (`cc-*`).
 */
export function isSensitiveAutocomplete(name: unknown): boolean {
  return typeof name === "string" && (SECRET_NAMES.has(name) || name.startsWith("cc-"));
}

/**
 * Whether a control submits its form when clicked (F15): a `button` or an `input` of type
 * `submit` (a `<button>`'s default) or `image`, in a form that sends somewhere. A form whose
 * method (or the button's `formmethod`) is `dialog` only closes its dialog.
 */
export function isSubmitControl({
  localName,
  type,
  inForm,
  method,
}: {
  localName: string;
  type?: string;
  inForm: boolean;
  method?: string;
}): boolean {
  if (!inForm || method === "dialog") return false;
  if (localName === "button") return type === "submit";
  return localName === "input" && (type === "submit" || type === "image");
}

export type ElementOption = { value: string; text: string };
/** One element as its child describes it (F5). */
export type AgentElementInfo = {
  /** One of ELEMENT_KINDS. */
  kind: string;
  /** Its rendered text, else aria-label, title or alt. */
  text: string;
  /** A field's type (`email`, `password`, `contenteditable` …). */
  type?: string;
  name?: string;
  /** The parsed autocomplete field name. */
  autocomplete?: string;
  /**
   * A field's `<label>` text, else its placeholder; another target's accessible label; for a
   * repeated text, its card's heading first (mcp-forms F5).
   */
  caption?: string;
  required?: boolean;
  disabled?: boolean;
  readonly?: boolean;
  /** Checkboxes and radios; `"mixed"` for `aria-checked="mixed"` (agent-browser-parity-2). */
  checked?: boolean | "mixed";
  /** F6: listed without a value. */
  sensitive?: boolean;
  /** Never for a sensitive field; a slider's `aria-valuenow` as a number. */
  value?: string | number;
  /** A select's, at most 50. */
  options?: ElementOption[];
  /**
   * A select's selected value, never for a sensitive one; another element's `aria-selected`
   * (agent-browser-parity-2 behaviour 3).
   */
  selected?: string | boolean;
  /** An entry's or a widget's role, of ELEMENT_ROLES (agent-browser-parity-2 behaviour 4). */
  role?: string;
  /** `aria-expanded` (agent-browser-parity-2 behaviour 3; the same for the fields below). */
  expanded?: boolean;
  /** `aria-pressed`. */
  pressed?: boolean | "mixed";
  /** The entry its widget's `aria-activedescendant` names. */
  active?: true;
  /** A slider's `aria-valuemin`. */
  min?: number;
  /** A slider's `aria-valuemax`. */
  max?: number;
  /**
   * The file name of its first image, for an element that shows no text of its own
   * (agent-browser-parity-2 behaviour 7; imageFileName).
   */
  image?: string;
  /** The index of its form in the frame's reply. */
  form?: number;
  /**
   * It shows no name, so its caption is Vimma's (its role or element name, place and size), and
   * its line carries its box on screen (agent-browser-parity-2 behaviour 19); never written.
   */
  nameless?: true;
  /**
   * A region whose box reaches past its frame's viewport, so that its image is only the part on
   * screen (agent-browser-parity-2 behaviour 15); never written.
   */
  clipped?: true;
};
/**
 * A form as its frame's child reports it; `fixed` when its `action` attribute names an absolute
 * path or address, so the action is the site's own and not the document's address (site notes'
 * witness, docs/specs/agent-site-notes.md decision 28).
 */
export type AgentForm = { method: string; action: string; fixed?: true };

/** A list of strings, whose `includes` takes any value and tells one of its strings. */
type StringList = { includes(v: unknown): v is string } & readonly string[];
/** `Number`, whose `isSafeInteger` tells a number. */
type SafeIntegerTest = { isSafeInteger(n: unknown): n is number } & NumberConstructor;

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const isBool = (v: unknown) => typeof v === "boolean";
/** `aria-checked` and `aria-pressed`: a boolean, or "mixed". */
const isMixed = (v: unknown) => typeof v === "boolean" || v === "mixed";
const isFiniteNumber = (v: unknown) => typeof v === "number" && Number.isFinite(v);

/**
 * A child's description of one element, or null when anything is wrong. An autocomplete name
 * that is sensitive makes the field sensitive whatever the child says, and a sensitive field
 * that carries a value or a selected option is refused (F6).
 * @param forms  how many forms the frame reported
 */
export function parseAgentElement(value: unknown, forms: number): AgentElementInfo | null {
  try {
    if (typeof value !== "object" || Array.isArray(value)) return null;
    // Stryker disable next-line ConditionalExpression: the `false` case: null throws into the catch
    if (value === null) return null;
    const v = value as Record<string, unknown>;
    const caps = ELEMENT_REPLY_CAPS;
    // A kind that is not a string is in no list of strings.
    if (!(ELEMENT_KINDS as StringList).includes(v.kind)) return null;
    if (!isText(v.text, caps.text)) return null;
    const out: AgentElementInfo = { kind: v.kind, text: v.text };
    if (v.nameless !== undefined) {
      if (v.nameless !== true) return null;
      out.nameless = true;
    }
    // agent-browser-parity-2 behaviour 12 (security.md M137): a region is named by its caption
    // and nothing else, so that no field of a control's (a state, a value, a form) reaches the
    // agent of an element that nothing acts on.
    if (v.kind === "region") {
      const allowed = ["kind", "text", "caption", "nameless", "clipped"];
      if (Object.keys(v).some((k) => !allowed.includes(k))) return null;
      if (v.caption !== undefined) {
        if (!isText(v.caption, caps.caption)) return null;
        out.caption = v.caption;
      }
      if (v.clipped !== undefined) {
        if (v.clipped !== true) return null;
        out.clipped = true;
      }
      return out;
    }
    if (v.clipped !== undefined) return null;
    // agent-browser-parity-2 decision 17: an entry or a widget names its role from its kind's
    // list, and no other element names one.
    const roles = Object.hasOwn(ELEMENT_ROLES, v.kind) ? ELEMENT_ROLES[v.kind] : undefined;
    if (roles || v.role !== undefined) {
      if (!roles || !(roles as StringList).includes(v.role)) return null;
      out.role = v.role;
    }
    for (const key of ["type", "name", "autocomplete", "caption"] satisfies (keyof typeof caps &
      keyof AgentElementInfo)[]) {
      if (v[key] === undefined) continue;
      if (!isText(v[key], caps[key])) return null;
      out[key] = v[key];
    }
    if (v.image !== undefined) {
      if (!isImageName(v.image)) return null;
      out.image = v.image;
    }
    for (const key of [
      "required",
      "disabled",
      "readonly",
      "sensitive",
    ] satisfies (keyof AgentElementInfo)[]) {
      if (v[key] === undefined) continue;
      if (typeof v[key] !== "boolean") return null;
      out[key] = v[key];
    }
    // A password input is sensitive whatever the child says, as is a sensitive autocomplete name.
    if (isSensitiveAutocomplete(out.autocomplete) || out.type === "password") out.sensitive = true;
    // agent-browser-parity-2 behaviours 3 and 5, decision 3: each state a boolean, "mixed" or a
    // finite number, so that a page writes no words there; none for a sensitive field.
    const slider = out.kind === "slider";
    const states: [string, (x: unknown) => boolean][] = [
      ["checked", isMixed],
      ["expanded", isBool],
      ["pressed", isMixed],
      ["active", (x) => x === true],
    ];
    // A select's `selected` is its chosen value, below.
    if (out.kind !== "select") states.push(["selected", isBool]);
    if (slider) for (const key of ["value", "min", "max"]) states.push([key, isFiniteNumber]);
    for (const [key, ok] of states) {
      if (v[key] === undefined) continue;
      if (!ok(v[key]) || out.sensitive) return null;
      (out as Record<string, unknown>)[key] = v[key];
    }
    if (!slider && (v.min !== undefined || v.max !== undefined)) return null;
    if (!slider && v.value !== undefined) {
      if (!isText(v.value, caps.value) || out.sensitive) return null;
      out.value = v.value;
    }
    if (v.options !== undefined) {
      if (!Array.isArray(v.options) || v.options.length > caps.options) return null;
      const options: ElementOption[] = [];
      for (const o of [...v.options]) {
        if (typeof o !== "object") return null;
        // Stryker disable next-line ConditionalExpression: the `false` case: null throws into the catch
        if (o === null) return null;
        const { value: ov, text: ot } = o as Record<string, unknown>;
        if (!isText(ov, caps.text) || !isText(ot, caps.text)) return null;
        options.push({ value: ov, text: ot });
      }
      out.options = options;
    }
    if (out.kind === "select" && v.selected !== undefined) {
      if (!isText(v.selected, caps.text) || out.sensitive) return null;
      out.selected = v.selected;
    }
    if (v.form !== undefined) {
      if (!(Number as SafeIntegerTest).isSafeInteger(v.form) || v.form < 0) return null;
      if (v.form >= forms) return null;
      out.form = v.form;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * A frame's forms as its child reports them, or null: at most 64, each a method Firefox reports
 * and an action URL as a string.
 */
export function parseAgentForms(value: unknown): AgentForm[] | null {
  try {
    if (!Array.isArray(value) || value.length > ELEMENT_REPLY_CAPS.forms) return null;
    const out: AgentForm[] = [];
    for (const f of [...value]) {
      if (typeof f !== "object") return null;
      // Stryker disable next-line ConditionalExpression: the `false` case: null throws into the catch
      if (f === null) return null;
      const { method, action, fixed } = f as Record<string, unknown>;
      if (!METHODS.has(method)) return null;
      if (!isText(action, ELEMENT_REPLY_CAPS.action)) return null;
      if (fixed !== undefined && fixed !== true) return null;
      out.push({ method: method as string, action, ...(fixed ? { fixed } : {}) });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * What an editor's name says it holds, among the secrets a fill never sets (F6), as a list of
 * word patterns. A rich text editor has no type and no autocomplete field name that Firefox
 * reads, so a region a page draws as a password, one-time-code or card field is known by its
 * name (agent-browser-parity P15; security.md M27). English words only, as form autofill's own
 * patterns are mostly English: a page in another language is caught by its autocomplete
 * attribute or its dots, which the child checks.
 */
const EDITOR_SECRETS: [RegExp, "password" | "code" | "card"][] = [
  [/\b(card|cc)[\s_-]*(number|num|no)\b|\bc[vs]c\b|\bcvv2?\b|\bexpir(y|ation)\b/i, "card"],
  [
    /\b(one[\s_-]*time|otp|totp|2fa|mfa)\b|\b(verification|confirmation|auth(entication)?|security|sms)[\s_-]*(code|pin)\b/i,
    "code",
  ],
  [/\b(pass(word|code|phrase)?|pwd|pin)\b/i, "password"],
];

/**
 * The secret a rich text editor's name or placeholder says it is (P15), or undefined.
 * @param words  its caption, as the child read it
 */
export function editorSecretOf(
  words: string | undefined,
): "password" | "code" | "card" | undefined {
  if (!words) return undefined;
  return EDITOR_SECRETS.find(([pattern]) => pattern.test(words))?.[1];
}
