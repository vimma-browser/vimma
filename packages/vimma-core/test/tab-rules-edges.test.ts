// docs/specs/tab-colors.md, behaviours 13, 18 and 23: the edges of a `[[tab_rules]]` rule's
// checks (a value that is not a table, a bad matcher beside a good one, a mistyped key that
// names the missing matcher, a prefix at the length limit) and of the name lookup.
import { describe, expect, test } from "vitest";
import {
  resolveTabRuleList,
  resolveTabRules,
  tabNameFor,
  validateTabRules,
} from "../src/config/tab-rules.ts";

const messages = (value: unknown) => validateTabRules(value).map((p) => p.message);

describe("validateTabRules: values that are not tables", () => {
  test("a list that is not an array names what it got", () => {
    expect(validateTabRules("red")).toEqual([
      { path: [], message: "expected [[tab_rules]] tables, got a string" },
    ]);
  });

  test("an entry that is not a table names what it got, a missing one included", () => {
    expect(validateTabRules(["red", null, [1]])).toEqual([
      { path: [0], message: "expected a table, got a string" },
      { path: [1], message: "expected a table, got no value" },
      { path: [2], message: "expected a table, got an array" },
    ]);
    expect(resolveTabRuleList([null])).toEqual([]);
  });
});

describe("validateTabRules: a bad matcher leaves the rule out at once", () => {
  // Each bad matcher stands beside a good one of the other kind, so a rule checked on past it
  // would also be told that it names both.
  test("a domain that is not text", () => {
    const rule = { domain: 5, url: "https://example.com/", color: "red" };
    expect(messages([rule])).toEqual(["expected a string, got a float"]);
    expect(resolveTabRuleList([rule])).toEqual([]);
  });

  test("a domain that is not a host", () => {
    const rule = { domain: "https://example.com/x", url: "https://example.com/", color: "red" };
    expect(messages([rule])).toHaveLength(1);
    expect(messages([rule])).not.toContain("use domain or url, not both");
    expect(resolveTabRuleList([rule])).toEqual([]);
  });

  test("a url that is not an address prefix", () => {
    const rule = { domain: "example.com", url: "example", color: "red" };
    expect(messages([rule])).toHaveLength(1);
    expect(messages([rule])).not.toContain("use domain or url, not both");
    expect(resolveTabRuleList([rule])).toEqual([]);
  });
});

describe("validateTabRules: a missing matcher is told once", () => {
  test("a mistyped key that suggests url stands for the missing matcher", () => {
    const problems = validateTabRules([{ urll: "https://example.com/", color: "red" }]);
    expect(problems).toEqual([
      { path: [0, "urll"], message: 'unknown key "urll"; skipped', suggestion: "url" },
    ]);
  });

  test("a mistyped key that suggests domain does too", () => {
    const problems = validateTabRules([{ domian: "example.com", color: "red" }]);
    expect(problems).toEqual([
      { path: [0, "domian"], message: 'unknown key "domian"; skipped', suggestion: "domain" },
    ]);
  });
});

describe("validateTabRules: a name's length", () => {
  test("the space a prefix keeps before the title does not count toward the limit", () => {
    const prefix = `${"a".repeat(100)} `;
    expect(validateTabRules([{ domain: "example.com", prefix }])).toEqual([]);
    const [rule] = resolveTabRuleList([{ domain: "example.com", prefix }]);
    expect(rule?.prefix).toBe(prefix);
    expect(messages([{ domain: "example.com", prefix: `${"a".repeat(101)} ` }])).toEqual([
      "longer than 100 characters",
    ]);
  });
});

describe("tabNameFor", () => {
  const rules = resolveTabRules(
    [],
    resolveTabRuleList([{ url: "https://example.com/", label: "Ex" }]),
  );

  test("an address that does not parse has no name", () => {
    expect(tabNameFor("not an address", rules)).toBeNull();
    expect(tabNameFor("https://example.com/a", rules)).toMatchObject({ label: "Ex" });
  });
});
