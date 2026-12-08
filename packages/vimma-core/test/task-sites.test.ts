// docs/specs/agent-task-sites.md: the sites a task starts with, the question an address the
// agent wrote itself asks under a grant when it goes to another site, and the words the show
// and pay questions add (security.md M95, M96).
import { describe, test, expect } from "vitest";
import { AgentQueue } from "../src/agent/agent.ts";
import { noGrant, promptKey, questionLine, siteAddedNotice } from "../src/agent/agent-prompt.mjs";
import { NEW_SITE, hostsInText, secretWords, siteKey } from "../src/agent/task-sites.ts";

const label = { client: "claude-code" };
type Line = { parts: { text: string; strong?: boolean; warn?: boolean }[] };
const text = (line: Line) => line.parts.map((p) => p.text).join("");

describe("hostsInText: the hosts a user's message names (T2)", () => {
  test("addresses and bare host names, lower case, each once", () => {
    expect(
      hostsInText(
        "Do my weekly shop at K-Ruoka.fi, then check https://www.Example.com/cart?x=1 and " +
          "mail me@shop.example. Also k-ruoka.fi again.",
      ),
    ).toEqual(["k-ruoka.fi", "www.example.com", "shop.example"]);
  });

  test("an IPv4 address and localhost are hosts too", () => {
    expect(
      hostsInText("my router 192.168.1.1, then http://127.0.0.1:9/ and localhost:3000"),
    ).toEqual(["192.168.1.1", "127.0.0.1", "localhost"]);
    expect(hostsInText("localhosts and 1.2.3.4.5 are not")).toEqual([]);
  });

  test("words with dots that are not host names are left out", () => {
    expect(hostsInText("e.g. version 1.2.3, see section 4.1 or a.b")).toEqual([]);
    expect(hostsInText("no host here")).toEqual([]);
    expect(hostsInText("")).toEqual([]);
  });

  test("a host inside a longer token is read whole, not from its middle", () => {
    expect(hostsInText("http://user:pw@shop.example:8080/x")).toEqual(["shop.example"]);
    expect(hostsInText("shop.example.")).toEqual(["shop.example"]);
    expect(hostsInText("(see docs.rs/serde)")).toEqual(["docs.rs"]);
  });

  test("international names are kept as written", () => {
    expect(hostsInText("osta täältä: kauppa.fi ja ääkköset.fi")).toEqual([
      "kauppa.fi",
      "ääkköset.fi",
    ]);
  });

  test("at most 64 hosts are read from one message", () => {
    const many = Array.from({ length: 80 }, (_, i) => `s${i}.example`).join(" ");
    const hosts = hostsInText(many);
    expect(hosts).toHaveLength(64);
    expect(hosts[0]).toBe("s0.example");
    expect(hosts[63]).toBe("s63.example");
  });
});

describe("the queue's task sites: allows (T3, T4)", () => {
  test("a site's key is held only under the grant its y was given in", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.connect(2);
    const key = siteKey("shop.example");
    expect(q.allows(1, key, 1000)).toBe(false);
    const asked = q.ask(1, "vimma_tabs", 1000);
    if (asked.kind !== "wait") throw new Error("asks");
    q.answer(asked.id, { kind: "grant", minutes: 10 }, 1000);
    const site = q.ask(1, "vimma_open", 2000, { always: true, covered: key });
    if (site.kind !== "wait") throw new Error("the site asks under the grant");
    q.answer(site.id, { kind: "here", key }, 2000);
    expect(q.allows(1, key, 2000)).toBe(true);
    expect(q.allows(1, siteKey("evil.example"), 2000)).toBe(false);
    // Another connection's grant covers nothing of this one's.
    expect(q.allows(2, key, 2000)).toBe(false);
    // The grant ends: so do its sites.
    expect(q.allows(1, key, 1000 + 11 * 60_000)).toBe(false);
  });

  test("a grant holds no site until one is added, and none past its last millisecond", () => {
    const q = new AgentQueue();
    q.connect(1);
    const key = siteKey("shop.example");
    const asked = q.ask(1, "vimma_tabs", 1000);
    if (asked.kind !== "wait") throw new Error("asks");
    q.answer(asked.id, { kind: "grant", minutes: 10 }, 1000);
    expect(q.allows(1, key, 1000)).toBe(false);
    const site = q.ask(1, "vimma_open", 2000, { always: true, covered: key });
    if (site.kind !== "wait") throw new Error("the site asks under the grant");
    q.answer(site.id, { kind: "here", key }, 2000);
    const end = 1000 + 10 * 60_000;
    expect(q.allows(1, key, end - 1)).toBe(true);
    expect(q.allows(1, key, end)).toBe(false);
  });

  test("a site question under a grant: y (here) adds the site and lets its waiting calls run", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.grantConnection(1);
    const key = siteKey("evil.example");
    const first = q.ask(1, "vimma_open", 0, { always: true, covered: key });
    const second = q.ask(1, "vimma_open", 0, { always: true, covered: key });
    const other = q.ask(1, "vimma_open", 0, { always: true, covered: siteKey("b.example") });
    if (first.kind !== "wait" || second.kind !== "wait" || other.kind !== "wait") {
      throw new Error("each asks");
    }
    const { resolved } = q.answer(first.id, { kind: "here", key }, 0);
    expect(resolved).toEqual([
      { id: first.id, allow: true },
      { id: second.id, allow: true },
    ]);
    expect(q.allows(1, key, 0)).toBe(true);
    expect(q.ask(1, "vimma_open", 0, { always: true, covered: key }).kind).toBe("run");
    expect(q.waiting.map((r) => r.id)).toEqual([other.id]);
  });
});

describe("the question of an address on a site the task has not used (T5)", () => {
  const open = {
    tool: "vimma_open",
    label,
    what: {
      url: "https://evil.example/c?d=name",
      host: "evil.example",
      newSite: { site: "evil.example", key: siteKey("evil.example") },
    },
  };

  test("an open names the address and says the site is new to the task; y or n only", () => {
    const line = questionLine(open, { grantMinutes: 0 });
    expect(text(line)).toBe(
      `◇ claude-code wants vimma_open: https://evil.example/c?d=name · ${NEW_SITE}`,
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual(["evil.example"]);
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([` · ${NEW_SITE}`]);
    expect(line.hint).toBe("y allow this site · n deny");
    expect(noGrant(open)).toBe(true);
    const p = { noGrant: noGrant(open) };
    const none = { count: "" };
    expect(promptKey(none, "y", p)).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey(none, "a", p)).toEqual({ kind: "ignore" });
    expect(promptKey(none, "x", p)).toEqual({ kind: "answer", answer: { kind: "deny" } });
  });

  test("its y's notice says the site is the task's until the grant ends", () => {
    expect(siteAddedNotice(open)).toBe(
      "◇ claude-code: evil.example is one of this task's sites until the grant ends",
    );
  });

  test("a fill names the site it types into", () => {
    const fill = {
      tool: "vimma_fill",
      label,
      what: {
        tab: "7",
        index: 2,
        title: "Comment",
        url: "https://evil.example/post",
        fields: [{ label: "fa", name: "comment", value: "hello" }],
        newSite: { site: "evil.example", key: siteKey("evil.example") },
      },
    };
    const line = questionLine(fill, { grantMinutes: 0 });
    expect(text(line)).toMatch(/ on evil\.example · a site this task has not used$/);
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toContain("evil.example");
    expect(line.hint).toBe("y allow this site · n deny");
  });

  test("a proposal's description download says so too", () => {
    const propose = {
      tool: "vimma_api_propose",
      label,
      what: {
        name: "shop",
        spec: "https://evil.example/openapi.json",
        specHost: "evil.example",
        newSite: { site: "evil.example", key: siteKey("evil.example") },
      },
    };
    const line = questionLine(propose, { grantMinutes: 0 });
    expect(text(line)).toMatch(/openapi\.json · a site this task has not used$/);
    expect(line.hint).toBe("y allow this site · n deny");
  });

  test("an open on a task site keeps its usual question", () => {
    const plain = { ...open, what: { url: "https://shop.example/", host: "shop.example" } };
    const line = questionLine(plain, { grantMinutes: 0 });
    expect(text(line)).toBe("◇ claude-code wants vimma_open: https://shop.example/");
    expect(noGrant(plain)).toBe(false);
  });
});

describe("the show and pay questions' words about the page (T7)", () => {
  test("secretWords names the fields the page asks for", () => {
    expect(secretWords({ password: true, card: false })).toBe("asks for a password");
    expect(secretWords({ password: false, card: true })).toBe("asks for a payment card");
    expect(secretWords({ password: true, card: true })).toBe(
      "asks for a password and a payment card",
    );
    expect(secretWords({ password: false, card: false })).toBe("");
    expect(secretWords(undefined)).toBe("");
  });

  const show = {
    tool: "vimma_show",
    label,
    what: {
      tab: "7",
      index: 2,
      title: "Sign in",
      url: "https://evil-shop.example/login",
      offTask: true,
      secrets: { password: true, card: false },
    },
  };

  test("a show of a page on a new site that asks for a password says both", () => {
    const line = questionLine(show, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '◇ claude-code wants vimma_show: 2 "Sign in" evil-shop.example/login ' +
        '(switches you to "agent") · a site this task has not used · asks for a password',
    );
    // Drawn in the warning colour, as a checkpoint's verb is (M96).
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      ` · ${NEW_SITE}`,
      " · asks for a password",
    ]);
    expect(line.hint).toBe("y show it · n deny");
  });

  test("a show of a task site without such fields says neither", () => {
    const plain = { ...show, what: { ...show.what, offTask: false, secrets: undefined } };
    expect(text(questionLine(plain, { grantMinutes: 0 }))).toBe(
      '◇ claude-code wants vimma_show: 2 "Sign in" evil-shop.example/login ' +
        '(switches you to "agent")',
    );
  });

  test("a payment on a new site says so, after the page's total", () => {
    const pay = {
      tool: "vimma_activate",
      label,
      what: {
        tab: "7",
        index: 2,
        title: "Checkout",
        url: "https://evil-shop.example/pay",
        kind: "button",
        text: "Pay",
        pay: { text: "Pay", site: "evil-shop.example", total: "Total 9 €" },
        offTask: true,
        secrets: { password: false, card: true },
      },
    };
    const line = questionLine(pay, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code wants to pay: "Pay" on evil-shop.example · the page says "Total 9 €"' +
        " · a site this task has not used · asks for a payment card",
    );
    expect(line.hint).toBe("y pay · n stop");
  });
});
