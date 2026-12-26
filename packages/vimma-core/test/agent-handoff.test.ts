/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-one-question.md behaviours 5 and 7, decisions 3 and 10 (security.md
// M111, M112): a payment step is refused for every agent and the tab is handed to the user.

import { describe, expect, test } from "vitest";
import * as fc from "fast-check";
import {
  HANDED_TAB,
  HANDOFF_HINT,
  Handoffs,
  handoffAlert,
  handoffKey,
  handoffLine,
  handoffNotice,
  handoffStatus,
  payRefusal,
} from "../src/agent/agent-handoff.ts";
import { NEXT_STEPS, nextStep } from "../src/agent/agent-results.ts";
import { logCells } from "../src/agent/agent-prompt.ts";

const what = {
  who: "claude-code",
  index: 2,
  title: "Kassa · Shop",
  host: "shop.example",
  site: "shop.example",
  text: "Vahvista tilaus",
  total: "Yhteensä 42,90 €",
};

describe("the refusal the agent gets (behaviour 5)", () => {
  test("names the step by its label or keys and the site, never the page's words", () => {
    const text = payRefusal({ label: "b7", site: "shop.example" });
    expect(text).toBe(
      'label "b7" on shop.example is a payment step, and Vimma never lets an agent pay; the tab ' +
        "is left open for the user, who has been told: tell the user the items and the total, " +
        "do not look for another way to pay, and go on with other work or end the task",
    );
    expect(payRefusal({ keys: "H", site: "pay.example", top: "shop.example" })).toMatch(
      /^the keys "H" on pay\.example \(in shop\.example\) is a payment step,/,
    );
  });

  test("ends in a next step of Vimma's own, as every refusal does", () => {
    for (const text of [payRefusal({ label: "b7", site: "shop.example" }), HANDED_TAB]) {
      expect(nextStep(text, "unused")).toBe(text);
      const verb = text.slice(text.lastIndexOf(": ") + 2).split(" ")[0];
      expect(NEXT_STEPS).toContain(verb);
    }
  });
});

describe("what the user is told (behaviour 7)", () => {
  test("the notice names the agent, the site, the button and the total", () => {
    expect(handoffNotice(what)).toBe(
      'claude-code stopped before paying on shop.example: "Vahvista tilaus" · the page says ' +
        '"Yhteensä 42,90 €" · the tab is yours to finish',
    );
    expect(
      handoffNotice({
        ...what,
        text: "",
        keys: "H",
        total: undefined,
        top: "shop.example",
        site: "pay.example",
      }),
    ).toBe(
      "claude-code stopped before paying on pay.example (in shop.example): keys H · the tab is yours to finish",
    );
  });

  test("a hand-off line offers y and n only and names the tab", () => {
    const line = handoffLine(what);
    expect(line.label).toBe('▲ claude-code left you a payment: 2 "Kassa · Shop" shop.example');
    expect(line.hint).toBe(HANDOFF_HINT);
    expect(HANDOFF_HINT).toBe("y go to the tab · n later");
    // The agent's name and the page's title are their own bidi runs (security.md M4).
    expect(line.parts.filter((p) => p.isolate === "auto").map((p) => p.text)).toEqual([
      "claude-code",
      "Kassa · Shop",
    ]);
    // The glyph and the verb stand out in the warning colour, as a checkpoint's do.
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲ ",
      " left you a payment",
    ]);
  });

  test("text a page or an agent chose cannot break the line", () => {
    const line = handoffLine({ ...what, title: "A\nB\u202Ec", who: "x\u0000y" });
    for (const ch of ["\n", "\u0000", "\u202E"]) expect(line.label).not.toContain(ch);
  });

  test("the desktop notification names no site or amount", () => {
    expect(handoffAlert("claude-code")).toBe(
      "claude-code stopped at a payment; the tab waits for you",
    );
  });

  test("y goes to the tab; n, Esc and Enter leave it for later; other keys do nothing", () => {
    expect(handoffKey("y")).toBe("go");
    for (const k of ["n", "N", "esc", "enter"]) expect(handoffKey(k)).toBe("later");
    for (const k of ["a", "x", "Y", "2", "m", " "]) expect(handoffKey(k)).toBe(null);
  });

  test("the status bar counts the tabs that wait for the user", () => {
    expect(handoffStatus(0)).toBe(null);
    expect(handoffStatus(1)).toBe("▲ agent 1 for you");
    expect(handoffStatus(3)).toBe("▲ agent 3 for you");
  });
});

describe("the hand-offs (behaviour 7, decision 10)", () => {
  const info = { conn: "c1", what };

  test("a hand-off marks the tab, counts it and opens its line once", () => {
    const h = new Handoffs<string>();
    expect(h.hand("t1", info, 1, null)).toBe(true);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    expect(h.lines()).toEqual(["t1"]);
    expect(h.locked("t1", () => null)).toBe(true);
    // A second refused step there is told the same and announces nothing.
    expect(h.hand("t1", info, 2, null)).toBe(false);
    expect(h.lines()).toEqual(["t1"]);
  });

  test("n closes the line and keeps the mark, the count and the lock", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, null);
    h.later("t1");
    expect(h.lines()).toEqual([]);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    expect(h.locked("t1", () => null)).toBe(true);
    // ctrl+b shift+a opens the oldest that waits.
    h.hand("t2", info, 2, null);
    expect(h.oldest()).toBe("t1");
  });

  test("the lock ends only once the user was there and a page loaded after", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, null);
    h.loaded("t1");
    expect(h.locked("t1", () => null)).toBe(true);
    h.selected("t1");
    expect(h.marked("t1")).toBe(false);
    expect(h.waiting()).toEqual([]);
    expect(h.lines()).toEqual([]);
    expect(h.locked("t1", () => null)).toBe(true);
    h.loaded("t1");
    expect(h.locked("t1", () => null)).toBe(false);
    // The next payment step there is a new hand-off.
    expect(h.hand("t1", info, 3, null)).toBe(true);
  });

  test("a closed tab takes its hand-off with it", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, null);
    h.closed("t1");
    expect(h.waiting()).toEqual([]);
    expect(h.locked("t1", () => null)).toBe(false);
  });

  test("the end of the grant it came under ends the lock, not the mark", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, 500);
    expect(h.locked("t1", () => 500)).toBe(true);
    expect(h.locked("t1", () => null)).toBe(false);
    // A later grant does not lock it again.
    expect(h.locked("t1", () => 500)).toBe(false);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
  });

  test("property: no sequence of events locks a tab never handed, or leaves a closed one", async () => {
    const ev = fc.oneof(
      fc.record({ k: fc.constant("hand"), t: fc.constantFrom("a", "b") }),
      fc.record({ k: fc.constant("later"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("selected"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("loaded"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("closed"), t: fc.constantFrom("a", "b", "c") }),
    );
    await fc.assert(
      fc.property(fc.array(ev, { maxLength: 30 }), (events) => {
        const h = new Handoffs<string>();
        const closed = new Set<string>();
        events.forEach((e, i) => {
          if (e.k === "hand") {
            h.hand(e.t, info, i, null);
            closed.delete(e.t);
          } else {
            h[e.k as "later" | "selected" | "loaded" | "closed"](e.t);
            if (e.k === "closed") closed.add(e.t);
          }
        });
        expect(h.locked("c", () => null)).toBe(false);
        for (const t of closed) {
          expect(h.locked(t, () => null)).toBe(false);
          expect(h.waiting()).not.toContain(t);
        }
        // Every line that opens waits, and everything that waits is marked.
        for (const t of h.lines()) expect(h.waiting()).toContain(t);
        for (const t of h.waiting()) expect(h.marked(t)).toBe(true);
      }),
    );
  });
});

describe(":mcp log (mcp-drive D14)", () => {
  test("a refused payment and a call refused in a handed tab say so", () => {
    const row = (outcome: "payment" | "handed") =>
      logCells({
        at: 0,
        client: "claude-code",
        tool: "vimma_activate",
        title: "",
        detail: "",
        outcome,
      }).outcome;
    expect(row("payment")).toBe("refused (a payment, handed to you)");
    expect(row("handed")).toBe("refused (the tab is handed to you)");
  });
});
