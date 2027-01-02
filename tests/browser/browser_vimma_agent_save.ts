/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-export.md, Delivery 2 (`vimma_save`), behaviours 6 to 12, decisions 5 to
// 9, 13 and 17; docs/security/12-agents-mcp.md M75. Vimma's own agent saves one file of its
// content: under its conversation's grant without a question (agent-one-question row 25), and
// without the grant asked each time with y and n only, showing the name, type, size and rows;
// `:mcp request` shows the text whole. The grant or a yes writes it to the agent
// download folder with mode 0600, never replacing a file, through M13's byte checks and ClamAV,
// and lists it in the downloads with the agent mark; a no writes nothing. An MCP client has no
// such command.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global requests, PROVIDER, script -- from head_vimma_agent_model.js */
/* global focusContent, waitUntil, runCommandLine, shownNoticeText, question -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);
requestLongerTimeout(2);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentDownloads } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/AgentDownloads.sys.mjs",
);
const { builtinHello, forgetAgentConnection, runAgentCommand } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/agent-commands.mjs",
);
const { McpHost, MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { DownloadHistory } = ChromeUtils.importESModule(
  "resource://gre/modules/DownloadHistory.sys.mjs",
);
const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);

const ARMING = "security.dialog_enable_delay";

let quarantine = "";
let clamDir = "";
let nextConn = 0;

function configure(extra: Partial<McpConfig> = {}) {
  McpHost.configure({
    workspace: "agent",
    askTimeout: 50,
    grantMinutes: 0,
    grantMaxMinutes: 480,
    maxReadChars: 200000,
    notify: false,
    downloadDir: quarantine,
    downloadMaxMb: 200,
    clamavMaxAgeDays: 7,
    openPerMinute: 15,
    loadPerMinute: 60,
    saveMaxChars: 500000,
    ...extra,
  });
}

/**
 * A fake `clamscan`, as browser_vimma_mcp_downloads.ts makes it: `clean` exits 0, `infected` 1
 * with a signature, `error` 2; `missing` leaves none.
 */
async function fakeClam(mode: "clean" | "infected" | "error" | "missing") {
  const script = PathUtils.join(clamDir, "clamscan");
  if (mode === "missing") {
    await IOUtils.remove(script, { ignoreAbsent: true });
    AgentDownloads._clamForTests = { paths: [script], trusted: true };
    return;
  }
  const out = {
    clean: 'echo "$f: OK"; exit 0',
    infected: 'echo "$f: Vimma-Test-Signature FOUND"; exit 1',
    error: 'echo "cannot open" >&2; exit 2',
  }[mode];
  await IOUtils.writeUTF8(
    script,
    [
      "#!/bin/sh",
      `for a; do [ "$a" = --version ] && { echo "ClamAV 1.5.4/28156/$(date '+%a %b %e %H:%M:%S %Y')"; exit 0; }; done`,
      'for f; do :; done; echo "$f" >> "$(dirname "$0")/scanned"',
      out,
      "",
    ].join("\n"),
  );
  await IOUtils.setPermissions(script, 0o755);
  AgentDownloads._clamForTests = { paths: [script], trusted: true };
}

add_task(async function setup() {
  // In home: the folder is never in /tmp, /var/tmp or /dev/shm (M12).
  quarantine = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-save",
  );
  clamDir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-save-clam");
  await SpecialPowers.pushPrefEnv({ set: [[ARMING, 0]] });
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  configure();
  await fakeClam("missing");
  registerCleanupFunction(async () => {
    AgentDownloads._clamForTests = null;
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    McpHost.configure(null);
    AgentGate.revoke();
    await VimmaControl.settled();
    const list = await Downloads.getList(Downloads.ALL);
    for (const d of await list.getAll()) await list.remove(d);
    // Each save is in history too, which would outlast this file in later tests' lists.
    await PlacesUtils.history.clear();
    for (const dir of [quarantine, clamDir]) {
      await IOUtils.remove(dir, { recursive: true, ignoreAbsent: true });
    }
  });
});

/**
 * A built-in conversation's connection, torn down after `task`: without a grant (a task sent with
 * ctrl+Enter, B18), where a save is asked, or with `granted` its grant (the task sent with Enter).
 */
async function withConversation(
  task: (conn: string, state: object) => Promise<void>,
  { granted = false } = {},
) {
  const conn = `builtin:save-test-${++nextConn}`;
  const state: Parameters<typeof builtinHello>[1] = {};
  builtinHello(conn, state, { client: "built-in · Weekly groceries" });
  if (granted) AgentGate.grantConnection(conn);
  try {
    await task(conn, state);
  } finally {
    AgentGate.disconnect(conn);
    forgetAgentConnection(conn);
  }
}

const textOf = (q: AskedQuestion) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

/** The files in the folder, by name, hidden ones too. */
async function filesIn() {
  return (await IOUtils.getChildren(quarantine)).map((p) => PathUtils.filename(p)).sort();
}

async function emptyFolder() {
  for (const p of await IOUtils.getChildren(quarantine)) await IOUtils.remove(p);
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) await list.remove(d);
}

/**
 * Starts a save on `conn` and returns its outcome once settled: the result, or the error.
 */
function save(conn: string, state: object, args: Record<string, unknown>) {
  return runAgentCommand(conn, state, "agent-save", args).then(
    (result) => ({ result, error: null }),
    (error: { code: string; reason?: string; message: string }) => ({
      result: null,
      error,
    }),
  );
}

add_task(async function a_save_under_the_conversations_grant_asks_nothing() {
  await emptyFolder();
  await withConversation(
    async (conn, state) => {
      const notices: string[] = [];
      const heard = (e?: { kind?: string; text?: string }) => {
        if (e?.kind === "notice" && e.text) notices.push(e.text);
      };
      AgentGate.addListener(heard);
      registerCleanupFunction(() => AgentGate.removeListener(heard));
      const { result, error } = await save(conn, state, {
        name: "prices.csv",
        content: [{ item: "oat drink", price: 1.39 }],
      });
      Assert.equal(error, null, "the save ran");
      Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
      Assert.equal((result as { saved?: string })?.saved, "prices.csv", "the result names it");
      const path = PathUtils.join(quarantine, "prices.csv");
      Assert.equal(
        await IOUtils.readUTF8(path),
        '"item","price"\r\n"oat drink",1.39\r\n',
        "Vimma wrote the CSV",
      );
      Assert.equal((await IOUtils.stat(path)).permissions & 0o777, 0o600, "mode 0600");
      Assert.deepEqual(await filesIn(), ["prices.csv"], "no part file is left");
      const listed = (await (await Downloads.getList(Downloads.PUBLIC)).getAll()).find(
        (d) => d.target.path === path,
      );
      Assert.ok(listed && AgentDownloads.isAgentDownload(listed), "listed with the agent mark");
      const row = AgentGate.log.find((e) => e.tool === "vimma_save");
      Assert.equal(row?.outcome, "grant", "its :mcp log row says it ran under the grant");
      Assert.equal(row?.detail, '"prices.csv" text/csv 34 B, 1 row', "with name, type and size");
      Assert.ok(!JSON.stringify(AgentGate.log).includes("oat drink"), "and never the text");
      AgentGate.removeListener(heard);
      Assert.ok(!notices.join(" ").includes("oat drink"), "no notice holds the text");
      // A second save of the name is not asked either, and never replaces the first.
      const again = await save(conn, state, {
        name: "prices.csv",
        content: [{ item: "rye bread", price: 2.1 }],
      });
      Assert.equal((again.result as { saved?: string })?.saved, "prices (1).csv");
      Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
    },
    { granted: true },
  );
});

add_task(async function the_question_without_a_grant_then_yes_writes_0600_and_lists_it() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    const rows = [
      { item: "oat drink", price: 1.39 },
      { item: '=HYPERLINK("http://evil.example")', price: -5 },
    ];
    const notices: string[] = [];
    const heard = (e?: { kind?: string; text?: string }) => {
      if (e?.kind === "notice" && e.text) notices.push(e.text);
    };
    AgentGate.addListener(heard);
    registerCleanupFunction(() => AgentGate.removeListener(heard));
    const pending = save(conn, state, { name: "prices.csv", content: rows });
    const q = await question();
    Assert.equal(q.tool, "vimma_save", "a save asks without the conversation's grant");
    Assert.equal(
      textOf(q),
      '▲ built-in ("Weekly groceries") wants to save a file: "prices.csv" text/csv (.csv) ' +
        `77 B, 2 rows, to ${q.what.dir}`,
      "the question shows the name, type, size, rows and folder",
    );
    Assert.ok(!textOf(q).includes("oat drink"), "and never the text");
    Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: null }), null);
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "a is no answer: only y saves");
    AgentGate.answer(q.id, { kind: "once" });
    const { result, error } = await pending;
    Assert.equal(error, null, "the save ran");
    Assert.deepEqual(
      result,
      { saved: "prices.csv", rows: 2, lines: 3, bytes: 77, dir: String(q.what.dir) },
      "the result names the file, its rows, lines, bytes and folder",
    );
    const path = PathUtils.join(quarantine, "prices.csv");
    Assert.equal(
      await IOUtils.readUTF8(path),
      '"item","price"\r\n"oat drink",1.39\r\n"\'=HYPERLINK(""http://evil.example"")",-5\r\n',
      "Vimma wrote the CSV, the formula cell neutralised, the number as a number",
    );
    Assert.equal((await IOUtils.stat(path)).permissions & 0o777, 0o600, "mode 0600");
    Assert.deepEqual(await filesIn(), ["prices.csv"], "no part file is left");
    const list = await Downloads.getList(Downloads.PUBLIC);
    const listed = (await list.getAll()).find((d) => d.target.path === path);
    Assert.ok(listed?.succeeded, "it is listed as a finished download");
    Assert.ok(listed && AgentDownloads.isAgentDownload(listed), "with the agent mark");
    const row = AgentGate.log.find((e) => e.tool === "vimma_save");
    Assert.equal(row?.outcome, "checkpoint-yes", "a :mcp log row");
    Assert.equal(row?.detail, '"prices.csv" text/csv 77 B, 2 rows', "with name, type and size");
    Assert.ok(!JSON.stringify(AgentGate.log).includes("oat drink"), "and never the text");
    AgentGate.removeListener(heard);
    Assert.ok(
      notices.some((t) => t.startsWith('saved "prices.csv" to ')),
      `the notice a download's has: ${notices.join(" | ")}`,
    );
    Assert.ok(!notices.join(" ").includes("oat drink"), "no notice holds the text");
  });

  add_task(async function a_folder_changed_while_the_question_waits_writes_nothing() {
    await emptyFolder();
    const other = await IOUtils.createUniqueDirectory(
      Services.dirsvc.get("Home", Ci.nsIFile).path,
      "vimma-test-save-other",
    );
    try {
      await withConversation(async (conn, state) => {
        const pending = save(conn, state, { name: "a.txt", content: "x" });
        const q = await question();
        configure({ downloadDir: other });
        AgentGate.answer(q.id, { kind: "once" });
        const { error } = await pending;
        Assert.equal(error?.code, "failed", "refused after the yes");
        Assert.ok(error?.message.includes("download_dir changed"), `${error?.message}`);
        Assert.deepEqual(await filesIn(), [], "nothing in the folder asked about");
        Assert.deepEqual(await IOUtils.getChildren(other), [], "nor in the new one");
      });
    } finally {
      configure();
      await IOUtils.remove(other, { recursive: true });
    }
  });
});

// A restart keeps no finished download in the session's list (DownloadIntegration.sys.mjs,
// shouldPersistDownload): the downloads picker then lists it from history, as it lists a page's.
add_task(async function a_save_stays_listed_with_the_agent_mark_after_a_restart() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    const pending = save(conn, state, { name: "kept.json", content: { kept: true } });
    AgentGate.answer((await question()).id, { kind: "once" });
    Assert.equal((await pending).error, null, "the save ran");
  });
  const path = PathUtils.join(quarantine, "kept.json");
  const list = await Downloads.getList(Downloads.PUBLIC);
  const listed = (await list.getAll()).find((d) => d.target.path === path);
  if (!listed) throw new Error("the save is not listed in this session");
  await list.remove(listed);
  const history = await DownloadHistory.getList({
    type: Downloads.PUBLIC,
    maxHistoryResults: 100,
  });
  let kept: DownloadListEntry | undefined;
  await waitUntil(async () => {
    kept = (await history.getAll()).find((d) => d.target.path === path);
    return !!kept;
  }, "the save is in the list that a restart leaves");
  if (!kept) throw new Error("unreachable: the wait found it");
  Assert.ok(kept.succeeded, "as a finished download");
  Assert.ok(AgentDownloads.isAgentDownload(kept), "with the agent mark");
  Assert.ok(
    /^urn:uuid:[0-9a-f-]{36}$/.test(kept.source.url),
    `its source is an inert urn:uuid, not the file's address: ${kept.source.url}`,
  );
  // What a real restart reads back: the page's annotations, not this session's cache.
  const page = await PlacesUtils.history.fetch(kept.source.url, { includeAnnotations: true });
  Assert.equal(
    page?.annotations.get("downloads/destinationFileURI"),
    PathUtils.toFileURI(path),
    "history keeps the file's path",
  );
  Assert.equal(
    JSON.parse(page?.annotations.get("downloads/metaData") ?? "{}").state,
    1,
    "and its finished state",
  );
  // Firefox's Library and panel open a history entry through a Download made for it
  // (DownloadsCommon.openDownload, from the entry's own fields), which the agent downloads'
  // launchDownload refuses.
  const rebuilt = await Downloads.createDownload({
    source: kept.source.url,
    target: path,
    succeeded: true,
  });
  await Assert.rejects(
    (rebuilt as unknown as { launch(): Promise<void> }).launch(),
    /never opened/,
    "it is never opened",
  );
  // The mark must not depend on the folder alone: [mcp] download_dir may change later.
  const other = await IOUtils.createUniqueDirectory(
    Services.dirsvc.get("Home", Ci.nsIFile).path,
    "vimma-test-save-moved",
  );
  try {
    configure({ downloadDir: other });
    Assert.ok(AgentDownloads.isAgentDownload(kept), "with the mark after the folder changed too");
  } finally {
    configure();
    await IOUtils.remove(other, { recursive: true, ignoreAbsent: true });
  }
  await PlacesUtils.history.clear();
});

add_task(async function a_no_writes_nothing() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    const pending = save(conn, state, { name: "notes.md", content: "# notes\n" });
    AgentGate.answer((await question()).id, { kind: "deny" });
    const { error } = await pending;
    Assert.equal(error?.code, "denied", "a no is a denial");
    Assert.deepEqual(await filesIn(), [], "nothing is written");
    // builtin-agent Behaviour 31: the notice names the program, the title apart, as the question.
    await waitUntil(
      () => shownNoticeText() === 'stopped a save of "notes.md" by built-in ("Weekly groceries")',
      `the notice names the conversation as its question does: ${shownNoticeText()}`,
    );
  });
});

add_task(async function a_name_in_use_is_never_replaced() {
  await emptyFolder();
  const mine = PathUtils.join(quarantine, "notes.md");
  await IOUtils.writeUTF8(mine, "the user's own notes\n");
  await withConversation(async (conn, state) => {
    const pending = save(conn, state, { name: "notes.md", content: "agent's\n" });
    const q = await question();
    Assert.ok(textOf(q).includes('"notes (1).md"'), "the question names the name Vimma will use");
    AgentGate.answer(q.id, { kind: "once" });
    const { result } = await pending;
    Assert.equal(result?.saved, "notes (1).md", "a new name");
    Assert.equal(await IOUtils.readUTF8(mine), "the user's own notes\n", "the file is untouched");
    Assert.equal(await IOUtils.readUTF8(PathUtils.join(quarantine, "notes (1).md")), "agent's\n");
  });
});

// The review of Delivery 2: a dangling link at the name is a name in use, never followed or
// replaced (the write is an exclusive create, which a link at the name fails).
add_task(async function a_dangling_link_at_the_name_is_never_followed() {
  await emptyFolder();
  const outside = PathUtils.join(PathUtils.tempDir, `vimma-save-target-${Date.now()}.md`);
  const link = PathUtils.join(quarantine, "link.md");
  // IOUtils makes no links: a symlink by its own system call is a shell's job here.
  const ln = Cc["@mozilla.org/file/local;1"].createInstance(Ci.nsIFile);
  ln.initWithPath("/bin/ln");
  const proc = Cc["@mozilla.org/process/util;1"].createInstance(Ci.nsIProcess);
  proc.init(ln);
  proc.run(true, ["-s", outside, link], 3);
  Assert.ok(!(await IOUtils.exists(link)), "the link dangles");
  await withConversation(async (conn, state) => {
    const pending = save(conn, state, { name: "link.md", content: "agent's\n" });
    AgentGate.answer((await question()).id, { kind: "once" });
    const { result, error } = await pending;
    Assert.equal(error, null, "saved");
    Assert.equal(result?.saved, "link (1).md", "under another name");
    Assert.ok(!(await IOUtils.exists(outside)), "nothing was written through the link");
  });
  await IOUtils.remove(link);
});

add_task(async function a_hash_bang_first_line_is_refused_and_leaves_no_file() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    const pending = save(conn, state, { name: "run.txt", content: "#!/bin/sh\nrm -rf ~\n" });
    AgentGate.answer((await question()).id, { kind: "once" });
    const { error } = await pending;
    Assert.equal(error?.code, "failed", "refused after the yes");
    Assert.ok(error?.message.includes("#!"), `it says why: ${error?.message}`);
    Assert.deepEqual(await filesIn(), [], "no file, no part file");
  });
});

add_task(async function refused_before_anything_is_asked() {
  await emptyFolder();
  configure({ saveMaxChars: 1000 });
  try {
    await withConversation(async (conn, state) => {
      const cases: { args: Record<string, unknown>; words: string }[] = [
        { args: { name: "big.txt", content: "x".repeat(1001) }, words: "save_max_chars" },
        // The validator's own words for a name are the built-in agent's (AgentChat checks the
        // request as the socket does); runAgentCommand alone says the arguments are invalid.
        { args: { name: "page.html", content: "<script>" }, words: "invalid arguments" },
        { args: { name: "a.tsv", content: [["a\tb"]] }, words: "use .csv" },
        { args: { name: "a.xml", content: "<!DOCTYPE r><r/>" }, words: "<!DOCTYPE" },
        { args: { name: "../x.txt", content: "x" }, words: "invalid arguments" },
      ];
      for (const { args, words } of cases) {
        const out = await save(conn, state, args);
        Assert.equal(
          out.error?.code,
          "invalid-args",
          `${JSON.stringify(args).slice(0, 40)} is refused`,
        );
        Assert.ok(String(out.error?.message).includes(words), `${out.error?.message}`);
        Assert.equal(AgentGate.waiting.length, 0, "before anything is asked");
      }
    });
  } finally {
    configure();
  }
  Assert.deepEqual(await filesIn(), [], "nothing is written");
});

add_task(async function saves_over_the_rate_are_busy_before_anything_is_asked() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    // Two noes and three yeses (three noes in a row would mute the connection, M3).
    for (let i = 0; i < 5; i++) {
      const pending = save(conn, state, { name: `n${i}.txt`, content: "x" });
      AgentGate.answer((await question()).id, { kind: i % 2 ? "deny" : "once" });
      await pending;
    }
    const sixth = await save(conn, state, { name: "n5.txt", content: "x" });
    Assert.equal(sixth.error?.reason, "busy", "a sixth save in a minute is busy, noes counted");
    Assert.equal(AgentGate.waiting.length, 0, "and asks nothing");
  });
});

add_task(async function clamav_verdicts_as_a_downloads() {
  await emptyFolder();
  await withConversation(async (conn, state) => {
    await fakeClam("infected");
    let pending = save(conn, state, { name: "a.txt", content: "x" });
    AgentGate.answer((await question()).id, { kind: "once" });
    let out = await pending;
    Assert.ok(out.error?.message.includes("ClamAV found"), "an infected file is refused");
    Assert.deepEqual(await filesIn(), [], "and deleted");

    // agent-one-question row 16: a file ClamAV could not scan is kept without a question, and
    // the notice says so.
    await fakeClam("error");
    const notices: string[] = [];
    const heard = (e?: { kind?: string; text?: string }) => {
      if (e?.kind === "notice" && e.text) notices.push(e.text);
    };
    AgentGate.addListener(heard);
    registerCleanupFunction(() => AgentGate.removeListener(heard));
    pending = save(conn, state, { name: "b.txt", content: "x" });
    AgentGate.answer((await question()).id, { kind: "once" });
    out = await pending;
    AgentGate.removeListener(heard);
    Assert.equal(out.result?.saved, "b.txt", "kept, though not scanned");
    Assert.equal(AgentGate.waiting.length, 0, "nothing more was asked");
    Assert.ok(
      notices.some((t) => t === `saved "b.txt" to ${out.result?.dir}, not scanned (ClamAV failed)`),
      `the notice says it was not scanned: ${notices.join(" | ")}`,
    );
    await IOUtils.remove(PathUtils.join(quarantine, "b.txt"));

    await fakeClam("clean");
    pending = save(conn, state, { name: "c.txt", content: "x" });
    AgentGate.answer((await question()).id, { kind: "once" });
    out = await pending;
    Assert.equal(out.result?.saved, "c.txt", "a clean file is saved");
    const scanned = await IOUtils.readUTF8(PathUtils.join(clamDir, "scanned"));
    Assert.ok(scanned.includes(".part"), "scanned before it got its name");
  });
  await fakeClam("missing");
});

add_task(async function mcp_request_shows_the_text_whole_while_the_question_waits() {
  await emptyFolder();
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  registerCleanupFunction(() => {
    if (!tab.closing && tab.parentNode) BrowserTestUtils.removeTab(tab);
  });
  await withConversation(async (conn, state) => {
    const text = `# Weekly groceries\n\n${"- oat drink 1.39\n".repeat(60)}`;
    const pending = save(conn, state, { name: "list.md", content: text });
    const q = await question();
    await focusContent(tab.linkedBrowser);
    EventUtils.synthesizeKey(":", { shiftKey: true });
    EventUtils.sendString("mcp request");
    EventUtils.synthesizeKey("KEY_Enter");
    const view = () => document.getElementById("vimma-request-view");
    await waitUntil(() => view() && !view()?.hidden, ":mcp request opens");
    Assert.equal(
      view()?.querySelector(".vimma-request-view-body")?.textContent,
      text,
      "the file's text, whole",
    );
    Assert.equal(AgentGate.waiting[0]?.id, q.id, "the question still waits");
    EventUtils.synthesizeKey("q");
    await waitUntil(() => view()?.hidden, "q closes it");
    AgentGate.answer(q.id, { kind: "deny" });
    await pending;
  });
});

// Issue #1815: while `:mcp request` is open, a notice sits above it, as above the command line and
// the question line, never over the end of the text a yes acts on or the keys row under it.
add_task(async function a_notice_sits_above_the_mcp_request_view() {
  await emptyFolder();
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const host = VimmaHost._state(window) as NonNullable<ReturnType<typeof VimmaHost._state>>;
  const toast = () => document.getElementById("vimma-notice") as HTMLElement;
  const view = () => document.getElementById("vimma-request-view") as HTMLElement;
  const frames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const above = async (when: string) => {
    await frames();
    const panel = (view().querySelector(".vimma-cmdline-panel") as Element).getBoundingClientRect();
    Assert.greater(panel.height, 0, `${when}: the view shows`);
    Assert.ok(toast().matches(":popover-open"), `${when}: the notice shows`);
    Assert.lessOrEqual(toast().getBoundingClientRect().bottom, panel.top, `${when}: above it`);
  };
  try {
    await withConversation(async (conn, state) => {
      const text = `# Weekly groceries\n\n${"- oat drink 1.39\n".repeat(60)}`;
      const pending = save(conn, state, { name: "list.md", content: text });
      const q = await question();
      await focusContent(tab.linkedBrowser);
      EventUtils.synthesizeKey(":", { shiftKey: true });
      EventUtils.sendString("mcp request");
      EventUtils.synthesizeKey("KEY_Enter");
      await waitUntil(() => view() && !view().hidden, ":mcp request opens");
      host.notice.show("a notice shown while the view is open", { ms: 60000 });
      await above("notice during the view");
      EventUtils.synthesizeKey("q");
      await waitUntil(() => view().hidden, "q closes it");
      Assert.ok(
        !document.documentElement.hasAttribute("vimma-request-view-open"),
        "closed, the view no longer moves the notice",
      );
      AgentGate.answer(q.id, { kind: "deny" });
      await pending;
    });
  } finally {
    host.notice.hide();
    BrowserTestUtils.removeTab(tab);
  }
});

add_task(async function an_mcp_client_has_no_agent_save() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(VimmaControl.port as number);
  await c.handshake({ protocol: 2, role: "agent" });
  const refused = async (args: Record<string, unknown>) =>
    (await c.response(c.request("agent-save", args))).error;
  // Before the hello and with arguments the validator would refuse, the same answer as for a
  // command that does not exist: the client learns nothing of it.
  for (const args of [{ name: "a.txt", content: "x" }, { name: "../a.exe" }]) {
    Assert.deepEqual(
      await refused(args),
      { code: "unknown-command", message: "unknown command agent-save" },
      `before hello: ${JSON.stringify(args)}`,
    );
  }
  await c.call("agent-hello", { client: { name: "built-in" } });
  for (const args of [{ name: "a.txt", content: "x" }, { name: "../a.exe" }, {}]) {
    Assert.deepEqual(
      await refused(args),
      { code: "unknown-command", message: "unknown command agent-save" },
      `after hello: ${JSON.stringify(args)}`,
    );
  }
  Assert.equal(AgentGate.waiting.length, 0, "and nothing is asked");
  c.close();
});

// The chat window's prompt slot takes every key while the window has focus, so there `:` opens
// `:mcp request` itself; `q` closes it and the question is back, still waiting. The task is sent
// with ctrl+Enter, without the grant, so that the save asks.
add_task(async function in_the_chat_window_colon_shows_the_text_and_y_saves_it() {
  await emptyFolder();
  const saved = McpHost.agentConfig;
  McpHost.configureAgent({
    ...AGENT_DEFAULTS,
    default: "scripted",
    localOnly: false,
    keepDays: null,
    keepResults: null,
    providers: [PROVIDER],
  });
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, "about:blank");
  const state = VimmaHost._state(window) as HostState;
  try {
    await runCommandLine("agent");
    const input = () => document.getElementById("vimma-agent-chat-input");
    await waitUntil(() => document.activeElement === input(), "the chat window has focus");
    const text = "# Weekly groceries\n\n- oat drink 1.39\n";
    EventUtils.sendString(
      script([{ call: "vimma_save", args: { name: "list.md", content: text } }, { reply: "ok" }]),
    );
    // ctrl+Enter sends the task without the grant, under which the save would not ask.
    EventUtils.synthesizeKey("KEY_Enter", { ctrlKey: true });
    const slot = () => document.getElementById("vimma-agent-chat-slot");
    await waitUntil(() => slot() && !slot()?.hidden, "the save asks in the prompt slot");
    Assert.ok(slot()?.textContent?.includes('wants to save a file: "list.md"'), "the question");
    // Past the arming delay, so a key would answer it if the slot took it as an answer.
    await new Promise((r) => setTimeout(r, 1200));
    const panel = slot()?.querySelector(".vimma-cmdline-panel") as HTMLElement;
    const hint = slot()?.querySelector(".vimma-agent-prompt-hint") as HTMLElement;
    Assert.ok(!hint.hidden, "armed: the hint shows");
    const words = slot()?.querySelector(".vimma-agent-prompt-text") as HTMLElement;
    // Issue #1788: every line of the question and its hint inside the slot's border, at the
    // window's width and in a window narrow enough that the hint must wrap.
    const chat = document.getElementById("vimma-agent-chat") as HTMLElement;
    for (const width of ["", "240px"]) {
      chat.style.width = width;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const box = panel.getBoundingClientRect();
      const left = box.left + panel.clientLeft;
      const inner = { left, right: left + panel.clientWidth };
      for (const part of [words, hint, ...words.children]) {
        for (const r of part.getClientRects()) {
          Assert.lessOrEqual(
            r.right,
            inner.right + 0.5,
            `${width || "default"}: "${part.textContent?.slice(0, 24)}" ends inside the border`,
          );
          Assert.greaterOrEqual(r.left, inner.left - 0.5, "and starts inside it");
        }
      }
    }
    chat.style.width = "";
    // Issue #1790: a notice that comes while the slot asks keeps to the right of the chat
    // window, also when the window takes most of the width, so it never covers the hint.
    const root = document.documentElement;
    root.style.setProperty("--vimma-agent-chat-width", "70vw");
    const notice = (VimmaHost._state(window) as NonNullable<ReturnType<typeof VimmaHost._state>>)
      .notice;
    notice.show(`claude-code opened ${"example.com/a-long-path/".repeat(8)} (grant)`, {
      ms: 60000,
    });
    try {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const toast = document.getElementById("vimma-notice") as HTMLElement;
      Assert.ok(toast.matches(":popover-open"), "the notice shows");
      Assert.greaterOrEqual(
        toast.getBoundingClientRect().left,
        chat.getBoundingClientRect().right,
        "to the right of the chat window, clear of the slot",
      );
    } finally {
      notice.hide();
      root.style.removeProperty("--vimma-agent-chat-width");
    }
    // Issue #1788: the slot takes every key, so the hint names `:`, not `:mcp request`.
    Assert.equal(hint.textContent, "y save it · n stop · : shows the text", "the slot's hint");
    // Issue #1789: the verb in the warning colour, as the glyph and every other checkpoint's.
    const partOf = (s: string) => [...words.children].find((c) => c.textContent === s) ?? words;
    const colour = (e: Element) => window.getComputedStyle(e).color;
    const verb = partOf("wants to save a file");
    Assert.notEqual(verb, words, "the verb is a part of its own");
    Assert.equal(colour(verb), colour(partOf("▲")), "the warning colour");
    Assert.notEqual(colour(verb), colour(words), "not the question's");
    EventUtils.synthesizeKey(":", { shiftKey: true });
    const view = () => document.getElementById("vimma-request-view");
    await waitUntil(() => view() && !view()?.hidden, "`:` opens the text");
    Assert.equal(view()?.querySelector(".vimma-request-view-body")?.textContent, text, "whole");
    Assert.equal(AgentGate.waiting.length, 1, "and answers nothing");
    EventUtils.synthesizeKey("j");
    EventUtils.synthesizeKey("q");
    await waitUntil(() => view()?.hidden, "q closes it");
    Assert.equal(AgentGate.waiting.length, 1, "the question still waits");
    Assert.ok(!slot()?.hidden, "in the slot");
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => IOUtils.exists(PathUtils.join(quarantine, "list.md")),
      "y saves the file",
    );
    await waitUntil(
      () =>
        requests.some((r) =>
          r.body?.messages.some(
            (m) =>
              m.role === "tool" &&
              String(m.content).startsWith("saved list.md (3 lines, 37 B) to "),
          ),
        ),
      "the model reads one line naming the file",
    );
  } finally {
    state.agentChat.close();
    AgentChat.stopAll();
    for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
    for (const c of AgentChat.list()) AgentChat.delete(c.id);
    AgentGate.revoke();
    McpHost.configureAgent(saved);
    BrowserTestUtils.removeTab(tab);
  }
});
