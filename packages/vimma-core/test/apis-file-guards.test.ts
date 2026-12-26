// The guards of a service file's reader and line edits that a value of the wrong type or an
// unusual name reaches (docs/specs/agent-apis.md, behaviours 3, 27, 52 and 57; decision 50;
// docs/specs/recorded-apis.md, behaviour 60): a list inside a list, a null value, a header named
// `__proto__`, a file name with a line break, a list holding a multi-line string, and a kept
// value whose name cannot be written.
import { describe, expect, test } from "vitest";
import {
  editServiceFile,
  isOnlyItem,
  parseServiceFile,
  removedStems,
  serviceValueProblem,
} from "../src/config/apis-file.ts";

const published = (lines: string[]) =>
  ['spec = "https://a.example/openapi.json"', 'base = "https://a.example"', ...lines, ""].join(
    "\n",
  );
const recorded = (lines: string[]) =>
  ['source = "recorded"', 'site = "shop.example"', 'only = ["get-a"]', ...lines, ""].join("\n");
const errorsOf = (text: string) =>
  parseServiceFile("s.toml", text).errors.map((e) => `${e.line ?? "-"} ${e.path}: ${e.message}`);

describe("a value of the wrong type", () => {
  test("a list inside read_ops is refused, not read as its one string", () => {
    expect(errorsOf(published(['read_ops = [["get-a"]]']))).toEqual([
      "3 read_ops: read_ops is a list of operation ids (at most 100)",
    ]);
  });

  test("a list is no entry of only", () => {
    expect(isOnlyItem(["issues"])).toBe(false);
    expect(isOnlyItem("issues")).toBe(true);
  });

  test(":api set refuses a null purpose in purpose's own words", () => {
    expect(serviceValueProblem("purpose", null)).toBe(
      "purpose is 1 to 120 printable characters on one line: what the service is for",
    );
  });

  test(":api set gives only the key's own problem, never another the file would have", () => {
    // A base left out is the file's problem (base is required), at no key, so not base's; a
    // removed base is refused when the edited file is read again.
    expect(serviceValueProblem("base", undefined)).toBeNull();
    expect(serviceValueProblem("base", "http://a.example")).toBe(
      "base must start with https:// (in lower case)",
    );
  });
});

describe("names", () => {
  test("a [headers] name that is not one does not make a later name read as its twice", () => {
    expect(errorsOf(published(["[headers]", '"__proto__" = "a"', '"__PROTO__" = "b"']))).toEqual([
      "4 headers.__proto__: headers holds header names such as X-Api-Version (letters, digits and -) and their values",
    ]);
  });

  test("a name with a line break before .toml.removed is not a removed copy's", () => {
    expect(removedStems(["a\nb.toml.removed", "c.toml.removed"])).toEqual(["c"]);
  });
});

describe("editServiceFile's refusals", () => {
  test("a one-line list holding a multi-line string is not a plain line", () => {
    const text = published(['only = ["""issues""", "pulls"]']);
    expect(parseServiceFile("s.toml", text).service?.only).toEqual(["issues", "pulls"]);
    expect(editServiceFile("s.toml", text, [{ key: "only", value: ["pulls"] }])).toEqual({
      error: "apis/s.toml: only is not a plain only = … line; change it in the file",
    });
  });

  test("joinLists leaves a line that holds no list to the one-line edit", () => {
    const text = published(['purpose = "triage issues"']);
    expect(
      editServiceFile("s.toml", text, [{ key: "purpose", value: ["a"] }], { joinLists: true }),
    ).toEqual({
      error: "apis/s.toml would not read as a service with that change; nothing was written",
    });
  });

  test("a kept default whose name cannot be written names the table", () => {
    const text = recorded(["[defaults]", 'store = "1"']);
    expect(editServiceFile("s.toml", text, [], { values: { defaults: [["", "x"]] } })).toEqual({
      error: "apis/s.toml: [defaults] is not a plain table; change it in the file",
    });
  });
});
