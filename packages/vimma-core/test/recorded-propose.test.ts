// docs/specs/recorded-apis.md behaviours 16 to 19 and 21: an agent's proposal of operations of a
// recording, checked before anything is asked; what its question shows; the file a keep writes.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  MAX_ONLY_IDS,
  checkRecordedProposal,
  keptWrite,
  recordedFileText,
  recordedKeepNotice,
  recordedProposeWhat,
  recordedWriteOnNotice,
} from "../src/api/recorded-propose.mjs";
import { MAX_PROPOSED_IDS } from "../src/api/recorded-description.mjs";
import { parseServiceFile } from "../src/config/apis-file.mjs";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.mjs";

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
      lifetime: "connection",
      detail:
        "shop (recorded) on shop.example · 3 of 3 operations: api:query-SearchProducts, " +
        "get-api-products-p1 (reads); post-api-basket-items (writes, asked) · " +
        'for "weekly groceries"',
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
      "shop (recorded) on shop.example · 3 of 3 operations: api:query-SearchProducts, " +
        "get-api-products-p1 (reads); post-api-basket-items (writes, asked) · sends Accept " +
        "application/x.shop+json;version=2 with get-api-products-p1 · sends Accept " +
        'application/json with post-api-basket-items · for "weekly groceries"',
    );
    const widen = recordedProposeWhat(proposal, { adds: [WRITE], signIn: "conversation" as const });
    // The what holds every id's, for `:mcp request`; the detail names only what is added.
    expect(widen.media).toEqual(proposal.media);
    expect(widen.detail).toContain("· sends Accept application/json with post-api-basket-items ·");
    expect(widen.detail).not.toContain("x.shop");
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
      "shop (recorded) on shop.example · adds 2 of 3 operations: api:query-SearchProducts " +
        '(reads); post-api-basket-items (writes, asked) · for "weekly groceries"',
    );
  });

  test("a proposal of reads only, or of writes only, names one list", () => {
    expect(
      recordedProposeWhat(accepted({ only: [READ] }).proposal, { signIn: "conversation" as const })
        .detail,
    ).toBe(
      'shop (recorded) on shop.example · 1 of 3 operations: get-api-products-p1 (reads) · for "weekly groceries"',
    );
    expect(
      recordedProposeWhat(accepted({ only: [WRITE] }).proposal, { signIn: "conversation" as const })
        .detail,
    ).toBe(
      "shop (recorded) on shop.example · 1 of 3 operations: post-api-basket-items (writes, " +
        'asked) · for "weekly groceries"',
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
      "(writes, asked) · keeps 3 values the site sent every time: storeId K204, companyId 1, " +
        'X-Shop-Build 25104 · for "weekly groceries"',
    );
  });

  test("the file holds them as [headers] and [defaults], and reads back as written", () => {
    const { proposal } = accepted({}, { constants: VALUES });
    const text = recordedFileText(proposal);
    expect(text).toContain('\n[headers]\n"X-Shop-Build" = "25104"\n');
    expect(text).toContain('\n[defaults]\n"storeId" = "K204"\n"companyId" = 1\n');
    const back = parseServiceFile("shop.toml", text, { recorded: true });
    expect(back.errors).toEqual([]);
    expect(back.service?.headers).toEqual(VALUES.headers);
    expect(back.service?.defaults).toEqual(VALUES.defaults);
    // Without values, no table.
    expect(recordedFileText(accepted().proposal)).not.toMatch(/\[headers\]|\[defaults\]/);
  });
});
