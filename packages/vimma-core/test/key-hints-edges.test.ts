// Edges of the texts that name a key that the weekly mutation run (#1693) found unpinned: how a
// key is written in them, the help overlay's empty line without one of its two keys, a
// completion argument that reads as a command's name, and the bookmarks toolbar's notice with no
// way to open the bookmarks. docs/specs/unbind-all.md behaviour 11; the main suite is
// key-hints.test.ts.
import { describe, test, expect } from "vitest";
import { compileKeymap } from "../src/keys/keymap.ts";
import type { Keymap } from "../src/keys/keymap.ts";
import { COMMANDS } from "../src/keys/cmdline.ts";
import { resolveActionName } from "../src/keys/actions.ts";
import { candidateKeys, helpEmptyText, shownKey } from "../src/ui/key-hints.ts";
import { migrationNotice } from "../src/ui/bookmarks-toolbar.ts";

const DEFAULTS = compileKeymap();

describe("shownKey", () => {
  test("Enter, Esc and Tab are capitalised; any other key is as written", () => {
    expect(["enter", "esc", "tab", "j", "ctrl+b c"].map(shownKey)).toEqual([
      "Enter",
      "Esc",
      "Tab",
      "j",
      "ctrl+b c",
    ]);
  });
});

describe("helpEmptyText with one of its keys missing", () => {
  // A compiled keymap always keeps both (unbind-all behaviour 6): what the line says without one
  // is its own rule, "when keys reach it", so the keymap is the defaults with one key taken out.
  const without = (gone: string): Keymap => ({
    ...DEFAULTS,
    keysIn: (name, mode, context) => (name === gone ? [] : DEFAULTS.keysIn(name, mode, context)),
  });

  test("without a key for the command line, the line names no commands", () => {
    expect(helpEmptyText(without("command_line"), "zz")).toBe('No binding matches "zz"');
  });

  test("without a key that closes the help, the line names no commands", () => {
    expect(helpEmptyText(without("help_close"), "zz")).toBe('No binding matches "zz"');
  });
});

describe("candidateKeys for an argument", () => {
  test("an argument named as a command with keys shows none", () => {
    expect(DEFAULTS.keysIn("new_tab", "normal")).not.toEqual([]);
    expect(
      candidateKeys(DEFAULTS, {
        value: "help tabnew",
        label: "tabnew",
        kind: "argument",
        description: "",
      }),
    ).toEqual([]);
  });

  test("every command runs an action its id names, so its keys can be looked up", () => {
    expect(COMMANDS.filter((d) => !resolveActionName(d.action)).map((d) => d.name)).toEqual([]);
  });
});

describe("migrationNotice with no way to open the bookmarks", () => {
  test("names :bookmarks", () => {
    expect(migrationNotice(null)).toBe(
      "bookmarks toolbar hidden: :bookmarks opens your bookmarks; :bookmarkstoolbar show brings it back",
    );
  });
});
