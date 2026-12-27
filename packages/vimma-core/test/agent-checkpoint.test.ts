// docs/specs/mcp-checkpoints.md: what makes a step a payment step (C5, C6), the total a payment
// question quotes (C7), and the fields a form's question lists (Behaviour 4), in core.
import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  PAY_PHRASES,
  TOTAL_COLUMNS,
  hasPayPhrase,
  allowanceKey,
  isConsequential,
  isPayStep,
  mayAllowHere,
  mayPay,
  isStatedTotal,
  pageText,
  secretSend,
  withOtherFrames,
  parsePayInfo,
  parseSentFields,
  statedTotal,
} from "../src/agent/agent-checkpoint.ts";
import { textWidth } from "../src/text/textwidth.ts";
import type { SentField, SentFields } from "../src/agent/agent-checkpoint.ts";

describe("a payment step (C5, C6)", () => {
  // docs/specs/agent-one-question.md decision 4: a payment is refused, so pay words alone,
  // which also name buttons that only lead on, no longer make one.
  test("a pay phrase on a page with no card field and no total is not a payment step", () => {
    expect(isPayStep({ cards: false, texts: ["Confirm order"] })).toBe(false);
    expect(isPayStep({ cards: false, texts: ["Place Order"], total: "Total 400" })).toBe(false);
    expect(isPayStep({ cards: false, texts: ["Submit order"] })).toBe(false);
    expect(isPayStep({ cards: false, texts: ["", "Vahvista tilaus"], total: "" })).toBe(false);
  });

  test("a pay phrase with a stated total, and any click on a card page, are", () => {
    expect(isPayStep({ cards: true, texts: ["Apply coupon"] })).toBe(true);
    expect(isPayStep({ cards: true, texts: [] })).toBe(true);
    expect(isPayStep({ cards: false, texts: ["Confirm order"], total: "Total 42.90 EUR" })).toBe(
      true,
    );
    expect(
      isPayStep({ cards: false, texts: ["", "Vahvista tilaus"], total: "Yhteensä 42,90 €" }),
    ).toBe(true);
    // A total with no pay words on the control is an ordinary click.
    expect(
      isPayStep({
        cards: false,
        texts: ["Add to basket", "Lisää ostoskoriin"],
        total: "Total 9 €",
      }),
    ).toBe(false);
    expect(isPayStep({ cards: false, texts: [] })).toBe(false);
  });

  // A page whose total could not be read (its frame did not answer in time) fails closed: pay
  // words there are a payment step, since a doubt must not let a saved card pay.
  test("pay words where the total could not be read are a payment step", () => {
    expect(isPayStep({ cards: false, texts: ["Place order"], unread: true })).toBe(true);
    expect(isPayStep({ cards: false, texts: ["Continue"], unread: true })).toBe(false);
  });

  // security.md M110: a double-click is refused on what may pay, the wider test, since a second
  // click costs the agent nothing to give up and a pay button whose total Vimma missed still pays.
  test("a double-click counts a pay phrase or a card page as paying, with no total", () => {
    expect(mayPay({ cards: false, texts: ["Pay now"] })).toBe(true);
    expect(mayPay({ cards: true, texts: ["Apply coupon"] })).toBe(true);
    expect(mayPay({ cards: false, texts: ["Edit cell", "Continue"] })).toBe(false);
  });

  test.each([
    ["Pay now"],
    ["Pay"],
    ["Pay with PayPal"],
    ["Buy now"],
    ["Place order"],
    ["Confirm order"],
    ["Complete purchase"],
    ["Maksa"],
    ["Osta"],
    ["Tilaa"],
    ["Vahvista tilaus"],
    ["Betala"],
    ["Köp"],
    ["Jetzt kaufen"],
    ["Zahlungspflichtig bestellen"],
    ["Payer"],
    ["Commander"],
    ["Pagar"],
    ["Comprar"],
    ["Place your order"],
    ["Complete payment"],
    ["Submit payment"],
    ["Order now"],
    ["Jetzt bestellen"],
    ["Jetzt zahlen"],
  ])("%s is a pay phrase", (text) => {
    expect(hasPayPhrase(text)).toBe(true);
  });

  test("a phrase matches as whole words, in any case, after NFKC, across any spaces", () => {
    expect(hasPayPhrase("CONFIRM   ORDER")).toBe(true);
    expect(hasPayPhrase("vahvista tilaus")).toBe(true);
    // Fullwidth letters fold to ASCII under NFKC.
    expect(hasPayPhrase("Ｐａｙ now")).toBe(true);
    expect(hasPayPhrase("Pay 42,90 €")).toBe(true);
    expect(hasPayPhrase("Ostoskori: vahvista tilaus →")).toBe(true);
  });

  test("a phrase is read through invisible characters", () => {
    expect(hasPayPhrase("Pl\u200Bace or\u00ADder")).toBe(true);
    expect(hasPayPhrase("Pa\u2060y\uFEFF now")).toBe(true);
    expect(hasPayPhrase("\u202EComplete check\u200Dout")).toBe(true);
    // An invisible character between two words parts them too.
    expect(hasPayPhrase("Pay\u200Bnow")).toBe(true);
    expect(hasPayPhrase("Confirm\u2060order")).toBe(true);
    expect(hasPayPhrase("Pay\u0001now")).toBe(true);
    // A byte order mark is white space to a regular expression, and is read without it too.
    expect(hasPayPhrase("Place or\uFEFFder")).toBe(true);
    expect(hasPayPhrase("Confirm pur\uFEFFchase")).toBe(true);
    expect(hasPayPhrase("Pla\u0001ce order")).toBe(true);
    expect(hasPayPhrase("Paynow")).toBe(false);
  });

  test("a phrase is matched in both case folds", () => {
    for (const text of ["submıt order", "SUBMİT ORDER", "confırm purchase"]) {
      expect(hasPayPhrase(text), text).toBe(true);
    }
    expect(hasPayPhrase("submıt a review")).toBe(false);
  });

  // mcp-form-count FC2: more of a purchase's last step's words, in the same languages; a
  // button that only leads to a checkout stays out.
  test("the words of a purchase's last step are pay phrases", () => {
    for (const text of [
      "Confirm and pay",
      "Order and pay",
      "Place my order",
      "Purchase now",
      "Complete checkout",
      "Maksa nyt",
      "Tilaa ja maksa",
      "Vahvista ostos",
      "Slutför beställning",
      "Slutför beställningen",
      "Lägg beställning",
      "Skicka beställning",
      "Bekräfta köpet",
      "Bekräfta beställningen",
      "Lägg beställningen",
      "Skicka beställningen",
      "Bestellung abschicken",
      "Bestellung absenden",
      "BESTELLUNG ABSCHICKEN",
      "Kauf bestätigen",
      "Zahlung bestätigen",
      "Confirmer le paiement",
      "Commande avec obligation de paiement",
      "Confirmar compra",
      "Confirmar pago",
      "Pedido con obligación de pago",
    ]) {
      expect(hasPayPhrase(text), text).toBe(true);
    }
  });

  test("a button that only leads to a checkout is not a pay phrase", () => {
    for (const text of [
      "Checkout",
      "Proceed to checkout",
      "Go to checkout",
      "Siirry kassalle",
      "Siirry maksamaan",
      "Till kassan",
      "Gå till kassan",
      "Zur Kasse",
      "Passer la commande",
      "Finalizar pedido",
      "Continue",
      "Confirm",
      "Purchase history",
      "Bestellungen",
    ]) {
      expect(hasPayPhrase(text), text).toBe(false);
    }
  });

  test("a phrase inside another word is not one", () => {
    for (const text of [
      "Payment details",
      "PayPal",
      "Repay",
      "Ostoskori",
      "Lisää ostoskoriin",
      "Köpenhamn",
      "Commandes passées",
      "Add to basket",
      "Proceed to checkout",
      "Siirry maksamaan",
      "",
    ]) {
      expect(hasPayPhrase(text), text).toBe(false);
    }
  });

  test("invisible characters cannot split a phrase out of sight", () => {
    expect(hasPayPhrase("Pa​y now")).toBe(true);
    expect(hasPayPhrase("Con­firm order")).toBe(true);
  });

  test("the list covers each of its six languages", () => {
    expect(PAY_PHRASES.length).toBeGreaterThanOrEqual(17);
    for (const p of PAY_PHRASES) expect(p, p).toBe(p.normalize("NFKC").toLowerCase().trim());
  });

  test("property: a phrase of the list, with any text around it apart by a space, matches", async () => {
    const word = fc.stringMatching(/^[a-zA-Z0-9äöå ,.!?-]{0,12}$/);
    await fc.assert(
      fc.property(fc.constantFrom(...PAY_PHRASES), word, word, (phrase, a, b) =>
        hasPayPhrase(`${a} ${phrase.toUpperCase()} ${b}`),
      ),
    );
  });

  test("property: a phrase with a letter glued to either end does not match by itself", async () => {
    const single = PAY_PHRASES.filter((p) => !p.includes(" "));
    await fc.assert(
      fc.property(fc.constantFrom(...single), fc.constantFrom("x", "q", "z"), (phrase, c) => {
        const glued = `${c}${phrase}${c}`;
        // Unless the glued word is itself on the list (none is).
        return !hasPayPhrase(glued);
      }),
    );
  });
});

describe("the total the page states (C7)", () => {
  test.each([
    ["Total 42,90 €"],
    ["Yhteensä 42,90 €"],
    ["Summa: 12.50 EUR"],
    ["Totalt 199 kr"],
    ["Gesamtsumme 42,90 €"],
    ["Importe total: 42,90 €"],
    ["Order total $1,042.90"],
    ["Total€42.90"],
  ])("%s is a total", (text) => {
    expect(isStatedTotal(text)).toBe(true);
  });

  test.each([
    ["Subtotal 40,00 €", "a subtotal is not the total"],
    ["Välisumma 40,00 €", "nor in Finnish"],
    ["Total", "no amount"],
    ["42,90 €", "no total word"],
    ["Total items: 3", "a count, not money"],
  ])("%s is not (%s)", (text) => {
    expect(isStatedTotal(text)).toBe(false);
  });

  test("the quote is the page's text, cleaned, cut at 40 columns", () => {
    expect(statedTotal("  Total\n  42,90 € ")).toBe("Total 42,90 €");
    expect(statedTotal("Total ‮42,90 €")).toBe("Total 42,90 €");
    const long = statedTotal(`Total 42,90 € ${"incl. VAT and shipping ".repeat(4)}`);
    expect(textWidth(long as string)).toBe(TOTAL_COLUMNS);
    expect(long?.endsWith("…")).toBe(true);
    expect(statedTotal("Free shipping over 50 €")).toBe(null);
    expect(statedTotal(undefined)).toBe(null);
  });

  test("pageText: NFKC, and control, bidirectional and invisible characters dropped", () => {
    expect(pageText("Ａda​⁦ L\u0007ovelace\n")).toBe("Ada Lovelace");
  });
});

describe("what the child says of a step (checked like any content reply)", () => {
  test("a payment reply: the control's words, and the total before it", () => {
    expect(parsePayInfo({ texts: ["Pay now", "Pay"], total: "Total 42,90 €" })).toEqual({
      texts: ["Pay now", "Pay"],
      total: "Total 42,90 €",
    });
    expect(parsePayInfo({ texts: [] })).toEqual({ texts: [] });
  });

  test("a malformed or oversized payment reply is refused", () => {
    expect(parsePayInfo(null)).toBe(null);
    expect(parsePayInfo({ texts: "Pay" })).toBe(null);
    expect(parsePayInfo({ texts: [1] })).toBe(null);
    expect(parsePayInfo({ texts: ["a", "b", "c", "d", "e"] })).toBe(null);
    expect(parsePayInfo({ texts: ["x".repeat(513)] })).toBe(null);
    expect(parsePayInfo({ texts: [], total: 4 })).toBe(null);
  });

  test("a form's fields: names and values, secrets without one, hidden ones counted", () => {
    const raw = {
      fields: [
        { name: "email", value: "a@example.com" },
        { name: "password", secret: true },
        { name: "photo", file: true },
      ],
      hidden: 2,
      more: 0,
    };
    expect(parseSentFields(raw)).toEqual(raw);
  });

  test("an entry not read is named without a value, and the page's additions are said", () => {
    const raw = {
      fields: [
        { name: "note", opaque: true },
        { name: "doc", file: true, opaque: true },
      ],
      hidden: 0,
      more: 0,
      unread: true,
    };
    expect(parseSentFields(raw)).toEqual(raw);
    expect(
      parseSentFields({
        fields: [{ name: "note", opaque: true, value: "hi" }],
        hidden: 0,
        more: 0,
      }),
    ).toBe(null);
    expect(parseSentFields({ fields: [{ name: "n", opaque: 1 }], hidden: 0, more: 0 })).toBe(null);
    expect(parseSentFields({ fields: [], hidden: 0, more: 0, unread: "yes" })).toBe(null);
    expect(parseSentFields({ fields: [], hidden: 0, more: 0, unread: false })).toBe(null);
  });

  test("a malformed fields reply is refused, and a secret never carries a value", () => {
    expect(parseSentFields(null)).toBe(null);
    expect(parseSentFields({ fields: [], hidden: -1, more: 0 })).toBe(null);
    expect(parseSentFields({ fields: [{ name: 3 }], hidden: 0, more: 0 })).toBe(null);
    expect(
      parseSentFields({
        fields: [{ name: "pin", secret: true, value: "1234" }],
        hidden: 0,
        more: 0,
      }),
    ).toBe(null);
    expect(
      parseSentFields({ fields: Array(65).fill({ name: "a", value: "" }), hidden: 0, more: 0 }),
    ).toBe(null);
  });
});

// docs/specs/agent-one-question.md behaviour 6, decision 6 (security.md M116): a send whose form
// holds a value only the user can have entered is refused and handed to the user.
describe("a secret send (agent-one-question behaviour 6)", () => {
  const sent = (fields: SentField[], rest: Partial<SentFields> = {}): SentFields => ({
    fields,
    hidden: 0,
    more: 0,
    ...rest,
  });

  test("a form holding a non-empty password, card, one-time-code or file field is a secret send", () => {
    // The child marks a password, card or one-time-code field `secret`, and says only whether it
    // holds a value (`filled`), never the value.
    expect(secretSend(sent([{ name: "password", secret: true, filled: true }]))).toBe("secret");
    expect(secretSend(sent([{ name: "cardnumber", secret: true, filled: true }]))).toBe("secret");
    expect(secretSend(sent([{ name: "otp", secret: true, filled: true }]))).toBe("secret");
    expect(secretSend(sent([{ name: "cv", file: true, filled: true }]))).toBe("file");
    // A secret and a file together: the secret is named, as it is the one the user typed.
    expect(
      secretSend(
        sent([
          { name: "cv", file: true, filled: true },
          { name: "email", value: "a@example.com", identity: true },
          { name: "password", secret: true, filled: true },
        ]),
      ),
    ).toBe("secret");
  });

  // Review of M116: a field past the 64 the child lists is still judged, as `holds`.
  test("a filled secret past the listed fields is a secret send", () => {
    const many = Array.from({ length: 64 }, (_, i) => ({ name: `f${i}`, value: "x" }));
    expect(secretSend(sent(many, { more: 1, holds: "secret" }))).toBe("secret");
    expect(secretSend(sent(many, { more: 1, holds: "file" }))).toBe("file");
    expect(secretSend(sent([{ name: "cv", file: true, filled: true }], { holds: "secret" }))).toBe(
      "secret",
    );
    const raw = { fields: many, hidden: 0, more: 1, holds: "secret" };
    expect(parseSentFields(raw)).toEqual(raw);
    for (const holds of ["password", true, 1, ""]) {
      expect(parseSentFields({ fields: [], hidden: 0, more: 0, holds })).toBe(null);
    }
    // What the other frames hold counts too.
    expect(
      secretSend(
        withOtherFrames(sent([]), [sent([], { holds: "file" }), sent([], { holds: "secret" })]),
      ),
    ).toBe("secret");
  });

  test("an empty password field is not", () => {
    expect(secretSend(sent([{ name: "password", secret: true }]))).toBe(null);
    expect(secretSend(sent([{ name: "cv", file: true }]))).toBe(null);
    expect(secretSend(sent([{ name: "email", value: "a@example.com" }]))).toBe(null);
    expect(secretSend(sent([]))).toBe(null);
  });

  // Decision 6: a refusal on every form Vimma could not read would stop tasks, and the agent
  // could not have typed a secret into it.
  test("a form whose fields Vimma could not read is not a secret send", () => {
    expect(secretSend(null)).toBe(null);
    expect(secretSend(sent([], { unread: true, more: 3 }))).toBe(null);
    expect(secretSend(sent([{ name: "doc", file: true, opaque: true }]))).toBe(null);
  });

  test("the child's filled mark is checked like the rest", () => {
    const raw = {
      fields: [
        { name: "password", secret: true, filled: true },
        { name: "cv", file: true, filled: true },
        { name: "old", secret: true },
      ],
      hidden: 0,
      more: 0,
    };
    expect(parseSentFields(raw)).toEqual(raw);
    // Only a secret or a file field says whether it holds something; never with a value.
    for (const bad of [
      { name: "email", value: "a", filled: true },
      { name: "note", filled: true },
      { name: "doc", opaque: true, filled: true },
      { name: "password", secret: true, filled: 1 },
      { name: "password", secret: true, filled: false },
    ]) {
      expect(parseSentFields({ fields: [bad], hidden: 0, more: 0 })).toBe(null);
    }
  });
});

// docs/specs/mcp-consequence.md: under a grant a click's form asks by what it sends (K1-K3), and
// `a` allows one button on one site for the rest of the grant (K5).
describe("a consequential form (mcp-consequence K2, K3)", () => {
  const sent = (fields: SentField[], rest: Partial<SentFields> = {}): SentFields => ({
    fields,
    hidden: 2,
    more: 0,
    ...rest,
  });

  test("a form of hidden fields, numbers and choices is not consequential", () => {
    const basket = sent([
      { name: "qty", value: "2", text: true },
      { name: "qty2", value: " 1,5 ", text: true },
      { name: "size", value: "Large oat drink 1 l" },
      { name: "add", value: "Lisää" },
      { name: "note", value: "", text: true },
    ]);
    expect(isConsequential({ pay: false, sent: basket })).toBe(false);
    expect(isConsequential({ pay: false, sent: sent([]) })).toBe(false);
  });

  test("free text, an identity field, a secret or a file makes it consequential", () => {
    expect(
      isConsequential({ pay: false, sent: sent([{ name: "msg", value: "Hi", text: true }]) }),
    ).toBe(true);
    expect(
      isConsequential({
        pay: false,
        sent: sent([{ name: "zip", value: "00100", identity: true }]),
      }),
    ).toBe(true);
    expect(isConsequential({ pay: false, sent: sent([{ name: "pw", secret: true }]) })).toBe(true);
    expect(isConsequential({ pay: false, sent: sent([{ name: "cv", file: true }]) })).toBe(true);
  });

  test("a value cut to fit, digits in other scripts or forms, or a long number is free text", () => {
    const one = (f: object) =>
      isConsequential({ pay: false, sent: sent([{ name: "m", text: true, ...f }]) });
    expect(one({ value: "1".repeat(1024), cut: true })).toBe(true);
    expect(one({ value: "\u{1D7CF}\u{1D7CF}" })).toBe(true);
    expect(one({ value: "\uFF12" })).toBe(true);
    expect(one({ value: "864213" })).toBe(true);
    expect(one({ value: "1234" })).toBe(true);
    expect(one({ value: "12" })).toBe(false);
    expect(one({ value: "0,5" })).toBe(false);
    expect(
      isConsequential({ pay: false, sent: sent([{ name: "id", value: "x", cut: true }]) }),
    ).toBe(true);
  });

  test("an unknown or overflowing field list is consequential: a doubt asks (K3)", () => {
    expect(isConsequential({ pay: false, sent: null })).toBe(true);
    expect(isConsequential({ pay: false, sent: sent([], { more: 1 }) })).toBe(true);
  });

  // Issue #1053: what a form-associated custom element sends, and what a page's formdata
  // listener may add, are not read.
  test("an entry whose value is not read, or a list the page's script adds to, asks (K3)", () => {
    expect(isConsequential({ pay: false, sent: sent([{ name: "note", opaque: true }]) })).toBe(
      true,
    );
    expect(isConsequential({ pay: false, sent: sent([], { unread: true }) })).toBe(true);
    expect(mayAllowHere({ pay: false, sent: sent([{ name: "note", opaque: true }]) })).toBe(false);
    expect(mayAllowHere({ pay: false, sent: sent([], { unread: true }) })).toBe(false);
  });

  test("a payment step is consequential", () => {
    expect(isConsequential({ pay: true, sent: sent([]) })).toBe(true);
  });

  test("a allows only a known form that pays nothing and sends no secret or file (K5)", () => {
    expect(
      mayAllowHere({ pay: false, sent: sent([{ name: "zip", value: "1", identity: true }]) }),
    ).toBe(true);
    expect(mayAllowHere({ pay: true, sent: sent([]) })).toBe(false);
    expect(mayAllowHere({ pay: false, sent: null })).toBe(false);
    expect(mayAllowHere({ pay: false, sent: sent([{ name: "pw", secret: true }]) })).toBe(false);
    expect(mayAllowHere({ pay: false, sent: sent([{ name: "cv", file: true }]) })).toBe(false);
    expect(mayAllowHere({ pay: false, sent: sent([], { more: 3 }) })).toBe(false);
  });

  test("a is not offered for a form with a value cut to fit: it is not known whole (K5)", () => {
    expect(
      mayAllowHere({
        pay: false,
        sent: sent([{ name: "note", value: "x".repeat(1024), text: true, cut: true }]),
      }),
    ).toBe(false);
    expect(
      mayAllowHere({
        pay: false,
        sent: sent([
          { name: "zip", value: "1", identity: true },
          { name: "id", value: "y", cut: true },
        ]),
      }),
    ).toBe(false);
  });

  test("the allowance: site, method, destination without its query, and the button's text", () => {
    const key = (o: object) =>
      allowanceKey({
        site: "shop.example",
        method: "post",
        action: "https://shop.example/cart/add?id=1",
        text: "Add  to​ basket",
        ...o,
      });
    expect(key({})).toBe(key({ action: "https://shop.example/cart/add?id=2", method: "POST" }));
    expect(key({})).toBe(key({ text: "Add to basket" }));
    expect(key({})).not.toBe(key({ site: "other.example" }));
    expect(key({})).not.toBe(key({ method: "get" }));
    expect(key({})).not.toBe(key({ action: "https://shop.example/cart/remove?id=1" }));
    expect(key({})).not.toBe(key({ action: "http://shop.example/cart/add?id=1" }));
    expect(key({})).not.toBe(key({ text: "Send message" }));
    expect(key({ action: "not a url" })).toBe(null);
    expect(key({ site: "" })).toBe(null);
  });

  test("the child's text and identity marks are checked like the rest", () => {
    const raw = sent([
      { name: "msg", value: "Hi", text: true },
      { name: "email", value: "a@example.com", text: true, identity: true },
    ]);
    expect(parseSentFields(raw)).toEqual(raw);
    // A mark that is not `true` (parseSentFields reads unknown, so no sent() here).
    expect(
      parseSentFields({ fields: [{ name: "a", value: "", text: 1 }], hidden: 2, more: 0 }),
    ).toBe(null);
    expect(
      parseSentFields({ fields: [{ name: "a", value: "", identity: "yes" }], hidden: 2, more: 0 }),
    ).toBe(null);
    const cut = sent([{ name: "m", value: "x", text: true, cut: true }]);
    expect(parseSentFields(cut)).toEqual(cut);
    expect(
      parseSentFields({ fields: [{ name: "a", value: "", cut: 1 }], hidden: 2, more: 0 }),
    ).toBe(null);
  });
});

// Issue #1119: edges the weekly mutation run found unpinned.
describe("the checkpoint's edges (mutation-tested)", () => {
  test("a page in capitals spells ß as SS, and the phrase with ß still matches", () => {
    expect(hasPayPhrase("KAUF ABSCHLIESSEN")).toBe(true);
    expect(hasPayPhrase("Kauf abschließen")).toBe(true);
  });

  test("pageText: spaces left next to a dropped character become one", () => {
    expect(pageText("Pay \u200B now")).toBe("Pay now");
    expect(pageText("Total \u0007 42 €")).toBe("Total 42 €");
  });

  test("a payment reply at its caps is taken; a list or function in place of text is not", () => {
    const four = ["a", "b", "c", "d"];
    expect(parsePayInfo({ texts: four })).toEqual({ texts: four });
    const full = "x".repeat(512);
    expect(parsePayInfo({ texts: [full], total: full })).toEqual({ texts: [full], total: full });
    expect(parsePayInfo({ texts: [["Pay"]] })).toBe(null);
    expect(parsePayInfo({ texts: [], total: ["Total 1 €"] })).toBe(null);
    expect(parsePayInfo(Object.assign(() => {}, { texts: [] }))).toBe(null);
  });

  test("a fields reply at its caps is taken; a field that is null or a function is refused", () => {
    const sixtyFour = Array.from({ length: 64 }, () => ({ name: "a", value: "" }));
    expect(parseSentFields({ fields: sixtyFour, hidden: 0, more: 0 })?.fields).toHaveLength(64);
    const name = "n".repeat(512);
    const value = "v".repeat(1024);
    expect(parseSentFields({ fields: [{ name, value }], hidden: 0, more: 0 })?.fields).toEqual([
      { name, value },
    ]);
    expect(parseSentFields({ fields: [null], hidden: 0, more: 0 })).toBe(null);
    expect(parseSentFields({ fields: [undefined], hidden: 0, more: 0 })).toBe(null);
    // A function's own name is "", which would pass as a field's.
    const fn = Object.assign(() => {}, { value: "" });
    expect(parseSentFields({ fields: [fn], hidden: 0, more: 0 })).toBe(null);
  });

  test("a field sent without a value is sent empty", () => {
    const parsed = parseSentFields({ fields: [{ name: "q" }], hidden: 0, more: 0 });
    expect(parsed?.fields[0]?.value).toBe("");
    expect(Object.hasOwn(parsed?.fields[0] ?? {}, "value")).toBe(true);
  });

  test("the allowance keeps the method in lower case", () => {
    const key = allowanceKey({
      site: "shop.example",
      method: "POST",
      action: "https://shop.example:8443/cart/add?id=1#top",
      text: "Add",
    });
    expect(JSON.parse(key as string)).toEqual([
      "shop.example",
      "post",
      "https://shop.example:8443/cart/add",
      "Add",
    ]);
  });
});
