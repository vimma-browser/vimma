/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The fixture shop of the recorded-apis e2e (docs/specs/recorded-apis.md, Tests, End to end),
// served by api-host.ts at a public https name such as `shop.example`. It is the shop of the
// recorded-apis mochitests (tests/browser/file_vimma_api_record_shop.sjs) ported to Node, so that
// a recording made in the e2e meets the same site the mochitests record: the same page, served
// from tests/browser as it is, the same products, session and anti-forgery cookies, guarded
// writes and persisted GraphQL queries. Left out, since the e2e has one host and no switches:
// the .sjs's other hosts of the site, its CORS and preflight answers, its ads of another site,
// its request log (api-host.ts keeps its own) and its drift switch. The .sjs registers fixed
// paths (product and line ids up to 20); here every path under /api/ is the API's, so an unknown
// one is a logged JSON 404 rather than the test server's own.
//
//   GET    /                         the shop's page
//   GET    /signin?user=<u>          signs `u` in: `shop_session` (HttpOnly, SameSite=Lax),
//                                    `shop_store` (`<u>-store-k204`) and `shop_form`
//                                    (`<u>-form-key-7Q`), readable by the page's script, and
//                                    `shop_csrf` (`<u>-csrf`, readable by the page's script,
//                                    SameSite=Strict), host-only cookies of the shop's host
// The API (JSON unless said; a session is the `shop_session` cookie; a guarded write needs
// `X-CSRF-Token` equal to the `shop_csrf` cookie, an Origin of an https host of the shop and a
// Referer of one of its pages):
//   GET    /api/session              the user and a one-use `csrfToken`, `tok-` and 8 digits
//                                    (401 signed out)
//   GET    /api/products/{id}        a product (public; 404 past 9); `lang` is accepted
//   GET    /api/search?q=&first=     products whose name holds q
//   GET    /api/store/search?q=&storeId=   a store's search: 409 "Client version is too old"
//                                    unless `X-Shop-Build` is 25104, 400 unless storeId is one of
//                                    STORES; the reply never holds the store
//   GET    /api/basket               the session's basket (401 signed out)
//   GET    /api/cart                 { cartId, count }: the id of the session's basket, a UUID
//                                    (CARTS)
//   POST   /api/carts/{cartId}/lines?store=   { product, quantity, form_key } into that basket:
//                                    404 for another basket, 400 unless `store` is the
//                                    `shop_store` cookie, 403 unless `form_key` is the
//                                    `shop_form` cookie; its reply echoes the basket's id
//   POST   /api/basket/items         { product, quantity }, guarded; 422 on a bad body
//   PATCH  /api/basket/items/{id}    { quantity }, guarded; 404 without that line
//   DELETE /api/basket/items/{id}    guarded
//   POST   /api/favourites           { product }, needs `X-Session-Token` equal to the
//                                    session's latest `csrfToken`, which it spends
//   POST   /api/list/items           { product, quantity } on the session's shopping list, not
//                                    guarded; 422 on a bad body, 401 signed out
//   PATCH  /api/list/items/{id}      { quantity }; 404 without that line
//   PATCH  /api/list/lines           a JSON list of { product, quantity }, each line set to its
//                                    quantity (added when new); 415 for another body, 422 when an
//                                    element is not such a line
//   GET    /api/orders, POST /api/checkout { paymentMethod }   orders, which a recording omits
//   GET    /api/notice               text/plain
//   POST   /graphql (or GET)         persisted queries SearchProducts, Basket and the mutation
//                                    PlaceOrder; an unknown hash sent without its document
//                                    answers 200 with PERSISTED_QUERY_NOT_FOUND, as Apollo does

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The mochitests' shop page, served as it is: its API calls go to its own origin. */
export const SHOP_PAGE = fileURLToPath(
  new URL("../../tests/browser/file_vimma_api_record_shop.html", import.meta.url),
);

/** The persisted GraphQL documents' SHA-256 hashes, as the page and the .sjs hold them. */
export const SHOP_HASHES = Object.freeze({
  SearchProducts: "f5b03e8bc12d2909c61b02efb27e3f8506698609e438efbbd91b26240575adc9",
  Basket: "5e0f91bb182e92361e9800e248c2542f49608df1367c10d6302b33b447eab467",
  PlaceOrder: "d2bc0792bb4b75f188c3237b44d17e6d35c47979b4e7808356d4741939aa7f85",
});

const PERSISTED: Record<string, string> = {
  [SHOP_HASHES.SearchProducts]:
    "query SearchProducts($term: String!, $first: Int) { search(term: $term, first: $first) " +
    "{ total items { id name } } }",
  [SHOP_HASHES.Basket]: "query Basket { basket { count lines { product name quantity } } }",
  [SHOP_HASHES.PlaceOrder]:
    "mutation PlaceOrder($payment: String!) { placeOrder(payment: $payment) { id } }",
};

type Product = {
  id: number;
  name: string;
  price: { amount: number; currency: string };
  tags: string[];
};

/** The build number `/api/store/search` wants in `X-Shop-Build`, as the .sjs's. */
const SHOP_BUILD = "25104";
/** The stores `/api/store/search` knows, as the .sjs's. */
const STORES = ["K204", "N106"];
/** Each user's basket id, as GET /api/cart gives it, as the .sjs's CARTS. */
const CARTS: Record<string, string> = {
  ann: "c0ffee00-a11e-4a11-8a11-0000000a11a1",
  bob: "c0ffee00-b0b0-4b0b-8b0b-0000000b0b0b",
};

/** The shop's products by id, as the .sjs has them. */
const PRODUCTS: readonly Product[] = [
  { id: 1, name: "Oat drink", price: { amount: 1.89, currency: "EUR" }, tags: ["dairy-free"] },
  { id: 2, name: "Rye bread", price: { amount: 2.49, currency: "EUR" }, tags: ["bakery"] },
  { id: 3, name: "Blueberries", price: { amount: 3.99, currency: "EUR" }, tags: ["fruit"] },
  { id: 4, name: "Coffee beans", price: { amount: 8.9, currency: "EUR" }, tags: [] },
  { id: 5, name: "Butter", price: { amount: 2.79, currency: "EUR" }, tags: ["dairy"] },
  { id: 6, name: "Apples", price: { amount: 2.2, currency: "EUR" }, tags: ["fruit"] },
  { id: 7, name: "Cheese", price: { amount: 5.4, currency: "EUR" }, tags: ["dairy"] },
  { id: 8, name: "Pasta", price: { amount: 1.3, currency: "EUR" }, tags: [] },
  { id: 9, name: "Tomatoes", price: { amount: 2.1, currency: "EUR" }, tags: ["vegetable"] },
];

/** One request to the shop: its headers by lower-case name, as Node gives them. */
export type ShopRequest = {
  method: string;
  host: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};
/** The shop's answer, and whether it was a call of its API (`api`) with the session's `user`. */
export type ShopReply = {
  status: number;
  headers: Record<string, string | string[]>;
  body: string;
  api: boolean;
  user: string | null;
};
type Line = { product: number; quantity: number };
type Order = { id: string; lines: number };
type Reply = { status: number; json?: unknown; type?: string; text?: string };

const reply = (status: number, value: unknown): Reply => ({ status, json: value });
const positive = (n: unknown): n is number => Number.isInteger(n) && (n as number) > 0;

/** A JSON object, or null. */
function parsed(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A shop at `host`, whose anti-forgery checks also take the https hosts under it as its own,
 * with its state: baskets, favourites, session tokens and orders, by user, kept until it is
 * dropped.
 */
export function createShop(host: string) {
  const baskets: Record<string, Line[]> = {};
  const lists: Record<string, Line[]> = {};
  const favourites: Record<string, number[]> = {};
  const tokens: Record<string, string> = {};
  const orders: Record<string, Order[]> = {};
  let minted = 0;
  let placed = 0;
  const page = readFileSync(SHOP_PAGE, "utf8");

  const ownHost = (h: string) => h === host || h.endsWith(`.${host}`);
  const ownOrigin = (origin: string) => {
    try {
      const u = new URL(origin);
      return u.protocol === "https:" && ownHost(u.hostname) && u.origin === origin;
    } catch {
      return false;
    }
  };
  const lineOf = (l: Line) => ({
    name: PRODUCTS.find((p) => p.id === l.product)?.name ?? "",
    product: l.product,
    quantity: l.quantity,
  });
  const basketOf = (user: string) => {
    const lines = (baskets[user] ??= []);
    return {
      lines,
      view: () => ({
        count: lines.reduce((n, l) => n + l.quantity, 0),
        lines: lines.map(lineOf),
      }),
    };
  };
  const place = (user: string): Order => {
    const basket = basketOf(user);
    const order = { id: `order-${++placed}`, lines: basket.lines.length };
    (orders[user] ??= []).push(order);
    basket.lines.length = 0;
    return order;
  };

  function runGraphql(user: string | null, document: string, variables: Record<string, unknown>) {
    const name = /^\s*(?:query|mutation)\s+(\w+)/.exec(document)?.[1] ?? "";
    if (name === "SearchProducts") {
      const term = String(variables.term ?? "").toLowerCase();
      const first = positive(variables.first) ? variables.first : 10;
      const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(term));
      return reply(200, {
        data: {
          search: {
            items: hits.slice(0, first).map((p) => ({ id: String(p.id), name: p.name })),
            total: hits.length,
          },
        },
      });
    }
    if (!user) {
      return reply(200, {
        errors: [{ message: "sign in", extensions: { code: "UNAUTHENTICATED" } }],
      });
    }
    if (name === "Basket") return reply(200, { data: { basket: basketOf(user).view() } });
    if (name === "PlaceOrder") return reply(200, { data: { placeOrder: place(user) } });
    return reply(200, { errors: [{ message: `Unknown operation "${name}"` }] });
  }

  /** The API's reply to one request, as the .sjs's `api` gives it. */
  function api(r: ShopRequest, header: (name: string) => string, cookie: (n: string) => string) {
    const { method, path, query: params, body } = r;
    const user = cookie("shop_session") || null;

    if (path === "/graphql") {
      let sent: Record<string, unknown> | null;
      if (method === "GET") {
        sent = {
          query: params.get("query") ?? undefined,
          variables: parsed(params.get("variables") ?? "") ?? {},
          extensions: parsed(params.get("extensions") ?? "") ?? {},
        };
      } else {
        sent = parsed(body);
        if (!sent) return reply(200, { errors: [{ message: "Invalid JSON" }] });
      }
      const pq = (sent.extensions as { persistedQuery?: { sha256Hash?: unknown } } | undefined)
        ?.persistedQuery;
      const hash = String(pq?.sha256Hash ?? "");
      const document =
        typeof sent.query === "string" ? sent.query : hash ? PERSISTED[hash] : undefined;
      if (!document) {
        return reply(200, {
          errors: [
            {
              message: "PersistedQueryNotFound",
              extensions: { code: "PERSISTED_QUERY_NOT_FOUND" },
            },
          ],
        });
      }
      const variables = sent.variables;
      return runGraphql(
        user,
        document,
        variables && typeof variables === "object" ? (variables as Record<string, unknown>) : {},
      );
    }

    const product = /^\/api\/products\/(\d+)$/.exec(path);
    if (product && method === "GET") {
      const p = PRODUCTS.find((x) => x.id === Number(product[1]));
      return p ? reply(200, p) : reply(404, { error: "no such product" });
    }
    if (path === "/api/search" && method === "GET") {
      const q = (params.get("q") ?? "").toLowerCase();
      const first = Number(params.get("first")) || 10;
      const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
      return reply(200, {
        query: params.get("q") ?? "",
        total: hits.length,
        items: hits.slice(0, first),
      });
    }
    if (path === "/api/store/search" && method === "GET") {
      if (header("x-shop-build") !== SHOP_BUILD) {
        return reply(409, { error: "Client version is too old" });
      }
      if (!STORES.includes(params.get("storeId") ?? "")) {
        return reply(400, { error: "a store is required" });
      }
      const q = (params.get("q") ?? "").toLowerCase();
      const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
      return reply(200, {
        total: hits.length,
        items: hits.map((p) => ({ id: p.id, name: p.name })),
      });
    }
    if (path === "/api/notice" && method === "GET") {
      return { status: 200, type: "text/plain", text: "Deliveries resume on Monday." };
    }

    // A guarded write is checked before its session, as frameworks' anti-forgery middleware
    // runs first: a write from outside the shop's pages is a 403 that names each failed check.
    const item = /^\/api\/basket\/items(?:\/(\d+))?$/.exec(path);
    if ((item || path === "/api/checkout") && ["POST", "PATCH", "DELETE"].includes(method)) {
      const failed = [];
      if (!ownOrigin(header("origin"))) failed.push("origin");
      if (!ownOrigin(header("referer").replace(/^(https:\/\/[^/]+).*$/, "$1"))) {
        failed.push("referer");
      }
      const token = cookie("shop_csrf");
      if (!token || header("x-csrf-token") !== token) failed.push("token");
      if (failed.length) return reply(403, { error: "forbidden", failed });
    }
    if (!user) return reply(401, { error: "sign in" });

    if (path === "/api/session" && method === "GET") {
      const token = `tok-${String(++minted).padStart(8, "0")}`;
      tokens[user] = token;
      return reply(200, { user: { name: user }, csrfToken: token });
    }
    if (path === "/api/basket" && method === "GET") return reply(200, basketOf(user).view());
    if (path === "/api/cart" && method === "GET") {
      const cartId = CARTS[user];
      if (!cartId) return reply(404, { error: "no basket" });
      return reply(200, { cartId, count: basketOf(user).view().count });
    }
    const cartLine = /^\/api\/carts\/([0-9a-f-]+)\/lines$/.exec(path);
    if (cartLine && method === "POST") {
      if (cartLine[1] !== CARTS[user]) return reply(404, { error: "no such basket" });
      const store = params.get("store");
      if (!store || store !== cookie("shop_store")) return reply(400, { error: "store" });
      const sent = parsed(body);
      if (!sent?.form_key || sent.form_key !== cookie("shop_form")) {
        return reply(403, { error: "form key" });
      }
      const product = PRODUCTS.find((p) => p.id === sent.product)?.id;
      const quantity = sent.quantity;
      if (product === undefined || !positive(quantity)) {
        return reply(422, { error: "invalid", fields: ["product", "quantity"] });
      }
      const lines = basketOf(user).lines;
      const l = lines.find((x) => x.product === product);
      if (l) l.quantity += quantity;
      else lines.push({ product, quantity });
      return reply(200, { cart: cartLine[1], count: basketOf(user).view().count });
    }
    if (path === "/api/orders" && method === "GET") {
      return reply(200, { orders: orders[user] ?? [] });
    }
    if (path === "/api/favourites" && method === "POST") {
      const token = header("x-session-token");
      if (!token || tokens[user] !== token) return reply(403, { error: "forbidden" });
      delete tokens[user];
      const product = parsed(body)?.product;
      if (!positive(product)) return reply(422, { error: "invalid", fields: ["product"] });
      const list = (favourites[user] ??= []);
      if (!list.includes(product)) list.push(product);
      return reply(200, { favourites: list });
    }
    if (path === "/api/checkout" && method === "POST") {
      if (typeof parsed(body)?.paymentMethod !== "string") {
        return reply(422, { error: "invalid", fields: ["paymentMethod"] });
      }
      return reply(200, { order: place(user) });
    }
    // The list's lines set at once from a JSON list, as K-Ruoka's basket is sent (the .sjs's
    // `PATCH /api/list/lines`, recorded-apis decision 51).
    if (path === "/api/list/lines" && method === "PATCH") {
      let sent: unknown;
      try {
        sent = JSON.parse(body);
      } catch {
        sent = undefined;
      }
      if (!header("content-type").startsWith("application/json") || !Array.isArray(sent)) {
        return reply(415, { error: "a list" });
      }
      const lines = (lists[user] ??= []);
      const valid = sent.every(
        (l: unknown) =>
          typeof l === "object" &&
          l !== null &&
          PRODUCTS.some((p) => p.id === (l as Line).product) &&
          positive((l as Line).quantity),
      );
      if (!valid) return reply(422, { error: "invalid" });
      for (const l of sent as Line[]) {
        const at = lines.find((x) => x.product === l.product);
        if (at) at.quantity = l.quantity;
        else lines.push({ product: l.product, quantity: l.quantity });
      }
      return reply(200, {
        count: lines.reduce((n, l) => n + l.quantity, 0),
        lines: lines.map(lineOf),
      });
    }
    // The shopping list: a write without an anti-forgery token, as a site that guards only its
    // checkout (the .sjs's list).
    const listed = /^\/api\/list\/items(?:\/(\d+))?$/.exec(path);
    if (listed) {
      const lines = (lists[user] ??= []);
      const count = () => lines.reduce((n, l) => n + l.quantity, 0);
      const sent = parsed(body);
      if (!listed[1] && method === "POST") {
        const product = PRODUCTS.find((p) => p.id === sent?.product)?.id;
        const quantity = sent?.quantity;
        if (product === undefined || !positive(quantity)) {
          return reply(422, { error: "invalid", fields: ["product", "quantity"] });
        }
        let l = lines.find((x) => x.product === product);
        if (l) l.quantity += quantity;
        else lines.push((l = { product, quantity }));
        return reply(200, { count: count(), line: lineOf(l) });
      }
      const found = lines.find((x) => x.product === Number(listed[1]));
      if (listed[1] && method === "PATCH") {
        if (!found) return reply(404, { error: "no such line" });
        if (!positive(sent?.quantity))
          return reply(422, { error: "invalid", fields: ["quantity"] });
        found.quantity = sent.quantity;
        return reply(200, { count: count(), line: lineOf(found) });
      }
    }
    if (item) {
      const basket = basketOf(user);
      const sent = parsed(body);
      if (!item[1] && method === "POST") {
        const product = PRODUCTS.find((p) => p.id === sent?.product)?.id;
        const quantity = sent?.quantity;
        if (product === undefined || !positive(quantity)) {
          return reply(422, { error: "invalid", fields: ["product", "quantity"] });
        }
        let l = basket.lines.find((x) => x.product === product);
        if (l) l.quantity += quantity;
        else basket.lines.push((l = { product, quantity }));
        return reply(200, { count: basket.view().count, line: lineOf(l) });
      }
      const at = basket.lines.findIndex((x) => x.product === Number(item[1]));
      const found = basket.lines[at];
      if (item[1] && !found) return reply(404, { error: "no such line" });
      if (found && method === "PATCH") {
        const quantity = sent?.quantity;
        if (!positive(quantity)) {
          return reply(422, { error: "invalid", fields: ["quantity"] });
        }
        found.quantity = quantity;
        return reply(200, { count: basket.view().count, line: lineOf(found) });
      }
      if (found && method === "DELETE") {
        basket.lines.splice(at, 1);
        return reply(200, { count: basket.view().count, removed: Number(item[1]) });
      }
    }
    return reply(404, { error: "not found" });
  }

  return {
    /** The shop's answer to `r`. */
    handle(r: ShopRequest): ShopReply {
      const header = (name: string) => {
        const v = r.headers[name];
        return Array.isArray(v) ? v.join(", ") : (v ?? "");
      };
      const cookie = (name: string) => {
        for (const pair of header("cookie").split(/;\s*/)) {
          if (pair.startsWith(`${name}=`)) return pair.slice(name.length + 1);
        }
        return "";
      };
      const noStore = { "cache-control": "no-store" };
      if (r.method === "GET" && r.path === "/") {
        return {
          status: 200,
          headers: { ...noStore, "content-type": "text/html; charset=utf-8" },
          body: page,
          api: false,
          user: null,
        };
      }
      if (r.method === "GET" && r.path === "/signin") {
        const user = (r.query.get("user") ?? "").replace(/[^\w-]/g, "");
        return {
          status: 200,
          headers: {
            ...noStore,
            "content-type": "text/html; charset=utf-8",
            "set-cookie": [
              `shop_session=${user}; Path=/; Secure; HttpOnly; SameSite=Lax`,
              `shop_csrf=${user}-csrf; Path=/; Secure; SameSite=Strict`,
              `shop_store=${user}-store-k204; Path=/; Secure; SameSite=Lax`,
              `shop_form=${user}-form-key-7Q; Path=/; Secure; SameSite=Lax`,
            ],
          },
          body: `<!doctype html><meta charset="utf-8"><title>Signed in</title><p>Signed in as ${user}`,
          api: false,
          user: null,
        };
      }
      // A page's own requests that are not the API's, such as /favicon.ico, are no calls.
      // A preflight is no call either: the page calls its own origin and sends none.
      if (r.method === "OPTIONS" || (r.path !== "/graphql" && !r.path.startsWith("/api/"))) {
        return {
          status: 404,
          headers: { ...noStore, "content-type": "text/plain" },
          body: "not found",
          api: false,
          user: null,
        };
      }
      const out = api(r, header, cookie);
      return {
        status: out.status,
        headers: {
          ...noStore,
          "content-type": out.json === undefined ? (out.type ?? "text/plain") : "application/json",
        },
        body: out.json === undefined ? (out.text ?? "") : JSON.stringify(out.json),
        api: true,
        user: cookie("shop_session") || null,
      };
    },
  };
}
