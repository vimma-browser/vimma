// Texts that name a key ask the keymap in force (docs/specs/unbind-all.md behaviour 11): with the
// defaults they read as they always have, and with a key unbound they name the user's key, the
// action's `:` command, or no key, never a default that no longer works.
import { describe, test, expect } from "vitest";
import { compileKeymap } from "../src/keys/keymap.ts";
import {
  addonsHow,
  bookmarksPanelHint,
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
