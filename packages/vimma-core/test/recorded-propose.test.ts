// docs/specs/recorded-apis.md behaviours 16 to 19 and 21: an agent's proposal of operations of a
// recording, checked before anything is asked; what its question shows; the file a keep writes.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  MAX_ONLY_IDS,
  checkPicked,
  checkRecordedProposal,
  isPostSearch,
  keptWrite,
  recordedFileText,
  recordedKeepNotice,
  recordedProposeWhat,
  recordedWriteOnNotice,
  searchesWord,
  writeOnNotice,
} from "../src/api/recorded-propose.ts";
import { MAX_PROPOSED_IDS, changesWord } from "../src/api/recorded-description.ts";
import { keptFor } from "../src/api/recorded-constants.ts";
import { parseServiceFile } from "../src/config/apis-file.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";

const shop = (): RecordedDescription =>
  JSON.parse(
    readFileSync(new URL("fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );

/** The fixture with more seen operations: a write that Vimma cannot send, and a host off the site. */
function wider(): RecordedDescription {
  const d = shop();
  const read = d.operations[0] as RecordedOperation;
  d.operations.push(
    { ...read, id: "post-api-upload", method: "POST", read: false, callable: false },
    { ...read, id: "get-cdn-p1", host: "cdn.elsewhere.example" },
    { ...read, id: "get-api-from-elsewhere", from: "evilshop.example" },
  );
  return d;
}

const READ = "get-api-products-p1";
const WRITE = "post-api-basket-items";
const GQL = "api:query-SearchProducts";

const state = (over: Record<string, unknown> = {}) => ({
  description: shop(),
  running: false,
  inForce: null,
  ...over,
});
const args = (over: Record<string, unknown> = {}) => ({
  name: "shop",
  purpose: "weekly groceries",
  only: [WRITE, GQL, READ],
  ...over,
});
const refused = (a: Record<string, unknown>, s: Record<string, unknown> = {}) => {
  const r = checkRecordedProposal(args(a), state(s) as never);
  if (!("error" in r)) throw new Error(`accepted: ${JSON.stringify(r)}`);
  return r.error;
};
const accepted = (a: Record<string, unknown> = {}, s: Record<string, unknown> = {}) => {
  const r = checkRecordedProposal(args(a), state(s) as never);
  if ("error" in r) throw new Error(`refused: ${r.error}`);
  return r;
};

describe("checkRecordedProposal (behaviour 16)", () => {
  test("a proposal is the ids, reads first, each list in the description's order", () => {
    const { proposal, adds } = accepted();
    expect(proposal).toEqual({
      name: "shop",
      site: "shop.example",
      purpose: "weekly groceries",
      // The fixture holds its operations sorted by id: the GraphQL read, the REST read, the write.
      only: [GQL, READ, WRITE],
      reads: [GQL, READ],
      writes: [WRITE],
      total: 3,
      recorded: "2026-12-03",
      values: { headers: [], defaults: [], more: 0 },
      routes: [
        [GQL, "POST", "api.shop.example/graphql", "SearchProducts"],
        [READ, "GET", "/api/products/{p1}", ""],
        [WRITE, "POST", "/api/basket/items", ""],
      ],
      media: [],
    });
    expect(adds).toEqual([GQL, READ, WRITE]);
  });

  test("an id given twice is named once", () => {
    expect(accepted({ only: [READ, READ] }).proposal.only).toEqual([READ]);
  });

  test.each([
    ["spec", { spec: "https://shop.example/openapi.json" }],
    ["base", { base: "https://shop.example" }],
    ["both", { spec: "https://shop.example/openapi.json", base: "https://shop.example" }],
  ])("spec or base is refused (%s)", (_, extra) => {
    expect(refused(extra)).toBe(
      "spec and base are for a published API: leave both out to propose operations of a recording",
    );
  });

  test("a name that is no service name is refused", () => {
    for (const name of ["Shop", "", "shop!", 3, undefined, "a".repeat(33)]) {
      expect(refused({ name })).toBe(
        "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
      );
    }
  });

  test("without a description of that name, a recording comes first (behaviours 5 and 54)", () => {
    expect(refused({}, { description: null })).toBe(
      "Vimma has no recording named shop: a recording comes first, with vimma_api_record when the user asked for one, or by the user's :api record shop",
    );
  });

  test("a recording that still runs is refused", () => {
    expect(refused({}, { running: true })).toBe(
      "the recording of shop still runs: propose its operations once it has stopped (vimma_api_record " +
        "with action stop ends one you asked for)",
    );
  });

  test.each([
    ["none", []],
    ["too many", Array.from({ length: MAX_PROPOSED_IDS + 1 }, (_, i) => `get-x-${i}`)],
    ["not a list", READ],
    ["missing", undefined],
    ["not a string", [READ, 7]],
    ["a space", ["get api"]],
    ["markup", ["<b>get</b>"]],
    ["over 100 characters", ["g".repeat(101)]],
    ["a path", ["/api/products"]],
  ])("only must be 1 to 20 recorded ids (%s)", (_, only) => {
    const r = refused({ only });
    if (_ === "a path") {
      // A path matches the id's characters, so it is refused as an id the recording lacks.
      expect(r).toBe(
        'the recording of shop has no operation "/api/products": vimma_api_find("shop") lists them',
      );
      return;
    }
    expect(r).toBe("only must list 1 to 20 operation ids of the recording");
  });

  test("20 ids pass the count", () => {
    const d = shop();
    const read = d.operations[0] as RecordedOperation;
    const ids = Array.from(
      { length: MAX_PROPOSED_IDS },
      (_, i) => `get-x-${String(i).padStart(2, "0")}`,
    );
    d.operations = ids.map((id) => ({ ...read, id }));
    expect(accepted({ only: ids }, { description: d }).proposal.only).toEqual(ids);
  });

  test("an id the recording does not hold is refused", () => {
    expect(refused({ only: [READ, "get-api-orders"] })).toBe(
      'the recording of shop has no operation "get-api-orders": vimma_api_find("shop") lists them',
    );
  });

  test("an operation off the site's own hosts is refused, by its host or by its page's", () => {
    for (const id of ["get-cdn-p1", "get-api-from-elsewhere"]) {
      expect(refused({ only: [READ, id] }, { description: wider() })).toBe(
        `operation "${id}" is not on one of shop.example's own hosts, so it cannot be proposed`,
      );
    }
  });

  test("an operation Vimma cannot send is refused", () => {
    expect(refused({ only: ["post-api-upload"] }, { description: wider() })).toBe(
      'operation "post-api-upload" cannot be called: Vimma did not record enough of it to send it',
    );
  });

  test("a purpose that is not one printable line is refused", () => {
    const message =
      "purpose must be 1 to 120 printable characters on one line: what you mean to do with the " +
      "service";
    for (const purpose of [undefined, "", "a\nb", "x".repeat(121), "pay​now", 5]) {
      expect(refused({ purpose })).toBe(message);
    }
  });

  test("a widening adds the ids not in force; one that adds nothing is refused (behaviour 19)", () => {
    const r = accepted({ only: [GQL, READ, WRITE] }, { inForce: [READ] });
    expect(r.adds).toEqual([GQL, WRITE]);
    expect(r.proposal.only).toEqual([GQL, READ, WRITE]);
    // The widened list is the ids in force and the added ones, as the try then holds it.
    const more = accepted({ only: [WRITE] }, { inForce: [READ] });
    expect(more.adds).toEqual([WRITE]);
    expect(more.proposal.only).toEqual([READ, WRITE]);
    expect(
      recordedProposeWhat(more.proposal, { adds: more.adds, signIn: "conversation" as const }).only,
    ).toEqual([READ, WRITE]);
    expect(refused({ only: [READ] }, { inForce: [READ, WRITE] })).toBe(
      "shop holds every operation you named already: use it (vimma_api_find)",
    );
  });
});

describe("a widening's limits (behaviour 19)", () => {
  test("ids in force that the description no longer holds: a new recording replaced it", () => {
    expect(refused({ only: [WRITE] }, { inForce: [READ, "get-api-old"] })).toBe(
      "a new recording of shop replaced the one in force: propose the operations you need again",
    );
  });

  test(`the widened list holds at most ${MAX_ONLY_IDS} ids`, () => {
    const d = shop();
    const read = d.operations[0] as RecordedOperation;
    const ids = Array.from(
      { length: MAX_ONLY_IDS + 1 },
      (_, i) => `get-x-${String(i).padStart(3, "0")}`,
    );
    d.operations = ids.map((id) => ({ ...read, id }));
    const inForce = ids.slice(0, MAX_ONLY_IDS - 1);
    expect(
      accepted({ only: [ids[MAX_ONLY_IDS - 1]] }, { description: d, inForce }).proposal.only,
    ).toHaveLength(MAX_ONLY_IDS);
    expect(refused({ only: ids.slice(MAX_ONLY_IDS - 1) }, { description: d, inForce })).toBe(
      `shop would hold more than ${MAX_ONLY_IDS} operations: propose fewer`,
    );
  });
});

describe("recordedProposeWhat (behaviour 17)", () => {
  test("the question's what names every operation, reads first, and the site", () => {
    const { proposal } = accepted();
    expect(recordedProposeWhat(proposal, { signIn: "conversation" as const })).toEqual({
      proposal: true,
      recorded: true,
      name: "shop",
      site: "shop.example",
      host: "shop.example",
      purpose: "weekly groceries",
      reads: [GQL, READ],
      writes: [WRITE],
      total: 3,
      only: [GQL, READ, WRITE],
      media: [],
      values: [],
      routes: [
        [GQL, "POST", "api.shop.example/graphql", "SearchProducts"],
        [READ, "GET", "/api/products/{p1}", ""],
        [WRITE, "POST", "/api/basket/items", ""],
      ],
      lifetime: "connection",
      detail:
        'shop on shop.example for "weekly groceries": 2 reads (POST api.shop.example/graphql ' +
        "SearchProducts, GET /api/products/{p1}) · 1 change, asked each time (POST " +
        "/api/basket/items) · 3 of the 3 requests recorded",
    });
  });

  test("the what names each kept media type, and a widening those of what it adds", () => {
    // Behaviour 60: a proposed operation's kept Accept is named in the question.
    const d = shop();
    for (const op of d.operations) {
      if (op.id === READ) op.accept = "application/x.shop+json;version=2";
      if (op.id === WRITE) op.accept = "application/json";
    }
    const { proposal } = accepted({}, { description: d });
    expect(proposal.media).toEqual([
      [READ, "application/x.shop+json;version=2"],
      [WRITE, "application/json"],
    ]);
    const what = recordedProposeWhat(proposal, { signIn: "conversation" as const });
    expect(what.media).toEqual(proposal.media);
    expect(what.detail).toBe(
      'shop on shop.example for "weekly groceries": 2 reads (POST api.shop.example/graphql ' +
        "SearchProducts, GET /api/products/{p1}) · 1 change, asked each time (POST " +
        "/api/basket/items) · sends Accept application/x.shop+json;version=2 with GET " +
        "/api/products/{p1} · sends Accept application/json with POST /api/basket/items · 3 of " +
        "the 3 requests recorded",
    );
    const widen = recordedProposeWhat(proposal, { adds: [WRITE], signIn: "conversation" as const });
    // The what holds every id's, for `:mcp request`; the detail names only what is added.
    expect(widen.media).toEqual(proposal.media);
    expect(widen.detail).toContain("· sends Accept application/json with each ·");
    expect(widen.detail).not.toContain("x.shop");
  });

  test("the what names each kept Content-Type after the Accept of its operation", () => {
    // Behaviour 60: a body's kept type comes from the site's traffic too.
    const d = shop();
    for (const op of d.operations) {
      if (op.id === READ) op.accept = "application/x.shop+json;version=2";
      if (op.id === WRITE) op.contentType = "application/vnd.shop+json";
    }
    const { proposal } = accepted({}, { description: d });
    expect(proposal.media).toEqual([
      [READ, "application/x.shop+json;version=2"],
      [WRITE, "application/vnd.shop+json", "Content-Type"],
    ]);
    const what = recordedProposeWhat(proposal, { signIn: "conversation" as const });
    expect(what.media).toEqual(proposal.media);
    expect(what.detail).toContain(
      " · sends Accept application/x.shop+json;version=2 with GET /api/products/{p1} · sends " +
        "Content-Type application/vnd.shop+json with POST /api/basket/items · 3 of the 3",
    );
  });

  test("a conversation's proposal says how long its try lasts", () => {
    const { proposal } = accepted();
    expect(
      recordedProposeWhat(proposal, { lifetime: "conversation", signIn: "conversation" as const })
        .lifetime,
    ).toBe("conversation");
  });

  test("a widening shows only what it adds", () => {
    const { proposal, adds } = accepted({ only: [GQL, READ, WRITE] }, { inForce: [READ] });
    const what = recordedProposeWhat(proposal, { adds, signIn: "conversation" as const });
    expect(what).toMatchObject({
      widen: true,
      added: [GQL, WRITE],
      reads: [GQL, READ],
      writes: [WRITE],
      only: [GQL, READ, WRITE],
    });
    expect(what.detail).toBe(
      'adds to shop on shop.example for "weekly groceries": 1 read (POST ' +
        "api.shop.example/graphql SearchProducts) · 1 change, asked each time (POST " +
        "/api/basket/items) · adds 2 of the 3 requests recorded",
    );
  });

  test("a proposal of reads only, or of writes only, names one list", () => {
    expect(
      recordedProposeWhat(accepted({ only: [READ] }).proposal, { signIn: "conversation" as const })
        .detail,
    ).toBe(
      'shop on shop.example for "weekly groceries": 1 read (GET /api/products/{p1}) · 1 of the ' +
        "3 requests recorded",
    );
    expect(
      recordedProposeWhat(accepted({ only: [WRITE] }).proposal, { signIn: "conversation" as const })
        .detail,
    ).toBe(
      'shop on shop.example for "weekly groceries": 1 change, asked each time (POST ' +
        "/api/basket/items) · 1 of the 3 requests recorded",
    );
  });
});

describe("recordedFileText (behaviours 18, 20 and 21, decision 27)", () => {
  test("a keep of a proposal with a write says write = true and has no proposed line", () => {
    const { proposal } = accepted();
    expect(recordedFileText(proposal)).toBe(
      [
        'source = "recorded"',
        'site = "shop.example"',
        'purpose = "weekly groceries"',
        `only = ["${GQL}", "${READ}", "${WRITE}"]`,
        "write = true",
        "",
      ].join("\n"),
    );
  });

  test("a keep of reads says write = false", () => {
    const { proposal } = accepted({ only: [READ, GQL] });
    const text = recordedFileText(proposal);
    expect(text).toContain("\nwrite = false\n");
    expect(text).not.toContain("proposed");
  });

  test("a relabelled write alone leaves write = false", () => {
    // The picker's keep (behaviour 20): `r` marked the one write as a read.
    const { proposal } = accepted({ only: [READ, WRITE] });
    expect(recordedFileText(proposal, { readOps: [WRITE] })).toBe(
      [
        'source = "recorded"',
        'site = "shop.example"',
        'purpose = "weekly groceries"',
        `only = ["${READ}", "${WRITE}"]`,
        `read_ops = ["${WRITE}"]`,
        "write = false",
        "",
      ].join("\n"),
    );
  });

  test("read_ops keeps only ids of only", () => {
    const { proposal } = accepted({ only: [READ] });
    expect(recordedFileText(proposal, { readOps: [WRITE] })).not.toContain("read_ops");
  });

  test("a purpose with quotes and backslashes is written as a TOML string that reads back", () => {
    const { proposal } = accepted({ purpose: 'the "weekly" list \\ groceries' });
    expect(recordedFileText(proposal)).toContain(
      'purpose = "the \\"weekly\\" list \\\\ groceries"',
    );
  });
});

describe("keptWrite: what a kept widening does to write (behaviour 19, decision 27)", () => {
  test("a kept widening sets write = true only when it adds a write to an only that held none", () => {
    expect(keptWrite({ write: false, keptWrites: 0, addedWrites: 1 })).toBe(true);
    // Writes kept before, turned off by the user: a widening never undoes that.
    expect(keptWrite({ write: false, keptWrites: 1, addedWrites: 1 })).toBe(false);
    expect(keptWrite({ write: true, keptWrites: 1, addedWrites: 1 })).toBe(true);
    // A widening of reads leaves write as it is.
    expect(keptWrite({ write: false, keptWrites: 0, addedWrites: 0 })).toBe(false);
    expect(keptWrite({ write: true, keptWrites: 2, addedWrites: 0 })).toBe(true);
  });

  test("a widening's question says that :api keep gives writes only when it will", () => {
    const r = accepted({ only: [WRITE] }, { inForce: [READ] });
    const keep = recordedProposeWhat(r.proposal, {
      adds: r.adds,
      keepWrites: true,
      signIn: "conversation" as const,
    });
    expect(keep).toMatchObject({ widen: true, keepWrites: true });
    expect(
      recordedProposeWhat(r.proposal, { adds: r.adds, signIn: "conversation" as const }),
    ).not.toHaveProperty("keepWrites");
    // Decision 70: a widening Vimma may keep with `k` says so; one whose keep leaves writes off
    // says that; the kept values its added requests send are listed as a keep's are.
    const keeps = recordedProposeWhat(r.proposal, {
      adds: r.adds,
      keeps: true,
      writesOff: true,
      carried: { headers: [["X-Shop", "1"]], defaults: [["lang", "fi"]] },
      signIn: "conversation" as const,
    });
    expect(keeps).toMatchObject({
      widen: true,
      keeps: true,
      writesOff: true,
      values: [
        ["lang", "fi"],
        ["X-Shop", "1"],
      ],
    });
    expect(keeps.detail).toContain("1 change, off until :api set shop write on (POST ");
    expect(keeps.detail).toContain("always sends lang fi, X-Shop 1, as the site did");
    expect(
      recordedProposeWhat(r.proposal, { adds: r.adds, signIn: "conversation" as const }),
    ).not.toHaveProperty("keeps");
    // The added operations are called with the agent workspace's sign-in (behaviour 19).
    expect(recordedProposeWhat(r.proposal, { adds: r.adds, signIn: "workspace" })).toMatchObject({
      signIn: "workspace",
    });
    expect(
      recordedProposeWhat(r.proposal, { adds: r.adds, signIn: "conversation" }),
    ).not.toHaveProperty("signIn");
  });
});

// Behaviours 18 and 19, decision 27: the notice of a keep says what was kept and, when writes
// are on after it, what a write does and how to turn writes or the allowance off; a widening's
// keep that adds a write beside writes the user turned off names the command that turns them on.
describe("recordedKeepNotice (behaviours 18 and 19)", () => {
  test("a keep that turned writes on says what a write does and how to turn it off", () => {
    expect(
      recordedKeepNotice({ name: "shop", reads: 3, writes: 2, write: true, writeAllowance: true }),
    ).toBe(
      "kept shop: 3 reads, 2 writes · each write asks, and m on its question allows 50 more of " +
        "its operation (:api set shop write off · :api set shop write_allowance off)",
    );
    expect(
      recordedKeepNotice({ name: "shop", reads: 1, writes: 1, write: true, writeAllowance: false }),
    ).toBe("kept shop: 1 read, 1 write · each write asks (:api set shop write off)");
  });

  test("reads only, and writes kept with write off", () => {
    expect(
      recordedKeepNotice({ name: "shop", reads: 3, writes: 0, write: false, writeAllowance: true }),
    ).toBe("kept shop: 3 reads");
    expect(
      recordedKeepNotice({ name: "shop", reads: 0, writes: 2, write: false, writeAllowance: true }),
    ).toBe("kept shop: 2 writes · write is off, so each is refused (:api set shop write on)");
  });
});

// Behaviour 26: the notice of `:api set <name> write on` on a recorded service says, as a keep's
// does, that a write asks, what `m` on its question allows and how to turn that off.
describe("recordedWriteOnNotice (behaviour 26)", () => {
  test("it names m and write_allowance off, or says that each write asks when m is off", () => {
    expect(recordedWriteOnNotice("shop", true)).toBe(
      "shop: write on; each write asks, and m on its question allows 50 more of its operation " +
        "(:api set shop write_allowance off)",
    );
    expect(recordedWriteOnNotice("shop", false)).toBe("shop: write on; each write asks");
  });
});

// docs/specs/agent-one-question.md decision 7: in the mode `start` a recorded write that reads as
// neither paying nor irreversible runs under an agent's grant, so the notices of a keep and of
// `write on` say so, and do not offer `m`, which only the mode `sends` offers.
describe("the write notices in the mode start (agent-one-question decision 7)", () => {
  test("a keep and write on say that writes run under the grant and which still ask", () => {
    const keep = { name: "shop", reads: 3, writes: 2, write: true, writeAllowance: true };
    expect(recordedKeepNotice({ ...keep, mode: "start" })).toBe(
      "kept shop: 3 reads, 2 writes · its writes run under an agent's grant, and one that " +
        "deletes, sends or the like asks (:api set shop write off)",
    );
    expect(recordedKeepNotice({ ...keep, mode: "sends" })).toBe(recordedKeepNotice(keep));
    expect(recordedWriteOnNotice("shop", true, "start")).toBe(
      "shop: write on; its writes run under an agent's grant, and one that deletes, sends or " +
        "the like asks",
    );
    expect(recordedWriteOnNotice("shop", false, "sends")).toBe("shop: write on; each write asks");
    expect(writeOnNotice("api", "start")).toBe(recordedWriteOnNotice("api", true, "start"));
    expect(writeOnNotice("api", "sends")).toBe("api: write on; each write still asks");
  });

  test("a proposal's question says which changes still ask", () => {
    const { proposal } = accepted();
    const start = recordedProposeWhat(proposal, { signIn: "conversation", mode: "start" });
    expect(start.detail).toContain("1 change, asked only if it deletes, sends or the like (");
    expect(start.mode).toBe("start");
    const sends = recordedProposeWhat(proposal, { signIn: "conversation", mode: "sends" });
    expect(sends).toEqual(recordedProposeWhat(proposal, { signIn: "conversation" }));
    expect(changesWord(2, "start")).toBe("2 changes, asked only if they delete, send or the like");
    expect(changesWord(2, "sends")).toBe(changesWord(2));
    // A search sent by POST is a write until r labels it a read, so it runs as a write does.
    expect(searchesWord(1, "start")).toBe(
      "1 search sent by POST, asked only if it deletes, sends or the like",
    );
    expect(searchesWord(2, "sends")).toBe(searchesWord(2));
  });
});

// recorded-apis behaviours 59 and 60: the values the site sent every time, kept by `k`, shown
// first in the question, written to the service's file as [headers] and [defaults].
describe("kept values in a proposal (behaviours 59 and 60)", () => {
  test("the keep's notice counts the values it wrote", () => {
    expect(
      recordedKeepNotice({
        name: "shop",
        reads: 2,
        writes: 0,
        write: false,
        writeAllowance: true,
        values: 3,
      }),
    ).toBe("kept shop: 2 reads · 3 values (:api shows them)");
  });

  const VALUES = {
    headers: [["X-Shop-Build", "25104"]] as [string, string][],
    defaults: [
      ["storeId", "K204"],
      ["companyId", 1],
    ] as [string, string | number | boolean][],
    more: 0,
  };

  test("a proposal of a seen list carries its values; a widening carries none", () => {
    const { proposal } = accepted({}, { constants: VALUES });
    expect(proposal.values).toEqual(VALUES);
    expect(accepted().proposal.values).toEqual({ headers: [], defaults: [], more: 0 });
    const widened = accepted({ only: [READ] }, { inForce: [GQL], constants: VALUES });
    expect(widened.proposal.values).toEqual({ headers: [], defaults: [], more: 0 });
  });

  test("the question names each value before the media types and the agent's purpose", () => {
    const { proposal } = accepted({}, { constants: VALUES });
    const what = recordedProposeWhat(proposal, { signIn: "conversation" as const });
    expect(what.values).toEqual([
      ["storeId", "K204"],
      ["companyId", "1"],
      ["X-Shop-Build", "25104"],
    ]);
    expect(what.detail).toContain(
      "(POST /api/basket/items) · always sends storeId K204, companyId 1, X-Shop-Build 25104, " +
        "as the site did · 3 of the 3",
    );
  });

  test("the file holds them as [headers] and [defaults], and reads back as written", () => {
    const { proposal } = accepted({}, { constants: VALUES });
    const text = recordedFileText(proposal);
    expect(text).toContain('\n[headers]\n"X-Shop-Build" = "25104"\n');
    expect(text).toContain('\n[defaults]\n"storeId" = "K204"\n"companyId" = 1\n');
    const back = parseServiceFile("shop.toml", text);
    expect(back.errors).toEqual([]);
    expect(back.service?.headers).toEqual(VALUES.headers);
    expect(back.service?.defaults).toEqual(VALUES.defaults);
    // Without values, no table.
    expect(recordedFileText(accepted().proposal)).not.toMatch(/\[headers\]|\[defaults\]/);
  });
});

// Decision 61: a value kept with the operations that sent it is written only when the operations
// a keep names agree on it, so that it goes only where the site's own page sent it.
describe("values kept per operation in a proposal (decision 61)", () => {
  const SCOPED = {
    headers: [] as [string, string][],
    defaults: [["assortment", "FI"]] as [string, string | number | boolean][],
    scoped: [
      ["lang", "fi-FI", ["post-api-basket-items"]],
      ["lang", "fi_FI", [READ, GQL]],
    ] as [string, string | number | boolean, string[]][],
    more: 0,
  };

  test("the keep writes the value of the operations it names, and drops the rest", () => {
    const { proposal } = accepted({ only: [READ, GQL] }, { constants: SCOPED });
    expect(proposal.values).toEqual({
      headers: [],
      defaults: [
        ["assortment", "FI"],
        ["lang", "fi_FI"],
      ],
      more: 0,
    });
    const text = recordedFileText(proposal);
    expect(text).toContain('\n[defaults]\n"assortment" = "FI"\n"lang" = "fi_FI"\n');
    expect(parseServiceFile("shop.toml", text).errors).toEqual([]);
    expect(recordedProposeWhat(proposal, { signIn: "conversation" as const }).values).toEqual([
      ["assortment", "FI"],
      ["lang", "fi_FI"],
    ]);
  });

  test("operations that sent two values of a name keep none of it", () => {
    const { proposal } = accepted({ only: [READ, WRITE] }, { constants: SCOPED });
    expect(proposal.values?.defaults).toEqual([["assortment", "FI"]]);
  });

  test("keptFor: none of an operation outside the keep, and the service's values as they are", () => {
    expect(keptFor(SCOPED, [WRITE])).toEqual({
      headers: [],
      defaults: [
        ["assortment", "FI"],
        ["lang", "fi-FI"],
      ],
      more: 0,
    });
    expect(keptFor(SCOPED, ["get-other"]).defaults).toEqual([["assortment", "FI"]]);
    expect(keptFor(null, [READ])).toEqual({ headers: [], defaults: [], more: 0 });
  });
});

// recorded-apis behaviour 68, decision 46: Vimma, never the agent, picks the searches sent by
// POST that the question offers to keep as reads, by its own reading of the recorded shape.
describe("searches sent by POST (behaviour 68)", () => {
  const SEARCH = "post-api-product-search-p1";
  /** A REST POST search as K-Ruoka sends one: the words in the path, a store in the body. */
  const search = (over: Partial<RecordedOperation> = {}): RecordedOperation => {
    const write = shop().operations.find((o) => o.id === WRITE) as RecordedOperation;
    return {
      ...write,
      id: SEARCH,
      path: "/api/product-search/{p1}",
      headers: [],
      body: { type: "json", fields: { storeId: "string", limit: "number" } },
      derived: [],
      ...over,
    };
  };
  const withOps = (...ops: RecordedOperation[]) => {
    const d = shop();
    d.operations.push(...ops);
    return d;
  };

  test("a candidate is named with its method and path, apart from the other writes", () => {
    const d = withOps(search());
    const { proposal } = accepted({ only: [READ, WRITE, SEARCH] }, { description: d });
    expect(proposal.searches).toEqual([[SEARCH, "POST", "/api/product-search/{p1}"]]);
    // It is still a write: only the user's r labels it, at the keep.
    expect(proposal.writes).toEqual([WRITE, SEARCH]);
    const what = recordedProposeWhat(proposal, { signIn: "conversation" as const });
    expect(what.searches).toEqual([[SEARCH, "POST", "/api/product-search/{p1}"]]);
    expect(what.detail).toBe(
      'shop on shop.example for "weekly groceries": 1 read (GET /api/products/{p1}) · 1 ' +
        "change, asked each time (POST /api/basket/items) · 1 search sent by POST, asked each " +
        "time unless r keeps it as a read (POST /api/product-search/{p1}) · 3 of the 4 " +
        "requests recorded",
    );
  });

  test("two candidates are counted in the plural, and a proposal without one has none", () => {
    const filters = search({ id: "post-api-filters-search", path: "/api/filters/search" });
    // A description holds its operations sorted by id.
    const d = withOps(filters, search());
    const { proposal } = accepted(
      { only: [READ, SEARCH, "post-api-filters-search"] },
      {
        description: d,
      },
    );
    expect(proposal.searches?.map(([id]) => id)).toEqual(["post-api-filters-search", SEARCH]);
    expect(recordedProposeWhat(proposal, { signIn: "conversation" as const }).detail).toContain(
      "· 2 searches sent by POST, asked each time unless r keeps them as reads (POST " +
        "/api/filters/search, POST /api/product-search/{p1}) ·",
    );
    const plain = accepted({ only: [READ, WRITE] }, { description: d }).proposal;
    expect(plain).not.toHaveProperty("searches");
    expect(recordedProposeWhat(plain, { signIn: "conversation" as const })).not.toHaveProperty(
      "searches",
    );
  });

  test("a widening offers no candidate: the picker labels what is kept that way", () => {
    const d = withOps(search());
    const r = accepted({ only: [SEARCH] }, { description: d, inForce: [READ] });
    expect(r.proposal).not.toHaveProperty("searches");
    expect(
      recordedProposeWhat(r.proposal, { adds: r.adds, signIn: "conversation" as const }),
    ).not.toHaveProperty("searches");
  });

  test.each([
    ["/api/product-search/{p1}"],
    ["/api/filters/search"],
    ["/api/v2/autocomplete"],
    ["/api/suggest"],
    ["/api/lookup"],
    ["/api/query"],
    ["/api/products/search/{p1}"],
    ["/api/filter"],
    ["/kr-api/v2/product-search/{p1}"],
  ])("a POST to %s is a candidate", (path) => {
    expect(isPostSearch(search({ path }))).toBe(true);
  });

  test.each([
    ["a PUT", { method: "PUT" }],
    ["a PATCH", { method: "PATCH" }],
    ["a GraphQL operation", { kind: "graphql" as const }],
    ["a reply that was not 2xx", { failed: true as const }],
    ["one Vimma cannot send", { callable: false }],
    ["no search word", { path: "/api/basket/items" }],
    ["a search word inside another word", { path: "/api/research" }],
    ["save", { path: "/api/search/save" }],
    ["add", { path: "/api/search/add" }],
    ["create", { path: "/api/searches/create" }],
    ["update", { path: "/api/filters/update" }],
    ["set", { path: "/api/filter/settings" }],
    ["submit", { path: "/api/search/submit" }],
    ["a word of behaviour 8", { path: "/api/order-search" }],
    ["a payment phrase", { path: "/api/search/checkout" }],
    ["a word that withholds m", { path: "/api/search/delete" }],
    ["send", { path: "/api/lookup/send" }],
    ["a basket under checkout", { path: "/api/checkout/cart/search" }],
    ["an account word in the path", { path: "/api/email-lookup" }],
    ["an account word in the id", { id: "post-api-login-search" }],
    ["an account word in a query name", { query: ["email"] }],
    [
      "an account word deep in the body",
      { body: { type: "json" as const, fields: { filter: { by: [{ phone: "string" }] } } } },
    ],
    [
      "a method-override name in the body",
      { body: { type: "json" as const, fields: { _method: "string", q: "string" } } },
    ],
    ["a method-override name in the query", { query: ["X-HTTP-Method-Override"] }],
    [
      "GraphQL by a bare id in the body",
      { body: { type: "json" as const, fields: { variables: { term: "string" }, id: "string" } } },
    ],
    ["GraphQL by a bare id in the query", { query: ["id", "variables"] }],
    // Review of the first build: a POST that creates something in a collection, or names what
    // it does after the search word, is no search.
    ["a reply of 201 Created", { created: true as const }],
    ["a literal after the search word", { path: "/api/search/history" }],
    ["a subscription after it", { path: "/api/search/subscriptions" }],
    ["a run-together action after it", { path: "/api/search/addtocart" }],
    ["a collection of filters", { path: "/api/v1/filters" }],
    ["a collection of searches", { path: "/api/searches" }],
    ["a collection of suggestions", { path: "/places/{p1}/suggestions" }],
    ["subscribe", { path: "/api/subscribe-search" }],
    ["clear", { path: "/api/clear-filter" }],
    ["reset", { path: "/api/reset-filter" }],
    ["history", { path: "/api/history-lookup" }],
    [
      "an action field in the body",
      { body: { type: "json" as const, fields: { q: "string", action: "string" } } },
    ],
    [
      "an operation field deep in the body",
      { body: { type: "json" as const, fields: { q: { op: "string" } } } },
    ],
    ["a method-override header", { headers: ["X-HTTP-Method-Override"] }],
  ] as [string, Partial<RecordedOperation>][])("%s is no candidate", (_, over) => {
    expect(isPostSearch(search(over))).toBe(false);
  });

  test("r writes the candidates to read_ops, and write by the writes left as writes", () => {
    const d = withOps(search());
    const both = accepted({ only: [READ, WRITE, SEARCH] }, { description: d }).proposal;
    expect(recordedFileText(both, { readOps: [SEARCH] })).toBe(
      [
        'source = "recorded"',
        'site = "shop.example"',
        'purpose = "weekly groceries"',
        `only = ["${READ}", "${WRITE}", "${SEARCH}"]`,
        `read_ops = ["${SEARCH}"]`,
        "write = true",
        "",
      ].join("\n"),
    );
    const alone = accepted({ only: [READ, SEARCH] }, { description: d }).proposal;
    expect(recordedFileText(alone, { readOps: [SEARCH] })).toContain(
      `read_ops = ["${SEARCH}"]\nwrite = false\n`,
    );
    // The file reads back with the search a read.
    const back = parseServiceFile("shop.toml", recordedFileText(alone, { readOps: [SEARCH] }));
    expect(back.service?.readOps).toEqual([SEARCH]);
  });

  test("the keep's notice says how many of the reads are searches sent by POST", () => {
    expect(
      recordedKeepNotice({
        name: "shop",
        reads: 3,
        searches: 2,
        writes: 0,
        write: false,
        writeAllowance: true,
      }),
    ).toBe("kept shop: 3 reads, 2 of them searches sent by POST (:api shows them)");
    expect(
      recordedKeepNotice({
        name: "shop",
        reads: 2,
        searches: 1,
        writes: 1,
        write: true,
        writeAllowance: false,
      }),
    ).toBe(
      "kept shop: 2 reads, 1 of them a search sent by POST (:api shows them), 1 write · each " +
        "write asks (:api set shop write off)",
    );
  });
});

// Behaviour 17: the question names each operation by its method and path, which a person can
// check against the address bar; the host only when it is not the site or its www.
describe("each proposed operation's route", () => {
  test("the proposal and its what carry the method, the path and a GraphQL name", () => {
    const { proposal } = accepted();
    expect(proposal.routes).toEqual([
      [GQL, "POST", "api.shop.example/graphql", "SearchProducts"],
      [READ, "GET", "/api/products/{p1}", ""],
      [WRITE, "POST", "/api/basket/items", ""],
    ]);
    const what = recordedProposeWhat(proposal, { signIn: "conversation" as const });
    expect(what.routes).toEqual(proposal.routes);
    expect(what.detail).toBe(
      'shop on shop.example for "weekly groceries": 2 reads (POST api.shop.example/graphql ' +
        "SearchProducts, GET /api/products/{p1}) · 1 change, asked each time (POST " +
        "/api/basket/items) · 3 of the 3 requests recorded",
    );
  });
});

describe("the question's and the file's edges", () => {
  test("counts of a thousand and more are grouped by thousands", () => {
    const notice = (reads: number) =>
      recordedKeepNotice({ name: "shop", reads, writes: 0, write: false, writeAllowance: true });
    expect(notice(1234567)).toBe("kept shop: 1,234,567 reads");
    expect(notice(1000)).toBe("kept shop: 1,000 reads");
    expect(notice(999)).toBe("kept shop: 999 reads");
  });

  test("a keep of nothing says so", () => {
    expect(
      recordedKeepNotice({ name: "shop", reads: 0, writes: 0, write: true, writeAllowance: true }),
    ).toBe("kept shop: no operation");
  });

  test("the picker's keep refuses a name a file cannot have", () => {
    const r = checkPicked({ name: "Shop", purpose: "p", only: [READ], readOps: [] }, shop());
    expect(r).toEqual({
      error: "name must be 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    });
  });

  test("six kept values are all named, and a seventh is counted", () => {
    const defaults = Array.from({ length: 7 }, (_, i): [string, number] => [`k${i}`, i]);
    const what = (n: number) =>
      recordedProposeWhat(
        accepted({}, { constants: { headers: [], defaults: defaults.slice(0, n), more: 0 } })
          .proposal,
        { signIn: "conversation" as const },
      ).detail;
    expect(what(6)).toContain("always sends k0 0, k1 1, k2 2, k3 3, k4 4, k5 5, as the site did");
    expect(what(7)).toContain(
      "always sends k0 0, k1 1, k2 2, k3 3, k4 4, k5 5 and 1 more, as the site did",
    );
  });

  test("a media type sent by some of the listed operations names each of them", () => {
    const d = shop();
    for (const op of d.operations) if (op.id !== GQL) op.accept = "application/json";
    const what = recordedProposeWhat(accepted({}, { description: d }).proposal, {
      signIn: "conversation" as const,
    });
    expect(what.detail).toContain(
      "· sends Accept application/json with GET /api/products/{p1}, POST /api/basket/items ·",
    );
  });

  test("a widening lists only the writes it adds, and only a widening says writes stay off", () => {
    const { proposal, adds } = accepted({ only: [READ] }, { inForce: [WRITE] });
    const what = recordedProposeWhat(proposal, { adds, writesOff: true, signIn: "conversation" });
    expect(what.detail).toBe(
      'adds to shop on shop.example for "weekly groceries": 1 read (GET /api/products/{p1}) · ' +
        "adds 1 of the 3 requests recorded",
    );
    expect(what).not.toHaveProperty("writesOff");
    const plain = recordedProposeWhat(accepted().proposal, {
      writesOff: true,
      signIn: "conversation",
    });
    expect(plain).not.toHaveProperty("writesOff");
  });

  test("a proposal without routes or media types shows none", () => {
    const { proposal } = accepted();
    const bare = { ...proposal, routes: undefined, media: undefined } as never;
    const what = recordedProposeWhat(bare, { signIn: "conversation" as const });
    expect([what.routes, what.media]).toEqual([[], []]);
    expect(what.detail).toContain(`(${GQL}, ${READ})`);
    expect(what.detail).not.toContain(" · sends ");
  });

  test("a file of a proposal without values has no table", () => {
    const { site, purpose, only, writes } = accepted().proposal;
    expect(recordedFileText({ site, purpose, only, writes })).toBe(
      [
        'source = "recorded"',
        'site = "shop.example"',
        'purpose = "weekly groceries"',
        `only = ["${GQL}", "${READ}", "${WRITE}"]`,
        "write = true",
        "",
      ].join("\n"),
    );
  });
});
