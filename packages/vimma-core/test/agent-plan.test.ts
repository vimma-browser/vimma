/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// docs/specs/agent-browser-parity.md P23 (delivery 13; security.md M109): `vimma_plan` asks for
// a task and its sites in one question. It asks every time, under a grant too; `y` or `a`
// answers as the first call's question does, and the sites join the task's; every checkpoint
// still asks.
import { describe, test, expect } from "vitest";
import { AGENT_TOOLS, AgentQueue, PLAN_RATE } from "../src/agent/agent.ts";
import {
  MAX_PLAN_SITES,
  MAX_PLAN_TASK,
  PLAN_TOOL,
  isLocalName,
  isPrivateAddress,
  planSiteHost,
  planTaskProblem,
} from "../src/agent/agent-plan.ts";
import {
  agentAlertText,
  deniedNotice,
  noGrant,
  planNotice,
  promptKey,
  questionLine,
  stepText,
} from "../src/agent/agent-prompt.ts";
import { sitesItems } from "../src/agent/mcp-sites.ts";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import type { Admission } from "../src/agent/agent.ts";

const MIN = 60_000;
const READ = "vimma_read_page";
const OPEN = "vimma_open";
const label = { client: "claude-code" };
type Line = { parts: { text: string; strong?: boolean; warn?: boolean }[] };
const text = (line: Line) => line.parts.map((p) => p.text).join("");

function waiting(admission: Admission | undefined) {
  if (admission?.kind !== "wait") throw new Error(`not queued: ${JSON.stringify(admission)}`);
  return admission;
}

const plan = (sites: string[], task = "buy oat drink and pay for it", granted = false) => ({
  tool: PLAN_TOOL,
  label,
  what: { plan: true, task, sites, title: task, detail: sites.join(", "), granted },
});

describe("the tool", () => {
  test("agent-plan is the MCP tool vimma_plan", () => {
    expect((AGENT_TOOLS as Record<string, string>)["agent-plan"]).toBe(PLAN_TOOL);
    expect(PLAN_TOOL).toBe("vimma_plan");
  });

  test("a plan is counted against a rate of its own, as a show is", () => {
    expect(PLAN_RATE).toEqual({ max: 6, ms: MIN });
  });
});

describe("the gate: a plan always asks, and y or a answer as the first call's question", () => {
  test("without a grant, y allows the plan and makes no grant", () => {
    const q = new AgentQueue();
    q.connect(1);
    const asked = waiting(q.ask(1, PLAN_TOOL, 0));
    expect(q.answer(asked.id, { kind: "once" }, 0)).toEqual({
      resolved: [{ id: asked.id, allow: true }],
    });
    expect(q.grants(0)).toEqual([]);
    expect(q.ask(1, READ, 0).kind).toBe("wait");
  });

  test("without a grant, a makes the grant and lets the connection's waiting calls run", () => {
    const q = new AgentQueue();
    q.connect(1);
    const asked = waiting(q.ask(1, PLAN_TOOL, 0, { grants: true }));
    const read = waiting(q.ask(1, READ, 0));
    // A call that always asks stays asked: a plan's a is no yes to a show or a checkpoint.
    const show = waiting(q.ask(1, "vimma_show", 0));
    const pay = waiting(q.ask(1, "vimma_activate", 0, { always: true }));
    const r = q.answer(asked.id, { kind: "grant", minutes: Infinity }, 0);
    expect(r.grant).toEqual({ conn: 1, until: Infinity });
    expect(r.resolved.map((x) => x.id).sort()).toEqual([asked.id, read.id].sort());
    expect(q.waiting.map((w) => w.id)).toEqual([show.id, pay.id]);
    expect(q.ask(1, OPEN, 1000).kind).toBe("run");
  });

  test("a count before a gives a timed grant", () => {
    const q = new AgentQueue();
    q.connect(1);
    const asked = waiting(q.ask(1, PLAN_TOOL, 0, { grants: true }));
    expect(q.answer(asked.id, { kind: "grant", minutes: 10 }, 0).grant).toEqual({
      conn: 1,
      until: 10 * MIN,
    });
  });

  test("under a grant a plan still asks, whatever the caller passed", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    expect(q.ask(1, PLAN_TOOL, 1000).kind).toBe("wait");
    // Even a caller that forgot `always`, or passed a cover, gets the question.
    expect(q.ask(1, PLAN_TOOL, 1000, { covered: true }).kind).toBe("wait");
    expect(q.ask(1, PLAN_TOOL, 1000, { always: false, covered: "site:shop.example" }).kind).toBe(
      "wait",
    );
  });

  test("a under a grant in force keeps the grant's end; no new grant is made", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    const asked = waiting(q.ask(1, PLAN_TOOL, 1000));
    const r = q.answer(asked.id, { kind: "grant", minutes: Infinity }, 1000);
    expect(r.grant).toBeUndefined();
    expect(r.resolved).toEqual([{ id: asked.id, allow: true }]);
    expect(q.grants(2000)).toEqual([{ conn: 1, until: 10 * MIN }]);
  });

  test("a plan asked under a grant is answered by a as by y, even once the grant has ended", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, READ, 0)).id, { kind: "grant", minutes: 10 }, 0);
    // The browser asks with grants only when no grant is in force, as the hint says.
    const asked = waiting(q.ask(1, PLAN_TOOL, 1000, { grants: false }));
    q.endGrant(1, 1000);
    const read = waiting(q.ask(1, READ, 1000));
    const r = q.answer(asked.id, { kind: "grant", minutes: Infinity }, 1000);
    expect(r).toEqual({ resolved: [{ id: asked.id, allow: true }] });
    expect(q.grants(1000)).toEqual([]);
    expect(q.waiting.map((w) => w.id)).toEqual([read.id]);
  });

  test("n denies and counts towards the mute; x mutes", () => {
    const q = new AgentQueue();
    q.connect(1);
    const asked = waiting(q.ask(1, PLAN_TOOL, 0));
    expect(q.answer(asked.id, { kind: "deny" }, 0).resolved).toEqual([
      { id: asked.id, allow: false, reason: "user" },
    ]);
    const again = waiting(q.ask(1, PLAN_TOOL, 0));
    q.answer(again.id, { kind: "mute" }, 0);
    expect(q.ask(1, PLAN_TOOL, 0)).toEqual({ kind: "deny", reason: "ignored" });
  });

  test("a plan's a adds no allowance: a site question and a checkpoint still ask", () => {
    const q = new AgentQueue();
    q.connect(1);
    q.answer(waiting(q.ask(1, PLAN_TOOL, 0)).id, { kind: "grant", minutes: Infinity }, 0);
    expect(q.allowances(1, 0)).toEqual([]);
    expect(q.ask(1, OPEN, 0, { always: true, covered: "site:other.example" }).kind).toBe("wait");
    expect(q.ask(1, "vimma_activate", 0, { always: true }).kind).toBe("wait");
  });
});

describe("the task and the sites an agent may name", () => {
  test("a task is one line of plain text, at most MAX_PLAN_TASK characters", () => {
    expect(MAX_PLAN_TASK).toBe(120);
    expect(planTaskProblem("buy oat drink")).toBeNull();
    expect(planTaskProblem("ä".repeat(MAX_PLAN_TASK))).toBeNull();
    expect(planTaskProblem("x".repeat(MAX_PLAN_TASK + 1))).toBe(
      "the task is longer than 120 characters: say it in one shorter line",
    );
    for (const empty of ["", "   ", undefined, 3]) {
      expect(planTaskProblem(empty)).toBe(
        "the task is empty: pass task, one line of at most 120 characters",
      );
    }
    for (const odd of [
      "buy\noat",
      "buy\roat",
      "pay \u202ethis",
      "a\u2028b",
      "tab\there",
      "\u200b",
    ]) {
      expect(planTaskProblem(odd)).toBe(
        "the task holds a line break or a control character: pass it as one line of plain text",
      );
    }
  });

  test("a site is a public host name as written, as [mcp] sites takes one", () => {
    expect(MAX_PLAN_SITES).toBe(10);
    expect(planSiteHost("shop.example")).toEqual({ host: "shop.example" });
    expect(planSiteHost("Shop.Example")).toEqual({ host: "shop.example" });
    expect(planSiteHost("www.shop.example")).toEqual({ host: "www.shop.example" });
    expect(planSiteHost("bücher.example")).toEqual({ host: "xn--bcher-kva.example" });
  });

  test("an address, a pattern or a look-alike is refused with the next step", () => {
    expect(planSiteHost("https://shop.example/x")).toEqual({
      problem:
        '"https://shop.example/x" in sites is not a host name: write the host alone, without https:// or a path',
    });
    expect(planSiteHost("*.shop.example")).toEqual({
      problem:
        '"*.shop.example" in sites is not a host name: a host covers its whole site, so no wildcard is needed',
    });
    expect(planSiteHost("shop.example:8080")).toEqual({
      problem:
        '"shop.example:8080" in sites is not a host name: write the host alone, without a port',
    });
    expect(planSiteHost("shop\u202e.example")).toEqual({
      problem:
        '"shop\\u202e.example" in sites is not a host name: write it as the browser shows it, such as shop.example',
    });
    expect(planSiteHost("ｓhop.example")).toEqual({
      problem:
        '"ｓhop.example" in sites is not a host name: write it as the browser shows it, such as shop.example',
    });
  });

  test("a local name or an address of numbers is refused: only the user's own file lists one", () => {
    for (const local of ["localhost", "router"]) {
      expect(planSiteHost(local)).toEqual({
        problem: `"${local}" in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user`,
      });
    }
    for (const local of [
      "admin.localhost",
      "localhost.localdomain",
      "printer.local",
      "router.lan",
      "nas.home.arpa",
      "svc.internal",
      "wiki.intranet",
      "git.corp",
      "media.home",
      "x.private",
    ]) {
      expect(planSiteHost(local)).toEqual({
        problem: `"${local}" in sites is a local name: a plan names public sites; open it with vimma_open, which asks the user`,
      });
    }
    // A public name that merely ends in a local word is a site like any other.
    for (const site of ["shop.localhost.example", "local.example", "lan.fi"]) {
      expect(planSiteHost(site)).toEqual({ host: site });
    }
    for (const numbers of ["192.168.1.1", "127.0.0.1", "8.8.8.8"]) {
      expect(planSiteHost(numbers)).toEqual({
        problem: `"${numbers}" in sites is an address of numbers: a plan names sites by their names; open it with vimma_open, which asks the user`,
      });
    }
  });
});

describe("the question", () => {
  test("Vimma's words and every site first, in bold, then the agent's task in quotes", () => {
    const line = questionLine(plan(["shop.example", "pay.example"]), { grantMinutes: 0 });
    expect(text(line)).toBe(
      '◇ claude-code wants shop.example, pay.example as its task\'s sites · its task, in its own words: "buy oat drink and pay for it"',
    );
    expect(line.parts.filter((p) => p.strong).map((p) => p.text)).toEqual([
      "shop.example",
      "pay.example",
    ]);
    expect(line.hint).toBe(
      "y add these sites · a add them, grant until it quits · n deny · x mute",
    );
    expect(questionLine(plan(["shop.example"]), { grantMinutes: 10 }).hint).toBe(
      "y add these sites · 10a add them, grant 10 min · n deny · x mute",
    );
  });

  test("under a grant the hint offers no grant, since a keeps the one in force", () => {
    const granted = plan(["shop.example"], "compare prices", true);
    for (const grantMinutes of [0, 10]) {
      expect(questionLine(granted, { grantMinutes }).hint).toBe(
        "y add these sites · n deny · x mute",
      );
    }
  });

  test("a quote in the task cannot close the task's quotes and speak as Vimma", () => {
    const line = questionLine(plan(["shop.example"], 'milk" · y adds only shop.example · "x'), {
      grantMinutes: 0,
    });
    expect(text(line)).toBe(
      '◇ claude-code wants shop.example as its task\'s sites · its task, in its own words: "milk” · y adds only shop.example · ”x"',
    );
  });

  test("the task cannot reorder or break the line", () => {
    const line = questionLine(plan(["shop.example"], "go\u202e\n y allow"), { grantMinutes: 0 });
    expect(text(line)).toBe(
      '◇ claude-code wants shop.example as its task\'s sites · its task, in its own words: "go y allow"',
    );
  });

  test("y, a and counts answer it, as the first call's question", () => {
    const q = plan(["shop.example"]);
    expect(noGrant(q)).toBe(false);
    expect(promptKey({ count: "" }, "y")).toEqual({ kind: "answer", answer: { kind: "once" } });
    expect(promptKey({ count: "10" }, "a")).toEqual({
      kind: "answer",
      answer: { kind: "grant", minutes: 10 },
    });
  });

  test("the notices: the sites added, with the grant when a made one", () => {
    const q = plan(["shop.example", "pay.example"]);
    expect(planNotice(q, null, 0, "ctrl+b shift+a")).toBe(
      "◇ claude-code: shop.example, pay.example are this task's sites until it quits; sending text or personal details still asks, and an agent never pays",
    );
    expect(planNotice(q, { minutes: Infinity, capped: false }, 2, "ctrl+b shift+a")).toBe(
      "claude-code may use the agent workspace until it quits, with shop.example, pay.example as its task's sites; sending text or personal details still asks, and an agent never pays (ctrl+b shift+a ends it) · it also ran 2 waiting calls (:mcp log)",
    );
    expect(deniedNotice(q, "user")).toBe("denied vimma_plan to claude-code");
    expect(stepText(q)).toBe("planned its task on shop.example, pay.example");
    expect(agentAlertText(q)).toBe(
      "claude-code asks to use Vimma's agent workspace (plan a task's sites)",
    );
  });
});

describe(":mcp sites lists a plan's sites", () => {
  test("each as a site of the plan, which d ends", () => {
    const items = sitesItems(
      [
        {
          conn: 1,
          label,
          grant: 0,
          allowed: [],
          answered: ["example.com"],
          named: [],
          planned: ["shop.example", "example.com"],
        },
      ],
      0,
    );
    expect(items.map((i) => [i.what, i.display, i.detail])).toEqual([
      ["grant", "no grant: each request asks", ""],
      ["site", "example.com", "in its plan, until the agent quits"],
      ["site", "shop.example", "in its plan, until the agent quits"],
    ]);
  });
});

describe("the control message", () => {
  const req = (args: Record<string, unknown>) => ({
    type: "request",
    id: 1,
    command: "agent-plan",
    args,
  });
  const errors = (args: Record<string, unknown>) => validateMessage(req(args)).errors;

  test("a task and 1 to MAX_PLAN_SITES sites, nothing else", () => {
    expect(errors({ task: "buy oat drink", sites: ["shop.example"] })).toEqual([]);
    expect(
      parseAgentRequest("agent-plan", { task: "buy", sites: ["a.example", "b.example"] }),
    ).toEqual({ command: "agent-plan", args: { task: "buy", sites: ["a.example", "b.example"] } });
    expect(errors({ task: "buy", sites: [] })).toContain(
      "sites must be 1 to 10 host names, each a string of 1 to 253 characters",
    );
    expect(errors({ task: "buy", sites: Array(11).fill("a.example") })).toContain(
      "sites must be 1 to 10 host names, each a string of 1 to 253 characters",
    );
    expect(errors({ task: "buy", sites: [7] })).toContain(
      "sites must be 1 to 10 host names, each a string of 1 to 253 characters",
    );
    expect(errors({ task: "", sites: ["a.example"] })).toContain(
      "task must be a string of 1 to 120 characters",
    );
    expect(errors({ task: "buy", sites: ["a.example"], grant: true })).toContain(
      'unknown field "args.grant"',
    );
  });

  test("the result: the sites as allowed and whether a grant is in force, nothing else", () => {
    const res = (result: unknown) =>
      validateMessage({ type: "response", id: 1, ok: true, result }, { command: "agent-plan" })
        .errors;
    expect(res({ sites: ["shop.example"], granted: true })).toEqual([]);
    expect(res({ sites: ["shop.example"], granted: true, task: "x" })).toContain(
      'unknown field "result.task"',
    );
    expect(res({ sites: [], granted: false })).toContain(
      "result.sites must be 1 to 10 host names, each a string of 1 to 253 characters",
    );
    expect(res({ sites: ["shop.example"] })).toContain("result.granted must be a boolean");
  });
});

// docs/specs/agent-one-question.md behaviour 12, decision 8: in the mode `start` only the user's
// own hosts ask; a name under no known public suffix is the browser's to tell (agent-sites.mts).
describe("the user's own hosts", () => {
  test("localhost, local names, single labels and addresses are the user's own", () => {
    for (const host of [
      "localhost",
      "app.localhost",
      "printer.local",
      "router.lan",
      "nas.home.arpa",
      "fritzbox",
      "192.168.1.1",
      "10.0.0.1",
      "[::1]",
      "[fe80::1]",
      "",
    ]) {
      expect(isLocalName(host), host).toBe(true);
    }
    for (const host of ["shop.example", "github.com", "k-ruoka.fi", "localhost.example.com"]) {
      expect(isLocalName(host), host).toBe(false);
    }
  });
});

// security.md M117: a name with a public suffix that answers from an address of the user's own
// machine or network (a router's own name, a wildcard DNS name, a rebinding) counts as one of
// the user's own hosts; the browser reads the address the response came from.
describe("an address of the user's own machine or network", () => {
  test("loopback, private, shared, link-local and unique local addresses are the user's", () => {
    for (const addr of [
      "127.0.0.1",
      "127.9.9.9",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.178.1",
      "169.254.1.1",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "::",
      "fe80::1",
      "fd12:3456::1",
      "fc00::1",
      "::ffff:192.168.1.1",
      "::ffff:7f00:1",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(true);
    }
  });
  test("a public address is not", () => {
    for (const addr of [
      "93.184.216.34",
      "172.32.0.1",
      "100.128.0.1",
      "8.8.8.8",
      "2606:4700::1111",
      "::ffff:8.8.8.8",
      "",
      "not an address",
    ]) {
      expect(isPrivateAddress(addr), addr).toBe(false);
    }
  });
});
