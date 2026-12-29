/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 26, 28 and 36 to 40, decisions 22 to 24
// (security M89, RA10). Under a grant, `m` on the question of a single write of the kept fixture
// shop (head_vimma_api_record.js, its shopping list, whose writes need no derived value) sends
// it and lets the next 50 writes of that operation, shaped like it, from the same connection and
// container, run without a question: each one a log row, a notice and a status bar count,
// counted towards the day's cap and sent a second after the one before. Another operation,
// another shape, another caller and another container ask; the allowance ends with a covered
// write that fails, a stale mark, a cookie that went and a change of the service's file, and a
// covered write over the day's cap is `busy` and leaves it. Behaviour 29: a write whose 2xx
// reply marks its operation stale says that the change was made.

"use strict";

/* global waitUntil, runCommandLine, shownNoticeText -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, shopAgentContainer, signInShop, signOutShop,
   shopDescription, withShopRecording, addShopTask, setShopDrift -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

// Every write of the shop is sent a second after the one before (behaviour 28).
requestLongerTimeout(4);

const { AppConstants } = ChromeUtils.importESModule("resource://gre/modules/AppConstants.sys.mjs");
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { AgentUi } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/agent-ui.mjs");
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { failureText, PAY_WAITING } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-results.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

const ADD = "post-api-list-items";
const PATCH = "patch-api-list-items-p1";
const GRAPHQL = "mutation-AddToList";
const ONLY = ["get-api-basket", ADD, PATCH, GRAPHQL];
const URL_ADD = "https://example.com/api/list/items";

/** The session-only denies a recorded call leaves on the shop's origin, in any container. */
function clearDenies() {
  for (const p of Services.perms.all) {
    if (
      ["loopback-network", "local-network"].includes(p.type) &&
      p.principal.originNoSuffix === SHOP_ORIGIN
    ) {
      Services.perms.removePermission(p);
    }
  }
}
registerCleanupFunction(clearDenies);

/**
 * The shop kept with the list's writes, writes on, and `lines` more of its file, for `task`;
 * afterwards every grant, allowance, count and mark is gone.
 */
async function withListShop(
  {
    config = "",
    lines = "",
    unknown = false,
  }: { config?: string; lines?: string; unknown?: boolean },
  task: (paths: { toml: string }) => Promise<void>,
) {
  await withShopRecording(config, async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    // The rates hold for every agent across tasks (agent-apis behaviour 47): each task starts
    // with none counted, so that the writes of the tasks before cannot fill a minute's rate.
    ApiHost.rates.clear();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(shopDescription({ list: true, unknown })),
    );
    const toml = PathUtils.join(folder, "shop.toml");
    await IOUtils.writeUTF8(
      toml,
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = [${ONLY.map((id) => `"${id}"`).join(", ")}]\nwrite = true\n${lines}`,
    );
    await ConfigHost.reload();
    Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept shop is in force");
    try {
      await task({ toml });
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await setShopDrift("off");
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/**
 * An agent connection after its hello, under a grant made on a find answered `a`.
 * @param session its `vimma-ctl mcp` process's, for a grant kept across a reconnect
 */
async function grantedAgent(session?: string, { ctl = false } = {}) {
  const c = new Client(VimmaControl.port as number);
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", {
    client: { name: "shop-agent" },
    ...(session ? { session } : {}),
    // A vimma-ctl of this version, which is told a busy denial's retryAfter.
    ...(ctl ? { via: "example", ctl: AppConstants.MOZ_APP_VERSION_DISPLAY } : {}),
  });
  const id = c.request("agent-api-find", {});
  await waitUntil(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
  const call = async (args: Record<string, unknown>) => {
    const r = await c.call("agent-api-call", { service: "shop", ...args });
    if (r.error) throw Object.assign(new Error(r.error.message), r.error);
    return r.result as { status: number };
  };
  return { c, call, conn: connOf };
}

/** The gate's connection id of the one MCP agent of a task, read from its grant. */
function connOf() {
  const g = AgentGate.grants().find((x) => x.label?.client === "shop-agent");
  Assert.ok(g, "the agent holds a grant");
  return (g as { conn: number | string }).conn;
}

/**
 * A conversation of the built-in agent with its own container, signed in to the shop as `user`
 * and under a grant; `close` forgets it and deletes its container.
 */
async function conversation(name: string, user: string) {
  const conn = `builtin:api-record-allowance-${name}`;
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  const state: Parameters<typeof builtinHello>[1] = {};
  builtinHello(conn, state, { client: `built-in · ${name}` });
  AgentTabOwners.storedId(conn, uid);
  AgentGate.grantConnection(conn);
  const userContextId = WorkspaceStore.createConversationContainer(uid);
  await signInShop(userContextId, user);
  return {
    conn,
    userContextId,
    call: (args: Record<string, unknown>) =>
      runAgentCommand(conn, state, "agent-api-call", { service: "shop", ...args }) as Promise<{
        status: number;
      }>,
    async close() {
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(userContextId);
      await WorkspaceStore.deleteConversationContainer(uid);
    },
  };
}

/** A write of the list's `product`. */
const add = (product: number, quantity: number = 1) => ({
  operation: ADD,
  body: { product, quantity },
});

/** The waiting question of `conn`, once there is one. */
async function questionOf(conn: number | string) {
  await waitUntil(() => AgentGate.waiting.some((q) => q.conn === conn), "a question waits");
  return AgentGate.waiting.find((q) => q.conn === conn) as AskedQuestion;
}

/**
 * Sends `pending`'s call, answers its question `kind` and returns what came back (nothing after
 * a no, which the call is refused by).
 */
async function answered(
  conn: number | string,
  pending: Promise<{ status: number }>,
  kind: "more" | "once" | "deny",
) {
  const q = await questionOf(conn);
  AgentGate.answer(
    q.id,
    kind === "more" ? { kind: "more" } : kind === "once" ? { kind: "once" } : { kind: "deny" },
  );
  if (kind === "deny") {
    await Assert.rejects(pending, /denied/, "a no refuses the call");
    return { q, r: null };
  }
  return { q, r: (await pending) as { status: number } };
}

/**
 * A call of `caller` that must run without a question.
 */
async function unasked(
  caller: { call: (args: Record<string, unknown>) => Promise<{ status: number }> },
  args: Record<string, unknown>,
) {
  const before = AgentGate.waiting.length;
  const r = await caller.call(args);
  Assert.equal(AgentGate.waiting.length, before, "it ran without a question");
  return r;
}

/** The allowances in force, as `service operation left`. */
const allowances = () =>
  AgentGate.writeAllowances().map((a) => {
    const d = a.data as { service: string; op: string };
    return `${d.service} ${d.op} ${a.left} left`;
  });

const hintOf = (q: AskedQuestion) => questionLine(q, { grantMinutes: 0 }).hint;

/** The times the parent opened channels to the list's writes, on the monotonic clock. */
function listOpens() {
  const times: number[] = [];
  const observer = (subject: nsISupports) => {
    const channel = subject.QueryInterface(Ci.nsIChannel) as nsIChannel;
    if (channel.URI.spec.startsWith(URL_ADD)) times.push(ChromeUtils.now());
  };
  Services.obs.addObserver(observer, "http-on-opening-request");
  return {
    times,
    stop: () => Services.obs.removeObserver(observer, "http-on-opening-request"),
  };
}

// Behaviours 36 and 40: `m` sends the write and the next writes of the operation run unasked,
// each a log row, a notice and a status bar count, counted towards the day's cap and sent a
// second after the one before; the 51st covered write is the last, and the next asks.
addShopTask(async function m_sends_the_write_and_the_next_writes_run_unasked() {
  await withListShop({}, async () => {
    const start = Date.now();
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    const opens = listOpens();
    try {
      const { q, r } = await answered(conn, agent.call(add(1, 2)), "more");
      Assert.equal(
        hintOf(q),
        "y send it · m this and 50 more to this address, any values · n stop · :mcp request shows it whole",
      );
      Assert.equal(r?.status, 200, "m sends the write it was pressed on");
      await waitUntil(() => shownNoticeText().includes("without asking"), "m says what it allows");
      Assert.equal(
        shownNoticeText(),
        `allowed shop POST ${URL_ADD} and 50 more to this address, any values, with the agent ` +
          "workspace's sign-in on example.com, without asking, until the grant ends " +
          "(ctrl+b shift+a ends it)",
      );
      Assert.equal((await unasked(agent, add(2))).status, 200);
      Assert.equal((await unasked(agent, add(3, 4))).status, 200);
      await waitUntil(
        () => shownNoticeText() === `shop POST ${URL_ADD} product 3, quantity 4 (allowed, 2 of 50)`,
        "each covered write is a notice with its fields and its number",
      );
      Assert.equal(AgentUi.status()?.allowance, "▲ shop 48 more writes");
      const rows = AgentGate.log.filter(
        (e: GateLogRow) =>
          e.at >= start && e.tool === "vimma_api_call" && e.outcome === "allowance",
      );
      Assert.deepEqual(
        rows.map((e: GateLogRow) => [e.detail, e.why]),
        [
          [`shop POST ${URL_ADD}  product 3, quantity 4`, "writes of post-api-list-items, 2 of 50"],
          [`shop POST ${URL_ADD}  product 2, quantity 1`, "writes of post-api-list-items, 1 of 50"],
        ],
        "a row each, with its method, whole address and body",
      );
      Assert.deepEqual(
        (await shopLog()).map((e) => [e.user, e.body]),
        [
          ["ann", '{"product":1,"quantity":2}'],
          ["ann", '{"product":2,"quantity":1}'],
          ["ann", '{"product":3,"quantity":4}'],
        ],
      );
      // Behaviours 28 and 40: a second between the channels, and the writes counted.
      Assert.equal(opens.times.length, 3);
      for (let i = 1; i < opens.times.length; i++) {
        const gap = (opens.times[i] as number) - (opens.times[i - 1] as number);
        Assert.greaterOrEqual(gap, 990, `write ${i + 1} opened a second after the one before`);
      }
      let kept: { shop?: { writes: unknown[] } } = {};
      await waitUntil(async () => {
        kept = await IOUtils.readJSON(
          PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-calls.json"),
        ).catch(() => ({}));
        return kept.shop?.writes.length === 3;
      }, "the writes are counted");
      // The 50th covered write is the last: 46 more are taken from the gate, one more is sent.
      const held = AgentGate.writeAllowances().find((a) => a.conn === conn);
      for (let i = 0; i < 46; i++) AgentGate.takeWrite(conn, (held as { key: string }).key);
      Assert.deepEqual(allowances(), ["shop post-api-list-items 2 left"]);
      await unasked(agent, add(4));
      await unasked(agent, add(5));
      Assert.deepEqual(allowances(), [], "the allowance is spent");
      const next = await answered(conn, agent.call(add(6)), "deny");
      Assert.ok((next.q.what as { more?: unknown }).more, "the next asks, with m");
    } finally {
      opens.stop();
    }
    agent.c.close();
  });
});

// Decision 50: a pay question says how many writes a standing allowance ran on its site under
// the grant; one on another site says none, and a count the caller's data holds is not shown.
addShopTask(async function the_pay_question_counts_the_writes_run_under_m_on_its_site() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    await answered(conn, agent.call(add(1)), "more");
    await unasked(agent, add(2));
    await unasked(agent, add(3));
    const payAsked = async (pay: Record<string, unknown>) => {
      const pending = AgentGate.request(conn, "vimma_activate", { pay }, { always: true });
      const q = await questionOf(conn);
      // A yes, so that the noes of three questions in a row do not mute the agent.
      AgentGate.answer(q.id, { kind: "once" });
      await pending;
      return q;
    };
    const q = await payAsked({ text: "Pay", site: "www.example.com" });
    Assert.equal((q.what as { pay: { underM?: number } }).pay.underM, 2);
    Assert.stringContains(
      questionLine(q, { grantMinutes: 0 })
        .parts.map((p) => p.text)
        .join(""),
      ' wants to pay: "Pay" on www.example.com · 2 writes ran under m',
    );
    // A count in the caller's data is replaced by the gate's.
    const forged = await payAsked({ text: "Pay", site: "example.com", underM: 99 });
    Assert.equal((forged.what as { pay: { underM?: number } }).pay.underM, 2);
    // A payment provider's frame of another site names the shop's count, its tab's.
    const framed = await payAsked({ text: "Pay", site: "pay.example.org", top: "www.example.com" });
    Assert.equal((framed.what as { pay: { underM?: number } }).pay.underM, 2);
    // A host written with its trailing dot is the same site.
    const dotted = await payAsked({ text: "Pay", site: "www.example.com." });
    Assert.equal((dotted.what as { pay: { underM?: number } }).pay.underM, 2);
    // A payment on another site names the writes and the site they ran on.
    const other = await payAsked({ text: "Pay", site: "shop.example.org", underMOn: "x.test" });
    Assert.deepEqual(
      (other.what as { pay: Record<string, unknown> }).pay,
      { text: "Pay", site: "shop.example.org", underM: 2, underMOn: "example.com" },
      "another site's question names the site of the writes, whatever the caller's data said",
    );
    Assert.stringContains(
      questionLine(other, { grantMinutes: 0 })
        .parts.map((p) => p.text)
        .join(""),
      " on shop.example.org · 2 writes ran under m on example.com",
    );
    agent.c.close();
  });
});

// Decision 50: while a pay question waits, a write the allowance would cover asks instead, so
// that the count the question shows is the count when the user answers.
addShopTask(async function a_write_while_the_pay_question_waits_asks() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    await answered(conn, agent.call(add(1)), "more");
    await unasked(agent, add(2));
    const pay = { text: "Pay", site: "www.example.com" };
    const paying = AgentGate.request(conn, "vimma_activate", { pay }, { always: true });
    const q = await questionOf(conn);
    const write = agent.call(add(3));
    await waitUntil(() => AgentGate.waiting.length === 2, "the write asks behind the pay question");
    AgentGate.answer(q.id, { kind: "deny" });
    await paying;
    const wq = await questionOf(conn);
    AgentGate.answer(wq.id, { kind: "once" });
    Assert.equal((await write).status, 200);
    await unasked(agent, add(4));
    agent.c.close();
  });
});

// Decision 50: a covered write already taken that waits for its turn of the pace when a pay
// question comes is not sent while the question waits: it is refused as busy and gives its
// count back, so that the question's count stays the count when the user answers.
addShopTask(async function a_covered_write_waiting_at_the_pace_is_held_by_a_pay_question() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent(undefined, { ctl: true });
    const conn = agent.conn();
    await answered(conn, agent.call(add(1)), "more");
    // Two covered writes at once: both take their count, and wait for the pace's turn.
    const waits: unknown[] = [];
    const messages: string[] = [];
    const outcome = (e: { reason?: string; message: string; retryAfter?: unknown }) => {
      if (e.reason === "busy") {
        waits.push(e.retryAfter);
        messages.push(e.message);
      }
      return e.reason ?? e.message;
    };
    const two = agent.call(add(2)).then(() => "sent", outcome);
    const three = agent.call(add(3)).then(() => "sent", outcome);
    await waitUntil(() => allowances()[0] === "shop post-api-list-items 48 left", "both taken");
    const pay = { text: "Pay", site: "www.example.com" };
    const paying = AgentGate.request(conn, "vimma_activate", { pay }, { always: true });
    const q = await questionOf(conn);
    const outcomes = await Promise.all([two, three]);
    Assert.ok(outcomes.includes("busy"), `a write waiting at the pace was held: ${outcomes}`);
    const held = outcomes.filter((o) => o === "busy").length;
    // retryAfter is in milliseconds: the held write is called back in about five seconds.
    Assert.deepEqual(waits, Array(held).fill(5000), "the held write waits five seconds");
    // The hold is known by its message, in both agents' words: a question waits, not a rate.
    Assert.deepEqual(messages, Array(held).fill(PAY_WAITING), "held by the pay question");
    Assert.equal(
      failureText({ kind: "denied", reason: "busy", message: messages[0], retryAfterMs: 5000 }),
      "The user is answering a payment question in Vimma, so this write was not sent (the " +
        "standing allowance still covers it): call it again in 5 s.",
      "the agent is told the user is answering a payment question",
    );
    Assert.equal(
      (q.what as { pay: { underM?: number } }).pay.underM,
      outcomes.length - held || undefined,
      "the question counts only what went out",
    );
    Assert.equal((await shopLog()).length, 1 + outcomes.length - held, "nothing more was sent");
    Assert.deepEqual(allowances(), [`shop post-api-list-items ${48 + held} left`], "given back");
    AgentGate.answer(q.id, { kind: "once" });
    await paying;
    await unasked(agent, add(4));
    agent.c.close();
  });
});

/**
 * A pay question of `conn` answered y, and the count it showed.
 */
async function payCount(conn: number | string) {
  const pending = AgentGate.request(
    conn,
    "vimma_activate",
    { pay: { text: "Pay", site: "www.example.com" } },
    { always: true },
  );
  const q = await questionOf(conn);
  AgentGate.answer(q.id, { kind: "once" });
  await pending;
  return (q.what as { pay: { underM?: number } }).pay.underM;
}

// Decision 50: an MCP agent's count lasts while its connection does, through the end of its
// grant, a new grant and a revoke, since the pay question asks all the same.
addShopTask(async function the_count_outlasts_the_grant_and_a_new_one() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    await answered(conn, agent.call(add(1)), "more");
    await unasked(agent, add(2));
    AgentGate.endGrant(conn);
    Assert.equal(await payCount(conn), 1, "after the grant ended");
    const id = agent.c.request("agent-api-find", {});
    const fq = await questionOf(conn);
    AgentGate.answer(fq.id, { kind: "grant", minutes: null });
    await agent.c.response(id);
    Assert.equal(await payCount(conn), 1, "under the next grant");
    AgentGate.revoke();
    Assert.equal(await payCount(conn), 1, "after a revoke");
    agent.c.close();
  });
});

// Decision 50: a conversation's count is its task's: a message sent while the task runs keeps
// it, and the next task starts a count of its own.
addShopTask(async function a_conversation_counts_the_writes_of_its_task() {
  await withListShop({}, async () => {
    const one = await conversation("count", "bob");
    try {
      AgentGate.task(one.conn, true);
      await answered(one.conn, one.call(add(1)), "more");
      await unasked(one, add(2));
      await unasked(one, add(3));
      // A message sent while the task runs grants the conversation again (applyGrant).
      AgentGate.grantConnection(one.conn);
      Assert.equal(await payCount(one.conn), 2, "kept through the message");
      AgentGate.task(one.conn, false);
      AgentGate.task(one.conn, true);
      Assert.equal(await payCount(one.conn), undefined, "the next task starts at none");
      AgentGate.task(one.conn, false);
    } finally {
      await one.close();
    }
  });
});

// Decision 50: a covered write refused before it was sent is not counted.
addShopTask(async function a_covered_write_not_sent_is_not_counted() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    await answered(conn, agent.call(add(1)), "more");
    signOutShop(shopAgentContainer());
    await Assert.rejects(agent.call(add(2)), /sign in on the site's page/);
    Assert.equal(await payCount(conn), undefined, "nothing went out under m");
    agent.c.close();
  });
});

/** A `vimma-ctl mcp` process's session id, as control.mjs takes it. */
const SESSION = "0123456789abcdef".repeat(2);

// Decision 50: the count lasts while the grant does, across the reconnect of the same session.
addShopTask(async function the_count_is_kept_when_the_session_reconnects() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent(SESSION);
    await answered(agent.conn(), agent.call(add(1)), "more");
    await unasked(agent, add(2));
    await unasked(agent, add(3));
    agent.c.close();
    const again = new Client(VimmaControl.port as number);
    await again.handshake({ protocol: 2, role: "agent" });
    await again.call("agent-hello", { client: { name: "shop-agent" }, session: SESSION });
    await waitUntil(
      () => AgentGate.grants().some((g) => g.label?.client === "shop-agent"),
      "regrant",
    );
    const conn = connOf();
    const pending = AgentGate.request(
      conn,
      "vimma_activate",
      { pay: { text: "Pay", site: "www.example.com" } },
      { always: true },
    );
    const q = await questionOf(conn);
    Assert.equal((q.what as { pay: { underM?: number } }).pay.underM, 2);
    AgentGate.answer(q.id, { kind: "once" });
    await pending;
    again.close();
  });
});

// Decision 49: a covered write keeps the kind of each value of the one asked; a quantity far
// above the one asked asks as any write does, and the allowance stays for those within it.
addShopTask(async function a_quantity_far_above_the_one_asked_asks() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    await answered(conn, agent.call(add(1, 2)), "more");
    await unasked(agent, add(2, 4));
    const far = await answered(conn, agent.call(add(3, 50)), "once");
    Assert.ok(far.q, "a quantity of 50 after one of 2 asks");
    const flipped = await answered(
      conn,
      agent.call({ operation: ADD, body: { product: 4, quantity: "two" } }),
      "once",
    );
    Assert.ok(flipped.q, "a number that became text asks");
    Assert.deepEqual(allowances(), ["shop post-api-list-items 49 left"], "it stayed as it was");
    await unasked(agent, add(5, 1));
    agent.c.close();
  });
});

// Behaviour 38: a write of another operation, or with another body field, asks and the allowance
// stays; a second conversation's and an MCP agent's writes of the same operation ask.
addShopTask(async function another_operation_shape_or_caller_asks() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const one = await conversation("one", "bob");
    const two = await conversation("two", "cy");
    try {
      await answered(one.conn, one.call(add(1)), "more");
      Assert.deepEqual(allowances(), ["shop post-api-list-items 50 left"]);
      // Another body: the same operation without quantity is shaped otherwise.
      const fewer = await answered(
        one.conn,
        one.call({ operation: ADD, body: { product: 2 } }),
        "once",
      );
      Assert.ok(fewer.q, "another body asks");
      // Another operation asks, and offers its own m with its free argument.
      const patch = one.call({ operation: PATCH, args: { p1: 1 }, body: { quantity: 3 } });
      const pq = await questionOf(one.conn);
      Assert.equal(
        hintOf(pq),
        "y send it · m this and 50 more to this address with any last id, any values · n stop · " +
          ":mcp request shows it whole",
      );
      AgentGate.answer(pq.id, { kind: "once" });
      Assert.equal((await patch).status, 200);
      // A second conversation, and an MCP agent, ask for the same operation.
      await answered(two.conn, two.call(add(3)), "once");
      const agent = await grantedAgent();
      await answered(agent.conn(), agent.call(add(4)), "once");
      Assert.deepEqual(allowances(), ["shop post-api-list-items 50 left"], "it stayed as it was");
      // The conversation's own covered write goes on, with its own sign-in.
      await unasked(one, add(5));
      Assert.deepEqual(
        (await shopLog()).map((e) => e.user),
        ["bob", "bob", "bob", "cy", "ann", "bob"],
      );
      agent.c.close();
    } finally {
      await one.close();
      await two.close();
    }
  });
});

// Behaviour 39: a covered write that fails ends the allowance: a 422, a GraphQL reply with
// `errors` and status 200, a reply that is not JSON, and the refusal of a container whose cookies
// went; the next write asks again.
addShopTask(async function a_covered_write_that_fails_ends_the_allowance() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const conn = agent.conn();
    /**
     * Gives `m` on `args`, then sends `covered`, whose reply has `status` and ends it.
     */
    const ends = async (
      args: Record<string, unknown>,
      covered: Record<string, unknown>,
      status: number,
    ) => {
      await answered(conn, agent.call(args), "more");
      Assert.equal(allowances().length, 1, "allowed");
      const before = AgentGate.waiting.length;
      Assert.equal((await agent.call(covered)).status, status, "the covered write was sent");
      Assert.equal(AgentGate.waiting.length, before, "without a question");
      Assert.deepEqual(allowances(), [], "its reply ended it");
    };
    // A 422, and a GraphQL reply with `errors` and status 200, for a product the shop does not
    // have; 10 stays within the bound a small number keeps (decision 49), so it is covered.
    await ends(add(1), add(10), 422);
    await ends(
      { operation: GRAPHQL, body: { product: 1, quantity: 1 } },
      { operation: GRAPHQL, body: { product: 10, quantity: 1 } },
      200,
    );
    // The refusal of a container whose cookies went.
    await answered(conn, agent.call(add(2)), "more");
    signOutShop(shopAgentContainer());
    await Assert.rejects(
      agent.call(add(3)),
      /sign in on the site's page in the agent workspace first/,
    );
    Assert.deepEqual(allowances(), [], "a cookie that went ended it");
    // A reply that is not JSON, which marks the operation stale too.
    await signInShop(shopAgentContainer(), "ann");
    await answered(conn, agent.call(add(4)), "more");
    await setShopDrift("html", { path: "/api/list" });
    await Assert.rejects(agent.call(add(5)), /no longer matches the site/);
    Assert.deepEqual(allowances(), [], "a reply that is not JSON ended it");
    agent.c.close();
  });
});

// Behaviour 29: a write the site answered with a 2xx JSON reply was made, also when the reply
// marks the operation stale, and the tool error says so, so that the agent does not send it
// again; after a page where JSON was expected it may have been, and after an unknown persisted
// query it was not. Fields missing from the reply of a write seen once mark nothing (one reply
// says too little of what the site always sends), though they end its allowance (behaviour 39);
// of a write seen three times, they mark it at the third reply in a row.
addShopTask(async function a_stale_write_that_reached_the_site_says_the_change_was_made() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const once = (args: Record<string, unknown>) =>
      answered(agent.conn(), agent.call(args), "once").then(({ r }) => r);
    const stale = (id: string) =>
      `${id} of shop no longer matches the site, and Vimma refuses it until the user records ` +
      "shop again (:api record shop): use the site's pages";
    const patch = (quantity: number) => ({
      operation: PATCH,
      args: { p1: 1 },
      body: { quantity },
    });
    Assert.equal((await once(add(1)))?.status, 200);
    Assert.equal((await answered(agent.conn(), agent.call(patch(2)), "more")).r?.status, 200);
    await setShopDrift("fewer", { path: "/api/list" });
    Assert.equal((await agent.call(patch(3)))?.status, 200, "covered, and not stale");
    Assert.deepEqual(allowances(), [], "a reply without a field ended the allowance");
    for (const quantity of [4, 5, 6]) {
      Assert.equal((await once(patch(quantity)))?.status, 200, `the patch to ${quantity} fits`);
    }
    for (const product of [2, 3]) Assert.equal((await once(add(product)))?.status, 200);
    await Assert.rejects(
      once(add(4)),
      (e) => e.message === `the service answered 200, so the change was made, but ${stale(ADD)}`,
      "the third marks it",
    );
    const last = (await shopLog()).at(-1);
    Assert.deepEqual(
      [last?.method, last?.path, last?.status, JSON.parse(last?.body ?? "{}").product],
      ["POST", "/api/list/items", 200, 4],
      "the write was made",
    );
    // A page where JSON was expected marks the operation at once, a write seen once too.
    await setShopDrift("html", { path: "/api/list" });
    await Assert.rejects(
      once(patch(7)),
      (e) =>
        e.message ===
        "the service answered 200, so the change may have been made (check on the site's " +
          `pages before you make it again), but ${stale(PATCH)}`,
    );
    // The site ran nothing for a hash it does not know.
    await setShopDrift("pq");
    await Assert.rejects(
      once({ operation: GRAPHQL, body: { product: 1, quantity: 1 } }),
      (e) => e.message === stale(GRAPHQL),
    );
    agent.c.close();
  });
});

// Behaviours 28 and 39: covered writes wait for their turn of the pace; one that still waits when
// the grant ends is sent no more (an allowance that a failed write ended is checked the same way,
// AgentQueue.holdsWrite).
addShopTask(async function a_covered_write_waiting_for_its_turn_is_not_sent_once_it_ended() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    await answered(agent.conn(), agent.call(add(1)), "more");
    // Two covered writes at once: whichever takes the later turn waits a second for it.
    const replies = [add(2), add(3)].map((w) =>
      agent.c.response(agent.c.request("agent-api-call", { service: "shop", ...w })),
    );
    const done = await Promise.race(replies.map((p, i) => p.then((r) => ({ r, i }))));
    Assert.equal(done.r.result?.status, 200, "the write of the first turn was sent");
    AgentGate.revoke();
    const waited = await replies[1 - done.i];
    Assert.stringContains(waited?.error?.message ?? "", "nothing was sent");
    Assert.equal((await shopLog()).length, 2, "the write that waited was not sent");
    agent.c.close();
  });
});

// Behaviour 39: a stale mark made by another caller ends the allowance; the stale operation is
// refused before anything is asked or sent.
addShopTask(async function a_stale_mark_made_by_another_caller_ends_it() {
  await withListShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const one = await conversation("stale", "bob");
    try {
      await answered(one.conn, one.call(add(1)), "more");
      const agent = await grantedAgent();
      await setShopDrift("html", { path: "/api/list" });
      await Assert.rejects(
        answered(agent.conn(), agent.call(add(2)), "once").then(({ r }) => r),
        /no longer matches the site/,
      );
      const sent = (await shopLog()).length;
      await Assert.rejects(one.call(add(3)), /no longer matches the site/);
      Assert.deepEqual(allowances(), [], "the stale mark ended it");
      Assert.equal((await shopLog()).length, sent, "nothing was sent");
      agent.c.close();
    } finally {
      await one.close();
    }
  });
});

// Behaviour 39: a covered write over the day's cap is `busy`, sends nothing and leaves the
// allowance as it was.
addShopTask(async function over_the_days_cap_a_covered_write_is_busy_and_the_allowance_stays() {
  await withListShop({ config: "[mcp]\nrecorded_writes_per_day = 2\n" }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    await answered(agent.conn(), agent.call(add(1)), "more");
    await unasked(agent, add(2));
    Assert.deepEqual(allowances(), ["shop post-api-list-items 49 left"]);
    const r = await agent.c.call("agent-api-call", { service: "shop", ...add(3) });
    Assert.equal(r.error?.reason, "busy");
    Assert.stringContains(r.error?.message ?? "", "recorded_writes_per_day");
    Assert.deepEqual(allowances(), ["shop post-api-list-items 49 left"], "it stays");
    Assert.equal((await shopLog()).length, 2, "nothing was sent");
    agent.c.close();
  });
});

// Behaviours 37 and 39, decision 25: `write_allowance = false` offers no `m`; a GraphQL operation
// of unknown type offers it; a change of the service's file, `shared_sign_in` included, ends it.
addShopTask(async function where_m_is_offered_and_a_change_of_the_file_ends_it() {
  await withListShop({ lines: "write_allowance = false\n" }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const { q } = await answered(agent.conn(), agent.call(add(1)), "once");
    Assert.ok(!(q.what as { more?: unknown }).more, "write_allowance = false: no m");
    Assert.equal(hintOf(q), "y send it · n stop · :mcp request shows it whole");
    agent.c.close();
  });
  await withListShop({ unknown: true }, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const agent = await grantedAgent();
    const pending = agent.call({ operation: GRAPHQL, body: { product: 1, quantity: 1 } });
    const q = await questionOf(agent.conn());
    Assert.stringContains(
      questionLine(q, { grantMinutes: 0 })
        .parts.map((p) => p.text)
        .join(""),
      "Vimma cannot tell whether it reads or writes",
    );
    Assert.equal(
      hintOf(q),
      "y send it · m this and 50 more to this address, any values · n stop · :mcp request shows it whole",
    );
    AgentGate.answer(q.id, { kind: "more" });
    await pending;
    Assert.deepEqual(allowances(), ["shop mutation-AddToList 50 left"]);
    // The sign-in line is a change of the file: it ends every allowance of the service.
    const r = await ApiHost.setSharedSignIn("shop", false);
    Assert.ok("ok" in r, "the line is written");
    Assert.stringContains(await IOUtils.readUTF8(toml), "shared_sign_in = false\n");
    await waitUntil(() => allowances().length === 0, "the change ended it");
    agent.c.close();
  });
});

// Behaviour 26: the notice of `:api set <name> write on` names `m` and `write_allowance off`;
// `write on` is refused while the file carries a hand-written `proposed = true`.
addShopTask(async function write_on_names_m_and_is_refused_for_a_proposed_file() {
  await withListShop({}, async ({ toml }) => {
    await runCommandLine("api set shop write off");
    await waitUntil(() => shownNoticeText().includes("write off"), "write off");
    await runCommandLine("api set shop write on");
    await waitUntil(() => shownNoticeText().includes("write on"), "write on");
    Assert.equal(
      shownNoticeText(),
      "shop: write on; each write asks, and m on its question allows 50 more of its operation " +
        "(:api set shop write_allowance off)",
    );
    await runCommandLine("api set shop write off");
    await waitUntil(() => shownNoticeText().includes("write off"), "write off again");
    await IOUtils.writeUTF8(toml, `${await IOUtils.readUTF8(toml)}proposed = true\n`);
    await ConfigHost.reload();
    await runCommandLine("api set shop write on");
    await waitUntil(() => shownNoticeText().includes(":api confirm shop"), "the refusal");
    Assert.stringContains(shownNoticeText(), "look at it with :api confirm shop");
    Assert.stringContains(await IOUtils.readUTF8(toml), "write = false\n");
  });
});
