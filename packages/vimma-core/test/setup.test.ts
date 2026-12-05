import { describe, test, expect } from "vitest";
import {
  AMO_API,
  CURATED,
  PASSWORD_MANAGERS,
  amoCuratedUrl,
  amoEntries,
  amoSearchUrl,
  curatedOffline,
  flowAdvance,
  flowStep,
  flowChapters,
  flowKey,
  flowOffer,
  flowRecord,
  formatUsers,
  initialFlow,
} from "../src/system/setup.mjs";
import type { FlowContext, FlowState } from "../src/system/setup.mjs";

/** An AMO search result as the v5 API returns it. */
const amo = (over = {}) => ({
  guid: "x@example.com",
  slug: "x",
  type: "extension",
  name: { "en-US": "X" },
  summary: { "en-US": "Does x" },
  authors: [{ name: "Ann" }],
  average_daily_users: 1200,
  current_version: {
    file: { url: "https://addons.mozilla.org/firefox/downloads/file/1/x.xpi", hash: "sha256:ab" },
  },
  ...over,
});

describe("setup", () => {
  test("an AMO result off addons.mozilla.org or without a sha256 hash is dropped", () => {
    const file = (url: string, hash: string | undefined) => ({
      current_version: { file: { url, hash } },
    });
    const got = amoEntries([
      amo(file("http://addons.mozilla.org/f.xpi", "sha256:ab")),
      amo(file("https://evil.example/f.xpi", "sha256:ab")),
      amo(file("https://addons.mozilla.org.evil.example/f.xpi", "sha256:ab")),
      amo(file("https://addons.mozilla.org/f.xpi", "sha1:ab")),
      amo(file("https://addons.mozilla.org/f.xpi", undefined)),
      amo({ type: "statictheme" }),
      amo({ guid: "ok@e" }),
    ]);
    expect(got.map((a) => a.guid)).toEqual(["ok@e"]);
    expect(got[0]).toMatchObject({ name: "X", author: "Ann", summary: "Does x", users: 1200 });
  });

  test("malformed AMO answers are dropped or read as empty, never thrown on", () => {
    expect(amoEntries(null as unknown as unknown[])).toEqual([]);
    expect(amoEntries({ length: 1, 0: amo() } as unknown as unknown[])).toEqual([]);
    const dropped = amoEntries([
      null,
      "x",
      42,
      [amo()],
      amo({ guid: 1 }),
      amo({ slug: null }),
      amo({ current_version: null }),
      amo({ current_version: "v1" }),
      amo({ current_version: { file: null } }),
      amo({ current_version: { file: [] } }),
      amo({ current_version: { file: { url: 7, hash: "sha256:ab" } } }),
    ]);
    expect(dropped).toEqual([]);
    const [odd] = amoEntries([
      amo({
        name: null,
        summary: 5,
        // Not an array: AMO's authors list is read only as one.
        authors: { 0: { name: "Mallory" } },
        average_daily_users: "1200",
      }),
    ]);
    expect(odd).toMatchObject({ name: "x", author: "", summary: "", users: 0 });
    for (const authors of [null, "Ann", [], [null], ["Ann"], [{ name: 3 }]]) {
      expect(amoEntries([amo({ authors })])[0]?.author, JSON.stringify(authors)).toBe("");
    }
  });

  test("a curated slug answered with another guid is dropped", () => {
    const [first] = CURATED;
    if (!first) throw new Error("no curated add-on");
    const good = amo({ slug: first.slug, guid: first.guid });
    const bad = amo({ slug: first.slug, guid: "impostor@e" });
    expect(amoEntries([good], { curated: true })).toHaveLength(1);
    expect(amoEntries([bad], { curated: true })).toEqual([]);
    expect(amoEntries([amo()], { curated: true })).toEqual([]);
  });

  test("the curated list offline has no file", () => {
    expect(curatedOffline().map((a) => a.installed)).toEqual([false, false, false]);
    const [ublock, adguard] = CURATED;
    const offline = curatedOffline(new Set([adguard?.guid ?? ""]));
    expect(offline[0]).toEqual({ ...ublock, users: 0, url: "", hash: "", installed: false });
    expect(offline.map((a) => a.installed)).toEqual([false, true, false]);
  });

  test("searches AMO's public API for extensions by users, and the curated GUIDs in one request", () => {
    expect(AMO_API).toBe("https://addons.mozilla.org/api/v5/addons/");
    expect(amoSearchUrl("dark mode")).toBe(
      "https://addons.mozilla.org/api/v5/addons/search/?q=dark+mode&app=firefox&type=extension&sort=users",
    );
    expect(amoSearchUrl("a&b", "http://127.0.0.1:1/")).toBe(
      "http://127.0.0.1:1/search/?q=a%26b&app=firefox&type=extension&sort=users",
    );
    expect(amoCuratedUrl()).toBe(
      "https://addons.mozilla.org/api/v5/addons/search/?guid=" +
        encodeURIComponent(CURATED.map((c) => c.guid).join(",")) +
        "&app=firefox",
    );
    expect(amoCuratedUrl("http://127.0.0.1:1/")).toMatch(
      /^http:\/\/127\.0\.0\.1:1\/search\/\?guid=/,
    );
  });

  test("an AMO file on another port, or a URL that does not parse, is dropped", () => {
    const at = (url: string) => amo({ current_version: { file: { url, hash: "sha256:ab" } } });
    expect(amoEntries([at("https://addons.mozilla.org:8443/f.xpi")])).toEqual([]);
    expect(amoEntries([at("not a url")])).toEqual([]);
    expect(amoEntries([at("https://addons.mozilla.org:443/f.xpi")])).toHaveLength(1);
  });

  test("the hash is the whole value: sha256 and hex digits, any case", () => {
    const hashed = (hash: string) =>
      amoEntries([
        amo({ current_version: { file: { url: "https://addons.mozilla.org/f.xpi", hash } } }),
      ]).length;
    expect(hashed("SHA256:AB09")).toBe(1);
    for (const hash of ["sha256:", "xsha256:ab", "sha256:abz", "sha256:ab ", " sha256:ab"]) {
      expect(hashed(hash), hash).toBe(0);
    }
  });

  test("names are read in en-US, else the first language, and users must be a finite number", () => {
    const [e] = amoEntries([
      amo({ name: { fr: "Le X", "en-US": "X en" }, summary: { de: "Macht x", fr: "Fait x" } }),
    ]);
    expect(e).toMatchObject({ name: "X en", summary: "Macht x" });
    expect(amoEntries([amo({ name: { de: 1 } })])[0]?.name).toBe("x");
    expect(amoEntries([amo({ name: "", authors: [{ name: "Bo" }] })])[0]).toMatchObject({
      name: "x",
      author: "Bo",
    });
    for (const users of [Infinity, Number.NaN]) {
      expect(amoEntries([amo({ average_daily_users: users })])[0]?.users).toBe(0);
    }
    expect(amoEntries([amo({ average_daily_users: 0.5 })])[0]?.users).toBe(0.5);
    expect(amoEntries([amo({ current_version: { file: [] } })])).toEqual([]);
    expect(amoEntries([amo({ current_version: [{ file: {} }] })])).toEqual([]);
  });

  test("an entry keeps AMO's file and marks what is installed", () => {
    const [e] = amoEntries([amo()], { installed: new Set(["x@example.com"]) });
    expect(e).toEqual({
      guid: "x@example.com",
      slug: "x",
      name: "X",
      author: "Ann",
      summary: "Does x",
      users: 1200,
      url: "https://addons.mozilla.org/firefox/downloads/file/1/x.xpi",
      hash: "sha256:ab",
      installed: true,
    });
    expect(amoEntries([amo()])[0]?.installed).toBe(false);
  });

  test("curated answers come back in the curated order, whatever order AMO sends", () => {
    const answer = [...CURATED].reverse().map((c) => amo({ slug: c.slug, guid: c.guid }));
    const got = amoEntries(answer, { curated: true });
    expect(got.map((a) => a.guid)).toEqual(CURATED.map((c) => c.guid));
    const search = amoEntries(answer);
    expect(search.map((a) => a.guid)).toEqual(answer.map((a) => a.guid));
  });

  test("user counts read as 999, 1.2k, 12k, 1.2M and 12M", () => {
    expect(formatUsers(0)).toBe("0 users");
    expect(formatUsers(999)).toBe("999 users");
    expect(formatUsers(1000)).toBe("1.0k users");
    expect(formatUsers(1234)).toBe("1.2k users");
    expect(formatUsers(10_000)).toBe("10k users");
    expect(formatUsers(1_000_000)).toBe("1.0M users");
    expect(formatUsers(1_234_567)).toBe("1.2M users");
    expect(formatUsers(10_000_000)).toBe("10M users");
    expect(formatUsers(12_345_678)).toBe("12M users");
  });

  test("a user count rounds first, so it never shows 10.0k, 1000k or 10.0M (#1190)", () => {
    expect(formatUsers(9_949)).toBe("9.9k users");
    expect(formatUsers(9_950)).toBe("9.9k users");
    expect(formatUsers(9_951)).toBe("10k users");
    expect(formatUsers(9_999)).toBe("10k users");
    expect(formatUsers(10_499)).toBe("10k users");
    expect(formatUsers(10_500)).toBe("11k users");
    expect(formatUsers(999_499)).toBe("999k users");
    expect(formatUsers(999_500)).toBe("1.0M users");
    expect(formatUsers(999_999)).toBe("1.0M users");
    expect(formatUsers(9_949_999)).toBe("9.9M users");
    expect(formatUsers(9_950_000)).toBe("9.9M users");
    expect(formatUsers(9_950_001)).toBe("10M users");
    expect(formatUsers(9_999_999)).toBe("10M users");
  });

  test("a curated GUID answered under another slug is dropped too", () => {
    const [first] = CURATED;
    if (!first) throw new Error("no curated add-on");
    expect(amoEntries([amo({ slug: "lookalike", guid: first.guid })], { curated: true })).toEqual(
      [],
    );
  });

  test("the file and its hash must be a JSON object and a string, not an array", () => {
    const url = "https://addons.mozilla.org/f.xpi";
    const listed = Object.assign([], { url, hash: "sha256:ab" });
    expect(amoEntries([amo({ current_version: { file: listed } })])).toEqual([]);
    expect(amoEntries([amo({ current_version: { file: { url, hash: ["sha256:ab"] } } })])).toEqual(
      [],
    );
  });
});

// docs/specs/setup-v2.md behaviours 3-11: the chapters, saving per step, and the page keys.
describe("setup v2 flow", () => {
  // Two chapters, so that stop screens between chapters and the last one are both reached.
  const chapters = flowChapters([
    "content_blocker",
    "search_engine",
    "colours",
    "default_browser",
    "bring_your_data",
  ]);
  const ctx = (over: Partial<FlowContext> = {}): FlowContext => ({
    count: 3,
    selected: () => 0,
    addons: [],
    ready: true,
    ...over,
  });
  const run = (state: FlowState, ks: string[], c = ctx()) => {
    let r: ReturnType<typeof flowKey> = { state, effect: null };
    for (const k of ks) r = flowKey(r.state, k, c);
    return r;
  };
  const at = (s: FlowState) =>
    s.screen === "step"
      ? chapters[s.chapter]!.steps[s.step]!.id
      : s.screen === "stop"
        ? `stop:${chapters[s.chapter]!.id}`
        : s.screen;
  const fresh = (blocked = false) => initialFlow({ chapters, blocked });
  /** At step `id`, from the welcome screen, by skipping. */
  const goTo = (id: string, blocked = false) => {
    let r = run(fresh(blocked), ["enter"]);
    for (let i = 0; at(r.state) !== id; i++) {
      if (i > 20 || r.state.screen === "closed") throw new Error(`never reached ${id}`);
      r = run(r.state, [r.state.screen === "stop" ? "enter" : "s"]);
    }
    return r.state;
  };

  test("only the steps built so far are in the flow, chapter digits kept", () => {
    expect(flowChapters().map((c) => [c.digit, c.steps.map((s) => s.id)])).toEqual([
      [1, ["content_blocker", "password_manager", "saved_passwords", "search_engine", "colours"]],
      [2, ["default_browser", "bring_your_data"]],
      [3, ["address_bar", "tab_line"]],
      [4, ["prefix_key", "hint_letters"]],
      [5, ["updates", "agents"]],
    ]);
    expect(chapters.map((c) => c.digit)).toEqual([1, 2]);
  });

  test("enter on the welcome screen starts at the first chapter", () => {
    expect(at(run(fresh(), ["enter"]).state)).toBe("content_blocker");
  });

  test("a digit on the welcome screen opens that chapter", () => {
    const r = run(fresh(), ["2"], ctx({ selected: () => 1 }));
    expect(at(r.state)).toBe("default_browser");
    expect(r.state.cursor).toBe(1);
    expect(run(fresh(), ["9"]).state.screen).toBe("welcome");
    // From a step and a stop screen too.
    expect(at(run(goTo("colours"), ["1"]).state)).toBe("content_blocker");
  });

  test("enter on a setting step plans one write and opens the next step", () => {
    const s = goTo("search_engine");
    const r = run(s, ["j", "enter"]);
    expect(r.effect).toEqual({ type: "save", step: "search_engine", index: 1 });
    expect(at(r.state)).toBe("search_engine");
    const next = flowAdvance(r.state, ctx({ selected: () => 2 }), ['[search] default = "Bing"']);
    expect(at(next.state)).toBe("colours");
    expect(next.state.cursor).toBe(2);
    expect(next.state.saved).toEqual([
      { chapter: "essentials", step: "search_engine", lines: ['[search] default = "Bing"'] },
    ]);
  });

  test("enter on an action step runs it and opens the next step", () => {
    const addons = amoEntries([amo(), amo({ guid: "y@e", slug: "y" })]);
    const c = ctx({ count: 2, addons });
    const blocker = goTo("content_blocker");
    // Nothing marked: on to the next step.
    expect(at(run(blocker, ["enter"], c).state)).toBe("search_engine");
    const marked = run(blocker, ["j", "space", "enter"], c);
    expect(marked.effect).toEqual({ type: "install", addons: [addons[1]] });
    expect(at(marked.state)).toBe("content_blocker");
    const moved = flowAdvance(marked.state, c, ["Installed y"]);
    expect(at(moved.state)).toBe("search_engine");
    expect(moved.state.marked.size).toBe(0);
    const browser = run(goTo("default_browser"), ["enter"]);
    expect(browser.effect).toEqual({ type: "action", step: "default_browser", index: 0 });
  });

  test("s moves on and plans nothing", () => {
    const r = run(goTo("search_engine"), ["j", "s"]);
    expect(r.effect).toBeNull();
    expect(at(r.state)).toBe("colours");
    expect(r.state.saved).toEqual([]);
  });

  test("h returns to the previous step with the value in force selected", () => {
    const s = goTo("colours");
    const r = run(s, ["h"], ctx({ selected: () => 2 }));
    expect(at(r.state)).toBe("search_engine");
    expect(r.state.cursor).toBe(2);
    // Across a chapter, from a stop screen, and from the first step to the welcome screen.
    expect(at(run(goTo("default_browser"), ["h"]).state)).toBe("stop:essentials");
    expect(at(run(run(goTo("colours"), ["s"]).state, ["h"]).state)).toBe("colours");
    expect(at(run(goTo("content_blocker"), ["h"]).state)).toBe("welcome");
  });

  test("back then enter saves again, replacing that step's saved line", () => {
    let s = flowAdvance(run(goTo("search_engine"), ["enter"]).state, ctx(), ["[search] a"]).state;
    s = run(s, ["h", "enter"]).state;
    s = flowAdvance(s, ctx(), ["[search] b"]).state;
    expect(s.saved.map((x) => x.lines)).toEqual([["[search] b"]]);
    // Back again, then a save that wrote nothing (the value in force) or a skip: the run's
    // real write stays listed, so the stop screens still name it.
    s = flowAdvance(run(s, ["h", "enter"]).state, ctx(), []).state;
    expect(s.saved.map((x) => x.lines)).toEqual([["[search] b"]]);
    s = run(s, ["h", "s"]).state;
    expect(s.saved.map((x) => x.lines)).toEqual([["[search] b"]]);
  });

  test("an action done this run stays listed when the step is passed again", () => {
    let s = flowAdvance(goTo("default_browser"), ctx(), ["made the default browser"]).state;
    // Back to the step, then "Go on" or "Not now": the action cannot be undone, so it stays.
    s = flowAdvance(run(s, ["h"]).state, ctx(), []).state;
    expect(s.saved.map((x) => x.lines)).toEqual([["made the default browser"]]);
    // A later action on the same step replaces what it did before.
    s = flowAdvance(run(s, ["h"]).state, ctx(), [
      "asked the system to make Vimma the default",
    ]).state;
    expect(s.saved.map((x) => x.lines)).toEqual([["asked the system to make Vimma the default"]]);
  });

  test("add-ons installed on a second pass are listed with those installed before", () => {
    const blocker = goTo("content_blocker");
    let s = flowAdvance(blocker, ctx(), ["uBlock Origin installed"]).state;
    // Back to the content blocker, another add-on installed: both stay installed, both listed.
    s = flowAdvance(run(s, ["h"]).state, ctx(), ["Privacy Badger installed"]).state;
    expect(s.saved.map((x) => x.lines)).toEqual([
      ["uBlock Origin installed", "Privacy Badger installed"],
    ]);
    // The same add-on again (already installed) is listed once; nothing installed keeps both.
    s = flowAdvance(run(s, ["h"]).state, ctx(), ["uBlock Origin installed"]).state;
    s = flowAdvance(run(s, ["h"]).state, ctx(), []).state;
    expect(s.saved.map((x) => x.lines)).toEqual([
      ["uBlock Origin installed", "Privacy Badger installed"],
    ]);
  });

  test("q and esc close from every step and stop screen", () => {
    for (const id of ["content_blocker", "search_engine", "colours", "stop:essentials"]) {
      for (const key of ["q", "esc"]) {
        const r = run(goTo(id), [key]);
        expect(r.effect, `${id} ${key}`).toEqual({ type: "close" });
        expect(r.state.screen).toBe("closed");
      }
    }
    expect(run(fresh(), ["q"]).effect).toEqual({ type: "close" });
    expect(run(run(fresh(), ["q"]).state, ["enter"]).effect).toBeNull();
  });

  test("esc in the search field leaves the field, a second esc leaves the page", () => {
    const opened = run(goTo("content_blocker"), ["/"]);
    expect(opened.effect).toEqual({ type: "search" });
    expect(opened.state.searching).toBe(true);
    const left = run(opened.state, ["esc"]);
    expect(left.effect).toEqual({ type: "blur" });
    expect(left.state.searching).toBe(false);
    expect(at(left.state)).toBe("content_blocker");
    expect(run(left.state, ["esc"]).effect).toEqual({ type: "close" });
    // enter in the field searches and leaves it; other keys are the field's.
    const searched = run(opened.state, ["enter"]);
    expect(searched.effect).toEqual({ type: "run-search" });
    expect(searched.state.searching).toBe(false);
    expect(run(opened.state, ["q"]).state).toBe(opened.state);
  });

  test("the last step of a chapter opens its stop screen", () => {
    const r = run(goTo("colours"), ["s"]);
    expect(at(r.state)).toBe("stop:essentials");
    expect(r.effect).toEqual({ type: "chapter-done", chapter: "essentials" });
    const on = run(r.state, ["enter"]);
    expect(at(on.state)).toBe("default_browser");
  });

  test("the last stop screen closes on enter, q and esc", () => {
    const last = run(goTo("bring_your_data"), ["s"]);
    expect(at(last.state)).toBe("stop:moving_in");
    expect(last.state.done).toBe(true);
    for (const key of ["enter", "q", "esc"]) {
      expect(run(last.state, [key]).effect).toEqual({ type: "close" });
    }
    expect(goTo("stop:essentials").done).toBe(false);
  });

  test("enter before the view arrives does nothing", () => {
    // The step's list is still being read: an index now could name a row of an older list.
    const s = goTo("search_engine");
    const r = run(s, ["enter"], ctx({ ready: false }));
    expect(r.effect).toBeNull();
    expect(r.state).toBe(s);
    // Skip, back and leave still work.
    expect(at(run(s, ["s"], ctx({ ready: false })).state)).toBe("colours");
    expect(run(s, ["q"], ctx({ ready: false })).effect).toEqual({ type: "close" });
    // Action steps are not lists of the host's: the content blocker's enter still works.
    expect(at(run(goTo("content_blocker"), ["enter"], ctx({ ready: false })).state)).toBe(
      "search_engine",
    );
  });

  test("with a config parse error, setting steps can only skip", () => {
    const s = goTo("search_engine", true);
    const r = run(s, ["enter"]);
    expect(r.effect).toBeNull();
    expect(r.state).toBe(s);
    expect(at(run(s, ["s"]).state)).toBe("colours");
    // Action steps still work.
    expect(run(goTo("default_browser", true), ["enter"]).effect).toEqual({
      type: "action",
      step: "default_browser",
      index: 0,
    });
  });

  test("j and k stay inside the list; space marks only on the content blocker step", () => {
    const s = goTo("search_engine");
    expect(run(s, ["k"]).state.cursor).toBe(0);
    expect(run(s, ["j", "j", "j", "j"]).state.cursor).toBe(2);
    expect(run(s, ["space"]).state).toBe(s);
    const addons = amoEntries([amo()]);
    const c = ctx({ count: 1, addons });
    const marked = run(goTo("content_blocker"), ["space"], c).state;
    expect([...marked.marked.keys()]).toEqual(["x@example.com"]);
    expect(run(marked, ["space"], c).state.marked.size).toBe(0);
  });
  test("an installed add-on and the offline list cannot be marked", () => {
    const installed = amoEntries([amo({ guid: "in@e" })], { installed: new Set(["in@e"]) });
    expect(installed[0]?.installed).toBe(true);
    const blocker = goTo("content_blocker");
    expect(run(blocker, ["space"], ctx({ count: 1, addons: installed })).state.marked.size).toBe(0);
    const offline = curatedOffline();
    expect(run(blocker, ["space"], ctx({ count: 3, addons: offline })).state.marked.size).toBe(0);
  });

  test("enter installs the marked add-ons, without one installed meanwhile", () => {
    const addons = amoEntries([amo(), amo({ guid: "y@e", slug: "y" })]);
    const c = ctx({ count: 2, addons });
    const both = run(goTo("content_blocker"), ["space", "j", "space"], c).state;
    const [x, y] = addons;
    if (!x || !y) throw new Error("no add-ons");
    const marked = new Map([
      [x.guid, { ...x, installed: true }],
      [y.guid, y],
    ]);
    expect(run({ ...both, marked }, ["enter"], c).effect).toEqual({ type: "install", addons: [y] });
  });

  describe("the prefix step's own key (decision 21)", () => {
    const keys = flowChapters(["prefix_key", "hint_letters"]);
    const own = (over: Partial<FlowContext> = {}) =>
      ctx({ count: 2, recordRow: (i: number) => (i === 1 ? "new" : null), ...over });
    const onPrefix = (c = own()) => {
      const r = flowKey(initialFlow({ chapters: keys }), "enter", c);
      expect(r.state.chapters[r.state.chapter]?.steps[r.state.step]?.id).toBe("prefix_key");
      return r.state;
    };
    const go = (s: FlowState, ks: string[], c = own()) => {
      let r: ReturnType<typeof flowKey> = { state: s, effect: null };
      for (const k of ks) r = flowKey(r.state, k, c);
      return r;
    };

    test("enter on choose your own waits for a key; nothing is saved yet", () => {
      const r = go(onPrefix(), ["j", "enter"]);
      expect(r.effect).toBeNull();
      expect(r.state.recording).toEqual({ chord: null, refused: null });
      // enter with no key pressed yet does nothing.
      expect(go(r.state, ["enter"]).effect).toBeNull();
    });

    test("a key pressed is shown; enter saves it at that row", () => {
      const waiting = go(onPrefix(), ["j", "enter"]).state;
      const pressed = flowRecord(waiting, "ctrl+a", null);
      expect(pressed.recording).toEqual({ chord: "ctrl+a", refused: null });
      expect(go(pressed, ["enter"]).effect).toEqual({
        type: "save",
        step: "prefix_key",
        index: 1,
        chord: "ctrl+a",
      });
      // Another key replaces it.
      expect(flowRecord(pressed, "alt+w", null).recording?.chord).toBe("alt+w");
    });

    test("a refused key is shown with why, and enter does not save it", () => {
      const waiting = go(onPrefix(), ["j", "enter"]).state;
      const no = flowRecord(waiting, "ctrl+l", "ctrl+l already runs focus_urlbar");
      expect(no.recording).toEqual({
        chord: "ctrl+l",
        refused: "ctrl+l already runs focus_urlbar",
      });
      expect(go(no, ["enter"]).effect).toBeNull();
    });

    test("while waiting, the page's keys are not the page's: only esc and enter are", () => {
      const waiting = go(onPrefix(), ["j", "enter"]).state;
      for (const k of ["q", "s", "h", "j", "k", "1", "space", "/"]) {
        const r = go(waiting, [k]);
        expect(r.effect, k).toBeNull();
        expect(r.state, k).toEqual(waiting);
      }
    });

    test("esc goes back to the list, on the same row; a second esc leaves", () => {
      const waiting = flowRecord(go(onPrefix(), ["j", "enter"]).state, "ctrl+a", null);
      const back = go(waiting, ["esc"]);
      expect(back.effect).toBeNull();
      expect(back.state.recording).toBeNull();
      expect(back.state.cursor).toBe(1);
      expect(go(back.state, ["esc"]).effect).toEqual({ type: "close" });
    });

    test("flowRecord does nothing unless the page is waiting for a key", () => {
      const s = onPrefix();
      expect(flowRecord(s, "ctrl+a", null)).toBe(s);
    });

    test("enter on ctrl+b saves that row; space there does nothing", () => {
      expect(go(onPrefix(), ["enter"]).effect).toEqual({
        type: "save",
        step: "prefix_key",
        index: 0,
      });
      expect(go(onPrefix(), ["space"]).state.recording).toBeNull();
    });

    test("a prefix of one's own in force: enter writes nothing, space records another", () => {
      const c = own({ recordRow: (i: number) => (i === 1 ? "in-force" : null) });
      const s = { ...onPrefix(c), cursor: 1 };
      expect(go(s, ["enter"], c).effect).toEqual({ type: "save", step: "prefix_key", index: 1 });
      expect(go(s, ["space"], c).state.recording).toEqual({ chord: null, refused: null });
      // space on a new row records too.
      expect(go({ ...onPrefix(), cursor: 1 }, ["space"]).state.recording).not.toBeNull();
    });

    test("a step that cannot save, or a list not drawn yet, never waits for a key", () => {
      const blocked = { ...onPrefix(), blocked: true, cursor: 1 };
      expect(go(blocked, ["enter"]).state.recording).toBeNull();
      expect(go(blocked, ["space"]).state.recording).toBeNull();
      const notReady = own({ ready: false });
      expect(go({ ...onPrefix(), cursor: 1 }, ["enter"], notReady).state.recording).toBeNull();
    });

    test("leaving the step ends the wait: a saved key opens the next step without it", () => {
      const waiting = flowRecord(go(onPrefix(), ["j", "enter"]).state, "ctrl+a", null);
      const next = flowAdvance(waiting, own(), ['[keys] prefix = "ctrl+a"']);
      expect(next.state.recording).toBeNull();
    });
  });
});

// docs/specs/password-storage.md behaviour 5 and decisions 6 and 10: the password manager step,
// an add-on step of the content blocker's kind, and the saved passwords step's primary password
// offer.
describe("the password steps", () => {
  const chapters = flowChapters([
    "content_blocker",
    "password_manager",
    "saved_passwords",
    "search_engine",
  ]);
  const ctx = (over: Partial<FlowContext> = {}): FlowContext => ({
    count: 2,
    selected: () => 0,
    addons: [],
    ready: true,
    ...over,
  });
  const run = (state: FlowState, ks: string[], c = ctx()) => {
    let r: ReturnType<typeof flowKey> = { state, effect: null };
    for (const k of ks) r = flowKey(r.state, k, c);
    return r;
  };
  const at = (s: FlowState) =>
    s.screen === "step" ? chapters[s.chapter]!.steps[s.step]!.id : s.screen;
  const goTo = (id: string) => {
    let r = run(initialFlow({ chapters }), ["enter"]);
    for (let i = 0; at(r.state) !== id; i++) {
      if (i > 10 || r.state.screen !== "step") throw new Error(`never reached ${id}`);
      r = run(r.state, ["s"]);
    }
    return r.state;
  };

  test("the password manager step lists the curated password managers", () => {
    expect(PASSWORD_MANAGERS.map((c) => [c.name, c.slug, c.guid])).toEqual([
      ["Bitwarden", "bitwarden-password-manager", "{446900e4-71c2-419f-a6a7-df9c091e268b}"],
      ["Proton Pass", "proton-pass", "78272b6fa58f4a1abaac99321d503a20@proton.me"],
      ["KeePassXC-Browser", "keepassxc-browser", "keepassxc-browser@keepassxc.org"],
    ]);
    expect(amoCuratedUrl(AMO_API, PASSWORD_MANAGERS)).toBe(
      `${AMO_API}search/?guid=` +
        encodeURIComponent(PASSWORD_MANAGERS.map((c) => c.guid).join(",")) +
        "&app=firefox",
    );
    expect(curatedOffline(new Set(), PASSWORD_MANAGERS).map((a) => a.name)).toEqual([
      "Bitwarden",
      "Proton Pass",
      "KeePassXC-Browser",
    ]);
    // Pinned as the content blockers are: a password manager's slug under another GUID, or a
    // content blocker, is not one of this step's curated entries.
    const [bitwarden] = PASSWORD_MANAGERS;
    const ublock = amo({ slug: CURATED[0]!.slug, guid: CURATED[0]!.guid });
    const fake = amo({ slug: bitwarden!.slug, guid: "fake@e" });
    const real = amo({ slug: bitwarden!.slug, guid: bitwarden!.guid });
    expect(
      amoEntries([ublock, fake, real], { curated: true, list: PASSWORD_MANAGERS }).map(
        (a) => a.guid,
      ),
    ).toEqual([bitwarden!.guid]);
  });

  test("the password manager step marks, searches and installs as the content blocker does", () => {
    const addons = amoEntries([amo(), amo({ guid: "y@e", slug: "y" })]);
    const c = ctx({ addons });
    const s = goTo("password_manager");
    expect(run(s, ["/"]).effect).toEqual({ type: "search" });
    const marked = run(s, ["j", "space", "enter"], c);
    expect(marked.effect).toEqual({ type: "install", addons: [addons[1]] });
    // Nothing marked: on to the saved passwords step.
    expect(at(run(s, ["enter"], c).state)).toBe("saved_passwords");
    const moved = flowAdvance(marked.state, c, ["y installed"]);
    expect(at(moved.state)).toBe("saved_passwords");
    expect(moved.state.marked.size).toBe(0);
  });

  test("marks stay with their step: back to the content blocker, enter installs none of them", () => {
    const addons = amoEntries([amo({ guid: "pm@e", slug: "pm" })]);
    const c = ctx({ count: 1, addons });
    const marked = run(goTo("password_manager"), ["space"], c).state;
    expect(marked.marked.size).toBe(1);
    const back = run(marked, ["h"], c).state;
    expect(at(back)).toBe("content_blocker");
    expect(back.marked.size).toBe(0);
    expect(at(run(back, ["enter"], c).state)).toBe("password_manager");
  });

  test("the primary password offer: enter opens the dialog, Not now moves on, h goes back", () => {
    const saved = run(goTo("saved_passwords"), ["enter"]);
    expect(saved.effect).toEqual({ type: "save", step: "saved_passwords", index: 0 });
    const offer = flowOffer(saved.state);
    expect(offer.offer).toBe(true);
    expect(offer.cursor).toBe(0);
    expect(run(offer, ["enter"]).effect).toEqual({ type: "primary-password" });
    expect(at(run(offer, ["j", "enter"]).state)).toBe("search_engine");
    expect(at(run(offer, ["s"]).state)).toBe("search_engine");
    const back = run(offer, ["h"]).state;
    expect(at(back)).toBe("saved_passwords");
    expect(back.offer).toBe(false);
    expect(run(offer, ["q"]).effect).toEqual({ type: "close" });
    // Two rows: j and k stay inside them, whatever the step's own list holds.
    expect(run(offer, ["j", "j", "j"], ctx({ count: 5 })).state.cursor).toBe(1);
    // Moving on ends the offer.
    expect(flowAdvance(offer, ctx()).state.offer).toBe(false);
    // Only the saved passwords step has one.
    const other = goTo("search_engine");
    expect(flowOffer(other)).toBe(other);
  });
});

describe("setup at its edges", () => {
  const chapters = flowChapters(["content_blocker", "saved_passwords", "colours", "prefix_key"]);
  const ctx = (over: Partial<FlowContext> = {}): FlowContext => ({
    count: 3,
    selected: () => 0,
    addons: [],
    ready: true,
    ...over,
  });
  const run = (state: FlowState, ks: string[], c = ctx()) => {
    let r: ReturnType<typeof flowKey> = { state, effect: null };
    for (const k of ks) r = flowKey(r.state, k, c);
    return r;
  };
  const fresh = () => initialFlow({ chapters });
  const id = (s: FlowState) => flowStep(s)?.id ?? s.screen;

  test("only the built steps are drawn, and a chapter without one is left out", () => {
    expect(flowChapters(["colours"]).map((c) => [c.digit, c.steps.map((s) => s.id)])).toEqual([
      [1, ["colours"]],
    ]);
  });

  test("the flow starts on the welcome screen, with nothing open, saved or offered", () => {
    expect(fresh()).toEqual({
      screen: "welcome",
      chapters,
      chapter: 0,
      step: 0,
      cursor: 0,
      searching: false,
      marked: new Map(),
      saved: [],
      blocked: false,
      done: false,
      recording: null,
      offer: false,
    });
    // The welcome screen is no step: nothing advances or offers there.
    expect(flowStep(fresh())).toBeUndefined();
    const s = fresh();
    expect(flowAdvance(s, ctx())).toEqual({ state: s, effect: null });
    expect(flowOffer(s)).toBe(s);
  });

  test("a chapter opened from the last stop screen is no longer done", () => {
    let r = run(fresh(), ["4"]);
    r = flowAdvance(r.state, ctx());
    expect(r.state).toMatchObject({ screen: "stop", done: true });
    r = run(r.state, ["1"]);
    expect(id(r.state)).toBe("content_blocker");
    expect(r.state.done).toBe(false);
  });

  test("a closed setup takes no more keys", () => {
    const closed = run(fresh(), ["q"]).state;
    expect(closed.screen).toBe("closed");
    expect(run(closed, ["1"])).toEqual({ state: closed, effect: null });
  });

  test("on a stop screen only enter, h and digits do anything", () => {
    const stop = flowAdvance(run(fresh(), ["4"]).state, ctx()).state;
    expect(stop.screen).toBe("stop");
    expect(run(stop, ["j"])).toEqual({ state: stop, effect: null });
  });

  test("down, k and up move the cursor as j does", () => {
    const s = run(fresh(), ["1", "s"]).state;
    expect(id(s)).toBe("saved_passwords");
    expect(run(s, ["down"]).state.cursor).toBe(1);
    expect(run(s, ["down", "down", "k"]).state.cursor).toBe(1);
    expect(run(s, ["down", "down", "up"]).state.cursor).toBe(1);
  });

  test("the primary password offer takes only enter, h and the cursor keys", () => {
    const s = flowOffer(run(fresh(), ["1", "s"]).state);
    expect(s.offer).toBe(true);
    expect(run(s, ["x"])).toEqual({ state: s, effect: null });
  });

  test("an add-on step ignores a key it does not use", () => {
    const s = run(fresh(), ["1"]).state;
    expect(id(s)).toBe("content_blocker");
    expect(run(s, ["x"])).toEqual({ state: s, effect: null });
  });

  test("a setting step ignores a key it does not use", () => {
    const s = run(fresh(), ["1", "s", "s"]).state;
    expect(id(s)).toBe("colours");
    expect(run(s, ["x"])).toEqual({ state: s, effect: null });
  });

  test("while a key is awaited, a key other than enter or esc saves nothing", () => {
    const c = ctx({ count: 2, recordRow: (i: number) => (i === 1 ? "new" : null) });
    const waiting = run(run(fresh(), ["4"]).state, ["j", "enter"], c).state;
    const pressed = flowRecord(waiting, "ctrl+a", null);
    expect(run(pressed, ["j"], c)).toEqual({ state: pressed, effect: null });
  });

  test("on the row of a key of one's own, only space and enter wait for a key", () => {
    const c = ctx({ count: 2, recordRow: (i: number) => (i === 1 ? "new" : null) });
    const own = run(run(fresh(), ["4"]).state, ["j"], c).state;
    expect(run(own, ["x"], c)).toEqual({ state: own, effect: null });
  });

  test("enter on the user's own prefix in force saves it rather than waiting for a key", () => {
    const c = ctx({ count: 2, recordRow: (i: number) => (i === 1 ? "in-force" : null) });
    const r = run(run(fresh(), ["4"]).state, ["j", "enter"], c);
    expect(r.state.recording).toBeNull();
    expect(r.effect).toEqual({ type: "save", step: "prefix_key", index: 1 });
  });

  test("a second pass of an add-on step adds to its own list only", () => {
    const blocker = run(fresh(), ["1"]).state;
    const s = {
      ...blocker,
      saved: [
        { chapter: "essentials", step: "colours", lines: ['[theme] appearance = "dark"'] },
        { chapter: "essentials", step: "content_blocker", lines: ["uBlock Origin"] },
      ],
    };
    expect(flowAdvance(s, ctx(), ["Privacy Badger"]).state.saved).toEqual([
      { chapter: "essentials", step: "colours", lines: ['[theme] appearance = "dark"'] },
      {
        chapter: "essentials",
        step: "content_blocker",
        lines: ["uBlock Origin", "Privacy Badger"],
      },
    ]);
  });
});
