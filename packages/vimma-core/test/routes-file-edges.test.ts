// routes.toml and `[routing]` at their edges (spec routes-file, app-routes): validateRouting's own
// checks, the order and lines of routes.toml's errors, where config.toml's ignored routes are
// reported, and the cached rules a cold start reads.
import { describe, expect, test } from "vitest";
import { resolveRoutes, validateRouting, validateRoutes } from "../src/config/routes.mjs";
import {
  appendRouteFileText,
  formatRoutesCache,
  inlineRoutes,
  MAX_ROUTES_FILE_BYTES,
  parseRoutesCache,
  parseRoutesFile,
  routesInForce,
} from "../src/config/routes-file.mjs";
import { parseConfig } from "../src/config/config.mjs";

import type { ResolvedConfig } from "../src/config/config.mjs";

const NAME_LENGTH = "workspace name must be 1 to 32 characters";

describe("validateRouting", () => {
  test("anything but a table is refused at the table's own path", () => {
    expect(validateRouting("x")).toEqual([{ path: [], message: "expected a table, got a string" }]);
  });

  test("a near miss of default_workspace is suggested", () => {
    expect(validateRouting({ default_workspac: "w" })).toEqual([
      {
        path: ["default_workspac"],
        message: 'unknown key "default_workspac"',
        suggestion: "default_workspace",
      },
    ]);
  });

  test("a workspace name of 1 to 32 characters, without control characters", () => {
    expect(validateRouting({ default_workspace: "w" })).toEqual([]);
    expect(validateRouting({ default_workspace: "w".repeat(32) })).toEqual([]);
    expect(validateRouting({ default_workspace: "" })).toEqual([
      { path: ["default_workspace"], message: NAME_LENGTH },
    ]);
    expect(validateRouting({ default_workspace: "w".repeat(33) })).toEqual([
      { path: ["default_workspace"], message: NAME_LENGTH },
    ]);
    expect(validateRouting({ default_workspace: "a\tb" })).toEqual([
      {
        path: ["default_workspace"],
        message: "workspace name must not contain control characters",
      },
    ]);
  });
});

describe("validateRoutes: a domain's suggestion", () => {
  test("a domain with a path and a line break after it gets no suggestion with the break", () => {
    const [p] = validateRoutes([{ domain: "a.example/\n", workspace: "w" }]);
    expect(p).toBeDefined();
    expect(p?.suggestion).toBeUndefined();
  });
});

describe("parseRoutesFile", () => {
  test("a file that fails has no rule lines", () => {
    expect(parseRoutesFile("routes = 5\n").lines).toEqual([]);
  });

  test("errors come in file order, whichever check found them", () => {
    const r = parseRoutesFile(
      ["[routing]", "bogus = 1", "[[routes]]", 'domain = "a.example/x"', 'workspace = "w"'].join(
        "\n",
      ),
    );
    expect(r.errors.map((e) => [e.line, e.path])).toEqual([
      [2, "routing.bogus"],
      [4, "routes[0].domain"],
    ]);
  });
});

describe("inlineRoutes and routesInForce", () => {
  // An integer past 2^53 parses only as a BigInt, as config.toml reads it.
  const BIG = "big = 99999999999999999999";

  test("config.toml's lines are found when it holds an integer past 2^53", () => {
    const text = [
      BIG,
      "[[routes]]",
      'domain = "a.example"',
      'workspace = "w"',
      "[routing]",
      'default_workspace = "w"',
    ].join("\n");
    expect(inlineRoutes(text)).toEqual({ routes: 2, defaultWorkspace: 6 });
  });

  const configOf = (text: string) => parseConfig(text).config as ResolvedConfig;

  test("without routes.toml the rule lines come from config.toml, big integers and all", () => {
    const text = ["[[routes]]", 'domain = "a.example"', 'workspace = "w"', "[ui]", "x = 1"].join(
      "\n",
    );
    const config = configOf(["[[routes]]", 'domain = "a.example"', 'workspace = "w"'].join("\n"));
    expect(routesInForce({ config, configText: `${BIG}\n${text}`, file: null }).lines).toEqual([2]);
  });

  test("routes.toml in force: no warning for what config.toml does not have", () => {
    const config = configOf("");
    const file = parseRoutesFile("");
    expect(routesInForce({ config, configText: "", file }).warnings).toEqual([]);
  });

  test("the warnings come in config.toml's line order", () => {
    const text = [
      "[routing]",
      'default_workspace = "w"',
      "[[routes]]",
      'domain = "a.example"',
      'workspace = "w"',
    ].join("\n");
    const r = routesInForce({
      config: configOf(text),
      configText: text,
      file: parseRoutesFile(""),
    });
    expect(r.warnings.map((w) => w.line)).toEqual([2, 3]);
    const routesFirst = [
      "[[routes]]",
      'domain = "a.example"',
      'workspace = "w"',
      "[routing]",
      'default_workspace = "w"',
    ].join("\n");
    const r2 = routesInForce({
      config: configOf(routesFirst),
      configText: routesFirst,
      file: parseRoutesFile(""),
    });
    expect(r2.warnings.map((w) => w.line)).toEqual([1, 5]);
  });

  test("a routes.toml never read well has no rules and no rule lines", () => {
    const file = { routes: null, defaultWorkspace: null, lines: [4], errors: [] };
    const r = routesInForce({ config: configOf(""), configText: "", file });
    expect(r.routes).toEqual([]);
    expect(r.lines).toEqual([]);
  });
});

describe("appendRouteFileText", () => {
  test("a rule that takes the file past its size limit is refused with the reason", () => {
    const text = `${"#".repeat(MAX_ROUTES_FILE_BYTES - 10)}\n`;
    expect(appendRouteFileText(text, { domain: "a.example", workspace: "w" })).toEqual({
      error: "routes.toml does not parse with the rule added: larger than 1 MiB; not read",
    });
  });
});

describe("the routes cache", () => {
  const routes = resolveRoutes([{ domain: "a.example", workspace: "w" }]);

  test("any file but routes.toml is recorded as config.toml", () => {
    expect(JSON.parse(formatRoutesCache(routes, "work.toml")).file).toBe("config.toml");
    expect(parseRoutesCache(formatRoutesCache(routes, "work.toml"))).toEqual({
      file: "config.toml",
      routes,
    });
  });

  test("a cache that is null, or whose routes are not a list, is no rule", () => {
    for (const text of ["null", '{"file":"config.toml","routes":5}', '{"file":"routes.toml"}']) {
      expect(parseRoutesCache(text)).toEqual({ file: "config.toml", routes: [] });
    }
  });

  test.each([
    ["a domain that is not a table", { index: 1, workspace: "w", domain: "a.example" }],
    ["a domain without a host", { index: 1, workspace: "w", domain: { sub: false, ip: false } }],
    ["a domain without sub", { index: 1, workspace: "w", domain: { host: "a", ip: false } }],
    ["a domain without ip", { index: 1, workspace: "w", domain: { host: "a", sub: false } }],
    ["a url that is not a string", { index: 1, workspace: "w", url: 5 }],
    ["an app that is not a string", { index: 1, workspace: "w", app: 5 }],
    ["an index that is not a number", { index: "1", workspace: "w" }],
  ])("%s is dropped", (_, entry) => {
    expect(
      parseRoutesCache(JSON.stringify({ file: "routes.toml", routes: [entry, ...routes] })),
    ).toEqual({
      file: "routes.toml",
      routes,
    });
  });

  test("a rule with a url and an app, and one with a domain, are kept", () => {
    const kept = [
      { index: 1, workspace: "w", url: "https://a.example/", app: "slack" },
      { index: 2, workspace: "w", domain: { host: "a.example", sub: true, ip: false } },
    ];
    expect(parseRoutesCache(JSON.stringify({ file: "config.toml", routes: kept }))).toEqual({
      file: "config.toml",
      routes: kept,
    });
  });
});
