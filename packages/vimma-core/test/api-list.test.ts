// `:api` and `:api list` (docs/specs/agent-apis.md behaviours 68 and 69, decision 60): one row a
// service file, by name, with its state, file, base, auth and token state, write and operations,
// and a file with an error listed with that error; `d` on a row is the one key that acts.
import { describe, expect, test } from "vitest";
import {
  API_LIST_KEYS,
  addQuestion,
  apiItems,
  checkRename,
  confirmQuestion,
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
        'https://pets.example/openapi.json · for "list the \\"sold\\" pets" · 19 operations · ' +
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
      by: "claude-code",
      base: "https://pets.example/v1",
    };
    const [tried] = apiItems([{ ...tried0, purpose: "list the pets" }]);
    expect(tried?.detail).toMatch(
      /^https:\/\/pets\.example\/v1 · for \u2068"list the pets"\u2069 · by /,
    );
    expect(apiItems([{ ...KEPT, purpose: null }])[0]?.detail).not.toContain(" for ");
  });

  test("a token service without its token says how to enter it", () => {
    const [item] = apiItems([{ ...KEPT, token: false }]);
    expect(item?.detail).toContain("token not set (:api token github)");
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
// Behaviour 75: what `:api rename` refuses before anything moves. Every refusal says that nothing
// was renamed or what to run instead; a valid rename names the two files.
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
