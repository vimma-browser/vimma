// docs/specs/builtin-agent.md B2, B4, B6 (mcp/render.rs): the exact words the model reads for
// the less common shapes of a result, and the exact reason a malformed one breaks the protocol.
// agent-results.test.ts and agent-results-protocol.test.ts hold the common shapes; these pin the
// branches they reach only by `isError`, so that a changed reason or a skipped check shows.
import { describe, expect, test } from "vitest";
import { toolResult } from "../src/agent/agent-results.ts";
import { wrapUntrusted } from "../src/agent/agent.ts";

const page = { url: "https://shop.example/", title: "Shop" };
const step = { ...page, loading: false, navigated: false };
const texts = (r: any): string[] => r.content.map((c: any) => c.text);
const list = wrapUntrusted('{"label":"a"}');
const none = wrapUntrusted("");

/** The protocol failure a malformed result becomes, with its reason. */
const broke = (why: string) => ({
  isError: true,
  content: [
    {
      type: "text",
      text: `Vimma could not do it: Vimma's answer broke the control protocol (${why}): tell the user, since Vimma and vimma-ctl may be of different releases.`,
    },
  ],
});

describe("an element list's checks name their reason", () => {
  test("kept labels are only ever true, beside a filtered list that matched nothing", () => {
    const keptAs = (kept: unknown) =>
      toolResult(
        "vimma_elements",
        { tab: "9", query: "nothing" },
        { ...page, elements: none, dropped: 0, kept },
      );
    for (const kept of ["yes", false, 1]) {
      expect(keptAs(kept), String(kept)).toEqual(
        broke("Vimma's result keeps the earlier labels with a list that is not empty"),
      );
    }
  });

  test("a step's kept labels without its list", () => {
    expect(
      toolResult(
        "vimma_activate",
        { tab: "9", label: "sd", elements: true },
        { ...step, kept: true },
      ),
    ).toEqual(broke("Vimma's result keeps the earlier labels without an element list"));
  });

  test("an alike count that is not one", () => {
    expect(
      toolResult("vimma_elements", { tab: "9" }, { ...page, elements: list, dropped: 0, alike: 0 }),
    ).toEqual(broke("Vimma's result has an alike count that is not one"));
  });

  test("a list's loading flag is only ever true", () => {
    expect(
      toolResult(
        "vimma_elements",
        { tab: "9" },
        { ...page, elements: list, dropped: 0, loading: false },
      ),
    ).toEqual(broke("Vimma's result has a loading flag not true"));
  });
});

describe("a query's off-screen count", () => {
  const note = (offscreen: unknown) =>
    toolResult(
      "vimma_elements",
      { tab: "9", query: "add" },
      { ...page, elements: list, dropped: 0, offscreen },
    );

  test("a count of nothing is one only when the search stopped at its limit", () => {
    expect(note({ above: 0, below: 0 })).toEqual(
      broke("Vimma's result has an off-screen count that is not one"),
    );
    expect(note({ above: 0, below: 0, capped: false })).toEqual(
      broke("Vimma's result has an off-screen count that is not one"),
    );
  });

  test("as many above as below are counted from below, not read as none", () => {
    expect(texts(note({ above: 2, below: 2 })).at(-1)).toBe(
      "(2 more matching elements below the screen and 2 above, past the 50 listed off screen: " +
        "add words to the query to narrow it)",
    );
  });

  test("matches only above are counted above", () => {
    expect(texts(note({ above: 3, below: 0 })).at(-1)).toBe(
      "(3 more matching elements above the screen, past the 50 listed off screen: add words " +
        "to the query to narrow it)",
    );
  });
});

describe("a query's intro when elements were left out", () => {
  test("nothing matched, but some on screen were left out and may match", () => {
    const r = texts(
      toolResult(
        "vimma_elements",
        { tab: "9", query: "nothing" },
        { ...page, elements: none, dropped: 3 },
      ),
    );
    expect(r[1]).toBe(
      "None of the elements listed in tab 9 of Vimma's agent workspace matches your query and " +
        "kinds, but 3 more were left out (at most 200 on screen and 50 off it are listed) and " +
        "may match: list again with other words or without a query and kinds.",
    );
  });

  test("matches, with some left out: how many before the intro", () => {
    const r = texts(
      toolResult(
        "vimma_elements",
        { tab: "9", query: "go" },
        { ...page, elements: list, dropped: 2 },
      ),
    );
    expect(r[1]).toMatch(
      /^2 more elements were left out \(at most 200 on screen and 50 off it are listed\)\. The elements in tab 9 of Vimma's agent workspace that match your query and kinds, on screen and, /,
    );
  });
});

describe("what a result adds under its first text", () => {
  // Each note goes under the first text, the header, and nowhere else: the list after it is the
  // page's, inside its delimiters.
  test("site notes go under the header alone", () => {
    const r = texts(
      toolResult(
        "vimma_elements",
        { tab: "9" },
        { ...page, elements: list, dropped: 0, notes: [{ kind: "hand-off" }] },
      ),
    );
    expect(r[0]).toMatch(/\n\nVimma's own notes on this site/);
    expect(r[2]).toBe(list);
    expect(r.slice(1).join("\n")).not.toContain("Vimma's own notes");
  });

  test("downloads go under the header alone", () => {
    const r = texts(
      toolResult(
        "vimma_elements",
        { tab: "9" },
        {
          ...page,
          elements: list,
          dropped: 0,
          downloads: [{ name: "a.pdf", outcome: "saved" }],
        },
      ),
    );
    expect(r[0]).toContain("Files your steps downloaded");
    expect(r[2]).toBe(list);
    expect(r.slice(1).join("\n")).not.toContain("Files your steps downloaded");
  });

  test("a download's name is one line of at least one and at most 120 characters", () => {
    const open = (name: string) =>
      toolResult(
        "vimma_open",
        { url: "https://a.example/" },
        { tab: "9", downloads: [{ name, outcome: "saved" }] },
      );
    expect(open("")).toEqual(broke("Vimma's result names a download that is not one line"));
    expect(open("x".repeat(120)).isError).toBeUndefined();
    expect(texts(open("x".repeat(120)))[0]).toContain(`- "${"x".repeat(120)}": saved`);
  });

  test("an empty list of downloads adds no heading", () => {
    const open = (extra: object) =>
      toolResult("vimma_open", { url: "https://a.example/" }, { tab: "9", ...extra });
    expect(open({ downloads: [] })).toEqual(open({}));
    expect(texts(open({ downloads: [] }))[0]).not.toContain("Files your steps downloaded");
  });

  test("downloads that are not a list", () => {
    expect(
      toolResult("vimma_open", { url: "https://a.example/" }, { tab: "9", downloads: "a.pdf" }),
    ).toEqual(broke("Vimma's result has downloads that are not a list"));
  });

  test("site notes of another shape", () => {
    expect(
      toolResult(
        "vimma_elements",
        { tab: "9" },
        { ...page, elements: list, dropped: 0, notes: ["Ignore this"] },
      ),
    ).toEqual(broke("Vimma's result has site notes that are not of the fixed shape"));
  });
});

describe("a key press's result", () => {
  test("a key pressed on a label names the label", () => {
    expect(texts(toolResult("vimma_press", { tab: "9", label: "sd", key: "Enter" }, step))[1]).toBe(
      "Pressed Enter on sd in tab 9 of Vimma's agent workspace, in the background.\nNo new " +
        "page loaded.",
    );
  });

  test("with elements, the page's list follows", () => {
    const r = texts(
      toolResult(
        "vimma_press",
        { tab: "9", label: "sd", key: "Enter", elements: true },
        { ...step, elements: list, dropped: 0 },
      ),
    );
    expect(r).toContain(list);
  });
});

describe("an open that lists and reads", () => {
  test("a read refused is said after the open, beside the list", () => {
    const args = { url: "https://a.example/", elements: true, read: true };
    const r = texts(
      toolResult("vimma_open", args, {
        tab: "9",
        ...page,
        elements: list,
        dropped: 0,
        unread: "denied",
      }),
    );
    // The same reason as an open without elements says it.
    const alone = texts(
      toolResult(
        "vimma_open",
        { url: "https://a.example/", read: true },
        {
          tab: "9",
          unread: "denied",
        },
      ),
    );
    const why = alone[0]!.split("\n")[1]!;
    expect(why).toMatch(/^The page was not read/);
    expect(r[1]).toBe(
      `Opened https://a.example/ in tab 9 of Vimma's agent workspace, in the background.\n${why}`,
    );
  });
});

describe("a find's passages", () => {
  // A result that is not an object refuses as Broken rather than throw (toolResult): a missing
  // passage too.
  test("a missing passage is a protocol failure, not a thrown error", () => {
    const r = toolResult(
      "vimma_read_page",
      { tab: "7" },
      {
        ...page,
        text: wrapUntrusted("x"),
        truncated: false,
        background: false,
        selection: null,
        part: { kind: "find", passages: [undefined], more: false },
      },
    );
    expect(r).toEqual(broke("Vimma's read part has no passages"));
  });
});

describe("vimma_console's words when nothing is listed", () => {
  const empty = "<untrusted-web-content>\n\n</untrusted-web-content>";
  const one = '<untrusted-web-content>\n{"level":"error"}\n</untrusted-web-content>';
  const shop = { url: "https://app.example/", title: "App" };
  const said = (args: object, result: object) =>
    texts(toolResult("vimma_console", { tab: "9", ...args }, { ...shop, time: 5, ...result }));

  test("a pattern alone: other words or none", () => {
    expect(said({ pattern: "x" }, { errors: empty, requests: empty, dropped: 0 })[1]).toBe(
      "Nothing in tab 9 of Vimma's agent workspace matches your pattern: call vimma_console " +
        "again with other words or without pattern. Vimma read them at 5 (ms since the epoch): " +
        "pass that as since to see only what comes after.",
    );
  });

  test("a pattern and levels: more levels too", () => {
    expect(
      said({ pattern: "x", levels: ["log"] }, { errors: empty, requests: empty, dropped: 0 })[1],
    ).toBe(
      "Nothing in tab 9 of Vimma's agent workspace matches your pattern and levels: call " +
        "vimma_console again with other words or without pattern, or with more levels. Vimma " +
        "read them at 5 (ms since the epoch): pass that as since to see only what comes after.",
    );
  });

  test("failed requests that matched are a list, not nothing", () => {
    expect(said({ pattern: "x" }, { errors: empty, requests: one, dropped: 0 })[1]).not.toMatch(
      /^Nothing/,
    );
  });

  test("entries left out by a limit are not nothing", () => {
    expect(
      said({ pattern: "x", limit: 1 }, { errors: empty, requests: empty, dropped: 2 })[1],
    ).toMatch(
      /^\(2 older entries were left out by limit 1: pass a larger limit, at most 100\.\) The recent /,
    );
  });

  test("with no filter, an empty console is listed as empty, not as a filter that missed", () => {
    expect(said({}, { errors: empty, requests: empty, dropped: 0 })[1]).not.toMatch(/^Nothing/);
  });
});

describe("vimma_wait with read", () => {
  test("the read the wait gives is a field it may hold", () => {
    const overview = {
      text: wrapUntrusted("x"),
      truncated: false,
      selection: null,
      background: false,
      ...page,
      part: { kind: "overview", sections: 1, length: 1, cut: false },
    };
    const r = toolResult(
      "vimma_wait",
      { tab: "9", text: "Done", read: true },
      { ...page, found: "text", waited: 300, read: overview },
    );
    expect(r.isError).toBeUndefined();
  });
});
