// Texts that name a key ask the keymap in force (docs/specs/unbind-all.md behaviour 11): with the
// defaults they read as they always have, and with a key unbound they name the user's key, the
// action's `:` command, or no key, never a default that no longer works.
import { describe, test, expect } from "vitest";
import { compileKeymap } from "../src/keys/keymap.ts";
import { completeCommandLine } from "../src/keys/cmdline.ts";
import {
  addonsHow,
  bookmarksPanelHint,
  candidateKeys,
  helpEmptyText,
  helpPlaceholder,
  outlineHint,
  sidePanelHint,
  workspaceNeighbours,
} from "../src/ui/key-hints.ts";
import { statusAnnouncement } from "../src/ui/statusbar.ts";
import { agentEndsIt, grantNotice, moreNotice, planNotice } from "../src/agent/agent-prompt.ts";
import { migrationNotice } from "../src/ui/bookmarks-toolbar.ts";
import { addonRefusal } from "../src/ui/addon-run.ts";

const DEFAULTS = compileKeymap();
const OFF = compileKeymap({ unbind: { all: true } });

describe("key hints follow the keymap", () => {
  test("keysIn lists an action's keys in one mode, and howToRun falls back to its command", () => {
    expect(DEFAULTS.keysIn("index_close", "index")).toEqual(["tab", "esc", "ctrl+[", "q"]);
    expect(DEFAULTS.keysIn("index_close", "normal")).toEqual([]);
    expect(DEFAULTS.howToRun("toggle_bookmarks")).toBe("ctrl+b shift+b");
    expect(OFF.howToRun("toggle_bookmarks")).toBe(":bookmarks");
    expect(OFF.howToRun("agent_prompt")).toBeNull();
    const own = compileKeymap({ unbind: { all: true }, keys: { toggle_bookmarks: ["alt+b"] } });
    expect(own.howToRun("toggle_bookmarks")).toBe("alt+b");
  });

  test("the side panel's footer and header", () => {
    expect(sidePanelHint(DEFAULTS)).toBe(
      "j/k move, 4j · gg G 12G jump · Enter or 4 Enter go · space mark, Enter splits or unsplits · V mark range · x close tab · m move tab · Esc close",
    );
    expect(sidePanelHint(OFF)).toBe("Esc close");
    const own = compileKeymap({
      unbind: { all: true },
      modal: { panel: { n: "panel.down", e: "panel.up", "<C-c>": "panel.close" } },
    });
    expect(sidePanelHint(own)).toBe("n/e move, 4n · ctrl+c close");
    expect(workspaceNeighbours(DEFAULTS, "1:a", "3:c")).toBe("ctrl+b ( 1:a · ctrl+b ) 3:c");
    expect(workspaceNeighbours(OFF, "1:a", "3:c")).toBe("");
  });

  // Each key is named with what it does (#2758), not grouped under one word.
  test("the bookmarks panel's and the PDF outline's footers", () => {
    expect(bookmarksPanelHint(DEFAULTS)).toBe(
      "j/k move, 4j · gg G jump · h/l fold · Enter open · space mark, Enter or t opens the marked · V mark range · t new tab · w open in a workspace · s split right · S split below · a add page · A add folder · r rename · m move to folder · d delete · y copy URL · / filter · Esc close",
    );
    expect(bookmarksPanelHint(OFF)).toBe("Esc close");
    expect(outlineHint(DEFAULTS)).toBe(
      "j/k move · gg G jump · h/l fold · zC/zO fold subtree · H/L fold all · Enter go · / filter · Tab or Esc close",
    );
    expect(outlineHint(OFF)).toBe("Tab or Esc close");
  });

  test("the help overlay's filter placeholder and empty-result line", () => {
    expect(helpPlaceholder(DEFAULTS)).toBe("/ to filter, Esc to close");
    expect(helpPlaceholder(OFF)).toBe("Esc to close");
    expect(helpEmptyText(DEFAULTS, " zz ")).toBe(
      'No binding matches "zz" · commands: Esc, then : and Tab',
    );
    const own = compileKeymap({
      unbind: { all: true },
      modal: { normal: { ";": "command.open" }, help: { q: "help.close" } },
    });
    expect(helpEmptyText(own, "zz")).toBe('No binding matches "zz" · commands: q, then ; and Tab');
  });

  test("the agent request line and the grant notices", () => {
    const key = (k: typeof DEFAULTS) => k.howToRun("agent_prompt");
    const said = (agentKey: string | null) =>
      statusAnnouncement(
        { mode: "normal", notFound: null },
        {
          mode: "normal",
          agentWaiting: 1,
          agentKey,
        },
      ).text;
    expect(said(key(DEFAULTS))).toBe("Agent request waiting: ctrl+b shift+a to answer");
    expect(said(key(OFF))).toBe("Agent request waiting");
    expect(agentEndsIt(key(DEFAULTS))).toBe("ctrl+b shift+a ends it");
    expect(agentEndsIt(key(OFF))).toBe(":mcp revoke ends it");
    const q = {
      tool: "vimma_open",
      what: { service: "s", method: "POST", url: "https://a.example/" },
    };
    const length = { minutes: 10, capped: false };
    for (const text of [
      grantNotice(q as never, length, 0, null),
      grantNotice(q as never, null, 0, null),
      planNotice(q as never, length, 0, null),
      moreNotice(q as never, null),
    ]) {
      expect(text).toContain("(:mcp revoke ends it)");
      expect(text).not.toContain("ctrl+b");
    }
    expect(grantNotice(q as never, length, 0, "alt+a")).toContain("(alt+a ends it)");
  });

  test("the bookmarks toolbar and add-on notices", () => {
    expect(migrationNotice(DEFAULTS.howToRun("toggle_bookmarks"))).toBe(
      "bookmarks toolbar hidden: ctrl+b shift+b opens your bookmarks; " +
        ":bookmarkstoolbar show brings it back",
    );
    expect(migrationNotice(OFF.howToRun("toggle_bookmarks"))).toBe(
      "bookmarks toolbar hidden: :bookmarks opens your bookmarks; " +
        ":bookmarkstoolbar show brings it back",
    );
    expect(addonsHow(DEFAULTS)).toBe("ctrl+b e");
    expect(addonsHow(OFF)).toBe(":addons");
    expect(addonRefusal("disabled", "uBlock", addonsHow(OFF))).toBe(
      "uBlock is disabled (x in :addons enables it)",
    );
    expect(addonRefusal("private", "uBlock", addonsHow(DEFAULTS))).toBe(
      "uBlock is not allowed in private windows (P in ctrl+b e)",
    );
  });
});

// The `:` list names each candidate's keys (#2858), so that finding a command by name also
// teaches its key: the keys of normal mode, where the line opens, as the keymap in force has them.
describe("the command line's completion names each candidate's keys", () => {
  const row = (keymap: ReturnType<typeof compileKeymap>, line: string, value: string) => {
    const c = completeCommandLine(line, { commands: keymap.userCommands() }).candidates.find(
      (x) => (x.label ?? x.value) === value,
    );
    expect(c, `a candidate ${value} for ${line}`).toBeDefined();
    return candidateKeys(keymap, c!);
  };

  test("a command and an action name show their default keys, at most three", () => {
    expect(row(DEFAULTS, "tabn", "tabnew")).toEqual(["ctrl+b c", "ctrl+t", "t"]);
    expect(row(DEFAULTS, "split_v", "split_vertical")).toEqual(["ctrl+b v"]);
    expect(row(DEFAULTS, "q", "q")).toEqual(row(DEFAULTS, "quit", "quit"));
    const many = compileKeymap({ keys: { new_tab: ["alt+1", "alt+2", "alt+3", "alt+4"] } });
    expect(row(many, "tabn", "tabnew")).toEqual(["alt+1", "alt+2", "alt+3"]);
    const moves = compileKeymap({ keys: { split_vertical: ["alt+1", "alt+2", "alt+3", "alt+4"] } });
    expect(row(moves, "split_v", "split_vertical")).toEqual(["alt+1", "alt+2", "alt+3"]);
  });

  test("the keys follow a remap, the prefix and the leader", () => {
    const own = compileKeymap({
      keys: { prefix: "ctrl+a", new_tab: ["<leader>n", "prefix+c"] },
      modal: { leader: "alt+shift+l" },
    });
    // `t` is new_tab's [modal.normal] key, which [keys] leaves as it is.
    expect(row(own, "tabn", "tabnew")).toEqual(["alt+shift+l n", "ctrl+a c", "t"]);
    expect(row(OFF, "tabn", "tabnew")).toEqual([]);
  });

  test("a `:` binding counts for the command it runs, and for a [commands] name", () => {
    const bound = compileKeymap({
      commands: { home: "tabnew" },
      modal: { normal: { "<C-S-y>": ":tabline", "<C-S-h>": ":home" } },
    });
    expect(row(bound, "tabl", "tabline")).toEqual(["ctrl+shift+y"]);
    expect(row(bound, "hom", "home")).toEqual(["ctrl+shift+h"]);
  });

  test("a command whose key would do something else, and an argument, show none", () => {
    // :about opens about:vimma; new_tab's keys open an empty tab.
    expect(row(DEFAULTS, "abou", "about")).toEqual([]);
    // :open needs its address; open_url's key would ask for one.
    expect(
      candidateKeys(compileKeymap({ keys: { open_url: ["alt+o"] } }), {
        value: "open",
        kind: "command",
        description: "",
      }),
    ).toEqual([]);
    expect(row(DEFAULTS, "theme d", "dark")).toEqual([]);
    // After a separator the step's own command is looked up, not the whole line.
    expect(row(DEFAULTS, "tabline | tabn", "tabnew")).toEqual(["ctrl+b c", "ctrl+t", "t"]);
  });
});
