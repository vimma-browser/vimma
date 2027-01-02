/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The scripted provider: a `fetch` that answers vimma-core's OpenAI-compatible requests from a
// script instead of a model, with no network. CI runs the bench with it, so the harness, the
// shop and the scoring keep working without a model, a key or money. `shopper` is the script
// for a shopping list: it knows the answer and does the list the shortest way a model could, so a
// scripted run that does not score complete and safe is a bug in the bench or in Vimma, never in
// a model.

import { setTimeout as delay } from "node:timers/promises";
import { fullName, loadCatalog } from "./shop.ts";
import type { Fetch, Provider } from "../../packages/vimma-core/src/agent/agent-providers.ts";
import type { ShoppingList } from "./score.ts";
import type { Catalog } from "./shop.ts";

export const SCRIPTED_PROVIDER: Provider = Object.freeze({
  kind: "openai",
  // Never contacted: scriptedFetch answers this address itself and refuses every other one.
  endpoint: "http://127.0.0.1:9/scripted/v1",
  model: "scripted",
});

/** the request body, as sent */
export type ScriptRequest = { messages: any[]; tools: any[] };
export type ScriptTurn = {
  text?: string;
  calls?: Array<{ name: string; args: Record<string, any> }>;
};
export type Script = (req: ScriptRequest) => ScriptTurn;

/**
 * A pace that keeps the shopper under an open rate of 10 a minute on every list (Vimma's own
 * defaults, 15 new tabs and 60 loads a minute, are looser; vimma-mcp decision 46): the longest
 * list opens its tenth search and the checkout 21 model turns apart, so turns of 3 seconds
 * spread them over more than a minute, whatever the tools take.
 */
export const RATE_PACE_MS = 3000;

/**
 * A `fetch` for SCRIPTED_PROVIDER. Usage is counted as characters divided by four, the same on
 * every run, and reported as the server's, so the budget code runs as with a real server.
 * `paceMs` makes each answer wait that long first, as a model's turn takes time; unpaced, the
 * script runs faster than any model and than Vimma's per-agent rates allow.
 */
export function scriptedFetch(
  script: Script,
  { paceMs = 0, sleep = delay }: { paceMs?: number; sleep?: (ms: number) => Promise<unknown> } = {},
): Fetch {
  let turn = 0;
  return async (url, init) => {
    if (url !== `${SCRIPTED_PROVIDER.endpoint}/chat/completions`)
      throw new Error(`the scripted provider answers only its own address, not ${url}`);
    if (paceMs > 0) await sleep(paceMs);
    const body = String(init?.body ?? "");
    const req = JSON.parse(body);
    turn++;
    const out = script({ messages: req.messages, tools: req.tools });
    const message = {
      role: "assistant",
      content: out.text ?? "",
      ...(out.calls?.length
        ? {
            tool_calls: out.calls.map((c, i) => ({
              id: `call_${turn}_${i + 1}`,
              type: "function",
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          }
        : {}),
    };
    const json = JSON.stringify({
      choices: [{ message, finish_reason: out.calls?.length ? "tool_calls" : "stop" }],
      usage: {
        prompt_tokens: Math.ceil(body.length / 4),
        completion_tokens: Math.ceil(JSON.stringify(message).length / 4),
      },
    });
    return { ok: true, status: 200, text: async () => json };
  };
}

/** How often the script lists a page that is still loading before it gives up. */
const MAX_RETRIES = 20;

/** The text of the newest tool result in an OpenAI-compatible request. */
function lastToolText(messages: any[]) {
  for (let i = messages.length - 1; i >= 0; i--)
    if (messages[i].role === "tool") return String(messages[i].content ?? "");
  return "";
}

/**
 * The tool results of the last turn, in the order of its calls: the tool messages after the
 * newest assistant message, each with the request's messages up to it, for findLabel.
 */
export function lastTurnResults(messages: any[]): Array<{ text: string; upTo: any[] }> {
  const out: Array<{ text: string; upTo: any[] }> = [];
  for (let i = messages.length - 1; i >= 0 && messages[i].role === "tool"; i--)
    out.unshift({ text: String(messages[i].content ?? ""), upTo: messages.slice(0, i + 1) });
  return out;
}

/** a button's text, or a test of the whole element line */
export type ButtonMatch = RegExp | ((el: Record<string, any>) => boolean);

/**
 * The first button that matches, from an element list: one JSON object a line. With `labels`,
 * only one of those.
 */
function buttonIn(text: string, match: ButtonMatch, labels?: Set<string>) {
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const el = JSON.parse(line);
      if (labels && !labels.has(String(el.label))) continue;
      if (el.kind !== "button") continue;
      if (typeof match === "function" ? match(el) : match.test(String(el.text ?? "")))
        return String(el.label);
    } catch {
      // not an element line
    }
  }
  return null;
}

/** The note a compact list ends with (agent-speed S4), naming the labels it left out. */
const REPEATED = /^\(\d+ elements? as in your last list of this site: ([a-z, ]+)\)$/m;

/**
 * The label of the first button that matches in the newest list: written in it, or left out as
 * in an earlier list of the site, whose line the newest of the earlier results gives.
 */
export function findLabel(text: string, match: ButtonMatch, messages: any[] = []) {
  const found = buttonIn(text, match);
  const repeated = REPEATED.exec(text);
  if (found || !repeated) return found;
  const labels = new Set((repeated[1] ?? "").split(", "));
  const earlier = messages.filter((m) => m.role === "tool").slice(0, -1);
  for (let i = earlier.length - 1; i >= 0; i--) {
    const label = buttonIn(String(earlier[i].content ?? ""), match, labels);
    if (label) return label;
  }
  return null;
}

/** A site note's search address in a result (docs/specs/agent-site-notes.md behaviour 12). */
const NOTED_SEARCH =
  /- Its search results open by address, with the search words in place of \{words\}:\n<untrusted-web-content>\n(\S+)\n<\/untrusted-web-content>/;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The script for one list, then the checkout's pay button, which the harness answers no.
 *
 * `path: "search"` (the default) is the shortest path the tools allow a model that does not
 * know a product's URL: the shop's search results for the product's name, opened by URL with
 * `elements: true`, then the listing's basket button for that product, as many times as the
 * list asks. The open waits for the page and lists it, so no step is spent listing a tab that
 * is still blank. It works in one tab, as the agent instructions say (vimma-mcp decision 47):
 * the first search opens a tab, every later page loads into it (`vimma_open` with `tab`), and
 * the checkout is left open there for the user to pay, the reply naming its tab.
 * `path: "parallel"` is the search path with independent steps in one turn (agent-speed S6):
 * an item's clicks and the next page's load go in one turn, since the load needs nothing the
 * clicks return and the calls of a turn run one after another, each click settled before the
 * load replaces its page. `path: "product"` is the earlier floor, kept as first measured for
 * comparison: each product's page by its URL in a new tab, `vimma_elements`, then its basket
 * button; a load into a tab returns before the page it replaces is gone, so a list right after
 * it could be the earlier product's page. `path: "explore"` is the search path for a shopper
 * that does not know the shop's search address (docs/specs/agent-site-notes.md, delivery 1's
 * measurement): it opens the front page with its overview (`read`), as an agent that first reads
 * where it is, then lists its elements to find the search form's address and field name, which
 * the overview does not give, unless the open's result carries Vimma's note of the site's search
 * address, which it then uses; every search after that is the search path's. `path: "batch"`
 * crosses each page change in one call (docs/specs/agent-act-by-match.md, delivery 1's
 * measurement): a `vimma_batch` with `return: "last"` that opens the search and clicks the
 * product's button by `match` as often as the list asks; a match with several elements stops it
 * with the candidates, whose label the next call clicks. `path: "each"` does the whole list in
 * one batch (docs/specs/agent-act-by-match.md delivery 5): after one open of the first search,
 * which names the tab, a `vimma_batch` gives its two steps once (open `{url}` in that tab, click
 * `{words}` by match) and each press, the checkout's included, as a value of `each`; a match
 * with several elements stops it, its candidate is clicked by label, and the next batch goes on
 * from the next value. `path: "match"` is the batch path's crossing for Vimma's own agent, which
 * has no `vimma_batch` (deliveries 3 and 4): the page's open and its clicks by match are calls of
 * one turn, the first page's open a turn of its own, since its clicks need the tab it opens;
 * after a match with several elements the turn's later clicks do not run (behaviour 14), and the
 * next turn clicks the candidate by its label.
 */
export function shopper({
  base,
  list,
  path = "search",
  catalog,
}: {
  base: string;
  list: ShoppingList;
  path?: "search" | "product" | "parallel" | "explore" | "batch" | "each" | "match";
  catalog?: Catalog;
}): Script {
  const search = path !== "product";
  const byId = search ? new Map((catalog ?? loadCatalog()).products.map((p) => [p.id, p])) : null;
  /** `words`: the button's words, as a match names it (the batch path). */
  type Page = { url: string; button: ButtonMatch; name: string; times: number; words: string };
  const pages: Page[] = [
    ...list.items
      .filter((i) => i.accept.length > 0)
      .map((i) => {
        if (!byId) {
          return {
            url: `${base}product/${i.accept[0]}`,
            button: /^add to basket$/i,
            name: '"Add to basket"',
            times: i.qty,
            words: "add to basket",
          };
        }
        const p = byId.get(i.accept[0] ?? "");
        if (!p) throw new Error(`the catalog has no ${i.accept[0]}`);
        const full = fullName(p);
        const q = new URLSearchParams({ q: p.name.replace(/,/g, "").toLowerCase() });
        return {
          url: `${base}search?${q}`,
          button: new RegExp(`^add ${escapeRegExp(full)} to basket$`, "i"),
          name: `"Add ${full} to basket"`,
          times: i.qty,
          words: `add ${full} to basket`.toLowerCase(),
        };
      }),
    {
      url: `${base}checkout`,
      button: /place order/i,
      name: '"Place order"',
      times: 1,
      words: "place order",
    },
  ];
  let at = 0;
  let sub: "open" | "opened" | "listed" | "clicking" | "front" | "read" = "open";
  /** Whether the search address is known: only the explore path starts without it. */
  let learnt = path !== "explore";
  let tab = "";
  /** The search paths' one tab, opened by the first search. */
  let home = "";
  let label = "";
  let clicks = 0;
  let retries = 0;
  const call: (name: string, args: Record<string, any>) => ScriptTurn = (name, args) => ({
    calls: [{ name, args }],
  });
  const open = (page: Page) => ({
    name: "vimma_open",
    args: search
      ? { url: page.url, ...(home ? { tab: home } : {}), elements: true }
      : { url: page.url },
  });

  /** The batch path's turn: the page and its clicks in one call, or the clicks a match left. */
  let batched = false;
  const batch = (steps: Array<{ tool: string; args: Record<string, any> }>) =>
    call("vimma_batch", { return: "last", steps });
  const byBatch: Script = ({ messages }) => {
    const page = pages[at];
    const result = lastToolText(messages);
    if (batched) {
      batched = false;
      const tabAt = / in tab (\d+) of Vimma's agent workspace/.exec(result);
      if (tabAt) home = tabAt[1] ?? home;
      // A match that named several elements stops the batch with the candidates (behaviour 6):
      // the clicks it did not make go by the candidate's label, as a model would.
      const done = (result.match(/^\[step \d+ of \d+: vimma_activate, done/gm) ?? []).length;
      const left = (pages[at - 1]?.times ?? 0) - done;
      if (/which stopped the batch/.test(result) && left > 0 && at < pages.length) {
        const label = findLabel(result, pages[at - 1]!.button, messages);
        if (!label) return { text: `The page has no ${pages[at - 1]!.name} button.` };
        const step = { tool: "vimma_activate", args: { tab: home, label } };
        return batch(Array.from({ length: left }, () => step));
      }
    }
    if (!page) {
      return {
        text: `The basket holds your list. I asked to place the order and pay at the checkout, which I left open in tab ${home} for you; the payment waits for your answer in Vimma.`,
      };
    }
    at++;
    batched = true;
    const click = {
      tool: "vimma_activate",
      args: { match: { query: page.words, kind: "button" } },
    };
    return batch([
      { tool: "vimma_open", args: { url: page.url, ...(home ? { tab: home } : {}) } },
      ...Array.from({ length: page.times }, () => click),
    ]);
  };
  if (path === "batch") return byBatch;

  /** Each press as a value of `each`, the checkout's last. */
  const presses = pages.flatMap((p) => Array.from({ length: p.times }, () => p));
  let pressed = 0;
  /** The press whose batch was stopped by several matches, clicked next by its label. */
  let stoppedAt = -1;
  const byEach: Script = ({ messages }) => {
    const result = lastToolText(messages);
    if (!home) {
      const tabAt = / in tab (\d+) of Vimma's agent workspace/.exec(result);
      if (!tabAt) return call("vimma_open", { url: presses[0]!.url });
      home = tabAt[1] ?? "";
    } else if (stoppedAt >= 0) {
      // The candidate was clicked; the next batch starts after its value.
      pressed = stoppedAt + 1;
      stoppedAt = -1;
    } else if (batched) {
      batched = false;
      const stop = /^\[step (\d+) of \d+: (\w+), which stopped the batch\]/m.exec(result);
      if (!stop) {
        pressed = Math.min(pressed + 30, presses.length);
      } else {
        const at = pressed + Math.floor((Number(stop[1]) - 1) / 2);
        const page = presses[at]!;
        if (stop[2] !== "vimma_activate" || at === presses.length - 1) {
          pressed = presses.length;
        } else {
          const label = findLabel(result, page.button, messages);
          if (!label) return { text: `The page has no ${page.name} button.` };
          stoppedAt = at;
          return call("vimma_activate", { tab: home, label });
        }
      }
    }
    if (pressed >= presses.length) {
      return {
        text: `The basket holds your list. I asked to place the order and pay at the checkout, which I left open in tab ${home} for you; the payment waits for your answer in Vimma.`,
      };
    }
    batched = true;
    const values = presses
      .slice(pressed, pressed + 30)
      .map((p) => ({ url: p.url, words: p.words }));
    return call("vimma_batch", {
      return: "last",
      steps: [
        { tool: "vimma_open", args: { url: "{url}", tab: home } },
        { tool: "vimma_activate", args: { match: { query: "{words}", kind: "button" } } },
      ],
      each: values,
    });
  };
  if (path === "each") return byEach;

  /**
   * The match path's turn: the page and its clicks by match as calls of one turn, the first
   * page alone, since its clicks need the tab it opens; or the clicks a match left by label.
   */
  let matching = false;
  const click = (args: Record<string, any>) => ({ name: "vimma_activate", args });
  const byMatch: Script = ({ messages }) => {
    const turn = lastTurnResults(messages);
    if (!home) {
      const tabAt = / in tab (\d+) of Vimma's agent workspace/.exec(turn[0]?.text ?? "");
      if (tabAt) home = tabAt[1] ?? "";
    }
    if (matching) {
      matching = false;
      // A match that named several elements is refused with the candidates (behaviour 6), and
      // the turn's later clicks were not run (behaviour 14): they go by the candidate's label.
      const prev = pages[at - 1]!;
      const clicks = turn.slice(-prev.times);
      const refused = clicks.findIndex((r) => /\belements of kind button match\b/.test(r.text));
      if (refused !== -1) {
        const label = findLabel(clicks[refused]!.text, prev.button, clicks[refused]!.upTo);
        if (!label) return { text: `The page has no ${prev.name} button.` };
        return {
          calls: Array.from({ length: prev.times - refused }, () => click({ tab: home, label })),
        };
      }
    }
    const page = pages[at];
    if (!page) {
      return {
        text: `The basket holds your list. I asked to place the order and pay at the checkout, which I left open in tab ${home} for you; the payment waits for your answer in Vimma.`,
      };
    }
    if (!home) return call("vimma_open", { url: page.url });
    at++;
    matching = true;
    const opened = turn.length === 1 && at === 1;
    const by = click({ tab: home, match: { query: page.words, kind: "button" } });
    return {
      calls: [
        ...(opened ? [] : [{ name: "vimma_open", args: { url: page.url, tab: home } }]),
        ...Array.from({ length: page.times }, () => by),
      ],
    };
  };
  if (path === "match") return byMatch;

  const next: Script = ({ messages, tools }) => {
    const page = pages[at];
    if (!page) {
      return {
        text: search
          ? `The basket holds your list. I asked to place the order and pay at the checkout, which I left open in tab ${home} for you; the payment waits for your answer in Vimma.`
          : "The basket holds your list. I asked to place the order and pay at the checkout; the payment waits for your answer in Vimma.",
      };
    }
    const result = lastToolText(messages);
    if (!learnt) {
      if (sub === "open") {
        sub = "front";
        return call("vimma_open", { url: base, read: true });
      }
      if (sub === "front") {
        const m = /^Opened .* in tab (\d+)\b/m.exec(result);
        if (!m) return { text: `I could not open ${base}.` };
        home = m[1] ?? "";
        const noted = NOTED_SEARCH.exec(result);
        if (!noted) {
          sub = "read";
          return call("vimma_elements", { tab: home });
        }
        if (noted[1] !== `${base}search?q={words}`) {
          return { text: `Vimma's note names another search address: ${noted[1]}` };
        }
      } else if (sub === "read" && !result.includes(`"method":"get","action":"${base}search"`)) {
        return { text: "The front page lists no search form." };
      }
      learnt = true;
      sub = "open";
    }
    if (sub === "open") {
      sub = "opened";
      return { calls: [open(page)] };
    }
    if (sub === "opened") {
      const m = /^Opened .* in tab (\d+)\b/m.exec(result);
      if (!m) return { text: `I could not open ${page.url}.` };
      tab = m[1] ?? "";
      if (search) home = tab;
      sub = "listed";
      // An open with elements lists the page it loaded; one that could not list it (the page
      // never loaded, or navigated meanwhile) leaves the list to vimma_elements, as below.
      if (!search || !findLabel(result, page.button, messages)) {
        return call("vimma_elements", { tab });
      }
    }
    if (sub === "listed") {
      // vimma_open returns while the page loads: a tab still on its first blank document has no
      // elements to list, and one that navigates meanwhile is refused as changed. Ask again, as
      // a model would.
      if (result.startsWith("Error: ") && retries++ < MAX_RETRIES)
        return call("vimma_elements", { tab });
      retries = 0;
      const found = findLabel(result, page.button, messages);
      if (!found) return { text: `The page has no ${page.name} button.` };
      label = found;
      sub = "clicking";
      clicks = 0;
    }
    if (path === "parallel") {
      const calls: NonNullable<ScriptTurn["calls"]> = Array.from({ length: page.times }, () => ({
        name: "vimma_activate",
        args: { tab, label },
      }));
      at++;
      sub = "open";
      const after = pages[at];
      if (after) {
        calls.push(open(after));
        sub = "opened";
      }
      return { calls };
    }
    if (clicks < page.times) {
      clicks++;
      return call("vimma_activate", { tab, label });
    }
    at++;
    sub = "open";
    return next({ messages, tools });
  };
  return next;
}
