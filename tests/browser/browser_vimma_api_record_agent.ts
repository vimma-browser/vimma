/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 46 to 53, decisions 29 to 36, and
// docs/security/23-recorded-apis.md RA14, docs/security/12-agents-mcp.md M94. An agent asks for a
// recording with `agent-api-record`: the start runs under a grant (agent-one-question row 23) and,
// without one, is asked each time with `y` and `n` only, and nothing is observed before the `y`;
// a no holds for the site; the checks refuse
// before anything is asked; the recording follows the agent across its tabs and does not stop
// with one; a stop asks nothing and ends only the caller's own recording; the recording ends
// with the connection, and a conversation's with its task.

"use strict";

/* global waitUntil, shownNoticeText, question -- from head.js */
/* global connectAgent -- from head_vimma_control.js */
/* global installShop, openShop, loadShopTab, shopCall, addShopTask, shopAgentContainer,
   withShopRecording, startShopRecording, shopStatusText, SHOP_PAGE, shopLog,
   holdShopReplies -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { AgentTabOwners, builtinHello, endRecordingOf, forgetAgentConnection, runAgentCommand } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { questionLine, isRecordAsk } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

const RUNS =
  "a recording already runs in Vimma: one runs at a time: wait for it to end, then call " +
  "vimma_api_record again";

/** An agent connection after its hello. */
const agentClient = (name = "shop-agent") => connectAgent(name);

/** A grant for `c`, made on a list of its tabs answered `a`. */
async function grant(c: Client) {
  const id = c.request("agent-tabs", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
}

/** The question's text. */
const textOf = (q: AskedQuestion) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

/**
 * The id `c` knows `tab` by, from its list of tabs (under a grant).
 */
async function idOf(c: Client, tab: MozTabbrowserTab) {
  const url = tab.linkedBrowser.currentURI.spec;
  const r = await c.call("agent-tabs", {});
  const tabs = (r.result?.tabs ?? []) as { id: string; url: string }[];
  const found = tabs.filter((t) => t.url === url);
  Assert.ok(found.length, `the agent sees ${url}`);
  return found[found.length - 1].id;
}

/**
 * The id `c`, which has no grant, knows `tab` by: its list of tabs, allowed once.
 */
async function idOfOnce(c: Client, tab: MozTabbrowserTab) {
  const url = tab.linkedBrowser.currentURI.spec;
  const asked = c.request("agent-tabs", {});
  AgentGate.answer((await question()).id, { kind: "once" });
  const tabs = ((await c.response(asked)).result?.tabs ?? []) as { id: string; url: string }[];
  const found = tabs.filter((t) => t.url === url);
  Assert.ok(found.length, `the agent sees ${url}`);
  return found[found.length - 1].id;
}

/**
 * Sends a start of `name` on `tab` and returns its request id.
 */
const start = (c: Client, tab: string, name: string = "shop") =>
  c.request("agent-api-record", { action: "start", name, tab });

/** The waiting start's own question, once there is one. */
async function startQuestion() {
  await waitUntil(() => AgentGate.waiting.some((q) => isRecordAsk(q)), "the start is asked");
  return AgentGate.waiting.find((q) => isRecordAsk(q)) as AskedQuestion;
}

const errorOf = (r: {
  result?: Record<string, unknown>;
  error?: { code: string; message: string };
}) => r.error?.message ?? "";

// docs/specs/agent-one-question.md row 23: under a grant the start runs without a question.
// Behaviours 50 to 53: the mark and the notice; a second tab observed and the first one's close
// stopping nothing; the stop asks nothing, gives the counts, and the same connection finds what
// was seen.
addShopTask(async function a_recording_starts_under_a_grant() {
  await installShop();
  await withShopRecording("", async () => {
    const c = await agentClient();
    await grant(c);
    const first = await openShop();
    const id = await idOf(c, first);

    const r = await c.response(start(c, id));
    Assert.equal(AgentGate.waiting.length, 0, "the start asked nothing under the grant");
    Assert.deepEqual(
      r.result,
      { recording: "shop", site: "example.com", state: "recording", minutes: 30, requests: 1000 },
      "the start says it runs, with its caps",
    );
    Assert.equal(ApiRecorder.running?.by !== null, true, "the agent's recording runs");
    Assert.equal(
      AgentGate.log.find((e) => e.tool === "vimma_api_record")?.outcome,
      "grant",
      "its :mcp log row says it ran under the grant",
    );
    await waitUntil(
      () =>
        shownNoticeText() ===
        "recording shop on example.com for shop-agent: :api record stop ends it",
      "the user is told which agent records",
    );
    await waitUntil(() => shopStatusText().includes("● rec shop 0"), "the mark shows");

    await shopCall(first, "product", [1]);
    const second = await openShop();
    await shopCall(second, "search", ["oat"]);
    BrowserTestUtils.removeTab(first);
    await shopCall(second, "basket");
    await shopCall(second, "metrics");
    await waitUntil(() => ApiRecorder.status()?.count === 3, "both tabs' requests are seen");
    await waitUntil(() => ApiRecorder.running?.telemetry === 1, "the metrics batch left out");
    Assert.ok(ApiRecorder.running, "the close of the first tab stopped nothing");

    const stop = await c.call("agent-api-record", { action: "stop" });
    Assert.equal(AgentGate.waiting.length, 0, "the stop asked nothing");
    // Behaviour 66: the writes left out as telemetry are counted apart.
    Assert.deepEqual(
      stop.result,
      {
        recording: "shop",
        site: "example.com",
        state: "stopped",
        operations: 3,
        excluded: 0,
        telemetry: 1,
      },
      "the stop gives the counts",
    );
    Assert.ok(!ApiRecorder.running, "it stopped");
    Assert.equal(ApiRecorder.seen("shop")?.reason, "agent", "its agent stopped it");
    const found = await c.call("agent-api-find", { service: "shop", query: "products" });
    Assert.ok(!found.error, `the same connection finds the seen list: ${errorOf(found)}`);
    const again = await c.call("agent-api-record", { action: "stop" });
    Assert.equal(
      (again.result as { reason?: string })?.reason,
      "agent",
      "a second stop says it had stopped already",
    );
    c.close();
  });
});

// Behaviour 48: without a grant the start is asked with who asks in front, `y` and `n` only, and
// nothing is observed before its `y`.
addShopTask(async function without_a_grant_the_start_asks_with_y_and_n_only() {
  await installShop();
  await withShopRecording("", async () => {
    const c = await agentClient();
    const first = await openShop();
    const asked = start(c, await idOfOnce(c, first));
    const q = await startQuestion();
    Assert.equal(
      textOf(q),
      '▲ shop-agent wants to record example.com as "shop". The site may not allow automated ' +
        "use and may restrict your account. Vimma keeps how its requests are built, and of their " +
        "values only fixed ones such as a store's id, which you see first.",
      "the question of :api record, with who asks in front",
    );
    Assert.equal(questionLine(q, { grantMinutes: 0 }).hint, "y record · n no");
    await shopCall(first, "session");
    Assert.strictEqual(ApiRecorder.running, null, "nothing is observed before the yes");
    // A grant, a count's grant or a mute answers nothing: only y and a no do.
    AgentGate.answer(q.id, { kind: "grant", minutes: 5 });
    AgentGate.answer(q.id, { kind: "mute" });
    AgentGate.answer(q.id, { kind: "more" });
    Assert.ok(
      AgentGate.waiting.some((x) => x.id === q.id),
      "a grant, a mute or an m leaves it waiting",
    );
    AgentGate.answer(q.id, { kind: "once" });
    Assert.equal((await c.response(asked)).result?.state, "recording", "the yes starts it");
    Assert.deepEqual(AgentGate.grants(), [], "and makes no grant");
    await c.call("agent-api-record", { action: "stop" });
    c.close();
  });
});

// Behaviour 52, with 57's test 1: an agent opens three of the store's search addresses, each in
// a new tab whose page searches as it loads, and stops at once, as an agent does after its last
// step. vimma_open hands back a page's elements before its search has its reply, here held by
// the shop as a slow server holds it, so the stop waits for the requests already sent: the
// search is seen, and the build header and the store each page sent are kept. A request sent
// after the stop is not observed, and the wait has a bound.
addShopTask(
  async function an_agents_stop_waits_for_the_searches_its_new_tabs_sent_as_they_loaded() {
    await installShop();
    await withShopRecording("", async () => {
      const c = await agentClient();
      await grant(c);
      const first = await openShop();
      const asked = start(c, await idOf(c, first));
      Assert.equal((await c.response(asked)).result?.state, "recording", "the agent records");

      await holdShopReplies("/api/store/search");
      try {
        const opens = ["oat", "rye", "tea"].map((q) =>
          c.request("agent-open", { url: `${SHOP_PAGE}?store=1&q=${q}`, elements: true }),
        );
        // The task's first page of the site asks, also under the grant.
        AgentGate.answer((await question()).id, { kind: "once" });
        for (const id of opens) {
          const r = await c.response(id);
          Assert.equal(r.error, undefined, "the agent opened a results page in a new tab");
        }
        await waitUntil(async () => {
          const log = await shopLog();
          return log.filter((e) => e.path === "/api/store/search").length === 3;
        }, "each page sent its search as it loaded, and waits for the reply");

        const recordRows = () => AgentGate.log.filter((e) => e.tool === "vimma_api_record").length;
        const rowsBefore = recordRows();
        const stopping = c.request("agent-api-record", { action: "stop" });
        // A second stop while the first waits shares its wait, and only the first ends it.
        const twice = c.request("agent-api-record", { action: "stop" });
        await waitUntil(
          () => !ApiRecorder.running || ApiRecorder.stopping,
          "the agent's stop came",
        );
        Assert.equal((await shopCall(first, "product", [2])).status, 200, "a read after the stop");
        await holdShopReplies("");
        const stop = (await c.response(stopping)).result as {
          operations?: number;
          excluded?: number;
        };
        Assert.equal(stop?.operations, 1, "the search is seen, and nothing sent after it");
        Assert.equal(stop?.excluded, 0, "and none of the searches is left out");
        Assert.strictEqual(ApiRecorder.running, null, "the recording stopped");
        const second = (await c.response(twice)).result as { operations?: number; reason?: string };
        Assert.equal(second?.reason, "agent", "the second stop says it had stopped already");
        Assert.equal(second?.operations, 1, "with the same counts");
        Assert.equal(recordRows(), rowsBefore + 1, "one row in the log for the two stops");
        Assert.deepEqual(
          (ApiRecorder.seen("shop") as { constants: unknown }).constants,
          { headers: [["X-Shop-Build", "25104"]], defaults: [["storeId", "K204"]], more: 0 },
          "the build header and the store, which each page sent as it loaded, are kept",
        );
      } finally {
        await holdShopReplies("");
        c.close();
      }

      // A reply that does not come within the bound is not waited for any longer.
      const d = await agentClient("shop-agent-2");
      await grant(d);
      const again = start(d, await idOf(d, first));
      Assert.equal((await d.response(again)).result?.state, "recording", "a second recording");
      ApiRecorder.limits.settleMs = 300;
      await holdShopReplies("/api/store/search");
      try {
        const before = (await shopLog()).length;
        const searching = shopCall(first, "storeSearch", ["oat"]);
        await waitUntil(
          async () => (await shopLog()).slice(before).some((e) => e.path === "/api/store/search"),
          "the search waits for its reply",
        );
        const stop = (await d.call("agent-api-record", { action: "stop" })).result as {
          operations?: number;
        };
        Assert.equal(stop?.operations, 0, "the stop went ahead without the reply");
        Assert.strictEqual(ApiRecorder.running, null, "and the recording stopped");
        await holdShopReplies("");
        Assert.equal((await searching).status, 200, "the page got its reply later");
      } finally {
        await holdShopReplies("");
        d.close();
      }
    });
  },
);

// Behaviour 49: an `n` is a tool error, and a second start for the site is refused with no
// question until the connection ends; the fourth start in a minute is `busy`.
addShopTask(async function a_no_holds_for_the_site_and_starts_are_counted() {
  await installShop();
  await withShopRecording("", async () => {
    // Without a grant, where the start is asked.
    const c = await agentClient();
    const tab = await openShop();
    const id = await idOfOnce(c, tab);
    const asked = start(c, id);
    AgentGate.answer((await startQuestion()).id, { kind: "deny" });
    const no = await c.response(asked);
    Assert.equal(no.error?.code, "denied");
    Assert.equal(
      errorOf(no),
      "the user said no to recording example.com: do the task without a recording; the user " +
        "can start one with :api record <name>",
    );
    const again = await c.call("agent-api-record", { action: "start", name: "shop", tab: id });
    Assert.equal(AgentGate.waiting.length, 0, "nothing is asked again");
    Assert.equal(errorOf(again), errorOf(no), "the no holds for the site");
    const third = await c.call("agent-api-record", { action: "start", name: "shop", tab: id });
    Assert.equal(errorOf(third), errorOf(no));
    const fourth = await c.call("agent-api-record", { action: "start", name: "shop", tab: id });
    Assert.equal(fourth.error?.code, "denied");
    Assert.equal(fourth.error?.reason, "busy", "the fourth start in a minute is busy");
    Assert.strictEqual(ApiRecorder.running, null, "nothing records");
    c.close();

    // A new connection starts again (decision 33).
    const d = await agentClient("shop-agent-2");
    const asked2 = start(d, await idOfOnce(d, tab));
    AgentGate.answer((await startQuestion()).id, { kind: "deny" });
    Assert.equal((await d.response(asked2)).error?.code, "denied");
    d.close();
  });
});

// Behaviour 47: each refusal before anything is asked; without a grant, a start while a
// recording runs asks the question of any command first, and its no holds for the site.
addShopTask(async function the_refusals_come_before_the_question() {
  await installShop();
  await withShopRecording('[mcp]\napi_propose = "off"\n', async () => {
    const c = await agentClient();
    await grant(c);
    const tab = await openShop();
    const id = await idOf(c, tab);
    const off = await c.call("agent-api-record", { action: "start", name: "shop", tab: id });
    Assert.ok(/proposals are off/.test(errorOf(off)), "api_propose off refuses a start");
    Assert.equal(AgentGate.waiting.length, 0);
    c.close();
  });
  await withShopRecording("", async () => {
    const c = await agentClient();
    await grant(c);
    const shop = await openShop();
    const notMine = await c.call("agent-api-record", {
      action: "start",
      name: "shop",
      tab: "99999999",
    });
    Assert.equal(notMine.error?.code, "invalid-args", "a tab that is not the agent's");
    // An http page: HTTPS-First would upgrade it, which the user's own setting decides.
    await SpecialPowers.pushPrefEnv({ set: [["dom.security.https_first", false]] });
    const plain = await loadShopTab(
      shopAgentContainer(),
      SHOP_PAGE.replace("https://example.com", "http://example.com"),
    );
    const http = await c.call("agent-api-record", {
      action: "start",
      name: "shop",
      tab: await idOf(c, plain),
    });
    Assert.equal(errorOf(http), "the page is not https: only https is recorded");
    BrowserTestUtils.removeTab(plain);
    await SpecialPowers.popPrefEnv();
    Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");

    // The user's own recording runs: one at a time, and its name and site stay unsaid.
    await startShopRecording(shop, "mine");
    const busy = await c.call("agent-api-record", {
      action: "start",
      name: "shop",
      tab: await idOf(c, shop),
    });
    Assert.equal(errorOf(busy), RUNS);
    const stopNone = await c.call("agent-api-record", { action: "stop" });
    Assert.equal(
      errorOf(stopNone),
      "no recording that you started runs: start one with vimma_api_record",
    );
    Assert.equal(ApiRecorder.running?.name, "mine", "the user's recording runs on");
    c.close();

    // A refusal that does not depend on the recording comes first, with no question (RA8).
    const e = await agentClient("ungranted-probe");
    await SpecialPowers.pushPrefEnv({ set: [["dom.security.https_first", false]] });
    const plain2 = await loadShopTab(
      shopAgentContainer(),
      SHOP_PAGE.replace("https://example.com", "http://example.com"),
    );
    const tabs2 = e.request("agent-tabs", {});
    AgentGate.answer((await question()).id, { kind: "once" });
    const listed = ((await e.response(tabs2)).result?.tabs ?? []) as { id: string; url: string }[];
    const plainId = listed.filter((t) => t.url.startsWith("http:")).pop()?.id;
    const http2 = await e.call("agent-api-record", {
      action: "start",
      name: "shop",
      tab: plainId as string,
    });
    Assert.equal(errorOf(http2), "the page is not https: only https is recorded");
    Assert.equal(AgentGate.waiting.length, 0, "asked nothing, although a recording runs");
    BrowserTestUtils.removeTab(plain2);
    await SpecialPowers.popPrefEnv();
    e.close();

    // Without a grant: the question every command asks comes first, and its no holds.
    const d = await agentClient("ungranted");
    const tabs = d.request("agent-tabs", {});
    AgentGate.answer((await question()).id, { kind: "once" });
    const list = (await d.response(tabs)).result?.tabs as { id: string; url: string }[];
    const shopId = list.filter((t) => t.url === shop.linkedBrowser.currentURI.spec).pop()?.id;
    const first = start(d, shopId as string);
    const m1 = await question();
    Assert.ok(!isRecordAsk(m1), "the question of any command, not the start's own");
    AgentGate.answer(m1.id, { kind: "once" });
    Assert.equal(errorOf(await d.response(first)), RUNS, "said only after that question");
    const second = start(d, shopId as string);
    AgentGate.answer((await question()).id, { kind: "deny" });
    Assert.equal((await d.response(second)).error?.reason, "user");
    const third = await d.call("agent-api-record", {
      action: "start",
      name: "shop",
      tab: shopId as string,
    });
    Assert.equal(AgentGate.waiting.length, 0, "after that no, nothing is asked");
    Assert.ok(errorOf(third).startsWith("the user said no to recording example.com"));
    d.close();
  });
});

// Behaviour 48, M8: a tab that moved to another site while the question waited records nothing.
addShopTask(async function a_tab_that_left_the_site_while_asked_records_nothing() {
  await installShop();
  await withShopRecording("", async () => {
    // Without a grant, where the start is asked.
    const c = await agentClient();
    const tab = await openShop();
    const asked = start(c, await idOfOnce(c, tab));
    const q = await startQuestion();
    const elsewhere = SHOP_PAGE.replace("https://example.com", "https://example.org");
    BrowserTestUtils.startLoadingURIString(tab.linkedBrowser, elsewhere);
    await BrowserTestUtils.browserLoaded(tab.linkedBrowser, { wantLoad: elsewhere });
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(asked);
    Assert.equal(r.error?.code, "failed");
    Assert.ok(
      /, so nothing was recorded: call vimma_api_record again, or do the task on the site's pages$/.test(
        errorOf(r),
      ),
      errorOf(r),
    );
    Assert.strictEqual(ApiRecorder.running, null, "nothing records");
    Assert.equal(ApiRecorder.seen("shop"), null, "and no seen list was left");
    await waitUntil(
      () => shownNoticeText().startsWith("recording shop did not start: the tab is on example.org"),
      "the user is told it did not start",
    );
    c.close();
  });
});

// Behaviours 51 and 52: the connection's close stops it with the notice; `:mcp revoke` does not;
// `:api record stop` and a cap end it, and the agent's stop then says why.
addShopTask(async function how_an_agents_recording_ends() {
  await installShop();
  await withShopRecording("[mcp]\nrecord_max_minutes = 1\n", async () => {
    const running = async (name: string) => {
      const c = await agentClient(name);
      await grant(c);
      const tab = await openShop();
      const asked = start(c, await idOf(c, tab));
      Assert.equal((await c.response(asked)).result?.state, "recording");
      return { c, tab };
    };

    const one = await running("closes");
    AgentGate.revoke();
    Assert.ok(ApiRecorder.running, ":mcp revoke does not stop it");
    one.c.close();
    await waitUntil(
      () =>
        shownNoticeText() ===
        "recording shop stopped, its agent disconnected: no operation seen · nothing to keep",
      "the connection's close stops it with its notice",
    );
    // Decision 72: a recording that saw nothing leaves no seen list.
    Assert.equal(ApiRecorder.seen("shop"), null, "nothing waits");

    const two = await running("user-stops");
    ApiRecorder.stop("command");
    const told = await two.c.call("agent-api-record", { action: "stop" });
    Assert.equal(
      (told.result as { reason?: string })?.reason,
      "command",
      "the user's stop is told to the agent",
    );
    two.c.close();

    // A minute of record_max_minutes lasts 200 ms from here: the next recording's time cap.
    ApiRecorder.limits.minuteMs = 200;
    const three = await running("capped");
    await waitUntil(() => !ApiRecorder.running, "the time cap stops it");
    const capped = await three.c.call("agent-api-record", { action: "stop" });
    Assert.equal(
      (capped.result as { reason?: string })?.reason,
      "time",
      "a stop after the cap gives the reason",
    );
    three.c.close();
  });
});

// Behaviour 51, decision 32: a conversation's recording observes its own container's tabs and
// ends when its task ends.
addShopTask(async function a_conversations_recording_ends_with_its_task() {
  await installShop();
  await withShopRecording("", async () => {
    const conn = "builtin:api-record-agent";
    const uid = Services.uuid.generateUUID().toString().slice(1, -1);
    const state: Parameters<typeof builtinHello>[1] = {};
    builtinHello(conn, state, { client: "built-in · groceries" });
    AgentTabOwners.storedId(conn, uid);
    AgentGate.grantConnection(conn);
    AgentGate.task(conn, true);
    const userContextId = WorkspaceStore.createConversationContainer(uid);
    try {
      const tab = await openShop({ userContextId });
      AgentTabOwners.give(tab, conn);
      const tabs = (
        (await runAgentCommand(conn, state, "agent-tabs", {})) as { tabs: { id: string }[] }
      ).tabs;
      const asked = runAgentCommand(conn, state, "agent-api-record", {
        action: "start",
        name: "shop",
        tab: tabs[tabs.length - 1].id,
      });
      Assert.equal((await asked).state, "recording", "its task's grant starts it unasked");
      await shopCall(tab, "product", [1]);
      await waitUntil(
        () => ApiRecorder.status()?.count === 1,
        "its own container's request is seen",
      );
      endRecordingOf(conn, "task-ended");
      await waitUntil(
        () =>
          shownNoticeText() ===
          "recording shop stopped, its agent's task ended: 1 operation seen · not kept yet: " +
            "ask an agent to use shop, or pick them in :api (Enter, p) · it waits 7 days",
        "the task's end stops it",
      );
      const told = (await runAgentCommand(conn, state, "agent-api-record", { action: "stop" })) as {
        reason?: string;
      };
      Assert.equal(told.reason, "task-ended");
    } finally {
      AgentGate.task(conn, false);
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      await WorkspaceStore.deleteConversationContainer(uid);
    }
  });
});
