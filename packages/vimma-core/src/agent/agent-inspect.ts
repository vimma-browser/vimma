/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// What `vimma_inspect` reads of one element (docs/specs/agent-browser-parity.md P22; security.md
// M105): a fixed list of facts, checked here as any reply from a content process is, so that a
// page or a compromised frame can send nothing past them. No expression or selector of the
// agent's reaches the page: the element is the one its label names.

import { jsonLine } from "./agent-act.ts";
import { agentUrl, cutTo, shown } from "./agent-keys.ts";

/**
 * The bounds of an inspect's reply, in code points: the tag, an attribute's value, a link's
 * address, the aria- attributes given, and a computed style's value. A link's address comes as
 * agentUrl reads one shown at 2,048 (HREF_SHOWN): whole up to four times that, and one character
 * more when the frame cut it, so that agentUrl strips its user name and password before it is
 * cut (M21) and knows that it was. The result is at most about 10,000 code points before JSON
 * escapes them.
 */
export const AGENT_INSPECT = Object.freeze({
  tag: 64,
  value: 200,
  href: 4 * 2048 + 1,
  aria: 30,
  style: 64,
});

/** The attributes an inspect gives besides `aria-*` ones (P22). */
export const INSPECT_ATTRIBUTES: readonly string[] = Object.freeze([
  "id",
  "class",
  "role",
  "href",
  "type",
  "name",
  "disabled",
]);

/** The computed styles an inspect gives (P22). */
export const INSPECT_STYLES: readonly string[] = Object.freeze([
  "display",
  "visibility",
  "color",
  "background-color",
  "font-size",
]);

/** An ARIA attribute's name as the spec writes them: `aria-` and lower-case letters. */
export const ARIA_ATTRIBUTE = /^aria-[a-z]{1,30}$/;

/**
 * The only aria- attributes a sensitive field gives: each states a state of the field, and none
 * holds a text of the page's, which a masked field may fill with its value or its last digits
 * (`aria-label="Card ending 4242"`).
 */
export const INSPECT_SECRET_ARIA: readonly string[] = Object.freeze([
  "aria-disabled",
  "aria-hidden",
  "aria-invalid",
  "aria-readonly",
  "aria-required",
]);

/** The most aria- attributes an inspect counts as left out: past it the count says "or more". */
export const INSPECT_LEFT_MAX = 1000;

/** What a sensitive field is (mcp-forms F6), as agent-fields' `secretOf` names it. */
export const INSPECT_SECRETS: readonly string[] = Object.freeze(["password", "card", "code"]);

/** The largest coordinate or size a box may have, in CSS pixels. */
const MAX_COORD = 1_000_000;

export type InspectBox = { x: number; y: number; width: number; height: number };

export type InspectFacts = {
  alive: true;
  tag: string;
  attributes: Record<string, string>;
  styles: Record<string, string>;
  box: InspectBox;
  visible: boolean;
  secret?: "password" | "card" | "code";
  /** how many aria- attributes past AGENT_INSPECT.aria were left out */
  left?: number;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && [...v].length <= max;

const isCoord = (v: unknown, min: number) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_COORD;

/** A box of whole CSS pixels, within MAX_COORD; null otherwise. */
export function parseInspectBox(v: unknown): InspectBox | null {
  if (!isRecord(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== 4 || !["x", "y", "width", "height"].every((k) => keys.includes(k))) {
    return null;
  }
  if (!isCoord(v.x, -MAX_COORD) || !isCoord(v.y, -MAX_COORD)) return null;
  if (!isCoord(v.width, 0) || !isCoord(v.height, 0)) return null;
  return {
    x: v.x as number,
    y: v.y as number,
    width: v.width as number,
    height: v.height as number,
  };
}

/**
 * The reply of an element's frame to an inspect (agent-fields' `inspectFactsOf`), checked: only
 * the fixed facts, each within its bound, and for a sensitive field no `aria-value*`; anything
 * else makes the whole reply malformed (null), so nothing past the list ever reaches the agent.
 * `{ alive: false }` when the element is gone.
 */
export function parseInspectReply(raw: unknown): InspectFacts | { alive: false } | null {
  if (!isRecord(raw)) return null;
  if (raw.alive === false && Object.keys(raw).length === 1) return { alive: false };
  if (raw.alive !== true) return null;
  const allowed = ["alive", "tag", "attributes", "styles", "box", "visible", "secret", "left"];
  if (Object.keys(raw).some((k) => !allowed.includes(k))) return null;
  if (!isText(raw.tag, AGENT_INSPECT.tag) || raw.tag === "") return null;
  if (typeof raw.visible !== "boolean") return null;
  const box = parseInspectBox(raw.box);
  if (!box) return null;
  let secret: InspectFacts["secret"];
  if (raw.secret !== undefined) {
    if (!INSPECT_SECRETS.includes(raw.secret as string)) return null;
    secret = raw.secret as InspectFacts["secret"];
  }
  if (!isRecord(raw.attributes) || !isRecord(raw.styles)) return null;
  let aria = 0;
  for (const [name, value] of Object.entries(raw.attributes)) {
    const isAria = ARIA_ATTRIBUTE.test(name);
    if (!isAria && !INSPECT_ATTRIBUTES.includes(name)) return null;
    if (isAria && ++aria > AGENT_INSPECT.aria) return null;
    if (isAria && secret && !INSPECT_SECRET_ARIA.includes(name)) return null;
    if (!isText(value, name === "href" ? AGENT_INSPECT.href : AGENT_INSPECT.value)) return null;
  }
  for (const [name, value] of Object.entries(raw.styles)) {
    if (!INSPECT_STYLES.includes(name) || !isText(value, AGENT_INSPECT.style)) return null;
  }
  const left = raw.left as number;
  if (
    raw.left !== undefined &&
    !(Number.isSafeInteger(left) && left > 0 && left <= INSPECT_LEFT_MAX)
  ) {
    return null;
  }
  return {
    alive: true,
    tag: raw.tag,
    attributes: { ...(raw.attributes as Record<string, string>) },
    styles: { ...(raw.styles as Record<string, string>) },
    box,
    visible: raw.visible,
    ...(secret ? { secret } : {}),
    ...(raw.left !== undefined ? { left: raw.left as number } : {}),
  };
}

/** The longest link address an inspect shows, as a page address is shown (AGENT_PAGE_URL_MAX). */
const HREF_SHOWN = 2048;

/**
 * The page's facts about one element as the agent reads them, inside the untrusted-content
 * delimiters the caller adds: one line of JSON with its tag, attributes and styles, written as a
 * list's line is (jsonLine), so that no page string spells a delimiter or a line of its own.
 * Values are shown as page strings are (NFKC, no invisible characters) and a link's address
 * without the user name and password it may carry (M21).
 */
export function inspectElementText(facts: InspectFacts): string {
  const attributes: Record<string, string> = {};
  for (const [name, value] of Object.entries(facts.attributes)) {
    attributes[name] =
      name === "href" ? agentUrl(value, HREF_SHOWN) : cutTo(shown(value), AGENT_INSPECT.value);
  }
  const styles: Record<string, string> = {};
  for (const [name, value] of Object.entries(facts.styles)) {
    styles[name] = cutTo(shown(value), AGENT_INSPECT.style);
  }
  return jsonLine({ tag: cutTo(shown(facts.tag), AGENT_INSPECT.tag), attributes, styles });
}

/** What a sensitive field is called in an inspect's result. */
const SECRET_NAMES: Readonly<Record<string, string>> = Object.freeze({
  password: "a password field",
  card: "a payment card field",
  code: "a one-time-code field",
});

/**
 * What Vimma says of the element before the page's facts (mcp/render.rs, `inspect_said`): its
 * visibility and box, what kind of secret it is, and the aria- attributes left out.
 */
export function inspectSaid(
  tab: string,
  label: string,
  r: { box: InspectBox; visible: boolean; frame: boolean; secret: string | null; left: number },
): string {
  const { x, y, width, height } = r.box;
  const seen = r.visible ? "visible" : "not visible (hidden, or of no size)";
  const view = r.frame ? "its frame's" : "the page's";
  const secret = r.secret ? ` It is ${SECRET_NAMES[r.secret]}: Vimma never gives its value.` : "";
  const left = r.left
    ? `\n[${r.left}${r.left === INSPECT_LEFT_MAX ? " or" : ""} more aria- attributes left out: ` +
      `vimma_inspect gives at most ${AGENT_INSPECT.aria}.]`
    : "";
  return (
    `Element ${label} in tab ${tab} of Vimma's agent workspace is ${seen}, its box at x ${x}, ` +
    `y ${y}, ${width} x ${height} CSS pixels of ${view} viewport.${secret} Its tag, attributes ` +
    `and computed styles, as the page gives them:${left}`
  );
}
