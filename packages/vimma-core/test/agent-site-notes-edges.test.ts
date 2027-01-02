// docs/specs/agent-site-notes.md (security.md M123 to M127): the edges of the site notes' checks,
// of the file read back from the profile, and of the bounds an agent's notes are given within.
import { describe, expect, test } from "vitest";
import {
  SITE_NOTES,
  SITE_NOTES_HEADER,
  emptyNotes,
  expireNotes,
  isNoteSite,
  noteItemSite,
  noteItems,
  noteRefusal,
  noteRows,
  noteSearch,
  notesFileData,
  notesForAgent,
  parseNotesFile,
  searchPatternOf,
  searchWitnesses,
  siteNotesText,
} from "../src/agent/agent-site-notes.ts";
import type { AgentNoteLine, NotesStore } from "../src/agent/agent-site-notes.ts";

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1);

/** The search field of a GET form whose `action` attribute is absolute. */
const field = (action: unknown, name: unknown = "q", extra: Record<string, unknown> = {}) => ({
  kind: "field",
  type: "search",
  name,
  form: { method: "get", action, fixed: true },
  ...extra,
});

const shopForm = searchWitnesses([field("https://shop.example/search")]);

/** One agent open of `opened` that landed on shop.example, witnessed by its own search form. */
const open = (
  opened: string,
  more: Partial<Parameters<typeof noteSearch>[1]> = {},
): Parameters<typeof noteSearch>[1] => ({
  site: "shop.example",
  openedSite: "shop.example",
  opened,
  loadError: false,
  cameFrom: shopForm,
  landed: null,
  now: T0,
  ...more,
});

/** A stored search line as the file holds it. */
const searchLine = (more: Record<string, unknown> = {}) => ({
  kind: "search",
  scheme: "https",
  host: "shop.example",
  path: "/search",
  param: "q",
  seen: T0,
  failed: 0,
  ...more,
});

/** A notes file with one site. */
const fileOf = (site: string, lines: unknown[], used: unknown = T0) => ({
  version: 1,
  sites: { [site]: { used, lines } },
});

/** The lines a file keeps for `site`, as the file would hold them again. */
const keptLines = (store: NotesStore, site: string) =>
  notesFileData(store).sites[site]?.lines ?? [];

describe("isNoteSite: a site's shape", () => {
  test("a name of 253 characters is a site, one of 254 is not", () => {
    const labels = (last: number) =>
      `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(last)}`;
    expect(labels(61)).toHaveLength(253);
    expect(isNoteSite(labels(61))).toBe(true);
    expect(isNoteSite(labels(62))).toBe(false);
  });

  test("a single label, a label outside the set, or a last label without a letter is none", () => {
    expect(isNoteSite("example")).toBe(false);
    expect(isNoteSite("Shop.example")).toBe(false);
    expect(isNoteSite("shop.example.123")).toBe(false);
    expect(isNoteSite("shop.example.a1")).toBe(true);
  });

  test("a value that is not a string is no site, even one that reads as an address", () => {
    expect(isNoteSite(["1.2.3.4"])).toBe(false);
    expect(isNoteSite(["shop.example"])).toBe(false);
    expect(noteItemSite('["note",["1.2.3.4"]]')).toBeNull();
  });
});

describe("searchPatternOf: the schemes and ports of a pattern", () => {
  test("plain http to localhost without a port is a pattern", () => {
    expect(searchPatternOf("http://localhost/s?q=a")).toEqual({
      scheme: "http",
      host: "localhost",
      path: "/s",
      param: "q",
    });
  });

  test("port 0 is not one the user's own pages are on", () => {
    expect(searchPatternOf("http://localhost:0/s?q=a")).toBeNull();
    expect(searchPatternOf("http://localhost:1/s?q=a")?.host).toBe("localhost:1");
  });

  test("a scheme other than http and https is none, even on the user's own machine", () => {
    expect(searchPatternOf("ftp://localhost/s?q=a")).toBeNull();
    expect(searchPatternOf("ws://127.0.0.1/s?q=a")).toBeNull();
  });

  test("an address that is not a string primitive is none", () => {
    // eslint-disable-next-line no-new-wrappers -- a String object has the methods a string has
    expect(searchPatternOf(new String("https://shop.example/s?q=a"))).toBeNull();
  });
});

describe("searchWitnesses: the fields and actions that are no witness", () => {
  test("a name that is not a string is none, even one that reads as a name", () => {
    expect(searchWitnesses([field("https://shop.example/search", 123)])).toEqual([]);
    expect(searchWitnesses([field("https://shop.example/search", ["q"])])).toEqual([]);
  });

  test("an action that is not a string, or not an address, is none", () => {
    expect(searchWitnesses([field(new URL("https://shop.example/search"))])).toEqual([]);
    expect(searchWitnesses([field("not an address")])).toEqual([]);
  });

  test("an action with a user name or a password is none", () => {
    expect(searchWitnesses([field("https://me@shop.example/search")])).toEqual([]);
    expect(searchWitnesses([field("https://:secret@shop.example/search")])).toEqual([]);
  });

  test("the same form twice is one witness; http and https are two", () => {
    expect(
      searchWitnesses([field("https://shop.example/search"), field("https://shop.example/search")]),
    ).toHaveLength(1);
    expect(
      searchWitnesses([field("https://localhost/search"), field("http://localhost/search")]),
    ).toEqual([
      { scheme: "https", host: "localhost", path: "/search", param: "q" },
      { scheme: "http", host: "localhost", path: "/search", param: "q" },
    ]);
  });

  test("a form on https is no witness of the same address on http", () => {
    const store = emptyNotes();
    const cameFrom = searchWitnesses([field("https://localhost/search")]);
    const seen = { site: "localhost", openedSite: "localhost", cameFrom };
    expect(noteSearch(store, open("http://localhost/search?q=a", seen))).toBe(false);
    expect(store.size).toBe(0);
  });
});

describe("noteSearch: what it says it changed", () => {
  test("an open that gives no note says so", () => {
    const store = emptyNotes();
    expect(noteSearch(store, open("not an address"))).toBe(false);
    expect(noteSearch(store, open("https://shop.example/search?q=a", { site: "nosite" }))).toBe(
      false,
    );
    expect(
      noteSearch(store, open("https://shop.example/search?q=a", { openedSite: "other.example" })),
    ).toBe(false);
    expect(store.size).toBe(0);
  });

  test("a failed load of another address than the noted one changes nothing", () => {
    const store = emptyNotes();
    noteSearch(store, open("https://shop.example/search?q=a"));
    const before = JSON.stringify(notesFileData(store));
    for (const now of [T0 + 1, T0 + 2, T0 + 3]) {
      expect(
        noteSearch(store, open("https://shop.example/find?q=a", { loadError: true, now })),
      ).toBe(false);
    }
    expect(JSON.stringify(notesFileData(store))).toBe(before);
  });

  test("a failed load of the noted address says the store changed", () => {
    const store = emptyNotes();
    noteSearch(store, open("https://shop.example/search?q=a"));
    expect(noteSearch(store, open("https://shop.example/search?q=b", { loadError: true }))).toBe(
      true,
    );
    expect(keptLines(store, "shop.example")).toEqual([{ ...searchLine(), failed: 1 }]);
  });

  test("a search line after another kind in the file still counts its failed loads", () => {
    const store = parseNotesFile(
      fileOf("shop.example", [{ kind: "sign-in", seen: T0 }, searchLine()]),
      T0,
    );
    const failed = open("https://shop.example/search?q=a", { loadError: true });
    expect(noteSearch(store, failed)).toBe(true);
    expect(noteSearch(store, failed)).toBe(true);
    // The search line goes; the site's other line stays.
    expect(keptLines(store, "shop.example")).toEqual([{ kind: "sign-in", seen: T0 }]);
  });

  test("a site whose last line goes is forgotten", () => {
    const store = emptyNotes();
    noteSearch(store, open("https://shop.example/search?q=a"));
    noteSearch(store, open("https://shop.example/search?q=a", { loadError: true }));
    noteSearch(store, open("https://shop.example/search?q=a", { loadError: true }));
    expect(store.has("shop.example")).toBe(false);
    expect(noteRows(store)).toEqual([]);
  });

  test("a new search line keeps the site's other lines", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "sign-in", T0);
    noteSearch(store, open("https://shop.example/search?q=a"));
    expect(keptLines(store, "shop.example").map((l) => l.kind)).toEqual(["search", "sign-in"]);
  });

  test("a search on a new site keeps the store within its sites", () => {
    const store = emptyNotes();
    for (let i = 0; i < SITE_NOTES.sites; i++) {
      noteRefusal(store, `s${i}.example`, "sign-in", T0 + i);
    }
    noteSearch(store, open("https://shop.example/search?q=a", { now: T0 + 1000 }));
    expect(store.size).toBe(SITE_NOTES.sites);
    expect(store.has("shop.example")).toBe(true);
    expect(store.has("s0.example")).toBe(false);
  });
});

describe("noteRefusal: times only move forward", () => {
  test("an earlier step neither moves a line's time nor its site's use back", () => {
    const store = emptyNotes();
    expect(noteRefusal(store, "shop.example", "sign-in", T0 + 5)).toBe(true);
    expect(noteRefusal(store, "shop.example", "sign-in", T0)).toBe(true);
    noteRefusal(store, "shop.example", "hand-off", T0);
    expect(store.get("shop.example")).toEqual({
      used: T0 + 5,
      lines: [
        { kind: "sign-in", seen: T0 + 5 },
        { kind: "hand-off", seen: T0 },
      ],
    });
  });
});

describe("expireNotes: the bounds and what it says it changed", () => {
  test("a line of exactly 90 days and a site used exactly 180 days ago stay", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "sign-in", T0);
    store.get("shop.example")!.used = T0 - 90 * DAY;
    expect(expireNotes(store, T0 + 90 * DAY)).toBe(false);
    expect(keptLines(store, "shop.example")).toEqual([{ kind: "sign-in", seen: T0 }]);
    expect(expireNotes(store, T0 + 90 * DAY + 1)).toBe(true);
    expect(store.size).toBe(0);
  });

  test("a site used exactly 180 days ago stays, and one a moment older goes", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "sign-in", T0);
    store.get("shop.example")!.used = T0 - 180 * DAY;
    expect(expireNotes(store, T0)).toBe(false);
    expect(store.size).toBe(1);
    store.get("shop.example")!.used = T0 - 180 * DAY - 1;
    // Its line is new: the site goes for its use alone, and that is a change.
    expect(expireNotes(store, T0)).toBe(true);
    expect(store.size).toBe(0);
  });

  test("one old line of a site going is a change; the site and its other line stay", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "sign-in", T0);
    noteRefusal(store, "shop.example", "hand-off", T0 + 50 * DAY);
    expect(expireNotes(store, T0 + 91 * DAY)).toBe(true);
    expect(keptLines(store, "shop.example")).toEqual([{ kind: "hand-off", seen: T0 + 50 * DAY }]);
    expect(expireNotes(store, T0 + 91 * DAY)).toBe(false);
  });
});

describe("siteNotesText: the lines it writes and refuses", () => {
  const url = "https://shop.example/s?q={words}";

  test("six lines are written and seven refused", () => {
    const six: AgentNoteLine[] = Array.from({ length: 6 }, () => ({ kind: "hand-off" }));
    expect(siteNotesText(six).split("\n")).toHaveLength(7);
    expect(() => siteNotesText([...six, { kind: "hand-off" }])).toThrow(
      "site notes that are not a list of lines",
    );
  });

  test("a search line's keys in any order are its keys", () => {
    expect(siteNotesText([{ url, kind: "search" }])).toContain(`\n${url}\n`);
  });

  test("a line of another shape is refused with the same error", () => {
    const refused = [
      null,
      { kind: "sign-in", url },
      { kind: "hand-off", url },
      { kind: "search", url, more: 1 },
      { kind: "search", url: [url] },
      { kind: "hand-off", more: 1 },
      { kind: "note" },
    ];
    for (const line of refused) {
      expect(() => siteNotesText([line as AgentNoteLine])).toThrow(
        "a site note line of another shape",
      );
    }
  });

  test("a search address of 200 characters is written and one of 201 refused", () => {
    const at = (n: number) => `https://${"a".repeat(n - 28)}.example/s?q={words}`;
    expect(at(200)).toHaveLength(200);
    expect(siteNotesText([{ kind: "search", url: at(200) }])).toContain(at(200));
    expect(() => siteNotesText([{ kind: "search", url: at(201) }])).toThrow(
      "a site note line of another shape",
    );
  });
});

describe("notesForAgent: the bounds of a site's lines", () => {
  // The search line's sentence is 130 characters and its address; sign-in's 77, hand-off's 45,
  // and a new line before each but the first. A host of `n` characters makes the three lines
  // 254 + n + 25 characters long: n = 121 is exactly 400.
  const storeWithHost = (n: number) => {
    const host = `${"a".repeat(60)}.${"b".repeat(n - 74)}.shop.example`;
    const store = emptyNotes();
    const at = `https://${host}/search`;
    noteSearch(store, open(`${at}?q=a`, { cameFrom: searchWitnesses([field(at)]) }));
    noteRefusal(store, "shop.example", "sign-in", T0);
    noteRefusal(store, "shop.example", "hand-off", T0);
    return store;
  };
  const body = (lines: AgentNoteLine[]) => siteNotesText(lines).slice(SITE_NOTES_HEADER.length + 1);

  test("lines of exactly 400 characters are all given", () => {
    const lines = notesForAgent(storeWithHost(121), "shop.example", T0)!;
    expect(lines.map((l) => l.kind)).toEqual(["search", "sign-in", "hand-off"]);
    expect(body(lines)).toHaveLength(SITE_NOTES.chars);
  });

  test("one character more and the last line is left out", () => {
    const lines = notesForAgent(storeWithHost(122), "shop.example", T0)!;
    expect(lines.map((l) => l.kind)).toEqual(["search", "sign-in"]);
  });

  test("at most six lines are given, however short", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "hand-off", T0);
    const site = store.get("shop.example")!;
    // Three kinds never make seven lines today: the bound is for the kinds still to come.
    for (let i = 0; i < 6; i++) site.lines.push({ kind: "hand-off", seen: T0 });
    expect(notesForAgent(store, "shop.example", T0)).toHaveLength(SITE_NOTES.lines);
  });
});

describe("noteRows and noteItems: the order and the words of `:mcp notes`", () => {
  test("sites used at the same time are in the order of their names", () => {
    const store = emptyNotes();
    for (const site of ["c.example", "a.example", "d.example", "b.example"]) {
      noteRefusal(store, site, "sign-in", T0);
    }
    expect(noteRows(store).map((r) => r.site)).toEqual([
      "a.example",
      "b.example",
      "c.example",
      "d.example",
    ]);
  });

  test("a site's lines are in the order they are given, whatever order they were noted in", () => {
    const store = parseNotesFile(
      fileOf("shop.example", [
        { kind: "hand-off", seen: T0 },
        { kind: "sign-in", seen: T0 },
        searchLine(),
      ]),
      T0,
    );
    expect(noteRows(store)[0]!.entries.map((e) => e.kind)).toEqual([
      "search",
      "sign-in",
      "hand-off",
    ]);
  });

  test("a row is an inactive allowance item, its site used yesterday", () => {
    const store = emptyNotes();
    noteRefusal(store, "shop.example", "sign-in", T0);
    expect(noteItems(noteRows(store), T0 + DAY)).toEqual([
      {
        kind: "allowance",
        allowanceId: '["note","shop.example","sign-in"]',
        section: "shop.example",
        heading: "shop.example · 1 line · used yesterday",
        what: "sign-in",
        display: "needs the user's password or one-time code",
        detail: "",
        active: false,
      },
    ]);
  });

  test("only a note row's id names a site", () => {
    expect(noteItemSite('["note","shop.example","sign-in"]')).toBe("shop.example");
    expect(noteItemSite('["grant","shop.example"]')).toBeNull();
    expect(noteItemSite('{"0":"note","1":"shop.example"}')).toBeNull();
  });
});

describe("parseNotesFile: times, kinds and fields read back", () => {
  test("a time that is not a whole number from 0 is dropped", () => {
    for (const bad of [String(T0), T0 + 0.5]) {
      expect(
        parseNotesFile(fileOf("shop.example", [{ kind: "sign-in", seen: bad }]), T0).size,
      ).toBe(0);
      expect(
        parseNotesFile(fileOf("shop.example", [{ kind: "sign-in", seen: T0 }], bad), T0).size,
      ).toBe(0);
    }
    expect(
      keptLines(
        parseNotesFile(fileOf("shop.example", [searchLine({ failed: -1 })]), T0),
        "shop.example",
      ),
    ).toEqual([]);
  });

  test("a line without a time is dropped, even when now is near the epoch", () => {
    const store = parseNotesFile(
      fileOf("shop.example", [{ kind: "sign-in", seen: null }], 0),
      1000,
    );
    expect(store.size).toBe(0);
    const kept = parseNotesFile(fileOf("shop.example", [{ kind: "sign-in", seen: 0 }], 0), 1000);
    expect(keptLines(kept, "shop.example")).toEqual([{ kind: "sign-in", seen: 0 }]);
  });

  test("a kind outside the list is dropped, with a refusal's fields or a search's", () => {
    const lines = [{ kind: "late", seen: T0 }, searchLine({ kind: "late" })];
    expect(parseNotesFile(fileOf("shop.example", lines), T0).size).toBe(0);
  });

  test("a search line with a field more is dropped", () => {
    const store = parseNotesFile(fileOf("shop.example", [searchLine({ note: "pay" })]), T0);
    expect(store.size).toBe(0);
  });

  test("a failed count that is not a number under 2 is dropped", () => {
    for (const failed of ["0", 2, 5]) {
      expect(parseNotesFile(fileOf("shop.example", [searchLine({ failed })]), T0).size).toBe(0);
    }
    expect(
      keptLines(
        parseNotesFile(fileOf("shop.example", [searchLine({ failed: 1 })]), T0),
        "shop.example",
      ),
    ).toEqual([searchLine({ failed: 1 })]);
  });

  test("a host, path or parameter that is not a string is dropped", () => {
    for (const more of [{ host: ["shop.example"] }, { path: ["/search"] }, { param: ["q"] }]) {
      expect(parseNotesFile(fileOf("shop.example", [searchLine(more)]), T0).size).toBe(0);
    }
  });

  test("a scheme other than http and https is dropped", () => {
    expect(parseNotesFile(fileOf("shop.example", [searchLine({ scheme: "ftp" })]), T0).size).toBe(
      0,
    );
  });

  test("http only to the user's own machine, on a port from 1 to 65535", () => {
    const local = (host: string) =>
      keptLines(
        parseNotesFile(fileOf("localhost", [searchLine({ scheme: "http", host })]), T0),
        "localhost",
      ).length;
    expect(local("localhost:65535")).toBe(1);
    expect(local("localhost:65536")).toBe(0);
    expect(local("localhost:99999")).toBe(0);
    const shop = parseNotesFile(
      fileOf("shop.example", [searchLine({ scheme: "http", host: "shop.example" })]),
      T0,
    );
    expect(shop.size).toBe(0);
  });

  test("a host with anything around its name and port is dropped", () => {
    // The host side's answer puts every host on the site, so only the host's shape is checked.
    for (const [scheme, host] of [
      ["https", "x:shop.example"],
      ["https", "shop.example:x"],
      ["http", "localhost:80x"],
    ]) {
      const store = parseNotesFile(
        fileOf("shop.example", [searchLine({ scheme, host })]),
        T0,
        () => "shop.example",
      );
      expect(store.size).toBe(0);
    }
  });
});

describe("parseNotesFile: the file's shape", () => {
  test("a file of another version gives no notes, even with lines of the right shape", () => {
    const file = { ...fileOf("shop.example", [{ kind: "sign-in", seen: T0 }]), version: 2 };
    expect(parseNotesFile(file, T0).size).toBe(0);
  });

  test("sites that are null or a list give no notes", () => {
    expect(parseNotesFile({ version: 1, sites: null }, T0).size).toBe(0);
    const list = Object.assign([], {
      "shop.example": { used: T0, lines: [{ kind: "sign-in", seen: T0 }] },
    });
    expect(parseNotesFile({ version: 1, sites: list }, T0).size).toBe(0);
  });

  test("a site whose value is null is skipped; the others are read", () => {
    const file = {
      version: 1,
      sites: {
        "a.example": null,
        "b.example": { used: T0, lines: [{ kind: "sign-in", seen: T0 }] },
      },
    };
    expect([...parseNotesFile(file, T0).keys()]).toEqual(["b.example"]);
  });

  test("only a site's first six lines are read", () => {
    const junk = Array.from({ length: 6 }, () => ({ kind: "note", seen: T0 }));
    const lines = [...junk, { kind: "sign-in", seen: T0 }];
    expect(parseNotesFile(fileOf("shop.example", lines), T0).size).toBe(0);
  });

  test("a kind twice is read once, the first", () => {
    const lines = [
      { kind: "sign-in", seen: T0 - 1 },
      { kind: "sign-in", seen: T0 },
    ];
    expect(keptLines(parseNotesFile(fileOf("shop.example", lines), T0), "shop.example")).toEqual([
      { kind: "sign-in", seen: T0 - 1 },
    ]);
  });

  test("a line older than 90 days is expired as the file is read", () => {
    const lines = [
      { kind: "sign-in", seen: T0 - 91 * DAY },
      { kind: "hand-off", seen: T0 },
    ];
    expect(keptLines(parseNotesFile(fileOf("shop.example", lines), T0), "shop.example")).toEqual([
      { kind: "hand-off", seen: T0 },
    ]);
  });
});

describe("parseNotesFile: a search line stays on its own site (behaviour 6)", () => {
  const read = (site: string, host: string, siteOfHost?: (h: string) => string | null) =>
    keptLines(parseNotesFile(fileOf(site, [searchLine({ host })]), T0, siteOfHost), site).length;

  test("by default a host of the site or under it, with or without a port, stays", () => {
    expect(read("shop.example", "shop.example")).toBe(1);
    expect(read("shop.example", "www.shop.example")).toBe(1);
    expect(
      keptLines(
        parseNotesFile(
          fileOf("localhost", [searchLine({ scheme: "http", host: "localhost:8123" })]),
          T0,
        ),
        "localhost",
      ),
    ).toHaveLength(1);
  });

  test("by default a host of another site, or one that only ends in its name, goes", () => {
    expect(read("shop.example", "evil.example")).toBe(0);
    expect(read("shop.example", "evilshop.example")).toBe(0);
  });

  test("the host side's answer decides when it names another site than the host", () => {
    // A host under the site by its name, that the host side puts on a site of its own.
    expect(read("shop.example", "user.shop.example", () => "user.shop.example.x")).toBe(0);
    expect(read("shop.example", "user.shop.example", () => "shop.example")).toBe(1);
    // A host whose name does not end in the site, that the host side puts on it.
    expect(read("shop.example", "shop-cdn.example", () => "shop.example")).toBe(1);
    expect(read("shop.example", "shop-cdn.example", () => null)).toBe(0);
  });
});

describe("parseNotesFile: a function is not read as an object", () => {
  // The file comes from JSON.parse, but the reader takes any value and checks its shape itself.
  const fn = <T extends object>(fields: T) => Object.assign(() => {}, fields);
  const line = { kind: "sign-in", seen: T0 };

  test("a file, its sites, a site or a line that is a function gives no notes", () => {
    const files = [
      fn({ version: 1, sites: { "shop.example": { used: T0, lines: [line] } } }),
      { version: 1, sites: fn({ "shop.example": { used: T0, lines: [line] } }) },
      { version: 1, sites: { "shop.example": fn({ used: T0, lines: [line] }) } },
      fileOf("shop.example", [fn(line)]),
    ];
    for (const file of files) expect(parseNotesFile(file, T0).size).toBe(0);
    expect(parseNotesFile(fileOf("shop.example", [line]), T0).size).toBe(1);
  });
});
