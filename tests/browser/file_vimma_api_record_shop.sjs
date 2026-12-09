/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The fixture shop of the recorded-apis mochitests (docs/specs/recorded-apis.md, Tests), built
// on phase 0's probe fixture: a shop at example.com whose page (file_vimma_api_record_shop.html)
// calls its JSON API with fetch and XMLHttpRequest. The API lives at real paths, `/api/...` and
// `/graphql` on every host of example.com, so that a recording sees path templates as on a real
// site: the `install` case registers them on the test server (httpd.js registerPathHandler),
// which keeps them for the rest of the run. Its cases:
// - `install`: registers the paths and empties the shop's state (log, baskets, tokens, orders,
//   drift);
// - `signin&user=<u>`: a page that signs `u` in: the session cookie `shop_session` (HttpOnly,
//   SameSite=Lax) and the anti-forgery cookie `shop_csrf` (`<u>-csrf`, readable by the page's
//   script, SameSite=Strict), both for every host of example.com; and, readable by the page's
//   script, the store the page shows, `shop_store` (`<u>-store-k204`), and the form key its
//   basket's form sends, `shop_form` (`<u>-form-key-7Q`), as Magento's pages copy theirs;
// - `log`: the API requests so far, oldest first (ShopLogEntry in head_vimma_api_record.js);
// - `drift&drift=status|field|fewer|html|html-error|pq|off[&code=<n>][&retry=<s>][&path=<prefix>]`:
//   how the API answers from now on, as a site that changed does (spec behaviour 29), or as one
//   that sends fewer fields than its pages got (`fewer`);
// - `hold&path=<path>`: the replies to `path` wait, each logged as it comes in, until
//   `hold&path=` (or `install`) lets them go, as a slow server's do.
//
// The API (JSON unless said; a session is the `shop_session` cookie; a guarded write needs
// `X-CSRF-Token` equal to the `shop_csrf` cookie, an Origin of an https host of example.com and
// a Referer of one of its pages):
//   GET    /api/session              the user and a one-use `csrfToken`, `tok-` and 8 digits
//                                    (401 signed out)
//   GET    /api/products/{1..20}     a product (public; 404 past 9); `lang` is accepted
//   GET    /api/search?q=&first=     products whose name holds q
//   GET    /api/visitor/search?q=&sessionId=   the search with a visitor's session id that the
//                                    page keeps in its own storage (`sessions.grs`, a JSON entry
//                                    whose `id` is `vs-` and 16 hex digits): 400 "Invalid user"
//                                    without one, as Verkkokauppa's search answers
//   GET    /api/v2/search?filter[q]=&page[size]=   the same search as JSON:API names it, with an
//                                    ETag and `no-cache`, so that the browser revalidates it
//   GET    /api/v2/autocomplete?filter[q]=   and  GET /api/v2/popular-search-terms   its
//                                    siblings, whose JSON:API replies have the same top-level
//                                    names, as Verkkokauppa's do
//   GET    /api/catalog/search?q=    the search in the shop's own media type, as a site that
//                                    answers only its own type: 401 naming the type unless
//                                    Accept is application/x.shop.search+json;version=2
//                                    (spaces aside), and its reply under that type
//   POST   /api/product-search/{words}   { storeId, limit }: products whose name holds the
//                                    words, a search sent by POST with its words in the path,
//                                    as some shops send theirs (public); one of SEARCH_WORDS
//   GET    /api/store/search?q=&storeId=   a store's search, as a shop's page sends it with its
//                                    script's build number and the store it shows: 409 "Client
//                                    version is too old" unless `X-Shop-Build` is 25104, 400
//                                    unless storeId is one of STORES, and for `q=moved` a 302 to
//                                    example.org, another site; the reply never holds the store
//   GET    /api/store/products?q=&storeId=   a store's products, as S-kaupat's reads: 400
//                                    unless storeId is SHOP_STORE_ID, and a reply whose store
//                                    names that id back
//   GET    /api/edition/search?q=&assortment=&locale=&version=&offset=   a search as Lidl's
//                                    page sends it once, on a filter's click: 400 "Assortment
//                                    'null' is not supported" unless assortment is FI, and 400
//                                    unless locale is fi_FI and version is 2.1.0
//   GET    /api/disclaimer?locale=   a text the page loads with its own spelling, fi-FI
//   GET    /api/store/catalog        a list of stores longer than the recorder reads of a reply
//   GET    /api/store/token?storeId=  { storeToken }, the store's token for its favourites, with
//                                    the same checks as the store's search
//   POST   /api/store/favourites     { product }, needs `X-Shop-Build` and `X-Store-Token` equal
//                                    to the store's token
//   POST   /api/ref                  { ref }, a reference the shop also sets as the cookie
//                                    `shop_ref` on a path no page has, so that only the
//                                    reply's Set-Cookie carries it to the browser
//   GET    /api/basket               the session's basket (401 signed out)
//   GET    /api/cart                 { cartId, count }: the id of the session's basket, a UUID
//                                    (CARTS), as a shop that keeps its basket at its own address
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
//                                    guarded (as a site that guards only its checkout); 422 on
//                                    a bad body, 401 signed out
//   PATCH  /api/list/items/{id}      { quantity }; 404 without that line
//   POST   /api/list/form            a form of product and quantity, added to the list
//   POST   /api/list/note            JSON sent as text/plain (fetch's type for a string):
//                                    { product }, which it marks on the list
//   POST   /api/trpc/list.add        a tRPC batch, { "0": { "json": { product, quantity } } };
//                                    a list of results
//   POST   /api/list/pin             { product } in the shop's own JSON type, LIST_TYPE, which it
//                                    pins on the list
//   PATCH  /api/list/lines           a JSON list of { product, quantity }, each line set to its
//                                    quantity (added when new), as K-Ruoka's basket is sent;
//                                    422 when an element is not such a line
//                                    These five answer 415 to a body of another type, as a
//                                    strict server does, and need a session.
//   GET    /api/orders, POST /api/checkout { paymentMethod }   orders, which a recording omits
//   GET    /api/products/card?products=&products=   product tiles, a list, as some shops name
//                                    them (public)
//   GET    /api/products/{prices,stock,tags}?products=   lists of other names under one path,
//                                    as one shop answers prices and stock (public)
//   POST   /checkout/cart/add        { product, qty } into the session's basket, as some shop
//                                    software puts its basket under `checkout`; 422 on a bad body
//   POST   /api/metrics, POST /EGO9X1Mg0/t4k1/ZrW8nB   a metrics batch and an anti-bot sensor's
//                                    post, as trackers send them (public)
//   POST   /api/otlp/trace           an OpenTelemetry export, answered as a collector answers
//                                    one: { partialSuccess: {} } (public)
//   POST   /bulk                     a tracker's events, JSON sent as text/plain, answered with
//                                    its results (public)
//   GET    /api/notice               text/plain
//   GET    /api/suggest?q=           product names holding q, JSON sent as text/plain
//   GET    /api/stores               the shop's stores, JSON sent as application/javascript
//   GET    /api/ads?slot=            on example.org only: another site's JSON, for any origin
//   POST   /graphql (or GET)         persisted queries SearchProducts, Basket and Category (a
//                                    listing sorted by its `order` variable), and the mutations
//                                    PlaceOrder, AddToList (the list's, with `errors` and a 200
//                                    for an unknown product) and SortList (the list's lines by
//                                    its `order` variable); an unknown hash sent without
//                                    its document answers 200 with PERSISTED_QUERY_NOT_FOUND, as
//                                    Apollo does
// Each logged request has `at`, the server's clock when it came in.

/** The reference `/api/ref` hands out and sets as a cookie: letters only, as an opaque id is. */
const SHOP_REF = "kqwnxzpltrab";

/** The build number `/api/store/search` wants in `X-Shop-Build`, as a shop's script sends it. */
const SHOP_BUILD = "25104";
/** The one store `/api/store/products` knows, a long number as S-kaupat's are. */
const SHOP_STORE_ID = "513971200";

/** The stores `/api/store/search` knows. */
const STORES = ["K204", "N106"];
/** A store's token for its favourites, as `/api/store/token` hands it out. @param {string} store */
const storeToken = (store) => `stk-${store.toLowerCase()}-7q3mwx`;

/** The only type `/api/catalog/search` answers, as a site's own search API does. */
const SEARCH_TYPE = "application/x.shop.search+json;version=2";
/** The only body type `/api/list/pin` takes (spaces aside), as a JSON:API-style server does. */
const LIST_TYPE = "application/vnd.shop.list+json;version=1";

/** The shop's products by id. */
const PRODUCTS = [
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
/**
 * Siblings under one path whose list replies hold other names, as one shop's prices and stock.
 * @type {Record<string, (p: (typeof PRODUCTS)[number]) => object>}
 */
const SIBLINGS = {
  "/api/products/prices": (p) => ({ productId: p.id, ...p.price }),
  "/api/products/stock": (p) => ({ productId: p.id, inStock: p.id % 2 === 1 }),
  "/api/products/tags": (p) => ({ productId: p.id, tags: p.tags }),
};
/** Product and basket line ids with a registered path: past the last product, a JSON 404. */
const IDS = 20;
/** Each user's basket id, as GET /api/cart gives it; another user has none. */
const CARTS = /** @type {Record<string, string>} */ ({
  ann: "c0ffee00-a11e-4a11-8a11-0000000a11a1",
  bob: "c0ffee00-b0b0-4b0b-8b0b-0000000b0b0b",
});
/** The words `/api/product-search/` answers: a path handler is registered for each. */
const SEARCH_WORDS = ["oat", "rye", "bread", "tea", "drink", "maksa"];

/**
 * The persisted GraphQL documents by SHA-256 hash (head_vimma_api_record.js SHOP_HASHES).
 * @type {Record<string, string>}
 */
const PERSISTED = {
  f5b03e8bc12d2909c61b02efb27e3f8506698609e438efbbd91b26240575adc9:
    "query SearchProducts($term: String!, $first: Int) { search(term: $term, first: $first) " +
    "{ total items { id name } } }",
  "5e0f91bb182e92361e9800e248c2542f49608df1367c10d6302b33b447eab467":
    "query Basket { basket { count lines { product name quantity } } }",
  d2bc0792bb4b75f188c3237b44d17e6d35c47979b4e7808356d4741939aa7f85:
    "mutation PlaceOrder($payment: String!) { placeOrder(payment: $payment) { id } }",
  "822c420b97713777242704bb40ae3db08f3bec60537e8a7e790c63c35c1c95b0":
    "mutation AddToList($product: Int!, $quantity: Int!) { addToList(product: $product, " +
    "quantity: $quantity) { count } }",
  "3eb93f200e563e5498b289535954cd97a1295da9439c2d8e8c0f5164efe5fd7d":
    "query Category($slug: String!, $order: String, $orderBy: String) { category(slug: $slug, " +
    "order: $order, orderBy: $orderBy) { total items { id name } } }",
  d73c404b1078b0ec288b60c0ccf751e5aaa62a6ecf26d44250285342207f5327:
    "mutation SortList($order: String!) { sortList(order: $order) { count } }",
};

/** The log's length cap: a test reads a few requests. */
const MAX_LOG = 500;

/** @type {Record<number, string>} */
const REASONS = {
  200: "OK",
  204: "No Content",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  410: "Gone",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  503: "Service Unavailable",
};

/**
 * @typedef {object} ShopState
 * @property {object[]} log
 * @property {Record<string, { product: number, quantity: number }[]>} baskets  by user
 * @property {Record<string, number[]>} favourites  by user
 * @property {Record<string, { product: number, quantity: number }[]>} lists  by user
 * @property {Record<string, string>} tokens  each user's latest session token
 * @property {number} minted  session tokens made so far
 * @property {Record<string, { id: string, lines: number }[]>} orders  by user
 * @property {number} placed  orders made so far
 * @property {{ mode: string, code: number, retry: number, path: string, said?: string }} drift
 * @property {string} hold  the path whose replies wait, or ""
 */

/** @returns {ShopState} */
function emptyState() {
  return {
    log: [],
    baskets: {},
    favourites: {},
    lists: {},
    tokens: {},
    minted: 0,
    orders: {},
    placed: 0,
    drift: { mode: "off", code: 404, retry: 0, path: "" },
    hold: "",
  };
}

// The state lives under one shared key, since the API's handlers run outside this file's path.
/** @returns {ShopState} */
const load = () => JSON.parse(getSharedState("vimma-record-shop") || "null") ?? emptyState();
/** @param {ShopState} state */
const save = (state) => setSharedState("vimma-record-shop", JSON.stringify(state));

/** The timers of held replies, kept from the garbage collector until they fire. */
const timers = new Set();
/** How often a held reply looks whether it may go. */
const HOLD_POLL_MS = 20;

/**
 * Calls `send` once the hold of `path` is let go: at once when it is not held.
 * @param {nsIHttpResponse} response @param {string} path @param {() => void} send
 */
function whenLetGo(response, path, send) {
  if ((load().hold ?? "") !== path) {
    send();
    return;
  }
  response.processAsync();
  const timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
  timers.add(timer);
  timer.init(
    () => {
      if ((load().hold ?? "") === path) return;
      timer.cancel();
      timers.delete(timer);
      send();
      response.finish();
    },
    HOLD_POLL_MS,
    Ci.nsITimer.TYPE_REPEATING_SLACK,
  );
}

/** @param {nsIHttpRequest} request @param {string} name */
const header = (request, name) => (request.hasHeader(name) ? request.getHeader(name) : "");

/** @param {nsIHttpRequest} request */
function bodyOf(request) {
  if (request.method === "GET" || request.method === "HEAD") return "";
  const stream = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  stream.setInputStream(request.bodyInputStream);
  return stream.readBytes(stream.available());
}

/** @param {nsIHttpRequest} request @param {string} name */
function cookie(request, name) {
  for (const pair of header(request, "Cookie").split(/;\s*/)) {
    if (pair.startsWith(`${name}=`)) return pair.slice(name.length + 1);
  }
  return "";
}

/** example.com or a host under it: the shop's own hosts. @param {string} host */
const ownHost = (host) => host === "example.com" || host.endsWith(".example.com");

/** An Origin header of an https own host. @param {string} origin */
function ownOrigin(origin) {
  try {
    const u = new URL(origin);
    return u.protocol === "https:" && ownHost(u.hostname) && u.origin === origin;
  } catch {
    return false;
  }
}

/** @param {nsIHttpResponse} response @param {number} status */
function statusLine(response, status) {
  response.setStatusLine("1.1", status, REASONS[status] ?? "");
}

/** @param {nsIHttpResponse} response @param {number} status @param {unknown} value */
function json(response, status, value) {
  statusLine(response, status);
  response.setHeader("Content-Type", "application/json", false);
  response.write(JSON.stringify(value));
}

/** @param {nsIHttpResponse} response @param {string} type @param {string} text */
function text(response, type, text) {
  statusLine(response, 200);
  response.setHeader("Content-Type", type, false);
  response.write(text);
}

/**
 * A reply an API handler answers with: its status and JSON, or a text of another type.
 * @typedef {{ status: number, json?: unknown, type?: string, text?: string, cookie?: string,
 *   location?: string }} Reply
 */

/** @param {number} status @param {unknown} value @returns {Reply} */
const reply = (status, value) => ({ status, json: value });

/** @param {ShopState} state @param {string} user */
function basketOf(state, user) {
  const lines = (state.baskets[user] ??= []);
  return {
    lines,
    view: () => ({
      count: lines.reduce((n, l) => n + l.quantity, 0),
      lines: lines.map((l) => line(l)),
    }),
  };
}

/** The user's shopping list, as a basket. @param {ShopState} state @param {string} user */
function listOf(state, user) {
  const lines = ((state.lists ??= {})[user] ??= []);
  return {
    lines,
    view: () => ({
      count: lines.reduce((n, l) => n + l.quantity, 0),
      lines: lines.map((l) => line(l)),
    }),
  };
}

/**
 * Adds `quantity` of `product` to a basket's or a list's `lines`.
 * @param {{ product: number, quantity: number }[]} lines @param {number} product
 * @param {number} quantity
 */
function addLine(lines, product, quantity) {
  let l = lines.find((x) => x.product === product);
  if (l) l.quantity += quantity;
  else lines.push((l = { product, quantity }));
  return l;
}

/** @param {{ product: number, quantity: number }} l */
function line(l) {
  const p = PRODUCTS.find((x) => x.id === l.product);
  return { name: p?.name ?? "", product: l.product, quantity: l.quantity };
}

/**
 * The anti-forgery checks of a guarded write: the names of those that failed.
 * @param {nsIHttpRequest} request
 */
function guard(request) {
  const failed = [];
  if (!ownOrigin(header(request, "Origin"))) failed.push("origin");
  const referer = header(request, "Referer");
  if (!ownOrigin(referer.replace(/^(https:\/\/[^/]+).*$/, "$1"))) failed.push("referer");
  const token = cookie(request, "shop_csrf");
  if (!token || header(request, "X-CSRF-Token") !== token) failed.push("token");
  return failed;
}

/** @param {string} body */
function parsed(body) {
  try {
    const value = JSON.parse(body);
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** @param {unknown} n */
const positive = (n) => Number.isInteger(n) && /** @type {number} */ (n) > 0;

/**
 * Runs one of the GraphQL documents the shop knows, picked by its operation's name.
 * @param {ShopState} state @param {string | null} user @param {string} document
 * @param {Record<string, unknown>} variables
 * @returns {Reply}
 */
function runGraphql(state, user, document, variables) {
  const name = /^\s*(?:query|mutation)\s+(\w+)/.exec(document)?.[1] ?? "";
  if (name === "SearchProducts") {
    const term = String(variables.term ?? "").toLowerCase();
    const first = positive(variables.first) ? Number(variables.first) : 10;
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
  if (name === "Category") {
    // The products whose tags hold the slug, by price; `order` is `asc` or `desc`.
    const slug = String(variables.slug ?? "");
    const hits = PRODUCTS.filter((p) => p.tags.includes(slug)).sort(
      (a, b) => (a.price.amount - b.price.amount) * (variables.order === "desc" ? -1 : 1),
    );
    return reply(200, {
      data: {
        category: {
          items: hits.map((p) => ({ id: String(p.id), name: p.name })),
          total: hits.length,
        },
      },
    });
  }
  if (!user)
    return reply(200, {
      errors: [{ message: "sign in", extensions: { code: "UNAUTHENTICATED" } }],
    });
  if (name === "Basket") return reply(200, { data: { basket: basketOf(state, user).view() } });
  if (name === "PlaceOrder") return reply(200, { data: { placeOrder: place(state, user) } });
  if (name === "AddToList") {
    // A GraphQL server refuses a mutation with `errors` and a 200.
    if (!PRODUCTS.some((p) => p.id === variables.product) || !positive(variables.quantity)) {
      return reply(200, { data: null, errors: [{ message: "no such product" }] });
    }
    const list = listOf(state, user);
    addLine(list.lines, Number(variables.product), Number(variables.quantity));
    return reply(200, { data: { addToList: { count: list.view().count } } });
  }
  if (name === "SortList") {
    const list = listOf(state, user);
    list.lines.sort((a, b) => (a.product - b.product) * (variables.order === "desc" ? -1 : 1));
    return reply(200, { data: { sortList: { count: list.view().count } } });
  }
  return reply(200, { errors: [{ message: `Unknown operation "${name}"` }] });
}

/** Places the user's basket as an order. @param {ShopState} state @param {string} user */
function place(state, user) {
  const basket = basketOf(state, user);
  const order = { id: `order-${++state.placed}`, lines: basket.lines.length };
  (state.orders[user] ??= []).push(order);
  basket.lines.length = 0;
  return order;
}

/**
 * The shop's API: the reply to one request.
 * @param {nsIHttpRequest} request @param {ShopState} state @param {string} body  its body's text
 * @returns {Reply}
 */
function api(request, state, body) {
  const { method, path } = request;
  const params = new URLSearchParams(request.queryString);
  const user = cookie(request, "shop_session") || null;

  if (request.host === "example.org") {
    if (path === "/api/ads" && method === "GET") {
      return reply(200, { slot: params.get("slot") ?? "", ads: [{ id: 1, text: "Fresh bread" }] });
    }
    return reply(404, { error: "not found" });
  }
  if (!ownHost(request.host)) return reply(404, { error: "not found" });

  if (path === "/graphql") {
    /** @type {{ query?: string, variables?: Record<string, unknown>,
     *   extensions?: { persistedQuery?: { sha256Hash?: string } } } | null} */
    let sent = {};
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
    const hash = String(sent.extensions?.persistedQuery?.sha256Hash ?? "");
    const known = state.drift.mode === "pq" ? undefined : PERSISTED[hash];
    const document = sent.query ?? (hash ? known : undefined);
    if (!document) {
      return reply(200, {
        errors: [
          { message: "PersistedQueryNotFound", extensions: { code: "PERSISTED_QUERY_NOT_FOUND" } },
        ],
      });
    }
    return runGraphql(state, user, document, sent.variables ?? {});
  }

  if (path === "/api/metrics" && method === "POST") return reply(200, {});
  if (path === "/EGO9X1Mg0/t4k1/ZrW8nB" && method === "POST") return reply(201, { success: true });
  if (path === "/api/otlp/trace" && method === "POST") return reply(200, { partialSuccess: {} });
  if (path === "/bulk" && method === "POST") {
    return reply(200, { success: true, results: [{ status: "ok", data: {} }] });
  }
  if (path === "/api/products/card" && method === "GET") {
    const ids = params.getAll("products").map(Number);
    return reply(
      200,
      PRODUCTS.filter((p) => ids.includes(p.id)).map((p) => ({ id: p.id, name: p.name })),
    );
  }
  const sibling = SIBLINGS[path];
  if (sibling && method === "GET") {
    const ids = params.getAll("products").map(Number);
    return reply(200, PRODUCTS.filter((p) => ids.includes(p.id)).map(sibling));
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
  if (path === "/api/visitor/search" && method === "GET") {
    // A visitor's session id from the page's own storage, as Verkkokauppa's search wants it.
    if (!/^vs-[0-9a-f]{16}$/.test(params.get("sessionId") ?? "")) {
      return reply(400, { error: "Invalid user" });
    }
    const q = (params.get("q") ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, { total: hits.length, items: hits.slice(0, 10) });
  }
  if (path === "/api/v2/search" && method === "GET") {
    const q = (params.get("filter[q]") ?? "").toLowerCase();
    const size = Number(params.get("page[size]")) || 10;
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, {
      data: hits.slice(0, size).map((p) => ({ type: "product", id: String(p.id), name: p.name })),
      meta: { total: hits.length },
    });
  }
  if (path === "/api/v2/autocomplete" && method === "GET") {
    const q = (params.get("filter[q]") ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().startsWith(q));
    return reply(200, {
      data: hits.slice(0, 3).map((p) => ({ type: "suggestion", id: String(p.id), name: p.name })),
      meta: { total: hits.length },
    });
  }
  if (path === "/api/v2/popular-search-terms" && method === "GET") {
    return reply(200, { data: [{ type: "term", id: "1", name: "oat" }], meta: { total: 1 } });
  }
  const searched = /^\/api\/product-search\/([^/]+)$/.exec(path);
  if (searched && method === "POST") {
    const sent = parsed(body);
    const q = decodeURIComponent(searched[1] ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, {
      total: hits.length,
      items: hits.slice(0, Number(sent?.limit) || 10).map((p) => ({ id: p.id, name: p.name })),
    });
  }
  if (path === "/api/store/search" && method === "GET") {
    if (header(request, "X-Shop-Build") !== SHOP_BUILD) {
      return reply(409, { error: "Client version is too old" });
    }
    if (!STORES.includes(params.get("storeId") ?? "")) {
      return reply(400, { error: "a store is required" });
    }
    const q = (params.get("q") ?? "").toLowerCase();
    if (q === "moved") {
      return {
        ...reply(302, { moved: true }),
        location: "https://example.org/api/ads?slot=moved",
      };
    }
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, { total: hits.length, items: hits.map((p) => ({ id: p.id, name: p.name })) });
  }
  if (path === "/api/store/products" && method === "GET") {
    if (params.get("storeId") !== SHOP_STORE_ID) {
      return reply(400, { error: "a store is required" });
    }
    const q = (params.get("q") ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, {
      store: { id: SHOP_STORE_ID, products: hits.map((p) => ({ id: p.id, name: p.name })) },
    });
  }
  if (path === "/api/edition/search" && method === "GET") {
    if (params.get("assortment") !== "FI") {
      return reply(400, {
        error: `Assortment '${params.get("assortment") ?? "null"}' is not supported`,
      });
    }
    if (params.get("locale") !== "fi_FI" || params.get("version") !== "2.1.0") {
      return reply(400, { error: "Locale or version is not supported" });
    }
    const q = (params.get("q") ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return reply(200, {
      numFound: hits.length,
      items: hits.map((p) => ({ code: String(p.id), title: p.name, price: p.price.amount })),
    });
  }
  if (path === "/api/disclaimer" && method === "GET") {
    return reply(200, { locale: params.get("locale") ?? "", text: "Prices include VAT" });
  }
  if (path === "/api/store/token" && method === "GET") {
    if (header(request, "X-Shop-Build") !== SHOP_BUILD) {
      return reply(409, { error: "Client version is too old" });
    }
    const store = params.get("storeId") ?? "";
    if (!STORES.includes(store)) return reply(400, { error: "a store is required" });
    return reply(200, { storeToken: storeToken(store) });
  }
  if (path === "/api/store/favourites" && method === "POST") {
    if (header(request, "X-Shop-Build") !== SHOP_BUILD) {
      return reply(409, { error: "Client version is too old" });
    }
    const token = header(request, "X-Store-Token");
    if (!STORES.some((s) => storeToken(s) === token)) {
      return reply(403, { error: "no store token" });
    }
    const sent = parsed(body);
    return reply(200, { favourite: Number(sent?.product) || 0 });
  }
  if (path === "/api/ref" && method === "POST") {
    return {
      ...reply(200, { ref: SHOP_REF }),
      cookie: `shop_ref=${SHOP_REF}; Path=/nowhere; Secure`,
    };
  }
  if (path === "/api/catalog/search" && method === "GET") {
    if (header(request, "Accept").replace(/ /g, "") !== SEARCH_TYPE) {
      return reply(401, { error: "unsupported media type", accepts: SEARCH_TYPE });
    }
    const q = (params.get("q") ?? "").toLowerCase();
    const hits = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q));
    return {
      status: 200,
      type: SEARCH_TYPE,
      text: JSON.stringify({ results: hits.map((p) => ({ id: p.id, name: p.name })) }),
    };
  }
  if (path === "/api/notice" && method === "GET") {
    return { status: 200, type: "text/plain", text: "Deliveries resume on Monday." };
  }
  // JSON under a text or script type, as some shops send their API's replies.
  if (path === "/api/suggest" && method === "GET") {
    const q = (params.get("q") ?? "").toLowerCase();
    const names = PRODUCTS.filter((p) => p.name.toLowerCase().includes(q)).map((p) => p.name);
    return { status: 200, type: "text/plain; charset=utf-8", text: JSON.stringify(names) };
  }
  if (path === "/api/store/catalog" && method === "GET") {
    const stores = Array.from({ length: 40_000 }, (_, i) => ({ id: i, name: `Store ${i}` }));
    return reply(200, { stores });
  }
  if (path === "/api/stores" && method === "GET") {
    const stores = [{ id: 1, city: "Helsinki" }];
    return { status: 200, type: "application/javascript", text: JSON.stringify({ stores }) };
  }

  // A guarded write is checked before its session, as frameworks' anti-forgery middleware runs
  // first: a write from outside the shop's pages is a 403 that names each failed check.
  const item = /^\/api\/basket\/items(?:\/(\d+))?$/.exec(path);
  const guarded = item || path === "/api/checkout";
  if (guarded && ["POST", "PATCH", "DELETE"].includes(method)) {
    const failed = guard(request);
    if (failed.length) return reply(403, { error: "forbidden", failed });
  }
  if (!user) return reply(401, { error: "sign in" });

  if (path === "/api/session" && method === "GET") {
    const token = `tok-${String(++state.minted).padStart(8, "0")}`;
    state.tokens[user] = token;
    return reply(200, { user: { name: user }, csrfToken: token });
  }
  if (path === "/api/basket" && method === "GET") return reply(200, basketOf(state, user).view());
  if (path === "/api/cart" && method === "GET") {
    const cartId = CARTS[user];
    if (!cartId) return reply(404, { error: "no basket" });
    return reply(200, { cartId, count: basketOf(state, user).view().count });
  }
  const cartLine = /^\/api\/carts\/([0-9a-f-]+)\/lines$/.exec(path);
  if (cartLine && method === "POST") {
    if (cartLine[1] !== CARTS[user]) return reply(404, { error: "no such basket" });
    const store = params.get("store");
    if (!store || store !== cookie(request, "shop_store")) return reply(400, { error: "store" });
    const sent = parsed(body);
    if (!sent?.form_key || sent.form_key !== cookie(request, "shop_form")) {
      return reply(403, { error: "form key" });
    }
    if (!PRODUCTS.some((p) => p.id === sent.product) || !positive(sent.quantity)) {
      return reply(422, { error: "invalid", fields: ["product", "quantity"] });
    }
    const basket = basketOf(state, user);
    addLine(basket.lines, sent.product, sent.quantity);
    return reply(200, { cart: cartLine[1], count: basket.view().count });
  }
  if (path === "/api/orders" && method === "GET")
    return reply(200, { orders: state.orders[user] ?? [] });
  if (path === "/api/favourites" && method === "POST") {
    const token = header(request, "X-Session-Token");
    if (!token || state.tokens[user] !== token) return reply(403, { error: "forbidden" });
    delete state.tokens[user];
    const sent = parsed(body);
    if (!positive(sent?.product)) return reply(422, { error: "invalid", fields: ["product"] });
    const list = (state.favourites[user] ??= []);
    if (!list.includes(sent.product)) list.push(sent.product);
    return reply(200, { favourites: list });
  }

  if (path === "/checkout/cart/add" && method === "POST") {
    const sent = parsed(body);
    if (!sent || !PRODUCTS.some((p) => p.id === sent.product) || !positive(sent.qty)) {
      return reply(422, { error: "invalid", fields: ["product", "qty"] });
    }
    const basket = basketOf(state, user);
    const l = addLine(basket.lines, sent.product, sent.qty);
    return reply(200, { count: basket.view().count, line: line(l) });
  }
  if (path === "/api/checkout" && method === "POST") {
    const sent = parsed(body);
    if (typeof sent?.paymentMethod !== "string") {
      return reply(422, { error: "invalid", fields: ["paymentMethod"] });
    }
    return reply(200, { order: place(state, user) });
  }
  const shaped = shapedList(request, state, user, body);
  if (shaped) return shaped;
  const listed = /^\/api\/list\/items(?:\/(\d+))?$/.exec(path);
  if (listed) {
    const list = listOf(state, user);
    const sent = parsed(body);
    if (!listed[1] && method === "POST") {
      if (!sent || !PRODUCTS.some((p) => p.id === sent.product) || !positive(sent.quantity)) {
        return reply(422, { error: "invalid", fields: ["product", "quantity"] });
      }
      const l = addLine(list.lines, sent.product, sent.quantity);
      return reply(200, { count: list.view().count, line: line(l) });
    }
    const at = list.lines.findIndex((x) => x.product === Number(listed[1]));
    if (listed[1] && method === "PATCH") {
      if (at < 0) return reply(404, { error: "no such line" });
      if (!positive(sent?.quantity)) return reply(422, { error: "invalid", fields: ["quantity"] });
      list.lines[at].quantity = sent.quantity;
      return reply(200, { count: list.view().count, line: line(list.lines[at]) });
    }
  }
  if (item) {
    const basket = basketOf(state, user);
    const sent = parsed(body);
    if (!item[1] && method === "POST") {
      if (!sent || !PRODUCTS.some((p) => p.id === sent.product) || !positive(sent.quantity)) {
        return reply(422, { error: "invalid", fields: ["product", "quantity"] });
      }
      let l = basket.lines.find((x) => x.product === sent.product);
      if (l) l.quantity += sent.quantity;
      else basket.lines.push((l = { product: sent.product, quantity: sent.quantity }));
      return reply(200, { count: basket.view().count, line: line(l) });
    }
    const at = basket.lines.findIndex((x) => x.product === Number(item[1]));
    if (item[1] && at < 0) return reply(404, { error: "no such line" });
    if (item[1] && method === "PATCH") {
      if (!positive(sent?.quantity)) return reply(422, { error: "invalid", fields: ["quantity"] });
      basket.lines[at].quantity = sent.quantity;
      return reply(200, { count: basket.view().count, line: line(basket.lines[at]) });
    }
    if (item[1] && method === "DELETE") {
      basket.lines.splice(at, 1);
      return reply(200, { count: basket.view().count, removed: Number(item[1]) });
    }
  }
  return reply(404, { error: "not found" });
}

/**
 * The list's writes in the request shapes real shops' scripts send (recorded-apis behaviour 9),
 * or null for another path.
 * @param {nsIHttpRequest} request @param {ShopState} state @param {string} user
 * @param {string} body
 * @returns {Reply | null}
 */
function shapedList(request, state, user, body) {
  const type = header(request, "Content-Type").split(";")[0].trim().toLowerCase();
  const list = listOf(state, user);
  /** @type {unknown} */
  let sent;
  try {
    sent = JSON.parse(body);
  } catch {
    sent = undefined;
  }
  const known = (/** @type {unknown} */ p) => PRODUCTS.some((x) => x.id === p);
  const key = `${request.method} ${request.path}`;
  if (key === "POST /api/list/form") {
    if (type !== "application/x-www-form-urlencoded") return reply(415, { error: "a form" });
    const form = new URLSearchParams(body);
    const product = Number(form.get("product"));
    const quantity = Number(form.get("quantity"));
    if (!known(product) || !positive(quantity)) return reply(422, { error: "invalid" });
    return reply(200, {
      count: list.view().count,
      line: line(addLine(list.lines, product, quantity)),
    });
  }
  if (key === "POST /api/list/note") {
    if (type !== "text/plain" || !parsed(body)) return reply(415, { error: "text" });
    const product = /** @type {{ product?: unknown }} */ (sent).product;
    if (!known(product)) return reply(422, { error: "invalid" });
    return reply(200, { product, noted: true });
  }
  if (key === "POST /api/list/pin") {
    // The whole type, parameters and all: no other JSON type will do.
    if (header(request, "Content-Type").replace(/ /g, "") !== LIST_TYPE || !parsed(body)) {
      return reply(415, { error: "unsupported media type", expected: LIST_TYPE });
    }
    const product = /** @type {{ product?: unknown }} */ (sent).product;
    if (!known(product)) return reply(422, { error: "invalid" });
    return reply(200, { pinned: product, at: list.view().count });
  }
  if (key === "PATCH /api/list/lines") {
    if (type !== "application/json" || !Array.isArray(sent)) return reply(415, { error: "a list" });
    const lines = /** @type {{ product?: unknown, quantity?: unknown }[]} */ (sent);
    if (!lines.every((l) => l && known(l.product) && positive(l.quantity))) {
      return reply(422, { error: "invalid" });
    }
    for (const l of lines) {
      const at = list.lines.find((x) => x.product === l.product);
      if (at) at.quantity = /** @type {number} */ (l.quantity);
      else
        addLine(list.lines, /** @type {number} */ (l.product), /** @type {number} */ (l.quantity));
    }
    return reply(200, list.view());
  }
  if (key === "POST /api/trpc/list.add") {
    const call = /** @type {{ "0"?: { json?: { product?: unknown, quantity?: unknown } } }} */ (
      parsed(body) ?? {}
    )["0"]?.json;
    if (type !== "application/json" || !call) return reply(415, { error: "a batch" });
    if (!known(call.product) || !positive(call.quantity)) return reply(422, { error: "invalid" });
    addLine(
      list.lines,
      /** @type {number} */ (call.product),
      /** @type {number} */ (call.quantity),
    );
    return reply(200, [{ result: { data: { json: { count: list.view().count } } } }]);
  }
  return null;
}

/**
 * The reply as the drift switch changes it.
 * @param {Reply} r @param {ShopState} state @param {string} path
 * @returns {Reply}
 */
function drifted(r, state, path) {
  const { mode, code, path: only } = state.drift;
  if (only && !path.startsWith(only)) return r;
  if (mode === "status") {
    // `said`: a reply that holds that message, as an API's error says why; "": none.
    const { said } = state.drift;
    if (said === undefined) return reply(code, { error: "this API has changed" });
    return reply(code, said === "" ? {} : { error: { message: said } });
  }
  if (mode === "html" || mode === "html-error") {
    return {
      status: mode === "html" ? 200 : code,
      type: "text/html;charset=utf-8",
      text: '<!doctype html><meta charset="utf-8"><title>Just a moment</title><p>Checking',
    };
  }
  if (mode === "field" && r.json !== undefined) return reply(r.status, { result: r.json });
  // A reply without its last top-level field, as a site sends one when an argument selects
  // fewer fields (`include`, `sections`) or answers a write with less than its pages got.
  if (mode === "fewer" && r.json && typeof r.json === "object" && !Array.isArray(r.json)) {
    return reply(r.status, Object.fromEntries(Object.entries(r.json).slice(0, -1)));
  }
  return r;
}

/**
 * Answers a cross-origin request of an own host, or another site's request for the ads.
 * @param {nsIHttpRequest} request @param {nsIHttpResponse} response
 */
function cors(request, response) {
  const origin = header(request, "Origin");
  if (request.host === "example.org") {
    response.setHeader("Access-Control-Allow-Origin", "*", false);
  } else if (ownOrigin(origin)) {
    response.setHeader("Access-Control-Allow-Origin", origin, false);
    response.setHeader("Access-Control-Allow-Credentials", "true", false);
    response.setHeader("Vary", "Origin", false);
  }
}

/** The handler of every API path. @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleApi(request, response) {
  response.setHeader("Cache-Control", "no-store", false);
  if (request.path === "/api/v2/search") {
    // Cached and revalidated: the browser sends If-None-Match itself, which is never the
    // script's header. Always answered in full, as the log should see each request.
    response.setHeader("Cache-Control", "no-cache", false);
    response.setHeader("ETag", '"search-v2"', false);
  }
  cors(request, response);
  if (request.method === "OPTIONS") {
    statusLine(response, 204);
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE", false);
    response.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, X-CSRF-Token, X-Session-Token",
      false,
    );
    return;
  }
  const state = load();
  const body = bodyOf(request);
  let r = api(request, state, body);
  if (request.host !== "example.org") r = drifted(r, state, request.path);
  state.log.push({
    at: Date.now(),
    method: request.method,
    host: request.host,
    path: request.path,
    query: request.queryString,
    user: cookie(request, "shop_session") || null,
    csrf: header(request, "X-CSRF-Token"),
    token: header(request, "X-Session-Token"),
    origin: header(request, "Origin"),
    referer: header(request, "Referer"),
    fetchSite: header(request, "Sec-Fetch-Site"),
    ifNoneMatch: header(request, "If-None-Match"),
    accept: header(request, "Accept"),
    build: header(request, "X-Shop-Build"),
    contentType: header(request, "Content-Type"),
    body: body.slice(0, 2000),
    status: r.status,
  });
  state.log.splice(0, Math.max(0, state.log.length - MAX_LOG));
  save(state);
  whenLetGo(response, request.path, () => {
    if (r.status === 429 && state.drift.retry) {
      response.setHeader("Retry-After", String(state.drift.retry), false);
    }
    if (r.cookie) response.setHeader("Set-Cookie", r.cookie, true);
    if (r.location) response.setHeader("Location", r.location, false);
    if (r.json !== undefined) json(response, r.status, r.json);
    else {
      statusLine(response, r.status);
      response.setHeader("Content-Type", r.type ?? "text/plain", false);
      response.write(r.text ?? "");
    }
  });
}

/** Every path of the API. */
function apiPaths() {
  const paths = [
    "/api/session",
    "/api/search",
    "/api/v2/search",
    "/api/v2/autocomplete",
    "/api/v2/popular-search-terms",
    "/api/visitor/search",
    "/api/catalog/search",
    "/api/store/search",
    "/api/store/products",
    "/api/store/catalog",
    "/api/edition/search",
    "/api/disclaimer",
    "/api/store/token",
    "/api/store/favourites",
    "/api/ref",
    "/api/basket",
    "/api/basket/items",
    "/api/cart",
    ...Object.values(CARTS).map((id) => `/api/carts/${id}/lines`),
    "/api/favourites",
    "/api/list/items",
    "/api/list/form",
    "/api/list/note",
    "/api/list/pin",
    "/api/list/lines",
    "/api/trpc/list.add",
    "/api/orders",
    "/api/checkout",
    "/api/products/card",
    ...Object.keys(SIBLINGS),
    "/checkout/cart/add",
    "/api/metrics",
    "/EGO9X1Mg0/t4k1/ZrW8nB",
    "/api/otlp/trace",
    "/bulk",
    "/api/notice",
    "/api/suggest",
    "/api/stores",
    "/api/ads",
    "/graphql",
  ];
  for (let id = 1; id <= IDS; id++) {
    paths.push(`/api/products/${id}`, `/api/basket/items/${id}`, `/api/list/items/${id}`);
  }
  for (const word of SEARCH_WORDS) paths.push(`/api/product-search/${word}`);
  return paths;
}

/** @param {nsIHttpRequest} request @param {nsIHttpResponse} response */
function handleRequest(request, response) {
  const params = new URLSearchParams(request.queryString);
  const kind = params.get("case");
  response.setHeader("Cache-Control", "no-store", false);

  if (kind === "install") {
    for (const path of apiPaths()) registerPathHandler(path, handleApi);
    save(emptyState());
    json(response, 200, { installed: apiPaths().length });
    return;
  }

  if (kind === "signin") {
    const user = (params.get("user") ?? "").replace(/[^\w-]/g, "");
    for (const [name, value, rest] of [
      ["shop_session", user, "HttpOnly; SameSite=Lax"],
      ["shop_csrf", `${user}-csrf`, "SameSite=Strict"],
      ["shop_store", `${user}-store-k204`, "SameSite=Lax"],
      ["shop_form", `${user}-form-key-7Q`, "SameSite=Lax"],
    ]) {
      response.setHeader(
        "Set-Cookie",
        `${name}=${value}; Domain=example.com; Path=/; Secure; ${rest}`,
        true,
      );
    }
    text(
      response,
      "text/html;charset=utf-8",
      `<!doctype html><meta charset="utf-8"><title>Signed in</title><p>Signed in as ${user}`,
    );
    return;
  }

  if (kind === "log") {
    json(response, 200, { requests: load().log });
    return;
  }

  if (kind === "drift") {
    const state = load();
    state.drift = {
      mode: params.get("drift") ?? "off",
      code: Number(params.get("code")) || 404,
      retry: Number(params.get("retry")) || 0,
      path: params.get("path") ?? "",
      ...(params.has("said") ? { said: params.get("said") ?? "" } : {}),
    };
    save(state);
    json(response, 200, { drift: state.drift });
    return;
  }

  if (kind === "hold") {
    const state = load();
    state.hold = params.get("path") ?? "";
    save(state);
    json(response, 200, { hold: state.hold });
    return;
  }

  json(response, 404, { error: "unknown case" });
}
