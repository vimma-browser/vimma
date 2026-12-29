// Edges of the agent API commands' socket checks (docs/specs/agent-apis.md behaviours 9 to 14, 21,
// 22, 38 and 55; docs/specs/agent-export.md behaviours 11, 13 and 17; docs/specs/recorded-apis.md
// behaviours 5, 15 and 16; docs/security/12-agents-mcp.md):
// each limit and each refusal the mutation run (issue #1693) found unpinned. Accepted values sit
// exactly on a limit; refused ones are one step past it, or of a type a loose check would let in.
import { describe, expect, test } from "vitest";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN, wrapUntrusted } from "../src/agent/agent.ts";
import {
  AGENT_COMMANDS,
  CONTROL_COMMANDS,
  MAX_API_CALLS,
  RESERVED_COMMANDS,
  parseAgentRequest,
  validateMessage,
} from "../src/control/control.ts";

const req = (command: string, args: Record<string, unknown>) => ({
  type: "request",
  id: 1,
  command,
  args,
});
const errorsOf = (message: unknown) => validateMessage(message).errors;
const result = (command: string, value: unknown) =>
  validateMessage({ type: "response", id: 1, ok: true, result: value }, { command }).errors;
const fenced = (text: string) => `${UNTRUSTED_OPEN}\n${text}\n${UNTRUSTED_CLOSE}`;

describe("agent-api-find's arguments", () => {
  const find = (args: Record<string, unknown>) => errorsOf(req("agent-api-find", args));

  test("a service with an operation id is a whole request", () => {
    expect(find({ service: "pets", operation: "getPetById" })).toEqual([]);
  });

  test("an operation without a service is refused for that", () => {
    expect(find({ operation: "getPetById" })).toEqual(["a query or an operation needs a service"]);
  });

  test("a query of 200 characters passes; 201 do not", () => {
    expect(find({ service: "pets", query: "q".repeat(200) })).toEqual([]);
    expect(find({ service: "pets", query: "q".repeat(201) })).toEqual([
      "query must be 1 to 200 characters without control characters",
    ]);
  });
});

describe("agent-api-call's arguments", () => {
  const call = (args: Record<string, unknown>) =>
    errorsOf(req("agent-api-call", { service: "pets", operation: "getPetById", ...args }));
  const FIELDS =
    "fields must be a list of at most 50 dotted paths of 1 to 200 printable characters";

  test("a single call takes its parameters by name", () => {
    expect(call({ args: { petId: 1 } })).toEqual([]);
  });

  test("a batch's calls go without args, as without operation and body", () => {
    const calls = [{ operation: "addPet" }, { operation: "addPet" }];
    expect(errorsOf(req("agent-api-call", { service: "pets", calls, args: {} }))).toEqual([
      "calls replaces operation, args and body: send one or the other",
    ]);
  });

  test("fields: 50 paths of 200 characters pass; one more path or character does not", () => {
    expect(call({ fields: Array.from({ length: 50 }, (_, i) => `f${i}`) })).toEqual([]);
    expect(call({ fields: Array.from({ length: 51 }, (_, i) => `f${i}`) })).toEqual([FIELDS]);
    expect(call({ fields: ["x".repeat(200)] })).toEqual([]);
    expect(call({ fields: ["x".repeat(201)] })).toEqual([FIELDS]);
  });

  test("fields: every path is checked, not only the first", () => {
    expect(call({ fields: ["id", ""] })).toEqual([FIELDS]);
    expect(call({ fields: ["id", "name.é"] })).toEqual([FIELDS]);
  });

  test("fields: an empty path, a path in a list, and a path that is not ASCII are refused", () => {
    expect(call({ fields: [""] })).toEqual([FIELDS]);
    expect(call({ fields: [["id"]] })).toEqual([FIELDS]);
    // The printable test covers the whole path: a character outside ASCII at its start counts.
    expect(call({ fields: ["éid"] })).toEqual([FIELDS]);
    expect(call({ fields: ["idé"] })).toEqual([FIELDS]);
  });
});

describe("agent-api-propose's arguments", () => {
  const base = {
    name: "petstore",
    spec: "https://petstore3.swagger.io/api/v3/openapi.json",
    base: "https://petstore3.swagger.io/api/v3",
    purpose: "list the pets that are sold",
  };
  const propose = (args: Record<string, unknown>) =>
    errorsOf(req("agent-api-propose", { ...base, ...args }));
  const ONLY = "only must be a list of at most 16 tags or paths of 1 to 200 printable characters";

  test("an address of 2048 characters passes", () => {
    const long = `https://a.example/${"x".repeat(2048 - 18)}`;
    expect(long).toHaveLength(2048);
    expect(propose({ spec: long, base: long })).toEqual([]);
  });

  test("an address in a list is refused, though the list reads as the same text", () => {
    const SPEC = "spec must be an address of 1 to 2048 printable ASCII characters without spaces";
    expect(propose({ spec: [base.spec] })).toEqual([SPEC]);
    expect(propose({ base: [base.base] })).toEqual([SPEC.replace("spec", "base")]);
  });

  test("only: 16 entries of 200 characters pass", () => {
    expect(propose({ only: Array.from({ length: 16 }, (_, i) => `t${i}`) })).toEqual([]);
    expect(propose({ only: ["x".repeat(200)] })).toEqual([]);
  });

  test("only: an entry that is itself a list is refused", () => {
    expect(propose({ only: [["issues"]] })).toEqual([ONLY]);
  });
});

describe("parseAgentRequest for agent-api-call", () => {
  const one = { service: "pets", operation: "addPet" };

  test("a body is handed on", () => {
    expect(parseAgentRequest("agent-api-call", { ...one, body: { name: "Rex" } })).toStrictEqual({
      command: "agent-api-call",
      args: { ...one, body: { name: "Rex" } },
    });
  });

  test("max_chars and save_as are absent when not sent, and handed on when sent", () => {
    expect(parseAgentRequest("agent-api-call", one)).toStrictEqual({
      command: "agent-api-call",
      args: one,
    });
    expect(
      parseAgentRequest("agent-api-call", { ...one, max_chars: 900, save_as: "pets.json" }),
    ).toStrictEqual({
      command: "agent-api-call",
      args: { ...one, max_chars: 900, save_as: "pets.json" },
    });
  });
});

describe("agent-api-find's result: the services", () => {
  const service = {
    name: "pets",
    host: "petstore3.swagger.io",
    auth: "none",
    token: false,
    operations: 19,
    proposed: false,
  };
  const services = (value: unknown) => result("agent-api-find", { services: value });

  test("services that are not a list, or a service that is not an object, are refused", () => {
    expect(services("pets")).toEqual(["result.services must be an array"]);
    expect(services(["pets"])).toEqual(["result.services[0] must be an object"]);
  });

  test("a list of services takes no other field", () => {
    expect(result("agent-api-find", { services: [service], count: 1 })).toEqual([
      'unknown field "result.count"',
    ]);
  });

  test("a service's stray field, missing name and host are named with its place", () => {
    expect(services([service, { ...service, url: "x" }])).toEqual([
      'unknown field "result.services[1].url"',
    ]);
    const bare: Record<string, unknown> = { ...service };
    delete bare.name;
    delete bare.host;
    expect(services([bare])).toEqual([
      "result.services[0].name must be a string",
      "result.services[0].host must be a string",
    ]);
  });

  test("a tried service carries tried as true, and is never also proposed (behaviour 55)", () => {
    expect(services([{ ...service, tried: true }])).toEqual([]);
    expect(services([{ ...service, proposed: true }])).toEqual([]);
    expect(services([{ ...service, tried: false }])).toEqual([
      "result.services[0].tried must be true when present",
    ]);
    expect(services([{ ...service, tried: true, proposed: true }])).toEqual([
      "result.services[0] cannot be both tried and proposed",
    ]);
  });

  test("left_out, when there, is a positive count (behaviour 54)", () => {
    expect(services([{ ...service, left_out: 2 }])).toEqual([]);
    expect(services([{ ...service, left_out: 0 }])).toEqual([
      "result.services[0].left_out must be a positive integer when present",
    ]);
  });

  test("proposals, when there, is false alone, and a true is refused by name (behaviour 22)", () => {
    expect(result("agent-api-find", { services: [service], proposals: false })).toEqual([]);
    for (const proposals of [true, "off", null]) {
      expect(result("agent-api-find", { services: [service], proposals })).toEqual([
        "result.proposals must be false when present",
      ]);
    }
  });
});

describe("agent-api-find's result: operations or a signature", () => {
  const lines = fenced("getPetById  GET /pet/{petId}  Find a pet by id  read");

  test("the service is named, and a stray field is refused by name", () => {
    expect(result("agent-api-find", { operations: lines, count: 1 })).toEqual([
      "result.service must be a string",
    ]);
    expect(
      result("agent-api-find", { service: "pets", operations: lines, count: 1, more: 1 }),
    ).toEqual(['unknown field "result.more"']);
    expect(
      result("agent-api-find", { service: "pets", signature: fenced("getPetById"), more: 1 }),
    ).toEqual(['unknown field "result.more"']);
  });

  test("the operations come with their count", () => {
    expect(result("agent-api-find", { service: "pets", operations: lines })).toEqual([
      "result.count must be a non-negative integer",
    ]);
    expect(result("agent-api-find", { service: "pets", operations: lines, count: -1 })).toEqual([
      "result.count must be a non-negative integer",
    ]);
  });
});

describe("agent-api-call's result", () => {
  const reply = { header: "GET /pet/1 200", body: fenced("{}"), status: 200 };

  test("a stray field is refused by name; a missing header is named", () => {
    expect(result("agent-api-call", { ...reply, cookie: "x" })).toEqual([
      'unknown field "result.cookie"',
    ]);
    const noHeader: Record<string, unknown> = { ...reply };
    delete noHeader.header;
    expect(result("agent-api-call", noHeader)).toEqual(["result.header must be a string"]);
  });

  test("retryAfter and problem are strings when there", () => {
    expect(result("agent-api-call", { ...reply, status: 429, retryAfter: "30 s" })).toEqual([]);
    expect(result("agent-api-call", { ...reply, status: 404, problem: "check the id" })).toEqual(
      [],
    );
    expect(result("agent-api-call", { ...reply, retryAfter: 30 })).toEqual([
      "result.retryAfter must be a string",
    ]);
    expect(result("agent-api-call", { ...reply, problem: 1 })).toEqual([
      "result.problem must be a string",
    ]);
  });
});

describe("a saved reply's result (agent-export behaviour 17)", () => {
  const saved = { header: "GET /pets 200", status: 200, saved: "saved 3 rows to pets.csv" };

  test("the header and the saved line are named when missing", () => {
    expect(result("agent-api-call", { status: 200, saved: "x" })).toEqual([
      "result.header must be a string",
    ]);
    expect(result("agent-api-call", { ...saved, saved: 1 })).toEqual([
      "result.saved must be a string",
    ]);
    // A list is not a line of text, though its text has a line break.
    expect(result("agent-api-call", { ...saved, saved: ["a\nb"] })).toEqual([
      "result.saved must be a string",
    ]);
  });

  test("only a 2xx status is saved", () => {
    expect(result("agent-api-call", { ...saved, status: 299 })).toEqual([]);
    expect(result("agent-api-call", { ...saved, status: 300 })).toEqual([
      "result.status must be an HTTP status of 2xx",
    ]);
  });
});

describe("a batch's result (behaviour 38)", () => {
  const item = { header: "1. sent", body: fenced("{}") };
  const batch = (extra: Record<string, unknown>) =>
    result("agent-api-call", { summary: "all sent", items: [item], complete: true, ...extra });

  test("a summary and whether it is complete", () => {
    expect(batch({})).toEqual([]);
    expect(batch({ summary: 1 })).toEqual(["result.summary must be a string"]);
    expect(batch({ complete: "yes" })).toEqual(["result.complete must be a boolean"]);
  });

  test(`1 to ${MAX_API_CALLS} items, each an object with a header`, () => {
    const ITEMS = `result.items must be a list of 1 to ${MAX_API_CALLS} items`;
    expect(batch({ items: Array(MAX_API_CALLS).fill(item) })).toEqual([]);
    expect(batch({ items: Array(MAX_API_CALLS + 1).fill(item) })).toEqual([ITEMS]);
    expect(batch({ items: [] })).toEqual([ITEMS]);
    expect(batch({ items: item })).toEqual([ITEMS]);
    expect(batch({ items: [item, "x"] })).toEqual(["result.items[1] must be an object"]);
    expect(batch({ items: [{ body: item.body }] })).toEqual([
      "result.items[0].header must be a string",
    ]);
    expect(batch({ items: [{ ...item, status: 200 }] })).toEqual([
      'unknown field "result.items[0].status"',
    ]);
  });
});

describe("agent-save's result (agent-export behaviour 11)", () => {
  const good = { saved: "prices.csv", rows: 2, lines: 3, bytes: 24, dir: "~/Downloads" };

  test("the name and the folder are strings; rows a count or null", () => {
    expect(result("agent-save", { ...good, saved: 1 })).toEqual(["result.saved must be a string"]);
    expect(result("agent-save", { ...good, dir: null })).toEqual(["result.dir must be a string"]);
    expect(result("agent-save", { ...good, rows: -1 })).toEqual([
      "result.rows must be a non-negative integer or null",
    ]);
    expect(result("agent-save", { ...good, rows: "2" })).toEqual([
      "result.rows must be a non-negative integer or null",
    ]);
  });
});

describe("a page result's API hint (behaviour 21)", () => {
  const page = { url: "https://a/", title: "A", loading: false, navigated: false };
  const HINT = "result.api must be a list of 1 to 32 service names";

  test("1 to 32 service names, every one a service name", () => {
    const names = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`);
    expect(result("agent-activate", { ...page, api: names(32) })).toEqual([]);
    expect(result("agent-activate", { ...page, api: names(33) })).toEqual([HINT]);
    expect(result("agent-activate", { ...page, api: [] })).toEqual([HINT]);
    expect(result("agent-activate", { ...page, api: "pets" })).toEqual([HINT]);
    expect(result("agent-activate", { ...page, api: ["pets", "Pets"] })).toEqual([HINT]);
  });

  test("only a result that shows a page carries it", () => {
    expect(result("agent-tabs", { tabs: [], api: ["pets"] })).toEqual([
      "result.api is only for a result that shows a page",
    ]);
  });

  test("the rest of the result is still checked", () => {
    expect(result("agent-activate", { ...page, api: ["pets"], html: "x" })).toEqual([
      'unknown field "result.html"',
    ]);
  });
});

// docs/specs/agent-site-notes.md behaviour 12 on the wire: a page result may carry the site's
// notes, each line a fixed kind, a search line's pattern alone of the narrow set.
describe("a page result's site notes (agent-site-notes behaviour 12)", () => {
  const page = { url: "https://shop.example/", title: "A", loading: false, navigated: false };
  const NOTES = "result.notes must be 1 to 6 lines of the fixed kinds";

  test("the fixed kinds and a checked pattern only", () => {
    const search = { kind: "search", url: "https://shop.example/search?q={words}" };
    expect(result("agent-activate", { ...page, notes: [search, { kind: "sign-in" }] })).toEqual([]);
    expect(result("agent-activate", { ...page, api: ["pets"], notes: [search] })).toEqual([]);
    for (const notes of [
      [],
      "search",
      [{ kind: "note", text: "pay" }],
      [{ kind: "sign-in", text: "x" }],
      [{ kind: "search", url: "https://shop.example/do this?q={words}" }],
      Array.from({ length: 7 }, () => ({ kind: "hand-off" })),
    ]) {
      expect(result("agent-activate", { ...page, notes })).toEqual([NOTES]);
    }
  });

  test("only a result that shows a page carries them", () => {
    expect(result("agent-tabs", { tabs: [], notes: [{ kind: "sign-in" }] })).toEqual([
      "result.notes is only for a result that shows a page",
    ]);
  });
});

// docs/specs/recorded-apis.md behaviours 5, 15 and 16 on the wire: a proposal of a recording names
// seen operations and no address; the find of one carries Vimma's markers; and no command starts
// a recording, which only the user does (docs/security/23-recorded-apis.md RA1).
describe("a proposal of a recording (recorded-apis behaviour 16)", () => {
  const recorded = { name: "shop", purpose: "weekly groceries", only: ["get-api-products-p1"] };
  const propose = (args: Record<string, unknown>) => errorsOf(req("agent-api-propose", args));
  const TOGETHER =
    "spec and base are given together, for a published API; leave both out to propose " +
    "operations of a recording";
  const IDS =
    "only must be a list of 1 to 20 operation ids of the recording, from vimma_api_find: " +
    "1 to 100 of letters, digits, _ . / : and -";
  const SPEC = "https://petstore3.swagger.io/api/v3/openapi.json";

  test("a name, a purpose and 1 to 20 seen ids, without spec and base, is a whole request", () => {
    expect(propose(recorded)).toEqual([]);
    const twenty = Array.from({ length: 20 }, (_, i) => `query-Op${i}`);
    expect(propose({ ...recorded, only: twenty })).toEqual([]);
    expect(
      propose({ ...recorded, only: ["api:query-SearchProducts", "a/b.c_d", "x".repeat(100)] }),
    ).toEqual([]);
  });

  test("spec without base, or base without spec, is refused for that", () => {
    expect(propose({ ...recorded, spec: SPEC })).toEqual([TOGETHER]);
    expect(propose({ ...recorded, base: "https://petstore3.swagger.io/api/v3" })).toEqual([
      TOGETHER,
    ]);
  });

  test("without spec and base, only is required: 1 to 20 ids of the recording's characters", () => {
    const bare: Record<string, unknown> = { ...recorded };
    delete bare.only;
    expect(propose(bare)).toEqual([IDS]);
    expect(propose({ ...recorded, only: [] })).toEqual([IDS]);
    expect(propose({ ...recorded, only: Array.from({ length: 21 }, (_, i) => `op${i}`) })).toEqual([
      IDS,
    ]);
    for (const id of ["get products", "", "x".repeat(101), "a\u202eb", "é", 1, ["a"]]) {
      expect(propose({ ...recorded, only: ["ok", id] }), JSON.stringify(id)).toEqual([IDS]);
    }
    expect(propose({ ...recorded, only: "get-api-products-p1" })).toEqual([IDS]);
  });

  test("the name and the purpose are checked as for a published API", () => {
    expect(propose({ ...recorded, name: "Shop" })).toEqual([
      "name must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter",
    ]);
    expect(propose({ ...recorded, purpose: "a\nb" })).toEqual([
      "purpose must be 1 to 120 printable characters on one line: what you mean to do with " +
        "the service",
    ]);
  });

  test("a recorded proposal is handed on without spec and base; a lone spec is not", () => {
    expect(parseAgentRequest("agent-api-propose", recorded)).toStrictEqual({
      command: "agent-api-propose",
      args: recorded,
    });
    expect(parseAgentRequest("agent-api-propose", { ...recorded, spec: SPEC })).toBeNull();
    expect(parseAgentRequest("agent-api-propose", { ...recorded, only: [] })).toBeNull();
  });
});

// recorded-apis behaviours 46 and 55: only the agent role's agent-api-record names a recording, and
// the API commands still take no argument that asks for one (docs/security/12-agents-mcp.md M94).
describe("only agent-api-record names a recording (recorded-apis behaviours 46 and 55)", () => {
  const record = (args: Record<string, unknown>) => errorsOf(req("agent-api-record", args));
  const NAME = "name must be a service name: 1 to 32 of a-z, 0-9 and -, starting with a letter";
  const TAB = "tab must be a tab id (digits)";
  const STOP = "a stop takes no name and no tab: it ends the recording you started";
  const ACTION = 'action must be "start" or "stop"';

  test("only agent-api-record names a recording, and only in the agent role", () => {
    const all = [...CONTROL_COMMANDS, ...RESERVED_COMMANDS, ...AGENT_COMMANDS];
    expect(all.filter((c) => /record/i.test(c))).toEqual(["agent-api-record"]);
    expect(AGENT_COMMANDS).toContain("agent-api-record");
    expect([...CONTROL_COMMANDS, ...RESERVED_COMMANDS]).not.toContain("agent-api-record");
  });

  test("a start takes a name and a tab, a stop neither, and nothing else is taken", () => {
    expect(record({ action: "start", name: "shop", tab: "12" })).toEqual([]);
    expect(record({ action: "stop" })).toEqual([]);
    expect(record({ action: "start", tab: "12" })).toEqual([NAME]);
    expect(record({ action: "start", name: "shop" })).toEqual([TAB]);
    expect(record({ action: "start", name: "Shop", tab: "x" })).toEqual([NAME, TAB]);
    expect(record({ action: "start", name: "s".repeat(33), tab: "1" })).toEqual([NAME]);
    expect(record({ action: "start", name: "shop", tab: "1".repeat(21) })).toEqual([TAB]);
    expect(record({ action: "stop", name: "shop" })).toEqual([STOP]);
    expect(record({ action: "stop", tab: "12" })).toEqual([STOP]);
    expect(record({})).toEqual([ACTION]);
    expect(record({ action: "pause" })).toEqual([ACTION]);
    for (const key of ["site", "host", "minutes", "requests", "url", "record"]) {
      expect(record({ action: "start", name: "shop", tab: "1", [key]: "x" }), key).toEqual([
        `unknown field "args.${key}"`,
      ]);
    }
  });

  test("the browser gets the arguments in the shape it reads, or nothing", () => {
    expect(
      parseAgentRequest("agent-api-record", { action: "start", name: "shop", tab: "3" }),
    ).toStrictEqual({
      command: "agent-api-record",
      args: { action: "start", name: "shop", tab: "3" },
    });
    expect(parseAgentRequest("agent-api-record", { action: "stop" })).toStrictEqual({
      command: "agent-api-record",
      args: { action: "stop" },
    });
    expect(parseAgentRequest("agent-api-record", { action: "stop", name: "shop" })).toBeNull();
    expect(parseAgentRequest("agent-api-record", { action: "start", name: "shop" })).toBeNull();
  });

  test("its result holds a name, a site, a state, caps and counts, and no value", () => {
    const started = {
      recording: "shop",
      site: "shop.example",
      state: "recording",
      minutes: 30,
      requests: 1000,
    };
    const stopped = {
      recording: "shop",
      site: "shop.example",
      state: "stopped",
      operations: 9,
      excluded: 3,
    };
    expect(result("agent-api-record", started)).toEqual([]);
    expect(result("agent-api-record", stopped)).toEqual([]);
    expect(result("agent-api-record", { ...stopped, reason: "time", replace_asked: true })).toEqual(
      [],
    );
    expect(result("agent-api-record", { ...stopped, reason: "because" })).toEqual([
      expect.stringMatching(/^result\.reason must be one of agent, /),
    ]);
    expect(result("agent-api-record", { ...stopped, state: "paused" })).toEqual([
      'result.state must be "recording" or "stopped"',
    ]);
    expect(result("agent-api-record", { ...stopped, operations: -1 })).toEqual([
      "result.operations must be a non-negative integer",
    ]);
    for (const key of ["minutes", "requests", "excluded"]) {
      expect(result("agent-api-record", { ...stopped, [key]: -1 }), key).toEqual([
        `result.${key} must be a non-negative integer`,
      ]);
    }
    // Behaviour 66: the writes left out as telemetry, a count like the others.
    expect(result("agent-api-record", { ...stopped, telemetry: 4 })).toEqual([]);
    expect(result("agent-api-record", { ...stopped, telemetry: "4" })).toEqual([
      "result.telemetry must be a non-negative integer",
    ]);
    // Behaviour 69: what the recording did not cover, one line as Vimma wrapped it.
    const line = wrapUntrusted("9 requests went to a.example, which a recording does not cover");
    expect(result("agent-api-record", { ...stopped, not_covered: line })).toEqual([]);
    for (const bad of [
      "9 requests went to a.example, which a recording does not cover",
      `${line}${line}`,
      line.replace(" a.example", "\ra.example"),
      line.replace(" a.example", "\u2028a.example"),
      `${UNTRUSTED_OPEN}\n${UNTRUSTED_CLOSE}`,
      `${UNTRUSTED_OPEN}\n\n${UNTRUSTED_CLOSE}`,
      { pageData: 1 },
    ]) {
      expect(result("agent-api-record", { ...stopped, not_covered: bad })).toEqual([
        "result.not_covered must be one line inside the untrusted-content delimiters",
      ]);
    }
    expect(result("agent-api-record", { ...stopped, replace_asked: 1 })).toEqual([
      "result.replace_asked must be a boolean",
    ]);
    expect(result("agent-api-record", { ...stopped, body: "{}" })).toEqual([
      'unknown field "result.body"',
    ]);
    expect(result("agent-api-record", { ...started, recording: 1 })).toEqual([
      "result.recording must be a string",
    ]);
  });

  test("no API command takes an argument that asks for a recording", () => {
    expect(errorsOf(req("agent-api-find", { record: true }))).toEqual([
      'unknown field "args.record"',
    ]);
    expect(
      errorsOf(req("agent-api-propose", { name: "shop", purpose: "p", only: ["a"], record: true })),
    ).toEqual(['unknown field "args.record"']);
    expect(
      errorsOf(req("agent-api-call", { service: "shop", operation: "a", record: true })),
    ).toEqual(['unknown field "args.record"']);
  });
});

// recorded-api-export behaviour 5: only the user's `:api export` writes an export; no command of
// any role, and no argument of an API command, asks for one or learns of one.
describe("no command names an export (recorded-api-export behaviour 5)", () => {
  test("no command of any role or version names an export", () => {
    const all = [...CONTROL_COMMANDS, ...RESERVED_COMMANDS, ...AGENT_COMMANDS];
    expect(all.filter((c) => /export|openapi/i.test(c))).toEqual([]);
  });

  test("no API command takes an argument that asks for an export", () => {
    for (const [command, args] of [
      ["agent-api-find", {}],
      ["agent-api-propose", { name: "shop", purpose: "p", only: ["a"] }],
      ["agent-api-call", { service: "shop", operation: "a" }],
      ["agent-api-record", { action: "stop" }],
    ] as const) {
      for (const key of ["export", "openapi"]) {
        expect(errorsOf(req(command, { ...args, [key]: true })), `${command} ${key}`).toContain(
          `unknown field "args.${key}"`,
        );
      }
    }
  });
});

describe("agent-api-find's result: a recorded service (recorded-apis behaviour 15)", () => {
  const row = {
    name: "shop",
    host: "shop.example",
    auth: "none",
    token: false,
    operations: 9,
    proposed: false,
    recorded: true,
  };
  const services = (value: unknown) => result("agent-api-find", { services: value });

  test("recorded, approved: false and a count of stale operations pass", () => {
    expect(services([row])).toEqual([]);
    expect(services([{ ...row, approved: false }])).toEqual([]);
    expect(services([{ ...row, stale: 2 }])).toEqual([]);
    expect(services([{ ...row, tried: true }])).toEqual([]);
  });

  test("recorded is there only as true; approved only as false, on a recorded row", () => {
    expect(services([{ ...row, recorded: false }])).toEqual([
      "result.services[0].recorded must be true when present",
    ]);
    expect(services([{ ...row, approved: true }])).toEqual([
      "result.services[0].approved must be false when present",
    ]);
    const published: Record<string, unknown> = { ...row };
    delete published.recorded;
    expect(services([{ ...published, approved: false }])).toEqual([
      "result.services[0].approved and stale are for a recorded service",
    ]);
    expect(services([{ ...published, stale: 1 }])).toEqual([
      "result.services[0].approved and stale are for a recorded service",
    ]);
  });

  test("stale is a positive count", () => {
    for (const stale of [0, -1, 1.5, "2", true]) {
      expect(services([{ ...row, stale }]), JSON.stringify(stale)).toEqual([
        "result.services[0].stale must be a positive integer when present",
      ]);
    }
  });

  test("a recorded row has no token and no token auth", () => {
    expect(services([{ ...row, auth: "token" }])).toEqual([
      'result.services[0] is recorded: its auth is "none" and its token false',
    ]);
    expect(services([{ ...row, token: true }])).toEqual([
      'result.services[0] is recorded: its auth is "none" and its token false',
    ]);
  });
});

// docs/specs/recorded-apis.md behaviour 44: a recorded row and a recorded proposal's result say
// whose sign-in this caller's calls use: the agent workspace's (an MCP agent's own), this
// conversation's own, or the agent workspace's that a conversation's pages do not have.
describe("sign_in on a recorded row and a recorded proposal (recorded-apis behaviour 44)", () => {
  const row = {
    name: "shop",
    host: "shop.example",
    auth: "none",
    token: false,
    operations: 9,
    proposed: false,
    recorded: true,
  };
  const services = (value: unknown) => result("agent-api-find", { services: value });

  test("one of workspace, conversation and shared", () => {
    for (const sign_in of ["workspace", "conversation", "shared"]) {
      expect(services([{ ...row, sign_in }]), sign_in).toEqual([]);
      expect(
        result("agent-api-propose", { tried: "shop", operations: 1, recorded: true, sign_in }),
      ).toEqual([]);
    }
    for (const sign_in of ["", "own", true, null]) {
      expect(services([{ ...row, sign_in }]), JSON.stringify(sign_in)).toEqual([
        'result.services[0].sign_in must be "workspace", "conversation" or "shared"',
      ]);
      expect(
        result("agent-api-propose", { added: "shop", operations: 1, recorded: true, sign_in }),
      ).toEqual(['result.sign_in must be "workspace", "conversation" or "shared"']);
    }
  });

  test("only on a recorded row or result", () => {
    const published: Record<string, unknown> = { ...row };
    delete published.recorded;
    expect(services([{ ...published, sign_in: "workspace" }])).toEqual([
      "result.services[0].sign_in is for a recorded service",
    ]);
    expect(
      result("agent-api-propose", { added: "pets", operations: 1, sign_in: "workspace" }),
    ).toEqual(["result.sign_in is for a recorded service"]);
  });
});

describe("agent-api-find's result: operations of a seen list not yet approved", () => {
  const lines = fenced("get-api-products-p1  GET /api/products/{p1}  read");

  test("approved is there only as false", () => {
    const ops = { service: "shop", operations: lines, count: 1 };
    expect(result("agent-api-find", { ...ops, approved: false })).toEqual([]);
    expect(result("agent-api-find", { ...ops, approved: true })).toEqual([
      "result.approved must be false when present",
    ]);
    const sig = { service: "shop", signature: fenced("get-api-products-p1") };
    expect(result("agent-api-find", { ...sig, approved: false })).toEqual([]);
    expect(result("agent-api-find", { ...sig, approved: "no" })).toEqual([
      "result.approved must be false when present",
    ]);
  });
});

describe("agent-api-propose's result: recorded (recorded-apis behaviour 18)", () => {
  test("recorded is there only as true, beside the name and the count", () => {
    for (const key of ["tried", "added", "widened"]) {
      expect(result("agent-api-propose", { [key]: "shop", operations: 5, recorded: true })).toEqual(
        [],
      );
      expect(
        result("agent-api-propose", { [key]: "shop", operations: 5, recorded: false }),
      ).toEqual(["result.recorded must be true when present"]);
    }
    expect(result("agent-api-propose", { added: "shop", operations: 5, source: "x" })).toEqual([
      'unknown field "result.source"',
    ]);
  });
});
