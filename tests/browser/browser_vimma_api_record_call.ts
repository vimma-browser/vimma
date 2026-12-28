/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 22 to 28, 31, 33, 64, 65 and 67, decisions 9,
// 11, 21, 26, 42, 43 and 45.
// A read of a kept recorded service of the fixture shop (head_vimma_api_record.js) is sent from
// the parent with the cookies of the call's container: the agent workspace's own for an MCP
// agent, a conversation's own for a conversation, and no other. Under a grant no read asks, the
// first of a connection included; without one the read's question names the sign-in and an old
// description's age. A container with no cookie for the site sends nothing, before anything is
// asked and again after a question's yes; the day's cap is `busy` before anything is asked or
// sent; a derived value's source field never reaches the agent. A write asks every time, with `y`
// and `n` only without a grant, naming the sign-in and the age; a batch asks once and is sent one
// request a second; the day's cap of writes, `write = false` and a try refuse a write before
// anything is asked.

"use strict";

/* global waitUntil, runCommandLine, shownNoticeText -- from head.js */
/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global connectAgent -- from head_vimma_control.js */
/* global apisFolder, proposalQuestion -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, SHOP_HASHES, installShop, shopLog, shopAgentContainer, signInShop,
   signOutShop, shopDescription, withShopRecording, addShopTask, seedShopSeen, openShop, shopCall,
   startShopRecording, untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

// A batch's writes are sent a second apart (behaviour 28).
requestLongerTimeout(2);

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { questionLine, ranNotice } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { McpHost } = ChromeUtils.importESModule("chrome://browser/content/vimma/host/mcp-ops.mjs");
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);

const READS = ["get-api-basket", "get-api-search", "get-api-session", "get-api-products-p1"];
/** A call from a container without the site's cookie (recorded-apis behaviour 24). */
const NO_SIGN_IN =
  "Vimma has no sign-in for the site in the agent workspace: sign in on the site's page in the agent " +
  "workspace first";
const WRITE = "post-api-basket-items";
/** The shopping list's writes (shopDescription's `list`), which need no derived value. */
const LIST_WRITE = "post-api-list-items";
const LIST_PATCH = "patch-api-list-items-p1";
/** The shop kept with its reads and the list's two REST writes, writes on. */
const LIST = { only: [...READS, LIST_WRITE, LIST_PATCH], write: true, list: true };

const LNA_PERMISSIONS = ["loopback-network", "local-network"];

/** The session-only denies a recorded call leaves on the shop's origin, in any container. */
function clearDenies() {
  for (const p of Services.perms.all) {
    if (LNA_PERMISSIONS.includes(p.type) && p.principal.originNoSuffix === SHOP_ORIGIN) {
      Services.perms.removePermission(p);
    }
  }
}
registerCleanupFunction(clearDenies);

/**
 * Whether the shop's origin in the container `userContextId` holds the deny of each LNA
 * permission (spec behaviour 23).
 */
function deniedIn(userContextId: number) {
  const principal = Services.scriptSecurityManager.createContentPrincipal(
    Services.io.newURI(SHOP_ORIGIN),
    { userContextId },
  );
  return LNA_PERMISSIONS.map(
    (type) =>
      Services.perms.testExactPermissionFromPrincipal(principal, type) ===
      Services.perms.DENY_ACTION,
  );
}

type KeepOptions = { only?: string[]; write?: boolean; list?: boolean };

/**
 * The kept shop's two files in `dir`'s apis/, as `k` on a proposal writes them; `list` keeps
 * the description with the shopping list's writes.
 */
async function keepShop(
  dir: string,
  { only = READS, write = false, list = false }: KeepOptions = {},
) {
  const folder = apisFolder(dir);
  await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
  await IOUtils.writeUTF8(
    PathUtils.join(folder, "shop.recorded.json"),
    descriptionText(shopDescription({ list })),
  );
  await IOUtils.writeUTF8(
    PathUtils.join(folder, "shop.toml"),
    `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
      `only = [${only.map((id) => `"${id}"`).join(", ")}]\nwrite = ${write}\n`,
  );
  await ConfigHost.reload();
  Assert.equal(ApiHost.service("shop")?.source, "recorded", "the kept shop is in force");
}

/**
 * The shop installed, recorded APIs and MCP on with `config` more of config.toml, the shop kept
 * with `keep`, for `task`; afterwards every grant and count is gone.
 */
async function withKeptShop(
  { config = "", keep = {} }: { config?: string; keep?: KeepOptions },
  task: (paths: { dir: string }) => Promise<void>,
) {
  await withShopRecording(config, async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    // The rates hold for every agent across tasks (agent-apis behaviour 47): each task starts
    // with none counted, so that the writes of the tasks before cannot fill a minute's rate.
    ApiHost.rates.clear();
    try {
      await keepShop(dir, keep);
      await task({ dir });
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      ApiHost.setTodayForTests(null);
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/** An agent connection after its hello. */
const agentClient = () => connectAgent("shop-agent");

/** A grant for `c`, made on a find answered `a`. */
async function grant(c: Client) {
  const id = c.request("agent-api-find", {});
  await waitUntil(() => AgentGate.waiting.length > 0, "the find asks");
  AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, {
    kind: "grant",
    minutes: null,
  });
  await c.response(id);
}

const textOf = (q: AskedQuestion) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

/**
 * A conversation of the built-in agent with its own container, under a grant unless `granted`
 * is false; `close` forgets it and deletes its container.
 */
function conversation(name: string, { granted = true }: { granted?: boolean } = {}) {
  const conn = `builtin:api-record-call-${name}`;
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  const state: Parameters<typeof builtinHello>[1] = {};
  builtinHello(conn, state, { client: `built-in · ${name}` });
  AgentTabOwners.storedId(conn, uid);
  if (granted) AgentGate.grantConnection(conn);
  const userContextId = WorkspaceStore.createConversationContainer(uid);
  Assert.notEqual(userContextId, shopAgentContainer(), "a container of its own");
  return {
    conn,
    userContextId,
    call: (args: Record<string, unknown>) =>
      runAgentCommand(conn, state, "agent-api-call", { service: "shop", ...args }),
    async close() {
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(userContextId);
      await WorkspaceStore.deleteConversationContainer(uid);
    },
  };
}

/** The users the shop's API saw, oldest first. */
const usersSeen = async () => (await shopLog()).map((e) => e.user);

// Behaviours 24 and 25, decisions 11 and 26: an MCP agent's read carries the agent workspace's
// session, with the site's origin and a page of it as the referrer, and under a grant no read
// asks, the first of the connection included.
addShopTask(async function an_mcp_agents_read_carries_the_agent_workspaces_session() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const asked = AgentGate.waiting.length;
    const r = await c.call("agent-api-call", { service: "shop", operation: "get-api-basket" });
    Assert.equal(r.error, undefined, "the read went through");
    Assert.equal(r.result?.status, 200);
    Assert.equal(AgentGate.waiting.length, asked, "no question under a grant");
    const [seen] = await shopLog();
    Assert.equal(seen?.user, "ann", "with the agent workspace's session");
    Assert.equal(seen?.referer, "https://example.com/", "a page of the site as the referrer");
    Assert.equal(seen?.fetchSite, "same-origin", "made for the site's origin");
    c.close();
  });
});

// Behaviours 25 and 31: without a grant a read asks as every command does, and its question
// names the call's sign-in and an old description's age.
addShopTask(async function without_a_grant_the_question_names_the_sign_in_and_the_age() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    ApiHost.setTodayForTests("2027-01-10");
    const c = await agentClient();
    const id = c.request("agent-api-call", { service: "shop", operation: "get-api-basket" });
    await waitUntil(() => AgentGate.waiting.length > 0, "the read asks");
    const q = AgentGate.waiting[0] as AskedQuestion;
    const text = textOf(q);
    Assert.stringContains(text, "with the agent workspace's sign-in on example.com");
    Assert.stringContains(text, "GET example.com/api/basket");
    Assert.stringContains(text, "recorded 37 days ago; record it again with :api record shop");
    Assert.deepEqual(await usersSeen(), [], "nothing is sent before the yes");
    AgentGate.answer(q.id, { kind: "once" });
    Assert.equal((await c.response(id)).result?.status, 200);
    Assert.deepEqual(await usersSeen(), ["ann"]);
    c.close();
  });
});

// Behaviour 24, decision 11 (M80): a conversation's read carries its own container's cookies and
// none of the agent workspace's or of another conversation's; an MCP agent's none of a
// conversation's; each question names its own sign-in.
addShopTask(async function each_caller_reads_with_its_own_containers_session() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    const two = conversation("two", { granted: false });
    try {
      await signInShop(one.userContextId, "bob");
      await signInShop(two.userContextId, "cy");
      const got = (await one.call({ operation: "get-api-basket" })) as { status: number };
      Assert.equal(got.status, 200);
      Assert.deepEqual(await usersSeen(), ["bob"], "the conversation's own sign-in");
      // Behaviour 23: the local-network deny is held in the call's container alone.
      Assert.deepEqual(deniedIn(one.userContextId), [true, true], "in the conversation's own");
      Assert.deepEqual(deniedIn(two.userContextId), [false, false], "in no other's");
      Assert.deepEqual(deniedIn(shopAgentContainer()), [false, false], "nor the agent's");
      const pending = two.call({ operation: "get-api-basket" });
      await waitUntil(() => AgentGate.waiting.some((q) => q.conn === two.conn), "two asks");
      const q = AgentGate.waiting.find((x) => x.conn === two.conn) as AskedQuestion;
      Assert.stringContains(textOf(q), "with this conversation's sign-in on example.com");
      AgentGate.answer(q.id, { kind: "once" });
      await pending;
      Assert.deepEqual(await usersSeen(), ["bob", "cy"], "the second conversation's own");
      const c = await agentClient();
      await grant(c);
      await c.call("agent-api-call", { service: "shop", operation: "get-api-basket" });
      Assert.deepEqual(await usersSeen(), ["bob", "cy", "ann"], "the agent workspace's own");
      c.close();
    } finally {
      await one.close();
      await two.close();
    }
  });
});

// Behaviour 24, decision 21: a container with no cookie for the site sends nothing, refused
// before anything is asked, with where to sign in; it marks nothing stale and counts nothing.
addShopTask(async function a_container_without_a_cookie_sends_nothing() {
  await withKeptShop({ config: "[mcp]\nrecorded_reads_per_day = 1\n" }, async () => {
    const c = await agentClient();
    await grant(c);
    const asked = AgentGate.waiting.length;
    // The user's notice says the call was not made, where, and why (behaviour 24).
    const ran: string[] = [];
    const onGate = (e: GateEvent | undefined) => {
      if (e?.kind === "ran") ran.push(ranNotice(e, Infinity, 0));
    };
    AgentGate.addListener(onGate);
    const r = await c.call("agent-api-call", { service: "shop", operation: "get-api-basket" });
    AgentGate.removeListener(onGate);
    Assert.equal(r.error?.code, "failed");
    Assert.equal(r.error?.message, NO_SIGN_IN);
    Assert.equal(AgentGate.waiting.length, asked, "nothing asked");
    Assert.deepEqual(ran, [
      "shop-agent did not call the shop API at example.com: not signed in on example.com in the " +
        "agent workspace",
    ]);
    const one = conversation("lone");
    try {
      await Assert.rejects(
        one.call({ operation: "get-api-basket" }),
        /sign in on the site's page in this conversation first/,
        "a conversation's refusal says where",
      );
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
      // Nothing counted: the one read of the day's cap still goes, and nothing is stale.
      await signInShop(shopAgentContainer(), "ann");
      const ok = await c.call("agent-api-call", { service: "shop", operation: "get-api-basket" });
      Assert.equal(ok.result?.status, 200, "not stale, not counted");
    } finally {
      await one.close();
    }
    c.close();
  });
});

// Behaviour 24, M1: without a grant a refusal is said after the question; after a yes,
// a notice of its own tells them the call was not made, where and why.
addShopTask(async function a_refusal_after_a_yes_is_said_in_a_notice() {
  await withKeptShop({}, async () => {
    const c = await agentClient();
    const told: string[] = [];
    const onGate = (e: GateEvent | undefined) => {
      if (e?.kind === "notice") told.push(e.text);
    };
    AgentGate.addListener(onGate);
    try {
      const id = c.request("agent-api-call", { service: "shop", operation: "get-api-basket" });
      await waitUntil(() => AgentGate.waiting.length > 0, "M1's question");
      Assert.deepEqual(told, [], "nothing said before the answer");
      AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.error?.message, NO_SIGN_IN);
      Assert.deepEqual(told, [
        "the shop API at example.com was not called: not signed in on example.com in the agent " +
          "workspace",
      ]);
    } finally {
      AgentGate.removeListener(onGate);
      c.close();
    }
  });
});

// Behaviour 24, step 5: the cookie check is made again after the question's yes, since the
// cookies can go while it waits.
addShopTask(async function cookies_gone_while_the_question_waited_send_nothing() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    const id = c.request("agent-api-call", { service: "shop", operation: "get-api-basket" });
    await waitUntil(() => AgentGate.waiting.length > 0, "the read asks");
    signOutShop(shopAgentContainer());
    AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.message, NO_SIGN_IN);
    Assert.deepEqual(await usersSeen(), [], "nothing was sent");
    c.close();
  });
});

/**
 * Records the shop's search and a product in the agent workspace as it stands (signed in or
 * not), stops, and keeps both reads by an agent's proposal under a grant: what `k` writes.
 * Returns the agent's connection and the stopped recording's description.
 */
async function recordAndKeepReads() {
  const tab = await openShop();
  await startShopRecording(tab);
  Assert.equal((await shopCall(tab, "search", ["oat"])).status, 200, "a search");
  Assert.equal((await shopCall(tab, "product", [1])).status, 200, "a product");
  await waitUntil(() => ApiRecorder.status()?.count === 2, "two operations seen");
  await runCommandLine("api record stop");
  const seen = await untilShopStopped();
  const c = await agentClient();
  await grant(c);
  const id = c.request("agent-api-propose", {
    name: "shop",
    purpose: "weekly groceries",
    only: ["get-api-search", "get-api-products-p1"],
  });
  const q = (await proposalQuestion(c, id)) as AskedQuestion;
  AgentGate.answer(q.id, { kind: "once", choice: "keep" });
  Assert.equal((await c.response(id)).result?.added, "shop", "kept");
  return { c, description: seen.description };
}

/** The cookies the container `userContextId` holds for the shop's site. */
const shopCookies = (id: number) =>
  Services.cookies.getCookiesFromHost("example.com", { userContextId: id }).length;

// Decision 57: a site that sets no cookie (S-kaupat with only the necessary ones) is recorded
// without one, and its kept service is called from a container that holds none, signed out as
// the recording was, without the refusal of behaviour 24 and without a question under a grant.
addShopTask(async function a_service_recorded_without_a_cookie_is_called_without_one() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      signOutShop(shopAgentContainer());
      const { c, description } = await recordAndKeepReads();
      Assert.equal(description.withoutCookie, true, "the recording sent no cookie");
      Assert.equal(shopCookies(shopAgentContainer()), 0, "the container holds none");
      const before = (await shopLog()).length;
      const found = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-search",
        args: { q: "bread" },
      });
      Assert.equal(found.result?.status, 200, `the search is sent: ${JSON.stringify(found)}`);
      Assert.stringContains(JSON.stringify(found.result ?? null), "Rye bread", "and answered");
      Assert.equal(AgentGate.waiting.length, 0, "without a question under a grant");
      const sent = (await shopLog()).slice(before);
      Assert.deepEqual(
        sent.map((r) => `${r.method} ${r.path} ${r.query} ${r.user} ${r.status}`),
        ["GET /api/search q=bread null 200"],
        "signed out, as the recording was",
      );
      // A conversation whose container never opened the site is not asked behaviour 41's
      // question: its call goes from its own container, signed out.
      const one = conversation("cookieless");
      try {
        const own = await one.call({ operation: "get-api-search", args: { q: "oat" } });
        Assert.equal((own as { status?: number }).status, 200, "the conversation's");
        Assert.equal(AgentGate.waiting.length, 0, "no sign-in question");
        Assert.equal((await shopLog()).at(-1)?.user, null, "signed out");
      } finally {
        await one.close();
      }
      // A container that does hold the site's cookie still sends it.
      await signInShop(shopAgentContainer(), "ann");
      const signed = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-search",
        args: { q: "tea" },
      });
      Assert.equal(signed.result?.status, 200);
      Assert.equal((await shopLog()).at(-1)?.user, "ann", "with the container's session");
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      ApiHost.forgetTriesForTests();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

// Decision 57: a recording whose requests carried the site's cookie keeps behaviour 24's rule:
// its kept service is refused, with nothing sent, from a container that holds none.
addShopTask(async function a_service_recorded_with_a_cookie_still_needs_one() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      await signInShop(shopAgentContainer(), "ann");
      const { c, description } = await recordAndKeepReads();
      Assert.equal(description.withoutCookie, undefined, "the recording sent a cookie");
      signOutShop(shopAgentContainer());
      const before = (await shopLog()).length;
      const r = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-search",
        args: { q: "bread" },
      });
      Assert.equal(r.error?.message, NO_SIGN_IN);
      Assert.equal((await shopLog()).length, before, "nothing was sent");
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      ApiHost.forgetTriesForTests();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

// Behaviour 33, RA10: over the day's cap a read is busy with the time it frees, before anything
// is asked or sent, and says to use the pages.
addShopTask(async function over_the_days_cap_a_read_is_busy_before_anything_is_sent() {
  await withKeptShop({ config: "[mcp]\nrecorded_reads_per_day = 1\n" }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const first = await c.call("agent-api-call", { service: "shop", operation: "get-api-basket" });
    Assert.equal(first.result?.status, 200);
    const r = await c.call("agent-api-call", { service: "shop", operation: "get-api-search" });
    Assert.equal(r.error?.code, "denied");
    Assert.equal(r.error?.reason, "busy");
    Assert.stringContains(r.error?.message ?? "", "recorded_reads_per_day");
    Assert.stringContains(r.error?.message ?? "", "Use the site's pages meanwhile");
    Assert.equal((await shopLog()).length, 1, "the second read was not sent");
    // The count holds in the profile, times only.
    let kept: { shop?: { reads: unknown[] } } = {};
    await waitUntil(async () => {
      kept = await IOUtils.readJSON(
        PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-calls.json"),
      ).catch(() => ({}));
      return !!kept.shop;
    }, "the count is written");
    Assert.deepEqual(Object.keys(kept), ["shop"]);
    Assert.equal(kept.shop?.reads.length, 1);
    Assert.ok(
      kept.shop?.reads.every((t) => typeof t === "number"),
      "times only",
    );
    c.close();
  });
});

// Behaviour 33, RA10: reads sent at the same time cannot pass the cap together: each is counted
// as it passes the cap, before it is sent.
addShopTask(async function reads_sent_at_once_do_not_pass_the_cap_together() {
  await withKeptShop({ config: "[mcp]\nrecorded_reads_per_day = 2\n" }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const ids = ["oat", "rye", "tea"].map((q) =>
      c.request("agent-api-call", { service: "shop", operation: "get-api-search", args: { q } }),
    );
    const replies = await Promise.all(ids.map((id) => c.response(id)));
    const sent = replies.filter((r) => r.result?.status === 200).length;
    const busy = replies.filter((r) => r.error?.reason === "busy").length;
    Assert.deepEqual([sent, busy], [2, 1], "two sent, the third busy");
    Assert.equal((await shopLog()).length, 2, "the site saw two");
    c.close();
  });
});

// Behaviour 27, RA12: a read a derived value comes from reaches the agent without that field.
addShopTask(async function a_derived_values_source_field_reaches_no_agent() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const r = await c.call("agent-api-call", { service: "shop", operation: "get-api-session" });
    Assert.equal(r.result?.status, 200);
    const body = String(r.result?.body ?? "");
    Assert.stringContains(body, '"user"', "the rest of the reply");
    Assert.ok(!body.includes("csrfToken") && !body.includes("tok-"), "no derived value");
    c.close();
  });
});

/** A write of the list's `product`. */
const listWrite = (product: number, quantity: number = 1) => ({
  operation: LIST_WRITE,
  body: { product, quantity },
});

/** The times the parent opened channels to the list's writes, on the monotonic clock. */
function listOpens() {
  const times: number[] = [];
  const observer = (subject: nsISupports) => {
    const channel = subject.QueryInterface(Ci.nsIChannel) as nsIChannel;
    if (channel.URI.spec.startsWith("https://example.com/api/list/items")) {
      times.push(ChromeUtils.now());
    }
  };
  Services.obs.addObserver(observer, "http-on-opening-request");
  return {
    times,
    stop: () => Services.obs.removeObserver(observer, "http-on-opening-request"),
  };
}

// Behaviour 26: without a grant a write asks with `y` and `n` only, its question naming the
// call's sign-in and the request it sends; a no sends nothing, a yes sends it with the session.
addShopTask(async function a_write_asks_without_a_grant_with_y_and_n_only() {
  await withKeptShop({ keep: LIST }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    const call = { service: "shop", ...listWrite(1, 2) };
    const first = c.request("agent-api-call", call);
    await waitUntil(() => AgentGate.waiting.length > 0, "the write asks");
    const q = AgentGate.waiting[0] as AskedQuestion;
    Assert.equal(
      textOf(q),
      "▲ shop-agent wants to send a request with the agent workspace's sign-in on example.com: " +
        "shop → POST https://example.com/api/list/items  product 1, quantity 2",
    );
    Assert.equal(
      questionLine(q, { grantMinutes: 0 }).hint,
      "y send it · n stop · :mcp request shows it whole",
    );
    Assert.equal(AgentGate.answer(q.id, { kind: "more" }), null);
    Assert.equal(AgentGate.waiting.length, 1, "m answers nothing there");
    AgentGate.answer(q.id, { kind: "deny" });
    Assert.equal((await c.response(first)).error?.code, "denied");
    Assert.deepEqual(await usersSeen(), [], "a no sends nothing");
    const second = c.request("agent-api-call", call);
    await waitUntil(() => AgentGate.waiting.length > 0, "it asks again");
    AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
    const r = await c.response(second);
    Assert.equal(r.result?.status, 200);
    const [seen] = await shopLog();
    Assert.equal(seen?.user, "ann", "with the agent workspace's session");
    Assert.equal(seen?.method, "POST");
    Assert.equal(seen?.body, '{"product":1,"quantity":2}', "the body that was asked");
    Assert.equal(seen?.origin, "https://example.com", "made for the site's origin");
    Assert.equal(seen?.referer, "https://example.com/");
    c.close();
  });
});

// Behaviours 25, 26 and 31: under a grant a write still asks, every time, naming the call's
// sign-in and an old description's age, and offers `m`; its yes makes no allowance.
addShopTask(async function under_a_grant_each_write_asks_naming_the_sign_in_and_the_age() {
  await withKeptShop({ keep: LIST }, async () => {
    ApiHost.setTodayForTests("2027-01-10");
    const one = conversation("writer");
    try {
      await signInShop(one.userContextId, "bob");
      for (const product of [1, 2]) {
        const pending = one.call(listWrite(product));
        await waitUntil(() => AgentGate.waiting.some((q) => q.conn === one.conn), "the write asks");
        const q = AgentGate.waiting.find((x) => x.conn === one.conn) as AskedQuestion;
        const text = textOf(q);
        Assert.stringContains(
          text,
          " wants to send a request with this conversation's sign-in on example.com: shop → " +
            `POST https://example.com/api/list/items  product ${product}, quantity 1`,
        );
        Assert.stringContains(
          text,
          " · recorded 37 days ago; record it again with :api record shop",
        );
        Assert.equal(
          questionLine(q, { grantMinutes: 0 }).hint,
          "y send it · m this and 50 more to this address, any values · n stop · :mcp request shows it whole",
        );
        AgentGate.answer(q.id, { kind: "once" });
        Assert.equal(((await pending) as { status: number }).status, 200);
      }
      Assert.deepEqual(await usersSeen(), ["bob", "bob"], "the conversation's own sign-in");
      Assert.deepEqual(AgentGate.writeAllowances(), [], "a yes makes no allowance");
    } finally {
      await one.close();
    }
  });
});

// Behaviours 26 and 28: a batch of writes asks once, with `y` and `n` only, naming the sign-in,
// and is sent one request a second, counted when each channel opens.
addShopTask(async function a_batch_asks_once_and_is_sent_one_request_a_second() {
  await withKeptShop({ keep: LIST }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const opens = listOpens();
    try {
      const id = c.request("agent-api-call", {
        service: "shop",
        calls: [listWrite(1), listWrite(2), listWrite(3)],
      });
      await waitUntil(() => AgentGate.waiting.length > 0, "the batch asks");
      const q = AgentGate.waiting[0] as AskedQuestion;
      Assert.equal(
        textOf(q),
        "▲ shop-agent wants to send 3 requests with the agent workspace's sign-in on " +
          "example.com: shop → 1. POST https://example.com/api/list/items  product 1, " +
          "quantity 1 · 2. POST https://example.com/api/list/items  product 2, quantity 1 · " +
          "3. POST https://example.com/api/list/items  product 3, quantity 1",
      );
      Assert.equal(
        questionLine(q, { grantMinutes: 0 }).hint,
        "y send all 3 · n stop · :mcp request shows them whole",
      );
      Assert.equal(AgentGate.answer(q.id, { kind: "more" }), null, "a batch offers no m");
      Assert.deepEqual(await usersSeen(), [], "nothing before the yes");
      AgentGate.answer(q.id, { kind: "once" });
      const r = await c.response(id);
      Assert.equal(r.error, undefined, "the batch went through");
      Assert.deepEqual(await usersSeen(), ["ann", "ann", "ann"]);
      Assert.equal(opens.times.length, 3, "three channels");
      for (let i = 1; i < opens.times.length; i++) {
        const gap = (opens.times[i] as number) - (opens.times[i - 1] as number);
        // A timer may fire a millisecond early on some platforms; the pace is a second.
        Assert.greaterOrEqual(gap, 990, `request ${i + 1} opened a second after the one before`);
      }
    } finally {
      opens.stop();
    }
    c.close();
  });
});

// Behaviours 33 and 34: the day's cap of writes refuses a write, and a batch over it, as `busy`
// before anything is asked or sent; `0` lets no recorded service write.
addShopTask(async function the_days_cap_of_writes_refuses_before_anything_is_asked() {
  await withKeptShop({ config: "[mcp]\nrecorded_writes_per_day = 2\n", keep: LIST }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const asked = AgentGate.waiting.length;
    const batch = await c.call("agent-api-call", {
      service: "shop",
      calls: [listWrite(1), listWrite(2), listWrite(3)],
    });
    Assert.equal(batch.error?.reason, "busy");
    Assert.stringContains(batch.error?.message ?? "", "recorded_writes_per_day");
    Assert.equal(AgentGate.waiting.length, asked, "nothing asked");
    Assert.deepEqual(await usersSeen(), [], "nothing sent");
    c.close();
  });
  await withKeptShop({ config: "[mcp]\nrecorded_writes_per_day = 0\n", keep: LIST }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const asked = AgentGate.waiting.length;
    const r = await c.call("agent-api-call", { service: "shop", ...listWrite(1) });
    Assert.equal(r.error?.reason, "busy");
    Assert.stringContains(r.error?.message ?? "", "recorded_writes_per_day = 0");
    Assert.equal(AgentGate.waiting.length, asked, "nothing asked");
    Assert.deepEqual(await usersSeen(), [], "nothing sent");
    c.close();
  });
});

// Behaviour 26: `write = false` refuses a write and a batch before anything is asked. A write
// that needs a value the site derives is browser_vimma_api_record_derived.ts's.
addShopTask(async function write_off_refuses_a_write_before_anything_is_asked() {
  await withKeptShop({ keep: { ...LIST, only: [...LIST.only, WRITE], write: false } }, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const asked = AgentGate.waiting.length;
    const off = await c.call("agent-api-call", { service: "shop", ...listWrite(1) });
    Assert.equal(off.error?.code, "invalid-args");
    Assert.stringContains(off.error?.message ?? "", "write = false");
    const batch = await c.call("agent-api-call", {
      service: "shop",
      calls: [listWrite(1), listWrite(2)],
    });
    Assert.stringContains(batch.error?.message ?? "", "write = false");
    Assert.equal(AgentGate.waiting.length, asked, "nothing asked");
    c.close();
  });
});

// Behaviour 26, agent-apis behaviour 31: a tried service reads only; its write and its batch are
// refused before anything is asked.
addShopTask(async function a_tried_service_refuses_a_write_and_a_batch() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      seedShopSeen("shop", shopDescription({ list: true }));
      await signInShop(shopAgentContainer(), "ann");
      const c = await agentClient();
      await grant(c);
      const id = c.request("agent-api-propose", {
        name: "shop",
        purpose: "weekly groceries",
        only: [LIST_WRITE, "get-api-basket"],
      });
      const q = await proposalQuestion(c, id);
      Assert.ok(q, "the proposal is asked");
      AgentGate.answer((q as AskedQuestion).id, { kind: "once", choice: "try" });
      Assert.equal((await c.response(id)).result?.tried, "shop");
      const one = await c.call("agent-api-call", { service: "shop", ...listWrite(1) });
      Assert.equal(one.error?.code, "invalid-args");
      Assert.stringContains(one.error?.message ?? "", "reads only");
      const batch = await c.call("agent-api-call", {
        service: "shop",
        calls: [listWrite(1), listWrite(2)],
      });
      Assert.equal(batch.error?.code, "invalid-args");
      Assert.equal(AgentGate.waiting.length, 0, "nothing asked");
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      // A try lasts its connection, which closes after this task: the next file records shop.
      ApiHost.forgetTriesForTests();
      await ApiHost.forgetRecordedForTests();
    }
  });
});

// Behaviour 19, agent-apis behaviour 55: a widening tried on a kept file with writes on reads
// only until it is kept: a write it adds is refused alone and in a batch, before anything is
// asked or sent, while the kept file's own write still asks and is sent after a yes.
addShopTask(async function a_tried_widening_refuses_the_write_it_adds() {
  await withKeptShop(
    { keep: { only: [...READS, LIST_WRITE], write: true, list: true } },
    async () => {
      await signInShop(shopAgentContainer(), "ann");
      const c = await agentClient();
      await grant(c);
      const id = c.request("agent-api-propose", {
        name: "shop",
        purpose: "weekly groceries",
        only: [LIST_PATCH],
      });
      const q = await proposalQuestion(c, id);
      Assert.ok(q, "the widening is asked");
      AgentGate.answer((q as AskedQuestion).id, { kind: "once", choice: "try" });
      Assert.equal((await c.response(id)).result?.widened, "shop");
      const patch = { operation: LIST_PATCH, args: { p1: "1" }, body: { quantity: 2 } };
      // Requested, not awaited: a write that were asked would wait for an answer, and the task
      // would time out instead of failing here.
      const refused = async (call: Record<string, unknown>) => {
        const rid = c.request("agent-api-call", { service: "shop", ...call });
        const got: { r: { error?: { code?: string; message?: string } } | null } = { r: null };
        c.response(rid).then((x) => (got.r = x));
        await waitUntil(() => got.r || AgentGate.waiting.length > 0, "an answer or a question");
        Assert.equal(AgentGate.waiting.length, 0, "nothing asked");
        return got.r ?? {};
      };
      const one = await refused(patch);
      Assert.equal(one.error?.code, "invalid-args");
      Assert.stringContains(one.error?.message ?? "", "reads only");
      Assert.stringContains(one.error?.message ?? "", ":api keep shop");
      const batch = await refused({ calls: [listWrite(1), patch] });
      Assert.equal(batch.error?.code, "invalid-args");
      Assert.stringContains(batch.error?.message ?? "", "calls[1]: ");
      Assert.stringContains(batch.error?.message ?? "", "reads only");
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
      // The kept file's own write is as it was: asked, and sent after the yes.
      const kept = c.request("agent-api-call", { service: "shop", ...listWrite(1) });
      await waitUntil(() => AgentGate.waiting.length > 0, "the kept write asks");
      AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
      Assert.equal((await c.response(kept)).result?.status, 200);
      Assert.deepEqual(await usersSeen(), ["ann"], "the kept write was sent");
      c.close();
    },
  );
});

// Behaviour 65, decision 59, RA9: a read's path arguments are read for behaviour 8's words as
// the address they make, as a recording reads an address: one that a recording would leave out
// is refused before anything is asked or sent, under a grant too; a product's id still reads.
addShopTask(async function a_reads_path_argument_that_names_orders_or_payment_is_refused() {
  await withKeptShop({}, async () => {
    await signInShop(shopAgentContainer(), "ann");
    const c = await agentClient();
    await grant(c);
    const product = await c.call("agent-api-call", {
      service: "shop",
      operation: "get-api-products-p1",
      args: { p1: "1" },
    });
    Assert.equal(product.result?.status, 200, "a product's id still reads");
    const before = (await shopLog()).length;
    for (const p1 of ["orders", "saved-cards", "payment-methods", "%6Frders"]) {
      const r = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-products-p1",
        args: { p1 },
      });
      Assert.equal(r.error?.code, "invalid-args", `${p1} is refused`);
      Assert.stringContains(String(r.error?.message), "nothing was sent", p1);
      Assert.equal(AgentGate.waiting.length, 0, `${p1}: nothing was asked`);
    }
    Assert.equal((await shopLog()).length, before, "the shop saw nothing");
    c.close();
  });
});

// Behaviour 65, decision 43, RA18: a shop's product tiles under `/products/card` are recorded as
// a read, which runs under a grant without a question, and a basket under `checkout` as a write,
// which asks; a checkout of any other path still leaves no shape.
addShopTask(async function product_tiles_read_and_a_basket_under_checkout_asks() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      await signInShop(shopAgentContainer(), "ann");
      const tab = await openShop();
      await startShopRecording(tab);
      Assert.equal((await shopCall(tab, "productCards", [1, 2])).status, 200, "the tiles");
      Assert.equal((await shopCall(tab, "addToCheckoutCart", [2, 1])).status, 200, "the basket");
      Assert.equal((await shopCall(tab, "checkout", ["invoice"])).status, 200, "a checkout");
      await waitUntil(
        () => ApiRecorder.status()?.count === 2 && ApiRecorder.running?.excluded === 1,
        "two operations seen and the checkout left out",
      );
      await runCommandLine("api record stop");
      const seen = await untilShopStopped();
      Assert.deepEqual(
        seen.description.operations.map((op) => [op.id, op.read, op.callable]),
        [
          ["get-api-products-card", true, true],
          ["post-checkout-cart-add", false, true],
        ],
        "the tiles are a read and the basket a write; the checkout left no shape",
      );
      Assert.equal(seen.description.excluded, 1, "the checkout is counted");

      const c = await agentClient();
      await grant(c);
      const id = c.request("agent-api-propose", {
        name: "shop",
        purpose: "weekly groceries",
        only: ["get-api-products-card", "post-checkout-cart-add"],
      });
      const q = (await proposalQuestion(c, id)) as AskedQuestion;
      Assert.stringContains(
        textOf(q),
        "1 change, asked each time (POST /checkout/cart/add)",
        "the question names the write",
      );
      AgentGate.answer(q.id, { kind: "once", choice: "keep" });
      Assert.equal((await c.response(id)).result?.added, "shop", "kept");
      const before = (await shopLog()).length;

      const tiles = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-products-card",
        args: { products: "3" },
      });
      Assert.equal(tiles.result?.status, 200, "the tiles are read");
      Assert.equal(AgentGate.waiting.length, 0, "without a question under a grant");

      const add = c.request("agent-api-call", {
        service: "shop",
        operation: "post-checkout-cart-add",
        body: { product: 3, qty: 2 },
      });
      await waitUntil(() => AgentGate.waiting.length > 0, "the basket write asks");
      Assert.stringContains(
        textOf(AgentGate.waiting[0] as AskedQuestion),
        "POST https://example.com/checkout/cart/add  product 3, qty 2",
      );
      AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
      Assert.equal((await c.response(add)).result?.status, 200, "and is sent after the yes");
      const sent = (await shopLog()).slice(before);
      Assert.deepEqual(
        sent.map((r) => `${r.method} ${r.path} ${r.query} ${r.user} ${r.status}`),
        ["GET /api/products/card products=3 ann 200", "POST /checkout/cart/add  ann 200"],
      );
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

// Behaviour 67, decision 45, RA18: GraphQL queries that the site only ever sends by GET with
// their hash and no document are recorded as reads and run under a grant without a question; a
// mutation posted by its hash alone is still a write that asks.
addShopTask(async function graphql_sent_by_get_with_its_hash_reads_and_a_posted_one_asks() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      await signInShop(shopAgentContainer(), "ann");
      const tab = await openShop();
      await startShopRecording(tab);
      Assert.equal((await shopCall(tab, "searchGraphqlGet", ["oat"])).status, 200, "a search");
      Assert.equal((await shopCall(tab, "searchGraphqlGet", ["rye"])).status, 200, "another");
      Assert.equal(
        (await shopCall(tab, "categoryGraphqlGet", ["fruit", "asc"])).status,
        200,
        "a listing",
      );
      const added = await shopCall(tab, "persisted", [
        "AddToList",
        SHOP_HASHES.AddToList,
        { product: 1, quantity: 1 },
      ]);
      Assert.equal(JSON.parse(added.text).data?.addToList?.count, 1, "a line added");
      await waitUntil(() => ApiRecorder.status()?.count === 3, "three operations seen");
      await runCommandLine("api record stop");
      const seen = await untilShopStopped();
      Assert.deepEqual(
        seen.description.operations.map((op) => [op.id, op.method, op.read, op.callable]),
        [
          ["graphql-AddToList", "POST", false, true],
          ["graphql-Category", "GET", true, true],
          ["graphql-SearchProducts", "GET", true, true],
        ],
        "the hashes sent by GET are reads, the one posted a write",
      );

      const c = await agentClient();
      await grant(c);
      const id = c.request("agent-api-propose", {
        name: "shop",
        purpose: "weekly groceries",
        only: ["graphql-AddToList", "graphql-Category", "graphql-SearchProducts"],
      });
      const q = (await proposalQuestion(c, id)) as AskedQuestion;
      Assert.stringContains(
        textOf(q),
        "1 change, asked each time (POST /graphql AddToList)",
        "the question names the write",
      );
      AgentGate.answer(q.id, { kind: "once", choice: "keep" });
      Assert.equal((await c.response(id)).result?.added, "shop", "kept");
      const before = (await shopLog()).length;

      const found = await c.call("agent-api-call", {
        service: "shop",
        operation: "graphql-SearchProducts",
        body: { term: "bread" },
      });
      Assert.equal(found.result?.status, 200, "the search is read");
      Assert.equal(AgentGate.waiting.length, 0, "without a question under a grant");
      const listing = await c.call("agent-api-call", {
        service: "shop",
        operation: "graphql-Category",
        body: { slug: "dairy", order: "desc", orderBy: "price" },
      });
      Assert.equal(listing.result?.status, 200, "the listing is read");
      Assert.equal(AgentGate.waiting.length, 0, "without a question either");

      const add = c.request("agent-api-call", {
        service: "shop",
        operation: "graphql-AddToList",
        body: { product: 2, quantity: 1 },
      });
      await waitUntil(() => AgentGate.waiting.length > 0, "the mutation asks");
      Assert.stringContains(
        textOf(AgentGate.waiting[0] as AskedQuestion),
        "POST https://example.com/graphql  AddToList",
      );
      AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "once" });
      Assert.equal((await c.response(add)).result?.status, 200, "and is sent after the yes");
      const sent = (await shopLog()).slice(before);
      Assert.deepEqual(
        sent.map((r) => `${r.method} ${r.path} ${r.user} ${r.status}`),
        ["GET /graphql ann 200", "GET /graphql ann 200", "POST /graphql ann 200"],
      );
      Assert.ok(!sent[0]?.query.includes("query="), "a search sends its hash, no document");
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

// Behaviour 64, decision 42, RA18: three endpoints under one path whose list replies hold other
// names (prices, stock and tags of products) are three operations with their literal names, each
// of which an agent can call, not one operation whose parameter no agent can fill.
addShopTask(async function sibling_endpoints_with_list_replies_are_separate_operations() {
  await withShopRecording("", async () => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    ApiHost.rates.clear();
    try {
      await signInShop(shopAgentContainer(), "ann");
      const tab = await openShop();
      await startShopRecording(tab);
      for (const [name, ids] of [
        ["prices", [1, 2]],
        ["stock", [1]],
        ["tags", [3]],
        ["prices", [4]],
      ] as const) {
        Assert.equal((await shopCall(tab, "productSibling", [name, ...ids])).status, 200, name);
      }
      await waitUntil(() => ApiRecorder.status()?.count === 3, "three operations seen");
      await runCommandLine("api record stop");
      const seen = await untilShopStopped();
      Assert.deepEqual(
        seen.description.operations.map((op) => [op.id, op.path, op.read, op.seen]),
        [
          ["get-api-products-prices", "/api/products/prices", true, 2],
          ["get-api-products-stock", "/api/products/stock", true, 1],
          ["get-api-products-tags", "/api/products/tags", true, 1],
        ],
        "each sibling is an operation of its own, under its literal name",
      );

      const c = await agentClient();
      await grant(c);
      const only = ["get-api-products-prices", "get-api-products-stock"];
      const id = c.request("agent-api-propose", { name: "shop", purpose: "prices", only });
      const q = (await proposalQuestion(c, id)) as AskedQuestion;
      AgentGate.answer(q.id, { kind: "once", choice: "keep" });
      Assert.equal((await c.response(id)).result?.added, "shop", "kept");
      const before = (await shopLog()).length;
      const prices = await c.call("agent-api-call", {
        service: "shop",
        operation: "get-api-products-prices",
        args: { products: "5" },
      });
      Assert.equal(prices.result?.status, 200, "the prices are read");
      Assert.deepEqual(
        // The reply comes between the delimiters of untrusted content.
        JSON.parse(String(prices.result?.body).split("\n")[1] ?? ""),
        [{ productId: 5, amount: 2.79, currency: "EUR" }],
        "from the prices' own endpoint",
      );
      Assert.deepEqual(
        (await shopLog()).slice(before).map((r) => `${r.method} ${r.path} ${r.query}`),
        ["GET /api/products/prices products=5"],
      );
      c.close();
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

/**
 * `agent-api-call` with `args`, expected to run without a question: a question that comes is
 * answered no and fails the check, so that a test of a call that should not ask never hangs.
 */
async function callUnasked(c: Client, args: Record<string, unknown>) {
  const id = c.request("agent-api-call", args);
  let done = false;
  const response = c.response(id).finally(() => {
    done = true;
  });
  await waitUntil(() => done || AgentGate.waiting.length > 0, "the call ran or asked");
  const q = AgentGate.waiting[0];
  Assert.ok(done || !q, "it ran without a question");
  if (!done && q) AgentGate.answer(q.id, { kind: "deny" });
  return response;
}

/** A conversation's call, expected to run without a question, as callUnasked checks. */
async function conversationUnasked(
  one: ReturnType<typeof conversation>,
  args: Record<string, unknown>,
) {
  let done = false;
  const pending = one.call(args).finally(() => {
    done = true;
  });
  await waitUntil(
    () => done || AgentGate.waiting.some((q) => q.conn === one.conn),
    "the call ran or asked",
  );
  const q = AgentGate.waiting.find((x) => x.conn === one.conn);
  Assert.ok(done || !q, "it ran without a question");
  if (!done && q) AgentGate.answer(q.id, { kind: "deny" });
  return pending;
}

// docs/specs/agent-one-question.md decision 7 (security.md M89, M124): in the mode `start` a
// recorded write that does not read as irreversible runs under the grant, for an MCP agent and a
// conversation alike, and a batch of such writes too; one whose address or a short value reads
// as removing asks; one that reads as paying is refused in both modes before anything is asked.
addShopTask(async function in_the_mode_start_a_recorded_write_runs_under_a_grant() {
  await withKeptShop({ keep: LIST }, async () => {
    McpHost._askForTests = "start";
    try {
      await signInShop(shopAgentContainer(), "ann");
      const c = await agentClient();
      await grant(c);
      const r = await callUnasked(c, { service: "shop", ...listWrite(1, 2) });
      Assert.equal(r.result?.status, 200, `the write ran: ${JSON.stringify(r.error)}`);
      Assert.equal(AgentGate.waiting.length, 0, "unasked under the grant");
      Assert.deepEqual(await usersSeen(), ["ann"], "with the agent workspace's session");
      const b = await callUnasked(c, {
        service: "shop",
        calls: [listWrite(2), listWrite(3)],
      });
      Assert.equal(b.error, undefined, "a batch of such writes runs too");
      Assert.deepEqual(await usersSeen(), ["ann", "ann", "ann"]);
      // A path argument that names a removal asks under the grant.
      const id = c.request("agent-api-call", {
        service: "shop",
        operation: LIST_PATCH,
        args: { p1: "remove-3" },
        body: { quantity: 1 },
      });
      await waitUntil(() => AgentGate.waiting.length > 0, "the removal asks");
      AgentGate.answer((AgentGate.waiting[0] as AskedQuestion).id, { kind: "deny" });
      Assert.equal((await c.response(id)).error?.code, "denied");
      Assert.equal((await usersSeen()).length, 3, "nothing more sent");
      c.close();
      // A conversation of the built-in agent, under its own grant (decision 13).
      const one = conversation("start");
      try {
        await signInShop(one.userContextId, "bob");
        const got = (await conversationUnasked(one, listWrite(4))) as { status: number };
        Assert.equal(got.status, 200, "the conversation's write runs under its grant");
        Assert.equal(AgentGate.waiting.length, 0);
      } finally {
        await one.close();
      }
    } finally {
      McpHost._askForTests = "sends";
    }
  });
});

addShopTask(async function a_recorded_write_that_pays_is_refused_in_both_modes() {
  await withKeptShop({ keep: LIST }, async () => {
    try {
      await signInShop(shopAgentContainer(), "ann");
      for (const mode of ["start", "sends"] as const) {
        McpHost._askForTests = mode;
        const c = await agentClient();
        await grant(c);
        const r = await callUnasked(c, {
          service: "shop",
          operation: LIST_WRITE,
          body: { product: "buy", quantity: 1 },
        });
        Assert.stringContains(
          r.error?.message ?? "",
          `shop's operation "${LIST_WRITE}" reads as a payment`,
          `${mode}: refused`,
        );
        Assert.equal(AgentGate.waiting.length, 0, `${mode}: nothing asked`);
        await waitUntil(
          () =>
            shownNoticeText().includes("'s write through shop (example.com) reads as a payment"),
          `${mode}: the user is told`,
        );
        c.close();
        AgentGate.revoke();
      }
      Assert.deepEqual(await usersSeen(), [], "nothing sent");
      const one = conversation("pays");
      try {
        await signInShop(one.userContextId, "bob");
        let refused = "";
        try {
          await conversationUnasked(one, {
            operation: LIST_WRITE,
            body: { product: "osta", quantity: 1 },
          });
        } catch (e) {
          refused = String((e as Error).message);
        }
        Assert.stringContains(refused, "reads as a payment", "a conversation is refused too");
        Assert.deepEqual(await usersSeen(), [], "nothing sent");
      } finally {
        await one.close();
      }
    } finally {
      McpHost._askForTests = "sends";
    }
  });
});
