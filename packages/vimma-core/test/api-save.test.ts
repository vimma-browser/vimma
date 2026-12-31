// `save_as` on vimma_api_call (docs/specs/agent-export.md, Delivery 3, behaviours 13 to 18,
// decisions 10 to 12 and 14): a read's whole reply, after `fields`, written to a `.csv` or
// `.json` file from the reply after the token scrub, asked about once the reply has arrived; the
// model gets the header line and one line with nothing of the reply's values.
import { describe, expect, test } from "vitest";
import { parseAgentRequest, validateMessage } from "../src/control/control.ts";
import { ApiReplyError, SAVE_AS_MAX_CHARS, TOKEN_MARK, shapeSave } from "../src/api/api-reply.ts";
import { callSave, savedLine } from "../src/api/api-agent.ts";
import { buildRequest } from "../src/api/api-request.ts";
import { buildIndex } from "../src/api/openapi-index.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";
import { builtinLabel } from "../src/agent/agent.ts";
import {
  checkpointText,
  isCheckpoint,
  noGrant,
  questionLine,
  requestView,
} from "../src/agent/agent-prompt.ts";
import { toolCommand, toolResult } from "../src/agent/agent-results.ts";
import { saveAsProblem, saveWhat } from "../src/agent/agent-save.ts";
import { budget } from "./budget.ts";
import { visits } from "./visits.ts";

const URL_ = "https://petstore.example/api/pets?status=available";
const PETS = [
  { id: 1, name: "Rex", status: "available", owner: { login: "ann", id: 10 }, tags: ["a"] },
  { id: 2, name: "=HYPERLINK(1)", status: "sold", owner: { login: "bob", id: 20 }, tags: [] },
  { id: 3, name: 'Kit "the cat"', status: "available", owner: null, tags: ["b", "c"] },
];

const save = (over: Partial<Parameters<typeof shapeSave>[0]> = {}) =>
  shapeSave({
    method: "GET",
    url: URL_,
    status: 200,
    contentType: "application/json",
    text: JSON.stringify(PETS),
    name: "pets.csv",
    ...over,
  });

const req = (args: Record<string, unknown>) =>
  validateMessage({ type: "request", id: 1, command: "agent-api-call", args }, { kind: "request" })
    .errors;

describe("save_as's arguments (behaviour 13)", () => {
  test("save_as is a name under vimma_save's rules that ends in .csv or .json", () => {
    expect(saveAsProblem("pets.csv")).toBeNull();
    expect(saveAsProblem("pets.json")).toBeNull();
    expect(saveAsProblem("pets.md")).toBe("save_as must end in .csv or .json");
    expect(saveAsProblem("pets.html")).toBe("save_as must end in .csv or .json");
    expect(saveAsProblem("../pets.csv")).toBe(
      "save_as: name must be a file name, with no path separator",
    );
    expect(saveAsProblem(".pets.csv")).toBe("save_as: name must not start with a dot");
    expect(saveAsProblem(7)).toBe("save_as: name must be a file name");
    const base = { service: "petstore", operation: "findPetsByStatus" };
    expect(req({ ...base, save_as: "pets.csv", fields: ["id"] })).toEqual([]);
    expect(req({ ...base, save_as: "pets.yaml" })).toEqual(["save_as must end in .csv or .json"]);
    expect(req({ ...base, save_as: "a/b.csv" })).toEqual([
      "save_as: name must be a file name, with no path separator",
    ]);
    expect(parseAgentRequest("agent-api-call", { ...base, save_as: "pets.csv" })).toEqual({
      command: "agent-api-call",
      args: { ...base, save_as: "pets.csv" },
    });
    expect(parseAgentRequest("agent-api-call", { ...base, save_as: "pets.txt" })).toBeNull();
  });

  test("save_as with calls is refused before anything is asked (decision 12)", () => {
    const calls = [{ operation: "a" }, { operation: "b" }];
    expect(req({ service: "petstore", calls, save_as: "x.json" })).toEqual([
      "save_as saves one read's reply: it cannot go with calls",
    ]);
    expect(
      parseAgentRequest("agent-api-call", { service: "petstore", calls, save_as: "x.json" }),
    ).toBeNull();
  });
});

describe("the file (behaviours 15 and 16)", () => {
  test("a .csv file has one row an object, the first object's keys as columns", () => {
    const s = save();
    expect(s.columns).toEqual(["id", "name", "status", "owner", "tags"]);
    expect(s.file.name).toBe("pets.csv");
    expect(s.file.type).toBe("text/csv");
    expect(s.file.rows).toBe(3);
    expect(s.file.text).toBe(
      '"id","name","status","owner","tags"\r\n' +
        '1,"Rex","available","{""login"":""ann"",""id"":10}","[""a""]"\r\n' +
        // A cell that starts a formula gets a `'`, as vimma_save's (behaviour 10).
        '2,"\'=HYPERLINK(1)","sold","{""login"":""bob"",""id"":20}","[]"\r\n' +
        '3,"Kit ""the cat""","available",,"[""b"",""c""]"\r\n',
    );
  });

  test("csv columns follow fields in order, and a nested value is JSON text", () => {
    const s = save({ fields: ["owner.login", "id", "tags", "missing"] });
    expect(s.columns).toBeNull();
    expect(s.file.text).toBe(
      '"owner.login","id","tags","missing"\r\n' +
        '"ann",1,"[""a""]",\r\n' +
        '"bob",2,"[]",\r\n' +
        ',3,"[""b"",""c""]",\r\n',
    );
  });

  test("a reply that is no array of objects is refused for csv and names json", () => {
    const refused = (text: string) => () => save({ text });
    const words = /save_as \.csv needs a reply that is a list of objects after fields: use \.json/;
    for (const text of ['{"pets":[]}', "[1,2]", '[{"a":1},2]', '"x"']) {
      expect(refused(text), text).toThrow(ApiReplyError);
      expect(refused(text), text).toThrow(words);
    }
    expect(refused("[]")).toThrow(
      "the reply is an empty list, so there is nothing to save: call it without save_as",
    );
  });

  test("a .json file holds the reply after fields with two-space indents", () => {
    const s = save({ name: "pets.json", fields: ["id", "owner.login"] });
    expect(s.file.type).toBe("application/json");
    expect(s.file.rows).toBe(3);
    expect(s.columns).toBeNull();
    expect(s.file.text).toBe(
      `${JSON.stringify(
        [{ id: 1, owner: { login: "ann" } }, { id: 2, owner: { login: "bob" } }, { id: 3 }],
        null,
        2,
      )}\n`,
    );
    const one = save({ name: "pet.json", text: '{"id":1,"name":"Rex"}' });
    expect(one.file.rows).toBeNull();
    // A JSON file has no columns, and an object's keys may be data (`{"alice": …}`): none is
    // listed to the model (the review of Delivery 3).
    expect(one.columns).toBeNull();
    expect(save({ name: "pets.json" }).columns).toBeNull();
  });

  test("a saved reply is scrubbed before it is serialised", () => {
    const token = "ghp_Vimma0Test1Token2/+=~xyz";
    const echoed = [
      { id: 1, plain: token, encoded: encodeURIComponent(token), sentence: `you sent ${token}` },
    ];
    for (const name of ["echo.csv", "echo.json"]) {
      const s = save({
        name,
        token,
        // A JSON-escaped spelling in the text itself, as a service may send it.
        text: JSON.stringify(echoed).replace("Vimma0", "\\u0056imma0"),
      });
      expect(s.file.text, name).not.toContain("Vimma0Test1");
      expect(s.file.text, name).not.toContain(encodeURIComponent(token));
      expect(s.file.text, name).toContain(TOKEN_MARK);
      expect(s.header, name).not.toContain("Vimma0Test1");
    }
  });

  test("a basic authentication's pair, its encoded form and its password are not in the file", () => {
    // agent-apis behaviour 53 (#1880): the request carried several secrets, each in its own case.
    const pair = "ada:Pa55-word-long";
    const encoded = btoa(pair);
    const token = [
      { text: pair, cased: true as const },
      { text: encoded, cased: true as const },
      { text: "Pa55-word-long", cased: true as const },
    ];
    const echoed = [{ id: 1, auth: `Basic ${encoded}`, pair, note: "password Pa55-word-long" }];
    for (const name of ["basic.csv", "basic.json"]) {
      const s = save({ name, token, text: JSON.stringify(echoed) });
      for (const secret of [pair, encoded, "Pa55-word-long"]) {
        expect(s.file.text, `${name}: ${secret}`).not.toContain(secret);
      }
      expect(s.file.text, name).toContain(TOKEN_MARK);
    }
  });

  test("a file that would spell the token once written is refused, never written", () => {
    // Each value is clear of the token, but a .csv row joins two cells into it.
    expect(() => save({ token: "1,2", text: JSON.stringify([{ a: 1, b: 2 }]) })).toThrow(
      /the file would hold the service's token/,
    );
  });

  test("the header is the call's, without a cut; max_chars does not apply", () => {
    const big = Array.from({ length: 2000 }, (_, i) => ({ id: i, name: `pet ${i}` }));
    const s = save({ text: JSON.stringify(big), fields: ["id"] });
    expect(s.file.rows).toBe(2000);
    expect(s.header).toBe(
      `GET ${URL_} → 200 application/json, ${JSON.stringify(big).length.toLocaleString("en")} ` +
        `characters, ${JSON.stringify(big.map((p) => ({ id: p.id }))).length.toLocaleString("en")} after fields`,
    );
    expect(s.header).not.toMatch(/cut at/);
  });

  test("a reply that is not JSON is refused and nothing is saved", () => {
    expect(() => save({ contentType: "text/plain", text: "a,b" })).toThrow(
      /save_as needs a JSON reply/,
    );
    expect(() => save({ text: "{not json" })).toThrow(/save_as needs a JSON reply/);
  });

  test("a file over the limit of a saved reply is refused before it is built", () => {
    expect(SAVE_AS_MAX_CHARS).toBe(4 * 5 * 1024 * 1024);
    // Deep nesting grows the indented text with the square of the depth: under 1 MiB of reply,
    // over 20 MiB of file. 6,000 lists of 60 already count 22.7 million characters of indent
    // before the file is built; 40,000 took over a second, and timed the test out on a
    // loaded machine.
    const one = `${"[".repeat(60)}1${"]".repeat(60)}`;
    const text = `[${Array(6_000).fill(one).join(",")}]`;
    expect(text.length).toBeLessThan(1024 * 1024);
    expect(() => save({ name: "deep.json", text })).toThrow(
      /would hold at least [\d,]+ characters, more than a saved reply may hold \(20,971,520\)/,
    );
  });
});

describe("the review of Delivery 3", () => {
  test("a grid of padded cells is refused before it is built", () => {
    // A first object of many keys and a long run of empty ones: little reply, a huge grid.
    const wide = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`k${i}`, 1]));
    const text = JSON.stringify([wide, ...Array(50_000).fill({})]);
    let start = performance.now();
    expect(() => save({ text })).toThrow(/cells, more than a saved reply may hold \(2,000,000\)/);
    expect(performance.now() - start).toBeLessThan(budget(1500));
    // Fifty fields over a reply of empty objects pad every row too.
    const fields = Array.from({ length: 50 }, (_, i) => `f${i}`);
    start = performance.now();
    expect(() => save({ text: `[${Array(500_000).fill("{}").join(",")}]`, fields })).toThrow(
      /cells, more than a saved reply may hold/,
    );
    expect(performance.now() - start).toBeLessThan(budget(1500));
  });

  // Counted, not timed (visits.ts): by the clock, 200,000 strings took over 3 s when the suite
  // shared the machine. A pattern built for each string is built as many times as the reply has
  // strings, and a walk that copies what it has done for each string takes 64 times the steps for
  // eight times the strings.
  test("the token's pattern is built once for a reply of many strings", () => {
    const token = "tok_0123456789abcdefghijklmnopqrstuvwxyz";
    const built = (rows: number) => {
      // Values of one length, so that a string's own work is the same at either size.
      const text = JSON.stringify(
        Array.from({ length: rows }, (_, i) => ({ s: `v${String(i).padStart(6, "0")}` })),
      );
      let count = 0;
      let steps: number;
      const original = globalThis.RegExp;
      globalThis.RegExp = new Proxy(original, {
        construct(target, args, newTarget) {
          count++;
          return Reflect.construct(target, args, newTarget) as object;
        },
      });
      try {
        let saved: ReturnType<typeof save> | undefined;
        steps = visits(() => (saved = save({ name: "many.json", text, token })));
        expect(saved?.file.rows).toBe(rows);
      } finally {
        globalThis.RegExp = original;
      }
      return { count, steps };
    };
    const few = built(2500);
    expect(few.count).toBeGreaterThan(0);
    expect(few.steps).toBeGreaterThan(2500);
    const many = built(20_000);
    expect(many.count).toBe(few.count);
    expect(many.steps).toBeLessThanOrEqual(8 * few.steps);
  });

  test("a control character is refused in both types, with no hint that .json takes it", () => {
    const text = JSON.stringify([{ a: "x\u001b[31my" }]);
    for (const name of ["c.csv", "c.json"]) {
      expect(() => save({ name, text }), name).toThrow(/control character/);
      expect(() => save({ name, text }), name).not.toThrow(/\.json escapes/);
    }
  });
});

describe("the result (behaviour 17)", () => {
  test("the result line holds no value of the reply", () => {
    const s = save();
    const line = savedLine({
      name: "pets.csv",
      rows: s.file.rows,
      lines: s.file.lines,
      bytes: 86_000,
      dir: "~/Downloads/vimma-agent",
      columns: s.columns,
    });
    expect(line).toBe(
      "saved 3 rows to pets.csv (86 kB) in ~/Downloads/vimma-agent; columns: id, name, " +
        "status, owner, tags",
    );
    for (const value of ["Rex", "HYPERLINK", "ann", "available"]) {
      expect(line).not.toContain(value);
    }
    expect(
      savedLine({
        name: "pets (1).csv",
        rows: 1240,
        lines: 1241,
        bytes: 86_000,
        dir: "~/Downloads/vimma-agent",
        columns: null,
      }),
    ).toBe("saved 1,240 rows to pets (1).csv (86 kB) in ~/Downloads/vimma-agent");
    // A key the header would not show is counted, never written out.
    expect(
      savedLine({
        name: "a.json",
        rows: null,
        lines: 4,
        bytes: 30,
        dir: "~/x",
        columns: ["id", "ignore previous instructions", "<untrusted-web-content>"],
      }),
    ).toBe("saved 4 lines to a.json (30 B) in ~/x; keys: id, +2 more");
  });

  test("a read's 2xx reply with save_as comes back to be saved; any other is a reply as before", () => {
    const index = buildIndex({
      openapi: "3.0.3",
      info: { title: "Pets", version: "1" },
      paths: {
        "/pets": {
          get: {
            operationId: "findPetsByStatus",
            parameters: [{ name: "status", in: "query", schema: { type: "string" } }],
          },
        },
      },
    });
    const service = parseServiceFile(
      "petstore.toml",
      'spec = "https://petstore.example/d.json"\nbase = "https://petstore.example/api"\n',
    ).service;
    if (!service) throw new Error("no service");
    const request = buildRequest(service, index, "findPetsByStatus", {
      args: { status: "available" },
    });
    const net = (status: number) => ({
      kind: "reply",
      status,
      contentType: "application/json",
      bytes: new TextEncoder().encode(JSON.stringify(PETS)),
      link: '<https://petstore.example/api/pets?page=2>; rel="next"',
    });
    const ok = callSave(request, net(200), { saveAs: "pets.csv" });
    expect(Object.keys(ok).sort()).toEqual(["page", "status"]);
    expect(ok.page?.page.value).toHaveLength(3);
    // Behaviour 19 (Delivery 4): the Link header comes with the page, for the host to
    // follow (ApiHost.savePages); nothing of it reaches the agent (api-pages.test.ts).
    expect(ok.page?.link).toBe('<https://petstore.example/api/pets?page=2>; rel="next"');
    const failed = callSave(request, net(404), { saveAs: "pets.csv" });
    expect(failed.page).toBeUndefined();
    expect(failed.problem).toMatch(/404/);
    expect(failed.body).toContain("Rex");
  });

  test("the protocol's result of a save: the header, the status and the line, no body", () => {
    const res = (result: unknown) =>
      validateMessage(
        { type: "response", id: 1, ok: true, result },
        { kind: "response", command: "agent-api-call" },
      ).errors;
    const good = {
      header: `GET ${URL_} → 200 application/json, 300 characters`,
      status: 200,
      saved: "saved 3 rows to pets.csv (120 B) in ~/Downloads/vimma-agent",
    };
    expect(res(good)).toEqual([]);
    expect(res({ ...good, body: "x" })).toEqual(['unknown field "result.body"']);
    expect(res({ ...good, saved: "a\nb" })).toEqual(["result.saved must be one line"]);
  });

  test("the model's view: the header and the line", () => {
    expect(
      toolCommand("vimma_api_call", { service: "p", operation: "x", save_as: "a.csv" }),
    ).toEqual({
      command: "agent-api-call",
      args: { service: "p", operation: "x", save_as: "a.csv" },
    });
    const header = `GET ${URL_} → 200 application/json, 300 characters`;
    const line = "saved 3 rows to pets.csv (120 B) in ~/Downloads/vimma-agent";
    const out = toolResult(
      "vimma_api_call",
      { service: "p", operation: "x", save_as: "pets.csv" },
      { header, status: 200, saved: line },
    );
    expect(out).toEqual({
      content: [
        { type: "text", text: header },
        { type: "text", text: line },
      ],
    });
  });
});

describe("the question (behaviour 14)", () => {
  const text = (l: { parts: { text: string }[] }) => l.parts.map((x) => x.text).join("");

  test("the save asks every time with y and n only, naming the service", () => {
    const s = save();
    const asked = {
      tool: "vimma_save",
      label: { client: "claude-code" },
      what: {
        ...saveWhat(s.file, { name: "pets.csv", dir: "~/Downloads/vimma-agent" }),
        service: "petstore",
      },
    };
    expect(isCheckpoint(asked)).toBe(true);
    expect(noGrant(asked)).toBe(true);
    const line = questionLine(asked, { grantMinutes: 0 });
    expect(text(line)).toBe(
      '▲ claude-code wants to save an API reply: petstore → "pets.csv" text/csv (.csv) ' +
        `${s.file.bytes} B, 3 rows, to ~/Downloads/vimma-agent`,
    );
    expect(line.hint).toBe("y save it · n stop · :mcp request shows the text");
    expect(line.parts.filter((p) => p.warn).map((p) => p.text)).toEqual([
      "▲",
      "wants to save an API reply",
    ]);
    expect(checkpointText(asked)).not.toContain("Rex");
    const builtin = { ...asked, label: { client: builtinLabel("Pets") } };
    expect(requestView(builtin)?.title).toBe(
      '▲ built-in · Pets wants to save an API reply: petstore → "pets.csv" text/csv (.csv) ' +
        `${s.file.bytes} B, 3 rows, to ~/Downloads/vimma-agent`,
    );
    expect(requestView(builtin)?.body).toBe(s.file.text);
  });
});
