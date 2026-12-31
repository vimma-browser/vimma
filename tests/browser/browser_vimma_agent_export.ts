/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-export.md, Delivery 1 (behaviours 1 to 5). In the chat window's normal
// mode `E` saves the open conversation and `e` the selected entry's task's final reply, each as
// a Markdown file in Firefox's download folder, without a dialog, never replacing a file, and
// listed as a finished download of the user's without the agent mark. Nothing is asked and
// `:mcp log` gains no row. `:agent export` and `:agent export reply` do the same. The model is
// the scripted server of head_vimma_agent_model.js.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global held, PROVIDER, script -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, vimmaStateOf, waitUntil, runCommandLine, shownNoticeText -- the harness and head.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(
  getRootDirectory(gTestPath) + "head_vimma_agent_model.js",
  this,
);

const { AgentChat } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentChat.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { HostServices } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/host-services.mjs",
);
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { Downloads } = ChromeUtils.importESModule("resource://gre/modules/Downloads.sys.mjs");
const { DownloadHistory } = ChromeUtils.importESModule(
  "resource://gre/modules/DownloadHistory.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
/** The reply's Markdown, which the file keeps as the model wrote it. */
const REPLY = [
  "| shop | price |",
  "|---|---|",
  "| A | 1.20 |",
  "",
  "```js",
  "const x = 1;",
  "```",
  "",
  "[a link](https://shop.example/oat)",
].join("\n");
const saveDir = PathUtils.join(PathUtils.tempDir, "vimma-agent-export-test");

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

const $ = (id: string) => document.getElementById(id);
const isOpen = () => !!$("vimma-agent-chat") && !found($("vimma-agent-chat")).hidden;
const input = () => $("vimma-agent-chat-input") as HTMLTextAreaElement;
const hostState = () => found(VimmaHost._state(window));
const openId = () => hostState().openChat().conversation as number;

/** `:agent` from a page in normal mode; the window opens with its input focused. */
async function openChat() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  await runCommandLine("agent");
  await waitUntil(isOpen, "the chat window opened");
  await waitUntil(() => document.activeElement === input(), "its input has focus");
}

/** Sends `text` with Enter and waits for its task to end. */
async function runTask(text: string) {
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => {
    const c = AgentChat.get(openId());
    return !c.running && c.last !== null;
  }, "the task ended");
  return AgentChat.done(openId());
}

/** The files in the download folder, by name. */
async function files() {
  return (await IOUtils.getChildren(saveDir)).map((p) => PathUtils.filename(p)).sort();
}

/** The download list's entry for `name`. */
async function listed(name: string) {
  const list = await Downloads.getList(Downloads.ALL);
  return (await list.getAll()).find((d) => d.target.path === PathUtils.join(saveDir, name));
}

/**
 * A key in the window's normal mode, and every notice it gave, one per line: a save says what
 * it wrote in a notice of its own, and no second notice of the download list's may replace it.
 * Waits for a notice that `done` accepts, the save's own for a save.
 */
async function press(
  key: string,
  { shiftKey = false, done = (() => true) as (text: string) => boolean } = {},
) {
  const before = new Set(vimmaStateOf(window).notice.history);
  const given = () =>
    vimmaStateOf(window)
      .notice.history.filter((e: { text: string }) => !before.has(e))
      .map((e: { text: string }) => e.text);
  EventUtils.synthesizeKey(key, { shiftKey });
  await waitUntil(() => given().some(done), `${key} says what it did`);
  return given().join("\n");
}

const saved = (text: string) => text.startsWith("saved ");

async function clean() {
  const list = await Downloads.getList(Downloads.ALL);
  for (const d of await list.getAll()) await list.remove(d);
  // Each export is in history too, which would outlast this file in later tests' lists.
  await PlacesUtils.history.clear();
  await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(saveDir);
}

async function tidy() {
  hostState().openChat().close();
  if (input()) input().value = "";
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  await clean();
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.mcp.askTimeoutMs", 20000],
      ["browser.download.dir", saveDir],
      ["browser.download.folderList", 2],
    ],
  });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  const saved = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  await clean();
  registerCleanupFunction(async () => {
    McpHost.configureAgent(saved);
    await clean();
    await IOUtils.remove(saveDir, { recursive: true, ignoreAbsent: true });
  });
});

addTidyTask(async function test_E_and_e_save_markdown_files_listed_as_the_users_own() {
  await openChat();
  const result = await runTask(script([{ reply: REPLY }]));
  Assert.equal(result.outcome, "done", "the task ran to its reply");
  const c = AgentChat.get(openId());
  const logRows = AgentGate.log.length;
  EventUtils.synthesizeKey("KEY_Escape");

  const day = new Date();
  const date = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(
    day.getDate(),
  ).padStart(2, "0")}`;
  const saidE = await press("E", { shiftKey: true, done: saved });
  const [convName] = await files();
  Assert.ok(
    convName?.endsWith(`-${date}.md`),
    `the file is named for the title and date: ${convName}`,
  );
  Assert.equal(saidE, `saved "${convName}" to ${saveDir}`, "the notice gives the name and folder");
  const conv = await IOUtils.readUTF8(PathUtils.join(saveDir, found(convName)));
  Assert.ok(
    conv.startsWith(`# ${c.title}\n\nscripted · `),
    "a heading with the title, then the model",
  );
  Assert.ok(conv.includes(`## You\n\n${script([{ reply: REPLY }])}\n`), "the message under ## You");
  Assert.ok(conv.includes(`## Agent\n\n${REPLY}\n`), "the reply under ## Agent, as written");
  Assert.ok(/\n- task done · 0 steps · /.test(conv), "the task's summary as a list");

  const download = found(await listed(found(convName)));
  Assert.ok(download.succeeded, "listed as a finished download");
  Assert.ok(!HostServices.isAgentDownload(download), "without the agent mark");
  const stat = await IOUtils.stat(PathUtils.join(saveDir, found(convName)));
  Assert.equal(stat.permissions & 0o777, 0o600, "readable by the user alone");

  const saidReply = await press("e", { done: saved });
  const replyName = `${convName?.replace(`-${date}.md`, "")}-reply-${date}.md`;
  Assert.deepEqual(await files(), [convName, replyName].sort(), "e wrote the reply's file");
  Assert.equal(saidReply, `saved "${replyName}" to ${saveDir}`, "and said so");
  Assert.equal(
    await IOUtils.readUTF8(PathUtils.join(saveDir, replyName)),
    `${REPLY}\n`,
    "the reply alone",
  );
  Assert.ok(await listed(replyName), "listed too");

  await press("E", { shiftKey: true });
  const again = found(convName).replace(".md", " (1).md");
  Assert.ok((await files()).includes(again), "a second export gets a new name");
  Assert.equal(
    await IOUtils.readUTF8(PathUtils.join(saveDir, found(convName))),
    conv,
    "and the first file is not replaced",
  );

  Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
  Assert.equal(AgentGate.log.length, logRows, ":mcp log gained no row");
  // gg selects the first entry; the next conversation must not inherit that selection, or its
  // e would save the task at that index of another conversation (the next test).
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
});

addTidyTask(async function test_commands_and_nothing_to_export() {
  await openChat();
  EventUtils.synthesizeKey("KEY_Escape");
  await focusContent(gBrowser.selectedBrowser);
  await runCommandLine("agent export");
  await waitUntil(() => shownNoticeText() === "nothing to export", ":agent export with no message");
  await runCommandLine("agent export reply");
  await waitUntil(
    () => shownNoticeText() === "nothing to export" && true,
    "and :agent export reply",
  );

  await runCommandLine("agent");
  await waitUntil(() => document.activeElement === input(), "the window's input has focus");
  await runTask(script([{ reply: "First." }]));
  // A task that waits: it runs while the exports are made, and is left out.
  EventUtils.sendString(script([{ hold: true }, { reply: "Second." }]));
  EventUtils.synthesizeKey("KEY_Enter");
  // Its message is in the transcript once its key was read and the task started.
  await waitUntil(
    () =>
      AgentChat.transcript(openId()).entries.some(
        (e) => e.kind === "user" && e.text.includes('"hold"'),
      ),
    "the second task runs",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.equal(await press("e"), "this task has no reply", "e on the running task's entry");
  await focusContent(gBrowser.selectedBrowser);
  await runCommandLine("agent export");
  await waitUntil(
    () => shownNoticeText().startsWith("saved "),
    ":agent export saves the conversation",
  );
  const [name] = await files();
  const text = await IOUtils.readUTF8(PathUtils.join(saveDir, found(name)));
  Assert.ok(text.includes("First."), "with the task that ended");
  Assert.ok(!text.includes("Second."), "without the running one");
  Assert.ok(!text.includes('"hold"'), "nor its message");
  await runCommandLine("agent export reply");
  await waitUntil(
    () => shownNoticeText() === "this task has no reply",
    ":agent export reply, the last entry's task",
  );
});

// A restart keeps no finished download in the session's list (DownloadIntegration.sys.mjs,
// shouldPersistDownload): the downloads picker then lists it from history, as it lists a page's.
addTidyTask(async function test_an_export_stays_listed_after_a_restart() {
  await openChat();
  await runTask(script([{ reply: "Kept." }]));
  EventUtils.synthesizeKey("KEY_Escape");
  await press("E", { shiftKey: true });
  const [name] = await files();
  const path = PathUtils.join(saveDir, found(name));
  const list = await Downloads.getList(Downloads.PUBLIC);
  await list.remove(found(await listed(found(name))));
  const history = await DownloadHistory.getList({
    type: Downloads.PUBLIC,
    maxHistoryResults: 100,
  });
  // The history list has the entry once its visit is stored (addDownloadToHistory), and calls it
  // finished only once its state is stored after that (updateMetaData). The first notice the key
  // gives may come between the two, so the test waits for the state a restart would find.
  let kept: DownloadListEntry | undefined;
  await waitUntil(async () => {
    kept = (await history.getAll()).find((d) => d.target.path === path);
    return !!kept?.succeeded;
  }, "the export is in the list that a restart leaves, as a finished download");
  Assert.ok(kept && !HostServices.isAgentDownload(kept), "of the user's, without the agent mark");
});

addTidyTask(async function test_a_failed_write_says_so_and_leaves_no_file() {
  await openChat();
  await runTask(script([{ reply: "Kept." }]));
  EventUtils.synthesizeKey("KEY_Escape");
  // A folder Vimma cannot write to: the export fails at its first name and tries no other.
  await IOUtils.setPermissions(saveDir, 0o500);
  try {
    const said = await press("E", { shiftKey: true });
    Assert.ok(said.startsWith("the export failed: "), `the notice says it failed: ${said}`);
    Assert.deepEqual(await files(), [], "and nothing was written");
    Assert.deepEqual(
      (await (await Downloads.getList(Downloads.ALL)).getAll()).map((d) => d.target.path),
      [],
      "or listed",
    );
  } finally {
    await IOUtils.setPermissions(saveDir, 0o700);
  }
});
