/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Issue #2460: close_pane took the pane out of the split and kept its tab, so it is break_pane,
// after tmux. The old name stays an alias: a config written before the rename applies unchanged.

import { describe, expect, test } from "vitest";
import { ACTIONS, resolveActionName } from "../src/keys/actions.ts";
import { completeCommandLine, parseCommandLine } from "../src/keys/cmdline.ts";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { compileKeymap } from "../src/keys/keymap.ts";
import { chordFromEvent } from "../src/keys/keys.ts";
import { parseConfig } from "../src/config/config.ts";

const keys = (text: string, mac = false) => {
  const r = parseConfig(text, { mac });
  expect(r.errors).toEqual([]);
  return { keys: r.keymap!.keysFor("break_pane"), warnings: r.warnings };
};

describe("break_pane", () => {
  test("is the pane.close action, and says where the tab goes", () => {
    expect(ACTIONS.filter((a) => a.id === "pane.close")).toMatchObject([
      {
        name: "break_pane",
        description:
          "Take the pane out of the split (its tab stays open); the last pane closes the tab",
      },
    ]);
  });

  test.each([false, true])("ctrl+b ! and ctrl+b x by default, mac: %s", (mac) => {
    expect(compileKeymap({}, { mac }).keysFor("break_pane")).toEqual(["ctrl+b !", "ctrl+b x"]);
    expect(compileKeymap({}, { mac }).keysFor("close_tab")[0]).toBe("ctrl+b shift+x");
  });

  // `!` is shift+1 on US, Finnish, Swedish, Norwegian, Danish and German layouts, and a key of
  // its own on French AZERTY.
  test.each([
    ["shift+1", { code: "Digit1", shiftKey: true }],
    ["French !", { code: "Slash", shiftKey: false }],
  ])("the keydown of ! as %s reaches it after the prefix", (_, e) => {
    for (const mac of [false, true]) {
      const d = createDispatcher(compileKeymap({}, { mac }));
      const press = (key: string, more: object) =>
        d.dispatch(
          "normal",
          chordFromEvent({
            key,
            code: "",
            ctrlKey: false,
            altKey: false,
            shiftKey: false,
            metaKey: false,
            ...more,
          })!,
        );
      expect(press("b", { code: "KeyB", ctrlKey: true })).toEqual({ kind: "pending" });
      expect(press("!", e)).toEqual({ kind: "action", action: { id: "pane.close" } });
    }
  });
});

describe("the old name close_pane", () => {
  test("resolves as an action and as a command, and completion offers the new name only", () => {
    expect(resolveActionName("close_pane")?.name).toBe("break_pane");
    expect(parseCommandLine(":close_pane")).toMatchObject({ action: { id: "pane.close" } });
    expect(parseCommandLine(":break_pane")).toMatchObject({ action: { id: "pane.close" } });
    const offered = (line: string) => completeCommandLine(line).candidates.map((c) => c.value);
    expect(offered("break_p")).toContain("break_pane");
    expect(offered("close_p")).not.toContain("close_pane");
  });

  test("rebinds and unbinds the action, with no error or warning", () => {
    expect(keys('[keys]\nclose_pane = ["prefix+q"]\n')).toEqual({
      keys: ["ctrl+b q"],
      warnings: [],
    });
    expect(keys("[keys]\nclose_pane = []\n")).toEqual({ keys: [], warnings: [] });
    expect(keys('[modal.normal]\n"gz" = "close_pane"\n')).toEqual({
      keys: ["ctrl+b !", "ctrl+b x", "gz"],
      warnings: [],
    });
  });
});

describe("both names in one config", () => {
  test.each([
    ["close_pane", "break_pane"],
    ["break_pane", "close_pane"],
  ])("%s then %s: the later line's keys replace the earlier one's", (first, second) => {
    expect(keys(`[keys]\n${first} = ["prefix+q"]\n${second} = ["prefix+y"]\n`).keys).toEqual([
      "ctrl+b y",
    ]);
    expect(keys(`[keys]\n${first} = ["prefix+q"]\n${second} = []\n`).keys).toEqual([]);
  });

  test("an error in the new name's line points at that line", () => {
    const r = parseConfig('[keys]\nclose_pane = ["prefix+q"]\nbreak_pane = ["bogus+x"]\n');
    expect(r.errors).toMatchObject([{ line: 3, path: "keys.break_pane[0]" }]);
  });
});
