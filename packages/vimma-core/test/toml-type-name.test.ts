// Naming a value as TOML names it (spec m5-core-config-and-theme): the config files' errors say
// "expected a string, got an array", in TOML's words for the value the file has.
import { describe, expect, test } from "vitest";
import { parseToml, tomlTypeName } from "../src/config/toml.mjs";
import { validateSearch } from "../src/config/search.mjs";
import { mergeWithDefaults } from "../src/config/config.mjs";
import { resolveTheme } from "../src/config/theme.mjs";

const parsed = (text: string) => {
  const r = parseToml(text, { integersAsBigInt: true });
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
};

describe("tomlTypeName", () => {
  test("names each kind of TOML value with its article", () => {
    const v = parsed(
      [
        's = "x"',
        "i = 7",
        "f = 1.5",
        "b = false",
        "a = [1]",
        "t = { k = 1 }",
        "d = 1979-05-27",
        "dt = 1979-05-27T07:32:00Z",
        "lt = 07:32:00",
      ].join("\n"),
    );
    expect(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, tomlTypeName(x)]))).toEqual({
      s: "a string",
      i: "an integer",
      f: "a float",
      b: "a boolean",
      a: "an array",
      t: "a table",
      d: "a date",
      dt: "a date",
      lt: "a date",
    });
  });

  test("an empty array and an empty table keep their names", () => {
    const v = parsed("a = []\nt = {}\n");
    expect([tomlTypeName(v.a), tomlTypeName(v.t)]).toEqual(["an array", "a table"]);
  });

  test("a number read without integersAsBigInt is a float, never a JavaScript type name", () => {
    expect(tomlTypeName(3)).toBe("a float");
    expect(tomlTypeName(Object.create(null))).toBe("a table");
  });
});

describe("the config files name a wrong value by its TOML kind", () => {
  test("a date where [search] wants a string is a date, not a table", () => {
    const v = parsed("[search]\ndefault = 1979-05-27\n[search.aliases]\nw = 1979-05-27\n");
    expect(validateSearch(v.search as Record<string, unknown>, () => {})).toEqual([
      { path: ["search", "aliases", "w"], message: "expected a string, got a date" },
      { path: ["search", "default"], message: "expected a string, got a date" },
    ]);
  });

  test("null and undefined, which come only from a caller's own JSON, are no value", () => {
    expect([tomlTypeName(null), tomlTypeName(undefined)]).toEqual(["no value", "no value"]);
  });

  test("an integer theme name from config.toml is an integer, not a bigint", () => {
    const theme = { ...mergeWithDefaults({}).theme, name: 5n as never };
    expect(resolveTheme({ theme }).errors).toContainEqual({
      path: "theme.name",
      message: "unknown theme an integer",
    });
  });
});
