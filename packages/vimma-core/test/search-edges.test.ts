// `[search]` at its edges (spec search-engines): what planSearch records as an engine's own alias,
// validation messages and orders, and what the setup page and `:open @` read from the state.
import { describe, expect, test } from "vitest";
import {
  configuredEngine,
  parseSearchState,
  planSearch,
  resolveSearch,
  searchCompletions,
  validateSearch,
} from "../src/config/search.mjs";

import type { InstalledEngine, ResolvedSearch, SearchState } from "../src/config/search.mjs";

const engine = (
  over: Partial<InstalledEngine> & { id: string; name: string },
): InstalledEngine => ({
  alias: "",
  aliases: [],
  hidden: false,
  ...over,
});
const GOOGLE = engine({ id: "google", name: "Google" });
const WIKI = engine({ id: "wiki", name: "Wikipedia (en)" });
const DDG = engine({ id: "ddg", name: "DuckDuckGo" });

const aliasesTo = (pairs: Record<string, string>) =>
  resolveSearch({ aliases: pairs }) as ResolvedSearch;

describe("planSearch: the alias an engine had before Vimma's (decision 4: put back when the line goes)", () => {
  test("renaming an engine's alias in the file keeps the user's own alias as the one replaced", () => {
    // Wikipedia had the user's "@wp"; the file gave it @v, then renamed the line to w.
    const previous: SearchState = {
      created: [],
      aliased: [{ alias: "v", id: "wiki", replaced: "@wp" }],
      default: null,
    };
    const wiki = { ...WIKI, alias: "@v", aliases: ["@v"] };
    const plan = planSearch(previous, aliasesTo({ w: "Wikipedia (en)" }), {
      engines: [GOOGLE, wiki],
      defaultId: "google",
    });
    expect(plan.steps.at(-1)).toEqual({ op: "set-alias", id: "wiki", alias: "@w" });
    expect(plan.state?.aliased).toEqual([{ alias: "w", id: "wiki", replaced: "@wp" }]);
    // The line removed next: Wikipedia gets "@wp" back, not Vimma's old @v.
    const after = planSearch(plan.state, aliasesTo({}), {
      engines: [GOOGLE, { ...WIKI, alias: "@w", aliases: ["@w"] }],
      defaultId: "google",
    });
    expect(after.steps).toEqual([{ op: "set-alias", id: "wiki", alias: "@wp" }]);
  });

  test("an alias the user set in Settings since is the one replaced, not the older one", () => {
    const previous: SearchState = {
      created: [],
      aliased: [{ alias: "w", id: "wiki", replaced: "@wp" }],
      default: null,
    };
    const plan = planSearch(previous, aliasesTo({ w: "Wikipedia (en)" }), {
      engines: [GOOGLE, { ...WIKI, alias: "@mine", aliases: ["@mine"] }],
      defaultId: "google",
    });
    expect(plan.steps).toEqual([{ op: "set-alias", id: "wiki", alias: "@w" }]);
    expect(plan.state?.aliased).toEqual([{ alias: "w", id: "wiki", replaced: "@mine" }]);
  });

  test("an alias moved to another engine records that engine's own alias, not the first's", () => {
    const previous: SearchState = {
      created: [],
      aliased: [{ alias: "w", id: "ddg", replaced: "@duck" }],
      default: null,
    };
    const plan = planSearch(previous, aliasesTo({ w: "Wikipedia (en)" }), {
      engines: [GOOGLE, { ...DDG, alias: "@w", aliases: ["@w"] }, { ...WIKI, alias: "@wp" }],
      defaultId: "google",
    });
    expect(plan.problems).toEqual([]);
    expect(plan.state?.aliased).toEqual([{ alias: "w", id: "wiki", replaced: "@wp" }]);
  });
});

describe("planSearch: aliases on installed engines", () => {
  test("an engine that carries Vimma's alias in one record is not the holder, whatever the others", () => {
    // Vimma gave Wikipedia @w and DuckDuckGo @x; the file now gives @w to Google.
    const previous: SearchState = {
      created: [],
      aliased: [
        { alias: "w", id: "wiki", replaced: "" },
        { alias: "x", id: "ddg", replaced: "" },
      ],
      default: null,
    };
    const plan = planSearch(previous, aliasesTo({ w: "Google", x: "DuckDuckGo" }), {
      engines: [
        GOOGLE,
        { ...WIKI, alias: "@w", aliases: ["@w"] },
        { ...DDG, alias: "@x", aliases: ["@x"] },
      ],
      defaultId: "google",
    });
    expect(plan.problems).toEqual([]);
    expect(plan.steps).toEqual([
      { op: "set-alias", id: "wiki", alias: "" },
      { op: "set-alias", id: "google", alias: "@w" },
    ]);
  });
});

describe("planSearch: an alias Vimma gave another engine", () => {
  test("an engine carrying an alias Vimma gave a different engine records it as its own", () => {
    // Vimma gave DuckDuckGo @q; the user then gave @q to Wikipedia in Settings.
    const previous: SearchState = {
      created: [],
      aliased: [{ alias: "q", id: "ddg", replaced: "@d" }],
      default: null,
    };
    const plan = planSearch(previous, aliasesTo({ w: "Wikipedia (en)" }), {
      engines: [GOOGLE, DDG, { ...WIKI, alias: "@q", aliases: ["@q"] }],
      defaultId: "google",
    });
    expect(plan.state?.aliased).toEqual([{ alias: "w", id: "wiki", replaced: "@q" }]);
  });
});

describe("planSearch: the default", () => {
  test("a template default not made this time (its alias taken) keeps the default recorded", () => {
    const before = { set: "u0", previous: "google" };
    const plan = planSearch(
      { created: [], aliased: [], default: before },
      resolveSearch({ default: "@gh", aliases: { gh: "https://github.com/search?q=%s" } }),
      { engines: [GOOGLE, { ...DDG, alias: "@gh", aliases: ["@gh"] }], defaultId: "google" },
    );
    expect(plan.steps).toEqual([]);
    expect(plan.state?.default).toEqual(before);
  });

  test("a template default being made is set once it exists; one that exists is set by its id", () => {
    const next = resolveSearch({
      default: "@gh",
      aliases: { gh: "https://github.com/search?q=%s" },
    });
    const first = planSearch(null, next, { engines: [GOOGLE], defaultId: "google" });
    expect(first.steps.at(-1)).toEqual({ op: "set-default", created: "gh" });
    expect(first.state?.default).toEqual({ set: null, previous: "google" });
    const made = engine({
      id: "u1",
      name: "github.com",
      alias: "@gh",
      aliases: ["@gh"],
      url: "https://github.com/search?q={searchTerms}",
    });
    const again = planSearch(
      {
        created: [{ alias: "gh", id: "u1", name: "github.com", url: made.url ?? "" }],
        aliased: [],
        default: null,
      },
      next,
      { engines: [GOOGLE, made], defaultId: "google" },
    );
    expect(again.steps).toEqual([{ op: "set-default", id: "u1" }]);
    expect(again.state?.default).toEqual({ set: "u1", previous: "google" });
    const already = planSearch(again.state, next, { engines: [GOOGLE, made], defaultId: "u1" });
    expect(already.steps).toEqual([]);
  });

  test("problems come in alias order, the default's first", () => {
    const plan = planSearch(
      null,
      resolveSearch({ default: "Nope", aliases: { b: "Missing B", a: "Missing A" } }),
      { engines: [GOOGLE], defaultId: "google" },
    );
    expect(plan.problems.map((p) => p.path.join("."))).toEqual([
      "search.default",
      "search.aliases.a",
      "search.aliases.b",
    ]);
  });
});

describe("validateSearch and resolveSearch", () => {
  const none = () => {};

  test("an array is not a table of aliases", () => {
    expect(validateSearch({ aliases: [] }, none)).toEqual([
      { path: ["search", "aliases"], message: "expected a table, got an array" },
    ]);
    expect(parseSearchState(" null")).toEqual({
      state: null,
      problem: "vimma.search.applied is not an object; discarded",
    });
    expect(parseSearchState("[]")).toEqual({
      state: null,
      problem: "vimma.search.applied is not an object; discarded",
    });
  });

  test("aliases come sorted whatever order the file has them in", () => {
    const r = resolveSearch({ aliases: { d: "D", c: "C", b: "B", a: "A", e: "E" } });
    expect(r?.aliases.map((a) => a.alias)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("configuredEngine", () => {
  test("the exact name wins over one that differs only in case", () => {
    expect(configuredEngine({ kind: "engine", name: "Google" }, ["google", "Google"], null)).toBe(
      "Google",
    );
    expect(configuredEngine({ kind: "engine", name: "GOOGLE" }, ["google", "Google"], null)).toBe(
      "google",
    );
  });
});

describe("searchCompletions", () => {
  test("two engines with one alias keep the host's order", () => {
    // Firefox lets two engines carry the same alias in different case; the list keeps them in
    // the order the host gave, so the completion `:open @g` shows first stays the same one.
    expect(
      searchCompletions([
        { alias: "@G", engine: "First" },
        { alias: "@g", engine: "Second" },
        { alias: "@a", engine: "Amazon" },
      ]),
    ).toEqual([
      { name: "@a", description: "Amazon" },
      { name: "@g", description: "First" },
      { name: "@g", description: "Second" },
    ]);
  });

  test("only @ aliases, lower-cased and sorted", () => {
    expect(
      searchCompletions([
        { alias: "@Wiki", engine: "Wikipedia" },
        { alias: "kw", engine: "Keyword" },
        { alias: "@gh", engine: "github.com" },
        { alias: "@b", engine: "Bing" },
        { alias: "@a", engine: "Amazon" },
      ]),
    ).toEqual([
      { name: "@a", description: "Amazon" },
      { name: "@b", description: "Bing" },
      { name: "@gh", description: "github.com" },
      { name: "@wiki", description: "Wikipedia" },
    ]);
  });
});
