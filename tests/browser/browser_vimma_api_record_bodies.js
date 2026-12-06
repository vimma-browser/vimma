/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/recorded-apis.md, behaviours 9, 23 and 56. The request shapes real shops'
// scripts send are recorded as sent and called again in the same shape: a GET with a Content-Type
// and no body, a form, JSON sent as text/plain, JSON in the shop's own media type and a tRPC
// batch keyed "0", and (decisions 48 and 53) a JSON list of lines, which asks every time. The
// fixture shop (file_vimma_api_record_shop.sjs) answers 415 to a body of another type.

"use strict";

/* global requestLongerTimeout -- the browser-chrome harness (browser-test.js) */
/* global Client -- from head_vimma_control.js */
/* global apisFolder -- from head_vimma_apis.js */
/* global SHOP_ORIGIN, installShop, shopLog, shopAgentContainer, signInShop, withShopRecording,
   addShopTask, openShop, showShopTab, shopCall, typeShopCommand, shopPromptText,
   shopStatusText, untilShopStopped -- from head_vimma_api_record.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_api_record.js", this);

// Every write of the shop is sent a second after the one before (behaviour 28).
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
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { descriptionText } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/recorded-description.mjs",
);
const { questionLine } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

registerCleanupFunction(() => AgentGate.revoke());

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

/** The media type of a logged Content-Type. @param {string | null | undefined} t */
const media = (t) => (t ?? "").split(";")[0].trim().toLowerCase();

/** The shop's own JSON type, which `/api/list/pin` alone takes (behaviour 56). */
const LIST_TYPE = "application/vnd.shop.list+json;version=1";

/** Each page call and the operation it is recorded as, with the body it shapes. */
const CALLS = /** @type {const} */ ([
  ["searchTyped", ["oat"], "get-api-search", null],
  [
    "formAdd",
    [2, 1],
    "post-api-list-form",
    { type: "form", fields: { product: "string", quantity: "string" } },
  ],
  [
    "note",
    [3],
    "post-api-list-note",
    { type: "json", contentType: "text/plain", fields: { product: "number" } },
  ],
  ["pin", [5], "post-api-list-pin", { type: "json", fields: { product: "number" } }],
  [
    "trpcAdd",
    [4, 1],
    "post-api-trpc-p1",
    { type: "json", fields: { 0: { json: { product: "number", quantity: "number" } } } },
  ],
]);

addShopTask(async function each_request_shape_is_recorded_and_called_as_sent() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await showShopTab(shop);
    await typeShopCommand("api record shop");
    await until(() => shopPromptText().includes("Record example.com"), "the question shows");
    EventUtils.synthesizeKey("y", {});
    await until(() => ApiRecorder.running?.name === "shop", "y starts the recording");
    for (const [fn, args] of CALLS) {
      Assert.equal((await shopCall(shop, fn, [...args])).status, 200, `the page's ${fn}`);
    }
    /** What the page sent, by path. */
    const pageSent = new Map((await shopLog()).map((e) => [e.path, e]));
    await until(() => shopStatusText().includes("● rec shop 5"), "the mark counts five");
    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    for (const [fn, , id, body] of CALLS) {
      const op = seen.description.operations.find((/** @type {{ id: string }} */ o) => o.id === id);
      Assert.ok(op, `${fn} is recorded as ${id}`);
      Assert.equal(op?.callable, true, `${id} can be called`);
      Assert.deepEqual(op?.body, body, `${id} keeps its body as the page sent it`);
    }
    // Behaviour 56: the shop's own type is kept with its operation, its space dropped.
    Assert.equal(
      pageSent.get("/api/list/pin")?.contentType,
      "application/vnd.shop.list+json; version=1",
      "the page sent the shop's own type",
    );
    const pinOp = seen.description.operations.find(
      (/** @type {{ id: string }} */ o) => o.id === "post-api-list-pin",
    );
    Assert.equal(pinOp?.contentType, LIST_TYPE, "the recording keeps the body's own type");

    // Kept with writes on, then called by an agent under a grant, each write asked once.
    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(seen.description),
    );
    const only = CALLS.map(([, , id]) => `"${id}"`).join(", ");
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "groceries"\nonly = [${only}]\n` +
        "write = true\n",
    );
    await ConfigHost.reload();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    try {
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const id = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the find asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(id);
      /** @param {Record<string, unknown>} args */
      const call = async (args) => {
        const asked = AgentGate.waiting.length;
        let done = false;
        const reply = c
          .response(c.request("agent-api-call", { service: "shop", ...args }))
          .finally(() => (done = true));
        if (args.operation !== "get-api-search") {
          await until(() => done || AgentGate.waiting.length > asked, "the write asks");
          if (!done) {
            AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting.at(-1)).id, {
              kind: "once",
            });
          }
        }
        return reply;
      };
      const calls = [
        { operation: "get-api-search", args: { q: "rye" } },
        { operation: "post-api-list-form", body: { product: "6", quantity: "2" } },
        { operation: "post-api-list-note", body: { product: 7 } },
        { operation: "post-api-list-pin", body: { product: 9 } },
        {
          operation: "post-api-trpc-p1",
          args: { p1: "list.add", batch: "1" },
          body: { 0: { json: { product: 8, quantity: 1 } } },
        },
      ];
      for (const args of calls) {
        const before = (await shopLog()).length;
        const r = await call(args);
        Assert.equal(r.result?.status, 200, `${args.operation}: ${r.error?.message ?? "200"}`);
        const sent = (await shopLog()).slice(before).at(-1);
        const page = pageSent.get(sent?.path ?? "");
        if (args.operation === "get-api-search") continue;
        Assert.equal(
          media(sent?.contentType),
          media(page?.contentType),
          `${args.operation} is sent with the page's type`,
        );
      }
      const log = await shopLog();
      const last = (/** @type {string} */ path) => log.filter((e) => e.path === path).at(-1);
      Assert.equal(last("/api/search")?.contentType, "", "a read without a body has no type");
      Assert.equal(last("/api/list/form")?.body, "product=6&quantity=2");
      Assert.equal(last("/api/list/note")?.body, '{"product":7}');
      Assert.equal(last("/api/list/pin")?.body, '{"product":9}');
      Assert.equal(
        last("/api/list/pin")?.contentType,
        LIST_TYPE,
        "the call sends the body under the kept type, whole",
      );
      Assert.equal(last("/api/trpc/list.add")?.body, '{"0":{"json":{"product":8,"quantity":1}}}');
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});

// Decisions 48 and 53: a write whose page sends a JSON list (K-Ruoka's basket) is recorded by its
// elements' fields and called with a list, each element's fields shown on its question; it asks
// every time, `m` is not offered and covers nothing, and a list over the cap is refused before
// anything is asked.
addShopTask(async function a_list_body_is_callable_and_asks_every_time() {
  await installShop();
  await signInShop(shopAgentContainer(), "agent");
  await withShopRecording("", async ({ dir }) => {
    const shop = await openShop();
    await showShopTab(shop);
    await typeShopCommand("api record shop");
    await until(() => shopPromptText().includes("Record example.com"), "the question shows");
    EventUtils.synthesizeKey("y", {});
    await until(() => ApiRecorder.running?.name === "shop", "y starts the recording");
    const page = await shopCall(shop, "linesPatch", [
      [
        { product: 1, quantity: 2 },
        { product: 2, quantity: 1 },
      ],
    ]);
    Assert.equal(page.status, 200, "the page's list");
    await until(() => shopStatusText().includes("● rec shop 1"), "the mark counts one");
    await typeShopCommand("api record stop");
    const seen = await untilShopStopped();
    const id = "patch-api-list-lines";
    const op = seen.description.operations.find((/** @type {{ id: string }} */ o) => o.id === id);
    Assert.equal(op?.callable, true, `${id} can be called`);
    Assert.deepEqual(op?.body, {
      type: "json",
      list: true,
      fields: { product: "number", quantity: "number" },
    });

    const folder = apisFolder(dir);
    await IOUtils.makeDirectory(folder, { createAncestors: true, ignoreExisting: true });
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.recorded.json"),
      descriptionText(seen.description),
    );
    await IOUtils.writeUTF8(
      PathUtils.join(folder, "shop.toml"),
      `source = "recorded"\nsite = "example.com"\npurpose = "groceries"\nonly = ["${id}"]\n` +
        "write = true\n",
    );
    await ConfigHost.reload();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    try {
      await c.handshake({ protocol: 2, role: "agent" });
      await c.call("agent-hello", { client: { name: "shop-agent" } });
      const find = c.request("agent-api-find", {});
      await until(() => AgentGate.waiting.length > 0, "the find asks");
      AgentGate.answer(/** @type {AskedQuestion} */ (AgentGate.waiting[0]).id, {
        kind: "grant",
        minutes: null,
      });
      await c.response(find);
      const sig = await c.response(c.request("agent-api-find", { service: "shop", operation: id }));
      Assert.stringContains(
        JSON.stringify(sig.result),
        "Body (application/json, an array of objects with these fields)",
        "the signature says the body is a list",
      );

      /** A list call under the grant: it asks, offers no m, and is sent after a y. */
      const asked = async (/** @type {unknown[]} */ body) => {
        const before = AgentGate.waiting.length;
        const pending = c.response(
          c.request("agent-api-call", { service: "shop", operation: id, body }),
        );
        await until(() => AgentGate.waiting.length > before, "the list's write asks");
        const q = /** @type {AskedQuestion} */ (AgentGate.waiting.at(-1));
        Assert.ok(!(/** @type {{ more?: unknown }} */ (q.what).more), "no m on a list body");
        const line = questionLine(q, { grantMinutes: 0 });
        Assert.equal(line.hint, "y send it · n stop · :mcp request shows it whole");
        // An m that is not offered is no answer: the question stays.
        Assert.equal(AgentGate.answer(q.id, { kind: "more" }), null, "m is refused");
        Assert.ok(
          AgentGate.waiting.some((w) => w.id === q.id),
          "the question still waits",
        );
        AgentGate.answer(q.id, { kind: "once" });
        return { line, r: await pending };
      };
      const first = await asked([
        { product: 3, quantity: 4 },
        { product: 1, quantity: 1 },
      ]);
      Assert.equal(first.r.result?.status, 200, first.r.error?.message ?? "200");
      Assert.stringContains(
        first.line.parts.map((/** @type {{ text: string }} */ p) => p.text).join(""),
        "[0].product 3, [0].quantity 4, [1].product 1, [1].quantity 1",
        "the question shows each element's fields",
      );
      const sent = (await shopLog()).filter((e) => e.path === "/api/list/lines").at(-1);
      Assert.equal(sent?.body, '[{"product":3,"quantity":4},{"product":1,"quantity":1}]');
      Assert.equal(media(sent?.contentType), "application/json");
      // The same write again asks again: no allowance was made or covers it.
      const again = await asked([{ product: 3, quantity: 5 }]);
      Assert.equal(again.r.result?.status, 200);
      Assert.deepEqual(AgentGate.writeAllowances(), [], "no allowance");

      // Over the cap, an object, or a field the page never sent: refused before any question.
      const waiting = AgentGate.waiting.length;
      const lines = Array.from({ length: 33 }, () => ({ product: 1, quantity: 1 }));
      for (const [body, says] of /** @type {[unknown, string][]} */ ([
        [lines, "body is a list of 1 to 32 objects for patch-api-list-lines"],
        [{ product: 1, quantity: 1 }, "body is a list of 1 to 32 objects"],
        [[{ product: 1, price: 0 }], "body[0].price is not a field Vimma recorded"],
      ])) {
        const r = await c.call("agent-api-call", { service: "shop", operation: id, body });
        Assert.stringContains(String(r.error?.message), says);
      }
      Assert.equal(AgentGate.waiting.length, waiting, "nothing was asked");
    } finally {
      c.close();
      AgentGate.revoke();
      await ApiHost.forgetRecordedForTests();
      clearDenies();
    }
  });
});
