import { createServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { FrameReader, Marionette, frame } from "../marionette.ts";
import type { Server, Socket } from "node:net";

let server: Server | null = null;
afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

/**
 * A Marionette server that greets as Firefox does, then answers each command with `answer`,
 * written in the pieces `split` cuts it into.
 */
async function fakeServer(
  answer: (msg: [number, number, string, unknown]) => unknown[],
  split: (bytes: Buffer) => Buffer[] = (b) => [b],
): Promise<number> {
  server = createServer((sock: Socket) => {
    sock.on("error", () => {}); // the client closing first resets the connection
    sock.write(frame({ applicationType: "gecko", marionetteProtocol: 3 }));
    const reader = new FrameReader();
    sock.on("data", (d) => {
      for (const msg of reader.push(d)) {
        const parts = split(frame(answer(msg as [number, number, string, unknown])));
        parts.forEach((p, i) => setTimeout(() => sock.write(p), i * 20));
      }
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("Marionette's wire format", () => {
  it("frames_are_length_prefixed_json", () => {
    const bytes = frame([0, 1, "WebDriver:NewSession", { é: "ä" }]);
    const text = bytes.toString("utf8");
    const colon = text.indexOf(":");
    const body = bytes.subarray(Buffer.byteLength(text.slice(0, colon)) + 1);
    // the length counts bytes, not characters: two of these characters take two bytes each
    expect(Number(text.slice(0, colon))).toBe(body.length);
    expect(JSON.parse(body.toString("utf8"))).toEqual([0, 1, "WebDriver:NewSession", { é: "ä" }]);
    expect(new FrameReader().push(bytes)).toEqual([[0, 1, "WebDriver:NewSession", { é: "ä" }]]);
  });

  it("reads two frames that arrive in one packet", () => {
    const both = Buffer.concat([frame([1, 1, null, { a: 1 }]), frame([1, 2, null, { b: 2 }])]);
    expect(new FrameReader().push(both)).toEqual([
      [1, 1, null, { a: 1 }],
      [1, 2, null, { b: 2 }],
    ]);
  });

  it("a_reply_split_over_two_packets_is_read_whole", async () => {
    const port = await fakeServer(
      ([, id]) => [1, id, null, { value: { firstPaint2: 1186, text: "x".repeat(5000) } }],
      (b) => [b.subarray(0, 3), b.subarray(3, 2000), b.subarray(2000)],
    );
    const m = await Marionette.connect(port, Date.now() + 5000);
    try {
      expect(m.hello).toMatchObject({ applicationType: "gecko" });
      const reply = (await m.send("WebDriver:ExecuteScript", {})) as {
        value: { firstPaint2: number; text: string };
      };
      expect(reply.value.firstPaint2).toBe(1186);
      expect(reply.value.text).toHaveLength(5000);
    } finally {
      m.close();
    }
  });

  it("an_error_reply_rejects_the_command", async () => {
    const port = await fakeServer(([, id]) => [
      1,
      id,
      { error: "javascript error", message: "SessionStore is not defined", stacktrace: "" },
      null,
    ]);
    const m = await Marionette.connect(port, Date.now() + 5000);
    try {
      await expect(m.send("WebDriver:ExecuteAsyncScript", {})).rejects.toThrow(
        "javascript error: SessionStore is not defined",
      );
    } finally {
      m.close();
    }
  });

  it("a connection that closes rejects the commands still waiting", async () => {
    server = createServer((sock) => {
      sock.on("error", () => {});
      sock.write(frame({ applicationType: "gecko", marionetteProtocol: 3 }));
      sock.on("data", () => sock.destroy());
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const m = await Marionette.connect(address.port, Date.now() + 5000);
    await expect(m.send("Marionette:Quit", {})).rejects.toThrow(/closed/);
  });

  it("gives up connecting at the deadline", async () => {
    // a port that was free a moment ago: nothing listens on it
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("no port");
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    await expect(Marionette.connect(address.port, Date.now() + 200)).rejects.toThrow(
      /never listened/,
    );
  });

  it("a listener that never greets is given up at the deadline", async () => {
    server = createServer((sock) => sock.on("error", () => {}));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const started = Date.now();
    await expect(Marionette.connect(address.port, Date.now() + 300)).rejects.toThrow(
      /never listened|greet/,
    );
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe("Marionette's connect", () => {
  it("a_connect_whose_browser_is_gone_stops_retrying_at_once", async () => {
    // a port nothing listens on, as when the browser exited or the command was interrupted
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("no port");
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const stop = new AbortController();
    const started = Date.now();
    const connecting = Marionette.connect(address.port, Date.now() + 60_000, stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(connecting).rejects.toThrow(/gave up/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe("Marionette's connect to a listener that never greets", () => {
  it("a_connect_waiting_for_a_greeting_gives_up_when_stopped", async () => {
    server = createServer((sock: Socket) => sock.on("error", () => {}));
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    const stop = new AbortController();
    const started = Date.now();
    const connecting = Marionette.connect(address.port, Date.now() + 60_000, stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(connecting).rejects.toThrow(/gave up/);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
