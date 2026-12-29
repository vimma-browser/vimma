import { describe, test, expect } from "vitest";
import { createDispatcher } from "../src/keys/dispatcher.ts";
import { compileKeymap, lazyKeymap } from "../src/keys/keymap.ts";
import { parseKey } from "../src/keys/keys.ts";

import type { Keymap } from "../src/keys/keymap.ts";

/** A lazy built-in keymap that counts its compiles. */
function counted() {
  let compiles = 0;
  const keymap = lazyKeymap(() => {
    compiles++;
    return compileKeymap();
  });
  return { keymap, compiles: () => compiles };
}

// A window's built-in keymap waits for its first use: config.toml's normally replaces it before
// any key, so compiling it at the window's start (about 15 ms before the first paint) is waste.
describe("a keymap compiled at its first use", () => {
  test("a dispatcher made from it compiles nothing", () => {
    const { keymap, compiles } = counted();
    createDispatcher(keymap);
    expect(compiles()).toBe(0);
  });

  test("the first key compiles it, once, and runs as the compiled keymap does", () => {
    const { keymap, compiles } = counted();
    const d = createDispatcher(keymap);
    const eager = createDispatcher(compileKeymap());
    for (const key of ["ctrl+b", "?"]) {
      expect(d.dispatch("normal", parseKey(key))).toEqual(eager.dispatch("normal", parseKey(key)));
    }
    expect(d.dispatch("normal", parseKey("j"))).toEqual({
      kind: "action",
      action: { id: "scroll.down" },
    });
    expect(d.timeoutMs).toBe(compileKeymap().timeoutMs);
    expect(compiles()).toBe(1);
  });

  test("it answers every member as the compiled keymap does", () => {
    const { keymap, compiles } = counted();
    const eager: Keymap = compileKeymap();
    expect(keymap.legend()).toBe(eager.legend());
    expect(keymap.howToRun("agent_prompt")).toEqual(eager.howToRun("agent_prompt"));
    expect("trie" in keymap).toBe(true);
    expect(compiles()).toBe(1);
  });
});
