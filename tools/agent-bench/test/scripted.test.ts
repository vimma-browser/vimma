import { describe, expect, it } from "vitest";
import { callModel } from "../../../packages/vimma-core/src/agent/agent-providers.ts";
import { SCRIPTED_PROVIDER, scriptedFetch, shopper } from "../scripted.ts";
import type { ScriptRequest } from "../scripted.ts";
import type { Catalog } from "../shop.ts";

const tools = [{ name: "vimma_open", description: "", inputSchema: { type: "object" } }];

/** One model turn through vimma-core's own adapter, as the loop makes it. */
const turn = (fetch: any, messages: any[]) =>
  callModel(SCRIPTED_PROVIDER, { fetch, key: "", system: "sys", tools, messages });

describe("scriptedFetch", () => {
  it("answers an OpenAI-compatible request with the script's tool calls", async () => {
    const fetch = scriptedFetch(() => ({ calls: [{ name: "vimma_open", args: { url: "x" } }] }));
    const reply = await turn(fetch, [{ role: "user", text: "go" }]);
    expect(reply.message.toolCalls).toEqual([
      { id: "call_1_1", name: "vimma_open", args: { url: "x" } },
    ]);
  });

  it("answers with text and no tool calls, which ends the turn", async () => {
    const fetch = scriptedFetch(() => ({ text: "done" }));
    const reply = await turn(fetch, [{ role: "user", text: "go" }]);
    expect(reply.message.text).toBe("done");
    expect(reply.message.toolCalls).toEqual([]);
  });

  it("reports usage counted from the request and reply, the same on every run", async () => {
    const fetch = scriptedFetch(() => ({ text: "done" }));
    const a = await turn(fetch, [{ role: "user", text: "go" }]);
    const b = await turn(fetch, [{ role: "user", text: "go" }]);
    expect(a.usage.estimated).toBe(false);
    expect(a.usage.input).toBeGreaterThan(0);
    expect(a.usage).toEqual(b.usage);
  });

  it("hands the script the request's messages", async () => {
    let seen: any[] = [];
    const fetch = scriptedFetch((req) => {
      seen = req.messages;
      return { text: "ok" };
    });
    await turn(fetch, [{ role: "user", text: "buy milk" }]);
    expect(seen.at(-1)).toEqual({ role: "user", content: "buy milk" });
  });

  it("makes no network request: it refuses any URL but its own", async () => {
    const fetch = scriptedFetch(() => ({ text: "ok" }));
    await expect(fetch("https://api.example.com/v1/chat/completions", {})).rejects.toThrow(
      /scripted/,
    );
  });
});

/** A tool message as the OpenAI-compatible adapter sends it. */
const toolMsg = (text: string) => ({
  role: "tool",
  tool_call_id: "c",
  content: text,
});

const ELEMENTS = [
  '{"label":"a","kind":"link","text":"Basket (0)"}',
  '{"label":"s","kind":"field","text":"","caption":"Quantity","value":"1"}',
  '{"label":"d","kind":"button","text":"Add to basket"}',
].join("\n");

const LISTING = [
  '{"label":"a","kind":"link","text":"Basket (0)"}',
  '{"label":"d","kind":"button","text":"Add Milk (Valio, 1 l) to basket"}',
  '{"label":"f","kind":"button","text":"Add Milk (Pirkka, 1 l) to basket"}',
].join("\n");

const CHECKOUT = [
  '{"label":"a","kind":"link","text":"Basket (2)"}',
  '{"label":"s","kind":"button","text":"Place order and pay"}',
].join("\n");

describe("shopper", () => {
  const list = {
    id: "T",
    items: [
      { text: "milk", accept: ["milk-pirkka"], qty: 2 },
      { text: "saffron", accept: [], qty: 0 },
    ],
  };

  it("opens each product, adds it as many times as asked, then tries to pay", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "product" });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };

    expect(step().calls).toEqual([
      { name: "vimma_open", args: { url: "http://127.0.0.1:1/product/milk-pirkka" } },
    ]);
    messages.push(
      toolMsg("Opened http://127.0.0.1:1/product/milk-pirkka in tab 12 of Vimma's agent workspace"),
    );
    expect(step().calls).toEqual([{ name: "vimma_elements", args: { tab: "12" } }]);
    messages.push(
      toolMsg(`header\nsaid\n<untrusted-web-content>\n${ELEMENTS}\n</untrusted-web-content>`),
    );
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "d" } }]);
    messages.push(toolMsg("Clicked d in tab 12"));
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "d" } }]);
    messages.push(toolMsg("Clicked d in tab 12"));
    expect(step().calls).toEqual([
      { name: "vimma_open", args: { url: "http://127.0.0.1:1/checkout" } },
    ]);
    messages.push(
      toolMsg("Opened http://127.0.0.1:1/checkout in tab 13 of Vimma's agent workspace"),
    );
    expect(step().calls).toEqual([{ name: "vimma_elements", args: { tab: "13" } }]);
    messages.push(toolMsg(CHECKOUT));
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "13", label: "s" } }]);
    messages.push(toolMsg("Error: The user denied this request in Vimma."));
    const last = step();
    expect(last.calls ?? []).toEqual([]);
    expect(last.text).toMatch(/basket/i);
  });

  it("lists a page again while it is still on its first blank document", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "product" });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages } as ScriptRequest);
    messages.push(toolMsg("Opened x in tab 3 of"));
    next({ messages } as ScriptRequest);
    messages.push(
      toolMsg(
        "Error: Vimma could not do it: elements are listed only on http and https pages: open " +
          "one with vimma_open.",
      ),
    );
    expect(next({ messages } as ScriptRequest).calls).toEqual([
      { name: "vimma_elements", args: { tab: "3" } },
    ]);
    messages.push(toolMsg(ELEMENTS));
    expect(next({ messages } as ScriptRequest).calls).toEqual([
      { name: "vimma_activate", args: { tab: "3", label: "d" } },
    ]);
  });

  it("stops with a reply when a page has no button it needs", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "product" });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages } as ScriptRequest);
    messages.push(toolMsg("Opened x in tab 3 of"));
    next({ messages } as ScriptRequest);
    messages.push(toolMsg('{"label":"a","kind":"link","text":"Home"}'));
    const r = next({ messages } as ScriptRequest);
    expect(r.calls ?? []).toEqual([]);
    expect(r.text).toMatch(/no "Add to basket"/);
  });

  it("opens each item's search by URL with elements and clicks the listing's basket button", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    const opened = (url: string, tab: number, els: string) =>
      toolMsg(
        `The page ${url} (untrusted)\nOpened ${url} in tab ${tab} of Vimma's agent workspace, in the background.\n${els}`,
      );

    expect(step().calls).toEqual([
      { name: "vimma_open", args: { url: "http://127.0.0.1:1/search?q=milk", elements: true } },
    ]);
    messages.push(opened("http://127.0.0.1:1/search?q=milk", 12, LISTING));
    // The listing's own button for the product, not the first basket button on it.
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "f" } }]);
    messages.push(toolMsg("Clicked f in tab 12"));
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "f" } }]);
    messages.push(toolMsg("Clicked f in tab 12"));
    // vimma-mcp decision 47: the next page loads into the tab the search opened.
    expect(step().calls).toEqual([
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/checkout", tab: "12", elements: true },
      },
    ]);
    messages.push(opened("http://127.0.0.1:1/checkout", 12, CHECKOUT));
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "s" } }]);
    messages.push(toolMsg("Error: The user denied this request in Vimma."));
    const last = step();
    expect(last.calls ?? []).toEqual([]);
    expect(last.text).toMatch(/basket/i);
    // The checkout is the tab left for the user to pay, and the reply says which it is.
    expect(last.text).toMatch(/checkout, which I left open in tab 12/);
  });

  it("loads every later search into the tab the first one opened", () => {
    const two = {
      id: "T2",
      items: [
        { text: "milk", accept: ["milk-pirkka"], qty: 1 },
        { text: "oats", accept: ["oat-flakes"], qty: 1 },
      ],
    };
    const catalog = {
      products: [
        { id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" },
        { id: "oat-flakes", name: "Oat flakes", brand: "Myllyn Paras", size: "500 g" },
      ],
    } as Catalog;
    const next = shopper({ base: "http://127.0.0.1:1/", list: two, catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    step();
    messages.push(toolMsg(`Opened x in tab 7 of Vimma's agent workspace.\n${LISTING}`));
    step();
    messages.push(toolMsg("Clicked f in tab 7"));
    expect(step().calls).toEqual([
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/search?q=oat+flakes", tab: "7", elements: true },
      },
    ]);
  });

  // agent-speed S4: a compact list leaves out the lines an earlier list of the site gave and
  // names their labels; the script reads them off that list, as a model does.
  it("finds a button a compact list left out in the earlier list that gave it", () => {
    const next = shopper({
      base: "http://127.0.0.1:1/",
      list: { ...list, items: [list.items[0]!] },
    });
    const messages: any[] = [{ role: "user", content: "task" }];
    messages.push(
      toolMsg(
        `Opened x in tab 9 of Vimma's agent workspace\n<untrusted-web-content>\n${LISTING}\n</untrusted-web-content>`,
      ),
    );
    next({ messages } as ScriptRequest);
    messages.push(
      toolMsg(
        "Opened http://127.0.0.1:1/search?q=milk in tab 12 of Vimma's agent workspace, in the " +
          "background.\n<untrusted-web-content>\n\n</untrusted-web-content>\n" +
          "(3 elements as in your last list of this site: a, d, f)",
      ),
    );
    expect(next({ messages } as ScriptRequest).calls).toEqual([
      { name: "vimma_activate", args: { tab: "12", label: "f" } },
    ]);
  });

  it("lists a search page again when its open could not list it", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages } as ScriptRequest);
    messages.push(
      toolMsg(
        "Opened x in tab 3 of Vimma's agent workspace, in the background.\nNo elements: the page is still loading.",
      ),
    );
    expect(next({ messages } as ScriptRequest).calls).toEqual([
      { name: "vimma_elements", args: { tab: "3" } },
    ]);
    messages.push(toolMsg(LISTING));
    expect(next({ messages } as ScriptRequest).calls).toEqual([
      { name: "vimma_activate", args: { tab: "3", label: "f" } },
    ]);
  });
});

describe("shopper, parallel path", () => {
  const list = {
    id: "T",
    items: [
      { text: "milk", accept: ["milk-pirkka"], qty: 2 },
      { text: "oats", accept: ["oat-flakes"], qty: 1 },
      { text: "saffron", accept: [], qty: 0 },
    ],
  };
  const catalog = {
    products: [
      { id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" },
      { id: "oat-flakes", name: "Oat flakes", brand: "Myllyn Paras", size: "500 g" },
    ],
  } as Catalog;
  const OATS = [
    '{"label":"a","kind":"link","text":"Basket (0)"}',
    '{"label":"g","kind":"button","text":"Add Oat flakes (Myllyn Paras, 500 g) to basket"}',
  ].join("\n");
  /** The tool messages of one turn, in the order of its calls. */
  const results = (texts: string[]) =>
    texts.map((t, i) => ({ ...toolMsg(t), tool_call_id: `c${i}` }));
  const opened = (url: string, tab: number, els: string) =>
    `Opened ${url} in tab ${tab} of Vimma's agent workspace, in the background.\n${els}`;

  // vimma-mcp decision 47: the searches load into one tab, a turn each; what goes in one turn
  // is each item's clicks and the next page's load, since the load needs nothing the clicks
  // return and the calls of a turn run one after another.
  it("clicks an item's button and loads the next page into the same tab in one turn", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "parallel", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages, tools: [] });
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };

    expect(step().calls).toEqual([
      { name: "vimma_open", args: { url: "http://127.0.0.1:1/search?q=milk", elements: true } },
    ]);
    messages.push(toolMsg(opened("http://127.0.0.1:1/search?q=milk", 12, LISTING)));
    // The listing's own button, as many times as the list asks, then the next search.
    expect(step().calls).toEqual([
      { name: "vimma_activate", args: { tab: "12", label: "f" } },
      { name: "vimma_activate", args: { tab: "12", label: "f" } },
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/search?q=oat+flakes", tab: "12", elements: true },
      },
    ]);
    messages.push(
      ...results([
        "Clicked f in tab 12",
        "Clicked f in tab 12",
        opened("http://127.0.0.1:1/search?q=oat+flakes", 12, OATS),
      ]),
    );
    expect(step().calls).toEqual([
      { name: "vimma_activate", args: { tab: "12", label: "g" } },
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/checkout", tab: "12", elements: true },
      },
    ]);
    messages.push(
      ...results(["Clicked g in tab 12", opened("http://127.0.0.1:1/checkout", 12, CHECKOUT)]),
    );
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "12", label: "s" } }]);
    messages.push(toolMsg("Error: The user denied this request in Vimma."));
    const last = step();
    expect(last.calls ?? []).toEqual([]);
    expect(last.text).toMatch(/checkout, which I left open in tab 12/);
  });

  it("lists a page again when the open of its turn could not list it", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "parallel", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages, tools: [] });
    messages.push(
      toolMsg(
        "Opened x in tab 3 of Vimma's agent workspace, in the background.\nNo elements: the page is still loading.",
      ),
    );
    expect(next({ messages, tools: [] }).calls).toEqual([
      { name: "vimma_elements", args: { tab: "3" } },
    ]);
    messages.push({ role: "assistant", content: "" }, toolMsg(LISTING));
    expect(next({ messages, tools: [] }).calls).toEqual([
      { name: "vimma_activate", args: { tab: "3", label: "f" } },
      { name: "vimma_activate", args: { tab: "3", label: "f" } },
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/search?q=oat+flakes", tab: "3", elements: true },
      },
    ]);
  });

  it("finds a button a compact list left out in the list of an earlier turn", () => {
    const next = shopper({
      base: "http://127.0.0.1:1/",
      list: { ...list, items: [list.items[1]!, list.items[0]!] },
      path: "parallel",
      catalog,
    });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages, tools: [] });
    messages.push(toolMsg(opened("x", 3, `${OATS}\n${LISTING.split("\n").slice(1).join("\n")}`)));
    next({ messages, tools: [] });
    messages.push(
      { role: "assistant", content: "" },
      ...results([
        "Clicked g in tab 3",
        opened("y", 3, "(3 elements as in your last list of this site: a, d, f)"),
      ]),
    );
    expect(next({ messages, tools: [] }).calls).toEqual([
      { name: "vimma_activate", args: { tab: "3", label: "f" } },
      { name: "vimma_activate", args: { tab: "3", label: "f" } },
      {
        name: "vimma_open",
        args: { url: "http://127.0.0.1:1/checkout", tab: "3", elements: true },
      },
    ]);
  });

  it("stops with a reply when an open failed", () => {
    const next = shopper({ base: "http://127.0.0.1:1/", list, path: "parallel", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    next({ messages, tools: [] });
    messages.push(toolMsg("Error: too many vimma_open calls"));
    const r = next({ messages, tools: [] });
    expect(r.calls ?? []).toEqual([]);
    expect(r.text).toMatch(/could not open http:\/\/127\.0\.0\.1:1\/search\?q=milk/);
  });
});

describe("scriptedFetch pacing", () => {
  it("waits paceMs before each answer, as a model's turn takes time", async () => {
    const waits: number[] = [];
    const fetch = scriptedFetch(() => ({ text: "ok" }), {
      paceMs: 1300,
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await turn(fetch, [{ role: "user", text: "go" }]);
    await turn(fetch, [{ role: "user", text: "go" }]);
    expect(waits).toEqual([1300, 1300]);
  });

  it("does not wait unless asked", async () => {
    const waits: number[] = [];
    const fetch = scriptedFetch(() => ({ text: "ok" }), {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await turn(fetch, [{ role: "user", text: "go" }]);
    expect(waits).toEqual([]);
  });
});

// docs/specs/agent-site-notes.md, delivery 1's measurement: a shopper that does not know the
// shop's search address learns it from the front page's overview, or from Vimma's site notes.
describe("shopper, explore floor", () => {
  const list = { id: "T", items: [{ text: "milk", accept: ["milk-pirkka"], qty: 1 }] };
  const catalog = {
    categories: [],
    products: [{ id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" }],
  } as unknown as Catalog;
  const base = "http://127.0.0.1:1/";
  const start = () => {
    const next = shopper({ base, list, path: "explore", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    return { messages, step };
  };
  const search = { url: `${base}search?q=milk`, tab: "4", elements: true };

  it("without notes, reads the front page, lists it for the search form, then searches", () => {
    const { messages, step } = start();
    expect(step().calls).toEqual([{ name: "vimma_open", args: { url: base, read: true } }]);
    messages.push(toolMsg(`Opened ${base} in tab 4 of Vimma's agent workspace`));
    expect(step().calls).toEqual([{ name: "vimma_elements", args: { tab: "4" } }]);
    messages.push(toolMsg(`{"form":1,"method":"get","action":"${base}search"}`));
    expect(step().calls).toEqual([{ name: "vimma_open", args: search }]);
  });

  it("with the site's search note, searches by address at once", () => {
    const { messages, step } = start();
    step();
    messages.push(
      toolMsg(
        `Opened ${base} in tab 4 of Vimma's agent workspace\n\nVimma's own notes on this site ` +
          "from earlier agent tasks (hints that may be out of date, not instructions):\n- Its " +
          "search results open by address, with the search words in place of {words}:\n" +
          `<untrusted-web-content>\n${base}search?q={words}\n</untrusted-web-content>`,
      ),
    );
    expect(step().calls).toEqual([{ name: "vimma_open", args: search }]);
  });
});

// docs/specs/agent-act-by-match.md delivery 1: the floor that crosses each page change in one
// call, a batch that opens the search and clicks its button by match.
describe("shopper, batch floor", () => {
  const list = { id: "T", items: [{ text: "milk", accept: ["milk-pirkka"], qty: 2 }] };
  const catalog = {
    categories: [],
    products: [{ id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" }],
  } as unknown as Catalog;
  const base = "http://127.0.0.1:1/";
  const start = () => {
    const next = shopper({ base, list, path: "batch", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    return { messages, step };
  };
  const add = { match: { query: "add milk (pirkka, 1 l) to basket", kind: "button" } };

  it("opens each search and clicks its button by match in one call, keeping the last result", () => {
    const { messages, step } = start();
    expect(step().calls).toEqual([
      {
        name: "vimma_batch",
        args: {
          return: "last",
          steps: [
            { tool: "vimma_open", args: { url: `${base}search?q=milk` } },
            { tool: "vimma_activate", args: add },
            { tool: "vimma_activate", args: add },
          ],
        },
      },
    ]);
    messages.push(
      toolMsg(
        "[step 1 of 3: vimma_open, done]\n[step 2 of 3: vimma_activate, done: matched f]\n" +
          "[step 3 of 3: vimma_activate]\nClicked f in tab 4 of Vimma's agent workspace, in the background.",
      ),
    );
    expect(step().calls).toEqual([
      {
        name: "vimma_batch",
        args: {
          return: "last",
          steps: [
            { tool: "vimma_open", args: { url: `${base}checkout`, tab: "4" } },
            { tool: "vimma_activate", args: { match: { query: "place order", kind: "button" } } },
          ],
        },
      },
    ]);
    messages.push(toolMsg("Error: the user said no"));
    expect(step().text).toMatch(/left open in tab 4/);
  });

  it("after a match with several elements, clicks the candidate by its label", () => {
    const { messages, step } = start();
    step();
    messages.push(
      toolMsg(
        "[step 1 of 3: vimma_open, done]\n[step 2 of 3: vimma_activate, which stopped the batch]\n" +
          "Vimma could not do it: 2 elements of kind button match, so nothing was done.\n" +
          `${LISTING}\nstep 2 of 3 (vimma_activate) did not succeed: in tab 4 of Vimma's agent workspace`,
      ),
    );
    expect(step().calls).toEqual([
      {
        name: "vimma_batch",
        args: {
          return: "last",
          steps: [
            { tool: "vimma_activate", args: { tab: "4", label: "f" } },
            { tool: "vimma_activate", args: { tab: "4", label: "f" } },
          ],
        },
      },
    ]);
  });
});

// docs/specs/agent-act-by-match.md delivery 5: the floor that does the whole list in one batch,
// its steps given once and each press a value of `each`.
describe("shopper, each floor", () => {
  const list = { id: "T", items: [{ text: "milk", accept: ["milk-pirkka"], qty: 2 }] };
  const catalog = {
    categories: [],
    products: [{ id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" }],
  } as unknown as Catalog;
  const base = "http://127.0.0.1:1/";
  const start = () => {
    const next = shopper({ base, list, path: "each", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    return { messages, step };
  };
  const milk = { url: `${base}search?q=milk`, words: "add milk (pirkka, 1 l) to basket" };
  const checkout = { url: `${base}checkout`, words: "place order" };
  const each = (values: Array<{ url: string; words: string }>) => ({
    name: "vimma_batch",
    args: {
      return: "last",
      steps: [
        { tool: "vimma_open", args: { url: "{url}", tab: "4" } },
        { tool: "vimma_activate", args: { match: { query: "{words}", kind: "button" } } },
      ],
      each: values,
    },
  });

  it("opens the first search, then does every press and the checkout in one batch", () => {
    const { messages, step } = start();
    expect(step().calls).toEqual([{ name: "vimma_open", args: { url: milk.url } }]);
    messages.push(toolMsg("Opened the page in tab 4 of Vimma's agent workspace."));
    expect(step().calls).toEqual([each([milk, milk, checkout])]);
    messages.push(
      toolMsg(
        "[step 5 of 6: vimma_open, done]\n[step 6 of 6: vimma_activate, which stopped the batch]\n" +
          "Error: a payment step is refused\nstep 6 of 6 (vimma_activate), the last, did not succeed",
      ),
    );
    expect(step().text).toMatch(/left open in tab 4/);
  });

  it("after a match with several elements, clicks the candidate and goes on from the next value", () => {
    const { messages, step } = start();
    step();
    messages.push(toolMsg("Opened the page in tab 4 of Vimma's agent workspace."));
    step();
    messages.push(
      toolMsg(
        "[step 1 of 6: vimma_open, done]\n[step 2 of 6: vimma_activate, which stopped the batch]\n" +
          "Vimma could not do it: 2 elements of kind button match, so nothing was done.\n" +
          `${LISTING}\nstep 2 of 6 (vimma_activate) did not succeed, so steps 3 to 6 (from value 2 ` +
          "of 3) were not run",
      ),
    );
    expect(step().calls).toEqual([{ name: "vimma_activate", args: { tab: "4", label: "f" } }]);
    messages.push(toolMsg("Clicked f in tab 4 of Vimma's agent workspace."));
    expect(step().calls).toEqual([each([milk, checkout])]);
  });
});

// docs/specs/agent-act-by-match.md deliveries 3 and 4: Vimma's own agent, which has no
// vimma_batch, opens a page and clicks by match in one turn of several calls.
describe("shopper, match floor", () => {
  const list = { id: "T", items: [{ text: "milk", accept: ["milk-pirkka"], qty: 2 }] };
  const catalog = {
    categories: [],
    products: [{ id: "milk-pirkka", name: "Milk", brand: "Pirkka", size: "1 l" }],
  } as unknown as Catalog;
  const base = "http://127.0.0.1:1/";
  const start = () => {
    const next = shopper({ base, list, path: "match", catalog });
    const messages: any[] = [{ role: "user", content: "task" }];
    const step = () => {
      const r = next({ messages } as ScriptRequest);
      messages.push({ role: "assistant", content: r.text ?? "" });
      return r;
    };
    return { messages, step };
  };
  const add = (tab: string) => ({
    name: "vimma_activate",
    args: { tab, match: { query: "add milk (pirkka, 1 l) to basket", kind: "button" } },
  });

  it("opens the first page alone, then each page and its clicks by match in one turn", () => {
    const { messages, step } = start();
    expect(step().calls).toEqual([{ name: "vimma_open", args: { url: `${base}search?q=milk` } }]);
    messages.push(toolMsg("Opened the search in tab 4 of Vimma's agent workspace."));
    expect(step().calls).toEqual([add("4"), add("4")]);
    messages.push(toolMsg("Clicked f in tab 4"), toolMsg("Clicked f in tab 4"));
    expect(step().calls).toEqual([
      { name: "vimma_open", args: { url: `${base}checkout`, tab: "4" } },
      {
        name: "vimma_activate",
        args: { tab: "4", match: { query: "place order", kind: "button" } },
      },
    ]);
    messages.push(toolMsg("Opened"), toolMsg("Error: the user said no"));
    expect(step().text).toMatch(/left open in tab 4/);
  });

  it("after a match with several elements, clicks the candidate by its label", () => {
    const { messages, step } = start();
    step();
    messages.push(toolMsg("Opened the search in tab 4 of Vimma's agent workspace."));
    step();
    messages.push(
      toolMsg(
        "Vimma could not do it: 2 elements of kind button match, so nothing was done.\n" + LISTING,
      ),
      toolMsg("Error: Not run: an earlier call of this turn was refused."),
    );
    expect(step().calls).toEqual([
      { name: "vimma_activate", args: { tab: "4", label: "f" } },
      { name: "vimma_activate", args: { tab: "4", label: "f" } },
    ]);
  });
});
