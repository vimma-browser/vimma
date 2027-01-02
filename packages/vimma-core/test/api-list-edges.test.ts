// The edges of `:api`'s list, its view of one service and the picker of a seen list
// (docs/specs/agent-apis.md behaviours 34, 60, 63, 64 and 67; docs/specs/recorded-apis.md
// behaviours 14, 18 and 20, decisions 61, 63, 65 and 71): the values a row or a line falls back
// to, the singular and plural of each count, the bounds where a list is cut, and the keys a hint
// names for each kind of row.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  apiCounts,
  apiItems,
  checkRename,
  confirmQuestion,
  confirmSeenNotice,
  forgetTokenQuestion,
  pickKeptValues,
  pickKey,
  pickLines,
  pickState,
  removeQuestion,
  serviceView,
  tokenItems,
} from "../src/api/api-list.ts";
import { clockTime } from "../src/api/api-rate.ts";
import { tokenSetText } from "../src/api/api-services.ts";
import { APIS_DIR } from "../src/config/apis-file.ts";
import { readDescription } from "../src/api/recorded-description.ts";
import type { RecordedDescription, RecordedOperation } from "../src/api/recorded-description.ts";
import { MAX_ONLY_IDS, isPostSearch } from "../src/api/recorded-propose.ts";

type Row = Parameters<typeof apiItems>[0][number];
type View = Parameters<typeof serviceView>[0];
type PickResult = ReturnType<typeof pickKey>;

const KEPT: Row = {
  fileName: "github.toml",
  name: "github",
  file: "~/.config/vimma/apis/github.toml",
  description: null,
  state: "kept",
  error: null,
  base: "https://api.github.com",
  auth: "token",
  token: true,
  write: false,
  operations: "87 of 1,281 operations",
};
const TRIED: Row = {
  ...KEPT,
  fileName: "",
  name: "petstore",
  file: "",
  state: "tried",
  by: "you (:api add)",
  base: "https://petstore3.swagger.io/api/v3",
  auth: "none",
  token: false,
  operations: "19 operations",
};
const SEEN: Row = {
  fileName: "",
  name: "shop",
  file: "",
  description: null,
  state: "recorded, not kept",
  error: null,
  base: "https://example.com",
  auth: "none",
  token: false,
  write: false,
  operations: "9 operations seen",
  recorded: { site: "example.com", day: "2026-12-04", excluded: 0 },
};

const item = (row: Row, today?: string) => {
  const [it] = today === undefined ? apiItems([row]) : apiItems([row], today);
  if (!it) throw new Error("no row");
  return it;
};

describe("the rows of :api", () => {
  test("rows are sorted by name in whatever order the host lists them", () => {
    const named = (names: string[]) =>
      apiItems(names.map((name) => ({ ...KEPT, name, fileName: `${name}.toml` }))).map(
        (r) => r.display,
      );
    for (const order of [
      ["d", "b", "a", "c"],
      ["a", "b", "c", "d"],
      ["d", "c", "b", "a"],
      ["b", "d", "c", "a"],
      ["c", "a", "d", "b"],
    ]) {
      expect(named(order)).toEqual(["a", "b", "c", "d"]);
    }
  });

  test("without a date, a refused token says only the time of a refusal today", () => {
    const now = new Date();
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 41).getTime();
    expect(item({ ...KEPT, refused: at }).detail).toContain(
      `token refused ${clockTime(at)} (:api token github)`,
    );
  });

  test("a file with an error that names none says error", () => {
    expect(item({ ...KEPT, state: "error", error: null }).detail).toBe(
      "error · ~/.config/vimma/apis/github.toml",
    );
  });

  test("a try of a service that signs in with a user name holds it as a token", () => {
    const basic = { ...TRIED, auth: "basic" };
    expect(item({ ...basic, token: true }).detail).toContain(
      "reads only, token held until the try ends (:api keep petstore stores it)",
    );
    expect(item({ ...basic, token: false }).detail).toContain(
      "reads only, token not set (:api token petstore)",
    );
  });

  test("a try without a name for its agent, an index or with an error says so", () => {
    const rest: Row = { ...TRIED };
    delete rest.by;
    expect(item({ ...rest, operations: null, error: "the download failed" }).detail).toBe(
      "https://petstore3.swagger.io/api/v3 · by an agent · reads only, no token · " +
        "not indexed yet · the download failed · " +
        ":api keep petstore keeps it, :api drop petstore ends it",
    );
  });

  test("a kept service that signs in with a user name shows its token like a token's", () => {
    const basic = { ...KEPT, auth: "basic" };
    expect(item(basic).detail).toContain(` · ${tokenSetText("github", null, "")} · `);
    expect(item({ ...basic, token: false }).detail).toContain(
      " · token not set (:api token github) · ",
    );
  });

  test("a widening without a count of operations names only who widened it", () => {
    const widened = { by: "agent claude", ended: false, operations: "" };
    expect(item({ ...KEPT, widened }).detail).toContain(
      "https://api.github.com · widened by agent claude (:api keep github writes it) · ",
    );
  });

  test("t is named on the row of a running try of :api add only when it takes a token", () => {
    const hint = (over: Partial<Row>) => item({ ...TRIED, ...over }).hint;
    expect(hint({ auth: "token" })).toContain("t token");
    expect(hint({ auth: "basic" })).toContain("t token");
    expect(hint({ auth: "none" })).not.toContain("t token");
    expect(hint({ auth: "token", by: "agent claude" })).not.toContain("t token");
  });

  test("no row is active, and only a seen list's or a recorded service's opens the picker", () => {
    const seen = item(SEEN);
    expect(seen.active).toBe(false);
    expect(seen.pick).toBe(true);
    const kept = item(KEPT);
    expect(kept.active).toBe(false);
    expect(kept).not.toHaveProperty("pick");
  });

  test("a paused try that ended is not counted as paused", () => {
    const paused = { until: 0, cause: "429" };
    expect(
      apiCounts([
        { ...TRIED, paused },
        { ...TRIED, name: "b", state: "tried, ended", paused },
      ]).paused,
    ).toBe(1);
  });
});

describe("the questions and notices of :api", () => {
  test(":api rename in an empty folder says none is added", () => {
    expect(checkRename("a", "b", { rows: [], folderNames: [], tries: [] })).toEqual({
      error: `no service a in ${APIS_DIR}/: none is added`,
    });
  });

  test(":api rename refuses a file with an error even when it was read", () => {
    const rows = [{ fileName: "a.toml", service: {}, errors: ["a.toml:1: base: missing"] }];
    expect(checkRename("a", "b", { rows, folderNames: ["a.toml"], tries: [] })).toEqual({
      error: `a: ${APIS_DIR}/a.toml has an error (:api lists it); nothing was renamed`,
    });
  });

  test("a recorded service's confirmation without a purpose or reads names its changes", () => {
    expect(
      confirmQuestion({
        name: "shop",
        base: "https://example.com",
        spec: "shop.recorded.json",
        purpose: null,
        operations: "1 operation",
        recorded: {
          site: "example.com",
          reads: [],
          writes: ["post-api-basket"],
          routes: [["post-api-basket", "POST", "/api/basket", ""]],
        },
      }),
    ).toBe(
      "confirm API shop on example.com? 1 operation · 1 change, asked each time " +
        `(POST /api/basket) · y removes proposed = true from ${APIS_DIR}/shop.toml y/N`,
    );
  });

  test("in the mode start a recorded service's confirmation says which changes ask", () => {
    const facts = {
      name: "shop",
      base: "https://example.com",
      spec: "shop.recorded.json",
      purpose: null,
      operations: "1 operation",
      recorded: {
        site: "example.com",
        reads: [],
        writes: ["post-api-basket"],
        routes: [["post-api-basket", "POST", "/api/basket", ""]],
      },
    };
    expect(confirmQuestion({ ...facts, mode: "start" })).toContain(
      "1 change, asked only if it deletes, sends or the like (POST /api/basket)",
    );
    expect(confirmQuestion({ ...facts, mode: "sends" })).toBe(confirmQuestion(facts));
  });

  test(":api confirm names twenty new operations, and counts only those past them", () => {
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `op${i}`);
    const notice = (n: number) =>
      confirmSeenNotice("github", { added: ids(n), gone: [], inForce: 3, later: 0 });
    expect(notice(20)).toBe(
      `github: confirmed 20 new (${ids(20).join(", ")}); 3 operations in force`,
    );
    expect(notice(21)).toContain(`(${ids(20).join(", ")} and 1 more)`);
  });

  test(":api confirm says one or more newer operations in their number", () => {
    const notice = (later: number) =>
      confirmSeenNotice("github", { added: ["a"], gone: [], inForce: 3, later });
    expect(notice(1)).toContain("; 1 newer since (:api lists it)");
    expect(notice(2)).toContain("; 2 newer since (:api lists them)");
  });

  test("a token without a record of its date says the date is not known", () => {
    const t = { name: "old", origin: "https://api.example", entered: null, now: null };
    const [row] = tokenItems([t]);
    expect(row?.detail).toBe(
      "bound to https://api.example · entered date not known · no service file · d forgets it",
    );
    expect(row?.active).toBe(false);
    expect(forgetTokenQuestion(t)).toContain(
      "(bound to https://api.example, entered date not known)",
    );
  });
});

describe("the view of one service", () => {
  const TODAY = "2026-12-01";
  const VIEW: View = {
    name: "github",
    state: "kept",
    proposed: false,
    base: "https://api.github.com",
    spec: "https://example.com/api.json",
    auth: "token",
    tokenHeader: null,
    token: { entered: "2026-11-29", expires: null },
    purpose: null,
    only: [],
    operations: { kept: 87, total: 1281, truncated: false },
    write: false,
    writeAllowance: false,
    pause: null,
    loops: [],
    lastCall: null,
    file: "~/.config/vimma/apis/github.toml",
    description: null,
    error: null,
  };
  const view = (over: Partial<View>) => serviceView({ ...VIEW, ...over }, TODAY);
  const line = (over: Partial<View>, label: string) =>
    view(over).lines.find((l) => l.label === label)?.text;

  test("only's entries are cut past 80 characters, not at 80", () => {
    expect(line({ only: ["x".repeat(80)] }, "only")).toBe(
      `87 of 1,281 operations (${"x".repeat(80)})`,
    );
    expect(line({ only: ["x".repeat(81)] }, "only")).toBe(
      `87 of 1,281 operations (${"x".repeat(79)}…)`,
    );
  });

  test("a count of millions is grouped by thousands", () => {
    expect(line({ operations: { kept: 1, total: 1234567, truncated: false } }, "only")).toBe(
      "none: every operation (1,234,567)",
    );
  });

  test("an ended try reads only and has no file", () => {
    const ended = { state: "tried, ended" as const, by: "agent claude", write: undefined };
    expect(line(ended, "write")).toBe("off: a try reads only");
    expect(line(ended, "write_allowance")).toBe("off: a try reads only");
    expect(line(ended, "file")).toBe("none: a try has no file (:api keep github writes one)");
  });

  test("a file with an error has the error's keys, proposed or not", () => {
    expect(view({ state: "error", proposed: true }).hint).toBe(
      view({ state: "error", proposed: false }).hint,
    );
  });

  test("t is named in the view of a running try of :api add only when it takes a token", () => {
    const tried = { state: "tried" as const, by: "you (:api add)" };
    expect(view({ ...tried, auth: "token" }).hint).toMatch(/^t token/);
    expect(view({ ...tried, auth: "basic" }).hint).toMatch(/^t token/);
    expect(view({ ...tried, auth: "none" }).hint).not.toContain("t token");
    expect(view({ ...tried, auth: "token", by: "agent claude" }).hint).not.toContain("t token");
  });

  test("c is named in a kept service's view when operations were added or are gone", () => {
    expect(view({ seen: { added: ["a"], gone: [] } }).hint).toContain("c confirm");
    expect(view({ seen: { added: [], gone: ["a"] } }).hint).toContain("c confirm");
    expect(view({ seen: { added: [], gone: [] } }).hint).not.toContain("c confirm");
    expect(view({}).hint).not.toContain("c confirm");
  });

  test("where a token goes: a user name's header, a query parameter or a header", () => {
    expect(line({ auth: "basic" }, "auth")).toBe(
      "user name and password, sent as Authorization: Basic",
    );
    expect(line({ tokenQuery: "api_key" }, "auth")).toBe(
      "token, sent in the query parameter api_key",
    );
    expect(line({ tokenQuery: "api_key", tokenHeader: "X-Key" }, "auth")).toBe(
      "token, sent in the header X-Key",
    );
    expect(line({ tokenQuery: undefined }, "auth")).toBe("token, header not read");
    expect(line({ auth: undefined }, "auth")).toBe("not read");
  });

  test("a refusal is not said for a service without a token or with none set", () => {
    const refused = Date.UTC(2026, 11, 1, 8);
    expect(view({ token: "none", refused }).lines.find((l) => l.label === "token")).toEqual({
      label: "token",
      text: "none",
    });
    expect(view({ token: "missing", refused }).lines.find((l) => l.label === "token")).toEqual({
      label: "token",
      text: "not set (:api token github)",
    });
  });

  test("a refused token held by a try says the command once", () => {
    const refused = new Date(2026, 11, 1, 8, 30).getTime();
    expect(line({ state: "tried", token: "held", refused }, "token")).toBe(
      "refused 08:30, held until the try ends (:api token github)",
    );
  });

  test("an agent without a name is an agent in the loop and last call lines", () => {
    const at = new Date(2026, 11, 1, 14, 2).getTime();
    const v = view({
      loops: [{ agent: "", until: at, rule: "the same read four times" }],
      lastCall: { at, agent: "", method: "GET", status: "200" },
    });
    expect(v.lines.find((l) => l.label === "loop")?.text).toBe(
      "an agent paused until 14:02: the same read four times",
    );
    expect(v.lines.find((l) => l.label === "last call")?.text).toBe("14:02 GET 200, by an agent");
  });
});

describe("the view of a recorded service and of a seen list", () => {
  const OP = {
    id: "get-api-basket",
    method: "GET",
    host: "example.com",
    path: "/api/basket",
    read: true,
    seen: 1,
    approved: true,
  };
  const REC: NonNullable<View["recorded"]> = {
    site: "example.com",
    day: "2026-12-04",
    excluded: 1,
    signIn: null,
    operations: [OP],
  };
  const RECORDED: View = {
    name: "shop",
    state: "kept",
    proposed: false,
    base: "https://example.com",
    spec: "shop.recorded.json",
    auth: "none",
    tokenHeader: null,
    token: "none",
    purpose: null,
    only: [],
    operations: null,
    write: false,
    pause: null,
    loops: [],
    lastCall: null,
    file: "~/.config/vimma/apis/shop.toml",
    description: null,
    error: null,
    recorded: REC,
  };
  const view = (over: Partial<View>, rec: Partial<typeof REC> = {}) =>
    serviceView({ ...RECORDED, ...over, recorded: { ...REC, ...rec } }, "2026-12-04");
  const texts = (over: Partial<View>, rec: Partial<typeof REC> = {}, label = "") =>
    view(over, rec)
      .lines.filter((l) => !label || l.label === label)
      .map((l) => `${l.label} | ${l.text}`);

  test("one operation seen once, and one request left out, in the singular", () => {
    expect(texts({}, {}, "recorded")).toEqual([
      "recorded | 2026-12-04 · 1 operation seen · 1 request not recorded (order or payment)",
    ]);
    expect(texts({}, {}, "operation")).toEqual([
      "operation | GET /api/basket · read · seen 1 time · id get-api-basket",
    ]);
  });

  test("a GraphQL operation's line names it", () => {
    const gql = { ...OP, id: "q", method: "POST", path: "/graphql", graphql: { name: "Basket" } };
    expect(texts({}, { operations: [gql] }, "operation")).toEqual([
      "operation | POST /graphql Basket · read · seen 1 time · id q",
    ]);
  });

  test("a kept service's view lists its kept values, and none when it has none", () => {
    expect(texts({}, {}, "value")).toEqual([]);
    expect(texts({}, {}, "values")).toEqual([]);
    const values = [
      { name: "lang", value: 'say "hi" \\ there', used: true },
      { name: "store", value: "12", used: false, ops: ["get-api-basket", "post-x"] },
    ];
    expect(texts({}, { values, more: 1 }).filter((t) => t.startsWith("value"))).toEqual([
      'value | lang "say \\"hi\\" \\\\ there"',
      "value | store 12 · with GET /api/basket, post-x",
      "values | 1 more value not kept",
    ]);
  });

  test("the title and the picker of each kind of recorded view", () => {
    const seen = view({ state: "recorded, not kept" });
    expect(seen.title).toBe("API shop");
    expect(seen.pick).toBe(true);
    const kept = view({});
    expect(kept).toMatchObject({ title: "API shop", pick: true, kept: true });
    const tried = view({ state: "tried", by: "agent claude" });
    expect(tried).not.toHaveProperty("pick");
    expect(tried).not.toHaveProperty("kept");
    const plain: View = { ...RECORDED };
    delete plain.recorded;
    expect(serviceView(plain, "2026-12-04")).not.toHaveProperty("pick");
  });
});

describe("the picker's edges", () => {
  const read = readDescription(
    readFileSync(new URL("./fixtures/recorded/shop.recorded.json", import.meta.url), "utf8"),
  );
  if (!("description" in read)) throw new Error(read.error);
  const SHOP: RecordedDescription = read.description;
  const byId = (id: string) => SHOP.operations.find((o) => o.id === id) as RecordedOperation;
  const PRODUCT = byId("get-api-products-p1");
  const SEARCH = byId("api:query-SearchProducts");
  const rest = (over: Partial<RecordedOperation>): RecordedOperation => ({ ...PRODUCT, ...over });
  const shop = (ops: RecordedOperation[]): RecordedDescription => ({ ...SHOP, operations: ops });
  const stateOf = (r: PickResult) => {
    if (!r || !("state" in r)) throw new Error(JSON.stringify(r));
    return r.state;
  };
  const detail = (op: RecordedOperation) =>
    pickLines(pickState("shop", shop([op]))).rows[0]?.detail;

  test("the selected row's details leave out what an operation does not have", () => {
    const gql = { ...SEARCH, graphql: { ...SEARCH.graphql!, variables: {} } };
    expect(detail(gql)).not.toContain("variables");
    expect(detail(rest({ body: { type: "json", fields: {} } }))).not.toContain("body");
    expect(detail(rest({ body: { type: "json", fields: { a: "string" }, list: true } }))).toContain(
      " · body a list of a · ",
    );
    expect(
      detail(rest({ method: "POST", body: { type: "other", contentType: "text/plain" } })),
    ).toContain(" · body text/plain · ");
  });

  test("an operation is unpickable when its host or the page it came from is not the site's", () => {
    const off = "it is not on one of shop.example's own hosts";
    const rows = pickState(
      "shop",
      shop([
        rest({ id: "a", host: "tracker.example" }),
        rest({ id: "b", from: "tracker.example" }),
        rest({ id: "c" }),
      ]),
    ).rows;
    expect(rows.map((r) => r.unpickable)).toEqual([off, off, null]);
    expect(pickLines(pickState("shop", shop([rest({ host: "x.example" })]))).rows[0]?.kind).toBe(
      "off the site",
    );
    expect(pickLines(pickState("shop", shop([rest({})]))).rows[0]?.kind).toBe("read");
  });

  test("no operation reads as a search unless the host says so, and none it cannot label", () => {
    expect(pickState("shop", shop([rest({ method: "POST", read: false })])).rows[0]?.search).toBe(
      false,
    );
    const del = rest({ id: "d", method: "DELETE", read: false });
    expect(pickState("shop", shop([del]), null, null, () => true).rows[0]?.search).toBe(false);
    expect(isPostSearch(del)).toBe(false);
  });

  test("values without any kept per operation carry none, and are cut past 48 characters", () => {
    const at = (n: number) =>
      pickState("shop", shop([rest({})]), { headers: [], defaults: [["k", "v".repeat(n)]] });
    expect(at(48)).not.toHaveProperty("scoped");
    expect(pickKeptValues(at(48))).toBe(`always sends k ${"v".repeat(48)}, as the site did`);
    expect(pickKeptValues(at(49))).toBe(`always sends k "${"v".repeat(47)}…", as the site did`);
  });

  test("values kept per operation carry their own, and none besides", () => {
    const op = rest({ id: "a" });
    const values = { headers: [], defaults: [], scoped: [["store", "12", ["a"]] as const] };
    const state = pickState("shop", shop([op]), values);
    expect(state.carried).toEqual([]);
    expect(pickKeptValues(stateOf(pickKey(state, "space")))).toBe(
      "always sends store 12, as the site did",
    );
    const carried = pickState("shop", shop([op]), {
      ...values,
      carried: [["lang", ["a"]] as const],
    });
    expect(carried.carried).toEqual([["lang", ["a"]]]);
  });

  test("a kept service's labels are only of the operations it keeps", () => {
    const ops = [rest({ id: "a" }), rest({ id: "b", method: "POST", read: false })];
    const state = pickState("shop", shop(ops), null, { only: ["a"], readOps: ["a", "b"] });
    expect(state.reads).toEqual(["a"]);
  });

  test("a move that stays where it is keeps the same state", () => {
    const state = pickState("shop", shop([rest({ id: "a" })]));
    expect(stateOf(pickKey(state, "k"))).toBe(state);
  });

  test("space and r on an empty picker change nothing", () => {
    const state = pickState("shop", shop([]));
    expect(pickKey(state, "space")).toEqual({ state });
    expect(pickKey(state, "r")).toEqual({ state });
  });

  test("Enter keeps another set of operations whose ids run together like the kept ones", () => {
    // `a` + `bc` and `ab` + `c` read alike when the ids are joined without a separator.
    const ops = ["a", "ab", "bc", "c"].map((id) => rest({ id }));
    const state = pickState("shop", shop(ops), null, { only: ["a", "bc"], readOps: [] });
    let s = state;
    for (const key of ["space", "j", "space", "j", "space", "j", "space"])
      s = stateOf(pickKey(s, key));
    expect(s.marked).toEqual(["ab", "c"]);
    expect(pickKey(s, "enter")).toEqual({ keep: { name: "shop", only: ["ab", "c"], readOps: [] } });
  });

  test("Enter keeps another set of labels whose ids run together like the kept ones", () => {
    const ops = ["a", "ab", "bc", "c"].map((id) => rest({ id, method: "POST", read: false }));
    const all = ["a", "ab", "bc", "c"];
    const state = pickState(
      "shop",
      shop(ops),
      null,
      { only: all, readOps: ["a", "bc"] },
      () => true,
    );
    let s = state;
    // r takes a label off, and labels a search at once (decision 65).
    for (const key of ["r", "j", "r", "j", "r", "j", "r"]) s = stateOf(pickKey(s, key));
    expect(s.reads).toEqual(["ab", "c"]);
    expect(pickKey(s, "enter")).toEqual({
      keep: { name: "shop", only: all, readOps: ["ab", "c"] },
    });
  });

  test("Enter on a kept service with two labels and nothing changed keeps nothing", () => {
    const ops = ["a", "b"].map((id) => rest({ id, method: "POST", read: false }));
    const state = pickState("shop", shop(ops), null, { only: ["a", "b"], readOps: ["a", "b"] });
    expect(pickKey(state, "enter")).toMatchObject({
      say: expect.stringMatching(/^nothing changed/),
    });
  });

  test(`Enter keeps exactly ${MAX_ONLY_IDS} marked operations`, () => {
    const ops = Array.from({ length: MAX_ONLY_IDS }, (_, i) => rest({ id: `op${i}` }));
    let s = pickState("shop", shop(ops));
    for (let i = 0; i < MAX_ONLY_IDS; i++) s = stateOf(pickKey(stateOf(pickKey(s, "space")), "j"));
    expect(s.marked).toHaveLength(MAX_ONLY_IDS);
    expect(pickKey(s, "enter")).toHaveProperty("keep");
  });
});

describe("a row or question whose facts are missing", () => {
  test("a seen list's row without an operation count keeps the count's place empty", () => {
    const parts = item({ ...SEEN, operations: null }).detail.split(" · ");
    expect(parts[1]).toBe("");
    expect(parts[2]).toBe("example.com");
  });

  test("a try's row without a base keeps base's place empty", () => {
    const parts = item({ ...TRIED, base: null }).detail.split(" · ");
    expect(parts[0]).toBe("");
    expect(parts[1]).toBe("by you (:api add)");
  });

  test("a kept service's row without a base keeps base's place empty", () => {
    const parts = item({ ...KEPT, base: null }).detail.split(" · ");
    expect(parts[0]).toBe("");
    expect(parts[1]).toMatch(/^token /);
  });

  test("removing a file whose name is no service's and which lists no file names none", () => {
    expect(removeQuestion("Not A Name", [], false)).toBe("remove apis/? it is moved aside y/N");
  });

  test("a recorded service's confirmation without routes names each operation by its id", () => {
    expect(
      confirmQuestion({
        name: "shop",
        base: "https://example.com",
        spec: "shop.recorded.json",
        purpose: null,
        operations: "2 operations",
        recorded: { site: "example.com", reads: ["S"], writes: ["post-api-basket"] },
      }),
    ).toBe(
      "confirm API shop on example.com? 2 operations · 1 read (S) · 1 change, asked each time " +
        `(post-api-basket) · y removes proposed = true from ${APIS_DIR}/shop.toml y/N`,
    );
  });
});
