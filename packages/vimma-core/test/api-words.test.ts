// The words the API tools match (docs/specs/agent-apis.md behaviour 10, recorded-apis behaviour
// 57 and decision 51): how a name splits into words, how a phrase's last word takes an ending,
// and which parameter names read as a search's words.
import { expect, test } from "vitest";
import {
  accountRaw,
  holds,
  searchName,
  searchNameApart,
  searchSegment,
  wordsApart,
  wordsOf,
} from "../src/api/api-words.ts";

test("a name splits at each change of case, folded and in lower case", () => {
  expect(wordsOf("HTTPRequest")).toEqual(["http", "request"]);
  expect(wordsOf("ＡｄｄＬａｂｅｌｓ")).toEqual(["add", "labels"]);
  expect(wordsOf("Straße")).toEqual(["strasse"]);
  expect(wordsOf("STRA\u1E9EE")).toEqual(["strasse"]);
});

test("a word is read in both case folds", () => {
  expect(wordsOf("myB\u0131ll\u0131ng")).toEqual(["my", "billing"]);
  expect(wordsOf("PUBL\u0130SH")).toEqual(["publish"]);
  expect(wordsOf("subm\u0131t")).toEqual(["submit"]);
});

test("a word is read through invisible characters", () => {
  // Format characters (zero-width space and joiners, soft hyphen, word joiner, BOM, bidi
  // controls, tags) and controls other than white space draw nothing: a word is read without
  // them, then with them as a break, an empty word between the two readings.
  for (const c of ["\u200B", "\u200C", "\u200D", "\u00AD", "\u2060", "\uFEFF", "\u202E"]) {
    expect(wordsOf(`myOr${c}ders`), c).toEqual(["my", "orders", "", "my", "or", "ders"]);
    expect(wordsOf(`sub${c}mit`), c).toEqual(["submit", "", "sub", "mit"]);
  }
  expect(wordsOf("bill\u0000ing")).toEqual(["billing", "", "bill", "ing"]);
  expect(wordsOf("\u{E0062}pay\u{E007F}")).toEqual(["pay", "", "pay"]);
  expect(holds(wordsOf("cancelOr\u200Bder"), "order")).toBe(true);
  expect(holds(wordsOf("pay\u200Border"), "pay")).toBe(true);
  // Ignorable marks and letters (a variation selector, the combining grapheme joiner, a Hangul
  // filler, a Mongolian variation selector) are read without them.
  for (const c of ["\uFE0F", "\u034F", "\u3164", "\u180B"]) {
    expect(holds(wordsOf(`myOrd${c}ers`), "order"), c).toBe(true);
    expect(holds(wordsOf(`re${c}move`), "remove"), c).toBe(true);
  }
  // Text of invisible characters alone holds only the empty word, which no check matches.
  expect(wordsOf("\u200B\u2060")).toEqual([""]);
  expect(holds(wordsOf("\u200B"), "pay")).toBe(false);
  // No phrase forms across the two readings.
  expect(holds(wordsOf("x\u200Bplace"), "place x")).toBe(false);
  // White space parts words, and text without an invisible character is read once.
  expect(wordsOf("pay\torder\nnow\u0085x")).toEqual(["pay", "order", "now", "x"]);
});

test("2fa is read through invisible characters, and next to one", () => {
  expect(accountRaw("enable2\u200BfaForUser")).toBe(true);
  expect(accountRaw("code2fa\u200Bx")).toBe(true);
  expect(accountRaw("8c2fa1d0")).toBe(false);
});

test("a word that makes a check less strict is read with invisible characters as breaks", () => {
  expect(wordsApart("myOr\u200Bders")).toEqual(["my", "or", "ders"]);
  expect(searchSegment("sea\u200Brch")).toBe(false);
  expect(searchSegment("product\u200Bsearch")).toBe(true);
  expect(searchName("te\u200Brm")).toBe(true);
  expect(searchNameApart("te\u200Brm")).toBe(false);
  expect(searchNameApart("searchTerm")).toBe(true);
});

test("only the phrase's last word takes an ending, doubled only after a consonant", () => {
  expect(holds(wordsOf("add labels"), "add label")).toBe(true);
  expect(holds(wordsOf("adding labels"), "add label")).toBe(false);
  expect(holds(wordsOf("cancelled"), "cancel")).toBe(true);
  expect(holds(wordsOf("showwing"), "show")).toBe(false);
});

test("a short name is a search's words as a whole part of the name, in any case", () => {
  expect(searchName("kQ")).toBe(true);
  expect(searchName("QValue")).toBe(true);
  expect(searchName("kq")).toBe(false);
});

test("a long word is found across a break, and a short setting does not end a name", () => {
  expect(searchName("look-up")).toBe(true);
  expect(searchName("searchid")).toBe(true);
  expect(searchName("searchtype")).toBe(false);
});
