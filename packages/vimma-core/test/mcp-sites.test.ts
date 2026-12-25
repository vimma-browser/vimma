// docs/specs/agent-browser-parity.md behaviour 14: `:mcp sites` lists, for each connected agent,
// its grant and how long it lasts, the sites its task may use, and the buttons allowed with
// `a always here`; `d` on a row ends that one allowance.
import { describe, expect, test } from "vitest";
import { AgentQueue, FORM_ALLOWANCE_SENDS, parseMcpCommand } from "../src/agent/agent.ts";
import { allowanceKey } from "../src/agent/agent-checkpoint.ts";
import { MCP_SITES_KEY, sitesEndText, sitesItems, sitesRow } from "../src/agent/mcp-sites.ts";
import { itemId, openPicker, pickerKey, sectionOf } from "../src/ui/picker.ts";
import type { Admission } from "../src/agent/agent.ts";
import type { SitesAgent } from "../src/agent/mcp-sites.ts";

const MIN = 60_000;
const ACT = "vimma_activate";
const OPEN = "vimma_open";
const SEND = allowanceKey({
  site: "example.com",
  method: "POST",
  action: "https://example.com/send?x=1",
  text: "Send message",
});

function waiting(admission: Admission | undefined) {
  if (admission?.kind !== "wait") throw new Error(`not queued: ${JSON.stringify(admission)}`);
  return admission;
}

/** A queue with connection 1 under a 10-minute grant made at 0, a site and a button allowed. */
function allowed() {
  const q = new AgentQueue();
  q.connect(1);
  q.answer(waiting(q.ask(1, "vimma_read_page", 0)).id, { kind: "grant", minutes: 10 }, 0);
  const site = waiting(q.ask(1, OPEN, 0, { always: true, covered: "site:example.org" }));
  q.answer(site.id, { kind: "here", key: "site:example.org" }, 0);
  const send = waiting(q.ask(1, ACT, 0, { always: true, covered: SEND as string }));
  q.answer(send.id, { kind: "here", key: SEND as string }, 0);
  return q;
}

const agent = (over: Partial<SitesAgent> = {}): SitesAgent => ({
  conn: 1,
  label: { client: "claude-code" },
  grant: 10 * MIN,
  allowed: [],
  answered: [],
  named: [],
  ...over,
});

describe(":mcp sites", () => {
  test("is a word of :mcp, and the refusal names it", () => {
    expect(parseMcpCommand("sites")).toEqual({ kind: "sites" });
    expect(parseMcpCommand(" SITES ")).toEqual({ kind: "sites" });
    expect(parseMcpCommand("sites now")).toEqual({
      kind: "refuse",
      text: ":mcp takes on, off, revoke, forget, log [<text>], request or sites",
    });
  });

  test("the gate lists what a grant holds: each site, and each button with its sends left", () => {
    const q = allowed();
    expect(q.allowances(1, MIN)).toEqual([
      { key: "site:example.org" },
      { key: SEND, left: FORM_ALLOWANCE_SENDS },
    ]);
    // A send the allowance covers counts down.
    expect(q.ask(1, ACT, MIN, { always: true, covered: SEND as string }).kind).toBe("run");
    expect(q.allowances(1, MIN)[1]).toEqual({ key: SEND, left: FORM_ALLOWANCE_SENDS - 1 });
    // Nothing once the grant has ended, and nothing for a connection the queue does not know.
    expect(q.allowances(1, 10 * MIN)).toEqual([]);
    expect(q.allowances(2, MIN)).toEqual([]);
  });

  test("ending one allowance leaves the grant and the others; the next send asks again", () => {
    const q = allowed();
    expect(q.endAllowance(1, SEND as string)).toBe(true);
    expect(q.allowances(1, MIN)).toEqual([{ key: "site:example.org" }]);
    expect(q.grants(MIN)).toEqual([{ conn: 1, until: 10 * MIN }]);
    expect(q.ask(1, ACT, MIN, { always: true, covered: SEND as string }).kind).toBe("wait");
    expect(q.endAllowance(1, "site:example.org")).toBe(true);
    expect(q.allows(1, "site:example.org", MIN)).toBe(false);
    // Again, or for an unknown connection: nothing to end.
    expect(q.endAllowance(1, "site:example.org")).toBe(false);
    expect(q.endAllowance(2, "site:example.org")).toBe(false);
  });

  test("each agent is a section: its grant, its sites by name, then its buttons", () => {
    const items = sitesItems(
      [
        agent({
          allowed: [
            { key: "site:example.org" },
            { key: SEND as string, left: 48 },
            { key: "api:gh" },
          ],
          answered: ["example.com", "example.org"],
          named: ["k-ruoka.fi"],
        }),
        agent({ conn: "builtin:2", label: { client: "built-in · Weekly shop" }, grant: Infinity }),
        agent({ conn: 3, label: { client: "\u202egpt\n" }, grant: 0 }),
      ],
      MIN,
    );
    expect(items.map((i) => [i.heading, i.what, i.display, i.detail])).toEqual([
      ["claude-code", "grant", "requests run without asking", "9m left"],
      ["claude-code", "site", "example.com", "allowed until the agent quits"],
      ["claude-code", "site", "example.org", "allowed until the agent quits"],
      ["claude-code", "site", "k-ruoka.fi", "named in the conversation"],
      [
        "claude-code",
        "button",
        '"Send message" on example.com',
        "post https://example.com/send · 48 sends left",
      ],
      ["built-in · Weekly shop", "grant", "requests run without asking", "until the task ends"],
      ["gpt", "grant", "no grant: each request asks", ""],
    ]);
    // A token service's cover is not a site or a button: not listed here.
    expect(items.some((i) => i.display.includes("gh"))).toBe(false);
    // Sections by connection, so that two agents of one name stay apart.
    expect(new Set(items.map((i) => sectionOf(i))).size).toBe(3);
    expect(items.every((i) => i.kind === "allowance" && !i.active)).toBe(true);
  });

  test("a site the grant alone holds lasts until the grant ends; an MCP grant without end", () => {
    const [grant, site] = sitesItems(
      [agent({ grant: Infinity, allowed: [{ key: "site:example.org" }] })],
      MIN,
    );
    expect(grant?.detail).toBe("until the agent quits");
    expect(site?.detail).toBe("allowed until the grant ends");
  });

  test("a row's id names what d ends, and nothing else reads as one", () => {
    const items = sitesItems(
      [agent({ allowed: [{ key: "site:example.org" }, { key: SEND as string, left: 2 }] })],
      MIN,
    );
    expect(items.map((i) => sitesRow(itemId(i)))).toEqual([
      { what: "grant", conn: 1 },
      { what: "site", conn: 1, site: "example.org" },
      { what: "button", conn: 1, key: SEND },
    ]);
    for (const bad of ["", "x", "[]", '["site",1]', '["grant",{}]', '["button",1,2]', "{}"]) {
      expect(sitesRow(bad)).toBeNull();
    }
  });

  test("page text in a button is one line, without characters that reorder it", () => {
    const key = JSON.stringify(["example.com", "post", "https://example.com/a", "Pay\u202e\nnow"]);
    const [, button] = sitesItems([agent({ allowed: [{ key, left: 1 }] })], MIN);
    expect(button?.display).toBe('"Pay now" on example.com');
    expect(button?.detail).toBe("post https://example.com/a · 1 send left");
  });

  test("a long destination keeps its host and is cut in its path", () => {
    const to = `https://shop.example.com/${"a/".repeat(200)}end`;
    const key = JSON.stringify(["example.com", "post", to, "Send"]);
    const [, button] = sitesItems([agent({ allowed: [{ key, left: 1 }] })], MIN);
    expect(button?.detail.startsWith("post https://shop.example.com/a/a/")).toBe(true);
    expect(button?.detail.endsWith("/end · 1 send left")).toBe(true);
    expect(button?.detail).toContain("…");
  });

  test("d on a row asks the host to end it; other letters do nothing", () => {
    expect(MCP_SITES_KEY).toBe("d");
    const items = sitesItems([agent({ allowed: [{ key: "site:example.org" }] })], MIN);
    let state = openPicker(items, { activeId: null });
    expect(pickerKey(state, "x").effect).toBeNull();
    state = pickerKey(state, "j").state;
    expect(pickerKey(state, "d").effect).toEqual({
      type: "allowance",
      id: itemId(items[1] as (typeof items)[number]),
    });
  });

  test("what d says", () => {
    expect(sitesEndText({ what: "grant", conn: 1 }, "claude-code", true)).toBe(
      "mcp: ended claude-code's grant; each request asks again",
    );
    expect(sitesEndText({ what: "grant", conn: 1 }, "claude-code", false)).toBe(
      "mcp: claude-code has no grant to end",
    );
    expect(sitesEndText({ what: "site", conn: 1, site: "example.org" }, "claude-code", true)).toBe(
      "mcp: example.org is no longer a site of claude-code's task; writing there asks again",
    );
    expect(
      sitesEndText({ what: "button", conn: 1, key: SEND as string }, "claude-code", true),
    ).toBe('mcp: claude-code asks again before "Send message" on example.com');
    expect(sitesEndText({ what: "site", conn: 1, site: "example.org" }, "claude-code", false)).toBe(
      "mcp: that allowance had already ended",
    );
  });

  test("a site every task has (the search engine's, a service's) is not listed, whatever else holds it", () => {
    const items = sitesItems(
      [
        agent({
          allowed: [{ key: "site:duckduckgo.com" }, { key: "site:example.org" }],
          answered: ["duckduckgo.com"],
          named: ["shop.example"],
          everyTask: (site) => site === "duckduckgo.com" || site === "shop.example",
        }),
      ],
      MIN,
    );
    expect(items.filter((i) => i.what === "site").map((i) => i.display)).toEqual(["example.org"]);
  });

  test("a site is shown whole, so a long name keeps its suffix", () => {
    const site = `${"a".repeat(63)}-login.example`;
    const key = JSON.stringify([site, "post", `https://${site}/send`, "Send"]);
    const items = sitesItems([agent({ answered: [site], allowed: [{ key, left: 1 }] })], MIN);
    expect(items[1]?.display).toBe(site);
    expect(items[2]?.display).toBe(`"Send" on ${site}`);
  });

  test("a destination's long host is never cut; only its path is", () => {
    const host = `${"b".repeat(200)}.example`;
    const key = JSON.stringify(["example", "post", `https://${host}/${"p/".repeat(100)}x`, "Send"]);
    const [, button] = sitesItems([agent({ allowed: [{ key, left: 1 }] })], MIN);
    expect(button?.detail.startsWith(`post https://${host}/p/`)).toBe(true);
    expect(button?.detail).toContain("…");
  });

  test("a grant already run out is no grant to end", () => {
    const q = allowed();
    expect(q.endGrant(1, 10 * MIN)).toBe(false);
    const r = allowed();
    expect(r.endGrant(1, MIN)).toBe(true);
    expect(r.endGrant(1, MIN)).toBe(false);
  });

  test("a site of [mcp] sites is listed apart, whatever else holds it, and d explains it (P24)", () => {
    const items = sitesItems(
      [
        agent({
          allowed: [{ key: "site:example.org" }],
          answered: ["example.org"],
          named: ["shop.example"],
          config: ["example.org", "library.example"],
        }),
      ],
      MIN,
    );
    expect(items.map((i) => [i.what, i.display, i.detail])).toEqual([
      ["grant", "requests run without asking", "9m left"],
      ["config", "example.org", "[mcp] sites in config.toml"],
      ["config", "library.example", "[mcp] sites in config.toml"],
      ["site", "shop.example", "named in the conversation"],
    ]);
    expect(sitesRow(itemId(items[1] as (typeof items)[number]))).toEqual({
      what: "config",
      conn: 1,
      site: "example.org",
    });
    expect(
      sitesEndText({ what: "config", conn: 1, site: "example.org" }, "claude-code", true),
    ).toBe(
      "mcp: example.org is in [mcp] sites in config.toml; remove it there for writing there to ask",
    );
    expect(
      sitesEndText({ what: "config", conn: 1, site: "example.org" }, "claude-code", false),
    ).toBe("mcp: that allowance had already ended");
  });
});
