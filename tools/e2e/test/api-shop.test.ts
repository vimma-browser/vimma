import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { SHOP_HASHES, SHOP_PAGE, createShop } from "../api-shop.ts";
import type { ShopReply, ShopRequest } from "../api-shop.ts";

const HOST = "shop.example";
const ORIGIN = `https://${HOST}`;

/** A request to the shop, as the browser sends one from its page when `from` is given. */
function req(
  method: string,
  url: string,
  {
    user,
    csrf,
    from,
    body,
    headers = {},
  }: {
    user?: string;
    csrf?: string;
    from?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): ShopRequest {
  const u = new URL(url, ORIGIN);
  const cookies = [
    ...(user ? [`shop_session=${user}`] : []),
    ...(user ? [`shop_csrf=${user}-csrf`] : []),
  ];
  return {
    method,
    host: u.hostname,
    path: u.pathname,
    query: u.searchParams,
    headers: {
      ...(cookies.length ? { cookie: cookies.join("; ") } : {}),
      ...(csrf ? { "x-csrf-token": csrf } : {}),
      ...(from ? { origin: new URL(from).origin, referer: from } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? "" : JSON.stringify(body),
  };
}

const json = (r: ShopReply) => JSON.parse(r.body);
/** A guarded write from the shop's page, as the page's script sends it. */
const guarded = (method: string, path: string, user: string, body?: unknown) =>
  req(method, path, { user, csrf: `${user}-csrf`, from: `${ORIGIN}/`, body });

describe("createShop", () => {
  it("serves the mochitests' shop page at / and is no API call", () => {
    const shop = createShop(HOST);
    const r = shop.handle(req("GET", "/"));
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(r.body).toBe(readFileSync(SHOP_PAGE, "utf8"));
    expect(r.body).toContain("<title>Fixture shop</title>");
    expect(r.api).toBe(false);
    const icon = shop.handle(req("GET", "/favicon.ico"));
    expect(icon).toMatchObject({ status: 404, api: false });
    const preflight = shop.handle(req("OPTIONS", "/api/basket/items"));
    expect(preflight.api, "a preflight is no call").toBe(false);
  });

  it("signs a user in with an HttpOnly session cookie and readable anti-forgery, store and form cookies", () => {
    const shop = createShop(HOST);
    const r = shop.handle(req("GET", "/signin?user=agent<b>"));
    expect(r.status).toBe(200);
    expect(r.headers["set-cookie"]).toEqual([
      "shop_session=agentb; Path=/; Secure; HttpOnly; SameSite=Lax",
      "shop_csrf=agentb-csrf; Path=/; Secure; SameSite=Strict",
      "shop_store=agentb-store-k204; Path=/; Secure; SameSite=Lax",
      "shop_form=agentb-form-key-7Q; Path=/; Secure; SameSite=Lax",
    ]);
    expect(r.body).toContain("Signed in as agentb");
    expect(r.api).toBe(false);
  });

  it("answers products and searches to anyone, and 404 past the last product", () => {
    const shop = createShop(HOST);
    const one = shop.handle(req("GET", "/api/products/1?lang=en"));
    expect(one.status).toBe(200);
    expect(one.headers["content-type"]).toBe("application/json");
    expect(json(one)).toEqual({
      id: 1,
      name: "Oat drink",
      price: { amount: 1.89, currency: "EUR" },
      tags: ["dairy-free"],
    });
    expect(one).toMatchObject({ api: true, user: null });
    expect(shop.handle(req("GET", "/api/products/10")).status).toBe(404);
    const found = json(shop.handle(req("GET", "/api/search?q=OAT")));
    expect(found).toMatchObject({ query: "OAT", total: 1, items: [{ id: 1 }] });
    expect(shop.handle(req("GET", "/api/notice")).headers["content-type"]).toBe("text/plain");
  });

  it("keeps each user's basket and asks a signed-out caller to sign in", () => {
    const shop = createShop(HOST);
    expect(shop.handle(req("GET", "/api/basket")).status).toBe(401);
    const add = shop.handle(
      guarded("POST", "/api/basket/items", "agent", { product: 1, quantity: 2 }),
    );
    expect(add.status).toBe(200);
    expect(json(add)).toEqual({ count: 2, line: { name: "Oat drink", product: 1, quantity: 2 } });
    expect(add).toMatchObject({ api: true, user: "agent" });
    shop.handle(guarded("POST", "/api/basket/items", "agent", { product: 1, quantity: 1 }));
    shop.handle(guarded("POST", "/api/basket/items", "agent", { product: 2, quantity: 1 }));
    expect(json(shop.handle(req("GET", "/api/basket", { user: "agent" })))).toEqual({
      count: 4,
      lines: [
        { name: "Oat drink", product: 1, quantity: 3 },
        { name: "Rye bread", product: 2, quantity: 1 },
      ],
    });
    expect(json(shop.handle(req("GET", "/api/basket", { user: "other" })))).toEqual({
      count: 0,
      lines: [],
    });
    const changed = shop.handle(guarded("PATCH", "/api/basket/items/2", "agent", { quantity: 5 }));
    expect(json(changed)).toMatchObject({ count: 8, line: { product: 2, quantity: 5 } });
    expect(json(shop.handle(guarded("DELETE", "/api/basket/items/1", "agent")))).toEqual({
      count: 5,
      removed: 1,
    });
    expect(shop.handle(guarded("DELETE", "/api/basket/items/1", "agent")).status).toBe(404);
    const bad = shop.handle(guarded("POST", "/api/basket/items", "agent", { product: 99 }));
    expect(bad.status).toBe(422);
  });

  it("refuses a write without the shop's page's origin, referer and echoed token", () => {
    const shop = createShop(HOST);
    const body = { product: 1, quantity: 1 };
    const bare = shop.handle(req("POST", "/api/basket/items", { user: "agent", body }));
    expect(bare.status).toBe(403);
    expect(json(bare)).toEqual({ error: "forbidden", failed: ["origin", "referer", "token"] });
    const elsewhere = shop.handle(
      req("POST", "/api/basket/items", {
        user: "agent",
        csrf: "agent-csrf",
        from: "https://evil.example/",
        body,
      }),
    );
    expect(json(elsewhere).failed).toEqual(["origin", "referer"]);
    const wrongToken = shop.handle(
      req("POST", "/api/basket/items", { user: "agent", csrf: "nope", from: `${ORIGIN}/`, body }),
    );
    expect(json(wrongToken).failed).toEqual(["token"]);
    const sub = shop.handle(
      req("POST", "/api/basket/items", {
        user: "agent",
        csrf: "agent-csrf",
        from: `https://www.${HOST}/basket`,
        body,
      }),
    );
    expect(sub.status, "another host of the shop is the shop's own").toBe(200);
    // The checks run before the session's, as anti-forgery middleware runs first.
    const signedOut = shop.handle(req("POST", "/api/basket/items", { body }));
    expect(signedOut.status).toBe(403);
  });

  it("spends the session's token on a favourite, and places the basket as an order", () => {
    const shop = createShop(HOST);
    const token = json(shop.handle(req("GET", "/api/session", { user: "agent" }))).csrfToken;
    // Long enough to be a derived value (recorded-derive.mjs MIN_DERIVED_CHARS).
    expect(token).toBe("tok-00000001");
    const fav = (t: string) =>
      shop.handle(
        req("POST", "/api/favourites", {
          user: "agent",
          body: { product: 3 },
          headers: { "x-session-token": t },
        }),
      );
    expect(json(fav(token))).toEqual({ favourites: [3] });
    expect(fav(token).status, "a token is used once").toBe(403);
    shop.handle(guarded("POST", "/api/basket/items", "agent", { product: 1, quantity: 1 }));
    const placed = shop.handle(
      guarded("POST", "/api/checkout", "agent", { paymentMethod: "invoice" }),
    );
    expect(json(placed)).toEqual({ order: { id: "order-1", lines: 1 } });
    expect(json(shop.handle(req("GET", "/api/orders", { user: "agent" })))).toEqual({
      orders: [{ id: "order-1", lines: 1 }],
    });
    expect(json(shop.handle(req("GET", "/api/basket", { user: "agent" }))).count).toBe(0);
  });

  it("answers its persisted GraphQL queries by hash, and an unknown hash as Apollo does", () => {
    const shop = createShop(HOST);
    const persisted = (hash: string, variables: unknown) =>
      json(
        shop.handle(
          req("POST", "/graphql", {
            body: { variables, extensions: { persistedQuery: { version: 1, sha256Hash: hash } } },
          }),
        ),
      );
    expect(persisted(SHOP_HASHES.SearchProducts, { term: "rye" })).toEqual({
      data: { search: { items: [{ id: "2", name: "Rye bread" }], total: 1 } },
    });
    expect(persisted("0".repeat(64), {})).toEqual({
      errors: [
        { message: "PersistedQueryNotFound", extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } },
      ],
    });
    expect(persisted(SHOP_HASHES.Basket, {}).errors[0].extensions.code).toBe("UNAUTHENTICATED");
  });

  it("keeps no state between two shops", () => {
    const a = createShop(HOST);
    const b = createShop(HOST);
    a.handle(guarded("POST", "/api/basket/items", "agent", { product: 1, quantity: 1 }));
    expect(json(b.handle(req("GET", "/api/basket", { user: "agent" }))).count).toBe(0);
  });

  it("keeps a shopping list that needs a session and no anti-forgery token", () => {
    const shop = createShop(HOST);
    expect(
      shop.handle(req("POST", "/api/list/items", { body: { product: 1, quantity: 2 } })).status,
    ).toBe(401);
    const added = shop.handle(
      req("POST", "/api/list/items", { user: "ann", body: { product: 1, quantity: 2 } }),
    );
    expect(added.status).toBe(200);
    expect(json(added)).toEqual({ count: 2, line: { name: "Oat drink", product: 1, quantity: 2 } });
    const changed = shop.handle(
      req("PATCH", "/api/list/items/1", { user: "ann", body: { quantity: 5 } }),
    );
    expect(json(changed)).toEqual({
      count: 5,
      line: { name: "Oat drink", product: 1, quantity: 5 },
    });
    expect(
      shop.handle(
        req("POST", "/api/list/items", { user: "ann", body: { product: 99, quantity: 1 } }),
      ).status,
    ).toBe(422);
    expect(
      shop.handle(req("PATCH", "/api/list/items/2", { user: "ann", body: { quantity: 1 } })).status,
    ).toBe(404);
  });

  it("sets the list's lines from a JSON list, as K-Ruoka's basket is sent", () => {
    const shop = createShop(HOST);
    const lines = [
      { product: 1, quantity: 2 },
      { product: 2, quantity: 1 },
    ];
    expect(shop.handle(req("PATCH", "/api/list/lines", { body: lines })).status).toBe(401);
    const set = shop.handle(req("PATCH", "/api/list/lines", { user: "ann", body: lines }));
    expect(set.status).toBe(200);
    expect(json(set)).toMatchObject({ count: 3 });
    const again = shop.handle(
      req("PATCH", "/api/list/lines", { user: "ann", body: [{ product: 1, quantity: 5 }] }),
    );
    expect(json(again)).toMatchObject({ count: 6 });
    for (const body of [{ product: 1, quantity: 1 }, [{ product: 99, quantity: 1 }], [1]]) {
      const r = shop.handle(req("PATCH", "/api/list/lines", { user: "ann", body }));
      expect(r.status, JSON.stringify(body)).toBe(Array.isArray(body) ? 422 : 415);
    }
  });
});

describe("the basket at its own address (recorded-apis behaviour 63)", () => {
  const ANN = "c0ffee00-a11e-4a11-8a11-0000000a11a1";
  /** A line from ann's page, with the store's and the form key's cookies. */
  const line = (shop: ReturnType<typeof createShop>, path: string, form = "ann-form-key-7Q") => {
    const r = req("POST", path, { user: "ann", body: { product: 1, quantity: 1, form_key: form } });
    const cookie = `${r.headers.cookie}; shop_store=ann-store-k204; shop_form=ann-form-key-7Q`;
    return shop.handle({ ...r, headers: { ...r.headers, cookie } });
  };

  it("gives the basket's id, and takes a line only with the store and form key of the cookies", () => {
    const shop = createShop(HOST);
    expect(json(shop.handle(req("GET", "/api/cart", { user: "ann" }))).cartId).toBe(ANN);
    expect(json(line(shop, `/api/carts/${ANN}/lines?store=ann-store-k204`))).toEqual({
      cart: ANN,
      count: 1,
    });
    expect(line(shop, `/api/carts/${ANN}/lines?store=other`).status).toBe(400);
    expect(line(shop, `/api/carts/${ANN}/lines?store=ann-store-k204`, "other").status).toBe(403);
    const bob = "c0ffee00-b0b0-4b0b-8b0b-0000000b0b0b";
    expect(line(shop, `/api/carts/${bob}/lines?store=ann-store-k204`).status).toBe(404);
  });
});
