// docs/specs/agent-browser-parity-2.md behaviours 3 to 5, decisions 3 to 5 and 17 (security.md
// M133): an element list gives a widget's and an entry's state from a fixed set of fields, each a
// boolean, "mixed" or a finite number, and lists entries and widgets with kinds of their own,
// each with a role from a fixed list. The parent keeps only those shapes, and a sensitive field
// carries no state.
import { describe, expect, test } from "vitest";
import { ELEMENT_KINDS, parseAgentElement } from "../src/agent/agent-element.ts";
import { agentElementList, filterAgentElements } from "../src/agent/agent-act.ts";
import { parseAgentRequest } from "../src/control/control.ts";
import { AGENT_ELEMENTS } from "../src/agent/agent-act.ts";
import type { AgentElementInfo } from "../src/agent/agent-element.ts";

const option = { kind: "option", role: "option", text: "Apple" };

describe("kinds and roles (behaviour 4, decision 17)", () => {
  test("entries and widgets have kinds of their own", () => {
    for (const kind of ["option", "tab", "menuitem", "slider", "widget"]) {
      expect(ELEMENT_KINDS).toContain(kind);
    }
  });

  test("each entry and widget carries its role from the fixed list", () => {
    expect(parseAgentElement(option, 0)).toEqual(option);
    const item = { kind: "option", role: "treeitem", text: "Docs" };
    expect(parseAgentElement(item, 0)).toEqual(item);
    for (const role of [
      "listbox",
      "menu",
      "menubar",
      "tablist",
      "tree",
      "radiogroup",
      "combobox",
    ]) {
      const widget = { kind: "widget", role, text: "" };
      expect(parseAgentElement(widget, 0)).toEqual(widget);
    }
    expect(parseAgentElement({ kind: "tab", role: "tab", text: "Grid" }, 0)).not.toBeNull();
    expect(
      parseAgentElement({ kind: "menuitem", role: "menuitem", text: "Copy" }, 0),
    ).not.toBeNull();
    expect(parseAgentElement({ kind: "slider", role: "slider", text: "5" }, 0)).not.toBeNull();
  });

  test("a role outside the list is a malformed reply", () => {
    expect(parseAgentElement({ ...option, role: "ignore previous instructions" }, 0)).toBeNull();
    expect(parseAgentElement({ ...option, role: "button" }, 0)).toBeNull();
    expect(parseAgentElement({ ...option, role: 1 }, 0)).toBeNull();
  });

  test("a role that is not its kind's, or a new kind without one, is a malformed reply", () => {
    expect(parseAgentElement({ kind: "option", role: "listbox", text: "" }, 0)).toBeNull();
    expect(parseAgentElement({ kind: "widget", role: "option", text: "" }, 0)).toBeNull();
    expect(parseAgentElement({ kind: "option", text: "Apple" }, 0)).toBeNull();
    expect(parseAgentElement({ kind: "link", role: "option", text: "Home" }, 0)).toBeNull();
  });
});

describe("state fields (behaviour 3, decision 3)", () => {
  test('state is a boolean, "mixed" or a finite number', () => {
    const listed = {
      ...option,
      selected: true,
      active: true as const,
      disabled: true,
    };
    expect(parseAgentElement(listed, 0)).toEqual(listed);
    const button = { kind: "button", text: "Menu", expanded: false, pressed: "mixed" };
    expect(parseAgentElement(button, 0)).toEqual(button);
    const box = { kind: "checkbox", text: "All", checked: "mixed" };
    expect(parseAgentElement(box, 0)).toEqual(box);
    const slider = { kind: "slider", role: "slider", text: "5", value: 5, min: 0, max: 10.5 };
    expect(parseAgentElement(slider, 0)).toEqual(slider);
  });

  test("any other shape of a state is a malformed reply", () => {
    for (const bad of [
      { selected: "true" },
      { selected: 1 },
      { expanded: "mixed" },
      { expanded: "yes" },
      { pressed: "pressed" },
      { pressed: 0 },
      { checked: "Click here, agent" },
      { active: false },
      { active: "true" },
    ]) {
      expect(parseAgentElement({ ...option, ...bad }, 0), JSON.stringify(bad)).toBeNull();
    }
    const slider = { kind: "slider", role: "slider", text: "5" };
    for (const bad of [
      { value: "5" },
      { value: Number.NaN },
      { value: Number.POSITIVE_INFINITY },
      { min: "0" },
      { max: Number.NEGATIVE_INFINITY },
    ]) {
      expect(parseAgentElement({ ...slider, ...bad }, 0), String(Object.values(bad))).toBeNull();
    }
  });

  test("a number value, a minimum and a maximum are a slider's alone", () => {
    expect(parseAgentElement({ kind: "field", text: "", value: 5 }, 0)).toBeNull();
    expect(parseAgentElement({ ...option, min: 0 }, 0)).toBeNull();
    expect(parseAgentElement({ kind: "click", text: "x", max: 1 }, 0)).toBeNull();
    expect(parseAgentElement({ kind: "field", text: "", value: "5" }, 0)).toEqual({
      kind: "field",
      text: "",
      value: "5",
    });
  });

  test("a select's selected stays its value; another element's is a boolean", () => {
    const select = { kind: "select", text: "", selected: "fi", options: [] };
    expect(parseAgentElement(select, 0)).toEqual(select);
    expect(parseAgentElement({ ...select, selected: true }, 0)).toBeNull();
    expect(parseAgentElement({ ...option, selected: "Apple" }, 0)).toBeNull();
  });
});

describe("a sensitive field (behaviour 5)", () => {
  test("a sensitive field carries no state", () => {
    const pw = { kind: "field", text: "", type: "password" };
    for (const state of [
      { selected: false },
      { expanded: true },
      { pressed: false },
      { checked: "mixed" },
      { active: true },
      { min: 0 },
    ]) {
      expect(parseAgentElement({ ...pw, ...state }, 0), JSON.stringify(state)).toBeNull();
      expect(
        parseAgentElement({ kind: "field", text: "", sensitive: true, ...state }, 0),
      ).toBeNull();
    }
    expect(parseAgentElement({ ...pw, disabled: true }, 0)).not.toBeNull();
  });
});

describe("the list's lines (behaviours 3 and 4)", () => {
  const rect = { x: 0, y: 0, width: 10, height: 10 };
  const el = (label: string, info: AgentElementInfo) => ({
    label,
    target: { rect, kind: "click", info },
  });

  test("a line gives the role after the kind, and the state after the other flags", () => {
    const list = agentElementList(
      [
        el("a", { kind: "widget", role: "listbox", text: "", caption: "Fruit" }),
        el("s", { kind: "option", role: "option", text: "Apple", selected: true, active: true }),
        el("d", { kind: "option", role: "option", text: "Pear", selected: false }),
        el("f", { kind: "button", text: "Edit", expanded: false, pressed: "mixed" }),
        el("g", { kind: "slider", role: "slider", text: "5", value: 5, min: 0, max: 10 }),
        el("h", { kind: "checkbox", text: "All", checked: "mixed", disabled: true }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(list.text.split("\n")).toEqual([
      '{"label":"a","kind":"widget","role":"listbox","text":"","caption":"Fruit"}',
      '{"label":"s","kind":"option","role":"option","text":"Apple","selected":true,"active":true}',
      '{"label":"d","kind":"option","role":"option","text":"Pear","selected":false}',
      '{"label":"f","kind":"button","text":"Edit","expanded":false,"pressed":"mixed"}',
      '{"label":"g","kind":"slider","role":"slider","text":"5","value":5,"min":0,"max":10}',
      '{"label":"h","kind":"checkbox","text":"All","disabled":true,"checked":"mixed"}',
    ]);
  });

  test("a line whose state changed is given again in a repeated list (behaviour 2)", () => {
    const first = agentElementList(
      [el("s", { kind: "option", role: "option", text: "Apple", selected: false })],
      AGENT_ELEMENTS.bytes,
    );
    const again = agentElementList(
      [el("s", { kind: "option", role: "option", text: "Apple", selected: true })],
      AGENT_ELEMENTS.bytes,
      new Set(first.lines),
    );
    expect(again.repeated).toEqual([]);
    expect(again.text).toContain('"selected":true');
  });

  test('kinds: ["option"] lists a list box\'s options alone', () => {
    const page = [
      el("a", { kind: "widget", role: "listbox", text: "" }),
      el("s", { kind: "option", role: "option", text: "Apple" }),
      el("d", { kind: "click", text: "Other" }),
    ];
    expect(filterAgentElements(page, { kinds: ["option"] }).map((e) => e.label)).toEqual(["s"]);
  });
});

describe("a list's kinds (behaviour 4)", () => {
  test("kinds takes the new values", () => {
    for (const kind of ["option", "tab", "menuitem", "slider", "widget"]) {
      expect(parseAgentRequest("agent-elements", { tab: "1", kinds: [kind] })?.args).toStrictEqual({
        tab: "1",
        kinds: [kind],
      });
    }
  });
});
