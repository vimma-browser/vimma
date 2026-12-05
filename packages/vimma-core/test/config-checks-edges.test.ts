// config.toml's checks and writers at their edges (spec m5-core-config-and-theme and the specs
// each case names): which unknown keys warn and which fail, values only some keys refuse, and
// the texts `:route add` and setup write.
import { describe, expect, test } from "vitest";
import {
  addAgentProviderText,
  appendRouteText,
  parseConfig,
  rawUpdatesCheck,
  reloadConfig,
} from "../src/config/config.mjs";

const problems = (text: string) => {
  const r = parseConfig(text);
  return { errors: r.errors, warnings: r.warnings };
};

describe("unknown keys", () => {
  test("an unknown key in a table is a warning, skipped, not an error", () => {
    expect(problems("[ui]\nbogus = 1\n")).toEqual({
      errors: [],
      warnings: [{ line: 2, path: "ui.bogus", message: 'unknown key "bogus"; skipped' }],
    });
  });

  test("a credential-looking key outside [agent] and [mcp] is an ordinary unknown key", () => {
    expect(problems('[ui]\napi_key = "x"\n')).toEqual({
      errors: [],
      warnings: [{ line: 2, path: "ui.api_key", message: 'unknown key "api_key"; skipped' }],
    });
  });

  test("an unknown key in an agent CLI's provider is reported", () => {
    const text = [
      "[[agent.providers]]",
      'name = "c"',
      'kind = "cli"',
      'cli = "codex"',
      "bogus = 1",
    ].join("\n");
    expect(problems(text).warnings).toEqual([
      { line: 5, path: "agent.providers[0].bogus", message: 'unknown key "bogus"; skipped' },
    ]);
  });
});

describe("values", () => {
  test("a binding to a number or to a command that does not exist is an error, not a crash", () => {
    expect(problems('[modal.normal]\n"x" = 5\n').errors).toEqual([
      { line: 2, path: "modal.normal.x", message: "expected an action name" },
    ]);
    expect(problems('[modal.normal]\n"x" = ":nosuchcmd"\n')).toEqual({
      errors: [{ line: 2, path: "modal.normal.x", message: 'not a command: "nosuchcmd"' }],
      warnings: [],
    });
  });

  test("api_propose must be a string", () => {
    expect(problems("[mcp]\napi_propose = 5\n").errors).toEqual([
      { line: 2, path: "mcp.api_propose", message: "expected a string, got an integer" },
    ]);
  });

  test("integers inside [[agent.providers]] are numbers in the config", () => {
    const text = [
      "[[agent.providers]]",
      'name = "c"',
      'kind = "cli"',
      'cli = "codex"',
      "max_minutes = 5",
    ].join("\n");
    const r = parseConfig(text);
    expect(r.errors).toEqual([]);
    expect(r.config?.agent.providers[0]?.maxMinutes).toBe(5);
  });
});

describe("rawUpdatesCheck", () => {
  test("a schema line is not a misspelt table", () => {
    expect(rawUpdatesCheck("schema = 2\n")).toBe("missing");
  });
});

describe("reloadConfig", () => {
  test("without options, config.toml's own routes are the ones in force", () => {
    const r = reloadConfig(null, '[[routes]]\ndomain = "a.example"\nworkspace = "w"\n');
    expect(r.errors).toEqual([]);
    expect(r.active.config.routes.map((x) => x.domain?.host)).toEqual(["a.example"]);
  });
});

describe("appendRouteText", () => {
  test("a refusal names the path of the problem the rule causes", () => {
    const text = '[[routes]]\ndomain = "a.example"\nworkspace = "w"\n';
    expect(appendRouteText(text, { domain: "b.example", workspace: "x".repeat(40) })).toEqual({
      error:
        "config.toml does not parse with the rule added: routes[1].workspace: workspace name must be 1 to 32 characters",
    });
  });
});

describe("addAgentProviderText", () => {
  test("an agent CLI provider without its CLI is refused, naming it empty", () => {
    expect(
      addAgentProviderText(
        null,
        { name: "c", kind: "cli", endpoint: "", model: "" },
        { makeDefault: false },
      ),
    ).toEqual({ error: 'unknown agent CLI ""' });
  });

  test("an empty file gets the provider's table as its first line", () => {
    const r = addAgentProviderText(
      "",
      { name: "o", kind: "openai", endpoint: "http://localhost:11434/v1", model: "m" },
      { makeDefault: false },
    );
    expect(r).toMatchObject({ name: "o" });
    expect("text" in r && r.text.startsWith("[[agent.providers]]\n")).toBe(true);
  });
});
