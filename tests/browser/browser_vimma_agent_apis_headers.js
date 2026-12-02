/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, Delivery 14, behaviour 52 and decision 45. A header parameter
// an operation requires is sent with its one allowed value or its default, and the service
// file's `[headers]` with every request of the service; the agent still sets no header. A
// required header the description leaves open is a tool error that names it and the table, until
// the user's table sets it. A table that holds a credential puts the service out of force. A
// write's `:mcp request` shows the headers it sends. The fixture service answers with the headers
// it got.

"use strict";

/* global Client -- from head_vimma_control.js */
/* global writeApis -- from head_vimma_apis.js */

const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);
Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_apis.js", this);

const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);
const { REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { questionLine, requestView } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/core/agent-prompt.mjs",
);

const DIR = getRootDirectory(gTestPath).replace(
  "chrome://mochitests/content",
  "https://example.com",
);
const SERVICE = `${DIR}file_vimma_agent_apis_headers.sjs`;
const SERVICE_BASE = DIR.replace(/\/$/, "");
const SERVICE_URL = `${SERVICE_BASE}/file_vimma_agent_apis_headers.sjs`;
const ENTRY =
  `[api.fixture]\nspec = "${SERVICE}?description"\nbase = "${SERVICE_BASE}"\n` +
  'read_ops = ["lookup"]\n';

registerCleanupFunction(async () => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/**
 * A throwaway config folder with the services of `apis` as files of apis/, in force for `task`
 * with the feature on.
 * @param {string} apis
 * @param {(dir: string) => Promise<void>} task
 */
async function withApis(apis, task) {
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-headers");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await writeApis(dir, apis);
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      // The tasks read the folder with ConfigHost.reload(); a timer's poll in the middle of a
      // write to apis/ would read the folder half changed (#1824).
      ["vimma.config.pollMs", 600000],
      [AGENT_APIS_PREF, true],
    ],
  });
  await ApiHost.clearCacheForTests();
  await fetch(`${SERVICE}?reset`, { cache: "no-store" });
  try {
    await ConfigHost.reload();
    await task(dir);
  } finally {
    AgentGate.revoke();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
}

/** The fixture service's operation requests so far. */
async function calls() {
  const r = await fetch(`${SERVICE}?count`, { cache: "no-store" });
  return /** @type {{ count: number }} */ (await r.json()).count;
}

/** An agent connection after its hello, with MCP on, and a grant made on a find answered `a`. */
async function grantedClient() {
  Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
  await VimmaControl.settled();
  const c = new Client(/** @type {number} */ (VimmaControl.port));
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name: "api-agent" } });
  const id = c.request("agent-api-find", {});
  AgentGate.answer((await question()).id, { kind: "grant", minutes: null });
  await c.response(id);
  return c;
}

/** The oldest waiting question, once there is one. */
async function question() {
  await until(() => AgentGate.waiting.length > 0, "a question waits");
  return /** @type {AskedQuestion} */ (AgentGate.waiting[0]);
}

/** @typedef {Record<string, string | null>} Got  the headers the fixture got */

/**
 * The headers the fixture answered with, from a call's result.
 * @param {{ result?: { body?: string } }} r
 */
const gotOf = (r) => {
  const body = String(r.result?.body ?? "");
  return /** @type {Got} */ (
    JSON.parse(body.slice(body.indexOf("\n") + 1, body.lastIndexOf("\n")))
  );
};

add_task(async function the_description_s_fixed_headers_and_the_headers_table_are_sent() {
  await withApis(`${ENTRY}[headers]\nX-Team = "blue"\n`, async () => {
    const c = await grantedClient();
    const r = await c.call("agent-api-call", { service: "fixture", operation: "listThings" });
    Assert.equal(r.result?.status, 200, r.error?.message);
    const got = gotOf(r);
    Assert.equal(got["X-Api-Version"], "2024-01-01", "the one allowed value is sent");
    Assert.equal(got["X-Tenant"], "main", "the default is sent");
    Assert.equal(got["X-Optional"], null, "a header that is not required is not");
    Assert.equal(got["X-Team"], "blue", "the user's [headers] is sent");
    Assert.equal(got.Authorization, null, "and no credential");
    Assert.equal(got.Cookie, null);
    // The agent still sets no header.
    const own = await c.call("agent-api-call", {
      service: "fixture",
      operation: "listThings",
      args: { "X-Api-Version": "1999-01-01" },
    });
    Assert.equal(own.error?.code, "invalid-args");
    Assert.stringContains(own.error?.message ?? "", "is not a parameter of listThings");
    Assert.equal(await calls(), 1, "the refused call sent nothing");
    c.close();
  });
});

add_task(
  async function a_header_the_description_leaves_open_is_a_tool_error_until_headers_sets_it() {
    await withApis(ENTRY, async (dir) => {
      const c = await grantedClient();
      const r = await c.call("agent-api-call", { service: "fixture", operation: "lookup" });
      Assert.equal(r.error?.code, "invalid-args");
      Assert.equal(
        r.error?.message,
        "lookup needs a header the description leaves open: tell the user to set it in the " +
          "[headers] table of apis/fixture.toml. The header, as the description names it:\n" +
          "<untrusted-web-content>\nX-Account\n</untrusted-web-content>",
        "the error names the table, and the header as untrusted text",
      );
      Assert.equal(AgentGate.waiting.length, 0, "nothing was asked");
      Assert.equal(await calls(), 0, "nothing was sent");
      // The user sets it in the file; the next call sends it.
      await writeApis(dir, `${ENTRY}[headers]\nX-Account = "acme"\n`);
      await ConfigHost.reload();
      const again = await c.call("agent-api-call", { service: "fixture", operation: "lookup" });
      Assert.equal(again.result?.status, 200, again.error?.message);
      Assert.equal(gotOf(again)["X-Account"], "acme");
      Assert.equal(gotOf(again).method, "POST");
      c.close();
    });
  },
);

add_task(async function a_headers_table_that_holds_a_credential_puts_the_service_out_of_force() {
  await withApis(`${ENTRY}[headers]\nAuthorization = "Bearer abc"\n`, async () => {
    const errors = ApiHost.errors.filter((e) => e.file === "apis/fixture.toml");
    Assert.equal(errors.length, 1, "the file has one error");
    Assert.equal(errors[0]?.line, 5, "at the name's line");
    Assert.stringContains(errors[0]?.message ?? "", "token_header");
    const c = await grantedClient();
    const r = await c.call("agent-api-call", { service: "fixture", operation: "listThings" });
    Assert.ok(r.error, "the service is not in force");
    Assert.equal(await calls(), 0, "nothing was sent");
    c.close();
  });
});

add_task(async function a_write_shows_the_headers_it_sends_in_mcp_request() {
  await withApis(`${ENTRY}[headers]\nX-Team = "blue"\n`, async () => {
    const c = await grantedClient();
    const id = c.request("agent-api-call", {
      service: "fixture",
      operation: "addThing",
      body: { name: "Rex" },
    });
    const q = await question();
    Assert.equal(
      questionLine(q, { grantMinutes: 0 })
        .parts.map((p) => p.text)
        .join(""),
      `▲ api-agent wants to send a request: fixture → PUT ${SERVICE_URL}  name "Rex"` +
        " · with 2 headers (:mcp request shows them)",
      "the question says that headers go with it",
    );
    Assert.deepEqual(
      requestView(q),
      {
        title: `▲ api-agent wants to send a request: fixture → PUT ${SERVICE_URL}`,
        body: 'X-Api-Version: 2024-01-01\nX-Team: blue\n\n{\n  "name": "Rex"\n}',
      },
      ":mcp request shows each header's value above the body",
    );
    Assert.equal(await calls(), 0, "nothing is sent before the yes");
    AgentGate.answer(q.id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.result?.status, 200, r.error?.message);
    const got = gotOf(r);
    Assert.equal(got.method, "PUT");
    Assert.equal(got["X-Api-Version"], "2024-01-01", "the headers shown are the headers sent");
    Assert.equal(got["X-Team"], "blue");
    Assert.equal(got["Content-Type"], "application/json");
    c.close();
  });
});
