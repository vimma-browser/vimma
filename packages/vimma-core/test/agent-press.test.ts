// Spec: docs/specs/agent-browser-parity.md P16 (delivery 14); security.md M108.
// `vimma_press` sends one key of a fixed set to one labelled element: never text, never a
// modifier, never to a password, one-time-code, payment card or file field.

import { describe, expect, test } from "vitest";
import {
  PRESS_KEYS,
  PRESS_KEY_EVENTS,
  isPressKey,
  parsePressTarget,
  pressDetail,
  pressRefusal,
} from "../src/agent/agent-act.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import {
  agentAlertText,
  isCheckpoint,
  noGrant,
  questionLine,
  stepText,
} from "../src/agent/agent-prompt.ts";

describe("the keys an agent may press (P16)", () => {
  test("page_keys_refuse_text_and_modifiers: the set is fixed and none of it types", () => {
    expect([...PRESS_KEYS]).toEqual([
      "Enter",
      "Escape",
      "Tab",
      "Space",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
    ]);
    for (const k of PRESS_KEYS) expect(isPressKey(k)).toBe(true);
    for (const k of [
      "a",
      "A",
      " ",
      "enter",
      "ENTER",
      "Ctrl+Enter",
      "C-Enter",
      "<C-a>",
      "Shift+Tab",
      "Meta",
      "Backspace",
      "Delete",
      "F5",
      "Return",
      "",
      "Enter ",
      null,
      undefined,
      13,
      ["Enter"],
    ]) {
      expect(isPressKey(k)).toBe(false);
    }
  });

  test("each key's events are those of a plain press: no modifier, a keypress only for Enter and Space", () => {
    expect(PRESS_KEY_EVENTS.Enter).toEqual({
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      keypress: { keyCode: 13, charCode: 0 },
    });
    expect(PRESS_KEY_EVENTS.Space).toEqual({
      key: " ",
      code: "Space",
      keyCode: 32,
      keypress: { keyCode: 0, charCode: 32 },
    });
    expect(PRESS_KEY_EVENTS.Escape).toEqual({ key: "Escape", code: "Escape", keyCode: 27 });
    expect(PRESS_KEY_EVENTS.Tab).toEqual({ key: "Tab", code: "Tab", keyCode: 9 });
    expect(PRESS_KEY_EVENTS.ArrowLeft.keyCode).toBe(37);
    expect(PRESS_KEY_EVENTS.ArrowUp.keyCode).toBe(38);
    expect(PRESS_KEY_EVENTS.ArrowRight.keyCode).toBe(39);
    expect(PRESS_KEY_EVENTS.ArrowDown.keyCode).toBe(40);
    expect(Object.keys(PRESS_KEY_EVENTS).sort()).toEqual([...PRESS_KEYS].sort());
    expect(Object.isFrozen(PRESS_KEY_EVENTS)).toBe(true);
  });
});

describe("agent-press requests (P16)", () => {
  const req = (args: Record<string, unknown>) => ({
    type: "request",
    id: 1,
    command: "agent-press",
    args,
  });
  const checkMessage = (m: unknown) => validateMessage(m, { kind: "request" }).errors;

  test("a tab, a label and one key of the set", () => {
    expect(checkMessage(req({ tab: "7", label: "sd", key: "Enter" }))).toEqual([]);
    expect(
      checkMessage(
        req({ tab: "7", label: "sd", key: "ArrowDown", elements: true, query: "x", read: true }),
      ),
    ).toEqual([]);
    expect(parseAgentRequest("agent-press", { tab: "7", label: "sd", key: "Escape" })).toEqual({
      command: "agent-press",
      args: { tab: "7", label: "sd", key: "Escape" },
    });
  });

  test("page_keys_refuse_text_and_modifiers: text, a chord or a key outside the set is refused", () => {
    for (const key of ["a", "Ctrl+Enter", "enter", " ", "Backspace", 13, ["Enter"]]) {
      expect(checkMessage(req({ tab: "7", label: "sd", key })).join(" ")).toMatch(
        /key must be one of Enter, Escape, Tab, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight/,
      );
    }
    expect(checkMessage(req({ tab: "7", label: "sd" })).join(" ")).toMatch(/key must be one of/);
    // docs/specs/agent-act-by-match.md delivery 3: a label or a match, one of them.
    expect(checkMessage(req({ tab: "7", key: "Enter" })).join(" ")).toMatch(
      /agent-press takes a label or a match, not both/,
    );
    expect(
      checkMessage(req({ tab: "7", label: "sd", key: "Enter", text: "hi" })).join(" "),
    ).toMatch(/text/);
    expect(
      checkMessage(req({ tab: "7", label: "sd", key: "Enter", modifiers: ["ctrl"] })).join(" "),
    ).toMatch(/modifiers/);
    expect(parseAgentRequest("agent-press", { tab: "7", label: "sd", key: "a" })).toBeNull();
  });
});

describe("the child's account of an element before a key (P16)", () => {
  test("an element as a click's check reads it, and the secret it reaches", () => {
    expect(
      parsePressTarget({ alive: true, kind: "field", text: "Card", field: "text", secret: "card" }),
    ).toEqual({ alive: true, kind: "field", text: "Card", field: "text", secret: "card" });
    expect(parsePressTarget({ alive: false, secret: "password" })).toEqual({ alive: false });
    expect(
      parsePressTarget({
        alive: true,
        kind: "field",
        text: "q",
        field: "text",
        submit: { method: "get", action: "https://a.example/s", fields: 1 },
      }),
    ).toEqual({
      alive: true,
      kind: "field",
      text: "q",
      field: "text",
      submit: { method: "get", action: "https://a.example/s", fields: 1 },
    });
  });

  test("a malformed account is null", () => {
    expect(parsePressTarget({ alive: true, kind: "field", text: "x", secret: "pin" })).toBeNull();
    expect(parsePressTarget({ alive: true, kind: "field", text: "x", secret: 1 })).toBeNull();
    expect(parsePressTarget({ alive: true, kind: "nope", text: "x" })).toBeNull();
    expect(parsePressTarget(null)).toBeNull();
    expect(parsePressTarget("x")).toBeNull();
  });
});

describe("what a key refuses (P16; security.md M108)", () => {
  const base = { alive: true, kind: "field", text: "x" } as const;

  test("never a password, one-time-code, payment card or file field", () => {
    expect(pressRefusal("sd", { ...base, field: "text", secret: "password" }, "Enter")).toBe(
      'field "sd" is a password field; Vimma never sends it keys: ask the user to type it',
    );
    expect(pressRefusal("sd", { ...base, field: "text", type: "password" }, "Enter")).toBe(
      'field "sd" is a password field; Vimma never sends it keys: ask the user to type it',
    );
    expect(pressRefusal("sd", { ...base, field: "text", secret: "code" }, "Enter")).toBe(
      'field "sd" is a one-time-code field; Vimma never sends it keys: ask the user to type it',
    );
    expect(pressRefusal("sd", { ...base, field: "editable", secret: "card" }, "Enter")).toBe(
      'field "sd" is a payment card field; Vimma never sends it keys: ask the user to type it',
    );
    expect(pressRefusal("sd", { ...base, field: "file" }, "Enter")).toBe(
      'field "sd" is a file field; Vimma never sends it keys: ask the user to choose the file',
    );
  });

  test("a label that no longer works, a hidden or a disabled element", () => {
    expect(pressRefusal("sd", { alive: false }, "Enter")).toBe(
      'label "sd" is gone (the page removed it): call vimma_elements again',
    );
    expect(pressRefusal("sd", { ...base, hidden: true }, "Enter")).toBe(
      'label "sd" is hidden (the page hid it after the list): call vimma_elements again',
    );
    expect(pressRefusal("sd", { ...base, disabled: true }, "Enter")).toBe(
      'label "sd" is disabled: call vimma_elements again once the page enables it',
    );
  });

  test("fields, selects, editors, buttons and links take keys", () => {
    for (const field of ["text", "select", "editable", undefined]) {
      expect(pressRefusal("sd", { ...base, ...(field ? { field } : {}) }, "Enter")).toBeNull();
    }
    expect(
      pressRefusal(
        "sd",
        { alive: true, kind: "link", text: "x", href: "https://b.example/" },
        "ArrowDown",
      ),
    ).toBeNull();
  });

  test("enter_on_a_link_is_refused: Firefox follows a link on Enter, untrusted or not", () => {
    for (const href of ["https://b.example/", "mailto:a@b.example", "javascript:void 0"]) {
      expect(pressRefusal("sd", { alive: true, kind: "click", text: "x", href }, "Enter")).toBe(
        'label "sd" is in a link, which Enter would follow: click it with vimma_activate',
      );
    }
  });

  test("its detail names the key, then the element as a click's does", () => {
    expect(pressDetail("sd", "Enter", { ...base, kind: "field", text: "Search" })).toBe(
      'Enter on sd field "Search"',
    );
    expect(
      pressDetail("sd", "Enter", {
        ...base,
        text: "q",
        submit: { method: "get", action: "https://a.example/s", fields: 2 },
      }),
    ).toBe('Enter on sd field "q" → GET https://a.example/s (2 fields)');
  });
});

describe("a key's question and notice (P16)", () => {
  const label = { client: "claude-code" };
  const line = (q: Parameters<typeof questionLine>[0]) =>
    questionLine(q, { grantMinutes: 0 })
      .parts.map((p) => p.text)
      .join("");
  const what = {
    tab: "7",
    index: 2,
    title: "Shop",
    url: "https://shop.example/",
    label: "sd",
    kind: "field",
    text: "Search",
    key: "ArrowDown",
  };

  test("asked as a click, with the element and the key", () => {
    const q = { tool: "vimma_press", label, what };
    expect(line(q)).toBe(
      '◇ claude-code wants vimma_press: 2 "Shop" shop.example  sd field "Search"  key ArrowDown',
    );
    expect(noGrant(q)).toBe(false);
    expect(stepText(q)).toBe('pressed ArrowDown on field "Search" in "Shop"');
    expect(agentAlertText(q)).toBe(
      "claude-code asks to use Vimma's agent workspace (press a key on a page)",
    );
  });

  test("enter_in_a_form_field_asks_as_its_submission: the form's checkpoint names the key", () => {
    const q = {
      tool: "vimma_press",
      label,
      what: {
        ...what,
        key: "Enter",
        submit: {
          method: "get",
          action: "https://shop.example/s",
          host: "shop.example",
          fields: 1,
        },
        sent: { fields: [{ name: "q", value: "oat drink", text: true }], hidden: 0, more: 0 },
      },
    };
    expect(isCheckpoint(q)).toBe(true);
    expect(line(q)).toMatch(/^▲ claude-code wants to send a form: 2 "Shop" {2}key Enter → GET /);
    expect(line(q)).toMatch(/q "oat drink"/);
  });

  test("a key after typing asks as a script's send, naming the key", () => {
    const q = {
      tool: "vimma_press",
      label,
      what: {
        ...what,
        key: "Enter",
        text: "Message",
        typed: {
          text: "Message",
          site: "chat.example",
          fields: [{ name: "Message", value: "hello", text: true }],
          hidden: 0,
          more: 0,
        },
      },
    };
    expect(line(q)).toBe(
      '▲ claude-code wants to send what it typed: key Enter in "Message" on chat.example  Message "hello"',
    );
  });

  test("a key on a page that may pay names the key", () => {
    const q = {
      tool: "vimma_press",
      label,
      what: { ...what, key: "Space", pay: { text: "Pay now", site: "shop.example" } },
    };
    expect(line(q)).toMatch(/^▲ claude-code wants to pay: key Space in "Pay now" on shop\.example/);
  });
});
