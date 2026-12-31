// docs/specs/command-chains.md, step 2: a `[commands]` table of config.toml names a chain.
import { describe, test, expect } from "vitest";
import { completeCommandLine, parseChain } from "../src/keys/cmdline.ts";
import { compileKeymap, KeymapError, withSiteUnbinds } from "../src/keys/keymap.ts";
import { parseConfig, reloadConfig, TOP_KEYS } from "../src/config/config.ts";
import { configTables, DEFAULT_CONFIG } from "../src/config/defaults.ts";
import { bindingTable } from "../src/ui/help.ts";
import { parseAgentKeys, refusalReason } from "../src/agent/agent-keys.ts";

import type { ChainResult } from "../src/keys/cmdline.ts";

const browse = "wsnext | tabrename WS-Browse | tabline";
const commands = Object.freeze({ browse });

/** The steps a line runs, as `command text` (text left out when there is none). */
const steps = (line: string, options: Parameters<typeof parseChain>[1] = { commands }) => {
  const r = parseChain(line, options);
  if (r.kind !== "run") throw new Error(`${line} parsed as ${JSON.stringify(r)}`);
  return r.steps.map((s) => (s.text === undefined ? s.command : `${s.command} ${s.text}`));
};

/** The error a line gives; throws when it gives none. */
const chainError = (line: string, options: Parameters<typeof parseChain>[1] = { commands }) => {
  const r: ChainResult = parseChain(line, options);
  if (r.kind !== "error") throw new Error(`${line} parsed as ${r.kind}`);
  return r.error;
};

/** The errors config.toml text gives, as `path: message`. */
const errors = (text: string) => {
  const r = parseConfig(text);
  expect(r.config, "the file was refused").toBeNull();
  return r.errors.map((e) => `${e.path}: ${e.message}`);
};

describe("a named command runs its chain", () => {
  test("a [commands] name runs its chain from the line, a binding and a step", () => {
    const browseSteps = ["wsnext", "tabrename WS-Browse", "tabline"];
    expect(steps("browse")).toEqual(browseSteps);
    expect(steps(":browse")).toEqual(browseSteps);
    expect(steps("BROWSE")).toEqual(browseSteps);
    expect(steps("tabline | browse | wsprev")).toEqual(["tabline", ...browseSteps, "wsprev"]);

    const r = parseConfig(
      `[commands]\nbrowse = "${browse}"\n\n[modal.normal]\n"<C-p>" = ":browse"\n`,
    );
    expect(r.errors).toEqual([]);
    expect(r.config?.commands).toEqual({ browse });
    const action = r.keymap!.trie("normal").children.get("ctrl+p")?.action;
    expect(action).toMatchObject({ id: "cmdline.run", line: "browse", group: "Commands" });
    expect(r.keymap!.userCommands()).toEqual({ browse });
    // The overlay lists the key in Commands, as any `:` binding.
    expect(bindingTable(r.keymap!).filter((row) => row.group === "Commands")).toEqual([
      expect.objectContaining({ id: "cmdline.run", description: ":browse", bindings: ["ctrl+p"] }),
    ]);
    // A chained binding may use the name as one of its steps.
    const km = compileKeymap({ commands, modal: { normal: { "<C-o>": ":tabline | browse" } } });
    expect(km.trie("normal").children.get("ctrl+o")?.action?.line).toBe("tabline | browse");
  });

  test("without the table the name is not a command, and a reload replaces the names", () => {
    expect(chainError("browse", {}).message).toBe('not a command: "browse"');
    const first = reloadConfig(null, `[commands]\nbrowse = "tabline"\n`);
    expect(first.active.keymap.userCommands()).toEqual({ browse: "tabline" });
    const second = reloadConfig(first.active, `[commands]\nother = "wsnext"\n`);
    expect(second.active.keymap.userCommands()).toEqual({ other: "wsnext" });
    // A refused file keeps the names last loaded, with the rest of that config.
    const kept = reloadConfig(second.active, `[commands]\nBad = "wsnext"\n`);
    expect(kept.kept).toBe(true);
    expect(kept.active.keymap.userCommands()).toEqual({ other: "wsnext" });
    // `:siteunbind`'s keymap keeps the names.
    const extra = new Map([["example.com", ["j"]]]);
    expect(withSiteUnbinds(second.active.keymap, extra).userCommands()).toEqual({
      other: "wsnext",
    });
  });

  test("a built-in abbreviation wins over a user command's prefix", () => {
    const mine = { browse: "tabline", bookmine: "wsnext", tabzz: "wsprev" };
    // `:bo` has abbreviated :bookmark since it came; a name of yours never changes that.
    expect(steps("bo", { commands: mine })).toEqual(["bookmark"]);
    expect(steps("bookm", { commands: mine })).toEqual(["bookmark"]);
    // No built-in command starts with `br` or `bookmi`: the abbreviation is yours.
    expect(steps("br", { commands: mine })).toEqual(["tabline"]);
    expect(steps("bookmi", { commands: mine })).toEqual(["wsnext"]);
    // A name typed in full is yours even where it abbreviates a built-in command (behaviour 16),
    // and the built-in keeps its full name.
    expect(steps("bo", { commands: { bo: "tabline" } })).toEqual(["tabline"]);
    expect(steps("bookmark", { commands: { bo: "tabline" } })).toEqual(["bookmark"]);
    expect(parseConfig(`[commands]\nbo = "tabline"\n`).errors).toEqual([]);
    // Two names of yours that both start with the word are ambiguous.
    const two = { browse: "tabline", brew: "wsnext" };
    expect(chainError("br", { commands: two })).toMatchObject({
      code: "ambiguous-command",
      message: 'ambiguous command "br": brew, browse',
    });
    expect(steps("bre", { commands: two })).toEqual(["wsnext"]);
  });

  test("a user command with an argument is refused", () => {
    expect(chainError("browse x")).toMatchObject({
      code: "unexpected-argument",
      message: ":browse takes no argument",
    });
    expect(chainError("tabline | browse x").message).toBe(
      "step 2 (:browse x): :browse takes no argument",
    );
  });

  test("a step naming a user command does not run another user command's steps", () => {
    // The host parses a named command's line without the names, so it cannot reach another.
    const r = parseChain("outer", { commands: { outer: "inner", inner: "tabline" } });
    expect(r).toMatchObject({ kind: "error" });
    if (r.kind !== "error") return;
    expect(r.error.message).toBe(":outer: :inner is a name in [commands]; one cannot run another");
  });
});

describe("the 16-command limit", () => {
  test("a line runs at most 16 commands, counting each named command's steps", () => {
    const sixteen = Array.from({ length: 16 }, () => "tabline").join(" | ");
    const big = { big: sixteen, two: "tabline | wsnext" };
    expect(steps("big", { commands: big })).toHaveLength(16);
    expect(chainError("big | tabline", { commands: big })).toMatchObject({
      code: "chain-too-long",
      message: "a chain runs at most 16 commands; this one has 17 with its named ones",
    });
    const eight = Array.from({ length: 8 }, () => "two").join(" | ");
    expect(steps(eight, { commands: big })).toHaveLength(16);
    expect(chainError(`${eight} | two`, { commands: big }).code).toBe("chain-too-long");
    // A binding of too many is refused when config.toml loads.
    expect(
      errors(`[commands]\nbig = "${sixteen}"\n\n[modal.normal]\n"<C-p>" = ":big | tabline"\n`),
    ).toEqual([
      'modal.normal."<C-p>": a chain runs at most 16 commands; this one has 17 with its named ones',
    ]);
  });
});

describe("[commands] in config.toml", () => {
  test("is a top-level table, empty by default, and in the :config template", () => {
    expect(TOP_KEYS).toContain("commands");
    expect(DEFAULT_CONFIG.commands).toEqual({});
    expect(parseConfig("").config?.commands).toEqual({});
    const table = configTables().find((t) => t.name === "commands");
    expect(table?.lines.join("\n")).toContain("# [commands]");
    expect(table?.lines.join("\n")).toContain(`# browse = "${browse}"`);
  });

  test("a name with an upper-case letter, a leading digit or 33 characters is a config error", () => {
    const rule =
      "a command's name is 1 to 32 lower-case letters, digits and _, starting with a letter";
    const long = "a".repeat(33);
    expect(
      errors(
        `[commands]\nBrowse = "tabline"\n1st = "tabline"\n"a-b" = "tabline"\n${long} = "tabline"\n`,
      ),
    ).toEqual([
      `commands.Browse: ${rule}`,
      `commands.1st: ${rule}`,
      `commands.a-b: ${rule}`,
      `commands.${long}: ${rule}`,
    ]);
    expect(
      parseConfig(`[commands]\n${"a".repeat(32)} = "tabline"\nx_1 = "wsnext"\n`).errors,
    ).toEqual([]);
  });

  test("a value that is not a string, or a table that is not one, is a config error", () => {
    expect(errors(`[commands]\nbrowse = 1\n`)).toEqual([
      "commands.browse: expected a command line, got an integer",
    ]);
    expect(errors(`commands = "browse"\n`)).toEqual(["commands: expected a table, got a string"]);
  });

  // Behaviour 15 (since changed): a newer Vimma's command must not cost the rest of the file.
  test("a name equal to a command, an alias or an action name is skipped with a warning", () => {
    const r = parseConfig(
      `[commands]\ntabnew = "tabline"\nquit = "tabline"\nnext_tab = "tabline"\n` +
        `browse = "wsnext"\n\n[modal.normal]\n"<C-p>" = ":browse"\n`,
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => `${w.path} (line ${w.line}): ${w.message}`)).toEqual([
      'commands.tabnew (line 2): "tabnew" is Vimma\'s command :tabnew; rename it: skipped',
      'commands.quit (line 3): "quit" is Vimma\'s command :q (as :quit); rename it: skipped',
      'commands.next_tab (line 4): "next_tab" is the name of Vimma\'s action next_tab; rename it: skipped',
    ]);
    expect(r.config?.commands).toEqual({ browse: "wsnext" });
    expect(r.keymap?.userCommands()).toEqual({ browse: "wsnext" });
    expect(r.config?.modal["normal"]).toEqual({ "<C-p>": ":browse" });
  });

  // A key or a chain meant for the user's own command must never start a built-in of that name.
  test("a binding or a chain that runs a skipped name is left out with a warning", () => {
    const r = parseConfig(
      [
        "[commands]",
        'version = "tabline"',
        'outer = "wsnext | version"',
        'kept = "wsnext"',
        "",
        "[modal.normal]",
        '"<C-p>" = ":version"',
        '"<C-o>" = ":outer"',
        '"<C-y>" = ":tabline | version"',
        '"<C-k>" = ":kept"',
        "",
        "[modal.insert]",
        '"<C-p>" = ":version"',
      ].join("\n"),
    );
    expect(r.errors).toEqual([]);
    expect(r.warnings.map((w) => `${w.path} (line ${w.line}): ${w.message}`)).toEqual([
      'commands.version (line 2): "version" is Vimma\'s command :version; rename it: skipped',
      "commands.outer (line 3): runs :version, which is now Vimma's command :version; " +
        "it is left out",
      'modal.normal."<C-p>" (line 7): runs :version, which is now Vimma\'s command :version; ' +
        "it is unbound",
      'modal.normal."<C-o>" (line 8): runs :outer, which was left out; it is unbound',
      'modal.normal."<C-y>" (line 9): runs :version, which is now Vimma\'s command :version; ' +
        "it is unbound",
      'modal.insert."<C-p>" (line 13): runs :version, which is now Vimma\'s command :version; ' +
        "it is unbound",
    ]);
    expect(r.keymap?.userCommands()).toEqual({ kept: "wsnext" });
    expect(r.config?.modal["normal"]).toEqual({ "<C-k>": ":kept" });
    expect(r.config?.modal["insert"]).toEqual({});
    // Typed, the name is Vimma's command.
    expect(parseChain("version", { commands: r.keymap?.userCommands() ?? {} }).kind).toBe("run");
  });

  // A short form of a skipped name, or of a line left out for one, ran the user's own command too.
  test("a binding that runs a skipped name by a short form is left out with a warning", () => {
    const cases: [string, string, string][] = [
      [
        'feature = "tabline"',
        ":feat",
        "runs :feature (as :feat), which is now Vimma's command :feature",
      ],
      [
        'report_bug = "tabline"',
        ":report_b",
        "runs :report_bug (as :report_b), which is now the name of Vimma's action report_bug",
      ],
      [
        'version = "tabline"\nouterchain = "wsnext | version"',
        ":outerch",
        "runs :outerchain (as :outerch), which was left out",
      ],
    ];
    for (const [commands, line, message] of cases) {
      const r = parseConfig(`[commands]\n${commands}\n\n[modal.normal]\n"<C-p>" = "${line}"\n`);
      expect(r.errors, line).toEqual([]);
      const binding = r.warnings.find((w) => w.path === 'modal.normal."<C-p>"');
      expect(binding?.message, line).toBe(`${message}; it is unbound`);
    }
  });

  describe("what a skipped name leaves alone, and what it still catches", () => {
    const SKIPPED = 'commands.version: "version" is Vimma\'s command :version; rename it: skipped';
    const clash = (...lines: string[]) =>
      parseConfig(["[commands]", 'version = "tabline"', ...lines].join("\n") + "\n");
    const warned = (r: ReturnType<typeof parseConfig>) =>
      r.warnings.map((w) => `${w.path}: ${w.message}`);

    test("a line whose first step is the skipped name without a colon is left out", () => {
      expect(warned(clash('outer = "version"'))).toEqual([
        SKIPPED,
        "commands.outer: runs :version, which is now Vimma's command :version; it is left out",
      ]);
    });

    // `vers` was Vimma's :version before the clash too (a built-in's short form wins), so the
    // line never meant the user's command and keeps running what it ran.
    test("a short form that already ran Vimma's command is kept", () => {
      const r = clash('outer = "vers"');
      expect(warned(r)).toEqual([SKIPPED]);
      expect(r.keymap?.userCommands()).toEqual({ outer: "vers" });
    });

    test("a binding that is an action name, not a command line, is kept", () => {
      const r = clash("[modal.normal]", '"<C-x>" = "version"');
      expect(warned(r)).toEqual([SKIPPED]);
      expect(r.config?.modal["normal"]).toEqual({ "<C-x>": "version" });
    });

    test("values that are no command line keep their own errors", () => {
      expect(errors(["[commands]", 'version = "tabline"', "n = 5"].join("\n"))).toEqual([
        "commands.n: expected a command line, got an integer",
      ]);
      expect(
        errors(["[commands]", 'version = "tabline"', "[modal.normal]", '"<C-x>" = 5'].join("\n")),
      ).toEqual(['modal.normal."<C-x>": expected an action name']);
      expect(
        errors(["[commands]", 'version = "tabline"', "[modal.normal]", '"<C-x>" = ":"'].join("\n")),
      ).toEqual(['modal.normal."<C-x>": expected a command after :']);
    });
  });

  // The decision's promise: what parsed with the user's names never refuses the file once one is
  // skipped, whichever form of the name a key or a chain uses.
  test("no short form of a skipped name refuses the file", () => {
    for (const name of ["feature", "version", "report_bug", "request_feature", "tabnew"]) {
      const commands = { [name]: "tabline", outerchain: `wsnext | ${name}` };
      const written = `[commands]\n${name} = "tabline"\nouterchain = "wsnext | ${name}"\n`;
      for (const target of [name, "outerchain"]) {
        for (let n = 1; n <= target.length; n++) {
          for (const line of [target.slice(0, n), `tabline | ${target.slice(0, n)}`]) {
            if (parseChain(line, { commands }).kind === "error") continue;
            const r = parseConfig(`${written}\n[modal.normal]\n"<C-p>" = ":${line}"\n`);
            expect(r.errors, `${name}: :${line}`).toEqual([]);
          }
        }
      }
    }
  });

  test("a user command that names a user command is a config error", () => {
    expect(errors(`[commands]\nouter = "tabline | inner"\ninner = "wsnext"\n`)).toEqual([
      "commands.outer: step 2 (:inner): :inner is a name in [commands]; one cannot run another",
    ]);
    // An abbreviation of a name counts too, and so does the command's own name.
    expect(errors(`[commands]\nouter = "inn"\ninner = "wsnext"\n`)).toEqual([
      "commands.outer: :inner is a name in [commands]; one cannot run another",
    ]);
    expect(errors(`[commands]\nloop = "loop"\n`)).toEqual([
      "commands.loop: :loop is a name in [commands]; one cannot run another",
    ]);
  });

  test("a user command's bad step is a config error at its key", () => {
    const r = parseConfig(`[commands]\nbrowse = "wsnext | tabrenme X"\n`);
    expect(r.config).toBeNull();
    expect(r.errors).toEqual([
      expect.objectContaining({
        path: "commands.browse",
        line: 2,
        message: 'step 2 (:tabrenme X): not a command: "tabrenme"',
        suggestion: "tabrename",
      }),
    ]);
    expect(errors(`[commands]\nbrowse = ""\n`)).toEqual(["commands.browse: expected a command"]);
    expect(errors(`[commands]\nbrowse = "wsnext |"\n`)).toEqual([
      "commands.browse: empty command in a chain",
    ]);
    const seventeen = Array.from({ length: 17 }, () => "tabline").join(" | ");
    expect(errors(`[commands]\nbrowse = "${seventeen}"\n`)).toEqual([
      "commands.browse: a chain runs at most 16 commands; this one has 17",
    ]);
    const sixteen = Array.from({ length: 16 }, () => "tabline").join(" | ");
    expect(parseConfig(`[commands]\nbrowse = "${sixteen}"\n`).errors).toEqual([]);
  });

  test("a binding to a name the table does not have is a config error at the binding", () => {
    expect(errors(`[modal.normal]\n"<C-p>" = ":browse"\n`)).toEqual([
      'modal.normal."<C-p>": not a command: "browse"',
    ]);
    let err: unknown;
    try {
      compileKeymap({ commands, modal: { normal: { "<C-p>": ":browse now" } } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(KeymapError);
    expect((err as KeymapError).detail).toBe(":browse takes no argument");
  });
});

describe("completion", () => {
  test("completion lists a user command with its definition", () => {
    const { candidates } = completeCommandLine("bro", { commands });
    expect(candidates[0]).toEqual({ value: "browse", kind: "command", description: browse });
    // After a separator too, with the earlier steps kept.
    expect(completeCommandLine("tabline | bro", { commands }).candidates[0]).toMatchObject({
      value: "tabline | browse",
      label: "browse",
      description: browse,
    });
    // Without the names, nothing of theirs is listed.
    expect(completeCommandLine("browse").candidates.map((c) => c.value)).not.toContain("browse");
  });
});

describe("agents and named commands", () => {
  test("vimma_keys refuses a key bound to a named command, and never reads [commands]", () => {
    const km = compileKeymap({ commands, modal: { normal: { "<C-p>": ":browse" } } });
    const bound = km.trie("normal").children.get("ctrl+p")?.action;
    expect(bound?.id).toBe("cmdline.run");
    expect(refusalReason(bound!.id)).toBe("the command line is the user's");
    // The agents' keys parse over Vimma's defaults, which name no command of the user's.
    expect(parseAgentKeys("<C-p>").ok).toBe(false);
    expect(compileKeymap().userCommands()).toEqual({});
  });
});
