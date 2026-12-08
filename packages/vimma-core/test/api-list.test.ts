// `:api` and `:api list` (docs/specs/agent-apis.md behaviours 68 and 69, decision 60): one row a
// service file, by name, with its state, file, base, auth and token state, write and operations,
// and a file with an error listed with that error; `d` on a row is the one key that acts.
import { describe, expect, test, vi } from "vitest";
import {
  API_LIST_KEYS,
  API_VIEW_KEYS,
  addQuestion,
  apiCounts,
  apiCountsText,
  apiRowKey,
  apiItems,
  baseQuestion,
  onlyNotice,
  checkRename,
  confirmQuestion,
  confirmSeenNotice,
  forgetTokenQuestion,
  removeQuestion,
  serviceView,
  shownName,
  tokenItems,
  unusedTokens,
} from "../src/api/api-list.ts";
import { pickerKey, openPicker, sectionOf } from "../src/ui/picker.ts";
import { comparatorOf, expectOrderSigns, hasKey } from "./comparator.ts";

const KEPT = {
  fileName: "github.toml",
  name: "github",
  file: "~/.config/vimma/apis/github.toml",
  description: null,
  state: "kept" as const,
  error: null,
  base: "https://api.github.com",
  auth: "token",
  token: true,
  write: false,
  operations: "87 of 1,281 operations",
  proposed: false,
};
const PROPOSED = {
  ...KEPT,
  fileName: "petstore.toml",
  name: "petstore",
  file: "~/.config/vimma/apis/petstore.toml",
  description: "~/.config/vimma/apis/petstore.json",
  state: "proposed" as const,
  base: "https://petstore3.swagger.io/api/v3",
  auth: "none",
  token: false,
  operations: null,
  proposed: true,
};
const BROKEN = {
  ...KEPT,
  fileName: "broken.toml",
  name: "broken",
  file: "~/.config/vimma/apis/broken.toml",
  state: "error" as const,
  error: "broken.toml:2: base: base must start with https:// (in lower case)",
  base: null,
  auth: null,
  token: false,
  operations: null,
};

// Behaviour 34 (Delivery 10): a tried service has no file; its row says who tried it, that it
// reads only, and how to keep it, and an ended try says it ended.
describe("a tried service's row", () => {
  const TRIED = {
    ...PROPOSED,
    fileName: "",
    name: "pets",
    file: "",
    description: null,
    state: "tried" as const,
    by: "claude-code",
    base: "https://pets.example/v1",
    operations: "19 operations",
  };

  test("tried rows say who tried them, that they read only, and how to keep them", () => {
    const [kept, ended, tried] = apiItems([
      TRIED,
      KEPT,
      { ...TRIED, name: "older", state: "tried, ended" as const, by: ":api add" },
    ]);
    expect(kept?.state).toBe("kept");
    expect(tried).toMatchObject({
      apiId: "tried:pets",
      display: "pets",
      state: "tried",
      detail:
        "https://pets.example/v1 · by claude-code · reads only, no token · 19 operations · " +
        ":api keep pets keeps it, :api drop pets ends it",
    });
    expect(ended).toMatchObject({
      apiId: "tried:older",
      state: "tried, ended",
      detail:
        "https://pets.example/v1 · by :api add · reads only, no token · 19 operations · " +
        ":api keep older keeps it until Vimma quits",
    });
  });
});

// Behaviour 55, decision 48 (Delivery 11): a kept service an agent widened says so on its row,
// with the operations the widening holds and the command that writes it to the file.
describe("a widened service's row", () => {
  test("says who widened it, to how many operations, and how to keep it", () => {
    const [live] = apiItems([
      { ...KEPT, widened: { by: "agent claude-code", ended: false, operations: "111 of 1,281" } },
    ]);
    expect(live?.state).toBe("kept");
    // Right after base, so that a row cut at the window's edge still shows it.
    expect(live?.detail).toBe(
      "https://api.github.com · widened by agent claude-code to 111 of 1,281 (:api keep " +
        "github writes it) · token set · write off · 87 of 1,281 operations · " +
        "~/.config/vimma/apis/github.toml",
    );
    const [ended] = apiItems([
      { ...KEPT, widened: { by: "agent x‮", ended: true, operations: "111 of 1,281" } },
    ]);
    expect(ended?.detail).toContain(
      "widening by agent x\\u202e ended (:api keep github writes it until Vimma quits)",
    );
  });
});

// Behaviour 33, decisions 29 and 48: `:api add` asks the question of a proposal, with every
// operation counted and the lifetime of its try in the hint.
describe(":api add's question", () => {
  test("shows the name, base and the description whole, the count and the three answers", () => {
    expect(
      addQuestion(
        {
          name: "petstore",
          spec: "https://petstore3.swagger.io/api/v3/openapi.json",
          base: "https://petstore3.swagger.io/api/v3",
        },
        19,
      ),
    ).toBe(
      'add API "petstore": requests go to https://petstore3.swagger.io/api/v3 · description ' +
        "https://petstore3.swagger.io/api/v3/openapi.json · 19 operations · reads only, no " +
        "token? t try until Vimma quits · k keep · n no",
    );
    expect(
      addQuestion({ name: "a", spec: "https://a.example/x.json", base: "https://a.example" }, 1),
    ).toContain(" · 1 operation · ");
    // Behaviour 54: those its servers place elsewhere than base are counted after the rest.
    expect(
      addQuestion(
        { name: "a", spec: "https://a.example/x.json", base: "https://a.example" },
        2,
        "no token",
        3,
      ),
    ).toContain(" · 2 operations, 3 left out: on another server than base · ");
  });
});

// Behaviour 46: the question says how the description signs in, in place of "no token".
describe(":api add's question with a way to sign in", () => {
  test("names where the token goes", () => {
    const p = {
      name: "pets",
      spec: "https://pets.example/openapi.json",
      base: "https://pets.example",
    };
    expect(addQuestion(p, 3, "token in header X-Api-Key")).toBe(
      'add API "pets": requests go to https://pets.example · description ' +
        "https://pets.example/openapi.json · 3 operations · reads only, token in header " +
        "X-Api-Key? t try until Vimma quits · k keep · n no",
    );
    expect(addQuestion(p, 3)).toContain("reads only, no token?");
  });
});

// Behaviour 43, decision 38: `:api confirm` shows base and spec whole, the purpose and the
// operations, because the confirmation is the look at the origin.
// Behaviour 57: `only`'s notice gives the operations before and after, from the cached index.
describe(":api set only's notice", () => {
  test("names the entry and the operations before and after, or that none are counted yet", () => {
    expect(onlyNotice("github", true, "pulls", { before: 87, after: 111 })).toBe(
      "github: only +pulls, 87 → 111 operations",
    );
    expect(onlyNotice("github", false, "issues", { before: 5, after: 1 })).toBe(
      "github: only -issues, 5 → 1 operation",
    );
    expect(onlyNotice("github", true, "pulls", null)).toBe(
      "github: only +pulls (operations are counted once its description is downloaded)",
    );
    // An entry is the user's text, shown escaped as every name is.
    expect(onlyNotice("github", true, "a\u202eb", null)).toContain("only +a\\u202eb");
  });
});

// Behaviour 57, decision 50: `:api set <name> base` asks with both addresses whole, and says when
// the token stays bound to the old origin.
describe(":api set base's question", () => {
  test("shows both addresses whole and, for a new origin, that the token stays behind", () => {
    expect(
      baseQuestion({
        name: "github",
        from: "https://api.github.com",
        to: "https://api.github.example",
        token: "https://api.github.com",
      }),
    ).toBe(
      "change the base of API github? https://api.github.com → https://api.github.example · " +
        "the token stays bound to https://api.github.com: github has no token until " +
        ":api token github · y writes base in apis/github.toml y/N",
    );
    expect(
      baseQuestion({
        name: "github",
        from: "https://api.github.com",
        to: "https://api.github.com/v4",
        token: null,
      }),
    ).toBe(
      "change the base of API github? https://api.github.com → https://api.github.com/v4 · " +
        "y writes base in apis/github.toml y/N",
    );
  });
});

describe(":api confirm's question", () => {
  test("shows base and spec whole, the purpose, the operations and what y does", () => {
    expect(
      confirmQuestion({
        name: "pets",
        base: "https://pets.example/v1",
        spec: "https://pets.example/openapi.json",
        purpose: 'list the "sold" pets',
        operations: "19 operations",
      }),
    ).toBe(
      "confirm API pets? requests go to https://pets.example/v1 · description " +
        'https://pets.example/openapi.json · the agent says "list the \\"sold\\" pets" · 19 operations · ' +
        "y removes proposed = true from apis/pets.toml y/N",
    );
    expect(
      confirmQuestion({
        name: "pets",
        base: "https://pets.example/v1",
        spec: "https://pets.example/openapi.json",
        purpose: null,
        operations: null,
      }),
    ).toBe(
      "confirm API pets? requests go to https://pets.example/v1 · description " +
        "https://pets.example/openapi.json · not indexed yet · " +
        "y removes proposed = true from apis/pets.toml y/N",
    );
  });
});

// Behaviour 45: a service tried after `:api add` may hold a token in memory, and its row says so.
describe("a tried service's token", () => {
  const TRY = {
    ...PROPOSED,
    fileName: "",
    file: "",
    description: null,
    name: "pets",
    state: "tried" as const,
    by: "you (:api add)",
    operations: "3 operations",
  };
  test("is held in memory, not set, or none", () => {
    const detail = (row: object) => apiItems([{ ...TRY, ...row }])[0]?.detail ?? "";
    expect(detail({ auth: "token", token: true })).toContain(
      "reads only, token held until the try ends (:api keep pets stores it)",
    );
    expect(detail({ auth: "token", token: false })).toContain(
      "reads only, token not set (:api token pets)",
    );
    expect(detail({ auth: "none", token: false })).toContain("reads only, no token");
  });
});

describe("apiItems", () => {
  // test/comparator.ts: V8 cannot tell the name comparator's mutants apart through the order.
  test("the name comparator gives each pair its sign, and 0 on a tie", () => {
    const cmp = comparatorOf<{ name: string }>(() => apiItems([KEPT]), hasKey("fileName"));
    const rows = ["broken", "github", "petstore"].map((name) => ({ name }));
    expectOrderSigns(cmp, rows, rows[1]!);
  });

  test("one row a file, sorted by name, each saying its state, base, token, write and operations", () => {
    const items = apiItems([PROPOSED, KEPT, BROKEN]);
    expect(items.map((i) => i.display)).toEqual(["broken", "github", "petstore"]);
    expect(items[1]).toMatchObject({
      kind: "api",
      apiId: "github.toml",
      state: "kept",
      detail:
        "https://api.github.com · token set · write off · 87 of 1,281 operations · ~/.config/vimma/apis/github.toml",
    });
    // A proposed file says so; a local description is named beside its file.
    expect(items[2]).toMatchObject({
      state: "proposed",
      detail:
        "https://petstore3.swagger.io/api/v3 · no token · write off · not indexed yet · " +
        "~/.config/vimma/apis/petstore.toml, petstore.json",
    });
    // A file that failed to load is listed with its error and line, never left out.
    expect(items[0]).toMatchObject({
      state: "error",
      detail:
        "broken.toml:2: base: base must start with https:// (in lower case) · ~/.config/vimma/apis/broken.toml",
    });
  });

  test("the order holds whichever row the sort passes first, and a full tie compares equal", () => {
    // V8 passes the later row first, so Node's sort alone cannot tell a comparison that is only
    // right one way round; Firefox runs this under SpiderMonkey's sort. Each pair is compared
    // both ways, and a row with itself.
    const sorted = [BROKEN, KEPT, PROPOSED];
    const sort = vi.spyOn(Array.prototype, "sort");
    let compare: ((a: object, b: object) => number) | undefined;
    try {
      apiItems(sorted);
      compare = sort.mock.calls[0]?.[0] as typeof compare;
    } finally {
      sort.mockRestore();
    }
    expect(compare).toBeTypeOf("function");
    sorted.forEach((a, i) =>
      sorted.forEach((b, j) => {
        expect(Math.sign(compare!(a, b)), `${a.name} vs ${b.name}`).toBe(Math.sign(i - j));
      }),
    );
    expect(compare!(KEPT, { ...KEPT })).toBe(0);
  });

  // Behaviours 34 and 36: a kept or tried service's purpose, as an escaped string after base, in
  // a first-strong isolate so that right-to-left letters in it leave the row's order alone.
  test("a service's purpose is shown after its base as an escaped string", () => {
    const [kept] = apiItems([{ ...KEPT, purpose: 'triage "bugs" in my repositories' }]);
    expect(kept?.detail).toBe(
      'https://api.github.com · for \u2068"triage \\"bugs\\" in my repositories"\u2069 · token set · ' +
        "write off · 87 of 1,281 operations · ~/.config/vimma/apis/github.toml",
    );
    const tried0 = {
      ...KEPT,
      fileName: "",
      name: "pets",
      file: "",
      state: "tried" as const,
      by: "agent claude-code",
      base: "https://pets.example/v1",
    };
    const [tried] = apiItems([{ ...tried0, purpose: "list the pets" }]);
    expect(tried?.detail).toMatch(
      /^https:\/\/pets\.example\/v1 · the agent says \u2068"list the pets"\u2069 · by /,
    );
    // The user's own try (`:api add`) is what the service is for.
    const [own] = apiItems([{ ...tried0, by: "you (:api add)", purpose: "list the pets" }]);
    expect(own?.detail).toMatch(
      /^https:\/\/pets\.example\/v1 · for \u2068"list the pets"\u2069 · /,
    );
    // An agent's proposal kept and not yet confirmed: still the agent's words (agent-apis
    // behaviour 36).
    const [proposed] = apiItems([{ ...KEPT, state: "proposed", purpose: "triage" }]);
    expect(proposed?.detail).toMatch(
      /^https:\/\/api\.github\.com · the agent says \u2068"triage"\u2069 · /,
    );
    expect(apiItems([{ ...KEPT, purpose: null }])[0]?.detail).not.toContain(" for ");
  });

  test("a token service without its token says how to enter it", () => {
    const [item] = apiItems([{ ...KEPT, token: false }]);
    expect(item?.detail).toContain("token not set (:api token github)");
  });
});

// Behaviour 58 (Delivery 10): a service the user turned off says so on its row, with the command
// that turns it on, and its view says so on its state line.
describe("a service that is off", () => {
  test("its row says off after base, with the command that turns it on", () => {
    const [item] = apiItems([{ ...KEPT, off: true }]);
    expect(item?.detail).toBe(
      "https://api.github.com · off (:api set github on) · token set · write off · " +
        "87 of 1,281 operations · ~/.config/vimma/apis/github.toml",
    );
    expect(apiItems([{ ...KEPT, off: false }])[0]?.detail).not.toContain("off (");
  });
});

// Behaviours 48 and 66 (Delivery 10): a service the back-off paused says so on its row, with the
// local time it resumes and what the service sent.
describe("a paused service's row", () => {
  test("says paused, the time it resumes and the cause, after base", () => {
    const until = new Date(2026, 11, 1, 14, 5).getTime();
    const [kept] = apiItems([{ ...KEPT, paused: { until, cause: "429" } }]);
    expect(kept?.detail).toBe(
      "https://api.github.com · paused until 14:05 (429) · token set · write off · " +
        "87 of 1,281 operations · ~/.config/vimma/apis/github.toml",
    );
    const [tried] = apiItems([
      {
        ...PROPOSED,
        fileName: "",
        file: "",
        description: null,
        state: "tried" as const,
        by: "claude-code",
        paused: { until, cause: "rate headers" },
      },
    ]);
    expect(tried?.detail).toMatch(
      /^https:\/\/petstore3\.swagger\.io\/api\/v3 · paused until 14:05 \(rate headers\) · by /,
    );
    expect(apiItems([{ ...KEPT, paused: null }])[0]?.detail).not.toContain("paused");
  });
});

// Behaviour 65, decision 56: a failed refresh keeps the last good index in force, and the row
// says since when the description could not be had; with no index at all, the reason too.
describe("a service whose description could not be refreshed", () => {
  const today = "2026-12-01";
  test("says unreachable since the time of the failure, after its base", () => {
    const since = new Date(2026, 11, 1, 14, 2).getTime();
    expect(apiItems([{ ...KEPT, unreachable: since }], today)[0]?.detail).toBe(
      "https://api.github.com · description unreachable since 14:02 · token set · write off · " +
        "87 of 1,281 operations · ~/.config/vimma/apis/github.toml",
    );
    const yesterday = new Date(2026, 10, 30, 9, 15).getTime();
    expect(apiItems([{ ...KEPT, unreachable: yesterday }], today)[0]?.detail).toContain(
      " · description unreachable since 2026-11-30 09:15 · ",
    );
    const never = {
      ...KEPT,
      operations: null,
      unreachable: since,
      error: "the description's server answered 503",
    };
    expect(apiItems([never], today)[0]?.detail).toBe(
      "https://api.github.com · description unreachable since 14:02 · token set · write off · " +
        "not indexed yet · the description's server answered 503 · ~/.config/vimma/apis/github.toml",
    );
    expect(apiItems([{ ...KEPT, unreachable: null }], today)[0]?.detail).not.toContain(
      "unreachable",
    );
  });
});

// Behaviour 56, decision 49: operations a refreshed description added under `only` since the
// user last approved are in force, and the row counts them until `:api confirm`.
describe("a service with operations added since they were approved", () => {
  test("the row counts them after the operations in force", () => {
    expect(apiItems([{ ...KEPT, unseen: 12 }])[0]?.detail).toBe(
      "https://api.github.com · token set · write off · 87 of 1,281 operations · " +
        "12 new operations since you approved · ~/.config/vimma/apis/github.toml",
    );
    expect(apiItems([{ ...KEPT, unseen: 1 }])[0]?.detail).toContain(
      " · 1 new operation since you approved · ",
    );
    expect(apiItems([{ ...KEPT, unseen: 0 }])[0]?.detail).not.toContain("since you approved");
  });
});

// Behaviour 56: the notice of `:api confirm` on a kept service names what it approved, so that an
// operation a revalidation brought after the user looked shows there too.
describe(":api confirm's notice of the operations seen", () => {
  test("names the operations approved, then the count in force", () => {
    expect(
      confirmSeenNotice("pets", {
        added: ["addPet", "find\u202ePets"],
        gone: ["deletePet"],
        inForce: 3,
        later: 0,
      }),
    ).toBe("pets: confirmed 2 new (addPet, find\\u202ePets) and 1 gone; 3 operations in force");
    expect(confirmSeenNotice("pets", { added: [], gone: ["a", "b"], inForce: 1, later: 0 })).toBe(
      "pets: confirmed 2 gone; 1 operation in force",
    );
    const many = Array.from({ length: 22 }, (_, i) => `op${i}`);
    expect(confirmSeenNotice("pets", { added: many, gone: [], inForce: 22, later: 0 })).toBe(
      `pets: confirmed 22 new (${many.slice(0, 20).join(", ")} and 2 more); 22 operations in force`,
    );
    // One the revalidation brought after the command read the index stays counted.
    expect(confirmSeenNotice("pets", { added: ["a"], gone: [], inForce: 2, later: 1 })).toBe(
      "pets: confirmed 1 new (a); 2 operations in force; 1 newer since (:api lists it)",
    );
  });
});

describe("a token's expiry date on its row (behaviour 76)", () => {
  const row = (expires: string | null, today: string, token = true) =>
    apiItems([{ ...KEPT, token, expires }], today)[0]?.detail ?? "";

  test("the date, then the days from seven days before, today, then expired with the command", () => {
    expect(row(null, "2026-12-01")).toContain(" · token set · ");
    expect(row("2027-02-27", "2026-12-01")).toContain(" · token set, expires 2027-02-27 · ");
    expect(row("2026-12-08", "2026-12-01")).toContain(" · token expires in 7 days · ");
    expect(row("2026-12-02", "2026-12-01")).toContain(" · token expires in 1 day · ");
    expect(row("2026-12-01", "2026-12-01")).toContain(" · token expires today · ");
    expect(row("2026-11-30", "2026-12-01")).toContain(
      " · token expired 2026-11-30 (:api token github) · ",
    );
  });

  test("a service without its token shows no date", () => {
    expect(row("2027-02-27", "2026-12-01", false)).toContain("token not set (:api token github)");
    expect(row("2027-02-27", "2026-12-01", false)).not.toContain("2027-02-27");
  });
});

describe("the list's keys", () => {
  test("d and the row keys on a row reach the host; j/k move, / searches, Esc and q close", () => {
    // Behaviour 61, decision 53: t, w, c, r, l, o, y and Y act on the row, beside Delivery 9's d.
    expect(API_LIST_KEYS).toEqual(["d", "t", "w", "c", "r", "l", "o", "y", "shift+y"]);
    let state = openPicker(apiItems([KEPT, PROPOSED]), { activeId: null });
    expect(pickerKey(state, "d").effect).toEqual({ type: "api", key: "d", id: "github.toml" });
    state = pickerKey(state, "j").state;
    for (const key of API_LIST_KEYS) {
      expect(pickerKey(state, key).effect, key).toEqual({ type: "api", key, id: "petstore.toml" });
    }
    // Letters other than the list's keys do nothing on a row.
    for (const key of ["e", "x", "shift+d", "shift+o"]) {
      expect(pickerKey(state, key).effect, key).toBeNull();
    }
    // Enter opens the row's view (behaviour 60), and never selects or closes.
    expect(pickerKey(state, "enter").effect).toEqual({
      type: "api",
      key: "enter",
      id: "petstore.toml",
    });
    expect(pickerKey(state, "q").effect).toEqual({ type: "close" });
    // While searching, d and t type into the query.
    const searching = pickerKey(state, "/").state;
    const typed = pickerKey(pickerKey(searching, "d").state, "t");
    expect(typed.effect).toBeNull();
    expect(typed.state.query).toBe("dt");
  });

  test("the view takes the row keys but d, which removes only from the list", () => {
    expect(API_VIEW_KEYS).toEqual(["t", "w", "c", "r", "l", "o", "y", "shift+y"]);
  });

  test("the question names the files moved aside and that the token must be entered again", () => {
    expect(removeQuestion("github", ["github.toml"], true)).toBe(
      "remove API github? apis/github.toml is moved aside (:api restore github brings it " +
        "back); its token is forgotten and must be entered again after a restore y/N",
    );
    expect(removeQuestion("petstore", ["petstore.toml", "petstore.json"], false)).toBe(
      "remove API petstore? apis/petstore.toml and apis/petstore.json are moved aside " +
        "(:api restore petstore brings them back) y/N",
    );
    expect(removeQuestion("My API", ["My API.toml"], false)).toBe(
      "remove apis/My API.toml? it is moved aside y/N",
    );
  });
});

// Review of Delivery 9: a file name from a sync can hold controls or bidi overrides; the list, the
// question and the notice show them escaped, so no name can disguise itself.
// Behaviour 75: what `:api rename` refuses before anything moves. Every refusal says that nothing
// was renamed or what to run instead; a valid rename names the two files.
// Behaviour 61, decision 53: each key does what its command does, and a key that does not apply
// to the row says why before anything closes, as in the downloads picker.
describe("apiRowKey", () => {
  const PATH = "/home/u/.config/vimma/apis/github.toml";
  const kept = {
    fileName: "github.toml",
    name: "github",
    state: "kept" as const,
    write: false,
    path: PATH,
    file: "~/.config/vimma/apis/github.toml",
  };
  const proposed = { ...kept, state: "proposed" as const };
  const tried = { ...kept, fileName: "", state: "tried" as const, path: null, file: "" };
  const broken = {
    ...kept,
    fileName: "broken.toml",
    name: "broken",
    state: "error" as const,
    path: "/home/u/.config/vimma/apis/broken.toml",
    file: "~/.config/vimma/apis/broken.toml",
  };

  test("a kept service: each key runs its command, opens the file, opens the log or copies", () => {
    expect(apiRowKey("t", kept)).toEqual({ command: "token github", closes: true });
    expect(apiRowKey("w", kept)).toEqual({ command: "set github write on" });
    expect(apiRowKey("w", { ...kept, write: true })).toEqual({ command: "set github write off" });
    expect(apiRowKey("r", kept)).toEqual({ command: "refresh github" });
    expect(apiRowKey("l", kept)).toEqual({ log: "github" });
    expect(apiRowKey("o", kept)).toEqual({ open: PATH });
    expect(apiRowKey("y", kept)).toEqual({ copy: "github", said: "copied the name github" });
    expect(apiRowKey("shift+y", kept)).toEqual({
      copy: PATH,
      said: "copied the path ~/.config/vimma/apis/github.toml",
    });
    // Behaviour 56: on a kept service, c records the operations in force as seen, which asks
    // nothing, so the list stays open; the command says when there is nothing to confirm.
    expect(apiRowKey("c", kept)).toEqual({ command: "confirm github" });
  });

  test("a proposed service is confirmed with c; w still runs the command, which waits for it", () => {
    expect(apiRowKey("c", proposed)).toEqual({ command: "confirm github", closes: true });
    expect(apiRowKey("w", proposed)).toEqual({ command: "set github write on" });
  });

  test("a tried service: the token and write run their commands; no file, refresh or confirm", () => {
    expect(apiRowKey("t", tried)).toEqual({ command: "token github", closes: true });
    expect(apiRowKey("w", tried)).toEqual({ command: "set github write on" });
    expect(apiRowKey("l", tried)).toEqual({ log: "github" });
    expect(apiRowKey("y", tried)).toEqual({ copy: "github", said: "copied the name github" });
    const noFile = { refuse: "github: a tried service has no file (:api keep github writes one)" };
    expect(apiRowKey("o", tried)).toEqual(noFile);
    expect(apiRowKey("shift+y", tried)).toEqual(noFile);
    expect(apiRowKey("c", tried)).toEqual({
      refuse:
        "github: a tried service has no file; keep it with :api keep github, then :api confirm github",
    });
    expect(apiRowKey("r", tried)).toEqual({
      refuse:
        "github: a try keeps the description it was tried with; keep it with :api keep github, then r refreshes it",
    });
    expect(apiRowKey("r", { ...tried, state: "tried, ended" as const })).toEqual(
      apiRowKey("r", tried),
    );
  });

  test("a file with an error: the file opens and copies, the log opens, the rest says why", () => {
    const why = {
      refuse: "broken: apis/broken.toml has an error (Enter shows it); nothing was done",
    };
    for (const key of ["t", "w", "c", "r"]) expect(apiRowKey(key, broken), key).toEqual(why);
    expect(apiRowKey("o", broken)).toEqual({ open: broken.path });
    expect(apiRowKey("l", broken)).toEqual({ log: "broken" });
    expect(apiRowKey("shift+y", broken)).toEqual({
      copy: broken.path,
      said: "copied the path ~/.config/vimma/apis/broken.toml",
    });
  });

  test("a file whose name is no service name is named escaped, and not copied", () => {
    const odd = { ...broken, fileName: "a\u202eb.toml", name: "a\u202eb" };
    expect(apiRowKey("t", odd)).toEqual({
      refuse: "a\\u202eb: apis/a\\u202eb.toml has an error (Enter shows it); nothing was done",
    });
    // Nothing is copied whose paste could run or reorder a command line (review).
    const refuse = {
      refuse: "a\\u202eb: its file name is not a service name, so it is not copied; :api lists it",
    };
    expect(apiRowKey("y", odd)).toEqual(refuse);
    expect(apiRowKey("shift+y", odd)).toEqual(refuse);
  });

  test("Enter, d and other keys are not row keys", () => {
    for (const key of ["enter", "d", "x"]) expect(apiRowKey(key, kept), key).toBeNull();
  });
});

describe("checkRename", () => {
  const svc = (name: string) => ({ name });
  const folder = {
    rows: [
      // By name, as the host keeps them.
      { fileName: "broken.toml", service: null, errors: [{ message: "x" }] },
      { fileName: "github.toml", service: svc("github"), errors: [] },
      { fileName: "used.toml", service: svc("used"), errors: [] },
    ],
    folderNames: ["github.toml", "broken.toml", "used.toml", "github.json", "old.toml.removed"],
    tries: ["pets", "ended"],
  };

  test("a kept service to a free name names the two files", () => {
    expect(checkRename("github", "gh", folder)).toEqual({
      fromFile: "github.toml",
      toFile: "gh.toml",
    });
    // A removed copy does not hold the name: `:api restore old` refuses while old.toml is there.
    expect(checkRename("github", "old", folder)).toEqual({
      fromFile: "github.toml",
      toFile: "old.toml",
    });
  });

  test("rename is refused for a try, a broken file, a taken name and a full folder", () => {
    const refused = (from: string, to: string, f = folder) => {
      const r = checkRename(from, to, f);
      expect("error" in r, `${from} → ${to}`).toBe(true);
      return "error" in r ? r.error : "";
    };
    expect(refused("pets", "p")).toBe(
      "pets: a tried service has no file to rename; keep it with :api keep pets first",
    );
    expect(refused("nope", "x")).toBe("no service nope in apis/: broken, github, used");
    expect(refused("broken", "fixed")).toBe(
      "broken: apis/broken.toml has an error (:api lists it); nothing was renamed",
    );
    expect(refused("github", "github")).toBe("github: that is its name now; nothing was renamed");
    expect(refused("github", "used")).toBe("used: apis/used.toml exists; nothing was renamed");
    expect(refused("github", "broken")).toBe(
      "broken: apis/broken.toml exists; nothing was renamed",
    );
    // A try that ended still holds its name: `:api keep` can write it until Vimma quits.
    expect(refused("github", "pets")).toBe(
      "pets: a tried service has that name; nothing was renamed",
    );
    expect(refused("github", "ended")).toBe(
      "ended: a tried service has that name; nothing was renamed",
    );
    expect(refused("github", "Bad")).toBe(
      "Bad: a service's name is 1 to 32 characters of a-z, 0-9 and -, starting with a letter",
    );
    const full = {
      ...folder,
      folderNames: [
        ...folder.folderNames,
        ...Array.from({ length: 30 }, (_, i) => `s${String(i).padStart(2, "0")}.toml`),
      ],
    };
    expect(refused("github", "gh", full)).toBe(
      "apis/ holds more than 32 service files, and a new name can move one past the 32nd; " +
        "nothing was renamed",
    );
    expect(
      checkRename("github", "gh", { ...full, folderNames: full.folderNames.slice(0, -1) }),
    ).toEqual({ fromFile: "github.toml", toFile: "gh.toml" });
  });
});

describe("shownName", () => {
  test("controls, bidi and format characters are escaped; other names are as they are", () => {
    expect(shownName("github.toml")).toBe("github.toml");
    expect(shownName("My API.toml")).toBe("My API.toml");
    expect(shownName("evil\u202egnp.toml")).toBe("evil\\u202egnp.toml");
    expect(shownName("a\nb\u0000.toml")).toBe("a\\u000ab\\u0000.toml");
    expect(removeQuestion("x\u202ey", ["x\u202ey.toml"], false)).toBe(
      "remove apis/x\\u202ey.toml? it is moved aside y/N",
    );
    const [item] = apiItems([{ ...BROKEN, fileName: "b\u202e.toml", name: "b\u202e" }]);
    expect(item?.display).toBe("b\\u202e");
  });
});

// Behaviour 60, decision 53: the view of one service, one line each, with what a row has no
// room for: base and spec whole, where the token goes and when it was entered, the purpose, the
// operations under `only`, a pause and each agent the loop breaker paused, the last call, the
// file, and a file's error after what could still be read.
describe("the service's view", () => {
  /** A local time today, as the view's clock shows it. */
  const at = (h: number, m: number) => new Date(2026, 11, 1, h, m).getTime();
  const TODAY = "2026-12-01";
  const VIEW = {
    name: "github",
    state: "kept" as const,
    proposed: true,
    base: "https://api.github.com",
    spec: "https://raw.githubusercontent.com/github/rest-api-description/main/api.github.com.json",
    auth: "token" as const,
    tokenHeader: null,
    token: { entered: "2026-11-29", expires: "2027-02-27" },
    purpose: 'triage "my" issues',
    only: ["issues", "/repos/{owner}/{repo}/labels"],
    operations: { kept: 87, total: 1281, truncated: false },
    write: true,
    writeAllowance: true,
    pause: { until: at(14, 5), cause: "429" },
    loops: [{ agent: "claude-code", until: at(14, 6), rule: "the same read four times" }],
    lastCall: { at: at(14, 2), agent: "claude-code", method: "GET", status: "429" },
    file: "~/.config/vimma/apis/github.toml",
    description: null,
    error: null,
  };
  const lines = (v: Parameters<typeof serviceView>[0]) =>
    serviceView(v, TODAY).lines.map((l) => `${l.label} | ${l.text}${l.problem ? " !" : ""}`);

  // agent-apis decision 64: the purpose is the agent's words in the view of a proposed service
  // or an agent's try, and the user's in the view of a service they added or confirmed.
  test("the purpose line says whose words it holds", () => {
    const purpose = (v: Partial<Parameters<typeof serviceView>[0]>) =>
      lines({ ...VIEW, ...v }).find((l) => l.startsWith("purpose |"));
    expect(purpose({ proposed: false })).toBe('purpose | "triage \\"my\\" issues"');
    expect(purpose({ proposed: true })).toBe('purpose | the agent says "triage \\"my\\" issues"');
    const tried = { proposed: false, state: "tried" as const };
    expect(purpose({ ...tried, by: "agent claude-code" })).toBe(
      'purpose | the agent says "triage \\"my\\" issues"',
    );
    expect(purpose({ ...tried, by: "you (:api add)" })).toBe('purpose | "triage \\"my\\" issues"');
  });

  test("a kept service: every line, the token never, only its dates", () => {
    const view = serviceView(VIEW, TODAY);
    expect(view.title).toBe("API github");
    expect(lines(VIEW)).toEqual([
      "state | kept, proposed",
      "base | https://api.github.com",
      "spec | https://raw.githubusercontent.com/github/rest-api-description/main/api.github.com.json",
      "auth | token, sent as Authorization: Bearer",
      "token | entered 2026-11-29, expires 2027-02-27",
      'purpose | the agent says "triage \\"my\\" issues"',
      "only | 87 of 1,281 operations (issues, /repos/{owner}/{repo}/labels)",
      "write | on",
      "write_allowance | on: m on a write's question allows 10 more of its operation under a grant",
      "paused | until 14:05 (429)",
      "loop | claude-code paused until 14:06: the same read four times",
      "last call | 14:02 GET 429, by claude-code",
      "file | ~/.config/vimma/apis/github.toml",
    ]);
  });

  test("the operations added and gone since they were approved, by id, after only", () => {
    const view = lines({
      ...VIEW,
      seen: { added: ["issues/create-x", "issues/\u202eevil"], gone: ["issues/lock"] },
    });
    const at = view.findIndex((l) => l.startsWith("only |"));
    expect(view.slice(at + 1, at + 3)).toEqual([
      "added | 2 since you approved: issues/create-x, issues/\\u202eevil (:api confirm github)",
      "gone | 1 since you approved: issues/lock",
    ]);
    expect(lines({ ...VIEW, seen: { added: ["a"], gone: [] } })).toContain(
      "added | 1 since you approved: a (:api confirm github)",
    );
    // A description that adds hundreds: the first 20, then how many more.
    const many = Array.from({ length: 25 }, (_, i) => `op${i}`);
    expect(lines({ ...VIEW, seen: { added: many, gone: [] } })).toContain(
      `added | 25 since you approved: ${many.slice(0, 20).join(", ")} and 5 more (:api confirm github)`,
    );
    // Nothing added or gone, or no record: no line.
    for (const seen of [{ added: [], gone: [] }, null, undefined]) {
      const shown = lines({ ...VIEW, seen });
      expect(shown.some((l) => /^(added|gone) \|/.test(l))).toBe(false);
    }
  });

  // Behaviour 54: the operations its servers place elsewhere are counted on the only line too.
  test("the only line counts the operations left out for their servers", () => {
    const only = (v: Parameters<typeof serviceView>[0]) =>
      lines(v).find((l) => l.startsWith("only |"));
    expect(
      only({ ...VIEW, operations: { kept: 87, total: 1281, truncated: false, outside: 3 } }),
    ).toBe(
      "only | 87 of 1,281 operations (issues, /repos/{owner}/{repo}/labels), 3 left out: on " +
        "another server than base",
    );
    expect(
      only({ ...VIEW, only: [], operations: { kept: 9, total: 9, truncated: false, outside: 1 } }),
    ).toBe("only | none: every operation (9), 1 left out: on another server than base");
  });

  test("a service that is off says so on its state line", () => {
    expect(lines({ ...VIEW, off: true })[0]).toBe("state | kept, proposed, off");
    expect(lines({ ...VIEW, proposed: false, off: true })[0]).toBe("state | kept, off");
  });

  test("each state of the token, the header it goes in, and no purpose, only or pause", () => {
    const token = (t: Parameters<typeof serviceView>[0]["token"]) =>
      lines({ ...VIEW, token: t }).find((l) => l.startsWith("token |"));
    expect(token("none")).toBe("token | none");
    expect(token("missing")).toBe("token | not set (:api token github)");
    expect(token("unknown")).toBe("token | set, date not known");
    expect(token({ entered: "2026-11-29", expires: null })).toBe("token | entered 2026-11-29");
    expect(token({ entered: "2026-11-29", expires: "2026-11-30" })).toBe(
      "token | entered 2026-11-29, expired 2026-11-30 (:api token github)",
    );
    expect(token({ entered: "2026-11-29", expires: TODAY })).toBe(
      "token | entered 2026-11-29, expires 2026-12-01",
    );
    const plain = lines({
      ...VIEW,
      proposed: false,
      auth: "none",
      tokenHeader: null,
      token: "none",
      purpose: null,
      only: [],
      operations: { kept: 1281, total: 1281, truncated: false },
      write: false,
      writeAllowance: false,
      pause: null,
      loops: [],
      lastCall: null,
      description: "~/.config/vimma/apis/github.json",
    });
    expect(plain).toEqual([
      "state | kept",
      "base | https://api.github.com",
      "spec | https://raw.githubusercontent.com/github/rest-api-description/main/api.github.com.json",
      "auth | none",
      "token | none",
      "purpose | none",
      "only | none: every operation (1,281)",
      "write | off",
      "write_allowance | off",
      "last call | none since Vimma started",
      "file | ~/.config/vimma/apis/github.toml, github.json",
    ]);
    expect(lines({ ...VIEW, tokenHeader: "X-Api-Key" })).toContain(
      "auth | token, sent in the header X-Api-Key",
    );
  });

  test("the operations before an index, a cut description, and entries cut at 80 columns", () => {
    const only = (v: Partial<Parameters<typeof serviceView>[0]>) =>
      lines({ ...VIEW, ...v }).find((l) => l.startsWith("only |"));
    expect(only({ operations: null })).toBe(
      "only | issues, /repos/{owner}/{repo}/labels (not indexed yet)",
    );
    expect(only({ only: [], operations: null })).toBe(
      "only | none: every operation (not indexed yet)",
    );
    expect(only({ only: [], operations: { kept: 1000, total: 1000, truncated: true } })).toBe(
      "only | none: every operation (1,000, the description had more)",
    );
    expect(only({ only: ["pet"], operations: { kept: 1, total: 1, truncated: false } })).toBe(
      "only | 1 of 1 operation (pet)",
    );
    const long = Array.from({ length: 12 }, (_, i) => `/repos/{owner}/{repo}/part${i}`);
    const text = only({ only: long }) ?? "";
    const entries = text.slice(text.indexOf("(") + 1, -1);
    expect([...entries].length).toBe(80);
    expect(entries.endsWith("…")).toBe(true);
  });

  test("a last call of another day says its date", () => {
    const yesterday = new Date(2026, 10, 30, 9, 7).getTime();
    expect(
      lines({
        ...VIEW,
        lastCall: { at: yesterday, agent: "codex", method: "POST", status: "201" },
      }),
    ).toContain("last call | 2026-11-30 09:07 POST 201, by codex");
  });

  test("a tried service: who tried it, reads only, its token held, and no file", () => {
    const tried = lines({
      ...VIEW,
      name: "petstore",
      state: "tried",
      proposed: true,
      by: "agent claude-code",
      token: "held",
      write: false,
      pause: null,
      loops: [],
      file: "",
    });
    expect(tried[0]).toBe("state | tried, proposed · by agent claude-code");
    expect(tried).toContain("token | held until the try ends (:api keep petstore stores it)");
    expect(tried).toContain("write | off: a try reads only");
    expect(tried).toContain("file | none: a try has no file (:api keep petstore writes one)");
    expect(lines({ ...VIEW, state: "tried, ended", by: "you (:api add)", file: "" })[0]).toBe(
      "state | tried, ended, proposed · by you (:api add)",
    );
  });

  test("a file with an error: what could be read, then the error with its line", () => {
    const broken = lines({
      ...VIEW,
      name: "broken",
      state: "error",
      proposed: false,
      base: undefined,
      auth: "token",
      tokenHeader: undefined,
      token: null,
      purpose: undefined,
      only: undefined,
      operations: null,
      write: undefined,
      writeAllowance: undefined,
      pause: null,
      loops: [],
      lastCall: null,
      file: "~/.config/vimma/apis/broken.toml",
      error: "apis/broken.toml:2: base: base must start with https:// (in lower case)",
    });
    expect(broken).toEqual([
      "state | error, not in force",
      "base | not read",
      "spec | https://raw.githubusercontent.com/github/rest-api-description/main/api.github.com.json",
      "auth | token, header not read",
      "token | not read",
      "purpose | not read",
      "only | not read",
      "write | not read",
      "write_allowance | not read",
      "last call | none since Vimma started",
      "file | ~/.config/vimma/apis/broken.toml",
      "error | apis/broken.toml:2: base: base must start with https:// (in lower case) !",
    ]);
  });

  // Behaviour 65: the index in force stays; the view says since when and why, after spec.
  test("a description a refresh could not have: since when, and why", () => {
    const shown = lines({
      ...VIEW,
      unreachable: { since: at(14, 1), reason: "the description's server answered 503" },
    });
    expect(shown.slice(2, 4)).toEqual([
      "spec | https://raw.githubusercontent.com/github/rest-api-description/main/api.github.com.json",
      "description | unreachable since 14:01 (the description's server answered 503) !",
    ]);
    expect(lines({ ...VIEW, unreachable: null })).not.toContain(
      expect.stringMatching(/^description/),
    );
  });

  test("names, agents, files and errors are shown escaped", () => {
    const shown = lines({
      ...VIEW,
      loops: [{ agent: "evil\u202Eedoc", until: at(14, 6), rule: "five failures in a row" }],
      lastCall: { at: at(14, 2), agent: "a\nb", method: "GET", status: "200" },
      error: "apis/x.toml:1: \u202E",
    });
    expect(shown).toContain("loop | evil\\u202eedoc paused until 14:06: five failures in a row");
    expect(shown).toContain("last call | 14:02 GET 200, by a\\u000ab");
    expect(shown.at(-1)).toBe("error | apis/x.toml:1: \\u202e !");
    // An agent named like one of the view's words is never a label of its own.
    const named = lines({
      ...VIEW,
      loops: [{ agent: "write", until: at(14, 6), rule: "five failures in a row" }],
      lastCall: { at: at(14, 2), agent: "x POST 201", method: "GET", status: "500" },
    });
    expect(named).toContain("loop | write paused until 14:06: five failures in a row");
    expect(named.filter((l) => l.startsWith("write | "))).toEqual(["write | on"]);
    expect(named).toContain("last call | 14:02 GET 500, by x POST 201");
  });
});

// Behaviour 63 (Delivery 10): a 401 to a request that carried the token marks the service, on
// its row and in its view, with the time; never the token.
describe("a refused token", () => {
  const at = (h: number, m: number) => new Date(2026, 11, 1, h, m).getTime();
  const TODAY = "2026-12-01";

  test("its row says refused and when, in place of the token's dates, with the command", () => {
    const row = (more: object) =>
      apiItems([{ ...KEPT, expires: "2027-02-27", ...more }], TODAY)[0]?.detail ?? "";
    expect(row({ refused: at(14, 2) })).toContain(" · token refused 14:02 (:api token github) · ");
    expect(row({ refused: at(14, 2) })).not.toContain("2027-02-27");
    // A refusal of another day says its date.
    expect(row({ refused: new Date(2026, 10, 30, 9, 7).getTime() })).toContain(
      " · token refused 2026-11-30 09:07 (:api token github) · ",
    );
    expect(row({ refused: null })).toContain(" · token set, expires 2027-02-27 · ");
  });

  test("a try's row says its held token was refused", () => {
    const [item] = apiItems(
      [
        {
          ...KEPT,
          fileName: "",
          file: "",
          name: "pets",
          state: "tried" as const,
          by: "you (:api add)",
          refused: at(9, 30),
        },
      ],
      TODAY,
    );
    expect(item?.detail).toContain("reads only, token refused 09:30 (:api token pets)");
  });

  test("the view says refused and when, then the token's dates, and the command once", () => {
    const VIEW = {
      name: "github",
      state: "kept" as const,
      proposed: false,
      base: "https://api.github.com",
      spec: "https://example.com/api.json",
      auth: "token" as const,
      tokenHeader: null,
      token: { entered: "2026-11-29", expires: "2027-02-27" },
      purpose: null,
      only: [],
      operations: null,
      write: false,
      pause: null,
      loops: [],
      lastCall: null,
      file: "~/.config/vimma/apis/github.toml",
      description: null,
      error: null,
    };
    const token = (v: Partial<Parameters<typeof serviceView>[0]>) =>
      serviceView({ ...VIEW, ...v }, TODAY).lines.find((l) => l.label === "token");
    expect(token({ refused: at(14, 2) })).toEqual({
      label: "token",
      text: "refused 14:02, entered 2026-11-29, expires 2027-02-27 (:api token github)",
      problem: true,
    });
    expect(
      token({ refused: at(14, 2), token: { entered: "2026-11-29", expires: "2026-11-30" } })?.text,
    ).toBe("refused 14:02, entered 2026-11-29, expired 2026-11-30 (:api token github)");
    expect(token({ refused: at(14, 2), token: "unknown" })?.text).toBe(
      "refused 14:02, date not known (:api token github)",
    );
    // Without a refusal the line is as before, not in the error colour.
    expect(token({ refused: null })).toEqual({
      label: "token",
      text: "entered 2026-11-29, expires 2027-02-27",
    });
  });
});

// Behaviour 64 (Delivery 10): a stored token that no service uses is listed after the services,
// read from the record beside the token and the logins' names, never from the token.
describe("tokens without a service", () => {
  const records = new Map([
    ["old", { origin: "https://api.old.example", entered: "2026-10-02" }],
    ["github", { origin: "https://api.github.com", entered: "2026-11-29" }],
    ["moved", { origin: "https://api.before.example", entered: "2026-11-01" }],
    ["pets", { origin: "https://pets.example", entered: "2026-11-20" }],
    ["broken", { origin: "https://broken.example", entered: "2026-11-21" }],
    ["gone", { origin: "https://gone.example", entered: "2026-11-22" }],
  ]);
  const services = new Map([
    ["github", "https://api.github.com"],
    ["moved", "https://api.after.example"],
  ]);
  const files = new Set(["github", "moved", "broken", "legacy-kept"]);
  const tries = new Set(["pets"]);
  const logins = new Set(["old", "github", "moved", "pets", "broken", "legacy", "legacy-kept"]);

  test("no file and no try, or a token bound to another origin than base names now", () => {
    const found = unusedTokens({ records, logins, services, files, tries });
    expect(found.unused).toEqual([
      // Stored before Vimma kept its record: listed only when no file has its name.
      { name: "legacy", origin: null, entered: null, now: null },
      {
        name: "moved",
        origin: "https://api.before.example",
        entered: "2026-11-01",
        now: "https://api.after.example",
      },
      { name: "old", origin: "https://api.old.example", entered: "2026-10-02", now: null },
    ]);
    // A record whose login is gone names no token: it goes.
    expect(found.gone).toEqual(["gone"]);
  });

  test("the logins' names may come with a stamp of each login", () => {
    const stamped = new Map([...logins].map((n) => [n, `guid-${n}:1`]));
    expect(unusedTokens({ records, logins: stamped, services, files, tries })).toEqual(
      unusedTokens({ records, logins, services, files, tries }),
    );
  });

  test("with login storage locked, only the records are read and none is said gone", () => {
    const found = unusedTokens({ records, logins: null, services, files, tries });
    expect(found.unused.map((t) => t.name)).toEqual(["gone", "moved", "old"]);
    expect(found.gone).toEqual([]);
  });

  test("their rows come after the services, under their own heading, never with a token", () => {
    const { unused } = unusedTokens({ records, logins, services, files, tries });
    const items = [...apiItems([KEPT]), ...tokenItems(unused)];
    expect(items.map((i) => [i.display, i.state, sectionOf(i)])).toEqual([
      ["github", "kept", ""],
      ["legacy", "token", "tokens"],
      ["moved", "token", "tokens"],
      ["old", "token", "tokens"],
    ]);
    expect(items.slice(1).map((i) => [i.apiId, i.detail])).toEqual([
      [
        "token:/legacy",
        "origin not known (stored before Vimma kept its date) · no service file · d forgets it",
      ],
      [
        "token:/moved",
        "bound to https://api.before.example · entered 2026-11-01 · its base is on https://api.after.example now · d forgets it",
      ],
      [
        "token:/old",
        "bound to https://api.old.example · entered 2026-10-02 · no service file · d forgets it",
      ],
    ]);
    // d on such a row is the list's d, with the row's id.
    const state = pickerKey(openPicker(items, { activeId: null }), "j").state;
    expect(pickerKey(state, "d").effect).toEqual({ type: "api", key: "d", id: "token:/legacy" });
  });

  test("the question names the token's name, origin and date, and that it cannot be restored", () => {
    expect(
      forgetTokenQuestion({
        name: "old",
        origin: "https://api.old.example",
        entered: "2026-10-02",
        now: null,
      }),
    ).toBe(
      "forget the token stored under old (bound to https://api.old.example, entered 2026-10-02)? a forgotten token cannot be restored y/N",
    );
    expect(forgetTokenQuestion({ name: "legacy", origin: null, entered: null, now: null })).toBe(
      "forget the token stored under legacy (origin not known)? a forgotten token cannot be restored y/N",
    );
  });
});

// Behaviour 67, decision 58: about:vimma and `:bug`'s report count the services, and name none.
describe("the counts of about:vimma's APIs section", () => {
  const tried = { ...PROPOSED, fileName: "", file: "", name: "pets", state: "tried" as const };
  const until = new Date(2026, 11, 1, 14, 5).getTime();

  test("kept, tried and off apart, files with an error, and paused services", () => {
    const counts = apiCounts([
      KEPT,
      PROPOSED,
      { ...KEPT, name: "quiet", off: true },
      BROKEN,
      tried,
      { ...tried, name: "old", state: "tried, ended" as const },
      { ...KEPT, name: "busy", paused: { until, cause: "429" } },
    ]);
    expect(counts).toEqual({ kept: 3, tried: 1, off: 1, errors: 1, paused: 1 });
    expect(apiCountsText(counts)).toBe("3 kept, 1 tried, 1 off, 1 file with an error, 1 paused");
    expect(apiCountsText(apiCounts([BROKEN, BROKEN]))).toBe(
      "0 kept, 0 tried, 0 off, 2 files with an error, 0 paused",
    );
  });

  test("hold no name, address, purpose, path or file error", () => {
    const text = apiCountsText(
      apiCounts([{ ...KEPT, purpose: "triage my issues" }, BROKEN, tried]),
    );
    for (const secret of ["github", "pets", "broken", "https://", "triage", "~/", "base must"]) {
      expect(text).not.toContain(secret);
    }
  });
});

// docs/specs/recorded-apis.md behaviour 14: a stopped recording's seen list is listed as
// `recorded, not kept`, and its view shows every seen operation with its id, method, host, path
// template, read or write and the number of times it was seen; a kept recorded service shows
// its site, its description file, whose sign-in its calls use, and its seen operations, those
// outside `only` marked (behaviour 18).
describe("a recorded service and a seen list in :api (recorded-apis behaviour 14)", () => {
  const OPS = [
    {
      id: "get-api-basket",
      method: "GET",
      host: "example.com",
      path: "/api/basket",
      read: true,
      seen: 3,
      approved: true,
    },
    {
      id: "post-api-basket-items",
      method: "POST",
      host: "example.com",
      path: "/api/basket/items",
      read: false,
      seen: 2,
      approved: false,
    },
  ];
  const SEEN_ROW = {
    fileName: "",
    name: "shop",
    file: "",
    description: null,
    state: "recorded, not kept" as const,
    error: null,
    base: "https://example.com",
    auth: "none",
    token: false,
    write: false,
    operations: "9 operations seen",
    recorded: { site: "example.com", day: "2026-12-04", excluded: 2 },
  };

  test("a seen list's row: its site, the count, what was left out and what to do", () => {
    const [item] = apiItems([SEEN_ROW]);
    expect(item).toMatchObject({
      apiId: "seen:shop",
      display: "shop",
      state: "recorded, not kept",
      // recorded-apis decision 71: the next step first, where a row cut at the right shows it.
      detail:
        "p picks the operations to keep, or an agent proposes them · 9 operations seen · " +
        "example.com · recorded 2026-12-04 · 2 requests not recorded (order or payment)",
    });
    const [none] = apiItems([{ ...SEEN_ROW, recorded: { ...SEEN_ROW.recorded, excluded: 0 } }]);
    expect(none?.detail).not.toContain("not recorded");
    const [noise] = apiItems([
      { ...SEEN_ROW, recorded: { ...SEEN_ROW.recorded, excluded: 0, telemetry: 4 } },
    ]);
    expect(noise?.detail).toContain(
      "9 operations seen · example.com · recorded 2026-12-04 · 4 requests not recorded (telemetry)",
    );
    expect(apiCounts([SEEN_ROW])).toEqual({ kept: 0, tried: 0, off: 0, errors: 0, paused: 0 });
  });

  test("a kept recorded row names its site and both files, never base or a token", () => {
    const [item] = apiItems([
      {
        ...KEPT,
        fileName: "shop.toml",
        name: "shop",
        file: "~/.config/vimma/apis/shop.toml",
        description: "~/.config/vimma/apis/shop.recorded.json",
        base: "https://example.com",
        auth: "none",
        token: false,
        write: true,
        operations: "3 of 9 operations",
        recorded: { site: "example.com", day: "2026-12-04", excluded: 0 },
      },
    ]);
    expect(item?.detail).toBe(
      "example.com (recorded 2026-12-04) · write on · 3 of 9 operations · " +
        "~/.config/vimma/apis/shop.toml, shop.recorded.json",
    );
  });

  // recorded-apis behaviours 29 and 31: a kept recorded service with stale operations says so
  // with their count, and a description 30 days old or more says its age and the remedy.
  test("a kept recorded row says stale with a count, and an old description's age", () => {
    const [item] = apiItems([
      {
        ...KEPT,
        fileName: "shop.toml",
        name: "shop",
        file: "~/.config/vimma/apis/shop.toml",
        description: "~/.config/vimma/apis/shop.recorded.json",
        base: "https://example.com",
        auth: "none",
        token: false,
        write: false,
        operations: "3 of 9 operations",
        recorded: {
          site: "example.com",
          day: "2026-10-31",
          excluded: 0,
          stale: 2,
          age: "recorded 34 days ago; record it again with :api record shop",
        },
      },
    ]);
    expect(item?.detail).toBe(
      "example.com (recorded 2026-10-31) · stale (2 operations) · recorded 34 days ago; record " +
        "it again with :api record shop · write off · 3 of 9 operations · " +
        "~/.config/vimma/apis/shop.toml, shop.recorded.json",
    );
  });

  test("a kept recorded view says stale and the age on their own lines, as problems", () => {
    const view = serviceView(
      {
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
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-10-31",
          excluded: 0,
          signIn: null,
          stale: 1,
          age: "recorded 34 days ago; record it again with :api record shop",
          operations: [],
        },
      },
      "2026-12-04",
    );
    expect(view.lines.slice(1, 5)).toEqual([
      { label: "site", text: "example.com" },
      { label: "recorded", text: "2026-10-31 · 0 operations seen" },
      {
        label: "stale",
        text: "stale (1 operation): record it again with :api record shop",
        problem: true,
      },
      {
        label: "age",
        text: "recorded 34 days ago; record it again with :api record shop",
        problem: true,
      },
    ]);
  });

  test("a seen list's view: every seen operation, and no file", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "recorded, not kept",
        proposed: false,
        base: "https://example.com",
        spec: undefined,
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: undefined,
        only: undefined,
        operations: null,
        write: false,
        pause: null,
        loops: [],
        lastCall: null,
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-04",
          excluded: 2,
          telemetry: 1,
          signIn: null,
          operations: OPS.map((o, i) => ({
            ...o,
            approved: true,
            // Behaviour 56: a kept media type is shown in its operation's row.
            ...(i === 0 ? { accept: "application/x.shop+json;version=2" } : {}),
            ...(i === 1 ? { contentType: "application/vnd.shop+json" } : {}),
          })),
          // Behaviours 58 and 59: the kept values, one that no operation takes marked, and
          // the count of those past the caps.
          values: [
            { name: "storeId", value: "K204", used: true },
            { name: "X-Odd‮", value: "1", used: false },
            // Decision 51: a search's words in a file's [defaults] are never sent.
            { name: "q", value: "oat", used: true, search: true },
            // Decision 61: a value kept with the operations that sent it names them.
            { name: "lang", value: "fi_FI", used: true, ops: ["get-api-basket"] },
          ],
          more: 2,
        },
      },
      "2026-12-04",
    );
    expect(view.lines.map((l) => `${l.label} | ${l.text}`)).toEqual([
      "state | recorded, not kept",
      "site | example.com",
      "recorded | 2026-12-04 · 2 operations seen · 2 requests not recorded (order or payment) · " +
        "1 request not recorded (telemetry)",
      // Behaviour 14: a row leads with what a person can check against the address bar, its
      // method and path; the id the agent names it by comes last.
      "operation | GET /api/basket · read · seen 3 times · sends Accept " +
        "application/x.shop+json;version=2 · id get-api-basket",
      "operation | POST /api/basket/items · write · seen 2 times · sends Content-Type " +
        "application/vnd.shop+json · id post-api-basket-items",
      "value | storeId K204",
      'value | "X-Odd\\u202e" 1 · no operation takes it',
      "value | q oat · never sent: a search's words are the agent's",
      "value | lang fi_FI · with GET /api/basket",
      "values | 2 more values not kept",
      "file | none: p picks the operations to keep here, or an agent proposes them " +
        "(:api remove shop forgets the list)",
    ]);
  });

  // Behaviour 69: what the recording did not cover, under the counts, with the hosts it names.
  test("a seen list's view says what the recording did not cover", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "recorded, not kept",
        proposed: false,
        base: "https://example.com",
        spec: undefined,
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: undefined,
        only: undefined,
        operations: null,
        write: false,
        pause: null,
        loops: [],
        lastCall: null,
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-05",
          excluded: 0,
          notCovered: {
            pageData: 7,
            hosts: { "a81f-dsn.search.example": 9, "cdn.other.example": 1 },
            elsewhere: 3,
          },
          signIn: null,
          operations: [],
        },
      },
      "2026-12-05",
    );
    expect(view.lines.slice(1, 4)).toEqual([
      { label: "site", text: "example.com" },
      { label: "recorded", text: "2026-12-05 · 0 operations seen" },
      {
        label: "not covered",
        text:
          "7 replies were page data, not JSON · 9 requests went to a81f-dsn.search.example, " +
          "1 to cdn.other.example and 3 elsewhere, which a recording does not cover",
      },
    ]);
  });

  test("a kept recorded service's view: site, description, sign-in and its seen operations", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "kept",
        proposed: false,
        base: "https://example.com",
        spec: "shop.recorded.json",
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: "weekly groceries",
        only: ["get-api-basket"],
        operations: { kept: 1, total: 2, truncated: false },
        write: false,
        writeAllowance: true,
        pause: null,
        loops: [],
        lastCall: null,
        file: "~/.config/vimma/apis/shop.toml",
        description: "~/.config/vimma/apis/shop.recorded.json",
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-04",
          excluded: 0,
          signIn: null,
          operations: OPS,
        },
      },
      "2026-12-04",
    );
    const text = view.lines.map((l) => `${l.label} | ${l.text}`);
    expect(text.slice(0, 4)).toEqual([
      "state | kept",
      "site | example.com",
      "recorded | 2026-12-04 · 2 operations seen",
      "sign-in | each conversation's own; an MCP agent's calls use the agent workspace's",
    ]);
    expect(text).not.toContainEqual(expect.stringMatching(/^(base|spec|auth|token) \|/));
    expect(text).toContain(
      "operation | POST /api/basket/items · write · seen 2 times · not kept · id " +
        "post-api-basket-items",
    );
    // recorded-apis decision 63: p in a kept recorded service's view opens its picker.
    expect(view.pick).toBe(true);
    expect(view.kept).toBe(true);
    expect(text).toContain(
      "write_allowance | on: m on a write's question allows 50 more of its operation under a grant",
    );
    const shared = serviceView(
      {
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
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-04",
          excluded: 0,
          signIn: true,
          operations: [],
        },
      },
      "2026-12-04",
    );
    expect(shared.lines.find((l) => l.label === "sign-in")?.text).toBe(
      "the agent workspace's, for every conversation",
    );
  });

  test("an id a page made is escaped in the view", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "recorded, not kept",
        proposed: false,
        base: "https://example.com",
        spec: undefined,
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: undefined,
        only: undefined,
        operations: null,
        write: false,
        pause: null,
        loops: [],
        lastCall: null,
        file: "",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-04",
          excluded: 0,
          signIn: null,
          operations: [{ ...OPS[0], path: "/api/‮basket" } as (typeof OPS)[number]],
        },
      },
      "2026-12-04",
    );
    expect(view.lines.map((l) => l.text).join("\n")).toContain("/api/\\u202ebasket");
  });

  test("a seen list's row keys: only y and l apply", () => {
    const row = {
      fileName: "",
      name: "shop",
      state: "recorded, not kept" as const,
      write: false,
      path: null,
      file: "",
    };
    for (const key of ["t", "w", "c", "r", "o", "shift+y"]) {
      expect(apiRowKey(key, row), key).toEqual({
        refuse:
          "shop: a seen list has no file; p picks the operations to keep, or an agent " +
          "proposes them, and :api remove shop forgets the list",
      });
    }
    expect(apiRowKey("y", row)).toEqual({ copy: "shop", said: "copied the name shop" });
    expect(apiRowKey("l", row)).toEqual({ log: "shop" });
  });

  test(":api confirm's question on a recorded file names its site and its operations", () => {
    expect(
      confirmQuestion({
        name: "shop",
        base: "https://example.com",
        spec: "shop.recorded.json",
        purpose: "weekly groceries",
        operations: "2 of 9 operations",
        recorded: {
          site: "example.com",
          reads: ["get-api-basket"],
          writes: ["post-api-basket-items"],
          routes: [
            ["get-api-basket", "GET", "/api/basket", ""],
            ["post-api-basket-items", "POST", "/api/basket/items", ""],
          ],
        },
      }),
    ).toBe(
      'confirm API shop on example.com for "weekly groceries"? 2 of 9 operations · ' +
        "1 read (GET /api/basket) · 1 change, asked each time (POST /api/basket/items) · " +
        "y removes proposed = true from apis/shop.toml y/N",
    );
  });

  // recorded-apis decision 71: the purpose is the agent's words, so a quote look-alike or a bidi
  // control in it is escaped; an id the description no longer holds is named by its id.
  test(":api confirm's recorded question escapes the purpose and names an unknown id", () => {
    expect(
      confirmQuestion({
        name: "shop",
        base: "https://example.com",
        spec: "shop.recorded.json",
        purpose: "basket\u201d? y \u202e",
        operations: null,
        recorded: {
          site: "example.com",
          reads: ["get-api-basket", "get-gone"],
          writes: [],
          routes: [["get-api-basket", "GET", "/api/basket", ""]],
        },
      }),
    ).toBe(
      'confirm API shop on example.com for "basket\\u201d? y \\u202e"? not indexed yet · ' +
        "2 reads (GET /api/basket, get-gone) · " +
        "y removes proposed = true from apis/shop.toml y/N",
    );
  });

  // recorded-apis decision 71: the only line names a recorded service's operations by method and
  // path, as each operation line under it does; the ids stay on those lines.
  test("a kept recorded view's only line names its operations by method and path", () => {
    const view = serviceView(
      {
        name: "shop",
        state: "kept",
        proposed: false,
        base: "https://example.com",
        spec: "shop.recorded.json",
        auth: "none",
        tokenHeader: null,
        token: "none",
        purpose: null,
        only: ["get-api-basket", "post-api-basket-items"],
        operations: { kept: 2, total: 2, truncated: false },
        write: true,
        pause: null,
        loops: [],
        lastCall: null,
        file: "~/.config/vimma/apis/shop.toml",
        description: null,
        error: null,
        recorded: {
          site: "example.com",
          day: "2026-12-04",
          excluded: 0,
          signIn: null,
          operations: OPS,
        },
      },
      "2026-12-04",
    );
    expect(view.lines.find((l) => l.label === "only")?.text).toBe(
      "2 of 2 operations (GET /api/basket, POST /api/basket/items)",
    );
  });
});

// recorded-apis decision 71: the hint names only the keys that act where the user is, on the
// selected row of the list or in a service's view; the keys that do not apply still say why.
describe("the hint of :api's list and view names only the keys that act", () => {
  const NAV = " · j/k move · / search · Esc close";
  const BACK = " · j/k scroll · Esc or q back to the list";
  const RECORDED = { site: "example.com", day: "2026-12-04", excluded: 0 };
  const hint = (row: object) => apiItems([{ ...KEPT, ...row } as typeof KEPT])[0]?.hint;

  test("a kept service with a token, a proposed one and one with operations to confirm", () => {
    expect(hint({})).toBe(
      "Enter view · t token · w turn writes on · r refresh · l log · o file · y name · Y path · " +
        "d remove" +
        NAV,
    );
    expect(hint({ state: "proposed", write: true })).toBe(
      "Enter view · t token · w turn writes off · c confirm · r refresh · l log · o file · " +
        "y name · Y path · d remove" +
        NAV,
    );
    expect(hint({ unseen: 2 })).toContain("w turn writes on · c confirm · r refresh");
    // A proposal's writes are turned on only after c (agent-apis behaviour 43), and c marks
    // operations gone since the approval too.
    expect(hint({ state: "proposed" })).toContain("Enter view · t token · c confirm · r refresh");
    expect(hint({ confirmable: true })).toContain("w turn writes on · c confirm · r refresh");
    // An off service is not refreshed (agent-apis behaviour 58).
    expect(hint({ off: true })).toContain("w turn writes on · l log");
  });

  test("p on the row opens the picker of a seen list and of a kept recorded service only", () => {
    const pick = (row: object) => apiItems([{ ...KEPT, ...row } as typeof KEPT])[0]?.pick;
    expect(pick({ state: "recorded, not kept", recorded: RECORDED })).toBe(true);
    expect(pick({ recorded: RECORDED })).toBe(true);
    expect(pick({})).toBeUndefined();
    expect(pick({ state: "tried", recorded: RECORDED })).toBeUndefined();
  });

  test("a kept recorded service: p picks, and no token, refresh or confirm", () => {
    expect(hint({ recorded: RECORDED, write: true })).toBe(
      "Enter view · p pick operations · w turn writes off · l log · o file · y name · Y path · " +
        "d remove" +
        NAV,
    );
    expect(hint({ recorded: RECORDED, state: "proposed" })).toContain(
      "Enter view · p pick operations · c confirm · l log",
    );
  });

  test("a seen list, a try, a file with an error and a token without a service", () => {
    expect(hint({ state: "recorded, not kept", recorded: RECORDED })).toBe(
      "Enter view · p pick operations · l log · y name · d forget" + NAV,
    );
    // Only a running try of :api add takes a token (behaviour 45).
    const ADD = { state: "tried", auth: "token", by: "you (:api add)" };
    expect(hint(ADD)).toBe("Enter view · t token · l log · y name" + NAV);
    expect(hint({ ...ADD, by: "agent claude-code" })).toBe("Enter view · l log · y name" + NAV);
    expect(hint({ ...ADD, state: "tried, ended" })).toBe("Enter view · l log · y name" + NAV);
    expect(hint({ state: "tried, ended", auth: "none" })).toBe("Enter view · l log · y name" + NAV);
    expect(hint({ state: "tried", recorded: RECORDED })).toBe("Enter view · l log · y name" + NAV);
    expect(hint({ state: "error", error: "line 2: bad" })).toBe(
      "Enter view · l log · o file · y name · Y path · d remove" + NAV,
    );
    expect(hint({ state: "error", name: "My API", fileName: "My API.toml" })).toBe(
      "Enter view · l log · o file · d remove" + NAV,
    );
    const [token] = tokenItems([{ name: "gh", origin: null, entered: null, now: null }]);
    expect(token?.hint).toBe("d forget" + NAV);
  });

  test("a view names the same keys but Enter and d, then how to scroll and go back", () => {
    const base = {
      name: "gh",
      state: "kept" as const,
      proposed: true,
      base: "https://api.example.com",
      spec: "https://api.example.com/openapi.json",
      auth: "token" as const,
      tokenHeader: null,
      token: "missing" as const,
      purpose: null,
      only: [],
      operations: null,
      write: false,
      pause: null,
      loops: [],
      lastCall: null,
      file: "~/.config/vimma/apis/gh.toml",
      description: null,
      error: null,
    };
    expect(serviceView(base, "2026-12-04").hint).toBe(
      "t token · c confirm · r refresh · l log · o file · y name · Y path" + BACK,
    );
    const recorded = {
      ...base,
      proposed: false,
      write: true,
      recorded: { ...RECORDED, signIn: null, operations: [] },
    };
    expect(serviceView(recorded, "2026-12-04").hint).toBe(
      "p pick operations · w turn writes off · l log · o file · y name · Y path" + BACK,
    );
    expect(serviceView({ ...recorded, state: "recorded, not kept" }, "2026-12-04").hint).toBe(
      "p pick operations · l log · y name" + BACK,
    );
  });
});
