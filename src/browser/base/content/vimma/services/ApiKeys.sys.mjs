/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tokens of the service files' services (docs/specs/agent-apis.md behaviours 5 to 8, decision 6),
// kept as the built-in agent's API keys are (agent/AgentKeys.sys.mjs): one login per service, of
// the origin chrome://vimma-api, whose password is the token and the origin of the `base` it was
// entered for, encrypted with OSKeyStore. The origin binds the token: a service whose `base`
// later names another origin (an edited or pulled apis/) gets no token until one is entered
// again. Login storage alone would put the token in a password export and in Sync; with the
// OSKeyStore layer those copies are useless without the desktop keyring (or, without one, the
// profile's key4.db). Never a pref, apis/ or a file of Vimma's.
//
// Beside each login, never inside it, `<profile>/vimma/api-tokens.json` keeps what is no secret:
// the origin, the date the token was entered, the expiry date the user typed with it and the
// expiry notice last said (behaviour 75). It is read without decrypting anything or searching
// the logins, so that `:api`'s list and the daily check never ask for the primary password or a
// keyring (behaviour 64), and it holds no part of the token.
//
// A restricted module (tools/layering/layers.ts): ApiHost is its one importer, and it hands the
// token only to the request it attaches it to and to the reply's scrub.

const lazy = /** @type {Lazy<"OSKeyStore">} */ ({});
ChromeUtils.defineESModuleGetters(lazy, {
  OSKeyStore: "resource://gre/modules/OSKeyStore.sys.mjs",
});

/** Matches no website, so login autofill never offers a token to a page. */
export const TOKEN_ORIGIN = "chrome://vimma-api";
/** A login needs a realm or a form origin; the realm keeps it out of every form. */
const REALM = "Vimma API token";
/** OSKeyStore's caller name, for its own telemetry. */
const TRIGGER = "vimma_api_token";

/**
 * The origin each service's token was stored for, as this session last stored or read it: what
 * `peek` answers from without decrypting. Holds no token.
 * @type {Map<string, string>}
 */
const known = new Map();

/** @typedef {"soon" | "today" | "expired"} SaidStage */
/**
 * What the record keeps of a token: never the token.
 * @typedef {{ origin: string, entered: string, expires: string | null, said: SaidStage | null }}
 *   TokenRecord
 */

const RECORD_MODE = 0o600;
const RECORD_DIR_MODE = 0o700;
const recordPath = () => PathUtils.join(PathUtils.profileDir, "vimma", "api-tokens.json");
const SERVICE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SAID = new Set(["soon", "today", "expired"]);

/**
 * The record, an entry for each token that has one; an entry that does not read as one Vimma
 * wrote is left out, since the profile's files are not checked otherwise.
 * @returns {Promise<Map<string, TokenRecord>>}
 */
async function readRecords() {
  /** @type {Map<string, TokenRecord>} */
  const all = new Map();
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(await IOUtils.readUTF8(recordPath()));
  } catch {
    return all;
  }
  const tokens = /** @type {{ tokens?: unknown }} */ (parsed ?? {}).tokens;
  if (!tokens || typeof tokens !== "object") return all;
  for (const [name, r] of Object.entries(tokens)) {
    const e = /** @type {Record<string, unknown>} */ (r ?? {});
    if (
      SERVICE_NAME.test(name) &&
      typeof e.origin === "string" &&
      typeof e.entered === "string" &&
      DAY.test(e.entered) &&
      (e.expires === null || (typeof e.expires === "string" && DAY.test(e.expires))) &&
      (e.said === null || SAID.has(/** @type {string} */ (e.said)))
    ) {
      all.set(name, {
        origin: e.origin,
        entered: e.entered,
        expires: /** @type {string | null} */ (e.expires),
        said: /** @type {SaidStage | null} */ (e.said),
      });
    }
  }
  return all;
}

/** The record's edits, one after another, so that none is lost to another's write. */
let recordQueue = Promise.resolve();

/**
 * Reads the record, lets `change` edit it, and writes it back when `change` returns true.
 * @param {(all: Map<string, TokenRecord>) => boolean} change
 * @returns {Promise<boolean>} whether the record now holds the change
 */
function editRecords(change) {
  const run = recordQueue.then(async () => {
    const all = await readRecords();
    if (!change(all)) return true;
    try {
      const path = recordPath();
      await IOUtils.makeDirectory(PathUtils.parent(path) ?? "/", {
        createAncestors: true,
        permissions: RECORD_DIR_MODE,
      });
      const tokens = Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : 1)));
      await IOUtils.writeUTF8(path, JSON.stringify({ version: 1, tokens }, null, 2), {
        tmpPath: `${path}.tmp`,
      });
      await IOUtils.setPermissions(path, RECORD_MODE);
      return true;
    } catch (e) {
      console.error(
        "vimma: the API tokens' dates could not be written",
        /** @type {Thrown} */ (e)?.name,
      );
      return false;
    }
  });
  recordQueue = run.then(
    () => {},
    () => {},
  );
  return run;
}

/** Login storage (nsILoginManager), which the Services typings leave out. */
const logins = () => Services.logins;

/** @param {string} service */
const search = (service) =>
  logins()
    .searchLoginsAsync({ origin: TOKEN_ORIGIN, httpRealm: REALM })
    .then((/** @type {nsILoginInfo[]} */ all) => all.filter((l) => l.username === service));

/** OSKeyStore encrypts UTF-8 bytes and decrypts to them, one character a byte. */
const fromBytes = (/** @type {string} */ s) =>
  new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));

/**
 * The stored token and its origin, or null when the login cannot be read back.
 * @param {nsILoginInfo} login
 * @returns {Promise<{ token: string, origin: string } | null>}
 */
async function open(login) {
  try {
    const stored = JSON.parse(fromBytes(await lazy.OSKeyStore.decrypt(login.password, TRIGGER)));
    if (typeof stored?.token !== "string" || typeof stored.origin !== "string") return null;
    return { token: stored.token, origin: stored.origin };
  } catch (e) {
    // The error's text is not passed on: nothing of the ciphertext or the token goes to the
    // console.
    console.error("vimma: an API token could not be read", /** @type {Thrown} */ (e)?.name);
    return null;
  }
}

export const ApiKeys = {
  /**
   * Store `token` for `service`, bound to `origin`, replacing any token it had and its record.
   * @param {string} service  a name of apis/
   * @param {string} token  as checkToken accepted it
   * @param {string} origin  the origin of the service's base
   * @param {{ entered: string, expires?: string | null, said?: SaidStage | null }} [dates]
   *   the local date it was entered, the expiry date typed with it (checkExpiry) and the stage
   *   the store's notice says
   * @returns {Promise<boolean>} whether the record of its dates was written too
   */
  async set(service, token, origin, dates) {
    if (!service || !token || !origin)
      throw new Error("a service, a token and an origin are needed");
    const cipher = await lazy.OSKeyStore.encrypt(JSON.stringify({ token, origin }));
    const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
    login.init(TOKEN_ORIGIN, null, REALM, service, cipher, "", "");
    const old = await search(service);
    if (old.length) {
      await logins().modifyLoginAsync(/** @type {nsILoginInfo} */ (old[0]), login);
      for (const extra of old.slice(1)) await logins().removeLoginAsync(extra);
    } else {
      await logins().addLoginAsync(login);
    }
    known.set(service, origin);
    if (!dates) return true;
    const record = {
      origin,
      entered: dates.entered,
      expires: dates.expires ?? null,
      said: dates.said ?? null,
    };
    return editRecords((all) => {
      all.set(service, record);
      return true;
    });
  },

  /**
   * The record of each stored token's dates (behaviour 75), read without decrypting anything or
   * searching the logins; never a token.
   * @returns {Promise<Map<string, TokenRecord>>}
   */
  records() {
    return recordQueue.then(readRecords);
  },

  /**
   * Notes that the notice of `stage` was said for `service`'s token, so that it is said once,
   * also across a restart.
   * @param {string} service @param {SaidStage} stage
   */
  async markSaid(service, stage) {
    await editRecords((all) => {
      const r = all.get(service);
      if (!r) return false;
      r.said = stage;
      return true;
    });
  },

  /**
   * `service`'s token for a request to `origin`, or null: none stored, or stored for another
   * origin. Only for the request it goes with and that request's scrub.
   * @param {string} service @param {string} origin
   * @returns {Promise<string | null>}
   */
  async get(service, origin) {
    const [login] = await search(service);
    if (!login) return null;
    const stored = await open(login);
    if (stored) known.set(service, stored.origin);
    return stored && stored.origin === origin ? stored.token : null;
  },

  /**
   * Whether `service` may have a token for `origin`, without decrypting anything, so that it
   * never asks for the primary password or a keyring (it runs before an agent's question): false
   * when none is stored or this session knows it was stored for another origin, true when this
   * session knows it was stored for `origin`, null when one is stored for an origin not yet
   * known, or login storage is locked. `get` decides after the question.
   * @param {string} service @param {string} origin
   * @returns {Promise<boolean | null>}
   */
  async peek(service, origin) {
    const was = known.get(service);
    if (was !== undefined) return was === origin;
    // A search of a locked store would ask for the primary password.
    // isLoggedIn (nsILoginManager.idl) is missing from the typings.
    if (!(/** @type {{ isLoggedIn?: boolean }} */ (logins()).isLoggedIn ?? true)) return null;
    return (await search(service)).length ? null : false;
  },

  /**
   * Whether `service` has a token for `origin` (behaviour 6): what `:api` and the agent's list
   * show, never the token.
   * @param {string} service @param {string} origin
   */
  async has(service, origin) {
    return (await this.get(service, origin)) !== null;
  },

  /**
   * @param {string} service
   * @returns {Promise<boolean>} whether there was a token
   */
  async delete(service) {
    known.delete(service);
    const old = await search(service);
    for (const login of old) await logins().removeLoginAsync(login);
    await editRecords((all) => all.delete(service));
    return old.length > 0;
  },
};
