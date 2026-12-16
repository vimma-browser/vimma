/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviour 29, decision 14 (security RA11). A read of the
// kept fixture shop (head_vimma_api_record.js) whose reply is not JSON or reports an unknown
// persisted query marks its operation stale at once; three replies in a row of another status
// class, HTML error pages included, or that lack a field the shape holds mark it, the fields
// only of an operation seen three times or more; one JSON 404 goes back to
// the agent and marks nothing; a 401 says where to sign in, by the call's container, and marks nothing. A stale
// operation is refused before anything is sent, and `:api` says `stale` with the count.
// Behaviour 30 and decision 62 (security RA13): recording the kept shop again shows the diff at
// the stop, on `:api record stop` and on any other stop; `n` keeps the old description, `y`
// replaces the operations the new recording saw and keeps the others as they were, in `only`
// too, adds nothing to `only`, leaves `write` and the site as they were, clears the stale marks
// of what it saw and keeps those of what it did not, and ends every standing allowance; the read
// label (`read_ops`) of an operation not seen stays (decision 20); a recording on another site is
// refused.

"use strict";

/* global waitUntil, runCommandLine, shownNoticeText, shownPromptText -- from head.js */
/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, setShopDrift, shopAgentContainer, signInShop,
   signOutShop, shopDescription, withShopRecording, addShopTask, openShop, showShopTab, shopCall,
   loadShopTab, untilShopStopped, shopLeftovers -- from head_vimma_api_record.js */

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
const { apiItems } = ChromeUtils.importESModule("chrome://browser/content/vimma/core/api-list.mjs");
const { ranNotice } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);
const { UNTRUSTED_OPEN, UNTRUSTED_CLOSE } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);
const { VimmaHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/VimmaHost.sys.mjs",
);
const { ApiRecorder } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiRecorder.sys.mjs",
);

const PRODUCT = "get-api-products-p1";
const SEARCH = "query-SearchProducts";
const STALE_FILE = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-recorded-stale.json");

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
 * The shop kept with its reads, the agent workspace signed in, for `task` with an MCP agent
 * under a grant and the folder of the service files, with `extra` lines at the end of its file;
 * afterwards every grant, count and mark is gone.
 * @param {(c: Client, folder: string) => Promise<void>} task @param {string} [extra]
 */
async function withStaleShop(task, extra = "") {
  await withShopRecording("", async ({ dir }) => {
    await installShop();
    await ApiHost.forgetRecordedForTests();
    // The rates of every agent's reads (30 in 10 s) would carry from one task into the next.
    await ApiHost.clearCacheForTests();
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(shopDescription()),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "weekly groceries"\n` +
        `only = ["${PRODUCT}", "get-api-search", "get-api-basket", "${SEARCH}"]\nwrite = false\n` +
        extra,
    );
    await ConfigHost.reload();
    await signInShop(shopAgentContainer(), "ann");
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    try {
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const id = c.request("agent-api-find", {});
      await waitUntil(() => AgentGate.waiting.length > 0, "the find asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(id);
      await task(c, folder);
    } finally {
      c.close();
      await setShopDrift("off");
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
}

/**
 * A read of the shop by `c`.
 * @param {Client} c @param {string} operation @param {Record<string, unknown>} [args]
 */
const read = (c, operation, args = {}) =>
  c.call("agent-api-call", { service: "shop", operation, args });
const productRead = (/** @type {Client} */ c) => read(c, PRODUCT, { p1: "1" });
/**
 * A read of the shop by `c` with agent-apis' loop breakers (five failures in a row, the same
 * read four times in a minute) reset first, so that the stale count, which they leave as it is,
 * is what a test of it sees.
 * @param {Client} c @param {string} operation @param {Record<string, unknown>} [args]
 */
const again = (c, operation, args = {}) => {
  ApiHost.rates.clear();
  return read(c, operation, args);
};

/** The kept shop's row in `:api`. */
async function shopRow() {
  const items = apiItems(await ApiHost.list());
  return items.find((i) => i.display === "shop")?.detail ?? "";
}

// Behaviour 29: a reply that is not JSON and an unknown persisted query each mark the operation
// stale at once, a missing field at the third reply in a row; the call that found it is the stale
// tool error, the next is refused before anything is sent, and `:api` says so with the count.
addShopTask(async function each_drift_signal_marks_the_operation_stale() {
  await withStaleShop(async (c) => {
    await setShopDrift("html", { path: "/api/products" });
    let r = await productRead(c);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", `${PRODUCT} of shop no longer matches the site`);
    const sent = (await shopLog()).length;
    r = await productRead(c);
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site");
    Assert.equal((await shopLog()).length, sent, "a stale operation sends nothing");
    // Another operation still goes.
    Assert.equal((await read(c, "get-api-search", { q: "oat" })).result?.status, 200);

    // An argument may select fewer fields: two replies without one mark nothing.
    await setShopDrift("fewer", { path: "/api/basket" });
    for (const n of [1, 2]) {
      r = await read(c, "get-api-basket");
      Assert.equal(r.result?.status, 200, `${n}: returned to the agent`);
    }
    Assert.stringContains(await shopRow(), "stale (1 operation)", "two without a field: no mark");
    r = await read(c, "get-api-basket");
    Assert.stringContains(r.error?.message ?? "", "get-api-basket of shop no longer matches");

    await setShopDrift("pq");
    r = await c.call("agent-api-call", {
      service: "shop",
      operation: SEARCH,
      body: { term: "oat", first: 2 },
    });
    Assert.stringContains(r.error?.message ?? "", `${SEARCH} of shop no longer matches`);

    Assert.stringContains(await shopRow(), "stale (3 operations)");
    // Kept in the profile across restarts: ids only, with the description they were made under.
    const ids = ["get-api-basket", PRODUCT, SEARCH].sort();
    /** @type {{ shop?: { ids: string[], description: unknown } }} */
    let kept = {};
    await waitUntil(async () => {
      kept = await IOUtils.readJSON(STALE_FILE()).catch(() => ({}));
      return kept.shop?.ids.length === ids.length;
    }, "the marks are written");
    Assert.deepEqual(kept.shop?.ids, ids);
    Assert.equal(typeof kept.shop?.description, "string");
  });
});

// Behaviours 24 and 29: the user is told. The call whose reply marks the operation stale says so
// once, by its method and path, with what to do next; each later call is refused before anything
// is sent, and its notice says it was not called, where and why, never that it called.
addShopTask(async function the_user_is_told_of_the_mark_and_of_each_refusal() {
  await withStaleShop(async (c) => {
    /** @type {string[]} what the user was told: each notice, and each call's under the grant */
    const told = [];
    /** @param {GateEvent | undefined} e */
    const onGate = (e) => {
      if (e?.kind === "notice") told.push(e.text);
      if (e?.kind === "ran") told.push(ranNotice(e, Infinity, 0));
    };
    AgentGate.addListener(onGate);
    try {
      await setShopDrift("html", { path: "/api/products" });
      await productRead(c);
      const marked =
        "shop: GET /api/products/{p1} no longer matches example.com, so agents use the site's " +
        "pages for it. Record shop again: :api record shop";
      Assert.deepEqual(
        told,
        ["shop-agent called the shop API at example.com (grant)", marked],
        "the call, then the mark once, in plain words",
      );
      told.length = 0;
      await productRead(c);
      Assert.deepEqual(told, [
        "shop-agent did not call the shop API at example.com: GET /api/products/{p1} no longer " +
          "matches the site; record shop again: :api record shop",
      ]);
    } finally {
      AgentGate.removeListener(onGate);
    }
  });
});

// Behaviour 29: two calls sent before either reply marked the operation both come back stale;
// the user is told of the mark once.
addShopTask(async function two_calls_that_find_the_drift_together_say_it_once() {
  await withStaleShop(async (c) => {
    /** @type {string[]} */
    const told = [];
    /** @param {GateEvent | undefined} e */
    const onGate = (e) => {
      if (e?.kind === "notice") told.push(e.text);
    };
    AgentGate.addListener(onGate);
    try {
      await setShopDrift("html", { path: "/api/products" });
      const [a, b] = await Promise.all([
        read(c, PRODUCT, { p1: "1" }),
        read(c, PRODUCT, { p1: "2" }),
      ]);
      for (const r of [a, b]) Assert.stringContains(r.error?.message ?? "", "no longer matches");
      Assert.equal(
        told.filter((t) => t.startsWith("shop: GET /api/products")).length,
        1,
        `${told}`,
      );
    } finally {
      AgentGate.removeListener(onGate);
    }
  });
});

// Behaviour 29: a find marks a stale operation's line with the next step, so that the next agent
// uses the pages instead of a call that is refused; a fresh one is not marked.
addShopTask(async function a_find_marks_a_stale_operation() {
  await withStaleShop(async (c) => {
    await setShopDrift("html", { path: "/api/products" });
    Assert.stringContains((await productRead(c)).error?.message ?? "", "no longer matches");
    const found = await c.call("agent-api-find", { service: "shop", query: "products search" });
    const lines = String(
      /** @type {{ operations?: string }} */ (found.result ?? {}).operations,
    ).split("\n");
    const line = (/** @type {string} */ id) => lines.find((l) => l.startsWith(`${id}  `)) ?? "";
    const mark = "  stale: use the site's pages until the user records shop again";
    Assert.ok(line(PRODUCT).endsWith(mark), `the stale one is marked: ${line(PRODUCT)}`);
    Assert.ok(line("get-api-search").length > 0, "the fresh one is listed");
    Assert.ok(!line("get-api-search").includes("stale"), "the fresh one is not marked");
    const sig = await c.call("agent-api-find", { service: "shop", operation: PRODUCT });
    const signature = String(/** @type {{ signature?: string }} */ (sig.result ?? {}).signature);
    Assert.stringContains(signature, mark, "its signature too");
    // The list of services counts the stale operations on the service's row.
    const list = await c.call("agent-api-find", {});
    const rows = /** @type {{ services?: { name: string, stale?: number }[] }} */ (
      list.result ?? {}
    ).services;
    Assert.equal(rows?.find((r) => r.name === "shop")?.stale, 1, "the row counts it");

    // After a restart the mark comes from the profile: a find with the service named is the
    // first thing an agent does, before any call or `:api` reads the marks.
    await waitUntil(async () => {
      const kept = await IOUtils.readJSON(STALE_FILE()).catch(() => ({}));
      return kept.shop?.ids.includes(PRODUCT);
    }, "the mark is written");
    await ApiHost.reloadRecordedForTests();
    const again = await c.call("agent-api-find", { service: "shop", query: "products search" });
    const after = String(/** @type {{ operations?: string }} */ (again.result ?? {}).operations)
      .split("\n")
      .find((l) => l.startsWith(`${PRODUCT}  `));
    Assert.ok(after?.endsWith(mark), `still marked after a restart: ${after}`);
  });
});

// Behaviour 29: the fields every reply of an operation seen fewer than three times held say too
// little of what the site always sends, so a reply without them is no drift (the search was seen
// twice).
addShopTask(async function a_field_missing_from_an_operation_seen_twice_marks_nothing() {
  await withStaleShop(async (c) => {
    await setShopDrift("field", { path: "/api/search" });
    for (const q of ["oat", "rye", "tea", "jam"]) {
      Assert.equal((await read(c, "get-api-search", { q })).result?.status, 200, q);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "nothing is stale");
  });
});

// Behaviour 29, decision 14: one JSON 404 goes back to the agent and marks nothing; two replies
// of another class then one of the recorded class mark nothing; three in a row mark it. The
// basket's read takes no argument, so every value of it is the recording's own (decision 58).
addShopTask(async function three_replies_of_another_class_in_a_row_mark_it() {
  await withStaleShop(async (c) => {
    await setShopDrift("status", { code: 404, path: "/api/basket" });
    let r = await again(c, "get-api-basket");
    Assert.equal(r.result?.status, 404, "returned to the agent");
    r = await again(c, "get-api-basket");
    Assert.equal(r.result?.status, 404);
    await setShopDrift("off");
    r = await again(c, "get-api-basket");
    Assert.equal(r.result?.status, 200, "the recorded class starts the count again");
    await setShopDrift("status", { code: 404, path: "/api/basket" });
    for (const n of [1, 2]) {
      Assert.equal((await again(c, "get-api-basket")).result?.status, 404, `${n}`);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "two in a row mark nothing");
    r = await again(c, "get-api-basket");
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site", "the third does");
    Assert.stringContains(await shopRow(), "stale (1 operation)");
  });
});

// Behaviour 29, decision 14: a page that is not JSON with a status of another class (an error
// page) is counted as any reply of another class: one marks nothing, the third in a row does.
// The 404s go to the basket, whose values are all the recording's own; a 502 counts whatever
// the agent chose (decision 58).
addShopTask(async function an_html_error_page_counts_towards_the_three() {
  await withStaleShop(async (c) => {
    await setShopDrift("html-error", { code: 404, path: "/api/basket" });
    for (const n of [1, 2]) {
      const r = await again(c, "get-api-basket");
      Assert.ok(!(r.error?.message ?? "").includes("no longer matches"), `${n}: not stale`);
      // The site's error page is not shown to the agent, only its status.
      Assert.equal(r.result?.status, 404, `${n}: the status comes back`);
      Assert.ok(!JSON.stringify(r).includes("Just a moment"), `${n}: the page is not shown`);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "two in a row mark nothing");
    let r = await again(c, "get-api-basket");
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site", "the third does");

    // Another product each time, so that the loop breaker (the same read four times) stays out.
    const nth = (/** @type {number} */ n) => again(c, PRODUCT, { p1: String(n) });
    await setShopDrift("html-error", { code: 502, path: "/api/products" });
    for (const n of [4, 5]) await nth(n);
    Assert.stringContains(await shopRow(), "stale (1 operation)", "two 502s mark nothing");
    r = await nth(6);
    Assert.stringContains(r.error?.message ?? "", "no longer matches the site", "the third does");
    Assert.stringContains(await shopRow(), "stale (2 operations)");
  });
});

// Decision 58: a 4xx to a call that carried a value the agent chose is the site refusing that
// value, not a change of the site. Three 400s to a search with the agent's words (Verkkokauppa's
// `Invalid user` for a missing session id), and 404s to products the agent named, leave the
// operations fresh, and the next right call is answered.
addShopTask(async function an_agents_wrong_arguments_leave_the_operation_fresh() {
  await withStaleShop(async (c) => {
    await setShopDrift("status", { code: 400, path: "/api/search", said: "Invalid user" });
    for (const q of ["oat", "rye", "tea", "jam"]) {
      const r = await again(c, "get-api-search", { q });
      Assert.equal(r.result?.status, 400, `${q}: the 400 goes back to the agent`);
      Assert.stringContains(
        JSON.stringify(r.result ?? null),
        "Invalid user",
        `${q}: with what it said`,
      );
    }
    // Product 15 has a path but no product: a JSON 404, as for a wrong id.
    for (const id of ["15", "16", "18", "19"]) {
      Assert.equal((await again(c, PRODUCT, { p1: id })).result?.status, 404, id);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "nothing is stale");
    await setShopDrift("off");
    const right = await again(c, "get-api-search", { q: "bread" });
    Assert.equal(right.result?.status, 200, "the right arguments are answered");
    Assert.stringContains(JSON.stringify(right.result ?? null), "Rye bread");
    Assert.equal((await again(c, PRODUCT, { p1: "1" })).result?.status, 200);
  });
});

// Decision 58: drift that is the site's still marks an operation the agent calls with its own
// arguments: a reply whose recorded fields are gone, at the third in a row, and a 5xx run.
addShopTask(async function a_changed_reply_still_marks_a_call_with_arguments_stale() {
  await withStaleShop(async (c) => {
    await setShopDrift("field", { path: "/api/products" });
    for (const n of [1, 2]) {
      Assert.equal((await again(c, PRODUCT, { p1: String(n) })).result?.status, 200, `${n}`);
    }
    Assert.ok(!(await shopRow()).includes("stale"), "two replies without the fields mark nothing");
    let r = await again(c, PRODUCT, { p1: "3" });
    Assert.stringContains(r.error?.message ?? "", `${PRODUCT} of shop no longer matches the site`);

    await setShopDrift("status", { code: 500, path: "/api/search" });
    for (const q of ["oat", "rye"]) {
      Assert.equal((await again(c, "get-api-search", { q })).result?.status, 500, q);
    }
    r = await again(c, "get-api-search", { q: "tea" });
    Assert.stringContains(r.error?.message ?? "", "get-api-search of shop no longer matches");
    Assert.stringContains(await shopRow(), "stale (2 operations)");
  });
});

// Behaviour 29: a 401 or 403 is a sign-in matter, never drift: it says where to sign in, by the
// call's container, and three of them mark nothing.
addShopTask(async function a_401_says_where_to_sign_in_and_marks_nothing() {
  await withStaleShop(async (c) => {
    await setShopDrift("status", { code: 401, path: "/api/basket", said: "" });
    for (let i = 0; i < 3; i++) {
      const r = await read(c, "get-api-basket");
      Assert.equal(
        r.error?.message,
        "shop: the site answered 401: sign in on the site's pages in the agent workspace, " +
          "then call again",
      );
    }
    Assert.ok(!(await shopRow()).includes("stale"), "nothing is stale");
    // A reply that says why is told, as untrusted content: the cause may be another than a
    // sign-in (K-Ruoka's 409 and Lidl's 401 named a client too old and a type).
    const why = "Client version is too old - reload";
    await setShopDrift("status", { code: 401, path: "/api/basket", said: why });
    Assert.equal(
      (await read(c, "get-api-basket")).error?.message,
      `shop: the site answered 401 and said:\n${UNTRUSTED_OPEN}\n${why}\n${UNTRUSTED_CLOSE}\n` +
        "If it asks you to sign in, sign in on the site's pages in the agent workspace, then " +
        "call again; otherwise use the site's pages",
    );
    await setShopDrift("status", { code: 409, path: "/api/basket", said: why });
    const conflict = await read(c, "get-api-basket");
    Assert.equal(conflict.result?.status, 409);
    Assert.equal(
      conflict.result?.problem,
      "the service refused the call (409): its reply says why",
    );
    Assert.stringContains(conflict.result?.body ?? "", why, "its body says why");
    await setShopDrift("status", { code: 401, path: "/api/basket", said: "" });
    // A conversation's call made in its own container says so.
    const conn = "builtin:api-record-stale";
    const uid = Services.uuid.generateUUID().toString().slice(1, -1);
    /** @type {Parameters<typeof builtinHello>[1]} */
    const state = {};
    builtinHello(conn, state, { client: "built-in · stale" });
    AgentTabOwners.storedId(conn, uid);
    AgentGate.grantConnection(conn);
    const own = WorkspaceStore.createConversationContainer(uid);
    try {
      await signInShop(own, "bob");
      await Assert.rejects(
        runAgentCommand(conn, state, "agent-api-call", {
          service: "shop",
          operation: "get-api-basket",
        }),
        /sign in on the site's pages in this conversation, then call again/,
      );
    } finally {
      AgentGate.disconnect(conn);
      forgetAgentConnection(conn);
      signOutShop(own);
      await WorkspaceStore.deleteConversationContainer(uid);
    }
  });
});

const SHOP_TOML = (/** @type {string} */ folder) => PathUtils.join(folder, "shop.toml");
const SHOP_JSON = (/** @type {string} */ folder) => PathUtils.join(folder, "shop.recorded.json");
const REPLACE = "shop was recorded again on example.com: ";

/**
 * Records the shop again as the user does (`:api record shop`, `y`), with the page's own reads
 * of a product, a search and the session, in `tab` or a new shop tab, and hands back the tab;
 * the recording runs.
 * @param {MozTabbrowserTab | null} [tab]
 */
async function recordShopAgain(tab = null) {
  const shop = tab ?? (await openShop());
  await showShopTab(shop);
  await runCommandLine("api record shop");
  await waitUntil(
    () => shownPromptText().includes("Record example.com"),
    "the record question shows",
  );
  EventUtils.synthesizeKey("y");
  await waitUntil(() => ApiRecorder.running?.name === "shop", "the kept name records again");
  await shopCall(shop, "product", [1]);
  await shopCall(shop, "search", ["oat"]);
  await shopCall(shop, "session");
  await waitUntil(() => ApiRecorder.status()?.count === 3, "three operations seen");
  return shop;
}

/** The kept shop's `only`, as its file reads now. @param {string} folder */
async function keptOnly(folder) {
  const service = ApiHost.service("shop");
  Assert.ok(service, "the shop is in force");
  Assert.stringContains(await IOUtils.readUTF8(SHOP_TOML(folder)), "only = [");
  return service?.only ?? [];
}

// Behaviour 30, decision 62, RA13: the diff at `:api record stop`; `n` changes nothing and says
// what is still stale; `y` replaces what the new recording saw, keeps the six operations it did
// not see in the description and in `only`, adds nothing to `only` (the session, a read outside
// it, stays out), keeps `write = false` and the site, clears the stale mark of the product, which
// it saw, and moves the service's revision on, which ends every standing allowance.
addShopTask(async function a_new_recording_shows_its_diff_and_replaces_only_on_yes() {
  await withStaleShop(async (c, folder) => {
    await setShopDrift("html", { path: "/api/products" });
    await productRead(c);
    await setShopDrift("off");
    Assert.stringContains(await shopRow(), "stale (1 operation)");
    const toml = await IOUtils.readUTF8(SHOP_TOML(folder));
    const json = await IOUtils.readUTF8(SHOP_JSON(folder));
    const revision = ApiHost.revision("shop");

    const shop = await recordShopAgain();
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "the diff is asked at the stop");
    const asked = shownPromptText();
    // The page read three operations the kept description holds; the other six stay.
    Assert.stringContains(asked, `no longer stale: ${PRODUCT}`);
    Assert.stringContains(asked, "6 not seen this time stay as they were");
    for (const word of ["gone", "agents can no longer call", "new, not kept"]) {
      Assert.ok(!asked.includes(word), `nothing is ${word}`);
    }
    Assert.stringContains(
      asked,
      "Replace what it saw? Agents get no new operation.   y replace · n keep the old one",
    );
    EventUtils.synthesizeKey("n");
    await waitUntil(
      () => shownNoticeText() === `shop: the kept description stays; still stale: ${PRODUCT}`,
      "n keeps it and says what is still stale",
    );
    Assert.equal(await IOUtils.readUTF8(SHOP_TOML(folder)), toml, "n leaves the file");
    Assert.equal(await IOUtils.readUTF8(SHOP_JSON(folder)), json, "n leaves the description");
    Assert.stringContains(await shopRow(), "stale (1 operation)", "n leaves the marks");
    Assert.equal(ApiHost.revision("shop"), revision, "n leaves the allowances");

    await recordShopAgain(shop);
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "asked again");
    const seen = await untilShopStopped();
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () =>
        shownNoticeText() ===
        "shop: the new recording is in force; 6 operations not seen stay as they were",
      "y replaces what it saw",
    );
    const replaced = JSON.parse(await IOUtils.readUTF8(SHOP_JSON(folder)));
    const keptIds = shopDescription().operations.map((op) => op.id);
    Assert.deepEqual(
      replaced.operations.map((/** @type {{ id: string }} */ op) => op.id),
      keptIds,
      "the description still holds every operation",
    );
    for (const op of seen.description.operations) {
      Assert.deepEqual(
        replaced.operations.find((/** @type {{ id: string }} */ o) => o.id === op.id)?.seen,
        op.seen,
        `${op.id} is the new recording's`,
      );
    }
    Assert.deepEqual(
      await keptOnly(folder),
      [PRODUCT, "get-api-search", "get-api-basket", SEARCH],
      "only keeps the operations not seen",
    );
    const now = await IOUtils.readUTF8(SHOP_TOML(folder));
    Assert.stringContains(now, "write = false", "writes stay off");
    Assert.stringContains(now, 'site = "example.com"', "the site stays");
    Assert.ok(!now.includes("get-api-session"), "the new read is not approved");
    Assert.ok(!(await shopRow()).includes("stale"), "the marks are cleared");
    await waitUntil(async () => {
      const kept = await IOUtils.readJSON(STALE_FILE()).catch(() => ({ shop: 1 }));
      return !("shop" in kept);
    }, "and gone from the profile");
    Assert.greater(ApiHost.revision("shop"), revision, "every standing allowance ends");

    const again = await productRead(c);
    Assert.equal(again.result?.status, 200, `the product reads again: ${again.error?.message}`);
    const refused = await read(c, "get-api-session");
    Assert.ok(refused.error, "an operation outside only is refused");
  });
});

// Decision 60 with decision 20: the read label of an operation the new recording did not see
// stays with it, since the operation stays as it was; the question names no label.
addShopTask(async function a_yes_keeps_the_read_label_of_an_operation_not_seen() {
  await withStaleShop(async (_c, folder) => {
    const labelled = 'read_ops = ["post-api-favourites"]\n';
    await recordShopAgain();
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "the diff is asked");
    Assert.ok(!shownPromptText().includes("no longer labelled reads"), "no label is dropped");
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText().startsWith("shop: the new recording is in force"),
      "y replaces what it saw",
    );
    Assert.ok(!shownNoticeText().includes("labelled"), "the notice names no label");
    const now = await IOUtils.readUTF8(SHOP_TOML(folder));
    Assert.stringContains(now, labelled, "the label stays");
    Assert.deepEqual(ApiHost.service("shop")?.readOps, ["post-api-favourites"], "and in force");
    Assert.stringContains(now, "write = false", "writes stay off");
  }, 'read_ops = ["post-api-favourites"]\n');
});

// Decision 60: an operation the new recording did not see keeps its stale mark, since nothing
// showed it matches the site again; the question and the notice of `y` name it, and a call of it
// is still refused before anything is sent.
addShopTask(async function a_stale_operation_not_seen_again_stays_stale() {
  await withStaleShop(async (c) => {
    await setShopDrift("html", { path: "/api/basket" });
    await read(c, "get-api-basket");
    await setShopDrift("off");
    Assert.stringContains(await shopRow(), "stale (1 operation)");
    await recordShopAgain();
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "the diff is asked");
    Assert.stringContains(shownPromptText(), "still stale, not seen this time: get-api-basket");
    Assert.ok(!shownPromptText().includes("no longer stale"), "nothing stale was seen");
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText().startsWith("shop: the new recording is in force"),
      "y replaces what it saw",
    );
    Assert.stringContains(shownNoticeText(), "; still stale: get-api-basket");
    Assert.stringContains(await shopRow(), "stale (1 operation)", "the mark stays");
    const before = (await shopLog()).length;
    const r = await read(c, "get-api-basket");
    Assert.stringContains(String(r.error?.message), "no longer matches");
    Assert.equal((await shopLog()).length, before, "refused before anything is sent");
    await waitUntil(async () => {
      const kept = await IOUtils.readJSON(STALE_FILE()).catch(() => ({}));
      return JSON.stringify(kept.shop?.ids) === '["get-api-basket"]';
    }, "the mark is in the profile under the new description");
  });
});

// Decision 60, security review: an operation marked stale while the question waits keeps its
// mark through the `y`, since the new recording did not see it.
addShopTask(async function a_mark_made_while_the_question_waits_stays() {
  await withStaleShop(async (c) => {
    await recordShopAgain();
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "the diff is asked");
    Assert.ok(!shownPromptText().includes("still stale"), "nothing was stale when asked");
    await setShopDrift("html", { path: "/api/basket" });
    await read(c, "get-api-basket");
    await setShopDrift("off");
    Assert.stringContains(await shopRow(), "stale (1 operation)", "marked while asked");
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText().startsWith("shop: the new recording is in force"),
      "y replaces what it saw",
    );
    Assert.stringContains(shownNoticeText(), "; still stale: get-api-basket");
    Assert.stringContains(await shopRow(), "stale (1 operation)", "the mark stays");
  });
});

// Behaviour 30 with behaviour 4: a stop that is not the command (here its tab closing) asks too,
// once no field of the window has the keys.
addShopTask(async function a_stop_by_closing_its_tab_asks_too() {
  await withStaleShop(async (_c, folder) => {
    const shop = await recordShopAgain();
    // The address bar has the keys as the tab closes (and the emptied workspace's new tab takes
    // them too): the question waits, so that what the user types there does not answer it.
    gURLBar.focus();
    await waitUntil(() => VimmaHost.promptBusy(window), "the address bar has the keys");
    BrowserTestUtils.removeTab(shop);
    shopLeftovers.tabs.delete(shop);
    await untilShopStopped();
    await ApiHost.replacePlan("shop");
    Assert.equal(shownPromptText(), "", "nothing is asked while the keys are taken");
    await waitUntil(() => gURLBar.focused, "the new tab's address bar has the keys");
    EventUtils.synthesizeKey("KEY_Escape");
    await waitUntil(
      () => shownPromptText().startsWith(REPLACE),
      "the diff is asked once they are free",
    );
    EventUtils.synthesizeKey("y");
    await waitUntil(() => shownNoticeText().startsWith("shop: the new recording is in force"), "y");
    Assert.deepEqual(await keptOnly(folder), [PRODUCT, "get-api-search", "get-api-basket", SEARCH]);
  });
});

// RA13: a `y` to a question about a service file or a description that changed meanwhile
// replaces and narrows nothing.
addShopTask(async function a_yes_after_the_file_changed_replaces_nothing() {
  await withStaleShop(async (_c, folder) => {
    // `y` only as typed: a `Y` (a Vim key of its own) closes the question and replaces nothing.
    const before = await IOUtils.readUTF8(SHOP_TOML(folder));
    await recordShopAgain();
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "asked");
    EventUtils.synthesizeKey("Y", { shiftKey: true });
    await waitUntil(() => shownPromptText() === "", "Y closes the question");
    Assert.equal(await IOUtils.readUTF8(SHOP_TOML(folder)), before, "Y replaces nothing");

    await recordShopAgain(gBrowser.selectedTab);
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "asked");
    const json = await IOUtils.readUTF8(SHOP_JSON(folder));
    const toml = (await IOUtils.readUTF8(SHOP_TOML(folder))).replace("weekly", "daily");
    await IOUtils.writeUTF8(SHOP_TOML(folder), toml);
    await ConfigHost.reload();
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText() === "shop changed while you were asked; nothing was replaced",
      "refused",
    );
    Assert.equal(await IOUtils.readUTF8(SHOP_JSON(folder)), json, "the description stays");
    Assert.equal(await IOUtils.readUTF8(SHOP_TOML(folder)), toml, "only stays");

    // The description itself changed while the question waited: `only` is not narrowed either.
    await recordShopAgain(gBrowser.selectedTab);
    await runCommandLine("api record stop");
    await waitUntil(() => shownPromptText().startsWith(REPLACE), "asked again");
    const other = descriptionText(shopDescription({ marker: "brand" }));
    await IOUtils.writeUTF8(SHOP_JSON(folder), other);
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText() === "shop changed while you were asked; nothing was replaced",
      "refused again",
    );
    Assert.equal(await IOUtils.readUTF8(SHOP_JSON(folder)), other, "the edited description stays");
    Assert.equal(await IOUtils.readUTF8(SHOP_TOML(folder)), toml, "only is not narrowed");
  });
});

// Behaviour 1: the kept name records again only on its own site.
addShopTask(async function a_kept_service_records_again_only_on_its_site() {
  await withStaleShop(async () => {
    const other = await loadShopTab(shopAgentContainer(), "https://example.org/");
    shopLeftovers.tabs.add(other);
    await showShopTab(other);
    Assert.deepEqual(ApiRecorder.check(window, "shop"), {
      error:
        "the name shop is taken by apis/shop.toml, a recording of example.com: choose another name",
    });
  });
});

// Decision 73: on a site kept already, no name records the kept service again, and another
// name's question says the site is kept.
addShopTask(async function a_kept_site_is_named_in_the_question() {
  await withStaleShop(async () => {
    await showShopTab(await openShop());
    Assert.deepEqual(
      ApiRecorder.check(window, null),
      { site: "example.com", name: "shop" },
      "no name: the kept service's",
    );
    Assert.deepEqual(
      ApiRecorder.check(window, "shop2"),
      { site: "example.com", name: "shop2", keptAs: "shop" },
      "another name: the kept one is named",
    );
    await runCommandLine("api record shop2");
    await waitUntil(() => shownPromptText().includes("Record example.com"), "the question shows");
    Assert.stringContains(
      shownPromptText(),
      'Record example.com as "shop2"? example.com is already kept as shop (:api record shop ' +
        "records it again). The site may not allow",
      "the question says the site is kept",
    );
    EventUtils.synthesizeKey("n");
    await waitUntil(() => shownNoticeText() === "shop2: not recorded", "n records nothing");
  });
});

// Behaviour 60, decision 40 (RA16): the diff of a new recording lists each value the site sent
// every time that it adds or changes, with the old value; `n` writes none; `y` writes those
// lines, a changed one in place with its comment and a new one after its table's last line,
// removes no line (the user's own stays), and the service in force reads them.
addShopTask(async function a_new_recordings_diff_shows_its_values_and_a_yes_writes_them() {
  const tables =
    '\n[defaults]\n"source" = "webshop" # the page\'s\nmine = "by hand"\n\n' +
    '[headers]\nX-Shop-Build = "25103"\n';
  await withStaleShop(async (_c, folder) => {
    const shop = await openShop();
    /** The page's searches with a new build number, another source and a language. */
    const recordAgain = async () => {
      await showShopTab(shop);
      await runCommandLine("api record shop");
      await waitUntil(() => shownPromptText().includes("Record example.com"), "asked to record");
      EventUtils.synthesizeKey("y");
      await waitUntil(() => ApiRecorder.running?.name === "shop", "the kept name records again");
      for (const q of ["oat", "rye", "tea"]) {
        const query = new URLSearchParams({ q, source: "app", lang: "fi" });
        const r = await shopCall(shop, "send", [
          "GET",
          `/api/search?${query}`,
          undefined,
          { "X-Shop-Build": "25104" },
        ]);
        Assert.equal(r.status, 200, `the page's search for ${q}`);
      }
      await waitUntil(() => ApiRecorder.status()?.count === 1, "one operation seen");
      await runCommandLine("api record stop");
      await waitUntil(() => shownPromptText().startsWith(REPLACE), "the diff is asked at the stop");
      return shownPromptText();
    };
    const toml = await IOUtils.readUTF8(SHOP_TOML(folder));
    Assert.stringContains(toml, tables, "the kept file holds the old values");

    const asked = await recordAgain();
    Assert.stringContains(
      asked,
      "3 values the site sent every time: lang fi (new), source app (was webshop), " +
        "X-Shop-Build 25104 (was 25103)",
      "the question lists each value added or changed, with the old one",
    );
    Assert.stringContains(asked, "Replace what it saw and write the values?");
    Assert.ok(!asked.includes("by hand"), "a line the new recording lacks is not listed");
    EventUtils.synthesizeKey("n");
    await waitUntil(
      () => shownNoticeText().startsWith("shop: the kept description stays"),
      "n keeps it",
    );
    Assert.equal(await IOUtils.readUTF8(SHOP_TOML(folder)), toml, "n writes no value");

    await recordAgain();
    EventUtils.synthesizeKey("y");
    await waitUntil(
      () => shownNoticeText().startsWith("shop: the new recording is in force"),
      "y replaces it",
    );
    Assert.stringContains(shownNoticeText(), "; 3 values written (:api shows them)");
    const now = await IOUtils.readUTF8(SHOP_TOML(folder));
    Assert.stringContains(
      now,
      '\n[defaults]\n"source" = "app" # the page\'s\nmine = "by hand"\nlang = "fi"\n\n' +
        '[headers]\nX-Shop-Build = "25104"\n',
      "y writes the values in place and after the table's last line, and removes none",
    );
    const service = ApiHost.service("shop");
    Assert.deepEqual(service?.defaults, [
      ["source", "app"],
      ["mine", "by hand"],
      ["lang", "fi"],
    ]);
    Assert.deepEqual(service?.headers, [["X-Shop-Build", "25104"]]);
    const json = await IOUtils.readUTF8(SHOP_JSON(folder));
    for (const value of ["25104", '"app"', "by hand"]) {
      Assert.ok(!json.includes(value), `the description holds no kept value: ${value}`);
    }
  }, tables);
});
