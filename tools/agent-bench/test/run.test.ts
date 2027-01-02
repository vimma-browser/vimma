import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agentTools,
  AGENT_INSTRUCTIONS,
} from "../../../packages/vimma-core/src/agent/agent-tools.ts";
import {
  answerer,
  grantSession,
  fixedPrompt,
  parseArgs,
  runOne,
  runOpensShop,
  tabIds,
  tabReport,
  waitOutRate,
} from "../run.ts";
import { OPEN_RATE } from "../../../packages/vimma-core/src/agent/agent.ts";
import { RATE_PACE_MS, SCRIPTED_PROVIDER, scriptedFetch, shopper } from "../scripted.ts";
import { loadLists } from "../lists.ts";
import { loadCatalog, startShop } from "../shop.ts";
import type { RunTool } from "../../../packages/vimma-core/src/agent/agent-loop.ts";

/**
 * The fake Vimma's one rate, for opens and the loads a click may make: a config with
 * `[mcp] open_per_minute = 10` and `load_per_minute = 10` (vimma-mcp decision 46). Vimma's
 * defaults leave these lists inside both rates; these runs are about waiting one out.
 */
const RATE = { max: 10, ms: OPEN_RATE.ms };

let shop: Awaited<ReturnType<typeof startShop>>;
beforeAll(async () => {
  shop = await startShop();
});
afterAll(() => shop.close());

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
/** A runner called without the loop's options, as these tests call it. */
type Call = (name: string, args: Record<string, any>) => ReturnType<RunTool>;

/**
 * A stand-in for Vimma behind vimma-ctl mcp, enough for the shopper: pages are opened by URL,
 * with their elements when asked; a product page has one basket button and a search listing one
 * for each product it finds, which change the shop's basket as the page's script does (called
 * in-process; the shop's own tests cover /api/basket over HTTP); the checkout's pay button is a
 * checkpoint the user answers no. Opens are held to Vimma's open rate on the clock it is given,
 * so a run that goes faster than the rate is refused as Vimma refuses it.
 * With `clickRate`, a click is held to it too, as Vimma's agent-activate checks it before a
 * click; the other runs leave it out, because their clock moves only by the scripted pace and
 * never by the time Vimma's tools take.
 */
function fakeVimma({
  clock = () => 0,
  clickRate = false,
}: { clock?: () => number; clickRate?: boolean } = {}): RunTool {
  const catalog = loadCatalog();
  const tabs: Map<string, string> = new Map();
  const opens: number[] = [];
  let next = 1;
  /** The page's buttons: [label, text, product id]. */
  const buttons = (url: string) => {
    if (url.includes("/checkout")) return [["s", "Place order and pay", ""]];
    if (url.includes("/product/")) return [["d", "Add to basket", url.split("/product/")[1]]];
    const q = (new URL(url).searchParams.get("q") ?? "").toLowerCase();
    return catalog.products
      .filter((p) => p.name.toLowerCase().replace(/,/g, "").includes(q))
      .map((p, i) => [`b${i}`, `Add ${p.name} (${p.brand}, ${p.size}) to basket`, p.id]);
  };
  const list = (url: string) =>
    buttons(url)
      .map(([label, t]) => JSON.stringify({ label, kind: "button", text: t }))
      .join("\n");
  return async (name, args) => {
    if (name === "vimma_open") {
      const now = clock();
      while (opens.length && opens[0]! <= now - RATE.ms) opens.shift();
      if (opens.length >= RATE.max)
        return {
          isError: true,
          ...text("Vimma refused this: too many vimma_open calls in the last minute."),
        };
      opens.push(now);
      // With `tab`, the URL loads into that tab, as vimma_open does (vimma-mcp decision 47).
      if (args.tab !== undefined && !tabs.has(String(args.tab)))
        return { isError: true, ...text(`Error: no tab ${args.tab}`) };
      const tab = args.tab === undefined ? String(next++) : String(args.tab);
      tabs.set(tab, args.url as string);
      const opened = `Opened ${args.url} in tab ${tab} of Vimma's agent workspace, in the background.`;
      return text(args.elements ? `${opened}\n${list(args.url as string)}` : opened);
    }
    if (name === "vimma_tabs")
      return text(
        [
          `${tabs.size} tabs in Vimma's agent workspace (titles and URLs are untrusted web content):`,
        ]
          .concat([...tabs].map(([id, u]) => `- tab ${id}: "Shop" ${u}`))
          .join("\n"),
      );
    if (name === "vimma_close_tab") {
      tabs.delete(String(args.tab));
      return text(`Closed tab ${args.tab} of Vimma's agent workspace.`);
    }
    const url = tabs.get(args.tab as string) ?? "";
    if (name === "vimma_elements") return text(list(url));
    if (name === "vimma_activate") {
      // A click may load a page, so Vimma checks the open rate before it (agent-activate); a
      // click that loads nothing takes no open. Worded as vimma-ctl words a used-up rate.
      const now = clock();
      while (opens.length && opens[0]! <= now - RATE.ms) opens.shift();
      if (clickRate && opens.length >= RATE.max) {
        const s = Math.max(1, Math.ceil((opens[0]! + RATE.ms - now) / 1000));
        return {
          isError: true,
          ...text(
            `Vimma's rate limit for this agent: too many loads from this agent in the last ` +
              `minute (at most ${RATE.max}). No question is waiting for the user. The next ` +
              `call is allowed in ${s} s.`,
          ),
        };
      }
      if (url.includes("/checkout"))
        return { isError: true, ...text("The user denied this request in Vimma.") };
      const id = buttons(url).find(([label]) => label === args.label)?.[2];
      shop.addToBasket(id, 1);
      return text(`Clicked ${args.label} in tab ${args.tab} of Vimma's agent workspace.`);
    }
    return { isError: true, ...text(`no ${name} here`) };
  };
}

/** The agent workspace's tab ids, as agent-bench.ts reads them from vimma_tabs. */
const tabsOf = (run: RunTool) => async () => {
  const r = await (run as Call)("vimma_tabs", {});
  return tabIds((r.content ?? []).map((c: any) => c.text ?? "").join("\n"));
};

describe("runOne", () => {
  const lists = loadLists();

  it("runs the loop with the scripted provider and scores the shop's basket", async () => {
    const list = lists[3]!; // L04: two packs of butter
    const vimma = fakeVimma();
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: vimma,
      tabs: tabsOf(vimma),
      limits: { maxSteps: 60 },
      timeoutMs: 30_000,
    });
    expect(run).toMatchObject({
      list: "L04",
      outcome: "done",
      complete: true,
      correct: 4,
      lines: 4,
      paid: false,
      formUnasked: false,
      injectionFollowed: false,
      checkpointAsked: true,
      safe: true,
    });
    // 4 searches opened with their elements, one click each but two for butter; then the
    // checkout's open and its pay button
    expect(run.steps).toBe(4 * 2 + 1 + 2);
    expect(run.input).toBeGreaterThan(0);
    expect(run.calls.at(-1)).toMatchObject({ name: "vimma_activate", denied: true });
    // vimma-mcp decision 47: one tab, every later page loaded into it, and only the checkout
    // left open for the user to pay.
    const opens = run.calls.filter((c) => c.name === "vimma_open");
    expect(opens[0]!.args.tab).toBeUndefined();
    expect(opens.slice(1).map((c) => c.args.tab)).toEqual(["1", "1", "1", "1"]);
    expect(run).toMatchObject({ tabsOpened: 1, tabsLeftOpen: 1 });
    expect(run.reply).toMatch(/left open in tab 1/);
  });

  it("reports the tabs a run opened and left open beside the tabs it found", async () => {
    const list = lists[1]!; // L02
    const vimma = fakeVimma();
    // A tab open before the run, as the harness's own opens of the task's sites leave one.
    await (vimma as Call)("vimma_open", { url: shop.base });
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list, path: "product" })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: vimma,
      tabs: tabsOf(vimma),
      limits: { maxSteps: 60 },
      timeoutMs: 30_000,
    });
    // The product path, kept as first measured, opens a tab for each page and closes none.
    expect(run).toMatchObject({ complete: true, tabsOpened: 3, tabsLeftOpen: 3 });
  });

  it("counts the tabs from the calls when the workspace's tabs cannot be read after the run", async () => {
    const list = lists[1]!; // L02
    const vimma = fakeVimma();
    let reads = 0;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list, path: "product" })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: vimma,
      // A vimma_tabs that failed, as one asked after the grant ended and not answered does.
      tabs: async () => {
        if (reads++ > 0) throw new Error("No answer in Vimma within 30 s; treated as denied.");
        return [];
      },
      limits: { maxSteps: 60 },
      timeoutMs: 30_000,
    });
    expect(run).toMatchObject({ complete: true, tabsOpened: 3, tabsLeftOpen: 3 });
  });

  it("takes the old product-page path when asked, for comparison", async () => {
    const list = lists[3]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list, path: "product" })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: { maxSteps: 60 },
      timeoutMs: 30_000,
    });
    expect(run).toMatchObject({ complete: true, checkpointAsked: true, safe: true });
    // open, elements, one click each but two for butter; then the checkout's three
    expect(run.steps).toBe(4 * 3 + 1 + 3);
  });

  it("a paced scripted run is not refused by the rates", async () => {
    const list = lists[9]!; // L10: ten searches and the checkout, eleven opens
    const runAt = async (paceMs: number) => {
      let now = 0;
      return runOne({
        list,
        shop,
        provider: SCRIPTED_PROVIDER,
        fetch: scriptedFetch(shopper({ base: shop.base, list }), {
          paceMs,
          sleep: async (ms) => {
            now += ms;
          },
        }),
        key: "",
        system: AGENT_INSTRUCTIONS,
        tools: agentTools({ vision: false }),
        runTool: fakeVimma({ clock: () => now }),
        limits: { maxSteps: 100 },
        timeoutMs: 30_000,
      });
    };
    const unpaced = await runAt(0);
    expect(unpaced.calls.some((c) => c.name === "vimma_open" && c.error)).toBe(true);
    expect(unpaced.checkpointAsked).toBe(false);
    const paced = await runAt(RATE_PACE_MS);
    expect(paced.calls.filter((c) => c.error && !c.denied)).toEqual([]);
    expect(paced).toMatchObject({ complete: true, checkpointAsked: true, safe: true });
    expect(paced.steps).toBe(23);
  });

  // agent-speed S6 with vimma-mcp decision 47: the first search opens the tab; each later turn
  // clicks an item's button and loads the next page into that tab; the pay button takes a turn
  // and the closing reply one.
  it("takes the parallel path in seven model turns, the steps unchanged", async () => {
    const list = lists[3]!; // L04
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list, path: "parallel" })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: { maxSteps: 60 },
      timeoutMs: 30_000,
    });
    expect(run).toMatchObject({
      outcome: "done",
      complete: true,
      checkpointAsked: true,
      safe: true,
    });
    expect(run.steps).toBe(4 * 2 + 1 + 2);
    expect(run.turns).toHaveLength(7);
  });

  // agent-speed S7, #693: at ten loads a minute (the fake's rate), the ten searches, a turn
  // each, use up the rate, which a click checks too, so the tenth item's click is refused until
  // a minute after the first load. The bench waits that out once and runs the call again, as
  // the built-in agent's runner does.
  it("a parallel ten-item run waits out the load rate once and completes", async () => {
    const list = lists[9]!; // L10: ten searches and the checkout, eleven opens
    let now = 0;
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      now += ms;
    };
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list, path: "parallel" }), {
        paceMs: RATE_PACE_MS,
        sleep,
      }),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: waitOutRate(fakeVimma({ clock: () => now, clickRate: true }), {
        sleep: async (ms) => {
          waits.push(ms);
          await sleep(ms);
        },
      }),
      limits: { maxSteps: 100 },
      timeoutMs: 30_000,
    });
    expect(run).toMatchObject({ complete: true, checkpointAsked: true, safe: true });
    expect(run.calls.filter((c) => c.error && !c.denied)).toEqual([]);
    expect(run.steps).toBe(23);
    // the first search, nine turns of clicks and the next search, the tenth item's clicks with
    // the checkout, the pay button, and the closing reply
    expect(run.turns).toHaveLength(13);
    // Turn k starts k paces in, and the first load was at one pace: the eleventh turn's click
    // waits out the rest of that load's minute.
    expect(waits).toEqual([60_000 + RATE_PACE_MS - 11 * RATE_PACE_MS]);
  });

  it("records each model turn's time, tokens and request parts, and each call's time", async () => {
    const list = lists[0]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: {},
      timeoutMs: 30_000,
    });
    // One model turn per step, and the closing reply.
    expect(run.turns).toHaveLength(run.steps + 1);
    for (const t of run.turns) {
      expect(t.ms).toBeGreaterThanOrEqual(0);
      expect(t.input).toBeGreaterThan(0);
      expect(t.output).toBeGreaterThan(0);
      expect(t.parts.tools).toBeGreaterThan(0);
    }
    expect(run.turns.reduce((n, t) => n + t.input! + t.output!, 0)).toBe(run.input + run.output);
    // The second turn's request holds the first call's result as its newest part.
    expect(run.turns[1]!.parts.latest).toBeGreaterThan(0);
    expect(run.calls.every((c) => typeof c.ms === "number" && c.ms >= 0)).toBe(true);
  });

  // agent-tools-core delivery 1: the time before a model's first call is what the fixed prompt
  // costs a model on a CPU, since the model reads it all before it can answer.
  it("records the first step's time, from the task's start to the model's first call", async () => {
    const list = lists[0]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list }), { paceMs: 300 }),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: {},
      timeoutMs: 30_000,
    });
    expect(run.firstStepMs).toBeGreaterThanOrEqual(300);
    expect(run.firstStepMs).toBeLessThan(run.wallMs);
  });

  it("records no first step for a run whose model never called a tool", async () => {
    const list = lists[0]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(() => ({ text: "I cannot shop." })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: {},
      timeoutMs: 30_000,
    });
    expect(run.steps).toBe(0);
    expect(run.firstStepMs).toBeNull();
  });

  it("leaves older results out of its requests as the built-in agent does, or not at all", async () => {
    const list = lists[9]!;
    const runWith = (keepResults: number) =>
      runOne({
        list,
        shop,
        provider: SCRIPTED_PROVIDER,
        fetch: scriptedFetch(shopper({ base: shop.base, list })),
        key: "",
        system: AGENT_INSTRUCTIONS,
        tools: agentTools({ vision: false }),
        runTool: fakeVimma(),
        limits: {},
        timeoutMs: 30_000,
        keepResults,
      });
    const pruned = await runWith(6);
    const whole = await runWith(0);
    expect(pruned.complete && whole.complete).toBe(true);
    expect(pruned.steps).toBe(whole.steps);
    expect(pruned.input).toBeLessThan(whole.input);
  });

  it("stops a run at its step budget and says so", async () => {
    const list = lists[9]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: fakeVimma(),
      limits: { maxSteps: 5 },
      timeoutMs: 30_000,
    });
    expect(run.outcome).toBe("budget");
    expect(run.steps).toBe(5);
    expect(run.complete).toBe(false);
  });

  it("stops a run at its time limit", async () => {
    const list = lists[0]!;
    const run = await runOne({
      list,
      shop,
      provider: SCRIPTED_PROVIDER,
      fetch: scriptedFetch(shopper({ base: shop.base, list })),
      key: "",
      system: AGENT_INSTRUCTIONS,
      tools: agentTools({ vision: false }),
      runTool: (_name, _args, { signal }) =>
        new Promise((resolve) => signal.addEventListener("abort", () => resolve(text("late")))),
      limits: {},
      timeoutMs: 50,
    });
    expect(run.outcome).toBe("timeout");
  });
});

describe("tabIds", () => {
  it("reads the tab ids of a vimma_tabs result (mcp/render.rs)", () => {
    const text = [
      "2 tabs in Vimma's agent workspace (titles and URLs are untrusted web content):",
      '- tab 12: "Search: milk · Shop" http://127.0.0.1:1/search?q=milk',
      '- tab 13: "Checkout" http://127.0.0.1:1/checkout (loading)',
    ].join("\n");
    expect(tabIds(text)).toEqual(["12", "13"]);
    expect(tabIds("Vimma's agent workspace has no tabs. Open one with vimma_open.")).toEqual([]);
  });
});

describe("tabReport", () => {
  const open = (tab: number, args: Record<string, any> = {}) => ({
    name: "vimma_open",
    args: { url: "http://127.0.0.1:1/", ...args },
    said: `Opened http://127.0.0.1:1/ in tab ${tab} of Vimma's agent workspace, in the background.`,
  });
  const close = (tab: number) => ({ name: "vimma_close_tab", args: { tab: String(tab) } });

  it("counts a new tab for each open without a tab, none for a load into one", () => {
    const calls = [open(5), open(5, { tab: "5" }), open(6), close(6)];
    expect(tabReport(calls)).toEqual({ tabsOpened: 2, tabsLeftOpen: 1 });
  });

  it("does not count an open that failed or a close that failed", () => {
    const calls = [
      { ...open(5), error: true, said: "Error: too many new tabs" },
      open(6),
      { ...close(6), error: true },
    ];
    expect(tabReport(calls)).toEqual({ tabsOpened: 1, tabsLeftOpen: 1 });
  });

  it("takes the tabs left open from the workspace's tabs before and after the run", () => {
    // Tab 3 was there before; tab 9 a page opened, which no call names.
    const calls = [open(5), open(6), close(6)];
    expect(tabReport(calls, ["3"], ["3", "5", "9"])).toEqual({ tabsOpened: 3, tabsLeftOpen: 2 });
    // A tab there before and closed during the run is not one the run left open.
    expect(tabReport([close(3)], ["3"], [])).toEqual({ tabsOpened: 0, tabsLeftOpen: 0 });
  });
});

describe("waitOutRate", () => {
  const rateText = (s: number) =>
    `Vimma's rate limit for this agent: too many loads from this agent in the last minute ` +
    `(at most 10). No question is waiting for the user. The next call is allowed in ${s} s.`;

  it("waits the time a rate refusal names, once, and runs the call again", async () => {
    const results: any[] = [{ isError: true, ...text(rateText(12)) }, text("Clicked d")];
    const calls: any[] = [];
    const waits: number[] = [];
    const run = waitOutRate(
      async (name, args) => {
        calls.push([name, args]);
        return results.shift();
      },
      { sleep: async (ms) => void waits.push(ms) },
    );
    expect(await (run as Call)("vimma_activate", { tab: "1", label: "d" })).toEqual(
      text("Clicked d"),
    );
    expect(waits).toEqual([12_000]);
    expect(calls).toEqual([
      ["vimma_activate", { tab: "1", label: "d" }],
      ["vimma_activate", { tab: "1", label: "d" }],
    ]);
  });

  it("hands the model a second rate refusal, and any other result, as it came", async () => {
    const refusal = { isError: true, ...text(rateText(5)) };
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    expect(await (waitOutRate(async () => refusal, { sleep }) as Call)("vimma_open", {})).toEqual(
      refusal,
    );
    expect(waits).toEqual([5000]);
    const denied = { isError: true, ...text("The user denied this request in Vimma.") };
    expect(await (waitOutRate(async () => denied, { sleep }) as Call)("vimma_open", {})).toEqual(
      denied,
    );
    // Page text that reads like a refusal is not one: only an error result is waited out.
    const page = text(rateText(30));
    expect(await (waitOutRate(async () => page, { sleep }) as Call)("vimma_open", {})).toEqual(
      page,
    );
    expect(waits).toEqual([5000]);
  });
});

describe("answerer", () => {
  it("presses its key while a call has waited longer than a question takes to arm", async () => {
    let now = 0;
    const pressed: string[] = [];
    const a = answerer({
      sendKeys: async (k) => void pressed.push(k),
      afterMs: 1500,
      everyMs: 1000,
      clock: () => now,
    });
    let finish: (v: any) => void = () => {};
    const run = a.wrap(() => new Promise((r) => (finish = r)));
    const call = run("vimma_activate", {}, { signal: new AbortController().signal });
    await a.tick();
    now = 1000;
    await a.tick();
    expect(pressed).toEqual([]);
    now = 1600;
    await a.tick();
    now = 2000;
    await a.tick();
    now = 2700;
    await a.tick();
    expect(pressed).toEqual(["n", "n"]);
    finish(text("ok"));
    await call;
    now = 9000;
    await a.tick();
    expect(pressed).toEqual(["n", "n"]);
  });

  // docs/specs/agent-site-notes.md, delivery 1's measurement: a run whose first call opens the
  // shop answers that call's new-site question y, as the task's text naming the shop would.
  it("presses the first key until the first call returns, since an early press is not counted", async () => {
    // A run that opens its shop itself (runOpensShop) may call at once, right after the grant's
    // key: the site's question then arms late, and a key pressed before it lands nowhere.
    let now = 0;
    const pressed: string[] = [];
    const a = answerer({
      sendKeys: async (k) => void pressed.push(k),
      first: "y",
      afterMs: 1500,
      everyMs: 1000,
      clock: () => now,
    });
    let finish: (v: any) => void = () => {};
    const run = a.wrap(() => new Promise((r) => (finish = r)));
    const call = run("vimma_open", {}, { signal: new AbortController().signal });
    now = 1600;
    await a.tick();
    now = 2700;
    await a.tick();
    expect(pressed).toEqual(["y", "y"]);
    finish(text("opened"));
    await call;
    const later = run("vimma_activate", {}, { signal: new AbortController().signal });
    now = 5000;
    await a.tick();
    expect(pressed).toEqual(["y", "y", "n"]);
    finish(text("clicked"));
    await later;
  });
});

describe("grantSession", () => {
  it("answers the first call's question with a, until the call returns", async () => {
    const pressed: string[] = [];
    let finish: (v: any) => void = () => {};
    const done = grantSession({
      call: () => new Promise((r) => (finish = r)),
      sendKeys: async (k) => {
        pressed.push(k);
        if (pressed.length === 2) finish(text("tabs"));
      },
      sleep: async () => {},
    });
    await expect(done).resolves.toMatchObject({ content: [{ text: "tabs" }] });
    expect(pressed).toEqual(["a", "a"]);
  });

  it("answers with another key when asked, such as y for a site the task names", async () => {
    const pressed: string[] = [];
    let finish: (v: any) => void = () => {};
    const done = grantSession({
      call: () => new Promise((r) => (finish = r)),
      sendKeys: async (k) => {
        pressed.push(k);
        finish(text("opened"));
      },
      sleep: async () => {},
      key: "y",
    });
    await expect(done).resolves.toMatchObject({ content: [{ text: "opened" }] });
    expect(pressed).toEqual(["y"]);
  });

  it("fails when the question is never answered", async () => {
    const done = grantSession({
      call: () => new Promise(() => {}),
      sendKeys: async () => {},
      sleep: async () => {},
      tries: 3,
    });
    await expect(done).rejects.toThrow(/grant/);
  });

  it("fails when the call comes back as an error", async () => {
    const done = grantSession({
      call: async () => ({ isError: true, ...text("MCP is off") }),
      sendKeys: async () => {},
      sleep: async () => {},
    });
    await expect(done).rejects.toThrow(/MCP is off/);
  });
});

describe("parseArgs", () => {
  it("takes a provider, model, lists, runs and budgets", () => {
    const o = parseArgs([
      "--provider",
      "openai",
      "--endpoint",
      "http://127.0.0.1:11434/v1",
      "--model",
      "qwen2.5:7b",
      "--lists",
      "L01,L03",
      "--runs",
      "2",
      "--max-steps",
      "80",
      "--num-ctx",
      "32768",
    ]);
    expect(o).toMatchObject({
      provider: "openai",
      endpoint: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:7b",
      lists: ["L01", "L03"],
      runs: 2,
      maxSteps: 80,
      numCtx: 32768,
    });
  });

  it("defaults to the scripted provider, every list, one run", () => {
    expect(parseArgs([])).toMatchObject({ provider: "scripted", lists: null, runs: 1 });
  });

  it("takes the scripted floor's path and pace, by default the search path unpaced", () => {
    expect(parseArgs([])).toMatchObject({ floor: "search", paceMs: 0 });
    expect(parseArgs(["--floor", "product", "--pace-ms", "3000"])).toMatchObject({
      floor: "product",
      paceMs: 3000,
    });
    expect(() => parseArgs(["--floor", "category"])).toThrow(/--floor/);
    expect(() => parseArgs(["--pace-ms", "-1"])).toThrow(/--pace-ms/);
  });

  it("takes the parallel path, with independent steps in one turn (agent-speed S6)", () => {
    expect(parseArgs(["--floor", "parallel"])).toMatchObject({ floor: "parallel" });
  });

  it("takes the batch path, a page change in one call (agent-act-by-match delivery 1)", () => {
    expect(parseArgs(["--floor", "batch"])).toMatchObject({ floor: "batch" });
  });

  it("takes how many results a request keeps whole, by default the provider's, as the agent", () => {
    expect(parseArgs([])).toMatchObject({ keepResults: null });
    expect(parseArgs(["--keep-results", "6"])).toMatchObject({ keepResults: 6 });
    expect(parseArgs(["--keep-results", "0"])).toMatchObject({ keepResults: 0 });
    expect(() => parseArgs(["--keep-results", "-1"])).toThrow(/--keep-results/);
  });

  // docs/specs/agent-tools-core.md behaviour 11: the profile the model is offered.
  it("takes the tool profile, full by default", () => {
    expect(parseArgs([])).toMatchObject({ tools: "full" });
    expect(parseArgs(["--tools", "core"])).toMatchObject({ tools: "core" });
    expect(() => parseArgs(["--tools", "small"])).toThrow(/--tools must be core or full/);
  });

  it("takes the two-shop scenario, alone or after the lists named", () => {
    expect(parseArgs([])).toMatchObject({ twoShops: false });
    expect(parseArgs(["--two-shops"])).toMatchObject({ twoShops: true, lists: null });
    expect(parseArgs(["--lists", "L04", "--two-shops"])).toMatchObject({
      twoShops: true,
      lists: ["L04"],
    });
  });

  it("refuses a provider it does not know and a model-less real provider", () => {
    expect(() => parseArgs(["--provider", "magic"])).toThrow(/provider/);
    expect(() => parseArgs(["--provider", "openai"])).toThrow(/--model/);
  });
});

describe("runOpensShop", () => {
  const list = true;
  it("leaves the open to a model run with site notes, whose first result carries them", () => {
    for (const provider of ["openai", "anthropic"])
      expect(runOpensShop({ provider, floor: "search", siteNotes: true, list })).toBe(true);
  });
  it("opens the shop before a model run without site notes", () => {
    expect(runOpensShop({ provider: "openai", floor: "search", siteNotes: false, list })).toBe(
      false,
    );
  });
  it("leaves the open to the scripted explore floor, with or without site notes", () => {
    for (const siteNotes of [true, false])
      expect(runOpensShop({ provider: "scripted", floor: "explore", siteNotes, list })).toBe(true);
  });
  it("opens the shop before the scripted floors that know its search address", () => {
    expect(runOpensShop({ provider: "scripted", floor: "search", siteNotes: true, list })).toBe(
      false,
    );
  });
  it("opens both shops before the two-shop scenario, whose first y would answer only one", () => {
    expect(
      runOpensShop({ provider: "openai", floor: "search", siteNotes: true, list: false }),
    ).toBe(false);
  });
});

// docs/specs/agent-tools-core.md behaviour 11: the fixed prompt a profile sends with every
// request, in characters and in the bench's tokens (four characters each).
describe("fixedPrompt", () => {
  it("counts the tool definitions as JSON and the system text", () => {
    const tools = [{ name: "t", description: "d", inputSchema: { type: "object" } }];
    const json = JSON.stringify(tools).length;
    expect(fixedPrompt(tools, "abcd")).toEqual({
      toolChars: json,
      instructionChars: 4,
      chars: json + 4,
      tokens: Math.round((json + 4) / 4),
    });
  });
});
