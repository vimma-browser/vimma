/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The built-in agent's stored conversations on disk (docs/specs/builtin-agent.md B15, Behaviour
// 19-23, security.md §12): one file per conversation in <profile>/vimma/agent/, named by its
// UUID, holding core agent-store.ts's record (messages, replies, Vimma's task summaries; never
// tool output), encrypted. With OSKeyStore first: the key Firefox keeps in the desktop keyring
// through libsecret, or in key4.db where libsecret is missing, as for saved cards and the agent's
// API keys. OSKeyStore picks libsecret whenever the library loads, running keyring or not
// (security/manager/ssl/OSKeyStore.cpp), so where no keyring answers, or none within
// `keyringWaitMs`, the record is encrypted with the key of Firefox's saved passwords (the secret
// decoder ring, key4.db), as the guide promises (B15, Since changed, issue #1784). Such a file
// starts with SDR_PREFIX, so each file is read with the store that wrote it and a keyring away
// for a session leaves its files for its return. Nothing is written in clear: a record that
// neither can encrypt stays in memory only. Files are 0600 in a 0700 folder, written through a
// temporary file and a rename, so a crash leaves the old file or the new one. `keep_days` reads
// only the files' times, so it never needs a key.

import { readRecord } from "../core/agent-store.mjs";

import type { StoredRecord } from "../core/agent-store.mjs";

const lazy = {} as Lazy<"OSKeyStore" | "setTimeout" | "clearTimeout">;
ChromeUtils.defineESModuleGetters(lazy, {
  OSKeyStore: "resource://gre/modules/OSKeyStore.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

/** OSKeyStore's caller name, for its own telemetry. */
const TRIGGER = "vimma_agent_conversation";
const SUFFIX = ".conv";
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** A conversation's file, or the temporary file a save writes before its rename. */
const NAME =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.conv(\.[0-9a-f]{8}\.tmp)?$/;

const dir = () => PathUtils.join(PathUtils.profileDir, "vimma", "agent");

/** @param id  a UUID, never a path */
function fileOf(id: string) {
  if (!UUID.test(id)) throw new Error("not a conversation id");
  return PathUtils.join(dir(), `${id}${SUFFIX}`);
}

/**
 * The start of a file the saved passwords' key wrote. OSKeyStore's ciphertext is base64, which
 * has no colon, so a file without it is OSKeyStore's, as every file before #1784 is.
 */
const SDR_PREFIX = "sdr:";

/** The secret decoder ring: the saved passwords' key in key4.db (crypto-SDR.sys.mjs). */
const sdr = () => Cc["@mozilla.org/security/sdr;1"].getService(Ci.nsISecretDecoderRing);

/**
 * Where a record was stored: with OSKeyStore (`keyring`, the desktop keyring when one answers),
 * or with the saved passwords' key (`passwords`).
 */
type StoredWith = "keyring" | "passwords";

/**
 * A quit's deadline for the keyring (`AgentStore.quitBy`): once it passes, every wait for the
 * keyring ends, those already under way included, and no save asks it again.
 */
function newCut() {
  let fire = () => {};
  const promise = new Promise<void>((resolve) => (fire = resolve));
  const c = { done: false, promise, fire: () => {} };
  c.fire = () => {
    c.done = true;
    fire();
  };
  return c;
}
let cut = newCut();

/**
 * An OSKeyStore call that has not answered in `keyringWaitMs`, such as an unlock prompt left
 * open: later saves do not wait on it again until it settles.
 */
let stalled: Promise<string> | null = null;
const TIMED_OUT = Symbol("timed out");

/**
 * `text` encrypted with OSKeyStore, or null when it fails or does not answer in `waitMs`; its
 * late answer is dropped, so it never overwrites what the fallback wrote.
 */
async function keyringEncrypt(text: string, waitMs: number) {
  if (stalled || cut.done) return null;
  const call = lazy.OSKeyStore.encrypt(text);
  let timer: number | undefined;
  const wait: Promise<typeof TIMED_OUT> = new Promise((resolve) => {
    timer = lazy.setTimeout(() => resolve(TIMED_OUT), waitMs);
  });
  try {
    const out = await Promise.race([
      call,
      wait,
      cut.promise.then((): typeof TIMED_OUT => TIMED_OUT),
    ]);
    if (out !== TIMED_OUT) return out;
    stalled = call;
    const settle = () => {
      if (stalled === call) stalled = null;
    };
    call.then(settle, settle);
    return null;
  } catch {
    return null;
  } finally {
    lazy.clearTimeout(timer);
  }
}

/**
 * `text` encrypted with the saved passwords' key, or null. Never while a primary password is set
 * and not entered this session: a save in the background must not ask for it.
 */
async function passwordsEncrypt(text: string) {
  // isLoggedIn reads false until login storage has started (LoginManager.sys.mjs).
  await Services.logins.initializationPromise;
  if (!Services.logins.isLoggedIn) return null;
  try {
    const [cipher] = await sdr().asyncEncryptStrings([text]);
    return cipher ? SDR_PREFIX + cipher : null;
  } catch {
    return null;
  }
}

/** What the secret decoder ring writes: base64, which a damaged or foreign file may not be. */
const BASE64 = /^[A-Za-z0-9+/]+=*$/;

/** The key each conversation's file was last written or read with, this session. */
const keys: Map<string, StoredWith> = new Map();

/** OSKeyStore decrypts to bytes, one character a byte. */
const fromBytes = (s: string) =>
  new TextDecoder().decode(Uint8Array.from(s, (c) => c.charCodeAt(0)));

/**
 * The store's files with their times: the conversations' and, as `temp`, a save's temporary
 * file that a crash left before its rename, which every removal takes too.
 */
async function files(): Promise<{ id: string; path: string; modified: number; temp: boolean }[]> {
  let children;
  try {
    children = await IOUtils.getChildren(dir());
  } catch (e) {
    if ((e as Thrown)?.name === "NotFoundError") return [];
    throw e;
  }
  const out: { id: string; path: string; modified: number; temp: boolean }[] = [];
  for (const path of children) {
    const m = NAME.exec(PathUtils.filename(path));
    if (!m) continue;
    try {
      const stat = await IOUtils.stat(path);
      if (stat.type !== "regular") continue;
      out.push({
        id: m[1] as string,
        path,
        modified: stat.lastModified ?? 0,
        temp: !!m[2],
      });
    } catch {
      // gone meanwhile
    }
  }
  return out;
}

/** One write at a time per file, so a later save never lands before an earlier one. */
const writing: Map<string, Promise<unknown>> = new Map();

export const AgentStore = {
  /** Where the files are (security.md, tests). */
  get dir() {
    return dir();
  },

  /**
   * How long a save waits for the keyring before it uses the saved passwords' key: longer than
   * D-Bus's default call timeout (25 s), so a keyring that is not running fails on its own first,
   * and long enough to type a keyring's password at its unlock prompt. Tests shorten it.
   */
  keyringWaitMs: 30_000,

  /**
   * At a quit (AgentChat's shutdown blocker): every save waits for the keyring at most `ms` from
   * now, one deadline for all, so that saves one after another cannot each wait `keyringWaitMs`;
   * then the saved passwords' key writes them. Null takes the deadline away again (tests).
   */
  quitBy(ms: number | null) {
    const c = cut;
    if (ms === null) {
      if (c.done) cut = newCut();
      return;
    }
    lazy.setTimeout(() => c.fire(), ms);
  },

  /**
   * Writes `record`, encrypted, and says with which key. Throws, writing nothing, when it cannot
   * be encrypted (an error named `NotEncrypted`) or written.
   */
  save(record: StoredRecord): Promise<StoredWith> {
    const path = fileOf(record.id);
    const previous = writing.get(record.id) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(async () => {
        const text = JSON.stringify(record);
        let storedWith: StoredWith = "keyring";
        let cipher = await keyringEncrypt(text, this.keyringWaitMs);
        if (cipher === null) {
          storedWith = "passwords";
          cipher = await passwordsEncrypt(text);
        }
        if (cipher === null) {
          const e = new Error("no key store could encrypt the conversation");
          e.name = "NotEncrypted";
          throw e;
        }
        if (!(await IOUtils.exists(dir()))) {
          await IOUtils.makeDirectory(dir(), { createAncestors: true, permissions: DIR_MODE });
        }
        // Every time: a folder made otherwise (a copied profile, a restored backup) is narrowed.
        await IOUtils.setPermissions(dir(), DIR_MODE, false);
        const tmp = `${path}.${Services.uuid.generateUUID().toString().slice(1, 9)}.tmp`;
        try {
          await IOUtils.writeUTF8(tmp, cipher, { mode: "create" });
          await IOUtils.setPermissions(tmp, FILE_MODE, false);
          await IOUtils.move(tmp, path);
        } finally {
          await IOUtils.remove(tmp, { ignoreAbsent: true }).catch(() => {});
        }
        keys.set(record.id, storedWith);
        return storedWith;
      });
    writing.set(record.id, next);
    const settle = () => {
      if (writing.get(record.id) === next) writing.delete(record.id);
    };
    // Both ways, so this bookkeeping adds no rejection of its own: the caller handles `next`'s.
    next.then(settle, settle);
    return next;
  },

  /**
   * Every stored conversation that decrypts and reads as a record, oldest use first, each file
   * with the store that wrote it. A file that does not (another keyring, another version, a
   * keyring away) is left where it is, for a later start or `forgetAll`.
   */
  async loadAll(): Promise<StoredRecord[]> {
    const records: StoredRecord[] = [];
    const add = (f: { id: string; path: string }, plain: string, key: StoredWith) => {
      const record = readRecord(JSON.parse(plain));
      if (record && record.id === f.id) {
        records.push(record);
        keys.set(record.id, key);
      } else console.warn(`vimma agent: ${PathUtils.filename(f.path)} is not a conversation`);
    };
    // The error's text could carry the file's contents: only its name is logged.
    const unread = (path: string, e: unknown) =>
      console.warn(
        `vimma agent: ${PathUtils.filename(path)} could not be read`,
        (e as Thrown)?.name ?? (e as Thrown)?.result,
      );
    const passwords: { id: string; path: string; cipher: string }[] = [];
    // OSKeyStore answers NS_ERROR_ABORT when it cannot reach the keyring at all (an unlock
    // prompt cancelled, no Secret Service): every other keyring file would fail the same way,
    // and ask again, so they wait for a later start.
    let keyringAway = false;
    for (const f of await files()) {
      if (f.temp) continue;
      let text;
      try {
        text = await IOUtils.readUTF8(f.path);
      } catch (e) {
        unread(f.path, e);
        continue;
      }
      if (text.startsWith(SDR_PREFIX)) {
        const cipher = text.slice(SDR_PREFIX.length);
        // Checked one by one: the batch below takes byte strings, and one file it refuses
        // would leave every other unread.
        if (BASE64.test(cipher)) passwords.push({ ...f, cipher });
        else unread(f.path, { name: "not the saved passwords' key's" });
        continue;
      }
      if (keyringAway) {
        unread(f.path, { name: "the keyring did not answer" });
        continue;
      }
      try {
        add(f, fromBytes(await lazy.OSKeyStore.decrypt(text, TRIGGER)), "keyring");
      } catch (e) {
        if ((e as Thrown)?.result === Cr.NS_ERROR_ABORT) keyringAway = true;
        unread(f.path, e);
      }
    }
    if (passwords.length) {
      // One call for them all, so a primary password not yet entered is asked for once.
      let plains: (string | null)[] = [];
      try {
        plains = await sdr().asyncDecryptStrings(passwords.map((p) => p.cipher));
      } catch (e) {
        for (const p of passwords) unread(p.path, e);
      }
      plains.forEach((plain, i) => {
        const f = passwords[i] as { id: string; path: string };
        try {
          if (!plain) throw new Error("not decrypted");
          add(f, plain, "passwords");
        } catch (e) {
          unread(f.path, e);
        }
      });
    }
    return records.sort((a, b) => a.used - b.used);
  },

  /**
   * The ids of the stored conversations, from the files' names alone, readable or not: what
   * the startup cleanup of their containers keeps (docs/specs/agent-chat-v2.md V26). Needs no
   * keyring, so a locked one never makes a conversation's logins look orphaned.
   */
  async ids(): Promise<string[]> {
    return (await files()).filter((f) => !f.temp).map((f) => f.id);
  },

  /**
   * The key conversation `id`'s file was last written or read with this session, if any.
   */
  storedWith(id: string): StoredWith | undefined {
    return keys.get(id);
  },

  async remove(id: string) {
    await (writing.get(id) ?? Promise.resolve()).catch(() => {});
    await IOUtils.remove(fileOf(id), { ignoreAbsent: true });
    keys.delete(id);
    for (const f of await files()) {
      if (f.id === id) await IOUtils.remove(f.path, { ignoreAbsent: true });
    }
  },

  /** `:agent forget all` (Behaviour 23): every file of the store, readable or not. */
  async removeAll() {
    await Promise.allSettled([...writing.values()]);
    for (const f of await files()) await IOUtils.remove(f.path, { ignoreAbsent: true });
    keys.clear();
  },

  /**
   * `keep_days` (Behaviour 20): the ids of the files not written for longer, removed. Reads only
   * the files' times: a conversation's file is written whenever it is used.
   */
  async prune(isExpired: (modified: number) => boolean): Promise<string[]> {
    const removed: string[] = [];
    for (const f of await files()) {
      // A temporary file outside a save under way was left by a crash: it goes whatever its age.
      if ((!f.temp && !isExpired(f.modified)) || writing.has(f.id)) continue;
      await IOUtils.remove(f.path, { ignoreAbsent: true });
      if (!f.temp) removed.push(f.id);
    }
    return removed;
  },
};
