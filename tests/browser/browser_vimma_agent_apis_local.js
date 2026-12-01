/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// Spec: docs/specs/agent-apis.md, decision 4 and Delivery 4: a public name that resolves to a
// local address is refused at connect time, before the request is written. The test maps a
// public-looking name to 127.0.0.1 (network.dns.localDomains), connects directly (no proxy:
// Firefox's local network check does not see through one) and counts the bytes a plain TCP
// listener there receives. The request is https, so the first bytes a connection that went
// ahead would write are its TLS hello; none may arrive.
//
// The control shows why Vimma does not rely on nsILoadInfo.parentIpAddressSpace alone: on a
// request whose triggering principal is the system principal, Firefox's local network check
// fails the first attempt and then allows it, because the permission manager allows every
// permission to the system principal (extensions/permissions/PermissionManager.cpp,
// CommonPrepareToTestPermission), and the request is sent after all.

"use strict";

/* global Client -- from head_vimma_control.js */

Services.scriptloader.loadSubScript(getRootDirectory(gTestPath) + "head_vimma_control.js", this);

const { ApiNet, REQUEST_ORIGIN } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/api-net.mjs",
);
const { ApiHost, AGENT_APIS_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/services/ApiHost.sys.mjs",
);
const { ConfigHost } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/config/ConfigHost.sys.mjs",
);
const { VimmaControl } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
);
const { AgentGate } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/AgentGate.sys.mjs",
);
const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
  "chrome://browser/content/vimma/host/mcp-ops.mjs",
);

// The request principal's session-only denies (api-net.mjs) do not outlive the file.
registerCleanupFunction(async () => {
  for (const p of Services.perms.all) {
    if (p.principal.origin.startsWith(REQUEST_ORIGIN)) Services.perms.removePermission(p);
  }
  Services.prefs.clearUserPref(MCP_ENABLED_PREF);
  await VimmaControl.settled();
});

const NAME = "lna.vimma-test.example";

/** @param {() => unknown} cond @param {string} msg */
const until = (cond, msg) => TestUtils.waitForCondition(cond, msg, 50, 200);

/**
 * A TCP listener on 127.0.0.1 that counts the connections it accepts, the bytes of the first
 * piece each one sends, and the connections that have ended, each of which it closes once it
 * has received something or the other side has closed.
 */
function listen() {
  const server = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  server.init(-1, true, -1);
  const seen = { accepted: 0, bytes: 0, closed: 0 };
  /** @type {nsISocketTransport[]} kept alive while the test reads them */
  const transports = [];
  server.asyncListen({
    onSocketAccepted(_server, transport) {
      seen.accepted++;
      transports.push(transport);
      const input = /** @type {nsIAsyncInputStream} */ (
        transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream)
      );
      const reader = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
      reader.setInputStream(input);
      const wait = () =>
        input.asyncWait(
          {
            onInputStreamReady() {
              try {
                const n = input.available();
                if (n === 0) throw new Error("closed");
                // The first bytes are enough: the connection is closed, so that a client
                // waiting for a TLS answer fails at once.
                seen.bytes += reader.readByteArray(n).length;
                throw new Error("seen");
              } catch {
                seen.closed++;
                transport.close(Cr.NS_OK);
              }
            },
          },
          0,
          0,
          Services.tm.mainThread,
        );
      wait();
    },
    onStopListening() {},
  });
  return { port: server.port, seen, stop: () => server.close() };
}

/**
 * Direct connections, NAME resolving to the loopback address, and speculative connections on
 * as in a user's profile (the test profile turns them off): an HTTP channel opens one before its
 * request, and Firefox's local network check does not cover it.
 */
async function direct() {
  await SpecialPowers.pushPrefEnv({
    set: [
      ["network.proxy.type", 0],
      ["network.dns.localDomains", NAME],
      ["network.http.speculative-parallel-limit", 20],
    ],
  });
}

/**
 * A plain chrome request to `url` with parentIpAddressSpace set to Public, as the spec's
 * Research proposed; resolves with the channel's status once it ends.
 * @param {string} url
 */
function systemRequest(url) {
  const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
  const channel = NetUtil.newChannel({
    uri: url,
    loadUsingSystemPrincipal: true,
    contentPolicyType: Ci.nsIContentPolicy.TYPE_OTHER,
  }).QueryInterface(Ci.nsIHttpChannel);
  channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS | Ci.nsIRequest.INHIBIT_CACHING;
  channel.loadInfo.parentIpAddressSpace = Ci.nsILoadInfo.Public;
  return new Promise((resolve) => {
    channel.asyncOpen({
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest() {},
      /** @param {nsIRequest} _r @param {nsIInputStream} stream @param {number} _o @param {number} count */
      onDataAvailable(_r, stream, _o, count) {
        NetUtil.readInputStream(stream, count);
      },
      /** @param {nsIRequest} _r @param {number} status */
      onStopRequest(_r, status) {
        resolve(status);
      },
    });
  });
}

add_task(async function a_system_principal_request_with_a_public_parent_space_is_still_sent() {
  await direct();
  const server = listen();
  try {
    await systemRequest(`https://${NAME}:${server.port}/`);
    await until(() => server.seen.closed > 0, "the listener saw its connection end");
    Assert.greater(
      server.seen.bytes,
      0,
      "the request went ahead: the attribute alone does not refuse a chrome request",
    );
  } finally {
    server.stop();
    await SpecialPowers.popPrefEnv();
  }
});

add_task(
  async function a_name_that_resolves_to_a_local_address_is_refused_before_the_request_is_written() {
    await direct();
    const server = listen();
    try {
      const r = await ApiNet.send({
        url: `https://${NAME}:${server.port}/pets?status=available`,
        method: "GET",
        maxBytes: 1024 * 1024,
        timeoutMs: 10_000,
      });
      Assert.equal(r.kind, "local", "the request is refused as a local address");
      // A connection that the check closes may have been accepted; it never carries a byte.
      await until(
        () => server.seen.closed === server.seen.accepted,
        "every connection the listener accepted has ended",
      );
      Assert.equal(server.seen.bytes, 0, "nothing was written: not even a TLS hello");
    } finally {
      server.stop();
      await SpecialPowers.popPrefEnv();
    }
  },
);

add_task(async function no_request_is_sent_while_firefoxs_local_network_check_is_off() {
  await direct();
  const server = listen();
  for (const pref of /** @type {[string, boolean | string][]} */ ([
    ["network.lna.enabled", false],
    ["network.lna.blocking", false],
    ["network.lna.skip-domains", NAME],
    ["network.lna.address_space.public.override", `127.0.0.1:${server.port}`],
  ])) {
    await SpecialPowers.pushPrefEnv({ set: [pref] });
    try {
      const r = await ApiNet.send({
        url: `https://${NAME}:${server.port}/`,
        method: "GET",
        maxBytes: 1024,
        timeoutMs: 10_000,
      });
      Assert.equal(r.kind, "unchecked", `${pref[0]} changed: nothing is sent`);
    } finally {
      await SpecialPowers.popPrefEnv();
    }
  }
  Assert.equal(server.seen.accepted, 0, "no connection was made");
  server.stop();
  await SpecialPowers.popPrefEnv();
});

/** A description with one read on `/pets`, written beside its service file in apis/. */
const DESCRIPTION = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "Local", version: "1" },
  paths: { "/pets": { get: { operationId: "listPets", summary: "List pets" } } },
});

add_task(async function vimma_api_call_to_a_name_of_a_local_address_sends_nothing() {
  await direct();
  const server = listen();
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-local");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await IOUtils.makeDirectory(PathUtils.join(dir, "apis"));
  await IOUtils.writeUTF8(PathUtils.join(dir, "apis", "pets.json"), DESCRIPTION);
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "near.toml"),
    `spec = "pets.json"\nbase = "https://${NAME}:${server.port}"\n`,
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, true],
      [MCP_ENABLED_PREF, true],
    ],
  });
  try {
    await ConfigHost.reload();
    await VimmaControl.settled();
    Assert.deepEqual(
      ApiHost.services.map((/** @type {{ name: string }} */ s) => s.name),
      ["near"],
      "the name passes the service file's own check: only the check at connect time can stop it",
    );
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "local-agent" } });
    const id = c.request("agent-api-call", { service: "near", operation: "listPets" });
    await until(() => AgentGate.waiting.length > 0, "the call is asked");
    AgentGate.answer(AgentGate.waiting[0].id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.equal(
      r.error?.message,
      `${NAME}:${server.port} is at a local address, which Vimma never sends API requests to; ` +
        "nothing was sent",
    );
    await until(
      () => server.seen.closed === server.seen.accepted,
      "every connection the listener accepted has ended",
    );
    Assert.equal(server.seen.bytes, 0, "nothing was written");
    Assert.ok(
      AgentGate.log.some(
        (/** @type {GateLogRow} */ e) => e.outcome === "stopped" && e.why === "local address",
      ),
      ":mcp log says why it stopped",
    );
    c.close();
  } finally {
    server.stop();
    await SpecialPowers.popPrefEnv();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
});

add_task(async function a_description_on_a_name_of_a_local_address_is_not_downloaded() {
  await direct();
  const server = listen();
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-local");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await IOUtils.makeDirectory(PathUtils.join(dir, "apis"));
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "near.toml"),
    `spec = "https://${NAME}:${server.port}/openapi.json"\nbase = "https://api.vimma-test.example"\n`,
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, true],
    ],
  });
  try {
    await ConfigHost.reload();
    const said = await ApiHost.refresh("near");
    Assert.equal(
      said.text,
      "api near: the description's address is at a local address, which Vimma does not download from",
    );
    await until(
      () => server.seen.closed === server.seen.accepted,
      "every connection the listener accepted has ended",
    );
    Assert.equal(server.seen.bytes, 0, "nothing was written");
  } finally {
    server.stop();
    await SpecialPowers.popPrefEnv();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
});

/** A name the native resolver gives a benchmarking address, which Firefox counts as public. */
const BENCH_NAME = "bench.vimma-test.example";
/** A name the native resolver gives a public address. */
const PUBLIC_NAME = "public.vimma-test.example";

// Delivery 6's review of Delivery 4: Firefox counts a few ranges as public that Vimma counts as
// local (benchmarking, documentation, IPv4-mapped loopback other than ::ffff:127.0.0.1, NAT64),
// so its check at connect time lets a request to them be written. A write resolves the name
// first and refuses before any channel opens when an address is local; a read does not need to,
// since the check once connected drops its reply unread.
add_task(async function a_write_to_a_name_firefox_counts_public_but_vimma_local_opens_no_channel() {
  await direct();
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride,
  );
  override.addIPOverride(BENCH_NAME, "198.18.0.7");
  override.addIPOverride(PUBLIC_NAME, "93.184.215.14");
  Services.dns.clearCache(true);
  let opened = 0;
  const observe = (/** @type {nsISupports} */ subject) => {
    const uri = /** @type {nsIChannel} */ (subject.QueryInterface(Ci.nsIChannel)).URI;
    if (uri.host === BENCH_NAME) opened++;
  };
  Services.obs.addObserver(observe, "http-on-opening-request");
  try {
    const url = `https://${BENCH_NAME}/pets`;
    const before = await ApiNet.resolve(url, 0);
    Assert.deepEqual(before, { kind: "local" }, "the name resolves to a local address");
    Assert.deepEqual(
      await ApiNet.resolve(`https://${PUBLIC_NAME}/`, 0),
      null,
      "a name that resolves to public addresses passes",
    );
    Assert.equal(opened, 0, "no channel was opened for the name");
  } finally {
    Services.obs.removeObserver(observe, "http-on-opening-request");
    override.clearHostOverride(BENCH_NAME);
    override.clearHostOverride(PUBLIC_NAME);
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
  }
});

add_task(async function vimma_api_call_write_to_a_name_vimma_counts_local_sends_nothing() {
  await direct();
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride,
  );
  override.addIPOverride(BENCH_NAME, "198.18.0.7");
  Services.dns.clearCache(true);
  let opened = 0;
  const observe = (/** @type {nsISupports} */ subject) => {
    const uri = /** @type {nsIChannel} */ (subject.QueryInterface(Ci.nsIChannel)).URI;
    if (uri.host === BENCH_NAME) opened++;
  };
  Services.obs.addObserver(observe, "http-on-opening-request");
  const dir = await IOUtils.createUniqueDirectory(PathUtils.tempDir, "vimma-agent-apis-local");
  await IOUtils.writeUTF8(PathUtils.join(dir, "config.toml"), "schema = 2\n");
  await IOUtils.makeDirectory(PathUtils.join(dir, "apis"));
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "pets.json"),
    JSON.stringify({
      openapi: "3.0.3",
      info: { title: "Bench", version: "1" },
      paths: {
        "/pets": {
          post: {
            operationId: "addPet",
            requestBody: { content: { "application/json": { schema: { type: "object" } } } },
          },
        },
      },
    }),
  );
  await IOUtils.writeUTF8(
    PathUtils.join(dir, "apis", "bench.toml"),
    `spec = "pets.json"\nbase = "https://${BENCH_NAME}"\n`,
  );
  await SpecialPowers.pushPrefEnv({
    set: [
      ["vimma.config.path", PathUtils.join(dir, "config.toml")],
      [AGENT_APIS_PREF, true],
      [MCP_ENABLED_PREF, true],
    ],
  });
  try {
    await ConfigHost.reload();
    await VimmaControl.settled();
    const c = new Client(/** @type {number} */ (VimmaControl.port));
    await c.handshake({ protocol: 2, role: "agent" });
    await c.call("agent-hello", { client: { name: "local-agent" } });
    const id = c.request("agent-api-call", {
      service: "bench",
      operation: "addPet",
      body: { name: "Rex" },
    });
    await until(() => AgentGate.waiting.length > 0, "the write is asked");
    AgentGate.answer(AgentGate.waiting[0].id, { kind: "once" });
    const r = await c.response(id);
    Assert.equal(r.error?.code, "failed");
    Assert.stringContains(r.error?.message ?? "", "is at a local address");
    Assert.equal(opened, 0, "the write's channel never opened");
    c.close();
  } finally {
    Services.obs.removeObserver(observe, "http-on-opening-request");
    override.clearHostOverride(BENCH_NAME);
    Services.dns.clearCache(true);
    await SpecialPowers.popPrefEnv();
    await SpecialPowers.popPrefEnv();
    await ConfigHost.reload();
    await ApiHost.clearCacheForTests();
    await IOUtils.remove(dir, { recursive: true });
  }
});

add_task(async function a_write_through_a_proxy_is_not_resolved_here() {
  // The test profile's proxy (the harness's PAC) carries example.org and resolves the name
  // itself: Vimma makes no lookup of its own, which would tell the local resolver a name the
  // proxy was meant to keep, and which says nothing of where the proxy connects.
  const override = Cc["@mozilla.org/network/native-dns-override;1"].getService(
    Ci.nsINativeDNSResolverOverride,
  );
  override.addIPOverride("example.org", "198.18.0.7");
  Services.dns.clearCache(true);
  try {
    Assert.deepEqual(await ApiNet.resolve("https://example.org/pets", 0), null);
  } finally {
    override.clearHostOverride("example.org");
    Services.dns.clearCache(true);
  }
});

// A request Firefox refuses before it opens (a port it never connects to, NS_CheckPortSafety)
// ends as a failed request, so its call still gets its :mcp log row (Delivery 4's review), and
// says it never opened, so a write refused so leaves no line in a task's record (M79).
add_task(async function a_request_firefox_refuses_to_open_resolves_as_failed() {
  const r = await ApiNet.send({
    url: "https://api.vimma-test.example:6000/pets",
    method: "GET",
    maxBytes: 1024,
    timeoutMs: 10_000,
  });
  Assert.deepEqual(r, { kind: "error", unopened: true });
});
