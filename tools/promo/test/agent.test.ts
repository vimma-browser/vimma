import { afterEach, describe, expect, it, vi } from "vitest";
import { startShop } from "../../agent-bench/shop.ts";
import {
  DECLINED_TEXT,
  PROMO_CATALOG,
  SHOP_NAME,
  PROMO_LIST,
  PROMO_TASK,
  promoShopper,
  startModelServer,
  textKeys,
} from "../agent.ts";

const BASE = "http://shop.example/";

/** A tool message as the OpenAI-compatible adapter sends it. */
const tool = (content: string) => ({ role: "tool", tool_call_id: "c", content });

describe("PROMO_LIST and PROMO_TASK", () => {
  it("names products the promo's shop sells, one of each", () => {
    const ids = new Set(PROMO_CATALOG.products.map((p) => p.id));
    for (const item of PROMO_LIST.items) {
      expect(item.accept.every((id) => ids.has(id))).toBe(true);
      expect(item.qty).toBe(1);
    }
    expect(PROMO_LIST.items.map((i) => i.text)).toEqual(["oat drink", "rye bread", "coffee"]);
  });
  it("asks for what the script does: the basket, then the checkout", () => {
    expect(PROMO_TASK).toMatch(/oat drink, rye bread and coffee/);
    expect(PROMO_TASK).toMatch(/check out/);
  });
});

describe("PROMO_CATALOG", () => {
  it("has no brands: a product is its name and size", () => {
    for (const p of PROMO_CATALOG.products) expect(p.brand).toBe("");
    expect(SHOP_NAME).not.toMatch(/bench/i);
  });
  it("is what the promo's shop shows: no brand in a button, the shop's name in the title", async () => {
    const shop = await startShop({ catalog: PROMO_CATALOG, name: SHOP_NAME });
    try {
      const html = await (await fetch(`${shop.base}search?q=oat+drink`)).text();
      expect(html).toContain(`<title>Search: oat drink · ${SHOP_NAME}</title>`);
      expect(html).toContain('aria-label="Add Oat drink, 1 l to basket"');
      expect(html).not.toMatch(/Bench Shop|\(, /);
    } finally {
      await shop.close();
    }
  });
});

describe("promoShopper", () => {
  it("finds the unbranded basket buttons, in the one tab its first search opened", () => {
    const script = promoShopper({ base: BASE });
    const messages: any[] = [{ role: "user", content: PROMO_TASK }];
    script({ messages, tools: [] });
    const list = (n: number, label: string) =>
      `Opened ${BASE} in tab 1\n{"label":"${label}","kind":"button","text":"Add ${
        ["Oat drink, 1 l", "Rye bread, 500 g", "Ground coffee, 500 g"][n]
      } to basket"}`;
    const clicks: any[] = [];
    for (const [n, label] of ["a", "b", "c"].entries()) {
      messages.push({ role: "assistant", content: "" }, tool(list(n, label)));
      const out = script({ messages, tools: [] });
      clicks.push(out.calls?.[0]?.args);
      // vimma-mcp decision 47: the next page loads into the same tab, in the same turn.
      expect(out.calls?.[1]).toMatchObject({ name: "vimma_open", args: { tab: "1" } });
    }
    expect(clicks).toEqual([
      { tab: "1", label: "a" },
      { tab: "1", label: "b" },
      { tab: "1", label: "c" },
    ]);
  });
  it("opens the first search alone, in a new tab", () => {
    const script = promoShopper({ base: BASE });
    const first = script({ messages: [{ role: "user", content: PROMO_TASK }], tools: [] });
    expect(first.calls?.map((c) => c.name)).toEqual(["vimma_open"]);
    expect(first.calls?.[0]?.args).toEqual({ url: `${BASE}search?q=oat+drink`, elements: true });
  });
  it("says the order was not placed once the payment was denied", () => {
    const script = promoShopper({ base: BASE, inner: () => ({ text: "the inner script's end" }) });
    const out = script({
      messages: [tool("Error: The user denied this request in Vimma. Do not retry.")],
      tools: [],
    });
    expect(out).toEqual({ text: DECLINED_TEXT });
    expect(DECLINED_TEXT).toMatch(/not placed/);
  });
  it("keeps the inner script's turns otherwise", () => {
    const calls = [{ name: "vimma_open", args: { url: "x" } }];
    const script = promoShopper({ base: BASE, inner: () => ({ calls }) });
    expect(
      script({ messages: [tool("Error: The user denied this request in Vimma.")], tools: [] }),
    ).toEqual({ calls });
    const done = promoShopper({ base: BASE, inner: () => ({ text: "done" }) });
    expect(done({ messages: [tool("Opened tab 4")], tools: [] })).toEqual({ text: "done" });
  });
});

describe("textKeys", () => {
  it("sends a word and its space at a time, in send-keys notation", () => {
    expect(textKeys("Put oat drink, then go.")).toEqual([
      "P u t space",
      "o a t space",
      "d r i n k , space",
      "t h e n space",
      "g o .",
    ]);
  });
});

describe("startModelServer", () => {
  let server: { close: () => Promise<void> } | null = null;
  afterEach(async () => {
    await server?.close();
    server = null;
  });

  it("answers OpenAI-compatible chat requests from the script", async () => {
    server = await startModelServer({ port: 0, script: () => ({ text: "hello" }) });
    const res = await fetch(`${(server as any).endpoint}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "scripted", messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.choices[0].message.content).toBe("hello");
    // the turns it answered, for the shot to wait on
    expect((server as any).replies).toEqual([{ text: "hello" }]);
  });
  it("answers a failing script with a 500 that names no detail of the error", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      server = await startModelServer({
        port: 0,
        script: () => {
          throw new Error("secret detail at /home/someone/script.mjs:12");
        },
      });
      const res = await fetch(`${(server as any).endpoint}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "scripted", messages: [{ role: "user", content: "hi" }] }),
      });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain("secret detail");
      expect(JSON.parse(text)).toEqual({ error: { message: "scripted model failed" } });
      // the error itself goes to the recorder's log
      expect(String(quiet.mock.calls.flat().join(" "))).toContain("secret detail");
    } finally {
      quiet.mockRestore();
    }
  });
  it("lists its one model, as an OpenAI-compatible server does", async () => {
    server = await startModelServer({ port: 0, script: () => ({ text: "hello" }) });
    const res = await fetch(`${(server as any).endpoint}/models`);
    expect((await res.json()).data.map((m: any) => m.id)).toEqual(["scripted"]);
  });
  it("answers 404 to anything else", async () => {
    server = await startModelServer({ port: 0, script: () => ({ text: "hello" }) });
    const res = await fetch(`${(server as any).endpoint}/embeddings`);
    expect(res.status).toBe(404);
  });
});
