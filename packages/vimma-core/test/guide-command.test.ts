// docs/specs/agent-help.md, behaviours 3 to 6 and decisions 19 and 24 (delivery 2): `:help <words>`
// and `:guide [words]` on the command line, and both gone but `:help` alone while the feature's
// pref hides `help.guide`.
import { describe, expect, test } from "vitest";
import {
  completeCommandLine,
  guideTyped,
  parseChain,
  parseCommandLine,
} from "../src/keys/cmdline.ts";
import { getAction } from "../src/keys/actions.ts";

const run = (command: string, id: string, text?: string) => ({
  kind: "run",
  command,
  action: { id },
  ...(text !== undefined ? { text } : {}),
});

/** What the host passes while the feature is off (vimma.feature.agent_help). */
const off = { hidden: ["help.guide"] };

describe(":help and :guide", () => {
  test("help_without_words_shows_the_key_list", () => {
    expect(parseCommandLine(":help")).toEqual(run("help", "help.show"));
    expect(parseCommandLine(":h")).toEqual(run("help", "help.show"));
    expect(parseCommandLine(":help", off)).toEqual(run("help", "help.show"));
  });

  test("help with words opens the guide's section", () => {
    expect(parseCommandLine(":help rename workspace")).toEqual(
      run("help", "help.guide", "rename workspace"),
    );
    expect(parseCommandLine(":h zoom")).toEqual(run("help", "help.guide", "zoom"));
    expect(parseCommandLine(":guide rename workspace")).toEqual(
      run("guide", "help.guide", "rename workspace"),
    );
  });

  test("guide_without_words_opens_the_contents", () => {
    expect(parseCommandLine(":guide")).toEqual(run("guide", "help.guide"));
  });

  test("the guide's action has a name and no default key", () => {
    expect(getAction("guide")).toMatchObject({ id: "help.guide", group: "Help" });
  });

  test("while the feature is off, :help takes no words and :guide does not exist", () => {
    expect(parseCommandLine(":help rename workspace", off)).toMatchObject({
      kind: "error",
      error: { code: "unexpected-argument", message: ":help takes no argument" },
    });
    expect(parseCommandLine(":guide", off)).toMatchObject({
      kind: "error",
      error: { code: "unknown-command" },
    });
    expect(parseCommandLine(":guide zoom", off)).toMatchObject({
      kind: "error",
      error: { code: "unknown-command" },
    });
    expect(parseCommandLine(":guide", off)).toMatchObject({ kind: "error" });
    // A chain stops before anything runs (command-chains behaviour 2).
    expect(parseChain(":tabnew | help zoom", off)).toMatchObject({ kind: "error" });
    const words = completeCommandLine(":gui", off).candidates.map((c) => c.value);
    expect(words).not.toContain("guide");
    expect(completeCommandLine(":gui").candidates.map((c) => c.value)).toContain("guide");
    expect(completeCommandLine(":hel", off).candidates.map((c) => c.value)).toContain("help");
  });
});

describe("completion of the guide's sections (behaviour 4)", () => {
  const sections = [
    { name: "Rename a workspace", path: "Workspaces" },
    { name: "Workspaces", path: "" },
    { name: "Known limits › Copy mode", path: "Known limits" },
  ];

  test("help_command_completes_sections_best_first", () => {
    const found = completeCommandLine(":help rename wo", { args: { guide: sections } });
    expect(found.candidates).toEqual([
      {
        value: "help Rename a workspace",
        kind: "argument",
        description: "Workspaces",
        label: "Rename a workspace",
      },
      { value: "help Workspaces", kind: "argument", description: "the guide", label: "Workspaces" },
      {
        value: "help Known limits › Copy mode",
        kind: "argument",
        description: "Known limits",
        label: "Known limits › Copy mode",
      },
    ]);
    const guide = completeCommandLine(":guide zoo", { args: { guide: sections } }).candidates;
    expect(guide.map((c) => c.value)[0]).toBe("guide Rename a workspace");
    expect(completeCommandLine(":h zoo", { args: { guide: sections } }).candidates[0]?.value).toBe(
      "h Rename a workspace",
    );
  });

  test("at most ten sections", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ name: `S${i}`, path: "" }));
    expect(completeCommandLine(":help s", { args: { guide: many } }).candidates).toHaveLength(10);
  });

  test("nothing while the feature is off", () => {
    expect(completeCommandLine(":help rename", { ...off, args: { guide: sections } })).toEqual({
      word: "help",
      candidates: [],
    });
  });

  test("guideTyped gives the words after :help or :guide, else null", () => {
    expect(guideTyped(":help rename wo")).toBe("rename wo");
    expect(guideTyped("h  zoom")).toBe("zoom");
    expect(guideTyped(":guide ")).toBe("");
    expect(guideTyped(":tabnew | guide tab line")).toBe("tab line");
    expect(guideTyped(":help")).toBeNull();
    expect(guideTyped(":helpx rename")).toBeNull();
    expect(guideTyped(":tabnew rename")).toBeNull();
    expect(guideTyped(":help zoom", off.hidden)).toBeNull();
  });
});
