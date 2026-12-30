// `[files] text_extensions` (docs/specs/local-text-files.md, behaviours 2, 6 to 8 and 10): the
// extensions whose local files open as text, and the checks the parent-process sniffer makes.
import { describe, expect, test } from "vitest";
import { parseConfig } from "../src/config/config.ts";
import {
  DEFAULT_CONFIG,
  TEXT_EXTENSIONS_DEFAULT,
  formatDefaultsToml,
} from "../src/config/defaults.ts";
import { declinesAsText, fileExtension, holdsNul, mimeTypesText } from "../src/page/text-files.ts";

const cfg = (...lines: string[]) => ["# config.toml", ...lines].join("\n") + "\n";

describe("[files] text_extensions", () => {
  test("the text extension list defaults to the documented formats", () => {
    const documented = [
      "toml",
      "yaml",
      "yml",
      "ini",
      "conf",
      "cfg",
      "env",
      "lock",
      "json5",
      "jsonc",
      "sql",
      "rb",
      "pl",
      "pm",
      "php",
      "fish",
      "nu",
      "ps1",
      "bat",
      "cmd",
      "m4",
      "desktop",
      "ts",
      "mts",
      "cts",
      "tsx",
      "jsx",
      "dart",
      "srt",
    ];
    expect([...TEXT_EXTENSIONS_DEFAULT]).toEqual(documented);
    expect(parseConfig("").config?.files.textExtensions).toEqual(documented);
    expect(DEFAULT_CONFIG.files?.text_extensions).toEqual(documented);
    expect(formatDefaultsToml()).toMatch(/^\[files\]$/m);
    expect(formatDefaultsToml()).toMatch(/^text_extensions = \[ {2}# .*\n {2}"toml", "yaml", /m);
  });

  test("a list in the file replaces the default, and an empty list is valid", () => {
    const r = parseConfig(cfg("[files]", 'text_extensions = ["nix", "toml"]'));
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.config?.files.textExtensions).toEqual(["nix", "toml"]);
    const empty = parseConfig(cfg("[files]", "text_extensions = []"));
    expect(empty.errors).toEqual([]);
    expect(empty.config?.files.textExtensions).toEqual([]);
  });

  test("an entry with a dot, a slash or over 20 characters is reported by name and left out", () => {
    const bad = [".toml", "a/b", "x".repeat(21), "", "to ml", "töml", "*"];
    const r = parseConfig(
      cfg(
        "[files]",
        `text_extensions = [${[...bad, "nix"].map((e) => JSON.stringify(e)).join(", ")}]`,
      ),
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.files.textExtensions).toEqual(["nix"]);
    expect(r.warnings.map((w) => [w.line, w.path, w.message])).toEqual(
      bad.map((e) => [
        3,
        "files.text_extensions",
        `${JSON.stringify(e)} is not a file name ending: write 1 to 20 letters, digits, _, + or -, ` +
          "without the dot; it is left out",
      ]),
    );
    expect(TEXT_EXTENSIONS_DEFAULT.every((e) => /^[a-z0-9_+-]{1,20}$/.test(e))).toBe(true);
    expect(
      parseConfig(cfg("[files]", `text_extensions = ["${"x".repeat(20)}", "c++", "a_b-c"]`)).config
        ?.files.textExtensions,
    ).toEqual(["x".repeat(20), "c++", "a_b-c"]);
  });

  test("a value that is not a list of strings, or a misspelt key, is an error", () => {
    for (const [line, message] of [
      ['text_extensions = "toml"', "expected a list of extensions, got a string"],
      ["text_extensions = [1]", "expected a list of extensions, got an integer"],
      ["text_extension = []", 'unknown key "text_extension"'],
    ]) {
      const r = parseConfig(cfg("[files]", line!));
      expect(r.config, line).toBeNull();
      expect(r.errors.map((e) => e.message)).toEqual([message]);
    }
  });

  test("entries are lower-cased", () => {
    const r = parseConfig(cfg("[files]", 'text_extensions = ["TOML", "Nix", "toml"]'));
    expect(r.config?.files.textExtensions).toEqual(["toml", "nix"]);
  });
});

describe("the sniffer's checks", () => {
  test("the extension of a file name is the text after its last dot, without regard to case", () => {
    expect(fileExtension("config.toml")).toBe("toml");
    expect(fileExtension("Cargo.TOML")).toBe("toml");
    expect(fileExtension("a.b.toml")).toBe("toml");
    expect(fileExtension(".env")).toBe("env");
  });

  test("a name without a dot or ending in a dot has no extension", () => {
    expect(fileExtension("Makefile")).toBeNull();
    expect(fileExtension("config.")).toBeNull();
    expect(fileExtension("")).toBeNull();
  });

  test("first bytes that hold a NUL byte are declined, and text of any length is not", () => {
    expect(holdsNul([0x61, 0x00, 0x62])).toBe(true);
    expect(holdsNul(new Uint8Array([0x00]))).toBe(true);
    expect(holdsNul([])).toBe(false);
    const text = new Uint8Array(1 << 20).fill(0x61);
    expect(holdsNul(text)).toBe(false);
    const list = new Set(["toml"]);
    expect(declinesAsText("config.toml", list, text)).toBe(false);
    expect(declinesAsText("config.toml", list, [0x61, 0x00])).toBe(true);
    expect(declinesAsText("Cargo.TOML", list, [0x00])).toBe(true);
    // An unlisted name is never declined: its bytes are not looked at.
    expect(declinesAsText("clip.webm", list, [0x00])).toBe(false);
    expect(declinesAsText("toml", list, [0x00])).toBe(false);
    expect(declinesAsText("config.toml", new Set(), [0x00])).toBe(false);
  });
});

describe("the mime.types file (decision 8's fallback)", () => {
  test("one line types the list as text/plain, before the user's own file", () => {
    expect(mimeTypesText(["toml", "c++"], "")).toBe(
      "# Written by Vimma from [files] text_extensions in config.toml at each change; do not edit.\n" +
        "text/plain txt toml c++\n",
    );
    const text = mimeTypesText(["toml"], "application/x-mine toml mine");
    const lines = text.split("\n");
    expect(lines.indexOf("text/plain txt toml")).toBeLessThan(
      lines.indexOf("application/x-mine toml mine"),
    );
    expect(text.endsWith("application/x-mine toml mine\n")).toBe(true);
    expect(mimeTypesText(["toml"], "a/b x\n").endsWith("a/b x\n")).toBe(true);
  });
});
