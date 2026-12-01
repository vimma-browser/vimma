// `:api` and `:api list` (docs/specs/agent-apis.md behaviours 68 and 69, decision 60): one row a
// service file, by name, with its state, file, base, auth and token state, write and operations,
// and a file with an error listed with that error; `d` on a row is the one key that acts.
import { describe, expect, test } from "vitest";
import {
  API_LIST_KEYS,
  addQuestion,
  apiItems,
  removeQuestion,
  shownName,
} from "../src/api/api-list.mjs";
import { pickerKey, openPicker } from "../src/ui/picker.mjs";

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
  });
});

describe("apiItems", () => {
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

  test("a token service without its token says how to enter it", () => {
    const [item] = apiItems([{ ...KEPT, token: false }]);
    expect(item?.detail).toContain("token not set (:api token github)");
  });
});

describe("a token's expiry date on its row (behaviour 75)", () => {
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
  test("d on a row removes it; j/k move, / searches, Esc and q close", () => {
    expect(API_LIST_KEYS).toEqual(["d"]);
    let state = openPicker(apiItems([KEPT, PROPOSED]), { activeId: null });
    expect(pickerKey(state, "d").effect).toEqual({ type: "api", key: "d", id: "github.toml" });
    state = pickerKey(state, "j").state;
    expect(pickerKey(state, "d").effect).toEqual({ type: "api", key: "d", id: "petstore.toml" });
    // Letters other than the list's keys do nothing on a row; Enter neither selects nor closes.
    for (const key of ["o", "t", "x", "enter"])
      expect(pickerKey(state, key).effect, key).toBeNull();
    expect(pickerKey(state, "q").effect).toEqual({ type: "close" });
    // While searching, d types into the query.
    const searching = pickerKey(state, "/").state;
    const typed = pickerKey(searching, "d");
    expect(typed.effect).toBeNull();
    expect(typed.state.query).toBe("d");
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
