// Edges of the stored conversation that the weekly mutation run (#1693) found unpinned: two
// summaries in a row sent as two notes, a line added to a full record, a host of exactly the
// longest length with a port, an API write's method and URL of the wrong type, a path cut inside
// an escape or of exactly the longest length, `write` read only on an API call's question, a
// download without a host, and a checkpoint without an outcome. docs/specs/builtin-agent.md B15,
// docs/specs/agent-chat-v2.md Behaviours 21-23 and V13; the main suite is agent-store.test.ts.
import { describe, expect, test } from "vitest";
import {
  RECORD_LINES,
  addCoveredWrite,
  addRecordLine,
  modelMessages,
  recordEntries,
  recordLine,
  stoppedAtCheckpoint,
} from "../src/agent/agent-store.ts";
import type { StoredEntry } from "../src/agent/agent-store.ts";

test("two summaries in a row are two notes; a record line joins the one before it", () => {
  const entries: StoredEntry[] = [
    { kind: "summary", text: "task done · 1 step" },
    { kind: "summary", text: "task failed · 2 steps" },
    { kind: "record", text: "pay on shop.example: no" },
  ];
  expect(modelMessages(entries)).toEqual([
    { role: "user", text: "(Vimma: an earlier task: task done · 1 step)" },
    {
      role: "user",
      text: "(Vimma: an earlier task: task failed · 2 steps\npay on shop.example: no)",
    },
  ]);
});

test("a line added to a full record raises its count by one", () => {
  const lines = Array.from({ length: RECORD_LINES + 3 }, (_, i) => `pay on s${i}.example: no`);
  const record = [
    { kind: "user", text: "go" },
    { kind: "summary", text: "task done · 1 step" },
    ...recordEntries(lines),
  ] as StoredEntry[];
  const added = addRecordLine(record, "download: yes");
  expect(added).toHaveLength(2 + RECORD_LINES + 1);
  expect(added.slice(0, -1)).toEqual(record.slice(0, -1));
  expect(added.at(-1)).toEqual({ kind: "record", text: "and 4 more" });
});

describe("hosts and API writes in a record line", () => {
  const answered = (tool: string, what: Record<string, unknown>, answer = "once") =>
    recordLine({ kind: "answered", tool, what, answer });

  test("a host of exactly 253 characters is named, with its port; one longer is not", () => {
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    expect(host).toHaveLength(253);
    expect(answered("vimma_activate", { pay: { site: host } })).toBe(`pay on ${host}: yes`);
    expect(answered("vimma_activate", { pay: { site: `${host}:8080` } })).toBe(
      `pay on ${host}:8080: yes`,
    );
    expect(answered("vimma_activate", { pay: { site: `${host}d` } })).toBe("pay: yes");
    expect(answered("vimma_activate", { pay: { site: `${host}d:8080` } })).toBe("pay: yes");
  });

  test("a method or a URL that is not a string makes no line", () => {
    const write = (method: unknown, url: unknown) =>
      recordLine({ kind: "api-write", method, url, status: 200 } as never);
    expect(write(["POST"], "https://api.example/x")).toBeNull();
    expect(write("POST", new URL("https://api.example/x"))).toBeNull();
    expect(write("POST", "https://api.example/x")).toBe("POST api.example/x → 200");
  });

  test("a long path is cut whole: an escape at its end goes, one before it stays", () => {
    const write = (path: string) =>
      recordLine({
        kind: "api-write",
        method: "PATCH",
        url: `https://api.example${path}`,
        status: 200,
      });
    // The cut keeps 199 characters: here "/", 196 letters and the "%4" of "%41".
    expect(write(`/${"a".repeat(196)}%41${"b".repeat(10)}`)).toBe(
      `PATCH api.example/${"a".repeat(196)}… → 200`,
    );
    expect(write(`/%41${"a".repeat(300)}`)).toBe(`PATCH api.example/%41${"a".repeat(195)}… → 200`);
    // A path of exactly 200 characters is shown whole.
    const exact = `/${"a".repeat(199)}`;
    expect(write(exact)).toBe(`PATCH api.example${exact} → 200`);
  });

  test("`write` makes an API write's line only on an API call's question", () => {
    expect(answered("vimma_api_call", {}, "deny")).toBeNull();
    expect(answered("vimma_activate", { write: true, pay: { site: "shop.example" } }, "deny")).toBe(
      "pay on shop.example: no",
    );
  });

  test("a no to a write with no target or host to show, and a download with no host", () => {
    expect(answered("vimma_api_call", { write: true }, "deny")).toBe("an API write: no");
    expect(answered("vimma_download", {})).toBe("download: yes");
  });

  test("an IPv6 host past the longest length is not named, though it ends with digits", () => {
    expect(answered("vimma_download", { host: `[1:${"1".repeat(250)}]` })).toBe("download: yes");
  });
});

test("a record line that reads as the cap's is counted as a line until the record is full", () => {
  const lines = Array.from({ length: RECORD_LINES - 1 }, (_, i) => `pay on s${i}.example: no`);
  const record = [
    { kind: "summary", text: "task done · 1 step" },
    ...recordEntries([...lines, "and 3 more"]),
  ] as StoredEntry[];
  expect(addRecordLine(record, "download: yes").slice(-2)).toEqual([
    { kind: "record", text: "and 3 more" },
    { kind: "record", text: "and 1 more" },
  ]);
});

// agent-chat-v2 V32: the line of the writes a standing allowance covered.
describe("a covered write's line", () => {
  const add = (over: Record<string, unknown>, record: string[] = []) => {
    const write = { method: "POST", url: "https://a.example/x", path: "/x", status: 200 };
    addCoveredWrite(record, new Map(), "k", { ...write, ...over } as never);
    return record;
  };

  test("a status is one from 0 to 999 as an integer; any other is no reply", () => {
    const record: string[] = [];
    const tallies = new Map();
    for (const status of [0, 999, 1000, -1, 1.5]) {
      addCoveredWrite(record, tallies, "k", {
        method: "POST",
        url: "https://a.example/x",
        path: "/x",
        status,
      });
    }
    expect(record).toEqual(["POST a.example/x: 5 writes under m, → 0 ×1, → 999 ×1, no reply ×3"]);
  });

  test("a write with a URL or a method Vimma does not read makes no line", () => {
    expect(add({ url: "not a url" })).toEqual([]);
    expect(add({ method: "P OST" })).toEqual([]);
  });

  test("a path's control character is its two-digit escape", () => {
    expect(add({ path: "/a\tb" })).toEqual(["POST a.example/a%09b: 1 write under m, → 200"]);
  });

  test("a path of the longest length is whole; a longer one is cut to one less, then …", () => {
    const exact = `/${"a".repeat(79)}`;
    expect(add({ path: exact })).toEqual([`POST a.example${exact}: 1 write under m, → 200`]);
    expect(add({ path: `/${"a".repeat(100)}` })).toEqual([
      `POST a.example/${"a".repeat(78)}…: 1 write under m, → 200`,
    ]);
  });

  test("a cut drops a half escape at its end only", () => {
    expect(add({ path: `/${"a".repeat(76)}%41${"b".repeat(10)}` })).toEqual([
      `POST a.example/${"a".repeat(76)}…: 1 write under m, → 200`,
    ]);
    expect(add({ path: `/%41${"a".repeat(100)}` })).toEqual([
      `POST a.example/%41${"a".repeat(75)}…: 1 write under m, → 200`,
    ]);
  });
});

test("a checkpoint with no outcome yet is a stop at it", () => {
  expect(stoppedAtCheckpoint([{ kind: "step" }, { kind: "checkpoint" }])).toBe(true);
});
