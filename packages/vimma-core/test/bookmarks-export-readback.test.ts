// `:bookmarks export`'s last check (docs/specs/bookmarks-file.md Behaviour 17, D10's check for a
// whole file): the text it built must read back as exactly the tables and items it meant. The
// export writes nothing the reader refuses, so here the reader is made to report an error or to
// drop an item, and each part of the check is shown to refuse on its own.
import { afterEach, describe, expect, test, vi } from "vitest";
import { exportBookmarks } from "../src/config/bookmarks-export.ts";
import { PLACES_ROOTS } from "../src/ui/bookmarks.ts";

let fault: "error" | "drop" | null = null;

vi.mock("../src/config/bookmarks-file.ts", async (load) => {
  const real = await load<typeof import("../src/config/bookmarks-file.ts")>();
  return {
    ...real,
    parseBookmarksFile: (...args: Parameters<typeof real.parseBookmarksFile>) => {
      const r = real.parseBookmarksFile(...args);
      if (fault === "error") {
        return { ...r, errors: [{ line: 2, message: "a stand-in error" }] };
      }
      if (fault === "drop") {
        return { ...r, tables: r.tables.map((t) => ({ ...t, children: t.children.slice(1) })) };
      }
      return r;
    },
  };
});

afterEach(() => {
  fault = null;
});

const work = {
  guid: "work00000000",
  typeCode: 2,
  title: "work",
  children: [
    { guid: "a00000000000", typeCode: 1, title: "a", uri: "https://a.example/" },
    { guid: "b00000000000", typeCode: 1, title: "b", uri: "https://b.example/" },
  ],
};

const run = () =>
  exportBookmarks({
    places: {
      guid: "root________",
      typeCode: 2,
      children: [
        { guid: PLACES_ROOTS.menu, typeCode: 2, children: [] },
        { guid: PLACES_ROOTS.toolbar, typeCode: 2, children: [work] },
        { guid: PLACES_ROOTS.unfiled, typeCode: 2, children: [] },
      ],
    },
    workspaces: [{ name: "work", folder: work.guid }],
  });

describe("an export whose text does not read back writes nothing", () => {
  test("the same tree reads back and is written", () => {
    expect(run()).toMatchObject({ ok: true, bookmarks: 2 });
  });

  test.each([
    ["a reader error", "error" as const],
    ["an item the reader does not give back", "drop" as const],
  ])("%s", (_, f) => {
    fault = f;
    expect(run()).toEqual({
      ok: false,
      error: "bookmarks.toml export did not read back; nothing written",
    });
  });
});
