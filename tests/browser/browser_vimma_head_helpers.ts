/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The shared waits and readers of head.js (#2395): each has one meaning, and these pin it, so a
// test file that uses them reads the same thing every other file does.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global focusContent, vimmaStateOf, waitUntil, waitForMode, runCommandLine, shownNoticeText,
   waitForNotice, shownPromptText, question -- from head.js */
/* global connectAgent -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const PAGE = "https://example.com/";

// Two waits below run to their end (20 s each) to show how they fail.
requestLongerTimeout(3);

/** The selected page with a text field in it, loaded and focused, in normal mode. */
async function openPage() {
  const tab = await BrowserTestUtils.openNewForegroundTab(gBrowser, PAGE);
  registerCleanupFunction(() => {
    if (tab.isConnected) BrowserTestUtils.removeTab(tab);
  });
  await SpecialPowers.spawn(tab.linkedBrowser, [], () => {
    const input = content.document.createElement("input");
    input.id = "field";
    content.document.body.append(input);
  });
  await focusContent(tab.linkedBrowser);
  await waitForMode(tab.linkedBrowser, "normal");
  return tab;
}

add_task(async function wait_until_waits_past_five_seconds_and_fails_with_its_message() {
  const start = Date.now();
  await waitUntil(() => Date.now() - start > 6000, "six seconds have passed");
  Assert.greater(Date.now() - start, 6000, "a wait longer than the old 5 s budgets holds");

  const failed = await waitUntil(() => false, "a condition that never holds").then(
    () => "",
    (e) => String(e),
  );
  Assert.stringContains(failed, "a condition that never holds", "a failed wait says what");
  Assert.greaterOrEqual(Date.now() - start, 6000 + 19000, "after about 20 s");
  Assert.less(Date.now() - start, 6000 + 30000, "and not much later");
});

add_task(async function wait_for_mode_follows_the_page() {
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  await SpecialPowers.spawn(browser, [], () => content.document.getElementById("field")?.focus());
  await waitForMode(browser, "insert");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitForMode(browser, "normal");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function shown_notice_text_reads_only_a_shown_notice() {
  const notice = vimmaStateOf(window).notice;
  notice.show("helpers: first");
  Assert.equal(shownNoticeText(), "helpers: first", "a shown notice is read");
  notice.hide();
  const el = document.getElementById("vimma-notice") as HTMLElement;
  Assert.equal(el.textContent, "helpers: first", "a hidden notice keeps its text");
  Assert.equal(shownNoticeText(), "", "but it is not read as shown");
});

add_task(async function wait_for_notice_waits_for_a_shown_notice() {
  const notice = vimmaStateOf(window).notice;
  notice.show("helpers: stale");
  notice.hide();
  let settled = false;
  const waiting = waitForNotice("helpers: stale").then((text) => {
    settled = true;
    return text;
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  Assert.ok(!settled, "the hidden notice's text does not count");
  notice.show("helpers: stale");
  Assert.equal(await waiting, "helpers: stale", "the notice shown again does");

  notice.hide();
  // Long enough to outlast the failed wait below.
  setTimeout(() => notice.show("helpers: 42 things", { ms: 60000 }), 100);
  Assert.equal(await waitForNotice(/\d+ things/), "helpers: 42 things", "a RegExp matches it");

  const failed = await waitForNotice("helpers: never").then(
    () => "",
    (e) => String(e),
  );
  Assert.stringContains(failed, 'it says "helpers: 42 things"', "a failed wait says what it saw");
  notice.hide();
});

add_task(async function run_command_line_hides_the_notice_before_the_line() {
  const tab = await openPage();
  vimmaStateOf(window).notice.show("helpers: stale", { ms: 60000 });
  // A word that is no command: its error shows in the command line, and no notice is given.
  await runCommandLine("nosuchhelper");
  Assert.equal(shownNoticeText(), "", "the notice from before the line is gone");
  const line = document.getElementById("vimma-cmdline") as HTMLElement;
  Assert.ok(!line.hidden, "the line stays open on its error");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => line.hidden, "Esc closes the line");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function run_command_line_waits_for_normal_mode_and_runs_the_line() {
  const tab = await openPage();
  const browser = tab.linkedBrowser;
  await SpecialPowers.spawn(browser, [], () => content.document.getElementById("field")?.focus());
  await waitForMode(browser, "insert");
  let ran = false;
  // A number is a place (`:wsmove 2`), so it is refused as a name, and nothing changes.
  const running = runCommandLine("wsnew 2").then(() => (ran = true));
  await new Promise((resolve) => setTimeout(resolve, 300));
  Assert.ok(!ran, "the line waits while the page is in insert mode");
  EventUtils.synthesizeKey("KEY_Escape");
  await running;
  await waitForNotice(/digits/);
  Assert.equal(
    await SpecialPowers.spawn(
      browser,
      [],
      () => (content.document.getElementById("field") as HTMLInputElement).value,
    ),
    "",
    "nothing was typed into the page",
  );
  vimmaStateOf(window).notice.hide();
  BrowserTestUtils.removeTab(tab);
});

add_task(async function shown_prompt_text_reads_the_open_question() {
  const tab = await openPage();
  const rename = vimmaStateOf(window).rename;
  Assert.equal(shownPromptText(), "", "no prompt, no text");
  let answer = "";
  Assert.ok(
    rename.ask(
      "Keep the helpers? y/N",
      () => (answer = "yes"),
      () => (answer = "no"),
    ),
    "the question opens",
  );
  await waitUntil(() => shownPromptText() !== "", "the prompt shows");
  Assert.equal(shownPromptText(), "Keep the helpers? y/N", "its question, trimmed");
  EventUtils.synthesizeKey("KEY_Escape");
  await waitUntil(() => answer === "no", "Esc says no");
  Assert.equal(shownPromptText(), "", "a closed prompt reads as none");
  BrowserTestUtils.removeTab(tab);
});

add_task(async function question_waits_for_the_gate_and_returns_the_first_waiting() {
  const { AgentGate } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  );
  Assert.equal(AgentGate.waiting.length, 0, "sanity: no question waits");
  let came = false;
  const waited = question().then((q) => {
    came = true;
    return q;
  });
  await TestUtils.waitForTick();
  Assert.ok(!came, "no question yet: it waits");
  const outcome = AgentGate.askFull("1234");
  const got = await waited;
  Assert.equal(got.id, AgentGate.waiting[0].id, "the first waiting question");
  // A yes, not a no: three noes in a row mute full-control questions (decision 18), and the
  // gate's state outlives this file when the suite runs in one browser.
  AgentGate.answer(got.id, { kind: "once" });
  Assert.ok((await outcome).allow, "the question is answered");
  AgentGate.disconnect("full");
});

add_task(async function connect_agent_turns_mcp_on_says_hello_and_tracks_the_client() {
  const { AgentGate } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
  );
  const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/mcp-ops.mjs",
  );
  const { VimmaControl } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
  );
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, false);
  const track: Client[] = [];
  try {
    const c = await connectAgent("helper-agent", {
      mcpOn: true,
      hello: { via: "example" },
      track,
    });
    Assert.ok(Services.prefs.getBoolPref(MCP_ENABLED_PREF), "mcpOn turns MCP on");
    Assert.deepEqual(track, [c], "the client is pushed onto track");
    await waitUntil(() => AgentGate.connections.length === 1, "the agent is connected");
    Assert.equal(AgentGate.connections[0].client, "helper-agent", "under the name given");
    Assert.equal(AgentGate.connections[0].via, "example", "with the hello's extras");
    const second = await connectAgent("second-agent");
    try {
      await waitUntil(() => AgentGate.connections.length === 2, "a second agent with defaults");
      Assert.deepEqual(track, [c], "no track: nothing is pushed");
    } finally {
      second.close();
    }
  } finally {
    for (const t of track) t.close();
    await waitUntil(() => AgentGate.connections.length === 0, "the agents are gone");
    Services.prefs.clearUserPref(MCP_ENABLED_PREF);
    await VimmaControl.settled();
  }
});
