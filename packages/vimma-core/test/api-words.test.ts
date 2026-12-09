// The words the API tools match (docs/specs/agent-apis.md behaviour 10, recorded-apis behaviour
// 57 and decision 51): how a name splits into words, how a phrase's last word takes an ending,
// and which parameter names read as a search's words.
import { expect, test } from "vitest";
import { holds, searchName, wordsOf } from "../src/api/api-words.ts";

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
