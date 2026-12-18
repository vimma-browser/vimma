/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// A control-protocol client for the vimma-mcp mochitests (docs/specs/vimma-mcp.md): the
// handshake (hello, the server's HMAC proof, auth) and JSON-line requests over
// nsISocketTransport. Loaded with Services.scriptloader.loadSubScript into the test's scope.

"use strict";

/* exported Client, connectAgent, discovery, hmacHex, tidyTask */

const CONTROL_DISCOVERY = PathUtils.join(PathUtils.profileDir, "vimma-control.json");

// An agent-hello with an older or missing `ctl` holds the notice that vimma-ctl is older until the
// notice line has been free for 1.6 s (agent-ui.mts, showHeld), and AgentUi outlives the test
// file: a file that ends sooner would hand the notice to the next file, where it takes the line
// in place of the notice a test waits for (#1859).
registerCleanupFunction(() =>
  ChromeUtils.importESModule(
    "chrome://browser/content/vimma/host/agent-ui.mjs",
  ).AgentUi._dropHeld(),
);

/**
 * `task` under its own name, then `after` however it ended: a task that fails part-way leaves
 * no agent tab, connection, grant or workspace behind, which the next task would trip over.
 */
function tidyTask(task: () => Promise<void>, after: () => Promise<void>) {
  return {
    async [task.name]() {
      try {
        await task();
      } finally {
        await after();
      }
    },
  }[task.name];
}

/**
 * The discovery file's contents, as VimmaControl writes them (discoveryOf): `version` only for a
 * display version of the form X.Y.Z.
 */
async function discovery(): Promise<{
  protocol: number;
  port: number;
  token: string;
  pid: number;
  roles: string[];
  version?: string;
}> {
  return JSON.parse(await IOUtils.readUTF8(CONTROL_DISCOVERY));
}

/** HMAC-SHA256 hex, as the server's challenge. */
async function hmacHex(key: string, text: string) {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A protocol client over nsISocketTransport: JSON lines both ways. */
class Client {
  declare transport: nsISocketTransport;
  declare output: nsIOutputStream;
  declare input: nsIAsyncInputStream;
  declare binary: nsIBinaryInputStream;
  declare buffer: string;
  declare messages: ControlMessage[];
  declare waiters: Array<() => void>;
  declare closed: boolean;
  /** The last request's id; none before the first. */
  declare nextId: number;

  constructor(port: number) {
    const sts = Cc["@mozilla.org/network/socket-transport-service;1"].getService(
      Ci.nsISocketTransportService,
    );
    this.transport = sts.createTransport([], "127.0.0.1", port, null, null);
    this.output = this.transport.openOutputStream(0, 0, 0);
    this.input = this.transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
    this.binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
    this.binary.setInputStream(this.input);
    this.buffer = "";
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.nextId = 0;
    this.wait();
  }

  wait() {
    this.input.asyncWait(this, 0, 0, Services.tm.mainThread);
  }

  onInputStreamReady() {
    try {
      const n = Math.max(this.input.available(), 1);
      const chunk = new Uint8Array(n);
      const read = this.binary.readArrayBuffer(n, chunk.buffer);
      if (read === 0) return this.end();
      // In pieces: spreading a large chunk into fromCharCode overflows the stack.
      for (let i = 0; i < read; i += 8192) {
        this.buffer += String.fromCharCode(...chunk.subarray(i, Math.min(i + 8192, read)));
      }
      let nl;
      while ((nl = this.buffer.indexOf("\n")) !== -1) {
        const bytes = Uint8Array.from(this.buffer.slice(0, nl), (c) => c.charCodeAt(0));
        const message = JSON.parse(new TextDecoder().decode(bytes));
        // The line's size in bytes, for the 1 MiB limit (not enumerable: deepEqual ignores it).
        Object.defineProperty(message, "bytes", { value: bytes.length });
        this.messages.push(message);
        this.buffer = this.buffer.slice(nl + 1);
      }
      this.wake();
      this.wait();
    } catch (e) {
      if ((e as { result?: number }).result === Cr.NS_BASE_STREAM_WOULD_BLOCK) this.wait();
      else this.end();
    }
    return undefined;
  }

  end() {
    this.closed = true;
    this.wake();
  }

  wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  /** The next message matching `pred`, or null once closed. */
  async take(pred: (m: ControlMessage) => boolean = () => true): Promise<ControlMessage | null> {
    for (;;) {
      const i = this.messages.findIndex(pred);
      if (i !== -1) return this.messages.splice(i, 1)[0];
      if (this.closed) return null;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
  }

  send(message: object) {
    this.sendLines([message]);
  }

  /** Several messages in one write, so the server reads them together. */
  sendLines(ms: object[]) {
    const bytes = new TextEncoder().encode(ms.map((m) => JSON.stringify(m) + "\n").join(""));
    let data = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      data += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    this.output.write(data, data.length);
  }

  /** The handshake with `hello` (protocol and role); resolves to the welcome or the error. */
  async handshake(
    hello: { protocol: number; role?: string },
    auth = {},
  ): Promise<ControlMessage | null> {
    const { token } = await discovery();
    const nonce = "ab".repeat(32);
    this.send({ type: "hello", nonce, ...hello });
    const challenge = await this.take();
    if (challenge?.type !== "challenge") return challenge;
    Assert.equal(challenge.protocol, hello.protocol, "the challenge speaks the hello's protocol");
    Assert.equal(
      challenge.proof,
      await hmacHex(token, `vimma-server\0${nonce}`),
      "the server proves the token",
    );
    this.send({ type: "auth", token, ...auth });
    return this.take();
  }

  request<C extends string>(
    command: C,
    args: object = {},
    id: number = ++this.nextId,
  ): ControlRequestId<C> {
    this.send({ type: "request", id, command, args });
    return id;
  }

  /** The response to request `id`; throws if the connection closes first. */
  async response<C extends string>(id: ControlRequestId<C>): Promise<ControlReply<C>> {
    const reply = await this.take((m) => m.type === "response" && m.id === id);
    if (!reply) throw new Error(`the connection closed before response ${id}`);
    // VimmaControl writes a response as Connection.respond makes it: the command's result.
    return reply as unknown as ControlReply<C>;
  }

  /** Send and wait for the answer. */
  call<C extends string>(command: C, args: object = {}): Promise<ControlReply<C>> {
    return this.response(this.request(command, args));
  }

  close() {
    this.transport.close(Cr.NS_OK);
  }
}

/**
 * A client connected as the agent role that has said `agent-hello` as `name`.
 * @param mcpOn  turn MCP on first and wait for the server, for a file that does not
 * @param hello  more of the hello: `via`, `ctl` (a rate refusal's retryAfter needs it, #592),
 *               `session`
 * @param track  the file's list of clients to close at cleanup; the client joins it before
 *               the handshake
 */
async function connectAgent(
  name: string,
  { mcpOn = false, hello = {}, track }: { mcpOn?: boolean; hello?: object; track?: Client[] } = {},
): Promise<Client> {
  // Imported here, not at the top: a test file's own top-level `const { VimmaControl }` would be
  // a redeclaration in the scope this file is loaded into.
  const { VimmaControl } = ChromeUtils.importESModule(
    "chrome://browser/content/vimma/ctl/VimmaControl.sys.mjs",
  );
  if (mcpOn) {
    const { MCP_ENABLED_PREF } = ChromeUtils.importESModule(
      "chrome://browser/content/vimma/host/mcp-ops.mjs",
    );
    Services.prefs.setBoolPref(MCP_ENABLED_PREF, true);
    await VimmaControl.settled();
  }
  const c = new Client(VimmaControl.port as number);
  track?.push(c);
  await c.handshake({ protocol: 2, role: "agent" });
  await c.call("agent-hello", { client: { name }, ...hello });
  return c;
}
