/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The agent API scenarios' services (docs/specs/agent-apis.md, Delivery 14): a fixture
// description and its replies served at a public https name, such as `api.shop.example`, for
// the scenario's profile alone, as the mochitest server serves example.com. An https server on
// 127.0.0.1 answers for every service, and a CONNECT proxy on 127.0.0.1, which the profile uses
// for https alone (apiPrefs), tunnels to it. The certificate comes from a CA made for the run,
// which only the scenario's profile trusts (update-host.ts hostCertificate and trustCa).
//
// So the rules of agent-apis behaviour 4 are not relaxed for a test: a service's `base` is an
// https name that is not local, and through a proxy the proxy is the peer, as for any user
// behind one (services/api-net.mts). The names end in `.example`, which RFC 2606 reserves and no
// resolver answers, and the proxy tunnels only to its own services on port 443, so any other
// https request the browser makes is refused there.
//
// A fixture `{ "shop": true }` serves the fixture shop of the recorded-apis e2e instead
// (api-shop.ts, docs/specs/recorded-apis.md, Tests, End to end): a page whose scripts call the
// shop's JSON API with its session cookie and anti-forgery token, as a recording meets a site.

import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { createServer as createProxy } from "node:http";
import { createServer } from "node:https";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { createShop } from "./api-shop.ts";
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";

/** A route's reply: its status (200), and its JSON, or the request's own body back (`echo`). */
export type ApiReply = { status?: number; json?: unknown; echo?: true };
/**
 * A service: its description, at `path` on the service's host (in the fixture file, `json` or a
 * `file` beside it), and its routes, `"<METHOD> <path>"` to a reply.
 */
export type ServiceFixture = {
  description: { path: string; json?: unknown; file?: string };
  routes: Record<string, ApiReply>;
};
/** The fixture shop (api-shop.ts): its page, its sign-in and its API, with their state. */
export type ShopFixture = { shop: true };
export type ApiFixture = ServiceFixture | ShopFixture;
/**
 * A call a service saw: `body` is the JSON sent, the text when it is not JSON, or null. A call
 * of the fixture shop's API adds the session's `user` (null signed out) and the `status` it got;
 * its page and its sign-in are not calls.
 */
export type ApiRequest = {
  host: string;
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
  user?: string | null;
  status?: number;
};
export type ApiHost = {
  proxyPort: number;
  /** the calls so far, oldest first; the description's downloads are not among them */
  requests: () => ApiRequest[];
  close: () => Promise<void>;
};

/** A route matches the request's path alone, so it holds no query or fragment. */
const ROUTE = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\/[^\s?#]*)$/;
const FIXTURE_FIELDS = ["description", "routes"];
const DESCRIPTION_FIELDS = ["path", "json", "file"];
const REPLY_FIELDS = ["status", "json", "echo"];
/** A description file: one plain file name beside the fixture. */
const FILE_NAME = /^(?!\.\.?$)[\w.-]+$/;
/** The most a request body may hold: the scenarios' writes are a few fields each. */
const MAX_BODY = 1 << 20;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (v: Record<string, unknown>, known: string[], at: string) =>
  Object.keys(v)
    .filter((k) => !known.includes(k))
    .map((k) => `${at}unknown field "${k}"`);

/** @returns problems, empty when `f` is a service fixture */
export function validateApiFixture(f: unknown): string[] {
  if (!isObject(f)) return ["a service fixture is a JSON object"];
  if ("shop" in f) {
    const errors = f.shop === true ? [] : ["shop is true"];
    if (Object.keys(f).some((k) => k !== "shop")) {
      errors.push("the shop has no description or routes: it serves its own");
    }
    return errors;
  }
  const errors = unknownFields(f, FIXTURE_FIELDS, "");
  const d = f.description;
  if (!isObject(d)) {
    errors.push("description is { path, json } or { path, file }");
  } else {
    errors.push(...unknownFields(d, DESCRIPTION_FIELDS, "description: "));
    if (typeof d.path !== "string" || !d.path.startsWith("/")) {
      errors.push("description: path starts with /");
    }
    if ("json" in d === "file" in d) errors.push("description: json or file, one of them");
    if ("file" in d && (typeof d.file !== "string" || !FILE_NAME.test(d.file))) {
      errors.push("description: file is one file beside the fixture");
    }
  }
  if (!isObject(f.routes)) return [...errors, "routes is an object of route to reply"];
  for (const [route, reply] of Object.entries(f.routes)) {
    const at = `routes: "${route}": `;
    if (!ROUTE.test(route)) {
      errors.push(`${at}a route is "<METHOD> /<path>", such as "GET /v1/items"`);
    }
    if (!isObject(reply)) {
      errors.push(`${at}a reply is { status?, json } or { status?, echo: true }`);
      continue;
    }
    errors.push(...unknownFields(reply, REPLY_FIELDS, at));
    if ("json" in reply && "echo" in reply) errors.push(`${at}one of json and echo`);
    if ("echo" in reply && reply.echo !== true) errors.push(`${at}echo is true`);
    const status = reply.status;
    if (
      status !== undefined &&
      !(Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599)
    ) {
      errors.push(`${at}status is an HTTP status, 100 to 599`);
    }
  }
  return errors;
}

/**
 * A service fixture from its file, with a description `file` read into `json`. Throws on a
 * fixture that does not validate.
 */
export function loadApiFixture(file: string): ApiFixture {
  const f: unknown = JSON.parse(readFileSync(file, "utf8"));
  const errors = validateApiFixture(f);
  if (errors.length) throw new Error(`${file}: ${errors.join("; ")}`);
  if ("shop" in (f as ApiFixture)) return { shop: true };
  const fixture = f as ServiceFixture;
  const { path, file: own } = fixture.description;
  const json =
    own === undefined
      ? fixture.description.json
      : JSON.parse(readFileSync(join(dirname(file), own), "utf8"));
  return { description: { path, json }, routes: fixture.routes };
}

/** The request's body, read to its end, up to MAX_BODY bytes. */
async function readBody(req: IncomingMessage): Promise<string> {
  let text = "";
  req.setEncoding("utf8");
  for await (const part of req) {
    text += part;
    if (text.length > MAX_BODY) throw new Error("request body over 1 MB");
  }
  return text;
}

/** A body as the log keeps it: JSON when it parses, else the text; null when empty. */
function bodyValue(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Serve `services` (host name to fixture) over https with `cert` and `key`, behind a CONNECT
 * proxy that tunnels only to those names on 443. Both listen on 127.0.0.1, on any free port: no
 * screenshot shows them, since the browser names the service, never the proxy.
 */
export async function startApiHost({
  cert,
  key,
  services,
}: {
  cert: string;
  key: string;
  services: Record<string, ApiFixture>;
}): Promise<ApiHost> {
  const log: ApiRequest[] = [];
  const shops = new Map(
    Object.entries(services)
      .filter(([, f]) => "shop" in f)
      .map(([name]) => [name, createShop(name)]),
  );
  const sockets: Set<Socket> = new Set();
  const track = (s: Socket) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  };
  const server = createServer({ cert, key }, async (req, res) => {
    // The proxy tunnels port 443 alone, so a port in the header names nothing else.
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const url = new URL(req.url ?? "/", `https://${host || "unknown.example"}`);
    const method = req.method ?? "GET";
    const reply = (status: number, value?: unknown) => {
      if (value === undefined) return void res.writeHead(status).end();
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    let text: string;
    try {
      text = await readBody(req);
    } catch {
      return reply(413, { message: "too large" });
    }
    const service = services[host];
    if (!service) return reply(404, { message: `no service at ${host}` });
    const shop = shops.get(host);
    if (shop) {
      const out = shop.handle({
        method,
        host,
        path: url.pathname,
        query: url.searchParams,
        headers: req.headers,
        body: text,
      });
      if (out.api) {
        log.push({
          host,
          method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          body: bodyValue(text),
          user: out.user,
          status: out.status,
        });
      }
      res.writeHead(out.status, out.headers).end(out.body);
      return;
    }
    // A shop is always in `shops`: this only narrows the fixture to a service's.
    if (!("description" in service)) return reply(500, { message: "no such fixture" });
    if (method === "GET" && url.pathname === service.description.path) {
      return reply(200, service.description.json);
    }
    const body = bodyValue(text);
    log.push({
      host,
      method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      body,
    });
    const route = service.routes[`${method} ${url.pathname}`];
    if (!route) return reply(404, { message: "not found" });
    reply(route.status ?? 200, route.echo ? body : route.json);
  });
  server.on("connection", track);
  await listen(server);
  const httpsPort = port(server);

  const proxy = createProxy((_req, res) => {
    res.writeHead(405, { "content-type": "text/plain" }).end("CONNECT only\n");
  });
  proxy.on("connection", track);
  proxy.on("connect", (req, client: Socket, head) => {
    const m = /^([a-z0-9.-]+):(\d+)$/.exec(req.url ?? "");
    if (!m || m[2] !== "443" || !services[m[1] as string]) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = connect(httpsPort, "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    track(upstream);
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
  });
  await listen(proxy);

  return {
    proxyPort: port(proxy),
    requests: () => log.map((r) => structuredClone(r)),
    close: async () => {
      for (const s of sockets) s.destroy();
      await Promise.all([proxy, server].map((s) => new Promise((r) => s.close(() => r(null)))));
    },
  };
}

function listen(server: Server | import("node:https").Server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
}

function port(server: Server | import("node:https").Server): number {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the API host has no port");
  return address.port;
}

/**
 * The profile's proxy: https to the API host's proxy, plain http direct, so the fixture pages
 * (pages.ts) and the scripted model (model.ts) on 127.0.0.1 are reached as before.
 */
export function apiPrefs(proxyPort: number): Record<string, number | string> {
  return {
    "network.proxy.type": 1,
    "network.proxy.ssl": "127.0.0.1",
    "network.proxy.ssl_port": proxyPort,
    "network.proxy.http": "",
    "network.proxy.http_port": 0,
  };
}

/**
 * The certutil that writes the scenario's trust: the build's own when it has one (an objdir's
 * dist/bin, the artifact build's included, with the NSS libraries it links beside it), so a
 * runner needs no libnss3-tools; else the one on PATH.
 */
export function certutilCommand(
  binary: string,
  exists: (path: string) => boolean = existsSync,
): { bin: string; env: Record<string, string> } {
  const dir = dirname(binary);
  const own = join(dir, "certutil");
  return exists(own) ? { bin: own, env: { LD_LIBRARY_PATH: dir } } : { bin: "certutil", env: {} };
}

/**
 * The profile's config `folder` (launcher.ts createProfile names its config.toml there) before
 * the browser first starts: the scenario's `config` folder copied in, and `agent` (model.ts
 * agentConfig) added to its config.toml. Folders are 0700 and files 0600, as Vimma makes
 * `apis/`, whatever the checkout's modes are.
 */
export function writeConfigFolder(
  folder: string,
  { from, agent }: { from: string | null; agent: string | null },
) {
  if (from) cpSync(from, folder, { recursive: true });
  if (agent) {
    mkdirSync(folder, { recursive: true });
    const file = join(folder, "config.toml");
    let before = "";
    try {
      before = `${readFileSync(file, "utf8")}\n`;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    writeFileSync(file, `${before}${agent}`);
  }
  if (from || agent) ownOnly(folder);
}

function ownOnly(dir: string) {
  chmodSync(dir, 0o700);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) ownOnly(path);
    else chmodSync(path, 0o600);
  }
}
