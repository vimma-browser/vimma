// config.ts's guards that its other tests leave open (#1693, mutation testing): a [keys] name
// that is no action leaves keymap messages as compileKeymap wrote them.
import { describe, test, expect } from "vitest";
import { parseConfig } from "../src/config/config.ts";

describe("keymap messages name the actions as written", () => {
  test("`prefix`, which names no action, rewrites nothing in a message", () => {
    // Only an alias (prev_workspace) is put back for its canonical name; `prefix` resolves to
    // none, so the word "undefined" in the message stays as it is.
    expect(parseConfig('[keys]\nprefix = "ctrl+a"\nnew_tab = "ctrl+undefined"\n').errors).toEqual([
      {
        line: 3,
        path: "keys.new_tab",
        message: 'unknown key "undefined" in "ctrl+undefined"',
      },
    ]);
  });
});
