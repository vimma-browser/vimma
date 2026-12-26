// A token refused by a 401 (docs/specs/agent-apis.md behaviour 63, decision 55): a 401 to a
// request that carried the token marks it, a reply below 400 ends the mark, the notice is said
// once for each token entered, and a reply to a request sent with an earlier token (an older
// generation) neither sets nor clears the mark.
import { describe, expect, test } from "vitest";
import { TRIED_ID } from "../src/api/api-list.ts";
import { TokenRefusals, tokenKey } from "../src/api/token-refusals.ts";

const ORIGIN = "https://api.example.com";
const OTHER = "https://other.example.com";
const T0 = Date.UTC(2026, 11, 15, 9);

describe("tokenKey", () => {
  test("a kept service's token is keyed by its name, a try's apart from it", () => {
    expect(tokenKey("github", false)).toBe("github");
    expect(tokenKey("github", true)).toBe(`${TRIED_ID}github`);
    expect(tokenKey("github", true)).toBe("tried:github");
  });
});

describe("generations", () => {
  test("a token never changed is of generation 0, and each change adds one, key by key", () => {
    const r = new TokenRefusals();
    expect(r.gen("a")).toBe(0);
    r.changed("a");
    expect(r.gen("a")).toBe(1);
    r.changed("a");
    expect(r.gen("a")).toBe(2);
    expect(r.gen("b")).toBe(0);
    expect(r.gen(tokenKey("a", true))).toBe(0);
  });

  test("a change names the kept service whose token changed, and nothing for a try's", () => {
    const r = new TokenRefusals();
    expect(r.changed("github")).toBe("github");
    expect(r.changed(tokenKey("github", true))).toBeNull();
  });

  test("a change ends the mark before the caller announces the service", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(true);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
    const effects: string[] = [];
    const name = r.changed("github");
    // The host calls serviceChanged with this name; its listeners read the mark already gone.
    if (name !== null) effects.push(`changed ${name}: ${String(r.refusedAt(name, ORIGIN))}`);
    expect(effects).toEqual(["changed github: null"]);
    expect(r.refusal("github")).toBeUndefined();
  });

  test("a try's change ends its own mark and leaves the kept service's", () => {
    const r = new TokenRefusals();
    const tried = tokenKey("github", true);
    r.note("github", ORIGIN, 0, 401, T0);
    r.note(tried, ORIGIN, 0, 401, T0 + 1);
    r.changed(tried);
    expect(r.refusedAt(tried, ORIGIN)).toBeNull();
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
  });
});

describe("a reply's status (behaviour 63)", () => {
  test("no mark before a 401, nor for a key never seen", () => {
    const r = new TokenRefusals();
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    expect(r.refusal("github")).toBeUndefined();
  });

  test("a 401 marks the token for the origin the request went to, and is said once", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(true);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
    expect(r.refusal("github")).toEqual({ origin: ORIGIN, at: T0 });
    expect(r.refusedAt("github", OTHER)).toBeNull();
    expect(r.note("github", ORIGIN, 0, 401, T0 + 60_000)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0 + 60_000);
  });

  test("a 401 from another origin moves the mark there, unsaid", () => {
    const r = new TokenRefusals();
    r.note("github", ORIGIN, 0, 401, T0);
    expect(r.note("github", OTHER, 0, 401, T0 + 1)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    expect(r.refusedAt("github", OTHER)).toBe(T0 + 1);
  });

  test.each([400, 403, 404, 429, 500, 503])("a %i leaves the mark and says nothing", (status) => {
    const r = new TokenRefusals();
    r.note("github", ORIGIN, 0, 401, T0);
    expect(r.note("github", ORIGIN, 0, status, T0 + 1)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
  });

  test.each([100, 200, 204, 301, 302, 304, 399])("a %i ends the mark", (status) => {
    const r = new TokenRefusals();
    r.note("github", ORIGIN, 0, 401, T0);
    expect(r.note("github", ORIGIN, 0, status, T0 + 1)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    expect(r.refusal("github")).toBeUndefined();
  });

  test("a reply below 400 from another origin leaves the mark of the origin refused", () => {
    const r = new TokenRefusals();
    r.note("github", ORIGIN, 0, 401, T0);
    expect(r.note("github", OTHER, 0, 200, T0 + 1)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
  });

  test("a reply below 400 with no mark changes nothing", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 200, T0)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    // The first 401 is still said.
    expect(r.note("github", ORIGIN, 0, 401, T0 + 1)).toBe(true);
  });

  test("a 401 after a success marks the same token again without saying it again", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(true);
    r.note("github", ORIGIN, 0, 200, T0 + 1);
    expect(r.note("github", ORIGIN, 0, 401, T0 + 2)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0 + 2);
  });

  test("the token entered again is said again on its first 401", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(true);
    r.changed("github");
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    expect(r.note("github", ORIGIN, 1, 401, T0 + 1)).toBe(true);
    expect(r.note("github", ORIGIN, 1, 401, T0 + 2)).toBe(false);
  });

  test("keys are apart: one token's refusal says nothing of another's", () => {
    const r = new TokenRefusals();
    expect(r.note("a", ORIGIN, 0, 401, T0)).toBe(true);
    expect(r.note("b", ORIGIN, 0, 401, T0)).toBe(true);
    r.note("a", ORIGIN, 0, 200, T0 + 1);
    expect(r.refusedAt("a", ORIGIN)).toBeNull();
    expect(r.refusedAt("b", ORIGIN)).toBe(T0);
  });

  test("any name is a key, __proto__ too", () => {
    const r = new TokenRefusals();
    expect(r.gen("__proto__")).toBe(0);
    expect(r.note("__proto__", ORIGIN, 0, 401, T0)).toBe(true);
    expect(r.refusedAt("__proto__", ORIGIN)).toBe(T0);
    expect(r.changed("__proto__")).toBe("__proto__");
    expect(r.gen("__proto__")).toBe(1);
  });
});

describe("a reply to an earlier token (review of behaviour 63)", () => {
  test("a 401 sent with the token before it changed neither marks nor says", () => {
    const r = new TokenRefusals();
    r.changed("github");
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    // The newer token's own first 401 is still said.
    expect(r.note("github", ORIGIN, 1, 401, T0 + 1)).toBe(true);
  });

  test("a success sent with the token before it changed leaves the newer token's mark", () => {
    const r = new TokenRefusals();
    r.changed("github");
    r.note("github", ORIGIN, 1, 401, T0);
    expect(r.note("github", ORIGIN, 0, 200, T0 + 1)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBe(T0);
  });

  test("a generation ahead of the token's is no reply to it either", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 1, 401, T0)).toBe(false);
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
  });

  test("the order of effects for a fixed list of replies", () => {
    const r = new TokenRefusals();
    const effects: string[] = [];
    const reply = (gen: number, status: number, at: number) => {
      const said = r.note("github", ORIGIN, gen, status, at);
      effects.push(
        `${gen}/${status}: ${said ? "said" : "-"} ${String(r.refusedAt("github", ORIGIN))}`,
      );
    };
    const change = () => {
      const name = r.changed("github");
      effects.push(`changed ${String(name)} ${String(r.refusedAt("github", ORIGIN))}`);
    };
    const g0 = r.gen("github");
    reply(g0, 200, 1);
    reply(g0, 401, 2);
    reply(g0, 401, 3);
    reply(g0, 404, 4);
    reply(g0, 204, 5);
    reply(g0, 401, 6);
    change();
    const g1 = r.gen("github");
    reply(g0, 200, 7);
    reply(g0, 401, 8);
    reply(g1, 401, 9);
    reply(g0, 200, 10);
    reply(g1, 401, 11);
    change();
    reply(g1, 401, 12);
    expect(effects).toEqual([
      "0/200: - null",
      "0/401: said 2",
      "0/401: - 3",
      "0/404: - 3",
      "0/204: - null",
      "0/401: - 6",
      "changed github null",
      "0/200: - null",
      "0/401: - null",
      "1/401: said 9",
      "0/200: - 9",
      "1/401: - 11",
      "changed github null",
      "1/401: - null",
    ]);
  });
});

describe("a refusal carried to another key (rename and keep)", () => {
  test("a rename moves the mark, said already, and a reply under the old name says nothing", () => {
    const r = new TokenRefusals();
    const g = r.gen("old");
    r.note("old", ORIGIN, g, 401, T0);
    // As `:api rename` does: taken, both tokens changed, then carried.
    const refusal = r.refusal("old");
    expect(r.changed("old")).toBe("old");
    expect(r.changed("new")).toBe("new");
    r.carry("new", refusal);
    expect(r.refusedAt("old", ORIGIN)).toBeNull();
    expect(r.refusedAt("new", ORIGIN)).toBe(T0);
    expect(r.note("old", ORIGIN, g, 401, T0 + 1)).toBe(false);
    expect(r.refusedAt("old", ORIGIN)).toBeNull();
    // Said already for the token now under the new name.
    expect(r.note("new", ORIGIN, r.gen("new"), 401, T0 + 2)).toBe(false);
    expect(r.refusedAt("new", ORIGIN)).toBe(T0 + 2);
    // Entered again, it is said again.
    r.changed("new");
    expect(r.note("new", ORIGIN, r.gen("new"), 401, T0 + 3)).toBe(true);
  });

  test("a keep carries the try's mark to the kept name, said already", () => {
    const r = new TokenRefusals();
    const tried = tokenKey("pets", true);
    expect(r.note(tried, ORIGIN, 0, 401, T0)).toBe(true);
    const refusal = r.refusal(tried);
    expect(r.changed(tried)).toBeNull();
    expect(r.changed("pets")).toBe("pets");
    r.carry("pets", refusal);
    expect(r.refusedAt("pets", ORIGIN)).toBe(T0);
    expect(r.note("pets", ORIGIN, r.gen("pets"), 401, T0 + 1)).toBe(false);
  });

  test("nothing to carry leaves the key unmarked and its first 401 said", () => {
    const r = new TokenRefusals();
    r.carry("pets", undefined);
    expect(r.refusal("pets")).toBeUndefined();
    expect(r.note("pets", ORIGIN, 0, 401, T0)).toBe(true);
  });
});

describe("clear", () => {
  test("forgets the marks, the generations and the notices said", () => {
    const r = new TokenRefusals();
    r.changed("github");
    r.note("github", ORIGIN, 1, 401, T0);
    r.clear();
    expect(r.refusedAt("github", ORIGIN)).toBeNull();
    expect(r.gen("github")).toBe(0);
    expect(r.note("github", ORIGIN, 0, 401, T0 + 1)).toBe(true);
  });

  test("a notice said for generation 0 is said again after a clear", () => {
    const r = new TokenRefusals();
    expect(r.note("github", ORIGIN, 0, 401, T0)).toBe(true);
    r.clear();
    expect(r.note("github", ORIGIN, 0, 401, T0 + 1)).toBe(true);
  });
});
