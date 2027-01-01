// A minimal Marionette client for the startup benchmark (docs/specs/startup-benchmark.md,
// decision 1). Marionette speaks JSON frames prefixed with their length in bytes and a colon
// ("27:[0,1,\"WebDriver:NewSession\",{}]"); the server greets with one object, then answers each
// command [0, id, name, params] with [1, id, error, result]
// (engine/remote/marionette/message.sys.mjs). Only the parent's loopback port is reached.
import { connect as netConnect } from "node:net";
import type { Socket } from "node:net";

/** One frame: the length of the UTF-8 body in bytes, a colon, the body. */
export function frame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  return Buffer.concat([Buffer.from(`${body.length}:`, "ascii"), body]);
}

/** Collects bytes as they arrive and returns each whole frame once all of it is there. */
export class FrameReader {
  #buffer = Buffer.alloc(0);

  push(chunk: Buffer): unknown[] {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    const messages: unknown[] = [];
    for (;;) {
      const colon = this.#buffer.indexOf(0x3a);
      if (colon < 0) break;
      const length = Number(this.#buffer.subarray(0, colon).toString("ascii"));
      if (!Number.isInteger(length) || length < 0) throw new Error("malformed Marionette frame");
      const end = colon + 1 + length;
      if (this.#buffer.length < end) break;
      messages.push(JSON.parse(this.#buffer.subarray(colon + 1, end).toString("utf8")));
      this.#buffer = this.#buffer.subarray(end);
    }
    return messages;
  }
}

type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class Marionette {
  /** The server's greeting ({ applicationType, marionetteProtocol }), once it has come. */
  hello: unknown = null;
  #socket: Socket;
  #reader = new FrameReader();
  #nextId = 0;
  #waiting = new Map<number, Waiter>();
  #greeted: Promise<void>;
  #onHello: () => void = () => {};

  private constructor(socket: Socket) {
    this.#socket = socket;
    this.#greeted = new Promise((resolve, reject) => {
      this.#onHello = resolve;
      socket.once("close", () => reject(new Error("Marionette closed before its greeting")));
    });
    this.#greeted.catch(() => {});
    socket.on("data", (chunk) => {
      let messages: unknown[];
      try {
        messages = this.#reader.push(chunk);
      } catch (e) {
        this.#fail(e instanceof Error ? e : new Error(String(e)));
        socket.destroy();
        return;
      }
      for (const m of messages) this.#receive(m);
    });
    socket.on("close", () => this.#fail(new Error("Marionette connection closed")));
    socket.on("error", (e) => this.#fail(e));
  }

  /**
   * Connects to Marionette on the loopback `port`, retrying until `deadline` (ms since the
   * epoch): the browser opens the port only once its startup has reached Marionette. Resolves
   * once the server has greeted. Gives up when `stop` aborts: once the browser has exited, a
   * retry until the deadline would keep the command alive for a minute after an interrupt.
   */
  static async connect(port: number, deadline: number, stop?: AbortSignal): Promise<Marionette> {
    for (;;) {
      if (stop?.aborted) throw new Error(`gave up on Marionette on port ${port}`);
      try {
        const socket = await new Promise<Socket>((resolve, reject) => {
          const s = netConnect(port, "127.0.0.1", () => {
            s.off("error", reject);
            resolve(s);
          });
          s.once("error", reject);
        });
        const m = new Marionette(socket);
        // A listener that accepts and never greets is not Marionette: give up on it at the
        // deadline rather than wait for ever.
        const left = Math.max(deadline - Date.now(), 0);
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            m.#greeted,
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error("no greeting")), left);
              stop?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
            }),
          ]);
        } catch (e) {
          m.close();
          throw e;
        } finally {
          clearTimeout(timer);
        }
        return m;
      } catch {
        if (Date.now() >= deadline) throw new Error(`Marionette never listened on port ${port}`);
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  }

  /** Sends a command and resolves with its result, or rejects with the server's error. */
  send(name: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      if (this.#socket.destroyed) {
        reject(new Error("Marionette connection closed"));
        return;
      }
      this.#waiting.set(id, { resolve, reject });
      this.#socket.write(frame([0, id, name, params]));
    });
  }

  close(): void {
    this.#socket.destroy();
  }

  #receive(message: unknown): void {
    if (!Array.isArray(message)) {
      this.hello = message;
      this.#onHello();
      return;
    }
    const [, id, error, result] = message as [number, number, unknown, unknown];
    const waiter = this.#waiting.get(id);
    if (!waiter) return;
    this.#waiting.delete(id);
    if (error) {
      const e = error as { error?: string; message?: string };
      waiter.reject(new Error(`${e.error ?? "error"}: ${e.message ?? JSON.stringify(error)}`));
    } else {
      waiter.resolve(result);
    }
  }

  #fail(error: Error): void {
    for (const waiter of this.#waiting.values()) waiter.reject(error);
    this.#waiting.clear();
  }
}
