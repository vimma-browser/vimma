// Edges of the downloads segment, notices and alerts (downloads.ts) that the weekly mutation run
// (#1693) found unpinned: the time left over several running downloads, when the summary names
// the one download, how a page-chosen file name is cleaned for the bar and the notice, when ends
// join a notice on screen, which finished download `:downloadopen` acts on, and when an alert
// waits. docs/specs/downloads.md and docs/specs/download-notifications.md; the main suite is
// downloads.test.ts.
import { describe, expect, test } from "vitest";
import {
  downloadAlert,
  downloadEndNotice,
  downloadLast,
  downloadNoticeBatch,
  downloadSegment,
  downloadSummary,
  downloadsRunning,
  NOTICE_JOIN_MS,
} from "../src/ui/downloads.ts";
import type { DownloadEnd, DownloadRecord } from "../src/ui/downloads.ts";

const MB = 1024 * 1024;

const finished = (over: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: 1,
  name: "report.pdf",
  url: "https://files.example.com/report.pdf",
  path: "/home/u/Downloads/report.pdf",
  referrer: null,
  stopped: true,
  succeeded: true,
  canceled: false,
  deleted: false,
  hasProgress: true,
  hasPartialData: false,
  hasBlockedData: false,
  currentBytes: 4 * MB,
  totalBytes: 0,
  size: 4 * MB,
  speed: 0,
  targetExists: true,
  partFileExists: false,
  error: null,
  startTime: 1000,
  endTime: 2000,
  viewsInternally: true,
  workspace: null,
  agent: false,
  ...over,
});
/** A running download: 1 of 4 MB at 1 MB/s, so 3 s left, unless overridden. */
const running = (over: Partial<DownloadRecord> = {}) =>
  finished({
    stopped: false,
    succeeded: false,
    hasPartialData: true,
    currentBytes: 1 * MB,
    totalBytes: 4 * MB,
    speed: 1 * MB,
    targetExists: false,
    endTime: null,
    ...over,
  });
const paused = (over: Partial<DownloadRecord> = {}) =>
  running({ stopped: true, canceled: true, speed: 0, ...over });

const end = (over: Partial<DownloadEnd> = {}): DownloadEnd => ({
  id: 1,
  name: "report.pdf",
  size: 0,
  end: "done",
  agent: false,
  ...over,
});
const keys = { open: null, show: null, picker: null };

describe("downloadSummary over several downloads", () => {
  test("the time left is the longest of the running downloads', whichever comes first", () => {
    // 9 s left on the first, 3 s on the second.
    const slow = running({ id: 1, currentBytes: 1 * MB, totalBytes: 10 * MB });
    const fast = running({ id: 2 });
    expect(downloadSummary([slow, fast]).left).toBe(9);
    expect(downloadSummary([fast, slow]).left).toBe(9);
  });

  test("only a single running download, not paused and not an agent's, is named", () => {
    expect(downloadSummary([running()]).name).toBe("report.pdf");
    expect(downloadSummary([running(), running({ id: 2, name: "b.zip" })]).name).toBeNull();
    expect(downloadSummary([paused()]).name).toBeNull();
    expect(downloadSummary([running({ agent: true })]).name).toBeNull();
  });
});

describe("a page-chosen file name, cleaned", () => {
  const bar = (name: string) =>
    downloadSegment(downloadSummary([running({ name })]), null, 0)?.text;

  test("the bar shows runs of spaces as one, and no space at either end", () => {
    expect(bar("a  b.pdf")).toBe("↓ a b.pdf 25% · 0:03 left");
    expect(bar("a\u202e\u202eb.pdf")).toBe("↓ a b.pdf 25% · 0:03 left");
    expect(bar("\u202ea.pdf\u0007")).toBe("↓ a.pdf 25% · 0:03 left");
  });

  test("the notice shows runs of spaces as one, and no space at either end", () => {
    const notice = (name: string) => downloadEndNotice([end({ name })], keys)?.text;
    expect(notice("a   b.pdf")).toBe("downloaded a b.pdf");
    expect(notice(" a.pdf\u200f")).toBe("downloaded a.pdf");
  });

  test("the notice keeps a name of 60 characters whole and cuts one of 61", () => {
    const notice = (name: string) => downloadEndNotice([end({ name })], keys)?.text;
    const sixty = `${"x".repeat(56)}.pdf`;
    expect(notice(sixty)).toBe(`downloaded ${sixty}`);
    expect(notice(`y${sixty}`)).toBe(`downloaded y${"x".repeat(56)}.p…`);
  });
});

describe("downloadNoticeBatch: what joins the notice on screen", () => {
  const first = { ends: [end()], at: 10_000 };

  test("with no notice before, the ends start one, whatever shown says", () => {
    expect(downloadNoticeBatch(null, [end({ id: 2 })], 10_000, true)).toEqual({
      ends: [end({ id: 2 })],
      at: 10_000,
    });
  });

  test("an end exactly NOTICE_JOIN_MS after the last starts a notice of its own", () => {
    expect(downloadNoticeBatch(first, [end({ id: 2 })], 10_000 + NOTICE_JOIN_MS, true)).toEqual({
      ends: [end({ id: 2 })],
      at: 10_000 + NOTICE_JOIN_MS,
    });
  });

  test("a notice that reports one failure among finished downloads keeps taking ends", () => {
    const mixed = { ends: [end(), end({ id: 2, end: "failed" })], at: 0 };
    expect(
      downloadNoticeBatch(mixed, [end({ id: 3 })], 60_000, true)?.ends.map((e) => e.id),
    ).toEqual([1, 2, 3]);
  });
});

describe("downloadLast: the download :downloadopen acts on", () => {
  test("the newest to finish, wherever it is in the list", () => {
    const older = finished({ id: 1, endTime: 2000 });
    const newer = finished({ id: 2, endTime: 3000 });
    expect(downloadLast([newer, older], 0)?.id).toBe(2);
    expect(downloadLast([older, newer], 0)?.id).toBe(2);
  });

  test("of two that finished at the same time, the first listed", () => {
    const a = finished({ id: 1, endTime: 3000 });
    const b = finished({ id: 2, endTime: 3000 });
    expect(downloadLast([a, b], 0)?.id).toBe(1);
  });

  test("one that finished at the start time counts; one with no end time never does", () => {
    expect(downloadLast([finished({ endTime: 2000 })], 2000)?.id).toBe(1);
    expect(downloadLast([finished({ endTime: null })], 0)).toBeNull();
    expect(downloadLast([finished({ endTime: null })], -1)).toBeNull();
  });
});

describe("downloadsRunning and downloadAlert", () => {
  test("the user's own running downloads are counted, an agent's are not", () => {
    expect(downloadsRunning([running()])).toBe(1);
    expect(downloadsRunning([running(), running({ id: 2, agent: true })])).toBe(1);
  });

  test("a failure among ends that finished is alerted at once, while others still run", () => {
    const away = { notify: "plain", inUse: false, private: false, running: 1 } as const;
    expect(downloadAlert([], [end(), end({ id: 2, end: "failed" })], away)).toEqual({
      pending: [end(), end({ id: 2, end: "failed" })],
      text: "2 downloads ended: 1 failed",
    });
  });
});
