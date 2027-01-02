// Edges of fitStatus (statusbar.ts) that the weekly mutation run (#1693) found unpinned. The bar
// itself (statusSegments) has one mode and at most two kept segments, the URL and the recording
// mark, but fitStatus takes any list: these pin how it counts what a kept segment frees, how
// several modes share the room, a kept text that ends in an ellipsis of its own, and a file name
// with no shorter text. docs/security/06-chrome-ui-rendering.md C3 and
// docs/specs/recorded-apis.md behaviour 3; the main suite is statusbar.test.ts.
import { describe, expect, test } from "vitest";
import { fitStatus } from "../src/ui/statusbar.ts";
import type { Segment } from "../src/ui/statusbar.ts";

let n = 0;
const seg = (s: Partial<Segment> & Pick<Segment, "text" | "priority">): Segment => ({
  hold: false,
  brief: null,
  id: `s${n++}`,
  fg: "--vimma-fg-dim",
  bg: null,
  side: "left",
  min: 0,
  cut: "none",
  ...s,
});
const mode = (text: string) => seg({ text, priority: 0, min: 1, cut: "end" });
const cue = (text: string) => seg({ text, priority: 2 });
const mark = (text: string, min: number) =>
  seg({ text, priority: 2.1, min, cut: "end", keep: true });
const url = (text: string, min: number, host: string | null, base = host) =>
  seg({
    text,
    priority: 4.9,
    min,
    cut: "url",
    keep: true,
    origin: host && base ? { host, base } : null,
  });
const texts = (segments: Segment[], width: number) => fitStatus(segments, width).map((s) => s.text);

describe("fitStatus with several kept segments", () => {
  test("a kept segment cut as far as needed frees no more than it gave up", () => {
    const segments = [
      mark("rec x", 7),
      cue("x"),
      mark("● rec shop 12 seen", 1),
      url("www.example.com/a/b", 6, "www.example.com", "example.com"),
    ];
    expect(texts(segments, 12)).toEqual(["x", "● rec…", "…e…"]);
  });

  test("a kept segment dropped whole frees its width and its separator", () => {
    const segments = [
      cue("x"),
      url("example.org/path", 10, "example.org"),
      url("example.org/path", 3, "example.org"),
      url("about:blank", 12, null),
    ];
    expect(texts(segments, 16)).toEqual(["x", "example.o…", "ex…"]);
  });

  test("once enough is freed, the kept segments after it are left as they are", () => {
    const segments = [
      seg({ text: "abcdefg", priority: 1, min: 5, cut: "end" }),
      mark("● rec shop 12 seen", 1),
      mark("rec x", 6),
      url("example.org/path", 12, "example.org"),
      mark("rec x", 1),
    ];
    expect(texts(segments, 23)).toEqual(["abcdefg", "●", "exampl…", "rec x"]);
  });
});

describe("fitStatus: modes and kept texts", () => {
  test("several modes share what they free, each cut only by what is left to free", () => {
    const segments = [mode("HINT"), mode("INSERT"), mark("rec x", 1), mode("NORMAL")];
    expect(texts(segments, 11)).toEqual(["H", "I", "r", "NORM…"]);
  });

  test("a mode is cut at its end before the kept segments give way, wide characters too", () => {
    const segments = [
      mode("日本語x"),
      seg({ text: "k", priority: 3, min: 2, cut: "end", keep: true }),
      cue("c"),
    ];
    expect(texts(segments, 6)).toEqual(["…", "k", "c"]);
  });

  test("a kept segment that fits at its min keeps its own text, a trailing ` …` too", () => {
    const segments = [seg({ text: "abcde", priority: 8, min: 7 }), mode("NORMAL"), mark("ab …", 4)];
    expect(texts(segments, 8)).toEqual(["NO…", "ab …"]);
  });
});

describe("fitStatus: a segment with a part", () => {
  test("with no shorter text, it gives way once its part cannot be cut to its min", () => {
    const download = seg({
      text: "↓ report-final.pdf 40%",
      priority: 6.5,
      part: { start: 2, end: 18, min: 10 },
    });
    expect(texts([mode("NORMAL"), download], 23)).toEqual(["NORMAL", "↓ repor….pdf 40%"]);
    expect(texts([mode("NORMAL"), download], 22)).toEqual(["NORMAL"]);
  });
});
