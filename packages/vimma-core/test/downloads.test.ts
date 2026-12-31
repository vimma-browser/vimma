import { describe, test, expect } from "vitest";
import {
  DOWNLOAD_STATE,
  DOWNLOAD_ROW_CAP,
  DONE_MS,
  downloadState,
  downloadRow,
  downloadProgress,
  downloadSections,
  downloadSearchText,
  downloadKey,
  downloadTabView,
  downloadAsks,
  downloadQuestion,
  downloadChanged,
  downloadSummary,
  downloadSegment,
  downloadEnds,
  downloadEndNotice,
  downloadNoticeBatch,
  downloadLast,
  downloadAlert,
  downloadsRunning,
  NOTICE_JOIN_MS,
  nameFromUrl,
} from "../src/ui/downloads.ts";
import { fitStatus, statusSegments, statusWidth } from "../src/ui/statusbar.ts";
import { DOWNLOAD_SEGMENTS } from "../src/control/control.ts";

import type { DownloadEnd, DownloadRecord } from "../src/ui/downloads.ts";

const MB = 1024 * 1024;

/** A finished download, overridden per test. */
const rec = (over: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: 1,
  name: "report.pdf",
  url: "https://files.example.com/get/report.pdf?token=secret",
  path: "/home/u/Downloads/report.pdf",
  referrer: "https://example.com/reports",
  stopped: true,
  succeeded: true,
  canceled: false,
  deleted: false,
  hasProgress: true,
  hasPartialData: false,
  hasBlockedData: false,
  currentBytes: 7.4 * MB,
  totalBytes: 0,
  size: 7.4 * MB,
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

const running = (over: Partial<DownloadRecord> = {}) =>
  rec({
    stopped: false,
    succeeded: false,
    hasPartialData: true,
    currentBytes: 3.1 * MB,
    totalBytes: 7.4 * MB,
    speed: 1.2 * MB,
    targetExists: false,
    partFileExists: true,
    endTime: null,
    ...over,
  });
const paused = (over: Partial<DownloadRecord> = {}) =>
  running({ stopped: true, canceled: true, speed: 0, ...over });
const failed = (over: Partial<DownloadRecord> = {}) =>
  rec({
    succeeded: false,
    targetExists: false,
    error: { kind: "failed", verdict: "", reason: "" },
    ...over,
  });
const canceled = (over: Partial<DownloadRecord> = {}) =>
  rec({ succeeded: false, canceled: true, targetExists: false, ...over });
const blocked = (over: Partial<DownloadRecord> = {}) =>
  rec({
    succeeded: false,
    targetExists: false,
    hasBlockedData: true,
    error: { kind: "reputation", verdict: "Insecure", reason: "Insecure download" },
    ...over,
  });
const caMalware = (over: Partial<DownloadRecord> = {}) =>
  blocked({
    hasBlockedData: false,
    error: { kind: "contentAnalysis", verdict: "Malware", reason: "Blocked by your organization" },
    ...over,
  });

const ctx = { allowOverride: true };

describe("downloadState", () => {
  test("the state of a download follows Firefox's stateOfDownload", () => {
    const S = DOWNLOAD_STATE;
    expect(downloadState(running())).toBe(S.DOWNLOADING);
    expect(downloadState(rec())).toBe(S.FINISHED);
    expect(downloadState(failed())).toBe(S.FAILED);
    expect(downloadState(canceled())).toBe(S.CANCELED);
    expect(downloadState(paused())).toBe(S.PAUSED);
    expect(downloadState(blocked())).toBe(S.DIRTY);
    expect(
      downloadState(
        blocked({ error: { kind: "contentAnalysis", verdict: "Uncommon", reason: "" } }),
      ),
    ).toBe(S.DIRTY);
    expect(downloadState(caMalware())).toBe(S.BLOCKED_CONTENT_ANALYSIS);
    expect(downloadState(blocked({ error: { kind: "parental", verdict: "", reason: "" } }))).toBe(
      S.BLOCKED_PARENTAL,
    );
    expect(
      downloadState(rec({ stopped: true, succeeded: false, canceled: false, error: null })),
    ).toBe(S.NOT_STARTED);
  });
});

describe("downloadRow", () => {
  test("a row shows name, state word, progress, host and end time", () => {
    const end = new Date(2026, 10, 5, 14, 7).getTime();
    const now = new Date(2026, 10, 5, 18, 0).getTime();
    const row = downloadRow(rec({ endTime: end }), now);
    expect(row).toMatchObject({
      kind: "download",
      downloadId: "1",
      display: "report.pdf",
      state: "done",
      detail: "7.4 MB",
      host: "files.example.com",
      ended: "14:07",
      active: false,
    });
    const older = downloadRow(rec({ endTime: new Date(2026, 10, 3, 9, 0).getTime() }), now);
    expect(older.ended).toBe("3 Nov");
  });

  test("state words for each state", () => {
    expect(downloadRow(running(), 0).state).toBe("41%");
    expect(downloadRow(running({ hasProgress: false }), 0).state).toBe("running");
    expect(downloadRow(paused(), 0).state).toBe("paused");
    expect(downloadRow(failed(), 0).state).toBe("failed");
    expect(downloadRow(canceled(), 0).state).toBe("canceled");
    expect(downloadRow(blocked(), 0).state).toBe("blocked");
    expect(downloadRow(rec({ targetExists: false }), 0).state).toBe("missing");
  });

  // The picker's state column is 9ch wide (picker.css); a longer word runs into the name (#1311).
  test("every state word fits the picker's 9-character state column", () => {
    const unknown = (bytes: number) => running({ hasProgress: false, currentBytes: bytes });
    const rows = [
      running(),
      running({ currentBytes: 7.4 * MB }),
      unknown(0),
      unknown(1023),
      unknown(1023.9 * 1024),
      unknown(1023.9 * MB),
      unknown(5 * 1024 * 1024 * MB),
      paused(),
      failed(),
      canceled(),
      blocked(),
      rec(),
      rec({ targetExists: false }),
      rec({ succeeded: false, targetExists: false }),
    ];
    for (const r of rows) expect(downloadRow(r, 0).state.length).toBeLessThanOrEqual(9);
    // The size column already shows the bytes so far; the state does not repeat them.
    const row = downloadRow(unknown(3.1 * MB), 0);
    expect(row.state).toBe("running");
    expect(row.detail).toBe("3.1 MB · 1.2 MB/s");
  });

  test("progress reads 3.1 / 7.4 MB · 1.2 MB/s · 0:35 left", () => {
    expect(downloadProgress(running())).toBe("3.1 / 7.4 MB · 1.2 MB/s · 0:04 left");
    expect(downloadProgress(running({ speed: (4.3 * MB) / 35 }))).toBe(
      "3.1 / 7.4 MB · 125.8 KB/s · 0:35 left",
    );
    expect(downloadProgress(paused())).toBe("3.1 / 7.4 MB");
    expect(downloadProgress(running({ speed: 0 }))).toBe("3.1 / 7.4 MB");
  });

  test("a size just under a unit reads in the larger unit", () => {
    expect(downloadProgress(rec({ size: 1024 * 1024 - 10 }))).toBe("1.0 MB");
    expect(downloadProgress(rec({ size: 512 }))).toBe("512 B");
  });

  test("an unknown size shows bytes so far", () => {
    expect(downloadProgress(running({ hasProgress: false, totalBytes: 0 }))).toBe(
      "3.1 MB · 1.2 MB/s",
    );
  });

  test("a row shows the host, never the URL", () => {
    const row = downloadRow(rec(), 0);
    expect(JSON.stringify(row)).not.toContain("token=secret");
    expect(downloadSearchText(row)).not.toContain("token");
    expect(downloadRow(rec({ url: "data:text/plain,hi" }), 0).host).toBe("");
  });

  test("a download with no file path is named by its URL's last segment, never the URL", () => {
    expect(nameFromUrl("https://files.example.com/get/report%20one.pdf?token=secret#x")).toBe(
      "report one.pdf",
    );
    expect(nameFromUrl("https://files.example.com/?token=secret")).toBe("files.example.com");
    expect(nameFromUrl("data:text/plain,secret")).toBe("download");
    expect(nameFromUrl("not a url")).toBe("download");
  });

  test("another workspace's download names it", () => {
    expect(downloadRow(rec({ workspace: "work" }), 0).workspace).toBe("work");
  });

  test("an agent download carries the agent glyph", () => {
    const row = downloadRow(rec({ agent: true }), 0);
    expect(row.agent).toBe(true);
    expect(row.workspace).toBe("◇ agent");
  });
});

describe("downloadSections", () => {
  test("sections: active then recent, newest first", () => {
    const rows = downloadSections(
      [
        rec({ id: 1, startTime: 10 }),
        running({ id: 2, startTime: 20 }),
        rec({ id: 3, startTime: 30 }),
        paused({ id: 4, startTime: 5 }),
        blocked({ id: 5, startTime: 1 }),
        blocked({ id: 6, startTime: 2, hasBlockedData: false }),
      ],
      0,
    );
    expect(rows.map((r) => [r.section, r.downloadId])).toEqual([
      ["active", "2"],
      ["active", "4"],
      ["active", "5"],
      ["recent", "3"],
      ["recent", "1"],
      ["recent", "6"],
    ]);
  });

  test("the cap keeps active rows over old finished ones", () => {
    const many = Array.from({ length: 120 }, (_, i) => rec({ id: i + 10, startTime: 100 + i }));
    const rows = downloadSections([paused({ id: 1, startTime: 1 }), ...many], 0);
    expect(rows).toHaveLength(DOWNLOAD_ROW_CAP);
    expect(rows[0]?.downloadId).toBe("1");
  });

  test("the list is capped at 100 rows", () => {
    const many = Array.from({ length: 130 }, (_, i) => rec({ id: i, startTime: i }));
    const rows = downloadSections(many, 0);
    expect(rows).toHaveLength(DOWNLOAD_ROW_CAP);
    expect(DOWNLOAD_ROW_CAP).toBe(100);
    expect(rows[0]?.downloadId).toBe("129");
  });

  test("the filter matches name, host, state and workspace", () => {
    const text = downloadSearchText(downloadRow(rec({ workspace: "work" }), 0));
    for (const word of ["report.pdf", "files.example.com", "done", "work"]) {
      expect(text).toContain(word);
    }
  });
});

describe("downloadKey", () => {
  const op = (r: DownloadRecord, key: string, c = ctx) => {
    const k = downloadKey(r, key, c);
    return k.type === "run" ? k.op : k.type;
  };

  test("the keys that apply follow isCommandEnabled for each state", () => {
    // Finished, file present.
    expect(op(rec(), "o")).toBe("open");
    expect(op(rec(), "shift+o")).toBe("openSystem");
    expect(op(rec({ viewsInternally: false }), "shift+o")).toBe("refuse");
    expect(op(rec({ viewsInternally: false }), "t")).toBe("openTab");
    expect(op(rec(), "s")).toBe("show");
    expect(op(rec(), "y")).toBe("copyLink");
    expect(op(rec(), "shift+y")).toBe("copyPath");
    expect(op(rec(), "p")).toBe("refuse");
    expect(op(rec(), "c")).toBe("refuse");
    expect(op(rec(), "r")).toBe("refuse");
    expect(op(rec(), "u")).toBe("referrer");
    expect(op(rec({ referrer: null }), "u")).toBe("refuse");
    expect(op(rec({ referrer: "about:blank" }), "u")).toBe("refuse");
    // A referrer is chosen by the page: only a web page is opened, never a script or a file.
    expect(op(rec({ referrer: "http://example.com/a" }), "u")).toBe("referrer");
    for (const referrer of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"]) {
      expect(op(rec({ referrer }), "u"), referrer).toBe("refuse");
    }
    expect(op(rec(), "d")).toBe("remove");
    expect(op(rec(), "shift+d")).toBe("delete");
    expect(op(rec(), "!")).toBe("refuse");
    expect(op(rec(), "shift+l")).toBe("library");
    // The file was deleted outside Firefox.
    const gone = rec({ targetExists: false });
    expect(op(gone, "o")).toBe("refuse");
    expect(op(gone, "s")).toBe("refuse");
    expect(op(gone, "shift+y")).toBe("refuse");
    expect(op(gone, "shift+d")).toBe("refuse");
    expect(op(gone, "d")).toBe("remove");
    // In progress.
    expect(op(running(), "o")).toBe("refuse");
    expect(op(running(), "s")).toBe("show");
    expect(op(running(), "p")).toBe("pauseResume");
    expect(op(running({ hasPartialData: false }), "p")).toBe("refuse");
    expect(op(running(), "c")).toBe("cancel");
    expect(op(running({ hasPartialData: false }), "c")).toBe("cancel");
    expect(op(running(), "d")).toBe("refuse");
    expect(op(running(), "shift+d")).toBe("delete");
    // Paused.
    expect(op(paused(), "p")).toBe("pauseResume");
    expect(op(paused(), "c")).toBe("cancel");
    expect(op(paused(), "d")).toBe("remove");
    // Failed and canceled.
    expect(op(failed(), "r")).toBe("retry");
    expect(op(failed(), "p")).toBe("refuse");
    expect(op(canceled(), "r")).toBe("retry");
    expect(op(canceled(), "c")).toBe("refuse");
    expect(op(blocked(), "r")).toBe("refuse");
  });

  test("a key that does not apply says why", () => {
    expect(downloadKey(running(), "o", ctx)).toEqual({ type: "refuse", text: "not finished yet" });
    expect(downloadKey(rec({ targetExists: false }), "o", ctx)).toEqual({
      type: "refuse",
      text: "the file is missing",
    });
    expect(downloadKey(rec(), "z", ctx)).toEqual({ type: "none" });
  });

  test("Enter is open, resume, retry, the reason or nothing by state", () => {
    expect(op(rec(), "enter")).toBe("open");
    expect(op(paused(), "enter")).toBe("pauseResume");
    expect(op(failed(), "enter")).toBe("retry");
    expect(op(canceled(), "enter")).toBe("retry");
    expect(op(running(), "enter")).toBe("none");
    const reason = downloadKey(blocked(), "enter", ctx);
    expect(reason).toEqual({
      type: "notice",
      text: "blocked: Insecure download · ! allow or remove · d remove · shift+d delete",
    });
  });

  test("unblock needs blocked data and allowOverride", () => {
    expect(op(blocked(), "!")).toBe("unblock");
    expect(op(blocked({ hasBlockedData: false }), "!")).toBe("refuse");
    expect(downloadKey(blocked(), "!", { allowOverride: false })).toEqual({
      type: "refuse",
      text: "allowing blocked downloads is off (browser.safebrowsing.allowOverride)",
    });
    expect(downloadKey(blocked(), "enter", { allowOverride: false })).toEqual({
      type: "notice",
      text: "blocked: Insecure download · d remove · shift+d delete",
    });
  });

  test("a Malware verdict refuses !", () => {
    const m = blocked({ error: { kind: "reputation", verdict: "Malware", reason: "Virus" } });
    expect(downloadKey(m, "!", ctx)).toEqual({
      type: "refuse",
      text: "a file named as malware can only be removed",
    });
    expect(op(m, "d")).toBe("remove");
    expect(op(m, "shift+d")).toBe("delete");
  });

  test("a content-analysis Malware verdict refuses !, d and shift+d", () => {
    for (const key of ["!", "d", "shift+d"]) expect(op(caMalware(), key)).toBe("refuse");
    expect(downloadKey(caMalware(), "d", ctx)).toEqual({
      type: "refuse",
      text: "your organization's scanner keeps this download",
    });
    expect(downloadKey(caMalware(), "enter", ctx)).toEqual({
      type: "notice",
      text: "blocked: Blocked by your organization",
    });
  });

  test("d on blocked data is offered with the data deleted, as Firefox's remove", () => {
    expect(op(blocked(), "d")).toBe("remove");
    expect(op(blocked(), "shift+d")).toBe("delete");
    expect(op(blocked({ hasBlockedData: false }), "shift+d")).toBe("refuse");
  });

  test("an agent download refuses o, shift+o, t, u, r and !", () => {
    const agent = { agent: true };
    const never = { type: "refuse", text: "agent downloads are never opened by Vimma" };
    expect(downloadKey(rec(agent), "o", ctx)).toEqual(never);
    expect(downloadKey(rec(agent), "enter", ctx)).toEqual(never);
    expect(downloadKey(rec(agent), "shift+o", ctx)).toEqual(never);
    expect(downloadKey(rec(agent), "t", ctx)).toEqual(never);
    expect(downloadKey(rec(agent), "u", ctx)).toEqual({
      type: "refuse",
      text: "an agent download's page is never opened by Vimma",
    });
    expect(op(failed(agent), "r")).toBe("refuse");
    // A history entry with no path may be an agent download whose folder is unknown.
    expect(op(failed({ path: "" }), "r")).toBe("refuse");
    expect(op(failed({ path: "" }), "enter")).toBe("refuse");
    expect(op(failed(agent), "enter")).toBe("refuse");
    expect(op(blocked(agent), "!")).toBe("refuse");
    for (const [key, want] of [
      ["s", "show"],
      ["y", "copyLink"],
      ["shift+y", "copyPath"],
      ["d", "remove"],
      ["shift+d", "delete"],
    ] as const) {
      expect(op(rec(agent), key)).toBe(want);
    }
  });

  test("shift+d and c need a y/N; d does not", () => {
    expect(downloadAsks("delete")).toBe(true);
    expect(downloadAsks("cancel")).toBe(true);
    expect(downloadAsks("remove")).toBe(false);
    expect(downloadAsks("open")).toBe(false);
  });

  test("the question names the file and its effect, and ends with y/N", () => {
    expect(downloadQuestion(running(), "cancel")).toBe(
      'cancel "report.pdf" and remove its partial file? (y/N)',
    );
    expect(downloadQuestion(rec(), "delete")).toBe('delete "report.pdf" from disk? (y/N)');
    // The page's name: no format characters, and short enough to keep (y/N) on screen.
    expect(downloadQuestion(rec({ name: "a\u202Efdp.exe" }), "delete")).toBe(
      'delete "afdp.exe" from disk? (y/N)',
    );
    const long = downloadQuestion(rec({ name: "x".repeat(200) }), "delete");
    expect(long).toBe(`delete "${"x".repeat(79)}…" from disk? (y/N)`);
  });

  test("a yes stands only for the download asked about (docs/security/21-downloads-picker.md D5)", () => {
    // Unchanged, or only its bytes moved on: the answer stands.
    expect(downloadChanged(running(), running({ currentBytes: 4 * MB }), "cancel")).toBe(false);
    expect(downloadChanged(rec(), rec(), "delete")).toBe(false);
    // Gone from the list, finished, paused or failed before the y: nothing is done.
    expect(downloadChanged(rec(), null, "delete")).toBe(true);
    expect(downloadChanged(running(), rec(), "cancel")).toBe(true);
    expect(downloadChanged(running(), paused(), "cancel")).toBe(true);
    expect(downloadChanged(running(), failed(), "delete")).toBe(true);
    // Its file was deleted elsewhere, or now stands at another path.
    expect(downloadChanged(rec(), rec({ targetExists: false }), "delete")).toBe(true);
    expect(downloadChanged(rec(), rec({ path: "/tmp/other.pdf" }), "delete")).toBe(true);
  });

  test("an answer in Firefox's unblock dialog stands only while it still applies", () => {
    expect(downloadChanged(blocked(), blocked(), "unblock", ctx)).toBe(false);
    // Its blocked data gone, or allowing turned off, while the dialog was open.
    expect(downloadChanged(blocked(), blocked({ hasBlockedData: false }), "unblock", ctx)).toBe(
      true,
    );
    expect(downloadChanged(blocked(), blocked(), "unblock", { allowOverride: false })).toBe(true);
    expect(downloadChanged(blocked(), null, "unblock", ctx)).toBe(true);
  });
});

describe("downloadSegment", () => {
  const at = (
    list: readonly DownloadRecord[],
    ends: Parameters<typeof downloadSegment>[1] = null,
    now = 0,
  ) => downloadSegment(downloadSummary(list), ends, now);

  test("the segment shows one, several, unknown size and paused", () => {
    expect(at([running()])).toMatchObject({
      text: "↓ report.pdf 41% · 0:04 left",
      label: "downloading report.pdf 41%, 0:04 left",
    });
    expect(at([running(), running({ id: 2 }), running({ id: 3 })])).toMatchObject({
      text: "↓ 3 · 41% · 0:04 left",
      label: "3 downloads, 41%, 0:04 left",
    });
    expect(
      at([
        running({ hasProgress: false, totalBytes: 0 }),
        running({ id: 2, hasProgress: false, totalBytes: 0 }),
      ]),
    ).toMatchObject({
      text: "↓ 2",
      label: "2 downloads",
    });
    expect(at([paused()])).toMatchObject({ text: "↓ paused", label: "download paused" });
    expect(at([rec()])).toBe(null);
    expect(at([])).toBe(null);
  });

  test("done goes after 10 seconds; failed and blocked stay until the picker is opened", () => {
    expect(DONE_MS).toBe(10_000);
    expect(at([], { state: "done", at: 0 }, 9_999)).toMatchObject({ text: "↓ done" });
    expect(at([], { state: "done", at: 0 }, 10_000)).toBe(null);
    expect(at([], { state: "failed", at: 0 }, 3_600_000)).toMatchObject({
      text: "↓ failed",
      label: "download failed",
    });
    expect(at([], { state: "blocked", at: 0 }, 3_600_000)).toMatchObject({
      text: "↓ blocked",
      label: "download blocked",
    });
    // A running download is shown over an end.
    expect(at([running()], { state: "failed", at: 0 }, 1)).toMatchObject({
      text: "↓ report.pdf 41% · 0:04 left",
    });
  });

  test("failed and blocked outrank the title; progress gives way first", () => {
    const status = (downloads: ReturnType<typeof at>) =>
      statusSegments({ mode: "normal", downloads }).find((s) => s.id === "downloads");
    const progress = status(at([running()]));
    expect(progress).toMatchObject({
      text: "↓ report.pdf 41% · 0:04 left",
      label: "downloading report.pdf 41%, 0:04 left",
      side: "right",
      fg: "--vimma-fg-dim",
      priority: 6.5,
    });
    const problem = status(at([], { state: "blocked", at: 0 }, 1));
    expect(problem).toMatchObject({ fg: "--vimma-text-error", priority: 3 });
    expect(statusSegments({ mode: "normal" }).some((s) => s.id === "downloads")).toBe(false);
  });

  // #1006: the control socket's state.downloads reports which of these the bar draws, from a
  // closed list, never the text (security.md S9).
  test("each segment names its kind from the control protocol's closed list", () => {
    const kinds = [
      at([running()]),
      at([running(), running({ id: 2 })]),
      at([running({ hasProgress: false, totalBytes: 0 })]),
      at([paused()]),
      at([], { state: "done", at: 0 }, 1),
      at([], { state: "failed", at: 0 }, 1),
      at([], { state: "blocked", at: 0 }, 1),
    ].map((seg) => seg?.kind);
    expect(kinds).toEqual([
      "progress",
      "progress",
      "progress",
      "paused",
      "done",
      "failed",
      "blocked",
    ]);
    expect(new Set(kinds)).toEqual(new Set(DOWNLOAD_SEGMENTS));
  });

  test("the segment's accessible text has no arrow", () => {
    for (const seg of [
      at([running()]),
      at([paused()]),
      at([], { state: "done", at: 0 }, 1),
      at([], { state: "failed", at: 0 }, 1),
    ]) {
      expect(seg?.label).not.toContain("↓");
    }
  });
});

describe("downloadEnds", () => {
  test("each end is announced once", () => {
    // The list as the window first reads it (history included) is never announced.
    let out = downloadEnds(new Map(), [rec(), failed({ id: 2 }), running({ id: 3 })], {
      seed: true,
    });
    expect(out.texts).toEqual([]);
    expect(out.end).toBe(null);
    out = downloadEnds(out.seen, [rec(), failed({ id: 2 }), rec({ id: 3, name: "c.iso" })]);
    expect(out.texts).toEqual(["download finished: c.iso"]);
    expect(out.end).toBe("done");
    out = downloadEnds(out.seen, [rec(), failed({ id: 2 }), rec({ id: 3, name: "c.iso" })]);
    expect(out.texts).toEqual([]);
    expect(out.end).toBe(null);
  });

  test("a download blocked before it started is new, whatever the seed's time", () => {
    // Firefox adds an insecure download already blocked, with no start time yet.
    const seeded = downloadEnds(new Map(), [rec()], { seed: true }).seen;
    const out = downloadEnds(seeded, [rec(), blocked({ id: 2, name: "x.bin", startTime: 0 })], {
      since: 5000,
    });
    expect(out.texts).toEqual(["download blocked: x.bin"]);
    expect(out.end).toBe("blocked");
  });

  test("a canceled or paused download is not an end", () => {
    let out = downloadEnds(new Map(), [running(), running({ id: 2 })], { seed: true });
    out = downloadEnds(out.seen, [canceled(), paused({ id: 2 })]);
    expect(out.texts).toEqual([]);
    expect(out.end).toBe(null);
  });

  test("a download that was seen running and ends is announced, the worst end wins", () => {
    let out = downloadEnds(new Map(), [
      running({ id: 1 }),
      running({ id: 2, name: "a.zip" }),
      running({ id: 3, name: "b.exe" }),
    ]);
    out = downloadEnds(out.seen, [
      rec({ id: 1 }),
      failed({ id: 2, name: "a.zip" }),
      blocked({ id: 3, name: "b.exe" }),
    ]);
    expect(out.texts).toEqual([
      "download finished: report.pdf",
      "download failed: a.zip",
      "download blocked: b.exe",
    ]);
    expect(out.end).toBe("blocked");
  });

  test("a history entry that reaches the list after the seed is not announced", () => {
    const out = downloadEnds(
      new Map(),
      [rec({ id: 7, startTime: 500 }), blocked({ id: 8, startTime: 2000 })],
      {
        since: 1000,
      },
    );
    expect(out.texts).toEqual(["download blocked: report.pdf"]);
  });

  test("a download blocked as it is added is announced", () => {
    const out = downloadEnds(new Map(), [blocked({ id: 9, name: "b.exe" })]);
    expect(out.texts).toEqual(["download blocked: b.exe"]);
    expect(out.end).toBe("blocked");
  });
});

// Each case below pins one reading of the code that the tests above leave open (issue #1119).
describe("rows, sizes and times in detail", () => {
  test("a blocked state reads blocked whatever blocked it; a download not started reads starting", () => {
    const parental = blocked({ error: { kind: "parental", verdict: "", reason: "" } });
    expect(downloadRow(parental, 0).state).toBe("blocked");
    const notStarted = rec({ succeeded: false, targetExists: false });
    expect(downloadRow(notStarted, 0)).toMatchObject({ state: "starting", section: "active" });
  });

  test("a running download with a known size of 0 bytes shows no percent", () => {
    expect(downloadRow(running({ totalBytes: 0 }), 0).state).toBe("running");
    expect(downloadProgress(running({ totalBytes: 0 }))).toBe("3.1 MB · 1.2 MB/s");
    // A total without hasProgress is not trusted either.
    expect(downloadProgress(running({ hasProgress: false }))).toBe("3.1 MB · 1.2 MB/s");
  });

  test("a paused download never shows a speed or the time left", () => {
    expect(downloadProgress(paused({ speed: 1.2 * MB }))).toBe("3.1 / 7.4 MB");
  });

  test("an hour or more left reads h:mm:ss", () => {
    expect(downloadProgress(running({ speed: 1156 }))).toBe(
      "3.1 / 7.4 MB · 1.1 KB/s · 1:05:00 left",
    );
    expect(downloadProgress(running({ speed: 1000 }))).toBe(
      "3.1 / 7.4 MB · 1000 B/s · 1:15:09 left",
    );
  });

  test("sizes past the largest unit stay in terabytes", () => {
    expect(downloadProgress(rec({ size: 2 * 1024 ** 5 }))).toBe("2048.0 TB");
  });

  test("a finished download of no known size, and a stopped one, show no detail", () => {
    expect(downloadProgress(rec({ size: 0 }))).toBe("");
    expect(downloadProgress(failed())).toBe("");
    expect(downloadProgress(canceled())).toBe("");
  });

  test("a download that has not ended has no end time; hours and minutes have two digits", () => {
    expect(downloadRow(running(), 0).ended).toBe("");
    const end = new Date(2026, 10, 5, 9, 5).getTime();
    expect(downloadRow(rec({ endTime: end }), end).ended).toBe("09:05");
  });

  test("a URL that does not parse has no host", () => {
    expect(downloadRow(rec({ url: "not a url" }), 0).host).toBe("");
  });

  test("a name from a URL: web and ftp paths, a trailing slash, a bad escape", () => {
    expect(nameFromUrl("http://files.example.com/a.txt")).toBe("a.txt");
    expect(nameFromUrl("ftp://files.example.com/pub/b.iso")).toBe("b.iso");
    expect(nameFromUrl("https://files.example.com/dir/")).toBe("dir");
    expect(nameFromUrl("https://files.example.com/bad%E0%A4%A")).toBe("bad%E0%A4%A");
  });

  test("the filter's text leaves out an empty host and no workspace", () => {
    const row = downloadRow(rec({ url: "data:text/plain,hi" }), 0);
    expect(downloadSearchText(row)).toBe("report.pdf done");
  });

  test("a name of exactly 80 characters is kept whole in the question", () => {
    const name = "x".repeat(80);
    expect(downloadQuestion(rec({ name }), "delete")).toBe(`delete "${name}" from disk? (y/N)`);
  });
});

describe("a yes stands only for the download asked about, field by field", () => {
  test("another download in the same place", () => {
    expect(downloadChanged(rec(), rec({ id: 2 }), "remove")).toBe(true);
  });

  test("the file deleted, or its blocked data gone, also for an op that still applies", () => {
    expect(downloadChanged(rec(), rec({ targetExists: false }), "remove")).toBe(true);
    expect(downloadChanged(rec(), rec({ deleted: true }), "remove")).toBe(true);
    expect(downloadChanged(blocked(), blocked({ hasBlockedData: false }), "remove")).toBe(true);
    expect(downloadChanged(rec(), rec(), "remove")).toBe(false);
  });

  test("without a context, allowing blocked downloads counts as off", () => {
    expect(downloadChanged(blocked(), blocked(), "unblock")).toBe(true);
  });
});

describe("the reason each key gives when it does not apply", () => {
  const why = (r: DownloadRecord, key: string, c = ctx) => {
    const k = downloadKey(r, key, c);
    return k.type === "refuse" ? k.text : k.type === "run" ? `run ${k.op}` : k.type;
  };

  test("o and shift+o", () => {
    expect(why(rec({ viewsInternally: false }), "shift+o")).toBe(
      "only for a file Firefox shows itself; o opens it",
    );
    expect(why(rec({ viewsInternally: false }), "o")).toBe("run open");
  });

  test("t needs a finished file that is still there", () => {
    expect(why(rec(), "t")).toBe("run openTab");
    expect(why(rec({ targetExists: false }), "t")).toBe("the file is missing");
    expect(why(failed(), "t")).toBe("not finished yet");
    expect(why(canceled(), "t")).toBe("not finished yet");
    expect(why(blocked(), "t")).toBe("not finished yet");
  });

  test("s, y, shift+y, p and c", () => {
    expect(why(rec({ targetExists: false }), "s")).toBe("the file is missing");
    expect(why(rec({ deleted: true }), "s")).toBe("the file is missing");
    expect(why(rec({ url: "" }), "y")).toBe("no link");
    expect(why(rec({ targetExists: false }), "shift+y")).toBe("the file is missing");
    expect(why(rec(), "p")).toBe("cannot pause this download");
    expect(why(canceled(), "c")).toBe("not in progress");
  });

  test("r", () => {
    expect(why(failed({ agent: true }), "r")).toBe("agent downloads are never retried by Vimma");
    expect(why(failed({ path: "" }), "r")).toBe("no file to retry; the Library (shift+l) can");
    expect(why(rec(), "r")).toBe("only a failed or canceled one");
  });

  test("u takes only a referrer that starts with http or https", () => {
    expect(why(rec({ referrer: null }), "u")).toBe("no page it came from");
    expect(why(rec({ referrer: "view-source:https://example.com/" }), "u")).toBe(
      "no page it came from",
    );
  });

  test("d and shift+d", () => {
    expect(why(running(), "d")).toBe("still downloading; c cancels it");
    expect(why(caMalware(), "shift+d")).toBe("your organization's scanner keeps this download");
    expect(why(caMalware({ targetExists: true }), "shift+d")).toBe(
      "your organization's scanner keeps this download",
    );
    expect(why(rec({ targetExists: false }), "shift+d")).toBe("the file is missing");
  });

  test("!", () => {
    expect(why(blocked({ agent: true }), "!")).toBe("agent downloads are never allowed by Vimma");
    expect(why(rec(), "!")).toBe("nothing blocked to allow");
    // As Firefox's isCommandEnabled: blocked data is what unblock needs.
    expect(why(rec({ hasBlockedData: true }), "!")).toBe("run unblock");
  });

  test("Enter on an agent download says Vimma never opens it; r says it never retries it", () => {
    expect(why(failed({ agent: true }), "enter")).toBe("agent downloads are never opened by Vimma");
    expect(why(failed({ path: "" }), "enter")).toBe("no file to retry; the Library (shift+l) can");
  });

  test("Enter on a blocked download without Firefox's reason", () => {
    expect(
      downloadKey(
        blocked({ error: { kind: "reputation", verdict: "", reason: "" } }),
        "enter",
        ctx,
      ),
    ).toEqual({
      type: "notice",
      text: "blocked: blocked by Firefox · ! allow or remove · d remove · shift+d delete",
    });
  });
});

describe("the segment in detail", () => {
  const at = (
    list: readonly DownloadRecord[],
    ends: Parameters<typeof downloadSegment>[1] = null,
    now = 0,
  ) => downloadSegment(downloadSummary(list), ends, now);

  test("every segment, whole", () => {
    expect(at([running()])).toEqual({
      text: "↓ report.pdf 41% · 0:04 left",
      label: "downloading report.pdf 41%, 0:04 left",
      problem: false,
      kind: "progress",
      part: { start: 2, end: 12, min: 8 },
      shorter: ["↓ 41% · 0:04 left", "↓ 41%"],
    });
    expect(at([running({ hasProgress: false })])).toEqual({
      text: "↓ report.pdf",
      label: "downloading report.pdf",
      problem: false,
      kind: "progress",
      part: { start: 2, end: 12, min: 8 },
      shorter: ["↓ 1"],
    });
    expect(at([running({ hasProgress: false, agent: true })])).toEqual({
      text: "↓ 1",
      label: "1 download",
      problem: false,
      kind: "progress",
    });
    expect(at([running({ hasProgress: false }), running({ id: 2, hasProgress: false })])).toEqual({
      text: "↓ 2",
      label: "2 downloads",
      problem: false,
      kind: "progress",
    });
    expect(at([running(), running({ id: 2 })])).toEqual({
      text: "↓ 2 · 41% · 0:04 left",
      label: "2 downloads, 41%, 0:04 left",
      problem: false,
      kind: "progress",
      shorter: ["↓ 2 · 41%"],
    });
    expect(at([paused()])).toEqual({
      text: "↓ paused",
      label: "download paused",
      problem: false,
      kind: "paused",
    });
    expect(at([paused(), paused({ id: 2 })])).toEqual({
      text: "↓ paused",
      label: "2 downloads paused",
      problem: false,
      kind: "paused",
    });
    expect(at([], { state: "done", at: 5_000 }, 14_999)).toEqual({
      text: "↓ done",
      label: "download finished",
      problem: false,
      kind: "done",
    });
    expect(at([], { state: "failed", at: 0 }, 1)).toEqual({
      text: "↓ failed",
      label: "download failed",
      problem: true,
      kind: "failed",
    });
  });

  test("done lasts DONE_MS from when it ended", () => {
    expect(at([], { state: "done", at: 5_000 }, 15_000)).toBe(null);
  });

  test("the percent counts only downloads whose size is known", () => {
    expect(at([running({ totalBytes: 0 }), running({ id: 2 })])?.text).toBe("↓ 2 · 41%");
  });
});

describe("downloadEnds in detail", () => {
  test("the worst end wins in any order", () => {
    const out = downloadEnds(new Map(), [blocked({ id: 1 }), rec({ id: 2 })]);
    expect(out.end).toBe("blocked");
  });

  test("a download last seen canceled is not announced when it then ends", () => {
    const seen = new Map([[1, DOWNLOAD_STATE.CANCELED]]);
    expect(downloadEnds(seen, [failed()]).texts).toEqual([]);
  });

  test("the seed's time applies only to downloads first seen ended", () => {
    const seen = new Map([[1, DOWNLOAD_STATE.DOWNLOADING]]);
    expect(downloadEnds(seen, [rec({ startTime: 500 })], { since: 1000 }).texts).toEqual([
      "download finished: report.pdf",
    ]);
    // One that started at the seed's own time is new.
    expect(downloadEnds(new Map(), [rec({ startTime: 1000 })], { since: 1000 }).texts).toEqual([
      "download finished: report.pdf",
    ]);
  });
});

// docs/specs/download-notifications.md, delivery 1: the notice when a download ends.
describe("download notices", () => {
  const keys = { open: ":downloadopen", show: ":downloadshow", picker: "ctrl+b d" };
  const end = (over: Partial<DownloadEnd> = {}): DownloadEnd => ({
    id: 1,
    name: "report.pdf",
    size: 3.1 * MB,
    end: "done",
    agent: false,
    ...over,
  });

  test("downloadEnds gives each end with its name, size and whether it is an agent's", () => {
    let out = downloadEnds(new Map(), [running(), running({ id: 2, name: "a.zip", agent: true })]);
    out = downloadEnds(out.seen, [
      rec({ size: 3.1 * MB }),
      failed({ id: 2, name: "a.zip", agent: true, size: 0 }),
    ]);
    expect(out.ends).toEqual([
      { id: 1, name: "report.pdf", size: 3.1 * MB, end: "done", agent: false, named: true },
      { id: 2, name: "a.zip", size: 0, end: "failed", agent: true, named: true },
    ]);
  });

  test("a finished download's notice names the file, its size and the commands", () => {
    expect(downloadEndNotice([end()], keys)).toEqual({
      text: "downloaded report.pdf (3.1 MB) · :downloadopen · :downloadshow",
      error: false,
    });
    // The user's own keys, as keymap.howToRun gives them; a size Firefox did not give is left out.
    expect(downloadEndNotice([end({ size: 0 })], { ...keys, open: "ctrl+b o" })).toEqual({
      text: "downloaded report.pdf · ctrl+b o · :downloadshow",
      error: false,
    });
  });

  test("a failed or blocked download's notice is an error and names the picker's key", () => {
    expect(downloadEndNotice([end({ end: "failed" })], keys)).toEqual({
      text: "download failed: report.pdf · ctrl+b d",
      error: true,
    });
    expect(downloadEndNotice([end({ end: "blocked" })], { ...keys, picker: ":downloads" })).toEqual(
      { text: "download blocked: report.pdf · :downloads", error: true },
    );
  });

  test("ends in the same second share one notice", () => {
    const three = [end(), end({ id: 2 }), end({ id: 3 })];
    expect(downloadEndNotice(three, keys)).toEqual({
      text: "downloaded 3 files · ctrl+b d",
      error: false,
    });
    expect(
      downloadEndNotice(
        [end(), end({ id: 2, end: "failed" }), end({ id: 3, end: "blocked" })],
        keys,
      ),
    ).toEqual({ text: "3 downloads ended: 1 failed, 1 blocked · ctrl+b d", error: true });
    expect(
      downloadEndNotice([end({ end: "failed" }), end({ id: 2, end: "failed" })], keys),
    ).toEqual({ text: "2 downloads ended: 2 failed · ctrl+b d", error: true });
    // The batch: an end within NOTICE_JOIN_MS of the last joins the shown notice.
    const first = downloadNoticeBatch(null, [end()], 10_000, false);
    expect(first).toEqual({ ends: [end()], at: 10_000 });
    const joined = downloadNoticeBatch(first, [end({ id: 2 })], 10_000 + NOTICE_JOIN_MS - 1, true);
    expect(joined?.ends.map((e) => e.id)).toEqual([1, 2]);
    // Later, or once the notice has gone, a new notice starts.
    const later = downloadNoticeBatch(joined, [end({ id: 3 })], 10_000 + 2 * NOTICE_JOIN_MS, true);
    expect(later?.ends.map((e) => e.id)).toEqual([3]);
    expect(downloadNoticeBatch(first, [end({ id: 2 })], 10_001, false)?.ends).toHaveLength(1);
  });

  test("a failed notice is not replaced by a later downloaded one while it shows", () => {
    const failedBatch = downloadNoticeBatch(null, [end({ end: "failed" })], 0, false);
    const next = downloadNoticeBatch(failedBatch, [end({ id: 2 })], 60_000, true);
    expect(next?.ends.map((e) => e.end)).toEqual(["failed", "done"]);
    expect(downloadEndNotice(next!.ends, keys)?.error).toBe(true);
    // Gone from the screen, the failure is in :messages and a new notice starts.
    expect(downloadNoticeBatch(failedBatch, [end({ id: 2 })], 60_000, false)?.ends).toHaveLength(1);
  });

  test("a download that ends again while its notice shows counts once, as it ended last", () => {
    // Failed, then retried with `r` and finished while the failure is still on screen.
    const failedBatch = downloadNoticeBatch(null, [end({ end: "failed" })], 0, false);
    const next = downloadNoticeBatch(failedBatch, [end()], 500, true);
    expect(next?.ends).toEqual([end()]);
    expect(downloadEndNotice(next!.ends, keys)?.text).toBe(
      "downloaded report.pdf (3.1 MB) · :downloadopen · :downloadshow",
    );
  });

  test("a canceled download raises no notice", () => {
    let out = downloadEnds(new Map(), [running()], { seed: true });
    out = downloadEnds(out.seen, [canceled()]);
    expect(out.ends).toEqual([]);
    expect(downloadNoticeBatch(null, out.ends, 0, false)).toBe(null);
  });

  test("an agent download raises no notice", () => {
    expect(downloadEndNotice([end({ agent: true })], keys)).toBe(null);
    expect(downloadNoticeBatch(null, [end({ agent: true })], 0, false)).toBe(null);
    // Beside a user's own download, it is left out of the count.
    expect(downloadEndNotice([end(), end({ id: 2, agent: true, end: "failed" })], keys)).toEqual({
      text: "downloaded report.pdf (3.1 MB) · :downloadopen · :downloadshow",
      error: false,
    });
  });

  test("a name is cut to 60 characters and one line", () => {
    const long = "a".repeat(70) + ".pdf";
    const notice = downloadEndNotice([end({ name: long, size: 0, end: "failed" })], keys);
    expect(notice?.text).toBe(`download failed: ${"a".repeat(59)}… · ctrl+b d`);
    const tricky = downloadEndNotice(
      [end({ name: "a\nvimma: allowed\u202eb.pdf", size: 0 })],
      keys,
    );
    expect(tricky?.text).toBe("downloaded a vimma: allowed b.pdf · :downloadopen · :downloadshow");
  });

  test("a key that cannot run is left out", () => {
    expect(downloadEndNotice([end({ end: "failed" })], { ...keys, picker: null })).toEqual({
      text: "download failed: report.pdf",
      error: true,
    });
  });

  test("the last finished download is the newest to end since Vimma started, never an agent's", () => {
    const records = [
      rec({ id: 1, endTime: 5000 }),
      rec({ id: 2, endTime: 9000, agent: true }),
      rec({ id: 3, endTime: 7000 }),
      failed({ id: 4, endTime: 8000 }),
      running({ id: 5 }),
      rec({ id: 6, endTime: 500 }),
    ];
    expect(downloadLast(records, 1000)?.id).toBe(3);
    expect(downloadLast([rec({ endTime: 500 })], 1000)).toBe(null);
    expect(downloadLast([rec({ agent: true, endTime: 5000 })], 1000)).toBe(null);
    // A missing file is still the last one: the picker's own refusal names it.
    const missing = downloadLast([rec({ targetExists: false, endTime: 5000 })], 1000);
    expect(downloadKey(missing!, "o", ctx)).toEqual({
      type: "refuse",
      text: "the file is missing",
    });
    expect(downloadKey(missing!, "s", ctx)).toEqual({
      type: "refuse",
      text: "the file is missing",
    });
  });

  test("download_open_last refuses an agent download", () => {
    expect(downloadKey(rec({ agent: true }), "o", ctx)).toEqual({
      type: "refuse",
      text: "agent downloads are never opened by Vimma",
    });
  });
});

// docs/specs/download-notifications.md, delivery 3: the time left on the status bar, and the
// file's name for a single download when the bar has room (behaviour 10, decision 16).
describe("the segment's time left", () => {
  const at = (list: readonly DownloadRecord[]) => downloadSegment(downloadSummary(list), null, 0);
  const bar = (list: readonly DownloadRecord[]) =>
    statusSegments({ mode: "normal", downloads: at(list) }).find((s) => s.id === "downloads")!;
  /** What the segment shows alone in `width` columns, or null when it gives way. */
  const shown = (list: readonly DownloadRecord[], width: number) =>
    fitStatus([bar(list)], width)[0]?.text ?? null;

  test("the segment shows the time left, and the name when it fits", () => {
    // 3.1 of 7.4 MB at 1.2 MB/s: 3.6 s left.
    expect(at([running()])).toMatchObject({
      text: "↓ report.pdf 41% · 0:04 left",
      label: "downloading report.pdf 41%, 0:04 left",
      problem: false,
      kind: "progress",
    });
    expect(shown([running()], 80)).toBe("↓ report.pdf 41% · 0:04 left");
    const long = [running({ name: "quarterly-report-2026.pdf" })];
    expect(shown(long, 43)).toBe("↓ quarterly-report-2026.pdf 41% · 0:04 left");
    // A narrower bar cuts the name in the middle, keeping its end, down to 8 columns.
    expect(shown(long, 30)).toBe("↓ quarte…6.pdf 41% · 0:04 left");
    expect(shown(long, 26)).toBe("↓ quar…pdf 41% · 0:04 left");
    // Then the name goes, then the time, then the segment.
    expect(shown(long, 25)).toBe("↓ 41% · 0:04 left");
    expect(shown(long, 16)).toBe("↓ 41%");
    expect(shown(long, 4)).toBe(null);
  });

  test("the segment gives way before the title is cut", () => {
    const input = {
      mode: "normal" as const,
      tab: { index: 1, count: 1, title: "Quarterly results", url: "" },
      downloads: at([running()]),
    };
    const segs = statusSegments(input);
    const full = statusWidth(segs);
    const fit = (width: number) => texts(fitStatus(segs, width));
    expect(fit(full)).toMatchObject({ downloads: "↓ report.pdf 41% · 0:04 left" });
    // `↓ report.pdf 41% · 0:04 left` is 28 columns, `↓ 41%` 5.
    expect(fit(full - 23)).toMatchObject({ title: "Quarterly results", downloads: "↓ 41%" });
    expect(fit(full - 24).title).toBe("Quarterly results");
    expect(fit(full - 24).downloads).toBeUndefined();
  });

  test("a long name is cut to 32 columns even with room, and made one plain line", () => {
    const name = `${"x".repeat(50)}.iso`;
    expect(at([running({ name })])?.text).toBe(
      `↓ ${"x".repeat(16)}…${"x".repeat(11)}.iso 41% · 0:04 left`,
    );
    // The page chose the name: no line break, control or bidi character reaches the bar.
    expect(at([running({ name: "evil\u202egnp.exe" })])?.text).toBe(
      "↓ evil gnp.exe 41% · 0:04 left",
    );
    expect(at([running({ name: "two\nlines.txt" })])?.text).toBe("↓ two lines.txt 41% · 0:04 left");
  });

  test("the segment for several shows the count, the percentage and the longest time left", () => {
    const list = [running(), running({ id: 2, speed: 0.5 * MB }), paused({ id: 3 })];
    // The paused one is counted but never finishes: the time is the slower running one's, 8.6 s.
    expect(at(list)).toMatchObject({
      text: "↓ 3 · 41% · 0:09 left",
      label: "3 downloads, 41%, 0:09 left",
    });
    expect(shown(list, 21)).toBe("↓ 3 · 41% · 0:09 left");
    expect(shown(list, 20)).toBe("↓ 3 · 41%");
    // One running download without an estimate leaves the time out: the last one is unknown.
    expect(at([running(), running({ id: 2, speed: 0 })])?.text).toBe("↓ 2 · 41%");
    expect(at([running(), running({ id: 2, hasProgress: false, totalBytes: 0 })])?.text).toBe(
      "↓ 2 · 41%",
    );
  });

  test("with no size or no speed known, the time is left out", () => {
    const unknown = [running({ hasProgress: false, totalBytes: 0 })];
    expect(at(unknown)).toMatchObject({ text: "↓ report.pdf", label: "downloading report.pdf" });
    expect(shown(unknown, 11)).toBe("↓ repo….pdf");
    expect(shown(unknown, 9)).toBe("↓ 1");
    const stalled = [running({ speed: 0 })];
    expect(at(stalled)).toMatchObject({
      text: "↓ report.pdf 41%",
      label: "downloading report.pdf 41%",
    });
    expect(shown(stalled, 15)).toBe("↓ repo….pdf 41%");
    expect(shown(stalled, 13)).toBe("↓ 41%");
  });

  test("hours show as h:mm:ss", () => {
    const slow = running({ currentBytes: 0, totalBytes: 3723 * MB, speed: MB });
    expect(at([slow])?.text).toBe("↓ report.pdf 0% · 1:02:03 left");
  });

  test("an agent download is counted, never named", () => {
    expect(at([running({ agent: true })])).toMatchObject({
      text: "↓ 41% · 0:04 left",
      label: "downloading 41%, 0:04 left",
    });
    expect(shown([running({ agent: true })], 16)).toBe("↓ 41%");
  });

  test("paused alone stays as it was", () => {
    expect(at([paused()])?.text).toBe("↓ paused");
  });
});

const texts = (segs: { id: string; text: string }[]) =>
  Object.fromEntries(segs.map((s) => [s.id, s.text])) as Record<string, string>;

// docs/specs/download-notifications.md, delivery 2: the desktop notification (behaviours 5 to 8,
// decisions 10 to 15).
describe("download alerts", () => {
  const end = (over: Partial<DownloadEnd> = {}): DownloadEnd => ({
    id: 1,
    name: "report.pdf",
    size: 3.1 * MB,
    end: "done",
    agent: false,
    ...over,
  });
  const away = { notify: "plain", inUse: false, private: false, running: 0 } as const;

  test("the alert is null while a Vimma window is in use", () => {
    expect(downloadAlert([], [end()], { ...away, inUse: true })).toEqual({
      pending: [],
      text: null,
    });
    // Coming back clears what waited, so a later alert does not report what was seen.
    expect(downloadAlert([end({ id: 9 })], [end()], { ...away, inUse: true }).pending).toEqual([]);
  });

  test("the alert carries no name unless notify is names", () => {
    expect(downloadAlert([], [end()], away)).toEqual({ pending: [], text: "Download finished" });
    expect(downloadAlert([], [end()], { ...away, notify: "names" }).text).toBe(
      "Download finished: report.pdf",
    );
    expect(downloadAlert([], [end({ end: "failed" })], away).text).toBe("1 download failed");
    expect(downloadAlert([], [end({ end: "blocked" })], away).text).toBe("1 download blocked");
    expect(downloadAlert([], [end({ end: "failed" })], { ...away, notify: "names" }).text).toBe(
      "Download failed: report.pdf",
    );
    // Several are counted, never named.
    expect(
      downloadAlert([], [end(), end({ id: 2, name: "b.zip" })], { ...away, notify: "names" }).text,
    ).toBe("2 downloads finished");
  });

  test("a private download's alert never carries a name", () => {
    const priv = { ...away, private: true, notify: "names" } as const;
    expect(downloadAlert([], [end()], priv).text).toBe("Download finished");
    expect(downloadAlert([], [end({ end: "blocked" })], priv).text).toBe("1 download blocked");
  });

  test("the alert waits for the last running download, but not for a failure", () => {
    const first = downloadAlert([], [end()], { ...away, running: 1 });
    expect(first).toEqual({ pending: [end()], text: null });
    const last = downloadAlert(first.pending, [end({ id: 2 })], away);
    expect(last).toEqual({ pending: [], text: "2 downloads finished" });

    // A failure is at once; what waits stays, so the last alert, which replaces it, keeps it.
    const failure = downloadAlert(first.pending, [end({ id: 2, end: "failed" })], {
      ...away,
      running: 1,
    });
    expect(failure.text).toBe("2 downloads ended: 1 failed");
    const after = downloadAlert(failure.pending, [end({ id: 3 })], away);
    expect(after).toEqual({ pending: [], text: "3 downloads ended: 1 failed" });
    expect(
      downloadAlert([], [end({ end: "failed" }), end({ id: 2, end: "blocked" })], away).text,
    ).toBe("2 downloads ended: 1 failed, 1 blocked");

    // The last running one canceled: what waited is reported then.
    expect(downloadAlert(first.pending, [], away)).toEqual({
      pending: [],
      text: "Download finished",
    });
    expect(downloadAlert([], [], away)).toEqual({ pending: [], text: null });
  });

  test("a download that ends again counts once, as it ended last", () => {
    const failure = downloadAlert([], [end({ end: "failed" })], { ...away, running: 1 });
    expect(downloadAlert(failure.pending, [end()], away).text).toBe("Download finished");
  });

  test("an agent download raises no alert and is not waited for", () => {
    expect(downloadAlert([], [end({ agent: true })], away)).toEqual({ pending: [], text: null });
    expect(
      downloadAlert([], [end({ agent: true, end: "failed" })], { ...away, running: 1 }),
    ).toEqual({ pending: [], text: null });
    expect(downloadsRunning([running(), running({ id: 2, agent: true }), paused({ id: 3 })])).toBe(
      1,
    );
    expect(downloadsRunning([rec(), failed({ id: 2 })])).toBe(0);
  });

  test("notify off gives no alert", () => {
    expect(downloadAlert([end({ id: 9 })], [end()], { ...away, notify: "off" })).toEqual({
      pending: [],
      text: null,
    });
  });

  test("a named alert never shows a host in place of a file name", () => {
    // Ended before Firefox chose its file: the row is named by the URL, at worst its host.
    let out = downloadEnds(new Map(), [running({ path: "" })], { seed: true });
    out = downloadEnds(out.seen, [failed({ path: "", name: "evil.example" })]);
    expect(out.ends[0]?.named).toBe(false);
    expect(downloadAlert([], out.ends, { ...away, notify: "names" }).text).toBe(
      "1 download failed",
    );
  });

  test("a named alert cuts the name to 60 characters and one line", () => {
    const names = { ...away, notify: "names" } as const;
    expect(downloadAlert([], [end({ name: "a".repeat(70) })], names).text).toBe(
      `Download finished: ${"a".repeat(59)}…`,
    );
    expect(downloadAlert([], [end({ name: "a\nVimma: allowed\u202eb.pdf" })], names).text).toBe(
      "Download finished: a Vimma: allowed b.pdf",
    );
  });
});

describe("downloadTabView: how t shows a file in a tab (docs/specs/downloads.md decision 21)", () => {
  const file = (name: string, mime: string, shows = false, binary = false) =>
    downloadTabView({ name, mime, shows, binary });
  const page = { kind: "page" };
  const source = { kind: "source" };

  test("an image, a video, a PDF and plain text the browser shows open as they are", () => {
    expect(file("cat.png", "image/png", true)).toEqual(page);
    expect(file("cat.JPG", "image/jpeg", true, true)).toEqual(page);
    expect(file("clip.webm", "video/webm", true, true)).toEqual(page);
    expect(file("song.ogg", "audio/ogg", true, true)).toEqual(page);
    expect(file("paper.pdf", "application/pdf", true, true)).toEqual(page);
    expect(file("notes.txt", "text/plain", true)).toEqual(page);
    expect(file("data.json", "application/json", true)).toEqual(page);
    expect(file("notes.txt", "text/plain; charset=utf-8", true)).toEqual(page);
  });

  test("an SVG is drawn as an image, as Firefox's own open shows it in a tab", () => {
    expect(file("logo.svg", "image/svg+xml", true)).toEqual(page);
    // Linux's MIME database types .svgz as compressed, which a file: load does not unpack.
    expect(file("logo.svgz", "image/svg+xml-compressed", false, true).kind).toBe("refuse");
  });

  test("HTML, XHTML and XML show as source, so a downloaded page's scripts never run", () => {
    expect(file("page.html", "text/html", true)).toEqual(source);
    expect(file("page.htm", "text/html", true)).toEqual(source);
    expect(file("page.xhtml", "application/xhtml+xml", true)).toEqual(source);
    expect(file("feed.xml", "text/xml", true)).toEqual(source);
    expect(file("feed.xml", "application/xml", true)).toEqual(source);
    expect(file("feed.rss", "application/rss+xml", true)).toEqual(source);
    expect(file("app.xul", "application/vnd.mozilla.xul+xml", true)).toEqual(source);
    // The name counts as much as the type: a type the system maps oddly still shows as source.
    expect(file("page.html", "text/plain", true)).toEqual(source);
    expect(file("page.HTML", "", false)).toEqual(source);
    expect(file("page.shtml", "application/octet-stream", false)).toEqual(source);
    // Upper case and parameters change nothing.
    expect(file("page", "TEXT/HTML; charset=utf-8", true)).toEqual(source);
  });

  test("text the browser cannot show as a page shows as source", () => {
    expect(file("README.md", "text/markdown")).toEqual(source);
    expect(file("README.md", "")).toEqual(source);
    expect(file("table.csv", "text/csv")).toEqual(source);
    expect(file("run.sh", "application/x-shellscript")).toEqual(source);
    expect(file("main.py", "text/x-python")).toEqual(source);
    expect(file("conf.toml", "application/toml")).toEqual(source);
    expect(file("conf.yaml", "application/yaml")).toEqual(source);
    expect(file("app.js", "text/javascript", true)).toEqual(source);
    expect(file("style.css", "text/css", true)).toEqual(source);
    expect(file("data.json", "application/json", false)).toEqual(source);
    expect(file("changes.diff", "")).toEqual(source);
  });

  test("a binary file, or text with NUL bytes, is refused and o is named", () => {
    const refuse = (text: string) => ({ kind: "refuse", text });
    const cannot = refuse("the browser cannot show this file in a tab; o opens it");
    expect(file("setup.exe", "application/x-msdownload")).toEqual(cannot);
    expect(file("archive.zip", "application/zip", false, true)).toEqual(cannot);
    expect(file("photo.tiff", "image/tiff", false, true)).toEqual(cannot);
    expect(file("plain.bin", "application/octet-stream", false, true)).toEqual(cannot);
    expect(file("noext", "", false, false)).toEqual(cannot);
    expect(
      file(
        "doc.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        false,
        true,
      ),
    ).toEqual(cannot);
    // A type the browser shows but that is not a file to read (a multipart stream) is refused.
    expect(file("stream", "multipart/x-mixed-replace", true)).toEqual(cannot);
    // Text by its name or type, but with NUL bytes: not text.
    const binary = refuse("not a text file; o opens it");
    expect(file("notes.txt", "text/plain", true, true)).toEqual(binary);
    expect(file("README.md", "text/markdown", false, true)).toEqual(binary);
    expect(file("page.html", "text/html", true, true)).toEqual(binary);
  });
});
