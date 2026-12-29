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
  paidWriteNotice,
  paidWriteRefusal,
  secretRefusal,
  SHOWN,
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

// Decision 7 (security.md M128): a write through a service that reads as paying is refused for
// every agent in every mode, and the user is told; it has no tab to hand over.
describe("the refusal of a write that pays (decision 7)", () => {
  test("names the service and the agent's own operation id, never the description's words", () => {
    const text = paidWriteRefusal({ service: "shop", operation: "post-api-pay" });
    expect(text).toBe(
      'shop\'s operation "post-api-pay" reads as a payment, and Vimma never lets an agent pay; ' +
        "nothing was sent, and the user has been told: tell the user the items and the total, " +
        "who pays on the site themselves, do not look for another way to pay, and go on with " +
        "other work or end the task",
    );
    expect(paidWriteRefusal({ service: "shop", operation: "x", item: 3 })).toMatch(
      /^calls\[3\]: shop's operation "x" reads as a payment, .* the whole batch was not sent/,
    );
    // An id the agent wrote is one line, cut, with nothing that draws differently.
    expect(paidWriteRefusal({ service: "shop", operation: "a\u202Eb\nc".padEnd(90, "x") })).toMatch(
      /^shop's operation "a b cx+…" reads/,
    );
    expect(nextStep(text, "unused")).toBe(text);
    const verb = text.slice(text.lastIndexOf(": ") + 2).split(" ")[0];
    expect(NEXT_STEPS).toContain(verb);
  });

  test("the user's notice names the agent and the service, and says nothing was sent", () => {
    // It says what was refused and that nothing was sent, and asks nothing of the user: the
    // payment was the agent's idea, which a page may have given it (the review of delivery 8).
    expect(paidWriteNotice({ who: "claude-code", service: "shop", site: "shop.example" })).toBe(
      "claude-code's write through shop (shop.example) reads as a payment, so nothing was " +
        "sent: Vimma never lets an agent pay",
    );
    expect(paidWriteNotice({ who: "codex", service: "billing", site: "" })).toBe(
      "codex's write through billing reads as a payment, so nothing was sent: Vimma never lets " +
        "an agent pay",
    );
  });
});

// Behaviour 6, decision 6 (security.md M116): a send whose form holds a password, card number,
// one-time code or file the user entered is refused and handed over like a payment.
describe("the refusal of a secret send (behaviour 6)", () => {
  test("names the step by its label or keys and the site, and what only the user may send", () => {
    expect(secretRefusal({ label: "d", site: "example.com", kind: "secret" })).toBe(
      'label "d" on example.com sends a form that holds a password, card number or one-time ' +
        "code, which only the user can have entered, and Vimma never lets an agent send one; " +
        "the tab is left open for the user, who has been told: tell the user what is left to " +
        "send there, and go on with other work or end the task",
    );
    expect(
      secretRefusal({ label: "f", site: "files.example", top: "shop.example", kind: "file" }),
    ).toMatch(
      /^label "f" on files\.example \(in shop\.example\) sends a form that holds a file, which only the user can have chosen, and Vimma never lets an agent send one;/,
    );
    expect(secretRefusal({ label: 'a"\u202Eb', site: "x.example", kind: "secret" })).toMatch(
      /^label "a" b" on x\.example sends/,
    );
  });

  test("ends in a next step of Vimma's own, as every refusal does", () => {
    for (const kind of ["secret", "file"] as const) {
      const text = secretRefusal({ label: "d", site: "example.com", kind });
      expect(nextStep(text, "unused")).toBe(text);
      const verb = text.slice(text.lastIndexOf(": ") + 2).split(" ")[0];
      expect(NEXT_STEPS).toContain(verb);
    }
  });

  test("the notice, the line and the desktop notification say a form waits, not a payment", () => {
    const form = {
      who: "claude-code",
      index: 3,
      title: "Sign in · Example",
      host: "example.com",
      site: "example.com",
      text: "Log in",
      kind: "secret" as const,
    };
    expect(handoffNotice(form)).toBe(
      'claude-code stopped before sending a password, card number or one-time code on example.com: "Log in" · the tab is yours to finish',
    );
    expect(handoffNotice({ ...form, kind: "file" })).toBe(
      'claude-code stopped before sending a file on example.com: "Log in" · the tab is yours to finish',
    );
    const line = handoffLine(form);
    expect(line.label).toBe(
      '▲ claude-code left you a form to send: 3 "Sign in · Example" example.com',
    );
    expect(line.hint).toBe(HANDOFF_HINT);
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲ ",
      " left you a form to send",
    ]);
    expect(handoffAlert("claude-code", "secret")).toBe(
      "claude-code stopped at a form to send; the tab waits for you",
    );
    expect(handoffAlert("claude-code", "file")).toBe(
      "claude-code stopped at a form to send; the tab waits for you",
    );
    // A payment's texts are unchanged when no kind is given.
    expect(handoffAlert("claude-code", "payment")).toBe(handoffAlert("claude-code"));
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

  // Review of M112: the agent's name and keys are the agent's own text, cut and cleaned as the
  // page's are, zero-width characters included.
  test("the agent's name and keys are cut and carry no zero-width character", () => {
    const long = "x".repeat(200);
    const notice = handoffNotice({ ...what, who: `a\u200Bb${long}`, text: "", keys: long });
    expect(notice).not.toContain("\u200B");
    expect(notice.length).toBeLessThan(200);
    expect(handoffAlert(`a\u2060b${long}`).length).toBeLessThan(100);
    expect(handoffAlert("a\uFEFFb")).toBe("ab stopped at a payment; the tab waits for you");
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
  const granted = () => true;
  const none = () => false;

  test("a hand-off marks the tab, counts it and opens its line once", () => {
    const h = new Handoffs<string>();
    expect(h.hand("t1", info, 1, true)).toBe(true);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    expect(h.lines()).toEqual(["t1"]);
    expect(h.locked("t1", granted)).toBe(true);
    // A second refused step there is told the same and announces nothing.
    expect(h.hand("t1", info, 2, true)).toBe(false);
    expect(h.lines()).toEqual(["t1"]);
  });

  test("n closes the line and keeps the mark, the count and the lock", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, true);
    h.later("t1");
    expect(h.lines()).toEqual([]);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    expect(h.locked("t1", granted)).toBe(true);
    // ctrl+b shift+a opens the oldest that waits.
    h.hand("t2", info, 2, true);
    expect(h.oldest()).toBe("t1");
  });

  // Review of M112: the payment's own redirects (3-D Secure, a review page) load while the user
  // is still on the tab, so the lock lasts until the user has left the tab after a load.
  test("the lock ends once the user was there, a page loaded, and the user left", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, true);
    h.loaded("t1");
    h.left("t1");
    expect(h.locked("t1", granted)).toBe(true);
    h.selected("t1");
    expect(h.marked("t1")).toBe(false);
    expect(h.waiting()).toEqual([]);
    expect(h.lines()).toEqual([]);
    expect(h.locked("t1", granted)).toBe(true);
    h.left("t1");
    expect(h.locked("t1", granted), "leaving before any load keeps it").toBe(true);
    h.selected("t1");
    h.loaded("t1");
    expect(h.locked("t1", granted), "a load while the user is there keeps it").toBe(true);
    h.loaded("t1");
    expect(h.locked("t1", granted)).toBe(true);
    h.left("t1");
    expect(h.locked("t1", granted)).toBe(false);
    // The next payment step there is a new hand-off.
    expect(h.hand("t1", info, 3, true)).toBe(true);
    expect(h.locked("t1", granted)).toBe(true);
  });

  test("a closed tab takes its hand-off with it", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, true);
    h.closed("t1");
    expect(h.waiting()).toEqual([]);
    expect(h.locked("t1", granted)).toBe(false);
  });

  // Review of M112: a session's reconnect or a new grant keeps the lock; only no agent holding a
  // grant any more ends it, since every step then asks the user.
  test("the lock lasts while any agent holds a grant, and ends when none does", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, true);
    expect(h.locked("t1", granted)).toBe(true);
    expect(h.locked("t1", none)).toBe(false);
    // A later grant does not lock it again.
    expect(h.locked("t1", granted)).toBe(false);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    // A hand-off made without a grant stays locked until the user was there.
    h.hand("t2", info, 2, false);
    expect(h.locked("t2", none)).toBe(true);
  });

  // Review of M112: a tab whose lock ended is handed over anew at its next payment step.
  test("a payment step in a tab whose lock ended hands it over again", () => {
    const h = new Handoffs<string>();
    h.hand("t1", info, 1, true);
    expect(h.locked("t1", none)).toBe(false);
    expect(h.hand("t1", info, 2, true)).toBe(true);
    expect(h.locked("t1", granted)).toBe(true);
    expect(h.lines()).toEqual(["t1"]);
    // So is one the user visited and that has not ended yet: it is marked again.
    h.selected("t1");
    expect(h.hand("t1", info, 3, true)).toBe(true);
    expect(h.marked("t1")).toBe(true);
  });

  test("property: no sequence of events locks a tab never handed, or leaves a closed one", async () => {
    const ev = fc.oneof(
      fc.record({ k: fc.constant("hand"), t: fc.constantFrom("a", "b") }),
      fc.record({ k: fc.constant("later"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("selected"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("loaded"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("left"), t: fc.constantFrom("a", "b", "c") }),
      fc.record({ k: fc.constant("closed"), t: fc.constantFrom("a", "b", "c") }),
    );
    await fc.assert(
      fc.property(fc.array(ev, { maxLength: 30 }), (events) => {
        const h = new Handoffs<string>();
        const closed = new Set<string>();
        events.forEach((e, i) => {
          if (e.k === "hand") {
            h.hand(e.t, info, i, true);
            closed.delete(e.t);
            // A hand-off always locks, whatever came before.
            expect(h.locked(e.t, granted)).toBe(true);
          } else {
            h[e.k as "later" | "selected" | "loaded" | "left" | "closed"](e.t);
            if (e.k === "closed") closed.add(e.t);
          }
        });
        expect(h.locked("c", granted)).toBe(false);
        for (const t of closed) {
          expect(h.locked(t, granted)).toBe(false);
          expect(h.waiting()).not.toContain(t);
        }
        // Every line that opens waits, and everything that waits is marked.
        for (const t of h.lines()) expect(h.waiting()).toContain(t);
        for (const t of h.waiting()) expect(h.marked(t)).toBe(true);
      }),
    );
  });
});

// docs/specs/agent-one-question.md behaviour 8 (security.md M19): under a grant vimma_show is a
// hand-off that marks the tab and offers its line, and locks nothing, since nothing was refused.
describe("a page shown under a grant (behaviour 8)", () => {
  const page = {
    kind: "show" as const,
    who: "claude-code",
    index: 2,
    title: "Pricing · Example",
    host: "example.com",
    site: "example.com",
    url: "https://example.com/pricing?plan=team#top",
  };
  const shown = { conn: "c1", what: page };
  const paid = { conn: "c1", what };
  const granted = () => true;

  test("the agent is told at once that the user was told and the tab is marked", () => {
    expect(SHOWN).toBe("the user has been told; the tab is marked for them");
  });

  test("the line says the agent has a page, names the tab and its address, and offers y and n", () => {
    const line = handoffLine(page);
    expect(line.label).toBe(
      '◇ claude-code has a page for you: 2 "Pricing · Example" example.com/pricing',
    );
    expect(line.hint).toBe(HANDOFF_HINT);
    // Nothing was refused: no part in the warning colour.
    expect(line.parts.filter((p) => p.warn)).toEqual([]);
    expect(line.parts.filter((p) => p.isolate === "auto").map((p) => p.text)).toEqual([
      "claude-code",
      "Pricing · Example",
    ]);
    // As the show question did (security.md M96): a page on a site the task has not used, or
    // that asks for a password or a card, says so in the warning colour.
    const warned = handoffLine({
      ...page,
      offTask: true,
      secrets: { password: true, card: false },
    });
    expect(warned.label).toBe(
      '◇ claude-code has a page for you: 2 "Pricing · Example" example.com/pricing' +
        " · a site this task has not used · asks for a password",
    );
    expect(warned.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      " · a site this task has not used",
      " · asks for a password",
    ]);
    // An address the agent's page chose is cut to one line, with no unsafe character.
    const long = handoffLine({ ...page, url: `https://example.com/${"a".repeat(300)}\u202E` });
    expect(long.label.length).toBeLessThan(140);
    expect(long.label).not.toContain("\u202E");
  });

  // Review of M19: a long host is never cut, so the domain it ends in stays on the line; only
  // the path is.
  test("the line keeps a long host whole and cuts only the path", () => {
    const host = "accounts.bank.example.secure-session-verify-0123456789abcdef.attacker.net";
    const line = handoffLine({ ...page, host, url: `https://${host}/sign-in/${"x".repeat(80)}` });
    expect(line.label).toContain(`"Pricing · Example" ${host}/`);
    expect(line.label.endsWith("…")).toBe(true);
    const short = handoffLine({ ...page, url: `https://example.com/${"p".repeat(80)}` });
    expect(short.label).toContain('"Pricing · Example" example.com/ppp');
    expect(short.label.length).toBeLessThan(140);
  });

  test("the notice and the desktop notification say a page waits, the latter with no site", () => {
    expect(handoffNotice(page)).toBe(
      'claude-code has a page for you on example.com: "Pricing · Example" · the tab is marked',
    );
    expect(handoffAlert("claude-code", "show")).toBe(
      "claude-code has a page for you; the tab waits for you",
    );
  });

  test("it marks the tab, counts it and opens its line once, and locks nothing", () => {
    const h = new Handoffs<string>();
    expect(h.hand("t1", shown, 1, true)).toBe(true);
    expect(h.marked("t1")).toBe(true);
    expect(h.waiting()).toEqual(["t1"]);
    expect(h.lines()).toEqual(["t1"]);
    expect(h.locked("t1", granted)).toBe(false);
    expect(h.hand("t1", shown, 2, true)).toBe(false);
  });

  test("the user's visit and leaving end it, with no load needed", () => {
    const h = new Handoffs<string>();
    h.hand("t1", shown, 1, true);
    h.selected("t1");
    expect(h.marked("t1")).toBe(false);
    expect(h.get("t1")).not.toBe(null);
    h.left("t1");
    expect(h.get("t1")).toBe(null);
  });

  test("a payment step in a tab marked for a show hands it over and locks it", () => {
    const h = new Handoffs<string>();
    h.hand("t1", shown, 1, true);
    expect(h.hand("t1", paid, 2, true)).toBe(true);
    expect(h.locked("t1", granted)).toBe(true);
    expect(h.get("t1")?.what).toEqual(what);
  });

  test("a show never takes the place of a hand-off that locks, visited or not", () => {
    const h = new Handoffs<string>();
    h.hand("t1", paid, 1, true);
    expect(h.hand("t1", shown, 2, true)).toBe(false);
    expect(h.locked("t1", granted)).toBe(true);
    // The user is on the checkout, the bank's check still to load: the lock holds.
    h.selected("t1");
    expect(h.hand("t1", shown, 3, true)).toBe(false);
    expect(h.locked("t1", granted)).toBe(true);
    expect(h.get("t1")?.what).toEqual(what);
  });

  // Review of M19: the line names the page that was shown; a page loaded in the tab after it,
  // before the user's visit, ends the hand-off, so `y` never goes to a page the line did not name.
  test("a page loaded in the tab before the user's visit ends a show's hand-off", () => {
    const h = new Handoffs<string>();
    h.hand("t1", shown, 1, true);
    h.loaded("t1");
    expect(h.get("t1")).toBe(null);
    expect(h.waiting()).toEqual([]);
    // A payment's hand-off stays through the same load.
    h.hand("t2", paid, 2, true);
    h.loaded("t2");
    expect(h.marked("t2")).toBe(true);
  });

  test("a show never takes the place of a payment the user has yet to visit, even unlocked", () => {
    const h = new Handoffs<string>();
    h.hand("t1", paid, 1, true);
    expect(h.locked("t1", () => false)).toBe(false);
    expect(h.hand("t1", shown, 2, true)).toBe(false);
    expect(h.get("t1")?.what).toEqual(what);
  });

  test("property: a show never ends or weakens a lock", async () => {
    const ev = fc.oneof(
      fc.record({ k: fc.constantFrom("pay", "show"), t: fc.constantFrom("a", "b") }),
      fc.record({
        k: fc.constantFrom("later", "selected", "loaded", "left", "closed"),
        t: fc.constantFrom("a", "b"),
      }),
    );
    await fc.assert(
      fc.property(fc.array(ev, { maxLength: 30 }), (events) => {
        const h = new Handoffs<string>();
        events.forEach((e, i) => {
          if (e.k === "pay") h.hand(e.t, paid, i, true);
          else if (e.k === "show") {
            const before = h.locked(e.t, granted);
            h.hand(e.t, shown, i, true);
            if (before) expect(h.locked(e.t, granted)).toBe(true);
          } else h[e.k as "later" | "selected" | "loaded" | "left" | "closed"](e.t);
        });
      }),
    );
  });
});

describe(":mcp log (mcp-drive D14)", () => {
  test("a refused payment or secret send, and a call refused in a handed tab, say so", () => {
    const row = (outcome: "payment" | "handed" | "secret") =>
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
    expect(row("secret")).toBe("refused (a form only you can send, handed to you)");
    // Decision 7: a service's write that pays has no tab to hand over.
    const paid = logCells({
      at: 0,
      client: "claude-code",
      tool: "vimma_api_call",
      title: "",
      detail: "",
      outcome: "paid-write",
    }).outcome;
    expect(paid).toBe("refused (a payment, left to you)");
  });

  // docs/specs/agent-one-question.md behaviours 16 and 18.
  test("a close of the user's tab and an open past the cap say so", () => {
    const row = (outcome: "not-yours" | "tab-cap") =>
      logCells({ at: 0, client: "codex", tool: "vimma_open", title: "", detail: "", outcome })
        .outcome;
    expect(row("not-yours")).toBe("refused (not a tab the agent opened)");
    expect(row("tab-cap")).toBe("refused (too many tabs open)");
  });
});
