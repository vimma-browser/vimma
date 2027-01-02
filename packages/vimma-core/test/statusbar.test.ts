import { describe, test, expect } from "vitest";
import * as fc from "fast-check";
import {
  WORKSPACE_COLOR_TOKENS,
  displayUrl,
  revealMs,
  startsReveal,
  statusbarShows,
  fitStatus,
  securityFromState,
  sharingCues,
  truncateUrl,
  statusAnnouncement,
  statusSegments,
  statusWidth,
  textWidth,
  truncate,
} from "../src/ui/statusbar.ts";
import { THEME_TOKENS } from "../src/config/theme.ts";
import { hintKey, hintStatus, startHints } from "../src/page/hints.ts";
import { parseKey } from "../src/keys/keys.ts";
import { MODES } from "../src/keys/modes.ts";
import { popupCue } from "../src/ui/popups.ts";
import { NOTICE_BASE_MS } from "../src/ui/notice.ts";

import type {
  Announced,
  Segment,
  SecurityLevel,
  StatusInput,
  UrlOrigin,
} from "../src/ui/statusbar.ts";

/** The bar for `input` in `width` columns: its segments, fitted. */
const renderBar = (input: Parameters<typeof statusSegments>[0], width: number) =>
  fitStatus(statusSegments(input), width);

const base = {
  mode: "normal" as const,
  workspace: { name: "work", index: 1, color: "blue" },
  tab: { index: 2, count: 5, title: "GitHub", url: "https://github.com/" },
};

const texts = (segs: Segment[]) => Object.fromEntries(segs.map((s) => [s.id, s.text]));

describe("status bar segments", () => {
  test("mode, workspace, tab position, title and host", () => {
    const segs = statusSegments(base);
    expect(segs.map((s) => [s.id, s.text, s.side])).toEqual([
      ["mode", "NORMAL", "left"],
      ["workspace", "● 1:work", "left"],
      ["tab", "tab 2/5", "left"],
      ["title", "GitHub", "left"],
      ["url", "github.com", "right"],
    ]);
    expect(segs[0]).toMatchObject({ fg: "--vimma-mode-normal-fg", bg: "--vimma-mode-normal" });
    expect(segs[1]?.fg).toBe("--vimma-text-blue");
  });

  // docs/specs/tab-line.md decision 16: the tab line shows the tab's place and name.
  test("tabLineHasTab drops the tab and title segments, never the URL", () => {
    const segs = statusSegments({ ...base, tabLineHasTab: true });
    expect(segs.map((s) => s.id)).toEqual(["mode", "workspace", "url"]);
    const hidden = statusSegments({ ...base, tabLineHasTab: true, toolbarHidden: true });
    expect(hidden.map((s) => s.id)).toContain("url");
    expect(statusSegments({ ...base, tabLineHasTab: false }).map((s) => s.id)).toContain("tab");
  });

  test("every token named is a theme token", () => {
    const names = new Set(THEME_TOKENS.map((t) => t.name));
    const segs = statusSegments({
      ...base,
      pending: ["prefix"],
      pane: { index: 1, count: 2 },
      loading: true,
      configErrors: [{ line: 3, path: "keys.x", message: "bad" }],
    });
    for (const s of segs) {
      expect(names.has(s.fg), s.fg).toBe(true);
      if (s.bg) expect(names.has(s.bg), s.bg).toBe(true);
    }
    for (const t of Object.values(WORKSPACE_COLOR_TOKENS)) expect(names.has(t), t).toBe(true);
    for (const mode of [
      "insert",
      "visual",
      "command",
      "hint",
      "element",
      "help",
      "panel",
    ] as const) {
      const m = statusSegments({ mode })[0];
      expect(names.has(m?.bg as string)).toBe(true);
    }
  });

  // docs/specs/element-focus.md decision 5: the focused block's kind and length by the badge.
  test("element focus: the ELEMENT badge, then the block's kind and length", () => {
    const segs = statusSegments({
      ...base,
      mode: "element",
      element: { kind: "paragraph", length: 412, seq: 1 },
    });
    expect(segs[0]).toMatchObject({
      id: "mode",
      text: "ELEMENT",
      fg: "--vimma-mode-element-fg",
      bg: "--vimma-mode-element",
    });
    expect(segs[1]).toMatchObject({ id: "element", text: "paragraph · 412 chars", bg: null });
    expect(THEME_TOKENS.some((t) => t.name === segs[1]?.fg)).toBe(true);
    const one = statusSegments({ mode: "element", element: { kind: "code", length: 1, seq: 2 } });
    expect(one[1]?.text).toBe("code · 1 char");
    expect(statusSegments({ ...base, mode: "normal" }).some((s) => s.id === "element")).toBe(false);
  });

  // docs/specs/follow-link-switch.md decision 8: gF's outcomes, shown with a label to type.
  test("gF's hint mode shows the background and go-there keys", () => {
    const segs = statusSegments({
      ...base,
      mode: "hint",
      hint: { action: "hint.follow_new_tab", label: "sd" },
    });
    expect(segs[0]).toMatchObject({ id: "mode", text: "HINT" });
    expect(segs[1]).toMatchObject({
      id: "hint",
      text: "sd background · sD go there",
      fg: "--vimma-fg-bright",
      bg: null,
      priority: 1,
    });
    expect(THEME_TOKENS.some((t) => t.name === segs[1]?.fg)).toBe(true);
    // A label whose last character has no upper case shows only the background half.
    const semi = statusSegments({
      mode: "hint",
      hint: { action: "hint.follow_new_tab", label: "a;" },
    });
    expect(semi[1]).toMatchObject({ id: "hint", text: "a; background" });
  });

  test("the switching action's hint mode shows only go there", () => {
    const segs = statusSegments({
      mode: "hint",
      hint: { action: "hint.follow_new_tab_fg", label: "sd" },
    });
    expect(segs[1]).toMatchObject({ id: "hint", text: "sd go there" });
  });

  test("f's and F's hint modes, and hint mode before its labels, have no hint segment", () => {
    for (const action of ["hint.follow", "hint.element"] as const) {
      const segs = statusSegments({ mode: "hint", hint: { action, label: "sd" } });
      expect(segs.some((s) => s.id === "hint")).toBe(false);
    }
    const before = statusSegments({
      mode: "hint",
      hint: { action: "hint.follow_new_tab", label: null },
    });
    expect(before.some((s) => s.id === "hint")).toBe(false);
    const gone = statusSegments({
      mode: "normal",
      hint: { action: "hint.follow_new_tab", label: "a" },
    });
    expect(gone.some((s) => s.id === "hint")).toBe(false);
  });

  test("the hint segment follows the typed prefix", () => {
    const targets = Array.from({ length: 12 }, (_, i) => ({
      rect: { x: i * 50, y: 0, width: 40, height: 10 },
    }));
    let hs = startHints(targets, { action: "hint.follow_new_tab" });
    const text = () =>
      statusSegments({ mode: "hint", hint: hintStatus(hs) }).find((s) => s.id === "hint")?.text;
    expect(text()).toBe("a background · A go there");
    hs = hintKey(hs, parseKey("l")).state;
    expect(text()).toBe("la background · lA go there");
  });

  test("the hint segment is cut at its end", () => {
    const input = {
      mode: "hint" as const,
      hint: { action: "hint.follow_new_tab" as const, label: "sd" },
    };
    const fitted = fitStatus(statusSegments(input), 20);
    const hint = fitted.find((s) => s.id === "hint");
    expect(hint?.text.startsWith("sd backgr")).toBe(true);
    expect(hint?.text).not.toContain("go there");
  });

  // docs/specs/hint-text-filter.md decision 11: the filter, and how many targets it leaves.
  test("text filtering shows the filter and the targets it leaves", () => {
    const seg = (hint: StatusInput["hint"]) =>
      statusSegments({ mode: "hint", hint }).find((s) => s.id === "hint");
    const f = { action: "hint.follow" as const, label: "1", text: true as const };
    expect(seg({ ...f, filter: "set", shown: 2, all: 9 })).toMatchObject({
      text: '"set" · 2 of 9',
      fg: "--vimma-fg-bright",
      priority: 1,
      cut: "end",
    });
    // gF's outcome follows the count; a number has no upper case, so only the background half.
    const gF = { ...f, action: "hint.follow_new_tab" as const, filter: "set", shown: 2, all: 9 };
    expect(seg(gF)?.text).toBe('"set" · 2 of 9 · 1 background');
    const fg = { ...gF, action: "hint.follow_new_tab_fg" as const };
    expect(seg(fg)?.text).toBe('"set" · 2 of 9 · 1 go there');
    // An empty filter shows what label typing shows: nothing for f, the outcome for gF.
    expect(seg({ ...f, filter: "", shown: 9, all: 9 })).toBeUndefined();
    expect(seg({ ...gF, filter: "", shown: 9, all: 9 })?.text).toBe("1 background");
    // The quotes show a trailing space.
    expect(seg({ ...f, filter: "read ", shown: 3, all: 9 })?.text).toBe('"read " · 3 of 9');
  });

  test("a filter wider than 24 columns shows an ellipsis and its last 23", () => {
    const filter = "abcdefghij".repeat(3);
    const hint = { action: "hint.follow" as const, label: "1", text: true as const };
    const text = statusSegments({ mode: "hint", hint: { ...hint, filter, shown: 1, all: 9 } }).find(
      (s) => s.id === "hint",
    )?.text;
    expect(text).toBe(`"…${filter.slice(-23)}" · 1 of 9`);
    const fits = "x".repeat(24);
    expect(
      statusSegments({ mode: "hint", hint: { ...hint, filter: fits, shown: 1, all: 9 } }).find(
        (s) => s.id === "hint",
      )?.text,
    ).toBe(`"${fits}" · 1 of 9`);
    // Wide characters count two columns each.
    const wide = "漢".repeat(13);
    expect(
      statusSegments({ mode: "hint", hint: { ...hint, filter: wide, shown: 1, all: 9 } }).find(
        (s) => s.id === "hint",
      )?.text,
    ).toBe(`"…${"漢".repeat(11)}" · 1 of 9`);
  });

  test("a hint session with text filtering says how to type, once", () => {
    let last: Announced = { mode: "normal", notFound: null };
    const said: string[] = [];
    const speak = (input: Parameters<typeof statusAnnouncement>[1]) => {
      const r = statusAnnouncement(last, input);
      if (r.text !== null) said.push(r.text);
      last = r.last;
    };
    const f = { action: "hint.follow" as const, label: "1", text: true as const };
    speak({ mode: "hint", hint: { ...f, filter: "", shown: 9, all: 9 } });
    speak({ mode: "hint", hint: { ...f, filter: "s", shown: 4, all: 9 } });
    speak({ mode: "normal" });
    const gF = { ...f, action: "hint.follow_new_tab" as const };
    speak({ mode: "hint", hint: { ...gF, filter: "", shown: 9, all: 9 } });
    speak({ mode: "normal" });
    // The status may arrive after the mode was said: the sentence comes then.
    speak({ mode: "hint", hint: null });
    speak({ mode: "hint", hint: { ...f, filter: "", shown: 9, all: 9 } });
    speak({ mode: "hint", hint: { ...f, filter: "", shown: 9, all: 9 } });
    expect(said).toEqual([
      "hint mode: type text to filter, a number to pick",
      "normal mode",
      "hint mode: type text to filter, a number to pick. new tab: opens in the background",
      "normal mode",
      "hint mode",
      "type text to filter, a number to pick",
    ]);
  });

  test("starting gF's hints announces both outcomes once", () => {
    let last: Announced = { mode: "normal", notFound: null };
    const said: string[] = [];
    const speak = (input: Parameters<typeof statusAnnouncement>[1]) => {
      const r = statusAnnouncement(last, input);
      if (r.text !== null) said.push(r.text);
      last = r.last;
    };
    speak({ mode: "hint", hint: { action: "hint.follow_new_tab", label: null } });
    speak({ mode: "hint", hint: { action: "hint.follow_new_tab", label: "a" } });
    speak({ mode: "hint", hint: { action: "hint.follow_new_tab", label: "la" } });
    speak({ mode: "normal" });
    speak({ mode: "hint", hint: { action: "hint.follow_new_tab_fg", label: "a" } });
    speak({ mode: "normal" });
    speak({ mode: "hint", hint: { action: "hint.follow", label: "a" } });
    expect(said).toEqual([
      "hint mode. new tab: lower case opens in the background, upper case goes there",
      "normal mode",
      "hint mode. new tab: goes there",
      "normal mode",
      "hint mode",
    ]);
  });

  test("pending keys: prefix colours for a prefix, plain otherwise", () => {
    const p = statusSegments({ mode: "normal", pending: ["prefix"] })[1];
    expect(p).toMatchObject({
      id: "pending",
      text: "prefix",
      fg: "--vimma-mode-prefix-fg",
      bg: "--vimma-mode-prefix",
    });
    const g = statusSegments({ mode: "normal", pending: ["2", "g"] })[1];
    expect(g).toMatchObject({ text: "2 g", fg: "--vimma-fg-bright", bg: null });
  });

  test("the title shows the rename; a missing title falls back to the URL once", () => {
    expect(texts(statusSegments({ ...base, tab: { ...base.tab, label: "code" } })).title).toBe(
      "code",
    );
    const noTitle = texts(
      statusSegments({ ...base, tab: { index: 1, count: 1, title: "", url: "https://a.org/x" } }),
    );
    expect(noTitle.title).toBe("https://a.org/x");
    expect(noTitle.url).toBeUndefined();
    expect(texts(statusSegments({ mode: "normal", tab: { index: 1, count: 1 } })).title).toBe(
      "New Tab",
    );
  });

  test("loading, progress and panes", () => {
    expect(texts(statusSegments({ ...base, loading: true, progress: 0.42 })).loading).toBe("42%");
    expect(texts(statusSegments({ ...base, loading: true })).loading).toBe("loading");
    expect(texts(statusSegments({ ...base, progress: 0.5 })).loading).toBeUndefined();
    expect(texts(statusSegments({ ...base, pane: { index: 1, count: 1 } })).pane).toBeUndefined();
    expect(texts(statusSegments({ ...base, pane: { index: 1, count: 2 } })).pane).toBe("pane 1/2");
  });

  // docs/specs/statusbar-load-progress.md behaviours 3 and 5.
  test("the load percentage reads NN% and keeps the loading segment's place in a narrow bar", () => {
    expect(texts(statusSegments({ ...base, loading: true, progress: 0.99 })).loading).toBe("99%");
    const input: StatusInput = {
      mode: "normal",
      loading: true,
      progress: 0.42,
      tab: {
        index: 1,
        count: 2,
        title: "A rather long page title",
        url: "https://www.example.com/some/long/path",
        origin: { host: "www.example.com", base: "example.com" },
      },
    };
    const segs = statusSegments(input);
    for (let w = 1; w <= statusWidth(segs) + 1; w++) {
      const fit = fitStatus(segs, w);
      const ids = fit.map((s) => s.id);
      const at = `${w}: ${fit.map((s) => s.text).join("|")}`;
      // The URL gives way before the percentage.
      if (ids.includes("url")) expect(ids, at).toContain("loading");
      // The percentage gives way before the title is cut.
      const title = fit.find((s) => s.id === "title");
      if (title && title.text !== "A rather long page title") {
        expect(ids, at).not.toContain("loading");
      }
      const loading = fit.find((s) => s.id === "loading");
      if (loading) expect(loading.text, at).toBe("42%");
    }
  });

  test("a hidden view (side-panel-unsplit decision 27): split N hidden, dim, cut first", () => {
    const segs = statusSegments({ ...base, pane: { index: 2, count: 3, hidden: true } });
    expect(texts(segs).pane).toBe("split 3 hidden");
    const pane = segs.find((s) => s.id === "pane");
    expect(pane?.fg).toBe("--vimma-fg-dim");
    const title = segs.find((s) => s.id === "title");
    if (!pane || !title) throw new Error("no pane or title segment");
    expect(pane.priority).toBeGreaterThan(title.priority);
  });

  // docs/specs/multiple-splits.md behaviour 9, decision 14.
  test("several splits: the shown one's label leads, a lone tab counts the hidden ones", () => {
    const pane = (pane: StatusInput["pane"]) => statusSegments({ ...base, pane });
    expect(texts(pane({ index: 1, count: 3, split: 2, splits: 3 })).pane).toBe("S2 pane 1/3");
    expect(texts(pane({ index: 1, count: 3, split: 1, splits: 1 })).pane).toBe("pane 1/3");
    expect(texts(pane({ index: 1, count: 3 })).pane).toBe("pane 1/3");
    expect(texts(pane({ index: 2, count: 3, hidden: true, split: 1, splits: 1 })).pane).toBe(
      "split 3 hidden",
    );
    const several = pane({ index: 2, count: 3, hidden: true, split: 2, splits: 3 });
    expect(texts(several).pane).toBe("3 splits hidden");
    const seg = several.find((s) => s.id === "pane");
    expect(seg?.fg).toBe("--vimma-fg-dim");
    const title = several.find((s) => s.id === "title");
    if (!seg || !title) throw new Error("no pane or title segment");
    expect(seg.priority).toBeGreaterThan(title.priority);
  });

  // docs/specs/next-view.md behaviour 10 and decision 14.
  test("the view segment reads view N/M before the tab's place", () => {
    const segs = statusSegments({ ...base, view: { index: 3, count: 4 } });
    expect(segs.map((s) => [s.id, s.text]).slice(0, 4)).toEqual([
      ["mode", "NORMAL"],
      ["workspace", "● 1:work"],
      ["view", "view 3/4"],
      ["tab", "tab 2/5"],
    ]);
    const view = segs.find((s) => s.id === "view");
    const title = segs.find((s) => s.id === "title");
    if (!view || !title) throw new Error("no view or title segment");
    expect(view.fg).toBe("--vimma-statusbar-fg");
    // The title says more about the page; the view gives way first.
    expect(view.priority).toBeGreaterThan(title.priority);
  });

  test("no view segment without a view, and it stays when the tab line has the tab", () => {
    expect(texts(statusSegments(base)).view).toBeUndefined();
    expect(texts(statusSegments({ ...base, view: null })).view).toBeUndefined();
    // The tab line numbers tabs, not views.
    const line = statusSegments({ ...base, tabLineHasTab: true, view: { index: 1, count: 2 } });
    expect(texts(line).view).toBe("view 1/2");
  });

  // docs/specs/zoom-next-pane.md behaviour 11, design decision 7.
  test("the pane segment ends in zoomed while a pane is zoomed", () => {
    const pane = (pane: StatusInput["pane"]) => statusSegments({ ...base, pane });
    expect(texts(pane({ index: 2, count: 3, zoomed: true })).pane).toBe("pane 2/3 zoomed");
    expect(texts(pane({ index: 2, count: 3, zoomed: true, split: 2, splits: 3 })).pane).toBe(
      "S2 pane 2/3 zoomed",
    );
    expect(texts(pane({ index: 2, count: 3, zoomed: false })).pane).toBe("pane 2/3");
  });

  test("config errors show file:line, and the count when there are more", () => {
    const one = [
      {
        line: 3,
        path: "keys.new_tabb",
        message: 'unknown action "new_tabb"',
        suggestion: "new_tab",
      },
    ];
    expect(texts(statusSegments({ mode: "normal", configErrors: one })).error).toBe(
      'config.toml:3: keys.new_tabb: unknown action "new_tabb" (did you mean "new_tab"?)',
    );
    const two = [...one, { line: 7, path: "theme.font", message: "bad" }];
    const seg = statusSegments({ mode: "normal", configErrors: two, configFile: "~/c.toml" }).find(
      (s) => s.id === "error",
    );
    expect(seg?.text.startsWith("2 errors: ~/c.toml:3: keys.new_tabb:")).toBe(true);
    expect(seg?.fg).toBe("--vimma-text-error");
  });

  test("the count says warnings when every entry is one, and both counts for a mix", () => {
    const skip = (name: string, line: number) => ({
      line,
      path: `keys.${name}`,
      message: `unknown action "${name}"; skipped`,
      warning: true,
    });
    const hologram = skip("summon_hologram", 2);
    const warnings = [hologram, skip("teleport_tab", 3)];
    expect(texts(statusSegments({ mode: "normal", configErrors: warnings })).error).toBe(
      '2 warnings: config.toml:2: keys.summon_hologram: unknown action "summon_hologram"; skipped',
    );
    expect(texts(statusSegments({ mode: "normal", configErrors: [hologram] })).error).toBe(
      'config.toml:2: keys.summon_hologram: unknown action "summon_hologram"; skipped',
    );
    // A mix names both, and shows an error first: it is what keeps something from applying.
    const error = { line: 9, path: "search.x", message: "bad" };
    expect(
      texts(statusSegments({ mode: "normal", configErrors: [...warnings, error] })).error,
    ).toBe("1 error, 2 warnings: config.toml:9: search.x: bad");
    expect(
      texts(statusSegments({ mode: "normal", configErrors: [hologram, error, error] })).error,
    ).toBe("2 errors, 1 warning: config.toml:9: search.x: bad");
  });

  test("alerts (workspaces off) show as a persistent error, after config errors", () => {
    const text = "workspaces off: containers are disabled";
    const seg = statusSegments({ mode: "normal", alerts: [text] }).find((s) => s.id === "alert");
    expect(seg).toMatchObject({ text, fg: "--vimma-text-error", side: "right" });
    const both = statusSegments({
      mode: "normal",
      alerts: [text],
      configErrors: [{ line: 1, path: "x", message: "bad" }],
    }).map((s) => s.id);
    expect(both.indexOf("error")).toBeLessThan(both.indexOf("alert"));
    expect(texts(statusSegments({ mode: "normal", alerts: [] })).alert).toBeUndefined();
  });

  test("a workspace without a known colour uses the accent", () => {
    const s = statusSegments({ mode: "normal", workspace: { name: "x", index: 2 } });
    expect(s[1]).toMatchObject({ text: "● 2:x", fg: "--vimma-text-accent" });
  });

  test("the private workspace shows ◆ private in the theme's magenta, with no number", () => {
    const s = statusSegments({
      mode: "normal",
      workspace: { name: "private", index: 0, private: true, color: "blue" },
    });
    expect(s[1]).toMatchObject({ id: "workspace", text: "◆ private", fg: "--vimma-text-magenta" });
  });

  // docs/specs/temporary-containers.md decision 16: after the workspace, in a colour of its own.
  test("a temporary tab shows ◇ tmp1 after the workspace segment", () => {
    const s = statusSegments({
      mode: "normal",
      workspace: { name: "work", index: 1, color: "green" },
      tab: { index: 2, count: 3, title: "Sign in" },
      temporary: 1,
    });
    const at = s.findIndex((x) => x.id === "workspace");
    expect(s[at + 1]).toMatchObject({
      id: "temporary",
      text: "◇ tmp1",
      fg: "--vimma-text-bright-green",
      label: "temporary container tmp1",
    });
    const plain = statusSegments({ mode: "normal", workspace: { name: "work", index: 1 } });
    expect(plain.some((x) => x.id === "temporary")).toBe(false);
  });

  test("the temporary segment gives way after the tab and title, before the workspace", () => {
    const s = statusSegments({
      mode: "normal",
      workspace: { name: "work", index: 1 },
      tab: { index: 2, count: 3, title: "Sign in" },
      temporary: 2,
    });
    const p = (id: string) => s.find((x) => x.id === id)?.priority ?? NaN;
    expect(p("temporary")).toBeGreaterThan(p("workspace"));
    expect(p("temporary")).toBeLessThan(p("tab"));
  });

  // docs/specs/builtin-agent.md Behaviour 35: the built-in agent's running tasks, unless a
  // question waits, which comes first.
  test("the agent segment shows the built-in agent's running tasks", () => {
    const at = (agent: StatusInput["agent"]) =>
      statusSegments({ ...base, agent }).find((s) => s.id === "agent");
    const builtin = "◇ built-in 14/60 · 212k tok";
    expect(at({ waiting: 0, minutes: Infinity, ran: true, builtin })).toMatchObject({
      text: builtin,
      fg: "--vimma-text-cyan",
      bg: null,
    });
    expect(at({ waiting: 1, minutes: Infinity, ran: false, builtin })?.text).toBe("◇ agent 1?");
  });

  // docs/specs/vimma-mcp.md decision 24: glyph and word carry it without colour.
  test("the agent segment: ◇ agent, ◇ agent 2?, ◇ agent 14m, ◇ agent · in cyan, on the right", () => {
    const at = (agent: StatusInput["agent"]) =>
      statusSegments({ ...base, agent }).find((s) => s.id === "agent");
    expect(at(null)).toBeUndefined();
    expect(at({ waiting: 0, minutes: null, ran: false })).toMatchObject({
      text: "◇ agent",
      fg: "--vimma-text-cyan",
      bg: null,
      side: "right",
    });
    expect(at({ waiting: 2, minutes: 14, ran: false })?.text).toBe("◇ agent 2?");
    expect(at({ waiting: 0, minutes: 14, ran: false })?.text).toBe("◇ agent 14m");
    // docs/specs/mcp-session-grants.md S1: a grant for the whole connection has no minutes.
    expect(at({ waiting: 0, minutes: Infinity, ran: false })?.text).toBe("◇ agent granted");
    // A question waiting says so even just after a request ran: the question comes first.
    expect(at({ waiting: 1, minutes: null, ran: true })?.text).toBe("◇ agent 1?");
    expect(at({ waiting: 0, minutes: 14, ran: true })).toMatchObject({
      text: "◇ agent ·",
      fg: "--vimma-mode-normal-fg",
      bg: "--vimma-mode-normal",
    });
  });

  // The control socket's state.agent.ran reads this mark from the drawn segment (#1006), not its
  // background, so that a background for another reason never reads as the dot.
  test("the agent segment marks the ran dot itself, and fitting keeps the mark", () => {
    const at = (agent: StatusInput["agent"]) =>
      statusSegments({ ...base, agent }).find((s) => s.id === "agent");
    expect(at({ waiting: 0, minutes: 14, ran: true })?.dot).toBe(true);
    expect(at({ waiting: 0, minutes: 14, ran: false })?.dot).toBe(false);
    expect(at({ waiting: 1, minutes: null, ran: true })?.dot).toBe(false);
    expect(at({ waiting: 0, minutes: null, ran: true, builtin: "◇ built-in 1/60" })?.dot).toBe(
      false,
    );
    const all = statusSegments({ ...base, agent: { waiting: 0, minutes: null, ran: true } });
    const fitted = fitStatus(all, 30).find((s) => s.id === "agent");
    expect(fitted?.dot).toBe(true);
    expect(statusSegments(base).every((s) => s.id === "agent" || s.dot === undefined)).toBe(true);
  });

  test("the agent segment gives way just after the workspace's", () => {
    const all = statusSegments({ ...base, agent: { waiting: 1, minutes: null, ran: false } });
    const p = (id: string) => all.find((s) => s.id === id) as Segment;
    expect(p("agent").priority).toBeGreaterThan(p("workspace").priority);
    expect(p("agent").priority).toBeLessThan(p("tab").priority);
    // Narrow: the URL and title go before it, the workspace stays longer.
    const fitted = fitStatus(all, 30).map((s) => s.id);
    expect(fitted).toContain("agent");
    expect(fitted).toContain("workspace");
    expect(fitted).not.toContain("url");
  });

  // docs/specs/agent-browser-parity.md behaviour 13, P25: who acts in the tab the window shows,
  // static and in the agent segment's colour, beside it.
  test("◇ claude-code working here while an agent acts in the selected tab", () => {
    const agent = { waiting: 0, minutes: Infinity, ran: false };
    expect(statusSegments({ ...base, agent }).some((s) => s.id === "agent-here")).toBe(false);
    const all = statusSegments({ ...base, agent, agentHere: "claude-code" });
    const here = all.find((s) => s.id === "agent-here");
    expect(here).toMatchObject({
      text: "◇ \u2068claude-code\u2069 working here",
      fg: "--vimma-text-cyan",
      bg: null,
      side: "right",
      cut: "end",
    });
    expect(here?.dot).toBeUndefined();
    // Just before the agent segment, which it does not replace: a question waiting still shows.
    const ids = all.map((s) => s.id);
    expect(ids.indexOf("agent-here")).toBe(ids.indexOf("agent") - 1);
    const asked = statusSegments({ ...base, agent: { ...agent, waiting: 1 }, agentHere: "x" });
    expect(asked.find((s) => s.id === "agent")?.text).toBe("◇ agent 1?");
    // It outlasts the title and the URL, and gives way to the workspace and the agent segment,
    // its agent's name cut first.
    const p = (id: string) => all.find((s) => s.id === id) as Segment;
    expect(p("agent-here").priority).toBeLessThan(p("title").priority);
    expect(p("agent-here").priority).toBeGreaterThan(p("agent").priority);
    const long = statusSegments({ ...base, agent, agentHere: "a".repeat(80) });
    const fitted = fitStatus(long, 60).find((s) => s.id === "agent-here");
    expect(fitted?.text.startsWith("◇ \u2068aaa")).toBe(true);
    expect(fitted?.text.endsWith("…")).toBe(true);
  });

  test("displayUrl drops http(s) and a lone trailing slash", () => {
    expect(displayUrl("https://github.com/")).toBe("github.com");
    expect(displayUrl("http://a.org/b/")).toBe("a.org/b/");
    expect(displayUrl("about:preferences")).toBe("about:preferences");
    expect(displayUrl("")).toBe("");
  });
});

describe("truncation", () => {
  test("truncate end and middle with one ellipsis", () => {
    expect(truncate("abcdef", 4, "end")).toBe("abc…");
    expect(truncate("abcdef", 4, "middle")).toBe("ab…f");
    expect(truncate("abcdef", 6, "end")).toBe("abcdef");
    expect(truncate("abcdef", 1, "middle")).toBe("a");
    expect(truncate("家族", 1, "end")).toBe("…");
    expect(truncate("abcdef", 0, "end")).toBe("");
    expect(truncate("😀😀😀", 3, "end")).toBe("😀…");
    expect(truncate("😀😀😀", 2, "end")).toBe("…");
  });

  test("width is terminal columns over grapheme clusters", () => {
    expect(textWidth("家族の写真")).toBe(10);
    expect(textWidth("😀a")).toBe(3);
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}";
    expect(textWidth(family)).toBe(2);
    expect(textWidth("\u{1F1EB}\u{1F1EE}")).toBe(2);
    expect(textWidth("e\u0301a\u0308")).toBe(2);
    expect(textWidth("\u2764\uFE0F")).toBe(2);
    expect(textWidth("●")).toBe(1);
    expect(textWidth("ｆｕｌｌ")).toBe(8);
    expect(textWidth("a\u200Bb")).toBe(2);
    expect(textWidth("")).toBe(0);
  });

  test("truncation never splits a grapheme cluster", () => {
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
    expect(truncate(family.repeat(3), 3, "end")).toBe(`${family}…`);
    expect(truncate("e\u0301".repeat(4), 3, "middle")).toBe("e\u0301…e\u0301");
    expect(truncate("家族の写真", 5, "end")).toBe("家族…");
    expect(truncate("家族の写真", 6, "middle")).toBe("家…真");
    expect(truncate("\u{1F1EB}\u{1F1EE}\u{1F1F8}\u{1F1EA}", 3, "end")).toBe("\u{1F1EB}\u{1F1EE}…");
  });

  test("fits: identity", () => {
    const segs = statusSegments(base);
    expect(fitStatus(segs, 200)).toBe(segs);
    expect(statusWidth(segs)).toBe(6 + 8 + 7 + 6 + 10 + 4);
  });

  test("least important gives way first: the URL shrinks, then goes, then the title shrinks", () => {
    const input = {
      ...base,
      tab: { ...base.tab, title: "A fairly long page title", url: "https://example.com/a/b/c/d" },
    };
    const full = statusSegments(input);
    const w = statusWidth(full);
    const a = renderBar(input, w - 4);
    expect(texts(a).url).toBe("example…a/b/c/d");
    expect(texts(a).title).toBe("A fairly long page title");
    const b = renderBar(input, w - 20);
    expect(texts(b).url).toBeUndefined();
    expect(texts(b).title).toBe("A fairly long page title");
    const c = renderBar(input, statusWidth(full.filter((s) => s.id !== "url")) - 5);
    expect(texts(c).title).toBe("A fairly long page…");
    expect(renderBar(input, 3).map((s) => s.text)).toEqual(["NO…"]);
    expect(renderBar(input, 1).map((s) => s.text)).toEqual(["N"]);
    expect(renderBar(input, 0)).toEqual([]);
  });

  test("properties: fits, keeps mode and order, gives way least important first", async () => {
    const seg = fc.record({
      text: fc.string({
        unit: fc.constantFrom("a", "b", " ", "家", "e\u0301", "😀"),
        minLength: 1,
        maxLength: 30,
      }),
      priority: fc.integer({ min: 1, max: 9 }),
      min: fc.integer({ min: 1, max: 12 }),
      cut: fc.constantFrom("end", "middle", "none"),
      side: fc.constantFrom("left", "right"),
    });
    await fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.array(seg, { maxLength: 8 }),
        fc.integer({ min: 1, max: 120 }),
        (modeText, rest, width) => {
          const segs: Segment[] = [
            {
              id: "mode",
              text: modeText,
              fg: "--vimma-fg",
              bg: null,
              side: "left",
              priority: 0,
              min: 1,
              cut: "end",
            },
            ...rest.map((r, i) => ({ id: `s${i}`, fg: "--vimma-fg", bg: null, ...r })),
          ].map((s) => s as Segment);
          const out = fitStatus(segs, width);
          expect(statusWidth(out)).toBeLessThanOrEqual(width);
          if (statusWidth(segs) <= width) expect(out).toBe(segs);
          expect(out[0]?.id).toBe("mode");
          const idx = out.map((o) => segs.findIndex((s) => s.id === o.id));
          expect(idx).toEqual(idx.slice().sort((x, y) => x - y));
          const kept = new Map(out.map((o) => [o.id, o]));
          for (const s of segs.slice(1)) {
            const o = kept.get(s.id);
            if (o && o.text !== s.text) {
              expect(s.cut).not.toBe("none");
              // a wide character that does not fit may leave one column unused
              expect(textWidth(o.text)).toBeGreaterThanOrEqual(
                Math.min(s.min, textWidth(s.text)) - 1,
              );
              // a segment is shortened only as far as needed: no space is left unused
              expect(statusWidth(out)).toBeGreaterThanOrEqual(width - 1);
            }
            if (!o || o.text !== s.text) {
              // every less important segment (ties: later ones) is gone
              for (const t of segs.slice(1)) {
                const lessImportant =
                  t.priority > s.priority ||
                  (t.priority === s.priority && segs.indexOf(t) > segs.indexOf(s));
                if (lessImportant) expect(kept.has(t.id)).toBe(false);
              }
            }
          }
        },
      ),
    );
  });
});

// docs/specs/toolbar-toggle.md, decision 12: while the toolbar is hidden the bar carries the
// cues the hidden toolbar did.
describe("status bar with the toolbar hidden", () => {
  const hidden = { ...base, toolbarHidden: true };
  const http = { ...hidden, tab: { ...base.tab, title: "Plain", url: "http://example.org/a" } };

  test("not secure for an insecure page, in the error colour, as important as config errors", () => {
    const segs = statusSegments({ ...http, security: "insecure" });
    const sec = segs.find((s) => s.id === "security");
    expect(sec).toMatchObject({
      text: "not secure",
      fg: "--vimma-text-error",
      side: "right",
      priority: 2,
    });
  });

  const quiet: Array<[SecurityLevel | undefined]> = [["secure"], ["neutral"], [undefined]];
  test.each(quiet)("nothing for a %s page", (security) => {
    const segs = statusSegments({ ...hidden, ...(security ? { security } : {}) });
    expect(segs.some((s) => s.id === "security")).toBe(false);
  });

  test("private in a private window, unless the workspace already says private", () => {
    const segs = statusSegments({ ...hidden, workspace: null, privateWindow: true });
    expect(texts(segs).private).toBe("private");
    const ws = statusSegments({
      ...hidden,
      workspace: { name: "private", index: 0, private: true },
      privateWindow: true,
    });
    expect(ws.filter((s) => s.text.includes("private"))).toHaveLength(1);
    expect(
      statusSegments({ ...hidden, privateWindow: false }).some((s) => s.id === "private"),
    ).toBe(false);
  });

  test("the URL outlasts the title in a narrow bar", () => {
    const input = {
      ...hidden,
      tab: { index: 1, count: 1, title: "A long page title here", url: "https://example.org/x" },
    };
    const full = statusSegments(input);
    const url = full.find((s) => s.id === "url");
    const title = full.find((s) => s.id === "title");
    expect(url && title && url.priority < title.priority).toBe(true);
    const narrow = renderBar(input, statusWidth(full) - textWidth("A long page title here"));
    expect(texts(narrow).url).toBe("example.org/x");
    expect(texts(narrow).title).toBeUndefined();
  });

  test("http:// stays for an http: page; https:// is still dropped", () => {
    expect(texts(statusSegments(http)).url).toBe("http://example.org/a");
    expect(texts(statusSegments(hidden)).url).toBe("github.com");
  });

  test("with the toolbar shown the segments are exactly today's, whatever the new inputs say", async () => {
    const security = fc.constantFrom("secure", "insecure", "neutral", undefined);
    const url = fc.constantFrom("http://a.org/", "https://b.org/x", "about:vimma", null);
    await fc.assert(
      fc.property(
        security,
        fc.boolean(),
        url,
        fc.boolean(),
        fc.constantFrom(false, undefined),
        (sec, priv, u, wsPrivate, shown) => {
          const today = {
            ...base,
            workspace: wsPrivate ? { name: "private", index: 0, private: true } : base.workspace,
            tab: { ...base.tab, url: u },
          };
          const extra = {
            ...today,
            ...(shown === undefined ? {} : { toolbarHidden: shown }),
            ...(sec ? { security: sec } : {}),
            privateWindow: priv,
          };
          expect(statusSegments(extra)).toEqual(statusSegments(today));
        },
      ),
      { seed: 20261014, numRuns: 300 },
    );
  });
});

// docs/security/06-chrome-ui-rendering.md C3: with the toolbar hidden the status bar is the only
// origin indicator, so the URL never loses its registrable domain to truncation.
describe("the URL keeps its registrable domain while the toolbar is hidden", () => {
  const SPOOF =
    "https://accounts.google.com.secure-login-verification-session-0123456789.evil.example/signin/v2/identifier?continue=https%3A%2F%2Fmail.google.com%2Fmail%2F&service=mail&flowName=GlifWebSignIn";
  const SPOOF_HOST =
    "accounts.google.com.secure-login-verification-session-0123456789.evil.example";
  const spoofTab = {
    index: 1,
    count: 1,
    title: "Sign in",
    url: SPOOF.replace("https://", ""),
    origin: { host: SPOOF_HOST, base: "evil.example" },
  };
  const hiddenInput = { mode: "normal" as const, toolbarHidden: true, tab: spoofTab };

  test.each([[80], [120], [160]])("the reviewer's spoof URL at %i columns", (width) => {
    const url = texts(renderBar(hiddenInput, width)).url;
    expect(url).toBeDefined();
    if (url === undefined) return;
    // The base domain is whole and ends the host: what follows is the path or nothing.
    expect(url).toMatch(/evil\.example(…|\/|$)/);
    // Anything that reads like another site comes after the real host, in the path.
    const google = url.indexOf("mail.google.com");
    if (google >= 0) expect(google).toBeGreaterThan(url.indexOf("evil.example"));
  });

  test("the path goes first, then the leftmost labels, never the base domain", () => {
    const o = { host: "a.b.example.com", base: "example.com" };
    const t = "a.b.example.com/some/long/path";
    expect(truncateUrl(t, 100, o)).toBe(t);
    expect(truncateUrl(t, 20, o)).toBe("a.b.example.com/som…");
    expect(truncateUrl(t, 16, o)).toBe("a.b.example.com…");
    expect(truncateUrl(t, 15, o)).toBe("…b.example.com…");
    expect(truncateUrl(t, 13, o)).toBe("…example.com…");
    // Narrower than the base domain: cut at the end as the last resort, never dropped.
    expect(truncateUrl(t, 12, o)).toBe("…example.co…");
    expect(truncateUrl(t, 3, o)).toBe("…e…");
    // Too narrow for both marks: the domain's first letter stays, with the mark of its cut end.
    expect(truncateUrl(t, 2, o)).toBe("e…");
    expect(truncateUrl(t, 1, o)).toBe("e");
  });

  // Issue #2828: a host that is its own registrable domain was marked cut with nothing cut before it.
  test("a bare domain is marked cut in front only when something before it was cut", () => {
    const o = { host: "example.com", base: "example.com" };
    expect(truncateUrl("example.com/path", 12, o)).toBe("example.com…");
    expect(truncateUrl("example.com/path", 8, o)).toBe("example…");
    expect(truncateUrl("example.com/path", 2, o)).toBe("e…");
    expect(truncateUrl("example.com/path", 1, o)).toBe("e");
    expect(truncateUrl("https://example.com/path", 13, o)).toBe("…example.com…");
    expect(truncateUrl("https://example.com/path", 8, o)).toBe("…exampl…");
    expect(truncateUrl("https://example.com/path", 2, o)).toBe("e…");
  });

  test("a bare domain whose first character is wide never loses it to the narrowest cut", () => {
    const wide = { host: "例ab.com", base: "例ab.com" };
    expect(truncateUrl("例ab.com/path", 3, wide)).toBe("例…");
    expect(truncateUrl("例ab.com/path", 2, wide)).toBe("…");
    expect(truncateUrl("例ab.com/path", 1, wide)).toBe("…");
    const emoji = { host: "😀ab.ws", base: "😀ab.ws" };
    expect(truncateUrl("😀ab.ws/path", 2, emoji)).toBe("…");
    expect(truncateUrl("😀ab.ws/path", 3, emoji)).toBe("😀…");
  });

  test("a scheme is kept while it fits, then goes with the leftmost labels", () => {
    const o = { host: "www.example.org", base: "example.org" };
    const t = "http://www.example.org/path/to/page";
    expect(truncateUrl(t, 26, o)).toBe("http://www.example.org/pa…");
    expect(truncateUrl(t, 23, o)).toBe("http://www.example.org…");
    expect(truncateUrl(t, 20, o)).toBe("…www.example.org…");
    expect(truncateUrl(t, 13, o)).toBe("…example.org…");
  });

  test("IDN, IP, IPv6 and long public suffixes", () => {
    const idn = { host: "pääsy.kirjaudu.esimerkki.fi", base: "esimerkki.fi" };
    expect(truncateUrl("pääsy.kirjaudu.esimerkki.fi/a/b/c", 18, idn)).toBe("…esimerkki.fi…");
    const ip = { host: "192.168.100.200", base: "192.168.100.200" };
    expect(truncateUrl("http://192.168.100.200:8080/admin", 17, ip)).toBe("…192.168.100.200…");
    expect(truncateUrl("http://192.168.100.200:8080/admin", 16, ip)).toBe("…192.168.100.20…");
    const v6 = { host: "2001:db8::1", base: "2001:db8::1" };
    expect(truncateUrl("http://[2001:db8::1]/index.html", 22, v6)).toBe("http://[2001:db8::1]/…");
    expect(truncateUrl("http://[2001:db8::1]/index.html", 15, v6)).toBe("…[2001:db8::1]…");
    const jp = { host: "login.city.kawasaki.jp", base: "city.kawasaki.jp" };
    expect(truncateUrl("login.city.kawasaki.jp/x/y", 18, jp)).toBe("…city.kawasaki.jp…");
  });

  // C3: nested and simple URLs (blob:, view-source:) keep the origin they carry, and
  // a URL with no host is cut at its end, never in the middle, while the toolbar is hidden.
  const BLOB_HOST = "accounts.google.com.secure-login-verification-session-0123456789.evil.example";
  test.each([[50], [80], [120]])("blob:, view-source: and no host at %i columns", (width) => {
    const at = (url: string, origin?: UrlOrigin | null) =>
      texts(
        renderBar(
          {
            mode: "normal",
            toolbarHidden: true,
            tab: { index: 1, count: 1, title: "Sign in", url, origin },
          },
          width,
        ),
      ).url;
    const origin = { host: BLOB_HOST, base: "evil.example" };
    const blob = at(
      `blob:https://${BLOB_HOST}/accounts.google.com/signin/0f8b2a3c-5d6e-4f70-8a9b-0c1d2e3f4a5b`,
      origin,
    );
    expect(blob).toMatch(/evil\.example(…|\/|$)/);
    const source = at(`view-source:https://${BLOB_HOST}/accounts.google.com/signin`, origin);
    expect(source).toMatch(/evil\.example(…|\/|$)/);
    const noHost = at(`data:text/html,${"accounts.google.com ".repeat(10)}`, null);
    expect(noHost?.startsWith("data:text/html,")).toBe(true);
    expect(noHost).not.toMatch(/…./);
  });

  test("without an origin (about:, file:) the end is cut", () => {
    expect(truncateUrl("about:preferences#privacy", 12, null)).toBe("about:prefe…");
  });

  test("property: at any width the URL is whole, keeps its base domain, or is gone with the title", async () => {
    const label = fc.stringMatching(/^[a-z0-9-]{1,12}$/);
    await fc.assert(
      fc.property(
        fc.array(label, { minLength: 0, maxLength: 6 }),
        fc.array(label, { minLength: 1, maxLength: 2 }),
        fc.string({ maxLength: 60 }),
        fc.string({ maxLength: 40 }),
        fc.integer({ min: 1, max: 200 }),
        (subs, baseLabels, path, title, width) => {
          const base = baseLabels.join(".") + ".example";
          const host = [...subs, base].join(".");
          const url = `${host}/${path}`;
          const input = {
            mode: "normal" as const,
            toolbarHidden: true,
            tab: { index: 1, count: 1, title, url, origin: { host, base } },
          };
          const out = texts(renderBar(input, width));
          if (out.url !== undefined && !out.url.includes(base)) {
            // The last resort: a bar narrower than `…<base>…` next to the mode cuts its end,
            // marked, or at one column shows the domain's first letter.
            expect(width).toBeLessThan(textWidth(base) + 10);
            if (textWidth(out.url) === 1) expect(out.url).toBe(base[0]);
            else expect(out.url.endsWith("…")).toBe(true);
          } else if (out.url !== undefined) {
            expect(out.url).toContain(base);
            const at = out.url.lastIndexOf(base);
            expect(["", "…", "/"]).toContain(out.url.slice(at + base.length, at + base.length + 1));
          } else {
            // Only a bar too narrow for anything but the mode drops the address.
            expect(width).toBeLessThan(12);
            expect(out.title).toBeUndefined();
          }
        },
      ),
      { seed: 20261014, numRuns: 1000 },
    );
  });

  test("a title equal to the URL does not take the URL's place", () => {
    const url = "accounts.google.com.evil.example/signin";
    const input = {
      ...hiddenInput,
      tab: {
        ...spoofTab,
        title: url,
        url,
        origin: { host: "accounts.google.com.evil.example", base: "evil.example" },
      },
    };
    const segs = statusSegments(input);
    expect(texts(segs).url).toBe(url);
    expect(texts(renderBar(input, 50)).url).toMatch(/evil\.example/);
    expect(texts(renderBar(input, 30)).url).toMatch(/evil\.example/);
  });
});

// Finding 5: the security state comes from the browser's security flags, as Firefox's own
// browser-siteIdentity.js reads them, not from a hidden element's classes.
describe("securityFromState", () => {
  const base = {
    scheme: "https",
    secure: false,
    broken: false,
    certOverride: false,
    errorPage: false,
    secureContext: false,
  };
  test.each([
    ["a verified https page", { secure: true, secureContext: true }, "secure"],
    ["mixed content (broken)", { secure: false, broken: true }, "insecure"],
    [
      "a certificate exception",
      { secure: true, certOverride: true, secureContext: true },
      "insecure",
    ],
    ["a certificate error page", { errorPage: true }, "insecure"],
    ["plain http", { scheme: "http" }, "insecure"],
    ["http on localhost (a secure context)", { scheme: "http", secureContext: true }, "neutral"],
    ["about:", { scheme: "about", secureContext: true }, "neutral"],
    ["a cert error under about:", { scheme: "about", errorPage: true }, "insecure"],
    ["file:", { scheme: "file" }, "neutral"],
    ["an add-on page", { scheme: "moz-extension", secureContext: true }, "neutral"],
    ["a blank page", { scheme: "about", secureContext: false }, "neutral"],
  ])("%s", (_name, over, level) => {
    expect(securityFromState({ ...base, ...over })).toBe(level);
  });
});

// Finding 3: what the page uses (camera, microphone, screen, location, XR, serial), which the
// hidden address bar and tab strip showed.
describe("sharing: devices in use while the toolbar is hidden", () => {
  test("sharingCues reads Firefox's per-tab sharing state", () => {
    expect(sharingCues(null)).toEqual([]);
    expect(sharingCues({})).toEqual([]);
    // Firefox's shapes (webrtcUI getCombinedStateForBrowser): camera and microphone are
    // nsIMediaManagerService states, 1 capturing, 2 disabled (paused), 0 none; screen a string.
    const cameraAndMic = { webRTC: { camera: 1, microphone: 1, sharing: "camera" } };
    expect(sharingCues(cameraAndMic)).toEqual(["camera", "mic"]);
    expect(sharingCues({ webRTC: { camera: 2, microphone: 1 } })).toEqual(["camera paused", "mic"]);
    expect(sharingCues({ webRTC: { camera: 0, microphone: 2 } })).toEqual(["mic paused"]);
    expect(sharingCues({ webRTC: { screen: "Screen" } })).toEqual(["screen"]);
    expect(sharingCues({ webRTC: { screen: "WindowPaused" } })).toEqual(["screen paused"]);
    expect(sharingCues({ geo: true, xr: true, serial: true })).toEqual([
      "location",
      "XR",
      "serial",
    ]);
  });

  test("a segment as important as `not secure`, only while hidden", () => {
    const tab = { index: 1, count: 1, title: "Call", url: "meet.example/x" };
    const segs = statusSegments({
      mode: "normal",
      toolbarHidden: true,
      tab,
      sharing: ["camera", "mic"],
    });
    expect(segs.find((s) => s.id === "sharing")).toMatchObject({
      text: "using camera, mic",
      fg: "--vimma-text-error",
      side: "right",
      priority: 2,
    });
    expect(
      statusSegments({ mode: "normal", tab, sharing: ["camera"] }).some((s) => s.id === "sharing"),
    ).toBe(false);
  });
});

// C3: the URL takes room only from less important segments. The mode, then
// `not secure`, `private` and the devices in use come before it; the URL is cut further
// (its end-cut domain as the last resort) rather than pushing any of them off the bar.
describe("the security cues outrank the kept URL", () => {
  const cueTexts = ["not secure", "using camera, mic", "private"];
  const cuesWidth = cueTexts.reduce((n, t) => n + textWidth(t) + 1, 0);

  test("the reviewer's 63-character domain at 50 and 80 columns", () => {
    const base = `${"x".repeat(63)}.example`;
    const host = `login.paypal.com.${base}`;
    for (const width of [50, 80]) {
      const out = texts(
        renderBar(
          {
            mode: "normal",
            toolbarHidden: true,
            security: "insecure",
            sharing: ["camera"],
            tab: {
              index: 1,
              count: 1,
              title: "PayPal",
              url: `${host}/signin`,
              origin: { host, base },
            },
          },
          width,
        ),
      );
      expect(out.security).toBe("not secure");
      expect(out.sharing).toBe("using camera");
      expect(out.mode?.length).toBeGreaterThan(0);
      expect(out.url?.length).toBeGreaterThan(0);
    }
  });

  test("property: from 40 to 160 columns the cues stay, the URL shows, the URL never cuts the mode", async () => {
    const label = fc.stringMatching(/^[a-z0-9]{1,63}$/);
    await fc.assert(
      fc.property(
        fc.array(label, { maxLength: 3 }),
        label,
        fc.string({ maxLength: 40 }),
        fc.integer({ min: 40, max: 160 }),
        (subs, name, path, width) => {
          const base = `${name}.example`;
          const host = [...subs, base].join(".");
          const out = texts(
            renderBar(
              {
                mode: "normal",
                toolbarHidden: true,
                security: "insecure",
                sharing: ["camera", "mic"],
                privateWindow: true,
                workspace: { name: "work", index: 1 },
                tab: {
                  index: 1,
                  count: 3,
                  title: "Sign in",
                  url: `${host}/${path}`,
                  origin: { host, base },
                },
              },
              width,
            ),
          );
          expect(out.security).toBe("not secure");
          expect(out.sharing).toBe("using camera, mic");
          expect(out.private).toBe("private");
          expect(out.url?.length).toBeGreaterThan(0);
          if (out.url && !out.url.includes(base)) {
            if (textWidth(out.url) === 1) expect(out.url).toBe(base[0]);
            else expect(out.url.endsWith("…")).toBe(true);
          }
          // The mode is never dropped, and gives up its full word only once the less important
          // segments are gone; it keeps its one-column short form.
          expect(out.mode?.length).toBeGreaterThan(0);
          if (out.mode !== "NORMAL") {
            expect(out.workspace).toBeUndefined();
            expect(out.tab).toBeUndefined();
          }
          // Room for all of it: nothing is cut.
          if (width >= textWidth("NORMAL") + 1 + cuesWidth + textWidth(`${host}/${path}`)) {
            expect(out.mode).toBe("NORMAL");
          }
        },
      ),
      { seed: 20261015, numRuns: 1000 },
    );
  });
});

describe("the mark of a running recording (docs/specs/recorded-apis.md behaviour 3)", () => {
  const mark = (recording: StatusInput["recording"]) =>
    statusSegments({ ...base, recording }).find((s) => s.id === "recording");

  test("names the recording and the operations seen, in words for a screen reader", () => {
    // The count says what it counts, so that a bare number is not read as a step or a tab.
    expect(mark({ name: "shop", count: 9 })).toMatchObject({
      text: "● rec shop 9 seen",
      label: "recording shop, 9 operations seen",
      side: "right",
      keep: true,
      cut: "end",
    });
    expect(mark({ name: "shop", count: 1 })?.label).toBe("recording shop, 1 operation seen");
    expect(mark({ name: "shop", count: 0 })).toMatchObject({
      text: "● rec shop 0 seen",
      label: "recording shop, 0 operations seen",
    });
    const fg = mark({ name: "shop", count: 9 })?.fg;
    expect(THEME_TOKENS.some((t) => t.name === fg)).toBe(true);
  });

  test("is absent without a recording", () => {
    expect(mark(undefined)).toBeUndefined();
    expect(mark(null)).toBeUndefined();
    expect(statusSegments(base).some((s) => s.id === "recording")).toBe(false);
  });

  // The order of docs/security/06-chrome-ui-rendering.md C3 with the mark in it: the mode's
  // one-column short form, then the error, security, private and in-use cues, then the mark, then
  // the kept URL, then the rest. The mark must be visible for as long as a request is observed,
  // so it stays at every width that holds the mode's column, every cue and `● rec…`; narrower,
  // it is dropped whole rather than cut to a glyph that means nothing alone (m7-a11y).
  const cues = {
    security: "insecure" as const,
    privateWindow: true,
    sharing: ["camera"],
    alerts: ["containers are off"],
    configErrors: [{ line: 3, path: "keys.x", message: "unknown key" }],
  };
  const cueIds = ["security", "private", "sharing", "alert", "error"];
  const rest = {
    agent: { waiting: 1, minutes: null, ran: false },
    update: { text: "update 0.2.0", tone: "urgent" as const },
    workspace: { name: "work", index: 1 },
    loading: true,
    tab: {
      index: 1,
      count: 2,
      title: "A long page title",
      url: "http://www.example.com/path",
      origin: { host: "www.example.com", base: "example.com" },
    },
  };
  const recording = { name: "shop", count: 9 };

  for (const toolbarHidden of [true, false]) {
    test(`outranks the URL and the rest, gives way to the cues (toolbar hidden: ${toolbarHidden})`, () => {
      const input: StatusInput = { mode: "insert", toolbarHidden, ...cues, ...rest };
      const without = statusSegments(input);
      const segs = statusSegments({ ...input, recording });
      const shown = without.filter((s) => cueIds.includes(s.id));
      const floor = 1 + shown.reduce((n, s) => n + 1 + textWidth(s.text), 0);
      const narrowest = floor + 1 + textWidth("● rec…");
      for (let w = 1; w <= statusWidth(segs) + 1; w++) {
        const fit = fitStatus(segs, w);
        const ids = fit.map((s) => s.id);
        const at = `${w}: ${fit.map((s) => s.text).join("|")}`;
        expect(statusWidth(fit), at).toBeLessThanOrEqual(w);
        expect(ids[0], at).toBe("mode");
        // The cues never give way to the mark: each one shown without it is shown with it.
        for (const id of fitStatus(without, w).map((s) => s.id)) {
          if (cueIds.includes(id)) expect(ids, at).toContain(id);
        }
        const rec = fit.find((s) => s.id === "recording");
        if (w >= narrowest)
          expect(rec?.text.startsWith("● rec…") || rec?.text.startsWith("● rec "), at).toBe(true);
        // Cut only at its end, never below `● rec…`.
        if (rec) expect(textWidth(rec.text), at).toBeGreaterThanOrEqual(textWidth("● rec…"));
        if (rec && rec.text !== "● rec shop 9 seen") {
          expect(rec.text.endsWith("…"), at).toBe(true);
          // `● rec …` would read as a word left out.
          expect(rec.text, at).not.toMatch(/\s…$/u);
          expect("● rec shop 9 seen".startsWith(rec.text.slice(0, -1)), at).toBe(true);
        }
        // The rest shows only beside the mark, and so does the URL, except cut to fewer columns
        // than `● rec…` as the last resort (C3), where the mark does not fit.
        for (const id of ["title", "tab", "workspace", "agent", "update", "loading"]) {
          if (ids.includes(id)) expect(rec, at).toBeDefined();
        }
        const url = fit.find((s) => s.id === "url");
        if (url && textWidth(url.text) >= textWidth("● rec…")) expect(rec, at).toBeDefined();
      }
      expect(texts(fitStatus(segs, statusWidth(segs))).recording).toBe("● rec shop 9 seen");
    });
  }

  // The error is cut, not dropped, when the room the mark and the mode's word gave up is enough.
  test("a config error beside the mark is cut, never dropped for it", () => {
    const input: StatusInput = {
      mode: "insert",
      workspace: { name: "work", index: 1 },
      loading: true,
      tab: { index: 1, count: 2, title: "A long page title" },
      configErrors: [{ line: 3, path: "keys.x", message: "unknown key" }],
    };
    const segs = statusSegments({ ...input, recording });
    for (let w = 1; w <= statusWidth(segs) + 1; w++) {
      const ids = fitStatus(segs, w).map((s) => s.id);
      if (fitStatus(statusSegments(input), w).some((s) => s.id === "error")) {
        expect(ids, `${w}`).toContain("error");
      }
    }
  });

  test("a long name is cut at its end, never the `● rec` before it", () => {
    const name = "a".repeat(32);
    const segs = statusSegments({ mode: "normal", recording: { name, count: 120 } });
    expect(texts(fitStatus(segs, textWidth("NORMAL") + 1 + 20)).recording).toBe(
      truncate(`● rec ${name} 120 seen`, 20, "end"),
    );
    expect(texts(fitStatus(segs, 1 + 1 + 6))).toEqual({ mode: "N", recording: "● rec…" });
  });
});

describe("the mark of a recording not kept (docs/specs/recorded-apis.md behaviour 3)", () => {
  const mark = (unkept: StatusInput["unkept"], more: Partial<StatusInput> = {}) =>
    statusSegments({ ...base, ...more, unkept }).find((s) => s.id === "unkept");

  test("names the recording, quietly, with words for a screen reader", () => {
    expect(mark(["shop"])).toMatchObject({
      text: "○ shop not kept",
      label: "recording shop not kept: :api lists it",
      fg: "--vimma-fg-dim",
      side: "right",
    });
    expect(mark(["shop", "shop2", "news"])).toMatchObject({
      text: "○ shop not kept +2",
      label: "recordings shop, shop2 and news not kept: :api lists them",
    });
    const fg = mark(["shop"])?.fg;
    expect(THEME_TOKENS.some((t) => t.name === fg)).toBe(true);
  });

  test("is absent with none, and leaves out the name that is recording again", () => {
    expect(mark(undefined)).toBeUndefined();
    expect(mark([])).toBeUndefined();
    expect(mark(["shop"], { recording: { name: "shop", count: 0 } })).toBeUndefined();
    expect(mark(["news", "shop"], { recording: { name: "shop", count: 0 } })?.text).toBe(
      "○ news not kept",
    );
  });

  // The bar of a 1280 px window holds about 150 columns. It never overflows; with ordinary names
  // every mark shows, and with the longest names a service can have (32 characters) the quiet
  // mark is the one that gives way, before the running recording and the allowance.
  test("at 1280 px: the bar fits, and the marks give way in their order", () => {
    const bar = (rec: string, unkept: string[], allowed: string) =>
      fitStatus(
        statusSegments({
          mode: "normal",
          workspace: { name: "work", index: 1 },
          tab: {
            index: 3,
            count: 12,
            title: "A long page title of a shop's product page with its many words",
            url: "https://www.example.com/products/oat-drink-1-l?ref=search&q=oat",
          },
          recording: { name: rec, count: 120 },
          unkept,
          agent: { waiting: 0, minutes: 9, ran: false, allowance: `▲ ${allowed} 49 more writes` },
        }),
        150,
      );
    const usual = bar("k-ruoka", ["shop", "news"], "shop");
    const at = usual.map((s) => s.text).join("|");
    expect(statusWidth(usual), at).toBeLessThanOrEqual(150);
    expect(texts(usual), at).toMatchObject({
      recording: "● rec k-ruoka 120 seen",
      unkept: "○ shop not kept +1",
      agent: "▲ shop 49 more writes",
    });
    const long = "a".repeat(32);
    const longest = bar(long, [`b${long.slice(1)}`, "shop"], `c${long.slice(1)}`);
    const at2 = longest.map((s) => s.text).join("|");
    expect(statusWidth(longest), at2).toBeLessThanOrEqual(150);
    expect(texts(longest).recording, at2).toBe(`● rec ${long} 120 seen`);
    expect(texts(longest).agent, at2).toBe(`▲ c${long.slice(1)} 49 more writes`);
    expect(texts(longest).unkept, at2).toBeUndefined();
  });
});

describe("the PDF viewer's page (docs/specs/pdf-mode.md)", () => {
  const pdf = {
    page: 4,
    pages: 120,
    label: "iv",
    find: { current: 0, total: 0 },
    doc: 1,
    drawn: true,
    ops: 0,
    width: 1280,
    height: 760,
    zoom: 1,
  };
  test("page 3/12 and page iv (4/120) beside the tab, nothing outside a PDF", () => {
    expect(
      texts(statusSegments({ ...base, pdf: { ...pdf, page: 3, pages: 12, label: "" } })).page,
    ).toBe("page 3/12");
    const segs = statusSegments({ ...base, pdf });
    expect(texts(segs).page).toBe("page iv (4/120)");
    const ids = segs.map((s) => s.id);
    expect(ids.indexOf("page")).toBe(ids.indexOf("tab") + 1);
    expect(texts(statusSegments(base)).page).toBeUndefined();
    expect(texts(statusSegments({ ...base, pdf: null })).page).toBeUndefined();
  });
});

// Issue #1119: the behaviours below were not pinned by any test, so mutation testing could change
// them unnoticed.
describe("truncateUrl: finding the host, exactly", () => {
  const www: UrlOrigin = { host: "www.example.com", base: "example.com" };
  const example: UrlOrigin = { host: "example.com", base: "example.com" };

  test("a scheme in the query does not hide the host before it", () => {
    // The bar drops https://, so the first :// may be in the query, after the host.
    const o = { host: "x.y.a.example", base: "a.example" };
    expect(truncateUrl("x.y.a.example/r?u=https://b.example/z", 13, o)).toBe("…y.a.example…");
  });

  test("the host is the first one after the scheme, or the first in a URL without one", () => {
    expect(truncateUrl("https://a.com/a.com/x/y/z", 15, { host: "a.com", base: "a.com" })).toBe(
      "https://a.com/…",
    );
    expect(truncateUrl("example.com/path/example.com/more", 20, example)).toBe(
      "example.com/path/ex…",
    );
  });

  test("an origin whose host is not in the text cuts the end, as without one", () => {
    expect(truncateUrl("https://other.org/long/path", 12, example)).toBe("https://oth…");
    expect(truncateUrl("about:blank", 3, null)).toBe("ab…");
    expect(truncateUrl("about:blank", 0, null)).toBeNull();
  });

  test("an IPv6 host is kept with its brackets", () => {
    const ip = { host: "::1", base: "::1" };
    expect(truncateUrl("http://[::1]:8080/very/long/path", 14, ip)).toBe("http://[::1]:…");
    expect(truncateUrl("http://[::1]:8080/very/long/path", 5, ip)).toBe("…[::…");
  });

  test("a URL exactly as wide as the room is whole; no room at all is nothing", () => {
    expect(truncateUrl("https://www.example.com/path", 28, www)).toBe(
      "https://www.example.com/path",
    );
    expect(truncateUrl("https://www.example.com/path", 27, www)).toBe(
      "https://www.example.com/pa…",
    );
    expect(truncateUrl("https://www.example.com/path", 0, www)).toBeNull();
    expect(truncateUrl("https://www.example.com/path", 5, www)).toBe("…exa…");
  });

  test("the host's leftmost labels go one at a time, marked; nothing after it, no mark", () => {
    expect(truncateUrl("https://www.example.com", 14, www)).toBe("…example.com");
    expect(truncateUrl("https://www.example.com/x", 14, www)).toBe("…example.com…");
    const deep = { host: "a.b.example.com", base: "example.com" };
    expect(truncateUrl("https://a.b.example.com/x", 14, deep)).toBe("…example.com…");
    expect(truncateUrl("https://a.b.example.com/x", 17, deep)).toBe("…a.b.example.com…");
    // A host outside its stated base domain is never split into labels.
    const odd = { host: "sub.other.org", base: "example.com" };
    expect(truncateUrl("https://sub.other.org/x", 12, odd)).toBe("…sub.other.…");
  });
});

describe("the URL segment's narrowest width", () => {
  const url = (text: string, origin: UrlOrigin | null) =>
    statusSegments({
      mode: "normal",
      toolbarHidden: true,
      tab: { index: 1, count: 1, title: "T", url: text, origin },
    }).find((s) => s.id === "url");
  const www = { host: "www.example.com", base: "example.com" };

  test("the base domain with its marks, or 12 columns without a host to keep", () => {
    expect(url("https://www.example.com/path", www)?.min).toBe(13);
    expect(url("https://www.example.com", www)?.min).toBe(12);
    expect(
      url("https://other.org/path/long", { host: "example.com", base: "example.com" })?.min,
    ).toBe(12);
    expect(url("https://www.example.com/path/that/is/long", null)?.min).toBe(12);
    expect(url("https://a.io", null)?.min).toBe(4);
  });

  test("a bare domain is marked in front only after a scheme kept before it (#2828)", () => {
    const ex = { host: "example.com", base: "example.com" };
    expect(url("https://example.com/path", ex)?.min).toBe(12);
    expect(url("http://example.com/path", ex)?.min).toBe(13);
  });

  test("the whole segment: on the right, dim, cut as a URL, never dropped", () => {
    expect(url("https://www.example.com/path", www)).toEqual({
      id: "url",
      text: "www.example.com/path",
      fg: "--vimma-fg-dim",
      bg: null,
      side: "right",
      priority: 4.9,
      min: 13,
      cut: "url",
      origin: www,
      keep: true,
      // The address neither holds nor briefly shows the auto bar: an arrival does
      // (docs/specs/statusbar-hide.md behaviour 6).
      hold: false,
      brief: null,
    });
  });
});

describe("displayUrl and the segments, exactly", () => {
  test("only a URL that starts with http(s):// loses it, and only when it is the whole text", () => {
    expect(displayUrl("view-source:https://example.com/")).toBe("view-source:https://example.com/");
    expect(displayUrl("xhttp://a.com/", { keepHttp: true })).toBe("xhttp://a.com/");
    expect(displayUrl("https://a.com/\nx")).toBe("https://a.com/\nx");
    expect(displayUrl("https://a.com/\nx", { keepHttp: true })).toBe("https://a.com/\nx");
  });

  test("no segments are no width", () => {
    expect(statusWidth([])).toBe(0);
  });

  test("a pane without a split number shows only its place", () => {
    const segs = statusSegments({ mode: "normal", pane: { index: 1, count: 2, splits: 3 } });
    expect(texts(segs).pane).toBe("pane 1/2");
  });

  test("the element segment only in ELEMENT mode", () => {
    const element = { kind: "paragraph", length: 3, seq: 1 };
    expect(statusSegments({ mode: "normal", element }).map((s) => s.id)).toEqual(["mode"]);
  });

  test("every segment's place, priority, floor and cut", () => {
    const segs = statusSegments({
      mode: "element",
      element: { kind: "paragraph", length: 1, seq: 1 },
      pending: ["g"],
      workspace: { name: "work", index: 1 },
      tab: { index: 1, count: 2, title: "Title", url: "https://example.com/a" },
      pdf: {
        page: 3,
        pages: 12,
        label: "",
        find: { current: 0, total: 0 },
        doc: 1,
        drawn: true,
        ops: 0,
        width: 1280,
        height: 760,
        zoom: 1,
      },
      loading: true,
      configErrors: [{ line: 3, path: "keys.x", message: "bad" }],
      alerts: ["one", "two"],
      find: { query: "x", current: 1, total: 2, notFound: false },
      update: { text: "update", tone: "info" },
      popups: "1 pop-up",
      downloads: { text: "↓ 1", label: "1 download", problem: false, kind: "progress" },
    } as StatusInput);
    expect(segs.map((s) => [s.id, s.side, s.priority, s.min, s.cut])).toEqual([
      ["mode", "left", 0, 1, "end"],
      ["element", "left", 1, 4, "end"],
      ["pending", "left", 1, 0, "none"],
      ["workspace", "left", 3, 6, "end"],
      ["tab", "left", 4, 0, "none"],
      ["page", "left", 4, 0, "none"],
      ["title", "left", 5, 8, "end"],
      ["loading", "right", 6, 0, "none"],
      ["error", "right", 2, 16, "end"],
      ["alert", "right", 2, 16, "end"],
      ["find", "right", 3, 8, "end"],
      ["update", "right", 6.5, 8, "end"],
      ["popups", "right", 4.5, 14, "end"],
      ["downloads", "right", 6.5, 0, "none"],
      ["url", "right", 8, 12, "middle"],
    ]);
    expect(texts(segs).alert).toBe("one · two");
    expect(texts(segs).element).toBe("paragraph · 1 char");
    expect(segs.find((s) => s.id === "url")?.fg).toBe("--vimma-fg-dim");
  });

  test("with the toolbar hidden and no origin, the URL keeps 12 columns at least", () => {
    const segs = statusSegments({
      mode: "normal",
      toolbarHidden: true,
      tab: { index: 1, count: 1, title: "T", url: "http://example.com/a/long/path" },
    });
    expect(segs.find((s) => s.id === "url")).toMatchObject({
      text: "http://example.com/a/long/path",
      min: 12,
      side: "right",
      fg: "--vimma-fg-dim",
      origin: null,
    });
  });
});

describe("fitStatus: the order things give way in, column by column", () => {
  // docs/security/06-chrome-ui-rendering.md C3: the mode's full word gives way first, then the
  // kept URL (down to nothing), and only then the cues that outrank it.
  test("toolbar hidden: an insecure page with its URL kept", () => {
    const segs = statusSegments({
      mode: "normal",
      toolbarHidden: true,
      security: "insecure",
      workspace: { name: "work", index: 1 },
      tab: {
        index: 1,
        count: 2,
        title: "A page title",
        url: "http://www.example.com/path",
        origin: { host: "www.example.com", base: "example.com" },
      },
    });
    const at = (width: number) => fitStatus(segs, width).map((s) => s.text);
    expect(at(60)).toEqual([
      "NORMAL",
      "● 1:work",
      "tab 1/2",
      "not secure",
      "http://www.example.com/p…",
    ]);
    expect(at(50)).toEqual(["NORMAL", "● 1:work", "tab 1/2", "not secure", "…example.com…"]);
    expect(at(45)).toEqual(["NORMAL", "● 1:work", "not secure", "…www.example.com…"]);
    expect(at(40)).toEqual(["NORMAL", "● 1:work", "not secure", "…example.com…"]);
    expect(at(36)).toEqual(["NORMAL", "not secure", "…www.example.com…"]);
    expect(at(33)).toEqual(["NORMAL", "not secure", "…example.com…"]);
    expect(at(30)).toEqual(["NORM…", "not secure", "…example.com…"]);
    expect(at(28)).toEqual(["NO…", "not secure", "…example.com…"]);
    expect(at(26)).toEqual(["N", "not secure", "…example.com…"]);
    expect(at(24)).toEqual(["N", "not secure", "…example.c…"]);
    // Narrower still, this pins only that the bar fits and leads with the mode: what gives way
    // there is current behaviour, not a decision C3 makes.
    for (let w = 1; w < 24; w++) {
      const fit = fitStatus(segs, w);
      expect(statusWidth(fit), `${w}`).toBeLessThanOrEqual(w);
      expect(fit[0]?.id, `${w}`).toBe("mode");
    }
  });

  const seg = (s: Partial<Segment> & Pick<Segment, "id" | "text" | "priority">): Segment => ({
    hold: false,
    brief: null,
    fg: "--vimma-fg-dim",
    bg: null,
    side: "left",
    min: 0,
    cut: "none",
    ...s,
  });

  test("a URL cut as a URL without being kept, a title cut at its end, a mode at its middle", () => {
    const segs = [
      seg({ id: "mode", text: "ABCDEFG", priority: 0, min: 1, cut: "middle" }),
      seg({
        id: "url",
        text: "https://www.example.com/path",
        priority: 6,
        min: 13,
        cut: "url",
        origin: { host: "www.example.com", base: "example.com" },
      }),
      seg({ id: "title", text: "A long page title", priority: 5, min: 8, cut: "end" }),
      seg({ id: "info", text: "info", priority: 7 }),
    ];
    const at = (width: number) => fitStatus(segs, width).map((s) => s.text);
    expect(fitStatus(segs, 60)).toBe(segs);
    // Exactly as wide as the bar fits as it is.
    expect(fitStatus(segs, statusWidth(segs))).toBe(segs);
    expect(at(50)).toEqual(["ABCDEFG", "https://www.example.com…", "A long page title"]);
    expect(at(45)).toEqual(["ABCDEFG", "…www.example.com…", "A long page title"]);
    expect(at(40)).toEqual(["ABCDEFG", "…example.com…", "A long page title"]);
    expect(at(30)).toEqual(["ABCDEFG", "A long page title"]);
    expect(at(22)).toEqual(["ABCDEFG", "A long page t…"]);
    expect(at(20)).toEqual(["ABCDEFG", "A long page…"]);
    expect(at(15)).toEqual(["ABCDEFG"]);
    expect(at(5)).toEqual(["AB…FG"]);
    expect(at(3)).toEqual(["A…G"]);
  });
});

describe("statusAnnouncement: what is said, and when it is said again", () => {
  const quiet: Announced = { mode: "normal", notFound: null };

  test("a failed search in command mode is not said, and is still remembered", () => {
    const find = { query: "x", current: 0, total: 0, notFound: true };
    const r = statusAnnouncement({ ...quiet, notFound: "k" }, { mode: "command", find });
    expect(r).toEqual({
      text: null,
      last: {
        mode: "normal",
        notFound: "k",
        agentWaiting: 0,
        element: null,
        hintTold: false,
        hover: null,
      },
    });
    // Without a URL the search is remembered by its query alone.
    expect(statusAnnouncement(quiet, { mode: "normal", find }).last.notFound).toBe("\nx");
  });

  test("a focused block is said only in ELEMENT mode", () => {
    const element = { kind: "paragraph", length: 12, seq: 3 };
    const r = statusAnnouncement({ ...quiet, element: 5 }, { mode: "normal", element });
    expect(r.text).toBeNull();
    expect(r.last.element).toBeNull();
  });

  test("a hint's outcomes are said only in hint mode", () => {
    const hint = { action: "hint.follow_new_tab" as const, label: "a" };
    expect(statusAnnouncement(quiet, { mode: "normal", hint }).text).toBeNull();
  });

  test("an agent question already said is not said again", () => {
    const r = statusAnnouncement(
      { ...quiet, agentWaiting: 1 },
      { mode: "normal", agentWaiting: 1 },
    );
    expect(r.text).toBeNull();
    expect(statusAnnouncement(quiet, { mode: "normal", agentWaiting: 2 }).text).toBe(
      "2 agent requests waiting",
    );
  });
});

describe("fitStatus: every width from 33 to 90 columns, with every cue", () => {
  // The order of docs/security/06-chrome-ui-rendering.md C3, one column at a time, from where
  // every cue fits: the title, loading and the tab's place go first; then the workspace; then the
  // mode's full word, then the kept URL toward its base domain. The URL takes back each column the
  // others free, and the mode its word. Below 33 columns the cues themselves give way; which one
  // goes when is current behaviour, not a decision C3 makes, so only fitting is pinned there.
  test("insert mode, an insecure private page with the camera in use, its URL kept", () => {
    const segs = statusSegments({
      mode: "insert",
      toolbarHidden: true,
      security: "insecure",
      privateWindow: true,
      sharing: ["camera"],
      workspace: { name: "work", index: 1 },
      loading: true,
      tab: {
        index: 1,
        count: 2,
        title: "A page title",
        url: "http://www.example.com/path",
        origin: { host: "www.example.com", base: "example.com" },
      },
    });
    for (let w = 1; w < 33; w++) {
      const fit = fitStatus(segs, w);
      expect(statusWidth(fit), `${w}`).toBeLessThanOrEqual(w);
      expect(fit[0]?.id, `${w}`).toBe("mode");
    }
    const widths = Array.from({ length: 58 }, (_, i) => i + 33);
    expect(
      widths.map((w) =>
        fitStatus(segs, w)
          .map((s) => s.text)
          .join("|"),
      ),
    ).toEqual([
      "I|not secure|using camera|private",
      "I…|not secure|using camera|private",
      "I|not secure|using camera|private|e",
      "I|not secure|using camera|private|e…",
      "I|not secure|using camera|private|…e…",
      "I|not secure|using camera|private|…ex…",
      "I|not secure|using camera|private|…exa…",
      "I|not secure|using camera|private|…exam…",
      "I|not secure|using camera|private|…examp…",
      "I|not secure|using camera|private|…exampl…",
      "I|not secure|using camera|private|…example…",
      "I|not secure|using camera|private|…example.…",
      "I|not secure|using camera|private|…example.c…",
      "I|not secure|using camera|private|…example.co…",
      "I|not secure|using camera|private|…example.com…",
      "I…|not secure|using camera|private|…example.com…",
      "IN…|not secure|using camera|private|…example.com…",
      "INS…|not secure|using camera|private|…example.com…",
      "INSE…|not secure|using camera|private|…example.com…",
      "INSERT|not secure|using camera|private|…example.com…",
      "INSERT|not secure|using camera|private|…example.com…",
      "INSERT|not secure|using camera|private|…example.com…",
      "INSERT|not secure|using camera|private|…example.com…",
      "INSERT|not secure|using camera|private|…www.example.com…",
      "INSERT|not secure|using camera|private|…www.example.com…",
      "INSERT|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:w…|not secure|using camera|private|…example.com…",
      "INSERT|● 1:wo…|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|…www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/p…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/pa…",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
      "INSERT|● 1:work|tab 1/2|not secure|using camera|private|http://www.example.com/path",
    ]);
  });
});

describe("statusSegments and truncateUrl: small cases", () => {
  test("a URL without a scheme keeps its base domain unmarked at the start", () => {
    const origin = { host: "example.com", base: "example.com" };
    expect(truncateUrl("example.com/path/long", 11, origin)).toBe("example.co…");
    expect(truncateUrl("example.com/path/long", 12, origin)).toBe("example.com…");
  });

  test("keepHttp drops https:// only at the start", () => {
    expect(displayUrl("xhttps://a.com/", { keepHttp: true })).toBe("xhttps://a.com/");
    expect(displayUrl("https://a.com/", { keepHttp: true })).toBe("a.com");
  });

  test("the private cues: the workspace's cut at its end, the window's on the right", () => {
    const ws = statusSegments({
      mode: "normal",
      workspace: { name: "p", index: 9, private: true },
    });
    expect(ws.find((s) => s.id === "workspace")).toMatchObject({
      cut: "end",
      min: 6,
      side: "left",
    });
    const win = statusSegments({ mode: "normal", toolbarHidden: true, privateWindow: true });
    expect(win.find((s) => s.id === "private")).toMatchObject({ side: "right", priority: 2 });
  });

  test("the PDF page segment is drawn in the bar's colour", () => {
    const pdf = {
      page: 1,
      pages: 2,
      label: "",
      find: { current: 0, total: 0 },
      doc: 1,
      drawn: true,
      ops: 0,
      width: 1,
      height: 1,
      zoom: 1,
    };
    expect(statusSegments({ mode: "normal", pdf }).find((s) => s.id === "page")?.fg).toBe(
      "--vimma-statusbar-fg",
    );
  });

  test("with the toolbar hidden, no URL is no URL segment", () => {
    expect(statusSegments({ mode: "normal", toolbarHidden: true }).map((s) => s.id)).toEqual([
      "mode",
    ]);
    const tab = { index: 1, count: 1, title: "T", url: null };
    const ids = statusSegments({ mode: "normal", toolbarHidden: true, tab }).map((s) => s.id);
    expect(ids).not.toContain("url");
  });
});

describe("truncateUrl and the agent and hover segments: exact edges", () => {
  test("a host named like the scheme is found after the scheme, not inside it", () => {
    const ftp = { host: "ftp", base: "ftp" };
    // Too narrow for scheme and host: the host after the scheme is what stays.
    expect(truncateUrl("ftp://ftp/long/path/here", 9, ftp)).toBe("…ftp…");
  });

  test("a URL that is its host alone and exactly as wide as the room is whole", () => {
    const example = { host: "example.com", base: "example.com" };
    expect(truncateUrl("example.com", 11, example)).toBe("example.com");
    expect(truncateUrl("https://example.com", 19, example)).toBe("https://example.com");
  });

  test("the hover segment is bright and cut at its end", () => {
    const segs = statusSegments({
      mode: "normal",
      hover: { text: "a long link target here", agent: false },
    });
    const hover = segs.find((s) => s.id === "hover");
    expect(hover).toMatchObject({ fg: "--vimma-fg-bright", cut: "end" });
    expect(fitStatus(segs, 22).find((s) => s.id === "hover")?.text).toBe("hover · a long…");
  });

  test("a standing write allowance is the agent's text, in the warning colour, and its label", () => {
    const agent = (more: object) =>
      statusSegments({
        mode: "normal",
        agent: { waiting: 0, minutes: 9, ran: false, ...more },
      }).find((s) => s.id === "agent");
    expect(agent({ allowance: "▲ github 7 more writes" })).toMatchObject({
      text: "▲ github 7 more writes",
      fg: "--vimma-text-yellow",
      label: "agent writes allowed: github 7 more writes",
    });
    // A question waiting comes first: the allowance is not said, nor its colour or label.
    const waiting = agent({ waiting: 1, allowance: "▲ github 7 more writes" });
    expect(waiting).toMatchObject({ text: "◇ agent 1?", fg: "--vimma-text-cyan" });
    expect(waiting).not.toHaveProperty("label");
  });

  // docs/specs/agent-one-question.md behaviour 7: tabs handed to the user are counted until
  // visited, in the warning colour, after a question waiting and before anything else.
  test("tabs handed to the user: ▲ agent 1 for you, in the warning colour", () => {
    const agent = (more: object) =>
      statusSegments({
        mode: "normal",
        agent: { waiting: 0, minutes: 9, ran: true, ...more },
      }).find((s) => s.id === "agent");
    expect(agent({ handoffs: "▲ agent 1 for you" })).toMatchObject({
      text: "▲ agent 1 for you",
      fg: "--vimma-text-yellow",
      dot: false,
    });
    expect(
      agent({ handoffs: "▲ agent 2 for you", allowance: "▲ github 7 more writes" })?.text,
    ).toBe("▲ agent 2 for you");
    // The question's own colour, not the warning's: the handed tab is not said yet.
    expect(agent({ handoffs: "▲ agent 1 for you", waiting: 1 })).toMatchObject({
      text: "◇ agent 1?",
      fg: "--vimma-text-cyan",
    });
    expect(agent({ handoffs: null })?.text).toBe("◇ agent ·");
  });
});

describe("fitStatus: segments at their limits", () => {
  const seg = (s: Partial<Segment> & Pick<Segment, "id" | "text" | "priority">): Segment => ({
    hold: false,
    brief: null,
    fg: "--vimma-fg-dim",
    bg: null,
    side: "left",
    min: 0,
    cut: "none",
    ...s,
  });
  const www = { host: "www.example.com", base: "example.com" };

  test("the mode keeps one column whatever its min, when all else is gone", () => {
    const segs = [
      seg({ id: "mode", text: "ABCDE", priority: 0, min: 3, cut: "middle" }),
      seg({ id: "info", text: "a long info text", priority: 8, min: 7, cut: "middle" }),
    ];
    expect(fitStatus(segs, 1).map((s) => s.text)).toEqual(["A"]);
  });

  test("a URL cut to exactly its min is still cut as a URL, keeping its domain", () => {
    const segs = [
      seg({ id: "mode", text: "N", priority: 0, min: 1 }),
      seg({
        id: "url",
        text: "https://www.example.com/path",
        priority: 8,
        min: 13,
        cut: "url",
        origin: www,
      }),
    ];
    // " N" + separator + 13 columns of URL.
    expect(fitStatus(segs, 15).map((s) => s.text)).toEqual(["N", "…example.com…"]);
  });

  test("a URL with no room left at all goes, rather than staying with no text", () => {
    const segs = [
      seg({ id: "mode", text: "N", priority: 0, min: 1 }),
      seg({ id: "url", text: "www.example.com/p", priority: 8, min: 0, cut: "url", origin: www }),
    ];
    expect(fitStatus(segs, 2)).toEqual([segs[0]]);
  });
});

describe("fitStatus: the mode, the cues, the recording mark and the kept URL share the room", () => {
  const seg = (s: Partial<Segment> & Pick<Segment, "id" | "text" | "priority">): Segment => ({
    hold: false,
    brief: null,
    fg: "--vimma-fg-dim",
    bg: null,
    side: "left",
    min: 0,
    cut: "end",
    ...s,
  });
  const mode = (text: string) => seg({ id: "mode", text, priority: 0, min: 1 });
  const mark = (text: string) => seg({ id: "recording", text, priority: 2.1, min: 6, keep: true });
  const error = (cut: Segment["cut"]) =>
    seg({ id: "error", text: "config error", priority: 2, min: 3, cut });
  const url = (text: string, origin: UrlOrigin | null) =>
    seg({
      id: "url",
      text,
      priority: 4.9,
      min: 12,
      cut: "url",
      keep: true,
      side: "right",
      ...(origin ? { origin } : {}),
    });
  const a = (host: string) => ({ host, base: "a.example" });
  const at = (segs: Segment[], width: number) => fitStatus(segs, width).map((s) => s.text);

  test("the mode's word gives way, and the mark only what is still missing", () => {
    const segs = [
      mode("INSERT"),
      mark("● rec a-very-long-name"),
      url("http://x.y.a.example/p?q=1", a("x.y.a.example")),
    ];
    expect(at(segs, 22)).toEqual(["IN…", "● rec…", "…a.example…"]);
  });

  test("the URL takes back exactly what the mode's word gave beyond the need", () => {
    const segs = [
      mode("NORMAL"),
      error("end"),
      mark("● rec shop"),
      url("www.a.example/path/to/x", a("www.a.example")),
    ];
    expect(at(segs, 37)).toEqual(["NORM…", "config error", "● rec…", "…a.example…"]);
  });

  test("the mark is cut to its floor before the URL is cut further", () => {
    const segs = [
      mode("INSERT"),
      error("none"),
      mark("● rec shop"),
      url("www.a.example/path/to/x", a("www.a.example")),
    ];
    expect(at(segs, 30)).toEqual(["I", "config error", "● rec…", "…a.exam…"]);
  });

  test("a mark that fits exactly at its floor stays, and the URL keeps one column", () => {
    const segs = [mode("NORMAL"), mark("● rec a-very-long-name"), url("about:preferences", null)];
    expect(at(segs, 10)).toEqual(["N", "● rec…", "a"]);
  });

  test("column by column with a cue, a title and a middle-cut segment", () => {
    const segs = [
      seg({ id: "mode", text: "NORMAL", priority: 0, min: 1, cut: "middle" }),
      error("none"),
      mark("● rec shop 12 seen"),
      {
        ...url("https://a.b.example.com/path/to", { host: "a.b.example.com", base: "example.com" }),
        min: 13,
      },
      seg({ id: "title", text: "Some page title", priority: 5, min: 3 }),
      seg({ id: "pos", text: "2/5", priority: 7, min: 3, cut: "middle" }),
    ];
    const widths = [1, 2, 3, 5, 8, 9, 10, 14, 15, 16, 21, 22, 23, 31, 35, 36, 40, 42, 46, 54, 63];
    expect(widths.map((w) => at(segs, w).join("|"))).toEqual([
      "N",
      "N…",
      "N|e",
      "N|…e…",
      "N|● rec…",
      "N…|● rec…",
      "N|● rec s…",
      "N|config error",
      "N…|config error",
      "N|config error|e",
      "N|config error|● rec…",
      "N…|config error|● rec…",
      "N|config error|● rec…|e",
      "N|config error|● rec…|…example…",
      "N|config error|● rec…|…example.com…",
      "N…|config error|● rec…|…example.com…",
      "NORMAL|config error|● rec…|…example.com…",
      "NORMAL|config error|● rec s…|…example.com…",
      "NORMAL|config error|● rec shop…|…example.com…",
      "NORMAL|config error|● rec shop 12 seen|…b.example.com…",
      "NORMAL|config error|● rec shop 12 seen|https://a.b.example.com…",
    ]);
  });

  test("a segment at the kept segments' bound does not make them yield", () => {
    const segs = [mode("NORMAL"), seg({ id: "x", text: "abcdef", priority: 2.5, min: 1 })];
    segs.push(url("www.a.example/path", a("www.a.example")));
    // At 2.4 the URL would take its room first: ["N", "abcdef", "…a.example…"].
    expect(at(segs, 20)).toEqual(["NORMAL", "a", "…a.example…"]);
  });
});

describe("truncateUrl: the host's brackets and its registrable domain", () => {
  const ex = { host: "example.com", base: "example.com" };

  test("brackets around the host are taken with it only in pairs", () => {
    expect(truncateUrl("https://example.com/xyz", 13, ex)).toBe("…example.com…");
    expect(truncateUrl("https://example.com]/abc", 14, ex)).toBe("…example.com…");
    expect(truncateUrl("https://[example.com/abc", 14, ex)).toBe("…example.com…");
  });

  test("a host that is its registrable domain is cut at its end, with nothing cut before it", () => {
    expect(truncateUrl("example.com/abcdef", 5, ex)).toBe("exam…");
  });

  test("the scroll area's word is shown whole or not at all", () => {
    const segs = statusSegments({ mode: "normal", scrollArea: true });
    expect(segs.find((s) => s.id === "scroll-area")).toMatchObject({
      text: "scroll area",
      priority: 8.5,
      min: 11,
      cut: "end",
    });
  });

  test("the allowance's label drops only a leading triangle", () => {
    const seg = statusSegments({
      mode: "normal",
      agent: { waiting: 0, minutes: 9, ran: false, allowance: "github ▲ 7 more" },
    }).find((s) => s.id === "agent");
    expect(seg?.label).toBe("agent writes allowed: github ▲ 7 more");
  });
});

// docs/specs/statusbar-hide.md: with `[statusbar] show = "auto"` the bar is hidden only in normal
// mode with nothing pending, loading, revealing or held (behaviour 4); it fails safe, so a new
// mode or segment shows the bar until someone decides otherwise (decisions 4 and 8).
describe("the status bar's auto rule (docs/specs/statusbar-hide.md)", () => {
  const NOW = 1_000_000;
  /** The rule's input for `input`'s bar, at NOW with no reveal time running. */
  const at = (
    input: StatusInput,
    over: Partial<Parameters<typeof statusbarShows>[0]> = {},
  ): Parameters<typeof statusbarShows>[0] => ({
    mode: input.mode,
    pending: input.pending ?? [],
    loading: input.loading ?? false,
    now: NOW,
    revealUntil: null,
    segments: statusSegments(input),
    ...over,
  });
  const read: StatusInput = {
    ...base,
    toolbarHidden: true,
    security: "secure",
    tab: { ...base.tab, origin: { host: "github.com", base: "github.com" } },
  };
  const shows = (input: StatusInput, over = {}) => statusbarShows(at(input, over));

  test("auto hides only in normal mode with nothing pending, loading or held", () => {
    expect(shows(read)).toBe(false);
    expect(shows({ ...read, pending: ["prefix"] })).toBe(true);
    expect(shows({ ...read, pending: ["3"] })).toBe(true);
    expect(shows({ ...read, pending: ["g"] })).toBe(true);
    expect(shows({ ...read, loading: true })).toBe(true);
    expect(shows({ ...read, loading: true, progress: 0.4 })).toBe(true);
    expect(shows(read, { revealUntil: NOW + 1 })).toBe(true);
    expect(shows(read, { revealUntil: NOW })).toBe(false);
    expect(shows(read, { revealUntil: NOW - 1 })).toBe(false);
    expect(shows({ ...read, security: "insecure" })).toBe(true);
    // A local file, an about: page and the start page carry no warning (Research).
    expect(shows({ ...read, security: "neutral" })).toBe(false);
  });

  test("every mode but normal shows the bar", () => {
    for (const mode of MODES) expect(shows({ ...read, mode })).toBe(mode !== "normal");
  });

  test("the rule reads the pending keys and the load it is given, not only the segments", () => {
    // The host passes the dispatcher's pending keys and the tab's load; a bar whose segments
    // were fitted away still shows for them.
    expect(statusbarShows(at(read, { pending: ["prefix"] }))).toBe(true);
    expect(statusbarShows(at(read, { loading: true }))).toBe(true);
    expect(statusbarShows(at(read, { mode: "insert" }))).toBe(true);
  });

  test("a reveal time that is not a number keeps the bar up", () => {
    expect(shows(read, { revealUntil: NaN })).toBe(true);
    expect(shows(read, { revealUntil: Infinity })).toBe(true);
    // A notice_ms the config would refuse still gives a reveal time in its range.
    expect(revealMs(NaN)).toBe(revealMs(NOTICE_BASE_MS.default));
    expect(revealMs(0)).toBe(revealMs(NOTICE_BASE_MS.min));
    expect(revealMs(1e9)).toBe(revealMs(NOTICE_BASE_MS.max));
  });

  test("the reveal time is twice notice_ms", () => {
    expect(revealMs(1500)).toBe(3000);
    expect(revealMs(NOTICE_BASE_MS.default)).toBe(3000);
    expect(revealMs(600)).toBe(1200);
    expect(revealMs(6000)).toBe(12_000);
  });

  /** What the bar shows at one moment, for startsReveal. */
  const moment = (input: StatusInput, place = "w1 t2") => ({
    mode: input.mode,
    place,
    url: input.tab?.url ?? null,
    loading: input.loading ?? false,
    segments: statusSegments(input),
  });

  test("a load, an address change and a selected tab start the reveal time", () => {
    const before = moment(read);
    // The window opens.
    expect(startsReveal(null, before)).toBe(true);
    // Nothing changed.
    expect(startsReveal(before, moment(read))).toBe(false);
    // The load ends; its start shows the bar by the load itself.
    expect(startsReveal(moment({ ...read, loading: true }), before)).toBe(true);
    expect(startsReveal(before, moment({ ...read, loading: true }))).toBe(false);
    // The address changes, also without a load (a fragment, pushState).
    const moved = { ...read, tab: { ...read.tab!, url: "https://github.com/#readme" } };
    expect(startsReveal(before, moment(moved))).toBe(true);
    // The bar's address is the host's (barUrl): an about:blank another site wrote names it, so
    // a new writer is a new address.
    const blank = (from: string) => ({
      ...read,
      tab: { ...read.tab!, url: `about:blank from ${from}` },
    });
    expect(startsReveal(moment(blank("a.example")), moment(blank("b.example")))).toBe(true);
    // Another tab, pane, view or workspace is selected, even on the same address.
    expect(startsReveal(before, moment(read, "w1 t3"))).toBe(true);
    expect(startsReveal(before, moment(read, "w2 t2"))).toBe(true);
    // The mode returns to normal; leaving it shows the bar by the mode itself.
    expect(startsReveal(moment({ ...read, mode: "insert" }), before)).toBe(true);
    expect(startsReveal(moment({ ...read, mode: "hint" }), before)).toBe(true);
    expect(startsReveal(before, moment({ ...read, mode: "insert" }))).toBe(false);
  });

  test("a title change does not start the reveal time", () => {
    const retitled = { ...read, tab: { ...read.tab!, title: "(3) GitHub" } };
    expect(startsReveal(moment(read), moment(retitled))).toBe(false);
  });

  test("a brief segment that appears or changes starts the reveal time", () => {
    const cases: [string, StatusInput, StatusInput][] = [
      [
        "find",
        { ...read, find: { query: "x", current: 1, total: 3 } },
        { ...read, find: { query: "x", current: 2, total: 3 } },
      ],
      [
        "downloads",
        {
          ...read,
          downloads: { text: "↓ a.zip 10%", label: "", problem: false, kind: "progress" },
        },
        { ...read, downloads: { text: "↓ done", label: "", problem: false, kind: "done" } },
      ],
      [
        "update",
        { ...read, update: { text: "⇡ 0.2.0 available", tone: "info" } },
        { ...read, update: { text: "⇡ 0.2.0 on restart", tone: "info" } },
      ],
      [
        "agent",
        { ...read, agent: { waiting: 0, minutes: null, ran: false } },
        { ...read, agent: { waiting: 0, minutes: null, ran: false, builtin: "◇ task 1/3" } },
      ],
      ["popups", { ...read, popups: "pop-up blocked" }, { ...read, popups: "pop-ups blocked" }],
      [
        "agent",
        { ...read, agent: { waiting: 0, minutes: null, ran: false, handoffs: "◇ 1 tab for you" } },
        { ...read, agent: { waiting: 0, minutes: null, ran: false, allowance: "▲ 3 writes" } },
      ],
      [
        "agent",
        // Each write a standing allowance lets run is shown as it happens (security/12): the
        // count of writes left is the state.
        { ...read, agent: { waiting: 0, minutes: null, ran: false, allowance: "▲ 3 writes" } },
        { ...read, agent: { waiting: 0, minutes: null, ran: false, allowance: "▲ 2 writes" } },
      ],
      [
        "agent",
        { ...read, agent: { waiting: 0, minutes: null, ran: false, allowance: "▲ 3 writes" } },
        { ...read, agent: { waiting: 0, minutes: null, ran: false, builtin: "◇ task 1/3" } },
      ],
    ];
    for (const [id, first, second] of cases) {
      const seg = statusSegments(first).find((s) => s.id === id);
      expect(seg, id).toMatchObject({ hold: false });
      expect(seg?.brief, id).not.toBeNull();
      expect(startsReveal(moment(read), moment(first)), id).toBe(true);
      expect(startsReveal(moment(first), moment(first)), id).toBe(false);
      expect(startsReveal(moment(first), moment(second)), id).toBe(true);
      // Going away does not reveal: nothing new is said.
      expect(startsReveal(moment(first), moment(read)), id).toBe(false);
    }
  });

  test("a running download and a connected agent do not hold the bar, nor restart its time as they run", () => {
    const at10 = { text: "↓ a.zip 10%", label: "", problem: false, kind: "progress" as const };
    const at11 = { ...at10, text: "↓ a.zip 11%" };
    const d10 = { ...read, downloads: at10 };
    const d11 = { ...read, downloads: at11 };
    expect(shows(d10)).toBe(false);
    expect(startsReveal(moment(d10), moment(d11))).toBe(false);
    const agent = { waiting: 0, minutes: 30, ran: false };
    const a30 = { ...read, agent };
    const a29 = { ...read, agent: { ...agent, minutes: 29 } };
    const ran = { ...read, agent: { ...agent, ran: true } };
    expect(shows(a30)).toBe(false);
    expect(shows(ran)).toBe(false);
    expect(startsReveal(moment(a30), moment(a29))).toBe(false);
    expect(startsReveal(moment(a30), moment(ran))).toBe(false);
    expect(startsReveal(moment(ran), moment(a30))).toBe(false);
    const task1 = { ...read, agent: { ...agent, builtin: "◇ task 1/3" } };
    const task2 = { ...read, agent: { ...agent, builtin: "◇ task 2/3" } };
    expect(shows(task1)).toBe(false);
    expect(startsReveal(moment(task1), moment(task2))).toBe(false);
    // A grant given to a connected agent is news.
    const bare = { ...read, agent: { waiting: 0, minutes: null, ran: false } };
    expect(startsReveal(moment(bare), moment(a30))).toBe(true);
  });

  test("each warning holds the bar", () => {
    const held: [string, StatusInput][] = [
      ["error", { ...read, configErrors: [{ path: "keys.x", message: "unknown action" }] }],
      [
        "error",
        { ...read, configErrors: [{ path: "ui.x", message: "unknown key", warning: true }] },
      ],
      ["alert", { ...read, alerts: ["containers are off: no workspaces"] }],
      ["security", { ...read, security: "insecure" }],
      ["sharing", { ...read, sharing: ["camera", "mic"] }],
      ["popups", { ...read, popups: popupCue({ bar: true, hint: "y allow · n block" }) }],
      [
        "downloads",
        { ...read, downloads: { text: "↓ failed", label: "", problem: true, kind: "failed" } },
      ],
      [
        "downloads",
        { ...read, downloads: { text: "↓ blocked", label: "", problem: true, kind: "blocked" } },
      ],
      ["update", { ...read, update: { text: "⇡ 0.2.0 security: :update", tone: "urgent" } }],
      ["update", { ...read, update: { text: "updates: check failed", tone: "warn" } }],
      ["update", { ...read, update: { text: "updates: no news for 9 days", tone: "warn" } }],
      ["agent", { ...read, agent: { waiting: 2, minutes: null, ran: false } }],
      ["agent", { ...read, agent: { waiting: 1, minutes: 30, ran: true, builtin: "◇ t 1/3" } }],
      ["recording", { ...read, recording: { name: "shop", count: 3 } }],
    ];
    for (const [id, input] of held) {
      const seg = statusSegments(input).find((s) => s.id === id);
      expect(seg, id).toMatchObject({ hold: true, brief: null });
      expect(shows(input), id).toBe(true);
      // Held past any reveal time, in normal mode with nothing pending or loading.
      expect(shows(input, { revealUntil: NOW - 60_000 }), id).toBe(true);
    }
  });

  test("a held bar stays held when fitting drops the holding segment", () => {
    // The rule reads statusSegments' whole list; the host fits a copy to the width.
    const input = { ...read, sharing: ["camera"], configErrors: [{ path: "", message: "bad" }] };
    const segments = statusSegments(input);
    expect(fitStatus(segments, 4).some((s) => s.hold)).toBe(false);
    expect(statusbarShows(at(input, { segments }))).toBe(true);
  });

  test("every segment says whether it holds, shows briefly or neither", () => {
    // Every segment id statusSegments makes, with what it does to the hidden bar. A new segment
    // fails here until its row is decided (decision 8).
    const expected: Record<string, "hold" | "brief" | "neither" | "either"> = {
      mode: "neither",
      element: "neither",
      hint: "neither",
      hover: "neither",
      "scroll-area": "neither",
      pending: "neither",
      workspace: "neither",
      temporary: "neither",
      view: "neither",
      tab: "neither",
      page: "neither",
      pane: "neither",
      title: "neither",
      loading: "neither",
      error: "hold",
      alert: "hold",
      recording: "hold",
      unkept: "brief",
      find: "brief",
      "agent-here": "brief",
      agent: "either",
      update: "either",
      popups: "either",
      downloads: "either",
      security: "hold",
      sharing: "hold",
      private: "neither",
      url: "neither",
    };
    const all: StatusInput = {
      ...read,
      mode: "element",
      pending: ["g"],
      element: { kind: "paragraph", length: 3, seq: 1 },
      hover: { text: "Menu", agent: false },
      scrollArea: true,
      temporary: 1,
      view: { index: 1, count: 2 },
      pdf: { page: 1, pages: 3, label: "" } as StatusInput["pdf"],
      pane: { index: 1, count: 2 },
      loading: true,
      configErrors: [{ path: "", message: "bad" }],
      alerts: ["x"],
      recording: { name: "a", count: 1 },
      unkept: ["b"],
      find: { query: "x", current: 1, total: 2 },
      agentHere: "claude",
      agent: { waiting: 0, minutes: null, ran: false },
      update: { text: "⇡ 0.2.0 available", tone: "info" },
      popups: "pop-up blocked",
      downloads: { text: "↓ done", label: "", problem: false, kind: "done" },
      security: "insecure",
      sharing: ["camera"],
      privateWindow: true,
    };
    const seen = new Set<string>();
    const inputs = [
      all,
      {
        ...all,
        mode: "hint" as const,
        hint: { action: "hint.follow_new_tab" as const, label: "sd" },
      },
    ];
    for (const input of inputs) {
      for (const s of statusSegments(input)) {
        seen.add(s.id);
        expect(Object.keys(expected), s.id).toContain(s.id);
        expect(typeof s.hold, s.id).toBe("boolean");
        expect(s.brief === null || typeof s.brief === "string", s.id).toBe(true);
        // Never both: a holding segment needs no reveal time.
        expect(s.hold && s.brief !== null, s.id).toBe(false);
        const kind = s.hold ? "hold" : s.brief !== null ? "brief" : "neither";
        if (expected[s.id] !== "either") expect(kind, s.id).toBe(expected[s.id]);
      }
    }
    expect([...seen].sort()).toEqual(Object.keys(expected).sort());
  });

  test("what a page writes never decides whether the bar shows (property)", async () => {
    const text = fc.string({ maxLength: 40 });
    await fc.assert(
      fc.property(
        fc.record({
          title: text,
          path: text,
          query: text,
          hover: text,
          agentHere: text,
          file: text,
        }),
        fc.constantFrom<SecurityLevel>("secure", "insecure", "neutral"),
        ({ title, path, query, hover, agentHere, file }, security) => {
          const plain = { ...read, security };
          const page: StatusInput = {
            ...plain,
            tab: { ...read.tab!, title, url: `https://github.com/${encodeURI(path)}` },
            find: { query: query || "x", current: 1, total: 2 },
            hover: { text: hover, agent: false },
            agentHere: agentHere || null,
            downloads: { text: `↓ ${file}`, label: file, problem: false, kind: "progress" },
          };
          expect(statusbarShows(at(page))).toBe(statusbarShows(at(plain)));
        },
      ),
    );
  });

  test("no warning, insecure, pending or loading state is ever hidden (property)", async () => {
    const input = fc.record({
      mode: fc.constantFrom(...MODES),
      pending: fc.constantFrom([], ["prefix"], ["2"], ["g"], ["prefix", "w"]),
      loading: fc.boolean(),
      toolbarHidden: fc.boolean(),
      security: fc.constantFrom<SecurityLevel>("secure", "insecure", "neutral"),
      sharing: fc.constantFrom([], ["camera"], ["mic", "screen"]),
      privateWindow: fc.boolean(),
      configErrors: fc.constantFrom(
        [],
        [{ path: "", message: "bad" }],
        [{ path: "ui.x", message: "unknown", warning: true }],
      ),
      alerts: fc.constantFrom([], ["containers are off"]),
      popups: fc.constantFrom(
        null,
        "pop-up blocked",
        popupCue({ bar: true, hint: "y allow · n block" }),
        "pop-ups blocked · :popups to allow",
      ),
      downloads: fc.constantFrom(
        null,
        { text: "↓ a 5%", label: "", problem: false, kind: "progress" as const },
        { text: "↓ failed", label: "", problem: true, kind: "failed" as const },
        { text: "↓ blocked", label: "", problem: true, kind: "blocked" as const },
        { text: "↓ done", label: "", problem: false, kind: "done" as const },
      ),
      update: fc.constantFrom(
        null,
        { text: "⇡ 1 security: :update", tone: "urgent" as const },
        { text: "⇡ 1 available", tone: "info" as const },
        { text: "updates: check failed", tone: "warn" as const },
      ),
      agent: fc.option(
        fc.record({
          waiting: fc.nat({ max: 3 }),
          minutes: fc.option(fc.nat({ max: 60 })),
          ran: fc.boolean(),
        }),
      ),
      recording: fc.option(fc.record({ name: fc.constant("a"), count: fc.nat({ max: 9 }) })),
      revealUntil: fc.option(fc.integer({ min: NOW - 10_000, max: NOW + 10_000 })),
    });
    await fc.assert(
      fc.property(input, ({ revealUntil, ...rest }) => {
        const i: StatusInput = { ...read, ...rest };
        const warned =
          (i.toolbarHidden && (i.security === "insecure" || i.sharing!.length > 0)) ||
          i.configErrors!.length > 0 ||
          i.alerts!.length > 0 ||
          i.popups === popupCue({ bar: true, hint: "y allow · n block" }) ||
          !!i.downloads?.problem ||
          (!!i.update && i.update.tone !== "info") ||
          (i.agent?.waiting ?? 0) > 0 ||
          !!i.recording;
        const busy =
          i.mode !== "normal" ||
          i.pending!.length > 0 ||
          !!i.loading ||
          (revealUntil !== null && revealUntil > NOW);
        expect(statusbarShows(at(i, { revealUntil }))).toBe(warned || busy);
      }),
    );
  });
});
