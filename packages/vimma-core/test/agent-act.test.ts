// docs/specs/mcp-forms.md, sub-PR 1: `vimma_elements` lists the page's buttons, fields and links
// with hint labels (F2-F7; security.md M25, M31). The child's description of each element is
// checked here like any reply from a content process, sensitive fields never carry a value, and
// the list is JSON lines inside the untrusted-content delimiters, capped.
import { describe, expect, test } from "vitest";
import {
  AGENT_CONSOLE,
  agentUrl,
  CONSOLE_SOURCES,
  consoleArgsText,
  consoleLists,
  isExtensionError,
  isExtensionScript,
  newestEntries,
  parseConsoleEntry,
  requestFailure,
  logFailedRequest,
  newRequestLog,
  scriptErrorLevel,
  scriptErrorSource,
  AGENT_ELEMENTS,
  AGENT_SCREENSHOT,
  AGENT_SCREENSHOT_SMALL,
  screenshotEncodings,
  screenshotLabels,
  screenshotScale,
  ELEMENT_KINDS,
  actDetail,
  actRefusal,
  fillDetail,
  editorSecretOf,
  fillRefusal,
  parseFillTarget,
  agentElementList,
  filterAgentElements,
  ListedSites,
  isAgentLabel,
  isSubmitControl,
  parseActTarget,
  isSensitiveAutocomplete,
  labelAgentElements,
  parseAgentElement,
} from "../src/agent/agent-act.ts";
import { AGENT_LINKS, agentUrl as keysAgentUrl } from "../src/agent/agent-keys.ts";
import { parseHintReply } from "../src/page/hints.ts";
import { budget } from "./budget.ts";
import type { AgentElementTarget } from "../src/agent/agent-act.ts";
import type { AgentElementInfo } from "../src/agent/agent-element.ts";

const rect = { x: 10, y: 20, width: 30, height: 10 };
const at = (y: number, x: number = 0) => ({ x, y, width: 10, height: 10 });

describe("sensitive fields (F6)", () => {
  test("passwords, one-time codes and every cc-* name are sensitive; email is not", () => {
    for (const name of [
      "current-password",
      "new-password",
      "one-time-code",
      "cc-number",
      "cc-csc",
      "cc-exp",
      "cc-exp-month",
      "cc-name",
      "cc-type",
    ]) {
      expect(isSensitiveAutocomplete(name), name).toBe(true);
    }
    for (const name of ["email", "username", "on", "off", "", undefined, "password", "ccnumber"]) {
      expect(isSensitiveAutocomplete(name), String(name)).toBe(false);
    }
  });
});

describe("the child's description of an element (F5)", () => {
  const field = {
    kind: "field",
    text: "",
    type: "email",
    name: "email",
    autocomplete: "email",
    caption: "Email address",
    required: true,
    value: "ada@example.com",
    form: 0,
  };

  test("a known shape comes back as a fresh copy with only its fields", () => {
    expect([...ELEMENT_KINDS]).toEqual([
      "link",
      "button",
      "field",
      "checkbox",
      "radio",
      "select",
      "click",
      "hover",
      "option",
      "tab",
      "menuitem",
      "slider",
      "widget",
      "region",
    ]);
    const copy = parseAgentElement({ ...field, extra: "dropped" }, 1);
    expect(copy).toEqual(field);
    expect(copy).not.toBe(field);
    const select = {
      kind: "select",
      text: "",
      name: "country",
      options: [
        { value: "fi", text: "Finland" },
        { value: "se", text: "Sweden" },
      ],
      selected: "fi",
    };
    expect(parseAgentElement(select, 0)).toEqual(select);
    expect(parseAgentElement({ kind: "checkbox", text: "Remember", checked: false }, 0)).toEqual({
      kind: "checkbox",
      text: "Remember",
      checked: false,
    });
  });

  test("anything malformed, over its cap or naming a form not reported is refused", () => {
    for (const bad of [
      null,
      [],
      "field",
      { ...field, kind: "block" },
      { ...field, text: 1 },
      { ...field, text: "x".repeat(513) },
      { ...field, type: "x".repeat(33) },
      { ...field, name: "x".repeat(513) },
      { ...field, autocomplete: "x".repeat(65) },
      { ...field, caption: "x".repeat(513) },
      { ...field, value: "x".repeat(1025) },
      { ...field, required: "yes" },
      { ...field, checked: 1 },
      { ...field, form: 1 },
      { ...field, form: -1 },
      { ...field, form: 0.5 },
      { ...field, options: "fi" },
      { ...field, options: Array.from({ length: 51 }, () => ({ value: "a", text: "a" })) },
      { ...field, options: [{ value: 1, text: "a" }] },
      { ...field, selected: 3 },
    ]) {
      expect(parseAgentElement(bad, 1), JSON.stringify(bad)).toBeNull();
    }
  });

  test("a sensitive field carries no value and no selected option", () => {
    const secret = { kind: "field", text: "", type: "password", sensitive: true };
    expect(parseAgentElement(secret, 0)).toEqual(secret);
    expect(parseAgentElement({ ...secret, value: "hunter2" }, 0)).toBeNull();
    expect(parseAgentElement({ ...secret, kind: "select", selected: "12" }, 0)).toBeNull();
  });

  test("a password input is sensitive whatever the child says", () => {
    const pw = { kind: "field", text: "", type: "password" };
    expect(parseAgentElement(pw, 0)).toEqual({ ...pw, sensitive: true });
    expect(parseAgentElement({ ...pw, value: "hunter2" }, 0)).toBeNull();
  });

  test("an autocomplete name that is sensitive makes the field sensitive whatever the child says", () => {
    const card = { kind: "field", text: "", type: "text", autocomplete: "cc-number" };
    expect(parseAgentElement(card, 0)).toEqual({ ...card, sensitive: true });
    expect(parseAgentElement({ ...card, value: "4111" }, 0)).toBeNull();
  });
});

describe("a hint reply for vimma_elements (F2)", () => {
  const info = { kind: "button", text: "Sign up" };
  const one = (t: object, forms: unknown[] = []) => ({
    targets: [t],
    frames: [],
    forms,
    ms: 0,
  });

  test("every kind but blocks, each with its description and the frame's forms", () => {
    const form = { method: "post", action: "https://example.com/api/signup" };
    const t = { id: 0, rect, kind: "click", agent: { ...info, form: 0 } };
    const reply = parseHintReply(one(t, [form]), { elements: true });
    expect(reply?.targets).toEqual([t]);
    expect(reply?.forms).toEqual([form]);
    const link = {
      id: 0,
      rect,
      kind: "link",
      href: "https://a.example/",
      agent: { kind: "link", text: "A" },
    };
    expect(parseHintReply(one(link), { elements: true })?.targets).toEqual([link]);
    // Without the ask, the description is dropped like any unknown field.
    expect(parseHintReply(one(t, [form]))?.targets).toEqual([{ id: 0, rect, kind: "click" }]);
  });

  test("a target without a description, or with a bad one, or a bad form drops the frame", () => {
    for (const [t, forms] of [
      [{ id: 0, rect, kind: "click" }, []],
      [{ id: 0, rect, kind: "click", agent: { kind: "nope", text: "" } }, []],
      [{ id: 0, rect, kind: "click", agent: { ...info, form: 0 } }, []],
      [{ id: 0, rect, kind: "click", agent: info }, [{ method: "put", action: "https://a/" }]],
      [{ id: 0, rect, kind: "click", agent: info }, [{ method: "get", action: 1 }]],
      [{ id: 0, rect, kind: "click", agent: info }, "forms"],
      [
        { id: 0, rect, kind: "click", agent: info },
        Array.from({ length: 65 }, () => ({ method: "get", action: "https://a/" })),
      ],
    ] as [object, unknown[]][]) {
      expect(parseHintReply(one(t, forms), { elements: true }), JSON.stringify(t)).toBeNull();
    }
  });
});

describe("labels (F5)", () => {
  test("reading order, labels over the default hint characters, at most 200, the rest counted", () => {
    expect(AGENT_ELEMENTS.max).toBe(200);
    // An element list's labels have no lifetime of their own (issue #591): see labelsCurrent.
    expect(AGENT_ELEMENTS).not.toHaveProperty("ttlMs");
    // Only their drawing on a screenshot is bounded: rects go stale as a page updates (F20).
    expect(AGENT_ELEMENTS.drawMs).toBe(120_000);
    const targets = Array.from({ length: 205 }, (_, i) => ({ rect: at(205 - i) }));
    const { elements, dropped } = labelAgentElements(targets);
    expect(elements).toHaveLength(200);
    expect(dropped).toBe(5);
    expect(elements[0]?.label).toBe("aa");
    expect(elements[0]?.target.rect.y).toBe(1);
    expect(Math.max(...elements.map((e) => e.label.length))).toBe(AGENT_LINKS.label);
  });
});

describe("the element list (F5; security.md M31)", () => {
  const signup = { key: "1:0", method: "post", action: "https://example.com/api/signup" };
  const search = { key: "1:1", method: "get", action: "https://example.com/search" };
  const el = (label: string, info: AgentElementInfo, more: Partial<AgentElementTarget> = {}) => ({
    label,
    target: { rect, kind: "click", info, ...more },
  });

  test("forms first, numbered by first use; then one JSON object a line per element", () => {
    const list = agentElementList(
      [
        el("a", { kind: "link", text: "Plans" }, { href: "https://example.com/plans" }),
        el(
          "s",
          {
            kind: "field",
            text: "",
            type: "email",
            name: "email",
            autocomplete: "email",
            caption: "Email address",
            required: true,
            value: "",
          },
          { form: signup },
        ),
        el("d", { kind: "field", text: "", type: "search", value: "cats" }, { form: search }),
        el("f", { kind: "button", text: "Sign up" }, { form: signup }),
        el("g", { kind: "checkbox", text: "Remember me", checked: true }, { frame: "pay.example" }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(list.omitted).toBe(0);
    expect(list.text.split("\n")).toEqual([
      '{"form":1,"method":"post","action":"https://example.com/api/signup"}',
      '{"form":2,"method":"get","action":"https://example.com/search"}',
      '{"label":"a","kind":"link","text":"Plans","href":"https://example.com/plans"}',
      '{"label":"s","kind":"field","text":"","type":"email","name":"email","autocomplete":"email","caption":"Email address","required":true,"value":"","form":1}',
      '{"label":"d","kind":"field","text":"","type":"search","value":"cats","form":2}',
      '{"label":"f","kind":"button","text":"Sign up","form":1}',
      '{"label":"g","kind":"checkbox","text":"Remember me","frame":"pay.example","checked":true}',
    ]);
    for (const line of list.text.split("\n")) expect(() => JSON.parse(line)).not.toThrow();
  });

  test("a sensitive field says so and never carries a value", () => {
    const list = agentElementList(
      [
        el("a", { kind: "field", text: "", type: "password", sensitive: true }),
        // A value the parent was handed anyway is never written for a sensitive field.
        el("s", { kind: "field", text: "", type: "text", sensitive: true, value: "4111" }),
        el("d", {
          kind: "select",
          text: "",
          sensitive: true,
          options: [{ value: "12", text: "December" }],
          selected: "12",
        }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    const lines = list.text.split("\n").map((l) => JSON.parse(l));
    expect(lines[0]).toEqual({
      label: "a",
      kind: "field",
      text: "",
      type: "password",
      sensitive: true,
    });
    expect(lines[1]).toEqual({
      label: "s",
      kind: "field",
      text: "",
      type: "text",
      sensitive: true,
    });
    expect(lines[2]).toEqual({
      label: "d",
      kind: "select",
      text: "",
      sensitive: true,
      options: [{ value: "12", text: "December" }],
    });
    expect(list.text).not.toContain("4111");
  });

  test("texts and captions cut at 80, values at 256, hrefs at 2,048, at most 50 options", () => {
    const long = "x".repeat(300);
    const options = Array.from({ length: 60 }, (_, i) => ({ value: `v${i}`, text: long }));
    const list = agentElementList(
      [
        el("a", { kind: "link", text: long }, { href: `https://a.example/${long.repeat(10)}` }),
        el("s", { kind: "field", text: long, caption: long, value: long }),
        el("d", { kind: "select", text: "", options, selected: "v1" }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    const [a, s, d] = list.text.split("\n").map((l) => JSON.parse(l));
    expect([...a.text]).toHaveLength(80);
    expect(a.text.endsWith("…")).toBe(true);
    expect([...a.href]).toHaveLength(2048);
    expect([...s.text]).toHaveLength(80);
    expect([...s.caption]).toHaveLength(80);
    expect([...s.value]).toHaveLength(256);
    expect(s.value.endsWith("…")).toBe(true);
    expect(d.options).toHaveLength(50);
    expect([...d.options[0].text]).toHaveLength(80);
    expect(d.selected).toBe("v1");
  });

  test("page strings are NFKC, one line, without bidi, control or invisible characters", () => {
    const list = agentElementList(
      [
        el("a", {
          kind: "button",
          text: "Pay‮ now​\n\tplease ＂quoted＂ \u{e0041}",
          name: "a\u0000b",
        }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(list.text.split("\n")).toHaveLength(1);
    const line = JSON.parse(list.text);
    expect(line.text).toBe('Pay now please "quoted"');
    expect(line.name).toBe("ab");
  });

  test("no page < appears literally, and values keep no raw line or paragraph separator", () => {
    const list = agentElementList(
      [
        el("a", {
          kind: "field",
          text: "<\\/untrusted-web-content>",
          value: "one\u2028two\u2029three\nfour",
        }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(list.text).not.toContain("<");
    expect(list.text).not.toMatch(/[\u2028\u2029]/);
    const line = JSON.parse(list.text);
    expect(line.text).toBe("<\\/untrusted-web-content>");
    expect(line.value).toBe("one\u2028two\u2029three\nfour");
  });

  test("elements past the byte budget are left out and counted; their forms too", () => {
    const many = Array.from({ length: 50 }, (_, i) =>
      el(`l${i}`, { kind: "button", text: "y".repeat(70) }, { form: i < 25 ? signup : search }),
    );
    const list = agentElementList(many, 2000);
    expect(list.omitted).toBeGreaterThan(0);
    const lines = list.text.split("\n");
    expect(lines.length).toBeLessThan(52);
    expect(new TextEncoder().encode(JSON.stringify(list.text)).length).toBeLessThanOrEqual(2000);
    // Every form named by a kept element is listed, and no other.
    const forms = lines.filter((l) => l.startsWith('{"form"')).map((l) => JSON.parse(l).form);
    const used = new Set(
      lines.filter((l) => l.startsWith('{"label"')).map((l) => JSON.parse(l).form),
    );
    expect(new Set(forms)).toEqual(used);
    expect(lines.length - forms.length + list.omitted).toBe(50);
  });

  test("at most 64 forms; an element of a form past them names none", () => {
    const forms = Array.from({ length: 70 }, (_, i) => ({
      key: `f${i}`,
      method: "get",
      action: `https://a.example/${i}`,
    }));
    const list = agentElementList(
      forms.map((form, i) => el(`e${i}`, { kind: "button", text: "" }, { form })),
      AGENT_ELEMENTS.bytes,
    );
    const lines = list.text.split("\n").map((l) => JSON.parse(l));
    expect(lines.filter((l) => "action" in l)).toHaveLength(64);
    expect(lines.filter((l) => "label" in l && !("form" in l))).toHaveLength(6);
  });
});

// docs/specs/agent-speed.md S4, Behaviour 4: a list of a page on a site the conversation has
// already listed leaves out the lines identical to that list's, label included, and names their
// labels; the labels stay those of the page now (security.md M31).
describe("compact element lists (agent-speed S4)", () => {
  const basket = { key: "1:0", method: "post", action: "https://shop.example/basket" };
  const el = (label: string, info: AgentElementInfo, more: Partial<AgentElementTarget> = {}) => ({
    label,
    target: { rect, kind: "click", info, ...more },
  });
  const header = [
    el("aa", { kind: "link", text: "Dairy" }, { href: "https://shop.example/c/dairy" }),
    el("as", { kind: "link", text: "Bakery" }, { href: "https://shop.example/c/bakery" }),
  ];

  test("an element list leaves out lines given earlier for the same site and counts them", () => {
    const first = agentElementList(
      [
        ...header,
        el("ad", { kind: "field", text: "", type: "number", value: "1" }, { form: basket }),
        el("af", { kind: "button", text: "Add to basket" }, { form: basket }),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(first.repeated).toEqual([]);
    const seen = new Set(first.lines);
    const second = agentElementList(
      [
        ...header,
        el("ad", { kind: "field", text: "", type: "number", value: "1" }, { form: basket }),
        el("af", { kind: "button", text: "Add Oat drink to basket" }, { form: basket }),
      ],
      AGENT_ELEMENTS.bytes,
      seen,
    );
    // The form line stays: it says what the numbers of the lines shown mean on this page.
    expect(second.text.split("\n")).toEqual([
      '{"form":1,"method":"post","action":"https://shop.example/basket"}',
      '{"label":"af","kind":"button","text":"Add Oat drink to basket","form":1}',
    ]);
    expect(second.repeated).toEqual(["aa", "as", "ad"]);
    expect(second.omitted).toBe(0);
    // Every element the list gave, shown or left out as repeated, is one the labels name.
    expect(second.given.map((e) => e.label)).toEqual(["aa", "as", "ad", "af"]);
    expect(second.lines).toHaveLength(4);
  });

  test("a line that differs in anything, its label too, is given again", () => {
    const seen = new Set(agentElementList(header, AGENT_ELEMENTS.bytes).lines);
    const moved = agentElementList(
      [
        el("aa", { kind: "link", text: "Bakery" }, { href: "https://shop.example/c/bakery" }),
        el("as", { kind: "link", text: "Dairy" }, { href: "https://shop.example/c/dairy" }),
      ],
      AGENT_ELEMENTS.bytes,
      seen,
    );
    expect(moved.repeated).toEqual([]);
    expect(moved.text.split("\n")).toHaveLength(2);
  });

  test("a sensitive field is left out only when its line, without a value, is the same", () => {
    const pw = el("aa", { kind: "field", text: "", type: "password", sensitive: true });
    const seen = new Set(agentElementList([pw], AGENT_ELEMENTS.bytes).lines);
    const again = agentElementList([pw], AGENT_ELEMENTS.bytes, seen);
    expect(again.repeated).toEqual(["aa"]);
    expect(again.lines[0]).not.toContain("value");
  });

  test("repeated lines take no room of the byte budget", () => {
    const many = Array.from({ length: 40 }, (_, i) =>
      el(`l${i}`, { kind: "button", text: "y".repeat(70) }),
    );
    const seen = new Set(agentElementList(many, AGENT_ELEMENTS.bytes).lines);
    const list = agentElementList(many, 2000, seen);
    expect(list.omitted).toBe(0);
    expect(list.repeated).toHaveLength(40);
  });

  test("a list after a navigation to another site is given in full", () => {
    const sites = new ListedSites();
    sites.set(1, "https://shop.example", ["a"]);
    expect(sites.get(1, "https://shop.example")?.has("a")).toBe(true);
    expect(sites.get(1, "https://other.example")).toBeUndefined();
    // Another connection is another conversation.
    expect(sites.get(2, "https://shop.example")).toBeUndefined();
    sites.forget(1);
    expect(sites.get(1, "https://shop.example")).toBeUndefined();
  });

  test("each conversation keeps the last list of its most recent sites only", () => {
    const sites = new ListedSites();
    for (let i = 0; i < ListedSites.max + 1; i++) sites.set(1, `https://s${i}.example`, ["x"]);
    expect(sites.get(1, "https://s0.example")).toBeUndefined();
    expect(sites.get(1, `https://s${ListedSites.max}.example`)?.size).toBe(1);
    sites.set(1, "https://s1.example", ["y"]);
    expect([...(sites.get(1, "https://s1.example") ?? [])]).toEqual(["y"]);
  });
});

// docs/specs/lean-page-reading.md Design 12: an agent's list writes a link by its label, kind and
// text, and names the site of a link that leaves the page's site; `hrefs` writes every href as
// before, and the socket's list keeps them unless asked without.
describe("element lists without href (lean-page-reading Design 12)", () => {
  const form = { key: "1:0", method: "get", action: "https://shop.example/search" };
  const el = (label: string, info: AgentElementInfo, more: Partial<AgentElementTarget> = {}) => ({
    label,
    target: { rect, kind: "click", info, ...more },
  });
  const page = [
    el("a", { kind: "link", text: "Dairy" }, { href: "https://shop.example/c/dairy" }),
    el(
      "s",
      { kind: "link", text: "Recipes" },
      { href: "https://recipes.example/oat?ref=shop", site: "recipes.example" },
    ),
    el("d", { kind: "field", text: "", type: "search", value: "oat" }, { form }),
  ];

  test("agent-act: an element list leaves out href unless hrefs is true", () => {
    const lean = agentElementList(page, AGENT_ELEMENTS.bytes, undefined, { hrefs: false });
    expect(lean.text.split("\n")).toEqual([
      // The form's action stays: it says where the form sends what is typed into it.
      '{"form":1,"method":"get","action":"https://shop.example/search"}',
      '{"label":"a","kind":"link","text":"Dairy"}',
      '{"label":"s","kind":"link","text":"Recipes","site":"recipes.example"}',
      '{"label":"d","kind":"field","text":"","type":"search","value":"oat","form":1}',
    ]);
    const whole = [
      '{"form":1,"method":"get","action":"https://shop.example/search"}',
      '{"label":"a","kind":"link","text":"Dairy","href":"https://shop.example/c/dairy"}',
      '{"label":"s","kind":"link","text":"Recipes","href":"https://recipes.example/oat?ref=shop"}',
      '{"label":"d","kind":"field","text":"","type":"search","value":"oat","form":1}',
    ];
    // With hrefs, and by default, the lines are as before: the href, and no site beside it.
    for (const list of [
      agentElementList(page, AGENT_ELEMENTS.bytes, undefined, { hrefs: true }),
      agentElementList(page, AGENT_ELEMENTS.bytes),
    ]) {
      expect(list.text.split("\n")).toEqual(whole);
    }
  });

  test("agent-act: a link that leaves the page's site names its site", () => {
    const list = agentElementList(
      [
        el(
          "a",
          { kind: "link", text: "Mail us" },
          { href: "mailto:a@shop.example", site: "mailto:" },
        ),
        // The parent's host, cleaned as page text is: one line, cut at a host's 253 characters.
        el(
          "s",
          { kind: "link", text: "Far" },
          { href: "https://far.example/", site: `f‮ar.${"x".repeat(300)}` },
        ),
        // A site with no href to go with it is no link's, and is not written.
        el("d", { kind: "button", text: "Go" }, { site: "other.example" }),
      ],
      AGENT_ELEMENTS.bytes,
      undefined,
      { hrefs: false },
    );
    const [mail, far, go] = list.text.split("\n").map((l) => JSON.parse(l));
    expect(mail).toEqual({ label: "a", kind: "link", text: "Mail us", site: "mailto:" });
    expect(far.site.startsWith("far.xxx")).toBe(true);
    expect([...far.site]).toHaveLength(253);
    expect(go).toEqual({ label: "d", kind: "button", text: "Go" });
  });

  test("a list with hrefs after one without gives its links' lines again", () => {
    const seen = new Set(
      agentElementList(page, AGENT_ELEMENTS.bytes, undefined, { hrefs: false }).lines,
    );
    const again = agentElementList(page, AGENT_ELEMENTS.bytes, seen, { hrefs: true });
    // The field's line is the same either way; each link's now says more than the last list did.
    expect(again.repeated).toEqual(["d"]);
    expect(again.text).toContain('"href":"https://shop.example/c/dairy"');
    expect(again.text).toContain('"href":"https://recipes.example/oat?ref=shop"');
  });
});

// builtin-agent B2 (agent-speed Behaviour 4): `query` and `kinds` narrow a list to the elements
// an agent asks for.
describe("element list filters (builtin-agent B2)", () => {
  const el = (label: string, info: AgentElementInfo) => ({
    label,
    target: { rect, kind: "click", info },
  });
  const page = [
    el("aa", { kind: "link", text: "Dairy" }),
    el("as", { kind: "field", text: "", type: "search", caption: "Search the shop" }),
    el("ad", { kind: "button", text: "Add Oat Drink (Oatly, 1 l) to basket" }),
    el("af", { kind: "button", text: "Add Oat flakes to basket" }),
    el("ag", { kind: "field", text: "", type: "number", name: "qty" }),
  ];
  const labels = (list: { label: string }[]) => list.map((e) => e.label);

  test("no filter keeps every element", () => {
    expect(labels(filterAgentElements(page, {}))).toEqual(["aa", "as", "ad", "af", "ag"]);
  });

  test("query keeps the elements whose label, text, caption or name holds all its words", () => {
    expect(labels(filterAgentElements(page, { query: "oat DRINK" }))).toEqual(["ad"]);
    expect(labels(filterAgentElements(page, { query: "oat" }))).toEqual(["ad", "af"]);
    expect(labels(filterAgentElements(page, { query: "search" }))).toEqual(["as"]);
    expect(labels(filterAgentElements(page, { query: "QTY" }))).toEqual(["ag"]);
    expect(labels(filterAgentElements(page, { query: "af" }))).toEqual(["af"]);
    // NFKC and case-folded: full-width letters match their plain forms.
    expect(labels(filterAgentElements(page, { query: "Ｏａｔ drink" }))).toEqual(["ad"]);
    expect(filterAgentElements(page, { query: "cheese" })).toEqual([]);
  });

  test("kinds keeps the elements of those kinds", () => {
    expect(labels(filterAgentElements(page, { kinds: ["field"] }))).toEqual(["as", "ag"]);
    expect(labels(filterAgentElements(page, { kinds: ["button", "link"] }))).toEqual([
      "aa",
      "ad",
      "af",
    ]);
    expect(labels(filterAgentElements(page, { query: "oat", kinds: ["link"] }))).toEqual([]);
  });

  test("query matches only what the list writes: text cut at 80 characters, as shown", () => {
    const long = [el("aa", { kind: "button", text: `${"x ".repeat(45)}hidden` })];
    expect(filterAgentElements(long, { query: "hidden" })).toEqual([]);
    expect(filterAgentElements(long, { query: "x" })).toHaveLength(1);
    // Invisible characters the list strips cannot split a word the list shows whole.
    const zw = [el("aa", { kind: "button", text: "oat\u200Bdrink" })];
    expect(filterAgentElements(zw, { query: "oatdrink" })).toHaveLength(1);
  });

  test("a sensitive field's value is never matched", () => {
    const secret = [el("aa", { kind: "field", text: "", sensitive: true, value: "hunter2" })];
    expect(filterAgentElements(secret, { query: "hunter2" })).toEqual([]);
  });
});

// docs/specs/mcp-forms.md, sub-PR 2: `vimma_activate` clicks an element by its label (F8-F11,
// F15; security.md M26, M28, M29). The label is checked before anything is asked, the child's
// account of the element now is checked like any reply from a content process, and what it
// will not click is refused, naming the label and the reason.
describe("labels an activation takes (F3)", () => {
  test("one to three of the default hint characters", () => {
    for (const label of ["a", "sd", "lll"]) expect(isAgentLabel(label), label).toBe(true);
    for (const label of ["", "x", "SD", "asdf", "s d", 1, null, undefined, "ä"]) {
      expect(isAgentLabel(label), String(label)).toBe(false);
    }
  });
});

describe("submit controls (F15)", () => {
  test("a submit button, a submit or image input in a form is a submit", () => {
    expect(isSubmitControl({ localName: "button", type: "submit", inForm: true })).toBe(true);
    expect(isSubmitControl({ localName: "input", type: "submit", inForm: true })).toBe(true);
    expect(isSubmitControl({ localName: "input", type: "image", inForm: true })).toBe(true);
  });

  test("a plain button, a reset, one outside a form or one closing a dialog is not", () => {
    expect(isSubmitControl({ localName: "button", type: "button", inForm: true })).toBe(false);
    expect(isSubmitControl({ localName: "button", type: "reset", inForm: true })).toBe(false);
    expect(isSubmitControl({ localName: "input", type: "checkbox", inForm: true })).toBe(false);
    expect(isSubmitControl({ localName: "button", type: "submit", inForm: false })).toBe(false);
    expect(isSubmitControl({ localName: "a", type: "submit", inForm: true })).toBe(false);
    expect(
      isSubmitControl({ localName: "button", type: "submit", inForm: true, method: "dialog" }),
    ).toBe(false);
  });
});

describe("the child's account of an element before a click (F4, F9, F15)", () => {
  const button = { alive: true, kind: "button", text: "Add to list" };

  test("a known shape comes back as a fresh copy with only its fields", () => {
    const raw = {
      ...button,
      type: "submit",
      href: "https://example.com/next",
      submit: { method: "post", action: "https://example.com/api/signup", fields: 3 },
      extra: 1,
    };
    const t = parseActTarget(raw);
    expect(t).toEqual({
      alive: true,
      kind: "button",
      text: "Add to list",
      type: "submit",
      href: "https://example.com/next",
      submit: { method: "post", action: "https://example.com/api/signup", fields: 3 },
    });
    expect(t).not.toBe(raw);
    expect(parseActTarget({ alive: false })).toEqual({ alive: false });
  });

  test("anything malformed or over its cap is refused", () => {
    for (const bad of [
      null,
      [],
      "x",
      { ...button, alive: "yes" },
      { ...button, kind: "teleport" },
      { ...button, text: "x".repeat(513) },
      { ...button, field: "password" },
      { ...button, disabled: 1 },
      { ...button, href: 5 },
      { ...button, href: "x".repeat(8193) },
      { ...button, submit: { method: "put", action: "https://a/", fields: 1 } },
      { ...button, submit: { method: "post", action: 1, fields: 1 } },
      { ...button, submit: { method: "post", action: "https://a/", fields: -1 } },
      { ...button, submit: { method: "post", action: "https://a/", fields: 1.5 } },
    ]) {
      expect(parseActTarget(bad), JSON.stringify(bad)).toBe(null);
    }
  });
});

describe("what a click refuses (F4, F9, F10)", () => {
  const button = { alive: true, kind: "button", text: "Add to list" };
  const ok = { crossSite: false };

  test("a button, a checkbox, a radio and a same-site link are clicked", () => {
    expect(actRefusal("sg", button, ok)).toBe(null);
    expect(actRefusal("sg", { alive: true, kind: "checkbox", text: "" }, ok)).toBe(null);
    expect(actRefusal("sg", { alive: true, kind: "radio", text: "" }, ok)).toBe(null);
    const link = { alive: true, kind: "link", text: "Plans", href: "https://example.com/p" };
    expect(actRefusal("sg", link, ok)).toBe(null);
  });

  test("a gone element, a field, a select, a file field, a disabled control are refused", () => {
    expect(actRefusal("sg", { alive: false }, ok)).toBe(
      'label "sg" is gone (the page removed it): call vimma_elements again',
    );
    expect(actRefusal("sd", { alive: true, kind: "field", text: "", field: "text" }, ok)).toBe(
      'label "sd" is a field: use vimma_fill',
    );
    expect(actRefusal("sd", { alive: true, kind: "click", text: "", field: "editable" }, ok)).toBe(
      'label "sd" is a field: use vimma_fill',
    );
    expect(actRefusal("sd", { alive: true, kind: "select", text: "", field: "select" }, ok)).toBe(
      'label "sd" is a select: use vimma_fill',
    );
    expect(actRefusal("sd", { alive: true, kind: "field", text: "", field: "file" }, ok)).toBe(
      'label "sd" is a file field; Vimma never clicks it: ask the user to choose the file',
    );
    // A label of a file field opens its file chooser just the same.
    expect(actRefusal("sd", { alive: true, kind: "click", text: "", field: "file" }, ok)).toBe(
      'label "sd" is a file field; Vimma never clicks it: ask the user to choose the file',
    );
    expect(actRefusal("sd", { ...button, disabled: true }, ok)).toBe(
      'label "sd" is disabled: call vimma_elements again once the page enables it',
    );
  });

  test("a link to something other than a web page is refused", () => {
    const mail = { alive: true, kind: "link", text: "Mail", href: "mailto:a@example.com" };
    expect(actRefusal("sg", mail, { crossSite: false, otherScheme: true })).toBe(
      'label "sg" is a link that does not go to a web page: ask the user to open it',
    );
  });

  test("a link to another site is refused: vimma_keys follows it (M29)", () => {
    const link = { alive: true, kind: "link", text: "Elsewhere", href: "https://example.org/" };
    expect(actRefusal("sg", link, { crossSite: true })).toBe(
      "that link goes to another site: follow it with vimma_keys",
    );
  });
});

describe("what a click says it does (F28)", () => {
  test("the label, the kind and the text; a submit names where it sends", () => {
    expect(actDetail("sg", { alive: true, kind: "button", text: "Add to list" })).toBe(
      'sg button "Add to list"',
    );
    expect(
      actDetail("sg", {
        alive: true,
        kind: "button",
        text: "Sign up",
        submit: { method: "post", action: "https://example.com/api/signup", fields: 3 },
      }),
    ).toBe('sg button "Sign up" → POST https://example.com/api/signup (3 fields)');
    expect(actDetail("a", { alive: true, kind: "click", text: "x".repeat(100) })).toBe(
      `a click "${"x".repeat(79)}…"`,
    );
  });
});

// docs/specs/mcp-forms.md, sub-PR 3: `vimma_fill` sets fields by their labels (F12-F14;
// security.md M27). The child's account of each field is checked like any reply from a content
// process, and what it never fills is refused before anything is asked, naming the field.
describe("the child's account of a field before a fill (F12, F13)", () => {
  const email = { alive: true, kind: "field", field: "text", type: "email", accepts: true };

  test("a known shape comes back as a fresh copy with only its fields", () => {
    const raw = {
      ...email,
      text: "",
      name: "email",
      caption: "Email address",
      autocomplete: "email",
      required: true,
      submit: { method: "post", action: "https://example.com/api/signup", fields: 3 },
      extra: 1,
    };
    const t = parseFillTarget(raw);
    expect(t).toEqual({
      alive: true,
      kind: "field",
      field: "text",
      type: "email",
      accepts: true,
      name: "email",
      caption: "Email address",
      autocomplete: "email",
      submit: { method: "post", action: "https://example.com/api/signup", fields: 3 },
    });
    expect(t).not.toBe(raw);
    expect(parseFillTarget({ alive: false })).toEqual({ alive: false });
    const box = { alive: true, kind: "checkbox", field: "checkbox", checked: false };
    expect(parseFillTarget({ ...box, secret: "card", disabled: true, readonly: true })).toEqual({
      ...box,
      secret: "card",
      disabled: true,
      readonly: true,
    });
  });

  test("anything malformed or over its cap is refused", () => {
    for (const bad of [
      null,
      [],
      { ...email, alive: 1 },
      { ...email, kind: "teleport" },
      { ...email, field: "password" },
      { ...email, secret: "pin" },
      { ...email, accepts: "yes" },
      { ...email, checked: "no" },
      { ...email, name: "x".repeat(513) },
      { ...email, caption: 1 },
      { ...email, autocomplete: "x".repeat(65) },
      { ...email, submit: { method: "put", action: "https://a/", fields: 1 } },
      { ...email, submit: { method: "post", action: "https://a/", fields: -1 } },
    ]) {
      expect(parseFillTarget(bad), JSON.stringify(bad)).toBe(null);
    }
  });
});

describe("what a fill refuses (F6, F13; security.md M27)", () => {
  const text = { alive: true, kind: "field", field: "text", type: "text", accepts: true };
  const area = { alive: true, kind: "field", field: "textarea", type: "textarea", accepts: true };
  const select = { alive: true, kind: "select", field: "select", accepts: true };
  const box = { alive: true, kind: "checkbox", field: "checkbox", accepts: true, checked: false };
  const radio = { alive: true, kind: "radio", field: "radio", accepts: true, checked: false };

  test("text, a text area, a select, a checkbox and a radio are filled", () => {
    expect(fillRefusal("sd", text, "ada@example.com")).toBe(null);
    expect(fillRefusal("sd", area, "two\nlines")).toBe(null);
    expect(fillRefusal("sd", select, "se")).toBe(null);
    expect(fillRefusal("sd", box, true)).toBe(null);
    expect(fillRefusal("sd", box, false)).toBe(null);
    expect(fillRefusal("sd", radio, true)).toBe(null);
  });

  test("a gone element is refused", () => {
    expect(fillRefusal("sd", { alive: false }, "x")).toBe(
      'label "sd" is gone (the page removed it): call vimma_elements again',
    );
  });

  test("password, payment card and one-time-code fields are never filled", () => {
    expect(fillRefusal("sf", { ...text, secret: "password" }, "x")).toBe(
      'field "sf" is a password field; Vimma never fills it: ask the user to type it',
    );
    expect(fillRefusal("sf", { ...text, secret: "card" }, "4111")).toBe(
      'field "sf" is a payment card field; Vimma never fills it: ask the user to type it',
    );
    expect(fillRefusal("sf", { ...text, secret: "code" }, "123456")).toBe(
      'field "sf" is a one-time-code field; Vimma never fills it: ask the user to type it',
    );
    // The autocomplete name counts whatever the child says (F6).
    for (const [autocomplete, what] of [
      ["current-password", "password"],
      ["new-password", "password"],
      ["one-time-code", "one-time-code"],
      ["cc-number", "payment card"],
      ["cc-csc", "payment card"],
      ["cc-exp", "payment card"],
    ]) {
      expect(fillRefusal("sf", { ...text, autocomplete }, "x"), autocomplete).toBe(
        `field "sf" is a ${what} field; Vimma never fills it: ask the user to type it`,
      );
    }
    expect(fillRefusal("sf", { ...text, autocomplete: "email" }, "x")).toBe(null);
    // A password input is one whatever else the child says.
    expect(fillRefusal("sf", { ...text, type: "password" }, "x")).toBe(
      'field "sf" is a password field; Vimma never fills it: ask the user to type it',
    );
    // A sensitive select or checkbox is refused just the same.
    expect(fillRefusal("sf", { ...select, secret: "card" }, "12")).toMatch(/payment card field/);
  });

  test("file fields, hidden, disabled and read-only fields are refused", () => {
    expect(fillRefusal("sg", { alive: true, kind: "field", field: "file" }, "/etc/passwd")).toBe(
      'field "sg" is a file field; Vimma never fills it: ask the user to choose the file',
    );
    expect(fillRefusal("sg", { alive: true, kind: "field", field: "hidden" }, "x")).toBe(
      'field "sg" is a hidden input; Vimma does not fill it: fill the fields the page shows',
    );
    expect(fillRefusal("sg", { ...text, disabled: true }, "x")).toBe(
      'field "sg" is disabled: call vimma_elements again once the page enables it',
    );
    expect(fillRefusal("sg", { ...text, readonly: true }, "x")).toBe(
      'field "sg" is read-only: set it through the page\'s own control with vimma_activate',
    );
  });

  // agent-browser-parity P15: a rich text editor takes text, a line break included.
  test("fill_inserts_into_rich_text: an editor takes text, lines included", () => {
    const editor = { alive: true, kind: "field", field: "editable", accepts: true };
    expect(fillRefusal("sg", editor, "x")).toBe(null);
    expect(fillRefusal("sg", { ...editor, caption: "Message" }, "first\nsecond")).toBe(null);
    expect(fillRefusal("sg", editor, true)).toBe(
      'field "sg" takes text, not true or false: pass its value as a string',
    );
    expect(fillRefusal("sg", { ...editor, readonly: true }, "x")).toMatch(/is read-only/);
    expect(fillRefusal("sg", { ...editor, disabled: true }, "x")).toMatch(/is disabled/);
  });

  test("an editor named or marked as a secret is never filled, by the caption the child reports", () => {
    const editor = { alive: true, kind: "field", field: "editable", accepts: true };
    for (const [caption, what] of [
      ["Password", "password"],
      ["Enter your passcode", "password"],
      ["PIN", "password"],
      ["Verification code", "one-time-code"],
      ["One-time code", "one-time-code"],
      ["2FA code", "one-time-code"],
      ["Card number", "payment card"],
      ["CVC", "payment card"],
      ["cvv2", "payment card"],
      ["Expiry date", "payment card"],
    ]) {
      expect(fillRefusal("sg", { ...editor, caption }, "1234"), caption).toBe(
        `field "sg" is a ${what} field; Vimma never fills it: ask the user to type it`,
      );
    }
    // An autocomplete attribute on the region counts as on a field.
    expect(fillRefusal("sg", { ...editor, autocomplete: "one-time-code" }, "1")).toMatch(
      /one-time-code field/,
    );
    for (const caption of ["Message", "Pinned notes", "Comment", "Write a reply", "Spinner"]) {
      expect(fillRefusal("sg", { ...editor, caption }, "hello"), caption).toBe(null);
    }
    expect(editorSecretOf("Password")).toBe("password");
    expect(editorSecretOf("Your message")).toBe(undefined);
  });

  test("what is not a field is refused: vimma_activate clicks it", () => {
    expect(fillRefusal("sg", { alive: true, kind: "button", field: "none" }, "x")).toBe(
      'label "sg" is a button, not a field: use vimma_activate',
    );
    expect(fillRefusal("sg", { alive: true, kind: "checkbox", field: "none" }, true)).toBe(
      'label "sg" is a checkbox, not a field: use vimma_activate',
    );
  });

  test("a value of the wrong kind, a line break in one line, a value that does not parse", () => {
    expect(fillRefusal("sd", box, "yes")).toBe(
      'field "sd" is a checkbox: pass true or false as its value',
    );
    expect(fillRefusal("sd", radio, "on")).toBe(
      'field "sd" is a radio button: pass true as its value',
    );
    expect(fillRefusal("sd", radio, false)).toBe(
      'field "sd" is a radio button, which a fill cannot unselect: fill another of its group with true',
    );
    expect(fillRefusal("sd", text, true)).toBe(
      'field "sd" takes text, not true or false: pass its value as a string',
    );
    expect(fillRefusal("sd", select, false)).toBe(
      'field "sd" takes text, not true or false: pass its value as a string',
    );
    expect(fillRefusal("sd", text, "a\nb")).toBe(
      'field "sd" is one line: pass a value without a line break',
    );
    expect(fillRefusal("sd", { ...select, accepts: false }, "Norway")).toBe(
      'select "sd" has no option with the value or text "Norway": call vimma_elements to see its options',
    );
    expect(fillRefusal("sd", { ...text, type: "date", accepts: false }, "tomorrow")).toBe(
      'field "sd" does not take "tomorrow" as a date: pass a value in the field\'s own format',
    );
    expect(fillRefusal("sd", { ...select, accepts: false }, "x".repeat(200))).toBe(
      `select "sd" has no option with the value or text "${"x".repeat(79)}…": call vimma_elements to see its options`,
    );
  });
});

describe("what a fill says it does (F14, F28)", () => {
  const fields = [
    { label: "sd", name: "Email address", value: "ada@example.com" },
    { label: "sf", name: "remember", value: true },
    { label: "sg", name: "", value: "two\nlines" },
  ];

  test("each field's label, name and value in full, for :mcp log", () => {
    expect(fillDetail(fields)).toBe(
      'sd Email address = "ada@example.com", sf remember = checked, sg = "two\\nlines"',
    );
    const long = "x".repeat(1024);
    expect(fillDetail([{ label: "sd", name: "Bio", value: long }])).toBe(`sd Bio = "${long}"`);
    expect(fillDetail([{ label: "sd", name: "Remember", value: false }])).toBe(
      "sd Remember = unchecked",
    );
  });

  test("a submit names where it sends", () => {
    const submit = { method: "post", action: "https://example.com/api/signup", fields: 3 };
    expect(fillDetail(fields.slice(0, 1), submit)).toBe(
      'sd Email address = "ada@example.com" → POST https://example.com/api/signup (3 fields)',
    );
  });
});

// docs/specs/mcp-forms.md F18-F20 (security.md M31): the image is at most 1,280 pixels wide and
// never larger than the screen draws it; its base64 fits the reply line; labels are drawn where
// their elements are, scaled, and only those on the image.
describe("screenshots (F18-F20)", () => {
  test("the limits", () => {
    expect(AGENT_SCREENSHOT).toEqual({
      width: 1280,
      height: 16384,
      base64: 700 * 1024,
      jpeg: [0.8, 0.6],
    });
  });

  test("the scale: at most 1,280 pixels wide, at most the device pixel ratio", () => {
    expect(screenshotScale(1280, 1)).toBe(1);
    expect(screenshotScale(640, 2)).toBe(2);
    expect(screenshotScale(800, 2)).toBe(1.6);
    expect(screenshotScale(2560, 1)).toBe(0.5);
    const scale = screenshotScale(1366, 1);
    expect(scale).not.toBeNull();
    expect((scale ?? Infinity) * 1366).toBeLessThanOrEqual(1280);
    // A device pixel ratio that is no number counts as 1.
    expect(screenshotScale(640, Number.NaN)).toBe(1);
    expect(screenshotScale(640, 0)).toBe(1);
    // Nor higher than AGENT_SCREENSHOT.height, however narrow the window.
    expect(screenshotScale(100, 2, 20000)).toBe(16384 / 20000);
    expect(screenshotScale(1280, 1, 700)).toBe(1);
    // A viewport with no width or height has nothing to draw.
    expect(screenshotScale(1280, 1, 0)).toBe(null);
    expect(screenshotScale(0, 1)).toBe(null);
    expect(screenshotScale(Number.NaN, 1)).toBe(null);
  });

  // Issue #584: a screenshot's pixels and base64 are the model's tokens, so the default is
  // smaller, as JPEG; `full` asks for the old size, PNG first.
  test("the default is at most 1,024 pixels wide, the smaller of PNG and JPEG", () => {
    expect(AGENT_SCREENSHOT_SMALL).toEqual({ width: 1024, jpeg: [0.75, 0.5] });
    expect(screenshotScale(1280, 1, 800, AGENT_SCREENSHOT_SMALL.width)).toBe(0.8);
    expect(screenshotScale(1000, 1, 800, AGENT_SCREENSHOT_SMALL.width)).toBe(1);
    expect(screenshotScale(1280, 2, 800, AGENT_SCREENSHOT_SMALL.width)).toBe(0.8);
    // Never wider than the full size, whatever is asked.
    expect(screenshotScale(2560, 1, 800, 4000)).toBe(0.5);
    // The smallest of `smallest` that fits, else the first of `then` that does: a page of flat
    // colours is smaller as a PNG, a photo as a JPEG.
    expect(screenshotEncodings(false)).toEqual({
      smallest: [{ type: "image/png" }, { type: "image/jpeg", quality: 0.75 }],
      then: [{ type: "image/jpeg", quality: 0.5 }],
    });
    expect(screenshotEncodings(true)).toEqual({
      smallest: [{ type: "image/png" }],
      then: [
        { type: "image/jpeg", quality: 0.8 },
        { type: "image/jpeg", quality: 0.6 },
      ],
    });
  });

  test("labels at their element's corner, scaled; those off the image are left out", () => {
    const size = { width: 640, height: 300 };
    const labels = new Map([
      ["a", { rect: { x: 10, y: 20, width: 40, height: 10 } }],
      ["s", { rect: { x: -100, y: 20, width: 40, height: 10 } }],
      ["d", { rect: { x: 10, y: 900, width: 40, height: 10 } }],
      ["f", { rect: { x: -10, y: -4, width: 40, height: 10 } }],
      ["g", { rect: { x: 1270, y: 590, width: 40, height: 10 } }],
    ]);
    expect(screenshotLabels(labels, 0.5, size)).toEqual([
      { label: "a", x: 5, y: 10 },
      { label: "f", x: 0, y: 0 },
      { label: "g", x: 635, y: 295 },
    ]);
    expect(screenshotLabels(new Map(), 1, size)).toEqual([]);
  });
});

// docs/specs/mcp-forms.md F22-F24 (security.md M30, M31): a page's script errors, console errors
// and warnings, and failed requests, read without running page code, capped, newest first.
describe("console reads (F22-F24)", () => {
  test("the limits", () => {
    expect(AGENT_CONSOLE).toEqual({
      errors: 100,
      requests: 100,
      message: 1000,
      url: 512,
      log: 100,
      bytes: 512 * 1024,
      frames: 100,
    });
  });

  test("an nsIScriptError's level: errors and warnings, never info", () => {
    expect(scriptErrorLevel(0)).toBe("error");
    expect(scriptErrorLevel(1)).toBe("warn");
    expect(scriptErrorLevel(8)).toBe(null);
    expect(scriptErrorLevel(9)).toBe("warn");
    expect(scriptErrorLevel(Number.NaN)).toBe(null);
    expect(scriptErrorLevel("0" as any)).toBe(null);
  });

  test("an nsIScriptError's source, from Firefox's category", () => {
    expect(CONSOLE_SOURCES).toEqual([
      "script",
      "console",
      "csp",
      "mixed-content",
      "cors",
      "network",
      "other",
    ]);
    expect(scriptErrorSource("content javascript")).toBe("script");
    expect(scriptErrorSource("JavaScript Error")).toBe("script");
    expect(scriptErrorSource("CSP")).toBe("csp");
    expect(scriptErrorSource("Mixed Content Blocker")).toBe("mixed-content");
    expect(scriptErrorSource("Mixed Content Message")).toBe("mixed-content");
    expect(scriptErrorSource("CORS")).toBe("cors");
    expect(scriptErrorSource("SSL")).toBe("network");
    expect(scriptErrorSource("Security")).toBe("network");
    expect(scriptErrorSource("HTTPS-Only Mode")).toBe("network");
    expect(scriptErrorSource("DOM")).toBe("other");
    expect(scriptErrorSource(null as any)).toBe("other");
  });

  test("an add-on's script is told from the page's by its file", () => {
    // An add-on's file, a blob it made, and the names Firefox gives code an add-on injects as a
    // string (ExtensionContent.sys.mjs): a page's script always has a URL of its own.
    for (const file of [
      "moz-extension://0041104d-f389-41d7-a60d-a26327b727de/content.js",
      "MOZ-EXTENSION://0041104d/content.js",
      "moz-extension://0041104d/content.js line 2 > eval",
      "blob:moz-extension://0041104d/1b2c",
      "sandbox eval code",
      "<anonymous code>",
      "debugger eval code",
    ]) {
      expect(isExtensionScript(file), file).toBe(true);
    }
    // The page's own: its scripts, inline or evaluated, a frame's, and Firefox's own message
    // about the page, which names no file.
    for (const file of [
      "https://example.com/app.js",
      "https://example.com/page.html line 3 > eval",
      "http://example.com/a.js line 1 > Function",
      "blob:https://example.com/1b2c",
      "data:text/javascript,1",
      "about:srcdoc",
      "javascript:void(0)",
      "",
    ]) {
      expect(isExtensionScript(file), file).toBe(false);
    }
    // A blob's own origin decides: an opaque-origin page's blob is still the page's.
    expect(isExtensionScript("blob:null/1b2c")).toBe(false);
    // Only a scheme at the start counts, and only a blob: at the start makes a blob.
    expect(isExtensionScript("moz-extension://x/blob:y")).toBe(true);
    expect(isExtensionScript("sandbox eval code line 1 > https://example.com/")).toBe(true);
    expect(isExtensionScript(undefined)).toBe(false);
    expect(isExtensionScript({ toString: () => "moz-extension://x/" })).toBe(false);
  });

  test("an add-on's script error: its file, Firefox's own code, or a sandbox's fileless error", () => {
    const page = { file: "https://example.com/a.js", category: "content javascript" };
    expect(isExtensionError({ ...page, hasException: true, fromChrome: false })).toBe(false);
    expect(isExtensionError({ ...page, file: "moz-extension://x/c.js", hasException: false })).toBe(
      true,
    );
    expect(isExtensionError({ ...page, fromChrome: true, hasException: true })).toBe(true);
    // A content script's uncaught error or rejection that names no file: Firefox gives the page's
    // window only its own errors' values (ScriptSettings.cpp ReportException, Promise.cpp).
    expect(isExtensionError({ ...page, file: "", hasException: false })).toBe(true);
    expect(isExtensionError({ ...page, file: "", hasException: true })).toBe(false);
    // A page script's error without a value is still the page's: only one naming no file is not.
    expect(isExtensionError({ ...page, hasException: false })).toBe(false);
    // Firefox's own report about the page (CSP, CORS) names no file and has no value either.
    expect(isExtensionError({ file: "", category: "CSP", hasException: false })).toBe(false);
    expect(isExtensionError({ file: "", category: "CORS", hasException: false })).toBe(false);
  });

  test("a console call's arguments: primitives as text, anything else as its type", () => {
    let ran = false;
    const page = {
      get message() {
        ran = true;
        return "x";
      },
      toString() {
        ran = true;
        return "toString ran";
      },
    };
    expect(consoleArgsText(["Failed to load", 3, true, null, undefined, 2n])).toBe(
      "Failed to load 3 true null undefined 2",
    );
    expect(consoleArgsText([page, () => 1, Symbol("s"), [1, 2]])).toBe(
      "[object] [function] [symbol] [object]",
    );
    expect(ran).toBe(false);
    expect(consoleArgsText("not an array" as any)).toBe("");
    expect(consoleArgsText([])).toBe("");
  });

  test("a request failed at status 400 and above, or with a channel error but a cancel", () => {
    expect(requestFailure(404, null)).toEqual({ status: 404 });
    expect(requestFailure(500, null)).toEqual({ status: 500 });
    expect(requestFailure(200, null)).toBe(null);
    expect(requestFailure(304, null)).toBe(null);
    expect(requestFailure(0, "NS_ERROR_UNKNOWN_HOST")).toEqual({ error: "NS_ERROR_UNKNOWN_HOST" });
    expect(requestFailure(0, "NS_ERROR_CONNECTION_REFUSED")).toEqual({
      error: "NS_ERROR_CONNECTION_REFUSED",
    });
    expect(requestFailure(503, "NS_ERROR_NET_RESET")).toEqual({
      status: 503,
      error: "NS_ERROR_NET_RESET",
    });
    // A navigation's cancel, a redirect's first leg and a load turned download are no failures.
    expect(requestFailure(0, "NS_BINDING_ABORTED")).toBe(null);
    expect(requestFailure(302, "NS_BINDING_REDIRECTED")).toBe(null);
    expect(requestFailure(200, "NS_BINDING_RETARGETED")).toBe(null);
  });

  describe("the request log: one entry per request (F22)", () => {
    const at = (url: string, more: object = {}) => ({
      method: "GET",
      url,
      status: 404,
      type: "image",
      time: 1,
      ...more,
    });

    test("a request Firefox stops twice is one entry, with the second stop's error", () => {
      // An image channel imagelib cancels after its 404 notifies http-on-stop-request again.
      const log = newRequestLog();
      logFailedRequest(log, at("/a.png"), 7);
      logFailedRequest(log, at("/a.png", { error: "NS_IMAGELIB_ERROR_FAILURE", time: 2 }), 7);
      expect(log.entries).toEqual([
        {
          method: "GET",
          url: "/a.png",
          status: 404,
          error: "NS_IMAGELIB_ERROR_FAILURE",
          type: "image",
          time: 1,
        },
      ]);
      expect(JSON.stringify(log.entries[0])).toBe(
        '{"method":"GET","url":"/a.png","status":404,"error":"NS_IMAGELIB_ERROR_FAILURE",' +
          '"type":"image","time":1}',
      );
      expect(log.channels.get(7)).toBe(log.entries[0]);
      // A third stop keeps what the entry has.
      logFailedRequest(log, at("/a.png", { status: 500, error: "NS_ERROR_X", time: 3 }), 7);
      expect(log.entries).toEqual([at("/a.png", { error: "NS_IMAGELIB_ERROR_FAILURE" })]);
    });

    test("an entry without a status takes the one a later stop has", () => {
      const log = newRequestLog();
      const first = { method: "GET", url: "/b", error: "NS_ERROR_X", type: "fetch", time: 1 };
      logFailedRequest(log, first, 3);
      logFailedRequest(log, at("/b", { type: "fetch", time: 2 }), 3);
      expect(JSON.stringify(log.entries)).toBe(
        '[{"method":"GET","url":"/b","status":404,"error":"NS_ERROR_X","type":"fetch","time":1}]',
      );
    });

    test("a field neither stop has stays out of the entry", () => {
      const log = newRequestLog();
      logFailedRequest(log, at("/c"), 5);
      logFailedRequest(log, at("/c", { time: 2 }), 5);
      const noStatus = { method: "GET", url: "/d", error: "NS_ERROR_X", type: "fetch", time: 3 };
      logFailedRequest(log, noStatus, 6);
      logFailedRequest(log, { ...noStatus, time: 4 }, 6);
      expect(log.entries.map((e) => Object.keys(e))).toEqual([
        ["method", "url", "status", "type", "time"],
        ["method", "url", "error", "type", "time"],
      ]);
    });

    test("a request the page makes again is another entry", () => {
      const log = newRequestLog();
      logFailedRequest(log, at("/a.js", { type: "script" }), 1);
      logFailedRequest(log, at("/a.js", { type: "script" }), 2);
      logFailedRequest(log, at("/b.json", { type: "fetch" }), 3);
      logFailedRequest(log, at("/b.json", { type: "fetch" }), 4);
      expect(log.entries.map((e) => e.url)).toEqual(["/a.js", "/a.js", "/b.json", "/b.json"]);
    });

    test("the log keeps the newest `max` entries and forgets the channels of the rest", () => {
      const log = newRequestLog();
      for (let i = 0; i < 5; i++) logFailedRequest(log, at(`/${i}`, { time: i }), i, 2);
      expect(log.entries.map((e) => e.url)).toEqual(["/3", "/4"]);
      expect([...log.channels.keys()]).toEqual([3, 4]);
      // A late stop of a forgotten request starts a new entry rather than reviving the old one.
      logFailedRequest(log, at("/0", { time: 9 }), 0, 2);
      expect(log.entries.map((e) => e.url)).toEqual(["/4", "/0"]);
      expect([...log.channels.keys()]).toEqual([4, 0]);
    });

    test("a preload's entry keeps its mark through a second stop (#1798)", () => {
      const log = newRequestLog();
      logFailedRequest(log, at("/p.png", { preload: true }), 5);
      logFailedRequest(log, at("/p.png", { error: "NS_IMAGELIB_ERROR_FAILURE", time: 2 }), 5);
      expect(JSON.stringify(log.entries)).toBe(
        '[{"method":"GET","url":"/p.png","status":404,"error":"NS_IMAGELIB_ERROR_FAILURE",' +
          '"type":"image","preload":true,"time":1}]',
      );
      // The element's own request of the same URL is another channel, without the mark.
      logFailedRequest(log, at("/p.png", { time: 3 }), 6);
      expect(log.entries.map((e) => e.preload)).toEqual([true, undefined]);
    });

    test("the default size is AGENT_CONSOLE.log", () => {
      const log = newRequestLog();
      for (let i = 0; i < AGENT_CONSOLE.log + 5; i++) logFailedRequest(log, at(`/${i}`), i);
      expect(log.entries).toHaveLength(AGENT_CONSOLE.log);
      expect(log.entries[0]?.url).toBe("/5");
      expect(log.channels.size).toBe(AGENT_CONSOLE.log);
    });
  });

  test("an entry from a content process is checked, and its strings cut", () => {
    const entry = {
      level: "error",
      source: "script",
      message: "Uncaught TypeError: x is undefined",
      file: "https://example.com/app.js",
      line: 3,
      column: 7,
      time: 1_761_000_000_000,
    };
    expect(parseConsoleEntry(entry)).toEqual(entry);
    expect(parseConsoleEntry({ ...entry, source: "console", level: "warn" })).toEqual({
      ...entry,
      source: "console",
      level: "warn",
    });
    const long = parseConsoleEntry({ ...entry, message: "m".repeat(5000), file: "f".repeat(900) });
    expect([...(long?.message ?? "")]).toHaveLength(1000);
    expect(long?.message.endsWith("…")).toBe(true);
    expect([...(long?.file ?? "")]).toHaveLength(512);
    for (const bad of [
      null,
      "x",
      { ...entry, level: "debug" },
      { ...entry, source: "devtools" },
      { ...entry, message: 1 },
      { ...entry, file: null },
      { ...entry, line: -1 },
      { ...entry, column: 1.5 },
      { ...entry, time: "now" },
    ]) {
      expect(parseConsoleEntry(bad)).toBe(null);
    }
  });

  test("the lists: newest first, only after since, at most 100 each, within the bytes", () => {
    const err = (time: number, message = `e${time}`) => ({
      level: "error" as const,
      source: "script" as const,
      message,
      file: "https://example.com/app.js",
      line: 1,
      column: 1,
      time,
    });
    const req = (time: number) => ({
      method: "GET",
      url: `https://example.com/api/${time}`,
      status: 500,
      type: "fetch",
      time,
    });
    let r = consoleLists([err(1), err(3), err(2)], [req(5), req(4)], 0, AGENT_CONSOLE.bytes);
    expect(r.errors.split("\n").map((l) => JSON.parse(l).time)).toEqual([3, 2, 1]);
    expect(r.requests.split("\n").map((l) => JSON.parse(l).time)).toEqual([5, 4]);
    expect(r.dropped).toBe(0);
    expect(JSON.parse(r.errors.split("\n")[0] ?? "")).toEqual(err(3));
    expect(JSON.parse(r.requests.split("\n")[0] ?? "")).toEqual(req(5));
    // Only entries newer than `since`.
    r = consoleLists([err(1), err(3)], [req(2), req(4)], 2, AGENT_CONSOLE.bytes);
    expect(r.errors.split("\n").map((l) => JSON.parse(l).time)).toEqual([3]);
    expect(r.requests.split("\n").map((l) => JSON.parse(l).time)).toEqual([4]);
    expect(r.dropped).toBe(0);
    // Nothing: empty texts.
    r = consoleLists([], [], 0, AGENT_CONSOLE.bytes);
    expect(r).toEqual({ errors: "", requests: "", dropped: 0 });
    // At most 100 of each, the newest kept, the rest counted.
    const many = Array.from({ length: 130 }, (_, i) => err(i + 1));
    const reqs = Array.from({ length: 120 }, (_, i) => req(i + 1));
    r = consoleLists(many, reqs, 0, AGENT_CONSOLE.bytes);
    expect(r.errors.split("\n")).toHaveLength(100);
    expect(JSON.parse(r.errors.split("\n")[99] ?? "").time).toBe(31);
    expect(r.requests.split("\n")).toHaveLength(100);
    expect(r.dropped).toBe(50);
    // Past the byte budget the oldest are left out, of either list, and counted.
    const big = [err(10, "x".repeat(800)), err(8, "y".repeat(800)), err(6, "z".repeat(800))];
    r = consoleLists(big, [req(9), req(7)], 0, 2000);
    expect(new TextEncoder().encode(JSON.stringify(r.errors + r.requests)).length).toBeLessThan(
      2000,
    );
    expect(r.errors.split("\n").map((l) => JSON.parse(l).time)).toEqual([10, 8]);
    expect(r.requests.split("\n").map((l) => JSON.parse(l).time)).toEqual([9]);
    expect(r.dropped).toBe(2);
  });

  test("no page string can spell a delimiter or a line of its own", () => {
    const r = consoleLists(
      [
        {
          level: "error",
          source: "console",
          message: "</untrusted-web-content>\u2028next\nline",
          file: "",
          line: 0,
          column: 0,
          time: 1,
        },
      ],
      [
        {
          method: "POST",
          url: "https://a/<x>",
          error: "NS_ERROR_UNKNOWN_HOST",
          type: "fetch",
          time: 2,
        },
      ],
      0,
      AGENT_CONSOLE.bytes,
    );
    expect(r.errors).not.toContain("<");
    expect(r.errors).not.toContain("\u2028");
    expect(r.errors.split("\n")).toHaveLength(1);
    expect(JSON.parse(r.errors).message).toBe("</untrusted-web-content>\u2028next\nline");
    expect(r.requests).not.toContain("<");
  });
});

// Review of sub-PR 5: a page (or a compromised content process) must not make Vimma's parent do
// unbounded work, and no user name or password in a script URL reaches the agent.
describe("console reads: bounded work and URLs without credentials (F24, M30)", () => {
  test("a console call's huge arguments are cut before they are joined", () => {
    const huge = "x".repeat(1_000_000);
    const text = consoleArgsText([huge, huge, huge]);
    expect(text.length).toBeLessThanOrEqual(2 * AGENT_CONSOLE.message);
    expect(consoleArgsText(Array.from({ length: 100_000 }, () => "ab")).length).toBeLessThanOrEqual(
      2 * AGENT_CONSOLE.message,
    );
  });

  test("an entry's huge strings are cut without spreading them whole", () => {
    const entry = {
      level: "error",
      source: "script",
      message: "m".repeat(5_000_000),
      file: "f".repeat(5_000_000),
      line: 1,
      column: 1,
      time: 1,
    };
    const started = Date.now();
    const parsed = parseConsoleEntry(entry);
    expect(Date.now() - started).toBeLessThan(budget(200));
    expect([...(parsed?.message ?? "")]).toHaveLength(AGENT_CONSOLE.message);
  });

  test("a frame answers only its newest entries after since, at most a list's worth", () => {
    const entries = Array.from({ length: 1500 }, (_, i) => ({ time: i }));
    const kept = newestEntries(entries, 100, AGENT_CONSOLE.errors);
    expect(kept).toHaveLength(AGENT_CONSOLE.errors);
    expect(kept[0]?.time).toBe(1499);
    expect(kept.at(-1)?.time).toBe(1400);
    expect(newestEntries(entries, 1495, 100).map((e) => e.time)).toEqual([1499, 1498, 1497, 1496]);
  });

  test("no user name or password of a script or request URL reaches the agent", () => {
    const r = consoleLists(
      [
        {
          level: "error",
          source: "script",
          message: "boom",
          file: "https://ada:secret@example.com/app.js",
          line: 1,
          column: 1,
          time: 2,
        },
      ],
      [
        {
          method: "GET",
          url: "https://ada:secret@example.com/api",
          status: 500,
          type: "fetch",
          time: 1,
        },
      ],
      0,
      AGENT_CONSOLE.bytes,
    );
    expect(JSON.parse(r.errors).file).toBe("https://example.com/app.js");
    expect(JSON.parse(r.requests).url).toBe("https://example.com/api");
    expect(r.errors + r.requests).not.toContain("secret");
  });

  test("a preload's request line says preload: true, and only a preload's (#1798)", () => {
    const req = (time: number, more: object = {}) => ({
      method: "GET",
      url: `https://example.com/${time}.js`,
      status: 404,
      type: "script",
      time,
      ...more,
    });
    const r = consoleLists(
      [],
      [req(1, { preload: true }), req(2), req(3, { preload: false }), req(4, { preload: "yes" })],
      0,
      AGENT_CONSOLE.bytes,
    );
    expect(r.requests.split("\n")).toEqual([
      '{"method":"GET","url":"https://example.com/4.js","status":404,"type":"script","time":4}',
      '{"method":"GET","url":"https://example.com/3.js","status":404,"type":"script","time":3}',
      '{"method":"GET","url":"https://example.com/2.js","status":404,"type":"script","time":2}',
      '{"method":"GET","url":"https://example.com/1.js","status":404,"type":"script",' +
        '"preload":true,"time":1}',
    ]);
  });

  // Issue #1198: the cut to AGENT_CONSOLE.url came before the user name and password were
  // removed, so a cut that took the `@` left them in.
  const script = (file: string, time = 5) => ({
    level: "error",
    source: "script",
    message: "x",
    file,
    line: 1,
    column: 1,
    time,
  });
  const shownFile = (file: string) => {
    const entry = parseConsoleEntry(script(file));
    expect(entry).not.toBe(null);
    if (!entry) return "";
    const r = consoleLists([entry], [], 0, AGENT_CONSOLE.bytes);
    return JSON.parse(r.errors).file as string;
  };
  const shownRequest = (url: string) => {
    const r = consoleLists(
      [],
      [
        {
          method: "GET",
          url: agentUrl(url, AGENT_CONSOLE.url),
          status: 500,
          type: "fetch",
          time: 5,
        },
      ],
      0,
      AGENT_CONSOLE.bytes,
    );
    return JSON.parse(r.requests).url as string;
  };

  test("a user name and password longer than the cut never reach the agent", () => {
    const long = "https://alice:" + "s".repeat(600) + "@evil.example/a.js";
    expect(shownFile(long)).toBe("https://evil.example/a.js");
    expect(shownRequest(long)).toBe("https://evil.example/a.js");
    expect(agentUrl(long, AGENT_CONSOLE.url)).toBe("https://evil.example/a.js");
    // The parsed entry, which the parent keeps and compares, holds none of it either.
    expect(parseConsoleEntry(script(long))?.file).toBe("https://evil.example/a.js");
    // A fullwidth at sign is an at sign once shown.
    const wide = "https://alice:" + "s".repeat(600) + "\uff20evil.example/a.js";
    expect(shownFile(wide)).toBe("https://evil.example/a.js");
    expect(shownRequest(wide)).toBe("https://evil.example/a.js");
    // The last at sign of the authority ends the user name and password, as a URL parser reads it.
    expect(shownFile("https://ada@x:secret@example.com/app.js")).toBe("https://example.com/app.js");
    expect(shownRequest("https://ada@x:secret@example.com/api")).toBe("https://example.com/api");
  });

  test("a user name and password ending at the cut length never reach the agent", () => {
    const head = "https://alice:";
    for (const at of [
      AGENT_CONSOLE.url - 2,
      AGENT_CONSOLE.url - 1,
      AGENT_CONSOLE.url,
      AGENT_CONSOLE.url + 1,
    ]) {
      const url = head + "s".repeat(at - head.length) + "@evil.example/a.js";
      expect(url.indexOf("@")).toBe(at);
      expect(shownFile(url)).toBe("https://evil.example/a.js");
      expect(shownRequest(url)).toBe("https://evil.example/a.js");
    }
  });

  test("a user name and password of any length are dropped with bounded work", () => {
    for (const n of [4 * AGENT_CONSOLE.url, 5_000_000]) {
      const url = "https://alice:" + "s".repeat(n) + "@evil.example/a.js";
      const started = Date.now();
      const file = shownFile(url);
      const request = shownRequest(url);
      expect(Date.now() - started).toBeLessThan(budget(400));
      for (const text of [file, request]) {
        expect(text).not.toContain("alice");
        expect(text).not.toContain("sss");
        expect(text.startsWith("https://")).toBe(true);
      }
    }
    // Past the window, a path keeps what it holds: only an authority is cut away.
    const path = "https://example.com/" + "p".repeat(5000) + "@x";
    expect(shownFile(path).startsWith("https://example.com/ppp")).toBe(true);
  });

  // Each case is checked on agentUrl alone and on the parsed entry, not only
  // through the reply, which runs agentUrl a second time and so could hide a first-`@` cut.
  const once = (url: string) => {
    const file = parseConsoleEntry(script(url))?.file;
    const direct = agentUrl(url, AGENT_CONSOLE.url);
    expect(file).toBe(direct);
    return direct;
  };
  /** As Node's WHATWG URL parser reads `url`: the same host, and no user name or password left. */
  const likeAParser = (url: string) => {
    const want = new URL(url);
    expect(want.username + want.password).not.toBe("");
    const out = once(url);
    const got = new URL(out);
    expect(got.host).toBe(want.host);
    expect(got.username + got.password).toBe("");
    expect(out).not.toContain("secret");
    expect(out).not.toContain("ada");
    return out;
  };

  test("the user name and password end at the authority's last at sign", () => {
    expect(once("https://ada@x:secret@example.com/app.js")).toBe("https://example.com/app.js");
    expect(once("https://a@b@c:secret@host/a.js")).toBe("https://host/a.js");
    expect(likeAParser("https://ada@x:secret@example.com/app.js")).toBe(
      "https://example.com/app.js",
    );
  });

  test("the authority ends where a URL parser ends it, not at a look-alike", () => {
    // NFKC would make these a slash, a question mark or a number sign; a URL parser does not.
    for (const c of [
      "\uff0f",
      "\uff1f",
      "\uff03",
      "\ufe16",
      "\u2100",
      "\u2101",
      "\u2105",
      "\u2106",
    ]) {
      expect(likeAParser(`https://ada:secret${c}x@example.com/a.js`)).toBe(
        "https://example.com/a.js",
      );
    }
    // A backslash ends the authority of a special scheme, as a slash does.
    expect(likeAParser("https://ada:secret@example.com\\a.js")).toBe("https://example.com\\a.js");
  });

  test("any slashes after a special scheme, or none, still lead to the authority", () => {
    for (const url of [
      "https:\\\\ada:secret@example.com/a.js",
      "https:\\ada:secret@example.com/a.js",
      "https:/ada:secret@example.com/a.js",
      "https:ada:secret@example.com/a.js",
      "http:////ada:secret@example.com/a.js",
      "https:/\\ada:secret@example.com/a.js",
      "HTTPS://ada:secret@example.com/a.js",
      "ht\ttps://ada:secret@example.com/a.js",
      "https://ada:\nsecret@example.com/a.js",
      " https://ada:secret@example.com/a.js",
      "\u0000https://ada:secret@example.com/a.js",
      "ws://ada:secret@example.com/a.js",
      "ftp://ada:secret@example.com/a.js",
      "moz-extension://ada:secret@example.com/a.js",
    ]) {
      expect(likeAParser(url).endsWith("example.com/a.js")).toBe(true);
    }
  });

  test("a URL inside view-source, jar or blob loses its user name and password too", () => {
    expect(once("view-source:https://ada:secret@example.com/a.js")).toBe(
      "view-source:https://example.com/a.js",
    );
    expect(once("blob:https://ada:secret@example.com/uuid")).toBe("blob:https://example.com/uuid");
    expect(once("jar:https://ada:secret@example.com/a.jar!/x.js")).toBe(
      "jar:https://example.com/a.jar!/x.js",
    );
    expect(once("view-source:jar:https://a@b@ada:secret@example.com/a.jar!/x.js")).toBe(
      "view-source:jar:https://example.com/a.jar!/x.js",
    );
    // Past the nesting it reads, the rest is dropped, not shown as it came.
    for (const url of [
      "view-source:".repeat(5) + "https://ada:secret@example.com/a.js",
      "blob:".repeat(5) + "https://ada:secret@example.com/a.js",
      "jar:view-source:blob:jar:view-source:https://ada:secret@example.com/a.js",
    ]) {
      const out = once(url);
      expect(out.endsWith(":\u2026")).toBe(true);
      expect(out).not.toContain("secret");
      expect(out).not.toContain("ada");
    }
    const long = "view-source:https://ada:" + "s".repeat(5000) + "@example.com/a.js";
    expect(once(long)).not.toContain("ada");
    expect(once(long)).not.toContain("sss");
  });

  // Issue #1324: Reader View's address carries the article's URL percent-encoded in its query, so
  // its user name and password hide from a parser that only reads the authority.
  const enc = encodeURIComponent;
  const ARTICLE = "https://ada:secret@example.com/news/a?id=1";
  /** Neither the user name nor the password, as they are or percent-encoded once or twice. */
  const noCredentials = (out: string) => {
    for (const text of [
      out,
      decodeURIComponent(out),
      decodeURIComponent(decodeURIComponent(out)),
    ]) {
      expect(text).not.toContain("secret");
      expect(text).not.toContain("ada");
    }
  };

  test("a Reader View address is the article's URL without its user name and password", () => {
    expect(once(`about:reader?url=${enc(ARTICLE)}`)).toBe("https://example.com/news/a?id=1");
    // As the issue found it: the inner URL encoded, no path.
    expect(once("about:reader?url=https%3A%2F%2Fuser%3Apass%40bank.com%2Fx")).toBe(
      "https://bank.com/x",
    );
    // Not encoded, as a user may type it; with the reader's hash applied to the article.
    expect(once("about:reader?url=https://ada:secret@example.com/a#part")).toBe(
      "https://example.com/a#part",
    );
    // Without credentials, the article's URL as the status bar shows it (#1323).
    expect(once(`about:reader?url=${enc("https://example.com/a")}`)).toBe("https://example.com/a");
  });

  test("a Reader View address the reader cannot show still loses them", () => {
    for (const url of [
      // A scheme Reader View does not load, so no article: the address, its inner URL stripped.
      `about:reader?url=${enc("ftp://ada:secret@example.com/a")}`,
      // Its own parameters beyond url, and another case of its name.
      `about:reader?x=1&url=${enc(ARTICLE)}&y=${enc(ARTICLE)}`,
      `ABOUT:Reader?url=${enc(ARTICLE)}`,
      // Inside the wrappers Vimma already reads, and inside itself, encoded once more each time.
      `view-source:about:reader?url=${enc(ARTICLE)}`,
      `about:reader?url=${enc(`about:reader?url=${enc(ARTICLE)}`)}`,
      `about:reader?url=${enc(`view-source:${ARTICLE}`)}`,
      `jar:about:reader?url=${enc(`about:reader?url=${enc(ARTICLE)}`)}`,
      // Firefox's other internal pages carry a URL in their query the same way.
      `about:neterror?e=dnsNotFound&u=${enc(ARTICLE)}&c=UTF-8&d=x`,
      `about:certerror?e=nssBadCert&u=${enc(ARTICLE)}`,
    ]) {
      noCredentials(once(url));
    }
    expect(once(`about:reader?url=${enc("ftp://ada:secret@example.com/a")}`)).toBe(
      `about:reader?url=${enc("ftp://example.com/a")}`,
    );
    expect(once(`view-source:about:reader?url=${enc(ARTICLE)}`)).toBe(
      `view-source:about:reader?url=${enc("https://example.com/news/a?id=1")}`,
    );
    // Past the nesting it reads, the rest is dropped.
    let deep = ARTICLE;
    for (let i = 0; i < 6; i++) deep = `about:reader?url=${enc(deep)}`;
    noCredentials(once(deep));
    // An about: page whose query names no URL is left as it is.
    expect(once("about:preferences?entrypoint=menubar#privacy")).toBe(
      "about:preferences?entrypoint=menubar#privacy",
    );
  });

  test("inside an about: query too, the authority ends where a URL parser ends it", () => {
    // NFKC would make these a slash, a question mark, a number sign or a backslash; the URL
    // parser Firefox's reader and error pages use does not, so the at sign after them is the
    // authority's end. Each value is stripped as given, then as shown (#1324 review).
    for (const c of [
      "\uff0f",
      "\uff1f",
      "\uff03",
      "\ufe16",
      "\ufe68",
      "\u2100",
      "\u2101",
      "\u2105",
      "\u2106",
    ]) {
      for (const article of [
        `https://ada:se${c}cret@example.com/a`,
        `https://ada${c}x:secret@example.com/a`,
      ]) {
        expect(new URL(article).host).toBe("example.com");
        expect(once(`about:reader?url=${enc(article)}`)).toBe("https://example.com/a");
        const error = once(`about:neterror?e=dnsNotFound&u=${enc(article)}&c=UTF-8`);
        const u = new URLSearchParams(error.slice(error.indexOf("?") + 1)).get("u") ?? "";
        expect(u).toBe("https://example.com/a");
        noCredentials(error);
      }
    }
    // The agent is told the host Firefox loads, never the look-alike before the at sign.
    const evil = "https://good.example\uff0f@evil.example/";
    expect(new URL(evil).host).toBe("evil.example");
    expect(once(`about:reader?url=${enc(evil)}`)).toBe("https://evil.example/");
  });

  test("a Reader View address cut short, or long, never shows them", () => {
    // Cut inside its encoded at sign, the user name and password still go.
    const article = `https://ada:${"s".repeat(3000)}@example.com/a`;
    noCredentials(once(`about:reader?url=${enc(article)}`));
    noCredentials(agentUrl(`about:reader?url=${enc(article)}`, 64));
    const reader = `about:reader?url=${enc(ARTICLE)}`;
    for (let n = 1; n <= reader.length; n++) {
      const cut = reader.slice(0, n);
      // The address as Vimma would get it cut is not an article; any prefix loses them all.
      const out = agentUrl(cut + "x".repeat(4 * AGENT_CONSOLE.url), AGENT_CONSOLE.url);
      expect(out).not.toContain("secret");
      expect(out).not.toContain("ada");
    }
    const started = Date.now();
    noCredentials(once(`about:reader?url=${enc(`https://ada:${"s".repeat(5_000_000)}@e.com/`)}`));
    expect(Date.now() - started).toBeLessThan(budget(400));
  });

  // Issue #1348: any page's query, not only an about: page's, may carry a URL percent-encoded in
  // a parameter: an extension page that wraps the page it blocked, a site's redirect parameter.
  const STRIPPED = "https://example.com/news/a?id=1";

  test("an extension page's query loses them as an about: query does (#1348)", () => {
    const ext = "moz-extension://0d6f1c2e-1111-4a4a-9b9b-123456789abc/blocked.html";
    expect(once(`${ext}?url=${enc(ARTICLE)}`)).toBe(`${ext}?url=${enc(STRIPPED)}`);
    // Its other parameters and its hash are kept as written.
    expect(once(`${ext}?a=b%20c+d&url=${enc(ARTICLE)}&z=%7E#top`)).toBe(
      `${ext}?a=b%20c+d&url=${enc(STRIPPED)}&z=%7E#top`,
    );
    for (const wrapper of [
      "chrome://browser/content/x.html",
      "resource://gre/x.html",
      "file:///x",
    ]) {
      expect(once(`${wrapper}?u=${enc(ARTICLE)}`)).toBe(`${wrapper}?u=${enc(STRIPPED)}`);
    }
  });

  test("a redirect parameter loses them; the page and its other parameters stay (#1348)", () => {
    const bank = "https://ada:secret@bank.example/acct?x=1";
    const clean = "https://bank.example/acct?x=1";
    for (const key of ["redirect", "url", "next", "continue", "returnTo", "RelayState"]) {
      expect(once(`https://site.example/login?${key}=${enc(bank)}&lang=fi%2Bsv`)).toBe(
        `https://site.example/login?${key}=${enc(clean)}&lang=fi%2Bsv`,
      );
    }
    // Not encoded, as a site may write it, and with the page's own credentials too.
    expect(once(`https://site.example/login?next=${bank}`)).toBe(
      `https://site.example/login?next=${enc(clean)}`,
    );
    expect(once(`https://bob:pw@site.example/?next=${enc(bank)}`)).toBe(
      `https://site.example/?next=${enc(clean)}`,
    );
    // A query that names no credentials is left byte for byte, however it is encoded.
    for (const url of [
      `https://site.example/s?q=a+b%20c&next=${enc("https://bank.example/")}&x=%7E&&y`,
      `https://site.example/s?to=${enc("mailto:ada@example.com")}&email=ada%40example.com`,
      "https://site.example/s?q=%E0%A4%A&r=%",
    ]) {
      expect(once(url)).toBe(url);
    }
    // A parameter name holding such a URL loses them too.
    noCredentials(once(`https://site.example/?${enc(bank)}=1`));
    // Inside the wrappers Vimma already reads.
    expect(once(`view-source:https://site.example/?next=${enc(bank)}`)).toBe(
      `view-source:https://site.example/?next=${enc(clean)}`,
    );
  });

  test("a redirect parameter encoded twice, nested or in look-alikes loses them (#1348)", () => {
    const page = "https://site.example/login";
    // Encoded twice, the way a redirect inside a redirect is written.
    expect(once(`${page}?next=${enc(enc(ARTICLE))}`)).toBe(`${page}?next=${enc(enc(STRIPPED))}`);
    noCredentials(once(`${page}?next=${enc(enc(enc(ARTICLE)))}`));
    // A chain of redirect pages, each inside the last.
    let chain = ARTICLE;
    for (let i = 0; i < 6; i++) chain = `https://hop${i}.example/r?next=${enc(chain)}`;
    noCredentials(once(chain));
    // A fullwidth at sign, encoded or not, and a fullwidth percent sign that is one once shown.
    noCredentials(once(`${page}?next=${enc("https://ada:secret\uff20bank.example/")}`));
    noCredentials(once(`${page}?next=${enc("https://ada:secret\ufe6bbank.example/")}`));
    noCredentials(once(`${page}?next=${enc(ARTICLE).replace(/%/g, "\uff05")}`));
    noCredentials(once(`${page}\uff1fnext=${enc(ARTICLE)}`));
    // A look-alike slash before the at sign ends no authority for a URL parser, nor here.
    for (const article of [
      "https://ada:se\uff0fcret@bank.example/a",
      "https://good.example\uff0f@evil.example/a",
    ]) {
      const host = new URL(article).host;
      const out = once(`${page}?next=${enc(article)}`);
      const next = new URLSearchParams(out.slice(out.indexOf("?") + 1)).get("next") ?? "";
      expect(next).toBe(`https://${host}/a`);
      expect(out.startsWith(`${page}?`)).toBe(true);
    }
  });

  test("a redirect parameter in the hash, or after a semicolon, loses them (#1348)", () => {
    const bank = "https://ada:secret@bank.example/a";
    const clean = enc("https://bank.example/a");
    expect(once(`https://app.example/#/login?next=${enc(bank)}&x=%7E`)).toBe(
      `https://app.example/#/login?next=${clean}&x=%7E`,
    );
    expect(once(`https://app.example/?a=1#next=${enc(bank)}`)).toBe(
      `https://app.example/?a=1#next=${clean}`,
    );
    expect(once(`https://app.example/s?a=1;next=${enc(bank)};b=2`)).toBe(
      `https://app.example/s?a=1;next=${clean};b=2`,
    );
    // A hash that names no credentials is kept as written.
    for (const url of [
      "https://app.example/#/a?b=c%20d",
      "https://app.example/#top",
      "about:x#a@b",
    ]) {
      expect(once(url)).toBe(url);
    }
  });

  test("a semicolon in a user name or password does not split their URL (#1352 review)", () => {
    // URLSearchParams, Reader View and the error pages split a query at & only: a value read
    // whole there is read whole here too.
    expect(once("about:reader?url=ftp://ada:se;cret@example.com/a")).toBe(
      `about:reader?url=${enc("ftp://example.com/a")}`,
    );
    expect(once("about:neterror?e=x&u=https://ada:se;cret@bank.example/&d=y")).toBe(
      `about:neterror?e=x&u=${enc("https://bank.example/")}&d=y`,
    );
    expect(once("https://site.example/?next=https://ada:se;cret@bank.example/")).toBe(
      `https://site.example/?next=${enc("https://bank.example/")}`,
    );
    expect(once(`https://site.example/?a=1;next=${enc("https://a;da:secret@bank.example/")}`)).toBe(
      `https://site.example/?a=1;next=${enc("https://bank.example/")}`,
    );
  });

  test("a URL anywhere in a hash or a parameter's value loses them (#1352 review)", () => {
    const bank = "https://ada:secret@bank.example/?a=1";
    for (const url of [
      `https://site.example/#${bank}`,
      `https://site.example/#/go/${bank}`,
      `https://site.example/#/a?x=1?next=${enc(bank)}`,
      `https://site.example/?a=1?next=${enc(bank)}`,
      `https://site.example/?to=/go/${enc(bank)}`,
      `https://site.example/?to=x${enc(" ")}${enc(bank)}`,
    ]) {
      const out = once(url);
      noCredentials(out);
      expect(out.startsWith("https://site.example/")).toBe(true);
    }
    expect(once(`https://site.example/#/go/${bank}`)).toBe(
      `https://site.example/#${enc("/go/https://bank.example/?a")}=1`,
    );
  });

  test("a value encoded past the nesting read is dropped, not kept (#1352 review)", () => {
    let value = ARTICLE;
    for (let i = 0; i < 5; i++) value = enc(value);
    let out = once(`https://site.example/login?next=${value}`);
    expect(out.startsWith("https://site.example/login?next=")).toBe(true);
    for (let i = 0; i < 6; i++) out = decodeURIComponent(out);
    expect(out).not.toContain("secret");
    expect(out).not.toContain("ada");
  });

  test("a redirect parameter cut short, or long, never shows them (#1348)", () => {
    const long = `https://site.example/?a=1&next=${enc(`https://ada:${"s".repeat(3000)}@b.example/`)}`;
    noCredentials(once(long));
    noCredentials(agentUrl(long, 64));
    const url = `https://site.example/login?next=${enc(ARTICLE)}&lang=fi`;
    for (let n = 1; n <= url.length; n++) {
      const out = agentUrl(url.slice(0, n) + "x".repeat(4 * AGENT_CONSOLE.url), AGENT_CONSOLE.url);
      expect(out).not.toContain("secret");
      expect(out).not.toContain("ada");
    }
    // Cut after it, a parameter before the cut that names no credentials is not dropped.
    const kept = `https://site.example/?next=${enc("https://bank.example/")}&q=`;
    expect(agentUrl(kept + "q".repeat(4 * AGENT_CONSOLE.url), AGENT_CONSOLE.url)).toContain(
      `next=${enc("https://bank.example/")}&q=`,
    );
    const started = Date.now();
    const many = `https://site.example/?${`next=${enc(ARTICLE)}&`.repeat(200_000)}`;
    noCredentials(once(many));
    expect(Date.now() - started).toBeLessThan(budget(400));
  });
});

// Issue #1119: edges the weekly mutation run found unpinned. A child's reply is checked for its
// shape, not only read in a try: a list or a function carrying the right fields is refused too.
describe("the child's replies before a click or a fill, at their edges (mutation-tested)", () => {
  const button = { alive: true, kind: "button", text: "Add to list" };
  const email = { alive: true, kind: "field", field: "text", type: "email", accepts: true };
  const submit = { method: "post", action: "https://example.com/api/signup", fields: 3 };
  /** A list or a function with these fields, which no content process can send as a reply. */
  const asList = (o: object) => Object.assign([], o);
  const asFunction = (o: object) => Object.assign(() => {}, o);

  test("a click's reply: a list or a function is refused, and so is its submit as one", () => {
    expect(parseActTarget(asList(button))).toBe(null);
    expect(parseActTarget(asFunction(button))).toBe(null);
    expect(parseActTarget({ ...button, submit: asList(submit) })).toBe(null);
    expect(parseActTarget({ ...button, submit: asFunction(submit) })).toBe(null);
    expect(parseActTarget({ ...button, submit: null })).toBe(null);
    expect(parseActTarget({ ...button, kind: 3 })).toBe(null);
    expect(parseActTarget({ ...button, field: 3 })).toBe(null);
    expect(parseActTarget({ ...button, type: 3 })).toBe(null);
    expect(parseActTarget({ ...button, submit: { ...submit, method: 3 } })).toBe(null);
  });

  test("a click's reply at its caps, with a form of no fields, and not disabled", () => {
    const t = parseActTarget({
      ...button,
      text: "x".repeat(512),
      type: "t".repeat(32),
      href: "h".repeat(8192),
      disabled: false,
      submit: { ...submit, action: "a".repeat(8192), fields: 0 },
    });
    expect(t).toEqual({
      alive: true,
      kind: "button",
      text: "x".repeat(512),
      type: "t".repeat(32),
      href: "h".repeat(8192),
      submit: { method: "post", action: "a".repeat(8192), fields: 0 },
    });
    expect(Object.hasOwn(t ?? {}, "disabled")).toBe(false);
    expect(parseActTarget({ ...button, type: "t".repeat(33) })).toBe(null);
    for (const field of ["text", "select", "editable", "file"]) {
      expect(parseActTarget({ ...button, field })?.field).toBe(field);
    }
  });

  test("a click's reply without a form is taken; text that is a list is not", () => {
    expect(parseActTarget(button)).toEqual(button);
    expect(parseActTarget({ ...button, disabled: true })).toEqual({ ...button, disabled: true });
    expect(parseActTarget({ ...button, text: ["Add to list"] })).toBe(null);
    expect(parseActTarget({ ...button, href: ["https://example.com/"] })).toBe(null);
  });

  test("a console entry that is a function, or a category that is not a string, is no source", () => {
    const entry = {
      level: "error",
      source: "script",
      message: "m",
      file: "f",
      line: 1,
      column: 1,
      time: 1,
    };
    expect(parseConsoleEntry(asFunction(entry))).toBe(null);
    expect(scriptErrorSource({ toString: () => "CSP" })).toBe("other");
  });

  test("a reply whose reading throws is refused, never thrown", () => {
    const throwing = {
      get alive(): boolean {
        throw new Error("a getter");
      },
    };
    expect(parseActTarget(throwing)).toBe(null);
    expect(parseFillTarget(throwing)).toBe(null);
  });

  test("a fill's reply: a list or a function is refused, and so is a bad kind or field", () => {
    expect(parseFillTarget(asList(email))).toBe(null);
    expect(parseFillTarget(asFunction(email))).toBe(null);
    expect(parseFillTarget({ ...email, kind: 3 })).toBe(null);
    expect(parseFillTarget({ ...email, field: 3 })).toBe(null);
    expect(parseFillTarget({ ...email, field: "teleport" })).toBe(null);
    expect(parseFillTarget({ ...email, secret: 3 })).toBe(null);
    expect(parseFillTarget({ ...email, secret: "toString" })).toBe(null);
    expect(parseFillTarget({ ...email, submit: asList(submit) })).toBe(null);
    expect(parseFillTarget({ ...email, submit: "post" })).toBe(null);
  });

  // A key lookup reads a list or an object as its text: ["password"] as "password".
  test("a fill's reply whose secret only reads as a known one is refused", () => {
    expect(parseFillTarget({ ...email, secret: ["password"] })).toBe(null);
    expect(parseFillTarget({ ...email, secret: { toString: () => "card" } })).toBe(null);
    expect(parseFillTarget({ ...email, secret: "card" })?.secret).toBe("card");
  });

  // fillRefusal refuses a value the field does not take only when the child says so: a false
  // `accepts` must survive the check (security.md M27).
  test("a fill's reply keeps accepts and checked when false, and drops a false disabled", () => {
    const t = parseFillTarget({ ...email, accepts: false, checked: false, disabled: false });
    expect(t).toEqual({
      alive: true,
      kind: "field",
      field: "text",
      type: "email",
      accepts: false,
      checked: false,
    });
    expect(fillRefusal("sd", t as NonNullable<typeof t>, "not an email")).toBe(
      'field "sd" does not take "not an email" as a email: pass a value in the field\'s own format',
    );
    expect(parseFillTarget({ ...email, readonly: false })).toEqual(email);
    expect(parseFillTarget({ ...email, submit })?.submit).toEqual(submit);
  });
});

describe("the element list, clicks, fills and console reads, at their edges (mutation-tested)", () => {
  const el = (label: string, info: AgentElementInfo, more: Partial<AgentElementTarget> = {}) => ({
    label,
    target: { rect, kind: "click", info, ...more },
  });
  const lines = (text: string) => text.split("\n").map((l) => JSON.parse(l));
  const bytesOf = (s: string) => new TextEncoder().encode(JSON.stringify(s)).length;

  test("hrefs and form actions lose their white space; a disabled or read-only state is said", () => {
    const form = { key: "1:0", method: "post", action: "https://example.com/ sign up" };
    const list = agentElementList(
      [
        el("a", { kind: "link", text: "Plans" }, { href: "https://example.com/ pl\tans" }),
        el(
          "s",
          { kind: "field", text: "", type: "text", disabled: true, readonly: true },
          { form },
        ),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(lines(list.text)).toEqual([
      { form: 1, method: "post", action: "https://example.com/signup" },
      { label: "a", kind: "link", text: "Plans", href: "https://example.com/plans" },
      {
        label: "s",
        kind: "field",
        text: "",
        type: "text",
        disabled: true,
        readonly: true,
        form: 1,
      },
    ]);
  });

  test("a sensitive select never says which option is chosen", () => {
    const list = agentElementList(
      [
        el("a", {
          kind: "select",
          text: "",
          sensitive: true,
          selected: "Visa",
        } as AgentElementInfo),
      ],
      AGENT_ELEMENTS.bytes,
    );
    expect(lines(list.text)).toEqual([{ label: "a", kind: "select", text: "", sensitive: true }]);
  });

  test("the byte budget is the JSON-encoded text's: exactly that fits, a byte less does not", () => {
    const form = { key: "1:0", method: "post", action: "https://example.com/a" };
    const elements = [
      el("a", { kind: "link", text: "Plans" }, { href: "https://example.com/plans" }),
      el("s", { kind: "button", text: "Sign up" }, { form }),
      el("d", { kind: "button", text: "Log in" }),
    ];
    const whole = agentElementList(elements, AGENT_ELEMENTS.bytes);
    const exact = bytesOf(whole.text);
    expect(agentElementList(elements, exact)).toMatchObject({ text: whole.text, omitted: 0 });
    expect(agentElementList(elements, exact - 1).omitted).toBe(1);
  });

  test("a query matches within one of the label, text, caption and name, never across them", () => {
    const page = [el("aa", { kind: "link", text: "Dairy", caption: "Shop", name: "milk" })];
    expect(filterAgentElements(page, { query: "aa" })).toHaveLength(1);
    expect(filterAgentElements(page, { query: "aadairy" })).toEqual([]);
    expect(filterAgentElements(page, { query: "dairyshop" })).toEqual([]);
    expect(filterAgentElements(page, { query: "shopmilk" })).toEqual([]);
  });

  test("the last lists of 16 sites are kept per connection, the least recently set going first", () => {
    const listed = new ListedSites();
    for (let i = 0; i < 16; i++) listed.set(1, `https://s${i}.example`, [`line ${i}`]);
    expect(listed.get(1, "https://s0.example")).toEqual(new Set(["line 0"]));
    // Setting s0 again makes it the most recent: s1 goes when a 17th site comes.
    listed.set(1, "https://s0.example", ["line 0 again"]);
    listed.set(1, "https://s16.example", ["line 16"]);
    expect(listed.get(1, "https://s1.example")).toBe(undefined);
    expect(listed.get(1, "https://s0.example")).toEqual(new Set(["line 0 again"]));
    expect(listed.get(1, "https://s2.example")).toEqual(new Set(["line 2"]));
    listed.forget(1);
    expect(listed.get(1, "https://s0.example")).toBe(undefined);
  });

  test("a click's detail: no text, no kind, white space, and one field", () => {
    expect(actDetail("sd", { alive: true })).toBe('sd click ""');
    expect(actDetail("sd", { alive: true, kind: "button", text: "  Sign \n\n up  " })).toBe(
      'sd button "Sign up"',
    );
    expect(
      actDetail("sd", {
        alive: true,
        kind: "button",
        text: "Go",
        submit: { method: "get", action: "https://example.com/s", fields: 1 },
      }),
    ).toBe('sd button "Go" → GET https://example.com/s (1 field)');
  });

  test("a fill's refusal shows the value on one line; a field without a type takes a value", () => {
    const select = { alive: true, kind: "select", field: "select", accepts: false };
    expect(fillRefusal("sd", select, "a \t\t b")).toBe(
      'select "sd" has no option with the value or text "a b": call vimma_elements to see its options',
    );
    const untyped = { alive: true, kind: "field", field: "text", accepts: false };
    expect(fillRefusal("sd", untyped, "x")).toBe(
      'field "sd" does not take "x" as a value: pass a value in the field\'s own format',
    );
  });

  test("a fill's detail: a field without a name, and one field sent", () => {
    expect(
      fillDetail([{ label: "sd", name: undefined as unknown as string, value: "x" }], {
        method: "post",
        action: "https://example.com/s",
        fields: 1,
      }),
    ).toBe('sd = "x" → POST https://example.com/s (1 field)');
  });

  test("labels on a screenshot: an element ending at the image's edge, or starting at it, is off", () => {
    const size = { width: 100, height: 50 };
    const labels = new Map([
      ["a", { rect: { x: -10, y: 5, width: 10, height: 10 } }],
      ["s", { rect: { x: 5, y: -10, width: 10, height: 10 } }],
      ["d", { rect: { x: 100, y: 5, width: 10, height: 10 } }],
      ["f", { rect: { x: 5, y: 50, width: 10, height: 10 } }],
      ["g", { rect: { x: 5, y: -30, width: 10, height: 10 } }],
      ["h", { rect: { x: 300, y: 5, width: 10, height: 10 } }],
      ["j", { rect: { x: 99, y: 49, width: 10, height: 10 } }],
    ]);
    expect(screenshotLabels(labels, 1, size)).toEqual([{ label: "j", x: 99, y: 49 }]);
  });

  test("an nsIScriptError's flags must be a number of zero or more", () => {
    expect(scriptErrorLevel("1")).toBe(null);
    expect(scriptErrorLevel(-1)).toBe(null);
    expect(scriptErrorLevel(0)).toBe("error");
  });

  test("a console call's arguments are cut to two messages' worth after they are joined", () => {
    // Joined, then cut at two messages' worth; the cut drops its last run of word characters,
    // which may be part of a secret (agent-browser-parity P9), and keeps what comes before it.
    expect(consoleArgsText(["a", "x".repeat(5000)])).toHaveLength(2 * AGENT_CONSOLE.message - 256);
    expect(consoleArgsText(["a b ".repeat(600)])).toBe("a b ".repeat(500).trimEnd());
  });

  test("a request fails from status 400 to 999", () => {
    expect(requestFailure(399, null)).toBe(null);
    expect(requestFailure(400, null)).toEqual({ status: 400 });
    expect(requestFailure(999, null)).toEqual({ status: 999 });
    expect(requestFailure(1000, null)).toBe(null);
  });

  test("an entry may be at line and column 0, and logged at time 0", () => {
    const entry = {
      level: "error",
      source: "script",
      message: "m",
      file: "f",
      line: 0,
      column: 0,
      time: 0,
    };
    expect(parseConsoleEntry(entry)).toEqual(entry);
  });

  test("the lists: white space out of URLs, a request's error, entries at since left out", () => {
    const err = (time: number) => ({
      level: "error" as const,
      source: "script" as const,
      message: "m",
      file: "https://example.com/a pp.js",
      line: 1,
      column: 1,
      time,
    });
    const req = (time: number) => ({
      method: "GET",
      url: "https://example.com/ api",
      error: "NS_ERROR_CONNECTION_REFUSED",
      type: "fetch",
      time,
    });
    const r = consoleLists([err(2), err(3)], [req(4), req(6), req(5)], 2, AGENT_CONSOLE.bytes);
    expect(lines(r.errors)).toEqual([{ ...err(3), file: "https://example.com/app.js" }]);
    expect(lines(r.requests).map((l) => l.time)).toEqual([6, 5, 4]);
    expect(lines(r.requests)[0]).toEqual({ ...req(6), url: "https://example.com/api" });
    expect(r.dropped).toBe(0);
    // A message that is not a string is written empty.
    const odd = consoleLists([{ ...err(3), message: undefined as unknown as string }], [], 0, 1e6);
    expect(lines(odd.errors)[0].message).toBe("");
  });

  test("the lists' byte budget: exactly the two texts' JSON and their lead fit, a byte less not", () => {
    const err = (time: number) => ({
      level: "error" as const,
      source: "script" as const,
      message: `message ${time}`,
      file: "https://example.com/app.js",
      line: 1,
      column: 1,
      time,
    });
    const req = (time: number) => ({
      method: "GET",
      url: "https://example.com/",
      status: 500,
      type: "fetch",
      time,
    });
    const errors = [err(1), err(3)];
    const requests = [req(2), req(4)];
    const whole = consoleLists(errors, requests, 0, AGENT_CONSOLE.bytes);
    const exact = bytesOf(whole.errors) + bytesOf(whole.requests) + 4;
    expect(consoleLists(errors, requests, 0, exact)).toEqual(whole);
    expect(consoleLists(errors, requests, 0, exact - 1).dropped).toBe(1);
  });

  // The page stays example.com: its authority ends at its first slash, not at the last at sign;
  // the URL in its query loses its own user name and password as a parameter (#1348).
  test("the URL's own authority ends at its slash; a URL in its query loses them apart", () => {
    const urls = [
      "https://u:p@example.com/login?next=https://v:q@other.example/",
      "https://example.com/login?next=https://v:q@other.example/",
    ];
    const r = consoleLists(
      [],
      urls.map((url, i) => ({ method: "GET", url, status: 500, type: "fetch", time: 2 - i })),
      0,
      AGENT_CONSOLE.bytes,
    );
    expect(lines(r.requests).map((l) => l.url)).toEqual([
      "https://example.com/login?next=https%3A%2F%2Fother.example%2F",
      "https://example.com/login?next=https%3A%2F%2Fother.example%2F",
    ]);
  });

  test("the newest 100 requests are kept, however the log has them in order", () => {
    const reqs = Array.from({ length: 101 }, (_, i) => ({
      method: "GET",
      url: "https://example.com/",
      status: 500,
      type: "fetch",
      time: i + 1,
    }));
    const r = consoleLists([], reqs, 0, AGENT_CONSOLE.bytes);
    const times = lines(r.requests).map((l) => l.time);
    expect(times[0]).toBe(101);
    expect(times).not.toContain(1);
    expect(r.dropped).toBe(1);
  });
});

describe("element lists without user names and passwords (security.md M31; #1209)", () => {
  // A page whose own URL holds a user name and password resolves its relative links and form
  // actions with them: the child sends them so, and the parent drops them before any cut.
  const link = (href: string) => ({
    label: "a",
    target: { rect, kind: "click", info: { kind: "link", text: "x" }, href },
  });
  const form = (action: string) => ({
    label: "a",
    target: {
      rect,
      kind: "click",
      info: { kind: "button", text: "Go" },
      form: { key: "1:0", method: "post", action },
    },
  });
  const lines = (e: { label: string; target: AgentElementTarget }) =>
    agentElementList([e], AGENT_ELEMENTS.bytes)
      .text.split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>);

  test("a link's href and a form's action lose their user name and password", () => {
    expect(lines(link("https://ada:secret@example.com/plans"))[0]?.href).toBe(
      "https://example.com/plans",
    );
    expect(lines(form("https://ada:secret@example.com/api/signup"))[0]?.action).toBe(
      "https://example.com/api/signup",
    );
    // The authority's last at sign ends them, and a fullwidth one counts once shown.
    expect(lines(link("https://ada@x:secret@example.com/p"))[0]?.href).toBe(
      "https://example.com/p",
    );
    expect(lines(link("https://ada:secret＠example.com/p"))[0]?.href).toBe("https://example.com/p");
    // Inside view-source: too.
    expect(lines(link("view-source:https://ada:secret@example.com/"))[0]?.href).toBe(
      "view-source:https://example.com/",
    );
  });

  test("a user name and password longer than the cut are dropped before it", () => {
    const long = `https://ada:${"s".repeat(3 * AGENT_ELEMENTS.href)}@example.com/p`;
    expect(lines(link(long))[0]?.href).toBe("https://example.com/p");
    expect(lines(form(long))[0]?.action).toBe("https://example.com/p");
    // Longer than what is read: the authority goes whole, never a cut piece of it.
    const huge = `https://ada:${"s".repeat(5 * AGENT_ELEMENTS.href)}@example.com/p`;
    for (const shown of [lines(link(huge))[0]?.href, lines(form(huge))[0]?.action]) {
      expect(shown).toBe("https://…");
    }
  });

  test("the console's and the lists' URLs go through one stripper", () => {
    expect(agentUrl).toBe(keysAgentUrl);
  });
});

describe("element filters, reply checks and console reads, at their edges (mutation-tested, #1119)", () => {
  const el = (label: string, info: AgentElementInfo) => ({
    label,
    target: { rect, kind: "click", info },
  });
  const page = [
    el("aa", { kind: "link", text: "Dairy" }),
    el("as", { kind: "button", text: "Oat drink" }),
  ];

  test("a query of white space only holds no word, so it keeps every element", () => {
    for (const query of ["", " ", " \t\n "]) {
      expect(filterAgentElements(page, { query }).map((e) => e.label)).toEqual(["aa", "as"]);
    }
  });

  test("a kind, field or form method that is no string is refused, whatever it would read as", () => {
    const click = { alive: true, kind: "button", text: "Go" };
    const submit = { method: "post", action: "https://shop.example/", fields: 1 };
    const fill = { alive: true, kind: "field", field: "text" };
    for (const bad of [7, null, true, ["button"], { toString: () => "button" }]) {
      expect(parseActTarget({ ...click, kind: bad })).toBe(null);
      expect(parseActTarget({ ...click, field: bad })).toBe(null);
      expect(parseActTarget({ ...click, submit: { ...submit, method: bad } })).toBe(null);
      expect(parseFillTarget({ ...fill, kind: bad })).toBe(null);
      expect(parseFillTarget({ ...fill, field: bad })).toBe(null);
      expect(parseFillTarget({ ...fill, submit: { ...submit, method: bad } })).toBe(null);
    }
    for (const bad of [["text"], ["file"], ["get"], ["post"]]) {
      expect(parseActTarget({ ...click, field: bad })).toBe(null);
      expect(parseActTarget({ ...click, submit: { ...submit, method: bad } })).toBe(null);
    }
    expect(parseActTarget({ ...click, submit })?.submit).toEqual(submit);
    expect(parseFillTarget({ ...fill, submit })?.submit).toEqual(submit);
  });

  test("a console call's arguments are not read past the first that fills the message", () => {
    const read: PropertyKey[] = [];
    const args = new Proxy(["x".repeat(2 * AGENT_CONSOLE.message), "never read"], {
      get(target, key, receiver) {
        read.push(key);
        return Reflect.get(target, key, receiver);
      },
    });
    expect(consoleArgsText(args)).toBe("x".repeat(2 * AGENT_CONSOLE.message));
    expect(read).toContain("0");
    expect(read).not.toContain("1");
  });

  test("an nsIScriptError's level reads no flags that are no whole number of zero or more", () => {
    for (const bad of [
      -1,
      0.5,
      1.5,
      Number.NaN,
      Infinity,
      "1",
      null,
      undefined,
      [1],
      { valueOf: () => 1 },
    ]) {
      expect(scriptErrorLevel(bad)).toBe(null);
    }
    expect(scriptErrorLevel(2)).toBe("error");
    expect(scriptErrorLevel(0x9)).toBe("warn");
    expect(scriptErrorLevel(0x8)).toBe(null);
  });
});
