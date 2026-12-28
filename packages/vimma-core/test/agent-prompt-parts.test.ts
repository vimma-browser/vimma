// docs/specs/vimma-mcp.md, docs/specs/agent-apis.md and docs/specs/recorded-apis.md: each part of
// a question as the window draws it, not only its text. Which runs are bold, in the warning
// colour, or their own bidi run (security.md M4) is part of what the user is asked, so each
// question here is checked part by part; and the gate's `what` is plain data, so an entry of
// another shape is dropped rather than shown.
import { describe, expect, test } from "vitest";
import {
  agentAlertText,
  checkpointNotice,
  checkpointText,
  deniedNotice,
  grantNotice,
  isProposal,
  isRecordAsk,
  isSignInAsk,
  logCells,
  logMatches,
  logPlace,
  moreAnswerText,
  moreLogWhy,
  moreNotice,
  offersKeep,
  offersMore,
  offersReads,
  opensRequestList,
  promptKey,
  questionLine,
  refusedCall,
  requestView,
  siteAddedNotice,
  stepText,
  triesEnded,
} from "../src/agent/agent-prompt.ts";

type Part = { text: string; strong?: boolean; warn?: boolean; isolate?: string };
const text = (line: { parts: Part[] }) => line.parts.map((p) => p.text).join("");
const ask = (q: unknown, slot = false) =>
  questionLine(q as never, { grantMinutes: 0, slot }) as { parts: Part[]; hint: string };
const who = [
  { text: "▲", warn: true },
  { text: " " },
  { text: "c", isolate: "auto" },
  { text: " " },
];

describe("a recorded proposal's question, part by part (recorded-apis behaviours 17 to 19, 60)", () => {
  const base = {
    tool: "vimma_api_propose",
    label: { client: "c" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      purpose: "p",
      reads: ["r1"],
      writes: ["w1"],
      total: 1,
      only: ["r1", "w1"],
      routes: [
        ["r1", "GET", "/a", ""],
        ["w1", "POST", "/b", "Op"],
      ],
    },
  };
  const withWhat = (over: Record<string, unknown>) => ({
    ...base,
    what: { ...base.what, ...over },
  });
  const read = [
    { text: "1 read (" },
    { text: "GET" },
    { text: " " },
    { text: "/a", isolate: "ltr" },
    { text: ")" },
  ];
  const change = [
    { text: "1 change, asked each time (" },
    { text: "POST" },
    { text: " " },
    { text: "/b", isolate: "ltr" },
    { text: " " },
    { text: "Op", isolate: "ltr" },
    { text: ")" },
  ];

  test("a first proposal: the site in bold, the name and every path their own runs", () => {
    const line = ask(
      withWhat({ total: 1200, values: [["k", "v"]], media: [["r1", "application/json"]] }),
    );
    expect(line.parts).toEqual([
      ...who,
      { text: "asks to use", warn: true },
      { text: " " },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: " as " },
      { text: "shop", isolate: "ltr" },
      { text: " for " },
      { text: '"p"', isolate: "auto" },
      { text: ": " },
      ...read,
      { text: " · " },
      ...change,
      { text: " · always sends " },
      { text: "k", isolate: "ltr" },
      { text: " " },
      { text: "v", isolate: "ltr" },
      { text: ", as the site did" },
      { text: " · sends Accept " },
      { text: "application/json", isolate: "ltr" },
      { text: " with " },
      { text: "GET" },
      { text: " " },
      { text: "/a", isolate: "ltr" },
      { text: " · 2 of the 1,200 requests recorded" },
    ]);
  });

  test("a widening: the name before the site, the sign-in it uses, and counts in groups of three", () => {
    const line = ask(
      withWhat({ widen: true, added: ["r1", "w1"], signIn: "workspace", total: 1234567 }),
    );
    expect(line.parts).toEqual([
      ...who,
      { text: "asks to add to", warn: true },
      { text: " " },
      { text: "shop", isolate: "ltr" },
      { text: " on " },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: " for " },
      { text: '"p"', isolate: "auto" },
      { text: ": " },
      ...read,
      { text: " · " },
      ...change,
      { text: " · its calls use the agent workspace's sign-in" },
      { text: " · adds 2 of the 1,234,567 requests recorded" },
    ]);
    // A first proposal says nothing of the sign-in, which a try does not use yet.
    expect(text(ask(withWhat({ signIn: "workspace" })))).not.toContain("sign-in");
  });

  test("changes the user turned off, counted, and a total that is no number", () => {
    const line = ask(
      withWhat({
        writesOff: true,
        reads: [],
        writes: ["w1", "w2"],
        only: ["w1", "w2"],
        total: undefined,
      }),
    );
    expect(line.parts.slice(12)).toEqual([
      { text: "2 changes, off until :api set shop write on (" },
      { text: "POST" },
      { text: " " },
      { text: "/b", isolate: "ltr" },
      { text: " " },
      { text: "Op", isolate: "ltr" },
      { text: ", " },
      { text: "w2", isolate: "ltr" },
      { text: ")" },
      { text: " · 2 of the ? requests recorded" },
    ]);
    expect(text(ask(withWhat({ writesOff: true })))).toContain(
      "1 change, off until :api set shop write on (",
    );
    expect(text(ask(withWhat({ reads: ["r1", "w1"], writes: [], total: 2 })))).toContain(
      "2 reads (",
    );
    expect(text(ask(withWhat({ reads: [], writes: ["w1", "r1"], total: 2 })))).toContain(
      "2 changes, asked each time (",
    );
  });

  test("routes of another shape are dropped, and the id is shown in their place", () => {
    for (const bad of [
      "r1",
      ["r1", "GET", "/a"],
      ["r1", "GET", "/a", "", "x"],
      ["r1", "GET", 5, ""],
      ["r1", 5, "/a", ""],
    ]) {
      const line = ask(withWhat({ reads: ["r1"], writes: [], only: ["r1"], routes: [bad] }));
      expect(line.parts.slice(12, 15)).toEqual([
        { text: "1 read (" },
        { text: "r1", isolate: "ltr" },
        { text: ")" },
      ]);
    }
    expect(text(ask(withWhat({ routes: "r1" })))).toContain(
      "1 read (r1) · 1 change, asked each time (w1)",
    );
  });

  test("two GraphQL operations at one address are told apart by their names, not their ids", () => {
    const line = ask(
      withWhat({
        reads: ["g1", "g2"],
        writes: [],
        only: ["g1", "g2"],
        routes: [
          ["g1", "POST", "/graphql", "One"],
          ["g2", "POST", "/graphql", "Two"],
        ],
      }),
    );
    expect(text(line)).toContain("2 reads (POST /graphql One, POST /graphql Two)");
    expect(line.hint).not.toContain(":mcp request");
  });

  test("two routes alike are told apart by their ids, each its own run", () => {
    const routes = [
      ["a1", "GET", "/same", ""],
      ["a2", "GET", "/same", ""],
    ];
    const line = ask(withWhat({ reads: ["a1", "a2"], writes: [], only: ["a1", "a2"], routes }));
    expect(line.parts.slice(12, 25)).toEqual([
      { text: "2 reads (" },
      { text: "GET" },
      { text: " " },
      { text: "/same", isolate: "ltr" },
      { text: " " },
      { text: "a1", isolate: "ltr" },
      { text: ", " },
      { text: "GET" },
      { text: " " },
      { text: "/same", isolate: "ltr" },
      { text: " " },
      { text: "a2", isolate: "ltr" },
      { text: ")" },
    ]);
    expect(line.hint).not.toContain(":mcp request");
    // An id cut short only matters when it tells two routes apart: then the hint names
    // `:mcp request`, which shows it whole.
    const long = "x".repeat(80);
    const alone = ask(
      withWhat({ reads: [long], writes: [], only: [long], routes: [[long, "GET", "/a", ""]] }),
    );
    expect(alone.hint).not.toContain(":mcp request");
    const clash = ask(
      withWhat({
        reads: [`${long}1`, `${long}2`],
        writes: [],
        only: [`${long}1`, `${long}2`],
        routes: [
          [`${long}1`, "GET", "/same", ""],
          [`${long}2`, "GET", "/same", ""],
        ],
      }),
    );
    expect(clash.hint).toContain(":mcp request shows the list");
  });

  test("a long purpose is cut at its end, and the slot's hint says `:` shows the list", () => {
    const line = ask(withWhat({ purpose: `${"a".repeat(70)}END` }), true);
    expect(text(line)).toContain(`for "${"a".repeat(59)}…": `);
    expect(line.hint).toBe(
      "k keep · t try, reads only, until this agent quits · n no · : shows the list",
    );
  });

  test("media types and values of another shape are dropped", () => {
    const media = [
      "r1",
      [5, "a/b"],
      ["r1", 5],
      ["r1", "a/b", "Content-Type", "x"],
      ["r1", "a/b", "Accept"],
    ];
    expect(text(ask(withWhat({ media })))).not.toContain("sends");
    const values = ["k", [5, "v"], ["k", 5], { 0: "k", 1: "v" }];
    expect(text(ask(withWhat({ values })))).not.toContain("always sends");
    expect(text(ask(withWhat({ values: "k" })))).not.toContain("always sends");
    // A pair with more after it is still a name and a value.
    expect(text(ask(withWhat({ values: [["k", "v", "x"]] })))).toContain("always sends k v, as");
  });

  test("six values are all named; the seventh is counted", () => {
    const six = Array.from({ length: 6 }, (_, i) => [`n${i}`, `v${i}`]);
    const line = ask(withWhat({ values: six }));
    expect(text(line)).toContain("n5 v5, as the site did");
    expect(text(line)).not.toContain("more");
    expect(line.hint).not.toContain(":mcp request");
  });

  test("a value or name cut short sends the user to `:mcp request`", () => {
    const long = "v".repeat(80);
    expect(ask(withWhat({ values: [["k", long]] })).hint).toContain(":mcp request shows the list");
    expect(ask(withWhat({ values: [[long, "v"]] })).hint).toContain(":mcp request shows the list");
    expect(ask(withWhat({ values: [["k", "v"]] })).hint).not.toContain(":mcp request");
  });

  test("searches sent by POST: only well-formed ones of the proposal's writes", () => {
    const searches = (s: unknown) => withWhat({ searches: s });
    expect(offersReads(searches([["w1", "POST", "/search"]]))).toBe(true);
    for (const bad of [
      ["w1", "POST"],
      ["w1", "POST", "/search", "x"],
      ["w1", "POST", 5],
      [5, "POST", "/search"],
      ["r1", "POST", "/search"],
    ]) {
      expect(offersReads(searches([bad]))).toBe(false);
    }
    // A search whose id has a route keeps the route the recording named.
    const line = ask(
      withWhat({ reads: [], writes: ["w1"], only: ["w1"], searches: [["w1", "POST", "/search"]] }),
    );
    expect(text(line)).toContain("(POST /b Op)");
    expect(text(line)).not.toContain("/search");
    const noRoute = ask(
      withWhat({
        reads: [],
        writes: ["s1"],
        only: ["s1"],
        routes: [],
        searches: [["s1", "POST", "/search"]],
      }),
    );
    expect(text(noRoute)).toContain("(POST /search)");
  });

  test("a recorded write or read is not asked as a proposal", () => {
    const call = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: {
        recorded: true,
        service: "shop",
        method: "POST",
        url: "https://shop.example/b",
        host: "shop.example",
        write: { fields: [] },
      },
    };
    expect(text(ask(call))).toBe(
      "▲ c wants to send a request: shop → POST https://shop.example/b  no body",
    );
  });
});

describe("a published API's proposal and the recording's questions, part by part", () => {
  test("a proposal's verb in the warning colour, and the slot's hint for its list", () => {
    const q = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: {
        proposal: true,
        name: "pets",
        spec: "https://pets.example/openapi.json",
        base: "https://pets.example/v1",
        host: "pets.example",
        cut: true,
      },
    };
    const line = ask(q, true);
    expect(line.parts.slice(0, 6)).toEqual([
      ...who,
      { text: "proposes an API", warn: true },
      { text: ": " },
    ]);
    expect(line.hint).toBe("t try until this agent quits · k keep · n no · : shows the list");
  });

  test("a recording's question: the verb in the warning colour, the site in bold", () => {
    const q = {
      tool: "vimma_api_record",
      label: { client: "c" },
      what: { record: true, site: "shop.example", name: "shop" },
    };
    expect(ask(q).parts.slice(0, 5)).toEqual([
      { text: "▲", warn: true },
      { text: " " },
      { text: "c", isolate: "auto" },
      { text: " wants to record ", warn: true },
      { text: "shop.example", strong: true, isolate: "ltr" },
    ]);
    expect(stepText({ tool: "vimma_api_record", what: {} })).toBe("asked about a recording");
    expect(stepText({ tool: "vimma_api_record", what: { stop: true, name: "shop" } })).toBe(
      'stopped the recording "shop"',
    );
  });

  test("the sign-in question: Vimma's sentence in the warning colour, the site in bold", () => {
    const q = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: {
        shareSignIn: true,
        service: "shop",
        site: "shop.example",
        method: "GET",
        url: "https://shop.example/a",
        host: "shop.example",
      },
    };
    expect(ask(q).parts).toEqual([
      ...who,
      { text: "wants to use your sign-in on ", warn: true },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: " for ", warn: true },
      { text: "shop", warn: true, isolate: "ltr" },
      { text: " in every chat", warn: true },
      { text: ": it is the agent workspace's, and this chat's own tabs are not signed in · " },
      { text: "first call " },
      { text: "GET", strong: true },
      { text: " " },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: "/a", isolate: "ltr" },
    ]);
    // A batch of one is a first call; of two or more, the first of them.
    expect(text(ask({ ...q, what: { ...q.what, batch: 1 } }))).toContain("· first call GET");
    expect(text(ask({ ...q, what: { ...q.what, batch: 1200 } }))).toContain(
      "· first of 1,200 requests GET",
    );
    expect(text(ask({ ...q, what: { ...q.what, batch: 2.5 } }))).toContain("· first call GET");
  });
});

describe("a write through an API, part by part (agent-apis behaviour 17, recorded-apis 26)", () => {
  const write = {
    tool: "vimma_api_call",
    label: { client: "c" },
    what: {
      service: "shop",
      method: "POST",
      url: "https://shop.example/b",
      host: "shop.example",
      session: "shop.example",
      write: {
        fields: [{ name: "q", value: "1" }],
        graphql: "AddItem",
        unknown: true,
        long: 600,
        headers: 1,
        derived: ["get-x", 5],
        fetched: [["p1", "get-y"], ["bad"], [1, "x"], "p2"],
      },
    },
  };
  const withWrite = (over: Record<string, unknown>) => ({
    ...write,
    what: { ...write.what, write: { ...write.what.write, ...over } },
  });

  test("a recorded write: the sign-in's site, the operation's name and what Vimma adds", () => {
    expect(ask(write).parts).toEqual([
      ...who,
      { text: "wants to send a request with the agent workspace's sign-in on ", warn: true },
      { text: "shop.example", warn: true, isolate: "ltr" },
      { text: ": " },
      { text: "shop", isolate: "auto" },
      { text: " → " },
      { text: "POST", strong: true },
      { text: " " },
      { text: "https://", isolate: "ltr" },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: "/b", isolate: "ltr" },
      { text: "  " },
      { text: "AddItem", isolate: "ltr" },
      { text: "  " },
      { text: "q", isolate: "auto" },
      { text: " " },
      { text: "1", isolate: "auto" },
      { text: " · with p1 from get-y", isolate: "ltr" },
      { text: " · with a token from get-x", isolate: "ltr" },
      { text: " · Vimma cannot tell whether it reads or writes", warn: true },
      { text: " · the body (600 characters) is not shown whole", warn: true },
      { text: " · with 1 header (:mcp request shows them)" },
    ]);
  });

  test("a GraphQL operation without variables says so", () => {
    expect(
      ask(withWrite({ fields: [], unknown: false, long: 0, headers: 0 })).parts.slice(-5),
    ).toEqual([
      { text: "AddItem", isolate: "ltr" },
      { text: "  " },
      { text: "no variables" },
      { text: " · with p1 from get-y", isolate: "ltr" },
      { text: " · with a token from get-x", isolate: "ltr" },
    ]);
    // A name that is no string names no operation.
    expect(text(ask(withWrite({ graphql: 5, fields: [] })))).toContain("/b  no body");
  });

  test("an empty body, no headers and a count that is no number add nothing", () => {
    const plain = withWrite({
      graphql: undefined,
      fields: [],
      long: 0,
      headers: 0,
      derived: undefined,
      fetched: undefined,
    });
    expect(text(ask(plain))).toMatch(/\/b {2}no body$/);
    expect(text(ask(withWrite({ long: 2.5, headers: 2.5 })))).not.toMatch(/characters|header/);
    expect(text(ask(withWrite({ headers: 3 })))).toContain(" · with 3 headers (:mcp request");
  });

  test("a session that is no string is no sign-in", () => {
    const odd = { ...write, what: { ...write.what, session: 5, write: { fields: [] } } };
    expect(text(ask(odd))).toBe(
      "▲ c wants to send a request: shop → POST https://shop.example/b  no body",
    );
  });

  test("a recorded read names the sign-in's site in bold, its own run", () => {
    const read = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: {
        service: "shop",
        method: "GET",
        url: "https://shop.example/a",
        host: "shop.example",
        session: "shop.example",
      },
    };
    expect(ask(read).parts.slice(2, 5)).toEqual([
      { text: " wants to read shop with the agent workspace's sign-in on " },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: ": " },
    ]);
  });

  test("a batch: each request numbered, a long body and the headers said once, after them", () => {
    const batch = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: {
        service: "shop",
        host: "shop.example",
        write: {},
        batch: [
          {
            method: "DELETE",
            url: "https://shop.example/a",
            host: "shop.example",
            write: { headers: 2, long: 900 },
          },
          null,
        ],
        long: 1,
        headers: true,
      },
    };
    expect(ask(batch).parts).toEqual([
      ...who,
      { text: "wants to send 2 requests", warn: true },
      { text: ": " },
      { text: "shop", isolate: "auto" },
      { text: " → " },
      { text: "1. " },
      { text: "DELETE", strong: true },
      { text: " " },
      { text: "https://", isolate: "ltr" },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: "/a", isolate: "ltr" },
      { text: "  " },
      { text: "no body" },
      { text: " · " },
      { text: "2. " },
      { text: "", strong: true },
      { text: " " },
      { text: "  " },
      { text: "no body" },
      { text: " · 1 body over 500 characters is not shown whole", warn: true },
      { text: " · with headers (:mcp request shows them)" },
    ]);
    expect(ask(batch, true).hint).toBe("y send all 2 · n stop · : shows them whole");
    const many = { ...batch, what: { ...batch.what, long: 2, headers: 1 } };
    expect(text(ask(many))).toMatch(/ · 2 bodies over 500 characters are not shown whole$/);
    const none = { ...batch, what: { ...batch.what, long: 0 } };
    expect(text(ask(none))).not.toContain("over 500");
    const notInteger = { ...batch, what: { ...batch.what, long: 1.5 } };
    expect(text(ask(notInteger))).not.toContain("over 500");
    // A batch whose list is no list is a single write.
    expect(text(ask({ ...batch, what: { ...batch.what, batch: "x" } }))).toContain(
      "wants to send a request:",
    );
  });

  test("a batch of one operation, summed up: the method in bold, each field its own run", () => {
    const summed = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: {
        service: "shop",
        host: "shop.example",
        write: {},
        batch: [{}, {}, {}],
        summary: {
          count: 3,
          method: "POST",
          url: "https://shop.example/x",
          host: "shop.example",
          fields: [{ name: "a", value: "1" }, null],
        },
      },
    };
    expect(ask(summed).parts.slice(8)).toEqual([
      { text: "3× " },
      { text: "POST", strong: true },
      { text: " " },
      { text: "https://", isolate: "ltr" },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: "/x", isolate: "ltr" },
      { text: "  " },
      { text: "a", isolate: "auto" },
      { text: " " },
      { text: "1", isolate: "auto" },
      { text: " · " },
      { text: "", isolate: "auto" },
      { text: " " },
      { text: "", isolate: "auto" },
    ]);
    const bare = {
      ...summed,
      what: { ...summed.what, summary: { ...summed.what.summary, fields: undefined } },
    };
    expect(text(ask(bare))).toMatch(/3× POST https:\/\/shop\.example\/x {2}no body$/);
    // A summary that is no object sums up nothing: each request is listed.
    const notSummed = { ...summed, what: { ...summed.what, summary: true } };
    expect(text(ask(notSummed))).toContain("1. ");
  });
});

describe("page checkpoints, part by part (mcp-checkpoints C3, agent-typed-sends Y2, task-sites T5 and T7)", () => {
  test("a send of what the agent typed: the text its own run, the site in bold", () => {
    const q = {
      tool: "vimma_activate",
      label: { client: "c" },
      what: { typed: { text: "hello", site: "shop.example" }, elements: true, here: { site: "x" } },
    };
    expect(ask(q).parts).toEqual([
      ...who,
      { text: "wants to send what it typed", warn: true },
      { text: ": " },
      { text: '"' },
      { text: "hello", isolate: "auto" },
      { text: '" on ' },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: ", then vimma_elements" },
    ]);
    // A payment that also sends typed text asks as a payment; typed text that is no object is
    // a form's question.
    const pay = { ...q, what: { pay: { text: "Pay", site: "shop.example" }, typed: q.what.typed } };
    expect(text(ask(pay))).toBe('▲ c wants to pay: "Pay" on shop.example');
    const form = {
      ...q,
      what: {
        typed: true,
        submit: { method: "post", host: "a.example", action: "https://a.example/x" },
      },
    };
    expect(text(ask(form))).toBe('▲ c wants to send a form: "" → POST a.example/x (0 fields)');
    expect(checkpointNotice(form as never)).toBe("allowed sending the form to a.example");
  });

  test("a payment's count of writes under m names the site, its own run", () => {
    const q = {
      tool: "vimma_activate",
      label: { client: "c" },
      what: { pay: { keys: "enter", site: "shop.example", underM: 2, underMOn: "other.example" } },
    };
    expect(ask(q).parts.slice(6)).toEqual([
      { text: "keys " },
      { text: "enter", isolate: "ltr" },
      { text: " on " },
      { text: "shop.example", strong: true, isolate: "ltr" },
      { text: " · 2 writes ran under m" },
      { text: " on " },
      { text: "other.example", isolate: "ltr" },
    ]);
    // A payment that is null is none.
    expect(
      checkpointText({
        tool: "vimma_activate",
        what: { pay: null, submit: { host: "a.example" } },
      }),
    ).toBe("▲ asked to send a form to a.example");
  });

  test("a show with no warning adds nothing after the workspace", () => {
    const q = {
      tool: "vimma_show",
      label: { client: "c" },
      what: { index: 2, title: "T", url: "https://a.example/x", secrets: true },
    };
    expect(ask(q).parts.slice(-3)).toEqual([
      { text: ' (switches you to "' },
      { text: "agent", isolate: "auto" },
      { text: '")' },
    ]);
  });

  test("an address on a new site: the site in bold, its own run; null is no new site", () => {
    const q = {
      tool: "vimma_keys",
      label: { client: "c" },
      what: {
        index: 1,
        title: "T",
        url: "https://a.example/",
        keys: "gg",
        newSite: { site: "b.example" },
      },
    };
    expect(ask(q).parts.slice(6)).toEqual([
      { text: "a.example", isolate: "ltr" },
      { text: "  keys: " },
      { text: "gg", isolate: "ltr" },
      { text: " on " },
      { text: "b.example", strong: true, isolate: "ltr" },
      { text: " · a site this task has not used", warn: true },
    ]);
    const none = { ...q, what: { ...q.what, newSite: null } };
    expect(text(ask(none))).toBe('◇ c wants vimma_keys: 1 "T" a.example  keys: gg');
    expect(siteAddedNotice(none)).toBe("◇ c:  is one of this task's sites until the grant ends");
    expect(siteAddedNotice({ ...q, what: {} })).toBe(
      "◇ c:  is one of this task's sites until the grant ends",
    );
  });
});

describe("`:mcp request`'s view: each question's own (agent-apis Delivery 8, recorded-apis 17, 41)", () => {
  const signIn = {
    tool: "vimma_api_call",
    label: { client: "c" },
    what: { shareSignIn: true, service: "shop", site: "shop.example" },
  };

  test("a question with no text sent shows an empty body, or says there is none", () => {
    expect(requestView(signIn)?.body).toBe("");
    const batch = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: { service: "shop", host: "h", write: {}, batch: [{}] },
    };
    expect(requestView(batch)?.body).toBe("");
    const single = {
      ...batch,
      what: { ...batch.what, batch: undefined, method: "POST", url: "u" },
    };
    expect(requestView(single)?.body).toBe("no body");
  });

  test("only an API call's write is a request: a save or a read carrying write keys is not", () => {
    const save = {
      tool: "vimma_save",
      label: { client: "c" },
      what: { name: "a", whole: "x", write: {}, batch: [{}], host: "h" },
    };
    expect(requestView(save)?.title).toBe(
      '▲ c wants to save a file: "a"  unknown size, 0 lines, to ',
    );
    expect(opensRequestList(save)).toBe(false);
    const read = {
      tool: "vimma_api_call",
      label: { client: "c" },
      what: { batch: [{}], only: ["a"] },
    };
    expect(requestView(read)).toBeNull();
    expect(opensRequestList(read)).toBe(false);
    expect(opensRequestList({ tool: "vimma_api_call" } as never)).toBe(false);
    // A save without its text has nothing to show.
    expect(requestView({ ...save, what: { name: "a" } })).toBeNull();
  });

  test("a format character below U+1000 shows as four hex digits", () => {
    const save = { tool: "vimma_save", label: { client: "c" }, what: { name: "a", whole: "x­y" } };
    expect(requestView(save)?.body).toBe("x⟨U+00AD⟩y");
  });

  test("a recorded proposal's list: no purpose is an empty one, and each kept value a line", () => {
    const q = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: {
        proposal: true,
        recorded: true,
        name: "shop",
        site: "s",
        only: ["a"],
        added: ["a"],
        values: [
          ["k", "v"],
          ["k2", "v2"],
        ],
      },
    };
    expect(requestView(q)).toEqual({
      title: "▲ c asks to use s as shop",
      body: 'the agent says: ""\nonly:\n(write) · "a"\nkept: "k" = "v"\nkept: "k2" = "v2"',
      answer: "t, k or n",
    });
  });

  test("only a widening marks what it adds", () => {
    const q = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: { proposal: true, name: "pets", base: "b", only: ["a", "b"], added: ["a"] },
    };
    expect(requestView(q)?.body).toBe('only:\n"a"\n"b"');
    expect(requestView({ ...q, what: { ...q.what, widen: true } })?.body).toBe(
      'only, widened:\n"a" (added)\n"b"',
    );
  });
});

describe("the m of a write's question (agent-apis behaviours 39, 42 and 50)", () => {
  const write = {
    tool: "vimma_api_call",
    label: { client: "c" },
    what: {
      service: "gh",
      method: "POST",
      url: "https://api.github.com/x",
      host: "api.github.com",
      write: { fields: [] },
      more: {
        key: "k",
        count: 10,
        op: "issues/add",
        fixed: [{ value: "o" }, null, { value: "v".repeat(50) }],
        free: "n",
      },
    },
  };
  const withMore = (more: unknown) => ({ ...write, what: { ...write.what, more } });

  test("the fixed values, each cut at its end, a hole as an empty one", () => {
    const fixed = `o//${"v".repeat(39)}…`;
    expect(ask(write).hint).toBe(
      `y send it · m this and 10 more issues/add in ${fixed}, any n · n stop · ` +
        ":mcp request shows it whole",
    );
    expect(moreNotice(write, "ctrl+b shift+a")).toBe(
      `allowed gh POST https://api.github.com/x and 10 more issues/add in ${fixed}, any n ` +
        "without asking, until the grant ends (ctrl+b shift+a ends it)",
    );
    expect(ask(withMore({ key: "k", count: 10, op: "o", fixed: "x" })).hint).toBe(
      "y send it · m this and 10 more o · n stop · :mcp request shows it whole",
    );
  });

  test("an allowance that is no object offers no m", () => {
    for (const more of [true, "x", null, undefined]) {
      expect(ask(withMore(more)).hint).toBe("y send it · n stop · :mcp request shows it whole");
      expect(moreLogWhy(withMore(more))).toBe("0");
      expect(moreAnswerText(withMore(more))).toBe("→ you allowed this and 0 more of ");
    }
    expect(moreLogWhy({} as never)).toBe("0");
    expect(moreAnswerText({} as never)).toBe("→ you allowed this and 0 more of ");
  });

  test("m is offered on a single API write with an allowance it may make, only", () => {
    expect(offersMore(write)).toBe(true);
    expect(offersMore({ ...write, tool: "vimma_activate" })).toBe(false);
    expect(offersMore({ ...write, what: { ...write.what, write: undefined } })).toBe(false);
    expect(offersMore({ ...write, what: { ...write.what, batch: [] } })).toBe(false);
    expect(offersMore(withMore(undefined))).toBe(false);
    expect(offersMore(withMore("k"))).toBe(false);
    expect(offersMore(withMore({ ...write.what.more, key: 5 }))).toBe(false);
    expect(offersMore(withMore({ ...write.what.more, key: "" }))).toBe(true);
    expect(offersMore({ tool: "vimma_api_call" } as never)).toBe(false);
  });
});

describe("keys, notices and the log for questions of every kind", () => {
  test("a yes-or-no question takes y in each of its spellings, and r only where offered", () => {
    for (const key of ["y", "Y", "shift+y"]) {
      expect(promptKey({ count: "" }, key, { yesNo: true })).toEqual({
        kind: "answer",
        answer: { kind: "once" },
      });
    }
    expect(promptKey({ count: "" }, "z", { propose: true, reads: true })).toEqual({
      kind: "ignore",
    });
  });

  test("the tried APIs a revoke ended", () => {
    expect(triesEnded(0)).toBe("");
    expect(triesEnded(1)).toBe(
      " and 1 tried API (:api keep <name> still keeps it until Vimma quits)",
    );
    expect(triesEnded(2)).toBe(
      " and 2 tried APIs (:api keep <name> still keeps one until Vimma quits)",
    );
  });

  test("only an API call's grant covers a service's sign-in", () => {
    const q = {
      tool: "vimma_open",
      label: { client: "c" },
      what: { session: "s.example", service: "x" },
    };
    expect(grantNotice(q as never, null, 0, "ctrl+b shift+a")).toBe(
      "c may go on until its grant ends (ctrl+b shift+a ends it)",
    );
  });

  test("a refusal is an API call's, with a reason, cut at its end", () => {
    expect(refusedCall({ tool: "vimma_api_call", what: { refused: "" } })).toBe(false);
    expect(refusedCall({ tool: "vimma_open", what: { refused: "x" } })).toBe(false);
    expect(refusedCall({ tool: "vimma_api_call" })).toBe(false);
    expect(
      stepText({
        tool: "vimma_api_call",
        what: { service: "s", host: "h", refused: "r".repeat(200) },
      }),
    ).toBe(`did not call the s API at h: ${"r".repeat(159)}…`);
  });

  test("a save's pages and why following stopped, only as Vimma's own words", () => {
    const save = (over: Record<string, unknown>) => ({
      tool: "vimma_save",
      label: { client: "c" },
      what: { name: "a.csv", type: "CSV", ext: "csv", dir: "~/Downloads", ...over },
    });
    expect(ask(save({ pages: 3, remain: "stopped" })).parts).toEqual([
      ...who,
      { text: "wants to save a file", warn: true },
      { text: ': "' },
      { text: "a.csv", isolate: "auto" },
      { text: '" CSV (.csv) unknown size, 0 lines from 3 pages, stopped, to ' },
      { text: "~/Downloads", isolate: "ltr" },
    ]);
    for (const over of [{ pages: 1 }, { pages: "3" }, { remain: 5 }, { remain: "" }]) {
      expect(text(ask(save(over)))).toBe(
        '▲ c wants to save a file: "a.csv" CSV (.csv) unknown size, 0 lines, to ~/Downloads',
      );
    }
  });

  test("a write's notices and alerts are an API call's only", () => {
    const save = {
      tool: "vimma_save",
      label: { client: "c" },
      what: { write: {}, batch: [1], host: "h", name: "n", dir: "d", method: "POST" },
    };
    expect(deniedNotice(save as never, "user")).toBe('stopped a save of "n" by c');
    expect(checkpointNotice(save as never)).toBe('allowed saving "n" to d');
    const single = { ...save, what: { ...save.what, batch: undefined } };
    expect(deniedNotice(single as never, "user")).toBe('stopped a save of "n" by c');
    expect(checkpointNotice(single as never)).toBe('allowed saving "n" to d');
    expect(agentAlertText(single as never)).toBe("c asks to save a file");
    expect(agentAlertText({ tool: "vimma_save", label: { client: "c" } } as never)).toBe(
      "c asks to save a file",
    );
    expect(agentAlertText({ tool: "vimma_api_call", label: { client: "c" } } as never)).toBe(
      "c asks to use Vimma's agent workspace (call a service's API)",
    );
    expect(
      agentAlertText({
        tool: "vimma_save",
        label: { client: "c" },
        what: { service: "gh" },
      } as never),
    ).toBe("c asks to save an API reply");
  });

  test("a widening's or a search's notice is a proposal's only", () => {
    const form = {
      tool: "vimma_activate",
      label: { client: "c" },
      what: { submit: { host: "a.example" }, widen: true, name: "x" },
    };
    expect(checkpointNotice(form as never)).toBe("allowed sending the form to a.example");
    expect(checkpointNotice(form as never, false, "reads")).toBe(
      "allowed sending the form to a.example",
    );
    // `k`, the default, on a kept service's widening keeps it.
    const kept = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: { proposal: true, recorded: true, widen: true, keeps: true, name: "shop" },
    };
    expect(checkpointNotice(kept as never)).toBe('allowed keeping "shop" in apis/');
  });

  test("the log names an m answer's count only for an m answer", () => {
    expect(
      logCells({ at: 0, client: "c", tool: "vimma_open", outcome: "yes", why: "10" } as never)
        .outcome,
    ).toBe("allowed");
  });

  test("a row without a service or host is found by its agent only", () => {
    const row = { at: 0, client: "c", tool: "vimma_open", outcome: "yes" };
    expect(logMatches(row as never, { text: "stryker" })).toBe(false);
    expect(logMatches(row as never, { text: "c" })).toBe(true);
  });

  test("the log's service and host are strings the question showed", () => {
    expect(logPlace({ proposal: true, name: 5 })).toEqual({});
    expect(logPlace({ host: 5 })).toEqual({});
    expect(logPlace({ url: ["https://a.example/x"] })).toEqual({});
  });
});

describe("which question a `what` is: its tool first (recorded-apis 41, 48; agent-apis 30)", () => {
  test("each kind of question is its own tool's, and a question without `what` is none", () => {
    expect(isRecordAsk({ tool: "vimma_api_record" } as never)).toBe(false);
    expect(isRecordAsk({ tool: "vimma_open", what: { record: true } })).toBe(false);
    expect(isSignInAsk({ tool: "vimma_api_call" } as never)).toBe(false);
    expect(isSignInAsk({ tool: "vimma_open", what: { shareSignIn: true } })).toBe(false);
    expect(isProposal({ tool: "vimma_api_propose" } as never)).toBe(false);
    expect(isProposal({ tool: "vimma_open", what: { proposal: true } })).toBe(false);
  });

  test("only a recorded service's widening may offer k", () => {
    const widen = { tool: "vimma_api_propose", what: { proposal: true, widen: true, keeps: true } };
    expect(offersKeep(widen)).toBe(false);
    expect(offersKeep({ ...widen, what: { ...widen.what, recorded: true } })).toBe(true);
  });

  test("a form that carries a write's keys is asked as a form", () => {
    const q = {
      tool: "vimma_activate",
      label: { client: "c" },
      what: {
        submit: { method: "post", host: "a.example", action: "https://a.example/x" },
        write: {},
        batch: [],
      },
    };
    expect(text(ask(q))).toBe('▲ c wants to send a form: "" → POST a.example/x (0 fields)');
  });
});

describe("a published API's proposal and its description's read, part by part (agent-apis 23, 31)", () => {
  test("without operations or a purpose, the proposal ends with what the service may do", () => {
    const q = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: {
        proposal: true,
        name: "pets",
        spec: "s",
        base: "https://pets.example/v1",
        host: "pets.example",
      },
    };
    expect(ask(q).parts).toEqual([
      ...who,
      { text: "proposes an API", warn: true },
      { text: ": " },
      { text: '"' },
      { text: "pets", isolate: "ltr" },
      { text: '" → requests go to ' },
      { text: "https://", isolate: "ltr" },
      { text: "pets.example", strong: true, isolate: "ltr" },
      { text: "/v1", isolate: "ltr" },
      { text: " · description " },
      { text: "s", isolate: "ltr" },
      { text: " · reads only, no token" },
    ]);
  });

  test("the read of a description names the proposal, its own run", () => {
    const q = {
      tool: "vimma_api_propose",
      label: { client: "c" },
      what: { name: "pets", spec: "https://pets.example/o.json", specHost: "pets.example" },
    };
    expect(ask(q).parts.slice(3, 6)).toEqual([
      { text: 'read the description of "' },
      { text: "pets", isolate: "ltr" },
      { text: '" at ' },
    ]);
  });
});

describe("a recorded proposal's ids and paths (security M90, recorded-apis behaviour 68)", () => {
  const q = (over: Record<string, unknown>) => ({
    tool: "vimma_api_propose",
    label: { client: "c" },
    what: {
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      purpose: "p",
      total: 1,
      ...over,
    },
  });

  test("a long id or path is cut in its middle, where ids differ least", () => {
    const id = `${"a".repeat(40)}${"z".repeat(40)}`;
    expect(text(ask(q({ reads: [id], only: [id] })))).toContain(
      `1 read (${"a".repeat(30)}…${"z".repeat(29)})`,
    );
    const path = `/${"a".repeat(40)}/${"z".repeat(40)}`;
    expect(text(ask(q({ reads: ["r"], only: ["r"], routes: [["r", "GET", path, ""]] })))).toContain(
      `1 read (GET /${"a".repeat(29)}…${"z".repeat(29)})`,
    );
  });

  test("a path with a character outside the plain ones is escaped whole", () => {
    const line = ask(q({ reads: ["r"], only: ["r"], routes: [["r", "GET", "<b>/a", ""]] }));
    expect(text(line)).toContain('1 read (GET "<b>/a")');
  });

  test("an id that is null is empty, and ids that are no list are none", () => {
    expect(text(ask(q({ reads: [null], only: [null] })))).toContain(`1 read ("")`);
    expect(text(ask(q({ reads: "r", writes: ["w"], only: ["w"] })))).not.toContain("read (");
  });

  test("a total of one request says so", () => {
    expect(text(ask(q({ reads: ["r"], only: ["r"] })))).toMatch(/ · 1 of the 1 request recorded$/);
  });

  test("a media entry that is no list names no type", () => {
    expect(requestView(q({ reads: ["a"], only: ["a"], media: ["ax"] }))?.body).toBe(
      'the agent says: "p"\nonly:\n(read) · "a"',
    );
  });
});

test("an MCP client's name is whole, even with the separator a conversation's name has", () => {
  const save = { tool: "vimma_save", label: { client: "Foo · Bar" } };
  expect(agentAlertText({ ...save, conn: "c1" } as never)).toBe("Foo · Bar asks to save a file");
});
