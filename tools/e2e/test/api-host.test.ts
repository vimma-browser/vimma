import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { request } from "node:https";
import { join } from "node:path";
import { connect } from "node:tls";
import {
  apiPrefs,
  certutilCommand,
  loadApiFixture,
  startApiHost,
  validateApiFixture,
  writeConfigFolder,
} from "../api-host.ts";
import { hostCertificate } from "../update-host.ts";
import { tempDir } from "../../test/temp-dir.ts";
import { SHOP_PAGE } from "../api-shop.ts";
import type { ApiFixture } from "../api-host.ts";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** A CONNECT through the host's proxy, as the browser makes one: the tunnel's status, or the socket. */
const tunnel = (proxyPort: number, target: string) =>
  new Promise<{ status: number; socket: import("node:net").Socket }>((resolve, reject) => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: proxyPort,
      method: "CONNECT",
      path: target,
    });
    req.on("connect", (res, socket) => resolve({ status: res.statusCode ?? 0, socket }));
    req.on("response", (res) => resolve({ status: res.statusCode ?? 0, socket: res.socket }));
    req.on("error", reject);
    req.end();
  });

/** An https request to `url` through the proxy, trusting only `ca`. */
async function viaProxy(
  proxyPort: number,
  ca: string,
  method: string,
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: string; headers: import("node:http").IncomingHttpHeaders }> {
  const u = new URL(url);
  const { status, socket } = await tunnel(proxyPort, `${u.hostname}:443`);
  if (status !== 200) throw new Error(`CONNECT ${status}`);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        method,
        host: u.hostname,
        port: 443,
        path: `${u.pathname}${u.search}`,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        createConnection: () => connect({ socket, servername: u.hostname, ca }),
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (d) => (text += d));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, body: text, headers: res.headers }),
        );
      },
    );
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

const SHOP: ApiFixture = {
  description: { path: "/openapi.json", json: { openapi: "3.0.3" } },
  routes: {
    "GET /v1/items": { json: [{ name: "oat drink" }] },
    "POST /v1/items": { status: 201, echo: true },
  },
};

describe("hostCertificate", () => {
  it("names the hosts it is given beside 127.0.0.1, so one certificate serves every service", () => {
    const cert = hostCertificate(tempDir("vimma-e2e-api-cert-"), {
      names: ["api.shop.example", "api.notes.example"],
    });
    const text = execFileSync("openssl", ["x509", "-noout", "-ext", "subjectAltName"], {
      input: cert.cert,
      encoding: "utf8",
    });
    expect(text).toContain("IP Address:127.0.0.1");
    expect(text).toContain("DNS:api.shop.example");
    expect(text).toContain("DNS:api.notes.example");
  });
});

describe("startApiHost", () => {
  const start = async (services: Record<string, ApiFixture> = { "api.shop.example": SHOP }) => {
    const cert = hostCertificate(tempDir("vimma-e2e-api-host-"), { names: Object.keys(services) });
    const host = await startApiHost({ cert: cert.cert, key: cert.key, services });
    closers.push(() => host.close());
    return { host, ca: cert.ca };
  };

  it("serves a service's description and replies at its public name, through its proxy", async () => {
    const { host, ca } = await start();
    const spec = await viaProxy(host.proxyPort, ca, "GET", "https://api.shop.example/openapi.json");
    expect(spec.status).toBe(200);
    expect(JSON.parse(spec.body)).toEqual({ openapi: "3.0.3" });
    const list = await viaProxy(
      host.proxyPort,
      ca,
      "GET",
      "https://api.shop.example/v1/items?q=oat",
    );
    expect(JSON.parse(list.body)).toEqual([{ name: "oat drink" }]);
    const made = await viaProxy(host.proxyPort, ca, "POST", "https://api.shop.example/v1/items", {
      name: "pears",
    });
    expect(made.status).toBe(201);
    expect(JSON.parse(made.body)).toEqual({ name: "pears" });
  });

  it("logs each call in order, but not the description's downloads", async () => {
    const { host, ca } = await start();
    await viaProxy(host.proxyPort, ca, "GET", "https://api.shop.example/openapi.json");
    await viaProxy(host.proxyPort, ca, "GET", "https://api.shop.example/v1/items?q=oat&limit=2");
    await viaProxy(host.proxyPort, ca, "POST", "https://api.shop.example/v1/items", { name: "a" });
    const missing = await viaProxy(host.proxyPort, ca, "GET", "https://api.shop.example/v1/nope");
    expect(missing.status).toBe(404);
    expect(host.requests()).toEqual([
      {
        host: "api.shop.example",
        method: "GET",
        path: "/v1/items",
        query: { q: "oat", limit: "2" },
        body: null,
      },
      {
        host: "api.shop.example",
        method: "POST",
        path: "/v1/items",
        query: {},
        body: { name: "a" },
      },
      { host: "api.shop.example", method: "GET", path: "/v1/nope", query: {}, body: null },
    ]);
  });

  it("tunnels only to its own services' names on 443: no other https request goes through", async () => {
    const { host } = await start();
    for (const target of ["api.shop.example:443"]) {
      const t = await tunnel(host.proxyPort, target);
      expect(t.status).toBe(200);
      t.socket.destroy();
    }
    for (const target of ["example.com:443", "api.other.example:443", "api.shop.example:8443"]) {
      const t = await tunnel(host.proxyPort, target);
      expect(t.status, target).toBe(403);
      t.socket.destroy();
    }
  });

  it("answers a plain request to its proxy with 405: it is no open HTTP proxy", async () => {
    const { host } = await start();
    const status = await new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port: host.proxyPort, path: "http://example.com/" },
        (res) => (res.resume(), resolve(res.statusCode)),
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(405);
  });
});

describe("startApiHost with the fixture shop", () => {
  const start = async () => {
    const services: Record<string, ApiFixture> = { "shop.example": { shop: true } };
    const cert = hostCertificate(tempDir("vimma-e2e-api-shop-"), { names: Object.keys(services) });
    const host = await startApiHost({ cert: cert.cert, key: cert.key, services });
    closers.push(() => host.close());
    return { host, ca: cert.ca };
  };

  it("serves the shop's page, its sign-in and its API at its public name", async () => {
    const { host, ca } = await start();
    const page = await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/");
    expect(page.status).toBe(200);
    expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(page.body).toBe(readFileSync(SHOP_PAGE, "utf8"));
    const signin = await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/signin?user=a");
    expect(signin.headers["set-cookie"]).toEqual([
      "shop_session=a; Path=/; Secure; HttpOnly; SameSite=Lax",
      "shop_csrf=a-csrf; Path=/; Secure; SameSite=Strict",
      "shop_store=a-store-k204; Path=/; Secure; SameSite=Lax",
      "shop_form=a-form-key-7Q; Path=/; Secure; SameSite=Lax",
    ]);
    const signedIn = { cookie: "shop_session=a; shop_csrf=a-csrf" };
    const added = await viaProxy(
      host.proxyPort,
      ca,
      "POST",
      "https://shop.example/api/basket/items",
      { product: 3, quantity: 1 },
      {
        ...signedIn,
        "x-csrf-token": "a-csrf",
        origin: "https://shop.example",
        referer: "https://shop.example/",
      },
    );
    expect(added.status).toBe(200);
    expect(added.headers["cache-control"]).toBe("no-store");
    const basket = await viaProxy(
      host.proxyPort,
      ca,
      "GET",
      "https://shop.example/api/basket",
      undefined,
      signedIn,
    );
    expect(JSON.parse(basket.body)).toEqual({
      count: 1,
      lines: [{ name: "Blueberries", product: 3, quantity: 1 }],
    });
  });

  it("logs the API's calls with the session's user and the status, not the page or sign-in", async () => {
    const { host, ca } = await start();
    await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/");
    await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/signin?user=a");
    await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/api/search?q=oat");
    await viaProxy(host.proxyPort, ca, "GET", "https://shop.example/api/basket", undefined, {
      cookie: "shop_session=a",
    });
    expect(host.requests()).toEqual([
      {
        host: "shop.example",
        method: "GET",
        path: "/api/search",
        query: { q: "oat" },
        body: null,
        user: null,
        status: 200,
      },
      {
        host: "shop.example",
        method: "GET",
        path: "/api/basket",
        query: {},
        body: null,
        user: "a",
        status: 200,
      },
    ]);
  });
});

describe("loadApiFixture", () => {
  it("reads the fixture shop as it is", () => {
    const dir = tempDir("vimma-e2e-api-fixture-");
    writeFileSync(join(dir, "shop.json"), JSON.stringify({ shop: true }));
    expect(loadApiFixture(join(dir, "shop.json"))).toEqual({ shop: true });
  });

  it("reads a description file beside the fixture, and keeps its routes", () => {
    const dir = tempDir("vimma-e2e-api-fixture-");
    writeFileSync(join(dir, "shop-openapi.json"), JSON.stringify({ openapi: "3.1.0" }));
    writeFileSync(
      join(dir, "shop.json"),
      JSON.stringify({
        description: { path: "/openapi.json", file: "shop-openapi.json" },
        routes: { "GET /v1/items": { json: [] } },
      }),
    );
    expect(loadApiFixture(join(dir, "shop.json"))).toEqual({
      description: { path: "/openapi.json", json: { openapi: "3.1.0" } },
      routes: { "GET /v1/items": { json: [] } },
    });
  });

  it("refuses a description file outside the fixture's folder", () => {
    const dir = tempDir("vimma-e2e-api-fixture-");
    mkdirSync(join(dir, "in"));
    writeFileSync(join(dir, "secret.json"), "{}");
    writeFileSync(
      join(dir, "in", "shop.json"),
      JSON.stringify({ description: { path: "/o.json", file: "../secret.json" }, routes: {} }),
    );
    expect(() => loadApiFixture(join(dir, "in", "shop.json"))).toThrow(/one file beside/);
  });
});

describe("validateApiFixture", () => {
  it("accepts a description and routes of json, echo and a status", () => {
    expect(validateApiFixture(SHOP)).toEqual([]);
  });

  it("accepts the fixture shop", () => {
    expect(validateApiFixture({ shop: true })).toEqual([]);
  });

  it.each([
    [{ routes: {} }, /description/],
    [{ description: { path: "openapi.json", json: {} }, routes: {} }, /description: path/],
    [{ description: { path: "/o.json" }, routes: {} }, /description: json or file/],
    [{ ...SHOP, routes: { "GET v1": { json: 1 } } }, /"GET v1": a route is/],
    [{ ...SHOP, routes: { "FETCH /v1": { json: 1 } } }, /"FETCH \/v1": a route is/],
    [{ ...SHOP, routes: { "GET /v1/items?q=x": { json: 1 } } }, /a route is/],
    [{ ...SHOP, routes: { "GET /v1": { json: 1, echo: true } } }, /one of json and echo/],
    [{ ...SHOP, routes: { "GET /v1": { status: 99, json: 1 } } }, /status/],
    [{ ...SHOP, routes: { "GET /v1": { json: 1, delay: 3 } } }, /unknown field "delay"/],
    [{ ...SHOP, extra: 1 }, /unknown field "extra"/],
    [{ shop: 1 }, /shop is true/],
    [{ shop: true, routes: {} }, /the shop has no description or routes/],
    [{ ...SHOP, shop: true }, /the shop has no description or routes/],
  ])("refuses %j", (fixture, error) => {
    expect(validateApiFixture(fixture).join("; ")).toMatch(error);
  });
});

describe("apiPrefs", () => {
  it("sends https alone to the proxy, so the fixture pages and the model stay direct", () => {
    expect(apiPrefs(40123)).toEqual({
      "network.proxy.type": 1,
      "network.proxy.ssl": "127.0.0.1",
      "network.proxy.ssl_port": 40123,
      "network.proxy.http": "",
      "network.proxy.http_port": 0,
    });
  });
});

describe("certutilCommand", () => {
  it("prefers the build's own certutil, with its NSS libraries beside it", () => {
    const has = (p: string) => p === "/b/dist/bin/certutil";
    expect(certutilCommand("/b/dist/bin/vimma", has)).toEqual({
      bin: "/b/dist/bin/certutil",
      env: { LD_LIBRARY_PATH: "/b/dist/bin" },
    });
  });

  it("falls back to certutil on PATH (libnss3-tools)", () => {
    expect(certutilCommand("/opt/vimma/vimma", () => false)).toEqual({ bin: "certutil", env: {} });
  });
});

describe("writeConfigFolder", () => {
  const mode = (p: string) => statSync(p).mode & 0o777;

  it("copies the scenario's folder in, readable by the user alone, and appends [agent]", () => {
    const from = tempDir("vimma-e2e-config-from-");
    mkdirSync(join(from, "apis"));
    writeFileSync(join(from, "apis", "shop.toml"), 'base = "https://api.shop.example"\n', {
      mode: 0o644,
    });
    writeFileSync(join(from, "config.toml"), "[ui]\n");
    const folder = join(tempDir("vimma-e2e-profile-"), "vimma");
    writeConfigFolder(folder, { from, agent: "[agent]\n" });
    expect(readFileSync(join(folder, "apis", "shop.toml"), "utf8")).toContain("api.shop.example");
    expect(readFileSync(join(folder, "config.toml"), "utf8")).toBe("[ui]\n\n[agent]\n");
    expect([folder, join(folder, "apis")].map(mode)).toEqual([0o700, 0o700]);
    expect([join(folder, "apis", "shop.toml"), join(folder, "config.toml")].map(mode)).toEqual([
      0o600, 0o600,
    ]);
  });

  it("writes config.toml alone when there is no folder to copy", () => {
    const folder = join(tempDir("vimma-e2e-profile-"), "vimma");
    writeConfigFolder(folder, { from: null, agent: "[agent]\n" });
    expect(readFileSync(join(folder, "config.toml"), "utf8")).toBe("[agent]\n");
    expect(mode(folder)).toBe(0o700);
  });

  it("does nothing without a folder or an agent", () => {
    const folder = join(tempDir("vimma-e2e-profile-"), "vimma");
    writeConfigFolder(folder, { from: null, agent: null });
    expect(() => statSync(folder)).toThrow(/ENOENT/);
  });
});
