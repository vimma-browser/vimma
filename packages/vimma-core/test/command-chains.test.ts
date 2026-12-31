// docs/specs/command-chains.md, step 1: a spaced `|` runs several commands from one line or key.
import { describe, test, expect } from "vitest";
import {
  CHAIN_LIMIT,
  COMMANDS,
  completeCommandLine,
  createHistory,
  parseChain,
  pushHistory,
  splitChain,
  stepEndsChain,
} from "../src/keys/cmdline.ts";
import { compileKeymap, KeymapError } from "../src/keys/keymap.ts";
import { bindingTable } from "../src/ui/help.ts";
import { parseAgentKeys, refusalReason } from "../src/agent/agent-keys.ts";
import { budget } from "./budget.ts";

import type { ChainResult } from "../src/keys/cmdline.ts";

/** The steps of a line that parses, as `command text` (text left out when there is none). */
const steps = (line: string) => {
  const r = parseChain(line);
  if (r.kind !== "run") throw new Error(`${line} parsed as ${r.kind}`);
  return r.steps.map((s) => (s.text === undefined ? s.command : `${s.command} ${s.text}`));
};

/** The error a line gives; throws when it gives none. */
const chainError = (line: string, options?: Parameters<typeof parseChain>[1]) => {
  const r: ChainResult = parseChain(line, options);
  if (r.kind !== "error") throw new Error(`${line} parsed as ${r.kind}`);
  return r.error;
};

describe("splitting a line into its steps", () => {
  test("a spaced bar splits a line into its steps", () => {
    expect(splitChain("wsnext | tabrename WS-Browse | tabline")).toEqual([
      "wsnext ",
      " tabrename WS-Browse ",
      " tabline",
    ]);
    expect(splitChain("wsnext\t|\ttabline")).toEqual(["wsnext\t", "\ttabline"]);
    expect(steps(":wsnext | tabrename WS-Browse | tabline")).toEqual([
      "wsnext",
      "tabrename WS-Browse",
      "tabline",
    ]);
    // Each step may start with its own colon, as a whole line may.
    expect(steps(":wsnext | :tabline")).toEqual(["wsnext", "tabline"]);
  });

  test("a bar without whitespace on both sides is part of the argument", () => {
    expect(steps("tabnew a|b")).toEqual(["tabnew a|b"]);
    expect(steps("tabnew a |b")).toEqual(["tabnew a |b"]);
    expect(steps("tabnew a| b")).toEqual(["tabnew a| b"]);
    expect(steps("tabnew https://example.com/?q=a|b")).toEqual([
      "tabnew https://example.com/?q=a|b",
    ]);
    expect(steps("tabnew a || b")).toEqual(["tabnew a || b"]);
  });

  test("a backslash-bar on its own is a literal bar and the backslash is dropped", () => {
    expect(steps(":tabnew a \\| b")).toEqual(["tabnew a | b"]);
    expect(steps("tabnew a \\| b | tabline")).toEqual(["tabnew a | b", "tabline"]);
    expect(steps("tabrename \\|")).toEqual(["tabrename |"]);
  });

  test("a backslash-bar inside a word is left as typed", () => {
    expect(steps(":grep a\\|b")).toEqual(["grep a\\|b"]);
    expect(steps("grep a \\|b")).toEqual(["grep a \\|b"]);
  });

  test("a spaced bar inside quotes still separates, and a backslash-bar there is a literal bar", () => {
    expect(splitChain("tabrename 'a | b'")).toEqual(["tabrename 'a ", " b'"]);
    expect(chainError("tabrename 'a | b'").message).toBe(`step 2 (:b'): not a command: "b'"`);
    expect(steps("tabrename 'a \\| b'")).toEqual(["tabrename a | b"]);
  });

  test("a line without a separator parses as it did", () => {
    expect(parseChain(":tabnew example.com")).toEqual({
      kind: "run",
      steps: [{ kind: "run", command: "tabnew", action: { id: "tab.new" }, text: "example.com" }],
    });
    expect(parseChain("  :: ")).toEqual({ kind: "empty" });
    expect(parseChain("")).toEqual({ kind: "empty" });
    // The error is the command's own, unchanged.
    expect(parseChain("tabnwe")).toEqual({
      kind: "error",
      error: {
        code: "unknown-command",
        message: 'not a command: "tabnwe"',
        suggestions: ["tabnew"],
      },
    });
  });

  test("each step is unquoted on its own", () => {
    expect(steps("tabrename 'WS Browse' | wsrename \"my work\"")).toEqual([
      "tabrename WS Browse",
      "wsrename my work",
    ]);
  });
});

describe("parsing a whole chain before anything runs", () => {
  test("every step is parsed before the chain is returned, and an error names its step", () => {
    const error = chainError("wsnext | tabrenme X | tabline");
    expect(error).toEqual({
      code: "unknown-command",
      message: 'step 2 (:tabrenme X): not a command: "tabrenme"',
      suggestions: ["tabrename"],
    });
    expect(chainError("wsnext | tabline | wsnext x").message).toBe(
      "step 3 (:wsnext x): :wsnext takes no argument",
    );
  });

  test("an empty step is an error", () => {
    for (const line of [
      "wsnext | | tabline",
      "| wsnext",
      "wsnext |",
      "|",
      "wsnext | : | tabline",
    ]) {
      expect(chainError(line), line).toEqual({
        code: "empty-step",
        message: "empty command in a chain",
        suggestions: [],
      });
    }
  });

  test("a chain of 16 steps parses and one of 17 is refused", () => {
    expect(CHAIN_LIMIT).toBe(16);
    const line = (n: number) => Array.from({ length: n }, () => "tabline").join(" | ");
    expect(steps(line(16))).toHaveLength(16);
    expect(chainError(line(17))).toEqual({
      code: "chain-too-long",
      message: "a chain runs at most 16 commands; this one has 17",
      suggestions: [],
    });
  });

  test("hidden commands stay hidden in every step", () => {
    expect(chainError("tabline | wsnext", { hidden: ["workspace.next"] }).code).toBe(
      "unknown-command",
    );
  });
});

describe("the commands that end a chain", () => {
  const step = (line: string) => {
    const r = parseChain(line);
    if (r.kind !== "run") throw new Error(`${line} parsed as ${r.kind}`);
    return r.steps[0]!;
  };

  test("the command table marks the commands that end a chain, and drop only with a title", () => {
    const marked = COMMANDS.filter((c) => c.endsChain).map((c) => c.name);
    expect(marked).toEqual(
      expect.arrayContaining(["restart", "bookmarkopen", "bookmarktab", "drop"]),
    );
    expect(stepEndsChain(step("restart"))).toBe(true);
    expect(stepEndsChain(step("bookmarkopen Daily"))).toBe(true);
    expect(stepEndsChain(step("bookmarktab"))).toBe(true);
    expect(stepEndsChain(step("drop Daily"))).toBe(true);
    expect(stepEndsChain(step("drop 'Daily news' example.com"))).toBe(true);
    expect(stepEndsChain(step("drop example.com"))).toBe(false);
    // Asks y/N once the file is read (export!), or runs a Firefox command that may open a dialog.
    expect(stepEndsChain(step("bookmarks export!"))).toBe(true);
    expect(stepEndsChain(step("firefox cmd_print"))).toBe(true);
    expect(stepEndsChain(step("drop https://example.com/*"))).toBe(false);
    expect(stepEndsChain(step("wsnext"))).toBe(false);
    expect(stepEndsChain(step("tabline"))).toBe(false);
  });

  test("an action name that runs a marked command's action ends the chain too", () => {
    const restart = COMMANDS.find((c) => c.name === "restart")!;
    expect(stepEndsChain({ kind: "run", command: "x", action: { id: restart.action } })).toBe(true);
  });

  test("a step that starts hints or a find ends the chain", () => {
    expect(stepEndsChain(step("follow_link"))).toBe(true);
    expect(stepEndsChain(step("print_page"))).toBe(true);
    expect(stepEndsChain(step("save_page"))).toBe(true);
    expect(stepEndsChain(step("find_forward"))).toBe(true);
    expect(stepEndsChain(step("scroll_down"))).toBe(false);
  });
});

describe("a chain in a : binding", () => {
  test("a chained binding is one cmdline.run binding with the whole line", () => {
    const km = compileKeymap({
      modal: { normal: { "<C-p>": ":wsnext | tabrename WS-Browse | tabline" } },
    });
    const action = km.trie("normal").children.get("ctrl+p")?.action;
    expect(action).toMatchObject({
      id: "cmdline.run",
      line: "wsnext | tabrename WS-Browse | tabline",
      group: "Commands",
      description: ":wsnext | tabrename WS-Browse | tabline",
    });
    expect(km.commands()).toEqual([
      {
        line: ":wsnext | tabrename WS-Browse | tabline",
        bindings: ["ctrl+p"],
        name: ":wsnext | tabrename WS-Browse | tabline",
      },
    ]);
  });

  test("a bad step in a binding is a KeymapError at the binding's path with a suggestion", () => {
    let err: unknown;
    try {
      compileKeymap({ modal: { normal: { "<C-p>": ":wsnext | tabrenme X" } } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(KeymapError);
    if (!(err instanceof KeymapError)) throw err;
    expect(err.path).toBe('modal.normal."<C-p>"');
    expect(err.detail).toBe('step 2 (:tabrenme X): not a command: "tabrenme"');
    expect(err.suggestion).toBe("tabrename");
    expect(() => compileKeymap({ modal: { normal: { "<C-p>": ":wsnext |" } } })).toThrow(
      'modal.normal."<C-p>": empty command in a chain',
    );
  });

  test("the overlay's Commands row shows the whole chain", () => {
    const km = compileKeymap({
      modal: { normal: { "<C-p>": ":wsnext | tabrename WS-Browse | tabline" } },
    });
    expect(bindingTable(km).filter((r) => r.group === "Commands")).toEqual([
      expect.objectContaining({
        id: "cmdline.run",
        description: ":wsnext | tabrename WS-Browse | tabline",
        bindings: ["ctrl+p"],
      }),
    ]);
  });
});

describe("the typed line", () => {
  test("completion works on the step after the last separator", () => {
    const { word, candidates } = completeCommandLine(":wsnext | tabre");
    expect(word).toBe("tabre");
    expect(candidates[0]).toMatchObject({ value: ":wsnext | tabrename", label: "tabrename" });
    // Arguments complete after the separator too, and the earlier steps stay as they are.
    expect(completeCommandLine("wsnext | theme d").candidates.map((c) => c.value)).toEqual([
      "wsnext | theme dark",
    ]);
    // A line that ends in a separator lists the commands, with a space put after it.
    expect(completeCommandLine("wsnext |").candidates[0]?.value).toMatch(/^wsnext \| \S/);
    // A bar inside a word is not a separator.
    expect(completeCommandLine("tabnew a|tabre").candidates).toEqual([]);
  });

  test("history keeps a typed chain as one entry, as typed", () => {
    const h = pushHistory(createHistory(), " wsnext | tabline ");
    expect(h.entries).toEqual(["wsnext | tabline"]);
  });

  test("history checks a pasted line of many steps quickly", () => {
    const line = Array.from({ length: 10_000 }, (_, i) => `zzq${i}`).join(" | ");
    const start = performance.now();
    expect(pushHistory(createHistory(), line).entries).toEqual([line]);
    expect(performance.now() - start).toBeLessThan(budget(500));
  });

  test("history never keeps a line with an :api token step", () => {
    for (const line of [
      "tabline | api token gh",
      "api token gh | tabline",
      "tabline | ap token x",
      ":::Ap  TOKEN x | tabnew",
      // Vim's bar without spaces is one command's text, and still never kept.
      "tabnew|api token SECRET",
      "tabnew |:api token SECRET",
    ]) {
      expect(pushHistory(createHistory(), line).entries, line).toEqual([]);
    }
  });
});

describe("agents and chains", () => {
  test("vimma_keys refuses a key the user bound to a chain, and the default keymap binds none", () => {
    const user = compileKeymap({ modal: { normal: { "<C-p>": ":wsnext | tabline" } } });
    const bound = user.trie("normal").children.get("ctrl+p")?.action;
    expect(bound?.id).toBe("cmdline.run");
    expect(refusalReason(bound!.id)).toBe("the command line is the user's");
    // vimma_keys reads Vimma's defaults, never the user's keymap: ctrl+p is not the chain there.
    const r = parseAgentKeys("<C-p>");
    expect(r.ok).toBe(false);
    expect(bindingTable(compileKeymap()).some((row) => row.id === "cmdline.run")).toBe(false);
    expect(refusalReason("command.open")).toBe("the command line is the user's");
  });
});
