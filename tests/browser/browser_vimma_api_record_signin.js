/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 41 to 44, decision 25 (security M87). A
// conversation's call of the kept fixture shop (head_vimma_api_record.js) from a container with
// no cookie for the site asks, once for the service, whether every conversation's calls may use
// the agent workspace's sign-in, when that container holds one: `y` writes
// `shared_sign_in = true` and the call goes on with the agent workspace's cookies, none copied to
// the conversation; `n` writes `false` and refuses. A question that ends unanswered writes
// nothing, shows the notice of behaviour 44 and is not asked again in that task. A write and a
// batch raise the question as a read does, before their own. `:api set <name> shared_sign_in
// on|off` writes the line with its notices.

"use strict";

/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, shopAgentContainer, signInShop, signOutShop,
   shopSessionCookie, shopDescription, withShopRecording, addShopTask, shopNoticeText,
   typeShopCommand, Client -- from head_vimma_api_record.js and head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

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
const { WorkspaceStore } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/workspaces/WorkspaceStore.sys.mjs",
);
const { runAgentCommand, builtinHello, forgetAgentConnection, AgentTabOwners } =
  ChromeUtils.importESModule("chrome://browser/content/vimma/ctl/agent-commands.mjs");
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);
const { apiCompletions } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/api-ops.mjs",
);

const READ = "get-api-basket";
/** The shopping list's write (shopDescription's `list`), which needs no derived value. */
const LIST_WRITE = "post-api-list-items";
const NOT_SIGNED_IN = "sign in on the site's page in this conversation first";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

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
 * The shop kept with its reads (and `line` as its `shared_sign_in`, when given), for `task`;
 * `writes` keeps the shopping list's write too, with writes on. Afterwards every grant, count
 * and mark is gone.
 * @param {{ line?: boolean, writes?: boolean }} options
 * @param {(paths: { toml: string, dir: string }) => Promise<void>} task
 */
async function withSignInShop({ line, writes = false }, task) {
  await withShopRecording("", async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(shopDescription({ list: writes })),
    );
    const toml = PathUtils.join(folder, "shop.toml");
    const only = [READ, "get-api-search", ...(writes ? [LIST_WRITE] : [])];
    await IOUtils.writeUTF8(
      toml,
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = [${only.map((id) => `"${id}"`).join(", ")}]\nwrite = ${writes}\n` +
        (line === undefined ? "" : `shared_sign_in = ${line}\n`),
    );
    await ConfigHost.reload();
    // The rates hold across tasks (agent-apis behaviour 47): none counted at the start.
    ApiHost.rates.clear();
    try {
      await task({ toml, dir });
    } finally {
      AgentGate.revoke();
      ApiHost.rates.clear();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/**
 * A conversation of the built-in agent with its own container, under a grant, its task running.
 * @param {string} name
 */
function conversation(name) {
  const conn = `builtin:api-record-signin-${name}`;
  const uid = Services.uuid.generateUUID().toString().slice(1, -1);
  /** @type {Parameters<typeof builtinHello>[1]} */
  const state = {};
  builtinHello(conn, state, { client: `built-in · ${name}` });
  AgentTabOwners.storedId(conn, uid);
  AgentGate.grantConnection(conn);
  AgentGate.task(conn, true);
  const userContextId = WorkspaceStore.createConversationContainer(uid);
  return {
    conn,
    userContextId,
    /** @param {string} [operation] */
    read: (operation = READ) =>
      runAgentCommand(conn, state, "agent-api-call", { service: "shop", operation }),
    /** A write or a batch. @param {Record<string, unknown>} args */
    call: (args) => runAgentCommand(conn, state, "agent-api-call", { service: "shop", ...args }),
    async close() {
      AgentGate.task(conn, false);
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(userContextId);
      await WorkspaceStore.deleteConversationContainer(uid);
    },
  };
}

/**
 * The error a call ended with, or null when it ended with a result.
 * @param {Promise<unknown>} call
 * @returns {Promise<Error | null>}
 */
const errorOf = (call) =>
  call.then(
    () => null,
    (/** @type {Error} */ e) => e,
  );

/** The sign-in question that waits, once there is one. */
async function signInQuestion() {
  await until(
    () => AgentGate.waiting.some((q) => q.what?.shareSignIn === true),
    "the sign-in question",
  );
  return /** @type {AskedQuestion} */ (AgentGate.waiting.find((q) => q.what?.shareSignIn === true));
}

/** @param {AskedQuestion} q */
const textOf = (q) =>
  questionLine(q, { grantMinutes: 0 })
    .parts.map((p) => p.text)
    .join("");

const fileText = (/** @type {string} */ path) => IOUtils.readUTF8(path);
const usersSeen = async () => (await shopLog()).map((e) => e.user);

// Behaviours 41 and 43: asked before anything is sent, under the conversation's grant, showing
// the call; `y` writes the line, the call goes on with the agent workspace's cookies, no cookie
// reaches the conversation's container, and other conversations then call without a question,
// one whose own container holds a cookie included.
addShopTask(async function y_lets_every_conversation_use_the_agent_workspaces_sign_in() {
  await withSignInShop({}, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    const two = conversation("two");
    try {
      const pending = one.read();
      const q = await signInQuestion();
      Assert.deepEqual(await usersSeen(), [], "nothing is sent before the answer");
      const text = textOf(q);
      Assert.stringContains(
        text,
        "wants to use your sign-in on example.com for shop in every chat: it is the agent " +
          "workspace's, and this chat's own tabs are not signed in",
      );
      Assert.stringContains(text, "GET");
      Assert.stringContains(
        questionLine(q, { grantMinutes: 0 }).hint,
        "y yes, in every chat · n no, sign in in this chat's own tab",
      );
      // `a` and a count are no answer to it (behaviour 41); `y` is one yes and makes no grant.
      const grantsBefore = AgentGate.grants().length;
      Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: null }), null, "a: none");
      Assert.equal(AgentGate.answer(q.id, { kind: "grant", minutes: 5 }), null, "a count: none");
      AgentGate.answer(q.id, { kind: "once" });
      const got = /** @type {{ status: number }} */ (await pending);
      Assert.equal(got.status, 200, "the call went on");
      Assert.equal(AgentGate.grants().length, grantsBefore, "the yes made no grant");
      Assert.stringContains(await fileText(toml), "shared_sign_in = true\n");
      Assert.deepEqual(await usersSeen(), ["ann"], "with the agent workspace's cookies");
      Assert.equal(shopSessionCookie(one.userContextId), null, "none copied to the conversation");
      await until(
        () => shopNoticeText().includes("every conversation's calls use the agent workspace's"),
        "the notice of the yes",
      );
      // Another conversation, whose own container holds a cookie, calls with ann's, unasked.
      await signInShop(two.userContextId, "bob");
      const asked = AgentGate.waiting.length;
      await two.read();
      Assert.equal(AgentGate.waiting.length, asked, "no question");
      Assert.deepEqual(await usersSeen(), ["ann", "ann"], "the agent workspace's, not bob's");
      Assert.equal(shopSessionCookie(two.userContextId), "bob", "its own stays as it was");
    } finally {
      await one.close();
      await two.close();
    }
  });
});

// Behaviour 41: `n` writes `false`, refuses with where to sign in, and is not asked again, in
// that conversation or another.
addShopTask(async function n_keeps_each_conversation_to_its_own_sign_in() {
  await withSignInShop({}, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    const two = conversation("two");
    try {
      const pending = one.read();
      AgentGate.answer((await signInQuestion()).id, { kind: "deny" });
      await Assert.rejects(pending, new RegExp(NOT_SIGNED_IN));
      Assert.stringContains(await fileText(toml), "shared_sign_in = false\n");
      const asked = AgentGate.waiting.length;
      await Assert.rejects(two.read(), new RegExp(NOT_SIGNED_IN));
      Assert.equal(AgentGate.waiting.length, asked, "not asked again");
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
    } finally {
      await one.close();
      await two.close();
    }
  });
});

// Behaviour 41 and M89: a write whose question could not show every field of its body is
// refused before the sign-in question, which would otherwise be asked (and could write the line)
// for a call that is never sent; here a list body of 17 lines of 2 fields (decision 53).
addShopTask(async function a_write_too_wide_to_show_is_refused_before_the_sign_in_question() {
  await withSignInShop({}, async ({ toml, dir }) => {
    const description = shopDescription({ list: true });
    const lines = /** @type {ShopRecordedOperation} */ (
      description.operations.find(
        (/** @type {{ id: string }} */ o) => o.id === "post-api-list-items",
      )
    );
    description.operations.push({
      ...lines,
      id: "patch-api-list-lines",
      method: "PATCH",
      path: "/api/list/lines",
      body: { type: "json", list: true, fields: { product: "number", quantity: "number" } },
    });
    await IOUtils.writeUTF8(
      PathUtils.join(apisFolder(dir), "shop.recorded.json"),
      descriptionText(description),
    );
    await IOUtils.writeUTF8(
      toml,
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = ["${READ}", "patch-api-list-lines"]\nwrite = true\n`,
    );
    await ConfigHost.reload();
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("wide");
    try {
      const body = Array.from({ length: 17 }, () => ({ product: 1, quantity: 1 }));
      const error = await errorOf(one.call({ operation: "patch-api-list-lines", body }));
      Assert.stringContains(String(error?.message), "this body has 34, more than 32");
      Assert.ok(
        !AgentGate.waiting.some((q) => q.what?.shareSignIn === true),
        "no sign-in question",
      );
      Assert.ok(!(await fileText(toml)).includes("shared_sign_in"), "no line written");
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
    } finally {
      await one.close();
    }
  });
});

// Behaviours 41 and 44: no question for an MCP agent, nor when the conversation's own container
// holds a cookie, nor when the agent workspace's holds none; then the notice names both
// remedies, once a task, and no tool error names the key.
addShopTask(async function no_question_when_a_yes_would_change_nothing() {
  await withSignInShop({}, async () => {
    const one = conversation("one");
    try {
      // Neither container is signed in: refused with the notice, no question.
      const e = await errorOf(one.read());
      Assert.equal(e?.message, NOT_SIGNED_IN);
      Assert.ok(!String(e?.message).includes("shared_sign_in"), "the error names no key");
      Assert.equal(AgentGate.waiting.length, 0, "no question");
      await until(
        () => shopNoticeText().includes("this conversation is not signed in on example.com"),
        "behaviour 44's notice",
      );
      Assert.stringContains(shopNoticeText(), ":api set shop shared_sign_in on");
      // Its own sign-in: no question, its own cookies.
      await signInShop(one.userContextId, "bob");
      await signInShop(shopAgentContainer(), "ann");
      await one.read();
      Assert.deepEqual(await usersSeen(), ["bob"]);
      // An MCP agent's call is made in the agent workspace already.
      const c = new Client(/** @type {number} */ (VimmaControl.port));
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const id = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the find asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(id);
      const r = await c.call("agent-api-call", { service: "shop", operation: READ });
      Assert.equal(r.result?.status, 200);
      Assert.deepEqual(await usersSeen(), ["bob", "ann"]);
      c.close();
    } finally {
      await one.close();
    }
  });
});

// Behaviour 41: a question that ends unanswered (a stop) writes nothing, shows the notice and
// is not asked again in that task; the next task asks again.
addShopTask(async function a_stop_writes_nothing_and_the_task_is_not_asked_again() {
  await withSignInShop({}, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    try {
      const pending = one.read();
      await signInQuestion();
      AgentGate.withdraw(one.conn);
      await Assert.rejects(pending, new RegExp(NOT_SIGNED_IN));
      Assert.ok(!(await fileText(toml)).includes("shared_sign_in"), "nothing written");
      await until(
        () => shopNoticeText().includes("this conversation is not signed in"),
        "the notice",
      );
      await Assert.rejects(one.read(), new RegExp(NOT_SIGNED_IN));
      Assert.equal(AgentGate.waiting.length, 0, "not asked again in that task");
      AgentGate.task(one.conn, false);
      AgentGate.task(one.conn, true);
      const again = one.read();
      AgentGate.answer((await signInQuestion()).id, { kind: "deny" });
      await Assert.rejects(again, new RegExp(NOT_SIGNED_IN));
    } finally {
      await one.close();
    }
  });
});

// Behaviours 41 and 43: two conversations' calls raise one question and both go on by its
// answer; `:api set` typed while one waits denies it as `changed` and writes nothing more.
addShopTask(async function one_question_for_two_calls_and_a_change_while_it_waits() {
  await withSignInShop({}, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    const two = conversation("two");
    try {
      const first = one.read();
      const q = await signInQuestion();
      const second = two.read();
      await TestUtils.waitForTick();
      Assert.equal(
        AgentGate.waiting.filter((x) => x.what?.shareSignIn === true).length,
        1,
        "one question",
      );
      AgentGate.answer(q.id, { kind: "once" });
      await Promise.all([first, second]);
      Assert.deepEqual(await usersSeen(), ["ann", "ann"], "both went on");

      // A change of the file while the question waits.
      await IOUtils.writeUTF8(toml, (await fileText(toml)).replace("shared_sign_in = true\n", ""));
      await ConfigHost.reload();
      const third = one.read();
      const q3 = await signInQuestion();
      await typeShopCommand("api set shop shared_sign_in off");
      // The command says its notice once the file is read again, after the service already
      // reads `false`: answered before that notice, the answer's would be replaced by it.
      await until(
        () =>
          shopNoticeText() ===
          "shop: each conversation's calls use its own sign-in on example.com " +
            "(:api set shop shared_sign_in on changes it)",
        "the command's notice",
      );
      Assert.equal(ApiHost.service("shop")?.sharedSignIn, false, "the command wrote it");
      AgentGate.answer(q3.id, { kind: "once" });
      const e = await errorOf(third);
      Assert.ok(/changed/.test(String(e?.message)), `denied as changed: ${e?.message}`);
      Assert.stringContains(await fileText(toml), "shared_sign_in = false\n");
      // The notice says what the file holds: the answer wrote nothing.
      await until(() => shopNoticeText().includes("nothing was written"), "the answer's notice");
      Assert.ok(!shopNoticeText().includes("every conversation's calls use"), "no false notice");
    } finally {
      await one.close();
      await two.close();
    }
  });
});

/** A write of one line to the shopping list. @param {number} product */
const listWrite = (product) => ({ operation: LIST_WRITE, body: { product, quantity: 1 } });

/** The call's own question of `conn`, once it waits. @param {string} conn */
async function ownQuestion(conn) {
  const own = () => AgentGate.waiting.find((q) => q.conn === conn && q.what?.shareSignIn !== true);
  await until(own, "the call's own question");
  return /** @type {AskedQuestion} */ (own());
}

// Behaviours 26 and 41 (M87, M89): a write raises the sign-in question before its own, showing
// its method and address and none of its fields; after the `y` the write asks its own question,
// which names the agent workspace's sign-in, and nothing is sent before that yes.
addShopTask(async function a_write_raises_the_question_before_its_own() {
  await withSignInShop({ writes: true }, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    try {
      const pending = one.call(listWrite(7));
      const q = await signInQuestion();
      const text = textOf(q);
      Assert.stringContains(
        text,
        "wants to call shop with the agent workspace's sign-in on example.com: this " +
          "conversation has none of its own",
      );
      Assert.ok(
        text.endsWith(
          "Allow it for shop, in every conversation? · it starts with POST " +
            "example.com/api/list/items",
        ),
        `the write's method and address, last: ${text}`,
      );
      Assert.ok(!text.includes("quantity"), "the write's fields are in its own question");
      Assert.equal(
        AgentGate.waiting.filter((x) => x.conn === one.conn).length,
        1,
        "the write's own question waits for this answer",
      );
      AgentGate.answer(q.id, { kind: "once" });
      const own = await ownQuestion(one.conn);
      Assert.stringContains(await fileText(toml), "shared_sign_in = true\n");
      Assert.deepEqual(await usersSeen(), [], "the yes to the sign-in sends no write");
      Assert.stringContains(
        textOf(own),
        " wants to send a request with the agent workspace's sign-in on example.com: shop → " +
          "POST https://example.com/api/list/items  product 7, quantity 1",
      );
      AgentGate.answer(own.id, { kind: "once" });
      Assert.equal(/** @type {{ status: number }} */ (await pending).status, 200);
      Assert.deepEqual(await usersSeen(), ["ann"], "sent with the agent workspace's cookies");
      Assert.equal(shopSessionCookie(one.userContextId), null, "none copied to the conversation");
    } finally {
      await one.close();
    }
  });
});

// Behaviours 26 and 41 (M87, M89): a batch raises the question once, with its number of
// requests and the first one's method and address; `n` writes `false`, refuses the batch and
// sends none of it, and the batch's own question is never asked.
addShopTask(async function a_batch_raises_the_question_once_and_a_no_sends_none_of_it() {
  await withSignInShop({ writes: true }, async ({ toml }) => {
    await signInShop(shopAgentContainer(), "ann");
    const one = conversation("one");
    try {
      const pending = one.call({ calls: [listWrite(1), listWrite(2)] });
      const q = await signInQuestion();
      const text = textOf(q);
      Assert.stringContains(text, "wants to call shop with the agent workspace's sign-in");
      Assert.ok(
        text.endsWith(
          "Allow it for shop, in every conversation? · it starts with 2 requests, the first " +
            "POST example.com/api/list/items",
        ),
        `the batch's number of requests and its first one's method and address: ${text}`,
      );
      Assert.equal(
        AgentGate.waiting.filter((x) => x.what?.shareSignIn === true).length,
        1,
        "one question for the batch",
      );
      AgentGate.answer(q.id, { kind: "deny" });
      await Assert.rejects(pending, new RegExp(NOT_SIGNED_IN));
      Assert.stringContains(await fileText(toml), "shared_sign_in = false\n");
      Assert.equal(AgentGate.waiting.length, 0, "the batch's own question is not asked");
      Assert.deepEqual(await usersSeen(), [], "nothing was sent");
    } finally {
      await one.close();
    }
  });
});

// Behaviour 42: `:api set <name> shared_sign_in on|off` writes the line with its notices, and is
// refused for a published service.
addShopTask(async function api_set_shared_sign_in_with_its_notices() {
  await withSignInShop({}, async ({ toml, dir }) => {
    await typeShopCommand("api set shop shared_sign_in on");
    await until(
      () =>
        shopNoticeText() ===
        "shop: every conversation's calls use the agent workspace's sign-in on example.com " +
          "(:api set shop shared_sign_in off ends it)",
      "the notice of on",
    );
    Assert.stringContains(await fileText(toml), "shared_sign_in = true\n");
    await typeShopCommand("api set shop shared_sign_in off");
    await until(
      () =>
        shopNoticeText() ===
        "shop: each conversation's calls use its own sign-in on example.com " +
          "(:api set shop shared_sign_in on changes it)",
      "the notice of off",
    );
    Assert.stringContains(await fileText(toml), "shared_sign_in = false\n");
    await IOUtils.writeUTF8(
      PathUtils.join(apisFolder(dir), "pets.toml"),
      'spec = "https://example.com/openapi.json"\nbase = "https://example.com"\n',
    );
    await ConfigHost.reload();
    await typeShopCommand("api set pets shared_sign_in on");
    await until(
      () => shopNoticeText().includes("shared_sign_in is for a service recorded"),
      "refused for a published service",
    );
  });
});

// agent-apis decision 62 with recorded-apis behaviour 42: `:api ` lists every subcommand first,
// each once, `record` and `export` after `add`, so that they are found before any service exists
// and in the list's first rows; then the names, `shared_sign_in` for a recorded service among
// them, in every build.
addShopTask(async function api_completes_every_subcommand_and_the_recorded_keys() {
  await withSignInShop({}, async () => {
    const verbs = [
      "list",
      "add ",
      "record ",
      "export ",
      "refresh",
      "token ",
      "set ",
      "rename ",
      "log ",
      "confirm ",
      "keep ",
      "drop ",
      "remove ",
      "restore ",
    ];
    const words = apiCompletions();
    Assert.deepEqual(words.slice(0, verbs.length), verbs, "every subcommand first");
    for (const w of [
      "export shop",
      "set shop shared_sign_in on",
      "set shop shared_sign_in off",
      "set shop write_allowance off",
      "set shop write on",
      "token shop --forget",
    ]) {
      Assert.ok(words.includes(w), w);
    }
    // A vimma.feature.api_record pref left in a profile by an earlier build changes nothing.
    await SpecialPowers.pushPrefEnv({ set: [["vimma.feature.api_record", false]] });
    try {
      Assert.deepEqual(apiCompletions(), words, "the same words with the old pref set to false");
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  });
});
