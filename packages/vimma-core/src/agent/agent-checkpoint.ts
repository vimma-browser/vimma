/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

/**
 * The agent checkpoints (docs/specs/mcp-checkpoints.md), pure: what makes a step a payment step
 * (C5, C6), the total a payment's question quotes (C7), and the replies the page's child sends
 * for them, checked like any reply from a content process. The browser asks each frame of an
 * agent tab whether it holds a payment card field and the frame of the control for its words and
 * the total before it (actors/agent-fields.mts); every string here is the page's.
 */

import { FILL_INVISIBLE } from "./agent-act.ts";
import { truncate } from "../ui/statusbar.ts";
import { C0_C1_CONTROLS } from "../text/unsafe-chars.ts";

/**
 * Words on a button that may pay (C6), in English, Finnish, Swedish, German, French and Spanish,
 * matched as whole words, case-insensitively, after NFKC. A fixed list, so the rule is the same
 * in every install: a phrase a checkout uses that is missing here is added for everyone. A phrase
 * that only leads to a checkout ("Buy now" on a product page) asks too; that costs one key. A
 * shop's way to its checkout ("Checkout", "Zur Kasse") is not a phrase, because every shop has
 * one and the step that pays asks (docs/specs/mcp-form-count.md FC2).
 */
export const PAY_PHRASES = Object.freeze([
  // English
  "pay",
  "buy",
  "buy now",
  "place order",
  "place your order",
  "order now",
  "confirm order",
  "complete order",
  "submit order",
  "complete purchase",
  "confirm purchase",
  "complete payment",
  "submit payment",
  "place my order",
  "purchase now",
  "complete checkout",
  // Finnish
  "maksa",
  "osta",
  "tilaa",
  "vahvista tilaus",
  "vahvista maksu",
  "tee tilaus",
  "lähetä tilaus",
  "vahvista ostos",
  // Swedish
  "betala",
  "köp",
  "slutför köp",
  "slutför köpet",
  "bekräfta köp",
  "bekräfta köpet",
  "bekräfta beställning",
  "bekräfta beställningen",
  "beställ",
  "slutför beställning",
  "slutför beställningen",
  "lägg beställning",
  "lägg beställningen",
  "skicka beställning",
  "skicka beställningen",
  // German
  "kaufen",
  "jetzt kaufen",
  "zahlungspflichtig bestellen",
  "kostenpflichtig bestellen",
  "jetzt bestellen",
  "zahlen",
  "bezahlen",
  "kauf abschließen",
  "bestellung abschicken",
  "bestellung absenden",
  "kauf bestätigen",
  "zahlung bestätigen",
  // French
  "payer",
  "acheter",
  "commander",
  "valider la commande",
  "confirmer la commande",
  "confirmer le paiement",
  "obligation de paiement",
  // Spanish
  "pagar",
  "comprar",
  "realizar pedido",
  "confirmar pedido",
  "finalizar compra",
  "confirmar compra",
  "confirmar pago",
  "obligación de pago",
]);

/** Words that name a total (C7), in the same languages, matched as the phrases are. */
export const TOTAL_WORDS = Object.freeze([
  "total",
  "totals",
  "amount due",
  "to pay",
  "yhteensä",
  "summa",
  "loppusumma",
  "maksettava",
  "totalt",
  "att betala",
  "gesamt",
  "gesamtsumme",
  "gesamtbetrag",
  "gesamtpreis",
  "endbetrag",
  "summe",
  "montant",
  "à payer",
  "importe",
]);

/** A payment question quotes the page's total cut at this many columns (C7). */
export const TOTAL_COLUMNS = 40;

/** What the child may send of a step (C6, C7, Behaviour 4), in UTF-16 code units. */
export const CHECKPOINT_CAPS = Object.freeze({
  texts: 4,
  text: 512,
  fields: 64,
  name: 512,
  value: 1024,
});

/**
 * Text folded for a match: lower case, and `ß` as `ss`, which is what an upper-case `ß` becomes
 * (`ABSCHLIESSEN`), so a page's capitals never hide a phrase.
 */
// Stryker disable next-line StringLiteral: at run time hasPayPhrase's upper-case reading makes `ß` `ss` too, and no total word has one
const fold = (s: string) => s.toLowerCase().replace(/ß/g, "ss");

/** A letter or a mark next to a phrase makes it part of another word. */
const LETTER = "[\\p{L}\\p{M}]";
const escape = (phrase: string) => phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** One expression for a list: each entry whole, its words apart by any white space. */
const wholeWords = (list: readonly string[]) =>
  new RegExp(
    `(?<!${LETTER})(?:${list.map((p) => fold(p).split(" ").map(escape).join("\\s+")).join("|")})(?!${LETTER})`,
    "u",
  );
const PAY = wholeWords(PAY_PHRASES);
const TOTAL = wholeWords(TOTAL_WORDS);

/** A currency, by symbol or code; a code only as a word of its own. */
const CURRENCY = `(?:[€$£¥]|(?<!${LETTER})(?:kr|sek|nok|dkk|eur|usd|gbp|chf|pln|zł)(?!${LETTER}))`;
/** An amount: digits with thousands apart by a space, dot, comma or apostrophe, and cents. */
const NUMBER = "\\d{1,3}(?:[ .,']\\d{3})*(?:[.,]\\d{1,2})?(?:[.,]-)?|\\d+(?:[.,]\\d{1,2})?";
/** Money: an amount with a currency before or after it, or the Swedish `199:-`. */
const MONEY = new RegExp(`${CURRENCY}\\s?(?:${NUMBER})|(?:${NUMBER})\\s?${CURRENCY}|\\d+:-`, "iu");

/** Control characters, which draw nothing or break the line. */
const CONTROL = new RegExp(C0_C1_CONTROLS, "g");
/** Characters that draw nothing (agent-act FILL_INVISIBLE), bidirectional controls among them. */
const INVISIBLE = new RegExp(
  `[${FILL_INVISIBLE.map(([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`).join("")}]`,
  "gu",
);

/**
 * The page's text as a checkpoint reads and shows it (C7; Behaviour 4): NFKC, white space as
 * one space, and control, bidirectional and invisible characters dropped, so that nothing hides
 * a phrase from the match or reorders the question.
 */
export function pageText(s: unknown): string {
  const nfkc = String(s ?? "").normalize("NFKC");
  // Stryker disable next-line Regex: runs of spaces are made one again below, after the characters dropped between them
  const spaced = nfkc.replace(/\s+/g, " ");
  return spaced.replace(CONTROL, "").replace(INVISIBLE, "").replace(/ {2,}/g, " ").trim();
}

/** Whether a control's text, accessible name or value holds a pay phrase (C6). */
export function hasPayPhrase(text: unknown): boolean {
  // Stryker disable next-line StringLiteral: any text without a pay phrase reads as "" does
  const raw = String(text ?? "");
  // Read as api-words.ts wordsOf reads an invisible character: dropped (before pageText makes
  // white space one space, as a byte order mark is white space to it; pageText drops the other
  // controls), and as a break between words (`Pay\u200Bnow`); and as pageText reads it.
  const readings = [
    pageText(raw),
    pageText(raw.replace(INVISIBLE, "")),
    pageText(raw.replace(CONTROL, " ").replace(INVISIBLE, " ")),
  ];
  // Both case folds: lower case, and upper case then lower case, a letter whose own lower case
  // is not the one its upper case gives taken in its simple mapping first.
  return readings.some(
    (t) => PAY.test(fold(t)) || PAY.test(fold(t.replace(/\u0130/g, "I").toUpperCase())),
  );
}

/**
 * Whether a step pays (C5, C6, narrowed by docs/specs/agent-one-question.md decision 4): the
 * tab's page holds a payment card field in any frame, or the control the step acts on has a pay
 * phrase in any of its words and the page states a total (C7). A payment step is refused, not
 * asked, so pay words alone, which also name buttons that only lead on to a form, are not one;
 * the total keeps a saved card that pays from one button.
 * @param total  the text of the total the child found in the control's document, or the page's
 * @param unread  the page's total could not be read (no answer in time, or a failed read): pay
 *   words then count as a payment step, so that a doubt fails closed
 */
export function isPayStep({
  cards,
  texts,
  total,
  unread = false,
}: {
  cards: boolean;
  texts: readonly unknown[];
  total?: unknown;
  unread?: boolean;
}): boolean {
  return cards || (texts.some(hasPayPhrase) && (unread || isStatedTotal(total)));
}

/**
 * Whether a step may pay, the wider test a double-click is refused by (security.md M110): a card
 * field on the page, or pay words on the control, with or without a total. A second click is
 * cheap to refuse, and a pay button whose total Vimma did not find would still pay twice.
 */
export function mayPay({ cards, texts }: { cards: boolean; texts: readonly unknown[] }): boolean {
  return cards || texts.some(hasPayPhrase);
}

/** Whether an element's text states a total (C7): a total word and an amount of money. */
export function isStatedTotal(text: unknown): boolean {
  const t = fold(pageText(text));
  return TOTAL.test(t) && MONEY.test(t);
}

/**
 * The total as a payment's question quotes it (C7): the page's text, cleaned, cut at
 * TOTAL_COLUMNS; null when it states no total.
 */
export function statedTotal(text: unknown): string | null {
  if (!isStatedTotal(text)) return null;
  return truncate(pageText(text), TOTAL_COLUMNS, "end");
}

const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;

const isRecord = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * The child's words for the control a step acts on (C6) and the text of the total before it
 * (C7), checked: a fresh copy, or null when anything is malformed or over its cap.
 */
export function parsePayInfo(raw: unknown): { texts: string[]; total?: string } | null {
  if (!isRecord(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (!Array.isArray(v.texts) || v.texts.length > CHECKPOINT_CAPS.texts) return null;
  if (!v.texts.every((t) => isText(t, CHECKPOINT_CAPS.text))) return null;
  const out: { texts: string[]; total?: string } = { texts: [...v.texts] };
  if (v.total !== undefined) {
    if (!isText(v.total, CHECKPOINT_CAPS.text)) return null;
    out.total = v.total;
  }
  return out;
}

/**
 * One field a submission sends: its value, or `secret` (a password, card or one-time-code field,
 * whose value is never read), or `file`, or `opaque` (an entry none of the form's HTML fields
 * accounts for, such as a form-associated custom element's, whose value is never read; with
 * `file` when it is a file); `filled`: a secret field holds a value, or a file field a file
 * (docs/specs/agent-one-question.md behaviour 6), said without the value or the file;
 * `text`: a field someone types into (a textarea, a text-like input),
 * `identity`: a name, contact, address or birth-date field (docs/specs/mcp-consequence.md K2);
 * `cut`: its value was longer than the child sends, so what it holds past the cut is not known
 * (K3).
 */
export type SentField = {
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
 * `hidden`: hidden fields sent but not listed; `more`: fields past the cap; `unread`: the page's
 * script may add to what is sent as the form's entries are built (a `formdata` listener), or the
 * child could not build them, so what it sends is not known whole (K3); `holds`: of every field
 * the form sends, listed or past the cap, one holds a secret's value (`secret`) or a file (`file`)
 * (docs/specs/agent-one-question.md behaviour 6).
 */
export type SentFields = {
  fields: SentField[];
  hidden: number;
  more: number;
  unread?: true;
  holds?: "secret" | "file";
};

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * What a form submission sends (Behaviour 4), as the child read it, checked: a fresh copy, or
 * null when anything is malformed or over its cap, or a secret field carries a value.
 */
export function parseSentFields(raw: unknown): SentFields | null {
  if (!isRecord(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (!Array.isArray(v.fields) || v.fields.length > CHECKPOINT_CAPS.fields) return null;
  if (!isCount(v.hidden) || !isCount(v.more)) return null;
  if (v.unread !== undefined && v.unread !== true) return null;
  if (v.holds !== undefined && v.holds !== "secret" && v.holds !== "file") return null;
  const fields: SentField[] = [];
  for (const f of v.fields) {
    if (!isRecord(f)) return null;
    const { name, value, secret, file, opaque, filled, text, identity, cut } = f as Record<
      string,
      unknown
    >;
    if (!isText(name, CHECKPOINT_CAPS.name)) return null;
    for (const mark of [secret, file, opaque, filled, text, identity, cut]) {
      if (mark !== undefined && mark !== true) return null;
    }
    // Only a secret or a file field of the form's own says whether it holds something.
    if (filled && (opaque || !(secret || file))) return null;
    if (
      value !== undefined &&
      (secret || file || opaque || !isText(value, CHECKPOINT_CAPS.value))
    ) {
      return null;
    }
    const out: SentField = { name: name };
    if (secret) out.secret = true;
    else if (file) out.file = true;
    else if (!opaque) out.value = typeof value === "string" ? value : "";
    if (opaque) out.opaque = true;
    if (filled) out.filled = true;
    if (text) out.text = true;
    if (identity) out.identity = true;
    if (cut) out.cut = true;
    fields.push(out);
  }
  return {
    fields,
    hidden: v.hidden,
    more: v.more,
    ...(v.unread ? { unread: true } : {}),
    ...(v.holds ? { holds: v.holds } : {}),
  };
}

/**
 * Whether a submission sends a value only the user can have entered (docs/specs/agent-one-question.md
 * behaviour 6, decision 6; security.md M116): a password, card or one-time-code field that holds
 * a value (`secret`), else a file field that holds a file (`file`); null when it sends neither.
 * An agent's fill never sets such a field (M27), so the send is refused and handed to the user. A
 * form Vimma could not read (`sent` null, an entry it could not read) is not one, because a
 * refusal on every such form would stop tasks, and the agent could not have typed a secret there.
 */
export function secretSend(sent: SentFields | null): "secret" | "file" | null {
  // Stryker disable next-line ArrayDeclaration: a stand-in string has no secret or file mark
  const filled = sent?.fields.filter((f) => f.filled && !f.opaque) ?? [];
  if (sent?.holds === "secret" || filled.some((f) => f.secret)) return "secret";
  return sent?.holds === "file" || filled.some((f) => f.file) ? "file" : null;
}

/**
 * What a click sends with its own document's fields counted (`own`), and the text the agent
 * inserted in rich text editors of the tab's other frames (`others`, one reply a frame, null for
 * a frame that did not say in time; agent-browser-parity P15): a page's script may send an
 * editor's text from any of its frames, so it counts as text the click sends. Past the cap of
 * fields the rest is counted in `more`; a frame that did not say makes the whole unread, so that
 * a doubt asks (mcp-consequence K3). Null when `own` is: what is not known stays unknown.
 */
export function withOtherFrames(
  own: SentFields | null,
  others: (SentFields | null)[],
): SentFields | null {
  if (!own) return null;
  const fields = [...own.fields];
  let more = own.more;
  let unread = own.unread === true;
  for (const other of others) {
    if (!other) {
      unread = true;
      continue;
    }
    more += other.more;
    for (const f of other.fields) {
      if (fields.length < CHECKPOINT_CAPS.fields) fields.push(f);
      else more++;
    }
  }
  const holds = [own, ...others].map((f) => f?.holds);
  const held = holds.includes("secret") ? "secret" : holds.includes("file") ? "file" : null;
  return {
    fields,
    hidden: own.hidden,
    more,
    ...(unread ? { unread: true as const } : {}),
    ...(held ? { holds: held } : {}),
  };
}

/**
 * Autocomplete field names of a person's identity, contact or address (docs/specs/mcp-consequence.md
 * K2): a form that sends one asks under a grant. The child also counts the names form autofill's
 * address heuristics infer, and `type=email` and `type=tel`.
 */
export const IDENTITY_FIELDS = Object.freeze([
  "name",
  "honorific-prefix",
  "given-name",
  "additional-name",
  "family-name",
  "honorific-suffix",
  "nickname",
  "username",
  "organization-title",
  "organization",
  "street-address",
  "address-line1",
  "address-line2",
  "address-line3",
  "address-level1",
  "address-level2",
  "address-level3",
  "address-level4",
  "country",
  "country-name",
  "postal-code",
  "bday",
  "bday-day",
  "bday-month",
  "bday-year",
  "sex",
  "email",
  "impp",
  "tel",
  "tel-country-code",
  "tel-national",
  "tel-area-code",
  "tel-local",
  "tel-local-prefix",
  "tel-local-suffix",
  "tel-extension",
]);

/**
 * A value that is only a quantity: up to three ASCII digits, and decimals (`2`, `1,5`, `-3`,
 * `10.00`), on the raw value, so that digits of other scripts or compatibility forms, which a
 * cleaning would turn into ASCII, never pass; a longer number (a code, a PIN, an account) is
 * free text.
 */
const NUMBER_ONLY = /^[-+]?[0-9]{1,3}(?:[.,][0-9]{1,3})?$/;

/**
 * Whether a form submission has a consequence the user has to judge under a grant
 * (docs/specs/mcp-consequence.md K2, K3): it pays, or it sends a secret, a file, an identity
 * field or free text (a typed value that is not empty and not only a quantity); or what it
 * sends is not known whole (`sent` null, fields past the cap, a value cut or not read, the
 * page's script adding to it), because a doubt asks.
 */
export function isConsequential({ pay, sent }: { pay: boolean; sent: SentFields | null }): boolean {
  if (pay || !sent || sent.more > 0 || sent.unread) return true;
  return sent.fields.some(
    (f) =>
      f.secret ||
      f.file ||
      f.opaque ||
      f.identity ||
      f.cut ||
      // Stryker disable next-line StringLiteral: reached only when pageText(f.value) is not empty, so f.value is not null or undefined
      (f.text && !!pageText(f.value) && !NUMBER_ONLY.test(String(f.value ?? "").trim())),
  );
}

/**
 * Whether a form checkpoint may offer `a`, which allows its button on its site for its next 50
 * sends in the grant (docs/specs/mcp-consequence.md K5, mcp-form-count FC1): never for a payment, a secret or a file, nor
 * when what it sends is not known whole (`sent` null, fields past the cap, a value cut or not
 * read, the page's script adding to it), since an allowance must not rest on a form Vimma did
 * not read whole.
 */
export function mayAllowHere({ pay, sent }: { pay: boolean; sent: SentFields | null }): boolean {
  if (pay || !sent || sent.more > 0 || sent.unread) return false;
  return !sent.fields.some((f) => f.secret || f.file || f.opaque || f.cut);
}

/**
 * The allowance `a` makes (docs/specs/mcp-consequence.md K5): the tab's site, the form's method,
 * its destination's scheme, host, port and path (not the query, which differs per product), and
 * the pressed button's text as a checkpoint cleans it; null when one is missing.
 */
export function allowanceKey({
  site,
  method,
  action,
  text,
}: {
  site: string;
  method: string;
  action: string;
  text: string;
}): string | null {
  if (!site) return null;
  let to: string;
  try {
    const url = new URL(action);
    to = `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return null;
  }
  return JSON.stringify([site, String(method).toLowerCase(), to, pageText(text)]);
}
