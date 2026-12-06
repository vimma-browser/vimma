// docs/specs/password-storage.md, behaviours 1 and 2, decisions 8 and 9: `[passwords] save` and
// `fill_on_load`, one Firefox pref each, both on by default as in Firefox.
import { describe, expect, test } from "vitest";
import { DEFAULT_CONFIG, formatDefaultsToml } from "../src/config/defaults.mjs";
import { mergeWithDefaults, parseConfig } from "../src/config/config.mjs";

const toml = (...lines: string[]) => lines.join("\n") + "\n";

describe("[passwords]", () => {
  test("[passwords] save and fill_on_load resolve to their defaults when absent", () => {
    const login = { manager: "auto", fillCommand: "" };
    expect(parseConfig("").config?.passwords).toEqual({ save: true, fillOnLoad: true, ...login });
    expect(parseConfig(toml("[passwords]")).config?.passwords).toEqual({
      save: true,
      fillOnLoad: true,
      ...login,
    });
    expect(parseConfig(toml("[passwords]", "save = false")).config?.passwords).toEqual({
      save: false,
      fillOnLoad: true,
      ...login,
    });
    expect(parseConfig(toml("[passwords]", "fill_on_load = false")).config?.passwords).toEqual({
      save: true,
      fillOnLoad: false,
      ...login,
    });
  });

  test("save and fill_on_load default to true", () => {
    expect(mergeWithDefaults({}).passwords).toEqual({
      save: true,
      fillOnLoad: true,
      manager: "auto",
      fillCommand: "",
    });
    expect(formatDefaultsToml()).toMatch(
      /^\[passwords\]\nsave = true +# .*\nfill_on_load = true +# .*$/m,
    );
  });

  test("a non-boolean save or fill_on_load is an error with its line", () => {
    const r = parseConfig(toml("[passwords]", 'save = "no"', "fill_on_load = 0"));
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      { line: 2, path: "passwords.save", message: "expected a boolean, got a string" },
      { line: 3, path: "passwords.fill_on_load", message: "expected a boolean, got an integer" },
    ]);
  });

  test("an unknown key in [passwords] is a warning", () => {
    const r = parseConfig(toml("[passwords]", "save = false", "vault = true"));
    expect(r.errors).toEqual([]);
    expect(r.config?.passwords.save).toBe(false);
    expect(r.warnings).toEqual([
      { line: 3, path: "passwords.vault", message: 'unknown key "vault"; skipped' },
    ]);
  });

  test("a near miss of a key is an error, so a mistyped opt-out is not silently dropped", () => {
    const r = parseConfig(toml("[passwords]", "sav = false"));
    expect(r.config).toBeNull();
    expect(r.errors[0]?.path).toBe("passwords.sav");
  });
});

// docs/specs/keyboard-logins.md behaviours 2 and 7: which password manager the login key uses,
// and the command it runs there. Checked strings, fixed when the file loads (security F13).
describe("[passwords] manager and fill_command", () => {
  test("manager defaults to auto and fill_command to empty", () => {
    expect(parseConfig("").config?.passwords).toEqual({
      save: true,
      fillOnLoad: true,
      manager: "auto",
      fillCommand: "",
    });
    expect(mergeWithDefaults({}).passwords).toMatchObject({ manager: "auto", fillCommand: "" });
  });

  test("defaults.toml lists them under [passwords] with their defaults", () => {
    // Delivery part 9: the login key is on, so the :config template shows both settings.
    expect(DEFAULT_CONFIG.passwords).toMatchObject({ manager: "auto", fill_command: "" });
    expect(formatDefaultsToml()).toMatch(
      /^\[passwords\]\n(?:.*\n)*?manager = "auto" +# .*\nfill_command = "" +# /m,
    );
  });

  test("a manager and a fill_command are kept as written", () => {
    const r = parseConfig(
      toml("[passwords]", 'manager = "keepassxc-browser@keepassxc.org"', 'fill_command = "fill"'),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.passwords).toMatchObject({
      manager: "keepassxc-browser@keepassxc.org",
      fillCommand: "fill",
    });
  });

  test("a manager that is not a string is a config error", () => {
    const r = parseConfig(toml("[passwords]", "manager = true", "fill_command = 1"));
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      { line: 2, path: "passwords.manager", message: "expected a string, got a boolean" },
      { line: 3, path: "passwords.fill_command", message: "expected a string, got an integer" },
    ]);
  });

  test("manager is 1 to 128 characters and fill_command 0 to 128", () => {
    const at = (key: string, value: string) =>
      parseConfig(toml("[passwords]", `${key} = ${JSON.stringify(value)}`));
    expect(at("manager", "x".repeat(128)).errors).toEqual([]);
    expect(at("fill_command", "x".repeat(128)).errors).toEqual([]);
    expect(at("fill_command", "").errors).toEqual([]);
    expect(at("manager", "").errors).toEqual([
      { line: 2, path: "passwords.manager", message: "must be 1 to 128 characters" },
    ]);
    expect(at("manager", "x".repeat(129)).errors).toEqual([
      { line: 2, path: "passwords.manager", message: "must be 1 to 128 characters" },
    ]);
    expect(at("fill_command", "x".repeat(129)).errors).toEqual([
      { line: 2, path: "passwords.fill_command", message: "must be 0 to 128 characters" },
    ]);
    // Characters, not UTF-16 code units: an emoji counts once.
    expect(at("manager", "😀".repeat(128)).errors).toEqual([]);
    expect(at("manager", "😀".repeat(129)).errors).toEqual([
      { line: 2, path: "passwords.manager", message: "must be 1 to 128 characters" },
    ]);
  });

  test("an invisible or bidi character in either is a config error, as in [addons.keys]", () => {
    // The same characters parseAddonTarget refuses: each could make a notice naming the manager
    // or its command read as something else.
    for (const key of ["manager", "fill_command"]) {
      for (const ch of ["\\u202E", "\\u200B", "\\u2028", "\\u0085"]) {
        const r = parseConfig(toml("[passwords]", `${key} = "a${ch}b"`));
        expect(r.config, `${key} with ${ch}`).toBeNull();
        expect(r.errors).toEqual([
          {
            line: 2,
            path: `passwords.${key}`,
            message: "must not contain a control or invisible character",
          },
        ]);
      }
    }
  });

  test("a control character in either is a config error", () => {
    for (const key of ["manager", "fill_command"]) {
      const r = parseConfig(toml("[passwords]", `${key} = "a\\u0007b"`));
      expect(r.config).toBeNull();
      expect(r.errors).toEqual([
        { line: 2, path: `passwords.${key}`, message: "must not contain control characters" },
      ]);
    }
  });
});
