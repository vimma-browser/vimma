/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/builtin-agent.md, deliveries 4 and 6 (B1, B9, B13, B16, B19, B22, Behaviour
// 5-6, 10-17, 27-28, 35). The chat window in the side panel's slot: `:agent` and `ctrl+b i` open
// it with its input focused; the header says where data goes and where the agent works; Enter
// sends with the conversation's grant, ctrl+Enter asks every step, shift+Enter adds a line; the
// transcript shows the user's messages, the agent's replies as text under its label, and each
// question a step raised with its answer, one live line counting the other steps; a question of the open conversation waits in the prompt slot, which
// neither the input nor the model can answer; `:agent give` moves the selected tab to the agent
// workspace after y and makes it the conversation's; the status bar shows a running task's
// steps and tokens. The model is the scripted server of head_vimma_agent_model.js.

"use strict";

/* global tidyTask -- from head_vimma_control.js */
/* global requests, held, server, PORT, PROVIDER, script, openStep -- from head_vimma_agent_model.js */
/* global add_setup, focusContent, waitUntil, runCommandLine, shownNoticeText, shownPromptText -- the harness and head.js */
/* global InspectorUtils, goDoCommand -- the browser window's globals */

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
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { validateMessage } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/index.mjs",
);
const { OSKeyStoreTestUtils } = ChromeUtils.importESModule(
  "resource://testing-common/OSKeyStoreTestUtils.sys.mjs",
);
const { AgentKeys } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/agent/AgentKeys.sys.mjs",
);
const { AGENT_DEFAULTS } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/config.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { WindowWorkspaces } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WindowWorkspaces.sys.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const PAGE = `${DIR}file_vimma_agent_page.html`;
const ARMING = "security.dialog_enable_delay";

/**
 * `[agent]` as config.toml resolves it with only `over` set: AGENT_DEFAULTS' budgets, no default
 * provider, local_only off and no keep_days or keep_results (the product reads each of these
 * with `??`, so a config that leaves them out works the same).
 */
const agentConfig = (over: Partial<AgentConfig>): AgentConfig => ({
  ...AGENT_DEFAULTS,
  default: null,
  localOnly: false,
  keepDays: null,
  keepResults: null,
  providers: [],
  ...over,
});

/**
 * A value the test's own lookup found. It changes nothing at run time: a read through a missing
 * one throws, as it did before.
 */
function found<T>(value: T | null | undefined) {
  return value as T;
}

const $ = (id: string) => document.getElementById(id);
/** Whether the element with `id` is there and shown. */
const shown = (id: string) => {
  const el = $(id);
  return !!el && !el.hidden;
};
/** The chat window, once it has been made. */
const box = () => found($("vimma-agent-chat"));
const isOpen = () => shown("vimma-agent-chat");
const input = () => $("vimma-agent-chat-input") as HTMLTextAreaElement;
/** The prompt slot, once the window has been made. */
const slot = () => found($("vimma-agent-chat-slot"));
const slotOpen = () => shown("vimma-agent-chat-slot");
const header = () =>
  [...box().querySelectorAll(".vimma-agent-chat-head")].map((l) => l.textContent);
/** The transcript, once the window has been made. */
const log = () => found($("vimma-agent-chat-log"));
const logText = () => $("vimma-agent-chat-log")?.textContent ?? "";
const statusText = (id: string) =>
  $("vimma-statusbar")?.querySelector(`[data-segment="${id}"]`)?.textContent ?? "";
/** The window's state: VimmaHost has started this window. */
const hostState = () => found(VimmaHost._state(window));
/** The agent workspace's tabs: its own container's, and each conversation's (agent-chat-v2 V22). */
const agentTabs = () =>
  gBrowser.tabs.filter((t) => WorkspaceStore.isAgentContainer(t.userContextId) && !t.closing);

/** A page in normal mode, so `:` reaches Vimma. */
async function openPage(url = PAGE) {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, url);
  await focusContent(tab.linkedBrowser);
  await waitUntil(() => VimmaHost.status(window).mode === "normal", "the page is in normal mode");
  return tab;
}

/** `:agent` from a page; the window opens with its input focused. */
async function openChat() {
  await openPage();
  await runCommandLine("agent");
  await waitUntil(isOpen, "the chat window opened");
  await waitUntil(() => document.activeElement === input(), "its input has focus");
}

/** Types `text` into the input and sends it with `key` (Enter, or ctrl+Enter with `ask`). */
function send(text: string, { ask = false } = {}) {
  EventUtils.sendString(text);
  EventUtils.synthesizeKey("KEY_Enter", ask ? { ctrlKey: true } : {});
}

/**
 * The open conversation's task, once the window's send has started it and it has ended: the
 * send reads the provider's key first, so the task starts a moment after Enter.
 */
async function finished() {
  await waitUntil(() => {
    const c = AgentChat.get(openId());
    return !c.running && c.last !== null;
  }, "the task ended");
  return AgentChat.done(openId());
}

/** The open conversation's id. */
const openId = () => hostState().openChat().conversation as number;

let savedConfig: AgentConfig | null = null;

async function tidy() {
  const chat = hostState().openChat();
  chat.close();
  // A draft left in the input would join the next test's message.
  if (input()) input().value = "";
  AgentChat.stopAll();
  for (const q of AgentGate.waiting) AgentGate.answer(q.id, { kind: "deny" });
  for (const c of AgentChat.list()) AgentChat.delete(c.id);
  // The picker's choice lasts the session; each test starts from [agent] default.
  AgentChat.choose(null);
  AgentGate.revoke();
  for (const release of held.values()) release();
  held.clear();
  // Every window of these tests has its workspaces, main among them.
  const ww = WindowWorkspaces.get(window) as LiveWorkspaces;
  ww.switchTo({ id: found(ww.model.workspaces.find((w) => w.name === "main")).id });
  for (const t of agentTabs()) BrowserTestUtils.removeTab(t);
  for (const t of gBrowser.tabs.slice(1)) BrowserTestUtils.removeTab(t);
  requests.length = 0;
  // Each test starts from a profile in which no task was sent (agent-chat-v2 Behaviour 28).
  Services.prefs.clearUserPref(SENT_PREF);
}

const addTidyTask = (task: () => Promise<void>) => add_task(tidyTask(task, tidy));

add_setup(async () => {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.mcp.askTimeoutMs", 20000],
      [ARMING, 300],
    ],
  });
  OSKeyStoreTestUtils.setup();
  registerCleanupFunction(() => OSKeyStoreTestUtils.cleanup());
  savedConfig = McpHost.agentConfig;
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  registerCleanupFunction(() => McpHost.configureAgent(savedConfig));
});

add_task(async function test_the_agent_has_no_feature_pref() {
  // The window has its key, so the built-in agent ships whole, with no pref to turn it on (B22).
  Assert.equal(
    Services.prefs.getPrefType("vimma.feature.agentChat"),
    Services.prefs.PREF_INVALID,
    "no vimma.feature.agentChat",
  );
});

/** `ctrl+b i`, the window's default key (B13). */
function pressKey() {
  EventUtils.synthesizeKey("b", { ctrlKey: true });
  EventUtils.synthesizeKey("i");
}

addTidyTask(async function test_ctrl_b_i_opens_the_window_with_its_input_focused() {
  await openPage();
  pressKey();
  await waitUntil(isOpen, "ctrl+b i opened the chat window");
  await waitUntil(() => document.activeElement === input(), "its input has focus");
});

addTidyTask(async function test_header_says_where_it_works() {
  await openChat();
  Assert.ok(box().getBoundingClientRect().width >= 400, "about 420 px wide");
  Assert.deepEqual(
    header(),
    [`scripted · scripted · local endpoint 127.0.0.1:${PORT}`, "works in: agent workspace"],
    "the provider, where data goes, and where the agent works; before a task, no approval " +
      "is named, since sending with Enter is the grant (Behaviour 6, 24)",
  );
  Assert.equal(box().getAttribute("role"), "region", "a region of Vimma's own chrome");
});

addTidyTask(async function test_a_refused_config_is_named_instead_of_setup() {
  // [agent] naming a provider the file does not list: the file is refused, so no model is set
  // up, and the window names the error and its line rather than sending the user to setup
  // (Behaviour 6).
  const name = "vimma-agent-refused.toml";
  const file = PathUtils.join(PathUtils.tempDir, name);
  const error = `${name}:2: agent.default: no provider is named "local"`;
  McpHost.configureAgent(agentConfig({ default: null, providers: [] }));
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", file]] });
  try {
    await IOUtils.writeUTF8(file, `[agent]\ndefault = "local"\n`);
    await ConfigHost.reload();
    await openPage();
    await runCommandLine("agent");
    await waitUntil(isOpen, "the window opened");
    Assert.equal(header()[0], `no model: ${error}`, "the header names the error and its line");
    Assert.ok(
      logText().includes(`has errors, so none of it applies, [agent] included.${error}`),
      `and so does the window, in place of the setup steps: ${logText()}`,
    );
    hostState().openChat().give();
    await waitUntil(
      () => shownNoticeText() === `agent: no model: ${error}`,
      "an action that needs a model names it too",
    );
  } finally {
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(file);
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

// builtin-agent Behaviour 12 (since changed): a step run under the grant has no line of its own.
// One live line counts the task's steps until the reply takes its place; `:mcp log` keeps each.
addTidyTask(async function test_enter_grants_and_steps_under_it_have_no_line() {
  await openChat();
  const since = Date.now();
  send(
    script([openStep(PAGE), { call: "vimma_tabs", args: {} }, { hold: true, reply: "Opened it." }]),
  );
  await waitUntil(() => held.size === 1, "the model is thinking");
  await waitUntil(
    () => /◇ built-in 2 steps · /.test(statusText("agent")),
    "the status bar shows it",
  );
  Assert.ok(
    header()[1].startsWith("works in: agent workspace · granted"),
    "Enter granted the conversation (Behaviour 24)",
  );
  await waitUntil(() => logText().includes("· working · 2 steps"), "one live line counts them");
  Assert.ok(!logText().includes("opened example.com"), `no line for a step: ${logText()}`);
  Assert.ok(!logText().includes("ran under grant"), "nor for any step run under the grant");
  for (const release of held.values()) release();
  held.clear();
  await finished();
  await waitUntil(() => logText().includes("Opened it."), "the reply is shown");
  const text = logText();
  Assert.ok(text.includes("SCRIPT:"), "the user's message");
  Assert.ok(!text.includes("working ·"), `the reply took the live line's place: ${text}`);
  Assert.ok(!text.includes("ran under grant"), "still no step line");
  Assert.ok(text.includes("granted: this conversation"), "the grant's notice");
  const rows = AgentGate.log.filter((e: GateLogRow) => e.at >= since);
  Assert.deepEqual(
    rows.map((e: GateLogRow) => e.tool).sort(),
    ["vimma_open", "vimma_tabs"],
    ":mcp log has every step",
  );
  const reply = [...log().querySelectorAll(".vimma-agent-chat-entry")].find(
    (e) => e.getAttribute("data-text") === "Opened it.",
  );
  Assert.equal(
    found(reply).querySelector(".vimma-agent-chat-label")?.textContent,
    "agent",
    "labelled",
  );
  Assert.equal(input().value, "", "the input is empty again");
  await waitUntil(
    () => header()[1] === "works in: agent workspace",
    "the task ended, and its grant with it (B18)",
  );
  Assert.notEqual(statusText("agent"), "◇ agent granted", "the status bar shows no grant");
  Assert.ok(logText().includes("grant ended"), "the transcript says the grant ended");
});

addTidyTask(async function test_a_line_separator_in_a_reply_breaks_the_line() {
  // The window draws U+2028 and U+2029 as nothing, so a reply's words on either side would run
  // together; each is the line break it stands for (#2399, security.md M42).
  await openChat();
  send(script([{ reply: "first\u2028second\u2029third" }]));
  await finished();
  await waitUntil(() => logText().includes("third"), "the reply is shown");
  const reply = found(
    [...log().querySelectorAll(".vimma-agent-chat-entry")].find((e) =>
      e.getAttribute("data-text")?.endsWith("third"),
    ),
  );
  Assert.equal(
    reply.getAttribute("data-text"),
    "first\nsecond\nthird",
    "line feeds, as `y` copies",
  );
  const range = document.createRange();
  range.selectNodeContents(found(reply.querySelector(".vimma-agent-chat-md")));
  const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
  Assert.equal(tops.size, 3, "drawn on three lines");
});

addTidyTask(async function test_shift_enter_adds_a_line_and_ctrl_enter_asks() {
  await openChat();
  EventUtils.sendString("one");
  EventUtils.synthesizeKey("KEY_Enter", { shiftKey: true });
  EventUtils.sendString("two");
  Assert.equal(input().value, "one\ntwo", "shift+Enter added a line");
  Assert.equal(AgentChat.list().length, 1, "and sent nothing");
  input().value = "";
  send(script([openStep(PAGE), { reply: "done" }]), { ask: true });
  await waitUntil(slotOpen, "the step asks in the prompt slot (Behaviour 25, 27)");
  Assert.ok(!AgentGate.grants().some((g) => g.conn === AgentChat.get(openId()).conn), "no grant");
  Assert.ok(
    header()[1].startsWith("works in: agent workspace · asks every step"),
    "the header says a ctrl+Enter task asks every step (Behaviour 6, 25)",
  );
});

addTidyTask(async function test_question_in_the_prompt_slot_and_never_answered_by_the_input() {
  await openChat();
  send(script([openStep(PAGE), { reply: "▲ built-in wants to pay: y pay · n stop" }]), {
    ask: true,
  });
  await waitUntil(slotOpen, "the question is in the prompt slot");
  Assert.equal(slot().getAttribute("role"), "alertdialog", "an alert dialog");
  Assert.ok(!shown("vimma-agent-prompt"), "not on the question line");
  Assert.ok(input().readOnly, "the input is read-only while it shows");
  Assert.ok(slot().textContent.includes("wants vimma_open"), "the question line's words");
  // A key before the arming delay only arms it again: typing on never answers (security.md M4).
  EventUtils.synthesizeKey("y");
  Assert.equal(AgentGate.waiting.length, 1, "a y before it is armed answers nothing");
  Assert.equal(input().value, "", "and is not typed into the input");
  await new Promise((r) => setTimeout(r, 600));
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !slotOpen(), "the armed y answered it");
  const result = await finished();
  Assert.equal(result.outcome, "done", "the step ran");
  await waitUntil(() => logText().includes("asked → yes"), "the transcript says it was asked");
  Assert.ok(logText().includes("opened example.com — asked → yes"), "the question and its answer");
  // The model's text imitating a question sits in the transcript, under its label, as text.
  const imitation = [...log().querySelectorAll(".vimma-agent-chat-entry")].find(
    (e) => e.getAttribute("data-text") === "▲ built-in wants to pay: y pay · n stop",
  );
  Assert.equal(found(imitation).querySelector(".vimma-agent-chat-label")?.textContent, "agent");
  Assert.ok(!slotOpen(), "and never in the prompt slot");
  Assert.equal(AgentGate.waiting.length, 0, "nor waiting as a question");
});

// #981: the control socket's `state` says what the window draws, as counts and flags, so that
// an e2e scenario waits for the screen it photographs rather than for a time; never its text
// (security.md S9).
addTidyTask(async function test_state_reports_the_window_and_the_notice_as_drawn() {
  const state = () => {
    const result = VimmaControl._commands.state();
    const v = validateMessage(
      { type: "response", id: 1, ok: true, result },
      { kind: "response", command: "state" },
    );
    Assert.ok(v.valid, `the state follows the protocol: ${v.errors.join("; ")}`);
    return result;
  };
  const drawn = (cls: string) => log().querySelectorAll(`:scope > .${cls}`).length;
  await openPage();
  Assert.strictEqual(state().chat, null, "no chat window: chat is null");

  // `agent` is the segment as the status bar last drew it, not as it will draw it next: the
  // ran dot goes at its redraw, RAN_MS + 50 ms after the step, later under load. VimmaHost makes
  // the window's bar with the window; renderBar and input are its private methods.
  const bar = found(hostState().statusBar);
  Assert.strictEqual(AgentUi.status(), null, "sanity: no agent connection, no segment to draw");
  bar["renderBar"]({
    ...bar["input"](),
    agent: { waiting: 0, minutes: null, ran: true, builtin: null },
  });
  Assert.equal(statusText("agent"), "◇ agent ·", "sanity: the bar draws the ran dot");
  Assert.deepEqual(
    state().agent,
    { waiting: 0, ran: true, armed: false },
    "state reports the dot drawn",
  );
  bar["renderBar"]({
    ...bar["input"](),
    agent: { waiting: 2, minutes: null, ran: true, builtin: null },
  });
  Assert.deepEqual(
    state().agent,
    { waiting: 2, ran: false, armed: false },
    "a question hides the dot; it asks in the slot, not on the line",
  );
  bar["renderBar"](bar["input"]());
  Assert.strictEqual(state().agent, null, "and no segment drawn: null");

  const { notice } = hostState();
  notice.show("agent: found claude 2.1.303 · /tmp/claude");
  Assert.strictEqual(state().notice, true, "a notice is shown");
  notice.hide();
  Assert.strictEqual(state().notice, false, "and gone");
  Assert.strictEqual(state().prompt, false, "no prompt line");
  const asked = hostState().rename;
  asked.ask("send to example.com? y/N", () => {});
  Assert.strictEqual(state().prompt, true, "a question on the prompt line");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !asked.isOpen, "Esc says no");
  Assert.strictEqual(state().prompt, false, "and it is gone");

  await runCommandLine("agent model");
  await waitUntil(
    () => logText().includes("add: OpenAI-compatible endpoint"),
    "the picker lists its rows",
  );
  let chat = found(state().chat);
  Assert.equal(chat.view, "models", "the model picker");
  Assert.ok(chat.rows >= 3, `with its rows: ${chat.rows}`);
  Assert.equal(chat.rows, drawn("vimma-agent-chat-row"), "as many as it draws");
  Assert.equal(chat.entries, 0, "no transcript in the picker");
  Assert.strictEqual(chat.question, null, "and no question");
  Assert.deepEqual(
    Object.keys(chat).sort(),
    ["entries", "question", "rows", "view"],
    "counts and flags, no text",
  );
  hostState().openChat().close();
  await waitUntil(() => !isOpen(), "the picker closed");
  Assert.strictEqual(state().chat, null, "closed: null again");

  await openChat();
  send(script([openStep(PAGE), { reply: "done" }]), { ask: true });
  await waitUntil(slotOpen, "the step asks in the prompt slot");
  chat = found(state().chat);
  Assert.equal(chat.view, "chat", "the transcript");
  Assert.equal(chat.rows, 0, "lists no rows");
  Assert.ok(chat.entries > 0, `draws its entries: ${chat.entries}`);
  Assert.equal(chat.entries, drawn("vimma-agent-chat-entry"), "as many as it draws");
  Assert.ok(chat.question, "a question waits in the slot");
  await waitUntil(() => state().chat?.question?.armed === true, "the question arms");
  const agent = found(state().agent);
  Assert.equal(agent.waiting, AgentGate.waiting.length, "the status bar counts it waiting");
  Assert.ok(agent.waiting >= 1, "as the status bar's ◇ agent 1? does");
  Assert.deepEqual(Object.keys(agent).sort(), ["armed", "ran", "waiting"], "a count and flags");
  Assert.strictEqual(agent.armed, false, "the slot's question is chat.question, not the line's");
});

addTidyTask(async function test_slot_arms_again_when_focus_comes_back_into_the_window() {
  await openChat();
  send(script([openStep(PAGE), { reply: "ok" }]), { ask: true });
  await waitUntil(slotOpen, "the question is in the prompt slot");
  await focusContent(gBrowser.selectedBrowser);
  // Armed while nobody looked at the window.
  await new Promise((r) => setTimeout(r, 600));
  input().focus();
  EventUtils.synthesizeKey("y");
  Assert.equal(AgentGate.waiting.length, 1, "the first key after focus came back answers nothing");
  await new Promise((r) => setTimeout(r, 600));
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !slotOpen(), "an armed y answers it");
  await finished();
});

addTidyTask(async function test_question_on_the_question_line_when_closed() {
  await openChat();
  const id = openId();
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("q");
  await waitUntil(() => !isOpen(), "q closed the window");
  await focusContent(gBrowser.selectedBrowser);
  await AgentChat.send(id, script([openStep(PAGE), { reply: "ok" }]), { ask: true });
  await waitUntil(() => AgentGate.waiting.length === 1, "the step asks");
  await waitUntil(() => !!AgentUi._current, "on the question line, by itself");
  Assert.ok(!found(AgentUi._current).slot, "not in a slot: the window is closed");
  AgentGate.answer(AgentGate.waiting[0].id, { kind: "deny" });
  await AgentChat.done(id);
});

addTidyTask(async function test_reply_rendered_as_text() {
  await openChat();
  const reply =
    '<img src="http://127.0.0.1:' +
    PORT +
    '/elsewhere?html"> ![x](http://127.0.0.1:' +
    PORT +
    "/elsewhere?md) [link](http://127.0.0.1:" +
    PORT +
    "/elsewhere?link)‮evil";
  send(script([{ reply }]));
  await finished();
  await waitUntil(() => logText().includes("image: x ("), "the reply is shown");
  Assert.equal(log().querySelectorAll("img, a, iframe").length, 0, "no markup was made");
  Assert.ok(logText().includes('<img src="http://127.0.0.1'), "the markup shows as text");
  Assert.ok(
    logText().includes(`link (http://127.0.0.1:${PORT}/elsewhere?link)`),
    "a link is its text and its URL, as text",
  );
  Assert.ok(!logText().includes("‮"), "with no bidi override");
  await new Promise((r) => setTimeout(r, 300));
  Assert.ok(!requests.some((r) => r.path === "/elsewhere"), "and nothing was loaded");
});

/** The tags the window draws a reply with (ui/agent-chat-view.mts); nothing else may appear. */
const REPLY_TAGS = new Set([
  "div",
  "span",
  "strong",
  "em",
  "del",
  "code",
  "pre",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
]);

// #1696, security.md M42: a reply's Markdown is drawn from text nodes and fixed elements; HTML,
// links and images in it stay text, and `y` copies the reply as the model wrote it.
addTidyTask(async function test_reply_markdown_drawn_from_text_and_fixed_elements() {
  await openChat();
  const elsewhere = `http://127.0.0.1:${PORT}/elsewhere`;
  const reply = [
    "## Result",
    "jsonplaceholder returned **201 Created**:",
    "| Field | Value |",
    "|---|---|",
    "| `id` | 101 |",
    "| `title` | Hello *there* |",
    "- one",
    "  - nested",
    "1. first",
    "```js",
    "const a = '<b onclick=x>x</b>';",
    "```",
    `<img src="${elsewhere}?html" onerror="window.pwned=1"><script>window.pwned=1</script>`,
    `[click](javascript:window.pwned=1) [docs](${elsewhere}?link) ![x](${elsewhere}?md)`,
    "w".repeat(400),
  ].join("\n");
  send(script([{ reply }]));
  await finished();
  await waitUntil(() => !!log().querySelector("table"), "the table is drawn");
  // The user's entry holds the script, the reply's text included, as text.
  const entry = found(
    log().querySelector(".vimma-agent-chat-md")?.closest(".vimma-agent-chat-entry"),
  );
  const cellsOf = (sel: string) => [...entry.querySelectorAll(sel)].map((c) => c.textContent);
  Assert.deepEqual(cellsOf("th"), ["Field", "Value"], "the table's header");
  Assert.deepEqual(cellsOf("td"), ["id", "101", "title", "Hello there"], "and its cells");
  Assert.equal(entry.querySelector("td code")?.textContent, "id", "with its code");
  Assert.equal(entry.querySelector("td em")?.textContent, "there", "and its emphasis");
  Assert.equal(entry.querySelector("strong")?.textContent, "201 Created", "bold is bold");
  Assert.equal(
    entry.querySelector(".vimma-agent-chat-md-heading")?.textContent,
    "Result",
    "a heading is a line of its own, without its marks",
  );
  Assert.deepEqual(
    [...entry.querySelectorAll(".vimma-agent-chat-md-item")].map((item) => [
      item.querySelector(".vimma-agent-chat-md-marker")?.textContent,
      item.querySelector(".vimma-agent-chat-md-text")?.textContent,
      item.classList.contains("vimma-agent-chat-md-depth-1"),
    ]),
    [
      ["•", "one", false],
      ["•", "nested", true],
      ["1.", "first", false],
    ],
    "list items, with their markers and depth",
  );
  Assert.equal(
    entry.querySelector("pre")?.textContent,
    "const a = '<b onclick=x>x</b>';",
    "a code block keeps its text",
  );
  const tags = new Set([...entry.querySelectorAll("*")].map((e) => e.localName));
  for (const tag of tags) Assert.ok(REPLY_TAGS.has(tag), `only fixed elements: ${tag}`);
  for (const el of entry.querySelectorAll("*")) {
    const attrs = [...el.attributes].map((a) => a.name);
    Assert.ok(
      attrs.every((a) => a === "class" || a === "data-text" || a === "aria-current"),
      `no attribute from the reply: ${attrs.join(", ")}`,
    );
  }
  const text = entry.textContent ?? "";
  Assert.ok(text.includes(`<img src="${elsewhere}?html"`), "HTML shows as its characters");
  Assert.ok(
    text.includes("click (javascript:window.pwned=1)"),
    "a javascript: link is its text and its URL, as text",
  );
  Assert.ok(text.includes(`docs (${elsewhere}?link)`), "a link shows its URL");
  Assert.ok(text.includes(`image: x (${elsewhere}?md)`), "an image is never loaded");
  Assert.ok(!("pwned" in window), "nothing ran");
  const table = found(entry.querySelector(".vimma-agent-chat-md-table"));
  Assert.ok(table.clientWidth <= log().clientWidth, "the table's box fits the window");
  Assert.ok(log().scrollWidth <= log().clientWidth, "and the transcript never scrolls sideways");
  await new Promise((r) => setTimeout(r, 300));
  Assert.ok(!requests.some((r) => r.path === "/elsewhere"), "and nothing was loaded");
  // gg, then j down to the reply.
  const at = [...log().querySelectorAll(".vimma-agent-chat-entry")].indexOf(entry);
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
  SpecialPowers.clipboardCopyString("unchanged");
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () => SpecialPowers.getClipboardData("text/plain") === reply,
    "y copies the reply's Markdown as the model wrote it",
  );
});

// #1696: an entry's detail (a run's tool list, an own tool's whole input) waits behind Enter.
addTidyTask(async function test_enter_shows_and_hides_an_entrys_detail() {
  await openChat();
  const chat = hostState().openChat();
  AgentChat.transcript(openId()).notice(
    "run started: claude-code · its own tools: 3",
    "its own tools: Bash, Read, Write",
  );
  chat.render();
  const detail = () => log().querySelector(".vimma-agent-chat-detail");
  await waitUntil(() => logText().includes("its own tools: 3"), "the line is drawn");
  Assert.ok(!logText().includes("Bash, Read"), "without its detail");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(
    () => detail()?.textContent === "its own tools: Bash, Read, Write",
    "Enter shows it",
  );
  SpecialPowers.clipboardCopyString("unchanged");
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () =>
      SpecialPowers.getClipboardData("text/plain") ===
      "run started: claude-code · its own tools: 3\nits own tools: Bash, Read, Write",
    "y copies the line and its detail",
  );
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => !detail(), "Enter again hides it");
  Assert.ok(found(chat.hint).textContent?.includes("Enter more"), "the hint names the key");
});

// #1696: an entry chosen with j/k or gg is scrolled into view, so its detail can be opened: a
// redraw makes the entries anew, and the transcript scrolled to its end stayed there.
addTidyTask(async function test_the_selected_entry_is_scrolled_into_view() {
  await openChat();
  const chat = hostState().openChat();
  const transcript = AgentChat.transcript(openId());
  for (let i = 0; i < 60; i++) transcript.notice(`notice ${i}`);
  chat.render();
  await waitUntil(() => log().scrollHeight > log().clientHeight * 2, "the transcript overflows");
  const inView = (i: number) => {
    const entry = log().querySelectorAll(".vimma-agent-chat-entry")[i];
    if (!entry) return false;
    const r = entry.getBoundingClientRect();
    const box = log().getBoundingClientRect();
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  };
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  await waitUntil(() => inView(59), "G shows the last entry");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  await waitUntil(() => inView(0), "gg scrolls to the first");
  EventUtils.synthesizeKey("G", { shiftKey: true });
  for (let i = 0; i < 30; i++) EventUtils.synthesizeKey("k");
  await waitUntil(() => inView(29), "k scrolls up with the selection");
});

// The transcript follows new lines while its reader is at its end, also once a question has
// opened in the slot under it and made it shorter; scrolled up, it stays where they left it.
addTidyTask(async function test_the_transcript_follows_new_lines_after_a_question() {
  await openChat();
  const chat = hostState().openChat();
  const transcript = AgentChat.transcript(openId());
  for (let i = 0; i < 60; i++) transcript.notice(`notice ${i}`);
  chat.render();
  await waitUntil(() => log().scrollHeight > log().clientHeight * 2, "the transcript overflows");
  const atEnd = () => log().scrollTop + log().clientHeight >= log().scrollHeight - 4;
  await waitUntil(atEnd, "it shows its end");
  send(script([openStep(PAGE), { reply: "The last line." }]), { ask: true });
  await waitUntil(slotOpen, "the step asks in the prompt slot");
  await waitUntil(atEnd, "the transcript still shows its end above the question");
  // Armed, the slot draws its keys and grows, with no redraw of the transcript.
  await waitUntil(() => chat.slot.hintShown, "armed: the slot shows its keys");
  await waitUntil(atEnd, "the transcript still shows its end above the armed question");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !slotOpen(), "the armed y answered it");
  await finished();
  await waitUntil(() => logText().includes("The last line."), "the reply is drawn");
  await waitUntil(atEnd, "and the transcript followed it");

  const scrolled = BrowserTestUtils.waitForEvent(log(), "scroll");
  log().scrollTop = 0;
  await scrolled;
  send(script([openStep(PAGE), { reply: "never shown" }]), { ask: true });
  await waitUntil(slotOpen, "a second question opens in the slot");
  transcript.notice("one more line");
  chat.render();
  await waitUntil(() => logText().includes("one more line"), "a new line is drawn");
  Assert.equal(log().scrollTop, 0, "the transcript scrolled up stays where the reader left it");
});

addTidyTask(async function test_normal_mode_keys_stop_and_close() {
  await openChat();
  send(script([{ hold: true }, { reply: "never" }]));
  await waitUntil(() => held.size === 1, "the model is thinking");
  EventUtils.synthesizeKey("KEY_Escape");
  Assert.notEqual(document.activeElement, input(), "Esc left the input");
  EventUtils.synthesizeKey("s");
  const result = await finished();
  Assert.equal(result.outcome, "stopped", "s stopped the task (Behaviour 16)");
  await waitUntil(() => logText().includes("stopped"), "the transcript says so");
  EventUtils.synthesizeKey("i");
  Assert.equal(document.activeElement, input(), "i returned to the input");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => AgentChat.list().length === 2, "n started a new conversation");
  Assert.equal(entries().length, 0, "with an empty transcript");
  Assert.ok(logText().startsWith(LATER_LEAD), "which shows the keys (Behaviour 28)");
  Assert.ok(!logText().includes("oat drink"), "and no starter task after the first one sent");
});

// Esc refuses the slot's question (Behaviour 27) and leaves the input too, as it does with no
// question: `Esc`, then `n`, starts a new conversation instead of typing an n into the input.
addTidyTask(async function test_esc_on_a_question_leaves_the_input_so_n_starts_anew() {
  await openChat();
  const first = openId();
  send(script([openStep(PAGE), { reply: "never shown" }]), { ask: true });
  await waitUntil(slotOpen, "the step asks in the slot");
  await waitUntil(() => hostState().openChat().slot.armed, "the question arms");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => !slotOpen(), "Esc answered it");
  Assert.equal(document.activeElement, log(), "and left the input for the transcript");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => openId() !== first, "n started a new conversation");
  Assert.equal(input().value, "", "no n was typed into the input");
  Assert.equal(entries().length, 0, "the new conversation's transcript is empty");
  Assert.ok(logText().startsWith(LATER_LEAD), "and shows the keys, no starter task once one ran");
  Assert.equal(document.activeElement, input(), "with the input focused");
  await waitUntil(() => !AgentChat.get(first).running, "the first task went on and ended");
  Assert.ok(
    AgentChat.transcript(first).entries.some((e) => e.outcome === "denied"),
    "Esc refused the step rather than granting it",
  );
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("c");
  await waitUntil(() => log().querySelectorAll(".vimma-agent-chat-row").length === 2, "c lists");
  Assert.ok(
    AgentChat.list().some((c) => c.id === first),
    "the conversation that asked is still in the list",
  );
});

/** The transcript's entries: the empty transcript's lines are none of them. */
const entries = () => log().querySelectorAll(".vimma-agent-chat-entry");
const INTRO_LEAD = "Write a task in the input below, such as:";
/** The empty transcript's lead once a task has been sent, from any conversation. */
const LATER_LEAD = "Write a task in the input below.";
const SENT_PREF = "vimma.agent.sentTask";
const KEY_LINES = [
  "Enter sends",
  "ctrl+Enter sends and asks at every step",
  "Esc then s stops",
  "Esc then P gives the agent the selected tab",
  "Esc then m changes the model",
];

// agent-chat-v2 Behaviour 28, V21: with a model and no message, the transcript shows three
// starter tasks as text and five keys; no key sends a task, and they go with the first message.
addTidyTask(async function test_an_empty_transcript_shows_starter_tasks_and_keys() {
  await openChat();
  const lines = [...log().querySelectorAll(".vimma-agent-chat-empty")].map((l) => l.textContent);
  Assert.deepEqual(
    lines,
    [
      INTRO_LEAD,
      "Compare the price of oat drink in three shops",
      "Summarise the page I gave you",
      "Find the opening hours of the nearest library",
      ...KEY_LINES,
    ],
    "the starter tasks, then the keys",
  );
  Assert.equal(entries().length, 0, "none of them is an entry");
  Assert.equal(log().querySelectorAll("button, a").length, 0, "nor a button or a link (V21)");
  EventUtils.synthesizeKey("KEY_Escape");
  for (const key of ["j", "k", "KEY_Enter", "y"]) EventUtils.synthesizeKey(key);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  Assert.equal(requests.length, 0, "no key sent a starter task to the model");
  Assert.equal(AgentChat.transcript(openId()).entries.length, 0, "the transcript is still empty");
  EventUtils.synthesizeKey("i");
  send(script([{ reply: "Done." }]));
  await finished();
  await waitUntil(() => logText().includes("Done."), "the reply is shown");
  Assert.equal(
    log().querySelectorAll(".vimma-agent-chat-empty").length,
    0,
    "the starter tasks went with the first message",
  );
  Assert.ok(!logText().includes("oat drink"), `nor is any left: ${logText()}`);
});

// docs/specs/agent-chat-v2.md Behaviours 12-13: a task stopped at its budget says how to go on,
// and `continue` goes on with the counts where they stood and the limit given once more.
addTidyTask(async function test_continue_after_a_budget_stop_renews_the_budget() {
  McpHost.configureAgent(agentConfig({ maxSteps: 2, default: "scripted", providers: [PROVIDER] }));
  try {
    await budgetThenContinue();
  } finally {
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

async function budgetThenContinue() {
  await openChat();
  const tabs = { call: "vimma_tabs", args: {} };
  send(script([tabs, tabs, { ...tabs, hold: true }, { reply: "All done." }]));
  const first = await finished();
  Assert.equal(first.outcome, "budget", "the task stopped at max_steps");
  await waitUntil(
    () => logText().includes('send "continue" to go on from here'),
    `the end line's hint says how to go on: ${logText()}`,
  );
  Assert.ok(
    logText().includes("stopped: 2 steps, the limit of [agent] max_steps"),
    "the end line names the limit",
  );
  send("continue");
  await waitUntil(() => held.size === 1, "the task went on to its third turn");
  await waitUntil(
    () => header()[1].includes("2/4 steps"),
    `the counts go on, with the limit given again: ${header()[1]}`,
  );
  for (const release of held.values()) release();
  held.clear();
  await waitUntil(() => logText().includes("All done."), "the continued task replied");
  const second = await AgentChat.done(openId());
  Assert.equal(second.outcome, "done", "and ended within the renewed budget");
  Assert.equal(AgentChat.get(openId()).budget?.steps, 3, "after a third step in all");
}

// docs/specs/agent-chat-v2.md Behaviour 14: `r` puts the last task back in the input, unsent,
// and refuses while a task runs or over text the user typed.
addTidyTask(async function test_r_brings_the_last_task_back_to_the_input() {
  await openChat();
  const task = script([{ hold: true }, { reply: "never" }]);
  send(task);
  await waitUntil(() => held.size === 1, "the model is thinking");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("r");
  await waitUntil(
    () => shownNoticeText() === "agent: a task is running; s stops it",
    `r is refused while the task runs: ${shownNoticeText()}`,
  );
  Assert.equal(input().value, "", "and leaves the input empty");
  EventUtils.synthesizeKey("s");
  await finished();
  await waitUntil(
    () => logText().includes("r brings the task back to the input"),
    "the stopped task's hint names r",
  );
  EventUtils.synthesizeKey("r");
  Assert.equal(input().value, task, "r put the task's text in the input");
  Assert.equal(document.activeElement, input(), "and focused it");
  Assert.equal(AgentChat.get(openId()).running, false, "without sending it");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("r");
  await waitUntil(
    () => shownNoticeText() === "agent: the input is not empty",
    `r replaces nothing typed: ${shownNoticeText()}`,
  );
  Assert.equal(input().value, task, "the input is as it was");
});

addTidyTask(async function test_give_moves_the_tab_after_y_and_makes_it_the_conversations() {
  await openChat();
  const id = openId();
  const tab = gBrowser.selectedTab;
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("P", { shiftKey: true });
  await waitUntil(() => shown("vimma-rename"), "it asks first");
  Assert.ok(
    /Move this tab to "agent"\? Agents you allow can read it there/.test(shownPromptText()),
    "as the picker's m asks",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(() => !tab.isConnected, "the tab moved");
  const moved = agentTabs()[0];
  Assert.ok(moved, "reopened in the agent workspace");
  Assert.equal(
    moved.userContextId,
    AgentChat.container(id),
    "in the conversation's own container (agent-chat-v2 Behaviour 38)",
  );
  Assert.equal(AgentChat.ownerOf(moved), id, "and it is the conversation's (Behaviour 17)");
  await waitUntil(
    () => logText().includes('you gave tab "Agent fixture" (reopened signed out)'),
    "the transcript says so",
  );
});

addTidyTask(async function test_external_provider_notice_before_first_task() {
  const external: AgentProviderConfig = {
    ...PROVIDER,
    name: "far",
    endpoint: "https://example.com/v1",
  };
  McpHost.configureAgent(agentConfig({ default: "far", providers: [external] }));
  // A hosted provider asks for its key first; this one has one.
  await AgentKeys.set("far", "sk-test-far", external.endpoint);
  try {
    await openChat();
    Assert.equal(header()[0], "far · scripted · page text sent to example.com");
    send("hello");
    await waitUntil(() => shown("vimma-rename"), "it asks first");
    Assert.ok(
      shownPromptText().includes("are sent to example.com. y send · n cancel"),
      "naming where the page text goes (Behaviour 5)",
    );
    EventUtils.synthesizeKey("n");
    await new Promise((r) => setTimeout(r, 200));
    Assert.ok(!AgentChat.get(openId()).running, "n sent nothing");
    Assert.equal(input().value, "hello", "and the message stays in the input");
    const direct = await AgentChat.send(openId(), "hello");
    Assert.ok("refused" in direct, "nor does a send that skips the window's notice");
    AgentChat.confirm(openId(), "https://elsewhere.example/v1");
    Assert.ok(AgentChat.needsNotice(openId()), "a y to another endpoint confirms nothing");
  } finally {
    await AgentKeys.delete("far");
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

const SECRET = "sk-test-SECRET-9f3a";

/** The key field: masked, in the window, never the transcript. */
const keyField = () => $("vimma-agent-chat-key") as HTMLInputElement;
const keyOpen = () => !!keyField() && !found(keyField().parentElement).hidden;

/** Nothing Vimma shows or keeps outside login storage holds the key (Behaviour 3, M40). */
function assertKeyNowhere() {
  Assert.ok(!box().textContent.includes(SECRET), "not in the window");
  Assert.ok(!found($("vimma-statusbar")).textContent.includes(SECRET), "not in the status bar");
  Assert.ok(!($("vimma-notice")?.textContent ?? "").includes(SECRET), "not in a notice");
  Assert.equal(keyField()?.value ?? "", "", "the field is emptied");
  const prefs = Services.prefs.getChildList("").filter((name) => {
    const type = Services.prefs.getPrefType(name);
    return (
      type === Services.prefs.PREF_STRING && Services.prefs.getStringPref(name, "").includes(SECRET)
    );
  });
  Assert.deepEqual(prefs, [], "not in any pref");
  Assert.ok(
    !JSON.stringify(AgentChat.list()).includes(SECRET) &&
      !JSON.stringify(AgentChat.transcript(openId()).entries).includes(SECRET),
    "not in the conversation",
  );
}

addTidyTask(async function test_hosted_openai_compatible_provider_set_up_in_the_window() {
  McpHost.configureAgent(agentConfig({ default: null, providers: [] }));
  const name = "127.0.0.1";
  try {
    await openPage();
    await runCommandLine("agent model");
    await waitUntil(
      () => logText().includes("add: OpenAI-compatible endpoint"),
      "the picker offers a hosted provider",
    );
    const rows = [...log().querySelectorAll(".vimma-agent-chat-row")].map((r) => r.textContent);
    const at = rows.findIndex((r) => r.includes("add: OpenAI-compatible endpoint"));
    for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => shown("vimma-rename"), "it asks the endpoint");
    EventUtils.sendString(`http://127.0.0.1:${PORT}/v1`);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => /model/.test(shownPromptText()), "then the model");
    EventUtils.sendString("scripted");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(keyOpen, "then the key, in the window");
    Assert.equal(keyField().type, "password", "masked");
    Assert.equal(document.activeElement, keyField(), "focused");
    EventUtils.sendString(SECRET);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => !keyOpen(), "the key is stored");
    await waitUntil(
      () => /127\.0\.0\.1: key stored · ends …9f3a/.test(shownNoticeText()),
      "the notice shows only its last four characters",
    );
    Assert.equal(header()[0], `127.0.0.1 · scripted · local endpoint 127.0.0.1:${PORT}`);
    await waitUntil(() => document.activeElement === input(), "back in the input");
    send(script([openStep(PAGE), { reply: "Opened it." }]));
    await finished();
    await waitUntil(() => logText().includes("Opened it."), "the reply is shown");
    Assert.ok(
      AgentChat.transcript(openId()).log.some(
        (e) => e.text === "opened example.com" && e.outcome === "ran under grant",
      ),
      "and the step, which has no line of its own",
    );
    Assert.equal(
      requests.at(-1)?.authorization,
      `Bearer ${SECRET}`,
      "the key went to the endpoint",
    );
    assertKeyNowhere();
  } finally {
    await AgentKeys.delete(name);
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

// docs/specs/agent-chat-v2.md Behaviours 26-27, V17: add: Anthropic asks for prices after the
// model and writes them to config.toml; an empty answer writes none, and the header then says
// that max_cost is off.
addTidyTask(async function test_add_flow_asks_a_hosted_models_prices() {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-prices");
  const path = PathUtils.join(dir, "config.toml");
  await IOUtils.writeUTF8(path, "schema = 2\n");
  await SpecialPowers.pushPrefEnv({ set: [["vimma.config.path", path]] });
  const rename = () => $("vimma-rename-input") as HTMLInputElement;
  /**
   * add: Anthropic from the picker, with `model` in place of the suggested one when given, up
   * to the price question.
   */
  const addAnthropic = async (model?: string) => {
    if (isOpen()) {
      // The window, back in its transcript after the first flow: Esc, then m.
      EventUtils.synthesizeKey("KEY_Escape");
      EventUtils.synthesizeKey("m");
    } else {
      await runCommandLine("agent model");
    }
    await waitUntil(() => logText().includes("add: Anthropic"), "the picker offers Anthropic");
    const rows = [...log().querySelectorAll(".vimma-agent-chat-row")].map((r) => r.textContent);
    const at = rows.findIndex((r) => r.includes("add: Anthropic (Messages API)"));
    for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => shown("vimma-rename") && /model/.test(shownPromptText()),
      "it asks the model",
    );
    if (model) {
      rename().select();
      EventUtils.sendString(model);
    }
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => /price in\/out per million \(Enter skips\)/.test(shownPromptText()),
      "then the prices, on the prompt line",
    );
    Assert.equal(rename().value, "", "with nothing filled in");
  };
  try {
    await ConfigHost.reload();
    await openPage();
    await addAnthropic();
    EventUtils.sendString("3 dollars");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => /two numbers per million tokens/.test(shownNoticeText()),
      "a wrong answer is named",
    );
    await waitUntil(
      () => shown("vimma-rename") && /price in\/out/.test(shownPromptText()),
      "and asked again",
    );
    Assert.equal(rename().value, "3 dollars", "with what was typed, to correct");
    rename().select();
    EventUtils.sendString("3, 15");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(keyOpen, "then the key, in the window");
    EventUtils.sendString(SECRET);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => McpHost.agentConfig?.default === "anthropic", "config.toml was written");
    const priced = found(McpHost.agentConfig?.providers.find((p) => p.name === "anthropic"));
    Assert.equal(priced.priceIn, 3, "price_in is written");
    Assert.equal(priced.priceOut, 15, "and price_out");
    Assert.ok(
      /price_in = 3\nprice_out = 15\n/.test(await IOUtils.readUTF8(path)),
      "as the provider's keys",
    );
    await waitUntil(() => !shown("vimma-rename") && !keyOpen(), "the flow ended");
    Assert.ok(
      header()[0].startsWith("anthropic · claude-sonnet-4-5 · "),
      "the conversation uses the provider just added",
    );
    Assert.equal(
      header()[1],
      "works in: agent workspace",
      "with prices, max_cost applies, and the header says nothing of it",
    );

    info("Enter skips the prices, and the header says that no cost limit applies");
    // Another model: the same one again is a provider config.toml lists already.
    await addAnthropic("claude-haiku-4-5");
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(keyOpen, "the key follows at once");
    EventUtils.sendString(SECRET);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(
      () => !!McpHost.agentConfig?.providers.some((p) => p.name === "anthropic-2"),
      "the second provider was written",
    );
    const unpriced = found(McpHost.agentConfig?.providers.find((p) => p.name === "anthropic-2"));
    Assert.ok(!("priceIn" in unpriced) && !("priceOut" in unpriced), "without prices");
    const text = await IOUtils.readUTF8(path);
    Assert.equal(text.match(/price_in/g)?.length, 1, "config.toml has only the first one's");
    await waitUntil(
      () => header()[1] === "works in: agent workspace · no prices: max_cost off",
      "the header's second line ends with the note",
    );
  } finally {
    await AgentKeys.delete("anthropic");
    await AgentKeys.delete("anthropic-2");
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await IOUtils.remove(dir, { recursive: true });
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_hosted_anthropic_provider_asks_for_its_key_before_the_task() {
  const anthropic: AgentProviderConfig = {
    name: "mock-anthropic",
    kind: "anthropic",
    endpoint: `http://127.0.0.1:${PORT}/anthropic`,
    model: "claude-mock",
    vision: true,
    priceIn: 3,
    priceOut: 15,
  };
  McpHost.configureAgent(agentConfig({ default: anthropic.name, providers: [anthropic] }));
  try {
    await openChat();
    send(script([openStep(PAGE), { reply: "Opened it." }]));
    await waitUntil(keyOpen, "no key yet: the window asks for it first");
    Assert.ok(box().textContent.includes("API key for mock-anthropic"), "naming the provider");
    Assert.ok(!requests.length, "and nothing was sent");
    EventUtils.sendString(SECRET);
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(() => document.activeElement === input(), "back in the input");
    Assert.ok(input().value.startsWith("SCRIPT:"), "with the task still there");
    // Storing the key picks the provider for new conversations (Behaviour 7): all of it, so
    // they keep its vision (the screenshot tool) and its prices.
    Assert.equal(AgentChat.get(openId()).provider.vision, true, "the window sees its vision");
    Assert.equal(AgentChat.chosen?.vision, true, "and new conversations keep it");
    Assert.equal(AgentChat.chosen?.priceIn, 3, "with its input price");
    Assert.equal(AgentChat.chosen?.priceOut, 15, "and its output price");
    EventUtils.synthesizeKey("KEY_Enter");
    await finished();
    await waitUntil(() => logText().includes("Opened it."), "the Messages API's reply is shown");
    Assert.ok(
      AgentChat.transcript(openId()).log.some(
        (e) => e.text === "opened example.com" && e.outcome === "ran under grant",
      ),
      "and the step",
    );
    const sent = requests.filter((r) => r.path === "/anthropic/v1/messages");
    Assert.ok(sent.length >= 2, "both turns went to the Messages API");
    Assert.ok(
      sent.every((r) => r.apiKey === SECRET),
      "with the key in x-api-key",
    );
    assertKeyNowhere();
    // The picker shows the stored key by its last four characters and deletes it after y.
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey("m");
    await waitUntil(
      () => logText().includes("key stored · ends …9f3a"),
      "the picker names the key",
    );
    EventUtils.synthesizeKey("x");
    await waitUntil(() => shown("vimma-rename"), "it asks first");
    EventUtils.synthesizeKey("y");
    await waitUntil(async () => !(await AgentKeys.has(anthropic.name)), "x deleted the key");
  } finally {
    await AgentKeys.delete(anthropic.name);
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_a_key_typed_and_left_is_dropped_and_no_task_goes_keyless() {
  const anthropic: AgentProviderConfig = {
    name: "mock-anthropic",
    kind: "anthropic",
    endpoint: `http://127.0.0.1:${PORT}/anthropic`,
    model: "claude-mock",
    vision: true,
  };
  McpHost.configureAgent(agentConfig({ default: anthropic.name, providers: [anthropic] }));
  try {
    await openChat();
    const sent = await AgentChat.send(openId(), "hello");
    Assert.ok("refused" in sent, "a send without the provider's key is refused");
    Assert.ok(!requests.length, "and nothing reached the endpoint");
    send("hello");
    await waitUntil(keyOpen, "the window asks for the key");
    EventUtils.sendString("half-a-key");
    const chat = hostState().openChat();
    chat.close();
    Assert.equal(keyField().value, "", "closing the window drops what was typed");
    chat.askKey(anthropic);
    Assert.equal(keyField().value, "", "so the next key starts empty");
  } finally {
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_an_entered_key_is_never_shown_again_nor_copied_out() {
  const anthropic: AgentProviderConfig = {
    name: "mock-anthropic",
    kind: "anthropic",
    endpoint: `http://127.0.0.1:${PORT}/anthropic`,
    model: "claude-mock",
    vision: true,
  };
  McpHost.configureAgent(agentConfig({ default: anthropic.name, providers: [anthropic] }));
  try {
    await openChat();
    const chat = hostState().openChat();
    chat.askKey(anthropic);
    await waitUntil(keyOpen, "the key field is open");
    EventUtils.sendString(SECRET);
    const field = keyField();
    // Chrome documents always get the password field's eye button (TextControlElement::
    // CreateButton); the key field must not draw it.
    // Its children are elements and text; only an element has a localName.
    const eye = InspectorUtils.getChildrenForNode(field, true, false).find(
      (n) => "localName" in n && n.localName === "button",
    ) as Element | undefined;
    Assert.ok(!eye?.checkVisibility(), "no reveal button");
    field.revealPassword = true;
    Assert.ok(!field.revealPassword, "nothing reveals the key, the context menu's item included");
    let menus = 0;
    const counted = () => menus++;
    document.addEventListener("popupshowing", counted);
    field.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    document.removeEventListener("popupshowing", counted);
    // The text box context menu: a <menupopup> (editMenuOverlay.js).
    ($("textbox-contextmenu") as XULPopupElement | null)?.hidePopup();
    Assert.equal(menus, 0, "no context menu over the field");
    SpecialPowers.clipboardCopyString("unchanged");
    field.focus();
    field.select();
    goDoCommand("cmd_copy");
    goDoCommand("cmd_cut");
    Assert.equal(
      SpecialPowers.getClipboardData("text/plain"),
      "unchanged",
      "neither copy nor cut takes the key out",
    );
    EventUtils.synthesizeKey("KEY_Enter");
    await waitUntil(async () => await AgentKeys.has(anthropic.name), "the key is stored");
    // has() is true before Enter's work ends: the hint's decrypt and setting the conversation's
    // provider come after, and on macOS the keychain decrypt can outlast this test, so tidy()
    // deleted the conversation first and the next test failed ("no agent conversation").
    await waitUntil(() => !chat.storing, "the store has finished");
    chat.askKey(anthropic);
    await waitUntil(keyOpen, "changing it opens the field again");
    Assert.equal(keyField().value, "", "empty: the stored key is not filled in");
    chat.cancelKey();
  } finally {
    await AgentKeys.delete(anthropic.name);
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_opened_from_another_workspace_reads_none_of_its_tabs() {
  await openChat();
  send(script([{ call: "vimma_tabs", args: {} }, { reply: "listed" }]));
  const result = await finished();
  const listed = result.messages
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.results)
    .map((r) => r.content.map((c) => (c.type === "text" ? c.text : "")).join(""))
    .join("");
  Assert.ok(!listed.includes("Agent fixture"), "the main workspace's page is not listed");
  Assert.ok(!WorkspaceStore.isAgentContainer(gBrowser.selectedTab.userContextId));
});

// agent-speed S7 (issue #601): a used-up rate is waited out for the built-in agent, which
// cannot wait itself and, told that questions wait for the user, ended its task. The task's live
// line says so while it waits, and stopping the task ends the wait.
addTidyTask(async function test_a_used_up_rate_is_waited_out_not_reported_as_questions() {
  await openChat();
  // Vimma's own agent has the MCP agents' rates (vimma-mcp decision 46): 15 new tabs a minute.
  // The tab count's limit (agent-one-question behaviour 16) is raised so the rate is reached.
  const mcpBefore = McpHost.config;
  // The config as config.toml would give it, so no other [mcp] key goes missing.
  const { parseConfig } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/core/config.mjs",
  );
  McpHost.configure(parseConfig("[mcp]\nmax_tabs = 30\n").config?.mcp ?? null);
  registerCleanupFunction(() => McpHost.configure(mcpBefore));
  // New tabs, asked for: an open without new_tab loads into the main tab (agent-main-tab).
  const opens = Array.from({ length: 16 }, () => ({
    call: "vimma_open",
    args: { url: PAGE, new_tab: true },
  }));
  send(script([...opens, { reply: "all opened" }]));
  const entries = () => AgentChat.transcript(openId()).log;
  await waitUntil(
    () => entries().some((e) => /^waiting \d+ s \(rate limit\)$/.test(e.outcome ?? "")),
    "the sixteenth open waits out the open rate",
  );
  await waitUntil(
    () => /· working · 16 steps — waiting \d+ s \(rate limit\)/.test(logText()),
    "the task's live line says so",
  );
  Assert.ok(AgentChat.get(openId()).running, "the task goes on while it waits");
  Assert.equal(
    entries().filter((e) => e.outcome === "ran under grant").length,
    15,
    "fifteen opens ran",
  );
  AgentChat.stop(openId());
  const result = await finished();
  const refusals = result.messages
    .filter((m) => m.role === "tool")
    .flatMap((m) => m.results)
    .map((r) => r.content.map((c) => (c.type === "text" ? c.text : "")).join(""));
  Assert.ok(
    !refusals.some((t) => t.includes("waiting in Vimma")),
    "no result says that questions wait for the user",
  );
  Assert.equal(result.outcome, "stopped", "the stop ended the wait");
  Assert.ok(
    !entries().some((e) => /\(rate limit\)$/.test(e.outcome ?? "")),
    "no step still says it waits",
  );
});

// agent-chat-v2 Behaviours 8 and 10 (issue #1698): a provider's 429 is waited out and the turn
// sent again; the wait shows as a step line, which leaves when the turn is answered, and stopping
// the task during the wait ends it at once.
/** The `Retry-After` of each 429 still to send, first first; then the provider answers. */
const limitedQueue = [] as string[];
let limitedRequests = 0;
server.registerPathHandler(
  "/limited/v1/chat/completions",
  (req: nsIHttpRequest, res: nsIHttpResponse) => {
    limitedRequests++;
    const retryAfter = limitedQueue.shift();
    if (retryAfter !== undefined) {
      res.setStatusLine(req.httpVersion, 429, "Too Many Requests");
      res.setHeader("Retry-After", retryAfter, false);
      res.write("slow down");
      return;
    }
    res.setHeader("Content-Type", "application/json", false);
    res.write(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "answered" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    );
  },
);
const LIMITED = { ...PROVIDER, name: "limited", endpoint: `http://127.0.0.1:${PORT}/limited/v1` };

addTidyTask(async function test_a_rate_limit_is_waited_out_as_a_step_line() {
  McpHost.configureAgent(agentConfig({ default: "limited", providers: [LIMITED] }));
  limitedQueue.splice(0, Infinity, "1");
  limitedRequests = 0;
  try {
    await openChat();
    send("hello");
    await waitUntil(
      () => logText().includes("· waiting 1 s (rate limit)"),
      "the window shows the wait as a step line",
    );
    const result = await finished();
    Assert.equal(result.outcome, "done", "the turn sent again was answered");
    Assert.equal(limitedRequests, 2, "the turn was sent twice");
    Assert.ok(logText().includes("answered"), "the reply is shown");
    Assert.ok(!logText().includes("waiting"), "the wait's line left with the answer");
  } finally {
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

addTidyTask(async function test_stop_during_a_rate_limit_wait_ends_the_task_at_once() {
  McpHost.configureAgent(agentConfig({ default: "limited", providers: [LIMITED] }));
  limitedQueue.splice(0, Infinity, "100");
  limitedRequests = 0;
  try {
    await openChat();
    send("hello");
    await waitUntil(() => logText().includes("· waiting 100 s (rate limit)"), "the task waits");
    const before = Date.now();
    AgentChat.stop(openId());
    const result = await finished();
    Assert.equal(result.outcome, "stopped", "the stop ended the wait");
    Assert.less(Date.now() - before, 5000, "at once, not after the 100 s");
    Assert.equal(limitedRequests, 1, "the turn was not sent again");
    Assert.ok(!logText().includes("waiting"), "no line still says it waits");
  } finally {
    limitedQueue.length = 0;
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
  }
});

// docs/specs/agent-chat-v2.md Behaviours 30-33, V18-V19: find, the input's history, `Y` and
// links. The entry selected is the one drawn with aria-current.
const selectedText = () =>
  log().querySelector('.vimma-agent-chat-entry[aria-current="true"]')?.textContent ?? "";
/** Normal mode, with the last reply selected: gg, then j down to it. */
function selectLastReply() {
  const entries = [...log().querySelectorAll(".vimma-agent-chat-entry")];
  const at = entries.findLastIndex((e) => !!e.querySelector(".vimma-agent-chat-md"));
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  for (let i = 0; i < at; i++) EventUtils.synthesizeKey("j");
}

addTidyTask(async function test_slash_finds_and_n_N_move_until_esc() {
  await openChat();
  const transcript = AgentChat.transcript(openId());
  for (const text of ["Oat MILK 2 €", "bread 3 €", "milk again", "eggs"]) transcript.notice(text);
  hostState().openChat().render();
  await waitUntil(() => logText().includes("eggs"), "the transcript is drawn");
  EventUtils.synthesizeKey("KEY_Escape");
  // From the last entry, whatever an earlier test left selected: the next match wraps to the top.
  EventUtils.synthesizeKey("G", { shiftKey: true });
  EventUtils.synthesizeKey("/");
  await waitUntil(() => shown("vimma-rename"), "/ asks for the text on the prompt line");
  EventUtils.sendString("milk");
  EventUtils.synthesizeKey("KEY_Enter");
  await waitUntil(() => selectedText() === "Oat MILK 2 €", "the next entry holding it, any case");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => selectedText() === "milk again", "n goes to the next match");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => selectedText() === "Oat MILK 2 €", "and wraps past the last");
  EventUtils.synthesizeKey("N", { shiftKey: true });
  await waitUntil(() => selectedText() === "milk again", "N goes to the previous");
  Assert.equal(AgentChat.list().length, 1, "n started no conversation during the find");
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("n");
  await waitUntil(() => AgentChat.list().length === 2, "after Esc, n is a new conversation (V18)");
});

addTidyTask(async function test_ctrl_p_and_ctrl_n_recall_the_messages_sent() {
  await openChat();
  const transcript = AgentChat.transcript(openId());
  transcript.user("first task");
  transcript.user("and the bread", { during: true });
  transcript.notice("task done");
  transcript.user("second task");
  hostState().openChat().render();
  EventUtils.sendString("half typed");
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  Assert.equal(input().value, "second task", "ctrl+p shows the newest message sent");
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  Assert.equal(input().value, "and the bread", "then the one before, without its mark");
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  EventUtils.synthesizeKey("p", { ctrlKey: true });
  Assert.equal(input().value, "first task", "and stops at the oldest");
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  Assert.equal(input().value, "and the bread", "ctrl+n goes forward");
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  EventUtils.synthesizeKey("n", { ctrlKey: true });
  Assert.equal(input().value, "half typed", "and past the newest brings back the draft");
  Assert.equal(document.activeElement, input(), "focus stayed in the input");
});

// Issue #1990: the model picker and the conversation list move with ctrl+j / ctrl+k and
// ctrl+n / ctrl+p, as every other picker does (#1847), instead of handing them to the keymap,
// where ctrl+j is the web search.
addTidyTask(async function test_ctrl_j_k_n_p_move_in_the_models_and_the_conversations() {
  await openChat();
  AgentChat.create({ provider: PROVIDER, title: "second" });
  AgentChat.create({ provider: PROVIDER, title: "third" });
  const chat = hostState().openChat();
  const rows = () => [...log().querySelectorAll(".vimma-agent-chat-row")];
  const selected = () => rows().findIndex((r) => r.getAttribute("aria-selected") === "true");
  const press = (letter: string, want: number, msg: string) => {
    EventUtils.synthesizeKey(letter, { ctrlKey: true });
    Assert.equal(selected(), want, msg);
    Assert.ok(chat.focused, `${msg}, and the window keeps the key`);
  };
  for (const [key, view] of [
    ["c", "list"],
    ["m", "models"],
  ] as const) {
    EventUtils.synthesizeKey("KEY_Escape");
    EventUtils.synthesizeKey(key);
    await waitUntil(() => chat.view === view && rows().length >= 3, `${key} opens the ${view}`);
    const at = selected();
    for (let i = 0; i < at; i++) EventUtils.synthesizeKey("k");
    Assert.equal(selected(), 0, `${view}: from the first row`);
    press("j", 1, `${view}: ctrl+j moves down`);
    press("j", 2, `${view}: ctrl+j again`);
    press("k", 1, `${view}: ctrl+k moves up`);
    press("n", 2, `${view}: ctrl+n moves down`);
    press("p", 1, `${view}: ctrl+p moves up`);
    Assert.equal(chat.view, view, `${view}: still open`);
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(
      () => document.activeElement === input(),
      `${view}: Esc goes back to the input`,
    );
  }
});

addTidyTask(async function test_Y_copies_the_final_reply_of_the_selected_task() {
  await openChat();
  send(script([{ reply: "first **answer**" }]));
  await finished();
  send(script([{ reply: "second answer" }]));
  await waitUntil(() => logText().includes("second answer"), "the second task replied");
  await finished();
  EventUtils.synthesizeKey("KEY_Escape");
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("g");
  SpecialPowers.clipboardCopyString("unchanged");
  EventUtils.synthesizeKey("Y", { shiftKey: true });
  await waitUntil(
    () => SpecialPowers.getClipboardData("text/plain") === "first **answer**",
    "Y on the first task's message copies its final reply, as the model wrote it",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(
    () => SpecialPowers.getClipboardData("text/plain").startsWith("SCRIPT:"),
    "y still copies the selected entry",
  );
});

addTidyTask(async function test_gx_opens_a_replys_link_as_the_conversations_agent_tab() {
  await openChat();
  const id = openId();
  // Longer than the window is wide: the prompt line wraps it, so it is still shown whole.
  const url = `${DIR}file_vimma_agent_page.html?from=reply&q=${"x".repeat(300)}`;
  send(script([{ reply: `The page is [here](${url}).` }]));
  await finished();
  selectLastReply();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("x");
  await waitUntil(() => shown("vimma-rename"), "gx asks first");
  Assert.ok(
    shownPromptText().includes(
      `Open ${url} as this conversation's tab in the agent workspace? y/N`,
    ),
    `the whole URL is shown before it opens: ${shownPromptText()}`,
  );
  const label = found($("vimma-rename")?.querySelector(".vimma-cmdline-prompt"));
  Assert.lessOrEqual(
    label.getBoundingClientRect().right,
    window.innerWidth,
    "the whole URL fits the window, wrapped",
  );
  Assert.equal(agentTabs().length, 0, "nothing opened before the answer");
  EventUtils.synthesizeKey("y");
  await waitUntil(() => agentTabs().length === 1, "y opened it in the agent workspace");
  const tab = found(agentTabs()[0]);
  Assert.equal(AgentChat.ownerOf(tab), id, "as a tab of the conversation (V19)");
  await waitUntil(() => tab.linkedBrowser.currentURI.spec === url, "at the link's URL");
  await waitUntil(
    () => logText().includes(`you opened ${url.slice(0, 60)} from a reply`),
    "and the transcript says the user opened it",
  );
  Assert.ok(
    gBrowser.tabs.every((t) => t === tab || t.linkedBrowser.currentURI.spec !== url),
    "and in no tab of the user's own workspaces",
  );
});

addTidyTask(async function test_gx_never_opens_a_javascript_or_relative_link() {
  await openChat();
  send(script([{ reply: "[run](javascript:void0)" }]));
  await finished();
  selectLastReply();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("x");
  await waitUntil(
    () => shownNoticeText() === "agent: only http and https links open; this one is javascript:",
    "a javascript: link is refused",
  );
  Assert.ok(!shown("vimma-rename"), "without a question");
  EventUtils.synthesizeKey("i");
  send(script([{ reply: "[basket](/basket)" }]));
  await finished();
  selectLastReply();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("x");
  await waitUntil(
    () =>
      shownNoticeText() === "agent: the link is not a full web address, so it has nowhere to open",
    "a relative link is refused",
  );
  Assert.equal(agentTabs().length, 0, "and no tab opened");
});

addTidyTask(async function test_gx_shows_hints_over_several_links() {
  await openChat();
  send(script([{ reply: "[one](https://example.com/one) and [two](https://example.org/two)" }]));
  await finished();
  selectLastReply();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("x");
  const hints = () =>
    [...log().querySelectorAll(".vimma-agent-chat-hint")].map((h) => h.textContent);
  await waitUntil(() => hints().length === 2, "a hint over each link");
  Assert.deepEqual(hints(), ["a", "s"], "labelled as page hints are");
  EventUtils.synthesizeKey("s");
  await waitUntil(() => shown("vimma-rename"), "a label asks to open its link");
  Assert.ok(shownPromptText().includes("Open https://example.org/two as"), "the second one");
  Assert.equal(hints().length, 0, "and the hints went");
  EventUtils.synthesizeKey("n");
  Assert.equal(agentTabs().length, 0, "n opens nothing");
});

// docs/specs/agent-help.md behaviour 24, security.md M140: the sections a task read are listed
// under its reply, labelled by gx after the reply's own links, and open without a question in the
// user's workspace, never the agent one.
addTidyTask(async function test_gx_opens_a_section_of_the_source_line_without_a_question() {
  await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.agent_help", true]] });
  McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER], help: true }));
  try {
    const page = await openPage();
    await openChat();
    send(
      script([
        { call: "vimma_help", args: { about: "rename a workspace" } },
        { reply: "See [one](https://example.com/one)." },
      ]),
    );
    await finished();
    const sources = () => [...log().querySelectorAll(".vimma-agent-chat-sources")];
    await waitUntil(() => sources().length === 1, "a source line under the reply");
    const line = found(sources()[0]);
    Assert.ok(
      line.textContent?.startsWith("in the guide, gx opens it: "),
      `Vimma's words: ${line.textContent}`,
    );
    const entry = found(line.closest(".vimma-agent-chat-entry"));
    Assert.ok(entry.querySelector(".vimma-agent-chat-md"), "in the reply's own entry");
    Assert.ok(
      entry.getAttribute("data-text")?.endsWith(line.textContent ?? "-"),
      "and copied with it",
    );
    selectLastReply();
    EventUtils.synthesizeKey("g");
    EventUtils.synthesizeKey("x");
    const hints = () =>
      [...log().querySelectorAll(".vimma-agent-chat-hint")].map((h) => h.textContent);
    // The reply's link, then each section the task read: the one Vimma looked up for the message
    // (it names the tool, so it names Vimma) and the one the call read, when they differ.
    const titles = () => found(sources()[0]).querySelectorAll(".vimma-agent-chat-source").length;
    await waitUntil(
      () => hints().length === 1 + titles(),
      "a hint over the reply's link and each section",
    );
    Assert.ok(
      // Drawn again with its labels: the line is a new node.
      found(sources()[0]).querySelector(".vimma-agent-chat-hint"),
      "the second label is on the source line",
    );
    EventUtils.synthesizeKey(found(hints().at(-1)));
    await waitUntil(
      () => gBrowser.selectedBrowser.currentURI.spec.startsWith("about:vimma-guide#"),
      "the section opened",
    );
    Assert.ok(!shown("vimma-rename"), "without a question");
    Assert.equal(agentTabs().length, 0, "and not in the agent workspace");
    Assert.notEqual(gBrowser.selectedTab, page, "in a tab of its own");
    BrowserTestUtils.removeTab(gBrowser.selectedTab);
  } finally {
    McpHost.configureAgent(agentConfig({ default: "scripted", providers: [PROVIDER] }));
    await SpecialPowers.popPrefEnv();
  }
});

addTidyTask(async function test_hints_end_when_their_entry_changes_under_them() {
  await openChat();
  send(script([{ reply: "[one](https://example.com/one) and [two](https://example.org/two)" }]));
  await finished();
  selectLastReply();
  EventUtils.synthesizeKey("g");
  EventUtils.synthesizeKey("x");
  const hints = () => log().querySelectorAll(".vimma-agent-chat-hint").length;
  await waitUntil(() => hints() === 2, "the hints show");
  // The transcript changes under them, as a clear from the keymap would.
  // The window's view of it is read-only; the test changes it as the conversation would.
  const transcript = AgentChat.transcript(openId()) as unknown as {
    log: { kind: string; text: string }[];
    version: number;
  };
  const at = transcript.log.findLastIndex((e) => e.kind === "agent");
  transcript.log.splice(at, 1, {
    kind: "agent",
    text: "[three](https://example.net/three) [four](https://example.net/four)",
  });
  transcript.version++;
  hostState().openChat().render();
  await waitUntil(() => logText().includes("three"), "the new entry is drawn");
  Assert.equal(hints(), 0, "with no labels from the old one");
  EventUtils.synthesizeKey("s");
  Assert.ok(!shown("vimma-rename"), "and a label picks none of the old links");
});
