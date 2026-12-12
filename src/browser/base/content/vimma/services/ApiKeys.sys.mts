/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The tokens of the service files' services (docs/specs/agent-apis.md behaviours 5 to 8, decision 6),
// kept as the built-in agent's API keys are (agent/AgentKeys.sys.mts): one login per service, of
// the origin chrome://vimma-api, whose password is the token and the origin of the `base` it was
// entered for, encrypted with OSKeyStore. The origin binds the token: a service whose `base`
// later names another origin (an edited or pulled apis/) gets no token until one is entered
// again. Login storage alone would put the token in a password export and in Sync; with the
// OSKeyStore layer those copies are useless without the desktop keyring (or, without one, the
// profile's key4.db). Never a pref, apis/ or a file of Vimma's.
//
// Beside each login, never inside it, `<profile>/vimma/api-tokens.json` keeps what is no secret:
// the origin, the date the token was entered, the expiry date the user typed with it and the
// expiry notice last said (behaviour 76). It is read without decrypting anything or searching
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
 * The record as this session holds it: read from the file once, then changed only by
 * editRecords, since ApiKeys is the file's one writer. Kept in memory also when a write fails, so
 * that a stage said is not said again on every poll (each is a notice that stays until a key).
 * @type {Map<string, TokenRecord> | null}
 */
let cache = null;

/**
 * The record file, an entry for each token that has one; an entry that does not read as one
 * Vimma wrote is left out, since the profile's files are not checked otherwise. Only a regular
 * file is read: a FIFO put in its place would hold the poll that reads it.
 * @returns {Promise<Map<string, TokenRecord>>}
 */
async function readRecords() {
  /** @type {Map<string, TokenRecord>} */
  const all = new Map();
  /** @type {unknown} */
  let parsed;
  try {
    if ((await IOUtils.stat(recordPath())).type !== "regular") return all;
  } catch {
    return all;
  }
  try {
    parsed = JSON.parse(await IOUtils.readUTF8(recordPath()));
  } catch (e) {
    // The next write replaces it, and with it the dates it held: say so once.
    console.warn(
      "vimma: the API tokens' dates could not be read; they start empty",
      /** @type {Thrown} */ (e)?.name,
    );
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

/** The record in memory, read from the file the first time. */
async function loadRecords() {
  cache ??= await readRecords();
  return cache;
}

/**
 * Lets `change` edit the record in memory and writes it when `change` returns true, one edit
 * after another.
 * @param {(all: Map<string, TokenRecord>) => boolean} change
 * @returns {Promise<boolean>} whether the file now holds the change (memory always does)
 */
function editRecords(change) {
  const run = recordQueue.then(async () => {
    const all = await loadRecords();
    if (!change(all)) return true;
    try {
      const path = recordPath();
      await IOUtils.makeDirectory(PathUtils.parent(path) ?? "/", {
        createAncestors: true,
        permissions: RECORD_DIR_MODE,
      });
      const tokens = Object.fromEntries([...all].sort(([a], [b]) => (a < b ? -1 : 1)));
      // The temporary file gets its mode before it takes the record's name, so the record is
      // never readable by others, even for a moment.
      const tmp = `${path}.tmp`;
      await IOUtils.writeUTF8(tmp, JSON.stringify({ version: 1, tokens }, null, 2));
      await IOUtils.setPermissions(tmp, RECORD_MODE);
      await IOUtils.move(tmp, path);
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

/**
 * A login's id and the time its value last changed, which a new token entered under the same
 * login changes (modifyLoginAsync keeps the id): never its value.
 * @param {nsILoginInfo} login
 */
const stampOf = (login) => {
  const meta = /** @type {nsILoginInfo & { guid?: string, timePasswordChanged?: number }} */ (
    login
  );
  return `${meta.guid ?? ""}:${meta.timePasswordChanged ?? 0}`;
};

/** OSKeyStore encrypts UTF-8 bytes and decrypts to them, one character a byte. */
const fromBytes = (/** @type {string} */ s) =>
  new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));

/**
 * The stored token, its origin and its kind, or null when the login cannot be read back.
 * @param {nsILoginInfo} login
 * @returns {Promise<{ token: string, origin: string, kind: "token" | "basic" } | null>}
 */
async function open(login) {
  try {
    const stored = JSON.parse(fromBytes(await lazy.OSKeyStore.decrypt(login.password, TRIGGER)));
    if (typeof stored?.token !== "string" || typeof stored.origin !== "string") return null;
    // A value stored before basic authentication (agent-apis behaviour 53) is a token.
    return {
      token: stored.token,
      origin: stored.origin,
      kind: stored.kind === "basic" ? "basic" : "token",
    };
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
   * @param {"token" | "basic"} [kind]  a token, or a basic authentication's `user:password`
   *   (agent-apis behaviour 53), kept encrypted beside it as the origin is, so that `get` never
   *   hands a password to a service that would send it as a token, nor the other way round
   * @returns {Promise<boolean>} whether the record of its dates was written too
   */
  async set(service, token, origin, dates, kind = "token") {
    if (!service || !token || !origin)
      throw new Error("a service, a token and an origin are needed");
    const cipher = await lazy.OSKeyStore.encrypt(
      JSON.stringify({ token, origin, ...(kind === "basic" ? { kind } : {}) }),
    );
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
   * The record of each stored token's dates (behaviour 76), read without decrypting anything or
   * searching the logins; never a token.
   * @returns {Promise<Map<string, TokenRecord>>}
   */
  records() {
    return recordQueue.then(loadRecords).then((all) => new Map(all));
  },

  /**
   * Notes that the notice of `stage` is said for `service`'s token, so that it is said once,
   * also across a restart; only while the record is still the one `seen` was read from, since a
   * token entered meanwhile has its own dates.
   * @param {string} service @param {SaidStage} stage
   * @param {TokenRecord} seen
   * @returns {Promise<boolean>} whether it was marked: false when the record changed meanwhile
   */
  async markSaid(service, stage, seen) {
    let marked = false;
    await editRecords((all) => {
      const r = all.get(service);
      if (!r || r.entered !== seen.entered || r.expires !== seen.expires || r.said !== seen.said) {
        return false;
      }
      all.set(service, { ...r, said: stage });
      marked = true;
      return true;
    });
    return marked;
  },

  /**
   * Drops `service`'s record without touching a login: for a record whose token is gone. With
   * `seen`, only while the record is still the one read, since a token entered meanwhile has its
   * own.
   * @param {string} service @param {TokenRecord} [seen]
   */
  async dropRecord(service, seen) {
    await editRecords((all) => {
      const r = all.get(service);
      if (!r) return false;
      if (
        seen &&
        (r.origin !== seen.origin || r.entered !== seen.entered || r.expires !== seen.expires)
      ) {
        return false;
      }
      return all.delete(service);
    });
  },

  /**
   * Whether a login is stored for `service` now, for any origin, without decrypting it: false
   * when none is, null while login storage is locked, so that it never asks for the primary
   * password. Unlike peek, it does not answer from what this session stored, since a login can be
   * removed outside Vimma (about:logins).
   * @param {string} service
   * @returns {Promise<boolean | null>}
   */
  async exists(service) {
    if (!(/** @type {{ isLoggedIn?: boolean }} */ (logins()).isLoggedIn ?? true)) return null;
    return (await search(service)).length > 0;
  },

  /**
   * The name of every stored token, with a stamp of its login (its id and when its value last
   * changed), without decrypting one (behaviour 64): null while login storage is locked, so that
   * listing never asks for the primary password; a store without one is never locked.
   * OSKeyStore, which would ask for the desktop keyring, is not touched.
   * @returns {Promise<Map<string, string> | null>}
   */
  async names() {
    if (!(/** @type {{ isLoggedIn?: boolean }} */ (logins()).isLoggedIn ?? true)) return null;
    const all = await logins().searchLoginsAsync({ origin: TOKEN_ORIGIN, httpRealm: REALM });
    /** @type {Map<string, string[]>} */
    const by = new Map();
    for (const l of /** @type {nsILoginInfo[]} */ (all)) {
      by.set(l.username, [...(by.get(l.username) ?? []), stampOf(l)]);
    }
    return new Map([...by].map(([name, stamps]) => [name, stamps.sort().join(" ")]));
  },

  /**
   * Forgets `service`'s token only while its logins are the ones `stamp` (from `names`) was
   * made of, so that a token entered or synchronised meanwhile is never the one removed
   * (behaviour 64). Nothing is decrypted.
   * @param {string} service @param {string} stamp
   * @returns {Promise<boolean>} whether it was forgotten: false when the logins changed
   */
  async deleteIf(service, stamp) {
    const old = await search(service);
    if (old.map(stampOf).sort().join(" ") !== stamp) return false;
    known.delete(service);
    for (const login of old) await logins().removeLoginAsync(login);
    await editRecords((all) => all.delete(service));
    return true;
  },

  /**
   * `service`'s token for a request to `origin`, or null: none stored, or stored for another
   * origin or as another kind. Only for the request it goes with and that request's scrub.
   * @param {string} service @param {string} origin
   * @param {"token" | "basic"} [kind]  how the service signs in now
   * @returns {Promise<string | null>}
   */
  async get(service, origin, kind = "token") {
    const [login] = await search(service);
    if (!login) return null;
    const stored = await open(login);
    if (stored) known.set(service, stored.origin);
    return stored && stored.origin === origin && stored.kind === kind ? stored.token : null;
  },

  /**
   * Whether `service`'s stored token is bound to `origin`: true or false, or null when it could
   * not be read (a keyring refused or cancelled), so that a caller about to forget a token keeps
   * it when unsure (behaviour 64). It decrypts: only after the user's yes.
   * @param {string} service @param {string} origin
   * @returns {Promise<boolean | null>}
   */
  async boundTo(service, origin) {
    const [login] = await search(service);
    if (!login) return false;
    const stored = await open(login);
    if (!stored) return null;
    known.set(service, stored.origin);
    return stored.origin === origin;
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
   * @param {string} service @param {string} origin @param {"token" | "basic"} [kind]
   */
  async has(service, origin, kind = "token") {
    return (await this.get(service, origin, kind)) !== null;
  },

  /**
   * Whether a token is stored under `service`, for any origin, without decrypting it: what
   * `:api rename` checks so that it never moves a token over another (agent-apis behaviour 75).
   * A locked store asks for the primary password, as `delete` does: only after the user's command.
   * @param {string} service
   */
  async stored(service) {
    return (await search(service)).length > 0;
  },

  /**
   * Moves `from`'s token to `to` (agent-apis behaviour 75): the login's user name changes and its
   * value, the token and its origin as OSKeyStore encrypted them, stays as it is, so the token is
   * never decrypted and no keyring is asked. Refused when `to` has a token: the store
   * refuses a second login of that name too (storage-json.sys.mjs, modifyLoginAsync). Listing the
   * logins decrypts the login store, so a locked one asks for its primary password, as `delete`.
   * @param {string} from @param {string} to
   * @returns {Promise<boolean>} whether there was a token to move
   */
  async rename(from, to) {
    if (!from || !to) throw new Error("two service names are needed");
    // Checked first, also when `from` has none: a file renamed to `to` would take that token.
    if ((await search(to)).length) throw new Error("a token is stored under the new name");
    const old = await search(from);
    if (!old.length) return false;
    const first = /** @type {nsILoginInfo} */ (old[0]);
    // The same encrypted value under the new name: the store keeps the login's guid and dates,
    // and marks no password change since the value is unchanged (LoginHelper.buildModifiedLogin).
    const login = Cc["@mozilla.org/login-manager/loginInfo;1"].createInstance(Ci.nsILoginInfo);
    login.init(TOKEN_ORIGIN, null, REALM, to, first.password, "", "");
    await logins().modifyLoginAsync(first, login);
    const origin = known.get(from);
    known.delete(from);
    known.delete(to);
    if (origin !== undefined) known.set(to, origin);
    // The token's dates go with it (agent-apis behaviour 76), so a renamed service keeps its
    // expiry date and the stage already said.
    await editRecords((all) => {
      const r = all.get(from);
      const had = all.delete(to);
      if (!r) return had;
      all.delete(from);
      all.set(to, r);
      return true;
    });
    // `set` keeps one login a service; any second one is stale, as it would be there. The token
    // has moved by now, so a failure here is logged and the rename stands.
    for (const extra of old.slice(1)) {
      await logins()
        .removeLoginAsync(extra)
        .catch((/** @type {Thrown} */ e) =>
          console.error("vimma: a stale API token login could not be removed", e?.name),
        );
    }
    return true;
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
