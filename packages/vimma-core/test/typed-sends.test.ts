// docs/specs/agent-typed-sends.md: a click on a button a script sends from, after the agent typed
// text or personal details into the page, asks as a form does (security.md M97).
import { describe, test, expect } from "vitest";
import {
  checkpointNotice,
  isCheckpoint,
  noGrant,
  promptKey,
  questionLine,
} from "../src/agent/agent-prompt.mjs";
import { isConsequential, mayAllowHere } from "../src/agent/agent-checkpoint.mjs";
import type { SentFields } from "../src/agent/agent-checkpoint.mjs";

const label = { client: "claude-code" };
type Line = { parts: { text: string; strong?: boolean; warn?: boolean }[]; hint: string };
const text = (line: Line) => line.parts.map((p) => p.text).join("");

const typed = {
  tool: "vimma_activate",
  label,
  what: {
    tab: "7",
    index: 2,
    title: "Account",
    url: "https://shop.example/account",
    label: "sb",
    kind: "button",
    text: "Save",
    typed: {
      text: "Save",
      site: "shop.example",
      fields: [
        { name: "street", value: "Example St 1", text: true, identity: true },
        { name: "note", value: "leave at the door", text: true },
      ],
      hidden: 0,
      more: 0,
    },
  },
};

describe("the question of a script-sent click after a fill (Y2, Y3)", () => {
  test("it is a checkpoint that shows the button, the site and what was typed", () => {
    expect(isCheckpoint(typed)).toBe(true);
    expect(noGrant(typed)).toBe(true);
    const line = questionLine(typed, { grantMinutes: 0 }) as Line;
    expect(text(line)).toBe(
      '▲ claude-code wants to send what it typed: "Save" on shop.example  ' +
        'street "Example St 1", note "leave at the door"',
    );
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲",
      "wants to send what it typed",
    ]);
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["shop.example"]);
    expect(line.hint).toBe("y send it · n stop");
  });

  test("its y's notice names the button and the site", () => {
    expect(checkpointNotice(typed)).toBe('allowed "Save" on shop.example to send what was typed');
  });

  test("under a grant it offers a for that button on that site", () => {
    const here = {
      ...typed,
      what: { ...typed.what, here: { site: "shop.example", key: "k" } },
    };
    const line = questionLine(here, { grantMinutes: 0 }) as Line;
    expect(line.hint).toBe("y send it · a always here · n stop");
    expect(promptKey({ count: "" }, "a", { noGrant: true, here: true })).toEqual({
      kind: "answer",
      answer: { kind: "here" },
    });
  });
});

describe("which typed values are consequential (Y1): the form rule of K2", () => {
  const sent = (fields: SentFields["fields"]) => ({
    pay: false,
    sent: { fields, hidden: 0, more: 0 },
  });

  test("free text and personal details are; a search field and a small quantity are not", () => {
    expect(isConsequential(sent([{ name: "note", value: "hello", text: true }]))).toBe(true);
    expect(isConsequential(sent([{ name: "email", value: "a@b.example", identity: true }]))).toBe(
      true,
    );
    // A search field is not marked `text` by the child, as M28 leaves type=search out.
    expect(isConsequential(sent([{ name: "q", value: "oat drink" }]))).toBe(false);
    expect(isConsequential(sent([{ name: "qty", value: "12", text: true }]))).toBe(false);
  });

  test("a value cut short asks and offers no a", () => {
    const cut = sent([{ name: "note", value: "x", text: true, cut: true }]);
    expect(isConsequential(cut)).toBe(true);
    expect(mayAllowHere(cut)).toBe(false);
  });
});
